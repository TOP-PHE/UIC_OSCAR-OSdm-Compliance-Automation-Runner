// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

// #930: the accounts kept in a data folder, and the administration API the
// OSCAR server calls with its key to change them while the simulator runs.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { SECRETS, REAL_SECRETS, PROVIDERS_DIR, tempDir, writeClientsFile, basic, call, offerRequest, bookingRequest } = require('./helpers');
const { ConfigError, loadProviders, loadSettings } = require('../src/config');
const { createAccounts, ACCOUNTS_FILE, AUDIT_FILE } = require('../src/accounts');
const { createAdmin, createFailureCounter, WINDOW_MS } = require('../src/admin');
const { createTokenService } = require('../src/tokens');
const { createStore } = require('../src/store');
const { createApp } = require('../src/app');
const { createMetrics } = require('../src/metrics');
const { start } = require('../server');

const providers = loadProviders(PROVIDERS_DIR);
// The key the OSCAR server holds; the simulator only its digest.
const KEY = 'k'.repeat(20) + crypto.randomBytes(16).toString('hex');
const KEY_SHA256 = crypto.createHash('sha256').update(KEY).digest('hex');
const ACTOR = 'admin@oscar.example';

// A file's mode and text, read through one descriptor.
function modeAndText(file) {
  const fd = fs.openSync(file, 'r');
  try {
    return { mode: fs.fstatSync(fd).mode & 0o777, text: fs.readFileSync(fd, 'utf8') };
  } finally {
    fs.closeSync(fd);
  }
}

// A simulator on a data folder with the administration key, and its clock.
async function startWithData({ dataDir = tempDir(), clientsFile = writeClientsFile(REAL_SECRETS), appOptions = {}, adminOptions = {} } = {}) {
  const clock = { ms: Date.parse('2026-11-02T09:00:00Z') };
  const now = () => clock.ms;
  const accounts = createAccounts({ dataDir, providers, clientsFile, now });
  const limits = { bodyBytes: 64 * 1024, offersPerClient: 50, bookingsPerClient: 5, ttlSeconds: 3600, requestsPerMinute: 10000 };
  const app = createApp({
    providers,
    clients: accounts.clients,
    subscriptionKeys: accounts.subscriptionKeys,
    keyOnly: accounts.keyOnly,
    accounts,
    admin: createAdmin({ keySha256: KEY_SHA256, accounts, now, ...adminOptions }),
    tokens: createTokenService({ now }),
    store: createStore({ limits: { offer: 50, trip: 50, booking: 5, fulfillment: 50, idempotency: 50 }, ttlMs: 3600000, now }),
    limits,
    now,
    ...appOptions,
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  server.unref();
  server.on('connection', (socket) => socket.unref());
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base, clock, dataDir, accounts,
    close: () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }),
  };
}

// An administration request; `key: null` sends none, `actor: null` no actor.
async function request(base, method, url, { key = KEY, actor = ACTOR, body, headers = {} } = {}) {
  const h = { ...headers };
  if (key !== null) h.Authorization = `Bearer ${key}`;
  if (actor !== null) h['X-Admin-Actor'] = actor;
  if (body !== undefined) h['Content-Type'] = 'application/json';
  const res = await fetch(base + url, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : undefined };
}

async function tokenWith(base, provider, id, secret) {
  const res = await fetch(`${base}/${provider}/oauth/token`, {
    method: 'POST',
    headers: { Authorization: basic({ client_id: id, client_secret: secret }), 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=client_credentials',
  });
  return { status: res.status, token: (await res.json()).access_token };
}

const versions = (base, provider, token) => call(base, token, 'GET', `/${provider}/versions`);

test('the first start with a data folder imports the clients file: digests only, one audit line', async () => {
  const dataDir = tempDir();
  const clientsFile = writeClientsFile(REAL_SECRETS);
  const accounts = createAccounts({ dataDir, providers, clientsFile, now: () => Date.parse('2026-11-02T09:00:00Z') });
  const total = Object.values(REAL_SECRETS).reduce((n, list) => n + list.length, 0);
  assert.equal(accounts.imported, total);
  assert.equal(accounts.count(), total);
  const { mode, text } = modeAndText(path.join(dataDir, ACCOUNTS_FILE));
  for (const list of Object.values(REAL_SECRETS)) for (const c of list) assert.equal(text.includes(c.client_secret), false);
  assert.equal(mode, 0o600);
  assert.deepEqual(accounts.auditTail().map((e) => e.action), ['imported_clients_file']);
  // The next start reads the data folder and leaves the clients file alone,
  // even when it has changed since.
  fs.writeFileSync(clientsFile, JSON.stringify({ alpha: [SECRETS.alpha[0]] }));
  const again = createAccounts({ dataDir, providers, clientsFile });
  assert.equal(again.imported, null);
  assert.equal(again.count(), total);
});

test('a data folder that is missing stops the start with a message', () => {
  const missing = path.join(tempDir(), 'none');
  assert.throws(() => createAccounts({ dataDir: missing, providers }), (e) => e instanceof ConfigError && /does not exist/.test(e.message));
});

test('an accounts file that is wrong stops the start', () => {
  const cases = [
    ['{', /not valid JSON/],
    [JSON.stringify({ format: 2, providers: {} }), /format 1/],
    [JSON.stringify({ format: 1, providers: { nobody: [] } }), /unknown provider/],
    [JSON.stringify({ format: 1, providers: { alpha: [{ clientId: 'a:b', secretSha256: '0'.repeat(64), createdAt: 1 }] } }), /not valid/],
    [JSON.stringify({ format: 1, providers: { alpha: [{ clientId: 'abc', secretSha256: 'x', createdAt: 1 }] } }), /not valid/],
    [JSON.stringify({ format: 1, providers: { alpha: [1, 2].map(() => ({ clientId: 'abc', secretSha256: '0'.repeat(64), createdAt: 1 })) } }), /twice/],
  ];
  for (const [content, message] of cases) {
    const dataDir = tempDir();
    fs.writeFileSync(path.join(dataDir, ACCOUNTS_FILE), content);
    assert.throws(() => createAccounts({ dataDir, providers }), (e) => e instanceof ConfigError && message.test(e.message));
  }
});

test('with a data folder the server needs accounts or the key, and names what it did', async (t) => {
  const empty = tempDir();
  assert.throws(() => start({ SIM_PORT: '0', SIM_DATA_DIR: empty, SIM_CLIENTS_FILE: path.join(empty, 'none.json') }), /no account/);
  const lines = [];
  t.mock.method(console, 'log', (line) => lines.push(line));
  const keyed = start({ SIM_PORT: '0', SIM_DATA_DIR: empty, SIM_CLIENTS_FILE: path.join(empty, 'none.json'), SIM_ADMIN_KEY_SHA256: KEY_SHA256 });
  await new Promise((resolve) => keyed.on('listening', resolve));
  keyed.close();
  const server = start({ SIM_PORT: '0', SIM_DATA_DIR: tempDir(), SIM_CLIENTS_FILE: writeClientsFile(REAL_SECRETS) });
  await new Promise((resolve) => server.on('listening', resolve));
  server.close();
  assert.ok(lines.some((l) => /^Imported \d+ accounts from /.test(l)), lines.join('\n'));
  assert.ok(lines.some((l) => /administration API is closed/.test(l)), lines.join('\n'));
});

// #1283: the server hands SIM_HOST_PROC to its metrics. The folder holds a
// meminfo of its own; SIM_HOST_PROC takes a POSIX path, so on Windows the
// folder is named from the root of the current drive.
test('the server reads the host where SIM_HOST_PROC says', async (t) => {
  const dir = tempDir();
  if (path.parse(dir).root.toLowerCase() !== path.parse(process.cwd()).root.toLowerCase()) {
    t.skip('the temporary folder is on another drive');
    return;
  }
  fs.writeFileSync(path.join(dir, 'meminfo'), 'MemTotal: 1234 kB\nMemAvailable: 1000 kB\nSwapTotal: 0 kB\nSwapFree: 0 kB\n');
  const server = start({
    SIM_PORT: '0', SIM_DATA_DIR: tempDir(), SIM_CLIENTS_FILE: writeClientsFile(REAL_SECRETS),
    SIM_ADMIN_KEY_SHA256: KEY_SHA256, SIM_HOST_PROC: dir.slice(path.parse(dir).root.length - 1).replaceAll('\\', '/'),
  });
  await new Promise((resolve) => server.on('listening', resolve));
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/admin/api/metrics`, {
      headers: { Authorization: `Bearer ${KEY}`, 'X-Admin-Actor': ACTOR },
    });
    assert.equal(res.status, 200);
    const { host } = await res.json();
    assert.equal(host.memoryTotal, 1234 * 1024);
    assert.equal(host.load, null);
  } finally {
    server.close();
  }
});

test('the key setting is the SHA-256 of the key, and it needs a data folder', () => {
  assert.equal(loadSettings({ SIM_DATA_DIR: '/d', SIM_ADMIN_KEY_SHA256: KEY_SHA256.toUpperCase() }, '/b').adminKeySha256, KEY_SHA256);
  assert.equal(loadSettings({}, '/b').adminKeySha256, null);
  assert.throws(() => loadSettings({ SIM_DATA_DIR: '/d', SIM_ADMIN_KEY_SHA256: KEY }, '/b'), /64 hex characters/);
  assert.throws(() => loadSettings({ SIM_ADMIN_KEY_SHA256: KEY_SHA256 }, '/b'), /needs SIM_DATA_DIR/);
});

test('"admin" cannot be a provider key', () => {
  const { checkProvider } = require('../src/config');
  assert.throws(() => checkProvider('admin', {}), /not a usable provider key/);
});

test('without the key there is no administration API: /admin is a 404 like any unknown path', async () => {
  const { startSimulator } = require('./helpers');
  const sim = await startSimulator();
  try {
    assert.equal((await request(sim.base, 'GET', '/admin/api/accounts')).status, 404);
  } finally {
    await sim.close();
  }
});

test('only the key opens the API; an OSDM token does not, and the key does not open the OSDM API', async () => {
  const sim = await startWithData();
  try {
    for (const key of [null, '', 'wrong', `${KEY}x`, KEY.slice(1), KEY_SHA256]) {
      const res = await request(sim.base, 'GET', '/admin/api/accounts', { key });
      assert.equal(res.status, 401, String(key));
      assert.equal(res.body.code, 'ADMIN_KEY_REFUSED');
    }
    const { token } = await tokenWith(sim.base, 'alpha', SECRETS.alpha[0].client_id, SECRETS.alpha[0].client_secret);
    assert.equal((await request(sim.base, 'GET', '/admin/api/accounts', { key: token })).status, 401);
    assert.equal((await versions(sim.base, 'alpha', KEY)).status, 401);
    assert.equal((await request(sim.base, 'GET', '/admin/api/accounts')).status, 200);
  } finally {
    await sim.close();
  }
});

test('a request names its administrator in printable text', async () => {
  const sim = await startWithData();
  try {
    for (const actor of [null, '', 'a'.repeat(121), 'line\u00e9']) {
      const res = await request(sim.base, 'GET', '/admin/api/accounts', { actor });
      assert.equal(res.status, 400, JSON.stringify(actor));
      assert.equal(res.body.code, 'ADMIN_ACTOR');
    }
  } finally {
    await sim.close();
  }
});

test('wrong keys are limited per address: after ten, a wrong key gets 429 for 15 minutes, and the right key is answered', async () => {
  const sim = await startWithData();
  try {
    const wrong = (key = 'wrong') => request(sim.base, 'GET', '/admin/api/accounts', { key });
    for (let i = 0; i < 10; i += 1) assert.equal((await wrong(`wrong${i}`)).status, 401);
    const blocked = await wrong();
    assert.equal(blocked.status, 429);
    assert.equal(blocked.body.code, 'TOO_MANY_ATTEMPTS');
    assert.equal(blocked.headers.get('retry-after'), '900');
    // A missing key is refused as a wrong one is.
    assert.equal((await wrong(null)).status, 429);
    // The right key is answered: its address may be another caller's too...
    const right = await request(sim.base, 'GET', '/admin/api/accounts');
    assert.equal(right.status, 200);
    assert.ok(right.body.providers, 'the accounts, as on any day');
    // ... and it does not end the count of that address.
    assert.equal((await wrong()).status, 429);
    sim.clock.ms += 15 * 60 * 1000;
    assert.equal((await wrong()).status, 401, 'the window turned');
    assert.equal((await request(sim.base, 'GET', '/admin/api/accounts')).status, 200);
  } finally {
    await sim.close();
  }
});

test('a body is JSON: a form post is refused', async () => {
  const sim = await startWithData();
  try {
    const res = await fetch(`${sim.base}/admin/api/accounts/alpha`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${KEY}`, 'X-Admin-Actor': ACTOR, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'clientId=alpha.form',
    });
    assert.equal(res.status, 415);
    assert.equal(sim.accounts.clients.get('alpha').has('alpha.form'), false);
  } finally {
    await sim.close();
  }
});

test('the accounts list names every provider and account, never a secret or a digest', async () => {
  const sim = await startWithData();
  try {
    await tokenWith(sim.base, 'beta', SECRETS.beta[0].client_id, SECRETS.beta[0].client_secret);
    const { body } = await request(sim.base, 'GET', '/admin/api/accounts');
    assert.deepEqual(body.providers.map((p) => p.provider), [...providers.keys()]);
    const beta = body.providers.find((p) => p.provider === 'beta');
    assert.equal(beta.osdmVersion, '3.7.0');
    assert.deepEqual(beta.accounts.map((a) => a.clientId), ['beta-one', 'same-id']);
    assert.equal(beta.accounts[0].lastTokenAt, '2026-11-02T09:00:00.000Z');
    assert.equal(beta.accounts[1].lastTokenAt, null);
    const text = JSON.stringify(body);
    for (const list of Object.values(REAL_SECRETS)) for (const c of list) assert.equal(text.includes(c.client_secret), false);
    assert.equal(/[0-9a-f]{64}/.test(text), false);
  } finally {
    await sim.close();
  }
});

test('an added account works at once; its secret is answered once and stored as a digest', async () => {
  const sim = await startWithData();
  try {
    const named = await request(sim.base, 'POST', '/admin/api/accounts/gamma', { body: { clientId: 'gamma.partner' } });
    assert.equal(named.status, 201);
    assert.equal(named.body.clientId, 'gamma.partner');
    assert.match(named.body.clientSecret, /^[0-9a-f]{64}$/);
    const { status, token } = await tokenWith(sim.base, 'gamma', 'gamma.partner', named.body.clientSecret);
    assert.equal(status, 200);
    assert.equal((await versions(sim.base, 'gamma', token)).status, 200);
    // Named in the make-clients.js way when no id is given.
    const t1 = await request(sim.base, 'POST', '/admin/api/accounts/gamma', { body: {} });
    const m1 = await request(sim.base, 'POST', '/admin/api/accounts/gamma', { body: { kind: 'tstmgr' } });
    const t2 = await request(sim.base, 'POST', '/admin/api/accounts/gamma');
    assert.deepEqual([t1.body.clientId, m1.body.clientId, t2.body.clientId], ['gamma.tst01', 'gamma.tstmgr01', 'gamma.tst02']);
    // Kept across a restart, as digests.
    const text = fs.readFileSync(path.join(sim.dataDir, ACCOUNTS_FILE), 'utf8');
    assert.equal(text.includes(named.body.clientSecret), false);
    const reread = createAccounts({ dataDir: sim.dataDir, providers });
    assert.ok(reread.clients.get('gamma').has('gamma.partner'));
  } finally {
    await sim.close();
  }
});

test('a provider added after the data folder was made has no account until one is added, then it works (#1556)', async () => {
  // The installed simulator's accounts were imported before eta existed.
  const { eta, ...before } = REAL_SECRETS;
  assert.ok(eta, 'eta is a shipped provider');
  const sim = await startWithData({ clientsFile: writeClientsFile(before) });
  try {
    const listed = (await request(sim.base, 'GET', '/admin/api/accounts')).body.providers.find((p) => p.provider === 'eta');
    assert.deepEqual({ ...listed, accounts: listed.accounts.length }, { provider: 'eta', name: 'Eta Rail', osdmVersion: '3.11.0', accounts: 0 });
    const added = await request(sim.base, 'POST', '/admin/api/accounts/eta', { body: { kind: 'tstmgr' } });
    assert.equal(added.status, 201);
    assert.equal(added.body.clientId, 'eta.tstmgr01');
    const { status, token } = await tokenWith(sim.base, 'eta', added.body.clientId, added.body.clientSecret);
    assert.equal(status, 200);
    assert.deepEqual((await versions(sim.base, 'eta', token)).body, [{ version: '3.11.0' }]);
  } finally {
    await sim.close();
  }
});

test('an account that cannot be made is refused, and nothing is written', async () => {
  const sim = await startWithData();
  try {
    const before = fs.readFileSync(path.join(sim.dataDir, ACCOUNTS_FILE), 'utf8');
    const cases = [
      ['/admin/api/accounts/alpha', { clientId: 'alpha-one' }, 409, 'ACCOUNT_EXISTS'],
      ['/admin/api/accounts/alpha', { clientId: 'has:colon' }, 400, 'INVALID_CLIENT_ID'],
      ['/admin/api/accounts/alpha', { clientId: 'a b c' }, 400, 'INVALID_CLIENT_ID'],
      ['/admin/api/accounts/alpha', { clientId: 42 }, 400, 'INVALID_CLIENT_ID'],
      ['/admin/api/accounts/alpha', { kind: 'root' }, 400, 'INVALID_KIND'],
      ['/admin/api/accounts/nobody', {}, 404, 'UNKNOWN_PROVIDER'],
      ['/admin/api/accounts/plain', {}, 404, 'UNKNOWN_PROVIDER'],
    ];
    for (const [url, body, status, code] of cases) {
      const res = await request(sim.base, 'POST', url, { body });
      assert.equal(res.status, status, `${url} ${JSON.stringify(body)}`);
      assert.equal(res.body.code, code);
    }
    assert.equal((await request(sim.base, 'DELETE', '/admin/api/accounts/alpha/nobody')).status, 404);
    assert.equal((await request(sim.base, 'POST', '/admin/api/accounts/alpha/nobody/reset-secret')).status, 404);
    assert.equal(fs.readFileSync(path.join(sim.dataDir, ACCOUNTS_FILE), 'utf8'), before);
  } finally {
    await sim.close();
  }
});

test('a reset secret ends the old secret and its tokens; the other accounts and their bookings stay', async () => {
  const sim = await startWithData();
  try {
    const [one, two] = SECRETS.alpha;
    const oldToken = (await tokenWith(sim.base, 'alpha', one.client_id, one.client_secret)).token;
    const otherToken = (await tokenWith(sim.base, 'alpha', two.client_id, two.client_secret)).token;
    const offers = (await call(sim.base, otherToken, 'POST', '/alpha/offers', offerRequest())).body.offers;
    const booking = (await call(sim.base, otherToken, 'POST', '/alpha/bookings', bookingRequest(offers[0]))).body.booking;
    const reset = await request(sim.base, 'POST', `/admin/api/accounts/alpha/${one.client_id}/reset-secret`);
    assert.equal(reset.status, 200);
    assert.notEqual(reset.body.clientSecret, one.client_secret);
    // Same clock millisecond: the tag of the secret, not the time, ends the old token.
    assert.equal((await versions(sim.base, 'alpha', oldToken)).status, 401);
    assert.equal((await tokenWith(sim.base, 'alpha', one.client_id, one.client_secret)).status, 401);
    const fresh = await tokenWith(sim.base, 'alpha', one.client_id, reset.body.clientSecret);
    assert.equal((await versions(sim.base, 'alpha', fresh.token)).status, 200);
    assert.equal((await versions(sim.base, 'alpha', otherToken)).status, 200);
    assert.equal((await call(sim.base, otherToken, 'GET', `/alpha/bookings/${booking.id}`)).status, 200);
  } finally {
    await sim.close();
  }
});

test('a deleted account loses its tokens, and an account made again with its id does not get them back', async () => {
  const sim = await startWithData();
  try {
    const { client_id: id, client_secret: secret } = SECRETS.gamma[0];
    const token = (await tokenWith(sim.base, 'gamma', id, secret)).token;
    const deleted = await request(sim.base, 'DELETE', `/admin/api/accounts/gamma/${id}`);
    assert.deepEqual(deleted.body, { provider: 'gamma', clientId: id, deleted: true });
    assert.equal((await versions(sim.base, 'gamma', token)).status, 401);
    assert.equal((await tokenWith(sim.base, 'gamma', id, secret)).status, 401);
    const again = await request(sim.base, 'POST', '/admin/api/accounts/gamma', { body: { clientId: id } });
    assert.equal(again.status, 201);
    assert.equal((await versions(sim.base, 'gamma', token)).status, 401);
    // The same id on another provider is another account, untouched.
    const beta = await tokenWith(sim.base, 'beta', 'same-id', SECRETS.beta[1].client_secret);
    await request(sim.base, 'DELETE', '/admin/api/accounts/alpha/same-id');
    assert.equal((await versions(sim.base, 'beta', beta.token)).status, 200);
  } finally {
    await sim.close();
  }
});

test('every change is in the audit, with the OSCAR administrator who asked, and no secret', async () => {
  const sim = await startWithData();
  try {
    await request(sim.base, 'GET', '/admin/api/accounts', { key: 'wrong' });
    const added = await request(sim.base, 'POST', '/admin/api/accounts/beta', { body: { clientId: 'beta.new' } });
    const reset = await request(sim.base, 'POST', '/admin/api/accounts/beta/beta.new/reset-secret', { actor: 'other@oscar.example' });
    await request(sim.base, 'DELETE', '/admin/api/accounts/beta/beta.new');
    const { body } = await request(sim.base, 'GET', '/admin/api/audit');
    assert.deepEqual(body.entries.map((e) => [e.action, e.by]), [
      ['account_deleted', ACTOR], ['secret_reset', 'other@oscar.example'], ['account_added', ACTOR],
      ['admin_key_refused', '?'], ['imported_clients_file', 'system'],
    ]);
    assert.equal(body.entries[0].clientId, 'beta.new');
    const text = fs.readFileSync(path.join(sim.dataDir, AUDIT_FILE), 'utf8');
    for (const s of [added.body.clientSecret, reset.body.clientSecret, KEY]) assert.equal(text.includes(s), false);
  } finally {
    await sim.close();
  }
});

test('the routes answer 404 and 405 like the rest of the simulator', async () => {
  const sim = await startWithData();
  try {
    assert.equal((await request(sim.base, 'GET', '/admin')).status, 404);
    assert.equal((await request(sim.base, 'GET', '/admin/api/nothing')).status, 404);
    assert.equal((await request(sim.base, 'PUT', '/admin/api/accounts')).status, 405);
    assert.equal((await request(sim.base, 'GET', '/admin/api/accounts/alpha/alpha-one/reset-secret')).status, 405);
    assert.equal((await request(sim.base, 'POST', '/admin/api/accounts/alpha/alpha-one/other')).status, 404);
  } finally {
    await sim.close();
  }
});


// ── #1464: who may call, and what refusals leave behind ─────────────────────

test('SIM_ADMIN_ADDRESSES: only the addresses listed reach the administration API', async () => {
  const sim = await startWithData({ appOptions: { trustProxy: true, adminAddresses: ['203.0.113.10', '2001:db8::10'] } });
  try {
    const from = (address, key = KEY) => request(sim.base, 'GET', '/admin/api/accounts', { key, headers: { 'X-Forwarded-For': address } });
    assert.equal((await from('203.0.113.10')).status, 200);
    assert.equal((await from('2001:DB8::10')).status, 200);
    // Another address gets what a simulator without the API answers, with the right key too...
    const other = await from('198.51.100.7');
    assert.equal(other.status, 404);
    assert.equal(other.body.code, 'NOT_FOUND');
    // ... and its wrong keys are neither counted nor written.
    for (let i = 0; i < 15; i += 1) assert.equal((await from('198.51.100.7', 'wrong')).status, 404);
    assert.equal(sim.accounts.auditTail().some((e) => e.action === 'admin_key_refused'), false);
    // The OSDM routes are open to every address, as before.
    const { token } = await tokenWith(sim.base, 'gamma', SECRETS.gamma[0].client_id, SECRETS.gamma[0].client_secret);
    assert.equal((await versions(sim.base, 'gamma', token)).status, 200);
  } finally {
    await sim.close();
  }
  assert.deepEqual(loadSettings({}, '/b').adminAddresses, []);
  assert.deepEqual(loadSettings({ SIM_ADMIN_ADDRESSES: '203.0.113.10 2001:DB8::10' }, '/b').adminAddresses, ['203.0.113.10', '2001:db8::10']);
  assert.throws(() => loadSettings({ SIM_ADMIN_ADDRESSES: 'oscar.example.org' }, '/b'), /SIM_ADMIN_ADDRESSES must list IP addresses only/);
});

test('refused keys: an address is blocked for its own failures only, and the table never refuses a new one', () => {
  const clock = { ms: 0 };
  const failures = createFailureCounter(3, () => clock.ms);
  assert.equal(failures.blocked('198.51.100.7'), false);
  assert.deepEqual([1, 2, 3].map(() => failures.fail('198.51.100.7')), [1, 2, 3]);
  assert.equal(failures.blocked('198.51.100.7'), true);
  // More addresses fail than the table follows.
  for (let i = 0; i < 10500; i += 1) failures.fail(`10.1.${(i >> 8) & 255}.${i & 255}`);
  assert.equal(failures.blocked('203.0.113.10'), false, 'an address that never failed is not blocked');
  // An IPv6 caller is one caller whatever address of its /64 it uses.
  failures.fail('2001:db8:1:2::1');
  failures.fail('2001:db8:1:2::2');
  assert.equal(failures.fail('2001:db8:1:2::3'), 3);
  assert.equal(failures.blocked('2001:db8:1:2::ffff'), true);
  clock.ms = 15 * 60 * 1000;
  assert.equal(failures.blocked('2001:db8:1:2::ffff'), false, 'the window turned');
});

test('refused keys: the journal takes one line a window, the first, whatever the address', () => {
  const clock = { ms: 1000 };
  const lines = createFailureCounter(10, () => clock.ms);
  // The first of the window is written, and says when the window ends; no other is.
  assert.equal(lines.written(), 1000 + WINDOW_MS);
  assert.deepEqual([1, 2, 3].map(() => lines.written()), [null, null, null]);
  clock.ms = 1000 + WINDOW_MS - 1;
  assert.equal(lines.written(), null, 'the window has not turned');
  // A new window: one line again, the first.
  clock.ms = 1000 + WINDOW_MS;
  assert.equal(lines.written(), 1000 + 2 * WINDOW_MS);
  assert.equal(lines.written(), null);
  assert.equal(WINDOW_MS, 15 * 60 * 1000);
  // A first refused key that comes in the middle of a window: no other until that window ends.
  const late = createFailureCounter(10, () => clock.ms);
  const opened = clock.ms;
  clock.ms += 5 * 60 * 1000;
  assert.equal(late.written(), opened + WINDOW_MS);
});

test('refused keys: one line of the journal a window; each is a line of the log and is counted', async () => {
  const logged = [];
  const metrics = createMetrics({ version: 'test' });
  const sim = await startWithData({ appOptions: { trustProxy: true }, adminOptions: { log: (entry) => logged.push(entry), metrics } });
  const from = (address, key = 'wrong') => request(sim.base, 'GET', '/admin/api/accounts', { key, headers: { 'X-Forwarded-For': address } });
  const refusals = () => sim.accounts.auditTail().filter((e) => e.action === 'admin_key_refused');
  try {
    for (let i = 0; i < 12; i += 1) await from('198.51.100.7');
    // Twelve refused keys of an address: one line, of the first, which says until when no other is written.
    assert.deepEqual(refusals().map((e) => [e.by, e.address, e.until]), [['?', '198.51.100.7', new Date(sim.clock.ms + WINDOW_MS).toISOString()]]);
    // Other addresses in the same window: no line more.
    for (const address of ['203.0.113.10', '203.0.113.11', '2001:db8::5']) assert.equal((await from(address)).status, 401);
    assert.equal(refusals().length, 1);
    assert.equal(sim.accounts.auditTail().some((e) => e.action === 'admin_key_refusals_not_written'), false);
    // The log has each refusal with its address and its count for that address; a caller past its limit is not counted for it.
    assert.deepEqual(logged.map((entry) => [entry.adminKeyRefused.address, entry.adminKeyRefused.count]), [
      ...Array.from({ length: 10 }, (_, i) => ['198.51.100.7', i + 1]),
      ['203.0.113.10', 1], ['203.0.113.11', 1], ['2001:db8::5', 1],
    ]);
    assert.deepEqual(metrics.snapshot().adminKeys, { refused: 13, blocked: 2 });
    // Blocked as before: a wrong key gets 429 from that address.
    assert.equal((await from('198.51.100.7')).status, 429);
    assert.deepEqual(metrics.snapshot().adminKeys, { refused: 13, blocked: 3 });
    // The right key from it is answered, and leaves no line of a refusal, nor a count.
    assert.equal((await from('198.51.100.7', KEY)).status, 200);
    assert.equal(refusals().length, 1);
    assert.equal(logged.length, 13);
    assert.deepEqual(metrics.snapshot().adminKeys, { refused: 13, blocked: 3 });
    // The journal holds: the line is tied like any other.
    assert.equal(sim.accounts.check().journal.state, 'whole');
    // The next window: its first refused key is written, one line again.
    sim.clock.ms += WINDOW_MS;
    assert.equal((await from('203.0.113.99')).status, 401);
    assert.equal((await from('198.51.100.7')).status, 401, 'the window turned for that address too');
    assert.deepEqual(refusals().map((e) => e.address), ['203.0.113.99', '198.51.100.7']);
    assert.equal(refusals()[0].until, new Date(sim.clock.ms + WINDOW_MS).toISOString());
  } finally {
    await sim.close();
  }
});

test('refused keys: without a log or the metrics, the refusal is answered the same', async () => {
  const sim = await startWithData();
  try {
    for (let i = 0; i < 10; i += 1) assert.equal((await request(sim.base, 'GET', '/admin/api/accounts', { key: 'wrong' })).status, 401);
    assert.equal((await request(sim.base, 'GET', '/admin/api/accounts', { key: 'wrong' })).status, 429);
    assert.equal(sim.accounts.auditTail().filter((e) => e.action === 'admin_key_refused').length, 1);
  } finally {
    await sim.close();
  }
});

test('an account cannot take a name every object has a member of', async () => {
  const sim = await startWithData();
  try {
    for (const clientId of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) {
      const refused = await request(sim.base, 'POST', '/admin/api/accounts/gamma', { body: { clientId } });
      assert.equal(refused.status, 400, clientId);
      assert.equal(refused.body.code, 'INVALID_CLIENT_ID');
    }
    assert.equal((await request(sim.base, 'POST', '/admin/api/accounts/gamma', { body: { clientId: 'proto-typical' } })).status, 201);
  } finally {
    await sim.close();
  }
});

// #1631: an account's subscription key, given and taken back by OSCAR.
test('a subscription key: given beside the token or alone, shown once, kept as its SHA-256, removed', async () => {
  const sim = await startWithData();
  try {
    const [one, two] = SECRETS.alpha;
    const route = `/admin/api/accounts/alpha/${one.client_id}/subscription-key`;
    const stateOf = async (id) => (await request(sim.base, 'GET', '/admin/api/accounts')).body.providers
      .find((p) => p.provider === 'alpha').accounts.find((a) => a.clientId === id).subscriptionKey;
    const withKey = (key, token) => fetch(`${sim.base}/alpha/versions`, {
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), 'Ocp-Apim-Subscription-Key': key },
    });
    assert.equal(await stateOf(one.client_id), 'none');

    // Beside the token: the token alone is refused, so is the key alone.
    const first = await request(sim.base, 'POST', route, { body: {} });
    assert.equal(first.status, 200);
    assert.match(first.body.subscriptionKey, /^[0-9a-f]{64}$/);
    assert.equal(first.body.alone, false);
    assert.equal(await stateOf(one.client_id), 'withToken');
    const token = (await tokenWith(sim.base, 'alpha', one.client_id, one.client_secret)).token;
    assert.equal((await versions(sim.base, 'alpha', token)).status, 401);
    assert.equal((await withKey(first.body.subscriptionKey, token)).status, 200);
    assert.equal((await withKey(first.body.subscriptionKey)).status, 401);

    // Alone: a new key replaces the first, which stops working.
    const alone = await request(sim.base, 'POST', route, { body: { alone: true } });
    assert.equal(alone.status, 200);
    assert.equal(alone.body.alone, true);
    assert.notEqual(alone.body.subscriptionKey, first.body.subscriptionKey);
    assert.equal(await stateOf(one.client_id), 'alone');
    assert.equal((await withKey(alone.body.subscriptionKey)).status, 200);
    assert.equal((await withKey(first.body.subscriptionKey)).status, 401);
    // The other account is untouched.
    assert.equal(await stateOf(two.client_id), 'none');
    const other = (await tokenWith(sim.base, 'alpha', two.client_id, two.client_secret)).token;
    assert.equal((await versions(sim.base, 'alpha', other)).status, 200);

    // Kept as its SHA-256, and read back at the next start.
    const text = fs.readFileSync(path.join(sim.dataDir, ACCOUNTS_FILE), 'utf8');
    const stored = JSON.parse(text).providers.alpha.find((a) => a.clientId === one.client_id);
    assert.equal(stored.subscriptionKeySha256, crypto.createHash('sha256').update(alone.body.subscriptionKey).digest('hex'));
    assert.equal(stored.keyOnly, true);
    assert.equal(text.includes(alone.body.subscriptionKey), false);
    const again = createAccounts({ dataDir: sim.dataDir, providers });
    assert.deepEqual([...again.keyOnly.get('alpha')], [one.client_id]);

    // Removed: the token alone works again, the key no more.
    const removed = await request(sim.base, 'DELETE', route);
    assert.equal(removed.status, 200);
    assert.deepEqual(removed.body, { provider: 'alpha', clientId: one.client_id, subscriptionKey: 'none' });
    assert.equal(await stateOf(one.client_id), 'none');
    assert.equal((await versions(sim.base, 'alpha', token)).status, 200);
    assert.equal((await withKey(alone.body.subscriptionKey)).status, 401);

    // Audited with the administrator, never with a key.
    const lines = fs.readFileSync(path.join(sim.dataDir, AUDIT_FILE), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const keyLines = lines.filter((l) => l.action.startsWith('subscription_key_'));
    assert.deepEqual(keyLines.map((l) => [l.by, l.action, l.provider, l.clientId, l.alone]), [
      [ACTOR, 'subscription_key_set', 'alpha', one.client_id, false],
      [ACTOR, 'subscription_key_set', 'alpha', one.client_id, true],
      [ACTOR, 'subscription_key_removed', 'alpha', one.client_id, undefined],
    ]);
    const audit = fs.readFileSync(path.join(sim.dataDir, AUDIT_FILE), 'utf8');
    assert.equal(audit.includes(alone.body.subscriptionKey) || audit.includes(first.body.subscriptionKey), false);
  } finally {
    await sim.close();
  }
});

test('a subscription key: what the route refuses changes nothing', async () => {
  const sim = await startWithData();
  try {
    const [one] = SECRETS.alpha;
    const route = `/admin/api/accounts/alpha/${one.client_id}/subscription-key`;
    assert.equal((await request(sim.base, 'POST', route, { body: { alone: 'yes' } })).status, 400);
    assert.equal((await request(sim.base, 'GET', route)).status, 405);
    assert.equal((await request(sim.base, 'POST', '/admin/api/accounts/alpha/nobody/subscription-key', { body: {} })).status, 404);
    assert.equal((await request(sim.base, 'DELETE', '/admin/api/accounts/alpha/nobody/subscription-key')).status, 404);
    assert.equal((await request(sim.base, 'POST', '/admin/api/accounts/agnostos/x-one/subscription-key', { body: {} })).status, 404);
    assert.equal((await request(sim.base, 'POST', route, { body: {}, key: 'wrong-key-of-twenty-chars' })).status, 401);
    const state = (await request(sim.base, 'GET', '/admin/api/accounts')).body.providers
      .find((p) => p.provider === 'alpha').accounts.find((a) => a.clientId === one.client_id).subscriptionKey;
    assert.equal(state, 'none');
  } finally {
    await sim.close();
  }
});

// #1683: the journal can be checked, and the accounts are compared with it.
test('the journal an administrator reads comes with what its check finds, made at that read', async () => {
  const sim = await startWithData();
  try {
    const before = await request(sim.base, 'GET', '/admin/api/audit');
    assert.equal(before.status, 200);
    assert.deepEqual([before.body.check.journal.state, before.body.check.journal.breaks], ['whole', 0]);
    assert.deepEqual(before.body.check.accounts.counts, { no_line: 0, changed: 0, missing: 0 });
    assert.deepEqual(before.body.check.accounts.differences, []);
    for (const entry of before.body.entries) assert.equal('tie' in entry || 'state' in entry || 'states' in entry, false);

    // The accounts file changed by hand while the simulator runs: the next read names the account.
    const file = path.join(sim.dataDir, ACCOUNTS_FILE);
    const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
    stored.providers.alpha[0].secretSha256 = 'cd'.repeat(32);
    fs.writeFileSync(file, JSON.stringify(stored));
    const after = await request(sim.base, 'GET', '/admin/api/audit');
    assert.deepEqual(after.body.check.accounts.differences, [{ provider: 'alpha', clientId: stored.providers.alpha[0].clientId, kind: 'changed' }]);
    assert.equal(JSON.stringify(after.body.check).includes('cd'.repeat(32)), false);
    // Refused without the key, as the rest of the administration.
    assert.equal((await request(sim.base, 'GET', '/admin/api/audit', { key: 'wrong' })).status, 401);
  } finally {
    await sim.close();
  }
});

test('the server checks the journal at its start, gives the result with its metrics and writes each line\'s place in its log', async (t) => {
  const lines = [];
  t.mock.method(console, 'log', (line) => lines.push(line));
  const server = start({ SIM_PORT: '0', SIM_DATA_DIR: tempDir(), SIM_CLIENTS_FILE: writeClientsFile(REAL_SECRETS), SIM_ADMIN_KEY_SHA256: KEY_SHA256 });
  await new Promise((resolve) => server.on('listening', resolve));
  try {
    const headers = { Authorization: `Bearer ${KEY}`, 'X-Admin-Actor': ACTOR };
    const base = `http://127.0.0.1:${server.address().port}`;
    const metrics = await (await fetch(`${base}/admin/api/metrics`, { headers })).json();
    assert.deepEqual([metrics.journal.state, metrics.journal.breaks, metrics.journal.tied], ['whole', 0, 1]);
    assert.deepEqual([metrics.journal.accounts.no_line, metrics.journal.accounts.changed, metrics.journal.accounts.missing], [0, 0, 0]);
    assert.equal(Number.isFinite(metrics.journal.checkedAtSeconds), true);
    assert.ok(lines.some((l) => /^\S+ journal seq=1 action=imported_clients_file tie=[0-9a-f]{64}$/.test(l)), lines.join('\n'));
    // A change through the API: its line's place is logged too, never a secret.
    const added = await (await fetch(`${base}/admin/api/accounts/beta`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ clientId: 'beta.logged' }) })).json();
    assert.ok(lines.some((l) => /^\S+ journal seq=2 action=account_added tie=[0-9a-f]{64}$/.test(l)), lines.join('\n'));
    assert.equal(lines.some((l) => String(l).includes(added.clientSecret)), false);
    // #1723: a refused key is a line of the log and a count of the metrics; the journal takes the first of the window.
    for (let i = 0; i < 3; i += 1) assert.equal((await fetch(`${base}/admin/api/accounts`, { headers: { Authorization: 'Bearer wrong' } })).status, 401);
    assert.deepEqual(lines.filter((l) => / admin key refused /.test(l)).map((l) => l.replace(/^\S+ /, '')), [1, 2, 3].map((n) => `admin key refused address=127.0.0.1 count=${n}`));
    assert.equal(lines.filter((l) => / journal seq=\d+ action=admin_key_refused /.test(l)).length, 1);
    const after = await (await fetch(`${base}/admin/api/metrics`, { headers })).json();
    assert.deepEqual(after.adminKeys, { refused: 3, blocked: 0 });
    assert.equal(after.journal.state, 'whole');
  } finally {
    server.close();
  }
});
