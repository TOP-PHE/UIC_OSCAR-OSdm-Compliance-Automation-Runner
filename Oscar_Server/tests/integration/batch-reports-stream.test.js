// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * batch-reports-stream.test.js — the reports of a batch are sent as the
 * archive is made (#221 review, P6).
 *
 * GET /v1/runs/batch/:batchId/reports.zip read and decrypted every report on
 * the server's thread, kept them all and built the archive beside them in one
 * block. A report is now read off the thread, put in the archive and sent
 * before the next is read. Held here:
 *
 *   - the file holds the files of before, byte for byte once extracted (the
 *     former writer is kept as tests/helpers/zip-reference.js), under the
 *     name and type of before, and without a Content-Length;
 *   - each report is compressed in it, off the thread (#1596), and one that
 *     compression does not make smaller is held as it is;
 *   - what is skipped is what was skipped, and no report is 404 as before;
 *   - nothing of a report is read on the thread;
 *   - one report at a time: a report is sent before the next is read, the
 *     reading waits for a client that reads slowly and stops for one that
 *     went away;
 *   - an archive the format cannot hold is 500 when nothing was sent, and
 *     cuts the connection once the file has started.
 *   - the answer says how many files the file will hold at most, for a
 *     page's label: the reports that are where they are kept, asked off the
 *     thread.
 *   - every wait ends (#1614): when the answer is destroyed, whether or not
 *     it says so, and when its request's connection closes; an answer that
 *     has not its connection yet reads nothing until its turn comes; a file
 *     that started and was not closed is cut, whatever ended it.
 *     batch-reports-connection.test.js holds the same on real connections.
 *
 * batch-reports-zip.test.js (#405) keeps who may ask.
 */

process.env.JWT_SECRET = 'test-jwt-secret-for-batch-reports-stream';

const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const { buildAppWithRoute } = require('../helpers/test-app');
const { referenceZip } = require('../helpers/zip-reference');
const { run } = require('../../src/db/db');
const atRest = require('../../src/utils/at-rest');
const reportFile = require('../../src/utils/reportFile');
const zipFile = require('../../src/utils/zip');
const logger = require('../../src/utils/logger');
const { sendBatchReports: sendArchive, archivePlace, archiveName, entryName, ENTRIES_HEADER, IDLE_MS, ARCHIVES_AT_ONCE } = require('../../src/api/helpers/batchReports');
// The route names the file and notes the export (begin, #1682); these tests
// call the helper themselves, and name the file as the answer carried it.
const named = (res) => (fileName) => res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
const sendBatchReports = (res, runs, batch, options = {}) => sendArchive(res, runs, batch, { begin: named(res), ...options });

const app = buildAppWithRoute('/v1/runs', '../../src/api/routes/runs');

const ARTIFACTS_DIR = path.resolve(__dirname, '../../data/artifacts');
const companyId = crypto.randomUUID();
const tmId = crypto.randomUUID();
const tag = companyId.slice(0, 8);
const auth = `Bearer ${jwt.sign({ sub: tmId, email: `tm-${tag}@brs.test`, companyId, role: 'test_manager' },
  process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' })}`;
const dirs = [];
const batches = [];
const artifactPaths = new Set();
let minute = 0;

/** A run of `batch`, queued after the ones made before it. */
function makeRun(batch, scenario, extra = {}) {
  const id = extra.id || crypto.randomUUID();
  minute += 1;
  const at = (m) => `2026-06-02 10:${String(m).padStart(2, '0')}:00`;
  run(`INSERT INTO runs (id, company_id, user_id, status, env_name_used, batch_id, scenario_code, queued_at, started_at)
       VALUES (?, ?, ?, 'COMPLETED', ?, ?, ?, ?, ?)`,
  [id, companyId, tmId, 'env' in extra ? extra.env : 'OTST_brs-sandbox_Env', batch, scenario, at(minute), 'started' in extra ? extra.started : at(minute)]);
  return { id, scenario_code: scenario };
}

/** An artifact of a run, encrypted as a run's are: { file, data }. */
function makeArtifact(runId, type, filename, content, { store = true } = {}) {
  const dir = path.join(ARTIFACTS_DIR, runId);
  fs.mkdirSync(dir, { recursive: true });
  dirs.push(dir);
  const file = path.join(dir, filename);
  const data = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
  if (store) fs.writeFileSync(file, atRest.encryptBuffer(data));
  run('INSERT INTO run_artifacts (id, run_id, type, filename, path) VALUES (?,?,?,?,?)', [crypto.randomUUID(), runId, type, filename, file]);
  artifactPaths.add(file);
  return { file, data };
}

function newBatch() {
  const id = crypto.randomUUID();
  batches.push(id);
  return id;
}

// supertest's collector for a body that is not text.
function asBuffer(req) {
  return req.buffer().parse((res, cb) => {
    const chunks = [];
    res.on('data', (c) => chunks.push(c));
    res.on('end', () => cb(null, Buffer.concat(chunks)));
  });
}
const download = (batch) => asBuffer(request(app).get(`/v1/runs/batch/${batch}/reports.zip`).set('Authorization', auth));

/** The directory of an archive: [{ name, size }], in its order. */
function namesOf(zip) {
  const end = zip.length - 22;
  let at = zip.readUInt32LE(end + 16);
  const out = [];
  for (let i = 0; i < zip.readUInt16LE(end + 10); i += 1) {
    const nameLength = zip.readUInt16LE(at + 28);
    out.push({ name: zip.toString('utf8', at + 46, at + 46 + nameLength), size: zip.readUInt32LE(at + 24) });
    at += 46 + nameLength;
  }
  return out;
}

/** The files of an archive, extracted: [{ name, data }], in its order. */
const extracted = (zip) => zipFile.centralEntries(zip).map((e) => ({ name: e.name, data: zipFile.readZipEntry(zip, e.name, { maxBytes: 64 * 1024 * 1024 }) }));
/** How each entry is held: [{ name, method, compressedSize, size }]. */
const heldAs = (zip) => zipFile.centralEntries(zip).map(({ name, method, compressedSize, size }) => ({ name, method, compressedSize, size }));
/** Whether two lists of files are the same names and the same bytes, in the same order. */
const sameFiles = (a, b) => a.length === b.length && a.every((f, i) => f.name === b[i].name && f.data.equals(b[i].data));
// A report of text, as a run's are: it compresses well.
const reportText = (i, lines = 4000) => `<html><body>${Array.from({ length: lines }, (_, n) => `<tr><td>step ${n % 9}</td><td>check ${n} of run ${i}</td><td class="pass">PASS</td></tr>`).join('\n')}</body></html>`;

beforeAll(() => {
  run(`INSERT INTO companies (id, name, slug) VALUES (?, 'BRS Co', ?)`, [companyId, `brs-${tag}`]);
  run(`INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, 'x', 'test_manager')`, [tmId, companyId, `tm-${tag}@brs.test`]);
});

afterAll(() => {
  const safe = (sql, p) => { try { run(sql, p); } catch { /* ignore */ } };
  for (const batch of batches) {
    safe('DELETE FROM run_artifacts WHERE run_id IN (SELECT id FROM runs WHERE batch_id = ?)', [batch]);
    safe('DELETE FROM runs WHERE batch_id = ?', [batch]);
  }
  safe('DELETE FROM users WHERE company_id = ?', [companyId]);
  safe('DELETE FROM companies WHERE id = ?', [companyId]);
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

afterEach(() => jest.restoreAllMocks());

describe('the file a download gives', () => {
  const batch = newBatch();
  const expected = [];
  let res;

  beforeAll(async () => {
    // In the batch's order. The names are the scenario's, the extension the
    // file's, else the type's; a name already taken gets the run's id.
    const a = makeRun(batch, 'OTST_SALE_A');
    expected.push({ name: 'OTST_SALE_A.json', data: makeArtifact(a.id, 'json_results', '.bru_results.json', JSON.stringify({ scenario: 'A', pass: 10 })).data });
    expected.push({ name: 'OTST_SALE_A.html', data: makeArtifact(a.id, 'html_report', 'report_OTST_SALE_A.html', '<html>A ö✓</html>').data });
    // Larger than what a socket takes at once: the answer waits for the client.
    const b = makeRun(batch, 'OTST_SALE_B');
    expected.push({ name: 'OTST_SALE_B.html', data: makeArtifact(b.id, 'html_report', 'report.html', crypto.randomBytes(3 * 1024 * 1024)).data });
    // The same scenario run again in the batch.
    const again = makeRun(batch, 'OTST_SALE_A');
    expected.push({ name: `OTST_SALE_A_${again.id.slice(0, 8)}.json`, data: makeArtifact(again.id, 'json_results', '.bru_results.json', '{"again":true}').data });
    expected.push({ name: `OTST_SALE_A_${again.id.slice(0, 8)}.html`, data: makeArtifact(again.id, 'html_report', 'r.html', '<html>again</html>').data });
    expected.push({ name: `OTST_SALE_A_${again.id.slice(0, 8)}_2.html`, data: makeArtifact(again.id, 'html_report', 'second.html', '<html>second</html>').data });
    // A code that is not a file name, files without an extension, an empty file.
    const odd = makeRun(batch, '../Sale 1ADT: "é"');
    expected.push({ name: 'Sale-1ADT.html', data: makeArtifact(odd.id, 'html_report', 'report', '<html>odd</html>').data });
    expected.push({ name: 'Sale-1ADT.json', data: makeArtifact(odd.id, 'json_results', 'results', '').data });
    // A run without a scenario is named after itself.
    const unnamed = makeRun(batch, '--');
    expected.push({ name: `run-${unnamed.id.slice(0, 8)}.txt`, data: makeArtifact(unnamed.id, 'log', 'run.txt', 'a log').data });
    res = await download(batch);
  });

  test('holds the files of before, under the names of before, byte for byte once extracted', () => {
    expect(res.status).toBe(200);
    expect(namesOf(res.body)).toEqual(expected.map((e) => ({ name: e.name, size: e.data.length })));
    expect(sameFiles(extracted(res.body), expected)).toBe(true);
    // The archive of before, written with each entry as it is, holds the same files.
    expect(sameFiles(extracted(res.body), extracted(referenceZip(expected)))).toBe(true);
  });

  test('an entry that compression makes smaller is compressed, any other is held as it is', () => {
    const held = heldAs(res.body);
    const of = (name) => held.find((e) => e.name === name);
    // Three megabytes of random bytes, and an empty file: as they are.
    expect(of('OTST_SALE_B.html')).toEqual({ name: 'OTST_SALE_B.html', method: 0, compressedSize: 3 * 1024 * 1024, size: 3 * 1024 * 1024 });
    expect(of('Sale-1ADT.json')).toEqual({ name: 'Sale-1ADT.json', method: 0, compressedSize: 0, size: 0 });
    for (const e of held) {
      expect([0, 8]).toContain(e.method);
      if (e.method === 0) expect(e.compressedSize).toBe(e.size);
      else expect(e.compressedSize).toBeLessThan(e.size);
    }
    // Never larger than the archive of before.
    expect(res.body.length).toBeLessThanOrEqual(referenceZip(expected).length);
  });

  test('has the type and the name of before, and no length', () => {
    expect(res.headers['content-type']).toBe('application/zip');
    expect(res.headers['content-disposition']).toBe(`attachment; filename="brs-sandbox_2026-06-02_batch-${batch.slice(0, 8)}.zip"`);
    expect(res.headers['content-length']).toBeUndefined();
    expect(res.headers['transfer-encoding']).toBe('chunked');
  });

  test('is the same asked again', async () => {
    expect((await download(batch)).body.equals(res.body)).toBe(true);
  });

  test('is read off the thread: opened once per report, a part at a time, and never synchronously', async () => {
    // #1743: through the reader of a report file, which opens the file and
    // reads it a part at a time; it was read in one piece before.
    const off = jest.spyOn(fs.promises, 'open');
    const whole = jest.spyOn(fs.promises, 'readFile');
    const on = jest.spyOn(fs, 'readFileSync');
    const exists = jest.spyOn(fs, 'existsSync');
    await download(batch);
    const count = (spy) => spy.mock.calls.filter(([file]) => artifactPaths.has(file)).length;
    expect(count(off)).toBe(expected.length);
    expect(count(whole)).toBe(0);
    expect(count(on)).toBe(0);
    expect(count(exists)).toBe(0);
  });
});

describe('the name of the file', () => {
  const batchId = 'abcdef01-2345-4678-9abc-def012345678';
  test.each([
    ['the sandbox of the first run, without OTST_ and _Env', { env_name_used: 'OTST_sbb-int_Env', started_at: '2026-05-24 09:00:00' }, 'sbb-int_2026-05-24_batch-abcdef01.zip'],
    ['the day it was queued when it never started', { env_name_used: 'otst-Paxone-env', started_at: null, queued_at: '2026-05-23 23:59:59' }, 'Paxone_2026-05-23_batch-abcdef01.zip'],
    ['no environment, no date', { env_name_used: null, started_at: null, queued_at: null }, 'sandbox_run_batch-abcdef01.zip'],
    ['an environment that is no file name', { env_name_used: 'OTST_"../x y"_Env', started_at: '2026-01-02' }, 'x-y_2026-01-02_batch-abcdef01.zip'],
    ['an environment of dashes only', { env_name_used: '---', started_at: '2026-01-02' }, 'sandbox_2026-01-02_batch-abcdef01.zip'],
  ])('%s', (_name, first, expected) => {
    expect(archiveName([first, { env_name_used: 'OTST_other_Env', started_at: '2030-01-01' }], batchId)).toBe(expected);
  });

  test('an entry: the scenario, the file\'s extension or the type\'s, and the run when the name is taken', () => {
    const used = new Set();
    const one = { id: '11112222-aaaa-4bbb-8ccc-ddddeeeeffff', scenario_code: 'OTST_X' };
    expect(entryName(one, { filename: 'report.HTML', type: 'html_report' }, used)).toBe('OTST_X.HTML');
    expect(entryName(one, { filename: 'no-extension', type: 'html_report' }, used)).toBe('OTST_X.html');
    expect(entryName(one, { filename: null, type: 'json_results' }, used)).toBe('OTST_X.json');
    expect(entryName(one, { filename: 'again.json', type: 'json_results' }, used)).toBe('OTST_X_11112222.json');
    expect(entryName(one, { filename: 'third.json', type: 'json_results' }, used)).toBe('OTST_X_11112222_2.json');
    expect(entryName(one, { filename: 'fourth.json', type: 'json_results' }, used)).toBe('OTST_X_11112222_3.json');
    expect([...used]).toEqual(['OTST_X.HTML', 'OTST_X.html', 'OTST_X.json', 'OTST_X_11112222.json', 'OTST_X_11112222_2.json', 'OTST_X_11112222_3.json']);
  });
});

describe('what is skipped', () => {
  test('a report that is missing, damaged or outside the artifacts folder is left out, the others kept under their names', async () => {
    const batch = newBatch();
    const a = makeRun(batch, 'OTST_SKIP');
    makeArtifact(a.id, 'json_results', 'missing.json', '{}', { store: false });
    const damaged = makeArtifact(a.id, 'html_report', 'damaged.html', '<html>damaged</html>');
    const whole = fs.readFileSync(damaged.file);
    fs.writeFileSync(damaged.file, whole.subarray(0, whole.length - 5));
    const outside = path.resolve(__dirname, '../../package.json');
    run('INSERT INTO run_artifacts (id, run_id, type, filename, path) VALUES (?,?,?,?,?)', [crypto.randomUUID(), a.id, 'json_results', 'package.json', outside]);
    run('INSERT INTO run_artifacts (id, run_id, type, filename, path) VALUES (?,?,?,?,?)', [crypto.randomUUID(), a.id, 'json_results', 'nowhere.json', '']);
    const kept = makeArtifact(a.id, 'json_results', 'kept.json', '{"kept":true}');
    const html = makeArtifact(a.id, 'html_report', 'kept.html', '<html>kept</html>');

    const read = jest.spyOn(fs.promises, 'readFile');
    const opened = jest.spyOn(fs.promises, 'open');
    const res = await download(batch);
    expect(res.status).toBe(200);
    // A name is taken by a report that is read, never by one left out.
    expect(sameFiles(extracted(res.body), [{ name: 'OTST_SKIP.json', data: kept.data }, { name: 'OTST_SKIP.html', data: html.data }])).toBe(true);
    // What is outside the artifacts folder is not opened at all.
    expect(read.mock.calls.map(([file]) => file)).not.toContain(outside);
    expect(opened.mock.calls.map(([file]) => file)).not.toContain(outside);
    expect(opened.mock.calls.map(([file]) => file)).toContain(kept.file);
  });

  test('no report that can be read: 404, as before', async () => {
    const empty = newBatch();
    makeRun(empty, 'OTST_NO_REPORT');
    const unreadable = newBatch();
    const a = makeRun(unreadable, 'OTST_UNREADABLE');
    makeArtifact(a.id, 'json_results', 'gone.json', '{}', { store: false });
    for (const batch of [empty, unreadable]) {
      const res = await request(app).get(`/v1/runs/batch/${batch}/reports.zip`).set('Authorization', auth);
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ status: 404, title: 'No reports', detail: 'No downloadable artifacts found for this batch yet.' });
      expect(res.headers['content-type']).toMatch(/json/);
      expect(res.headers['content-disposition']).toBeUndefined();
    }
  });
});

// #1596: the reports are text, and compressed as they are put in the archive.
describe('the reports of a batch are compressed in its archive', () => {
  const batch = newBatch();
  const expected = [];
  let res;

  beforeAll(async () => {
    for (let i = 0; i < 6; i += 1) {
      const r = makeRun(batch, `OTST_PACK_${i}`);
      expected.push({ name: `OTST_PACK_${i}.json`, data: makeArtifact(r.id, 'json_results', '.bru_results.json', JSON.stringify({ run: i, results: Array.from({ length: 800 }, (_, n) => ({ test: `check ${n}`, status: 'pass' })) })).data });
      expected.push({ name: `OTST_PACK_${i}.html`, data: makeArtifact(r.id, 'html_report', 'report.html', reportText(i)).data });
    }
    res = await download(batch);
  });

  test('every report is compressed, and the file is a fraction of what its reports take', () => {
    expect(res.status).toBe(200);
    const held = heldAs(res.body);
    expect(held.map((e) => e.name)).toEqual(expected.map((e) => e.name));
    expect(held.every((e) => e.method === 8 && e.compressedSize < e.size / 5)).toBe(true);
    const plain = expected.reduce((sum, e) => sum + e.data.length, 0);
    expect(held.reduce((sum, e) => sum + e.size, 0)).toBe(plain);
    expect(res.body.length).toBeLessThan(plain / 5);
  });

  test('extracted, each report is the report: the same bytes, the same checksum, whoever inflates it', () => {
    expect(sameFiles(extracted(res.body), expected)).toBe(true);
    // Read without the server's own reader: the entry's bytes inflated by zlib, its CRC-32 as the directory gives it.
    const zip = res.body;
    const end = zip.length - 22;
    let at = zip.readUInt32LE(end + 16);
    for (const want of expected) {
      const nameLength = zip.readUInt16LE(at + 28);
      const local = zip.readUInt32LE(at + 42);
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const data = zlib.inflateRawSync(zip.subarray(start, start + zip.readUInt32LE(at + 20)));
      expect(data.equals(want.data)).toBe(true);
      expect(zip.readUInt32LE(at + 16)).toBe(zlib.crc32(want.data));
      // The entry's own header says the same as the directory.
      expect([zip.readUInt16LE(local + 8), zip.readUInt32LE(local + 14), zip.readUInt32LE(local + 18), zip.readUInt32LE(local + 22)])
        .toEqual([zip.readUInt16LE(at + 10), zip.readUInt32LE(at + 16), zip.readUInt32LE(at + 20), zip.readUInt32LE(at + 24)]);
      at += 46 + nameLength;
    }
  });

  test('the file ends as a whole archive, and is the same asked again', async () => {
    const zip = res.body;
    const end = zip.length - 22;
    expect(zip.readUInt32LE(end)).toBe(0x06054b50);
    expect(zip.readUInt32LE(end + 12) + zip.readUInt32LE(end + 16) + 22).toBe(zip.length);
    expect((await download(batch)).body.equals(zip)).toBe(true);
  });

  test('a report is compressed off the thread: zlib\'s asynchronous call, once per report, never its synchronous one', async () => {
    const off = jest.spyOn(zlib, 'deflateRaw');
    const on = [jest.spyOn(zlib, 'deflateRawSync'), jest.spyOn(zlib, 'deflateSync'), jest.spyOn(zlib, 'gzipSync')];
    await download(batch);
    expect(off).toHaveBeenCalledTimes(expected.length);
    expect(off.mock.calls.every(([, options]) => options.level === zipFile.DEFLATE_LEVEL)).toBe(true);
    expect(zipFile.DEFLATE_LEVEL).toBe(1);
    for (const spy of on) expect(spy).not.toHaveBeenCalled();
  });
});

describe('how many files the file will hold', () => {
  test('the answer says how many reports are where they are kept, and nothing of a size', async () => {
    const batch = newBatch();
    for (let i = 0; i < 5; i += 1) {
      const r = makeRun(batch, `OTST_ABOUT_${i}`);
      makeArtifact(r.id, 'html_report', 'report.html', crypto.randomBytes(20000 + 777 * i));
      makeArtifact(r.id, 'json_results', '.bru_results.json', JSON.stringify({ i, pad: 'x'.repeat(5000) }));
    }
    const res = await download(batch);
    expect(res.status).toBe(200);
    expect(res.headers[ENTRIES_HEADER.toLowerCase()]).toBe('10');
    expect(zipFile.centralEntries(res.body)).toHaveLength(10);
    expect(res.headers['x-archive-size-estimate']).toBeUndefined();
    expect(res.headers['content-length']).toBeUndefined();
  });

  test('it is asked off the thread, once per report, and never of a file outside the artifacts folder', async () => {
    const batch = newBatch();
    const a = makeRun(batch, 'OTST_ABOUT_WHAT');
    const kept = makeArtifact(a.id, 'html_report', 'kept.html', '<html>kept</html>');
    const damaged = makeArtifact(a.id, 'html_report', 'damaged.html', '<html>damaged</html>');
    const whole = fs.readFileSync(damaged.file);
    fs.writeFileSync(damaged.file, whole.subarray(0, whole.length - 5));
    const missing = makeArtifact(a.id, 'json_results', 'missing.json', '{}', { store: false });
    const outside = path.resolve(__dirname, '../../package.json');
    run('INSERT INTO run_artifacts (id, run_id, type, filename, path) VALUES (?,?,?,?,?)', [crypto.randomUUID(), a.id, 'json_results', 'package.json', outside]);
    run('INSERT INTO run_artifacts (id, run_id, type, filename, path) VALUES (?,?,?,?,?)', [crypto.randomUUID(), a.id, 'json_results', 'nowhere.json', '']);

    const off = jest.spyOn(fs.promises, 'stat');
    const on = jest.spyOn(fs, 'statSync');
    const res = await download(batch);
    const asked = off.mock.calls.map(([file]) => file);
    const onThread = on.mock.calls.map(([file]) => file).filter((file) => artifactPaths.has(file) || file === outside);
    on.mockRestore();
    expect(res.status).toBe(200);
    // A report that is there and cannot be read is counted and left out of the
    // file; one that is not there counts nothing.
    expect(res.headers[ENTRIES_HEADER.toLowerCase()]).toBe('2');
    expect(zipFile.centralEntries(res.body).map((e) => e.name)).toEqual(['OTST_ABOUT_WHAT.html']);
    expect(asked.filter((file) => artifactPaths.has(file)).sort()).toEqual([kept.file, damaged.file, missing.file].sort());
    expect(asked).not.toContain(outside);
    expect(asked).not.toContain(path.resolve(''));
    expect(asked).not.toContain(null);                       // nor asked of no file at all
    expect(onThread).toEqual([]);
  });

  test('the API\'s description names the header the answer carries', () => {
    const described = require('../../src/api/openapi').paths['/v1/runs/batch/{batchId}/reports.zip'].get.responses['200'].headers;
    expect(Object.keys(described)).toEqual([ENTRIES_HEADER]);
    expect(described[ENTRIES_HEADER].schema).toEqual({ type: 'integer' });
    expect(described[ENTRIES_HEADER].description).toMatch(/at most/);
    expect(described[ENTRIES_HEADER].description).toMatch(/decide nothing on it/);
    const said = require('../../src/api/openapi').paths['/v1/runs/batch/{batchId}/reports.zip'].get.description;
    expect(said).toMatch(/compressed \(DEFLATE/);
  });

  test('an answer that is not the file says nothing of a number of files', async () => {
    // A report that is there and cannot be read: something to count, and no file to send.
    const batch = newBatch();
    const a = makeRun(batch, 'OTST_ABOUT_NONE');
    const damaged = makeArtifact(a.id, 'html_report', 'damaged.html', '<html>damaged</html>');
    const whole = fs.readFileSync(damaged.file);
    fs.writeFileSync(damaged.file, whole.subarray(0, whole.length - 5));
    const res = await request(app).get(`/v1/runs/batch/${batch}/reports.zip`).set('Authorization', auth);
    expect(res.status).toBe(404);
    expect(res.headers[ENTRIES_HEADER.toLowerCase()]).toBeUndefined();
  });

  test('reports that take nothing where they are kept: the file, and no number', async () => {
    const res = fakeAnswer();
    const batch = newBatch();
    const r = makeRun(batch, 'OTST_ABOUT_ZERO');
    const made = makeArtifact(r.id, 'html_report', 'report.html', '<html>zero</html>');
    jest.spyOn(fs.promises, 'stat').mockImplementation(async () => ({ size: 0 }));
    await sendBatchReports(res, [{ id: r.id, scenario_code: r.scenario_code, env_name_used: 'OTST_brs_Env', queued_at: null, started_at: '2026-06-02 10:00:00' }], batch);
    expect(res.code).toBe(200);
    expect(res.ended).toBe(true);
    expect(Object.keys(res.headers).sort()).toEqual(['Content-Disposition', 'Content-Type']);
    expect(made.data.length).toBeGreaterThan(0);
  });
});

// A stand-in for the answer: what the server writes to it, and when.
function fakeAnswer({ takes = () => true } = {}) {
  const res = new EventEmitter();
  Object.assign(res, {
    log: [], headers: {}, code: null, body: null, ended: false, writableEnded: false, destroyed: false, headersSent: false,
    status(code) { res.code = code; return res; },
    setHeader(name, value) { res.headers[name] = value; },
    json(body) { res.body = body; res.headersSent = true; res.ended = true; res.writableEnded = true; return res; },
    write(chunk) {
      if (res.destroyed || res.ended) throw new Error('write after the end');
      res.headersSent = true;
      res.log.push(`write ${chunk.length}`);
      return takes(res.log.filter((l) => l.startsWith('write')).length);
    },
    end(chunk) {
      if (res.ended) throw new Error('ended twice');
      res.headersSent = true;
      res.log.push(`end ${chunk ? chunk.length : 0}`);
      res.ended = true;
      res.writableEnded = true;
      return res;
    },
    destroy() { res.destroyed = true; res.log.push('destroy'); res.emit('close'); return res; },
  });
  return res;
}
// Waits for what the server does next (a read of a file takes the time it
// takes), then leaves it the time to do more than it should.
async function until(condition, what) {
  const deadline = Date.now() + 5000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`never happened: ${what}`);
    await new Promise((r) => setTimeout(r, 2));
  }
}
const andAfter = () => new Promise((r) => setTimeout(r, 60));

describe('one report at a time', () => {
  const batch = newBatch();
  const runs = [];
  const sizes = [];
  let kept = 0;

  beforeAll(() => {
    for (let i = 0; i < 4; i += 1) {
      const r = makeRun(batch, `OTST_ORDER_${i}`);
      runs.push({ id: r.id, scenario_code: r.scenario_code, env_name_used: 'OTST_brs_Env', queued_at: null, started_at: '2026-06-02 10:00:00' });
      // Random bytes: compression does not make them smaller, so each is held as it is.
      const made = makeArtifact(r.id, 'html_report', 'report.html', crypto.randomBytes(1000 + i));
      sizes.push(made.data.length);
      kept += 1;
    }
  });

  // Each read of a report is noted in the answer's own log, between its writes.
  function watchReads(res) {
    const real = reportFile.readReportForArchive;
    return jest.spyOn(reportFile, 'readReportForArchive').mockImplementation(async (file, options) => {
      res.log.push('read');
      return real(file, options);
    });
  }

  test('a report is sent before the next is read, and the directory closes the file', async () => {
    const res = fakeAnswer();
    watchReads(res);
    await sendBatchReports(res, runs, batch);
    const entry = (i) => ['read', 'write 30', `write ${'OTST_ORDER_0.html'.length}`, `write ${sizes[i]}`];
    expect(res.log).toEqual([...entry(0), ...entry(1), ...entry(2), ...entry(3), `end ${4 * (46 + 'OTST_ORDER_0.html'.length) + 22}`]);
    expect(res.code).toBe(200);
    expect(res.headers).toEqual({ 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="brs_2026-06-02_batch-${batch.slice(0, 8)}.zip"`, [ENTRIES_HEADER]: String(kept) });
  });

  test('a client that reads slowly: nothing more is read until it has taken what was sent', async () => {
    // The answer's buffer is full after the fifth write: inside the second report.
    const res = fakeAnswer({ takes: (written) => written !== 5 });
    watchReads(res);
    const done = sendBatchReports(res, runs, batch);
    await until(() => res.log.length >= 7, 'the fifth write');
    await andAfter();
    expect(res.log.filter((l) => l === 'read')).toHaveLength(2);
    expect(res.log).toHaveLength(7);            // read, 3 writes, read, 2 writes
    expect(res.ended).toBe(false);
    res.emit('drain');
    await done;
    expect(res.log.filter((l) => l === 'read')).toHaveLength(4);
    expect(res.ended).toBe(true);
    expect(res.listenerCount('drain') + res.listenerCount('close')).toBe(0);
  });

  test('a client that went away while the server waited for it: nothing more is read or written', async () => {
    const res = fakeAnswer({ takes: (written) => written !== 2 });
    watchReads(res);
    const done = sendBatchReports(res, runs, batch);
    await until(() => res.log.length >= 3, 'the second write');
    await andAfter();
    const waiting = [...res.log];
    expect(waiting).toHaveLength(3);            // read, 2 writes
    res.destroyed = true;
    res.emit('close');
    await expect(done).resolves.toBeUndefined();
    expect(res.log).toEqual(waiting);
    expect(res.log.filter((l) => l === 'read')).toHaveLength(1);
    expect(res.ended).toBe(false);
    expect(res.listenerCount('drain') + res.listenerCount('close')).toBe(0);
  });

  test('a client that went away while the last report was sent: the file is not closed for it', async () => {
    // The answer's buffer is full at the last write of the last report.
    const res = fakeAnswer({ takes: (written) => written !== 12 });
    watchReads(res);
    const done = sendBatchReports(res, runs, batch);
    await until(() => res.log.length >= 16, 'the last write');
    res.destroyed = true;
    res.emit('close');
    await expect(done).resolves.toBeUndefined();
    expect(res.log).toHaveLength(16);           // four times a read and three writes, and no end
    expect(res.ended).toBe(false);
  });

  test('a client that went away between two reports: the next is not read', async () => {
    const res = fakeAnswer();
    const real = reportFile.readReportForArchive;
    jest.spyOn(reportFile, 'readReportForArchive').mockImplementation(async (file, options) => {
      res.log.push('read');
      const data = await real(file, options);
      if (res.log.filter((l) => l === 'read').length === 2) res.destroyed = true;   // gone while the second was read
      return data;
    });
    await expect(sendBatchReports(res, runs, batch)).resolves.toBeUndefined();
    expect(res.log.filter((l) => l === 'read')).toHaveLength(2);
    expect(res.log.filter((l) => l.startsWith('write'))).toHaveLength(3);   // the first report only
    expect(res.ended).toBe(false);
  });

  test('a client that went away before anything was read: nothing is read', async () => {
    const res = fakeAnswer();
    res.destroyed = true;
    const read = watchReads(res);
    await expect(sendBatchReports(res, runs, batch)).resolves.toBeUndefined();
    expect(read).not.toHaveBeenCalled();
    expect(res.log).toEqual([]);
    expect(res.body).toBeNull();
  });

  // A writer that refuses its `refusedAt`-th entry, as the format's limits do.
  function writerRefusing(refusedAt) {
    const real = zipFile.zipWriter;
    return jest.spyOn(zipFile, 'zipWriter').mockImplementation(() => {
      const writer = real();
      return {
        async deflatedEntry(name, data) {
          if (writer.entries + 1 === refusedAt) throw new RangeError('a ZIP holds 4 GB at most');
          return writer.deflatedEntry(name, data);
        },
        end: () => writer.end(),
        get entries() { return writer.entries; },
      };
    });
  }

  test('the first report cannot go in an archive: 500 as before, and nothing of a file', async () => {
    writerRefusing(1);
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => {});
    const res = fakeAnswer();
    watchReads(res);
    await sendBatchReports(res, runs, batch);
    expect(res.code).toBe(500);
    expect(res.body).toEqual({ status: 500, title: 'Zip failed', detail: 'Could not build the report archive.' });
    expect(res.log).toEqual(['read']);
    expect(res.headers).toEqual({});
    expect(warn).not.toHaveBeenCalled();
  });

  test('a later report cannot go in: the connection is cut, so the download fails, and it is logged', async () => {
    writerRefusing(3);
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => {});
    const res = fakeAnswer();
    watchReads(res);
    await expect(sendBatchReports(res, runs, batch)).resolves.toBeUndefined();
    expect(res.log.filter((l) => l === 'read')).toHaveLength(3);
    expect(res.log.filter((l) => l.startsWith('write'))).toHaveLength(6);
    expect(res.log.at(-1)).toBe('destroy');
    // Never closed as a whole archive that misses reports, and no second answer.
    expect(res.ended).toBe(false);
    expect(res.body).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toEqual({ err: 'a ZIP holds 4 GB at most', entries: 2 });
  });

  test('over HTTP: a batch whose archive is cut gives the client a download that fails, not a file', async () => {
    writerRefusing(2);
    jest.spyOn(logger, 'warn').mockImplementation(() => {});
    const server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    try {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/v1/runs/batch/${batch}/reports.zip`, { headers: { Authorization: auth } });
      expect(res.status).toBe(200);
      await expect(res.arrayBuffer()).rejects.toThrow();
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

// The file takes the time its reader takes (#221 review): what the route
// checked when the request came is asked again as the file is made.
describe('the caller\'s right to a run is asked again before each of its reports is read', () => {
  const batch = newBatch();
  const runs = [];
  beforeAll(() => {
    for (let i = 0; i < 4; i += 1) {
      const r = makeRun(batch, `OTST_RIGHT_${i}`);
      runs.push({ id: r.id, scenario_code: r.scenario_code, env_name_used: 'OTST_brs_Env', queued_at: null, started_at: '2026-06-02 10:00:00' });
      makeArtifact(r.id, 'html_report', 'report.html', `<html>${i}</html>`);
    }
    // The second run has two reports: each is asked for.
    makeArtifact(runs[1].id, 'json_results', 'results.json', '{"results":[]}');
  });
  const readsOf = (res) => {
    const real = reportFile.readReportForArchive;
    return jest.spyOn(reportFile, 'readReportForArchive').mockImplementation(async (file, options) => {
      res.log.push('read');
      return real(file, options);
    });
  };

  test('asked once per report, with its run, before the report is read', async () => {
    const res = fakeAnswer();
    readsOf(res);
    const asked = [];
    await sendBatchReports(res, runs, batch, { mayRead: (run) => { asked.push(run.id); res.log.push('asked'); return true; } });
    expect(asked).toEqual([runs[0].id, runs[1].id, runs[1].id, runs[2].id, runs[3].id]);
    expect(res.log.filter((l) => l === 'asked' || l === 'read')).toEqual(['asked', 'read', 'asked', 'read', 'asked', 'read', 'asked', 'read', 'asked', 'read']);
    expect(res.ended).toBe(true);
  });

  test('a run no longer the caller\'s once the file has started: the connection is cut, nothing more is read, and it is logged', async () => {
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => {});
    const res = fakeAnswer();
    readsOf(res);
    const done = sendBatchReports(res, runs, batch, { mayRead: (run) => run.id !== runs[2].id });
    await expect(done).resolves.toBeUndefined();
    expect(res.log.filter((l) => l === 'read')).toHaveLength(3);          // the first run's report and the second's two
    expect(res.log.at(-1)).toBe('destroy');
    expect(res.ended).toBe(false);
    expect(res.body).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toEqual({ runId: runs[2].id });
  });

  test('the last run of the batch no longer the caller\'s: cut as well, the file is not closed as a whole archive', async () => {
    jest.spyOn(logger, 'warn').mockImplementation(() => {});
    const res = fakeAnswer();
    readsOf(res);
    await expect(sendBatchReports(res, runs, batch, { mayRead: (run) => run.id !== runs[3].id })).resolves.toBeUndefined();
    expect(res.log.filter((l) => l === 'read')).toHaveLength(4);
    expect(res.log.at(-1)).toBe('destroy');
    expect(res.log.some((l) => l.startsWith('end'))).toBe(false);
    expect(res.ended).toBe(false);
  });

  test('a run no longer the caller\'s before anything was sent is left out, and the file holds the others', async () => {
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => {});
    const res = fakeAnswer();
    readsOf(res);
    let first = true;
    await sendBatchReports(res, runs, batch, { mayRead: () => { const was = first; first = false; return !was; } });
    expect(res.code).toBe(200);
    expect(res.ended).toBe(true);
    expect(res.log.filter((l) => l === 'read')).toHaveLength(4);          // all but the first run's
    expect(res.log).not.toContain('destroy');
    expect(warn).not.toHaveBeenCalled();
  });

  test('no run the caller may read any more: 404, and nothing is read', async () => {
    const res = fakeAnswer();
    const read = readsOf(res);
    await sendBatchReports(res, runs, batch, { mayRead: () => false });
    expect(res.code).toBe(404);
    expect(res.body.title).toBe('No reports');
    expect(read).not.toHaveBeenCalled();
    expect(res.log).toEqual([]);
  });

  // Over HTTP, on a real connection: what `change` does while the second
  // report is read is seen before the third is.
  async function downloadWhile(change) {
    const real = reportFile.readReportForArchive;
    let reads = 0;
    jest.spyOn(reportFile, 'readReportForArchive').mockImplementation(async (file, options) => {
      reads += 1;
      if (reads === 2) change();
      return real(file, options);
    });
    jest.spyOn(logger, 'warn').mockImplementation(() => {});
    const server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    try {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/v1/runs/batch/${batch}/reports.zip`, { headers: { Authorization: auth } });
      const body = await res.arrayBuffer().then((b) => Buffer.from(b), () => null);
      return { status: res.status, body, reads };
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  }

  test('nothing changes: the whole file', async () => {
    const whole = await downloadWhile(() => {});
    expect(whole.status).toBe(200);
    expect(namesOf(whole.body)).toHaveLength(5);
    expect(whole.reads).toBe(5);
  });

  test('the caller\'s session ends while the file is made: the download fails, and no report is read after it', async () => {
    try {
      const cut = await downloadWhile(() => run(`UPDATE users SET status = 'inactive' WHERE id = ?`, [tmId]));
      expect(cut.status).toBe(200);
      expect(cut.body).toBeNull();
      expect(cut.reads).toBe(2);
    } finally {
      run(`UPDATE users SET status = 'active' WHERE id = ?`, [tmId]);
    }
  });

  test('a run of the batch is deleted while the file is made: the download fails at that run', async () => {
    try {
      const cut = await downloadWhile(() => run(`UPDATE runs SET status = 'DELETED' WHERE id = ?`, [runs[2].id]));
      expect(cut.body).toBeNull();
      expect(cut.reads).toBe(3);                                         // the second run's two reports were its own to read
    } finally {
      run(`UPDATE runs SET status = 'COMPLETED' WHERE id = ?`, [runs[2].id]);
    }
  });
});

describe('a reader that takes nothing is no longer waited for', () => {
  const batch = newBatch();
  const runs = [];
  beforeAll(() => {
    for (let i = 0; i < 3; i += 1) {
      const r = makeRun(batch, `OTST_IDLE_${i}`);
      runs.push({ id: r.id, scenario_code: r.scenario_code, env_name_used: 'OTST_brs_Env', queued_at: null, started_at: '2026-06-02 10:00:00' });
      makeArtifact(r.id, 'html_report', 'report.html', crypto.randomBytes(800));
    }
  });
  const idleMs = 40;
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));

  test('the default is a minute', () => {
    expect(IDLE_MS).toBe(60 * 1000);
  });

  test('what waits stays what it was for the time allowed: the connection is cut, once, and it is logged', async () => {
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => {});
    const res = fakeAnswer({ takes: (written) => written !== 2 });
    res.writableLength = 5000;
    const started = Date.now();
    await expect(sendBatchReports(res, runs, batch, { idleMs })).resolves.toBeUndefined();
    expect(Date.now() - started).toBeGreaterThanOrEqual(idleMs - 5);
    expect(res.log.at(-1)).toBe('destroy');
    expect(res.ended).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toEqual({ waiting: 5000, idleMs });
    // The look is not taken again once the waiting is over.
    await pause(3 * idleMs);
    expect(res.log.filter((l) => l === 'destroy')).toHaveLength(1);
    expect(res.listenerCount('drain') + res.listenerCount('close')).toBe(0);
  });

  test('a reader that takes some at each look is waited for, however slow, then the file goes on', async () => {
    const res = fakeAnswer({ takes: (written) => written !== 2 });
    res.writableLength = 5000;
    const taking = setInterval(() => { res.writableLength -= 100; }, 10);
    try {
      const done = sendBatchReports(res, runs, batch, { idleMs });
      await pause(5 * idleMs);
      expect(res.log).not.toContain('destroy');
      expect(res.ended).toBe(false);
      res.emit('drain');
      await done;
      expect(res.ended).toBe(true);
    } finally {
      clearInterval(taking);
    }
    // No look is left behind: nothing is cut afterwards.
    await pause(3 * idleMs);
    expect(res.log).not.toContain('destroy');
  });

  test('a reader that took some, then nothing more, is cut at the look after', async () => {
    jest.spyOn(logger, 'warn').mockImplementation(() => {});
    const res = fakeAnswer({ takes: (written) => written !== 2 });
    res.writableLength = 5000;
    const done = sendBatchReports(res, runs, batch, { idleMs });
    await pause(idleMs / 2);
    res.writableLength = 4000;                                           // took some before the first look
    const started = Date.now();
    await expect(done).resolves.toBeUndefined();
    expect(Date.now() - started).toBeGreaterThanOrEqual(idleMs);         // not at the first look: at the second
    expect(res.log.at(-1)).toBe('destroy');
  });

  test('a buffer that only grew is a reader that took nothing', async () => {
    jest.spyOn(logger, 'warn').mockImplementation(() => {});
    const res = fakeAnswer({ takes: (written) => written !== 2 });
    res.writableLength = 5000;
    const done = sendBatchReports(res, runs, batch, { idleMs });
    await pause(idleMs / 2);
    res.writableLength = 6000;
    await expect(done).resolves.toBeUndefined();
    expect(res.log.at(-1)).toBe('destroy');
  });
});

// An answer says 'drain' or 'close' only while it has its connection: one that
// follows another on the same connection has none until that one has ended.
describe('every wait ends', () => {
  const batch = newBatch();
  const runs = [];
  beforeAll(() => {
    for (let i = 0; i < 3; i += 1) {
      const r = makeRun(batch, `OTST_ENDS_${i}`);
      runs.push({ id: r.id, scenario_code: r.scenario_code, env_name_used: 'OTST_brs_Env', queued_at: null, started_at: '2026-06-02 10:00:00' });
      makeArtifact(r.id, 'html_report', 'report.html', crypto.randomBytes(800));
    }
  });
  const idleMs = 40;
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));
  const turn = () => new Promise((r) => setImmediate(r));
  const countReads = () => jest.spyOn(reportFile, 'readReportForArchive');
  // An answer that says nothing when it is destroyed, as one without its connection.
  function silentWhenDestroyed(res) {
    res.destroy = () => { res.destroyed = true; res.log.push('destroy'); return res; };
    return res;
  }
  // The connection a request came on, as far as the archive looks at it.
  function withConnection(res) {
    res.req = { socket: Object.assign(new EventEmitter(), { destroyed: false }) };
    return res.req.socket;
  }

  test('an answer destroyed for a reader that took nothing is no longer waited for, even when it does not say it closed', async () => {
    jest.spyOn(logger, 'warn').mockImplementation(() => {});
    const res = silentWhenDestroyed(fakeAnswer({ takes: (written) => written !== 2 }));
    res.writableLength = 5000;
    const reads = countReads();
    await expect(sendBatchReports(res, runs, batch, { idleMs })).resolves.toBeUndefined();
    expect(res.log.at(-1)).toBe('destroy');
    expect(reads).toHaveBeenCalledTimes(1);
    // The look is not taken again, and nothing listens any more.
    await pause(3 * idleMs);
    expect(res.log.filter((l) => l === 'destroy')).toHaveLength(1);
    expect(res.listenerCount('drain') + res.listenerCount('close')).toBe(0);
  });

  test('the request\'s connection closes while the server waits for the reader: the wait ends, nothing more is read or written, and the file is cut', async () => {
    const res = fakeAnswer({ takes: (written) => written !== 2 });
    const connection = withConnection(res);
    const reads = countReads();
    const done = sendBatchReports(res, runs, batch);
    await until(() => res.log.length >= 2, 'the second write');
    await andAfter();
    expect(connection.listenerCount('close')).toBe(1);
    const waiting = [...res.log];
    connection.destroyed = true;
    connection.emit('close');
    await expect(done).resolves.toBeUndefined();
    // The answer was not told: the file it had started is cut here.
    expect(res.log).toEqual([...waiting, 'destroy']);
    expect(reads).toHaveBeenCalledTimes(1);
    expect(res.ended).toBe(false);
    expect(res.listenerCount('drain') + res.listenerCount('close') + connection.listenerCount('close')).toBe(0);
  });

  test('a connection that closed between two reports: the next is not read, though the answer was not told', async () => {
    const res = fakeAnswer();
    const connection = withConnection(res);
    const real = reportFile.readReportForArchive;
    const reads = jest.spyOn(reportFile, 'readReportForArchive').mockImplementation(async (file, options) => {
      const data = await real(file, options);
      if (reads.mock.calls.length === 2) connection.destroyed = true;     // closed while the second was read
      return data;
    });
    await expect(sendBatchReports(res, runs, batch)).resolves.toBeUndefined();
    expect(reads).toHaveBeenCalledTimes(2);
    expect(res.log.filter((l) => l.startsWith('write'))).toHaveLength(3);   // the first report only
    expect(res.ended).toBe(false);
  });

  test('a wait that starts on a connection already closed ends at once', async () => {
    const res = fakeAnswer({ takes: () => false });
    const connection = withConnection(res);
    // Closed during the first write: the answer was not told, and no event is to come.
    const write = res.write;
    res.write = (chunk) => { connection.destroyed = true; return write(chunk); };
    await expect(sendBatchReports(res, runs, batch, { idleMs: 60 * 1000 })).resolves.toBeUndefined();
    expect(res.log.filter((l) => l.startsWith('write'))).toHaveLength(1);
    expect(connection.listenerCount('close')).toBe(0);
  });

  test('an answer that has not its connection yet reads nothing until its turn comes, then the file is whole', async () => {
    const res = fakeAnswer();
    res.socket = null;
    const reads = countReads();
    const stat = jest.spyOn(fs.promises, 'stat');
    const done = sendBatchReports(res, runs, batch);
    await andAfter();
    expect(reads).not.toHaveBeenCalled();
    expect(stat).not.toHaveBeenCalled();
    expect(res.log).toEqual([]);
    res.socket = {};
    res.emit('socket', res.socket);
    await done;
    expect(reads).toHaveBeenCalledTimes(3);
    expect(res.ended).toBe(true);
    expect(res.log).not.toContain('destroy');
    expect(res.listenerCount('socket') + res.listenerCount('close')).toBe(0);
  });

  test('its turn does not come in the time allowed a reader: it is destroyed and no longer waited for, once, nothing read, and it is logged', async () => {
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => {});
    const res = silentWhenDestroyed(fakeAnswer());
    res.socket = null;
    const reads = countReads();
    const started = Date.now();
    await expect(sendBatchReports(res, runs, batch, { idleMs })).resolves.toBeUndefined();
    expect(Date.now() - started).toBeGreaterThanOrEqual(idleMs - 5);
    expect(res.log).toEqual(['destroy']);
    expect(reads).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]).toEqual([{ idleMs }, 'a batch\'s reports archive was cut: its turn on its connection did not come']);
    await pause(3 * idleMs);
    expect(res.log).toEqual(['destroy']);
    // Nothing waits any more: what is left on the answer closes its connection when its turn comes.
    expect(res.listenerCount('close')).toBe(0);
    expect(res.listenerCount('socket')).toBe(1);
  });

  // #1703: Node up to 24.15 closed the connection of an answer destroyed
  // before its turn, when the turn came. Node since 24.16 gives it its
  // connection and sends nothing: the connection stayed open on a request
  // nothing answered.
  test('an answer cut before its turn closes its connection when the turn comes, once', async () => {
    jest.spyOn(logger, 'warn').mockImplementation(() => {});
    const res = silentWhenDestroyed(fakeAnswer());
    res.socket = null;
    await sendBatchReports(res, runs, batch, { idleMs });
    const connection = { destroy: jest.fn() };
    res.emit('socket', connection);
    expect(connection.destroy).toHaveBeenCalledTimes(1);
    expect(res.listenerCount('socket')).toBe(0);
  });

  test('an answer cut while it has its connection leaves nothing on itself: destroying it closes the connection', async () => {
    jest.spyOn(logger, 'warn').mockImplementation(() => {});
    const res = silentWhenDestroyed(fakeAnswer({ takes: () => false }));
    res.socket = {};
    await sendBatchReports(res, runs, batch, { idleMs });
    expect(res.log.at(-1)).toBe('destroy');
    expect(res.listenerCount('socket') + res.listenerCount('close') + res.listenerCount('drain')).toBe(0);
  });

  // In the two tests below the look is not to come before the wait ends: it
  // is a minute away, and the test says that it was put away.
  test('the connection closes before its turn comes: nothing is read, nothing is logged, and the look is put away', async () => {
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => {});
    const putAway = jest.spyOn(global, 'clearInterval');
    const res = fakeAnswer();
    res.socket = null;
    const connection = withConnection(res);
    const reads = countReads();
    const done = sendBatchReports(res, runs, batch);
    await turn();
    expect(connection.listenerCount('close')).toBe(1);
    expect(putAway).not.toHaveBeenCalled();
    connection.destroyed = true;
    connection.emit('close');
    await expect(done).resolves.toBeUndefined();
    expect(reads).not.toHaveBeenCalled();
    expect(res.log).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
    expect(putAway).toHaveBeenCalledTimes(1);
    expect(res.listenerCount('socket') + res.listenerCount('close') + connection.listenerCount('close')).toBe(0);
  });

  test('an answer that was destroyed before its turn came is answered nothing, for a batch with no report either', async () => {
    const putAway = jest.spyOn(global, 'clearInterval');
    const res = fakeAnswer();
    res.socket = null;
    const done = sendBatchReports(res, [{ id: 'a-run-with-no-report', scenario_code: 'OTST_NONE' }], batch);
    await turn();
    res.destroy();
    await expect(done).resolves.toBeUndefined();
    expect(res.code).toBeNull();
    expect(res.body).toBeNull();
    expect(res.log).toEqual(['destroy']);
    expect(putAway).toHaveBeenCalledTimes(1);
  });

  test('an error once the file has started: the file is cut, and the error is the caller\'s', async () => {
    const res = fakeAnswer();
    let asked = 0;
    const mayRead = () => {
      asked += 1;
      if (asked === 2) throw new Error('the stored user could not be read');
      return true;
    };
    await expect(sendBatchReports(res, runs, batch, { mayRead })).rejects.toThrow('the stored user could not be read');
    expect(res.log.filter((l) => l.startsWith('write'))).toHaveLength(3);
    expect(res.log.at(-1)).toBe('destroy');
    expect(res.ended).toBe(false);
  });

  test('an error before anything was sent cuts nothing: the caller answers it', async () => {
    const res = fakeAnswer();
    const mayRead = () => { throw new Error('the stored user could not be read'); };
    await expect(sendBatchReports(res, runs, batch, { mayRead })).rejects.toThrow('the stored user could not be read');
    expect(res.log).toEqual([]);
    expect(res.destroyed).toBe(false);
  });

  test('a file that ended, or an answer that is not the file, is not cut', async () => {
    const whole = fakeAnswer();
    await sendBatchReports(whole, runs, batch);
    expect(whole.ended).toBe(true);
    expect(whole.log).not.toContain('destroy');
    const none = fakeAnswer();
    await sendBatchReports(none, runs, batch, { mayRead: () => false });
    expect(none.code).toBe(404);
    expect(none.log).not.toContain('destroy');
  });
});

describe('one account is sent a few files at a time', () => {
  const batch = newBatch();
  beforeAll(() => {
    const r = makeRun(batch, 'OTST_PLACE');
    makeArtifact(r.id, 'html_report', 'report.html', '<html>place</html>');
  });

  test('two at a time for an account; a place given back is a place again, and giving it back twice gives it back once', () => {
    expect(ARCHIVES_AT_ONCE).toBe(2);
    const account = crypto.randomUUID();
    const first = archivePlace(account);
    const second = archivePlace(account);
    expect(typeof first).toBe('function');
    expect(typeof second).toBe('function');
    expect(archivePlace(account)).toBeNull();
    // Another account has its own.
    const other = archivePlace(crypto.randomUUID());
    expect(typeof other).toBe('function');
    first();
    first();
    const third = archivePlace(account);
    expect(typeof third).toBe('function');
    expect(archivePlace(account)).toBeNull();
    second();
    third();
    other();
    // All given back: two places again.
    const again = [archivePlace(account), archivePlace(account)];
    expect(again.every((place) => typeof place === 'function')).toBe(true);
    again.forEach((place) => place());
  });

  test('a third file asked while two are being sent: 429 with what to do, and nothing is read; once one has ended, the file', async () => {
    const places = [archivePlace(tmId), archivePlace(tmId)];
    const read = jest.spyOn(reportFile, 'readReportForArchive');
    const stat = jest.spyOn(fs.promises, 'stat');
    try {
      const refused = await request(app).get(`/v1/runs/batch/${batch}/reports.zip`).set('Authorization', auth);
      expect(refused.status).toBe(429);
      expect(refused.headers['retry-after']).toBe('30');
      expect(refused.body).toEqual({ status: 429, title: 'Too Many Requests', detail: '2 archives of reports are already being sent to this account. Wait for one to end.' });
      expect(read).not.toHaveBeenCalled();
      expect(stat).not.toHaveBeenCalled();
      places.pop()();
      const res = await download(batch);
      expect(res.status).toBe(200);
      expect(namesOf(res.body).map((e) => e.name)).toEqual(['OTST_PLACE.html']);
    } finally {
      places.forEach((place) => place());
    }
  });

  test('a file that ended, one that was refused and one that was cut each give their place back', async () => {
    // More files than places, one after another: each has ended before the next is asked.
    for (let i = 0; i < ARCHIVES_AT_ONCE + 2; i += 1) expect((await download(batch)).status).toBe(200);
    const empty = newBatch();
    makeRun(empty, 'OTST_NO_REPORT');
    for (let i = 0; i < ARCHIVES_AT_ONCE + 1; i += 1) {
      expect((await request(app).get(`/v1/runs/batch/${empty}/reports.zip`).set('Authorization', auth)).status).toBe(404);
    }
    jest.spyOn(logger, 'warn').mockImplementation(() => {});
    const real = zipFile.zipWriter;
    jest.spyOn(zipFile, 'zipWriter').mockImplementation(() => {
      const writer = real();
      return { entry() { throw new RangeError('a ZIP holds 4 GB at most'); }, end: () => writer.end(), get entries() { return writer.entries; } };
    });
    for (let i = 0; i < ARCHIVES_AT_ONCE + 1; i += 1) {
      expect((await request(app).get(`/v1/runs/batch/${batch}/reports.zip`).set('Authorization', auth)).status).toBe(500);
    }
    jest.restoreAllMocks();
    expect((await download(batch)).status).toBe(200);
  });

  test('a batch the caller may not read takes no place', async () => {
    const places = [archivePlace(tmId), archivePlace(tmId)];
    try {
      const res = await request(app).get(`/v1/runs/batch/${crypto.randomUUID()}/reports.zip`).set('Authorization', auth);
      expect(res.status).toBe(404);
    } finally {
      places.forEach((place) => place());
    }
  });
});
