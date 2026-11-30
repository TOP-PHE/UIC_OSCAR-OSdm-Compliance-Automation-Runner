// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * sign-in-at-rest.test.js — #1477:
 *   - the session secret is kept encrypted in the database;
 *   - a link's token is kept as its SHA-256, and the link sent still works;
 *   - the two public forms that send a link answer first, the same for
 *     every address, whatever the mail server does.
 */

// The mailer, with a mail server set or not as each test says.
jest.mock('../../src/utils/mailer', () => {
  const real = jest.requireActual('../../src/utils/mailer');
  return Object.fromEntries(Object.keys(real).map((name) => [name, jest.fn()]));
});

const express = require('express');
const bcrypt = require('bcrypt');
const request = require('supertest');
const { randomUUID } = require('node:crypto');
const { run, get, all, colEncrypt, colDecrypt } = require('../../src/db/db');
const mailer = require('../../src/utils/mailer');
const AccessRequests = require('../../src/utils/accessRequests');
const { keptToken, isKept } = require('../../src/utils/linkTokens');
const sessionSecret = require('../../src/utils/sessionSecret');
const authRouter = require('../../src/api/routes/auth');

// What the server had answered when its work started: one entry per piece of work.
let lastRes = null;
const answeredFirst = [];

const app = express();
app.use(express.json());
app.use((req, res, next) => { lastRes = res; next(); });
app.use('/v1/auth', authRouter);
app.use((err, req, res, _next) => res.status(500).json({ status: 500, detail: err.message }));

const PASSWORD = 'At-Rest-Pwd-123';
const COMPANY = randomUUID();

function addUser(role = 'company_user', companyId = COMPANY, id = randomUUID()) {
  const email = `${role}-${id.slice(0, 8)}@at-rest.example`;
  run('INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, ?, ?)',
    [id, companyId, email, bcrypt.hashSync(PASSWORD, 4), role]);
  return { id, email };
}
const unknownAddress = () => `nobody-${randomUUID().slice(0, 8)}@at-rest.example`;
const signIn = (email, password) => request(app).post('/v1/auth/login').send({ email, password });

// A promise the test settles when it chooses: a mail server that has not answered yet.
function pending() {
  let settle;
  const promise = new Promise((resolve, reject) => { settle = { resolve, reject }; });
  return { promise, ...settle };
}

beforeAll(() => {
  run(`INSERT INTO companies (id, name, slug, auth_mode) VALUES (?, 'At rest', ?, 'bearer')`, [COMPANY, `at-rest-${COMPANY.slice(0, 8)}`]);
});

beforeEach(() => {
  for (const fn of Object.values(mailer)) fn.mockReset();
  mailer.isSmtpConfigured.mockReturnValue(true);
  mailer.sendAccountNotice.mockResolvedValue({});
  answeredFirst.length = 0;
});

describe('the session secret, as the database keeps it', () => {
  const stored = () => get(`SELECT value, updated_by FROM server_config WHERE key = 'JWT_SECRET'`);
  const put = (value) => run(
    `INSERT INTO server_config (key, value) VALUES ('JWT_SECRET', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [value]);
  let before;
  let envBefore;
  beforeAll(() => { before = stored(); envBefore = process.env.JWT_SECRET; });
  afterAll(() => {
    if (before) put(before.value); else run(`DELETE FROM server_config WHERE key = 'JWT_SECRET'`);
    process.env.JWT_SECRET = envBefore;
  });

  test('a first start makes one and stores it encrypted', () => {
    run(`DELETE FROM server_config WHERE key = 'JWT_SECRET'`);
    expect(sessionSecret.load()).toBe('made');
    expect(process.env.JWT_SECRET).toMatch(/^[0-9a-f]{64}$/);
    expect(stored().value).not.toContain(process.env.JWT_SECRET);
    expect(colDecrypt(stored().value)).toBe(process.env.JWT_SECRET);
    expect(sessionSecret.storedEncrypted()).toBe(true);
  });

  test('one stored in clear by an earlier version is encrypted, and stays the same secret: sessions go on', () => {
    const clear = 'a'.repeat(64);
    put(clear);
    expect(sessionSecret.storedEncrypted()).toBe(false);
    expect(sessionSecret.load()).toBe('converted');
    expect(process.env.JWT_SECRET).toBe(clear);
    expect(stored().value).not.toContain(clear);
    expect(colDecrypt(stored().value)).toBe(clear);
  });

  test('one stored encrypted is read, and what is stored does not change', () => {
    const secret = 'b'.repeat(64);
    put(colEncrypt(secret));
    const value = stored().value;
    expect(sessionSecret.load()).toBe('read');
    expect(process.env.JWT_SECRET).toBe(secret);
    expect(stored().value).toBe(value);
  });

  test('one that cannot be read with this key is replaced: every session ends', () => {
    const secret = 'c'.repeat(64);
    const written = colEncrypt(secret);
    // As written by another key: the same form, a body this key does not open.
    const prefix = written.slice(0, written.lastIndexOf(':') + 1);
    put(`${prefix}${Buffer.alloc(60, 7).toString('base64')}`);
    expect(sessionSecret.storedEncrypted()).toBe(true);
    const quiet = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(sessionSecret.load()).toBe('replaced');
    } finally {
      quiet.mockRestore();
    }
    expect(process.env.JWT_SECRET).toMatch(/^[0-9a-f]{64}$/);
    expect(process.env.JWT_SECRET).not.toBe(secret);
    expect(colDecrypt(stored().value)).toBe(process.env.JWT_SECRET);
  });

  test('an administrator\'s rotation stores the new one encrypted, with who asked', () => {
    put(colEncrypt('d'.repeat(64)));
    sessionSecret.load();
    sessionSecret.replace('admin@at-rest.example');
    expect(process.env.JWT_SECRET).not.toBe('d'.repeat(64));
    expect(colDecrypt(stored().value)).toBe(process.env.JWT_SECRET);
    expect(stored().value).not.toContain(process.env.JWT_SECRET);
    expect(stored().updated_by).toBe('admin@at-rest.example');
  });
});

describe('a link\'s token is kept as its SHA-256', () => {
  test('keptToken is the SHA-256 of the token; isKept tells a kept one from a token', () => {
    const token = randomUUID();
    expect(keptToken(token)).toMatch(/^[0-9a-f]{64}$/);
    expect(keptToken(token)).toBe(keptToken(token));
    expect(keptToken(token)).not.toBe(keptToken(randomUUID()));
    expect(isKept(keptToken(token))).toBe(true);
    for (const value of [token, '', null, undefined, 42, 'A'.repeat(64)]) expect(isKept(value)).toBe(false);
  });

  test('a password reset asked without a mail server (development): the link answered works, the database holds no token', async () => {
    mailer.isSmtpConfigured.mockReturnValue(false);
    mailer.sendPasswordResetEmail.mockResolvedValue({ devMode: true });
    const user = addUser();
    const asked = await request(app).post('/v1/auth/password-reset/request').send({ email: user.email });
    expect(asked.status).toBe(200);
    const token = new URL(asked.body.resetUrl).searchParams.get('token');
    const row = get('SELECT token FROM password_reset_tokens WHERE user_id = ?', [user.id]);
    expect(row.token).toBe(keptToken(token));
    expect(row.token).not.toBe(token);
    expect((await request(app).get('/v1/auth/password-reset/check-token').query({ token })).body).toEqual({ email: user.email });
    // What the database keeps opens nothing.
    expect((await request(app).get('/v1/auth/password-reset/check-token').query({ token: row.token })).status).toBe(404);
    const reset = await request(app).post('/v1/auth/password-reset/confirm').send({ token, password: 'Another-Pwd-456' });
    expect(reset.status).toBe(200);
    expect(get('SELECT COUNT(*) AS n FROM password_reset_tokens WHERE user_id = ?', [user.id]).n).toBe(0);
    expect((await signIn(user.email, 'Another-Pwd-456')).status).toBe(200);
  });

  test('an access request (development): the link answered confirms the address, the database holds no token', async () => {
    mailer.isSmtpConfigured.mockReturnValue(false);
    mailer.sendVerificationEmail.mockResolvedValue({ devMode: true });
    const email = unknownAddress();
    const asked = await request(app).post('/v1/auth/register/request').send({ email, name: 'Ada', company: 'Acme' });
    const token = new URL(asked.body.verificationUrl).searchParams.get('token');
    const row = get('SELECT token FROM access_request WHERE email = ?', [email]);
    expect(row.token).toBe(keptToken(token));
    expect((await request(app).get('/v1/auth/register/check-token').query({ token: row.token })).status).toBe(404);
    expect((await request(app).post('/v1/auth/register/confirm').send({ token })).status).toBe(200);
    expect(get('SELECT state, token FROM access_request WHERE email = ?', [email])).toEqual({ state: 'verified', token: null });
  });

  test('an expired reset link is refused and removed', async () => {
    const user = addUser();
    const token = randomUUID();
    run('INSERT INTO password_reset_tokens (id, user_id, token, expires_at, requested_ip) VALUES (?, ?, ?, ?, NULL)',
      [randomUUID(), user.id, keptToken(token), new Date(Date.now() - 1000).toISOString()]);
    expect((await request(app).get('/v1/auth/password-reset/check-token').query({ token })).status).toBe(410);
    expect(get('SELECT COUNT(*) AS n FROM password_reset_tokens WHERE user_id = ?', [user.id]).n).toBe(0);
    run('INSERT INTO password_reset_tokens (id, user_id, token, expires_at, requested_ip) VALUES (?, ?, ?, ?, NULL)',
      [randomUUID(), user.id, keptToken(token), new Date(Date.now() - 1000).toISOString()]);
    expect((await request(app).post('/v1/auth/password-reset/confirm').send({ token, password: 'Another-Pwd-456' })).status).toBe(410);
    expect(get('SELECT COUNT(*) AS n FROM password_reset_tokens WHERE user_id = ?', [user.id]).n).toBe(0);
  });
});

describe('an access request answers first, the same for every address', () => {
  const ask = (email) => request(app).post('/v1/auth/register/request').send({ email, name: 'Ada Lovelace', company: 'Acme' });
  const ANSWER = { message: 'If your request can be handled, you will receive an e-mail with a link to confirm your address.' };

  test('an address without an account: answered while the mail server has not answered yet', async () => {
    const mail = pending();
    mailer.sendVerificationEmail.mockImplementation(() => { answeredFirst.push(lastRes.headersSent); return mail.promise; });
    const email = unknownAddress();
    const res = await ask(email);                      // resolves: the answer did not wait for the mail
    expect(res.status).toBe(200);
    expect(res.body).toEqual(ANSWER);
    mail.resolve({});
    await authRouter._afterAnswers();
    expect(answeredFirst).toEqual([true]);
    expect(mailer.sendVerificationEmail).toHaveBeenCalledTimes(1);
    const sent = mailer.sendVerificationEmail.mock.calls[0][0];
    expect(sent.to).toBe(email);
    const row = get('SELECT token, state FROM access_request WHERE email = ?', [email]);
    expect(row).toEqual({ state: 'unverified', token: keptToken(new URL(sent.verificationUrl).searchParams.get('token')) });
  });

  // #1497: only a confirmed request holds its address; one that is not gives way (public-forms.test.js).
  test('an address with an account, and one whose request is confirmed: the same answer, nothing sent', async () => {
    const known = addUser();
    const open = unknownAddress();
    mailer.sendVerificationEmail.mockResolvedValue({});
    await ask(open);
    await authRouter._afterAnswers();
    run(`UPDATE access_request SET state = 'verified', verified_at = datetime('now'), token = NULL, token_expires_at = NULL WHERE email = ?`, [open]);
    mailer.sendVerificationEmail.mockClear();
    for (const email of [known.email, open]) {
      const res = await ask(email);
      expect([res.status, res.body]).toEqual([200, ANSWER]);
    }
    await authRouter._afterAnswers();
    expect(mailer.sendVerificationEmail).not.toHaveBeenCalled();
  });

  test('the request is made only once the answer has gone', async () => {
    const create = jest.spyOn(AccessRequests, 'createRequest').mockImplementation((...args) => {
      answeredFirst.push(lastRes.headersSent);
      create.mockRestore();
      return AccessRequests.createRequest(...args);
    });
    mailer.sendVerificationEmail.mockResolvedValue({});
    await ask(unknownAddress());
    await authRouter._afterAnswers();
    expect(answeredFirst).toEqual([true]);
  });

  test('a mail server that fails, or none set in production: the same answer; the request goes, the address may ask again', async () => {
    const email = unknownAddress();
    mailer.sendVerificationEmail.mockRejectedValue(new Error('the mail server refused'));
    const res = await ask(email);
    expect([res.status, res.body]).toEqual([200, ANSWER]);
    await authRouter._afterAnswers();
    expect(get('SELECT id FROM access_request WHERE email = ?', [email])).toBeUndefined();

    mailer.sendVerificationEmail.mockResolvedValue({});
    const again = await ask(email);
    expect([again.status, again.body]).toEqual([200, ANSWER]);
    await authRouter._afterAnswers();
    expect(get('SELECT state FROM access_request WHERE email = ?', [email])).toEqual({ state: 'unverified' });

    // Production with no mail server: no link in the answer, the same answer.
    const saved = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    mailer.isSmtpConfigured.mockReturnValue(false);
    mailer.sendVerificationEmail.mockRejectedValue(new Error('SMTP is not configured'));
    try {
      const prod = await ask(unknownAddress());
      expect([prod.status, prod.body]).toEqual([200, ANSWER]);
      await authRouter._afterAnswers();
    } finally {
      process.env.NODE_ENV = saved;
    }
  });
});

describe('a password reset request answers first, the same for every address', () => {
  const ask = (email) => request(app).post('/v1/auth/password-reset/request').send({ email });
  const ANSWER = { message: 'If an account exists for this email, a password-reset link has been sent.' };

  test('an account: answered while the mail server has not answered yet; the link sent works', async () => {
    const user = addUser();
    const mail = pending();
    // What the server hands the mailer: the address and the link, as its owner receives them.
    const handed = [];
    mailer.sendPasswordResetEmail.mockImplementation((message) => {
      handed.push(message);
      answeredFirst.push(lastRes.headersSent);
      return mail.promise;
    });
    const res = await ask(user.email);
    expect([res.status, res.body]).toEqual([200, ANSWER]);
    mail.resolve({});
    await authRouter._afterAnswers();
    expect(answeredFirst).toEqual([true]);
    expect(handed).toHaveLength(1);
    expect(handed[0].to).toBe(user.email);
    const token = new URL(handed[0].resetUrl).searchParams.get('token');
    expect(get('SELECT token FROM password_reset_tokens WHERE user_id = ?', [user.id]).token).toBe(keptToken(token));
    expect((await request(app).post('/v1/auth/password-reset/confirm').send({ token, password: 'Another-Pwd-456' })).status).toBe(200);
    expect(all(`SELECT event_type FROM auth_events WHERE email = ? AND event_type = 'password_reset_requested'`, [user.email])).toHaveLength(1);
  });

  test('no account, a Company API account, a mail server that fails: the same answer', async () => {
    const api = addUser('api_client');
    const failing = addUser();
    mailer.sendPasswordResetEmail.mockRejectedValue(new Error('the mail server refused'));
    for (const email of [unknownAddress(), api.email, failing.email]) {
      const res = await ask(email);
      expect([email, res.status, res.body]).toEqual([email, 200, ANSWER]);
    }
    await authRouter._afterAnswers();
    expect(mailer.sendPasswordResetEmail).toHaveBeenCalledTimes(1);
    expect(mailer.sendPasswordResetEmail.mock.calls[0][0].to).toBe(failing.email);
    expect(get('SELECT COUNT(*) AS n FROM password_reset_tokens WHERE user_id = ?', [api.id]).n).toBe(0);
  });
});
