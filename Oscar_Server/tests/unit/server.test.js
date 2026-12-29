// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * server.test.js — unit tests for src/server.js.
 *
 * server.js is architecturally different from every other module tested in
 * this project: requiring it has real side effects — it validates required
 * env vars (process.exit(1) on failure), generates/persists a JWT secret,
 * wires queue event listeners, runs startup reconciliation, starts the
 * database's checkpoint thread, and — critically — calls a real
 * app.listen(PORT) that binds an OS port (PORT=0: a free one). This file
 * requires src/server.js three times (loadServer() below: as the tests run
 * it, then for production, then behind a cluster's router) — every test
 * exercises the exported Express `app` via supertest, which wraps the app
 * object directly and does not depend on the real listening port at all.
 *
 * What the three loads started is ended when the file ends (the last
 * afterAll): their listeners are closed and their checkpoint threads
 * stopped. Before that this file, run alone, gave its results and never
 * returned: a listener keeps Jest's process, and so does a checkpoint thread.
 *
 * Deliberately OUT OF SCOPE (documented, not forced — see CHANGELOG):
 *  - The missing-required-env-var process.exit(1) path (line ~40) — cannot
 *    be exercised without either mocking process.exit (fragile/dangerous)
 *    or spawning a real subprocess (heavyweight); left untested.
 *  - The startup Alertmanager-config-seed hook — gated behind
 *    ALERTMANAGER_CONFIG_PATH, which tests/setup.js does not set, so it
 *    naturally never runs (matches real dev/CI behaviour with that env
 *    var unset).
 *  - Static UI file serving (express.static) — Express's own well-tested
 *    behaviour, not ours. The SPA index.html fallback used to be listed
 *    here too, on the same reasoning; the Express 5 upgrade disproved that
 *    for the fallback's *route pattern*, which is now covered below.
 *  - The global error handler — no non-invasive way to force an unhandled
 *    throw through a real mounted route without modifying source.
 *
 * Real-filesystem note: DATAFILES_DIR and ARTIFACTS_DIR are (like
 * runner.js's ARTIFACTS_DIR) hardcoded to real, non-overridable paths under
 * this repo's data/ folder (itself entirely gitignored). Every file this
 * suite writes there uses a highly distinctive `servertest-` prefix and is
 * removed in a try/finally around each test — never in a bare afterEach —
 * so cleanup happens even if an assertion throws mid-test. The data/ folder
 * itself is made by tests/setup.js, as a server's start makes it: GET /health
 * writes its probe file there, and this file must pass when it is the first
 * to run in a fresh copy (test-setup.test.js).
 */

const path = require('path');
const fs   = require('fs');
const jwt  = require('jsonwebtoken');
const request = require('supertest');
const { randomUUID: uuidv4 } = require('node:crypto');

jest.mock('../../src/worker/access-token');
const { resolveAccessToken } = require('../../src/worker/access-token');

// PORT=0 → the OS picks any free ephemeral port for the one real
// app.listen() call this require triggers. supertest never actually dials
// this port — it wraps the exported `app` object directly — so the only
// requirement is that binding succeeds. A "distinctive" fixed port number
// is NOT safe: CI hit EADDRINUSE on a hand-picked port already bound by
// something else on the runner. 0 is the standard, actually-robust way to
// avoid the entire class of collision, rather than guessing a "safe" number.
process.env.PORT = '0';

// The server is loaded through loadServer() (tests/helpers/loaded-server.js),
// here and after each jest.resetModules() below: it keeps each load with the
// db.js loaded with it, for the last afterAll of this file to close them.
const { loadServer, closeLoadedServers } = require('../helpers/loaded-server');

const app = loadServer();
const { run } = require('../../src/db/db');
const { encryptToFile } = require('../../src/utils/at-rest');
const runSecrets = require('../../src/utils/runSecrets');

const DATAFILES_DIR = path.resolve(__dirname, '../../data/datafiles');
const ARTIFACTS_DIR = path.resolve(__dirname, '../../data/artifacts');

// server.js overwrites process.env.JWT_SECRET at require-time (generates +
// persists one to the DB if none existed). Sign test tokens against
// whatever value it ended up with — NOT any value set before the require.
const JWT_SECRET = process.env.JWT_SECRET;

function makeToken(role, uid, companyId) {
  return jwt.sign({ sub: uid, email: `${role}@server-test.com`, companyId, role, jti: uuidv4() }, JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' });
}

// The user's role is the one its token will carry (sessionUser checks it).
function seedCompanyUser(role = 'company_user') {
  const companyId = uuidv4();
  const userId = uuidv4();
  const slug = `servertest-${companyId.slice(0, 8)}`;
  run(`INSERT INTO companies (id, name, slug) VALUES (?, ?, ?)`, [companyId, 'Server Test Co', slug]);
  run(`INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, 'x', ?)`,
    [userId, companyId, `tester@server-test.com-${userId.slice(0, 8)}`, role]);
  return { companyId, userId, slug };
}

// ── /health ────────────────────────────────────────────────────────────────
describe('GET /health', () => {
  test('200 with all checks ok against the real (test) DB', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.body.checks.database.ok).toBe(true);
    expect(res.body.checks.data_dir.ok).toBe(true);
    expect(res.body.checks.process.node_version).toBe(process.version);
    expect(res.body.checks.queue).toBeTruthy();
    expect(res.body.server_version).toBeTruthy();
  });
});

// The two disk checks are kept a few seconds (utils/healthChecks.js): a burst
// of calls does not write a file each, and a failed check says a code only.
describe('GET /health — the disk checks', () => {
  const { forgetDiskChecks } = require('../../src/utils/healthChecks');
  const probeWrites = spy => spy.mock.calls.filter(([file]) => String(file).endsWith('.health-check')).length;

  afterEach(() => { jest.restoreAllMocks(); forgetDiskChecks(); });

  test('five calls in a row write the probe file once', async () => {
    forgetDiskChecks();
    const spy = jest.spyOn(fs, 'writeFileSync');
    for (let i = 0; i < 5; i++) {
      const res = await request(app).get('/health');
      expect(res.status).toBe(200);
      expect(res.body.checks.data_dir).toEqual({ ok: true, status: 'writable' });
    }
    expect(probeWrites(spy)).toBe(1);
  });

  test('a data folder that cannot be written: 503 with the code, never the path', async () => {
    forgetDiskChecks();
    const real = fs.writeFileSync;
    jest.spyOn(fs, 'writeFileSync').mockImplementation((file, ...rest) => {
      if (String(file).endsWith('.health-check')) {
        throw Object.assign(new Error(`EACCES: permission denied, open '${file}'`), { code: 'EACCES' });
      }
      return real(file, ...rest);
    });
    const res = await request(app).get('/health');
    expect(res.status).toBe(503);
    expect(res.body.status).toBe('degraded');
    expect(res.body.checks.data_dir).toEqual({ ok: false, status: 'error', error: 'EACCES' });
    expect(res.text).not.toContain('.health-check');
    expect(res.text).not.toContain('permission denied');
  });

  test('the answer carries the rate limit of the route', async () => {
    const res = await request(app).get('/health');
    expect(res.headers['ratelimit-limit']).toBe('300');
  });
});

// ── CORS fail-closed (tracker S7-cors) ───────────────────────────────────────
// The test env leaves ALLOWED_ORIGINS unset, so the app is built fail-closed.
// A cross-origin request must NOT get its origin reflected (the old behaviour
// was origin: true + credentials, which reflected any site).
// #725: a body the JSON parser refuses was answered 500 with no reason.
describe('request bodies the JSON parser refuses', () => {
  test('"null" and broken JSON: 400 with the reason, not 500', async () => {
    for (const body of ['null', '{"scenarios": [', 'not json']) {
      const res = await request(app).post('/v1/auth/login')
        .set('Content-Type', 'application/json').send(body);
      expect(res.status).toBe(400);
      expect(res.body.detail).toBe('The request body is not valid JSON.');
    }
  });

  // #1371: 1 MB for every route; the reason names the limit that applied.
  test('a body over 1 MB on a route: 413 with the reason', async () => {
    const res = await request(app).post('/v1/auth/login')
      .set('Content-Type', 'application/json').send(JSON.stringify({ x: 'a'.repeat(1024 * 1024 + 10) }));
    expect(res.status).toBe(413);
    expect(res.body.detail).toBe('The request body is larger than 1 MB.');
  });

  test('a body just under 1 MB is read', async () => {
    const res = await request(app).post('/v1/auth/login')
      .set('Content-Type', 'application/json').send(JSON.stringify({ x: 'a'.repeat(900 * 1024) }));
    expect(res.status).toBe(400);
    expect(res.body.detail).not.toMatch(/larger than/);
  });

  // The data file save reads its body after its authorisation: a caller
  // who is not signed in is told so, whatever it sends, and nothing is parsed.
  // With a real client on a real port: supertest closes its server as soon as
  // an answer comes, which resets a request still being sent. With the 2 MB
  // body that failed this test about one run in three on Windows.
  test('the data file save, not signed in: 401 for broken JSON and for a body of 2 MB', async () => {
    const listener = app.listen(0, '127.0.0.1');
    await new Promise(resolve => listener.once('listening', resolve));
    try {
      const { port } = listener.address();
      for (const body of ['not json', JSON.stringify({ x: 'a'.repeat(2 * 1024 * 1024) })]) {
        const res = await fetch(`http://127.0.0.1:${port}/v1/company/datafile/json`,
          { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body });
        expect(res.status).toBe(401);
        await res.arrayBuffer();
      }
    } finally {
      await new Promise(resolve => listener.close(resolve));
    }
  });
});

describe('the content security policy (#1423)', () => {
  test('refuses every inline script: script-src is the server alone', async () => {
    const res = await request(app).get('/index.html');
    const policy = Object.fromEntries(String(res.headers['content-security-policy']).split(';')
      .map(d => d.trim().split(/\s+/)).map(([name, ...values]) => [name, values]));
    expect(policy['script-src']).toEqual(["'self'"]);
    expect(policy['script-src-attr']).toEqual(["'none'"]);
    expect(policy['object-src']).toEqual(["'none'"]);
    expect(policy['frame-ancestors']).toEqual(["'none'"]);
    // Styles keep 'unsafe-inline': the pages hold style attributes.
    expect(policy['style-src']).toEqual(["'self'", "'unsafe-inline'"]);
  });
});

describe('CORS', () => {
  test('an arbitrary Origin is not reflected when no allowlist is configured', async () => {
    const res = await request(app).get('/health').set('Origin', 'https://evil.example');
    expect(res.status).toBe(200);                                   // same-origin app still answers
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
    expect(res.headers['access-control-allow-credentials']).toBeUndefined();
  });

  test('a preflight from an arbitrary origin is not granted', async () => {
    const res = await request(app).options('/v1/runs')
      .set('Origin', 'https://evil.example')
      .set('Access-Control-Request-Method', 'POST');
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });
});

// ── /metrics ───────────────────────────────────────────────────────────────
describe('GET /metrics', () => {
  test('200 with Prometheus exposition text', async () => {
    const res = await request(app).get('/metrics');
    expect(res.status).toBe(200);
    expect(res.text).toEqual(expect.any(String));
    expect(res.text.length).toBeGreaterThan(0);
    // #1013: the machine and the runs' processes follow the registry's own.
    expect(res.text).toContain('oscar_node_process_cpu_seconds_total');
    expect(res.text).toMatch(/\noscar_host_cpus \d+\n/);
    expect(res.text).toMatch(/\noscar_run_processes \d+\n/);
  });

  // #1129: in isolated mode the runner container's figures follow, asked of the agent.
  describe('the runner container (RUN_ISOLATION=isolated)', () => {
    const { createAgent } = require('../../src/runner-agent/agent');
    const runnerMetrics = require('../../src/utils/runnerMetrics');
    const TOKEN = 'r'.repeat(40);
    const NAMES = ['RUN_ISOLATION', 'RUN_AGENT_TOKEN', 'RUN_AGENT_PORT', 'RUN_AGENT_HOST'];
    const saved = Object.fromEntries(NAMES.map((name) => [name, process.env[name]]));
    let agent;

    beforeAll(async () => {
      const figures = () => ({ processes: 4, residentBytes: 1_000_000_000, memoryBytes: 3_000_000_000, memoryLimitBytes: 6_442_450_944 });
      agent = createAgent({ token: TOKEN, workspacesDir: require('node:os').tmpdir(), log: {}, figures });
      await new Promise((resolve) => agent.listen(0, '127.0.0.1', resolve));
    });
    beforeEach(() => runnerMetrics.forget());
    afterEach(() => {
      for (const name of NAMES) {
        if (saved[name] === undefined) delete process.env[name]; else process.env[name] = saved[name];
      }
      runnerMetrics.forget();
    });
    afterAll(() => new Promise((resolve) => agent.close(resolve)));

    const isolated = (port) => Object.assign(process.env, { RUN_ISOLATION: 'isolated', RUN_AGENT_TOKEN: TOKEN, RUN_AGENT_PORT: String(port), RUN_AGENT_HOST: '127.0.0.1' });

    test('its four figures are written after the machine\'s, as the agent answers them', async () => {
      isolated(agent.address().port);
      const res = await request(app).get('/metrics');
      expect(res.status).toBe(200);
      expect(res.text).toContain('\noscar_runner_processes 4\n');
      expect(res.text).toContain('\noscar_runner_processes_resident_memory_bytes 1000000000\n');
      expect(res.text).toContain('\noscar_runner_memory_bytes 3000000000\n');
      expect(res.text).toContain('\noscar_runner_memory_limit_bytes 6442450944\n');
      expect(res.text.indexOf('oscar_runner_processes')).toBeGreaterThan(res.text.indexOf('oscar_run_processes '));
      expect(res.text.endsWith('\n')).toBe(true);
    });

    test('in any other mode nothing of the runner is written', async () => {
      delete process.env.RUN_ISOLATION;
      const res = await request(app).get('/metrics');
      expect(res.status).toBe(200);
      expect(res.text).not.toContain('oscar_runner_');
      expect(res.text).toMatch(/\noscar_run_processes \d+\n/);
    });

    test('a runner that does not answer gives no line, and the rest is written', async () => {
      const gone = require('node:net').createServer();
      await new Promise((resolve) => gone.listen(0, '127.0.0.1', resolve));
      const { port } = gone.address();
      await new Promise((resolve) => gone.close(resolve));
      isolated(port);
      const res = await request(app).get('/metrics');
      expect(res.status).toBe(200);
      expect(res.text).not.toContain('oscar_runner_');
      expect(res.text).toMatch(/\noscar_host_cpus \d+\n/);
    });

    test('a wrong token gives no line either', async () => {
      isolated(agent.address().port);
      process.env.RUN_AGENT_TOKEN = 'w'.repeat(40);
      const res = await request(app).get('/metrics');
      expect(res.status).toBe(200);
      expect(res.text).not.toContain('oscar_runner_');
    });
  });

  test('#1224: the database connection\'s synchronous mode is written, NORMAL (1) by default', async () => {
    const res = await request(app).get('/metrics');
    expect(res.status).toBe(200);
    expect(res.text).toMatch(/\noscar_db_synchronous 1\n/);
  });

  test('#1237: the page cache, memory map and temporary storage the connection uses', async () => {
    const res = await request(app).get('/metrics');
    expect(res.status).toBe(200);
    expect(res.text).toMatch(/\noscar_db_memory_bytes\{use="cache"\} 67108864\n/);
    expect(res.text).toMatch(/\noscar_db_memory_bytes\{use="mmap"\} 268435456\n/);
    expect(res.text).toMatch(/\noscar_db_temp_store 2\n/);
  });

  test('#1238: the statistics\' metrics are written', async () => {
    const res = await request(app).get('/metrics');
    expect(res.status).toBe(200);
    for (const name of ['oscar_db_analyze_seconds', 'oscar_db_optimize_runs_total']) {
      expect(res.text).toContain(`# TYPE ${name} `);
    }
  });

  test('#1230: the checkpoint thread\'s metrics are written', async () => {
    const res = await request(app).get('/metrics');
    expect(res.status).toBe(200);
    for (const name of ['oscar_db_checkpoint_seconds', 'oscar_db_wal_frames', 'oscar_db_wal_frames_not_copied', 'oscar_db_checkpoint_thread', 'oscar_db_wal_bytes']) {
      expect(res.text).toContain(`# TYPE ${name} `);
    }
  });

  test('#1234: the server times the database helpers\' statements', async () => {
    const res = await request(app).get('/metrics');
    expect(res.status).toBe(200);
    expect(res.text).toContain('# TYPE oscar_db_slow_statements_total counter');
    // The statements the requests above ran are counted.
    const count = /\noscar_db_statement_seconds_count (\d+)/.exec(res.text);
    expect(Number(count?.[1])).toBeGreaterThan(0);
  });

  test('#1005: ?source=simulator answers the simulator gauges in Prometheus text; another source is 404', async () => {
    require('../../src/services/simulatorMetrics').forgetCache();
    const res = await request(app).get('/metrics?source=simulator');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/plain; version=0\.0\.4/);
    // No simulator is set up in this test database.
    expect(res.text).toContain('oscar_simulator_configured 0');
    expect((await request(app).get('/metrics?source=elsewhere')).status).toBe(404);
  });

  // nginx refuses /metrics; another spelling of it must not reach the text.
  test.each(['/METRICS', '/Metrics', '/metrics/'])('%s is 404', async (p) => {
    const res = await request(app).get(p);
    expect(res.status).toBe(404);
    expect(res.text).not.toContain('oscar_');
  });
});

// ── /json_validator/datafile.schema.json ─────────────────────────────────────
describe('GET /json_validator/datafile.schema.json', () => {
  test('404 when the schema file is not present under COLLECTION_PATH', async () => {
    // tests/setup.js's dummy COLLECTION_PATH has no json_validator/ subfolder.
    const res = await request(app).get('/json_validator/datafile.schema.json');
    expect(res.status).toBe(404);
  });

  test('200 + the file content when it exists', async () => {
    const schemaDir = path.join(process.env.COLLECTION_PATH, 'json_validator');
    const schemaFile = path.join(schemaDir, 'datafile.schema.json');
    fs.mkdirSync(schemaDir, { recursive: true });
    fs.writeFileSync(schemaFile, JSON.stringify({ $schema: 'http://json-schema.org/draft-07/schema#' }));
    try {
      const res = await request(app).get('/json_validator/datafile.schema.json');
      expect(res.status).toBe(200);
      expect(res.body.$schema).toContain('json-schema.org');
    } finally {
      fs.rmSync(schemaFile, { force: true });
    }
  });
});

// ── /data/:filename ────────────────────────────────────────────────────────
describe('GET /data/:filename', () => {
  test('400 on a filename that does not match {slug}-datafile.json', async () => {
    // A single-segment filename that reaches the route but fails
    // SAFE_DATAFILE_RE ('.' is not in [a-z0-9], the required first char).
    // (A literal "../" in the URL is normalized away by Express's own
    // routing before this route ever sees it — not this guard's job to
    // catch, so not what this test is for.)
    const res = await request(app).get('/data/..-datafile.json').set('X-Forwarded-For', '1.2.3.4');
    expect(res.status).toBe(400);
  });

  test('404 when no company has that slug', async () => {
    const res = await request(app).get('/data/no-such-company-xyz-datafile.json').set('X-Forwarded-For', '1.2.3.4');
    expect(res.status).toBe(404);
  });

  test('404, as for an unknown slug, for a non-loopback request with no session', async () => {
    const { slug } = seedCompanyUser();
    // X-Forwarded-For makes isLoopbackBrunoCall() false, forcing the auth branch.
    const res = await request(app).get(`/data/${slug}-datafile.json`).set('X-Forwarded-For', '1.2.3.4');
    expect(res.status).toBe(404);
  });

  test("404, as for an unknown slug, when the session belongs to a different company", async () => {
    const { slug } = seedCompanyUser();
    const other = seedCompanyUser();
    const token = makeToken('company_user', other.userId, other.companyId);
    const res = await request(app).get(`/data/${slug}-datafile.json`)
      .set('X-Forwarded-For', '1.2.3.4')
      .set('Cookie', `oscar_session=${token}`);
    expect(res.status).toBe(404);
  });

  test('200 + decrypted content for a Test Manager of the owning company', async () => {
    const { companyId, userId, slug } = seedCompanyUser('test_manager');
    const token = makeToken('test_manager', userId, companyId);
    fs.mkdirSync(DATAFILES_DIR, { recursive: true });
    const filePath = path.join(DATAFILES_DIR, `${slug}-datafile.json`);
    const plaintext = Buffer.from(JSON.stringify({ scenarios: [] }));
    encryptToFile(plaintext, filePath);
    try {
      const res = await request(app).get(`/data/${slug}-datafile.json`)
        .set('X-Forwarded-For', '1.2.3.4')
        .set('Cookie', `oscar_session=${token}`);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ scenarios: [] });
    } finally {
      fs.rmSync(filePath, { force: true });
    }
  });

  // #1312: only a call carrying a run's own secret is a moment of that run.
  test('a session\'s read that names a run in progress is not that run\'s first call', async () => {
    const runTimeline = require('../../src/worker/runTimeline');
    const { companyId, userId, slug } = seedCompanyUser('test_manager');
    fs.mkdirSync(DATAFILES_DIR, { recursive: true });
    const filePath = path.join(DATAFILES_DIR, `${slug}-datafile.json`);
    encryptToFile(Buffer.from(JSON.stringify({ scenarios: [] })), filePath);
    const runId = uuidv4();
    runTimeline.begin(runId);
    runTimeline.mark(runId, 'launched');
    try {
      const res = await request(app).get(`/data/${slug}-datafile.json`)
        .set('X-Forwarded-For', '1.2.3.4')
        .set('X-OSCAR-Run-Id', runId)
        .set('Cookie', `oscar_session=${makeToken('test_manager', userId, companyId)}`);
      expect(res.status).toBe(200);
      expect(runTimeline.stepsOf(runId).steps.map((s) => s.step)).toEqual(['prepare']);
    } finally {
      runTimeline.drop(runId);
      fs.rmSync(filePath, { force: true });
    }
  });

  // v1.11.197: this returned the whole unfiltered file — every tester's private
  // scenarios included — to any tester of the company, undoing the filtered
  // view GET /v1/company/datafile gives them. It used to be this test's 200.
  test('404 for a tester of the owning company — they get their filtered view from /v1/company/datafile', async () => {
    const { companyId, userId, slug } = seedCompanyUser();
    fs.mkdirSync(DATAFILES_DIR, { recursive: true });
    const filePath = path.join(DATAFILES_DIR, `${slug}-datafile.json`);
    encryptToFile(Buffer.from(JSON.stringify({ scenarios: [{ code: 'SOMEONE_ELSES_PRIVATE' }] })), filePath);
    try {
      for (const auth of [['Cookie', `oscar_session=${makeToken('company_user', userId, companyId)}`],
                          ['Authorization', `Bearer ${makeToken('company_user', userId, companyId)}`]]) {
        const res = await request(app).get(`/data/${slug}-datafile.json`)
          .set('X-Forwarded-For', '1.2.3.4')
          .set(...auth);
        expect(res.status).toBe(404);
        expect(res.text).not.toContain('SOMEONE_ELSES_PRIVATE');
      }
    } finally {
      fs.rmSync(filePath, { force: true });
    }
  });

  // S8-loopback (v1.11.210): coming from 127.0.0.1 is no longer enough. A run's
  // secret, bound to the run's company, is what the Bruno subprocess carries.
  test('404 for a loopback call with no run secret and no session (the old bypass is gone)', async () => {
    const { slug } = seedCompanyUser();
    fs.mkdirSync(DATAFILES_DIR, { recursive: true });
    const filePath = path.join(DATAFILES_DIR, `${slug}-datafile.json`);
    encryptToFile(Buffer.from(JSON.stringify({ scenarios: ['secret-only'] })), filePath);
    try {
      const res = await request(app).get(`/data/${slug}-datafile.json`);
      expect(res.status).toBe(404);
      expect(res.text).not.toContain('secret-only');
    } finally {
      fs.rmSync(filePath, { force: true });
    }
  });

  test('200 for a run of the owning company carrying its secret', async () => {
    const { companyId, slug } = seedCompanyUser();
    const runId = uuidv4();
    const secret = runSecrets.issue(runId, companyId);
    fs.mkdirSync(DATAFILES_DIR, { recursive: true });
    const filePath = path.join(DATAFILES_DIR, `${slug}-datafile.json`);
    encryptToFile(Buffer.from(JSON.stringify({ scenarios: ['run-ok'] })), filePath);
    try {
      const res = await request(app).get(`/data/${slug}-datafile.json`)
        .set('X-OSCAR-Run-Id', runId)
        .set('X-OSCAR-Run-Secret', secret);
      expect(res.status).toBe(200);
      expect(res.body.scenarios).toContain('run-ok');
    } finally {
      runSecrets.revoke(runId);
      fs.rmSync(filePath, { force: true });
    }
  });

  // A run's secret counts only when sent from this machine, directly: through
  // the reverse proxy (a forwarding header), it is no secret.
  test.each(['X-Forwarded-For', 'Forwarded', 'X-Real-IP'])('a run secret sent with %s is not taken (no file)', async (header) => {
    const { companyId, slug } = seedCompanyUser();
    const runId = uuidv4();
    const secret = runSecrets.issue(runId, companyId);
    fs.mkdirSync(DATAFILES_DIR, { recursive: true });
    const filePath = path.join(DATAFILES_DIR, `${slug}-datafile.json`);
    encryptToFile(Buffer.from(JSON.stringify({ scenarios: ['run-ok'] })), filePath);
    try {
      const res = await request(app).get(`/data/${slug}-datafile.json`)
        .set('X-OSCAR-Run-Id', runId)
        .set('X-OSCAR-Run-Secret', secret)
        .set(header, header === 'Forwarded' ? 'for=203.0.113.7' : '203.0.113.7');
      expect(res.status).not.toBe(200);
      expect(JSON.stringify(res.body || {})).not.toContain('run-ok');
    } finally {
      runSecrets.revoke(runId);
      fs.rmSync(filePath, { force: true });
    }
  });

  // #619: the run's copy carries the Test Framework's warnings; a Test
  // Manager's download stays the stored file.
  test('a run gets the framework warnings in its copy; a Test Manager the stored file', async () => {
    const { companyId, userId, slug } = seedCompanyUser();
    const { colEncrypt } = require('../../src/db/db');
    run('INSERT INTO test_frameworks (id, company_id, config) VALUES (?, ?, ?)',
      [uuidv4(), companyId, colEncrypt(JSON.stringify({ salesFlows: ['SALE'], returnModels: ['SEPARATE'] }))]);
    run("UPDATE users SET role = 'test_manager' WHERE id = ?", [userId]);
    const stored = JSON.stringify({ scenarios: [
      { code: 'RET_COMBINED', offerSearchCriteria: { returnOffsetDays: 2, returnModel: 'COMBINED' } },
      { code: 'RET_SEPARATE', offerSearchCriteria: { returnOffsetDays: 2 } },
      null,
    ] });
    const runId = uuidv4();
    const secret = runSecrets.issue(runId, companyId);
    fs.mkdirSync(DATAFILES_DIR, { recursive: true });
    const filePath = path.join(DATAFILES_DIR, `${slug}-datafile.json`);
    encryptToFile(Buffer.from(stored), filePath);
    try {
      const forRun = await request(app).get(`/data/${slug}-datafile.json`)
        .set('X-OSCAR-Run-Id', runId)
        .set('X-OSCAR-Run-Secret', secret);
      expect(forRun.status).toBe(200);
      expect(forRun.body.scenarios[0].__featureNotDeclaredWarnings).toEqual(['returnModel']);
      expect(forRun.body.scenarios[1].__featureNotDeclaredWarnings).toBeUndefined();

      const forTm = await request(app).get(`/data/${slug}-datafile.json`)
        .set('X-Forwarded-For', '1.2.3.4')
        .set('Cookie', `oscar_session=${makeToken('test_manager', userId, companyId)}`);
      expect(forTm.status).toBe(200);
      expect(forTm.text).toBe(stored);
    } finally {
      runSecrets.revoke(runId);
      fs.rmSync(filePath, { force: true });
    }
  });

  // The run's copy adds the framework's values: one holding "{{" is not served.
  test('a run copy holding "{{" from the framework is not served', async () => {
    const { companyId, slug } = seedCompanyUser();
    const { colEncrypt } = require('../../src/db/db');
    run('INSERT INTO test_frameworks (id, company_id, config) VALUES (?, ?, ?)',
      [uuidv4(), companyId, colEncrypt(JSON.stringify({ products: [{ code: '{{access_token}}' }] }))]);
    const stored = JSON.stringify({ scenarios: [{ code: 'A', offerOptionDiscovery: true }] });
    const runId = uuidv4();
    const secret = runSecrets.issue(runId, companyId);
    fs.mkdirSync(DATAFILES_DIR, { recursive: true });
    const filePath = path.join(DATAFILES_DIR, `${slug}-datafile.json`);
    encryptToFile(Buffer.from(stored), filePath);
    try {
      const forRun = await request(app).get(`/data/${slug}-datafile.json`)
        .set('X-OSCAR-Run-Id', runId)
        .set('X-OSCAR-Run-Secret', secret);
      expect(forRun.status).toBe(409);
      expect(forRun.text).not.toContain('access_token');
    } finally {
      runSecrets.revoke(runId);
      fs.rmSync(filePath, { force: true });
    }
  });

  // #785: a scenario naming no OSDM version runs with the Test Framework's;
  // one naming its own keeps it; the stored file is not changed.
  test('a run\'s copy gives the framework\'s OSDM version to the scenarios naming none', async () => {
    const { companyId, slug } = seedCompanyUser();
    const { colEncrypt } = require('../../src/db/db');
    run('INSERT INTO test_frameworks (id, company_id, config) VALUES (?, ?, ?)',
      [uuidv4(), companyId, colEncrypt(JSON.stringify({ osdmVersion: '3.0.5' }))]);
    const stored = JSON.stringify({ scenarios: [{ code: 'A' }, { code: 'B', osdmVersion: '3.8.0' }, { code: 'C', osdmVersion: '' }] });
    const runId = uuidv4();
    const secret = runSecrets.issue(runId, companyId);
    fs.mkdirSync(DATAFILES_DIR, { recursive: true });
    const filePath = path.join(DATAFILES_DIR, `${slug}-datafile.json`);
    encryptToFile(Buffer.from(stored), filePath);
    try {
      const forRun = await request(app).get(`/data/${slug}-datafile.json`)
        .set('X-OSCAR-Run-Id', runId)
        .set('X-OSCAR-Run-Secret', secret);
      expect(forRun.body.scenarios.map((s) => s.osdmVersion)).toEqual(['3.0.5', '3.8.0', '3.0.5']);
    } finally {
      runSecrets.revoke(runId);
      fs.rmSync(filePath, { force: true });
    }
  });

  // #1643: and, where the framework says the tags of a through ticket are sent
  // back at booking, that answer for the scenarios that expect a tag and say
  // nothing themselves. It is the only thing this copy adds.
  test('a run\'s copy tells the scenarios expecting a through-ticket tag to send the tags back, where the framework says so', async () => {
    const { companyId, slug } = seedCompanyUser();
    const { colEncrypt } = require('../../src/db/db');
    const frameworkId = uuidv4();
    // A seat map declared: without one, every copy marks the coach layouts as not declared (#1117).
    const framework = {
      osdmVersion: '3.8', salesFlows: ['SALE'], placeSelection: { seatMap: true, supportedModes: ['PLACE_SELECTION'] },
      throughTicketRegimes: ['EU_PRR', 'RESPLUS'], throughTicketTagsAtBooking: true,
    };
    run('INSERT INTO test_frameworks (id, company_id, config) VALUES (?, ?, ?)', [frameworkId, companyId, colEncrypt(JSON.stringify(framework))]);
    const scenarios = [
      { code: 'A', osdmVersion: '3.8', throughTicketTags: ['RESPLUS'] },
      { code: 'B', osdmVersion: '3.8', throughTicketTags: ['RESPLUS'], sendThroughTicketTags: false },
      { code: 'C', osdmVersion: '3.8', regulatoryConditions: ['EU_PRR'] },
    ];
    const runId = uuidv4();
    const secret = runSecrets.issue(runId, companyId);
    fs.mkdirSync(DATAFILES_DIR, { recursive: true });
    const filePath = path.join(DATAFILES_DIR, `${slug}-datafile.json`);
    encryptToFile(Buffer.from(JSON.stringify({ scenarios })), filePath);
    const forRun = () => request(app).get(`/data/${slug}-datafile.json`).set('X-OSCAR-Run-Id', runId).set('X-OSCAR-Run-Secret', secret);
    try {
      const copy = (await forRun()).body;
      expect(copy.scenarios.map((s) => s.sendThroughTicketTags)).toEqual([true, false, undefined]);
      // Nothing else of the scenarios differs from the stored file.
      expect(copy.scenarios.map(({ sendThroughTicketTags, ...rest }) => rest)).toEqual(scenarios.map(({ sendThroughTicketTags, ...rest }) => rest));
      // With the switch off, nothing is to be added: the run gets the stored file as it is.
      run('UPDATE test_frameworks SET config = ?, updated_at = ? WHERE id = ?',
        [colEncrypt(JSON.stringify({ ...framework, throughTicketTagsAtBooking: false })), '2027-01-01 00:00:00', frameworkId]);
      expect((await forRun()).body.scenarios).toEqual(scenarios);
    } finally {
      runSecrets.revoke(runId);
      fs.rmSync(filePath, { force: true });
    }
  });

  // #793: and the framework's form for a mandatory reservation without a seat choice.
  test('a run\'s copy gives the framework\'s mandatory reservation form to the scenarios naming none', async () => {
    const { companyId, slug } = seedCompanyUser();
    const { colEncrypt } = require('../../src/db/db');
    run('INSERT INTO test_frameworks (id, company_id, config) VALUES (?, ?, ?)',
      [uuidv4(), companyId, colEncrypt(JSON.stringify({ mandatoryReservationForm: 'NONE' }))]);
    const stored = JSON.stringify({ scenarios: [{ code: 'A' }, { code: 'B', mandatoryReservationForm: 'PLACE_SELECTION' }] });
    const runId = uuidv4();
    const secret = runSecrets.issue(runId, companyId);
    fs.mkdirSync(DATAFILES_DIR, { recursive: true });
    const filePath = path.join(DATAFILES_DIR, `${slug}-datafile.json`);
    encryptToFile(Buffer.from(stored), filePath);
    try {
      const forRun = await request(app).get(`/data/${slug}-datafile.json`)
        .set('X-OSCAR-Run-Id', runId)
        .set('X-OSCAR-Run-Secret', secret);
      expect(forRun.body.scenarios.map((s) => s.mandatoryReservationForm)).toEqual(['NONE', 'PLACE_SELECTION']);
    } finally {
      runSecrets.revoke(runId);
      fs.rmSync(filePath, { force: true });
    }
  });

  // #809: and no passenger update where the framework says there is none, with its warning.
  test('a run\'s copy turns the passenger update off when the framework declares none, and warns', async () => {
    const { companyId, slug } = seedCompanyUser();
    const { colEncrypt } = require('../../src/db/db');
    run('INSERT INTO test_frameworks (id, company_id, config) VALUES (?, ?, ?)',
      [uuidv4(), companyId, colEncrypt(JSON.stringify({ passengerUpdate: false }))]);
    const stored = JSON.stringify({ scenarios: [{ code: 'A' }, { code: 'B', salesFlowActions: { patchPassengers: false } }] });
    const runId = uuidv4();
    const secret = runSecrets.issue(runId, companyId);
    fs.mkdirSync(DATAFILES_DIR, { recursive: true });
    const filePath = path.join(DATAFILES_DIR, `${slug}-datafile.json`);
    encryptToFile(Buffer.from(stored), filePath);
    try {
      const forRun = await request(app).get(`/data/${slug}-datafile.json`)
        .set('X-OSCAR-Run-Id', runId)
        .set('X-OSCAR-Run-Secret', secret);
      expect(forRun.body.scenarios.map((s) => s.salesFlowActions.patchPassengers)).toEqual([false, false]);
      expect(forRun.body.scenarios[0].__featureNotDeclaredWarnings).toContain('passengerUpdate');
      expect(forRun.body.scenarios[1].__featureNotDeclaredWarnings ?? []).not.toContain('passengerUpdate');
    } finally {
      runSecrets.revoke(runId);
      fs.rmSync(filePath, { force: true });
    }
  });

  // #899: and the invalid purchaser probe in the booking where the purchaser goes only there.
  test('a run\'s copy sends the invalid purchaser probe in the booking when the framework takes no purchaser after it', async () => {
    const { companyId, slug } = seedCompanyUser();
    const { colEncrypt } = require('../../src/db/db');
    run('INSERT INTO test_frameworks (id, company_id, config) VALUES (?, ?, ?)',
      [uuidv4(), companyId, colEncrypt(JSON.stringify({ purchaserAfterBooking: false }))]);
    const stored = JSON.stringify({ scenarios: [{ code: 'A', bookingPurchaserMode: 'invalid' }, { code: 'B', bookingPurchaserMode: 'inline' }] });
    const runId = uuidv4();
    const secret = runSecrets.issue(runId, companyId);
    fs.mkdirSync(DATAFILES_DIR, { recursive: true });
    const filePath = path.join(DATAFILES_DIR, `${slug}-datafile.json`);
    encryptToFile(Buffer.from(stored), filePath);
    try {
      const forRun = await request(app).get(`/data/${slug}-datafile.json`)
        .set('X-OSCAR-Run-Id', runId)
        .set('X-OSCAR-Run-Secret', secret);
      expect(forRun.body.scenarios.map((s) => s.bookingPurchaserMode)).toEqual(['invalid_at_booking', 'inline']);
    } finally {
      runSecrets.revoke(runId);
      fs.rmSync(filePath, { force: true });
    }
  });

  // #1117: and no coach layout read where the framework declares no seat map.
  test.each([
    ['declares no seat map', { placeSelection: { seatMap: false, supportedModes: [] } }, [false, false]],
    ['says nothing of a seat map', { passengerUpdate: true }, [false, false]],
    ['declares a seat map', { placeSelection: { seatMap: true, supportedModes: ['SEATMAP_AT_OFFER'] } }, [undefined, undefined]],
  ])('a run\'s copy marks the coach layouts as not read when the framework %s', async (_label, framework, expected) => {
    const { companyId, slug } = seedCompanyUser();
    const { colEncrypt } = require('../../src/db/db');
    run('INSERT INTO test_frameworks (id, company_id, config) VALUES (?, ?, ?)',
      [uuidv4(), companyId, colEncrypt(JSON.stringify(framework))]);
    const stored = JSON.stringify({ scenarios: [{ code: 'A' }, { code: 'B', placeSelectionMode: 'SEATMAP_AT_OFFER' }] });
    const runId = uuidv4();
    const secret = runSecrets.issue(runId, companyId);
    fs.mkdirSync(DATAFILES_DIR, { recursive: true });
    const filePath = path.join(DATAFILES_DIR, `${slug}-datafile.json`);
    encryptToFile(Buffer.from(stored), filePath);
    try {
      const forRun = await request(app).get(`/data/${slug}-datafile.json`)
        .set('X-OSCAR-Run-Id', runId)
        .set('X-OSCAR-Run-Secret', secret);
      expect(forRun.body.scenarios.map((s) => s.__seatMapDeclared)).toEqual(expected);
    } finally {
      runSecrets.revoke(runId);
      fs.rmSync(filePath, { force: true });
    }
  });

  // #889: and each declared card's reduction rate on the passengers' cards.
  test('a run\'s copy writes the declared reduction rates on the passengers\' cards', async () => {
    const { companyId, slug } = seedCompanyUser();
    const { colEncrypt } = require('../../src/db/db');
    run('INSERT INTO test_frameworks (id, company_id, config) VALUES (?, ?, ?)',
      [uuidv4(), companyId, colEncrypt(JSON.stringify({ reductionCards: [{ code: '1', issuer: 'urn:uic:rics:1154', percent: '25' }] }))]);
    const stored = JSON.stringify({ scenarios: [{ code: 'A' }], passengersList: [{ id: 1, passengers: [{ reference: '00001', reductionCards: ['1'] }] }] });
    const runId = uuidv4();
    const secret = runSecrets.issue(runId, companyId);
    fs.mkdirSync(DATAFILES_DIR, { recursive: true });
    const filePath = path.join(DATAFILES_DIR, `${slug}-datafile.json`);
    encryptToFile(Buffer.from(stored), filePath);
    try {
      const forRun = await request(app).get(`/data/${slug}-datafile.json`)
        .set('X-OSCAR-Run-Id', runId)
        .set('X-OSCAR-Run-Secret', secret);
      expect(forRun.body.passengersList[0].passengers[0].reductionCards).toEqual([{ code: '1', percent: 25 }]);
    } finally {
      runSecrets.revoke(runId);
      fs.rmSync(filePath, { force: true });
    }
  });

  // #717: the run's copy says the days its trip's Test Data trains run.
  test('a run gets its trips\' calendars in its copy; a Test Manager the stored file', async () => {
    const { companyId, userId, slug } = seedCompanyUser();
    const { colEncrypt } = require('../../src/db/db');
    run("INSERT INTO test_resources (id, company_id, resource_type, label, data) VALUES (?, ?, 'TRAIN', 'Weekend R', ?)", [uuidv4(), companyId,
      colEncrypt(JSON.stringify({ originURN: 'urn:uic:stn:7100001', destinationURN: 'urn:uic:stn:7100002', daysOfWeek: ['SAT', 'SUN'],
        services: [{ vehicleNumber: 'R 9', departureTime: '08:00:00', arrivalTime: '09:00:00' }] }))]);
    run("UPDATE users SET role = 'test_manager' WHERE id = ?", [userId]);
    const stored = JSON.stringify({ scenarios: [], tripRequirements: [
      { id: 1, tripType: 'SEARCH', trip: { origin: 'urn:uic:stn:007100001', destination: 'urn:uic:stn:7100002', startDatetime: '%TRIP_DATE%T08:00:00', vehicleNumber: 'R 9' } },
    ] });
    const runId = uuidv4();
    const secret = runSecrets.issue(runId, companyId);
    fs.mkdirSync(DATAFILES_DIR, { recursive: true });
    const filePath = path.join(DATAFILES_DIR, `${slug}-datafile.json`);
    encryptToFile(Buffer.from(stored), filePath);
    try {
      const forRun = await request(app).get(`/data/${slug}-datafile.json`)
        .set('X-OSCAR-Run-Id', runId)
        .set('X-OSCAR-Run-Secret', secret);
      expect(forRun.status).toBe(200);
      expect(forRun.body.tripRequirements[0].__operatingDays).toEqual(['SAT', 'SUN']);
      const forTm = await request(app).get(`/data/${slug}-datafile.json`)
        .set('X-Forwarded-For', '1.2.3.4')
        .set('Cookie', `oscar_session=${makeToken('test_manager', userId, companyId)}`);
      expect(forTm.text).toBe(stored);
    } finally {
      runSecrets.revoke(runId);
      fs.rmSync(filePath, { force: true });
    }
  });

  test('a run gets the stored file when the framework cannot be read', async () => {
    const { companyId, slug } = seedCompanyUser();
    run('INSERT INTO test_frameworks (id, company_id, config) VALUES (?, ?, ?)', [uuidv4(), companyId, 'not json']);
    const stored = JSON.stringify({ scenarios: [{ code: 'RET', offerSearchCriteria: { returnOffsetDays: 2 } }] });
    const runId = uuidv4();
    const secret = runSecrets.issue(runId, companyId);
    fs.mkdirSync(DATAFILES_DIR, { recursive: true });
    const filePath = path.join(DATAFILES_DIR, `${slug}-datafile.json`);
    encryptToFile(Buffer.from(stored), filePath);
    try {
      const res = await request(app).get(`/data/${slug}-datafile.json`)
        .set('X-OSCAR-Run-Id', runId)
        .set('X-OSCAR-Run-Secret', secret);
      expect(res.status).toBe(200);
      expect(res.text).toBe(stored);
    } finally {
      runSecrets.revoke(runId);
      fs.rmSync(filePath, { force: true });
    }
  });

  test("404 when a run's secret is used against another company's datafile (no cross-tenant read)", async () => {
    const victim = seedCompanyUser();                 // the file we try to steal
    const attacker = seedCompanyUser();               // the run we legitimately hold
    const runId = uuidv4();
    const secret = runSecrets.issue(runId, attacker.companyId);
    fs.mkdirSync(DATAFILES_DIR, { recursive: true });
    const filePath = path.join(DATAFILES_DIR, `${victim.slug}-datafile.json`);
    encryptToFile(Buffer.from(JSON.stringify({ scenarios: ['VICTIM_PRIVATE'] })), filePath);
    try {
      const res = await request(app).get(`/data/${victim.slug}-datafile.json`)
        .set('X-OSCAR-Run-Id', runId)
        .set('X-OSCAR-Run-Secret', secret);
      expect(res.status).toBe(404);
      expect(res.text).not.toContain('VICTIM_PRIVATE');
    } finally {
      runSecrets.revoke(runId);
      fs.rmSync(filePath, { force: true });
    }
  });

  test('404 when the run secret is wrong, with no session fallback', async () => {
    const { companyId, slug } = seedCompanyUser();
    const runId = uuidv4();
    runSecrets.issue(runId, companyId);
    fs.mkdirSync(DATAFILES_DIR, { recursive: true });
    const filePath = path.join(DATAFILES_DIR, `${slug}-datafile.json`);
    encryptToFile(Buffer.from(JSON.stringify({ scenarios: [] })), filePath);
    try {
      const res = await request(app).get(`/data/${slug}-datafile.json`)
        .set('X-OSCAR-Run-Id', runId)
        .set('X-OSCAR-Run-Secret', 'deadbeef'.repeat(8));   // 64 hex, wrong value
      expect(res.status).toBe(404);                          // falls through to the session branch
    } finally {
      runSecrets.revoke(runId);
      fs.rmSync(filePath, { force: true });
    }
  });
});

// ── /v1/runs/:runId/refresh-access-token (loopback-only) ──────────────────────
describe('POST /v1/runs/:runId/refresh-access-token', () => {
  test('400 on a malformed runId', async () => {
    const res = await request(app).post('/v1/runs/not-a-uuid/refresh-access-token');
    expect(res.status).toBe(400);
  });

  // S8-loopback (v1.11.210): the run's secret, not the source address.
  test('403 for a caller with no run secret, even with a well-formed runId', async () => {
    const res = await request(app).post(`/v1/runs/${uuidv4()}/refresh-access-token`);
    expect(res.status).toBe(403);
  });

  test('403 when the run secret is wrong', async () => {
    const { companyId, userId } = seedCompanyUser();
    const runId = uuidv4();
    run(`INSERT INTO runs (id, company_id, user_id, status) VALUES (?, ?, ?, 'RUNNING')`, [runId, companyId, userId]);
    runSecrets.issue(runId, companyId);
    try {
      const res = await request(app).post(`/v1/runs/${runId}/refresh-access-token`)
        .set('X-OSCAR-Run-Secret', 'deadbeef'.repeat(8));
      expect(res.status).toBe(403);
    } finally {
      runSecrets.revoke(runId);
    }
  });

  test('403 for the right secret sent through the reverse proxy', async () => {
    const { companyId, userId } = seedCompanyUser();
    const runId = uuidv4();
    run(`INSERT INTO runs (id, company_id, user_id, status) VALUES (?, ?, ?, 'RUNNING')`, [runId, companyId, userId]);
    const secret = runSecrets.issue(runId, companyId);
    try {
      const res = await request(app).post(`/v1/runs/${runId}/refresh-access-token`)
        .set('X-OSCAR-Run-Secret', secret)
        .set('X-Forwarded-For', '203.0.113.7');
      expect(res.status).toBe(403);
    } finally {
      runSecrets.revoke(runId);
    }
  });

  test('404 when the run does not exist, even with a secret issued for that id', async () => {
    const { companyId } = seedCompanyUser();
    const runId = uuidv4();                            // never inserted into runs
    const secret = runSecrets.issue(runId, companyId);
    try {
      const res = await request(app).post(`/v1/runs/${runId}/refresh-access-token`)
        .set('X-OSCAR-Run-Secret', secret);
      expect(res.status).toBe(404);
    } finally {
      runSecrets.revoke(runId);
    }
  });

  test('200 + a fresh token on a real run carrying its secret', async () => {
    const { companyId, userId } = seedCompanyUser();
    const runId = uuidv4();
    run(`INSERT INTO runs (id, company_id, user_id, status) VALUES (?, ?, ?, 'RUNNING')`, [runId, companyId, userId]);
    const secret = runSecrets.issue(runId, companyId);
    resolveAccessToken.mockResolvedValueOnce('fresh-token-xyz');
    try {
      const res = await request(app).post(`/v1/runs/${runId}/refresh-access-token`)
        .set('X-OSCAR-Run-Secret', secret);
      expect(res.status).toBe(200);
      expect(res.body.access_token).toBe('fresh-token-xyz');
      expect(res.body.forced).toBe(false);
      expect(res.body).not.toHaveProperty('expires_in');       // no expiry known (#1327)
      expect(resolveAccessToken).toHaveBeenCalledWith(
        expect.objectContaining({ id: userId }),
        expect.anything(),
        expect.objectContaining({ forceRefresh: false })
      );
    } finally {
      runSecrets.revoke(runId);
    }
  });

  // #1327: a run renews its token before it expires.
  test('the answer says how many seconds the token has left, when known', async () => {
    const { companyId, userId } = seedCompanyUser();
    const runId = uuidv4();
    run(`INSERT INTO runs (id, company_id, user_id, status) VALUES (?, ?, ?, 'RUNNING')`, [runId, companyId, userId]);
    const secret = runSecrets.issue(runId, companyId);
    resolveAccessToken.mockImplementationOnce(async (_row, _log, opts) => {
      opts.onExpiry(new Date(Date.now() + 90 * 1000).toISOString());
      return 'token-with-expiry';
    });
    try {
      const res = await request(app).post(`/v1/runs/${runId}/refresh-access-token`)
        .set('X-OSCAR-Run-Secret', secret);
      expect(res.status).toBe(200);
      expect(res.body.access_token).toBe('token-with-expiry');
      expect(res.body.expires_in).toBeGreaterThanOrEqual(88);
      expect(res.body.expires_in).toBeLessThanOrEqual(90);
    } finally {
      runSecrets.revoke(runId);
    }
  });

  test('?force=1 is threaded through as forceRefresh:true', async () => {
    const { companyId, userId } = seedCompanyUser();
    const runId = uuidv4();
    run(`INSERT INTO runs (id, company_id, user_id, status) VALUES (?, ?, ?, 'RUNNING')`, [runId, companyId, userId]);
    const secret = runSecrets.issue(runId, companyId);
    resolveAccessToken.mockResolvedValueOnce('forced-token');
    try {
      const res = await request(app).post(`/v1/runs/${runId}/refresh-access-token?force=1`)
        .set('X-OSCAR-Run-Secret', secret);
      expect(res.status).toBe(200);
      expect(res.body.forced).toBe(true);
      expect(resolveAccessToken).toHaveBeenCalledWith(
        expect.anything(), expect.anything(), expect.objectContaining({ forceRefresh: true })
      );
    } finally {
      runSecrets.revoke(runId);
    }
  });

  test('502 when resolveAccessToken rejects', async () => {
    const { companyId, userId } = seedCompanyUser();
    const runId = uuidv4();
    run(`INSERT INTO runs (id, company_id, user_id, status) VALUES (?, ?, ?, 'RUNNING')`, [runId, companyId, userId]);
    const secret = runSecrets.issue(runId, companyId);
    resolveAccessToken.mockRejectedValueOnce(new Error('vendor rejected credentials'));
    try {
      const res = await request(app).post(`/v1/runs/${runId}/refresh-access-token`)
        .set('X-OSCAR-Run-Secret', secret);
      expect(res.status).toBe(502);
      expect(res.body.detail).toMatch(/vendor rejected credentials/);
    } finally {
      runSecrets.revoke(runId);
    }
  });
});

// ── /artifacts/:runId/:filename ────────────────────────────────────────────────
describe('GET /artifacts/:runId/:filename', () => {
  test('400 on a malformed runId', async () => {
    const res = await request(app).get('/artifacts/not-a-uuid/report.html');
    expect(res.status).toBe(400);
  });

  test('400 on a filename containing path separators', async () => {
    const res = await request(app).get(`/artifacts/${uuidv4()}/..%2f..%2fetc%2fpasswd`);
    expect([400, 404]).toContain(res.status);
  });

  test('401 with no session', async () => {
    const res = await request(app).get(`/artifacts/${uuidv4()}/report.html`);
    expect(res.status).toBe(401);
  });

  test("404 when the run belongs to a different company (ownership check)", async () => {
    const { companyId, userId } = seedCompanyUser();
    const other = seedCompanyUser();
    const runId = uuidv4();
    run(`INSERT INTO runs (id, company_id, user_id, status) VALUES (?, ?, ?, 'COMPLETED')`, [runId, other.companyId, other.userId]);
    const token = makeToken('company_user', userId, companyId);
    const res = await request(app).get(`/artifacts/${runId}/report.html`).set('Cookie', `oscar_session=${token}`);
    expect(res.status).toBe(404);
  });

  test('404 when the run is owned by the caller but the file is not on disk', async () => {
    const { companyId, userId } = seedCompanyUser();
    const runId = uuidv4();
    run(`INSERT INTO runs (id, company_id, user_id, status) VALUES (?, ?, ?, 'COMPLETED')`, [runId, companyId, userId]);
    const token = makeToken('company_user', userId, companyId);
    const res = await request(app).get(`/artifacts/${runId}/missing.html`).set('Cookie', `oscar_session=${token}`);
    expect(res.status).toBe(404);
  });

  test('200 + decrypted HTML for an owned, on-disk artifact', async () => {
    const { companyId, userId } = seedCompanyUser();
    const runId = uuidv4();
    run(`INSERT INTO runs (id, company_id, user_id, status) VALUES (?, ?, ?, 'COMPLETED')`, [runId, companyId, userId]);
    const token = makeToken('company_user', userId, companyId);

    const runDir = path.join(ARTIFACTS_DIR, runId);
    fs.mkdirSync(runDir, { recursive: true });
    const filePath = path.join(runDir, 'report.html');
    encryptToFile(Buffer.from('<html><body>ok</body></html>'), filePath);

    try {
      const res = await request(app).get(`/artifacts/${runId}/report.html`).set('Cookie', `oscar_session=${token}`);
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toMatch(/text\/html/);
      expect(res.text).toContain('<body>ok</body>');
      // #1466: a document a run wrote is sandboxed, in the policy every page has.
      const policy = res.headers['content-security-policy'];
      expect(policy).toMatch(/(^|; )sandbox$/);
      expect(policy).toMatch(/script-src 'self'/);
    } finally {
      fs.rmSync(runDir, { recursive: true, force: true });
    }
  });

  // #1743: a report file is stored compressed since this version; the files
  // of before are stored as they are and are not converted.
  test('a report stored compressed is answered as the one stored as it is: its bytes, its type, its length', async () => {
    const { storeReportFile } = require('../../src/utils/reportFile');
    const { companyId, userId } = seedCompanyUser();
    const runId = uuidv4();
    run(`INSERT INTO runs (id, company_id, user_id, status) VALUES (?, ?, ?, 'COMPLETED')`, [runId, companyId, userId]);
    const cookie = `oscar_session=${makeToken('company_user', userId, companyId)}`;
    const runDir = path.join(ARTIFACTS_DIR, runId);
    fs.mkdirSync(runDir, { recursive: true });
    const html = Buffer.from(`<html><body>Zürich ✓ ${'<tr><td>a check of a run</td><td>PASS</td></tr>'.repeat(800)}</body></html>`, 'utf8');
    const json = Buffer.from(JSON.stringify({ results: Array.from({ length: 300 }, (_, i) => ({ name: `request ${i}`, status: 'pass' })) }));
    try {
      await storeReportFile(html, path.join(runDir, 'report.html'));
      await storeReportFile(json, path.join(runDir, 'results.json'));
      encryptToFile(html, path.join(runDir, 'report-before.html'));
      encryptToFile(json, path.join(runDir, 'results-before.json'));
      const stored = (name) => fs.readFileSync(path.join(runDir, name));
      expect(['report.html', 'results.json', 'report-before.html'].map((name) => stored(name).subarray(0, 6).toString('latin1'))).toEqual(['OSCARZ', 'OSCARZ', 'OSCAR1']);
      expect(stored('report.html').length).toBeLessThan(html.length / 8);
      const read = (name) => request(app).get(`/artifacts/${runId}/${name}`).set('Cookie', cookie).buffer().parse((answer, done) => {
        const chunks = [];
        answer.on('data', (chunk) => chunks.push(chunk));
        answer.on('end', () => done(null, Buffer.concat(chunks)));
      });
      for (const [name, before, content, type] of [['report.html', 'report-before.html', html, /text\/html/], ['results.json', 'results-before.json', json, /application\/json/]]) {
        const [now, then] = [await read(name), await read(before)];
        expect([now.status, then.status]).toEqual([200, 200]);
        expect(now.body.equals(content)).toBe(true);
        expect(then.body.equals(content)).toBe(true);
        expect(now.headers['content-type']).toMatch(type);
        expect(now.headers['content-type']).toBe(then.headers['content-type']);
        expect(now.headers['content-length']).toBe(String(content.length));
        expect(now.headers['content-security-policy']).toBe(then.headers['content-security-policy']);
      }
    } finally {
      fs.rmSync(runDir, { recursive: true, force: true });
    }
  });

  test('a compressed file that is not the report that was stored is not served: 500, as a file that cannot be read', async () => {
    const zlib = require('node:zlib');
    const atRest = require('../../src/utils/at-rest');
    const { companyId, userId } = seedCompanyUser();
    const runId = uuidv4();
    run(`INSERT INTO runs (id, company_id, user_id, status) VALUES (?, ?, ?, 'COMPLETED')`, [runId, companyId, userId]);
    const cookie = `oscar_session=${makeToken('company_user', userId, companyId)}`;
    const runDir = path.join(ARTIFACTS_DIR, runId);
    fs.mkdirSync(runDir, { recursive: true });
    const html = Buffer.from(`<html>${'<p>a check of a run</p>'.repeat(300)}</html>`);
    try {
      // The size it states is one byte more than the report it holds.
      await atRest.encryptCompressedToFileAsync(zlib.gzipSync(html, { level: 1 }), html.length + 1, path.join(runDir, 'size.html'));
      // Cut on the disk after it was stored.
      await atRest.encryptCompressedToFileAsync(zlib.gzipSync(html, { level: 1 }), html.length, path.join(runDir, 'cut.html'));
      fs.truncateSync(path.join(runDir, 'cut.html'), fs.statSync(path.join(runDir, 'cut.html')).size - 9);
      for (const name of ['size.html', 'cut.html']) {
        const res = await request(app).get(`/artifacts/${runId}/${name}`).set('Cookie', cookie);
        expect(res.status).toBe(500);
        expect(res.text).toBe('Artifact decryption failed');
        expect(res.text).not.toContain('a check of a run');
      }
    } finally {
      fs.rmSync(runDir, { recursive: true, force: true });
    }
  });

  // #1614: a file of a run holds up to 100 MB, and is read as every file of a
  // run is since #1607 (run-file-reads.test.js holds the reader itself).
  test('the file is read off the thread, a part at a time, with the ceiling of a run\'s file: never in one piece', async () => {
    const atRest = require('../../src/utils/at-rest');
    const { MAX_RESULT_BYTES } = require('../../src/utils/runResults');
    const { companyId, userId } = seedCompanyUser();
    const runId = uuidv4();
    run(`INSERT INTO runs (id, company_id, user_id, status) VALUES (?, ?, ?, 'COMPLETED')`, [runId, companyId, userId]);
    const token = makeToken('company_user', userId, companyId);
    const runDir = path.join(ARTIFACTS_DIR, runId);
    fs.mkdirSync(runDir, { recursive: true });
    const filePath = path.join(runDir, 'results.json');
    encryptToFile(Buffer.from('{"kept":true}'), filePath);
    const whole = jest.spyOn(atRest, 'decryptFromFile');
    const sync = jest.spyOn(fs, 'readFileSync');
    // #1743: through the reader of a report file, whose bound is on the
    // report as it was (report-file.test.js holds what it does with it).
    const parts = jest.spyOn(atRest, 'decryptEitherFromFileInParts');
    try {
      const res = await request(app).get(`/artifacts/${runId}/results.json`).set('Cookie', `oscar_session=${token}`);
      expect(res.status).toBe(200);
      expect(res.text).toBe('{"kept":true}');
      expect(parts).toHaveBeenCalledTimes(1);
      expect(parts).toHaveBeenCalledWith(filePath, { maxBytes: MAX_RESULT_BYTES });
      expect(whole).not.toHaveBeenCalled();
      expect(sync.mock.calls.filter(([name]) => name === filePath)).toEqual([]);
    } finally {
      jest.restoreAllMocks();
      fs.rmSync(runDir, { recursive: true, force: true });
    }
  });

  test('a file that holds more than a run\'s file is not read: 500, as a file that cannot be read', async () => {
    const atRest = require('../../src/utils/at-rest');
    const { MAX_RESULT_BYTES } = require('../../src/utils/runResults');
    const { companyId, userId } = seedCompanyUser();
    const runId = uuidv4();
    run(`INSERT INTO runs (id, company_id, user_id, status) VALUES (?, ?, ?, 'COMPLETED')`, [runId, companyId, userId]);
    const token = makeToken('company_user', userId, companyId);
    const runDir = path.join(ARTIFACTS_DIR, runId);
    fs.mkdirSync(runDir, { recursive: true });
    const filePath = path.join(runDir, 'results.json');
    // As long as that on disk, and nothing written: the file is looked at, never read.
    fs.writeFileSync(filePath, '');
    fs.truncateSync(filePath, MAX_RESULT_BYTES + atRest.HEADER_LEN + 1);
    try {
      // The answer is counted, not kept: were the file read, the test would
      // fail on a number and not on a hundred megabytes of text.
      const res = await request(app).get(`/artifacts/${runId}/results.json`).set('Cookie', `oscar_session=${token}`)
        .buffer().parse((answer, done) => {
          let bytes = 0;
          answer.on('data', (chunk) => { bytes += chunk.length; });
          answer.on('end', () => done(null, bytes));
        });
      expect(res.status).toBe(500);
      expect(res.body).toBe('Artifact decryption failed'.length);
    } finally {
      fs.rmSync(runDir, { recursive: true, force: true });
    }
  });

  // #901, #1614: a report of a run shared with the company that operates the
  // provider names the distributor's people by the distributor; the file is
  // a text of any size.
  test('a report of a shared run is rewritten for the company it is shared with, an address at a turn of the thread', async () => {
    const view = require('../../src/utils/sharedRunView');
    const distributor = seedCompanyUser('test_manager');
    const operator = seedCompanyUser('test_manager');
    const providerId = uuidv4();
    const runId = uuidv4();
    run(`UPDATE companies SET name = 'A & B Rail' WHERE id = ?`, [distributor.companyId]);
    run(`INSERT INTO companies (id, name, slug, parent_id) VALUES (?, 'A provider', ?, ?)`, [providerId, `servertest-p-${providerId.slice(0, 8)}`, distributor.companyId]);
    run(`INSERT INTO runs (id, company_id, user_id, status) VALUES (?, ?, ?, 'COMPLETED')`, [runId, providerId, distributor.userId]);
    run(`INSERT INTO provider_operator (provider_id, operator_id, status) VALUES (?, ?, 'accepted')`, [providerId, operator.companyId]);
    run(`INSERT INTO run_share (run_id, company_id, shared_by) VALUES (?, ?, ?)`, [runId, operator.companyId, distributor.userId]);
    const address = `tester@server-test.com-${distributor.userId.slice(0, 8)}`;
    const row = `<p>run by ${address.toUpperCase()}</p>${'<p>a line of the report</p>'.repeat(8)}`;
    // Long enough to be a long text still once the name is written in.
    const html = `<html><body>${row.repeat(Math.ceil((2 * view.TURN_CHARS) / row.length))}</body></html>`;

    const runDir = path.join(ARTIFACTS_DIR, runId);
    fs.mkdirSync(runDir, { recursive: true });
    encryptToFile(Buffer.from(html), path.join(runDir, 'report.html'));
    encryptToFile(Buffer.from(`{"by":"${address}"}`), path.join(runDir, 'results.json'));
    const inTurns = jest.spyOn(view, 'replaceEmailsInTurns');
    const atOnce = jest.spyOn(view, 'replaceEmails');
    const turn = jest.spyOn(global, 'setImmediate');
    try {
      const reader = `oscar_session=${makeToken('test_manager', operator.userId, operator.companyId)}`;
      const report = await request(app).get(`/artifacts/${runId}/report.html`).set('Cookie', reader);
      expect(report.status).toBe(200);
      // The name as an HTML file takes it.
      expect(report.text).toBe(html.replaceAll(address.toUpperCase(), 'A &amp; B Rail'));
      expect(Number(report.headers['content-length'])).toBe(Buffer.byteLength(report.text));
      // One address of the distributor, one turn of the thread.
      expect(turn.mock.calls.length).toBeGreaterThanOrEqual(1);
      const results = await request(app).get(`/artifacts/${runId}/results.json`).set('Cookie', reader);
      expect(results.text).toBe('{"by":"A & B Rail"}');
      expect(inTurns).toHaveBeenCalledTimes(2);
      expect(atOnce).not.toHaveBeenCalled();
      // The distributor reads its report as it is.
      const own = await request(app).get(`/artifacts/${runId}/report.html`)
        .set('Cookie', `oscar_session=${makeToken('test_manager', distributor.userId, distributor.companyId)}`);
      expect(own.text).toBe(html);
      expect(inTurns).toHaveBeenCalledTimes(2);
    } finally {
      inTurns.mockRestore();
      atOnce.mockRestore();
      turn.mockRestore();
      fs.rmSync(runDir, { recursive: true, force: true });
    }
  });

  test('500 when an on-disk artifact fails to decrypt (tamper/corruption alert)', async () => {
    const { companyId, userId } = seedCompanyUser();
    const runId = uuidv4();
    run(`INSERT INTO runs (id, company_id, user_id, status) VALUES (?, ?, ?, 'COMPLETED')`, [runId, companyId, userId]);
    const token = makeToken('company_user', userId, companyId);

    const runDir = path.join(ARTIFACTS_DIR, runId);
    fs.mkdirSync(runDir, { recursive: true });
    const filePath = path.join(runDir, 'report.html');
    // A real OSCAR1-encrypted file, then tampered: flip one byte well past
    // the 34-byte MAGIC+IV+TAG header (in the ciphertext region) so
    // isEncryptedBuffer() still recognizes it as encrypted (correct length +
    // MAGIC intact — does NOT fall back to legacy-plaintext) but the AES-GCM
    // auth tag no longer matches → decrypt throws.
    encryptToFile(Buffer.from('<html><body>ok</body></html>'), filePath);
    const bytes = fs.readFileSync(filePath);
    bytes[bytes.length - 1] ^= 0xff;
    fs.writeFileSync(filePath, bytes);

    try {
      const res = await request(app).get(`/artifacts/${runId}/report.html`).set('Cookie', `oscar_session=${token}`);
      expect(res.status).toBe(500);
    } finally {
      fs.rmSync(runDir, { recursive: true, force: true });
    }
  });
});

// ── #1466: where a write comes from, and what body it may have ───────────────
describe('a write comes from OSCAR\'s own pages (#1466)', () => {
  const login = () => request(app).post('/v1/auth/login');
  const body = { email: 'nobody@example.org', password: 'not-a-password' };

  test('a write that names another origin is refused before it is read', async () => {
    for (const origin of ['https://other.example.org', 'null']) {
      const res = await login().set('Origin', origin).send(body);
      expect([origin, res.status]).toEqual([origin, 403]);
      expect(res.body.detail).toMatch(/another site/);
    }
    // With a session cookie too: the sign-out of a signed-in user is not done from another origin.
    const { companyId, userId } = seedCompanyUser();
    const token = makeToken('company_user', userId, companyId);
    const cross = await request(app).post('/v1/auth/logout').set('Cookie', `oscar_session=${token}`).set('Origin', 'https://other.example.org');
    expect(cross.status).toBe(403);
    const still = await request(app).get('/v1/auth/me').set('Cookie', `oscar_session=${token}`);
    expect(still.status).toBe(200);
  });

  test('a write from the host asked, or naming no origin, reaches its route', async () => {
    const own = await login().set('Host', 'oscar.example.org').set('Origin', 'https://oscar.example.org').send(body);
    expect(own.status).toBe(401);
    const none = await login().send(body);
    expect(none.status).toBe(401);
  });

  test('a read is never refused for its origin', async () => {
    const res = await request(app).get('/health').set('Origin', 'https://other.example.org');
    expect(res.status).toBe(200);
  });

  test('a form body is not read by a route that takes JSON', async () => {
    const res = await login().type('form').send(body);
    // Nothing of the form reached the route: it answers as to an empty request.
    expect(res.status).toBe(400);
  });
});

// ── Mounted API routers respond (smoke check the app.use() wiring) ───────────
describe('mounted routers', () => {
  test('GET /v1/auth/register/check-token is reachable (auth router mounted)', async () => {
    const res = await request(app).get('/v1/auth/register/check-token');
    expect(res.status).toBe(400);
  });

  test('GET /v1/openapi.json serves the OpenAPI spec', async () => {
    const res = await request(app).get('/v1/openapi.json');
    expect(res.status).toBe(200);
    expect(res.body.openapi || res.body.swagger).toBeTruthy();
  });

  test('unauthenticated GET /v1/runs is rejected (runs router mounted + auth-gated)', async () => {
    const res = await request(app).get('/v1/runs');
    expect(res.status).toBe(401);
  });
});

// ── SPA fallback (Express 5 named-wildcard regression guard) ─────────────────
// server.js ends with `app.get('/{*splat}', …)` serving public/index.html for
// any unmatched GET. Express 4 spelled this `'*'`; Express 5 ships
// path-to-regexp v8, where a bare `'*'` is a hard parse error at require-time
// ("Missing parameter name at index 1: *") and wildcards must be NAMED. That
// error is already caught by this whole file — it throws on `require`, so
// every test here fails at once. What follows guards the subtler half.
//
// The subtle half: the Express 5 migration guide's headline suggestion,
// `/*splat`, is NOT equivalent to Express 4's `'*'` — it matches every path
// EXCEPT the root `/`. Only the braced `/{*splat}` matches the root as well.
//
// Crucially, NO HTTP-level test can tell the two spellings apart in this app,
// and it is worth being explicit about why so nobody "strengthens" these
// tests back into a false sense of security: `express.static(PUBLIC_DIR)` is
// mounted BEFORE the fallback and answers `GET /` out of index.html itself,
// so `/` returns 200 text/html under either spelling. (Verified by mutating
// server.js to `/*splat` and re-running: all request-level assertions below
// still passed.) The only place the difference is observable is the route
// pattern, so the guard asserts on that directly.
describe('SPA fallback', () => {
  test('an unmatched deep GET falls back to the SPA shell rather than 404ing', async () => {
    const res = await request(app).get('/servertest-no-such-page/deep/path');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/html/);
  });

  test('the fallback does not swallow unmatched API routes (mounted routers win)', async () => {
    const res = await request(app).get('/v1/runs');
    expect(res.status).toBe(401);
    expect(res.headers['content-type']).toMatch(/application\/json/);
  });

  test('GET / serves the SPA shell (via express.static, not the fallback)', async () => {
    const res = await request(app).get('/');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/html/);
  });

  // Deliberately couples to `app.router.stack`, an Express internal: it is
  // the ONLY way to distinguish `/{*splat}` from `/*splat`, per the note
  // above. If a future Express release changes that shape this test breaks
  // loudly, which is the correct outcome — re-derive the guard, do not
  // delete it. Mutation-checked: flipping server.js to `/*splat` fails this
  // test and only this one.
  test('the fallback route pattern also matches the root path (braced /{*splat}, not /*splat)', () => {
    const routed = (app.router && app.router.stack || []).filter((l) => l.route);
    const fallback = routed[routed.length - 1];
    expect(fallback).toBeDefined();
    expect(fallback.route.path).toBe('/{*splat}');
    expect(fallback.match('/')).toBeTruthy();
    expect(fallback.match('/deep/unmatched/path')).toBeTruthy();
  });
});

// ── HTTPS-redirect middleware (production only — issue Sonar S5146) ──────────
// The redirect block near the top of server.js only runs when
// NODE_ENV==='production', checked once at require-time via an `if` around
// `app.use(...)` — the only way to reach it is a SECOND, isolated require of
// server.js with NODE_ENV set beforehand. jest.resetModules() + PORT=0
// (the OS picks a fresh free port, independent of whatever the main `app`'s
// listener already bound) makes this safe; this second app.listen() is,
// like the main one, closed when the file ends (loadServer()).
describe('HTTPS-redirect middleware (NODE_ENV=production only)', () => {
  let prodApp;
  const originalNodeEnv = process.env.NODE_ENV;
  const originalPort = process.env.PORT;

  beforeAll(() => {
    jest.resetModules();
    process.env.NODE_ENV = 'production';
    process.env.PORT = '0';
    prodApp = loadServer();
  });

  afterAll(() => {
    process.env.NODE_ENV = originalNodeEnv;
    process.env.PORT = originalPort;
  });

  test('redirects http to https (no ALLOWED_REDIRECT_HOSTS configured → historical trust-Host behaviour)', async () => {
    const res = await request(prodApp).get('/health').set('Host', 'oscar.example.com').set('X-Forwarded-Proto', 'http');
    expect(res.status).toBe(301);
    expect(res.headers.location).toBe('https://oscar.example.com/health');
  });

  test('does not redirect localhost (internal Bruno loopback calls stay plain HTTP)', async () => {
    const res = await request(prodApp).get('/health').set('Host', 'localhost:3001').set('X-Forwarded-Proto', 'http');
    expect(res.status).not.toBe(301);
  });

  test('does not redirect /metrics even over http (Prometheus cannot speak TLS to the app port)', async () => {
    const res = await request(prodApp).get('/metrics').set('Host', 'oscar.example.com').set('X-Forwarded-Proto', 'http');
    expect(res.status).not.toBe(301);
  });

  test('passes through unredirected when already https', async () => {
    const res = await request(prodApp).get('/health').set('Host', 'oscar.example.com').set('X-Forwarded-Proto', 'https');
    expect(res.status).not.toBe(301);
  });

  // #1127: with RUN_ISOLATION=isolated on the VPS, Bruno runs in the runner
  // container and calls http://oscar:3001 (RUN_SERVER_URL) on the Docker
  // network. Here that container is this test's own address, given to the
  // peer table as the runner's (the module prodApp loaded, not a fresh one).
  describe('calls straight from the runner container (#1127)', () => {
    const peer = () => require('../../src/utils/runAgentPeer');
    const saved = { RUN_ISOLATION: process.env.RUN_ISOLATION, RUN_AGENT_HOST: process.env.RUN_AGENT_HOST };

    beforeAll(async () => {
      process.env.RUN_ISOLATION = 'isolated';
      process.env.RUN_AGENT_HOST = 'oscar-runner';
      await peer().refreshRunAgentPeer(async () => [{ address: '127.0.0.1' }, { address: '::1' }]);
    });

    afterAll(async () => {
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name]; else process.env[name] = value;
      }
      await peer().refreshRunAgentPeer();               // no agent host any more: the table empties
    });

    test('are not redirected: the data file, the schema and the token refresh stay plain HTTP', async () => {
      for (const url of ['/data/acme-datafile.json', '/json_validator/datafile.schema.json']) {
        const res = await request(prodApp).get(url).set('Host', 'oscar:3001');
        expect([url, res.status]).not.toEqual([url, 301]);
        expect([url, res.status]).not.toEqual([url, 400]);
        expect([url, res.body]).not.toEqual([url, { detail: 'Not found.' }]);   // the route answered, whatever it said
        expect(res.headers.location).toBeUndefined();
      }
      const refresh = await request(prodApp).post('/v1/runs/00000000-0000-4000-8000-000000000000/refresh-access-token')
        .set('Host', 'oscar:3001');
      expect(refresh.status).not.toBe(301);
      expect(refresh.body).not.toEqual({ detail: 'Not found.' });   // the route's own answer: no run secret
    });

    test('a run call carrying a forwarding header is not the run\'s own, and is redirected', async () => {
      const res = await request(prodApp).get('/data/acme-datafile.json').set('Host', 'oscar:3001').set('X-Forwarded-For', '203.0.113.9');
      expect(res.status).toBe(301);
      expect(res.headers.location).toBe('https://oscar/data/acme-datafile.json');
    });

    // #1474: the runs' code executes in that container. It gets what a run
    // asks, and nothing else of the server.
    test('anything else asked from that container is answered 404', async () => {
      const others = [
        ['get', '/health'], ['get', '/'], ['get', '/index.html'], ['get', '/v1/docs'], ['get', '/metrics'],
        ['post', '/v1/auth/login'], ['get', '/v1/runs'], ['get', '/v1/admin/users'],
        ['post', '/data/acme-datafile.json'], ['get', '/data/a/b'], ['get', '/v1/runs/x/refresh-access-token'],
      ];
      for (const [method, url] of others) {
        const res = await request(prodApp)[method](url).set('Host', 'oscar:3001');
        expect([method, url, res.status]).toEqual([method, url, 404]);
        expect(res.body).toEqual({ detail: 'Not found.' });
      }
    });

    test('whatever its headers say: a forwarding header or a browser\'s host opens nothing', async () => {
      const asProxy = await request(prodApp).get('/health').set('Host', 'oscar:3001')
        .set('X-Forwarded-For', '203.0.113.9').set('X-Forwarded-Proto', 'https');
      expect(asProxy.status).toBe(404);
      const asLocal = await request(prodApp).get('/health').set('Host', 'localhost');
      expect(asLocal.status).toBe(404);
    });
  });

  test('once the runner\'s address is no longer known, the same call is answered as any other (#1474)', async () => {
    const res = await request(prodApp).get('/health').set('Host', 'localhost');
    expect(res.status).toBe(200);
  });

  test('a call from an address that is not the runner\'s is redirected (#1127)', async () => {
    const res = await request(prodApp).get('/health').set('Host', 'oscar:3001');
    expect(res.status).toBe(301);
  });
});

// ── #1059: behind a cluster's router ───────────────────────────────────────────
// METRICS_TOKEN and TRUST_PROXY_HOPS are read once, at require time: a third
// isolated load, as for the production redirect above. The probes of the
// Kubernetes manifests send `Host: localhost`, which the redirect leaves alone.
describe('cluster settings (METRICS_TOKEN, TRUST_PROXY_HOPS)', () => {
  let clusterApp;
  const saved = {};
  const TOKEN = 'cluster-test-metrics-token-0123456789abcdef';
  const KEYS = ['NODE_ENV', 'PORT', 'METRICS_TOKEN', 'TRUST_PROXY_HOPS'];

  beforeAll(() => {
    for (const k of KEYS) saved[k] = process.env[k];
    jest.resetModules();
    process.env.NODE_ENV = 'production';
    process.env.PORT = '0';
    process.env.METRICS_TOKEN = TOKEN;
    process.env.TRUST_PROXY_HOPS = '2';
    clusterApp = loadServer();
  });

  afterAll(() => {
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  test('/metrics without the token answers 404, as nginx does from outside', async () => {
    const res = await request(clusterApp).get('/metrics').set('Host', 'oscar-0.oscar.svc');
    expect(res.status).toBe(404);
    expect(res.text).toBe('');
  });

  test('/metrics with another token answers 404', async () => {
    const res = await request(clusterApp).get('/metrics').set('Authorization', 'Bearer not-the-token');
    expect(res.status).toBe(404);
  });

  test('the simulator relay is behind the same token', async () => {
    const res = await request(clusterApp).get('/metrics?source=simulator');
    expect(res.status).toBe(404);
  });

  test('/metrics with the token answers the metrics, over plain http', async () => {
    const res = await request(clusterApp).get('/metrics')
      .set('Host', 'oscar.oscar.svc:3001').set('Authorization', `Bearer ${TOKEN}`);
    expect(res.status).toBe(200);
    expect(res.text).toContain('oscar_');
  });

  test('a probe naming localhost reaches /health in production, not a redirect', async () => {
    const res = await request(clusterApp).get('/health').set('Host', 'localhost');
    expect([200, 503]).toContain(res.status);
    expect(res.body).toHaveProperty('checks');
  });

  test('the hop count is the one given', () => {
    expect(clusterApp.get('trust proxy')).toBe(2);
  });
});

afterAll(() => {
  // Order matters: runs.company_id cascades on company delete, but
  // runs.user_id has no cascade — deleting users first (while a run still
  // references them) would violate the FK constraint. Companies first.
  run("DELETE FROM companies WHERE slug LIKE 'servertest-%'");
  run("DELETE FROM users WHERE email LIKE '%server-test.com%'");
});

// ── A file read by its name is an export (#1682) ─────────────────────────────
describe('a file read by its name is an export, noted in the audit trail (#1682)', () => {
  const { linesAddedBy } = require('../helpers/export-lines');
  const session = (role, userId, companyId) => `oscar_session=${makeToken(role, userId, companyId)}`;

  // The lines name their user: they go before the users do (the file's own afterAll).
  afterAll(() => {
    run("DELETE FROM auth_events WHERE company_id IN (SELECT id FROM companies WHERE slug LIKE 'servertest-%')");
  });

  test('a Test Manager\'s read of the data file writes one line; the run\'s own read writes none', async () => {
    const { companyId, userId, slug } = seedCompanyUser('test_manager');
    fs.mkdirSync(DATAFILES_DIR, { recursive: true });
    const filePath = path.join(DATAFILES_DIR, `${slug}-datafile.json`);
    encryptToFile(Buffer.from(JSON.stringify({ scenarios: [] })), filePath);
    const runId = uuidv4();
    const secret = runSecrets.issue(runId, companyId);
    try {
      const byRun = await linesAddedBy('datafile', companyId, async () => {
        const res = await request(app).get(`/data/${slug}-datafile.json`).set('X-OSCAR-Run-Id', runId).set('X-OSCAR-Run-Secret', secret);
        expect(res.status).toBe(200);
      });
      expect(byRun).toEqual([]);
      const byPerson = await linesAddedBy('datafile', companyId, async () => {
        const res = await request(app).get(`/data/${slug}-datafile.json`).set('Cookie', session('test_manager', userId, companyId));
        expect(res.status).toBe(200);
      });
      expect(byPerson.map((l) => [l.event_type, l.user_id])).toEqual([['datafile_downloaded:stored_file_by_name', userId]]);
      expect(byPerson[0].email).toBeTruthy();
      expect(byPerson[0].ip).toBeTruthy();
    } finally {
      runSecrets.revoke(runId);
      fs.rmSync(filePath, { force: true });
    }
  });

  test('a read of the data file that is refused writes no line', async () => {
    const { companyId, userId, slug } = seedCompanyUser();
    fs.mkdirSync(DATAFILES_DIR, { recursive: true });
    const filePath = path.join(DATAFILES_DIR, `${slug}-datafile.json`);
    encryptToFile(Buffer.from(JSON.stringify({ scenarios: [] })), filePath);
    try {
      const lines = await linesAddedBy('datafile', companyId, async () => {
        expect((await request(app).get(`/data/${slug}-datafile.json`).set('Cookie', session('company_user', userId, companyId))).status).toBe(404);
        expect((await request(app).get(`/data/${slug}-datafile.json`).set('X-Forwarded-For', '1.2.3.4')).status).toBe(404);
      });
      expect(lines).toEqual([]);
    } finally {
      fs.rmSync(filePath, { force: true });
    }
  });

  test('a run\'s file opened by its name writes one line, the run and the form; again it is the same export; refused, none', async () => {
    const { companyId, userId } = seedCompanyUser();
    const other = seedCompanyUser();
    const runId = uuidv4();
    run(`INSERT INTO runs (id, company_id, user_id, status) VALUES (?, ?, ?, 'COMPLETED')`, [runId, companyId, userId]);
    const mine = session('company_user', userId, companyId);
    const runDir = path.join(ARTIFACTS_DIR, runId);
    fs.mkdirSync(runDir, { recursive: true });
    encryptToFile(Buffer.from('<html><body>ok</body></html>'), path.join(runDir, 'report_SALE_A.html'));
    encryptToFile(Buffer.from('{"results":[]}'), path.join(runDir, 'results.json'));
    const open = (name, cookie) => {
      const r = request(app).get(`/artifacts/${runId}/${name}`);
      return cookie ? r.set('Cookie', cookie) : r;
    };
    try {
      const lines = await linesAddedBy('runReport', companyId, async () => {
        expect((await open('report_SALE_A.html', mine)).status).toBe(200);
        expect((await open('report_SALE_A.html', mine)).status).toBe(200);
        expect((await open('results.json', mine)).status).toBe(200);
        expect((await open('missing.html', mine)).status).toBe(404);
        expect((await open('report_SALE_A.html', session('company_user', other.userId, other.companyId))).status).toBe(404);
        expect((await open('report_SALE_A.html')).status).toBe(401);
      });
      expect(lines.map((l) => [l.event_type, l.user_id])).toEqual([
        [`run_report_downloaded:${runId}:html`, userId], [`run_report_downloaded:${runId}:json`, userId],
      ]);
      expect(lines.every((l) => l.ip)).toBe(true);
    } finally {
      fs.rmSync(runDir, { recursive: true, force: true });
    }
  });

  test('a run\'s file opened by an account of another company is a line of the run\'s company, under that account', async () => {
    const { companyId, userId } = seedCompanyUser();
    const certifier = seedCompanyUser('certification_user');
    const runId = uuidv4();
    run(`INSERT INTO runs (id, company_id, user_id, status, shared_with_certifier_at) VALUES (?, ?, ?, 'COMPLETED', datetime('now'))`, [runId, companyId, userId]);
    const runDir = path.join(ARTIFACTS_DIR, runId);
    fs.mkdirSync(runDir, { recursive: true });
    encryptToFile(Buffer.from('<html><body>ok</body></html>'), path.join(runDir, 'report.html'));
    try {
      const elsewhere = await linesAddedBy('runReport', certifier.companyId, async () => {
        const lines = await linesAddedBy('runReport', companyId, async () => {
          const res = await request(app).get(`/artifacts/${runId}/report.html`).set('Cookie', session('certification_user', certifier.userId, certifier.companyId));
          expect(res.status).toBe(200);
        });
        expect(lines.map((l) => [l.event_type, l.user_id])).toEqual([[`run_report_downloaded:${runId}:html`, certifier.userId]]);
      });
      expect(elsewhere).toEqual([]);
    } finally {
      fs.rmSync(runDir, { recursive: true, force: true });
    }
  });
});

// What the three loads of the server started is ended here, after everything
// else: nothing of this file listens or runs once its results are given.
afterAll(closeLoadedServers);
