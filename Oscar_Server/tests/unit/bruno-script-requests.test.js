// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * bruno-script-requests.test.js — #1614: a request a script sends itself
 * (bru.sendRequest) names its options as the engine reads them: `headers`, a
 * name → value object, and `data` for the body. The options are written at
 * the call, where this test reads them.
 */

const fs = require('node:fs');
const path = require('node:path');

const COLLECTION = path.join(__dirname, '../../../Bruno_Collection');
const CALL = 'bru.sendRequest(';
// The options the engine reads, of those the collection uses.
const READ_BY_THE_ENGINE = ['url', 'method', 'headers', 'data', 'proxy', 'maxRedirects', 'timeout'];

const scripts = [];
(function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!['node_modules', 'data_base', 'json_validator'].includes(entry.name)) walk(file);
    } else if (/\.(js|yml|bru)$/.test(entry.name)) scripts.push(file);
  }
})(COLLECTION);
const nameOf = (file) => path.relative(COLLECTION, file).split(path.sep).join('/');

const OPENS = { '(': ')', '[': ']', '{': '}' };
const STRUCTURE = new Set(['(', ')', '[', ']', '{', '}', ',', ':', '/', '*', '\'', '"', '`']);

/**
 * The text of a call from its "(" to the ")" that closes it, comments
 * blanked and what a string holds kept but for the characters that would
 * read as structure. Null when the call does not close.
 */
function callText(text, from) {
  let out = '';
  const closers = [];
  // What is being read: code, a comment, or a string by its quote. A template
  // literal's `${` goes back to code until its own "}".
  let mode = 'code';
  const templates = [];
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    const next = text[i + 1];
    if (mode === 'line') {
      if (c === '\n') { mode = 'code'; out += c; } else out += ' ';
    } else if (mode === 'block') {
      if (c === '*' && next === '/') { mode = 'code'; out += '  '; i++; } else out += c === '\n' ? c : ' ';
    } else if (mode !== 'code') {
      if (c === '\\') { out += '  '; i++; }
      else if (c === mode) { mode = 'code'; out += c; }
      else if (mode === '`' && c === '$' && next === '{') { templates.push(closers.length); closers.push('}'); mode = 'code'; out += '  '; i++; }
      else out += STRUCTURE.has(c) ? ' ' : c;
    } else if (c === '/' && next === '/') { mode = 'line'; out += '  '; i++;
    } else if (c === '/' && next === '*') { mode = 'block'; out += '  '; i++;
    } else if (c === '\'' || c === '"' || c === '`') { mode = c; out += c;
    } else if (OPENS[c]) { closers.push(OPENS[c]); out += c;
    } else if (c === closers[closers.length - 1]) {
      closers.pop();
      if (templates[templates.length - 1] === closers.length) { templates.pop(); mode = '`'; out += ' '; } else out += c;
      if (closers.length === 0) return out;
    } else out += c;
  }
  return null;
}

// The parts of a text between the commas that are in no bracket of it.
function partsOf(text) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (OPENS[text[i]]) depth++;
    else if (text[i] === ')' || text[i] === ']' || text[i] === '}') depth--;
    else if (text[i] === ',' && depth === 0) { parts.push(text.slice(start, i)); start = i + 1; }
  }
  parts.push(text.slice(start));
  return parts.map((part) => part.trim()).filter(Boolean);
}

// A part of an object literal as [name, value]: `name: value`, or a name alone.
function memberOf(part) {
  let depth = 0;
  for (let i = 0; i < part.length; i++) {
    if (OPENS[part[i]]) depth++;
    else if (part[i] === ')' || part[i] === ']' || part[i] === '}') depth--;
    else if (part[i] === ':' && depth === 0) return [part.slice(0, i).trim().replace(/^['"`]|['"`]$/g, ''), part.slice(i + 1).trim()];
  }
  return [part, part];
}

// The object literals a text holds, those inside another left to it.
function literalsOf(text) {
  const literals = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '{') { if (depth === 0) start = i; depth++; }
    else if (text[i] === '}') { depth--; if (depth === 0) literals.push(text.slice(start + 1, i)); }
  }
  return literals;
}

// The members of an object literal as [name, value]. A spread of object
// literals (`...(cond ? { data } : {})`) gives the members of each; any other
// spread is a member under its own text, which is no name the engine reads.
function membersOf(literal) {
  return partsOf(literal).flatMap((part) => {
    if (!part.startsWith('...')) return [memberOf(part)];
    const literals = literalsOf(part);
    return literals.length > 0 ? literals.flatMap(membersOf) : [[part, part]];
  });
}

/** The options of every script request of a text: { options: [[name, value]…] } or { unread: why }. */
function requestsOf(text) {
  const found = [];
  for (let at = text.indexOf(CALL); at !== -1; at = text.indexOf(CALL, at + 1)) {
    const call = callText(text, at + CALL.length - 1);
    const first = call ? partsOf(call.slice(1, -1))[0] || '' : '';
    if (first.startsWith('{') && first.endsWith('}')) found.push({ options: membersOf(first.slice(1, -1)) });
    else found.push({ unread: call ? `its first argument is not written at the call: ${first.slice(0, 40)}` : 'the call does not close' });
  }
  return found;
}

const all = scripts.flatMap((file) => requestsOf(fs.readFileSync(file, 'utf8')).map((request) => ({ file: nameOf(file), ...request })));

describe('the options of a script request are read where it is written', () => {
  test('what the reader gives for the forms a call takes', () => {
    const read = (source) => requestsOf(source).map((request) => request.unread || request.options.map(([name]) => name));
    expect(read('bru.sendRequest({ url: a, method: "GET", headers: h(x, { b: 1 }), data }, function (err, res) { done({ body: 1 }); });'))
      .toEqual([['url', 'method', 'headers', 'data']]);
    expect(read('bru.sendRequest(\n  { url, \'header\': [1, 2], "body": { mode: "raw" } },\n  cb);')).toEqual([['url', 'header', 'body']]);
    // A comment, a string or a template with braces, commas, colons or quotes in it is no structure.
    expect(read('bru.sendRequest({\n  // the sale\'s trace, body: none\n  url: `${base}/a{b}:c,${f({ header: 1 })}`,\n  /* header: x */ headers: { "a,b": "c:d}" },\n}, cb)'))
      .toEqual([['url', 'headers']]);
    // A spread of object literals gives their members; any other spread stays as it is written.
    expect(read('bru.sendRequest({ url, ...(post ? { data: JSON.stringify({ a: 1 }), body } : {}) }, cb)')).toEqual([['url', 'data', 'body']]);
    expect(read('bru.sendRequest({ ...rest, url }, cb)')).toEqual([['...rest', 'url']]);
    expect(read('bru.sendRequest(options, cb)')).toEqual(['its first argument is not written at the call: options']);
    expect(read('bru.sendRequest({ url: a')).toEqual(['the call does not close']);
    expect(read('const send = bru.sendRequest; x.sendRequest({ header: 1 })')).toEqual([]);
  });

  test('the collection\'s script requests are found: in the library and in a request file', () => {
    const count = (name) => all.filter((request) => request.file === name).length;
    expect(all.length).toBeGreaterThanOrEqual(12);
    expect(count('library-bruno/offers.js')).toBeGreaterThanOrEqual(3);
    expect(count('library-bruno/auth.js')).toBeGreaterThanOrEqual(2);
    expect(count('library-bruno/osdmPost.js')).toBe(1);
    expect(count('02-Common Requests/Post Offer-Req param chk.yml')).toBe(1);
    // Every mention of the engine's function in code is a call this test reads.
    for (const file of scripts) {
      const text = fs.readFileSync(file, 'utf8');
      const calls = text.split(CALL).length - 1;
      const aliases = (text.match(/=\s*bru\.sendRequest\b(?!\()|bru\[\s*['"`]sendRequest/g) || []).length;
      expect([nameOf(file), aliases]).toEqual([nameOf(file), 0]);
      expect(requestsOf(text)).toHaveLength(calls);
    }
  });

  test('every script request writes its options at the call', () => {
    expect(all.filter((request) => request.unread).map((request) => `${request.file}: ${request.unread}`)).toEqual([]);
  });
});

describe('a script request names its options as the engine reads them', () => {
  const named = all.filter((request) => request.options);

  test('headers and data: never header, never body', () => {
    const other = named.flatMap((request) => request.options
      .filter(([name]) => name === 'header' || name === 'body')
      .map(([name]) => `${request.file}: ${name}`));
    expect(other).toEqual([]);
  });

  test('every option is one the engine reads, written by its name', () => {
    const other = named.flatMap((request) => request.options
      .filter(([name]) => !READ_BY_THE_ENGINE.includes(name))
      .map(([name]) => `${request.file}: ${name.slice(0, 40)}`));
    expect(other).toEqual([]);
  });

  test('every script request has a url and a method, and follows no redirect', () => {
    for (const request of named) {
      const names = request.options.map(([name]) => name);
      expect([request.file, names]).toEqual([request.file, expect.arrayContaining(['url', 'method', 'maxRedirects'])]);
      expect(request.options.find(([name]) => name === 'maxRedirects')[1]).toBe('0');
    }
  });

  test('headers are no list written at the call', () => {
    const lists = named.filter((request) => request.options.some(([name, value]) => name === 'headers' && value.startsWith('[')));
    expect(lists.map((request) => request.file)).toEqual([]);
  });
});

describe('the offer step\'s authorization check sends the request it is given', () => {
  let envStore = {};
  let sent = [];
  let stops = 0;
  let offers;

  beforeAll(() => {
    jest.resetModules();
    jest.doMock('../../../Bruno_Collection/library-bruno/displays.js', () => ({ validationLogger: () => {}, logStepStart: () => {} }));
    jest.doMock('../../../Bruno_Collection/library-bruno/testCapture.js', () => ({ bruTest: () => {}, expectTypeOrNull: () => {}, expectScale: () => {} }));
    jest.doMock('../../../Bruno_Collection/library-bruno/requestedInformation.js', () => ({ processRequestedInformation: () => {}, summariseRequestedInformation: () => '' }));
    global.bru = {
      getEnvVar: (k) => (Object.hasOwn(envStore, k) ? envStore[k] : undefined),
      setEnvVar: (k, v) => { envStore[k] = v; },
      deleteEnvVar: (k) => { delete envStore[k]; },
      sendRequest: (options, callback) => { sent.push({ options, callback }); },
      setVar: () => {},
      runner: { stopExecution: () => { stops += 1; } },
    };
    global.validationLogger = () => {};
    offers = require('../../../Bruno_Collection/library-bruno/offers.js');
    global.validationLogger = () => {};
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterAll(() => {
    console.log.mockRestore();
    console.error.mockRestore();
    delete global.bru;
    delete global.req;
    delete global.validationLogger;
  });

  const REQUEST = { tripSpecifications: [{ externalRef: 'T1' }], anonymousPassengerSpecifications: [{ externalRef: 'P1', type: 'PERSON' }] };
  // The request's headers as the engine gives them to a script: a name → value object, variables not filled yet.
  const HEADERS = {
    'Content-Type': 'application/json;version={{osdmVersion}}',
    Accept: 'application/json',
    Authorization: 'Bearer {{access_token}}',
    Requestor: '{{requestor}}',
  };
  const requestOf = (body, headers = { ...HEADERS }) => ({
    getName: () => '01. POST Get Offer',
    getUrl: () => '{{api_base}}/offers',
    getMethod: () => 'POST',
    getHeaders: () => headers,
    getBody: () => body,
  });

  beforeEach(() => {
    envStore = { api_base: 'https://provider.example/gamma', osdmVersion: '3.8', access_token: 'tok-1', requestor: 'req-1', OfferCollectionRequest: JSON.stringify(REQUEST) };
    sent = [];
    stops = 0;
    global.req = requestOf('{{OfferCollectionRequest}}');
  });

  test('its headers as a name → value object, with a trace, and its body as data', () => {
    offers.ensureAuthorizationOr403();
    expect(sent).toHaveLength(1);
    const { options } = sent[0];
    expect(Object.keys(options).sort((a, b) => a.localeCompare(b))).toEqual(['data', 'headers', 'maxRedirects', 'method', 'proxy', 'url']);
    expect(options.url).toBe('https://provider.example/gamma/offers');
    expect(options.method).toBe('POST');
    expect(options.maxRedirects).toBe(0);
    expect(Array.isArray(options.headers)).toBe(false);
    expect(options.headers).toEqual(expect.objectContaining({
      'Content-Type': 'application/json;version=3.8', Accept: 'application/json', Authorization: 'Bearer tok-1', Requestor: 'req-1',
      traceparent: expect.stringMatching(/^00-[0-9a-f]{32}-[0-9a-f]{16}-0[01]$/),
    }));
    expect(typeof options.data).toBe('string');
    expect(JSON.parse(options.data)).toEqual(REQUEST);
  });

  test('a header whose variable is not set is left out; the other forms of a header list are read too', () => {
    delete envStore.requestor;
    offers.ensureAuthorizationOr403();
    expect(Object.keys(sent[0].options.headers).sort((a, b) => a.localeCompare(b))).toEqual(['Accept', 'Authorization', 'Content-Type', 'traceparent']);
    envStore.requestor = 'req-1';
    const pairs = Object.entries(HEADERS).map(([key, value]) => ({ key, value }));
    for (const headers of [{ getAll: () => pairs }, { entries: () => pairs }]) {
      sent = [];
      global.req = requestOf('{{OfferCollectionRequest}}', headers);
      offers.ensureAuthorizationOr403();
      expect(sent[0].options.headers).toEqual(expect.objectContaining({ Authorization: 'Bearer tok-1', Requestor: 'req-1', Accept: 'application/json' }));
    }
  });

  test('a request without a body sends none', () => {
    global.req = requestOf(null);
    offers.ensureAuthorizationOr403();
    expect(sent).toHaveLength(1);
    expect(sent[0].options.data).toBeUndefined();
    expect(sent[0].options.headers.Authorization).toBe('Bearer tok-1');
  });

  test('only the status of its answer is read: accepted once, it is not sent again in the run', () => {
    offers.ensureAuthorizationOr403();
    sent[0].callback(new Error('connect ECONNREFUSED'));
    expect(envStore.__authPreflightOk).toBeUndefined();
    sent[0].callback(null, { status: 401, data: { problems: [] } });
    sent[0].callback(null, { status: 400, data: 'no' });
    expect(envStore.__authPreflightOk).toBeUndefined();
    sent[0].callback(null, { status: 200, data: { offers: [{ offerId: 'O1' }] } });
    expect(envStore.__authPreflightOk).toBe('true');
    expect(Object.keys(envStore).filter((name) => /offer/i.test(name))).toEqual(['OfferCollectionRequest']);
    offers.ensureAuthorizationOr403();
    expect(sent).toHaveLength(1);
  });

  test('its answer gets the look every answer gets, before its status is read', () => {
    offers.ensureAuthorizationOr403();
    sent[0].callback(null, { status: 200, headers: {}, data: { offers: [{ offerId: 'O1', summary: `${'{'.repeat(2)}a}}` }] } });
    expect(stops).toBe(1);
    expect(envStore.__authPreflightOk).toBeUndefined();
    sent[0].callback(null, { status: 200, headers: {}, data: { offers: [{ offerId: 'O1', summary: 'Flexi' }] } });
    expect(stops).toBe(1);
    expect(envStore.__authPreflightOk).toBe('true');
  });

  test('it is not sent when the run already had an answer with this token', () => {
    envStore.systemVersionCheckCompleted = 'true';
    offers.ensureAuthorizationOr403();
    expect(sent).toEqual([]);
  });
});
