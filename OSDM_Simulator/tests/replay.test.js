// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

// #1507: scripts/replay.js itself. Each test builds a small repository of its
// own (a data file, an environment file, clients, a catalogue) and runs the
// script's functions on it, with fixtures/replay-bru.js in place of the Bruno
// CLI. Nothing here reads or writes the real replay/ folder.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const replay = require('../scripts/replay');
const { tempDir } = require('./helpers');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'replay.js');
const STUB = path.join(__dirname, 'fixtures', 'replay-bru.js');
// This file runs in a process of its own: the variable is set for its tests only.
process.env.REPLAY_BRU_JS = STUB;

const SIM_BASE = process.env.REPLAY_SIM_BASE || 'http://127.0.0.1:3002';
const DATA_URL = process.env.REPLAY_DATA_URL || 'http://localhost:8080/Bruno_Collection/data_base/simulator_datafile.json';

const ONE = 'SIM_SALE_ONE_38';
const TWO = 'SIM_SALE_TWO_38';
const OTHER = 'SIM_REFUND_ONE_37';
// The environment file, ending in two bytes that are no UTF-8 text: read and
// written back as text, it would not come back the same.
const ENV_BYTES = Buffer.concat([Buffer.from('name: OTST_Simulator_Env\r\nvariables: []\r\n# '), Buffer.from([0xff, 0xfe, 0x0a])]);
const CLIENTS = {
  gamma: [
    { client_id: 'gamma.first', client_secret: 'g1'.repeat(8) },
    { client_id: 'gamma.tst1', client_secret: 'g2'.repeat(8) },
  ],
  beta: [{ client_id: 'beta.only', client_secret: 'b1'.repeat(8) }],
  alpha: [],
};

function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

// What the stand-in for Bruno is to do: see fixtures/replay-bru.js.
function stubDoes(places, { silent = [], failing = [] } = {}) {
  write(path.join(places.root, 'bru-stub.json'), JSON.stringify({ silent, failing }));
}

// How the stand-in was called, one entry per run.
function callsOf(places) {
  const file = path.join(places.root, 'bru-calls.jsonl');
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
}

// A repository with what the script reads, and its places.
function tree(root = tempDir()) {
  const places = replay.placesOf(root);
  write(places.dataFile, JSON.stringify({ scenarios: [ONE, TWO, OTHER].map((code) => ({ code })) }));
  write(places.catalogueFile, JSON.stringify({ entries: [{ code: 'OTST_ONE', source: ONE, checks: 4 }] }));
  write(places.envFile, ENV_BYTES);
  write(places.versionFile, 'TEST_V0.0.1\n');
  write(places.clientsFile, JSON.stringify(CLIENTS));
  write(places.packageFile, JSON.stringify({ name: 'a-simulator', version: '0.0.1' }));
  write(path.join(places.library, 'loaded.js'), "'use strict';\n\n// Loaded by every run.\nmodule.exports = { loaded: true };\n");
  write(path.join(places.library, 'never.js'), "'use strict';\n\nmodule.exports = { loaded: false };\n");
  write(path.join(places.library, 'notes.txt'), 'not a script\n');
  fs.mkdirSync(path.dirname(places.checksDocument), { recursive: true });
  stubDoes(places);
  return places;
}

// What a call wrote on the two outputs, and what it returned. The script's
// functions are synchronous, so nothing else writes meanwhile.
function said(t, call) {
  const written = { out: '', err: '' };
  const out = t.mock.method(process.stdout, 'write', (text) => { written.out += text; return true; });
  const err = t.mock.method(process.stderr, 'write', (text) => { written.err += text; return true; });
  try {
    written.value = call();
  } finally {
    out.mock.restore();
    err.mock.restore();
  }
  return written;
}

// What the stand-in's run of a scenario is recorded as.
const recordOf = (code, { failing = false } = {}) => ({
  checks: 4,
  failed: failing ? 1 : 0,
  list: [
    ['01. POST Get Offer', `the request of ${code}`, 'pass'],
    ['01. POST Get Offer', `the offer of ${code}`, 'pass'],
    ['02. POST Booking', `the booking of ${code}`, 'pass'],
    ['02. POST Booking', 'the price', failing ? 'fail' : 'pass'],
  ],
  warnings: [`[WARNING] ${code} warned`],
});

test('the command works on the repository this file is in, at the places of before', () => {
  const root = path.join(__dirname, '..', '..');
  const collection = path.join(root, 'Bruno_Collection');
  const out = path.join(__dirname, '..', 'replay');
  assert.deepEqual(replay.PLACES, {
    root,
    collection,
    dataFile: path.join(collection, 'data_base', 'simulator_datafile.json'),
    catalogueFile: path.join(collection, 'data_base', 'scenario_catalogue.json'),
    checksDocument: path.join(root, 'Documentation', 'Test_Coverage', 'OSCAR - Checks by scenario.md'),
    envFile: path.join(collection, 'environments', 'OTST_Simulator_Env.yml'),
    library: path.join(collection, 'library-bruno'),
    versionFile: path.join(collection, 'VERSION'),
    clientsFile: path.join(__dirname, '..', 'clients.json'),
    packageFile: path.join(__dirname, '..', 'package.json'),
    out,
    runs: path.join(out, 'runs'),
    coverage: path.join(out, 'coverage'),
    recordings: { before: path.join(out, 'before.json'), after: path.join(out, 'after.json') },
    about: { before: path.join(out, 'before.about.json'), after: path.join(out, 'after.about.json') },
  });
  // What the repository holds of them is there: a file renamed shows here.
  for (const name of ['dataFile', 'catalogueFile', 'checksDocument', 'envFile', 'library', 'versionFile', 'packageFile']) {
    assert.ok(fs.existsSync(replay.PLACES[name]), `${name}: ${replay.PLACES[name]}`);
  }
});

test('a recording holds the checks and warnings of each scenario, and says what it was made from', (t) => {
  const places = tree();
  const { err, out, value } = said(t, () => replay.record('before', [], places));
  assert.equal(value, undefined);
  assert.equal(out, '');
  assert.match(err, /^SIM_SALE_ONE_38: 4 checks, 0 failed \(\d+ s\)\nSIM_SALE_TWO_38: 4 checks, 0 failed \(\d+ s\)\nSIM_REFUND_ONE_37: 4 checks, 0 failed \(\d+ s\)\nRecorded 3 scenario\(s\) in replay\/before\.json\n$/);

  const recording = readJson(places.recordings.before);
  assert.deepEqual(Object.keys(recording), [ONE, TWO, OTHER]);
  for (const code of [ONE, TWO, OTHER]) assert.deepEqual(recording[code], recordOf(code));
  assert.equal(fs.existsSync(places.recordings.after), false);

  const about = readJson(places.about.before);
  assert.match(about.day, /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual(about, { collection: 'TEST_V0.0.1', simulator: '0.0.1', day: about.day });
  assert.deepEqual(fs.readdirSync(places.runs).sort((x, y) => x.localeCompare(y)), ['0.json', '1.json', '2.json']);
});

test('each scenario runs in the collection, on the provider of its version, with a test client of it', (t) => {
  const places = tree();
  said(t, () => replay.record('after', [], places));
  const calls = callsOf(places);
  assert.deepEqual(calls.map((call) => call.code), [ONE, TWO, OTHER]);
  assert.deepEqual(calls[0], {
    code: ONE,
    command: 'run',
    folders: ['00-Access Token', '01-System Infos Requests', '02-Common Requests', '03-Refund', '04-Exchange'],
    env: 'OTST_Simulator_Env',
    vars: {
      client_id: 'gamma.tst1',
      client_secret: CLIENTS.gamma[1].client_secret,
      api_base: `${SIM_BASE}/gamma`,
      data_base: DATA_URL,
      standalone_token_url: `${SIM_BASE}/gamma/oauth/token`,
      scenario_override: ONE,
    },
    report: path.join(places.runs, '0.json'),
    coverage: places.coverage,
  });
  assert.equal(calls[1].report, path.join(places.runs, '1.json'));
  assert.equal(calls[2].vars.client_id, 'beta.only');
  assert.equal(calls[2].vars.api_base, `${SIM_BASE}/beta`);
  assert.equal(calls[2].vars.standalone_token_url, `${SIM_BASE}/beta/oauth/token`);
});

test('only the scenarios named are run, in the order of the data file; a name it does not hold runs nothing', (t) => {
  const places = tree();
  const some = said(t, () => replay.record('after', [OTHER, ONE], places));
  assert.deepEqual(Object.keys(readJson(places.recordings.after)), [ONE, OTHER]);
  assert.match(some.err, /Recorded 2 scenario\(s\) in replay\/after\.json\n$/);
  // Their reports are numbered by their place in this call.
  assert.deepEqual(callsOf(places).map((call) => path.basename(call.report)), ['0.json', '1.json']);

  const none = said(t, () => replay.record('after', [`${ONE}\r`], places));
  assert.equal(none.err, 'Recorded 0 scenario(s) in replay/after.json\n');
  assert.deepEqual(readJson(places.recordings.after), {});
  assert.equal(callsOf(places).length, 2);
});

test('#1507: a run that writes no report is recorded as an error, not as the scenario an earlier call left at its number', (t) => {
  const places = tree();
  // A first call: the report of ONE is left as runs/0.json.
  said(t, () => replay.record('before', [], places));
  const left = path.join(places.runs, '0.json');
  assert.match(fs.readFileSync(left, 'utf8'), /the offer of SIM_SALE_ONE_38/);

  // A second call, as of a recording made in chunks: TWO is now number 0, and
  // its run writes no report.
  stubDoes(places, { silent: [TWO] });
  const { err } = said(t, () => replay.record('after', [TWO], places));
  assert.equal(callsOf(places).at(-1).report, left);

  const recording = readJson(places.recordings.after);
  assert.deepEqual(Object.keys(recording), [TWO]);
  assert.deepEqual(recording[TWO], { error: 'bru wrote no report (status 3): no report for SIM_SALE_TWO_38\n' });
  assert.match(err, /^SIM_SALE_TWO_38: bru wrote no report \(status 3\): no report for SIM_SALE_TWO_38\n \(\d+ s\)\n/);
  assert.doesNotMatch(JSON.stringify(recording), /SIM_SALE_ONE_38/);
  assert.equal(fs.existsSync(left), false);
  // The first recording is as it was.
  assert.deepEqual(readJson(places.recordings.before)[ONE], recordOf(ONE));
});

test('the report of a run replaces the one an earlier call left at its number', (t) => {
  const places = tree();
  said(t, () => replay.record('before', [], places));
  said(t, () => replay.record('after', [OTHER], places));
  assert.deepEqual(readJson(places.recordings.after), { [OTHER]: recordOf(OTHER) });
  assert.match(fs.readFileSync(path.join(places.runs, '0.json'), 'utf8'), /the offer of SIM_REFUND_ONE_37/);
  // What the earlier call left under other numbers is still there to read.
  assert.match(fs.readFileSync(path.join(places.runs, '1.json'), 'utf8'), /the offer of SIM_SALE_TWO_38/);
});

test('the environment file is put back after each run, byte for byte, with or without a report', () => {
  const places = tree();
  stubDoes(places, { silent: [TWO] });
  // The folder record makes for the reports.
  fs.mkdirSync(places.runs, { recursive: true });
  // The stand-in rewrites the file at each run, as bru does: read after each.
  const withReport = replay.runOne(ONE, 0, places);
  const afterReport = fs.readFileSync(places.envFile);
  const withoutReport = replay.runOne(TWO, 1, places);
  const afterNone = fs.readFileSync(places.envFile);
  assert.deepEqual(withReport, recordOf(ONE));
  assert.ok(ENV_BYTES.equals(afterReport), String(afterReport));
  assert.match(withoutReport.error, /^bru wrote no report \(status 3\)/);
  assert.ok(ENV_BYTES.equals(afterNone), String(afterNone));
  assert.equal(callsOf(places).length, 2);
});

test('a scenario of a version no provider answers is not run', () => {
  const places = tree();
  assert.deepEqual(replay.runOne('SIM_SALE_ONE_40', 0, places), { error: 'no provider for this version' });
  assert.deepEqual(replay.runOne('SIM_SALE_ONE', 0, places), { error: 'no provider for this version' });
  assert.deepEqual(callsOf(places), []);
});

test('the client of a provider: a test client first, else the first, else an error naming the provider', () => {
  const places = tree();
  assert.deepEqual(replay.clientOf('gamma', places), CLIENTS.gamma[1]);
  assert.deepEqual(replay.clientOf('beta', places), CLIENTS.beta[0]);
  assert.throws(() => replay.clientOf('alpha', places), { message: 'clients.json has no client of alpha' });
  assert.throws(() => replay.clientOf('delta', places), { message: 'clients.json has no client of delta' });
});

test('record takes before or after and nothing else', () => {
  const places = tree();
  assert.throws(() => replay.record('sometime', [], places), { message: 'record what: before or after' });
  assert.throws(() => replay.record(undefined, [], places), { message: 'record what: before or after' });
  assert.equal(fs.existsSync(places.out), false);
  assert.deepEqual(callsOf(places), []);
});

test('a new recording starts from an empty coverage folder', (t) => {
  const places = tree();
  write(path.join(places.coverage, 'left-by-an-earlier-call.json'), '{"result":[]}');
  said(t, () => replay.record('before', [ONE], places));
  const files = fs.readdirSync(places.coverage);
  assert.equal(files.includes('left-by-an-earlier-call.json'), false);
  // The run's own, written by V8 for the stand-in.
  assert.equal(files.length, 1);
  assert.match(files[0], /^coverage-.*\.json$/);
});

test('compare: two recordings of the same runs are the same; a check that changed is listed', (t) => {
  const places = tree();
  said(t, () => replay.record('before', [], places));
  said(t, () => replay.record('after', [], places));
  const same = said(t, () => replay.compare(places));
  assert.equal(same.value, 0);
  assert.equal(same.out, 'The two recordings are the same (3 scenarios).\n');

  stubDoes(places, { failing: [TWO] });
  said(t, () => replay.record('after', [ONE, TWO], places));
  const differs = said(t, () => replay.compare(places));
  assert.equal(differs.value, 1);
  assert.equal(differs.out, [
    'SIM_REFUND_ONE_37: only in the first recording',
    'SIM_SALE_TWO_38: 4 checks, 0 failed → 4 checks, 1 failed',
    'SIM_SALE_TWO_38: check 4 differs:',
    '    - ["02. POST Booking","the price","pass"]',
    '    + ["02. POST Booking","the price","fail"]',
    '',
  ].join('\n'));
  assert.equal(differs.err, '');
});

test('#1515: compare names a scenario that did not run in one recording, and compares the others', (t) => {
  const places = tree();
  said(t, () => replay.record('before', [], places));
  // In the second recording the run of TWO writes no report, and a check of OTHER fails.
  stubDoes(places, { silent: [TWO], failing: [OTHER] });
  said(t, () => replay.record('after', [], places));
  assert.deepEqual(readJson(places.recordings.after)[TWO], { error: 'bru wrote no report (status 3): no report for SIM_SALE_TWO_38\n' });

  const second = said(t, () => replay.compare(places));
  assert.equal(second.value, 1);
  assert.equal(second.out, [
    'SIM_REFUND_ONE_37: 4 checks, 0 failed → 4 checks, 1 failed',
    'SIM_REFUND_ONE_37: check 4 differs:',
    '    - ["02. POST Booking","the price","pass"]',
    '    + ["02. POST Booking","the price","fail"]',
    'SIM_SALE_TWO_38: did not run in the second recording: bru wrote no report (status 3): no report for SIM_SALE_TWO_38',
    '',
  ].join('\n'));
  assert.equal(second.err, '');

  // The other way round: it is the first recording that holds the error.
  fs.copyFileSync(places.recordings.after, places.recordings.before);
  stubDoes(places);
  said(t, () => replay.record('after', [], places));
  const first = said(t, () => replay.compare(places));
  assert.equal(first.value, 1);
  assert.equal(first.out.split('\n').at(-2), 'SIM_SALE_TWO_38: did not run in the first recording: bru wrote no report (status 3): no report for SIM_SALE_TWO_38');
});

test('#1515: compare says which scenarios did not run in either recording, for the same reason: no difference, and not compared', (t) => {
  const places = tree();
  stubDoes(places, { silent: [TWO, OTHER] });
  said(t, () => replay.record('before', [], places));
  said(t, () => replay.record('after', [], places));
  const same = said(t, () => replay.compare(places));
  assert.equal(same.value, 0);
  assert.equal(same.out, [
    'The two recordings are the same (3 scenarios).',
    'Not compared: 2 scenario(s) that did not run in either recording, for the same reason: SIM_REFUND_ONE_37, SIM_SALE_TWO_38',
    '',
  ].join('\n'));

  // Said after the differences too.
  stubDoes(places, { silent: [TWO], failing: [ONE] });
  said(t, () => replay.record('after', [], places));
  const differs = said(t, () => replay.compare(places));
  assert.equal(differs.value, 1);
  assert.equal(differs.out, [
    'SIM_REFUND_ONE_37: did not run in the first recording: bru wrote no report (status 3): no report for SIM_REFUND_ONE_37',
    'SIM_SALE_ONE_38: 4 checks, 0 failed → 4 checks, 1 failed',
    'SIM_SALE_ONE_38: check 4 differs:',
    '    - ["02. POST Booking","the price","pass"]',
    '    + ["02. POST Booking","the price","fail"]',
    'Not compared: 1 scenario(s) that did not run in either recording, for the same reason: SIM_SALE_TWO_38',
    '',
  ].join('\n'));
  assert.equal(differs.err, '');
});

test('catalogue: the entries against the last recording', (t) => {
  const places = tree();
  said(t, () => replay.record('after', [ONE, TWO], places));
  const agrees = said(t, () => replay.catalogue(places));
  assert.equal(agrees.value, 0);
  assert.equal(agrees.out, 'The catalogue agrees with replay/after.json (1 entries).\n');

  write(places.catalogueFile, JSON.stringify({ entries: [
    { code: 'OTST_ONE', source: ONE, checks: 5 },
    { code: 'OTST_OTHER', source: OTHER, checks: 4 },
  ] }));
  const drifts = said(t, () => replay.catalogue(places));
  assert.equal(drifts.value, 1);
  assert.equal(drifts.out, 'OTST_ONE: the catalogue says 5 checks, SIM_SALE_ONE_38 gave 4\nOTST_OTHER: SIM_REFUND_ONE_37 is not in the recording\n');
});

test('describe: the document of the last recording, written at its place', (t) => {
  const places = tree();
  stubDoes(places, { failing: [TWO] });
  said(t, () => replay.record('after', [], places));
  const { out, value } = said(t, () => replay.describe(places));
  assert.equal(value, undefined);
  assert.equal(out, `Wrote ${path.join('Documentation', 'Test_Coverage', 'OSCAR - Checks by scenario.md')} (3 scenarios).\n`);
  const text = fs.readFileSync(places.checksDocument, 'utf8');
  const { day } = readJson(places.about.after);
  assert.ok(text.startsWith('# OSCAR — Checks by scenario\n'), text.slice(0, 80));
  assert.ok(text.includes(`from a recording of 3 scenarios: collection TEST_V0.0.1, simulator 0.0.1, recorded on ${day}.`), text.slice(0, 400));
  assert.ok(text.includes('provider `gamma` · 4 checks · 0 failed · catalogue: `OTST_ONE`'));
  assert.ok(text.includes('provider `gamma` · 4 checks · 1 failed\n'));
  assert.ok(text.includes('provider `beta` · 4 checks · 0 failed\n'));
  assert.ok(text.includes('Failed checks:\n\n- 02. POST Booking: the price\n'));
});

test('coverage: every script of the library is listed, the ones no run loaded too', (t) => {
  const places = tree();
  said(t, () => replay.record('after', [ONE, TWO], places));
  const { out } = said(t, () => replay.coverage(places));
  assert.match(out, /^ {3}0\.0 % {2}never loaded {2}never\.js$/m);
  assert.doesNotMatch(out, /notes\.txt/);
  assert.match(out, / % of the lines of the \d loaded file\(s\) ran; \d file\(s\) never loaded\.\n$/);
});

// What coverage says of a tree once a scenario ran: the two lines of code of
// loaded.js ran, and no run loaded never.js.
const COVERAGE_OF_THE_TREE = [
  ' 100.0 %  2/2  loaded.js',
  '   0.0 %  never loaded  never.js',
  '100.0 % of the lines of the 1 loaded file(s) ran; 1 file(s) never loaded.',
  '',
].join('\n');

// #1515: on Windows too. A file's address in V8's coverage is a URL: it has
// forward slashes there as well, and the script looked for the library's
// folder written with the system's separator, so it recognised no file.
test('coverage: a file the runs loaded is counted line by line', (t) => {
  const places = tree();
  said(t, () => replay.record('after', [ONE, TWO], places));
  const { out } = said(t, () => replay.coverage(places));
  assert.equal(out, COVERAGE_OF_THE_TREE);
});

// An address writes a space and an accented letter as %20 and %C3%A9: the
// file is opened at the path they stand for.
test('#1515: coverage in a repository whose path holds a space and an accented letter', (t) => {
  const places = tree(path.join(tempDir(), 'a tree of été'));
  said(t, () => replay.record('after', [ONE], places));
  const addresses = fs.readdirSync(places.coverage)
    .flatMap((file) => readJson(path.join(places.coverage, file)).result)
    .map((script) => script.url)
    .filter((url) => url.endsWith('/library-bruno/loaded.js'));
  assert.equal(addresses.length, 1);
  assert.match(addresses[0], /^file:\/\/\/.*\/a%20tree%20of%20%C3%A9t%C3%A9\/Bruno_Collection\/library-bruno\/loaded\.js$/);
  const { out } = said(t, () => replay.coverage(places));
  assert.equal(out, COVERAGE_OF_THE_TREE);
});

test('the Bruno CLI: the one REPLAY_BRU_JS names when it is there, else the one installed in Oscar_Server/bruno-cli', (t) => {
  const places = tree();
  const installed = path.join(places.root, 'Oscar_Server', 'bruno-cli', 'node_modules', '@usebruno', 'cli', 'bin', 'bru.js');
  write(installed, fs.readFileSync(STUB));
  assert.equal(replay.bruScript(places.root), STUB);
  try {
    process.env.REPLAY_BRU_JS = path.join(places.root, 'not-there.js');
    assert.equal(replay.bruScript(places.root), installed);
    delete process.env.REPLAY_BRU_JS;
    assert.equal(replay.bruScript(places.root), installed);
    // A run goes through it.
    said(t, () => replay.record('before', [ONE], places));
    assert.deepEqual(readJson(places.recordings.before), { [ONE]: recordOf(ONE) });
  } finally {
    process.env.REPLAY_BRU_JS = STUB;
  }
});

test('run as a program: the usage and status 2 for no command, and for a recording that is neither', () => {
  const none = spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8' });
  assert.equal(none.status, 2);
  assert.equal(none.stdout, '');
  assert.equal(none.stderr, 'usage: replay.js record before|after [CODE ...] | compare | coverage | catalogue | describe\n');
  // Refused before anything is read or written.
  const neither = spawnSync(process.execPath, [SCRIPT, 'record', 'sometime'], { encoding: 'utf8' });
  assert.equal(neither.status, 2);
  assert.equal(neither.stderr, 'record what: before or after\n');
});
