// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * bruno-offer-parts.test.js — the checks of the parts of the offer a sale
 * goes on with (#1728): validateOfferParts(), validateAdmissions(),
 * validateReservations() and validateAncillaries(), called through offers.js
 * as `01. POST Get Offer` calls them.
 *
 * Each test runs the real validator on an offer and reads every check (name,
 * pass or fail), every log line and what is left in the environment, as
 * bruno-osdm38-checks.test.js does. Only Bruno's own `test()` is replaced, by
 * a recorder; the helpers that judge a value (expectScale, expectTypeOrNull,
 * the extensible code lists, the clock) are the collection's.
 */

const { withBrunoExpect } = require('../helpers/bruno-chai.js');

let envStore = {};
global.bru = {
  getEnvVar:    (k) => (Object.prototype.hasOwnProperty.call(envStore, k) ? envStore[k] : undefined),
  setEnvVar:    (k, v) => { envStore[k] = v; },
  deleteEnvVar: (k) => { delete envStore[k]; },
};

let mockResults = [];
let mockLogs = [];
let mockRequested = () => ({ provided: [], additional: [] });
jest.mock('../../../Bruno_Collection/library-bruno/displays.js', () => ({
  validationLogger: (line) => { mockLogs.push(line); },
}));
jest.mock('../../../Bruno_Collection/library-bruno/testCapture.js', () => ({
  ...jest.requireActual('../../../Bruno_Collection/library-bruno/testCapture.js'),
  bruTest: (name, fn) => {
    try { fn(); mockResults.push({ name, ok: true }); } catch (e) { mockResults.push({ name, ok: false, message: e.message }); }
  },
}));
// What a part asks of its passengers is requestedInformation.js's own matter
// (requested-information.test.js): here it answers what the test gives it.
jest.mock('../../../Bruno_Collection/library-bruno/requestedInformation.js', () => ({
  processRequestedInformation: (asked) => mockRequested(asked),
  summariseRequestedInformation: () => '',
}));
// offers.js logs through a global validationLogger as well.
global.validationLogger = (line) => { mockLogs.push(line); };

const offers = require('../../../Bruno_Collection/library-bruno/offers.js');

function run(fn) {
  mockResults = [];
  mockLogs = [];
  withBrunoExpect(fn);
  return { results: mockResults, logs: mockLogs };
}
const failed = (r) => r.results.filter((x) => !x.ok).map((x) => x.name);
const named = (r, part) => r.results.filter((x) => x.name.includes(part));
const okOf = (r, part) => named(r, part).map((x) => x.ok);
const lines = (r, level, part) => r.logs.filter((l) => l.startsWith(`[${level}]`) && l.includes(part));

const price = (amount, currency = 'EUR', more = {}) => ({ amount, currency, scale: 2, ...more });
const FUTURE = '2099-01-01T00:00:00Z';
const fee = (amount) => ({ amount, currency: 'EUR', scale: 2 });
const condition = (kind, amount, more = {}) => ({ condition: kind, ...(amount === undefined ? {} : { afterSaleFee: fee(amount) }), ...more });

beforeEach(() => {
  envStore = {};
  mockRequested = () => ({ provided: [], additional: [] });
});

// ─── validateOfferParts ─────────────────────────────────────────────────────
describe('validateOfferParts: prices, coverage and currency of the whole offer', () => {
  const offer = (more = {}) => ({
    offerId: 'O1',
    offerSummary: { minimalPrice: price(1000), overallFlexibility: 'FULL_FLEXIBLE' },
    products: [{ flexibility: 'FULL_FLEXIBLE' }],
    tripCoverage: { coveredTripId: 'T1', coveredLegIds: ['L1', 'L2'] },
    admissionOfferParts: [
      { id: 'A1', price: price(600), ancillaries: [{ ancillaryGroup: { ancillaryRefs: [{ id: 'X1' }, {}] } }, {}] },
      { id: 'A2', price: price(400) },
    ],
    reservationOfferParts: [{ id: 'R1', price: price(50) }, { id: 'R2' }],
    ancillaryOfferParts: [{ id: 'X1', price: price(30) }, { id: 'X2', price: price(999) }],
    ...more,
  });

  test('the prices by kind are kept for the next steps; an ancillary counts when an admission names it', () => {
    const r = run(() => offers.validateOfferParts(offer()));
    expect(failed(r)).toEqual([]);
    expect(envStore).toMatchObject({ minimalPrice: 1000, admissionPartsPrice: 1000, reservationPartsPrice: 50, ancillaryPartsPrice: 30, referencedAncillaryIds: '["X1"]', coveredTripId: 'T1' });
    expect(okOf(r, 'Offer minimalPrice >= sum of admission parts price - minimalPrice: 1000, admissions: 1000')).toEqual([true]);
    // 1000 is below the 1080 of every listed part: said, not failed.
    expect(lines(r, 'INFO', 'Offer minimalPrice (1000) is below the sum of all listed parts (1080)')).toHaveLength(1);
    expect(lines(r, 'DEBUG', 'Ancillary parts price: 30')).toHaveLength(1);
  });

  test('a minimal price below the admissions fails; one that covers every part is not remarked', () => {
    const low = run(() => offers.validateOfferParts(offer({ offerSummary: { minimalPrice: price(999) } })));
    expect(failed(low)).toEqual(['Offer minimalPrice >= sum of admission parts price - minimalPrice: 999, admissions: 1000']);
    const high = run(() => offers.validateOfferParts(offer({ offerSummary: { minimalPrice: price(1080) } })));
    expect(failed(high)).toEqual([]);
    expect(lines(high, 'INFO', 'is below the sum of all listed parts')).toEqual([]);
  });

  test('an offer without parts or summary: nothing to add up, a minimal price of 0', () => {
    const r = run(() => offers.validateOfferParts({ offerId: 'O0' }));
    expect(failed(r)).toEqual([]);
    expect(envStore).toMatchObject({ minimalPrice: 0, admissionPartsPrice: 0, reservationPartsPrice: 0, ancillaryPartsPrice: 0, referencedAncillaryIds: '[]' });
    expect(envStore).not.toHaveProperty('coveredTripId');
    expect(named(r, 'price.currency matches')).toEqual([]);
  });

  test('tripCoverage: its trip id is required when it is there, its leg ids are texts', () => {
    const none = run(() => offers.validateOfferParts(offer({ tripCoverage: { coveredLegIds: [] } })));
    expect(failed(none)).toEqual(['Offer tripCoverage.coveredTripId is present (OSDM: TripCoverage.coveredTripId required)']);
    expect(named(none, 'coveredLegIds are non-empty strings')).toEqual([]);
    const empty = run(() => offers.validateOfferParts(offer({ tripCoverage: { coveredTripId: '' } })));
    expect(failed(empty)).toEqual(['Offer tripCoverage.coveredTripId is present (OSDM: TripCoverage.coveredTripId required)']);
    expect(envStore.coveredTripId).toBe('');
    const legs = run(() => offers.validateOfferParts(offer({ tripCoverage: { coveredTripId: 'T1', coveredLegIds: ['L1', 7] } })));
    expect(failed(legs)).toEqual(['Offer tripCoverage.coveredLegIds are non-empty strings - count: 2']);
    expect(named(legs, 'coveredLegIds')[0].message).toBe('coveredLegIds[1] should be a string');
  });

  test('no tripCoverage: a WARNING for a sale with a trip, nothing for a sale without one', () => {
    const trip = run(() => offers.validateOfferParts(offer({ tripCoverage: undefined })));
    expect(failed(trip)).toEqual([]);
    expect(lines(trip, 'WARNING', 'Offer has no tripCoverage')).toHaveLength(1);
    envStore = { TripType: 'NON_TRIP' };
    const none = run(() => offers.validateOfferParts(offer({ tripCoverage: undefined })));
    expect(lines(none, 'WARNING', 'Offer has no tripCoverage')).toEqual([]);
  });

  test("each part's currency is the summary's", () => {
    const r = run(() => offers.validateOfferParts(offer({
      reservationOfferParts: [{ id: 'R1', price: price(50, 'CHF') }, { id: 'R2' }],
    })));
    expect(named(r, 'price.currency matches offerSummary currency').map((x) => [x.name.split(' ')[0], x.ok])).toEqual([
      ['admissionOfferParts[0].price.currency', true], ['admissionOfferParts[1].price.currency', true],
      ['reservationOfferParts[0].price.currency', false],
      ['ancillaryOfferParts[0].price.currency', true], ['ancillaryOfferParts[1].price.currency', true],
    ]);
    expect(named(r, 'reservationOfferParts[0]')[0].message).toBe('Currency mismatch in reservationOfferParts[0]: expected EUR, got CHF');
    // The names whole: both currencies are in them.
    expect(named(r, 'admissionOfferParts[0]')[0].name).toBe('admissionOfferParts[0].price.currency matches offerSummary currency (expected: EUR, actual: EUR)');
    expect(named(r, 'reservationOfferParts[0]')[0].name).toBe('reservationOfferParts[0].price.currency matches offerSummary currency (expected: EUR, actual: CHF)');
    // Without a currency in the summary there is nothing to compare with.
    const bare = run(() => offers.validateOfferParts(offer({ offerSummary: { minimalPrice: { amount: 1000 } } })));
    expect(named(bare, 'price.currency matches')).toEqual([]);
  });
});

describe('validateOfferParts: the flexibility the summary gives', () => {
  const offer = (overallFlexibility, flexibilities) => ({
    offerSummary: overallFlexibility === undefined ? undefined : { overallFlexibility, minimalPrice: price(0) },
    products: flexibilities.map((flexibility) => ({ flexibility })),
    tripCoverage: { coveredTripId: 'T1' },
  });

  test('that of one of its products passes; said when it is not the most restrictive one', () => {
    const same = run(() => offers.validateOfferParts(offer('NON_FLEXIBLE', ['FULL_FLEXIBLE', 'NON_FLEXIBLE'])));
    expect(okOf(same, 'Offer overallFlexibility consistency - overallFlex: NON_FLEXIBLE, derived (most restrictive): NON_FLEXIBLE')).toEqual([true]);
    expect(lines(same, 'INFO', 'offerSummary.overallFlexibility is')).toEqual([]);
    const other = run(() => offers.validateOfferParts(offer('FULL_FLEXIBLE', ['FULL_FLEXIBLE', 'NON_FLEXIBLE', undefined])));
    expect(okOf(other, 'Offer overallFlexibility consistency')).toEqual([true]);
    expect(lines(other, 'INFO', 'offerSummary.overallFlexibility is "FULL_FLEXIBLE", the most restrictive product is "NON_FLEXIBLE" (product flexibilities: FULL_FLEXIBLE, NON_FLEXIBLE)')).toHaveLength(1);
    // Products that say nothing: the summary is taken as it is.
    const silent = run(() => offers.validateOfferParts(offer('SEMI_FLEXIBLE', [])));
    expect(okOf(silent, 'Offer overallFlexibility consistency - overallFlex: SEMI_FLEXIBLE, derived (most restrictive): undefined')).toEqual([true]);
  });

  test('one no product has is a WARNING, not a check; no summary, the derived value is said', () => {
    const none = run(() => offers.validateOfferParts(offer('SEMI_FLEXIBLE', ['FULL_FLEXIBLE'])));
    expect(named(none, 'overallFlexibility consistency')).toEqual([]);
    expect(lines(none, 'WARNING', 'offerSummary.overallFlexibility says "SEMI_FLEXIBLE", which none of the offer\'s products has (product flexibilities: FULL_FLEXIBLE)')).toHaveLength(1);
    const absent = run(() => offers.validateOfferParts(offer(undefined, ['SEMI_FLEXIBLE', 'FULL_FLEXIBLE'])));
    expect(named(absent, 'overallFlexibility consistency')).toEqual([]);
    expect(lines(absent, 'INFO', 'offerSummary absent — overall flexibility derived from products [SEMI_FLEXIBLE, FULL_FLEXIBLE] → most restrictive = SEMI_FLEXIBLE')).toHaveLength(1);
  });

  test('a flexibility that is not one of the three is left out of the reading of the products', () => {
    expect(offers.deriveOfferFlexibilityFromProducts({ products: [{ flexibility: 'OTHER' }] })).toBeUndefined();
    expect(offers.deriveOfferFlexibilityFromProducts({ products: [{ flexibility: 'OTHER' }, { flexibility: 'SEMI_FLEXIBLE' }, { flexibility: 'OTHER' }] })).toBe('SEMI_FLEXIBLE');
    // The most restrictive one, in whatever order the products come.
    expect(offers.deriveOfferFlexibilityFromProducts({ products: [{ flexibility: 'NON_FLEXIBLE' }, { flexibility: 'FULL_FLEXIBLE' }] })).toBe('NON_FLEXIBLE');
    expect(offers.deriveOfferFlexibilityFromProducts({ products: [{ flexibility: 'FULL_FLEXIBLE' }, { flexibility: 'NON_FLEXIBLE' }] })).toBe('NON_FLEXIBLE');
  });
});

describe('validateOfferParts: what the parts ask of the passengers', () => {
  const offer = {
    tripCoverage: { coveredTripId: 'T1' },
    admissionOfferParts: [{ id: 'A1', requestedInformation: 'passengers[0].firstName' }, { id: 'A2' }, { id: 'A3', requestedInformation: '' }],
    reservationOfferParts: [{ id: 'R1', requestedInformation: null }],
    ancillaryOfferParts: [{ id: 'X1', requestedInformation: 'passengers[*].dateOfBirth' }],
  };

  test('each expression is given with the passengers of the request; nothing asked, nothing changed', () => {
    envStore = { offerPassengerSpecifications: JSON.stringify([{ externalRef: 'P1' }]), passengerAdditionalData: [{ firstName: 'A' }], skipPatchPassengerRequest: 'true' };
    const asked = [];
    mockRequested = (a) => { asked.push(a); return { provided: [], additional: a.additional }; };
    const r = run(() => offers.validateOfferParts(offer));
    expect(asked.map((a) => [a.expr, a.tag, a.mode, a.passengerCount])).toEqual([
      ['passengers[0].firstName', 'admissionOfferParts[0]', 'autofeed', 1],
      ['passengers[*].dateOfBirth', 'ancillaryOfferParts[0]', 'autofeed', 1],
    ]);
    expect(asked[0].specs).toEqual([{ externalRef: 'P1' }]);
    expect(asked[0].additional).toEqual([{ firstName: 'A' }]);
    expect(failed(r)).toEqual([]);
    expect(envStore.skipPatchPassengerRequest).toBe('true');
    expect(envStore).not.toHaveProperty('requestedInfoAutoFed');
    expect(envStore).not.toHaveProperty('requestedInfoProbeTargets');
  });

  test('what is provided is kept, sent by the passenger update, and each later part reads it', () => {
    envStore = { offerPassengerNumber: '2', skipPatchPassengerRequest: 'true', passengerAdditionalData: 'not json' };
    const seen = [];
    mockRequested = (a) => {
      seen.push(a.additional);
      a.assert(`${a.tag} is conformant`, a.tag.startsWith('admission'), 'not conformant');
      a.log('INFO', `read ${a.tag}`);
      return { provided: [{ index: seen.length - 1, scenarioField: 'dateOfBirth', more: true }], additional: [...a.additional, a.tag] };
    };
    const r = run(() => offers.validateOfferParts(offer));
    expect(seen).toEqual([[], ['admissionOfferParts[0]']]);
    expect(JSON.parse(envStore.passengerAdditionalData)).toEqual(['admissionOfferParts[0]', 'ancillaryOfferParts[0]']);
    expect(JSON.parse(envStore.requestedInfoAutoFed)).toEqual([{ index: 0, scenarioField: 'dateOfBirth' }, { index: 1, scenarioField: 'dateOfBirth' }]);
    expect(envStore.skipPatchPassengerRequest).toBe('false');
    expect(r.results.filter((x) => x.name.endsWith('is conformant')).map((x) => [x.name, x.ok, x.message])).toEqual([
      ['admissionOfferParts[0] is conformant', true, undefined], ['ancillaryOfferParts[0] is conformant', false, 'not conformant'],
    ]);
    expect(lines(r, 'INFO', 'read ')).toEqual(['[INFO] read admissionOfferParts[0]', '[INFO] read ancillaryOfferParts[0]']);
  });

  test('a reservation that asks is read in its turn, with the number of passengers of the request', () => {
    envStore = { offerPassengerNumber: '4', passengerAdditionalData: JSON.stringify([{}]) };
    const asked = [];
    mockRequested = (a) => { asked.push([a.tag, a.passengerCount]); return { provided: [], additional: a.additional }; };
    run(() => offers.validateOfferParts({ ...offer, reservationOfferParts: [{ id: 'R1', requestedInformation: 'passengers[0].lastName' }] }));
    expect(asked).toEqual([['admissionOfferParts[0]', 4], ['reservationOfferParts[0]', 4], ['ancillaryOfferParts[0]', 4]]);
  });

  test.each([['omit', 'omit'], ['INVALID', 'invalid'], ['off', 'autofeed'], ['anything', 'autofeed']])('the probe %s is the mode %s; its targets are kept', (probe, mode) => {
    envStore = { requestedInformationProbe: probe, passengerAdditionalData: JSON.stringify([{}, {}, {}]) };
    const modes = [];
    mockRequested = (a) => { modes.push([a.mode, a.passengerCount]); return { provided: [], probeTargets: [{ index: 0, field: a.tag }], additional: [{ probed: true }] }; };
    run(() => offers.validateOfferParts(offer));
    // The number of passengers is read once, before the parts: the three of the data kept.
    expect(modes).toEqual([[mode, 3], [mode, 3]]);
    expect(JSON.parse(envStore.requestedInfoProbeTargets)).toEqual([{ index: 0, field: 'admissionOfferParts[0]' }, { index: 0, field: 'ancillaryOfferParts[0]' }]);
    expect(envStore.passengerAdditionalData).toBe('[{"probed":true}]');
    // The passenger update was not set to be skipped: it is left as it is.
    expect(envStore).not.toHaveProperty('skipPatchPassengerRequest');
  });
});

// ─── The after-sales conditions of a part: the same for the three kinds ──────
const KINDS = [
  ['admission', 'validateAdmissions', 'admissionOfferParts', 'Admission part 1 afterSalesConditions validity', { passengerRefs: ['P1'], price: price(100) }],
  ['reservation', 'validateReservations', 'reservationOfferParts', 'Reservation part 1 afterSalesConditions validity', { passengerRefs: ['P1'], price: price(10), refundable: 'YES', exchangeable: 'NO' }],
  ['ancillary', 'validateAncillaries', 'ancillaryOfferParts', 'Ancillary part 1 afterSalesConditions validity', { type: 'MEAL' }],
];
describe.each(KINDS)('the after-sales conditions of an %s', (kind, validator, list, check, base) => {
  const offerWith = (afterSalesConditions) => ({ offerId: 'O1', [list]: [{ id: 'P-1', ...base, afterSalesConditions }] });
  const total = () => envStore.admissionReservationAncillaryOfferPartsAftersalesConditions;

  test('a well-formed list passes; the fees of the scenario\'s own after-sale are added up', () => {
    envStore = { scenarioType: 'SALE_REFUND' };
    const r = run(() => offers[validator](offerWith([
      condition('REFUND', 300, { validFrom: '2026-01-01T00:00:00Z', validUntil: FUTURE }),
      condition('EXCHANGE', 70),
      condition('REFUND', 25),
      condition('PLACE_CHANGE', 5),
    ])));
    expect(okOf(r, check)).toEqual([true]);
    expect(total()).toBe(325);
    expect(lines(r, 'DEBUG', 'afterSalesCondition[1].condition: EXCHANGE')).toHaveLength(1);
    expect(lines(r, 'DEBUG', 'afterSalesCondition[0].validFrom: 2026-01-01T00:00:00Z')).toHaveLength(1);
    expect(lines(r, 'DEBUG', `afterSalesCondition[0].validUntil: ${FUTURE}`)).toHaveLength(1);
    expect(lines(r, 'DEBUG', 'afterSalesCondition[3].afterSaleFee: 5 EUR')).toHaveLength(1);
    expect(lines(r, 'DEBUG', `Validating afterSalesCondition[1] for ${kind} P-1`)).toHaveLength(1);
  });

  test('an exchange scenario counts the exchange fees, on top of what the parts before left', () => {
    envStore = { scenarioType: 'SALE_EXCHANGE', admissionReservationAncillaryOfferPartsAftersalesConditions: '40' };
    run(() => offers[validator](offerWith([condition('REFUND', 300), condition('EXCHANGE', 70), condition('EXCHANGE', 1)])));
    expect(total()).toBe(111);
  });

  test('a sale without after-sale counts none, and leaves the total as it found it', () => {
    envStore = { scenarioType: 'SALE', admissionReservationAncillaryOfferPartsAftersalesConditions: 12 };
    const r = run(() => offers[validator](offerWith([condition('REFUND', 300), condition('EXCHANGE', 70)])));
    expect(okOf(r, check)).toEqual([true]);
    expect(total()).toBe(12);
    envStore = {};
    run(() => offers[validator](offerWith([condition('REFUND', 300)])));
    expect(envStore).not.toHaveProperty('admissionReservationAncillaryOfferPartsAftersalesConditions');
  });

  test('a total that is not a number stays not a number', () => {
    envStore = { scenarioType: 'REFUND', admissionReservationAncillaryOfferPartsAftersalesConditions: 'abc' };
    run(() => offers[validator](offerWith([condition('REFUND', 300), condition('REFUND', 1)])));
    expect(total()).toBeNaN();
  });

  test.each([
    ['no kind', [{ afterSaleFee: fee(1) }], 'afterSalesCondition[0].condition should exist'],
    ['a kind OSDM does not list', [condition('REFUND', 1), condition('CANCEL', 1)], 'afterSalesCondition[1].condition should be REFUND, EXCHANGE or PLACE_CHANGE (OSDM: AfterSaleConditionType)'],
    // A date that reads as one and is not a text: a number of milliseconds.
    ['a start date that is a number', [{ condition: 'REFUND', validFrom: 5, afterSaleFee: fee(1) }], 'afterSalesCondition[0].validFrom should be a valid date'],
    ['an end date that is a number', [condition('REFUND', 1), { condition: 'REFUND', validUntil: 7, afterSaleFee: fee(1) }], 'afterSalesCondition[1].validUntil should be a valid date'],
    ['a fee that is not an object', [{ condition: 'REFUND', afterSaleFee: 'free' }], 'afterSalesCondition[0].afterSaleFee should exist'],
    ['a fee without a currency', [{ condition: 'REFUND', afterSaleFee: { amount: 1 } }], 'afterSalesCondition[0].afterSaleFee.currency should exist'],
    ['a fee whose amount is a text', [{ condition: 'REFUND', afterSaleFee: { amount: '1', currency: 'EUR' } }], 'afterSalesCondition[0].afterSaleFee.amount should be a number'],
    ['a fee whose scale is a text', [{ condition: 'REFUND', afterSaleFee: { amount: 1, currency: 'EUR', scale: 'two' } }], 'afterSalesCondition[0].afterSaleFee.scale should be a number, null or absent (nullable per OSDM)'],
  ])('%s fails the check', (what, conditions, message) => {
    envStore = { scenarioType: 'REFUND' };
    const r = run(() => offers[validator](offerWith(conditions)));
    expect(named(r, check).map((x) => [x.ok, x.message])).toEqual([[false, message]]);
  });

  test('a fee with a scale of null or none is taken; a condition after a failed one is not read', () => {
    envStore = { scenarioType: 'REFUND' };
    const r = run(() => offers[validator](offerWith([
      { condition: 'REFUND', afterSaleFee: { amount: 2, currency: 'EUR', scale: null } },
      { condition: 'REFUND', afterSaleFee: { amount: 3, currency: 'EUR' } },
      { condition: 'NOPE', afterSaleFee: fee(100) },
      condition('REFUND', 1000),
    ])));
    expect(okOf(r, check)).toEqual([false]);
    expect(total()).toBe(5);
  });

  test('a date that cannot be read and a missing fee are WARNINGs, not failures', () => {
    envStore = { scenarioType: 'REFUND' };
    const r = run(() => offers[validator](offerWith([condition('REFUND', undefined, { validFrom: 'soon', validUntil: 'later' })])));
    expect(okOf(r, check)).toEqual([true]);
    expect(lines(r, 'WARNING', 'afterSalesCondition[0].validFrom has invalid date format: soon')).toHaveLength(1);
    expect(lines(r, 'WARNING', 'afterSalesCondition[0].validUntil has invalid date format: later')).toHaveLength(1);
    expect(lines(r, 'WARNING', 'afterSalesCondition[0].afterSaleFee is missing')).toHaveLength(1);
    expect(envStore).not.toHaveProperty('admissionReservationAncillaryOfferPartsAftersalesConditions');
  });

  test.each([[undefined], [[]], ['REFUND']])('conditions %p: no check, one line', (afterSalesConditions) => {
    const r = run(() => offers[validator](offerWith(afterSalesConditions)));
    expect(named(r, 'afterSalesConditions validity')).toEqual([]);
    expect(lines(r, 'DEBUG', 'No afterSalesConditions found for')).toHaveLength(1);
  });
});

test('the fees add up across the three kinds, in the order the step reads them', () => {
  envStore = { scenarioType: 'SALE_REFUND_PARTIAL' };
  const offer = {
    offerId: 'O1',
    admissionOfferParts: [{ id: 'A1', passengerRefs: ['P1'], price: price(1), afterSalesConditions: [condition('REFUND', 100)] }, { id: 'A2', passengerRefs: ['P1'], price: price(1), afterSalesConditions: [condition('REFUND', 20)] }],
    reservationOfferParts: [{ id: 'R1', passengerRefs: ['P1'], price: price(1), refundable: 'YES', exchangeable: 'YES', afterSalesConditions: [condition('REFUND', 3)] }],
    ancillaryOfferParts: [{ id: 'X1', type: 'MEAL', afterSalesConditions: [condition('REFUND', 0.5)] }],
  };
  const seen = [];
  for (const validator of ['validateAdmissions', 'validateReservations', 'validateAncillaries']) {
    run(() => offers[validator](offer));
    seen.push(envStore.admissionReservationAncillaryOfferPartsAftersalesConditions);
  }
  expect(seen).toEqual([120, 123, 123.5]);
});

// ─── validateAdmissions ─────────────────────────────────────────────────────
describe('validateAdmissions', () => {
  const admission = (more = {}) => ({ id: 'A1', price: price(100), passengerRefs: ['P1'], ...more });
  const one = (more, offerMore = {}) => run(() => offers.validateAdmissions({ offerId: 'O1', admissionOfferParts: [admission(more)], ...offerMore }));

  test('a bare admission: its price and its passengers are checked, the rest is said absent', () => {
    const r = one({});
    expect(r.results).toEqual([
      { name: 'AdmissionOfferPart 1 price structure is valid - amount: 100, currency: EUR', ok: true },
      { name: 'AdmissionOfferPart 1 passengerRefs has at least one entry', ok: true },
    ]);
    expect(lines(r, 'DEBUG', 'AdmissionOfferPart 1 business type: NRT')).toHaveLength(1);
    expect(lines(r, 'DEBUG', 'validUntil absent (optional in OSDM)')).toHaveLength(1);
    expect(lines(r, 'DEBUG', 'No reservationsRefs found for admission id=A1')).toHaveLength(1);
    expect(lines(r, 'DEBUG', 'No ancillaryRefs found for admission id=A1')).toHaveLength(1);
    expect(envStore.admissionReservationAncillaryOfferPartsIds).toEqual(['A1']);
  });

  test('the ids of the parts are added to those already kept, as a list or as text', () => {
    envStore = { admissionReservationAncillaryOfferPartsIds: '["Z"]' };
    run(() => offers.validateAdmissions({ admissionOfferParts: [admission(), admission({ id: 'A2' })] }));
    expect(envStore.admissionReservationAncillaryOfferPartsIds).toEqual(['Z', 'A1', 'A2']);
    run(() => offers.validateAdmissions({ admissionOfferParts: [admission({ id: 'A3' })] }));
    expect(envStore.admissionReservationAncillaryOfferPartsIds).toEqual(['Z', 'A1', 'A2', 'A3']);
  });

  test('no admission: one line, no check', () => {
    const r = run(() => offers.validateAdmissions({ offerId: 'O9' }));
    expect(r.results).toEqual([]);
    expect(lines(r, 'DEBUG', 'No admissionOfferParts found for offer.id : O9')).toHaveLength(1);
  });

  test('a ticket with a reservation it requires is an IRT', () => {
    expect(lines(one({ isReservationRequired: true, reservations: [{}] }), 'DEBUG', 'business type: IRT')).toHaveLength(1);
    expect(lines(one({ isReservationRequired: true, reservations: [] }), 'DEBUG', 'business type: NRT')).toHaveLength(1);
    expect(lines(one({ isReservationRequired: false, reservations: [{}] }), 'DEBUG', 'business type: NRT')).toHaveLength(1);
  });

  test('validFrom is a date; validUntil, when given, is after now', () => {
    const good = one({ validFrom: '2026-01-01T10:00:00Z', validUntil: FUTURE });
    expect(okOf(good, 'validFrom is a valid date - validFrom: 2026-01-01T10:00:00Z')).toEqual([true]);
    expect(named(good, 'validUntil is in the future')).toEqual([{ name: `AdmissionOfferPart 1 validUntil is in the future - validUntil: ${FUTURE}`, ok: true }]);
    const bad = one({ validFrom: 'tomorrow', validUntil: '2001-01-01T00:00:00Z' });
    expect(named(bad, 'validFrom is a valid date')[0]).toMatchObject({ ok: false, message: 'validFrom should be a valid ISO date' });
    expect(okOf(bad, 'validUntil is in the future')).toEqual([false]);
  });

  test.each([
    ['no price', { price: undefined }, 'price should exist'],
    ['a negative amount', { price: price(-1) }, 'price.amount should be a number >= 0'],
    ['an amount as text', { price: price('100') }, 'price.amount should be a number >= 0'],
    ['no currency', { price: { amount: 1 } }, 'price.currency should exist'],
    ['a scale as text', { price: price(1, 'EUR', { scale: '2' }) }, 'price.scale should be a number, null or absent (nullable per OSDM)'],
  ])('%s fails the price check', (what, more, message) => {
    expect(named(one(more), 'price structure is valid')[0]).toMatchObject({ ok: false, message });
  });

  test('offerMode, isReusable and the passengers of the part', () => {
    const good = one({ offerMode: 'COLLECTIVE', isReusable: null, appliedPassengerTypes: [{ passengerRef: 'P1', type: 'ADULT' }, { passengerRef: 'P2', type: 'A' }] });
    expect(failed(good)).toEqual([]);
    expect(okOf(good, 'offerMode is a known value - offerMode: COLLECTIVE')).toEqual([true]);
    expect(okOf(good, 'isReusable is a boolean or null - isReusable: null')).toEqual([true]);
    expect(okOf(good, 'appliedPassengerTypes are valid - count: 2')).toEqual([true]);
    expect(lines(good, 'WARNING', "AdmissionOfferPart 1 appliedPassengerTypes[1].type 'A' is not one of the PassengerType values")).toHaveLength(1);
    // ADULT is of OSDM's list: no line for it.
    expect(lines(good, 'WARNING', 'appliedPassengerTypes')).toHaveLength(1);
    const bad = one({ offerMode: 'GROUP', isReusable: 'yes', passengerRefs: [], appliedPassengerTypes: [{ passengerRef: 7 }] });
    expect(failed(bad)).toEqual([
      'AdmissionOfferPart 1 offerMode is a known value - offerMode: GROUP',
      'AdmissionOfferPart 1 appliedPassengerTypes are valid - count: 1',
      'AdmissionOfferPart 1 appliedPassengerTypes[0].type is a non-empty PassengerType code - value: undefined',
      'AdmissionOfferPart 1 isReusable is a boolean or null - isReusable: yes',
      'AdmissionOfferPart 1 passengerRefs has at least one entry',
    ]);
    expect(okOf(one({ isReusable: false }), 'isReusable is a boolean or null')).toEqual([true]);
    expect(failed(one({ passengerRefs: undefined }))).toEqual(['AdmissionOfferPart 1 passengerRefs has at least one entry']);
  });

  test('a reservation or an ancillary the admission names is among the parts, in either spelling of the group', () => {
    const parts = { reservationOfferParts: [{ id: 'R1' }, { id: 'R2' }], ancillaryOfferParts: [{ id: 'X1' }] };
    const good = one({
      reservations: [{ reservationGroup: { reservationRefs: [{ id: 'R1' }] } }, { reservationsGroup: { reservationsRefs: [{ id: 'R2' }] } }, {}],
      ancillaries: [{ ancillaryGroup: { ancillaryRefs: [{ id: 'X1' }] } }, {}],
    }, parts);
    expect(okOf(good, 'Reservation linkage in admission with id A1')).toEqual([true]);
    expect(okOf(good, 'Ancillary linkage in admission with id A1')).toEqual([true]);
    const bad = one({
      reservations: [{ reservationGroup: { reservationRefs: [{ id: 'R1' }, { id: 'R9' }] } }],
      ancillaries: [{ ancillaryGroup: { ancillaryRefs: [{ id: 'X9' }] } }],
    }, parts);
    expect(named(bad, 'Reservation linkage')[0]).toMatchObject({ ok: false, message: 'reservationOfferParts should contain id R9' });
    expect(named(bad, 'Ancillary linkage')[0]).toMatchObject({ ok: false, message: 'ancillaryOfferParts should contain id X9' });
    // Named, with no such list in the offer at all.
    expect(okOf(one({ reservations: [{ reservationGroup: { reservationRefs: [{ id: 'R1' }] } }] }), 'Reservation linkage')).toEqual([false]);
  });

  test.each([
    ['FULL_FLEXIBLE', 'SALE_REFUND', 'Admission part 1 refundable : YES (verdict: scenario-vs-offer row)'],
    ['SEMI_FLEXIBLE', 'SALE_EXCHANGE', 'Admission part 1 exchangeable : NO (verdict: scenario-vs-offer row)'],
    ['NON_FLEXIBLE', 'SALE_REFUND', null],
    ['FULL_FLEXIBLE', 'SALE', null],
    ['FULL_FLEXIBLE', undefined, null],
  ])('a %s offer in a %s scenario: what the part says of it is logged', (overallFlexibility, scenarioType, line) => {
    envStore = scenarioType ? { scenarioType } : {};
    const r = one({ refundable: 'YES', exchangeable: 'NO' }, { offerSummary: { overallFlexibility } });
    expect(r.logs.filter((l) => l.includes('verdict: scenario-vs-offer row'))).toEqual(line ? [`[DEBUG] ${line}`] : []);
  });
});

// ─── validateReservations ───────────────────────────────────────────────────
describe('validateReservations', () => {
  const reservation = (more = {}) => ({ id: 'R1', price: price(10), passengerRefs: ['P1'], refundable: 'YES', exchangeable: 'WITH_CONDITION', ...more });
  const one = (more, offerMore = {}) => run(() => offers.validateReservations({ offerId: 'O1', reservationOfferParts: [reservation(more)], ...offerMore }));

  test('a bare reservation: price, refundable, exchangeable and passengers are checked', () => {
    const r = one({});
    expect(r.results).toEqual([
      { name: 'ReservationOfferPart 1 price structure is valid - amount: 10, currency: EUR', ok: true },
      { name: 'ReservationOfferPart 1 refundable is a valid value - refundable: YES', ok: true },
      { name: 'ReservationOfferPart 1 exchangeable is a valid value - exchangeable: WITH_CONDITION', ok: true },
      { name: 'ReservationOfferPart 1 passengerRefs has at least one entry', ok: true },
    ]);
    for (const absent of ['No availablePlaces for reservation id=R1', 'No numericAvailability for reservation id : R1', 'No numberOfPrivateCompartments for reservation id=R1',
      'No availablePlacePreferences for reservation id=R1', 'No ancillaryRefs found for reservation id : R1', 'No afterSalesConditions found for reservation id : R1']) {
      expect(lines(r, 'DEBUG', absent)).toHaveLength(1);
    }
    expect(envStore.admissionReservationAncillaryOfferPartsIds).toEqual(['R1']);
  });

  test('its id follows those of the admissions; no reservation, one line', () => {
    envStore = { admissionReservationAncillaryOfferPartsIds: ['A1'] };
    run(() => offers.validateReservations({ reservationOfferParts: [reservation(), reservation({ id: 'R2' })] }));
    expect(envStore.admissionReservationAncillaryOfferPartsIds).toEqual(['A1', 'R1', 'R2']);
    const none = run(() => offers.validateReservations({ offerId: 'O9', reservationOfferParts: [] }));
    expect(none.results).toEqual([]);
    expect(lines(none, 'DEBUG', 'No reservationOfferParts found for offer.id : O9')).toHaveLength(1);
  });

  test.each([['YES', 'INDIVIDUAL'], ['NO', 'COLLECTIVE']])('exchangeable %s and offerMode %s are OSDM values', (exchangeable, offerMode) => {
    const r = one({ exchangeable, offerMode });
    expect(failed(r)).toEqual([]);
    expect(okOf(r, `exchangeable is a valid value - exchangeable: ${exchangeable}`)).toEqual([true]);
    expect(okOf(r, `offerMode is a known value - offerMode: ${offerMode}`)).toEqual([true]);
  });

  test('what is not an OSDM value fails, check by check', () => {
    const r = one({ price: { amount: -5, currency: 'EUR' }, refundable: 'MAYBE', exchangeable: undefined, offerMode: 'SOLO', passengerRefs: [] });
    expect(failed(r)).toEqual([
      'ReservationOfferPart 1 price structure is valid - amount: -5, currency: EUR',
      'ReservationOfferPart 1 refundable is a valid value - refundable: MAYBE',
      'ReservationOfferPart 1 exchangeable is a valid value - exchangeable: undefined',
      'ReservationOfferPart 1 offerMode is a known value - offerMode: SOLO',
      'ReservationOfferPart 1 passengerRefs has at least one entry',
    ]);
    expect(named(one({ price: undefined }), 'price structure')[0]).toMatchObject({ ok: false, message: 'price should exist' });
    expect(named(one({ price: price(1, 7) }), 'price structure')[0]).toMatchObject({ ok: false, message: 'price.currency should exist' });
    expect(named(one({ price: price(1, 'EUR', { scale: 'x' }) }), 'price structure')[0].ok).toBe(false);
    expect(okOf(one({ offerMode: 'INDIVIDUAL', passengerRefs: undefined }), 'offerMode is a known value - offerMode: INDIVIDUAL')).toEqual([true]);
    expect(failed(one({ passengerRefs: undefined }))).toEqual(['ReservationOfferPart 1 passengerRefs has at least one entry']);
  });

  test('available places: a type as text, an availability as a number or null, a leg named by two texts', () => {
    const check = 'Reservation part 1 availablePlaces is an array and contains accommodationType and numericAvailability';
    const good = one({ availablePlaces: [
      { accommodationType: 'SEAT', numericAvailability: 12, tripLegCoverage: { tripId: 'T1', legId: 'L1' } },
      { accommodationType: 'seat', numericAvailability: null },
    ] });
    expect(okOf(good, check)).toEqual([true]);
    expect(lines(good, 'WARNING', 'accommodationType')).toEqual([]);
    expect(lines(good, 'DEBUG', 'availablePlaces[1].numericAvailability should be a number or null (nullable per OSDM) — null accepted')).toHaveLength(1);
    expect(named(one({ availablePlaces: [{ numericAvailability: 1 }] }), check)[0].ok).toBe(false);
    expect(named(one({ availablePlaces: [{ accommodationType: 'SEAT', numericAvailability: 'many' }] }), check)[0])
      .toMatchObject({ ok: false, message: 'availablePlaces[0].numericAvailability should be a number or null (nullable per OSDM)' });
    expect(named(one({ availablePlaces: [{ accommodationType: 'SEAT', numericAvailability: 1, tripLegCoverage: { legId: 'L1' } }] }), check)[0])
      .toMatchObject({ ok: false, message: 'availablePlaces[0].tripLegCoverage.tripId should be a string' });
    expect(named(one({ availablePlaces: [{ accommodationType: 'SEAT', numericAvailability: 1, tripLegCoverage: { tripId: 'T1', legId: 4 } }] }), check)[0])
      .toMatchObject({ ok: false, message: 'availablePlaces[0].tripLegCoverage.legId should be a string' });
  });

  test("a type outside OSDM's list is a WARNING; so are night places that name no compartment kind", () => {
    const own = one({ availablePlaces: [{ accommodationType: 'POD', numericAvailability: 1 }, { accommodationType: 'Vehicle', numericAvailability: 1 }, null] });
    expect(lines(own, 'WARNING', "availablePlaces[0].accommodationType 'POD' is outside the OSDM base AccommodationType list [SEAT, COUCHETTE, BERTH, VEHICLE, STORAGE]")).toHaveLength(1);
    expect(lines(own, 'WARNING', 'availablePlaces[1]')).toEqual([]);
    expect(lines(own, 'WARNING', 'gender-segregation')).toEqual([]);
    const night = one({ availablePlaces: [{ accommodationType: 'couchette', numericAvailability: 4, placeProperties: ['WINDOW'] }, { accommodationType: 'BERTH', numericAvailability: 2 }] });
    expect(lines(night, 'WARNING', 'Reservation part 1 has COUCHETTE/BERTH availablePlaces but none declare a gender-segregation placeProperties value (MEN/LADIES/MIXED)')).toHaveLength(1);
    const said = one({ availablePlaces: [{ accommodationType: 'COUCHETTE', numericAvailability: 4 }, { accommodationType: 'BERTH', numericAvailability: 2, placeProperties: ['QUIET', 'LADIES'] }] });
    expect(lines(said, 'WARNING', 'gender-segregation')).toEqual([]);
  });

  test('availability and private compartments: a number or null when given', () => {
    const good = one({ numericAvailability: 0, numberOfPrivateCompartments: null });
    expect(okOf(good, 'Reservation part 1 numericAvailability is a number or null - total: 0')).toEqual([true]);
    expect(okOf(good, 'Reservation part 1 numberOfPrivateCompartments is a number or null - total: null')).toEqual([true]);
    const bad = one({ numericAvailability: 'some', numberOfPrivateCompartments: '2' });
    expect(failed(bad)).toEqual(['Reservation part 1 numericAvailability is a number or null - total: some', 'Reservation part 1 numberOfPrivateCompartments is a number or null - total: 2']);
    // Given as undefined, the member is there: read, and not a number.
    expect(okOf(one({ numericAvailability: undefined }), 'numericAvailability is a number or null')).toEqual([false]);
  });

  test('fewer places than the party asked for is a WARNING naming each shortfall', () => {
    envStore = { offerPassengerSpecifications: JSON.stringify([{}, {}, {}]) };
    const short = one({ numericAvailability: 2, availablePlaces: [
      { accommodationType: 'SEAT', accommodationSubType: 'WINDOW', numericAvailability: 1 },
      { accommodationType: 'SEAT', numericAvailability: 3 },
      { numericAvailability: 0 },
      null,
    ] });
    expect(lines(short, 'WARNING', 'availability below the requested party')).toEqual([
      '[WARNING] Reservation part 1: availability below the requested party of 3 — part-level numericAvailability 2; availablePlaces[0] (SEAT/WINDOW) 1; availablePlaces[2] (?) 0. Booking this part for the whole party may be refused.',
    ]);
    expect(lines(one({ numericAvailability: 3, availablePlaces: [{ accommodationType: 'SEAT', numericAvailability: null }] }), 'WARNING', 'requested party')).toEqual([]);
    // No party known: nothing to compare with.
    envStore = {};
    expect(lines(one({ numericAvailability: 0 }), 'WARNING', 'requested party')).toEqual([]);
  });

  test('place preferences and the ancillaries the reservation names', () => {
    const good = one({ availablePlacePreferences: [{ code: 'WINDOW' }], ancillaries: [{ ancillaryGroup: { ancillaryRefs: [{ id: 'X1' }] } }, {}] }, { ancillaryOfferParts: [{ id: 'X1' }] });
    expect(okOf(good, 'Reservation part 1 availablePlacePreferences present')).toEqual([true]);
    expect(okOf(good, 'Ancillary linkage — reservation id R1')).toEqual([true]);
    const bad = one({ ancillaries: [{ ancillaryGroup: { ancillaryRefs: [{ id: 'X1' }, { id: 'X2' }] } }] }, { ancillaryOfferParts: [{ id: 'X1' }] });
    expect(named(bad, 'Ancillary linkage — reservation id R1')[0]).toMatchObject({ ok: false, message: 'ancillaryOfferParts should contain id X2' });
    expect(okOf(one({ ancillaries: [{ ancillaryGroup: { ancillaryRefs: [{ id: 'X1' }] } }] }), 'Ancillary linkage')).toEqual([false]);
  });
});

// ─── validateAncillaries ────────────────────────────────────────────────────
describe('validateAncillaries', () => {
  test('each has a type; only those an admission named are kept among the ids of the sale', () => {
    envStore = { referencedAncillaryIds: '["X2"]', admissionReservationAncillaryOfferPartsIds: '["A1","R1"]' };
    const r = run(() => offers.validateAncillaries({ ancillaryOfferParts: [{ id: 'X1', type: 'MEAL' }, { id: 'X2', type: 7 }, { id: 'X3' }] }));
    expect(r.results.map((x) => [x.name, x.ok])).toEqual([
      ['Ancillary type is defined - type: MEAL', true], ['Ancillary type is defined - type: 7', false], ['Ancillary type is defined - type: undefined', false],
    ]);
    expect(envStore.admissionReservationAncillaryOfferPartsIds).toEqual(['A1', 'R1', 'X2']);
    expect(lines(r, 'DEBUG', 'No afterSalesConditions found for ancillary id : X1')).toHaveLength(1);
  });

  test('none named: no id is added; no ancillary: one line', () => {
    const r = run(() => offers.validateAncillaries({ ancillaryOfferParts: [{ id: 'X1', type: 'MEAL' }] }));
    expect(failed(r)).toEqual([]);
    expect(envStore).not.toHaveProperty('admissionReservationAncillaryOfferPartsIds');
    const none = run(() => offers.validateAncillaries({ offerId: 'O9' }));
    expect(none.results).toEqual([]);
    expect(lines(none, 'DEBUG', 'No ancillaryOfferParts found for offer.id : O9')).toHaveLength(1);
  });
});
