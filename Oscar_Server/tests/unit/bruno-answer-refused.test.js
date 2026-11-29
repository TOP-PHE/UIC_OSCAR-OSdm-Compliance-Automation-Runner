// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * bruno-answer-refused.test.js — #1467: the look at an answer that is the
 * first line of every request's own after-response script (answerRefused),
 * and the collection's look that follows it (checkAnswerThreats).
 */

const mockChecks = [];
jest.mock('../../../Bruno_Collection/library-bruno/testCapture.js', () => ({
  bruTest: (name, fn) => {
    try { fn(); mockChecks.push({ name, passed: true }); } catch (error) { mockChecks.push({ name, passed: false, message: error.message }); }
  },
  expectScale: () => {},
}));

const T = require('../../../Bruno_Collection/library-bruno/answerThreats.js');

const OPEN = '{' + '{';
const answer = (body, status = 200, headers = {}) => ({ getStatus: () => status, getBody: () => body, getHeaders: () => headers, headers, status, body });
const request = (name) => ({ getName: () => name });
// What the collection's look is given: chai's expect, enough of it.
const expectFn = (value, message) => ({ to: { equal: (other) => { if (value !== other) throw new Error(message); } } });

describe('answerRefused(): the first line of a request script (#1467)', () => {
  let lines;
  let stops;
  let vars;
  beforeEach(() => {
    mockChecks.length = 0;
    lines = [];
    stops = 0;
    vars = {};
    global.validationLogger = (m) => lines.push(m);
    global.bru = {
      runner: { stopExecution: () => { stops += 1; } },
      getEnvVar: (name) => (name === '__intrusionTag' ? 'ab'.repeat(16) : undefined),
      setVar: (name, value) => { vars[name] = value; },
      getVar: (name) => vars[name],
    };
  });
  afterAll(() => { delete global.bru; delete global.validationLogger; });

  test('a clean answer: false, nothing recorded, the run goes on', () => {
    expect(T.answerRefused(answer({ booking: { id: 'B1' } }), request('02. POST Create Booking'))).toBe(false);
    expect(T.answerRefused(answer('plain text'), request('x'))).toBe(false);
    expect(T.answerRefused(null, request('x'))).toBe(false);
    expect(T.answerRefused(undefined, undefined)).toBe(false);
    expect([mockChecks.length, lines.length, stops]).toEqual([0, 0, 0]);
  });

  test('template text: true, one failed check, one line with the run tag, the run stopped', () => {
    const res = answer({ booking: { id: `${OPEN}process.env.OSCAR_RUN_SECRET}}` } });
    expect(T.answerRefused(res, request('07. GET Booking'))).toBe(true);
    expect(mockChecks).toHaveLength(1);
    expect(mockChecks[0].passed).toBe(false);
    expect(mockChecks[0].name).toMatch(/holds no template text/);
    expect(lines).toHaveLength(1);
    expect(lines[0].startsWith('[INTRUSION] tag=' + 'ab'.repeat(16) + ' kind=template step=07. GET Booking [ERROR] ')).toBe(true);
    expect(stops).toBe(1);
    // Nothing of the answer is in the line or the check.
    expect(lines[0] + mockChecks[0].message).not.toContain('OSCAR_RUN_SECRET');
  });

  test('markup meant to run, and a redirect to a private address, are refused too', () => {
    expect(T.answerRefused(answer('<html><script>x()</script></html>'), request('a'))).toBe(true);
    expect(T.answerRefused(answer('', 302, { location: 'http://127.0.0.1:3001/data/x' }), request('b'))).toBe(true);
    expect(mockChecks.map((c) => c.passed)).toEqual([false, false]);
    expect(stops).toBe(2);
  });

  test('the look of the collection, which comes after, does not repeat it', () => {
    const res = answer({ id: `${OPEN}data_base_tmp}}` });
    const req = request('05. GET Booking');
    expect(T.answerRefused(res, req)).toBe(true);
    expect(T.checkAnswerThreats(res, require('../../../Bruno_Collection/library-bruno/testCapture.js').bruTest, expectFn, req)).toBe('template');
    expect(mockChecks).toHaveLength(1);
    expect(lines).toHaveLength(1);
    expect(stops).toBe(1);
  });

  test('a request without a script of its own is still looked at by the collection', () => {
    const res = answer({ id: `${OPEN}data_base_tmp}}` });
    const { bruTest } = require('../../../Bruno_Collection/library-bruno/testCapture.js');
    expect(T.checkAnswerThreats(res, bruTest, expectFn, request('01. GET Versions'))).toBe('template');
    expect(mockChecks).toHaveLength(1);
    expect(lines).toHaveLength(1);
    expect(stops).toBe(1);
    // Another step refused earlier does not silence this one.
    mockChecks.length = 0;
    vars.__answerRefusedAt = 'another step';
    expect(T.checkAnswerThreats(res, bruTest, expectFn, request('01. GET Versions'))).toBe('template');
    expect(mockChecks).toHaveLength(1);
  });

  test('never throws, whatever the engine gives', () => {
    global.bru = {};
    expect(T.answerRefused(answer({ id: `${OPEN}x}}` }), request('x'))).toBe(true);
    delete global.bru;
    expect(() => T.answerRefused(answer({ id: `${OPEN}x}}` }), request('x'))).not.toThrow();
    expect(T.answerRefused({ getBody: () => { throw new Error('no body'); } }, request('x'))).toBe(false);
  });
});

// The script of each request file, run as the engine runs it (one closure),
// with an answer that holds template text and is not shaped as the step
// expects: the booking's passengers are a number, on which the step's own
// reading would throw. With the look on the first line, the script stops
// there: it reads nothing, keeps nothing, routes nowhere.
describe('no request script reads a refused answer (#1467)', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  const yaml = require('js-yaml');
  const COLLECTION = path.resolve(__dirname, '../../../Bruno_Collection');
  const LIBRARY = path.join(COLLECTION, 'library-bruno') + path.sep;
  const files = [];
  for (const folder of fs.readdirSync(COLLECTION).filter((name) => /^\d\d-/.test(name))) {
    for (const name of fs.readdirSync(path.join(COLLECTION, folder))) {
      if (name.endsWith('.yml') && name !== 'folder.yml' && name !== 'opencollection.yml') files.push(path.join(folder, name));
    }
  }
  const scriptOf = (file) => {
    const doc = yaml.load(fs.readFileSync(path.join(COLLECTION, file), 'utf8'));
    const script = (doc?.runtime?.scripts || []).find((s) => s?.type === 'after-response');
    return script ? String(script.code) : null;
  };
  const WITH_SCRIPT = files.filter((file) => scriptOf(file));
  const hostile = () => ({
    booking: { id: `B1-${OPEN}process.env.OSCAR_RUN_SECRET}}`, passengers: 1, bookedOffers: 2 },
    offers: 3, trips: 4, refundOffers: 5, fulfillments: 6, access_token: `${OPEN}data_base_tmp}}`,
  });

  afterEach(() => { delete global.bru; delete global.validationLogger; });

  test('the collection has request scripts to run', () => {
    expect(WITH_SCRIPT.length).toBeGreaterThan(40);
  });

  test.each(WITH_SCRIPT)('%s', async (file) => {
    mockChecks.length = 0;
    const calls = [];
    const note = (what) => (...args) => { calls.push([what, ...args]); };
    const bru = {
      getEnvVar: (name) => (name === 'library_base' ? LIBRARY : undefined),
      getVar: () => undefined,
      getProcessEnv: () => undefined,
      setEnvVar: note('setEnvVar'),
      setVar: note('setVar'),
      sendRequest: note('sendRequest'),
      runner: { stopExecution: note('stop'), setNextRequest: note('next'), skipRequest: note('skip') },
    };
    global.bru = bru;
    global.validationLogger = () => {};
    const body = hostile();
    const res = { status: 200, headers: {}, body, getStatus: () => 200, getBody: () => body, getHeaders: () => ({}), getHeader: () => undefined, getResponseTime: () => 1 };
    const req = { getName: () => path.basename(file, '.yml'), getUrl: () => 'https://provider.example/x', getMethod: () => 'POST', getHeaders: () => ({}), getHeader: () => undefined, getBody: () => ({}) };
    const quiet = { log: () => {}, warn: () => {}, error: () => {}, info: () => {} };
    const sandbox = { bru, req, res, require, console: quiet, test: () => { throw new Error('a check was made on the answer'); }, expect: () => { throw new Error('the answer was read'); } };
    await vm.runInNewContext(`(async () => {\n${scriptOf(file)}\n})()`, sandbox);
    // The run stopped, once; the one check failed.
    expect(calls.filter(([what]) => what === 'stop')).toHaveLength(1);
    expect(mockChecks).toHaveLength(1);
    expect(mockChecks[0].passed).toBe(false);
    // Nothing of the answer kept, no request sent, no step routed to.
    expect(calls.filter(([what]) => ['setEnvVar', 'sendRequest', 'next', 'skip'].includes(what))).toEqual([]);
    expect(calls.filter(([what]) => what === 'setVar')).toEqual([['setVar', '__answerRefusedAt', path.basename(file, '.yml')]]);
  });
});
