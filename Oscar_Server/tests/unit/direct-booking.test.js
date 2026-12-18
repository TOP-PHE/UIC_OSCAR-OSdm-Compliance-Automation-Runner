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
const DIRECT = ['SIM_DIRECT_BOOKING_ZONE_1ADT_312', 'SIM_DIRECT_BOOKING_TRIP_1ADT_312', 'SIM_DIRECT_BOOKING_REFUND_1ADT_312', 'SIM_NHF_DIRECT_BOOKING_SOLD_PRICE_1ADT_312', 'SIM_NHF_DIRECT_BOOKING_CATALOGUE_1ADT_312'];
// #1528: fares booked directly, and a sale already paid (Flow 1).
const FARES = ['SIM_DIRECT_BOOKING_FARE_1ADT_312', 'SIM_DIRECT_BOOKING_FARE_REFUND_1ADT_312', 'SIM_NHF_DIRECT_BOOKING_SOLD_FARE_PRICE_1ADT_312', 'SIM_NHF_DIRECT_BOOKING_FARE_DELIVERY_1ADT_312'];
const SOLD = ['SIM_DIRECT_BOOKING_SOLD_ZONE_1ADT_312', 'SIM_DIRECT_BOOKING_SOLD_FARE_1ADT_312'];
// #1539: the simulated Île-de-France network, every one booked directly without a trip.
const NETWORK = ['SIM_DIRECT_BOOKING_IDF_RER_1ADT_312', 'SIM_DIRECT_BOOKING_IDF_METRO_1ADT_312', 'SIM_DIRECT_BOOKING_IDF_TRAM_1ADT_312', 'SIM_DIRECT_BOOKING_IDF_AIRPORT_1ADT_312',
  'SIM_DIRECT_BOOKING_IDF_DAY_PASS_1ADT_312', 'SIM_DIRECT_BOOKING_IDF_FAMILY_1ADT_2CHD_312', 'SIM_NHF_DIRECT_BOOKING_IDF_AIRPORT_1ADT_312', 'SIM_NHF_DIRECT_BOOKING_IDF_MODE_1ADT_312',
  'SIM_NHF_DIRECT_BOOKING_IDF_DAY_PASS_AHEAD_1ADT_312', 'SIM_DIRECT_BOOKING_IDF_OLD_PRICE_1ADT_312'];
// #1636: the OSDM architects' review: no price, a price changed, a fulfilment option not offered.
const REVIEW = ['SIM_DIRECT_BOOKING_NO_PRICE_1ADT_312', 'SIM_DIRECT_BOOKING_PRICE_CHANGE_1ADT_312', 'SIM_DIRECT_BOOKING_FARE_PRICE_CHANGE_1ADT_312', 'SIM_NHF_DIRECT_BOOKING_FULFILLMENT_OPTION_1ADT_312'];
const ALL = [...DIRECT, ...FARES, ...SOLD, ...NETWORK, ...REVIEW];
const clone = (v) => JSON.parse(JSON.stringify(v));

describe('the Test Framework\'s declaration', () => {
  test('declared only when listed: absent, empty or unknown is none', () => {
    expect(DB.DIRECT_BOOKING_FORMS).toEqual(['TRIP', 'NON_TRIP', 'FARE', 'SOLD']);
    for (const fw of [undefined, null, {}, { directBooking: [] }, { directBooking: ['X'] }, { directBooking: 'TRIP' }]) {
      expect(DB.declaredDirectBookingForms(fw)).toEqual([]);
    }
    expect(DB.declaredDirectBookingForms({ directBooking: ['NON_TRIP', 'TRIP'] })).toEqual(['TRIP', 'NON_TRIP']);
    expect(DB.directBookingDeclared({ directBooking: ['NON_TRIP'] }, 'TRIP')).toBe(false);
    expect(DB.declaredDirectBookingForms({ directBooking: ['SOLD', 'FARE', 'TRIP'] })).toEqual(['TRIP', 'FARE', 'SOLD']);
  });

  test('a writer refuses what is not a list of known forms, each once', () => {
    expect([undefined, null, [], ['TRIP'], ['NON_TRIP', 'TRIP'], ['FARE', 'SOLD']].map(DB.directBookingProblem)).toEqual([null, null, null, null, null, null]);
    expect(DB.directBookingProblem('TRIP')).toBe('directBooking must be a list of forms (TRIP, NON_TRIP, FARE, SOLD).');
    expect(DB.directBookingProblem(['TRIP', 'ZONE'])).toBe('directBooking: ZONE is not a form of direct booking (TRIP, NON_TRIP, FARE, SOLD).');
    expect(DB.directBookingProblem(['TRIP', 'TRIP'])).toMatch(/twice/);
  });
});

describe('a scenario\'s direct booking', () => {
  test('the twenty-five simulator scenarios book directly, in their forms; none other does', () => {
    expect(simulator.scenarios.filter(DB.isDirectBooking).map((s) => s.code)).toEqual(ALL);
    expect(ALL.map((c) => DB.directBookingFormOf(scenario(c), simulator))).toEqual([
      'NON_TRIP', 'TRIP', 'TRIP', 'NON_TRIP', 'NON_TRIP', 'FARE', 'FARE', 'FARE', 'FARE', 'NON_TRIP', 'FARE', ...NETWORK.map(() => 'NON_TRIP'),
      'NON_TRIP', 'NON_TRIP', 'FARE', 'NON_TRIP']);
    expect(SOLD.map((c) => DB.directBookingFormsOf(scenario(c), simulator))).toEqual([['NON_TRIP', 'SOLD'], ['FARE', 'SOLD']]);
    // #1636: a price is refused in a sale already paid only: the price probes are such sales.
    expect([DIRECT[3], FARES[2]].map((c) => DB.directBookingFormsOf(scenario(c), simulator))).toEqual([['NON_TRIP', 'SOLD'], ['FARE', 'SOLD']]);
    expect(DB.directBookingFormsOf(scenario(FARES[0]), simulator)).toEqual(['FARE']);
    expect(DB.directBookingFormsOf(scenario('SIM_SALE_SEARCH_1ADT_38'), simulator)).toEqual([]);
    expect(ALL.map((c) => DB.directBookingProbeOf(scenario(c)))).toEqual([null, null, null, 'price', 'catalogueVersion', null, null, 'price', 'catalogueVersion', null, null,
      null, null, null, null, null, null, 'product', 'product', 'product', null, null, null, null, 'fulfillmentOption']);
  });

  test('#1636: a price is optional but for a sale already paid; a fare names its delivery, else the scenario\'s; a booking of fares has no price of its own', () => {
    const price = (amount, currency = 'NOK') => ({ amount, currency, scale: 2 });
    expect(DB.directBookingOf({ productId: 'P', catalogueVersion: 'C' })).toEqual({ productId: 'P', catalogueVersion: 'C' });
    expect(DB.directBookingOf({ productId: 'P', catalogueVersion: 'C', price: price(412, 'EUR') })).toEqual({ productId: 'P', catalogueVersion: 'C', price: price(412, 'EUR') });
    expect(DB.directBookingOf({ productId: 'P', catalogueVersion: 'C', price: { amount: 1.5, currency: 'EUR' } })).toBeNull();
    expect(DB.directBookingOf({ productId: 'P', price: price(412, 'EUR') })).toBeNull();
    expect(DB.directBookingOf({ productId: 'P', catalogueVersion: 'C', usedPaymentMethods: [{ type: 'CARD' }] })).toBeNull();
    expect(DB.directBookingOf({ fares: [{ fareRef: 'F1' }, { fareRef: 'F2', catalogueVersion: 'D2', price: price(250) }], catalogueVersion: 'D1' })).toEqual({
      fares: [{ fareRef: 'F1', catalogueVersion: 'D1' }, { fareRef: 'F2', catalogueVersion: 'D2', price: price(250) }] });
    expect(DB.directBookingOf({ fares: [{ fareRef: 'F1', catalogueVersion: 'D1' }] })).toEqual({ fares: [{ fareRef: 'F1', catalogueVersion: 'D1' }] });
    // A fare without a delivery, a total, or a price missing in a sale already paid does not read.
    expect(DB.directBookingOf({ fares: [{ fareRef: 'F1' }] })).toBeNull();
    expect(DB.directBookingOf({ fares: [{ fareRef: 'F1' }], catalogueVersion: 'D1', price: price(100) })).toBeNull();
    expect(DB.directBookingOf({ fares: [{ fareRef: 'F1', price: price(100) }, { fareRef: 'F2' }], catalogueVersion: 'D1', usedPaymentMethods: [{ type: 'CASH' }] })).toBeNull();
    expect(DB.directBookingOf({ productId: 'P', fares: [{ fareRef: 'F1' }], catalogueVersion: 'D1' })).toBeNull();
    expect(DB.directBookingOf({ fares: [], catalogueVersion: 'D1' })).toBeNull();
    expect(DB.directBookingOf({ fares: Array.from({ length: 10 }, () => ({ fareRef: 'F' })), catalogueVersion: 'D1' })).toBeNull();
    expect(DB.directBookingOf({ fares: [{ fareRef: '', price: price(1) }], catalogueVersion: 'D1' })).toBeNull();
  });

  test('a sale already paid names how (type, transaction id); a list that does not read is no direct booking', () => {
    const product = { productId: 'P', price: { amount: 412, currency: 'EUR' }, catalogueVersion: 'C' };
    expect(DB.directBookingOf({ ...product, usedPaymentMethods: [{ type: ' CARD ', transactionId: 'T-1' }, { type: 'CASH', transactionId: '' }] }).usedPaymentMethods)
      .toEqual([{ type: 'CARD', transactionId: 'T-1' }, { type: 'CASH' }]);
    expect(DB.directBookingOf({ ...product, usedPaymentMethods: null })).not.toHaveProperty('usedPaymentMethods');
    for (const bad of [[], 'CARD', [{}], [{ type: 'X'.repeat(31) }], [{ type: 'CARD', transactionId: 'X'.repeat(61) }], Array.from({ length: 5 }, () => ({ type: 'CARD' }))]) {
      expect(DB.directBookingOf({ ...product, usedPaymentMethods: bad })).toBeNull();
    }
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

  test('a sale already paid needs SOLD declared too; fares need FARE', () => {
    const df = clone(simulator);
    annotateDatafile(df, { directBooking: ['TRIP', 'NON_TRIP'] });
    const warned = (c) => (df.scenarios.find((s) => s.code === c).__featureNotDeclaredWarnings || []).filter((w) => w.startsWith('directBooking:'));
    expect(warned('SIM_DIRECT_BOOKING_SOLD_ZONE_1ADT_312')).toEqual(['directBooking:SOLD']);
    expect(warned('SIM_DIRECT_BOOKING_SOLD_FARE_1ADT_312')).toEqual(['directBooking:FARE', 'directBooking:SOLD']);
    expect(warned('SIM_DIRECT_BOOKING_FARE_1ADT_312')).toEqual(['directBooking:FARE']);
  });

  test('a form not declared is warned; an offer request form never is, since no offer is asked', () => {
    const none = warningsOf({ offerRequestForms: ['SEARCH'] });
    expect(none.SIM_DIRECT_BOOKING_ZONE_1ADT_312).toContain('directBooking:NON_TRIP');
    expect(none.SIM_DIRECT_BOOKING_TRIP_1ADT_312).toContain('directBooking:TRIP');
    for (const w of Object.values(none)) expect(w.filter((x) => x.startsWith('offerRequestBy:'))).toEqual([]);
    const both = warningsOf({ offerRequestForms: ['SEARCH'], directBooking: ['TRIP', 'NON_TRIP', 'SOLD'] });
    for (const w of Object.values(both)) expect(w.filter((x) => x.startsWith('directBooking:'))).toEqual([]);
    const tripOnly = warningsOf({ directBooking: ['TRIP'] });
    expect(tripOnly.SIM_DIRECT_BOOKING_ZONE_1ADT_312).toContain('directBooking:NON_TRIP');
    expect(tripOnly.SIM_DIRECT_BOOKING_TRIP_1ADT_312).not.toContain('directBooking:TRIP');
  });

  test('the zeta reference declares the four forms, and none of its run list is warned', () => {
    expect(zetaReference.framework.directBooking).toEqual(['TRIP', 'NON_TRIP', 'FARE', 'SOLD']);
    expect(zetaReference.scenariosToRun).toEqual(expect.arrayContaining(ALL));
    const df = clone(simulator);
    annotateDatafile(df, zetaReference.framework);
    for (const code of ALL) expect([code, df.scenarios.find((s) => s.code === code).__featureNotDeclaredWarnings]).toEqual([code, undefined]);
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
    // #1528: a direct sale of fares is a direct booking first; its refund is the fare refund.
    expect([...FARES, ...SOLD].map((c) => derivedCapability(scenario(c), simulator))).toEqual(['sale.direct', 'fares.refund', 'sale.direct', 'sale.direct', 'sale.direct', 'sale.direct']);
    // It asks no fare offer.
    expect(traitsOf(scenario(FARES[0]), simulator).features).not.toContain('fares.offers');
    expect(traitsOf(scenario('SIM_FARE_SPEC_1ADT_38'), simulator).features).toContain('fares.offers');
    expect(traitsOf(scenario('SIM_DIRECT_BOOKING_REFUND_1ADT_312'), simulator).features).toContain('sale.direct');
    expect(DIRECT.map((c) => isRefusalTest(scenario(c)))).toEqual([false, false, false, true, true]);
    expect(isRefusalTest({ directBookingExpectRejection: 'on' })).toBe(false);
    // #1539: the network's scenarios are direct sales; its four probes are expected refusals.
    expect(NETWORK.map((c) => derivedCapability(scenario(c), simulator))).toEqual(NETWORK.map(() => 'sale.direct'));
    expect(NETWORK.map((c) => isRefusalTest(scenario(c)))).toEqual([false, false, false, false, false, false, true, true, true, false]);
    // #1636: a price changed is a sale; a fulfilment option not offered, an expected refusal.
    expect(REVIEW.map((c) => derivedCapability(scenario(c), simulator))).toEqual(REVIEW.map(() => 'sale.direct'));
    expect(REVIEW.map((c) => isRefusalTest(scenario(c)))).toEqual([false, false, false, true]);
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
    // #1528: fares, and a sale already paid exercises SOLD beside its form.
    const soldFare = functionsOf(scenario('SIM_DIRECT_BOOKING_SOLD_FARE_1ADT_312'), simulator);
    expect([...soldFare].filter((id) => id.startsWith('directBooking:')).sort()).toEqual(['directBooking:FARE', 'directBooking:SOLD']);
    expect([...soldFare].filter((id) => id.startsWith('offerRequestForm:'))).toEqual([]);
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
  const codes = ['OTST_DIRECT_BOOKING_ZONE_1ADT', 'OTST_DIRECT_BOOKING_TRIP_1ADT', 'OTST_DIRECT_BOOKING_REFUND_1ADT', 'NHF_DIRECT_BOOKING_PRICE_1ADT', 'NHF_DIRECT_BOOKING_CATALOGUE_1ADT',
    'OTST_DIRECT_BOOKING_FARE_1ADT', 'OTST_DIRECT_BOOKING_FARE_REFUND_1ADT', 'NHF_DIRECT_BOOKING_FARE_PRICE_1ADT', 'NHF_DIRECT_BOOKING_FARE_DELIVERY_1ADT',
    'OTST_DIRECT_BOOKING_SOLD_ZONE_1ADT', 'OTST_DIRECT_BOOKING_SOLD_FARE_1ADT',
    'OTST_DIRECT_BOOKING_NO_PRICE_1ADT', 'OTST_DIRECT_BOOKING_PRICE_CHANGE_1ADT', 'OTST_DIRECT_BOOKING_FARE_PRICE_CHANGE_1ADT'];

  test('fourteen entries, each with a direct booking source on zeta', () => {
    const entries = catalogue.entries.filter((e) => /DIRECT_BOOKING/.test(e.code));
    const sources = [...ALL.slice(0, 11), ...REVIEW.slice(0, 3)];
    expect(entries.map((e) => [e.code, e.source])).toEqual(codes.map((c, i) => [c, sources[i]]));
  });

  test('an entry needs its form declared and OSDM 3.12, and no offer request form', () => {
    const r = requirementsOf(scenario('SIM_DIRECT_BOOKING_ZONE_1ADT_312'), simulator);
    expect(r.directBooking).toEqual(['NON_TRIP']);
    expect(r.offerRequest).toEqual({ form: 'NON_TRIP_ZONES', convertible: false, direct: true });
    expect(r.minOsdmVersion).toBe('3.12');
    expect(missingFor(r, { salesFlows: ['SALE'], osdmVersion: '3.12.0' })).toEqual(['direct booking without a trip, without an offer asked first (Direct booking, OSDM proposal #1621)']);
    expect(missingFor(r, { salesFlows: ['SALE'], osdmVersion: '3.8.0', directBooking: ['NON_TRIP'] })).toEqual(['OSDM 3.12 or later']);
    expect(missingFor(r, { salesFlows: ['SALE'], osdmVersion: '3.12.0', directBooking: ['NON_TRIP'] })).toEqual([]);
    expect(requirementsOf(scenario('SIM_NONTRIP_ZONES_1ADT_312'), simulator).directBooking).toBeUndefined();
  });

  test('a sale of fares already paid needs FARE and SOLD, each said when missing', () => {
    const r = requirementsOf(scenario('SIM_DIRECT_BOOKING_SOLD_FARE_1ADT_312'), simulator);
    expect(r.directBooking).toEqual(['FARE', 'SOLD']);
    expect(missingFor(r, { salesFlows: ['SALE'], osdmVersion: '3.12.0', distributionModes: ['FARE'], directBooking: ['TRIP'] }).filter((m) => /direct booking/.test(m))).toEqual([
      'direct booking of fares for a trip, without an offer asked first (Direct booking, OSDM proposal #1621)',
      'direct booking of a sale already paid (Flow 1), without an offer asked first (Direct booking, OSDM proposal #1621)']);
  });

  test('a framework declaring it is offered the entries, the provider\'s product or fares, price and catalogue to complete', () => {
    const fw = { ...zetaReference.framework };
    const offered = catalogueFor(catalogue, simulator, fw).filter((e) => codes.includes(e.code));
    expect(offered.map((e) => [e.code, e.missing])).toEqual(codes.map((c) => [c, []]));
    for (const e of offered) expect(e.needs.providerValues).toEqual(['directBooking']);
    const none = catalogueFor(catalogue, simulator, { ...fw, directBooking: undefined }).filter((e) => codes.includes(e.code));
    for (const e of none) expect(e.missing.join(' ')).toMatch(/direct booking/);
  });

  test('the copy says what is the provider\'s to complete: its product, or its fares and their delivery (#1528)', () => {
    const { adaptReferenceScenario } = require('../../src/utils/catalogueMatch');
    const needs = { providerValues: ['directBooking'] };
    const product = adaptReferenceScenario(clone(scenario(DIRECT[0])), needs, zetaReference.framework).toComplete;
    expect(product).toEqual([expect.stringMatching(/^the product the provider sells .* now the simulator's ZETA-PRD-SIM_SINGLE_RIDE-SECOND\)$/)]);
    const fares = adaptReferenceScenario(clone(scenario(FARES[0])), needs, zetaReference.framework).toComplete;
    expect(fares).toEqual([expect.stringMatching(/^the fares the provider sells .* the id of that delivery .* now the simulator's SIM-T06-57137-10001-SECOND-FULL_FLEX\)$/)]);
  });
});
