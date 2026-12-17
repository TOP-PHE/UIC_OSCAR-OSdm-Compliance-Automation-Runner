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
    expect(T.answerRefused(answer('"a JSON string of plain words"', 200, { link: '<https://provider.example/b?page=2>; rel="next"' }), request('x'))).toBe(false);
    expect(T.answerRefused(null, request('x'))).toBe(false);
    expect(T.answerRefused(undefined, undefined)).toBe(false);
    expect([mockChecks.length, lines.length, stops]).toEqual([0, 0, 0]);
  });

  // #1560: the body as a script reads it, and the headers.
  const LOOK_CHECK = '[OSDM] The answer holds no template text ("{' + '{")';
  const IN_BODY = 'The answer holds "{' + '{", which the test engine would fill in with its own variables in the next requests.';
  const IN_HEADER = 'A header of the answer holds "{' + '{", which the test engine would fill in with its own variables where the header is used.';
  const NOT_READ = 'The answer could not be read, so nothing shows that it holds no template text.';

  test.each([
    ['template text in the body', { status: 200, headers: {}, data: { id: `${OPEN}a}}` } }, IN_BODY],
    ['template text in a header', { status: 200, headers: { etag: `${OPEN}a}}` }, data: {} }, IN_HEADER],
    ['an answer that cannot be read', { status: 200, headers: {}, get data() { throw new Error('no data'); } }, NOT_READ],
  ])('the answer to a script request, %s: the same check, in the same words', (_what, sent, message) => {
    expect(T.stopOnScriptAnswer(sent, '/zones?embed=ALL')).toEqual(expect.objectContaining({ kind: 'template' }));
    expect(mockChecks).toEqual([{ passed: false, name: LOOK_CHECK, message: `${message} The run stops here.` }]);
    expect(lines).toEqual([expect.stringMatching(/ kind=template step=script request \/zones \[ERROR\] /)]);
    expect(stops).toBe(1);
  });

  test('markup and a private redirect in the answer to a script request: their own checks', () => {
    T.stopOnScriptAnswer({ status: 200, headers: {}, data: { note: '<script>x()</script>' } }, '/zones');
    T.stopOnScriptAnswer({ status: 302, headers: { location: 'http://127.0.0.1/' }, data: '' }, '/zones');
    expect(mockChecks).toEqual([
      { passed: false, name: '[OSDM] The answer holds no markup meant to run in a browser', message: expect.stringContaining('a script element') },
      { passed: false, name: expect.stringContaining('redirect'), message: expect.stringContaining('The run stops here.') },
    ]);
  });

  test.each([
    ['a text that decodes to template text', answer(`{"id":"${'\\u007b'.repeat(2)}data_base_tmp}}"}`), 'the answer holds template text', IN_BODY],
    ['template text in a header', answer({ id: 'B1' }, 200, { 'content-type': `application/json; x=${OPEN}process.env.OSCAR_RUN_SECRET}}` }), 'a header of the answer holds template text', IN_HEADER],
    ['a body that cannot be read', { getStatus: () => 200, getHeaders: () => ({}), getBody: () => { throw new Error('no body'); } }, 'the answer could not be read', NOT_READ],
    ['headers that cannot be read', { getStatus: () => 200, getHeaders: () => { throw new Error('no headers'); }, getBody: () => ({}) }, 'the answer could not be read', NOT_READ],
    ['a value of the body that cannot be read', answer({ booking: { get id() { throw new Error('no id'); } } }), 'the answer could not be read', NOT_READ],
  ])('%s: true, one failed check, one line, the run stopped', (_what, res, said, message) => {
    expect(T.answerRefused(res, request('07. GET Booking'))).toBe(true);
    expect(mockChecks).toEqual([{ passed: false, name: LOOK_CHECK, message: `${message} The run stops here.` }]);
    expect(lines).toEqual([`[INTRUSION] tag=${'ab'.repeat(16)} kind=template step=07. GET Booking [ERROR] ${said}; the run stops here.`]);
    expect(stops).toBe(1);
    expect(vars.__answerRefusedAt).toBe('07. GET Booking');
    expect(lines[0] + mockChecks[0].message).not.toContain('OSCAR_RUN_SECRET');
    // The look of the collection, which comes after, does not repeat it.
    expect(T.checkAnswerThreats(res, require('../../../Bruno_Collection/library-bruno/testCapture.js').bruTest, expectFn, request('07. GET Booking'))).toBe('template');
    expect([mockChecks.length, lines.length, stops]).toEqual([1, 1, 1]);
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
    // #1560: an answer that cannot be read is refused, whatever the engine gives.
    expect(T.answerRefused({ getBody: () => { throw new Error('no body'); } }, request('x'))).toBe(true);
    expect(T.answerRefused({ get status() { throw new Error('no status'); } }, { getName: () => { throw new Error('no name'); } })).toBe(true);
    expect(T.checkAnswerThreats({ get headers() { throw new Error('no headers'); } }, () => { throw new Error('no check'); }, expectFn, null)).toBe('template');
    expect(T.stopOnScriptAnswer({ get data() { throw new Error('no data'); } }, '/x')).toEqual(expect.objectContaining({ kind: 'template' }));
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

// #1560: the collection's own after-response goes on after its look. Its
// script, up to the checks it makes of the answer itself, is run here as the
// engine runs it, on an answer the look refuses and on one it does not.
describe('the collection quotes nothing of a refused answer (#1560)', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  const yaml = require('js-yaml');
  const { chaiExpect } = require('../helpers/bruno-chai.js');
  const COLLECTION = path.resolve(__dirname, '../../../Bruno_Collection');
  const LIBRARY = path.join(COLLECTION, 'library-bruno') + path.sep;
  const script = String(yaml.load(fs.readFileSync(path.join(COLLECTION, 'opencollection.yml'), 'utf8'))
    .request.scripts.find((entry) => entry.type === 'after-response').code);
  const END = '// ── #736';
  const ownChecks = script.slice(0, script.indexOf(END));

  let printed;
  let stops;
  const run = (res, name) => {
    printed = [];
    stops = 0;
    mockChecks.length = 0;
    const vars = {};
    const bru = {
      getEnvVar: (key) => (key === 'library_base' ? LIBRARY : undefined),
      getVar: (key) => vars[key],
      setVar: (key, value) => { vars[key] = value; },
      runner: { stopExecution: () => { stops += 1; } },
    };
    global.bru = bru;
    global.validationLogger = (line) => printed.push(line);
    const print = (...parts) => printed.push(parts.join(' '));
    const req = { getName: () => name, getUrl: () => 'https://provider.example/gamma/bookings/1' };
    vm.runInNewContext(`(() => {\n${ownChecks}\n})()`, { bru, res, req, require, expect: chaiExpect, console: { log: print, warn: print, error: print } });
    return { checks: mockChecks.map((check) => ({ ...check })), printed: printed.join('\n') };
  };
  const answerOf = (status, headers, body) => ({ status, headers, body, getStatus: () => status, getHeaders: () => headers, getBody: () => body });
  const HELD = `text/html; x=${OPEN}process.env.OSCAR_RUN_SECRET}}`;
  const H1 = '[OSDM] Content-Type is JSON';
  const H2 = (status) => `[OSDM] Error body (${status}) is a valid RFC 9457 Problem object`;
  const LOOK = '[OSDM] The answer holds no template text ("{' + '{")';

  afterEach(() => { delete global.bru; delete global.validationLogger; });

  test('the part of the script that is run ends where its own checks of the answer end', () => {
    expect(script.indexOf(END)).toBeGreaterThan(script.indexOf('// H2: RFC 9457'));
    expect(script.indexOf('// H2: RFC 9457')).toBeGreaterThan(script.indexOf('// H1: Content-Type is JSON'));
    expect(script.indexOf('// H1: Content-Type is JSON')).toBeGreaterThan(script.indexOf('checkAnswerThreats(res'));
  });

  test('an answer that is not refused: the checks are made and say what they met, as before', () => {
    const html = run(answerOf(200, { 'content-type': 'text/html; charset=utf-8' }, 'plain text'), '07. GET Booking');
    expect(html.checks).toEqual([{ name: H1, passed: false, message: 'Expected a JSON media type (application/json or application/...+json), got: \'text/html; charset=utf-8\'' }]);
    const json = run(answerOf(200, { 'Content-Type': 'application/vnd.uic.osdm+json;version=3.8.0' }, { id: 'B1' }), '07. GET Booking');
    expect(json.checks).toEqual([{ name: H1, passed: true }]);
    // The error body is checked when the engine hands it as a text that is the JSON of an object.
    const problem = run(answerOf(400, { 'content-type': 'application/problem+json' }, JSON.stringify({ status: 'four hundred', title: 'Bad request' })), '02. POST Create Booking');
    expect(problem.checks).toEqual([{ name: H1, passed: true }, { name: H2(400), passed: false, message: 'expected "four hundred" to be a number' }]);
    const skipped = run(answerOf(404, { 'content-type': 'text/html' }, 'Not found'), '04. GET Passenger');
    expect(skipped.checks).toEqual([]);
    expect(skipped.printed).toContain('[WARNING] HTTP 404 body is not JSON (Content-Type \'text/html\'). The request is optional');
    expect(stops).toBe(0);
  });

  test('template text in the header a check quotes: the check is made, the header is not quoted', () => {
    const { checks, printed: lines } = run(answerOf(200, { 'content-type': HELD }, { id: 'B1' }), '07. GET Booking');
    expect(checks).toEqual([
      { name: LOOK, passed: false, message: expect.stringContaining('A header of the answer holds') },
      { name: H1, passed: false, message: 'Expected a JSON media type (application/json or application/...+json), got: not quoted: the answer is refused' },
    ]);
    expect(stops).toBe(1);
    for (const text of [JSON.stringify(checks), lines]) {
      expect(text).not.toContain('OSCAR_RUN_SECRET');
      expect(text).not.toContain('process.env');
    }
  });

  test('the same on an optional request answered as not implemented: the line does not quote the header', () => {
    const { checks, printed: lines } = run(answerOf(404, { 'content-type': HELD }, 'Not found'), '04. GET Passenger');
    expect(checks).toEqual([{ name: LOOK, passed: false, message: expect.any(String) }]);
    expect(lines).toContain('[WARNING] HTTP 404 body is not JSON (Content-Type not quoted: the answer is refused). The request is optional');
    expect(lines).not.toContain('OSCAR_RUN_SECRET');
    expect(lines).not.toContain('process.env');
  });

  test('a refused error answer: its body is not checked, so no check quotes a value of it', () => {
    const body = JSON.stringify({ status: `${OPEN}process.env.OSCAR_RUN_SECRET}}`, title: '' });
    const { checks, printed: lines } = run(answerOf(400, { 'content-type': 'application/problem+json' }, body), '02. POST Create Booking');
    expect(checks).toEqual([{ name: LOOK, passed: false, message: expect.any(String) }, { name: H1, passed: true }]);
    expect(stops).toBe(1);
    for (const text of [JSON.stringify(checks), lines]) expect(text).not.toContain('OSCAR_RUN_SECRET');
  });

  test('an answer that could not be looked at counts as refused', () => {
    const res = answerOf(400, { 'content-type': 'text/html' }, JSON.stringify({ status: 'four hundred' }));
    res.getBody = () => { throw new Error('no body'); };
    const { checks } = run(res, '02. POST Create Booking');
    expect(checks.map((check) => check.name)).toEqual([LOOK, H1]);
    expect(checks[1].message).toContain('got: not quoted: the answer is refused');
    // The script starts from "refused", and only a look that found nothing says otherwise.
    expect(ownChecks).toContain('let _answerRefused = true;');
    expect(ownChecks.split('_answerRefused = ')).toHaveLength(3);
    expect(ownChecks).toContain('checkAnswerThreats(res, _tplTest, expect, req) !== \'\';');
    expect(ownChecks).not.toContain('\'${_ct}\'`)');
  });
});

// #1560: the parameter check sends its probes from its own script; each
// answer gets the look before anything of it is read.
describe('the parameter check looks at the answer to each probe (#1560)', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  const yaml = require('js-yaml');
  const { chaiExpect } = require('../helpers/bruno-chai.js');
  const COLLECTION = path.resolve(__dirname, '../../../Bruno_Collection');
  const LIBRARY = path.join(COLLECTION, 'library-bruno') + path.sep;
  const FILE = path.join('02-Common Requests', 'Post Offer-Req param chk.yml');
  const script = String(yaml.load(fs.readFileSync(path.join(COLLECTION, FILE), 'utf8')).runtime.scripts.find((entry) => entry.type === 'after-response').code);

  // The script as the engine runs it, with the answers its probes get in turn.
  const run = async (answers) => {
    mockChecks.length = 0;
    const calls = [];
    const lines = [];
    // #1624: the subscription key and a dedicated header, which every probe carries.
    const env = { library_base: LIBRARY, loggingType: 'DEBUG', access_token: 'tok-1', requestor: 'req-1', osdmVersion: '3.8', 'Ocp-Apim-Subscription-Key': 'key-1', __extraHeaders: JSON.stringify([{ name: 'X-Partner', value: 'p-' + OPEN + 'requestor}}' }]), OfferCollectionRequest: JSON.stringify({ tripSpecifications: [], anonymousPassengerSpecifications: [] }) };
    const vars = {};
    let sent = 0;
    const bru = {
      getEnvVar: (name) => env[name],
      setEnvVar: (name, value) => { calls.push(['setEnvVar', name, value]); },
      getVar: (name) => vars[name],
      setVar: (name, value) => { vars[name] = value; },
      getProcessEnv: () => undefined,
      sendRequest: (options, callback) => {
        const next = answers[Math.min(sent, answers.length - 1)];
        sent += 1;
        calls.push(['sendRequest', options.url, options]);
        callback(next.error || null, next.error ? undefined : next);
      },
      runner: { stopExecution: () => { calls.push(['stop']); } },
    };
    global.bru = bru;
    // The script logs through the library's own logger, which prints: what it prints is kept.
    require(LIBRARY + 'displays.js');
    global.validationLogger = (line) => lines.push(line);
    const printing = jest.spyOn(console, 'log').mockImplementation((...parts) => { lines.push(parts.join(' ')); });
    const res = { status: 200, headers: {}, body: { offers: [] }, getStatus: () => 200, getBody: () => ({ offers: [] }), getHeaders: () => ({}) };
    const req = { getName: () => 'POST Offer-Req param chk', getUrl: () => 'https://provider.example/gamma/offers', getMethod: () => 'POST', getHeaders: () => ({ getAll: () => [{ key: 'Accept', value: 'application/json' }, { key: 'Authorization', value: `Bearer ${OPEN}access_token}}` }, { key: 'Requestor', value: `${OPEN}requestor}}` }] }) };
    const quiet = { log: () => {}, warn: () => {}, error: () => {}, info: () => {} };
    vm.runInNewContext(`(async () => {\n${script}\n})()`, { bru, req, res, require, console: quiet, expect: chaiExpect, test: () => {} });
    // The probes are sent from a function the script does not wait for.
    for (let turn = 0; turn < 200; turn++) await new Promise((resolve) => { setImmediate(resolve); });
    printing.mockRestore();
    return { calls, lines, sent, checks: mockChecks.map((check) => ({ ...check })) };
  };
  // What the script keeps of its probes (the trace of each request is the run's own).
  const kept = (calls) => calls.filter(([what, name]) => what === 'setEnvVar' && name === 'offerReqParamChkResults');
  const others = (calls) => calls.filter(([what, name]) => what === 'setEnvVar' && name !== 'offerReqParamChkResults' && name !== '__traceUuid');
  const stopped = (calls) => calls.filter(([what]) => what === 'stop').length;

  afterEach(() => { delete global.bru; delete global.validationLogger; });

  test('answers that hold nothing: every probe is sent and the results are kept, as before', async () => {
    const problem = { status: 400, headers: { 'content-type': 'application/problem+json' }, data: JSON.stringify({ problems: [{ code: 'X', title: 'requestedOfferParts not supported', detail: 'd' }] }) };
    const { calls, sent, checks, lines } = await run([{ status: 200, headers: {}, data: { offers: [] } }, problem]);
    expect(sent).toBe(18);
    expect(stopped(calls)).toBe(0);
    expect(kept(calls)).toHaveLength(1);
    expect(others(calls)).toEqual([]);
    const results = JSON.parse(kept(calls)[0][2]);
    expect(results).toHaveLength(18);
    expect(results[0]).toEqual({ parameter: 'offerSearchCriteria.requestedOfferParts', status: 200, classification: 'SUPPORTED', transportError: null, problems: [] });
    expect(results[1].problems).toEqual([{ code: 'X', title: 'requestedOfferParts not supported', detail: 'd' }]);
    expect(checks.filter((check) => !check.passed)).toEqual([]);
    expect(lines.some((line) => line.startsWith('[INTRUSION]'))).toBe(false);
    expect(lines.filter((line) => line.includes('sendRequest got status'))).toHaveLength(18);
  });

  test.each([
    ['template text in a problem of the answer', { status: 400, headers: {}, data: { problems: [{ code: 'X', title: `${OPEN}process.env.OSCAR_RUN_SECRET}}`, detail: 'd' }] } }],
    ['a text that decodes to template text', { status: 400, headers: {}, data: `{"problems":[{"code":"X","title":"${'\\u007b'.repeat(2)}process.env.OSCAR_RUN_SECRET}}"}]}` }],
    ['template text in a header', { status: 200, headers: { 'x-request-id': `${OPEN}process.env.OSCAR_RUN_SECRET}}` }, data: { offers: [] } }],
    ['markup meant to run in a browser', { status: 400, headers: {}, data: { problems: [{ title: '<img src=x onerror=alert(1)>' }] } }],
  ])('%s: the run stops, no other probe is sent, nothing of the answer is kept', async (_what, hostile) => {
    const first = await run([hostile]);
    expect(first.sent).toBe(1);
    expect(stopped(first.calls)).toBe(1);
    expect(kept(first.calls)).toEqual([]);
    expect(others(first.calls)).toEqual([]);
    expect(first.lines.filter((line) => line.startsWith('[INTRUSION]'))).toEqual([expect.stringMatching(/^\[INTRUSION\] kind=(template|script) step=script request \/offers \(parameter check\) \[ERROR\] /)]);
    expect(first.checks.filter((check) => !check.passed)).toHaveLength(1);
    expect(JSON.stringify([first.calls, first.lines, first.checks])).not.toContain('OSCAR_RUN_SECRET');
    // Nothing of the refused answer is read after the look: not its status either.
    expect(first.lines.filter((line) => line.includes('sendRequest got status'))).toEqual([]);
    // The same after probes that went through: theirs are not kept either, the run is over.
    const third = await run([{ status: 200, headers: {}, data: { offers: [] } }, { status: 200, headers: {}, data: { offers: [] } }, hostile]);
    expect(third.sent).toBe(3);
    expect(stopped(third.calls)).toBe(1);
    expect(kept(third.calls)).toEqual([]);
  });

  test('each probe is sent with the headers of the request files\' requests (#1624), as the engine reads them, a trace of its own and its body (#1614)', async () => {
    const { calls, sent } = await run([{ status: 200, headers: {}, data: { offers: [] } }]);
    const probes = calls.filter(([what]) => what === 'sendRequest').map(([, , options]) => options);
    expect(sent).toBe(18);
    expect(probes).toHaveLength(18);
    for (const options of probes) {
      expect(Object.keys(options).sort((a, b) => a.localeCompare(b))).toEqual(['data', 'headers', 'maxRedirects', 'method', 'proxy', 'url']);
      expect(Array.isArray(options.headers)).toBe(false);
      expect(options.headers).toEqual({
        'Content-Type': 'application/json;version=3.8', Accept: 'application/json', Authorization: 'Bearer tok-1', Requestor: 'req-1',
        'Ocp-Apim-Subscription-Key': 'key-1', 'X-Partner': 'p-req-1',
        traceparent: expect.stringMatching(/^00-[0-9a-f]{32}-[0-9a-f]{16}-0[01]$/),
      });
      expect(options.data).toEqual(expect.objectContaining({ tripSpecifications: [], anonymousPassengerSpecifications: [] }));
    }
    // Each probe a traceparent of its own.
    expect(new Set(probes.map((options) => options.headers.traceparent)).size).toBe(18);
  });

  test('a probe that could not be sent is still a transport error, not a refused answer', async () => {
    const { calls, sent } = await run([{ error: new Error('connect ECONNREFUSED') }]);
    expect(sent).toBe(18);
    expect(stopped(calls)).toBe(0);
    expect(JSON.parse(kept(calls)[0][2])[0]).toEqual(expect.objectContaining({ classification: 'TRANSPORT_ERROR', transportError: 'connect ECONNREFUSED' }));
  });
});
