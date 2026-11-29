// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

// #1466: the session cookie's name and attributes, the origin a write comes
// from, and the policy a run's document is shown under. Pure functions.

const SessionCookie = require('../../src/utils/sessionCookie');
const { writeAllowed, sameOriginWrites } = require('../../src/api/middleware/sameOrigin');
const { asRunDocument, withInlineIcon, ICON_SOURCE } = require('../../src/utils/runDocument');

const PRODUCTION = { NODE_ENV: 'production' };
const ELSEWHERE = { NODE_ENV: 'test' };

describe('the session cookie', () => {
  test('in production it is under the __Host- prefix, with what the prefix asks', () => {
    expect(SessionCookie.cookieName(PRODUCTION)).toBe('__Host-oscar_session');
    // A browser takes a __Host- cookie only when it is Secure, has Path=/ and names no Domain.
    const options = SessionCookie.cookieOptions(PRODUCTION);
    expect(options).toEqual({ httpOnly: true, secure: true, sameSite: 'Strict', path: '/' });
    expect(options).not.toHaveProperty('domain');
  });

  test('on plain http, where a browser refuses the prefix, the name is the earlier one', () => {
    expect(SessionCookie.cookieName(ELSEWHERE)).toBe('oscar_session');
    expect(SessionCookie.cookieOptions(ELSEWHERE).secure).toBe(false);
    expect(SessionCookie.earlierNames(ELSEWHERE)).toEqual([]);
  });

  test('in production the earlier name is not read, and is cleared', () => {
    const token = 'a.b.c';
    expect(SessionCookie.tokenFrom({ '__Host-oscar_session': token }, PRODUCTION)).toBe(token);
    expect(SessionCookie.tokenFrom({ oscar_session: token }, PRODUCTION)).toBeNull();
    expect(SessionCookie.tokenFrom({ oscar_session: 'other', '__Host-oscar_session': token }, PRODUCTION)).toBe(token);
    expect(SessionCookie.earlierNames(PRODUCTION)).toEqual(['oscar_session']);
    expect(SessionCookie.tokenFrom({ oscar_session: token }, ELSEWHERE)).toBe(token);
    for (const none of [null, undefined, {}, { '__Host-oscar_session': '' }]) expect(SessionCookie.tokenFrom(none, PRODUCTION)).toBeNull();
  });
});

describe('a document a run wrote', () => {
  const response = (policy) => {
    const headers = policy === undefined ? {} : { 'Content-Security-Policy': policy };
    return { getHeader: (name) => headers[name], setHeader: (name, value) => { headers[name] = value; }, headers };
  };

  test('is sandboxed, in the policy the response already has', () => {
    const res = response("default-src 'self'; script-src 'self'");
    asRunDocument(res);
    expect(res.headers['Content-Security-Policy']).toBe("default-src 'self'; script-src 'self'; sandbox");
    // Once: a second call adds nothing.
    asRunDocument(res);
    expect(res.headers['Content-Security-Policy']).toBe("default-src 'self'; script-src 'self'; sandbox");
  });

  test('is sandboxed when the response has no policy yet', () => {
    const res = response();
    asRunDocument(res);
    expect(res.headers['Content-Security-Policy']).toBe('sandbox');
  });

  test('holds its icon: in a sandbox the policy no longer lets it come from OSCAR', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    // The image the collection's report writes in its title is the one put in the document.
    const generator = fs.readFileSync(path.join(__dirname, '../../../Bruno_Collection/library-bruno/reportGenerator.js'), 'utf8');
    expect(generator.split(`<img ${ICON_SOURCE}`).length - 1).toBe(1);
    expect(generator.split('<img ').length - 1).toBe(1);

    const report = Buffer.from(`<html><body><h1><img ${ICON_SOURCE} alt="OSCAR">Report é</h1></body></html>`, 'utf8');
    const served = withInlineIcon(report).toString('utf8');
    expect(served).not.toContain('/oscar-icon.svg');
    const data = /<img src="data:image\/svg\+xml;base64,([A-Za-z0-9+/=]+)" alt="OSCAR">Report é/.exec(served);
    expect(Buffer.from(data[1], 'base64').toString('utf8')).toBe(fs.readFileSync(path.join(__dirname, '../../public/oscar-icon.svg'), 'utf8'));
    // A document without that image is given back as it is, the same Buffer.
    const plain = Buffer.from('<html><body>no image</body></html>');
    expect(withInlineIcon(plain)).toBe(plain);
  });
});

describe('where a write comes from', () => {
  const own = { host: 'oscar.example.org' };

  test('a client that is not a browser names no origin and is taken', () => {
    expect(writeAllowed(own)).toBe(true);
    expect(writeAllowed({ ...own, 'sec-fetch-site': 'same-origin' })).toBe(true);
    expect(writeAllowed({ ...own, 'sec-fetch-site': 'none' })).toBe(true);
  });

  test('the pages of OSCAR are taken, by the host the request was sent to', () => {
    expect(writeAllowed({ ...own, origin: 'https://oscar.example.org' })).toBe(true);
    expect(writeAllowed({ ...own, origin: 'https://OSCAR.example.org' })).toBe(true);
    expect(writeAllowed({ host: 'localhost:3000', origin: 'http://localhost:3000' })).toBe(true);
    // Behind a proxy that rewrites Host, the host asked is in X-Forwarded-Host, or it is APP_URL.
    expect(writeAllowed({ host: 'oscar:3000', 'x-forwarded-host': 'oscar.example.org', origin: 'https://oscar.example.org' })).toBe(true);
    expect(writeAllowed({ host: 'oscar:3000', origin: 'https://oscar.example.org' }, { appUrl: 'https://oscar.example.org/' })).toBe(true);
    // The scheme the process sees is not compared: a proxy decides it.
    expect(writeAllowed({ ...own, origin: 'http://oscar.example.org' })).toBe(true);
  });

  test('another host is refused: of the same domain, of another port, null, or not an origin', () => {
    const others = ['https://other.example.org', 'https://example.org', 'https://oscar.example.org.evil.test', 'https://oscar.example.org:8443', 'null', '', 'oscar.example.org'];
    for (const origin of others) expect([origin, writeAllowed({ ...own, origin })]).toEqual([origin, false]);
    expect(writeAllowed({ ...own, 'sec-fetch-site': 'cross-site' })).toBe(false);
    expect(writeAllowed({ host: 'localhost:3000', origin: 'http://localhost:3001' })).toBe(false);
  });

  test('an origin of ALLOWED_ORIGINS is taken, as written there', () => {
    const options = { allowedOrigins: ['https://ui.example.org'] };
    expect(writeAllowed({ ...own, origin: 'https://ui.example.org' }, options)).toBe(true);
    expect(writeAllowed({ ...own, origin: 'https://ui.example.org:444' }, options)).toBe(false);
  });

  test('the middleware lets reads through and answers 403 to a refused write', () => {
    const check = sameOriginWrites({ allowedOrigins: [], appUrl: '' });
    const run = (method, headers) => {
      const res = { status: jest.fn(() => res), json: jest.fn(() => res) };
      const next = jest.fn();
      check({ method, headers, path: '/v1/x' }, res, next);
      return { next: next.mock.calls.length, status: res.status.mock.calls[0]?.[0] };
    };
    const foreign = { host: 'oscar.example.org', origin: 'https://other.example.org' };
    for (const method of ['GET', 'HEAD', 'OPTIONS']) expect(run(method, foreign)).toEqual({ next: 1, status: undefined });
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) expect(run(method, foreign)).toEqual({ next: 0, status: 403 });
    expect(run('POST', { host: 'oscar.example.org', origin: 'https://oscar.example.org' })).toEqual({ next: 1, status: undefined });
  });
});

describe('setting and removing the cookie', () => {
  const { setSessionCookie, clearSessionCookie } = require('../../src/api/helpers/sessions');
  const response = () => ({ cookie: jest.fn(), clearCookie: jest.fn() });
  const inEnvironment = (value, work) => {
    const before = process.env.NODE_ENV;
    process.env.NODE_ENV = value;
    try { return work(); } finally { process.env.NODE_ENV = before; }
  };

  test('in production: set under the prefix, the earlier name cleared', () => {
    const res = response();
    inEnvironment('production', () => setSessionCookie(res, 'a.b.c'));
    const [name, value, options] = res.cookie.mock.calls[0];
    expect([name, value]).toEqual(['__Host-oscar_session', 'a.b.c']);
    expect(options).toMatchObject({ httpOnly: true, secure: true, sameSite: 'Strict', path: '/' });
    expect(options.maxAge).toBeGreaterThan(0);
    expect(options).not.toHaveProperty('domain');
    expect(res.clearCookie.mock.calls.map(([n]) => n)).toEqual(['oscar_session']);

    const out = response();
    inEnvironment('production', () => clearSessionCookie(out));
    expect(out.clearCookie.mock.calls.map(([n]) => n)).toEqual(['__Host-oscar_session', 'oscar_session']);
  });

  test('elsewhere: the earlier name, and nothing else touched', () => {
    const res = response();
    inEnvironment('test', () => setSessionCookie(res, 'a.b.c'));
    expect(res.cookie.mock.calls[0][0]).toBe('oscar_session');
    expect(res.cookie.mock.calls[0][2].secure).toBe(false);
    expect(res.clearCookie).not.toHaveBeenCalled();
    const out = response();
    inEnvironment('test', () => clearSessionCookie(out));
    expect(out.clearCookie.mock.calls.map(([n]) => n)).toEqual(['oscar_session']);
  });
});
