// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * through-tickets.test.js — #1643: one ticket sold over several carriers is
 * declared in the Test Framework (the regimes, and whether the tags offered
 * are sent back at booking), warned by the golden rule, given to the run's
 * copy, counted in the coverage and in the catalogue, and ticked on the Test
 * Framework page.
 */

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const T = require('../../src/utils/throughTickets');
const rules = require('../../public/js/framework-rules.js');
const { annotateDatafile } = require('../../src/utils/frameworkGating');
const { declaredFunctions, functionsOf, coverageOf } = require('../../src/utils/frameworkCoverage');
const { coverageMatrixOf, warnedElements, declarationOf } = require('../../src/utils/coverageMatrix');
const K = require('../../src/utils/capabilities');
const { capabilityCoverageOf, capabilityDeclaration, CAPABILITY_FUNCTIONS } = require('../../src/utils/capabilityCoverage');
const { requirementsOf, missingFor, dataNeedsOf, needsText, simulatorFacts, NEEDS_KEYS } = require('../../src/utils/scenarioCatalogue');
const { pageConstant, pageTableTexts } = require('../helpers/page-constant');
const { pageScript } = require('../helpers/page-source');
const { esc } = require('../../public/js/esc.js');

const simulator = require(path.join(__dirname, '..', '..', '..', 'Bruno_Collection', 'data_base', 'simulator_datafile.json'));
// A real sale of the simulator, given what a through-ticket scenario names.
const base = simulator.scenarios.find((s) => s.code === 'SIM_SALE_SEARCH_1ADT_38');
const sale = (code, extra = {}) => ({ ...structuredClone(base), code, ...extra });
const datafileOf = (scenarios) => ({ ...structuredClone(simulator), scenarios, scenariosToRun: scenarios.map((s) => s.code) });

describe('#1643 the module', () => {
  test('it exports the file\'s own lists and readers, and the server\'s words for each regime and for no other', () => {
    for (const name of ['THROUGH_TICKET_REGIMES', 'THROUGH_TICKET_CONDITIONS', 'THROUGH_TICKET_TAGS', 'declaredThroughTicketRegimes', 'sendsThroughTicketTags']) {
      expect([name, T[name] === rules[name]]).toEqual([name, true]);
    }
    expect(Object.keys(T.THROUGH_TICKET_TEXT)).toEqual([...T.THROUGH_TICKET_REGIMES]);
    expect(Object.isFrozen(T.THROUGH_TICKET_TEXT)).toBe(true);
    for (const regime of T.THROUGH_TICKET_REGIMES) {
      expect([regime, T.THROUGH_TICKET_TEXT[regime].includes(regime)]).toEqual([regime, true]);
      expect(T.throughTicketWords(regime)).toBe(T.THROUGH_TICKET_TEXT[regime]);
    }
    // A value that is no regime is named as it is.
    expect(T.throughTicketWords('CIV')).toBe('naming CIV');
  });

  test('a regime is declared only when listed', () => {
    for (const fw of [undefined, null, {}, { throughTicketRegimes: [] }, { throughTicketRegimes: 'EU_PRR' }, { throughTicketRegimes: ['CIV'] }]) {
      expect([fw, T.throughTicketDeclared(fw, 'EU_PRR')]).toEqual([fw, false]);
    }
    expect(T.throughTicketDeclared({ throughTicketRegimes: ['RESPLUS', 'EU_PRR'] }, 'EU_PRR')).toBe(true);
    expect(T.throughTicketDeclared({ throughTicketRegimes: ['RESPLUS', 'EU_PRR'] }, 'CIT_AJC')).toBe(false);
    // A value no framework can declare is never declared, even when a stored list names it.
    expect(T.throughTicketDeclared({ throughTicketRegimes: ['CIV'] }, 'CIV')).toBe(false);
  });
});

describe('#1643 what a scenario expects', () => {
  test('the conditions and the tags are the texts of its two lists, trimmed, each once, in order', () => {
    const sc = { regulatoryConditions: [' EU_PRR ', 'CIV', 'EU_PRR', '', '  ', 7, null, ['CIT_AJC']], throughTicketTags: ['RESPLUS', 'RESPLUS ', { tag: 'X' }] };
    expect(T.regulatoryConditionsOf(sc)).toEqual(['EU_PRR', 'CIV']);
    expect(T.throughTicketTagsOf(sc)).toEqual(['RESPLUS']);
    expect(T.throughTicketValuesOf(sc)).toEqual(['EU_PRR', 'CIV', 'RESPLUS']);
    expect(T.expectsThroughTicket(sc)).toBe(true);
    // A value named in both lists counts once.
    expect(T.throughTicketValuesOf({ regulatoryConditions: ['A', 'B'], throughTicketTags: ['B', 'C'] })).toEqual(['A', 'B', 'C']);
    // A list given as its text is the same list.
    const asText = { regulatoryConditions: ' EU_PRR, CIT_AJC ,EU_PRR,, ', throughTicketTags: 'RESPLUS' };
    expect([T.regulatoryConditionsOf(asText), T.throughTicketTagsOf(asText), T.expectsThroughTicket(asText)]).toEqual([['EU_PRR', 'CIT_AJC'], ['RESPLUS'], true]);
    // A text of more than 120 characters is left out, and a list is read to its eighth value.
    expect(T.regulatoryConditionsOf({ regulatoryConditions: ['x'.repeat(121), 'y'.repeat(120)] })).toEqual(['y'.repeat(120)]);
    expect(T.throughTicketTagsOf({ throughTicketTags: Array.from({ length: 12 }, (_, i) => `T${i}`) })).toEqual(['T0', 'T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7']);
  });

  test('the server reads a scenario\'s two lists as the collection does', () => {
    const collection = require('../../../Bruno_Collection/library-bruno/throughTickets.js');
    const scenarios = [
      { regulatoryConditions: ['EU_PRR', 'CIT_AJC'], throughTicketTags: ['RESPLUS'] },
      { regulatoryConditions: ' EU_PRR, CIT_AJC ,EU_PRR,, ', throughTicketTags: 'RESPLUS , X' },
      { regulatoryConditions: [' EU_PRR ', 'CIV', 'EU_PRR', '', '  ', 7, null, ['CIT_AJC']], throughTicketTags: ['RESPLUS', 'RESPLUS ', { tag: 'X' }] },
      { regulatoryConditions: ['x'.repeat(121), 'y'.repeat(120)], throughTicketTags: Array.from({ length: 12 }, (_, i) => `T${i}`) },
      { regulatoryConditions: null, throughTicketTags: { 0: 'RESPLUS' } }, { regulatoryConditions: 7, throughTicketTags: true }, { regulatoryConditions: '', throughTicketTags: ' , ' },
      { regulatoryConditions: ['EU_PRR'], coveredLegs: [1] }, { throughTicketTags: ['RESPLUS'] }, {},
    ];
    for (const sc of scenarios) {
      const read = collection.expectationsOf(sc);
      expect([sc, T.regulatoryConditionsOf(sc), T.throughTicketTagsOf(sc)]).toEqual([sc, read ? read.conditions : [], read ? read.tags : []]);
    }
  });

  test('a scenario that names none, or is no scenario, expects nothing', () => {
    for (const sc of [undefined, null, 'EU_PRR', 7, [], ['EU_PRR'], {}, { regulatoryConditions: 7, throughTicketTags: true }, { regulatoryConditions: [], throughTicketTags: [''] }, { regulatoryConditions: ' , ', throughTicketTags: '' },
      { regulatoryConditions: null, throughTicketTags: { 0: 'RESPLUS' } }]) {
      expect([sc, T.regulatoryConditionsOf(sc), T.throughTicketTagsOf(sc), T.throughTicketValuesOf(sc), T.expectsThroughTicket(sc)]).toEqual([sc, [], [], [], false]);
    }
    expect(T.expectsThroughTicket({ throughTicketTags: ['RESPLUS'] })).toBe(true);
    expect(T.expectsThroughTicket({ regulatoryConditions: ['EU_PRR'] })).toBe(true);
    // A list is no scenario, even one that carries the two members.
    const list = Object.assign([], { regulatoryConditions: ['EU_PRR'], throughTicketTags: ['RESPLUS'] });
    expect([T.regulatoryConditionsOf(list), T.throughTicketTagsOf(list), T.expectsThroughTicket(list)]).toEqual([[], [], false]);
  });
});

describe('#1643 the golden rule', () => {
  const sc = { regulatoryConditions: ['EU_PRR', 'CIV'], throughTicketTags: ['RESPLUS'] };

  test('one warning per value expected that is no declared regime, a value OSCAR cannot declare included', () => {
    expect(T.undeclaredThroughTickets(sc, {})).toEqual(['throughTicket:EU_PRR', 'throughTicket:CIV', 'throughTicket:RESPLUS']);
    expect(T.undeclaredThroughTickets(sc, { throughTicketRegimes: ['EU_PRR'] })).toEqual(['throughTicket:CIV', 'throughTicket:RESPLUS']);
    expect(T.undeclaredThroughTickets(sc, { throughTicketRegimes: ['EU_PRR', 'CIT_AJC', 'RESPLUS'] })).toEqual(['throughTicket:CIV']);
    expect(T.undeclaredThroughTickets(sc, { throughTicketRegimes: ['EU_PRR', 'CIV', 'RESPLUS'] })).toEqual(['throughTicket:CIV']);
    expect(T.undeclaredThroughTickets({ regulatoryConditions: ['EU_PRR'], throughTicketTags: ['RESPLUS'] }, { throughTicketRegimes: ['RESPLUS', 'EU_PRR'] })).toEqual([]);
    for (const none of [{}, null, undefined, { code: 'A' }]) expect(T.undeclaredThroughTickets(none, {})).toEqual([]);
  });

  test('the annotation writes them on the scenario, and takes them off once the regime is declared', () => {
    const df = datafileOf([sale('TT_EU', { regulatoryConditions: ['EU_PRR'] }), sale('TT_TAG', { throughTicketTags: ['RESPLUS'] }), sale('PLAIN')]);
    const warned = (code) => (df.scenarios.find((s) => s.code === code).__featureNotDeclaredWarnings || []).filter((w) => w.startsWith('throughTicket:'));
    const others = (code) => (df.scenarios.find((s) => s.code === code).__featureNotDeclaredWarnings || []).filter((w) => !w.startsWith('throughTicket:'));
    const fw = { salesFlows: ['SALE'] };
    annotateDatafile(df, fw);
    expect([warned('TT_EU'), warned('TT_TAG'), warned('PLAIN')]).toEqual([['throughTicket:EU_PRR'], ['throughTicket:RESPLUS'], []]);
    // The regimes add nothing to what the same sale is warned of without them.
    expect([others('TT_EU'), others('TT_TAG')]).toEqual([others('PLAIN'), others('PLAIN')]);
    annotateDatafile(df, { ...fw, throughTicketRegimes: ['EU_PRR'] });
    expect([warned('TT_EU'), warned('TT_TAG')]).toEqual([[], ['throughTicket:RESPLUS']]);
    annotateDatafile(df, { ...fw, throughTicketRegimes: ['EU_PRR', 'RESPLUS'] });
    expect([warned('TT_EU'), warned('TT_TAG')]).toEqual([[], []]);
  });
});

describe('#1643 the run\'s copy', () => {
  const scenarios = () => [
    { code: 'A', throughTicketTags: ['RESPLUS'] },
    { code: 'B', throughTicketTags: ['RESPLUS'], sendThroughTicketTags: false },
    { code: 'C', throughTicketTags: ['RESPLUS'], sendThroughTicketTags: null },
    { code: 'D', regulatoryConditions: ['EU_PRR'] },
    { code: 'E', throughTicketTags: [] },
    null,
    { code: 'F', throughTicketTags: ['RESPLUS'], sendThroughTicketTags: true },
    { code: 'G', throughTicketTags: ['  '] },
    { code: 'H', throughTicketTags: 'RESPLUS', sendThroughTicketTags: '' },
  ];
  const sent = (df) => df.scenarios.map((s) => (s ? s.sendThroughTicketTags : 'none'));

  test('a scenario that expects a tag and says nothing itself sends the tags back, where the framework says so', () => {
    const df = { scenarios: scenarios() };
    expect(T.withThroughTicketTags(df, { throughTicketRegimes: ['EU_PRR', 'RESPLUS'], throughTicketTagsAtBooking: true })).toBe(3);
    // Its own answer wins (B, F); a condition is never sent back (D); no tag, nothing to send (E, G); an empty text is no answer (H).
    expect(sent(df)).toEqual([true, false, true, undefined, undefined, 'none', true, undefined, true]);
    // A second pass finds nothing left to give.
    expect(T.withThroughTicketTags(df, { throughTicketRegimes: ['RESPLUS'], throughTicketTagsAtBooking: true })).toBe(0);
  });

  test('nothing is given when the switch is off, when no declared regime is a tag, or when there is no list of scenarios', () => {
    for (const fw of [{}, null, { throughTicketRegimes: ['RESPLUS'] }, { throughTicketRegimes: ['RESPLUS'], throughTicketTagsAtBooking: false },
      { throughTicketRegimes: ['RESPLUS'], throughTicketTagsAtBooking: 'true' }, { throughTicketRegimes: ['EU_PRR', 'CIT_AJC'], throughTicketTagsAtBooking: true },
      { throughTicketTagsAtBooking: true }]) {
      const df = { scenarios: scenarios() };
      expect([fw, T.withThroughTicketTags(df, fw)]).toEqual([fw, 0]);
      expect(df).toEqual({ scenarios: scenarios() });
    }
    const on = { throughTicketRegimes: ['RESPLUS'], throughTicketTagsAtBooking: true };
    for (const df of [undefined, null, {}, { scenarios: 'A' }, { scenarios: { 0: { throughTicketTags: ['RESPLUS'] } } }]) expect([df, T.withThroughTicketTags(df, on)]).toEqual([df, 0]);
  });
});

describe('#1643 what a framework writer refuses', () => {
  const REGIMES = 'EU_PRR, CIT_AJC, RESPLUS';

  test('absent, empty, any known regimes without repeats, and a boolean switch pass', () => {
    for (const fw of [{}, { throughTicketRegimes: undefined }, { throughTicketRegimes: null }, { throughTicketRegimes: [] }, { throughTicketRegimes: ['RESPLUS'] },
      { throughTicketRegimes: ['RESPLUS', 'CIT_AJC', 'EU_PRR'] }, { throughTicketTagsAtBooking: true }, { throughTicketTagsAtBooking: false }, { throughTicketTagsAtBooking: null },
      { throughTicketRegimes: ['EU_PRR'], throughTicketTagsAtBooking: true }]) {
      expect([fw, T.throughTicketProblem(fw)]).toEqual([fw, null]);
    }
    // What is no framework is not this check's to refuse.
    for (const none of [undefined, null, 'x', 7, []]) expect([none, T.throughTicketProblem(none)]).toEqual([none, null]);
  });

  test('a value that is no list, a value that is no regime, a regime twice, a switch that is no boolean: one sentence each', () => {
    for (const notList of ['EU_PRR', 7, true, { 0: 'EU_PRR' }]) {
      expect(T.throughTicketProblem({ throughTicketRegimes: notList })).toBe(`throughTicketRegimes must be a list of regimes (${REGIMES}).`);
    }
    expect(T.throughTicketProblem({ throughTicketRegimes: ['EU_PRR', 'CIV'] })).toBe(`throughTicketRegimes: CIV is not a through-ticket regime (${REGIMES}).`);
    expect(T.throughTicketProblem({ throughTicketRegimes: ['eu_prr', 7, null] })).toBe(`throughTicketRegimes: eu_prr, 7, null is not a through-ticket regime (${REGIMES}).`);
    expect(T.throughTicketProblem({ throughTicketRegimes: ['EU_PRR', 'RESPLUS', 'EU_PRR'] })).toBe('throughTicketRegimes names a regime twice.');
    // An unknown value is said before a repeat.
    expect(T.throughTicketProblem({ throughTicketRegimes: ['X', 'X'] })).toMatch(/^throughTicketRegimes: X, X is not a through-ticket regime/);
    for (const notBoolean of ['true', 'yes', 1, 0, [], {}]) {
      expect([notBoolean, T.throughTicketProblem({ throughTicketRegimes: ['RESPLUS'], throughTicketTagsAtBooking: notBoolean })]).toEqual([notBoolean, 'throughTicketTagsAtBooking must be true or false.']);
    }
    // The list is read first.
    expect(T.throughTicketProblem({ throughTicketRegimes: 'x', throughTicketTagsAtBooking: 'x' })).toMatch(/^throughTicketRegimes must be a list/);
  });

  test('what is echoed of values that are no regime is bounded: five of them, forty characters each', () => {
    const long = 'A'.repeat(500);
    const said = T.throughTicketProblem({ throughTicketRegimes: [long, 'B1', 'B2', 'B3', 'B4', 'B5', 'B6'] });
    expect(said).toBe(`throughTicketRegimes: ${'A'.repeat(40)}, B1, B2, B3, B4 is not a through-ticket regime (${REGIMES}).`);
    expect(said.length).toBeLessThan(160);
  });

  test('the three framework writers ask it, in the chain the other declarations are checked in', () => {
    for (const [file, name] of [['company-test-framework.js', 'configPayload'], ['company-checklist.js', 'proposedFramework'], ['company.js', 'framework']]) {
      const src = fs.readFileSync(path.join(__dirname, '../../src/api/routes', file), 'utf8');
      expect(src).toContain("const { throughTicketProblem } = require('../../utils/throughTickets');");
      expect([file, src.split('throughTicketProblem(').length - 1]).toEqual([file, 1]);
      expect(src).toContain(`|| directBookingProblem(${name}.directBooking) || throughTicketProblem(${name})\n    || timeZoneProblem(${name}.timeZone);`);
    }
  });
});

describe('#1643 the coverage of what the framework declares', () => {
  test('a declared regime is a row of its own group; none declared, no row', () => {
    expect(declaredFunctions({ throughTicketRegimes: ['RESPLUS', 'EU_PRR'] }).filter((r) => r.id.startsWith('throughTicket:'))).toEqual([
      { id: 'throughTicket:EU_PRR', group: 'Through tickets', label: 'Through ticket under the European passenger rights regulation (EU_PRR)' },
      { id: 'throughTicket:RESPLUS', group: 'Through tickets', label: 'Through ticket tagged RESPLUS (the Swedish regulation)' },
    ]);
    expect(declaredFunctions({ throughTicketRegimes: ['CIT_AJC'] }).find((r) => r.id === 'throughTicket:CIT_AJC').label)
      .toBe("Through ticket under CIT's Agreement on Journey Continuation (CIT_AJC)");
    for (const fw of [{}, { throughTicketRegimes: [] }, { throughTicketRegimes: ['CIV'] }, { throughTicketRegimes: 'EU_PRR' }]) {
      expect(declaredFunctions(fw).filter((r) => r.id.startsWith('throughTicket:'))).toEqual([]);
    }
  });

  test('a scenario exercises each value it expects, under the ids the declared rows have', () => {
    const ids = functionsOf(sale('TT', { regulatoryConditions: ['EU_PRR', 'CIV'], throughTicketTags: ['RESPLUS'] }), simulator);
    expect([...ids].filter((id) => id.startsWith('throughTicket:'))).toEqual(['throughTicket:EU_PRR', 'throughTicket:CIV', 'throughTicket:RESPLUS']);
    expect([...functionsOf(sale('PLAIN'), simulator)].filter((id) => id.startsWith('throughTicket:'))).toEqual([]);
    // Nothing else of the scenario's functions moves.
    const without = (set) => [...set].filter((id) => !id.startsWith('throughTicket:'));
    expect(without(ids)).toEqual(without(functionsOf(sale('PLAIN'), simulator)));
  });

  test('declared only when listed: a regime left out reads not declared, with or without a list', () => {
    expect(declarationOf('throughTicket:EU_PRR', {}, new Set())).toBe('not-declared');
    expect(declarationOf('throughTicket:EU_PRR', { throughTicketRegimes: ['RESPLUS'] }, new Set())).toBe('not-declared');
    expect(declarationOf('throughTicket:EU_PRR', { throughTicketRegimes: ['EU_PRR'] }, new Set())).toBe('declared');
    expect(declarationOf('throughTicket:CIV', { throughTicketRegimes: ['EU_PRR'] }, new Set())).toBe('not-declared');
  });

  test('the run\'s warning is about the element of the regime, which then reads not supported (not declared)', () => {
    const scenario = sale('TT', { regulatoryConditions: ['EU_PRR'], throughTicketTags: ['RESPLUS'] });
    const ids = functionsOf(scenario, simulator);
    expect([...warnedElements(['throughTicket:EU_PRR', 'throughTicket:RESPLUS'], ids)]).toEqual(['throughTicket:EU_PRR', 'throughTicket:RESPLUS']);
    const fw = { salesFlows: ['SALE'], throughTicketRegimes: ['EU_PRR'] };
    const { matrix } = coverageMatrixOf({ framework: fw, datafile: datafileOf([scenario]) });
    const row = (element) => matrix.find((r) => r.element === element);
    expect(row('throughTicket:EU_PRR')).toMatchObject({
      flow: 'SALE', group: 'Through tickets', label: 'Through ticket under the European passenger rights regulation (EU_PRR)', declaration: 'declared', result: 'never-run', scenarios: ['TT'],
    });
    expect(row('throughTicket:RESPLUS')).toMatchObject({
      group: 'Through tickets', label: 'Through ticket tagged RESPLUS (the Swedish regulation)', declaration: 'not-declared', result: 'not-declared', scenarios: ['TT'],
    });
    // The warning marks the regime, not the whole flow nor another element of the sale.
    expect(matrix.filter((r) => r.result === 'not-declared').map((r) => r.element)).toEqual(['throughTicket:RESPLUS']);
  });

  test('a value no framework can declare is a row under its own name, never declared', () => {
    const { matrix } = coverageMatrixOf({ framework: { salesFlows: ['SALE'], throughTicketRegimes: ['EU_PRR'] }, datafile: datafileOf([sale('TT', { regulatoryConditions: ['CIV'] })]) });
    expect(matrix.find((r) => r.element === 'throughTicket:CIV')).toMatchObject({ group: 'Through tickets', label: 'Through ticket naming CIV', declaration: 'not-declared', result: 'not-declared' });
  });

  test('a declared regime no scenario expects is a function not covered', () => {
    const report = coverageOf({ framework: { salesFlows: ['SALE'], throughTicketRegimes: ['EU_PRR', 'RESPLUS'] }, datafile: datafileOf([sale('TT', { regulatoryConditions: ['EU_PRR'] })]) });
    const state = (id) => report.functions.find((f) => f.id === id).state;
    expect([state('throughTicket:EU_PRR'), state('throughTicket:RESPLUS')]).toEqual(['never-run', 'not-covered']);
    expect(report.notDeclared.filter((n) => n.warnings.some((w) => w.startsWith('throughTicket:')))).toEqual([]);
  });
});

describe('#1643 the capability', () => {
  const SALE = ['01. POST Get Offer', '02. POST Create Booking', '05. GET Booking before Fulfillments', '06. POST Obtaining Fulfillments from Booking', '07. GET Booking after Fulfillments'];
  const run = (names) => ({
    id: '00000000-0000-4000-8000-000000001643', status: 'COMPLETED', completed_at: '2026-12-28 08:00:00',
    steps: names.map((n) => ({ request_name: n, http_status: 200 })), checks: [], total: names.length * 5, failed: 0, failure: null,
  });

  test('it is a capability of the sale, proven once the sale is confirmed, and stands for the three regimes', () => {
    expect(K.CAPABILITY.get('sale.throughTicket')).toEqual({
      id: 'sale.throughTicket', group: 'Sale', label: 'Through ticket over several carriers (regulatory conditions, through-ticket tags)', stage: 'sale',
    });
    expect(CAPABILITY_FUNCTIONS['sale.throughTicket']).toEqual(T.THROUGH_TICKET_REGIMES.map((r) => `throughTicket:${r}`));
  });

  test('a sale that expects a condition or a tag is for the through ticket, whatever its trip, seats and cards', () => {
    expect(K.derivedCapability(sale('TT', { regulatoryConditions: ['EU_PRR'] }), simulator)).toBe('sale.throughTicket');
    expect(K.derivedCapability(sale('TT', { throughTicketTags: ['RESPLUS'] }), simulator)).toBe('sale.throughTicket');
    expect(K.derivedCapability(sale('TT', { throughTicketTags: ['RESPLUS'], reservationBookingForm: 'PLACE_SELECTION', expectedProduct: 'P', legTravelClasses: ['FIRST'] }), simulator))
      .toBe('sale.throughTicket');
    // Without one, the sale is what it was.
    expect(K.derivedCapability(sale('PLAIN'), simulator)).toBe(K.derivedCapability(base, simulator));
    expect(K.derivedCapability(sale('PLAIN', { regulatoryConditions: [], throughTicketTags: [' '] }), simulator)).toBe(K.derivedCapability(base, simulator));
  });

  test('what comes first: a direct booking, the Idempotency-Key test and the two sale probes stay their own', () => {
    const named = { regulatoryConditions: ['EU_PRR'] };
    expect(K.derivedCapability(sale('TT', { ...named, idempotencyCheck: 'on' }), simulator)).toBe('sale.idempotency');
    expect(K.derivedCapability(sale('TT', { ...named, confirmAgainProbe: 'on' }), simulator)).toBe('sale');
    expect(K.derivedCapability(sale('TT', { ...named, directBooking: { productId: 'P', catalogueVersion: 'V1' } }), simulator)).toBe('sale.direct');
    // A refund or an exchange of such a sale is the after-sale's; the through ticket is a trait its sale proves.
    expect(K.derivedCapability(sale('TT', { ...named, scenarioType: 'REFUND', scenarioAction: 'PATCH' }), simulator)).toBe('refund.full');
    expect(K.traitsOf(sale('TT', { ...named, scenarioType: 'REFUND', scenarioAction: 'PATCH' }), simulator).features).toContain('sale.throughTicket');
    expect(K.traitsOf(sale('TT', { throughTicketTags: ['RESPLUS'] }), simulator).features).toContain('sale.throughTicket');
    expect(K.traitsOf(sale('PLAIN'), simulator).features).not.toContain('sale.throughTicket');
    expect(K.isRefusalTest(sale('TT', named))).toBe(false);
  });

  test('what the framework says of it: declared with any regime, not declared without one', () => {
    expect(capabilityDeclaration('sale.throughTicket', {}, new Set())).toBe('not-declared');
    expect(capabilityDeclaration('sale.throughTicket', { throughTicketRegimes: [] }, new Set())).toBe('not-declared');
    for (const regime of T.THROUGH_TICKET_REGIMES) expect(capabilityDeclaration('sale.throughTicket', { throughTicketRegimes: [regime] }, new Set())).toBe('declared');
  });

  test('a run that confirms such a sale proves it; where no regime is declared it is out of scope', () => {
    const datafile = datafileOf([sale('TT', { regulatoryConditions: ['EU_PRR'] })]);
    const row = (framework) => capabilityCoverageOf({ framework, datafile, runs: { TT: run(SALE) } }).capabilities.find((c) => c.id === 'sale.throughTicket');
    expect(row({ salesFlows: ['SALE'], throughTicketRegimes: ['EU_PRR'] })).toMatchObject({ group: 'Sale', declaration: 'declared', result: 'passed' });
    expect(row({ salesFlows: ['SALE'] })).toMatchObject({ declaration: 'not-declared', result: 'out-of-scope' });
    // Declared and never run: a capability to test.
    const untested = capabilityCoverageOf({ framework: { salesFlows: ['SALE'], throughTicketRegimes: ['RESPLUS'] }, datafile: datafileOf([sale('PLAIN')]), runs: {} });
    expect(untested.capabilities.find((c) => c.id === 'sale.throughTicket')).toMatchObject({ declaration: 'declared', result: 'not-tested' });
  });
});

describe('#1643 the catalogue', () => {
  const scenario = sale('TT', { regulatoryConditions: ['EU_PRR'], throughTicketTags: ['RESPLUS'] });
  const declaring = (throughTicketRegimes) => ({ ...frameworkFor(), throughTicketRegimes });
  // A framework the plain sale lacks nothing of: what is missing below is the regimes' alone.
  function frameworkFor() {
    return { salesFlows: ['SALE'], osdmVersion: '3.8', passengerTypes: ['ADULT', 'CHILD', 'SENIOR', 'YOUTH'] };
  }

  test('a reference scenario needs each value it expects declared as a regime', () => {
    expect(requirementsOf(scenario, simulator).throughTickets).toEqual(['EU_PRR', 'RESPLUS']);
    // A scenario that expects none has no such requirement at all.
    expect(Object.hasOwn(requirementsOf(sale('PLAIN'), simulator), 'throughTickets')).toBe(false);
    const plain = missingFor(requirementsOf(sale('PLAIN'), simulator), frameworkFor());
    const missing = (fw) => missingFor(requirementsOf(scenario, simulator), fw).filter((m) => !plain.includes(m));
    expect(missing(frameworkFor())).toEqual([
      'a through ticket under the European passenger rights regulation (EU_PRR) (Through tickets)',
      'a through ticket tagged RESPLUS (the Swedish regulation) (Through tickets)',
    ]);
    expect(missing(declaring(['EU_PRR']))).toEqual(['a through ticket tagged RESPLUS (the Swedish regulation) (Through tickets)']);
    expect(missing(declaring(['RESPLUS', 'EU_PRR']))).toEqual([]);
    // The framework as a stored row ({ config }) reads the same.
    expect(missingFor(requirementsOf(scenario, simulator), { config: declaring(['RESPLUS', 'EU_PRR']) }).filter((m) => m.includes('through ticket'))).toEqual([]);
  });

  test('a value no framework can declare is said as such', () => {
    const civ = requirementsOf(sale('TT', { regulatoryConditions: ['CIV'] }), simulator);
    expect(missingFor(civ, declaring(['EU_PRR', 'CIT_AJC', 'RESPLUS'])).filter((m) => m.includes('through ticket')))
      .toEqual(['a through ticket naming CIV, which no Test Framework can declare (Through tickets)']);
  });

  test('what such a source needs of the provider\'s data, in a key and a phrase of its own', () => {
    expect(NEEDS_KEYS.at(-1)).toBe('throughTicket');
    const facts = simulatorFacts({});
    expect(dataNeedsOf(scenario, simulator, facts).throughTicket).toEqual(['EU_PRR', 'RESPLUS']);
    expect(Object.hasOwn(dataNeedsOf(sale('PLAIN'), simulator, facts), 'throughTicket')).toBe(false);
    // Nothing else of the needs moves.
    const { throughTicket, ...rest } = dataNeedsOf(scenario, simulator, facts);
    expect(throughTicket).toHaveLength(2);
    expect(rest).toEqual(dataNeedsOf(sale('PLAIN'), simulator, facts));
    expect(needsText({ throughTicket: ['EU_PRR', 'RESPLUS'] })).toEqual(['a journey over several carriers the provider sells as one ticket (EU_PRR, RESPLUS)']);
    expect(needsText({ throughTicket: [] })).toEqual([]);
  });
});

describe('#1643 the Test Framework page', () => {
  const page = pageScript('scenarios').replaceAll('\r\n', '\n');
  const lines = page.split('\n');
  const lift = (name, context = {}) => {
    const start = lines.findIndex((l) => l.startsWith(`function ${name}(`));
    if (start === -1) throw new Error(`no top-level function ${name}`);
    const end = lines.findIndex((l, i) => i > start && l === '}');
    return vm.runInNewContext(`(${lines.slice(start, end + 1).join('\n')})`, context);
  };
  const FW_THROUGH_TICKET_REGIMES = pageConstant('FW_THROUGH_TICKET_REGIMES');
  const fwThroughTicketRegimes = lift('fwThroughTicketRegimes', { OscarFrameworkRules: rules });
  const fwSendsThroughTicketTags = lift('fwSendsThroughTicketTags', { OscarFrameworkRules: rules });
  const fwDeclaresThroughTicketTag = lift('fwDeclaresThroughTicketTag', { OscarFrameworkRules: rules, fwThroughTicketRegimes });
  const toggledThroughTicketRegimes = lift('toggledThroughTicketRegimes', { FW_THROUGH_TICKET_REGIMES, fwThroughTicketRegimes });
  const panel = lift('throughTicketsPanelHtml', { FW_THROUGH_TICKET_REGIMES, fwThroughTicketRegimes, fwSendsThroughTicketTags, fwDeclaresThroughTicketTag, esc });

  // A page of three regime options and the switch, as the panel draws them.
  function fakePage(framework) {
    const options = T.THROUGH_TICKET_REGIMES.map((val) => {
      const option = { dataset: { val }, selected: null };
      option.classList = { toggle: (name, on) => { option[name] = on; } };
      return option;
    });
    const box = { disabled: null, checked: null };
    const asked = [];
    const document = {
      querySelectorAll: (selector) => { asked.push(selector); return options; },
      getElementById: (id) => { asked.push(id); return box; },
    };
    const wizData = { framework };
    const refreshThroughTicketsPanel = lift('refreshThroughTicketsPanel', { document, fwThroughTicketRegimes, fwSendsThroughTicketTags, fwDeclaresThroughTicketTag });
    const context = { wizData, toggledThroughTicketRegimes, fwDeclaresThroughTicketTag, refreshThroughTicketsPanel };
    return {
      wizData, box, asked, refreshThroughTicketsPanel,
      selected: () => options.filter((o) => o.selected === true).map((o) => o.dataset.val),
      toggle: lift('fwToggleThroughTicketRegime', context),
      set: lift('fwSetThroughTicketTagsAtBooking', context),
    };
  }

  test('the page offers the server\'s regimes, each with a label and one sentence naming the OSDM member it is read from', () => {
    expect(FW_THROUGH_TICKET_REGIMES.map(([regime]) => regime)).toEqual([...T.THROUGH_TICKET_REGIMES]);
    expect(pageTableTexts('FW_THROUGH_TICKET_REGIMES').sort()).toEqual([...T.THROUGH_TICKET_REGIMES].sort());
    for (const [regime, label, hint] of FW_THROUGH_TICKET_REGIMES) {
      expect([regime, label.includes(`(${regime})`)]).toEqual([regime, true]);
      const member = T.THROUGH_TICKET_TAGS.includes(regime) ? 'throughTicketTags' : 'regulatoryConditions';
      const other = member === 'throughTicketTags' ? 'regulatoryConditions' : 'throughTicketTags';
      expect([regime, hint.includes(`names ${regime} in ${member}`), hint.includes(other)]).toEqual([regime, true, false]);
    }
  });

  test('the page reads a framework as the server does', () => {
    for (const fw of [undefined, null, {}, { throughTicketRegimes: [] }, { throughTicketRegimes: ['RESPLUS', 'EU_PRR'], throughTicketTagsAtBooking: true }, { throughTicketRegimes: ['CIT_AJC'], throughTicketTagsAtBooking: true },
      { throughTicketRegimes: 'RESPLUS', throughTicketTagsAtBooking: true }, { throughTicketRegimes: ['RESPLUS'], throughTicketTagsAtBooking: 'true' }]) {
      expect([fw, fwThroughTicketRegimes(fw)]).toEqual([fw, T.declaredThroughTicketRegimes(fw)]);
      expect([fw, fwSendsThroughTicketTags(fw)]).toEqual([fw, T.sendsThroughTicketTags(fw)]);
      expect([fw, fwDeclaresThroughTicketTag(fw)]).toEqual([fw, T.declaredThroughTicketRegimes(fw).some((r) => T.THROUGH_TICKET_TAGS.includes(r))]);
    }
  });

  test('a click adds or removes a regime, in the server\'s order; none is allowed', () => {
    expect(toggledThroughTicketRegimes({}, 'RESPLUS')).toEqual(['RESPLUS']);
    expect(toggledThroughTicketRegimes({ throughTicketRegimes: ['RESPLUS'] }, 'EU_PRR')).toEqual(['EU_PRR', 'RESPLUS']);
    expect(toggledThroughTicketRegimes({ throughTicketRegimes: ['EU_PRR', 'RESPLUS'] }, 'CIT_AJC')).toEqual(['EU_PRR', 'CIT_AJC', 'RESPLUS']);
    expect(toggledThroughTicketRegimes({ throughTicketRegimes: ['EU_PRR', 'RESPLUS'] }, 'EU_PRR')).toEqual(['RESPLUS']);
    expect(toggledThroughTicketRegimes({ throughTicketRegimes: ['EU_PRR'] }, 'EU_PRR')).toEqual([]);
    // A value that is no regime adds nothing.
    expect(toggledThroughTicketRegimes({ throughTicketRegimes: ['EU_PRR'] }, 'CIV')).toEqual(['EU_PRR']);
  });

  test('the section: one option per regime, selected when declared, none by default; the switch only with a tag regime', () => {
    const none = panel({});
    expect(none.match(/data-action="fw-through-ticket-regime"/g)).toHaveLength(3);
    expect(none.match(/aftersales-opt selected/g)).toBeNull();
    expect(none).toContain('<input type="checkbox" id="fw-through-ticket-tags" data-action="fw-through-ticket-tags" disabled>');
    expect(none).toContain('<label class="fw-subsection-label" for="fw-through-ticket-tags"');
    expect(none).toContain('🎟️ Through tickets');
    // Closed until opened, as the other declarations few providers make.
    expect(none).toContain('<div class="fw-section-head" data-action="fw-toggle">');
    const eu = panel({ throughTicketRegimes: ['EU_PRR'], throughTicketTagsAtBooking: true });
    expect(eu).toContain('class="aftersales-opt selected" data-action="fw-through-ticket-regime" data-val="EU_PRR"');
    expect(eu.match(/aftersales-opt selected/g)).toHaveLength(1);
    // A regulatory condition alone: the switch is neither on nor to be set.
    expect(eu).toContain('data-action="fw-through-ticket-tags" disabled>');
    const tag = panel({ throughTicketRegimes: ['RESPLUS', 'CIT_AJC'] });
    expect(tag.match(/aftersales-opt selected/g)).toHaveLength(2);
    expect(tag).toContain('<input type="checkbox" id="fw-through-ticket-tags" data-action="fw-through-ticket-tags">');
    expect(panel({ throughTicketRegimes: ['RESPLUS'], throughTicketTagsAtBooking: true }))
      .toContain('<input type="checkbox" id="fw-through-ticket-tags" data-action="fw-through-ticket-tags" checked>');
  });

  test('the help says when the switch applies and what unticking the last tag regime does', () => {
    const html = panel({});
    expect(html).toContain('Only with a regime that is a tag (RESPLUS): a regulatory condition is never sent back.');
    expect(html).toContain('Unticking the last tag regime unticks this too.');
    expect(html).toContain('Nothing ticked: the provider sells no through ticket.');
    expect(html).toContain('a reference scenario that needs it is not copied from the scenario catalogue');
    for (const tag of T.THROUGH_TICKET_TAGS) expect(html).toContain(tag);
  });

  test('every value drawn goes through the page\'s escaper', () => {
    const seen = [];
    const marking = (v) => { seen.push(v); return `«${v}»`; };
    const html = lift('throughTicketsPanelHtml', { FW_THROUGH_TICKET_REGIMES, fwThroughTicketRegimes, fwSendsThroughTicketTags, fwDeclaresThroughTicketTag, esc: marking })({});
    expect(seen).toEqual(FW_THROUGH_TICKET_REGIMES.flat());
    expect(html).toContain('data-val="«RESPLUS»"');
    // A text with markup in it would be drawn as text.
    const hostile = lift('throughTicketsPanelHtml', {
      FW_THROUGH_TICKET_REGIMES: [['A"><b>', '<i>label</i>', '<script>hint</script>']], fwThroughTicketRegimes, fwSendsThroughTicketTags, fwDeclaresThroughTicketTag, esc,
    })({});
    for (const markup of ['<b>', '<i>', '<script>', '</script>']) expect(hostile).not.toContain(markup);
    expect(hostile).toContain('data-val="A&quot;&gt;&lt;b&gt;"');
  });

  test('a click on a regime sets the list, or removes its key when none is left, and shows it', () => {
    const p = fakePage({ salesFlows: ['SALE'] });
    p.toggle('EU_PRR');
    expect(p.wizData.framework).toEqual({ salesFlows: ['SALE'], throughTicketRegimes: ['EU_PRR'] });
    expect([p.selected(), p.box.disabled, p.box.checked]).toEqual([['EU_PRR'], true, false]);
    p.toggle('RESPLUS');
    expect(p.wizData.framework.throughTicketRegimes).toEqual(['EU_PRR', 'RESPLUS']);
    expect([p.selected(), p.box.disabled, p.box.checked]).toEqual([['EU_PRR', 'RESPLUS'], false, false]);
    p.toggle('EU_PRR');
    p.toggle('RESPLUS');
    expect(p.wizData.framework).toEqual({ salesFlows: ['SALE'] });
    expect([p.selected(), p.box.disabled, p.box.checked]).toEqual([[], true, false]);
    expect(p.asked).toContain('[data-action="fw-through-ticket-regime"]');
    expect(p.asked).toContain('fw-through-ticket-tags');
  });

  test('the switch is kept only when on and only with a tag regime; unticking the last tag regime removes its key', () => {
    const p = fakePage({ throughTicketRegimes: ['EU_PRR', 'RESPLUS'] });
    p.set(true);
    expect(p.wizData.framework).toEqual({ throughTicketRegimes: ['EU_PRR', 'RESPLUS'], throughTicketTagsAtBooking: true });
    expect([p.box.disabled, p.box.checked]).toEqual([false, true]);
    // A regulatory condition unticked: the switch stays.
    p.toggle('EU_PRR');
    expect(p.wizData.framework).toEqual({ throughTicketRegimes: ['RESPLUS'], throughTicketTagsAtBooking: true });
    // The last tag regime unticked: the list and the switch both go.
    p.toggle('RESPLUS');
    expect(p.wizData.framework).toEqual({});
    expect([p.box.disabled, p.box.checked]).toEqual([true, false]);
    // Off is no key, never a stored false.
    const q = fakePage({ throughTicketRegimes: ['RESPLUS'], throughTicketTagsAtBooking: true });
    q.set(false);
    expect(q.wizData.framework).toEqual({ throughTicketRegimes: ['RESPLUS'] });
    expect([q.box.disabled, q.box.checked]).toEqual([false, false]);
    // On without a tag regime is not kept, and the box goes back to what is stored.
    const r = fakePage({ throughTicketRegimes: ['CIT_AJC'] });
    r.set(true);
    expect(r.wizData.framework).toEqual({ throughTicketRegimes: ['CIT_AJC'] });
    expect([r.box.disabled, r.box.checked]).toEqual([true, false]);
    // Only a real yes sets it.
    for (const notYes of ['true', 1, 'on', undefined]) { q.set(notYes); expect(Object.hasOwn(q.wizData.framework, 'throughTicketTagsAtBooking')).toBe(false); }
  });

  test('a framework stored with the switch but no tag regime loses the switch at the next click on a regime', () => {
    const p = fakePage({ throughTicketRegimes: ['EU_PRR'], throughTicketTagsAtBooking: true });
    p.toggle('CIT_AJC');
    expect(p.wizData.framework).toEqual({ throughTicketRegimes: ['EU_PRR', 'CIT_AJC'] });
  });

  test('the section drawn elsewhere, or not at all, is left alone', () => {
    const none = { querySelectorAll: () => [], getElementById: () => null };
    const refresh = lift('refreshThroughTicketsPanel', { document: none, fwThroughTicketRegimes, fwSendsThroughTicketTags, fwDeclaresThroughTicketTag });
    expect(refresh({ throughTicketRegimes: ['RESPLUS'], throughTicketTagsAtBooking: true })).toBeUndefined();
  });

  test('the two actions are lines of the page\'s tables, each saving the framework; the section is drawn after Direct booking', () => {
    expect(page).toContain("\n  'fw-through-ticket-regime': (el) => { fwToggleThroughTicketRegime(el.dataset.val); saveFrameworkDebounced(); },\n");
    expect(page).toContain("\n  'fw-through-ticket-tags': (el) => { fwSetThroughTicketTagsAtBooking(el.checked); saveFrameworkDebounced(); },\n");
    const click = page.slice(page.indexOf('\nconst CLICK_ACTIONS = {\n'), page.indexOf('\n// ── Change event delegation'));
    const change = page.slice(page.indexOf('\nconst CHANGE_ACTIONS = {\n'), page.indexOf('\nconst CHANGE_GROUPS = [\n'));
    expect(click).toContain("'fw-through-ticket-regime'");
    expect(click).not.toContain("'fw-through-ticket-tags'");
    expect(change).toContain("'fw-through-ticket-tags'");
    expect(change).not.toContain("'fw-through-ticket-regime'");
    expect(page).toContain('${directBookingPanelHtml(fw)}\n${throughTicketsPanelHtml(fw)}\n');
    // The functions neither save nor mark the data file as changed themselves: the table's line saves.
    for (const name of ['fwToggleThroughTicketRegime', 'fwSetThroughTicketTagsAtBooking', 'refreshThroughTicketsPanel']) {
      const body = lift(name, {}).toString();
      expect([name, /saveFrameworkDebounced|markDirty|innerHTML/.test(body)]).toEqual([name, false]);
    }
  });

  test('a new framework declares no regime: the page\'s empty framework has neither key', () => {
    const empty = lift('emptyFramework', { WIZ_IROPS_MANDATORY: [], OSDM_ANCILLARY_TYPES: [] })();
    expect(Object.keys(empty).filter((key) => key.startsWith('throughTicket'))).toEqual([]);
    expect(T.declaredThroughTicketRegimes(empty)).toEqual([]);
    expect(T.throughTicketProblem(empty)).toBeNull();
  });
});
