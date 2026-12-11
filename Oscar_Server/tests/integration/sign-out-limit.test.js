// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * sign-out-limit.test.js — POST /v1/auth/logout has a rate limit of its own.
 *
 *   - 300 requests a minute from an address, counted before the session is
 *     read (a request with no session counts too);
 *   - never the sign-in's limit: a sign-out uses up no sign-in attempt, and
 *     an address out of sign-in attempts can still sign out;
 *   - a sign-out refused for the limit leaves the session as it is.
 *
 * A file of its own: the limits count per address for as long as the router
 * is loaded, and the tests below use them up, in order.
 */

process.env.JWT_SECRET = 'test-jwt-secret-for-sign-out-limit';
// The sign-in's own limit, small so that the test reaches it in a few requests.
process.env.AUTH_RATE_LIMIT_MAX = '5';

const jwt     = require('jsonwebtoken');
const request = require('supertest');
const { randomUUID: uuidv4 } = require('node:crypto');
const { buildAppWithRoute } = require('../helpers/test-app');
const { run } = require('../../src/db/db');

const app = buildAppWithRoute('/v1/auth', '../../src/api/routes/auth');

const COMPANY_ID = uuidv4();
const user = { id: uuidv4(), email: `signout${Date.now()}@example.org`, role: 'company_user' };

function sessionToken() {
  return jwt.sign({ sub: user.id, email: user.email, companyId: COMPANY_ID, role: user.role, jti: uuidv4() },
    process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' });
}

const signOut = (token) => {
  const call = request(app).post('/v1/auth/logout');
  return token ? call.set('Authorization', `Bearer ${token}`) : call;
};
// A sign-in refused for its body (400): counted by the sign-in's limit, and
// it reads no account and no password.
const signIn = () => request(app).post('/v1/auth/login').send({});
const me = (token) => request(app).get('/v1/auth/me').set('Authorization', `Bearer ${token}`);
const left = (res) => Number(res.headers['ratelimit-remaining']);
const TOO_MANY = { status: 429, title: 'Too Many Requests', detail: 'Too many requests in a short window. Please try again in a minute.' };

beforeAll(() => {
  run(`INSERT INTO companies (id, name, slug, auth_mode) VALUES (?, ?, ?, 'bearer')`,
    [COMPANY_ID, `Sign-out limit ${COMPANY_ID}`, `sign-out-limit-${COMPANY_ID}`]);
  run(`INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, 'x', 'company_user')`,
    [user.id, COMPANY_ID, user.email]);
});

describe('the sign-out has a limit of its own', () => {
  test('300 a minute from an address, and each request counts once', async () => {
    const first = await signOut(sessionToken());
    expect(first.status).toBe(200);
    expect(first.headers['ratelimit-limit']).toBe('300');
    expect(left(first)).toBe(299);
    const second = await signOut(sessionToken());
    expect(second.status).toBe(200);
    expect(left(second)).toBe(298);
  });

  test('a request with no session is counted before it is refused', async () => {
    const refused = await signOut();
    expect(refused.status).toBe(401);
    expect(refused.headers['ratelimit-limit']).toBe('300');
    expect(left(refused)).toBe(297);
    const forged = await signOut('not-a-token');
    expect(forged.status).toBe(401);
    expect(left(forged)).toBe(296);
  });

  test('a sign-out uses up no sign-in attempt, and a sign-in no sign-out', async () => {
    const before = await signIn();
    expect(before.status).toBe(400);
    expect(before.headers['ratelimit-limit']).toBe('5');
    expect(left(before)).toBe(4);
    for (let i = 0; i < 10; i++) expect((await signOut()).status).toBe(401);
    const after = await signIn();
    expect(left(after)).toBe(3);
    // Ten sign-outs and two sign-ins later, the sign-out's count moved by ten.
    expect(left(await signOut())).toBe(285);
  });

  test('an address out of sign-in attempts can still sign out', async () => {
    let last = await signIn();
    while (last.status !== 429) last = await signIn();
    expect(last.body.detail).toBe('Too many attempts. Please try again later.');
    const token = sessionToken();
    const out = await signOut(token);
    expect(out.status).toBe(200);
    expect(out.body).toEqual({ logged_out: true });
    // And the session it revoked is refused from then on.
    expect((await me(token)).status).toBe(401);
  });

  test('past the limit a sign-out is refused, with or without a session, and the session stands', async () => {
    let remaining = left(await signOut());
    while (remaining > 0) {
      const batch = await Promise.all(Array.from({ length: Math.min(remaining, 25) }, () => signOut()));
      for (const res of batch) expect(res.status).toBe(401);
      remaining -= batch.length;
    }
    const none = await signOut();
    expect(none.status).toBe(429);
    expect(none.body).toEqual(TOO_MANY);
    const token = sessionToken();
    const held = await signOut(token);
    expect(held.status).toBe(429);
    expect(held.body).toEqual(TOO_MANY);
    expect((await me(token)).status).toBe(200);
  });

  test('reading the session is not counted with the sign-outs', async () => {
    const res = await me(sessionToken());
    expect(res.status).toBe(200);
    expect(res.headers['ratelimit-limit']).toBe('600');
  });
});
