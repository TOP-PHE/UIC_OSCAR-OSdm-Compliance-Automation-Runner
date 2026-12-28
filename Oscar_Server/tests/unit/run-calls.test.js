// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * run-calls.test.js — what a run asks of the server (src/runCalls.js).
 *
 * These calls were part of server.js until #1728. Each has its tests where it
 * had them (server.test.js, internal-run-port.test.js, kept-pods-port.test.js,
 * run-datafile-copy.test.js, run-results.test.js…); this file holds what the
 * move added: that server.js registers the new file's handlers, in the order
 * and under the limit they had, that a handler works for whoever mounts it
 * with a rule of its own for where a run's secret comes from, and the few
 * answers the server is never asked for as it is wired.
 */

const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const { randomUUID: uuidv4 } = require('node:crypto');

jest.mock('../../src/worker/access-token');
const { resolveAccessToken } = require('../../src/worker/access-token');
const { loadServer, closeLoadedServers } = require('../helpers/loaded-server');

process.env.PORT = '0';
const app = loadServer();
afterAll(closeLoadedServers);

const calls = require('../../src/runCalls');
const { run, get } = require('../../src/db/db');
const runSecrets = require('../../src/utils/runSecrets');
const { encryptToFile } = require('../../src/utils/at-rest');

const SRC = path.join(__dirname, '../../src');
const NAMES = [
  'sendDatafileSchema', 'runDatafileHandler', 'refreshAccessTokenHandler', 'fromThisMachine',
  'internalApp', 'verifiedRunCompany', 'internalRunCaller', 'podCallOf', 'DATAFILES_DIR',
];
const PUBLIC_CALLS = [
  "app.get('/json_validator/datafile.schema.json', fileDownloadLimiter, sendDatafileSchema);",
  "app.get('/data/:filename', fileDownloadLimiter, runDatafileHandler({ runCaller: fromThisMachine, allowSession: true }));",
  "app.post('/v1/runs/:runId/refresh-access-token', fileDownloadLimiter, refreshAccessTokenHandler({ runCaller: fromThisMachine }));",
];

const cleanup = [];
afterAll(() => {
  for (const file of cleanup) fs.rmSync(file, { recursive: true, force: true });
});

// A company with a data file, its Test Manager, a tester with credentials and a run in flight with its secret.
function seedRun() {
  const C = uuidv4(), M = uuidv4(), U = uuidv4(), runId = uuidv4();
  const slug = `calls-${C.slice(0, 8)}`;
  run("INSERT INTO companies (id, name, slug, api_base) VALUES (?, ?, ?, 'https://c.example/osdm')", [C, `Calls ${C.slice(0, 8)}`, slug]);
  run("INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, 'x', 'test_manager')", [M, C, `m-${M.slice(0, 8)}@x.example`]);
  run("INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, 'x', 'company_user')", [U, C, `u-${U.slice(0, 8)}@x.example`]);
  run("INSERT INTO tester_credentials (user_id, company_id, auth_mode, access_token_enc) VALUES (?, ?, 'bearer', 'enc')", [U, C]);
  run("INSERT INTO runs (id, company_id, user_id, status) VALUES (?, ?, ?, 'RUNNING')", [runId, C, U]);
  const file = path.join(calls.DATAFILES_DIR, `${slug}-datafile.json`);
  fs.mkdirSync(calls.DATAFILES_DIR, { recursive: true });
  encryptToFile(Buffer.from(JSON.stringify({ scenariosToRun: 'ALL', scenarios: [{ code: 'A' }] })), file);
  cleanup.push(file);
  const session = jwt.sign({ sub: M, email: `m-${M.slice(0, 8)}@x.example`, companyId: C, role: 'test_manager', jti: uuidv4() },
    process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' });
  return { C, M, U, runId, slug, url: `/data/${slug}-datafile.json`, secret: runSecrets.issue(runId, C), session };
}

describe('the run\'s calls are a file of their own (#1728)', () => {
  const server = fs.readFileSync(path.join(SRC, 'server.js'), 'utf8');
  const own = fs.readFileSync(path.join(SRC, 'runCalls.js'), 'utf8');

  test('server.js takes them from runCalls.js and registers the three of the public port, in the order they had', () => {
    expect(server).toMatch(/const \{\s+sendDatafileSchema, runDatafileHandler, refreshAccessTokenHandler, fromThisMachine,\s+internalApp, verifiedRunCompany, internalRunCaller, podCallOf, DATAFILES_DIR,\s+\} = require\('\.\/runCalls'\);/);
    const at = PUBLIC_CALLS.map((line) => server.indexOf(line));
    const limit = server.indexOf("const fileDownloadLimiter = require('express-rate-limit')(");
    const reports = server.indexOf("app.get('/artifacts/:runId/:filename', fileDownloadLimiter,");
    // After the limit they share, before the route of a run's reports, one after the other.
    expect(limit).toBeGreaterThan(-1);
    expect(at[0]).toBeGreaterThan(limit);
    expect(at[1]).toBeGreaterThan(at[0]);
    expect(at[2]).toBeGreaterThan(at[1]);
    expect(reports).toBeGreaterThan(at[2]);
    for (const line of PUBLIC_CALLS) expect(server.split(line)).toHaveLength(2);
  });

  test('server.js holds none of them, and adds nothing to the internal port it listens on', () => {
    for (const name of ['sendDatafileSchema', 'runDatafileHandler', 'refreshAccessTokenHandler', 'fromThisMachine', 'verifiedRunCompany', 'internalRunCaller', 'podCallOf',
      'withFrameworkWarnings', 'withListedSystemInfo', 'withPlainKnownDeviations', 'withTripCalendars', 'runCopyVersion', 'runCopyAnswer', 'runSecretFirst',
      'storeRunResultHandler', 'runOutputHandler', 'keptPodNextHandler', 'datafileSessionDenial']) {
      expect([name, new RegExp(String.raw`(function|const) ${name}\b`).test(server)]).toEqual([name, false]);
      expect([name, new RegExp(String.raw`(function|const) ${name}\b`).test(own)]).toEqual([name, true]);
    }
    expect(server).not.toMatch(/internalApp\s*=\s*express\(\)/);
    expect(server).not.toMatch(/internalApp\.(use|get|post|put|patch|delete|all|set|disable)\(/);
    expect(server).toContain('httpServers.push(internalApp.listen(INTERNAL_PORT,');
  });

  test('runCalls.js registers nothing on the public port, listens on none and does not load the server', () => {
    expect(own).not.toMatch(/\bapp\.(use|get|post|put|patch|delete|all)\(/);
    expect(own).not.toMatch(/\.listen\(/);
    expect(own).not.toMatch(/require\('\.\/server'\)/);
    // The internal port is measured, then holds its six calls, then answers that anything else is none.
    const registered = [...own.matchAll(/^internalApp\.(use|get|post|put)\((?:'([^']+)')?/gm)].map((m) => `${m[1]} ${m[2] || ''}`.trim());
    expect(registered).toEqual([
      'use', 'get /data/:filename', 'get /json_validator/datafile.schema.json', 'post /v1/runs/:runId/refresh-access-token',
      'put /v1/runs/:runId/results/:name', 'post /v1/run-pods/next', 'post /v1/runs/:runId/output', 'use', 'use',
    ]);
  });

  test('what the server gives is what the new file gives', () => {
    expect(Object.keys(calls)).toEqual(NAMES);
    expect(app.internalApp).toBe(calls.internalApp);
    expect(app._runCallers.verifiedRunCompany).toBe(calls.verifiedRunCompany);
    expect(app._runCallers.internalRunCaller).toBe(calls.internalRunCaller);
    expect(app._podCallOf).toBe(calls.podCallOf);
    // The internal port given is the one that holds the run's six calls.
    const held = calls.internalApp.router.stack.filter((layer) => layer.route).map((layer) => `${Object.keys(layer.route.methods)[0]} ${layer.route.path}`);
    expect(held).toEqual([
      'get /data/:filename', 'get /json_validator/datafile.schema.json', 'post /v1/runs/:runId/refresh-access-token',
      'put /v1/runs/:runId/results/:name', 'post /v1/run-pods/next', 'post /v1/runs/:runId/output',
    ]);
    expect(calls.DATAFILES_DIR).toBe(path.resolve(SRC, '../data/datafiles'));
  });

  test('the public port holds the three calls under one limit, the one of a run\'s reports', () => {
    const routes = app.router.stack.filter((layer) => layer.route).map((layer) => layer.route);
    const of = (method, at) => routes.find((r) => r.path === at && r.methods[method]);
    const schema = of('get', '/json_validator/datafile.schema.json');
    const data = of('get', '/data/:filename');
    const token = of('post', '/v1/runs/:runId/refresh-access-token');
    const reports = of('get', '/artifacts/:runId/:filename');
    for (const route of [schema, data, token]) expect(route.stack).toHaveLength(2);
    const limit = schema.stack[0].handle;
    expect(typeof limit.resetKey).toBe('function');
    for (const route of [data, token, reports]) expect(route.stack[0].handle).toBe(limit);
    expect(schema.stack[1].handle).toBe(calls.sendDatafileSchema);
    const order = [schema, data, token, reports].map((r) => routes.indexOf(r));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(order[2] - order[0]).toBe(2);
  });
});

describe('fromThisMachine()', () => {
  const asked = (remoteAddress, headers = {}) => ({ get: (name) => headers[name.toLowerCase()], socket: { remoteAddress } });

  test('this machine\'s own addresses, and only without a forwarding header', () => {
    for (const address of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) {
      expect([address, calls.fromThisMachine(asked(address))]).toEqual([address, true]);
      for (const header of ['x-forwarded-for', 'forwarded', 'x-real-ip']) {
        expect([address, header, calls.fromThisMachine(asked(address, { [header]: '203.0.113.9' }))]).toEqual([address, header, false]);
      }
    }
    for (const address of ['127.0.0.2', '10.0.0.5', '::ffff:10.0.0.5', '', undefined]) {
      expect([address, calls.fromThisMachine(asked(address))]).toEqual([address, false]);
    }
    expect(calls.fromThisMachine({ get: () => undefined })).toBe(false);
  });
});

describe('sendDatafileSchema()', () => {
  function answer({ headersSent = false, fails } = {}) {
    const said = { headers: {}, sent: null, status: null, types: [] };
    const res = {
      headersSent,
      set: (name, value) => { said.headers[name] = value; return res; },
      type: (type) => { said.types.push(type); return res; },
      status: (status) => { said.status = status; return res; },
      send: (body) => { said.sent = body; return res; },
      sendFile: (file, done) => { said.file = file; done(fails); },
    };
    return { res, said };
  }

  test('the collection\'s own file, which its reader may keep five minutes', () => {
    const { res, said } = answer();
    calls.sendDatafileSchema({}, res);
    expect(said.file).toBe(path.join(path.resolve(process.env.COLLECTION_PATH), 'json_validator', 'datafile.schema.json'));
    expect(said.headers).toEqual({ 'Cache-Control': 'public, max-age=300' });
    expect(said.types).toEqual(['application/json']);
    expect(said.status).toBeNull();
  });

  test('a file that cannot be sent is a 404 in plain text, unless the answer has begun', () => {
    const failure = Object.assign(new Error('no such file'), { code: 'ENOENT' });
    const fresh = answer({ fails: failure });
    calls.sendDatafileSchema({}, fresh.res);
    expect([fresh.said.status, fresh.said.sent, fresh.said.types]).toEqual([404, 'schema file not found', ['application/json', 'text/plain']]);
    const begun = answer({ fails: failure, headersSent: true });
    calls.sendDatafileSchema({}, begun.res);
    expect([begun.said.status, begun.said.sent]).toEqual([null, null]);
  });
});

describe('a handler is mounted with the rule of where a run\'s secret is taken from', () => {
  // An app of the test's own: the rule answers what the test says, and notes what it was asked.
  function mounted({ allowSession }) {
    const rule = { says: true, asked: [] };
    const runCaller = (req, runId) => { rule.asked.push(runId); return rule.says; };
    const mine = express();
    // Under a limit, as server.js mounts them: a handler that reads a file is
    // mounted bare nowhere, a test's own app included.
    const limit = require('express-rate-limit')({ windowMs: 60 * 1000, max: 300, standardHeaders: true, legacyHeaders: false });
    mine.get('/data/:filename', limit, calls.runDatafileHandler({ runCaller, allowSession }));
    mine.post('/v1/runs/:runId/refresh-access-token', limit, calls.refreshAccessTokenHandler({ runCaller }));
    return { mine, rule };
  }

  test('the data file: the secret is checked first, then the rule is asked with the run', async () => {
    const { runId, url, secret } = seedRun();
    const { mine, rule } = mounted({ allowSession: false });
    const ok = await request(mine).get(url).set('X-OSCAR-Run-Id', runId).set('X-OSCAR-Run-Secret', secret);
    expect(ok.status).toBe(200);
    expect(JSON.parse(ok.text).scenarios[0].code).toBe('A');
    expect(rule.asked).toEqual([runId]);
    // A wrong secret: the rule is not asked at all.
    expect((await request(mine).get(url).set('X-OSCAR-Run-Id', runId).set('X-OSCAR-Run-Secret', 'wrong')).status).toBe(404);
    expect(rule.asked).toEqual([runId]);
    rule.says = false;
    expect((await request(mine).get(url).set('X-OSCAR-Run-Id', runId).set('X-OSCAR-Run-Secret', secret)).status).toBe(404);
    expect(rule.asked).toEqual([runId, runId]);
  });

  test('the data file: a session is read only where the handler was mounted with it', async () => {
    const { url, session } = seedRun();
    const without = mounted({ allowSession: false });
    expect((await request(without.mine).get(url).set('Authorization', `Bearer ${session}`)).status).toBe(404);
    const withIt = mounted({ allowSession: true });
    const read = await request(withIt.mine).get(url).set('Authorization', `Bearer ${session}`);
    expect(read.status).toBe(200);
    expect(JSON.parse(read.text).scenariosToRun).toBe('ALL');
  });

  test('a renewed token: with the secret and the rule\'s yes, and not without either', async () => {
    const { runId, secret } = seedRun();
    const { mine, rule } = mounted({ allowSession: false });
    resolveAccessToken.mockResolvedValue('fresh-token');
    const ok = await request(mine).post(`/v1/runs/${runId}/refresh-access-token`).set('X-OSCAR-Run-Secret', secret);
    expect([ok.status, ok.body.access_token, ok.headers['cache-control']]).toEqual([200, 'fresh-token', 'no-store']);
    expect((await request(mine).post(`/v1/runs/${runId}/refresh-access-token`).set('X-OSCAR-Run-Secret', 'wrong')).status).toBe(403);
    rule.says = false;
    expect((await request(mine).post(`/v1/runs/${runId}/refresh-access-token`).set('X-OSCAR-Run-Secret', secret)).status).toBe(403);
    expect(rule.asked).toEqual([runId, runId]);
  });
});

describe('answers the server is never asked for as it is wired', () => {
  const auth = require('../../src/api/middleware/auth');
  const credentials = require('../../src/utils/testerCredentials');
  afterEach(() => jest.restoreAllMocks());

  test('a reader of sessions that fails is no session', async () => {
    const { url, session } = seedRun();
    jest.spyOn(auth, 'userFromRequest').mockImplementation(() => { throw new Error('the session cannot be read'); });
    const res = await request(app).get(url).set('Authorization', `Bearer ${session}`);
    expect([res.status, res.text]).toEqual([404, 'Not found']);
  });

  test('a reader that fails once the file is read: the file is served, and its line names no account', async () => {
    const { C, url, session } = seedRun();
    const real = auth.userFromRequest;
    let asked = 0;
    jest.spyOn(auth, 'userFromRequest').mockImplementation((req) => {
      asked += 1;
      if (asked === 2) throw new Error('the session cannot be read twice');
      return real(req);
    });
    const res = await request(app).get(url).set('Authorization', `Bearer ${session}`);
    expect(res.status).toBe(200);
    expect(asked).toBe(2);
    const line = get("SELECT user_id, email, event_type FROM auth_events WHERE company_id = ? ORDER BY id DESC LIMIT 1", [C]);
    expect(line).toEqual({ user_id: null, email: null, event_type: 'datafile_downloaded:stored_file_by_name' });
  });

  test('a run whose credentials are not found gets no token', async () => {
    const { runId, secret } = seedRun();
    jest.spyOn(credentials, 'credentialsFor').mockReturnValue(null);
    resolveAccessToken.mockClear();
    const res = await request(app).post(`/v1/runs/${runId}/refresh-access-token`).set('X-OSCAR-Run-Secret', secret);
    expect([res.status, res.body.detail]).toEqual([404, 'User for this run not found.']);
    expect(resolveAccessToken).not.toHaveBeenCalled();
  });
});
