// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * coverageRuns.js — what the coverage report reads of a finished run (P4 of
 * the #221 review): how many checks it made and how many failed, its failed
 * checks (step, HTTP status, the problem code of an error answer, what each
 * saw), its steps, and the [WARNING] lines of its log.
 *
 * Two rules.
 *
 *  - A finished run is read once. Its rows never change (the runner stores
 *    everything before the final status), so what was read is kept, as JSON
 *    text and within a size (utils/sizedCache.js), and each report gets
 *    objects of its own from it. A new writer of a finished run's checks,
 *    requests or log lines must call forgetRunParts().
 *
 *  - The runs are read a few at a time, and the thread is given back between
 *    two readings once TURN_MS of work is done. The report of a campaign of
 *    some hundred scenarios used to be one block: every request and every
 *    run's log waited for it, for as long as the disk took.
 *
 * What a report may read is bounded twice: per reading of RUNS_PER_READ runs
 * (a reading that reaches a limit gives what it read and is not kept), and
 * in all (once a report holds that many, the runs after come without).
 */

const { all, colDecrypt } = require('../../db/db');
const { warningRowsOf } = require('./runWarnings');
const { problemOf } = require('../../utils/findingSuggestions');
const { createSizedCache } = require('../../utils/sizedCache');

const RUNS_PER_READ = 10;
const TURN_MS = 15;

// One reading (RUNS_PER_READ runs), at most: failed checks, steps, warning
// rows of the log, and error answers decrypted for their problem code.
const PER_READ = Object.freeze({ checks: 2500, steps: 5000, events: 2500, bodies: 250 });
// One report, in all. Until 1.11.620 the failed checks were bounded by 50,000
// for 500 runs: 200,000 leaves a campaign of 2,000 scenarios what it had.
const IN_ALL = Object.freeze({ checks: 200000, steps: 200000, events: 20000, bodies: 5000 });

// 20,000 runs is what one report reads at most (its list of runs); a run's
// part is a few thousand characters.
const MAX_KEPT = 20000;
const MAX_KEPT_CHARS = 32 * 1024 * 1024;
const kept = createSizedCache({ maxEntries: MAX_KEPT, maxChars: MAX_KEPT_CHARS });

const nextTurn = () => new Promise((resolve) => { setImmediate(resolve); });
const emptyPart = () => ({ total: 0, failed: 0, checks: [], steps: [], warnings: null, events: 0 });

// One text of SQL per statement whatever the number of runs: a short list is
// filled up with its first id (a statement is prepared once per text, and
// kept).
const MARKS = Array.from({ length: RUNS_PER_READ }, () => '?').join(',');
const filled = (ids) => [...ids, ...Array.from({ length: RUNS_PER_READ - ids.length }, () => ids[0])];

const COUNTS_SQL = `SELECT run_id, COUNT(*) AS total, SUM(CASE WHEN passed = 1 THEN 0 ELSE 1 END) AS failed
                      FROM run_assertions WHERE run_id IN (${MARKS}) GROUP BY run_id`;
const FAILED_SQL = `SELECT a.run_id, a.assertion_name, a.error_msg, a.category, a.severity, q.request_name, q.http_status, q.id AS request_id
                      FROM run_assertions a JOIN run_requests q ON q.id = a.request_id
                     WHERE a.passed = 0 AND a.run_id IN (${MARKS})
                     ORDER BY a.id ASC LIMIT ?`;
const STEPS_SQL = `SELECT run_id, request_name, http_status FROM run_requests
                    WHERE run_id IN (${MARKS}) ORDER BY id ASC LIMIT ?`;
// The problem code kept beside the request (#1243, utils/requestProblem.js),
// and the answer's body only where none was written: a request stored before
// the column, whose body is still there.
const BODIES_SQL = `SELECT id, problem_code, CASE WHEN problem_code IS NULL THEN response_body END AS response_body
                      FROM run_requests WHERE id IN (${MARKS})`;

// The rows a statement may give, and whether more were there: one more than
// the limit is asked, and left out.
function upTo(rows, limit) {
  return rows.length > limit ? { rows: rows.slice(0, limit), whole: false } : { rows, whole: true };
}

// The problem code of one error answer: the one kept beside its request,
// else (nothing written yet) the one its body says, at one decryption.
function problemCodeOfRow(row) {
  if (row.problem_code !== null && row.problem_code !== undefined) return row.problem_code;
  let body = null;
  try { body = row.response_body ? colDecrypt(row.response_body) : null; } catch { body = null; }
  return problemOf(body)?.code;
}

// The problem code of each error answer, by request id, `limit` of them at
// most (the others group without a code).
function problemCodesOf(requestIds, limit) {
  const codes = new Map();
  const ids = requestIds.slice(0, Math.max(0, limit));
  for (let i = 0; i < ids.length; i += RUNS_PER_READ) {
    const chunk = ids.slice(i, i + RUNS_PER_READ);
    for (const row of all(BODIES_SQL, filled(chunk))) {
      const code = problemCodeOfRow(row);
      if (code) codes.set(row.id, code);
    }
  }
  return { codes, read: ids.length, whole: ids.length === requestIds.length };
}

// The [WARNING] lines of one log row (its text is encrypted at rest).
function warningLinesOf(row) {
  let text = '';
  try { text = colDecrypt(row.message) || ''; } catch { text = ''; }
  return String(text).split('\n').filter((line) => line.includes('[WARNING]'));
}

/**
 * Reads these runs (RUNS_PER_READ at most) from the database, each kind
 * within `room` rows: { parts: Map(id → part), whole }. `whole` is false
 * when a limit cut something short.
 */
function readRuns(ids, room) {
  const parts = new Map(ids.map((id) => [id, emptyPart()]));
  const params = filled(ids);
  let whole = true;
  const within = (kind, read) => {
    if (room[kind] <= 0) { whole = false; return []; }
    const got = upTo(read(room[kind] + 1), room[kind]);
    whole = whole && got.whole;
    return got.rows;
  };

  for (const c of all(COUNTS_SQL, params)) {
    const part = parts.get(c.run_id);
    part.total = Number(c.total) || 0;
    part.failed = Number(c.failed) || 0;
  }

  const failed = within('checks', (limit) => all(FAILED_SQL, [...params, limit]));
  const errors = [...new Set(failed.filter((r) => Number(r.http_status) >= 400).map((r) => r.request_id))];
  const problems = problemCodesOf(errors, room.bodies);
  whole = whole && problems.whole;
  for (const { request_id: requestId, ...row } of failed) {
    row.problem_code = problems.codes.get(requestId) || null;
    parts.get(row.run_id).checks.push(row);
  }

  for (const row of within('steps', (limit) => all(STEPS_SQL, [...params, limit]))) {
    parts.get(row.run_id).steps.push({ request_name: row.request_name, http_status: row.http_status });
  }

  for (const row of within('events', (limit) => warningRowsOf(ids, limit))) {
    const part = parts.get(row.run_id);
    if (!part.warnings) part.warnings = [];
    for (const line of warningLinesOf(row)) part.warnings.push(line);
    part.events += 1;
  }
  return { parts, whole, bodies: problems.read };
}

// What is left of each kind for the next reading: the smaller of a reading's
// own limit and of what the report may still hold.
function roomFor(used, limits) {
  const room = {};
  for (const kind of Object.keys(PER_READ)) room[kind] = Math.min(limits.perRead[kind], limits.inAll[kind] - used[kind]);
  return room;
}

// A part as a report gets it: without what the report has no room left for.
function fitted(part, used, inAll) {
  if (used.checks >= inAll.checks) part.checks = [];
  if (used.steps >= inAll.steps) part.steps = [];
  if (used.events >= inAll.events) { part.warnings = null; part.events = 0; }
  used.checks += part.checks.length;
  used.steps += part.steps.length;
  used.events += part.events;
  return part;
}

// These runs (RUNS_PER_READ at most): each from what is kept, else read, and
// kept when the reading was whole.
function partsOfSome(some, used, limits) {
  const found = new Map();
  for (const id of some) {
    const text = kept.get(id);
    if (text !== undefined) found.set(id, JSON.parse(text));
  }
  const missing = some.filter((id) => !found.has(id));
  if (missing.length === 0) return found;
  const read = readRuns(missing, roomFor(used, limits));
  used.bodies += read.bodies;
  for (const [id, part] of read.parts) {
    if (read.whole) kept.set(id, JSON.stringify(part));
    found.set(id, part);
  }
  return found;
}

/**
 * The parts of these finished runs, by run id, in the order given:
 * Map(id → { total, failed, checks, steps, warnings }).
 *   checks:   the failed checks in order, each { run_id, assertion_name,
 *             error_msg, category, severity, request_name, http_status,
 *             problem_code }
 *   steps:    the requests in order, each { request_name, http_status }
 *   warnings: the [WARNING] lines of the log in order, null for a run whose
 *             log holds no warning row
 * Each call gets objects of its own. `options` is for the tests: other limits
 * (`perRead`, `inAll`), another length of turn (`turnMs`), another clock
 * (`now`).
 */
async function runPartsOf(runIds, options = {}) {
  const limits = { perRead: options.perRead || PER_READ, inAll: options.inAll || IN_ALL };
  const turnMs = options.turnMs ?? TURN_MS;
  const now = options.now || Date.now;
  const ids = [...new Set(runIds)];
  const out = new Map();
  const used = { checks: 0, steps: 0, events: 0, bodies: 0 };
  let turn = now();
  for (let i = 0; i < ids.length; i += RUNS_PER_READ) {
    if (i > 0 && now() - turn >= turnMs) {
      await nextTurn();   // one after the other, on purpose: the wait is the point
      turn = now();
    }
    const some = ids.slice(i, i + RUNS_PER_READ);
    const found = partsOfSome(some, used, limits);
    for (const id of some) {
      const part = fitted(found.get(id), used, limits.inAll);
      delete part.events;   // the report's own copy: what is kept still counts them
      out.set(id, part);
    }
  }
  return out;
}

/** Forgets every kept part (tests, and a writer of a finished run's rows). */
function forgetRunParts() {
  kept.clear();
}

/** Forgets the kept part of one run: for a writer that changes that run only. */
function forgetRunPart(runId) {
  kept.delete(runId);
}

/** What is kept: { entries, chars } (tests, and a look at the memory). */
const keptRunParts = () => kept.stats();

// The statements, for the test that reads their plans.
const STATEMENTS = Object.freeze({ counts: COUNTS_SQL, failed: FAILED_SQL, steps: STEPS_SQL, bodies: BODIES_SQL });

module.exports = { runPartsOf, forgetRunParts, forgetRunPart, keptRunParts, RUNS_PER_READ, TURN_MS, PER_READ, IN_ALL, MAX_KEPT, MAX_KEPT_CHARS, STATEMENTS };
