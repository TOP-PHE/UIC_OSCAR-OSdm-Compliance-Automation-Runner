// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * runCalls.js — what a run asks of this server
 *
 * A run's processes call the server while they run: for the run's copy of
 * the data file (GET /data/:filename), for the data file's schema, for a
 * renewed access token and, when the run shares no folder with the server,
 * to send back its result files and its output and to ask what comes next
 * (kept run pods). Each of these calls carries the run's secret, or a kept
 * pod's; the schema alone is public.
 *
 * This file holds the handlers of those calls, what the run's copy of the
 * data file adds to the stored file, where a run's secret is accepted from,
 * and the internal port (internalApp), which serves these calls and nothing
 * else. server.js registers the three calls of the public port at the place
 * they had among its routes, and listens on both ports.
 *
 * It was part of server.js until #1728 and moved as it was. It stays beside
 * server.js: the code names folders and modules from where it is.
 */

const express = require('express');
const path = require('node:path');
const crypto = require('node:crypto');
const log = require('./utils/logger');
const { get: dbGet, all: dbAll, colDecrypt } = require('./db/db');
const metrics = require('./utils/metrics');
const runDatafile = require('./utils/runDatafile');
const { noteExport } = require('./api/helpers/exports');

// The same lines as in server.js, which keeps them for what it does not
// redirect to HTTPS: a call that comes straight from the runner's container.
const { isRunAgentPeer, watchRunAgentPeer } = require('./utils/runAgentPeer');
function fromRunAgentContainer(req) {
  if (req.get('X-Forwarded-For') || req.get('Forwarded') || req.get('X-Real-IP')) return false;
  return isRunAgentPeer(req.socket?.remoteAddress);
}

// ── Serve data files (Bruno fetches these during runs) ────────────────────────
// Route: GET /data/:filename  →  data/datafiles/:filename
//
// SECURITY (issue #60, v1.10.0; tracker S8-loopback, v1.11.210): previously
// served via express.static with no auth at all. Now requires EITHER:
//   (a) the per-run secret the runner issued for a live run, bound to that
//       run's company (the Bruno subprocess fetching this run's own file), OR
//   (b) an authenticated Test Manager session whose company owns the slug,
//       or is the distributor of the provider that owns it (#540).
// Until v1.11.210 (b)'s alternative was "any request from 127.0.0.1 with no
// X-Forwarded-For", which trusted the source address; that is gone.
const DATAFILES_DIR = path.resolve(__dirname, '../data/datafiles');

// Filename sanitiser: only allow `{slug}-datafile.json`-style names.
// Rejects anything containing path separators, parent traversal, or hidden
// dotfiles. The slug itself is taken from the filename and looked up in DB
// to confirm a company exists with that slug (defence in depth — even if
// the regex slips, the DB lookup catches forged inputs).
const SAFE_DATAFILE_RE = /^([a-z0-9][a-z0-9-]*)-datafile\.json$/;

// ── Per-run loopback auth (tracker S8-loopback) ──────────────────────────────
// Bruno carries a per-run secret issued by the runner (utils/runSecrets) and
// sends it on the two loopback calls below. This replaced the old gate, which
// trusted any request that arrived from 127.0.0.1 with no X-Forwarded-For —
// a single condition any co-located process, or any L4 proxy that does not
// inject X-Forwarded-For, could satisfy to read every tenant's datafile and a
// live vendor token. Trust is now the secret, not the source address, so
// nothing here reads req.ip.
const runSecrets = require('./utils/runSecrets');
// #1312: the moment of a run's first call, and of its result files, for the
// run's time step by step. Noted only once the run's secret is verified.
const runTimeline = require('./worker/runTimeline');

// The authenticated fallback on GET /data: a signed-in Test Manager of the
// company that owns the slug. Returns null when allowed, else the HTTP status
// to answer with. Kept out of the handler so the handler stays simple.
const DENIAL_TEXT = { 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not found' };
// Who is signed in, for a route outside the routers (no req.user there); null for nobody.
function signedInUser(req) {
  try {
    return require('./api/middleware/auth').userFromRequest(req);
  } catch {
    return null;
  }
}

function datafileSessionDenial(req, company) {
  let user;
  try {
    const cookieAuth = require('./api/middleware/auth');
    user = cookieAuth.userFromRequest(req);     // parsed JWT or null
  } catch { user = null; }                       // malformed token → treated as no session
  // Every refusal reads as an unknown slug: the answer never says whether a
  // company or a provider of that name exists (a provider's since #540, a
  // company's since 1.11.599).
  if (!user) return 404;
  if (user.role !== 'test_manager') return 404;            // testers read their filtered view from /v1/company/datafile
  // The owning company, or a provider of it (#540): the rule enforceTenant uses.
  const { canUseCompany } = require('./api/helpers/provider-access');
  if (!canUseCompany(user, company.id)) return 404;
  return null;
}

// ── Route: GET /json_validator/datafile.schema.json (#333, v1.11.112) ───────
// Serves the JSON schema of the data file that ships with the Bruno
// collection, so that the schema a run checks its data file against is the
// one of the collection it runs. No address of another system is involved.
//
// Public: no authentication. The file is one static read from a path the
// operator sets (COLLECTION_PATH); nothing of the request is part of that
// path. The answer may be kept five minutes by its reader (Cache-Control).
const COLLECTION_PATH_SAFE = path.resolve(process.env.COLLECTION_PATH || '/collection');
const SCHEMA_FILE_PATH     = path.join(COLLECTION_PATH_SAFE, 'json_validator', 'datafile.schema.json');
// The route is under the rate limit of the file downloads, the one of
// /data/:filename (CodeQL js/missing-rate-limiting: a route that reads a file
// is rate-limited, with or without authentication). 300 a minute is
// generous: a run fetches the schema once per scenario.
function sendDatafileSchema(req, res) {
  res.set('Cache-Control', 'public, max-age=300');
  res.type('application/json');
  res.sendFile(SCHEMA_FILE_PATH, err => {
    // CodeQL js/trivial-conditional — err is only present on failure;
    // check explicitly against null/undefined and inspect the structured
    // err code so the conditional has visible truthiness semantics.
    if (err != null) {
      log.warn({ errMsg: err.message, errCode: err.code, path: SCHEMA_FILE_PATH },
        '[schema-route] sendFile failed — collection bind-mount missing or schema file moved?');
      if (!res.headersSent) res.status(404).type('text/plain').send('schema file not found');
    }
  });
}

// ── Route: GET /data/:filename, and what a run's copy of the data file holds ─
// The rule of who may read it is above (Serve data files, Per-run loopback
// auth); here is what the copy served to a run adds to the stored file, then
// the route itself.

// #619: the run's own copy of the data file carries the Test Framework's
// warnings (__featureNotDeclaredWarnings), as GET /v1/company/datafile does,
// so that the golden rule's [WARNING] reaches the run log. Only for a run: a
// Test Manager's download stays the stored file (#549). Best effort: anything
// that goes wrong serves the file as it is.
function withFrameworkWarnings(plaintext, companyId) {
  try {
    const fwRow = dbGet('SELECT config FROM test_frameworks WHERE company_id = ?', [companyId]);
    if (!fwRow?.config) return plaintext;
    const { annotateDatafile } = require('./utils/frameworkGating');
    const { withFrameworkVersion } = require('./utils/osdmVersion');
    const datafile = JSON.parse(plaintext.toString('utf8'));
    const framework = JSON.parse(colDecrypt(fwRow.config));
    // #785: a scenario naming no OSDM version runs with the framework's.
    const versioned = withFrameworkVersion(datafile, framework.osdmVersion);
    // #793: and the framework's form for a mandatory reservation without a seat choice.
    const formed = require('./utils/mandatoryReservation').withMandatoryReservationForm(datafile, framework);
    const annotated = annotateDatafile(datafile, framework).annotatedCount;
    // #809: and no passenger update where the framework says there is none
    // (after the annotation, which warns about it).
    const skipped = require('./utils/undeclaredSteps').withoutUndeclaredPassengerUpdate(datafile, framework);
    // #899: and the invalid purchaser probe in the booking where the purchaser goes only there.
    const probed = require('./utils/undeclaredSteps').withPurchaserProbeAtBooking(datafile, framework);
    // #1117: and no coach layout read where the framework declares no seat map.
    const unmapped = require('./utils/undeclaredSteps').withoutUndeclaredCoachLayouts(datafile, framework);
    // #889: and each declared card's reduction rate on the passengers' cards.
    const rated = require('./utils/reductionCards').withCardRates(datafile, framework);
    // #227: and what the framework declares to the offer request options scenarios.
    const discovering = require('./utils/offerOptionDiscovery').withOfferOptionDeclarations(datafile, framework);
    // #1643: and the through-ticket tags sent back at booking, where the framework says the provider wants them.
    const tagged = require('./utils/throughTickets').withThroughTicketTags(datafile, framework);
    if (annotated + versioned + formed + skipped + probed + unmapped + rated + discovering + tagged === 0) return plaintext;
    return Buffer.from(JSON.stringify(datafile), 'utf8');
  } catch (err) {
    log.warn({ errMsg: err.message, companyId }, 'run datafile: framework warnings not added');
    return plaintext;
  }
}

// The run's copy carries the listed systemInfoParameters only: each key
// becomes a variable of the run, and no other name may replace one of the
// run's own. The stored file is not changed. A file that cannot be read as
// JSON is served as it is: Bruno's own read reports it.
function withListedSystemInfo(plaintext, companyId) {
  let datafile;
  try { datafile = JSON.parse(plaintext.toString('utf8')); } catch { return plaintext; }
  const removed = require('./utils/systemInfoParameters').withAllowedSystemInfo(datafile);
  if (removed === 0) return plaintext;
  log.warn({ companyId, removed }, 'run datafile: systemInfoParameters keys outside the list left out of the run copy');
  return Buffer.from(JSON.stringify(datafile), 'utf8');
}

// #1717: knownDeviations is the one part of the data file the "{{" rule does
// not read: the server writes it from the findings, and an upload is stored as
// it is. A run reads the whole file as a template, so its copy carries that
// part with "{{" broken up, whatever the stored file holds. The stored file is
// not changed. A file with no "{{" at all, the usual case, is not parsed here.
function withPlainKnownDeviations(plaintext) {
  if (!plaintext.includes('{'.repeat(2))) return plaintext;
  let datafile;
  try { datafile = JSON.parse(plaintext.toString('utf8')); } catch { return plaintext; }
  if (!datafile || typeof datafile !== 'object' || Array.isArray(datafile) || !Object.hasOwn(datafile, 'knownDeviations')) return plaintext;
  const plain = require('./utils/knownDeviationProjection').plainDeviations(datafile.knownDeviations);
  if (plain === datafile.knownDeviations) return plaintext;
  datafile.knownDeviations = plain;
  return Buffer.from(JSON.stringify(datafile), 'utf8');
}

// #717: each trip requirement learns the days its Test Data trains run, so
// the run can choose a date they all run on, and the notes it should log.
// Like the framework warnings, the run's copy only; never the stored file.
function withTripCalendars(plaintext, companyId) {
  try {
    const rows = dbAll(`SELECT id, label, data FROM test_resources WHERE company_id = ? AND resource_type = 'TRAIN'`, [companyId]);
    if (rows.length === 0) return plaintext;
    const trains = rows.map((r) => {
      let data = {};
      try { data = JSON.parse(colDecrypt(r.data)); } catch { /* a train that will not decrypt is left out */ }
      return { id: r.id, label: r.label, data };
    });
    const { annotateTripCalendars } = require('./utils/tripCalendar');
    const datafile = JSON.parse(plaintext.toString('utf8'));
    if (annotateTripCalendars(datafile, trains) === 0) return plaintext;
    return Buffer.from(JSON.stringify(datafile), 'utf8');
  } catch (err) {
    log.warn({ errMsg: err.message, companyId }, 'run datafile: trip calendars not added');
    return plaintext;
  }
}

// What a run's copy is made of (#1235): the data file's version on disk, the
// Test Framework as stored and the Test Data trains withTripCalendars() reads.
// Stored values are encrypted with a new nonce at each save, so any save of
// either makes a new copy.
function runCopyVersion(companyId, filePath) {
  const hash = crypto.createHash('sha256')
    .update(runDatafile.fileVersion(require('node:fs').statSync(filePath, { bigint: true })));
  hash.update('\0').update(dbGet('SELECT config FROM test_frameworks WHERE company_id = ?', [companyId])?.config ?? '');
  for (const r of dbAll(`SELECT id, label, data FROM test_resources WHERE company_id = ? AND resource_type = 'TRAIN' ORDER BY id`, [companyId])) {
    hash.update('\0').update(String(r.id)).update('\0').update(String(r.label ?? '')).update('\0').update(String(r.data ?? ''));
  }
  return hash.digest('hex');
}

function runCopyHoldsTemplates(plaintext) {
  try {
    const { templatesInDatafile } = require('./utils/datafileTemplates');
    return templatesInDatafile(JSON.parse(plaintext.toString('utf8'))).length > 0;
  } catch {
    return false; // not JSON: Bruno's own read reports it
  }
}

// A run's secret is accepted only from the run itself: Bruno calls the server
// on its own machine (127.0.0.1), directly, never through the reverse proxy,
// which adds a forwarding header. Anything else is treated as no secret.
// With RUN_ISOLATION=isolated and the runner agent in a container of its own,
// Bruno calls from that container: its address counts too (utils/runAgentPeer).
const LOOPBACK_ADDRESSES = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
watchRunAgentPeer();
function fromThisMachine(req) {
  if (req.get('X-Forwarded-For') || req.get('Forwarded') || req.get('X-Real-IP')) return false;
  return LOOPBACK_ADDRESSES.has(req.socket?.remoteAddress) || fromRunAgentContainer(req);
}

// The run's company when the request carries the run's own secret and
// `runCaller(req, runId)` takes it from where the request comes from; else
// null. The secret is checked first: a caller without it never binds a run
// pod's address (utils/runSecrets.js).
function verifiedRunCompany(req, runId, runCaller) {
  const companyId = runSecrets.verify(runId, req.get('X-OSCAR-Run-Secret'));
  return companyId !== null && runCaller(req, runId) ? companyId : null;
}

// Who may read a company's data file at GET /data: the status that refuses
// (a key of DENIAL_TEXT), or null.
// (a) The Bruno subprocess of a live run: a per-run secret the runner issued,
//     bound to that run's company (tracker S8-loopback). A run may only read
//     its own company's file — a secret for company A asking for company B's
//     slug gets 404 (no disclosure).
// (b) No run secret: a signed-in Test Manager of the owning company
//     (datafileSessionDenial), where `allowSession` (the public port only).
//     No page calls this path; it is only reached directly, and no certifier /
//     admin path exists — they consume reports through /v1/runs with the
//     per-run share gate.
function runDatafileDenial(req, company, runCompanyId, allowSession) {
  if (runCompanyId !== null) return runCompanyId === company.id ? null : 404;
  if (!allowSession) return 404;
  return datafileSessionDenial(req, company);
}

// The run's copy of the data file, timed as the run's work on the server's
// thread (#1205): made once per version of the data file, the Test Framework
// and the Test Data, then served from memory to the runs after it (#1235).
// { body } to serve, else { status, text } to answer.
function runCopyAnswer(company, filePath, decryptFromFile) {
  let kept;
  try {
    kept = metrics.timeRunWork('datafile_copy', () => runDatafile.runCopy(company.id, runCopyVersion(company.id, filePath), () => {
      const body = withTripCalendars(withFrameworkWarnings(withPlainKnownDeviations(withListedSystemInfo(decryptFromFile(filePath), company.id)), company.id), company.id);
      return { body, holdsTemplates: runCopyHoldsTemplates(body) };
    }, (copy) => copy.body.length));
  } catch (err) {
    return { status: 500, text: 'Decryption failed: ' + err.message };
  }
  try { metrics.runDatafileReads.inc({ use: 'copy', from: kept.from }); } catch { /* a metric never stops a run */ }
  // The copy adds values of the Test Framework and the Test Data: like the
  // stored file (checked before the run started), it must hold no "{{".
  if (kept.copy.holdsTemplates) {
    log.warn({ companyId: company.id }, 'run datafile: the run copy holds a template, not served');
    return { status: 409, text: 'The data file of this run holds "{{" and is not served.' };
  }
  return { body: kept.copy.body };
}

// GET /data/:filename, on the public port and on the internal one (#1130).
// `runCaller(req, runId)` says whether a run's secret is taken from where the
// request comes from; `allowSession` whether a signed-in Test Manager may
// read it (the public port only).
const runDatafileHandler = ({ runCaller, allowSession }) => (req, res) => {
  const filename = String(req.params.filename || '');
  const m = SAFE_DATAFILE_RE.exec(filename);
  if (!m) return res.status(400).send('Bad request');

  const slug = m[1];
  const company = dbGet('SELECT id, slug, parent_id FROM companies WHERE slug = ?', [slug]);
  if (!company) return res.status(404).send('Not found');

  // The runId travels in a header because this route is keyed on the slug,
  // not the run.
  const runCompanyId = verifiedRunCompany(req, req.get('X-OSCAR-Run-Id'), runCaller);
  const denied = runDatafileDenial(req, company, runCompanyId, allowSession);
  if (denied) return res.status(denied).send(DENIAL_TEXT[denied]);
  if (runCompanyId !== null) runTimeline.mark(req.get('X-OSCAR-Run-Id'), 'call');

  // Resolve, traversal-guard, decrypt, send.
  // The datafile is encrypted at rest (Phase 2 of issue #60). Bruno on the
  // loopback path receives plaintext over the localhost connection — at the
  // application layer it is identical to legacy plaintext on disk; the
  // protection is against sysadmins reading the raw file.
  const filePath = path.resolve(DATAFILES_DIR, filename);
  if (!filePath.startsWith(DATAFILES_DIR + path.sep)) {
    return res.status(400).send('Bad request');
  }
  const fs = require('node:fs');
  if (!fs.existsSync(filePath)) return res.status(404).send('Not found');
  const { decryptFromFile } = require('./utils/at-rest');
  let plaintext;
  if (runCompanyId === null) {
    try {
      plaintext = decryptFromFile(filePath);
    } catch (err) {
      return res.status(500).send('Decryption failed: ' + err.message);
    }
    // A person's read of the stored file, not a run's: an export (#1682).
    noteExport(req, 'datafile', { by: signedInUser(req), companyId: company.id, what: 'stored_file_by_name' });
  } else {
    const answer = runCopyAnswer(company, filePath, decryptFromFile);
    if (answer.status) return res.status(answer.status).send(answer.text);
    plaintext = answer.body;
  }
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Content-Length', String(plaintext.length));
  return res.end(plaintext);
};

// ── Loopback refresh of an OAuth access token mid-run (issue #204) ───────────
// Long-running scenarios (e.g. expiredBookingTest's ~15 min wait on Paxone)
// can outlive the OAuth token issued at run start. The provider then returns
// 403 "not authenticated" on the next request, masking the booking-expiry
// semantics the test is trying to grade. Bruno calls this loopback endpoint
// AFTER the wait to obtain a fresh token; the provider then sees a valid
// token and the test can observe the actual expiry behaviour.
//
// SECURITY (tracker S8-loopback, v1.11.210): the caller MUST carry the run's
// own secret (utils/runSecrets), issued by the runner to the Bruno child and
// sent as the X-OSCAR-Run-Secret header. There is no session/Bearer auth
// (Bruno is a spawned child process). The secret is bound to the run's
// company, so it only refreshes the token of the run it was minted for; it
// never crosses run boundaries. Until v1.11.210 this was gated on the source
// address (127.0.0.1, no X-Forwarded-For) alone; since 1.11.458 it takes both:
// the secret, sent from this machine (fromThisMachine).
//
// The SAFE_RUNID_RE used below is defined further down for the
// /artifacts/:runId path — declared inline here so the order doesn't matter.
const SAFE_RUNID_RE_FOR_REFRESH = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Whole seconds from `now` (ms) to the ISO time `at`, never below 0; null without a time. */
function secondsLeft(at, now) {
  const t = at ? Date.parse(at) : Number.NaN;
  if (!Number.isFinite(t)) return null;
  return Math.max(0, Math.floor((t - now) / 1000));
}
const refreshAccessTokenHandler = ({ runCaller }) => async (req, res) => {
  const { runId } = req.params;
  if (!SAFE_RUNID_RE_FOR_REFRESH.test(runId || '')) {
    return res.status(400).json({ status: 400, title: 'Bad Request', detail: 'Invalid runId format.' });
  }
  // S8-loopback: the run's own secret, not the source address. A missing or
  // wrong secret is a 403 — the run is identified by the path and the secret
  // together, so this never hands a token to a guessed runId.
  const runCompanyId = verifiedRunCompany(req, runId, runCaller);
  if (runCompanyId === null) {
    return res.status(403).json({ status: 403, title: 'Forbidden', detail: 'This endpoint requires the run secret.' });
  }
  const runRow = dbGet('SELECT id, user_id, company_id FROM runs WHERE id = ?', [runId]);
  if (!runRow) {
    return res.status(404).json({ status: 404, title: 'Not Found', detail: 'Run not found.' });
  }
  // Defence in depth: the secret was issued for this run's company. A mismatch
  // cannot happen through the runner, so treat it as a forgery, not a 404.
  if (runRow.company_id !== runCompanyId) {
    return res.status(403).json({ status: 403, title: 'Forbidden', detail: 'Run secret does not match the run.' });
  }
  runTimeline.mark(runId, 'call');
  // #540: the user must still be allowed to use the run's company — access
  // withdrawn mid-run stops new tokens here, as it refuses a queued run.
  const runRowFull = dbGet('SELECT * FROM runs WHERE id = ?', [runId]);
  const scopeRefusal = require('./worker/runner').refusedRunScope(runRowFull, runCompanyId, runRow.user_id);
  if (scopeRefusal) {
    return res.status(403).json({ status: 403, title: 'Forbidden', detail: scopeRefusal });
  }
  // The credentials of the run's user for the run's company (#540).
  const { credentialsFor } = require('./utils/testerCredentials');
  const userRow = credentialsFor(runRow.user_id, runRow.company_id);
  if (!userRow) {
    return res.status(404).json({ status: 404, title: 'Not Found', detail: 'User for this run not found.' });
  }
  // Query: ?force=1 / ?force=true → force a fresh fetch (skip the server-side
  // cache). Default (no query) → respect the cache (returns the cached token
  // when valid). This lets Bruno call us at scenario start as a cheap
  // refresh-if-needed check (#204 token-watchdog), AND call us with force=1
  // after a known long wait (the expired-booking test) to guarantee a fresh
  // token regardless of what the cache thinks.
  const force = req.query.force === '1' || String(req.query.force).toLowerCase() === 'true';
  try {
    const { resolveAccessToken } = require('./worker/access-token');
    let expiresAt = null;
    const accessToken = await resolveAccessToken(
      userRow,
      { info: (m) => log.info({ runId }, m), error: (m) => log.error({ runId }, m) },
      { forceRefresh: force, onExpiry: (at) => { expiresAt = at; } }
    );
    res.setHeader('Cache-Control', 'no-store');
    // #1467: the renewed token is one more value masked in the lines kept of the run.
    require('./worker/runLineSecrets').holdRunSecrets(runId, [accessToken]);
    // #1327: the seconds the token has left, when known, so the run renews it
    // before it expires instead of at a few fixed steps only.
    const body = { access_token: accessToken, forced: force };
    // #1624: the subscription key mode has no token; the collection asks for
    // none (__authMode), and an older one is told so.
    if (userRow.auth_mode === 'subscription_key') body.no_token = true;
    const left = secondsLeft(expiresAt, Date.now());
    if (left !== null) body.expires_in = left;
    return res.json(body);
  } catch (err) {
    const detail = require('./utils/tokenErrors').tokenErrorText(err, userRow);
    log.error({ runId, err: detail }, '[refresh-access-token] resolveAccessToken failed');
    return res.status(502).json({ status: 502, title: 'Bad Gateway', detail: `Token refresh failed: ${detail}` });
  }
};

// ── The internal port: a run's calls only (run isolation, option 4, #1130) ───
// With INTERNAL_PORT set, a second listener serves what a run calls and
// nothing else: its data file, the schema, the token refresh and its result
// files. No session, no HTTPS redirect, no page, no other route; every call
// carries the run's secret (the schema is the collection's own file). It is
// meant for the cluster network only: never publish it outside.
// A run's results (its reports, Bruno's results) come back here when the run
// shares no folder with the server: kept in a folder the server owns
// (utils/runResults.js) until the runner links them.
const { storeRunResult, listRunResults, ResultRefusal, MAX_RESULT_BYTES } = require('./utils/runResults');
const runCallLimiter = require('express-rate-limit')({
  windowMs: 60 * 1000,
  max: 600,
  standardHeaders: true,
  legacyHeaders: false,
  message: { status: 429, title: 'Too Many Requests', detail: 'Too many run calls in a short window.' },
});
// A run's call that carries a body is checked before a byte of that body is
// read (#1462): the run's id, its secret and where the call comes from. The
// body parser comes after this in the route, so a caller without the secret
// never makes the server hold a body, a result file of 100 MB least of all.
// With `uploads`, at most MAX_UPLOADS_IN_FLIGHT bodies of one run are being
// received at a time: the run's own program sends its files one after the
// other (run-pod/runPod.js), each held in memory while it is read.
const MAX_UPLOADS_IN_FLIGHT = 2;
const uploadsInFlight = new Map();
const runSecretFirst = ({ runCaller, uploads = false }) => (req, res, next) => {
  const { runId } = req.params;
  if (!SAFE_RUNID_RE_FOR_REFRESH.test(runId || '')) {
    return res.status(400).json({ status: 400, title: 'Bad Request', detail: 'Invalid runId format.' });
  }
  if (verifiedRunCompany(req, runId, runCaller) === null) {
    return res.status(403).json({ status: 403, title: 'Forbidden', detail: 'This endpoint requires the run secret.' });
  }
  if (!uploads) return next();
  const inFlight = uploadsInFlight.get(runId) || 0;
  if (inFlight >= MAX_UPLOADS_IN_FLIGHT) {
    return res.status(429).json({ status: 429, title: 'Too Many Requests', detail: 'A run sends its result files one after the other.' });
  }
  uploadsInFlight.set(runId, inFlight + 1);
  res.once('close', () => {
    const left = (uploadsInFlight.get(runId) || 1) - 1;
    if (left > 0) uploadsInFlight.set(runId, left); else uploadsInFlight.delete(runId);
  });
  return next();
};
const storeRunResultHandler = ({ runCaller }) => async (req, res) => {
  const { runId, name } = req.params;
  if (!SAFE_RUNID_RE_FOR_REFRESH.test(runId || '')) {
    return res.status(400).json({ status: 400, title: 'Bad Request', detail: 'Invalid runId format.' });
  }
  const runCompanyId = verifiedRunCompany(req, runId, runCaller);
  const runRow = runCompanyId === null ? null : dbGet('SELECT company_id FROM runs WHERE id = ?', [runId]);
  if (!runRow || runRow.company_id !== runCompanyId) {
    return res.status(403).json({ status: 403, title: 'Forbidden', detail: 'This endpoint requires the run secret.' });
  }
  // #1312: the run's first result file arrives; the last one kept ends the sending.
  runTimeline.mark(runId, 'upload');
  try {
    // A body that is not bytes (no raw body came) is an empty one: refused as such.
    // The body itself, not a copy of it: a result file is as large as the run's answers (#221).
    const content = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    await storeRunResult(runId, String(name), content);
    runTimeline.markAgain(runId, 'uploaded');
    return res.status(201).json({ stored: name });
  } catch (err) {
    if (err instanceof ResultRefusal) return res.status(err.status).json({ status: err.status, title: 'Refused', detail: err.message });
    log.error({ runId, err: err.message }, '[run-results] a result file could not be kept');
    return res.status(500).json({ status: 500, title: 'Internal Server Error', detail: 'The result file could not be kept.' });
  }
};
// Where a run's secret is taken from on the internal port: as on the public
// one, the run's own machine or the runner container; in pod mode (#1130),
// the run's pod: the address the dispatcher reported, else the first one the
// secret came from, never through a proxy.
const { isolationMode } = require('./worker/launcher');
function internalRunCaller(req, runId) {
  if (fromThisMachine(req)) return true;
  if (isolationMode() !== 'pod' || req.get('X-Forwarded-For') || req.get('Forwarded') || req.get('X-Real-IP')) return false;
  return runSecrets.fromRunAddress(runId, req.socket?.remoteAddress);
}
// ── Kept run pods (#1309; part 1 = #1316) ───────────────────────────────────
// A pod kept for the runs of one batch asks here what comes next, with its own
// secret (never a run's). The answer is a run's inputs or "stop", held until a
// run is handed to it or its wait ends (worker/keptPods.js). Nothing makes
// such a pod before the dispatcher's part (#1309, part 3).
const keptPods = require('./worker/keptPods');
keptPods.configure({ hasResults: async (runId) => (await listRunResults(runId)).length > 0 });
keptPods.on('stop', ({ podId, companyId, batchId, reason, why }) => {
  const fields = { podId, companyId, batchId, reason, ...(why ? { why } : {}) };
  if (reason === keptPods.STOP.PROTOCOL) {
    log.error(fields, '[run-pods] a kept pod made a call its program never makes: it and every pod of its company are stopped');
  } else {
    log.info(fields, '[run-pods] a kept pod is stopped');
  }
});
// The body of a pod's call: nothing on its first call, else the end of the
// run it was given, whether the pod is still clean after it (#1318), and the
// value that was given with that run (#1476: `nonce`; an end without it is
// read, and refused by worker/keptPods.js as a call its program never makes).
// { ended } (null on a first call), or null when it is anything else.
const ENDED_KEYS = new Set(['runId', 'code', 'clean', 'nonce']);
const MAX_END_NONCE_LENGTH = 100;
// The end of a run as a pod reports it, or null when it is not one.
function endedOf(e) {
  if (!e || typeof e !== 'object' || Array.isArray(e)) return null;
  if (!Object.keys(e).every((k) => ENDED_KEYS.has(k)) || !Object.hasOwn(e, 'runId') || !Object.hasOwn(e, 'code')) return null;
  if (typeof e.runId !== 'string' || !SAFE_RUNID_RE_FOR_REFRESH.test(e.runId)) return null;
  if (!Number.isInteger(e.code) || e.code < 0 || e.code > 255) return null;
  if (Object.hasOwn(e, 'clean') && typeof e.clean !== 'boolean') return null;
  const ended = { runId: e.runId, code: e.code, clean: e.clean !== false };
  if (!Object.hasOwn(e, 'nonce')) return ended;
  if (typeof e.nonce !== 'string' || e.nonce.length > MAX_END_NONCE_LENGTH) return null;
  return { ...ended, nonce: e.nonce };
}
function podCallOf(body) {
  if (body === undefined || body === null) return { ended: null };
  if (typeof body !== 'object' || Array.isArray(body)) return null;
  const keys = Object.keys(body);
  if (keys.length === 0) return { ended: null };
  if (keys.length !== 1 || keys[0] !== 'ended') return null;
  const ended = endedOf(body.ended);
  return ended ? { ended } : null;
}
// A run's output, sent by the kept pod that runs it (#1318), with the run's
// own secret. Used in order, once each batch (worker/runOutput.js).
const runOutput = require('./worker/runOutput');
const runOutputHandler = ({ runCaller }) => (req, res) => {
  const { runId } = req.params;
  if (!SAFE_RUNID_RE_FOR_REFRESH.test(runId || '')) {
    return res.status(400).json({ status: 400, title: 'Bad Request', detail: 'Invalid runId format.' });
  }
  if (verifiedRunCompany(req, runId, runCaller) === null) {
    return res.status(403).json({ status: 403, title: 'Forbidden', detail: 'This endpoint requires the run secret.' });
  }
  const batch = runOutput.batchOf(req.body);
  if (!batch) {
    return res.status(400).json({ status: 400, title: 'Bad Request', detail: 'The body is { "seq", "parts": [["out" | "err", text], …] }.' });
  }
  const out = runOutput.deliver(runId, batch);
  if (out.status === 200) return res.json({ seq: batch.seq, used: out.used });
  return res.status(out.status).json({ status: out.status, title: 'Refused', detail: out.detail });
};
async function keptPodNextHandler(req, res) {
  const refuse = () => res.status(403).json({ status: 403, title: 'Forbidden', detail: "This endpoint requires a run pod's secret." });
  if (req.get('X-Forwarded-For') || req.get('Forwarded') || req.get('X-Real-IP')) return refuse();
  const call = podCallOf(req.body);
  if (!call) {
    return res.status(400).json({ status: 400, title: 'Bad Request', detail: 'The body is empty, or { "ended": { "runId", "code", "nonce" } }.' });
  }
  const closed = new AbortController();
  res.on('close', () => { if (!res.writableFinished) closed.abort(); });
  const answer = await keptPods.ask(req.get('X-OSCAR-Pod-Secret'), req.socket?.remoteAddress, call.ended, { signal: closed.signal });
  if (closed.signal.aborted) return undefined;
  if (!answer) return refuse();
  return res.json(answer);
}
const internalApp = express();
internalApp.disable('x-powered-by');
internalApp.set('trust proxy', false);
// The run pods' calls in the request metric, listener "internal" (#1205):
// before, nothing measured them.
internalApp.use(metrics.httpDurationMiddlewareFor('internal'));
internalApp.get('/data/:filename', runCallLimiter, runDatafileHandler({ runCaller: internalRunCaller, allowSession: false }));
internalApp.get('/json_validator/datafile.schema.json', runCallLimiter, sendDatafileSchema);
internalApp.post('/v1/runs/:runId/refresh-access-token', runCallLimiter, refreshAccessTokenHandler({ runCaller: internalRunCaller }));
internalApp.put('/v1/runs/:runId/results/:name', runCallLimiter, runSecretFirst({ runCaller: internalRunCaller, uploads: true }),
  express.raw({ type: () => true, limit: MAX_RESULT_BYTES }), storeRunResultHandler({ runCaller: internalRunCaller }));
internalApp.post('/v1/run-pods/next', runCallLimiter, express.json({ limit: '1kb' }), keptPodNextHandler);
// A batch is at most 64 KB of text; JSON may write a character as six.
internalApp.post('/v1/runs/:runId/output', runCallLimiter, runSecretFirst({ runCaller: internalRunCaller }), express.json({ limit: '512kb' }), runOutputHandler({ runCaller: internalRunCaller }));
internalApp.use((req, res) => res.status(404).json({ status: 404, title: 'Not Found', detail: 'Not a run call.' }));
// Express tells an error handler by its four parameters.
internalApp.use((err, req, res, _next) => {
  const status = err?.type === 'entity.too.large' ? 413 : 400;
  res.status(status).json({ status, title: status === 413 ? 'Payload Too Large' : 'Bad Request', detail: 'The request could not be read.' });
});

module.exports = {
  sendDatafileSchema, runDatafileHandler, refreshAccessTokenHandler, fromThisMachine,
  internalApp, verifiedRunCompany, internalRunCaller, podCallOf, DATAFILES_DIR,
};
