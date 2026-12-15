// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * loaded-server.test.js — a test file that loads the server ends what the
 * load started (tests/helpers/loaded-server.js).
 *
 * server.test.js, run alone, gave its results and never returned (seen
 * 2026-12-14): each load of src/server.js listens on a port and starts the
 * database's checkpoint thread, and either one keeps a process open. A full
 * run hid it: there Jest ends its worker processes itself.
 *
 * No test can show from inside a Jest file that the file's process ends. So
 * the server is loaded here in a process of its own, as a test file loads it
 * (the same set-up, free ports), closed with the helper, and that process
 * must end by itself. It is given both listeners (INTERNAL_PORT), and loads
 * the server twice, as a file that resets its modules does: each listener of
 * each load is to be closed, and each load's thread stopped.
 *
 * Then the test files are read: one that loads the server loads it through
 * the helper and closes it. Seven do not yet, and are named.
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const TESTS = path.resolve(__dirname, '..');
const PROCESS = path.join(TESTS, 'helpers', 'loaded-server-process.js');

// The process takes about a second. When something keeps it open it says so
// itself after 10 s (code 3); the time limit here is for a process that
// cannot even do that.
jest.setTimeout(150000);

describe('a process that loads the server and closes it', () => {
  let done;
  let said;

  beforeAll(() => {
    done = spawnSync(process.execPath, [PROCESS], {
      cwd: path.resolve(__dirname, '..', '..'), encoding: 'utf8', timeout: 120000,
    });
    // The database says how it opened on stdout: the script's line is the last.
    const last = String(done.stdout).trim().split('\n').pop();
    try { said = JSON.parse(last); } catch { said = { unread: last }; }
  });

  const OPEN = { listening: [true, true], thread: true };
  const CLOSED = { listening: [false, false], thread: false };

  test('before the closing, each of its two loads listened twice and ran a checkpoint thread', () => {
    expect(said.before).toEqual([OPEN, OPEN]);
  });

  test('after it, neither load listens or runs a thread', () => {
    expect(said.after).toEqual([CLOSED, CLOSED]);
  });

  // Code 3 is the script's own: something was still open, which its last
  // line on stderr names. A signal is this test's time limit.
  test('ends by itself', () => {
    const ended = { code: done.status, signal: done.signal, stderr: done.status === 0 ? '' : done.stderr };
    expect(ended).toEqual({ code: 0, signal: null, stderr: '' });
  });
});

// ── The test files that load the server ───────────────────────────────────────
describe('a test file that loads the server', () => {
  const HELPER = 'helpers/loaded-server.js';
  const THIS_FILE = 'unit/loaded-server.test.js';
  const REQUIRES_SERVER = /require\(\s*['"](?:\.\.?\/)+src\/server(?:\.js)?['"]\s*\)/;
  const CALLS_LOAD = /\bloadServer\(/;
  const CLOSES = /(?:afterAll\(|await )closeLoadedServers\b/;

  // The seven that require the server themselves and close nothing: run
  // alone, each gives its results and stays open, as server.test.js did.
  // Each is to load it through the helper and close it, in a change of its
  // own. This list may only get shorter, and no file is added to it.
  const NOT_YET = [
    'integration/internal-run-port.test.js',
    'integration/kept-pod-end-to-end.test.js',
    'integration/kept-pods-port.test.js',
    'integration/kept-run-pool-end-to-end.test.js',
    'integration/provider-data-route.test.js',
    'integration/provider-refresh-revoked.test.js',
    'integration/run-datafile-copy.test.js',
  ];

  // Every .js file under tests/ but the helper and this file, which name
  // what the others are read for.
  const texts = new Map();
  (function read(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) read(full);
      else if (entry.name.endsWith('.js')) {
        const name = path.relative(TESTS, full).split(path.sep).join('/');
        if (name !== HELPER && name !== THIS_FILE) texts.set(name, fs.readFileSync(full, 'utf8'));
      }
    }
  })(TESTS);
  const filesWhere = (pattern) => [...texts].filter(([, text]) => pattern.test(text)).map(([name]) => name).sort();

  test('requires it nowhere but in the helper, the seven named apart', () => {
    expect(filesWhere(REQUIRES_SERVER)).toEqual(NOT_YET);
    expect(fs.readFileSync(path.join(TESTS, HELPER), 'utf8')).toMatch(REQUIRES_SERVER);
  });

  test('closes what it loaded through the helper', () => {
    const through = filesWhere(CALLS_LOAD);
    expect(through).toContain('unit/server.test.js');
    for (const name of through) expect([name, CLOSES.test(texts.get(name))]).toEqual([name, true]);
  });
});
