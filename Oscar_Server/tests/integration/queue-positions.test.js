// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * queue-positions.test.js — the Dashboard's queue gives each queued run its
 * place (#221 review). The API's queue has the same test in
 * `api-read-routes.test.js`; the places themselves are `queuePlaces()`.
 */

process.env.JWT_SECRET = 'test-jwt-secret-for-queue-positions';

const express = require('express');
const jwt     = require('jsonwebtoken');
const request = require('supertest');
const { randomUUID: uuidv4 } = require('node:crypto');
const { run } = require('../../src/db/db');

const app = express();
app.use(express.json());
app.use('/v1/runs', require('../../src/api/routes/runs'));

const tag = uuidv4().slice(0, 8);
const ids = Object.fromEntries(['C', 'TM', 'T', 'running', 'q1', 'q2', 'q3', 'done'].map((k) => [k, uuidv4()]));
const emailOf = (who) => `${who.toLowerCase()}-${tag}@queue.example`;
const as = (who, role) => ({
  Authorization: `Bearer ${jwt.sign({ sub: ids[who], email: emailOf(who), companyId: ids.C, role },
    process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' })}`,
});

beforeAll(() => {
  run('INSERT INTO companies (id, name, slug) VALUES (?, ?, ?)', [ids.C, `Queue ${tag}`, `queue-${tag}`]);
  run(`INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, 'x', 'test_manager')`, [ids.TM, ids.C, emailOf('TM')]);
  run(`INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, 'x', 'company_user')`, [ids.T, ids.C, emailOf('T')]);
  // In the order they were queued: one running, three waiting (the second is the tester's), one finished.
  const rows = [['running', 'RUNNING', 'TM'], ['q1', 'QUEUED', 'TM'], ['q2', 'QUEUED', 'T'], ['q3', 'QUEUED', 'TM'], ['done', 'COMPLETED', 'TM']];
  rows.forEach(([r, status, who], i) => {
    run(`INSERT INTO runs (id, company_id, user_id, status, scenario_code, queued_at) VALUES (?, ?, ?, ?, ?, ?)`,
      [ids[r], ids.C, ids[who], status, `SCENARIO_${i}`, `2026-12-01 09:00:0${i}`]);
  });
});

afterAll(() => {
  run('DELETE FROM runs WHERE company_id = ?', [ids.C]);
  run('DELETE FROM companies WHERE id = ?', [ids.C]);
  run('DELETE FROM users WHERE id IN (?, ?)', [ids.TM, ids.T]);
});

describe('GET /v1/runs/queue-status', () => {
  test('each queued run has its place in the order queued; a running run has none; a finished one is not listed', async () => {
    const res = await request(app).get('/v1/runs/queue-status').set(as('TM', 'test_manager'));
    expect(res.status).toBe(200);
    expect(res.body.runs.map((r) => [r.id, r.status, r.position])).toEqual([
      [ids.running, 'RUNNING', null],
      [ids.q1, 'QUEUED', 1],
      [ids.q2, 'QUEUED', 2],
      [ids.q3, 'QUEUED', 3],
    ]);
    expect(res.body.slots_used).toBe(1);
  });

  test('a tester is told the place of a colleague\'s run, not which run it is', async () => {
    const res = await request(app).get('/v1/runs/queue-status').set(as('T', 'company_user'));
    expect(res.body.runs.map((r) => [r.id, r.is_current_user, r.position])).toEqual([
      [null, false, null],
      [null, false, 1],
      [ids.q2, true, 2],
      [null, false, 3],
    ]);
  });
});
