// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * An administrator's sensitive action asks for a code again (#1695).
 *
 * The real routers: the sign-in, the account's own second factor, the
 * administrator's routes and the simulator's. An action that gives access,
 * takes a protection away, deletes data or changes where OSCAR sends
 * something is refused (403, code "mfa_code_needed", nothing changed) unless
 * a code was given in the last ten minutes in that session, at the sign-in or
 * at POST /v1/me/mfa/code.
 *
 * The mailer is a stand-in. Each request comes from an address of its own:
 * the routers' limits count per address, and this file sends many writes.
 */

process.env.JWT_SECRET = 'test-jwt-secret-for-recent-code';

jest.mock('../../src/utils/mailer', () => {
  const real = jest.requireActual('../../src/utils/mailer');
  const mocked = {};
  for (const name of Object.keys(real)) mocked[name] = jest.fn(async () => ({}));
  mocked.isSmtpConfigured = jest.fn(() => true);
  return mocked;
});

const express = require('express');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcrypt');
const request = require('supertest');
const { randomUUID } = require('node:crypto');
const { run, get, all, encrypt } = require('../../src/db/db');
const { ensurePlatformCompany } = require('../../src/api/helpers/shared');
const T = require('../../src/utils/totp');
const RecentCode = require('../../src/utils/recentCode');
const { ASKS } = require('../../src/api/openapi/code-asked');

const app = express();
app.set('trust proxy', 'loopback');
app.use(express.json());
app.use('/v1/auth', require('../../src/api/routes/auth'));
app.use('/v1/me/mfa', require('../../src/api/routes/me-mfa'));
app.use('/v1/admin/simulator', require('../../src/api/routes/admin-simulator'));
app.use('/v1/admin', require('../../src/api/routes/admin'));
app.use((err, req, res, _next) => res.status(500).json({ status: 500, detail: err.message }));

const PASSWORD = 'Recent-Code-Pwd-1';
const PLAT = ensurePlatformCompany().id;
const CODE_NEEDED = 'mfa_code_needed';
const TEN_MINUTES = 10 * 60 * 1000;

let caller = 0;
/** One request, from an address of its own, as `token`'s session when given. */
function call(method, url, token, body) {
  caller += 1;
  const req = request(app)[method](url).set('X-Forwarded-For', `10.77.${(caller >> 8) & 255}.${caller & 255}`);
  if (token) req.set('Authorization', `Bearer ${token}`);
  return body === undefined ? req : req.send(body);
}

function addUser(role, companyId = PLAT) {
  const id = randomUUID();
  const email = `${role.replaceAll('_', '-')}-${id.slice(0, 8)}@recent-code.example`;
  run('INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, ?, ?)',
    [id, companyId, email, bcrypt.hashSync(PASSWORD, 4), role]);
  return { id, email, role, companyId };
}

/** Turns the account's second factor on, as a set-up carried through leaves it. */
function withFactor(user) {
  const secret = T.base32Encode(T.newSecret());
  run("UPDATE users SET mfa_secret_enc = ?, mfa_enabled_at = datetime('now') WHERE id = ?", [encrypt(secret), user.id]);
  return { ...user, secret };
}

function addCompany() {
  const id = randomUUID();
  run('INSERT INTO companies (id, name, slug) VALUES (?, ?, ?)', [id, `Recent ${id.slice(0, 8)}`, `recent-${id.slice(0, 8)}`]);
  return id;
}

/** A session as sessions.js signs one; no code was given in it. */
function sessionOf(user, { mfa = true, jti = randomUUID() } = {}) {
  const claims = { sub: user.id, email: user.email, companyId: user.companyId, role: user.role };
  if (jti) claims.jti = jti;
  if (mfa) claims.mfa = true;
  return jwt.sign(claims, process.env.JWT_SECRET, { expiresIn: '1h' });
}

/** The code the account's app shows now. The last one taken is forgotten first, so a test may give several. */
function codeOf(user) {
  run('UPDATE users SET mfa_last_step = NULL WHERE id = ?', [user.id]);
  return T.hotp(T.base32Decode(user.secret), T.stepAt(Date.now()));
}
const wrongCodeOf = (user) => String((Number(codeOf(user)) + 1) % 1_000_000).padStart(6, '0');

const company = (id) => get('SELECT id FROM companies WHERE id = ?', [id]);
const row = (id) => get('SELECT * FROM users WHERE id = ?', [id]);
const lines = (userId, type) => all('SELECT event_type FROM auth_events WHERE user_id = ? AND event_type = ?', [userId, type]).length;
const deleteCompany = (token, id) => call('delete', `/v1/admin/companies/${id}`, token);
const giveCode = (token, code) => call('post', '/v1/me/mfa/code', token, { code });

beforeEach(() => RecentCode._reset());
afterEach(() => jest.restoreAllMocks());

describe('a session in which no code was given a moment ago', () => {
  test('a sensitive action is refused with the word the pages read, and nothing is changed', async () => {
    const admin = withFactor(addUser('administrator'));
    const target = addCompany();
    const res = await deleteCompany(sessionOf(admin), target);
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ status: 403, title: 'Forbidden', code: CODE_NEEDED });
    expect(res.body.detail).toMatch(/code from your authenticator app/);
    expect(res.body.detail).toMatch(/POST \/v1\/me\/mfa\/code/);
    expect(company(target)).toBeTruthy();
  });

  test('a read is never asked', async () => {
    const admin = withFactor(addUser('administrator'));
    const res = await call('get', '/v1/admin/users', sessionOf(admin));
    expect(res.status).toBe(200);
  });

  test('an action that does not ask goes through', async () => {
    const admin = withFactor(addUser('administrator'));
    const tag = randomUUID().slice(0, 8);
    const res = await call('post', '/v1/admin/companies', sessionOf(admin), { name: `Made ${tag}`, slug: `made-${tag}` });
    expect(res.status).toBeLessThan(300);
    expect(res.body.code).toBeUndefined();
  });

  test('approving an AI access asks; refusing or withdrawing one does not', async () => {
    const admin = withFactor(addUser('administrator'));
    const token = sessionOf(admin);
    const unknown = randomUUID();
    const approve = await call('post', `/v1/admin/ai-access-requests/${unknown}/approve`, token, {});
    expect([approve.status, approve.body.code]).toEqual([403, CODE_NEEDED]);
    for (const decision of ['refuse', 'revoke']) {
      const res = await call('post', `/v1/admin/ai-access-requests/${unknown}/${decision}`, token, { reason: 'test' });
      expect([decision, res.status, res.body.code]).toEqual([decision, 404, undefined]);
    }
  });
});

describe('a code given at POST /v1/me/mfa/code', () => {
  test('lets the action through, is a line of the audit trail, and says how long it is good for', async () => {
    const admin = withFactor(addUser('administrator'));
    const token = sessionOf(admin);
    const target = addCompany();
    expect((await deleteCompany(token, target)).body.code).toBe(CODE_NEEDED);

    const given = await giveCode(token, codeOf(admin));
    expect(given.status).toBe(200);
    expect(given.body).toEqual({ good_for_seconds: 600 });
    expect(lines(admin.id, 'mfa_code_given')).toBe(1);

    expect((await deleteCompany(token, target)).status).toBe(200);
    expect(company(target)).toBeUndefined();
  });

  test('a wrong code is refused, counted for the pause of the codes, and the action still asks', async () => {
    const admin = withFactor(addUser('administrator'));
    const token = sessionOf(admin);
    const target = addCompany();
    const wrong = await giveCode(token, wrongCodeOf(admin));
    expect(wrong.status).toBe(403);
    expect(wrong.body.code).toBeUndefined();
    expect(wrong.body.detail).toMatch(/That code is not right/);
    expect(row(admin.id).mfa_failures).toBe(1);
    expect(lines(admin.id, 'mfa_code_given')).toBe(0);
    expect((await deleteCompany(token, target)).body.code).toBe(CODE_NEEDED);
    expect(company(target)).toBeTruthy();
  });

  test('a code is taken once: given a second time, it is refused', async () => {
    const admin = withFactor(addUser('administrator'));
    const code = codeOf(admin);
    expect((await giveCode(sessionOf(admin), code)).status).toBe(200);
    const again = await giveCode(sessionOf(admin), code);
    expect(again.status).toBe(403);
    expect(lines(admin.id, 'mfa_code_given')).toBe(1);
  });

  test('counts for the session it was given in, not for another session of the account', async () => {
    const admin = withFactor(addUser('administrator'));
    const first = sessionOf(admin);
    const second = sessionOf(admin);
    const target = addCompany();
    expect((await giveCode(first, codeOf(admin))).status).toBe(200);
    expect((await deleteCompany(second, target)).body.code).toBe(CODE_NEEDED);
    expect(company(target)).toBeTruthy();
    expect((await deleteCompany(first, target)).status).toBe(200);
  });

  test('is good for ten minutes, then the action asks again', async () => {
    const admin = withFactor(addUser('administrator'));
    const token = sessionOf(admin);
    expect((await giveCode(token, codeOf(admin))).status).toBe(200);
    const givenAt = Date.now();

    jest.spyOn(Date, 'now').mockReturnValue(givenAt + TEN_MINUTES - 5000);
    const before = addCompany();
    expect((await deleteCompany(token, before)).status).toBe(200);

    Date.now.mockReturnValue(givenAt + TEN_MINUTES + 1000);
    const after = addCompany();
    const res = await deleteCompany(token, after);
    expect([res.status, res.body.code]).toEqual([403, CODE_NEEDED]);
    expect(company(after)).toBeTruthy();
  });

  test('an account whose factor is not on has no code to give: 409', async () => {
    const tester = addUser('tester', addCompany());
    const res = await giveCode(sessionOf(tester, { mfa: false }), '123456');
    expect(res.status).toBe(409);
    expect(res.body.detail).toMatch(/not on/);
  });

  test('a session without an id of its own cannot keep a code: 409, and the code is not taken', async () => {
    const admin = withFactor(addUser('administrator'));
    const code = codeOf(admin);
    const res = await giveCode(sessionOf(admin, { jti: null }), code);
    expect(res.status).toBe(409);
    expect(res.body.detail).toMatch(/Sign in again/);
    expect(row(admin.id).mfa_last_step).toBeNull();
    // Such a session is asked, and stays so.
    expect((await deleteCompany(sessionOf(admin, { jti: null }), addCompany())).body.code).toBe(CODE_NEEDED);
  });

  test('a field missing or not a code: 400; no session: 401', async () => {
    const admin = withFactor(addUser('administrator'));
    expect((await giveCode(sessionOf(admin), undefined)).status).toBe(400);
    expect((await giveCode(sessionOf(admin), 'abcdef')).status).toBe(400);
    expect((await giveCode(null, '123456')).status).toBe(401);
    expect(RecentCode._size()).toBe(0);
  });

  test('any account with a factor may give one; nothing of its role changes', async () => {
    const manager = withFactor(addUser('test_manager', addCompany()));
    const token = sessionOf(manager);
    expect((await giveCode(token, codeOf(manager))).status).toBe(200);
    expect((await call('get', '/v1/admin/users', token)).status).toBe(403);
  });
});

describe('the code of a sign-in counts', () => {
  /** A first sign-in: password, then the factor set up with its first code. */
  async function firstSignIn(user) {
    const first = await call('post', '/v1/auth/login', null, { email: user.email, password: PASSWORD });
    const setup = await call('post', '/v1/auth/mfa/setup', null, { mfa_token: first.body.mfa_token });
    const code = T.hotp(T.base32Decode(setup.body.secret), T.stepAt(Date.now()));
    const done = await call('post', '/v1/auth/mfa/setup/confirm', null, { mfa_token: first.body.mfa_token, code });
    expect(done.status).toBe(200);
    return { ...user, secret: setup.body.secret, token: done.body.token };
  }

  test('the session of a first sign-in does its sensitive actions without being asked again', async () => {
    const admin = await firstSignIn(addUser('administrator'));
    const target = addCompany();
    expect((await deleteCompany(admin.token, target)).status).toBe(200);
    expect(company(target)).toBeUndefined();
    // The code route was not used.
    expect(lines(admin.id, 'mfa_code_given')).toBe(0);
  });

  test('a later sign-in with a code too, and ten minutes after it the action asks', async () => {
    const admin = await firstSignIn(addUser('administrator'));
    const login = await call('post', '/v1/auth/login', null, { email: admin.email, password: PASSWORD });
    expect(login.body.mfa).toBe('verify');
    const verified = await call('post', '/v1/auth/mfa/verify', null, { mfa_token: login.body.mfa_token, code: codeOf(admin) });
    expect(verified.status).toBe(200);
    const signedAt = Date.now();
    expect((await deleteCompany(verified.body.token, addCompany())).status).toBe(200);

    jest.spyOn(Date, 'now').mockReturnValue(signedAt + TEN_MINUTES + 1000);
    const res = await deleteCompany(verified.body.token, addCompany());
    expect([res.status, res.body.code]).toEqual([403, CODE_NEEDED]);
  });
});

describe('an account without a second factor', () => {
  test('its sign-in, made without a code, notes nothing', async () => {
    const tester = addUser('tester', addCompany());
    const res = await call('post', '/v1/auth/login', null, { email: tester.email, password: PASSWORD });
    expect(res.status).toBe(200);
    expect(typeof res.body.token).toBe('string');
    expect(RecentCode._size()).toBe(0);
  });

  test('is asked nothing: there is no code it could give', async () => {
    const admin = addUser('administrator');
    const target = addCompany();
    const res = await deleteCompany(sessionOf(admin, { mfa: false }), target);
    expect(res.status).toBe(200);
    expect(company(target)).toBeUndefined();
  });
});

describe('every route the document lists', () => {
  const PARAMS = { id: randomUUID(), decision: 'approve', provider: 'gamma', clientId: 'client-one' };
  const urlOf = (route) => route.replaceAll(/\{([A-Za-z]+)\}/g, (_all, name) => PARAMS[name]);
  // With a recent code these two would act for good on the test's own server
  // (a new session secret; a file written and Alertmanager asked to read it).
  const NOT_SENT_WITH_A_CODE = new Set(['POST /v1/admin/rotate-jwt-secret', 'POST /v1/admin/alertmanager/apply']);

  test('there are nineteen', () => {
    expect(ASKS).toHaveLength(19);
  });

  test.each(ASKS)('%s is refused without a recent code', async (key) => {
    const admin = withFactor(addUser('administrator'));
    const [method, route] = key.split(' ');
    const res = await call(method.toLowerCase(), urlOf(route), sessionOf(admin), {});
    expect([res.status, res.body.code]).toEqual([403, CODE_NEEDED]);
  });

  test.each(ASKS.filter((key) => !NOT_SENT_WITH_A_CODE.has(key)))('%s is not refused for a code once one was given', async (key) => {
    const admin = withFactor(addUser('administrator'));
    const jti = randomUUID();
    RecentCode.note(jti, admin.id);
    const [method, route] = key.split(' ');
    const res = await call(method.toLowerCase(), urlOf(route), sessionOf(admin, { jti }), {});
    expect(res.body.code).not.toBe(CODE_NEEDED);
  });
});
