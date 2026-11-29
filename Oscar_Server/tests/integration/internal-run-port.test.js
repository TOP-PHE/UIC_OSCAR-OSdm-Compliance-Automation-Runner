// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * The internal port (#1130): a run's calls only, each with the run's secret.
 * Its data file, the schema, the token refresh and the new result upload;
 * no session, no page, no other route.
 */

const fs = require('node:fs');
const path = require('node:path');
const request = require('supertest');
const { randomUUID: uuidv4 } = require('node:crypto');

jest.mock('../../src/worker/access-token');
const { resolveAccessToken } = require('../../src/worker/access-token');
process.env.PORT = '0';
process.env.INTERNAL_PORT = '0';
const app = require('../../src/server');
const { internalApp } = app;
const { run } = require('../../src/db/db');
const runSecrets = require('../../src/utils/runSecrets');
const { encryptToFile } = require('../../src/utils/at-rest');
const runResults = require('../../src/utils/runResults');

const DATAFILES_DIR = path.resolve(__dirname, '../../data/datafiles');
const ARTIFACTS_DIR = path.resolve(__dirname, '../../data/artifacts');
const cleanup = [];
afterAll(() => {
  for (const p of cleanup) fs.rmSync(p, { recursive: true, force: true });
  delete process.env.INTERNAL_PORT;
});

// A company with a data file, a tester and a run in flight with its secret.
function seedRun() {
  const C = uuidv4(), U = uuidv4(), runId = uuidv4();
  const slug = `internal-${C.slice(0, 8)}`;
  run(`INSERT INTO companies (id, name, slug, api_base) VALUES (?, ?, ?, 'https://c.example/osdm')`, [C, `Internal ${C.slice(0, 8)}`, slug]);
  run(`INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, 'x', 'company_user')`, [U, C, `u-${U.slice(0, 8)}@x.example`]);
  run(`INSERT INTO tester_credentials (user_id, company_id, auth_mode, access_token_enc) VALUES (?, ?, 'bearer', 'enc')`, [U, C]);
  run(`INSERT INTO runs (id, company_id, user_id, status) VALUES (?, ?, ?, 'RUNNING')`, [runId, C, U]);
  const file = path.join(DATAFILES_DIR, `${slug}-datafile.json`);
  fs.mkdirSync(DATAFILES_DIR, { recursive: true });
  encryptToFile(Buffer.from(JSON.stringify({ scenariosToRun: 'ALL', scenarios: [{ code: 'A' }] })), file);
  cleanup.push(file, path.join(ARTIFACTS_DIR, runId));
  return { C, U, runId, slug, secret: runSecrets.issue(runId, C) };
}

describe('the internal port', () => {
  test('serves a run its data file with its secret, and nothing without one (no session there)', async () => {
    const { runId, slug, secret } = seedRun();
    const url = `/data/${slug}-datafile.json`;
    const ok = await request(internalApp).get(url).set('X-OSCAR-Run-Id', runId).set('X-OSCAR-Run-Secret', secret);
    expect(ok.status).toBe(200);
    expect(JSON.parse(ok.text).scenarios[0].code).toBe('A');
    expect((await request(internalApp).get(url)).status).toBe(404);
    expect((await request(app).get(url)).status).toBe(404);                 // the public port asks for a session, and says no more
    const proxied = await request(internalApp).get(url).set('X-OSCAR-Run-Id', runId).set('X-OSCAR-Run-Secret', secret)
      .set('X-Forwarded-For', '203.0.113.9');
    expect(proxied.status).toBe(404);
  });

  test('refreshes a run\'s token with its secret only', async () => {
    const { runId, secret } = seedRun();
    resolveAccessToken.mockResolvedValue('fresh-token');
    const ok = await request(internalApp).post(`/v1/runs/${runId}/refresh-access-token`).set('X-OSCAR-Run-Secret', secret);
    expect(ok.status).toBe(200);
    expect(ok.body.access_token).toBe('fresh-token');
    expect((await request(internalApp).post(`/v1/runs/${runId}/refresh-access-token`)).status).toBe(403);
  });

  test('serves the schema, and nothing else: no page, no API route', async () => {
    // The route answers (the tests' collection may hold no schema file): not the port's own 404.
    const schema = await request(internalApp).get('/json_validator/datafile.schema.json');
    expect(schema.status === 200 || schema.text === 'schema file not found').toBe(true);
    expect((await request(internalApp).get('/nothing')).body.detail).toBe('Not a run call.');
    for (const url of ['/', '/index.html', '/health', '/v1/auth/login', '/v1/runs', '/metrics']) {
      expect([url, (await request(internalApp).get(url)).status]).toEqual([url, 404]);
    }
  });
});

describe('a run sends its result files', () => {
  const NAME = '.bru_results_1a2b3c4d.json';

  test('kept with the run\'s secret, as sent, once', async () => {
    const { runId, secret } = seedRun();
    const url = `/v1/runs/${runId}/results/${NAME}`;
    const body = Buffer.from('{"results":[1]}');
    const sent = await request(internalApp).put(url).set('X-OSCAR-Run-Secret', secret)
      .set('Content-Type', 'application/octet-stream').send(body);
    expect(sent.status).toBe(201);
    expect(await runResults.listRunResults(runId)).toEqual([NAME]);
    expect((await runResults.readRunResult(runId, NAME)).equals(body)).toBe(true);
    const again = await request(internalApp).put(url).set('X-OSCAR-Run-Secret', secret)
      .set('Content-Type', 'application/octet-stream').send(Buffer.from('{}'));
    expect(again.status).toBe(409);
  });

  test('refused without the run\'s own secret, with another run\'s, or through the proxy', async () => {
    const a = seedRun();
    const b = seedRun();
    const put = (runId, secret) => request(internalApp).put(`/v1/runs/${runId}/results/${NAME}`)
      .set('Content-Type', 'application/octet-stream').set('X-OSCAR-Run-Secret', secret || '').send(Buffer.from('{}'));
    expect((await put(a.runId)).status).toBe(403);
    expect((await put(a.runId, b.secret)).status).toBe(403);
    expect((await put(a.runId, a.secret).set('X-Forwarded-For', '203.0.113.9')).status).toBe(403);
    runSecrets.revoke(a.runId);                                               // the run has ended
    expect((await put(a.runId, a.secret)).status).toBe(403);
    expect(await runResults.listRunResults(a.runId)).toEqual([]);
  });

  test('a name that is not a result file\'s, or an empty file, is refused', async () => {
    const { runId, secret } = seedRun();
    for (const name of ['oscar.db', '..%2Foscar.db', 'report']) {
      const res = await request(internalApp).put(`/v1/runs/${runId}/results/${name}`).set('X-OSCAR-Run-Secret', secret)
        .set('Content-Type', 'application/octet-stream').send(Buffer.from('x'));
      expect([name, res.status]).toEqual([name, 400]);
    }
    const empty = await request(internalApp).put(`/v1/runs/${runId}/results/${NAME}`).set('X-OSCAR-Run-Secret', secret);
    expect(empty.status).toBe(400);
  });

  // #1462: the run's secret is checked before a byte of the body is read.
  // A real client on a real port: the body is announced, never sent.
  describe('the secret before the body', () => {
    const http = require('node:http');
    let listener;
    beforeAll(async () => {
      listener = internalApp.listen(0, '127.0.0.1');
      await new Promise((resolve) => listener.once('listening', resolve));
    });
    afterAll(async () => {
      listener.closeAllConnections();
      await new Promise((resolve) => listener.close(resolve));
    });
    // A PUT whose headers are sent and whose body is not: the status, or the
    // request itself when `held` (no answer comes while the body is awaited).
    function announce(runId, name, headers, { held = false, body = null } = {}) {
      return new Promise((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port: listener.address().port, method: 'PUT',
          path: `/v1/runs/${runId}/results/${name}`, headers: { 'Content-Type': 'application/octet-stream', ...headers } }, (res) => {
          res.resume();
          res.once('end', () => resolve(res.statusCode));
        });
        req.on('error', (err) => (held ? undefined : reject(err)));
        if (body) req.end(body); else req.flushHeaders();
        if (held) resolve(req);
      });
    }

    test('without it, a body announced over the limit is refused as any other: 403, not 413', async () => {
      const { runId, secret } = seedRun();
      const tooLong = { 'Content-Length': String(runResults.MAX_RESULT_BYTES + 1) };
      expect(await announce(runId, NAME, tooLong)).toBe(403);
      expect(await announce(runId, NAME, { ...tooLong, 'X-OSCAR-Run-Secret': 'f'.repeat(64) })).toBe(403);
      expect(await announce('not-a-run', NAME, tooLong)).toBe(400);
      // (With the secret the parser refuses the size, once the body it reads
      // off has come: not something to wait for here.)
      expect(typeof secret).toBe('string');
      expect(await runResults.listRunResults(runId)).toEqual([]);
    });

    test('at most two result files of a run are being received at a time; the next waits its turn', async () => {
      const { runId, secret } = seedRun();
      const headers = { 'X-OSCAR-Run-Secret': secret };
      const held = [];
      for (let i = 0; i < 2; i++) held.push(await announce(runId, `held${i}_Report.html`, { ...headers, 'Content-Length': '10' }, { held: true }));
      // A third, whole, file: refused once the two are being received.
      let status = 0;
      for (let i = 0; i < 40 && status !== 429; i++) {
        status = await announce(runId, `third${i}_Report.html`, { ...headers, 'Content-Length': '1' }, { body: 'x' });
        if (status !== 429) await new Promise((resolve) => setTimeout(resolve, 25));
      }
      expect(status).toBe(429);
      // Another run is not concerned.
      const other = seedRun();
      expect(await announce(other.runId, 'a_Report.html', { 'X-OSCAR-Run-Secret': other.secret, 'Content-Length': '1' }, { body: 'x' })).toBe(201);
      // The two give up: the run sends again.
      for (const req of held) req.destroy();
      status = 0;
      for (let i = 0; i < 40 && status !== 201; i++) {
        status = await announce(runId, `after${i}_Report.html`, { ...headers, 'Content-Length': '1' }, { body: 'x' });
        if (status !== 201) await new Promise((resolve) => setTimeout(resolve, 25));
      }
      expect(status).toBe(201);
    });
  });

  test('the public port has no result route', async () => {
    const { runId, secret } = seedRun();
    const res = await request(app).put(`/v1/runs/${runId}/results/${NAME}`).set('X-OSCAR-Run-Secret', secret)
      .set('Content-Type', 'application/octet-stream').send(Buffer.from('{}'));
    expect(res.status).not.toBe(201);
    expect(await runResults.listRunResults(runId)).toEqual([]);
  });
});

// #1312: the server notes when a run in progress first calls it and when its
// result files arrive, for the run's time step by step (worker/runTimeline.js).
// Only a call carrying the run's own secret is a moment of the run.
describe('the moments of a run\'s calls', () => {
  const runTimeline = require('../../src/worker/runTimeline');
  const NAME = '.bru_results_1a2b3c4d.json';
  // A run in progress, launched: the steps its calls end are then given.
  function runInProgress() {
    const seeded = seedRun();
    runTimeline.begin(seeded.runId);
    runTimeline.mark(seeded.runId, 'launched');
    return seeded;
  }
  const stepsOf = (runId) => runTimeline.stepsOf(runId).steps.map((s) => s.step);
  const made = [];
  afterEach(() => { while (made.length) runTimeline.drop(made.pop()); });

  test('the data file read with the run\'s secret is Bruno\'s first call; a refused read is not', async () => {
    const { runId, slug, secret } = runInProgress();
    made.push(runId);
    const url = `/data/${slug}-datafile.json`;
    expect((await request(internalApp).get(url).set('X-OSCAR-Run-Id', runId)).status).toBe(404);
    expect((await request(internalApp).get(url).set('X-OSCAR-Run-Id', runId).set('X-OSCAR-Run-Secret', 'f'.repeat(64))).status).toBe(404);
    expect(stepsOf(runId)).toEqual(['prepare']);
    expect((await request(internalApp).get(url).set('X-OSCAR-Run-Id', runId).set('X-OSCAR-Run-Secret', secret)).status).toBe(200);
    expect(stepsOf(runId)).toEqual(['prepare', 'bruno_start']);
  });

  test('so is a token asked with the run\'s secret', async () => {
    const { runId, secret } = runInProgress();
    made.push(runId);
    resolveAccessToken.mockResolvedValue('fresh-token');
    expect((await request(internalApp).post(`/v1/runs/${runId}/refresh-access-token`)).status).toBe(403);
    expect(stepsOf(runId)).toEqual(['prepare']);
    expect((await request(internalApp).post(`/v1/runs/${runId}/refresh-access-token`).set('X-OSCAR-Run-Secret', secret)).status).toBe(200);
    expect(stepsOf(runId)).toEqual(['prepare', 'bruno_start']);
  });

  test('the result files: the first one arriving, then the last one kept', async () => {
    const { runId, secret } = runInProgress();
    made.push(runId);
    const put = (name, withSecret) => request(internalApp).put(`/v1/runs/${runId}/results/${name}`)
      .set('X-OSCAR-Run-Secret', withSecret || '').set('Content-Type', 'application/octet-stream').send(Buffer.from('{"results":[1]}'));
    expect((await put(NAME)).status).toBe(403);
    expect(stepsOf(runId)).toEqual(['prepare']);
    // A file refused for its name has arrived, and is not kept: the sending has no end yet.
    expect((await put('oscar.db', secret)).status).toBe(400);
    expect(stepsOf(runId)).toEqual(['prepare']);
    expect((await put(NAME, secret)).status).toBe(201);
    expect(stepsOf(runId)).toEqual(['prepare', 'send']);
  });

  test('a call for a run that is not in progress notes nothing', async () => {
    const { runId, slug, secret } = seedRun();
    const going = runTimeline._going();
    expect((await request(internalApp).get(`/data/${slug}-datafile.json`).set('X-OSCAR-Run-Id', runId).set('X-OSCAR-Run-Secret', secret)).status).toBe(200);
    expect(runTimeline._going()).toBe(going);
    expect(stepsOf(runId)).toEqual([]);
  });
});

// Pod mode (#1130): a run's pod calls the internal port from its own address.
// supertest always calls from this machine, so the checks are run on requests
// made up here, from other addresses.
describe('where a run\'s secret is taken from in pod mode', () => {
  const { verifiedRunCompany, internalRunCaller } = app._runCallers;
  const fakeReq = (address, secret, headers = {}) => ({
    socket: { remoteAddress: address },
    get: (name) => ({ 'X-OSCAR-Run-Secret': secret, ...headers })[name],
  });
  const saved = process.env.RUN_ISOLATION;
  beforeEach(() => { process.env.RUN_ISOLATION = 'pod'; });
  afterAll(() => { if (saved === undefined) delete process.env.RUN_ISOLATION; else process.env.RUN_ISOLATION = saved; });

  test('the first address the secret comes from is the pod\'s; another is refused, as is a proxied call', () => {
    const { C, runId, secret } = seedRun();
    expect(verifiedRunCompany(fakeReq('::ffff:10.1.0.9', secret), runId, internalRunCaller)).toBe(C);
    expect(verifiedRunCompany(fakeReq('10.1.0.9', secret), runId, internalRunCaller)).toBe(C);
    expect(verifiedRunCompany(fakeReq('10.1.0.10', secret), runId, internalRunCaller)).toBeNull();
    expect(verifiedRunCompany(fakeReq('10.1.0.9', secret, { 'X-Forwarded-For': '203.0.113.9' }), runId, internalRunCaller)).toBeNull();
  });

  test('a call without the secret binds nothing', () => {
    const { C, runId, secret } = seedRun();
    expect(verifiedRunCompany(fakeReq('10.9.9.9', 'f'.repeat(64)), runId, internalRunCaller)).toBeNull();
    expect(verifiedRunCompany(fakeReq('10.1.0.9', secret), runId, internalRunCaller)).toBe(C);
  });

  test('outside pod mode, only this machine or the runner container', () => {
    process.env.RUN_ISOLATION = 'local';
    const { runId, secret } = seedRun();
    expect(verifiedRunCompany(fakeReq('10.1.0.9', secret), runId, internalRunCaller)).toBeNull();
    expect(verifiedRunCompany(fakeReq('127.0.0.1', secret), runId, internalRunCaller)).not.toBeNull();
  });
});
