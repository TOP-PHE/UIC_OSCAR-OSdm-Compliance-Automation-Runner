/*
Copyright UIC, Union Internationale des Chemins de fer
Licensed under the Apache License, Version 2.0 (the "License");
http://www.apache.org/licenses/LICENSE-2.0
*/

'use strict';

/**
 * directBooking.js — a booking made without an offer asked first (#1524)
 * =====================================================================
 * The OSDM proposal UnionInternationalCheminsdeFer/OSDM#1621 ("Direct
 * Booking"), in no OSDM version yet: for a product with a fixed price, no
 * quota and no yield (a metro ticket in a zone, a regional train ticket), the
 * retailer computes the offer from the provider's catalogue and books it
 * directly. POST /bookings then carries `offerSpecifications` (a draft):
 * the product (`productId`), the trip (`tripSpecification`) or where the
 * product is valid (`nonTripSearchCriteria`), the passengers
 * (`passengerRefs`), the price computed (`price`) and the version of the
 * catalogue it was computed from (`catalogueVersion`). The provider makes
 * the offer, checks it against the specification and pre-books it, or
 * refuses it naming what applies; the payment then confirms it as usual.
 *
 * In the collection:
 * - 01's before-request builds the offer request as usual, takes its trip
 *   specification or non-trip criteria into the specification
 *   (`__directBookingSpec`) and skips 01: no offer is asked. The run filter
 *   skips the other offer requests on the way to 02.
 * - 02 sends the specification (buildBookingRequest), then
 *   checkDirectBooking(): a probe's refusal is graded and the scenario ends;
 *   otherwise the booking is held to the specification (FAIL: product,
 *   passengers, price, where or when), and the booked offer stands for the
 *   offer of the later steps (offerOfBooking()), which compare their reads
 *   with it.
 *
 * Pure apart from the glue at the end, which reads bru.
 */

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const list = (v) => (Array.isArray(v) ? v.filter((x) => x != null) : []);
const isText = (v, max = 120) => typeof v === 'string' && v.trim() !== '' && v.length <= max;

const PROPOSAL = 'OSDM proposal #1621';
const PROBES = new Set(['price', 'catalogueVersion']);
// A list of texts in one order, whatever the order given.
const sortedTexts = (values) => [...values].sort((a, b) => String(a).localeCompare(String(b)));

/** The amount of a Price in cents (scale 2), or null when it is not one. */
function centsOf(price) {
  if (!isObject(price) || !Number.isInteger(price.amount) || price.amount < 0) return null;
  if (typeof price.currency !== 'string' || !/^[A-Z]{3}$/.test(price.currency)) return null;
  const scale = price.scale === undefined || price.scale === null ? 2 : price.scale;
  if (!Number.isInteger(scale) || scale < 0 || scale > 4) return null;
  const cents = scale >= 2 ? price.amount / 10 ** (scale - 2) : price.amount * 10 ** (2 - scale);
  return Number.isInteger(cents) ? cents : null;
}

const priceText = (cents, currency) => `${(cents / 100).toFixed(2)} ${currency}`;

/**
 * The direct booking a scenario asks (its `directBooking`, as the data file
 * or the run's variable holds it): { productId, price, catalogueVersion }, or
 * null when there is none or it does not read.
 */
function directBookingOf(value) {
  let v = value;
  if (typeof v === 'string') {
    try { v = JSON.parse(v); } catch { return null; }
  }
  if (!isObject(v) || !isText(v.productId) || !isText(v.catalogueVersion, 40) || centsOf(v.price) === null) return null;
  const price = { amount: v.price.amount, currency: v.price.currency, scale: Number.isInteger(v.price.scale) ? v.price.scale : 2 };
  return { productId: v.productId.trim(), price, catalogueVersion: v.catalogueVersion.trim() };
}

/** What a probe makes wrong on purpose: 'price', 'catalogueVersion', or null. */
const probeOf = (value) => (PROBES.has(value) ? value : null);

/**
 * The specification sent, from the scenario's direct booking and the offer
 * request 01 built (its first trip specification, or its non-trip criteria).
 * `{ error }` when that request names neither: a direct booking cannot
 * search for a trip or name one by id.
 */
function specificationOf(direct, offerRequest, passengerRefs) {
  const request = isObject(offerRequest) ? offerRequest : {};
  const refs = list(passengerRefs).filter((r) => isText(r));
  if (refs.length === 0) return { error: 'the scenario names no passenger' };
  const spec = { productId: direct.productId };
  if (isObject(request.nonTripSearchCriteria)) spec.nonTripSearchCriteria = request.nonTripSearchCriteria;
  else if (isObject(list(request.tripSpecifications)[0])) spec.tripSpecification = request.tripSpecifications[0];
  else return { error: 'its trip is neither a trip specification nor a sale without a trip: a direct booking cannot search for a trip, nor name one by id' };
  spec.passengerRefs = refs;
  spec.price = direct.price;
  spec.catalogueVersion = direct.catalogueVersion;
  return spec;
}

// A booked part holding the product, a booked offer's parts, a part's price.
const holdsProduct = (part, productId) => part?.summaryProductId === productId || list(part?.products).some((p) => p?.productId === productId);
const partsOf = (bookedOffer) => ['admissions', 'reservations', 'ancillaries', 'fees'].flatMap((key) => list(bookedOffer?.[key]));
const priceOfPart = (part) => (isObject(part?.price) ? part.price : list(part?.prices)[0]);

function bookedOfferOf(booking, productId) {
  return list(booking?.bookedOffers).find((bo) => list(bo.admissions).length > 0 && list(bo.admissions).every((a) => holdsProduct(a, productId))) || null;
}

const instant = (text) => (typeof text === 'string' ? Date.parse(text) : Number.NaN);
const stopOf = (place) => (isObject(place) ? place.stopPlaceRef || null : null);

function sameStopPlace(a, b) {
  return require('./returnJourney.js').sameStopPlace(a, b);
}

// Where or when: the start of a non-trip validity, or the trip's ends and day.
function whereChecks(spec, booking, bookedOffer) {
  return spec.nonTripSearchCriteria ? validityChecks(spec, bookedOffer) : tripChecks(spec, booking, bookedOffer);
}

// Without a trip: each admission valid from the time specified, when one is.
function validityChecks(spec, bookedOffer) {
  const from = spec.nonTripSearchCriteria.validFrom;
  if (from === undefined || from === null) return [];
  const wrong = list(bookedOffer.admissions).filter((a) => instant(a.validFrom) !== instant(from)).map((a) => `${a.id}: ${a.validFrom}`);
  return [{ name: `Direct booking (${PROPOSAL}): the booking is valid from the time specified (${from})`, ok: wrong.length === 0, message: `valid from another time: ${wrong.join(', ')}` }];
}

// The trip a specification names: its first stop place, its last, its day.
function tripSpecified(spec) {
  const legs = list(spec.tripSpecification?.legs);
  const start = legs[0]?.timedLeg?.start;
  const end = legs.at(-1)?.timedLeg?.end;
  return { from: stopOf(start?.stopPlaceRef), to: stopOf(end?.stopPlaceRef), day: String(start?.serviceDeparture?.timetabledTime || '').slice(0, 10) };
}

// The trip of the booking its booked offer covers, or undefined.
function tripBooked(booking, bookedOffer) {
  const tripId = list(bookedOffer.admissions).map((a) => a.tripCoverage?.coveredTripId).find(Boolean) || bookedOffer.tripCoverage?.coveredTripId;
  return list(booking?.trips).find((t) => t?.id === tripId);
}

// For a trip: the booking's trip from and to the stop places specified, on its day.
function tripChecks(spec, booking, bookedOffer) {
  const want = tripSpecified(spec);
  const trip = tripBooked(booking, bookedOffer);
  if (!trip) {
    return [{ level: 'warn', name: `Direct booking (${PROPOSAL}): the booking names the trip specified`, ok: false, message: 'the booking names no trip its admissions cover (Booking.trips): the trip sold cannot be checked' }];
  }
  const got = { from: stopOf(trip.origin), to: stopOf(trip.destination), day: String(trip.startTime || '').slice(0, 10) };
  const ok = sameStopPlace(got.from, want.from) && sameStopPlace(got.to, want.to) && got.day === want.day;
  return [{ name: `Direct booking (${PROPOSAL}): the booking is for the trip specified (${want.from} → ${want.to}, ${want.day})`, ok, message: `the booking's trip is ${got.from} → ${got.to} on ${got.day}` }];
}

/**
 * The checks of a direct booking's answer against its specification: the
 * product, the passengers, the price, where or when. Each { name, ok,
 * message, level? } (level 'warn': a WARNING line, never a failure).
 */
function specificationChecks(spec, booking) {
  const bookedOffer = bookedOfferOf(booking, spec.productId);
  const booked = list(booking?.bookedOffers).flatMap((bo) => list(bo.admissions).map((a) => a.summaryProductId)).filter(Boolean);
  const checks = [{
    name: `Direct booking (${PROPOSAL}): a booked offer holds the product specified (${spec.productId})`,
    ok: bookedOffer !== null,
    message: `no booked offer holds it; products booked: [${[...new Set(booked)].join(', ') || 'none'}]`,
  }];
  if (!bookedOffer) return { checks, bookedOffer };
  const refOf = new Map(list(booking.passengers).map((p) => [p.id, p.externalRef]));
  const ids = [...new Set(list(bookedOffer.admissions).flatMap((a) => list(a.passengerIds)))];
  const refs = ids.map((id) => refOf.get(id));
  const known = refs.every((r) => typeof r === 'string');
  const want = sortedTexts(spec.passengerRefs);
  const same = known ? JSON.stringify(sortedTexts(refs)) === JSON.stringify(want) : ids.length === want.length;
  checks.push({
    name: `Direct booking (${PROPOSAL}): the booked offer is for the passengers specified (${want.join(', ')})`,
    ok: same,
    message: known ? `it is for [${refs.join(', ')}]` : `it is for ${ids.length} passenger(s), and the booking's passengers name no externalRef`,
  });
  const prices = partsOf(bookedOffer).map(priceOfPart);
  const currencies = [...new Set(prices.map((p) => p?.currency))];
  const cents = prices.map(centsOf);
  const total = cents.every((c) => c !== null) ? cents.reduce((a, b) => a + b, 0) : null;
  const asked = centsOf(spec.price);
  checks.push({
    name: `Direct booking (${PROPOSAL}): the booked offer is at the price specified (${priceText(asked, spec.price.currency)})`,
    ok: total === asked && currencies.length === 1 && currencies[0] === spec.price.currency,
    message: total === null ? 'a booked part has no price that reads' : `its parts add up to ${priceText(total, currencies.join('/'))}`,
  }, ...whereChecks(spec, booking, bookedOffer));
  return { checks, bookedOffer };
}

// The members an offer part shares with a booked part.
const PART_MEMBERS = ['id', 'summary', 'price', 'validFrom', 'validUntil', 'tripCoverage', 'summaryProductId', 'products', 'offerMode',
  'refundable', 'exchangeable', 'availableFulfillmentOptions', 'isReservationRequired', 'appliedPassengerTypes',
  'regionalValidities', 'regionalValiditySummary', 'reservations'];
const copy = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

function asOfferPart(part, objectType, refOf, createdOn) {
  const out = { objectType };
  for (const member of PART_MEMBERS) if (part[member] !== undefined) out[member] = copy(part[member]);
  out.createdOn = createdOn;
  out.passengerRefs = list(part.passengerIds).map((id) => refOf.get(id) || id);
  if (part.afterSaleConditions !== undefined) out.afterSalesConditions = copy(part.afterSaleConditions);
  return out;
}

/**
 * The offer a direct booking's booked offer stands for: the offer the
 * provider made from the specification, as the later steps read an offer
 * (its parts with their passengers' references, its products, its price).
 */
function offerOfBooking(booking, bookedOffer) {
  const refOf = new Map(list(booking?.passengers).map((p) => [p.id, p.externalRef || p.id]));
  const createdOn = booking?.createdOn;
  const admissionOfferParts = list(bookedOffer.admissions).map((a) => asOfferPart(a, 'AdmissionOfferPart', refOf, createdOn));
  const reservationOfferParts = list(bookedOffer.reservations).map((r) => asOfferPart(r, 'ReservationOfferPart', refOf, createdOn));
  const ancillaryOfferParts = list(bookedOffer.ancillaries).map((a) => asOfferPart(a, 'AncillaryOfferPart', refOf, createdOn));
  const prices = partsOf(bookedOffer).map(priceOfPart).filter(isObject);
  const currency = prices[0]?.currency;
  const cents = prices.map(centsOf).filter((c) => c !== null).reduce((a, b) => a + b, 0);
  const flexibilities = list(bookedOffer.products).map((p) => p?.flexibility).filter(Boolean);
  const offer = {
    offerId: bookedOffer.offerId,
    createdOn,
    passengerRefs: [...new Set(admissionOfferParts.flatMap((p) => p.passengerRefs))],
    products: copy(list(bookedOffer.products)),
    admissionOfferParts,
    offerSummary: { minimalPrice: { amount: cents, currency, scale: 2 }, ...(flexibilities.length ? { overallFlexibility: flexibilities[0] } : {}) },
  };
  if (bookedOffer.summary !== undefined) offer.summary = bookedOffer.summary;
  if (bookedOffer.tripCoverage !== undefined) offer.tripCoverage = copy(bookedOffer.tripCoverage);
  if (reservationOfferParts.length) offer.reservationOfferParts = reservationOfferParts;
  if (ancillaryOfferParts.length) offer.ancillaryOfferParts = ancillaryOfferParts;
  return offer;
}

const AMOUNT = /\d[.,]\d\d\b/;

/**
 * Whether a refusal says what applies (WARNING when not): for a wrong price,
 * an amount or a pointer at the price; for an outdated catalogue, a pointer at
 * the version or the word "catalog".
 */
function namesWhatApplies(probe, body) {
  const pointers = list(body?.pointers).map((p) => String(p?.requestPointer || p || ''));
  const text = `${body?.title || ''} ${body?.detail || ''}`;
  if (probe === 'price') return pointers.some((p) => p.endsWith('/price')) || AMOUNT.test(text);
  return pointers.some((p) => p.endsWith('/catalogueVersion')) || /catalog/i.test(text);
}

// ── glue ───────────────────────────────────────────────────────────────────

const env = (name) => bru.getEnvVar(name);
const parse = (raw, fallback) => {
  if (raw === undefined || raw === null || raw === '') return fallback;
  if (typeof raw !== 'string') return raw;
  try { return JSON.parse(raw); } catch { return fallback; }
};
const log = (text) => require('./displays.js').validationLogger(text);

/** True when the scenario books directly (#1524). */
const isDirectBooking = () => directBookingOf(env('directBooking')) !== null;

/**
 * 01's before-request, after the offer request is built: the specification
 * to send at 02. True when 01 is then not sent (the caller skips it).
 */
function prepareDirectBooking() {
  const direct = directBookingOf(env('directBooking'));
  if (!direct) return false;
  const request = parse(env('OfferCollectionRequest'), {});
  const refs = list(request.anonymousPassengerSpecifications).map((p) => p?.externalRef);
  const spec = specificationOf(direct, request, refs);
  if (spec.error) {
    log(`[ERROR] Direct booking (${PROPOSAL}): no booking can be specified — ${spec.error}. 02 sends no specification and its check fails.`);
    bru.setEnvVar('__directBookingSpec', JSON.stringify({ error: spec.error }));
  } else {
    bru.setEnvVar('__directBookingSpec', JSON.stringify(spec));
    bru.setEnvVar('__saleCurrency', spec.price.currency);
    const probe = probeOf(env('directBookingExpectRejection'));
    const where = spec.tripSpecification ? ', on the trip specified' : ', without a trip';
    const probeText = probe ? `; 🧪 probe: the ${PROBE_TEXT[probe].member} is wrong on purpose, a refusal is expected` : '';
    log(`[INFO] 📦 Direct booking (${PROPOSAL}): no offer is asked. 02 books ${spec.productId} for ${spec.passengerRefs.length} passenger(s) at ${priceText(centsOf(spec.price), spec.price.currency)}, catalogue ${spec.catalogueVersion}${where}${probeText}.`);
  }
  return true;
}

/** 02's builder: the offer specifications to send, or an empty list. */
function specificationsToSend() {
  const spec = parse(env('__directBookingSpec'), null);
  return isObject(spec) && !spec.error ? [spec] : [];
}

function record(checks) {
  for (const c of checks) {
    if (c.level === 'warn') {
      if (!c.ok) log(`[WARNING] ${c.name} — ${c.message}`);
      continue;
    }
    test(c.name, () => { if (!c.ok) throw new Error(c.message); });
  }
}

/**
 * 02's after-response, first: a probe is graded and the scenario ends (true);
 * a direct booking answered 200 is held to its specification and its booked
 * offer stands for the offer of the later steps (false: the step goes on).
 */
// What the probe makes wrong, and what the refusal should name, in words.
const PROBE_TEXT = {
  price: { member: 'price', what: 'a price that is not the product\'s', applies: 'price of the product (an amount, or Problem.pointers at /offerSpecifications/0/price)' },
  catalogueVersion: { member: 'catalogue version', what: 'an outdated catalogue version', applies: 'current catalogue version (Problem.pointers at /offerSpecifications/0/catalogueVersion, or the word catalogue)' },
};

// 02, a probe: the refusal graded as any refusal probe, then whether it says what applies.
function gradeProbe(probe, status, body) {
  const { what, applies } = PROBE_TEXT[probe];
  log(`[INFO] 🧪 Direct booking probe (${PROPOSAL}): the booking is specified with ${what}; the provider must refuse it and say what applies.`);
  require('./requestedInformation.js').validateProblemResponse({
    status,
    body,
    targets: [],
    prefix: '🧪 Direct booking probe',
    label: `POST /bookings, ${what}`,
    assert: (name, ok, msg) => test(name, () => { if (!ok) throw new Error(msg); }),
    log: (level, msg) => log(`[${level}] ${msg}`),
  });
  const code = typeof status === 'number' ? Math.floor(status / 100) : 0;
  if (code === 4 && namesWhatApplies(probe, body)) log(`[INFO] 🧪 Direct booking probe: the refusal says what applies (${probe}).`);
  else if (code === 4) log(`[WARNING] 🧪 Direct booking probe: the refusal does not say what applies — the ${applies} — the retailer cannot correct its booking from it.`);
  if (code === 2) log(`[ERROR] 🧪 Direct booking probe: the provider booked ${what} (booking ${body?.booking?.id || 'without id'}).`);
}

function checkDirectBooking(status, body) {
  if (!isDirectBooking()) return false;
  // #1258: the stop place or zone lookup 01's before-request made (01's own
  // after-response never ran); nothing found ends the scenario.
  if (require('./nonTrip.js').checkNonTripLookup(test)) return true;
  const spec = parse(env('__directBookingSpec'), null);
  const probe = probeOf(env('directBookingExpectRejection'));
  if (probe) {
    gradeProbe(probe, status, body);
    return true;
  }
  if (status !== 200 || !isObject(body?.booking)) return false;
  if (!isObject(spec) || spec.error) {
    test(`Direct booking (${PROPOSAL}): the booking was specified`, () => { throw new Error(spec?.error || 'no specification was built at 01'); });
    return false;
  }
  const { checks, bookedOffer } = specificationChecks(spec, body.booking);
  record(checks);
  if (bookedOffer) {
    const offer = offerOfBooking(body.booking, bookedOffer);
    bru.setEnvVar('offer', offer);
    bru.setEnvVar('offerId', offer.offerId);
    require('./bookingTrip.js').keepOfferTrips(offer, body.booking.trips);
    log(`[INFO] 📦 Direct booking (${PROPOSAL}): the offer the provider made from the specification is booked offer ${offer.offerId}; the later reads of the booking are compared with it.`);
  }
  return false;
}

module.exports = {
  PROPOSAL,
  centsOf,
  directBookingOf,
  probeOf,
  specificationOf,
  specificationChecks,
  offerOfBooking,
  namesWhatApplies,
  isDirectBooking,
  prepareDirectBooking,
  specificationsToSend,
  checkDirectBooking,
};
