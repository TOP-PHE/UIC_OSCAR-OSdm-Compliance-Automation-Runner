// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * account-review.test.js — #1684: the rules of the periodic review of the
 * accounts (utils/accountReview.js), on rows made here. The route's own test
 * (integration/admin-account-review.test.js) reads a prepared database.
 */

const Review = require('../../src/utils/accountReview');

const { reviewOf, readLines, partsOf, keyReasons, msOf } = Review;

const DAY = 24 * 3600 * 1000;
const NOW = Date.parse('2026-12-23T20:00:00Z');
const sql = (ms) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
const ago = (days) => sql(NOW - days * DAY);
const options = (extra = {}) => ({
  nowMs: NOW, days: 90, normalizeRole: (role) => (role === 'tester' ? 'company_user' : role || 'company_user'),
  isApiAccount: (user) => user.role === 'api_client', depositorStands: () => true, ...extra,
});
const rows = (extra = {}) => ({ users: [], lines: [], signIns: [], apiKeys: [], accountKeys: [], ...extra });
let n = 0;
const lineOf = (event_type, days = 10, email = 'admin@oscar.example') => ({ id: ++n, event_type, email, created_at: ago(days) });
const userOf = (email, extra = {}) => ({ id: `id-${email}`, email, role: 'company_user', status: 'active', company_name: 'A Co', created_at: ago(5), mfa_enabled_at: null, invited_until: null, ...extra });

describe('dates', () => {
  test('a date of the database is read as UTC, an ISO date as it is, anything else as no date', () => {
    expect(msOf('2026-12-23 20:00:00')).toBe(NOW);
    expect(msOf('2026-12-23T20:00:00.000Z')).toBe(NOW);
    expect(msOf('2026-12-23T21:00:00+01:00')).toBe(NOW);
    for (const none of [null, undefined, '', 'yesterday', 12, {}]) expect(Number.isNaN(msOf(none))).toBe(true);
  });
});

describe('the lines of the audit log', () => {
  test('a line is its name and its parts; a line with no name is none', () => {
    expect(partsOf('user_invited:a@b.example:test_manager')).toEqual({ name: 'user_invited', parts: ['a@b.example', 'test_manager'] });
    expect(partsOf('access_first_test_manager:a@b.example')).toEqual({ name: 'access_first_test_manager', parts: ['a@b.example'] });
    for (const none of ['login_success', ':a@b.example', '', null, undefined]) expect(partsOf(none)).toBeNull();
  });

  test('the first line of origin of an account counts, by its address in any case; a Company API account by its id', () => {
    const read = readLines([
      lineOf('company_user_invited:A@B.example:company_user', 30, 'tm@a.example'),
      lineOf('user_invited:a@b.example:test_manager', 10),
      lineOf('api_account_created:1f0c', 8, 'tm@a.example'),
      lineOf('login_success', 1, 'a@b.example'),
      lineOf('user_invited::test_manager', 1),
    ]);
    expect([...read.origins.keys()]).toEqual(['a@b.example', 'id:1f0c']);
    expect(read.origins.get('a@b.example')).toEqual({ line: 'company_user_invited', at: new Date(NOW - 30 * DAY).toISOString(), by: 'tm@a.example' });
    expect(read.firstAt).toBe(new Date(NOW - 30 * DAY).toISOString());
  });

  test('the day the audit log started to note origins is that of the first line of origin whose time reads', () => {
    const unread = { ...lineOf('user_invited:first@a.example:company_user', 30), created_at: 'not a time' };
    const read = readLines([unread, lineOf('user_invited:second@a.example:company_user', 20), lineOf('user_invited:third@a.example:company_user', 10)]);
    expect(read.firstAt).toBe(new Date(NOW - 20 * DAY).toISOString());
    // The account of the line that does not read still has its origin.
    expect(read.origins.get('first@a.example')).toMatchObject({ line: 'user_invited', at: null });
    expect(readLines([unread]).firstAt).toBeNull();
  });

  test('every line that makes an account is a line of origin, and no other line is', () => {
    const made = ['user_invited:x@a.example:administrator', 'company_user_invited:x@a.example:company_user', 'access_request_confirmed:x@a.example:company_user',
      'access_first_test_manager:x@a.example', 'user_approved:x@a.example:company_user', 'company_user_approved:x@a.example', 'bootstrap_account_created:x@a.example:administrator'];
    for (const event of made) expect([event, readLines([lineOf(event)]).origins.has('x@a.example')]).toEqual([event, true]);
    const others = ['access_request_assigned:x@a.example', 'user_role_changed:x@a.example:company_user:test_manager', 'password_reset_requested', 'user_deleted:x@a.example', 'user_invited'];
    for (const event of others) expect([event, readLines([lineOf(event)]).origins.size]).toEqual([event, 0]);
    expect(Review.LINE_NAMES).toEqual([...Object.keys(Review.ORIGIN_LINES), Review.API_ACCOUNT_LINE, ...Review.ROLE_LINES]);
  });

  test('the role of an account is what the latest line about its role says', () => {
    const read = readLines([
      lineOf('company_user_invited:a@b.example:company_user', 30),
      lineOf('company_user_role_changed:a@b.example:company_user:test_manager', 20, 'tm@a.example'),
      lineOf('company_user_approved:a@b.example', 10),
      lineOf('access_first_test_manager:c@d.example', 10),
      lineOf('user_role_changed:e@f.example:test_manager:company_user', 10),
    ]);
    expect(read.roles.get('a@b.example')).toMatchObject({ role: 'test_manager', line: 'company_user_role_changed', by: 'tm@a.example' });
    expect(read.roles.get('c@d.example').role).toBe('test_manager');
    expect(read.roles.get('e@f.example').role).toBe('company_user');
    // A change of role is not where the account comes from.
    expect(read.origins.has('e@f.example')).toBe(false);
  });
});

describe('the accounts', () => {
  test('with no line of origin at all, every account is said made before the lines', () => {
    const review = reviewOf(rows({ users: [userOf('a@b.example')] }), options());
    expect([review.firstOriginLineAt, review.counts.noOrigin, review.counts.noOriginBefore]).toEqual([null, 0, 1]);
  });

  test('made on the day of the first line or after: no origin; made before: said apart; a date that does not read is not excused', () => {
    const lines = [lineOf('user_invited:first@a.example:administrator', 100)];
    const users = [
      userOf('first@a.example', { created_at: ago(100) }), userOf('after@a.example', { created_at: ago(99) }), userOf('before@a.example', { created_at: ago(101) }),
      userOf('undated@a.example', { created_at: null }), userOf('same-moment@a.example', { created_at: ago(100) }),
    ];
    const review = reviewOf(rows({ users, lines }), options());
    expect(review.noOrigin.lines.map((l) => l.email)).toEqual(['after@a.example', 'undated@a.example', 'same-moment@a.example']);
    expect(review.noOriginBefore.lines.map((l) => l.email)).toEqual(['before@a.example']);
  });

  test('a role written the old way is the same role: no difference is said', () => {
    const review = reviewOf(rows({ users: [userOf('a@b.example', { role: 'tester' })], lines: [lineOf('company_user_invited:a@b.example:company_user')] }), options());
    expect(review.counts.roleDiffers).toBe(0);
    expect(review.counts.noOrigin + review.counts.noOriginBefore).toBe(0);
  });

  test('an administrator is listed without a second factor only while it is active and has none', () => {
    const users = [
      userOf('none@a.example', { role: 'administrator' }), userOf('has@a.example', { role: 'administrator', mfa_enabled_at: ago(1) }),
      userOf('off@a.example', { role: 'administrator', status: 'suspended' }), userOf('tm@a.example', { role: 'test_manager' }),
    ];
    const review = reviewOf(rows({ users, signIns: [{ user_id: 'id-none@a.example', at: ago(2) }] }), options());
    expect(review.adminsWithoutSecondFactor.lines.map((l) => [l.email, l.invited, l.lastSignInAt])).toEqual([['none@a.example', false, new Date(NOW - 2 * DAY).toISOString()]]);
  });

  test('not signed in: exactly at the period it is not listed yet, a moment past it is', () => {
    const users = [userOf('at@a.example', { created_at: ago(400) }), userOf('past@a.example', { created_at: ago(400) })];
    const signIns = [{ user_id: 'id-at@a.example', at: sql(NOW - 90 * DAY) }, { user_id: 'id-past@a.example', at: sql(NOW - 90 * DAY - 1000) }];
    expect(reviewOf(rows({ users, signIns }), options()).notSignedIn.lines.map((l) => l.email)).toEqual(['past@a.example']);
  });

  test('not signed in: an account that is not in use is not counted (not active, invited, a Company API account)', () => {
    const users = [
      userOf('gone@a.example', { status: 'suspended', created_at: ago(400) }), userOf('invited@a.example', { invited_until: ago(300), created_at: ago(400) }),
      userOf('ci@a.example', { role: 'api_client', created_at: ago(400) }), userOf('old@a.example', { created_at: ago(400) }),
    ];
    const review = reviewOf(rows({ users }), options());
    expect(review.notSignedIn.lines.map((l) => [l.email, l.lastSignInAt])).toEqual([['old@a.example', null]]);
    expect(review.waiting.lines.map((l) => [l.email, l.kind])).toEqual([['invited@a.example', 'invitation_expired']]);
  });

  test('a period that is not one of those offered is the default', () => {
    for (const days of [undefined, 45, '90', null]) expect(reviewOf(rows(), options({ days })).days).toBe(90);
    for (const days of Review.PERIODS) expect(reviewOf(rows(), options({ days })).days).toBe(days);
    expect(Review.PERIODS).toEqual([30, 90, 180, 365]);
  });

  test('a list holds so many lines; its count is whole', () => {
    const users = Array.from({ length: Review.MAX_LINES + 7 }, (_, i) => userOf(`u${i}@a.example`, { status: 'pending' }));
    const { waiting, counts } = reviewOf(rows({ users }), options());
    expect([waiting.count, waiting.lines.length, waiting.cut, counts.waiting]).toEqual([Review.MAX_LINES + 7, Review.MAX_LINES, true, Review.MAX_LINES + 7]);
  });
});

describe('the keys', () => {
  const key = (extra = {}) => ({ id: 'k-1', company_id: 'c-1', created_by: 'u-1', created_at: ago(10), last_used_at: ago(1), ...extra });

  test('the reasons, each at its limit', () => {
    const o = options();
    expect(keyReasons(key(), o)).toEqual([]);
    expect(keyReasons(key({ created_at: sql(NOW - 365 * DAY) }), o)).toEqual([]);
    expect(keyReasons(key({ created_at: sql(NOW - 365 * DAY - 1000) }), o)).toEqual(['old']);
    expect(keyReasons(key({ last_used_at: null, created_at: sql(NOW - 90 * DAY) }), o)).toEqual([]);
    expect(keyReasons(key({ last_used_at: null, created_at: sql(NOW - 90 * DAY - 1000) }), o)).toEqual(['never_used']);
    expect(keyReasons(key({ last_used_at: sql(NOW - 90 * DAY) }), o)).toEqual([]);
    expect(keyReasons(key({ last_used_at: sql(NOW - 90 * DAY - 1000) }), o)).toEqual(['not_used_lately']);
    expect(keyReasons(key({ created_at: ago(500), last_used_at: null }), options({ depositorStands: () => false }))).toEqual(['old', 'never_used', 'depositor']);
    expect(Review.KEY_REASONS).toEqual(['old', 'never_used', 'not_used_lately', 'depositor']);
  });

  test('the depositor is asked with who deposited the key and for which company', () => {
    const asked = [];
    keyReasons(key(), options({ depositorStands: (userId, companyId) => { asked.push([userId, companyId]); return true; } }));
    expect(asked).toEqual([['u-1', 'c-1']]);
  });

  test('a key that no longer works is left out: revoked, expired, or its account on hold', () => {
    const old = { created_at: ago(500), last_used_at: null };
    const apiKeys = [
      key({ id: 'works-00-rest', ...old, expires_at: sql(NOW + DAY) }), key({ id: 'revoked-0-rest', ...old, expires_at: sql(NOW + DAY), revoked_at: ago(1) }),
      key({ id: 'expired-0-rest', ...old, expires_at: sql(NOW - 1000) }), key({ id: 'undated-0-rest', ...old, expires_at: null }),
    ];
    const accountKeys = [
      key({ id: 'akey-000-rest', user_id: 'account-1-rest', ...old }), key({ id: 'onhold-0-rest', user_id: 'account-2', ...old, suspended_at: ago(1) }),
      key({ id: 'arevoked-rest', user_id: 'account-1-rest', ...old, revoked_at: ago(1) }),
    ];
    const { keys } = reviewOf(rows({ apiKeys, accountKeys }), options());
    expect(keys.lines.map((k) => [k.kind, k.id, k.account])).toEqual([['api_key', 'works-00', null], ['account_key', 'akey-000', 'account-']]);
  });

  test('a key that ends at this very instant no longer works; a second later it still does', () => {
    const old = { created_at: ago(500), last_used_at: null };
    const apiKeys = [key({ id: 'ends-now-rest', ...old, expires_at: sql(NOW) }), key({ id: 'ends-soon-rest', ...old, expires_at: sql(NOW + 1000) })];
    expect(reviewOf(rows({ apiKeys }), options()).keys.lines.map((k) => k.id)).toEqual(['ends-soo']);
  });
});
