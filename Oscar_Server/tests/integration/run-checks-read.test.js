// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * run-checks-read.test.js — the checks of a run are read without its bodies
 * (#221 review, P9).
 *
 * GET /v1/runs/:id/assertions is asked by the run page, which shows each
 * request's line and its checks. Until 1.11.627 the route read every column of
 * every request and decrypted its two bodies, its two sets of headers and its
 * context to put them in the answer, where nothing read them. Held here:
 *
 *   - the answer is the one before, less six members of each request, whatever
 *     the filter asked;
 *   - the route reads no column of a request but its line's, and decrypts
 *     nothing;
 *   - a line's columns are those stored before the large ones, and every column
 *     of the table is either in the line or named as left out;
 *   - the page reads of a request nothing the answer does not hold;
 *   - a request's bodies are still read one request at a time.
 */

process.env.JWT_SECRET = 'test-jwt-secret-for-run-checks-read';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const store = require('../../src/db/db');
const runsRouter = require('../../src/api/routes/runs');

const { run, all, get, colEncrypt, colDecrypt } = store;
const { REQUEST_LINE_COLUMNS } = runsRouter;

const app = express();
app.use(express.json());
app.use('/v1/runs', runsRouter);
app.use((err, req, res, _next) => res.status(500).json({ status: 500, detail: err.message }));

const C = crypto.randomUUID();
const tag = C.slice(0, 8);
const U = { id: crypto.randomUUID(), email: `tester-${tag}@runchecks.test`, role: 'company_user', companyId: C };
const session = `Bearer ${jwt.sign({ sub: U.id, email: U.email, companyId: U.companyId, role: U.role },
  process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' })}`;
const RUN = crypto.randomUUID();

// What the answer no longer holds of a request.
// The six members the answer lost, and the two columns added since (#1243:
// what is kept of an answer's problem, the reports' own), which no answer
// of the checks ever gave: both are stored after the bodies.
const LEFT_OUT = ['context', 'request_body', 'request_headers', 'response_body', 'response_headers', 'parent_request_id', 'problem_code', 'problem_text'];
// The five of them stored encrypted, each of any size.
const LARGE = ['context', 'request_body', 'request_headers', 'response_body', 'response_headers'];
// A stored value with the prefix of an encrypted one that no key opens.
const NOT_READABLE = 'enc:v1:not-a-ciphertext';

const ask = (query = '') => request(app).get(`/v1/runs/${RUN}/assertions${query}`).set('Authorization', session);

beforeAll(() => {
  run(`INSERT INTO companies (id, name, slug) VALUES (?, 'Run Checks Co', ?)`, [C, `rc-${tag}`]);
  run(`INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, 'x', 'company_user')`, [U.id, C, U.email]);
  run(`INSERT INTO runs (id, company_id, user_id, status, scenario_code, queued_at, completed_at)
       VALUES (?, ?, ?, 'COMPLETED', 'OTST_CHECKS', datetime('now'), datetime('now'))`, [RUN, C, U.id]);

  // Two suites; five requests, each with bodies, headers and a context, all
  // but the first with a parent; twelve checks over three categories and two
  // domains, passed and failed, one request without any.
  const categories = ['http_status', 'business_logic', null];
  const domains = ['offer', 'booking'];
  let previous = null;
  let n = 0;
  for (const [suiteName, requestNames] of [['01-Offers', ['01. Search', '02. Offers', '03. Offer by id']], ['02-Booking', ['04. Book', '05. Read']]]) {
    const suiteId = run(`INSERT INTO run_suites (run_id, company_id, scenario_name, suite_name, total, passed, failed, pass_rate, duration_ms)
                         VALUES (?, ?, 'OTST_CHECKS', ?, ?, ?, ?, ?, ?)`, [RUN, C, suiteName, 6, 4, 2, 66.7, 120]).lastInsertRowid;
    for (const name of requestNames) {
      n += 1;
      const id = run(`INSERT INTO run_requests
          (suite_id, run_id, company_id, request_name, http_method, http_url, http_status, duration_ms, total, passed, failed, result,
           vendor_capability, context, request_body, request_headers, response_body, response_headers, parent_request_id)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [suiteId, RUN, C, name, n % 2 ? 'POST' : 'GET', `https://provider.example/osdm/step-${n}`, n === 4 ? 500 : 200, 10 * n, 3, 2, 1,
        n === 4 ? 'FAIL' : 'PASS', n === 5 ? null : 'IMPLEMENTED',
        colEncrypt(JSON.stringify({ step: n, note: 'c'.repeat(300) })),
        colEncrypt(JSON.stringify({ ask: n, text: 'q'.repeat(2000) })),
        colEncrypt(JSON.stringify({ accept: 'application/json', requestor: `r-${n}` })),
        // One body that no key opens: a route that decrypted it would say so.
        n === 3 ? NOT_READABLE : colEncrypt(JSON.stringify({ answer: n, text: 'a'.repeat(20000) })),
        colEncrypt(JSON.stringify({ 'content-type': 'application/json' })),
        previous]).lastInsertRowid;
      previous = id;
      if (n === 5) continue;
      for (let k = 0; k < 3; k += 1) {
        const passed = (n + k) % 3 === 0 ? 0 : 1;
        run(`INSERT INTO run_assertions
            (request_id, suite_id, run_id, company_id, assertion_key, assertion_name, type, category, domain, offer_part, severity, passed,
             error_msg, expected_value, actual_value)
            VALUES (?, ?, ?, ?, ?, ?, 'test', ?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, suiteId, RUN, C, `${suiteName}|${name}|check ${k}`, `check ${k} of ${name}`, categories[(n + k) % 3], domains[(n + k) % 2],
          k === 1 ? 'admission' : null, passed ? null : 'major', passed, passed ? null : `expected ${k} to equal ${n}`, passed ? null : String(k),
          passed ? null : String(n)]);
      }
    }
  }
});

afterAll(() => {
  run('DELETE FROM runs WHERE id = ?', [RUN]);
  run('DELETE FROM users WHERE id = ?', [U.id]);
  run('DELETE FROM companies WHERE id = ?', [C]);
});

/**
 * The answer as the route built it until 1.11.626, for an own run: every
 * column of each request, its five large members decrypted.
 */
function answerBefore(query = {}) {
  let suiteSql = 'SELECT * FROM run_suites WHERE run_id = ?';
  const suiteParams = [RUN];
  if (query.suite) { suiteSql += ' AND suite_name = ?'; suiteParams.push(query.suite); }
  const suites = all(`${suiteSql} ORDER BY id ASC`, suiteParams).map((s) => ({
    ...s,
    requests: all('SELECT * FROM run_requests WHERE suite_id = ? ORDER BY id ASC', [s.id]).map((r) => {
      let sql = 'SELECT * FROM run_assertions WHERE request_id = ?';
      const params = [r.id];
      if (query.status === 'passed') sql += ' AND passed = 1';
      else if (query.status === 'failed') sql += ' AND passed = 0';
      if (query.category) { sql += ' AND category = ?'; params.push(query.category); }
      if (query.domain) { sql += ' AND domain = ?'; params.push(query.domain); }
      const out = { ...r, assertions: all(`${sql} ORDER BY id ASC`, params) };
      // The body no key opens reads as null, and colDecrypt says so: not here.
      const said = jest.spyOn(console, 'error').mockImplementation(() => {});
      try {
        for (const key of LARGE) out[key] = colDecrypt(r[key]);
      } finally {
        said.mockRestore();
      }
      return out;
    }),
  }));
  const counts = `COUNT(*) as total, SUM(CASE WHEN passed = 1 THEN 1 ELSE 0 END) as passed, SUM(CASE WHEN passed = 0 THEN 1 ELSE 0 END) as failed`;
  return JSON.parse(JSON.stringify({
    run_id: RUN,
    summary: get(`SELECT ${counts} FROM run_assertions WHERE run_id = ?`, [RUN]),
    by_category: all(`SELECT category, ${counts} FROM run_assertions WHERE run_id = ? GROUP BY category ORDER BY failed DESC, total DESC`, [RUN]),
    by_domain: all(`SELECT domain, ${counts} FROM run_assertions WHERE run_id = ? GROUP BY domain ORDER BY failed DESC, total DESC`, [RUN]),
    suites,
  }));
}

/** That answer less what a request's line does not hold. */
function withoutLeftOut(answer) {
  for (const suite of answer.suites) {
    for (const req of suite.requests) {
      for (const key of LEFT_OUT) delete req[key];
    }
  }
  return answer;
}

describe('the answer', () => {
  const FILTERS = [
    ['', {}],
    ['?status=failed', { status: 'failed' }],
    ['?status=passed', { status: 'passed' }],
    ['?category=http_status', { category: 'http_status' }],
    ['?domain=booking', { domain: 'booking' }],
    ['?suite=02-Booking', { suite: '02-Booking' }],
    ['?status=failed&category=business_logic&domain=offer&suite=01-Offers', { status: 'failed', category: 'business_logic', domain: 'offer', suite: '01-Offers' }],
  ];

  // The reference itself: what was answered before held the bodies, decrypted.
  test('the answer before held each request with its bodies', () => {
    const before = answerBefore();
    const requests = before.suites.flatMap((s) => s.requests);
    expect(requests).toHaveLength(5);
    expect(JSON.parse(requests[0].response_body)).toMatchObject({ answer: 1 });
    expect(JSON.parse(requests[1].request_headers)).toEqual({ accept: 'application/json', requestor: 'r-2' });
    expect(requests[1].parent_request_id).toBe(requests[0].id);
    expect(before.summary).toEqual({ total: 12, passed: 8, failed: 4 });
  });

  test.each(FILTERS)('with "%s": the one before, less six members of each request', async (query, asked) => {
    const res = await ask(query);
    expect(res.status).toBe(200);
    expect(res.body).toEqual(withoutLeftOut(answerBefore(asked)));
  });

  test('a request is its line and its checks, and nothing else', async () => {
    const res = await ask();
    const requests = res.body.suites.flatMap((s) => s.requests);
    expect(requests).toHaveLength(5);
    for (const req of requests) {
      expect(Object.keys(req).sort()).toEqual([...REQUEST_LINE_COLUMNS, 'assertions'].sort());
    }
    // A request without checks keeps its line.
    expect(requests[4]).toMatchObject({ request_name: '05. Read', vendor_capability: null, assertions: [] });
    expect(requests[3]).toMatchObject({ request_name: '04. Book', http_method: 'GET', http_status: 500, result: 'FAIL', duration_ms: 40 });
  });

  test('no text of a body, of a header or of a context is in it', async () => {
    const text = JSON.stringify((await ask()).body);
    for (const part of ['aaaaaaaaaa', 'qqqqqqqqqq', 'cccccccccc', 'requestor', 'content-type', NOT_READABLE]) {
      expect(text).not.toContain(part);
    }
  });
});

describe('what the route reads', () => {
  beforeAll(() => { store.keepStatements(false); });
  afterAll(() => { store.keepStatements(true); });

  /** The statements one call ran on the table of requests. */
  async function requestStatements() {
    const spy = jest.spyOn(store.db, 'prepare');
    try {
      const res = await ask();
      expect(res.status).toBe(200);
      return spy.mock.calls.map(([sql]) => sql).filter((sql) => /\bFROM run_requests\b/.test(sql));
    } finally {
      spy.mockRestore();
    }
  }

  test('of a request, the columns of its line and no other', async () => {
    const statements = await requestStatements();
    expect(statements.length).toBeGreaterThan(0);
    for (const sql of statements) {
      const asked = /^SELECT (.+?) FROM run_requests\b/s.exec(sql)[1].split(',').map((c) => c.trim());
      expect(asked).toEqual(REQUEST_LINE_COLUMNS);
    }
  });

  test('it decrypts nothing', async () => {
    const spy = jest.spyOn(crypto, 'createDecipheriv');
    const said = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const res = await ask();
      expect(res.status).toBe(200);
      expect(spy).not.toHaveBeenCalled();
      // The body no key opens was not looked at: nothing was said of it.
      expect(said).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
      said.mockRestore();
    }
  });

  // The spy sees a decryption: the reference of the test above.
  test('reading one request does decrypt', async () => {
    const first = get('SELECT id FROM run_requests WHERE run_id = ? ORDER BY id LIMIT 1', [RUN]).id;
    const spy = jest.spyOn(crypto, 'createDecipheriv');
    try {
      const res = await request(app).get(`/v1/runs/${RUN}/requests/${first}`).set('Authorization', session);
      expect(res.status).toBe(200);
      expect(spy).toHaveBeenCalledTimes(5);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('a line and the table', () => {
  const columns = () => store.db.prepare('PRAGMA table_info(run_requests)').all();

  // SQLite stores a row's columns in the table's order, and reads a column by
  // walking the row up to it: one stored after a body of 600 KB costs the 150
  // pages the body fills. A line is read without touching them.
  test('every column of a line is stored before the first large one', () => {
    const place = new Map(columns().map((c) => [c.name, c.cid]));
    const firstLarge = Math.min(...LARGE.map((name) => place.get(name)));
    for (const name of REQUEST_LINE_COLUMNS) {
      expect(place.has(name)).toBe(true);
      expect(`${name} ${place.get(name) < firstLarge}`).toBe(`${name} true`);
    }
    // The one small column left out is the one stored after them.
    expect(place.get('parent_request_id')).toBeGreaterThan(Math.max(...LARGE.map((name) => place.get(name))));
  });

  // A column added to the table is given a place: in the line, or left out.
  test('every column of the table is in the line or named as left out', () => {
    expect([...REQUEST_LINE_COLUMNS, ...LEFT_OUT].sort()).toEqual(columns().map((c) => c.name).sort());
    expect(new Set(REQUEST_LINE_COLUMNS).size).toBe(REQUEST_LINE_COLUMNS.length);
  });
});

describe('the run page', () => {
  const page = fs.readFileSync(path.join(__dirname, '../../public/js/run-detail.js'), 'utf8');

  test('it asks the route once, and no other page does', () => {
    expect(page.match(/\/assertions`/g)).toHaveLength(1);
    const dir = path.join(__dirname, '../../public');
    const others = fs.readdirSync(dir, { recursive: true })
      .filter((f) => /\.(js|html)$/.test(String(f)) && !String(f).endsWith('run-detail.js'))
      .filter((f) => /\/assertions\b/.test(fs.readFileSync(path.join(dir, String(f)), 'utf8')));
    expect(others).toEqual([]);
  });

  test('of a request, it reads nothing the answer does not hold', () => {
    const from = page.indexOf('function renderAssertions()');
    const to = page.indexOf('// Collapse/expand toggles for the two assertion levels.');
    expect(from).toBeGreaterThan(-1);
    expect(to).toBeGreaterThan(from);
    const read = [...new Set([...page.slice(from, to).matchAll(/\breq\.(\w+)/g)].map((m) => m[1]))].sort();
    expect(read).toEqual(['assertions', 'duration_ms', 'http_method', 'http_status', 'request_name', 'result']);
    for (const name of read) expect([...REQUEST_LINE_COLUMNS, 'assertions']).toContain(name);
  });
});

describe('the bodies', () => {
  test('one request read by itself still gives them, decrypted', async () => {
    const rows = all('SELECT id FROM run_requests WHERE run_id = ? ORDER BY id', [RUN]);
    const res = await request(app).get(`/v1/runs/${RUN}/requests/${rows[1].id}`).set('Authorization', session);
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body.request.request_body)).toMatchObject({ ask: 2 });
    expect(JSON.parse(res.body.request.response_body)).toMatchObject({ answer: 2 });
    expect(JSON.parse(res.body.request.request_headers)).toEqual({ accept: 'application/json', requestor: 'r-2' });
    expect(JSON.parse(res.body.request.context)).toMatchObject({ step: 2 });
    expect(res.body.request.parent_request_id).toBe(rows[0].id);
    expect(res.body.parent.id).toBe(rows[0].id);
  });
});
