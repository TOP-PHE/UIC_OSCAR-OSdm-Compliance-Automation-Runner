// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * runs.js — Run management routes
 *
 * POST /v1/runs                         — submit a new run (a selection chooses what, #1029)
 * POST /v1/runs/preview                 — what a selection would run, before the launch (#1029)
 * GET  /v1/runs                         — list runs for authenticated company
 * POST /v1/runs/bulk-delete             — tester soft-delete (→ DELETION_REQUESTED)
 * POST /v1/runs/bulk-admin-action       — admin batch actions (soft_delete / confirm_delete / purge / restore)
 * GET  /v1/runs/:id                     — run detail + status
 * GET  /v1/runs/:id/logs                — log events for a run
 * GET  /v1/runs/:id/artifacts           — list artifacts
 * GET  /v1/runs/:id/artifacts/:aid      — download an artifact
 * POST /v1/runs/:id/share               — test_manager: share THIS run with certifiers (v1.10.0, issue #60)
 * DELETE /v1/runs/:id/share             — test_manager: revoke certifier access to THIS run
 * DELETE /v1/runs/:id/cancel            — cancel a queued run (not yet started)
 * DELETE /v1/runs/:id                   — tester soft-delete (→ DELETION_REQUESTED)
 *                                         admin soft-delete  (→ DELETED_BY_ADMIN)
 *
 * Deletion status lifecycle:
 *   terminal state  ──[tester delete]──►  DELETION_REQUESTED  (hidden from tester, visible to admin)
 *   terminal state  ──[admin delete]───►  DELETED_BY_ADMIN    (shown to tester flagged, full admin access)
 *   DELETION_REQUESTED ──[admin confirm/purge]──► DELETED     (permanent, hidden everywhere)
 *   DELETED_BY_ADMIN   ──[admin purge]──────────► DELETED     (permanent)
 *   DELETION_REQUESTED | DELETED_BY_ADMIN ──[admin restore]──► previous_status
 */

const express = require('express');
const fs      = require('node:fs');
const path    = require('node:path');
const rateLimit = require('express-rate-limit');
const { ipKeyGenerator } = require('express-rate-limit');
const { get, all, run: dbRun, transaction, colDecrypt } = require('../../db/db');
const { storedFramework } = require('../../utils/storedFramework');
const { requireAuth, isPlatformRole, userFromRequest } = require('../middleware/auth');
const { enforceTenant, scopedCompanyId } = require('../middleware/tenant');
const { auditLog } = require('../helpers/shared');
const { asDownload } = require('../helpers/exports');
const queue = require('../../worker/queue');
const { resolveRunList, visibleCodes } = require('../../utils/datafileOwnership');
const { getRunSelection } = require('../../utils/runSelections');
const { asRunDocument, withInlineIcon, readRunFile } = require('../../utils/runDocument');
const runner = require('../../worker/runner');
const { flushRunLogs } = require('../../worker/runLog');
const RF = require('../../utils/runFilters');
const { queuePlaces } = require('../../utils/queuePlaces');
const { facetsFor } = require('../helpers/runCandidates');
const { launchReadiness, launchDatafile, enqueueBatch, waitingRoomRefusal } = require('../helpers/runLaunch');
const { sendBatchReports, archivePlace, ARCHIVES_AT_ONCE } = require('../helpers/batchReports');
const { removedAt, goneProblem } = require('../../utils/runDetailGone');

const router = express.Router();
router.use(requireAuth, enforceTenant);

// ── Rate limit on run submission — prevents queue/disk exhaustion ────────────
// 30 batch submissions per hour per authenticated user. A batch may contain
// many scenarios, so this is generous for legitimate use but blocks abuse.
const runSubmitLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,  // 1 hour
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  // Key by user ID (from JWT) so different users don't share the limit.
  // Fallback to ipKeyGenerator() which handles IPv6 properly per express-rate-limit docs.
  keyGenerator: (req, res) => req.user?.id || ipKeyGenerator(req, res),
  message: { status: 429, title: 'Too Many Requests', detail: 'Rate limit: max 30 run submissions per hour. Wait or contact admin.' }
});

// ── Constants ─────────────────────────────────────────────────────────────────
const DELETION_STATUSES = new Set(['DELETION_REQUESTED', 'DELETED_BY_ADMIN']);

// The status a delete leaves a run in depends on who deletes it.
function deletionStatusFor(isAdmin, isTestManager) {
  if (isAdmin) return 'DELETED_BY_ADMIN';
  return isTestManager ? 'DELETED' : 'DELETION_REQUESTED';
}
const STALE_RUN_MS = 15 * 60 * 1000; // 15 minutes

// v1.11.13 — parse started_at as UTC. SQLite's datetime('now') returns a
// TZ-less UTC string ("2026-05-16 08:44:24"). Since #67 the oscar container
// runs TZ=Europe/Paris, so new Date("2026-05-16 08:44:24") was interpreted as
// Paris-local — making a run that started minutes ago look 1–2h old and
// wrongly flagging it stale (auto-cancelled on delete). Append 'Z' when the
// string carries no TZ marker so it parses as UTC regardless of container TZ.
function parseUtcTs(s) {
  if (!s) return Number.NaN;
  if (String(s).endsWith('Z') || /[+-]\d\d:?\d\d$/.test(s)) return new Date(s).getTime();
  return new Date(String(s).replace(' ', 'T') + 'Z').getTime();
}
function isRunStale(runRow) {
  const startedAt = runRow.started_at ? parseUtcTs(runRow.started_at) : 0;
  return !runRow.started_at || (Date.now() - startedAt > STALE_RUN_MS);
}

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Return the run row if it exists and is not permanently deleted.
 * companyId = null means platform-role caller (admin/certifier) — no tenant filter.
 *
 * v1.10.0 (issue #60): delegates to canUserSeeRun() — the consolidated
 * visibility helper that enforces:
 *   - tenant isolation (tester / test_manager scoped to own company)
 *   - administrator strict-mode (no read access to test data)
 *   - certifier per-run share gate (shared_with_certifier_at must be set
 *     AND the company-wide kill switch must not be flipped)
 * Returning null means "treat as not-found" — never disclose existence to
 * a user who shouldn't see the run.
 */
const { canUserSeeRun, canUserReadRun, isTester } = require('../helpers/run-access');
function validateRunOwnership(runId, _companyId, req) {
  if (!req?.user) return null;
  return canUserSeeRun(runId, req.user);
}

// #901: the read routes also admit a run shared with the reader's company
// (canUserReadRun); every other route keeps validateRunOwnership above.
function readableRun(req) {
  if (!req?.user) return null;
  return canUserReadRun(req.params.id, req.user);
}

// What a text of a shared run becomes for the company it is shared with: the
// distributor's people named by the distributor. Identity for an own run.
// For a value the answer encodes itself: a report's file is sharedFileOf()'s.
function sharedTextOf(runRow) {
  const view = runRow?.sharedView;
  if (!view) return (text) => text;
  const { replaceEmails, nameAs } = require('../../utils/sharedRunView');
  const emails = require('../helpers/run-shares').distributorEmails(view.distributor.id);
  const name = nameAs(view.distributor.name);
  return (text) => replaceEmails(text, emails, name);
}

// A report's file of a shared run, for the company it is shared with: a text
// of any size, rewritten an address at a turn of the thread (#1614). `kind`
// says what the file is ('html' or 'json'): the name is written as that kind
// of text takes it (utils/sharedRunView.js).
async function sharedFileOf(runRow, kind, bytes) {
  const view = runRow?.sharedView;
  if (!view) return bytes;
  const { replaceEmailsInTurns, nameAs } = require('../../utils/sharedRunView');
  const emails = require('../helpers/run-shares').distributorEmails(view.distributor.id);
  return Buffer.from(await replaceEmailsInTurns(bytes.toString('utf8'), emails, nameAs(view.distributor.name, kind)), 'utf8');
}

// The texts of a check and of its request that a run's data may have filled:
// in a shared run they are rewritten as the bodies are. A request's name and
// address are answered in four places, and rewritten in each: its line in the
// checks, its line in the list of requests, the request read by itself, and
// there the request it follows and those that follow it.
const CHECK_TEXTS = ['assertion_key', 'assertion_name', 'error_msg', 'expected_value', 'actual_value'];
const REQUEST_TEXTS = ['http_url', 'request_name'];
function shownTexts(row, keys, shown) {
  const out = { ...row };
  for (const key of keys) {
    if (typeof out[key] === 'string') out[key] = shown(out[key]);
  }
  return out;
}

/**
 * Determine what status to restore a run to, using its stored previous_status
 * or falling back to exit_code inference.
 */
function inferRestoreStatus(run) {
  if (run.previous_status) return run.previous_status;
  if (run.exit_code === 0)  return 'COMPLETED';
  if (run.exit_code != null) return 'FAILED';
  return 'CANCELLED';
}

// ── What a batch runs ─────────────────────────────────────────────────────────

// The run list, as before #1029: a tester's personal list, else the company's.
function runListOf(req, datafile, companyId) {
  const allCodes = (datafile.scenarios || []).map(s => s.code);
  if (req.user.role === 'company_user') {
    // v1.11.197: a tester runs their personal run list (what they ticked in Test
    // Config), limited to scenarios they can see — their own and the shared
    // ones. Until they tick anything, the Test Manager's company list is the
    // default. Another tester's ticks never change this. See
    // utils/runSelections.js and utils/datafileOwnership.js.
    const personal = getRunSelection(companyId, req.user.id);
    const fallback = datafile.scenariosToRun == null ? 'ALL' : datafile.scenariosToRun;
    return resolveRunList(personal == null ? fallback : personal, visibleCodes(datafile, req.user.email));
  }
  if (Array.isArray(datafile.scenariosToRun)) return datafile.scenariosToRun.filter(c => allCodes.includes(c));
  return allCodes;
}

// #1029: every scenario the person sees (a tester: their own and the shared ones).
function seenCodes(req, datafile) {
  if (req.user.role === 'company_user') return visibleCodes(datafile, req.user.email);
  return (datafile.scenarios || []).map(s => s.code);
}

// #1029: the base a selection cuts: every scenario seen, or the run list.
function selectionBase(req, datafile, companyId, selection) {
  return selection.base === 'list' ? runListOf(req, datafile, companyId) : seenCodes(req, datafile);
}

// The codes of a launch: the run list without a selection, else what the
// selection keeps of its base (#1029). The facets read the company's runs in
// slices, the thread free between them (#1256).
async function launchCodes(req, datafile, companyId) {
  if (req.body?.selection === undefined) return runListOf(req, datafile, companyId);
  const selection = RF.withDefaults(req.body.selection);
  const base = selectionBase(req, datafile, companyId, selection);
  return RF.selectCodes(await facetsFor(companyId, datafile, base, req.user), selection);
}

// The company a launch or its preview is for: { company } or { refusal: [status, body] }.
function launchCompany(req) {
  // A run reads the company's data file, Test Framework and endpoint: only its
  // members start one. An administrator manages companies, not their tests.
  if (req.user.role === 'certification_user' || req.user.role === 'administrator') {
    return { refusal: [403, { status: 403, title: 'Forbidden', detail: `${req.user.role} cannot start runs: a run is started by a Test Manager or tester of the company.` }] };
  }
  const selection = req.body?.selection;
  const problem = selection === undefined ? null : RF.selectionProblem(selection);
  if (problem) return { refusal: [400, { status: 400, title: 'Bad Request', detail: problem }] };
  const targetCompanyId = req.companyId;
  if (!targetCompanyId) {
    return { refusal: [400, { status: 400, title: 'Bad Request', detail: 'No company to run for.' }] };
  }
  const company = get('SELECT * FROM companies WHERE id = ?', [targetCompanyId]);
  if (!company) return { refusal: [404, { status: 404, title: 'Company not found.' }] };
  return { company, targetCompanyId };
}

// ── POST /v1/runs/preview (#1029) ─────────────────────────────────────────────
// What a selection would run, and what each value of each filter holds, before
// the launch. Nothing is written.
const runPreviewLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req, res) => req.user?.id || ipKeyGenerator(req, res),
  message: { status: 429, title: 'Too Many Requests', detail: 'Rate limit: max 60 previews a minute.' }
});

router.post('/preview', runPreviewLimiter, async (req, res) => {
  const { company, targetCompanyId, refusal } = launchCompany(req);
  if (refusal) return res.status(refusal[0]).json(refusal[1]);
  if (!company.datafile_path || !fs.existsSync(company.datafile_path)) {
    return res.status(400).json({ status: 400, title: 'Bad Request', detail: 'No data file: set one up in Test Config.' });
  }
  // The copy kept per version of the file, frozen (helpers/runLaunch.js): a
  // preview is asked at each click of a filter, and only reads it.
  let datafile;
  try {
    datafile = await launchDatafile(company.datafile_path);
  } catch (err) {
    return res.status(400).json({ status: 400, title: 'Bad Request', detail: 'Could not parse data file: ' + err.message });
  }
  const selection = RF.withDefaults(req.body?.selection);
  const base = selectionBase(req, datafile, targetCompanyId, selection).filter(code => typeof code === 'string' && code !== '');
  const preview = RF.previewOf(await facetsFor(targetCompanyId, datafile, base, req.user), selection);
  return res.json({ selection, ...preview, seen: seenCodes(req, datafile).length, runList: runListOf(req, datafile, targetCompanyId).length });
});

// The batch of a launch, once the company, the credentials and the data file
// are checked: its codes, its runs written and queued. Async because the
// facets read the company's runs in slices (#1256); Express 5 passes a
// rejection of the promise the route returns to the error handler.
async function queueBatch(req, res, { company, targetCompanyId, user, datafile, concurrentLimit }) {
  // The run list, or what the selection keeps (#1029). PR-03: a code is
  // whatever JSON was stored, and only text can be a run's scenario. An object
  // or a list cannot be written to the runs table: the insert threw and the
  // whole batch answered 500, so one tester's scenario stopped the Test
  // Manager's "ALL". Anything that is not text is left out.
  const scenarioList = (await launchCodes(req, datafile, targetCompanyId)).filter(code => typeof code === 'string' && code !== '');

  if (scenarioList.length === 0) {
    const detail = req.body?.selection === undefined
      ? 'No scenarios to run. Check scenariosToRun in your data file.'
      : 'No scenario of the data file fits this selection.';
    return res.status(400).json({ status: 400, title: 'Bad Request', detail });
  }

  // #1369: the runs this person already has queued or running, all companies
  // together, plus these, must fit under the ceiling. Refused before anything
  // is queued.
  // #1489: and the runs of the company and its providers, whoever launched
  // them, under the company's own ceiling.
  const full = waitingRoomRefusal(req.user.id, scenarioList.length, targetCompanyId);
  if (full) return res.status(full[0]).json(full[1]);

  const { batchId, runs: createdRuns } = enqueueBatch({
    companyId: targetCompanyId, userId: req.user.id, company, credentials: user, codes: scenarioList, concurrentLimit,
    // #1029 PR 3: what the batch was chosen by, for the dashboard to say it.
    selection: req.body?.selection,
  });
  return res.status(202).json({ batch_id: batchId, parallel: true, concurrent_limit: concurrentLimit, runs: createdRuns });
}

// ── POST /v1/runs ─────────────────────────────────────────────────────────────
router.post('/', runSubmitLimiter, async (req, res) => {
  const launch = launchCompany(req);
  if (launch.refusal) return res.status(launch.refusal[0]).json(launch.refusal[1]);
  const { company, targetCompanyId } = launch;
  // Endpoint suspended, endpoint, credentials or data file missing, data file
  // unreadable: the same answers as always, now in helpers/runLaunch.js.
  const ready = await launchReadiness(req.user.id, targetCompanyId);
  if (ready.refusal) return res.status(ready.refusal[0]).json(ready.refusal[1]);
  const { credentials: user, datafile, concurrentLimit } = ready;

  return queueBatch(req, res, { company, targetCompanyId, user, datafile, concurrentLimit });
});

// ── GET /v1/runs ──────────────────────────────────────────────────────────────
// The dashboard's "older batches": the runs after the last one of the page
// before, in the page's own order (queued_at, then id). A cursor that is not
// one is refused before the list is read.
function refuseBadCursor(req, res, next) {
  if (!pageCursorOf(req.query).problem) return next();
  return res.status(400).json({ status: 400, title: 'Bad Request', detail: 'before_at and before_id go together: the queued_at and id of the last run of the page before.' });
}

router.get('/', refuseBadCursor, (req, res) => {
  const limit  = Math.min(Number.parseInt(req.query.limit  || '50',  10), 200);
  const offset = Number.parseInt(req.query.offset || '0',  10);
  const { sql: cursorSql, params: cursorParams } = pageCursorOf(req.query);

  // Issue #60 (v1.10.0) — administrator role no longer reads test data, with
  // ONE narrow exception: the operational data-lifecycle queue. Admins must
  // be able to see the LIST of runs awaiting their decision (DELETION_REQUESTED
  // from testers, DELETED_BY_ADMIN flagged) so they can confirm purges or
  // restore. The list returns metadata only — when the admin tries to drill
  // into any single run, /v1/runs/:id returns 404 (canUserSeeRun blocks the
  // role). Aggregate counts live in /v1/admin/activity.
  if (req.user.role === 'administrator') {
    const adminRows = all(
      `SELECT r.id, r.company_id, c.name AS company_name, r.status,
              r.queued_at, r.started_at, r.completed_at, r.exit_code,
              r.deleted_by, r.previous_status, r.batch_id, r.scenario_code,
              u.email AS submitted_by
       FROM runs r
       JOIN users u ON u.id = r.user_id
       JOIN companies c ON c.id = r.company_id
       WHERE r.status IN ('DELETION_REQUESTED', 'DELETED_BY_ADMIN')
       ORDER BY r.queued_at DESC
       LIMIT ? OFFSET ?`,
      [limit, offset]
    );
    const adminTotal = get(
      "SELECT COUNT(*) AS n FROM runs WHERE status IN ('DELETION_REQUESTED', 'DELETED_BY_ADMIN')"
    );
    return res.json({
      total: adminTotal.n, limit, offset, runs: adminRows,
      notice: 'Administrators see the data-lifecycle queue only (pending deletions, admin-flagged runs). Per-run content access was removed in v1.10.0 (issue #60). Use the Server Activity tab for aggregate counts.'
    });
  }

  const isPlatform = isPlatformRole(req.user.role);
  const certifierList = isPlatform && !req.companyId;
  let rows, total, listed;

  // The runs are read from `runs` alone; their counts are added afterwards
  // for the rows read only (withRunCounts(), #1227).
  if (certifierList) {
    // Certifier list: per-run share gate (v1.10.0, issue #60). The
    // certifier sees ONLY runs the test_manager has explicitly shared.
    // v1.11.15: the company-wide kill-switch was removed — per-report
    // sharing (shared_with_certifier_at) is now the sole gate.
    // Administrators are short-circuited above.
    const certifierFilter = req.user.role === 'certification_user'
      ? 'AND r.shared_with_certifier_at IS NOT NULL'
      : '';
    listed = {
      sql: `SELECT r.id, r.company_id, c.name AS company_name, r.status,
              r.auth_mode_used, r.api_base_used, r.env_name_used,
              r.queued_at, r.started_at, r.completed_at, r.exit_code,
              r.deleted_by, r.previous_status, r.batch_id, r.scenario_code, r.detail_removed_at,
              u.email AS submitted_by
       FROM runs r
       JOIN users u ON u.id = r.user_id
       JOIN companies c ON c.id = r.company_id
       WHERE r.status != 'DELETED' ${certifierFilter}`,
      params: []
    };
    rows = all(`${listed.sql}${cursorSql}
       ORDER BY r.queued_at DESC, r.id DESC
       LIMIT ? OFFSET ?`, [...listed.params, ...cursorParams, limit, offset]);
    total = get(
      `SELECT COUNT(*) AS n FROM runs r JOIN companies c ON c.id = r.company_id
       WHERE r.status != 'DELETED' ${certifierFilter}`
    );
  } else {
    // Company-scoped list. Visibility within a company depends on role:
    //   - test_manager → all runs in the company (they triage/own the
    //     company's test data and can delete any run; see bulk-delete).
    //   - plain tester (company_user) → ONLY their own runs (v1.11.13).
    //     A tester previously saw teammates' runs (company-scoped) but
    //     could only delete their own, which surfaced as a confusing
    //     "Not the run owner" toast and leaked who-ran-what across the
    //     team. Testers now see strictly what they submitted.
    // (administrator is short-circuited above into the lifecycle queue;
    //  certifier is handled in the platform-role branch.)
    const isElevatedViewer = req.user.role === 'test_manager' || req.user.role === 'administrator';
    const ownScope = isElevatedViewer ? '' : ' AND r.user_id = ?';
    const ownScopeCount = isElevatedViewer ? '' : ' AND user_id = ?';
    // Tester: hide DELETION_REQUESTED (they already "deleted" it) and permanently DELETED,
    // but show DELETED_BY_ADMIN (flagged) so they know admin has marked it
    listed = {
      sql: `SELECT r.id, r.company_id, c.name AS company_name, r.status,
              r.auth_mode_used, r.api_base_used, r.env_name_used,
              r.queued_at, r.started_at, r.completed_at, r.exit_code,
              r.user_id, r.deleted_by, r.batch_id, r.scenario_code,
              r.shared_with_certifier_at, r.shared_with_certifier_by, r.detail_removed_at,
              u.email AS submitted_by
       FROM runs r
       JOIN users u ON u.id = r.user_id
       JOIN companies c ON c.id = r.company_id
       WHERE r.company_id = ?${ownScope} AND r.status NOT IN ('DELETION_REQUESTED', 'DELETED')`,
      params: isElevatedViewer ? [req.companyId] : [req.companyId, req.user.id]
    };
    rows = all(`${listed.sql}${cursorSql}
       ORDER BY r.queued_at DESC, r.id DESC
       LIMIT ? OFFSET ?`, [...listed.params, ...cursorParams, limit, offset]);
    total = get(
      `SELECT COUNT(*) AS n FROM runs WHERE company_id = ?${ownScopeCount} AND status NOT IN ('DELETION_REQUESTED', 'DELETED')`,
      isElevatedViewer ? [req.companyId] : [req.companyId, req.user.id]
    );
  }

  // #986: the dashboard groups the page by batch, so a batch the page cuts
  // was counted, listed and selected from part of its runs. With
  // whole_batches=1 the other runs of each batch on the page are added, read
  // under the same rule as the page.
  const nextBefore = nextCursorOf(rows, limit);
  if (req.query.whole_batches === '1') rows = withWholeBatches(rows, listed);
  rows = withRunCounts(rows, { operatorShares: !certifierList });
  rows = withBatchLabels(rows);

  return res.json({ total: total.n, limit, offset, runs: rows, next_before: nextBefore });
});

// before_at + before_id, both or neither, each one plain short value: the
// condition that reads after that run in the list's order. A problem when
// only one is given or either is not such a value.
function pageCursorOf(query) {
  const at = query.before_at;
  const id = query.before_id;
  if (at === undefined && id === undefined) return { problem: false, sql: '', params: [] };
  const plain = (v, max) => typeof v === 'string' && v.length > 0 && v.length <= max;
  if (!plain(at, 40) || !plain(id, 64)) return { problem: true, sql: '', params: [] };
  return { problem: false, sql: ' AND (r.queued_at < ? OR (r.queued_at = ? AND r.id < ?))', params: [at, at, id] };
}

// Where the next page starts: the last run of a full page, before
// whole_batches adds rows; null after a short page.
function nextCursorOf(rows, limit) {
  if (rows.length !== limit) return null;
  const last = rows.at(-1);
  return { at: last.queued_at, id: last.id };
}

// #1247: a finished run's reports and scenarios never change. The runner
// stores them before it writes the run's final status (steps 10 and 11), and
// nothing writes them afterwards; a deletion changes the status, a restore
// gives back the same rows. Yet the Dashboard asked for the counts of every
// run of a batch every 3 s while it went (whole batches, several hundred
// runs). So the counts of a COMPLETED or FAILED run are read once and kept,
// the least recently used going first. A CANCELLED run is not kept: an
// emergency stop writes that status while its runner may still store its
// reports. The operator share date can change at any time: never kept.
const MAX_KEPT_RUN_COUNTS = 20000;
const KEPT_RUN_STATUSES = new Set(['COMPLETED', 'FAILED']);
const keptRunCounts = new Map();
let maxKeptRunCounts = MAX_KEPT_RUN_COUNTS;

// The counts kept for this row's run, made the most recently used; undefined
// when none are kept, or the run is not finished.
function keptCountsOf(row) {
  if (!KEPT_RUN_STATUSES.has(row.status)) return undefined;
  const kept = keptRunCounts.get(row.id);
  if (kept === undefined) return undefined;
  keptRunCounts.delete(row.id);
  keptRunCounts.set(row.id, kept);
  return kept;
}

function keepRunCounts(id, counts) {
  keptRunCounts.set(id, Object.freeze({ ...counts }));
  if (keptRunCounts.size > maxKeptRunCounts) keptRunCounts.delete(keptRunCounts.keys().next().value);
}

// Every count kept is forgotten, and the bound set (tests).
function forgetRunCounts(max = MAX_KEPT_RUN_COUNTS) {
  keptRunCounts.clear();
  maxKeptRunCounts = max;
}

// The counts kept for one run are forgotten: for a writer that changes a
// finished run's reports (#1243, the pass that removes a run's detail).
function forgetRunCountsOf(runId) {
  keptRunCounts.delete(runId);
}

// The reports and scenarios of the runs `ids`, read into `counts`, 500 runs
// a statement.
function readRunCounts(ids, counts) {
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    const marks = chunk.map(() => '?').join(', ');
    for (const a of all(`SELECT run_id, COUNT(*) AS n FROM run_artifacts
                          WHERE run_id IN (${marks}) GROUP BY run_id`, chunk)) {
      counts.get(a.run_id).artifact_count = a.n;
    }
    for (const s of all(`SELECT run_id, COUNT(*) AS n, GROUP_CONCAT(DISTINCT scenario_name) AS names
                           FROM run_suites
                          WHERE scenario_name IS NOT NULL AND run_id IN (${marks}) GROUP BY run_id`, chunk)) {
      Object.assign(counts.get(s.run_id), { scenario_count: s.n, scenario_names: s.names });
    }
  }
}

// When each run of `ids` was last shared with the company that operates its
// provider, by run id.
function operatorSharesOf(ids) {
  const shared = new Map();
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    const marks = chunk.map(() => '?').join(', ');
    for (const h of all(`SELECT run_id, MAX(shared_at) AS at FROM run_share
                          WHERE revoked_at IS NULL AND run_id IN (${marks}) GROUP BY run_id`, chunk)) {
      shared.set(h.run_id, h.at);
    }
  }
  return shared;
}

// What each run of the list shows besides its own row: its reports, its
// scenarios and, for a company's list, when it was last shared with the
// company that operates the provider. Read for the rows read only (#1227):
// joined as aggregates, they were computed over every run of the database at
// each call, 0.5 to 1 s of the server's thread every 3 s while a dashboard
// watched a batch. A finished run's counts are kept (#1247).
function withRunCounts(rows, { operatorShares }) {
  if (rows.length === 0) return rows;
  const counts = new Map();
  const toRead = [];
  for (const r of rows) {
    const kept = keptCountsOf(r);
    if (kept) {
      counts.set(r.id, kept);
    } else {
      counts.set(r.id, { artifact_count: 0, scenario_count: 0, scenario_names: null });
      toRead.push(r);
    }
  }
  readRunCounts(toRead.map(r => r.id), counts);
  for (const r of toRead) {
    if (KEPT_RUN_STATUSES.has(r.status)) keepRunCounts(r.id, counts.get(r.id));
  }
  if (!operatorShares) return rows.map(r => ({ ...r, ...counts.get(r.id) }));
  const shared = operatorSharesOf(rows.map(r => r.id));
  return rows.map(r => ({ ...r, ...counts.get(r.id), shared_with_operator_at: shared.get(r.id) ?? null }));
}

// #1029 PR 3: each run of a batch chosen at launch carries what it was
// chosen by, in words (runFilters.selectionLabel()); null otherwise.
function withBatchLabels(rows) {
  const batchIds = [...new Set(rows.map(r => r.batch_id).filter(Boolean))];
  if (batchIds.length === 0) return rows;
  const labels = new Map();
  for (let i = 0; i < batchIds.length; i += 500) {
    const chunk = batchIds.slice(i, i + 500);
    for (const b of all(`SELECT batch_id, selection FROM run_batch WHERE batch_id IN (${chunk.map(() => '?').join(', ')})`, chunk)) {
      try { labels.set(b.batch_id, RF.selectionLabel(JSON.parse(b.selection))); } catch { /* a stored selection not read is said as none */ }
    }
  }
  return rows.map(r => ({ ...r, batch_label: (r.batch_id && labels.get(r.batch_id)) || null }));
}

// Every batch is at most one run per scenario of a data file; this bounds
// what one answer can add if that ever stops being true.
const WHOLE_BATCH_ROWS = 5000;

function withWholeBatches(rows, listed) {
  const batchIds = [...new Set(rows.map(r => r.batch_id).filter(Boolean))];
  if (batchIds.length === 0) return rows;
  const marks = batchIds.map(() => '?').join(', ');
  // `+r.queued_at`: ordered by the column itself, SQLite would walk every run
  // of the company in date order to find the batches' runs; ordered by an
  // expression, it reads them through the (company_id, batch_id) index and
  // sorts those few (#1227).
  const others = all(`${listed.sql} AND r.batch_id IN (${marks})
       ORDER BY +r.queued_at DESC
       LIMIT ?`, [...listed.params, ...batchIds, WHOLE_BATCH_ROWS]);
  const seen = new Set(rows.map(r => r.id));
  const added = others.filter(r => !seen.has(r.id));
  if (added.length === 0) return rows;
  return [...rows, ...added].sort((a, b) => String(b.queued_at).localeCompare(String(a.queued_at)));
}

// ── POST /v1/runs/bulk-delete — tester soft-delete (→ DELETION_REQUESTED) ────
// NOTE: must be defined BEFORE /:id routes to avoid Express swallowing it
router.post('/bulk-delete', (req, res) => {
  if (req.user.role === 'certification_user') {
    return res.status(403).json({ status: 403, title: 'Forbidden', detail: 'Certifiers cannot delete runs.' });
  }

  const { run_ids } = req.body || {};
  if (!Array.isArray(run_ids) || run_ids.length === 0) {
    return res.status(400).json({ status: 400, title: 'Bad Request', detail: 'run_ids must be a non-empty array.' });
  }
  if (run_ids.length > 50) {
    return res.status(400).json({ status: 400, title: 'Bad Request', detail: 'Maximum 50 runs per bulk delete.' });
  }

  const isAdmin  = req.user.role === 'administrator';
  const isTestManager = req.user.role === 'test_manager';
  // test_manager has elevated privileges within their company (mirrors the
  // privilege they already have over /v1/company/users): can delete any run
  // in their own company, not only runs they personally started. Tenant
  // middleware has already constrained req.companyId to the test_manager's
  // company, so this check cannot reach across companies. Closes #34.
  const isElevated = isAdmin || isTestManager;
  // Since issue #60 Phase 1, the administrator role no longer reads
  // vendor test data — confirming deletes of content they cannot see is
  // a nonsensical step. Test_manager is the data owner for their
  // company, so their delete is now permanent (status='DELETED'), not
  // soft-deletion-requested. Testers keep the soft-delete safety net
  // (DELETION_REQUESTED) since they may delete by accident; their
  // test_manager will pick up the pending queue and confirm or restore.
  const newStatus = deletionStatusFor(isAdmin, isTestManager);

  const deleted  = [];
  const skipped  = [];
  const notFound = [];

  // Batch-fetch all requested runs in one query (avoids N+1)
  const placeholders = run_ids.map(() => '?').join(',');
  const allRuns = all(`SELECT * FROM runs WHERE id IN (${placeholders}) AND status != 'DELETED'`, run_ids);
  const runMap = new Map(allRuns.map(r => [r.id, r]));

  for (const id of run_ids) {
    let runRow = runMap.get(id);
    if (runRow && req.companyId && runRow.company_id !== req.companyId) runRow = null;
    if (!runRow) { notFound.push(id); continue; }
    // The owner check comes first: a stale run is cancelled below.
    if (!isElevated && runRow.user_id !== req.user.id) {
      skipped.push({ id, reason: 'Not the run owner' });
      continue;
    }

    if (runRow.status === 'QUEUED' || runRow.status === 'RUNNING') {
      // Auto-cancel stale runs (started more than 15 minutes ago, or never started)
      if (isRunStale(runRow)) {
        // Force-cancel the zombie run so it can be deleted
        dbRun(`UPDATE runs SET status = 'CANCELLED', completed_at = datetime('now') WHERE id = ?`, [id]);
        // Continue to delete it below
      } else {
        skipped.push({ id, reason: `Run is ${runRow.status} — cancel it first` });
        continue;
      }
    }
    if (DELETION_STATUSES.has(runRow.status)) {
      skipped.push({ id, reason: `Run is already in deletion state (${runRow.status})` });
      continue;
    }
    deleted.push({ id, previousStatus: runRow.status });
  }

  if (deleted.length > 0) {
    transaction(() => {
      for (const { id, previousStatus } of deleted) {
        dbRun(
          `UPDATE runs SET status = ?, deleted_by = ?, previous_status = ? WHERE id = ?`,
          [newStatus, req.user.email, previousStatus, id]
        );
      }
    });
  }

  return res.json({ deleted: deleted.map(d => d.id), skipped, not_found: notFound, new_status: newStatus });
});

// ── Admin action handlers for bulk-admin-action ─────────────────────────────
const ADMIN_ACTION_HANDLERS = {
  soft_delete: (runRow, id) => {
    if (runRow.status === 'QUEUED' || runRow.status === 'RUNNING') {
      if (!isRunStale(runRow)) return { skip: true, reason: `Run is ${runRow.status} — cancel it first` };
      dbRun(`UPDATE runs SET status = 'CANCELLED', completed_at = datetime('now') WHERE id = ?`, [id]);
    }
    if (runRow.status === 'DELETED_BY_ADMIN') return { skip: true, reason: 'Already flagged as deleted by admin' };
    return { newStatus: 'DELETED_BY_ADMIN', previousStatus: runRow.status };
  },
  confirm_delete: (runRow, _id) => {
    if (runRow.status !== 'DELETION_REQUESTED') return { skip: true, reason: `Expected DELETION_REQUESTED, got ${runRow.status}` };
    return { newStatus: 'DELETED', previousStatus: runRow.status };
  },
  purge: (runRow, id) => {
    if (runRow.status === 'QUEUED' || runRow.status === 'RUNNING') {
      if (!isRunStale(runRow)) return { skip: true, reason: `Run is ${runRow.status} — cancel it first` };
      dbRun(`UPDATE runs SET status = 'CANCELLED', completed_at = datetime('now') WHERE id = ?`, [id]);
    }
    return { newStatus: 'DELETED', previousStatus: runRow.status };
  },
  restore: (runRow) => {
    if (!DELETION_STATUSES.has(runRow.status)) return { skip: true, reason: `Run is ${runRow.status} — only DELETION_REQUESTED or DELETED_BY_ADMIN can be restored` };
    return { newStatus: inferRestoreStatus(runRow), previousStatus: runRow.status };
  },
};

// ── POST /v1/runs/bulk-admin-action — admin batch operations ─────────────────
router.post('/bulk-admin-action', (req, res) => {
  if (req.user.role !== 'administrator') {
    return res.status(403).json({ status: 403, title: 'Forbidden', detail: 'Only administrators can perform bulk admin actions.' });
  }

  const { action, run_ids } = req.body || {};
  const VALID_ACTIONS = ['soft_delete', 'confirm_delete', 'purge', 'restore'];
  if (!VALID_ACTIONS.includes(action)) {
    return res.status(400).json({ status: 400, title: 'Bad Request', detail: `action must be one of: ${VALID_ACTIONS.join(', ')}` });
  }
  if (!Array.isArray(run_ids) || run_ids.length === 0) {
    return res.status(400).json({ status: 400, title: 'Bad Request', detail: 'run_ids must be a non-empty array.' });
  }
  if (run_ids.length > 50) {
    return res.status(400).json({ status: 400, title: 'Bad Request', detail: 'Maximum 50 runs per bulk action.' });
  }

  const processed = [];
  const skipped   = [];
  const notFound  = [];

  for (const id of run_ids) {
    const runRow = get("SELECT * FROM runs WHERE id = ? AND status != 'DELETED'", [id]);
    if (!runRow) { notFound.push(id); continue; }

    const result = ADMIN_ACTION_HANDLERS[action](runRow, id);
    if (result.skip) {
      skipped.push({ id, reason: result.reason });
      continue;
    }
    processed.push({ id, newStatus: result.newStatus, previousStatus: result.previousStatus });
  }

  if (processed.length > 0) {
    transaction(() => {
      for (const { id, newStatus, previousStatus } of processed) {
        if (newStatus === 'DELETED') {
          // Permanent — also clean up comparisons
          dbRun('DELETE FROM report_comparisons WHERE run_a_id = ? OR run_b_id = ?', [id, id]);
          dbRun(`UPDATE runs SET status = 'DELETED' WHERE id = ?`, [id]);
        } else if (DELETION_STATUSES.has(previousStatus)) {
          // Restore: clear deletion tracking fields
          dbRun(
            `UPDATE runs SET status = ?, deleted_by = NULL, previous_status = NULL WHERE id = ?`,
            [newStatus, id]
          );
        } else {
          // soft_delete: record who flagged it
          dbRun(
            `UPDATE runs SET status = ?, deleted_by = ?, previous_status = ? WHERE id = ?`,
            [newStatus, req.user.email, previousStatus, id]
          );
        }
      }
    });
  }

  return res.json({
    action,
    processed: processed.map(p => ({ id: p.id, new_status: p.newStatus })),
    skipped,
    not_found: notFound
  });
});

// ── GET /v1/runs/queue-status ─────────────────────────────────────────────────
// Returns the current queue state for the authenticated user's company.
// Must be registered BEFORE /:id to avoid Express treating "queue-status" as an ID.
// Members only: the queue lists who started each run and its scenario, and a
// platform role names any company with ?company_id= / X-Company-Id, so for an
// administrator or a certifier it would list another company's queue. Neither
// role runs tests, and no page shows them a queue.
router.get('/queue-status', (req, res) => {
  if (req.user.role === 'administrator' || req.user.role === 'certification_user') {
    return res.status(403).json({ status: 403, title: 'Forbidden', detail: 'The run queue is shown to the company\'s members only.' });
  }
  const companyId = scopedCompanyId(req);

  // The concurrent limit, from the Test Framework. The panel asks every few
  // seconds: the framework is the one kept while its stored text is the same
  // (#1726, utils/storedFramework.js), so a poll decrypts nothing.
  let concurrentLimit = 1;
  try {
    const framework = storedFramework(companyId);
    if (framework.found) concurrentLimit = framework.value.concurrentSessionLimit || 1;
  } catch (_) { /* a framework that cannot be read: one run at a time */ }

  // Get all QUEUED + RUNNING runs for this company
  const runs = all(`
    SELECT r.id, r.status, r.scenario_code, r.batch_id, r.queued_at, r.started_at,
           r.user_id, u.email AS user_email
    FROM runs r
    JOIN users u ON u.id = r.user_id
    WHERE r.company_id = ? AND r.status IN ('QUEUED', 'RUNNING')
    ORDER BY r.queued_at ASC
  `, [companyId]);

  const running = runs.filter(r => r.status === 'RUNNING');
  const places  = queuePlaces(runs);

  return res.json({
    company_id:       companyId,
    concurrent_limit: concurrentLimit,
    slots_used:       running.length,
    slots_available:  Math.max(0, concurrentLimit - running.length),
    // A tester sees where the others' runs are in the queue, not what they
    // run nor who runs them (1.11.477).
    runs: runs.map(r => queueEntry(r, req.user, places)),
  });
});

function queueEntry(r, user, places) {
  const mine = r.user_id === user.id;
  const told = mine || !isTester(user);
  return {
    id:              told ? r.id : null,
    status:          r.status,
    scenario_code:   told ? r.scenario_code : null,
    batch_id:        told ? r.batch_id : null,
    user_email:      told ? r.user_email : null,
    is_current_user: mine,
    position:        places.get(r.id) ?? null,
    queued_at:       r.queued_at,
    started_at:      r.started_at,
  };
}

// ── POST /v1/runs/stop-all ────────────────────────────────────────────────────
// Emergency stop: forcibly terminate active runs "hard but sure".
//   - QUEUED  → purged from the in-memory queue so they never start, then
//               marked CANCELLED.
//   - RUNNING → the Bruno child process is killed (SIGTERM → SIGKILL after a
//               grace period via runner.killRun), then marked CANCELLED.
// Scope (deliberately restrictive — only the platform admin can touch other
// users' runs):
//   - certification_user → 403 (cannot run or stop runs)
//   - company_user (tester) AND test_manager → only the runs THEY launched
//   - administrator → ALL active runs across EVERY company (platform-wide)
// There is no per-company "stop everyone's runs": the only cross-user power is
// the platform administrator's, and it spans the whole platform by design.
// Registered BEFORE /:id so Express doesn't treat "stop-all" as a run id.
router.post('/stop-all', (req, res) => {
  if (req.user.role === 'certification_user') {
    return res.status(403).json({ status: 403, title: 'Forbidden', detail: 'certification_user cannot stop runs.' });
  }

  const companyId = scopedCompanyId(req);
  const isAdmin   = req.user.role === 'administrator';
  const scope     = isAdmin ? 'platform' : 'own';

  // Active = QUEUED or RUNNING. Admin → platform-wide (no company/user filter);
  // everyone else → only the runs they personally started. enforceTenant has
  // already hard-locked a non-admin's company_id to their own; we also pin
  // user_id, so a tester or test_manager can never reach a teammate's run.
  const activeRuns = isAdmin
    ? all(`SELECT id, status FROM runs WHERE status IN ('QUEUED','RUNNING')`)
    : all(`SELECT id, status FROM runs WHERE company_id = ? AND user_id = ? AND status IN ('QUEUED','RUNNING')`,
        [companyId, req.user.id]);

  if (activeRuns.length === 0) {
    return res.json({ stopped: 0, running_cancelled: 0, queued_cancelled: 0, processes_killed: 0, scope });
  }

  const ids = new Set(activeRuns.map(r => r.id));

  // 1. Drop matching QUEUED jobs from the in-memory queue so the next drain
  //    cannot launch a run we are about to cancel.
  queue.purge(job => ids.has(job.runId));

  // 2. Kill running processes + mark every targeted run CANCELLED. The DB write
  //    is guarded so a run that finished between the SELECT and now is left as
  //    its real terminal status.
  let processesKilled = 0;
  let queuedCancelled = 0;
  let runningCancelled = 0;
  transaction(() => {
    for (const r of activeRuns) {
      if (r.status === 'RUNNING') {
        if (runner.killRun(r.id)) processesKilled++;
        runningCancelled++;
      } else {
        queuedCancelled++;
      }
      dbRun(
        `UPDATE runs SET status = 'CANCELLED', completed_at = datetime('now'), error_message = ?
         WHERE id = ? AND status IN ('QUEUED','RUNNING')`,
        [`Emergency-stopped by ${req.user.email}`, r.id]
      );
    }
  });

  // Audit is best-effort — never let a logging hiccup block the stop.
  try {
    auditLog(req.user.id, companyId || null, req.user.email,
      `emergency_stop:${scope}:running=${runningCancelled},queued=${queuedCancelled}`, req);
  } catch (_) { /* ignore */ }

  return res.json({
    stopped:          activeRuns.length,
    running_cancelled: runningCancelled,
    queued_cancelled:  queuedCancelled,
    processes_killed:  processesKilled,
    scope
  });
});

// ── GET /v1/runs/batch/:batchId ──────────────────────────────────────────────
// Returns all runs in a batch with aggregated status.
router.get('/batch/:batchId', (req, res) => {
  const companyId = scopedCompanyId(req);
  const batchFilter = companyId
    ? 'WHERE batch_id = ? AND company_id = ?'
    : 'WHERE batch_id = ?';
  const params = companyId ? [req.params.batchId, companyId] : [req.params.batchId];

  // `+queued_at`: sorted after the batch is read through runs(company_id,
  // batch_id). By the column itself, SQLite walks the company's runs in date
  // order to find the batch's (#1227, #221 review). The id breaks a tie, as
  // that walk did.
  const allBatchRuns = all(`
    SELECT id, status, scenario_code, queued_at, started_at, completed_at, exit_code, detail_removed_at
    FROM runs ${batchFilter}
    ORDER BY +queued_at ASC, id ASC
  `, params);
  // S4: companyId is caller-supplied for platform roles (?company_id=), and
  // this listing had no per-run share predicate — so a certifier could read
  // the ids of a tenant's unshared runs and then feed them to the report
  // endpoints. Filter through the same gate every other run read uses.
  const runs = allBatchRuns.filter(r => canUserSeeRun(r.id, req.user));

  if (runs.length === 0) {
    return res.status(404).json({ status: 404, title: 'Batch not found.' });
  }

  return res.json({
    batch_id:  req.params.batchId,
    total:     runs.length,
    completed: runs.filter(r => r.status === 'COMPLETED').length,
    running:   runs.filter(r => r.status === 'RUNNING').length,
    queued:    runs.filter(r => r.status === 'QUEUED').length,
    failed:    runs.filter(r => r.status === 'FAILED').length,
    cancelled: runs.filter(r => r.status === 'CANCELLED').length,
    runs
  });
});

// ── GET /v1/runs/batch/:batchId/reports.zip (#405) ───────────────────────────
// One-click bulk download: every run's artifacts in a batch, bundled into one
// ZIP named {sandbox}_{date}_batch-{shortid}.zip. Strictly company-scoped; each
// artifact is decrypted at-rest and added under a scenario-named entry. The
// file is sent as it is made, a report at a time (helpers/batchReports.js).
const bulkDownloadLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { status: 429, title: 'Too Many Requests', detail: 'Too many bulk downloads in a short window — please wait a moment.' }
});
router.get('/batch/:batchId/reports.zip', bulkDownloadLimiter, async (req, res) => {
  const companyId = scopedCompanyId(req);
  if (!companyId) {
    return res.status(403).json({ status: 403, title: 'Forbidden', detail: 'A company context is required to download batch reports.' });
  }

  const batchRuns = all(
    `SELECT id, scenario_code, env_name_used, queued_at, started_at, detail_removed_at
       FROM runs WHERE batch_id = ? AND company_id = ? ORDER BY +queued_at ASC, id ASC`,   // `+`: see GET /batch/:batchId
    [req.params.batchId, companyId]
  );
  // S4: the ZIP had no share predicate, so a platform caller supplying
  // ?company_id= received the complete decrypted report artifacts for every run
  // in the batch — including the ones the test_manager had deliberately not
  // shared. Same gate as everywhere else.
  const runs = batchRuns.filter(r => canUserSeeRun(r.id, req.user));
  if (!runs.length) return res.status(404).json({ status: 404, title: 'Batch not found.' });

  // The file takes the time its reader takes: one account is sent a few at a
  // time, and each report is read for the caller as stored then, as a request
  // made at that moment would be answered.
  const done = archivePlace(req.user.id);
  if (!done) {
    res.setHeader('Retry-After', '30');
    return res.status(429).json({ status: 429, title: 'Too Many Requests', detail: `${ARCHIVES_AT_ONCE} archives of reports are already being sent to this account. Wait for one to end.` });
  }
  const mayRead = (run) => {
    const user = userFromRequest(req);
    return Boolean(user && canUserSeeRun(run.id, user));
  };
  try {
    // The archive is an export from its first report on (#1682).
    const begin = (fileName) => asDownload(req, res, 'batchReports', { companyId, what: req.params.batchId, filename: fileName });
    return await sendBatchReports(res, runs, req.params.batchId, { mayRead, begin });
  } finally {
    done();
  }
});

// ── GET /v1/runs/:id ──────────────────────────────────────────────────────────
router.get('/:id', (req, res) => {
  const runRow = readableRun(req);
  if (!runRow) return res.status(404).json({ status: 404, title: 'Run not found.' });
  if (runRow.sharedView) return res.json(require('../../utils/sharedRunView').sharedRunRow(runRow, runRow.sharedView));
  // The intrusion attempt this run met, if any: kind, step and time only.
  const intrusion = get('SELECT kind, step, detected_at FROM security_event WHERE run_id = ?', [runRow.id]) || null;
  return res.json({ ...runRow, intrusion });
});

// ── GET /v1/runs/:id/logs ─────────────────────────────────────────────────────
router.get('/:id/logs', (req, res) => {
  const runRow = readableRun(req);
  if (!runRow) return res.status(404).json({ status: 404, title: 'Run not found.' });

  // #1243: the log is part of a run's detail. Once it is no longer kept the
  // answer says so, and gives none of the few lines the reports still read.
  if (removedAt(runRow)) {
    return res.json({ run_id: req.params.id, status: runRow.status, events: [], has_more: false, detail_removed_at: removedAt(runRow) });
  }

  // The lines still waiting to be written are written first (#1210), so a
  // running run's log shows every line logged until now.
  flushRunLogs();

  const since  = req.query.since_id ? Number.parseInt(req.query.since_id, 10) : 0;

  // Build query with optional filters (backward-compatible).
  // NOTE (Phase 2 of issue #60, v1.11.0): the `message` column is now
  // encrypted at rest. Server-side LIKE no longer matches encrypted
  // ciphertext, so when ?search= is present we fetch a wider window and
  // filter post-decrypt in Node. Metadata filters (category/phase/suite)
  // remain plaintext and continue to work in SQL — that's the whole point
  // of leaving structural columns unencrypted.
  let sql = `SELECT id, ts, level, message, category, phase, suite_name, request_name, http_status
             FROM run_events WHERE run_id = ? AND id > ?`;
  const params = [req.params.id, since];

  if (req.query.category) { sql += ' AND category = ?'; params.push(req.query.category); }
  if (req.query.phase)    { sql += ' AND phase = ?';    params.push(req.query.phase); }
  if (req.query.suite)    { sql += ' AND suite_name = ?'; params.push(req.query.suite); }

  // When searching, pull a wider window (5×) and post-filter in Node after
  // decrypting message. Caps the fetch at 5000 rows so a runaway log
  // doesn't blow up memory.
  const wantSearch = !!req.query.search;
  const sqlLimit = wantSearch ? 5000 : 500;
  sql += ` ORDER BY id ASC LIMIT ${sqlLimit}`;

  const rows = all(sql, params);
  // Transparent decrypt of the message column (handles legacy plaintext).
  const shown = sharedTextOf(runRow);
  const events = rows.map(r => ({ ...r, message: shown(colDecrypt(r.message)) }));

  let filtered = events;
  if (wantSearch) {
    const needle = String(req.query.search).toLowerCase();
    filtered = events.filter(e => String(e.message || '').toLowerCase().includes(needle)).slice(0, 500);
  }

  // #343 followup (v1.11.117): tell the client whether more rows are waiting
  // behind the cursor. The SQL fetch is capped (500 / 5000-when-searching);
  // a full page means the backlog probably continues. Without this flag the
  // dashboard stopped polling the moment the run reached a terminal status
  // and silently stranded everything past the first page — a FAILED run
  // opened after the fact showed only its first ~500 log lines ("log stops
  // before the offer request" symptom).
  const hasMore = rows.length === sqlLimit;

  return res.json({ run_id: req.params.id, status: runRow.status, events: filtered, has_more: hasMore });
});

// A request's line in the checks of a run: what the run page shows of it, and
// none of its bodies, headers or context, which GET /:id/requests/:reqId
// gives one request at a time (#221 review, P9). These are the columns SQLite
// stores before the bodies. A column stored after them (parent_request_id)
// costs the walk of every page the bodies fill, and is not asked here.
const REQUEST_LINE_COLUMNS = [
  'id', 'suite_id', 'run_id', 'company_id', 'request_name', 'http_method', 'http_url', 'http_status',
  'duration_ms', 'total', 'passed', 'failed', 'result', 'created_at', 'vendor_capability',
];
const REQUEST_LINES_SQL = `SELECT ${REQUEST_LINE_COLUMNS.join(', ')} FROM run_requests WHERE suite_id = ? ORDER BY id ASC`;

// ── GET /v1/runs/:id/assertions ──────────────────────────────────────────────
// Returns structured assertion results in a 3-level hierarchy: suites → requests → assertions.
// Supports filtering by status, category, domain, and suite.
router.get('/:id/assertions', (req, res) => {
  const runRow = readableRun(req);
  if (!runRow) return res.status(404).json({ status: 404, title: 'Run not found.' });
  const shown = sharedTextOf(runRow);

  const { status: statusFilter, category, domain, suite } = req.query;

  // Get suites
  let suiteSql = 'SELECT * FROM run_suites WHERE run_id = ?';
  const suiteParams = [req.params.id];
  if (suite) { suiteSql += ' AND suite_name = ?'; suiteParams.push(suite); }
  suiteSql += ' ORDER BY id ASC';
  const suites = all(suiteSql, suiteParams);

  // Build nested response: each request's line and its checks. Nothing here
  // is encrypted at rest, so nothing is decrypted.
  const result = suites.map(s => {
    const requests = all(REQUEST_LINES_SQL, [s.id]);

    const enrichedRequests = requests.map(r => {
      let assertSql = 'SELECT * FROM run_assertions WHERE request_id = ?';
      const assertParams = [r.id];
      if (statusFilter === 'passed') { assertSql += ' AND passed = 1'; }
      else if (statusFilter === 'failed') { assertSql += ' AND passed = 0'; }
      if (category) { assertSql += ' AND category = ?'; assertParams.push(category); }
      if (domain) { assertSql += ' AND domain = ?'; assertParams.push(domain); }
      assertSql += ' ORDER BY id ASC';
      const assertions = all(assertSql, assertParams).map((a) => shownTexts(a, CHECK_TEXTS, shown));
      return { ...shownTexts(r, REQUEST_TEXTS, shown), assertions };
    });

    return { ...s, requests: enrichedRequests };
  });

  // Summary
  const summary = get(`
    SELECT COUNT(*) as total,
           SUM(CASE WHEN passed = 1 THEN 1 ELSE 0 END) as passed,
           SUM(CASE WHEN passed = 0 THEN 1 ELSE 0 END) as failed
    FROM run_assertions WHERE run_id = ?
  `, [req.params.id]) || { total: 0, passed: 0, failed: 0 };

  // Category breakdown
  const byCategory = all(`
    SELECT category, COUNT(*) as total,
           SUM(CASE WHEN passed = 1 THEN 1 ELSE 0 END) as passed,
           SUM(CASE WHEN passed = 0 THEN 1 ELSE 0 END) as failed
    FROM run_assertions WHERE run_id = ?
    GROUP BY category ORDER BY failed DESC, total DESC
  `, [req.params.id]);

  // Domain breakdown
  const byDomain = all(`
    SELECT domain, COUNT(*) as total,
           SUM(CASE WHEN passed = 1 THEN 1 ELSE 0 END) as passed,
           SUM(CASE WHEN passed = 0 THEN 1 ELSE 0 END) as failed
    FROM run_assertions WHERE run_id = ?
    GROUP BY domain ORDER BY failed DESC, total DESC
  `, [req.params.id]);

  return res.json({
    run_id: req.params.id,
    summary,
    by_category: byCategory,
    by_domain: byDomain,
    suites: result
  });
});

// ── GET /v1/runs/:id/requests ─────────────────────────────────────────────────
// HTTP traffic listing for a run. Returns one row per request_name with
// metadata only (no bodies) so the caller can render a navigable list.
// Bodies are loaded lazily via GET /v1/runs/:id/requests/:reqId.
//
// Query params:
//   ?status_filter=failed   — only requests that failed (4xx/5xx) or had
//                             at least one failed assertion
//   ?status_filter=non2xx   — only HTTP non-2xx (regardless of assertions)
//   ?status_filter=all      — everything (default)
//   ?scenario=CODE          — limit to one scenario (matches run_suites.scenario_name)
router.get('/:id/requests', (req, res) => {
  const runRow = readableRun(req);
  if (!runRow) return res.status(404).json({ status: 404, title: 'Run not found.' });

  const { status_filter: filter = 'all', scenario } = req.query;

  let sql = `
    SELECT rq.id,
           rq.suite_id,
           s.scenario_name,
           s.suite_name,
           rq.request_name,
           rq.http_method,
           rq.http_url,
           rq.http_status,
           rq.duration_ms,
           rq.parent_request_id,
           rq.passed,
           rq.failed,
           CASE WHEN rq.request_body  IS NOT NULL THEN 1 ELSE 0 END AS has_request_body,
           CASE WHEN rq.response_body IS NOT NULL THEN 1 ELSE 0 END AS has_response_body
      FROM run_requests rq
      JOIN run_suites s ON s.id = rq.suite_id
     WHERE rq.run_id = ?`;
  const params = [req.params.id];

  if (scenario) { sql += ' AND s.scenario_name = ?'; params.push(scenario); }
  if (filter === 'failed') {
    // Failed = HTTP non-2xx OR at least one failed assertion on this request
    sql += ' AND (rq.http_status IS NULL OR rq.http_status < 200 OR rq.http_status >= 300 OR rq.failed > 0)';
  } else if (filter === 'non2xx') {
    sql += ' AND (rq.http_status IS NULL OR rq.http_status < 200 OR rq.http_status >= 300)';
  }
  sql += ' ORDER BY rq.id ASC';

  const shown = sharedTextOf(runRow);
  const requests = all(sql, params).map((r) => shownTexts(r, REQUEST_TEXTS, shown));
  return res.json({
    run_id: req.params.id,
    total: requests.length,
    filter,
    scenario: scenario || null,
    // #1243: since when the bodies and headers of these requests are gone.
    detail_removed_at: removedAt(runRow),
    requests
  });
});

// ── GET /v1/runs/:id/requests/:reqId ─────────────────────────────────────────
// Full HTTP traffic for a single request: bodies + headers + chain links.
// Bodies returned as strings exactly as stored (JSON or truncated marker);
// the UI parses them client-side so we don't fail if a vendor returns
// non-JSON. Parent and children are returned as compact summaries (no bodies)
// so the client can render "← parent" / "→ children" navigation.
router.get('/:id/requests/:reqId', (req, res) => {
  const runRow = readableRun(req);
  if (!runRow) return res.status(404).json({ status: 404, title: 'Run not found.' });

  // Tenant scope: the request row must belong to this run (which we just
  // validated belongs to the caller).
  const reqRow = get(
    `SELECT rq.*, s.scenario_name, s.suite_name
       FROM run_requests rq
       JOIN run_suites s ON s.id = rq.suite_id
      WHERE rq.id = ? AND rq.run_id = ?`,
    [req.params.reqId, req.params.id]
  );
  if (!reqRow) return res.status(404).json({ status: 404, title: 'Request not found.' });

  // Decrypt the at-rest-encrypted body + header + context columns before
  // shaping the response (Phase 2 of issue #60). Legacy plaintext rows
  // pass through colDecrypt() unchanged.
  const shown = sharedTextOf(runRow);
  reqRow.request_body     = shown(colDecrypt(reqRow.request_body));
  reqRow.request_headers  = shown(colDecrypt(reqRow.request_headers));
  reqRow.response_body    = shown(colDecrypt(reqRow.response_body));
  reqRow.response_headers = shown(colDecrypt(reqRow.response_headers));
  reqRow.context          = shown(colDecrypt(reqRow.context));
  // What is kept of the answer's problem beside the request (#1243) is the
  // reports' own: the answer's body above says it while the body is kept.
  delete reqRow.problem_code;
  delete reqRow.problem_text;

  // Parent (if any) — compact summary
  let parent = null;
  if (reqRow.parent_request_id) {
    parent = get(
      `SELECT rq.id, rq.request_name, rq.http_method, rq.http_url, rq.http_status,
              s.scenario_name
         FROM run_requests rq
         JOIN run_suites s ON s.id = rq.suite_id
        WHERE rq.id = ? AND rq.run_id = ?`,
      [reqRow.parent_request_id, req.params.id]
    );
  }

  // Children — requests pointing to this one as their parent
  const children = all(
    `SELECT rq.id, rq.request_name, rq.http_method, rq.http_url, rq.http_status,
            s.scenario_name
       FROM run_requests rq
       JOIN run_suites s ON s.id = rq.suite_id
      WHERE rq.parent_request_id = ? AND rq.run_id = ?
      ORDER BY rq.id ASC`,
    [reqRow.id, req.params.id]
  );

  // The request's own name and address, and those of the requests around it,
  // as its bodies above. A request that follows none keeps `parent` as it is.
  const named = (row) => row && shownTexts(row, REQUEST_TEXTS, shown);
  return res.json({
    request: named(reqRow),
    parent: named(parent),
    children: children.map(named),
    // #1243: since when this request's bodies and headers are gone.
    detail_removed_at: removedAt(runRow)
  });
});

// ── GET /v1/runs/:id/artifacts ────────────────────────────────────────────────
router.get('/:id/artifacts', (req, res) => {
  const runRow = readableRun(req);
  if (!runRow) return res.status(404).json({ status: 404, title: 'Run not found.' });

  const artifacts = all(`SELECT id, type, filename FROM run_artifacts WHERE run_id = ?`, [req.params.id]);
  // #1243: since when the report files are gone.
  return res.json({ run_id: req.params.id, artifacts, detail_removed_at: removedAt(runRow) });
});

// ── GET /v1/runs/:id/artifacts/:aid ──────────────────────────────────────────
// Each call reads a file and decrypts it: 300 a minute per address, the
// ceiling of the other file downloads (fileDownloadLimiter in server.js).
const artifactReadLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
  message: { status: 429, title: 'Too Many Requests', detail: 'Too many file downloads in a short window. Slow down or wait a minute.' }
});
router.get('/:id/artifacts/:aid', artifactReadLimiter, async (req, res) => {
  const runRow = readableRun(req);
  if (!runRow) return res.status(404).json({ status: 404, title: 'Run not found.' });

  const artifact = get(`SELECT * FROM run_artifacts WHERE id = ? AND run_id = ?`, [req.params.aid, req.params.id]);
  // #1243: a report of a run whose detail is no longer kept: 404 as for any
  // report that is not there, saying why.
  if (!artifact && removedAt(runRow)) return res.status(404).json(goneProblem(404, runRow));
  if (!artifact) return res.status(404).json({ status: 404, title: 'Artifact not found.' });

  // Security: verify artifact path is inside the artifacts directory (prevent path traversal)
  const SAFE_ARTIFACTS_DIR = path.resolve(__dirname, '../../../data/artifacts');
  const safePath = path.resolve(artifact.path);
  if (!safePath.startsWith(SAFE_ARTIFACTS_DIR + path.sep)) {
    return res.status(403).json({ status: 403, title: 'Forbidden', detail: 'Artifact path outside allowed directory.' });
  }
  if (!fs.existsSync(safePath)) return res.status(404).json({ status: 404, title: 'Artifact file missing on server.' });

  // Phase 2 of issue #60 (v1.11.0) — artifacts are encrypted at rest. The
  // helper handles both new (encrypted) and legacy plaintext files
  // transparently via the OSCAR1 magic-header check. A file of a run holds
  // up to 100 MB: it is read off the thread, a part at a time (#1614).
  let plaintext;
  try { plaintext = await readRunFile(safePath); }
  catch (err) {
    // The reason goes to the server's log: it can hold a path of the machine.
    require('../../utils/logger').warn({ err: err.message, run: req.params.id }, 'a stored report could not be read');
    return res.status(500).json({ status: 500, title: 'Decryption failed', detail: 'The stored file could not be read.' });
  }

  const mime = artifact.type === 'html_report' ? 'text/html' : 'application/json';
  const form = mime === 'text/html' ? 'html' : 'json';
  plaintext = await sharedFileOf(runRow, form, plaintext);
  if (mime === 'text/html') plaintext = withInlineIcon(plaintext);
  res.setHeader('Content-Type', mime);
  asRunDocument(res);
  asDownload(req, res, 'runReport', { companyId: runRow.company_id, what: `${runRow.id}:${form}`, filename: artifact.filename, inline: true });
  res.setHeader('Content-Length', String(plaintext.length));
  return res.end(plaintext);
});

// ── POST /v1/runs/:id/share — share THIS run with certifiers (v1.10.0) ──────
// Test manager opt-in: mark a single completed run as visible to certifiers.
// As of v1.11.15 this is the SOLE certifier-visibility mechanism — the old
// company-wide share_reports_with_certifier toggle was removed, so a run is
// certifier-visible iff shared_with_certifier_at IS NOT NULL. Driven from the
// dashboard per-row share control (and still available on the run-detail page).
//
// Restrictions:
//   - A test_manager of the run's owning company, or the tester whose run it
//     is (1.11.477), can share.
//   - Run must be in a terminal status (COMPLETED / FAILED / CANCELLED).
//     Sharing in-progress runs is meaningless and would leak partial state.
//
// Audit-logged with the run id and the actor's email.
router.post('/:id/share', (req, res) => {
  if (!sharesWithCertifiers(req.user)) {
    return res.status(403).json({ status: 403, title: 'Forbidden',
      detail: 'Only a Test Manager, or the tester whose run it is, can share a run with certifiers.' });
  }
  // Tenant scope: a test_manager can only share runs of their own company or
  // of its providers (#540) — the run-visibility rule, which answers 404.
  const runRow = canUserSeeRun(req.params.id, req.user);
  if (!runRow) {
    return res.status(404).json({ status: 404, title: 'Run not found.' });
  }
  if (!sharesRun(req.user, runRow)) {
    return res.status(403).json({ status: 403, title: 'Forbidden', detail: NOT_THEIR_RUN });
  }
  if (!['COMPLETED', 'FAILED', 'CANCELLED'].includes(runRow.status)) {
    return res.status(409).json({ status: 409, title: 'Conflict',
      detail: `Run is ${runRow.status} — sharing is only allowed once a run reaches a terminal status.` });
  }

  shareWithCertifier(req, runRow);
  const updated = get('SELECT id, shared_with_certifier_at, shared_with_certifier_by FROM runs WHERE id = ?', [req.params.id]);
  return res.json({ ok: true, run: updated });
});

// Who may share a run with certifiers: a Test Manager, any run of the
// company; a tester, their own (1.11.477). A tester also reads the Test
// Managers' runs and the API accounts' (run-access.js): reading is not
// sharing, so sharesRun() looks at whose run it is.
const sharesWithCertifiers = (user) => user.role === 'test_manager' || isTester(user);
const sharesRun = (user, runRow) => user.role === 'test_manager' || runRow.user_id === user.id;
const NOT_THEIR_RUN = 'A tester shares their own runs with certifiers; this one is a Test Manager\'s or an API account\'s.';

// One run shared with certifiers, audited (the run page, a Dashboard row and a
// batch, #1041). The caller checks the role, the run's visibility and status.
function shareWithCertifier(req, runRow) {
  dbRun(
    `UPDATE runs
        SET shared_with_certifier_at = datetime('now'),
            shared_with_certifier_by = ?
      WHERE id = ?`,
    [req.user.email, runRow.id]
  );
  auditLog(req.user.id, runRow.company_id, req.user.email, `run_shared_with_certifier:${runRow.id}`, req);
}

function unshareWithCertifier(req, runRow) {
  dbRun(
    `UPDATE runs SET shared_with_certifier_at = NULL, shared_with_certifier_by = NULL WHERE id = ?`,
    [runRow.id]
  );
  auditLog(req.user.id, runRow.company_id, req.user.email, `run_unshared_with_certifier:${runRow.id}`, req);
}

// ── DELETE /v1/runs/:id/share — revoke certifier access to THIS run ──────────
// Test manager or the run's tester unshares: certifiers immediately lose access. Audit-logged.
router.delete('/:id/share', (req, res) => {
  if (!sharesWithCertifiers(req.user)) {
    return res.status(403).json({ status: 403, title: 'Forbidden',
      detail: 'Only a Test Manager, or the tester whose run it is, can stop sharing a run with certifiers.' });
  }
  const runRow = canUserSeeRun(req.params.id, req.user);
  if (!runRow) {
    return res.status(404).json({ status: 404, title: 'Run not found.' });
  }
  if (!sharesRun(req.user, runRow)) {
    return res.status(403).json({ status: 403, title: 'Forbidden', detail: NOT_THEIR_RUN });
  }
  unshareWithCertifier(req, runRow);
  return res.json({ ok: true, run: { id: req.params.id, shared_with_certifier_at: null } });
});

// ── #901: share runs of a provider with the company that operates it ─────────
// A Test Manager of the distributor, for runs of a provider linked to that
// company with the link accepted (company-providers.js /
// company-run-shares.js). Terminal runs only, as for certifiers. The company
// shared with reads them through canUserReadRun(); nothing here widens who may
// change a run.
const TERMINAL = new Set(['COMPLETED', 'FAILED', 'CANCELLED']);

// The accepted operator of the run's provider, or a refusal { status, detail }.
function shareTargetOf(runRow) {
  const { operatorLinkOf } = require('../helpers/run-shares');
  const company = get('SELECT parent_id FROM companies WHERE id = ?', [runRow.company_id]);
  if (!company?.parent_id) return { status: 409, detail: 'Only runs of a provider can be shared with the company that operates it.' };
  const link = operatorLinkOf(runRow.company_id);
  if (!link) return { status: 409, detail: 'This provider is linked to no company (Providers page).' };
  if (link.status !== 'accepted') return { status: 409, detail: `The company this provider is linked to has not accepted the link (${link.status}).` };
  return { companyId: link.operator_id };
}

// One transaction for the runs given: a share and its audit line were two
// commits a run (#221 review, P7), and a batch is shared whole or not at all.
function shareRuns(req, runRows) {
  const results = [];
  transaction(() => shareEach(req, runRows, results));
  return results;
}

function shareEach(req, runRows, results) {
  for (const runRow of runRows) {
    const target = shareTargetOf(runRow);
    if (!target.companyId) { results.push({ id: runRow.id, shared: false, reason: target.detail }); continue; }
    if (!TERMINAL.has(runRow.status)) { results.push({ id: runRow.id, shared: false, reason: `Run is ${runRow.status}.` }); continue; }
    dbRun(`INSERT INTO run_share (run_id, company_id, shared_by, shared_at, revoked_by, revoked_at)
           VALUES (?, ?, ?, datetime('now'), NULL, NULL)
           ON CONFLICT(run_id, company_id) DO UPDATE SET shared_by = excluded.shared_by, shared_at = excluded.shared_at,
             revoked_by = NULL, revoked_at = NULL`, [runRow.id, target.companyId, req.user.id]);
    auditLog(req.user.id, runRow.company_id, req.user.email, `run_shared_with_operator:${runRow.id}:${target.companyId}`, req);
    results.push({ id: runRow.id, shared: true });
  }
}

function unshareRuns(req, runRows) {
  const results = [];
  transaction(() => {
    for (const runRow of runRows) {
      const done = dbRun(`UPDATE run_share SET revoked_by = ?, revoked_at = datetime('now')
                           WHERE run_id = ? AND revoked_at IS NULL`, [req.user.id, runRow.id]);
      if (done?.changes) auditLog(req.user.id, runRow.company_id, req.user.email, `run_unshared_with_operator:${runRow.id}`, req);
      results.push({ id: runRow.id, shared: false });
    }
  });
  return results;
}

function requireSharingTestManager(req, res) {
  if (req.user.role !== 'test_manager') {
    res.status(403).json({ status: 403, title: 'Forbidden', detail: 'Only Test Managers share runs.' });
    return false;
  }
  return true;
}

router.post('/:id/share-with-operator', (req, res) => {
  if (!requireSharingTestManager(req, res)) return;
  const runRow = canUserSeeRun(req.params.id, req.user);
  if (!runRow) return res.status(404).json({ status: 404, title: 'Run not found.' });
  const [result] = shareRuns(req, [runRow]);
  if (!result.shared) return res.status(409).json({ status: 409, title: 'Conflict', detail: result.reason });
  return res.json({ ok: true, run: result });
});

router.delete('/:id/share-with-operator', (req, res) => {
  if (!requireSharingTestManager(req, res)) return;
  const runRow = canUserSeeRun(req.params.id, req.user);
  if (!runRow) return res.status(404).json({ status: 404, title: 'Run not found.' });
  return res.json({ ok: true, run: unshareRuns(req, [runRow])[0] });
});

// The whole batch, as far as the caller may see it. It is read through
// runs(company_id, batch_id), the one index that names a batch: by `batch_id`
// alone, every run of every company was read (#221 review, P7). The companies
// are the family of the request's company (the distributor and its
// providers): a member sees a run of no other, so the runs found are the
// same, and canUserSeeRun() still decides run by run. `+queued_at` keeps the
// planner on that index (#1227).
const BATCH_RUNS_SQL = `SELECT id FROM runs
                         WHERE company_id IN (SELECT id FROM companies WHERE id = ? OR parent_id = ?)
                           AND batch_id = ?
                         ORDER BY +queued_at ASC`;

function batchRunsOf(req) {
  const top = get('SELECT parent_id FROM companies WHERE id = ?', [req.companyId])?.parent_id || req.companyId;
  return all(BATCH_RUNS_SQL, [top, top, req.params.batchId])
    .map((r) => canUserSeeRun(r.id, req.user)).filter(Boolean);
}

router.post('/batch/:batchId/share-with-operator', (req, res) => {
  if (!requireSharingTestManager(req, res)) return;
  const runs = batchRunsOf(req);
  if (!runs.length) return res.status(404).json({ status: 404, title: 'Batch not found.' });
  const results = shareRuns(req, runs);
  return res.json({ shared: results.filter((r) => r.shared).length, runs: results });
});

router.delete('/batch/:batchId/share-with-operator', (req, res) => {
  if (!requireSharingTestManager(req, res)) return;
  const runs = batchRunsOf(req);
  if (!runs.length) return res.status(404).json({ status: 404, title: 'Batch not found.' });
  return res.json({ runs: unshareRuns(req, runs) });
});

// ── #1041: share a whole batch with certifiers ──────────────────────────────
// Every run of the batch the Test Manager may see (batchRunsOf()); only the
// finished ones are shared, the others come back with their reason. Already
// shared runs keep who shared them and when. One audit event per run changed.
router.post('/batch/:batchId/share', (req, res) => {
  if (!sharesWithCertifiers(req.user)) {
    return res.status(403).json({ status: 403, title: 'Forbidden',
      detail: 'Only a Test Manager, or the tester whose run it is, can share a run with certifiers.' });
  }
  const seen = batchRunsOf(req);
  if (!seen.length) return res.status(404).json({ status: 404, title: 'Batch not found.' });
  // A tester's part of a batch is the runs they started (sharesRun()).
  const runs = seen.filter((runRow) => sharesRun(req.user, runRow));
  if (!runs.length) return res.status(403).json({ status: 403, title: 'Forbidden', detail: NOT_THEIR_RUN });
  let results;
  // One transaction for the batch (P7): shared whole, or not at all.
  transaction(() => {
    results = runs.map((runRow) => {
      if (!TERMINAL.has(runRow.status)) return { id: runRow.id, shared: false, reason: `Run is ${runRow.status}.` };
      if (!runRow.shared_with_certifier_at) shareWithCertifier(req, runRow);
      return { id: runRow.id, shared: true };
    });
  });
  return res.json({ shared: results.filter((r) => r.shared).length, runs: results });
});

router.delete('/batch/:batchId/share', (req, res) => {
  if (!sharesWithCertifiers(req.user)) {
    return res.status(403).json({ status: 403, title: 'Forbidden',
      detail: 'Only a Test Manager, or the tester whose run it is, can stop sharing a run with certifiers.' });
  }
  const seen = batchRunsOf(req);
  if (!seen.length) return res.status(404).json({ status: 404, title: 'Batch not found.' });
  const runs = seen.filter((runRow) => sharesRun(req.user, runRow));
  if (!runs.length) return res.status(403).json({ status: 403, title: 'Forbidden', detail: NOT_THEIR_RUN });
  transaction(() => {
    for (const runRow of runs) if (runRow.shared_with_certifier_at) unshareWithCertifier(req, runRow);
  });
  return res.json({ runs: runs.map((r) => ({ id: r.id, shared: false })) });
});

// ── DELETE /v1/runs/:id/cancel ────────────────────────────────────────────────
router.delete('/:id/cancel', (req, res) => {
  if (req.user.role === 'certification_user') {
    return res.status(403).json({ status: 403, title: 'Forbidden', detail: 'certification_user cannot cancel runs.' });
  }

  const runRow = validateRunOwnership(req.params.id, req.companyId, req);
  if (!runRow) return res.status(404).json({ status: 404, title: 'Run not found.' });

  // A tester cancels their own runs; a Test Manager or administrator any of
  // the company's (as stop-all and delete).
  const elevated = req.user.role === 'test_manager' || req.user.role === 'administrator';
  if (!elevated && runRow.user_id !== req.user.id) {
    return res.status(403).json({ status: 403, title: 'Forbidden', detail: 'Testers can only cancel their own runs.' });
  }

  if (runRow.status !== 'QUEUED') {
    return res.status(409).json({ status: 409, title: 'Conflict', detail: `Cannot cancel a run with status ${runRow.status}.` });
  }

  dbRun(`UPDATE runs SET status = 'CANCELLED', completed_at = datetime('now') WHERE id = ?`, [req.params.id]);
  return res.json({ id: req.params.id, status: 'CANCELLED' });
});

// ── DELETE /v1/runs/:id — soft-delete ─────────────────────────────────────────
// company_user → DELETION_REQUESTED (pending admin confirmation)
// administrator → DELETED_BY_ADMIN  (flagged, still visible to tester)
router.delete('/:id', (req, res) => {
  if (req.user.role === 'certification_user') {
    return res.status(403).json({ status: 403, title: 'Forbidden', detail: 'Certifiers cannot delete runs.' });
  }

  const isAdmin = req.user.role === 'administrator';
  const isTestManager = req.user.role === 'test_manager';
  // See bulk-delete handler (#34): test_manager has elevated privileges
  // within their company. Tenant middleware constrains req.companyId so
  // cross-company deletion is impossible regardless of role.
  const isElevated = isAdmin || isTestManager;
  // Issue #60 (v1.10+): admin can no longer SEE run content (canUserSeeRun
  // returns null for admin), but admin still operates on the data lifecycle
  // — flagging runs as DELETED_BY_ADMIN, purging on confirmation, etc.
  // Look up the run directly for admin's lifecycle ops, bypassing the
  // content-access guard. The metadata exposure (status, company, user) is
  // narrower than what admin already sees on /v1/runs (lifecycle queue) so
  // no new information is disclosed.
  const runRow = isAdmin
    ? get("SELECT * FROM runs WHERE id = ? AND status != 'DELETED'", [req.params.id])
    : validateRunOwnership(req.params.id, req.companyId, req);
  if (!runRow) return res.status(404).json({ status: 404, title: 'Run not found.' });

  // The owner check comes first: a stale run is cancelled below, which a
  // tester may only do to their own.
  if (!isElevated && runRow.user_id !== req.user.id) {
    return res.status(403).json({ status: 403, title: 'Forbidden', detail: 'Testers can only delete their own runs.' });
  }
  if (runRow.status === 'QUEUED' || runRow.status === 'RUNNING') {
    // Auto-cancel stale runs (>15 min old or never started)
    if (!isRunStale(runRow)) {
      return res.status(409).json({ status: 409, title: 'Conflict', detail: `Cannot delete an active run (${runRow.status}). Cancel it first.` });
    }
    dbRun(`UPDATE runs SET status = 'CANCELLED', completed_at = datetime('now') WHERE id = ?`, [req.params.id]);
  }
  if (DELETION_STATUSES.has(runRow.status)) {
    return res.status(409).json({ status: 409, title: 'Conflict', detail: `Run is already in deletion state (${runRow.status}).` });
  }

  // Since issue #60 Phase 1, admin doesn't read vendor data, so confirming
  // soft-deletes admin can't see is a stale workflow. Test_manager is the
  // data owner — their delete is permanent. Testers keep DELETION_REQUESTED
  // (their test_manager picks up the queue and confirms / restores).
  const newStatus = deletionStatusFor(isAdmin, isTestManager);
  dbRun(
    `UPDATE runs SET status = ?, deleted_by = ?, previous_status = ? WHERE id = ?`,
    [newStatus, req.user.email, runRow.status, req.params.id]
  );

  return res.json({ id: req.params.id, status: newStatus });
});

module.exports = router;
module.exports.forgetRunCounts = forgetRunCounts;
module.exports.forgetRunCountsOf = forgetRunCountsOf;
module.exports.MAX_KEPT_RUN_COUNTS = MAX_KEPT_RUN_COUNTS;
module.exports.BATCH_RUNS_SQL = BATCH_RUNS_SQL;
module.exports.REQUEST_LINE_COLUMNS = REQUEST_LINE_COLUMNS;
