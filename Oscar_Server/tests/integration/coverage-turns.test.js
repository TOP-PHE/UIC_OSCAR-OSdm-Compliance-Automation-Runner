// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * coverage-turns.test.js — a coverage report is built in turns, and reads a
 * finished run once (P4 of the #221 review).
 *
 * buildCoverage() makes three views of the same runs. Between them, as
 * between two readings of runs, the thread is given back: the server's one
 * thread serves every page and every run. And what a finished run holds is
 * kept (api/helpers/coverageRuns.js), while which runs a report reads is
 * asked at each report: a new run, or a run taken away, shows at once.
 */

// The three views say when they start: the real functions, behind a note.
const mockOrder = [];
const mockNoted = (path, name, label) => {
  const real = jest.requireActual(path);
  return { ...real, [name]: (...args) => { mockOrder.push(label); return real[name](...args); } };
};
jest.mock('../../src/utils/frameworkCoverage', () => mockNoted('../../src/utils/frameworkCoverage', 'coverageOf', 'functions'));
jest.mock('../../src/utils/coverageMatrix', () => mockNoted('../../src/utils/coverageMatrix', 'coverageMatrixOf', 'matrix'));
jest.mock('../../src/utils/capabilityCoverage', () => mockNoted('../../src/utils/capabilityCoverage', 'capabilityCoverageOf', 'capability'));

const fs = require('fs');
const { randomUUID } = require('node:crypto');
const { run, get, colEncrypt } = require('../../src/db/db');
const { writeDatafile } = require('../../src/utils/datafileWrite');
const { buildCoverage } = require('../../src/api/routes/company-coverage');
const { forgetRunParts, keptRunParts } = require('../../src/api/helpers/coverageRuns');

const tag = randomUUID().slice(0, 8);
const companyId = randomUUID();
const user = { id: randomUUID(), role: 'test_manager', email: `tm-${tag}@cov-turns.example`, companyId };
const CODES = ['TURN_SALE', 'TURN_REFUND', 'TURN_EXCHANGE'];
const TYPES = { TURN_SALE: 'SALE', TURN_REFUND: 'REFUND', TURN_EXCHANGE: 'EXCHANGE' };

let minute = 0;
function addRun(code, status, failed, { state = status } = {}) {
  const id = randomUUID();
  minute += 1;
  const at = `2026-12-10 10:${String(minute).padStart(2, '0')}:00`;
  run('INSERT INTO runs (id, company_id, user_id, status, scenario_code, queued_at, completed_at, warn_lines_kept) VALUES (?, ?, ?, ?, ?, ?, ?, 1)',
    [id, companyId, user.id, state, code, at, at]);
  const suite = run('INSERT INTO run_suites (run_id, company_id, scenario_name, suite_name) VALUES (?, ?, ?, ?)', [id, companyId, code, 's']).lastInsertRowid;
  const request = run("INSERT INTO run_requests (suite_id, run_id, company_id, request_name, http_status) VALUES (?, ?, ?, '01. POST Get Offer', 200)", [suite, id, companyId]).lastInsertRowid;
  for (let i = 0; i < 4; i += 1) {
    run(`INSERT INTO run_assertions (request_id, suite_id, run_id, company_id, assertion_key, assertion_name, type, passed)
         VALUES (?, ?, ?, ?, ?, ?, 'test', ?)`, [request, suite, id, companyId, `k${i}`, `check ${i}`, i < failed ? 0 : 1]);
  }
  return id;
}
const report = async () => JSON.stringify(await buildCoverage(companyId, 3650, user));
const saleOf = (text) => JSON.parse(text).functions.find((f) => f.id === 'salesFlow:SALE').scenarios.find((s) => s.code === 'TURN_SALE');

beforeAll(async () => {
  run('INSERT INTO companies (id, name, slug) VALUES (?, ?, ?)', [companyId, 'Turns', `cov-turns-${tag}`]);
  run("INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, 'x', 'test_manager')", [user.id, companyId, user.email]);
  await writeDatafile({ id: companyId, slug: `cov-turns-${tag}` }, {
    scenariosToRun: CODES,
    scenarios: CODES.map((code) => ({ code, scenarioType: TYPES[code], tripRequirementId: 1, passengersListId: 1, shared: true, created_by: user.email })),
    tripRequirements: [{ id: 1, tripType: 'SEARCH', trip: { origin: 'urn:a', destination: 'urn:b' } }],
    passengersList: [{ id: 1, passengers: [{ type: 'PERSON' }] }],
  });
  run('INSERT INTO test_frameworks (id, company_id, config) VALUES (?, ?, ?)',
    [randomUUID(), companyId, colEncrypt(JSON.stringify({ salesFlows: ['SALE', 'REFUND_FULL', 'EXCHANGE_FULL'] }))]);
  for (const code of CODES) addRun(code, 'COMPLETED', 0);
});

beforeEach(() => { forgetRunParts(); mockOrder.length = 0; });

afterAll(() => {
  const row = get('SELECT datafile_path FROM companies WHERE id = ?', [companyId]);
  if (row?.datafile_path) fs.rmSync(row.datafile_path, { force: true });
  run('DELETE FROM companies WHERE id = ?', [companyId]);
  run('DELETE FROM users WHERE id = ?', [user.id]);
});

describe('a coverage report is built in turns', () => {
  test('the thread is given back between its three views', async () => {
    let on = true;
    const tick = () => { if (on) { mockOrder.push('turn'); setImmediate(tick); } };
    setImmediate(tick);
    await buildCoverage(companyId, 3650, user);
    on = false;
    const at = (label) => mockOrder.indexOf(label);
    expect(mockOrder.filter((x) => x !== 'turn')).toEqual(['functions', 'matrix', 'capability']);
    expect(mockOrder.slice(at('functions') + 1, at('matrix'))).toContain('turn');
    expect(mockOrder.slice(at('matrix') + 1, at('capability'))).toContain('turn');
  });
});

describe('a report reads a finished run once, and the list of runs each time', () => {
  test('asked twice, the second report reads no run again and says the same', async () => {
    const first = await report();
    expect(keptRunParts().entries).toBe(3);
    expect(saleOf(first)).toMatchObject({ result: 'passed', run: { passed: 4, failed: 0 } });
    const before = keptRunParts();
    expect(await report()).toBe(first);
    expect(keptRunParts()).toEqual(before);
  });

  test('a new run of a scenario is the one the next report reads', async () => {
    await report();
    const newer = addRun('TURN_SALE', 'FAILED', 2);
    const next = await report();
    expect(saleOf(next)).toMatchObject({ run: { id: newer, passed: 2, failed: 2 } });
    expect(keptRunParts().entries).toBe(4);
  });

  test('a run taken away leaves the report: the finished run before it stands', async () => {
    const earlier = addRun('TURN_SALE', 'FAILED', 1);
    const latest = addRun('TURN_SALE', 'FAILED', 3);
    expect(saleOf(await report())).toMatchObject({ run: { id: latest, failed: 3 } });
    run("UPDATE runs SET status = 'DELETION_REQUESTED', previous_status = 'FAILED' WHERE id = ?", [latest]);
    expect(saleOf(await report())).toMatchObject({ run: { id: earlier, passed: 3, failed: 1 } });
    // Given back, it is read again as it was.
    run("UPDATE runs SET status = 'FAILED', previous_status = NULL WHERE id = ?", [latest]);
    expect(saleOf(await report())).toMatchObject({ run: { id: latest, failed: 3 } });
  });

  test('a run still going is not a finished run: nothing of it is read or kept', async () => {
    await report();
    const kept = keptRunParts().entries;
    addRun('TURN_REFUND', 'COMPLETED', 4, { state: 'RUNNING' });
    const next = JSON.parse(await report());
    const refund = next.functions.find((f) => f.id === 'salesFlow:REFUND_FULL').scenarios.find((s) => s.code === 'TURN_REFUND');
    expect(refund).toMatchObject({ result: 'passed', run: { passed: 4, failed: 0 } });
    expect(keptRunParts().entries).toBe(kept);
  });
});
