// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

// #221: a run's results file is read in parts. Its size is the provider's
// answers', up to the ceiling of a run's file; decrypted and parsed whole it
// held the server's thread for its whole length and took several times its
// size in memory. The rows stored are the same whichever way an entry is read:
// kept parsed, or read again from its place in the file when it is stored.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { randomUUID: uuidv4 } = crypto;
const dbModule = require('../../src/db/db');
const { run, get, all, colDecrypt } = dbModule;
const { encryptToFile } = require('../../src/utils/at-rest');
const { byteBudget } = require('../../src/utils/byteBudget');
const {
  extractStructuredResults, KEEP_BYTES, SMALL_FILE_BYTES, WHOLE_FILE_BYTES, RESULTS_BYTES_AT_ONCE,
} = require('../../src/reports/structureResults');

const ARTIFACTS_DIR = path.resolve(__dirname, '../../data/artifacts');
const companyId = uuidv4();
const userId = uuidv4();
const runIds = [];

beforeAll(() => {
  run(`INSERT INTO companies (id, name, slug) VALUES (?, 'Results Parts', ?)`, [companyId, `results-parts-${companyId.slice(0, 8)}`]);
  run(`INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, 'x', 'test_manager')`,
    [userId, companyId, `parts-${userId.slice(0, 8)}@results-parts-test.com`]);
});

afterAll(() => {
  for (const id of runIds) {
    for (const table of ['run_assertions', 'run_requests', 'run_suites']) run(`DELETE FROM ${table} WHERE run_id = ?`, [id]);
    run('DELETE FROM runs WHERE id = ?', [id]);
    fs.rmSync(path.join(ARTIFACTS_DIR, id), { recursive: true, force: true });
  }
  run('DELETE FROM users WHERE id = ?', [userId]);
  run('DELETE FROM companies WHERE id = ?', [companyId]);
});

afterEach(() => jest.restoreAllMocks());

const TRICKY = 'Zürich → "Genève" \\ ] } , [ { 日本 🚆 \n\t end\\';

// The entries of a run: three suites that take turns, a token request and a
// skipped one that are not stored, an offer and the booking made from it,
// every kind of check, a request named by its file only.
function entries() {
  const entry = (suite, name, more = {}) => ({
    test: { filename: `${suite}/${name}.bru` },
    request: { method: 'GET', url: `https://vendor.example/osdm/${name.toLowerCase().replaceAll(' ', '-')}`, headers: { Accept: 'application/json', Authorization: 'Bearer abcdefghijklmnopqrstuvwxyz0123456789' } },
    response: { status: 200, data: { note: TRICKY, list: [1, [2, { deep: TRICKY }]] }, headers: [{ name: 'Content-Type', value: 'application/json' }] },
    runDuration: 0.25,
    name,
    path: `PARTS_SCENARIO/${suite}/${name}`,
    testResults: [{ description: `${name} answers 200`, status: 'pass' }],
    ...more,
  });
  return [
    entry('00-Auth', 'POST Access Token', { request: { method: 'POST', url: 'https://vendor.example/oauth/token' } }),
    entry('01-System', 'GET Version'),
    entry('02-Common', 'POST Offers', {
      request: { method: 'POST', url: 'https://vendor.example/osdm/offers', data: { text: TRICKY } },
      preRequestTestResults: [{ description: 'the request has a trip', status: 'pass' }],
      postResponseTestResults: [{ description: 'an offer is "returned" ] }', status: 'fail', error: `expected ${TRICKY}` }],
      assertionResults: [{ lhsExpr: 'res.status', operator: 'eq', rhsExpr: '200', status: 'pass' }],
    }),
    entry('01-System', 'GET Coach', { response: { status: 404, data: 'not found' } }),
    entry('03-Booking', 'POST Bookings', { request: { method: 'POST', url: 'https://vendor.example/osdm/bookings', data: { offerId: 'o-1' } }, testResults: [] }),
    entry('02-Common', 'GET Skipped', { skipped: true }),
    entry('02-Common', 'GET Also Skipped', { status: 'skipped' }),
    { test: { filename: '03-Booking/06. GET Fulfillments.bru' }, request: { method: 'GET', url: 'https://vendor.example/osdm/fulfillments' }, response: { status: 200, data: TRICKY }, testResults: [{ description: 'documents', status: 'pass' }, { description: 'a script', status: 'fail', isScriptError: true }] },
    entry('01-System', 'GET Zones', { response: { status: 500, data: { title: 'x'.repeat(2000) } }, testResults: [{ description: 'zones', status: 'fail', message: 'no zones' }] }),
  ];
}

// The file the Bruno CLI writes of those entries.
const cliFile = (list, indent = 2) => JSON.stringify([{ iterationIndex: 0, results: list, summary: { totalRequests: list.length } }], null, indent);

function seededRun(text, { scenario = 'PARTS_SCENARIO' } = {}) {
  const id = uuidv4();
  runIds.push(id);
  run(`INSERT INTO runs (id, company_id, user_id, status, scenario_code) VALUES (?, ?, ?, 'RUNNING', ?)`, [id, companyId, userId, scenario]);
  fs.mkdirSync(path.join(ARTIFACTS_DIR, id), { recursive: true });
  encryptToFile(text, path.join(ARTIFACTS_DIR, id, '.bru_results.json'));
  return id;
}

const countOf = (table, runId) => get(`SELECT COUNT(*) AS n FROM ${table} WHERE run_id = ?`, [runId]).n;

// Everything the run stored, without what differs from one run to the next:
// ids are given as places in the run.
function rowsOf(runId) {
  const suites = all('SELECT id, scenario_name, suite_name, total, passed, failed, skipped, pass_rate, duration_ms FROM run_suites WHERE run_id = ? ORDER BY id', [runId]);
  const requests = all('SELECT * FROM run_requests WHERE run_id = ? ORDER BY id', [runId]);
  const checks = all('SELECT * FROM run_assertions WHERE run_id = ? ORDER BY id', [runId]);
  const suiteAt = new Map(suites.map((s, i) => [s.id, i]));
  const requestAt = new Map(requests.map((r, i) => [r.id, i]));
  const place = (map, id) => (id === null || id === undefined ? null : map.get(id));
  return {
    suites: suites.map(({ id: _id, ...rest }) => rest),
    requests: requests.map((r) => ({
      suite: place(suiteAt, r.suite_id), parent: place(requestAt, r.parent_request_id),
      request_name: r.request_name, http_method: r.http_method, http_url: r.http_url, http_status: r.http_status, duration_ms: r.duration_ms,
      context: colDecrypt(r.context), request_body: colDecrypt(r.request_body), request_headers: colDecrypt(r.request_headers),
      response_body: colDecrypt(r.response_body), response_headers: colDecrypt(r.response_headers),
      total: r.total, passed: r.passed, failed: r.failed, result: r.result, vendor_capability: r.vendor_capability,
    })),
    checks: checks.map((c) => ({
      request: place(requestAt, c.request_id), suite: place(suiteAt, c.suite_id),
      assertion_key: c.assertion_key, assertion_name: c.assertion_name, type: c.type, category: c.category, domain: c.domain,
      offer_part: c.offer_part, severity: c.severity, passed: c.passed, error_msg: c.error_msg,
      expected_value: c.expected_value, actual_value: c.actual_value, parameterized: c.parameterized,
    })),
  };
}

// Stored in parts whatever the file's size, unless `options` say otherwise.
async function stored(text, options = {}) {
  const runId = seededRun(text);
  const counts = await extractStructuredResults(runId, companyId, { sliceMs: 0, smallBytes: 0, ...options });
  return { runId, counts, rows: rowsOf(runId) };
}

// How many times an entry of the file is parsed: the calls of JSON.parse on a
// text that begins as an entry does.
function entryParses() {
  const real = JSON.parse;
  const seen = { n: 0 };
  jest.spyOn(JSON, 'parse').mockImplementation((text, ...rest) => {
    if (typeof text === 'string' && /^\s*\{\s*"test"/.test(text)) seen.n++;
    return real(text, ...rest);
  });
  return seen;
}

describe('the sizes', () => {
  test('a file is parsed whole up to 1 MB, 8 MB of a larger one are kept parsed, a file not laid out as a list is parsed whole up to 16 MB, 256 MB of results files are in memory at one time', () => {
    expect(SMALL_FILE_BYTES).toBe(1024 * 1024);
    expect(KEEP_BYTES).toBe(8 * 1024 * 1024);
    expect(WHOLE_FILE_BYTES).toBe(16 * 1024 * 1024);
    expect(RESULTS_BYTES_AT_ONCE).toBe(256 * 1024 * 1024);
  });
});

describe('the rows stored are those of the file', () => {
  test('what a run stores: its suites in the order of their first request, its requests, their checks and their parents', async () => {
    const { counts, rows } = await stored(cliFile(entries()));
    expect(counts).toEqual({ suites: 3, requests: 6, assertions: 9 });
    expect(rows.suites.map((s) => [s.scenario_name, s.suite_name, s.total, s.passed, s.failed])).toEqual([
      ['PARTS_SCENARIO', '01-System', 3, 2, 1],
      ['PARTS_SCENARIO', '02-Common', 4, 3, 1],
      ['PARTS_SCENARIO', '03-Booking', 2, 1, 1],
    ]);
    expect(rows.requests.map((r) => [r.suite, r.request_name, r.http_status, r.result, r.parent])).toEqual([
      [0, 'GET Version', 200, 'PASS', null],
      [0, 'GET Coach', 404, 'PASS', null],
      [0, 'GET Zones', 500, 'FAIL', null],
      [1, 'POST Offers', 200, 'FAIL', null],
      // The booking's parent is the offer request, stored before it.
      [2, 'POST Bookings', 200, 'SKIP', 3],
      // And the fulfilments' parent is the booking.
      [2, '06. GET Fulfillments', 200, 'FAIL', 4],
    ]);
    // A text with every mark of JSON in it is kept as it was written.
    expect(JSON.parse(rows.requests[0].response_body).note).toBe(TRICKY);
    expect(JSON.parse(rows.requests[3].request_body).text).toBe(TRICKY);
    expect(rows.checks.find((c) => c.assertion_name.startsWith('an offer is')).error_msg).toBe(`expected ${TRICKY}`);
    // The credential of a header is masked, as before.
    expect(rows.requests[0].request_headers).not.toContain('abcdefghijklmnopqrstuvwxyz0123456789');
  });

  test('the same rows whether an entry is kept parsed or read again from its place', async () => {
    const text = cliFile(entries());
    const kept = await stored(text);
    const readAgain = await stored(text, { keepBytes: 0 });
    const some = await stored(text, { keepBytes: 1500 });
    expect(kept.rows.requests).toHaveLength(6);
    expect(readAgain.rows).toEqual(kept.rows);
    expect(some.rows).toEqual(kept.rows);
    expect(readAgain.counts).toEqual(kept.counts);
  });

  test('an entry is parsed once when it is kept, twice past what is kept', async () => {
    const list = entries();
    const text = cliFile(list);
    const seen = entryParses();
    await stored(text);
    expect(seen.n).toBe(list.length);
    seen.n = 0;
    await stored(text, { keepBytes: 0 });
    // Every entry to place it, then the six that are stored.
    expect(seen.n).toBe(list.length + 6);
    seen.n = 0;
    // On one line an entry holds the bytes of its JSON. The first two entries
    // fit in what is kept, to the byte; one of them is stored.
    const two = Buffer.byteLength(JSON.stringify(list[0])) + Buffer.byteLength(JSON.stringify(list[1]));
    await stored(cliFile(list, 0), { keepBytes: two });
    expect(seen.n).toBe(list.length + 5);
    seen.n = 0;
    await stored(cliFile(list, 0), { keepBytes: two - 1 });
    expect(seen.n).toBe(list.length + 6);
  });

  test('a small file is parsed whole, as before: the same rows, and no entry parsed on its own', async () => {
    const text = cliFile(entries());
    const reference = await stored(text);
    const size = Buffer.byteLength(text);
    const seen = entryParses();
    // At its size exactly a file is small; one byte under, it is read in parts.
    const whole = await stored(text, { smallBytes: size });
    expect(seen.n).toBe(0);
    expect(whole.rows).toEqual(reference.rows);
    const byDefault = await stored(text, { smallBytes: undefined });
    expect(seen.n).toBe(0);
    expect(byDefault.rows).toEqual(reference.rows);
    await stored(text, { smallBytes: size - 1 });
    expect(seen.n).toBe(entries().length);
  });

  test.each([
    ['written on one line', (list) => cliFile(list, 0)],
    ['indented by a tab', (list) => cliFile(list, '\t')],
    ['a list of entries', (list) => JSON.stringify(list, null, 2)],
    ['an object with results', (list) => JSON.stringify({ summary: {}, results: list })],
    ['an object with testResults', (list) => JSON.stringify({ testResults: list }, null, 1)],
    ['a second iteration after the first, which is the one read', (list) => JSON.stringify([{ iterationIndex: 0, results: list }, { iterationIndex: 1, results: [list[1]] }])],
  ])('the same rows for a file %s', async (_what, write) => {
    const reference = await stored(cliFile(entries()));
    for (const keepBytes of [KEEP_BYTES, 0]) {
      const other = await stored(write(entries()), { keepBytes });
      expect(other.rows).toEqual(reference.rows);
    }
  });

  test('a file that is not laid out as a list of entries is parsed whole, as every file was, when it is small', async () => {
    const reference = await stored(cliFile(entries()));
    // The results come after more than the start of the file that is looked at.
    const far = JSON.stringify([{ note: 'x'.repeat(1200000), results: entries() }]);
    const seen = entryParses();
    const other = await stored(far, { keepBytes: 0 });
    expect(other.rows).toEqual(reference.rows);
    // Parsed whole: no entry is parsed on its own.
    expect(seen.n).toBe(0);
  });

  test('and is not read when it is large: the run stores nothing and the reason is said', async () => {
    const far = JSON.stringify([{ note: 'x'.repeat(WHOLE_FILE_BYTES), results: entries() }]);
    const runId = seededRun(far);
    await expect(extractStructuredResults(runId, companyId)).rejects.toThrow('The results file is not laid out as a list of requests: a file of that kind is read up to 16 MB.');
    for (const table of ['run_suites', 'run_requests', 'run_assertions']) expect(countOf(table, runId)).toBe(0);
  });

  test('a request longer than the longest read in one piece: the run stores nothing and the reason is said', async () => {
    const list = entries();
    list[3].response.data = 'x'.repeat(16 * 1024 * 1024);
    const runId = seededRun(cliFile(list, 0));
    await expect(extractStructuredResults(runId, companyId)).rejects.toThrow('One request of the run holds more than 16 MB with its answer: a request that long is not read.');
    for (const table of ['run_suites', 'run_requests', 'run_assertions']) expect(countOf(table, runId)).toBe(0);
  });

  test('a file cut before its list ends, or with an entry that is not JSON: nothing is stored', async () => {
    const text = cliFile(entries(), 0);
    for (const broken of [text.slice(0, text.length - 200), text.replace('"GET Zones"', 'GET Zones')]) {
      const runId = seededRun(broken);
      await expect(extractStructuredResults(runId, companyId, { sliceMs: 0, smallBytes: 0 })).rejects.toThrow();
      for (const table of ['run_suites', 'run_requests', 'run_assertions']) expect(countOf(table, runId)).toBe(0);
    }
  });

  test('a file whose requests are all left out stores nothing, without an error', async () => {
    const list = entries().filter((e) => e.skipped || e.status === 'skipped' || /token/.test(e.request?.url || ''));
    expect(list).toHaveLength(3);
    const { counts, rows } = await stored(cliFile(list));
    expect(counts).toEqual({ suites: 0, requests: 0, assertions: 0 });
    expect(rows.suites).toEqual([]);
    // And so does a file that holds no entry at all.
    expect((await stored(cliFile([]))).counts).toEqual({ suites: 0, requests: 0, assertions: 0 });
    expect((await stored('[]')).counts).toEqual({ suites: 0, requests: 0, assertions: 0 });
  });

  test('a file above the ceiling of a run\'s file is not read', async () => {
    const runId = seededRun(cliFile(entries()));
    // A file of that length without its bytes: the size is all that is looked at.
    fs.truncateSync(path.join(ARTIFACTS_DIR, runId, '.bru_results.json'), 100 * 1024 * 1024 + 35);
    let size = null;
    let pieces = 0;
    await expect(extractStructuredResults(runId, companyId, { onFileRead: (bytes) => { size = bytes; }, timeRead: (fn) => { pieces++; return fn(); } }))
      .rejects.toThrow(`The file holds ${100 * 1024 * 1024 + 35} bytes, more than the ${100 * 1024 * 1024 + 34} that are read.`);
    // Its size is said, as any file's; none of it is read.
    expect(size).toBe(100 * 1024 * 1024 + 35);
    expect(pieces).toBe(0);
  });
});

describe('the reading leaves the thread to the other requests', () => {
  // Entries far enough apart for the file to be looked at in several parts.
  function largeEntries(n) {
    return Array.from({ length: n }, (_, i) => ({
      test: { filename: `02-Common/GET Thing ${i}.bru` },
      request: { method: 'GET', url: `https://vendor.example/osdm/things/${i}` },
      response: { status: 200, data: { text: `${i}-`.repeat(150000) } },
      name: `GET Thing ${i}`,
      testResults: [{ description: `thing ${i}`, status: 'pass' }],
    }));
  }

  test('every piece of the reading is run by timeRead, and no entry is parsed outside it or a slice of the storing', async () => {
    const runId = seededRun(cliFile(largeEntries(6), 0));
    const real = JSON.parse;
    let inside = 0;
    let outside = 0;
    jest.spyOn(JSON, 'parse').mockImplementation((text, ...rest) => {
      if (typeof text === 'string' && text.length > 100000 && inside === 0) outside++;
      return real(text, ...rest);
    });
    const timed = (fn) => {
      inside++;
      try { return fn(); } finally { inside--; }
    };
    // The cipher's calls on the file's parts too: a part is 1 MB, a row's column far less.
    const realUpdate = crypto.Decipheriv.prototype.update;
    let partsDecrypted = 0;
    jest.spyOn(crypto.Decipheriv.prototype, 'update').mockImplementation(function counted(piece, ...rest) {
      if (piece.length > 500000) {
        partsDecrypted++;
        if (inside === 0) outside++;
      }
      return realUpdate.call(this, piece, ...rest);
    });
    let reads = 0;
    const counts = await extractStructuredResults(runId, companyId, {
      sliceMs: 0, keepBytes: 0, timeRead: (fn) => { reads++; return timed(fn); }, timeSlice: timed,
    });
    expect(counts).toEqual({ suites: 1, requests: 6, assertions: 6 });
    expect(partsDecrypted).toBeGreaterThanOrEqual(2);
    expect(outside).toBe(0);
    // The file is some 3 MB: its parts decrypted, then its parts looked at.
    expect(reads).toBeGreaterThan(12);
  });

  test('other requests are served between two pieces of the reading', async () => {
    const runId = seededRun(cliFile(largeEntries(8), 0));
    let turnsWhileReading = 0;
    let reading = true;
    const turn = () => { if (reading) { turnsWhileReading++; setImmediate(turn); } };
    setImmediate(turn);
    await extractStructuredResults(runId, companyId, { sliceMs: 0, timeSlice: (fn) => { reading = false; return fn(); } });
    reading = false;
    // Some 4 MB: at least a turn a part decrypted and a part looked at.
    expect(turnsWhileReading).toBeGreaterThan(12);
    expect(countOf('run_requests', runId)).toBe(8);
  });

  test('a slice of the reading stops once its time is spent', async () => {
    const runId = seededRun(cliFile(largeEntries(8), 0));
    let reads = 0;
    await extractStructuredResults(runId, companyId, { sliceMs: 1e9, timeRead: (fn) => { reads++; return fn(); } });
    const inOneSlice = reads;
    const again = seededRun(cliFile(largeEntries(8), 0));
    reads = 0;
    await extractStructuredResults(again, companyId, { sliceMs: 0, timeRead: (fn) => { reads++; return fn(); } });
    // With no time to spend, each part looked at is a slice of its own.
    expect(reads).toBeGreaterThan(inOneSlice + 8);
  });
});

describe('the results files in memory at one time', () => {
  test('a run takes the size of its file before it reads it, and gives it back once its results are stored', async () => {
    const runId = seededRun(cliFile(entries()));
    const size = fs.statSync(path.join(ARTIFACTS_DIR, runId, '.bru_results.json')).size;
    const room = byteBudget(10 * size);
    const taken = [];
    const take = room.take.bind(room);
    let heldWhenRead = null;
    let heldWhileStoring = null;
    await extractStructuredResults(runId, companyId, {
      room: { take: (bytes) => { taken.push(bytes); return take(bytes); } },
      onFileRead: () => { heldWhenRead = room.held; },
      timeSlice: (fn) => { heldWhileStoring = room.held; return fn(); },
    });
    expect(taken).toEqual([size]);
    expect(heldWhenRead).toBe(size);
    expect(heldWhileStoring).toBe(size);
    expect(room.held).toBe(0);
  });

  test('past the budget the next run waits: its file is read once the first run\'s results are stored', async () => {
    const room = byteBudget(1);
    const first = seededRun(cliFile(entries()));
    const second = seededRun(cliFile(entries()));
    // The order is made here (#1666). A run asks for its room after a stat of
    // its file, and which of two stats started in the same turn ends first is
    // not ours to say: started together, the second run was at times let in
    // first, and this test failed. So the second run starts once the first
    // holds its room, and the first reads its file once the second has asked
    // for its own.
    let firstHolds;
    let secondAsks;
    const firstHoldsItsRoom = new Promise((resolve) => { firstHolds = resolve; });
    const secondAsked = new Promise((resolve) => { secondAsks = resolve; });
    let secondRead = false;
    let readWhileTheFirstStored = false;
    let slicesWithTheSecondWaiting = 0;
    let firstSlices = 0;
    let storedWhenSecondRead = null;
    const one = extractStructuredResults(first, companyId, {
      room: {
        take: async (bytes) => {
          const giveBack = await room.take(bytes);
          firstHolds();
          await secondAsked;
          return giveBack;
        },
      },
      sliceMs: 0,
      timeSlice: (fn) => {
        firstSlices++;
        if (secondRead) readWhileTheFirstStored = true;
        if (room.waiting === 1) slicesWithTheSecondWaiting++;
        return fn();
      },
    });
    await firstHoldsItsRoom;
    const two = extractStructuredResults(second, companyId, {
      room: {
        take: (bytes) => {
          const asked = room.take(bytes);
          secondAsks();
          return asked;
        },
      },
      sliceMs: 0,
      onFileRead: () => {
        secondRead = true;
        storedWhenSecondRead = { requests: countOf('run_requests', first), checks: countOf('run_assertions', first), held: room.held };
      },
    });
    await Promise.all([one, two]);
    // The first run stored in several slices, with turns between them. The
    // second waited for its room during every one of them, and did not read
    // its file in any of those turns.
    expect(firstSlices).toBeGreaterThan(6);
    expect(slicesWithTheSecondWaiting).toBe(firstSlices);
    expect(readWhileTheFirstStored).toBe(false);
    const size = fs.statSync(path.join(ARTIFACTS_DIR, second, '.bru_results.json')).size;
    expect(storedWhenSecondRead).toEqual({ requests: 6, checks: 9, held: size });
    expect(countOf('run_requests', second)).toBe(6);
    expect(room.held).toBe(0);
  });

  test('the room is given back when the results cannot be stored, and when the file holds none', async () => {
    const room = byteBudget(1);
    const text = cliFile(entries(), 0);
    const broken = seededRun(text.slice(0, text.length - 50));
    await expect(extractStructuredResults(broken, companyId, { room, smallBytes: 0 })).rejects.toThrow('The results file ends before its list of entries does.');
    expect(room.held).toBe(0);
    const failing = seededRun(text);
    await expect(extractStructuredResults(failing, companyId, { room, timeSlice: () => { throw new Error('slice failed'); } })).rejects.toThrow('slice failed');
    expect(room.held).toBe(0);
    const none = seededRun('[]');
    await extractStructuredResults(none, companyId, { room });
    expect(room.held).toBe(0);
    // A run without a file takes no room.
    const without = uuidv4();
    const taken = [];
    await extractStructuredResults(without, companyId, { room: { take: (bytes) => { taken.push(bytes); return room.take(bytes); } } });
    expect(taken).toEqual([]);
  });
});
