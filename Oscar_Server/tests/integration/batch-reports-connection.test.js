// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * batch-reports-connection.test.js — the archive of a batch's reports ends,
 * and gives its place back, however its answer ends (#1614).
 *
 * The archive takes the time its reader takes. A client may write several
 * requests on one connection: the answer to the second then waits for the
 * first to end before it has the connection, and until then Node tells it
 * neither 'drain' nor 'close'. Held here, on real connections (raw sockets:
 * an HTTP client writes one request at a time):
 *
 *   - an answer that waits for its turn on its connection reads no report;
 *   - its wait ends when the connection closes, and after the time allowed
 *     a reader at most, the connection staying open for the answer before it;
 *   - the account's place is given back in each of these endings.
 *
 * batch-reports-stream.test.js keeps the same rules on a stand-in answer.
 */

process.env.JWT_SECRET = 'test-jwt-secret-for-batch-reports-connection';

const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const jwt = require('jsonwebtoken');
const { buildAppWithRoute } = require('../helpers/test-app');
const { run } = require('../../src/db/db');
const atRest = require('../../src/utils/at-rest');
const reportFile = require('../../src/utils/reportFile');
const logger = require('../../src/utils/logger');
const { sendBatchReports: sendArchive, archivePlace, ARCHIVES_AT_ONCE } = require('../../src/api/helpers/batchReports');
// The route names the file and notes the export (begin, #1682); these tests
// call the helper themselves, and name the file as the answer carried it.
const named = (res) => (fileName) => res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
const sendBatchReports = (res, runs, batch, options = {}) => sendArchive(res, runs, batch, { begin: named(res), ...options });

const app = buildAppWithRoute('/v1/runs', '../../src/api/routes/runs');

const ARTIFACTS_DIR = path.resolve(__dirname, '../../data/artifacts');
const companyId = crypto.randomUUID();
const tmId = crypto.randomUUID();
const tag = companyId.slice(0, 8);
const auth = `Bearer ${jwt.sign({ sub: tmId, email: `tm-${tag}@brc.test`, companyId, role: 'test_manager' },
  process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' })}`;
const batch = crypto.randomUUID();
const REPORTS = 3;
// Larger than what an answer keeps before it says it is full.
const REPORT_BYTES = 256 * 1024;
const runs = [];
const files = [];
const dirs = [];

beforeAll(() => {
  run(`INSERT INTO companies (id, name, slug) VALUES (?, 'BRC Co', ?)`, [companyId, `brc-${tag}`]);
  run(`INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, 'x', 'test_manager')`, [tmId, companyId, `tm-${tag}@brc.test`]);
  for (let i = 0; i < REPORTS; i += 1) {
    const id = crypto.randomUUID();
    const at = `2026-06-03 10:0${i}:00`;
    run(`INSERT INTO runs (id, company_id, user_id, status, env_name_used, batch_id, scenario_code, queued_at, started_at)
         VALUES (?, ?, ?, 'COMPLETED', 'OTST_brc_Env', ?, ?, ?, ?)`, [id, companyId, tmId, batch, `OTST_TURN_${i}`, at, at]);
    const dir = path.join(ARTIFACTS_DIR, id);
    fs.mkdirSync(dir, { recursive: true });
    dirs.push(dir);
    const file = path.join(dir, 'report.html');
    fs.writeFileSync(file, atRest.encryptBuffer(crypto.randomBytes(REPORT_BYTES)));
    run('INSERT INTO run_artifacts (id, run_id, type, filename, path) VALUES (?,?,?,?,?)', [crypto.randomUUID(), id, 'html_report', 'report.html', file]);
    runs.push({ id, scenario_code: `OTST_TURN_${i}`, env_name_used: 'OTST_brc_Env', queued_at: at, started_at: at });
    files.push(file);
  }
});

afterAll(() => {
  const safe = (sql, p) => { try { run(sql, p); } catch { /* ignore */ } };
  safe('DELETE FROM run_artifacts WHERE run_id IN (SELECT id FROM runs WHERE batch_id = ?)', [batch]);
  safe('DELETE FROM runs WHERE batch_id = ?', [batch]);
  safe('DELETE FROM users WHERE company_id = ?', [companyId]);
  safe('DELETE FROM companies WHERE id = ?', [companyId]);
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

afterEach(() => jest.restoreAllMocks());

// Waits for what the server does next: for what is looked at, not for turns of the loop.
async function until(condition, what) {
  const deadline = Date.now() + 4000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`never happened: ${what}`);
    await new Promise((r) => setTimeout(r, 2));
  }
}
const andAfter = (ms = 80) => new Promise((r) => setTimeout(r, ms));

/** The places `account` has left, looked at without keeping one. */
function placesLeft(account) {
  const taken = [];
  for (let i = 0; i < ARCHIVES_AT_ONCE; i += 1) {
    const place = archivePlace(account);
    if (place) taken.push(place);
  }
  taken.forEach((place) => place());
  return taken.length;
}

/**
 * The reads of the reports, counted by file. The read of the batch's last
 * report waits for `open()`: the answer that reads it stays under way.
 */
function watchReads() {
  const real = reportFile.readReportForArchive;
  const reads = new Map();
  let open;
  const opened = new Promise((resolve) => { open = resolve; });
  jest.spyOn(reportFile, 'readReportForArchive').mockImplementation(async (file, options) => {
    reads.set(file, (reads.get(file) || 0) + 1);
    if (file === files.at(-1)) await opened;
    return real(file, options);
  });
  return { of: (file) => reads.get(file) || 0, open };
}

async function listening(anApp) {
  const server = anApp.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  return server;
}
async function closed(server) {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}

/** A connection that writes `requests` at once and keeps what it is sent. */
async function connectionWriting(server, requests) {
  const socket = net.connect(server.address().port, '127.0.0.1');
  const got = [];
  socket.on('data', (chunk) => got.push(chunk));
  socket.on('error', () => {});
  await new Promise((resolve) => socket.once('connect', resolve));
  socket.write(requests.join(''));
  return { socket, text: () => Buffer.concat(got).toString('latin1') };
}

describe('two requests written on one connection, through the route', () => {
  const ask = `GET /v1/runs/batch/${batch}/reports.zip HTTP/1.1\r\nHost: localhost\r\nAuthorization: ${auth}\r\n\r\n`;
  let server;
  let reads;
  let client;

  beforeEach(async () => {
    reads = watchReads();
    server = await listening(app);
    client = await connectionWriting(server, [ask, ask]);
    // The first answer is under way, at its last report; the second has its place.
    await until(() => reads.of(files.at(-1)) === 1, 'the first answer at its last report');
    await until(() => placesLeft(tmId) === 0, 'a place for each request');
    await andAfter();
  });

  afterEach(async () => {
    client.socket.destroy();
    reads.open();
    await closed(server);
    // An answer ends after its connection: the next test starts with both places.
    await until(() => placesLeft(tmId) === ARCHIVES_AT_ONCE, 'both places given back');
  });

  test('the answer that waits for its turn reads no report', () => {
    expect(reads.of(files[0])).toBe(1);
    expect(reads.of(files[1])).toBe(1);
    expect(placesLeft(tmId)).toBe(0);
  });

  test('the connection closes: both answers end, and both places are given back', async () => {
    client.socket.destroy();
    reads.open();
    await until(() => placesLeft(tmId) === ARCHIVES_AT_ONCE, 'both places given back');
    // Nothing more was read for a reader that went away.
    await andAfter();
    expect(reads.of(files[0])).toBe(1);
    expect(reads.of(files.at(-1))).toBe(1);
  });
});

describe('an answer whose turn does not come', () => {
  const account = crypto.randomUUID();
  // Places taken by the requests of this file's own routes. Counted, because
  // the second answer gives its place back `idleMs` after it asked: the two
  // are held together for that long only, which a slow machine can miss
  // (#1710: CI failed once on "a place for each request").
  let taken = 0;
  const idleMs = 60;
  let ended = 0;
  const mini = express();
  // The answer asked at /archive/short is waited for `idleMs`; the other for
  // the minute of the route, which does not come in a test. The time is the
  // route's own: nothing of a request sets it.
  const archive = (options) => async (req, res) => {
    const done = archivePlace(account);
    if (done) taken += 1;
    try {
      await sendBatchReports(res, runs, batch, options);
    } finally {
      done();
      ended += 1;
    }
  };
  mini.get('/archive', archive({}));
  mini.get('/archive/short', archive({ idleMs }));
  const ask = (under = '') => `GET /archive${under} HTTP/1.1\r\nHost: localhost\r\n\r\n`;

  test('is no longer waited for after the time allowed a reader: its place is given back, the connection stays to the answer before it, whose file is whole', async () => {
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => {});
    const reads = watchReads();
    const server = await listening(mini);
    const client = await connectionWriting(server, [ask(), ask('/short')]);
    try {
      await until(() => reads.of(files.at(-1)) === 1, 'the first answer at its last report');
      await until(() => taken === 2, 'a place for each request');
      // The second answer ends by itself: nothing closed, the first still under way.
      await until(() => placesLeft(account) === 1, 'the place of the answer that waited');
      expect(ended).toBe(1);
      expect(client.socket.destroyed).toBe(false);
      expect(reads.of(files[0])).toBe(1);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0]).toEqual([{ idleMs }, 'a batch\'s reports archive was cut: its turn on its connection did not come']);
      // It is not looked at again.
      await andAfter(3 * idleMs);
      expect(warn).toHaveBeenCalledTimes(1);

      // The first answer goes on to its end: one whole file, then the connection closes.
      const over = new Promise((resolve) => client.socket.once('close', resolve));
      reads.open();
      await until(() => placesLeft(account) === ARCHIVES_AT_ONCE, 'the place of the first answer');
      await over;
      const text = client.text();
      expect(text.split('HTTP/1.1 ').length - 1).toBe(1);
      expect(text.startsWith('HTTP/1.1 200 OK')).toBe(true);
      expect(text.endsWith('\r\n0\r\n\r\n')).toBe(true);                    // the last part of a file sent in parts
      expect(text).toContain('PK\u0005\u0006');                             // the archive's last record
      expect(ended).toBe(2);
    } finally {
      client.socket.destroy();
      reads.open();
      await closed(server);
      await until(() => placesLeft(account) === ARCHIVES_AT_ONCE, 'both places given back');
    }
  });
});
