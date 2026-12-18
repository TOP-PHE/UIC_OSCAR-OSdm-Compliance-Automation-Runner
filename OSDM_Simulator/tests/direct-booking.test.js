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
const { createStore, charsOf } = require('../src/store');

const providers = loadAllProviders();
const zeta = providers.get('zeta');
const REAL = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'eta', 'zeta'];
const CATALOGUE = 'SIM-CATALOGUE-2026-12';
const FARE_DELIVERY = 'SIM-FARE-DELIVERY-2026-12';
const SINGLE_RIDE = 'ZETA-PRD-SIM_SINGLE_RIDE-SECOND';
const ALL_DAY = 'ZETA-PRD-SIM_ALL_DAY-SECOND';
const TRAIN_BOUND = 'ZETA-PRD-SIM_TRAIN_BOUND-SECOND';
// #1636: what a direct booking may ask, as GET /products names it.
const OPTIONS = [{ type: 'ETICKET', media: 'PDF_A4' }, { type: 'ETICKET', media: 'RETAILER_APP' }];
const PRICE_CHANGE = 'urn:uic:problem:OFFER_PART_PRICE_CHANGE';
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
  assert.deepEqual(zeta.directBooking, {
    catalogueVersion: CATALOGUE,
    products: ['SIM_SINGLE_RIDE', 'SIM_DAY_PASS', 'SIM_TEN_RIDES', 'SIM_ALL_DAY', 'SIM_IDF_METRO_TRAIN_RER', 'SIM_IDF_BUS_TRAM', 'SIM_IDF_AIRPORT', 'SIM_IDF_DAY_PASS'],
    fareDeliveryId: FARE_DELIVERY,
    fulfillmentOptions: OPTIONS,
  });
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
    // #1636: fulfilment options, each a type and a media, once.
    { catalogueVersion: CATALOGUE, products: ['SIM_ALL_DAY'], fulfillmentOptions: [] },
    { catalogueVersion: CATALOGUE, products: ['SIM_ALL_DAY'], fulfillmentOptions: [{ type: 'ETICKET' }] },
    { catalogueVersion: CATALOGUE, products: ['SIM_ALL_DAY'], fulfillmentOptions: [OPTIONS[0], OPTIONS[0]] },
    { catalogueVersion: CATALOGUE, products: ['SIM_ALL_DAY'], fulfillmentOptions: 'ETICKET' },
  ]) {
    assert.throws(() => checkProvider('zeta', { ...base, directBooking: wrong }), /directBooking/, JSON.stringify(wrong));
  }
  assert.deepEqual(checkProvider('zeta', base).directBooking, zeta.directBooking);
  assert.equal(checkProvider('zeta', { ...base, directBooking: undefined }).directBooking, undefined);
  // #1636: none named is an e-ticket in PDF, the offers' own default.
  assert.deepEqual(checkProvider('zeta', { ...base, directBooking: { catalogueVersion: CATALOGUE, products: ['SIM_ALL_DAY'] } }).directBooking.fulfillmentOptions, [OPTIONS[0]]);
});

test('#1528: a fare delivery is named only by a profile that sells fares, as a short text', () => {
  const base = JSON.parse(fs.readFileSync(path.join(PROVIDERS_DIR, 'zeta.json'), 'utf8'));
  const products = base.directBooking.products;
  for (const fareDeliveryId of ['', 'x'.repeat(41), 7]) {
    assert.throws(() => checkProvider('zeta', { ...base, directBooking: { catalogueVersion: CATALOGUE, products, fareDeliveryId } }), /directBooking/, String(fareDeliveryId));
  }
  assert.throws(() => checkProvider('zeta', { ...base, fares: undefined }), /directBooking/);
  const withoutFares = checkProvider('zeta', { ...base, directBooking: { catalogueVersion: CATALOGUE, products } });
  assert.equal(withoutFares.directBooking.fareDeliveryId, undefined);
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

test('an offer made for a direct booking is counted with the trip and the passengers it is remembered with', async () => {
  const kept = createStore({ limits: { offer: 100, trip: 100, booking: 100, fulfillment: 100, idempotency: 100 }, ttlMs: 3600000 });
  const puts = [];
  const counting = {
    ...kept,
    put(kind, scope, id, value, chars) {
      puts.push({ kind, value, chars });
      kept.put(kind, scope, id, value, chars);
    },
  };
  const other = await startSimulator({ store: counting });
  try {
    const res = await call(other.base, await tokenFor(other.base, 'zeta', SECRETS.zeta[0]), 'POST', '/zeta/bookings', directBody([await regional()]));
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const made = puts.filter((p) => p.kind === 'offer');
    assert.equal(made.length, 1);
    const [{ value, chars }] = made;
    assert.equal(value.trips.length, 1);
    assert.ok(Math.abs(chars - (charsOf(value.offer) + charsOf(value.trips) + charsOf(value.passengers))) < 1, `${chars} counted`);
  } finally {
    await other.close();
  }
});

test('a direct booking may go with offers asked first', async () => {
  const offers = await call(sim.base, token, 'POST', '/zeta/offers', { tripSpecifications: [TRIP], anonymousPassengerSpecifications: anonymous, offerSearchCriteria: { currency: 'EUR' } });
  const offer = offers.body.offers[0];
  const res = await call(sim.base, token, 'POST', '/zeta/bookings', directBody([await singleRide()], { offers: [{ offerId: offer.offerId, passengerRefs: ['00001'] }] }));
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.booking.bookedOffers.length, 2);
});

test('#1636: another price in a pre-booking is booked at the price that applies, and the change is said', async () => {
  const spec = await singleRide();
  const wrong = { ...spec.price, amount: spec.price.amount + 10 };
  const res = await call(sim.base, token, 'POST', '/zeta/bookings', directBody([{ ...spec, price: wrong }]));
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual(res.body.booking.provisionalPrice, spec.price);
  assert.deepEqual(res.body.booking.bookedOffers[0].admissions[0].price, spec.price);
  assert.equal(res.body.problems.length, 1);
  const [problem] = res.body.problems;
  assert.equal(problem.code, PRICE_CHANGE);
  assert.deepEqual(problem.pointers, [{ requestPointer: '/offerSpecifications/0/price' }]);
  const applicable = `${(spec.price.amount / 100).toFixed(2)} EUR`;
  assert.ok(problem.detail.includes(`is ${applicable}, not ${(wrong.amount / 100).toFixed(2)} EUR: booked at ${applicable}`), problem.detail);
  // The same price in another scale is the same price: nothing is said.
  const scaled = { ...spec.price, amount: spec.price.amount * 10, scale: 3 };
  const same = await call(sim.base, token, 'POST', '/zeta/bookings', directBody([{ ...spec, price: scaled }]));
  assert.equal(same.status, 200);
  assert.equal(same.body.problems, undefined);
});

test('#1636: a pre-booking may leave the price out: it is booked at the price that applies, in the provider\'s own currency', async () => {
  const { price, ...spec } = await singleRide();
  assert.equal(price.currency, 'EUR');
  const res = await call(sim.base, token, 'POST', '/zeta/bookings', directBody([spec]));
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const own = await call(sim.base, token, 'POST', '/zeta/offers', { nonTripSearchCriteria: WHERE, anonymousPassengerSpecifications: anonymous });
  const ownPrice = own.body.offers.find((o) => o.admissionOfferParts.every((p) => p.summaryProductId === SINGLE_RIDE)).offerSummary.minimalPrice;
  assert.equal(ownPrice.currency, 'NOK');
  assert.deepEqual(res.body.booking.provisionalPrice, ownPrice);
  assert.equal(res.body.problems, undefined);
  // A sale already paid must name it: it is what the customer paid.
  const paid = await call(sim.base, token, 'POST', '/zeta/bookings', directBody([spec], { usedPaymentMethods: [{ type: 'CARD' }] }));
  assert.equal(paid.status, 400);
  assert.equal(paid.body.code, 'VALIDATION_ERROR');
  assert.deepEqual(paid.body.pointers, [{ requestPointer: '/offerSpecifications/0/price' }]);
  assert.ok(paid.body.detail.includes('sale already paid'), paid.body.detail);
});

test('#1636: GET /products names the fulfilment options of the products sold directly; a direct booking asks one of them', async () => {
  const products = (await call(sim.base, token, 'GET', '/zeta/products')).body.products;
  const direct = products.filter((p) => zeta.directBooking.products.includes(p.code));
  assert.ok(direct.length > 0);
  for (const p of direct) assert.deepEqual(p.fulfillmentOptions, OPTIONS, p.id);
  for (const p of products.filter((q) => !zeta.directBooking.products.includes(q.code))) assert.equal(p.fulfillmentOptions, undefined, p.id);
  // A provider of a released version answers no direct booking: its products name none.
  const gammaProducts = (await call(sim.base, await tokenFor(sim.base, 'gamma', SECRETS.gamma[0]), 'GET', '/gamma/products')).body.products;
  assert.ok(gammaProducts.every((p) => p.fulfillmentOptions === undefined));
  const spec = await singleRide({ requestedFulfillmentOptions: [OPTIONS[1]] });
  const res = await call(sim.base, token, 'POST', '/zeta/bookings', directBody([spec]));
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual(res.body.booking.bookedOffers[0].admissions[0].availableFulfillmentOptions, [OPTIONS[1]]);
});

test('#1636: a fulfilment option the product does not have is refused, naming those it has', async () => {
  const spec = await singleRide({ requestedFulfillmentOptions: [OPTIONS[0], { type: 'CIT_PAPER', media: 'RCT2' }] });
  const res = await call(sim.base, token, 'POST', '/zeta/bookings', directBody([spec]));
  assert.equal(res.status, 400);
  assert.equal(res.body.code, 'FULFILLMENT_OPTION_NOT_AVAILABLE');
  assert.deepEqual(res.body.pointers, [{ requestPointer: '/offerSpecifications/0/requestedFulfillmentOptions/1' }]);
  assert.ok(res.body.detail.includes('ETICKET RETAILER_APP'), res.body.detail);
  for (const asked of [[], [{ type: 'ETICKET' }], 'ETICKET']) {
    const wrong = await call(sim.base, token, 'POST', '/zeta/bookings', directBody([{ ...spec, requestedFulfillmentOptions: asked }]));
    assert.equal(wrong.status, 400, JSON.stringify(asked));
    assert.equal(wrong.body.code, 'VALIDATION_ERROR');
  }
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

// ── #1528: fares described, and Flow 1 (a booking already sold) ────────────

const { fareRefOf } = require('../src/osdm/directBooking');

const SECTION = { startPlace: stop('urn:uic:stn:0000001'), endPlace: stop('urn:uic:stn:0000003') };
const SECOND_PASSENGER = { ...PASSENGERS[0], externalRef: '00002', detail: { ...PASSENGERS[0].detail, firstName: 'Billie' } };
const TWO = [...anonymous, { externalRef: '00002', type: 'PERSON', dateOfBirth: '1990-01-15' }];

// The fares POST /offers gives for the trip's section, by cluster and class:
// what a retailer's copy of the fare delivery holds when it is up to date.
async function offeredFares(passengers = anonymous) {
  const res = await call(sim.base, token, 'POST', '/zeta/offers', {
    tripSpecifications: [TRIP],
    requestedSections: [SECTION],
    anonymousPassengerSpecifications: passengers,
    offerSearchCriteria: { requestedOfferParts: ['FARE_ADMISSION'], travelClasses: ['FIRST', 'SECOND'] },
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body.offers.filter((o) => Array.isArray(o.fares) && o.fares.length > 0);
}
const fareOfOffer = (offers, cluster, travelClass, ref = '00001') => offers
  .map((o) => o.fares.find((f) => f.combinationConstraint[0].referenceCluster === cluster && f.travelClass === travelClass && f.passengerRefs[0] === ref))
  .find(Boolean);
// #1636: a fare described names its delivery, its passenger and its price;
// no section (the fare and the trip fix it).
const described = (fare, ref = '00001', overrides = {}) => ({ fareRef: fareRefOf(fare), catalogueVersion: FARE_DELIVERY, passengerRefs: [ref], price: fare.prices[0], ...overrides });

async function fareSpec(overrides = {}) {
  const fare = fareOfOffer(await offeredFares(), 'FULL_FLEX', 'SECOND');
  assert.ok(fare, 'zeta sells a full flex second class fare there');
  return { tripSpecification: TRIP, fareSpecifications: [described(fare)], ...overrides };
}

test('#1528: a fare described is pre-booked as the fare POST /offers gives, then confirmed and refunded', async () => {
  const spec = await fareSpec();
  const [asked] = spec.fareSpecifications;
  assert.match(asked.fareRef, /^SIM-T\d+-\d+-\d+-SECOND-FULL_FLEX$/);
  const res = await call(sim.base, token, 'POST', '/zeta/bookings', directBody([spec]));
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const { booking } = res.body;
  assert.equal(res.body.problems, undefined);
  assert.equal(booking.bookedOffers.length, 1);
  const [fare] = booking.bookedOffers[0].fares;
  assert.equal(fareRefOf(fare), asked.fareRef);
  assert.deepEqual(fare.prices[0], asked.price);
  assert.equal(fare.status, 'PREBOOKED');
  // #1636: the section is the trip's, from its first stop place to its last.
  assert.deepEqual(fare.coveredSection, SECTION);
  assert.deepEqual(booking.provisionalPrice, asked.price);
  assert.equal(booking.trips.length, 1);
  assert.equal(booking.paymentMethods, undefined);
  assert.equal((await call(sim.base, token, 'POST', `/zeta/bookings/${booking.id}/fulfillments`, {})).status, 200);
  const read = (await call(sim.base, token, 'GET', `/zeta/bookings/${booking.id}`)).body.booking;
  assert.equal(read.bookedOffers[0].fares[0].status, 'FULFILLED');
  const refund = await call(sim.base, token, 'POST', `/zeta/bookings/${booking.id}/refund-offers`, { fulfillmentIds: read.fulfillments.map((f) => f.id) });
  assert.equal(refund.status, 200, JSON.stringify(refund.body));
});

test('#1636: a fare price that is not the fare\'s is booked at the fare\'s in a pre-booking, said at that fare; refused when already paid', async () => {
  const spec = await fareSpec();
  const right = spec.fareSpecifications[0].price;
  const wrong = { ...right, amount: right.amount - 100 };
  const wrongSpec = { ...spec, fareSpecifications: [{ ...spec.fareSpecifications[0], price: wrong }] };
  const changed = await call(sim.base, token, 'POST', '/zeta/bookings', directBody([wrongSpec]));
  assert.equal(changed.status, 200, JSON.stringify(changed.body));
  assert.deepEqual(changed.body.booking.bookedOffers[0].fares[0].prices[0], right);
  assert.equal(changed.body.problems.length, 1);
  assert.equal(changed.body.problems[0].code, PRICE_CHANGE);
  assert.deepEqual(changed.body.problems[0].pointers, [{ requestPointer: '/offerSpecifications/0/fareSpecifications/0/price' }]);
  const paid = await call(sim.base, token, 'POST', '/zeta/bookings', directBody([wrongSpec], { usedPaymentMethods: [{ type: 'CASH' }] }));
  assert.equal(paid.status, 400);
  assert.equal(paid.body.code, 'PRICE_NOT_APPLICABLE');
  assert.deepEqual(paid.body.pointers, [{ requestPointer: '/offerSpecifications/0/fareSpecifications/0/price' }]);
  assert.ok(paid.body.detail.includes(`${(right.amount / 100).toFixed(2)} ${right.currency}`), paid.body.detail);
  // A fare's price left out: booked at the fare's in a pre-booking; a sale already paid names it.
  const { price, ...priceless } = spec.fareSpecifications[0];
  assert.deepEqual(price, right);
  const left = await call(sim.base, token, 'POST', '/zeta/bookings', directBody([{ ...spec, fareSpecifications: [priceless] }]));
  assert.equal(left.status, 200, JSON.stringify(left.body));
  assert.deepEqual(left.body.booking.provisionalPrice, right);
  const leftPaid = await call(sim.base, token, 'POST', '/zeta/bookings', directBody([{ ...spec, fareSpecifications: [priceless] }], { usedPaymentMethods: [{ type: 'CASH' }] }));
  assert.equal(leftPaid.status, 400);
  assert.deepEqual(leftPaid.body.pointers, [{ requestPointer: '/offerSpecifications/0/fareSpecifications/0/price' }]);
});

test('#1636: each fare names its delivery, refused first when outdated; the product catalogue is not a fare delivery', async () => {
  const spec = await fareSpec();
  for (const version of ['SIM-FARE-DELIVERY-2026-11', CATALOGUE]) {
    const fares = [{ ...spec.fareSpecifications[0], catalogueVersion: version, price: { ...spec.fareSpecifications[0].price, amount: 1 } }];
    const res = await call(sim.base, token, 'POST', '/zeta/bookings', directBody([{ ...spec, fareSpecifications: fares }]));
    assert.equal(res.status, 400, version);
    assert.equal(res.body.code, 'CATALOGUE_VERSION_OUTDATED');
    assert.ok(res.body.detail.includes(FARE_DELIVERY) && res.body.detail.includes('fare delivery'), res.body.detail);
    assert.deepEqual(res.body.pointers, [{ requestPointer: '/offerSpecifications/0/fareSpecifications/0/catalogueVersion' }]);
  }
});

test('#1528: a fare the delivery does not hold is refused, naming the fares there', async () => {
  const spec = await fareSpec();
  const res = await call(sim.base, token, 'POST', '/zeta/bookings', directBody([{ ...spec, fareSpecifications: [{ ...spec.fareSpecifications[0], fareRef: 'SIM-T00-0-0-SECOND-FULL_FLEX' }] }]));
  assert.equal(res.status, 400);
  assert.equal(res.body.code, 'FARE_NOT_FOUND');
  assert.deepEqual(res.body.pointers, [{ requestPointer: '/offerSpecifications/0/fareSpecifications/0/fareRef' }]);
  assert.ok(res.body.detail.includes(spec.fareSpecifications[0].fareRef), res.body.detail);
});

test('#1528: fares of two clusters are not one offer; two passengers of one cluster are', async () => {
  const offers = await offeredFares(TWO);
  const full = [fareOfOffer(offers, 'FULL_FLEX', 'SECOND', '00001'), fareOfOffer(offers, 'FULL_FLEX', 'SECOND', '00002')];
  const spec = (fares) => ({ tripSpecification: TRIP, fareSpecifications: fares.map((f, i) => described(f, TWO[i].externalRef)) });
  const passengers = { passengerSpecifications: [PASSENGERS[0], SECOND_PASSENGER] };
  const together = await call(sim.base, token, 'POST', '/zeta/bookings', directBody([spec(full)], passengers));
  assert.equal(together.status, 200, JSON.stringify(together.body));
  assert.equal(together.body.booking.bookedOffers[0].fares.length, 2);
  const mixed = [full[0], fareOfOffer(offers, 'SEMI_FLEX', 'SECOND', '00002')];
  const apart = await call(sim.base, token, 'POST', '/zeta/bookings', directBody([spec(mixed)], passengers));
  assert.equal(apart.status, 400);
  assert.equal(apart.body.code, 'DIRECT_BOOKING_NOT_OFFERED');
});

test('#1636: a fare description that does not read, or gives what the fare form leaves to each fare, is refused, naming what is wrong', async () => {
  const spec = await fareSpec();
  const [fare] = spec.fareSpecifications;
  const cases = [
    [{ ...spec, productId: ALL_DAY }, 'either a product (productId) or fares'],
    [{ ...spec, fareSpecifications: undefined }, 'either a product (productId) or fares'],
    [{ ...spec, tripSpecification: undefined }, 'tripSpecification must name the trip'],
    [{ ...spec, nonTripSearchCriteria: WHERE }, 'fares are sold for a trip'],
    [{ ...spec, passengerRefs: ['00001'] }, 'passengerRefs is not part of the fare form'],
    [{ ...spec, price: fare.price }, 'price is not part of the fare form'],
    [{ ...spec, catalogueVersion: FARE_DELIVERY }, 'catalogueVersion is not part of the fare form'],
    [{ ...spec, fareSpecifications: [] }, 'must hold 1 to'],
    [{ ...spec, fareSpecifications: [{ ...fare, fareRef: '' }] }, 'fareRef must name a fare'],
    [{ ...spec, fareSpecifications: [{ ...fare, catalogueVersion: undefined }] }, 'catalogueVersion must name the fare delivery'],
    [{ ...spec, fareSpecifications: [{ ...fare, section: SECTION }] }, 'section is not part of the fare form'],
    [{ ...spec, fareSpecifications: [{ ...fare, passengerRefs: ['00001', '00002'] }] }, 'must name one passenger'],
    [{ ...spec, fareSpecifications: [{ ...fare, passengerRefs: ['00009'] }] }, 'is not the externalRef of a passengerSpecification'],
    [{ ...spec, fareSpecifications: [{ ...fare, price: { amount: 'x', currency: 'NOK' } }] }, 'price must be a Price'],
    [{ ...spec, fareSpecifications: [fare, fare] }, 'one fare: "00001" has more'],
    [{ ...spec, tripSpecification: { legs: [] } }, 'must name the stop places'],
  ];
  for (const [wrong, words] of cases) {
    const res = await call(sim.base, token, 'POST', '/zeta/bookings', directBody([wrong]));
    assert.equal(res.status, 400, words);
    assert.ok(res.body.detail.includes(words), `${words}: ${res.body.detail}`);
  }
});

test('#1636: fares may ask a fulfilment option of those the provider issues directly', async () => {
  const spec = await fareSpec();
  assert.equal((await call(sim.base, token, 'POST', '/zeta/bookings', directBody([{ ...spec, requestedFulfillmentOptions: [OPTIONS[1]] }]))).status, 200);
  const res = await call(sim.base, token, 'POST', '/zeta/bookings', directBody([{ ...spec, requestedFulfillmentOptions: [{ type: 'CIT_PAPER', media: 'RCT2' }] }]));
  assert.equal(res.status, 400);
  assert.equal(res.body.code, 'FULFILLMENT_OPTION_NOT_AVAILABLE');
});

test('#1528, Flow 1: a booking already paid is created confirmed and issued, stating how it was paid', async () => {
  const paid = [{ type: 'CARD', transactionId: 'SHOP-0001' }];
  const res = await call(sim.base, token, 'POST', '/zeta/bookings', directBody([await singleRide()], { usedPaymentMethods: paid }));
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const { booking } = res.body;
  assert.equal(booking.bookedOffers[0].admissions[0].status, 'FULFILLED');
  assert.ok(booking.fulfillments.length > 0);
  assert.deepEqual(booking.paymentMethods, paid);
  assert.deepEqual(booking.confirmedPrice, booking.bookedOffers[0].admissions[0].price);
  // Confirming it again changes nothing: the same fulfilments, each read by its id.
  const again = await call(sim.base, token, 'POST', `/zeta/bookings/${booking.id}/fulfillments`, {});
  assert.deepEqual(again.body.fulfillments.map((f) => f.id), booking.fulfillments.map((f) => f.id));
  assert.equal((await call(sim.base, token, 'GET', `/zeta/fulfillments/${booking.fulfillments[0].id}`)).status, 200);
});

test('#1528, Flow 1: fares already paid are issued in the same call', async () => {
  const res = await call(sim.base, token, 'POST', '/zeta/bookings', directBody([await fareSpec()], { usedPaymentMethods: [{ type: 'CASH' }] }));
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.booking.bookedOffers[0].fares[0].status, 'FULFILLED');
  assert.ok(res.body.booking.fulfillments.length > 0);
  assert.deepEqual(res.body.booking.paymentMethods, [{ type: 'CASH' }]);
});

test('#1528, Flow 1: a payment named without a description, or that does not read, is refused; so is a wrong description', async () => {
  const ride = await singleRide();
  const alone = await call(sim.base, token, 'POST', '/zeta/bookings', { passengerSpecifications: PASSENGERS, purchaser: PURCHASER, offers: [], usedPaymentMethods: [{ type: 'CARD' }] });
  assert.equal(alone.status, 400);
  assert.ok(alone.body.detail.includes('needs offerSpecifications'), alone.body.detail);
  for (const methods of [[], [{}], [{ type: '' }], 'CARD', Array.from({ length: 5 }, () => ({ type: 'CARD' }))]) {
    const res = await call(sim.base, token, 'POST', '/zeta/bookings', directBody([ride], { usedPaymentMethods: methods }));
    assert.equal(res.status, 400, JSON.stringify(methods));
    assert.ok(res.body.pointers?.[0]?.requestPointer?.startsWith('/usedPaymentMethods'), JSON.stringify(res.body));
  }
  const wrongPrice = await call(sim.base, token, 'POST', '/zeta/bookings', directBody([{ ...ride, price: { ...ride.price, amount: ride.price.amount + 1 } }], { usedPaymentMethods: [{ type: 'CARD' }] }));
  assert.equal(wrongPrice.status, 400);
  assert.equal(wrongPrice.body.code, 'PRICE_NOT_APPLICABLE');
});

test('#1528: a provider naming no fare delivery sells no fare directly, whatever version is named', () => {
  const { offersOfSpecifications } = require('../src/osdm/directBooking');
  const { buildOfferCollection, productsOf } = require('../src/osdm/offers');
  const { fareDeliveryId, ...withoutFares } = zeta.directBooking;
  assert.equal(fareDeliveryId, FARE_DELIVERY);
  const provider = { ...zeta, directBooking: withoutFares };
  const price = { amount: 126260, currency: 'NOK', scale: 2 };
  const spec = { tripSpecification: TRIP, fareSpecifications: [{ fareRef: 'ANY', catalogueVersion: FARE_DELIVERY, passengerRefs: ['00001'], price }] };
  assert.throws(() => offersOfSpecifications(directBody([spec]), provider, Date.now(), { buildOfferCollection, productsOf, known: {} }),
    (e) => e.status === 400 && e.code === 'DIRECT_BOOKING_NOT_ALLOWED' && /no fare without an offer asked first/.test(e.detail));
});
