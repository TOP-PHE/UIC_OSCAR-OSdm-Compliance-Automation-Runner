// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * api-account-runs-list.test.js — the list of runs a Company API account reads
 * (GET /v1/api/runs) is read through the index of a user's runs by queue date
 * (migration 69, #221 review).
 *
 * Until 1.11.632 the only index on the user was (user_id): every run of the
 * account was read and sorted at each call, for a page of 50. Held here:
 *
 *   - the pages and the total are those of the runs as written, newest first,
 *     the id deciding between two runs queued in the same second;
 *   - the route's two statements read the runs once, from the index alone;
 *   - the queue of an account answers what it answered.
 *
 * D (the distributor) owns providers P and Q. The account CI is D's, listed
 * for P and not for Q.
 */

process.env.JWT_SECRET = 'test-jwt-secret-for-the-account-runs-list';
process.env.APP_URL = 'https://oscar.test';

const crypto = require('node:crypto');
const express = require('express');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const store = require('../../src/db/db');
const Tokens = require('../../src/utils/apiAccessTokens');

const { run } = store;

const app = express();
app.use(express.json());
app.use('/v1/company/api-accounts', require('../../src/api/routes/company-api-accounts'));
app.use('/v1/api', require('../../src/api/routes/api'));
app.use((err, req, res, _next) => res.status(500).json({ status: 500, detail: err.message }));

const D = crypto.randomUUID();
const P = crypto.randomUUID();
const Q = crypto.randomUUID();
const tag = D.slice(0, 8);
const TM = { id: crypto.randomUUID(), email: `tm-${tag}@accountruns.test`, role: 'test_manager', companyId: D };
const session = (u) => `Bearer ${jwt.sign({ sub: u.id, email: u.email, companyId: u.companyId, role: u.role },
  process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' })}`;
const HIDDEN = ['DELETED', 'DELETION_REQUESTED', 'DELETED_BY_ADMIN'];
const SCENARIOS = ['OTST_A', 'OTST_B', 'OTST_C'];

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
    id: crypto.randomUUID(), company, user,
    status: fields.status || 'COMPLETED', scenario: fields.scenario || SCENARIOS[0],
    queuedAt: fields.queuedAt || '2026-12-01 10:00:00',
  };
  run('INSERT INTO runs (id, company_id, user_id, status, batch_id, scenario_code, queued_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [row.id, row.company, row.user, row.status, `list-${tag}`, row.scenario, row.queuedAt]);
  written.push(row);
  return row.id;
}

let account;
let token;

beforeAll(async () => {
  run(`INSERT INTO companies (id, name, slug) VALUES (?, 'List Co', ?)`, [D, `al-${tag}`]);
  run(`INSERT INTO companies (id, name, slug, parent_id) VALUES (?, 'List P', ?, ?)`, [P, `al-${tag}--p`, D]);
  run(`INSERT INTO companies (id, name, slug, parent_id) VALUES (?, 'List Q', ?, ?)`, [Q, `al-${tag}--q`, D]);
  run(`INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, 'x', 'test_manager')`, [TM.id, D, TM.email]);
  const made = await request(app).post('/v1/company/api-accounts').set('Authorization', session(TM)).send({ name: 'CI', providers: [P] });
  expect(made.status).toBe(201);
  account = made.body;
  token = Tokens.issue(account.id, ['runs:read']).token;

  // The draw: 60 runs over the three companies, the account's and a Test
  // Manager's, every status the route tells apart, three scenarios, and five
  // queue times only, so that most runs share theirs with others.
  const pick = drawer(20261213);
  const statuses = ['COMPLETED', 'COMPLETED', 'FAILED', 'RUNNING', 'QUEUED', 'CANCELLED', ...HIDDEN];
  for (let i = 0; i < 60; i += 1) {
    runIn([D, D, P, P, Q][pick(5)], pick(3) === 0 ? TM.id : account.id, {
      status: statuses[pick(statuses.length)],
      scenario: SCENARIOS[pick(SCENARIOS.length)],
      queuedAt: `2026-12-01 10:00:0${pick(5)}`,
    });
  }
  // What the draw must hold whatever its seed.
  runIn(D, account.id, { status: 'FAILED' });
  runIn(P, account.id, { status: 'QUEUED' });
  runIn(Q, account.id);                        // a provider the account is not listed for
  runIn(D, TM.id);                             // a person's run beside the account's
  runIn(D, account.id, { status: 'DELETED' });
  runIn(P, account.id, { scenario: 'OTST_C' });
  runIn(D, account.id, { status: 'RUNNING', scenario: 'OTST_B' });
});

afterAll(() => {
  for (const { id } of written) run('DELETE FROM runs WHERE id = ?', [id]);
  run('DELETE FROM auth_events WHERE email = ?', [TM.email]);
  run('DELETE FROM companies WHERE parent_id = ?', [D]);
  run('DELETE FROM users WHERE company_id = ?', [D]);
  run('DELETE FROM companies WHERE id = ?', [D]);
});

// ── What the account is given, from the runs as written ──────────────────────

const newestThenId = (a, b) => b.queuedAt.localeCompare(a.queuedAt) || a.id.localeCompare(b.id);
const oldestThenId = (a, b) => a.queuedAt.localeCompare(b.queuedAt) || a.id.localeCompare(b.id);
// The statement lists the account's runs that are not deleted; each is then
// answered only where the account may act (its company, the providers it is
// listed for). A page is cut before that second look, as it always was.
const listed = (keep = () => true) => written.filter((r) => r.user === account.id && !HIDDEN.includes(r.status) && keep(r)).sort(newestThenId);
const answered = (r) => r.company === D || r.company === P;
const api = (path) => request(app).get(`/v1/api${path}`).set('Authorization', `Bearer ${token}`);
const idsOf = (res) => res.body.runs.map((r) => r.id);

describe('GET /v1/api/runs for a Company API account', () => {
  test('the pages are the account\'s runs newest first, the id deciding between two queued together', async () => {
    const all = listed();
    const seen = [];
    for (let offset = 0; offset < all.length + 4; offset += 4) {
      const res = await api(`/runs?limit=4&offset=${offset}`);
      expect(res.status).toBe(200);
      expect(res.body.total).toBe(all.length);
      expect(idsOf(res)).toEqual(all.slice(offset, offset + 4).filter(answered).map((r) => r.id));
      seen.push(...idsOf(res));
    }
    expect(seen).toEqual(all.filter(answered).map((r) => r.id));
    // The draw is worth something: many runs, most of them queued in the same second as another.
    expect(seen.length).toBeGreaterThan(20);
    expect(new Set(all.map((r) => r.queuedAt)).size).toBeLessThan(6);
  });

  test('beside them and not given: a person\'s run, a deleted run, the account\'s own in a provider it is not listed for', async () => {
    const res = await api('/runs?limit=200');
    const given = new Set(idsOf(res));
    const not = (keep) => written.filter(keep);
    expect(not((r) => r.user === TM.id).length).toBeGreaterThan(0);
    expect(not((r) => r.user === account.id && HIDDEN.includes(r.status)).length).toBeGreaterThan(0);
    expect(not((r) => r.user === account.id && r.company === Q).length).toBeGreaterThan(0);
    for (const r of not((row) => row.user !== account.id || HIDDEN.includes(row.status) || row.company === Q)) expect(given.has(r.id)).toBe(false);
    expect(given.size).toBe(listed(answered).length);
  });

  test.each([
    ['status=FAILED', (r) => r.status === 'FAILED'],
    ['status=QUEUED', (r) => r.status === 'QUEUED'],
    ['scenario_code=OTST_B', (r) => r.scenario === 'OTST_B'],
    ['status=COMPLETED&scenario_code=OTST_C', (r) => r.status === 'COMPLETED' && r.scenario === 'OTST_C'],
  ])('%s narrows the list the same way', async (query, keep) => {
    const res = await api(`/runs?limit=200&${query}`);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(listed(keep).length);
    expect(idsOf(res)).toEqual(listed(keep).filter(answered).map((r) => r.id));
    expect(listed(keep).length).toBeGreaterThan(0);
  });

  describe('how it is read', () => {
    // The statements a route runs are read through the connection's prepare():
    // every call prepares while these run, as before statements were kept (#1241).
    beforeAll(() => { store.keepStatements(false); });
    afterAll(() => { store.keepStatements(true); });

    /** The statements `ask()` ran that read the runs of a user. A real read each: a plan alone does not look at the schema. */
    async function userStatements(ask) {
      const spy = jest.spyOn(store.db, 'prepare');
      try {
        await ask();
        return spy.mock.calls.map(([sql]) => sql).filter((sql) => /\bFROM runs\b/.test(sql) && /\buser_id = \?/.test(sql));
      } finally {
        spy.mockRestore();
      }
    }
    const planOf = (sql) => store.db.prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .all(...Array.from(sql.matchAll(/\?/g), () => null)).map((step) => step.detail);

    test('the page and its total read the runs once each, from the index of a user\'s runs by queue date alone', async () => {
      const statements = await userStatements(() => api('/runs'));
      expect(statements).toHaveLength(2);
      for (const sql of statements) {
        const reads = planOf(sql).filter((step) => /\b(SEARCH|SCAN) r\b/.test(step));
        expect(reads).toEqual(['SEARCH r USING COVERING INDEX idx_runs_user_queued (user_id=?)']);
      }
    });

    test('the page comes in date order from the index: no run is read to be sorted', async () => {
      const [, page] = await userStatements(() => api('/runs'));
      expect(page).toMatch(/ORDER BY r\.queued_at DESC, r\.id ASC LIMIT \? OFFSET \?$/);
      // Only the runs of one second are put in order between themselves.
      expect(planOf(page).filter((step) => /TEMP B-TREE/.test(step))).toEqual(['USE TEMP B-TREE FOR LAST TERM OF ORDER BY']);
    });

    test('with a status, the page and the total still read the index alone', async () => {
      const statements = await userStatements(() => api('/runs?status=FAILED'));
      expect(statements).toHaveLength(2);
      for (const sql of statements) expect(planOf(sql).join(' | ')).toContain('SEARCH r USING COVERING INDEX idx_runs_user_queued (user_id=?)');
    });
  });
});

describe('GET /v1/api/queue for a Company API account', () => {
  test('it answers the account\'s runs queued or running where it may act, oldest first, as before', async () => {
    const res = await api('/queue');
    expect(res.status).toBe(200);
    const going = written.filter((r) => r.user === account.id && ['QUEUED', 'RUNNING'].includes(r.status) && answered(r)).sort(oldestThenId);
    expect(res.body.runs.map((r) => r.id)).toEqual(going.map((r) => r.id));
    expect(going.length).toBeGreaterThan(1);
    expect(res.body.running + res.body.queued).toBe(going.length);
  });
});
