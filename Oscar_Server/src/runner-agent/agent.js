// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * The runner agent (run isolation, option 2b). Runs in a container of its own,
 * next to the server (same pod, or `network_mode: service:oscar`), with the
 * runs' working folders and the collection, and NOTHING of the server: no
 * data folder, no database, no ENCRYPTION_KEY, no JWT secret. It starts the
 * two kinds of process a run needs (worker/launcher.js) when the server asks,
 * and streams their output back.
 *
 * Settings (environment):
 *   RUN_AGENT_TOKEN        the secret the server sends (32 characters or more)
 *   RUN_WORKSPACES_DIR     the runs' working folders (shared with the server)
 *   RUN_AGENT_HOST/PORT    where to listen (default 127.0.0.1:3002)
 *   RUN_AGENT_MAX_PROCESSES  at most this many processes at once (default 60)
 *   BRU_CMD                the Bruno CLI
 *
 * It refuses to start while it can see any of the server's secrets or its
 * database (startupProblem()): that is what makes it an isolation, so a
 * deployment that mounts too much is told at once.
 *
 * A run's processes end with it (#1474): each process started here leads a
 * process group, which is what gets stopped (worker/processGroup.js), and
 * what a run left behind outside its group is removed when the process ends
 * and every LEFTOVERS_SWEEP_MS (leftovers.js; only where the agent is the
 * container's first process).
 *
 * It also says how loaded its container is (#1129): a status request is
 * answered the number of processes it runs, their resident memory added up
 * and the container's memory and limit (cgroup). Figures only: never a run's
 * id, a name, a path or an argument.
 */

const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { StringDecoder } = require('node:string_decoder');
const P = require('./protocol');
const { launchLocal } = require('../worker/launcher');
const { childBaseEnv } = require('../worker/childEnv');
const { signalGroup } = require('../worker/processGroup');
const { removeLeftovers } = require('./leftovers');
const { containerMemory, residentOfAll } = require('../utils/hostMetrics');

const LEFTOVERS_SWEEP_MS = 30_000;

// What the agent must never hold: the server's secrets, and its database.
// A server secret, or the file holding one (#1430): seeing either, the agent
// does not start.
const SERVER_SECRET_NAMES = ['ENCRYPTION_KEY', 'JWT_SECRET', 'SMTP_PASS', 'METRICS_TOKEN', 'BOOTSTRAP_TOKEN', 'PLATFORM_BOOTSTRAP_TOKEN'];
const SERVER_SECRETS = Object.freeze([...SERVER_SECRET_NAMES, ...SERVER_SECRET_NAMES.map(name => `${name}_FILE`)]);
const SERVER_DATABASES = Object.freeze(['/app/data/oscar.db']);

/** Why the agent may not start with these settings, or null. */
function startupProblem(env = process.env, exists = fs.existsSync) {
  if (typeof env.RUN_AGENT_TOKEN !== 'string' || env.RUN_AGENT_TOKEN.length < P.MIN_TOKEN_LENGTH) {
    return `RUN_AGENT_TOKEN is missing or shorter than ${P.MIN_TOKEN_LENGTH} characters.`;
  }
  if (!env.RUN_WORKSPACES_DIR) return 'RUN_WORKSPACES_DIR is not set: the agent needs the runs\' working folders.';
  const held = SERVER_SECRETS.filter((k) => env[k] !== undefined && env[k] !== '');
  if (held.length > 0) return `The agent can see the server's ${held.join(', ')}: give it none of the server's settings.`;
  const databases = [env.OSCAR_DB_PATH, ...SERVER_DATABASES].filter(Boolean);
  const seen = databases.find((p) => exists(p));
  if (seen) return `The agent can see the server's database (${seen}): do not mount the data folder in its container.`;
  return null;
}

/**
 * What a status request is answered (#1129): the processes going, counted,
 * their resident memory, and the container's memory and its limit. A figure
 * that cannot be read is null.
 */
function figuresOf(pids, readFile = fs.readFileSync) {
  const container = containerMemory(readFile) || {};
  return {
    processes: pids.length,
    residentBytes: residentOfAll(pids, { readFile }),
    memoryBytes: container.used ?? null,
    memoryLimitBytes: container.limit ?? null,
  };
}

/**
 * Creates the agent's server (not listening yet).
 * @param {{ token: string, workspacesDir: string, maxProcesses?: number, log?: object,
 *           sweepMs?: number, leftovers?: Function, figures?: Function }} options
 */
function createAgent({ token, workspacesDir, maxProcesses = 60, log = console, sweepMs = LEFTOVERS_SWEEP_MS, leftovers = removeLeftovers, figures = figuresOf }) {
  const running = new Set();
  const going = () => [...running].filter((c) => c.exitCode === null && c.signalCode === null).map((c) => c.pid);

  // What the runs that are over left behind. The processes of the runs still
  // going, and what descends from them, are not touched.
  const sweep = () => {
    const live = new Set(going());
    let removed = 0;
    try { removed = leftovers({ live }); } catch { removed = 0; }
    if (removed > 0) log.warn?.(`[runner-agent] removed ${removed} process(es) a run left behind`);
  };

  const server = net.createServer((socket) => {
    let child = null;
    let ended = false;
    const send = (msg) => { if (!socket.destroyed && !socket.writableEnded) socket.write(P.line(msg)); };
    const refuse = (reason) => { send({ t: 'refused', reason }); socket.end(); ended = true; };
    const stop = (signal) => {
      if (!child || child.exitCode !== null || child.signalCode !== null) return;
      signalGroup(child, signal);         // the process and what it started
    };

    socket.on('data', P.lineReader((text) => {
      let msg;
      try { msg = JSON.parse(text); } catch { return refuse('not JSON'); }
      if (child) {
        const signal = P.killSignalOf(msg);
        if (signal) stop(signal);
        return undefined;
      }
      if (ended) return undefined;
      return start(msg);
    }, () => refuse('line too long')));

    // A status request: one line back, then the connection is done.
    function status(msg) {
      const checked = P.checkStatusRequest(msg, { token });
      if (!checked.ok) return refuse(checked.reason);
      let answer = null;
      try { answer = P.statusFigures({ t: 'status', ...figures(going()) }); } catch { answer = null; }
      if (!answer) return refuse('status not available');
      send({ t: 'status', ...answer });
      socket.end();
      ended = true;
      return undefined;
    }

    function start(msg) {
      if (msg !== null && typeof msg === 'object' && msg.kind === P.STATUS_KIND) return status(msg);
      const checked = P.checkRequest(msg, { token, workspacesDir });
      if (!checked.request) return refuse(checked.reason);
      const { kind, args, cwd, env } = checked.request;
      // The folder must exist, as itself: no symbolic link out of the volume.
      let real = null;
      try { real = fs.realpathSync(cwd); } catch { real = null; }
      if (real !== cwd || !fs.statSync(cwd).isDirectory()) return refuse('not a run folder');
      if (running.size >= maxProcesses) return refuse('too many processes');
      try {
        child = launchLocal(kind, { args, cwd, env: { ...childBaseEnv(), ...env } });
      } catch (err) {
        return refuse(`could not start: ${String(err.message).slice(0, 200)}`);
      }
      running.add(child);
      send({ t: 'started' });
      // A piece of output may end inside a character: it is sent once whole.
      const textOf = { out: new StringDecoder('utf8'), err: new StringDecoder('utf8') };
      const pass = (t, piece) => {
        const d = textOf[t].write(piece);
        if (d !== '') send({ t, d });
      };
      child.stdout.on('data', (c) => pass('out', c));
      child.stderr.on('data', (c) => pass('err', c));
      child.on('error', (err) => {
        running.delete(child);
        send({ t: 'refused', reason: `process error: ${String(err.message).slice(0, 200)}` });
        socket.end();
      });
      // Ended: what it left outside its group goes now. Its output may still
      // be held open by such a process, and 'close' would wait for it.
      child.on('exit', sweep);
      child.on('close', (code, signal) => {
        running.delete(child);
        send({ t: 'exit', code, signal });
        socket.end();
      });
      log.info?.(`[runner-agent] started ${kind} in ${path.basename(cwd)}`);
      return undefined;
    }

    // The server went away: the process does not outlive its connection.
    socket.on('close', () => {
      stop('SIGTERM');
      setTimeout(() => stop('SIGKILL'), 3000).unref();
    });
    socket.on('error', () => { /* 'close' follows */ });
  });

  let timer = null;
  server.on('listening', () => {
    timer = setInterval(sweep, sweepMs);
    timer.unref();
  });
  server.on('close', () => clearInterval(timer));
  return server;
}

/* istanbul ignore next: the process entry point */
if (require.main === module) {
  try {
    require('../utils/secretFiles').loadSecretFiles(process.env, { names: ['RUN_AGENT_TOKEN'] });
  } catch (err) {
    console.error(`[runner-agent] Not started: ${err.message}`);
    process.exit(1);
  }
  const problem = startupProblem();
  if (problem) {
    console.error(`[runner-agent] Not started: ${problem}`);
    process.exit(1);
  }
  const host = process.env.RUN_AGENT_HOST || '127.0.0.1';
  const port = Number.parseInt(process.env.RUN_AGENT_PORT || '3002', 10);
  const maxProcesses = Number.parseInt(process.env.RUN_AGENT_MAX_PROCESSES || '60', 10) || 60;
  createAgent({ token: process.env.RUN_AGENT_TOKEN, workspacesDir: path.resolve(process.env.RUN_WORKSPACES_DIR), maxProcesses })
    .listen(port, host, () => console.log(`[runner-agent] listening on ${host}:${port}`));
}

module.exports = { createAgent, startupProblem, figuresOf, SERVER_SECRETS };
