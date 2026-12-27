// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * run-detail-kept-parts.test.js — the parts of a run's result that were read
 * from its detail, and are kept on their own since #1243.
 *
 *  - What an answer said was wrong (its problem's code, title and detail) is
 *    written beside the request when a run's results are stored, and by the
 *    pass for a run stored before: both write the same, and a reader gets
 *    from it what it got from the answer's body.
 *  - The rows of a log that hold a warning line are read with the warning
 *    lines kept on their own, a row of both given once.
 *  - What is kept in memory of one run is forgotten for that run alone.
 *
 * That the reports read the same before and after the pass is
 * run-detail-result-kept.test.js; the pass itself is
 * tests/unit/run-detail-retention.test.js.
 */

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const store = require('../../src/db/db');
const { run, get, all, colEncrypt, colDecrypt } = store;
const { encryptToFile } = require('../../src/utils/at-rest');
const { extractStructuredResults } = require('../../src/reports/structureResults');
const { problemOf } = require('../../src/utils/findingSuggestions');
const { keptProblemOf, problemFromKept } = require('../../src/utils/requestProblem');
const W = require('../../src/api/helpers/runWarnings');
const R = require('../../src/worker/runDetailRetention');
const { createSizedCache } = require('../../src/utils/sizedCache');

const ARTIFACTS = path.resolve(__dirname, '../../data/artifacts');
const companyId = randomUUID();
const userId = randomUUID();
const made = [];
const noPause = () => Promise.resolve();
const far = () => R.cutoffOf(R.DEFAULT_DAYS, Date.now());

beforeAll(() => {
  run("INSERT INTO companies (id, name, slug) VALUES (?, 'Kept Parts Co', ?)", [companyId, `kept-parts-${companyId.slice(0, 8)}`]);
  run("INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, 'x', 'test_manager')",
    [userId, companyId, `tm-${userId.slice(0, 8)}@kept-parts.example`]);
});

afterAll(() => {
  for (const id of made) {
    run('DELETE FROM runs WHERE id = ?', [id]);
    fs.rmSync(path.join(ARTIFACTS, id), { recursive: true, force: true });
  }
});

// What a reader takes of a problem: its three members, each null when it has no text.
const asRead = (problem) => ({ code: problem?.code || null, title: problem?.title || null, detail: problem?.detail || null });

// Answers of every kind the readers tell apart.
const ANSWERS = {
  'a problem with a code':        { code: 'urn:uic:osdm:problem:OFFER_NOT_FOUND', title: 'Offer not found', detail: 'The offer 123 is not known' },
  'a problem with a type':        { type: 'https://osdm.io/problems/TRIP_NOT_FOUND', title: 'No trip' },
  'a code and no text':           { code: 'NOT_IMPLEMENTED' },
  'the first of problems[]':      { problems: [{ code: 'PRICE_CHANGED', detail: 'The price is no longer the one offered' }, { code: 'SECOND' }] },
  'problems[] without a code':    { problems: [{ title: 'Something is wrong' }] },
  'problems[] with nothing':      { problems: [{}] },
  'no problem at all':            { offers: [{ id: 1 }] },
  'a list':                       [{ code: 'IN_A_LIST' }],
  'a long code and long texts':   { code: `P${'x'.repeat(500)}`, title: 't'.repeat(500), detail: 'd'.repeat(500) },
  'texts of several scripts':     { code: 'ÜBER:Zürich→Genève', title: 'Zürich → "Genève" 日本 🚆', detail: 'line one\nline two\t\\ end' },
  'a code that is not well formed': { code: `BROKEN_\ud83d_HALF`, title: `half \ud83d here`, detail: 'a\u0000b' },
  'a title that is not text':     { code: 'ODD', title: 42, detail: { nested: true } },
  'an empty code':                { code: '', type: '', title: 'never read' },
};

describe('what an answer said was wrong, kept in two values', () => {
  test.each(Object.entries(ANSWERS))('%s: read back from the two values as from the body', (_name, answer) => {
    const body = JSON.stringify(answer);
    const kept = keptProblemOf(body);
    expect(typeof kept.code).toBe('string');
    expect(kept.code.length).toBeLessThanOrEqual(300);
    expect(asRead(problemFromKept(kept.code, kept.text))).toEqual(asRead(problemOf(body)));
    // And through the database, the text encrypted as a body is.
    const back = get('SELECT ? AS code, ? AS text', [kept.code, colEncrypt(kept.text)]);
    expect(asRead(problemFromKept(back.code, colDecrypt(back.text)))).toEqual(asRead(problemOf(body)));
  });

  test('nothing to keep: an empty code and no text, and nothing read back', () => {
    for (const body of ['', 'not JSON', '<html>502</html>', '{"cut":', 'null', '42', '[]', '{}', null, undefined]) {
      expect([body, keptProblemOf(body)]).toEqual([body, { code: '', text: null }]);
    }
    expect(problemFromKept('', null)).toBeNull();
    expect(problemFromKept(null, null)).toBeNull();
    expect(problemFromKept('', '{"title":null,"detail":null}')).toBeNull();
  });

  test('the code is kept whole and in clear, the texts as JSON', () => {
    expect(keptProblemOf(JSON.stringify(ANSWERS['a problem with a code']))).toEqual(
      { code: 'OFFER_NOT_FOUND', text: '{"title":"Offer not found","detail":"The offer 123 is not known"}' });
    expect(keptProblemOf('{"code":"NOT_IMPLEMENTED"}')).toEqual({ code: 'NOT_IMPLEMENTED', text: null });
    expect(problemFromKept('NOT_IMPLEMENTED', null)).toEqual({ code: 'NOT_IMPLEMENTED', title: null, detail: null });
    expect(problemFromKept('', '{"title":"Something is wrong","detail":null}')).toEqual({ code: null, title: 'Something is wrong', detail: null });
  });

  test('a text that cannot be read gives the code alone', () => {
    expect(problemFromKept('X', 'not JSON')).toEqual({ code: 'X', title: null, detail: null });
    expect(problemFromKept('X', '{"title":7,"detail":["a"]}')).toEqual({ code: 'X', title: null, detail: null });
    // A value that could not be decrypted comes back null.
    expect(problemFromKept('X', null)).toEqual({ code: 'X', title: null, detail: null });
  });
});

describe('written when a run is stored, and by the pass for a run stored before: the same', () => {
  const names = Object.keys(ANSWERS);
  const entries = () => names.map((name, i) => ({
    test: { filename: `02-Common/${String(i).padStart(2, '0')}. Step.bru` },
    request: { method: 'POST', url: 'https://vendor.example/osdm/offers', headers: { Accept: 'application/json' }, data: { asked: i } },
    response: { status: 400, data: ANSWERS[name], headers: [{ name: 'Content-Type', value: 'application/json' }] },
    runDuration: 0.1,
    name: `${String(i).padStart(2, '0')}. Step`,
    path: `KEPT_SCENARIO/02-Common/${String(i).padStart(2, '0')}. Step`,
    testResults: [{ description: 'Status is 200', status: 'fail', error: 'expected 400 to equal 200' }],
  }));
  const kept = (runId) => all('SELECT request_name, problem_code, problem_text, response_body FROM run_requests WHERE run_id = ? ORDER BY id', [runId])
    .map((row) => ({ name: row.request_name, code: row.problem_code, text: row.problem_text === null ? null : colDecrypt(row.problem_text), body: row.response_body }));
  let runId;

  beforeAll(async () => {
    runId = randomUUID();
    made.push(runId);
    run("INSERT INTO runs (id, company_id, user_id, status, scenario_code, queued_at) VALUES (?, ?, ?, 'RUNNING', 'KEPT_SCENARIO', datetime('now', '-200 days'))", [runId, companyId, userId]);
    fs.mkdirSync(path.join(ARTIFACTS, runId), { recursive: true });
    encryptToFile(JSON.stringify([{ iterationIndex: 0, results: entries(), summary: { totalRequests: names.length } }]), path.join(ARTIFACTS, runId, '.bru_results.json'));
    await extractStructuredResults(runId, companyId, { sliceMs: 0, smallBytes: 0 });
    run("UPDATE runs SET status = 'COMPLETED', completed_at = datetime('now', '-200 days') WHERE id = ?", [runId]);
  });

  test('a stored request has the two values of its stored answer, the text encrypted', () => {
    const rows = kept(runId);
    expect(rows).toHaveLength(names.length);
    for (const row of rows) {
      const fromBody = keptProblemOf(colDecrypt(row.body));
      expect([row.name, row.code, row.text]).toEqual([row.name, fromBody.code, fromBody.text]);
    }
    expect(rows[0]).toMatchObject({ code: 'OFFER_NOT_FOUND', text: '{"title":"Offer not found","detail":"The offer 123 is not known"}' });
    expect(rows[names.indexOf('no problem at all')]).toMatchObject({ code: '', text: null });
    const stored = get('SELECT problem_text FROM run_requests WHERE run_id = ? ORDER BY id LIMIT 1', [runId]).problem_text;
    expect(stored).not.toContain('Offer not found');
    // None is left as "not written yet": the pass has nothing to read of these answers.
    expect(rows.every((row) => row.code !== null)).toBe(true);
  });

  test('the pass writes the same for a run stored before the columns, then the body goes', async () => {
    const storedNow = kept(runId).map(({ name, code, text }) => ({ name, code, text }));
    // The same run as one stored before: nothing beside its requests.
    run('UPDATE run_requests SET problem_code = NULL, problem_text = NULL WHERE run_id = ?', [runId]);
    expect((await R.removeDetailOf(runId, { cutoff: far(), pause: noPause })).state).toBe('removed');
    const after = kept(runId);
    expect(after.map(({ name, code, text }) => ({ name, code, text }))).toEqual(storedNow);
    expect(after.every((row) => row.body === null)).toBe(true);
  });
});

describe('the rows of a log that hold a warning line, with the lines kept on their own', () => {
  const row = (id, more = {}) => ({ id, run_id: 'r', message: `m${id}`, ...more });

  test('two lists sorted by id are one: a row of both is given once, the log\'s', () => {
    const log = [row(1), row(3), row(4, { from: 'log' }), row(9)];
    const own = [row(2), row(4, { from: 'own' }), row(7), row(12)];
    expect(W.unionById(log, own, 100).map((r) => r.id)).toEqual([1, 2, 3, 4, 7, 9, 12]);
    expect(W.unionById(log, own, 100).find((r) => r.id === 4).from).toBe('log');
    expect(W.unionById(log, own, 4).map((r) => r.id)).toEqual([1, 2, 3, 4]);
    expect(W.unionById(log, [], 100)).toEqual(log);
    expect(W.unionById([], own, 100)).toEqual(own);
    expect(W.unionById([], [], 100)).toEqual([]);
    expect(W.unionById(log, own, 0)).toEqual([]);
    expect(W.unionById(own, own, 100)).toEqual(own);
  });

  // A run as the pass meets it: its warning lines in rows of level `warn`,
  // one more in a row logged as an error, and lines that hold none.
  function runWithLog({ marked }) {
    const id = randomUUID();
    made.push(id);
    run(`INSERT INTO runs (id, company_id, user_id, status, scenario_code, queued_at, completed_at, warn_lines_kept)
         VALUES (?, ?, ?, 'COMPLETED', 'LOG_SCENARIO', datetime('now', '-200 days'), datetime('now', '-200 days'), ?)`, [id, companyId, userId, marked ? 1 : 0]);
    const lines = [
      ['info', '[INFO] starts'], ['warn', '[WARNING] first warning'], ['stdout', 'a line of the process'],
      ['error', '[INFO] the step failed\n[WARNING] a warning in a row logged as an error'], ['warn', '[WARNING] second warning'],
      ['info', '[INFO] says [WARNING] in the middle of a line'], ['info', '[INFO] ends'],
    ];
    for (const [level, text] of lines) {
      const stored = colEncrypt(text);
      const event = run('INSERT INTO run_events (run_id, level, message) VALUES (?, ?, ?)', [id, level, stored]).lastInsertRowid;
      if (marked && level === 'warn') run('INSERT INTO run_warning_lines (event_id, run_id, request_name, message) VALUES (?, ?, NULL, ?)', [event, id, stored]);
    }
    return id;
  }
  const warningLinesOf = (rows) => rows.flatMap((r) => colDecrypt(r.message).split('\n').filter((line) => line.startsWith('[WARNING]')).map((line) => [r.id, line]));

  test.each([['marked', true], ['not marked', false]])('a run %s: the same warning lines, under the same ids, before and after its log goes', async (_name, marked) => {
    const id = runWithLog({ marked });
    const before = W.logRowsWithWarningsOf([id], 20000);
    // While the run has its log, these are its log's rows and no other.
    expect(before).toEqual(all('SELECT id, run_id, message FROM run_events WHERE run_id = ? ORDER BY id', [id]));
    expect(warningLinesOf(before).map(([, line]) => line)).toEqual(
      ['[WARNING] first warning', '[WARNING] a warning in a row logged as an error', '[WARNING] second warning']);
    expect((await R.removeDetailOf(id, { cutoff: far(), pause: noPause })).state).toBe('removed');
    const after = W.logRowsWithWarningsOf([id], 20000);
    expect(warningLinesOf(after)).toEqual(warningLinesOf(before));
    // Fewer rows are read for the same lines: those that held none are gone.
    expect(after.length).toBe(3);
    expect(get('SELECT COUNT(*) AS n FROM run_events WHERE run_id = ?', [id]).n).toBe(1);
  });

  test('a read that its limit cuts gives the first rows, in order, as a log read did', () => {
    const a = runWithLog({ marked: true });
    const b = runWithLog({ marked: true });
    const whole = all('SELECT id, run_id, message FROM run_events WHERE run_id IN (?, ?) ORDER BY id', [a, b]);
    for (const limit of [1, 2, 5, 8, 13, 14, 100]) {
      expect(W.logRowsWithWarningsOf([a, b], limit)).toEqual(whole.slice(0, limit));
    }
    expect(W.logRowsWithWarningsOf([], 100)).toEqual([]);
    expect(W.logRowsWithWarningsOf([a, a, b], 100)).toEqual(whole);
  });
});

describe('what is kept in memory of a run', () => {
  test('a sized cache forgets one key, and counts what it then holds', () => {
    const cache = createSizedCache({ maxEntries: 10, maxChars: 8000 });
    cache.set('a', { v: 1 }, 100);
    cache.set('b', { v: 2 }, 200);
    expect(cache.stats()).toEqual({ entries: 2, chars: 300 });
    cache.delete('a');
    expect(cache.get('a')).toBeUndefined();
    expect(cache.get('b')).toEqual({ v: 2 });
    expect(cache.stats()).toEqual({ entries: 1, chars: 200 });
    // A key that is not there, or no longer: nothing moves.
    cache.delete('a');
    cache.delete('never there');
    expect(cache.stats()).toEqual({ entries: 1, chars: 200 });
  });

  test('the counts of a run in the list of runs are forgotten for that run alone', () => {
    const runsRouter = require('../../src/api/routes/runs');
    expect(typeof runsRouter.forgetRunCountsOf).toBe('function');
    expect(typeof runsRouter.forgetRunCounts).toBe('function');
    expect(() => runsRouter.forgetRunCountsOf(randomUUID())).not.toThrow();
  });

  test('the parts of a run a coverage report read are read again once forgotten, the other runs kept', async () => {
    const coverageRuns = require('../../src/api/helpers/coverageRuns');
    const two = [0, 1].map(() => {
      const id = randomUUID();
      made.push(id);
      run(`INSERT INTO runs (id, company_id, user_id, status, scenario_code, queued_at, completed_at)
           VALUES (?, ?, ?, 'COMPLETED', 'PARTS', datetime('now', '-1 day'), datetime('now', '-1 day'))`, [id, companyId, userId]);
      return id;
    });
    coverageRuns.forgetRunParts();
    const first = await coverageRuns.runPartsOf(two);
    expect(coverageRuns.keptRunParts().entries).toBe(2);
    coverageRuns.forgetRunPart(two[0]);
    expect(coverageRuns.keptRunParts().entries).toBe(1);
    // The run forgotten is read from the database again: what it holds now.
    const suite = run('INSERT INTO run_suites (run_id, company_id, scenario_name, suite_name) VALUES (?, ?, ?, ?)', [two[0], companyId, 'PARTS', 's']).lastInsertRowid;
    const req = run("INSERT INTO run_requests (suite_id, run_id, company_id, request_name, http_status) VALUES (?, ?, ?, 'a step', 200)", [suite, two[0], companyId]).lastInsertRowid;
    run(`INSERT INTO run_assertions (request_id, suite_id, run_id, company_id, assertion_key, assertion_name, type, passed)
         VALUES (?, ?, ?, ?, 'k', 'a check', 'test', 1)`, [req, suite, two[0], companyId]);
    run(`INSERT INTO run_assertions (request_id, suite_id, run_id, company_id, assertion_key, assertion_name, type, passed)
         VALUES (?, ?, ?, ?, 'k2', 'a check', 'test', 1)`, [req, suite, two[1], companyId]);
    const after = await coverageRuns.runPartsOf(two);
    expect([first.get(two[0]).total, after.get(two[0]).total]).toEqual([0, 1]);
    // The other run is still the one kept: its new check is not seen.
    expect(after.get(two[1])).toEqual(first.get(two[1]));
    expect(coverageRuns.keptRunParts().entries).toBe(2);
  });
});
