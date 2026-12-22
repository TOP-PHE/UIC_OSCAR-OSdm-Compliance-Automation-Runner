// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * wrong-attempts-series.test.js — wrong passwords, and wrong two-factor
 * codes, typed a few at a time (maintainer 2026-12-10): the 20th of a series
 * tells the owner by e-mail, a wrong one 3 hours after that pauses the
 * count, a right one ends the series, and each count of the sign-in keeps
 * its own. The rules alone are unit/login-lock.test.js; the pause after ten
 * in a quarter of an hour is login-lock.test.js (passwords) and
 * code-pause.test.js (codes).
 *
 * Time is moved by writing the stored count: a quarter of an hour later is
 * a window that has closed; three hours later is the moment the owner was
 * told, set three hours back.
 */

process.env.JWT_SECRET = 'test-jwt-secret-for-wrong-attempts-series';
process.env.AUTH_RATE_LIMIT_MAX = '5000';
jest.setTimeout(180_000);

jest.mock('../../src/utils/mailer', () => ({
  ...jest.requireActual('../../src/utils/mailer'),
  sendAccountNotice: jest.fn(() => Promise.resolve({ devMode: true })),
}));

// The sign-ins of this file come from browsers their account has not used:
// the e-mail of such a sign-in is integration/new-browser-notice.test.js's
// (#1668), and is left out of the notices counted here.
jest.mock('../../src/api/helpers/newBrowserNotice', () => ({
  ...jest.requireActual('../../src/api/helpers/newBrowserNotice'),
  tellOwnerOfNewBrowser: jest.fn(),
}));

const express = require('express');
const bcrypt  = require('bcrypt');
const request = require('supertest');
const { randomUUID } = require('node:crypto');
const { run, get, all, encrypt } = require('../../src/db/db');
const { keptToken } = require('../../src/utils/linkTokens');
const { sendAccountNotice } = require('../../src/utils/mailer');
const B = require('../../src/utils/browserCookie');
const T = require('../../src/utils/totp');
const L = require('../../src/utils/loginLock');
const Mfa = require('../../src/api/helpers/mfa');
const LoginLock = require('../../src/api/helpers/loginLock');
const { main: resetCommand } = require('../../src/cli/reset-mfa');

const app = express();
app.use(express.json());
app.use('/v1/auth', require('../../src/api/routes/auth'));
app.use('/v1/me/mfa', require('../../src/api/routes/me-mfa'));
app.use((err, req, res, _next) => res.status(500).json({ status: 500, detail: err.message }));

const PASSWORD = 'Series-Pwd-1';
const NAME = B.PLAIN_NAME;
const COMPANY = randomUUID();
const HOUR = 3600;
const SERIES_SUBJECT = 'OSCAR — wrong passwords for your account';
const PAUSE_SUBJECT = 'OSCAR — sign-in to your account is paused';
const CODE_SERIES_SUBJECT = 'OSCAR — wrong two-factor codes for your account';
const CODE_PAUSE_SUBJECT = 'OSCAR — the two-factor codes of your account are paused';

function addUser(role = 'company_user') {
  const id = randomUUID();
  const email = `${role}-${id.slice(0, 8)}@series.example`;
  run('INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, ?, ?)',
    [id, COMPANY, email, bcrypt.hashSync(PASSWORD, 4), role]);
  return { id, email };
}

function addUserWithFactor() {
  const user = addUser();
  const secret = T.base32Encode(T.newSecret());
  run("UPDATE users SET mfa_secret_enc = ?, mfa_enabled_at = datetime('now') WHERE id = ?", [encrypt(secret), user.id]);
  return { ...user, secret };
}

const codeAt = (secret, nowMs) => T.hotp(T.base32Decode(secret), T.stepAt(nowMs));
function wrongAt(secret, nowMs) {
  const near = new Set([-1, 0, 1].map((d) => codeAt(secret, nowMs + d * 30_000)));
  return ['000000', '111111', '222222', '333333'].find((code) => !near.has(code));
}

/** A browser: it keeps the cookies an answer sets, and sends them with each request. */
function browser() {
  const jar = new Map();
  const keep = (res) => {
    for (const line of res.headers['set-cookie'] || []) {
      const pair = line.split(';')[0];
      const at = pair.indexOf('=');
      if (pair.slice(at + 1) === '') jar.delete(pair.slice(0, at));
      else jar.set(pair.slice(0, at), pair.slice(at + 1));
    }
    return res;
  };
  const send = async (method, path, body) => {
    const req = request(app)[method](path);
    if (jar.size) req.set('Cookie', [...jar].map(([name, value]) => `${name}=${value}`).join('; '));
    return keep(await req.send(body));
  };
  return {
    jar,
    post: (path, body) => send('post', path, body),
    signIn: (email, password = PASSWORD) => send('post', '/v1/auth/login', { email, password }),
    token: () => (jar.get(NAME) || '').split('.')[0] || null,
  };
}

const nowSeconds = () => Math.floor(Date.now() / 1000);
const signIn = (email, password) => request(app).post('/v1/auth/login').send({ email, password });
const key = (email) => LoginLock.keyOf(email.toLowerCase());
const lockRow = (email) => get('SELECT * FROM login_lock WHERE email_hash = ?', [key(email)]);
const browserRow = (b) => get('SELECT * FROM known_browser WHERE token_hash = ?', [B.keptOf(b.token())]);
const codeRow = (user) => get('SELECT mfa_failures, mfa_locked_until, mfa_lock_level, mfa_slow_failures, mfa_slow_last, mfa_slow_told_at FROM users WHERE id = ?', [user.id]);
const events = (email, type) => all('SELECT event_type FROM auth_events WHERE email = ? AND event_type = ?', [email, type]).length;
const subjects = () => sendAccountNotice.mock.calls.map(([notice]) => notice.subject);

// A quarter of an hour later, for each store: the window has closed.
const laterFor = {
  address: (email) => run('UPDATE login_lock SET failures = 0, failures_since = 0 WHERE email_hash = ?', [key(email)]),
  browser: (b) => run('UPDATE known_browser SET failures = 0, failures_since = 0 WHERE token_hash = ?', [B.keptOf(b.token())]),
  codes: (user) => run('UPDATE users SET mfa_failures = 0, mfa_failures_since = NULL WHERE id = ?', [user.id]),
};

/** `n` wrong passwords for `email`, nine to a quarter of an hour: every answer. */
async function wrongPasswords(email, n, { send = (password) => signIn(email, password), later = () => laterFor.address(email) } = {}) {
  const answers = [];
  for (let i = 0; i < n; i++) {
    if (i && i % 9 === 0) later();
    answers.push(await send(`Wrong-Password-${i}`));
  }
  later();
  return answers;
}

/** `n` wrong codes of `user` on the account's count, nine to a quarter of an hour: every answer. */
async function wrongCodes(user, n) {
  const mfaToken = (await signIn(user.email, PASSWORD)).body.mfa_token;
  const answers = [];
  for (let i = 0; i < n; i++) {
    if (i && i % 9 === 0) laterFor.codes(user);
    answers.push(await request(app).post('/v1/auth/mfa/verify').send({ mfa_token: mfaToken, code: wrongAt(user.secret, Date.now()) }));
  }
  laterFor.codes(user);
  return answers;
}

const statuses = (answers) => answers.map((r) => r.status);

beforeAll(() => {
  run(`INSERT INTO companies (id, name, slug, auth_mode) VALUES (?, 'Series', ?, 'bearer')`, [COMPANY, `series-${COMPANY.slice(0, 8)}`]);
});
beforeEach(() => sendAccountNotice.mockClear());

describe('wrong passwords a few at a time, for an account', () => {
  test('the 20th is answered like the others, tells its owner once and writes one line', async () => {
    const user = addUser();
    const answers = await wrongPasswords(user.email, 22);
    expect(statuses(answers)).toEqual(Array(22).fill(401));
    expect(new Set(answers.map((r) => JSON.stringify(r.body))).size).toBe(1);
    expect(subjects()).toEqual([SERIES_SUBJECT]);
    const notice = sendAccountNotice.mock.calls[0][0];
    expect(notice.to).toBe(user.email);
    expect(notice.lines[0]).toBe('20 wrong passwords have been typed for your account, a few at a time, with no right one between them.');
    expect(notice.lines[1]).toContain('Nothing is paused yet. A wrong password typed 3 hours from now, or later, pauses the sign-in to your account');
    expect(notice.lines[1]).toContain('A browser that signed in to your account in the last 90 days is not paused by it.');
    expect(notice.url).toMatch(/\/forgot-password\.html$/);
    expect(events(user.email, 'login_wrong_series')).toBe(1);
    expect(lockRow(user.email)).toMatchObject({ slow_failures: 22, locked_until: 0 });
    expect(lockRow(user.email).slow_told_at).toBeGreaterThan(nowSeconds() - 60);
  });

  test('nineteen tell nobody', async () => {
    const user = addUser();
    await wrongPasswords(user.email, 19);
    expect(sendAccountNotice).not.toHaveBeenCalled();
    expect(events(user.email, 'login_wrong_series')).toBe(0);
    expect(lockRow(user.email)).toMatchObject({ slow_failures: 19, slow_told_at: 0 });
  });

  test('a wrong password 3 hours after its owner was told pauses the sign-in, 15 minutes, with the pause\'s e-mail', async () => {
    const user = addUser();
    await wrongPasswords(user.email, 20);
    sendAccountNotice.mockClear();
    // One second short of the three hours: still answered 401.
    run('UPDATE login_lock SET slow_told_at = ? WHERE email_hash = ?', [nowSeconds() - 3 * HOUR + 30, key(user.email)]);
    expect((await signIn(user.email, 'Wrong-Again')).status).toBe(401);
    run('UPDATE login_lock SET slow_told_at = ? WHERE email_hash = ?', [nowSeconds() - 3 * HOUR, key(user.email)]);
    const paused = await signIn(user.email, 'Wrong-Once-More');
    expect(paused.status).toBe(429);
    expect(paused.headers['retry-after']).toBe('900');
    expect(paused.body.detail).toBe('Too many wrong passwords for this address. Sign-in is paused for 15 minutes; a password reset lifts the pause.');
    expect(events(user.email, 'login_locked:900s')).toBe(1);
    expect(subjects()).toEqual([PAUSE_SUBJECT]);
    expect(sendAccountNotice.mock.calls[0][0].lines[0]).toContain('Too many wrong passwords were typed for your account, so OSCAR refuses every password for it for 15 minutes, until ');
    // While it lasts the right password is refused too.
    expect((await signIn(user.email, PASSWORD)).status).toBe(429);
  });

  test('after that pause one wrong password pauses again, twice as long', async () => {
    const user = addUser();
    await wrongPasswords(user.email, 20);
    run('UPDATE login_lock SET slow_told_at = ? WHERE email_hash = ?', [nowSeconds() - 3 * HOUR, key(user.email)]);
    expect((await signIn(user.email, 'Wrong-A')).status).toBe(429);
    run('UPDATE login_lock SET locked_until = ? WHERE email_hash = ?', [nowSeconds() - 60, key(user.email)]);   // the pause ended a minute ago
    const again = await signIn(user.email, 'Wrong-B');
    expect(again.status).toBe(429);
    expect(again.headers['retry-after']).toBe('1800');
    expect(lockRow(user.email)).toMatchObject({ lock_level: 2, slow_failures: 22 });
  });

  test('the right password ends the series: twenty more are needed to tell its owner', async () => {
    const user = addUser();
    await wrongPasswords(user.email, 19);
    expect((await signIn(user.email, PASSWORD)).status).toBe(200);
    expect(lockRow(user.email)).toMatchObject({ failures: 0, slow_failures: 0, slow_last: 0, slow_told_at: 0 });
    await wrongPasswords(user.email, 19);
    expect(sendAccountNotice).not.toHaveBeenCalled();
    await wrongPasswords(user.email, 1);
    expect(subjects()).toEqual([SERIES_SUBJECT]);
  });

  test('the right password after its owner was told ends it too: nothing is paused 3 hours later', async () => {
    const user = addUser();
    await wrongPasswords(user.email, 20);
    expect((await signIn(user.email, PASSWORD)).status).toBe(200);
    expect(lockRow(user.email).slow_told_at).toBe(0);
    expect((await signIn(user.email, 'Wrong-Later')).status).toBe(401);
    expect(lockRow(user.email)).toMatchObject({ slow_failures: 1, locked_until: 0 });
  });

  test('30 days without a wrong password end a series its owner was not told of', async () => {
    const user = addUser();
    await wrongPasswords(user.email, 19);
    run('UPDATE login_lock SET slow_last = ? WHERE email_hash = ?', [nowSeconds() - 30 * 24 * HOUR - 5, key(user.email)]);
    expect((await signIn(user.email, 'Wrong-Next-Month')).status).toBe(401);
    expect(lockRow(user.email)).toMatchObject({ slow_failures: 1, slow_told_at: 0 });
    expect(sendAccountNotice).not.toHaveBeenCalled();
  });

  test('a day without one does not: the next wrong password is the 20th, and its owner is told', async () => {
    const user = addUser();
    await wrongPasswords(user.email, 19);
    run('UPDATE login_lock SET slow_last = ? WHERE email_hash = ?', [nowSeconds() - 24 * HOUR - 5, key(user.email)]);
    expect((await signIn(user.email, 'Wrong-Next-Day')).status).toBe(401);
    expect(lockRow(user.email)).toMatchObject({ slow_failures: 20, locked_until: 0 });
    expect(subjects()).toEqual([SERIES_SUBJECT]);
    expect(events(user.email, 'login_wrong_series')).toBe(1);
  });

  test('once its owner was told, the series does not end by time: a wrong password 60 days later pauses the sign-in', async () => {
    const user = addUser();
    await wrongPasswords(user.email, 20);
    sendAccountNotice.mockClear();
    const longAgo = nowSeconds() - 60 * 24 * HOUR;
    run('UPDATE login_lock SET slow_last = ?, slow_told_at = ? WHERE email_hash = ?', [longAgo, longAgo, key(user.email)]);
    const paused = await signIn(user.email, 'Wrong-Much-Later');
    expect(paused.status).toBe(429);
    expect(paused.headers['retry-after']).toBe('900');
    expect(subjects()).toEqual([PAUSE_SUBJECT]);
    expect(lockRow(user.email)).toMatchObject({ slow_failures: 21, slow_told_at: longAgo });
  });

  test('the right password ends it 60 days later as on the day: nothing is paused, and the count starts again', async () => {
    const user = addUser();
    await wrongPasswords(user.email, 20);
    sendAccountNotice.mockClear();
    const longAgo = nowSeconds() - 60 * 24 * HOUR;
    run('UPDATE login_lock SET slow_last = ?, slow_told_at = ? WHERE email_hash = ?', [longAgo, longAgo, key(user.email)]);
    expect((await signIn(user.email, PASSWORD)).status).toBe(200);
    expect(lockRow(user.email)).toMatchObject({ slow_failures: 0, slow_told_at: 0, locked_until: 0 });
    expect((await signIn(user.email, 'Wrong-After')).status).toBe(401);
    expect(lockRow(user.email)).toMatchObject({ slow_failures: 1, slow_told_at: 0, locked_until: 0 });
    expect(sendAccountNotice).not.toHaveBeenCalled();
  });

  test('its row is kept as long as the series: 30 days from its last wrong password, and without end once its owner was told', async () => {
    const user = addUser();
    await wrongPasswords(user.email, 1);
    const row = lockRow(user.email);
    expect(row.expires_at).toBe(row.slow_last + L.SLOW_IDLE_SECONDS);
    expect(L.SLOW_IDLE_SECONDS).toBe(30 * 24 * HOUR);

    const told = addUser();
    await wrongPasswords(told.email, 20);
    expect(lockRow(told.email).expires_at).toBe(L.NO_EXPIRY);
    // The rows that no longer matter go at the next attempt of any address;
    // this one stays, a year later too.
    const gone = addUser();
    await wrongPasswords(gone.email, 1);
    run('UPDATE login_lock SET expires_at = ? WHERE email_hash = ?', [nowSeconds() - 5, key(gone.email)]);
    LoginLock._resetPrune();
    LoginLock.beginAttempt(`nobody-${randomUUID().slice(0, 8)}@series.example`, { now: nowSeconds() + 365 * 24 * HOUR });
    expect(lockRow(gone.email)).toBeUndefined();
    expect(lockRow(told.email)).toMatchObject({ slow_failures: 20 });
  });

  test('the e-mail of the 20th says what ends the count', async () => {
    const user = addUser();
    await wrongPasswords(user.email, 20);
    const notice = sendAccountNotice.mock.calls[0][0];
    expect(notice.lines[2]).toBe('If it was you, sign in with the right password from the same browser, or reset your password from the sign-in page: either ends the count at once. Time alone does not end it.');
    expect(JSON.stringify(notice)).not.toMatch(/day without/i);
  });

  test('a password reset carried through ends the series with the count', async () => {
    const user = addUser();
    await wrongPasswords(user.email, 20);
    const token = randomUUID();
    run('INSERT INTO password_reset_tokens (id, user_id, token, expires_at, requested_ip) VALUES (?, ?, ?, ?, NULL)',
      [randomUUID(), user.id, keptToken(token), new Date(Date.now() + 3600_000).toISOString()]);
    expect((await request(app).post('/v1/auth/password-reset/confirm').send({ token, password: 'Another-Pwd-123' })).status).toBe(200);
    expect(lockRow(user.email)).toBeUndefined();
  });

  test('a Company API account is counted and paused like any address, with no e-mail', async () => {
    const account = addUser('api_client');
    await wrongPasswords(account.email, 20);
    expect(lockRow(account.email).slow_told_at).toBeGreaterThan(0);
    run('UPDATE login_lock SET slow_told_at = ? WHERE email_hash = ?', [nowSeconds() - 3 * HOUR, key(account.email)]);
    expect((await signIn(account.email, 'Wrong')).status).toBe(429);
    expect(sendAccountNotice).not.toHaveBeenCalled();
  });
});

describe('an address without an account', () => {
  test('answers exactly as an account does, through the 20th and the pause, and nobody is written to', async () => {
    const user = addUser();
    const nobody = `nobody-${randomUUID().slice(0, 8)}@series.example`;
    const strip = (r) => ({ status: r.status, wait: r.headers['retry-after'], body: r.body });
    const both = [];
    for (const email of [user.email, nobody]) {
      const answers = await wrongPasswords(email, 21);
      run('UPDATE login_lock SET slow_told_at = ? WHERE email_hash = ?', [nowSeconds() - 3 * HOUR, key(email)]);
      answers.push(await signIn(email, 'Wrong-After-Three-Hours'));
      both.push(answers.map(strip));
    }
    expect(both[1]).toEqual(both[0]);
    expect(both[1].at(-1)).toMatchObject({ status: 429, wait: '900' });
    expect(lockRow(nobody)).toMatchObject({ slow_failures: 22, lock_level: 1 });
    expect(sendAccountNotice.mock.calls.map(([notice]) => notice.to)).toEqual([user.email, user.email]);
    expect(events(nobody, 'login_wrong_series')).toBe(1);
  });
});

describe('a browser known for the account', () => {
  test('keeps a series of its own: what is typed in it tells its owner of that browser, and the address\'s count is not touched', async () => {
    const user = addUser();
    const own = browser();
    expect((await own.signIn(user.email)).status).toBe(200);
    const answers = await wrongPasswords(user.email, 20, {
      send: (password) => own.signIn(user.email, password),
      later: () => laterFor.browser(own),
    });
    expect(statuses(answers)).toEqual(Array(20).fill(401));
    expect(subjects()).toEqual([SERIES_SUBJECT]);
    const { lines } = sendAccountNotice.mock.calls[0][0];
    expect(lines[0]).toContain('from a browser that had signed in to it before');
    expect(lines[1]).toContain('A wrong password typed from that browser 3 hours from now, or later, pauses the sign-in from it');
    expect(browserRow(own)).toMatchObject({ slow_failures: 20 });
    expect(lockRow(user.email)?.slow_failures || 0).toBe(0);
    // Three hours later it is that browser that is paused, and no other.
    run('UPDATE known_browser SET slow_told_at = ? WHERE token_hash = ?', [nowSeconds() - 3 * HOUR, B.keptOf(own.token())]);
    expect((await own.signIn(user.email, 'Wrong-Again')).status).toBe(429);
    expect((await signIn(user.email, PASSWORD)).status).toBe(200);
  });

  test('wrong passwords typed elsewhere leave its series empty, and its right password leaves theirs', async () => {
    const user = addUser();
    const own = browser();
    expect((await own.signIn(user.email)).status).toBe(200);
    await wrongPasswords(user.email, 19);
    expect((await own.signIn(user.email)).status).toBe(200);
    expect(browserRow(own)).toMatchObject({ slow_failures: 0 });
    expect(lockRow(user.email)).toMatchObject({ slow_failures: 19 });
    await wrongPasswords(user.email, 1);
    expect(subjects()).toEqual([SERIES_SUBJECT]);
  });

  test('the browser that carries a password reset through keeps its row, its series emptied', async () => {
    const user = addUser();
    const own = browser();
    expect((await own.signIn(user.email)).status).toBe(200);
    await wrongPasswords(user.email, 20, { send: (password) => own.signIn(user.email, password), later: () => laterFor.browser(own) });
    expect(browserRow(own).slow_told_at).toBeGreaterThan(0);
    const token = randomUUID();
    run('INSERT INTO password_reset_tokens (id, user_id, token, expires_at, requested_ip) VALUES (?, ?, ?, ?, NULL)',
      [randomUUID(), user.id, keptToken(token), new Date(Date.now() + 3600_000).toISOString()]);
    expect((await own.post('/v1/auth/password-reset/confirm', { token, password: 'Another-Pwd-123' })).status).toBe(200);
    expect(browserRow(own)).toMatchObject({ failures: 0, slow_failures: 0, slow_last: 0, slow_told_at: 0 });
  });
});

describe('a setting that asks for the password', () => {
  test('counts in the series: the 20th wrong one there tells the owner, and one 3 hours later pauses the sign-in', async () => {
    const user = addUser();
    const session = (await signIn(user.email, PASSWORD)).body.token;
    const setup = (password) => request(app).post('/v1/me/mfa/setup').set('Authorization', `Bearer ${session}`).send({ password });
    const answers = await wrongPasswords(user.email, 20, { send: setup });
    expect(statuses(answers)).toEqual(Array(20).fill(403));
    expect(subjects()).toEqual([SERIES_SUBJECT]);
    expect(events(user.email, 'login_wrong_series')).toBe(1);
    run('UPDATE login_lock SET slow_told_at = ? WHERE email_hash = ?', [nowSeconds() - 3 * HOUR, key(user.email)]);
    const paused = await setup('Wrong-Again');
    expect(paused.status).toBe(429);
    expect(subjects()).toEqual([SERIES_SUBJECT, PAUSE_SUBJECT]);
    expect(events(user.email, 'login_locked:900s')).toBe(1);
  });
});

describe('wrong two-factor codes a few at a time', () => {
  test('the 20th is answered like the others, tells the owner once and writes one line', async () => {
    const user = addUserWithFactor();
    const answers = await wrongCodes(user, 22);
    expect(statuses(answers)).toEqual(Array(22).fill(403));
    expect(subjects()).toEqual([CODE_SERIES_SUBJECT]);
    const notice = sendAccountNotice.mock.calls[0][0];
    expect(notice.to).toBe(user.email);
    expect(notice.lines[0]).toBe('20 wrong two-factor codes have been typed for your account, after its password, a few at a time, with no right one between them.');
    expect(notice.lines[1]).toContain('A wrong code typed 3 hours from now, or later, pauses the codes of your account');
    expect(notice.lines[3]).toContain('someone knows your password');
    expect(events(user.email, 'mfa_wrong_series')).toBe(1);
    expect(codeRow(user)).toMatchObject({ mfa_slow_failures: 22, mfa_locked_until: 0 });
  });

  test('a wrong code 3 hours after the owner was told pauses the codes, 15 minutes, with the pause\'s e-mail', async () => {
    const user = addUserWithFactor();
    await wrongCodes(user, 20);
    sendAccountNotice.mockClear();
    run('UPDATE users SET mfa_slow_told_at = ? WHERE id = ?', [nowSeconds() - 3 * HOUR + 30, user.id]);
    expect(statuses(await wrongCodes(user, 1))).toEqual([403]);
    run('UPDATE users SET mfa_slow_told_at = ? WHERE id = ?', [nowSeconds() - 3 * HOUR, user.id]);
    const [paused] = await wrongCodes(user, 1);
    expect(paused.status).toBe(429);
    expect(paused.headers['retry-after']).toBe('900');
    expect(subjects()).toEqual([CODE_PAUSE_SUBJECT]);
    expect(sendAccountNotice.mock.calls[0][0].lines[0]).toContain('Too many wrong two-factor codes were typed for your account, after its password, so OSCAR refuses every code for it for 15 minutes, until ');
    expect(events(user.email, 'mfa_locked:900s')).toBe(1);
    expect(codeRow(user)).toMatchObject({ mfa_lock_level: 1, mfa_slow_failures: 22 });
  });

  test('once the owner was told, the series of codes does not end by time: a wrong code 60 days later pauses the codes', async () => {
    const user = addUserWithFactor();
    await wrongCodes(user, 20);
    expect(sendAccountNotice.mock.calls[0][0].lines[2]).toBe('If it was you, check that the clock of your phone is set automatically: a right code typed from the same browser ends the count. Time alone does not end it.');
    sendAccountNotice.mockClear();
    const longAgo = nowSeconds() - 60 * 24 * HOUR;
    run('UPDATE users SET mfa_slow_last = ?, mfa_slow_told_at = ? WHERE id = ?', [longAgo, longAgo, user.id]);
    const [paused] = await wrongCodes(user, 1);
    expect(paused.status).toBe(429);
    expect(subjects()).toEqual([CODE_PAUSE_SUBJECT]);
    expect(codeRow(user)).toMatchObject({ mfa_lock_level: 1, mfa_slow_failures: 21, mfa_slow_told_at: longAgo });
  });

  test('a day without a wrong code does not end a series the owner was not told of: the next one is the 20th', async () => {
    const user = addUserWithFactor();
    await wrongCodes(user, 19);
    run('UPDATE users SET mfa_slow_last = ? WHERE id = ?', [nowSeconds() - 24 * HOUR - 5, user.id]);
    expect(statuses(await wrongCodes(user, 1))).toEqual([403]);
    expect(codeRow(user)).toMatchObject({ mfa_slow_failures: 20 });
    expect(subjects()).toEqual([CODE_SERIES_SUBJECT]);
  });

  test('a right code ends the series', async () => {
    const user = addUserWithFactor();
    await wrongCodes(user, 20);
    const mfaToken = (await signIn(user.email, PASSWORD)).body.mfa_token;
    const right = await request(app).post('/v1/auth/mfa/verify').send({ mfa_token: mfaToken, code: codeAt(user.secret, Date.now()) });
    expect(right.status).toBe(200);
    expect(codeRow(user)).toMatchObject({ mfa_failures: 0, mfa_slow_failures: 0, mfa_slow_last: 0, mfa_slow_told_at: 0 });
  });

  test('a password reset does not end it', async () => {
    const user = addUserWithFactor();
    await wrongCodes(user, 20);
    const token = randomUUID();
    run('INSERT INTO password_reset_tokens (id, user_id, token, expires_at, requested_ip) VALUES (?, ?, ?, ?, NULL)',
      [randomUUID(), user.id, keptToken(token), new Date(Date.now() + 3600_000).toISOString()]);
    expect((await request(app).post('/v1/auth/password-reset/confirm').send({ token, password: 'Another-Pwd-123' })).status).toBe(200);
    expect(codeRow(user).mfa_slow_failures).toBe(20);
    expect(codeRow(user).mfa_slow_told_at).toBeGreaterThan(0);
  });

  test('removing the factor ends it, from the server and from the command', async () => {
    for (const remove of [(user) => Mfa.removeFactor(user.id), (user) => expect(resetCommand([user.email], { log: () => {} })).toBe(0)]) {
      const user = addUserWithFactor();
      await wrongCodes(user, 20);
      expect(codeRow(user).mfa_slow_told_at).toBeGreaterThan(0);
      remove(user);
      expect(codeRow(user)).toMatchObject({ mfa_slow_failures: 0, mfa_slow_last: 0, mfa_slow_told_at: 0 });
    }
  });

  test('a browser that signed in with a code keeps a series of its own, emptied with the factor', async () => {
    const user = addUser();
    const own = browser();
    expect((await own.signIn(user.email)).status).toBe(200);
    const setup = await own.post('/v1/me/mfa/setup', { password: PASSWORD });
    expect((await own.post('/v1/me/mfa/confirm', { code: codeAt(setup.body.secret, Date.now()) })).status).toBe(200);
    const mfaToken = (await own.signIn(user.email)).body.mfa_token;
    const wrong = () => own.post('/v1/auth/mfa/verify', { mfa_token: mfaToken, code: wrongAt(setup.body.secret, Date.now()) });
    for (let i = 0; i < 20; i++) {
      if (i && i % 9 === 0) run('UPDATE known_browser SET code_failures = 0, code_failures_since = 0 WHERE token_hash = ?', [B.keptOf(own.token())]);
      expect((await wrong()).status).toBe(403);
    }
    expect(browserRow(own)).toMatchObject({ code_slow_failures: 20 });
    expect(browserRow(own).code_slow_told_at).toBeGreaterThan(0);
    expect(codeRow(user).mfa_slow_failures).toBe(0);
    expect(subjects()).toEqual([CODE_SERIES_SUBJECT]);
    expect(sendAccountNotice.mock.calls[0][0].lines[0]).toContain('from a browser that had signed in to it before');
    Mfa.removeFactor(user.id);
    expect(browserRow(own)).toMatchObject({ code_slow_failures: 0, code_slow_last: 0, code_slow_told_at: 0, code_proved_at: 0 });
  });
});
