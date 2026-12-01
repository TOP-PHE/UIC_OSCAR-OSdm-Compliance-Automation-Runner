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
const server = require('../../src/utils/directBooking');
const simDirect = require('../../../OSDM_Simulator/src/osdm/directBooking');
const { buildOfferCollection, productsOf } = require('../../../OSDM_Simulator/src/osdm/offers');
const { createBooking } = require('../../../OSDM_Simulator/src/osdm/bookings');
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

// The booking the simulator makes of a specification, as POST /bookings answers it.
function booked(spec) {
  const body = { offerSpecifications: [spec], passengerSpecifications: PASSENGERS };
  const store = new Map();
  const made = simDirect.offersOfSpecifications(body, zeta, NOW, { buildOfferCollection, productsOf, known: {} });
  for (const entry of made.remembered) store.set(entry.offer.offerId, entry);
  return JSON.parse(JSON.stringify(createBooking({ ...body, offers: made.selections }, (id) => store.get(id), zeta, NOW)));
}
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

  test('its probe is the price or the catalogue version, nothing else', () => {
    expect(['price', 'catalogueVersion', 'on', true, '', null].map(D.probeOf)).toEqual(['price', 'catalogueVersion', null, null, null, null]);
    expect(['price', 'catalogueVersion', 'on'].map((p) => server.directBookingProbeOf({ directBookingExpectRejection: p }))).toEqual(['price', 'catalogueVersion', null]);
  });

  test('the specification takes the offer request\'s trip specification or non-trip criteria, never a search or trip ids', () => {
    expect(specOf(RIDE, { nonTripSearchCriteria: WHERE })).toEqual({ productId: RIDE.productId, nonTripSearchCriteria: WHERE, passengerRefs: ['00001'], price: RIDE.price, catalogueVersion: CATALOGUE });
    expect(specOf(ALL_DAY, { tripSpecifications: [TRIP, { legs: [] }] }).tripSpecification).toEqual(TRIP);
    expect(specOf(ALL_DAY, { tripSearchCriteria: { origin: stop('urn:uic:stn:0000001') } }).error).toMatch(/cannot search for a trip/);
    expect(specOf(ALL_DAY, { tripIds: ['T1'] }).error).toMatch(/nor name one by id/);
    expect(D.specificationOf(RIDE, { nonTripSearchCriteria: WHERE }, []).error).toMatch(/no passenger/);
  });
});

describe('the booking held to its specification', () => {
  test('a metro ticket in a zone: the simulator\'s booking passes each check', () => {
    const spec = specOf(RIDE, { nonTripSearchCriteria: WHERE });
    const { checks, bookedOffer } = D.specificationChecks(spec, booked(spec));
    expect(checks.map((c) => [c.ok, c.name.replace(/^Direct booking \(OSDM proposal #1621\): /, '')])).toEqual([
      [true, 'a booked offer holds the product specified (ZETA-PRD-SIM_SINGLE_RIDE-SECOND)'],
      [true, 'the booked offer is for the passengers specified (00001)'],
      [true, 'the booked offer is at the price specified (4.12 EUR)'],
      [true, 'the booking is valid from the time specified (2026-11-20T00:00:00+01:00)'],
    ]);
    expect(bookedOffer.admissions).toHaveLength(1);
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
    expect(bruno(() => D.checkDirectBooking(200, { booking: {} }))).toBe(false);
    expect(recorded).toEqual([expect.objectContaining({ ok: false, message: expect.stringMatching(/cannot search for a trip/) })]);
  });

  test('02: a booking answered 200 is held to its specification and stands for the offer', () => {
    envStore.directBooking = JSON.stringify(RIDE);
    envStore.OfferCollectionRequest = JSON.stringify(offerRequest);
    D.prepareDirectBooking();
    const booking = booked(specOf(RIDE, offerRequest));
    expect(bruno(() => D.checkDirectBooking(200, { booking }))).toBe(false);
    expect(recorded.map((r) => r.ok)).toEqual([true, true, true, true]);
    expect(envStore.offerId).toBe(booking.bookedOffers[0].offerId);
    expect(envStore.offer.admissionOfferParts[0].passengerRefs).toEqual(['00001']);
  });

  test('02: another status is left to the step\'s own status check', () => {
    envStore.directBooking = JSON.stringify(RIDE);
    envStore.OfferCollectionRequest = JSON.stringify(offerRequest);
    D.prepareDirectBooking();
    expect(bruno(() => D.checkDirectBooking(400, { code: 'X' }))).toBe(false);
    expect(recorded).toEqual([]);
  });

  test.each([
    ['a refusal saying the price passes', 400, { code: 'PRICE_NOT_APPLICABLE', title: 'Price', detail: 'The price is 4.12 EUR.' }, [true, true], /says what applies/],
    ['a refusal not saying it passes, with a WARNING', 400, { code: 'X', title: 'No', detail: 'Refused.' }, [true, true], /\[WARNING\] 🧪 Direct booking probe: the refusal does not say what applies/],
    ['a booking made fails', 200, { booking: { id: 'B1' } }, [false], /\[ERROR\] 🧪 Direct booking probe: the provider booked/],
    ['a server error fails', 500, { code: 'X', title: 'Error' }, [false, true], /./],
    ['not implemented is not supported', 501, {}, [], /not supported/],
  ])('02, the price probe: %s', (_what, status, body, oks, line) => {
    envStore.directBooking = JSON.stringify({ ...RIDE, price: { ...RIDE.price, amount: 402 } });
    envStore.directBookingExpectRejection = 'price';
    envStore.OfferCollectionRequest = JSON.stringify(offerRequest);
    D.prepareDirectBooking();
    expect(bruno(() => D.checkDirectBooking(status, body))).toBe(true);
    expect(recorded.map((r) => r.ok)).toEqual(oks);
    expect(mockLogs.join('\n')).toMatch(line);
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

describe('the warning of a direct booking the Test Framework does not declare', () => {
  const { featureNotDeclaredWarning } = require('../../../Bruno_Collection/library-bruno/scenarioParser.js');
  test('names the form and the proposal', () => {
    expect(featureNotDeclaredWarning({ code: 'A' }, 'directBooking:NON_TRIP')).toMatch(/^\[WARNING\] Scenario "A" books directly without a trip, without an offer asked first \(OSDM proposal #1621/);
    expect(featureNotDeclaredWarning({ code: 'A' }, 'directBooking:TRIP')).toMatch(/books directly for a trip/);
  });
});
