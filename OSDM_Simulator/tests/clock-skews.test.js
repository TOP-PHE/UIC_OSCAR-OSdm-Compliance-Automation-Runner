// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

// #1626: stop places on a clock of the provider's own, for the collection's
// reading of a provider's clock.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { buildOfferCollection } = require('../src/osdm/offers');
const { createBooking, confirmBooking, clockSkewOf } = require('../src/osdm/bookings');
const { PROVIDERS_DIR, loadAllProviders, offerRequest, bookingRequest, startSimulator, tokenFor, call, SECRETS, tempDir } = require('./helpers');

const providers = loadAllProviders();
const gamma = providers.get('gamma');
const NOW = Date.parse('2026-10-11T08:00:00Z');
const SHORT_MS = gamma.shortDeadlines.seconds * 1000;
const BEHIND = 'urn:uic:stn:0000071';
const AHEAD = 'urn:uic:stn:0000072';
const from = (stopPlaceRef) => offerRequest({
  tripSearchCriteria: { ...offerRequest().tripSearchCriteria, origin: { objectType: 'StopPlaceRef', stopPlaceRef } },
});
const iso = (ms) => new Date(ms).toISOString();

test('the profile: every provider has the two stop places, plain has none', () => {
  for (const key of ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta']) {
    assert.deepEqual(providers.get(key).clockSkews, [{ stopPlaceRef: BEHIND, seconds: -90 }, { stopPlaceRef: AHEAD, seconds: 150 }], key);
  }
  assert.equal(providers.get('plain').clockSkews, undefined);
});

test('a trip from them: everything made on that clock, short-lived, the booking too', () => {
  for (const [stop, skewMs] of [[BEHIND, -90000], [AHEAD, 150000]]) {
    const { response, remembered, clockSkewMs } = buildOfferCollection(from(stop), gamma, NOW);
    assert.equal(clockSkewMs, skewMs);
    const offer = response.offers[0];
    assert.equal(offer.createdOn, iso(NOW + skewMs));
    assert.equal(offer.preBookableUntil, iso(NOW + skewMs + SHORT_MS));
    const byId = new Map(remembered.map((entry) => [entry.offer.offerId, entry]));
    const booking = createBooking(bookingRequest(offer), (id) => byId.get(id), gamma, NOW + 1000);
    assert.equal(clockSkewOf(booking), skewMs);
    assert.equal(booking.createdOn, iso(NOW + 1000 + skewMs));
    assert.equal(booking.confirmationTimeLimit, iso(NOW + 1000 + skewMs + SHORT_MS));
  }
});

test('any other trip keeps the real clock', () => {
  const { response, clockSkewMs } = buildOfferCollection(from('urn:uic:stn:0000001'), gamma, NOW);
  assert.equal(clockSkewMs, 0);
  assert.equal(response.offers[0].createdOn, iso(NOW));
});

test('over HTTP: the Date header of every answer about them is on that clock, and so are its deadlines', async () => {
  const sim = await startSimulator();
  try {
    const token = await tokenFor(sim.base, 'gamma', SECRETS.gamma[0]);
    const offers = await call(sim.base, token, 'POST', '/gamma/offers', from(BEHIND));
    assert.equal(offers.status, 200);
    assert.equal(offers.headers.get('date'), new Date(sim.clock.ms - 90000).toUTCString());
    const booked = await call(sim.base, token, 'POST', '/gamma/bookings', bookingRequest(offers.body.offers[0]));
    assert.equal(booked.status, 200);
    assert.equal(booked.headers.get('date'), new Date(sim.clock.ms - 90000).toUTCString());
    const id = booked.body.booking.id;
    // The deadline it wrote (60 s on its clock, 30 s before the real time) is past
    // by the real clock, not by its own: still confirmable.
    sim.clock.ms += 30000;
    const read = await call(sim.base, token, 'GET', `/gamma/bookings/${id}`);
    assert.equal(read.headers.get('date'), new Date(sim.clock.ms - 90000).toUTCString());
    assert.ok(read.body.booking.bookedOffers[0].admissions.every((p) => p.status === 'PREBOOKED'));
    // Past it on its own clock, 60 s after the booking as any deadline: refused,
    // and the refusal is dated on that clock.
    sim.clock.ms += SHORT_MS - 30000;
    const late = await call(sim.base, token, 'POST', `/gamma/bookings/${id}/fulfillments`, {});
    assert.equal(late.status, 409);
    assert.equal(late.body.code, 'BOOKING_EXPIRED');
    assert.equal(late.headers.get('date'), new Date(sim.clock.ms - 90000).toUTCString());
    // A booking refused for an offer of that clock: the refusal is on it too.
    const again = await call(sim.base, token, 'POST', '/gamma/offers', from(BEHIND));
    sim.clock.ms += SHORT_MS;
    const refused = await call(sim.base, token, 'POST', '/gamma/bookings', bookingRequest(again.body.offers[0]));
    assert.equal(refused.status, 409);
    assert.equal(refused.body.code, 'OFFER_EXPIRED');
    assert.equal(refused.headers.get('date'), new Date(sim.clock.ms - 90000).toUTCString());
    // Any other request: the server's own Date header, the real time (the tests' clock stands still).
    const other = await call(sim.base, token, 'POST', '/gamma/offers', from('urn:uic:stn:0000001'));
    assert.ok(Math.abs(Date.parse(other.headers.get('date')) - Date.now()) < 5000, other.headers.get('date'));
  } finally {
    await sim.close();
  }
});

test('confirmed on time by its own clock', () => {
  const { response, remembered } = buildOfferCollection(from(AHEAD), gamma, NOW);
  const byId = new Map(remembered.map((entry) => [entry.offer.offerId, entry]));
  const booking = createBooking(bookingRequest(response.offers[0]), (id) => byId.get(id), gamma, NOW);
  assert.throws(() => confirmBooking(booking, gamma, NOW + 150000 + SHORT_MS), (error) => error.code === 'BOOKING_EXPIRED');
});

test('the profile field is checked', () => {
  const { loadProviders: load } = require('../src/config');
  const raw = JSON.parse(fs.readFileSync(path.join(PROVIDERS_DIR, 'gamma.json'), 'utf8'));
  const one = { stopPlaceRef: 'x', seconds: 30 };
  for (const bad of [[], 'x', [{ ...one, seconds: 0 }], [{ ...one, seconds: 3601 }], [{ ...one, seconds: 1.5 }], [{ seconds: 30 }], [one, one, one, one, one]]) {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, 'gamma.json'), JSON.stringify({ ...raw, clockSkews: bad }));
    assert.throws(() => load(dir), /"clockSkews"/, JSON.stringify(bad));
  }
});
