// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * company-coverage.js — how far what the Test Framework declares is tested,
 * for the company or provider of the request (#956).
 *
 *   GET /v1/company/coverage?days=   the functions declared, the scenarios
 *                                    exercising each with their latest run,
 *                                    the open findings, the summary, the
 *                                    scenarios testing what is not declared,
 *                                    and (part 3) the same by flow and element
 *                                    tested (`matrix`) and by scenario, and
 *                                    (#972) by capability (`byCapability`).
 *   GET /v1/company/coverage/download?days=   the same as an .xlsx workbook.
 *
 * Read only. Like the data file and the findings it reads, the company's
 * members only: a tester sees the scenarios of their view (viewForTester) and
 * the runs of the company, administrators and certifiers get 403.
 */

const express = require('express');
const rateLimit = require('express-rate-limit');
const { all, get } = require('../../db/db');
const { requireAuth } = require('../middleware/auth');
const { enforceTenant } = require('../middleware/tenant');
const { resolveCompanyScope } = require('../helpers/shared');
const { asDownload } = require('../helpers/exports');
const { readDatafile, catalogueEntries: keptCatalogueEntries, Refusal } = require('../helpers/catalogueSource');
const { frameworkConfigOf } = require('../helpers/configurationStore');
const { viewForTester } = require('../../utils/datafileOwnership');
const { getRunSelection } = require('../../utils/runSelections');
const { currentCollectionVersion } = require('../../utils/versionInfo');
const { splitSimulated, simulatedErrorsOf } = require('../../utils/simulatedErrors');
const { coverageOf, latestRunsOf, failureOf } = require('../../utils/frameworkCoverage');
const { NOT_A_RESULT } = require('../../../public/js/run-exit');
const { coverageMatrixOf } = require('../../utils/coverageMatrix');
const { capabilityCoverageOf } = require('../../utils/capabilityCoverage');
const { armed, ALWAYS_REQUIRED } = require('../../utils/capabilities');
const { offerOptionCoverageOf, withOfferOptions } = require('../../utils/offerOptionCoverage');
const { offerOptionReportsOf } = require('../helpers/offerOptionReports');
const { runScopeSql } = require('../helpers/run-access');
const { runPartsOf } = require('../helpers/coverageRuns');
const { coverageWorkbook } = require('../../utils/coverageWorkbook');
const { fileNameFor } = require('../../utils/fileNames');
const { toApiFinding } = require('../helpers/findings');
const { choices: positionChoices } = require('../../utils/pointPositions');
const log = require('../../utils/logger').child({ module: 'company-coverage' });

const router = express.Router();
router.use(requireAuth, enforceTenant);

const coverageLimiter = rateLimit({
  windowMs: 60 * 1000, max: 30, standardHeaders: true, legacyHeaders: false,
  message: { status: 429, title: 'Too Many Requests', detail: 'Too many coverage reports asked. Wait a minute.' },
});

const nextTurn = () => new Promise((resolve) => { setImmediate(resolve); });

const DEFAULT_DAYS = 365;
const MAX_DAYS = 3650;
const MAX_RUNS = 20000;

// The window of runs read, in days: a whole number from 1 to 3650.
function daysOf(raw) {
  if (raw === undefined) return DEFAULT_DAYS;
  const n = typeof raw === 'string' && /^\d{1,4}$/.test(raw) ? Number(raw) : Number.NaN;
  return Number.isInteger(n) && n >= 1 && n <= MAX_DAYS ? n : null;
}

// The latest finished run of each scenario of the company within the window,
// with its check counts, its steps and its failed checks, among the runs
// `user` may read (runScopeSql(): a certifier the shared ones, #1043; a tester
// their own, 1.11.477). A run that is not a test result (#1287: no check, its
// process lost, Bruno stopped before the end) is left out: the scenario's
// finished run before it stands, or none. With them, the warning lines of
// each run by scenario code: { code: [line] } (only those holding a "not
// supported" mark are kept by coverageMatrixOf()).
// The list of runs is one statement; what each run holds is read a few runs
// at a time and kept once read (helpers/coverageRuns.js).
const NOT_A_RESULT_MARKS = NOT_A_RESULT.map(() => '?').join(', ');
async function latestRuns(companyId, days, user) {
  const scope = runScopeSql(user, '');
  const rows = all(
    `SELECT id, scenario_code, status, queued_at, completed_at, server_version, collection_version, scenario_hash
       FROM runs
      WHERE company_id = ? AND scenario_code IS NOT NULL AND status IN ('COMPLETED', 'FAILED')${scope.sql}
        AND (error_message IS NULL OR error_message NOT IN (${NOT_A_RESULT_MARKS}))
        AND queued_at >= datetime('now', ?)
      ORDER BY queued_at DESC, id DESC
      LIMIT ${MAX_RUNS}`,
    [companyId, ...scope.params, ...NOT_A_RESULT, `-${days} days`]
  );
  const latest = latestRunsOf(rows);
  const parts = await runPartsOf(Object.values(latest).map((r) => r.id));
  const warnings = {};
  for (const run of Object.values(latest)) {
    const part = parts.get(run.id);
    run.total = part.total;
    run.failed = part.failed;
    run.failure = failureOf(part.checks);
    run.checks = part.checks;
    run.steps = part.steps;
    if (part.warnings) warnings[run.scenario_code] = part.warnings;
  }
  return { runs: latest, warnings };
}

// What the Test Manager decided of the #735 drafts: the finding each accepted
// draft became, by group key, and the keys marked as OSCAR's issue.
function suggestionsOf(companyId) {
  const accepted = Object.create(null);
  const oscarIssues = [];
  for (const r of all("SELECT group_key, finding_id, state FROM finding_suggestion WHERE company_id = ? AND state IN ('accepted', 'oscar_issue')", [companyId])) {
    if (r.state === 'oscar_issue') oscarIssues.push(r.group_key);
    else if (r.finding_id) accepted[r.group_key] = r.finding_id;
  }
  return { accepted, oscarIssues };
}

// The catalogue's entries (#972: each names its capability). A catalogue that
// cannot be read leaves every scenario to derivedCapability().
// #995: the offer request options' results of the latest run of each
// scenario that runs them (`offerOptionDiscovery`), in the reader's view of
// the data file, from the runs' logs.
function offerOptionsOf(datafile, runs) {
  const codes = (Array.isArray(datafile?.scenarios) ? datafile.scenarios : [])
    .filter((s) => s && typeof s.code === 'string' && armed(s.offerOptionDiscovery) && runs[s.code])
    .map((s) => s.code);
  const byRun = new Map(codes.map((code) => [runs[code].id, { code, run: runs[code] }]));
  if (byRun.size === 0) return [];
  return offerOptionCoverageOf(offerOptionReportsOf([...byRun.keys()]).map((r) => ({ ...byRun.get(r.run_id), report: r.report })));
}

function catalogueEntries() {
  try {
    return keptCatalogueEntries();
  } catch (err) {
    log.warn({ err: err.message }, 'scenario catalogue not readable for the coverage report');
    return [];
  }
}

// Refuses (res answered, null returned) or builds the report of the request.
async function reportOf(req, res) {
  if (req.user.role === 'administrator' || req.user.role === 'certification_user') {
    res.status(403).json({ status: 403, title: 'Forbidden',
      detail: 'Administrators and certifiers do not have access to a vendor\'s test coverage.' });
    return null;
  }
  const companyId = resolveCompanyScope(req, res);
  if (companyId === null) return null;
  const days = daysOf(req.query.days);
  if (days === null) {
    res.status(400).json({ status: 400, title: 'Bad Request', detail: `days must be a whole number from 1 to ${MAX_DAYS}.` });
    return null;
  }
  return { companyId, report: await buildCoverage(companyId, days, req.user) };
}

// #1043: a certifier's data file holds the scenarios a shared run ran, nothing
// else, so a scenario never shared is not even named.
function sharedScenariosOnly(datafile, runs) {
  const scenarios = Array.isArray(datafile.scenarios) ? datafile.scenarios : [];
  return { ...datafile, scenarios: scenarios.filter((s) => s && typeof s.code === 'string' && Object.hasOwn(runs, s.code)) };
}

/**
 * The coverage report of a company or provider over the last `days` days, as
 * `user` reads it: a tester sees the scenarios of their view only. Shared with
 * the published reports (#972 part 4), which a Test Manager makes. A
 * certifier (#1043) reads the runs shared with certifiers and their scenarios.
 */
async function buildCoverage(companyId, days, user) {
  const certifier = user.role === 'certification_user';
  const { runs, warnings } = await latestRuns(companyId, days, user);
  let datafile = await readDatafile(companyId);
  if (datafile && certifier) datafile = sharedScenariosOnly(datafile, runs);
  else if (datafile && user.role !== 'test_manager') {
    datafile = viewForTester(datafile, user.email, getRunSelection(companyId, user.id));
  }
  const framework = frameworkConfigOf(companyId);
  const allFindings = all('SELECT * FROM finding WHERE company_id = ?', [companyId]);
  // The function and matrix views list open findings by these fields only.
  const findings = allFindings.filter((f) => f.status !== 'resolved')
    .map(({ id, title, category, status, scenario_code: code }) => ({ id, title, category, status, scenario_code: code }));
  // #1029: the simulator's deliberate errors say how well OSCAR sees an error,
  // not how the provider conforms: kept out of every view, listed apart.
  const { datafile: provided, simulated } = splitSimulated(datafile || { scenarios: [] });
  const input = {
    framework: framework || {}, datafile: provided, runs, findings, collectionVersion: currentCollectionVersion(),
    catalogue: catalogueEntries(),
  };
  // Three views of the same input, each a block of work of its own: the
  // thread is given back between them, as it is between two readings of runs.
  const coverage = coverageOf(input);
  await nextTurn();
  const { matrix, scenarios } = coverageMatrixOf({ ...input, refusals: warnings });
  await nextTurn();
  const byCapability = withOfferOptions(capabilityCoverageOf({
    ...input, functions: coverage.functions, warnings, findings: allFindings.map(toApiFinding), suggestions: suggestionsOf(companyId),
  }), offerOptionsOf(input.datafile, runs));
  // #994: what the reader may answer on a point (POST /coverage/positions).
  byCapability.positions = { choices: positionChoices(), alwaysRequired: [...ALWAYS_REQUIRED] };
  byCapability.simulatedErrors = simulatedErrorsOf(simulated, runs, warnings);
  return { days, framework: Boolean(framework), datafile: Boolean(datafile), collectionVersion: input.collectionVersion, ...coverage, matrix, scenarios, byCapability };
}

function failed(res, err, companyId) {
  if (err instanceof Refusal) return res.status(err.status).json({ status: err.status, title: 'Conflict', detail: err.message });
  log.error({ err, companyId }, 'coverage report failed');
  return res.status(500).json({ status: 500, title: 'Internal Server Error', detail: 'The coverage report could not be built.' });
}

router.get('/coverage', coverageLimiter, async (req, res) => {
  try {
    const built = await reportOf(req, res);
    return built ? res.json(built.report) : undefined;
  } catch (err) {
    return failed(res, err, req.companyId);
  }
});

router.get('/coverage/download', coverageLimiter, async (req, res) => {
  try {
    const built = await reportOf(req, res);
    if (!built) return undefined;
    const company = get('SELECT name FROM companies WHERE id = ?', [built.companyId]);
    const now = new Date().toISOString();
    const file = coverageWorkbook(built.report, { title: company?.name || '', generatedAt: now.replace('T', ' ').slice(0, 19) + ' UTC' });
    res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    const name = fileNameFor(company?.name, `oscar-coverage-${now.slice(0, 10)}.xlsx`);
    asDownload(req, res, 'coverage', { companyId: built.companyId, filename: name });
    return res.send(file);
  } catch (err) {
    return failed(res, err, req.companyId);
  }
});

module.exports = router;
module.exports.daysOf = daysOf;
module.exports.buildCoverage = buildCoverage;
module.exports.MAX_DAYS = MAX_DAYS;
