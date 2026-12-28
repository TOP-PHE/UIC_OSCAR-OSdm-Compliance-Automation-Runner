// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * datafile-save-checks.test.js — what a writer of a data file checks before
 * it stores one, beside the "{{" rule (datafile-templates.test.js):
 *  - scenario codes and list ids are identifiers (datafileIdentifiers.js);
 *  - systemInfoParameters holds its listed keys only, in the save, in the
 *    run's copy and in the collection (systemInfoParameters.js);
 *  - every writer goes through saveChecksRefusal();
 *  - Test Config draws what it reads from the data through esc();
 *  - the OSDM endpoint is an address, never a template.
 */

const fs = require('node:fs');
const path = require('node:path');

const I = require('../../src/utils/datafileIdentifiers');
const P = require('../../src/utils/systemInfoParameters');
const { saveChecksRefusal } = require('../../src/utils/datafileSaveChecks');

const REPO = path.join(__dirname, '..', '..', '..');
const { pageScript } = require('../helpers/page-source');

const read = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf8');
const copy = (v) => JSON.parse(JSON.stringify(v));

function datafile() {
  return {
    scenarios: [
      { code: 'OTST_SALE_1ADT', tripRequirementId: 1, passengersListId: 10, purchaserListId: 100, requestedFulfillmentOptionsListId: 5 },
      { code: 'Sale (copy) é 2', tripRequirementId: '3604', passengersListId: 10, exchange: { tripRequirementId: 2 } },
    ],
    tripRequirements: [{ id: 1 }, { id: 2 }, { id: '3604' }],
    passengersList: [{ id: 10, passengers: [] }],
    purchaserList: [{ id: 100 }],
    requestedFulfillmentOptionsList: [{ id: 5 }],
    systemInfoParameters: { coachId: null, productId: 'P-1' },
  };
}

describe('a scenario code and a list id', () => {
  test('a code is plain text', () => {
    for (const fine of [undefined, null, 'OTST_SALE', 'Sale (copy) é 2', 'a.b-c:d/e', 'x'.repeat(200)]) expect(I.codeProblem(fine)).toBeNull();
    for (const marked of ['A<b>', 'A>', 'A"x', "A'x", 'A`x', 'A&amp;', 'A\nB', 'A\tB', `A${String.fromCodePoint(0)}`, `A${String.fromCodePoint(127)}`]) {
      expect([marked, I.codeProblem(marked)]).toEqual([marked, expect.stringContaining('a character a code cannot have')]);
    }
    expect(I.codeProblem('x'.repeat(201))).toContain('longer than 200');
    for (const notText of [7, {}, ['A'], true]) expect(I.codeProblem(notText)).toBe('is not text');
  });

  test('an id is a whole number or a short word', () => {
    for (const fine of [undefined, null, '', 0, 1, 3604, '3604', 'trip-1', 'a_b.c:d', 'x'.repeat(64)]) expect(I.idProblem(fine)).toBeNull();
    for (const bad of [1.5, Number.NaN, Infinity, 2 ** 60, '1 2', '1"><b>', 'x'.repeat(65), 'é', {}, [1], true]) {
      expect([String(bad), I.idProblem(bad) === null]).toEqual([String(bad), false]);
    }
  });

  test('a sound file has none; each place is named by its position, never its value', () => {
    expect(I.identifierProblems(datafile())).toEqual([]);
    const df = datafile();
    df.scenarios[1].code = 'X<img src=x onerror=alert(1)>';
    df.scenarios[0].passengersListId = '10"><script>';
    df.scenarios[1].exchange.tripRequirementId = { a: 1 };
    df.passengersList[0].id = '<b>';
    const found = I.identifierProblems(df);
    expect(found.map((p) => p.where).sort()).toEqual([
      'passengersList, entry 1, its id', 'scenario 1, passengersListId', 'scenario 2, its code', 'scenario 2, tripRequirementId',
    ]);
    const sentence = I.identifierRefusal(datafile(), df);
    expect(sentence).toContain('cannot be saved');
    for (const text of ['<img', '<script', '<b>', 'onerror']) expect(sentence).not.toContain(text);
  });

  test('what the stored file holds stays saveable; what a save adds is refused', () => {
    const stored = datafile();
    stored.scenarios[0].code = 'OLD <b>';
    stored.passengersList[0].id = 'ten ten';
    expect(I.identifierRefusal(stored, copy(stored))).toBeNull();
    const moved = copy(stored);
    moved.scenarios.reverse();                       // the same values, elsewhere
    expect(I.identifierRefusal(stored, moved)).toBeNull();
    const more = copy(stored);
    more.scenarios.push({ code: 'NEW <i>' });
    expect(I.identifierRefusal(stored, more)).toContain('scenario 3, its code');
    expect(I.identifierRefusal(null, stored)).toContain('scenario 1, its code');      // a first save, looked at whole
    expect(I.identifierRefusal(stored, null)).toBeNull();
  });

  test('more than five are counted, not listed; odd shapes do not throw', () => {
    const df = { scenarios: Array.from({ length: 9 }, (_, i) => ({ code: `<${i}>` })) };
    expect(I.identifierRefusal({}, df)).toContain('and 4 more');
    for (const odd of [null, undefined, 'text', 3, [], { scenarios: 'x' }, { scenarios: [null, 3, 'x'], passengersList: [null, 'x'] }]) {
      expect(I.identifierProblems(odd)).toEqual([]);
    }
  });

  test('9,000 scenarios are looked at in well under a second', () => {
    const df = datafile();
    df.scenarios = Array.from({ length: 9000 }, (_, i) => ({ code: `S_${i}`, tripRequirementId: i, passengersListId: 10 }));
    df.tripRequirements = Array.from({ length: 9000 }, (_, i) => ({ id: i }));
    const started = Date.now();
    expect(I.identifierRefusal(df, copy(df))).toBeNull();
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe('the Test Framework\'s overrule codes', () => {
  test('words only', () => {
    for (const fine of [{}, { iropsCodes: null }, { iropsCodes: {} }, { iropsCodes: { refund: ['PAYMENT_FAILURE', 'x_cze:FOO-1'], exchange: [] } }]) {
      expect(I.frameworkCodesProblem(fine)).toBeNull();
    }
    expect(I.frameworkCodesProblem({ iropsCodes: { refund: ['OK', 'A</option><script>'] } })).toContain('refund overrule code 2 is not a code');
    expect(I.frameworkCodesProblem({ iropsCodes: { exchange: [7] } })).toContain('exchange overrule code 1');
    expect(I.frameworkCodesProblem({ iropsCodes: { exchange: 'DISRUPTION' } })).toContain('are not a list');
    expect(I.frameworkCodesProblem({ iropsCodes: ['x'] })).toContain('not an object');
    expect(I.frameworkCodesProblem({ iropsCodes: { refund: ['A<b>'] } })).not.toContain('<b>');
  });

  test('the three writers of a framework check them', () => {
    for (const route of ['company-test-framework.js', 'company-checklist.js', 'company.js']) {
      expect([route, read(`Oscar_Server/src/api/routes/${route}`).includes('|| frameworkCodesProblem(')]).toEqual([route, true]);
    }
  });
});

describe('systemInfoParameters', () => {
  test('the listed keys, each null, a number or plain text', () => {
    expect(P.systemInfoProblems(datafile())).toEqual([]);
    for (const none of [{}, { systemInfoParameters: null }, { systemInfoParameters: {} }, null, 'x']) expect(P.systemInfoProblems(none)).toEqual([]);
    expect(P.systemInfoProblems({ systemInfoParameters: ['api_base'] })[0].problem).toContain('not an object');
    const planted = { systemInfoParameters: { coachId: 7, api_base: 'https://elsewhere.example', oscar_loopback_base: 'x', requestor: 'r', __intrusionTag: 't', access_token: 'a' } };
    expect(P.systemInfoProblems(planted).map((p) => p.key)).toEqual(['api_base', 'oscar_loopback_base', 'requestor', '__intrusionTag', 'access_token']);
    for (const bad of [{ a: 1 }, ['x'], true, 'x'.repeat(201), '{{process.env.OSCAR_ACCESS_TOKEN}}', 'a\nb']) {
      expect([JSON.stringify(bad).slice(0, 20), P.valueProblem(bad) === null]).toEqual([JSON.stringify(bad).slice(0, 20), false]);
    }
  });

  test('a save may not add a key or a value; what is stored stays saveable, and no value is repeated', () => {
    const stored = datafile();
    stored.systemInfoParameters.masterDataLayoutId = 'L-1';
    expect(P.systemInfoRefusal(stored, copy(stored))).toBeNull();
    const more = copy(stored);
    more.systemInfoParameters.api_base = 'https://elsewhere.example/secret-path';
    const sentence = P.systemInfoRefusal(stored, more);
    expect(sentence).toContain('"api_base" is not a system information parameter');
    expect(sentence).toContain('coachId, productId');
    expect(sentence).not.toContain('elsewhere.example');
    const changed = copy(stored);
    changed.systemInfoParameters.masterDataLayoutId = 'L-2';       // the old key, another value: an addition
    expect(P.systemInfoRefusal(stored, changed)).toContain('masterDataLayoutId');
    expect(P.systemInfoRefusal(null, stored)).toContain('masterDataLayoutId');
  });

  test('the run\'s copy carries the listed keys only', () => {
    const df = { scenarios: [], systemInfoParameters: { coachId: 'C-1', productId: { a: 1 }, api_base: 'https://x', __intrusionTag: 't' } };
    expect(P.withAllowedSystemInfo(df)).toBe(3);
    expect(df.systemInfoParameters).toEqual({ coachId: 'C-1' });
    const sound = datafile();
    expect(P.withAllowedSystemInfo(sound)).toBe(0);
    expect(sound).toEqual(datafile());
    const list = { systemInfoParameters: ['api_base'] };
    expect(P.withAllowedSystemInfo(list)).toBe(1);
    expect(list.systemInfoParameters).toEqual({});
    for (const none of [null, 'x', {}, { systemInfoParameters: null }]) expect(P.withAllowedSystemInfo(none)).toBe(0);
  });

  test('the list is the collection\'s, and the ids its by-id System Info requests read', () => {
    const before = { bru: globalThis.bru, logger: globalThis.validationLogger };
    globalThis.bru = { getEnvVar: () => null, setEnvVar: () => {} };
    let parser;
    try {
      parser = require(path.join(REPO, 'Bruno_Collection', 'library-bruno', 'scenarioParser.js'));
    } finally {
      globalThis.bru = before.bru;
    }
    expect([...parser.SYSTEM_INFO_KEYS]).toEqual([...P.SYSTEM_INFO_KEYS]);

    const dir = path.join(REPO, 'Bruno_Collection', '01-System Infos Requests');
    const read_ = new Set();
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.yml'))) {
      const url = /^\s*url:\s*"?([^"\n]+)/m.exec(fs.readFileSync(path.join(dir, file), 'utf8'));
      for (const m of (url ? url[1] : '').matchAll(/\{\{(\w+)\}\}/g)) read_.add(m[1]);
    }
    read_.delete('api_base');
    read_.delete('coachLayoutsResource');          // the collection's own, by OSDM version
    expect([...read_].sort()).toEqual([...P.SYSTEM_INFO_KEYS].sort());
    globalThis.validationLogger = before.logger;
  });

  test('the collection sets the listed keys only, and says what it left out', () => {
    const before = { bru: globalThis.bru, logger: globalThis.validationLogger };
    const set = [];
    const said = [];
    globalThis.bru = { getEnvVar: () => null, setEnvVar: (k, v) => set.push([k, v]) };
    try {
      const parser = require(path.join(REPO, 'Bruno_Collection', 'library-bruno', 'scenarioParser.js'));
      globalThis.validationLogger = (line) => said.push(line);       // displays.js put its own when loaded
      parser.setSystemInfoParameters({ systemInfoParameters: {
        coachId: null, productId: 7, api_base: 'https://elsewhere.example', oscar_loopback_base: 'x', __intrusionTag: 't',
      } });
      parser.setSystemInfoParameters({ systemInfoParameters: { coachId: '{{process.env.OSCAR_ACCESS_TOKEN}}', productId: { a: 1 } } });
      parser.setSystemInfoParameters({ systemInfoParameters: ['api_base'] });
      parser.setSystemInfoParameters({});
    } finally {
      globalThis.bru = before.bru;
      globalThis.validationLogger = before.logger;
    }
    expect(set).toEqual([['coachId', null], ['productId', '7']]);
    const warnings = said.filter((line) => line.startsWith('[WARNING]'));
    expect(warnings).toHaveLength(5);
    expect(warnings.join('\n')).toContain('"api_base" is not a system information parameter');
    expect(warnings.join('\n')).toContain('the value of "coachId" is a template');
    expect(said.join('\n')).not.toContain('elsewhere.example');
  });
});

describe('every writer of a data file', () => {
  test('one refusal for the three checks, in this order', () => {
    const stored = datafile();
    expect(saveChecksRefusal(stored, copy(stored))).toBeNull();
    const all = copy(stored);
    all.scenarios[0].label = `${'{'.repeat(2)}access_token}}`;
    all.scenarios[1].code = 'A<b>';
    all.systemInfoParameters.api_base = 'x';
    expect(saveChecksRefusal(stored, all)).toContain('contains "{{"');
    delete all.scenarios[0].label;
    expect(saveChecksRefusal(stored, all)).toContain('its code');
    all.scenarios[1].code = 'A';
    expect(saveChecksRefusal(stored, all)).toContain('systemInfoParameters');
  });

  test('the routes call saveChecksRefusal(), never one check alone', () => {
    const dir = path.join(REPO, 'Oscar_Server', 'src', 'api');
    const files = [];
    for (const sub of ['routes', 'helpers']) {
      for (const f of fs.readdirSync(path.join(dir, sub))) if (f.endsWith('.js')) files.push(path.join(dir, sub, f));
    }
    let calls = 0;
    for (const file of files) {
      const text = fs.readFileSync(file, 'utf8');
      expect([path.basename(file), /templatesAddedBy\(|[^A-Za-z]saveRefusal\(|identifierRefusal\(|systemInfoRefusal\(/.test(text)]).toEqual([path.basename(file), false]);
      calls += text.split('saveChecksRefusal(').length - 1;
    }
    // The save, the upload (and the configuration import through it), the
    // restore, the scenario copy, and the checklist's scenarios and trips (#1778).
    expect(calls).toBe(6);
  });
});

describe('Test Config draws what it reads through esc()', () => {
  const page = pageScript('scenarios');

  test('no code is shown in words without it', () => {
    expect(page.match(/\$\{\w+\.replaceAll\('_',\s?' '\)\}/g)).toBeNull();
    expect(page.match(/\$\{esc\(\w+\.replaceAll\('_',' '\)\)\}/g).length).toBeGreaterThanOrEqual(19);
  });

  test('the ids of a scenario\'s lists, a train set\'s classes, a family number and the framework\'s numbers', () => {
    for (const drawn of [
      'list #${esc(sc.passengersListId)}',
      'list #${esc(sc.requestedFulfillmentOptionsListId)}',
      "${esc((d.travelClasses||[]).join(', '))||'—'}",
      "${esc((d.serviceClasses||[]).join(', '))||'—'}",
      '<option value="${esc(g.n)}"',
      'age ${esc(ageRange.min)}-${esc(ageRange.max)}',
      'value="${esc(fw.concurrentSessionLimit || 1)}"',
      '<code>${esc(e.message)}</code>',
    ]) expect([drawn, page.includes(drawn)]).toEqual([drawn, true]);
    for (const raw of ['#${sc.passengersListId}', '#${sc.requestedFulfillmentOptionsListId}', "${(d.travelClasses||[]).join(', ')", "${(d.serviceClasses||[]).join(', ')"]) {
      expect([raw, page.includes(raw)]).toEqual([raw, false]);
    }
  });
});

describe('the OSDM endpoint is an address', () => {
  test('a Test Manager cannot store a template; a tester still echoes the stored value', () => {
    const { companyEndpointChange } = require('../../src/api/helpers/shared');
    const template = `https://osdm.example/v1/${'{'.repeat(2)}process.env.OSCAR_ACCESS_TOKEN}}`;
    expect(companyEndpointChange('test_manager', template, 'https://osdm.example/v1')).toMatchObject({ status: 400 });
    expect(companyEndpointChange('test_manager', ' https://osdm.example/v1 ', '')).toEqual({ write: 'https://osdm.example/v1' });
    expect(companyEndpointChange('tester', template, template)).toEqual({ write: null, echoed: true });
    expect(companyEndpointChange('tester', template, 'https://osdm.example/v1')).toMatchObject({ status: 403 });
  });

  test('a run is not started on a stored endpoint that holds one', () => {
    // The refusals before a run are worker/runRefusals.js since #1728.
    const refusals = read('Oscar_Server/src/worker/runRefusals.js');
    const start = refusals.indexOf('async function refusedApiBase(apiBase) {');
    expect(start).toBeGreaterThan(0);
    const body = refusals.slice(start, refusals.indexOf('\n}\n', start));
    expect(body.indexOf("includes('{{')")).toBeGreaterThan(0);
    expect(body.indexOf("includes('{{')")).toBeLessThan(body.indexOf('usableUrlRefusal('));
  });
});
