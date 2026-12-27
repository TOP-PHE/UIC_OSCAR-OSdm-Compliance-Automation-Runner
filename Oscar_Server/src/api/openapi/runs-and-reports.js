// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * OpenAPI entries of the run routes (routes/runs.js, /v1/runs) and of the
 * report routes (routes/reports.js, /v1/reports) that openapi.js does not
 * describe itself.
 */

const { bearer, pathParam, queryParam, jsonBody } = require('./common');

const runs = ['Runs'];
const reports = ['Reports'];

const runId = pathParam('id', 'Run id');
const batchId = pathParam('batchId', 'Batch id (batch_id of its runs)');
const integerPath = (name, description) => ({ name, in: 'path', required: true, description, schema: { type: 'integer' } });

const ok = (description) => ({ 200: { description } });
const noRun = { 404: { description: 'No run the caller may see' } };
const noBatch = { 404: { description: 'No run of the batch the caller may see' } };
const testManagersOnly = { 403: { description: 'Test Managers only' } };

// #1243: what is said wherever an answer holds a part of a run's detail.
const DETAIL_KEPT = 'A run\'s detail (the bodies and headers of its requests and answers, its log, its report files) is kept for a number of days, 90 by default (the server setting RUN_DETAIL_RETENTION_DAYS, #1243); its result stays: its checks, their failure texts and its warnings. `detail_removed_at` says since when the detail of the run is no longer kept (UTC), else null.';

// Who reads a run: the visibility rule, widened for a run shared with the reader's company.
const READ_RULE = 'Readable by whoever may see the run (own company or provider: a Test Manager every run, a tester their own and the Test Managers\' runs; a certifier only for a run shared with certifiers; never an administrator), or by a Test Manager of a company the run is shared with (#901), for whom the distributor\'s people are named by the distributor.';

/** A read of one run: GET, with the run id and the read rule. */
function runRead(summary, description, extra = {}) {
  return {
    get: {
      tags: runs, summary, security: bearer,
      description: `${READ_RULE} ${description}`,
      parameters: [runId, ...(extra.parameters || [])],
      responses: { ...ok(extra.ok || 'The answer'), ...noRun, ...extra.responses },
    },
  };
}

/** Share with certifiers or with the operating company, one run or one batch. */
function shareOps(target, one, summaries, descriptions, conflicts, refused = testManagersOnly) {
  const param = one ? runId : batchId;
  const missing = one ? noRun : noBatch;
  return {
    post: { tags: runs, summary: summaries[0], security: bearer, description: descriptions[0], parameters: [param],
      responses: { ...ok(`Shared ${target}`), ...refused, ...missing, ...conflicts } },
    delete: { tags: runs, summary: summaries[1], security: bearer, description: descriptions[1], parameters: [param],
      responses: { ...ok('Revoked'), ...refused, ...missing } },
  };
}

const TM_SEES = 'Test Managers only, on runs they may see (own company or its providers; 404 otherwise).';
// 1.11.477: certifier sharing is also the tester's, for their own runs.
const CERT_SHARERS = 'A Test Manager, on runs they may see (own company or its providers), or a tester on their own runs; 404 otherwise.';
const notCertifiers = { 403: { description: 'Certifiers and administrators' } };

module.exports = {
  '/v1/runs/queue-status': {
    get: { tags: runs, summary: 'The queued and running runs of the company, and its run slots', security: bearer,
      description: 'Members only: administrators and certifiers get 403. For the request\'s company (or provider). { company_id, concurrent_limit (Test Framework concurrentSessionLimit, default 1), slots_used, slots_available, runs: [{ id, status, scenario_code, batch_id, user_email, is_current_user, position, queued_at, started_at }] }; position is the place in the queue of a QUEUED run. A tester gets id, scenario_code, batch_id and user_email of their own runs only (null for the others).',
      responses: { ...ok('Queue state'), 403: { description: 'Administrators and certifiers' } } },
  },
  '/v1/runs/stop-all': {
    post: { tags: runs, summary: 'Stop the caller\'s queued and running runs at once', security: bearer,
      description: 'Queued runs leave the queue, running ones have their process ended; all are marked CANCELLED. A tester or Test Manager stops only the runs they started; an administrator stops every active run of the server. Audited. Answer: { stopped, running_cancelled, queued_cancelled, processes_killed, scope: own | platform }.',
      responses: { ...ok('What was stopped'), 403: { description: 'Certifiers cannot stop runs' } } },
  },
  '/v1/runs/batch/{batchId}': {
    get: { tags: runs, summary: 'The runs of a batch and their status counts', security: bearer,
      description: 'Only the runs of the batch the caller may see (the run visibility rule). { batch_id, total, completed, running, queued, failed, cancelled, runs: [{ id, status, scenario_code, queued_at, started_at, completed_at, exit_code, detail_removed_at }] }.',
      parameters: [batchId],
      responses: { ...ok('The batch'), ...noBatch } },
  },
  '/v1/runs/batch/{batchId}/reports.zip': {
    get: { tags: runs, summary: 'Every report of a batch in one ZIP file', security: bearer,
      description: 'application/zip, one entry per stored artifact of each run of the batch in the request\'s company that the caller may see, named after its scenario. Each entry is compressed (DEFLATE; one that compression does not make smaller is stored): the file opens in the usual tools and holds each report byte for byte (#1596). The file is sent as it is made, a report at a time, without a Content-Length. An archive the ZIP format cannot hold (65,535 entries, 4 GB) is cut: the download fails. The caller\'s right to each run is asked again before each of its reports is read: a run no longer the caller\'s, or a session that ended, cuts the download too, and so does a reader that takes nothing for a minute. Limited to 30 downloads a minute, and to two files being sent to one account at a time. A run whose detail is no longer kept (#1243) has no report in the archive; when that is so of every run of the batch, the 404 says it, with the day the detail was removed.',
      parameters: [batchId],
      responses: { 200: { description: 'The ZIP file', content: { 'application/zip': { schema: { type: 'string', format: 'binary' } } },
        headers: { 'X-Archive-Entries': { description: 'How many files the archive holds at most (the reports found where they are kept), to show how far a download is. A report that cannot be read is counted and left out: decide nothing on it. The size of the file is not known before it is made.', schema: { type: 'integer' } } } },
        403: { description: 'No company context' }, 404: { description: 'No run of the batch the caller may see, no report yet, or the reports of the batch are no longer kept (text/plain says which)' },
        429: { description: 'Too many downloads in a minute, or two files already being sent to this account (Retry-After: 30)' }, 500: { description: 'The first report could not be put in an archive' } } },
  },
  '/v1/runs/batch/{batchId}/share': shareOps('with certifiers', false,
    ['Share the finished runs of a batch with certifiers (#1041)', 'Revoke certifier access to every run of a batch (#1041)'],
    [`${CERT_SHARERS} Runs not finished are not shared and come back with their reason; runs already shared keep who shared them and when. Audited per run. Answer: { shared, runs: [{ id, shared, reason? }] }.`,
      `${CERT_SHARERS} Audited per run changed. Answer: { runs: [{ id, shared: false }] }.`], {}, notCertifiers),
  '/v1/runs/batch/{batchId}/share-with-operator': shareOps('with the operating company', false,
    ['Share the runs of a batch with the company that operates the provider (#901)', 'Stop sharing the runs of a batch with the operating company (#901)'],
    [`${TM_SEES} Each finished run of a provider whose operator link is accepted is shared; the others come back with their reason. Audited per run. Answer: { shared, runs: [{ id, shared, reason? }] }.`,
      `${TM_SEES} Answer: { runs: [{ id, shared: false }] }.`]),
  '/v1/runs/{id}/logs': runRead('The log lines of a run',
    `Up to 500 lines after since_id, oldest first: { run_id, status, events: [{ id, ts, level, message, category, phase, suite_name, request_name, http_status }], has_more }. With search, up to 5,000 lines are read and the matching ones (at most 500) returned. ${DETAIL_KEPT} For such a run the answer is 200 as before, with no line: { run_id, status, events: [], has_more: false, detail_removed_at }.`,
    { ok: 'Log lines', parameters: [
      queryParam('since_id', 'Only lines with a larger id (the last id received)', { type: 'integer' }),
      queryParam('category', 'Only lines of this category'),
      queryParam('phase', 'Only lines of this phase'),
      queryParam('suite', 'Only lines of this suite'),
      queryParam('search', 'Only lines holding this text (case ignored)'),
    ] }),
  '/v1/runs/{id}/assertions': runRead('The checks of a run, by suite and request',
    '{ run_id, summary: { total, passed, failed }, by_category, by_domain, suites: [{ …, requests: [{ id, suite_id, request_name, http_method, http_url, http_status, duration_ms, total, passed, failed, result, vendor_capability, …, assertions }] }] }. A request is its line and its checks: its bodies, headers and context are read one request at a time (`/v1/runs/{id}/requests/{reqId}`).',
    { ok: 'The checks', parameters: [
      queryParam('status', 'passed or failed: only those checks', { type: 'string', enum: ['passed', 'failed'] }),
      queryParam('category', 'Only checks of this category'),
      queryParam('domain', 'Only checks of this domain'),
      queryParam('suite', 'Only this suite'),
    ] }),
  '/v1/runs/{id}/requests': runRead('The HTTP requests of a run, without bodies',
    `{ run_id, total, filter, scenario, requests: [{ id, suite_id, scenario_name, suite_name, request_name, http_method, http_url, http_status, duration_ms, parent_request_id, passed, failed, has_request_body, has_response_body }], detail_removed_at }, in the order sent. ${DETAIL_KEPT} The requests of such a run are listed as before, by name and status, with has_request_body and has_response_body false.`,
    { ok: 'The requests', parameters: [
      queryParam('status_filter', 'failed: a non-2xx status or a failed check; non2xx: a non-2xx status; all (default)', { type: 'string', enum: ['all', 'failed', 'non2xx'], default: 'all' }),
      queryParam('scenario', 'Only this scenario'),
    ] }),
  '/v1/runs/{id}/requests/{reqId}': runRead('One HTTP request of a run, with its bodies and headers',
    `{ request (bodies, headers and context as stored for the run), parent, children, detail_removed_at }; parent and children are short summaries without bodies. ${DETAIL_KEPT} The request of such a run is answered as before (200), its bodies and headers null.`,
    { ok: 'The request', parameters: [integerPath('reqId', 'Request id within the run')],
      responses: { 404: { description: 'No run the caller may see, or no such request in it' } } }),
  '/v1/runs/{id}/artifacts': runRead('The stored reports of a run',
    `{ run_id, artifacts: [{ id, type, filename }], detail_removed_at }; type html_report or json_results. ${DETAIL_KEPT} Such a run has no artifact.`,
    { ok: 'The artifacts' }),
  '/v1/runs/{id}/artifacts/{aid}': runRead('Download one stored report of a run',
    'Served inline: text/html for an HTML report, else application/json.',
    { ok: 'The file', parameters: [pathParam('aid', 'Artifact id')],
      responses: { 403: { description: 'The stored file is not where artifacts are kept' },
        404: { description: 'No run the caller may see, no such artifact, or its file is missing. For a run whose detail is no longer kept (#1243): { status, title, detail, detail_removed_at }, the title saying the day it was removed' },
        500: { description: 'The file could not be read' } } }),
  '/v1/runs/{id}/share': shareOps('with certifiers', true,
    ['Share a finished run with certifiers', 'Revoke certifier access to a run'],
    [`${CERT_SHARERS} A certifier can read a run only once it is shared. Audited. Answer: { ok, run: { id, shared_with_certifier_at, shared_with_certifier_by } }.`,
      `${CERT_SHARERS} Certifiers lose access at once. Audited. Answer: { ok, run: { id, shared_with_certifier_at: null } }.`],
    { 409: { description: 'The run is not finished (COMPLETED, FAILED or CANCELLED)' } }, notCertifiers),
  '/v1/runs/{id}/share-with-operator': shareOps('with the operating company', true,
    ['Share a finished run of a provider with the company that operates it (#901)', 'Stop sharing a run with the operating company (#901)'],
    [`${TM_SEES} The provider must be linked to that company and the link accepted; that company's Test Managers can then read the run. Audited. Answer: { ok, run: { id, shared } }.`,
      `${TM_SEES} Audited when a share was revoked. Answer: { ok, run: { id, shared: false } }.`],
    { 409: { description: 'Not a provider\'s run, no accepted operator link, or the run is not finished' } }),

  '/v1/reports/comparisons': {
    get: { tags: reports, summary: 'The stored run comparisons', security: bearer,
      description: 'The request\'s company: up to 100, newest first, of runs not deleted. A certifier naming no company gets up to 200 across companies, only those whose two runs are shared with certifiers; an administrator gets an empty list. { comparisons: [{ id, run_a_id, run_b_id, created_at, run_a_date, run_b_date }] }.',
      responses: ok('The comparisons') },
  },
  '/v1/reports/comparisons/{id}': {
    get: { tags: reports, summary: 'One stored run comparison', security: bearer,
      description: 'Only when the caller may see both runs (the run visibility rule). { id, created_at, run_a, run_b, …the stored diff }.',
      parameters: [pathParam('id', 'Comparison id')],
      responses: { ...ok('The comparison'), 404: { description: 'No such comparison, or one of its runs not visible to the caller' } } },
  },
  '/v1/reports/configured': {
    post: { tags: reports, summary: 'A filtered report over several runs (Report Builder)', security: bearer,
      description: 'Body: { run_ids, filters: { status: passed | failed, categories, domains, severities }, title }. run_ids names 50 runs at most (#1242); a report over more runs is asked in several calls. Every run must be one the caller may see. Answer: { title, generated_at, filters, run_ids, summary, by_domain, by_category, suites, events, detail_removed, capability_matrix, offer_options, assertions }. events holds no log line of a run whose detail is no longer kept (#1243); detail_removed names those runs: [{ run_id, detail_removed_at }]. Everything else of the answer is the result of the runs, and reads the same before and after.',
      requestBody: jsonBody('{ run_ids, filters?, title? }'),
      responses: { ...ok('The report'), 400: { description: 'No run_ids, or more than 50 of them (max_run_ids gives the maximum)' }, 403: { description: 'A run the caller may not see: foreign_run_ids' } } },
  },
  '/v1/reports/requests/{id}/messages': {
    get: { tags: reports, summary: 'The HTTP exchange of one request of a run, with its neighbours', security: bearer,
      description: 'Only for a run the caller may see. { id, run_id, request_name, suite_name, scenario_name, http_method, http_url, http_status, result, duration_ms, req_headers, req_body, resp_headers, resp_body, prev_id, next_id, position, total, failed_only, detail_removed_at }; bodies and headers as stored for the run. Once the detail of the run is no longer kept (#1243) the four are null and detail_removed_at says since when (UTC); it is null otherwise.',
      parameters: [integerPath('id', 'Request id'), queryParam('failed_only', 'true: prev_id, next_id, position and total count failed requests only', { type: 'string', enum: ['true', 'false'] })],
      responses: { ...ok('The exchange'), 400: { description: 'Not a positive integer id' }, 404: { description: 'No such request in a run the caller may see' } } },
  },
  '/v1/reports/templates': {
    get: { tags: reports, summary: 'The saved Report Builder templates', security: bearer,
      description: 'The caller\'s own templates and, for a member, those of the request\'s company or provider; a platform role sees its own only. { templates: [{ id, name, config, created_at, updated_at, created_by }] }.',
      responses: ok('The templates') },
    post: { tags: reports, summary: 'Save a Report Builder template', security: bearer,
      description: 'Body: { name, config } (config: the Report Builder\'s choices). A member\'s template is stored for the request\'s company or provider; a platform role\'s is its own, with no company. Answer: { id, name, config }.',
      requestBody: jsonBody('{ name, config? }'),
      responses: { 201: { description: 'Saved' }, 400: { description: 'No name' } } },
  },
  '/v1/reports/templates/{id}': {
    delete: { tags: reports, summary: 'Delete a Report Builder template', security: bearer,
      description: 'Its author, or a Test Manager of its company. A template the caller cannot see answers 404, like an unknown one.',
      parameters: [pathParam('id', 'Template id')],
      responses: { ...ok('{ deleted: true }'), 403: { description: 'A colleague\'s template, and the caller is not a Test Manager' }, 404: { description: 'No such template, or one the caller cannot see' } } },
  },
  '/v1/reports/trends/summary': {
    get: { tags: reports, summary: 'The most failing checks of the company over 30 days', security: bearer,
      description: 'Finished runs of the request\'s company queued in the last 30 days, the latest 500 of them at most (#1295); a certifier counts runs shared with certifiers only, a tester their own and the Test Managers\', an administrator gets an empty list. { company_id, top_failures: [{ assertion_key, assertion_name, category, domain, severity, run_count, fail_count, pass_rate }], runs_read, more_runs }: run_count is how many times the check was made, pass_rate a percentage to one decimal, runs_read the runs counted, more_runs true when the period holds more finished runs than those.',
      parameters: [queryParam('limit', 'At most this many (default 20, at most 50)', { type: 'integer', default: 20, maximum: 50 })],
      responses: { ...ok('The checks'), 400: { description: 'No company context' } } },
  },
  '/v1/reports/trends': {
    get: { tags: reports, summary: 'The last results of one check across runs', security: bearer,
      description: 'Read from the latest 500 finished runs of the request\'s company, newest first, until it has the results asked (#1295); same role rules as /v1/reports/trends/summary. { assertion_key, points: [{ run_id, passed, error, category, severity, scenario_code, completed_at }], runs_read, more_runs }: runs_read is how many runs were looked at, more_runs true when the company has older finished runs that were not.',
      parameters: [
        { name: 'assertion_key', in: 'query', required: true, description: 'The check', schema: { type: 'string' } },
        queryParam('limit', 'At most this many (default 20, at most 100)', { type: 'integer', default: 20, maximum: 100 }),
      ],
      responses: { ...ok('The results'), 400: { description: 'No assertion_key, or no company context' } } },
  },
};
