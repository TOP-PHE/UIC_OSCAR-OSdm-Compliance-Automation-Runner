// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * What the server's process is started with (#1719): the public listener's
 * two time-outs, read from the environment, and what the start says of the
 * heap and of the thread pool.
 */

const http = require('node:http');
const v8 = require('node:v8');
const S = require('../../src/utils/processSettings');
const { CHILD_ENV_ALLOWLIST, childBaseEnv } = require('../../src/worker/childEnv');

describe('listenerTimeouts()', () => {
  test('nothing named: 95 s of keep-alive, 100 s for the headers, nothing to say', () => {
    expect(S.listenerTimeouts({})).toEqual({ keepAliveTimeoutMs: 95000, headersTimeoutMs: 100000, notices: [] });
    expect(S.listenerTimeouts({ KEEP_ALIVE_TIMEOUT_MS: '', HEADERS_TIMEOUT_MS: '' })).toEqual({ keepAliveTimeoutMs: 95000, headersTimeoutMs: 100000, notices: [] });
    expect([S.DEFAULT_KEEP_ALIVE_MS, S.DEFAULT_HEADERS_MS]).toEqual([95000, 100000]);
  });

  test('the keep-alive is longer than the 90 s a proxy keeps an idle connection, the headers\' time-out longer still', () => {
    const { keepAliveTimeoutMs, headersTimeoutMs } = S.listenerTimeouts({});
    expect(keepAliveTimeoutMs).toBeGreaterThan(90000);
    expect(headersTimeoutMs).toBeGreaterThan(keepAliveTimeoutMs);
  });

  test('the values named are taken', () => {
    expect(S.listenerTimeouts({ KEEP_ALIVE_TIMEOUT_MS: '65000', HEADERS_TIMEOUT_MS: '66000' }))
      .toEqual({ keepAliveTimeoutMs: 65000, headersTimeoutMs: 66000, notices: [] });
    expect(S.listenerTimeouts({ KEEP_ALIVE_TIMEOUT_MS: ' 65000 ' }).keepAliveTimeoutMs).toBe(65000);
  });

  test('from one second to ten minutes, at the bounds and one past them', () => {
    expect(S.listenerTimeouts({ KEEP_ALIVE_TIMEOUT_MS: '1000' }).keepAliveTimeoutMs).toBe(1000);
    expect(S.listenerTimeouts({ KEEP_ALIVE_TIMEOUT_MS: '600000' }).keepAliveTimeoutMs).toBe(600000);
    expect(S.listenerTimeouts({ HEADERS_TIMEOUT_MS: '600000' }).headersTimeoutMs).toBe(600000);
    for (const raw of ['999', '600001']) {
      expect(S.listenerTimeouts({ KEEP_ALIVE_TIMEOUT_MS: raw })).toEqual({
        keepAliveTimeoutMs: 95000, headersTimeoutMs: 100000,
        notices: ['KEEP_ALIVE_TIMEOUT_MS must be a whole number of milliseconds from 1000 to 600000: 95000 is used.'],
      });
    }
    expect([S.MIN_MS, S.MAX_MS]).toEqual([1000, 600000]);
  });

  test.each(['95s', '95.5', '-95000', '1e5', '0x1000', 'abc', ' ', '95000ms', '9500000000'])('a value that is no whole number of milliseconds (%j): the default, and a line that says so', (raw) => {
    expect(S.listenerTimeouts({ KEEP_ALIVE_TIMEOUT_MS: raw })).toEqual({
      keepAliveTimeoutMs: 95000, headersTimeoutMs: 100000,
      notices: ['KEEP_ALIVE_TIMEOUT_MS must be a whole number of milliseconds from 1000 to 600000: 95000 is used.'],
    });
    expect(S.listenerTimeouts({ HEADERS_TIMEOUT_MS: raw })).toEqual({
      keepAliveTimeoutMs: 95000, headersTimeoutMs: 100000,
      notices: ['HEADERS_TIMEOUT_MS must be a whole number of milliseconds from 1000 to 600000: 100000 is used.'],
    });
  });

  test('a value that is not text is not taken', () => {
    expect(S.listenerTimeouts({ KEEP_ALIVE_TIMEOUT_MS: 65000 }).keepAliveTimeoutMs).toBe(95000);
  });

  test('a keep-alive longer than the headers\' default takes the headers\' time-out with it, without a word', () => {
    expect(S.listenerTimeouts({ KEEP_ALIVE_TIMEOUT_MS: '120000' })).toEqual({ keepAliveTimeoutMs: 120000, headersTimeoutMs: 125000, notices: [] });
    expect(S.listenerTimeouts({ KEEP_ALIVE_TIMEOUT_MS: '100000' })).toEqual({ keepAliveTimeoutMs: 100000, headersTimeoutMs: 105000, notices: [] });
    expect(S.listenerTimeouts({ KEEP_ALIVE_TIMEOUT_MS: '99999' }).headersTimeoutMs).toBe(100000);
    expect(S.HEADERS_MARGIN_MS).toBe(5000);
  });

  test('a headers\' time-out named no longer than the keep-alive: five seconds more than it, and a line that says so', () => {
    expect(S.listenerTimeouts({ HEADERS_TIMEOUT_MS: '60000' })).toEqual({
      keepAliveTimeoutMs: 95000, headersTimeoutMs: 100000,
      notices: ['HEADERS_TIMEOUT_MS must be longer than KEEP_ALIVE_TIMEOUT_MS (95000): 100000 is used.'],
    });
    expect(S.listenerTimeouts({ KEEP_ALIVE_TIMEOUT_MS: '30000', HEADERS_TIMEOUT_MS: '30000' })).toEqual({
      keepAliveTimeoutMs: 30000, headersTimeoutMs: 35000,
      notices: ['HEADERS_TIMEOUT_MS must be longer than KEEP_ALIVE_TIMEOUT_MS (30000): 35000 is used.'],
    });
    expect(S.listenerTimeouts({ KEEP_ALIVE_TIMEOUT_MS: '30000', HEADERS_TIMEOUT_MS: '30001' }).notices).toEqual([]);
  });

  test('two values that cannot be used: two lines', () => {
    expect(S.listenerTimeouts({ KEEP_ALIVE_TIMEOUT_MS: 'x', HEADERS_TIMEOUT_MS: 'y' }).notices).toHaveLength(2);
  });

  test('a headers\' time-out that cannot be used, beside a longer keep-alive: one line, about the value, and the keep-alive\'s five seconds more', () => {
    expect(S.listenerTimeouts({ KEEP_ALIVE_TIMEOUT_MS: '120000', HEADERS_TIMEOUT_MS: 'soon' })).toEqual({
      keepAliveTimeoutMs: 120000, headersTimeoutMs: 125000,
      notices: ['HEADERS_TIMEOUT_MS must be a whole number of milliseconds from 1000 to 600000: 100000 is used.'],
    });
  });

  test('read from the process\'s environment when none is given', () => {
    const saved = { keep: process.env.KEEP_ALIVE_TIMEOUT_MS, headers: process.env.HEADERS_TIMEOUT_MS, pool: process.env.UV_THREADPOOL_SIZE };
    try {
      process.env.KEEP_ALIVE_TIMEOUT_MS = '70000';
      process.env.HEADERS_TIMEOUT_MS = '71000';
      process.env.UV_THREADPOOL_SIZE = '9';
      expect(S.listenerTimeouts()).toEqual({ keepAliveTimeoutMs: 70000, headersTimeoutMs: 71000, notices: [] });
      expect(S.threadPoolSize()).toBe(9);
      expect(S.startSettings()).toMatchObject({ keepAliveTimeoutMs: 70000, headersTimeoutMs: 71000, threadPoolSize: 9 });
    } finally {
      for (const [name, value] of [['KEEP_ALIVE_TIMEOUT_MS', saved.keep], ['HEADERS_TIMEOUT_MS', saved.headers], ['UV_THREADPOOL_SIZE', saved.pool]]) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });
});

describe('applyListenerTimeouts()', () => {
  test('sets the two on a listener and gives it back', () => {
    const server = http.createServer();
    const given = S.applyListenerTimeouts(server, { keepAliveTimeoutMs: 95000, headersTimeoutMs: 100000 });
    expect(given).toBe(server);
    expect([server.keepAliveTimeout, server.headersTimeout]).toEqual([95000, 100000]);
  });

  test('Node\'s own, which the server no longer keeps on its public listener, are shorter than a proxy\'s 90 s', () => {
    const server = http.createServer();
    expect(server.keepAliveTimeout).toBeLessThan(90000);
    expect(server.headersTimeout).toBeLessThan(90000);
  });
});

describe('threadPoolSize()', () => {
  test.each([
    [{}, 4], [{ UV_THREADPOOL_SIZE: '' }, 4], [{ UV_THREADPOOL_SIZE: 'many' }, 4], [{ UV_THREADPOOL_SIZE: '0' }, 4], [{ UV_THREADPOOL_SIZE: '-3' }, 4],
    [{ UV_THREADPOOL_SIZE: '1' }, 1], [{ UV_THREADPOOL_SIZE: '16' }, 16], [{ UV_THREADPOOL_SIZE: '1024' }, 1024], [{ UV_THREADPOOL_SIZE: '1025' }, 1024], [{ UV_THREADPOOL_SIZE: '16 threads' }, 16],
  ])('%j → %i', (env, threads) => {
    expect(S.threadPoolSize(env)).toBe(threads);
  });

  test('libuv\'s own four, and the most it takes', () => {
    expect([S.LIBUV_THREADS, S.LIBUV_MAX_THREADS]).toEqual([4, 1024]);
  });
});

describe('heapLimitMb() and startSettings()', () => {
  test('the ceiling V8 holds, in MB', () => {
    expect(S.heapLimitMb({ heap_size_limit: 2048 * 1024 * 1024 })).toBe(2048);
    expect(S.heapLimitMb({ heap_size_limit: 1536.4 * 1024 * 1024 })).toBe(1536);
    expect(S.heapLimitMb({ heap_size_limit: 1536.6 * 1024 * 1024 })).toBe(1537);
    expect(S.heapLimitMb()).toBe(Math.round(v8.getHeapStatistics().heap_size_limit / (1024 * 1024)));
  });

  test('the four figures the start says, and nothing else', () => {
    expect(S.startSettings({ UV_THREADPOOL_SIZE: '16' }, { heap_size_limit: 640 * 1024 * 1024 }))
      .toEqual({ keepAliveTimeoutMs: 95000, headersTimeoutMs: 100000, heapLimitMb: 640, threadPoolSize: 16 });
    expect(S.startSettings({ KEEP_ALIVE_TIMEOUT_MS: '20000', HEADERS_TIMEOUT_MS: '21000' }, { heap_size_limit: 1024 * 1024 }))
      .toEqual({ keepAliveTimeoutMs: 20000, headersTimeoutMs: 21000, heapLimitMb: 1, threadPoolSize: 4 });
  });
});

describe('a run\'s processes do not get the server\'s process settings', () => {
  test('the heap\'s ceiling, the thread pool and the time-outs are not among what a child process inherits', () => {
    const server = { PATH: '/usr/bin', NODE_OPTIONS: '--max-old-space-size=640', UV_THREADPOOL_SIZE: '16', KEEP_ALIVE_TIMEOUT_MS: '95000', HEADERS_TIMEOUT_MS: '100000' };
    expect(childBaseEnv(server)).toEqual({ PATH: '/usr/bin' });
    for (const name of ['NODE_OPTIONS', 'UV_THREADPOOL_SIZE', 'KEEP_ALIVE_TIMEOUT_MS', 'HEADERS_TIMEOUT_MS']) expect(CHILD_ENV_ALLOWLIST).not.toContain(name);
  });
});
