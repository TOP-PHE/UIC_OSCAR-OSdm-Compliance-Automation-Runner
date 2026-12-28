// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * server.js — OSCAR Express application entry point
 *
 * Starts the API server, mounts all routes, and serves:
 *  - Static UI files from /public
 *  - Company data files at /data/:slug-datafile.json  (fetched by Bruno during runs)
 */

const express = require('express');
const cors    = require('cors');
const helmet  = require('helmet');
const path    = require('node:path');
const fs      = require('node:fs');
const crypto  = require('node:crypto');
const dotenv  = require('dotenv');

const ENV_PRIMARY  = path.resolve(__dirname, '../oscar-server.env');
const ENV_FALLBACK = path.resolve(__dirname, '../.env');

const loaded = dotenv.config({ path: ENV_PRIMARY });
if (loaded.error && fs.existsSync(ENV_FALLBACK)) {
  dotenv.config({ path: ENV_FALLBACK });
}

// ── Secrets given as files (#1430) ─────────────────────────────────────────────
// NAME_FILE (a Docker or Kubernetes secret) becomes NAME here, before anything
// reads it: the value is then not in the container's environment.
try {
  const fromFiles = require('./utils/secretFiles').loadSecretFiles();
  if (fromFiles.length > 0) console.log(`[server] read from files: ${fromFiles.join(', ')}`);
} catch (err) {
  console.error(`[server] FATAL: ${err.message}`);
  process.exit(1);
}

// ── Validate required env vars before anything else ───────────────────────────
const REQUIRED_ENV = ['ENCRYPTION_KEY', 'COLLECTION_PATH', 'BRU_CMD'];
const missing = REQUIRED_ENV.filter(k => !process.env[k]);
if (missing.length > 0) {
  console.error(`[server] FATAL: Missing required environment variables: ${missing.join(', ')}`);
  console.error(`[server] Copy .env.example to oscar-server.env and fill in the values.`);
  process.exit(1);
}

// #1059: the proxies in front of OSCAR, and the token /metrics may ask for.
// A wrong hop count stops the start, like a missing variable: guessing would
// either share one rate-limit bucket among all clients or let them pick theirs.
const { trustProxyHops, metricsAllowed } = require('./utils/clusterSettings');
let TRUST_PROXY_HOPS;
try {
  TRUST_PROXY_HOPS = trustProxyHops(process.env.TRUST_PROXY_HOPS);
} catch (e) {
  console.error(`[server] FATAL: ${e.message}`);
  process.exit(1);
}

// ── Initialise structured logger ─────────────────────────────────────────────
const log = require('./utils/logger');

// ── Version info + compatibility check (logs warning if combo not tested) ────
const { getVersionInfo } = require('./utils/versionInfo');

// ── Initialise DB (runs schema migration on startup) ──────────────────────────
require('./db/db');

// ── Persistent JWT secret — stored in DB so sessions survive restarts ─────────
// On first boot, generate a random secret and persist it. On subsequent boots,
// reuse the stored secret. Admins can rotate via POST /v1/admin/rotate-jwt-secret
// (which invalidates all current sessions intentionally).
// #1477: kept encrypted under ENCRYPTION_KEY (utils/sessionSecret.js).
const { get: dbGet, all: dbAll, colDecrypt, getConfig: dbGetConfig } = require('./db/db');
const SESSION_SECRET_LINES = {
  made: ['info', 'The session secret was made and stored, encrypted'],
  converted: ['info', 'The session secret was stored in clear by an earlier version: it is encrypted now, sessions go on'],
  replaced: ['warn', 'The stored session secret could not be read with this ENCRYPTION_KEY: a new one was made, every session ends'],
};
const sessionSecretLine = SESSION_SECRET_LINES[require('./utils/sessionSecret').load()];
if (sessionSecretLine) log[sessionSecretLine[0]](sessionSecretLine[1]);

// #1363: where the mail server's settings come from, said once at the start.
// A warning while they are still the ones saved from Server Config, or when
// the environment replaces saved ones with other values (an old .env).
const mailSettings = require('./utils/mailSettings');
const mailStored = Object.fromEntries(
  dbAll("SELECT key, value FROM server_config WHERE key LIKE 'SMTP!_%' ESCAPE '!'").map(r => [r.key, r.value]));
const mailStart = mailSettings.startLine(
  mailSettings.sourceOf(mailStored.SMTP_HOST), mailSettings.replacedByEnvironment(mailStored));
log[mailStart.level](mailStart.text);
// 1.11.689: a sender (SMTP_FROM) the mail library refuses stops every e-mail
// since nodemailer 11; said here too, the setting being the environment's.
const mailSender = require('./utils/mailSender');
const senderStart = mailSender.startLine(dbGetConfig('SMTP_FROM', ''));
if (senderStart) log[senderStart.level](senderStart.text);

// #1365: a bootstrap token left in the environment once an administrator
// exists creates no account any more; said at each start until it is removed.
const bootstrapToken = require('./utils/bootstrapToken');
const bootstrapStart = bootstrapToken.startLine(bootstrapToken.tokenSet(), bootstrapToken.administratorExists());
if (bootstrapStart) log[bootstrapStart.level](bootstrapStart.text);

// #1371: the setting that turns off the policy keeping OSCAR's outbound calls
// on public https addresses is said when it is on. It is meant for a
// development PC or providers on a private network.
const { generalJsonParser, tooLargeText } = require('./utils/bodyLimits');
const { allowPrivate: privateTargetsAllowed, PRIVATE_TARGETS_WARNING } = require('./utils/urlPolicy');
if (privateTargetsAllowed()) log.warn(PRIVATE_TARGETS_WARNING);
// A server whose NODE_ENV names neither production nor a developer's says so.
const modeNotice = require('./utils/serverMode').startNotice();
if (modeNotice) log.warn(modeNotice);

// ── Attach queue event listeners ──────────────────────────────────────────────
const queue = require('./worker/queue');
const metricsForQueue = require('./utils/metrics');
// Every statement of the database helpers timed from here on, the slow ones
// logged with their SQL and their place in the code (#1234).
require('./db/db').observeStatements({
  seconds: metricsForQueue.dbStatementSeconds,
  slow: metricsForQueue.dbSlowStatements,
  log,
});
const companyRunMetrics = require('./utils/companyRunMetrics');
const companyLabels = companyRunMetrics.labelCache((id) => dbGet(companyRunMetrics.COMPANY_ROW_SQL, [id]));
// #1017: a run that ended counts for its company, with the requests it stored.
function countFinishedRun(runId, companyId, status) {
  try {
    const labels = companyLabels(companyId);
    metricsForQueue.companyRunsFinished.inc({ ...labels, status });
    const stored = dbGet('SELECT COUNT(*) AS n FROM run_requests WHERE run_id = ?', [runId]);
    if (stored?.n > 0) metricsForQueue.companyRunRequests.inc(labels, stored.n);
  } catch (e) {
    log.warn({ runId, err: e.message }, 'Run metrics by company not counted');
  }
}
queue.on('started',   ({ runId }) => log.info({ runId }, 'Run started'));
queue.on('completed', ({ runId, companyId, exitCode }) => {
  log.info({ runId, exitCode }, 'Run completed');
  const status = exitCode === 0 ? 'COMPLETED' : 'FAILED';
  metricsForQueue.runsTotal.inc({ status });
  countFinishedRun(runId, companyId, status);
});
queue.on('failed', ({ runId, companyId, error }) => {
  log.error({ runId, error }, 'Run failed');
  metricsForQueue.runsTotal.inc({ status: 'FAILED' });
  countFinishedRun(runId, companyId, 'FAILED');
});

// ── Startup reconciliation — fail runs orphaned by the previous process exit ──
// The queue above is in-memory: on boot its pending list is empty, so any run
// still RUNNING/QUEUED in the DB was orphaned by the previous exit (deploy,
// crash, SIGTERM, docker restart) and would otherwise occupy company
// concurrency slots forever — wedging the queue (observed after a Watchtower
// deploy landed mid-batch: 4 orphaned RUNNING rows pinned all 4 slots, 2
// QUEUED could never start). Mark them FAILED so slots free and the dashboard
// reflects reality. Synchronous and safe here: DB migrations already ran
// (require('./db/db') above) and no job has been enqueued yet.
try {
  require('./worker/reconcile').reconcileOrphanedRuns();
} catch (e) {
  log.error({ err: e.message }, 'Startup run reconciliation threw (non-fatal)');
}

// Data files named after a slug changed before 1.11.471 take the current one.
try {
  require('./utils/datafileRename').alignDatafileNames();
} catch (e) {
  log.error({ err: e.message }, 'Startup data file renaming threw (non-fatal)');
}

// The database connection's synchronous mode (#1224): read once, it does not
// change while the server runs.
try {
  metricsForQueue.dbSynchronous.set(dbGet('PRAGMA synchronous').synchronous);
} catch (_e) { /* never let metric collection crash the server */ }

// SQLite's page cache, memory map and temporary storage (#1237), read from the
// connection: OSCAR_DB_CACHE_MB, OSCAR_DB_MMAP_MB, OSCAR_DB_TEMP_STORE.
try {
  const memory = require('./db/db').memorySettings();
  metricsForQueue.dbMemoryBytes.set({ use: 'cache' }, memory.cacheBytes);
  metricsForQueue.dbMemoryBytes.set({ use: 'mmap' }, memory.mmapBytes);
  metricsForQueue.dbTempStore.set(memory.tempStore);
} catch (_e) { /* never let metric collection crash the server */ }

// The database's checkpoints in a thread of their own (#1230): a COMMIT no
// longer copies the write-ahead log into the database file on this thread.
// OSCAR_DB_CHECKPOINTS=inline keeps them in the COMMITs; if the thread cannot
// start, they stay there.
try {
  require('./db/db').startCheckpointThread();
} catch (e) {
  log.error({ err: e.message }, 'The checkpoint thread did not start: the COMMITs checkpoint, as before');
}

// The audit trail (#1669): found, or started, before the server answers
// anything; its lines are then read and checked now, and once a day.
const auditTrail = require('./utils/auditTrail');
auditTrail.begin();
auditTrail.schedule();

// #1685: on a Docker host whose runs have a container of their own, the host
// names and ports a run may be expected to reach are written for the host's
// script (data/run-destinations.txt), a moment after the start and every five
// minutes. Nowhere else is anything written.
require('./utils/runDestinations').schedule({ all: dbAll, get: dbGet, log });

// Periodically refresh queue depth + active-runs gauges from the queue's
// own state. Every 5s — well below Prometheus's typical 15s scrape interval,
// so a scrape never sees a totally stale value.
setInterval(() => {
  try {
    if (typeof queue.depth === 'number')   metricsForQueue.queueDepth.set(queue.depth);
    if (typeof queue.running === 'number') metricsForQueue.activeRuns.set(queue.running);
    // #1017: by company or provider; a company with nothing left has no series.
    const samples = companyRunMetrics.gaugeSamples(queue.companyCounts(), companyLabels);
    metricsForQueue.companyRunsRunning.reset();
    metricsForQueue.companyRunsQueued.reset();
    for (const { labels, running, queued } of samples) {
      metricsForQueue.companyRunsRunning.set(labels, running);
      metricsForQueue.companyRunsQueued.set(labels, queued);
    }
  } catch (_e) { /* never let metric collection crash the server */ }
}, 5000).unref();   // .unref() so the interval doesn't keep Node alive on shutdown

// ── Prometheus metrics ────────────────────────────────────────────────────────
// Registry + custom counters/gauges/histograms used by the rest of the codebase.
// Endpoint is exposed below; nginx blocks /metrics externally so only the
// Prometheus container in the same Docker network can scrape it. On a cluster
// (no nginx), METRICS_TOKEN makes the endpoint ask for a bearer token (#1059).
const metrics = require('./utils/metrics');
const runDatafile = require('./utils/runDatafile');
const hostMetrics = require('./utils/hostMetrics');
const runnerMetrics = require('./utils/runnerMetrics');
const simulatorMetrics = require('./services/simulatorMetrics');

// ── Express app ───────────────────────────────────────────────────────────────
const app = express();

// Trust the first proxy (nginx/Apache on VPS) so express-rate-limit reads
// the real client IP from X-Forwarded-For instead of always seeing 127.0.0.1.
// TRUST_PROXY_HOPS changes the count (#1059): a load balancer that adds its
// own entry in front of a cluster's router makes two.
app.set('trust proxy', TRUST_PROXY_HOPS);

// Record HTTP request duration on every response (Histogram). Mounted as
// early as possible so the timing covers any subsequent middleware too.
app.use(metrics.httpDurationMiddleware);

// ── Security: HTTPS enforcement (production only) ────────────────────────────
// In production, redirect any HTTP request to HTTPS. This is belt-and-suspenders
// since nginx/Caddy in front normally handles TLS, but it protects against
// misconfiguration where the proxy forwards HTTP traffic to the app.
// Honors X-Forwarded-Proto (set by reverse proxies). Skipped in dev for local testing.
//
// IMPORTANT: skip the redirect for localhost/127.0.0.1 — internal services
// (the Bruno worker fetches each company's datafile from
// http://localhost:PORT/data/...) must use plain HTTP because the app server
// itself does not terminate TLS — that is nginx/Caddy's job. Redirecting
// loopback traffic to https://localhost would fail with EPROTO since nothing
// is listening for TLS on the app port.
// Allow-list of hostnames the HTTPS-redirect handler will trust as redirect
// targets. Defense-in-depth against an attacker forging the Host: header to
// pivot the redirect to evil.com (Sonar S5146 open-redirect). nginx already
// restricts Host upstream in production, but this gives the app server its
// own guard. Comma-separated, case-insensitive. If empty (default), the
// previous behavior is preserved for backwards-compat — set this in any
// production deployment.
const ALLOWED_REDIRECT_HOSTS = (process.env.ALLOWED_REDIRECT_HOSTS || '')
  .split(',').map(s => s.trim().toLowerCase()).filter(Boolean);

// The runner agent's container (RUN_ISOLATION=isolated on the VPS,
// utils/runAgentPeer.js) is where Bruno runs: it calls this server in plain
// HTTP on the Docker network, at RUN_SERVER_URL (http://oscar:3001), for the
// data file, the schema and the token refresh (#1127). Those calls are not
// redirected, as loopback calls are not. Only straight from that container,
// never through the proxy, which adds a forwarding header; the routes keep
// their own checks (the run's secret).
const { isRunAgentPeer, watchRunAgentPeer } = require('./utils/runAgentPeer');
function fromRunAgentContainer(req) {
  if (req.get('X-Forwarded-For') || req.get('Forwarded') || req.get('X-Real-IP')) return false;
  return isRunAgentPeer(req.socket?.remoteAddress);
}

// #1474: that container gets those three answers and no other. Before
// anything else looks at the request, and by the connection's address alone.
app.use(require('./api/middleware/runnerCalls').runnerCalls({ fromRunner: isRunAgentPeer, log }));

if (process.env.NODE_ENV === 'production') {
  app.use((req, res, next) => {
    // /metrics is scraped by Prometheus over plain HTTP from inside the
    // Docker network using the internal hostname (oscar:3001). It is never
    // reached from the public internet — nginx returns 404 for /metrics
    // externally. Forcing HTTPS on this path produced a 301 → https://oscar/metrics
    // redirect loop because Prometheus can't speak TLS to the app port.
    if (req.path === '/metrics') return next();
    const host = (req.headers.host || '').split(':')[0].toLowerCase();
    const isLocalhost = host === 'localhost' || host === '127.0.0.1' || host === '::1';
    if (isLocalhost) return next();   // never redirect loopback traffic
    if (fromRunAgentContainer(req)) return next();
    const proto = req.headers['x-forwarded-proto'] || (req.secure ? 'https' : 'http');
    if (proto !== 'https') {
      // Sonar S5146: validate Host: against the allow-list before redirecting.
      // If the operator did not configure an allow-list, fall back to the
      // historical behaviour (trust the Host header) so existing deployments
      // are not broken by the upgrade — but the warning is logged once.
      if (ALLOWED_REDIRECT_HOSTS.length > 0 && !ALLOWED_REDIRECT_HOSTS.includes(host)) {
        return res.status(400).set('Connection', 'close').send('Bad Request: invalid Host header');
      }
      // Sonar S5146 (second flow) — validate `req.url` too. With Host:
      // already allow-listed, the path component cannot pivot the redirect
      // to another origin in practice, but defense in depth: insist on a
      // safe local path (single leading "/", no protocol-relative "//evil",
      // no backslashes that can confuse downstream HTTP parsers / browsers).
      // Anything else falls back to "/".
      const safePath = (typeof req.url === 'string' && /^\/(?!\/)[^\\]*$/.test(req.url))
        ? req.url
        : '/';
      return res.redirect(301, `https://${host}${safePath}`);
    }
    next();
  });
}

// ── Security: HTTP headers (HSTS, X-Frame-Options, CSP, etc.) ────────────────
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc:    ["'self'"],
      // No inline script (#1423): every page's code is a file of public/js,
      // and page-scripts.test.js refuses an inline script, handler or
      // javascript: address in a page. helmet adds script-src-attr 'none'.
      scriptSrc:     ["'self'"],
      // Still 'unsafe-inline': the pages hold style attributes, and a style
      // runs no code.
      styleSrc:      ["'self'", "'unsafe-inline'"],
      imgSrc:        ["'self'", 'data:'],
      connectSrc:    ["'self'"],
      frameAncestors: ["'none'"]
    }
  },
  hsts: { maxAge: 31536000, includeSubDomains: true },
}));

// ── Security: CORS — allowlist, and fail closed when none is set (S7-cors) ────
// An unset ALLOWED_ORIGINS used to reflect ANY origin with credentials. OSCAR is
// served same-origin, so with no allowlist we now permit no cross-origin at all
// (utils/corsPolicy); the same-origin app is unaffected. Set ALLOWED_ORIGINS to
// permit a cross-origin UI host.
const { corsOptions } = require('./utils/corsPolicy');
const { asRunDocument, withInlineIcon, readRunFile } = require('./utils/runDocument');
const { asDownload, noteExport } = require('./api/helpers/exports');
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || '').split(',').filter(Boolean);
if (ALLOWED_ORIGINS.length === 0 && process.env.NODE_ENV === 'production') {
  log.warn('ALLOWED_ORIGINS is not set — CORS is fail-closed (same-origin only). Set ALLOWED_ORIGINS to permit a cross-origin UI host.');
}
app.use(cors(corsOptions(ALLOWED_ORIGINS)));

// #1466: a write comes from OSCAR's own pages (or from a client that is not a
// browser). Ahead of the body parsers: a request refused here is not read.
app.use(require('./api/middleware/sameOrigin').sameOriginWrites({ allowedOrigins: ALLOWED_ORIGINS, log }));

// #1371: 1 MB for every route. The data file save reads up to 5 MB with a
// parser of its own, after its authorisation (utils/bodyLimits.js).
app.use(generalJsonParser());
// #1466: a form body is read only where a standard asks for one, the token
// endpoint of the test automation API (RFC 6749). Every other route reads
// JSON, or a multipart upload after its own authorisation.
app.use('/v1/api/oauth/token', express.urlencoded({ extended: false, limit: '32kb' }));

// ── File-download rate limiter (CodeQL js/missing-rate-limiting) ──────────────
// Both /data/:filename and /artifacts/:runId/:filename perform filesystem
// reads. Even though both are auth-gated, defence-in-depth caps the request
// rate so a leaked session token cannot be used to enumerate / scrape every
// vendor's reports at speed. The cap is generous (300 file fetches per
// minute per IP) so legitimate UI use — opening a multi-scenario report
// dashboard — never trips it.
const fileDownloadLimiter = require('express-rate-limit')({
  windowMs: 60 * 1000,
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
  message: { status: 429, title: 'Too Many Requests',
             detail: 'Too many file downloads in a short window. Slow down or wait a minute.' }
});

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
app.get('/json_validator/datafile.schema.json', fileDownloadLimiter, sendDatafileSchema);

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
    if (annotated + versioned + formed + skipped + probed + unmapped + rated + discovering === 0) return plaintext;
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
app.get('/data/:filename', fileDownloadLimiter, runDatafileHandler({ runCaller: fromThisMachine, allowSession: true }));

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
app.post('/v1/runs/:runId/refresh-access-token', fileDownloadLimiter, refreshAccessTokenHandler({ runCaller: fromThisMachine }));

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

// ── Serve run artifacts (HTML reports, JSON results) ─────────────────────────
// Route: GET /artifacts/:runId/:filename
//
// SECURITY (issue #60, v1.10.0): previously served via express.static with no
// auth — anyone who guessed (or saw in a log) a run UUID could download the
// report. The "UUID is unguessable" defence was lazy: UUIDs leak into logs,
// browser history, screenshots, audit trails. Now every request is gated by
// the same per-run-ownership check used for the JSON results endpoint, which
// covers per-company tenant isolation AND the v1.10 per-run share-with-
// certifier flag (commit 2 of this PR).
const ARTIFACTS_DIR = path.resolve(__dirname, '../data/artifacts');
const SAFE_RUNID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The form of a run's file, as its export's line names it (#1682): never the file's name.
const formOfRunFile = (filename) => (filename.toLowerCase().endsWith('.html') ? 'html' : 'json');

// A report file that is not there: 404. #1243: for a run whose detail is no
// longer kept, the answer says why, in plain text.
function reportNotThere(res, run) {
  const gone = require('./utils/runDetailGone');
  if (gone.removedAt(run)) return res.status(404).type('text/plain').send(`${gone.goneTitle(run)} ${gone.WHAT_STAYS}`);
  return res.status(404).send('Not found');
}

app.get('/artifacts/:runId/:filename', fileDownloadLimiter, async (req, res) => {
  const { runId, filename } = req.params;
  if (!SAFE_RUNID_RE.test(runId || '')) return res.status(400).send('Bad request');
  // Filename: report*.html, *.json, no path separators, no parent traversal
  if (!/^[A-Za-z0-9._-]+$/.test(filename || '')) return res.status(400).send('Bad request');

  let user;
  try {
    const cookieAuth = require('./api/middleware/auth');
    user = cookieAuth.userFromRequest(req);
  } catch (_e) { /* fall through to 401 */ }
  if (!user) return res.status(401).send('Unauthorized');

  // Reuse the same ownership-check the /v1/runs endpoints apply. A miss
  // returns 404 (not 403) so existence is not disclosed — same shape as
  // the existing v15 certifier privacy guard.
  // #901: a run shared with the reader's company is read too (read only).
  const { canUserReadRun } = require('./api/helpers/run-access');
  const run = canUserReadRun(runId, user);
  if (!run) return res.status(404).send('Not found');

  // Resolve + path-traversal guard (defence in depth)
  const filePath = path.resolve(ARTIFACTS_DIR, runId, filename);
  if (!filePath.startsWith(ARTIFACTS_DIR + path.sep)) {
    return res.status(400).send('Bad request');
  }
  const fs = require('node:fs');
  if (!fs.existsSync(filePath)) return reportNotThere(res, run);

  // Phase 2 of issue #60 (v1.11.0): files are encrypted at rest with the
  // OSCAR1 envelope (AES-256-GCM). The reader handles both the new
  // encrypted format AND legacy plaintext (no MAGIC header → returned
  // as-is) so artifacts written before v1.11 keep working without forced
  // re-encryption. A file of a run holds up to 100 MB (Bruno's results): it
  // is read off the thread, a part at a time (#1614).
  let plaintext;
  try {
    plaintext = await readRunFile(filePath);
  } catch (err) {
    // AES-GCM tag failure is a security alert — likely tampering or key
    // mismatch. Surface a 500 (not 404) so an operator notices.
    require('./utils/logger').error({ err: err.message, runId, filename }, 'artifact decrypt failed');
    return res.status(500).send('Artifact decryption failed');
  }

  // #901: the distributor's people are named by the distributor in a shared
  // run's reports, the name written as an HTML or a JSON file takes it. The
  // file is a text of any size: an address at a turn of the thread (#1614).
  const isHtml = filename.toLowerCase().endsWith('.html');
  if (run.sharedView) {
    const { replaceEmailsInTurns, nameAs } = require('./utils/sharedRunView');
    const emails = require('./api/helpers/run-shares').distributorEmails(run.sharedView.distributor.id);
    const name = nameAs(run.sharedView.distributor.name, isHtml ? 'html' : 'json');
    plaintext = Buffer.from(await replaceEmailsInTurns(plaintext.toString('utf8'), emails, name), 'utf8');
  }
  if (isHtml) plaintext = withInlineIcon(plaintext);
  res.setHeader('Content-Type', isHtml ? 'text/html; charset=utf-8' : 'application/json');
  asRunDocument(res);
  asDownload(req, res, 'runReport', { by: user, companyId: run.company_id, what: `${runId}:${formOfRunFile(filename)}`, filename, inline: true });
  res.setHeader('Content-Length', String(plaintext.length));
  return res.end(plaintext);
});

// ── Prometheus scrape endpoint ────────────────────────────────────────────────
// Returns the entire metrics registry in Prometheus exposition format.
// Without METRICS_TOKEN, no auth on the route itself; nginx is configured to
// return 404 on /metrics for external requests, so only the Prometheus
// container in the same Docker network (which reaches OSCAR via the internal
// hostname `oscar:3001`) can actually scrape this. See
// Documentation/Server_Operations/metrics-and-monitoring.md.
// With METRICS_TOKEN (a cluster, where the Route or Ingress has no such rule,
// #1059), a request without that bearer token gets the same 404 as from nginx.
app.get('/metrics', async (req, res) => {
  // Express matches routes without case and with a trailing slash; nginx
  // refuses the exact /metrics only. Answer that path alone.
  if (req.path !== '/metrics') return res.status(404).end();
  if (!metricsAllowed(req.headers.authorization, process.env.METRICS_TOKEN)) {
    return res.status(404).end();
  }
  try {
    // #1005: the simulator's metrics, read through Admin → OSDM Simulator's
    // address and key. The same path, so nginx's `location = /metrics` 404
    // covers it too.
    if (req.query.source !== undefined) {
      if (req.query.source !== 'simulator') return res.status(404).send('# Unknown source\n');
      res.set('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
      return res.end(await simulatorMetrics.simulatorMetricsText());
    }
    res.set('Content-Type', metrics.register.contentType);
    // #1013: the machine and the runs' processes, read at each scrape.
    const own = await metrics.register.metrics();
    const separator = own.endsWith('\n') ? '' : '\n';
    // #1129: in isolated mode the runs' processes are the runner container's,
    // which says how loaded it is; no line when it does not answer.
    const runner = runnerMetrics.runnerMetricsText(await runnerMetrics.runnerStatus());
    res.end(own + separator + hostMetrics.hostMetricsText(hostMetrics.snapshot()) + runner);
  } catch (err) {
    log.error({ err: err.message }, 'Failed to render /metrics');
    res.status(500).send('# Failed to render metrics\n');
  }
});

// ── API Routes ────────────────────────────────────────────────────────────────
app.use('/v1/auth',            require('./api/routes/auth'));
app.use('/v1/me/credentials',  require('./api/routes/me-credentials'));
app.use('/v1/me/mfa',          require('./api/routes/me-mfa'));   // an account's own second factor (#1414)
app.use('/v1/company/users',   require('./api/routes/company-users'));
app.use('/v1/company/providers', require('./api/routes/company-providers'));
app.use('/v1/company/api-accounts', require('./api/routes/company-api-accounts'));   // Company API accounts (#1342)
app.use('/v1/company/test-suites', require('./api/routes/company-test-suites'));     // named suites (#1342)
app.use('/v1/company',         require('./api/routes/company'));
app.use('/v1/company',         require('./api/routes/company-test-framework'));
app.use('/v1/company',         require('./api/routes/company-test-resources'));
app.use('/v1/company',         require('./api/routes/company-places'));
// Before company-findings: its GET /findings/:id would take "suggestions" for an id.
app.use('/v1/company',         require('./api/routes/company-finding-suggestions'));
app.use('/v1/company',         require('./api/routes/company-findings'));
app.use('/v1/company',         require('./api/routes/company-scenario-copy'));
app.use('/v1/company',         require('./api/routes/company-coverage'));
app.use('/v1/company',         require('./api/routes/company-coverage-reports'));   // published reports (#972)
app.use('/v1/company',         require('./api/routes/company-coverage-positions')); // the provider's position on a point (#994)
app.use('/v1/company',         require('./api/routes/company-ai-analysis'));
app.use('/v1/company',         require('./api/routes/company-ai-analysis-results'));
app.use('/v1/company',         require('./api/routes/company-ai-checklist'));
app.use('/v1/company',         require('./api/routes/company-checklist'));
app.use('/v1/company',         require('./api/routes/company-api-keys'));
app.use('/v1/company',         require('./api/routes/company-run-shares'));
app.use('/v1/runs',            require('./api/routes/runs'));
app.use('/v1/reports',         require('./api/routes/reports'));
app.use('/v1/certifier',       require('./api/routes/certifier-coverage-reports'));   // reports shared with certifiers (#972)
app.use('/v1/admin/audit-trail', require('./api/routes/admin-audit-trail')); // the audit trail's check (#1669)
app.use('/v1/admin/simulator', require('./api/routes/admin-simulator'));   // the OSDM simulator's accounts (#930)
app.use('/v1/admin/account-review', require('./api/routes/admin-account-review')); // the periodic review of the accounts (#1684)
app.use('/v1/admin/components', require('./api/routes/admin-components')); // the open-source components the server carries (#1757)
app.use('/v1/admin',           require('./api/routes/admin'));
app.use('/v1/api/oauth',       require('./api/routes/api-oauth'));   // Company API accounts' token endpoint (#1342)
app.use('/v1/api',             require('./api/routes/api'));   // by API key (#503) or a Company API account's token (#1342)

// ── OpenAPI / Swagger UI ──────────────────────────────────────────────────────
// Interactive API explorer at /v1/docs, raw spec at /v1/openapi.json.
// No auth required — the spec describes public endpoints, and individual
// endpoints still require their own auth when invoked.
const swaggerUi = require('swagger-ui-express');
const openapiSpec = require('./api/openapi');
app.get('/v1/openapi.json', (req, res) => res.json(openapiSpec));
app.use('/v1/docs', swaggerUi.serve, swaggerUi.setup(openapiSpec, {
  customSiteTitle: 'OSCAR API Docs',
  customCss: '.topbar { display: none }',
}));

// ── Health check ──────────────────────────────────────────────────────────────
// Returns 200 OK if all subsystems are healthy, 503 if any check fails.
// Useful for Docker/k8s liveness/readiness probes.
// Its two disk checks are kept a few seconds (utils/healthChecks.js), and a
// caller gets a failed check's code, never its words. The limit is far above
// what probes, monitoring and the pages' version line ask.
const { diskChecks, errorCode: healthErrorCode } = require('./utils/healthChecks');
const healthLimiter = require('express-rate-limit')({
  windowMs: 60 * 1000,
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
  message: { status: 429, title: 'Too Many Requests', detail: 'Too many health checks in a short window.' }
});
const warnHealth = (what, err) => log.warn({ err: err?.message }, what);
app.get('/health', healthLimiter, (req, res) => {
  const queue_ = require('./worker/queue');
  const checks = {};
  let overallOk = true;

  // 1. Database connectivity
  try {
    const row = dbGet('SELECT 1 AS ok');
    checks.database = { ok: !!row, status: 'ok' };
  } catch (err) {
    warnHealth('health: the database did not answer', err);
    checks.database = { ok: false, status: 'error', error: healthErrorCode(err) };
    overallOk = false;
  }

  // 2. Queue status
  checks.queue = { ok: true, depth: queue_.depth, running: queue_.running };

  // 3. Data directory writable, 4. free disk space (Linux only)
  const disk = diskChecks({ warn: warnHealth });
  checks.data_dir = disk.data_dir;
  checks.disk = disk.disk;
  if (!disk.ok) overallOk = false;

  // 5. Process info
  const memMb = Math.round(process.memoryUsage().heapUsed / 1024 / 1024);
  checks.process = {
    ok: true,
    uptime_seconds: Math.floor(process.uptime()),
    memory_mb: memMb,
    node_version: process.version,
  };

  // 6. Version + compatibility (server / collection / release-label)
  const versionInfo = getVersionInfo();

  res.status(overallOk ? 200 : 503).json({
    status:  overallOk ? 'ok' : 'degraded',
    version: versionInfo.server_version,
    server_version:       versionInfo.server_version,
    collection_version:   versionInfo.collection_version,
    release_label:        versionInfo.release_label,
    compatibility_status: versionInfo.compatibility_status,
    checks,
  });
});

// ── Serve static UI ───────────────────────────────────────────────────────────
// #287: vanilla-jsoneditor (ISC) is **vendored** under public/vendor/ rather
// than installed as an npm dependency — keeps the dep tree (and package-lock)
// untouched and avoids re-resolving the whole graph for one front-end asset.
// The lazy `import('/vendor/vanilla-jsoneditor/standalone.js')` in run-detail.html
// is served by the same express.static below (CSP stays 'self', no extra mount).
const PUBLIC_DIR = path.resolve(__dirname, '../public');
app.use(express.static(PUBLIC_DIR));

// ── SPA shell rate limiter (CodeQL js/missing-rate-limiting) ─────────────────
// The fallback below stats and streams index.html from disk, so CodeQL sees
// filesystem access on an unauthenticated route and flags it — same rule,
// same remedy as `fileDownloadLimiter` above. It needs its OWN bucket rather
// than reusing that one: this is the entry point every browser navigation
// lands on, unauthenticated and shared by every tenant, so it must not draw
// down the same budget as report downloads. The cap is deliberately very
// generous (1200/min/IP = 20 page loads a second) because whole vendor teams
// reach OSCAR from one NATed office IP; it exists to bound a scripted flood,
// not to shape normal use. Only the HTML shell passes through here — static
// assets are served by express.static above and never reach this handler.
const spaShellLimiter = require('express-rate-limit')({
  windowMs: 60 * 1000,
  max: 1200,
  standardHeaders: true,
  legacyHeaders: false,
  message: { status: 429, title: 'Too Many Requests',
             detail: 'Too many page loads in a short window. Slow down or wait a minute.' }
});

// SPA fallback — any unmatched GET returns index.html
app.get('/{*splat}', spaShellLimiter, (req, res) => {
  const indexPath = path.join(PUBLIC_DIR, 'index.html');
  if (fs.existsSync(indexPath)) {
    res.sendFile(indexPath);
  } else {
    res.status(404).json({ status: 404, title: 'Not Found' });
  }
});

// ── Global error handler ──────────────────────────────────────────────────────
app.use((err, req, res, _next) => {
  // #725: a body the JSON parser refuses is the client's error. It used to be
  // answered 500 with no reason (a page saving "null" saw only "Internal
  // Server Error").
  if (err.type === 'entity.parse.failed') {
    log.warn({ path: req.path, method: req.method }, 'request body is not valid JSON');
    return res.status(400).json({ status: 400, title: 'Bad Request', detail: 'The request body is not valid JSON.' });
  }
  if (err.type === 'entity.too.large') {
    log.warn({ path: req.path, method: req.method }, 'request body over the limit');
    return res.status(413).json({ status: 413, title: 'Payload Too Large', detail: tooLargeText(err.limit) });
  }
  log.error({ err, path: req.path, method: req.method }, 'Unhandled error');
  if (err.code === 'LIMIT_FILE_SIZE') {
    return res.status(413).json({ status: 413, title: 'File Too Large', detail: 'Maximum upload size is 5 MB.' });
  }
  // Never expose internal error details to clients
  res.status(500).json({ status: 500, title: 'Internal Server Error' });
});

// ── Start ─────────────────────────────────────────────────────────────────────
const PORT = Number.parseInt(process.env.PORT || '3001', 10);
// What listen() gives is kept for the tests alone (the end of this file): a
// real server closes nothing, it listens until its process ends.
const httpServers = [];
// #1719: the public listener keeps an idle connection longer than the proxy
// in front of it does, so that the proxy is the one that closes it
// (utils/processSettings.js). The internal listener below keeps Node's own
// time-outs: its callers are the runs' processes, which connect to it without
// a proxy and follow the time the server announces on each answer.
const processSettings = require('./utils/processSettings');
const listenerTimeouts = processSettings.listenerTimeouts();
httpServers.push(app.listen(PORT, () => {
  log.info({ port: PORT, collection: process.env.COLLECTION_PATH, bru: process.env.BRU_CMD, dataDir: DATAFILES_DIR },
    'OSCAR — OSDM Conformance Automation Runner started');
  // What the process was started with: the listener's time-outs, the heap's
  // ceiling and the thread pool, which the deployment files name.
  for (const notice of listenerTimeouts.notices) log.warn(notice);
  log.info(processSettings.startSettings(), 'Process settings');

  // ── Alertmanager's file, written at the start (v1.9.0, #1649) ────────────
  // With the volume shared with Alertmanager (env var present), the file is
  // made from the current settings and Alertmanager asked to read it again.
  // While no mail server or no recipient is set, a file that sends nothing is
  // written where there is none, so that Alertmanager starts; a file in place
  // is never replaced by it. Never awaited, never blocks the start: Server
  // Config says what the file is and why a write or a reload failed. The
  // promise is set aside on purpose (void): seedAtStart() never rejects.
  if (process.env.ALERTMANAGER_CONFIG_PATH) {
    void require('./utils/alertmanagerConfig').seedAtStart(log);
  }
}));
processSettings.applyListenerTimeouts(httpServers[0], listenerTimeouts);

// The internal port (#1130): only when INTERNAL_PORT names one.
if (process.env.INTERNAL_PORT !== undefined && process.env.INTERNAL_PORT !== '') {
  const INTERNAL_PORT = Number(process.env.INTERNAL_PORT);
  // 0 = a free port (tests), on either listener.
  if (!Number.isInteger(INTERNAL_PORT) || INTERNAL_PORT < 0 || INTERNAL_PORT > 65535 || (INTERNAL_PORT !== 0 && INTERNAL_PORT === PORT)) {
    log.fatal({ internalPort: process.env.INTERNAL_PORT }, 'INTERNAL_PORT must be a port other than PORT. Not started.');
    process.exit(1);
  }
  httpServers.push(internalApp.listen(INTERNAL_PORT, () => log.info({ port: INTERNAL_PORT }, 'Internal port for run calls listening')));
}

// #1243: a run's detail (the bodies and headers of its requests and answers,
// its log, its report files) is kept RUN_DETAIL_RETENTION_DAYS days, its
// result without a limit. The pass that removes it does nothing at the
// start: its first turn comes ten minutes later, then one an hour, and none
// while a run is queued or running. What is kept in memory of a finished run
// is forgotten for each run it changes. Everything it calls is loaded here:
// its timer loads nothing.
const forgetRunCountsOf = require('./api/routes/runs').forgetRunCountsOf;
const { forgetDetail } = require('./api/helpers/runDetail');
const { forgetRunPart } = require('./api/helpers/coverageRuns');
const stopRunDetailPass = require('./worker/runDetailRetention').schedule({
  onRunChanged: (runId) => {
    forgetRunCountsOf(runId);
    forgetDetail(runId);
    forgetRunPart(runId);
  },
});

module.exports = app;
module.exports.internalApp = internalApp;
// Tests only: where a run's secret is taken from, which supertest cannot vary.
module.exports._runCallers = { verifiedRunCompany, internalRunCaller };
module.exports._podCallOf = podCallOf;
// Tests only: what this load listens on, one http.Server, two with
// INTERNAL_PORT. A test file that loads the server closes them when it ends
// (tests/helpers/loaded-server.js): a listener left open keeps Jest's
// process from ending. Not `listeners`: the app is an EventEmitter, which
// has a method of that name.
module.exports._httpServers = httpServers;
// Tests only: stops the timer of the pass that removes the detail of old
// runs (#1243), which a test file's load would otherwise leave to a later
// file of the same Jest process.
module.exports._stopRunDetailPass = stopRunDetailPass;
