// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * structureResults.js — Post-run extraction of structured assertion results
 *
 * Reads .bru_results.json from a completed run's artifacts and populates
 * the three-level normalized tables (run_suites, run_requests, run_assertions)
 * with classified assertion data.
 *
 * Called by runner.js after Bruno completes and artifacts are copied.
 *
 * Returns: { suites: N, requests: N, assertions: N }
 */

const fs   = require('node:fs');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { safeJoinUuid } = require('../utils/paths');
const { keptProblemOf } = require('../utils/requestProblem');
const { db: database, run: dbRun, get, transaction, colEncrypt, colDecrypt, decrypt } = require('../db/db');

// Inline UUID regex (see comment in reports/diff.js) — Sonar's taint
// analyzer (jssecurity:S6549) requires the validation to live in the
// same function as the filesystem call to recognise it as a sanitizer.
const RUN_ID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const {
  classifyCategory,
  classifyDomain,
  classifyOfferPart,
  classifySeverity,
  isParameterized,
  extractExpected,
  extractActual
} = require('./classifier');
const { extractRequestContext } = require('./contextExtractors');
const { layoutOf, spanReader, ResultsFileError, MAX_ENTRY_BYTES } = require('./resultsParts');
const { readReportFile } = require('../utils/reportFile');
const { byteBudget } = require('../utils/byteBudget');
const { MAX_RESULT_BYTES } = require('../utils/runResults');

const ARTIFACTS_DIR = path.resolve(__dirname, '../../data/artifacts');

// Maximum size (bytes) of a single request or response body persisted to DB.
// Bodies larger than this are truncated with a marker. Default 100 KB which
// covers ~99% of OSDM payloads while keeping per-run storage bounded.
const MAX_BODY_SIZE = Number.parseInt(process.env.MAX_BODY_SIZE || '102400', 10);

/**
 * Serialize an object/string to a JSON string of bounded size. Returns NULL
 * if the input is empty. If the serialization exceeds MAX_BODY_SIZE, the
 * result is truncated with a "[truncated NNN bytes]" suffix so the consumer
 * can detect the cut.
 */
function serializeBounded(value) {
  if (value === null || value === undefined || value === '') return null;
  let str;
  if (typeof value === 'string') str = value;
  else {
    try { str = JSON.stringify(value); } catch (_e) { return null; }
  }
  if (str.length <= MAX_BODY_SIZE) return str;
  const cut = MAX_BODY_SIZE - 32;
  return str.slice(0, cut) + `\n[truncated ${str.length - cut} bytes]`;
}

/**
 * Extract response body from Bruno's entry. Bruno's serialization varies
 * across versions / endpoints — try common shapes in order.
 */
function getResponseBody(entry) {
  const r = entry?.response;
  if (!r) return null;
  return r.data ?? r.body ?? r.json ?? r.text ?? null;
}

function getRequestBody(entry) {
  const r = entry?.request;
  if (!r) return null;
  return r.data ?? r.body ?? r.json ?? null;
}

function getHeaders(obj) {
  if (!obj?.headers) return null;
  // Bruno headers can be: array of {name,value}, plain object, or Map-like
  if (Array.isArray(obj.headers)) {
    const out = {};
    for (const h of obj.headers) {
      if (h?.name && !h.disabled) out[h.name] = h.value;
    }
    return out;
  }
  if (typeof obj.headers === 'object') return obj.headers;
  return null;
}

// ─── Credential redaction (issue #17 server-side path) ────────────────────────
// PR #21 redacted secrets in mergeReport.js (the Bruno-side merged HTML/JSON
// report), but the OSCAR server ALSO captures full request/response data into
// run_requests for the Report Builder (report-builder.html). That second path
// was leaking the same secrets — Authorization, Ocp-Apim-Subscription-Key,
// and the client_secret/access_token bodies of /token POSTs all rendered in
// clear text in the Report Builder's Headers / Body tabs.
//
// We redact at WRITE time (here) so the DB never holds the plaintext secret
// in run_requests — old data with the secret stays until overwritten by a
// new run, but no new data accumulates.
const SENSITIVE_HEADER_NAMES = new Set([
  'authorization',
  'proxy-authorization',
  'x-subscription-key',
  'ocp-apim-subscription-key',
  'apikey',
  'api-key',
  'x-api-key',
  'x-auth-token',
  'x-access-token',
  'x-requestor',          // custom OSDM operator header (carries identity)
  'requestor',            // OSDM Requestor header — identity, masked like the reports do
  'cookie',
  'set-cookie'
]);
const REDACTED_MARKER = '[REDACTED — credential]';

// Traces improvement: PARTIAL masking for credential header values. Keeping
// the head (scheme + token start) and the tail lets a tester verify "the
// right token was sent" and correlate two requests without exposing a usable
// secret — same idea as card-number masking. Graduated: long values (tokens)
// keep head 10 / tail 4; short identity-style values (Requestor) keep
// head 3 / tail 2; anything shorter is fully redacted.
function maskCredentialValue(v) {
  const s = String(v == null ? '' : v);
  if (s.length >= 24) {
    return `${s.slice(0, 10)}…[masked ${s.length - 14} chars]…${s.slice(-4)}`;
  }
  if (s.length >= 8) {
    return `${s.slice(0, 3)}…[masked ${s.length - 5} chars]…${s.slice(-2)}`;
  }
  return REDACTED_MARKER;
}

// NEW-03: the name list above only catches credentials in headers we can name.
// A Test Manager's dedicated header can be called anything (X-My-Auth: <token>),
// so its value renders verbatim. Redact by VALUE as well: mask any header whose
// value contains one of the run's own resolved secrets, wherever it sits and
// whatever the header is named. Only the secret substring is masked, so a header
// that carries both a trace id and a token keeps the trace id — and a header with
// no secret (an OSDM version, a correlation / session id, Accept) is untouched,
// exactly what the maintainer asked to preserve for debugging.
function maskSecretsInValue(v, secrets) {
  if (v == null || !secrets || secrets.length === 0) return v;
  let s = String(v);
  for (const secret of secrets) {
    // split/join, never a dynamic RegExp — the secret is attacker-influenced
    // text and must not be compiled as a pattern (ReDoS / CodeQL).
    if (secret && s.includes(secret)) s = s.split(secret).join(maskCredentialValue(secret));
  }
  return s;
}

// #1642: a value OSCAR masked already. The results file is masked before it
// is kept (reports/redactResults.js) with the function above, and read back
// here: such a value is kept as it is, so a row says what it said before
// (masked again, its count would be that of the masked form).
const MASKED_FORM = /…\[masked \d+ chars\]…/;
function maskedAlready(v) {
  return typeof v === 'string' && (v === REDACTED_MARKER || MASKED_FORM.test(v));
}

// #1467: `dedicatedNames` are the names (lower case) of the company's
// dedicated headers. Their values are the Test Manager's (GET /v1/company
// hides them from everyone else), so they are masked like a credential in
// what is kept of a run, which testers, certifiers and an operating company
// may read.
function redactHeaders(headersObj, secrets = [], dedicatedNames = null) {
  if (!headersObj || typeof headersObj !== 'object') return headersObj;
  const out = {};
  for (const [k, v] of Object.entries(headersObj)) {
    const name = String(k).toLowerCase();
    if (!SENSITIVE_HEADER_NAMES.has(name) && !dedicatedNames?.has(name)) out[k] = maskSecretsInValue(v, secrets);   // any other header: mask only a credential substring
    else out[k] = maskedAlready(v) ? v : maskCredentialValue(v);   // a credential header, or a dedicated one: the whole value, once (#1642)
  }
  return out;
}

/**
 * The dedicated headers of a run's company (#1467): { names, values }, the
 * names in lower case, the values of 8 characters or more that are written
 * as they are sent (one that holds a template is filled in by the run with
 * values masked on their own). Empty when the company has none, or they
 * cannot be read.
 */
function runDedicatedHeaders(runId) {
  const names = new Set();
  const values = [];
  try {
    const row = get('SELECT c.extra_headers FROM runs r JOIN companies c ON c.id = r.company_id WHERE r.id = ?', [runId]);
    const list = row?.extra_headers ? JSON.parse(colDecrypt(row.extra_headers)) : [];
    for (const entry of Array.isArray(list) ? list : []) {
      if (typeof entry?.name !== 'string' || entry.name === '') continue;
      names.add(entry.name.toLowerCase());
      const value = typeof entry.value === 'string' ? entry.value : '';
      if (value.length >= 8 && !value.includes('{{')) values.push(value);
    }
  } catch { /* headers that cannot be read are headers the run did not send */ }
  return { names, values: [...new Set(values)] };
}

// The run's own resolved secrets, for value-based redaction. The access token
// (cached), the APIM subscription key and the OAuth "extra" are the values a
// dedicated header can carry under a tenant-chosen name. Short/empty values are
// skipped so a trivial value cannot cause every header to be masked.
function runCredentialSecrets(runId) {
  const runRow = get('SELECT user_id, company_id FROM runs WHERE id = ?', [runId]);
  if (!runRow?.user_id) return [];
  // The credentials the run used: its user's, for its company (#540).
  const u = get('SELECT cached_token_enc, subscription_key_enc, oauth_extra_enc FROM tester_credentials WHERE user_id = ? AND company_id = ?',
    [runRow.user_id, runRow.company_id]);
  if (!u) return [];
  const out = [];
  for (const enc of [u.cached_token_enc, u.subscription_key_enc, u.oauth_extra_enc]) {
    try {
      const v = enc ? decrypt(enc) : null;
      if (v && String(v).length >= 8) out.push(String(v));
    } catch { /* a value we cannot decrypt is one we cannot match; skip it */ }
  }
  return [...new Set(out)];
}

// What a plan masks in the headers it keeps: the run's secrets by value, with
// the values of the dedicated headers, and those headers by name (#1467).
function secretsOfRun(runId) {
  const dedicated = runDedicatedHeaders(runId);
  return { runSecrets: [...new Set([...runCredentialSecrets(runId), ...dedicated.values])], dedicatedNames: dedicated.names };
}

// Auth endpoints (URL matches /token | /login | /auth | /logon | /oauth) carry
// client_id / client_secret / password in the request body, and access_token /
// refresh_token in the response body. Strip the entire body for these.
function isAuthRequestUrl(url) {
  return /\/(token|login|auth|logon|oauth)/i.test(String(url || ''));
}

/**
 * Heuristic linkage for the "navigate up/down through message chain" feature.
 *
 * The OSDM flow generally goes:
 *   /offers → /bookings (booking references an offerId from /offers)
 *   /booking/{id} → /refund-offers → /refunds
 *   /booking/{id} → /exchange-offers → /exchanges
 *   /booking/{id} → /fulfillments
 *
 * For now we use a path-based heuristic: a request to one of the "child"
 * endpoints links to the most recent earlier "parent" request from the same
 * scenario (same run_id + scenario_name), among the last PARENT_WINDOW
 * requests of that scenario that have a URL. Since #1239 those are the
 * requests this run's results stored, kept in memory by the plan (one query
 * with a join per stored request before): a run's results are stored by one
 * extraction, in order, so they are the same requests.
 *
 * This stays accurate without needing to parse offerIds out of every body,
 * which would be brittle across vendor variations.
 */
const PARENT_PATH_RULES = [
  // child endpoint regex                    →   parent endpoint regex
  { child: /\/bookings(\b|\?|\/|$)/i,             parent: /\/offers(\b|\?|\/|$)/i },
  { child: /\/refund-offers(\b|\?|\/|$)/i,        parent: /\/bookings(\/|$)/i },
  { child: /\/refunds(\b|\?|\/|$)/i,              parent: /\/refund-offers(\b|\?|\/|$)/i },
  { child: /\/exchange-offers(\b|\?|\/|$)/i,      parent: /\/bookings(\/|$)/i },
  { child: /\/exchanges(\b|\?|\/|$)/i,            parent: /\/exchange-offers(\b|\?|\/|$)/i },
  { child: /\/fulfillments(\b|\?|\/|$)/i,         parent: /\/bookings(\/|$)/i },
];

const PARENT_WINDOW = 30;

// The requests of a scenario stored so far, oldest first: { id, url }.
// A scenario without a name (undefined) is kept under null, as the old query's
// `scenario_name IS ?` with null did.
function storedOf(plan, scenarioName = null) {
  if (!plan.stored.has(scenarioName)) plan.stored.set(scenarioName, []);
  return plan.stored.get(scenarioName);
}

function inferParentRequestId(plan, url, scenarioName) {
  if (!url) return null;
  const rule = PARENT_PATH_RULES.find(({ child }) => child.test(url));
  if (!rule) return null;   // not a recognized child endpoint
  // The most recent matching parent among the last requests of the scenario.
  const stored = storedOf(plan, scenarioName);
  for (let i = stored.length - 1; i >= Math.max(0, stored.length - PARENT_WINDOW); i--) {
    if (rule.parent.test(stored[i].url)) return stored[i].id;
  }
  return null;   // child pattern matched but no parent yet — chain root
}

// Auth/token URL patterns to skip (same as diff.js)
const AUTH_URL_RE = /\/(token|login|auth|logon|oauth)/i;
const AUTH_NAME_RE = /access.?token/i;

// #488/#489 field review (Farruggia + Heuguet, OTST, 2026-07/08 + 2026-09):
// the SAME optional, read-only GET requests that osdmCompliance.js's
// classifySystemInfoStatus (Bruno_Collection/library-bruno/) now treats as
// "not implemented" on a bare 403/404/405/500 — no confirming OSDM
// Problem body required, since field testing against SBB showed providers
// routinely just answer with a bare status and nothing else. Mirrored here,
// by exact Bruno request name (entry.name / reqName), so this report-level
// Vendor Capability Matrix agrees with the per-run assertion it's
// summarizing instead of showing a stale "ERROR" for the same response the
// live run already accepted as a documented capability gap.
//
// Deliberately an EXACT-NAME allowlist, not a blanket status-code rule: a
// blind "403/404/405/500 anywhere = NOT_IMPLEMENTED" would also
// reclassify an unrelated NHF (negative-test) probe elsewhere in the
// collection that deliberately sends a bad request and asserts one of these
// same codes as its correct, passing outcome — that request DOES implement
// the endpoint; it correctly rejected bad input. Scoping to these exact
// names (kept in sync with every call site of classifySystemInfoStatus /
// handleSystemInfoStatus) makes that cross-contamination impossible.
//
// 406 is deliberately NOT in the accepted list (2026-09-03 standards review,
// osdm.io/spec/errors-problems + RFC 9110): it is not among OSDM's prescribed
// statuses, and per RFC 9110 it means content negotiation failed — in OSDM
// most plausibly an unsupported version/media type, a different problem the
// certifier should see, not a missing endpoint. 403/500 are likewise NOT
// "not implemented" per the standard (authorization refusal / generic server
// error) and are accepted purely on the SBB field evidence.
const CAPABILITY_PROBE_ENDPOINTS = new Set([
  '00. GET System Version Check',
  '01. GET Coach',
  '02. GET Coach By Id',
  '04. GET Passenger Categories',
  '05. GET Promotion Codes',
  '06. GET Reduction Cards',
  '07. GET Zones',
  '08. GET Products',
  '09. GET Product By ProductId',
  '10. GET Product Tags',
  '04. GET Passenger',
  '11. GET Refund Offer',
  '12. GET Exchange Offer',
  '06b. GET Fulfillment',
]);

/**
 * Classify a request's vendor capability status based on HTTP status and
 * assertion outcomes. This is deliberately independent of the PASS/FAIL
 * aggregate so certifiers can see "endpoint not implemented" at a glance
 * without decoding a sea of failed assertions.
 *
 *   NOT_IMPLEMENTED — 501, 404 on an endpoint defined in the OSDM spec, or a
 *                      bare 403/405/500 on one of the known optional
 *                      capability-probe endpoints (CAPABILITY_PROBE_ENDPOINTS)
 *   NOT_APPLICABLE  — attempted by the runner but inapplicable to this offer
 *                      (e.g. Add ancillary on an offer with no ancillaryOfferParts,
 *                       Place selection on a non-reservable leg). Emitted by
 *                       library-bruno as a synthetic request with httpStatus = 0.
 *   ERROR           — 5xx other than 501 (vendor side error, not a capability gap)
 *   IMPLEMENTED     — 2xx and every assertion passed
 *   PARTIAL         — 2xx but some assertions failed
 *   null            — no response captured / inconclusive
 */
function classifyVendorCapability(httpStatus, totalAssertions, failedAssertions, reqName) {
  const s = typeof httpStatus === 'number' ? httpStatus : Number.parseInt(httpStatus, 10);
  // library-bruno signals "attempted but inapplicable" by writing an entry
  // with httpStatus === 0 (no real network call, but a bookkeeping row so the
  // certifier sees the step was considered). Treat as a distinct class.
  if (s === 0) return 'NOT_APPLICABLE';
  if (!s || Number.isNaN(s)) return null;
  if (s === 501) return 'NOT_IMPLEMENTED';
  if (s === 404) return 'NOT_IMPLEMENTED';   // OSDM endpoints we're hitting are spec-defined
  if ([403, 405, 500].includes(s) && CAPABILITY_PROBE_ENDPOINTS.has(reqName)) return 'NOT_IMPLEMENTED';
  if (s >= 500) return 'ERROR';
  if (s >= 200 && s < 300) {
    if (totalAssertions === 0) return 'IMPLEMENTED';
    return failedAssertions === 0 ? 'IMPLEMENTED' : 'PARTIAL';
  }
  return null;
}

// ── Storing a run's results, in slices (#1214) ───────────────────────────────
// On the k3s test machine, storing one run's results held the server's one
// thread for 2.2 s at the 95th percentile, up to 3 s, in a single block: every
// page waited while a run ended (#1205's row OSCAR's thread). The requests are
// stored in slices of about SLICE_MS, each in its own transaction, and other
// requests are served between two slices. The work is the same; no block
// lasts much longer than a slice. A slice that fails removes what the run
// stored: the run's results stay all or nothing.
const SLICE_MS = 20;

// ── Reading a run's results, in parts (#221) ─────────────────────────────────
// The file's size is the provider's answers', up to the ceiling of a run's
// file. It was decrypted and parsed whole in one block: at that ceiling, about
// a second of the server's thread and several times the file in memory, for
// rows that keep 100 KB of each answer. It is now decrypted a part at a time,
// its entries are found by their bytes (resultsParts.js) and each is parsed
// alone, in slices like the storing. What stays in memory is the file once,
// and the entries kept parsed up to KEEP_BYTES of it: past that an entry is
// parsed again in the slice that stores it.
const KEEP_BYTES = 8 * 1024 * 1024;
// Finding the entries costs about 40 % of the read's time more (measured). A
// small file does not pay it: up to this size it is parsed whole, as before,
// and that one piece lasts about a slice.
const SMALL_FILE_BYTES = 1024 * 1024;
// How much of the file one step looks at before its entries are parsed.
const SCAN_BYTES = 256 * 1024;
// A file that is not laid out as a list of entries is parsed whole, as every
// file was: up to the size of what is parsed in one piece.
const WHOLE_FILE_BYTES = MAX_ENTRY_BYTES;
// The results files in memory at one time, all runs together: the runs that
// end past it wait their turn (utils/byteBudget.js).
const RESULTS_BYTES_AT_ONCE = 256 * 1024 * 1024;
const resultsRoom = byteBudget(RESULTS_BYTES_AT_ONCE);

const SUITE_SQL = `INSERT INTO run_suites (run_id, company_id, scenario_name, suite_name) VALUES (?, ?, ?, ?)`;
const REQUEST_SQL = `INSERT INTO run_requests
     (suite_id, run_id, company_id, request_name, http_method, http_url,
      http_status, duration_ms, context,
      request_body, request_headers, response_body, response_headers,
      parent_request_id, total, passed, failed, result, vendor_capability,
      problem_code, problem_text)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
const CHECK_SQL = `INSERT INTO run_assertions (request_id, suite_id, run_id, company_id,
      assertion_key, assertion_name, type, category, domain, offer_part, severity,
      passed, error_msg, expected_value, actual_value, parameterized)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
const SUITE_TOTALS_SQL = `UPDATE run_suites SET total=?, passed=?, failed=?, skipped=?, pass_rate=?, duration_ms=? WHERE id=?`;

function noResults() {
  return { suites: 0, requests: 0, assertions: 0 };
}

// Work done slice by slice: the first slice now, each next one in a
// setImmediate, so the requests waiting for the thread are served between two
// slices. Resolves when no slice is left; rejects with a slice's error, the
// next slices then never run.
function inSlices(timed, slice, more) {
  return new Promise((resolve, reject) => {
    const next = () => {
      try {
        timed(slice);
      } catch (err) {
        reject(err);
        return;
      }
      if (more()) setImmediate(next);
      else resolve();
    };
    next();
  });
}

// Stores the plan's work slice by slice.
function storeInSlices(plan, sliceMs, timeSlice) {
  return inSlices(timeSlice, () => storeSlice(plan, sliceMs), () => plan.next < plan.work.length);
}

// Handle Bruno CLI output format variations (array wrapper, iterations, etc.)
function resultsOf(raw) {
  if (Array.isArray(raw) && raw.length > 0 && raw[0].results) return raw[0].results; // [{ iterationIndex, results: [...] }]
  if (Array.isArray(raw)) return raw;
  if (Array.isArray(raw.results)) return raw.results;
  if (Array.isArray(raw.testResults)) return raw.testResults;
  return [];
}

// ── Group results by (scenario, suite) ───────────────────────────────────
// OSDM Bruno collections are organised as:
//   <scenario>/<request-group>/<request>.bru
// e.g. OTST_SALE_PATCH_SRCH_CRIT_1ADT_1LEG/02-Common Requests/01. POST Get Offer.bru
// → scenario = grandparent folder, suite (request group) = parent folder.
// The place of one entry: its scenario, its suite and its request's name.
// Null for an entry that is not stored: a token request, a skipped one.
function placeOf(entry, runScenarioCode) {
  const pathStr = (entry.path || entry.test?.filename || '').replaceAll('\\', '/');
  const parts = pathStr.split('/').filter(Boolean);
  const suite    = parts.length >= 2 ? parts[parts.length - 2] : '(root)';
  // Prefer a real grandparent folder (rare for OSDM) but fall back to the
  // run's scenario_code so suites are always tagged with something useful.
  const scenario = (parts.length >= 3 ? parts[parts.length - 3] : null) || runScenarioCode;
  const reqName = (entry.name || '').trim() ||
    pathStr.replace(/\.yml$|\.bru$/i, '').split('/').pop() || '(unnamed)';

  // Skip auth/token requests
  const url = (entry.request?.url || '').toLowerCase();
  const nameLower = reqName.toLowerCase();
  if (AUTH_URL_RE.test(url) || AUTH_NAME_RE.test(nameLower)) return null;
  if (entry.skipped || entry.status === 'skipped') return null;
  return { scenario, suite, reqName };
}

// The groups, filled one entry at a time. An entry is kept as `kept` says:
// { entry }, parsed, or { span }, its place in the file (#221).
function groupsMaker(runScenarioCode) {
  const suiteMap = new Map(); // "<scenario>||<suite>" → { scenario, suite, entries: [] }
  return {
    add(entry, kept) {
      const place = placeOf(entry, runScenarioCode);
      if (!place) return;
      const { scenario, suite, reqName } = place;
      const key = `${scenario || ''}||${suite}`;
      if (!suiteMap.has(key)) suiteMap.set(key, { scenario, suite, entries: [] });
      suiteMap.get(key).entries.push({ suite, reqName, ...kept });
    },
    groups: () => [...suiteMap.values()],
  };
}

// One item a request, in the order they are stored; a suite's row is made with
// its first request and its totals written with its last.
function workOf(groups) {
  const work = [];
  for (const group of groups) {
    group.entries.forEach((item, i) => {
      work.push({ group, item, first: i === 0, last: i === group.entries.length - 1 });
    });
  }
  return work;
}

// One entry of the file, from its place in it.
function parsedAt(plain, [start, end]) {
  return JSON.parse(plain.toString('utf8', start, end));
}

// An entry of the plan: kept parsed, or parsed again from its place (#221).
function entryOf(plan, item) {
  return item.entry ?? parsedAt(plan.plain, item.span);
}

// One slice of the reading: a part of the file is looked at and the entries
// that ended in it are placed, until `sliceMs` is spent (at least one part).
function readSlice(reading, sliceMs) {
  const until = performance.now() + sliceMs;
  do {
    for (const span of reading.reader.read(SCAN_BYTES)) {
      const entry = parsedAt(reading.plain, span);
      reading.kept += span[1] - span[0];
      reading.maker.add(entry, reading.kept <= reading.keepBytes ? { entry } : { span });
    }
  } while (!reading.reader.done && performance.now() < until);
}

// The groups of the file's entries. A small file is parsed whole. A larger
// one laid out as a list of entries is read in slices; any other is parsed
// whole too, up to the size of what is parsed in one piece.
async function groupsOf(plain, runScenarioCode, { timeRead, sliceMs, keepBytes, smallBytes }) {
  const maker = groupsMaker(runScenarioCode);
  const layout = plain.length > smallBytes ? timeRead(() => layoutOf(plain)) : null;
  if (layout) {
    const reading = { plain, maker, keepBytes, kept: 0, reader: spanReader(plain, layout.at) };
    await inSlices(timeRead, () => readSlice(reading, sliceMs), () => !reading.reader.done);
  } else if (plain.length > WHOLE_FILE_BYTES) {
    throw new ResultsFileError(`The results file is not laid out as a list of requests: a file of that kind is read up to ${WHOLE_FILE_BYTES / 1048576} MB.`);
  } else {
    timeRead(() => {
      for (const entry of resultsOf(JSON.parse(plain.toString('utf8')))) maker.add(entry, { entry });
    });
  }
  return maker.groups();
}

// Everything a run's results need before the first slice of the storing.
// Null when the file holds no request to store.
async function planOf(runId, companyId, plain, reading) {
  // Bruno collections in OSDM are usually flat — entry.test.filename looks like
  // "01-System Infos Requests/00. GET System Version Check.yml" (only 2 levels).
  // The scenario name lives on the run row (runs.scenario_code), set by the
  // worker before launching Bruno. Use it as the canonical scenario_name.
  const runRow = reading.timeRead(() => get('SELECT scenario_code FROM runs WHERE id = ?', [runId]));
  const groups = await groupsOf(plain, runRow?.scenario_code || null, reading);
  return reading.timeRead(() => {
    const work = workOf(groups);
    if (work.length === 0) return null;
    const db = database;
    return {
      runId,
      companyId,
      work,
      // The file, for the entries that are parsed again when they are stored.
      plain,
      // NEW-03: the run's own secrets, resolved once, for value-based header
      // redaction below (catches a credential carried under a tenant-chosen
      // header name that the name list cannot know about).
      ...secretsOfRun(runId),
      // Prepared once for the whole run, not once a row.
      sql: {
        suite: db.prepare(SUITE_SQL),
        request: db.prepare(REQUEST_SQL),
        check: db.prepare(CHECK_SQL),
        suiteTotals: db.prepare(SUITE_TOTALS_SQL),
      },
      counts: noResults(),
      // The requests stored so far, by scenario, for their parents (#1239).
      stored: new Map(),
      // The request being stored (#1240): its row, then its checks one by one.
      next: 0,
    };
  });
}

// The checks of one request, test() results first, then declarative assertions.
function checksOf(entry) {
  const tests = [
    ...(entry.preRequestTestResults || []),
    ...(entry.testResults || []),
    ...(entry.postResponseTestResults || []),
  ].map((t) => {
    const name = (t.description || t.name || t.lhsExpr || '(unnamed)').trim();
    return {
      name,
      passed: t.status === 'pass' || t.passed === true,
      error: t.error || t.message || null,
      type: t.isScriptError ? 'script_error' : 'test',
      expected: extractExpected(name),
      actual: extractActual(name),
    };
  });
  const assertions = (entry.assertionResults || []).map((a) => {
    const name = (a.name || `${a.lhsExpr || ''} ${a.operator || ''} ${a.rhsExpr || ''}`.trim() || 'assertion');
    return {
      name,
      passed: a.status === 'pass' || a.passed === true,
      error: a.error || null,
      type: 'assertion',
      expected: a.rhsExpr || extractExpected(name),
      actual: a.lhsExpr || extractActual(name),
    };
  });
  return [...tests, ...assertions];
}

function storeCheck(plan, ids, item, check) {
  const { suite, reqName } = item;
  // #1467: a check's name and what it says are kept without the run's own
  // secrets. A name holds a value an answer gave (an id, a status); whatever
  // made a secret reach one, the check is kept with it masked.
  const clean = (value) => (typeof value === 'string' ? maskSecretsInValue(value, plan.runSecrets) : value);
  const name = clean(check.name);
  const category = classifyCategory(name);
  plan.sql.check.run(
    ids.requestId, ids.suiteId, plan.runId, plan.companyId,
    `${suite}|${reqName}|${name}`, name, check.type,
    category, classifyDomain(name, suite), classifyOfferPart(name),
    classifySeverity(name, category, check.passed),
    check.passed ? 1 : 0, clean(check.error), clean(check.expected), clean(check.actual),
    isParameterized(name) ? 1 : 0
  );
}

// What a request's row says of its checks: how many, how many passed and
// failed, its result, and what the answer says of the provider's support.
// Counted from the checks themselves, before any is stored (#1720).
function totalsOf(checks, httpStatus, reqName) {
  const total = checks.length;
  let passed = 0;
  for (const check of checks) if (check.passed) passed++;
  const failed = total - passed;
  let result = 'SKIP';
  if (failed > 0)     result = 'FAIL';
  else if (total > 0) result = 'PASS';
  return { total, passed, failed, result, capability: classifyVendorCapability(httpStatus, total, failed, reqName) };
}

// A request is stored in steps (#1240): its row (and its suite's, for the
// first request of a suite) in one, then one step a check; its suite's
// totals are written with the last check of its last request. A slice checks
// its time after each step, so a request with many checks no longer runs
// past the slice: 47 to 84 ms were seen on the test machine.
//
// The row is written once, with its totals (#1720): a row holds the bodies
// of its request and of its answer, and SQLite writes a whole row at each
// change of it. The checks are read from the entry before the row is
// written, so the totals are known then.
function startRequest(plan, work) {
  const { group, item, first } = work;
  if (first) {
    group.suiteId = plan.sql.suite.run(plan.runId, plan.companyId, group.scenario, group.suite).lastInsertRowid;
    group.totals = { total: 0, passed: 0, failed: 0, skipped: 0, duration: 0 };
    plan.counts.suites++;
  }
  const { reqName } = item;
  const entry = entryOf(plan, item);
  // Extract request-level data
  const method = entry.request?.method || null;
  const url = entry.request?.url || null;
  const status = entry.response ? (entry.response.status || entry.response.statusCode) : null;
  const httpStatus = typeof status === 'number' ? status : (Number.parseInt(status, 10) || null);
  // Bruno CLI writes runDuration in SECONDS (fractional), not ms.
  // E.g. a 2780ms request appears as runDuration: 2.78 — rounding the
  // raw value gives "3ms" in the UI which contradicts the log line.
  // Multiply to ms so the assertion header matches what the log shows.
  const duration = Math.round((entry.runDuration || 0) * 1000);

  // Extract per-endpoint context (refund overrule code, exchange mode,
  // offer flexibility filter, …) from the sent payload. Stored as JSON
  // so the Report Builder can render it as inline tags without needing
  // to know which extractor was used.
  const context = extractRequestContext(entry);

  // Capture full HTTP traffic (bounded by MAX_BODY_SIZE) so Report Builder
  // can show req/res content + headers and let users navigate the message
  // chain. Bodies are JSON-serialized; when already a string they pass
  // through unchanged. Headers are stored as JSON objects.
  //
  // Issue #17 — redact credentials BEFORE serialisation so they never
  // hit the DB. Headers: filter sensitive header values. Bodies: when
  // the URL is an auth endpoint, the body carries client_secret /
  // access_token — replace it entirely.
  const isAuth = isAuthRequestUrl(url);
  const reqBody = isAuth
    ? `${REDACTED_MARKER} (auth-endpoint request body — typically client_id / client_secret / grant_type)`
    : serializeBounded(getRequestBody(entry));
  const resBody = isAuth
    ? `${REDACTED_MARKER} (auth-endpoint response body — typically access_token / refresh_token)`
    : serializeBounded(getResponseBody(entry));
  const reqHeaders = serializeBounded(redactHeaders(getHeaders(entry.request), plan.runSecrets, plan.dedicatedNames));
  const resHeaders = serializeBounded(redactHeaders(getHeaders(entry.response), plan.runSecrets, plan.dedicatedNames));

  // Heuristic parent linkage: when this is a /bookings, /refund-offers,
  // /exchange-offers, or /fulfillments call, look up the most recent
  // /offers (or /refund-offers / /exchange-offers) request earlier in
  // the same scenario and link to it. Lets the UI render
  // "← view originating offer" arrows in the JSON viewer.
  let parentRequestId = null;
  try {
    parentRequestId = inferParentRequestId(plan, url, group.scenario);
  } catch (_e) { /* linkage is best-effort */ }

  // Insert request row. Phase 2 of issue #60: HTTP traffic columns
  // (request_body, request_headers, response_body, response_headers)
  // are encrypted at rest with the same enc:v1: prefix used elsewhere.
  // Structural columns (http_method, http_url, http_status, duration)
  // remain plaintext so the UI can sort/filter without decrypt cost.
  // The `context` column is JSON-extracted intent metadata (e.g.
  // refund mode, paxCount) — encrypted because it can carry custom
  // per-call values the vendor would prefer to keep private.
  const checks = checksOf(entry);
  const totals = totalsOf(checks, httpStatus, reqName);
  // What the answer says was wrong, kept beside the request (#1243): the
  // reports read it there, and it stays when the body goes. Read from the
  // text stored as the body, so both say the same.
  const problem = keptProblemOf(resBody);
  const requestId = plan.sql.request.run(
    group.suiteId, plan.runId, plan.companyId, reqName, method, url, httpStatus, duration,
    colEncrypt(context),
    colEncrypt(reqBody), colEncrypt(reqHeaders),
    colEncrypt(resBody), colEncrypt(resHeaders),
    parentRequestId,
    totals.total, totals.passed, totals.failed, totals.result, totals.capability,
    problem.code, colEncrypt(problem.text)
  ).lastInsertRowid;
  if (url) storedOf(plan, group.scenario).push({ id: requestId, url });
  plan.counts.requests++;
  group.totals.duration += duration;
  work.requestId = requestId;
  work.checks = checks;
  work.stored = 0;
}

function storeNextCheck(plan, work) {
  const { group, item } = work;
  const check = work.checks[work.stored];
  storeCheck(plan, { requestId: work.requestId, suiteId: group.suiteId }, item, check);
  work.stored++;
  plan.counts.assertions++;
  group.totals.total++;
  if (check.passed) group.totals.passed++;
  else group.totals.failed++;
}

// After a request's last check: its row already holds its totals, so only
// its suite's are left to write, after the suite's last request.
function finishRequest(plan, work) {
  const { group, item, last } = work;
  work.checks = null;   // stored: let them go,
  item.entry = null;    // and the entry with them
  if (last) {
    const t = group.totals;
    const suitePassRate = t.total > 0 ? Math.round(t.passed / t.total * 1000) / 10 : 0;
    plan.sql.suiteTotals.run(t.total, t.passed, t.failed, t.skipped, suitePassRate, t.duration, group.suiteId);
  }
}

// One step of the request at `plan.next`: its row, or its next check.
function storeStep(plan) {
  const work = plan.work[plan.next];
  if (work.requestId === undefined) startRequest(plan, work);
  else storeNextCheck(plan, work);
  if (work.stored === work.checks.length) {
    finishRequest(plan, work);
    plan.next++;
  }
}

// One slice: steps from where the last one stopped, in one transaction, until
// `sliceMs` is spent (at least one step).
function storeSlice(plan, sliceMs) {
  const until = performance.now() + sliceMs;
  transaction(() => {
    do {
      storeStep(plan);
    } while (plan.next < plan.work.length && performance.now() < until);
  });
}

// What the run stored before a slice failed. Its checks and requests go with
// its suites (ON DELETE CASCADE); they are named anyway.
function removeStored(runId) {
  try {
    transaction(() => {
      for (const table of ['run_assertions', 'run_requests', 'run_suites']) {
        dbRun(`DELETE FROM ${table} WHERE run_id = ?`, [runId]);
      }
    });
  } catch { /* the run itself may be gone */ }
}

/**
 * Extract structured results from a completed run, in slices (#1214).
 * @param {string} runId   - Run UUID
 * @param {string} companyId - Company UUID
 * @param {object} [options]
 * @param {(fn: Function) => any} [options.timeRead] runs each piece of the
 *   reading: a part decrypted, a slice of entries found and parsed (#1218, #221)
 * @param {(fn: Function) => any} [options.timeSlice] runs each slice of the
 *   storing; the runner times both as the run's work, apart
 * @param {(bytes: number) => void} [options.onFileRead] the file's size
 * @param {number} [options.sliceMs] a slice's time (tests: 0, one step each:
 *   a part of the file, a request's row, or one of its checks, #1240)
 * @param {number} [options.keepBytes] how much of the file is kept parsed
 *   (tests: 0, every entry is parsed again when it is stored)
 * @param {number} [options.smallBytes] up to which size a file is parsed
 *   whole (tests: 0, every file is read in parts)
 * @param {{ take: (bytes: number) => Promise<Function> }} [options.room] the
 *   budget of results files in memory (tests: one of their own)
 * @returns {Promise<{ suites: number, requests: number, assertions: number }>}
 */
async function extractStructuredResults(runId, companyId, {
  timeRead = (fn) => fn(), timeSlice = (fn) => fn(), onFileRead = () => {}, sliceMs = SLICE_MS,
  keepBytes = KEEP_BYTES, smallBytes = SMALL_FILE_BYTES, room = resultsRoom,
} = {}) {
  // Inline path-traversal guard (Sonar S6549). The same regex lives in
  // src/utils/paths.js for defence in depth, but Sonar's per-function
  // analyzer needs to see the validation here, in the same function as
  // the filesystem call, to flag the data flow as sanitised.
  if (typeof runId !== 'string' || !RUN_ID_RE.test(runId)) return noResults();
  const jsonPath = safeJoinUuid(ARTIFACTS_DIR, runId, '.bru_results.json');
  if (!jsonPath || !fs.existsSync(jsonPath)) return noResults();

  // The file stays in memory until its last request is stored: its room is
  // taken before it is read, and given back whatever happens (#221). The
  // room is for the results as they were, which is what stays in memory: a
  // file stored compressed (#1743) says that size in its first bytes, and
  // the read gives no more than it. Every form counts for the length of the
  // file stored as it is, as a file always did. The reader says that count
  // once it has the file's first bytes, and waits for the room before it
  // reads the rest: the file is opened once.
  let giveBack = () => {};
  const onCounted = async (size) => {
    giveBack = await room.take(size);
    onFileRead(size);
  };
  try {
    // v1.11.5 — artifact files are encrypted since v1.11.0. The reader takes
    // every form: compressed, encrypted as it is, and legacy plaintext. The
    // cipher's calls are timed; inflating is off this thread.
    const plain = await readReportFile(jsonPath, { maxBytes: MAX_RESULT_BYTES, timed: timeRead, onCounted });
    const plan = await planOf(runId, companyId, plain, { timeRead, sliceMs, keepBytes, smallBytes });
    if (!plan) return noResults();

    try {
      await storeInSlices(plan, sliceMs, timeSlice);
    } catch (err) {
      timeSlice(() => removeStored(runId));
      throw err;
    }
    return { ...plan.counts };
  } finally {
    giveBack();
  }
}

module.exports = {
  extractStructuredResults, classifyVendorCapability, serializeBounded, redactHeaders, runDedicatedHeaders, SLICE_MS,
  KEEP_BYTES, SMALL_FILE_BYTES, WHOLE_FILE_BYTES, RESULTS_BYTES_AT_ONCE,
  // #1642: what reports/redactResults.js masks a results file with.
  SENSITIVE_HEADER_NAMES, REDACTED_MARKER, maskCredentialValue, maskedAlready, secretsOfRun,
};
