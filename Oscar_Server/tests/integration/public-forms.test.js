// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * public-forms.test.js — #1497: the two forms anyone can send (a password
 * reset, a request for access).
 *   - the reset form sends an address three e-mails an hour at most, whatever
 *     addresses ask, and does not undo an invitation;
 *   - a new address is written in plain characters; an account made before
 *     keeps signing in and resetting;
 *   - a request for access that is not confirmed gives way to a new one for
 *     the same address, three e-mails a day at most.
 * That the two forms answer first and the same is sign-in-at-rest.test.js.
 */

process.env.JWT_SECRET = 'test-jwt-secret-for-public-forms';
process.env.AUTH_RATE_LIMIT_MAX = '1000';

jest.mock('../../src/utils/mailer', () => {
  const real = jest.requireActual('../../src/utils/mailer');
  return Object.fromEntries(Object.keys(real).map((name) => [name, jest.fn()]));
});

const express = require('express');
const bcrypt = require('bcrypt');
const request = require('supertest');
const { randomUUID } = require('node:crypto');
const { run, get, all } = require('../../src/db/db');
const mailer = require('../../src/utils/mailer');
const AccessRequests = require('../../src/utils/accessRequests');
const authRouter = require('../../src/api/routes/auth');

const app = express();
// The forms are limited per IP address: each request of these tests comes
// from an address of its own, as requests sent from many places do.
app.set('trust proxy', 1);
app.use(express.json());
app.use('/v1/auth', authRouter);
app.use((err, req, res, _next) => res.status(500).json({ status: 500, detail: err.message }));

const PASSWORD = 'Public-Forms-Pwd-1';
const COMPANY = randomUUID();
let lastIp = 0;
const fromElsewhere = () => { lastIp += 1; return `198.51.${Math.floor(lastIp / 250)}.${(lastIp % 250) + 1}`; };
const post = (path, body) => request(app).post(path).set('X-Forwarded-For', fromElsewhere()).send(body);
const getFrom = (path) => request(app).get(path).set('X-Forwarded-For', fromElsewhere());

function addUser(email = `tester-${randomUUID().slice(0, 8)}@public-forms.example`) {
  const id = randomUUID();
  run('INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, ?, ?)',
    [id, COMPANY, email, bcrypt.hashSync(PASSWORD, 4), 'company_user']);
  return { id, email };
}
const newAddress = (word = 'new') => `${word}-${randomUUID().slice(0, 8)}@public-forms.example`;
const tokenOf = (url) => new URL(url).searchParams.get('token');

// What the server hands the mailer, as its owner receives it.
let resets = [];
let confirmations = [];

beforeAll(() => {
  run(`INSERT INTO companies (id, name, slug, auth_mode) VALUES (?, 'Public forms', ?, 'bearer')`, [COMPANY, `public-forms-${COMPANY.slice(0, 8)}`]);
});

beforeEach(() => {
  for (const fn of Object.values(mailer)) fn.mockReset();
  resets = [];
  confirmations = [];
  mailer.isSmtpConfigured.mockReturnValue(true);
  mailer.sendAccountNotice.mockResolvedValue({});
  mailer.sendPasswordResetEmail.mockImplementation((message) => { resets.push(message); return Promise.resolve({}); });
  mailer.sendVerificationEmail.mockImplementation((message) => { confirmations.push(message); return Promise.resolve({}); });
});

describe('the password reset form', () => {
  const ANSWER = { message: 'If an account exists for this email, a password-reset link has been sent.' };
  async function ask(email) {
    const res = await post('/v1/auth/password-reset/request', { email });
    await authRouter._afterAnswers();
    return res;
  }
  const checkLink = (token) => getFrom(`/v1/auth/password-reset/check-token?token=${token}`);
  const tokensOf = (user) => all('SELECT welcome, expires_at FROM password_reset_tokens WHERE user_id = ? ORDER BY welcome', [user.id]);

  test('three e-mails an hour to one address, whatever addresses ask; the fourth is not sent', async () => {
    const user = addUser();
    const answers = [];
    for (let i = 0; i < 5; i++) answers.push(await ask(user.email));
    // The same answer each time: it does not say whether an e-mail went out.
    for (const res of answers) expect([res.status, res.body]).toEqual([200, ANSWER]);
    expect(resets).toHaveLength(3);
    expect(resets.every((mail) => mail.to === user.email)).toBe(true);
    expect(get('SELECT reset_mails FROM users WHERE id = ?', [user.id]).reset_mails).toBe(3);

    // The last link sent stays valid; the two before it were replaced.
    const [first, second, third] = resets.map((mail) => tokenOf(mail.resetUrl));
    expect((await checkLink(first)).status).toBe(404);
    expect((await checkLink(second)).status).toBe(404);
    expect((await checkLink(third)).status).toBe(200);
    expect((await post('/v1/auth/password-reset/confirm', { token: third, password: 'Another-Pwd-123' })).status).toBe(200);
  });

  test('the count is the address\'s own: another address is sent its e-mail', async () => {
    const [ada, bob] = [addUser(), addUser()];
    for (let i = 0; i < 4; i++) await ask(ada.email);
    expect(resets).toHaveLength(3);
    await ask(bob.email);
    expect(resets).toHaveLength(4);
    expect(resets[3].to).toBe(bob.email);
  });

  test('an hour after the first e-mail the address is sent e-mails again', async () => {
    const user = addUser();
    for (let i = 0; i < 4; i++) await ask(user.email);
    expect(resets).toHaveLength(3);
    run('UPDATE users SET reset_mails_since = reset_mails_since - 3601 WHERE id = ?', [user.id]);
    await ask(user.email);
    expect(resets).toHaveLength(4);
    expect(get('SELECT reset_mails FROM users WHERE id = ?', [user.id]).reset_mails).toBe(1);
  });

  test('an address without an account is sent nothing, and nothing is kept of it', async () => {
    const nobody = newAddress('nobody');
    for (let i = 0; i < 4; i++) expect((await ask(nobody)).body).toEqual(ANSWER);
    expect(resets).toEqual([]);
  });

  test('it does not undo an invitation: both links work until a password is chosen with one', async () => {
    const invited = await AccessRequests.invite({ email: newAddress('invited'), companyId: COMPANY, role: 'company_user' });
    const welcome = tokenOf(invited.activationUrl);
    expect(tokensOf(invited.user).map((row) => row.welcome)).toEqual([1]);

    await ask(invited.user.email);
    await ask(invited.user.email);
    expect(resets).toHaveLength(2);
    const [first, second] = resets.map((mail) => tokenOf(mail.resetUrl));
    // One reset link at a time, next to the invitation's.
    expect(tokensOf(invited.user).map((row) => row.welcome)).toEqual([0, 1]);
    expect((await checkLink(first)).status).toBe(404);
    expect((await checkLink(second)).status).toBe(200);
    expect((await checkLink(welcome)).status).toBe(200);

    // The person chooses their password with the invitation's link: every link of the account ends.
    expect((await post('/v1/auth/password-reset/confirm', { token: welcome, password: 'Chosen-Pwd-123' })).status).toBe(200);
    expect(tokensOf(invited.user)).toEqual([]);
    expect((await checkLink(second)).status).toBe(404);
    expect((await post('/v1/auth/login', { email: invited.user.email, password: 'Chosen-Pwd-123' })).status).toBe(200);
  });

  test('a reset e-mail sent by an administrator or a Test Manager replaces every link, the invitation\'s too', async () => {
    const invited = await AccessRequests.invite({ email: newAddress('resent'), companyId: COMPANY, role: 'company_user' });
    AccessRequests.sendPasswordReset(invited.user);
    await new Promise((resolve) => setImmediate(resolve));
    expect(tokensOf(invited.user).map((row) => row.welcome)).toEqual([0]);
    expect((await checkLink(tokenOf(invited.activationUrl))).status).toBe(404);
  });
});

describe('a new address is written in plain characters', () => {
  const E_ACUTE = String.fromCodePoint(0xE9);
  const U_UMLAUT = String.fromCodePoint(0xFC);
  const CYRILLIC_A = String.fromCodePoint(0x430);
  const askAccess = (email) => post('/v1/auth/register/request', { email, name: 'Ada', company: 'Acme Rail' });

  test('the access request refuses an accent or a letter of another alphabet, with the reason', async () => {
    const refused = [`ren${E_ACUTE}.dupont@public-forms.example`, `m${U_UMLAUT}ller@public-forms.example`,
      `tm@soci${E_ACUTE}t${E_ACUTE}.example`, `tm@public-f${CYRILLIC_A}rms.example`];
    for (const email of refused) {
      const res = await askAccess(email);
      expect(res.status).toBe(400);
      expect(JSON.stringify(res.body)).toContain('plain characters (ASCII)');
    }
    await authRouter._afterAnswers();
    expect(confirmations).toEqual([]);
    expect(all("SELECT email FROM access_request WHERE email LIKE '%public-f%rms.example' OR email LIKE '%soci%t%.example'")).toEqual([]);
  });

  test('an address in plain characters is taken, a domain in its ASCII form too', async () => {
    for (const email of [newAddress('patrick.heuguet'), `tm-test_2+x-${randomUUID().slice(0, 6)}@public-forms.example`, `tm-${randomUUID().slice(0, 6)}@xn--socit-esab.example`]) {
      expect((await askAccess(email)).status).toBe(200);
    }
    await authRouter._afterAnswers();
    expect(confirmations).toHaveLength(3);
  });

  test('an account made before keeps signing in and asking for a reset', async () => {
    const user = addUser(`ren${E_ACUTE}-${randomUUID().slice(0, 8)}@public-forms.example`);
    const signedIn = await post('/v1/auth/login', { email: user.email, password: PASSWORD });
    expect(signedIn.status).toBe(200);
    const res = await post('/v1/auth/password-reset/request', { email: user.email });
    await authRouter._afterAnswers();
    expect(res.status).toBe(200);
    expect(resets.map((mail) => mail.to)).toEqual([user.email]);
  });
});

describe('a request for access that is not confirmed', () => {
  const ANSWER_START = /^If your request can be handled/;
  async function ask(email, name, company) {
    const res = await post('/v1/auth/register/request', { email, name, company });
    await authRouter._afterAnswers();
    return res;
  }
  const shown = (token) => getFrom(`/v1/auth/register/check-token?token=${token}`);
  const rowOf = (email) => get('SELECT full_name, company_text, state, mails FROM access_request WHERE email = ?', [email]);
  const linkTokens = () => confirmations.map((mail) => tokenOf(mail.verificationUrl));

  test('gives way to what is typed now: a new link is sent, the old one ends, and the page shows what is confirmed', async () => {
    const email = newAddress('gives-way');
    await ask(email, 'Someone Else', 'Call this number');
    await ask(email, 'Ada Lovelace', 'Acme Rail');
    expect(confirmations).toHaveLength(2);
    const [first, second] = linkTokens();
    expect((await shown(first)).status).toBe(404);
    const page = await shown(second);
    expect(page.status).toBe(200);
    expect(page.body).toEqual({ email, name: 'Ada Lovelace', companyName: 'Acme Rail' });
    expect(rowOf(email)).toMatchObject({ full_name: 'Ada Lovelace', company_text: 'Acme Rail', state: 'unverified', mails: 2 });
    expect(all('SELECT id FROM access_request WHERE email = ?', [email])).toHaveLength(1);
  });

  test('three e-mails a day per address; past that the last link stands for what was typed last', async () => {
    const email = newAddress('three');
    const answers = [];
    for (const [name, company] of [['A', 'First'], ['B', 'Second'], ['C', 'Third'], ['Ada Lovelace', 'Acme Rail'], ['E', 'Fifth']]) {
      answers.push(await ask(email, name, company));
    }
    for (const res of answers) {
      expect(res.status).toBe(200);
      expect(res.body.message).toMatch(ANSWER_START);
      expect(Object.keys(res.body)).toEqual(['message']);
    }
    expect(confirmations).toHaveLength(3);
    expect(rowOf(email)).toMatchObject({ full_name: 'E', company_text: 'Fifth', mails: 3 });

    // Its owner types their own request again, then uses the last link they were sent.
    await ask(email, 'Ada Lovelace', 'Acme Rail');
    expect(confirmations).toHaveLength(3);
    const last = linkTokens()[2];
    expect((await shown(last)).body).toEqual({ email, name: 'Ada Lovelace', companyName: 'Acme Rail' });
    const done = await post('/v1/auth/register/confirm', { token: last });
    expect(done.status).toBe(200);
    expect(rowOf(email)).toMatchObject({ full_name: 'Ada Lovelace', company_text: 'Acme Rail', state: 'verified' });
  });

  test('a day after the first e-mail the address is sent e-mails again', async () => {
    const email = newAddress('next-day');
    for (let i = 0; i < 4; i++) await ask(email, 'A', `Company ${i}`);
    expect(confirmations).toHaveLength(3);
    run('UPDATE access_request SET mails_since = mails_since - 86401 WHERE email = ?', [email]);
    await ask(email, 'A', 'Again');
    expect(confirmations).toHaveLength(4);
    expect(rowOf(email).mails).toBe(1);
  });

  test('a link that expired starts again from a first e-mail', async () => {
    const email = newAddress('expired');
    for (let i = 0; i < 3; i++) await ask(email, 'A', `Company ${i}`);
    run(`UPDATE access_request SET token_expires_at = '2000-01-01T00:00:00.000Z' WHERE email = ?`, [email]);
    await ask(email, 'A', 'After');
    expect(confirmations).toHaveLength(4);
    expect(rowOf(email)).toMatchObject({ company_text: 'After', mails: 1 });
  });

  test('once confirmed it is not replaced, and nothing more is sent', async () => {
    const email = newAddress('confirmed');
    await ask(email, 'Ada Lovelace', 'Acme Rail');
    expect((await post('/v1/auth/register/confirm', { token: linkTokens()[0] })).status).toBe(200);
    const again = await ask(email, 'Someone Else', 'Call this number');
    expect(again.body.message).toMatch(ANSWER_START);
    expect(confirmations).toHaveLength(1);
    expect(rowOf(email)).toMatchObject({ full_name: 'Ada Lovelace', company_text: 'Acme Rail', state: 'verified' });
  });

  test('an address that has an account is sent nothing', async () => {
    const user = addUser();
    const res = await ask(user.email, 'Ada', 'Acme Rail');
    expect(res.body.message).toMatch(ANSWER_START);
    expect(confirmations).toEqual([]);
    expect(rowOf(user.email)).toBeUndefined();
  });

  test('an e-mail that could not be sent leaves no request, and does not count', async () => {
    const email = newAddress('not-sent');
    mailer.sendVerificationEmail.mockRejectedValueOnce(new Error('the mail server is away'));
    await ask(email, 'Ada', 'Acme Rail');
    expect(rowOf(email)).toBeUndefined();
    await ask(email, 'Ada', 'Acme Rail');
    expect(confirmations).toHaveLength(1);
    expect(rowOf(email).mails).toBe(1);
  });
});

describe('the confirmation page', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const read = (file) => fs.readFileSync(path.join(__dirname, '..', '..', 'public', file), 'utf8');

  test('shows the name, the address and the company as text, and says not to confirm what is not one\'s own', () => {
    const page = read('verify-email.html');
    for (const id of ['info-name', 'info-email', 'info-company']) expect(page).toContain(`<span id="${id}"></span>`);
    expect(page).toContain('if they are not, do not confirm');
    const script = read(path.join('js', 'verify-email.js'));
    expect(script).toContain("document.getElementById('info-name').textContent    = data.name || '';");
    expect(script).not.toContain('innerHTML');
  });
});
