// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

// #611: the pure part of the replay.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { providerOf, normalize, recordOf, compareRecordings, ranInNeither, lineCoverage, catalogueDrift, checkText, describeRecording } = require('../scripts/replay-lib');

test('the provider of a scenario is the one of its version', () => {
  assert.equal(providerOf('SIM_SALE_SEARCH_1ADT_36'), 'alpha');
  assert.equal(providerOf('SIM_RETURN_COMBINED_1ADT_37'), 'beta');
  assert.equal(providerOf('SIM_EXCHANGE_1ADT_38'), 'gamma');
  assert.equal(providerOf('SIM_SALE_SEARCH_1ADT_39'), 'delta');
  assert.equal(providerOf('SIM_SALE_SEARCH_1ADT_310'), 'epsilon');
  assert.equal(providerOf('SIM_SALE_SEARCH_1ADT_311'), 'eta');
  assert.equal(providerOf('SIM_SALE_SEARCH_1ADT_312'), 'zeta');
  assert.equal(providerOf('SIM_X_40'), null);
  assert.equal(providerOf('SIM_X_313'), null);
  assert.equal(providerOf('SIM_X'), null);
});

test('what changes from one run to the next is replaced; what a check says is kept', () => {
  assert.equal(normalize('booking GAMMA-BKG-0123456789abcdef by gamma.tst01 at 2026-10-11T07:44:05.123Z'), 'booking <id> by <client> at <instant>');
  assert.equal(normalize('code GAMMA3FA1C2, run 7f2b1f6e-1c2d-4e5f-9a8b-0123456789ab, waited 61 s, ~75s, 1500ms'), 'code <code>, run <uuid>, waited <duration>, ~<duration>, <duration>');
  assert.equal(normalize('[2026-10-11 09:14:43,670 Europe/Paris] control 1234567890'), '[<instant> Europe/Paris] control <number>');
  assert.equal(normalize('refundableAmount=318835 + refundFee=0, expected: FULFILLED'), 'refundableAmount=318835 + refundFee=0, expected: FULFILLED');
});

const report = (entries) => ({ iterationIndex: 0, results: entries, summary: {} });

test('a record: the checks in order, skipped requests left out, and the WARNING lines', () => {
  const r = recordOf(report([
    { name: 'Skipped', skipped: true, postResponseTestResults: [{ description: 'x', status: 'fail' }] },
    { name: '01. POST Get Offer', preRequestTestResults: [{ description: 'pre', status: 'pass' }],
      postResponseTestResults: [{ description: 'offer GAMMA-OFR-0123456789abcdef ok', status: 'pass' }, { description: 'price', status: 'fail' }],
      testResults: [] },
  ]), 'noise\n  [WARNING] booking GAMMA-BKG-0123456789abcdef reordered\n[INFO] ignored\n');
  assert.deepEqual(r, {
    checks: 3,
    failed: 1,
    list: [['01. POST Get Offer', 'pre', 'pass'], ['01. POST Get Offer', 'offer <id> ok', 'pass'], ['01. POST Get Offer', 'price', 'fail']],
    warnings: ['[WARNING] booking <id> reordered'],
  });
  assert.deepEqual(recordOf([report([])], ''), { checks: 0, failed: 0, list: [], warnings: [] });
});

test('two recordings: the same, then every kind of difference', () => {
  const one = { checks: 2, failed: 0, list: [['01', 'a', 'pass'], ['02', 'b', 'pass']], warnings: ['[WARNING] w'] };
  assert.deepEqual(compareRecordings({ A: one }, { A: structuredClone(one) }), []);
  const verdict = structuredClone(one);
  verdict.list[1][2] = 'fail';
  verdict.failed = 1;
  const differences = compareRecordings({ A: one, B: one }, { A: verdict, C: one });
  assert.equal(differences.length, 4);
  assert.match(differences[0], /^A: 2 checks, 0 failed → 2 checks, 1 failed$/);
  assert.match(differences[1], /^A: check 2 differs:/);
  assert.match(differences[2], /^B: only in the first recording$/);
  assert.match(differences[3], /^C: only in the second recording$/);
  const warned = { ...one, warnings: ['[WARNING] other'] };
  assert.deepEqual(compareRecordings({ A: one }, { A: warned }), ['A: warning gone: [WARNING] w', 'A: warning added: [WARNING] other']);
});

// #1515: what a scenario that could not run is recorded as. No list of checks,
// no warnings: the comparison threw on it.
const ran = { checks: 1, failed: 0, list: [['01', 'a', 'pass']], warnings: [] };
const noReport = { error: 'bru wrote no report (status 3): no report for A\n' };
const noProvider = { error: 'no provider for this version' };

test('#1515: a scenario that did not run in one recording is one difference, naming the recording and the error', () => {
  assert.deepEqual(compareRecordings({ A: ran }, { A: noReport }), ['A: did not run in the second recording: bru wrote no report (status 3): no report for A']);
  assert.deepEqual(compareRecordings({ A: noProvider }, { A: ran }), ['A: did not run in the first recording: no provider for this version']);
  // An error of several lines is one line.
  const trace = { error: 'bru wrote no report (status 1): Error: connect refused\n    at one (a.js:1:2)\r\n    at two\n' };
  assert.deepEqual(compareRecordings({ A: ran }, { A: trace }), ['A: did not run in the second recording: bru wrote no report (status 1): Error: connect refused at one (a.js:1:2) at two']);
  // The scenarios around it are compared as before.
  const failed = { checks: 1, failed: 1, list: [['01', 'a', 'fail']], warnings: [] };
  assert.deepEqual(compareRecordings({ A: ran, B: ran, C: ran, D: ran }, { A: failed, B: noReport, C: ran, E: noReport }), [
    'A: 1 checks, 0 failed → 1 checks, 1 failed',
    'A: check 1 differs:\n    - ["01","a","pass"]\n    + ["01","a","fail"]',
    'B: did not run in the second recording: bru wrote no report (status 3): no report for A',
    'D: only in the first recording',
    'E: only in the second recording',
  ]);
});

test('#1515: a scenario that did not run in either recording is a difference only when the reasons differ', () => {
  assert.deepEqual(compareRecordings({ A: noReport }, { A: structuredClone(noReport) }), []);
  assert.deepEqual(compareRecordings({ A: noReport }, { A: noProvider }), [
    'A: did not run in either recording, for another reason:\n    - bru wrote no report (status 3): no report for A\n    + no provider for this version',
  ]);
  assert.deepEqual(compareRecordings({ A: noReport }, { A: { error: 'bru wrote no report (status 1): no report for A\n' } }), [
    'A: did not run in either recording, for another reason:\n    - bru wrote no report (status 3): no report for A\n    + bru wrote no report (status 1): no report for A',
  ]);
  // The same reason, read as a check is: what changes from one run to the next is not looked at.
  const at = (instant, waited) => ({ error: `bru wrote no report (status 1): [${instant}] booking GAMMA-BKG-${waited}0123456789abcdef refused after ${waited} s\n` });
  assert.deepEqual(compareRecordings({ A: at('2026-11-30T08:00:00.000Z', 12) }, { A: at('2026-12-01T09:30:00.000Z', 47) }), []);
});

test('#1515: the scenarios that did not run in either recording, for the same reason: no difference, and nothing compared', () => {
  const before = { Z: noReport, A: noProvider, B: noReport, C: ran, D: noReport, E: noReport, F: ran };
  const after = { Z: structuredClone(noReport), A: structuredClone(noProvider), B: noProvider, C: ran, D: ran, F: noReport, G: noReport };
  assert.deepEqual(ranInNeither(before, after), ['A', 'Z']);
  assert.deepEqual(ranInNeither({ A: ran }, { A: ran }), []);
  assert.deepEqual(ranInNeither({}, { A: noReport }), []);
  // The others are differences, each said once.
  assert.deepEqual(compareRecordings(before, after).map((line) => line.split('\n')[0]), [
    'B: did not run in either recording, for another reason:',
    'D: did not run in the first recording: bru wrote no report (status 3): no report for A',
    'E: only in the first recording',
    'F: did not run in the second recording: bru wrote no report (status 3): no report for A',
    'G: only in the second recording',
  ]);
});

test('line coverage: the innermost range decides; blank and comment lines are not counted', () => {
  const text = 'function a() {\n  return 1;\n}\n// note\n\nfunction b() {\n  return 2;\n}\n';
  const b = text.indexOf('function b');
  const v8 = [{ url: 'file:///x/library-bruno/m.js', functions: [
    { ranges: [{ startOffset: 0, endOffset: text.length, count: 1 }] },
    { ranges: [{ startOffset: b, endOffset: text.length - 1, count: 0 }] },
  ] }, { url: 'file:///x/other/n.js', functions: [] }, { url: 'node:internal', functions: [] }];
  const { files, total } = lineCoverage(v8, '/library-bruno/', () => text);
  assert.deepEqual(files, { '/x/library-bruno/m.js': { lines: 6, covered: 3 } });
  assert.deepEqual(total, { lines: 6, covered: 3 });
});

test('#1515: line coverage: the folder is looked for in the address as V8 writes it, and a file is read from its address', () => {
  const text = 'const a = 1;\nconst b = 2;\n';
  const all = [{ ranges: [{ startOffset: 0, endOffset: text.length, count: 1 }] }];
  const none = [{ ranges: [{ startOffset: 0, endOffset: text.length, count: 0 }] }];
  // As V8 writes them on Windows and elsewhere: forward slashes on both.
  const windows = 'file:///C:/Users/a%20tester/Bruno_Collection/library-bruno/m.js';
  const linux = 'file:///home/a%20tester/Bruno_Collection/library-bruno/m.js';
  const asked = [];
  const { files, total } = lineCoverage([
    { url: windows, functions: none },
    { url: linux, functions: all },
    // A second run of the first file: one file, read once.
    { url: windows, functions: all },
    { url: 'file:///C:/Users/a%20tester/Bruno_Collection/other/n.js', functions: all },
  ], '/library-bruno/', (address) => { asked.push(address); return text; });
  assert.deepEqual(asked, [windows, linux]);
  assert.deepEqual(files, {
    '/C:/Users/a tester/Bruno_Collection/library-bruno/m.js': { lines: 2, covered: 2 },
    '/home/a tester/Bruno_Collection/library-bruno/m.js': { lines: 2, covered: 2 },
  });
  assert.deepEqual(total, { lines: 4, covered: 4 });
  // The folder written with Windows' own separator is in no address.
  const withBackslashes = ['', 'library-bruno', ''].join('\\');
  assert.deepEqual(lineCoverage([{ url: windows, functions: all }], withBackslashes, () => text).files, {});
});

test('the catalogue agrees with a recording only when every entry ran clean with its number of checks', () => {
  const catalogue = { entries: [{ code: 'OTST_A', source: 'SIM_A_38', checks: 10 }, { code: 'OTST_B', source: 'SIM_B_38', checks: 5 }] };
  const clean = { SIM_A_38: { checks: 10, failed: 0 }, SIM_B_38: { checks: 5, failed: 0 } };
  assert.deepEqual(catalogueDrift(catalogue, clean), []);
  assert.deepEqual(catalogueDrift(catalogue, { ...clean, SIM_B_38: { checks: 6, failed: 1 } }), [
    'OTST_B: SIM_B_38 failed 1 check(s)',
    'OTST_B: the catalogue says 5 checks, SIM_B_38 gave 6',
  ]);
  assert.deepEqual(catalogueDrift(catalogue, { SIM_A_38: { error: 'no report' } }), [
    'OTST_A: SIM_A_38 did not run: no report',
    'OTST_B: SIM_B_38 is not in the recording',
  ]);
});

test('a check is listed without the values one run met', () => {
  assert.equal(checkText('Passenger 2 type is "ADULT" - amount: 12.50, count 3'), 'Passenger N type is "…" - amount: N, count N');
  assert.equal(checkText("Status is PREBOOKED - expected: PREBOOKED, actual: FULFILLED, type=ADULT, mode 'X'"), 'Status is PREBOOKED - expected: …, actual: …, type=…, mode \'…\'');
  assert.equal(checkText('refundable values: offer=[YES,NO] booking=[YES] (OSDM: Offer.id required)'), 'refundable values: offer=[…] booking=[…] (OSDM: Offer.id required)');
});

test('the description lists each step\'s checks once, and what only few scenarios check', () => {
  const sale = (extra = []) => ({
    checks: 2 + extra.length, failed: extra.filter((c) => c[2] === 'fail').length,
    list: [['01. POST Get Offer', 'offers 3', 'pass'], ['02. POST Create Booking', 'booking ok', 'pass'], ...extra],
    warnings: [],
  });
  const recording = {};
  for (let i = 1; i <= 5; i += 1) recording[`SIM_SALE_${i}_38`] = sale();
  recording.SIM_ODD_38 = sale([['02. POST Create Booking', 'price "12" is right', 'fail']]);
  const md = describeRecording(recording, { entries: [{ code: 'OTST_SALE', source: 'SIM_SALE_1_38' }] }, 'a test');
  assert.match(md, /recording of 6 scenarios: a test/);
  assert.match(md, /### 01\. POST Get Offer\n\nRun by 6 of 6 scenarios; 1 different checks\.\n\n\| Check \| Scenarios \|\n\|---\|---\|\n\| offers N \| 6 \|/);
  assert.match(md, /### `SIM_SALE_1_38`\n\nprovider `gamma` · 2 checks · 0 failed · catalogue: `OTST_SALE`/);
  assert.match(describeRecording({ SIM_A_38: { checks: 1, failed: 1, list: [['02', 'id <id> | x', 'fail']], warnings: [] } }, null, 'x'), /Failed checks:\n\n- 02: id &lt;id&gt; \\\| x\n/);
  assert.match(md, /Failed checks:\n\n- 02\. POST Create Booking: price "12" is right/);
  assert.match(md, /made by at most 4 scenarios\):\n\n- 02\. POST Create Booking: price "…" is right/);
  assert.doesNotMatch(md.split('### `SIM_SALE_2_38`')[1].split('###')[0], /Distinctive/);
});
