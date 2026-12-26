// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * runnerMetrics.js — the runner container's load in OSCAR's /metrics (#1129).
 *
 * With RUN_ISOLATION=isolated a run's processes are the runner container's:
 * the server's own count of its child processes (hostMetrics.js) reads 0,
 * and the runner's memory, which has a limit of its own, shows nowhere. The
 * runner agent answers a status request (runner-agent/protocol.js) with four
 * figures; this module asks it when Prometheus reads /metrics and writes
 * them as plain lines.
 *
 * - Asked in isolated mode only, with the settings the launcher uses.
 * - One question at a time, and its answer kept CACHE_MS: several readers of
 *   /metrics make one connection.
 * - It never throws and never waits past TIMEOUT_MS. An agent that cannot be
 *   reached, refuses, or answers something else gives null: no line is
 *   written then, since a figure that could not be read must not read 0.
 * - Figures only. Nothing of a run is asked or answered.
 */

const net = require('node:net');
const P = require('../runner-agent/protocol');
const { family } = require('./hostMetrics');

const CACHE_MS = 10_000;
const TIMEOUT_MS = 1500;

/**
 * Asks the agent at { host, port } for its figures. Resolves the four
 * figures (each a number or null), or null when there is no such answer in
 * time. Never rejects.
 */
function askAgent({ host, port, token }, { timeoutMs = TIMEOUT_MS, connect = net.connect } = {}) {
  return new Promise((resolve) => {
    let done = false;
    let socket = null;
    const finish = (value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket?.destroy();
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    try {
      socket = connect(port, host, () => socket.write(P.line({ v: P.VERSION, token, kind: P.STATUS_KIND })));
    } catch {
      finish(null);
      return;
    }
    // The first line is the answer, whatever it is: figures, or nothing.
    socket.on('data', P.lineReader((text) => {
      let msg = null;
      try { msg = JSON.parse(text); } catch { msg = null; }
      finish(P.statusFigures(msg));
    }, () => finish(null)));
    socket.on('error', () => finish(null));
    socket.on('close', () => finish(null));
  });
}

// The settings of the runner agent, as worker/launcher.js reads them, when
// runs are started through it; null in any other mode or with settings no
// run could start with.
function agentOf(env) {
  if (String(env.RUN_ISOLATION || 'local').trim().toLowerCase() !== 'isolated') return null;
  const token = env.RUN_AGENT_TOKEN || '';
  const port = Number.parseInt(env.RUN_AGENT_PORT || '3002', 10);
  if (token.length < P.MIN_TOKEN_LENGTH || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { host: env.RUN_AGENT_HOST || '127.0.0.1', port, token };
}

let kept = null;      // { at, value } of the last answer
let pending = null;   // the question going

/**
 * The runner container's figures, or null: asked of the agent in isolated
 * mode, and kept CACHE_MS. `ask` and `now` are for tests.
 */
async function runnerStatus({ env = process.env, ask = askAgent, now = Date.now } = {}) {
  const agent = agentOf(env);
  if (!agent) return null;
  if (kept && now() - kept.at < CACHE_MS) return kept.value;
  if (!pending) {
    pending = Promise.resolve()
      .then(() => ask(agent))
      .catch(() => null)
      .then((value) => {
        kept = { at: now(), value: value ?? null };
        pending = null;
        return kept.value;
      });
  }
  return pending;
}

/** The figures in Prometheus's text format, appended to OSCAR's /metrics; '' without figures. */
function runnerMetricsText(status) {
  const s = status || {};
  const lines = [
    ...family('oscar_runner_processes', 'gauge', 'Processes the runner container runs for runs (RUN_ISOLATION=isolated).', [['', s.processes]]),
    ...family('oscar_runner_processes_resident_memory_bytes', 'gauge', 'Resident memory of the processes the runner container runs for runs.', [['', s.residentBytes]]),
    ...family('oscar_runner_memory_bytes', 'gauge', 'Memory the runner container uses (cgroup).', [['', s.memoryBytes]]),
    ...family('oscar_runner_memory_limit_bytes', 'gauge', 'Memory limit of the runner container (cgroup), when it has one.', [['', s.memoryLimitBytes]]),
  ];
  return lines.length === 0 ? '' : `${lines.join('\n')}\n`;
}

/** Forgets what was kept (tests). */
function forget() {
  kept = null;
  pending = null;
}

module.exports = { runnerStatus, runnerMetricsText, askAgent, agentOf, forget, CACHE_MS, TIMEOUT_MS };
