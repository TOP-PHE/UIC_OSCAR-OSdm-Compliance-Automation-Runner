// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * config.js — what the simulator reads when it starts.
 *
 * Two things: the provider profiles, which are in the repository, and the
 * clients file, which is not. Both are checked completely before the server
 * listens. A profile or a clients file that is wrong stops the start: there is
 * no default provider and no default credential.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { listedAddresses } = require('./addresses');

const PROVIDER_KEY = /^[a-z][a-z0-9-]{1,30}$/;
// Names the router keeps for itself; a provider cannot take them.
const RESERVED_KEYS = new Set(['healthz', 'admin']);
const MIN_SECRET_LENGTH = 32;
// Printable ASCII without the colon: a client id travels in a Basic header as
// "id:secret", and a colon in it would shift the split.
const CLIENT_ID = /^[\x21-\x39\x3B-\x7E]{3,64}$/;
const OVERRULE_CODE = /^[A-Z][A-Z0-9_]{1,59}$/;
const MAX_OVERRULE_CODES = 30;
const MAX_REDUCTION_CARDS = 20;
const MAX_PRODUCTS = 10;
const MAX_GROUP_PASSENGERS = 19;
const FLEXIBILITY_KEYS = new Set(['FULL_FLEXIBLE', 'SEMI_FLEXIBLE', 'NON_FLEXIBLE']);

class ConfigError extends Error {}

const isText = (v, min, max) => typeof v === 'string' && v.length >= min && v.length <= max;

function readJson(file, what) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    throw new ConfigError(`${what} cannot be read (${file}): ${e.code || e.message}`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new ConfigError(`${what} is not valid JSON (${file})`);
  }
}

function checkProvider(key, raw) {
  const bad = (field) => new ConfigError(`provider "${key}": "${field}" is missing or not valid`);
  if (!PROVIDER_KEY.test(key) || RESERVED_KEYS.has(key)) throw new ConfigError(`"${key}" is not a usable provider key`);
  if (!raw || typeof raw !== 'object') throw new ConfigError(`provider "${key}": the profile must be an object`);
  if (!isText(raw.name, 1, 80)) throw bad('name');
  if (!raw.carrier || !isText(raw.carrier.ref, 1, 80) || !isText(raw.carrier.name, 1, 80)) throw bad('carrier');
  if (!isText(raw.currency, 3, 3) || !/^[A-Z]{3}$/.test(raw.currency)) throw bad('currency');
  if (!Number.isFinite(raw.priceFactor) || raw.priceFactor <= 0 || raw.priceFactor > 100) throw bad('priceFactor');
  if (!isText(raw.osdmVersion, 1, 20)) throw bad('osdmVersion');
  if (!isText(raw.idPrefix, 1, 12) || !/^[A-Z0-9]+$/.test(raw.idPrefix)) throw bad('idPrefix');
  if (typeof raw.utcOffset !== 'string' || !/^[+-]\d{2}:\d{2}$/.test(raw.utcOffset)) throw bad('utcOffset');
  if (!Number.isInteger(raw.tokenLifetimeSeconds) || raw.tokenLifetimeSeconds < 30 || raw.tokenLifetimeSeconds > 86400) throw bad('tokenLifetimeSeconds');
  const overruleCodes = checkOverruleCodes(raw.overruleCodes, bad);
  const reductionCards = checkReductionCards(raw.reductionCards, bad);
  const products = checkProducts(raw.products, bad);
  const secondClassOnlyCategories = checkCategories(raw.secondClassOnlyCategories, bad);
  const reservations = checkReservations(raw.reservations, bad);
  const profile = {
    key,
    name: raw.name,
    carrier: { ref: raw.carrier.ref, name: raw.carrier.name },
    currency: raw.currency,
    priceFactor: raw.priceFactor,
    osdmVersion: raw.osdmVersion,
    idPrefix: raw.idPrefix,
    utcOffset: raw.utcOffset,
    tokenLifetimeSeconds: raw.tokenLifetimeSeconds,
  };
  // The optional parts are merged one after the other, not spread into one
  // object literal. TypeScript types a spread of N values that are each `{}`
  // or `{ key }` as every combination of them (2^N), and SonarCloud's analysis
  // builds a TypeScript program over this code: at 21 such spreads it spent
  // 20 minutes on this one expression (#1064). Same keys, same order,
  // same values; a part that throws still throws first.
  const parts = [
    overruleCodes ? { overruleCodes } : {},
    reductionCards ? { reductionCards } : {},
    products ? { products } : {},
    secondClassOnlyCategories ? { secondClassOnlyCategories } : {},
    reservations ? { reservations } : {},
    checkTripsCollection(raw.tripsCollection, bad),
    checkDocuments(raw, bad),
    checkIdempotency(raw.idempotency, bad),
    checkExchange(raw.exchange, bad),
    checkShortDeadlines(raw.shortDeadlines, bad),
    checkClockSkews(raw.clockSkews, bad),
    checkVariants(raw.variants, bad),
    checkPersonChecks(raw.personChecks, bad),
    checkTicketing(raw.ticketing, bad),
    checkThroughTickets(raw, bad),
    checkSalesHorizon(raw.salesHorizon, bad),
    checkAgeTariffs(raw.ageTariffs, bad),
    checkRequestOptions(raw.requestOptions, bad),
    checkPlacePreferences(raw.placePreferences, bad),
    checkPlaceMap(raw.placeMap, bad),
    checkOtherCurrencies(raw.otherCurrencies, raw.currency, bad),
    checkOsdmDevelopment(raw.osdmDevelopment, bad),
    checkFares(raw.fares, bad),
    checkNonTrip(raw.nonTrip, bad),
    checkNetwork(raw.network, bad),
    checkDirectBooking(raw, bad),
  ];
  return Object.assign(profile, ...parts);
}

// #903: fare offers for a requested section. `clusters` in OSDM's spelling,
// `freeUnderAge` the age under which a passenger travels free, and the start
// station of each variant (for `faresWithoutSection`, #905, the trip's
// origin: that request names no section). Absent: no fare is offered.
const FARE_CLUSTERS = new Set(['BUSINESS', 'FULL_FLEX', 'SEMI_FLEX', 'NON_FLEX', 'PROMO']);
const FARE_VARIANTS = new Set(['passengerWithoutFare', 'unknownCluster', 'widerClusters', 'sectionGap', 'overlappingFares', 'unrequestedFares', 'faresWithoutSection', 'combiningFares', 'bicycleReservationProductMode', 'alternativeRoutes', 'realAnswerForm', 'cardNotHeld', 'agesOutside', 'otherClass', 'datesOffset', 'coveredLegUnknown', 'nearbyStopTrip']);
// #1048: the stations that are border points, each with the provider's code
// for it: a fare to or from one is priced on a template with a border there.
function checkBorderPoints(value, bad) {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length > 20) throw bad('fares');
  for (const [station, code] of Object.entries(value)) {
    if (!isText(station, 1, 120) || typeof code !== 'string' || !/^\d{1,6}$/.test(code)) throw bad('fares');
  }
  return { borderPoints: { ...value } };
}
function checkFares(value, bad) {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object') throw bad('fares');
  const { clusters, freeUnderAge, variants = {} } = value;
  if (!Array.isArray(clusters) || clusters.length === 0 || !clusters.every((c) => FARE_CLUSTERS.has(c))
    || new Set(clusters).size !== clusters.length) throw bad('fares');
  if (!Number.isInteger(freeUnderAge) || freeUnderAge < 0 || freeUnderAge > 30) throw bad('fares');
  if (!variants || typeof variants !== 'object' || Array.isArray(variants)) throw bad('fares');
  for (const [name, station] of Object.entries(variants)) {
    if (!FARE_VARIANTS.has(name) || !isText(station, 1, 120)) throw bad('fares');
  }
  if (new Set(Object.values(variants)).size !== Object.keys(variants).length) throw bad('fares');
  return { fares: { clusters: [...clusters], freeUnderAge, variants: { ...variants }, ...checkBorderPoints(value.borderPoints, bad) } };
}

// #1524 (OSDM proposal): the catalogue a direct booking is checked against,
// its version and the products sold without an offer asked first, each a code
// of the profile's products or of what it sells without a trip. Every profile
// holds it (#824); only a provider on OSDM's version in development answers it
// (directBooking.js). #1528: fares are sold so too when the profile sells
// fares and names the fare delivery they come from (`fareDeliveryId`).
function checkDirectBooking(raw, bad) {
  const value = raw.directBooking;
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value) || !isText(value.catalogueVersion, 1, 40)) throw bad('directBooking');
  const codes = new Set([...(raw.products || []), ...(raw.nonTrip?.products || []), ...(raw.network?.products || [])].map((p) => p?.code));
  const { products, fareDeliveryId } = value;
  if (!Array.isArray(products) || products.length === 0 || products.length > 20 || !products.every((c) => codes.has(c)) || new Set(products).size !== products.length) throw bad('directBooking');
  if (fareDeliveryId !== undefined && (!isText(fareDeliveryId, 1, 40) || !raw.fares)) throw bad('directBooking');
  const fares = fareDeliveryId === undefined ? {} : { fareDeliveryId };
  return { directBooking: { catalogueVersion: value.catalogueVersion, products: [...products], ...fares, fulfillmentOptions: directFulfillmentOptions(value.fulfillmentOptions, bad) } };
}

// #1636: the fulfilment options a direct booking may ask (OSDM FulfillmentOption,
// type and media), which GET /products names on the products sold directly.
// Absent: an e-ticket in PDF, the offers' own default.
function directFulfillmentOptions(value, bad) {
  if (value === undefined) return [{ type: 'ETICKET', media: 'PDF_A4' }];
  const read = (o) => o && typeof o === 'object' && isText(o.type, 1, 30) && isText(o.media, 1, 30);
  if (!Array.isArray(value) || value.length === 0 || value.length > 6 || !value.every(read)) throw bad('directBooking');
  const options = value.map((o) => ({ type: o.type, media: o.media }));
  if (new Set(options.map((o) => `${o.type}|${o.media}`)).size !== options.length) throw bad('directBooking');
  return options;
}

// An urban network sold without a trip (network.js): its interchanges (IDFM
// stop register ids as `urn:x_idfm:zdc:` / `zda:` URNs, each stop of one mode,
// a fare zone, an airport), its fare zones, the ages that are free or reduced,
// and its products, each sold between two stop places or in the zones, for
// some modes, with or without an airport, at a fixed price. Absent: none.
const NETWORK_MODES = new Set(['METRO', 'RAIL', 'TRAM', 'BUS']);
const NETWORK_AIRPORTS = new Set(['EXCLUDED', 'REQUIRED']);
const OFFSET = /^[+-]\d{2}:\d{2}$/;
const networkPlaceOk = (p) => p && /^urn:x_idfm:zdc:\d{1,9}$/.test(p.id) && isText(p.name, 1, 80) && Number.isInteger(p.fareZone) && p.fareZone >= 1 && p.fareZone <= 5
  && (p.airport === undefined || p.airport === true) && Array.isArray(p.stops) && p.stops.length > 0 && p.stops.length <= 20
  && p.stops.every((s) => s && /^urn:x_idfm:zda:\d{1,9}$/.test(s.id) && isText(s.name, 1, 80) && NETWORK_MODES.has(s.mode));
const centsOk = (v) => Number.isInteger(v) && v >= 0 && v <= 100000;
const networkProductOk = (p) => p && OVERRULE_CODE.test(p.code) && isText(p.name, 1, 80) && NON_TRIP_TYPES.has(p.type) && FLEXIBILITY_KEYS.has(p.flexibility)
  && NON_TRIP_BY.has(p.by) && centsOk(p.price) && (p.reducedPrice === undefined || centsOk(p.reducedPrice))
  && Number.isInteger(p.validityMinutes) && p.validityMinutes >= 30 && p.validityMinutes <= 525600
  && (p.by === 'ZONES' || (Array.isArray(p.modes) && p.modes.length > 0 && p.modes.every((m) => NETWORK_MODES.has(m))))
  && (p.airports === undefined || NETWORK_AIRPORTS.has(p.airports)) && (p.daysAhead === undefined || (Number.isInteger(p.daysAhead) && p.daysAhead >= 0 && p.daysAhead <= 366));
function checkNetwork(value, bad) {
  if (value === undefined) return {};
  const v = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const { places, zones, products, ages } = v;
  const ok = isText(v.code, 1, 20) && isText(v.name, 1, 80) && isText(v.source, 1, 300) && isText(v.authority, 5, 120) && v.authority.startsWith('urn:')
    && /^[A-Z]{3}$/.test(String(v.currency)) && OFFSET.test(String(v.utcOffset))
    && Array.isArray(places) && places.length >= 2 && places.length <= 50 && places.every(networkPlaceOk)
    && Array.isArray(zones) && zones.length > 0 && zones.length <= 5
    && zones.every((z) => z && ZONE_ID.test(z.id) && isText(z.name, 1, 80) && Number.isInteger(z.fareZone) && Number.isInteger(z.zoneId) && z.zoneId >= 0 && z.zoneId <= 99999)
    && ages && Number.isInteger(ages.freeUnder) && Number.isInteger(ages.reducedUnder) && ages.freeUnder >= 0 && ages.freeUnder <= ages.reducedUnder && ages.reducedUnder <= 30
    && Array.isArray(products) && products.length > 0 && products.length <= 10 && products.every(networkProductOk);
  if (!ok) throw bad('network');
  const ids = places.flatMap((p) => [p.id, ...p.stops.map((s) => s.id)]);
  if (new Set(ids).size !== ids.length || new Set(zones.map((z) => z.id)).size !== zones.length
    || new Set(products.map((p) => p.code)).size !== products.length) throw bad('network');
  return {
    network: {
      code: v.code, name: v.name, source: v.source, authority: v.authority, currency: v.currency, utcOffset: v.utcOffset,
      places: places.map((p) => ({ id: p.id, name: p.name, fareZone: p.fareZone, ...(p.airport ? { airport: true } : {}), stops: p.stops.map((s) => ({ id: s.id, name: s.name, mode: s.mode })) })),
      zones: zones.map((z) => ({ id: z.id, name: z.name, fareZone: z.fareZone, zoneId: z.zoneId })),
      ages: { freeUnder: ages.freeUnder, reducedUnder: ages.reducedUnder },
      products: products.map((p) => ({ ...p, ...(p.modes ? { modes: [...p.modes] } : {}) })),
    },
  };
}

// #781: the other currencies a provider sells in, each with its own price
// factor: { "EUR": { "priceFactor": 1 } }. Absent: the provider answers in its
// own currency whatever is asked, as before.
// #920: a provider on an OSDM version in development names the branch and
// commit of the specification it answers to.
function checkOsdmDevelopment(dev, bad) {
  if (dev === undefined) return {};
  if (!dev || typeof dev !== 'object' || !isText(dev.branch, 1, 80) || !/^[0-9a-f]{40}$/.test(String(dev.commit))) throw bad('osdmDevelopment');
  return { osdmDevelopment: { branch: dev.branch, commit: dev.commit } };
}

function checkOtherCurrencies(other, own, bad) {
  if (other === undefined) return {};
  if (!other || typeof other !== 'object' || Array.isArray(other)) throw bad('otherCurrencies');
  const out = {};
  for (const [code, rule] of Object.entries(other)) {
    const ok = /^[A-Z]{3}$/.test(code) && code !== own && rule && typeof rule === 'object'
      && Number.isFinite(rule.priceFactor) && rule.priceFactor > 0 && rule.priceFactor <= 100;
    if (!ok) throw bad('otherCurrencies');
    out[code] = { priceFactor: rule.priceFactor };
  }
  if (Object.keys(out).length === 0) throw bad('otherCurrencies');
  return { otherCurrencies: out };
}

// The named products a provider sells (#598): a code, a name, a flexibility,
// a price factor and whether it is bound to the train. Absent: one product
// per flexibility, as before. A group product (#599) adds its `group` rules.
function checkProducts(products, bad) {
  if (products === undefined) return null;
  if (!Array.isArray(products) || products.length === 0 || products.length > MAX_PRODUCTS) throw bad('products');
  const ok = (p) => p && OVERRULE_CODE.test(p.code) && isText(p.name, 1, 80) && FLEXIBILITY_KEYS.has(p.flexibility)
    && Number.isFinite(p.factor) && p.factor >= 0.5 && p.factor <= 3 && typeof p.isTrainBound === 'boolean';
  if (!products.every(ok) || new Set(products.map((p) => p.code)).size !== products.length) throw bad('products');
  return products.map((p) => ({
    code: p.code, name: p.name, flexibility: p.flexibility, factor: p.factor, isTrainBound: p.isTrainBound,
    ...(p.group === undefined ? {} : { group: checkGroup(p.group, bad) }),
  }));
}

// The rules of a group product (#599): how many passengers, how many of them
// aged 15 or more, whether only on a Saturday or a Sunday, only in second
// class, on one ticket for every direction; and its price: the full fare of a
// fixed number of passengers (`pricedPassengers`), or the full fare for the
// first and a percentage of it for each other one (`followerPercent`).
function checkGroup(group, bad) {
  const count = (v) => Number.isInteger(v) && v >= 0 && v <= MAX_GROUP_PASSENGERS;
  const flag = (v) => typeof v === 'boolean';
  const ok = group && typeof group === 'object'
    && count(group.minPassengers) && group.minPassengers >= 1
    && count(group.maxPassengers) && group.maxPassengers >= group.minPassengers
    && (group.maxOver15 === undefined || count(group.maxOver15))
    && flag(group.weekendOnly) && flag(group.secondClassOnly) && flag(group.oneFulfillment)
    && ((group.pricedPassengers === undefined) !== (group.followerPercent === undefined))
    && (group.pricedPassengers === undefined || (count(group.pricedPassengers) && group.pricedPassengers >= 1))
    && (group.followerPercent === undefined || (Number.isInteger(group.followerPercent) && group.followerPercent >= 1 && group.followerPercent <= 100));
  if (!ok) throw bad('products');
  const out = {
    minPassengers: group.minPassengers,
    maxPassengers: group.maxPassengers,
    weekendOnly: group.weekendOnly,
    secondClassOnly: group.secondClassOnly,
    oneFulfillment: group.oneFulfillment,
  };
  if (group.maxOver15 !== undefined) out.maxOver15 = group.maxOver15;
  if (group.pricedPassengers === undefined) out.followerPercent = group.followerPercent;
  else out.pricedPassengers = group.pricedPassengers;
  return out;
}

// The train categories (their short names) that run in second class only
// (#600). A first-class offer then gives a second-class admission and an
// upgrade part on the other legs. Absent: every train has a first class.
function checkCategories(categories, bad) {
  if (categories === undefined) return null;
  const ok = Array.isArray(categories) && categories.length > 0 && categories.length <= 10
    && categories.every((c) => typeof c === 'string' && /^[A-Za-z0-9]{1,10}$/.test(c)) && new Set(categories).size === categories.length;
  if (!ok) throw bad('secondClassOnlyCategories');
  return [...categories];
}

// #602: POST /trips-collection is answered only when the profile says so.
// What the provider takes of it: { tripsCollection: true }, or nothing.
function checkTripsCollection(value, bad) {
  if (value === undefined) return {};
  if (typeof value !== 'boolean') throw bad('tripsCollection');
  return value ? { tripsCollection: true } : {};
}

// #604: whether the answers of POST /bookings and POST .../fulfillments are
// kept per client and Idempotency-Key. Absent: the header is ignored.
function checkIdempotency(value, bad) {
  if (value === undefined) return {};
  if (typeof value !== 'boolean') throw bad('idempotency');
  return value ? { idempotency: true } : {};
}

// #611: whether the provider exchanges a confirmed booking
// (exchange-offers, exchange-operations). Absent: those routes answer 501.
function checkExchange(value, bad) {
  if (value === undefined) return {};
  if (typeof value !== 'boolean') throw bad('exchange');
  return value ? { exchange: true } : {};
}

// #611: a stop place whose trips give offers, bookings, refund and exchange
// offers that expire after `seconds` (10 to 600), for the expired-X probes.
function checkShortDeadlines(value, bad) {
  if (value === undefined) return {};
  const ok = value && typeof value === 'object' && isText(value.stopPlaceRef, 1, 120)
    && Number.isInteger(value.seconds) && value.seconds >= 10 && value.seconds <= 600;
  if (!ok) throw bad('shortDeadlines');
  return { shortDeadlines: { stopPlaceRef: value.stopPlaceRef, seconds: value.seconds } };
}

// #1626: stop places whose trips are on a clock of the provider's own, so many
// seconds behind (negative) or ahead of the real time (1 to 3600): what is made
// from them, its deadlines, and the Date header of each answer about it. Their
// trips are short-lived too (shortDeadlines), for the expired-X probes.
function checkClockSkews(value, bad) {
  if (value === undefined) return {};
  const isSkew = (s) => s && typeof s === 'object' && isText(s.stopPlaceRef, 1, 120)
    && Number.isInteger(s.seconds) && s.seconds !== 0 && Math.abs(s.seconds) <= 3600;
  if (!Array.isArray(value) || value.length < 1 || value.length > 4 || !value.every(isSkew)) throw bad('clockSkews');
  return { clockSkews: value.map((s) => ({ stopPlaceRef: s.stopPlaceRef, seconds: s.seconds })) };
}

// #611: answers that differ from the happy path, chosen per booking by the
// passengers' last names; `wrongOffersFrom` is a stop place whose offers are
// deliberately wrong; #780: `ignoresOfferOptionsFrom` (optional) one whose
// offers ignore the offer search criteria. Absent: no variant.
function checkVariants(value, bad) {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || !isText(value.wrongOffersFrom, 1, 120)) throw bad('variants');
  if (value.ignoresOfferOptionsFrom !== undefined && !isText(value.ignoresOfferOptionsFrom, 1, 120)) throw bad('variants');
  const variants = { wrongOffersFrom: value.wrongOffersFrom };
  if (value.ignoresOfferOptionsFrom) variants.ignoresOfferOptionsFrom = value.ignoresOfferOptionsFrom;
  return { variants };
}

// #611: passenger and purchaser data checked on update, and a stop place
// whose offers ask for requested information. Absent: any value is kept.
function checkPersonChecks(value, bad) {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || !isText(value.requestedInformationFrom, 1, 120)) throw bad('personChecks');
  return { personChecks: { requestedInformationFrom: value.requestedInformationFrom } };
}

// #705: prices by age for trips from one stop place (`from`): `bands` in
// increasing `maxAge`, each a passenger type and a share of the full price
// (0 to 100 percent). Older passengers are adults at the full price. Absent:
// no age tariff.
const PASSENGER_TYPE = /^[A-Z][A-Z_]{1,29}$/;
function checkAgeTariffs(value, bad) {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || !isText(value.from, 1, 120) || !Array.isArray(value.bands)) throw bad('ageTariffs');
  if (value.bands.length === 0 || value.bands.length > 10) throw bad('ageTariffs');
  let previous = -1;
  const bands = value.bands.map((b) => {
    const ok = b && typeof b === 'object' && typeof b.type === 'string' && PASSENGER_TYPE.test(b.type)
      && Number.isInteger(b.maxAge) && b.maxAge > previous && b.maxAge <= 120
      && Number.isInteger(b.percent) && b.percent >= 0 && b.percent <= 100;
    if (!ok) throw bad('ageTariffs');
    previous = b.maxAge;
    return { type: b.type, maxAge: b.maxAge, percent: b.percent };
  });
  return { ageTariffs: { from: value.from, bands } };
}

// #227: what the provider does with optional parameters of the offer request,
// for trips from one stop place (`from`): `members` maps a member (as the
// collection names it) to a behaviour of REQUEST_OPTION_BEHAVIOURS;
// `promotionCodes` lists the codes it knows. Absent: no such behaviour.
// #1437: the same behaviours for a request without a trip from a stop place
// (`nonTripFrom`) or in a zone (`nonTripZone`) of its `nonTrip`, each optional.
const REQUEST_OPTION_BEHAVIOURS = new Set(['ignore-silent', 'ignore-said', 'not-implemented', 'error', 'no-offer-said', 'no-offer-silent', 'refuse-unknown']);
const REQUEST_OPTION_MEMBER = /^[a-zA-Z]+(\.[a-zA-Z]+)?$/;
function checkRequestOptions(value, bad) {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || !isText(value.from, 1, 120)) throw bad('requestOptions');
  const { members, promotionCodes = [] } = value;
  if (!members || typeof members !== 'object' || Array.isArray(members)) throw bad('requestOptions');
  const entries = Object.entries(members);
  if (entries.length === 0 || entries.length > 30) throw bad('requestOptions');
  for (const [member, behaviour] of entries) {
    if (!REQUEST_OPTION_MEMBER.test(member) || !REQUEST_OPTION_BEHAVIOURS.has(behaviour)) throw bad('requestOptions');
  }
  if (!Array.isArray(promotionCodes) || promotionCodes.length > 20 || !promotionCodes.every((c) => isText(c, 1, 60))) throw bad('requestOptions');
  const { nonTripFrom, nonTripZone } = value;
  if (nonTripFrom !== undefined && !isText(nonTripFrom, 1, 120)) throw bad('requestOptions.nonTripFrom');
  if (nonTripZone !== undefined && !isText(nonTripZone, 1, 60)) throw bad('requestOptions.nonTripZone');
  return {
    requestOptions: {
      from: value.from, members: { ...members }, promotionCodes: [...promotionCodes],
      ...(nonTripFrom === undefined ? {} : { nonTripFrom }),
      ...(nonTripZone === undefined ? {} : { nonTripZone }),
    },
  };
}

// #1258: what the provider sells without a trip: its stop places (by id and
// name, GET/POST /places), its zones (each with an id, a name, its number in a
// regional validity and the stop places it holds, GET /zones) and the first
// stop place whose non-trip offers carry no regional validity (a wrong
// variant). Absent: offers for trips only, /places and /zones answer 501.
const ZONE_ID = /^[A-Z0-9][A-Z0-9_-]{0,39}$/;
// A NUTS code: two letters of a country, then up to three letters or digits.
const NUTS_CODE = /^[A-Z]{2}[A-Z0-9]{0,3}$/;
function checkNonTrip(value, bad) {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw bad('nonTrip');
  const { places, zones, withoutValidityFrom } = value;
  const placeOk = (p) => p && isText(p.id, 1, 120) && p.id.startsWith('urn:') && isText(p.name, 1, 80);
  if (!Array.isArray(places) || places.length < 2 || places.length > 30 || !places.every(placeOk)) throw bad('nonTrip');
  const ids = places.map((p) => p.id);
  if (new Set(ids).size !== ids.length) throw bad('nonTrip');
  // #1266: a zone may name the NUTS codes it covers (NUTS form, made up in the profiles).
  const nutsOk = (codes) => codes === undefined || (Array.isArray(codes) && codes.length > 0 && codes.length <= 10 && codes.every((c) => NUTS_CODE.test(c)));
  const zoneOk = (z) => z && ZONE_ID.test(z.id) && isText(z.name, 1, 80) && Number.isInteger(z.zoneId) && z.zoneId >= 0 && z.zoneId <= 99999 && nutsOk(z.nutsCodes)
    && Array.isArray(z.places) && z.places.length > 0 && z.places.every((ref) => ids.includes(ref));
  if (!Array.isArray(zones) || zones.length === 0 || zones.length > 10 || !zones.every(zoneOk)) throw bad('nonTrip');
  if (new Set(zones.map((z) => z.id)).size !== zones.length) throw bad('nonTrip');
  const nuts = zones.flatMap((z) => z.nutsCodes || []);
  if (new Set(nuts).size !== nuts.length) throw bad('nonTrip');
  if (withoutValidityFrom !== undefined && !ids.includes(withoutValidityFrom)) throw bad('nonTrip');
  const variants = checkNonTripVariants(value.variants, ids, withoutValidityFrom, bad);
  const replacements = checkNonTripReplacements(value.replacements, bad);
  return {
    nonTrip: {
      places: places.map((p) => ({ id: p.id, name: p.name })),
      zones: zones.map((z) => ({ id: z.id, name: z.name, zoneId: z.zoneId, ...(z.nutsCodes ? { nutsCodes: [...z.nutsCodes] } : {}), places: [...z.places] })),
      products: checkNonTripProducts(value.products, bad),
      ...checkNonTripFares(value.fares, bad),
      ...(withoutValidityFrom === undefined ? {} : { withoutValidityFrom }),
      ...(variants ? { variants } : {}),
      ...(replacements ? { replacements } : {}),
    },
  };
}

// #1266: the replacement of a lost ticket or card (TICKET_LOST / CARD_LOST):
// the fee in hundredths before the price factor, the ticket replaced (its
// product, validity and the holders known, by last name and date of birth)
// and the card replaced (its validity and the card numbers known). Absent:
// the tags are not sold (PARAMETER_NOT_SUPPORTED).
const DATE = /^\d{4}-\d{2}-\d{2}$/;
function checkNonTripReplacements(value, bad) {
  if (value === undefined) return null;
  const { fee, ticket, card } = value && typeof value === 'object' ? value : {};
  const minutesOk = (m) => Number.isInteger(m) && m >= 30 && m <= 525600;
  const listOk = (list, ok) => Array.isArray(list) && list.length > 0 && list.length <= 20 && list.every((item) => ok(item));
  const ok = Number.isInteger(fee) && fee >= 1 && fee <= 10000
    && ticket && OVERRULE_CODE.test(ticket.code) && isText(ticket.name, 1, 80) && NON_TRIP_TYPES.has(ticket.type) && minutesOk(ticket.validityMinutes)
    && listOk(ticket.holders, (h) => h && isText(h.lastName, 1, 80) && DATE.test(h.dateOfBirth))
    && card && OVERRULE_CODE.test(card.code) && isText(card.name, 1, 80) && minutesOk(card.validityMinutes)
    && listOk(card.cards, (c) => c && OVERRULE_CODE.test(c.code) && isText(c.number, 1, 40))
    && ticket.code !== card.code;
  if (!ok) throw bad('nonTrip');
  return {
    fee,
    ticket: {
      code: ticket.code, name: ticket.name, type: ticket.type, validityMinutes: ticket.validityMinutes,
      holders: ticket.holders.map((h) => ({ lastName: h.lastName, dateOfBirth: h.dateOfBirth })),
    },
    card: { code: card.code, name: card.name, validityMinutes: card.validityMinutes, cards: card.cards.map((c) => ({ code: c.code, number: c.number })) },
  };
}

// #1266: what is sold without a trip, each product with its OSDM product type
// (also its tag), flexibility, price factor, validity from `validFrom` and the
// kinds of request it is sold for (between stop places, in zones).
const NON_TRIP_TYPES = new Set(['ADMISSION_POINT2POINT', 'ADMISSION_PASS', 'ADMISSION_MULTI_RIDE']);
const NON_TRIP_BY = new Set(['PLACES', 'ZONES']);
function checkNonTripProducts(products, bad) {
  if (!Array.isArray(products) || products.length === 0 || products.length > 10) throw bad('nonTrip');
  const ok = (p) => p && OVERRULE_CODE.test(p.code) && isText(p.name, 1, 80) && NON_TRIP_TYPES.has(p.type)
    && FLEXIBILITY_KEYS.has(p.flexibility) && Number.isFinite(p.factor) && p.factor >= 0.1 && p.factor <= 5
    && Number.isInteger(p.validityMinutes) && p.validityMinutes >= 30 && p.validityMinutes <= 525600
    && Array.isArray(p.by) && p.by.length > 0 && p.by.every((b) => NON_TRIP_BY.has(b)) && new Set(p.by).size === p.by.length;
  if (!products.every(ok) || new Set(products.map((p) => p.code)).size !== products.length) throw bad('nonTrip');
  for (const by of NON_TRIP_BY) if (!products.some((p) => p.by.includes(by))) throw bad('nonTrip');
  return products.map((p) => ({
    code: p.code, name: p.name, type: p.type, flexibility: p.flexibility, factor: p.factor, validityMinutes: p.validityMinutes, by: [...p.by],
  }));
}

// #1449: the fares sold without a trip (the OSDM architect: theoretically,
// between stop places, in zones, in NUTS regions), each with a tag of the
// simulator's own that GET /product-tags and GET /products name, a price
// factor, a validity and the kinds of request it is sold for. Absent: fares
// are sold for a trip only (a fare asked without one is refused).
const NON_TRIP_FARE_TAGS = new Set(['FARE_ZONE', 'FARE_POINT2POINT']);
function checkNonTripFares(fares, bad) {
  if (fares === undefined) return {};
  if (!Array.isArray(fares) || fares.length === 0 || fares.length > 10) throw bad('nonTrip.fares');
  const ok = (f) => f && OVERRULE_CODE.test(f.code) && isText(f.name, 1, 80) && NON_TRIP_FARE_TAGS.has(f.tag)
    && FLEXIBILITY_KEYS.has(f.flexibility) && Number.isFinite(f.factor) && f.factor >= 0.1 && f.factor <= 5
    && Number.isInteger(f.validityMinutes) && f.validityMinutes >= 30 && f.validityMinutes <= 525600
    && Array.isArray(f.by) && f.by.length > 0 && f.by.every((b) => NON_TRIP_BY.has(b)) && new Set(f.by).size === f.by.length;
  if (!fares.every(ok) || new Set(fares.map((f) => f.code)).size !== fares.length || new Set(fares.map((f) => f.tag)).size !== fares.length) throw bad('nonTrip.fares');
  return {
    fares: fares.map((f) => ({
      code: f.code, name: f.name, tag: f.tag, flexibility: f.flexibility, factor: f.factor, validityMinutes: f.validityMinutes, by: [...f.by],
    })),
  };
}

// #1266: wrong variants, each chosen by the first stop place asked (or of the
// first zone asked): a trip coverage on the admissions, a validity naming
// other stop places, a zone of another carrier.
const NON_TRIP_VARIANTS = new Set(['tripCoverage', 'otherPlaces', 'otherCarrier']);
function checkNonTripVariants(variants, ids, withoutValidityFrom, bad) {
  if (variants === undefined) return null;
  if (!variants || typeof variants !== 'object' || Array.isArray(variants)) throw bad('nonTrip');
  const stations = Object.values(variants);
  if (!Object.keys(variants).every((k) => NON_TRIP_VARIANTS.has(k)) || !stations.every((s) => ids.includes(s))
    || new Set(stations).size !== stations.length || stations.includes(withoutValidityFrom)) throw bad('nonTrip');
  return { ...variants };
}

// #704: how many days ahead the provider sells, for trips from one stop
// place (`from`). Absent: no limit. #1625: `timeZone`, the IANA zone in
// which the provider counts its days; absent = UTC.
function checkSalesHorizon(value, bad) {
  if (value === undefined) return {};
  const ok = value && typeof value === 'object' && isText(value.from, 1, 120)
    && Number.isInteger(value.days) && value.days >= 1 && value.days <= 1000
    && (value.timeZone === undefined || isZone(value.timeZone));
  if (!ok) throw bad('salesHorizon');
  const salesHorizon = { from: value.from, days: value.days };
  if (value.timeZone !== undefined) salesHorizon.timeZone = value.timeZone;
  return { salesHorizon };
}

// An IANA time zone name (Europe/Prague, Pacific/Kiritimati, UTC).
function isZone(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9/_+-]{1,64}$/.test(value)) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value }).format(0);
    return true;
  } catch {
    return false;
  }
}

// #766: the place preferences a reservation takes, on trips from one stop
// place (`from`): groups of PlaceProperty codes, offered in the reservation
// parts and honoured at booking, except those `soldOut` (offered, but no
// longer available when asked). Absent: no preference is offered.
const PLACE_PROPERTY = /^[A-Z][A-Z0-9_]{0,39}$/;
function checkPlacePreferences(value, bad) {
  if (value === undefined) return {};
  const groups = value && typeof value === 'object' && Array.isArray(value.groups) ? value.groups : [];
  const ok = isText(value?.from, 1, 120) && groups.length > 0 && groups.length <= 10
    && groups.every((g) => g && PLACE_PROPERTY.test(g.preferenceGroup) && Array.isArray(g.preferences)
      && g.preferences.length > 0 && g.preferences.length <= 20 && g.preferences.every((p) => PLACE_PROPERTY.test(p)));
  if (!ok) throw bad('placePreferences');
  const all = groups.flatMap((g) => g.preferences);
  const soldOut = value.soldOut === undefined ? [] : value.soldOut;
  if (new Set(all).size !== all.length || !Array.isArray(soldOut) || !soldOut.every((p) => all.includes(p))) throw bad('placePreferences');
  return {
    placePreferences: {
      from: value.from,
      groups: groups.map((g) => ({ preferenceGroup: g.preferenceGroup, preferences: [...g.preferences] })),
      soldOut: [...soldOut],
    },
  };
}

// #766 PR 3: the trips from one stop place (`from`) whose reservations can be
// placed on a place map, and the selection fee of a fee seat, in hundredths
// before the price factor. Absent: no place map.
function checkPlaceMap(value, bad) {
  if (value === undefined) return {};
  const ok = value && typeof value === 'object' && isText(value.from, 1, 120)
    && Number.isInteger(value.fee) && value.fee >= 1 && value.fee <= 10000;
  if (!ok) throw bad('placeMap');
  return { placeMap: { from: value.from, fee: value.fee } };
}

// #697: the stop places whose trips are sold with one ticket per passenger
// (perPassengerFrom) or one admission and ticket per leg (perLegFrom).
// Absent: one ticket per direction.
function checkTicketing(value, bad) {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object') throw bad('ticketing');
  const out = {};
  for (const key of ['perPassengerFrom', 'perLegFrom']) {
    if (value[key] === undefined) continue;
    if (!isText(value[key], 1, 120)) throw bad('ticketing');
    out[key] = value[key];
  }
  if (Object.keys(out).length === 0 || out.perPassengerFrom === out.perLegFrom) throw bad('ticketing');
  return { ticketing: out };
}

// #1643: through tickets, as OSDM already holds them. `partners`: carriers of
// the simulator's network that are not this provider, each with the regulatory
// condition of its agreement with it, if any, and a mode of its own, if any; a
// specified leg that names one is run by it and not sold by this provider.
// `regulatedFrom`: a trip from there is sold under EU_PRR. `taggedFrom` and
// `tag`: the admissions of a trip from there carry the tag, and a booking
// sends it back. Absent: every leg is this provider's, and no admission
// carries a regulatory condition or a tag.
const REGULATORY_CONDITIONS = new Set(['CIV', 'MD', 'EU_PRR', 'CIT_AJC']);
const PARTNER_MODES = new Set(['TRAIN', 'BUS']);
function checkPartner(partner, ownRef) {
  if (!partner || typeof partner !== 'object' || !isText(partner.ref, 1, 80) || !isText(partner.name, 1, 80) || partner.ref === ownRef) return null;
  if (partner.agreement !== undefined && !REGULATORY_CONDITIONS.has(partner.agreement)) return null;
  if (partner.mode !== undefined && !PARTNER_MODES.has(partner.mode)) return null;
  const out = { ref: partner.ref, name: partner.name };
  if (partner.agreement) out.agreement = partner.agreement;
  if (partner.mode) out.mode = partner.mode;
  return out;
}
// The two stop places a through trip is chosen by: each a text, and not the same one.
function throughPlacesOf(value, bad) {
  const out = {};
  for (const key of ['regulatedFrom', 'taggedFrom']) {
    if (value[key] === undefined) continue;
    if (!isText(value[key], 1, 120)) throw bad('throughTickets');
    out[key] = value[key];
  }
  if (out.regulatedFrom !== undefined && out.regulatedFrom === out.taggedFrom) throw bad('throughTickets');
  return out;
}
// The tag goes with its stop place: one is not given without the other.
function throughTagOf(value, taggedFrom, bad) {
  if ((value.tag === undefined) !== (taggedFrom === undefined)) throw bad('throughTickets');
  if (value.tag === undefined) return {};
  if (!isText(value.tag, 1, 40) || !/^[A-Z0-9_]+$/.test(value.tag)) throw bad('throughTickets');
  return { tag: value.tag };
}
// One to four partners, each named once.
function throughPartnersOf(value, ownCarrier, bad) {
  if (value.partners === undefined) return {};
  if (!Array.isArray(value.partners) || value.partners.length < 1 || value.partners.length > 4) throw bad('throughTickets');
  const partners = value.partners.map((partner) => checkPartner(partner, ownCarrier));
  if (partners.includes(null) || new Set(partners.map((p) => p.ref)).size !== partners.length) throw bad('throughTickets');
  return { partners };
}
function checkThroughTickets(raw, bad) {
  const value = raw.throughTickets;
  if (value === undefined) return {};
  if (!value || typeof value !== 'object') throw bad('throughTickets');
  const places = throughPlacesOf(value, bad);
  const out = { ...places, ...throughTagOf(value, places.taggedFrom, bad), ...throughPartnersOf(value, raw.carrier.ref, bad) };
  if (Object.keys(out).length === 0) throw bad('throughTickets');
  return { throughTickets: out };
}

// #603: the media of the documents issued on confirmation (PDF_A4 merged for
// the booking, RETAILER_APP one PNG per fulfilment), and how long after a
// refund its receipt appears. Absent: no document, GET /fulfillments is 501.
const DOCUMENT_MEDIA = new Set(['PDF_A4', 'RETAILER_APP']);
function checkDocuments(raw, bad) {
  if (raw.documents === undefined) return {};
  const media = raw.documents;
  if (!Array.isArray(media) || media.length === 0 || !media.every((m) => DOCUMENT_MEDIA.has(m)) || new Set(media).size !== media.length) throw bad('documents');
  const delay = raw.refundReceiptDelaySeconds;
  if (!Number.isInteger(delay) || delay < 0 || delay > 3600) throw bad('refundReceiptDelaySeconds');
  return { documents: [...media], refundReceiptDelaySeconds: delay };
}

// The seat reservation of each train category (#601), by short name:
// MANDATORY or OPTIONAL. A train of a category not listed has none. Absent:
// no train has a reservation.
function checkReservations(reservations, bad) {
  if (reservations === undefined) return null;
  const entries = reservations && typeof reservations === 'object' && !Array.isArray(reservations) ? Object.entries(reservations) : [];
  const ok = entries.length > 0 && entries.length <= 10
    && entries.every(([category, kind]) => /^[A-Za-z0-9]{1,10}$/.test(category) && ['MANDATORY', 'OPTIONAL'].includes(kind));
  if (!ok) throw bad('reservations');
  return Object.fromEntries(entries);
}

// The reduction cards a provider knows (#597): a code, a name and the
// reduction in percent. Absent: GET /reduction-cards answers 501 and every
// card is unknown.
function checkReductionCards(cards, bad) {
  if (cards === undefined) return null;
  if (!Array.isArray(cards) || cards.length === 0 || cards.length > MAX_REDUCTION_CARDS) throw bad('reductionCards');
  const ok = (c) => c && OVERRULE_CODE.test(c.code) && isText(c.name, 1, 80)
    && Number.isInteger(c.percent) && c.percent >= 1 && c.percent <= 90;
  if (!cards.every(ok) || new Set(cards.map((c) => c.code)).size !== cards.length) throw bad('reductionCards');
  return cards.map((c) => ({ code: c.code, name: c.name, percent: c.percent }));
}

// The overrule codes a provider accepts in a refund request (#596). Absent:
// any code is accepted, as before.
function checkOverruleCodes(codes, bad) {
  if (codes === undefined) return null;
  if (!Array.isArray(codes) || codes.length === 0 || codes.length > MAX_OVERRULE_CODES) throw bad('overruleCodes');
  if (!codes.every((c) => typeof c === 'string' && OVERRULE_CODE.test(c)) || new Set(codes).size !== codes.length) throw bad('overruleCodes');
  return [...codes];
}

// File names by their code units, as a `sort()` with no argument orders them:
// the same on every machine, where a locale's order need not be. The order
// decides which profile's fault is told first and the order of every list of
// providers (the start line, the statistics).
function byCodeUnit(a, b) {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

/** Every `<key>.json` of the directory, as a Map key → profile, in the order of the file names. */
function loadProviders(dir) {
  let names;
  try {
    names = fs.readdirSync(dir).filter((n) => n.endsWith('.json')).sort(byCodeUnit);
  } catch (e) {
    throw new ConfigError(`the provider profiles cannot be read (${dir}): ${e.code || e.message}`);
  }
  if (names.length === 0) throw new ConfigError(`no provider profile in ${dir}`);
  const providers = new Map();
  const prefixes = new Set();
  for (const name of names) {
    const key = name.slice(0, -'.json'.length);
    const profile = checkProvider(key, readJson(path.join(dir, name), `the profile of provider "${key}"`));
    // The prefix is what tells providers apart in a report: two may not share one.
    if (prefixes.has(profile.idPrefix)) throw new ConfigError(`provider "${key}": idPrefix "${profile.idPrefix}" is already used`);
    prefixes.add(profile.idPrefix);
    providers.set(key, profile);
  }
  return providers;
}

const digest = (text) => crypto.createHash('sha256').update(text, 'utf8').digest();

// The clients of one provider, as a Map client_id → SHA-256 of the secret.
function clientsOf(key, list) {
  if (!Array.isArray(list)) throw new ConfigError(`clients of "${key}": must be a list`);
  const byId = new Map();
  for (const entry of list) {
    const id = entry?.client_id;
    const secret = entry?.client_secret;
    if (typeof id !== 'string' || !CLIENT_ID.test(id)) throw new ConfigError(`clients of "${key}": a client_id is missing or not valid`);
    if (byId.has(id)) throw new ConfigError(`clients of "${key}": client_id "${id}" appears twice`);
    if (typeof secret !== 'string' || secret.length < MIN_SECRET_LENGTH) {
      throw new ConfigError(`clients of "${key}": the secret of "${id}" is shorter than ${MIN_SECRET_LENGTH} characters`);
    }
    if (/REPLACE|CHANGE|EXAMPLE/i.test(secret)) {
      throw new ConfigError(`clients of "${key}": the secret of "${id}" is the placeholder of the example file`);
    }
    byId.set(id, digest(secret));
  }
  return byId;
}

/**
 * The clients file: `{ "<provider>": [ { "client_id", "client_secret" } ] }`.
 * Returns a Map provider → Map client_id → SHA-256 of the secret. Only the
 * digests are kept in memory.
 */
function loadClients(file, providers) {
  const raw = readJson(file, 'the clients file');
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new ConfigError('the clients file must be an object keyed by provider');
  const clients = new Map();
  let total = 0;
  for (const [key, list] of Object.entries(raw)) {
    if (!providers.has(key)) throw new ConfigError(`the clients file names an unknown provider: "${key}"`);
    const byId = clientsOf(key, list);
    clients.set(key, byId);
    total += byId.size;
  }
  if (total === 0) throw new ConfigError('the clients file defines no client');
  return clients;
}

// #1624: what a client's subscription key may be, as its secret: long enough,
// and not the example file's placeholder.
function checkSubscriptionKey(key, id, subscriptionKey) {
  if (typeof subscriptionKey !== 'string' || subscriptionKey.length < MIN_SECRET_LENGTH) {
    throw new ConfigError(`clients of "${key}": the subscription key of "${id}" is shorter than ${MIN_SECRET_LENGTH} characters`);
  }
  if (/REPLACE|CHANGE|EXAMPLE/i.test(subscriptionKey)) {
    throw new ConfigError(`clients of "${key}": the subscription key of "${id}" is the placeholder of the example file`);
  }
}

/**
 * #1624: the subscription keys of the clients of one provider that hold one
 * (`subscription_key`), as a Map client_id → SHA-256 of the key. Such a
 * client sends its key in `Ocp-Apim-Subscription-Key` beside its token, as
 * behind Azure API Management. The list is the one clientsOf() checked.
 */
function subscriptionKeysOf(key, list) {
  const byId = new Map();
  for (const entry of Array.isArray(list) ? list : []) {
    if (entry?.subscription_key === undefined) continue;
    checkSubscriptionKey(key, entry.client_id, entry.subscription_key);
    byId.set(entry.client_id, digest(entry.subscription_key));
  }
  return byId;
}

/**
 * #1624 part B: the clients of one provider that send their subscription key
 * alone, without a token (`key_only: true`), as a provider behind API
 * Management that asks nothing else. Such a client needs a key.
 */
function keyOnlyIdsOf(key, list) {
  const ids = new Set();
  for (const entry of Array.isArray(list) ? list : []) {
    if (entry?.key_only === undefined || entry.key_only === false) continue;
    if (entry.key_only !== true) throw new ConfigError(`clients of "${key}": key_only of "${entry.client_id}" is true or false`);
    if (entry.subscription_key === undefined) throw new ConfigError(`clients of "${key}": "${entry.client_id}" is key_only without a subscription_key`);
    ids.add(entry.client_id);
  }
  return ids;
}

/** #1624 part B: the clients file's key-only clients: provider → Set of client_id. */
function loadKeyOnly(file, providers) {
  const keyOnly = new Map();
  for (const [key, list] of Object.entries(readJson(file, 'the clients file') || {})) {
    if (!providers.has(key)) continue;
    const ids = keyOnlyIdsOf(key, list);
    if (ids.size > 0) keyOnly.set(key, ids);
  }
  return keyOnly;
}

/**
 * #1624 part B: the key-only client of this provider whose key this is, or
 * null. Every key-only client of the provider is compared, in constant time
 * each, so the answer takes the same time whichever matches.
 */
function keyOnlyAccount(keys, keyOnly, providerKey, given) {
  const ids = keyOnly.get(providerKey);
  if (!ids || typeof given !== 'string' || given === '') return null;
  const asked = digest(given);
  let found = null;
  for (const id of ids) {
    const stored = keys.get(providerKey)?.get(id);
    if (stored && crypto.timingSafeEqual(stored, asked) && found === null) found = id;
  }
  return found;
}

/** #1624: the clients file's subscription keys: provider → client_id → SHA-256 of the key. */
function loadSubscriptionKeys(file, providers) {
  const keys = new Map();
  for (const [key, list] of Object.entries(readJson(file, 'the clients file') || {})) {
    if (!providers.has(key)) continue;
    const byId = subscriptionKeysOf(key, list);
    if (byId.size > 0) keys.set(key, byId);
  }
  return keys;
}

/**
 * #1624: does this request carry the key of a client that holds one? True for
 * a client with no key. Constant-time on the key.
 */
function subscriptionKeyMatches(keys, providerKey, clientId, given) {
  const stored = keys.get(providerKey)?.get(clientId);
  if (!stored) return true;
  return crypto.timingSafeEqual(stored, digest(typeof given === 'string' ? given : ''));
}

/** Is this id and secret a client of this provider? Constant-time on the secret. */
function clientMatches(clients, providerKey, clientId, secret) {
  const byId = clients.get(providerKey);
  const stored = typeof clientId === 'string' ? byId?.get(clientId) : undefined;
  // Compare against something even when the client is unknown, so that an
  // unknown id and a wrong secret take the same time.
  const reference = stored || digest('no such client');
  const same = crypto.timingSafeEqual(reference, digest(typeof secret === 'string' ? secret : ''));
  return Boolean(stored) && same;
}

function intFromEnv(env, name, fallback, min, max) {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) throw new ConfigError(`${name} must be a whole number between ${min} and ${max}`);
  return n;
}

// #1004: addresses given a limit of their own (the OSCAR servers), separated
// by commas or spaces. Each must be an IP address: a host name would be
// looked up nowhere, and a mistyped one would silently trust nothing.
function trustedAddressesOf(env) {
  const raw = String(env.SIM_TRUSTED_ADDRESSES || '').trim();
  if (raw === '') return [];
  const list = raw.split(/[\s,]+/).filter(Boolean);
  const wrong = list.filter((a) => net.isIP(a) === 0);
  if (wrong.length > 0) throw new ConfigError(`SIM_TRUSTED_ADDRESSES must list IP addresses only, not: ${wrong.join(', ')}`);
  if (list.length > 20) throw new ConfigError('SIM_TRUSTED_ADDRESSES lists at most 20 addresses');
  return [...new Set(list.map((a) => a.toLowerCase()))];
}

// #1464: the addresses the administration API answers (the OSCAR servers).
// None listed: every address, as before, the key being required from each.
function adminAddressesOf(env) {
  const { list, wrong } = listedAddresses(env.SIM_ADMIN_ADDRESSES);
  if (wrong) throw new ConfigError(`SIM_ADMIN_ADDRESSES must list ${wrong}`);
  return list;
}

function adminKeyOf(env) {
  const value = env.SIM_ADMIN_KEY_SHA256;
  if (value === undefined || value === '') return null;
  const hex = String(value).trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(hex)) throw new ConfigError('SIM_ADMIN_KEY_SHA256 must be the SHA-256 of the key, 64 hex characters');
  if (!env.SIM_DATA_DIR) throw new ConfigError('SIM_ADMIN_KEY_SHA256 needs SIM_DATA_DIR: the accounts the API changes are kept there');
  return hex;
}

/**
 * #1283: the folder the host's meminfo, loadavg and stat are read from; /proc
 * when unset. An absolute path without `..`: a mistyped one would leave the
 * host figures out without a word, so it stops the start instead.
 */
function hostProcOf(env) {
  const value = env.SIM_HOST_PROC;
  if (value === undefined || value === '') return '/proc';
  const dir = String(value);
  if (!dir.startsWith('/') || dir.split('/').includes('..') || dir.includes('\0')) {
    throw new ConfigError('SIM_HOST_PROC must be an absolute path without ".." (the folder holding meminfo, loadavg and stat)');
  }
  return dir;
}

/** Settings read from the environment, with their defaults. */
function loadSettings(env, baseDir) {
  return {
    host: env.SIM_HOST || '127.0.0.1',
    port: intFromEnv(env, 'SIM_PORT', 3002, 0, 65535),
    providersDir: env.SIM_PROVIDERS_DIR || path.join(baseDir, 'providers'),
    clientsFile: env.SIM_CLIENTS_FILE || path.join(baseDir, 'clients.json'),
    // #930: with a data folder, the accounts are kept there and an
    // administrator changes them while the simulator runs.
    dataDir: env.SIM_DATA_DIR || null,
    // The hex SHA-256 of the key the OSCAR server calls the administration
    // API with; none = the API is closed.
    adminKeySha256: adminKeyOf(env),
    adminAddresses: adminAddressesOf(env),
    // How long the usage statistics are kept (#930 PR 3).
    statsRetentionDays: intFromEnv(env, 'SIM_STATS_RETENTION_DAYS', 400, 7, 3660),
    // Where the host's memory, load and CPU are read (#1283).
    hostProc: hostProcOf(env),
    // Behind a reverse proxy the caller's address is in X-Forwarded-For.
    trustProxy: env.SIM_TRUST_PROXY === '1',
    limits: {
      bodyBytes: intFromEnv(env, 'SIM_MAX_BODY_BYTES', 256 * 1024, 1024, 8 * 1024 * 1024),
      offersPerClient: intFromEnv(env, 'SIM_MAX_OFFERS_PER_CLIENT', 600, 10, 100000),
      bookingsPerClient: intFromEnv(env, 'SIM_MAX_BOOKINGS_PER_CLIENT', 200, 1, 100000),
      ttlSeconds: intFromEnv(env, 'SIM_TTL_SECONDS', 3600, 60, 86400),
      requestsPerMinute: intFromEnv(env, 'SIM_REQUESTS_PER_MINUTE', 3000, 10, 1000000),
      trustedAddresses: trustedAddressesOf(env),
      trustedRequestsPerMinute: intFromEnv(env, 'SIM_TRUSTED_REQUESTS_PER_MINUTE', 30000, 10, 1000000),
      // #1464: the working time a caller that is not a trusted address may
      // take in a minute, by address and by account. 20 s is a third of the
      // one thread, and more than the 3,000 ordinary requests a minute of
      // such an address cost.
      workMsPerMinute: intFromEnv(env, 'SIM_WORK_MS_PER_MINUTE', 20000, 1000, 60000),
      // #1464: what the store keeps, in megabytes of JSON text: by one
      // account, and in all.
      storeMbPerClient: intFromEnv(env, 'SIM_MAX_STORE_MB_PER_CLIENT', 8, 1, 1024),
      // 32: measured on the largest bookings a request can make, the objects
      // kept take up to twice their JSON text, and the container has 256 MB.
      storeMb: intFromEnv(env, 'SIM_MAX_STORE_MB', 32, 4, 8192),
    },
  };
}

module.exports = {
  ConfigError, loadProviders, loadClients, clientMatches, loadSettings, checkProvider, clientsOf, readJson, byCodeUnit, CLIENT_ID, MIN_SECRET_LENGTH,
  subscriptionKeysOf, loadSubscriptionKeys, subscriptionKeyMatches, keyOnlyIdsOf, loadKeyOnly, keyOnlyAccount,
};
