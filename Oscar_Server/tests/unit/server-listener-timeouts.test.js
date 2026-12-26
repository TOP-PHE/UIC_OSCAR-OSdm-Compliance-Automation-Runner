// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * The server's listeners as it starts them (#1719): the public one keeps an
 * idle connection 95 s and waits 100 s for a request's headers, or what the
 * environment names; the internal one keeps Node's own. The start says the
 * process's settings in one line.
 */

const http = require('node:http');
const v8 = require('node:v8');
const { loadServer, closeLoadedServers } = require('../helpers/loaded-server');

const NAMES = ['PORT', 'INTERNAL_PORT', 'KEEP_ALIVE_TIMEOUT_MS', 'HEADERS_TIMEOUT_MS', 'UV_THREADPOOL_SIZE'];
const saved = {};
beforeAll(() => { for (const name of NAMES) saved[name] = process.env[name]; });
afterAll(() => {
  for (const name of NAMES) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
});
afterAll(closeLoadedServers);

// A load of the server of its own, with these variables, and what its
// logger was told once it listens.
async function started(env) {
  jest.resetModules();
  for (const name of NAMES) delete process.env[name];
  Object.assign(process.env, { PORT: '0', ...env });
  const log = require('../../src/utils/logger');
  const info = jest.spyOn(log, 'info');
  const warn = jest.spyOn(log, 'warn');
  const app = loadServer();
  // listen() has bound its port when it returns; what it was given to call is
  // called in a later turn.
  await new Promise((resolve) => { setImmediate(resolve); });
  expect(app._httpServers.map((listener) => listener.listening)).toEqual(app._httpServers.map(() => true));
  const said = info.mock.calls.filter((call) => call[1] === 'Process settings').map((call) => call[0]);
  return { listeners: app._httpServers, said, warned: warn.mock.calls.map((call) => call[0]) };
}

const NODE = (() => {
  const server = http.createServer();
  return { keepAliveTimeout: server.keepAliveTimeout, headersTimeout: server.headersTimeout };
})();
const HEAP_MB = Math.round(v8.getHeapStatistics().heap_size_limit / (1024 * 1024));

describe('the listeners of a server that names nothing', () => {
  let server;
  beforeAll(async () => { server = await started({ INTERNAL_PORT: '0' }); });

  test('the public one keeps an idle connection 95 s and waits 100 s for the headers', () => {
    expect(server.listeners).toHaveLength(2);
    expect(server.listeners[0].keepAliveTimeout).toBe(95000);
    expect(server.listeners[0].headersTimeout).toBe(100000);
  });

  test('the internal one keeps Node\'s own', () => {
    expect(server.listeners[1].keepAliveTimeout).toBe(NODE.keepAliveTimeout);
    expect(server.listeners[1].headersTimeout).toBe(NODE.headersTimeout);
    expect(NODE.keepAliveTimeout).toBeLessThan(95000);
  });

  test('the start says the time-outs, the heap\'s ceiling and the thread pool, once', () => {
    expect(server.said).toEqual([{ keepAliveTimeoutMs: 95000, headersTimeoutMs: 100000, heapLimitMb: HEAP_MB, threadPoolSize: 4 }]);
    expect(server.warned.filter((line) => /TIMEOUT_MS/.test(String(line)))).toEqual([]);
  });
});

describe('the listeners of a server whose environment names them', () => {
  test('the values named are the public listener\'s, and are said', async () => {
    const server = await started({ KEEP_ALIVE_TIMEOUT_MS: '120000', HEADERS_TIMEOUT_MS: '130000', UV_THREADPOOL_SIZE: '16' });
    expect(server.listeners).toHaveLength(1);
    expect(server.listeners[0].keepAliveTimeout).toBe(120000);
    expect(server.listeners[0].headersTimeout).toBe(130000);
    expect(server.said).toEqual([{ keepAliveTimeoutMs: 120000, headersTimeoutMs: 130000, heapLimitMb: HEAP_MB, threadPoolSize: 16 }]);
  });

  test('a value that cannot be used: the server starts with the default and says so', async () => {
    const server = await started({ KEEP_ALIVE_TIMEOUT_MS: 'ninety', HEADERS_TIMEOUT_MS: '2000' });
    expect(server.listeners[0].keepAliveTimeout).toBe(95000);
    expect(server.listeners[0].headersTimeout).toBe(100000);
    expect(server.warned.filter((line) => /TIMEOUT_MS/.test(String(line)))).toEqual([
      'KEEP_ALIVE_TIMEOUT_MS must be a whole number of milliseconds from 1000 to 600000: 95000 is used.',
      'HEADERS_TIMEOUT_MS must be longer than KEEP_ALIVE_TIMEOUT_MS (95000): 100000 is used.',
    ]);
    expect(server.said).toHaveLength(1);
  });
});
