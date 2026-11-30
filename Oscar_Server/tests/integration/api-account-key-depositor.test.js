// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * api-account-key-depositor.test.js — #1489: a public key of a Company API
 * account is usable only while whoever deposited it is still an active Test
 * Manager who may use the account's company, as a read-only API key is
 * (#503, api-keys.test.js). It holds for a token request signed with the key
 * and for a token already obtained with it; the account's page says it.
 */

process.env.JWT_SECRET = 'test-jwt-secret-for-key-depositor';
process.env.APP_URL = 'https://oscar.test/';

const crypto = require('node:crypto');
const express = require('express');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const { run, get } = require('../../src/db/db');
const { depositorStands } = require('../../src/api/helpers/keyDepositor');
const { deleteUserAccount } = require('../../src/utils/userDeletion');

const app = express();
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use('/v1/company/api-accounts', require('../../src/api/routes/company-api-accounts'));
app.use('/v1/api/oauth', require('../../src/api/routes/api-oauth'));
app.use('/v1/api', require('../../src/api/routes/api'));

const TOKEN_URL = 'https://oscar.test/v1/api/oauth/token';
const C = crypto.randomUUID();           // the distributor
const P = crypto.randomUUID();           // one of its providers
const ELSEWHERE = crypto.randomUUID();   // another distributor
const tag = C.slice(0, 8);
const sessionOf = (u) => `Bearer ${jwt.sign({ sub: u.id, email: u.email, companyId: u.companyId, role: u.role }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' })}`;
const ec = () => crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
const pemOf = (key) => key.export({ type: 'spki', format: 'pem' });

function addTestManager(word, companyId = C) {
  const u = { id: crypto.randomUUID(), email: `${word}-${crypto.randomUUID().slice(0, 8)}@depositor.test`, role: 'test_manager', companyId };
  run(`INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, 'x', 'test_manager')`, [u.id, companyId, u.email]);
  return u;
}

const manage = (who, method, path) => request(app)[method](`/v1/company/api-accounts${path}`).set('Authorization', sessionOf(who));

/** An account made by `maker`, with one key deposited by `depositor`. */
async function accountWithKey(maker, depositor) {
  const account = (await manage(maker, 'post', '').send({ name: `CI ${crypto.randomUUID().slice(0, 6)}`, providers: [P] })).body;
  const pair = ec();
  const added = await manage(depositor, 'post', `/${account.id}/keys`).send({ public_key: pemOf(pair.publicKey) });
  expect(added.status).toBe(201);
  return { account, pair, keyId: added.body.id };
}

function assertion(account, pair) {
  const now = Math.floor(Date.now() / 1000);
  return jwt.sign({ iss: account.id, sub: account.id, aud: TOKEN_URL, jti: crypto.randomUUID(), iat: now, exp: now + 60 },
    pair.privateKey, { algorithm: 'ES256', header: { alg: 'ES256' } });
}

const askToken = (account, pair) => request(app).post('/v1/api/oauth/token').type('form').send({
  grant_type: 'client_credentials',
  client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
  client_assertion: assertion(account, pair),
});
const api = (token) => request(app).get('/v1/api/runs').set('Authorization', `Bearer ${token}`);
const keysOf = async (who, account) => (await manage(who, 'get', `/${account.id}/keys`)).body;

let KEEPER;   // a Test Manager who stays one, to read and manage

beforeAll(() => {
  run(`INSERT INTO companies (id, name, slug) VALUES (?, 'Depositor Co', ?)`, [C, `depositor-${tag}`]);
  run(`INSERT INTO companies (id, name, slug, parent_id) VALUES (?, 'Depositor Provider', ?, ?)`, [P, `depositor-p-${tag}`, C]);
  run(`INSERT INTO companies (id, name, slug) VALUES (?, 'Depositor Elsewhere', ?)`, [ELSEWHERE, `depositor-e-${tag}`]);
  KEEPER = addTestManager('keeper');
});

describe('who stands behind a key', () => {
  test('an active Test Manager of the company, for the company and for its providers', () => {
    const tm = addTestManager('stands');
    expect(depositorStands(tm.id, C)).toBe(true);
    expect(depositorStands(tm.id, P)).toBe(true);
    expect(depositorStands(tm.id, ELSEWHERE)).toBe(false);
  });

  test('nobody, an unknown id, a tester, an account that is not active', () => {
    expect(depositorStands(null, C)).toBe(false);
    expect(depositorStands(undefined, C)).toBe(false);
    expect(depositorStands(crypto.randomUUID(), C)).toBe(false);
    const tm = addTestManager('falls');
    run("UPDATE users SET role = 'company_user' WHERE id = ?", [tm.id]);
    expect(depositorStands(tm.id, C)).toBe(false);
    run("UPDATE users SET role = 'test_manager', status = 'pending' WHERE id = ?", [tm.id]);
    expect(depositorStands(tm.id, C)).toBe(false);
    run("UPDATE users SET status = 'active' WHERE id = ?", [tm.id]);
    expect(depositorStands(tm.id, C)).toBe(true);
  });
});

describe('a key whose depositor is still a Test Manager of the company', () => {
  test('signs a token request, and the token reads the API', async () => {
    const tm = addTestManager('still');
    const { account, pair } = await accountWithKey(tm, tm);
    const res = await askToken(account, pair);
    expect(res.status).toBe(200);
    expect((await api(res.body.access_token)).status).toBe(200);
    const listed = await keysOf(KEEPER, account);
    expect(listed.keys[0]).toMatchObject({ state: 'active', created_by: tm.email });
    expect(listed.keys[0]).not.toHaveProperty('note');
  });
});

describe('a key whose depositor is no longer one', () => {
  // What ends it, each on a depositor of its own.
  const ends = {
    'is a tester now': (tm) => run("UPDATE users SET role = 'company_user' WHERE id = ?", [tm.id]),
    'is not active': (tm) => run("UPDATE users SET status = 'pending' WHERE id = ?", [tm.id]),
    'belongs to another company': (tm) => run('UPDATE users SET company_id = ? WHERE id = ?', [ELSEWHERE, tm.id]),
    'has no account any more': (tm) => deleteUserAccount(tm.id),
  };

  test.each(Object.keys(ends))('the depositor %s: no token for an assertion signed with it, and the token obtained before is refused', async (what) => {
    const tm = addTestManager('gone');
    const { account, pair, keyId } = await accountWithKey(KEEPER, tm);
    const before = await askToken(account, pair);
    expect(before.status).toBe(200);
    expect((await api(before.body.access_token)).status).toBe(200);

    ends[what](tm);

    const after = await askToken(account, pair);
    expect(after.status).toBe(401);
    expect(after.body.error).toBe('invalid_client');
    expect(after.body).not.toHaveProperty('access_token');
    expect((await api(before.body.access_token)).status).toBe(401);

    // The key is not revoked: the page says what it is, and what to do.
    expect(get('SELECT revoked_at FROM api_account_key WHERE id = ?', [keyId]).revoked_at).toBeNull();
    const listed = await keysOf(KEEPER, account);
    expect(listed.active_keys).toBe(1);
    expect(listed.keys[0]).toMatchObject({ id: keyId, state: 'not_usable' });
    expect(listed.keys[0].note).toMatch(/no longer a Test Manager of the company: revoke it, then deposit a key again/);
    // Never an id of the depositor, only the e-mail the page showed before.
    expect(JSON.stringify(listed)).not.toContain(tm.id);
  });

  test('the answer is the one of an unknown key: nothing tells the two apart', async () => {
    const tm = addTestManager('same');
    const { account, pair } = await accountWithKey(KEEPER, tm);
    run("UPDATE users SET role = 'company_user' WHERE id = ?", [tm.id]);
    const gone = await askToken(account, pair);
    const unknown = await askToken(account, ec());
    expect({ status: gone.status, body: gone.body }).toEqual({ status: unknown.status, body: unknown.body });
  });

  test('a Test Manager again: the key signs in again, and so does the token obtained before', async () => {
    const tm = addTestManager('back');
    const { account, pair } = await accountWithKey(KEEPER, tm);
    const before = await askToken(account, pair);
    run("UPDATE users SET role = 'company_user' WHERE id = ?", [tm.id]);
    expect((await askToken(account, pair)).status).toBe(401);
    expect((await api(before.body.access_token)).status).toBe(401);
    run("UPDATE users SET role = 'test_manager' WHERE id = ?", [tm.id]);
    expect((await askToken(account, pair)).status).toBe(200);
    expect((await api(before.body.access_token)).status).toBe(200);
  });

  test('the account\'s other key, deposited by a Test Manager, is not touched', async () => {
    const tm = addTestManager('one-of-two');
    const { account, pair } = await accountWithKey(KEEPER, tm);
    const second = ec();
    expect((await manage(KEEPER, 'post', `/${account.id}/keys`).send({ public_key: pemOf(second.publicKey) })).status).toBe(201);
    run("UPDATE users SET role = 'company_user' WHERE id = ?", [tm.id]);
    expect((await askToken(account, pair)).status).toBe(401);
    const ok = await askToken(account, second);
    expect(ok.status).toBe(200);
    expect((await api(ok.body.access_token)).status).toBe(200);
    const states = (await keysOf(KEEPER, account)).keys.map(k => k.state).sort();
    expect(states).toEqual(['active', 'not_usable']);
  });

  test('revoked and deposited again by a Test Manager, the same key signs in', async () => {
    const tm = addTestManager('again');
    const { account, pair, keyId } = await accountWithKey(KEEPER, tm);
    run("UPDATE users SET role = 'company_user' WHERE id = ?", [tm.id]);
    expect((await askToken(account, pair)).status).toBe(401);

    // Not yet revoked, it is still one of the account's: 409.
    expect((await manage(KEEPER, 'post', `/${account.id}/keys`).send({ public_key: pemOf(pair.publicKey) })).status).toBe(409);
    expect((await manage(KEEPER, 'delete', `/${account.id}/keys/${keyId}`)).body.state).toBe('revoked');
    const again = await manage(KEEPER, 'post', `/${account.id}/keys`).send({ public_key: pemOf(pair.publicKey) });
    expect(again.status).toBe(201);
    expect(again.body).toMatchObject({ state: 'active', created_by: KEEPER.email });
    expect((await askToken(account, pair)).status).toBe(200);
  });
});
