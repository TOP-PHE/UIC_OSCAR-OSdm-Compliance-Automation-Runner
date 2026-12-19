// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * redact-results.test.js — #1642: a run's results file is kept with no
 * credential of the run in it. Bruno masks the header names of its own list
 * only; OSCAR masks the rest on the file's bytes, before the file is kept.
 */

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { redactResults, MAX_HEADERS_BYTES } = require('../../src/reports/redactResults');
const {
  SENSITIVE_HEADER_NAMES, REDACTED_MARKER, maskCredentialValue, maskedAlready, redactHeaders, extractStructuredResults,
} = require('../../src/reports/structureResults');

const KEY = '0123456789abcdef0123456789abcdef';
const TOKEN = 'eyJhbGciOiJIUzI1NiJ9.payload-of-the-token.signature';
const VENDOR = 'vendor-header-value-0042';
const CONTROL = String.fromCodePoint(0x1f);

const bytes = (value, space = 2) => Buffer.from(JSON.stringify(value, null, space), 'utf8');
async function redacted(value, options, space = 2) {
  const { content, places } = await redactResults(bytes(value, space), options);
  const text = content.toString('utf8');
  return { text, kept: JSON.parse(text), places };
}

// One entry of Bruno's results file, as the CLI writes it.
function entry({ url = 'https://provider.example/osdm/offers', headers = {}, data = {}, responseHeaders = {}, responseData = {} } = {}) {
  return {
    test: { filename: '02-Common Requests/01. POST Get Offer.yml' },
    request: { method: 'POST', url, headers: { Accept: 'application/json', ...headers }, data },
    response: { status: 200, statusText: 'OK', headers: { 'content-type': 'application/json', ...responseHeaders }, data: responseData, responseTime: 5 },
    testResults: [{ description: 'answers 200', status: 'pass' }],
    assertionResults: [],
  };
}
const file = (...entries) => [{ iterationIndex: 0, results: entries, summary: { totalRequests: entries.length } }];

describe('the results file as it is kept (#1642)', () => {
  test('a credential header is masked by name, in any case, as the Report Builder masks it; Bruno\'s own mask and the other headers stay', async () => {
    const { kept, places } = await redacted(file(entry({
      headers: {
        'Ocp-Apim-Subscription-Key': KEY, 'X-SUBSCRIPTION-KEY': 'subscription-key-1', requestor: 'retailer-identity-0042', 'X-Requestor': 'abc',
        Authorization: 'Bearer ********', Cookie: '********', 'Content-Type': 'application/json; version=3.8',
        traceparent: '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01',
      },
      responseHeaders: { 'set-cookie': ['session=0123456789', 'other=abcdefgh'] },
    })));
    const { headers } = kept[0].results[0].request;
    expect(headers['Ocp-Apim-Subscription-Key']).toBe('0123456789…[masked 18 chars]…cdef');
    expect(headers['X-SUBSCRIPTION-KEY']).toBe(maskCredentialValue('subscription-key-1'));
    expect(headers.requestor).toBe('ret…[masked 17 chars]…42');
    expect(headers['X-Requestor']).toBe(REDACTED_MARKER);
    expect(headers.Authorization).toBe('Bearer ********');
    expect(headers.Cookie).toBe('********');
    expect(headers['Content-Type']).toBe('application/json; version=3.8');
    expect(headers.traceparent).toBe('00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01');
    expect(kept[0].results[0].response.headers['set-cookie']).toBe(maskCredentialValue(['session=0123456789', 'other=abcdefgh']));
    // A headers object is one place.
    expect(places).toBe(2);
  });

  test('Bruno\'s list of headers is read as the Report Builder reads it: { name, value }', async () => {
    const { kept } = await redacted(file(entry({ responseHeaders: undefined })).map((it) => ({
      ...it, results: it.results.map((r) => ({ ...r, response: { ...r.response, headers: [{ name: 'Content-Type', value: 'application/json' }, { name: 'X-API-KEY', value: 'api-key-of-the-run', disabled: false }, { value: 'no name' }, 'odd'] } })),
    })));
    expect(kept[0].results[0].response.headers).toEqual([{ name: 'Content-Type', value: 'application/json' }, { name: 'X-API-KEY', value: maskCredentialValue('api-key-of-the-run'), disabled: false }, { value: 'no name' }, 'odd']);
  });

  test('a header elsewhere than in a headers object is not looked for by name; a value of the run is masked there too', async () => {
    const { kept } = await redacted(file(entry({ data: { Requestor: 'retailer-identity-0042', authorization: `Bearer ${TOKEN}` } })), { values: [TOKEN] });
    expect(kept[0].results[0].request.data).toEqual({ Requestor: 'retailer-identity-0042', authorization: `Bearer ${maskCredentialValue(TOKEN)}` });
  });

  test('every name of the Report Builder\'s list is looked for', async () => {
    const headers = Object.fromEntries([...SENSITIVE_HEADER_NAMES].map((name) => [name, `value-of-${name}`]));
    const { kept } = await redacted(file(entry({ headers })));
    for (const name of SENSITIVE_HEADER_NAMES) expect(kept[0].results[0].request.headers[name]).toBe(maskCredentialValue(`value-of-${name}`));
  });

  test('a dedicated header is masked by name, in any case; the others stay', async () => {
    const { kept } = await redacted(file(entry({ headers: { 'X-Vendor-Key': 'short', 'x-other': 'plain value' } })), { dedicatedNames: ['X-VENDOR-KEY'] });
    expect(kept[0].results[0].request.headers['X-Vendor-Key']).toBe(REDACTED_MARKER);
    expect(kept[0].results[0].request.headers['x-other']).toBe('plain value');
  });

  test('a headers object masked by name is masked by value too', async () => {
    const { text, kept } = await redacted(file(entry({ headers: { Requestor: 'abc', 'X-Echo': `seen ${KEY}` } })), { values: [KEY] });
    expect(text).not.toContain(KEY);
    expect(kept[0].results[0].request.headers).toEqual({ Accept: 'application/json', Requestor: REDACTED_MARKER, 'X-Echo': `seen ${maskCredentialValue(KEY)}` });
  });

  test('a value of the run is masked wherever it is written: a URL, a body, a body kept as text, a key, another header', async () => {
    const { text, kept } = await redacted(file(entry({
      url: `https://provider.example/osdm/offers?subscription-key=${KEY}&page=2`,
      headers: { 'X-Echo': `seen ${VENDOR} here` },
      data: { note: `token ${TOKEN}`, [TOKEN]: 'a key', inner: JSON.stringify({ token: TOKEN, list: [KEY] }) },
      responseData: { deep: [{ deeper: [`${KEY}${KEY}`] }] },
    })), { values: [KEY, TOKEN, VENDOR] });
    for (const value of [KEY, TOKEN, VENDOR]) expect(text).not.toContain(value);
    const { request, response } = kept[0].results[0];
    expect(request.url).toBe(`https://provider.example/osdm/offers?subscription-key=${maskCredentialValue(KEY)}&page=2`);
    expect(request.headers['X-Echo']).toBe(`seen ${maskCredentialValue(VENDOR)} here`);
    expect(request.data.note).toBe(`token ${maskCredentialValue(TOKEN)}`);
    expect(request.data[maskCredentialValue(TOKEN)]).toBe('a key');
    expect(JSON.parse(request.data.inner)).toEqual({ token: maskCredentialValue(TOKEN), list: [maskCredentialValue(KEY)] });
    expect(response.data.deep[0].deeper[0]).toBe(`${maskCredentialValue(KEY)}${maskCredentialValue(KEY)}`);
  });

  test('a value is found as a URL writes it, and as JSON writes it; one JSON writes with escapes is replaced by the marker', async () => {
    const odd = 'pa"ss\\word & key=1/2';
    const { text, kept } = await redacted(file(entry({
      url: `https://provider.example/osdm/offers?key=${encodeURIComponent(odd)}`,
      data: { plain: `<${odd}>`, inner: JSON.stringify({ secret: odd }) },
    })), { values: [odd] });
    expect(text).not.toContain(encodeURIComponent(odd));
    expect(text).not.toContain(JSON.stringify(odd).slice(1, -1));
    const { request } = kept[0].results[0];
    expect(request.url).toBe(`https://provider.example/osdm/offers?key=${REDACTED_MARKER}`);
    expect(request.data.plain).toBe(`<${REDACTED_MARKER}>`);
    expect(JSON.parse(request.data.inner)).toEqual({ secret: REDACTED_MARKER });
  });

  test('a place inside an escape sequence is not the value; the same value after the sequence is', async () => {
    const value = 'n1234567abc';
    const hex = '001fabcdefgh';
    const { kept, places } = await redacted(file(entry({
      data: { newline: '\n1234567abc', control: `${CONTROL}abcdefgh`, after: `\n${value}`, afterControl: `${CONTROL}${hex}` },
    })), { values: [value, hex] });
    const { data } = kept[0].results[0].request;
    expect(data.newline).toBe('\n1234567abc');
    expect(data.control).toBe(`${CONTROL}abcdefgh`);
    expect(data.after).toBe(`\n${maskCredentialValue(value)}`);
    expect(data.afterControl).toBe(`${CONTROL}${maskCredentialValue(hex)}`);
    expect(places).toBe(2);
  });

  test('a value made of a number\'s characters is found in a number too: its digits become 9', async () => {
    const { text, kept } = await redacted(file(entry({ responseData: { pin: 1234567890123, text: 'pin 12345678', small: 1234567 } })), { values: ['12345678'] }, 0);
    expect(text).not.toContain('12345678');
    expect(kept[0].results[0].response.data).toEqual({ pin: 9999999990123, text: `pin ${maskCredentialValue('12345678')}`, small: 1234567 });
  });

  test('two values that overlap are masked as one; a value inside another is masked with it', async () => {
    const { kept } = await redacted(file(entry({ data: { both: 'x abcdefghijklmnopqr y', inside: 'x 0123456789abcdefghij y' } })),
      { values: ['abcdefghijkl', 'ghijklmnopqr', '0123456789abcdefghij', '3456789abc'] });
    expect(kept[0].results[0].request.data).toEqual({ both: `x ${REDACTED_MARKER} y`, inside: `x ${maskCredentialValue('0123456789abcdefghij')} y` });
  });

  test('a value of fewer than 8 characters is not looked for', async () => {
    const { kept, places } = await redacted(file(entry({ data: { note: 'abc1234 and abc1234' } })), { values: ['abc1234', '', null, 42] });
    expect(kept[0].results[0].request.data.note).toBe('abc1234 and abc1234');
    expect(places).toBe(0);
  });

  test('nothing to mask: the very buffer is given back', async () => {
    const buf = bytes(file(entry({ headers: { Authorization: 'Bearer ********' } })));
    const result = await redactResults(buf, { values: [KEY] });
    expect(result.content).toBe(buf);
    expect(result.places).toBe(0);
  });

  test('a file masked twice is the file masked once', async () => {
    const buf = bytes(file(entry({ url: `https://p.example/?k=${KEY}`, headers: { 'Ocp-Apim-Subscription-Key': KEY, Requestor: 'abc' }, data: { t: TOKEN } })));
    const once = (await redactResults(buf, { values: [KEY, TOKEN] })).content;
    const twice = await redactResults(once, { values: [KEY, TOKEN] });
    expect(twice.places).toBe(0);
    expect(twice.content.equals(once)).toBe(true);
  });

  test('a header with nothing to hide stays: empty, null, an object, a number of fewer than 8 digits is hidden', async () => {
    const { kept } = await redacted(file(entry({ headers: { Requestor: '', 'X-Api-Key': null, ApiKey: { nested: 'value' }, 'API-Key': 1234 } })));
    expect(kept[0].results[0].request.headers).toEqual({ Accept: 'application/json', Requestor: '', 'X-Api-Key': null, ApiKey: { nested: 'value' }, 'API-Key': REDACTED_MARKER });
  });

  test('a headers object that is not JSON, or too large to be read, is not read by name; the values of the run are masked in it', async () => {
    const odd = Buffer.from(`{"headers": {"Requestor": abc, "X-Echo": "${KEY}"}}`);
    expect((await redactResults(odd, { values: [KEY] })).content.toString()).toBe(`{"headers": {"Requestor": abc, "X-Echo": "${maskCredentialValue(KEY)}"}}`);
    const { kept } = await redacted(file(entry({ headers: { Requestor: 'retailer-identity-0042', 'X-Echo': KEY, 'X-Pad': 'p'.repeat(MAX_HEADERS_BYTES) } })), { values: [KEY] });
    expect(kept[0].results[0].request.headers.Requestor).toBe('retailer-identity-0042');
    expect(kept[0].results[0].request.headers['X-Echo']).toBe(maskCredentialValue(KEY));
  });

  test('a headers key that holds no object or list is left', async () => {
    const buf = Buffer.from('{"headers": "Requestor", "other": {"headers": 12}, "last": {"headers"}}');
    expect((await redactResults(buf)).content).toBe(buf);
  });

  test('places that JSON does not allow to overlap are refused, never written half', async () => {
    // A quote too many before the headers object: the value reads as a text
    // that starts in the object and ends after it.
    await expect(redactResults(Buffer.from('x" {"headers": {"Requestor": "abcdefghij", "n": 1} tail-value}'), { values: ['1} tail-value'] }))
      .rejects.toThrow('two places to mask overlap');
  });

  test('a file cut short is masked as far as it goes', async () => {
    const whole = JSON.stringify(file(entry({ headers: { 'Ocp-Apim-Subscription-Key': KEY }, data: { t: TOKEN } })), null, 2);
    const cut = whole.slice(0, whole.indexOf(TOKEN) + 10);
    const { content } = await redactResults(Buffer.from(cut), { values: [KEY] });
    expect(content.toString()).not.toContain(KEY);
    expect(content.toString().endsWith(TOKEN.slice(0, 10))).toBe(true);
  });

  test('the work leaves turns of the thread to others', async () => {
    const big = file(...Array.from({ length: 400 }, (_, i) => entry({ headers: { 'Ocp-Apim-Subscription-Key': KEY }, data: { i, pad: `${TOKEN} `.repeat(200) } })));
    let turns = 0;
    let going = true;
    const count = () => { if (going) { turns += 1; setImmediate(count); } };
    setImmediate(count);
    let places;
    try {
      ({ places } = await redactResults(bytes(big), { values: [KEY, TOKEN], turnMs: 1 }));
    } finally {
      going = false;
    }
    expect(places).toBeGreaterThan(400);
    expect(turns).toBeGreaterThan(2);
  });
});

// ── Drawn at random: the file masked on its bytes is the file masked as values ──
// The reference reads the parsed file: a key of the list (or a dedicated one)
// has its value masked whole, unless it is null, an object, empty or masked
// already; every text (keys too) has each value of the run masked, as it is,
// as JSON writes it, as a URL writes it.
function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const BRUNO_MASKED = /^(?:(?:basic|bearer) )?\*{8}$/i;
const jsonText = (text) => JSON.stringify(text).slice(1, -1);

function reference(value, { names, values }) {
  const forms = [];
  for (const secret of new Set(values)) {
    if (typeof secret !== 'string' || secret.length < 8) continue;
    const masked = maskCredentialValue(secret);
    const replacement = jsonText(masked) === masked ? masked : REDACTED_MARKER;
    for (const form of new Set([secret, jsonText(secret), encodeURIComponent(secret)])) forms.push([form, replacement]);
  }
  forms.sort((a, b) => b[0].length - a[0].length);
  const text = (t) => forms.reduce((out, [form, replacement]) => out.split(form).join(replacement), t);
  const stays = (v) => v === null || (typeof v === 'object' && !Array.isArray(v)) || (typeof v === 'string' && (v === '' || BRUNO_MASKED.test(v) || maskedAlready(v)));
  const named = (name, v) => typeof name === 'string' && names.has(name.toLowerCase()) && !stays(v);
  const walk = (node) => {
    if (typeof node === 'string') return text(node);
    if (Array.isArray(node)) return node.map(walk);
    if (node === null || typeof node !== 'object') return node;
    const out = {};
    for (const [key, v] of Object.entries(node)) out[text(key)] = key === 'headers' && v !== null && typeof v === 'object' ? headers(v) : walk(v);
    return out;
  };
  // A header of the list: its value masked, then masked by value like the rest.
  const headers = (h) => {
    if (Array.isArray(h)) {
      return h.map((e) => (e && typeof e === 'object' && !Array.isArray(e) && typeof e.name === 'string' && 'value' in e && named(e.name, e.value)
        ? walk({ ...e, value: text(maskCredentialValue(e.value)) })
        : walk(e)));
    }
    const out = {};
    for (const [key, v] of Object.entries(h)) out[text(key)] = named(key, v) ? text(maskCredentialValue(v)) : walk(v);
    return out;
  };
  return walk(value);
}

function drawnFile(random) {
  const pick = (list) => list[Math.floor(random() * list.length)];
  const int = (n) => Math.floor(random() * n);
  const word = (n) => Array.from({ length: n }, () => pick('abcdghijkmnopqvwxyzABCDGHJKMNPQ0123456789-_.'.split(''))).join('');
  const secrets = Array.from({ length: 1 + int(4) }, () => pick([
    () => `k${word(7 + int(30))}`,
    () => `pa"ss\\wo/rd-${word(10)}`,
    () => `clé du coffre ${word(10)}`,
    () => `a&b=c d%${word(10)}`,
    () => `🚆${word(12)}`,
  ])());
  const dedicated = ['X-Vendor-Key', 'X-Partner'];
  const names = new Set([...SENSITIVE_HEADER_NAMES, ...dedicated.map((n) => n.toLowerCase())]);
  const pieces = ['Zürich', '"', '\\', '\n', '\t', CONTROL, '🚆', ' ', 'x', '{', '}', '[', ']', ',', ':', 'n', 'u', '0', '9', 'f', '********'];
  const noise = () => Array.from({ length: int(4) }, () => pick(pieces)).join('');
  const withSecret = () => {
    const s = pick(secrets);
    return `${noise()}${pick([s, s, jsonText(s), encodeURIComponent(s)])}${noise()}`;
  };
  const textValue = () => (random() < 0.4 ? withSecret() : `${noise()}${word(int(12))}${noise()}`);
  const caseOf = (name) => pick([name, name.toUpperCase(), name.replaceAll(/(^|-)([a-z])/g, (_, d, c) => d + c.toUpperCase())]);
  const namedValue = () => pick([
    textValue, textValue, () => '', () => 'Bearer ********', () => '********', () => int(1e12), () => true, () => null,
    () => [textValue(), textValue()], () => ({ inner: textValue(), apikey: textValue() }), () => maskCredentialValue(word(30)),
  ])();
  const headers = () => {
    const out = {};
    for (let i = int(6); i >= 0; i -= 1) {
      const name = random() < 0.6 ? caseOf(pick([...SENSITIVE_HEADER_NAMES, ...dedicated])) : pick(['Accept', 'X-Trace', 'Content-Type', 'X-Echo']);
      out[name] = names.has(name.toLowerCase()) ? namedValue() : textValue();
    }
    return out;
  };
  const body = (depth) => {
    if (depth > 2 || random() < 0.3) return pick([textValue, () => int(1e9), () => null, () => false])();
    if (random() < 0.4) return Array.from({ length: int(4) }, () => body(depth + 1));
    const out = {};
    for (let i = int(4); i >= 0; i -= 1) out[random() < 0.15 ? withSecret() : pick(['note', 'list', 'offerId', 'Requestor', 'X-Partner', 'deep'])] = body(depth + 1);
    if (random() < 0.3) out.inner = JSON.stringify(body(depth + 1));
    return out;
  };
  const entries = Array.from({ length: 1 + int(6) }, () => entry({
    url: random() < 0.5 ? `https://provider.example/osdm/x?key=${encodeURIComponent(pick(secrets))}` : 'https://provider.example/osdm/offers',
    headers: headers(), data: body(0), responseHeaders: headers(), responseData: body(0),
  }));
  for (const e of entries) {
    if (random() < 0.3) e.response.headers = Object.entries(e.response.headers).map(([name, value]) => (random() < 0.2 ? { name, value, disabled: true } : { name, value }));
  }
  return { value: file(...entries), options: { dedicatedNames: dedicated, values: secrets }, names, secrets };
}

describe('drawn at random', () => {
  test('300 files, in three layouts and four window sizes: what is kept is the file masked as values, and holds none of the run\'s values', async () => {
    const random = seeded(1642);
    for (let i = 0; i < 300; i += 1) {
      const { value, options, names, secrets } = drawnFile(random);
      const space = [2, 0, '\t'][i % 3];
      const windowBytes = [7, 64, 1000, 1024 * 1024][i % 4];
      const expected = reference(JSON.parse(JSON.stringify(value)), { names, values: secrets });
      const { content } = await redactResults(bytes(value, space), { ...options, windowBytes, turnMs: i % 5 === 0 ? 0 : 15 });
      const text = content.toString('utf8');
      const kept = JSON.parse(text);
      if (JSON.stringify(kept) !== JSON.stringify(expected)) {
        throw new Error(`file ${i} (layout ${JSON.stringify(space)}, window ${windowBytes}) is not masked as its values`);
      }
      for (const secret of secrets) {
        for (const form of [jsonText(secret), jsonText(jsonText(secret)), encodeURIComponent(secret)]) {
          if (text.includes(form)) throw new Error(`file ${i} still holds a value of the run`);
        }
      }
    }
  });
});

// ── The Report Builder reads the masked file as it read Bruno's ───────────────
describe('the Report Builder\'s rows', () => {
  const { run, all, get, encrypt, colDecrypt } = require('../../src/db/db');
  const { encryptToFile } = require('../../src/utils/at-rest');
  const ARTIFACTS_DIR = path.resolve(__dirname, '../../data/artifacts');
  const companyId = randomUUID();
  const userId = randomUUID();
  const runIds = [];

  beforeAll(() => {
    run('INSERT INTO companies (id, name, slug, extra_headers) VALUES (?, ?, ?, ?)',
      [companyId, 'Redact Results Co', `redact-results-${companyId.slice(0, 8)}`, JSON.stringify([{ name: 'X-Vendor-Key', value: VENDOR }])]);
    run(`INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, 'x', 'test_manager')`,
      [userId, companyId, `redact-${userId.slice(0, 8)}@redact-results-test.com`]);
    if (get('SELECT 1 AS one FROM tester_credentials WHERE user_id = ? AND company_id = ?', [userId, companyId])) {
      run('UPDATE tester_credentials SET subscription_key_enc = ?, cached_token_enc = ? WHERE user_id = ? AND company_id = ?', [encrypt(KEY), encrypt(TOKEN), userId, companyId]);
    } else {
      run('INSERT INTO tester_credentials (user_id, company_id, subscription_key_enc, cached_token_enc) VALUES (?, ?, ?, ?)', [userId, companyId, encrypt(KEY), encrypt(TOKEN)]);
    }
  });

  afterAll(() => {
    for (const id of runIds) {
      for (const table of ['run_assertions', 'run_requests', 'run_suites']) run(`DELETE FROM ${table} WHERE run_id = ?`, [id]);
      run('DELETE FROM runs WHERE id = ?', [id]);
      fs.rmSync(path.join(ARTIFACTS_DIR, id), { recursive: true, force: true });
    }
    run('DELETE FROM tester_credentials WHERE user_id = ?', [userId]);
    run('DELETE FROM users WHERE id = ?', [userId]);
    run('DELETE FROM companies WHERE id = ?', [companyId]);
  });

  // A finished run whose results file is `content`, and the rows the Report Builder stored of it.
  async function rowsOf(content) {
    const runId = randomUUID();
    runIds.push(runId);
    run(`INSERT INTO runs (id, company_id, user_id, status) VALUES (?, ?, ?, 'PASSED')`, [runId, companyId, userId]);
    fs.mkdirSync(path.join(ARTIFACTS_DIR, runId), { recursive: true });
    encryptToFile(content, path.join(ARTIFACTS_DIR, runId, '.bru_results.json'));
    await extractStructuredResults(runId, companyId);
    return all('SELECT http_url, request_headers, response_headers, request_body FROM run_requests WHERE run_id = ? ORDER BY id', [runId])
      .map((row) => ({ url: row.http_url, requestHeaders: JSON.parse(colDecrypt(row.request_headers)), responseHeaders: JSON.parse(colDecrypt(row.response_headers)), body: colDecrypt(row.request_body) }));
  }

  test('show every header as they showed it from Bruno\'s file; the URL and the body no longer show the run\'s values', async () => {
    const headers = {
      'Ocp-Apim-Subscription-Key': KEY, Requestor: 'retailer-identity-0042', 'X-Requestor': 'abc', Authorization: 'Bearer ********',
      'X-Vendor-Key': VENDOR, 'X-Echo': `seen ${KEY} here`, Accept: 'application/json',
    };
    const raw = bytes(file(entry({ url: `https://provider.example/osdm/offers?subscription-key=${KEY}`, headers, data: { token: TOKEN }, responseHeaders: { 'X-Vendor-Key': 'short' } })));
    const masked = (await redactResults(raw, { dedicatedNames: ['x-vendor-key'], values: [KEY, TOKEN, VENDOR] })).content;
    const before = await rowsOf(raw);
    const after = await rowsOf(masked);
    expect(after).toHaveLength(1);
    expect(after.map((r) => r.requestHeaders)).toEqual(before.map((r) => r.requestHeaders));
    expect(after.map((r) => r.responseHeaders)).toEqual(before.map((r) => r.responseHeaders));
    expect(after[0].requestHeaders['Ocp-Apim-Subscription-Key']).toBe('0123456789…[masked 18 chars]…cdef');
    expect(before[0].url).toContain(KEY);
    expect(after[0].url).toBe(`https://provider.example/osdm/offers?subscription-key=${maskCredentialValue(KEY)}`);
    expect(before[0].body).toContain(TOKEN);
    expect(after[0].body).not.toContain(TOKEN);
  });

  test('a header value OSCAR masked is kept as it is; one Bruno masked is masked as before', () => {
    const once = redactHeaders({ 'Ocp-Apim-Subscription-Key': KEY, 'X-Requestor': 'abc' }, [], new Set());
    expect(redactHeaders(once, [], new Set())).toEqual(once);
    expect(redactHeaders({ Authorization: 'Bearer ********' }, [], new Set())).toEqual({ Authorization: maskCredentialValue('Bearer ********') });
    // In another header, a masked form is text like any other.
    expect(redactHeaders({ 'X-Echo': `${maskCredentialValue(KEY)} ${KEY}` }, [KEY], new Set())).toEqual({ 'X-Echo': `${maskCredentialValue(KEY)} ${maskCredentialValue(KEY)}` });
  });
});
