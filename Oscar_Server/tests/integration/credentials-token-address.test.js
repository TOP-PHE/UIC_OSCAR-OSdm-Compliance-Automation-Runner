// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

'use strict';

/**
 * Saved OAuth2 credentials are entered for one token address (#1647).
 *
 * The client ID, the client secret and the extra credential are sent to the
 * token URL, and a save that does not name one of them keeps the one stored.
 * So a save that moves the token URL to another address (scheme, host or
 * port) names each of them that is stored, or it is refused:
 *   - on a tester's own credentials (PATCH /v1/me/credentials);
 *   - on those a Test Manager keeps for a Company API account;
 *   - and what the next token request sends is looked at, on two stand-in
 *     token services that listen on two addresses.
 */

process.env.JWT_SECRET = 'test-jwt-secret-for-token-address';

const http = require('node:http');
const crypto = require('node:crypto');
const express = require('express');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const { run, get, all, encrypt } = require('../../src/db/db');
const { setCredentials } = require('../../src/utils/testerCredentials');
const { tokenAddressRefusal } = require('../../src/api/helpers/credentialsInput');
const { tieToEndpoint } = require('../helpers/credentials');

const app = express();
app.use(express.json());
app.use('/v1/me/credentials', require('../../src/api/routes/me-credentials'));
app.use('/v1/company/api-accounts', require('../../src/api/routes/company-api-accounts'));

// ── Two token services, on two addresses ─────────────────────────────────────
const calls = [];
function service(name) {
  return http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      calls.push({ at: name, url: req.url, authorization: req.headers.authorization || '', body });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(req.url.startsWith('/osdm') ? [{ version: '3.8.0' }] : { access_token: `token-of-${name}`, token_type: 'Bearer', expires_in: 300 }));
    });
  });
}
const first = service('first');
const second = service('second');
let A;   // http://127.0.0.1:<port of the first>
let B;   // http://127.0.0.1:<port of the second>
const basic = (id, secret) => `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`;
const tokenCalls = (at) => calls.filter((c) => c.at === at && !c.url.startsWith('/osdm'));

// ── Fixtures ─────────────────────────────────────────────────────────────────
const companyId = crypto.randomUUID();
const providerId = crypto.randomUUID();
const tag = companyId.slice(0, 8);
const TM = { id: crypto.randomUUID(), email: `tm-${tag}@token-address.test`, role: 'test_manager' };
const session = (u) => `Bearer ${jwt.sign({ sub: u.id, email: u.email, companyId, role: u.role }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' })}`;

// A new tester for each test: the test route allows ten tests a minute a user.
function newTester() {
  const u = { id: crypto.randomUUID(), role: 'company_user' };
  u.email = `${u.id.slice(0, 8)}@token-address.test`;
  run(`INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, 'x', ?)`, [u.id, companyId, u.email, u.role]);
  return u;
}
const save = (u, body) => request(app).patch('/v1/me/credentials').set('Authorization', session(u)).send(body);
const tryThem = (u) => request(app).post('/v1/me/credentials/test').set('Authorization', session(u)).send();
const stored = (userId, company = companyId) => get('SELECT * FROM tester_credentials WHERE user_id = ? AND company_id = ?', [userId, company]);
const auditOf = (userId) => all('SELECT event_type FROM auth_events WHERE user_id = ?', [userId]).map((r) => r.event_type);
const entered = () => ({ auth_mode: 'oauth2', oauth_profile: 'oauth2_basic', token_url: `${A}/token`, client_id: 'first-client', client_secret: 'first-secret-value' });

beforeAll(async () => {
  await new Promise((resolve) => first.listen(0, '127.0.0.1', resolve));
  await new Promise((resolve) => second.listen(0, '127.0.0.1', resolve));
  A = `http://127.0.0.1:${first.address().port}`;
  B = `http://127.0.0.1:${second.address().port}`;
  run(`INSERT INTO companies (id, name, slug, api_base) VALUES (?, 'Token Address Co', ?, ?)`, [companyId, `ta-${tag}`, `${A}/osdm`]);
  run(`INSERT INTO companies (id, name, slug, parent_id, api_base) VALUES (?, 'Token Address Provider', ?, ?, ?)`, [providerId, `ta-p-${tag}`, companyId, `${A}/osdm`]);
  run(`INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, 'x', ?)`, [TM.id, companyId, TM.email, TM.role]);
});

afterAll(async () => {
  await new Promise((resolve) => first.close(resolve));
  await new Promise((resolve) => second.close(resolve));
});

beforeEach(() => { calls.length = 0; });

describe("a tester's own credentials", () => {
  test('a token URL on another address, alone: refused, nothing stored, nothing sent there', async () => {
    const u = newTester();
    expect((await save(u, entered())).status).toBe(200);

    const res = await save(u, { token_url: `${B}/token` });
    expect(res.status).toBe(400);
    expect(res.body.detail).toBe('The token URL is on another address than the one the saved client ID and client secret were entered for. Enter them again with this token URL, or clear the saved credentials first.');
    expect(stored(u.id).token_url).toBe(`${A}/token`);
    expect(auditOf(u.id).filter((e) => e.startsWith('me_credential_update'))).toHaveLength(1);

    expect((await tryThem(u)).body.token.ok).toBe(true);
    expect(tokenCalls('first')).toHaveLength(1);
    expect(tokenCalls('first')[0].authorization).toBe(basic('first-client', 'first-secret-value'));
    expect(calls.filter((c) => c.at === 'second')).toHaveLength(0);
  });

  test('with the client ID and the client secret entered again: saved, and only the new ones go there', async () => {
    const u = newTester();
    await save(u, entered());
    const res = await save(u, { token_url: `${B}/token`, client_id: 'second-client', client_secret: 'second-secret-value' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ token_url: `${B}/token`, has_client_id: true, has_client_secret: true });

    expect((await tryThem(u)).body.token.ok).toBe(true);
    expect(tokenCalls('first')).toHaveLength(0);
    expect(tokenCalls('second')).toHaveLength(1);
    expect(tokenCalls('second')[0].authorization).toBe(basic('second-client', 'second-secret-value'));
    expect(JSON.stringify(calls)).not.toContain(Buffer.from('first-client:first-secret-value').toString('base64'));
  });

  test('each stored one is named: one of the two is not enough, and the sentence names the other', async () => {
    const u = newTester();
    await save(u, entered());
    const onlySecret = await save(u, { token_url: `${B}/token`, client_secret: 'second-secret-value' });
    expect(onlySecret.status).toBe(400);
    expect(onlySecret.body.detail).toMatch(/^The token URL is on another address than the one the saved client ID was entered for. Enter it again /);
    const onlyId = await save(u, { token_url: `${B}/token`, client_id: 'second-client' });
    expect(onlyId.status).toBe(400);
    expect(onlyId.body.detail).toContain('the saved client secret was entered for');
    // Nothing of a refused save is kept: the first secret is still the stored one.
    expect(stored(u.id).token_url).toBe(`${A}/token`);
    await tryThem(u);
    expect(tokenCalls('first')[0].authorization).toBe(basic('first-client', 'first-secret-value'));
  });

  test('the extra credential is one of them', async () => {
    const u = newTester();
    await save(u, { ...entered(), oauth_extra: 'extra-credential-value' });
    const res = await save(u, { token_url: `${B}/token`, client_id: 'second-client', client_secret: 'second-secret-value' });
    expect(res.status).toBe(400);
    expect(res.body.detail).toContain('the saved extra credential was entered for');
    const all3 = await save(u, { token_url: `${B}/token` });
    expect(all3.body.detail).toContain('the saved client ID, client secret and extra credential were entered for');
    // Emptied counts as named.
    expect((await save(u, { token_url: `${B}/token`, client_id: 'second-client', client_secret: 'second-secret-value', oauth_extra: '' })).status).toBe(200);
    expect(stored(u.id).oauth_extra_enc).toBeNull();
  });

  test('emptying them is naming them', async () => {
    const u = newTester();
    await save(u, entered());
    const res = await save(u, { token_url: `${B}/token`, client_id: null, client_secret: null });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ token_url: `${B}/token`, has_client_id: false, has_client_secret: false });
  });

  test('another path on the same address, and the same token URL sent again, ask nothing', async () => {
    const u = newTester();
    await save(u, entered());
    // What the page sends at every save: the token URL as it is shown.
    expect((await save(u, { auth_mode: 'oauth2', oauth_profile: 'oauth2_basic', token_url: `${A}/token`, oauth_scope: 'osdm' })).status).toBe(200);
    expect((await save(u, { token_url: `${A}/realms/other/token` })).status).toBe(200);
    expect(stored(u.id).token_url).toBe(`${A}/realms/other/token`);
    await tryThem(u);
    expect(tokenCalls('first')[0].authorization).toBe(basic('first-client', 'first-secret-value'));
  });

  test('those saved while there was no token URL are tied to none', async () => {
    const u = newTester();
    setCredentials(u.id, companyId, { auth_mode: 'oauth2', client_id_enc: encrypt('early-client'), client_secret_enc: encrypt('early-secret-value') });
    tieToEndpoint(u.id);
    const res = await save(u, { token_url: `${B}/token` });
    expect(res.status).toBe(400);
    expect(res.body.detail).toBe('The saved client ID and client secret were entered while there was no token URL. Enter them again with this token URL, or clear the saved credentials first.');
    expect(stored(u.id).token_url).toBeNull();
    expect((await save(u, { token_url: `${B}/token`, client_id: 'early-client', client_secret: 'early-secret-value' })).status).toBe(200);
  });

  test('nothing stored that the token URL receives: a token URL alone is saved', async () => {
    const fresh = newTester();
    expect((await save(fresh, { token_url: `${A}/token` })).status).toBe(200);
    // A bearer token, a requestor and a subscription key go to the endpoint, never to the token URL.
    const u = newTester();
    await save(u, { auth_mode: 'bearer', access_token: 'a-bearer-token', requestor: 'req', subscription_key: 'key', token_url: `${A}/token` });
    expect((await save(u, { token_url: `${B}/token` })).status).toBe(200);
  });
});

describe('the credentials a Test Manager keeps for a Company API account', () => {
  test('the same rule, on its own route', async () => {
    const made = await request(app).post('/v1/company/api-accounts').set('Authorization', session(TM)).send({ name: `Token address ${tag}`, providers: [providerId] });
    expect(made.status).toBe(201);
    const creds = (body) => request(app).patch(`/v1/company/api-accounts/${made.body.id}/credentials`).set('Authorization', session(TM)).set('X-Provider-Id', providerId).send(body);
    expect((await creds(entered())).status).toBe(200);

    const res = await creds({ token_url: `${B}/token` });
    expect(res.status).toBe(400);
    expect(res.body.detail).toContain('the saved client ID and client secret were entered for');
    expect(stored(made.body.id, providerId).token_url).toBe(`${A}/token`);

    expect((await creds({ token_url: `${B}/token`, client_id: 'second-client', client_secret: 'second-secret-value' })).status).toBe(200);
    expect(stored(made.body.id, providerId).token_url).toBe(`${B}/token`);
  });
});

describe('what "another address" is', () => {
  const kept = { token_url: 'https://idp.provider.example/oauth/token', client_id_enc: 'x', client_secret_enc: 'y', oauth_extra_enc: null };
  const moved = (to, from = kept) => tokenAddressRefusal(from, { token_url: to });

  test('the scheme, the host and the port; never the path, the query or the case of the host', () => {
    expect(moved('https://idp.provider.example/oauth/token')).toBeNull();
    expect(moved('https://idp.provider.example/v2/token?tenant=other')).toBeNull();
    expect(moved('https://IDP.Provider.Example/oauth/token')).toBeNull();
    expect(moved('https://idp.provider.example:443/oauth/token')).toBeNull();
    expect(moved('https://idp.provider.example:8443/oauth/token')).toMatch(/another address/);
    expect(moved('http://idp.provider.example/oauth/token')).toMatch(/another address/);
    expect(moved('https://login.provider.example/oauth/token')).toMatch(/another address/);
    expect(moved('https://idp.provider.example.other.example/oauth/token')).toMatch(/another address/);
    expect(moved('https://other.example/idp.provider.example/oauth/token')).toMatch(/another address/);
  });

  test('a save that names no token URL, or a first save, is not concerned', () => {
    expect(tokenAddressRefusal(kept, { oauth_scope: 'osdm' })).toBeNull();
    expect(tokenAddressRefusal(null, { token_url: 'https://other.example/token' })).toBeNull();
    expect(tokenAddressRefusal(undefined, { token_url: 'https://other.example/token' })).toBeNull();
  });

  test('a stored token URL that does not read as an address is no address', () => {
    expect(moved('https://other.example/token', { ...kept, token_url: 'not an address' })).toMatch(/while there was no token URL/);
  });
});
