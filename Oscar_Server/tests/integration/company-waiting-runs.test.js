// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';
const { pageSource } = require('../helpers/page-source');

/**
 * company-waiting-runs.test.js — #1489: a ceiling on the runs a company and
 * its providers have queued or running, whoever launched them, next to the
 * ceiling per person or account of #1369 (waiting-runs-ceiling.test.js).
 *
 * Both launch routes go through helpers/runLaunch.js waitingRoomRefusal():
 * POST /v1/runs and POST /v1/api/test-requests.
 */

process.env.JWT_SECRET = 'test-jwt-secret-for-company-waiting-runs';
process.env.APP_URL = 'https://oscar.test';

jest.mock('../../src/worker/queue', () => ({ enqueue: jest.fn(), on: jest.fn(), getStatus: jest.fn(() => ({})) }));

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const { run, get, encrypt, db } = require('../../src/db/db');
const queue = require('../../src/worker/queue');
const { writeDatafile } = require('../../src/utils/datafileWrite');
const { setCredentials } = require('../../src/utils/testerCredentials');
const { asValidDatafile } = require('../helpers/valid-datafile');
const Tokens = require('../../src/utils/apiAccessTokens');
const L = require('../../src/api/helpers/runLaunch');

const app = express();
app.use(express.json());
app.use('/v1/company/api-accounts', require('../../src/api/routes/company-api-accounts'));
app.use('/v1/runs', require('../../src/api/routes/runs'));
app.use('/v1/api', require('../../src/api/routes/api'));

const C = crypto.randomUUID();           // the distributor
const P = crypto.randomUUID();           // one of its providers
const ELSEWHERE = crypto.randomUUID();   // another distributor
const tag = C.slice(0, 8);
const person = (word) => ({ id: crypto.randomUUID(), email: `${word}-${tag}@company-waiting.test`, role: 'test_manager', companyId: C });
const ADA = person('ada');
const BOB = person('bob');
const sessionOf = (u) => `Bearer ${jwt.sign({ sub: u.id, email: u.email, companyId: C, role: u.role }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' })}`;
const CODES = ['OTST_SALE_A', 'OTST_SALE_B', 'OTST_SALE_C'];
let account;
let token;

const setConfig = (key, value) => run(`INSERT INTO server_config (key, value) VALUES (?, ?)
  ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [key, String(value)]);
const setCompanyCeiling = (value) => setConfig('MAX_WAITING_RUNS_PER_COMPANY', value);
const setAccountCeiling = (value) => setConfig('MAX_WAITING_RUNS_PER_ACCOUNT', value);
const nothingStored = () => run("DELETE FROM server_config WHERE key IN ('MAX_WAITING_RUNS_PER_COMPANY', 'MAX_WAITING_RUNS_PER_ACCOUNT')");
const runsOf = (userId) => get('SELECT COUNT(*) AS n FROM runs WHERE user_id = ?', [userId]).n;
const finishEverything = () => run("UPDATE runs SET status = 'COMPLETED' WHERE company_id IN (?, ?, ?)", [C, P, ELSEWHERE]);
const waitingRun = (companyId, userId, status = 'QUEUED') => run('INSERT INTO runs (id, company_id, user_id, status) VALUES (?, ?, ?, ?)',
  [crypto.randomUUID(), companyId, userId, status]);
const fromPage = (who, body = {}) => request(app).post('/v1/runs').set('Authorization', sessionOf(who)).send(body);
const fromApi = (key) => {
  const r = request(app).post('/v1/api/test-requests').set('Authorization', `Bearer ${token}`);
  if (key) r.set('Idempotency-Key', key);
  return r.send({ providers: [C], scenarios: CODES });
};

beforeAll(async () => {
  run(`INSERT INTO companies (id, name, slug, api_base) VALUES (?, 'Company Waiting Co', ?, 'https://c.example/osdm')`, [C, `cw-${tag}`]);
  run(`INSERT INTO companies (id, name, slug, parent_id) VALUES (?, 'Company Waiting Provider', ?, ?)`, [P, `cw-p-${tag}`, C]);
  run(`INSERT INTO companies (id, name, slug) VALUES (?, 'Company Waiting Elsewhere', ?)`, [ELSEWHERE, `cw-e-${tag}`]);
  for (const u of [ADA, BOB]) {
    run(`INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, 'x', 'test_manager')`, [u.id, C, u.email]);
  }
  await writeDatafile({ id: C, slug: `cw-${tag}` }, asValidDatafile({ scenarios: CODES.map(code => ({ code })) }));
  const origin = new URL('https://c.example/osdm').origin;
  for (const u of [ADA, BOB]) setCredentials(u.id, C, { auth_mode: 'bearer', access_token_enc: encrypt('tm-token'), credentials_endpoint: origin });
  account = (await request(app).post('/v1/company/api-accounts').set('Authorization', sessionOf(ADA)).send({ name: 'CI', providers: [] })).body;
  setCredentials(account.id, C, { auth_mode: 'bearer', access_token_enc: encrypt('ci-token'), credentials_endpoint: origin });
  token = Tokens.issue(account.id, ['runs:read', 'runs:write']).token;
});

afterAll(() => {
  nothingStored();
  finishEverything();
  const row = get('SELECT datafile_path FROM companies WHERE id = ?', [C]);
  if (row?.datafile_path) fs.rmSync(row.datafile_path, { force: true });
});

beforeEach(() => {
  queue.enqueue.mockClear();
  finishEverything();
  setAccountCeiling(100);
  setCompanyCeiling(5);
});

describe('the company\'s ceiling', () => {
  test('10,000 when nothing is stored, or when what is stored is no number', () => {
    nothingStored();
    expect(L.companyWaitingRunsCeiling()).toBe(10000);
    expect(L.COMPANY_WAITING_RUNS_DEFAULT).toBe(10000);
    for (const stored of ['', 'many', '0', '-3']) {
      setCompanyCeiling(stored);
      expect(L.companyWaitingRunsCeiling()).toBe(10000);
    }
    setCompanyCeiling(250);
    expect(L.companyWaitingRunsCeiling()).toBe(250);
  });

  test('it is a Server Config setting, with the default the code reads', () => {
    const admin = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'api', 'routes', 'admin.js'), 'utf8');
    expect(admin).toMatch(/MAX_WAITING_RUNS_PER_COMPANY: \{[^}]*type: 'number', default: 10000, min: 100, max: 1000000 \}/);
    const page = pageSource(path.join(__dirname, '..', '..', 'public', 'admin.html'), 'utf8');
    expect(page).toContain("MAX_WAITING_RUNS_PER_COMPANY: 'Max Waiting Runs per Company'");
  });

  test('the count is the family\'s: the distributor and its providers, from either', () => {
    waitingRun(C, ADA.id);
    waitingRun(P, BOB.id);
    waitingRun(P, BOB.id, 'RUNNING');
    waitingRun(P, BOB.id, 'COMPLETED');
    waitingRun(ELSEWHERE, ADA.id);
    expect(L.waitingRunsOfCompany(C)).toBe(3);
    expect(L.waitingRunsOfCompany(P)).toBe(3);
    expect(L.waitingRunsOfCompany(ELSEWHERE)).toBe(1);
    expect(L.waitingRunsOfCompany(crypto.randomUUID())).toBe(0);
  });

  test('the count reads the index of the runs waiting, never the whole table', () => {
    const plan = db.prepare(`EXPLAIN QUERY PLAN SELECT COUNT(*) AS n FROM runs INDEXED BY idx_runs_active
                      WHERE status IN ('QUEUED', 'RUNNING')
                        AND company_id IN (SELECT id FROM companies WHERE id = ? OR parent_id = ?)`).all(C, C);
    const read = plan.map(p => p.detail).join(' | ');
    expect(read).toContain('idx_runs_active');
    expect(read).not.toMatch(/SCAN runs\b(?! USING)/);
  });
});

describe('POST /v1/runs: the people of one company', () => {
  test('each under their own ceiling, together over the company\'s: 429, and nothing is queued', async () => {
    expect((await fromPage(ADA)).status).toBe(202);
    queue.enqueue.mockClear();
    const before = runsOf(BOB.id);
    const res = await fromPage(BOB);
    expect(res.status).toBe(429);
    expect(res.body).toMatchObject({ waiting: 3, wanted: 3, limit: 5, of: 'company' });
    expect(res.body.detail).toContain('for this company and its providers');
    expect(res.body.detail).toMatch(/nothing was queued/);
    expect(runsOf(BOB.id)).toBe(before);
    expect(queue.enqueue).not.toHaveBeenCalled();
  });

  test('exactly at the company\'s ceiling passes', async () => {
    setCompanyCeiling(6);
    expect((await fromPage(ADA)).status).toBe(202);
    expect((await fromPage(BOB)).status).toBe(202);
    expect(L.waitingRunsOfCompany(C)).toBe(6);
    expect((await fromPage(ADA)).status).toBe(429);
  });

  test('a provider\'s waiting runs count for the launch on the distributor', async () => {
    for (let i = 0; i < 4; i++) waitingRun(P, BOB.id);
    const res = await fromPage(ADA);
    expect(res.status).toBe(429);
    expect(res.body).toMatchObject({ waiting: 4, wanted: 3, limit: 5, of: 'company' });
  });

  test('another company\'s runs do not count, and finished runs do not either', async () => {
    for (let i = 0; i < 50; i++) waitingRun(ELSEWHERE, BOB.id);
    for (let i = 0; i < 50; i++) waitingRun(P, BOB.id, 'COMPLETED');
    expect((await fromPage(ADA)).status).toBe(202);
  });

  test('the person\'s own ceiling answers first', async () => {
    setAccountCeiling(2);
    const res = await fromPage(ADA);
    expect(res.status).toBe(429);
    expect(res.body).toMatchObject({ waiting: 0, wanted: 3, limit: 2, of: 'account' });
    expect(res.body.detail).toContain('for this account');
  });
});

describe('POST /v1/api/test-requests: a Company API account', () => {
  test('over the company\'s ceiling: 429, no run, no test request recorded, the Idempotency-Key not used up', async () => {
    expect((await fromPage(ADA)).status).toBe(202);
    const requests = () => get('SELECT COUNT(*) AS n FROM test_request WHERE user_id = ?', [account.id]).n;
    const before = requests();
    const runsBefore = runsOf(account.id);
    queue.enqueue.mockClear();
    const key = `key-${crypto.randomUUID()}`;

    const res = await fromApi(key);
    expect(res.status).toBe(429);
    expect(res.body).toMatchObject({ status: 429, waiting: 3, wanted: 3, limit: 5, of: 'company' });
    expect(runsOf(account.id)).toBe(runsBefore);
    expect(requests()).toBe(before);
    expect(queue.enqueue).not.toHaveBeenCalled();

    finishEverything();
    expect((await fromApi(key)).status).toBe(202);
    expect(requests()).toBe(before + 1);
  });
});
