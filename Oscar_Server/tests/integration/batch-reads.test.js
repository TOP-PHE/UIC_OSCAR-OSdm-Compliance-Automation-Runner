// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * batch-reads.test.js — every read of the runs of ONE batch goes through
 * runs(company_id, batch_id), whatever the database's statistics (#221 review).
 *
 * Four routes read a batch: GET /v1/api/batches/:id and GET /v1/api/runs with
 * batch_id (a key, or a Company API account), GET /v1/runs/batch/:id and its
 * reports.zip (a member). Until 1.11.624 their statements left the choice of
 * the index to the planner, which without statistics took the one that gives
 * the order, or the one on the user, and read every run of the company or of
 * the account to find the batch's. Held here:
 *
 *   - the statement each route runs reads through runs(company_id, batch_id);
 *   - the runs answered, and their order, are those of the statements before;
 *   - who reads what has not moved: a key its company's runs, an account the
 *     runs it launched where it may act, a member the company of the request.
 *
 * D (the distributor) owns providers P and Q; X is an unrelated company. The
 * account CI is D's, listed for P and not for Q.
 */

process.env.JWT_SECRET = 'test-jwt-secret-for-batch-reads';
process.env.APP_URL = 'https://oscar.test';

const crypto = require('node:crypto');
const express = require('express');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const store = require('../../src/db/db');
const K = require('../../src/utils/apiKeys');
const Tokens = require('../../src/utils/apiAccessTokens');

const { run, all } = store;

const app = express();
app.use(express.json());
app.use('/v1/company/api-accounts', require('../../src/api/routes/company-api-accounts'));
app.use('/v1/api', require('../../src/api/routes/api'));
app.use('/v1/runs', require('../../src/api/routes/runs'));
app.use((err, req, res, _next) => res.status(500).json({ status: 500, detail: err.message }));

const D = crypto.randomUUID();
const P = crypto.randomUUID();
const Q = crypto.randomUUID();
const X = crypto.randomUUID();
const tag = D.slice(0, 8);
const TM = { id: crypto.randomUUID(), email: `tm-${tag}@batchreads.test`, role: 'test_manager', companyId: D };
const TMX = { id: crypto.randomUUID(), email: `tmx-${tag}@batchreads.test`, role: 'test_manager', companyId: X };
const session = (u) => `Bearer ${jwt.sign({ sub: u.id, email: u.email, companyId: u.companyId, role: u.role },
  process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' })}`;

const BATCH = `drawn-${tag}`;        // the batch every test reads
const OTHER_BATCH = `other-${tag}`;  // runs around it
const CORNER = `corner-${tag}`;      // a run of the account outside its company's family
const HIDDEN = ['DELETED', 'DELETION_REQUESTED', 'DELETED_BY_ADMIN'];

function keyFor(company, creator) {
  const made = K.newKey();
  run(`INSERT INTO api_key (id, company_id, created_by, name, prefix, secret_hash, scopes, expires_at)
       VALUES (?, ?, ?, 'batch reads', ?, ?, 'runs:read', ?)`,
  [crypto.randomUUID(), company, creator.id, made.prefix, made.secretHash, K.expiryAfter(1)]);
  return made.key;
}

// The same draw at every run of the tests: a failure can be read again.
function drawer(seed) {
  let state = seed;
  return (n) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state % n;
  };
}

/** Every run written here, as written: the tests' own account of the table. */
const written = [];
function runIn(company, user, fields = {}) {
  const row = {
    id: fields.id || crypto.randomUUID(), company, user,
    status: fields.status || 'COMPLETED', batch: fields.batch ?? BATCH,
    queuedAt: fields.queuedAt || '2026-12-01 10:00:00',
  };
  run(`INSERT INTO runs (id, company_id, user_id, status, batch_id, scenario_code, queued_at) VALUES (?, ?, ?, ?, ?, 'OTST_X', ?)`,
    [row.id, row.company, row.user, row.status, row.batch, row.queuedAt]);
  written.push(row);
  return row.id;
}

let account;
let keyD;
let keyP;
let token;

beforeAll(async () => {
  run(`INSERT INTO companies (id, name, slug) VALUES (?, 'Batch Co', ?)`, [D, `br-${tag}`]);
  run(`INSERT INTO companies (id, name, slug, parent_id) VALUES (?, 'Batch P', ?, ?)`, [P, `br-${tag}--p`, D]);
  run(`INSERT INTO companies (id, name, slug, parent_id) VALUES (?, 'Batch Q', ?, ?)`, [Q, `br-${tag}--q`, D]);
  run(`INSERT INTO companies (id, name, slug) VALUES (?, 'Batch Other', ?)`, [X, `br-x-${tag}`]);
  for (const u of [TM, TMX]) {
    run(`INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, 'x', 'test_manager')`, [u.id, u.companyId, u.email]);
  }
  const made = await request(app).post('/v1/company/api-accounts').set('Authorization', session(TM)).send({ name: 'CI', providers: [P] });
  expect(made.status).toBe(201);
  account = made.body;
  token = Tokens.issue(account.id, ['runs:read', 'runs:write']).token;
  keyD = keyFor(D, TM);
  keyP = keyFor(P, TM);

  // The draw: 48 runs over the four companies, two launchers each, three
  // batches, every status the routes tell apart, and four queue times only,
  // so that most runs share theirs with others.
  const pick = drawer(20261213);
  const statuses = ['COMPLETED', 'FAILED', 'RUNNING', 'QUEUED', 'CANCELLED', ...HIDDEN];
  for (let i = 0; i < 48; i += 1) {
    const company = [D, D, P, P, Q, X][pick(6)];
    const mine = pick(2) === 0;
    let user = TM.id;
    if (company === X) user = TMX.id;
    else if (mine) user = account.id;
    runIn(company, user, {
      status: statuses[pick(statuses.length)],
      batch: [BATCH, BATCH, BATCH, OTHER_BATCH, null][pick(5)],
      queuedAt: `2026-12-01 10:00:0${pick(4)}`,
    });
  }
  // What the draw must hold whatever its seed: for each reader a run to
  // answer, and beside it the runs that reader must not be given.
  runIn(D, TM.id);
  runIn(D, account.id);
  runIn(P, TM.id);
  runIn(P, account.id);
  runIn(Q, account.id);               // a provider the account is not listed for
  runIn(X, TMX.id);                   // the same batch id in another company
  runIn(D, account.id, { status: 'DELETED' });
  runIn(D, account.id, { batch: CORNER });
  runIn(X, account.id, { batch: CORNER });   // no route writes this one: a row moved by hand
});

afterAll(() => {
  for (const { id } of written) run('DELETE FROM runs WHERE id = ?', [id]);
  run('DELETE FROM api_key WHERE company_id IN (?, ?)', [D, P]);
  run('DELETE FROM auth_events WHERE email = ?', [TM.email]);
  run('DELETE FROM companies WHERE parent_id = ?', [D]);
  run('DELETE FROM users WHERE company_id IN (?, ?)', [D, X]);
  run('DELETE FROM companies WHERE id IN (?, ?)', [D, X]);
});

// ── What each reader is given, from the runs as written ──────────────────────

const byQueueThenId = (a, b) => a.queuedAt.localeCompare(b.queuedAt) || a.id.localeCompare(b.id);
const newestThenId = (a, b) => b.queuedAt.localeCompare(a.queuedAt) || a.id.localeCompare(b.id);
const shown = (r) => !HIDDEN.includes(r.status);
const ofKey = (company) => (r) => r.company === company && shown(r);
const ofAccount = (r) => r.user === account.id && (r.company === D || r.company === P) && shown(r);
const ofMember = (company) => (r) => r.company === company && r.status !== 'DELETED';
const idsWhere = (keep, batch = BATCH, order = byQueueThenId) =>
  written.filter((r) => r.batch === batch && keep(r)).sort(order).map((r) => r.id);

const api = (path, bearer) => request(app).get(`/v1/api${path}`).set('Authorization', `Bearer ${bearer}`);
const member = (path, headers = {}) => request(app).get(`/v1/runs${path}`).set('Authorization', session(TM)).set(headers);
const idsOf = (res) => res.body.runs.map((r) => r.id);

// ── The statements a route runs, and how SQLite reads them ───────────────────

// These tests read the statements a route runs through the connection's
// prepare(): every call prepares while they run, as before they were kept (#1241).
beforeAll(() => { store.keepStatements(false); });
afterAll(() => { store.keepStatements(true); });

/** The statements `ask()` ran that read the runs of a batch. A real read each: a plan alone does not look at the schema. */
async function batchStatements(ask) {
  const spy = jest.spyOn(store.db, 'prepare');
  try {
    await ask();
    return spy.mock.calls.map(([sql]) => sql).filter((sql) => /\bFROM runs\b/.test(sql) && /\bbatch_id = \?/.test(sql));
  } finally {
    spy.mockRestore();
  }
}
const planOf = (sql) => store.db.prepare(`EXPLAIN QUERY PLAN ${sql}`)
  .all(...Array.from(sql.matchAll(/\?/g), () => null)).map((step) => step.detail);

function expectThroughTheBatchIndex(sql) {
  const plan = planOf(sql);
  const reads = plan.filter((step) => /\b(SEARCH|SCAN) (runs|r)\b/.test(step));
  expect(reads).toHaveLength(1);
  expect(reads[0]).toMatch(/USING (COVERING )?INDEX idx_runs_company_batch \(company_id=\? AND batch_id=\?\)/);
}

describe('GET /v1/api/batches/:batchId', () => {
  test('a key is given the runs of its company in the batch, oldest first, the id deciding between two queued together', async () => {
    const res = await api(`/batches/${BATCH}`, keyD);
    expect(res.status).toBe(200);
    expect(idsOf(res)).toEqual(idsWhere(ofKey(D)));
    expect(res.body.total).toBe(idsWhere(ofKey(D)).length);
    // The draw is worth something: several runs, and two of them queued in the same second.
    const times = written.filter((r) => r.batch === BATCH && ofKey(D)(r)).map((r) => r.queuedAt);
    expect(times.length).toBeGreaterThan(4);
    expect(new Set(times).size).toBeLessThan(times.length);
  });

  test('a provider\'s key is given the provider\'s, never its distributor\'s', async () => {
    expect(idsOf(await api(`/batches/${BATCH}`, keyP))).toEqual(idsWhere(ofKey(P)));
  });

  test('an account is given the runs it launched, in its company and the providers it is listed for', async () => {
    const res = await api(`/batches/${BATCH}`, token);
    expect(res.status).toBe(200);
    const expected = idsWhere(ofAccount);
    expect(idsOf(res)).toEqual(expected);
    const given = new Set(expected);
    const inBatch = (keep) => written.filter((r) => r.batch === BATCH && keep(r));
    // Beside them in the same batch, and not given: a Test Manager's run, the account's own in a provider it is not
    // listed for, a run of another company, a deleted run.
    expect(inBatch((r) => r.user === TM.id && r.company === D).length).toBeGreaterThan(0);
    expect(inBatch((r) => r.user === account.id && r.company === Q).length).toBeGreaterThan(0);
    expect(inBatch((r) => r.company === X).length).toBeGreaterThan(0);
    expect(inBatch((r) => r.user === account.id && r.status === 'DELETED').length).toBeGreaterThan(0);
    for (const r of inBatch((row) => !ofAccount(row))) expect(given.has(r.id)).toBe(false);
  });

  test('the answer is the one of the statement it replaces', async () => {
    const before = (scopeSql, params) => all(`SELECT id FROM runs WHERE batch_id = ? AND ${scopeSql} ORDER BY queued_at ASC, id ASC`, [BATCH, ...params])
      .map((r) => r.id);
    const kept = (ids, keep) => { const ok = new Set(idsWhere(keep)); return ids.filter((id) => ok.has(id)); };
    expect(idsOf(await api(`/batches/${BATCH}`, keyD))).toEqual(kept(before('runs.company_id = ?', [D]), ofKey(D)));
    expect(idsOf(await api(`/batches/${BATCH}`, token))).toEqual(kept(before('runs.user_id = ?', [account.id]), ofAccount));
  });

  test('a batch that is another company\'s is no batch', async () => {
    const theirs = `theirs-${tag}`;
    runIn(X, TMX.id, { batch: theirs });
    expect((await api(`/batches/${theirs}`, keyD)).status).toBe(404);
    expect((await api(`/batches/${theirs}`, token)).status).toBe(404);
  });

  test('a run of the account in a company that is not of its family is not given, as before', async () => {
    const res = await api(`/batches/${CORNER}`, token);
    expect(idsOf(res)).toEqual(idsWhere(ofAccount, CORNER));
    expect(idsOf(res)).toHaveLength(1);
  });

  test.each([
    ['a key', () => keyD],
    ['an account', () => token],
  ])('for %s the batch is read through runs(company_id, batch_id), and sorted after', async (_who, bearer) => {
    const statements = await batchStatements(() => api(`/batches/${BATCH}`, bearer()));
    expect(statements).toHaveLength(1);
    expectThroughTheBatchIndex(statements[0]);
    // By the column's value: the planner is left no index that gives the order in place of the batch.
    expect(statements[0]).toMatch(/ORDER BY \+runs\.queued_at ASC, runs\.id ASC$/);
  });

  test('an account\'s read names its company\'s family, and its user by value', async () => {
    const [sql] = await batchStatements(() => api(`/batches/${BATCH}`, token));
    expect(sql).toContain('runs.company_id IN (SELECT id FROM companies WHERE id = ? OR parent_id = ?)');
    expect(sql).toContain('AND +runs.user_id = ?');
  });
});

describe('GET /v1/api/runs with batch_id', () => {
  const HIDDEN_MARKS = HIDDEN.map(() => '?').join(', ');
  const before = (scopeSql, params, limit, offset) => all(
    `SELECT r.id FROM runs r WHERE ${scopeSql} AND r.status NOT IN (${HIDDEN_MARKS}) AND r.batch_id = ? ORDER BY r.queued_at DESC, r.id ASC LIMIT ? OFFSET ?`,
    [...params, ...HIDDEN, BATCH, limit, offset]).map((r) => r.id);

  test.each([
    ['a key', () => keyD, () => ['r.company_id = ?', [D]], () => ofKey(D)],
    ['an account', () => token, () => ['r.user_id = ?', [account.id]], () => ofAccount],
  ])('%s is given the same pages as before, newest first', async (_who, bearer, scope, keep) => {
    const expected = idsWhere(keep(), BATCH, newestThenId);
    const seen = [];
    for (let offset = 0; offset < 40; offset += 4) {
      const res = await api(`/runs?batch_id=${BATCH}&limit=4&offset=${offset}`, bearer());
      expect(res.status).toBe(200);
      const visible = new Set(expected);
      expect(idsOf(res)).toEqual(before(...scope(), 4, offset).filter((id) => visible.has(id)));
      seen.push(...idsOf(res));
    }
    expect(seen).toEqual(expected);
    expect(seen.length).toBeGreaterThan(4);
  });

  test('the total is the count of the statement before', async () => {
    const count = (scopeSql, params) => all(
      `SELECT COUNT(*) AS n FROM runs r WHERE ${scopeSql} AND r.status NOT IN (${HIDDEN_MARKS}) AND r.batch_id = ?`, [...params, ...HIDDEN, BATCH])[0].n;
    expect((await api(`/runs?batch_id=${BATCH}`, keyD)).body.total).toBe(count('r.company_id = ?', [D]));
    expect((await api(`/runs?batch_id=${BATCH}`, token)).body.total).toBe(count('r.user_id = ?', [account.id]));
  });

  test('the other filters still narrow a batch', async () => {
    const failed = written.filter((r) => r.batch === BATCH && ofKey(D)(r) && r.status === 'FAILED').sort(newestThenId).map((r) => r.id);
    const res = await api(`/runs?batch_id=${BATCH}&status=FAILED`, keyD);
    expect(idsOf(res)).toEqual(failed);
    expect(res.body.total).toBe(failed.length);
    expect((await api(`/runs?batch_id=${BATCH}&scenario_code=OTST_NONE`, keyD)).body).toMatchObject({ total: 0, runs: [] });
  });

  test('a run of the account in a company that is not of its family is not given, and no longer counted in the batch', async () => {
    const res = await api(`/runs?batch_id=${CORNER}`, token);
    expect(idsOf(res)).toEqual(idsWhere(ofAccount, CORNER));
    expect(res.body.total).toBe(1);
  });

  test.each([
    ['a key', () => keyD],
    ['an account', () => token],
  ])('for %s the count and the page are read through runs(company_id, batch_id)', async (_who, bearer) => {
    const statements = await batchStatements(() => api(`/runs?batch_id=${BATCH}&limit=4`, bearer()));
    expect(statements).toHaveLength(2);
    for (const sql of statements) expectThroughTheBatchIndex(sql);
    expect(statements.find((sql) => /LIMIT \? OFFSET \?/.test(sql))).toMatch(/ORDER BY \+r\.queued_at DESC, r\.id ASC LIMIT \? OFFSET \?$/);
  });

  test('without a batch the list is read as before: in date order, through the index that gives it', async () => {
    const spy = jest.spyOn(store.db, 'prepare');
    let statements;
    try {
      const res = await api('/runs?limit=4', keyD);
      expect(res.status).toBe(200);
      expect(idsOf(res)).toEqual(written.filter(ofKey(D)).sort(newestThenId).slice(0, 4).map((r) => r.id));
      statements = spy.mock.calls.map(([sql]) => sql).filter((sql) => /FROM runs r\b/.test(sql));
    } finally {
      spy.mockRestore();
    }
    const page = statements.find((sql) => /LIMIT \? OFFSET \?/.test(sql));
    expect(page).toMatch(/WHERE r\.company_id = \? AND .* ORDER BY r\.queued_at DESC, r\.id ASC LIMIT \? OFFSET \?$/);
    expect(planOf(page).join('\n')).toMatch(/idx_runs_company_queued/);
  });

  test('without a batch an account\'s list is its runs, read by its user as before', async () => {
    const mine = written.filter((r) => r.user === account.id && (r.company === D || r.company === P) && shown(r)).sort(newestThenId).map((r) => r.id);
    const spy = jest.spyOn(store.db, 'prepare');
    let statements;
    try {
      const res = await api('/runs?limit=200', token);
      expect(idsOf(res)).toEqual(mine);
      // Every run the account launched is counted, wherever it is: this list was not changed.
      expect(res.body.total).toBe(written.filter((r) => r.user === account.id && shown(r)).length);
      statements = spy.mock.calls.map(([sql]) => sql).filter((sql) => /FROM runs r\b/.test(sql));
    } finally {
      spy.mockRestore();
    }
    expect(statements).toHaveLength(2);
    for (const sql of statements) expect(sql).toMatch(/FROM runs r WHERE r\.user_id = \? AND r\.status NOT IN/);
  });
});

describe('GET /v1/runs/batch/:batchId', () => {
  test('a member is given the runs of the request\'s company in the batch, oldest first, the id deciding between two queued together', async () => {
    const res = await member(`/batch/${BATCH}`);
    expect(res.status).toBe(200);
    expect(idsOf(res)).toEqual(idsWhere(ofMember(D)));
    expect(res.body.total).toBe(idsWhere(ofMember(D)).length);
    expect(res.body.total).toBeGreaterThan(4);
  });

  test('with a provider named, the provider\'s', async () => {
    expect(idsOf(await member(`/batch/${BATCH}`, { 'X-Provider-Id': P }))).toEqual(idsWhere(ofMember(P)));
    expect(idsOf(await member(`/batch/${BATCH}`, { 'X-Provider-Id': Q }))).toEqual(idsWhere(ofMember(Q)));
  });

  test('another company\'s batch is no batch', async () => {
    const theirs = `theirs-m-${tag}`;
    runIn(X, TMX.id, { batch: theirs });
    expect((await member(`/batch/${theirs}`)).status).toBe(404);
  });

  test('the batch is read through runs(company_id, batch_id), and sorted after', async () => {
    const statements = await batchStatements(() => member(`/batch/${BATCH}`));
    expect(statements).toHaveLength(1);
    expectThroughTheBatchIndex(statements[0]);
    expect(statements[0]).toMatch(/ORDER BY \+queued_at ASC, id ASC\s*$/);
  });
});

describe('GET /v1/runs/batch/:batchId/reports.zip', () => {
  test('the batch is read through runs(company_id, batch_id), in the same order as the batch\'s list', async () => {
    let answer;
    const statements = await batchStatements(async () => { answer = await member(`/batch/${BATCH}/reports.zip`); });
    // The runs were found: what is missing is a report to put in the archive.
    expect(answer.status).toBe(404);
    expect(answer.body.title).toBe('No reports');
    expect(statements).toHaveLength(1);
    expectThroughTheBatchIndex(statements[0]);
    expect(statements[0]).toMatch(/ORDER BY \+queued_at ASC, id ASC$/);
  });
});
