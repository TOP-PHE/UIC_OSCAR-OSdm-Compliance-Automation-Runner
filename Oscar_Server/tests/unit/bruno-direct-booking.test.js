// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * bruno-direct-booking.test.js — #1524: a booking made without an offer asked
 * first (OSDM proposal UnionInternationalCheminsdeFer/OSDM#1621). The
 * bookings come from the OSDM simulator's own modules (zeta, the provider
 * on OSDM's version in development): its answer passes every check, and each
 * check fails on the answer broken for it. Also: OSCAR's request check names
 * the proposal, the warning of a direct booking not declared, and the server
 * and the collection read a scenario's direct booking alike.
 */

const path = require('path');

let envStore = {};
global.bru = {
  getEnvVar: (k) => (Object.prototype.hasOwnProperty.call(envStore, k) ? envStore[k] : undefined),
  setEnvVar: (k, v) => { envStore[k] = v; },
  deleteEnvVar: (k) => { delete envStore[k]; },
  runner: { setNextRequest: () => {}, stopExecution: () => {} },
};
let recorded = [];
// Bruno's test(), recorded; Jest's own is put back after each call (bruno()).
const brunoTest = (name, fn) => { try { fn(); recorded.push({ name, ok: true }); } catch (e) { recorded.push({ name, ok: false, message: e.message }); } };
const jestTest = global.test;
function bruno(fn) {
  global.test = brunoTest;
  try { return fn(); } finally { global.test = jestTest; }
}
let mockLogs = [];
global.validationLogger = (line) => { mockLogs.push(line); };
jest.mock('../../../Bruno_Collection/library-bruno/displays.js', () => ({
  validationLogger: (line) => { mockLogs.push(line); },
  logStepStart: () => {},
}));

const D = require('../../../Bruno_Collection/library-bruno/directBooking.js');
const { checkRequestBody } = require('../../../Bruno_Collection/library-bruno/osdmRequestSchema.js');
const { withBrunoExpect } = require('../helpers/bruno-chai.js');
const server = require('../../src/utils/directBooking');
const simDirect = require('../../../OSDM_Simulator/src/osdm/directBooking');
const { buildOfferCollection, productsOf } = require('../../../OSDM_Simulator/src/osdm/offers');
const { createBooking, confirmBooking } = require('../../../OSDM_Simulator/src/osdm/bookings');
const { loadProviders } = require('../../../OSDM_Simulator/src/config');

const ROOT = path.join(__dirname, '..', '..', '..');
const zeta = loadProviders(path.join(ROOT, 'OSDM_Simulator', 'providers')).get('zeta');
const NOW = Date.parse('2026-11-02T09:00:00Z');
const stop = (stopPlaceRef) => ({ objectType: 'StopPlaceRef', stopPlaceRef });
const CATALOGUE = 'SIM-CATALOGUE-2026-12';
const WHERE = { validFrom: '2026-11-20T00:00:00+01:00', zones: [{ id: 'SIM-CITY', carrier: zeta.carrier.ref }] };
const TRIP = {
  legs: [{
    timedLeg: {
      start: { stopPlaceRef: stop('urn:uic:stn:0000006'), serviceDeparture: { timetabledTime: '2026-11-20T08:10:00+01:00' } },
      end: { stopPlaceRef: stop('urn:uic:stn:0000009'), serviceArrival: { timetabledTime: '2026-11-20T08:35:00+01:00' } },
      service: { vehicleNumbers: ['2258'], carriers: [{ ref: zeta.carrier.ref }] },
    },
  }],
};
const RIDE = { productId: 'ZETA-PRD-SIM_SINGLE_RIDE-SECOND', price: { amount: 412, currency: 'EUR', scale: 2 }, catalogueVersion: CATALOGUE };
const ALL_DAY = { productId: 'ZETA-PRD-SIM_ALL_DAY-SECOND', price: { amount: 3055, currency: 'EUR', scale: 2 }, catalogueVersion: CATALOGUE };
const PASSENGERS = [{ externalRef: '00001', type: 'PERSON', dateOfBirth: '1990-01-15', detail: { firstName: 'Alex', lastName: 'Example' } }];

// The booking the simulator makes of a specification, as POST /bookings answers it;
// #1528: already paid (Flow 1), confirmed and issued in the same call.
function booked(spec, paid) {
  const body = { offerSpecifications: [spec], passengerSpecifications: PASSENGERS };
  const store = new Map();
  const made = simDirect.offersOfSpecifications(body, zeta, NOW, { buildOfferCollection, productsOf, known: {} });
  for (const entry of made.remembered) store.set(entry.offer.offerId, entry);
  const booking = createBooking({ ...body, offers: made.selections }, (id) => store.get(id), zeta, NOW);
  if (paid) {
    booking.paymentMethods = paid;
    confirmBooking(booking, zeta, NOW);
  }
  return JSON.parse(JSON.stringify(booking));
}

// #1528: the fare of zeta's delivery for one adult on TRIP, second class full flex, as POST /offers gives it.
const FARE_DELIVERY = 'SIM-FARE-DELIVERY-2026-12';
const FARE = (() => {
  const { response } = buildOfferCollection({
    tripSpecifications: [TRIP],
    requestedSections: [{ startPlace: stop('urn:uic:stn:0000006'), endPlace: stop('urn:uic:stn:0000009') }],
    anonymousPassengerSpecifications: [{ externalRef: '00001', type: 'PERSON', dateOfBirth: '1990-01-15' }],
    offerSearchCriteria: { requestedOfferParts: ['FARE_ADMISSION'], travelClasses: ['SECOND'] },
  }, zeta, NOW);
  const fare = response.offers.flatMap((o) => o.fares || []).find((f) => /-SECOND-FULL_FLEX$/.test(simDirect.fareRefOf(f)));
  return { fareRef: simDirect.fareRefOf(fare), price: fare.prices[0] };
})();
const FARES = { fares: [FARE], catalogueVersion: FARE_DELIVERY };
const specOf = (direct, where) => D.specificationOf(direct, where, ['00001']);
const failed = (checks) => checks.filter((c) => !c.ok && c.level !== 'warn').map((c) => c.name);

beforeEach(() => { envStore = {}; recorded = []; mockLogs = []; });

describe('the direct booking a scenario asks', () => {
  test('is read when complete, else not: the server reads it the same way', () => {
    const samples = [
      RIDE, { ...RIDE, price: { amount: 412, currency: 'EUR' } }, { ...RIDE, productId: '  P  ' },
      JSON.stringify(RIDE), null, undefined, 'x', [], {}, { ...RIDE, productId: '' }, { ...RIDE, catalogueVersion: ' ' },
      { ...RIDE, catalogueVersion: 'v'.repeat(41) }, { ...RIDE, productId: 'p'.repeat(121) },
      { ...RIDE, price: { amount: 4.12, currency: 'EUR' } }, { ...RIDE, price: { amount: -1, currency: 'EUR' } },
      { ...RIDE, price: { amount: 412, currency: 'eur' } }, { ...RIDE, price: { amount: 41, currency: 'EUR', scale: 3 } },
      { ...RIDE, price: { amount: 4120, currency: 'EUR', scale: 3 } }, { ...RIDE, price: { amount: 4, currency: 'EUR', scale: 0 } },
      { ...RIDE, price: { amount: 412, currency: 'EUR', scale: 5 } }, { ...RIDE, price: null },
      // #1528: fares, and a sale already paid (Flow 1).
      FARES, { ...FARES, price: FARE.price }, { ...FARES, price: { amount: 1, currency: 'NOK' } }, { ...FARES, fares: [FARE, FARE] },
      { ...FARES, fares: [FARE, { ...FARE, price: { amount: 1, currency: 'EUR' } }] }, { ...FARES, fares: [] }, { ...FARES, fares: 'F' },
      { ...FARES, fares: Array.from({ length: 10 }, () => FARE) }, { ...FARES, fares: [{ fareRef: ' ', price: FARE.price }] },
      { ...FARES, fares: [{ fareRef: 'r'.repeat(121), price: FARE.price }] }, { ...FARES, fares: [{ ...FARE, price: null }] },
      { ...RIDE, fares: [FARE] }, { ...FARES, productId: '' },
      { ...RIDE, usedPaymentMethods: [{ type: 'CARD' }] }, { ...RIDE, usedPaymentMethods: [{ type: ' CASH ', transactionId: ' T-1 ' }] },
      { ...RIDE, usedPaymentMethods: [{ type: 'CARD', transactionId: '' }] }, { ...RIDE, usedPaymentMethods: null },
      { ...RIDE, usedPaymentMethods: [] }, { ...RIDE, usedPaymentMethods: [{}] }, { ...RIDE, usedPaymentMethods: { type: 'CARD' } },
      { ...RIDE, usedPaymentMethods: [{ type: 'X'.repeat(31) }] }, { ...RIDE, usedPaymentMethods: [{ type: 'CARD', transactionId: 'T'.repeat(61) }] },
      { ...RIDE, usedPaymentMethods: Array.from({ length: 5 }, () => ({ type: 'CARD' })) }, { ...FARES, usedPaymentMethods: [{ type: 'CASH' }] },
      // #1636: a price optional but for a sale already paid; a fare's own delivery; no price of fares' own.
      { productId: RIDE.productId, catalogueVersion: CATALOGUE }, { productId: RIDE.productId, catalogueVersion: CATALOGUE, usedPaymentMethods: [{ type: 'CARD' }] },
      { fares: [{ fareRef: FARE.fareRef }], catalogueVersion: FARE_DELIVERY }, { fares: [{ fareRef: FARE.fareRef, catalogueVersion: 'D2' }] },
      { fares: [{ fareRef: FARE.fareRef }] }, { fares: [{ fareRef: FARE.fareRef, catalogueVersion: ' ' }], catalogueVersion: FARE_DELIVERY },
      { fares: [{ fareRef: FARE.fareRef }], catalogueVersion: FARE_DELIVERY, usedPaymentMethods: [{ type: 'CASH' }] },
      { fares: [FARE, { fareRef: FARE.fareRef }], catalogueVersion: 7 },
    ];
    for (const sample of samples) {
      // The server reads the data file's object; the collection also its variable's text.
      let asStored = sample;
      try { if (typeof sample === 'string') asStored = JSON.parse(sample); } catch { asStored = sample; }
      expect([JSON.stringify(sample), D.directBookingOf(sample)]).toEqual([JSON.stringify(sample), server.directBookingOf(asStored)]);
    }
    expect(D.directBookingOf(RIDE)).toEqual(RIDE);
    expect(D.directBookingOf({ ...RIDE, price: { amount: 412, currency: 'EUR' } }).price.scale).toBe(2);
    expect(D.directBookingOf({ ...RIDE, productId: '' })).toBeNull();
  });

  test('#1528, #1636: fares name their delivery, else the scenario\'s, and have no price of their own; a price is optional but for a sale already paid', () => {
    expect(D.directBookingOf(FARES)).toEqual({ fares: [{ ...FARE, price: { ...FARE.price, scale: 2 }, catalogueVersion: FARE_DELIVERY }] });
    expect(D.directBookingOf({ ...FARES, price: FARE.price })).toBeNull();
    expect(D.directBookingOf({ fares: [{ fareRef: FARE.fareRef, catalogueVersion: 'D2' }], catalogueVersion: FARE_DELIVERY })).toEqual({ fares: [{ fareRef: FARE.fareRef, catalogueVersion: 'D2' }] });
    expect(D.directBookingOf({ fares: [{ fareRef: FARE.fareRef }] })).toBeNull();
    expect(D.directBookingOf({ productId: RIDE.productId, catalogueVersion: CATALOGUE })).toEqual({ productId: RIDE.productId, catalogueVersion: CATALOGUE });
    expect(D.directBookingOf({ productId: RIDE.productId, catalogueVersion: CATALOGUE, usedPaymentMethods: [{ type: 'CARD' }] })).toBeNull();
    expect(D.directBookingOf({ ...RIDE, fares: [FARE] })).toBeNull();
    expect(D.directBookingOf({ ...RIDE, usedPaymentMethods: [{ type: ' CASH ', transactionId: ' T-1 ' }] }).usedPaymentMethods).toEqual([{ type: 'CASH', transactionId: 'T-1' }]);
    expect(D.directBookingOf({ ...RIDE, usedPaymentMethods: [] })).toBeNull();
  });

  test('its probe is the price, the catalogue version, the product (#1539) or a fulfilment option (#1636), nothing else', () => {
    expect(['price', 'catalogueVersion', 'product', 'fulfillmentOption', 'on', true, '', null].map(D.probeOf)).toEqual(['price', 'catalogueVersion', 'product', 'fulfillmentOption', null, null, null, null]);
    expect(['price', 'catalogueVersion', 'product', 'fulfillmentOption', 'on'].map((p) => server.directBookingProbeOf({ directBookingExpectRejection: p }))).toEqual(['price', 'catalogueVersion', 'product', 'fulfillmentOption', null]);
  });

  test('the specification takes the offer request\'s trip specification or non-trip criteria, never a search or trip ids', () => {
    expect(specOf(RIDE, { nonTripSearchCriteria: WHERE })).toEqual({ productId: RIDE.productId, nonTripSearchCriteria: WHERE, passengerRefs: ['00001'], price: RIDE.price, catalogueVersion: CATALOGUE });
    expect(specOf(ALL_DAY, { tripSpecifications: [TRIP, { legs: [] }] }).tripSpecification).toEqual(TRIP);
    expect(specOf(ALL_DAY, { tripSearchCriteria: { origin: stop('urn:uic:stn:0000001') } }).error).toMatch(/cannot search for a trip/);
    expect(specOf(ALL_DAY, { tripIds: ['T1'] }).error).toMatch(/nor name one by id/);
    expect(D.specificationOf(RIDE, { nonTripSearchCriteria: WHERE }, []).error).toMatch(/no passenger/);
  });

  test('#1636: the specification sends no price when none is given, and the fulfilment options the offer request asks', () => {
    const options = [{ type: 'ETICKET', media: 'PDF_A4' }];
    const { price: _left, ...priceless } = RIDE;
    expect(specOf(priceless, { nonTripSearchCriteria: WHERE, requestedFulfillmentOptions: options })).toEqual({
      productId: RIDE.productId, nonTripSearchCriteria: WHERE, passengerRefs: ['00001'], catalogueVersion: CATALOGUE, requestedFulfillmentOptions: options });
    // Options that do not read are not sent.
    expect(specOf(RIDE, { nonTripSearchCriteria: WHERE, requestedFulfillmentOptions: [{ type: 'ETICKET' }, 'x'] })).not.toHaveProperty('requestedFulfillmentOptions');
    expect(specOf(D.directBookingOf(FARES), { tripSpecifications: [TRIP], requestedFulfillmentOptions: options }).requestedFulfillmentOptions).toEqual(options);
  });
});

describe('the booking held to its specification', () => {
  test('a metro ticket in a zone: the simulator\'s booking passes each check', () => {
    const spec = specOf(RIDE, { nonTripSearchCriteria: WHERE });
    const { checks, bookedOffer } = D.specificationChecks(spec, booked(spec));
    expect(checks.map((c) => [c.ok, c.name.replace(/^Direct booking \(OSDM proposal #1621\): /, '')])).toEqual([
      [true, 'a booked offer holds the product specified (ZETA-PRD-SIM_SINGLE_RIDE-SECOND)'],
      [true, 'the booked offer is for the passengers specified (00001)'],
      [true, 'the product is booked at the price specified (4.12 EUR), or the answer says the price changed (OFFER_PART_PRICE_CHANGE)'],
      [true, 'the booking is valid from the time specified (2026-11-20T00:00:00+01:00)'],
    ]);
    expect(bookedOffer.admissions).toHaveLength(1);
  });

  test('#1636: the prices given, against those booked, as the flow and the answer say', () => {
    const at = (cents, currency = 'EUR') => ({ cents, currency });
    const price = (amount, currency = 'EUR') => ({ amount, currency, scale: 2 });
    const product = (given, booked) => [{ label: 'P', given, booked }];
    // No price: the provider's, told.
    expect(D.priceChecks(product(undefined, at(412)), 'the product', {})).toEqual([expect.objectContaining({ level: 'info', ok: true, message: 'P 4.12 EUR' })]);
    // A pre-booking: another price passes only when the answer says it changed, with an INFO line.
    expect(D.priceChecks(product(price(402), at(412)), 'the product', {}).map((c) => c.ok)).toEqual([false]);
    const said = D.priceChecks(product(price(402), at(412)), 'the product', { said: true });
    expect(said.map((c) => [c.level, c.ok])).toEqual([[undefined, true], ['info', true]]);
    expect(said[1].message).toBe('P: booked at 4.12 EUR, given 4.02 EUR');
    expect(D.priceChecks(product(price(402), null), 'the product', { said: true }).map((c) => c.ok)).toEqual([false]);
    expect(D.priceChecks(product(price(412), at(412, 'NOK')), 'the product', {}).map((c) => c.ok)).toEqual([false]);
    // A sale already paid: the price paid, whatever the answer says.
    const paid = D.priceChecks(product(price(402), at(412)), 'the product', { paid: true, said: true });
    expect(paid.map((c) => [c.ok, c.name])).toEqual([[false, 'Direct booking already paid (OSDM proposal #1621, Flow 1): the product is booked at the price paid (4.02 EUR)']]);
    expect(D.priceChecks(product(price(412), at(412)), 'the product', { paid: true }).map((c) => c.ok)).toEqual([true]);
    // A price wrong on purpose: not booked at it, and the change said.
    expect(D.priceChecks(product(price(402), at(412)), 'the product', { expectChange: true, said: true }).map((c) => c.ok)).toEqual([true, true]);
    expect(D.priceChecks(product(price(402), at(402)), 'the product', { expectChange: true }).map((c) => [c.ok, c.message])).toEqual([
      [false, 'P: booked at the price given'], [false, 'the answer of POST /bookings holds no OFFER_PART_PRICE_CHANGE problem or warning']]);
    // Several prices name each.
    const two = D.priceChecks([{ label: 'A', given: price(100), booked: at(100) }, { label: 'B', given: price(200), booked: at(250) }], 'each passenger\'s fare', {});
    expect(two.map((c) => [c.ok, c.message])).toEqual([[false, 'B: booked at 2.50 EUR, given 2.00 EUR, and the answer does not say the price changed']]);
    expect(two[0].name).toMatch(/\(A 1\.00 EUR, B 2\.00 EUR\)/);
  });

  test('#1636: the booked parts offering none of the fulfilment options asked is a WARNING', () => {
    const options = [{ type: 'ETICKET', media: 'RETAILER_APP' }];
    const spec = specOf(RIDE, { nonTripSearchCriteria: WHERE, requestedFulfillmentOptions: options });
    const booking = booked(spec);
    expect(booking.bookedOffers[0].admissions[0].availableFulfillmentOptions).toEqual(options);
    const ok = D.specificationChecks(spec, booking).checks.filter((c) => c.level === 'warn');
    expect(ok.map((c) => c.ok)).toEqual([true]);
    booking.bookedOffers[0].admissions[0].availableFulfillmentOptions = [{ type: 'ETICKET', media: 'PDF_A4' }];
    const { checks } = D.specificationChecks(spec, booking);
    expect(failed(checks)).toEqual([]);
    expect(checks.filter((c) => c.level === 'warn' && !c.ok).map((c) => c.message)).toEqual([expect.stringMatching(/: ETICKET PDF_A4$/)]);
  });

  test('a regional ticket for a trip: the simulator\'s booking passes each check', () => {
    const spec = specOf(ALL_DAY, { tripSpecifications: [TRIP] });
    const { checks } = D.specificationChecks(spec, booked(spec));
    expect(failed(checks)).toEqual([]);
    expect(checks.map((c) => c.name).pop()).toMatch(/for the trip specified \(urn:uic:stn:0000006 → urn:uic:stn:0000009, 2026-11-20\)/);
  });

  // Each wrong answer fails its own check, and only it.
  const breaks = [
    ['another product', (b) => { b.bookedOffers[0].admissions[0].summaryProductId = 'X'; b.bookedOffers[0].admissions[0].products = [{ productId: 'X' }]; }, /holds the product specified/],
    ['another passenger', (b) => { b.passengers[0].externalRef = '00009'; }, /for the passengers specified/],
    ['another price', (b) => { b.bookedOffers[0].admissions[0].price.amount += 1; }, /at the price specified/],
    ['another currency', (b) => { b.bookedOffers[0].admissions[0].price.currency = 'NOK'; }, /at the price specified/],
    ['a part without a price', (b) => { delete b.bookedOffers[0].admissions[0].price; }, /at the price specified/],
    ['another start of validity', (b) => { b.bookedOffers[0].admissions[0].validFrom = '2026-11-21T00:00:00+01:00'; }, /valid from the time specified/],
  ];
  test.each(breaks)('without a trip, %s fails its check', (_what, breakIt, check) => {
    const spec = specOf(RIDE, { nonTripSearchCriteria: WHERE });
    const booking = booked(spec);
    breakIt(booking);
    const names = failed(D.specificationChecks(spec, booking).checks);
    expect(names).toHaveLength(1);
    expect(names[0]).toMatch(check);
  });

  test.each([
    ['another origin', (b) => { b.trips[0].origin.stopPlaceRef = 'urn:uic:stn:0000001'; }],
    ['another destination', (b) => { b.trips[0].destination.stopPlaceRef = 'urn:uic:stn:0000001'; }],
    ['another day', (b) => { b.trips[0].startTime = '2026-11-21T08:10:00+01:00'; }],
  ])('for a trip, %s fails the trip check', (_what, breakIt) => {
    const spec = specOf(ALL_DAY, { tripSpecifications: [TRIP] });
    const booking = booked(spec);
    breakIt(booking);
    const names = failed(D.specificationChecks(spec, booking).checks);
    expect(names).toEqual([expect.stringMatching(/for the trip specified/)]);
  });

  test('a booking naming no trip is a WARNING, a UIC code without its zeros the same stop place', () => {
    const spec = specOf(ALL_DAY, { tripSpecifications: [TRIP] });
    const booking = booked(spec);
    booking.trips[0].origin.stopPlaceRef = 'urn:uic:stn:6';
    expect(failed(D.specificationChecks(spec, booking).checks)).toEqual([]);
    booking.trips = [];
    const { checks } = D.specificationChecks(spec, booking);
    expect(failed(checks)).toEqual([]);
    expect(checks.filter((c) => c.level === 'warn' && !c.ok).map((c) => c.message)).toEqual([expect.stringMatching(/names no trip/)]);
  });

  test('no booked offer of the product: one failure, naming what was booked', () => {
    const spec = specOf(RIDE, { nonTripSearchCriteria: WHERE });
    const { checks, bookedOffer } = D.specificationChecks({ ...spec, productId: 'OTHER' }, booked(spec));
    expect(bookedOffer).toBeNull();
    expect(checks).toEqual([expect.objectContaining({ ok: false, message: 'no booked offer holds it; products booked: [ZETA-PRD-SIM_SINGLE_RIDE-SECOND]' })]);
  });

  test('the booked offer stands for the offer: its parts with their passengers\' references, its price', () => {
    const spec = specOf(ALL_DAY, { tripSpecifications: [TRIP] });
    const booking = booked(spec);
    const offer = D.offerOfBooking(booking, booking.bookedOffers[0]);
    expect(offer.offerId).toBe(booking.bookedOffers[0].offerId);
    expect(offer.createdOn).toBe(booking.createdOn);
    expect(offer.passengerRefs).toEqual(['00001']);
    expect(offer.offerSummary.minimalPrice).toEqual({ amount: 3055, currency: 'EUR', scale: 2 });
    const [part] = offer.admissionOfferParts;
    expect(part.objectType).toBe('AdmissionOfferPart');
    expect(part.passengerRefs).toEqual(['00001']);
    expect(part.id).toBe(booking.bookedOffers[0].admissions[0].id);
    expect(part.status).toBeUndefined();
    expect(part.confirmableUntil).toBeUndefined();
    expect(part.tripCoverage).toEqual(booking.bookedOffers[0].admissions[0].tripCoverage);
  });
});

describe('the probe\'s refusal says what applies', () => {
  test.each([
    ['price', { detail: 'The price is 4.12 EUR, not 4.02 EUR.' }, true],
    ['price', { pointers: [{ requestPointer: '/offerSpecifications/0/price' }] }, true],
    ['price', { detail: 'Not valid.' }, false],
    ['catalogueVersion', { detail: 'Read the catalogue again.' }, true],
    ['catalogueVersion', { pointers: ['/offerSpecifications/0/catalogueVersion'] }, true],
    ['catalogueVersion', { detail: 'The price is 4.12 EUR.' }, false],
    // #1636: a fulfilment option the product does not have points at the options asked, or says so.
    ['fulfillmentOption', { pointers: [{ requestPointer: '/offerSpecifications/0/requestedFulfillmentOptions/1' }] }, true],
    ['fulfillmentOption', { detail: 'CIT_PAPER RCT2 is not a fulfilment option of the product.' }, true],
    ['fulfillmentOption', { detail: 'Refused.' }, false],
    // #1539: a product not sold there or then says why, or points at what was named.
    ['product', { detail: 'Single ticket for metro, train and RER is not valid at an airport station: the airport ticket is.' }, true],
    ['product', { detail: 'Day pass is sold at most 6 days ahead: 2026-11-12 is 10 days ahead.' }, true],
    ['product', { detail: 'Single ticket for bus and tram is valid on bus, tram only.' }, true],
    ['product', { pointers: [{ requestPointer: '/offerSpecifications/0/nonTripSearchCriteria/places/1' }] }, true],
    ['product', { pointers: ['/offerSpecifications/0/productId'] }, true],
    ['product', { detail: 'Refused.', pointers: ['/offerSpecifications/0'] }, false],
    ['product', { title: 'Not valid', detail: 'Refused.' }, false],
  ])('%s, %j: %s', (probe, body, says) => {
    expect(D.namesWhatApplies(probe, body)).toBe(says);
  });
});

describe('the glue of 01 and 02', () => {
  const offerRequest = { nonTripSearchCriteria: WHERE, anonymousPassengerSpecifications: [{ externalRef: '00001', type: 'PERSON' }] };

  test('01: no direct booking, nothing done; else the specification is kept and 01 is skipped', () => {
    envStore.OfferCollectionRequest = JSON.stringify(offerRequest);
    expect(D.prepareDirectBooking()).toBe(false);
    expect(envStore.__directBookingSpec).toBeUndefined();
    envStore.directBooking = JSON.stringify(RIDE);
    expect(D.prepareDirectBooking()).toBe(true);
    expect(JSON.parse(envStore.__directBookingSpec)).toEqual(specOf(RIDE, offerRequest));
    expect(envStore.__saleCurrency).toBe('EUR');
    expect(D.specificationsToSend()).toEqual([specOf(RIDE, offerRequest)]);
    expect(mockLogs.join('\n')).toMatch(/no offer is asked/);
  });

  test('01: a search cannot be specified; nothing is sent and 02 fails it', () => {
    envStore.directBooking = JSON.stringify(ALL_DAY);
    envStore.OfferCollectionRequest = JSON.stringify({ tripSearchCriteria: {}, anonymousPassengerSpecifications: [{ externalRef: '00001' }] });
    expect(D.prepareDirectBooking()).toBe(true);
    expect(D.specificationsToSend()).toEqual([]);
    expect(mockLogs.join('\n')).toMatch(/\[ERROR\] Direct booking/);
    expect(bruno(() => D.checkDirectBooking(200, { booking: {} }))).toBe('goOn');
    expect(recorded).toEqual([expect.objectContaining({ ok: false, message: expect.stringMatching(/cannot search for a trip/) })]);
  });

  test('02: a booking answered 200 is held to its specification and stands for the offer', () => {
    envStore.directBooking = JSON.stringify(RIDE);
    envStore.OfferCollectionRequest = JSON.stringify(offerRequest);
    D.prepareDirectBooking();
    const booking = booked(specOf(RIDE, offerRequest));
    expect(bruno(() => D.checkDirectBooking(200, { booking }))).toBe('goOn');
    expect(recorded.map((r) => r.ok)).toEqual([true, true, true, true]);
    expect(envStore.offerId).toBe(booking.bookedOffers[0].offerId);
    expect(envStore.offer.admissionOfferParts[0].passengerRefs).toEqual(['00001']);
  });

  test('02: another status is left to the step\'s own status check', () => {
    envStore.directBooking = JSON.stringify(RIDE);
    envStore.OfferCollectionRequest = JSON.stringify(offerRequest);
    D.prepareDirectBooking();
    expect(bruno(() => D.checkDirectBooking(400, { code: 'X' }))).toBe('goOn');
    expect(recorded).toEqual([]);
  });

  test.each([
    ['a refusal saying the price passes', 400, { code: 'PRICE_NOT_APPLICABLE', title: 'Price', detail: 'The price is 4.12 EUR.' }, [true, true], /says what applies/],
    ['a refusal not saying it passes, with a WARNING', 400, { code: 'X', title: 'No', detail: 'Refused.' }, [true, true], /\[WARNING\] 🧪 Direct booking probe: the refusal does not say what applies/],
    ['a booking made fails', 200, { booking: { id: 'B1' } }, [false], /\[ERROR\] 🧪 Direct booking probe: the provider booked/],
    ['a server error fails', 500, { code: 'X', title: 'Error' }, [false, true], /./],
    ['not implemented is not supported', 501, {}, [], /not supported/],
  ])('02, the price probe of a sale already paid: %s', (_what, status, body, oks, line) => {
    envStore.directBooking = JSON.stringify({ ...RIDE, price: { ...RIDE.price, amount: 402 }, usedPaymentMethods: [{ type: 'CARD' }] });
    envStore.directBookingExpectRejection = 'price';
    envStore.OfferCollectionRequest = JSON.stringify(offerRequest);
    D.prepareDirectBooking();
    expect(bruno(() => D.checkDirectBooking(status, body))).toBe('stop');
    expect(recorded.map((r) => r.ok)).toEqual(oks);
    expect(mockLogs.join('\n')).toMatch(line);
  });
});

describe('#1636: the price of a pre-booking', () => {
  const offerRequest = { nonTripSearchCriteria: WHERE, anonymousPassengerSpecifications: [{ externalRef: '00001', type: 'PERSON' }] };
  const CHANGE = { code: 'urn:uic:problem:OFFER_PART_PRICE_CHANGE', title: 'Price change' };

  test('a price probe that is not a sale already paid is warned: a pre-booking books at the provider\'s price', () => {
    envStore.directBooking = JSON.stringify({ ...RIDE, price: { ...RIDE.price, amount: 402 } });
    envStore.directBookingExpectRejection = 'price';
    envStore.OfferCollectionRequest = JSON.stringify(offerRequest);
    D.prepareDirectBooking();
    expect(mockLogs.join('\n')).toMatch(/\[WARNING\] 🧪 Direct booking probe .*refused only in a sale already paid/);
  });

  test('no price: none is sent, the sale is in the currency booked', () => {
    const { price: _left, ...priceless } = RIDE;
    envStore.directBooking = JSON.stringify(priceless);
    envStore.OfferCollectionRequest = JSON.stringify(offerRequest);
    D.prepareDirectBooking();
    expect(envStore.__saleCurrency).toBeUndefined();
    expect(mockLogs.join('\n')).toMatch(/at the provider's price \(none given\)/);
    const spec = JSON.parse(envStore.__directBookingSpec);
    expect(spec).not.toHaveProperty('price');
    expect(bruno(() => D.checkDirectBooking(200, { booking: booked(spec) }))).toBe('goOn');
    expect(recorded.every((r) => r.ok)).toBe(true);
    expect(envStore.__saleCurrency).toBe('NOK');
    expect(mockLogs.join('\n')).toMatch(/\[INFO\] Direct booking .*no price given, a pre-booking \(#1636\): the product is booked at the provider's price — ZETA-PRD-SIM_SINGLE_RIDE-SECOND \d+\.\d\d NOK/);
  });

  test('a price wrong on purpose: booked at the provider\'s and the change said passes; at the price given, unsaid or refused fails', () => {
    const wrong = { ...RIDE, price: { ...RIDE.price, amount: 402 } };
    const setUp = () => {
      envStore = { directBooking: JSON.stringify(wrong), directBookingExpectPriceChange: 'true', OfferCollectionRequest: JSON.stringify(offerRequest) };
      recorded = [];
      D.prepareDirectBooking();
      return JSON.parse(envStore.__directBookingSpec);
    };
    const spec = setUp();
    expect(mockLogs.join('\n')).toMatch(/wrong on purpose: the provider is to book at its own and say the price changed/);
    // The simulator books it at 4.12 EUR and says so.
    const body = { offerSpecifications: [spec], passengerSpecifications: PASSENGERS };
    const made = simDirect.offersOfSpecifications(body, zeta, NOW, { buildOfferCollection, productsOf, known: {} });
    expect(made.priceChanges).toEqual([expect.objectContaining({ code: CHANGE.code, pointers: [{ requestPointer: '/offerSpecifications/0/price' }] })]);
    const booking = booked(spec);
    expect(booking.bookedOffers[0].admissions[0].price.amount).toBe(412);
    expect(withBrunoExpect(() => bruno(() => D.checkDirectBooking(200, { booking, problems: made.priceChanges })))).toBe('goOn');
    expect(recorded.map((r) => [r.ok, r.name.replace(/^Direct booking \(OSDM proposal #1621, #1636\): /, '')])).toEqual(expect.arrayContaining([
      [true, 'the price given on purpose (4.02 EUR) is not the one booked: the provider books at its own price'],
      [true, 'the answer says the price changed (OFFER_PART_PRICE_CHANGE)'],
    ]));
    expect(recorded.filter((r) => !r.ok)).toEqual([]);
    // Not said.
    setUp();
    bruno(() => D.checkDirectBooking(200, { booking }));
    expect(recorded.filter((r) => !r.ok).map((r) => r.name)).toEqual([expect.stringMatching(/says the price changed/)]);
    // Refused: one failure, and the scenario ends.
    setUp();
    expect(bruno(() => D.checkDirectBooking(400, { code: 'PRICE_NOT_APPLICABLE' }))).toBe('stop');
    expect(recorded).toEqual([expect.objectContaining({ ok: false, message: 'POST /bookings answered 400 (PRICE_NOT_APPLICABLE)' })]);
  });

  test('the switch is ignored, and said so, without a price or in a sale already paid', () => {
    const { price: _left, ...priceless } = RIDE;
    for (const direct of [priceless, { ...RIDE, usedPaymentMethods: [{ type: 'CARD' }] }]) {
      envStore = { directBooking: JSON.stringify(direct), directBookingExpectPriceChange: 'true', OfferCollectionRequest: JSON.stringify(offerRequest) };
      mockLogs = [];
      D.prepareDirectBooking();
      expect(mockLogs.join('\n')).toMatch(/directBookingExpectPriceChange is ignored/);
    }
  });
});

describe('OSCAR\'s own request', () => {
  const spec = specOf(RIDE, { nonTripSearchCriteria: WHERE });
  const body = (extra) => JSON.stringify({ offerSpecifications: [spec], passengerSpecifications: [{ externalRef: '00001', type: 'PERSON' }], ...extra });

  test('conforms to OSDM and the proposal: offers made optional, the specification\'s OSDM parts checked', () => {
    const check = checkRequestBody('POST', 'https://p.example/bookings', body(), '3.12.0', () => null);
    expect(check).toEqual(expect.objectContaining({ ok: true, proposal: 'OSDM proposal #1621 (direct booking)' }));
    expect(check.name).toMatch(/with offerSpecifications of the OSDM proposal #1621 \(direct booking\), in no OSDM version yet/);
    const trip = checkRequestBody('POST', 'https://p.example/bookings', JSON.stringify({ offerSpecifications: [specOf(ALL_DAY, { tripSpecifications: [TRIP] })], passengerSpecifications: [{ externalRef: '00001', type: 'PERSON' }] }), '3.12.0', () => null);
    expect(trip.ok).toBe(true);
  });

  test.each([
    ['a member the proposal does not have', { offerSpecifications: [{ ...spec, quantity: 2 }] }, /offerSpecifications\[0\]\.quantity: not a member of the proposal/],
    ['a price that is not one', { offerSpecifications: [{ ...spec, price: { amount: '4.12' } }] }, /offerSpecifications\[0\]\.price: expected a Price/],
    ['a product that is not a text', { offerSpecifications: [{ ...spec, productId: 7 }] }, /offerSpecifications\[0\]\.productId: expected a text/],
    ['criteria OSDM does not know', { offerSpecifications: [{ ...spec, nonTripSearchCriteria: { ...WHERE, color: 'red' } }] }, /offerSpecifications\[0\]\.nonTripSearchCriteria\.color: not a member/],
    ['no passenger specifications', { passengerSpecifications: undefined }, /\(body\): missing passengerSpecifications/],
    ['an empty specification list', { offerSpecifications: [] }, /offerSpecifications: expected a list/],
    ['a member OSDM does not have', { color: 'red' }, /color: not a member of BookingRequest/],
  ])('fails, as OSCAR\'s, on %s', (_what, extra, message) => {
    const check = checkRequestBody('POST', 'https://p.example/bookings', body(extra), '3.12.0', () => null);
    expect(check.ok).toBe(false);
    expect(check.message).toMatch(/an OSCAR issue/);
    expect(check.message).toMatch(message);
  });

  test('a booking of offers is checked as before', () => {
    const check = checkRequestBody('POST', 'https://p.example/bookings', JSON.stringify({ passengerSpecifications: [{ externalRef: '00001', type: 'PERSON' }] }), '3.12.0', () => null);
    expect(check).toEqual(expect.objectContaining({ ok: false, name: '[OSCAR request] POST /bookings conforms to OSDM 3.12.0 BookingRequest' }));
    expect(check.message).toMatch(/missing offers/);
  });
});

describe('#1528: a direct booking of fares', () => {
  const request = { tripSpecifications: [TRIP] };
  const fareSpec = () => specOf(D.directBookingOf(FARES), request);

  test('#1636: one fare per passenger on the trip specified, each with its delivery, no section; no passengers, price or delivery of the specification\'s own', () => {
    const spec = fareSpec();
    expect(spec).toEqual({
      tripSpecification: TRIP,
      fareSpecifications: [{ fareRef: FARE.fareRef, catalogueVersion: FARE_DELIVERY, passengerRefs: ['00001'], price: { ...FARE.price, scale: 2 } }],
    });
    expect(D.passengerRefsOf(spec)).toEqual(['00001']);
    const asked = { startPlace: stop('urn:uic:stn:0000007'), endPlace: stop('urn:uic:stn:0000008') };
    expect(specOf(D.directBookingOf(FARES), { ...request, requestedSections: [asked] })).toEqual(spec);
    expect(specOf(D.directBookingOf({ fares: [{ fareRef: FARE.fareRef }], catalogueVersion: FARE_DELIVERY }), request).fareSpecifications).toEqual([
      { fareRef: FARE.fareRef, catalogueVersion: FARE_DELIVERY, passengerRefs: ['00001'] }]);
    expect(specOf(D.directBookingOf(FARES), { nonTripSearchCriteria: WHERE }).error).toMatch(/fares are sold for a trip/);
    expect(specOf(D.directBookingOf(FARES), { tripSearchCriteria: {} }).error).toMatch(/fares are sold for a trip/);
    expect(D.specificationOf(D.directBookingOf({ ...FARES, fares: [FARE, FARE] }), request, ['00001']).error).toMatch(/2 fare\(s\) for 1 passenger/);
  });

  test('the simulator\'s booking passes each check, and its booked offer stands for a fare offer', () => {
    const spec = fareSpec();
    const booking = booked(spec);
    const { checks, bookedOffer } = D.specificationChecks(spec, booking);
    expect(checks.map((c) => [c.ok, c.name.replace(/^Direct booking \(OSDM proposal #1621\): /, '')])).toEqual([
      [true, `a booked offer holds the fares specified (${FARE.fareRef})`],
      [true, 'the booked offer holds one fare per passenger specified (00001)'],
      [true, `each passenger's fare is booked at the price specified (${(FARE.price.amount / 100).toFixed(2)} NOK), or the answer says the price changed (OFFER_PART_PRICE_CHANGE)`],
      [true, `the booking is for the trip specified (urn:uic:stn:0000006 → urn:uic:stn:0000009, 2026-11-20)`],
    ]);
    const offer = D.offerOfBooking(booking, bookedOffer);
    expect(offer.admissionOfferParts).toBeUndefined();
    expect(offer.fares).toHaveLength(1);
    expect(offer.fares[0].passengerRefs).toEqual(['00001']);
    expect(offer.fares[0].status).toBeUndefined();
    expect(offer.offerSummary.minimalPrice).toEqual({ amount: FARE.price.amount, currency: 'NOK', scale: 2 });
  });

  test.each([
    ['another price', (b) => { b.bookedOffers[0].fares[0].prices[0].amount += 1; }, [/at the price specified/]],
    ['another day', (b) => { b.trips[0].startTime = '2026-11-21T08:10:00+01:00'; }, [/for the trip specified/]],
    ['a second fare for the passenger', (b) => { b.bookedOffers[0].fares.push({ ...b.bookedOffers[0].fares[0], id: 'F2' }); }, [/one fare per passenger/, /at the price specified/]],
  ])('%s fails its checks, and only them', (_what, breakIt, expected) => {
    const spec = fareSpec();
    const booking = booked(spec);
    breakIt(booking);
    const names = failed(D.specificationChecks(spec, booking).checks);
    expect(names).toHaveLength(expected.length);
    expected.forEach((re, i) => expect(names[i]).toMatch(re));
  });

  test('a booking naming no trip is a WARNING, a fare on another section nothing (#1636: none is specified); no fare for the passenger, one failure', () => {
    const spec = fareSpec();
    const booking = booked(spec);
    booking.bookedOffers[0].fares[0].coveredSection.endPlace.stopPlaceRef = 'urn:uic:stn:0000008';
    booking.trips = [];
    const { checks } = D.specificationChecks(spec, booking);
    expect(failed(checks)).toEqual([]);
    expect(checks.filter((c) => c.level === 'warn').map((c) => c.message)).toEqual([expect.stringMatching(/names no trip/)]);
    booking.bookedOffers[0].fares = [];
    const none = D.specificationChecks(spec, booking);
    expect(none.bookedOffer).toBeNull();
    expect(failed(none.checks)).toEqual([expect.stringMatching(/a booked offer holds the fares specified/)]);
  });

  test('a probe\'s refusal naming the fare delivery says what applies', () => {
    expect(D.namesWhatApplies('catalogueVersion', { detail: 'Not the current fare delivery.' })).toBe(true);
  });

  test('02: the booking is a fare sale from then on; a booking holding none of the fares ends the scenario', () => {
    envStore.directBooking = JSON.stringify(FARES);
    envStore.OfferCollectionRequest = JSON.stringify({ ...request, anonymousPassengerSpecifications: [{ externalRef: '00001', type: 'PERSON' }] });
    expect(D.prepareDirectBooking()).toBe(true);
    expect(mockLogs.join('\n')).toMatch(/02 books 1 fare\(s\) \(SIM-T/);
    expect(mockLogs.join('\n')).toMatch(/fare delivery SIM-FARE-DELIVERY-2026-12, on the trip specified\./);
    const booking = booked(fareSpec());
    expect(bruno(() => D.checkDirectBooking(200, { booking }))).toBe('goOn');
    expect(recorded.every((r) => r.ok)).toBe(true);
    expect(envStore.__fareSale).toBe('true');
    expect(envStore.offer.fares).toHaveLength(1);
    booking.bookedOffers[0].fares = [];
    recorded = [];
    expect(bruno(() => D.checkDirectBooking(200, { booking }))).toBe('stop');
  });
});

describe('#1528: a sale already paid (Flow 1)', () => {
  const PAID = [{ type: 'CARD' }];
  const offerRequest = { nonTripSearchCriteria: WHERE, anonymousPassengerSpecifications: [{ externalRef: '00001', type: 'PERSON' }] };

  test('the simulator\'s booking is confirmed, issued and keeps how it was paid', () => {
    const booking = booked(specOf(RIDE, { nonTripSearchCriteria: WHERE }), PAID);
    const checks = D.soldChecks(booking, PAID);
    expect(checks.map((c) => [c.ok, c.name.replace(/^Direct booking already paid \(OSDM proposal #1621, Flow 1\): /, '')])).toEqual([
      [true, 'the booking is confirmed (every booked part CONFIRMED or FULFILLED)'],
      [true, 'the booking is issued (Booking.fulfillments, CONFIRMED or FULFILLED)'],
      [true, 'the booking keeps how it was paid (Booking.paymentMethods)'],
    ]);
  });

  test('a part pre-booked or no fulfilment fails; how it was paid not kept is a WARNING', () => {
    const prebooked = booked(specOf(RIDE, { nonTripSearchCriteria: WHERE }));
    const checks = D.soldChecks(prebooked, PAID);
    expect(failed(checks)).toEqual([expect.stringMatching(/is confirmed/), expect.stringMatching(/is issued/)]);
    expect(checks[0].message).toMatch(/bookedOffers\[0\]\.admissions\[0\] PREBOOKED/);
    expect(checks[1].message).toMatch(/lists no fulfilment/);
    expect(checks[2]).toEqual(expect.objectContaining({ level: 'warn', ok: false, message: 'not kept: CARD' }));
  });

  test('01 says it is already paid, 02 sends how; 02 checks it and goes to the fulfilment read, confirming nothing', () => {
    envStore.directBooking = JSON.stringify({ ...RIDE, usedPaymentMethods: PAID });
    envStore.OfferCollectionRequest = JSON.stringify(offerRequest);
    expect(D.paymentMethodsToSend()).toBeNull();
    D.prepareDirectBooking();
    expect(mockLogs.join('\n')).toMatch(/already paid \(CARD, Flow 1\)/);
    expect(D.paymentMethodsToSend()).toEqual(PAID);
    envStore.offerPassengerSpecifications = JSON.stringify(offerRequest.anonymousPassengerSpecifications);
    envStore.bookingPassengerSpecifications = envStore.offerPassengerSpecifications;
    envStore.bookingPurchaserSpecifications = JSON.stringify({ detail: { firstName: 'Ada', lastName: 'Lovelace' } });
    require('../../../Bruno_Collection/library-bruno/requestsBuilder.js').buildBookingRequest();
    expect(JSON.parse(envStore.BookingRequest)).toEqual(expect.objectContaining({
      offerSpecifications: [specOf(RIDE, offerRequest)],
      usedPaymentMethods: PAID,
    }));
    const booking = booked(specOf(RIDE, offerRequest), PAID);
    const next = [];
    global.bru.runner.setNextRequest = (name) => next.push(name);
    try {
      expect(withBrunoExpect(() => bruno(() => D.checkDirectBooking(200, { booking })))).toBe('routed');
    } finally {
      global.bru.runner.setNextRequest = () => {};
    }
    expect(recorded.filter((r) => !r.ok)).toEqual([]);
    expect(recorded.map((r) => r.name)).toEqual(expect.arrayContaining([expect.stringMatching(/the booking is confirmed/), expect.stringMatching(/the booking is issued/)]));
    expect(envStore.bookingId).toBe(booking.id);
    expect(next).toEqual([expect.stringMatching(/^(06b\. GET Fulfillment|07\. GET Booking after Fulfillments)$/)]);
  });
});

describe('#1528: OSCAR\'s own request, with fares or already paid', () => {
  const fares = () => specOf(D.directBookingOf(FARES), { tripSpecifications: [TRIP] });
  const body = (spec, extra) => JSON.stringify({ offerSpecifications: [spec], passengerSpecifications: [{ externalRef: '00001', type: 'PERSON' }], ...extra });
  const check = (spec, extra) => checkRequestBody('POST', 'https://p.example/bookings', body(spec, extra), '3.12.0', () => null);

  test('conforms: fares described, and OSDM\'s PaymentMethod beside the specifications', () => {
    expect(check(fares()).ok).toBe(true);
    // #1636: a fare without a price, and the fulfilment options asked.
    const priceless = fares();
    delete priceless.fareSpecifications[0].price;
    expect(check({ ...priceless, requestedFulfillmentOptions: [{ type: 'ETICKET', media: 'PDF_A4' }] }).ok).toBe(true);
    expect(check(specOf(RIDE, { nonTripSearchCriteria: WHERE }), { usedPaymentMethods: [{ type: 'CARD', transactionId: 'T-1' }] }).ok).toBe(true);
    expect(check(fares(), { usedPaymentMethods: [{ type: 'CASH' }] }).ok).toBe(true);
  });

  test.each([
    ['a fare without its delivery', (s) => { delete s.fareSpecifications[0].catalogueVersion; }, {}, /fareSpecifications\[0\]: missing catalogueVersion/],
    ['a fare naming a section (#1636: the fare and the trip fix it)', (s) => { s.fareSpecifications[0].section = { startPlace: stop('urn:uic:stn:0000006'), endPlace: stop('urn:uic:stn:0000009') }; }, {}, /fareSpecifications\[0\]\.section: not a member of the proposal/],
    ['fulfilment options that are not OSDM\'s', (s) => { s.requestedFulfillmentOptions = [{ type: 'ETICKET', media: 'PDF_A4', colour: 'red' }]; }, {}, /requestedFulfillmentOptions\[0\]\.colour: not a member/],
    ['an empty list of fulfilment options', (s) => { s.requestedFulfillmentOptions = []; }, {}, /requestedFulfillmentOptions: expected a list of at least one item/],
    ['a fare member the proposal does not have', (s) => { s.fareSpecifications[0].cluster = 'X'; }, {}, /fareSpecifications\[0\]\.cluster: not a member of the proposal/],
    ['a fare price that is not one', (s) => { s.fareSpecifications[0].price = { amount: '1' }; }, {}, /fareSpecifications\[0\]\.price: expected a Price/],
    ['an empty list of fares', (s) => { s.fareSpecifications = []; }, {}, /fareSpecifications: expected a list of at least one item/],
    ['a payment method without type', () => {}, { usedPaymentMethods: [{ transactionId: 'T' }] }, /usedPaymentMethods\[0\]: missing type/],
    ['a payment method member OSDM does not have', () => {}, { usedPaymentMethods: [{ type: 'CARD', card: '4111' }] }, /usedPaymentMethods\[0\]\.card: not a member/],
    ['payment methods that are not a list', () => {}, { usedPaymentMethods: { type: 'CARD' } }, /usedPaymentMethods: expected a list/],
  ])('fails, as OSCAR\'s, on %s', (_what, breakIt, extra, message) => {
    const spec = fares();
    breakIt(spec);
    const result = check(spec, extra);
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(message);
  });
});

describe('the warning of a direct booking the Test Framework does not declare', () => {
  const { featureNotDeclaredWarning } = require('../../../Bruno_Collection/library-bruno/scenarioParser.js');
  test('names the form and the proposal', () => {
    expect(featureNotDeclaredWarning({ code: 'A' }, 'directBooking:NON_TRIP')).toMatch(/^\[WARNING\] Scenario "A" books directly without a trip, without an offer asked first \(OSDM proposal #1621/);
    expect(featureNotDeclaredWarning({ code: 'A' }, 'directBooking:TRIP')).toMatch(/books directly for a trip/);
    expect(featureNotDeclaredWarning({ code: 'A' }, 'directBooking:FARE')).toMatch(/books directly fares for a trip/);
    expect(featureNotDeclaredWarning({ code: 'A' }, 'directBooking:SOLD')).toMatch(/books directly a sale already paid \(Flow 1\)/);
  });
});
