// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * admin-account-review.test.js — #1684: GET /v1/admin/account-review on a
 * prepared database. Each line of the review appears for the account or the
 * key made for it, and for no other; the route is the administrators' only,
 * reads and changes nothing, and gives no secret.
 */

process.env.JWT_SECRET = 'test-jwt-secret-for-account-review';

const jwt = require('jsonwebtoken');
const { randomUUID } = require('node:crypto');
const request = require('supertest');
const { buildAppWithRoute } = require('../helpers/test-app');
const { run, get, all } = require('../../src/db/db');

const app = buildAppWithRoute('/v1/admin/account-review', '../../src/api/routes/admin-account-review');

const DAY = 24 * 3600 * 1000;
const NOW = Date.now();
const ago = (days) => new Date(NOW - days * DAY).toISOString().slice(0, 19).replace('T', ' ');
const iso = (days) => new Date(NOW - days * DAY).toISOString();
const at = (name) => `${name}@review-test.example`;

const companyId = randomUUID();
const otherCompanyId = randomUUID();
const ids = {};
let lineId = 0;

function user(name, { role = 'company_user', status = 'active', made = 1, mfa = false, invitedUntil = null, company = companyId } = {}) {
  ids[name] = randomUUID();
  run('INSERT INTO users (id, company_id, email, password_hash, role, status, created_at, mfa_enabled_at, invited_until) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [ids[name], company, at(name), 'x', role, status, ago(made), mfa ? ago(made) : null, invitedUntil]);
  return ids[name];
}
// A line of the audit log, written `days` ago by the administrator.
function line(eventType, days) {
  lineId += 1;
  run('INSERT INTO auth_events (user_id, company_id, email, event_type, created_at) VALUES (?, ?, ?, ?, ?)', [ids.admin || null, null, at('admin'), eventType, ago(days)]);
}
const signedIn = (name, days) => run("INSERT INTO auth_events (user_id, company_id, email, event_type, created_at) VALUES (?, ?, ?, 'login_success', ?)", [ids[name], companyId, at(name), ago(days)]);
const invited = (name, role, days) => line(`company_user_invited:${at(name)}:${role}`, days);

function apiKey(name, { by, made = 1, used = 0, expires = -300, revoked = false, company = companyId } = {}) {
  ids[name] = randomUUID();
  run('INSERT INTO api_key (id, company_id, created_by, name, prefix, secret_hash, scopes, created_at, expires_at, last_used_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [ids[name], company, ids[by], `the name of ${name}`, `pfx${name}`.slice(0, 16), `hash-of-${name}`, 'runs:read', ago(made), iso(expires), used === null ? null : ago(used), revoked ? ago(0) : null]);
}
function accountKey(name, account, { by = null, made = 1, used = 0, revoked = false } = {}) {
  ids[name] = randomUUID();
  run('INSERT INTO api_account_key (id, user_id, company_id, alg, public_key, fingerprint, created_by, created_at, last_used_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [ids[name], ids[account], companyId, 'ES256', `-----BEGIN PUBLIC KEY----- ${name}`, `fingerprint-of-${name}`, by ? ids[by] : null, ago(made), used === null ? null : ago(used), revoked ? ago(0) : null]);
}

const token = (name, role, extra = {}) => jwt.sign({ sub: ids[name], email: at(name), companyId, role, ...extra }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' });
const review = (query = '') => request(app).get(`/v1/admin/account-review${query}`).set('Authorization', `Bearer ${token('admin', 'administrator', { mfa: true })}`);
const addresses = (section) => section.lines.map((l) => l.email).sort();
const named = (...names) => names.map(at).sort();

beforeAll(() => {
  run("INSERT INTO companies (id, name, slug) VALUES (?, 'Review Test Co', ?)", [companyId, `review-${companyId.slice(0, 8)}`]);
  run("INSERT INTO companies (id, name, slug) VALUES (?, 'Review Other Co', ?)", [otherCompanyId, `review-o-${otherCompanyId.slice(0, 8)}`]);

  // The caller: an administrator with a second factor, invited, who signs in.
  user('admin', { role: 'administrator', made: 300, mfa: true });
  line(`user_invited:${at('admin')}:administrator`, 300);       // the audit log's first line of origin
  signedIn('admin', 0);

  // Administrators without a second factor: one who never came back, one invited.
  user('admin-no-factor', { role: 'administrator', made: 5 });
  line(`user_invited:${at('admin-no-factor')}:administrator`, 5);
  user('admin-invited', { role: 'administrator', made: 2, invitedUntil: iso(-1) });
  line(`user_invited:${at('admin-invited')}:administrator`, 2);

  // No line of origin: one made since the first line, one made before it.
  user('nobody-made-me', { role: 'test_manager', made: 3 });
  signedIn('nobody-made-me', 0);
  user('before-the-lines', { made: 900 });
  signedIn('before-the-lines', 1);

  // Every way an account comes from: none of them is without origin.
  user('a-test-manager', { role: 'test_manager', made: 200 });
  line(`access_first_test_manager:${at('a-test-manager')}`, 200);
  signedIn('a-test-manager', 1);
  user('confirmed', { made: 20 });
  line(`access_request_confirmed:${at('confirmed')}:company_user`, 20);
  signedIn('confirmed', 2);
  user('approved', { made: 20 });
  line(`user_approved:${at('approved')}:company_user`, 20);
  signedIn('approved', 2);
  user('approved-by-tm', { made: 20 });
  line(`company_user_approved:${at('approved-by-tm')}`, 20);
  signedIn('approved-by-tm', 2);
  user('bootstrap', { role: 'certification_user', made: 20 });
  line(`bootstrap_account_created:${at('bootstrap')}:certification_user`, 20);
  signedIn('bootstrap', 2);

  // Sign-ins: one long ago, one never and made long ago, one never and just made.
  user('long-ago', { made: 250 });
  invited('long-ago', 'company_user', 250);
  signedIn('long-ago', 240);
  signedIn('long-ago', 200);
  // What the account did since, short of signing in, is no sign-in.
  run("INSERT INTO auth_events (user_id, company_id, email, event_type, created_at) VALUES (?, ?, ?, 'login_failed', ?)", [ids['long-ago'], companyId, at('long-ago'), ago(1)]);
  run("INSERT INTO auth_events (user_id, company_id, email, event_type, created_at) VALUES (?, ?, ?, 'password_reset_requested', ?)", [ids['long-ago'], companyId, at('long-ago'), ago(1)]);
  user('never-came', { made: 120 });
  invited('never-came', 'company_user', 120);
  user('just-made', { made: 1 });
  invited('just-made', 'company_user', 1);

  // Waiting: an invitation that ran out, an account not approved.
  user('link-ran-out', { made: 30, invitedUntil: iso(27) });
  invited('link-ran-out', 'company_user', 30);
  user('not-approved', { made: 10, status: 'pending' });
  invited('not-approved', 'company_user', 10);

  // Roles: one changed through OSCAR, one changed with no line, one whose line says another role.
  user('role-changed', { role: 'test_manager', made: 60 });
  invited('role-changed', 'company_user', 60);
  line(`company_user_role_changed:${at('role-changed')}:company_user:test_manager`, 40);
  signedIn('role-changed', 1);
  user('role-by-hand', { role: 'test_manager', made: 60 });
  invited('role-by-hand', 'company_user', 60);
  signedIn('role-by-hand', 1);
  user('role-back', { role: 'company_user', made: 60 });
  invited('role-back', 'company_user', 60);
  line(`user_role_changed:${at('role-back')}:company_user:test_manager`, 50);
  signedIn('role-back', 1);

  // Company API accounts: one made through OSCAR, one with no line.
  user('api-account', { role: 'api_client', made: 15 });
  line(`api_account_created:${ids['api-account']}`, 15);
  run('INSERT INTO api_account (user_id, company_id, name, created_by) VALUES (?, ?, ?, ?)', [ids['api-account'], companyId, 'CI of the company', ids['a-test-manager']]);
  user('api-no-line', { role: 'api_client', made: 15 });
  run('INSERT INTO api_account (user_id, company_id, name, created_by) VALUES (?, ?, ?, ?)', [ids['api-no-line'], companyId, 'Another CI', ids['a-test-manager']]);
  user('api-suspended', { role: 'api_client', made: 15 });
  line(`api_account_created:${ids['api-suspended']}`, 15);
  run('INSERT INTO api_account (user_id, company_id, name, created_by, suspended_at) VALUES (?, ?, ?, ?, ?)', [ids['api-suspended'], companyId, 'A CI put on hold', ids['a-test-manager'], ago(1)]);

  // Keys.
  apiKey('key-fine', { by: 'a-test-manager' });
  apiKey('key-old', { by: 'a-test-manager', made: 400 });
  apiKey('key-never-used', { by: 'a-test-manager', made: 100, used: null });
  apiKey('key-not-lately', { by: 'a-test-manager', made: 100, used: 95 });
  apiKey('key-depositor', { by: 'confirmed' });
  apiKey('key-revoked', { by: 'confirmed', made: 400, used: null, revoked: true });
  apiKey('key-expired', { by: 'confirmed', made: 400, used: null, expires: 2 });
  accountKey('akey-fine', 'api-account', { by: 'a-test-manager' });
  accountKey('akey-nobody', 'api-account', { by: null });
  accountKey('akey-never-used', 'api-account', { by: 'a-test-manager', made: 100, used: null });
  accountKey('akey-revoked', 'api-account', { by: null, revoked: true });
  accountKey('akey-on-hold', 'api-suspended', { by: null, made: 400, used: null });
});

afterAll(() => {
  run('DELETE FROM auth_events WHERE email LIKE ?', ['%@review-test.example']);
  run('DELETE FROM api_account_key WHERE company_id = ?', [companyId]);
  run('DELETE FROM api_account WHERE company_id = ?', [companyId]);
  run('DELETE FROM api_key WHERE company_id = ?', [companyId]);
  run('DELETE FROM users WHERE company_id IN (?, ?)', [companyId, otherCompanyId]);
  run('DELETE FROM companies WHERE id IN (?, ?)', [companyId, otherCompanyId]);
});

describe('who may read it', () => {
  test('401 without a session, 403 for every role but the administrator', async () => {
    expect((await request(app).get('/v1/admin/account-review')).status).toBe(401);
    for (const [name, role] of [['a-test-manager', 'test_manager'], ['confirmed', 'company_user'], ['bootstrap', 'certification_user']]) {
      const res = await request(app).get('/v1/admin/account-review').set('Authorization', `Bearer ${token(name, role)}`);
      expect([role, res.status]).toEqual([role, 403]);
    }
  });

  test('a period that is not one of those offered is refused, and nothing is read', async () => {
    for (const query of ['?days=45', '?days=abc', '?days=', '?days=90&days=30', '?days=-90', '?days=9000']) {
      const res = await review(query);
      expect([query, res.status]).toEqual([query, 400]);
      expect(res.body.detail).toBe('days is one of 30, 90, 180, 365.');
    }
  });
});

describe('the review, on the accounts made for it', () => {
  let body;
  beforeAll(async () => {
    const res = await review();
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    body = res.body;
  });

  test('the head: the period, every account read, the day of the first line of origin', () => {
    expect(body.days).toBe(90);
    expect(body.oldKeyDays).toBe(365);
    expect(body.accounts).toBe(get('SELECT COUNT(*) AS n FROM users').n);
    expect(body.firstOriginLineAt.slice(0, 10)).toBe(iso(300).slice(0, 10));
    expect(Math.abs(Date.parse(body.generatedAt) - Date.now())).toBeLessThan(60000);
  });

  test('the counts are the numbers of lines, one count per list', () => {
    const lists = ['noOrigin', 'noOriginBefore', 'adminsWithoutSecondFactor', 'notSignedIn', 'waiting', 'keys', 'roleDiffers'];
    expect(Object.keys(body.counts).sort()).toEqual([...lists].sort());
    for (const name of lists) {
      expect([name, body.counts[name], body[name].cut]).toEqual([name, body[name].lines.length, false]);
      expect(body[name].count).toBe(body.counts[name]);
    }
  });

  test('accounts with no line of origin: the one made since the first line; the one made before is said apart', () => {
    expect(addresses(body.noOrigin)).toEqual(named('nobody-made-me', 'api-no-line'));
    expect(addresses(body.noOriginBefore)).toEqual(named('before-the-lines'));
    const found = body.noOrigin.lines.find((l) => l.email === at('nobody-made-me'));
    expect(found).toMatchObject({ id: ids['nobody-made-me'], role: 'test_manager', status: 'active', company: 'Review Test Co', beforeFirstLine: false });
  });

  test('administrators without a second factor: the two, and not the one who has it', () => {
    expect(addresses(body.adminsWithoutSecondFactor)).toEqual(named('admin-no-factor', 'admin-invited'));
    const byAddress = Object.fromEntries(body.adminsWithoutSecondFactor.lines.map((l) => [l.email, l]));
    expect(byAddress[at('admin-no-factor')]).toMatchObject({ invited: false, lastSignInAt: null });
    expect(byAddress[at('admin-invited')].invited).toBe(true);
  });

  test('accounts that did not sign in for 90 days: the last sign-in counts, or the day the account was made', () => {
    expect(addresses(body.notSignedIn)).toEqual(named('long-ago', 'never-came'));
    const byAddress = Object.fromEntries(body.notSignedIn.lines.map((l) => [l.email, l]));
    expect(byAddress[at('long-ago')].lastSignInAt.slice(0, 10)).toBe(iso(200).slice(0, 10));
    expect(byAddress[at('never-came')].lastSignInAt).toBeNull();
  });

  test('waiting: the invitation in time, the one that ran out, the account not approved', () => {
    const kinds = Object.fromEntries(body.waiting.lines.map((l) => [l.email, l.kind]));
    expect(kinds).toEqual({ [at('admin-invited')]: 'invited', [at('link-ran-out')]: 'invitation_expired', [at('not-approved')]: 'not_approved' });
    expect(body.waiting.lines.find((l) => l.kind === 'not_approved').until).toBeNull();
    expect(body.waiting.lines.find((l) => l.kind === 'invitation_expired').until.slice(0, 10)).toBe(iso(27).slice(0, 10));
  });

  test('roles: the one changed with no line, and the one whose latest line says another role', () => {
    expect(addresses(body.roleDiffers)).toEqual(named('role-by-hand', 'role-back'));
    const byAddress = Object.fromEntries(body.roleDiffers.lines.map((l) => [l.email, l]));
    expect(byAddress[at('role-by-hand')]).toMatchObject({ role: 'test_manager', lineRole: 'company_user', line: 'company_user_invited', lineBy: at('admin') });
    expect(byAddress[at('role-back')]).toMatchObject({ role: 'company_user', lineRole: 'test_manager', line: 'user_role_changed' });
  });

  test('keys: each with its reasons; a key that no longer works is not listed', () => {
    const reasons = Object.fromEntries(body.keys.lines.map((k) => [k.id, k.reasons]));
    const short = (name) => ids[name].slice(0, 8);
    expect(reasons).toEqual({
      [short('key-old')]: ['old'],
      [short('key-never-used')]: ['never_used'],
      [short('key-not-lately')]: ['not_used_lately'],
      [short('key-depositor')]: ['depositor'],
      [short('akey-nobody')]: ['depositor'],
      [short('akey-never-used')]: ['never_used'],
    });
    const byId = Object.fromEntries(body.keys.lines.map((k) => [k.id, k]));
    expect(byId[short('key-depositor')]).toMatchObject({ kind: 'api_key', company: 'Review Test Co', depositedBy: at('confirmed'), account: null });
    expect(byId[short('akey-nobody')]).toMatchObject({ kind: 'account_key', depositedBy: null, account: ids['api-account'].slice(0, 8), expiresAt: null });
  });

  test('another period moves the lines that depend on it, and no other', async () => {
    const year = (await review('?days=365')).body;
    expect(year.days).toBe(365);
    expect(addresses(year.notSignedIn)).toEqual([]);
    expect(year.keys.lines.map((k) => k.reasons)).toEqual(expect.arrayContaining([['old'], ['depositor']]));
    expect(year.keys.lines.some((k) => k.reasons.includes('never_used') || k.reasons.includes('not_used_lately'))).toBe(false);
    expect(addresses(year.noOrigin)).toEqual(addresses(body.noOrigin));
    expect(addresses(year.roleDiffers)).toEqual(addresses(body.roleDiffers));
    const month = (await review('?days=30')).body;
    expect(addresses(month.notSignedIn)).toEqual(named('long-ago', 'never-came'));
  });

  test('no secret, and nothing of a key but its dates: no name, no prefix, no hash, no public key, no fingerprint', () => {
    const text = JSON.stringify(body);
    for (const never of ['the name of', 'pfxkey', 'hash-of-', 'BEGIN PUBLIC KEY', 'fingerprint-of-', 'password', 'CI of the company']) {
      expect([never, text.includes(never)]).toEqual([never, false]);
    }
    for (const key of body.keys.lines) {
      expect(Object.keys(key).sort()).toEqual(['account', 'company', 'createdAt', 'depositedBy', 'expiresAt', 'id', 'kind', 'lastUsedAt', 'reasons']);
      expect(key.id).toHaveLength(8);
    }
  });
});

describe('it reads, and says that it was read', () => {
  test('nothing is changed: the accounts and the keys are as they were', async () => {
    const snapshot = () => JSON.stringify([
      all('SELECT id, role, status, mfa_enabled_at, invited_until FROM users ORDER BY id'),
      all('SELECT id, last_used_at, revoked_at FROM api_key ORDER BY id'),
      all('SELECT id, last_used_at, revoked_at FROM api_account_key ORDER BY id'),
    ]);
    const before = snapshot();
    expect((await review('?days=180')).status).toBe(200);
    expect(snapshot()).toBe(before);
  });

  test('each reading is a line of the audit log, with the administrator and the period; a refusal writes none', async () => {
    const lines = () => all("SELECT user_id, company_id, email, event_type FROM auth_events WHERE event_type >= 'account_review_read:' AND event_type < 'account_review_read;' ORDER BY id");
    const before = lines().length;
    await review('?days=30');
    await review('?days=45');
    await request(app).get('/v1/admin/account-review').set('Authorization', `Bearer ${token('a-test-manager', 'test_manager')}`);
    const added = lines().slice(before);
    expect(added).toEqual([{ user_id: ids.admin, company_id: null, email: at('admin'), event_type: 'account_review_read:30d' }]);
  });
});

test('the route is mounted before the administration\'s own router, and the bootstrap route writes its line of origin', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const server = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'server.js'), 'utf8');
  const mine = server.indexOf("app.use('/v1/admin/account-review', require('./api/routes/admin-account-review'))");
  expect(mine).toBeGreaterThan(-1);
  expect(mine).toBeLessThan(server.indexOf("app.use('/v1/admin',           require('./api/routes/admin'))"));
  const auth = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'api', 'routes', 'auth.js'), 'utf8');
  expect(auth).toContain('eventType: `bootstrap_account_created:${user.email}:${role}`');
  expect(lineId).toBeGreaterThan(0);
});
