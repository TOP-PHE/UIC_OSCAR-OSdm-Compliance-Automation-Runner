// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * run-detail-result-kept.test.js — a run's result does not move when its
 * detail goes (#1243, worker/runDetailRetention.js).
 *
 * A run's detail (the bodies and headers of its requests and answers, its
 * log, its report files) is kept for a time; its result is kept without a
 * limit. Several reports compute a result from the detail: the problem code
 * of an error answer (coverage points, the grouping of failures, finding
 * suggestions), the warning lines (coverage, known deviations, simulated
 * errors, the fault detection), the offer request option report (log lines).
 *
 * The promise held here: every such report is read, the pass removes the
 * detail of the runs, every report is read again from the database (nothing
 * kept in memory), and the two readings are equal. The runs are of every
 * kind the readers tell apart: marked and not (warning lines kept on their
 * own or only in the log), an error answer with a problem, one whose body is
 * not JSON, one that cannot be decrypted, a warning line in a log row of
 * another level, a known deviation, an offer option report, a simulated
 * fault, and one run too recent to be taken.
 */

process.env.JWT_SECRET = 'test-jwt-secret-for-run-detail-result';

const fs      = require('node:fs');
const path    = require('node:path');
const express = require('express');
const jwt     = require('jsonwebtoken');
const request = require('supertest');
const { randomUUID: uuidv4 } = require('node:crypto');
const store = require('../../src/db/db');
const { run, get, all, colEncrypt, colDecrypt } = store;
const { writeDatafile } = require('../../src/utils/datafileWrite');
const { encryptToFile } = require('../../src/utils/at-rest');
const R = require('../../src/worker/runDetailRetention');
const coverageRuns = require('../../src/api/helpers/coverageRuns');
const runDetail = require('../../src/api/helpers/runDetail');
const { failuresOfBatch, warningsOfBatch } = require('../../src/api/helpers/batchFailures');
const { warningRowsOf, warningRowsOfBatch, logRowsWithWarningsOf } = require('../../src/api/helpers/runWarnings');
const { offerOptionReportsOf } = require('../../src/api/helpers/offerOptionReports');
const { knownDeviationLine } = require('../../src/utils/coveragePoints');
const { keptProblemOf } = require('../../src/utils/requestProblem');
const { reportLines } = require(path.resolve(__dirname, '../../../Bruno_Collection/library-bruno/offerOptions.js'));

const app = express();
app.use(express.json());
app.use('/v1/company', require('../../src/api/routes/company-coverage'));
app.use('/v1/company', require('../../src/api/routes/company-coverage-reports'));
app.use('/v1/company', require('../../src/api/routes/company-finding-suggestions'));
app.use('/v1/company', require('../../src/api/routes/company-ai-analysis-results'));
const runsRouter = require('../../src/api/routes/runs');
app.use('/v1/runs', runsRouter);
app.use('/v1/reports', require('../../src/api/routes/reports'));

const simulator = require(path.resolve(__dirname, '../../../Bruno_Collection/data_base/simulator_datafile.json'));
const replay = require('../helpers/fault-replay.json');
const FAULT = 'SIM_FAULT_BOOKING_CURRENCY_CHANGED_38';
const ARTIFACTS = path.resolve(__dirname, '..', '..', 'data', 'artifacts');

const tag = uuidv4().slice(0, 8);
const ids = { C: uuidv4(), TM: uuidv4() };
const TM = { email: `tm-${tag}@detail-kept.example`, role: 'test_manager' };
const auth = () => ({ Authorization: `Bearer ${jwt.sign({ sub: ids.TM, email: TM.email, companyId: ids.C, role: TM.role }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' })}` });
const BATCH = `batch-${tag}`;
const OLD = "datetime('now', '-120 days')";
const RECENT = "datetime('now', '-1 hour')";

const base = { scenarioType: 'SALE', tripRequirementId: 1, passengersListId: 1 };
const SCENARIOS = [
  { code: 'OTST_SALE_ONE_WAY', ...base },
  { code: 'OTST_SALE_RETURN', ...base },
  { code: 'OTST_SALE_REFUSED', ...base },
  { code: 'OTST_SALE_HTML_ERROR', ...base },
  { code: 'OTST_SALE_DAMAGED', ...base },
  { code: 'OTST_SALE_RECENT', ...base },
  { code: 'OTST_SALE_STORED_NOW', ...base },
  { code: 'NHF_SALE_UNKNOWN_PLACE', ...base },
  { code: 'SIM_WRONG_FARE_UNKNOWN_CLUSTER_38', ...base },
  { ...simulator.scenarios.find((s) => s.code === FAULT), tripRequirementId: 1, passengersListId: 1 },
];

// A stored value that reads as encrypted and cannot be decrypted.
const damaged = () => { const stored = colEncrypt('damaged body'); return `${stored.slice(0, -6)}AAAAAA`; };
const problem = (code, title, detail) => JSON.stringify({ code, title, detail });

const made = [];

/**
 * A finished run. `steps`: [{ name, status, body (the answer as text, or
 * { stored } for a value as stored), failed: [check names], passed: n }];
 * `log`: [{ level, text, category, request }]; `marked`: its warning lines
 * are kept on their own, as the runner does since 1.11.571.
 */
function addRun(code, { steps, log = [], marked = true, when = OLD, status, problemKept = false } = {}) {
  const id = uuidv4();
  made.push(id);
  const anyFailed = steps.some((s) => (s.failed || []).length > 0);
  run(`INSERT INTO runs (id, company_id, user_id, status, batch_id, scenario_code, queued_at, started_at, completed_at, warn_lines_kept)
       VALUES (?, ?, ?, ?, ?, ?, ${when}, ${when}, ${when}, ?)`, [id, ids.C, ids.TM, status || (anyFailed ? 'FAILED' : 'COMPLETED'), BATCH, code, marked ? 1 : 0]);
  const suite = run('INSERT INTO run_suites (run_id, company_id, scenario_name, suite_name) VALUES (?, ?, ?, ?)', [id, ids.C, code, '02-Common Requests']).lastInsertRowid;
  for (const step of steps) {
    const stored = step.body?.stored ?? (step.body === undefined ? colEncrypt('{"ok":true}') : colEncrypt(step.body));
    const failed = step.failed || [];
    const passed = step.passed ?? 2;
    const req = run(`INSERT INTO run_requests (suite_id, run_id, company_id, request_name, http_method, http_url, http_status, result, total, passed, failed,
                       request_body, request_headers, response_body, response_headers)
                     VALUES (?, ?, ?, ?, 'POST', 'https://provider.example/offers', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [suite, id, ids.C, step.name, step.status ?? 200, failed.length ? 'FAIL' : 'PASS', failed.length + passed, passed, failed.length,
      colEncrypt('{"asked":"something"}'), colEncrypt('{"content-type":"application/json"}'), stored, colEncrypt('{"x-trace":"1"}')]).lastInsertRowid;
    // A run stored since 1.11.684 has what its answer said was wrong beside the request.
    if (problemKept) {
      const kept = keptProblemOf(step.body ?? '{"ok":true}');
      run('UPDATE run_requests SET problem_code = ?, problem_text = ? WHERE id = ?', [kept.code, colEncrypt(kept.text), req]);
    }
    failed.forEach((check, i) => run(`INSERT INTO run_assertions (request_id, suite_id, run_id, company_id, assertion_key, assertion_name, type, category, severity, passed, error_msg)
      VALUES (?, ?, ?, ?, ?, ?, 'test', 'price', 'major', 0, ?)`, [req, suite, id, ids.C, `${step.name}|${check}`, check, `${check}: expected 1 to equal 2 (${i})`]));
    for (let i = 0; i < passed; i += 1) {
      run(`INSERT INTO run_assertions (request_id, suite_id, run_id, company_id, assertion_key, assertion_name, type, passed)
        VALUES (?, ?, ?, ?, ?, ?, 'test', 1)`, [req, suite, id, ids.C, `${step.name}|ok ${i}`, `a check that passed ${i}`]);
    }
  }
  for (const line of log) {
    const text = colEncrypt(line.text);
    const event = run('INSERT INTO run_events (run_id, level, message, category, suite_name, request_name) VALUES (?, ?, ?, ?, ?, ?)',
      [id, line.level, text, line.category || null, '02-Common Requests', line.request || null]).lastInsertRowid;
    // The log's writer keeps a marked run's warning rows a second time.
    if (marked && line.level === 'warn') {
      run('INSERT INTO run_warning_lines (event_id, run_id, request_name, message) VALUES (?, ?, ?, ?)', [event, id, line.request || null, text]);
    }
  }
  // Its two report files, and their rows.
  const dir = path.join(ARTIFACTS, id);
  fs.mkdirSync(dir, { recursive: true });
  encryptToFile('<html><body>report</body></html>', path.join(dir, 'report.html'));
  encryptToFile(JSON.stringify([{ results: [] }]), path.join(dir, '.bru_results.json'));
  run("INSERT INTO run_artifacts (id, run_id, type, filename, path) VALUES (?, ?, 'html_report', 'report.html', ?)", [uuidv4(), id, path.join(dir, 'report.html')]);
  run("INSERT INTO run_artifacts (id, run_id, type, filename, path) VALUES (?, ?, 'json_results', '.bru_results.json', ?)", [uuidv4(), id, path.join(dir, '.bru_results.json')]);
  return id;
}

const info = (text, extra = {}) => ({ level: 'info', text, ...extra });
const warn = (text, extra = {}) => ({ level: 'warn', text, ...extra });

const OFFER_REPORT = {
  version: '3.8.0', budget: 30, used: 4, seed: 7,
  mandatory: { ok: true, message: '3 offer(s)' },
  options: [
    { option: 'embed', group: 'g', result: 'honoured', status: 200, value: 'TRIPS', source: 'declared', declared: true },
    { option: 'promotionCodes', group: 'g', result: 'refused', status: 400, message: 'HTTP 400, refused', declared: false },
  ],
  combinations: [{ options: ['embed', 'promotionCodes'], status: 200, result: 'honoured', message: '2 offer(s)' }],
  all: null,
};

const runIds = {};

beforeAll(async () => {
  run("INSERT INTO companies (id, name, slug) VALUES (?, 'Detail Kept Co', ?)", [ids.C, `detail-kept-${tag}`]);
  run("INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, 'x', ?)", [ids.TM, ids.C, TM.email, TM.role]);
  await writeDatafile({ id: ids.C, slug: `detail-kept-${tag}` }, {
    scenariosToRun: SCENARIOS.map((s) => s.code), scenarios: SCENARIOS,
    tripRequirements: [{ id: 1, tripType: 'SEARCH', trip: { origin: 'urn:a', destination: 'urn:b' } }],
    passengersList: [{ id: 1, passengers: [{ type: 'PERSON' }] }],
  });
  run('INSERT INTO test_frameworks (id, company_id, config) VALUES (?, ?, ?)', [uuidv4(), ids.C, colEncrypt(JSON.stringify({ salesFlows: ['SALE'] }))]);

  // Every check passes; an offer request option report in its log; marked.
  runIds.oneWay = addRun('OTST_SALE_ONE_WAY', {
    steps: [{ name: '01. POST Get Offer' }, { name: '02. POST Create Booking' }],
    log: [
      info('[INFO] offers read', { request: '01. POST Get Offer' }),
      ...reportLines(OFFER_REPORT).map((text) => info(text, { category: 'offer_options', request: '01. POST Get Offer' })),
      warn('[WARNING] the answer names no currency', { request: '01. POST Get Offer' }),
      warn('[INFO] two lines in one row\n[WARNING] the second line of a row is a warning too', { request: '02. POST Create Booking' }),
    ],
  });
  // An error answer with a problem, failed checks on it; not marked (its
  // warning lines are in its log only); a known deviation.
  runIds.return = addRun('OTST_SALE_RETURN', {
    marked: false,
    steps: [
      { name: '01. POST Get Offer' },
      { name: '02. POST Create Booking', status: 400, body: problem('urn:uic:osdm:problem:OFFER_NOT_FOUND', 'Offer not found', 'The offer 123 is not known'),
        failed: ['Status is 200', 'A booking is returned'] },
      { name: '11. GET Booking', status: 501, body: problem('NOT_IMPLEMENTED', 'Not implemented', '') },
    ],
    log: [
      warn('[WARNING] ❌ Status is 200: expected 400 to equal 200', { request: '02. POST Create Booking' }),
      warn(knownDeviationLine({ step: '11. GET Booking', status: 501, note: 'the read is not built yet' }), { request: '11. GET Booking' }),
      info('[INFO] nothing to see'),
      warn('[WARNING] the booking names no expiry', { request: '02. POST Create Booking' }),
    ],
  });
  // The same failure in another run: one group of failures, two runs.
  runIds.refused = addRun('OTST_SALE_REFUSED', {
    steps: [{ name: '02. POST Create Booking', status: 400, body: JSON.stringify({ type: 'https://osdm.io/problems/OFFER_NOT_FOUND', title: 'Offer not found' }), failed: ['Status is 200'] }],
    log: [warn('[WARNING] ❌ Status is 200: expected 400 to equal 200', { request: '02. POST Create Booking' })],
  });
  // An error answer that is not a problem, and one that cannot be read.
  runIds.html = addRun('OTST_SALE_HTML_ERROR', {
    steps: [{ name: '01. POST Get Offer', status: 502, body: '<html><body>Bad gateway</body></html>', failed: ['Status is 200'] }],
  });
  runIds.damaged = addRun('OTST_SALE_DAMAGED', {
    marked: false,
    steps: [{ name: '01. POST Get Offer', status: 500, body: { stored: damaged() }, failed: ['Status is 200'] }],
  });
  // A refusal that is expected, with its problem code.
  runIds.nhf = addRun('NHF_SALE_UNKNOWN_PLACE', {
    steps: [{ name: '01. POST Get Offer', status: 400, body: problem('PLACE_UNKNOWN', 'Unknown place', 'urn:x is not a place') }],
    log: [warn('[WARNING] Negative offer request [origin]: the refusal names no OSDM problem code (Problem.code) — OSDM announces it as mandatory.', { request: '01. POST Get Offer' })],
  });
  // The simulator's deliberate errors: one seen by a warning only, one fault
  // whose warning lines are in rows of another level.
  runIds.wrong = addRun('SIM_WRONG_FARE_UNKNOWN_CLUSTER_38', {
    marked: false,
    steps: [{ name: '01. POST Get Offer' }],
    log: [info('[INFO] offers read'), warn('[WARNING] [fares O10] CLUSTERING: the reference cluster is one of BUSINESS, FULL_FLEX, SEMI_FLEX, NON_FLEX, PROMO — reference clusters outside the list')],
  });
  const faultSteps = new Map();
  for (const [step, check] of replay[FAULT].failures) faultSteps.set(step, [...(faultSteps.get(step) || []), check]);
  runIds.fault = addRun(FAULT, {
    steps: [...faultSteps].map(([name, failed]) => ({ name, failed })),
    log: [
      // Rows logged as plain output and as an error hold warning lines too.
      { level: 'stdout', text: `[INFO] sweep\n${replay[FAULT].warnings.join('\n')}` },
      { level: 'error', text: '[WARNING] the price changed between the offer and the booking\n[ERROR] and the run went on' },
      warn('[WARNING] a warning row of the fault run'),
    ],
  });
  // A run stored now: what its answers said was wrong is beside its requests already.
  runIds.storedNow = addRun('OTST_SALE_STORED_NOW', {
    problemKept: true,
    steps: [
      { name: '01. POST Get Offer' },
      { name: '02. POST Create Booking', status: 409, body: problem('BOOKING_CONFLICT', 'Conflict', 'The offer was booked already'), failed: ['Status is 200'] },
    ],
    log: [warn('[WARNING] ❌ Status is 200: expected 409 to equal 200', { request: '02. POST Create Booking' })],
  });
  // Too recent to be taken: keeps its detail.
  runIds.recent = addRun('OTST_SALE_RECENT', {
    when: RECENT,
    steps: [{ name: '01. POST Get Offer', status: 400, body: problem('RECENT_PROBLEM', 'Recent', 'still here'), failed: ['Status is 200'] }],
    log: [warn('[WARNING] a recent warning'), info('[INFO] a recent line')],
  });
});

afterAll(() => {
  const row = get('SELECT datafile_path FROM companies WHERE id = ?', [ids.C]);
  if (row?.datafile_path) fs.rmSync(row.datafile_path, { force: true });
  for (const id of made) fs.rmSync(path.join(ARTIFACTS, id), { recursive: true, force: true });
  run('DELETE FROM auth_events WHERE company_id = ?', [ids.C]);
  run('DELETE FROM companies WHERE id = ?', [ids.C]);
  run('DELETE FROM users WHERE id = ?', [ids.TM]);
});

// What is kept in memory of a finished run: a reading after this one is made
// from the database.
function forgetEverything() {
  coverageRuns.forgetRunParts();
  runDetail.forgetDetails();
  runsRouter.forgetRunCounts();
}

const opened = (rows) => rows.map((row) => ({ ...row, message: colDecrypt(row.message) }));
const ok = (res) => { expect([res.status, res.body?.detail]).toEqual([200, undefined]); return res.body; };

// A suggestion without what a second analysis renews (its id, its dates).
const suggestionOf = ({ id: _id, createdAt: _c, updatedAt: _u, ...rest }) => rest;

/** Every report that computes a result from the runs, read from the database. */
async function readEverything() {
  forgetEverything();
  const everyRun = Object.values(runIds);
  const out = {};
  out.coverage = ok(await request(app).get('/v1/company/coverage?days=3650').set(auth()));
  out.trendsSummary = ok(await request(app).get('/v1/reports/trends/summary').set(auth()));
  out.trend = ok(await request(app).get('/v1/reports/trends').query({ assertion_key: '02. POST Create Booking|Status is 200' }).set(auth()));
  // The finding suggestions of the batch, analysed anew.
  run('DELETE FROM finding_suggestion WHERE company_id = ?', [ids.C]);
  out.analysed = ok(await request(app).post('/v1/company/findings/suggestions/analyse').set(auth()).send({ batchId: BATCH }));
  const suggestions = ok(await request(app).get('/v1/company/findings/suggestions').set(auth()));
  out.suggestions = { ...suggestions, drafts: suggestions.drafts.map(suggestionOf), oscarIssues: suggestions.oscarIssues.map(suggestionOf) };
  // The Report Builder's report, without what shows the detail (its log
  // lines) and without the moment it was made.
  const { events: _events, detail_removed: _gone, generated_at: _at, ...configured } = ok(
    await request(app).post('/v1/reports/configured').set(auth()).send({ run_ids: everyRun }));
  out.configured = configured;
  out.offerOptions = offerOptionReportsOf(everyRun);
  out.faultDetection = ok(await request(app).get('/v1/company/ai-analysis/fault-detection').query({ batch: BATCH }).set(auth()));
  // What the AI analysis and the suggestions read of the batch.
  out.failures = failuresOfBatch(ids.C, BATCH);
  out.warnings = warningsOfBatch(ids.C, BATCH);
  // The warning rows, by run and by batch, and the rows the fault detection reads.
  out.warningRows = opened(warningRowsOf(everyRun, 20000));
  out.warningRowsOfBatch = opened(warningRowsOfBatch(ids.C, BATCH, ['COMPLETED', 'FAILED'], 20000));
  out.linesWithWarnings = opened(logRowsWithWarningsOf(everyRun, 20000))
    .flatMap((row) => String(row.message).split('\n').filter((l) => l.trimStart().startsWith('[WARNING]')).map((l) => [row.id, row.run_id, l]));
  // A run's detail through the Company API, and its checks.
  out.details = {};
  out.checks = {};
  for (const [name, id] of Object.entries(runIds)) {
    out.details[name] = structuredClone(runDetail.detailOf(get('SELECT id, status FROM runs WHERE id = ?', [id])));
    out.checks[name] = ok(await request(app).get(`/v1/runs/${id}/assertions`).set(auth()));
  }
  return out;
}

const pauseNothing = () => Promise.resolve();

describe('the result of a run after its detail is gone', () => {
  let before;
  let report;

  test('the readings are made of something, and two readings are equal', async () => {
    before = await readEverything();
    expect(await readEverything()).toEqual(before);
    // What the comparison below stands on: each reading holds what its reader computes from the detail.
    expect(before.failures.map((f) => f.problemCode)).toEqual(expect.arrayContaining(['OFFER_NOT_FOUND', 'BOOKING_CONFLICT']));
    expect(before.failures.find((f) => f.problemCode === 'OFFER_NOT_FOUND')).toMatchObject({ problemTitle: 'Offer not found' });
    expect(before.suggestions.drafts.length).toBeGreaterThan(0);
    expect(before.offerOptions).toHaveLength(1);
    expect(before.offerOptions[0].report.options.map((o) => o.option)).toEqual(['embed', 'promotionCodes']);
    expect(before.faultDetection.summary.detected).toBeGreaterThan(0);
    expect(before.details.return.deviations).toEqual([{ step: '11. GET Booking', status: 501, note: 'the read is not built yet' }]);
    expect(before.details.return.failures[0].problem_code).toBe('OFFER_NOT_FOUND');
    expect(before.warnings.warnings.length).toBeGreaterThan(5);
    expect(before.linesWithWarnings.some(([, runId, line]) => runId === runIds.fault && line.includes('the price changed'))).toBe(true);
    expect(before.coverage.byCapability.simulatedErrors.summary).toMatchObject({ total: 2, detected: 2 });
    expect(before.trendsSummary.top_failures.length).toBeGreaterThan(0);
  });

  test('a published report is compared with the one shared before', async () => {
    const first = (await request(app).post('/v1/company/coverage/reports').set(auth()).send({ days: 3650 })).body;
    expect((await request(app).post(`/v1/company/coverage/reports/${first.id}/share`).set(auth())).status).toBe(200);
    // Sharing a report shares its runs with the certifier: they keep their
    // detail while they are shared, so the Test Manager's unsharing comes
    // first here.
    expect(get('SELECT COUNT(*) AS n FROM runs WHERE company_id = ? AND shared_with_certifier_at IS NOT NULL', [ids.C]).n).toBeGreaterThan(0);
    const kept = await R.pass({ pause: pauseNothing });
    expect(kept.removed).toBeLessThan(Object.keys(runIds).length - 1);
    run('UPDATE runs SET shared_with_certifier_at = NULL, shared_with_certifier_by = NULL WHERE company_id = ?', [ids.C]);
    // A failure fixed since: the comparison has something to say.
    run("UPDATE run_assertions SET passed = 1 WHERE run_id = ? AND assertion_name = 'A booking is returned'", [runIds.return]);
    forgetEverything();
    const second = (await request(app).post('/v1/company/coverage/reports').set(auth()).send({ days: 3650 })).body;
    report = { first, second, comparison: ok(await request(app).get(`/v1/company/coverage/reports/${second.id}`).set(auth())).comparison };
    expect(report.comparison.previous.id).toBe(first.id);
    run("UPDATE run_assertions SET passed = 0 WHERE run_id = ? AND assertion_name = 'A booking is returned'", [runIds.return]);
    before = await readEverything();
  });

  test('the pass removes the detail of every run old enough, and of no other', async () => {
    const done = await R.pass({ pause: pauseNothing });
    expect(done).toMatchObject({ left: 0, stopped: null, waiting: 0 });
    const old = Object.entries(runIds).filter(([name]) => name !== 'recent').map(([, id]) => id);
    for (const id of old) {
      expect(get('SELECT detail_removed_at IS NOT NULL AS gone, warn_lines_kept FROM runs WHERE id = ?', [id])).toEqual({ gone: 1, warn_lines_kept: 1 });
      expect(all(`SELECT id FROM run_requests WHERE run_id = ?
                   AND (request_body IS NOT NULL OR response_body IS NOT NULL OR request_headers IS NOT NULL OR response_headers IS NOT NULL OR problem_code IS NULL)`, [id])).toEqual([]);
      expect(all('SELECT id FROM run_artifacts WHERE run_id = ?', [id])).toEqual([]);
      expect(fs.existsSync(path.join(ARTIFACTS, id))).toBe(false);
    }
    // What is left of the logs: the offer option report, and the rows of
    // another level that hold a warning line.
    const left = all(`SELECT run_id, level, category FROM run_events WHERE run_id IN (${old.map(() => '?').join(',')}) ORDER BY id`, old);
    expect(left.filter((row) => row.category !== 'offer_options')).toEqual([
      { run_id: runIds.fault, level: 'stdout', category: null },
      { run_id: runIds.fault, level: 'error', category: null },
    ]);
    expect(left.filter((row) => row.category === 'offer_options')).toHaveLength(reportLines(OFFER_REPORT).length);
    // The recent run has everything.
    expect(get('SELECT detail_removed_at FROM runs WHERE id = ?', [runIds.recent]).detail_removed_at).toBeNull();
    expect(all('SELECT id FROM run_events WHERE run_id = ?', [runIds.recent])).toHaveLength(2);
    expect(all('SELECT id FROM run_artifacts WHERE run_id = ?', [runIds.recent])).toHaveLength(2);
    expect(get('SELECT response_body IS NOT NULL AS body, problem_code FROM run_requests WHERE run_id = ?', [runIds.recent])).toEqual({ body: 1, problem_code: null });
  });

  test('every report reads as before', async () => {
    const after = await readEverything();
    for (const key of Object.keys(before)) expect([key, after[key]]).toEqual([key, before[key]]);
    expect(after).toEqual(before);
  });

  test('a report published now compares with the one shared as the one published before did', async () => {
    run("UPDATE run_assertions SET passed = 1 WHERE run_id = ? AND assertion_name = 'A booking is returned'", [runIds.return]);
    forgetEverything();
    const third = (await request(app).post('/v1/company/coverage/reports').set(auth()).send({ days: 3650 })).body;
    const now = ok(await request(app).get(`/v1/company/coverage/reports/${third.id}`).set(auth()));
    expect(now.comparison).toEqual(report.comparison);
    expect(now.comparison.counts.fixed + now.comparison.counts.still + now.comparison.counts.new + now.comparison.counts.notRetested).toBeGreaterThan(0);
    expect(third.summary).toEqual(report.second.summary);
  });
});
