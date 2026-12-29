// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * #227 part 2: what the Test Framework tells the offer request options
 * scenario, and how the collection holds the answers to it.
 */

const path = require('node:path');
const d = require('../../src/utils/offerOptionDiscovery');

const LIB = path.join(__dirname, '..', '..', '..', 'Bruno_Collection', 'library-bruno');
const o = require(path.join(LIB, 'offerOptions.js'));

describe('the settings and codes a framework writer stores', () => {
  test('absent, or within bounds, is fine', () => {
    expect(d.offerOptionDiscoveryProblem({})).toBeNull();
    expect(d.offerOptionDiscoveryProblem({ offerOptionDiscovery: { maxRequests: 3, invalidValues: 'random' } })).toBeNull();
    expect(d.offerOptionDiscoveryProblem({ offerOptionDiscovery: { maxRequests: null } })).toBeNull();
    expect(d.offerOptionDiscoveryProblem({ corporateCodes: [{ code: 'A', issuer: 'urn:x' }], promotionCodes: [{ code: 'P' }] })).toBeNull();
  });

  test.each([
    [{ offerOptionDiscovery: 30 }, 'must be an object'],
    [{ offerOptionDiscovery: { maxRequests: 201 } }, 'from 3 to 200'],
    [{ offerOptionDiscovery: { maxRequests: 10.5 } }, 'from 3 to 200'],
    [{ offerOptionDiscovery: { invalidValues: 'none' } }, 'random or skip'],
    [{ offerOptionDiscovery: { seed: 1 } }, 'does not know'],
    [{ corporateCodes: 'ACME' }, 'a list of at most 20'],
    [{ corporateCodes: [{ code: 1 }] }, 'not { code, issuer }'],
    [{ corporateCodes: [{ code: 'A', issuer: 3 }] }, 'not { code, issuer }'],
    [{ promotionCodes: Array.from({ length: 21 }, (_, i) => ({ code: `P${i}` })) }, 'at most 20'],
    [{ promotionCodes: [{ code: 'x'.repeat(61) }] }, 'up to 60'],
    [{ corporateCodes: [{ code: 'A', issuer: 'urn:{{x}}' }] }, 'template'],
  ])('%j is refused', (fw, words) => {
    expect(d.offerOptionDiscoveryProblem(fw)).toContain(words);
  });

  test('codes are trimmed, kept once, and the issuer only where the list has one', () => {
    expect(d.codesOf([{ code: ' A ', issuer: 'urn:x' }, { code: 'A' }, { code: '' }, null, { code: 'B' }], true))
      .toEqual([{ code: 'A', issuer: 'urn:x' }, { code: 'B' }]);
    expect(d.codesOf([{ code: 'P', issuer: 'urn:x' }], false)).toEqual([{ code: 'P' }]);
    expect(d.codesOf('x', true)).toEqual([]);
  });
});

describe('what the framework declares', () => {
  const fw = {
    reductionCards: [{ code: 'C25', issuer: 'urn:x:rail', name: 'Card 25' }],
    products: [{ code: 'TB', name: 'Train bound', flexibility: 'NON_FLEXIBLE' }],
    currencies: { sold: ['CZK', 'EUR'], default: 'EUR' },
    offerCriteria: { flexibilities: ['SEMI_FLEXIBLE'] },
    offerSearchOptions: { travelClasses: ['ANY_CLASS', 'SECOND'], serviceClassTypes: [], productTags: ['ADMISSION_POINT2POINT'] },
    corporateCodes: [{ code: 'ACME', issuer: 'urn:x:acme' }],
    promotionCodes: [],
    tripSearchParameters: ['VIAS'],
    distributionModes: ['PRODUCT'],
  };

  test('values from the declarations, and what the framework says the provider supports', () => {
    const { values, declared } = d.declarationsOf(fw);
    expect(values).toEqual({
      'passenger.cards': [{ type: 'REDUCTION_CARD', code: 'C25', issuer: 'urn:x:rail' }],
      'offerSearchCriteria.productSelections': [{ productCode: 'TB' }],
      'offerSearchCriteria.currency': 'EUR',
      'offerSearchCriteria.flexibilities': ['SEMI_FLEXIBLE'],
      'offerSearchCriteria.productTags': ['ADMISSION_POINT2POINT'],
      'offerSearchCriteria.travelClasses': ['SECOND'],
      corporateCodes: [{ code: 'ACME', issuer: 'urn:x:acme' }],
    });
    expect(declared).toMatchObject({
      'offerSearchCriteria.serviceClassTypes': false,
      promotionCodes: false,
      'tripSearchCriteria.vias': true,
      'tripSearchCriteria.arrivalTime': false,
      requestedSections: false,
    });
  });

  test('nothing declared, nothing named: an absent list means every value', () => {
    expect(d.declarationsOf({})).toEqual({ values: {}, declared: {} });
    expect(d.declarationsOf({ config: { currencies: { sold: ['SEK'] } } }).values).toEqual({ 'offerSearchCriteria.currency': 'SEK' });
  });

  test('the run\'s copy gives the discovery scenarios their settings, their own winning', () => {
    const datafile = {
      scenarios: [
        { code: 'A', offerOptionDiscovery: 'on' },
        { code: 'B', offerOptionDiscovery: true, offerOptionMaxRequests: 12, offerOptionInvalidValues: 'random', offerOptionValues: { corporateCodes: [{ code: 'MINE', issuer: 'u' }] } },
        { code: 'C' },
        null,
      ],
    };
    const framework = { ...fw, offerOptionDiscovery: { maxRequests: 40, invalidValues: 'skip' } };
    expect(d.withOfferOptionDeclarations(datafile, framework)).toBe(2);
    const [a, b, c] = datafile.scenarios;
    expect(a).toMatchObject({ offerOptionMaxRequests: 40, offerOptionInvalidValues: 'skip' });
    expect(a.offerOptionValues['offerSearchCriteria.currency']).toBe('EUR');
    expect(a.__offerOptionDeclared.promotionCodes).toBe(false);
    expect(b).toMatchObject({ offerOptionMaxRequests: 12, offerOptionInvalidValues: 'random' });
    expect(b.offerOptionValues.corporateCodes).toEqual([{ code: 'MINE', issuer: 'u' }]);
    expect(c).toEqual({ code: 'C' });
    expect(d.withOfferOptionDeclarations({ scenarios: [{ code: 'C' }] }, fw)).toBe(0);
    expect(d.withOfferOptionDeclarations(null, fw)).toBe(0);
    const bare = { scenarios: [{ code: 'D', offerOptionDiscovery: 'on' }] };
    expect(d.withOfferOptionDeclarations(bare, {})).toBe(1);
    expect(bare.scenarios[0]).toEqual({ code: 'D', offerOptionDiscovery: 'on', __offerOptionDeclared: {} });
  });
});

describe('the collection holds the answers to the declarations', () => {
  test('declared but not taken is contradicted; taken but declared unsupported is a suggestion', () => {
    const report = {
      options: [
        { option: 'corporateCodes', declared: true, source: 'declared', result: 'refused' },
        { option: 'passenger.cards', declared: true, source: 'declared', result: 'honoured' },
        { option: 'promotionCodes', declared: false, source: 'invalid', result: 'accepted' },
        { option: 'tripSearchCriteria.arrivalTime', declared: false, source: 'default', result: 'accepted' },
        { option: 'embed', source: 'default', result: 'error' },
        { option: 'offerSearchCriteria.currency', declared: true, source: 'declared', result: 'not-reached' },
      ],
    };
    const { contradicted, undeclared } = o.compareWithDeclarations(report);
    expect(contradicted.map((r) => r.option)).toEqual(['corporateCodes']);
    expect(undeclared.map((r) => r.option)).toEqual(['tripSearchCriteria.arrivalTime']);
    expect(o.compareWithDeclarations(null)).toEqual({ contradicted: [], warned: [], undeclared: [] });
    const lines = o.reportLines({ version: '3.8.0', budget: 30, used: 1, seed: 1, mandatory: { ok: true, message: '' }, options: report.options, combinations: [], all: null });
    expect(lines.some((l) => l.includes('corporateCodes [declared]:'))).toBe(true);
    expect(lines.some((l) => l.includes('promotionCodes [declared not supported]:'))).toBe(true);
  });

  test('a run fails each declared option the provider does not take, and names the others to declare', async () => {
    const env = {
      offerOptionDiscovery: 'true', osdmVersion: '3.8.0', api_base: 'https://x', access_token: 't', scenarioCode: 'S',
      __offerOptionFull: JSON.stringify({
        anonymousPassengerSpecifications: [{ externalRef: 'P1', type: 'PERSON' }],
        tripSearchCriteria: { origin: { objectType: 'StopPlaceRef', stopPlaceRef: 'urn:uic:stn:1' }, destination: { objectType: 'StopPlaceRef', stopPlaceRef: 'urn:uic:stn:2' }, departureTime: '2026-11-10T08:00:00' },
      }),
      offerOptionValues: JSON.stringify({ corporateCodes: [{ code: 'ACME', issuer: 'urn:x' }] }),
      offerOptionDeclared: JSON.stringify({ corporateCodes: true, 'passenger.gender': false }),
    };
    const checks = [];
    const logs = [];
    global.bru = {
      getEnvVar: (k) => env[k],
      setEnvVar: (k, v) => { env[k] = v; },
      sendRequest: (req, cb) => {
        const body = JSON.parse(req.data);
        if (body.corporateCodes) cb({ response: { status: 400, data: { code: 'CORPORATE_CODE_UNKNOWN' } } });
        else cb(null, { status: 200, data: { offers: [{ offerId: 'O' }] } });
      },
    };
    global.test = (name, fn) => { try { fn(); checks.push([name, 'pass']); } catch (e) { checks.push([name, e.message]); } };
    global.validationLogger = (line) => logs.push(line);
    try {
      expect(await o.runOptionDiscovery(200, { offers: [{ offerId: 'O' }] })).toBe(true);
    } finally {
      delete global.bru; delete global.test; delete global.validationLogger;
    }
    const failed = checks.filter(([, r]) => r !== 'pass');
    expect(failed).toEqual([['🧭 Offer request option corporateCodes — declared in the Test Framework, taken by the provider',
      expect.stringMatching(/^refused \(HTTP 400\): CORPORATE_CODE_UNKNOWN\. Either the provider/)]]);
    expect(logs.some((l) => /declared as not supported in the Test Framework: passenger\.gender\b/.test(l))).toBe(true);
  });

  // #1035: a declared flexibility answered in another flexibility.
  async function runFlexibility(answerFlexible) {
    const env = {
      offerOptionDiscovery: 'true', osdmVersion: '3.8.0', api_base: 'https://x', access_token: 't', scenarioCode: 'S',
      __offerOptionFull: JSON.stringify({
        anonymousPassengerSpecifications: [{ externalRef: 'P1', type: 'PERSON' }],
        tripSearchCriteria: { origin: { objectType: 'StopPlaceRef', stopPlaceRef: 'urn:uic:stn:1' }, destination: { objectType: 'StopPlaceRef', stopPlaceRef: 'urn:uic:stn:2' }, departureTime: '2026-11-10T08:00:00' },
      }),
      offerOptionValues: JSON.stringify({ 'offerSearchCriteria.flexibilities': ['NON_FLEXIBLE'] }),
      offerOptionDeclared: JSON.stringify({ 'offerSearchCriteria.flexibilities': true }),
      offerOptionInvalidValues: 'skip',
    };
    const fullFlex = { offerId: 'O', products: [{ id: 'P', type: 'ADMISSION_POINT2POINT', flexibility: 'FULL_FLEXIBLE' }], admissionOfferParts: [{ id: 'A', products: [{ productId: 'P' }] }] };
    const checks = [];
    const logs = [];
    global.bru = {
      getEnvVar: (k) => env[k],
      setEnvVar: (k, v) => { env[k] = v; },
      sendRequest: (req, cb) => {
        const body = JSON.parse(req.data);
        if (body.offerSearchCriteria?.flexibilities) answerFlexible(cb, fullFlex);
        else cb(null, { status: 200, data: { offers: [fullFlex] } });
      },
    };
    global.test = (name, fn) => { try { fn(); checks.push([name, 'pass']); } catch (e) { checks.push([name, e.message]); } };
    global.validationLogger = (line) => logs.push(line);
    try {
      expect(await o.runOptionDiscovery(200, { offers: [fullFlex] })).toBe(true);
    } finally {
      delete global.bru; delete global.test; delete global.validationLogger;
    }
    return { failed: checks.filter(([, r]) => r !== 'pass'), warnings: logs.filter((l) => l.startsWith('[WARNING]')) };
  }

  test('a declared flexibility answered in another flexibility, without a word: two warnings, no failure (#1035)', async () => {
    const { failed, warnings } = await runFlexibility((cb, offer) => cb(null, { status: 200, data: { offers: [offer] } }));
    expect(failed).toEqual([]);
    // The second warning is the report's line of the parameters taken without a word.
    expect(warnings.filter((l) => l.includes('🧭'))).toEqual([
      '[WARNING] 🧭 Offer request options taken without a word: offerSearchCriteria.flexibilities — a distributor cannot tell what the offers answer.',
      expect.stringMatching(/^\[WARNING\] 🧭 Offer request option offerSearchCriteria\.flexibilities — declared in the Test Framework, ignored without saying so \(HTTP 200\): .*another flexibility: a warning, not a failure/),
    ]);
  });

  test('said by the answer: one warning; refused: a failure, as before (#1035)', async () => {
    const said = await runFlexibility((cb, offer) => cb(null, { status: 200, data: {
      offers: [offer], problems: [{ code: 'PARAMETER_NOT_SUPPORTED', title: "Parameter 'offerSearchCriteria.flexibilities' was ignored." }] } }));
    expect(said.failed).toEqual([]);
    expect(said.warnings.filter((l) => l.includes('🧭'))).toEqual([
      expect.stringMatching(/^\[WARNING\] 🧭 Offer request option offerSearchCriteria\.flexibilities — declared in the Test Framework, ignored, and the answer says so/),
    ]);
    const refused = await runFlexibility((cb) => cb({ response: { status: 400, data: { code: 'FLEXIBILITY_UNKNOWN' } } }));
    expect(refused.failed).toEqual([['🧭 Offer request option offerSearchCriteria.flexibilities — declared in the Test Framework, taken by the provider',
      expect.stringMatching(/^refused \(HTTP 400\)/)]]);
  });

  // #995: options each answered alone, combined. `answer(count)` answers a
  // request holding `count` optional parameters.
  async function runWithCombinations(answer) {
    const env = {
      offerOptionDiscovery: 'true', osdmVersion: '3.8.0', api_base: 'https://x', access_token: 't', scenarioCode: 'S',
      __offerOptionFull: JSON.stringify({
        anonymousPassengerSpecifications: [{ externalRef: 'P1', type: 'PERSON' }],
        tripSearchCriteria: { origin: { objectType: 'StopPlaceRef', stopPlaceRef: 'urn:uic:stn:1' }, destination: { objectType: 'StopPlaceRef', stopPlaceRef: 'urn:uic:stn:2' }, departureTime: '2026-11-10T08:00:00' },
      }),
      offerOptionValues: JSON.stringify({}),
      offerOptionDeclared: JSON.stringify({}),
      offerOptionInvalidValues: 'skip',
    };
    const MANDATORY = { root: ['anonymousPassengerSpecifications', 'tripSearchCriteria'], passenger: ['externalRef', 'type'], trip: ['origin', 'destination', 'departureTime'] };
    const countOf = (body) => Object.keys(body).filter((k) => !MANDATORY.root.includes(k) && k !== 'offerSearchCriteria').length
      + Object.keys(body.offerSearchCriteria || {}).length
      + Object.keys(body.anonymousPassengerSpecifications?.[0] || {}).filter((k) => !MANDATORY.passenger.includes(k)).length
      + Object.keys(body.tripSearchCriteria || {}).filter((k) => !MANDATORY.trip.includes(k)).length;
    const checks = [];
    global.bru = {
      getEnvVar: (k) => env[k],
      setEnvVar: (k, v) => { env[k] = v; },
      sendRequest: (req, cb) => answer(countOf(JSON.parse(req.data)), cb),
    };
    global.test = (name, fn) => { try { fn(); checks.push([name, 'pass']); } catch (e) { checks.push([name, e.message]); } };
    global.validationLogger = () => {};
    try {
      expect(await o.runOptionDiscovery(200, { offers: [{ offerId: 'O' }] })).toBe(true);
    } finally {
      delete global.bru; delete global.test; delete global.validationLogger;
    }
    return { checks, report: JSON.parse(env.__offerOptionReport) };
  }
  const offers = (cb) => cb(null, { status: 200, data: { offers: [{ offerId: 'O' }] } });

  test('a combination of options each answered alone, refused together, fails a check; every option at once too (#995)', async () => {
    const { checks, report } = await runWithCombinations((count, cb) => (count >= 2
      ? cb({ response: { status: 400, data: { code: 'COMBINATION_NOT_SUPPORTED' } } }) : offers(cb)));
    expect(report.combinations.length).toBeGreaterThan(0);
    expect(report.all).toMatchObject({ status: 400 });
    const failed = checks.filter(([, r]) => r !== 'pass');
    expect(failed).toHaveLength(report.combinations.length + 1);
    const [first] = report.combinations;
    expect(failed[0]).toEqual([`🧭 Offer request with parameters combined (${first.options.join(' + ')}) — answered, as each was alone`,
      `refused (HTTP 400): COMBINATION_NOT_SUPPORTED. Each of ${first.options.join(', ')} was answered alone; together they are refused.`]);
    expect(failed.at(-1)[0]).toBe('🧭 Offer request with every supported parameter at once — answered, as each was alone');
    expect(failed.at(-1)[1]).toMatch(/^refused \(HTTP 400\): COMBINATION_NOT_SUPPORTED\. Each of .+, .+ was answered alone/);
  });

  test('a combination without offer, or not sent, is only stated (#995)', async () => {
    const none = await runWithCombinations((count, cb) => (count >= 2 ? cb(null, { status: 200, data: { offers: [] } }) : offers(cb)));
    expect(none.report.combinations.every((c) => c.result === 'no-offer-silent')).toBe(true);
    expect(none.checks.filter(([, r]) => r !== 'pass')).toEqual([]);
    const down = await runWithCombinations((count, cb) => (count >= 2 ? cb(new Error('socket hang up')) : offers(cb)));
    expect(down.report.combinations.every((c) => c.status === 0)).toBe(true);
    expect(down.checks.filter(([, r]) => r !== 'pass')).toEqual([]);
  });

  test('refused combinations: 4xx and 5xx only, every option at once included (#995)', () => {
    const report = {
      combinations: [
        { options: ['a', 'b'], status: 400, result: 'refused', message: 'X' },
        { options: ['a', 'c'], status: 501, result: 'not-implemented' },
        { options: ['b', 'c'], status: 503, result: 'error' },
        { options: ['a', 'd'], status: 200, result: 'no-offer-said' },
        { options: ['c', 'd'], status: 0, result: 'error' },
        { options: ['b', 'd'], status: 399, result: 'error' },
      ],
      all: { options: ['a', 'b', 'c', 'd'], status: 600, result: 'error' },
    };
    expect(o.refusedCombinations(report).map((c) => c.options.join('+'))).toEqual(['a+b', 'a+c', 'b+c']);
    expect(o.refusedCombinations({ ...report, combinations: [], all: { ...report.all, status: 500 } }).map((c) => c.title))
      .toEqual(['🧭 Offer request with every supported parameter at once — answered, as each was alone']);
    expect(o.refusedCombinations({ combinations: [{ status: 400 }] })[0].options).toEqual([]);
    expect([o.refusedCombinations(null), o.refusedCombinations({})]).toEqual([[], []]);
    expect(o.refusedCombinationText(o.refusedCombinations(report)[1])).toBe('not implemented (HTTP 501): no detail. Each of a, c was answered alone; together they are refused.');
    expect(o.refusedCombinationText(o.refusedCombinations(report)[2])).toMatch(/^answered with an error \(HTTP 503\)/);
  });

  test('a declared option not taken fails in words, for every result that counts (#990)', () => {
    const results = ['honoured', 'accepted', 'ignored-said', 'ignored-silent', 'no-offer-said', 'no-offer-silent',
      'invalid-said', 'invalid-silent', 'refused', 'not-implemented', 'error', 'not-tested', 'not-reached'];
    const counted = results.filter((result) => o.compareWithDeclarations({ options: [{ option: 'x', declared: true, result }] }).contradicted.length === 1);
    expect(Object.keys(o.NOT_TAKEN_WORDS).sort()).toEqual(counted.sort());
    expect(o.notTakenText({ result: 'ignored-silent', status: 200, message: 'the offers do not keep to currency, and nothing says so' }))
      .toBe('ignored without saying so (HTTP 200): the offers do not keep to currency, and nothing says so. Either the provider does not take it, and the Test Framework should not declare it, or the provider should.');
    expect(o.notTakenText({ result: 'error' })).toMatch(/^answered with an error: no detail\. /);
    expect(o.notTakenText({ result: 'unknown-code', status: 500, message: 'm' })).toMatch(/^unknown-code \(HTTP 500\): m\. /);
    // A detail already in those words is not preceded by them again.
    const silent = { result: 'no-offer-silent', status: 200, message: 'no offer, and nothing says why (OSDM: the answer should say no offer fits the options, or offer others)' };
    expect(o.notTakenText(silent)).toMatch(/^HTTP 200: no offer, and nothing says why \(OSDM: /);
    expect(o.notTakenText({ ...silent, status: 0 })).toMatch(/^no offer, and nothing says why \(OSDM: /);
  });
});

// #227 part 3: the checklist's questions A2.5, P1.19–P1.21.
describe('the discovery settings read from a checklist', () => {
  const { frameworkFromChecklist } = require('../../src/utils/referenceConfiguration');

  test('the ceiling, the choice and both code tables', () => {
    const fw = frameworkFromChecklist({
      'fw.offerOptionDiscovery.maxRequests': '40',
      'fw.offerOptionDiscovery.invalidValues=skip': true,
      'data.corporateCodes=YES': true,
      'data.corporateCode.1.code': 'CORP-1', 'data.corporateCode.1.issuer': 'urn:issuer',
      'data.corporateCode.2.code': '{{access_token}}',
      'data.corporateCode.3.code': 'x'.repeat(61),
      'data.promotionCodes=YES': true,
      'data.promotionCode.1.code': 'PROMO', 'data.promotionCode.2.code': 'PROMO',
    });
    expect(fw.offerOptionDiscovery).toEqual({ maxRequests: 40, invalidValues: 'skip' });
    expect(fw.corporateCodes).toEqual([{ code: 'CORP-1', issuer: 'urn:issuer' }]);
    expect(fw.promotionCodes).toEqual([{ code: 'PROMO' }]);
    expect(d.offerOptionDiscoveryProblem(fw)).toBeNull();
  });

  test('a ceiling outside 3 to 200 is dropped; NO is an empty list; nothing answered changes nothing', () => {
    for (const n of ['2', '201', '7.5']) {
      const fw = frameworkFromChecklist({ 'fw.offerOptionDiscovery.maxRequests': n });
      expect(fw.offerOptionDiscovery).toBeUndefined();
      expect(d.offerOptionDiscoveryProblem(fw)).toBeNull();
    }
    const no = frameworkFromChecklist({ 'data.corporateCodes=NO': true, 'data.promotionCodes=NO': true });
    expect(no).toMatchObject({ corporateCodes: [], promotionCodes: [] });
    const none = frameworkFromChecklist({});
    expect(none.corporateCodes).toBeUndefined();
    expect(none.promotionCodes).toBeUndefined();
    const base = { offerOptionDiscovery: { maxRequests: 12 }, promotionCodes: [{ code: 'KEPT' }] };
    expect(frameworkFromChecklist({}, { base })).toMatchObject(base);
  });
});

// ── #1771: a discovery without a trip is not given a product sold for a trip ──
//
// The products a framework names by code are those sold for a trip. Given the
// first of them, a provider asked for offers without a trip left the selection
// aside and said so, and the run counted a declared option not taken: the two
// discoveries without a trip of every simulator reference failed one check.
describe('a discovery without a trip is not given the declared product (#1771)', () => {
  const fs = require('node:fs');
  const PRODUCT = 'offerSearchCriteria.productSelections';
  const framework = {
    products: [{ code: 'TB', name: 'Train bound', flexibility: 'NON_FLEXIBLE' }, { code: 'FX', name: 'Flexible' }],
    currencies: { sold: ['EUR'], default: 'EUR' },
    offerCriteria: { flexibilities: ['SEMI_FLEXIBLE'] },
    promotionCodes: [],
  };
  const TRIPS = [
    { id: 1, tripType: 'SEARCH' },
    { id: 2, tripType: 'SPECIFICATION' },
    { id: 3, tripType: 'NON_TRIP', nonTrip: { by: 'PLACES' } },
    { id: 4, tripType: 'NON_TRIP', nonTrip: { by: 'ZONES' } },
    { id: 5, tripType: 'NON_TRIP', nonTrip: { by: 'NUTS' } },
  ];
  const discovery = (code, tripRequirementId, more = {}) => ({ code, offerOptionDiscovery: 'on', tripRequirementId, ...more });
  const copyOf = (scenarios, fw = framework) => {
    const datafile = { tripRequirements: structuredClone(TRIPS), scenarios };
    d.withOfferOptionDeclarations(datafile, fw);
    return Object.fromEntries(datafile.scenarios.map((s) => [s.code, s]));
  };

  test('the option is the product selection, and no other', () => {
    expect([...d.TRIP_PRODUCT_OPTIONS]).toEqual([PRODUCT]);
    expect(Object.isFrozen(d.TRIP_PRODUCT_OPTIONS)).toBe(true);
  });

  test('for a trip, by search, by specification or by trip id, the first declared product is given and declared, as before', () => {
    const got = copyOf([discovery('SEARCH', 1), discovery('SPEC', 2), discovery('IDS', 1, { offersByTripIds: 'on' }), discovery('NONE', 99)]);
    for (const code of ['SEARCH', 'SPEC', 'IDS', 'NONE']) {
      expect([code, got[code].offerOptionValues[PRODUCT]]).toEqual([code, [{ productCode: 'TB' }]]);
      expect([code, got[code].__offerOptionDeclared[PRODUCT]]).toEqual([code, true]);
    }
  });

  test('without a trip (stop places, zones, NUTS codes) it is neither given nor declared, and the rest is', () => {
    const got = copyOf([discovery('PLACES', 3), discovery('ZONES', 4), discovery('NUTS', 5), discovery('TRIP', 1)]);
    for (const code of ['PLACES', 'ZONES', 'NUTS']) {
      const scenario = got[code];
      expect([code, PRODUCT in scenario.offerOptionValues, PRODUCT in scenario.__offerOptionDeclared]).toEqual([code, false, false]);
      expect(scenario.offerOptionValues).toEqual({ 'offerSearchCriteria.currency': 'EUR', 'offerSearchCriteria.flexibilities': ['SEMI_FLEXIBLE'] });
      expect(scenario.__offerOptionDeclared).toEqual({ 'offerSearchCriteria.currency': true, 'offerSearchCriteria.flexibilities': true, promotionCodes: false });
    }
    // The scenario for a trip, in the same file, is given the product: one scenario's copy is not another's.
    expect(got.TRIP.offerOptionValues[PRODUCT]).toEqual([{ productCode: 'TB' }]);
    expect(got.TRIP.__offerOptionDeclared[PRODUCT]).toBe(true);
  });

  test('a trip that asks offers by trip id stays without a trip when its requirement is one', () => {
    const got = copyOf([discovery('BOTH', 3, { offersByTripIds: 'on' })]);
    expect(PRODUCT in got.BOTH.offerOptionValues).toBe(false);
  });

  test('the scenario\'s own product, and its own word on the option, are kept', () => {
    const own = { [PRODUCT]: [{ productCode: 'DAY_PASS' }] };
    const got = copyOf([discovery('OWN', 3, { offerOptionValues: own, offerOptionDeclared: { [PRODUCT]: true } })]);
    expect(got.OWN.offerOptionValues[PRODUCT]).toEqual([{ productCode: 'DAY_PASS' }]);
    expect(got.OWN.offerOptionDeclared).toEqual({ [PRODUCT]: true });
    expect(PRODUCT in got.OWN.__offerOptionDeclared).toBe(false);
  });

  test('a framework naming nothing but products leaves a scenario without a trip as it was', () => {
    const got = copyOf([discovery('BARE', 3)], { products: [{ code: 'TB' }] });
    expect(got.BARE).toEqual({ code: 'BARE', offerOptionDiscovery: 'on', tripRequirementId: 3, __offerOptionDeclared: {} });
  });

  test('what the framework declares is not changed: the coverage still reads the product as declared', () => {
    const { values, declared } = d.declarationsOf(framework);
    expect(values[PRODUCT]).toEqual([{ productCode: 'TB' }]);
    expect(declared[PRODUCT]).toBe(true);
  });

  // The defect as it showed: every simulator reference runs two discoveries
  // without a trip, and declares the simulator's trip products.
  test('the simulator references: the discoveries without a trip get no product, the one for a trip gets the reference\'s first', () => {
    const R = require('../../src/utils/referenceConfiguration');
    const base = path.join(__dirname, '..', '..', '..', 'Bruno_Collection', 'data_base');
    const whole = JSON.parse(fs.readFileSync(path.join(base, R.DATAFILE_NAME), 'utf8'));
    const seen = { withoutTrip: 0, forTrip: 0 };
    for (const provider of R.PROVIDERS) {
      const reference = JSON.parse(fs.readFileSync(path.join(base, 'reference', `${R.referenceName(provider)}.json`), 'utf8'));
      const datafile = R.providerPartOf(whole, reference.framework.osdmVersion);
      const first = reference.framework.products[0].code;
      d.withOfferOptionDeclarations(datafile, reference.framework);
      const byId = new Map(datafile.tripRequirements.map((t) => [t.id, t]));
      for (const scenario of datafile.scenarios.filter((s) => s.offerOptionDiscovery === 'on' && reference.scenariosToRun.includes(s.code))) {
        const withoutTrip = byId.get(scenario.tripRequirementId)?.tripType === 'NON_TRIP';
        const given = scenario.offerOptionValues?.[PRODUCT];
        expect([scenario.code, given, scenario.__offerOptionDeclared[PRODUCT]])
          .toEqual([scenario.code, withoutTrip ? undefined : [{ productCode: first }], withoutTrip ? undefined : true]);
        seen[withoutTrip ? 'withoutTrip' : 'forTrip'] += 1;
      }
    }
    expect(seen.withoutTrip).toBeGreaterThanOrEqual(2 * R.PROVIDERS.length);
    expect(seen.forTrip).toBeGreaterThanOrEqual(R.PROVIDERS.length);
  });

  // The run itself, with the collection's own code: a provider that sells
  // other products without a trip leaves a trip product aside and says so.
  async function runWithoutTrip(scenario) {
    const env = {
      offerOptionDiscovery: 'true', osdmVersion: '3.8.0', api_base: 'https://x', access_token: 't', scenarioCode: 'S',
      offerOptionInvalidValues: 'skip',
      __offerOptionFull: JSON.stringify({
        anonymousPassengerSpecifications: [{ externalRef: 'P1', type: 'PERSON' }],
        nonTripSearchCriteria: { places: [{ objectType: 'StopPlaceRef', stopPlaceRef: 'urn:uic:stn:0000046' }, { objectType: 'StopPlaceRef', stopPlaceRef: 'urn:uic:stn:0000040' }] },
      }),
      offerOptionValues: JSON.stringify(scenario.offerOptionValues || {}),
      offerOptionDeclared: JSON.stringify(scenario.__offerOptionDeclared || {}),
    };
    const checks = [];
    const sent = [];
    const offers = [{ offerId: 'O', products: [{ code: 'SINGLE_RIDE' }] }];
    global.bru = {
      getEnvVar: (k) => env[k],
      setEnvVar: (k, v) => { env[k] = v; },
      sendRequest: (req, cb) => {
        const body = JSON.parse(req.data);
        sent.push(body);
        const selected = body.offerSearchCriteria?.productSelections;
        cb(null, { status: 200, data: selected
          ? { offers, problems: [{ code: 'PARAMETER_NOT_SUPPORTED', title: 'No product is sold for this selection without a trip: productSelections ignored.' }] }
          : { offers } });
      },
    };
    global.test = (name, fn) => { try { fn(); checks.push([name, 'pass']); } catch (e) { checks.push([name, e.message]); } };
    global.validationLogger = () => {};
    try {
      expect(await o.runOptionDiscovery(200, { offers })).toBe(true);
    } finally {
      delete global.bru; delete global.test; delete global.validationLogger;
    }
    return { failed: checks.filter(([, r]) => r !== 'pass').map(([name]) => name), selections: sent.filter((b) => b.offerSearchCriteria?.productSelections).length };
  }

  test('the run: given the trip product as declared, it failed a check; as the copy is now, it asks no such product and fails nothing', async () => {
    // As the run's copy was: the framework's first product, declared.
    const before = await runWithoutTrip({ offerOptionValues: { [PRODUCT]: [{ productCode: 'TB' }] }, __offerOptionDeclared: { [PRODUCT]: true } });
    expect(before.failed).toEqual([`🧭 Offer request option ${PRODUCT} — declared in the Test Framework, taken by the provider`]);
    expect(before.selections).toBeGreaterThan(0);
    // As it is now.
    const now = await runWithoutTrip(copyOf([discovery('PLACES', 3)]).PLACES);
    expect(now).toEqual({ failed: [], selections: 0 });
  });
});
