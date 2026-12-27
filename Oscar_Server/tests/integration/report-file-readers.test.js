// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * report-file-readers.test.js — every reader of a run's report file takes
 * both forms (#1743).
 *
 * A report file is stored compressed then encrypted since this version; the
 * files stored before are encrypted as they are and are not converted, and a
 * file of before v1.11.0 is plain. Each reader is given the same report in
 * each form and must answer the same:
 *
 *   - a report served to a browser (GET /v1/runs/:id/artifacts/:aid;
 *     server.test.js holds the same for GET /artifacts/:runId/:filename);
 *   - the archive of a batch, which takes a compressed report as it is
 *     stored: the same files once extracted, byte for byte;
 *   - the results file read to store a run's checks: the same rows, table by
 *     table, under every slice setting;
 *   - two runs compared;
 *   - a file a run's pod sent, read back (run-results.test.js holds its
 *     limits).
 *
 * And a compressed file that is not the report that was stored is answered
 * by each as a file that cannot be read.
 */

process.env.JWT_SECRET = 'test-jwt-secret-for-report-file-readers';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const { buildAppWithRoute } = require('../helpers/test-app');
const { run, get, all, colDecrypt } = require('../../src/db/db');
const atRest = require('../../src/utils/at-rest');
const logger = require('../../src/utils/logger');
const zipFile = require('../../src/utils/zip');
const { storeReportFile } = require('../../src/utils/reportFile');
const { MAX_RESULT_BYTES } = require('../../src/utils/runResults');
const { byteBudget } = require('../../src/utils/byteBudget');
const { extractStructuredResults, SMALL_FILE_BYTES } = require('../../src/reports/structureResults');
const { compareRuns } = require('../../src/reports/diff');

const app = buildAppWithRoute('/v1/runs', '../../src/api/routes/runs');
const reportsApp = buildAppWithRoute('/v1/reports', '../../src/api/routes/reports');

const ARTIFACTS_DIR = path.resolve(__dirname, '../../data/artifacts');
const companyId = crypto.randomUUID();
const userId = crypto.randomUUID();
const tag = companyId.slice(0, 8);
const auth = `Bearer ${jwt.sign({ sub: userId, email: `tm-${tag}@rfr2.test`, companyId, role: 'test_manager' },
  process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' })}`;
const runIds = [];

// The three ways a report file is kept, each given the report and the place.
const FORMS = {
  compressed: (data, file) => storeReportFile(data, file),                 // since this version
  'as it is': (data, file) => atRest.encryptToFileAsync(data, file),       // every version before
  plain: async (data, file) => fs.writeFileSync(file, data),               // before files were encrypted
};
const markerOf = (file) => fs.readFileSync(file).subarray(0, 6).toString('latin1');

function makeRun({ status = 'COMPLETED', scenario = 'OTST_FORMS', batch = null } = {}) {
  const id = crypto.randomUUID();
  runIds.push(id);
  run(`INSERT INTO runs (id, company_id, user_id, status, scenario_code, batch_id, env_name_used, queued_at, started_at)
       VALUES (?, ?, ?, ?, ?, ?, 'OTST_forms_Env', '2026-12-27 10:00:00', '2026-12-27 10:00:00')`, [id, companyId, userId, status, scenario, batch]);
  fs.mkdirSync(path.join(ARTIFACTS_DIR, id), { recursive: true });
  return id;
}

/** A report file of a run, kept in `form`: { id, file }. */
async function artifact(runId, filename, type, data, form) {
  const file = path.join(ARTIFACTS_DIR, runId, filename);
  await FORMS[form](data, file);
  const id = crypto.randomUUID();
  run('INSERT INTO run_artifacts (id, run_id, type, filename, path) VALUES (?,?,?,?,?)', [id, runId, type, filename, file]);
  return { id, file };
}

const asBuffer = (req) => req.buffer().parse((res, cb) => {
  const chunks = [];
  res.on('data', (c) => chunks.push(c));
  res.on('end', () => cb(null, Buffer.concat(chunks)));
});

// A report of text, as a run's are.
const htmlOf = (n, lines = 2500) => Buffer.from(`<html><body><h1>run ${n} — Zürich ✓</h1>${Array.from({ length: lines },
  (_, i) => `<tr><td>step ${i % 9}</td><td>check ${i} of run ${n}</td><td class="pass">PASS</td></tr>`).join('\n')}</body></html>`, 'utf8');

beforeAll(() => {
  run(`INSERT INTO companies (id, name, slug) VALUES (?, 'RFR2 Co', ?)`, [companyId, `rfr2-${tag}`]);
  run(`INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, 'x', 'test_manager')`, [userId, companyId, `tm-${tag}@rfr2.test`]);
});

afterAll(() => {
  const safe = (sql, p) => { try { run(sql, p); } catch { /* ignore */ } };
  safe('DELETE FROM auth_events WHERE company_id = ?', [companyId]);
  safe('DELETE FROM report_comparisons WHERE company_id = ?', [companyId]);
  for (const id of runIds) {
    for (const table of ['run_assertions', 'run_requests', 'run_suites', 'run_artifacts']) safe(`DELETE FROM ${table} WHERE run_id = ?`, [id]);
    safe('DELETE FROM runs WHERE id = ?', [id]);
    fs.rmSync(path.join(ARTIFACTS_DIR, id), { recursive: true, force: true });
  }
  safe('DELETE FROM users WHERE company_id = ?', [companyId]);
  safe('DELETE FROM companies WHERE id = ?', [companyId]);
});

afterEach(() => jest.restoreAllMocks());

// ── A report served to a browser ─────────────────────────────────────────────

describe('GET /v1/runs/:id/artifacts/:aid', () => {
  const read = (runId, id) => asBuffer(request(app).get(`/v1/runs/${runId}/artifacts/${id}`).set('Authorization', auth));

  test('the same report in each form is answered the same: its bytes, its type and its length', async () => {
    const runId = makeRun();
    const html = htmlOf(1);
    const results = Buffer.from(JSON.stringify({ results: Array.from({ length: 400 }, (_, i) => ({ name: `request ${i}`, status: 'pass' })) }));
    const answers = {};
    for (const form of Object.keys(FORMS)) {
      const report = await artifact(runId, `report-${form.replaceAll(' ', '-')}.html`, 'html_report', html, form);
      const json = await artifact(runId, `results-${form.replaceAll(' ', '-')}.json`, 'json_results', results, form);
      const [a, b] = [await read(runId, report.id), await read(runId, json.id)];
      expect([a.status, b.status]).toEqual([200, 200]);
      expect(a.headers['content-type']).toMatch(/text\/html/);
      expect(a.headers['content-security-policy']).toMatch(/sandbox/);
      expect(b.headers['content-type']).toMatch(/application\/json/);
      expect(a.headers['content-length']).toBe(String(html.length));
      expect(b.headers['content-length']).toBe(String(results.length));
      answers[form] = { html: a.body, json: b.body, markers: [markerOf(report.file), markerOf(json.file)] };
    }
    // The three forms really are three.
    expect(answers.compressed.markers).toEqual(['OSCARZ', 'OSCARZ']);
    expect(answers['as it is'].markers).toEqual(['OSCAR1', 'OSCAR1']);
    expect(answers.plain.markers).toEqual(['<html>', '{"resu']);
    for (const form of Object.keys(FORMS)) {
      expect(answers[form].html.equals(html)).toBe(true);
      expect(answers[form].json.equals(results)).toBe(true);
    }
  });

  test('a compressed HTML report keeps its icon inside it, as a report stored as it is does', async () => {
    const runId = makeRun();
    const html = Buffer.from(`<html><img src="/oscar-icon.svg">${'<p>ok</p>'.repeat(200)}</html>`);
    const one = await artifact(runId, 'report.html', 'html_report', html, 'compressed');
    const two = await artifact(runId, 'report-before.html', 'html_report', html, 'as it is');
    const [a, b] = [await read(runId, one.id), await read(runId, two.id)];
    expect(markerOf(one.file)).toBe('OSCARZ');
    expect(a.body.toString('utf8')).toContain('src="data:image/svg+xml;base64,');
    expect(a.body.equals(b.body)).toBe(true);
  });

  test('a compressed file that is not the report that was stored: answered as a file that cannot be read, the reason in the log', async () => {
    const runId = makeRun();
    const html = htmlOf(2, 200);
    const body = zlib.gzipSync(html, { level: 1 });
    body[body.length - 8] ^= 0x01;                       // a CRC-32 that is not the report's
    const file = path.join(ARTIFACTS_DIR, runId, 'report.html');
    await atRest.encryptCompressedToFileAsync(body, html.length, file);
    const id = crypto.randomUUID();
    run('INSERT INTO run_artifacts (id, run_id, type, filename, path) VALUES (?,?,?,?,?)', [id, runId, 'html_report', 'report.html', file]);
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => {});
    const res = await request(app).get(`/v1/runs/${runId}/artifacts/${id}`).set('Authorization', auth);
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ status: 500, title: 'Decryption failed', detail: 'The stored file could not be read.' });
    expect(warn).toHaveBeenCalledWith({ err: 'The stored report cannot be read: its compressed bytes are not those of the report.', run: runId }, 'a stored report could not be read');
  });
});

// ── The archive of a batch ───────────────────────────────────────────────────

describe('GET /v1/runs/batch/:batchId/reports.zip', () => {
  const download = (batch) => asBuffer(request(app).get(`/v1/runs/batch/${batch}/reports.zip`).set('Authorization', auth));
  const extracted = (zip) => zipFile.centralEntries(zip).map((e) => ({ name: e.name, data: zipFile.readZipEntry(zip, e.name, { maxBytes: 64 * 1024 * 1024 }) }));
  const heldAs = (zip) => Object.fromEntries(zipFile.centralEntries(zip).map((e) => [e.name, e]));

  /** A batch of three runs, each with the same two files, all kept as `formOf(i)` says. */
  async function batchOf(formOf) {
    const batch = crypto.randomUUID();
    const expected = [];
    for (let i = 0; i < 3; i += 1) {
      const runId = makeRun({ batch, scenario: `OTST_ZIP_${i}` });
      const html = htmlOf(i);
      const json = Buffer.from(JSON.stringify({ run: i, results: Array.from({ length: 300 }, (_, n) => ({ name: `request ${n}`, status: 'pass' })) }, null, 2));
      await artifact(runId, '.bru_results.json', 'json_results', json, formOf(i));
      await artifact(runId, `report_OTST_ZIP_${i}.html`, 'html_report', html, formOf(i));
      expected.push({ name: `OTST_ZIP_${i}.json`, data: json }, { name: `OTST_ZIP_${i}.html`, data: html });
    }
    return { batch, expected };
  }
  // The files of two lists, whatever their order: a batch's runs of the same
  // minute come in no order a test chooses.
  const byName = (list) => [...list].sort((a, b) => a.name.localeCompare(b.name));
  const same = (a, b) => {
    const [x, y] = [byName(a), byName(b)];
    return x.length === y.length && x.every((f, i) => f.name === y[i].name && f.data.equals(y[i].data));
  };

  test('the archive extracts to the same files, byte for byte, whichever form the reports are stored in', async () => {
    const archives = {};
    for (const form of Object.keys(FORMS)) {
      const { batch, expected } = await batchOf(() => form);
      const res = await download(batch);
      expect(res.status).toBe(200);
      expect(res.headers['x-archive-entries']).toBe('6');
      archives[form] = extracted(res.body);
      expect(same(archives[form], expected)).toBe(true);
      // Every entry is held compressed, at its own size once extracted.
      for (const e of zipFile.centralEntries(res.body)) {
        expect(e.method).toBe(8);
        expect(e.compressedSize).toBeLessThan(e.size / 4);
      }
    }
    expect(same(archives.compressed, archives['as it is'])).toBe(true);
    expect(same(archives.compressed, archives.plain)).toBe(true);
  });

  test('a batch whose runs are of both forms: one archive, each report as it was', async () => {
    const forms = ['compressed', 'as it is', 'plain'];
    const { batch, expected } = await batchOf((i) => forms[i]);
    const res = await download(batch);
    expect(same(extracted(res.body), expected)).toBe(true);
    // A system tool extracts it too: the sizes and the CRC-32 it checks are those of each report.
    for (const e of zipFile.centralEntries(res.body)) {
      const want = expected.find((f) => f.name === e.name).data;
      expect(e.size).toBe(want.length);
      expect(res.body.readUInt32LE(e.localOffset + 14)).toBe(zipFile.crc32(want));
    }
  });

  test('a compressed report goes in as it is stored: nothing is compressed for it and nothing inflated', async () => {
    const { batch, expected } = await batchOf(() => 'compressed');
    const deflate = jest.spyOn(zlib, 'deflateRaw');
    const gunzip = jest.spyOn(zlib, 'gunzip');
    const inflate = jest.spyOn(zlib, 'inflateRaw');
    const res = await download(batch);
    expect(deflate).not.toHaveBeenCalled();
    expect(gunzip).not.toHaveBeenCalled();
    expect(inflate).not.toHaveBeenCalled();
    // The bytes held are the DEFLATE bytes of the stored file.
    const held = heldAs(res.body);
    for (const { name, data } of expected) {
      const e = held[name];
      const start = e.localOffset + 30 + Buffer.byteLength(name);
      expect(res.body.subarray(start, start + e.compressedSize).equals(zlib.deflateRawSync(data, { level: 1 }))).toBe(true);
    }
    // A report stored as it is is compressed here, as before.
    jest.restoreAllMocks();
    const before = await batchOf(() => 'as it is');
    const deflateBefore = jest.spyOn(zlib, 'deflateRaw');
    await download(before.batch);
    expect(deflateBefore).toHaveBeenCalledTimes(6);
  });

  test('the two archives of the same reports are the same file: the stored bytes are what the archive would compress', async () => {
    const batch = crypto.randomUUID();
    const twin = crypto.randomUUID();
    for (const [id, form] of [[batch, 'compressed'], [twin, 'as it is']]) {
      const runId = makeRun({ batch: id, scenario: 'OTST_TWIN' });
      await artifact(runId, 'report.html', 'html_report', htmlOf(7), form);
    }
    const [a, b] = [await download(batch), await download(twin)];
    expect(a.body.equals(b.body)).toBe(true);
  });

  test('a compressed report that cannot be read is left out, and the archive holds the others', async () => {
    const batch = crypto.randomUUID();
    const runId = makeRun({ batch, scenario: 'OTST_LEFT_OUT' });
    const kept = htmlOf(3, 300);
    await artifact(runId, 'kept.html', 'html_report', kept, 'compressed');
    // The size its header states is not the one its compressed bytes keep.
    const file = path.join(ARTIFACTS_DIR, runId, 'wrong.json');
    await atRest.encryptCompressedToFileAsync(zlib.gzipSync(kept, { level: 1 }), kept.length + 1, file);
    run('INSERT INTO run_artifacts (id, run_id, type, filename, path) VALUES (?,?,?,?,?)', [crypto.randomUUID(), runId, 'json_results', 'wrong.json', file]);
    // Changed where it is kept: the cipher's check fails.
    const changed = await artifact(runId, 'changed.html', 'html_report', htmlOf(4, 300), 'compressed');
    const bytes = fs.readFileSync(changed.file);
    bytes[bytes.length - 1] ^= 0xff;
    fs.writeFileSync(changed.file, bytes);
    const res = await download(batch);
    expect(res.status).toBe(200);
    expect(same(extracted(res.body), [{ name: 'OTST_LEFT_OUT.html', data: kept }])).toBe(true);
  });

  test('a compressed report that states more than a file of a run holds is left out, and nothing of it is decrypted', async () => {
    const batch = crypto.randomUUID();
    const runId = makeRun({ batch, scenario: 'OTST_PAST_CEILING' });
    const kept = htmlOf(5, 300);
    await artifact(runId, 'kept.html', 'html_report', kept, 'compressed');
    const file = path.join(ARTIFACTS_DIR, runId, 'past.json');
    await atRest.encryptCompressedToFileAsync(zlib.gzipSync(kept, { level: 1 }), MAX_RESULT_BYTES + 1, file);
    run('INSERT INTO run_artifacts (id, run_id, type, filename, path) VALUES (?,?,?,?,?)', [crypto.randomUUID(), runId, 'json_results', 'past.json', file]);
    const cipher = jest.spyOn(crypto, 'createDecipheriv');
    const res = await download(batch);
    expect(res.status).toBe(200);
    expect(same(extracted(res.body), [{ name: 'OTST_PAST_CEILING.html', data: kept }])).toBe(true);
    // The report that is kept, and no other.
    expect(cipher).toHaveBeenCalledTimes(1);
  });
});

// ── The results file read to store a run's checks ────────────────────────────

describe('extractStructuredResults', () => {
  const TRICKY = 'Zürich → "Genève" \\ ] } , [ { 日本 🚆 \n\t end\\';
  // The entries of a run: suites that take turns, a token request and a
  // skipped one that are not stored, every kind of check.
  function entries(requests) {
    const entry = (suite, name, more = {}) => ({
      test: { filename: `${suite}/${name}.bru` },
      request: { method: 'GET', url: `https://vendor.example/osdm/${name.toLowerCase().replaceAll(' ', '-')}`, headers: { Accept: 'application/json', Authorization: 'Bearer abcdefghijklmnopqrstuvwxyz0123456789' } },
      response: { status: 200, data: { note: TRICKY, list: [1, [2, { deep: TRICKY }]] }, headers: [{ name: 'Content-Type', value: 'application/json' }] },
      runDuration: 0.25,
      name,
      path: `FORMS_SCENARIO/${suite}/${name}`,
      testResults: [{ description: `${name} answers 200`, status: 'pass' }],
      ...more,
    });
    const list = [entry('00-Auth', 'POST Access Token', { request: { method: 'POST', url: 'https://vendor.example/oauth/token' } })];
    for (let i = 0; i < requests; i += 1) {
      list.push(entry(`0${1 + (i % 3)}-Suite`, `GET Request ${i}`, i % 5 === 0 ? {
        request: { method: 'POST', url: 'https://vendor.example/osdm/offers', data: { text: TRICKY, n: i } },
        preRequestTestResults: [{ description: 'the request has a trip', status: 'pass' }],
        postResponseTestResults: [{ description: `an offer is "returned" ] } ${i}`, status: 'fail', error: `expected ${TRICKY}` }],
        assertionResults: [{ lhsExpr: 'res.status', operator: 'eq', rhsExpr: '200', status: 'pass' }],
      } : {}));
      if (i % 7 === 0) list.push(entry('02-Suite', `GET Skipped ${i}`, { skipped: true }));
      if (i % 11 === 0) list.push(entry('03-Suite', `GET Problem ${i}`, { response: { status: 500, data: { title: 'Server error', detail: 'x'.repeat(300) } }, testResults: [{ description: 'answers', status: 'fail', message: 'no answer' }] }));
    }
    return list;
  }
  const cliFile = (list) => Buffer.from(JSON.stringify([{ iterationIndex: 0, results: list, summary: { totalRequests: list.length } }], null, 2), 'utf8');

  async function seededRun(data, form) {
    const id = makeRun({ status: 'RUNNING', scenario: 'FORMS_SCENARIO' });
    await FORMS[form](data, path.join(ARTIFACTS_DIR, id, '.bru_results.json'));
    return id;
  }

  // Everything the run stored, without what differs from one run to the
  // next: ids are given as places in the run, and the second a row was
  // written at is left out.
  function rowsOf(runId) {
    const suites = all('SELECT id, scenario_name, suite_name, total, passed, failed, skipped, pass_rate, duration_ms FROM run_suites WHERE run_id = ? ORDER BY id', [runId]);
    const requests = all('SELECT * FROM run_requests WHERE run_id = ? ORDER BY id', [runId]);
    const checks = all('SELECT * FROM run_assertions WHERE run_id = ? ORDER BY id', [runId]);
    const suiteAt = new Map(suites.map((s, i) => [s.id, i]));
    const requestAt = new Map(requests.map((r, i) => [r.id, i]));
    const place = (map, id) => (id === null || id === undefined ? null : map.get(id));
    return {
      suites: suites.map(({ id: _id, ...rest }) => rest),
      requests: requests.map(({ id: _id, run_id: _run, created_at: _at, suite_id, parent_request_id, ...r }) => ({
        ...r,
        suite: place(suiteAt, suite_id), parent: place(requestAt, parent_request_id),
        context: colDecrypt(r.context), request_body: colDecrypt(r.request_body), request_headers: colDecrypt(r.request_headers),
        response_body: colDecrypt(r.response_body), response_headers: colDecrypt(r.response_headers), problem_text: colDecrypt(r.problem_text),
      })),
      checks: checks.map(({ id: _id, run_id: _run, created_at: _at, request_id, suite_id, ...c }) => ({ ...c, request: place(requestAt, request_id), suite: place(suiteAt, suite_id) })),
    };
  }

  async function stored(data, form, options = {}) {
    const runId = await seededRun(data, form);
    const seen = { sizes: [], rooms: [], reads: 0 };
    const budget = byteBudget(512 * 1024 * 1024);
    const room = { take: (bytes) => { seen.rooms.push(bytes); return budget.take(bytes); } };
    const counts = await extractStructuredResults(runId, companyId, {
      room, onFileRead: (bytes) => seen.sizes.push(bytes), timeRead: (fn) => { seen.reads += 1; return fn(); }, ...options,
    });
    return { runId, counts, rows: rowsOf(runId), seen, held: budget.held };
  }

  const small = cliFile(entries(40));
  const large = cliFile(entries(1500));

  test('the files of this test: one parsed whole, one read in parts, both stored compressed to a fraction', async () => {
    expect(small.length).toBeLessThan(SMALL_FILE_BYTES);
    expect(large.length).toBeGreaterThan(2 * SMALL_FILE_BYTES);
    for (const data of [small, large]) {
      const id = await seededRun(data, 'compressed');
      const file = path.join(ARTIFACTS_DIR, id, '.bru_results.json');
      expect(markerOf(file)).toBe('OSCARZ');
      expect(fs.statSync(file).size).toBeLessThan(data.length / 8);
    }
  });

  test.each([
    ['a small file, as the server stores it', small, {}],
    ['a small file, one step a slice', small, { sliceMs: 0 }],
    ['a small file read in parts, every entry parsed again when stored', small, { sliceMs: 0, smallBytes: 0, keepBytes: 0 }],
    ['a large file, as the server stores it', large, {}],
    ['a large file, one step a slice', large, { sliceMs: 0 }],
    ['a large file, every entry parsed again when stored', large, { keepBytes: 0 }],
  ])('%s: the rows stored from the compressed file are the rows stored from the same file as it is, and from a plain one', async (_what, data, options) => {
    const compressed = await stored(data, 'compressed', options);
    const asItIs = await stored(data, 'as it is', options);
    const plain = await stored(data, 'plain', options);
    expect(compressed.counts.requests).toBeGreaterThan(40);
    expect(compressed.counts).toEqual(asItIs.counts);
    expect(plain.counts).toEqual(asItIs.counts);
    // Compared as text first: a difference shows as two numbers, not as megabytes of rows.
    const text = (r) => JSON.stringify(r.rows);
    expect(text(compressed) === text(asItIs)).toBe(true);
    expect(text(plain) === text(asItIs)).toBe(true);
    expect(compressed.rows.requests).toHaveLength(compressed.counts.requests);
    expect(compressed.rows.checks).toHaveLength(compressed.counts.assertions);
  });

  test('the room taken and the size counted are those of the results as they were, not of what is stored', async () => {
    const compressed = await stored(large, 'compressed');
    const asItIs = await stored(large, 'as it is');
    // A file stored as it is counts with its header, as it always did; a compressed one the same.
    expect(asItIs.seen.rooms).toEqual([large.length + atRest.HEADER_LEN]);
    expect(compressed.seen.rooms).toEqual([large.length + atRest.HEADER_LEN]);
    expect(compressed.seen.sizes).toEqual(asItIs.seen.sizes);
    // Given back once the results are stored.
    expect(compressed.held).toBe(0);
    expect(asItIs.held).toBe(0);
  });

  test('the results file is opened once, and its room is taken before anything of it is decrypted', async () => {
    for (const form of ['compressed', 'as it is']) {
      const runId = await seededRun(large, form);
      const file = path.join(ARTIFACTS_DIR, runId, '.bru_results.json');
      const opened = jest.spyOn(fs.promises, 'open');
      const cipher = jest.spyOn(crypto, 'createDecipheriv');
      const stat = jest.spyOn(fs.promises, 'stat');
      const decryptedWhenTaken = [];
      const budget = byteBudget(512 * 1024 * 1024);
      await extractStructuredResults(runId, companyId, {
        room: { take: async (bytes) => { decryptedWhenTaken.push(cipher.mock.calls.length); return budget.take(bytes); } },
      });
      expect(decryptedWhenTaken).toEqual([0]);
      expect(cipher).toHaveBeenCalled();
      expect(opened.mock.calls.filter(([name]) => name === file)).toHaveLength(1);
      expect(stat.mock.calls.filter(([name]) => name === file)).toHaveLength(0);
      expect(budget.held).toBe(0);
      jest.restoreAllMocks();
    }
  });

  test('the cipher is given a tenth of the bytes: fewer timed pieces of reading for the compressed file', async () => {
    const compressed = await stored(large, 'compressed', { smallBytes: Infinity });
    const asItIs = await stored(large, 'as it is', { smallBytes: Infinity });
    const parts = (bytes) => Math.ceil(bytes / atRest.PART_BYTES);
    // Each part decrypted, the cipher's check, the run's row, the parse, the plan.
    expect(asItIs.seen.reads).toBe(parts(large.length) + 4);
    expect(compressed.seen.reads).toBe(1 + 4);
    expect(parts(large.length)).toBeGreaterThan(2);
  });

  test('a compressed results file that is not the one that was stored: nothing is stored, the error has its code, the room is given back', async () => {
    const runId = makeRun({ status: 'RUNNING', scenario: 'FORMS_SCENARIO' });
    const body = zlib.gzipSync(small, { level: 1 });
    body[body.length - 8] ^= 0x01;
    await atRest.encryptCompressedToFileAsync(body, small.length, path.join(ARTIFACTS_DIR, runId, '.bru_results.json'));
    const budget = byteBudget(64 * 1024 * 1024);
    await expect(extractStructuredResults(runId, companyId, { room: budget })).rejects.toMatchObject({ code: 'EREPORTFILE', why: 'check' });
    expect(budget.held).toBe(0);
    for (const table of ['run_suites', 'run_requests', 'run_assertions']) {
      expect(get(`SELECT COUNT(*) AS n FROM ${table} WHERE run_id = ?`, [runId]).n).toBe(0);
    }
  });
});

// ── Two runs compared ────────────────────────────────────────────────────────

describe('the comparison of two runs', () => {
  const resultsOf = (failing) => Buffer.from(JSON.stringify({ results: Array.from({ length: 120 }, (_, i) => ({
    suiteName: `suite ${i % 4}`, filename: `request-${i}.bru`, request: { url: `https://vendor.example/osdm/r${i}` },
    tests: [{ name: `check ${i}`, status: failing.includes(i) ? 'failed' : 'passed' }],
  })) }), 'utf8');

  async function pair(formA, formB) {
    const [a, b] = [makeRun(), makeRun()];
    await FORMS[formA](resultsOf([3, 50]), path.join(ARTIFACTS_DIR, a, '.bru_results.json'));
    await FORMS[formB](resultsOf([50, 99]), path.join(ARTIFACTS_DIR, b, '.bru_results.json'));
    return { a, b, diff: await compareRuns(a, b) };
  }

  test('the same two results give the same comparison in every pair of forms', async () => {
    const reference = await pair('as it is', 'as it is');
    expect(reference.diff.summary).toMatchObject({ failed_to_passed: 1, passed_to_failed: 1, unchanged_fail: 1, unchanged_pass: 117, total: 120 });
    for (const [formA, formB] of [['compressed', 'compressed'], ['compressed', 'as it is'], ['as it is', 'compressed'], ['plain', 'compressed']]) {
      const { a, diff } = await pair(formA, formB);
      if (formA === 'compressed') expect(markerOf(path.join(ARTIFACTS_DIR, a, '.bru_results.json'))).toBe('OSCARZ');
      expect(diff).toEqual(reference.diff);
    }
  });

  test('compressed results that hold more than what is parsed in one piece are not compared: the same answer as for results stored as they are', async () => {
    const [a, b] = [makeRun(), makeRun()];
    await storeReportFile(resultsOf([]), path.join(ARTIFACTS_DIR, a, '.bru_results.json'));
    // States one byte more than is compared: its size is all that is looked at.
    await atRest.encryptCompressedToFileAsync(zlib.gzipSync(resultsOf([]), { level: 1 }), 16 * 1024 * 1024 + 1, path.join(ARTIFACTS_DIR, b, '.bru_results.json'));
    const gunzip = jest.spyOn(zlib, 'gunzip');
    await expect(compareRuns(a, b)).rejects.toThrow(`The results of run ${b} hold more than 16 MB: results that large are not compared.`);
    expect(gunzip).toHaveBeenCalledTimes(1);          // run A's only
    const res = await request(reportsApp).post('/v1/reports/compare').set('Authorization', auth).send({ run_a_id: a, run_b_id: b });
    expect(res.status).toBe(422);
    expect(res.body.detail).toBe(`The results of run ${b} hold more than 16 MB: results that large are not compared.`);
  });

  test('compressed results that are not those that were stored: 422, with a sentence that says nothing of the file', async () => {
    const [a, b] = [makeRun(), makeRun()];
    await storeReportFile(resultsOf([]), path.join(ARTIFACTS_DIR, a, '.bru_results.json'));
    const results = resultsOf([1]);
    await atRest.encryptCompressedToFileAsync(zlib.gzipSync(results, { level: 1 }), results.length - 1, path.join(ARTIFACTS_DIR, b, '.bru_results.json'));
    await expect(compareRuns(a, b)).rejects.toMatchObject({ code: 'EREPORTFILE', why: 'size' });
    const res = await request(reportsApp).post('/v1/reports/compare').set('Authorization', auth).send({ run_a_id: a, run_b_id: b });
    expect(res.status).toBe(422);
    expect(res.body).toEqual({ status: 422, title: 'Unprocessable', detail: 'The stored report cannot be read: it does not hold the size it states.' });
    expect(get('SELECT COUNT(*) AS n FROM report_comparisons WHERE run_a_id = ?', [a]).n).toBe(0);
  });
});
