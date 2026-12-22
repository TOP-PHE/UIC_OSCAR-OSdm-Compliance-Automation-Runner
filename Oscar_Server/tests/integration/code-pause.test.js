// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * code-pause.test.js — #1493: the pause after wrong two-factor codes follows
 * the rules of the sign-in's pause (#1421): ten wrong codes in 15 minutes,
 * a pause that doubles up to a day, an e-mail to the owner, and a count of
 * its own for a browser that has signed in to the account with a code
 * (#1487). The second factor itself is two-factor.test.js; the rules of a
 * count are unit/login-lock.test.js.
 */

process.env.JWT_SECRET = 'test-jwt-secret-for-code-pause';
process.env.AUTH_RATE_LIMIT_MAX = '2000';
jest.setTimeout(120_000);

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
const KnownBrowsers = require('../../src/api/helpers/knownBrowsers');
const { main: resetCommand } = require('../../src/cli/reset-mfa');

const app = express();
app.use(express.json());
app.use('/v1/auth', require('../../src/api/routes/auth'));
app.use('/v1/me/mfa', require('../../src/api/routes/me-mfa'));
app.use((err, req, res, _next) => res.status(500).json({ status: 500, detail: err.message }));

const PASSWORD = 'Code-Pause-Pwd-1';
const NAME = B.PLAIN_NAME;
const COMPANY = randomUUID();

function addUser() {
  const id = randomUUID();
  const email = `tester-${id.slice(0, 8)}@code-pause.example`;
  run('INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, ?, ?)',
    [id, COMPANY, email, bcrypt.hashSync(PASSWORD, 4), 'company_user']);
  return { id, email };
}

/** An account whose factor is on, with the secret its app holds. */
function addUserWithFactor() {
  const user = addUser();
  const secret = T.base32Encode(T.newSecret());
  run("UPDATE users SET mfa_secret_enc = ?, mfa_enabled_at = datetime('now') WHERE id = ?", [encrypt(secret), user.id]);
  return { ...user, secret };
}

const codeAt = (secret, nowMs) => T.hotp(T.base32Decode(secret), T.stepAt(nowMs));
// Six digits that are no code of the secret around `nowMs`.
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
    del: (path, body) => send('delete', path, body),
    signIn: (email, password = PASSWORD) => send('post', '/v1/auth/login', { email, password }),
    token: () => (jar.get(NAME) || '').split('.')[0] || null,
  };
}

/** The request of a browser, as the helpers read it. */
const reqOf = (b) => ({ headers: b.jar.get(NAME) ? { cookie: `${NAME}=${b.jar.get(NAME)}` } : {} });
const knownAs = (b, user) => KnownBrowsers.of(reqOf(b), user.email);

/**
 * The owner's own browser: it signs in, turns the factor on with a first
 * code (so it has signed in with a code), and is given back with the secret.
 */
async function ownerWithFactor() {
  const user = addUser();
  const own = browser();
  expect((await own.signIn(user.email)).status).toBe(200);
  const setup = await own.post('/v1/me/mfa/setup', { password: PASSWORD });
  expect(setup.status).toBe(200);
  const on = await own.post('/v1/me/mfa/confirm', { code: codeAt(setup.body.secret, Date.now()) });
  expect(on.status).toBe(200);
  return { user: { ...user, secret: setup.body.secret }, own };
}

/** The code step of a sign-in from `b`: the challenge, after the password. */
async function challengeOf(b, user, password = PASSWORD) {
  const res = await b.signIn(user.email, password);
  expect(res.body.mfa).toBe('verify');
  return res.body.mfa_token;
}
const verify = (b, mfaToken, code) => b.post('/v1/auth/mfa/verify', { mfa_token: mfaToken, code });

async function wrongCodes(b, user, n) {
  const mfaToken = await challengeOf(b, user);
  const answers = [];
  for (let i = 0; i < n; i++) answers.push(await verify(b, mfaToken, wrongAt(user.secret, Date.now())));
  return answers;
}

const statuses = (answers) => answers.map((r) => r.status);
const userRow = (user) => get('SELECT mfa_failures, mfa_failures_since, mfa_locked_until, mfa_lock_level, mfa_last_step FROM users WHERE id = ?', [user.id]);
const browserRow = (b) => get('SELECT * FROM known_browser WHERE token_hash = ?', [B.keptOf(b.token())]);
const events = (user, type) => all('SELECT event_type FROM auth_events WHERE user_id = ? AND event_type = ?', [user.id, type]).length;

beforeAll(() => {
  run(`INSERT INTO companies (id, name, slug, auth_mode) VALUES (?, 'Code pause', ?, 'bearer')`, [COMPANY, `code-pause-${COMPANY.slice(0, 8)}`]);
});
beforeEach(() => sendAccountNotice.mockClear());

describe('the rules, on the account\'s count', () => {
  const t0 = 1_900_000_000_000;   // a time of the tests' own: every check names its moment
  const at = (seconds) => t0 + seconds * 1000;
  const check = (user, code, seconds) => Mfa.checkCode(user.id, code, { nowMs: at(seconds) });

  test('nine wrong codes are wrong; the tenth starts a pause of 15 minutes', () => {
    const user = addUserWithFactor();
    for (let i = 0; i < 9; i++) expect(check(user, wrongAt(user.secret, at(i)), i)).toMatchObject({ ok: false, reason: 'wrong' });
    const tenth = check(user, wrongAt(user.secret, at(9)), 9);
    expect(tenth).toEqual({ ok: false, reason: 'locked', retryAfter: 900, lockedNow: 900 });
    expect(userRow(user)).toMatchObject({ mfa_failures: 0, mfa_locked_until: Math.floor(at(9) / 1000) + 900, mfa_lock_level: 1 });
    // While it lasts the right code is refused, and is not used up.
    const during = check(user, codeAt(user.secret, at(60)), 60);
    expect(during).toEqual({ ok: false, reason: 'locked', retryAfter: 900 - 51 });
    expect(userRow(user).mfa_last_step).toBeNull();
    // Once it has ended the right code is taken.
    expect(check(user, codeAt(user.secret, at(9 + 900)), 9 + 900).ok).toBe(true);
  });

  test('a pause within a day of the last one\'s end lasts twice as long, up to a day', () => {
    const user = addUserWithFactor();
    let now = 0;
    const lengths = [];
    for (let pause = 0; pause < 9; pause++) {
      // Ten wrong codes pause; once the series has gone on 3 hours after its
      // owner was told, one does (utils/loginLock.js).
      let last = {};
      let typed = 0;
      for (; !last.lockedNow; typed++) last = check(user, wrongAt(user.secret, at(now + typed)), now + typed);
      lengths.push(last.lockedNow);
      now += typed + last.lockedNow + 1;   // the next wrong codes start a second after the pause's end
    }
    expect(lengths).toEqual([900, 1800, 3600, 7200, 14400, 28800, 57600, 86400, 86400]);
    expect(lengths.at(-1)).toBe(L.MAX_LOCK_SECONDS);
  });

  test('a day after a pause ended, the next one is 15 minutes again', () => {
    const user = addUserWithFactor();
    for (let i = 0; i < 10; i++) check(user, wrongAt(user.secret, at(i)), i);
    const later = 9 + 900 + L.SERIES_SECONDS + 5;
    let last;
    for (let i = 0; i < 10; i++) last = check(user, wrongAt(user.secret, at(later + i)), later + i);
    expect(last.lockedNow).toBe(900);
    expect(userRow(user).mfa_lock_level).toBe(1);
  });

  test('wrong codes more than 15 minutes apart do not add up', () => {
    const user = addUserWithFactor();
    for (let i = 0; i < 9; i++) check(user, wrongAt(user.secret, at(i)), i);
    const later = L.WINDOW_SECONDS + 30;
    for (let i = 0; i < 9; i++) expect(check(user, wrongAt(user.secret, at(later + i)), later + i).reason).toBe('wrong');
    expect(userRow(user)).toMatchObject({ mfa_failures: 9, mfa_locked_until: 0 });
  });

  test('a right code clears the count; a code used twice counts as a wrong one', () => {
    const user = addUserWithFactor();
    for (let i = 0; i < 9; i++) check(user, wrongAt(user.secret, at(i)), i);
    const right = codeAt(user.secret, at(20));
    expect(check(user, right, 20).ok).toBe(true);
    expect(userRow(user)).toMatchObject({ mfa_failures: 0, mfa_failures_since: null, mfa_locked_until: 0 });
    expect(check(user, right, 21)).toMatchObject({ ok: false, reason: 'replay' });
    expect(userRow(user).mfa_failures).toBe(1);
  });

  test('a text that is not six digits is not counted, however often', () => {
    const user = addUserWithFactor();
    for (let i = 0; i < 30; i++) expect(check(user, '12ab', i).reason).toBe('format');
    expect(userRow(user)).toMatchObject({ mfa_failures: 0, mfa_locked_until: 0 });
    // And it does not clear a count either.
    for (let i = 0; i < 9; i++) check(user, wrongAt(user.secret, at(40 + i)), 40 + i);
    check(user, 'x', 50);
    expect(check(user, wrongAt(user.secret, at(51)), 51).lockedNow).toBe(900);
  });

  test('the first code of a set-up is counted the same way', () => {
    const user = addUser();
    const { secret } = Mfa.startSetup(get('SELECT * FROM users WHERE id = ?', [user.id]));
    const confirm = (code, seconds) => Mfa.confirmSetup(user.id, code, { nowMs: at(seconds) });
    for (let i = 0; i < 9; i++) expect(confirm(wrongAt(secret, at(i)), i).reason).toBe('wrong');
    expect(confirm(wrongAt(secret, at(9)), 9)).toMatchObject({ reason: 'locked', lockedNow: 900 });
    expect(confirm(codeAt(secret, at(30)), 30)).toMatchObject({ ok: false, reason: 'locked' });
    expect(get('SELECT mfa_enabled_at FROM users WHERE id = ?', [user.id]).mfa_enabled_at).toBeNull();
  });

  test('the words of a refusal name the wait', () => {
    expect(Mfa.refusalOf({ reason: 'locked', retryAfter: 900 })).toEqual([429, 'Too many wrong codes. Codes are paused for 15 minutes.', { 'Retry-After': '900' }]);
    expect(Mfa.refusalOf({ reason: 'locked', retryAfter: 86400 })[1]).toBe('Too many wrong codes. Codes are paused for 24 hours.');
    expect(Mfa.refusalOf({ reason: 'locked', retryAfter: 0.2 })[2]).toEqual({ 'Retry-After': '1' });
    expect(Mfa.MAX_FAILURES).toBe(L.MAX_FAILURES);
    expect(Mfa.FAILURE_WINDOW_SECONDS).toBe(L.WINDOW_SECONDS);
  });
});

describe('at the sign-in', () => {
  test('the tenth wrong code answers 429 with the wait, is logged, and the owner is told once', async () => {
    const user = addUserWithFactor();
    const answers = await wrongCodes(browser(), user, 12);
    expect(statuses(answers)).toEqual([...new Array(9).fill(403), 429, 429, 429]);
    expect(answers[9].headers['retry-after']).toBe('900');
    expect(answers[9].body.detail).toBe('Too many wrong codes. Codes are paused for 15 minutes.');
    expect(events(user, 'mfa_locked:900s')).toBe(1);

    expect(sendAccountNotice).toHaveBeenCalledTimes(1);
    const notice = sendAccountNotice.mock.calls[0][0];
    expect(notice.to).toBe(user.email);
    expect(notice.subject).toBe('OSCAR — the two-factor codes of your account are paused');
    expect(notice.lines[0]).toContain('refuses every code for it for 15 minutes, until ');
    expect(notice.lines[0]).toContain('A browser that signed in to your account with a code in the last 90 days is not paused');
    expect(notice.lines[2]).toContain('someone knows your password');
    expect(notice.lines[2]).toContain('a new password does not lift it');
    expect(notice.url).toMatch(/\/forgot-password\.html$/);
  });

  test('while the codes are paused the right code gives no session, from any browser that is not the owner\'s', async () => {
    const user = addUserWithFactor();
    await wrongCodes(browser(), user, 10);
    const other = browser();
    const res = await verify(other, await challengeOf(other, user), codeAt(user.secret, Date.now()));
    expect(res.status).toBe(429);
    expect(res.body.token).toBeUndefined();
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(890);
    expect(userRow(user).mfa_last_step).toBeNull();
  });
});

describe('a browser that has signed in to the account with a code', () => {
  test('is known as such, and a browser known by the password alone is not', async () => {
    const { user, own } = await ownerWithFactor();
    expect(knownAs(own, user)).toEqual({ id: B.keptOf(own.token()), codeProved: true });
    expect(browserRow(own).code_proved_at).toBeGreaterThan(0);

    const tester = addUser();
    const plain = browser();
    await plain.signIn(tester.email);
    expect(knownAs(plain, tester)).toEqual({ id: B.keptOf(plain.token()), codeProved: false });
  });

  test('signs in while the account\'s codes are paused for every other browser', async () => {
    const { user, own } = await ownerWithFactor();
    const answers = await wrongCodes(browser(), user, 10);
    expect(answers[9].status).toBe(429);
    const other = browser();
    expect((await verify(other, await challengeOf(other, user), codeAt(user.secret, Date.now() + 30_000))).status).toBe(429);

    const ok = await verify(own, await challengeOf(own, user), codeAt(user.secret, Date.now() + 30_000));
    expect(ok.status).toBe(200);
    expect(ok.body.token).toEqual(expect.any(String));
    // The pause of the others stands.
    expect(userRow(user).mfa_locked_until).toBeGreaterThan(Math.floor(Date.now() / 1000));
  });

  test('has a count of its own: ten wrong codes pause that browser only, and the owner is told which', async () => {
    const { user, own } = await ownerWithFactor();
    const answers = await wrongCodes(own, user, 10);
    expect(statuses(answers)).toEqual([...new Array(9).fill(403), 429]);
    expect(browserRow(own)).toMatchObject({ code_failures: 0, code_lock_level: 1 });
    expect(browserRow(own).code_locked_until).toBeGreaterThan(Math.floor(Date.now() / 1000));
    expect(userRow(user)).toMatchObject({ mfa_failures: 0, mfa_locked_until: 0 });

    // The right code is refused from it, and taken from another browser.
    expect((await verify(own, await challengeOf(own, user), codeAt(user.secret, Date.now() + 30_000))).status).toBe(429);
    const other = browser();
    expect((await verify(other, await challengeOf(other, user), codeAt(user.secret, Date.now() + 30_000))).status).toBe(200);

    expect(sendAccountNotice).toHaveBeenCalledTimes(1);
    const [line] = sendAccountNotice.mock.calls[0][0].lines;
    expect(line).toContain('from a browser that had signed in to it before');
    expect(line).toContain('refuses every code from that browser for 15 minutes, until ');
  });

  test('its count of codes and its count of passwords are two counts', async () => {
    const { user, own } = await ownerWithFactor();
    await wrongCodes(own, user, 9);
    for (let i = 0; i < 9; i++) expect((await own.signIn(user.email, `Wrong-Password-${i}`)).status).toBe(401);
    expect(browserRow(own)).toMatchObject({ code_failures: 9, failures: 9, locked_until: 0, code_locked_until: 0 });
    expect((await verify(own, await challengeOf(own, user), codeAt(user.secret, Date.now() + 30_000))).status).toBe(200);
    expect(browserRow(own)).toMatchObject({ code_failures: 0, failures: 0 });
  });

  test('the settings that ask for a code use that count too', async () => {
    const { user, own } = await ownerWithFactor();
    await wrongCodes(browser(), user, 10);   // the account's codes are paused for the others
    const off = (code) => own.del('/v1/me/mfa', { password: PASSWORD, code });
    expect((await off(wrongAt(user.secret, Date.now()))).status).toBe(403);
    expect(browserRow(own).code_failures).toBe(1);
    expect((await off(codeAt(user.secret, Date.now() + 30_000))).status).toBe(200);
    expect(get('SELECT mfa_enabled_at FROM users WHERE id = ?', [user.id]).mfa_enabled_at).toBeNull();
  });
});

describe('a browser known without a code', () => {
  test('known from before the factor was on: its wrong codes go on the account\'s count', async () => {
    const user = addUser();
    const early = browser();
    expect((await early.signIn(user.email)).status).toBe(200);
    // The factor is turned on elsewhere.
    const secret = T.base32Encode(T.newSecret());
    run("UPDATE users SET mfa_secret_enc = ?, mfa_enabled_at = datetime('now') WHERE id = ?", [encrypt(secret), user.id]);
    const withSecret = { ...user, secret };
    expect(knownAs(early, user).codeProved).toBe(false);

    const answers = await wrongCodes(early, withSecret, 10);
    expect(answers[9].status).toBe(429);
    expect(userRow(user).mfa_locked_until).toBeGreaterThan(0);
    expect(browserRow(early)).toMatchObject({ code_failures: 0, code_locked_until: 0 });
  });
});

describe('a password reset', () => {
  function resetLinkFor(user) {
    const token = randomUUID();
    run('INSERT INTO password_reset_tokens (id, user_id, token, expires_at, requested_ip) VALUES (?, ?, ?, ?, NULL)',
      [randomUUID(), user.id, keptToken(token), new Date(Date.now() + 3600_000).toISOString()]);
    return token;
  }
  const NEW_PASSWORD = 'Another-Pwd-123';

  test('lifts no pause of the codes, and gives the browser that carried it through no count of its own', async () => {
    const user = addUserWithFactor();
    await wrongCodes(browser(), user, 10);
    const until = userRow(user).mfa_locked_until;

    const fresh = browser();
    expect((await fresh.post('/v1/auth/password-reset/confirm', { token: resetLinkFor(user), password: NEW_PASSWORD })).status).toBe(200);
    expect(userRow(user).mfa_locked_until).toBe(until);
    expect(knownAs(fresh, user)).toEqual({ id: B.keptOf(fresh.token()), codeProved: false });

    const mfaToken = await challengeOf(fresh, user, NEW_PASSWORD);
    expect((await verify(fresh, mfaToken, codeAt(user.secret, Date.now()))).status).toBe(429);
  });

  test('carried through from the owner\'s browser: it keeps its token and its own count of codes', async () => {
    const { user, own } = await ownerWithFactor();
    const before = own.token();
    await wrongCodes(browser(), user, 10);                 // the account's codes are paused for the others
    for (let i = 0; i < 10; i++) await own.signIn(user.email, `Wrong-Password-${i}`);   // and its own passwords too
    expect(browserRow(own).locked_until).toBeGreaterThan(0);

    expect((await own.post('/v1/auth/password-reset/confirm', { token: resetLinkFor(user), password: NEW_PASSWORD })).status).toBe(200);
    expect(own.token()).toBe(before);
    expect(browserRow(own)).toMatchObject({ failures: 0, locked_until: 0, lock_level: 0 });
    expect(knownAs(own, user).codeProved).toBe(true);
    // Its owner signs in from it, with the new password and a code.
    const ok = await verify(own, await challengeOf(own, user, NEW_PASSWORD), codeAt(user.secret, Date.now() + 30_000));
    expect(ok.status).toBe(200);
    // Another browser known for the account before the reset is forgotten.
    expect(all('SELECT token_hash FROM known_browser WHERE email_hash = ?', [LoginLock.keyOf(user.email)])).toHaveLength(1);
  });
});

describe('a reset of the factor', () => {
  test('lifts every pause of the account\'s codes, and its browsers start again', async () => {
    const { user, own } = await ownerWithFactor();
    await wrongCodes(browser(), user, 10);
    await wrongCodes(own, user, 10);
    expect(userRow(user).mfa_locked_until).toBeGreaterThan(0);
    expect(browserRow(own).code_locked_until).toBeGreaterThan(0);

    Mfa.removeFactor(user.id);
    expect(userRow(user)).toMatchObject({ mfa_failures: 0, mfa_failures_since: null, mfa_locked_until: 0, mfa_lock_level: 0 });
    expect(browserRow(own)).toMatchObject({ code_failures: 0, code_failures_since: 0, code_locked_until: 0, code_lock_level: 0, code_proved_at: 0 });
    // The browser is still known for the passwords.
    expect(knownAs(own, user)).toEqual({ id: B.keptOf(own.token()), codeProved: false });
  });

  test('the command for the last administrator does the same', async () => {
    const { user, own } = await ownerWithFactor();
    await wrongCodes(browser(), user, 10);
    await wrongCodes(own, user, 10);
    const lines = [];
    expect(resetCommand([user.email], { log: (line) => lines.push(line), file: process.env.OSCAR_DB_PATH })).toBe(0);
    expect(userRow(user)).toMatchObject({ mfa_locked_until: 0, mfa_lock_level: 0 });
    expect(browserRow(own)).toMatchObject({ code_locked_until: 0, code_lock_level: 0, code_proved_at: 0 });
  });
});
