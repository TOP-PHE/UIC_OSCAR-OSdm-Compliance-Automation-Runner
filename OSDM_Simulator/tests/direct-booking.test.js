// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

// #1524 (OSDM proposal UnionInternationalCheminsdeFer/OSDM#1621): a booking
// made without an offer asked first, from offer specifications the retailer
// computed. zeta (OSDM 3.12 in development) only.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { checkProvider } = require('../src/config');
const { SECRETS, PROVIDERS_DIR, loadAllProviders, startSimulator, tokenFor, call } = require('./helpers');

const providers = loadAllProviders();
const zeta = providers.get('zeta');
const REAL = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta'];
const CATALOGUE = 'SIM-CATALOGUE-2026-12';
const SINGLE_RIDE = 'ZETA-PRD-SIM_SINGLE_RIDE-SECOND';
const ALL_DAY = 'ZETA-PRD-SIM_ALL_DAY-SECOND';
const TRAIN_BOUND = 'ZETA-PRD-SIM_TRAIN_BOUND-SECOND';
const CITY = { id: 'SIM-CITY', carrier: zeta.carrier.ref };
const WHERE = { validFrom: '2026-11-20T00:00:00+01:00', zones: [CITY] };
const stop = (stopPlaceRef) => ({ objectType: 'StopPlaceRef', stopPlaceRef });
const TRIP = {
  externalRef: 'T1',
  legs: [{
    externalRef: 'L1',
    timedLeg: {
      start: { stopPlaceRef: stop('urn:uic:stn:0000001'), serviceDeparture: { timetabledTime: '2026-11-20T08:10:00+01:00' } },
      end: { stopPlaceRef: stop('urn:uic:stn:0000003'), serviceArrival: { timetabledTime: '2026-11-20T08:35:00+01:00' } },
      service: { vehicleNumbers: ['2258'], carriers: [{ ref: zeta.carrier.ref }] },
    },
  }],
};
const PASSENGERS = [{
  externalRef: '00001',
  type: 'PERSON',
  dateOfBirth: '1990-01-15',
  detail: { firstName: 'Alex', lastName: 'Example', contact: { email: 'alex.example@example.org', phoneNumber: '+33199000001' } },
}];
const PURCHASER = { detail: { firstName: 'Paula', lastName: 'Purchaser', contact: { email: 'paula.purchaser@example.org', phoneNumber: '+33199000010' } } };
const directBody = (specs, extra = {}) => ({ offerSpecifications: specs, passengerSpecifications: PASSENGERS, purchaser: PURCHASER, ...extra });
const anonymous = [{ externalRef: '00001', type: 'PERSON', dateOfBirth: '1990-01-15' }];

let sim;
let token;
before(async () => {
  sim = await startSimulator();
  token = await tokenFor(sim.base, 'zeta', SECRETS.zeta[0]);
});
after(async () => { await sim.close(); });

// The price POST /offers gives the same product for the same passengers: what
// a retailer's catalogue holds when it is up to date.
async function offeredPrice(product, asked) {
  const res = await call(sim.base, token, 'POST', '/zeta/offers', { ...asked, anonymousPassengerSpecifications: anonymous, offerSearchCriteria: { currency: 'EUR' } });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const offer = res.body.offers.find((o) => o.admissionOfferParts.every((p) => p.summaryProductId === product));
  assert.ok(offer, `no offer of ${product}`);
  return offer.offerSummary.minimalPrice;
}

const singleRide = async (overrides = {}) => ({
  productId: SINGLE_RIDE,
  nonTripSearchCriteria: WHERE,
  passengerRefs: ['00001'],
  price: await offeredPrice(SINGLE_RIDE, { nonTripSearchCriteria: WHERE }),
  catalogueVersion: CATALOGUE,
  ...overrides,
});
const regional = async (overrides = {}) => ({
  productId: ALL_DAY,
  tripSpecification: TRIP,
  passengerRefs: ['00001'],
  price: await offeredPrice(ALL_DAY, { tripSpecifications: [TRIP] }),
  catalogueVersion: CATALOGUE,
  ...overrides,
});

test('every profile holds the same catalogue for direct booking (#824); only zeta answers it', () => {
  for (const key of REAL) assert.deepEqual(providers.get(key).directBooking, zeta.directBooking, key);
  assert.deepEqual(zeta.directBooking, { catalogueVersion: CATALOGUE, products: ['SIM_SINGLE_RIDE', 'SIM_DAY_PASS', 'SIM_TEN_RIDES', 'SIM_ALL_DAY'] });
  assert.equal(providers.get('plain').directBooking, undefined);
  assert.ok(zeta.osdmDevelopment, 'zeta follows OSDM in development');
  for (const key of REAL.filter((k) => k !== 'zeta')) assert.equal(providers.get(key).osdmDevelopment, undefined, key);
});

test('a profile naming a product it does not sell, or no catalogue version, stops the start', () => {
  const base = JSON.parse(fs.readFileSync(path.join(PROVIDERS_DIR, 'zeta.json'), 'utf8'));
  for (const wrong of [
    { catalogueVersion: CATALOGUE, products: ['SIM_NOTHING'] },
    { products: ['SIM_ALL_DAY'] },
    { catalogueVersion: CATALOGUE, products: [] },
    { catalogueVersion: CATALOGUE, products: ['SIM_ALL_DAY', 'SIM_ALL_DAY'] },
    ['SIM_ALL_DAY'],
  ]) {
    assert.throws(() => checkProvider('zeta', { ...base, directBooking: wrong }), /directBooking/, JSON.stringify(wrong));
  }
  assert.deepEqual(checkProvider('zeta', base).directBooking, zeta.directBooking);
  assert.equal(checkProvider('zeta', { ...base, directBooking: undefined }).directBooking, undefined);
});

test('a metro ticket in a zone, booked without an offer: PREBOOKED at the price asked, then confirmed', async () => {
  const spec = await singleRide();
  const res = await call(sim.base, token, 'POST', '/zeta/bookings', directBody([spec]));
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const { booking } = res.body;
  assert.equal(booking.bookedOffers.length, 1);
  const [admission] = booking.bookedOffers[0].admissions;
  assert.equal(admission.status, 'PREBOOKED');
  assert.equal(admission.summaryProductId, SINGLE_RIDE);
  assert.deepEqual(admission.price, spec.price);
  assert.equal(admission.validFrom, WHERE.validFrom);
  assert.ok(Array.isArray(admission.regionalValidities) && admission.regionalValidities.length > 0);
  assert.equal(admission.tripCoverage, undefined);
  assert.deepEqual(booking.provisionalPrice, spec.price);
  assert.deepEqual(booking.trips, []);
  const confirmed = await call(sim.base, token, 'POST', `/zeta/bookings/${booking.id}/fulfillments`, {});
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
  const read = await call(sim.base, token, 'GET', `/zeta/bookings/${booking.id}`);
  assert.equal(read.body.booking.bookedOffers[0].admissions[0].status, 'FULFILLED');
  assert.deepEqual(read.body.booking.confirmedPrice, spec.price);
});

test('a regional train ticket on a trip, booked without an offer, then refunded as any booking', async () => {
  const spec = await regional();
  const res = await call(sim.base, token, 'POST', '/zeta/bookings', directBody([spec]));
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const { booking } = res.body;
  const [admission] = booking.bookedOffers[0].admissions;
  assert.equal(admission.summaryProductId, ALL_DAY);
  assert.deepEqual(admission.price, spec.price);
  assert.equal(booking.trips.length, 1);
  assert.equal(booking.trips[0].origin.stopPlaceRef, 'urn:uic:stn:0000001');
  assert.equal(booking.trips[0].destination.stopPlaceRef, 'urn:uic:stn:0000003');
  assert.equal(admission.tripCoverage.coveredTripId, booking.trips[0].id);
  assert.equal((await call(sim.base, token, 'POST', `/zeta/bookings/${booking.id}/fulfillments`, {})).status, 200);
  const refund = await call(sim.base, token, 'POST', `/zeta/bookings/${booking.id}/refund-offers`, { fulfillmentIds: (await call(sim.base, token, 'GET', `/zeta/bookings/${booking.id}`)).body.booking.fulfillments.map((f) => f.id) });
  assert.equal(refund.status, 200, JSON.stringify(refund.body));
  assert.equal(refund.body.refundOffers[0].refundableAmount.amount, spec.price.amount);
});

test('a direct booking may go with offers asked first', async () => {
  const offers = await call(sim.base, token, 'POST', '/zeta/offers', { tripSpecifications: [TRIP], anonymousPassengerSpecifications: anonymous, offerSearchCriteria: { currency: 'EUR' } });
  const offer = offers.body.offers[0];
  const res = await call(sim.base, token, 'POST', '/zeta/bookings', directBody([await singleRide()], { offers: [{ offerId: offer.offerId, passengerRefs: ['00001'] }] }));
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.booking.bookedOffers.length, 2);
});

test('another price is refused, naming the price that applies', async () => {
  const spec = await singleRide();
  const wrong = { ...spec.price, amount: spec.price.amount + 10 };
  const res = await call(sim.base, token, 'POST', '/zeta/bookings', directBody([{ ...spec, price: wrong }]));
  assert.equal(res.status, 400);
  assert.equal(res.body.code, 'PRICE_NOT_APPLICABLE');
  const applicable = `${(spec.price.amount / 100).toFixed(2)} EUR`;
  assert.ok(res.body.detail.includes(applicable), res.body.detail);
  assert.deepEqual(res.body.pointers, [{ requestPointer: '/offerSpecifications/0/price' }]);
  // The same price in another scale is the same price.
  const scaled = { ...spec.price, amount: spec.price.amount * 10, scale: 3 };
  assert.equal((await call(sim.base, token, 'POST', '/zeta/bookings', directBody([{ ...spec, price: scaled }]))).status, 200);
});

test('an outdated catalogue is refused, naming the current one, before the price', async () => {
  const spec = await singleRide({ catalogueVersion: 'SIM-CATALOGUE-2026-11' });
  const res = await call(sim.base, token, 'POST', '/zeta/bookings', directBody([{ ...spec, price: { ...spec.price, amount: 1 } }]));
  assert.equal(res.status, 400);
  assert.equal(res.body.code, 'CATALOGUE_VERSION_OUTDATED');
  assert.ok(res.body.detail.includes(CATALOGUE), res.body.detail);
  assert.deepEqual(res.body.pointers, [{ requestPointer: '/offerSpecifications/0/catalogueVersion' }]);
});

test('a product the catalogue does not sell directly, or does not have, is refused', async () => {
  const spec = await regional();
  const bound = await call(sim.base, token, 'POST', '/zeta/bookings', directBody([{ ...spec, productId: TRAIN_BOUND }]));
  assert.equal(bound.status, 400);
  assert.equal(bound.body.code, 'DIRECT_BOOKING_NOT_ALLOWED');
  assert.ok(bound.body.detail.includes('POST /offers'), bound.body.detail);
  const unknown = await call(sim.base, token, 'POST', '/zeta/bookings', directBody([{ ...spec, productId: 'ZETA-PRD-NOTHING-SECOND' }]));
  assert.equal(unknown.status, 400);
  assert.equal(unknown.body.code, 'PRODUCT_NOT_FOUND');
});

test('a specification that does not say what it is for is refused', async () => {
  const ride = await singleRide();
  const cases = [
    [{ ...ride, tripSpecification: TRIP }, 'either tripSpecification or nonTripSearchCriteria'],
    [{ ...ride, nonTripSearchCriteria: undefined }, 'either tripSpecification or nonTripSearchCriteria'],
    [{ ...ride, nonTripSearchCriteria: undefined, tripSpecification: TRIP }, 'without a trip'],
    [{ ...ride, passengerRefs: ['00009'] }, 'not the externalRef'],
    [{ ...ride, passengerRefs: [] }, 'must name the passengers'],
    [{ ...ride, price: { amount: 1.5, currency: 'EUR' } }, 'must be a Price'],
    [{ ...ride, catalogueVersion: undefined }, 'catalogueVersion'],
  ];
  for (const [spec, words] of cases) {
    const res = await call(sim.base, token, 'POST', '/zeta/bookings', directBody([spec]));
    assert.equal(res.status, 400, words);
    assert.ok(res.body.detail.includes(words), `${words}: ${res.body.detail}`);
  }
  for (const specs of [[], 'x', Array.from({ length: 5 }, () => ride)]) {
    assert.equal((await call(sim.base, token, 'POST', '/zeta/bookings', directBody(specs))).status, 400);
  }
});

test('a provider of a released OSDM version says the proposal is not in its version', async () => {
  const gammaToken = await tokenFor(sim.base, 'gamma', SECRETS.gamma[0]);
  const res = await call(sim.base, gammaToken, 'POST', '/gamma/bookings', directBody([{ productId: 'GAMMA-PRD-SIM_SINGLE_RIDE-SECOND', nonTripSearchCriteria: WHERE, passengerRefs: ['00001'], price: { amount: 100, currency: 'EUR', scale: 2 }, catalogueVersion: CATALOGUE }]));
  assert.equal(res.status, 400);
  assert.ok(res.body.detail.includes('OSDM#1621') && res.body.detail.includes('3.8.0'), res.body.detail);
});
