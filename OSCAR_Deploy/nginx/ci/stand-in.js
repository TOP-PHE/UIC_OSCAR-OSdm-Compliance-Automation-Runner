#!/usr/bin/env node
// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * stand-in.js: a stand-in for OSCAR's public listener, for the CI job "nginx
 * example (the VPS's proxy)" (.github/workflows/ci-kubernetes.yml), which
 * runs OSCAR_Deploy/nginx/oscar.conf.example on Ubuntu's nginx in front of
 * it (#1727).
 *
 *   node stand-in.js <folder> [port]
 *
 * What it has of the server:
 * - HTTP/1.1 on 127.0.0.1, with the server's own two time-outs
 *   (utils/processSettings.js: an idle connection is kept 95 s), so that the
 *   job sees which of the proxy and the server closes an idle connection.
 * - Paths read without regard to case, as OSCAR's routes are.
 *
 * What it says of its connections, which is what the job reads:
 * - every answer carries X-Stand-In-Connection (the number of the connection
 *   it came on, counted from 1) and X-Stand-In-Request (the number of the
 *   request on that connection): two answers with the same connection came
 *   over one connection;
 * - GET /__connections lists them: { id, requests, open, closedBy, idleMs }.
 *   closedBy is "peer" when the other end closed first (the proxy), "server"
 *   when this end did (its keep-alive ran out); idleMs is the time between
 *   the connection's last answer and its end.
 *
 * The files of the folder are read once, at the start: a request names an
 * entry of that list, never a path of the disk.
 */

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const { listenerTimeouts, applyListenerTimeouts } = require('../../../Oscar_Server/src/utils/processSettings');

const TYPES = {
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.txt': 'text/plain; charset=utf-8',
};
const MAX_FILES = 200;

/** The files of a folder as { '/lower/case/path': { type, body } }; a folder's index.html also answers the folder's own path. */
function filesOf(folder) {
  const files = new Map();
  const walk = (dir, prefix) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (files.size >= MAX_FILES) return;
      const full = path.join(dir, entry.name);
      const url = `${prefix}/${entry.name}`.toLowerCase();
      if (entry.isDirectory()) {
        walk(full, url);
      } else if (entry.isFile()) {
        const file = { type: TYPES[path.extname(entry.name).toLowerCase()] || 'application/octet-stream', body: fs.readFileSync(full) };
        files.set(url, file);
        if (entry.name.toLowerCase() === 'index.html') {
          files.set(prefix.toLowerCase() || '/', file);
          files.set(`${prefix}/`.toLowerCase(), file);
        }
      }
    }
  };
  walk(folder, '');
  return files;
}

/**
 * The stand-in: an http.Server that is not listening yet.
 * @param {string} folder  the folder whose files it serves
 * @param {{ env?: object, now?: () => number }} [options]  the environment the time-outs are read from (none by default: the server's own defaults)
 */
function createStandIn(folder, { env = {}, now = Date.now } = {}) {
  const files = filesOf(folder);
  const connections = [];
  const server = http.createServer((req, res) => {
    const connection = req.socket.standIn;
    connection.requests += 1;
    res.setHeader('X-Stand-In-Connection', String(connection.id));
    res.setHeader('X-Stand-In-Request', String(connection.requests));
    res.on('finish', () => { connection.lastAnswerAt = now(); });
    const pathname = new URL(req.url, 'http://stand-in.invalid').pathname.toLowerCase();
    if (pathname === '/__connections') {
      const body = JSON.stringify(connections.map(({ id, requests, open, closedBy, idleMs }) => ({ id, requests, open, closedBy, idleMs })));
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
      res.end(body);
      return;
    }
    const file = files.get(pathname);
    if (!file || (req.method !== 'GET' && req.method !== 'HEAD')) {
      res.writeHead(file ? 405 : 404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(file ? 'method not allowed\n' : 'not found\n');
      return;
    }
    res.writeHead(200, { 'Content-Type': file.type, 'Content-Length': file.body.length });
    // For a HEAD request Node sends the head alone.
    res.end(file.body);
  });
  server.on('connection', (socket) => {
    const connection = { id: connections.length + 1, requests: 0, open: true, closedBy: null, idleMs: null, lastAnswerAt: now(), peerEnded: false };
    connections.push(connection);
    socket.standIn = connection;
    socket.on('end', () => { connection.peerEnded = true; });
    socket.on('close', () => {
      connection.open = false;
      connection.closedBy = connection.peerEnded ? 'peer' : 'server';
      connection.idleMs = now() - connection.lastAnswerAt;
    });
  });
  applyListenerTimeouts(server, listenerTimeouts(env));
  return server;
}

module.exports = { createStandIn, filesOf };

// The command line, as the CI job starts it.
if (require.main === module) {
  const [folder, port = '3001'] = process.argv.slice(2);
  if (!folder || !/^\d{1,5}$/.test(port)) {
    console.error('usage: node stand-in.js <folder> [port]');
    process.exit(2);
  }
  const server = createStandIn(folder);
  server.listen(Number(port), '127.0.0.1', () => {
    console.log(`stand-in for OSCAR on 127.0.0.1:${port}: an idle connection is kept ${server.keepAliveTimeout} ms`);
  });
}
