// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * link-to.test.js — the address of a page in an e-mail OSCAR sends is built
 * from APP_URL. In production the request's Host header is never a link's.
 */

const fs = require('node:fs');
const path = require('node:path');
const { linkTo } = require('../../src/api/helpers/shared');

const req = (host = 'someone-else.example', protocol = 'https') => ({ protocol, get: (name) => (name.toLowerCase() === 'host' ? host : undefined) });

describe('linkTo()', () => {
  const saved = { APP_URL: process.env.APP_URL, NODE_ENV: process.env.NODE_ENV };
  afterEach(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  });

  test('with APP_URL: that address, whatever the request says, and no doubled slash', () => {
    for (const env of ['production', 'test']) {
      process.env.NODE_ENV = env;
      for (const set of ['https://oscar.example.org', 'https://oscar.example.org/', 'https://oscar.example.org///']) {
        process.env.APP_URL = set;
        expect(linkTo(req(), '/index.html')).toBe('https://oscar.example.org/index.html');
        expect(linkTo(req(), '/admin.html?tab=companies')).toBe('https://oscar.example.org/admin.html?tab=companies');
      }
    }
  });

  test('in production with no APP_URL: no link, never the request\'s host', () => {
    process.env.NODE_ENV = 'production';
    for (const unset of [undefined, '', '/']) {
      if (unset === undefined) delete process.env.APP_URL; else process.env.APP_URL = unset;
      expect(linkTo(req(), '/index.html')).toBeUndefined();
    }
  });

  test('on a developer\'s server with no APP_URL: the server names itself as the request does', () => {
    delete process.env.APP_URL;
    for (const env of ['test', 'development']) {
      process.env.NODE_ENV = env;
      expect(linkTo(req('localhost:3001', 'http'), '/index.html')).toBe('http://localhost:3001/index.html');
    }
  });

  test('with no APP_URL and a NODE_ENV that is not set, or names no developer\'s server: no link', () => {
    delete process.env.APP_URL;
    for (const env of [undefined, '', 'staging']) {
      if (env === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = env;
      expect(linkTo(req(), '/index.html')).toBeUndefined();
    }
  });
});

describe('the routes that e-mail a link', () => {
  const SRC = path.join(__dirname, '..', '..', 'src');
  const read = (file) => fs.readFileSync(path.join(SRC, file), 'utf8');

  test('build it with linkTo(), not from the request\'s host', () => {
    for (const file of ['api/routes/admin.js', 'api/routes/company-ai-analysis.js']) {
      const text = read(file);
      const fromHost = text.split('\n').filter((line) => line.includes("req.get('host')"));
      // One place is left, on purpose: the reset link handed to an
      // administrator, which answers 503 first when production has no APP_URL.
      const allowed = file === 'api/routes/admin.js' ? 1 : 0;
      expect([file, fromHost.length]).toEqual([file, allowed]);
      expect(text).toContain('linkTo(req, ');
    }
    const admin = read('api/routes/admin.js');
    const refusal = admin.indexOf("detail: 'APP_URL is not set on the server: the reset link cannot be built.'");
    const built = admin.indexOf("req.get('host')");
    expect(refusal).toBeGreaterThan(-1);
    expect(built).toBeGreaterThan(refusal);
  });
});
