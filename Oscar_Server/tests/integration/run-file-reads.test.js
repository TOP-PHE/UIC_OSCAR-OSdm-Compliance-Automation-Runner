// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * run-file-reads.test.js — a file of a run that a route serves is read as
 * every file of a run is (#1614).
 *
 * A file of a run (a report, Bruno's results) holds up to 100 MB. Since #1607
 * its readers read it off the thread and a part at a time, with a ceiling;
 * the two routes that serve one read it in one piece on the thread until
 * now. Held here, for GET /v1/runs/:id/artifacts/:aid (server.test.js holds
 * the same for GET /artifacts/:runId/:filename):
 *
 *   - the file is read through readRunFile(): off the thread, a part at a
 *     time, never in one piece;
 *   - what is answered is what was answered, byte for byte, for a file of
 *     one part and of several;
 *   - a file that holds more than a run's file is not read, and is answered
 *     as a file that cannot be read.
 */

process.env.JWT_SECRET = 'test-jwt-secret-for-run-file-reads';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const { buildAppWithRoute } = require('../helpers/test-app');
const { run } = require('../../src/db/db');
const atRest = require('../../src/utils/at-rest');
const logger = require('../../src/utils/logger');
const { readRunFile } = require('../../src/utils/runDocument');
const { MAX_RESULT_BYTES } = require('../../src/utils/runResults');

const app = buildAppWithRoute('/v1/runs', '../../src/api/routes/runs');

const ARTIFACTS_DIR = path.resolve(__dirname, '../../data/artifacts');
const companyId = crypto.randomUUID();
const userId = crypto.randomUUID();
const runId = crypto.randomUUID();
const tag = companyId.slice(0, 8);
const auth = `Bearer ${jwt.sign({ sub: userId, email: `tm-${tag}@rfr.test`, companyId, role: 'test_manager' },
  process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' })}`;
const runDir = path.join(ARTIFACTS_DIR, runId);
const CEILING = MAX_RESULT_BYTES + atRest.HEADER_LEN;

/** A file of the run, kept as `kept` says: { id, file }. */
function artifact(filename, type, kept) {
  const file = path.join(runDir, filename);
  kept(file);
  const id = crypto.randomUUID();
  run('INSERT INTO run_artifacts (id, run_id, type, filename, path) VALUES (?,?,?,?,?)', [id, runId, type, filename, file]);
  return { id, file };
}
const encrypted = (data) => (file) => fs.writeFileSync(file, atRest.encryptBuffer(data));
// As long as `bytes` on disk, and nothing written: the file is looked at, never read.
const ofSize = (bytes) => (file) => {
  fs.writeFileSync(file, '');
  fs.truncateSync(file, bytes);
};
const read = (id) => request(app).get(`/v1/runs/${runId}/artifacts/${id}`).set('Authorization', auth)
  .buffer().parse((res, cb) => {
    const chunks = [];
    res.on('data', (c) => chunks.push(c));
    res.on('end', () => cb(null, Buffer.concat(chunks)));
  });

beforeAll(() => {
  run(`INSERT INTO companies (id, name, slug) VALUES (?, 'RFR Co', ?)`, [companyId, `rfr-${tag}`]);
  run(`INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, 'x', 'test_manager')`, [userId, companyId, `tm-${tag}@rfr.test`]);
  run(`INSERT INTO runs (id, company_id, user_id, status, scenario_code) VALUES (?, ?, ?, 'COMPLETED', 'OTST_READ')`, [runId, companyId, userId]);
  fs.mkdirSync(runDir, { recursive: true });
});

afterAll(() => {
  const safe = (sql, p) => { try { run(sql, p); } catch { /* ignore */ } };
  safe('DELETE FROM auth_events WHERE company_id = ?', [companyId]);   // a file read is an export, and its line names the user (#1682)
  safe('DELETE FROM run_artifacts WHERE run_id = ?', [runId]);
  safe('DELETE FROM runs WHERE id = ?', [runId]);
  safe('DELETE FROM users WHERE company_id = ?', [companyId]);
  safe('DELETE FROM companies WHERE id = ?', [companyId]);
  fs.rmSync(runDir, { recursive: true, force: true });
});

afterEach(() => jest.restoreAllMocks());

describe('readRunFile', () => {
  test('gives the bytes that were kept: a file of one part, of several, and a plain file of before', async () => {
    const small = crypto.randomBytes(2000);
    const large = crypto.randomBytes(2 * atRest.PART_BYTES + 77);
    const one = path.join(runDir, 'one.bin');
    const several = path.join(runDir, 'several.bin');
    const plain = path.join(runDir, 'plain.json');
    fs.writeFileSync(one, atRest.encryptBuffer(small));
    await atRest.encryptToFileAsync(large, several);
    fs.writeFileSync(plain, '{"written":"before files were encrypted"}');
    expect((await readRunFile(one)).equals(small)).toBe(true);
    expect((await readRunFile(several)).equals(large)).toBe(true);
    expect((await readRunFile(plain)).toString('utf8')).toBe('{"written":"before files were encrypted"}');
  });

  test('reads with the ceiling of a run\'s file: a file that holds one byte more is not read', async () => {
    const parts = jest.spyOn(atRest, 'decryptEitherFromFileInParts');
    const opened = jest.spyOn(fs.promises, 'readFile');
    const past = path.join(runDir, 'past-ceiling.bin');
    ofSize(CEILING + 1)(past);
    await expect(readRunFile(past)).rejects.toMatchObject({ code: 'ETOOBIG' });
    // The ceiling is the reader's own: the most the file holds as it was
    // (#1743; report-file.test.js holds what the reader does with it). For a
    // file stored as it is, that is this many bytes on the disk, as before.
    expect(parts).toHaveBeenCalledWith(past, { maxBytes: MAX_RESULT_BYTES });
    expect(CEILING).toBe(100 * 1024 * 1024 + 34);
    expect(opened).not.toHaveBeenCalled();
    fs.rmSync(past);
  });

  test('a file changed where it is kept gives an error, never bytes', async () => {
    const file = path.join(runDir, 'changed.bin');
    const bytes = atRest.encryptBuffer(crypto.randomBytes(5000));
    bytes[bytes.length - 1] ^= 0xff;
    fs.writeFileSync(file, bytes);
    await expect(readRunFile(file)).rejects.toThrow();
  });
});

describe('GET /v1/runs/:id/artifacts/:aid', () => {
  test('the file is read off the thread, a part at a time, once: never in one piece', async () => {
    const data = Buffer.from(JSON.stringify([{ suiteName: 'kept' }]));
    const { id, file } = artifact('results.json', 'json_results', encrypted(data));
    const whole = jest.spyOn(atRest, 'decryptFromFile');
    const sync = jest.spyOn(fs, 'readFileSync');
    const parts = jest.spyOn(atRest, 'decryptEitherFromFileInParts');
    const res = await read(id);
    expect(res.status).toBe(200);
    expect(res.body.equals(data)).toBe(true);
    expect(parts).toHaveBeenCalledTimes(1);
    expect(parts).toHaveBeenCalledWith(file, { maxBytes: MAX_RESULT_BYTES });
    expect(whole).not.toHaveBeenCalled();
    expect(sync.mock.calls.filter(([name]) => name === file)).toEqual([]);
  });

  test('a file of several parts is answered byte for byte, under its type and its length', async () => {
    const data = crypto.randomBytes(3 * atRest.PART_BYTES + 5);
    const made = path.join(runDir, 'large.json');
    await atRest.encryptToFileAsync(data, made);
    const { id } = artifact('large.json', 'json_results', () => {});
    const res = await read(id);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/application\/json/);
    expect(res.headers['content-length']).toBe(String(data.length));
    expect(res.body.equals(data)).toBe(true);
  });

  test('an HTML report keeps its icon inside it, as before', async () => {
    const { id } = artifact('report.html', 'html_report', encrypted(Buffer.from('<html><img src="/oscar-icon.svg"><p>ok</p></html>')));
    const res = await read(id);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/html/);
    expect(res.headers['content-security-policy']).toMatch(/sandbox/);
    const html = res.body.toString('utf8');
    expect(html).toContain('<p>ok</p>');
    expect(html).toContain('src="data:image/svg+xml;base64,');
  });

  test('a file that holds more than a run\'s file is not read: answered as a file that cannot be read, the reason in the log', async () => {
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => {});
    const { id } = artifact('too-large.json', 'json_results', ofSize(CEILING + 1));
    const res = await request(app).get(`/v1/runs/${runId}/artifacts/${id}`).set('Authorization', auth);
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ status: 500, title: 'Decryption failed', detail: 'The stored file could not be read.' });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toEqual({ err: expect.stringContaining(`more than the ${CEILING}`), run: runId });
    expect(warn.mock.calls[0][1]).toBe('a stored report could not be read');
  });
});
