// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * run-detail-gone-answers.test.js — what each route that shows a run's
 * detail answers once that detail is no longer kept (#1243).
 *
 * A run's detail (the bodies and headers of its requests and answers, its
 * log, its report files) is kept for a time; the pass of
 * worker/runDetailRetention.js removes it and marks the run
 * (`runs.detail_removed_at`). Read through the real server, with the real
 * pass:
 *  - each route keeps the status it had (200, or the 404 and 422 of a file
 *    or a comparison that is not there), so a client that depends on it is
 *    answered as before;
 *  - each says since when the detail is gone, in place of an empty answer;
 *  - a run whose detail is kept is answered as it was, `detail_removed_at`
 *    null;
 *  - nothing kept for the reports (what an answer said was wrong) is given
 *    as a member of a request.
 */

process.env.JWT_SECRET = 'test-jwt-secret-for-run-detail-gone';
process.env.PORT = '0';

jest.mock('../../src/worker/access-token');

const fs      = require('node:fs');
const path    = require('node:path');
const jwt     = require('jsonwebtoken');
const request = require('supertest');
const { randomUUID } = require('node:crypto');
const { loadServer, closeLoadedServers } = require('../helpers/loaded-server');
const app = loadServer();
const { run, get, all, colEncrypt } = require('../../src/db/db');
const { encryptToFile } = require('../../src/utils/at-rest');
const R = require('../../src/worker/runDetailRetention');
const { goneTitle, goneProblem, removedAt, WHAT_STAYS } = require('../../src/utils/runDetailGone');
const { sharedRunRow } = require('../../src/utils/sharedRunView');
const DL = require('../../src/utils/aiAnalysisDownload');

afterAll(closeLoadedServers);

const ARTIFACTS = path.resolve(__dirname, '..', '..', 'data', 'artifacts');
const tag = randomUUID().slice(0, 8);
const ids = { C: randomUUID(), P: randomUUID(), TM: randomUUID(), CERT: randomUUID() };
const TM = { id: ids.TM, email: `tm-${tag}@detail-gone.example`, role: 'test_manager', companyId: ids.C };
const CERT = { id: ids.CERT, email: `cert-${tag}@detail-gone.example`, role: 'certification_user', companyId: ids.P };
const tokenOf = (user) => jwt.sign({ sub: user.id, email: user.email, companyId: user.companyId, role: user.role }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' });
const as = (user) => ({ Authorization: `Bearer ${tokenOf(user)}` });
const getAs = (user, url) => request(app).get(url).set(as(user));
const postAs = (user, url, body) => request(app).post(url).set(as(user)).send(body);

const OLD = "datetime('now', '-120 days')";
const RECENT = "datetime('now', '-1 hour')";
const GONE_BATCH = `gone-${tag}`;
const MIXED_BATCH = `mixed-${tag}`;
const made = [];

/** A completed run: two requests (the second an error answer), a log, two report files. */
function addRun(batch, when) {
  const id = randomUUID();
  made.push(id);
  run(`INSERT INTO runs (id, company_id, user_id, status, batch_id, scenario_code, queued_at, started_at, completed_at, warn_lines_kept)
       VALUES (?, ?, ?, 'COMPLETED', ?, 'OTST_SALE', ${when}, ${when}, ${when}, 1)`, [id, ids.C, ids.TM, batch]);
  const suite = run('INSERT INTO run_suites (run_id, company_id, scenario_name, suite_name) VALUES (?, ?, ?, ?)', [id, ids.C, 'OTST_SALE', '02-Common Requests']).lastInsertRowid;
  const steps = [
    { name: '01. POST Get Offer', status: 200, body: '{"offers":[]}' },
    { name: '02. POST Create Booking', status: 400, body: JSON.stringify({ code: 'OFFER_NOT_FOUND', title: 'Offer not found', detail: 'no such offer' }) },
  ];
  for (const step of steps) {
    const req = run(`INSERT INTO run_requests (suite_id, run_id, company_id, request_name, http_method, http_url, http_status, result, total, passed, failed,
                       request_body, request_headers, response_body, response_headers)
                     VALUES (?, ?, ?, ?, 'POST', 'https://provider.example/offers', ?, ?, 1, ?, ?, ?, ?, ?, ?)`,
    [suite, id, ids.C, step.name, step.status, step.status === 200 ? 'PASS' : 'FAIL', step.status === 200 ? 1 : 0, step.status === 200 ? 0 : 1,
      colEncrypt('{"asked":"something"}'), colEncrypt('{"content-type":"application/json"}'), colEncrypt(step.body), colEncrypt('{"x-trace":"1"}')]).lastInsertRowid;
    run(`INSERT INTO run_assertions (request_id, suite_id, run_id, company_id, assertion_key, assertion_name, type, passed, error_msg)
         VALUES (?, ?, ?, ?, ?, 'Status is 200', 'test', ?, ?)`, [req, suite, id, ids.C, `${step.name}|Status is 200`, step.status === 200 ? 1 : 0, step.status === 200 ? null : 'expected 400 to equal 200']);
  }
  const lines = [
    { level: 'info', text: '[INFO] the run starts' },
    { level: 'info', text: '[INFO] an option was tried', category: 'offer_options' },
    { level: 'warn', text: '[WARNING] the booking names no expiry' },
  ];
  for (const line of lines) {
    const text = colEncrypt(line.text);
    // A line of a step, as the Report Builder reads them.
    const event = run(`INSERT INTO run_events (run_id, level, message, category, suite_name, request_name)
                       VALUES (?, ?, ?, ?, '02-Common Requests', '01. POST Get Offer')`, [id, line.level, text, line.category || null]).lastInsertRowid;
    if (line.level === 'warn') run('INSERT INTO run_warning_lines (event_id, run_id, request_name, message) VALUES (?, ?, NULL, ?)', [event, id, text]);
  }
  const dir = path.join(ARTIFACTS, id);
  fs.mkdirSync(dir, { recursive: true });
  encryptToFile('<html><body>the report</body></html>', path.join(dir, 'report.html'));
  encryptToFile(JSON.stringify([{ results: [] }]), path.join(dir, '.bru_results.json'));
  run("INSERT INTO run_artifacts (id, run_id, type, filename, path) VALUES (?, ?, 'html_report', 'report.html', ?)", [randomUUID(), id, path.join(dir, 'report.html')]);
  run("INSERT INTO run_artifacts (id, run_id, type, filename, path) VALUES (?, ?, 'json_results', '.bru_results.json', ?)", [randomUUID(), id, path.join(dir, '.bru_results.json')]);
  return id;
}

const runs = {};
const artifactOf = {};
let day;

beforeAll(async () => {
  run("INSERT INTO companies (id, name, slug) VALUES (?, 'Detail Gone Co', ?)", [ids.C, `detail-gone-${tag}`]);
  run("INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, 'x', ?)", [ids.TM, ids.C, TM.email, TM.role]);
  run("INSERT INTO companies (id, name, slug) VALUES (?, 'Detail Gone Certifiers', ?)", [ids.P, `detail-gone-cert-${tag}`]);
  run("INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, 'x', ?)", [ids.CERT, ids.P, CERT.email, CERT.role]);
  runs.gone = addRun(GONE_BATCH, OLD);
  runs.goneToo = addRun(GONE_BATCH, OLD);
  runs.mixedGone = addRun(MIXED_BATCH, OLD);
  runs.kept = addRun(MIXED_BATCH, RECENT);
  for (const [name, id] of Object.entries(runs)) artifactOf[name] = get("SELECT id FROM run_artifacts WHERE run_id = ? AND type = 'html_report'", [id]).id;

  const report = await R.pass({ pause: () => Promise.resolve() });
  expect(report).toMatchObject({ removed: 3, left: 0, stopped: null });
  day = get('SELECT detail_removed_at AS at FROM runs WHERE id = ?', [runs.gone]).at.slice(0, 10);
});

afterAll(() => {
  run('DELETE FROM report_comparisons WHERE company_id = ?', [ids.C]);
  for (const id of made) {
    run('DELETE FROM runs WHERE id = ?', [id]);
    fs.rmSync(path.join(ARTIFACTS, id), { recursive: true, force: true });
  }
});

const SENTENCE = () => `The detail of this run is no longer kept (removed on ${day}).`;
const removedAtOf = (id) => get('SELECT detail_removed_at AS at FROM runs WHERE id = ?', [id]).at;

describe('the words', () => {
  test('one sentence, with the day; what stays is said beside it', () => {
    const row = { detail_removed_at: '2026-12-27 10:11:12' };
    expect(goneTitle(row)).toBe('The detail of this run is no longer kept (removed on 2026-12-27).');
    expect(goneTitle(row, 'run B')).toBe('The detail of run B is no longer kept (removed on 2026-12-27).');
    expect(goneProblem(404, row)).toEqual({ status: 404, title: goneTitle(row), detail: WHAT_STAYS, detail_removed_at: '2026-12-27 10:11:12' });
    expect(WHAT_STAYS).toMatch(/Its result stays: its checks, their failure texts and its warnings\.$/);
    for (const none of [null, undefined, {}, { detail_removed_at: null }, { detail_removed_at: '' }, { detail_removed_at: 0 }]) expect(removedAt(none)).toBeNull();
    expect(removedAt(row)).toBe('2026-12-27 10:11:12');
  });
});

describe('the run and its lists', () => {
  test('the run says since when its detail is gone; a run that has it says null', async () => {
    const gone = await getAs(TM, `/v1/runs/${runs.gone}`);
    expect(gone.status).toBe(200);
    expect(gone.body.detail_removed_at).toBe(removedAtOf(runs.gone));
    expect(gone.body.detail_removed_at).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    expect(gone.body.status).toBe('COMPLETED');
    const kept = await getAs(TM, `/v1/runs/${runs.kept}`);
    expect(kept.body.detail_removed_at).toBeNull();
  });

  test('the list of runs and the batch carry it for each run', async () => {
    const list = await getAs(TM, '/v1/runs?limit=50');
    expect(list.status).toBe(200);
    const byId = new Map(list.body.runs.map((r) => [r.id, r]));
    expect(byId.get(runs.gone).detail_removed_at).toBe(removedAtOf(runs.gone));
    expect(byId.get(runs.kept).detail_removed_at).toBeNull();
    // Its reports are counted as they are: none.
    expect(byId.get(runs.gone).artifact_count).toBe(0);
    expect(byId.get(runs.kept).artifact_count).toBe(2);

    const batch = await getAs(TM, `/v1/runs/batch/${MIXED_BATCH}`);
    expect(batch.status).toBe(200);
    expect(batch.body.runs.map((r) => [r.id, r.detail_removed_at]).sort()).toEqual(
      [[runs.mixedGone, removedAtOf(runs.mixedGone)], [runs.kept, null]].sort());
  });

  test('a certifier reads it too, on a run shared after its detail went', async () => {
    run("UPDATE runs SET shared_with_certifier_at = datetime('now'), shared_with_certifier_by = ? WHERE id = ?", [ids.TM, runs.goneToo]);
    try {
      const list = await getAs(CERT, '/v1/runs?limit=50');
      expect(list.body.runs.find((r) => r.id === runs.goneToo).detail_removed_at).toBe(removedAtOf(runs.goneToo));
      const logs = await getAs(CERT, `/v1/runs/${runs.goneToo}/logs`);
      expect(logs.body).toEqual({ run_id: runs.goneToo, status: 'COMPLETED', events: [], has_more: false, detail_removed_at: removedAtOf(runs.goneToo) });
    } finally {
      run('UPDATE runs SET shared_with_certifier_at = NULL, shared_with_certifier_by = NULL WHERE id = ?', [runs.goneToo]);
    }
  });

  test('the company a run is shared with reads it in the run it is shown', () => {
    const view = { distributor: { id: 'd', name: 'Distributor' }, provider: { id: 'p', name: 'Provider' } };
    const row = sharedRunRow({ id: 'r', status: 'COMPLETED', detail_removed_at: '2026-12-27 10:00:00', error_message: 'not shown' }, view);
    expect(row.detail_removed_at).toBe('2026-12-27 10:00:00');
    expect(row).not.toHaveProperty('error_message');
    expect(sharedRunRow({ id: 'r', detail_removed_at: null }, view).detail_removed_at).toBeNull();
  });
});

describe('the log', () => {
  test('200 as before, no line, and since when; not even the lines kept for the reports', async () => {
    // The pass left the lines the offer option report reads: they are not the log.
    expect(all('SELECT category FROM run_events WHERE run_id = ?', [runs.gone]).map((r) => r.category)).toEqual(['offer_options']);
    for (const query of ['', '?since_id=0', '?category=offer_options', '?search=option']) {
      const res = await getAs(TM, `/v1/runs/${runs.gone}/logs${query}`);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ run_id: runs.gone, status: 'COMPLETED', events: [], has_more: false, detail_removed_at: removedAtOf(runs.gone) });
    }
  });

  test('a run that has its log is answered as it was', async () => {
    const res = await getAs(TM, `/v1/runs/${runs.kept}/logs`);
    expect(res.status).toBe(200);
    expect(res.body.events.map((e) => e.message)).toEqual(['[INFO] the run starts', '[INFO] an option was tried', '[WARNING] the booking names no expiry']);
    expect(res.body).not.toHaveProperty('detail_removed_at');
  });
});

describe('the requests', () => {
  test('listed as before, by name and status, with no body to open', async () => {
    const res = await getAs(TM, `/v1/runs/${runs.gone}/requests`);
    expect(res.status).toBe(200);
    expect(res.body.detail_removed_at).toBe(removedAtOf(runs.gone));
    expect(res.body.requests.map((r) => [r.request_name, r.http_status, r.passed, r.failed, r.has_request_body, r.has_response_body])).toEqual([
      ['01. POST Get Offer', 200, 1, 0, 0, 0],
      ['02. POST Create Booking', 400, 0, 1, 0, 0],
    ]);
    const kept = await getAs(TM, `/v1/runs/${runs.kept}/requests`);
    expect(kept.body.detail_removed_at).toBeNull();
    expect(kept.body.requests.map((r) => [r.has_request_body, r.has_response_body])).toEqual([[1, 1], [1, 1]]);
  });

  test('one request: 200 as before, its bodies and headers null, and since when', async () => {
    const [, failed] = all('SELECT id FROM run_requests WHERE run_id = ? ORDER BY id', [runs.gone]);
    const res = await getAs(TM, `/v1/runs/${runs.gone}/requests/${failed.id}`);
    expect(res.status).toBe(200);
    expect(res.body.detail_removed_at).toBe(removedAtOf(runs.gone));
    expect(res.body.request).toMatchObject({ request_name: '02. POST Create Booking', http_status: 400,
      request_body: null, request_headers: null, response_body: null, response_headers: null });
  });

  test('what is kept of an answer for the reports is no member of a request, before or after', async () => {
    for (const name of ['gone', 'kept']) {
      const [, failed] = all('SELECT id, problem_code FROM run_requests WHERE run_id = ? ORDER BY id', [runs[name]]);
      const res = await getAs(TM, `/v1/runs/${runs[name]}/requests/${failed.id}`);
      expect(res.status).toBe(200);
      expect(res.body.request).not.toHaveProperty('problem_code');
      expect(res.body.request).not.toHaveProperty('problem_text');
    }
    // It is there for the reports: the pass wrote it before the body went.
    expect(all('SELECT problem_code FROM run_requests WHERE run_id = ? ORDER BY id', [runs.gone]).map((r) => r.problem_code)).toEqual(['', 'OFFER_NOT_FOUND']);
    const kept = await getAs(TM, `/v1/runs/${runs.kept}/requests/${all('SELECT id FROM run_requests WHERE run_id = ? ORDER BY id', [runs.kept])[1].id}`);
    expect(JSON.parse(kept.body.request.response_body)).toEqual({ code: 'OFFER_NOT_FOUND', title: 'Offer not found', detail: 'no such offer' });
    expect(kept.body.detail_removed_at).toBeNull();
  });

  test('the exchange of a request (Report Builder): 200 as before, nothing to show, and since when', async () => {
    const [first] = all('SELECT id FROM run_requests WHERE run_id = ? ORDER BY id', [runs.gone]);
    const res = await getAs(TM, `/v1/reports/requests/${first.id}/messages`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ request_name: '01. POST Get Offer', http_status: 200, req_body: null, resp_body: null,
      detail_removed_at: removedAtOf(runs.gone), position: 1, total: 2 });
    expect(res.body.req_headers).toBeNull();
    expect(res.body.resp_headers).toBeNull();
    const [keptFirst] = all('SELECT id FROM run_requests WHERE run_id = ? ORDER BY id', [runs.kept]);
    const kept = await getAs(TM, `/v1/reports/requests/${keptFirst.id}/messages`);
    expect(kept.body).toMatchObject({ req_body: '{"asked":"something"}', resp_body: '{"offers":[]}', detail_removed_at: null });
  });
});

describe('the report files', () => {
  test('the list: none, and since when', async () => {
    const res = await getAs(TM, `/v1/runs/${runs.gone}/artifacts`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ run_id: runs.gone, artifacts: [], detail_removed_at: removedAtOf(runs.gone) });
    const kept = await getAs(TM, `/v1/runs/${runs.kept}/artifacts`);
    expect(kept.body.artifacts.map((a) => a.type).sort()).toEqual(['html_report', 'json_results']);
    expect(kept.body.detail_removed_at).toBeNull();
  });

  test('one file by its id: 404 as for a file that is not there, saying why', async () => {
    const res = await getAs(TM, `/v1/runs/${runs.gone}/artifacts/${artifactOf.gone}`);
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ status: 404, title: SENTENCE(), detail: WHAT_STAYS, detail_removed_at: removedAtOf(runs.gone) });
    // A file that never was, of a run that has its detail: the 404 of before.
    const never = await getAs(TM, `/v1/runs/${runs.kept}/artifacts/${randomUUID()}`);
    expect(never.status).toBe(404);
    expect(never.body).toEqual({ status: 404, title: 'Artifact not found.' });
    const kept = await getAs(TM, `/v1/runs/${runs.kept}/artifacts/${artifactOf.kept}`);
    expect(kept.status).toBe(200);
    expect(kept.text).toContain('the report');
  });

  test('one file by its name: 404 as before, the text saying why', async () => {
    const res = await getAs(TM, `/artifacts/${runs.gone}/report.html`);
    expect(res.status).toBe(404);
    expect(res.headers['content-type']).toMatch(/^text\/plain/);
    expect(res.text).toBe(`${SENTENCE()} ${WHAT_STAYS}`);
    const kept = await getAs(TM, `/artifacts/${runs.kept}/report.html`);
    expect(kept.status).toBe(200);
    expect(kept.text).toContain('the report');
    const never = await getAs(TM, `/artifacts/${runs.kept}/other.html`);
    expect(never.status).toBe(404);
    expect(never.text).toBe('Not found');
    // A reader who may not read the run learns nothing of it.
    const other = await getAs(CERT, `/artifacts/${runs.gone}/report.html`);
    expect(other.status).toBe(404);
    expect(other.text).not.toContain('no longer kept');
  });

  test('the reports of a batch: 404 as for a batch without reports, saying why, when every run lost its detail', async () => {
    const res = await getAs(TM, `/v1/runs/batch/${GONE_BATCH}/reports.zip`);
    expect(res.status).toBe(404);
    expect(JSON.stringify(res.body) + res.text).toContain(`The reports of this batch are no longer kept: the detail of its runs was removed on ${day}. ${WHAT_STAYS}`);
  });

  test('a batch that still has reports sends those it has', async () => {
    const res = await getAs(TM, `/v1/runs/batch/${MIXED_BATCH}/reports.zip`).buffer(true).parse((r, done) => {
      const parts = [];
      r.on('data', (part) => parts.push(part));
      r.on('end', () => done(null, Buffer.concat(parts)));
    });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^application\/zip/);
    expect(res.headers['x-archive-entries']).toBe('2');
    expect(res.body.subarray(0, 2).toString('latin1')).toBe('PK');
  });
});

describe('a comparison of two runs', () => {
  test('422 as for two runs that cannot be compared, saying which run and since when', async () => {
    const res = await postAs(TM, '/v1/reports/compare', { run_a_id: runs.mixedGone, run_b_id: runs.kept });
    expect(res.status).toBe(422);
    expect(res.body).toEqual({ status: 422, title: 'Unprocessable',
      detail: `The detail of run A is no longer kept (removed on ${day}). Two runs are compared from their results files.`,
      detail_removed_at: removedAtOf(runs.mixedGone) });
    const other = await postAs(TM, '/v1/reports/compare', { run_a_id: runs.kept, run_b_id: runs.mixedGone });
    expect(other.status).toBe(422);
    expect(other.body.detail).toContain('The detail of run B is no longer kept');
    // Nothing was stored for the pair.
    expect(get('SELECT COUNT(*) AS n FROM report_comparisons WHERE company_id = ?', [ids.C]).n).toBe(0);
  });

  test('a comparison stored before is answered as it was', async () => {
    const id = randomUUID();
    run('INSERT INTO report_comparisons (id, company_id, run_a_id, run_b_id, diff_json) VALUES (?, ?, ?, ?, ?)',
      [id, ids.C, runs.gone, runs.goneToo, JSON.stringify({ summary: { same: 3 } })]);
    const res = await postAs(TM, '/v1/reports/compare', { run_a_id: runs.gone, run_b_id: runs.goneToo });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ id, cached: true, summary: { same: 3 } });
  });
});

describe('a report over several runs (Report Builder)', () => {
  test('200 as before: the checks of every run, the log of those that have it, and the runs that do not are named', async () => {
    const res = await postAs(TM, '/v1/reports/configured', { run_ids: [runs.mixedGone, runs.kept] });
    expect(res.status).toBe(200);
    expect(res.body.detail_removed).toEqual([{ run_id: runs.mixedGone, detail_removed_at: removedAtOf(runs.mixedGone) }]);
    expect(res.body.summary).toMatchObject({ total: 4, passed: 2, failed: 2 });
    // No line of the run whose detail is gone, not even one kept for the reports.
    expect(res.body.events).toHaveLength(3);
    expect([...new Set(res.body.events.map((e) => e.run_id))]).toEqual([runs.kept]);
    const onlyKept = await postAs(TM, '/v1/reports/configured', { run_ids: [runs.kept] });
    expect(onlyKept.body.detail_removed).toEqual([]);
    const onlyGone = await postAs(TM, '/v1/reports/configured', { run_ids: [runs.gone] });
    expect(onlyGone.status).toBe(200);
    expect(onlyGone.body.events).toEqual([]);
    expect(onlyGone.body.summary).toMatchObject({ total: 2, passed: 1, failed: 1 });
  });
});

describe('the download of an AI analysis', () => {
  const analysis = { id: 'a1', mode: 'single', createdAt: '2026-12-27T09:00:00Z', model: 'm', language: 'en',
    result: { summary: 's', groups: [{ title: 'Booking refused', owner: 'provider', steps: ['02. POST Create Booking'], scenarios: ['OTST_SALE'] }] } };
  const row = (extra) => ({ requestId: 1, runId: 'r1', batchId: 'b', scenarioCode: 'OTST_SALE', step: '02. POST Create Booking', method: 'POST',
    url: 'https://provider.example/bookings', status: 400, failedChecks: ['Status is 200'], ...extra });

  test('a request whose bodies went with the detail says so, with the day, in place of each body', () => {
    const file = DL.buildMarkdown({ analysis, company: 'A', now: 'n', rows: [row({ detailRemovedAt: '2026-12-27 10:00:00' })], bodyOf: () => ({ request: null, response: null }) });
    expect(file.text).toContain('**Request body:** no longer kept (the detail of this run was removed on 2026-12-27).');
    expect(file.text).toContain('**Response body:** no longer kept (the detail of this run was removed on 2026-12-27).');
    expect(file.text).toContain('**Response:** HTTP 400');
  });

  test('a request that never had a body, of a run that has its detail, is written as before', () => {
    const before = DL.buildMarkdown({ analysis, company: 'A', now: 'n', rows: [row({})], bodyOf: () => ({ request: null, response: null }) });
    const explicit = DL.buildMarkdown({ analysis, company: 'A', now: 'n', rows: [row({ detailRemovedAt: null })], bodyOf: () => ({ request: null, response: null }) });
    expect(before.text).not.toContain('no longer kept');
    expect(explicit.text).toBe(before.text);
    // A body that is there is written, whatever the date says.
    const there = DL.buildMarkdown({ analysis, company: 'A', now: 'n', rows: [row({ detailRemovedAt: '2026-12-27 10:00:00' })], bodyOf: () => ({ request: '{"a":1}', response: null }) });
    expect(there.text).toContain('"a": 1');
    expect(there.text).toContain('**Response body:** no longer kept');
  });
});
