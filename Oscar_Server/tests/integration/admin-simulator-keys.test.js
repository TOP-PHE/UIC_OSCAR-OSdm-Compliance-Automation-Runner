// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * admin-simulator-keys.test.js — #1631: OSCAR's administrators give a simulator
 * account a subscription key, beside its token or alone, and take it back. Run
 * against the real simulator, as admin-simulator.test.js; a file of its own,
 * since the route allows 60 calls a minute and that file uses most of them.
 */

process.env.JWT_SECRET = 'test-jwt-secret-for-admin-simulator-keys';
process.env.ALLOW_PRIVATE_TARGETS = '1';

const fs = require('node:fs');
const os = require('node:os');
const http = require('node:http');
const path = require('node:path');
const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const { buildAppWithRoute } = require('../helpers/test-app');
const { run, all } = require('../../src/db/db');

const SIM = path.join(__dirname, '..', '..', '..', 'OSDM_Simulator', 'src');
const { loadProviders } = require(path.join(SIM, 'config'));
const { createAccounts } = require(path.join(SIM, 'accounts'));
const { createAdmin } = require(path.join(SIM, 'admin'));
const { createTokenService } = require(path.join(SIM, 'tokens'));
const { createStore } = require(path.join(SIM, 'store'));
const { createApp } = require(path.join(SIM, 'app'));
const { createStats } = require(path.join(SIM, 'stats'));
const { createMetrics } = require(path.join(SIM, 'metrics'));

const app = buildAppWithRoute('/v1/admin/simulator', '../../src/api/routes/admin-simulator');
const companyId = crypto.randomUUID();
const adminId = crypto.randomUUID();
const ADMIN_EMAIL = 'administrator@sim-keys-test.com';
// One user row per role: a token stands for a real user of that role (sessionUser).
const OTHER_ROLES = ['company_user', 'test_manager', 'certification_user'];
const userIds = Object.fromEntries([['administrator', adminId], ...OTHER_ROLES.map((r) => [r, crypto.randomUUID()])]);
const token = (role) => jwt.sign({ sub: userIds[role], email: role === 'administrator' ? ADMIN_EMAIL : `${role}@sim-keys-test.com`, companyId, role }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' });
const asAdmin = (r) => r.set('Authorization', `Bearer ${token('administrator')}`);

const KEY = crypto.randomBytes(32).toString('hex');
const SECRET = 'g1'.repeat(24);
let dir;
let server;
let base;

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-sim-keys-'));
  const clientsFile = path.join(dir, 'clients.json');
  fs.writeFileSync(clientsFile, JSON.stringify({ gamma: [{ client_id: 'gamma-one', client_secret: SECRET }] }));
  const dataDir = path.join(dir, 'data');
  fs.mkdirSync(dataDir);
  const providers = loadProviders(path.join(SIM, '..', 'providers'));
  const accounts = createAccounts({ dataDir, providers, clientsFile });
  const stats = createStats({ dataDir, providers, flushMs: 0 });
  const metrics = createMetrics({ version: 'test', dataDir });
  const simApp = createApp({
    stats,
    metrics,
    providers,
    clients: accounts.clients,
    subscriptionKeys: accounts.subscriptionKeys,
    keyOnly: accounts.keyOnly,
    accounts,
    admin: createAdmin({ keySha256: crypto.createHash('sha256').update(KEY).digest('hex'), accounts, stats, metrics }),
    tokens: createTokenService(),
    store: createStore({ limits: { offer: 50, trip: 50, booking: 5, fulfillment: 50, idempotency: 50 }, ttlMs: 3600000 }),
    limits: { bodyBytes: 65536, offersPerClient: 50, bookingsPerClient: 5, ttlSeconds: 3600, requestsPerMinute: 10000 },
  });
  server = http.createServer(simApp);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  // Kept-alive connections must not hold the test file open.
  server.unref();
  server.on('connection', (socket) => socket.unref());
  base = `http://127.0.0.1:${server.address().port}`;
  run(`INSERT INTO companies (id, name, slug) VALUES (?, 'Sim Keys Co', ?)`, [companyId, `sim-keys-${companyId.slice(0, 8)}`]);
  run(`INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, 'x', 'administrator')`, [adminId, companyId, ADMIN_EMAIL]);
  for (const role of OTHER_ROLES) {
    run(`INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, 'x', ?)`, [userIds[role], companyId, `${role}@sim-keys-test.com`, role]);
  }
});

afterAll(async () => {
  run("DELETE FROM server_config WHERE key LIKE 'SIMULATOR_ADMIN_%'");
  run('DELETE FROM auth_events WHERE user_id = ?', [adminId]);
  run('DELETE FROM runs WHERE user_id = ?', [adminId]);
  for (const id of Object.values(userIds)) run('DELETE FROM users WHERE id = ?', [id]);
  run('DELETE FROM companies WHERE id = ?', [companyId]);
  await new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); });
  fs.rmSync(dir, { recursive: true, force: true });
});

beforeAll(async () => {
  const saved = await asAdmin(request(app).put('/v1/admin/simulator/config')).send({ url: base, key: KEY });
  if (saved.status !== 200) throw new Error(`the simulator was not set up: ${saved.status}`);
});

// #1631: an account's subscription key, given and taken back from OSCAR's page.
async function simulatorVersions(headers) {
  return (await fetch(`${base}/gamma/versions`, { headers })).status;
}

test('#1631: a subscription key beside the token, then alone, then removed, as the simulator does it; shown once, audited without the key', async () => {
  const added = await asAdmin(request(app).post('/v1/admin/simulator/accounts/gamma')).send({ clientId: 'gamma.keyed' });
  const tokenOf = async () => {
    const res = await fetch(`${base}/gamma/oauth/token`, {
      method: 'POST',
      headers: { Authorization: 'Basic ' + Buffer.from(`gamma.keyed:${added.body.clientSecret}`).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'grant_type=client_credentials',
    });
    return (await res.json()).access_token;
  };
  const route = '/v1/admin/simulator/accounts/gamma/gamma.keyed/subscription-key';
  const stateOf = async () => (await asAdmin(request(app).get('/v1/admin/simulator/accounts'))).body.providers
    .find((p) => p.provider === 'gamma').accounts.find((a) => a.clientId === 'gamma.keyed').subscriptionKey;

  const beside = await asAdmin(request(app).post(route)).send({});
  expect(beside.status).toBe(200);
  expect(beside.headers['cache-control']).toBe('no-store');
  expect(Object.keys(beside.body).sort()).toEqual(['alone', 'clientId', 'provider', 'subscriptionKey']);
  expect(beside.body).toMatchObject({ provider: 'gamma', clientId: 'gamma.keyed', alone: false });
  expect(beside.body.subscriptionKey).toMatch(/^[0-9a-f]{64}$/);
  expect(await stateOf()).toBe('withToken');
  const bearer = await tokenOf();
  expect(await simulatorVersions({ Authorization: `Bearer ${bearer}` })).toBe(401);
  expect(await simulatorVersions({ Authorization: `Bearer ${bearer}`, 'Ocp-Apim-Subscription-Key': beside.body.subscriptionKey })).toBe(200);

  const alone = await asAdmin(request(app).post(route)).send({ alone: true });
  expect(alone.body.alone).toBe(true);
  expect(await stateOf()).toBe('alone');
  expect(await simulatorVersions({ 'Ocp-Apim-Subscription-Key': alone.body.subscriptionKey })).toBe(200);
  expect(await simulatorVersions({ 'Ocp-Apim-Subscription-Key': beside.body.subscriptionKey })).toBe(401);

  const removed = await asAdmin(request(app).delete(route));
  expect(removed.body).toEqual({ provider: 'gamma', clientId: 'gamma.keyed', subscriptionKey: 'none' });
  expect(await stateOf()).toBe('none');
  expect(await simulatorVersions({ 'Ocp-Apim-Subscription-Key': alone.body.subscriptionKey })).toBe(401);
  expect(await simulatorVersions({ Authorization: `Bearer ${await tokenOf()}` })).toBe(200);

  const audit = await asAdmin(request(app).get('/v1/admin/simulator/audit'));
  expect(audit.body.entries.slice(0, 3).map((e) => [e.by, e.action, e.clientId, e.alone])).toEqual([
    [ADMIN_EMAIL, 'subscription_key_removed', 'gamma.keyed', null],
    [ADMIN_EMAIL, 'subscription_key_set', 'gamma.keyed', true],
    [ADMIN_EMAIL, 'subscription_key_set', 'gamma.keyed', false],
  ]);
  const ours = all("SELECT event_type FROM auth_events WHERE event_type LIKE 'simulator_subscription_key_%'").map((r) => r.event_type);
  expect(ours).toEqual(expect.arrayContaining([
    'simulator_subscription_key_set:gamma/gamma.keyed:with_token',
    'simulator_subscription_key_set:gamma/gamma.keyed:alone',
    'simulator_subscription_key_removed:gamma/gamma.keyed',
  ]));
  const kept = JSON.stringify(all("SELECT * FROM auth_events WHERE event_type LIKE 'simulator_%'")) + JSON.stringify(audit.body);
  expect(kept).not.toContain(beside.body.subscriptionKey);
  expect(kept).not.toContain(alone.body.subscriptionKey);
});

test('#1631: what OSCAR refuses never reaches the simulator; the simulator\'s refusals come back', async () => {
  const route = '/v1/admin/simulator/accounts/gamma/gamma-one/subscription-key';
  const refused = await asAdmin(request(app).post(route)).send({ alone: 'yes' });
  expect(refused.status).toBe(400);
  expect((await asAdmin(request(app).post('/v1/admin/simulator/accounts/Gamma!/gamma-one/subscription-key')).send({})).status).toBe(400);
  expect((await asAdmin(request(app).post('/v1/admin/simulator/accounts/gamma/a b/subscription-key')).send({})).status).toBe(400);
  expect((await asAdmin(request(app).post('/v1/admin/simulator/accounts/gamma/nobody/subscription-key')).send({})).status).toBe(404);
  expect((await asAdmin(request(app).delete('/v1/admin/simulator/accounts/gamma/nobody/subscription-key'))).status).toBe(404);
  for (const role of OTHER_ROLES) {
    const res = await request(app).post(route).set('Authorization', `Bearer ${token(role)}`).send({});
    expect(res.status).toBe(403);
  }
  const { keyView } = require('../../src/api/routes/admin-simulator').views;
  expect(() => keyView({ clientId: 'gamma-one', subscriptionKey: 'short' })).toThrow('without a usable subscription key');
  const gamma = (await asAdmin(request(app).get('/v1/admin/simulator/accounts'))).body.providers.find((p) => p.provider === 'gamma');
  expect(gamma.accounts.find((a) => a.clientId === 'gamma-one').subscriptionKey).toBe('none');
});

