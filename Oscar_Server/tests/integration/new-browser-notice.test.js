// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * new-browser-notice.test.js — a sign-in to an account from a browser OSCAR
 * had not seen for it (#1668): the e-mail to the account's owner, the line of
 * the authentication log, and what neither of them is sent or written for.
 * Which browsers an account knows is integration/known-browsers.test.js.
 */

process.env.JWT_SECRET = 'test-jwt-secret-for-new-browser-notice';
// Many sign-ins from one address: the limit per address is not what this file tests.
process.env.AUTH_RATE_LIMIT_MAX = '1000';
jest.setTimeout(120_000);

jest.mock('../../src/utils/mailer', () => ({
  ...jest.requireActual('../../src/utils/mailer'),
  sendAccountNotice: jest.fn(() => Promise.resolve({ devMode: true })),
}));

const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const bcrypt  = require('bcrypt');
const request = require('supertest');
const { randomUUID } = require('node:crypto');
const { run, all, encrypt } = require('../../src/db/db');
const { keptToken } = require('../../src/utils/linkTokens');
const { sendAccountNotice } = require('../../src/utils/mailer');
const B = require('../../src/utils/browserCookie');
const T = require('../../src/utils/totp');
const KnownBrowsers = require('../../src/api/helpers/knownBrowsers');
const { issueSession } = require('../../src/api/helpers/sessions');
const N = require('../../src/api/helpers/newBrowserNotice');

// Behind one proxy, as in production: the address is the one it hands over.
const app = express();
app.set('trust proxy', 1);
app.use(express.json());
app.use('/v1/auth', require('../../src/api/routes/auth'));
app.use((err, req, res, _next) => res.status(500).json({ status: 500, detail: err.message }));

const PASSWORD = 'New-Browser-Pwd-1';
const NAME = B.PLAIN_NAME;
const COMPANY = randomUUID();
const PLATFORM = randomUUID();
const ADDRESS = '203.0.113.7';
const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0 Safari/537.36';

function addUser(role = 'company_user') {
  const id = randomUUID();
  const email = `${role}-${id.slice(0, 8)}@new-browser.example`;
  run('INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, ?, ?)',
    [id, role === 'administrator' ? PLATFORM : COMPANY, email, bcrypt.hashSync(PASSWORD, 4), role]);
  return { id, email, role };
}

/** An account whose factor is on, with the secret its app holds. */
function addUserWithFactor() {
  const user = addUser();
  const secret = T.base32Encode(T.newSecret());
  run("UPDATE users SET mfa_secret_enc = ?, mfa_enabled_at = datetime('now') WHERE id = ?", [encrypt(secret), user.id]);
  return { ...user, secret };
}

const codeAt = (secret, nowMs) => T.hotp(T.base32Decode(secret), T.stepAt(nowMs));
function wrongCode(secret) {
  const near = new Set([-1, 0, 1].map((d) => codeAt(secret, Date.now() + d * 30_000)));
  return ['000000', '111111', '222222', '333333'].find((code) => !near.has(code));
}

/** A browser: it keeps the cookies an answer sets, names itself, and comes from an address. */
function browser({ agent = CHROME, address = ADDRESS } = {}) {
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
    const req = request(app).post(path).set('X-Forwarded-For', address);
    if (agent !== null) req.set('User-Agent', agent);
    if (jar.size) req.set('Cookie', [...jar].map(([name, value]) => `${name}=${value}`).join('; '));
    return keep(await req.send(body));
  };
  return { jar, post, signIn: (email, password = PASSWORD) => post('/v1/auth/login', { email, password }) };
}

function resetLinkFor(user) {
  const token = randomUUID();
  run('INSERT INTO password_reset_tokens (id, user_id, token, expires_at, requested_ip) VALUES (?, ?, ?, ?, NULL)',
    [randomUUID(), user.id, keptToken(token), new Date(Date.now() + 3600_000).toISOString()]);
  return token;
}

const notices = () => sendAccountNotice.mock.calls.map(([notice]) => notice);
const linesOf = (user, eventType) => all('SELECT ip, user_agent FROM auth_events WHERE user_id = ? AND event_type = ? ORDER BY id', [user.id, eventType]);
const newBrowserLines = (user) => linesOf(user, N.EVENT);

beforeAll(() => {
  run(`INSERT INTO companies (id, name, slug, auth_mode) VALUES (?, 'New browsers', ?, 'bearer')`, [COMPANY, `new-browsers-${COMPANY.slice(0, 8)}`]);
  run(`INSERT INTO companies (id, name, slug, auth_mode) VALUES (?, 'New browsers UIC', ?, 'bearer')`, [PLATFORM, `new-browsers-uic-${PLATFORM.slice(0, 8)}`]);
});
beforeEach(() => {
  sendAccountNotice.mockClear();
  sendAccountNotice.mockImplementation(() => Promise.resolve({ devMode: true }));
});

describe('a sign-in from a browser the account has not used', () => {
  test('tells the owner: when, from which address, with which browser, and what to do', async () => {
    const user = addUser();
    const res = await browser().signIn(user.email);
    expect(res.status).toBe(200);

    expect(notices()).toHaveLength(1);
    const [notice] = notices();
    expect(notice.to).toBe(user.email);
    expect(notice.subject).toBe('OSCAR — sign-in to your account from a new browser');
    expect(notice.heading).toBe('Your account was signed in to from a new browser');
    expect(notice.lines).toHaveLength(5);
    expect(notice.lines[0]).toBe(`The OSCAR account ${user.email} was signed in to from a browser OSCAR had not seen for it. The password was right.`);
    expect(notice.lines[1]).toMatch(/^When: \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC\. From the address 203\.0\.113\.7\.$/);
    expect(notice.lines[2]).toBe(`Browser, as it names itself: ${CHROME}`);
    expect(notice.lines[3]).toContain('If it was you, there is nothing to do');
    expect(notice.lines[3]).toContain('for 90 days after its last sign-in');
    expect(notice.lines[4]).toContain('If it was not you, choose a new password now with "Forgot password"');
    expect(notice.lines[4]).toContain('ends every session of your account and makes its other browsers unknown again');
    expect(notice.lines[4]).toContain('Then tell your Test Manager or an OSCAR administrator.');
    expect(notice.url.endsWith('/forgot-password.html')).toBe(true);
  });

  test('writes a line of its own in the authentication log, with the address and the browser', async () => {
    const user = addUser();
    await browser().signIn(user.email);
    expect(newBrowserLines(user)).toEqual([{ ip: ADDRESS, user_agent: CHROME }]);
    expect(linesOf(user, 'login_success')).toEqual([{ ip: ADDRESS, user_agent: CHROME }]);
  });

  test('says how long a browser stays known as the cookie keeps it', () => {
    expect(N.KNOWN_DAYS).toBe(B.MAX_AGE_SECONDS / 86400);
    expect(N.KNOWN_DAYS).toBe(90);
  });

  test('says nothing more for the same browser: it keeps its cookie', async () => {
    const user = addUser();
    const mine = browser();
    await mine.signIn(user.email);
    expect(notices()).toHaveLength(1);
    for (let i = 0; i < 3; i++) expect((await mine.signIn(user.email)).status).toBe(200);
    expect(notices()).toHaveLength(1);
    expect(newBrowserLines(user)).toHaveLength(1);
    expect(linesOf(user, 'login_success')).toHaveLength(4);
  });

  test('tells the owner again for another browser, and for one that kept no cookie', async () => {
    const user = addUser();
    await browser().signIn(user.email);
    await browser({ address: '198.51.100.9', agent: 'curl/8.9.1' }).signIn(user.email);
    const forgetful = browser();
    await forgetful.signIn(user.email);
    forgetful.jar.clear();
    await forgetful.signIn(user.email);

    expect(notices()).toHaveLength(4);
    expect(notices()[1].lines[1]).toContain('From the address 198.51.100.9.');
    expect(notices()[1].lines[2]).toBe('Browser, as it names itself: curl/8.9.1');
    expect(newBrowserLines(user)).toHaveLength(4);
  });

  test('is one account\'s matter: a browser known for another account is new for this one', async () => {
    const first = addUser();
    const second = addUser();
    const shared = browser();
    await shared.signIn(first.email);
    await shared.signIn(second.email);
    await shared.signIn(first.email);
    await shared.signIn(second.email);
    expect(notices().map((notice) => notice.to)).toEqual([first.email, second.email]);
  });

  test('a platform account is sent to an administrator, having no Test Manager', async () => {
    const user = addUser('administrator');
    // An administrator must set a factor up at sign-in: the notice is built as the sign-in would.
    const notice = N.newBrowserNotice({ ip: ADDRESS, headers: { 'user-agent': CHROME }, protocol: 'http', get: () => 'oscar.test' }, user);
    expect(notice.lines[4]).toContain('Then tell an OSCAR administrator.');
    expect(notice.lines[4]).not.toContain('Test Manager');
  });
});

describe('nothing is sent or written', () => {
  test('for a wrong password, whatever the browser', async () => {
    const user = addUser();
    expect((await browser().signIn(user.email, 'Wrong-Password-1')).status).toBe(401);
    expect(notices()).toEqual([]);
    expect(newBrowserLines(user)).toEqual([]);
  });

  test('for an address without an account', async () => {
    expect((await browser().signIn(`nobody-${randomUUID().slice(0, 8)}@new-browser.example`)).status).toBe(401);
    expect(notices()).toEqual([]);
  });

  test('for the browser that carried a password reset through; another one is new', async () => {
    const user = addUser();
    const mine = browser();
    const reset = await mine.post('/v1/auth/password-reset/confirm', { token: resetLinkFor(user), password: 'Another-Pwd-123' });
    expect(reset.status).toBe(200);
    expect((await mine.signIn(user.email, 'Another-Pwd-123')).status).toBe(200);
    expect(notices()).toEqual([]);
    expect(newBrowserLines(user)).toEqual([]);

    expect((await browser().signIn(user.email, 'Another-Pwd-123')).status).toBe(200);
    expect(notices()).toHaveLength(1);
  });

  test('for a session renewed for someone already signed in, even from a browser that lost its cookie', () => {
    const user = addUser();
    const row = { id: user.id, email: user.email, role: user.role, company_id: COMPANY };
    const req = { ip: ADDRESS, headers: { 'user-agent': CHROME }, protocol: 'http', get: () => 'oscar.test' };
    const res = { cookie: () => {}, clearCookie: () => {} };
    issueSession(req, res, row, { mfa: true, eventType: 'mfa_enabled', signIn: false });
    expect(notices()).toEqual([]);
    expect(newBrowserLines(user)).toEqual([]);
    // The same call as a sign-in is one.
    issueSession(req, res, row);
    expect(notices()).toHaveLength(1);
    expect(newBrowserLines(user)).toHaveLength(1);
  });

  test('when the browser could not be kept: nothing is known of it', () => {
    const user = addUser();
    const row = { id: user.id, email: user.email, role: user.role, company_id: COMPANY };
    const req = { ip: ADDRESS, headers: {}, protocol: 'http', get: () => 'oscar.test' };
    // The session's own cookie is set first: only the browser's fails here.
    let calls = 0;
    const res = { cookie: () => { calls++; if (calls > 1) throw new Error('no cookie can be set'); }, clearCookie: () => {} };
    const session = issueSession(req, res, row);
    expect(session.user.email).toBe(user.email);
    expect(notices()).toEqual([]);
    expect(newBrowserLines(user)).toEqual([]);
  });
});

describe('with the second factor on', () => {
  test('the password alone tells nothing; the right code does, and says so', async () => {
    const user = addUserWithFactor();
    const mine = browser();
    const step = await mine.signIn(user.email);
    expect(step.body.mfa).toBe('verify');
    expect(notices()).toEqual([]);
    expect(newBrowserLines(user)).toEqual([]);

    const wrong = await mine.post('/v1/auth/mfa/verify', { mfa_token: step.body.mfa_token, code: wrongCode(user.secret) });
    expect(wrong.status).toBe(403);
    expect(notices()).toEqual([]);

    const right = await mine.post('/v1/auth/mfa/verify', { mfa_token: step.body.mfa_token, code: codeAt(user.secret, Date.now()) });
    expect(right.status).toBe(200);
    expect(notices()).toHaveLength(1);
    expect(notices()[0].lines[0]).toBe(`The OSCAR account ${user.email} was signed in to from a browser OSCAR had not seen for it. The password and the two-factor code were right.`);
    expect(newBrowserLines(user)).toHaveLength(1);
  });
});

describe('the e-mail holds nothing it should not', () => {
  test('neither the session, nor the browser\'s cookie, nor the password', async () => {
    const user = addUser();
    const mine = browser();
    const res = await mine.signIn(user.email);
    const text = JSON.stringify(notices()[0]);
    expect(res.body.token.length).toBeGreaterThan(40);
    expect(text).not.toContain(res.body.token);
    for (const part of res.body.token.split('.')) expect(text).not.toContain(part);
    const [browserToken] = mine.jar.get(NAME).split('.');
    expect(browserToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(text).not.toContain(browserToken);
    expect(text).not.toContain(B.keptOf(browserToken));
    expect(text).not.toContain(PASSWORD);
    expect(text).not.toContain(process.env.JWT_SECRET);
  });

  test('what the browser says of itself is quoted cut short, and its absence is said', async () => {
    const user = addUser();
    const long = `Agent/${'x'.repeat(600)}`;
    await browser({ agent: long }).signIn(user.email);
    expect(notices()[0].lines[2]).toBe(`Browser, as it names itself: ${long.slice(0, N.MAX_BROWSER_TEXT)}`);
    expect(N.MAX_BROWSER_TEXT).toBe(200);

    const silent = N.newBrowserNotice({ ip: null, headers: {}, protocol: 'http', get: () => 'oscar.test' }, user);
    expect(silent.lines[1]).toMatch(/^When: .* UTC\. The address it came from is not known\.$/);
    expect(silent.lines[2]).toBe('The browser did not name itself.');
  });

  test('markup in the browser\'s name stays text: the mailer escapes every line it puts in the page', async () => {
    const user = addUser();
    await browser({ agent: '<img src=x onerror=alert(1)>' }).signIn(user.email);
    expect(notices()[0].lines[2]).toBe('Browser, as it names itself: <img src=x onerror=alert(1)>');
    const mailer = fs.readFileSync(path.join(__dirname, '../../src/utils/mailer.js'), 'utf8');
    expect(mailer).toContain('(lines || []).map(l => `<p style="color:#546e7a;font-size:14px;line-height:1.6;margin:0 0 10px">${escHtml(l)}</p>`)');
    expect(mailer).toContain('${escHtml(heading)}</h2>');
  });
});

describe('a mail server that fails', () => {
  test('refuses no sign-in: the answer is the session, and the line is written', async () => {
    const user = addUser();
    sendAccountNotice.mockImplementation(() => Promise.reject(new Error('the mail server refused the e-mail')));
    const res = await browser().signIn(user.email);
    expect(res.status).toBe(200);
    expect(res.body.user.email).toBe(user.email);
    expect(sendAccountNotice).toHaveBeenCalledTimes(1);
    expect(newBrowserLines(user)).toHaveLength(1);
  });

  test('nor does a mailer that throws at the call', async () => {
    const user = addUser();
    sendAccountNotice.mockImplementation(() => { throw new Error('no mail server is configured'); });
    const res = await browser().signIn(user.email);
    expect(res.status).toBe(200);
    expect(res.body.user.email).toBe(user.email);
    expect(newBrowserLines(user)).toHaveLength(1);
  });

  test('is not waited for: the answer comes while the e-mail is still being sent', async () => {
    const user = addUser();
    let sent;
    sendAccountNotice.mockImplementation(() => new Promise((resolve) => { sent = resolve; }));
    const res = await browser().signIn(user.email);
    expect(res.status).toBe(200);
    expect(typeof sent).toBe('function');
    sent({ devMode: true });
  });
});

describe('what the known browsers helper answers', () => {
  const res = () => ({ cookie: () => {} });
  const reqWith = (cookie) => ({ headers: cookie ? { cookie } : {} });

  test('new for a first sign-in, known with the cookie it left, new for another account', () => {
    const address = `helper-${randomUUID().slice(0, 8)}@new-browser.example`;
    let cookie = null;
    const answer = { cookie: (name, value) => { cookie = `${name}=${value}`; } };
    expect(KnownBrowsers.remember(reqWith(null), answer, address)).toEqual({ isNew: true });
    expect(KnownBrowsers.remember(reqWith(cookie), answer, address)).toEqual({ isNew: false });
    expect(KnownBrowsers.remember(reqWith(cookie), answer, `other-${address}`)).toEqual({ isNew: true });
  });

  test('null when the browser could not be kept', () => {
    const broken = { cookie: () => { throw new Error('no cookie can be set'); } };
    expect(KnownBrowsers.remember(reqWith(null), broken, `broken-${randomUUID().slice(0, 8)}@new-browser.example`)).toBeNull();
    expect(KnownBrowsers.remember(reqWith(null), res(), `fine-${randomUUID().slice(0, 8)}@new-browser.example`)).toEqual({ isNew: true });
  });
});
