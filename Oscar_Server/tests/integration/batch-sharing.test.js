// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * batch-sharing.test.js — how a batch is read and written when it is shared
 * (#221 review, P7).
 *
 * The four routes that share a batch (with certifiers, with the company that
 * operates a provider, and their two revocations) read the batch's runs, then
 * write for each. Until 1.11.622 the read named the batch alone, which no
 * index serves, so every run of every company was read; and each run was two
 * commits. Held here:
 *
 *   - the read goes through runs(company_id, batch_id);
 *   - the runs found are those found before: the batch of a provider is found
 *     whether the request names the provider or not, and nobody of another
 *     company finds it;
 *   - a batch is shared in one transaction: whole, or not at all.
 *
 * D (the distributor) owns providers P and Q; X is an unrelated company.
 */

process.env.JWT_SECRET = 'test-jwt-secret-for-batch-sharing';

const express = require('express');
const jwt     = require('jsonwebtoken');
const request = require('supertest');
const { randomUUID: uuidv4 } = require('node:crypto');
const { run, get, all } = require('../../src/db/db');
const runsRouter = require('../../src/api/routes/runs');

const app = express();
app.use(express.json());
app.use('/v1/runs', runsRouter);
app.use((err, req, res, _next) => res.status(500).json({ status: 500, detail: err.message }));

const tag = uuidv4().slice(0, 8);
const ids = {};
for (const k of ['D', 'P', 'Q', 'X', 'TMD', 'TD', 'TMX', 'first', 'second', 'third', 'other', 'elsewhere']) ids[k] = uuidv4();
const BATCH = `batch-${tag}`;
const users = {
  TMD: { company: 'D', role: 'test_manager' },
  TD:  { company: 'D', role: 'company_user' },
  TMX: { company: 'X', role: 'test_manager' },
};
const emailOf = (who) => `${who.toLowerCase()}-${tag}@batch.example`;
const as = (who) => ({
  Authorization: `Bearer ${jwt.sign({ sub: ids[who], email: emailOf(who), companyId: ids[users[who].company], role: users[who].role },
    process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' })}`,
});

beforeAll(() => {
  run('INSERT INTO companies (id, name, slug) VALUES (?, ?, ?)', [ids.D, `Distributor ${tag}`, `d-${tag}`]);
  run('INSERT INTO companies (id, name, slug, parent_id) VALUES (?, ?, ?, ?)', [ids.P, `Provider P ${tag}`, `p-${tag}`, ids.D]);
  run('INSERT INTO companies (id, name, slug, parent_id) VALUES (?, ?, ?, ?)', [ids.Q, `Provider Q ${tag}`, `q-${tag}`, ids.D]);
  run('INSERT INTO companies (id, name, slug) VALUES (?, ?, ?)', [ids.X, `Other ${tag}`, `x-${tag}`]);
  for (const [who, u] of Object.entries(users)) {
    run(`INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, 'x', ?)`,
      [ids[who], ids[u.company], emailOf(who), u.role]);
  }
  // The batch: three finished runs of provider P, queued one second apart.
  ['first', 'second', 'third'].forEach((r, i) => {
    run(`INSERT INTO runs (id, company_id, user_id, status, batch_id, queued_at) VALUES (?, ?, ?, 'COMPLETED', ?, ?)`,
      [ids[r], ids.P, ids.TMD, BATCH, `2026-12-01 10:00:0${i}`]);
  });
  // Around it: a run of another batch of P, and a run of the other company that carries the same batch id.
  run(`INSERT INTO runs (id, company_id, user_id, status, batch_id) VALUES (?, ?, ?, 'COMPLETED', ?)`, [ids.other, ids.P, ids.TMD, `other-${tag}`]);
  run(`INSERT INTO runs (id, company_id, user_id, status, batch_id) VALUES (?, ?, ?, 'COMPLETED', ?)`, [ids.elsewhere, ids.X, ids.TMX, BATCH]);
});

afterAll(() => {
  run('DELETE FROM runs WHERE id IN (?, ?, ?, ?, ?)', [ids.first, ids.second, ids.third, ids.other, ids.elsewhere]);
  run('DELETE FROM auth_events WHERE email LIKE ?', [`%-${tag}@batch.example`]);
  run('DELETE FROM companies WHERE parent_id = ?', [ids.D]);
  run('DELETE FROM companies WHERE id IN (?, ?)', [ids.D, ids.X]);
  run('DELETE FROM users WHERE email LIKE ?', [`%-${tag}@batch.example`]);
});

const ofTheBatch = [ids.first, ids.second, ids.third];
const sharedAt = (r) => get('SELECT shared_with_certifier_at AS at FROM runs WHERE id = ?', [ids[r]]).at;
// The audit lines about the three runs of the batch, oldest first.
const auditLines = () => all('SELECT event_type FROM auth_events WHERE email = ? ORDER BY id', [emailOf('TMD')])
  .map((e) => e.event_type).filter((line) => ofTheBatch.some((id) => line.endsWith(`:${id}`)));
const share = (who, headers = {}) => request(app).post(`/v1/runs/batch/${BATCH}/share`).set(as(who)).set(headers);
const unshare = (who, headers = {}) => request(app).delete(`/v1/runs/batch/${BATCH}/share`).set(as(who)).set(headers);
const idsOf = (res) => res.body.runs.map((r) => r.id);

describe('how the runs of a batch are read', () => {
  const planOf = (sql, params) => all(`EXPLAIN QUERY PLAN ${sql}`, params).map((row) => row.detail).join(' | ');

  test('through the index on a company and a batch, never by reading every run', () => {
    const params = [ids.D, ids.D, BATCH];
    // A real read first: a plan alone does not look at the schema as a read does.
    expect(all(runsRouter.BATCH_RUNS_SQL, params).map((r) => r.id)).toEqual(ofTheBatch);
    const plan = planOf(runsRouter.BATCH_RUNS_SQL, params);
    expect(plan).toContain('idx_runs_company_batch');
    expect(plan).not.toMatch(/SCAN runs/);
  });

  test('the order is asked of the column\'s value, which leaves the planner on that index whatever its statistics (#1227)', () => {
    // On a small table the plan is the same either way; on production's, an index that gives the order was taken instead.
    expect(runsRouter.BATCH_RUNS_SQL).toMatch(/ORDER BY \+queued_at ASC$/);
  });

  test('the read that named the batch alone read every run: what this one replaces', () => {
    expect(planOf('SELECT id FROM runs WHERE batch_id = ? ORDER BY queued_at ASC', [BATCH])).toMatch(/SCAN runs/);
  });

  test('in the order the runs were queued', async () => {
    expect(idsOf(await share('TMD'))).toEqual(ofTheBatch);
    await unshare('TMD');
  });
});

describe('who finds a batch', () => {
  afterEach(async () => { await unshare('TMD'); });

  test('the distributor\'s Test Manager finds a provider\'s batch whether the request names the provider or not', async () => {
    const unnamed = await share('TMD');
    await unshare('TMD');
    const named = await share('TMD', { 'X-Provider-Id': ids.P });
    await unshare('TMD');
    const other = await share('TMD', { 'X-Provider-Id': ids.Q });
    for (const res of [unnamed, named, other]) {
      expect(res.status).toBe(200);
      expect(res.body.shared).toBe(3);
      expect(idsOf(res)).toEqual(ofTheBatch);
    }
  });

  test('a run of another company that carries the same batch id is not of the batch', async () => {
    const res = await share('TMD');
    expect(idsOf(res)).not.toContain(ids.elsewhere);
    expect(get('SELECT shared_with_certifier_at AS at FROM runs WHERE id = ?', [ids.elsewhere]).at).toBeNull();
  });

  test('a Test Manager of another company finds its own run of that batch id, and none of the distributor\'s', async () => {
    const res = await request(app).post(`/v1/runs/batch/${BATCH}/share`).set(as('TMX'));
    expect(res.status).toBe(200);
    expect(idsOf(res)).toEqual([ids.elsewhere]);
    expect(ofTheBatch.map((id) => get('SELECT shared_with_certifier_at AS at FROM runs WHERE id = ?', [id]).at)).toEqual([null, null, null]);
    await request(app).delete(`/v1/runs/batch/${BATCH}/share`).set(as('TMX'));
  });

  test('a batch nobody of the family ran is not found', async () => {
    expect((await request(app).post(`/v1/runs/batch/none-${tag}/share`).set(as('TMD'))).status).toBe(404);
    expect((await request(app).delete(`/v1/runs/batch/none-${tag}/share`).set(as('TMD'))).status).toBe(404);
  });

  test('a tester of the distributor who is not given the provider finds no batch there', async () => {
    expect((await share('TD')).status).toBe(404);
  });
});

describe('a batch is shared whole, or not at all', () => {
  const trigger = `refuse_${tag}`;
  // The third run of the batch cannot be written: the two before it were, in the same transaction.
  const refuseTheThird = () => run(`CREATE TRIGGER ${trigger} BEFORE UPDATE OF shared_with_certifier_at ON runs
                                     WHEN NEW.id = '${ids.third}' BEGIN SELECT RAISE(ABORT, 'refused by the test'); END`);
  afterEach(() => { run(`DROP TRIGGER IF EXISTS ${trigger}`); });

  test('a share that fails at its last run shares none, and says nothing in the audit log', async () => {
    const before = auditLines();
    refuseTheThird();
    const res = await share('TMD');
    expect(res.status).toBe(500);
    expect(['first', 'second', 'third'].map(sharedAt)).toEqual([null, null, null]);
    expect(auditLines()).toEqual(before);
  });

  test('once nothing refuses, the same call shares the three and writes a line for each', async () => {
    const before = auditLines();
    const res = await share('TMD');
    expect(res.body.shared).toBe(3);
    expect(['first', 'second', 'third'].map(sharedAt).every(Boolean)).toBe(true);
    expect(auditLines().slice(before.length)).toEqual(ofTheBatch.map((id) => `run_shared_with_certifier:${id}`));
  });

  test('a revocation that fails at its last run revokes none', async () => {
    const before = auditLines();
    refuseTheThird();
    const res = await unshare('TMD');
    expect(res.status).toBe(500);
    expect(['first', 'second', 'third'].map(sharedAt).every(Boolean)).toBe(true);
    expect(auditLines()).toEqual(before);
    run(`DROP TRIGGER IF EXISTS ${trigger}`);
    expect((await unshare('TMD')).status).toBe(200);
    expect(['first', 'second', 'third'].map(sharedAt)).toEqual([null, null, null]);
  });
});
