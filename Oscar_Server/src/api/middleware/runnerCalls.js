// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * runnerCalls.js — what the runner container may ask the server (#1474).
 *
 * With RUN_ISOLATION=isolated and the runner agent in a container of its
 * own, the runs' processes reach the server on the Docker network. A run
 * asks three things: its data file, the data file's schema, and a renewed
 * access token. A request from that container's address for anything else
 * is answered 404, whatever its headers say: the pages, the API and the
 * sign-in are not for the place where the runs' code executes.
 *
 * The address is the connection's own (never a forwarding header, which the
 * caller writes). The three routes keep their checks: the run's secret.
 */

const RUN_CALLS = Object.freeze([
  ['GET', /^\/data\/[^/]+$/],
  ['GET', /^\/json_validator\/datafile\.schema\.json$/],
  ['POST', /^\/v1\/runs\/[^/]+\/refresh-access-token$/],
]);

/** Whether `method path` is one of the calls a run makes. */
function isRunCall(method, path) {
  return typeof path === 'string' && RUN_CALLS.some(([m, pattern]) => m === method && pattern.test(path));
}

const REFUSAL_LOG_EVERY_MS = 60_000;

/**
 * @param {{ fromRunner: (address: string) => boolean, log?: object, now?: () => number }} options
 *   fromRunner: whether a connection's address is the runner container's.
 */
function runnerCalls({ fromRunner, log, now = Date.now }) {
  let refused = 0;
  let saidAt = 0;
  return function runnerCallsOnly(req, res, next) {
    if (!fromRunner(req.socket?.remoteAddress) || isRunCall(req.method, req.path)) return next();
    // One line a minute at most, with the count: such requests may come in number.
    refused += 1;
    if (now() - saidAt >= REFUSAL_LOG_EVERY_MS) {
      log?.warn?.({ refused, method: req.method }, 'A request from the runner container for something a run does not ask was answered 404');
      saidAt = now();
      refused = 0;
    }
    return res.status(404).set('Connection', 'close').json({ detail: 'Not found.' });
  };
}

module.exports = { runnerCalls, isRunCall };
