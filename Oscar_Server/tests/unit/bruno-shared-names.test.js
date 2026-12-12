// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * bruno-shared-names.test.js — M6 of the #221 review: a library module takes
 * what it uses from the module that defines it.
 *
 * Every module of Bruno_Collection/library-bruno ends with
 * `Object.assign(globalThis, module.exports)`, and some modules read another
 * one's names from the global object. One such name is left
 * (SHARED_THROUGH_GLOBAL in eslint.library.config.js; lint-config.test.js
 * holds the list to what the library does). This file holds the other side:
 *
 *  - a name taken from a module by destructuring is one that module exports,
 *    in the library and in the request files (a name it does not export is
 *    `undefined` without a word, until the step that calls it);
 *  - the four functions that read a name from the global object until
 *    OTST_V2.0.287 do the same work whatever the global object holds;
 *  - the look at an answer's warnings and problems, asked from offers.js
 *    since OTST_V2.0.288, is made wherever a booking, a refund offer or an
 *    exchange operation is read: until then it was made only at a step whose
 *    own script had loaded offers.js. Since OTST_V2.0.289 it is made where
 *    the exchange offers are asked too.
 */

const fs = require('node:fs');
const path = require('node:path');
const { withBrunoExpect } = require('../helpers/bruno-chai.js');

const COLLECTION = path.join(__dirname, '..', '..', '..', 'Bruno_Collection');
const LIBRARY = path.join(COLLECTION, 'library-bruno');

let envStore = {};
global.bru = {
  getEnvVar:    (k) => (Object.prototype.hasOwnProperty.call(envStore, k) ? envStore[k] : undefined),
  setEnvVar:    (k, v) => { envStore[k] = v; },
  deleteEnvVar: (k) => { delete envStore[k]; },
};

let mockResults = [];
let mockLogs = [];
let mockDataFileCheck = () => {};
jest.mock('../../../Bruno_Collection/library-bruno/displays.js', () => ({
  validationLogger: (line) => { mockLogs.push(line); },
}));
jest.mock('../../../Bruno_Collection/library-bruno/testCapture.js', () => ({
  bruTest: (name, fn) => {
    try { fn(); mockResults.push({ name, ok: true }); } catch (e) { mockResults.push({ name, ok: false, message: e.message }); }
  },
  expectTypeOrNull: () => {},
  expectScale: () => {},
}));
// The data file check calls Bruno's own `test`: the parser gets a stand-in.
jest.mock('../../../Bruno_Collection/library-bruno/validators.js', () => ({
  validateDataFileJsonWithTemplate: (...given) => mockDataFileCheck(...given),
}));

const model = require('../../../Bruno_Collection/library-bruno/model.js');
const parser = require('../../../Bruno_Collection/library-bruno/scenarioParser.js');
const requestsBuilder = require('../../../Bruno_Collection/library-bruno/requestsBuilder.js');
const offers = require('../../../Bruno_Collection/library-bruno/offers.js');
const refunds = require('../../../Bruno_Collection/library-bruno/refunds.js');
const bookings = require('../../../Bruno_Collection/library-bruno/bookings.js');
const exchanges = require('../../../Bruno_Collection/library-bruno/exchanges.js');
const validators = jest.requireActual('../../../Bruno_Collection/library-bruno/validators.js');

// What the parser took from the global object until OTST_V2.0.287.
const MODEL_NAMES = [
  'AlightSpecification', 'AnonymousPassengerSpec', 'BoardSpecification', 'CarrierFilter', 'Contact',
  'DatedJourney', 'Detail', 'DetailContact', 'FulfillmentOption', 'NamedCompany', 'PassengerSpec',
  'ProductCategory', 'Purchaser', 'PurchaserContact', 'ServiceTime', 'StopPlaceRef', 'TRIP',
  'TimedLegSpecification', 'TripDataFilter', 'TripLegDefinition', 'TripLegSpecification', 'TripParameters',
  'TripSearchCriteria', 'TripSpecification', 'VehicleFilter',
];

// A global object where each of the names given cannot be used: a call, a
// `new` or a read of a named member throws (a symbol is what Jest itself
// reads on a value put on the global object). Put back after `fn`.
function withUnusable(names, fn) {
  const before = new Map(names.map((name) => [name, Object.getOwnPropertyDescriptor(global, name)]));
  const refuse = (name) => () => { throw new Error(`${name} was read from the global object`); };
  for (const name of names) {
    global[name] = new Proxy(function unusable() {}, {
      apply: refuse(name),
      construct: refuse(name),
      get: (target, key) => (typeof key === 'symbol' ? undefined : refuse(name)()),
    });
  }
  try {
    return fn();
  } finally {
    for (const [name, descriptor] of before) {
      if (descriptor) Object.defineProperty(global, name, descriptor); else delete global[name];
    }
  }
}

function run(fn) {
  mockResults = [];
  mockLogs = [];
  withBrunoExpect(fn);
  return { results: mockResults, logs: mockLogs };
}

beforeEach(() => {
  envStore = {};
  mockDataFileCheck = () => {};
  // Loading a module puts its own names on the global object: the logger
  // the modules read there is this file's again before each test.
  global.validationLogger = (line) => { mockLogs.push(line); };
});

// ─── A name taken from a module is one it exports ───────────────────────────

const IN_LIBRARY = /(?:const|let|var)\s*\{([^{}]*)\}\s*=\s*require\(\s*(['"])\.\/([\w-]+)\.js\2\s*\)/g;
const IN_REQUEST = /(?:const|let|var)\s*\{([^{}]*)\}\s*=\s*require\(\s*bru\.getEnvVar\(\s*(['"])library_base\2\s*\)\s*\+\s*(['"])([\w-]+)\.js\3\s*\)/g;

// The names between the braces: comments out, a rename (`a: b`) or a default
// (`a = 1`) read as the name taken (`a`).
function namesTaken(group) {
  return group.split('\n').map((line) => line.replace(/\/\/.*$/, '')).join(' ').split(',')
    .map((part) => part.trim().split(/[:=]/)[0].trim())
    .filter(Boolean);
}

// [{ module, names }] for every destructuring of a library module in a text.
function takenIn(text, fromRequestFile) {
  const found = [];
  for (const match of text.matchAll(fromRequestFile ? IN_REQUEST : IN_LIBRARY)) {
    found.push({ module: `${fromRequestFile ? match[4] : match[3]}.js`, names: namesTaken(match[1]) });
  }
  return found;
}

function filesUnder(folder, keep, found = []) {
  for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const place = path.join(folder, entry.name);
    if (entry.isDirectory()) filesUnder(place, keep, found);
    else if (keep(place)) found.push(place);
  }
  return found;
}

describe('a name taken from a library module is one that module exports', () => {
  // What each module exports, read from the module itself (not through this
  // file's stand-ins). Loading a module writes its names on the global
  // object: what was there is put back.
  const exportsOf = new Map();
  function exported(moduleName) {
    if (!exportsOf.has(moduleName)) {
      const before = new Map(Object.getOwnPropertyNames(global).map((name) => [name, Object.getOwnPropertyDescriptor(global, name)]));
      try {
        exportsOf.set(moduleName, Object.keys(jest.requireActual(path.join(LIBRARY, moduleName))));
      } finally {
        for (const name of Object.getOwnPropertyNames(global)) {
          const descriptor = before.get(name);
          if (!descriptor) delete global[name];
          else if (descriptor.configurable) Object.defineProperty(global, name, descriptor);
        }
      }
    }
    return exportsOf.get(moduleName);
  }

  function notExported(text, where, fromRequestFile) {
    const missing = [];
    for (const { module: moduleName, names } of takenIn(text, fromRequestFile)) {
      const has = exported(moduleName);
      for (const name of names) {
        if (!has.includes(name)) missing.push(`${where}: ${name} from ${moduleName}`);
      }
    }
    return missing;
  }

  test('in the library', () => {
    const files = filesUnder(LIBRARY, (place) => place.endsWith('.js'));
    expect(files.length).toBeGreaterThan(70);
    let taken = 0;
    const missing = [];
    for (const file of files) {
      const text = fs.readFileSync(file, 'utf8');
      taken += takenIn(text, false).reduce((sum, one) => sum + one.names.length, 0);
      missing.push(...notExported(text, path.basename(file), false));
    }
    expect(missing).toEqual([]);
    // The reading is not empty-handed: 204 names were taken so at OTST_V2.0.287.
    expect(taken).toBeGreaterThan(150);
  });

  test('in the request files and the collection\'s own scripts', () => {
    const files = filesUnder(COLLECTION, (place) => place.endsWith('.yml'));
    expect(files.length).toBeGreaterThan(40);
    let taken = 0;
    const missing = [];
    for (const file of files) {
      const text = fs.readFileSync(file, 'utf8');
      taken += takenIn(text, true).reduce((sum, one) => sum + one.names.length, 0);
      missing.push(...notExported(text, path.relative(COLLECTION, file), true));
    }
    expect(missing).toEqual([]);
    // 328 names at OTST_V2.0.287.
    expect(taken).toBeGreaterThan(250);
  });

  test('a name the module does not export is found, with where it is taken', () => {
    const text = [
      "const { GV, NoSuchName } = require('./model.js');",
      'function later() {',
      '  const {',
      '    bruTest: test, // renamed',
      '    notThere = 1,',
      "  } = require('./testCapture.js');",
      '}',
    ].join('\n');
    expect(notExported(text, 'made-up.js', false)).toEqual([
      'made-up.js: NoSuchName from model.js',
      'made-up.js: notThere from testCapture.js',
    ]);
    const request = 'const { postOfferResponsePreRequest, gone } = require(bru.getEnvVar("library_base") + "offers.js");';
    expect(notExported(request, '01.yml', true)).toEqual(['01.yml: gone from offers.js']);
  });

  test('the parser takes the 25 request shapes from model.js, and the data file check from validators.js', () => {
    const text = fs.readFileSync(path.join(LIBRARY, 'scenarioParser.js'), 'utf8');
    const taken = takenIn(text, false);
    const fromModel = taken.filter((one) => one.module === 'model.js').flatMap((one) => one.names);
    expect([...fromModel].sort()).toEqual([...MODEL_NAMES].sort());
    expect(taken.filter((one) => one.module === 'validators.js').flatMap((one) => one.names))
      .toEqual(['validateDataFileJsonWithTemplate']);
    for (const name of MODEL_NAMES) expect([name, typeof model[name]]).not.toEqual([name, 'undefined']);
  });

  test('validators.js takes GV from model.js', () => {
    const text = fs.readFileSync(path.join(LIBRARY, 'validators.js'), 'utf8');
    expect(takenIn(text, false)).toEqual([{ module: 'model.js', names: ['GV'] }]);
  });
});

// ─── The same work whatever the global object holds ─────────────────────────

describe('the scenario parser builds its request shapes from model.js', () => {
  test('a product category', () => {
    const built = withUnusable(MODEL_NAMES, () => parser.productCategoryOf({
      productCategoryRef: 'urn:x:ic', productCategoryName: 'InterCity', productCategoryShortName: 'IC',
    }));
    expect(built).toBeInstanceOf(model.ProductCategory);
    expect(JSON.parse(JSON.stringify(built))).toEqual(JSON.parse(JSON.stringify(new model.ProductCategory('urn:x:ic', 'InterCity', 'IC'))));
  });

  const passenger = {
    reference: 'P1', type: 'PERSON', dateOfBirth: '1990-04-12', gender: 'FEMALE',
    firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.org', phoneNumber: '+41000000000',
  };

  test('a passenger, contact under `detail.contact` from OSDM 3.4', () => {
    const specs = withUnusable(MODEL_NAMES, () => parser.passengerSpecsOf(passenger, [], '3.8.0'));
    expect(specs.offer).toBeInstanceOf(model.AnonymousPassengerSpec);
    expect(specs.booking).toBeInstanceOf(model.PassengerSpec);
    const detail = Object.values(specs.booking).find((value) => value instanceof model.DetailContact);
    expect(detail).toBeDefined();
    expect(Object.values(detail).some((value) => value instanceof model.Contact)).toBe(true);
  });

  test('a passenger, contact beside the name below OSDM 3.4', () => {
    const specs = withUnusable(MODEL_NAMES, () => parser.passengerSpecsOf(passenger, [], '3.0.5'));
    expect(specs.booking).toBeInstanceOf(model.PassengerSpec);
    expect(Object.values(specs.booking).some((value) => value instanceof model.Detail)).toBe(true);
    expect(Object.values(specs.booking).some((value) => value instanceof model.DetailContact)).toBe(false);
  });
});

describe('the scenario parser checks the data file with validators.js', () => {
  test('before it reads a scenario, with the file it was given', async () => {
    const order = [];
    mockDataFileCheck = jest.fn((json) => { order.push(['checked', json]); });
    envStore.data_file = JSON.stringify({ scenarios: [], marker: 'm6' });
    const before = Object.getOwnPropertyDescriptor(global, 'validateDataFileJsonWithTemplate');
    global.validateDataFileJsonWithTemplate = () => { throw new Error('the check was read from the global object'); };
    try {
      // Whatever reading a file without scenario then does: the check is first.
      await parser.getScenarioData();
    } catch (e) {
      order.push(['then', e.message]);
    } finally {
      if (before) Object.defineProperty(global, 'validateDataFileJsonWithTemplate', before);
      else delete global.validateDataFileJsonWithTemplate;
    }
    expect(mockDataFileCheck).toHaveBeenCalledTimes(1);
    expect(order[0]).toEqual(['checked', { scenarios: [], marker: 'm6' }]);
  });

  test('and what the check throws stops the reading', async () => {
    mockDataFileCheck = () => { throw new Error('the schema says no'); };
    envStore.data_file = JSON.stringify({ scenarios: [] });
    await expect(parser.getScenarioData()).rejects.toThrow('the schema says no');
  });

  test('and a check that answers later is waited for', async () => {
    mockDataFileCheck = () => new Promise((resolve, reject) => { setImmediate(() => reject(new Error('the schema says no, later'))); });
    envStore.data_file = JSON.stringify({ scenarios: [] });
    await expect(parser.getScenarioData()).rejects.toThrow('the schema says no, later');
  });
});

describe('validators.js stores a token under the key of model.js', () => {
  test('with no GV on the global object', () => {
    expect(model.GV.ACCESS_TOKEN).toBe('access_token');
    const before = Object.getOwnPropertyDescriptor(global, 'GV');
    delete global.GV;
    const errors = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      validators.setAuthToken({ access_token: 'tok-1' });
      expect(errors).not.toHaveBeenCalled();
    } finally {
      errors.mockRestore();
      if (before) Object.defineProperty(global, 'GV', before);
    }
    expect(envStore.access_token).toBe('tok-1');
  });
});

describe('step 01 asks requestsBuilder.js for the offer request', () => {
  let built;
  let said;
  beforeEach(() => {
    built = jest.spyOn(requestsBuilder, 'buildOfferCollectionRequest').mockImplementation(() => {});
    said = jest.spyOn(console, 'log').mockImplementation(() => {});
    // The run already proved its token: no request is sent to try it.
    envStore.systemVersionCheckCompleted = 'true';
  });
  afterEach(() => {
    built.mockRestore();
    said.mockRestore();
  });

  test('whatever the global object holds under that name', () => {
    withUnusable(['buildOfferCollectionRequest'], () => offers.postOfferResponsePreRequest());
    expect(built).toHaveBeenCalledTimes(1);
  });

  test('and with nothing there', () => {
    const before = Object.getOwnPropertyDescriptor(global, 'buildOfferCollectionRequest');
    delete global.buildOfferCollectionRequest;
    try {
      offers.postOfferResponsePreRequest();
    } finally {
      if (before) Object.defineProperty(global, 'buildOfferCollectionRequest', before);
    }
    expect(built).toHaveBeenCalledTimes(1);
  });

  test('before the token is tried', () => {
    built.mockImplementation(() => { mockLogs.push('the request is built'); });
    mockLogs = [];
    offers.postOfferResponsePreRequest();
    const tried = mockLogs.findIndex((line) => line.includes('Authorization preflight skipped'));
    expect(tried).toBeGreaterThan(-1);
    expect(mockLogs.indexOf('the request is built')).toBeGreaterThan(-1);
    expect(mockLogs.indexOf('the request is built')).toBeLessThan(tried);
  });

  test('and what building the request throws is not swallowed', () => {
    built.mockImplementation(() => { throw new Error('no trip to ask for'); });
    expect(() => offers.postOfferResponsePreRequest()).toThrow('no trip to ask for');
  });
});

describe('the applied overrule code of a refund offer is checked by refunds.js itself', () => {
  const check = (applied, expected) => run(() => refunds.validateRefundAppliedOverruleCode(applied, expected)).results;

  test('whatever the global object holds under validateAppliedOverruleCode', () => {
    const results = withUnusable(['validateAppliedOverruleCode'], () => check('STRIKE', 'STRIKE'));
    expect(results).toEqual([{ name: 'AppliedOverruleCode matches expected — expected: STRIKE, actual: "STRIKE"', ok: true }]);
  });

  test('another code than the one sent fails', () => {
    const results = check('WEATHER', 'STRIKE');
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ name: 'AppliedOverruleCode matches expected — expected: STRIKE, actual: "WEATHER"', ok: false });
  });

  test('no code sent: a code left out and a null code both pass, a code applied fails', () => {
    expect(check(undefined, null)).toEqual([{ name: 'AppliedOverruleCode is null as expected (actual: undefined → treated as null)', ok: true }]);
    expect(check(null, null)).toEqual([{ name: 'AppliedOverruleCode is null as expected (actual: null)', ok: true }]);
    expect(check('STRIKE', null)).toEqual([expect.objectContaining({ ok: false })]);
  });
});

// ─── The look at an answer's warnings and problems ──────────────────────────

describe.each([
  ['a booking is read (bookings.js)', (answer) => bookings.postCreateBookingResponse({}, answer, ['PREBOOKED'], ['FULFILLED'])],
  ['a refund offer is read (refunds.js)', (answer) => refunds.postPatchRefundOfferResponse(answer, ['PROPOSED'], ['FULFILLED'])],
  ['an exchange operation is read (exchanges.js)', (answer) => exchanges.postPatchExchangeOperationsResponse(answer, ['PREBOOKED'], ['FULFILLED'])],
  ['the exchange offers are asked (exchanges.js)', (answer) => exchanges.postPatchExchangeOffersResponse(answer, ['FULFILLED'])],
])('where %s, the answer\'s warnings and problems are looked at by offers.js', (_where, step) => {
  const PROBLEMS = 'Response envelope problems[] entries are structured OSDM Problems (code + title/detail)';
  const WARNINGS = 'Response envelope warnings[] entries are structured OSDM Warnings (code + title/detail)';
  const ofTheLook = (results) => results.filter((result) => result.name.startsWith('Response envelope'));

  // An answer that holds nothing else stops the step: the look comes first.
  function at(answer) {
    mockResults = [];
    mockLogs = [];
    try {
      withBrunoExpect(() => step(answer));
    } catch (_stopped) { /* nothing else to read in this answer */ }
    return { results: mockResults, logs: mockLogs };
  }

  test('a problem without a code fails one check, with nothing of that name on the global object', () => {
    const before = Object.getOwnPropertyDescriptor(global, 'checkWarningsAndProblems');
    delete global.checkWarningsAndProblems;
    let seen;
    try {
      seen = at({ problems: [{ title: 'Something went wrong' }] });
    } finally {
      if (before) Object.defineProperty(global, 'checkWarningsAndProblems', before);
    }
    expect(ofTheLook(seen.results)).toEqual([expect.objectContaining({ name: PROBLEMS, ok: false })]);
    expect(ofTheLook(seen.results)[0].message).toContain('problems[0] missing code');
    expect(seen.logs).toContain('[ERROR] ⛔ Response envelope problem 1/1: title="Something went wrong"');
  });

  test('and whatever the global object holds under that name', () => {
    const seen = withUnusable(['checkWarningsAndProblems'], () => at({ problems: [{ title: 'Something went wrong' }] }));
    expect(ofTheLook(seen.results)).toEqual([expect.objectContaining({ name: PROBLEMS, ok: false })]);
  });

  test('a problem with its code and words passes; a code of the provider\'s own is said, not failed', () => {
    const seen = at({ problems: [
      { code: 'urn:uic:problem:PARAMETER_NOT_SUPPORTED', title: 'Not supported' },
      { code: 'VENDOR_17', detail: 'Something of our own' },
    ] });
    expect(ofTheLook(seen.results)).toEqual([{ name: PROBLEMS, ok: true }]);
    expect(seen.logs.some((line) => line.startsWith('[WARNING] Response envelope problems[1].code "VENDOR_17" is not a urn:uic:* catalogue code'))).toBe(true);
    expect(seen.logs.some((line) => line.includes('problems[0].code'))).toBe(false);
  });

  test('each warning of a WarningCollection is a WARNING line, and the list one check', () => {
    const seen = at({ warnings: { warnings: [
      { code: 'urn:uic:warning:SOMETHING', title: 'Told' },
      { code: 'urn:uic:warning:OTHER', detail: 'Told too' },
    ] } });
    expect(ofTheLook(seen.results)).toEqual([{ name: WARNINGS, ok: true }]);
    expect(seen.logs).toContain('[WARNING] ⚠️ Response envelope warning 1/2: code="urn:uic:warning:SOMETHING", title="Told"');
    expect(seen.logs).toContain('[WARNING] ⚠️ Response envelope warning 2/2: code="urn:uic:warning:OTHER", detail="Told too"');
  });

  test('a warning that is not an object fails the warnings\' check, the problems\' own apart', () => {
    const seen = at({ warnings: { warnings: ['told in words'] }, problems: [{ code: 'urn:uic:problem:X', title: 'T' }] });
    expect(ofTheLook(seen.results)).toEqual([
      expect.objectContaining({ name: WARNINGS, ok: false }),
      { name: PROBLEMS, ok: true },
    ]);
  });

  test('an answer that says nothing gets no check of the look, and one DEBUG line', () => {
    const seen = at({});
    expect(ofTheLook(seen.results)).toEqual([]);
    expect(seen.logs.filter((line) => line.includes('Response envelope'))).toEqual(['[DEBUG] Response envelope clean — no warnings[], no problems[].']);
  });

  test('the look is made once, on the answer given, before any check of the step', () => {
    // What the look was given, and how many checks the step had made by then.
    const looks = [];
    const look = jest.spyOn(offers, 'checkWarningsAndProblems')
      .mockImplementation((given) => { looks.push([given, mockResults.length]); });
    const answer = { problems: [{ title: 'Something went wrong' }] };
    let seen;
    try {
      seen = at(answer);
    } finally {
      look.mockRestore();
    }
    expect(looks).toHaveLength(1);
    expect(looks[0][0]).toBe(answer);
    expect(looks[0][1]).toBe(0);
    expect(ofTheLook(seen.results)).toEqual([]);
  });
});
