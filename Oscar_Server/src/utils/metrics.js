// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * metrics.js — Prometheus metrics registry for OSCAR.
 *
 * Exposes a `register` (the prom-client default registry, with default
 * Node.js process metrics enabled) and a small set of OSCAR-specific
 * Counters / Gauges / Histograms that the rest of the codebase increments.
 *
 * No auth on the endpoint — see Documentation/Server_Operations/metrics-and-monitoring.md
 * for the deployment model: Prometheus runs in the same Docker network as
 * OSCAR and scrapes via the internal hostname (oscar:3001/metrics). External
 * access is blocked at the nginx layer (404 on /metrics).
 */

const promClient = require('prom-client');
const hostCheck = require('./hostCheck');
const hostSessions = require('./hostSessions');
const collectionFingerprint = require('./collectionFingerprint');

const register = new promClient.Registry();

// Default Node.js process metrics: CPU, memory (rss/heap/external), GC pauses,
// event loop lag, open file descriptors, etc. Standard prom-client output.
promClient.collectDefaultMetrics({
  register,
  prefix: 'oscar_node_',           // keep namespacing consistent
  // 5s buckets cover all common HTTP timeouts; finer is overkill for an HTTP runner.
  gcDurationBuckets: [0.001, 0.01, 0.1, 1, 2, 5]
});

// ─── HTTP request duration ───────────────────────────────────────────────────
// One Histogram covers latency, request count (= sample count), and error
// rate (filter by status_code label). Buckets sized to OSCAR's expected
// distribution: most API calls are <100ms, anything over 5s is unusual.
// `listener` (#1205): `public` (pages, API) or `internal` (the run pods' calls,
// INTERNAL_PORT). 30 and 60 s since the recovery drill read "10" for requests
// that waited longer: the last bucket was the most it could say.
const httpDuration = new promClient.Histogram({
  name: 'oscar_http_request_duration_seconds',
  help: 'HTTP request duration in seconds, by listener/method/route/status_code',
  labelNames: ['listener', 'method', 'route', 'status_code'],
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60],
  registers: [register]
});

// ─── What a run costs the server's one thread (#1205) ────────────────────────
// Synchronous work done for each run, timed where it runs. Its rate (seconds
// a second) is the share of the thread it takes: when the shares add up to
// about 1, every page waits behind them.
// results_read (#1218) is the results file decrypted, parsed and planned
// before the slices of results_store. One block a run until #221; in pieces
// since, each timed: its length is their sum, as results_store's is.
// detail_removal (#1243) is a run's detail removed once it is older than the
// time it is kept (worker/runDetailRetention.js): in pieces too, their sum
// observed once a run.
const RUN_WORK_KINDS = ['datafile_copy', 'results_read', 'results_store', 'detail_removal'];
const runWork = new promClient.Histogram({
  name: 'oscar_run_work_seconds',
  help: "Synchronous work for a run on the server's thread, by kind: its data file copy, its results file read, its results stored, its detail removed",
  labelNames: ['work'],
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30],
  registers: [register]
});
// Each slice of a run's results stored (#1214, #1240), on the server's
// thread: a slice stops once about 20 ms are spent, checked after each check,
// so its length is 20 ms plus one check. 47 to 84 ms were seen when the time
// was checked after each request only.
const resultsSliceSeconds = new promClient.Histogram({
  name: 'oscar_results_slice_seconds',
  help: "Time of each slice of a run's results stored, on the server's thread (about 20 ms each)",
  buckets: [0.005, 0.01, 0.02, 0.025, 0.03, 0.04, 0.05, 0.075, 0.1, 0.25, 0.5, 1],
  registers: [register]
});

// How big a run's Bruno results file is (#1218): what results_read reads.
// The results as they were written, whatever the file takes on the disk now
// that it is stored compressed (#1743).
const runResultsBytes = new promClient.Histogram({
  name: 'oscar_run_results_bytes',
  help: "Size of a run's Bruno results file as the run wrote it, read by the server",
  buckets: [1e5, 5e5, 1e6, 2e6, 5e6, 1e7, 2e7, 5e7, 1e8, 2e8],
  registers: [register]
});
// Every line of a run's log is an encrypted insert: counted and timed in total,
// a histogram per line would be too many observations for what it tells.
const runLogLines = new promClient.Counter({
  name: 'oscar_run_log_lines_total',
  help: 'Lines of runs\' logs stored',
  registers: [register]
});
const runLogSeconds = new promClient.Counter({
  name: 'oscar_run_log_seconds_total',
  help: "Time spent storing runs' log lines, on the server's thread",
  registers: [register]
});

// ─── A run's detail, kept for a time (#1243) ─────────────────────────────────
// worker/runDetailRetention.js removes the detail of the runs older than the
// time it is kept (Server Config, RUN_DETAIL_RETENTION_DAYS). The counter is
// the runs done since the server started; the gauge is the runs that waited
// when the last pass ended, or when it last looked: 0 on a server that keeps
// up, and it stays above 0 while a pass cannot finish.
const runDetailRemoved = new promClient.Counter({
  name: 'oscar_run_detail_removed_total',
  help: 'Runs whose detail (bodies, headers, log, report files) was removed, older than the time it is kept',
  registers: [register]
});
const runDetailWaiting = new promClient.Gauge({
  name: 'oscar_run_detail_waiting',
  help: 'Runs older than the time their detail is kept, whose detail is still there, when the pass last looked',
  registers: [register]
});

// ─── The database's commits (#1221) ──────────────────────────────────────────
// Each COMMIT of transaction() (db.js), timed on the server's thread: the
// results slices and the run log batches (their commits are part of
// results_store and of the log lines' time above), and the other
// transactions. With synchronous FULL each one waits for the disk; with
// NORMAL (the default since #1224) only the one that copies the journal into
// the database file (a checkpoint) does. A
// statement written alone, outside a transaction, commits too and is not
// counted. 0.1 is a bound: the dashboard counts the commits above it.
const dbCommitSeconds = new promClient.Histogram({
  name: 'oscar_db_commit_seconds',
  help: "Time of each database COMMIT of a transaction, on the server's thread",
  buckets: [0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
  registers: [register]
});

// The server connection's synchronous mode (#1224), set by server.js at start:
// 1 NORMAL (the default), 2 FULL (OSCAR_DB_SYNCHRONOUS=FULL). A PRAGMA asked
// on a connection of its own reads that connection's mode, not the server's.
const dbSynchronous = new promClient.Gauge({
  name: 'oscar_db_synchronous',
  help: "SQLite's synchronous mode on the server's connection: 0 off, 1 normal, 2 full, 3 extra",
  registers: [register]
});

// SQLite's memory on the server's connection (#1237), set by server.js at
// start from the connection itself: the page cache and the memory map in
// bytes (`use`), and where temporary sorts and groupings go, as SQLite
// numbers it (0 its build's default, files here; 1 files; 2 memory).
const dbMemoryBytes = new promClient.Gauge({
  name: 'oscar_db_memory_bytes',
  help: "SQLite's page cache (use=cache) and memory map (use=mmap) on the server's connection, in bytes",
  labelNames: ['use'],
  registers: [register]
});
const dbTempStore = new promClient.Gauge({
  name: 'oscar_db_temp_store',
  help: "Where SQLite keeps temporary sorts and groupings on the server's connection: 0 default (files), 1 files, 2 memory",
  registers: [register]
});

// The checkpoints of the thread of their own (#1230, db.js
// startCheckpointThread()): the time of each, off the server's thread; the
// write-ahead log's size at the last one and what it could not copy (pages a
// reader still used), in frames of one page; and whether that thread
// checkpoints (1) or the server's connection does in its COMMITs (0:
// OSCAR_DB_CHECKPOINTS=inline, or the thread stopped).
const dbCheckpointSeconds = new promClient.Histogram({
  name: 'oscar_db_checkpoint_seconds',
  help: "Time of each passive checkpoint of the database's checkpoint thread (not the server's thread)",
  buckets: [0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
  registers: [register]
});
const dbWalFrames = new promClient.Gauge({
  name: 'oscar_db_wal_frames',
  help: 'Frames (pages) in the write-ahead log at the last checkpoint of the checkpoint thread',
  registers: [register]
});
const dbWalFramesNotCopied = new promClient.Gauge({
  name: 'oscar_db_wal_frames_not_copied',
  help: 'Frames of the write-ahead log that the last checkpoint could not copy into the database file',
  registers: [register]
});
const dbCheckpointThread = new promClient.Gauge({
  name: 'oscar_db_checkpoint_thread',
  help: "1 while a thread of its own checkpoints the database, 0 when the server's connection does in its COMMITs",
  registers: [register]
});
// #1294: the thread looks at the log file every second and copies it only
// past a size or an age; this is the size it last saw, copied or not.
const dbWalBytes = new promClient.Gauge({
  name: 'oscar_db_wal_bytes',
  help: 'Size of the write-ahead log file as the checkpoint thread last saw it, in bytes',
  registers: [register]
});

// The database's statistics (#1238, db.js onStatistics()): each table the
// checkpoint thread analyzed, off the server's thread, and each run of
// PRAGMA optimize there (`done`, or `failed`: logged with its reason).
const dbAnalyzeSeconds = new promClient.Histogram({
  name: 'oscar_db_analyze_seconds',
  help: "Time to analyze one table for SQLite's statistics, in the checkpoint thread (not the server's thread)",
  buckets: [0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
  registers: [register]
});
const dbOptimizeRuns = new promClient.Counter({
  name: 'oscar_db_optimize_runs_total',
  help: "Runs of SQLite's PRAGMA optimize in the checkpoint thread, done or failed",
  labelNames: ['outcome'],
  registers: [register]
});

// Every statement of db.js's all/get/run, on the server's thread (#1234): its
// time, and how many took OSCAR_DB_SLOW_MS or more (each also logged, with its
// SQL and the place that ran it, as "slow database statement").
const dbStatementSeconds = new promClient.Histogram({
  name: 'oscar_db_statement_seconds',
  help: "Time of each database statement of the helpers all/get/run, on the server's thread",
  buckets: [0.0005, 0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
  registers: [register]
});
const dbSlowStatements = new promClient.Counter({
  name: 'oscar_db_slow_statements_total',
  help: 'Database statements of the helpers all/get/run that took OSCAR_DB_SLOW_MS or more (each one logged)',
  registers: [register]
});

// The data file as the runs read it (#1235, utils/runDatafile.js): for the
// runner's checks, for the run's copy or for a launch and its preview
// (`use`), read from the file now or kept in memory since (`from`). Mostly
// `memory` in a batch.
const runDatafileReads = new promClient.Counter({
  name: 'oscar_run_datafile_reads_total',
  help: "The data file read for a run's checks, its copy or a launch, from the file or kept in memory",
  labelNames: ['use', 'from'],
  registers: [register]
});

/** Times `fn` (synchronous) as run work of `kind`, and gives its result. */
function timeRunWork(kind, fn) {
  const end = runWork.startTimer({ work: kind });
  try {
    return fn();
  } finally {
    end();
  }
}

// Run work done in slices, with other requests served between them (#1214):
// `time(fn)` runs one slice and adds its time, `done()` observes the sum once
// as the run's work. The waits between slices are not the thread's work.
function runWorkClock(kind) {
  let spent = 0n;
  return {
    time(fn) {
      const started = process.hrtime.bigint();
      try {
        return fn();
      } finally {
        spent += process.hrtime.bigint() - started;
      }
    },
    done() {
      runWork.observe({ work: kind }, Number(spent) / 1e9);
    },
  };
}

// ─── Bruno run lifecycle ─────────────────────────────────────────────────────
// Counter incremented when a run transitions to a terminal status. Don't
// double-count when a job re-enters the queue or restarts on failure.
const runsTotal = new promClient.Counter({
  name: 'oscar_runs_total',
  help: 'Number of Bruno runs that reached a terminal status',
  labelNames: ['status'],   // COMPLETED | FAILED | CANCELLED | TIMEOUT
  registers: [register]
});
// #1827: the same runs, by where they went. `simulator`: the company's OSDM
// endpoint is an address of the simulator registered on this server; `other`:
// every other run. The alert on failed runs reads `other`: a batch of the
// simulator's error simulations ends FAILED by design. A counter of its own,
// so that nothing that reads oscar_runs_total meets a second label.
const runsByEndpoint = new promClient.Counter({
  name: 'oscar_runs_by_endpoint_total',
  help: 'Bruno runs that reached a terminal status, by OSDM endpoint: the simulator registered on this server, or another',
  labelNames: ['endpoint', 'status'],   // endpoint: simulator | other
  registers: [register]
});

// Live gauges — point-in-time snapshot of the worker queue. Updated by
// queue.js whenever a job is added/removed/started/finished.
const queueDepth = new promClient.Gauge({
  name: 'oscar_queue_depth',
  help: 'Number of QUEUED runs awaiting a worker slot',
  registers: [register]
});

const activeRuns = new promClient.Gauge({
  name: 'oscar_active_runs',
  help: 'Number of currently RUNNING Bruno runs',
  registers: [register]
});

// ─── Runs by company or provider (#1017) ─────────────────────────────────────
// Labels: the company's name and its distributor's (empty for a top-level
// company); never a user. See utils/companyRunMetrics.js.
const COMPANY_LABELS = ['company', 'distributor'];
const companyRunsRunning = new promClient.Gauge({
  name: 'oscar_company_runs_running',
  help: 'Runs going, by company or provider',
  labelNames: COMPANY_LABELS,
  registers: [register]
});
const companyRunsQueued = new promClient.Gauge({
  name: 'oscar_company_runs_queued',
  help: 'Runs waiting for a slot, by company or provider',
  labelNames: COMPANY_LABELS,
  registers: [register]
});
const companyRunsFinished = new promClient.Counter({
  name: 'oscar_company_runs_finished_total',
  help: 'Runs ended, by company or provider and status',
  labelNames: [...COMPANY_LABELS, 'status'],
  registers: [register]
});
const companyRunRequests = new promClient.Counter({
  name: 'oscar_company_run_requests_total',
  help: 'Requests the runs made to the provider, counted when each run ends, by company or provider',
  labelNames: COMPANY_LABELS,
  registers: [register]
});

// ─── Run pods (RUN_ISOLATION=pod, #1130) ─────────────────────────────────────
// How long a run waits for its pod, and how its pod ended. Written in pod mode
// only (worker/runner.js); the outcomes are RUN_POD_OUTCOMES.
const RUN_POD_OUTCOMES = Object.freeze(['ran', 'deadline', 'not_started', 'stopped', 'refused']);
const runPodStart = new promClient.Histogram({
  name: 'oscar_run_pod_start_seconds',
  help: 'Seconds from asking the run dispatcher for a run to its pod running',
  buckets: [1, 2, 5, 10, 20, 30, 60, 120, 300],
  registers: [register]
});
const runPodsEnded = new promClient.Counter({
  name: 'oscar_run_pods_ended_total',
  help: 'Run pods ended, by outcome: ran (Bruno ended), deadline, not_started, stopped, refused (by the dispatcher, or it was lost)',
  labelNames: ['outcome'],
  registers: [register]
});

// ─── Kept run pods (RUN_KEPT_PODS, #1309; part 5 = #1324) ───────────────────
// The pods kept for the runs of one batch: how many by state, read from
// worker/keptPods.js at each scrape; each run handed, to a pod's first run or
// to a pod that ran before (a pod's start saved); each pod given up, by reason
// (keptPods.STOP). Empty unless RUN_KEPT_PODS is on.
const KEPT_POD_STATES = Object.freeze(['new', 'waiting', 'running']);
const KEPT_POD_RUNS = Object.freeze(['first', 'again']);
const keptPodsByState = new promClient.Gauge({
  name: 'oscar_kept_pods',
  help: 'Pods kept for the runs of one batch, by state: new (not called yet), waiting (for a run), running',
  labelNames: ['state'],
  registers: [register],
  collect() {
    const counts = Object.fromEntries(KEPT_POD_STATES.map((s) => [s, 0]));
    try {
      for (const pod of require('../worker/keptPods').snapshot()) {
        if (pod.state in counts) counts[pod.state] += 1;
      }
    } catch { /* a metric never stops anything */ }
    for (const state of KEPT_POD_STATES) this.set({ state }, counts[state]);
  }
});
const keptPodRuns = new promClient.Counter({
  name: 'oscar_kept_pod_runs_total',
  help: 'Runs handed to a kept pod: first (the pod\'s first run) or again (a pod that ran before: its start saved)',
  labelNames: ['pod'],
  registers: [register]
});
const keptPodsStopped = new promClient.Counter({
  name: 'oscar_kept_pods_stopped_total',
  help: 'Kept pods given up, by reason (worker/keptPods.js STOP); protocol: a call its program never makes',
  labelNames: ['reason'],
  registers: [register]
});

// ─── A run's time, step by step (#1312) ──────────────────────────────────────
// The run's own clock, where oscar_run_work_seconds is the server's thread:
// the time between the moments the server sees for a run, from its slot to its
// final status (worker/runTimeline.js, whose STEP_NAMES these are). In pod
// mode every step; in the other modes prepare, bruno_start, requests, reports,
// link and store. `scenario` stands for requests + reports when Bruno's own
// times of the requests were not stored.
const RUN_STEPS = Object.freeze([
  'prepare', 'job', 'pod', 'folder', 'bruno_start', 'requests', 'reports', 'scenario', 'send', 'end', 'link', 'store',
]);
const runStepSeconds = new promClient.Histogram({
  name: 'oscar_run_step_seconds',
  help: 'Seconds a run spent in each step, from its slot to its final status',
  labelNames: ['step'],
  buckets: [0.05, 0.1, 0.25, 0.5, 1, 2, 4, 8, 15, 30, 60, 120, 300],
  registers: [register]
});

// ─── Auth ────────────────────────────────────────────────────────────────────
const loginAttempts = new promClient.Counter({
  name: 'oscar_login_attempts_total',
  help: 'Login attempts by result',
  labelNames: ['result'],   // success | failure | locked (refused, the address locked: #1421)
  registers: [register]
});

// ─── Mailer ──────────────────────────────────────────────────────────────────
const smtpSends = new promClient.Counter({
  name: 'oscar_smtp_send_total',
  help: 'SMTP send attempts by result',
  labelNames: ['result', 'kind'],   // success|failure × verification|password_reset|test
  registers: [register]
});

// ─── Express middleware to record HTTP duration ──────────────────────────────
// Records every response. Uses res.on('finish') so 404s / errors / streamed
// responses are all captured.

/**
 * The `route` label (#1196): the router's mount path and the matched route's
 * pattern ("/v1/runs", "/v1/runs/:id", "/v1/company/datafile"), never the
 * address asked, so ids do not make a label each. The route's pattern alone
 * read "/" for the root of every router (the run list, a batch, the company,
 * the providers…), and the mount paths are fixed (server.js mounts no
 * router on a path with a parameter). Without a route: the router's path
 * when a router stopped the request (401, 429), the file's path for a static
 * file served, else "unmatched", so an address a scanner tries is not a
 * label of its own.
 */
function routeLabel(req, statusCode) {
  const base = req.baseUrl || '';
  const routePath = req.route?.path;
  if (routePath !== undefined) {
    const pattern = String(routePath);
    return base && pattern === '/' ? base : base + pattern;
  }
  if (base) return base;
  if ((statusCode < 300 || statusCode === 304) && req.path) return req.path;
  return 'unmatched';
}

/** The middleware for one listener: `public` (the app) or `internal` (#1205). */
function httpDurationMiddlewareFor(listener) {
  return function httpDurationMiddleware(req, res, next) {
    const endTimer = httpDuration.startTimer();
    res.on('finish', () => {
      const route = routeLabel(req, res.statusCode);
      endTimer({
        listener,
        method:      req.method,
        route,
        status_code: String(res.statusCode)
      });
    });
    next();
  };
}
const httpDurationMiddleware = httpDurationMiddlewareFor('public');

// ── The audit trail (#1669) ──────────────────────────────────────────────────
// Set by utils/auditTrail.js: the state at the last check (one series per
// state, 1 for the one it is in), the places where it did not hold, when it
// was last checked, and the place of its last line as this server wrote or
// read it. That place only goes up while the server runs: a lower value
// after a restart says the trail in the database is shorter than it was.
const AUDIT_TRAIL_STATES = Object.freeze(['whole', 'broken', 'not_started', 'not_checked']);
const auditTrailState = new promClient.Gauge({
  name: 'oscar_audit_trail_state',
  help: 'The audit trail at its last check: 1 for the state it is in, 0 for the others (whole, broken, not_started, not_checked: no check since the server started, or the last one could not be made)',
  labelNames: ['state'],
  registers: [register]
});
for (const state of AUDIT_TRAIL_STATES) auditTrailState.set({ state }, state === 'not_checked' ? 1 : 0);
const auditTrailBreaks = new promClient.Gauge({
  name: 'oscar_audit_trail_breaks',
  help: 'Places where the audit trail did not hold at its last check',
  registers: [register]
});
const auditTrailSeq = new promClient.Gauge({
  name: 'oscar_audit_trail_seq',
  help: "The place of the audit trail's last line, as this server wrote or read it: it only goes up while the server runs",
  registers: [register]
});
const auditTrailChecked = new promClient.Gauge({
  name: 'oscar_audit_trail_last_check_timestamp_seconds',
  help: 'When the audit trail was last checked, as Unix time (0: not since the server started)',
  registers: [register]
});

// The daily check of a Docker host (#1670): what its script last wrote in
// data/host-check.json, read at each scrape. Whether a result is there, when
// the check last ran, and how many of its lines are in each state. A cluster
// has no such check: there oscar_host_check_reported stays 0, and the rules
// that read these are a Docker host's only.
const HOST_CHECK_STATES = hostCheck.STATES;
function hostCheckMeasures() {
  try { return hostCheck.measuresOf(hostCheck.readHostCheck()); }
  catch { return { reported: 0, lastRun: 0, lines: {}, unknownDestinations: 0, sshAttempts: null }; }
}
const hostCheckReported = new promClient.Gauge({
  name: 'oscar_host_check_reported',
  help: 'Whether the daily check of the host left a result the server can read (1) or not (0)',
  registers: [register],
  collect() { this.set(hostCheckMeasures().reported); }
});
const hostCheckLastRun = new promClient.Gauge({
  name: 'oscar_host_check_last_run_timestamp_seconds',
  help: 'When the daily check of the host last ran, as Unix time (0: no result, or one dated after now)',
  registers: [register],
  collect() { this.set(hostCheckMeasures().lastRun); }
});
const hostCheckLines = new promClient.Gauge({
  name: 'oscar_host_check_lines',
  help: 'Lines of the last daily check of the host, by state: ok, differs, unknown (could not be read), skipped (by the host\'s setting)',
  labelNames: ['state'],
  registers: [register],
  collect() {
    const lines = hostCheckMeasures().lines;
    for (const state of HOST_CHECK_STATES) this.set({ state }, lines[state] || 0);
  }
});

// #1685: the destinations the runs' container connected to that are none of
// those OSCAR knows, as the host's last check counted them (0 when the noting
// is not installed, or found none). A number: the addresses stay on the host.
const hostCheckUnknownDestinations = new promClient.Gauge({
  name: 'oscar_run_destinations_unknown',
  help: 'Destinations the runs\' container connected to in the last two days that OSCAR does not know, as the last daily check of the host counted them',
  registers: [register],
  collect() { this.set(hostCheckMeasures().unknownDestinations || 0); }
});

// #1818: what the last daily check of a Docker host counted of the
// attempts to sign in over SSH that fail2ban's jail refused and of the
// addresses it banned. Two numbers, kept here for their history: the result
// holds the last pass only. A gauge without a label always has a value: the
// third says whether the check counted them (1) or not (0: the two then read
// 0, which is no count). A query of the two reads them where the third is 1.
function sshAttemptsGauge(name, help, valueOf) {
  return new promClient.Gauge({
    name,
    help,
    registers: [register],
    collect() { this.set(valueOf(hostCheckMeasures().sshAttempts)); }
  });
}
const hostSshAttemptsCounted = sshAttemptsGauge('oscar_host_ssh_attempts_counted',
  'Whether the last daily check of the host counted the attempts to sign in over SSH (1) or not (0: fail2ban was not read, or the check is older)', (counted) => (counted ? 1 : 0));
const hostSshAttemptsRefused = sshAttemptsGauge('oscar_host_ssh_attempts_refused',
  'Attempts to sign in over SSH that fail2ban\'s jail refused, as the last daily check of the host counted them since its pass before (0 while not counted)', (counted) => (counted ? counted.refused : 0));
const hostSshAddressesBanned = sshAttemptsGauge('oscar_host_ssh_addresses_banned',
  'Addresses fail2ban\'s jail banned, as the last daily check of the host counted them since its pass before (0 while not counted)', (counted) => (counted ? counted.banned : 0));

// #1818: the sessions opened over SSH on a Docker host, as its script reads
// them in the journal every minute (data/ssh-sessions.json, read at each
// scrape). One series per session a person opened, for six hours from the
// pass that read it: the rule OscarHostSshSessionOpened makes one alert of
// each, and Alertmanager one e-mail. A session of a promotion is not in the
// file. A cluster has no such script: there the first gauge stays 0.
const HOST_SESSION_LABELS = ['account', 'method', 'key', 'key_name', 'from', 'opened'];
function hostSessionsMeasures() {
  try { return hostSessions.measuresOf(hostSessions.readHostSessions()); }
  catch { return { reported: 0, lastRead: 0, sessions: [] }; }
}
const hostSshSessionsReported = new promClient.Gauge({
  name: 'oscar_host_ssh_sessions_reported',
  help: 'Whether the host\'s reading of the sessions opened over SSH left a file the server can read (1) or not (0)',
  registers: [register],
  collect() { this.set(hostSessionsMeasures().reported); }
});
const hostSshSessionsLastRead = new promClient.Gauge({
  name: 'oscar_host_ssh_sessions_last_read_timestamp_seconds',
  help: 'When the host last read its journal for the sessions opened over SSH, as Unix time (0: no file, or one dated after now)',
  registers: [register],
  collect() { this.set(hostSessionsMeasures().lastRead); }
});
const hostSshSessionOpened = new promClient.Gauge({
  name: 'oscar_host_ssh_session_opened',
  help: 'A session a person opened over SSH on the host (1), for six hours from the pass that read it: the account, how it signed in, the key and its name, the address it came from and when',
  labelNames: HOST_SESSION_LABELS,
  registers: [register],
  collect() {
    this.reset();
    for (const session of hostSessionsMeasures().sessions) {
      this.set(Object.fromEntries(HOST_SESSION_LABELS.map((label) => [label, session[label]])), 1);
    }
  }
});

// The collection a run copies, compared with the manifest the release
// published (#1671, worker/collectionCheck.js). The two gauges are read at
// each scrape from a comparison a few seconds old at most, so a change of the
// folder shows with no run started; the counter is one per run's start. In
// pod mode nothing is compared: the state stays not_compared.
const COLLECTION_CHECK_STATES = collectionFingerprint.STATES;
const COLLECTION_FILE_KINDS = collectionFingerprint.KINDS;
async function collectionMeasures() {
  try {
    // Required here: the module reads folders, and nothing of it is needed
    // until a scrape asks.
    return collectionFingerprint.measuresOf(await require('../worker/collectionCheck').currentCheck());
  } catch {
    // A comparison that could not be made is not one that found nothing.
    return collectionFingerprint.measuresOf(collectionFingerprint.unreadable());
  }
}
const collectionCheckState = new promClient.Gauge({
  name: 'oscar_collection_check_state',
  help: 'The collection the server holds against the one its release published: 1 for the state it is in (same, differs, other_version, unreadable, not_compared), 0 for the others',
  labelNames: ['state'],
  registers: [register],
  async collect() {
    const { state } = await collectionMeasures();
    for (const one of COLLECTION_CHECK_STATES) this.set({ state: one }, one === state ? 1 : 0);
  }
});
const collectionCheckFiles = new promClient.Gauge({
  name: 'oscar_collection_check_files',
  help: 'Files of the collection that are not as the release published them, by kind: changed, added, missing',
  labelNames: ['kind'],
  registers: [register],
  async collect() {
    const { files } = await collectionMeasures();
    for (const kind of COLLECTION_FILE_KINDS) this.set({ kind }, files[kind]);
  }
});
const runCollectionChecks = new promClient.Counter({
  name: 'oscar_run_collection_checks_total',
  help: 'Runs started, by what the comparison of the collection they copy found',
  labelNames: ['state'],
  registers: [register]
});
// Every state is there from the start: a rule that reads an increase needs
// the series before its first run.
for (const state of COLLECTION_CHECK_STATES) runCollectionChecks.inc({ state }, 0);

module.exports = {
  register,
  COLLECTION_CHECK_STATES,
  COLLECTION_FILE_KINDS,
  collectionCheckState,
  collectionCheckFiles,
  runCollectionChecks,
  AUDIT_TRAIL_STATES,
  auditTrailState,
  auditTrailBreaks,
  auditTrailSeq,
  auditTrailChecked,
  HOST_CHECK_STATES,
  hostCheckReported,
  hostCheckLastRun,
  hostCheckLines,
  hostCheckUnknownDestinations,
  hostSshAttemptsCounted,
  hostSshAttemptsRefused,
  hostSshAddressesBanned,
  HOST_SESSION_LABELS,
  hostSshSessionsReported,
  hostSshSessionsLastRead,
  hostSshSessionOpened,
  httpDurationMiddleware,
  httpDurationMiddlewareFor,
  routeLabel,
  RUN_WORK_KINDS,
  runWork,
  resultsSliceSeconds,
  runResultsBytes,
  runLogLines,
  runLogSeconds,
  runDetailRemoved,
  runDetailWaiting,
  dbCommitSeconds,
  dbSynchronous,
  dbMemoryBytes,
  dbTempStore,
  dbCheckpointSeconds,
  dbAnalyzeSeconds,
  dbOptimizeRuns,
  dbWalFrames,
  dbWalFramesNotCopied,
  dbCheckpointThread,
  dbWalBytes,
  dbStatementSeconds,
  dbSlowStatements,
  runDatafileReads,
  timeRunWork,
  runWorkClock,
  runsTotal,
  runsByEndpoint,
  queueDepth,
  activeRuns,
  companyRunsRunning,
  companyRunsQueued,
  companyRunsFinished,
  companyRunRequests,
  KEPT_POD_STATES,
  KEPT_POD_RUNS,
  keptPodsByState,
  keptPodRuns,
  keptPodsStopped,
  RUN_POD_OUTCOMES,
  runPodStart,
  runPodsEnded,
  RUN_STEPS,
  runStepSeconds,
  loginAttempts,
  smtpSends
};
