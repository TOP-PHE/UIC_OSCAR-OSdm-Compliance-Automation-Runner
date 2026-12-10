// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

// #1556: eta answers in OSDM 3.11 (released on 21/10/2026, #925). Every answer
// below is checked against the 3.11 response schemas by call() (#833), so a
// full sale on eta is also the proof that the simulator answers in 3.11's
// shapes.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { SECRETS, startSimulator, tokenFor, call, offerRequest, bookingRequest } = require('./helpers');
const { loadProviders } = require('../src/config');

const [etaOne] = SECRETS.eta;

let sim;
before(async () => { sim = await startSimulator(); });
after(async () => { await sim.close(); });

test('eta answers to OSDM 3.11, released: it names no development branch', () => {
  const eta = loadProviders(path.join(__dirname, '..', 'providers')).get('eta');
  assert.equal(eta.osdmVersion, '3.11.0');
  assert.equal(eta.osdmDevelopment, undefined);
  assert.equal(eta.currency, 'DKK');
  assert.deepEqual(Object.keys(eta.otherCurrencies || {}), ['EUR']);
  assert.equal(eta.carrier.ref, 'urn:x_osdm_simulator:carrier:eta');
});

test('eta reports 3.11.0, and its tokens last 20 minutes', async () => {
  const res = await fetch(`${sim.base}/eta/oauth/token`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${Buffer.from(`${etaOne.client_id}:${etaOne.client_secret}`).toString('base64')}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: 'grant_type=client_credentials',
  });
  assert.equal(res.status, 200);
  const answer = await res.json();
  assert.equal(answer.expires_in, 1200);
  assert.deepEqual((await call(sim.base, answer.access_token, 'GET', '/eta/versions')).body, [{ version: '3.11.0' }]);
});

test('a token of eta is refused by epsilon and zeta, and theirs by eta', async () => {
  const token = await tokenFor(sim.base, 'eta', etaOne);
  assert.equal((await call(sim.base, token, 'GET', '/epsilon/versions')).status, 401);
  assert.equal((await call(sim.base, token, 'GET', '/zeta/versions')).status, 401);
  const zeta = await tokenFor(sim.base, 'zeta', SECRETS.zeta[0]);
  assert.equal((await call(sim.base, zeta, 'GET', '/eta/versions')).status, 401);
});

test('POST /trips-collections (OSDM#1487) on 3.11, the singular still answered', async () => {
  const token = await tokenFor(sim.base, 'eta', etaOne);
  const search = offerRequest().tripSearchCriteria;
  const plural = await call(sim.base, token, 'POST', '/eta/trips-collections', search);
  assert.equal(plural.status, 200);
  assert.match(plural.body.id, /^ETA-TRIPS-/);
  const singular = await call(sim.base, token, 'POST', '/eta/trips-collection', search);
  assert.equal(singular.status, 200);
  assert.deepEqual(singular.body.trips.map((t) => t.startTime), plural.body.trips.map((t) => t.startTime));
});

test('a sale on eta, in DKK, then its refund: every answer is an OSDM 3.11 one', async () => {
  const token = await tokenFor(sim.base, 'eta', etaOne);
  const offers = (await call(sim.base, token, 'POST', '/eta/offers', offerRequest())).body.offers;
  assert.ok(offers.length >= 3);
  assert.ok(offers.every((o) => o.offerSummary.minimalPrice.currency === 'DKK'));
  const flexible = offers.find((o) => o.offerSummary.overallFlexibility === 'FULL_FLEXIBLE');
  const booking = (await call(sim.base, token, 'POST', '/eta/bookings', bookingRequest(flexible))).body.booking;
  assert.match(booking.id, /^ETA-/);
  const base = `/eta/bookings/${booking.id}`;
  const fulfillments = (await call(sim.base, token, 'POST', `${base}/fulfillments`, {})).body.fulfillments;
  assert.ok(fulfillments.length > 0);
  const read = (await call(sim.base, token, 'GET', base)).body.booking;
  assert.equal(read.confirmedPrice.currency, 'DKK');
  const refund = (await call(sim.base, token, 'POST', `${base}/refund-offers`, { fulfillmentIds: fulfillments.map((f) => f.id) })).body.refundOffers;
  for (const offer of refund) {
    const done = await call(sim.base, token, 'PATCH', `${base}/refund-offers/${offer.id}`, { status: 'CONFIRMED' });
    assert.equal(done.status, 200);
  }
  const after = (await call(sim.base, token, 'GET', base)).body.booking;
  assert.ok(after.fulfillments.every((f) => f.status === 'REFUNDED'));
});

test('a sale on eta in EUR, its second currency; a currency it does not sell is refused', async () => {
  const token = await tokenFor(sim.base, 'eta', etaOne);
  const euros = await call(sim.base, token, 'POST', '/eta/offers', offerRequest({ offerSearchCriteria: { currency: 'EUR' } }));
  assert.ok(euros.body.offers.every((o) => o.offerSummary.minimalPrice.currency === 'EUR'));
  const sek = await call(sim.base, token, 'POST', '/eta/offers', offerRequest({ offerSearchCriteria: { currency: 'SEK' } }));
  assert.equal(sek.status, 400);
});
