// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * runDetailRetention.js — a run's detail is kept for a time, its result
 * without a limit (#1243, maintainer 2026-12-27).
 *
 * The DETAIL of a run is what was exchanged and written while it went: the
 * bodies and headers of its requests and answers (four columns of
 * run_requests), its log (run_events) and its report files (run_artifacts and
 * the files of data/artifacts/<run id>/). It is kept
 * RUN_DETAIL_RETENTION_DAYS days (Server Config; 90 by default, 0 keeps
 * everything).
 *
 * The RESULT of a run is kept without a limit: its row, its suites, its
 * requests by name and status, every check with its failure text, its
 * warning lines. The reports also read three things from the detail, which
 * are kept before the detail goes, so that no report moves:
 *   - what each answer said was wrong (its problem's code, title and
 *     detail), written beside its request (utils/requestProblem.js);
 *   - the warning lines of a run of before 1.11.571, copied to
 *     run_warning_lines, where the runs since have theirs
 *     (api/helpers/runWarnings.js);
 *   - the lines of the log the reports read: the offer request options
 *     (category offer_options), and a line whose first level tag is
 *     [WARNING] in a row that is not of level `warn` (the detection of the
 *     simulator's faults reads every line). They stay in run_events.
 *
 * Which runs. A run that ended (COMPLETED, FAILED, CANCELLED) more than that
 * many days ago: the date is when it ended, else when it was queued. A run
 * shared with a certifier, or with the company that operates its provider,
 * keeps its detail while the share stands. A deleted run is left as it is:
 * what a deletion does is not this module's.
 *
 * How. The server has one thread, so the pass takes one run at a time and
 * waits between two, three times as long as the run took: a quarter of the
 * thread at most. It does nothing while a run is queued or running, and
 * stops when one starts; it is tried again a minute later. For one run:
 *   1. its files are removed (never following a link; a file that is not
 *      there is not an error);
 *   2. its rows, in slices of about 20 ms, each one transaction: the report
 *      rows, each request (what its answer said was wrong is kept, then its
 *      four columns are emptied), the warning lines copied, the log, and
 *      last the mark, runs.detail_removed_at.
 * A run of ordinary size is one slice. The mark is written last and the
 * files go first, so a run is marked only once nothing of its detail is
 * left: whatever stops in between (a file that cannot be removed, a row that
 * cannot be written, the server) leaves a run the next pass takes again, and
 * every step can be made twice. In between the reports read the same: a
 * request has either what was kept of its answer or the answer itself.
 *
 * Emptied pages go to the database's free list and are used again: nothing
 * here makes the file smaller, and nothing has to.
 *
 * Started by server.js only (schedule()). Never throws out of its timer.
 */

const fs = require('node:fs');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const db = require('../db/db');
const metrics = require('../utils/metrics');
const { safeJoinUuid } = require('../utils/paths');
const { listRunFolder, removeRunFile } = require('./runFolder');
const { keptProblemOf } = require('../utils/requestProblem');
const { isWarningLine } = require('../utils/aiAnalysis');
const { withoutRequest } = require('../utils/requestOrigin');
// Loaded with the module: the pass runs from a timer, which loads nothing.
const { auditLog } = require('../api/helpers/shared');
const log = require('../utils/logger').child({ module: 'run-detail' });

const SETTING = 'RUN_DETAIL_RETENTION_DAYS';
const DEFAULT_DAYS = 90;
// The shortest time a detail is kept. What was run this month is still being
// read and discussed with the provider, and a number mistyped (9 for 90) is
// refused instead of removing nearly every detail at the next pass. 0 is not
// a short time: it keeps everything.
const MIN_DAYS = 30;
const MAX_DAYS = 3650;

const ARTIFACTS_DIR = path.resolve(__dirname, '../../data/artifacts');
const DAY_MS = 24 * 60 * 60 * 1000;

// Nothing at the server's start: the first pass comes ten minutes after it,
// then one an hour. A pass that stopped for runs is tried again a minute later.
const FIRST_AFTER_MS = 10 * 60 * 1000;
const EVERY_MS = 60 * 60 * 1000;
const RETRY_MS = 60 * 1000;

// One slice of a run's rows holds the thread about this long, checked after
// each unit: a few requests, or a few hundred log lines.
const SLICE_MS = 20;
const REQUESTS_PER_UNIT = 4;
const LOG_ROWS_PER_UNIT = 500;
// Between two runs, and between two slices of a large one: at least this
// long, and three times what was just spent. The pause is for the disk as
// much as for the thread: a run's rows hold the thread 8 ms or so, but each
// run writes some 0.7 MB to the journal and frees as much of report files,
// and a COMMIT that meets the disk busy waits for it on the thread. With
// 25 ms, 12,000 runs went in 8 minutes and 8 slices of 12,010 took more
// than 50 ms, nearly all of it in their COMMIT (one 0.6 s); with 100 ms,
// 22 minutes and none. A pass has no hour to keep, so it goes slower.
const PAUSE_MS = 100;
const PAUSE_SHARE = 3;
// The runs of a pass are found a page at a time, in the index.
const RUNS_PER_PAGE = 50;
// A pass that leaves this many runs in a row stops: something is wrong with
// the disk or the database, and the next pass tries again.
const MAX_LEFT_IN_A_ROW = 5;
// A folder inside a run's own (the files a run's pod sent, before they are
// linked) is emptied too, and no deeper.
const MAX_FOLDER_DEPTH = 2;

const FINISHED = Object.freeze(['COMPLETED', 'FAILED', 'CANCELLED']);

/**
 * How many days a run's detail is kept: Server Config's value, else the
 * environment's, else 90. 0 keeps everything. A value the page would refuse
 * reads as the default.
 */
function retentionDays() {
  const stored = String(db.getConfig('RUN_DETAIL_RETENTION_DAYS', '90') ?? '').trim();
  if (!/^\d{1,5}$/.test(stored)) return DEFAULT_DAYS;
  const days = Number(stored);
  if (days === 0) return 0;
  return days >= MIN_DAYS && days <= MAX_DAYS ? days : DEFAULT_DAYS;
}

/** The date before which a run is old enough, as the database writes dates (UTC). */
function cutoffOf(days, now = Date.now()) {
  return new Date(now - days * DAY_MS).toISOString().slice(0, 19).replace('T', ' ');
}

// ── The statements ───────────────────────────────────────────────────────────
// The date a run counts from, written as the index idx_runs_detail_kept has
// it (migration 76), and the three conditions written as SQLite must read
// them to use that index: the runs whose detail is kept, oldest first, with
// their status and their certifier's share read in the index itself.
const ENDED = 'COALESCE(completed_at, queued_at)';
const KEPT = 'FROM runs INDEXED BY idx_runs_detail_kept WHERE detail_removed_at IS NULL';
const IS_FINISHED = "status IN ('COMPLETED', 'FAILED', 'CANCELLED')";
const OPERATOR_SHARE = 'SELECT 1 FROM run_share s WHERE s.run_id = runs.id AND s.revoked_at IS NULL';
const NOT_SHARED = `shared_with_certifier_at IS NULL AND NOT EXISTS (${OPERATOR_SHARE})`;
const SHARED = `(shared_with_certifier_at IS NOT NULL OR EXISTS (${OPERATOR_SHARE}))`;

const STATEMENTS = Object.freeze({
  // The next runs of a pass: after the last one looked at, so a run the pass
  // left is not met twice.
  next: `SELECT id, ${ENDED} AS at ${KEPT}
            AND ${ENDED} >= ? AND ${ENDED} < ? AND (${ENDED} > ? OR id > ?)
            AND ${IS_FINISHED} AND ${NOT_SHARED}
          ORDER BY ${ENDED}, id LIMIT ?`,
  waiting: `SELECT COUNT(*) AS n ${KEPT} AND ${ENDED} < ? AND ${IS_FINISHED} AND ${NOT_SHARED}`,
  keptShared: `SELECT COUNT(*) AS n ${KEPT} AND ${ENDED} < ? AND ${IS_FINISHED} AND ${SHARED}`,
  withDetail: `SELECT COUNT(*) AS n ${KEPT} AND ${IS_FINISHED}`,
  // A run queued or running: the partial index of the runs waiting.
  active: "SELECT 1 AS x FROM runs INDEXED BY idx_runs_active WHERE status IN ('QUEUED', 'RUNNING') LIMIT 1",
  run: `SELECT id, status, warn_lines_kept, detail_removed_at, shared_with_certifier_at, ${ENDED} AS at,
               EXISTS (${OPERATOR_SHARE}) AS operator_share
          FROM runs WHERE id = ?`,
  reports: 'DELETE FROM run_artifacts WHERE run_id = ?',
  // A request's answer is read only where nothing was kept of it yet.
  requests: `SELECT id, problem_code, CASE WHEN problem_code IS NULL THEN response_body END AS response_body
               FROM run_requests WHERE run_id = ? AND id > ? ORDER BY id ASC LIMIT ?`,
  empty: `UPDATE run_requests
             SET request_body = NULL, request_headers = NULL, response_body = NULL, response_headers = NULL
           WHERE id = ?`,
  keepAndEmpty: `UPDATE run_requests
                    SET problem_code = ?, problem_text = ?,
                        request_body = NULL, request_headers = NULL, response_body = NULL, response_headers = NULL
                  WHERE id = ?`,
  copyWarnings: `INSERT OR IGNORE INTO run_warning_lines (event_id, run_id, request_name, message)
                 SELECT id, run_id, request_name, message FROM run_events WHERE run_id = ? AND level = 'warn'`,
  warningsKept: 'UPDATE runs SET warn_lines_kept = 1 WHERE id = ?',
  log: 'SELECT id, level, category, message FROM run_events WHERE run_id = ? AND id > ? ORDER BY id ASC LIMIT ?',
  // The lines between two kept ones (the index is by run, then by id).
  dropLog: 'DELETE FROM run_events WHERE run_id = ? AND id > ? AND id < ?',
  mark: "UPDATE runs SET detail_removed_at = datetime('now') WHERE id = ? AND detail_removed_at IS NULL",
});

/** Whether a run is queued or running now. */
function runsActive() {
  return db.get(STATEMENTS.active) !== undefined;
}

/** Whether the pass takes this run (the row of STATEMENTS.run) at this cutoff. */
function takes(run, cutoff) {
  return Boolean(run)
    && FINISHED.includes(run.status)
    && run.detail_removed_at === null
    && run.shared_with_certifier_at === null
    && Number(run.operator_share) === 0
    && typeof run.at === 'string' && run.at < cutoff;
}

// ── The files ────────────────────────────────────────────────────────────────

const notThere = (err) => err?.code === 'ENOENT';

async function lstatOrNull(file) {
  try {
    return await fs.promises.lstat(file);
  } catch (err) {
    if (notThere(err)) return null;
    throw err;
  }
}

// Removes what the folder `dir` holds, then the folder. `dir` is a real path
// already: every file goes through the helpers of a run's folder
// (worker/runFolder.js), which remove a link as the link it is.
async function emptyFolder(dir, depth) {
  let entries;
  try {
    entries = await listRunFolder(dir, { expectedDir: dir });
  } catch (err) {
    if (notThere(err)) return;
    throw err;
  }
  for (const entry of entries) {
    const inside = path.join(dir, entry.name);
    const st = entry.plain ? null : await lstatOrNull(inside);
    if (st?.isDirectory() && depth < MAX_FOLDER_DEPTH) await emptyFolder(inside, depth + 1);
    else await removeRunFile(dir, entry.name, { expectedDir: dir });
  }
  await fs.promises.rmdir(dir).catch((err) => { if (!notThere(err)) throw err; });
}

/**
 * Removes the report files of a run: what data/artifacts/<run id>/ holds,
 * and the folder. Nothing is followed: a link is removed as a link, and a
 * folder of the path that is a link is refused (ERUNFILE). What is not there
 * is not an error.
 */
async function removeFilesOf(runId, root = ARTIFACTS_DIR) {
  if (!safeJoinUuid(root, runId)) return;
  let realRoot;
  try {
    realRoot = await fs.promises.realpath(root);
  } catch (err) {
    if (notThere(err)) return;
    throw err;
  }
  const own = path.join(realRoot, runId);
  const st = await lstatOrNull(own);
  if (!st) return;
  if (st.isDirectory()) await emptyFolder(own, 1);
  else await fs.promises.unlink(own).catch((err) => { if (!notThere(err)) throw err; });
}

// ── The rows ─────────────────────────────────────────────────────────────────
// A run's rows are worked through in units, each of a bounded size, in this
// order; `work` says where the run is. The order is what lets a slice stop
// anywhere: what the reports read is kept before what it was read from goes.

// What a request's stored answer says was wrong: { code, text }.
function problemToKeep(stored) {
  const body = stored ? db.colDecrypt(stored) : null;
  return keptProblemOf(typeof body === 'string' ? body : null);
}

// Whether a log row stays: the reports read it.
function logRowStays(row) {
  if (row.category === 'offer_options') return true;
  if (row.level === 'warn') return false;   // in run_warning_lines
  const text = db.colDecrypt(row.message);
  return typeof text === 'string' && text.includes('[WARNING]') && text.split('\n').some(isWarningLine);
}

const UNITS = {
  // The rows of the report files: the files are gone already.
  reports(work) {
    db.run(STATEMENTS.reports, [work.runId]);
    work.phase = 'requests';
  },

  // A few requests: what the answer said was wrong is kept where it is not
  // yet, in the statement that empties the four columns (a row is written
  // once, and its pages freed).
  requests(work) {
    const rows = db.all(STATEMENTS.requests, [work.runId, work.after, REQUESTS_PER_UNIT]);
    for (const row of rows) {
      if (row.problem_code === null) {
        const problem = problemToKeep(row.response_body);
        db.run(STATEMENTS.keepAndEmpty, [problem.code, db.colEncrypt(problem.text), row.id]);
      } else {
        db.run(STATEMENTS.empty, [row.id]);
      }
      work.after = row.id;
    }
    if (rows.length < REQUESTS_PER_UNIT) Object.assign(work, { phase: 'warnings', after: 0 });
  },

  // The warning lines of a run that has them in its log only: copied under
  // the ids they have there, and the run marked as the runs since are, in
  // the one transaction. Before any line of the log goes.
  warnings(work) {
    if (!work.warningsKept) {
      db.run(STATEMENTS.copyWarnings, [work.runId]);
      db.run(STATEMENTS.warningsKept, [work.runId]);
      work.warningsKept = true;
    }
    work.phase = 'log';
  },

  // A few hundred lines of the log: those that stay are found, and the
  // lines between them removed.
  log(work) {
    const rows = db.all(STATEMENTS.log, [work.runId, work.after, LOG_ROWS_PER_UNIT]);
    let from = work.after;
    for (const row of rows) {
      if (!logRowStays(row)) continue;
      if (row.id > from + 1) db.run(STATEMENTS.dropLog, [work.runId, from, row.id]);
      from = row.id;
    }
    const last = rows.length ? rows.at(-1).id : work.after;
    if (last > from) db.run(STATEMENTS.dropLog, [work.runId, from, last + 1]);
    work.after = last;
    if (rows.length < LOG_ROWS_PER_UNIT) work.phase = 'mark';
  },

  // Nothing of the detail is left: the run says so, and since when.
  mark(work) {
    work.marked = db.run(STATEMENTS.mark, [work.runId]).changes > 0;
    work.done = true;
  },
};

/**
 * One slice of a run's rows: units in one transaction until the run is done
 * or about SLICE_MS are spent. Answers the milliseconds it took.
 */
function slice(work) {
  const started = performance.now();
  db.transaction(() => {
    do {
      UNITS[work.phase](work);
    } while (!work.done && performance.now() - started < SLICE_MS);
  });
  return performance.now() - started;
}

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms).unref(); });
const pauseAfter = (spentMs) => Math.max(PAUSE_MS, Math.ceil(spentMs * PAUSE_SHARE));

// What is logged of an error: its code, never its text (a path, a statement).
function codeOf(err) {
  const code = typeof err?.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(err.code) ? err.code : 'UNKNOWN';
  return Number.isInteger(err?.errcode) ? `${code}:${err.errcode}` : code;
}

/**
 * Removes the detail of one run, if the pass takes it at this cutoff.
 * Answers { state, ms }:
 *   removed      nothing of its detail is left, and the run is marked;
 *   not_taken    not a run the pass takes (not old enough, shared, done…);
 *   left         a file or a row could not be removed ({ what, code }): the
 *                run is not marked and the next pass takes it again;
 *   interrupted  `stopIf()` said to stop between two slices: as `left`.
 * `ms` is the time its rows held the thread.
 */
async function removeDetailOf(runId, { cutoff, pause = wait, stopIf = () => false, root = ARTIFACTS_DIR } = {}) {
  const run = db.get(STATEMENTS.run, [runId]);
  if (!takes(run, cutoff)) return { state: 'not_taken', ms: 0 };
  try {
    await removeFilesOf(runId, root);
  } catch (err) {
    return { state: 'left', what: 'files', code: codeOf(err), ms: 0 };
  }
  const work = { runId, warningsKept: Number(run.warn_lines_kept) === 1, phase: 'reports', after: 0, done: false, marked: false };
  const clock = metrics.runWorkClock('detail_removal');
  let ms = 0;
  try {
    for (;;) {
      const spent = clock.time(() => slice(work));
      ms += spent;
      if (work.done) break;
      await pause(pauseAfter(spent));
      if (stopIf()) return { state: 'interrupted', ms };
    }
  } catch (err) {
    return { state: 'left', what: 'rows', code: codeOf(err), ms };
  } finally {
    clock.done();
  }
  return { state: work.marked ? 'removed' : 'not_taken', ms };
}

// ── The pass ─────────────────────────────────────────────────────────────────

// The last pass, for the Server Config page: { at, days, removed, left, stopped, waiting }.
let lastPass = null;
let passing = null;

// A step that must never stop the pass: a metric, a log line, an audit line,
// what a caller forgets.
function quietly(fn) {
  try {
    return fn();
  } catch {
    return undefined;
  }
}

// One line of the audit log a pass that removed or left something, with
// counts only: no run, no company.
function auditLine(report) {
  auditLog(null, null, null, `run_detail_removed:runs=${report.removed}:left=${report.left}:days=${report.days}`,
    withoutRequest('the pass that removes the detail of old runs'));
}

// Why the pass stops before its next run, or null.
function stopReason(days) {
  if (runsActive()) return 'runs_active';
  if (retentionDays() !== days) return 'setting_changed';
  return null;
}

// What became of one run, counted in the pass's report. Answers why the pass
// stops with it, or null.
function counted(report, runId, outcome, onRunChanged) {
  if (outcome.state === 'not_taken') return null;
  // Its rows or files changed, whole or in part: what is kept in memory of
  // it is forgotten.
  quietly(() => onRunChanged(runId));
  if (outcome.state === 'interrupted') return 'runs_active';
  if (outcome.state === 'removed') {
    report.removed++;
    report.leftInARow = 0;
    quietly(() => metrics.runDetailRemoved.inc());
    return null;
  }
  report.left++;
  report.leftInARow++;
  quietly(() => log.warn({ runId, what: outcome.what, code: outcome.code }, "A run's detail could not be removed; the run is left for the next pass"));
  return report.leftInARow >= MAX_LEFT_IN_A_ROW ? 'errors' : null;
}

async function walk(report, cutoff, { pause, onRunChanged, root }) {
  let last = { at: '', id: '' };
  for (;;) {
    const first = stopReason(report.days);
    if (first) return first;
    const page = db.all(STATEMENTS.next, [last.at, cutoff, last.at, last.id, RUNS_PER_PAGE]);
    if (page.length === 0) return null;
    for (const row of page) {
      last = row;
      const before = stopReason(report.days);
      if (before) return before;
      const outcome = await removeDetailOf(row.id, { cutoff, pause, stopIf: runsActive, root });
      const after = counted(report, row.id, outcome, onRunChanged);
      if (after) return after;
      await pause(pauseAfter(outcome.ms));
    }
  }
}

async function runPass({ now = Date.now(), pause = wait, onRunChanged = () => undefined, root = ARTIFACTS_DIR } = {}) {
  const report = { at: new Date(now).toISOString(), days: null, removed: 0, left: 0, leftInARow: 0, stopped: null, waiting: 0 };
  try {
    report.days = retentionDays();
    if (report.days === 0) {
      report.stopped = 'off';
    } else {
      const cutoff = cutoffOf(report.days, now);
      try {
        report.stopped = await walk(report, cutoff, { pause, onRunChanged, root });
      } finally {
        report.waiting = Number(db.get(STATEMENTS.waiting, [cutoff])?.n) || 0;
      }
    }
  } catch (err) {
    report.stopped = 'errors';
    quietly(() => log.error({ code: codeOf(err) }, 'The pass that removes the detail of old runs stopped on an error'));
  }
  delete report.leftInARow;
  quietly(() => metrics.runDetailWaiting.set(report.waiting));
  if (report.removed > 0 || report.left > 0) {
    quietly(() => auditLine(report));
    quietly(() => log.info(report, 'The detail of old runs was removed'));
  }
  lastPass = report;
  return report;
}

/**
 * One pass: every run old enough, oldest first, until none waits, a run is
 * queued or the setting changes. Answers its report { at, days, removed,
 * left, stopped, waiting }; `stopped` is null when it reached the end, else
 * 'off', 'runs_active', 'setting_changed' or 'errors'. A pass asked while
 * one goes gets that one's report. Never rejects.
 */
function pass(options) {
  passing ??= runPass(options).finally(() => { passing = null; });
  return passing;
}

/**
 * What the Server Config page says of it: the days in use, the finished
 * runs that have their detail today, those that wait for the pass, those
 * old enough that keep it because they are shared, and the last pass. Each
 * count is read in the index of the runs whose detail is kept.
 */
function counts(now = Date.now()) {
  const days = retentionDays();
  const count = (sql, params = []) => Number(db.get(sql, params)?.n) || 0;
  const cutoff = days === 0 ? null : cutoffOf(days, now);
  return {
    days,
    with_detail: count(STATEMENTS.withDetail),
    waiting: cutoff ? count(STATEMENTS.waiting, [cutoff]) : 0,
    kept_shared: cutoff ? count(STATEMENTS.keptShared, [cutoff]) : 0,
    last_pass: lastPass ? { ...lastPass } : null,
  };
}

/**
 * The first pass ten minutes after the start, then one an hour; a pass that
 * stopped for runs or for a changed setting is tried again a minute later.
 * `options` are pass()'s. Answers how to stop it.
 */
function schedule({ firstAfterMs = FIRST_AFTER_MS, everyMs = EVERY_MS, retryMs = RETRY_MS, ...options } = {}) {
  let timer = null;
  let stopped = false;
  const SOON = new Set(['runs_active', 'setting_changed']);
  const later = (ms) => {
    if (stopped) return;
    timer = setTimeout(turn, ms);
    timer.unref();
  };
  function turn() {
    pass(options)
      .then((report) => later(SOON.has(report.stopped) ? retryMs : everyMs),
        () => later(everyMs));
  }
  later(firstAfterMs);
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

/** For tests: what the process remembers of the last pass, forgotten. */
function _forget() {
  lastPass = null;
}

module.exports = {
  retentionDays, cutoffOf, takes, removeFilesOf, removeDetailOf, pass, counts, schedule, runsActive, _forget,
  STATEMENTS, FINISHED, SETTING, DEFAULT_DAYS, MIN_DAYS, MAX_DAYS,
  FIRST_AFTER_MS, EVERY_MS, RETRY_MS, SLICE_MS, PAUSE_MS, REQUESTS_PER_UNIT, LOG_ROWS_PER_UNIT, RUNS_PER_PAGE, MAX_LEFT_IN_A_ROW,
};
