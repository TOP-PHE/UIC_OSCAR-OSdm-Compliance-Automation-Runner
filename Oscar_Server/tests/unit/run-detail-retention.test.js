// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * run-detail-retention.test.js — the pass that removes the detail of old
 * runs (#1243, worker/runDetailRetention.js).
 *
 * The promises held here:
 *  - the setting: 90 days unless Server Config says otherwise, 0 keeps
 *    everything, and a value the page would refuse reads as 90;
 *  - which runs: finished, older than the setting by the date they ended,
 *    not shared, not done already, oldest first;
 *  - one run: its files (no link followed), its rows, the mark last; what
 *    cannot be removed leaves the run for the next pass;
 *  - a pass: one run at a time, a pause between two, nothing while a run is
 *    queued or running, one audit line with counts only, its metrics, and
 *    it never rejects;
 *  - the schedule: nothing at the start, started by server.js only.
 *
 * That the reports read the same afterwards is
 * tests/integration/run-detail-result-kept.test.js.
 */

// What the server logs, kept: each call as [level, module, fields, message].
const mockLogged = [];
jest.mock('../../src/utils/logger', () => {
  const logger = (module) => {
    const say = (level) => (fields, message) => { mockLogged.push([level, module, fields, message]); };
    return { trace() {}, debug() {}, info: say('info'), warn: say('warn'), error: say('error'), fatal: say('fatal'), child: (bindings) => logger(bindings?.module || module), level: 'silent' };
  };
  return logger(null);
});

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { randomUUID } = require('node:crypto');
const db = require('../../src/db/db');
const { run, get, all, colEncrypt } = db;
const metrics = require('../../src/utils/metrics');
const R = require('../../src/worker/runDetailRetention');
const { warningRowsOf } = require('../../src/api/helpers/runWarnings');

const SRC = path.join(__dirname, '..', '..', 'src');
const companyId = randomUUID();
const operatorId = randomUUID();
const userId = randomUUID();
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-detail-'));
const DAY = 24 * 60 * 60 * 1000;
const noPause = () => Promise.resolve();

beforeAll(() => {
  run('INSERT INTO companies (id, name, slug) VALUES (?, ?, ?)', [companyId, 'Detail Co', `detail-${companyId.slice(0, 8)}`]);
  run('INSERT INTO companies (id, name, slug) VALUES (?, ?, ?)', [operatorId, 'Detail Operator', `detail-op-${operatorId.slice(0, 8)}`]);
  run("INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, 'x', 'test_manager')",
    [userId, companyId, `tm-${userId.slice(0, 8)}@detail-test.example`]);
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

const made = [];
afterEach(() => {
  jest.restoreAllMocks();
  mockLogged.length = 0;
  // Each test starts from no run of its own, no setting and no last pass.
  for (const id of made.splice(0)) run('DELETE FROM runs WHERE id = ?', [id]);
  run("DELETE FROM server_config WHERE key = 'RUN_DETAIL_RETENTION_DAYS'");
  run("DELETE FROM auth_events WHERE event_type LIKE 'run_detail_removed:%'");
  delete process.env.RUN_DETAIL_RETENTION_DAYS;
  R._forget();
});

const setDays = (value) => run("INSERT OR REPLACE INTO server_config (key, value) VALUES ('RUN_DETAIL_RETENTION_DAYS', ?)", [String(value)]);

/**
 * A run that ended `days` days ago, with two requests, a log of `logLines`
 * rows (every tenth a warning) and two files.
 */
function addRun({ days = 120, status = 'COMPLETED', completed = true, certifier = false, marked = true, logLines = 20, requests = 2, files = true } = {}) {
  const id = randomUUID();
  made.push(id);
  const at = `datetime('now', '-${days} days')`;
  run(`INSERT INTO runs (id, company_id, user_id, status, scenario_code, queued_at, completed_at, warn_lines_kept, shared_with_certifier_at)
       VALUES (?, ?, ?, ?, 'CODE', ${at}, ${completed ? at : 'NULL'}, ?, ${certifier ? "datetime('now')" : 'NULL'})`, [id, companyId, userId, status, marked ? 1 : 0]);
  const suite = run('INSERT INTO run_suites (run_id, company_id, scenario_name, suite_name) VALUES (?, ?, ?, ?)', [id, companyId, 'CODE', 's']).lastInsertRowid;
  for (let i = 0; i < requests; i += 1) {
    const body = i === 0 ? JSON.stringify({ code: 'SOMETHING_WRONG', title: 'Wrong', detail: 'in detail' }) : '{"fine":true}';
    run(`INSERT INTO run_requests (suite_id, run_id, company_id, request_name, http_status, request_body, request_headers, response_body, response_headers)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, [suite, id, companyId, `step ${i}`, i === 0 ? 400 : 200,
      colEncrypt('{"asked":1}'), colEncrypt('{"h":1}'), colEncrypt(body), colEncrypt('{"h":2}')]);
  }
  for (let i = 0; i < logLines; i += 1) {
    const warning = i % 10 === 3;
    const text = colEncrypt(warning ? `[WARNING] warning ${i}` : `[INFO] line ${i}`);
    const event = run('INSERT INTO run_events (run_id, level, message) VALUES (?, ?, ?)', [id, warning ? 'warn' : 'info', text]).lastInsertRowid;
    if (warning && marked) run('INSERT INTO run_warning_lines (event_id, run_id, request_name, message) VALUES (?, ?, NULL, ?)', [event, id, text]);
  }
  if (files) {
    const dir = path.join(root, id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'report.html'), 'report');
    fs.writeFileSync(path.join(dir, '.bru_results.json'), '[]');
    run("INSERT INTO run_artifacts (id, run_id, type, filename, path) VALUES (?, ?, 'html_report', 'report.html', ?)", [randomUUID(), id, path.join(dir, 'report.html')]);
    run("INSERT INTO run_artifacts (id, run_id, type, filename, path) VALUES (?, ?, 'json_results', '.bru_results.json', ?)", [randomUUID(), id, path.join(dir, '.bru_results.json')]);
  }
  return id;
}

// What is left of a run's detail, as counts.
function detailOf(id) {
  return {
    bodies: get(`SELECT COUNT(*) AS n FROM run_requests WHERE run_id = ?
                  AND (request_body IS NOT NULL OR response_body IS NOT NULL OR request_headers IS NOT NULL OR response_headers IS NOT NULL)`, [id]).n,
    log: get('SELECT COUNT(*) AS n FROM run_events WHERE run_id = ?', [id]).n,
    reports: get('SELECT COUNT(*) AS n FROM run_artifacts WHERE run_id = ?', [id]).n,
    folder: fs.existsSync(path.join(root, id)),
    removed: get('SELECT detail_removed_at FROM runs WHERE id = ?', [id]).detail_removed_at !== null,
  };
}
const GONE = { bodies: 0, log: 0, reports: 0, folder: false, removed: true };
const WHOLE = { bodies: 2, log: 20, reports: 2, folder: true, removed: false };
const far = () => R.cutoffOf(R.DEFAULT_DAYS, Date.now());
const pass = (options = {}) => R.pass({ pause: noPause, root, ...options });

describe('the setting', () => {
  test('90 days unless Server Config says otherwise; 0 keeps everything', () => {
    expect(R.DEFAULT_DAYS).toBe(90);
    expect(R.retentionDays()).toBe(90);
    setDays(120);
    expect(R.retentionDays()).toBe(120);
    setDays(0);
    expect(R.retentionDays()).toBe(0);
    setDays(' 45 ');
    expect(R.retentionDays()).toBe(45);
  });

  test('30 days at least, ten years at most: a value the page would refuse reads as 90', () => {
    expect([R.MIN_DAYS, R.MAX_DAYS]).toEqual([30, 3650]);
    for (const [stored, days] of [[30, 30], [3650, 3650], [29, 90], [1, 90], [9, 90], [3651, 90], ['90.5', 90], ['-90', 90], ['ninety', 90], ['', 90], ['1e2', 90], ['999999', 90]]) {
      setDays(stored);
      expect([stored, R.retentionDays()]).toEqual([stored, days]);
    }
  });

  test('the environment is read when Server Config holds nothing', () => {
    process.env.RUN_DETAIL_RETENTION_DAYS = '60';
    expect(R.retentionDays()).toBe(60);
    // What an upgrade is told to set to keep everything until a number is chosen.
    process.env.RUN_DETAIL_RETENTION_DAYS = '0';
    expect(R.retentionDays()).toBe(0);
    expect(R.counts()).toMatchObject({ days: 0, waiting: 0 });
    setDays(200);
    expect(R.retentionDays()).toBe(200);
  });

  test('the cutoff is a date as the database writes one', () => {
    expect(R.cutoffOf(90, Date.UTC(2026, 11, 27, 12, 30, 5))).toBe('2026-09-28 12:30:05');
    expect(get("SELECT datetime('2026-12-27 12:30:05', '-90 days') AS at").at).toBe('2026-09-28 12:30:05');
  });
});

describe('which runs', () => {
  const candidate = { status: 'COMPLETED', detail_removed_at: null, shared_with_certifier_at: null, operator_share: 0, at: '2026-01-01 00:00:00' };
  const cutoff = '2026-06-01 00:00:00';

  test('finished, older than the cutoff, not shared, not done', () => {
    expect(R.takes(candidate, cutoff)).toBe(true);
    expect(R.FINISHED).toEqual(['COMPLETED', 'FAILED', 'CANCELLED']);
    for (const status of ['FAILED', 'CANCELLED']) expect(R.takes({ ...candidate, status }, cutoff)).toBe(true);
    for (const status of ['QUEUED', 'RUNNING', 'DELETION_REQUESTED', 'DELETED_BY_ADMIN', 'DELETED']) {
      expect([status, R.takes({ ...candidate, status }, cutoff)]).toEqual([status, false]);
    }
    expect(R.takes({ ...candidate, at: cutoff }, cutoff)).toBe(false);
    expect(R.takes({ ...candidate, at: '2026-06-01 00:00:01' }, cutoff)).toBe(false);
    expect(R.takes({ ...candidate, at: null }, cutoff)).toBe(false);
    expect(R.takes({ ...candidate, detail_removed_at: '2026-05-01 00:00:00' }, cutoff)).toBe(false);
    expect(R.takes({ ...candidate, shared_with_certifier_at: '2026-05-01 00:00:00' }, cutoff)).toBe(false);
    expect(R.takes({ ...candidate, operator_share: 1 }, cutoff)).toBe(false);
    expect(R.takes(undefined, cutoff)).toBe(false);
  });

  test('a pass takes the old finished runs, oldest first, by the date they ended', async () => {
    const order = [];
    const newest = addRun({ days: 100 });
    const oldest = addRun({ days: 300, status: 'FAILED' });
    const middle = addRun({ days: 200, status: 'CANCELLED' });
    // Never completed: the date it was queued counts.
    const neverCompleted = addRun({ days: 250, status: 'CANCELLED', completed: false });
    const young = addRun({ days: 89 });
    const deleted = addRun({ days: 400, status: 'DELETED_BY_ADMIN' });
    const asked = addRun({ days: 400, status: 'DELETION_REQUESTED' });
    // The page counts finished runs only: the five that are, four of them old enough.
    expect(R.counts()).toMatchObject({ days: 90, with_detail: 5, waiting: 4, kept_shared: 0, last_pass: null });
    const report = await pass({ onRunChanged: (id) => order.push(id) });
    expect(report).toMatchObject({ days: 90, removed: 4, left: 0, stopped: null, waiting: 0 });
    expect(order).toEqual([oldest, neverCompleted, middle, newest]);
    for (const id of order) expect(detailOf(id)).toEqual(GONE);
    for (const id of [young, deleted, asked]) expect(detailOf(id)).toEqual(WHOLE);
  });

  test('a run ended exactly at the limit waits for the next pass', async () => {
    const id = addRun({ days: 90 });
    const at = Date.parse(`${get('SELECT completed_at FROM runs WHERE id = ?', [id]).completed_at.replace(' ', 'T')}Z`);
    expect((await pass({ now: at + 90 * DAY })).removed).toBe(0);
    expect((await pass({ now: at + 90 * DAY + 1000 })).removed).toBe(1);
  });

  test('a run shared with a certifier or with an operator keeps its detail while it is shared', async () => {
    const certifier = addRun({ certifier: true });
    const operator = addRun();
    run('INSERT INTO run_share (run_id, company_id, shared_by) VALUES (?, ?, ?)', [operator, operatorId, userId]);
    const plain = addRun();
    expect(R.counts()).toMatchObject({ with_detail: 3, waiting: 1, kept_shared: 2 });
    expect(await pass()).toMatchObject({ removed: 1, waiting: 0 });
    expect(detailOf(plain)).toEqual(GONE);
    expect(detailOf(certifier)).toEqual(WHOLE);
    expect(detailOf(operator)).toEqual(WHOLE);
    // Asked one run at a time, the answer is the same.
    expect(await R.removeDetailOf(certifier, { cutoff: far(), pause: noPause, root })).toEqual({ state: 'not_taken', ms: 0 });
    expect(await R.removeDetailOf(operator, { cutoff: far(), pause: noPause, root })).toEqual({ state: 'not_taken', ms: 0 });
    expect(R.counts()).toMatchObject({ with_detail: 2, waiting: 0, kept_shared: 2 });

    // No longer shared: taken at the next pass, its age counted from its end.
    run('UPDATE runs SET shared_with_certifier_at = NULL WHERE id = ?', [certifier]);
    run("UPDATE run_share SET revoked_at = datetime('now'), revoked_by = ? WHERE run_id = ?", [userId, operator]);
    expect(R.counts()).toMatchObject({ waiting: 2, kept_shared: 0 });
    expect(await pass()).toMatchObject({ removed: 2 });
    expect(detailOf(certifier)).toEqual(GONE);
    expect(detailOf(operator)).toEqual(GONE);
  });

  test('the runs a pass reads are the ones it takes: a shared or a deleted run is not read at each pass', async () => {
    const certifier = addRun({ days: 300, certifier: true });
    const operator = addRun({ days: 290 });
    run('INSERT INTO run_share (run_id, company_id, shared_by) VALUES (?, ?, ?)', [operator, operatorId, userId]);
    const deleted = addRun({ days: 280, status: 'DELETED' });
    const running = addRun({ days: 270, status: 'RUNNING', files: false });
    const young = addRun({ days: 10 });
    const older = addRun({ days: 200 });
    const old = addRun({ days: 100 });
    const page = (after = { at: '', id: '' }, limit = 50) => all(R.STATEMENTS.next, [after.at, far(), after.at, after.id, limit]);
    expect(page().map((row) => row.id)).toEqual([older, old]);
    expect([certifier, operator, deleted, running, young].some((id) => page().some((row) => row.id === id))).toBe(false);
    // A page after a page: each run is read once, whatever the size of a page.
    const [first] = page(undefined, 1);
    expect(page(first, 1).map((row) => row.id)).toEqual([old]);
    expect(page(page(first, 1)[0], 1)).toEqual([]);
    // Two runs ended in the same second are told apart by their id.
    const twin = addRun({ days: 100 });
    run('UPDATE runs SET completed_at = (SELECT completed_at FROM runs WHERE id = ?) WHERE id = ?', [old, twin]);
    const twins = [old, twin].sort((a, b) => (a < b ? -1 : 1));
    expect(page(first).map((row) => row.id)).toEqual(twins);
    expect(page(page(first, 1)[0], 1).map((row) => row.id)).toEqual([twins[1]]);
    run('DELETE FROM runs WHERE id = ?', [running]);
  });

  test('a run is done once', async () => {
    const id = addRun();
    expect((await pass()).removed).toBe(1);
    const at = get('SELECT detail_removed_at FROM runs WHERE id = ?', [id]).detail_removed_at;
    expect(at).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    expect(await pass()).toMatchObject({ removed: 0, left: 0 });
    expect(await R.removeDetailOf(id, { cutoff: far(), pause: noPause, root })).toEqual({ state: 'not_taken', ms: 0 });
    expect(get('SELECT detail_removed_at FROM runs WHERE id = ?', [id]).detail_removed_at).toBe(at);
  });

  test('every statement over the runs is answered in the index of the runs whose detail is kept', () => {
    const planOf = (sql, params) => all(`EXPLAIN QUERY PLAN ${sql}`, params).map((row) => row.detail).join(' | ');
    const cutoff2 = far();
    expect(planOf(R.STATEMENTS.next, ['', cutoff2, '', '', 50])).toMatch(/^SEARCH runs USING COVERING INDEX idx_runs_detail_kept \(<expr>>\? AND <expr><\?\)/);
    expect(planOf(R.STATEMENTS.next, ['', cutoff2, '', '', 50])).not.toMatch(/TEMP B-TREE|SCAN runs/);
    for (const name of ['waiting', 'keptShared']) {
      expect([name, planOf(R.STATEMENTS[name], [cutoff2])]).toEqual([name, expect.stringMatching(/^SEARCH runs USING COVERING INDEX idx_runs_detail_kept \(<expr><\?\)/)]);
    }
    expect(planOf(R.STATEMENTS.withDetail, [])).toMatch(/^SCAN runs USING COVERING INDEX idx_runs_detail_kept/);
    expect(planOf(R.STATEMENTS.active, [])).toMatch(/USING (COVERING )?INDEX idx_runs_active/);
    // A run's own rows are found by the run: no index was added to the log or to the requests (#1295).
    expect(planOf(R.STATEMENTS.requests, ['x', 0, 4])).toMatch(/USING INDEX idx_run_requests_run/);
    expect(planOf(R.STATEMENTS.log, ['x', 0, 500])).toMatch(/USING INDEX idx_run_events_run_id/);
    expect(planOf(R.STATEMENTS.dropLog, ['x', 0, 9])).toMatch(/USING (COVERING )?INDEX idx_run_events_run_id/);
    expect(all('PRAGMA index_list(run_events)').map((ix) => ix.name).filter((n) => !n.startsWith('sqlite_'))).toEqual(['idx_run_events_run_id']);
  });
});

describe('the files of a run', () => {
  const folderOf = (id) => path.join(root, id);

  test('what the folder holds goes, and the folder; what is not there is not an error', async () => {
    const id = randomUUID();
    fs.mkdirSync(path.join(folderOf(id), 'incoming'), { recursive: true });
    fs.writeFileSync(path.join(folderOf(id), 'report.html'), 'r');
    fs.writeFileSync(path.join(folderOf(id), 'incoming', 'part.json'), 'p');
    await R.removeFilesOf(id, root);
    expect(fs.existsSync(folderOf(id))).toBe(false);
    await expect(R.removeFilesOf(id, root)).resolves.toBeUndefined();
    await expect(R.removeFilesOf(randomUUID(), path.join(root, 'no-such-folder'))).resolves.toBeUndefined();
  });

  test('a folder that goes while it is looked at is not an error; any other refusal is one', async () => {
    const id = randomUUID();
    fs.mkdirSync(folderOf(id));
    const refusing = (code) => jest.spyOn(fs.promises, 'readdir')
      .mockImplementationOnce(() => Promise.reject(Object.assign(new Error(`refused at ${root}`), { code })));
    refusing('ENOENT');
    await expect(R.removeFilesOf(id, root)).resolves.toBeUndefined();
    refusing('EACCES');
    await expect(R.removeFilesOf(id, root)).rejects.toMatchObject({ code: 'EACCES' });
    jest.restoreAllMocks();
    await R.removeFilesOf(id, root);
    expect(fs.existsSync(folderOf(id))).toBe(false);
  });

  test('a name that is not a run id touches nothing', async () => {
    fs.mkdirSync(path.join(root, 'not-a-run'), { recursive: true });
    fs.writeFileSync(path.join(root, 'not-a-run', 'kept.txt'), 'kept');
    await R.removeFilesOf('not-a-run', root);
    await R.removeFilesOf('../not-a-run', root);
    await R.removeFilesOf(undefined, root);
    expect(fs.readFileSync(path.join(root, 'not-a-run', 'kept.txt'), 'utf8')).toBe('kept');
  });

  test('a link is removed as a link: what it names stays', async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-detail-outside-'));
    try {
      fs.writeFileSync(path.join(outside, 'precious.txt'), 'precious');
      fs.mkdirSync(path.join(outside, 'folder'));
      fs.writeFileSync(path.join(outside, 'folder', 'inside.txt'), 'inside');
      // A link to a file and a link to a folder inside the run's folder.
      const id = randomUUID();
      fs.mkdirSync(folderOf(id));
      fs.symlinkSync(path.join(outside, 'precious.txt'), path.join(folderOf(id), 'report.html'));
      fs.symlinkSync(path.join(outside, 'folder'), path.join(folderOf(id), 'incoming'));
      await R.removeFilesOf(id, root);
      expect(fs.existsSync(folderOf(id))).toBe(false);
      // The run's folder itself a link.
      const linked = randomUUID();
      fs.symlinkSync(path.join(outside, 'folder'), folderOf(linked));
      await R.removeFilesOf(linked, root);
      expect(fs.lstatSync(folderOf(linked), { throwIfNoEntry: false })).toBeUndefined();
      expect(fs.readFileSync(path.join(outside, 'precious.txt'), 'utf8')).toBe('precious');
      expect(fs.readFileSync(path.join(outside, 'folder', 'inside.txt'), 'utf8')).toBe('inside');
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  test('a file that cannot be removed leaves the run whole, for the next pass', async () => {
    const id = addRun();
    // Deeper than a run's folder ever is: not emptied, so the folder stays.
    fs.mkdirSync(path.join(folderOf(id), 'incoming', 'deeper'), { recursive: true });
    fs.writeFileSync(path.join(folderOf(id), 'incoming', 'deeper', 'file'), 'x');
    expect(await R.removeDetailOf(id, { cutoff: far(), pause: noPause, root })).toEqual({ state: 'left', what: 'files', code: expect.stringMatching(/^(ENOTEMPTY|EEXIST|EPERM|EISDIR)$/), ms: 0 });
    expect(detailOf(id)).toMatchObject({ bodies: 2, log: 20, reports: 2, removed: false });
    const report = await pass();
    expect(report).toMatchObject({ removed: 0, left: 1, stopped: null, waiting: 1 });
    // Once the file can go, the next pass takes the run.
    fs.rmSync(path.join(folderOf(id), 'incoming'), { recursive: true });
    expect(await pass()).toMatchObject({ removed: 1, left: 0, waiting: 0 });
    expect(detailOf(id)).toEqual(GONE);
  });
});

describe('the rows of a run', () => {
  test('what its answers said was wrong is kept beside each request, then the four columns emptied', async () => {
    const id = addRun();
    expect(await R.removeDetailOf(id, { cutoff: far(), pause: noPause, root })).toEqual({ state: 'removed', ms: expect.any(Number) });
    const rows = all('SELECT request_name, problem_code, problem_text, request_body, request_headers, response_body, response_headers FROM run_requests WHERE run_id = ? ORDER BY id', [id]);
    expect(rows.map((r) => [r.request_name, r.problem_code, r.request_body, r.request_headers, r.response_body, r.response_headers])).toEqual([
      ['step 0', 'SOMETHING_WRONG', null, null, null, null],
      ['step 1', '', null, null, null, null],
    ]);
    // The title and the detail are stored as the bodies were: encrypted.
    expect(rows[0].problem_text).not.toContain('Wrong');
    expect(JSON.parse(db.colDecrypt(rows[0].problem_text))).toEqual({ title: 'Wrong', detail: 'in detail' });
    expect(rows[1].problem_text).toBeNull();
  });

  test('a run whose warning lines are in its log only gets them kept, under the ids they had', async () => {
    const id = addRun({ marked: false });
    const before = warningRowsOf([id], 100);
    expect(before).toHaveLength(2);
    await R.removeDetailOf(id, { cutoff: far(), pause: noPause, root });
    expect(get('SELECT warn_lines_kept FROM runs WHERE id = ?', [id]).warn_lines_kept).toBe(1);
    expect(warningRowsOf([id], 100)).toEqual(before);
    expect(detailOf(id)).toEqual(GONE);
  });

  test('a large run takes several slices, each one transaction, with a pause between two', async () => {
    const id = addRun({ logLines: 1200, requests: 9, marked: false });
    const before = warningRowsOf([id], 1000);
    // Every look at the clock says 30 ms went by: each unit ends its slice.
    let clock = 0;
    jest.spyOn(performance, 'now').mockImplementation(() => { clock += 30; return clock; });
    const pauses = [];
    const seen = [];
    const pause = (ms) => {
      pauses.push(ms);
      // Between two slices the run is not marked, and its warnings read the same.
      seen.push(get('SELECT detail_removed_at FROM runs WHERE id = ?', [id]).detail_removed_at);
      expect(warningRowsOf([id], 1000)).toEqual(before);
      return Promise.resolve();
    };
    const done = await R.removeDetailOf(id, { cutoff: far(), pause, root });
    expect(done.state).toBe('removed');
    // reports, 9 requests by 4 (3 units), the warnings, 1200 lines by 500 (3 units), the mark: 9 slices.
    expect(pauses).toHaveLength(8);
    expect(seen.every((at) => at === null)).toBe(true);
    // A slice took 60 ms by that clock (two looks): the pause is three times
    // that, more than the pause a short slice gets.
    expect(pauses).toEqual(pauses.map(() => 180));
    expect(R.PAUSE_MS).toBeLessThan(180);
    expect(detailOf(id)).toEqual(GONE);
    expect(warningRowsOf([id], 1000)).toEqual(before);
  });

  test('a run that starts between two slices stops the work; the next pass ends it', async () => {
    const id = addRun({ logLines: 1200, requests: 9 });
    let clock = 0;
    jest.spyOn(performance, 'now').mockImplementation(() => { clock += 30; return clock; });
    let slices = 0;
    const stopped = await R.removeDetailOf(id, { cutoff: far(), pause: noPause, root, stopIf: () => { slices += 1; return slices === 3; } });
    expect(stopped).toEqual({ state: 'interrupted', ms: expect.any(Number) });
    const half = detailOf(id);
    expect(half).toMatchObject({ reports: 0, folder: false, removed: false });
    expect(half.bodies).toBeGreaterThan(0);
    jest.restoreAllMocks();
    expect(await pass()).toMatchObject({ removed: 1, left: 0 });
    expect(detailOf(id)).toEqual(GONE);
  });

  test('a row that cannot be written leaves the run, the slice undone, and the code alone is said', async () => {
    const id = addRun();
    const real = db.run;
    jest.spyOn(db, 'run').mockImplementation((sql, params) => {
      if (sql === R.STATEMENTS.mark) throw Object.assign(new Error('disk I/O error at /srv/oscar/data/oscar.db'), { code: 'ERR_SQLITE_ERROR', errcode: 10 });
      return real(sql, params);
    });
    expect(await R.removeDetailOf(id, { cutoff: far(), pause: noPause, root })).toEqual({ state: 'left', what: 'rows', code: 'ERR_SQLITE_ERROR:10', ms: expect.any(Number) });
    // The one slice was one transaction: nothing of it stays. The files went first.
    expect(detailOf(id)).toEqual({ bodies: 2, log: 20, reports: 2, folder: false, removed: false });
    jest.restoreAllMocks();
    expect(await pass()).toMatchObject({ removed: 1 });
    expect(detailOf(id)).toEqual(GONE);
  });
});

describe('a pass', () => {
  const auditLines = () => all("SELECT user_id, company_id, email, event_type FROM auth_events WHERE event_type LIKE 'run_detail_removed:%' ORDER BY id");
  const removedCount = async () => (await metrics.runDetailRemoved.get()).values[0]?.value || 0;
  const waitingGauge = async () => (await metrics.runDetailWaiting.get()).values[0]?.value;
  const workOf = async (what) => (await metrics.runWork.get()).values
    .find((v) => v.metricName === `oscar_run_work_seconds_${what}` && v.labels.work === 'detail_removal')?.value || 0;
  const workCount = () => workOf('count');

  test('one audit line a pass, with counts only; its metrics', async () => {
    addRun();
    addRun({ days: 200 });
    const [removedBefore, workBefore, secondsBefore] = [await removedCount(), await workCount(), await workOf('sum')];
    const changed = [];
    const report = await pass({ onRunChanged: (id) => changed.push(id) });
    expect(report).toEqual({ at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/), days: 90, removed: 2, left: 0, stopped: null, waiting: 0 });
    expect(auditLines()).toEqual([{ user_id: null, company_id: null, email: null, event_type: 'run_detail_removed:runs=2:left=0:days=90' }]);
    expect(await removedCount()).toBe(removedBefore + 2);
    // One observation a run, of the time its rows held the thread.
    expect(await workCount()).toBe(workBefore + 2);
    expect(await workOf('sum')).toBeGreaterThan(secondsBefore);
    expect(await waitingGauge()).toBe(0);
    expect(changed).toHaveLength(2);
    expect(R.counts().last_pass).toEqual(report);
    // A pass with nothing to do writes no line.
    expect(await pass()).toMatchObject({ removed: 0, left: 0, stopped: null });
    expect(auditLines()).toHaveLength(1);
  });

  test('one run at a time, and a pause after each, three times what it took', async () => {
    for (let i = 0; i < 3; i += 1) addRun({ days: 100 + i });
    const pauses = [];
    const report = await pass({ pause: (ms) => { pauses.push(ms); return Promise.resolve(); } });
    expect(report.removed).toBe(3);
    // Each took a few milliseconds: the pause is the least one (or more, on
    // a machine that was busy elsewhere).
    expect(pauses.every((ms) => ms >= R.PAUSE_MS)).toBe(true);
    expect(R.PAUSE_MS).toBe(100);
  });

  test('nothing while a run is queued or running', async () => {
    const old = addRun();
    for (const status of ['QUEUED', 'RUNNING']) {
      const active = addRun({ days: 0, status, files: false });
      expect(R.runsActive()).toBe(true);
      expect(await pass()).toMatchObject({ removed: 0, stopped: 'runs_active', waiting: 1 });
      expect(detailOf(old)).toEqual(WHOLE);
      run('DELETE FROM runs WHERE id = ?', [active]);
    }
    expect(R.runsActive()).toBe(false);
    expect(auditLines()).toEqual([]);
    expect(await pass()).toMatchObject({ removed: 1, stopped: null });
  });

  test('a run that starts stops the pass at once; the rest waits', async () => {
    for (let i = 0; i < 4; i += 1) addRun({ days: 100 + i });
    let started = null;
    const pause = () => {
      // A run is queued while the pass waits after its first run.
      started ??= addRun({ days: 0, status: 'QUEUED', files: false });
      return Promise.resolve();
    };
    const report = await pass({ pause });
    expect(report).toMatchObject({ removed: 1, left: 0, stopped: 'runs_active', waiting: 3 });
    expect(await waitingGauge()).toBe(3);
    expect(auditLines()).toEqual([expect.objectContaining({ event_type: 'run_detail_removed:runs=1:left=0:days=90' })]);
    run('DELETE FROM runs WHERE id = ?', [started]);
    expect(await pass()).toMatchObject({ removed: 3, stopped: null, waiting: 0 });
  });

  test('a run that starts while a large run is worked on stops the pass between two slices', async () => {
    const large = addRun({ logLines: 1200, requests: 9 });
    const next = addRun({ days: 100 });
    let clock = 0;
    jest.spyOn(performance, 'now').mockImplementation(() => { clock += 30; return clock; });
    let pauses = 0;
    let started = null;
    const report = await pass({
      pause: () => {
        pauses += 1;
        if (pauses === 2) started = addRun({ days: 0, status: 'RUNNING', files: false });
        return Promise.resolve();
      },
    });
    jest.restoreAllMocks();
    // Stopped after its second slice, not at the end of the run's nine.
    expect(pauses).toBe(2);
    expect(report).toMatchObject({ removed: 0, left: 0, stopped: 'runs_active', waiting: 2 });
    expect(detailOf(large).removed).toBe(false);
    expect(detailOf(next)).toEqual(WHOLE);
    run('DELETE FROM runs WHERE id = ?', [started]);
    expect(await pass()).toMatchObject({ removed: 2, stopped: null, waiting: 0 });
  });

  test('0 days: nothing is removed', async () => {
    const id = addRun({ days: 3000 });
    setDays(0);
    expect(await pass()).toEqual({ at: expect.any(String), days: 0, removed: 0, left: 0, stopped: 'off', waiting: 0 });
    expect(R.counts()).toMatchObject({ days: 0, with_detail: 1, waiting: 0, kept_shared: 0 });
    expect(detailOf(id)).toEqual(WHOLE);
  });

  test('a setting changed during a pass stops it: the next one reads the new value', async () => {
    for (let i = 0; i < 3; i += 1) addRun({ days: 100 + i });
    const report = await pass({ pause: () => { setDays(365); return Promise.resolve(); } });
    expect(report).toMatchObject({ days: 90, removed: 1, stopped: 'setting_changed' });
    expect(await pass()).toMatchObject({ days: 365, removed: 0, stopped: null, waiting: 0 });
  });

  test('five runs left in a row stop the pass, and each is logged by its code', async () => {
    for (let i = 0; i < 7; i += 1) {
      const id = addRun({ days: 100 + i });
      fs.mkdirSync(path.join(root, id, 'incoming', 'deeper'), { recursive: true });
      fs.writeFileSync(path.join(root, id, 'incoming', 'deeper', 'file'), 'x');
    }
    const report = await pass();
    expect(report).toMatchObject({ removed: 0, left: R.MAX_LEFT_IN_A_ROW, stopped: 'errors', waiting: 7 });
    const warned = mockLogged.filter(([level, module]) => level === 'warn' && module === 'run-detail');
    expect(warned).toHaveLength(5);
    for (const [, , fields, message] of warned) {
      expect(Object.keys(fields).sort()).toEqual(['code', 'runId', 'what']);
      expect(fields.what).toBe('files');
      // The code of the error, never its text: that names a path of the machine.
      expect(fields.code).toMatch(/^[A-Z0-9_:]+$/);
      expect(`${JSON.stringify(fields)} ${message}`).not.toContain(root);
    }
    expect(auditLines()).toEqual([expect.objectContaining({ event_type: 'run_detail_removed:runs=0:left=5:days=90' })]);
  });

  test('a pass never rejects, whatever fails; a caller that throws does not stop it', async () => {
    addRun();
    addRun({ days: 150 });
    expect(await pass({ onRunChanged: () => { throw new Error('a caller that fails'); } })).toMatchObject({ removed: 2, stopped: null });
    addRun();
    jest.spyOn(db, 'all').mockImplementation(() => { throw Object.assign(new Error('database is locked at /srv/oscar'), { code: 'ERR_SQLITE_ERROR', errcode: 5 }); });
    await expect(pass()).resolves.toMatchObject({ removed: 0, stopped: 'errors' });
    const said = mockLogged.filter(([level, module]) => level === 'error' && module === 'run-detail');
    expect(said).toEqual([['error', 'run-detail', { code: 'ERR_SQLITE_ERROR:5' }, expect.any(String)]]);
  });

  test('a pass asked while one goes is that one', async () => {
    addRun();
    const first = pass();
    const second = pass();
    expect(second).toBe(first);
    expect(await first).toMatchObject({ removed: 1 });
    expect(pass()).not.toBe(first);
  });
});

describe('the schedule', () => {
  const until = async (condition) => {
    for (let i = 0; i < 400; i += 1) {
      if (condition()) return;
      await new Promise((resolve) => { setTimeout(resolve, 5); });
    }
    throw new Error('the condition never held');
  };

  test('nothing at the start: the first pass ten minutes after it, then one an hour', () => {
    expect([R.FIRST_AFTER_MS, R.EVERY_MS, R.RETRY_MS]).toEqual([10 * 60 * 1000, 60 * 60 * 1000, 60 * 1000]);
    const timers = [];
    const real = global.setTimeout;
    jest.spyOn(global, 'setTimeout').mockImplementation((fn, ms) => { const t = real(() => undefined, 1 << 30); timers.push({ ms, t }); return t; });
    const id = addRun();
    const stop = R.schedule({ pause: noPause, root });
    expect(timers.map((x) => x.ms)).toEqual([R.FIRST_AFTER_MS]);
    // The timer does not keep the process alive.
    expect(timers[0].t.hasRef()).toBe(false);
    expect(detailOf(id)).toEqual(WHOLE);
    stop();
    for (const { t } of timers) clearTimeout(t);
  });

  test('a pass, then the next; one that stopped for runs is tried again sooner; stop() ends it', async () => {
    const id = addRun();
    const active = addRun({ days: 0, status: 'QUEUED', files: false });
    const stop = R.schedule({ firstAfterMs: 5, everyMs: 3600000, retryMs: 10, pause: noPause, root });
    try {
      // Stopped for the queued run: tried again every 10 ms, not in an hour.
      await until(() => R.counts().last_pass?.stopped === 'runs_active');
      expect(detailOf(id)).toEqual(WHOLE);
      run('DELETE FROM runs WHERE id = ?', [active]);
      await until(() => detailOf(id).removed);
      expect(R.counts().last_pass).toMatchObject({ removed: 1, stopped: null });
    } finally {
      stop();
    }
  });

  test('stop() ends it while it waits for its next pass', async () => {
    const id = addRun();
    const active = addRun({ days: 0, status: 'QUEUED', files: false });
    const stop = R.schedule({ firstAfterMs: 5, everyMs: 10, retryMs: 10, pause: noPause, root });
    await until(() => R.counts().last_pass?.stopped === 'runs_active');
    stop();
    // Nothing stands in the way any more, and no pass comes.
    run('DELETE FROM runs WHERE id = ?', [active]);
    await new Promise((resolve) => { setTimeout(resolve, 60); });
    expect(detailOf(id)).toEqual(WHOLE);
  });

  test('stop() during a pass: that pass ends, and no other follows', async () => {
    const first = addRun();
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    const stop = R.schedule({ firstAfterMs: 1, everyMs: 5, retryMs: 5, pause: () => held, root });
    // The pass is in its pause after its first run.
    await until(() => detailOf(first).removed);
    stop();
    release();
    await until(() => R.counts().last_pass !== null);
    const later = addRun();
    await new Promise((resolve) => { setTimeout(resolve, 60); });
    expect(detailOf(later)).toEqual(WHOLE);
  });

  test('server.js alone starts it, and forgets what is kept in memory of each run it changes', () => {
    const server = fs.readFileSync(path.join(SRC, 'server.js'), 'utf8');
    expect(server).toMatch(/require\('\.\/worker\/runDetailRetention'\)\.schedule\(\{\s+onRunChanged: \(runId\) => \{\s+forgetRunCountsOf\(runId\);\s+forgetDetail\(runId\);\s+forgetRunPart\(runId\);\s+\},\s+\}\);/);
    const callers = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(file);
        else if (entry.name.endsWith('.js') && /runDetailRetention'\)\.(schedule|pass)\(|[A-Za-z]\.(schedule|pass)\(/.test(fs.readFileSync(file, 'utf8'))
          && fs.readFileSync(file, 'utf8').includes('runDetailRetention')) callers.push(path.relative(SRC, file).replaceAll('\\', '/'));
      }
    };
    walk(SRC);
    expect(callers.sort()).toEqual(['server.js']);
  });
});

describe('what is kept in memory of a run it changes', () => {
  test('each of the three is forgotten for one run, and for no other', () => {
    const runsRouter = require('../../src/api/routes/runs');
    const runDetail = require('../../src/api/helpers/runDetail');
    const coverageRuns = require('../../src/api/helpers/coverageRuns');
    expect(typeof runsRouter.forgetRunCountsOf).toBe('function');
    const a = addRun();
    const b = addRun();
    const rowOf = (id) => get('SELECT id, status FROM runs WHERE id = ?', [id]);
    const first = runDetail.detailOf(rowOf(a));
    const other = runDetail.detailOf(rowOf(b));
    expect(runDetail.detailOf(rowOf(a))).toBe(first);
    runDetail.forgetDetail(a);
    expect(runDetail.detailOf(rowOf(a))).not.toBe(first);
    expect(runDetail.detailOf(rowOf(b))).toBe(other);
    expect(() => { coverageRuns.forgetRunPart(a); runsRouter.forgetRunCountsOf(a); }).not.toThrow();
  });
});
