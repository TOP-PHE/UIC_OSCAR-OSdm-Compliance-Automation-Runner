// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * processSettings.js — what the server's process is started with (#1719),
 * pure: the two time-outs of the public listener, and what the server says at
 * its start of its heap and of its thread pool.
 *
 * - KEEP_ALIVE_TIMEOUT_MS (95000): how long the public listener keeps a
 *   connection nothing is sent on. Longer than the proxy in front keeps one
 *   (Traefik: 90 s), so that the proxy is the one that closes it. The other
 *   way round, a request the proxy sends on a connection the server has just
 *   closed is answered 502 by the proxy.
 * - HEADERS_TIMEOUT_MS (100000): how long a request's headers may take to
 *   arrive. Node asks that it be longer than the keep-alive.
 * - The heap's ceiling (Node's --max-old-space-size) and the thread pool
 *   (libuv's UV_THREADPOOL_SIZE) are read before any of this code runs: the
 *   deployment files name them, and the server says what it was given.
 *
 * A value that cannot be used is not a reason to stay down: the default is
 * taken, and the start says so.
 */

const v8 = require('node:v8');

const DEFAULT_KEEP_ALIVE_MS = 95_000;
const DEFAULT_HEADERS_MS = 100_000;
// A time-out is from one second to ten minutes.
const MIN_MS = 1000;
const MAX_MS = 600_000;
// How much longer than the keep-alive the headers' time-out is when the one
// named is not.
const HEADERS_MARGIN_MS = 5000;
// libuv's own number of threads when none is named, and the most it takes.
const LIBUV_THREADS = 4;
const LIBUV_MAX_THREADS = 1024;
const MB = 1024 * 1024;

// A whole number of milliseconds within the bounds, or null.
function millisecondsOf(raw) {
  if (typeof raw !== 'string' || !/^\d{1,9}$/.test(raw.trim())) return null;
  const value = Number(raw.trim());
  return value >= MIN_MS && value <= MAX_MS ? value : null;
}

// One time-out: the value named, or the default with a line that says why.
function timeoutOf(env, name, fallback, notices) {
  const raw = env[name];
  if (raw === undefined || raw === '') return { value: fallback, named: false };
  const value = millisecondsOf(raw);
  if (value !== null) return { value, named: true };
  notices.push(`${name} must be a whole number of milliseconds from ${MIN_MS} to ${MAX_MS}: ${fallback} is used.`);
  return { value: fallback, named: false };
}

/**
 * The public listener's time-outs, from the environment.
 * @returns {{ keepAliveTimeoutMs: number, headersTimeoutMs: number, notices: string[] }}
 *   `notices`: one line for each value that could not be used.
 */
function listenerTimeouts(env = process.env) {
  const notices = [];
  const keepAlive = timeoutOf(env, 'KEEP_ALIVE_TIMEOUT_MS', DEFAULT_KEEP_ALIVE_MS, notices);
  const headers = timeoutOf(env, 'HEADERS_TIMEOUT_MS', DEFAULT_HEADERS_MS, notices);
  let headersTimeoutMs = headers.value;
  if (headersTimeoutMs <= keepAlive.value) {
    headersTimeoutMs = keepAlive.value + HEADERS_MARGIN_MS;
    if (headers.named) notices.push(`HEADERS_TIMEOUT_MS must be longer than KEEP_ALIVE_TIMEOUT_MS (${keepAlive.value}): ${headersTimeoutMs} is used.`);
  }
  return { keepAliveTimeoutMs: keepAlive.value, headersTimeoutMs, notices };
}

/** Sets the two time-outs on a listener (an http.Server), and gives it back. */
function applyListenerTimeouts(server, { keepAliveTimeoutMs, headersTimeoutMs }) {
  server.keepAliveTimeout = keepAliveTimeoutMs;
  server.headersTimeout = headersTimeoutMs;
  return server;
}

/** The threads of libuv's pool: the number named, as libuv reads it, else its own four. */
function threadPoolSize(env = process.env) {
  const named = Number.parseInt(env.UV_THREADPOOL_SIZE, 10);
  if (!Number.isInteger(named) || named < 1) return LIBUV_THREADS;
  return Math.min(named, LIBUV_MAX_THREADS);
}

/** The heap's ceiling in MB, as V8 holds it. */
function heapLimitMb(statistics = v8.getHeapStatistics()) {
  return Math.round(statistics.heap_size_limit / MB);
}

/** What the server says of its process at its start. */
function startSettings(env = process.env, statistics = undefined) {
  const { keepAliveTimeoutMs, headersTimeoutMs } = listenerTimeouts(env);
  return { keepAliveTimeoutMs, headersTimeoutMs, heapLimitMb: heapLimitMb(statistics), threadPoolSize: threadPoolSize(env) };
}

module.exports = {
  listenerTimeouts, applyListenerTimeouts, threadPoolSize, heapLimitMb, startSettings,
  DEFAULT_KEEP_ALIVE_MS, DEFAULT_HEADERS_MS, MIN_MS, MAX_MS, HEADERS_MARGIN_MS, LIBUV_THREADS, LIBUV_MAX_THREADS,
};
