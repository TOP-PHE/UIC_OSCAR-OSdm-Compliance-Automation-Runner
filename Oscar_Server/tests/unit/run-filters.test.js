// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * run-filters.test.js — what a batch runs, chosen at launch (#1029): the
 * facets of a scenario, the checks of a selection and what it keeps.
 */

const path = require('node:path');
const RF = require('../../src/utils/runFilters');
const K = require('../../src/utils/capabilities');
const { capabilityCoverageOf } = require('../../src/utils/capabilityCoverage');

const DATA = path.resolve(__dirname, '../../../Bruno_Collection/data_base');
const simulator = require(path.join(DATA, 'simulator_datafile.json'));
const catalogue = require(path.join(DATA, 'scenario_catalogue.json')).entries;

// #1726: a scenario's capability is worked out once for its facets.
describe('the facets of a data file read each scenario\'s capability once', () => {
  const codes = simulator.scenarios.map((s) => s.code);

  test('one derivation per scenario that the catalogue does not name, none for the others', () => {
    const derived = jest.spyOn(K, 'derivedCapability');
    try {
      RF.facetsOf(codes, { datafile: simulator, entries: [] });
      expect(derived).toHaveBeenCalledTimes(codes.length);
      derived.mockClear();
      const facets = RF.facetsOf(codes.slice(0, 40), { datafile: simulator, entries: catalogue });
      expect(facets).toHaveLength(40);
      expect(derived.mock.calls.length).toBeLessThanOrEqual(40);
    } finally {
      derived.mockRestore();
    }
  });

  test('a capability that is in no group is filed under Sale, in the facet as in groupOf()', () => {
    const derived = jest.spyOn(K, 'derivedCapability').mockReturnValue('NOT_A_CAPABILITY');
    try {
      const scenario = simulator.scenarios[0];
      expect(K.CAPABILITY.has('NOT_A_CAPABILITY')).toBe(false);
      expect(RF.groupOf(scenario, simulator, [])).toBe('Sale');
      expect(RF.groupsOf(scenario, simulator, [])).toEqual(['Sale']);
      const [facet] = RF.facetsOf([scenario.code], { datafile: simulator, entries: [] });
      expect([facet.group, facet.groups]).toEqual(['Sale', ['Sale']]);
    } finally {
      derived.mockRestore();
    }
  });

  test('the group and the groups of every scenario of the simulator are those of groupOf() and groupsOf()', () => {
    for (const entries of [catalogue, []]) {
      const facets = RF.facetsOf(codes, { datafile: simulator, entries });
      expect(facets).toHaveLength(codes.length);
      const byCode = new Map(simulator.scenarios.map((s) => [s.code, s]));
      for (const facet of facets) {
        const scenario = byCode.get(facet.code);
        expect(facet.group).toBe(RF.groupOf(scenario, simulator, entries));
        expect(facet.groups).toEqual(RF.groupsOf(scenario, simulator, entries));
        expect(facet.groups[0]).toBe(facet.group);
      }
      // Every group has scenarios there, and a fare refund is kept by two boxes.
      expect(new Set(facets.map((f) => f.group)).size).toBeGreaterThan(3);
      expect(facets.some((f) => f.groups.length === 2 && f.groups[0] === 'Fares' && f.groups[1] === 'Refund')).toBe(true);
    }
  });

  test('a facet names its members in the same order', () => {
    const [facet] = RF.facetsOf(codes.slice(0, 1), { datafile: simulator, entries: catalogue });
    expect(Object.keys(facet)).toEqual(['code', 'category', 'modes', 'group', 'groups', 'form', 'lastRun', 'toRunAgain']);
  });
});

describe('the category of a scenario', () => {
  test('the simulator\'s deliberate errors, expected refusals, else happy flows', () => {
    expect(RF.categoryOf({ code: 'SIM_WRONG_BOOKING_PRICE_38' })).toBe('simulated');
    expect(RF.categoryOf({ code: 'SIM_FAULT_OFFER_500_38' })).toBe('simulated');
    expect(RF.categoryOf({ code: 'ANY', simulatorFaults: 'OFFER_500' })).toBe('simulated');
    expect(RF.categoryOf({ code: 'ANY', simulatorFaults: ['OFFER_500'] })).toBe('simulated');
    expect(RF.categoryOf({ code: 'ANY', simulatorFaults: ' ' })).toBe('happy');
    expect(RF.categoryOf({ code: 'NHF_SALE_NO_PASSENGER' })).toBe('refusal');
    expect(RF.categoryOf({ code: 'OTST_REFUND_TWICE', scenarioType: 'REFUND', refundAgainProbe: 'on' })).toBe('refusal');
    expect(RF.categoryOf({ code: 'OTST_SALE_ONE_WAY_1ADT', scenarioType: 'SALE' })).toBe('happy');
    expect([RF.categoryOf(null), RF.categoryOf({})]).toEqual(['happy', 'happy']);
  });

  test('#1519: an intrusion test is a category of its own, whether by its code or by the fault it asks', () => {
    expect(RF.categoryOf({ code: 'SIM_FAULT_ATTACK_SCRIPT_IN_ANSWER_38' })).toBe('intrusion');
    expect(RF.categoryOf({ code: 'ANY', simulatorFaults: 'attack.template-in-answer' })).toBe('intrusion');
    expect(RF.categoryOf({ code: 'ANY', simulatorFaults: ['offer.price-below-parts', ' attack.redirect-internal'] })).toBe('intrusion');
    expect(RF.categoryOf({ code: 'ANY', simulatorFaults: 'offer.price-below-parts, attack.script-in-answer' })).toBe('intrusion');
    // Read as the collection reads it (simulatorFaultsValue()): words split on spaces and commas.
    expect(RF.categoryOf({ code: 'ANY', simulatorFaults: 'offer.price-below-parts,attack.script-in-answer' })).toBe('intrusion');
    // Another fault, or a word only containing "attack", is a simulated error.
    expect(RF.categoryOf({ code: 'ANY', simulatorFaults: ['offer.price-below-parts'] })).toBe('simulated');
    expect(RF.categoryOf({ code: 'ANY', simulatorFaults: 'counter.attack' })).toBe('simulated');
    expect(RF.categoryOf({ code: 'SIM_FAULT_OFFER_500_38' })).toBe('simulated');
    expect(RF.CATEGORIES).toEqual(['happy', 'refusal', 'simulated', 'intrusion']);
    expect(RF.SIMULATED_CATEGORIES).toEqual(['simulated', 'intrusion']);
    // Neither runs by default.
    expect(RF.DEFAULT_SELECTION.categories).toEqual(['happy', 'refusal']);
    expect(RF.CATEGORY_TEXT.intrusion).toBe('Intrusion tests (suspend the endpoint)');
  });

  test('#1519: ticking the simulated errors runs no intrusion test, and the other way round', () => {
    const facets = [
      { code: 'S1', category: 'simulated', modes: ['PRODUCT'], group: 'Sale', groups: ['Sale'], form: 'SEARCH', lastRun: 'never', toRunAgain: true },
      { code: 'I1', category: 'intrusion', modes: ['PRODUCT'], group: 'Sale', groups: ['Sale'], form: 'SEARCH', lastRun: 'never', toRunAgain: true },
    ];
    expect(RF.selectCodes(facets, RF.withDefaults({ categories: ['simulated'] }))).toEqual(['S1']);
    expect(RF.selectCodes(facets, RF.withDefaults({ categories: ['intrusion'] }))).toEqual(['I1']);
    expect(RF.selectionLabel({ categories: ['intrusion'] })).toBe('Intrusion tests (suspend the endpoint)');
    expect(RF.selectionProblem({ categories: ['intrusion'] })).toBeNull();
  });

  test('on the simulator\'s data file: every SIM_FAULT_ATTACK_ is an intrusion test, every other SIM_WRONG_ and SIM_FAULT_ a simulated error, nothing else is', () => {
    let intrusions = 0;
    for (const s of simulator.scenarios) {
      const intrusion = /^SIM_FAULT_ATTACK_/.test(s.code);
      const simulated = !intrusion && /^SIM_(WRONG|FAULT)_/.test(s.code);
      if (intrusion) intrusions += 1;
      expect([s.code, RF.categoryOf(s) === 'intrusion']).toEqual([s.code, intrusion]);
      expect([s.code, RF.categoryOf(s) === 'simulated']).toEqual([s.code, simulated]);
      if (!simulated && !intrusion) expect([s.code, RF.categoryOf(s)]).toEqual([s.code, K.isRefusalTest(s) ? 'refusal' : 'happy']);
    }
    // Three attacks in every OSDM version the simulator answers.
    expect(intrusions).toBeGreaterThanOrEqual(18);
  });
});

describe('the group and the form', () => {
  test('the group is the one the coverage report gives the scenario\'s main capability', () => {
    // The coverage report's own reading: one run per scenario, every row.
    const sample = simulator.scenarios.filter((s, i) => i % 7 === 0 && !/^SIM_(WRONG|FAULT)_/.test(s.code));
    const runs = Object.fromEntries(sample.map((s, i) => [s.code, { id: `r${i}`, status: 'COMPLETED', steps: [], checks: [], total: 1, failed: 0 }]));
    const df = { ...simulator, scenarios: sample, scenariosToRun: sample.map((s) => s.code) };
    const report = capabilityCoverageOf({ framework: {}, datafile: df, catalogue, runs });
    const groupOfCode = new Map();
    for (const row of report.capabilities) for (const t of row.tests) for (const f of t.forms) groupOfCode.set(f.code, row.group);
    for (const r of report.expectedRefusals) for (const f of r.forms) groupOfCode.set(f.code, K.CAPABILITY.get(r.capability).group);
    expect(groupOfCode.size).toBeGreaterThan(50);
    for (const [code, group] of groupOfCode) {
      expect([code, RF.groupOf(sample.find((s) => s.code === code), df, catalogue)]).toEqual([code, group]);
    }
  });

  test('the form of the offer request', () => {
    const df = { tripRequirements: [{ id: 1, tripType: 'SEARCH' }, { id: 2, tripType: 'SPECIFICATION' }] };
    expect(RF.formOf({ tripRequirementId: 1 }, df)).toBe('SEARCH');
    expect(RF.formOf({ tripRequirementId: 2 }, df)).toBe('SPECIFICATION');
    expect(RF.formOf({ tripRequirementId: 1, offersByTripIds: 'on' }, df)).toBe('TRIP_IDS');
    expect(RF.formOf({ tripRequirementId: 9 }, df)).toBe('SEARCH');
  });
});

describe('the last run', () => {
  const scenario = { code: 'A', scenarioType: 'SALE' };
  const { scenarioHash } = require('../../src/utils/frameworkCoverage');
  const hash = scenarioHash(scenario);

  test('never run, failed by its status or a failed check, else passed', () => {
    expect(RF.lastRunOf(undefined, scenario, 'V2')).toEqual({ lastRun: 'never', toRunAgain: true });
    expect(RF.lastRunOf({ status: 'FAILED', failed: 0 }, scenario, 'V2').lastRun).toBe('failed');
    expect(RF.lastRunOf({ status: 'COMPLETED', failed: 2 }, scenario, 'V2').lastRun).toBe('failed');
    expect(RF.lastRunOf({ status: 'COMPLETED', failed: 0 }, scenario, 'V2').lastRun).toBe('passed');
  });

  test('to run again when older than the collection or the scenario, or not known', () => {
    const run = (extra) => ({ status: 'COMPLETED', failed: 0, collection_version: 'V2', scenario_hash: hash, ...extra });
    expect(RF.lastRunOf(run(), scenario, 'V2').toRunAgain).toBe(false);
    expect(RF.lastRunOf(run({ collection_version: 'V1' }), scenario, 'V2').toRunAgain).toBe(true);
    expect(RF.lastRunOf(run({ scenario_hash: 'other' }), scenario, 'V2').toRunAgain).toBe(true);
    expect(RF.lastRunOf(run({ collection_version: null, scenario_hash: null }), scenario, 'V2').toRunAgain).toBe(true);
  });
});

describe('a selection', () => {
  test('is checked: an object of known keys and values', () => {
    expect(RF.selectionProblem(null)).toMatch(/must be an object/);
    expect(RF.selectionProblem([])).toMatch(/must be an object/);
    expect(RF.selectionProblem({ colour: 'red' })).toMatch(/selection\.colour is not known/);
    expect(RF.selectionProblem({ base: 'some' })).toMatch(/selection\.base must be one of all, list/);
    expect(RF.selectionProblem({ lastRun: 'yesterday' })).toMatch(/selection\.lastRun must be one of/);
    expect(RF.selectionProblem({ categories: 'happy' })).toMatch(/selection\.categories must be a list/);
    expect(RF.selectionProblem({ categories: ['happy', 'sad'] })).toMatch(/selection\.categories: unknown value "sad"/);
    expect(RF.selectionProblem({ groups: ['Sale', 'Nope'] })).toMatch(/selection\.groups: unknown value "Nope"/);
    expect(RF.selectionProblem({ forms: ['SEARCH', 'BY_FAX'] })).toMatch(/selection\.forms: unknown value "BY_FAX"/);
    expect(RF.selectionProblem({})).toBeNull();
    expect(RF.selectionProblem({ base: 'list', categories: [], groups: ['Refund'], forms: ['TRIP_IDS'], lastRun: 'failed' })).toBeNull();
  });

  const facets = [
    { code: 'H1', category: 'happy', group: 'Sale', form: 'SEARCH', lastRun: 'passed', toRunAgain: false },
    { code: 'H2', category: 'happy', group: 'Refund', form: 'TRIP_IDS', lastRun: 'failed', toRunAgain: false },
    { code: 'R1', category: 'refusal', group: 'Refund', form: 'SEARCH', lastRun: 'never', toRunAgain: true },
    { code: 'S1', category: 'simulated', group: 'Sale', form: 'SPECIFICATION', lastRun: 'failed', toRunAgain: true },
  ];

  test('by default keeps the happy flows and the expected refusals, not the simulated errors', () => {
    expect(RF.selectCodes(facets, {})).toEqual(['H1', 'H2', 'R1']);
    expect(RF.DEFAULT_SELECTION.categories).toEqual(['happy', 'refusal']);
  });

  test('keeps what every filter ticks: OR within a filter, AND between them', () => {
    expect(RF.selectCodes(facets, { categories: ['simulated'] })).toEqual(['S1']);
    expect(RF.selectCodes(facets, { categories: ['happy', 'refusal'], groups: ['Refund'] })).toEqual(['H2', 'R1']);
    expect(RF.selectCodes(facets, { categories: ['happy', 'refusal', 'simulated'], forms: ['SEARCH'] })).toEqual(['H1', 'R1']);
    expect(RF.selectCodes(facets, { categories: ['happy', 'refusal', 'simulated'], lastRun: 'failed' })).toEqual(['H2', 'S1']);
    expect(RF.selectCodes(facets, { categories: ['happy', 'refusal', 'simulated'], lastRun: 'toRunAgain' })).toEqual(['R1', 'S1']);
    expect(RF.selectCodes(facets, { categories: [] })).toEqual([]);
  });

  test('the preview counts what the base holds, value by value, and what the selection keeps', () => {
    const p = RF.previewOf(facets, { categories: ['refusal'] });
    expect(p.total).toBe(4);
    expect(p.selected).toBe(1);
    expect(p.counts.categories).toEqual({ happy: 2, refusal: 1, simulated: 1, intrusion: 0 });
    expect(p.counts.forms).toEqual({ SEARCH: 2, SPECIFICATION: 1, TRIP_IDS: 1, NON_TRIP_PLACES: 0, NON_TRIP_ZONES: 0, NON_TRIP_NUTS: 0 });
    expect(p.counts.groups.Refund).toBe(2);
    expect(Object.keys(p.counts.groups)).toEqual([...K.GROUPS]);
    expect(p.counts.lastRun).toEqual({ all: 4, toRunAgain: 2, failed: 2 });
    expect(p.labels.categories).toEqual(RF.CATEGORY_TEXT);
  });

  // #1045: a fare refund is a refund too. On gamma, Refund + Fare based kept
  // nothing: the fare refunds were in the Fares group only.
  test('#1045: a fare refund is kept by the Refund box as well as by Fares; its group stays Fares', () => {
    const scenario = (code) => simulator.scenarios.find((s) => s.code === code);
    const fareRefund = scenario('SIM_FARE_REFUND_1ADT_38');
    expect(RF.groupOf(fareRefund, simulator, catalogue)).toBe('Fares');
    expect(RF.groupsOf(fareRefund, simulator, catalogue)).toEqual(['Fares', 'Refund']);
    expect(RF.groupsOf(scenario('SIM_FARE_SPEC_1ADT_38'), simulator, catalogue)).toEqual(['Fares']);
    expect(RF.groupsOf(scenario('SIM_REFUND_OVERRULE_TECHNICAL_FAILURE_38'), simulator, catalogue)).toEqual(['Refund']);

    const codes = simulator.scenarios.map((s) => s.code).filter((c) => /_38$/.test(c));
    const all = RF.facetsOf(codes, { datafile: simulator, entries: catalogue });
    const refunds = RF.selectCodes(all, { categories: ['happy'], modes: ['FARE'], groups: ['Refund'] });
    expect(refunds).toEqual(['SIM_VARIANT_BOOKING_WITHOUT_FULFILLMENTS_FARE_REFUND_1ADT_38', 'SIM_FARE_REFUND_1ADT_38', 'SIM_FARE_REFUND_SRCH_1ADT_38', 'SIM_FARE_REFUND_TRIPIDS_1ADT_38', 'SIM_FARE_REFUND_FEE_1ADT_38', 'SIM_FARE_REFUND_COMBINING_1ADT_38', 'SIM_FARE_REFUND_NON_FLEX_1ADT_38']);
    expect(RF.selectCodes(all, { categories: ['happy'], modes: ['FARE'], groups: ['Fares'] })).toEqual(expect.arrayContaining(refunds));
    // Counted under both boxes; a facet made before `groups` counts under its group only.
    const p = RF.previewOf([...all.filter((x) => refunds.includes(x.code)), { code: 'OLD', category: 'happy', group: 'Fares', form: 'SEARCH' }], {});
    expect([p.counts.groups.Refund, p.counts.groups.Fares]).toEqual([7, 8]);
  });

  test('#1039: the distribution modes, as the Test Framework reads them', () => {
    const df = { scenarios: [], offerSearchCriteriaList: [] };
    expect(RF.modesOf({ code: 'P' }, df)).toEqual(['PRODUCT']);
    expect(RF.modesOf({ code: 'F', offerSearchCriteria: { requestedOfferParts: ['FARE_ADMISSION'] } }, df)).toEqual(['FARE']);
    expect(RF.modesOf({ code: 'B', offerSearchCriteria: { requestedOfferParts: ['ADMISSION', 'FARE_ADMISSION'] }, bookMode: 'PRODUCT' }, df)).toEqual(['PRODUCT', 'FARE']);
    expect(RF.modesOf({ code: 'N', expectFares: false }, df)).toEqual(['FARE']);
    expect(RF.modesOf(null, df)).toEqual(['PRODUCT']);
  });

  test('#1039: product based, fare based, or both; a scenario of both modes runs with either', () => {
    const modal = [
      { code: 'P1', category: 'happy', modes: ['PRODUCT'], group: 'Sale', form: 'SEARCH', lastRun: 'never', toRunAgain: true },
      { code: 'F1', category: 'happy', modes: ['FARE'], group: 'Fares', form: 'SEARCH', lastRun: 'never', toRunAgain: true },
      { code: 'B1', category: 'refusal', modes: ['PRODUCT', 'FARE'], group: 'Fares', form: 'SEARCH', lastRun: 'never', toRunAgain: true },
      { code: 'X1', category: 'happy', group: 'Sale', form: 'SEARCH', lastRun: 'never', toRunAgain: true },
    ];
    expect(RF.selectCodes(modal, { modes: ['FARE'] })).toEqual(['F1', 'B1']);
    expect(RF.selectCodes(modal, { modes: ['PRODUCT'] })).toEqual(['P1', 'B1', 'X1']);
    expect(RF.selectCodes(modal, {})).toEqual(['P1', 'F1', 'B1', 'X1']);
    expect(RF.selectCodes(modal, { modes: [] })).toEqual([]);
    const p = RF.previewOf(modal, { modes: ['FARE'] });
    expect(p.counts.modes).toEqual({ PRODUCT: 3, FARE: 2 });
    expect(p.selected).toBe(2);
    expect(p.labels.modes).toEqual({ PRODUCT: 'Product based', FARE: 'Fare based' });
    expect(RF.DEFAULT_SELECTION.modes).toEqual(['PRODUCT', 'FARE']);
    expect(RF.withDefaults({}).modes).toEqual(['PRODUCT', 'FARE']);
    expect(RF.selectionProblem({ modes: ['FARE', 'BOTH'] })).toMatch(/selection\.modes: unknown value "BOTH"/);
    expect(RF.selectionProblem({ modes: 'FARE' })).toMatch(/selection\.modes must be a list/);
    expect(RF.selectionProblem({ modes: ['PRODUCT'] })).toBeNull();
  });

  test('#1039: on the simulator, the fare scenarios are fare based and a product request checking no fare is product based', () => {
    const codes = simulator.scenarios.filter((s) => /_38$/.test(s.code)).map((s) => s.code);
    const f = RF.facetsOf(codes, { datafile: simulator, entries: catalogue });
    const fare = f.filter((x) => x.modes.includes('FARE')).map((x) => x.code);
    expect(fare.length).toBeGreaterThan(10);
    expect(fare.every((c) => /FARE/.test(c))).toBe(true);
    expect(f.filter((x) => /^SIM_(FARE|NHF_FARE)_/.test(x.code)).every((x) => x.modes.includes('FARE'))).toBe(true);
    expect(f.find((x) => x.code === 'SIM_WRONG_FARE_UNREQUESTED_38').modes).toEqual(['PRODUCT']);
    expect(f.find((x) => x.code === 'SIM_SALE_SEARCH_1ADT_38').modes).toEqual(['PRODUCT']);
  });

  test('the facets follow the data file, in the order of the codes asked', () => {
    const codes = ['SIM_WRONG_BOOKING_PRICE_38', 'NOT_IN_THE_FILE', 'SIM_SALE_SEARCH_1ADT_38'];
    const f = RF.facetsOf(codes, { datafile: simulator, entries: catalogue });
    expect(f.map((x) => [x.code, x.category])).toEqual([['SIM_WRONG_BOOKING_PRICE_38', 'simulated'], ['SIM_SALE_SEARCH_1ADT_38', 'happy']]);
    expect(f[1]).toMatchObject({ group: 'Sale', form: 'SEARCH', modes: ['PRODUCT'], lastRun: 'never', toRunAgain: true });
  });
});

describe('what a batch ran, in words (#1029 PR 3)', () => {
  test('the categories are always said, a filter keeping every value is not', () => {
    expect(RF.selectionLabel({})).toBe('Happy flows + Expected refusals');
    expect(RF.selectionLabel(RF.DEFAULT_SELECTION)).toBe('Happy flows + Expected refusals');
    expect(RF.selectionLabel({ categories: [...RF.CATEGORIES] })).toBe('Every category');
    expect(RF.selectionLabel({ categories: ['simulated'] })).toBe('Simulated errors');
  });

  test('the run list, the groups, the forms and the last run, in that order', () => {
    expect(RF.selectionLabel({ categories: ['refusal'], groups: ['Refund'] })).toBe('Expected refusals · Refund');
    expect(RF.selectionLabel({
      base: 'list', categories: ['simulated'], groups: ['Sale', 'Refund', 'Exchange', 'Fares'], forms: ['TRIP_IDS', 'SEARCH'], lastRun: 'failed',
    })).toBe('Run list · Simulated errors · 4 capabilities · Trip id + Search · Failed at the last run');
    expect(RF.selectionLabel({ lastRun: 'toRunAgain', forms: ['SPECIFICATION'] })).toBe('Happy flows + Expected refusals · Specification · To run again');
    // #1039: one mode is named, both are not.
    expect(RF.selectionLabel({ modes: ['FARE'], groups: ['Fares'] })).toBe('Happy flows + Expected refusals · Fare based · Fares');
    expect(RF.selectionLabel({ modes: ['FARE', 'PRODUCT'] })).toBe('Happy flows + Expected refusals');
  });

  test('every value of a filter in another order is still every value', () => {
    expect(RF.selectionLabel({ groups: [...K.GROUPS].reverse(), forms: [...RF.FORMS].reverse() })).toBe('Happy flows + Expected refusals');
  });

  test('up to three values are named, more are counted', () => {
    expect(RF.selectionLabel({ groups: K.GROUPS.slice(0, 3) })).toBe(`Happy flows + Expected refusals · ${K.GROUPS.slice(0, 3).join(' + ')}`);
    expect(RF.selectionLabel({ groups: K.GROUPS.slice(0, 4) })).toBe('Happy flows + Expected refusals · 4 capabilities');
  });
});
