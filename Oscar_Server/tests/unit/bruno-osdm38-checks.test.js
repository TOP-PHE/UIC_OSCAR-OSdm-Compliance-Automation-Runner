// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * bruno-osdm38-checks.test.js — #613: checks of the collection that disagreed
 * with the OSDM specification (3.5 and 3.8, both in the repository:
 * Bruno_Collection/json_validator/openapi3_0.json and
 * Documentation/Test_Coverage/OSDM_reference/OSDM-online-api-v3.8.0.yml).
 *
 * Each block runs the real validator on an answer the specification allows
 * and records every check (name, pass/fail) and every log line, as
 * bruno-bookings-part-pairing.test.js does. The comment of each block names
 * what the old code did with the same answer.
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
jest.mock('../../../Bruno_Collection/library-bruno/requestedInformation.js', () => ({
  processRequestedInformation: () => {},
  summariseRequestedInformation: () => '',
}));
// offers.js logs through a global validationLogger as well.
global.validationLogger = (line) => { mockLogs.push(line); };

const { OSDM_PASSENGER_TYPES, classifyExtensibleCode } = require('../../../Bruno_Collection/library-bruno/osdmEnums.js');
const offers = require('../../../Bruno_Collection/library-bruno/offers.js');
const bookings = require('../../../Bruno_Collection/library-bruno/bookings.js');
const passengers = require('../../../Bruno_Collection/library-bruno/passengers.js');
const exchanges = require('../../../Bruno_Collection/library-bruno/exchanges.js');
const refunds = require('../../../Bruno_Collection/library-bruno/refunds.js');
const auth = require('../../../Bruno_Collection/library-bruno/auth.js');

function run(fn) {
  mockResults = [];
  mockLogs = [];
  withBrunoExpect(fn);
  return { results: mockResults, logs: mockLogs };
}
const failed = (r) => r.results.filter((x) => !x.ok);
const named = (r, part) => r.results.filter((x) => x.name.includes(part));
const warned = (r, part) => r.logs.some((l) => l.startsWith('[WARNING]') && l.includes(part));

beforeEach(() => { envStore = {}; });

// ─── F4 PassengerType: extensible list, both spellings ──────────────────────
describe('F4 PassengerType', () => {
  test('both spellings of the two renamed values are listed (3.5 and 3.8)', () => {
    for (const v of ['ACCOMP_DOG', 'COMPANION_DOG', 'MOTOCYCLE', 'MOTORCYCLE']) {
      expect(OSDM_PASSENGER_TYPES).toContain(v);
    }
  });

  test('classifyExtensibleCode: text required, listed or not', () => {
    expect(classifyExtensibleCode('ADULT', OSDM_PASSENGER_TYPES)).toEqual({ ok: true, known: true });
    expect(classifyExtensibleCode('A', OSDM_PASSENGER_TYPES)).toEqual({ ok: true, known: false });
    expect(classifyExtensibleCode('', OSDM_PASSENGER_TYPES)).toEqual({ ok: false, known: false });
    expect(classifyExtensibleCode(undefined, OSDM_PASSENGER_TYPES)).toEqual({ ok: false, known: false });
    expect(classifyExtensibleCode(3, OSDM_PASSENGER_TYPES)).toEqual({ ok: false, known: false });
  });

  // Old code: `oneOf([... 'COMPANION_DOG' ... 'MOTORCYCLE' ...])` → ACCOMP_DOG and 'A' failed.
  test('POST /offers passengers: the 3.8 value passes, a provider code passes with a WARNING, a missing type fails', () => {
    const r = run(() => offers.validatePassengers({
      anonymousPassengerSpecifications: [
        { externalRef: 'P1', type: 'ACCOMP_DOG' },
        { externalRef: 'P2', type: 'A' },
        { externalRef: 'P3' },
      ],
    }));
    const typeChecks = named(r, 'type is a non-empty PassengerType code');
    expect(typeChecks.map((x) => x.ok)).toEqual([true, true, false]);
    expect(warned(r, "Passenger 2 type 'A'")).toBe(true);
    expect(warned(r, "'ACCOMP_DOG'")).toBe(false);
  });

  // Old code: `appliedPassengerTypes[].type` oneOf the closed list → 'C' failed.
  test('appliedPassengerTypes: a provider code is a WARNING, not a failure', () => {
    envStore.admissionReservationAncillaryOfferPartsIds = '[]';
    const r = run(() => offers.validateAdmissions({
      offerSummary: { overallFlexibility: 'FULL_FLEXIBLE' },
      admissionOfferParts: [{
        id: 'adm-1', validFrom: '2030-01-01T08:00:00Z', price: { amount: 100, currency: 'EUR', scale: 2 },
        appliedPassengerTypes: [{ passengerRef: 'P1', type: 'C' }, { passengerRef: 'P2', type: 'MOTOCYCLE' }],
      }],
    }));
    const checks = named(r, 'appliedPassengerTypes[');
    expect(checks.length).toBe(2);
    expect(checks.every((x) => x.ok)).toBe(true);
    expect(warned(r, "appliedPassengerTypes[0].type 'C'")).toBe(true);
  });

  // Old code: `expect(OSDM_PASSENGER_TYPES).to.include(type)` → 'Y' failed.
  test('PATCH passenger answer: a provider code passes with a WARNING, a missing type is not checked', () => {
    envStore.offerPassengerNumber = '1';
    envStore.passengerAdditionalData = JSON.stringify([{ firstName: 'A', lastName: 'B' }]);
    const answer = (type) => ({ passenger: { id: 'p1', type, detail: { firstName: 'A', lastName: 'B' } } });
    const r = run(() => passengers.patchMultiPassengerResponse(answer('Y'), 0));
    const check = named(r, 'Passenger 0 - type is a non-empty PassengerType code');
    expect(check.length).toBe(1);
    expect(check[0].ok).toBe(true);
    expect(warned(r, "'Y'")).toBe(true);
    expect(named(run(() => passengers.patchMultiPassengerResponse(answer(undefined), 0)), 'PassengerType')).toEqual([]);
  });
});

// ─── F3 fulfillment statuses ────────────────────────────────────────────────
describe('F3 fulfillment statuses', () => {
  // Old code: allowed list UNISSUED/ISSUED/… → every 3.8 value failed.
  test.each(['PENDING', 'CREATED', 'COMPLETE'])('booking.fulfillmentStatus %s passes without WARNING', (v) => {
    const r = run(() => bookings.checkFulfillmentSummaryStatus({ fulfillmentStatus: v }));
    expect(failed(r)).toEqual([]);
    expect(r.logs.some((l) => l.startsWith('[WARNING]'))).toBe(false);
  });

  test('booking.fulfillmentStatus outside the list is a WARNING, not a failure', () => {
    const r = run(() => bookings.checkFulfillmentSummaryStatus({ fulfillmentStatus: 'ISSUED' }));
    expect(failed(r)).toEqual([]);
    expect(warned(r, "'ISSUED'")).toBe(true);
  });

  function fulfillment(status, extra = {}) {
    return { id: 'F1', status, createdOn: '2026-01-01T10:00:00Z', bookingParts: [{ id: 'bp-1' }], ...extra };
  }
  const statusCheck = (r) => named(r, 'is a valid OSDM FulfillmentStatus')[0];

  // Old code: CHECKEDIN missing from the list → failed.
  test('CHECKEDIN is a valid FulfillmentStatus', () => {
    envStore.admissionReservationAncillaryBookingPartsIds = JSON.stringify(['bp-1']);
    const r = run(() => bookings.validateFulfillments([fulfillment('CHECKEDIN')], 0, ['CHECKEDIN']));
    expect(statusCheck(r).ok).toBe(true);
  });

  // Old code: USED, PARTIALLY_USED and RESERVED were accepted.
  test.each(['USED', 'PARTIALLY_USED', 'RESERVED'])('%s is not an OSDM FulfillmentStatus', (v) => {
    envStore.admissionReservationAncillaryBookingPartsIds = JSON.stringify(['bp-1']);
    const r = run(() => bookings.validateFulfillments([fulfillment(v)], 0, [v]));
    expect(statusCheck(r).ok).toBe(false);
  });

  // ─── F8 bookingParts optional in the schema ───────────────────────────────
  // Old code: the check title called fulfillment.bookingParts.map(...) → TypeError, step aborted.
  test('F8: a fulfillment without bookingParts fails one check instead of aborting', () => {
    envStore.admissionReservationAncillaryBookingPartsIds = JSON.stringify(['bp-1']);
    let r;
    expect(() => { r = run(() => bookings.validateFulfillments([fulfillment('FULFILLED', { bookingParts: undefined })], 0, ['FULFILLED'])); }).not.toThrow();
    const check = named(r, 'bookingParts.id exist')[0];
    expect(check.ok).toBe(false);
    expect(check.name).toContain('(no bookingParts)');
  });
});

// ─── F10 warnings as a WarningCollection ────────────────────────────────────
describe('F10 envelope warnings', () => {
  const w = { code: 'urn:uic:problem:X', title: 'Something to know' };

  test('a WarningCollection object is read', () => {
    expect(offers.envelopeWarnings({ warnings: { warnings: [w] } })).toEqual([w]);
  });

  test('a bare array is still read, with a WARNING on its shape', () => {
    const logs = [];
    expect(offers.envelopeWarnings({ warnings: [w] }, (l) => logs.push(l))).toEqual([w]);
    expect(logs.some((l) => l.startsWith('[WARNING]') && l.includes('WarningCollection'))).toBe(true);
  });

  test('absent, null or malformed: no warning', () => {
    expect(offers.envelopeWarnings({})).toEqual([]);
    expect(offers.envelopeWarnings({ warnings: null })).toEqual([]);
    expect(offers.envelopeWarnings({ warnings: {} })).toEqual([]);
  });

  // Old code: Array.isArray(jsonData.warnings) → the conformant object was never logged.
  test('checkWarningsAndProblems logs the warnings of a WarningCollection', () => {
    const r = run(() => offers.checkWarningsAndProblems({ warnings: { warnings: [w] } }));
    expect(r.logs.some((l) => l.includes('Response envelope warning 1/1') && l.includes('Something to know'))).toBe(true);
  });
});

// ─── F11 optional members ───────────────────────────────────────────────────
describe('F11 optional members', () => {
  // Old code: 'Price fields exist (currency, scale)' failed without scale.
  test('minimalPrice without scale passes, with an INFO line', () => {
    const r = run(() => offers.validateOfferSummary({
      offerSummary: { minimalPrice: { amount: 1000, currency: 'EUR' }, overallFlexibility: 'FULL_FLEXIBLE', overallTravelClass: 'SECOND' },
    }));
    expect(named(r, 'Price fields exist')[0].ok).toBe(true);
    expect(r.logs.some((l) => l.startsWith('[INFO]') && l.includes('scale'))).toBe(true);
  });

  test('minimalPrice without currency still fails', () => {
    const r = run(() => offers.validateOfferSummary({
      offerSummary: { minimalPrice: { amount: 1000 }, overallFlexibility: 'FULL_FLEXIBLE' },
    }));
    expect(named(r, 'Price fields exist')[0].ok).toBe(false);
  });

  // Old code: 'direction is a known value' failed when absent.
  test('a trip without direction is not checked; a wrong direction still fails', () => {
    const trip = (direction) => ({ id: 'T1', startTime: '2030-01-01T08:00:00Z', endTime: '2030-01-01T10:00:00Z', direction, legs: [] });
    const absent = run(() => offers.validateTripsAndLegs({ trips: [trip(undefined)] }));
    expect(named(absent, 'direction')).toEqual([]);
    const wrong = run(() => offers.validateTripsAndLegs({ trips: [trip('SIDEWAYS')] }));
    expect(named(wrong, 'direction')[0].ok).toBe(false);
  });

  // Old code: minimalPrice >= sum of admissions + reservations + referenced ancillaries.
  test('an optional reservation priced above minimalPrice no longer fails the offer', () => {
    const r = run(() => offers.validateOfferParts({
      offerSummary: { minimalPrice: { amount: 5000, currency: 'EUR', scale: 2 } },
      admissionOfferParts: [{ id: 'adm-1', price: { amount: 5000, currency: 'EUR', scale: 2 } }],
      reservationOfferParts: [{ id: 'res-1', price: { amount: 1000, currency: 'EUR', scale: 2 } }],
    }));
    const check = named(r, 'minimalPrice >= sum of admission parts')[0];
    expect(check.ok).toBe(true);
    expect(r.logs.some((l) => l.startsWith('[INFO]') && l.includes('optional'))).toBe(true);
  });

  test('a minimalPrice below the admissions still fails', () => {
    const r = run(() => offers.validateOfferParts({
      offerSummary: { minimalPrice: { amount: 4000, currency: 'EUR', scale: 2 } },
      admissionOfferParts: [{ id: 'adm-1', price: { amount: 5000, currency: 'EUR', scale: 2 } }],
    }));
    expect(named(r, 'minimalPrice >= sum of admission parts')[0].ok).toBe(false);
  });

  // Old code: 'validUntil is in the future' ran on new Date(undefined) and failed.
  test('an admission without validUntil is not checked; a past one still fails', () => {
    envStore.admissionReservationAncillaryOfferPartsIds = '[]';
    const part = (validUntil) => ({
      offerSummary: { overallFlexibility: 'FULL_FLEXIBLE' },
      admissionOfferParts: [{ id: 'adm-1', validFrom: '2026-01-01T08:00:00Z', validUntil, price: { amount: 1, currency: 'EUR', scale: 2 } }],
    });
    expect(named(run(() => offers.validateAdmissions(part(undefined))), 'validUntil is in the future')).toEqual([]);
    expect(named(run(() => offers.validateAdmissions(part('2001-01-01T00:00:00Z'))), 'validUntil is in the future')[0].ok).toBe(false);
  });
});

// ─── F12 exchange offer required members ────────────────────────────────────
describe('F12 exchange offer', () => {
  const price = { amount: 100, currency: 'EUR', scale: 2 };
  const offer = (extra = {}) => ({
    offerId: 'X1', createdOn: '2026-01-01T10:00:00Z', preBookableUntil: '2099-01-01T10:00:00Z',
    passengerRefs: ['P1'], fulfillments: [{ id: 'F1' }], admissionOfferParts: [{ id: 'a' }],
    exchangeFee: price, exchangePrice: price, ...extra,
  });
  const requiredCheck = (r) => named(r, 'has required properties')[0];

  // Old code: offerSummary (optional) was required → this offer failed.
  test('an exchange offer without offerSummary passes the required-members check', () => {
    const r = run(() => exchanges.validateExchangeOfferResponse(offer(), 0, ['FULFILLED']));
    expect(requiredCheck(r).ok).toBe(true);
  });

  // Old code: createdOn, passengerRefs and fulfillments were not checked → passed.
  test.each(['createdOn', 'passengerRefs', 'fulfillments'])('an exchange offer without %s fails', (member) => {
    const r = run(() => exchanges.validateExchangeOfferResponse(offer({ [member]: undefined }), 0, ['FULFILLED']));
    expect(requiredCheck(r).ok).toBe(false);
  });

  // Old code: an absent preBookableUntil was skipped.
  test('an exchange offer without preBookableUntil fails', () => {
    const r = run(() => exchanges.validateExchangeOfferResponse(offer({ preBookableUntil: undefined }), 0, ['FULFILLED']));
    expect(named(r, 'preBookableUntil')[0].ok).toBe(false);
  });
});

// ─── F2 / F5 / F6 refund path ───────────────────────────────────────────────
describe('F2, F5, F6 refund path', () => {
  const price = (amount) => ({ amount, currency: 'EUR', scale: 2 });
  const refundOffer = (status, ids, refundable = 900, fee = 100, extra = {}) => ({
    id: 'RO1', status, createdOn: '2026-01-01T10:00:00Z', validFrom: '2026-01-01T10:00:00Z', validUntil: '2099-01-01T10:00:00Z',
    refundableAmount: price(refundable), refundFee: price(fee),
    fulfillments: ids.map((id) => ({ id, status: status === 'CONFIRMED' ? 'REFUNDED' : 'FULFILLED', bookingParts: [{ id: `bp-${id}` }] })),
    ...extra,
  });

  // Old code: the PROPOSED amounts were stored only when the *fulfillment*
  // status contained PROPOSED, which never happens — no comparison existed.
  test('F5: a refund offer confirmed at its proposed amounts passes; a changed amount fails', () => {
    run(() => refunds.postPatchRefundOfferResponse({ refundOffers: [refundOffer('PROPOSED', ['F1'])] }, ['PROPOSED'], ['FULFILLED']));
    const same = run(() => refunds.postPatchRefundOfferResponse({ refundOffer: refundOffer('CONFIRMED', ['F1']) }, ['CONFIRMED'], ['REFUNDED']));
    expect(named(same, 'confirmed with the amounts it was proposed at')[0].ok).toBe(true);

    envStore = {};
    run(() => refunds.postPatchRefundOfferResponse({ refundOffers: [refundOffer('PROPOSED', ['F1'])] }, ['PROPOSED'], ['FULFILLED']));
    const changed = run(() => refunds.postPatchRefundOfferResponse({ refundOffer: refundOffer('CONFIRMED', ['F1'], 800, 200) }, ['CONFIRMED'], ['REFUNDED']));
    expect(named(changed, 'confirmed with the amounts it was proposed at')[0].ok).toBe(false);
  });

  // Old code: isRefundConfirmed was set only by a function no request calls.
  test('F6: a confirmed refund offer sets isRefundConfirmed and records its fulfillments', () => {
    const answer = { refundOffer: refundOffer('CONFIRMED', ['F2']) };
    run(() => refunds.postPatchRefundOfferResponse(answer, ['CONFIRMED'], ['REFUNDED']));
    expect(envStore.isRefundConfirmed).toBe('true');
    expect(JSON.parse(envStore.__refundedFulfillmentIds)).toEqual(['F2']);
    // #1045: the single refundOffer is read as a list without being written
    // into the answer, which the report keeps as the provider sent it.
    expect(Object.keys(answer)).toEqual(['refundOffer']);
  });

  // Old code: the breakdown was read as refundOfferBreakDown and required a
  // fulfillmentId, which RefundOfferBreakdownItem does not have.
  test('F5: the spec member refundOfferBreakdown is checked, without fulfillmentId', () => {
    const ro = refundOffer('PROPOSED', ['F1'], 900, 100, {
      refundOfferBreakdown: [{ refundFee: price(100), refundableAmount: price(900), bookingParts: [{ id: 'bp-F1' }] }],
    });
    const r = run(() => refunds.validateRefundOfferResponse(ro, 0, ['PROPOSED'], ['FULFILLED']));
    const check = named(r, 'breakdown[0] is valid');
    expect(check.length).toBe(1);
    expect(check[0].ok).toBe(true);
  });

  test('F5: the misspelt member is still read, with a WARNING', () => {
    const ro = refundOffer('PROPOSED', ['F1'], 900, 100, {
      refundOfferBreakDown: [{ refundFee: price(100), refundableAmount: price(900), bookingParts: [{ id: 'bp-F1' }] }],
    });
    const r = run(() => refunds.validateRefundOfferResponse(ro, 0, ['PROPOSED'], ['FULFILLED']));
    expect(named(r, 'breakdown[0] is valid')[0].ok).toBe(true);
    expect(warned(r, "'refundOfferBreakDown'")).toBe(true);
  });

  test('F2: refundScope — one fulfillment of two is scoped, all of them is not', () => {
    envStore.__bookingFulfillmentIds = JSON.stringify(['F1', 'F2']);
    expect(refunds.refundScope(refundOffer('PROPOSED', ['F1'])).scoped).toBe(true);
    expect(refunds.refundScope(refundOffer('PROPOSED', ['F1', 'F2'])).scoped).toBe(false);
  });

  // Old code: step 14 expected every fulfillment and every part REFUNDED.
  const booking = (s1, s2, p1, p2) => ({
    fulfillments: [
      { id: 'F1', status: s1, bookingParts: [{ id: 'bp-1' }] },
      { id: 'F2', status: s2, bookingParts: [{ id: 'bp-2' }] },
    ],
    bookedOffers: [{ admissions: [{ id: 'bp-1', status: p1 }, { id: 'bp-2', status: p2 }] }],
  });

  test('F2: after refunding F1 only, F1 and its part are REFUNDED and F2 is untouched', () => {
    envStore.__refundedFulfillmentIds = JSON.stringify(['F1']);
    const b = booking('REFUNDED', 'FULFILLED', 'REFUNDED', 'FULFILLED');
    expect(refunds.isScopedRefundOnBooking(b)).toBe(true);
    const r = run(() => refunds.checkRefundScopeOnBooking(b));
    expect(r.results.length).toBe(4);
    expect(failed(r)).toEqual([]);
  });

  test('F2: a fulfillment or part refunded although left out fails', () => {
    envStore.__refundedFulfillmentIds = JSON.stringify(['F1']);
    const r = run(() => refunds.checkRefundScopeOnBooking(booking('REFUNDED', 'REFUNDED', 'REFUNDED', 'REFUNDED')));
    expect(failed(r).map((x) => x.name)).toEqual([
      expect.stringContaining('Fulfillment F2 is not REFUNDED'),
      expect.stringContaining('Booked admission bp-2 is not REFUNDED'),
    ]);
  });

  test('F2: the refunded fulfillment still FULFILLED fails', () => {
    envStore.__refundedFulfillmentIds = JSON.stringify(['F1']);
    const r = run(() => refunds.checkRefundScopeOnBooking(booking('FULFILLED', 'FULFILLED', 'FULFILLED', 'FULFILLED')));
    expect(failed(r).length).toBe(2);
  });

  test('F2: a full refund is not scoped', () => {
    envStore.__refundedFulfillmentIds = JSON.stringify(['F1', 'F2']);
    expect(refunds.isScopedRefundOnBooking(booking('REFUNDED', 'REFUNDED', 'REFUNDED', 'REFUNDED'))).toBe(false);
  });
});

// ─── F7 provisionalPrice ────────────────────────────────────────────────────
describe('F7 provisionalPrice', () => {
  const price = (amount, extra = {}) => ({ amount, currency: 'EUR', scale: 2, ...extra });
  const booking = (...amounts) => ({ bookedOffers: [{ admissions: amounts.map((a, i) => ({ id: `b${i}`, status: 'PREBOOKED', price: price(a) })) }] });
  const check = (r) => named(r, "provisionalPrice is not below the offer's minimalPrice")[0];

  // Old code: provisionalPrice had to EQUAL minimalPrice → an added reservation failed.
  test('a booking with an added reservation (above minimalPrice) passes', () => {
    const r = run(() => bookings.checkProvisionalPrice(price(6000), price(5000), booking(5000, 1000)));
    expect(check(r).ok).toBe(true);
    expect(r.logs.some((l) => l.startsWith('[WARNING]'))).toBe(false);
  });

  test('below minimalPrice, or in another currency, fails', () => {
    expect(check(run(() => bookings.checkProvisionalPrice(price(4000), price(5000), booking(4000)))).ok).toBe(false);
    expect(check(run(() => bookings.checkProvisionalPrice({ amount: 5000, currency: 'CHF', scale: 2 }, price(5000), booking(5000)))).ok).toBe(false);
  });

  // #991: it was a WARNING ("fees would explain it"), so SIM_WRONG_BOOKING_PRICE
  // failed nothing. Fees and fares are parts with a price: they are summed.
  const sumCheck = (r) => named(r, 'provisionalPrice is the sum of the pre-booked parts')[0];
  test('a provisionalPrice that differs from the pre-booked parts fails (#991)', () => {
    const r = run(() => bookings.checkProvisionalPrice(price(5001), price(5000), booking(5000)));
    expect(check(r).ok).toBe(true);
    expect(sumCheck(r).ok).toBe(false);
    expect(sumCheck(run(() => bookings.checkProvisionalPrice(price(6000), price(5000), booking(5000, 1000)))).ok).toBe(true);
  });

  test('fees and fares are parts of the sum; a part not PREBOOKED is not (#991)', () => {
    const withFee = { bookedOffers: [{
      admissions: [{ id: 'a', status: 'PREBOOKED', price: price(5000) }, { id: 'c', status: 'CONFIRMED', price: price(900) }],
      fees: [{ id: 'f', status: 'PREBOOKED', price: price(250) }],
      fares: [{ id: 'r', status: 'PREBOOKED', price: price(100) }],
    }] };
    expect(sumCheck(run(() => bookings.checkProvisionalPrice(price(5350), price(5000), withFee))).ok).toBe(true);
    expect(sumCheck(run(() => bookings.checkProvisionalPrice(price(5000), price(5000), withFee))).ok).toBe(false);
    expect(bookings.prebookedSum(withFee, 'EUR')).toEqual({ amount: 5350, count: 3 });
  });

  test('a part without a price in that currency, or no part, asserts nothing (#991)', () => {
    const odd = { bookedOffers: [{ admissions: [{ id: 'a', status: 'PREBOOKED', price: price(5000) }, { id: 'b', status: 'PREBOOKED' }] }] };
    expect(sumCheck(run(() => bookings.checkProvisionalPrice(price(1), price(1), odd)))).toBeUndefined();
    const chf = { bookedOffers: [{ admissions: [{ id: 'a', status: 'PREBOOKED', price: price(5000, { currency: 'CHF' }) }] }] };
    expect(bookings.prebookedSum(chf, 'EUR')).toBeNull();
    expect(bookings.prebookedSum({ bookedOffers: [] }, 'EUR')).toBeNull();
    expect(bookings.prebookedSum(null, 'EUR')).toBeNull();
  });

  // Old code: `${prov.amount}` in the title and `selectedOffer.offerSummary.minimalPrice`
  // threw a TypeError outside any check.
  test('missing provisionalPrice or minimalPrice never throws', () => {
    expect(() => run(() => bookings.checkProvisionalPrice(undefined, price(5000), booking(5000)))).not.toThrow();
    expect(check(run(() => bookings.checkProvisionalPrice(undefined, price(5000), booking(5000)))).ok).toBe(false);
    expect(check(run(() => bookings.checkProvisionalPrice(price(5000), undefined, booking(5000)))).ok).toBe(true);
  });
});

// ─── F9 a 403 on an optional read-only request ─────────────────────────────
describe('F9 auth guard', () => {
  let stopped;
  beforeEach(() => {
    stopped = false;
    global.bru.runner = { stopExecution: () => { stopped = true; } };
    envStore.stepFailurePolicy = 'HARD_STOP';
  });
  const res = (status) => ({ getStatus: () => status });

  // Old code: only /versions was exempt → a 403 on /zones stopped the run.
  test('a 403 on a reference-data GET does not stop the run', () => {
    let stoppedRun;
    const r = run(() => { stoppedRun = auth.checkAuthRejection(res(403), '07. GET Zones', 'https://x/zones'); });
    expect(stoppedRun).toBe(false);
    expect(stopped).toBe(false);
    expect(failed(r)).toEqual([]);
  });

  test('a 401 on the same GET still stops the run', () => {
    run(() => auth.checkAuthRejection(res(401), '07. GET Zones', 'https://x/zones'));
    expect(stopped).toBe(true);
  });

  test('a 403 on a business request still stops the run', () => {
    run(() => auth.checkAuthRejection(res(403), '02. POST Create Booking', 'https://x/bookings'));
    expect(stopped).toBe(true);
  });

  // #1624: with no token sent, the key is what the provider refused.
  test('with no access token, the refusal names the subscription key; with one, the token', () => {
    delete envStore.access_token;
    run(() => auth.checkAuthRejection(res(401), '02. POST Create Booking', 'https://x/bookings'));
    expect(mockLogs.join('\n')).toMatch(/your subscription key \(Ocp-Apim-Subscription-Key\) is most likely missing, invalid or inactive/);
    expect(mockLogs.join('\n')).not.toMatch(/bearer token/);
    envStore.access_token = 'tok-1';
    run(() => auth.checkAuthRejection(res(401), '02. POST Create Booking', 'https://x/bookings'));
    expect(mockLogs.join('\n')).toMatch(/Your access \/ bearer token is most likely invalid or expired/);
    delete envStore.access_token;
  });

  test('the optional requests are named exactly', () => {
    expect(auth.isOptionalReadProbe('04. GET Passenger')).toBe(true);
    expect(auth.isOptionalReadProbe('11. GET Refund Offer')).toBe(true);
    expect(auth.isOptionalReadProbe('02. POST Create Booking')).toBe(false);
    expect(auth.isOptionalReadProbe('07. GET Booking after Fulfillments')).toBe(false);
  });
});

// ─── First run against a real provider (#644) ───────────────────────────────
describe('#644: what a confirmed booking and a fulfillment are held to', () => {
  const fulfillmentAt = (ms) => ({ id: 'F1', status: 'FULFILLED', createdOn: new Date(Date.now() + ms).toISOString(), bookingParts: [{ id: 'bp-1' }] });
  const createdOnCheck = (ms) => {
    envStore.admissionReservationAncillaryBookingPartsIds = JSON.stringify(['bp-1']);
    return named(run(() => bookings.validateFulfillments([fulfillmentAt(ms)], 0, ['FULFILLED'])), 'createdOn is a valid datetime')[0];
  };

  // Old code: 24 ms ahead of OSCAR's clock failed.
  test('a createdOn a little ahead of OSCAR\'s clock passes; ten minutes ahead fails', () => {
    expect(createdOnCheck(24).ok).toBe(true);
    expect(createdOnCheck(60000).ok).toBe(true);
    expect(createdOnCheck(600000).ok).toBe(false);
  });

  const booking = (deadline) => ({ booking: { id: 'B1', bookedOffers: [{ offerId: 'O1', admissions: [{ id: 'bp-1', status: 'CONFIRMED', confirmableUntil: deadline }] }] } });
  const deadlineChecks = (stage, deadline) => {
    const r = run(() => { try { bookings.postCreateBookingResponse({ offerId: "O1", createdOn: new Date().toISOString(), admissionOfferParts: [], offerSummary: { minimalPrice: { amount: 0, currency: "CZK" } } }, booking(deadline), stage, ["FULFILLED"]); } catch { /* the rest of this small fixture is not what is checked here */ } });
    return { checks: named(r, 'confirmation deadline'), r };
  };

  // Old code: a confirmed booking whose confirmableUntil is 0001-01-01 failed.
  test('after the confirmation the deadline is not checked; before it, a past one fails', () => {
    const after = deadlineChecks(['CONFIRMED'], '0001-01-01T00:00:00+00:00');
    expect(after.checks).toEqual([]);
    expect(after.r.logs.some((l) => l.startsWith('[INFO] Booking already confirmed'))).toBe(true);
    const before = deadlineChecks(['PREBOOKED'], '0001-01-01T00:00:00+00:00');
    expect(before.checks.map((c) => c.ok)).toEqual([false]);
  });
});

// ─── #650: optional members a real provider left out ────────────────────────
describe('#650: optional members are not failures', () => {
  const price = (amount, scale) => (scale === undefined ? { amount, currency: 'CZK' } : { amount, currency: 'CZK', scale });
  const conditions = [
    { condition: 'REFUND', validFrom: '2026-10-11T18:25:31Z', validUntil: '2026-10-21T07:12:00Z', afterSaleFee: price(0, 2) },
    { condition: 'REFUND', validFrom: '2026-10-11T18:25:31Z', validUntil: '2026-10-21T07:22:00Z', afterSaleFee: price(0, 2) },
  ];
  const offerPart = { id: 'OP1', passengerRefs: ['PAX1'], price: price(30500, 2), refundable: 'YES', exchangeable: 'NO', afterSalesConditions: conditions };
  const bookedPart = (extra) => ({ id: 'BP1', status: 'PREBOOKED', passengerIds: ['P1'], price: price(30500, 2), refundable: 'YES', exchangeable: 'NO', ...extra });

  // Old code: one failure per part, "afterSalesConditions missing or empty in booking".
  test('a booked part with no afterSaleConditions: a warning, no failure', () => {
    envStore.admissionReservationAncillaryBookingPartsIds = '[]';
    const r = run(() => bookings.validateBookedOfferParts([offerPart], [bookedPart({ afterSaleConditions: [] })], 'admission', 'PREBOOKED'));
    expect(named(r, 'afterSalesConditions')).toEqual([]);
    expect(warned(r, 'afterSaleConditions not given in the booking')).toBe(true);
  });

  test('a booked part that gives them still has them compared', () => {
    envStore.admissionReservationAncillaryBookingPartsIds = '[]';
    const r = run(() => bookings.validateBookedOfferParts([offerPart], [bookedPart({ afterSaleConditions: conditions })], 'admission', 'PREBOOKED'));
    expect(named(r, 'afterSalesConditions exist in both offer and booking')[0].ok).toBe(true);
  });

  // Old code: "scale=MISSING(got undefined)" in the title and a failure.
  test('a refund offer price without scale reads as scale 2 (title)', () => {
    const ro = {
      id: 'RO1', status: 'PROPOSED', createdOn: '2026-01-01T10:00:00Z', validFrom: '2026-01-01T10:00:00Z', validUntil: '2099-01-01T10:00:00Z',
      refundableAmount: price(0), refundFee: price(0),
      fulfillments: [{ id: 'F1', status: 'FULFILLED', bookingParts: [{ id: 'bp-F1' }] }],
    };
    const r = run(() => refunds.validateRefundOfferResponse(ro, 0, ['PROPOSED'], ['FULFILLED']));
    expect(named(r, 'refundableAmount Price structure is well-formed — amount=0, currency=CZK, scale=2 (default)')[0].ok).toBe(true);
    expect(named(r, 'MISSING')).toEqual([]);
  });

  test('expectScale: absent and null pass, another type fails', () => {
    const { expectScale } = jest.requireActual('../../../Bruno_Collection/library-bruno/testCapture.js');
    const throws = (value) => withBrunoExpect(() => {
      try { expectScale(value, 'x'); return false; } catch { return true; }
    });
    expect([undefined, null, 2, '2'].map(throws)).toEqual([false, false, false, true]);
  });

  test('the booking price needs currency and amount, not scale', () => {
    const offer = { offerId: 'O1', createdOn: new Date().toISOString(), admissionOfferParts: [], offerSummary: { minimalPrice: price(100) } };
    const booking = { booking: { id: 'B1', provisionalPrice: price(100), confirmationTimeLimit: '2099-01-01T00:00:00Z', bookedOffers: [{ offerId: 'BO1', admissions: [] }] } };
    const r = run(() => { try { bookings.postCreateBookingResponse(offer, booking, ['PREBOOKED'], ['CONFIRMED']); } catch { /* the rest of this small fixture is not what is checked here */ } });
    expect(named(r, 'Price fields exist (currency, amount) in provisionalPrice')[0].ok).toBe(true);
  });

  // Old code: FAIL "Per the least-flexible-part rule (#223) …".
  test('overallFlexibility of one of the products passes; a value no product has is a warning', () => {
    const offer = (overall) => ({
      offerSummary: { minimalPrice: price(100, 2), overallFlexibility: overall },
      products: [{ id: 'P1', flexibility: 'FULL_FLEXIBLE' }, { id: 'P2', flexibility: 'NON_FLEXIBLE' }],
      admissionOfferParts: [{ id: 'adm-1', price: price(100, 2) }],
    });
    const full = run(() => offers.validateOfferParts(offer('FULL_FLEXIBLE')));
    expect(named(full, 'overallFlexibility consistency')[0].ok).toBe(true);
    expect(full.logs.some((l) => l.startsWith('[INFO]') && l.includes('best represents'))).toBe(true);
    const semi = run(() => offers.validateOfferParts(offer('SEMI_FLEXIBLE')));
    expect(named(semi, 'overallFlexibility consistency')).toEqual([]);
    expect(warned(semi, 'which none of the offer')).toBe(true);
  });
});

// ─── #652: a new offer in the same scenario takes its own reservation ───────
describe('#652: the reservation of a previous offer is not kept', () => {
  const offer = (resId, tripId) => ({
    offerId: `O-${resId}`,
    tripCoverage: { coveredTripId: tripId, coveredLegIds: [`${tripId}-L1`] },
    reservationOfferParts: [{ id: resId, availablePlaces: [{ accommodationType: 'SEAT', tripLegCoverage: { tripId, legId: `${tripId}-L1` } }] }],
  });
  test('after the expired-offer probe, the second offer gives reservationId and tripLegCoverage', () => {
    envStore = { accommodationSelection: 'SEAT', salesFlow_placeSelection: 'true' };
    run(() => offers.handleAccommodationAndPlaceSelection(offer('R-first', 'T-first')));
    expect(envStore.reservationId).toBe('R-first');
    run(() => offers.handleAccommodationAndPlaceSelection(offer('R-second', 'T-second')));
    expect(envStore.reservationId).toBe('R-second');
    expect(JSON.parse(envStore.tripLegCoverage)[0].tripId).toBe('T-second');
  });
  test('a reservation of the same offer is kept', () => {
    envStore = { accommodationSelection: 'SEAT', salesFlow_placeSelection: 'true', reservationId: 'R-first' };
    run(() => offers.handleAccommodationAndPlaceSelection(offer('R-first', 'T-first')));
    expect(envStore.reservationId).toBe('R-first');
    expect(envStore.tripLegCoverage).toBeUndefined();
  });
});

// ─── #661: confirmedPrice after a full refund or an exchange ────────────────
describe('#661: confirmedPrice absent after the after-sales operation is a warning', () => {
  const offer = { offerId: 'O1', createdOn: new Date().toISOString(), admissionOfferParts: [], offerSummary: { minimalPrice: { amount: 0, currency: 'CZK' } } };
  const booking = (extra) => ({ booking: { id: 'B1', bookedOffers: [{ offerId: 'BO1', admissions: [] }], ...extra } });
  const priceChecks = (stage, extra) => {
    const r = run(() => { try { bookings.postCreateBookingResponse(offer, booking(extra), stage, ['REFUNDED']); } catch { /* the rest of this small fixture is not what is checked here */ } });
    return { checks: [...named(r, 'confirmedPrice structure exists'), ...named(r, 'in confirmedPrice')], r };
  };

  // Old code: two failures at REFUNDED.
  test('absent at REFUNDED or EXCHANGED: no check, a warning', () => {
    for (const stage of [['REFUNDED'], ['EXCHANGED']]) {
      const { checks, r } = priceChecks(stage, {});
      expect(checks).toEqual([]);
      expect(warned(r, 'confirmedPrice absent at booking stage')).toBe(true);
    }
  });

  test('absent once confirmed: still two failures', () => {
    expect(priceChecks(['FULFILLED', 'CONFIRMED'], {}).checks.map((c) => c.ok)).toEqual([false, false]);
  });

  test('present at REFUNDED: checked as before', () => {
    expect(priceChecks(['REFUNDED'], { confirmedPrice: { amount: 0, currency: 'CZK' } }).checks.map((c) => c.ok)).toEqual([true, true]);
  });
});
