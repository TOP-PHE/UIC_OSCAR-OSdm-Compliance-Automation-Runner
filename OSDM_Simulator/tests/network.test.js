// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

// #1539: an urban network sold without a trip, on the model of Île-de-France
// Mobilités: its stop places (IDFM's register ids), its fare zones, and
// products chosen by mode, airport station, duration and age. Answered by
// POST /offers on every provider, booked directly on zeta (#1524).

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { checkProvider } = require('../src/config');
const network = require('../src/osdm/network');
const { SECRETS, loadAllProviders, startSimulator, tokenFor, call } = require('./helpers');

const providers = loadAllProviders();
const zeta = providers.get('zeta');
const net = zeta.network;
const REAL = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'eta', 'zeta'];
const CATALOGUE = 'SIM-CATALOGUE-2026-12';
// The tests' clock: 2026-11-02 at 09:00 UTC (helpers.js).
const DAY = '2026-11-03';
const DEFENSE = 'urn:x_idfm:zdc:71517';
const DEFENSE_RAIL = 'urn:x_idfm:zda:470549';
const DEFENSE_TRAM = 'urn:x_idfm:zda:462395';
const CHATELET = 'urn:x_idfm:zdc:71264';
const LES_HALLES = 'urn:x_idfm:zdc:474151';
const LES_HALLES_RAIL = 'urn:x_idfm:zda:45102';
const VERSAILLES = 'urn:x_idfm:zdc:71045';
const VERSAILLES_TRAM = 'urn:x_idfm:zda:473705';
const CDG2 = 'urn:x_idfm:zdc:73699';
const METRO = 'ZETA-PRD-SIM_IDF_METRO_TRAIN_RER-SECOND';
const BUS_TRAM = 'ZETA-PRD-SIM_IDF_BUS_TRAM-SECOND';
const AIRPORT = 'ZETA-PRD-SIM_IDF_AIRPORT-SECOND';
const DAY_PASS = 'ZETA-PRD-SIM_IDF_DAY_PASS-SECOND';
const AUTHORITY = 'urn:x_osdm_simulator:authority:sim-idf';
const ZONES = [1, 2, 3, 4, 5].map((n) => ({ id: `SIM-IDF-ZONE-${n}`, carrier: AUTHORITY }));

const stop = (stopPlaceRef) => ({ objectType: 'StopPlaceRef', stopPlaceRef });
const between = (a, b, validFrom = `${DAY}T08:00:00+01:00`) => ({ validFrom, places: [stop(a), stop(b)] });
const inZones = (zones, validFrom = `${DAY}T00:00:00+01:00`) => ({ validFrom, zones });
const adult = { externalRef: 'A', type: 'PERSON', dateOfBirth: '1990-01-15' };
const child8 = { externalRef: 'C8', type: 'PERSON', dateOfBirth: '2018-05-01' };
const child3 = { externalRef: 'C3', type: 'PERSON', dateOfBirth: '2023-05-01' };
const euros = (amount) => ({ amount, currency: 'EUR', scale: 2 });
const detail = { firstName: 'Alex', lastName: 'Example', contact: { email: 'alex.example@example.org', phoneNumber: '+33199000001' } };
const PURCHASER = { detail: { firstName: 'Paula', lastName: 'Purchaser', contact: { email: 'paula.purchaser@example.org', phoneNumber: '+33199000010' } } };

let sim;
const tokens = {};
before(async () => {
  sim = await startSimulator();
  for (const key of REAL) tokens[key] = await tokenFor(sim.base, key, SECRETS[key][0]);
});
after(async () => { await sim.close(); });

const offers = (key, where, passengers = [adult], criteria = { currency: 'EUR' }) => call(sim.base, tokens[key], 'POST', `/${key}/offers`,
  { nonTripSearchCriteria: where, anonymousPassengerSpecifications: passengers, offerSearchCriteria: criteria });
const productsOf = (body) => body.offers.map((o) => o.admissionOfferParts[0].summaryProductId);
const book = (specs, passengers = [adult], extra = {}) => call(sim.base, tokens.zeta, 'POST', '/zeta/bookings', {
  offerSpecifications: specs,
  passengerSpecifications: passengers.map((p) => ({ ...p, detail })),
  purchaser: PURCHASER,
  ...extra,
});
const spec = (productId, where, amount, passengerRefs = ['A']) => ({ productId, nonTripSearchCriteria: where, passengerRefs, price: euros(amount), catalogueVersion: CATALOGUE });

test('every profile holds the same network, read from IDFM\'s register, with its products sold directly (#824)', () => {
  for (const key of REAL) assert.deepEqual(providers.get(key).network, net, key);
  assert.equal(providers.get('plain').network, undefined);
  assert.match(net.source, /Référentiel des arrêts.*Licence Ouverte v2\.0/);
  assert.deepEqual(net.places.map((p) => [p.id, p.fareZone]), [[DEFENSE, 3], [CHATELET, 1], [LES_HALLES, 1], [VERSAILLES, 1], [CDG2, 5]]);
  for (const code of net.products.map((p) => p.code)) assert.ok(zeta.directBooking.products.includes(code), code);
});

test('a network that does not read stops the start', () => {
  const raw = JSON.parse(JSON.stringify({ ...require('../providers/zeta.json'), network: undefined }));
  const base = require('../providers/zeta.json');
  const wrongs = [
    { ...base.network, places: [{ ...base.network.places[0], id: 'urn:uic:stn:0000001' }, base.network.places[1]] },
    { ...base.network, places: [base.network.places[0], { ...base.network.places[1], stops: [{ id: 'urn:x_idfm:zda:1', name: 'X', mode: 'FERRY' }] }] },
    { ...base.network, places: [base.network.places[0], base.network.places[0]] },
    { ...base.network, products: [{ ...base.network.products[0], airports: 'SOMETIMES' }] },
    { ...base.network, products: [{ ...base.network.products[0], modes: [] }] },
    { ...base.network, ages: { freeUnder: 12, reducedUnder: 10 } },
    { ...base.network, currency: 'euro' },
    { ...base.network, authority: 'sim-idf' },
  ];
  for (const wrong of wrongs) {
    assert.throws(() => checkProvider('zeta', { ...raw, network: wrong, directBooking: { ...base.directBooking, products: ['SIM_SINGLE_RIDE'] } }), /network/);
  }
  // Without a network, its products cannot be sold directly.
  assert.throws(() => checkProvider('zeta', { ...raw, directBooking: base.directBooking }), /directBooking/);
});

test('the mode chooses the ticket: from La Défense to Châtelet - Les Halles (RER only), the metro, train and RER ticket', async () => {
  const res = await offers('zeta', between(DEFENSE, LES_HALLES));
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual(productsOf(res.body), [METRO]);
  const [offer] = res.body.offers;
  assert.deepEqual(offer.offerSummary.minimalPrice, euros(255));
  const [part] = offer.admissionOfferParts;
  assert.equal(part.validFrom, `${DAY}T08:00:00+01:00`);
  assert.equal(part.validUntil, `${DAY}T10:00:00+01:00`);
  assert.deepEqual(part.regionalValidities[0].route.routeItemList.map((i) => i.station.id), [DEFENSE, LES_HALLES]);
  assert.equal(part.refundable, 'NO');
  assert.equal(res.body.problems, undefined);
});

test('two interchanges with both kinds of stop get both tickets; one mode\'s stop places keep to that mode', async () => {
  const both = await offers('zeta', between(DEFENSE, VERSAILLES));
  assert.deepEqual(productsOf(both.body), [METRO, BUS_TRAM]);
  assert.deepEqual(both.body.offers.map((o) => o.offerSummary.minimalPrice.amount), [255, 205]);
  const tram = await offers('zeta', between(DEFENSE_TRAM, VERSAILLES_TRAM));
  assert.deepEqual(productsOf(tram.body), [BUS_TRAM]);
  const rail = await offers('zeta', between(DEFENSE_RAIL, VERSAILLES_TRAM));
  assert.equal(rail.status, 200);
  assert.deepEqual(rail.body.offers, []);
  assert.equal(rail.body.problems[0].code, 'OFFER_NO_RESULTS');
  assert.match(rail.body.problems[0].detail, /valid on bus, tram only/);
});

test('an airport station: the airport ticket only; the metro, train and RER ticket says why it is not sold', async () => {
  const res = await offers('zeta', between(DEFENSE, CDG2));
  assert.deepEqual(productsOf(res.body), [AIRPORT]);
  assert.equal(res.body.offers[0].offerSummary.minimalPrice.amount, 1400);
  const refused = await book([spec(METRO, between(DEFENSE, CDG2), 255)]);
  assert.equal(refused.status, 400);
  assert.equal(refused.body.code, 'DIRECT_BOOKING_NOT_OFFERED');
  assert.match(refused.body.detail, /not valid at an airport station \(Aéroport Charles de Gaulle 2 \(Terminal 2\)\): the airport ticket is/);
  const noAirport = await book([spec(AIRPORT, between(DEFENSE, LES_HALLES), 1400)]);
  assert.match(noAirport.body.detail, /sold to or from an airport station only/);
});

test('the day pass is sold in the zones, for the whole region, at most 6 days ahead and never for a past day', async () => {
  const res = await offers('zeta', inZones([ZONES[2]]));
  assert.deepEqual(productsOf(res.body), [DAY_PASS]);
  const [part] = res.body.offers[0].admissionOfferParts;
  assert.equal(part.validFrom, `${DAY}T00:00:00+01:00`);
  assert.equal(part.validUntil, '2026-11-04T00:00:00+01:00');
  assert.deepEqual(part.regionalValidities.map((v) => v.zone.zoneIds[0]), [201, 202, 203, 204, 205]);
  assert.ok(part.regionalValidities.every((v) => v.zone.carrier === AUTHORITY));
  assert.equal(part.refundable, 'WITH_CONDITION');
  const ahead = await offers('zeta', inZones(ZONES, '2026-11-12T00:00:00+01:00'));
  assert.deepEqual(ahead.body.offers, []);
  assert.match(ahead.body.problems[0].detail, /at most 6 days ahead: 2026-11-12 is 10 days ahead/);
  const past = await offers('zeta', inZones(ZONES, '2026-11-01T00:00:00+01:00'));
  assert.match(past.body.problems[0].detail, /a day already past \(2026-11-01\)/);
  // A single ticket is not sold in zones, nor the day pass between stop places.
  const wrongKind = await book([spec(METRO, inZones(ZONES), 255)]);
  assert.match(wrongKind.body.detail, /between two stop places, not in zones/);
  const passBetween = await book([spec(DAY_PASS, between(DEFENSE, CHATELET), 1230)]);
  assert.match(passBetween.body.detail, /for the zones, not between stop places/);
});

test('the age on the day: free under 4, the reduced price from 4 to 9', async () => {
  const res = await offers('zeta', between(DEFENSE, CHATELET), [adult, child8, child3]);
  const [metro] = res.body.offers;
  assert.deepEqual(metro.admissionOfferParts.map((p) => p.price.amount), [255, 130, 0]);
  assert.deepEqual(metro.offerSummary.minimalPrice, euros(385));
  // The types of gamma's age bands, which the family's passenger list expects.
  assert.deepEqual(metro.admissionOfferParts.map((p) => p.appliedPassengerTypes[0].type), ['ADULT', 'CHILD', 'YOUNG_CHILD']);
  // The day pass has no reduced price: the child pays the full price and is named no type.
  const pass = await offers('zeta', inZones(ZONES), [adult, child8]);
  assert.deepEqual(pass.body.offers[0].admissionOfferParts.map((p) => p.price.amount), [1230, 1230]);
  assert.deepEqual(pass.body.offers[0].admissionOfferParts.map((p) => p.appliedPassengerTypes?.[0].type), ['ADULT', undefined]);
  // Without a date of birth, the full price, and no type.
  const unknown = await offers('zeta', between(DEFENSE, CHATELET), [{ externalRef: 'X', type: 'PERSON' }]);
  assert.equal(unknown.body.offers[0].offerSummary.minimalPrice.amount, 255);
  assert.equal(unknown.body.offers[0].admissionOfferParts[0].appliedPassengerTypes, undefined);
});

test('booked directly on zeta: each ticket at its price, confirmed as any booking', async () => {
  const cases = [
    [spec(METRO, between(DEFENSE, LES_HALLES), 255)],
    [spec(METRO, between(DEFENSE, CHATELET), 255)],
    [spec(BUS_TRAM, between(DEFENSE_TRAM, VERSAILLES_TRAM), 205)],
    [spec(AIRPORT, between(DEFENSE, CDG2), 1400)],
    [spec(DAY_PASS, inZones(ZONES), 1230)],
  ];
  for (const specs of cases) {
    const res = await book(specs);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const [admission] = res.body.booking.bookedOffers[0].admissions;
    assert.equal(admission.summaryProductId, specs[0].productId);
    assert.deepEqual(admission.price, specs[0].price);
    const confirmed = await call(sim.base, tokens.zeta, 'POST', `/zeta/bookings/${res.body.booking.id}/fulfillments`, {});
    assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
  }
  const family = await book([spec(METRO, between(DEFENSE, LES_HALLES), 385, ['A', 'C8', 'C3'])], [adult, child8, child3]);
  assert.equal(family.status, 200, JSON.stringify(family.body));
  assert.deepEqual(family.body.booking.provisionalPrice, euros(385));
});

test('#1636: the old ticket price (2.50) is booked at 2.55 and said in a pre-booking, refused when already paid; a product on a stop place of another mode is refused', async () => {
  const price = await book([spec(METRO, between(DEFENSE, LES_HALLES), 250)]);
  assert.equal(price.status, 200, JSON.stringify(price.body));
  assert.deepEqual(price.body.booking.provisionalPrice, euros(255));
  assert.equal(price.body.problems[0].code, 'urn:uic:problem:OFFER_PART_PRICE_CHANGE');
  assert.match(price.body.problems[0].detail, /2\.55 EUR, not 2\.50 EUR: booked at 2\.55 EUR/);
  const paid = await book([spec(METRO, between(DEFENSE, LES_HALLES), 250)], [adult], { usedPaymentMethods: [{ type: 'CARD' }] });
  assert.equal(paid.body.code, 'PRICE_NOT_APPLICABLE');
  assert.match(paid.body.detail, /2\.55 EUR, not 2\.50 EUR/);
  // No price: the network's own, in euros.
  const { price: _left, ...priceless } = spec(METRO, between(DEFENSE, LES_HALLES), 255);
  const left = await book([priceless]);
  assert.equal(left.status, 200, JSON.stringify(left.body));
  assert.deepEqual(left.body.booking.provisionalPrice, euros(255));
  const mode = await book([spec(BUS_TRAM, between(DEFENSE_RAIL, LES_HALLES_RAIL), 205)]);
  assert.equal(mode.body.code, 'DIRECT_BOOKING_NOT_OFFERED');
  assert.match(mode.body.detail, /valid on bus, tram only; La Défense \(urn:x_idfm:zda:470549\) is asked for train and RER/);
  assert.deepEqual(mode.body.pointers, [{ requestPointer: '/offerSpecifications/0' }]);
});

test('requests the network does not take are refused, naming what is wrong', async () => {
  const refusal = async (where, criteria = { currency: 'EUR' }) => {
    const res = await offers('zeta', where, [adult], criteria);
    assert.equal(res.status, 400, JSON.stringify(res.body));
    return res.body;
  };
  assert.match((await refusal({ places: [stop(DEFENSE), stop('urn:uic:stn:0000040')] })).detail, /cannot be asked with others/);
  assert.match((await refusal({ places: [stop(DEFENSE), stop(CHATELET), stop(CDG2)] })).detail, /between two stop places \(3 named\)/);
  assert.match((await refusal({ places: [stop(DEFENSE), stop('urn:x_idfm:zdc:1')] })).detail, /is not a stop place of the Simulated Île-de-France network/);
  assert.match((await refusal({ places: [stop(DEFENSE), stop(DEFENSE_RAIL)] })).detail, /both stop places are in one interchange \(La Défense\)/);
  assert.match((await refusal({ places: [stop(DEFENSE), { objectType: 'GeoPositionRef', latitude: 48.89, longitude: 2.24 }] })).detail, /cannot be asked with others/);
  assert.match((await refusal({ zones: [{ id: 'SIM-IDF-ZONE-1', carrier: zeta.carrier.ref }] })).detail, /is defined by urn:x_osdm_simulator:authority:sim-idf/);
  assert.match((await refusal({ zones: ZONES, places: [stop(DEFENSE), stop(CHATELET)] })).detail, /either places or zones/);
  const currency = await refusal(between(DEFENSE, CHATELET), { currency: 'NOK' });
  assert.equal(currency.code, 'CURRENCY_NOT_SUPPORTED');
  assert.match(currency.detail, /sells in EUR only \(NOK asked\)/);
  // First class only: nothing, with the reason.
  const first = await offers('zeta', between(DEFENSE, CHATELET), [adult], { currency: 'EUR', travelClasses: ['FIRST'] });
  assert.deepEqual(first.body.offers, []);
  assert.match(first.body.problems[0].detail, /has one class/);
});

test('every provider answers the network in its own version; only zeta books it directly', async () => {
  for (const key of REAL) {
    const res = await offers(key, between(DEFENSE, VERSAILLES));
    assert.equal(res.status, 200, `${key} ${JSON.stringify(res.body).slice(0, 300)}`);
    assert.deepEqual(res.body.offers.map((o) => o.offerSummary.minimalPrice.amount), [255, 205], key);
  }
  const alpha = await call(sim.base, tokens.alpha, 'POST', '/alpha/bookings', { offerSpecifications: [spec('ALPHA-PRD-SIM_IDF_METRO_TRAIN_RER-SECOND', between(DEFENSE, CHATELET), 255)], passengerSpecifications: [{ ...adult, detail }] });
  assert.equal(alpha.status, 400);
});

test('GET /places, /places/{id} and /zones name the network; POST /places finds it by name', async () => {
  const places = await call(sim.base, tokens.zeta, 'GET', '/zeta/places');
  assert.deepEqual(places.body.places.slice(-5).map((p) => p.id), [DEFENSE, CHATELET, LES_HALLES, VERSAILLES, CDG2]);
  const found = await call(sim.base, tokens.zeta, 'POST', '/zeta/places', { placeInput: { name: 'defense' } });
  assert.deepEqual(found.body.places.map((p) => p.id), [DEFENSE]);
  const one = await call(sim.base, tokens.zeta, 'GET', `/zeta/places/${encodeURIComponent(DEFENSE_TRAM)}`);
  assert.equal(one.status, 200);
  assert.equal(one.body.places[0].name, 'La Défense (tram)');
  const zones = await call(sim.base, tokens.zeta, 'GET', '/zeta/zones');
  const ours = zones.body.zones.filter((z) => z.carrier === AUTHORITY);
  assert.deepEqual(ours.map((z) => z.id), ZONES.map((z) => z.id));
  assert.deepEqual(ours.map((z) => (z.places || []).map((p) => p.stopPlaceRef)), [[CHATELET, LES_HALLES, VERSAILLES], [], [DEFENSE], [], [CDG2]]);
});

test('the rules alone: ages, days, and what a product refuses', () => {
  assert.equal(network.ageOn('2018-05-01', '2026-04-30'), 7);
  assert.equal(network.ageOn('2018-05-01', '2026-05-01'), 8);
  assert.equal(network.ageOn(undefined, '2026-05-01'), null);
  assert.equal(network.dayAt(Date.parse('2026-11-02T23:30:00Z'), '+01:00'), '2026-11-03');
  assert.equal(network.dayAt(Date.parse('2026-11-02T00:30:00Z'), '-01:00'), '2026-11-01');
  const [metro, busTram, airport, pass] = net.products;
  const asked = network.askedOf(between(DEFENSE, CHATELET), net);
  assert.equal(network.refusalOf(metro, asked, { day: DAY, today: DAY }), null);
  // Châtelet (the metro's interchange) has no bus or tram stop.
  assert.match(network.refusalOf(busTram, asked, { day: DAY, today: DAY }), /Châtelet \(urn:x_idfm:zdc:71264\) is asked for metro/);
  assert.match(network.refusalOf(airport, asked, { day: DAY, today: DAY }), /airport station only/);
  assert.match(network.refusalOf(pass, asked, { day: DAY, today: DAY }), /for the zones/);
  const zones = network.askedOf(inZones(ZONES), net);
  assert.equal(network.refusalOf(pass, zones, { day: '2026-11-09', today: '2026-11-03' }), null);
  assert.match(network.refusalOf(pass, zones, { day: '2026-11-10', today: '2026-11-03' }), /7 days ahead/);
  assert.deepEqual(network.priceOf(metro, child8, DAY, net), { amount: 130, band: 'reduced' });
  // The edges of the bands, on the birthday: 4 pays the reduced price, 10 the full price.
  const bornOn = (years) => ({ externalRef: 'E', type: 'PERSON', dateOfBirth: `${Number(DAY.slice(0, 4)) - years}${DAY.slice(4)}` });
  assert.deepEqual([3, 4, 9, 10].map((years) => network.priceOf(metro, bornOn(years), DAY, net)), [
    { amount: 0, band: 'free' }, { amount: 130, band: 'reduced' }, { amount: 130, band: 'reduced' }, { amount: 255, band: 'adult' }]);
  assert.deepEqual(network.priceOf(pass, child8, DAY, net), { amount: 1230, band: 'full' });
  assert.equal(network.asksNetwork(between(DEFENSE, CHATELET), { ...zeta, network: undefined }), false);
  assert.equal(network.asksNetwork(null, zeta), false);
  assert.equal(network.asksNetwork({ places: [stop('urn:uic:stn:0000040'), stop('urn:uic:stn:0000041')] }, zeta), false);
  assert.deepEqual(network.stopPlacesOf({}), []);
  assert.deepEqual(network.zoneDefinitionsOf({}), []);
  assert.equal(network.stopPlaceById({}, DEFENSE), null);
  assert.equal(network.stopPlaceById(zeta, 'urn:x_idfm:zdc:2'), null);
});
