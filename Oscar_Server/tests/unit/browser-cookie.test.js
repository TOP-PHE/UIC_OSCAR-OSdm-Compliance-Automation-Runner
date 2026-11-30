// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * browser-cookie.test.js — the cookie of a browser that has signed in to an
 * account (#1487): its name and attributes in each environment, its tokens,
 * and what the server keeps of one. The table and the sign-in are
 * integration/known-browsers.test.js.
 */

const B = require('../../src/utils/browserCookie');
const SessionCookie = require('../../src/utils/sessionCookie');

const PRODUCTION = { NODE_ENV: 'production' };
const ELSEWHERE = { NODE_ENV: 'test' };
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

describe('its name and attributes', () => {
  test('in production it carries the __Host- prefix, as the session cookie does', () => {
    expect(B.cookieName(PRODUCTION)).toBe('__Host-oscar_browser');
    expect(B.cookieName(ELSEWHERE)).toBe('oscar_browser');
  });

  test('they are the session cookie\'s: httpOnly, SameSite=Strict, the whole site, Secure in production', () => {
    expect(B.cookieOptions(PRODUCTION)).toEqual(SessionCookie.cookieOptions(PRODUCTION));
    expect(B.cookieOptions(PRODUCTION)).toEqual({ httpOnly: true, secure: true, sameSite: 'Strict', path: '/' });
    expect(B.cookieOptions(ELSEWHERE).secure).toBe(false);
  });

  test('a browser is known for 90 days, for five accounts at most; an account keeps twenty browsers', () => {
    expect(B.MAX_AGE_SECONDS).toBe(90 * 24 * 60 * 60);
    expect(B.MAX_TOKENS).toBe(5);
    expect(B.MAX_PER_ACCOUNT).toBe(20);
  });
});

describe('a token', () => {
  test('is 32 random bytes in base64url, never the same twice', () => {
    const tokens = Array.from({ length: 50 }, () => B.newToken());
    for (const token of tokens) expect(token).toMatch(TOKEN);
    expect(new Set(tokens).size).toBe(50);
    expect(Buffer.from(tokens[0], 'base64url')).toHaveLength(32);
  });

  test('is kept as its SHA-256, which is not the token', () => {
    const token = B.newToken();
    expect(B.keptOf(token)).toMatch(/^[0-9a-f]{64}$/);
    expect(B.keptOf(token)).toBe(B.keptOf(token));
    expect(B.keptOf(token)).not.toBe(B.keptOf(B.newToken()));
    expect(B.keptOf(token)).not.toContain(token);
  });
});

describe('reading the cookie', () => {
  const [a, b, c, d, e, f] = Array.from({ length: 6 }, () => B.newToken());
  const cookies = (value, name = 'oscar_browser') => ({ [name]: value });

  test('gives the tokens in the cookie\'s order, each once', () => {
    expect(B.tokensOf(cookies(a), ELSEWHERE)).toEqual([a]);
    expect(B.tokensOf(cookies(`${a}.${b}.${c}`), ELSEWHERE)).toEqual([a, b, c]);
    expect(B.tokensOf(cookies(`${a}.${b}.${a}`), ELSEWHERE)).toEqual([a, b]);
    expect(B.tokensOf(cookies([a, b, c, d, e].join('.')), ELSEWHERE)).toEqual([a, b, c, d, e]);
  });

  test('a value that is not five tokens at most gives none', () => {
    const not = [
      '', 'x', `${a}.`, `.${a}`, `${a}..${b}`, `${a}.short`, `${a.slice(0, 42)}!`, `${a} `,
      [a, b, c, d, e, f].join('.'), 'A'.repeat(5000), `${a}.${'B'.repeat(44)}`,
    ];
    for (const value of not) expect(B.tokensOf(cookies(value), ELSEWHERE)).toEqual([]);
    for (const value of [undefined, null, 12, {}, [a]]) expect(B.tokensOf(cookies(value), ELSEWHERE)).toEqual([]);
    expect(B.tokensOf(null, ELSEWHERE)).toEqual([]);
    expect(B.tokensOf({}, ELSEWHERE)).toEqual([]);
  });

  test('only the name of the environment is read', () => {
    expect(B.tokensOf(cookies(a), PRODUCTION)).toEqual([]);
    expect(B.tokensOf(cookies(a, '__Host-oscar_browser'), PRODUCTION)).toEqual([a]);
    expect(B.tokensOf(cookies(a, '__Host-oscar_browser'), ELSEWHERE)).toEqual([]);
  });

  test('writing keeps the first five', () => {
    expect(B.valueOf([a])).toBe(a);
    expect(B.valueOf([a, b, c, d, e, f])).toBe([a, b, c, d, e].join('.'));
    expect(B.tokensOf(cookies(B.valueOf([f, e, d, c, b, a])), ELSEWHERE)).toEqual([f, e, d, c, b]);
  });
});
