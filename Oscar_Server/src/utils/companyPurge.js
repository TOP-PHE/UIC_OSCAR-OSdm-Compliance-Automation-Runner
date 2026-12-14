// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * Deleting a company removes what it holds, without anyone reading it: every
 * row naming the company, the rows hanging from its runs and findings, the
 * provider links naming it, its pending registrations, and its data files on
 * disk. The administrator who deletes it never sees any of it. The lines of
 * the audit trail that named the company stay, under no company.
 *
 * Every table with a company_id column is in OWNED or KEPT:
 * admin-no-test-config.test.js reads the schema and fails on a new one.
 */

const fs = require('node:fs');
const { run, transaction } = require('../db/db');
const path = require('node:path');
const { liveDatafilePath, previousDatafilePath, DATAFILES_DIR } = require('./datafileWrite');

// What a run stores names its company too, and is found through the run
// (#1295): each of these tables has an index on run_id, where a run's rows are
// neighbours. By company, run_requests has no index, and the checks' own was
// sorted by the text of the check: it cost each stored run hundreds of pages.
const THROUGH_RUNS = ['run_assertions', 'run_requests', 'run_suites'];
// Rows that hang from the company's runs and findings: deleted first, the
// checks before the requests and suites they point to.
const BY_PARENT = [
  'DELETE FROM run_events WHERE run_id IN (SELECT id FROM runs WHERE company_id = ?)',
  'DELETE FROM run_warning_lines WHERE run_id IN (SELECT id FROM runs WHERE company_id = ?)',
  'DELETE FROM run_artifacts WHERE run_id IN (SELECT id FROM runs WHERE company_id = ?)',
  ...THROUGH_RUNS.map(table => `DELETE FROM ${table} WHERE run_id IN (SELECT id FROM runs WHERE company_id = ?)`),
  'DELETE FROM finding_comment WHERE finding_id IN (SELECT id FROM finding WHERE company_id = ?)',
];
// Every table naming the company, children before the runs they point to.
const OWNED = [
  'run_requests', 'run_assertions', 'run_suites', 'run_share', 'run_batch', 'security_event',
  'report_comparisons', 'report_templates', 'test_frameworks', 'test_resources', 'places_cache',
  'run_selections', 'tester_credentials', 'provider_access', 'finding_suggestion', 'finding',
  'ai_access_request', 'ai_config', 'ai_analysis', 'ai_setup', 'provider_checklist', 'api_key', 'api_account_key', 'test_request', 'test_suite', 'api_account',
  'checklist_import', 'coverage_report', 'access_request', 'runs', 'users',
];
// Kept: the audit trail, whose lines stay under no company (a line cannot
// name a row that is gone). The company row itself goes last.
const KEPT = ['auth_events', 'companies'];
const DELETE_OWNED = OWNED.filter(table => !THROUGH_RUNS.includes(table))
  .map(table => `DELETE FROM ${table} WHERE company_id = ?`);

/** Deletes every row of the company and its data files. The caller checks it may. */
function purgeCompany(company) {
  const id = company.id;
  transaction(() => {
    run('PRAGMA defer_foreign_keys = ON');
    for (const sql of BY_PARENT) run(sql, [id]);
    for (const sql of DELETE_OWNED) run(sql, [id]);
    run('DELETE FROM provider_operator WHERE provider_id = ? OR operator_id = ?', [id, id]);
    run('DELETE FROM pending_registrations WHERE company_slug = ?', [company.slug]);
    run('UPDATE auth_events SET company_id = NULL WHERE company_id = ?', [id]);
    run('DELETE FROM companies WHERE id = ?', [id]);
  });
  // The files named after the slug, and the live file where the row says it is
  // (a slug changed before 1.11.471 left it under the old name).
  const stored = company.datafile_path && path.dirname(path.resolve(company.datafile_path)) === DATAFILES_DIR
    ? [path.resolve(company.datafile_path)] : [];
  for (const file of [liveDatafilePath(company.slug), previousDatafilePath(company.slug), ...stored]) {
    try { fs.rmSync(file, { force: true }); } catch { /* the rows are gone; a file left is removed by hand */ }
  }
}

module.exports = { purgeCompany, OWNED, KEPT, THROUGH_RUNS, BY_PARENT };
