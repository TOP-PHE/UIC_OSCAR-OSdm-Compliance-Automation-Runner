// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * runLaunch.js — starting a batch of runs for one company or provider, shared
 * by POST /v1/runs (a person, on the Run page) and POST
 * /v1/api/test-requests (a Company API account, #1342).
 *
 *   launchReadiness(userId, companyId) — what a launch needs there, or why it
 *     cannot start: endpoint suspended, endpoint or credentials or data file
 *     missing, data file unreadable. The answers are those POST /v1/runs has
 *     always given. Async: the data file is read off the thread.
 *   launchDatafile(path) — the data file of a launch or of its preview:
 *     parsed once per version of the file, frozen, the copy the runner's
 *     checks read (#221 review, P2).
 *   waitingRoomRefusal(userId, wanted, companyId) — the ceiling on the runs
 *     one person or one Company API account has queued or running (#1369),
 *     then the ceiling on those of the company and its providers (#1489):
 *     null, or the 429 to answer before anything is queued.
 *   enqueueBatch({ … }) — one run per code, written in one transaction and
 *     queued; the batch's selection kept when there is one (#1029).
 */

const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const { get, all, run: dbRun, transaction, getConfig } = require('../../db/db');
const queue = require('../../worker/queue');
const { credentialsFor } = require('../../utils/testerCredentials');
const { endpointSuspension } = require('../../utils/intrusion');
const RF = require('../../utils/runFilters');
const runDatafile = require('../../utils/runDatafile');
const { storedFramework } = require('../../utils/storedFramework');
const metrics = require('../../utils/metrics');

const SUSPENDED_ENDPOINT = Object.freeze({ status: 409, title: 'Conflict', endpoint_suspended: true,
  detail: 'The OSDM endpoint is suspended: an answer meant to attack OSCAR was detected during a run. A Test Manager resumes it on the API Config page once the provider is checked.' });

// ── The runs an account has waiting (#1369) ──────────────────────────────────
// Each launch route limits how often it is called; none looked at what was
// already waiting, so a pipeline asking again and again could queue tens of
// thousands of runs: the queue, the runs table and the stored results are the
// server's, shared by every company. The ceiling counts the runs of one
// person or one Company API account that are queued or running, all
// companies and providers together.
const WAITING_RUNS_DEFAULT = 5000;

/** The ceiling, from Server Config (MAX_WAITING_RUNS_PER_ACCOUNT), else its default. */
function waitingRunsCeiling() {
  const stored = Number.parseInt(getConfig('MAX_WAITING_RUNS_PER_ACCOUNT', '5000'), 10);
  return Number.isInteger(stored) && stored >= 1 ? stored : WAITING_RUNS_DEFAULT;
}

/**
 * The runs of `userId` queued or running now. The statuses are written as
 * the partial index idx_runs_active has them, so that SQLite reads that
 * index: the runs waiting, never the whole table.
 */
function waitingRunsOf(userId) {
  return Number(get(`SELECT COUNT(*) AS n FROM runs INDEXED BY idx_runs_active WHERE status IN ('QUEUED', 'RUNNING') AND user_id = ?`, [userId])?.n) || 0;
}

// ── The runs a company has waiting (#1489) ───────────────────────────────────
// The ceiling above is per person or account, and a company may have many of
// both: this one counts the runs queued or running for a company and its
// providers, whoever launched them.
const COMPANY_WAITING_RUNS_DEFAULT = 10000;

/** The company's ceiling, from Server Config (MAX_WAITING_RUNS_PER_COMPANY), else its default. */
function companyWaitingRunsCeiling() {
  const stored = Number.parseInt(getConfig('MAX_WAITING_RUNS_PER_COMPANY', String(COMPANY_WAITING_RUNS_DEFAULT)), 10);
  return Number.isInteger(stored) && stored >= 1 ? stored : COMPANY_WAITING_RUNS_DEFAULT;
}

/**
 * The runs queued or running now for the company `companyId` belongs to: the
 * distributor and every one of its providers. idx_runs_active starts with the
 * company, so each is read from that index.
 */
function waitingRunsOfCompany(companyId) {
  const row = get('SELECT id, parent_id FROM companies WHERE id = ?', [companyId]);
  const top = row?.parent_id || row?.id || companyId;
  return Number(get(`SELECT COUNT(*) AS n FROM runs INDEXED BY idx_runs_active
                      WHERE status IN ('QUEUED', 'RUNNING')
                        AND company_id IN (SELECT id FROM companies WHERE id = ? OR parent_id = ?)`, [top, top])?.n) || 0;
}

const tooMany = (waiting, wanted, limit, of, whose) => [429, {
  status: 429, title: 'Too Many Requests',
  detail: `This launch asks for ${wanted} run(s) and ${waiting} are already queued or running for ${whose}: `
    + `together they pass the limit of ${limit}. Wait for the runs to finish, or cancel them, then launch again; nothing was queued.`,
  waiting, wanted, limit, of,
}];

/**
 * Whether `wanted` more runs fit under the ceiling for `userId`, and under
 * the ceiling of the company `companyId` belongs to when one is named: null,
 * or the refusal [429, body] to answer before anything is queued.
 */
function waitingRoomRefusal(userId, wanted, companyId = null) {
  const waiting = waitingRunsOf(userId);
  const limit = waitingRunsCeiling();
  if (waiting + wanted > limit) return tooMany(waiting, wanted, limit, 'account', 'this account');
  if (!companyId) return null;
  const ofCompany = waitingRunsOfCompany(companyId);
  const companyLimit = companyWaitingRunsCeiling();
  if (ofCompany + wanted > companyLimit) return tooMany(ofCompany, wanted, companyLimit, 'company', 'this company and its providers');
  return null;
}

// What a run needs of the user's credentials, in words (the runner reads the
// same row when the job is dequeued; checking here answers at once).
function missingCredentials(c) {
  if (c.auth_mode === 'oauth2') return missingOAuth2(c);
  if (c.auth_mode === 'bearer') return c.access_token_enc ? [] : ['Bearer token (your credentials)'];
  // #1624: the key is the credential of this mode; no token is asked.
  if (c.auth_mode === 'subscription_key') return c.subscription_key_enc ? [] : ['Subscription key (your credentials)'];
  return [];
}

// What the OAuth2 mode needs, in words.
function missingOAuth2(c) {
  const missing = [];
  if (!c.token_url)         missing.push('OAuth2 token URL (your credentials)');
  if (!c.client_id_enc)     missing.push('OAuth2 client_id (your credentials)');
  if (!c.client_secret_enc) missing.push('OAuth2 client_secret (your credentials)');
  if (c.oauth_profile === 'sqills_extension' && !c.oauth_extra_enc) {
    missing.push('OAuth2 extra credential (your Sqills Basic auth value)');
  }
  if (c.oauth_profile === 'custom' && !c.oauth_custom_template) {
    missing.push('OAuth2 custom request template (your credentials)');
  }
  return missing;
}

// The company's limit of runs at once, from its Test Framework. The config
// column is encrypted at rest (issue #60): storedFramework() decrypts it
// before it parses it, or the limit would silently fall back to 1.
function concurrentLimitOf(companyId) {
  let fwConfig = {};
  // #1726: the framework kept for its stored text (utils/storedFramework.js), read and never changed.
  try {
    const framework = storedFramework(companyId);
    if (framework.found) fwConfig = framework.value;
  } catch { fwConfig = {}; }
  // Handle double-nested config (legacy: { config: { concurrentSessionLimit: N } })
  if (fwConfig.config && typeof fwConfig.config === 'object' && !Array.isArray(fwConfig.config)) {
    fwConfig = fwConfig.config;
  }
  return fwConfig.concurrentSessionLimit || 1;
}

/**
 * The data file at `path` for a launch or its preview. A launch read,
 * decrypted and parsed the file each time it was asked, on the server's
 * thread, and a test request of the API did so once per provider; the runner
 * then read it again at the first run's start. This is the runner's copy
 * (utils/runDatafile.js): read once per version of the file, shared, and
 * FROZEN. A launch only reads its data file: whatever writes into what this
 * gives throws. Rejects as the read or the parse would.
 */
async function launchDatafile(path) {
  const { value, from } = await runDatafile.forChecks(path);
  try { metrics.runDatafileReads.inc({ use: 'launch', from }); } catch { /* a metric never stops a launch */ }
  return value;
}

/**
 * What a launch of `userId` in `companyId` needs, or why it cannot start:
 * { company, credentials, datafile, concurrentLimit } or { refusal: [status, body] }.
 * `datafile` is frozen (launchDatafile).
 */
async function launchReadiness(userId, companyId) {
  const company = get('SELECT * FROM companies WHERE id = ?', [companyId]);
  if (!company) return { refusal: [404, { status: 404, title: 'Company not found.' }] };
  // An endpoint suspended after an intrusion attempt takes no run (utils/intrusion.js).
  if (endpointSuspension(companyId)) return { refusal: [409, SUSPENDED_ENDPOINT] };
  // Credentials are per user and company (#540).
  const credentials = credentialsFor(userId, companyId);
  if (!credentials) return { refusal: [404, { status: 404, title: 'User not found.' }] };

  const missing = [];
  if (!company.api_base) missing.push('OSDM API endpoint (set on the Company tab)');
  missing.push(...missingCredentials(credentials));
  if (!company.datafile_path || !fs.existsSync(company.datafile_path)) missing.push('data file');
  if (missing.length > 0) {
    return { refusal: [400, { status: 400, title: 'Bad Request', detail: `Cannot start run — missing: ${missing.join(', ')}.`, missing }] };
  }

  // The data file on disk is AES-256-GCM encrypted (OSCAR1 envelope), or
  // legacy plaintext: the read handles both.
  let datafile;
  try {
    datafile = await launchDatafile(company.datafile_path);
  } catch (err) {
    return { refusal: [400, { status: 400, title: 'Bad Request', detail: 'Could not parse data file: ' + err.message }] };
  }
  return { company, credentials, datafile, concurrentLimit: concurrentLimitOf(companyId) };
}

/**
 * One run per code, written in one transaction, then queued: { batchId, runs }
 * (each run's id, status, scenario_code, batch_id, queued_at). `selection`,
 * when given, is kept as what the batch was chosen by (#1029 PR 3).
 */
function enqueueBatch({ companyId, userId, company, credentials, codes, concurrentLimit, selection }) {
  const batchId = randomUUID();
  const runs = [];
  transaction(() => {
    for (const code of codes) {
      const runId = randomUUID();
      dbRun(
        `INSERT INTO runs (id, company_id, user_id, status, auth_mode_used, api_base_used, datafile_hash_used, env_name_used, batch_id, scenario_code)
         VALUES (?, ?, ?, 'QUEUED', ?, ?, ?, ?, ?, ?)`,
        [runId, companyId, userId, credentials.auth_mode, company.api_base, company.datafile_hash || null,
         `OTST_${company.slug}_Env`, batchId, code]
      );
      runs.push({ runId, code });
    }
    if (selection !== undefined) {
      dbRun('INSERT INTO run_batch (batch_id, company_id, selection) VALUES (?, ?, ?)',
        [batchId, companyId, JSON.stringify(RF.withDefaults(selection))]);
    }
  });

  // The queue respects the company's limit of runs at once.
  for (const { runId, code } of runs) {
    queue.enqueue({ runId, companyId, scenarioOverride: code, concurrentLimit, batchId, scenarioCode: code, userId });
  }

  return {
    batchId,
    runs: all(`SELECT id, status, scenario_code, batch_id, queued_at FROM runs WHERE company_id = ? AND batch_id = ? ORDER BY +queued_at ASC`,
      [companyId, batchId]),
  };
}

module.exports = {
  launchReadiness, launchDatafile, enqueueBatch, missingCredentials, concurrentLimitOf,
  waitingRoomRefusal, waitingRunsOf, waitingRunsCeiling, WAITING_RUNS_DEFAULT,
  waitingRunsOfCompany, companyWaitingRunsCeiling, COMPANY_WAITING_RUNS_DEFAULT,
};
