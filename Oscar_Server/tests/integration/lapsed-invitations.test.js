// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * lapsed-invitations.test.js — an invitation never taken up does not hold
 * its address (utils/accessRequests.js). An account made by invitation keeps
 * the time its link runs out (users.invited_until) until its owner chooses a
 * password. Past that time, the account nobody ever signed in to goes when
 * the address is invited again, placed in a company, or confirmed by its
 * owner. An invitation still running, and an account in use, hold their
 * address as before, and a Test Manager's refused invitation is kept in the
 * audit log.
 */

process.env.JWT_SECRET = 'test-jwt-secret-for-lapsed-invitations';
process.env.AUTH_RATE_LIMIT_MAX = '1000';

const express = require('express');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const { randomUUID } = require('node:crypto');
const { run, get, all } = require('../../src/db/db');
const { ensurePlatformCompany } = require('../../src/api/helpers/shared');
const AccessRequests = require('../../src/utils/accessRequests');
const { watchSentLinks } = require('../helpers/sent-links');

const authRouter = require('../../src/api/routes/auth');
const app = express();
app.use(express.json());
app.use('/v1/auth', authRouter);
app.use('/v1/admin', require('../../src/api/routes/admin'));
app.use('/v1/company/users', require('../../src/api/routes/company-users'));

const PLAT = ensurePlatformCompany().id;
const ONE = randomUUID();
const OTHER = randomUUID();
const ADMIN = randomUUID();
const TM_ONE = randomUUID();
const TM_OTHER = randomUUID();
const PASSWORD = 'ChosenByMe123!';
const HOUR = 3600 * 1000;

const mail = (s) => `${s}-${randomUUID().slice(0, 8)}@lapsed.test`;
function bearer(id) {
  const u = get('SELECT email, role, company_id FROM users WHERE id = ?', [id]);
  return `Bearer ${jwt.sign({ sub: id, email: u.email, companyId: u.company_id, role: u.role }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' })}`;
}
const add = (id, companyId, role) =>
  run(`INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, 'x', ?)`, [id, companyId, mail(role), role]);
const links = watchSentLinks();
afterAll(() => links.restore());

const invite = (by, email, role = 'company_user') =>
  request(app).post('/v1/company/users').set('Authorization', bearer(by)).send({ email, role });
const accountOf = (email) => get('SELECT id, company_id, role, invited_until FROM users WHERE email = ?', [email]);
// The invitation's link ran out `hours` ago.
const lapse = (email, hours = 1) =>
  run('UPDATE users SET invited_until = ? WHERE email = ?', [new Date(Date.now() - hours * HOUR).toISOString(), email]);
const audit = (pattern) => all('SELECT user_id, company_id, email, event_type FROM auth_events WHERE event_type LIKE ?', [pattern]);

beforeAll(() => {
  run(`INSERT INTO companies (id, name, slug) VALUES (?, 'Lapsed One', ?)`, [ONE, `one-${ONE.slice(0, 8)}`]);
  run(`INSERT INTO companies (id, name, slug) VALUES (?, 'Lapsed Other', ?)`, [OTHER, `other-${OTHER.slice(0, 8)}`]);
  add(ADMIN, PLAT, 'administrator');
  add(TM_ONE, ONE, 'test_manager');
  add(TM_OTHER, OTHER, 'test_manager');
});

describe('an account made by invitation', () => {
  test('keeps the time its link runs out, 72 hours on', async () => {
    const email = mail('kept');
    const before = Date.now();
    expect((await invite(TM_ONE, email)).status).toBe(201);
    const until = new Date(accountOf(email).invited_until).getTime();
    expect(AccessRequests.ACTIVATION_HOURS).toBe(72);
    expect(until).toBeGreaterThanOrEqual(before + 72 * HOUR);
    expect(until).toBeLessThanOrEqual(Date.now() + 72 * HOUR);
    // The link runs out at the same time.
    const link = get('SELECT expires_at FROM password_reset_tokens WHERE user_id = ? AND welcome = 1', [accountOf(email).id]);
    expect(link.expires_at).toBe(accountOf(email).invited_until);
  });

  test('is taken up once its owner chooses a password: the time goes', async () => {
    const email = mail('taken');
    await invite(TM_ONE, email);
    expect(accountOf(email).invited_until).not.toBeNull();
    const chosen = await request(app).post('/v1/auth/password-reset/confirm').send({ token: links.tokenFor(email), password: PASSWORD });
    expect(chosen.status).toBe(200);
    expect(accountOf(email).invited_until).toBeNull();
  });

  test('an account that was not made by invitation keeps none', () => {
    expect(accountOf(get('SELECT email FROM users WHERE id = ?', [TM_ONE]).email).invited_until).toBeNull();
  });
});

describe('what a lapsed invitation is', () => {
  test('one whose link ran out before a password was chosen, and nothing else', async () => {
    const running = mail('running');
    await invite(TM_ONE, running);
    expect(AccessRequests.lapsedInvitation(running)).toBeNull();

    const lapsed = mail('lapsed');
    await invite(TM_ONE, lapsed);
    lapse(lapsed);
    expect(AccessRequests.lapsedInvitation(lapsed)).toEqual({ id: accountOf(lapsed).id, company_id: ONE });
    // Whatever the case the address is written in.
    expect(AccessRequests.lapsedInvitation(` ${lapsed.toUpperCase()} `)).not.toBeNull();

    const used = mail('used');
    await invite(TM_ONE, used);
    await request(app).post('/v1/auth/password-reset/confirm').send({ token: links.tokenFor(used), password: PASSWORD });
    expect(AccessRequests.lapsedInvitation(used)).toBeNull();

    expect(AccessRequests.lapsedInvitation(mail('nobody'))).toBeNull();
    expect(AccessRequests.lapsedInvitation(get('SELECT email FROM users WHERE id = ?', [TM_ONE]).email)).toBeNull();
  });

  test('nothing goes for an address that has no lapsed invitation', async () => {
    const email = mail('stays');
    await invite(TM_ONE, email);
    const id = accountOf(email).id;
    expect(AccessRequests.dropLapsedInvitation(email)).toBe(false);
    expect(AccessRequests.dropLapsedInvitation(get('SELECT email FROM users WHERE id = ?', [TM_ONE]).email)).toBe(false);
    expect(accountOf(email).id).toBe(id);
    expect(get('SELECT id FROM users WHERE id = ?', [TM_ONE])).toBeDefined();
  });
});

describe('a link sent again', () => {
  const sendAgain = (by, id) => request(app).post(`/v1/company/users/${id}/send-reset`).set('Authorization', bearer(by));

  test('by the Test Manager: the invitation runs until that link runs out, 24 hours on', async () => {
    const email = mail('sent-again');
    await invite(TM_ONE, email);
    lapse(email);
    const before = Date.now();
    expect((await sendAgain(TM_ONE, accountOf(email).id)).status).toBe(200);
    const until = new Date(accountOf(email).invited_until).getTime();
    expect(until).toBeGreaterThanOrEqual(before + 24 * HOUR);
    expect(until).toBeLessThanOrEqual(Date.now() + 24 * HOUR);
    expect(AccessRequests.lapsedInvitation(email)).toBeNull();
    expect((await invite(TM_OTHER, email)).status).toBe(409);
  });

  test('never shortens an invitation that runs longer, and marks no account that is in use', async () => {
    const email = mail('longer');
    await invite(TM_ONE, email);
    const until = accountOf(email).invited_until;
    await sendAgain(TM_ONE, accountOf(email).id);
    expect(accountOf(email).invited_until).toBe(until);

    const used = mail('used-again');
    await invite(TM_ONE, used);
    await request(app).post('/v1/auth/password-reset/confirm').send({ token: links.tokenFor(used), password: PASSWORD });
    await sendAgain(TM_ONE, accountOf(used).id);
    expect(accountOf(used).invited_until).toBeNull();
  });

  test('a link asked from the public form keeps no invitation going', async () => {
    const email = mail('form');
    await invite(TM_ONE, email);
    lapse(email, 2);
    const until = accountOf(email).invited_until;
    expect((await request(app).post('/v1/auth/password-reset/request').send({ email })).status).toBe(200);
    await authRouter._afterAnswers();
    expect(accountOf(email).invited_until).toBe(until);
    expect(AccessRequests.lapsedInvitation(email)).not.toBeNull();
  });

  test('by the administrator, where the link is handed over: the same', async () => {
    const email = mail('handed');
    expect((await request(app).post('/v1/admin/users').set('Authorization', bearer(ADMIN)).send({ email, role: 'certification_user' })).status).toBe(201);
    lapse(email);
    const before = Date.now();
    const res = await request(app).post(`/v1/admin/users/${accountOf(email).id}/generate-reset-link`).set('Authorization', bearer(ADMIN));
    expect(res.status).toBe(200);
    expect(new Date(accountOf(email).invited_until).getTime()).toBeGreaterThanOrEqual(before + 24 * HOUR);
  });
});

describe('a Test Manager invites an address another company invited', () => {
  test('while that invitation runs: 409, the account stays, and the refusal is kept', async () => {
    const email = mail('held');
    await invite(TM_ONE, email);
    const res = await invite(TM_OTHER, email);
    expect(res.status).toBe(409);
    expect(res.body.detail).toBe('Email already registered.');
    expect(accountOf(email).company_id).toBe(ONE);
    expect(audit(`company_user_invite_refused:${email}`)).toEqual([
      { user_id: TM_OTHER, company_id: OTHER, email: get('SELECT email FROM users WHERE id = ?', [TM_OTHER]).email, event_type: `company_user_invite_refused:${email}` }]);
  });

  test('once it lapsed: the address is invited, and the account nobody used is gone', async () => {
    const email = mail('freed');
    await invite(TM_ONE, email, 'test_manager');
    const first = accountOf(email).id;
    lapse(email);
    const res = await invite(TM_OTHER, email);
    expect(res.status).toBe(201);
    const now = accountOf(email);
    expect([now.company_id, now.role]).toEqual([OTHER, 'company_user']);
    expect(now.id).not.toBe(first);
    expect(get('SELECT id FROM users WHERE id = ?', [first])).toBeUndefined();
    expect(get('SELECT COUNT(*) AS n FROM password_reset_tokens WHERE user_id = ?', [first]).n).toBe(0);
    // Kept for the company that had invited: who asked, and for which address.
    expect(audit(`invitation_lapsed:${email}`)).toEqual([
      { user_id: TM_OTHER, company_id: ONE, email: get('SELECT email FROM users WHERE id = ?', [TM_OTHER]).email, event_type: `invitation_lapsed:${email}` }]);
    // The new invitation's link works; the first one's is gone with its account.
    expect((await request(app).post('/v1/auth/password-reset/confirm').send({ token: links.tokenFor(email), password: PASSWORD })).status).toBe(200);
    expect((await request(app).post('/v1/auth/login').send({ email, password: PASSWORD })).status).toBe(200);
  });

  test('the same company invites again after the lapse: a new invitation', async () => {
    const email = mail('again');
    await invite(TM_ONE, email);
    expect((await invite(TM_ONE, email)).status).toBe(409);
    lapse(email);
    expect((await invite(TM_ONE, email)).status).toBe(201);
    expect(AccessRequests.lapsedInvitation(email)).toBeNull();
  });

  test('an account in use is never taken, however long ago it was invited', async () => {
    const email = mail('inuse');
    await invite(TM_ONE, email);
    await request(app).post('/v1/auth/password-reset/confirm').send({ token: links.tokenFor(email), password: PASSWORD });
    const id = accountOf(email).id;
    expect((await invite(TM_OTHER, email)).status).toBe(409);
    expect(accountOf(email)).toEqual({ id, company_id: ONE, role: 'company_user', invited_until: null });
    // Nor an account of before, which keeps no time.
    const old = mail('old');
    run(`INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, 'x', 'company_user')`, [randomUUID(), ONE, old]);
    expect((await invite(TM_OTHER, old)).status).toBe(409);
    expect(accountOf(old).company_id).toBe(ONE);
  });
});

describe('the administrator invites an address whose invitation lapsed', () => {
  test('201, and the account nobody used is gone', async () => {
    const email = mail('certifier');
    await invite(TM_ONE, email);
    const first = accountOf(email).id;
    const admin = () => request(app).post('/v1/admin/users').set('Authorization', bearer(ADMIN)).send({ email, role: 'certification_user' });
    expect((await admin()).status).toBe(409);
    lapse(email);
    expect((await admin()).status).toBe(201);
    expect([accountOf(email).company_id, accountOf(email).role]).toEqual([PLAT, 'certification_user']);
    expect(get('SELECT id FROM users WHERE id = ?', [first])).toBeUndefined();
    expect(audit(`invitation_lapsed:${email}`).map((line) => [line.user_id, line.company_id])).toEqual([[ADMIN, ONE]]);
  });
});

describe('the owner of the address asks for access', () => {
  const ask = (email) => request(app).post('/v1/auth/register/request').send({ email, name: 'Owner', company: 'Their own' });

  test('while an invitation runs, or with an account in use: nothing is made', async () => {
    const email = mail('asks');
    await invite(TM_ONE, email);
    await ask(email);
    await authRouter._afterAnswers();
    expect(get('SELECT id FROM access_request WHERE email = ?', [email])).toBeUndefined();
  });

  test('after the lapse: the request is made, and the account goes only when the address is confirmed', async () => {
    const email = mail('owner');
    await invite(TM_ONE, email);
    const first = accountOf(email).id;
    lapse(email);
    const asked = await ask(email);
    await authRouter._afterAnswers();
    expect(get('SELECT state FROM access_request WHERE email = ?', [email])).toEqual({ state: 'unverified' });
    // Anyone may type an address in the form: the account is still there.
    expect(accountOf(email).id).toBe(first);
    const token = asked.body.verificationUrl.match(/token=([^&]+)/)[1];
    expect((await request(app).post('/v1/auth/register/confirm').send({ token })).status).toBe(200);
    expect(accountOf(email)).toBeUndefined();
    expect(get('SELECT state FROM access_request WHERE email = ?', [email])).toEqual({ state: 'verified' });
    // The owner asked: no one else is named in the line.
    expect(audit(`invitation_lapsed:${email}`)).toEqual([{ user_id: null, company_id: ONE, email, event_type: `invitation_lapsed:${email}` }]);
  });

  test('an invitation that lapsed after the request was confirmed gives way when the request is placed, and when it is confirmed', async () => {
    // Placed by the administrator.
    const placed = mail('placed');
    const placedId = randomUUID();
    run(`INSERT INTO access_request (id, email, full_name, company_text, state, verified_at) VALUES (?, ?, 'P', 'x', 'verified', datetime('now'))`, [placedId, placed]);
    await invite(TM_ONE, placed);
    lapse(placed);
    const assign = await request(app).post(`/v1/admin/access-requests/${placedId}/assign`).set('Authorization', bearer(ADMIN)).send({ company_id: OTHER });
    expect(assign.status).toBe(200);
    expect(accountOf(placed)).toBeUndefined();
    expect(get('SELECT state, company_id FROM access_request WHERE id = ?', [placedId])).toEqual({ state: 'assigned', company_id: OTHER });

    // Confirmed by the company's Test Manager.
    await invite(TM_ONE, placed);
    lapse(placed);
    const confirm = await request(app).post(`/v1/company/users/access-requests/${placedId}/confirm`).set('Authorization', bearer(TM_OTHER)).send({ role: 'company_user' });
    expect(confirm.status).toBe(200);
    expect(accountOf(placed).company_id).toBe(OTHER);
    // Each line names who asked: the administrator who placed, then the Test Manager who confirmed.
    expect(audit(`invitation_lapsed:${placed}`).map((line) => [line.user_id, line.company_id])).toEqual([[ADMIN, ONE], [TM_OTHER, ONE]]);
  });

  test('an invitation still running stops the request that is placed, as before', async () => {
    const email = mail('stopped');
    const id = randomUUID();
    run(`INSERT INTO access_request (id, email, full_name, company_text, state, verified_at) VALUES (?, ?, 'S', 'x', 'verified', datetime('now'))`, [id, email]);
    await invite(TM_ONE, email);
    const assign = await request(app).post(`/v1/admin/access-requests/${id}/assign`).set('Authorization', bearer(ADMIN)).send({ company_id: OTHER });
    expect(assign.status).toBe(409);
    expect(accountOf(email).company_id).toBe(ONE);
  });
});
