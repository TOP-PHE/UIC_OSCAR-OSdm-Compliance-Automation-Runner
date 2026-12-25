// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * app.js — the request handler: who is calling, for which provider, and which
 * answer they get.
 *
 * The provider is the first path segment (`/<provider>/offers`). The token
 * endpoint is `/<provider>/oauth/token`; everything else under a provider
 * needs a token that was issued for that provider. A token of provider A used
 * on provider B is refused, which is what makes a mix-up between providers in
 * the caller visible.
 *
 * The simulator never makes an outbound request.
 */

const crypto = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { HttpError, BASE_HEADERS, sendJson, sendProblem, readBody, parseJsonObject, cut } = require('./http');
const { clientMatches, subscriptionKeyMatches, keyOnlyAccount } = require('./config');
const { charsOf } = require('./store');
const { plainAddress, callerKey } = require('./addresses');
const { buildOfferCollection, productsOf } = require('./osdm/offers');
const { placeCollection, findPlaces, placeById, zoneCollection } = require('./osdm/nonTrip');
const { createBooking, confirmBooking, releaseIfExpired, addOfferParts, addReservations, findPassenger, patchPassenger, setPurchaser, exchangedBookedOffer, clockSkewOf, clockSkewOfRequest } = require('./osdm/bookings');
const { createRefundOffers, findRefundOffer, confirmRefundOffer, deleteRefundOffer } = require('./osdm/refunds');
const { reductionCardCollection } = require('./osdm/reductionCards');
const { productTagsOf } = require('./osdm/productTags');
const { tagOf } = require('./osdm/productSelection');
const { preferenceAvailability } = require('./osdm/reservations');
const { vehiclePlaceMap, nearbyAvailability } = require('./osdm/placeMap');
const { buildTripCollection } = require('./osdm/trips');
const { fulfillmentWithDocuments, showRefundReceipt } = require('./osdm/documents');
const exchanges = require('./osdm/exchanges');
const persons = require('./osdm/persons');
const { shapeAnswer, rank: osdmRank } = require('./osdm/versionShapes');
const faults = require('./osdm/faults');
const variants = require('./osdm/variants');
const directBooking = require('./osdm/directBooking');
const { version: VERSION } = require('../package.json');

// OSDM resources this simulator knows of and does not provide. They answer
// 501, the HTTP status for functionality a server does not support (RFC 9110
// section 15.6.2). Any other unknown path is a 404.
const NOT_PROVIDED = new Set([
  'availabilities', 'bookings-search', 'coach-deck-layouts', 'coach-layouts', 'complaints', 'fulfillments',
  'offer-overview-route', 'offer-overview-trip', 'passenger-categories', 'places', 'product-tags', 'products',
  'products-search', 'promotion-codes', 'reduction-cards', 'travel-accounts', 'trips', 'trips-collection',
  'trips-collections', 'zones',
]);
const BOOKING_PARTS_NOT_PROVIDED = new Set([
  'cancel-fulfillments-offers', 'cleanup', 'documents', 'exchange-offers', 'exchange-operations',
  'fulfillment-check', 'history', 'on-hold-offer', 'reimbursements', 'release-offers', 'split',
]);

const notFound = () => new HttpError(404, 'NOT_FOUND', 'Not found');
// What a route returns for a 204: the answer has no body.
const NO_CONTENT = Symbol('no content');
const notProvided = () => new HttpError(501, 'NOT_IMPLEMENTED', 'Not implemented', 'This simulator does not provide this OSDM resource.');
const methodNotAllowed = (allowed) => new HttpError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed', undefined, { Allow: allowed.join(', ') });
const tooManyRequests = () => new HttpError(429, 'TOO_MANY_REQUESTS', 'Too many requests', undefined, { 'Retry-After': '60' });
// The callers a per-minute table follows at most.
const MAX_TRACKED = 20000;

// A fixed window per caller address. It protects the process, not the
// credentials: those are long random secrets.
// #1004: the addresses in `trusted` (the OSCAR servers, whose runs all come
// from one address) get `trustedPerMinute` instead of `perMinute`.
// #1464: the trusted addresses are counted apart, so that no number of other
// callers takes their place; the others are counted by address, an IPv6
// caller by its /64 (addresses.js).
function createRateLimiter({ perMinute, trustedPerMinute = perMinute, trusted = new Set(), now }) {
  let windowStart = now();
  let counts = new Map();
  let trustedCounts = new Map();
  return function allow(address) {
    if (now() - windowStart >= 60000) {
      windowStart = now();
      counts = new Map();
      trustedCounts = new Map();
    }
    const plain = plainAddress(address);
    if (trusted.has(plain)) {
      const n = (trustedCounts.get(plain) || 0) + 1;
      trustedCounts.set(plain, n);
      return n <= trustedPerMinute;
    }
    const key = callerKey(plain);
    // More distinct callers than can be tracked: the one first seen leaves the
    // table. The table cannot grow, and a new caller is not refused for it.
    if (!counts.has(key) && counts.size >= MAX_TRACKED) counts.delete(counts.keys().next().value);
    const n = (counts.get(key) || 0) + 1;
    counts.set(key, n);
    return n <= perMinute;
  };
}

// #1464: the simulator answers on one thread, so the time it works for one
// caller is time the others wait. A caller that is not a trusted address has
// `msPerMinute` of it in a minute, by address and by account; past it the
// answer is 429 until the minute turns.
function createWorkBudget({ msPerMinute = Infinity, now }) {
  let windowStart = now();
  let spent = new Map();
  const turn = () => {
    if (now() - windowStart >= 60000) {
      windowStart = now();
      spent = new Map();
    }
  };
  return {
    over(key) {
      turn();
      return (spent.get(key) || 0) >= msPerMinute;
    },
    add(key, ms) {
      turn();
      if (!spent.has(key) && spent.size >= MAX_TRACKED) spent.delete(spent.keys().next().value);
      spent.set(key, (spent.get(key) || 0) + ms);
    },
  };
}

// The request target as the simulator reads it: the path it was written
// with, or nothing. A target that reads as another path once parsed (a
// backslash, a dot segment, a tab, another host) is one a proxy in front may
// have read differently (#1464), so it is refused instead of being followed.
const TARGET_BASE = 'https://simulator.invalid';
function pathAsWritten(target) {
  const text = String(target || '');
  const url = new URL(text, TARGET_BASE);
  if (url.origin !== TARGET_BASE || url.pathname.length > 512) throw new Error('not a path of this simulator');
  const query = text.indexOf('?');
  if ((query < 0 ? text : text.slice(0, query)) !== url.pathname) throw new Error('not written as it reads');
  return url.pathname;
}

// Refuse a method the route does not have, naming the ones it has.
function requireMethod(req, ...allowed) {
  if (!allowed.includes(req.method)) throw methodNotAllowed(allowed);
}

// An error answer of the token endpoint (RFC 6749 section 5.2).
// A product of the master data names its search tag (#1436; OSDM: the tags
// "can be omitted outside of the product master data service").
const withTag = (p) => (p.productTags || !tagOf(p) ? p : { ...p, productTags: [tagOf(p)] });

// GET /products, GET /products/{id} (#598)
function productRoute(req, provider, productId) {
  requireMethod(req, 'GET');
  const products = productsOf(provider).map(withTag);
  if (productId === undefined) return { products };
  const product = products.find((p) => p.id === productId);
  if (!product) throw new HttpError(404, 'PRODUCT_NOT_FOUND', 'Product not found');
  return { product };
}

function oauthError(res, status, error, description, headers) {
  sendJson(res, status, { error, error_description: description }, { Pragma: 'no-cache', ...headers });
}

// The client id and secret of an "Authorization: Basic ..." header, or null.
function basicCredentials(header) {
  const match = /^basic +([a-z0-9+/=]+)$/i.exec(header || '');
  if (!match) return null;
  const decoded = Buffer.from(match[1], 'base64').toString('utf8');
  const colon = decoded.indexOf(':');
  return colon < 0 ? null : { id: decoded.slice(0, colon), secret: decoded.slice(colon + 1) };
}

// The token of an "Authorization: Bearer ..." header, or '' when there is none.
function bearerToken(header) {
  const match = /^bearer +(\S+)$/i.exec(header || '');
  return match ? match[1] : '';
}

// #833: the faults a request is answered with, from its header and its token.
function faultsOf(req, claims) {
  try {
    return faults.requestedFaults(req.headers[faults.HEADER], claims.faults);
  } catch (error) {
    if (error instanceof faults.FaultRefusal) throw new HttpError(400, 'UNKNOWN_FAULT', 'Unknown simulator fault', error.message);
    throw error;
  }
}

// The answer to a request that threw, with the error faults applied; returns the status sent.
function answerError(req, res, error, asked, dated = {}) {
  const known = error instanceof HttpError;
  const headers = { ...(known ? error.headers : {}), ...dated };
  // A request refused before its body was read must not be followed by
  // another on the same connection: the rest of that body is still coming.
  if (!req.complete) headers.Connection = 'close';
  // The head is gone: no Problem can follow it. The answer is cut, and its
  // connection with it, also when its turn on that connection has not come (#1714).
  if (res.headersSent) {
    cut(res);
    return res.statusCode;
  }
  if (!known) {
    sendProblem(res, 500, 'INTERNAL_ERROR', 'Internal error', undefined, headers);
    return 500;
  }
  const p = faults.faultyProblem(asked, { status: error.status, code: error.code, title: error.title, detail: error.detail });
  sendProblem(res, p.status, p.code, p.title, p.detail, headers, error.extra);
  return p.status;
}

// #920: the providers on an OSDM version in development, with the commit of
// the specification they answer to, for /healthz.
function developmentOf(providers) {
  const dev = {};
  for (const p of providers.values()) {
    if (p.osdmDevelopment) dev[p.key] = { osdmVersion: p.osdmVersion, ...p.osdmDevelopment };
  }
  return Object.keys(dev).length ? { development: dev } : {};
}

// #602: a provider with a trip search answers POST /trips-collection; the
// others answer 501. #920: OSDM 3.10 names it POST /trips-collections
// (OSDM#1487) and keeps the singular, deprecated; below 3.10 the plural is
// not OSDM.
function servesTripSearch(provider, resource) {
  if (!provider.tripsCollection) return false;
  if (resource === 'trips-collection') return true;
  return resource === 'trips-collections' && osdmRank(provider.osdmVersion) >= osdmRank('3.10');
}

// The problems of POST /bookings's answer: a variant's (#1300), then a direct
// booking's price changes (#1636). An object to spread into the answer.
function bookingAnswerProblems(booking, priceChanges) {
  const problems = [...(variants.bookingProblems(booking).problems || []), ...priceChanges];
  return problems.length > 0 ? { problems } : {};
}

// `accounts` and `admin` (#930) are there only with a data folder: then
// `clients` is the accounts' own Map, which an administrator changes while
// the simulator runs.
// #1464: `adminAddresses`, when it lists any, are the only addresses the
// administration API answers; `workClock` measures the working time.
function createApp({
  providers, clients, subscriptionKeys = new Map(), keyOnly = new Map(), accounts = null, admin = null, stats = null, metrics = null, tokens, store, limits,
  trustProxy = false, adminAddresses = [], now = Date.now, workClock = () => performance.now(), log = () => {},
}) {
  const trusted = new Set(limits.trustedAddresses || []);
  const adminFrom = new Set(adminAddresses);
  const allow = createRateLimiter({
    perMinute: limits.requestsPerMinute,
    trustedPerMinute: limits.trustedRequestsPerMinute,
    trusted,
    now,
  });
  const budget = createWorkBudget({ msPerMinute: limits.workMsPerMinute, now });
  // How long each request waited for its body: time of the caller, not of the simulator.
  const waited = new WeakMap();
  // #1626: the provider's clock for a request about a trip from a stop place of
  // `clockSkews` (its offers, then their booking): what the request makes or
  // checks is on it, and so is its answer's Date header. Any other: the real time.
  const clockSkews = new WeakMap();
  const onClockOf = (req, skewMs) => { if (skewMs) clockSkews.set(req, skewMs); };
  const nowFor = (req) => now() + (clockSkews.get(req) || 0);
  const datedOf = (req) => (clockSkews.has(req) ? { Date: new Date(nowFor(req)).toUTCString() } : {});

  async function bodyBytesOf(req) {
    const from = workClock();
    try {
      return await readBody(req, limits.bodyBytes);
    } finally {
      waited.set(req, (waited.get(req) || 0) + workClock() - from);
    }
  }

  function callerAddress(req) {
    if (trustProxy) {
      // The reverse proxy appends the address it saw; the last one is its own word.
      const forwarded = String(req.headers['x-forwarded-for'] || '').split(',').pop().trim();
      if (forwarded) return forwarded;
    }
    return req.socket.remoteAddress || 'unknown';
  }

  // ── token endpoint (RFC 6749, client credentials) ─────────────────────────
  async function tokenEndpoint(req, res, provider, seen) {
    requireMethod(req, 'POST');
    const raw = await bodyBytesOf(req);
    const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    const params = type === 'application/json'
      ? parseJsonObject(raw)
      : Object.fromEntries(new URLSearchParams(raw.toString('utf8')));
    const basic = basicCredentials(req.headers.authorization);
    const id = basic ? basic.id : params.client_id;
    const secret = basic ? basic.secret : params.client_secret;
    if (!clientMatches(clients, provider.key, id, secret)) {
      oauthError(res, 401, 'invalid_client', 'Client authentication failed.',
        basic ? { 'WWW-Authenticate': 'Basic realm="osdm-simulator"' } : {});
      return 401;
    }
    seen.client = id;
    accounts?.noteToken(provider.key, id);
    if (params.grant_type !== 'client_credentials') {
      oauthError(res, 400, 'unsupported_grant_type', 'Only client_credentials is supported.');
      return 400;
    }
    // #833: a scope "sim-faults:a,b" makes every request of the token faulty.
    let tokenFaults;
    try {
      tokenFaults = faults.scopeFaults(params.scope);
    } catch (error) {
      if (!(error instanceof faults.FaultRefusal)) throw error;
      oauthError(res, 400, 'invalid_scope', error.message);
      return 400;
    }
    sendJson(res, 200, {
      access_token: tokens.issue(provider.key, id, provider.tokenLifetimeSeconds, tokenFaults, accounts?.secretTag(provider.key, id) || ''),
      token_type: 'Bearer',
      expires_in: provider.tokenLifetimeSeconds,
    }, { Pragma: 'no-cache' });
    return 200;
  }

  // ── OSDM routes ───────────────────────────────────────────────────────────
  function authenticate(req, provider) {
    const given = req.headers['ocp-apim-subscription-key'];
    const bearer = bearerToken(req.headers.authorization);
    // #1624 part B: an account that sends its key alone, with no token.
    if (bearer === '') {
      const clientId = keyOnlyAccount(subscriptionKeys, keyOnly, provider.key, given);
      if (clientId && clients.get(provider.key)?.has(clientId)) return { provider: provider.key, clientId };
      // A key given alone where some account sends one so, and no account has it.
      if (given && keyOnly.has(provider.key)) {
        throw new HttpError(401, 'SUBSCRIPTION_KEY_INVALID', 'Access denied due to invalid subscription key',
          'Make sure to provide a valid key for an active subscription.');
      }
    }
    // Checked whatever the header holds: what is not a token of ours is null.
    const claims = tokens.verify(bearer);
    const known = claims?.provider === provider.key && clients.get(provider.key)?.has(claims.clientId)
      // #930: a token asked with a secret since reset, or of an account deleted
      // and made again, is refused.
      && (!accounts || accounts.tokenAccepted(provider.key, claims.clientId, claims.secretTag));
    if (!known) {
      throw new HttpError(401, 'UNAUTHORIZED', 'Authentication required',
        'A valid access token issued for this provider is required.', { 'WWW-Authenticate': 'Bearer' });
    }
    // #1624: an account that holds a subscription key sends it beside its
    // token, as behind Azure API Management; refused in its words otherwise.
    if (!subscriptionKeyMatches(subscriptionKeys, provider.key, claims.clientId, given)) {
      throw given
        ? new HttpError(401, 'SUBSCRIPTION_KEY_INVALID', 'Access denied due to invalid subscription key',
          'Make sure to provide a valid key for an active subscription.')
        : new HttpError(401, 'SUBSCRIPTION_KEY_MISSING', 'Access denied due to missing subscription key',
          'Make sure to include subscription key when making requests to an API.');
    }
    return claims;
  }

  const bodyOf = async (req) => parseJsonObject(await bodyBytesOf(req));

  // #1464: the size of a booking is its JSON text and what it keeps of its exchanges.
  const bookingChars = (booking) => charsOf(booking) + exchanges.keptChars(booking);

  // An offer is remembered with the trips and the passengers it was made for,
  // which the other offers of its request share. It is counted for its own
  // size and for its share of theirs, whether the answer gave it or not.
  function rememberOffers(scope, remembered) {
    const holders = new Map();
    for (const entry of remembered) {
      for (const list of [entry.trips, entry.passengers]) holders.set(list, (holders.get(list) || 0) + 1);
    }
    const shares = new Map();
    const shareOf = (list) => {
      if (!shares.has(list)) shares.set(list, charsOf(list) / holders.get(list));
      return shares.get(list);
    };
    for (const entry of remembered) {
      store.put('offer', scope, entry.offer.offerId, entry, charsOf(entry.offer) + shareOf(entry.trips) + shareOf(entry.passengers));
    }
  }

  function bookingOf(scope, bookingId) {
    const booking = store.get('booking', scope, bookingId);
    // Unknown, expired, or another client's: the same answer for all three.
    if (!booking) throw new HttpError(404, 'BOOKING_NOT_FOUND', 'Booking not found');
    return booking;
  }

  // #604: a request carrying an Idempotency-Key gets, the second time, the
  // answer it got the first time, on a provider that keeps them. The same key
  // with another body (or for another request) is refused.
  // #1464: the first answer is kept as its JSON text, which is what a caller
  // gets of it and takes far less room than the objects.
  async function idempotent(req, provider, scope, what, answer) {
    const raw = await bodyBytesOf(req);
    const key = req.headers['idempotency-key'];
    if (!provider.idempotency || key === undefined) return answer(parseJsonObject(raw));
    if (typeof key !== 'string' || key.length === 0 || key.length > 100) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'The request is not valid', 'The Idempotency-Key header is not valid.');
    }
    const fingerprint = crypto.createHash('sha256').update(what).update('\n').update(raw).digest('hex');
    const kept = store.get('idempotency', scope, key);
    if (kept) {
      if (kept.fingerprint !== fingerprint) {
        throw new HttpError(409, 'IDEMPOTENCY_KEY_REUSED', 'Idempotency key reused', 'This Idempotency-Key was used for another request.');
      }
      return JSON.parse(kept.text);
    }
    const result = answer(parseJsonObject(raw));
    // The answer as it was: the booking changes afterwards.
    const text = JSON.stringify(result);
    store.put('idempotency', scope, key, { fingerprint, text }, text.length + fingerprint.length);
    return result;
  }

  // #1524 (OSDM proposal, zeta only): the offers a direct booking specifies
  // are made, checked and remembered as if POST /offers had given them; the
  // booking then books them as it books any offer. #1636: a pre-booking whose
  // prices differ is booked at the provider's, and `priceChanges` says so.
  function withSpecifiedOffers(body, provider, scope, paid) {
    if (!directBooking.asksDirectBooking(body)) return { body, priceChanges: [] };
    const known = {
      offer: (id) => store.get('offer', scope, id),
      trip: (id) => store.get('trip', scope, id),
    };
    const made = directBooking.offersOfSpecifications(body, provider, now(), { buildOfferCollection, productsOf, known, paid });
    rememberOffers(scope, made.remembered);
    for (const trip of made.trips) store.put('trip', scope, trip.id, trip);
    return { body: { ...body, offers: [...(Array.isArray(body.offers) ? body.offers : []), ...made.selections] }, priceChanges: made.priceChanges };
  }

  // POST /bookings
  async function newBooking(req, provider, scope) {
    requireMethod(req, 'POST');
    return idempotent(req, provider, scope, 'POST /bookings', (asked) => {
      // #1528, Flow 1 of OSDM#1621: a direct booking already sold names how
      // it was paid; it is confirmed and issued in this same call.
      const paid = directBooking.paymentMethodsOf(asked);
      const { body, priceChanges } = withSpecifiedOffers(asked, provider, scope, Boolean(paid));
      const findOffer = (offerId) => store.get('offer', scope, offerId);
      onClockOf(req, clockSkewOfRequest(body, findOffer));
      const booking = createBooking(body, findOffer, provider, now());
      if (paid) {
        booking.paymentMethods = paid;
        for (const fulfillment of confirmBooking(booking, provider, nowFor(req))) store.put('fulfillment', scope, fulfillment.id, booking.id);
      }
      store.put('booking', scope, booking.id, booking, bookingChars(booking));
      // #1299: a variant may answer without the trips (the stored booking keeps them).
      // #1300: a price changed at pre-booking is said by a problem.
      return { booking: variants.bookingAsAnswered(booking), ...bookingAnswerProblems(booking, priceChanges) };
    });
  }

  // POST /bookings/{id}/fulfillments; the documents with them (#603).
  async function fulfillments(req, provider, scope, bookingId) {
    requireMethod(req, 'POST');
    return idempotent(req, provider, scope, `POST /bookings/${bookingId}/fulfillments`, () => {
      const booking = bookingOf(scope, bookingId);
      // #611: with an exchange pre-booked, this confirms the exchange.
      const pending = exchanges.pendingExchange(booking);
      if (pending) return { fulfillments: exchanges.confirmExchange(booking, pending, provider, nowFor(req), (entry) => exchangedBookedOffer(booking, entry, nowFor(req))) };
      const issued = confirmBooking(booking, provider, nowFor(req));
      for (const fulfillment of issued) store.put('fulfillment', scope, fulfillment.id, booking.id);
      return booking.fulfillmentDocuments ? { fulfillments: issued, fulfillmentDocuments: booking.fulfillmentDocuments } : { fulfillments: issued };
    });
  }

  // GET /fulfillments/{id} (#603): one fulfilment of this client's bookings.
  function fulfillmentRoute(req, scope, fulfillmentId) {
    requireMethod(req, 'GET');
    const bookingId = store.get('fulfillment', scope, fulfillmentId);
    const booking = bookingId && store.get('booking', scope, bookingId);
    const fulfillment = booking?.fulfillments.find((f) => f.id === fulfillmentId);
    if (!fulfillment) throw new HttpError(404, 'FULFILLMENT_NOT_FOUND', 'Fulfillment not found');
    return fulfillmentWithDocuments(booking, fulfillment);
  }

  // GET, PATCH /bookings/{id}/passengers/{id}
  async function passenger(req, provider, scope, bookingId, passengerId) {
    requireMethod(req, 'GET', 'PATCH');
    const booking = bookingOf(scope, bookingId);
    if (req.method === 'GET') return { passenger: findPassenger(booking, passengerId) };
    const body = await bodyOf(req);
    findPassenger(booking, passengerId);
    if (!variants.mayChangePassenger(booking, passengerId)) {
      throw new HttpError(400, 'BOOKING_PASSENGER_PROPERTY_NOT_MODIFIABLE', 'Only the main passenger may be modified',
        `Only the main passenger '${booking.passengers[0].externalRef}' is allowed to be modified.`);
    }
    // #611: the values checked, and the demanded fields on the result, before anything changes.
    persons.checkPassengerPatch(body, provider);
    persons.checkDemanded(booking, patchPassenger(structuredClone(booking), passengerId, body));
    const patched = patchPassenger(booking, passengerId, body);
    variants.shapePassengers(booking);
    persons.showRequestedInformation(booking);
    return { passenger: patched };
  }

  // GET, PATCH, POST /bookings/{id}/purchaser
  async function purchaser(req, provider, scope, bookingId) {
    requireMethod(req, 'GET', 'PATCH', 'POST');
    const booking = bookingOf(scope, bookingId);
    if (req.method === 'GET') {
      if (!booking.purchaser) throw new HttpError(404, 'PURCHASER_NOT_FOUND', 'Purchaser not found', 'This booking has no purchaser yet.');
      return { purchaser: booking.purchaser };
    }
    const body = await bodyOf(req);
    persons.checkPurchaser(body, provider);
    return { purchaser: setPurchaser(booking, body) };
  }

  // POST, GET /bookings/{id}/refund-offers; GET, PATCH, DELETE .../{refundOfferId}
  async function refundOffers(req, provider, scope, bookingId, refundOfferId) {
    const booking = bookingOf(scope, bookingId);
    if (refundOfferId === undefined) {
      requireMethod(req, 'POST', 'GET');
      if (req.method === 'GET') return { refundOffers: booking.refundOffers || [] };
      return { refundOffers: createRefundOffers(booking, await bodyOf(req), provider, nowFor(req)) };
    }
    requireMethod(req, 'GET', 'PATCH', 'DELETE');
    if (req.method === 'GET') return { refundOffer: findRefundOffer(booking, refundOfferId) };
    if (req.method === 'PATCH') return { refundOffer: confirmRefundOffer(booking, refundOfferId, await bodyOf(req), provider, nowFor(req)) };
    deleteRefundOffer(booking, refundOfferId);
    return NO_CONTENT;
  }

  // #611: POST .../exchange-offers; POST .../exchange-operations; GET, DELETE
  // .../exchange-operations/{id}, on a provider that exchanges.
  async function exchangeRoute(req, provider, scope, bookingId, part, operationId) {
    const booking = bookingOf(scope, bookingId);
    if (part === 'exchange-offers') {
      if (operationId !== undefined) throw notFound();
      requireMethod(req, 'POST');
      const known = { trip: (id) => store.get('trip', scope, id) };
      const exchangeOffers = exchanges.createExchangeOffers(booking, await bodyOf(req), provider, nowFor(req), known);
      return { exchangeOffers, trips: exchanges.tripsOfExchangeOffers(booking, exchangeOffers) };
    }
    if (operationId === undefined) {
      requireMethod(req, 'POST');
      return { exchangeOperation: exchanges.createExchangeOperation(booking, await bodyOf(req), provider, nowFor(req)) };
    }
    requireMethod(req, 'GET', 'DELETE');
    if (req.method === 'GET') return { exchangeOperation: exchanges.findExchangeOperation(booking, operationId) };
    exchanges.deleteExchangeOperation(booking, operationId);
    return NO_CONTENT;
  }

  // POST /bookings/{id}/booked-offers/{bookedOfferId}/offer-parts (#601, OSDM
  // 3.7 and later) and …/reservations (#852, every version: the only form in
  // 3.6), for a provider that sells reservations; ancillaries are not provided.
  async function bookedOfferRoute(req, provider, scope, bookingId, bookedOfferId, more) {
    const resource = more.length === 1 ? more[0] : null;
    let add = null;
    if (resource === 'offer-parts' && osdmRank(provider.osdmVersion) >= osdmRank('3.7')) add = addOfferParts;
    if (resource === 'reservations' && provider.reservations) add = addReservations;
    if (bookedOfferId === undefined || !add) throw notProvided();
    requireMethod(req, 'POST');
    const booking = bookingOf(scope, bookingId);
    return add(booking, bookedOfferId, await bodyOf(req), (offerId) => store.get('offer', scope, offerId), provider);
  }

  // DELETE /bookings/{id} (#776): a booking not confirmed may be deleted; a confirmed one is refunded instead.
  function deleteBooking(scope, bookingId) {
    const booking = bookingOf(scope, bookingId);
    if (booking.fulfillments.length > 0) throw new HttpError(409, 'BOOKING_CONFIRMED', 'Booking confirmed', 'A confirmed booking cannot be deleted; it is refunded.');
    store.remove('booking', scope, bookingId);
    return NO_CONTENT;
  }

  // GET /bookings/{id}
  function bookingItself(req, provider, scope, bookingId) {
    const booking = bookingOf(scope, bookingId);
    releaseIfExpired(booking, nowFor(req));
    persons.showRequestedInformation(booking);
    showRefundReceipt(booking, provider, nowFor(req));
    // #1045: a provider may list no fulfilment in the booking it gives.
    return { booking: variants.bookingAsRead(booking) };
  }

  // /bookings/{id} itself: GET reads it, DELETE deletes it (#776).
  function bookingMethod(req) {
    requireMethod(req, 'GET', 'DELETE');
    return { GET: bookingItself, DELETE: (asked, provider, scope, bookingId) => deleteBooking(scope, bookingId) }[req.method];
  }

  // #1464: a booking changes after it is stored (a purchaser, refund offers,
  // an exchange, documents), so its size is counted again after each request
  // that names it.
  async function bookingRoute(req, provider, scope, rest) {
    const named = rest[0] === undefined ? undefined : store.get('booking', scope, rest[0]);
    if (named) onClockOf(req, clockSkewOf(named));
    try {
      return await routeOfBooking(req, provider, scope, rest);
    } finally {
      const booking = rest[0] === undefined ? undefined : store.get('booking', scope, rest[0]);
      if (booking) store.resize('booking', scope, rest[0], bookingChars(booking));
    }
  }

  async function routeOfBooking(req, provider, scope, rest) {
    const [bookingId, part, partId, ...more] = rest;
    if (bookingId === undefined) return newBooking(req, provider, scope);
    if (part === undefined) return bookingMethod(req)(req, provider, scope, bookingId);
    if (provider.exchange && (part === 'exchange-offers' || part === 'exchange-operations') && more.length === 0) {
      return exchangeRoute(req, provider, scope, bookingId, part, partId);
    }
    if (BOOKING_PARTS_NOT_PROVIDED.has(part)) throw notProvided();
    if (part === 'booked-offers') return bookedOfferRoute(req, provider, scope, bookingId, partId, more);
    if (more.length > 0) throw notFound();
    if (part === 'fulfillments' && partId === undefined) return fulfillments(req, provider, scope, bookingId);
    if (part === 'passengers' && partId !== undefined) return passenger(req, provider, scope, bookingId, partId);
    if (part === 'purchaser' && partId === undefined) return purchaser(req, provider, scope, bookingId);
    if (part === 'refund-offers') return refundOffers(req, provider, scope, bookingId, partId);
    throw notFound();
  }

  // POST /offers
  async function offerRoute(req, provider, scope) {
    requireMethod(req, 'POST');
    const known = {
      offer: (id) => store.get('offer', scope, id),
      trip: (id) => store.get('trip', scope, id),
    };
    const { response, remembered, trips, clockSkewMs } = buildOfferCollection(await bodyOf(req), provider, now(), known);
    onClockOf(req, clockSkewMs);
    rememberOffers(scope, remembered);
    for (const trip of trips) store.put('trip', scope, trip.id, trip);
    return response;
  }

  // POST /trips-collection (#602): its trips are remembered, so that offers
  // can be asked for them by id.
  async function tripCollectionRoute(req, provider, scope) {
    requireMethod(req, 'POST');
    const { response, trips } = buildTripCollection(await bodyOf(req), provider);
    for (const trip of trips) store.put('trip', scope, trip.id, trip);
    return response;
  }

  // GET /availabilities/preferences (#766) on a provider with place
  // preferences; every other availability resource is not provided.
  // #766 PR 5: what an availability is asked for. An OFFER context is the
  // offer; a BOOKING context is the offer of the booking's booked offer that
  // holds the reservation (one added after the booking is still an offer part).
  function offerInContext(scope, contextId, contextType, reservationId) {
    if (contextType !== 'BOOKING') return store.get('offer', scope, contextId);
    const booking = store.get('booking', scope, contextId);
    const entries = (booking ? booking.bookedOffers : []).map((o) => store.get('offer', scope, o.offerId)).filter(Boolean);
    return entries.find((e) => (e.offer.reservationOfferParts || []).some((p) => p.id === reservationId)) || null;
  }

  async function availabilitiesRoute(req, provider, scope, rest) {
    // #766 PR 3: POST /availabilities/vehicle-place-map on a provider with a place map.
    if (rest.length === 1 && rest[0] === 'vehicle-place-map' && provider.placeMap) {
      requireMethod(req, 'POST');
      const price = (amount) => ({ amount, currency: provider.currency, scale: 2 });
      return vehiclePlaceMap(await bodyOf(req), (id, type, reservationId) => offerInContext(scope, id, type, reservationId), provider, price);
    }
    const query = new URL(req.url, 'https://simulator.invalid').searchParams;
    const found = () => offerInContext(scope, query.get('contextId') || '', query.get('contextType'), query.get('resourceId'));
    // #766 PR 4: GET /availabilities/nearby on a provider with a place map.
    if (rest.length === 1 && rest[0] === 'nearby' && provider.placeMap) {
      requireMethod(req, 'GET');
      return nearbyAvailability(query, found(), provider);
    }
    if (rest.length !== 1 || rest[0] !== 'preferences' || !provider.placePreferences) throw notProvided();
    requireMethod(req, 'GET');
    return preferenceAvailability(query, found(), provider);
  }

  // #1258: GET /places, POST /places, GET /places/{id}, GET /zones.
  async function nonTripRoute(req, provider, resource, rest) {
    if (resource === 'zones') {
      if (rest.length > 0) throw notFound();
      requireMethod(req, 'GET');
      return zoneCollection(provider);
    }
    if (rest.length === 1) {
      requireMethod(req, 'GET');
      const found = placeById(provider, rest[0]);
      if (!found) throw notFound();
      return found;
    }
    if (rest.length > 1) throw notFound();
    requireMethod(req, 'GET', 'POST');
    return req.method === 'POST' ? findPlaces(await bodyOf(req), provider) : placeCollection(provider);
  }

  async function osdmRoute(req, provider, clientId, segments) {
    const scope = `${provider.key}\n${clientId}`;
    const [resource, ...rest] = segments;
    if (resource === 'versions' && rest.length === 0) {
      requireMethod(req, 'GET');
      return [{ version: provider.osdmVersion }];
    }
    // #598: a provider with named products lists them; the others answer 501.
    if (resource === 'products' && rest.length <= 1 && provider.products) return productRoute(req, provider, rest[0]);
    // #1436: every provider lists the tags of what it sells.
    if (resource === 'product-tags' && rest.length === 0) {
      requireMethod(req, 'GET');
      return productTagsOf(provider);
    }
    // #597: a provider with reduction cards lists them; the others answer 501.
    if (resource === 'reduction-cards' && rest.length === 0 && provider.reductionCards) {
      requireMethod(req, 'GET');
      return reductionCardCollection(provider);
    }
    // #1258: a provider selling without a trip lists its stop places and zones.
    if (provider.nonTrip && (resource === 'places' || resource === 'zones')) return nonTripRoute(req, provider, resource, rest);
    if (resource === 'offers' && rest.length === 0) return offerRoute(req, provider, scope);
    if (rest.length === 0 && servesTripSearch(provider, resource)) return tripCollectionRoute(req, provider, scope);
    if (resource === 'bookings') return bookingRoute(req, provider, scope, rest);
    // #603: a provider that issues documents answers GET /fulfillments/{id}.
    if (resource === 'fulfillments' && rest.length === 1 && provider.documents) return fulfillmentRoute(req, scope, rest[0]);
    // #766: a provider with place preferences gives their availability.
    if (resource === 'availabilities') return availabilitiesRoute(req, provider, scope, rest);
    if (NOT_PROVIDED.has(resource)) throw notProvided();
    throw notFound();
  }

  // ── entry point ───────────────────────────────────────────────────────────
  // `seen` collects, for the log line, the provider and the client as soon as
  // each is known, so that a refused request is attributed too.
  async function dispatch(req, res, seen) {
    let segments;
    try {
      segments = pathAsWritten(req.url).split('/').filter(Boolean).map(decodeURIComponent);
    } catch {
      throw new HttpError(400, 'BAD_REQUEST', 'The request path is not valid');
    }
    if (segments.length === 1 && segments[0] === 'healthz') {
      requireMethod(req, 'GET');
      // #617: the version, so that an installed simulator can be told apart.
      sendJson(res, 200, { status: 'ok', version: VERSION, ...developmentOf(providers) });
      return 200;
    }
    const address = callerAddress(req);
    const isTrusted = trusted.has(plainAddress(address));
    if (!allow(address)) {
      metrics?.rateLimited(isTrusted);
      throw tooManyRequests();
    }
    // #1464: the working time of a caller that is not a trusted address is
    // counted, by address here and by account once the token is read.
    const spends = (key) => {
      if (isTrusted) return;
      seen.spends = [...(seen.spends || []), key];
      if (budget.over(key)) {
        metrics?.rateLimited(false);
        throw tooManyRequests();
      }
    };
    spends(`address ${callerKey(address)}`);
    if (segments[0] === 'admin') {
      seen.admin = true;
      // An address that is not listed gets what a simulator without the API answers.
      if (!admin || (adminFrom.size > 0 && !adminFrom.has(plainAddress(address).toLowerCase()))) throw notFound();
      return admin.handle(req, res, segments.slice(1), seen, address);
    }
    const provider = providers.get(segments[0]);
    if (!provider) throw notFound();
    seen.provider = provider.key;
    seen.segments = segments.slice(1);
    if (segments.length === 3 && segments[1] === 'oauth' && segments[2] === 'token') {
      return tokenEndpoint(req, res, provider, seen);
    }
    const claims = authenticate(req, provider);
    seen.client = claims.clientId;
    spends(`account ${provider.key} ${claims.clientId}`);
    seen.faults = faultsOf(req, claims);
    const answer = await osdmRoute(req, provider, seen.client, segments.slice(1));
    if (answer === NO_CONTENT) {
      res.writeHead(204, { ...BASE_HEADERS, ...datedOf(req) });
      res.end();
      return 204;
    }
    // #833: built in OSDM 3.8 shapes, sent in those of the provider's version,
    // then with the faults the request asks for.
    const route = { method: req.method, segments: segments.slice(1) };
    const shaped = shapeAnswer(answer, provider.osdmVersion);
    // A fault changes a copy: never the stored booking or offer.
    const sent = seen.faults.length ? faults.faultyAnswer(seen.faults, route, structuredClone(shaped)) : { body: shaped };
    if (sent.raw) {
      const text = Buffer.from(sent.raw.text, 'utf8');
      const status = sent.raw.status || 200;
      res.writeHead(status, { ...BASE_HEADERS, ...sent.raw.headers, ...datedOf(req), 'Content-Type': sent.raw.contentType, 'Content-Length': text.length });
      res.end(text);
      return status;
    }
    sendJson(res, 200, sent.body, datedOf(req));
    return 200;
  }

  return async function handle(req, res) {
    const started = now();
    const workFrom = workClock();
    const seen = {};
    let status;
    let failure;
    try {
      status = await dispatch(req, res, seen);
    } catch (error) {
      status = answerError(req, res, error, seen.faults || [], datedOf(req));
      if (!(error instanceof HttpError)) failure = error;
    }
    // #1464: the time worked for this request, without the wait for its body.
    const worked = Math.max(0, workClock() - workFrom - (waited.get(req) || 0));
    for (const key of seen.spends || []) budget.add(key, worked);
    // The path without its query string; never a header, never a body.
    log({
      method: req.method,
      path: String(req.url || '').split('?')[0].slice(0, 200),
      status,
      ms: now() - started,
      provider: seen.provider,
      client: seen.client,
      error: failure,
    });
    // #1005: by provider, method and status, for OSCAR's Prometheus. The
    // administration API is left out: OSCAR's own scrapes would fill it.
    if (metrics && !seen.admin) metrics.record({ provider: seen.provider, method: req.method, status, ms: now() - started });
    // #930: counted per day and account, for the administrators' statistics.
    if (stats && seen.segments) stats.record({ provider: seen.provider, client: seen.client, method: req.method, segments: seen.segments, status });
  };
}

module.exports = { createApp, createRateLimiter, createWorkBudget, pathAsWritten, plainAddress };
