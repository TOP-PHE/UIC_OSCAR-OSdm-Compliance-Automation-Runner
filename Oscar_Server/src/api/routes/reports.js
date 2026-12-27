// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * reports.js — Report comparison routes
 *
 * POST /v1/reports/compare     — compute diff between two runs
 * GET  /v1/reports/comparisons — list stored comparison snapshots for company
 * GET  /v1/reports/comparisons/:id — retrieve a stored comparison
 */

const express = require('express');
const { randomUUID: uuidv4 } = require('node:crypto');
const { get, all, run: dbRun, colDecrypt } = require('../../db/db');
const { requireAuth, isPlatformRole } = require('../middleware/auth');
// S1/S4 (v1.11.194): every run-scoped read in this file goes through the same
// gate the rest of the API uses. Before this, platform roles skipped the tenant
// check entirely — an administrator or a certifier could read any tenant's
// decrypted traffic by walking the sequential run_requests.id, regardless of
// per-run sharing, and regardless of issue #60 having removed admin access to
// test data everywhere else. canUserSeeRun() encodes the whole policy:
// administrator → null (operations role only), certifier → only runs the
// test_manager explicitly shared, tester/test_manager → own company.
const { canUserSeeRun, runScopeSql } = require('../helpers/run-access');
const { topFailures, resultsOfCheck, limitOf } = require('../helpers/checkTrends');
// #227 part 3: the offer request options report of each run (shared with the coverage, #995).
const { offerOptionReportsOf } = require('../helpers/offerOptionReports');
const { enforceTenant, scopedCompanyId } = require('../middleware/tenant');
const { compareRuns } = require('../../reports/diff');
const { removedAt, goneTitle } = require('../../utils/runDetailGone');

const router = express.Router();
router.use(requireAuth, enforceTenant);

// Defensive JSON.parse — never let a corrupt stored blob take down a report.
function safeJsonParse(s) {
  try { return JSON.parse(s); } catch (_) { return null; }
}

// Deserialise a stored headers blob defensively; an empty value is no headers.
function safeParseHeaders(s) {
  if (!s) return null;
  try { return JSON.parse(s); } catch (_) { return null; }
}

// ── POST /v1/reports/compare ──────────────────────────────────────────────────
router.post('/compare', async (req, res) => {
  const { run_a_id, run_b_id } = req.body || {};

  if (!run_a_id || !run_b_id) {
    return res.status(400).json({ status: 400, title: 'Bad Request', detail: 'run_a_id and run_b_id are required.' });
  }
  if (run_a_id === run_b_id) {
    return res.status(400).json({ status: 400, title: 'Bad Request', detail: 'run_a_id and run_b_id must be different.' });
  }

  // S4: both runs must pass the per-run gate for THIS caller. The previous
  // platform-role branch read any run by id, and the company-scope check below
  // it was self-satisfying for a platform caller (targetCompanyId defaulted to
  // runA's own company), so a certifier could diff two runs neither of which
  // had been shared. 404 rather than 403 so we don't disclose existence.
  const runA = canUserSeeRun(run_a_id, req.user);
  const runB = canUserSeeRun(run_b_id, req.user);

  if (!runA) return res.status(404).json({ status: 404, title: 'Run A not found.' });
  if (!runB) return res.status(404).json({ status: 404, title: 'Run B not found.' });
  if (runA.company_id !== runB.company_id) {
    return res.status(400).json({ status: 400, title: 'Bad Request', detail: 'Runs must belong to the same company.' });
  }

  // The comparison is stored against the runs' own company — never against a
  // caller-supplied ?company_id=.
  const targetCompanyId = runA.company_id;

  if (runA.status !== 'COMPLETED') return res.status(409).json({ status: 409, title: 'Conflict', detail: `Run A status is ${runA.status}. Only COMPLETED runs can be compared.` });
  if (runB.status !== 'COMPLETED') return res.status(409).json({ status: 409, title: 'Conflict', detail: `Run B status is ${runB.status}. Only COMPLETED runs can be compared.` });

  // Check if a stored snapshot already exists for this pair
  const storedSnapshot = () => get(
    `SELECT * FROM report_comparisons WHERE company_id = ? AND run_a_id = ? AND run_b_id = ?`,
    [targetCompanyId, run_a_id, run_b_id]
  );
  const existing = storedSnapshot();
  if (existing) {
    return res.json({ id: existing.id, cached: true, ...JSON.parse(existing.diff_json) });
  }

  // Compute diff
  let diff;
  try {
    diff = await compareKept(runA, runB);
  } catch (err) {
    return res.status(422).json({ status: 422, title: 'Unprocessable', detail: err.message, ...err.answer });
  }
  // #221: the files are read off the thread, so other requests were served
  // meanwhile. What was true before the reading is asked again: the runs may
  // still be read by this caller, and no other request stored the snapshot.
  if (!canUserSeeRun(run_a_id, req.user)) return res.status(404).json({ status: 404, title: 'Run A not found.' });
  if (!canUserSeeRun(run_b_id, req.user)) return res.status(404).json({ status: 404, title: 'Run B not found.' });
  const meanwhile = storedSnapshot();
  if (meanwhile) {
    return res.json({ id: meanwhile.id, cached: true, ...JSON.parse(meanwhile.diff_json) });
  }

  // Store snapshot
  const comparisonId = uuidv4();
  dbRun(
    `INSERT INTO report_comparisons (id, company_id, run_a_id, run_b_id, diff_json) VALUES (?, ?, ?, ?, ?)`,
    [comparisonId, targetCompanyId, run_a_id, run_b_id, JSON.stringify(diff)]
  );

  return res.status(201).json({
    id:     comparisonId,
    cached: false,
    run_a:  { id: runA.id, queued_at: runA.queued_at, api_base: runA.api_base_used },
    run_b:  { id: runB.id, queued_at: runB.queued_at, api_base: runB.api_base_used },
    ...diff
  });
});

// #1243: two runs are compared from their results files, which are part of a
// run's detail, kept for a time. Once one of them is no longer kept, the
// comparison is refused as for any run without results to compare (422), and
// the answer says which run and since when. A comparison stored before is
// answered before this is asked, as it was.
async function compareKept(runA, runB) {
  for (const [run, which] of [[runA, 'run A'], [runB, 'run B']]) {
    if (removedAt(run)) {
      const gone = new Error(`${goneTitle(run, which)} Two runs are compared from their results files.`);
      gone.answer = { detail_removed_at: removedAt(run) };
      throw gone;
    }
  }
  return compareRuns(runA.id, runB.id);
}

// The log lines of a configured report, and the runs of it whose log is gone.
// #1243: the log is part of a run's detail, kept for a time. The runs whose
// detail is gone are named in the answer (`detail_removed`), and none of the
// few lines the reports still read of them is given.
function logOfRuns(runIds) {
  const marks = runIds.map(() => '?').join(',');
  const detail_removed = all(
    `SELECT id AS run_id, detail_removed_at FROM runs WHERE id IN (${marks}) AND detail_removed_at IS NOT NULL`, [...runIds]);
  const withoutLog = new Set(detail_removed.map(r => r.run_id));
  const logRunIds = runIds.filter(id => !withoutLog.has(id));
  if (logRunIds.length === 0) return { detail_removed, eventRows: [] };
  const eventRows = all(
    `SELECT id, run_id, ts, level, message, category, phase,
            suite_name, request_name, http_status,
            event_kind, attempt_index, attempt_total, scenario_name
     FROM run_events
     WHERE run_id IN (${logRunIds.map(() => '?').join(',')})
       AND (
         (suite_name IS NOT NULL AND request_name IS NOT NULL)
         OR (event_kind IS NOT NULL AND event_kind != 'log')
       )
     ORDER BY id ASC
     LIMIT 5000`,
    logRunIds
  );
  return { detail_removed, eventRows };
}

// ── GET /v1/reports/comparisons ───────────────────────────────────────────────
router.get('/comparisons', (req, res) => {
  const isPlatform = isPlatformRole(req.user.role);
  let rows;

  // S4: an administrator has no test-data read (issue #60) — the cross-company
  // listing below is for the certifier only.
  if (req.user.role === 'administrator') {
    return res.json({ comparisons: [] });
  }

  if (isPlatform && !req.companyId) {
    // v1.11.15: per-report sharing is the sole certifier gate (the
    // company-wide toggle was removed). A comparison involves two runs, so a
    // certifier may see it only when BOTH underlying runs have been shared by
    // the test_manager — otherwise we'd leak a comparison of non-shared runs.
    const certifierFilter = req.user.role === 'certification_user'
      ? 'AND ra.shared_with_certifier_at IS NOT NULL AND rb.shared_with_certifier_at IS NOT NULL'
      : '';
    rows = all(
      `SELECT rc.id, rc.company_id, c.name AS company_name, rc.run_a_id, rc.run_b_id, rc.created_at,
              ra.queued_at as run_a_date, rb.queued_at as run_b_date
       FROM report_comparisons rc
       JOIN companies c ON c.id = rc.company_id
       JOIN runs ra ON ra.id = rc.run_a_id
       JOIN runs rb ON rb.id = rc.run_b_id
       WHERE ra.status != 'DELETED' AND rb.status != 'DELETED' ${certifierFilter}
       ORDER BY rc.created_at DESC
       LIMIT 200`
    );
  } else {
    // A certifier naming a company (?company_id) still sees only comparisons
    // of two runs shared with certifiers; a tester, of two of their own runs.
    const scopeA = runScopeSql(req.user, 'ra');
    const scopeB = runScopeSql(req.user, 'rb');
    rows = all(
      `SELECT rc.id, rc.run_a_id, rc.run_b_id, rc.created_at,
              ra.queued_at as run_a_date, rb.queued_at as run_b_date
       FROM report_comparisons rc
       JOIN runs ra ON ra.id = rc.run_a_id
       JOIN runs rb ON rb.id = rc.run_b_id
       WHERE rc.company_id = ? AND ra.status != 'DELETED' AND rb.status != 'DELETED'${scopeA.sql}${scopeB.sql}
       ORDER BY rc.created_at DESC
       LIMIT 100`,
      [req.companyId, ...scopeA.params, ...scopeB.params]
    );
  }

  return res.json({ comparisons: rows });
});

// ── GET /v1/reports/comparisons/:id ──────────────────────────────────────────
router.get('/comparisons/:id', (req, res) => {
  const isPlatform = isPlatformRole(req.user.role);
  const row = (isPlatform && !req.companyId)
    ? get(`SELECT * FROM report_comparisons WHERE id = ?`, [req.params.id])
    : get(`SELECT * FROM report_comparisons WHERE id = ? AND company_id = ?`, [req.params.id, req.companyId]);
  if (!row) return res.status(404).json({ status: 404, title: 'Comparison not found.' });

  // S4: the guard below used to test for `certification_user` literally, so an
  // administrator fell straight through it. Gate on the shared run-access
  // policy instead — it covers every role, including any added later.
  // Return 404 (not 403) so we don't disclose the comparison's existence.
  const runAFull = canUserSeeRun(row.run_a_id, req.user);
  const runBFull = canUserSeeRun(row.run_b_id, req.user);
  if (!runAFull || !runBFull) {
    return res.status(404).json({ status: 404, title: 'Comparison not found.' });
  }
  // canUserSeeRun returns the whole runs row; project back to the same shape
  // this endpoint has always returned rather than widening the payload.
  const pickRun = r => ({
    id: r.id, queued_at: r.queued_at, api_base_used: r.api_base_used,
    status: r.status, shared_with_certifier_at: r.shared_with_certifier_at,
  });
  const runA = pickRun(runAFull);
  const runB = pickRun(runBFull);

  return res.json({
    id:         row.id,
    created_at: row.created_at,
    run_a:      runA,
    run_b:      runB,
    ...JSON.parse(row.diff_json)
  });
});

// The runs one configured report reads (#1242). The report is built in one
// piece on the server's thread, so its size is stated: the Report Builder
// asks for one run, and a report over more is asked in several calls.
const MAX_CONFIGURED_RUNS = 50;

// ── POST /v1/reports/configured ───────────────────────────────────────────────
// Generates a filtered assertion report for selected runs.
// Available to all authenticated users; certifiers use it for formal reports.
router.post('/configured', (req, res) => {
  const { run_ids, filters, title } = req.body || {};

  if (!Array.isArray(run_ids) || run_ids.length === 0) {
    return res.status(400).json({ status: 400, title: 'Bad Request', detail: 'run_ids array is required.' });
  }
  if (run_ids.length > MAX_CONFIGURED_RUNS) {
    return res.status(400).json({
      status: 400,
      title: 'Bad Request',
      detail: `run_ids names ${run_ids.length} runs: a report reads ${MAX_CONFIGURED_RUNS} at most.`,
      max_run_ids: MAX_CONFIGURED_RUNS
    });
  }

  // S4: run scope. This check previously ran only for non-platform callers, so
  // an administrator or a certifier could pass arbitrary run_ids in the body
  // and receive the full assertion set, the run_events log and the decrypted
  // capability-matrix context for runs that were never shared with them.
  // Every caller now goes through the same per-run gate.
  const foreign = run_ids.filter(id => !canUserSeeRun(id, req.user));
  if (foreign.length > 0) {
    return res.status(403).json({
      status: 403,
      title: 'Forbidden',
      detail: 'One or more run_ids are not accessible to you.',
      foreign_run_ids: foreign
    });
  }

  const { categories, domains, status, severities } = filters || {};

  // Build assertion query with dynamic filters
  const placeholders = run_ids.map(() => '?').join(',');
  let sql = `
    SELECT ra.*, r.queued_at, r.completed_at, r.scenario_code, r.env_name_used,
           rs.suite_name, rs.scenario_name,
           rq.request_name, rq.http_method, rq.http_status, rq.duration_ms,
           rq.vendor_capability, rq.context AS request_context, rq.result AS request_result
    FROM run_assertions ra
    JOIN runs r ON r.id = ra.run_id
    JOIN run_suites rs ON rs.id = ra.suite_id
    JOIN run_requests rq ON rq.id = ra.request_id
    WHERE ra.run_id IN (${placeholders})
  `;
  const params = [...run_ids];

  if (status === 'passed') { sql += ' AND ra.passed = 1'; }
  else if (status === 'failed') { sql += ' AND ra.passed = 0'; }

  if (Array.isArray(categories) && categories.length > 0) {
    sql += ` AND ra.category IN (${categories.map(() => '?').join(',')})`;
    params.push(...categories);
  }
  if (Array.isArray(domains) && domains.length > 0) {
    sql += ` AND ra.domain IN (${domains.map(() => '?').join(',')})`;
    params.push(...domains);
  }
  if (Array.isArray(severities) && severities.length > 0) {
    sql += ` AND ra.severity IN (${severities.map(() => '?').join(',')})`;
    params.push(...severities);
  }

  sql += ' ORDER BY ra.suite_id ASC, ra.request_id ASC, ra.id ASC';

  const assertions = all(sql, params);

  // Compute summary
  const total = assertions.length;
  const passed = assertions.filter(a => a.passed).length;
  const failed = total - passed;
  const passRate = (n, d) => (d > 0 ? Math.round(n / d * 1000) / 10 : 0);

  // Group-by helper → array of {<keyField>, total, passed, failed, pass_rate}
  function groupByKey(items, pickKey, keyField) {
    const acc = {};
    items.forEach(a => {
      const k = pickKey(a) || 'other';
      if (!acc[k]) acc[k] = { [keyField]: k, total: 0, passed: 0, failed: 0 };
      acc[k].total++;
      if (a.passed) acc[k].passed++; else acc[k].failed++;
    });
    return Object.values(acc)
      .map(r => ({ ...r, pass_rate: passRate(r.passed, r.total) }))
      .sort((a, b) => b.failed - a.failed || b.total - a.total);
  }

  const byDomain   = groupByKey(assertions, a => a.domain,   'domain');
  const byCategory = groupByKey(assertions, a => a.category, 'category');

  // Build suites → requests → assertions hierarchy from filtered assertions
  const suiteMap = new Map();
  assertions.forEach(a => {
    if (!suiteMap.has(a.suite_id)) {
      suiteMap.set(a.suite_id, {
        suite_id:      a.suite_id,
        suite_name:    a.suite_name,
        scenario_name: a.scenario_name,
        total: 0, passed: 0, failed: 0,
        _requests: new Map()
      });
    }
    const suite = suiteMap.get(a.suite_id);
    suite.total++;
    if (a.passed) suite.passed++; else suite.failed++;

    if (!suite._requests.has(a.request_id)) {
      suite._requests.set(a.request_id, {
        request_id:        a.request_id,
        request_name:      a.request_name,
        http_method:       a.http_method,
        http_status:       a.http_status,
        duration_ms:       a.duration_ms,
        vendor_capability: a.vendor_capability || null,
        context:           a.request_context ? safeJsonParse(a.request_context) : null,
        result:            'PASS',
        assertions:        []
      });
    }
    const reqGroup = suite._requests.get(a.request_id);
    reqGroup.assertions.push(a);
    if (!a.passed) reqGroup.result = 'FAIL';
  });

  const suites = Array.from(suiteMap.values()).map(s => ({
    suite_id:      s.suite_id,
    suite_name:    s.suite_name,
    scenario_name: s.scenario_name,
    total:         s.total,
    passed:        s.passed,
    failed:        s.failed,
    pass_rate:     passRate(s.passed, s.total),
    requests:      Array.from(s._requests.values())
  }));

  // ── Fetch run_events scoped to the (suite_name, request_name) pairs that
  //    survived the assertion filter, so logs and assertions stay coherent.
  //    Frontend further filters between failing-only vs all surviving requests.
  //    Scenario milestone events (event_kind != 'log') are always fetched —
  //    they carry scenario transitions/retries and are rendered as banners
  //    above the groups they apply to, so the viewer never has to guess which
  //    scenario/attempt a log belongs to.
  const surviving = new Set();
  suites.forEach(s => {
    s.requests.forEach(rq => {
      surviving.add(`${s.suite_name}||${rq.request_name}||${rq.result}`);
    });
  });

  let events = [];
  const { detail_removed, eventRows } = logOfRuns(run_ids);
  events = eventRows
    .filter(e => {
      // Milestones always pass (they describe scenario boundaries).
      if (e.event_kind && e.event_kind !== 'log') return true;
      const passKey = `${e.suite_name}||${e.request_name}||PASS`;
      const failKey = `${e.suite_name}||${e.request_name}||FAIL`;
      return surviving.has(passKey) || surviving.has(failKey);
    })
    .map(e => {
      // V11b: run_events.message is encrypted at rest from migration 19 on
      // (written by runner.js logEvent). runs.js decrypts it on read; this
      // path did not, so every log line rendered as ciphertext in Report
      // Builder for any run created after that migration. colDecrypt passes
      // legacy plaintext through unchanged.
      const decrypted = { ...e, message: colDecrypt(e.message) };
      if (e.event_kind && e.event_kind !== 'log') {
        return { ...decrypted, request_result: null };
      }
      const failKey = `${e.suite_name}||${e.request_name}||FAIL`;
      return { ...decrypted, request_result: surviving.has(failKey) ? 'FAIL' : 'PASS' };
    });

  // ── Vendor capability matrix ──────────────────────────────────────────────
  // Distinct (suite_name, request_name) pairs with their capability status.
  // Built directly from run_requests so the matrix reflects the full set of
  // attempted endpoints — not only those that survived the assertion filter.
  // Ordered by rq.id so rows come back in the sequence Bruno executed them —
  // certifiers read top-to-bottom expecting the execution flow (auth → system
  // → common → refund/exchange). Sorting by status would shuffle failing
  // endpoints around and break that mental model.
  const capabilityRows = all(
    `SELECT rs.scenario_name, rs.suite_name, rq.request_name,
            rq.http_method, rq.http_status, rq.vendor_capability, rq.result,
            rq.context, rq.id AS rq_id
     FROM run_requests rq
     JOIN run_suites rs ON rs.id = rq.suite_id
     WHERE rq.run_id IN (${placeholders})
     ORDER BY rq.id ASC`,
    [...run_ids]
  );

  // Aggregate across iterations: keep the worst capability per endpoint so
  // the matrix does not mislead the certifier when one iteration succeeded by
  // chance. Ranking order (highest first in output):
  //   NOT_IMPLEMENTED > ERROR > PARTIAL > IMPLEMENTED > NOT_APPLICABLE > null
  // NOT_APPLICABLE is ranked lowest because "runner attempted the action and
  // the offer didn't support it" is not a vendor failure; it just means the
  // flow wasn't exercised on this offer.
  const capRank = { NOT_IMPLEMENTED: 5, ERROR: 4, PARTIAL: 3, IMPLEMENTED: 2, NOT_APPLICABLE: 1 };
  const capMatrix = {};
  capabilityRows.forEach(r => {
    const key = `${r.scenario_name || ''}||${r.suite_name}||${r.request_name}`;
    const existing = capMatrix[key];
    const incomingRank = capRank[r.vendor_capability] || 0;
    const existingRank = existing ? (capRank[existing.vendor_capability] || 0) : -1;
    if (!existing || incomingRank > existingRank) {
      capMatrix[key] = {
        scenario_name: r.scenario_name,
        suite_name:    r.suite_name,
        request_name:  r.request_name,
        http_method:   r.http_method,
        http_status:   r.http_status,
        vendor_capability: r.vendor_capability,
        result:        r.result,
        // Phase 2 of issue #60 (v1.11.0): context column is encrypted at
        // rest. Decrypt before parsing. Legacy plaintext rows pass through.
        context:       r.context ? safeJsonParse(colDecrypt(r.context)) : null,
        // Include the DB row id so the UI can call /reports/requests/:id/messages
        // to fetch the raw HTTP exchange. rq_id may be replaced by a better-ranked
        // row in a later iteration — that's fine, we always expose the worst one.
        rq_id:         r.rq_id,
      };
    }
  });
  const capability_matrix = Object.values(capMatrix);

  const offer_options = offerOptionReportsOf(run_ids);

  return res.json({
    title: title || 'OSDM Conformance Report',
    generated_at: new Date().toISOString(),
    filters: filters || {},
    run_ids,
    summary: { total, passed, failed, pass_rate: passRate(passed, total) },
    by_domain: byDomain,
    by_category: byCategory,
    suites,
    events,
    detail_removed,
    capability_matrix,
    offer_options,
    assertions
  });
});

// ── GET /v1/reports/requests/:id/messages ────────────────────────────────────
// Returns the raw HTTP exchange (headers + body) stored for a single
// run_request row, plus adjacent IDs for chain navigation.
//
// Query params:
//   failed_only=true   — when navigating, skip PASS requests so the certifier
//                        can jump straight from one failure to the next
router.get('/requests/:id/messages', (req, res) => {
  const requestId = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(requestId) || requestId <= 0) {
    return res.status(400).json({ status: 400, title: 'Bad Request', detail: 'Invalid request id.' });
  }

  // Fetch the target row together with its suite's scenario_name and the run's
  // company_id so we can enforce tenant ownership in one query.
  // NOTE: real column names are request_body / request_headers / response_body
  // / response_headers (per schema.sql + migration v13). Earlier code here
  // queried req_body / resp_body which are not defined anywhere — selecting
  // them returns undefined, which made this whole endpoint silently empty.
  // Phase 2 also encrypts the four content columns at rest; colDecrypt() at
  // the response-shaping step below handles both legacy plaintext and new
  // encrypted rows transparently.
  const row = get(
    `SELECT rq.id, rq.run_id, rq.suite_id, rq.company_id,
            rq.request_name, rq.http_method, rq.http_url, rq.http_status,
            rq.result, rq.duration_ms,
            rq.request_headers, rq.request_body, rq.response_headers, rq.response_body,
            rs.suite_name, rs.scenario_name
     FROM run_requests rq
     JOIN run_suites rs ON rs.id = rq.suite_id
     WHERE rq.id = ?`,
    [requestId]
  );

  if (!row) return res.status(404).json({ status: 404, title: 'Request not found.' });

  // S1: per-run access check. This was `if (!isPlatform && ...)`, so an
  // administrator or a certifier skipped it entirely — and because
  // run_requests.id is a plain AUTOINCREMENT integer, either role could walk
  // 1..N and read every tenant's decrypted request and response bodies,
  // whether or not the run had been shared. Gate on the run, not on the role.
  // 404 rather than 403 so the id space cannot be probed for existence.
  const runRow = canUserSeeRun(row.run_id, req.user);
  if (!runRow) {
    return res.status(404).json({ status: 404, title: 'Request not found.' });
  }

  // ── Chain navigation: prev / next IDs within the same run ────────────────
  // Execution order is guaranteed by the INTEGER PRIMARY KEY (id ASC).
  const failedOnly = req.query.failed_only === 'true';
  const resultFilter = failedOnly ? `AND rq2.result = 'FAIL'` : '';

  const prevRow = get(
    `SELECT rq2.id FROM run_requests rq2
     WHERE rq2.run_id = ? AND rq2.id < ? ${resultFilter}
     ORDER BY rq2.id DESC LIMIT 1`,
    [row.run_id, requestId]
  );
  const nextRow = get(
    `SELECT rq2.id FROM run_requests rq2
     WHERE rq2.run_id = ? AND rq2.id > ? ${resultFilter}
     ORDER BY rq2.id ASC LIMIT 1`,
    [row.run_id, requestId]
  );

  // Ordinal position within the (optionally filtered) chain — tells the UI
  // "request 3 of 12" without requiring the client to know all IDs.
  const posRow = get(
    `SELECT COUNT(*) AS pos FROM run_requests rq2
     WHERE rq2.run_id = ? AND rq2.id <= ? ${resultFilter}`,
    [row.run_id, requestId]
  );
  const totalRow = get(
    `SELECT COUNT(*) AS total FROM run_requests rq2
     WHERE rq2.run_id = ? ${resultFilter}`,
    [row.run_id]
  );

  return res.json({
    id:            row.id,
    run_id:        row.run_id,
    request_name:  row.request_name,
    suite_name:    row.suite_name,
    scenario_name: row.scenario_name,
    http_method:   row.http_method,
    http_url:      row.http_url,
    http_status:   row.http_status,
    result:        row.result,
    duration_ms:   row.duration_ms,
    // Decrypt at-rest-encrypted body + header columns before returning.
    // The UI keeps the historical req_/resp_ field names in the response
    // shape so any client code already using them continues to work; the
    // SOURCE columns are now correctly named (request_*/response_*).
    req_headers:   safeParseHeaders(colDecrypt(row.request_headers)),
    req_body:      colDecrypt(row.request_body)  || null,
    resp_headers:  safeParseHeaders(colDecrypt(row.response_headers)),
    resp_body:     colDecrypt(row.response_body) || null,
    // #1243: since when the headers and bodies above are gone (they are part
    // of a run's detail, kept for a time), or null while they are kept.
    detail_removed_at: removedAt(runRow),
    // Chain navigation
    prev_id:       prevRow ? prevRow.id : null,
    next_id:       nextRow ? nextRow.id : null,
    position:      posRow  ? posRow.pos  : null,
    total:         totalRow ? totalRow.total : null,
    failed_only:   failedOnly,
  });
});

// ── Report Templates CRUD ────────────────────────────────────────────────────

// A template belongs to the person who saved it and, when saved by a member,
// to the company or provider of the request. A platform role's template is
// its own only (company_id NULL): ?company_id= / X-Company-Id never reads,
// writes or deletes another company's templates.
const isMember = user => user.role !== 'administrator' && user.role !== 'certification_user';

/** The company whose templates a member sees; null for a platform role. */
function templateCompanyOf(req) {
  return isMember(req.user) ? scopedCompanyId(req) : null;
}

function canSeeTemplate(row, req) {
  if (row.user_id === req.user.id) return true;
  const companyId = templateCompanyOf(req);
  return companyId !== null && row.company_id === companyId;
}

// GET /v1/reports/templates — list saved templates
router.get('/templates', (req, res) => {
  const companyId = templateCompanyOf(req);
  const rows = all(
    `SELECT rt.id, rt.name, rt.config, rt.created_at, rt.updated_at, u.email AS created_by
     FROM report_templates rt
     JOIN users u ON u.id = rt.user_id
     WHERE rt.user_id = ?${companyId ? ' OR rt.company_id = ?' : ''}
     ORDER BY rt.updated_at DESC`,
    companyId ? [req.user.id, companyId] : [req.user.id]
  );
  return res.json({ templates: rows.map(r => ({ ...r, config: JSON.parse(r.config || '{}') })) });
});

// POST /v1/reports/templates — create a template
router.post('/templates', (req, res) => {
  const { name, config } = req.body || {};
  if (!name) return res.status(400).json({ status: 400, title: 'Bad Request', detail: 'name is required.' });

  const id = uuidv4();
  const companyId = templateCompanyOf(req);
  dbRun(
    `INSERT INTO report_templates (id, company_id, user_id, name, config) VALUES (?, ?, ?, ?, ?)`,
    [id, companyId, req.user.id, name, JSON.stringify(config || {})]
  );
  return res.status(201).json({ id, name, config: config || {} });
});

// DELETE /v1/reports/templates/:id — delete a template: its author, or a Test
// Manager of its company. One the caller cannot see is a 404, like none.
router.delete('/templates/:id', (req, res) => {
  const row = get('SELECT * FROM report_templates WHERE id = ?', [req.params.id]);
  if (!row || !canSeeTemplate(row, req)) return res.status(404).json({ status: 404, title: 'Template not found.' });
  if (row.user_id !== req.user.id && req.user.role !== 'test_manager') {
    return res.status(403).json({ status: 403, title: 'Forbidden', detail: 'You can only delete your own templates.' });
  }
  dbRun('DELETE FROM report_templates WHERE id = ?', [req.params.id]);
  return res.json({ deleted: true });
});

// ── GET /v1/reports/trends/summary ────────────────────────────────────────────
// The checks that failed most in the company's finished runs of the last 30
// days, read from its latest runs (checkTrends.js, #1295).
// Must be defined BEFORE /trends to avoid Express treating "summary" as a param.
router.get('/trends/summary', async (req, res) => {
  const companyId = scopedCompanyId(req);
  if (!companyId) return res.status(400).json({ status: 400, title: 'Bad Request', detail: 'Company scope required.' });
  // S4: req.companyId is caller-supplied for platform roles (?company_id=),
  // so these aggregates were readable for any tenant. An administrator has no
  // test-data read at all; a certifier only aggregates over shared runs, a
  // tester over their own and the Test Managers' (1.11.477): the runs are
  // chosen with runScopeSql().
  if (req.user.role === 'administrator') {
    return res.json({ company_id: companyId, top_failures: [] });
  }
  const read = await topFailures(companyId, req.user, limitOf(req.query.limit, 20, 50));
  return res.json({ company_id: companyId, ...read });
});

// ── GET /v1/reports/trends ───────────────────────────────────────────────────
// The last results of one check, newest run first, read from the company's
// latest finished runs (checkTrends.js, #1295).
router.get('/trends', async (req, res) => {
  const assertionKey = req.query.assertion_key;
  if (!assertionKey || typeof assertionKey !== 'string') {
    return res.status(400).json({ status: 400, title: 'Bad Request', detail: 'assertion_key query param is required.' });
  }
  const companyId = scopedCompanyId(req);
  if (!companyId) return res.status(400).json({ status: 400, title: 'Bad Request', detail: 'Company scope required.' });
  // S4: same caller-supplied company scope as /trends/summary — apply the
  // same role rules. error_msg here is assertion text from another tenant's
  // run, so this is not just a count.
  if (req.user.role === 'administrator') {
    return res.json({ assertion_key: assertionKey, points: [] });
  }
  const read = await resultsOfCheck(companyId, req.user, assertionKey, limitOf(req.query.limit, 20, 100));
  return res.json({ assertion_key: assertionKey, ...read });
});

module.exports = router;
module.exports.MAX_CONFIGURED_RUNS = MAX_CONFIGURED_RUNS;
