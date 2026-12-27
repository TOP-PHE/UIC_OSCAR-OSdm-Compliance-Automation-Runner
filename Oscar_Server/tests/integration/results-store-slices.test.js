// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

// #1214: a run's results are stored in slices. On the k3s test machine,
// storing one run's results held the server's one thread for 2.2 s at the
// 95th percentile, up to 3 s, in one block: every page waited while a run
// ended. Each slice is its own transaction, other requests are served between
// two slices, and a slice that fails removes what the run stored.

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID: uuidv4 } = require('node:crypto');
const dbModule = require('../../src/db/db');
const { run, get, all } = dbModule;
const { encryptToFile } = require('../../src/utils/at-rest');
const metrics = require('../../src/utils/metrics');
const { extractStructuredResults, SLICE_MS } = require('../../src/reports/structureResults');

const ARTIFACTS_DIR = path.resolve(__dirname, '../../data/artifacts');
const companyId = uuidv4();
const userId = uuidv4();
const runIds = [];

beforeAll(() => {
  run(`INSERT INTO companies (id, name, slug) VALUES (?, 'Results Slices', ?)`, [companyId, `results-slices-${companyId.slice(0, 8)}`]);
  run(`INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, 'x', 'test_manager')`,
    [userId, companyId, `slices-${userId.slice(0, 8)}@results-slices-test.com`]);
});

afterAll(() => {
  for (const id of runIds) {
    for (const table of ['run_assertions', 'run_requests', 'run_suites']) run(`DELETE FROM ${table} WHERE run_id = ?`, [id]);
    run('DELETE FROM runs WHERE id = ?', [id]);
    fs.rmSync(path.join(ARTIFACTS_DIR, id), { recursive: true, force: true });
  }
  run('DELETE FROM users WHERE id = ?', [userId]);
  run('DELETE FROM companies WHERE id = ?', [companyId]);
});

// Bruno results of `n` requests in two suites, two checks each.
function resultsOf(n) {
  return Array.from({ length: n }, (_, i) => ({
    path: `SLICES/${i % 2 ? '02-Common' : '01-System'}/${String(i).padStart(2, '0')}. GET Thing.bru`,
    name: `GET Thing ${i}`,
    request: { method: 'GET', url: `https://vendor.example/osdm/things/${i}`, headers: { Accept: 'application/json' } },
    response: { status: 200, data: { thing: i }, headers: {} },
    runDuration: 0.01,
    testResults: [{ description: 'status is 200', status: 'pass' }, { description: `thing ${i} named`, status: i % 5 ? 'pass' : 'fail' }],
  }));
}

function seededRun(n) {
  const id = uuidv4();
  runIds.push(id);
  run(`INSERT INTO runs (id, company_id, user_id, status, scenario_code) VALUES (?, ?, ?, 'RUNNING', 'SLICES')`, [id, companyId, userId]);
  fs.mkdirSync(path.join(ARTIFACTS_DIR, id), { recursive: true });
  encryptToFile(JSON.stringify(resultsOf(n)), path.join(ARTIFACTS_DIR, id, '.bru_results.json'));
  return id;
}

const countOf = (table, runId) => get(`SELECT COUNT(*) AS n FROM ${table} WHERE run_id = ?`, [runId]).n;

describe('a run\'s results are stored in slices (#1214)', () => {
  test('a slice lasts about 20 ms', () => {
    expect(SLICE_MS).toBe(20);
  });

  test('the file is read in pieces of their own (#1218, #221), all before the first slice, then each slice is one', async () => {
    const runId = seededRun(6);
    let reads = 0;
    let slices = 0;
    let size = null;
    let readsAfterASlice = 0;
    const out = await extractStructuredResults(runId, companyId, {
      sliceMs: 0,
      timeRead: (fn) => { reads++; if (slices > 0) readsAfterASlice++; return fn(); },
      timeSlice: (fn) => { slices++; return fn(); },
      onFileRead: (bytes) => { size = bytes; },
    });
    expect(out).toEqual({ suites: 2, requests: 6, assertions: 12 });
    expect(reads).toBeGreaterThanOrEqual(1);
    expect(readsAfterASlice).toBe(0);
    // A step a slice with sliceMs 0 (#1240): each request's row, then each of
    // its two checks.
    expect(slices).toBe(18);
    expect(size).toBe(fs.statSync(path.join(ARTIFACTS_DIR, runId, '.bru_results.json')).size);
    expect(countOf('run_requests', runId)).toBe(6);
    const suites = all('SELECT suite_name, total, passed, failed FROM run_suites WHERE run_id = ? ORDER BY suite_name', [runId]);
    expect(suites).toEqual([
      // Requests 0 and 5 fail their second check: one in each suite.
      { suite_name: '01-System', total: 6, passed: 5, failed: 1 },
      { suite_name: '02-Common', total: 6, passed: 5, failed: 1 },
    ]);
  });

  test('other requests are served between two slices', async () => {
    const runId = seededRun(8);
    const seen = [];
    const storing = extractStructuredResults(runId, companyId, { sliceMs: 0 });
    // Waits for the file to be read, then for each turn: what another request would see.
    const watch = setInterval(() => seen.push(countOf('run_requests', runId)), 0);
    await storing;
    clearInterval(watch);
    expect(seen.some((n) => n > 0 && n < 8)).toBe(true);
    expect(countOf('run_requests', runId)).toBe(8);
  });

  test('every slice is one transaction', async () => {
    const runId = seededRun(4);
    const exec = jest.spyOn(dbModule.db, 'exec');
    try {
      await extractStructuredResults(runId, companyId, { sliceMs: 0 });
      expect(exec.mock.calls.map((c) => c[0]).filter((s) => s === 'BEGIN')).toHaveLength(12);
    } finally {
      exec.mockRestore();
    }
  });

  test('a run\'s statements are prepared once, not once a row', async () => {
    const runId = seededRun(10);
    const prepare = jest.spyOn(dbModule.db, 'prepare');
    try {
      await extractStructuredResults(runId, companyId, { sliceMs: 0 });
      const checks = prepare.mock.calls.filter((c) => /^INSERT INTO run_assertions/.test(c[0]));
      expect(checks).toHaveLength(1);
    } finally {
      prepare.mockRestore();
    }
    expect(countOf('run_assertions', runId)).toBe(20);
  });

  test('a slice that fails removes what the run stored: all or nothing, as before', async () => {
    const runId = seededRun(6);
    let blocks = 0;
    const failing = (fn) => {
      blocks++;
      if (blocks === 4) throw new Error('slice failed');
      return fn();
    };
    await expect(extractStructuredResults(runId, companyId, { sliceMs: 0, timeSlice: failing })).rejects.toThrow('slice failed');
    expect(blocks).toBeGreaterThan(4);
    for (const table of ['run_suites', 'run_requests', 'run_assertions']) expect(countOf(table, runId)).toBe(0);
  });

  test('the file is read off the thread', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../src/reports/structureResults.js'), 'utf8');
    const fn = src.slice(src.indexOf('async function extractStructuredResults('));
    // #1743: the reader of a report file, which takes every form one is stored in.
    expect(fn).toContain('await readReportFile(jsonPath, {');
    expect(fn).not.toMatch(/readFileSync|decryptFromFile\(|decryptBuffer\(|readFile\(/);
  });

  test('a run without a results file reads nothing: no read block, no size (#1218)', async () => {
    const runId = uuidv4();
    let reads = 0;
    let size = null;
    const out = await extractStructuredResults(runId, companyId, {
      timeRead: (fn) => { reads++; return fn(); },
      onFileRead: (bytes) => { size = bytes; },
    });
    expect(out).toEqual({ suites: 0, requests: 0, assertions: 0 });
    expect(reads).toBe(0);
    expect(size).toBeNull();
  });
});

describe('a slice checks its time after each check (#1240)', () => {
  // One request with `n` checks, the others with two.
  function resultsWithBigRequest(n) {
    const results = resultsOf(4);
    results[1].testResults = Array.from({ length: n }, (_, i) => ({ description: `check ${i}`, status: i % 9 ? 'pass' : 'fail' }));
    return results;
  }
  function seededWith(results) {
    const id = uuidv4();
    runIds.push(id);
    run(`INSERT INTO runs (id, company_id, user_id, status, scenario_code) VALUES (?, ?, ?, 'RUNNING', 'SLICES')`, [id, companyId, userId]);
    fs.mkdirSync(path.join(ARTIFACTS_DIR, id), { recursive: true });
    encryptToFile(JSON.stringify(results), path.join(ARTIFACTS_DIR, id, '.bru_results.json'));
    return id;
  }
  // What a reader sees of a run's results, without ids, times or bodies.
  function storedRows(runId) {
    return {
      suites: all(`SELECT scenario_name, suite_name, total, passed, failed, skipped, pass_rate, duration_ms
                    FROM run_suites WHERE run_id = ? ORDER BY id`, [runId]),
      requests: all(`SELECT rq.request_name, rq.http_method, rq.http_url, rq.http_status, rq.duration_ms, rq.total, rq.passed,
                           rq.failed, rq.result, rq.vendor_capability, s.suite_name, p.request_name AS parent
                      FROM run_requests rq JOIN run_suites s ON s.id = rq.suite_id
                      LEFT JOIN run_requests p ON p.id = rq.parent_request_id
                     WHERE rq.run_id = ? ORDER BY rq.id`, [runId]),
      checks: all(`SELECT rq.request_name, a.assertion_key, a.assertion_name, a.type, a.category, a.domain, a.offer_part,
                         a.severity, a.passed, a.error_msg, a.expected_value, a.actual_value, a.parameterized
                    FROM run_assertions a JOIN run_requests rq ON rq.id = a.request_id
                   WHERE a.run_id = ? ORDER BY a.id`, [runId]),
    };
  }

  test('a request\'s checks span as many slices as they need; its totals are in its row from the first', async () => {
    const runId = seededWith(resultsWithBigRequest(40));
    const seen = [];
    await extractStructuredResults(runId, companyId, {
      sliceMs: 0,
      timeSlice: (fn) => {
        const out = fn();
        seen.push(get(`SELECT total, (SELECT COUNT(*) FROM run_assertions a WHERE a.request_id = rq.id) AS stored
                          FROM run_requests rq WHERE rq.run_id = ? AND rq.request_name = 'GET Thing 1'`, [runId]));
        return out;
      },
    });
    // Requests 0 and 2 (suite 01-System) first, 3 steps each; then request 1:
    // its row, then its 40 checks one by one; then request 3, 3 steps.
    expect(seen).toHaveLength(3 * 3 + 1 + 40);
    const ofBig = seen.filter(Boolean);
    const stored = [...Array.from({ length: 41 }, (_, i) => i), 40, 40, 40];
    expect(ofBig.map((r) => r.stored)).toEqual(stored);
    // The row is written with its totals (#1720), before its first check is stored.
    expect(ofBig.map((r) => r.total)).toEqual(stored.map(() => 40));
  });

  // #1720: a request's row holds its bodies, and SQLite writes a whole row at
  // each change of it. The counts below are rows written, not times.
  describe('a request\'s row is written once (#1720)', () => {
    const changes = () => get('SELECT total_changes() AS n').n;
    // What the store itself writes for a run: one change a row, and one more a suite (its totals).
    const written = (rows) => rows.suites.length * 2 + rows.requests.length + rows.checks.length;

    test.each([[0, 'one step a slice'], [60000, 'one slice']])('rows written = suites x 2 + requests + checks (sliceMs %i: %s)', async (sliceMs) => {
      const runId = seededWith(resultsWithBigRequest(17));
      const before = changes();
      await extractStructuredResults(runId, companyId, { sliceMs });
      const rows = storedRows(runId);
      expect(rows.requests).toHaveLength(4);
      expect(rows.checks).toHaveLength(17 + 3 * 2);
      expect(changes() - before).toBe(written(rows));
    });

    test('no statement of the store changes a request\'s row after it is written', async () => {
      const runId = seededWith(resultsOf(3));
      dbModule.keepStatements(false);
      const prepared = jest.spyOn(dbModule.db, 'prepare');
      try {
        await extractStructuredResults(runId, companyId, { sliceMs: 0 });
        const sql = prepared.mock.calls.map(([text]) => text.replaceAll(/\s+/g, ' ').trim());
        expect(sql.filter((text) => text.startsWith('INSERT INTO run_requests'))).toHaveLength(1);
        expect(sql.filter((text) => /^UPDATE run_requests\b/.test(text))).toEqual([]);
        expect(sql.filter((text) => text.startsWith('UPDATE run_suites'))).toHaveLength(1);
      } finally {
        prepared.mockRestore();
        dbModule.keepStatements(true);
      }
    });

    test('what the answer says of the provider\'s support is in the row too', async () => {
      const results = resultsOf(5);
      results[0].name = '07. GET Zones';          // an optional read, refused
      results[0].response.status = 405;
      results[1].response.status = 500;           // any other request: an error of the provider
      results[2].response.status = '0';           // a text that is no status
      results[3].testResults = [{ description: 'a', status: 'pass' }, { description: 'b', status: 'fail' }];
      results[4].testResults = [{ description: 'a', status: 'pass' }];
      const runId = seededWith(results);
      await extractStructuredResults(runId, companyId, { sliceMs: 0 });
      const rows = storedRows(runId).requests;
      const of = (n) => rows.find((r) => r.http_url.endsWith(`/things/${n}`));
      expect([0, 1, 2, 3, 4].map((n) => [of(n).http_status, of(n).vendor_capability])).toEqual([
        [405, 'NOT_IMPLEMENTED'], [500, 'ERROR'], [null, null], [200, 'PARTIAL'], [200, 'IMPLEMENTED'],
      ]);
    });

    test('the totals of a request are those of its checks: none, all passed, some failed', async () => {
      const results = resultsOf(3);
      results[0].testResults = [];
      results[1].testResults = [{ description: 'a', status: 'pass' }, { description: 'b', passed: true }];
      results[1].assertionResults = [{ lhsExpr: 'res.status', operator: 'eq', rhsExpr: '200', status: 'pass' }];
      results[2].testResults = [{ description: 'c', status: 'fail', error: 'no' }, { description: 'd', status: 'pass' }];
      results[2].preRequestTestResults = [{ description: 'e', status: 'fail' }];
      results[2].postResponseTestResults = [{ description: 'f', status: 'pass' }];
      const runId = seededWith(results);
      await extractStructuredResults(runId, companyId, { sliceMs: 0 });
      const rows = storedRows(runId);
      const of = (n) => rows.requests.find((r) => r.http_url.endsWith(`/things/${n}`));
      const pick = ({ total, passed, failed, result }) => ({ total, passed, failed, result });
      expect(pick(of(0))).toEqual({ total: 0, passed: 0, failed: 0, result: 'SKIP' });
      expect(pick(of(1))).toEqual({ total: 3, passed: 3, failed: 0, result: 'PASS' });
      expect(pick(of(2))).toEqual({ total: 4, passed: 2, failed: 2, result: 'FAIL' });
      // Each row's totals are the count of its own stored checks.
      for (const request of rows.requests) {
        const own = rows.checks.filter((c) => c.request_name === request.request_name);
        expect([request.total, request.passed, request.failed]).toEqual([own.length, own.filter((c) => c.passed === 1).length, own.filter((c) => c.passed === 0).length]);
      }
      // And the suites' are the sums of their requests'.
      for (const suite of rows.suites) {
        const own = rows.requests.filter((r) => r.suite_name === suite.suite_name);
        const sum = (key) => own.reduce((n, r) => n + r[key], 0);
        expect([suite.total, suite.passed, suite.failed]).toEqual([sum('total'), sum('passed'), sum('failed')]);
      }
    });
  });

  test('the same rows whatever the slices: one step each, or all in one', async () => {
    const results = resultsWithBigRequest(25);
    const sliced = seededWith(results);
    const whole = seededWith(results);
    await extractStructuredResults(sliced, companyId, { sliceMs: 0 });
    let blocks = 0;
    await extractStructuredResults(whole, companyId, { sliceMs: 60000, timeSlice: (fn) => { blocks++; return fn(); } });
    expect(blocks).toBe(1);
    expect(storedRows(sliced)).toEqual(storedRows(whole));
    expect(storedRows(sliced).checks).toHaveLength(25 + 3 * 2);
  });

  test('a slice that fails in the middle of a request\'s checks removes everything', async () => {
    const runId = seededWith(resultsWithBigRequest(30));
    let blocks = 0;
    const failing = (fn) => {
      blocks++;
      if (blocks === 10) throw new Error('slice failed');
      return fn();
    };
    await expect(extractStructuredResults(runId, companyId, { sliceMs: 0, timeSlice: failing })).rejects.toThrow('slice failed');
    for (const table of ['run_suites', 'run_requests', 'run_assertions']) expect(countOf(table, runId)).toBe(0);
  });
});

describe('runWorkClock(): the slices\' time, observed once (#1214)', () => {
  async function countAndSum() {
    const json = await metrics.runWork.get();
    const of = (name) => json.values.find((v) => v.metricName === name && v.labels.work === 'results_store')?.value || 0;
    return { count: of('oscar_run_work_seconds_count'), sum: of('oscar_run_work_seconds_sum') };
  }

  test('time() gives each slice\'s result, done() observes their sum once, a failed slice counted too', async () => {
    const before = await countAndSum();
    const clock = metrics.runWorkClock('results_store');
    expect(clock.time(() => 'first')).toBe('first');
    expect(() => clock.time(() => { const end = Date.now() + 5; while (Date.now() < end) { /* busy */ } throw new Error('x'); })).toThrow('x');
    clock.done();
    const after = await countAndSum();
    expect(after.count).toBe(before.count + 1);
    expect(after.sum - before.sum).toBeGreaterThanOrEqual(0.004);
  });
});
