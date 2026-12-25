// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

// #1714: a request that fails after the head of its answer was sent gets no
// Problem: its answer is cut, and its connection with it. Also when the answer
// is cut before its turn on that connection (another answer goes first): since
// Node 24.16 a destroyed answer that then gets its connection no longer closes
// it, and the caller would wait on a connection nothing answers on.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const net = require('node:net');
const { setTimeout: pause } = require('node:timers/promises');
const { startSimulator } = require('./helpers');
const { cut } = require('../src/http');

// ── stand-ins: what cut() and the error path read of an answer ──────────────

const connection = () => ({ destroyed: false, destroy() { this.destroyed = true; } });

function answer(socket) {
  return Object.assign(new EventEmitter(), {
    socket,
    headersSent: true,
    statusCode: 200,
    destroyed: false,
    // As Node's: an answer that has its connection destroys it with itself.
    destroy() {
      this.destroyed = true;
      if (this.socket) this.socket.destroy();
    },
  });
}

test('cut: an answer that has its connection is destroyed with it, and waits for nothing', () => {
  const socket = connection();
  const res = answer(socket);
  cut(res);
  assert.equal(res.destroyed, true);
  assert.equal(socket.destroyed, true);
  assert.equal(res.listenerCount('socket'), 0);
});

test('cut: an answer that has not its connection yet closes it when it comes', () => {
  const res = answer(null);
  cut(res);
  assert.equal(res.destroyed, true);
  const socket = connection();
  res.emit('socket', socket);
  assert.equal(socket.destroyed, true, 'the connection is closed at the answer\'s turn');
  assert.equal(res.listenerCount('socket'), 0, 'once');
});

test('a request that fails after its head, its answer not yet in its turn: the connection is closed when the turn comes', async () => {
  let app;
  const sim = await startSimulator({ serve: (own) => { app = own; return own; } });
  try {
    // No such provider: the request fails, and the head is already sent.
    const req = { method: 'GET', url: '/agnostos/offers', headers: {}, complete: true, socket: { remoteAddress: '127.0.0.1' } };
    const res = answer(null);
    await app(req, res);
    assert.equal(res.destroyed, true, 'the answer is cut');
    const socket = connection();
    res.emit('socket', socket);
    assert.equal(socket.destroyed, true, 'its connection is closed when its turn comes');
    assert.equal(sim.logs.at(-1).status, 200, 'the line says the status of the head that was sent');
  } finally {
    await sim.close();
  }
});

// ── real connections ─────────────────────────────────────────────────────────

const get = (path) => `GET ${path} HTTP/1.1\r\nHost: simulator.test\r\n\r\n`;
const portOf = (sim) => Number(new URL(sim.base).port);

function open(port) {
  const socket = net.connect(port, '127.0.0.1');
  const state = { text: '', closed: false };
  socket.setEncoding('utf8');
  socket.on('data', (chunk) => { state.text += chunk; });
  socket.on('close', () => { state.closed = true; });
  // A connection the server resets is a closed one for these tests.
  socket.on('error', () => {});
  return { socket, state };
}

// True once `condition` holds; false when it did not within `ms`.
async function until(condition, ms = 3000) {
  const end = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > end) return false;
    await pause(10);
  }
  return true;
}

// The whole answers in what a connection gave: each with its status and body.
function answersIn(text) {
  const answers = [];
  let rest = text;
  for (;;) {
    const end = rest.indexOf('\r\n\r\n');
    if (end === -1) return answers;
    const head = rest.slice(0, end);
    const length = Number((/^content-length:\s*(\d+)\s*$/im.exec(head) || [])[1]);
    const body = rest.slice(end + 4, end + 4 + length);
    if (!Number.isInteger(length) || Buffer.byteLength(body) < length) return answers;
    answers.push({ status: Number(head.split(' ')[1]), body });
    rest = rest.slice(end + 4 + body.length);
  }
}

test('two requests on one connection, the second failing after its head: the first is answered whole, then the connection is closed', async () => {
  let release;
  const first = new Promise((resolve) => { release = resolve; });
  const seen = {};
  const sim = await startSimulator({
    serve: (app) => (req, res) => {
      // The first is answered only once the second is over.
      if (req.url === '/agnostos/first') {
        first.then(() => app(req, res));
        return;
      }
      // The second: its head is sent, then the request fails (no such provider).
      seen.waitsItsTurn = res.socket === null;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      Promise.resolve(app(req, res)).then(() => {
        seen.cut = res.destroyed;
        release();
      });
    },
  });
  const { socket, state } = open(portOf(sim));
  try {
    socket.write(get('/agnostos/first') + get('/agnostos/second'));
    const closed = await until(() => state.closed);
    assert.equal(seen.waitsItsTurn, true, 'the second answer had not its connection when its request failed');
    assert.equal(seen.cut, true, 'the second answer was cut');
    assert.equal(closed, true, 'the connection is closed: the caller does not wait on it');
    const answers = answersIn(state.text);
    assert.equal(answers.length, 1, 'the first answer came whole, and no other');
    assert.equal(answers[0].status, 404);
    assert.equal(JSON.parse(answers[0].body).status, 404, 'a Problem, as for any unknown provider');
  } finally {
    socket.destroy();
    await sim.close();
  }
});

test('a request that fails after its head, its answer in its turn: the connection is closed, no answer comes', async () => {
  const sim = await startSimulator({
    serve: (app) => (req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      app(req, res);
    },
  });
  const { socket, state } = open(portOf(sim));
  try {
    socket.write(get('/agnostos/alone'));
    assert.equal(await until(() => state.closed), true, 'the connection is closed');
    assert.deepEqual(answersIn(state.text), []);
  } finally {
    socket.destroy();
    await sim.close();
  }
});

test('two requests on one connection, both answered: both answers come and the connection stays open', async () => {
  const sim = await startSimulator();
  const { socket, state } = open(portOf(sim));
  try {
    socket.write(get('/healthz') + get('/agnostos/offers'));
    assert.equal(await until(() => answersIn(state.text).length === 2), true, 'both answers came');
    assert.deepEqual(answersIn(state.text).map((one) => one.status), [200, 404]);
    await pause(150);
    assert.equal(state.closed, false, 'nothing closes a connection whose answers were sent');
  } finally {
    socket.destroy();
    await sim.close();
  }
});
