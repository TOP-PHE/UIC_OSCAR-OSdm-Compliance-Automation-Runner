// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * runner-calls.test.js — what the runner container may ask the server
 * (#1474): a run's three calls, and nothing else.
 */

const fs = require('node:fs');
const path = require('node:path');
const { runnerCalls, isRunCall } = require('../../src/api/middleware/runnerCalls');

const RUNNER = '172.20.0.3';

function ask(middleware, { method = 'GET', path: url = '/', address = RUNNER, headers = {} } = {}) {
  const res = {
    statusCode: null, body: null, headers: {},
    status(code) { this.statusCode = code; return this; },
    set(name, value) { this.headers[name] = value; return this; },
    json(body) { this.body = body; return this; },
  };
  let passed = false;
  middleware({ method, path: url, socket: { remoteAddress: address }, headers, get: (n) => headers[n] }, res, () => { passed = true; });
  return { passed, res };
}

describe('isRunCall', () => {
  test('the data file, its schema and the token refresh are a run\'s calls', () => {
    expect(isRunCall('GET', '/data/acme-datafile.json')).toBe(true);
    expect(isRunCall('GET', '/json_validator/datafile.schema.json')).toBe(true);
    expect(isRunCall('POST', '/v1/runs/4f0c6a52-7a55-4a3e-9d2b-1f6f6f0a9d11/refresh-access-token')).toBe(true);
  });

  test('another method, a longer path or another route is not', () => {
    for (const [method, url] of [
      ['POST', '/data/acme-datafile.json'], ['GET', '/data/'], ['GET', '/data'], ['GET', '/data/a/b'],
      ['GET', '/data/a/../../v1/runs'], ['PUT', '/json_validator/datafile.schema.json'],
      ['GET', '/json_validator/other.json'], ['GET', '/v1/runs/x/refresh-access-token'],
      ['POST', '/v1/runs/x/y/refresh-access-token'], ['POST', '/v1/runs//refresh-access-token'],
      ['POST', '/v1/runs/x/refresh-access-token/more'], ['GET', '/health'], ['GET', '/'], ['POST', '/v1/auth/login'],
      ['GET', '/DATA/acme-datafile.json'], ['GET', undefined],
    ]) {
      expect([method, url, isRunCall(method, url)]).toEqual([method, url, false]);
    }
  });
});

describe('runnerCalls', () => {
  const fromRunner = (address) => address === RUNNER;

  test('a run\'s call from the runner container goes on to its route', () => {
    const mw = runnerCalls({ fromRunner });
    expect(ask(mw, { path: '/data/acme-datafile.json' }).passed).toBe(true);
    expect(ask(mw, { method: 'POST', path: '/v1/runs/abc/refresh-access-token' }).passed).toBe(true);
  });

  test('anything else from that container is answered 404, and goes no further', () => {
    const mw = runnerCalls({ fromRunner });
    const { passed, res } = ask(mw, { path: '/v1/admin/users' });
    expect(passed).toBe(false);
    expect(res.statusCode).toBe(404);
    expect(res.body).toEqual({ detail: 'Not found.' });
  });

  test('the address is the connection\'s: a forwarding header changes nothing', () => {
    const mw = runnerCalls({ fromRunner });
    const headers = { 'X-Forwarded-For': '203.0.113.9', 'X-Forwarded-Proto': 'https', Forwarded: 'for=203.0.113.9' };
    expect(ask(mw, { path: '/health', headers }).res.statusCode).toBe(404);
  });

  test('a request from any other address is not looked at', () => {
    const mw = runnerCalls({ fromRunner });
    expect(ask(mw, { path: '/v1/admin/users', address: '172.20.0.1' }).passed).toBe(true);
    expect(ask(mw, { path: '/health', address: '127.0.0.1' }).passed).toBe(true);
    expect(ask(mw, { path: '/health', address: null }).passed).toBe(true);
  });

  test('refusals are logged once a minute at most, with their number, and never the path asked', () => {
    let at = 1_000_000;
    const lines = [];
    const mw = runnerCalls({ fromRunner, now: () => at, log: { warn: (fields, text) => lines.push({ fields, text }) } });
    for (let i = 0; i < 50; i += 1) ask(mw, { path: `/v1/secret-${i}` });
    expect(lines).toHaveLength(1);
    expect(lines[0].fields).toEqual({ refused: 1, method: 'GET' });
    at += 61_000;
    ask(mw, { path: '/v1/again' });
    expect(lines).toHaveLength(2);
    expect(lines[1].fields).toEqual({ refused: 50, method: 'GET' });
    expect(JSON.stringify(lines)).not.toContain('secret-');
  });
});

describe('the server', () => {
  const source = fs.readFileSync(path.join(__dirname, '../../src/server.js'), 'utf8');

  test('mounts it before every other middleware that answers, by the connection\'s address', () => {
    const mounted = source.indexOf('runnerCalls({ fromRunner: isRunAgentPeer, log })');
    expect(mounted).toBeGreaterThan(-1);
    for (const later of ['app.use((req, res, next) => {', 'app.use(helmet(', 'app.use(cors(', 'app.use(express.static(']) {
      const at = source.indexOf(later, mounted);
      const before = source.slice(0, mounted).includes(later);
      expect([later, at > mounted, before]).toEqual([later, true, false]);
    }
  });

  test('the calls it lets through are routes of the server', () => {
    expect(source).toContain("app.get('/data/:filename'");
    expect(source).toContain("app.get('/json_validator/datafile.schema.json'");
    expect(source).toContain("app.post('/v1/runs/:runId/refresh-access-token'");
  });
});
