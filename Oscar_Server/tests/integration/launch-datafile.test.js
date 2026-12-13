// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * launch-datafile.test.js — a launch reads its data file once per version of
 * the file (#221 review, P2).
 *
 * Until 1.11.627 a launch read, decrypted and parsed the company's data file
 * each time it was asked, on the server's thread: POST /v1/runs, its preview
 * at each click of a filter, and a test request of the API once per provider
 * named. The runner then read the same file again at the first run's start.
 * They now share the runner's copy (utils/runDatafile.js): read once per
 * version of the file, frozen. Held here:
 *
 *   - launchDatafile() gives the stored file, frozen, the same object while
 *     the file is the same, and the one the runner's checks then read;
 *   - a save is read at the next launch;
 *   - the refusals of an unreadable or missing file are those of before;
 *   - the Run page's launch and preview, and the API's test request, read
 *     each file once and never synchronously, and answer the same whether the
 *     copy was read now or kept;
 *   - nothing a launch does writes into the data file.
 *
 * D (the distributor) owns providers P1 and P2. TM launches for D on the Run
 * page; the account CI launches for P1 and P2 through the API.
 */

process.env.JWT_SECRET = 'test-jwt-secret-for-launch-datafile';
process.env.APP_URL = 'https://oscar.test';
// The collection's version is read at load: the repository's.
process.env.COLLECTION_PATH = require('node:path').resolve(__dirname, '../../../Bruno_Collection');

jest.mock('../../src/worker/queue', () => ({
  enqueue: jest.fn(), on: jest.fn(), purge: jest.fn(), getStatus: jest.fn(() => ({})), queueStatus: jest.fn(() => ({})),
}));

const crypto = require('node:crypto');
const fs = require('node:fs');
const express = require('express');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const { run, get, all, encrypt } = require('../../src/db/db');
const queue = require('../../src/worker/queue');
const metrics = require('../../src/utils/metrics');
const runDatafile = require('../../src/utils/runDatafile');
const { writeDatafile } = require('../../src/utils/datafileWrite');
const { decryptFromFile } = require('../../src/utils/at-rest');
const { setCredentials } = require('../../src/utils/testerCredentials');
const { asValidDatafile } = require('../helpers/valid-datafile');
const Tokens = require('../../src/utils/apiAccessTokens');
const { launchDatafile, launchReadiness } = require('../../src/api/helpers/runLaunch');

const app = express();
app.use(express.json());
app.use('/v1/company/api-accounts', require('../../src/api/routes/company-api-accounts'));
app.use('/v1/api', require('../../src/api/routes/api'));
app.use('/v1/runs', require('../../src/api/routes/runs'));
app.use((err, req, res, _next) => res.status(500).json({ status: 500, detail: err.message }));

const D = crypto.randomUUID();
const P1 = crypto.randomUUID();
const P2 = crypto.randomUUID();
const tag = D.slice(0, 8);
const SLUG = { [D]: `ld-${tag}`, [P1]: `ld-${tag}--p1`, [P2]: `ld-${tag}--p2` };
const TM = { id: crypto.randomUUID(), email: `tm-${tag}@launchfile.test`, role: 'test_manager', companyId: D };
const session = `Bearer ${jwt.sign({ sub: TM.id, email: TM.email, companyId: TM.companyId, role: TM.role },
  process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' })}`;
let account;
let token;

const DATAFILE = (extra = []) => asValidDatafile({
  scenariosToRun: ['OTST_SALE_A', 'OTST_REFUND_B'],
  scenarios: [
    { code: 'OTST_SALE_A' },
    { code: 'OTST_REFUND_B', scenarioType: 'REFUND', scenarioAction: 'PATCH' },
    { code: 'NHF_SALE_NO_PASSENGER', emptyPassengersExpectRejection: 'on' },
    { code: 'OTST_TESTER_OWN', created_by: `tester-${tag}@launchfile.test`, shared: false },
    ...extra,
  ],
});

const pathOf = (companyId) => get('SELECT datafile_path FROM companies WHERE id = ?', [companyId]).datafile_path;
const save = (companyId, datafile) => writeDatafile({ id: companyId, slug: SLUG[companyId] }, datafile);
const stored = (companyId) => JSON.parse(decryptFromFile(pathOf(companyId)).toString('utf8'));

function withCredentials(userId, companyId) {
  const company = get('SELECT api_base FROM companies WHERE id = ?', [companyId]);
  setCredentials(userId, companyId, { auth_mode: 'bearer', access_token_enc: encrypt('provider-token'), credentials_endpoint: new URL(company.api_base).origin });
}

/** How often `work` read the files at `paths`: off the thread, and on it. */
async function readsDuring(paths, work) {
  const off = jest.spyOn(fs.promises, 'readFile');
  const on = jest.spyOn(fs, 'readFileSync');
  try {
    await work();
    const count = (spy) => spy.mock.calls.filter(([file]) => paths.includes(file)).length;
    return { off: count(off), on: count(on) };
  } finally {
    off.mockRestore();
    on.mockRestore();
  }
}

/** The launches counted so far: { file, memory }. */
async function launchReads() {
  const text = await metrics.register.getSingleMetricAsString('oscar_run_datafile_reads_total');
  const of = (from) => Number(new RegExp(`\\{use="launch",from="${from}"\\} (\\d+)`).exec(text)?.[1] || 0);
  return { file: of('file'), memory: of('memory') };
}

const launch = (body = {}) => request(app).post('/v1/runs').set('Authorization', session).send(body);
const preview = (body = {}) => request(app).post('/v1/runs/preview').set('Authorization', session).send(body);
const ask = (body) => request(app).post('/v1/api/test-requests').set('Authorization', `Bearer ${token}`).send(body);
const codesOf = (batchId) => all('SELECT scenario_code FROM runs WHERE batch_id = ? ORDER BY scenario_code', [batchId]).map((r) => r.scenario_code);

beforeAll(async () => {
  run(`INSERT INTO companies (id, name, slug, api_base) VALUES (?, 'Launch File Co', ?, 'https://d.example/osdm')`, [D, SLUG[D]]);
  run(`INSERT INTO companies (id, name, slug, parent_id, api_base) VALUES (?, 'Launch File P1', ?, ?, 'https://p1.example/osdm')`, [P1, SLUG[P1], D]);
  run(`INSERT INTO companies (id, name, slug, parent_id, api_base) VALUES (?, 'Launch File P2', ?, ?, 'https://p2.example/osdm')`, [P2, SLUG[P2], D]);
  run(`INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, 'x', 'test_manager')`, [TM.id, D, TM.email]);
  for (const id of [D, P1, P2]) await save(id, DATAFILE());
  withCredentials(TM.id, D);
  account = (await request(app).post('/v1/company/api-accounts').set('Authorization', session).send({ name: 'CI', providers: [P1, P2] })).body;
  withCredentials(account.id, P1);
  withCredentials(account.id, P2);
  token = Tokens.issue(account.id, ['runs:read', 'runs:write']).token;
});

afterAll(() => {
  for (const id of [D, P1, P2]) {
    const file = pathOf(id);
    if (file) fs.rmSync(file, { force: true });
    fs.rmSync(file.replace(/\.json$/, '.previous.json'), { force: true });
  }
  const safe = (sql, p) => { try { run(sql, p); } catch { /* ignore */ } };
  safe('DELETE FROM run_batch WHERE company_id IN (?, ?, ?)', [D, P1, P2]);
  safe('DELETE FROM runs WHERE company_id IN (?, ?, ?)', [D, P1, P2]);
  safe('DELETE FROM companies WHERE parent_id = ?', [D]);
  safe('DELETE FROM users WHERE company_id = ?', [D]);
  safe('DELETE FROM companies WHERE id = ?', [D]);
});

beforeEach(() => {
  runDatafile.forgetAll();
  queue.enqueue.mockClear();
});

describe('launchDatafile()', () => {
  test('gives the file as it is stored, frozen at every depth', async () => {
    const datafile = await launchDatafile(pathOf(D));
    expect(datafile).toEqual(stored(D));
    const parts = [datafile, datafile.scenarios, datafile.scenarios[0], datafile.tripRequirements[0].trip, datafile.passengersList[0].passengers[0]];
    for (const part of parts) expect(Object.isFrozen(part)).toBe(true);
    expect(() => { datafile.scenarios[0].code = 'CHANGED'; }).toThrow(TypeError);
    expect(() => { datafile.scenarios.push({ code: 'ADDED' }); }).toThrow(TypeError);
  });

  test('a version of the file is read once: the same object comes back, and each launch is counted', async () => {
    const before = await launchReads();
    let first;
    const reads = await readsDuring([pathOf(D)], async () => {
      first = await launchDatafile(pathOf(D));
      for (let i = 0; i < 4; i += 1) expect(await launchDatafile(pathOf(D))).toBe(first);
    });
    expect(reads).toEqual({ off: 1, on: 0 });
    const after = await launchReads();
    expect([after.file - before.file, after.memory - before.memory]).toEqual([1, 4]);
  });

  test('launches asked together share one read', async () => {
    let copies;
    const reads = await readsDuring([pathOf(D)], async () => {
      copies = await Promise.all([1, 2, 3, 4, 5].map(() => launchDatafile(pathOf(D))));
    });
    expect(reads).toEqual({ off: 1, on: 0 });
    expect(new Set(copies).size).toBe(1);
  });

  test('a save is read at the next launch', async () => {
    const old = await launchDatafile(pathOf(P2));
    try {
      await save(P2, DATAFILE([{ code: 'OTST_ADDED_BY_A_SAVE' }]));
      let fresh;
      const reads = await readsDuring([pathOf(P2)], async () => { fresh = await launchDatafile(pathOf(P2)); });
      expect(reads.off).toBe(1);
      expect(fresh).not.toBe(old);
      expect(fresh.scenarios.map((s) => s.code)).toContain('OTST_ADDED_BY_A_SAVE');
      expect(old.scenarios.map((s) => s.code)).not.toContain('OTST_ADDED_BY_A_SAVE');
    } finally {
      await save(P2, DATAFILE());
    }
  });

  test('it is the copy the runner\'s checks read: the first run of a batch reads nothing', async () => {
    const launched = await launchDatafile(pathOf(D));
    let forRunner;
    const reads = await readsDuring([pathOf(D)], async () => { forRunner = await runDatafile.forChecks(pathOf(D)); });
    expect(reads).toEqual({ off: 0, on: 0 });
    expect(forRunner.from).toBe('memory');
    expect(forRunner.value).toBe(launched);
  });

  test('a metric that throws does not stop a launch', async () => {
    const inc = jest.spyOn(metrics.runDatafileReads, 'inc').mockImplementation(() => { throw new Error('metric down'); });
    try {
      expect(await launchDatafile(pathOf(D))).toEqual(stored(D));
      expect((await launchReadiness(TM.id, D)).refusal).toBeUndefined();
      expect(inc).toHaveBeenCalledTimes(2);
    } finally {
      inc.mockRestore();
    }
  });

  test('each company has its own', async () => {
    const [d, p1] = [await launchDatafile(pathOf(D)), await launchDatafile(pathOf(P1))];
    expect(d).not.toBe(p1);
    expect(await launchDatafile(pathOf(D))).toBe(d);
  });
});

describe('launchReadiness()', () => {
  test('ready: the company, the credentials, the frozen data file and the limit', async () => {
    const ready = await launchReadiness(TM.id, D);
    expect(ready.refusal).toBeUndefined();
    expect(ready.company.id).toBe(D);
    expect(ready.credentials.auth_mode).toBe('bearer');
    expect(ready.concurrentLimit).toBe(1);
    expect(ready.datafile).toEqual(stored(D));
    expect(Object.isFrozen(ready.datafile.scenarios)).toBe(true);
    expect(ready.datafile).toBe(await launchDatafile(pathOf(D)));
  });

  // What the launch answered when it read the file itself, for the same file.
  function refusalBefore(file) {
    try {
      JSON.parse(decryptFromFile(file).toString('utf8'));
      return null;
    } catch (err) {
      return [400, { status: 400, title: 'Bad Request', detail: 'Could not parse data file: ' + err.message }];
    }
  }

  test.each([
    ['text that is no JSON', Buffer.from('{ "scenarios": [ oops')],
    ['an empty file', Buffer.alloc(0)],
    ['an encrypted file cut short', null],
  ])('%s: the refusal of before, word for word, and nothing kept of it', async (_name, content) => {
    const file = pathOf(P1);
    const good = fs.readFileSync(file);
    try {
      fs.writeFileSync(file, content ?? good.subarray(0, good.length - 9));
      const expected = refusalBefore(file);
      expect(expected[1].detail).toMatch(/^Could not parse data file: .+/);
      expect((await launchReadiness(account.id, P1)).refusal).toEqual(expected);
      // Asked again: refused again, the same.
      expect((await launchReadiness(account.id, P1)).refusal).toEqual(expected);
    } finally {
      fs.writeFileSync(file, good);
    }
    // The file repaired, the launch is ready: the refused read was not kept.
    const ready = await launchReadiness(account.id, P1);
    expect(ready.refusal).toBeUndefined();
    expect(ready.datafile).toEqual(stored(P1));
  });

  test('a file that is gone: the data file is missing, as before', async () => {
    const file = pathOf(P1);
    const good = fs.readFileSync(file);
    await launchDatafile(file);
    fs.rmSync(file);
    try {
      const { refusal } = await launchReadiness(account.id, P1);
      expect(refusal[0]).toBe(400);
      expect(refusal[1]).toMatchObject({ detail: 'Cannot start run — missing: data file.', missing: ['data file'] });
    } finally {
      fs.writeFileSync(file, good);
    }
  });

  test('an unknown company, and one without credentials: refused before the file is read', async () => {
    const reads = await readsDuring([pathOf(D), pathOf(P1)], async () => {
      expect((await launchReadiness(TM.id, crypto.randomUUID())).refusal[0]).toBe(404);
      const { refusal } = await launchReadiness(TM.id, P1);
      expect(refusal[0]).toBe(400);
      expect(refusal[1].detail).toContain('Bearer token');
    });
    expect(reads).toEqual({ off: 0, on: 0 });
  });
});

describe('the Run page', () => {
  test('two launches and three previews read the file once, and never on the thread', async () => {
    const answers = {};
    const reads = await readsDuring([pathOf(D)], async () => {
      answers.first = await launch();
      answers.previews = [await preview({ selection: {} }), await preview({ selection: { categories: ['refusal'] } }), await preview({ selection: {} })];
      answers.second = await launch({ selection: {} });
    });
    expect(reads).toEqual({ off: 1, on: 0 });
    expect(answers.first.status).toBe(202);
    expect(codesOf(answers.first.body.batch_id)).toEqual(['OTST_REFUND_B', 'OTST_SALE_A']);
    expect(answers.second.status).toBe(202);
    expect(codesOf(answers.second.body.batch_id)).toEqual(['NHF_SALE_NO_PASSENGER', 'OTST_REFUND_B', 'OTST_SALE_A', 'OTST_TESTER_OWN']);
    for (const res of answers.previews) expect(res.status).toBe(200);
    expect(answers.previews[0].body).toMatchObject({ total: 4, selected: 4, seen: 4, runList: 2 });
    expect(answers.previews[1].body).toMatchObject({ total: 4, selected: 1 });
    expect(answers.previews[2].body).toEqual(answers.previews[0].body);
  });

  test('a preview answers the same whether the copy was read now or kept', async () => {
    const selected = [];
    for (const selection of [{}, { categories: ['happy'] }, { categories: ['refusal'] }, { base: 'list' }, { forms: ['SEARCH'] }, { lastRun: 'failed' }]) {
      runDatafile.forgetAll();
      const now = await preview({ selection });
      const kept = await preview({ selection });
      expect(now.status).toBe(200);
      expect(kept.body).toEqual(now.body);
      selected.push(now.body.selected);
    }
    // The selections do not all keep the same scenarios: the answers compared are not one answer six times.
    expect(selected.slice(0, 4)).toEqual([4, 3, 1, 2]);
  });

  test('the preview, the launch and a test request work on the kept copy itself, never on a copy of it', async () => {
    const RF = require('../../src/utils/runFilters');
    const facetsOf = jest.spyOn(RF, 'facetsOf');
    try {
      await preview({ selection: {} });
      await launch({ selection: {} });
      await ask({ providers: [P1], selection: {} });
      const given = facetsOf.mock.calls.map(([, input]) => input.datafile);
      expect(given).toHaveLength(3);
      expect(given[0]).toBe(await launchDatafile(pathOf(D)));
      expect(given[1]).toBe(given[0]);
      expect(given[2]).toBe(await launchDatafile(pathOf(P1)));
    } finally {
      facetsOf.mockRestore();
    }
  });

  test('a launch after a save runs what the save holds', async () => {
    expect((await preview({ selection: {} })).body).toMatchObject({ total: 4, selected: 4 });
    try {
      await save(D, DATAFILE([{ code: 'OTST_ADDED_BY_A_SAVE' }]));
      expect((await preview({ selection: {} })).body).toMatchObject({ total: 5, selected: 5 });
      const res = await launch({ selection: {} });
      expect(codesOf(res.body.batch_id)).toContain('OTST_ADDED_BY_A_SAVE');
    } finally {
      await save(D, DATAFILE());
    }
  });

  test('an unreadable file: the launch and its preview are refused as before', async () => {
    const file = pathOf(D);
    const good = fs.readFileSync(file);
    fs.writeFileSync(file, '{ not json');
    try {
      for (const res of [await launch(), await preview({ selection: {} })]) {
        expect(res.status).toBe(400);
        expect(res.body.detail).toMatch(/^Could not parse data file: /);
      }
      expect(queue.enqueue).not.toHaveBeenCalled();
    } finally {
      fs.writeFileSync(file, good);
    }
  });
});

describe('a test request of the API', () => {
  test('two providers, three requests: each file is read once, never on the thread', async () => {
    const answers = [];
    const reads = await readsDuring([pathOf(P1), pathOf(P2)], async () => {
      answers.push(await ask({ providers: [P1, P2], scenarios: ['OTST_SALE_A', 'OTST_MISSING'] }));
      answers.push(await ask({ providers: [P1, P2], selection: { categories: ['refusal'] } }));
      answers.push(await ask({ providers: [P2, P1], scenarios: ['OTST_REFUND_B'] }));
    });
    expect(reads).toEqual({ off: 2, on: 0 });
    expect(answers.map((a) => a.status)).toEqual([202, 202, 202]);
    expect(answers[0].body.providers.map((p) => [p.id, p.runs.map((r) => r.scenario_code), p.not_found]))
      .toEqual([[P1, ['OTST_SALE_A'], ['OTST_MISSING']], [P2, ['OTST_SALE_A'], ['OTST_MISSING']]]);
    expect(answers[1].body.providers.map((p) => p.runs.map((r) => r.scenario_code))).toEqual([['NHF_SALE_NO_PASSENGER'], ['NHF_SALE_NO_PASSENGER']]);
    expect(answers[2].body.providers.map((p) => p.id)).toEqual([P2, P1]);
  });

  test('a provider\'s save is read by the next request, the other provider\'s file is not read again', async () => {
    await ask({ providers: [P1, P2], scenarios: ['OTST_SALE_A'] });
    try {
      await save(P2, DATAFILE([{ code: 'OTST_ADDED_BY_A_SAVE' }]));
      let res;
      const reads = await readsDuring([pathOf(P1)], async () => {
        res = await ask({ providers: [P1, P2], scenarios: ['OTST_ADDED_BY_A_SAVE'] });
      });
      expect(reads).toEqual({ off: 0, on: 0 });
      expect(res.status).toBe(202);
      expect(res.body.providers.map((p) => [p.id, p.runs.map((r) => r.scenario_code), p.not_found]))
        .toEqual([[P1, [], ['OTST_ADDED_BY_A_SAVE']], [P2, ['OTST_ADDED_BY_A_SAVE'], []]]);
    } finally {
      await save(P2, DATAFILE());
    }
  });

  test('a provider whose file cannot be read: the request is refused, naming it, and nothing is queued', async () => {
    const file = pathOf(P2);
    const good = fs.readFileSync(file);
    fs.writeFileSync(file, '{ not json');
    try {
      const res = await ask({ providers: [P1, P2], scenarios: ['OTST_SALE_A'] });
      // A provider that is not ready is 409 through the API, in the words of the launch.
      expect(res.status).toBe(409);
      expect(JSON.stringify(res.body)).toContain('Could not parse data file: ');
      expect(JSON.stringify(res.body)).toContain(P2);
      expect(JSON.stringify(res.body)).not.toContain(P1);
      expect(queue.enqueue).not.toHaveBeenCalled();
    } finally {
      fs.writeFileSync(file, good);
    }
  });
});

describe('nothing a launch does writes into the data file', () => {
  test('after launches, previews and test requests, each kept copy is the stored file', async () => {
    await launch();
    await launch({ selection: { categories: ['happy', 'refusal'], base: 'list' } });
    await preview({ selection: {} });
    await preview({ selection: { lastRun: 'toRunAgain' } });
    await ask({ providers: [P1, P2], selection: {} });
    await ask({ providers: [P1, P2], scenarios: ['OTST_SALE_A'] });
    for (const id of [D, P1, P2]) {
      const kept = await runDatafile.forChecks(pathOf(id));
      expect(kept.from).toBe('memory');
      expect(JSON.stringify(kept.value)).toBe(JSON.stringify(stored(id)));
    }
  });
});
