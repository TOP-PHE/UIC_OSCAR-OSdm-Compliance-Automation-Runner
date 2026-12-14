// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

// #1464: what one caller may take of the simulator, which every company
// shares: the work of a request, the working time in a minute, and the room
// of what is kept.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { SECRETS, startSimulator, tokenFor, call, offerRequest, bookingRequest } = require('./helpers');
const { createStore, charsOf } = require('../src/store');
const { createRateLimiter, createWorkBudget, pathAsWritten } = require('../src/app');
const { callerKey, listedAddresses } = require('../src/addresses');
const { isEmail, MAX_EMAIL } = require('../src/osdm/persons');
const { MAX_PASSENGER_LEGS } = require('../src/osdm/offers');
const { MAX_REFUND_OFFERS } = require('../src/osdm/refunds');
const { MAX_KEPT_OFFERS } = require('../src/osdm/exchanges');
const { loadSettings } = require('../src/config');

const KINDS = { offer: 100, trip: 100, booking: 100, fulfillment: 100, idempotency: 100 };
const storeWith = (options = {}) => {
  const clock = { ms: 1000 };
  return { clock, store: createStore({ limits: KINDS, ttlMs: 60000, now: () => clock.ms, ...options }) };
};

// ── the store ───────────────────────────────────────────────────────────────

test('store: a value is counted for its JSON text, a text for its length', () => {
  assert.equal(charsOf('abcd'), 4);
  assert.equal(charsOf({ a: 'bc' }), 10);
  const loop = {};
  loop.self = loop;
  assert.ok(charsOf(loop) > 0, 'a value without JSON text still counts');
  const { store } = storeWith();
  store.put('offer', 'A', 'o1', { a: 'bc' });
  store.put('trip', 'A', 't1', 'x', 500);
  store.put('offer', 'B', 'o1', 'yy');
  assert.equal(store.chars('A'), 510);
  assert.equal(store.chars('B'), 2);
  assert.equal(store.chars(), 512);
  store.remove('trip', 'A', 't1');
  assert.equal(store.chars('A'), 10);
  // The same id put again replaces what was counted for it.
  store.put('offer', 'A', 'o1', 'zzz');
  assert.equal(store.chars('A'), 3);
});

test('store: a scope over its ceiling drops its oldest entries, of any kind, never the one just put', () => {
  const { clock, store } = storeWith({ maxCharsPerScope: 1000 });
  store.put('offer', 'A', 'o1', 'x', 400);
  clock.ms += 1;
  store.put('booking', 'A', 'b1', 'x', 400);
  clock.ms += 1;
  store.put('offer', 'A', 'o2', 'x', 400);
  assert.equal(store.get('offer', 'A', 'o1'), undefined, 'the oldest went');
  assert.equal(store.get('booking', 'A', 'b1'), 'x');
  assert.equal(store.chars('A'), 800);
  clock.ms += 1;
  // One entry over the ceiling by itself: the others go, it stays.
  store.put('offer', 'A', 'big', 'x', 5000);
  assert.equal(store.get('offer', 'A', 'big'), 'x');
  assert.equal(store.count('booking'), 0);
  assert.equal(store.chars('A'), 5000);
  // Another scope is not touched by this one.
  store.put('offer', 'B', 'o1', 'x', 900);
  assert.equal(store.get('offer', 'B', 'o1'), 'x');
});

test('store: over the ceiling of the whole store, the scope that keeps the most gives up its oldest', () => {
  const { clock, store } = storeWith({ maxCharsPerScope: 10000, maxChars: 2000 });
  store.put('offer', 'small', 'o1', 'x', 300);
  clock.ms += 1;
  store.put('offer', 'large', 'o1', 'x', 800);
  clock.ms += 1;
  store.put('offer', 'large', 'o2', 'x', 800);
  clock.ms += 1;
  // A third scope comes: the large one pays for it, the small one keeps its entry.
  store.put('offer', 'other', 'o1', 'x', 500);
  assert.equal(store.get('offer', 'large', 'o1'), undefined);
  assert.equal(store.get('offer', 'large', 'o2'), 'x');
  assert.equal(store.get('offer', 'small', 'o1'), 'x');
  assert.equal(store.get('offer', 'other', 'o1'), 'x');
  assert.ok(store.chars() <= 2000);
});

test('store: what is past its time to live is removed by the next put of its scope and by sweep()', () => {
  const { clock, store } = storeWith();
  store.put('offer', 'A', 'o1', 'x', 100);
  store.put('trip', 'A', 't1', 'x', 100);
  store.put('offer', 'B', 'o1', 'x', 100);
  clock.ms += 61000;
  assert.equal(store.count('offer'), 2, 'not looked at yet: still there');
  store.put('booking', 'A', 'b1', 'x', 10);
  assert.equal(store.chars('A'), 10, 'the put of A removed what A kept too long');
  assert.equal(store.chars('B'), 100);
  store.sweep();
  assert.equal(store.chars('B'), 0);
  assert.equal(store.count('offer'), 0);
  assert.equal(store.chars(), 10);
});

test('store: an entry that changed is counted again; grown past what its scope may keep, it is removed', () => {
  const { clock, store } = storeWith({ maxCharsPerScope: 1000 });
  const booking = { parts: [] };
  store.put('offer', 'A', 'o1', 'x', 600);
  clock.ms += 1;
  store.put('booking', 'A', 'b1', booking);
  booking.parts.push('p'.repeat(500));
  store.resize('booking', 'A', 'b1');
  assert.equal(store.chars('A'), charsOf(booking), 'the offer, older, made room');
  assert.equal(store.get('offer', 'A', 'o1'), undefined);
  store.resize('booking', 'A', 'b1', 400);
  assert.equal(store.chars('A'), 400);
  store.resize('booking', 'A', 'b1', 1001);
  assert.equal(store.get('booking', 'A', 'b1'), undefined);
  assert.equal(store.chars(), 0);
  // Naming an entry that is not there changes nothing.
  store.resize('booking', 'A', 'none', 50);
  assert.equal(store.chars(), 0);
});

// ── what a request may ask ──────────────────────────────────────────────────

const leg = (i) => ({ timedLeg: {
  start: { stopPlaceRef: { objectType: 'StopPlaceRef', stopPlaceRef: `urn:uic:stn:00000${10 + i}` }, serviceDeparture: { timetabledTime: `2026-12-20T0${i}:00:00+01:00` } },
  end: { stopPlaceRef: { objectType: 'StopPlaceRef', stopPlaceRef: `urn:uic:stn:00000${11 + i}` }, serviceArrival: { timetabledTime: `2026-12-20T0${i}:50:00+01:00` } },
  service: { vehicleNumbers: [String(100 + i)], productCategory: { productCategoryRef: 'IC', shortName: 'IC' } } } });
const specification = (k, legs) => ({ externalRef: `T${k}`, legs: Array.from({ length: legs }, (_, i) => leg(i + 1)) });
const passengers = (n) => Array.from({ length: n }, (_, i) => ({ externalRef: `P${i}`, type: 'PERSON', dateOfBirth: '1990-01-15' }));

test('an offer request is held to a number of passenger legs', async () => {
  const sim = await startSimulator({ limits: { bodyBytes: 256 * 1024 } });
  const token = await tokenFor(sim.base, 'gamma', SECRETS.gamma[0]);
  // 19 passengers on one trip of six legs: 114, as before.
  const one = await call(sim.base, token, 'POST', '/gamma/offers', { tripSpecifications: [specification(0, 6)], anonymousPassengerSpecifications: passengers(19) });
  assert.equal(one.status, 200);
  // 10 passengers on four trips of six legs is the limit itself.
  assert.equal(10 * 24, MAX_PASSENGER_LEGS);
  const most = await call(sim.base, token, 'POST', '/gamma/offers', { tripSpecifications: [0, 1, 2, 3].map((k) => specification(k, 6)), anonymousPassengerSpecifications: passengers(10) });
  assert.equal(most.status, 200);
  // One passenger more is refused, and the answer says what to ask instead.
  const over = await call(sim.base, token, 'POST', '/gamma/offers', { tripSpecifications: [0, 1, 2, 3].map((k) => specification(k, 6)), anonymousPassengerSpecifications: passengers(11) });
  assert.equal(over.status, 400);
  assert.equal(over.body.code, 'VALIDATION_ERROR');
  assert.match(over.body.detail, /11 passengers on 24 legs .* at most 240 passenger legs/);
  // A return counts both directions of each pair: 4 outbound x 4 inbound trips of six legs is 192 legs.
  const outboundTripIds = most.body.trips.map((t) => t.id);
  const inbound = [0, 1, 2, 3].map((k) => ({ ...specification(k + 10, 6), ...(k === 0 ? { returnSearchParameters: { outboundTripIds } } : {}) }));
  const pairs = await call(sim.base, token, 'POST', '/gamma/offers', { tripSpecifications: inbound, anonymousPassengerSpecifications: passengers(2) });
  assert.equal(pairs.status, 400);
  assert.match(pairs.body.detail, /2 passengers on 192 legs/);
  const onePassenger = await call(sim.base, token, 'POST', '/gamma/offers', { tripSpecifications: inbound, anonymousPassengerSpecifications: passengers(1) });
  assert.equal(onePassenger.status, 200);
  await sim.close();
});

test('an e-mail address is checked in one pass, up to 254 characters', async () => {
  assert.equal(isEmail('alex.example@example.org'), true);
  assert.equal(isEmail('a@b.c'), true);
  for (const wrong of ['', 'a', 'a@b', '@b.c', 'a@.c', 'a@b.', 'a@@b.c', 'a b@c.d', 'a@b@c.d', 42, null, undefined]) assert.equal(isEmail(wrong), false, String(wrong));
  assert.equal(isEmail(`${'a'.repeat(MAX_EMAIL - 6)}@b.org`), true);
  assert.equal(isEmail(`${'a'.repeat(MAX_EMAIL - 5)}@b.org`), false);
  // The text the earlier pattern took minutes on: refused at once.
  const slow = `a@${'.'.repeat(250000)}@`;
  const from = process.hrtime.bigint();
  assert.equal(isEmail(slow), false);
  assert.ok(Number(process.hrtime.bigint() - from) / 1e6 < 50, 'refused without reading it more than once');
  // And through a request: a purchaser written with it is refused in the time of any other.
  const sim = await startSimulator({ limits: { bodyBytes: 512 * 1024 } });
  const token = await tokenFor(sim.base, 'alpha', SECRETS.alpha[0]);
  const offers = await call(sim.base, token, 'POST', '/alpha/offers', offerRequest());
  const made = await call(sim.base, token, 'POST', '/alpha/bookings', bookingRequest(offers.body.offers[0]));
  const started = Date.now();
  const refused = await call(sim.base, token, 'POST', `/alpha/bookings/${made.body.booking.id}/purchaser`, { detail: { firstName: 'Paula', lastName: 'Purchaser', contact: { email: slow } } });
  assert.equal(refused.status, 400);
  assert.equal(refused.body.code, 'INVALID_PERSON_DATA');
  assert.ok(Date.now() - started < 2000);
  await sim.close();
});

test('a body nested very deep is refused and the simulator goes on answering', async () => {
  const sim = await startSimulator({ limits: { bodyBytes: 512 * 1024 } });
  const token = await tokenFor(sim.base, 'gamma', SECRETS.gamma[0]);
  const send = async (body) => {
    const res = await fetch(`${sim.base}/gamma/offers`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body });
    await res.text();
    return res.status;
  };
  const lists = await send(`{"tripSearchCriteria":${'['.repeat(100000)}${']'.repeat(100000)}}`);
  assert.ok(lists >= 400 && lists < 500, `a refusal, not ${lists}`);
  const objects = await send(`{"offerSearchCriteria":${'{"a":'.repeat(3000)}1${'}'.repeat(3000)}}`);
  assert.ok(objects >= 400 && objects < 500, `a refusal, not ${objects}`);
  assert.equal((await call(sim.base, token, 'GET', '/gamma/versions')).status, 200);
  await sim.close();
});

// ── the request path ────────────────────────────────────────────────────────

const BACKSLASH = String.fromCodePoint(92);
const TAB = String.fromCodePoint(9);

test('a request path is taken as written, or refused', () => {
  assert.equal(pathAsWritten('/gamma/offers'), '/gamma/offers');
  assert.equal(pathAsWritten('/gamma/availabilities/preferences?contextId=a%20b&x=/../y'), '/gamma/availabilities/preferences');
  assert.equal(pathAsWritten('/gamma/places/urn:uic:stn:0000040'), '/gamma/places/urn:uic:stn:0000040');
  assert.equal(pathAsWritten('/gamma/places/urn%3Auic%3Astn%3A0000040'), '/gamma/places/urn%3Auic%3Astn%3A0000040');
  const refused = [
    `/admin${BACKSLASH}api/accounts`, `${BACKSLASH}admin/api/accounts`, '/gamma/../admin/api/accounts', '/gamma/./offers',
    '/gamma/%2e%2e/admin/api/accounts', '/gamma/%2E/offers', '//other.example/gamma/offers', 'http://other.example/gamma/offers',
    `/ad${TAB}min/api/accounts`, '/gamma/offers#x', '', '*', 'gamma/offers', `/${'a'.repeat(600)}`,
  ];
  for (const target of refused) assert.throws(() => pathAsWritten(target), undefined, JSON.stringify(target));
});

// A request whose target is sent exactly as given, which fetch() would rewrite.
function rawGet(base, target, headers = {}) {
  const { hostname, port } = new URL(base);
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname, port, method: 'GET', path: target, headers }, (res) => {
      let text = '';
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: text ? JSON.parse(text) : undefined }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('a path that reads as another once parsed gets 400, whatever it would have reached', async () => {
  const sim = await startSimulator();
  const token = await tokenFor(sim.base, 'gamma', SECRETS.gamma[0]);
  const auth = { Authorization: `Bearer ${token}` };
  assert.equal((await rawGet(sim.base, '/gamma/versions', auth)).status, 200);
  for (const target of [`/gamma${BACKSLASH}versions`, '/gamma/./versions', '/alpha/../gamma/versions', '//gamma/versions', '/gamma/%2e/versions']) {
    const res = await rawGet(sim.base, target, auth);
    assert.equal(res.status, 400, target);
    assert.equal(res.body.code, 'BAD_REQUEST');
  }
  // The health check is a path like the others.
  assert.equal((await rawGet(sim.base, `${BACKSLASH}healthz`)).status, 400);
  assert.equal((await rawGet(sim.base, '/healthz')).status, 200);
  await sim.close();
});

// ── per caller ──────────────────────────────────────────────────────────────

test('an IPv6 caller is counted by its /64, an IPv4 caller by its address', () => {
  assert.equal(callerKey('::ffff:203.0.113.10'), '203.0.113.10');
  assert.equal(callerKey('2001:db8:1:2:3:4:5:6'), '2001:db8:1:2::/64');
  assert.equal(callerKey('2001:0DB8:0001:0002::9'), '2001:db8:1:2::/64');
  assert.equal(callerKey('2001:db8::1'), '2001:db8:0:0::/64');
  assert.equal(callerKey('unknown'), 'unknown');
  const allow = createRateLimiter({ perMinute: 2, now: () => 0 });
  // Three addresses of one /64 are one caller; another /64 is another.
  assert.deepEqual(['2001:db8:1:2::1', '2001:db8:1:2::2', '2001:db8:1:2:ffff::3'].map((a) => allow(a)), [true, true, false]);
  assert.equal(allow('2001:db8:1:3::1'), true);
  assert.deepEqual(listedAddresses('203.0.113.10, 2001:DB8::1'), { list: ['203.0.113.10', '2001:db8::1'] });
  assert.match(listedAddresses('oscar.example.org').wrong, /IP addresses only, not: oscar\.example\.org/);
});

test('no number of other callers takes the place of a trusted address, or of a new caller', () => {
  const allow = createRateLimiter({ perMinute: 5, trustedPerMinute: 3, trusted: new Set(['203.0.113.10']), now: () => 0 });
  assert.equal(allow('203.0.113.10'), true);
  // More addresses than the table follows, each asking once.
  for (let i = 0; i < 20500; i += 1) allow(`10.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}`);
  assert.equal(allow('203.0.113.10'), true, 'the trusted address is still served');
  assert.equal(allow('::ffff:203.0.113.10'), true);
  // Its count was kept through them: counted in the table of the others, it would have left it and started again.
  assert.equal(allow('203.0.113.10'), false, 'its own limit of 3 is reached');
  assert.equal(allow('198.51.100.99'), true, 'and a caller not seen before is served');
  // The limit of each still holds.
  const one = '198.51.100.7';
  assert.deepEqual([1, 2, 3, 4, 5, 6].map(() => allow(one)), [true, true, true, true, true, false]);
});

test('the working time of a caller in a minute has a ceiling', () => {
  const clock = { ms: 0 };
  const budget = createWorkBudget({ msPerMinute: 100, now: () => clock.ms });
  assert.equal(budget.over('a'), false);
  budget.add('a', 60);
  assert.equal(budget.over('a'), false);
  budget.add('a', 40);
  assert.equal(budget.over('a'), true);
  assert.equal(budget.over('b'), false, 'another caller has its own');
  clock.ms = 60000;
  assert.equal(budget.over('a'), false, 'the minute turned');
  // Without a ceiling nothing is ever over.
  const none = createWorkBudget({ now: () => 0 });
  none.add('a', 1e9);
  assert.equal(none.over('a'), false);
});

test('past its working time a caller gets 429 until the minute turns; a trusted address is not counted', async () => {
  // A clock that moves 10 ms each time it is read: a request without a body works 10 ms.
  let ticks = 0;
  const workClock = () => { ticks += 10; return ticks; };
  const sim = await startSimulator({
    limits: { workMsPerMinute: 50, trustedAddresses: ['203.0.113.10'], trustedRequestsPerMinute: 10000 },
    appOptions: { workClock, trustProxy: true },
  });
  const token = await tokenFor(sim.base, 'gamma', SECRETS.gamma[0]);
  const get = async (from) => {
    const res = await fetch(`${sim.base}/gamma/versions`, { headers: { Authorization: `Bearer ${token}`, 'X-Forwarded-For': from } });
    await res.text();
    return res;
  };
  // The token request above came from this machine, another address.
  const statuses = [];
  for (let i = 0; i < 7; i += 1) statuses.push((await get('198.51.100.7')).status);
  assert.deepEqual(statuses, [200, 200, 200, 200, 200, 429, 429]);
  const refused = await get('198.51.100.7');
  assert.equal(refused.headers.get('retry-after'), '60');
  // The account is over too, from whatever address that is not trusted...
  assert.equal((await get('198.51.100.8')).status, 429);
  // ... but not through an OSCAR server, whose runs all use few accounts.
  assert.equal((await get('203.0.113.10')).status, 200);
  // The health check is never counted.
  assert.equal((await fetch(`${sim.base}/healthz`, { headers: { 'X-Forwarded-For': '198.51.100.7' } })).status, 200);
  sim.clock.ms += 60000;
  assert.equal((await get('198.51.100.7')).status, 200);
  await sim.close();
});

test('the wait for a body is the time of the caller, not working time', async () => {
  // The clock moves 10 ms per reading; a POST reads it four times, two of them around its body.
  let ticks = 0;
  const workClock = () => { ticks += 10; return ticks; };
  const sim = await startSimulator({ limits: { workMsPerMinute: 65 }, appOptions: { workClock } });
  const token = await tokenFor(sim.base, 'gamma', SECRETS.gamma[0]);
  // The token request and each offer request are counted 20 ms: 30 from start to end, less the 10 around
  // the body. After the token and three offers the address has worked 80 ms; counted with their
  // waits (30 ms each), the third offer would already have been refused.
  const statuses = [];
  for (let i = 0; i < 4; i += 1) statuses.push((await call(sim.base, token, 'POST', '/gamma/offers', offerRequest())).status);
  assert.deepEqual(statuses, [200, 200, 200, 429]);
  await sim.close();
});

// ── what is kept ────────────────────────────────────────────────────────────

const scopeOf = (provider, client) => `${provider}\n${client.client_id}`;

async function confirmedBooking(sim, token, provider, request = offerRequest()) {
  const offers = await call(sim.base, token, 'POST', `/${provider}/offers`, request);
  const made = await call(sim.base, token, 'POST', `/${provider}/bookings`, bookingRequest(offers.body.offers[0]));
  const id = made.body.booking.id;
  const confirmed = await call(sim.base, token, 'POST', `/${provider}/bookings/${id}/fulfillments`, {});
  return { id, fulfillments: confirmed.body.fulfillments };
}

test('the first answer of an Idempotency-Key is kept as text, and given back as it was', async () => {
  const sim = await startSimulator();
  const client = SECRETS.gamma[0];
  const token = await tokenFor(sim.base, 'gamma', client);
  const offers = await call(sim.base, token, 'POST', '/gamma/offers', offerRequest());
  const send = async () => {
    const res = await fetch(`${sim.base}/gamma/bookings`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Idempotency-Key': 'key-1' },
      body: JSON.stringify(bookingRequest(offers.body.offers[0])),
    });
    return res.text();
  };
  const first = await send();
  const kept = sim.store.get('idempotency', scopeOf('gamma', client), 'key-1');
  assert.equal(typeof kept.text, 'string');
  assert.deepEqual(Object.keys(kept).sort(), ['fingerprint', 'text']);
  // The booking changes; the answer kept does not.
  const id = JSON.parse(first).booking.id;
  await call(sim.base, token, 'POST', `/gamma/bookings/${id}/fulfillments`, {});
  assert.equal(await send(), first);
  await sim.close();
});

test('a booking is counted again after each request that names it', async () => {
  const sim = await startSimulator();
  const client = SECRETS.gamma[0];
  const scope = scopeOf('gamma', client);
  const token = await tokenFor(sim.base, 'gamma', client);
  const { id, fulfillments } = await confirmedBooking(sim, token, 'gamma');
  const before = sim.store.chars(scope);
  const refund = await call(sim.base, token, 'POST', `/gamma/bookings/${id}/refund-offers`, { fulfillmentIds: [fulfillments[0].id] });
  assert.equal(refund.status, 200);
  const grown = sim.store.chars(scope) - before;
  assert.ok(grown >= charsOf(refund.body.refundOffers[0]), `the refund offer is counted with its booking (${grown})`);
  // The exchange offers a booking keeps are not in its JSON text: they are counted too.
  const exchange = await call(sim.base, token, 'POST', `/gamma/bookings/${id}/exchange-offers`, { ...offerRequest(), fulfillmentIds: [fulfillments[0].id] });
  assert.equal(exchange.status, 200);
  assert.ok(sim.store.chars(scope) - before - grown >= charsOf(exchange.body.exchangeOffers), 'the exchange offers are counted');
  await sim.close();
});

// A simulator whose store says what each put was counted for.
async function startCounting() {
  const store = createStore({ limits: KINDS, ttlMs: 3600000 });
  const puts = [];
  const counting = {
    ...store,
    put(kind, scope, id, value, chars) {
      puts.push({ kind, id, value, chars });
      store.put(kind, scope, id, value, chars);
    },
  };
  const sim = await startSimulator({ store: counting });
  return { sim, offerPuts: () => puts.splice(0).filter((p) => p.kind === 'offer') };
}

// What the offers of one request are counted for together: each offer's own
// size, and once the trips and the passengers that several of them hold.
function sizeOfRemembered(offerPuts) {
  const lists = new Set(offerPuts.flatMap((p) => [p.value.trips, p.value.passengers]));
  return offerPuts.reduce((sum, p) => sum + charsOf(p.value.offer), 0) + [...lists].reduce((sum, list) => sum + charsOf(list), 0);
}

test('an offer is counted for its own size and its share of what its request\'s offers hold together', async () => {
  const { sim, offerPuts } = await startCounting();
  const token = await tokenFor(sim.base, 'gamma', SECRETS.gamma[0]);
  const answer = await call(sim.base, token, 'POST', '/gamma/offers', offerRequest());
  const puts = offerPuts();
  assert.equal(puts.length, answer.body.offers.length);
  assert.ok(puts.length > 1);
  for (const p of puts) {
    assert.ok(p.chars > charsOf(p.value.offer), 'its own size, and a share of the trips and passengers');
    assert.ok(p.chars < charsOf(p.value.offer) + charsOf(p.value.trips) + charsOf(p.value.passengers), 'a share, not the whole');
  }
  const counted = puts.reduce((sum, p) => sum + p.chars, 0);
  assert.ok(Math.abs(counted - sizeOfRemembered(puts)) < 1, `${counted} counted for ${sizeOfRemembered(puts)} kept`);
  await sim.close();
});

test('an offer the answer does not give is counted as one it gives', async () => {
  const { sim, offerPuts } = await startCounting();
  const token = await tokenFor(sim.base, 'gamma', SECRETS.gamma[0]);
  // From the stop place of the request options (#227), this member is answered without an offer.
  const asked = (change = () => {}) => {
    const body = offerRequest();
    body.tripSearchCriteria.origin.stopPlaceRef = 'urn:uic:stn:0000078';
    change(body);
    return call(sim.base, token, 'POST', '/gamma/offers', body);
  };
  const given = await asked();
  const whenGiven = offerPuts();
  assert.equal(whenGiven.length, given.body.offers.length);
  const none = await asked((body) => { body.tripResponseParameters = { stopBehavior: 'REAL_BOARDING_ALIGHTING' }; });
  assert.deepEqual(none.body.offers, []);
  const whenNot = offerPuts();
  assert.equal(whenNot.length, whenGiven.length, 'the same offers are made and remembered');
  for (const p of whenNot) assert.ok(p.chars > charsOf(p.value.offer), 'counted for its own size at least');
  const counted = whenNot.reduce((sum, p) => sum + p.chars, 0);
  assert.ok(Math.abs(counted - sizeOfRemembered(whenNot)) < 1);
  assert.ok(Math.abs(counted - whenGiven.reduce((sum, p) => sum + p.chars, 0)) < 1, 'as much as when the answer gave them');
  await sim.close();
});

test('a booking keeps a bounded number of refund offers and of exchange offers', async () => {
  const sim = await startSimulator({ limits: { requestsPerMinute: 100000 } });
  const token = await tokenFor(sim.base, 'gamma', SECRETS.gamma[0]);
  const { id, fulfillments } = await confirmedBooking(sim, token, 'gamma');
  const fulfillmentIds = [fulfillments[0].id];
  let firstRefund;
  for (let i = 0; i < MAX_REFUND_OFFERS + 5; i += 1) {
    const made = await call(sim.base, token, 'POST', `/gamma/bookings/${id}/refund-offers`, { fulfillmentIds });
    firstRefund ||= made.body.refundOffers[0].id;
  }
  const listed = await call(sim.base, token, 'GET', `/gamma/bookings/${id}/refund-offers`);
  assert.equal(listed.body.refundOffers.length, MAX_REFUND_OFFERS);
  assert.equal(listed.body.refundOffers.some((o) => o.id === firstRefund), false, 'the oldest proposed ones went');
  // Exchange offers: more requests than the booking keeps offers of.
  let firstExchange;
  let lastExchange;
  let made = 0;
  while (made <= MAX_KEPT_OFFERS) {
    const answer = await call(sim.base, token, 'POST', `/gamma/bookings/${id}/exchange-offers`, { ...offerRequest(), fulfillmentIds });
    firstExchange ||= answer.body.exchangeOffers[0].offerId;
    lastExchange = answer.body.exchangeOffers[0].offerId;
    made += answer.body.exchangeOffers.length;
  }
  const gone = await call(sim.base, token, 'POST', `/gamma/bookings/${id}/exchange-operations`, { exchangeOffers: [{ offerId: firstExchange }] });
  assert.equal(gone.status, 404);
  assert.equal(gone.body.code, 'OFFER_NOT_FOUND');
  const kept = await call(sim.base, token, 'POST', `/gamma/bookings/${id}/exchange-operations`, { exchangeOffers: [{ offerId: lastExchange }] });
  assert.equal(kept.status, 200);
  await sim.close();
});

// ── settings ────────────────────────────────────────────────────────────────

test('settings: the working time and the room of the store have defaults and bounds', () => {
  const { limits } = loadSettings({}, '/b');
  assert.equal(limits.workMsPerMinute, 20000);
  assert.equal(limits.storeMbPerClient, 8);
  assert.equal(limits.storeMb, 32);
  const set = loadSettings({ SIM_WORK_MS_PER_MINUTE: '30000', SIM_MAX_STORE_MB_PER_CLIENT: '16', SIM_MAX_STORE_MB: '96' }, '/b').limits;
  assert.deepEqual([set.workMsPerMinute, set.storeMbPerClient, set.storeMb], [30000, 16, 96]);
  assert.throws(() => loadSettings({ SIM_WORK_MS_PER_MINUTE: '500' }, '/b'), /SIM_WORK_MS_PER_MINUTE must be a whole number between 1000 and 60000/);
  assert.throws(() => loadSettings({ SIM_MAX_STORE_MB_PER_CLIENT: '0' }, '/b'), /between 1 and 1024/);
  assert.throws(() => loadSettings({ SIM_MAX_STORE_MB: '2' }, '/b'), /between 4 and 8192/);
});
