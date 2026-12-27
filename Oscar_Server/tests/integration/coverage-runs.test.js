// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * coverage-runs.test.js — what the coverage report reads of a finished run
 * (api/helpers/coverageRuns.js, P4 of the #221 review).
 *
 * The promises held here:
 *  - the report gets of each run what the statements it had before gave
 *    (drawn runs, the statements of before word for word);
 *  - a finished run is read once, and each report gets objects of its own;
 *  - a reading is bounded and a report is bounded, and what a limit cut
 *    short is not kept;
 *  - the thread is given back between two readings;
 *  - every statement reads by an index, and has one text whatever the number
 *    of runs.
 */

const { randomUUID } = require('node:crypto');
const store = require('../../src/db/db');
const { run, all, colEncrypt, colDecrypt } = store;
const { warningRowsOf } = require('../../src/api/helpers/runWarnings');
const { problemOf } = require('../../src/utils/findingSuggestions');
const C = require('../../src/api/helpers/coverageRuns');

const companyId = randomUUID();
const userId = randomUUID();
const made = [];

// A generator with a seed: the same runs at every run of the test.
function drawer(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function newRun({ marked = true, status = 'COMPLETED' } = {}) {
  const id = randomUUID();
  made.push(id);
  run('INSERT INTO runs (id, company_id, user_id, status, scenario_code, queued_at, warn_lines_kept) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [id, companyId, userId, status, `CODE_${made.length}`, '2026-12-11 10:00:00', marked ? 1 : 0]);
  const suite = run('INSERT INTO run_suites (run_id, company_id, scenario_name, suite_name) VALUES (?, ?, ?, ?)', [id, companyId, 'S', 's']).lastInsertRowid;
  return { id, suite, marked };
}

function addStep(r, name, status = 200, body = null) {
  return run('INSERT INTO run_requests (suite_id, run_id, company_id, request_name, http_status, response_body) VALUES (?, ?, ?, ?, ?, ?)',
    [r.suite, r.id, companyId, name, status, body]).lastInsertRowid;
}

function addCheck(r, request, name, passed, extra = {}) {
  run(`INSERT INTO run_assertions (request_id, suite_id, run_id, company_id, assertion_key, assertion_name, type, category, severity, passed, error_msg)
       VALUES (?, ?, ?, ?, ?, ?, 'test', ?, ?, ?, ?)`,
  [request, r.suite, r.id, companyId, `k|${name}`, name, extra.category ?? null, extra.severity ?? null, passed ? 1 : 0, extra.error ?? null]);
}

// A log row as the log's writer stores it: a warning row of a marked run is
// kept a second time under the log row's id.
function addLogRow(r, level, stored) {
  const event = run('INSERT INTO run_events (run_id, level, message) VALUES (?, ?, ?)', [r.id, level, stored]).lastInsertRowid;
  if (level === 'warn' && r.marked) {
    run('INSERT INTO run_warning_lines (event_id, run_id, request_name, message) VALUES (?, ?, NULL, ?)', [event, r.id, stored]);
  }
}
const addWarning = (r, text) => addLogRow(r, 'warn', colEncrypt(text));
const problem = (code) => colEncrypt(JSON.stringify({ code, title: 'refused' }));
// A stored value that reads as encrypted and cannot be decrypted (another
// key, or a damaged row): colDecrypt() says so in the log and answers nothing.
const damaged = () => { const stored = colEncrypt('damaged'); return `${stored.slice(0, -6)}AAAAAA`; };

// ── The readers the coverage route had until 1.11.619, word for word ──────
const marks = (n) => Array.from({ length: n }, () => '?').join(',');
const before = {
  problemCodesOf(requestIds) {
    const codes = new Map();
    const ids = requestIds.slice(0, 5000);
    for (let i = 0; i < ids.length; i += 500) {
      const chunk = ids.slice(i, i + 500);
      for (const row of all(`SELECT id, response_body FROM run_requests WHERE id IN (${marks(chunk.length)})`, chunk)) {
        let body = null;
        try { body = row.response_body ? colDecrypt(row.response_body) : null; } catch { body = null; }
        const code = problemOf(body)?.code;
        if (code) codes.set(row.id, code);
      }
    }
    return codes;
  },
  failedChecksOf(ids) {
    const byRun = new Map();
    const rows = [];
    for (let i = 0; i < ids.length; i += 500) {
      const chunk = ids.slice(i, i + 500);
      rows.push(...all(`SELECT a.run_id, a.assertion_name, a.error_msg, a.category, a.severity, q.request_name, q.http_status, q.id AS request_id
                          FROM run_assertions a JOIN run_requests q ON q.id = a.request_id
                         WHERE a.passed = 0 AND a.run_id IN (${marks(chunk.length)})
                         ORDER BY a.id ASC LIMIT 50000`, chunk));
    }
    const problems = before.problemCodesOf([...new Set(rows.filter((r) => Number(r.http_status) >= 400).map((r) => r.request_id))]);
    for (const { request_id: requestId, ...row } of rows) {
      row.problem_code = problems.get(requestId) || null;
      if (!byRun.has(row.run_id)) byRun.set(row.run_id, []);
      byRun.get(row.run_id).push(row);
    }
    return byRun;
  },
  stepsOfRuns(ids) {
    const byRun = new Map();
    for (const row of all(`SELECT run_id, request_name, http_status FROM run_requests
                            WHERE run_id IN (${marks(ids.length)}) ORDER BY id ASC LIMIT ?`, [...ids, 200000])) {
      if (!byRun.has(row.run_id)) byRun.set(row.run_id, []);
      byRun.get(row.run_id).push({ request_name: row.request_name, http_status: row.http_status });
    }
    return byRun;
  },
  countsOf(ids) {
    const counts = new Map();
    for (const c of all(`SELECT run_id, COUNT(*) AS total, SUM(CASE WHEN passed = 1 THEN 0 ELSE 1 END) AS failed
                           FROM run_assertions WHERE run_id IN (${marks(ids.length)}) GROUP BY run_id`, ids)) counts.set(c.run_id, c);
    return counts;
  },
  warningLinesOf(ids) {
    const out = new Map();
    for (const row of warningRowsOf(ids, 20000)) {
      let text = '';
      try { text = colDecrypt(row.message) || ''; } catch { text = ''; }
      if (!out.has(row.run_id)) out.set(row.run_id, []);
      out.get(row.run_id).push(...String(text).split('\n').filter((l) => l.includes('[WARNING]')));
    }
    return out;
  },
  // What the report had of each run, in the new shape.
  partsOf(ids) {
    const counts = before.countsOf(ids);
    const failures = before.failedChecksOf(ids);
    const steps = before.stepsOfRuns(ids);
    const warnings = before.warningLinesOf(ids);
    return new Map(ids.map((id) => [id, {
      total: counts.has(id) ? Number(counts.get(id).total) : 0,
      failed: counts.has(id) ? Number(counts.get(id).failed) : 0,
      checks: failures.get(id) || [],
      steps: steps.get(id) || [],
      warnings: warnings.get(id) || null,
    }]));
  },
};

// The parts as text, in the order asked: equal texts are equal parts, key
// for key and in the same order.
const asText = (parts, ids) => JSON.stringify(ids.map((id) => [id, parts.get(id)]));

const STEPS = ['01. POST Get Offer', '02. POST Create Booking', '06. POST Fulfillments', '07. GET Booking', '10. POST Refund Offers'];
const STATUSES = [200, 200, 201, 400, 404, 500, 501, null];
const pick = (rnd, list) => list[Math.floor(rnd() * list.length)];

// A run as a campaign leaves them: steps with or without an error answer,
// checks that passed or not, log rows of every level, texts that hold
// warnings or not, bodies and rows that cannot be read.
function drawnRun(rnd) {
  const r = newRun({ marked: rnd() < 0.6, status: rnd() < 0.7 ? 'COMPLETED' : 'FAILED' });
  const steps = Math.floor(rnd() * 7);
  for (let s = 0; s < steps; s += 1) {
    const status = pick(rnd, STATUSES);
    const body = pick(rnd, [null, problem(pick(rnd, ['OFFER_NO_RESULTS', 'BOOKING_NOT_FOUND'])), colEncrypt('<html>Request Rejected</html>'),
      colEncrypt(JSON.stringify({ title: 'no code here' })), 'stored-in-clear-not-a-cipher', damaged()]);
    const request = addStep(r, pick(rnd, STEPS), status, body);
    const checks = Math.floor(rnd() * 6);
    for (let c = 0; c < checks; c += 1) {
      addCheck(r, request, `check ${s}.${c} ${Math.floor(rnd() * 1000)}`, rnd() < 0.65, {
        category: pick(rnd, [null, 'business_logic', 'http_status']), severity: pick(rnd, [null, 'major', 'critical']),
        error: rnd() < 0.5 ? `expected ${Math.floor(rnd() * 99)} to equal ${Math.floor(rnd() * 99)}` : null,
      });
    }
  }
  const rows = Math.floor(rnd() * 6);
  for (let e = 0; e < rows; e += 1) {
    const text = pick(rnd, [
      '[INFO] step\n🧪 [WARNING] the provider answers 501 (Not Implemented), so the probe could not be run.',
      '[DEBUG] nothing to say',
      '[WARNING] first\n[INFO] between\n[WARNING] second',
      '',
    ]);
    addLogRow(r, pick(rnd, ['warn', 'warn', 'stdout', 'info', 'error']), pick(rnd, [colEncrypt(text), colEncrypt(text), colEncrypt(text), 'not-a-cipher-text', damaged()]));
  }
  return r.id;
}

beforeAll(() => {
  run('INSERT INTO companies (id, name, slug) VALUES (?, ?, ?)', [companyId, 'Coverage Runs Co', `cov-runs-${companyId.slice(0, 8)}`]);
  run("INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, 'x', 'test_manager')",
    [userId, companyId, `cov-runs-${userId.slice(0, 8)}@coverage-runs-test.com`]);
});

beforeEach(() => { C.forgetRunParts(); });

afterAll(() => {
  for (const id of made) run('DELETE FROM runs WHERE id = ?', [id]);
  run('DELETE FROM companies WHERE id = ?', [companyId]);
  run('DELETE FROM users WHERE id = ?', [userId]);
});

describe('what the report gets of each run is what the statements of before gave', () => {
  test.each([1, 2, 3, 4, 5, 6])('drawn campaign %i: the same parts, read and then kept', async (seed) => {
    const rnd = drawer(seed * 7919);
    const ids = Array.from({ length: 1 + Math.floor(rnd() * 37) }, () => drawnRun(rnd));
    const expected = asText(before.partsOf(ids), ids);
    expect(asText(await C.runPartsOf(ids), ids)).toBe(expected);     // read
    expect(asText(await C.runPartsOf(ids), ids)).toBe(expected);     // from what is kept
    // Asked in another order, and with a run named twice: each run once, in the order asked.
    const turned = [...ids].reverse();
    const again = await C.runPartsOf([...turned, turned[0]]);
    expect([...again.keys()]).toEqual(turned);
    expect(asText(again, ids)).toBe(expected);
  });

  test('the drawn campaigns hold every case the readers meet', async () => {
    const rnd = drawer(424242);
    const ids = Array.from({ length: 60 }, () => drawnRun(rnd));
    const parts = [...(await C.runPartsOf(ids)).values()];
    const checks = parts.flatMap((p) => p.checks);
    expect(parts.some((p) => p.total === 0 && p.steps.length === 0)).toBe(true);          // a run that left nothing
    expect(parts.some((p) => p.total > 0 && p.failed === 0)).toBe(true);                  // every check passed
    expect(checks.some((c) => c.problem_code === 'OFFER_NO_RESULTS')).toBe(true);         // an error answer's code
    expect(checks.some((c) => Number(c.http_status) >= 400 && c.problem_code === null)).toBe(true);   // an error answer without one
    expect(checks.some((c) => c.http_status === null)).toBe(true);
    expect(parts.some((p) => p.warnings === null)).toBe(true);                            // no warning row
    expect(parts.some((p) => Array.isArray(p.warnings) && p.warnings.length === 0)).toBe(true);   // warning rows, no [WARNING] line
    expect(parts.some((p) => (p.warnings || []).length >= 2)).toBe(true);
    expect(asText(new Map(ids.map((id, i) => [id, parts[i]])), ids)).toBe(asText(before.partsOf(ids), ids));
  });

  test('an error answer or a log row that cannot be decrypted is read as holding nothing', async () => {
    const quiet = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const r = newRun();
      addCheck(r, addStep(r, '01. POST Get Offer', 500, damaged()), 'failed', false);
      addLogRow(r, 'warn', damaged());
      const [part] = [...(await C.runPartsOf([r.id])).values()];
      expect(part).toMatchObject({ total: 1, failed: 1, warnings: [] });
      expect(part.checks.map((c) => c.problem_code)).toEqual([null]);
      expect(quiet).toHaveBeenCalledTimes(2);
      expect(C.keptRunParts().entries).toBe(1);
    } finally {
      quiet.mockRestore();
    }
  });

  test('should the decryption itself fail, the answer and the log row are read as holding nothing', async () => {
    // colDecrypt() answers nothing for what it cannot read; were it to throw
    // one day, a report must not stop on one row. The helper is loaded here
    // with a decryption that throws, over the same database.
    let helper;
    jest.isolateModules(() => {
      jest.doMock('../../src/db/db', () => ({ ...store, colDecrypt: () => { throw new Error('no key'); } }));
      helper = require('../../src/api/helpers/coverageRuns');
    });
    jest.dontMock('../../src/db/db');
    const r = newRun();
    addCheck(r, addStep(r, '01. POST Get Offer', 500, problem('INTERNAL_ERROR')), 'failed', false);
    addWarning(r, '[WARNING] a line');
    const [part] = [...(await helper.runPartsOf([r.id])).values()];
    expect(part).toMatchObject({ total: 1, failed: 1, steps: [{ request_name: '01. POST Get Offer', http_status: 500 }], warnings: [] });
    expect(part.checks.map((c) => c.problem_code)).toEqual([null]);
    // The helper of the other tests reads the same run with its code and its line.
    const [read] = [...(await C.runPartsOf([r.id])).values()];
    expect(read.checks[0].problem_code).toBe('INTERNAL_ERROR');
    expect(read.warnings).toEqual(['[WARNING] a line']);
  });

  test('no run asked: nothing read, nothing given', async () => {
    expect((await C.runPartsOf([])).size).toBe(0);
  });

  test('a run that is not there gives an empty part', async () => {
    const parts = await C.runPartsOf([randomUUID()]);
    expect([...parts.values()]).toEqual([{ total: 0, failed: 0, checks: [], steps: [], warnings: null }]);
  });

  test('a failed check is one object of the eight members the report reads, in this order', async () => {
    const r = newRun();
    const request = addStep(r, '02. POST Create Booking', 400, problem('BOOKING_NOT_FOUND'));
    addCheck(r, request, 'HTTP response status — expected 200, actual: 400', false, { category: 'http_status', severity: 'critical', error: 'expected 400 to equal 200' });
    const [part] = [...(await C.runPartsOf([r.id])).values()];
    expect(JSON.stringify(part.checks)).toBe(JSON.stringify([{
      run_id: r.id, assertion_name: 'HTTP response status — expected 200, actual: 400', error_msg: 'expected 400 to equal 200',
      category: 'http_status', severity: 'critical', request_name: '02. POST Create Booking', http_status: 400, problem_code: 'BOOKING_NOT_FOUND',
    }]));
    expect(Object.keys(part)).toEqual(['total', 'failed', 'checks', 'steps', 'warnings']);
  });
});

describe('a finished run is read once', () => {
  // Two runs with a little of everything.
  function twoRuns() {
    return [true, false].map((marked) => {
      const r = newRun({ marked });
      const request = addStep(r, '01. POST Get Offer', 404, problem('OFFER_NO_RESULTS'));
      addCheck(r, request, 'a check that passed', true);
      addCheck(r, request, 'a check that failed', false, { error: 'seen' });
      addWarning(r, '[WARNING] something to know');
      return r.id;
    });
  }
  const emptied = (id) => {
    for (const table of ['run_assertions', 'run_requests', 'run_warning_lines', 'run_events']) run(`DELETE FROM ${table} WHERE run_id = ?`, [id]);
  };

  test('its rows are not read a second time, until what is kept is forgotten', async () => {
    const ids = twoRuns();
    const first = asText(await C.runPartsOf(ids), ids);
    expect(first).toContain('a check that failed');
    expect(C.keptRunParts().entries).toBe(2);
    emptied(ids[0]);
    emptied(ids[1]);
    expect(asText(await C.runPartsOf(ids), ids)).toBe(first);
    C.forgetRunParts();
    expect(C.keptRunParts()).toEqual({ entries: 0, chars: 0 });
    const empty = { total: 0, failed: 0, checks: [], steps: [], warnings: null };
    expect([...(await C.runPartsOf(ids)).values()]).toEqual([empty, empty]);
  });

  test('a run kept and a run not kept yet are read as one list', async () => {
    const [a, b] = twoRuns();
    await C.runPartsOf([a]);
    expect(C.keptRunParts().entries).toBe(1);
    const expected = asText(before.partsOf([b, a]), [b, a]);
    expect(asText(await C.runPartsOf([b, a]), [b, a])).toBe(expected);
    expect(C.keptRunParts().entries).toBe(2);
  });

  test('each call gets objects of its own: what a report does to them stays its own', async () => {
    const ids = twoRuns();
    const expected = asText(await C.runPartsOf(ids), ids);
    for (const round of [1, 2]) {                 // the objects just read, then those made from what is kept
      const parts = await C.runPartsOf(ids);
      for (const part of parts.values()) {
        part.checks[0].assertion_name = `changed in round ${round}`;
        part.checks.push({ made: 'up' });
        part.steps.length = 0;
        part.warnings.push('[WARNING] not from the log');
        part.total = 99;
      }
    }
    expect(asText(await C.runPartsOf(ids), ids)).toBe(expected);
  });

  test('what is kept is counted in characters, within the size said', async () => {
    const ids = twoRuns();
    await C.runPartsOf(ids);
    const { entries, chars } = C.keptRunParts();
    expect(entries).toBe(2);
    expect(chars).toBeGreaterThan(200);
    expect(chars).toBeLessThan(C.MAX_KEPT_CHARS);
    expect(C.MAX_KEPT).toBe(20000);
    expect(C.MAX_KEPT_CHARS).toBe(32 * 1024 * 1024);
  });
});

describe('a reading and a report are bounded, and what a limit cut is not kept', () => {
  // `count` runs, each with `perRun` of everything: steps with an error
  // answer, failed checks, warning rows.
  function campaign(count, perRun = 1) {
    return Array.from({ length: count }, () => {
      const r = newRun();
      for (let i = 0; i < perRun; i += 1) {
        const request = addStep(r, `step ${i}`, 400, problem(`CODE_${i}`));
        addCheck(r, request, `failed ${i}`, false);
        addWarning(r, `[WARNING] line ${i}`);
      }
      return r.id;
    });
  }
  const totals = (parts) => {
    const list = [...parts.values()];
    return {
      checks: list.reduce((n, p) => n + p.checks.length, 0),
      steps: list.reduce((n, p) => n + p.steps.length, 0),
      warnings: list.reduce((n, p) => n + (p.warnings || []).length, 0),
      codes: list.reduce((n, p) => n + p.checks.filter((c) => c.problem_code).length, 0),
      failed: list.reduce((n, p) => n + p.failed, 0),
    };
  };
  const whole = { checks: 100, steps: 100, events: 100, bodies: 100 };

  test('the limits a report is built with', () => {
    expect(C.RUNS_PER_READ).toBe(10);
    expect(C.TURN_MS).toBe(15);
    expect(C.PER_READ).toEqual({ checks: 2500, steps: 5000, events: 2500, bodies: 250 });
    expect(C.IN_ALL).toEqual({ checks: 200000, steps: 200000, events: 20000, bodies: 5000 });
    expect(Object.isFrozen(C.PER_READ) && Object.isFrozen(C.IN_ALL)).toBe(true);
  });

  test.each([
    ['checks', { checks: 7, steps: 20, warnings: 20, codes: 7 }],
    ['steps', { checks: 20, steps: 7, warnings: 20, codes: 20 }],
    ['events', { checks: 20, steps: 20, warnings: 7, codes: 20 }],
    ['bodies', { checks: 20, steps: 20, warnings: 20, codes: 7 }],
  ])('a reading that reaches its limit of %s gives what it read and keeps none of its runs', async (kind, expected) => {
    const ids = campaign(10, 2);          // one reading: 20 of each kind
    const cut = await C.runPartsOf(ids, { perRead: { ...whole, [kind]: 7 } });
    expect(totals(cut)).toEqual({ ...expected, failed: 20 });      // the number of failed checks is counted, not listed
    expect(C.keptRunParts().entries).toBe(0);
    // Exactly at the limit nothing was cut: read whole, and kept.
    const exact = await C.runPartsOf(ids, { perRead: { ...whole, [kind]: 20 } });
    expect(totals(exact)).toEqual({ checks: 20, steps: 20, warnings: 20, codes: 20, failed: 20 });
    expect(C.keptRunParts().entries).toBe(10);
  });

  test('what a limit cuts is the end: the first rows in the order stored are given', async () => {
    const ids = campaign(3, 2);
    const cut = await C.runPartsOf(ids, { perRead: { ...whole, checks: 3, steps: 3, events: 3 } });
    const [a, b, c] = ids.map((id) => cut.get(id));
    expect([a.checks.length, b.checks.length, c.checks.length]).toEqual([2, 1, 0]);
    expect([a.steps.length, b.steps.length, c.steps.length]).toEqual([2, 1, 0]);
    expect([a.warnings, b.warnings, c.warnings]).toEqual([['[WARNING] line 0', '[WARNING] line 1'], ['[WARNING] line 0'], null]);
  });

  test('a reading under its limits is kept while the one beside it is not', async () => {
    const small = campaign(10, 1);
    const large = campaign(10, 3);
    await C.runPartsOf([...small, ...large], { perRead: { ...whole, steps: 12 } });
    expect(C.keptRunParts().entries).toBe(10);
    const again = await C.runPartsOf([...small, ...large]);
    expect(totals(again).steps).toBe(40);
    expect(C.keptRunParts().entries).toBe(20);
  });

  test.each([
    ['checks', 'checks'],
    ['steps', 'steps'],
    ['events', 'warnings'],
  ])('once a report holds its limit of %s, the runs after come without, read or kept', async (kind, counted) => {
    const ids = campaign(30, 1);          // three readings of ten
    const inAll = { ...C.IN_ALL, [kind]: 12 };
    const read = await C.runPartsOf(ids, { inAll });
    expect(totals(read)[counted]).toBe(12);
    expect(C.keptRunParts().entries).toBe(10);          // the first reading only: the second was cut, the third read nothing
    const list = ids.map((id) => read.get(id)[counted === 'warnings' ? 'warnings' : counted]);
    expect(list.slice(0, 12).every((x) => x.length === 1)).toBe(true);
    expect(list.slice(12).every((x) => x === null || x.length === 0)).toBe(true);
    // The other kinds are whole.
    const others = ['checks', 'steps', 'warnings'].filter((k) => k !== counted);
    for (const other of others) expect(totals(read)[other]).toBe(30);
    // Every run kept: the report's limit holds all the same, in the order asked.
    await C.runPartsOf(ids);
    expect(C.keptRunParts().entries).toBe(30);
    const kept = await C.runPartsOf(ids, { inAll });
    expect(asText(kept, ids)).toBe(asText(read, ids));
  });

  test('a report with no room left reads the numbers of checks and nothing else, and keeps nothing', async () => {
    const ids = campaign(12, 2);
    for (const none of [0, -5]) {
      const read = await C.runPartsOf(ids, { inAll: { checks: none, steps: none, events: none, bodies: none } });
      expect(totals(read)).toEqual({ checks: 0, steps: 0, warnings: 0, codes: 0, failed: 24 });
      expect([...read.values()].every((p) => p.total === 2 && p.warnings === null)).toBe(true);
      expect(C.keptRunParts().entries).toBe(0);
    }
    // No room for error answers alone: every check is given, none with a code.
    const read = await C.runPartsOf(ids, { inAll: { ...C.IN_ALL, bodies: -5 } });
    expect(totals(read)).toEqual({ checks: 24, steps: 24, warnings: 24, codes: 0, failed: 24 });
    expect(C.keptRunParts().entries).toBe(0);
  });

  test('a run named twice counts once in what a report holds', async () => {
    const [a, b] = campaign(2, 1);
    const read = await C.runPartsOf([a, a, a, b], { inAll: { ...C.IN_ALL, steps: 2, checks: 2, events: 2 } });
    expect([...read.keys()]).toEqual([a, b]);
    expect(totals(read)).toEqual({ checks: 2, steps: 2, warnings: 2, codes: 2, failed: 2 });
  });

  test('a report decrypts so many error answers and no more', async () => {
    const ids = campaign(30, 1);
    const read = await C.runPartsOf(ids, { inAll: { ...C.IN_ALL, bodies: 12 } });
    expect(totals(read)).toEqual({ checks: 30, steps: 30, warnings: 30, codes: 12, failed: 30 });
    expect(ids.map((id) => read.get(id).checks[0].problem_code).slice(0, 12).every((code) => code === 'CODE_0')).toBe(true);
    expect(C.keptRunParts().entries).toBe(10);
  });

  test('an error answer asked by several failed checks is decrypted once and counted once', async () => {
    const r = newRun();
    const request = addStep(r, 'step', 500, problem('INTERNAL_ERROR'));
    for (let i = 0; i < 5; i += 1) addCheck(r, request, `failed ${i}`, false);
    const parts = await C.runPartsOf([r.id], { perRead: { ...whole, bodies: 1 } });
    expect(parts.get(r.id).checks.map((c) => c.problem_code)).toEqual(Array.from({ length: 5 }, () => 'INTERNAL_ERROR'));
    expect(C.keptRunParts().entries).toBe(1);
  });

  test('only an error answer is opened for its code', async () => {
    const r = newRun();
    for (const status of [200, 399, 400]) addCheck(r, addStep(r, `step ${status}`, status, problem(`CODE_${status}`)), `failed ${status}`, false);
    const parts = await C.runPartsOf([r.id]);
    expect(parts.get(r.id).checks.map((c) => c.problem_code)).toEqual([null, null, 'CODE_400']);
  });
});

describe('the thread is given back between two readings', () => {
  // How many times the event loop went round while `work` ran.
  async function turnsDuring(work) {
    let turns = 0;
    let on = true;
    const tick = () => { if (on) { turns += 1; setImmediate(tick); } };
    setImmediate(tick);
    await work();
    on = false;
    return turns;
  }
  const runsOf = (count) => Array.from({ length: count }, () => {
    const r = newRun();
    addCheck(r, addStep(r, 'step'), 'check', true);
    return r.id;
  });

  test('once the time of a turn is spent, before each further reading', async () => {
    const ids = runsOf(35);                                   // four readings
    expect(await turnsDuring(() => C.runPartsOf(ids, { turnMs: 0 }))).toBe(3);
    // The same from what is kept.
    expect(await turnsDuring(() => C.runPartsOf(ids, { turnMs: 0 }))).toBe(3);
  });

  test('not while the time of a turn is not spent, and never for one reading', async () => {
    const ids = runsOf(35);
    expect(await turnsDuring(() => C.runPartsOf(ids, { turnMs: 60000 }))).toBe(0);
    expect(await turnsDuring(() => C.runPartsOf(ids.slice(0, 10), { turnMs: 0 }))).toBe(0);
  });

  test('a turn is counted from the last time the thread was given back', async () => {
    const ids = runsOf(50);                                   // five readings
    // A clock that moves ten milliseconds each time it is read: the turn of
    // fifteen is spent at the third and at the fifth reading, not at the fourth.
    const clock = () => { let t = 0; return () => { t += 10; return t; }; };
    expect(await turnsDuring(() => C.runPartsOf(ids, { now: clock() }))).toBe(2);
    expect(await turnsDuring(() => C.runPartsOf(ids, { now: clock() }))).toBe(2);
    // The turn asked is the one waited for: exactly its length is enough.
    expect(await turnsDuring(() => C.runPartsOf(ids, { now: clock(), turnMs: 10 }))).toBe(4);
    expect(await turnsDuring(() => C.runPartsOf(ids, { now: clock(), turnMs: 11 }))).toBe(2);
  });

  test('a reading made while another report waits its turn gives each its own', async () => {
    const ids = runsOf(25);
    const expected = asText(before.partsOf(ids), ids);
    const [a, b] = await Promise.all([C.runPartsOf(ids, { turnMs: 0 }), C.runPartsOf([...ids].reverse(), { turnMs: 0 })]);
    expect(asText(a, ids)).toBe(expected);
    expect(asText(b, ids)).toBe(expected);
    expect(a.get(ids[0])).not.toBe(b.get(ids[0]));
  });
});

describe('what is kept stays true: a finished run is written by the runner alone', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const SRC = path.join(__dirname, '..', '..', 'src');
  const filesOf = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return filesOf(full);
    return entry.name.endsWith('.js') ? [full] : [];
  });

  test('the files that write a run\'s checks, requests or log rows are the four known', () => {
    // The runner stores a run's results and log before its final status, and
    // a deleted company's rows go with it. The pass that removes the detail
    // of an old run (#1243, worker/runDetailRetention.js) writes a finished
    // run: it keeps what a report reads of it first, and server.js forgets
    // the run's parts for each run it changes (forgetRunPart()). Another
    // writer of these tables must say what it does to a finished run, and
    // call forgetRunParts().
    const writes = /\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+(?:run_assertions|run_requests|run_events|run_warning_lines)\b/;
    const writers = filesOf(SRC)
      .filter((file) => !file.startsWith(path.join(SRC, 'db') + path.sep))
      .filter((file) => writes.test(fs.readFileSync(file, 'utf8')))
      .map((file) => path.relative(SRC, file).split(path.sep).join('/'))
      .sort();
    expect(writers).toEqual(['reports/structureResults.js', 'utils/companyPurge.js', 'worker/runDetailRetention.js', 'worker/runLog.js']);
  });

  test('the report\'s route reads a run through the helper: it names none of these tables', () => {
    const route = fs.readFileSync(path.join(SRC, 'api', 'routes', 'company-coverage.js'), 'utf8');
    expect(route).not.toMatch(/\brun_(?:assertions|requests|events|warning_lines)\b/);
    expect(route).toMatch(/await runPartsOf\(/);
  });
});

describe('the statements', () => {
  beforeAll(() => { store.keepStatements(false); });
  afterAll(() => { store.keepStatements(true); });

  test('each reads by an index: no table is walked', () => {
    const ids = Array.from({ length: C.RUNS_PER_READ }, () => randomUUID());
    const numbers = Array.from({ length: C.RUNS_PER_READ }, (_, i) => i + 1);
    const values = { counts: ids, failed: [...ids, 10], steps: [...ids, 10], bodies: numbers };
    expect(Object.keys(C.STATEMENTS)).toEqual(['counts', 'failed', 'steps', 'bodies']);
    for (const [name, sql] of Object.entries(C.STATEMENTS)) {
      const plan = store.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...values[name]).map((row) => row.detail);
      expect(plan.length).toBeGreaterThan(0);
      for (const step of plan) {
        expect(step.startsWith('SEARCH ') || step === 'USE TEMP B-TREE FOR ORDER BY').toBe(true);
      }
    }
  });

  test('a report with no room left asks the database for the numbers of checks, and nothing else', async () => {
    const ids = Array.from({ length: 12 }, () => {
      const r = newRun();
      addCheck(r, addStep(r, 'step', 400, problem('X')), 'failed', false);
      addWarning(r, '[WARNING] line');
      return r.id;
    });
    const spy = jest.spyOn(store.db, 'prepare');
    try {
      for (const none of [0, -5]) {
        spy.mockClear();
        await C.runPartsOf(ids, { inAll: { checks: none, steps: none, events: none, bodies: none } });
        const asked = new Set(spy.mock.calls.map(([sql]) => sql).filter((sql) => /\brun_(assertions|requests|events|warning_lines)\b|\bruns\b/.test(sql)));
        expect([...asked]).toEqual([C.STATEMENTS.counts]);
      }
    } finally {
      spy.mockRestore();
    }
  });

  test('one text per statement whatever the number of runs asked', async () => {
    const texts = new Set();
    const spy = jest.spyOn(store.db, 'prepare');
    try {
      for (const count of [1, 3, 10, 13, 27]) {
        C.forgetRunParts();
        const ids = Array.from({ length: count }, () => {
          const r = newRun();
          addCheck(r, addStep(r, 'step', 400, problem('X')), 'failed', false);
          return r.id;
        });
        await C.runPartsOf(ids);
      }
      for (const [sql] of spy.mock.calls) {
        if (/FROM run_assertions|FROM run_requests/.test(sql) && !/^INSERT/.test(sql)) texts.add(sql);
      }
    } finally {
      spy.mockRestore();
    }
    expect([...texts].sort()).toEqual(Object.values(C.STATEMENTS).sort());
  });
});
