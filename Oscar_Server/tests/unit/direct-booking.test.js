// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * direct-booking.test.js — #1524: what the server makes of a booking made
 * without an offer asked first (OSDM proposal
 * UnionInternationalCheminsdeFer/OSDM#1621): the Test Framework's
 * declaration, the run's warning, the capability, the coverage, the
 * catalogue and the zeta reference.
 */

const fs = require('node:fs');
const path = require('node:path');
const DB = require('../../src/utils/directBooking');
const { annotateDatafile } = require('../../src/utils/frameworkGating');
const { derivedCapability, traitsOf, isRefusalTest, CAPABILITY } = require('../../src/utils/capabilities');
const { functionsOf, declaredFunctions } = require('../../src/utils/frameworkCoverage');
const { declarationOf } = require('../../src/utils/coverageMatrix');
const { capabilityDeclaration } = require('../../src/utils/capabilityCoverage');
const { catalogueFor, requirementsOf, missingFor } = require('../../src/utils/scenarioCatalogue');

const ROOT = path.join(__dirname, '..', '..', '..');
const DATA = path.join(ROOT, 'Bruno_Collection', 'data_base');
const simulator = JSON.parse(fs.readFileSync(path.join(DATA, 'simulator_datafile.json'), 'utf8'));
const catalogue = JSON.parse(fs.readFileSync(path.join(DATA, 'scenario_catalogue.json'), 'utf8'));
const zetaReference = JSON.parse(fs.readFileSync(path.join(DATA, 'reference', 'simulator-zeta.json'), 'utf8'));
const scenario = (code) => simulator.scenarios.find((s) => s.code === code);
const DIRECT = ['SIM_DIRECT_BOOKING_ZONE_1ADT_312', 'SIM_DIRECT_BOOKING_TRIP_1ADT_312', 'SIM_DIRECT_BOOKING_REFUND_1ADT_312', 'SIM_NHF_DIRECT_BOOKING_PRICE_1ADT_312', 'SIM_NHF_DIRECT_BOOKING_CATALOGUE_1ADT_312'];
const clone = (v) => JSON.parse(JSON.stringify(v));

describe('the Test Framework\'s declaration', () => {
  test('declared only when listed: absent, empty or unknown is none', () => {
    expect(DB.DIRECT_BOOKING_FORMS).toEqual(['TRIP', 'NON_TRIP']);
    for (const fw of [undefined, null, {}, { directBooking: [] }, { directBooking: ['X'] }, { directBooking: 'TRIP' }]) {
      expect(DB.declaredDirectBookingForms(fw)).toEqual([]);
    }
    expect(DB.declaredDirectBookingForms({ directBooking: ['NON_TRIP', 'TRIP'] })).toEqual(['TRIP', 'NON_TRIP']);
    expect(DB.directBookingDeclared({ directBooking: ['NON_TRIP'] }, 'TRIP')).toBe(false);
  });

  test('a writer refuses what is not a list of known forms, each once', () => {
    expect([undefined, null, [], ['TRIP'], ['NON_TRIP', 'TRIP']].map(DB.directBookingProblem)).toEqual([null, null, null, null, null]);
    expect(DB.directBookingProblem('TRIP')).toMatch(/must be a list/);
    expect(DB.directBookingProblem(['TRIP', 'ZONE'])).toMatch(/ZONE is not a form/);
    expect(DB.directBookingProblem(['TRIP', 'TRIP'])).toMatch(/twice/);
  });
});

describe('a scenario\'s direct booking', () => {
  test('the five simulator scenarios book directly, in their form; none other does', () => {
    expect(simulator.scenarios.filter(DB.isDirectBooking).map((s) => s.code)).toEqual(DIRECT);
    expect(DIRECT.map((c) => DB.directBookingFormOf(scenario(c), simulator))).toEqual(['NON_TRIP', 'TRIP', 'TRIP', 'NON_TRIP', 'NON_TRIP']);
    expect(DIRECT.map((c) => DB.directBookingProbeOf(scenario(c)))).toEqual([null, null, null, 'price', 'catalogueVersion']);
  });

  test('a block not complete (being typed) is no direct booking', () => {
    const sc = clone(scenario(DIRECT[0]));
    delete sc.directBooking.catalogueVersion;
    expect(DB.isDirectBooking(sc)).toBe(false);
    expect(DB.directBookingFormOf(sc, simulator)).toBeNull();
  });
});

describe('the run\'s warning', () => {
  const warningsOf = (framework) => {
    const df = clone(simulator);
    annotateDatafile(df, framework);
    return Object.fromEntries(DIRECT.map((c) => [c, df.scenarios.find((s) => s.code === c).__featureNotDeclaredWarnings || []]));
  };

  test('a form not declared is warned; an offer request form never is, since no offer is asked', () => {
    const none = warningsOf({ offerRequestForms: ['SEARCH'] });
    expect(none.SIM_DIRECT_BOOKING_ZONE_1ADT_312).toContain('directBooking:NON_TRIP');
    expect(none.SIM_DIRECT_BOOKING_TRIP_1ADT_312).toContain('directBooking:TRIP');
    for (const w of Object.values(none)) expect(w.filter((x) => x.startsWith('offerRequestBy:'))).toEqual([]);
    const both = warningsOf({ offerRequestForms: ['SEARCH'], directBooking: ['TRIP', 'NON_TRIP'] });
    for (const w of Object.values(both)) expect(w.filter((x) => x.startsWith('directBooking:'))).toEqual([]);
    const tripOnly = warningsOf({ directBooking: ['TRIP'] });
    expect(tripOnly.SIM_DIRECT_BOOKING_ZONE_1ADT_312).toContain('directBooking:NON_TRIP');
    expect(tripOnly.SIM_DIRECT_BOOKING_TRIP_1ADT_312).not.toContain('directBooking:TRIP');
  });

  test('the zeta reference declares both forms, and none of its run list is warned', () => {
    expect(zetaReference.framework.directBooking).toEqual(['TRIP', 'NON_TRIP']);
    expect(zetaReference.scenariosToRun).toEqual(expect.arrayContaining(DIRECT));
    const df = clone(simulator);
    annotateDatafile(df, zetaReference.framework);
    for (const code of DIRECT) expect([code, df.scenarios.find((s) => s.code === code).__featureNotDeclaredWarnings]).toEqual([code, undefined]);
    for (const other of ['alpha', 'beta', 'gamma', 'delta', 'epsilon']) {
      const ref = JSON.parse(fs.readFileSync(path.join(DATA, 'reference', `simulator-${other}.json`), 'utf8'));
      expect([other, ref.framework.directBooking]).toEqual([other, undefined]);
    }
  });
});

describe('the capability', () => {
  test('a direct sale is for the direct booking; its refund for the refund, the direct booking a trait', () => {
    expect(CAPABILITY.get('sale.direct').group).toBe('Sale');
    expect(DIRECT.map((c) => derivedCapability(scenario(c), simulator))).toEqual(['sale.direct', 'sale.direct', 'refund.full', 'sale.direct', 'sale.direct']);
    expect(traitsOf(scenario('SIM_DIRECT_BOOKING_REFUND_1ADT_312'), simulator).features).toContain('sale.direct');
    expect(DIRECT.map((c) => isRefusalTest(scenario(c)))).toEqual([false, false, false, true, true]);
    expect(isRefusalTest({ directBookingExpectRejection: 'on' })).toBe(false);
  });

  test('what the framework says of it', () => {
    expect(capabilityDeclaration('sale.direct', {}, new Set())).toBe('not-declared');
    expect(capabilityDeclaration('sale.direct', { directBooking: ['NON_TRIP'] }, new Set())).toBe('declared');
  });
});

describe('the coverage of what the framework declares', () => {
  test('a direct booking exercises its form, never an offer request form', () => {
    const zone = functionsOf(scenario('SIM_DIRECT_BOOKING_ZONE_1ADT_312'), simulator);
    expect(zone.has('directBooking:NON_TRIP')).toBe(true);
    expect([...zone].filter((id) => id.startsWith('offerRequestForm:'))).toEqual([]);
    expect(functionsOf(scenario('SIM_DIRECT_BOOKING_TRIP_1ADT_312'), simulator).has('directBooking:TRIP')).toBe(true);
    expect(functionsOf(scenario('SIM_NONTRIP_ZONES_1ADT_312'), simulator).has('offerRequestForm:NON_TRIP_ZONES')).toBe(true);
  });

  test('a declared form is a row; an undeclared one reads not declared', () => {
    expect(declaredFunctions({ directBooking: ['TRIP'] }).filter((r) => r.id.startsWith('directBooking:')))
      .toEqual([{ id: 'directBooking:TRIP', group: 'Direct booking', label: 'Direct booking for a trip' }]);
    expect(declaredFunctions({}).filter((r) => r.id.startsWith('directBooking:'))).toEqual([]);
    expect(declarationOf('directBooking:NON_TRIP', {}, new Set())).toBe('not-declared');
    expect(declarationOf('directBooking:NON_TRIP', { directBooking: ['NON_TRIP'] }, new Set())).toBe('declared');
  });

  test('the run\'s warning is about the element of the form, which then reads not supported (not declared)', () => {
    const { warnedElements } = require('../../src/utils/coverageMatrix');
    const ids = functionsOf(scenario('SIM_DIRECT_BOOKING_ZONE_1ADT_312'), simulator);
    expect([...warnedElements(['directBooking:NON_TRIP'], ids)]).toEqual(['directBooking:NON_TRIP']);
  });
});

describe('the catalogue', () => {
  const codes = ['OTST_DIRECT_BOOKING_ZONE_1ADT', 'OTST_DIRECT_BOOKING_TRIP_1ADT', 'OTST_DIRECT_BOOKING_REFUND_1ADT', 'NHF_DIRECT_BOOKING_PRICE_1ADT', 'NHF_DIRECT_BOOKING_CATALOGUE_1ADT'];

  test('five entries, each with a direct booking source on zeta', () => {
    const entries = catalogue.entries.filter((e) => /DIRECT_BOOKING/.test(e.code));
    expect(entries.map((e) => [e.code, e.source])).toEqual(codes.map((c, i) => [c, DIRECT[i]]));
  });

  test('an entry needs its form declared and OSDM 3.12, and no offer request form', () => {
    const r = requirementsOf(scenario('SIM_DIRECT_BOOKING_ZONE_1ADT_312'), simulator);
    expect(r.directBooking).toBe('NON_TRIP');
    expect(r.offerRequest).toEqual({ form: 'NON_TRIP_ZONES', convertible: false, direct: true });
    expect(r.minOsdmVersion).toBe('3.12');
    expect(missingFor(r, { salesFlows: ['SALE'], osdmVersion: '3.12.0' })).toEqual(['direct booking without a trip, without an offer asked first (Direct booking, OSDM proposal #1621)']);
    expect(missingFor(r, { salesFlows: ['SALE'], osdmVersion: '3.8.0', directBooking: ['NON_TRIP'] })).toEqual(['OSDM 3.12 or later']);
    expect(missingFor(r, { salesFlows: ['SALE'], osdmVersion: '3.12.0', directBooking: ['NON_TRIP'] })).toEqual([]);
    expect(requirementsOf(scenario('SIM_NONTRIP_ZONES_1ADT_312'), simulator).directBooking).toBeUndefined();
  });

  test('a framework declaring it is offered the entries, the provider\'s product, price and catalogue to complete', () => {
    const fw = { ...zetaReference.framework };
    const offered = catalogueFor(catalogue, simulator, fw).filter((e) => codes.includes(e.code));
    expect(offered.map((e) => [e.code, e.missing])).toEqual(codes.map((c) => [c, []]));
    for (const e of offered) expect(e.needs.providerValues).toEqual(['directBooking']);
    const none = catalogueFor(catalogue, simulator, { ...fw, directBooking: undefined }).filter((e) => codes.includes(e.code));
    for (const e of none) expect(e.missing.join(' ')).toMatch(/direct booking/);
  });
});
