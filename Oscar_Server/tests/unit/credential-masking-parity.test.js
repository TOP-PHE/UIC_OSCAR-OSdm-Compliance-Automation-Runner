// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * What is kept of a credential header is written by three pieces of code that
 * cannot share a module (M5 of the #221 review):
 *
 *   - the server's reports/structureResults.js: what the Report Builder reads;
 *   - the collection's reportGenerator.js: the report written during the run,
 *     inside Bruno's sandbox;
 *   - the collection's mergeReport.js: the report merged after the run, a
 *     script of its own, which holds none of the run's values.
 *
 * This file holds the three together: the same header names, the same marker,
 * the same masked form. Change the three, or none.
 */

const fs = require('node:fs');
const os = require('node:os');
const vm = require('node:vm');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SERVER_FILE = path.join(__dirname, '..', '..', 'src', 'reports', 'structureResults.js');
const LIBRARY = path.resolve(__dirname, '../../../Bruno_Collection/library-bruno');
const GENERATOR_FILE = path.join(LIBRARY, 'reportGenerator.js');
const MERGE_FILE = path.join(LIBRARY, 'mergeReport.js');

// A piece of a file's text: from `start` to the first `end` after it.
function piece(text, start, end) {
  const from = text.indexOf(start);
  const to = text.indexOf(end, from);
  if (from === -1 || to === -1) throw new Error(`not found in the file: ${start}`);
  return text.slice(from, to + end.length);
}

// One file's masking, run from the file's own text: its header names, its
// marker and its function.
function copyOf(file, { names, marker, mask }) {
  const text = fs.readFileSync(file, 'utf8');
  const context = vm.createContext({});
  vm.runInContext([
    piece(text, `const ${names} = new Set([`, ']);'),
    piece(text, `const ${marker} = `, ';'),
    piece(text, `function ${mask}(v) {`, '\n}'),
    `this.names = [...${names}]; this.marker = ${marker}; this.mask = ${mask};`,
  ].join('\n'), context);
  return { names: [...context.names], marker: context.marker, mask: context.mask };
}

const COPIES = {
  'the server (structureResults.js)': copyOf(SERVER_FILE, { names: 'SENSITIVE_HEADER_NAMES', marker: 'REDACTED_MARKER', mask: 'maskCredentialValue' }),
  'the report of the run (reportGenerator.js)': copyOf(GENERATOR_FILE, { names: '_SENSITIVE_HEADERS', marker: '_REDACTED_MARKER', mask: '_maskCredentialValue' }),
  'the merged report (mergeReport.js)': copyOf(MERGE_FILE, { names: 'SENSITIVE_HEADER_NAMES', marker: 'REDACTED', mask: 'maskCredentialValue' }),
};
const SERVER = Object.values(COPIES)[0];
const others = Object.entries(COPIES).slice(1);

const MARKER = '[REDACTED — credential]';
const EURO = String.fromCodePoint(0x20AC);
const FACE = String.fromCodePoint(0x1F600);       // two UTF-16 units

// Values of every length from 0 to 60, in three alphabets, and a few that are not text.
function pool() {
  const values = [undefined, null, 0, 7, 12345678, true, false, ['a', 'list', 'of', 'six', 'long', 'values'],
    { toString: () => 'an object with a text form of its own' }, '  spaces around a value  ', 'line\nbreak\nin a value',
    'Bearer eyJhbGciOiJIUzI1NiJ9.payload.signature', 'Basic dXNlcjpwYXNz', 'null', '{{requestor}}', 'x'.repeat(5000)];
  for (let length = 0; length <= 60; length += 1) {
    values.push('abcdefghij'.repeat(6).slice(0, length), EURO.repeat(length), FACE.repeat(length));
  }
  return values;
}

describe('the three writers of a credential header', () => {
  test('name the same headers', () => {
    const sorted = (list) => [...list].sort();
    for (const [who, copy] of others) expect([who, sorted(copy.names)]).toEqual([who, sorted(SERVER.names)]);
    expect(SERVER.names).toEqual(expect.arrayContaining(['authorization', 'cookie', 'set-cookie', 'ocp-apim-subscription-key', 'x-api-key', 'requestor', 'x-requestor']));
    expect(new Set(SERVER.names).size).toBe(SERVER.names.length);
    expect(SERVER.names.every((name) => name === name.toLowerCase())).toBe(true);
  });

  test('write the same marker for a value hidden whole', () => {
    for (const [who, copy] of Object.entries(COPIES)) expect([who, copy.marker]).toEqual([who, MARKER]);
  });

  test('mask every value alike', () => {
    const values = pool();
    expect(values.length).toBeGreaterThan(190);
    for (const value of values) {
      const expected = SERVER.mask(value);
      for (const [who, copy] of others) expect([who, copy.mask(value)]).toEqual([who, expected]);
    }
  });
});

describe('the masked form', () => {
  const mask = SERVER.mask;

  test('under 8 characters, nothing of the value is kept', () => {
    for (const value of ['', 'a', 'abc', 'abcdefg', undefined, null, 0, 1234567]) expect(mask(value)).toBe(MARKER);
  });

  test('from 8 to 23 characters: the first three, the last two, and how many are masked', () => {
    expect(mask('abcdefgh')).toBe('abc…[masked 3 chars]…gh');
    expect(mask('retailer-identity-0042')).toBe('ret…[masked 17 chars]…42');
    expect(mask('x'.repeat(22) + 'Z')).toBe('xxx…[masked 18 chars]…xZ');
  });

  test('from 24 characters: the first ten, the last four', () => {
    expect(mask('0123456789abcdefghijWXYZ')).toBe('0123456789…[masked 10 chars]…WXYZ');
    expect(mask('Bearer eyJhbGciOiJIUzI1NiJ9.payload.signature')).toBe('Bearer eyJ…[masked 31 chars]…ture');
  });

  test('the number said is the number of characters left out', () => {
    for (const length of [8, 9, 23, 24, 25, 200]) {
      const value = 'k'.repeat(length);
      const kept = length >= 24 ? 14 : 5;
      expect(mask(value)).toContain(`[masked ${length - kept} chars]`);
    }
  });

  test('a value that is not text is masked as its text form', () => {
    expect(mask(123456789)).toBe('123…[masked 4 chars]…89');
    expect(mask(['token-one', 'token-two'])).toBe(mask('token-one,token-two'));
  });
});

describe('the headers of a request, as each writer keeps them', () => {
  const { redactHeaders } = require('../../src/reports/structureResults');
  const TOKEN = 'eyJhbGciOiJIUzI1NiJ9.payload.signature-of-a-token';
  const VENDOR = 'vendor-key-0123456789';
  const headers = () => ({
    Authorization: `Bearer ${TOKEN}`,
    'Proxy-Authorization': 'Basic dXNlcjpwYXNzd29yZA==',
    'Ocp-Apim-Subscription-Key': '0123456789abcdef0123456789abcdef',
    'X-Subscription-Key': 'subscription-key-1',
    ApiKey: 'short',
    'API-Key': 'api-key-of-twenty-chars',
    'X-Api-Key': '',
    'X-Auth-Token': TOKEN,
    'X-Access-Token': TOKEN,
    Requestor: 'retailer-identity-0042',
    'X-Requestor': 'abc',
    Cookie: 'session=0123456789abcdef; other=value',
    'Set-Cookie': 'session=0123456789abcdef; HttpOnly',
    'X-Vendor-Key': VENDOR,
    Accept: 'application/json',
    'Content-Type': 'application/json; version=3.8',
    traceparent: '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01',
  });
  const DEDICATED = ['x-vendor-key'];

  // The merged report's redactHeaders(), run from the file's text: it is a
  // script, and cannot be required. The names the run noted are its input.
  function mergedHeaders(input, noted) {
    const text = fs.readFileSync(MERGE_FILE, 'utf8');
    const context = vm.createContext({ tmpData: { meta: { maskedHeaders: noted } } });
    // From the list of names to the end of redactHeaders(): the names, the
    // marker, the function, the names the run noted, then redactHeaders().
    const code = piece(text, 'const SENSITIVE_HEADER_NAMES = new Set([', '\n  return out;\n}');
    vm.runInContext(`${code}\nthis.redactHeaders = redactHeaders;`, context);
    return JSON.parse(JSON.stringify(context.redactHeaders(input)));
  }

  afterEach(() => { delete global.bru; });

  test('a header named in the list, or a dedicated one, is masked alike by the three', () => {
    global.bru = { getEnvVar: () => undefined, getProcessEnv: () => undefined };
    const { _redactHeaders } = require(GENERATOR_FILE);
    const server = redactHeaders(headers(), [], new Set(DEDICATED));
    expect(_redactHeaders(headers(), { names: DEDICATED, values: [] })).toEqual(server);
    expect(mergedHeaders(headers(), ['X-Vendor-Key'])).toEqual(server);

    const kept = JSON.stringify(server);
    for (const secret of [TOKEN, VENDOR, 'retailer-identity-0042', 'dXNlcjpwYXNzd29yZA==', '0123456789abcdef0123456789abcdef', 'session=0123456789abcdef']) expect(kept).not.toContain(secret);
    expect(server.Requestor).toBe('ret…[masked 17 chars]…42');
    expect(server['X-Requestor']).toBe(MARKER);
    expect(server['X-Api-Key']).toBe(MARKER);
    expect(server.Accept).toBe('application/json');
    expect(server['Content-Type']).toBe('application/json; version=3.8');
    expect(server.traceparent).toBe(headers().traceparent);
  });

  test('a name is read whatever its case, and written as it came', () => {
    const input = { AUTHORIZATION: `Bearer ${TOKEN}`, requestor: 'retailer-identity-0042', 'x-VENDOR-key': VENDOR };
    const server = redactHeaders(input, [], new Set(DEDICATED));
    expect(Object.keys(server)).toEqual(Object.keys(input));
    expect(JSON.stringify(server)).not.toContain(TOKEN);
    global.bru = { getEnvVar: () => undefined, getProcessEnv: () => undefined };
    expect(require(GENERATOR_FILE)._redactHeaders(input, { names: DEDICATED, values: [] })).toEqual(server);
    expect(mergedHeaders(input, DEDICATED)).toEqual(server);
  });

  test('a value of the run inside any other header: the server and the report of the run mask it alike', () => {
    global.bru = { getEnvVar: () => undefined, getProcessEnv: () => undefined };
    const { _redactHeaders } = require(GENERATOR_FILE);
    const input = { 'X-Echo': `seen ${VENDOR} here, and ${VENDOR} again`, 'X-Other': 'nothing of the run', Accept: 'application/json' };
    const server = redactHeaders(input, [VENDOR], new Set());
    expect(_redactHeaders(input, { names: [], values: [VENDOR] })).toEqual(server);
    expect(server['X-Echo']).toBe(`seen ${SERVER.mask(VENDOR)} here, and ${SERVER.mask(VENDOR)} again`);
    expect(server['X-Other']).toBe('nothing of the run');
    // The merged report is a process without the run's values: by name only.
    expect(mergedHeaders(input, [])).toEqual(input);
  });
});

describe('the merged report, written by the real script', () => {
  // The script reads and writes beside itself: a copy of it in a folder of a moment.
  function mergedReport(requestHeaders) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-masking-'));
    try {
      fs.mkdirSync(path.join(root, 'library-bruno'));
      fs.mkdirSync(path.join(root, 'Validation_Reports'));
      fs.copyFileSync(MERGE_FILE, path.join(root, 'library-bruno', 'mergeReport.js'));
      const results = [{ iterationIndex: 0, summary: {}, results: [{
        suiteName: '02-Common Requests', name: '01. POST Get Offer', test: { filename: '02-Common Requests/01. POST Get Offer.yml' },
        request: { method: 'POST', url: 'https://provider.example/offers', headers: requestHeaders, data: {} },
        response: { status: 200, statusText: 'OK', headers: { 'content-type': 'application/json' }, data: { offers: [] }, responseTime: 5 },
        testResults: [], assertionResults: [],
      }] }];
      fs.writeFileSync(path.join(root, 'Validation_Reports', '.bru_results.json'), JSON.stringify(results));
      fs.writeFileSync(path.join(root, 'Validation_Reports', '.report_tmp.json'), JSON.stringify({ meta: {}, requests: [] }));
      const out = spawnSync(process.execPath, [path.join(root, 'library-bruno', 'mergeReport.js'), 'OTST_Masking_Env'], { encoding: 'utf8' });
      expect(out.status).toBe(0);
      const name = fs.readdirSync(path.join(root, 'Validation_Reports')).find((file) => file.endsWith('_Report.html'));
      return fs.readFileSync(path.join(root, 'Validation_Reports', name), 'utf8');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
  const cellOf = (html, name) => (html.match(new RegExp(`<td class="hdrk">${name}</td><td class="hdrv">([^<]*)</td>`)) || [])[1];

  test('shows a Requestor as the two other writers keep it', () => {
    const html = mergedReport({ Requestor: 'retailer-identity-0042', Authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.payload.signature', Accept: 'application/json' });
    expect(cellOf(html, 'Requestor')).toBe(SERVER.mask('retailer-identity-0042'));
    expect(cellOf(html, 'Authorization')).toBe(SERVER.mask('Bearer eyJhbGciOiJIUzI1NiJ9.payload.signature'));
    expect(cellOf(html, 'Accept')).toBe('application/json');
    expect(html).not.toContain('retailer-identity-0042');
    expect(html).not.toContain('payload.signature');
  });

  test('hides a short Requestor whole', () => {
    const html = mergedReport({ Requestor: 'abc', Accept: 'application/json' });
    expect(cellOf(html, 'Requestor')).toBe(MARKER);
    expect(html).not.toContain('abcxxx');
  });
});

describe('no other writer of that form', () => {
  // Every .js file under a folder, by its path from the repository with forward slashes.
  const REPO = path.resolve(__dirname, '../../..');
  function sources(dir, found = []) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) sources(full, found);
      else if (entry.name.endsWith('.js')) found.push(full);
    }
    return found;
  }
  const files = [...sources(path.join(REPO, 'Oscar_Server', 'src')), ...sources(path.join(REPO, 'Oscar_Server', 'public')), ...sources(LIBRARY)];
  const named = (test) => files.filter((file) => test(fs.readFileSync(file, 'utf8'))).map((file) => path.relative(REPO, file).split(path.sep).join('/')).sort();

  test('the function is written in the three files, and in no other', () => {
    expect(named((text) => /function _?maskCredentialValue\(/.test(text))).toEqual([
      'Bruno_Collection/library-bruno/mergeReport.js',
      'Bruno_Collection/library-bruno/reportGenerator.js',
      'Oscar_Server/src/reports/structureResults.js',
    ]);
  });

  test('the list of credential headers is written in the three files, and in no other', () => {
    expect(named((text) => /const _?SENSITIVE_HEADER(_NAME)?S = new Set\(\[/.test(text))).toEqual([
      'Bruno_Collection/library-bruno/mergeReport.js',
      'Bruno_Collection/library-bruno/reportGenerator.js',
      'Oscar_Server/src/reports/structureResults.js',
    ]);
  });
});
