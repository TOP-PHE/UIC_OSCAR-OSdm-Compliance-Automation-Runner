// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * known-browsers.test.js — a browser that has signed in to an account keeps
 * a count of wrong passwords of its own (#1487): the cookie a completed
 * sign-in leaves, the two counts of an address, what a password reset does,
 * and what the table keeps. The rules of a count are unit/login-lock.test.js,
 * the address's count integration/login-lock.test.js, the cookie alone
 * unit/browser-cookie.test.js.
 */

process.env.JWT_SECRET = 'test-jwt-secret-for-known-browsers';
// Many sign-ins from one address: the limit per address is not what this file tests.
process.env.AUTH_RATE_LIMIT_MAX = '1000';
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
const { run, get, all } = require('../../src/db/db');
const { keptToken } = require('../../src/utils/linkTokens');
const { sendAccountNotice } = require('../../src/utils/mailer');
const B = require('../../src/utils/browserCookie');
const T = require('../../src/utils/totp');
const LoginLock = require('../../src/api/helpers/loginLock');
const KnownBrowsers = require('../../src/api/helpers/knownBrowsers');
const { deleteUserAccount } = require('../../src/utils/userDeletion');

const app = express();
app.use(express.json());
app.use('/v1/auth', require('../../src/api/routes/auth'));
app.use('/v1/me/mfa', require('../../src/api/routes/me-mfa'));
app.use((err, req, res, _next) => res.status(500).json({ status: 500, detail: err.message }));

const PASSWORD = 'Known-Browser-Pwd-1';
const NAME = B.PLAIN_NAME;
const COMPANY = randomUUID();
const PLATFORM = randomUUID();

function addUser(role = 'company_user', companyId = role === 'administrator' ? PLATFORM : COMPANY) {
  const id = randomUUID();
  const email = `${role}-${id.slice(0, 8)}@known-browsers.example`;
  run('INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, ?, ?)',
    [id, companyId, email, bcrypt.hashSync(PASSWORD, 4), role]);
  return { id, email };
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
  const post = async (path, body) => {
    const req = request(app).post(path);
    if (jar.size) req.set('Cookie', [...jar].map(([name, value]) => `${name}=${value}`).join('; '));
    return keep(await req.send(body));
  };
  return {
    jar,
    post,
    signIn: (email, password) => post('/v1/auth/login', { email, password }),
    tokens: () => (jar.get(NAME) || '').split('.').filter(Boolean),
  };
}

/** A browser that holds `value` as its cookie, whatever it is. */
function browserHolding(value) {
  const it = browser();
  it.jar.set(NAME, value);
  return it;
}

async function wrongPasswords(from, email, n) {
  const answers = [];
  for (let i = 0; i < n; i++) answers.push(await from.signIn(email, `Wrong-Password-${i}`));
  return answers;
}

const statuses = (answers) => answers.map((r) => r.status);
const rowsOf = (email) => all('SELECT * FROM known_browser WHERE email_hash = ? ORDER BY rowid', [LoginLock.keyOf(email)]);
const addressCount = (email) => get('SELECT * FROM login_lock WHERE email_hash = ?', [LoginLock.keyOf(email)]);
const cookieLine = (res) => (res.headers['set-cookie'] || []).find((line) => line.startsWith(`${NAME}=`));

function resetLinkFor(user) {
  const token = randomUUID();
  run('INSERT INTO password_reset_tokens (id, user_id, token, expires_at, requested_ip) VALUES (?, ?, ?, ?, NULL)',
    [randomUUID(), user.id, keptToken(token), new Date(Date.now() + 3600_000).toISOString()]);
  return token;
}

beforeAll(() => {
  run(`INSERT INTO companies (id, name, slug, auth_mode) VALUES (?, 'Known browsers', ?, 'bearer')`, [COMPANY, `known-browsers-${COMPANY.slice(0, 8)}`]);
  run(`INSERT INTO companies (id, name, slug, auth_mode) VALUES (?, 'Known browsers UIC', ?, 'bearer')`, [PLATFORM, `known-browsers-uic-${PLATFORM.slice(0, 8)}`]);
});
beforeEach(() => sendAccountNotice.mockClear());

describe('a completed sign-in', () => {
  test('leaves the browser a cookie: httpOnly, SameSite=Strict, the whole site, 90 days', async () => {
    const user = addUser();
    const res = await browser().signIn(user.email, PASSWORD);
    expect(res.status).toBe(200);
    const line = cookieLine(res);
    expect(line.split(';')[0]).toMatch(/^oscar_browser=[A-Za-z0-9_-]{43}$/);
    for (const part of ['HttpOnly', 'SameSite=Strict', 'Path=/', 'Max-Age=7776000']) expect(line).toContain(part);
    expect(line).not.toContain('Domain');
  });

  test('is kept as the SHA-256 of the cookie\'s token and of the address: no token, no address', async () => {
    const user = addUser();
    const mine = browser();
    await mine.signIn(user.email, PASSWORD);
    const [token] = mine.tokens();
    const rows = rowsOf(user.email);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ token_hash: B.keptOf(token), email_hash: LoginLock.keyOf(user.email), failures: 0, locked_until: 0 });
    expect(rows[0].expires_at - rows[0].last_used_at).toBe(B.MAX_AGE_SECONDS);
    const all_ = JSON.stringify(all('SELECT * FROM known_browser'));
    expect(all_).not.toContain(token);
    expect(all_).not.toContain('@known-browsers.example');
  });

  test('from the same browser keeps its token: one row, 90 days more', async () => {
    const user = addUser();
    const mine = browser();
    await mine.signIn(user.email, PASSWORD);
    const [token] = mine.tokens();
    run('UPDATE known_browser SET last_used_at = last_used_at - 500, expires_at = expires_at - 500 WHERE token_hash = ?', [B.keptOf(token)]);
    const before = rowsOf(user.email)[0];
    expect((await mine.signIn(user.email, PASSWORD)).status).toBe(200);
    expect(mine.tokens()).toEqual([token]);
    const rows = rowsOf(user.email);
    expect(rows).toHaveLength(1);
    expect(rows[0].expires_at).toBeGreaterThanOrEqual(before.expires_at + 500);
  });

  test('a wrong password leaves no cookie and keeps no browser', async () => {
    const user = addUser();
    const res = await browser().signIn(user.email, 'Wrong-Password');
    expect(res.status).toBe(401);
    expect(cookieLine(res)).toBeUndefined();
    expect(rowsOf(user.email)).toEqual([]);
  });

  test('the password alone is not one when a code is asked: the cookie comes with the session', async () => {
    const admin = addUser('administrator');
    const mine = browser();
    const first = await mine.signIn(admin.email, PASSWORD);
    expect(first.body.mfa).toBe('setup');
    expect(cookieLine(first)).toBeUndefined();
    expect(rowsOf(admin.email)).toEqual([]);
    const setup = await mine.post('/v1/auth/mfa/setup', { mfa_token: first.body.mfa_token });
    const code = T.hotp(T.base32Decode(setup.body.secret), T.stepAt(Date.now()));
    const done = await mine.post('/v1/auth/mfa/setup/confirm', { mfa_token: first.body.mfa_token, code });
    expect(done.status).toBe(200);
    expect(cookieLine(done)).toBeDefined();
    expect(rowsOf(admin.email)).toHaveLength(1);

    // The next sign-in: known from the password on, and the code is still asked.
    const again = await mine.signIn(admin.email, PASSWORD);
    expect(again.body).toEqual({ mfa: 'verify', mfa_token: expect.any(String) });
    expect(again.body.token).toBeUndefined();
  });
});

describe('the two counts of an address', () => {
  test('a known browser signs in while the address is paused for the others', async () => {
    const user = addUser();
    const mine = browser();
    await mine.signIn(user.email, PASSWORD);

    const answers = await wrongPasswords(browser(), user.email, 10);
    expect(statuses(answers)).toEqual([...new Array(9).fill(401), 429]);
    // A browser that is not known is refused, the right password too…
    expect((await browser().signIn(user.email, PASSWORD)).status).toBe(429);
    // …and the owner's own browser is not.
    const ok = await mine.signIn(user.email, PASSWORD);
    expect(ok.status).toBe(200);
    expect(ok.body.token).toEqual(expect.any(String));
    // The pause of the others stands.
    expect(addressCount(user.email).locked_until).toBeGreaterThan(Math.floor(Date.now() / 1000));
    expect((await browser().signIn(user.email, PASSWORD)).status).toBe(429);
  });

  test('the owner is told that a known browser still signs in', async () => {
    const user = addUser();
    await wrongPasswords(browser(), user.email, 10);
    expect(sendAccountNotice).toHaveBeenCalledTimes(1);
    const [line] = sendAccountNotice.mock.calls[0][0].lines;
    expect(line).toContain('refuses every password for it for 15 minutes, until ');
    expect(line).toContain('A browser that signed in to your account in the last 90 days is not paused');
  });

  test('a known browser has a count of its own: ten wrong passwords pause that browser only', async () => {
    const user = addUser();
    const mine = browser();
    const other = browser();
    await mine.signIn(user.email, PASSWORD);
    await other.signIn(user.email, PASSWORD);

    const answers = await wrongPasswords(mine, user.email, 10);
    expect(statuses(answers)).toEqual([...new Array(9).fill(401), 429]);
    expect(answers[9].headers['retry-after']).toBe('900');
    expect(answers[9].body.detail).toBe('Too many wrong passwords for this address. Sign-in is paused for 15 minutes; a password reset lifts the pause.');

    const compare = jest.spyOn(bcrypt, 'compare');
    try {
      expect((await mine.signIn(user.email, PASSWORD)).status).toBe(429);
      expect(compare).not.toHaveBeenCalled();
    } finally {
      compare.mockRestore();
    }
    // The other known browser and a browser that is not known sign in.
    expect((await other.signIn(user.email, PASSWORD)).status).toBe(200);
    expect((await browser().signIn(user.email, PASSWORD)).status).toBe(200);
    expect(addressCount(user.email)).toMatchObject({ failures: 0, locked_until: 0 });

    const row = rowsOf(user.email).find((r) => r.token_hash === B.keptOf(mine.tokens()[0]));
    expect(row).toMatchObject({ failures: 0, lock_level: 1 });
    expect(row.locked_until).toBeGreaterThan(Math.floor(Date.now() / 1000));

    expect(sendAccountNotice).toHaveBeenCalledTimes(1);
    const [line] = sendAccountNotice.mock.calls[0][0].lines;
    expect(line).toContain('from a browser that had signed in to it before');
    expect(line).toContain('refuses every password from that browser for 15 minutes, until ');
  });

  test('the counts do not add up: nine wrong from each pause nothing', async () => {
    const user = addUser();
    const mine = browser();
    await mine.signIn(user.email, PASSWORD);
    expect(statuses(await wrongPasswords(mine, user.email, 9))).toEqual(new Array(9).fill(401));
    expect(statuses(await wrongPasswords(browser(), user.email, 9))).toEqual(new Array(9).fill(401));
    expect(rowsOf(user.email)[0].failures).toBe(9);
    expect(addressCount(user.email).failures).toBe(9);
    expect((await mine.signIn(user.email, PASSWORD)).status).toBe(200);
    expect(rowsOf(user.email)[0].failures).toBe(0);
    expect(addressCount(user.email).failures).toBe(9);
  });

  test('a second pause of a known browser within the day lasts twice as long', async () => {
    const user = addUser();
    const mine = browser();
    await mine.signIn(user.email, PASSWORD);
    await wrongPasswords(mine, user.email, 10);
    const now = Math.floor(Date.now() / 1000);
    run('UPDATE known_browser SET locked_until = ? WHERE email_hash = ?', [now - 60, LoginLock.keyOf(user.email)]);
    const answers = await wrongPasswords(mine, user.email, 10);
    expect(answers[9].status).toBe(429);
    expect(answers[9].headers['retry-after']).toBe('1800');
    expect(rowsOf(user.email)[0].lock_level).toBe(2);
  });

  test('the settings that ask for the password use the count of the browser they come from', async () => {
    const user = addUser();
    const mine = browser();
    await mine.signIn(user.email, PASSWORD);
    await wrongPasswords(browser(), user.email, 10);   // the address is paused for the others

    // The same session from a browser that is not known for the account: paused.
    const sessionOnly = browser();
    sessionOnly.jar.set('oscar_session', mine.jar.get('oscar_session'));
    expect((await sessionOnly.post('/v1/me/mfa/setup', { password: PASSWORD })).status).toBe(429);

    // From the known browser: its own count, wrong and right.
    expect((await mine.post('/v1/me/mfa/setup', { password: 'Wrong-Password' })).status).toBe(403);
    expect(rowsOf(user.email)[0].failures).toBe(1);
    expect((await mine.post('/v1/me/mfa/setup', { password: PASSWORD })).status).toBe(200);
    expect(rowsOf(user.email)[0].failures).toBe(0);
  });
});

describe('a cookie that is not this account\'s', () => {
  test('of another account: the browser is not known, and goes on the address\'s count', async () => {
    const [ada, bob] = [addUser(), addUser()];
    const adas = browser();
    await adas.signIn(ada.email, PASSWORD);

    const answers = await wrongPasswords(adas, bob.email, 10);
    expect(statuses(answers)).toEqual([...new Array(9).fill(401), 429]);
    expect(addressCount(bob.email).locked_until).toBeGreaterThan(0);
    expect((await adas.signIn(bob.email, PASSWORD)).status).toBe(429);
    // Ada's own count from that browser did not move.
    expect(rowsOf(ada.email)[0]).toMatchObject({ failures: 0, locked_until: 0 });
  });

  test('a value this server did not write is read as no cookie, and nothing fails', async () => {
    const user = addUser();
    const madeUp = [
      'x', 'A'.repeat(5000), `${B.newToken()}.${B.newToken()}`, `${'!'.repeat(43)}`,
      Array.from({ length: 6 }, () => B.newToken()).join('.'), '%E0%A4%A', `${B.newToken()}.`, '..',
    ];
    for (const value of madeUp) {
      expect((await browserHolding(value).signIn(user.email, 'Wrong-Password')).status).toBe(401);
    }
    expect(addressCount(user.email).failures).toBe(madeUp.length);
    // Tokens nobody was given keep no browser.
    expect(rowsOf(user.email)).toEqual([]);
    await wrongPasswords(browserHolding(B.newToken()), user.email, 10 - madeUp.length);
    expect((await browserHolding(B.newToken()).signIn(user.email, PASSWORD)).status).toBe(429);
  });

  test('an address without an account answers as an account does, with a cookie too', async () => {
    const user = addUser();
    const nobody = `nobody-${randomUUID().slice(0, 8)}@known-browsers.example`;
    const strip = (r) => ({ status: r.status, waits: 'retry-after' in r.headers, body: r.body, cookie: cookieLine(r) });
    const forUser = await wrongPasswords(browserHolding(B.newToken()), user.email, 11);
    const forNobody = await wrongPasswords(browserHolding(B.newToken()), nobody, 11);
    expect(forNobody.map(strip)).toEqual(forUser.map(strip));
    expect(forNobody[10].status).toBe(429);
    expect(rowsOf(nobody)).toEqual([]);
  });
});

describe('one browser, several accounts', () => {
  test('the cookie holds a token for each, the latest first, and each account knows the browser', async () => {
    const [ada, bob] = [addUser(), addUser()];
    const shared = browser();
    await shared.signIn(ada.email, PASSWORD);
    const [adasToken] = shared.tokens();
    await shared.signIn(bob.email, PASSWORD);
    expect(shared.tokens()).toHaveLength(2);
    expect(shared.tokens()[1]).toBe(adasToken);
    expect(rowsOf(bob.email)[0].token_hash).toBe(B.keptOf(shared.tokens()[0]));

    await wrongPasswords(browser(), ada.email, 10);
    await wrongPasswords(browser(), bob.email, 10);
    expect((await shared.signIn(ada.email, PASSWORD)).status).toBe(200);
    expect((await shared.signIn(bob.email, PASSWORD)).status).toBe(200);
    // Signing in again moved Ada's token first, and made no new one.
    expect(shared.tokens()).toHaveLength(2);
    expect(rowsOf(ada.email)).toHaveLength(1);
  });

  test('five at most: the sixth account takes the place of the one used longest ago', async () => {
    const users = Array.from({ length: 6 }, () => addUser());
    const shared = browser();
    for (const user of users) expect((await shared.signIn(user.email, PASSWORD)).status).toBe(200);
    expect(shared.tokens()).toHaveLength(5);
    const held = shared.tokens().map(B.keptOf);
    expect(held).toContain(rowsOf(users[5].email)[0].token_hash);
    expect(held).not.toContain(rowsOf(users[0].email)[0].token_hash);
    // The first account's browser is not known any more: its next sign-in makes it known again.
    expect((await shared.signIn(users[0].email, PASSWORD)).status).toBe(200);
    expect(rowsOf(users[0].email)).toHaveLength(2);
  });
});

describe('a password reset carried through', () => {
  test('forgets the account\'s browsers and knows the one that carried it through', async () => {
    const user = addUser();
    const old = browser();
    await old.signIn(user.email, PASSWORD);
    const [oldToken] = old.tokens();

    const fresh = browser();
    const reset = await fresh.post('/v1/auth/password-reset/confirm', { token: resetLinkFor(user), password: 'Another-Pwd-123' });
    expect(reset.status).toBe(200);
    expect(cookieLine(reset)).toBeDefined();
    const rows = rowsOf(user.email);
    expect(rows).toHaveLength(1);
    expect(rows[0].token_hash).toBe(B.keptOf(fresh.tokens()[0]));
    expect(rows[0].token_hash).not.toBe(B.keptOf(oldToken));

    // The address is paused again at once, for the browsers that are not known…
    await wrongPasswords(browser(), user.email, 10);
    expect((await old.signIn(user.email, 'Another-Pwd-123')).status).toBe(429);
    // …and the browser of the reset signs in.
    expect((await fresh.signIn(user.email, 'Another-Pwd-123')).status).toBe(200);
  });

  test('lifts a known browser\'s own pause: that browser stays known, its count empty', async () => {
    const user = addUser();
    const mine = browser();
    await mine.signIn(user.email, PASSWORD);
    const [before] = mine.tokens();
    await wrongPasswords(mine, user.email, 10);
    expect((await mine.signIn(user.email, PASSWORD)).status).toBe(429);

    const reset = await mine.post('/v1/auth/password-reset/confirm', { token: resetLinkFor(user), password: 'Another-Pwd-123' });
    expect(reset.status).toBe(200);
    // #1493: the browser that carries the reset keeps its row and its token.
    expect(mine.tokens()).toEqual([before]);
    expect(rowsOf(user.email)).toHaveLength(1);
    expect(rowsOf(user.email)[0]).toMatchObject({ failures: 0, locked_until: 0, lock_level: 0 });
    expect((await mine.signIn(user.email, 'Another-Pwd-123')).status).toBe(200);
  });

  test('a link that is refused changes nothing', async () => {
    const user = addUser();
    const mine = browser();
    await mine.signIn(user.email, PASSWORD);
    const refused = await browser().post('/v1/auth/password-reset/confirm', { token: randomUUID(), password: 'Another-Pwd-123' });
    expect(refused.status).toBe(404);
    expect(cookieLine(refused)).toBeUndefined();
    expect(rowsOf(user.email)).toHaveLength(1);
  });
});

describe('what the table keeps', () => {
  const reqHolding = (value) => ({ headers: value ? { cookie: `${NAME}=${value}` } : {} });
  const resOf = () => {
    const set = [];
    return { set, cookie: (name, value, options) => set.push({ name, value, options }) };
  };
  const rememberAt = (email, now, value) => {
    const res = resOf();
    KnownBrowsers.remember(reqHolding(value), res, email, now);
    return res.set[0].value.split('.')[0];
  };
  const address = (word) => `${word}-${randomUUID().slice(0, 8)}@known-browsers.example`;

  test('a browser is known for 90 days after its last sign-in', () => {
    const email = address('ninety');
    const now = Math.floor(Date.now() / 1000);
    const token = rememberAt(email, now);
    expect(KnownBrowsers.of(reqHolding(token), email, now + B.MAX_AGE_SECONDS)).toEqual({ id: B.keptOf(token), codeProved: false });
    expect(KnownBrowsers.of(reqHolding(token), email, now + B.MAX_AGE_SECONDS + 1)).toBeNull();
    // A sign-in on day 60 gives 90 days more.
    const later = now + 60 * 86_400;
    expect(rememberAt(email, later, token)).toBe(token);
    expect(KnownBrowsers.of(reqHolding(token), email, later + B.MAX_AGE_SECONDS)).toEqual({ id: B.keptOf(token), codeProved: false });
  });

  test('a row whose 90 days have passed goes', async () => {
    const email = address('old');
    const token = rememberAt(email, Math.floor(Date.now() / 1000));
    run('UPDATE known_browser SET expires_at = 1 WHERE token_hash = ?', [B.keptOf(token)]);
    LoginLock._resetPrune();
    await browser().signIn(address('trigger'), 'Wrong-Password');
    expect(rowsOf(email)).toEqual([]);
  });

  test('an account keeps twenty browsers: those that never came back go first', () => {
    const email = address('twenty');
    const now = Math.floor(Date.now() / 1000);
    const usual = rememberAt(email, now);
    expect(rememberAt(email, now + 10, usual)).toBe(usual);          // it came back with its cookie
    const scripts = [];
    for (let i = 0; i < 30; i++) scripts.push(rememberAt(email, now + 20 + i));   // thirty sign-ins that keep no cookie
    const kept = rowsOf(email).map((row) => row.token_hash);
    expect(kept).toHaveLength(B.MAX_PER_ACCOUNT);
    expect(kept).toContain(B.keptOf(usual));
    expect(kept).toContain(B.keptOf(scripts[29]));
    expect(kept).not.toContain(B.keptOf(scripts[0]));
  });

  test('when all twenty came back, a new browser takes the place of the one used longest ago', () => {
    const email = address('all-back');
    const now = Math.floor(Date.now() / 1000);
    const tokens = [];
    for (let i = 0; i < 20; i++) tokens.push(rememberAt(email, now + i));
    for (let i = 0; i < 20; i++) rememberAt(email, now + 100 + i, tokens[i]);
    const added = rememberAt(email, now + 200);
    const kept = rowsOf(email).map((row) => row.token_hash);
    expect(kept).toHaveLength(B.MAX_PER_ACCOUNT);
    expect(kept).toContain(B.keptOf(added));
    expect(kept).not.toContain(B.keptOf(tokens[0]));
    expect(kept).toContain(B.keptOf(tokens[1]));
  });

  test('keeping a browser never fails the sign-in it follows', () => {
    const email = address('never-throws');
    const failing = { cookie: () => { throw new Error('no cookie can be set'); } };
    expect(() => KnownBrowsers.remember(reqHolding(), failing, email)).not.toThrow();
    expect(() => KnownBrowsers.remember(undefined, resOf(), email)).not.toThrow();
    expect(KnownBrowsers.of(undefined, email)).toBeNull();
  });

  // A company is deleted only once it has no account left (admin.js), so its
  // accounts' browsers have gone this way before.
  test('deleting an account removes its browsers, and no other account\'s', async () => {
    const [user, kept] = [addUser(), addUser()];
    await browser().signIn(user.email, PASSWORD);
    await browser().signIn(kept.email, PASSWORD);
    expect(rowsOf(user.email)).toHaveLength(1);
    deleteUserAccount(user.id);
    expect(rowsOf(user.email)).toEqual([]);
    expect(rowsOf(kept.email)).toHaveLength(1);
  });
});
