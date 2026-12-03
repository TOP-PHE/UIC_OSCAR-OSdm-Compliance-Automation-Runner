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
 * #1528: the same envelope for fares (OSCAR's reading of the proposal, put
 * to its authors): `fareSpecifications` instead of `productId`, one per
 * passenger, each naming the fare of the provider's offline delivery
 * (`fareRef`), the section it covers within the trip (`section`), its
 * passenger and its price; the specification's `price` is their total and
 * its `catalogueVersion` the delivery's id. And Flow 1 of the proposal's
 * discussion, a sale made and paid elsewhere (an automat): the booking
 * request also names how it was paid (`usedPaymentMethods`, OSDM's
 * PaymentMethod) and the provider books and issues it in one call.
 *
 * In the collection:
 * - 01's before-request builds the offer request as usual, takes its trip
 *   specification or non-trip criteria into the specification
 *   (`__directBookingSpec`) and skips 01: no offer is asked. The run filter
 *   skips the other offer requests on the way to 02.
 * - 02 sends the specification (buildBookingRequest), then
 *   checkDirectBooking(): a probe's refusal is graded and the scenario ends
 *   (#1539: the probe `product` books a product the provider does not sell
 *   for the places, zones or day named; the refusal must say why);
 *   otherwise the booking is held to the specification (FAIL: product or
 *   fares, passengers, price, where or when), and the booked offer stands
 *   for the offer of the later steps (offerOfBooking()), which compare their
 *   reads with it. A booking of fares then goes the fare sale's way
 *   (fareBooking.js, `__fareSale`). A booking already paid (Flow 1) is held
 *   to be confirmed and issued, and goes from 02 to the fulfilment reads
 *   (06b) and 07: there is nothing to confirm.
 *
 * Pure apart from the glue at the end, which reads bru.
 */

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const list = (v) => (Array.isArray(v) ? v.filter((x) => x != null) : []);
const isText = (v, max = 120) => typeof v === 'string' && v.trim() !== '' && v.length <= max;

const PROPOSAL = 'OSDM proposal #1621';
const PROBES = new Set(['price', 'catalogueVersion', 'product']);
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

const MAX_FARES = 9;
const MAX_PAYMENT_METHODS = 4;
const priceOf = (p) => ({ amount: p.amount, currency: p.currency, scale: Number.isInteger(p.scale) ? p.scale : 2 });
const isSet = (v) => v !== undefined && v !== null && v !== '';

// #1528: the fares of a direct booking, one per passenger in the scenario's
// order: [{ fareRef, price }], or null when the list does not read.
function faresOf(value) {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_FARES) return null;
  const fares = value.map((f) => (isObject(f) && isText(f.fareRef) && centsOf(f.price) !== null ? { fareRef: f.fareRef.trim(), price: priceOf(f.price) } : null));
  return fares.includes(null) ? null : fares;
}

// The total of fares in one currency (scale 2), or null when they are in several.
function totalOf(fares) {
  const currencies = [...new Set(fares.map((f) => f.price.currency))];
  if (currencies.length !== 1) return null;
  return { amount: fares.reduce((sum, f) => sum + centsOf(f.price), 0), currency: currencies[0], scale: 2 };
}

// #1528, Flow 1: how the sale was paid, [{ type, transactionId? }]; undefined
// when the scenario names none, null when what it names does not read.
function paymentMethodsOf(value) {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_PAYMENT_METHODS) return null;
  const methods = value.map((m) => {
    if (!isObject(m) || !isText(m.type, 30)) return null;
    if (isSet(m.transactionId) && !isText(m.transactionId, 60)) return null;
    return isSet(m.transactionId) ? { type: m.type.trim(), transactionId: m.transactionId.trim() } : { type: m.type.trim() };
  });
  return methods.includes(null) ? null : methods;
}

// The product or the fares a direct booking names, with its price; null when neither reads.
function soldOf(v) {
  if (isSet(v.productId) === isSet(v.fares)) return null;
  if (isSet(v.productId)) return isText(v.productId) && centsOf(v.price) !== null ? { productId: v.productId.trim(), price: priceOf(v.price) } : null;
  const fares = faresOf(v.fares);
  if (!fares) return null;
  if (!isSet(v.price)) {
    const total = totalOf(fares);
    return total ? { fares, price: total } : null;
  }
  return centsOf(v.price) === null ? null : { fares, price: priceOf(v.price) };
}

/**
 * The direct booking a scenario asks (its `directBooking`, as the data file
 * or the run's variable holds it): { productId, price, catalogueVersion } or
 * (#1528) { fares, price, catalogueVersion }, with `usedPaymentMethods` when
 * the sale is already paid (Flow 1); null when there is none or it does not
 * read. A booking of fares may leave its price out: it is their total.
 */
function directBookingOf(value) {
  let v = value;
  if (typeof v === 'string') {
    try { v = JSON.parse(v); } catch { return null; }
  }
  if (!isObject(v) || !isText(v.catalogueVersion, 40)) return null;
  const sold = soldOf(v);
  const methods = paymentMethodsOf(v.usedPaymentMethods);
  if (!sold || methods === null) return null;
  return { ...sold, catalogueVersion: v.catalogueVersion.trim(), ...(methods ? { usedPaymentMethods: methods } : {}) };
}

/** What a probe makes wrong on purpose: 'price', 'catalogueVersion', 'product' (#1539), or null. */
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
  if (direct.fares) return fareSpecificationOf(direct, request, refs);
  const spec = { productId: direct.productId };
  if (isObject(request.nonTripSearchCriteria)) spec.nonTripSearchCriteria = request.nonTripSearchCriteria;
  else if (isObject(list(request.tripSpecifications)[0])) spec.tripSpecification = request.tripSpecifications[0];
  else return { error: 'its trip is neither a trip specification nor a sale without a trip: a direct booking cannot search for a trip, nor name one by id' };
  spec.passengerRefs = refs;
  spec.price = direct.price;
  spec.catalogueVersion = direct.catalogueVersion;
  return spec;
}

// The section the fares cover: the request's first requested section, else
// the trip from its first stop place to its last.
function sectionOf(request, trip) {
  const asked = list(request.requestedSections)[0];
  if (isObject(asked) && stopOf(asked.startPlace) && stopOf(asked.endPlace)) return { startPlace: asked.startPlace, endPlace: asked.endPlace };
  const legs = list(trip.legs);
  const start = legs[0]?.timedLeg?.start?.stopPlaceRef;
  const end = legs.at(-1)?.timedLeg?.end?.stopPlaceRef;
  return stopOf(start) && stopOf(end) ? { startPlace: start, endPlace: end } : null;
}

// #1528: a specification of fares, one per passenger in the scenario's order,
// for the trip specification of the offer request (fares are sold for a trip).
function fareSpecificationOf(direct, request, refs) {
  const trip = list(request.tripSpecifications)[0];
  if (!isObject(trip)) return { error: 'fares are sold for a trip: its trip must be a trip specification, which gives the day of travel (no search, no trip ids, no sale without a trip)' };
  if (direct.fares.length !== refs.length) return { error: `it names ${direct.fares.length} fare(s) for ${refs.length} passenger(s): one fare per passenger, in the order of its passengers` };
  const section = sectionOf(request, trip);
  if (!section) return { error: 'neither a requested section nor the trip names the stop places the fares cover' };
  return {
    tripSpecification: trip,
    fareSpecifications: direct.fares.map((f, i) => ({ fareRef: f.fareRef, section, passengerRefs: [refs[i]], price: f.price })),
    passengerRefs: refs,
    price: direct.price,
    catalogueVersion: direct.catalogueVersion,
  };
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
  if (Array.isArray(spec.fareSpecifications)) return fareSpecificationChecks(spec, booking);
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

// ── #1528: fares ───────────────────────────────────────────────────────────

const faresOfOffer = (bookedOffer) => list(bookedOffer?.fares);
// The external references of the passengers a booked fare names (the booking names them by id).
const fareRefsOf = (fare, refOf) => list(fare?.passengerRefs).map((id) => refOf.get(id) ?? id);

// The booked offer whose fares are for the passengers specified: the most of them, first in the booking.
function fareOfferOf(booking, spec, refOf) {
  const wanted = new Set(spec.passengerRefs);
  let best = null;
  let bestCount = 0;
  for (const bo of list(booking?.bookedOffers)) {
    const count = new Set(faresOfOffer(bo).flatMap((f) => fareRefsOf(f, refOf)).filter((r) => wanted.has(r))).size;
    if (count > bestCount) { best = bo; bestCount = count; }
  }
  return best;
}

// Whether a booked fare covers the section specified: true, false, or null when it names none.
function coversSection(fare, section) {
  const covered = fare?.coveredSection;
  if (!isObject(covered)) return null;
  return sameStopPlace(stopOf(covered.startPlace), stopOf(section.startPlace)) && sameStopPlace(stopOf(covered.endPlace), stopOf(section.endPlace));
}

// For fares: a trip of the booking from and to the stop places specified, on its day.
function fareTripChecks(spec, booking) {
  const want = tripSpecified(spec);
  const name = `Direct booking (${PROPOSAL}): the booking is for the trip specified (${want.from} → ${want.to}, ${want.day})`;
  const trips = list(booking?.trips);
  if (trips.length === 0) return [{ level: 'warn', name, ok: false, message: 'the booking names no trip (Booking.trips): the trip sold cannot be checked' }];
  const shown = trips.map((t) => ({ from: stopOf(t.origin), to: stopOf(t.destination), day: String(t.startTime || '').slice(0, 10) }));
  const ok = shown.some((t) => sameStopPlace(t.from, want.from) && sameStopPlace(t.to, want.to) && t.day === want.day);
  return [{ name, ok, message: `the booking's trips are ${shown.map(tripText).join('; ')}` }];
}

function tripText(t) {
  return `${t.from} → ${t.to} on ${t.day}`;
}

/**
 * #1528: the checks of a direct booking of fares: a booked offer holds them,
 * one fare per passenger, each at its price and on the section specified,
 * their total, the trip. Which fare of the delivery a booked fare is cannot
 * be read from the booking (OSDM names no such link): its price, passenger
 * and section stand for it.
 */
function fareSpecificationChecks(spec, booking) {
  const refOf = new Map(list(booking?.passengers).map((p) => [p.id, p.externalRef]));
  const bookedOffer = fareOfferOf(booking, spec, refOf);
  const named = spec.fareSpecifications.map((f) => f.fareRef).join(', ');
  const checks = [{
    name: `Direct booking (${PROPOSAL}): a booked offer holds the fares specified (${named})`,
    ok: bookedOffer !== null,
    message: `no booked offer holds a fare for the passengers specified; booked offers: ${list(booking?.bookedOffers).length}, fares: ${list(booking?.bookedOffers).flatMap(faresOfOffer).length}`,
  }];
  if (!bookedOffer) return { checks, bookedOffer };
  const fares = faresOfOffer(bookedOffer);
  const faresOfPassenger = (ref) => fares.filter((f) => fareRefsOf(f, refOf).includes(ref));
  const wrongCount = spec.passengerRefs.map((ref) => [ref, faresOfPassenger(ref).length]).filter(([, n]) => n !== 1);
  checks.push({
    name: `Direct booking (${PROPOSAL}): the booked offer holds one fare per passenger specified (${spec.passengerRefs.join(', ')})`,
    ok: wrongCount.length === 0 && fares.every((f) => fareRefsOf(f, refOf).every((r) => spec.passengerRefs.includes(r))),
    message: wrongCount.length ? wrongCount.map(([ref, n]) => `${ref}: ${n} fare(s)`).join('; ') : 'a fare is for a passenger not specified',
  });
  const priceOfFare = (fare) => list(fare?.prices)[0] || fare?.price;
  const wrongPrices = spec.fareSpecifications.flatMap((f) => faresOfPassenger(f.passengerRefs[0]).filter((fare) => {
    const p = priceOfFare(fare);
    return centsOf(p) !== centsOf(f.price) || p?.currency !== f.price.currency;
  }).map((fare) => `${f.passengerRefs[0]}: ${fare.id} at ${centsOf(priceOfFare(fare)) === null ? 'no price' : priceText(centsOf(priceOfFare(fare)), priceOfFare(fare).currency)}, specified ${priceText(centsOf(f.price), f.price.currency)}`));
  checks.push({
    name: `Direct booking (${PROPOSAL}): each passenger's fare is at the price specified for it`,
    ok: wrongPrices.length === 0,
    message: wrongPrices.join('; '),
  });
  const cents = fares.map((f) => centsOf(priceOfFare(f)));
  const currencies = [...new Set(fares.map((f) => priceOfFare(f)?.currency))];
  const total = cents.every((c) => c !== null) ? cents.reduce((a, b) => a + b, 0) : null;
  checks.push({
    name: `Direct booking (${PROPOSAL}): the fares booked add up to the price specified (${priceText(centsOf(spec.price), spec.price.currency)})`,
    ok: total === centsOf(spec.price) && currencies.length === 1 && currencies[0] === spec.price.currency,
    message: total === null ? 'a booked fare has no price that reads' : `they add up to ${priceText(total, currencies.join('/'))}`,
  });
  const section = spec.fareSpecifications[0].section;
  const sectionName = `Direct booking (${PROPOSAL}): each fare covers the section specified (${stopOf(section.startPlace)} → ${stopOf(section.endPlace)})`;
  const unknown = fares.filter((f) => coversSection(f, section) === null).map((f) => f.id);
  const other = fares.filter((f) => coversSection(f, section) === false).map((f) => `${f.id}: ${stopOf(f.coveredSection.startPlace)} → ${stopOf(f.coveredSection.endPlace)}`);
  checks.push({ name: sectionName, ok: other.length === 0, message: `fares on another section: ${other.join('; ')}` });
  if (unknown.length) checks.push({ level: 'warn', name: sectionName, ok: false, message: `fares naming no covered section (Fare.coveredSection), not checked: ${unknown.join(', ')}` });
  checks.push(...fareTripChecks(spec, booking));
  return { checks, bookedOffer };
}

// The offer a direct booking of fares stands for: its fares, named by their passengers' references.
function fareOfferOfBooking(booking, bookedOffer) {
  const refOf = new Map(list(booking?.passengers).map((p) => [p.id, p.externalRef || p.id]));
  const fares = faresOfOffer(bookedOffer).map((f) => {
    const out = copy(f);
    delete out.status;
    out.passengerRefs = fareRefsOf(f, refOf);
    return out;
  });
  const prices = fares.map((f) => list(f.prices)[0]).filter(isObject);
  const cents = prices.map(centsOf).filter((c) => c !== null).reduce((a, b) => a + b, 0);
  const offer = {
    offerId: bookedOffer.offerId,
    createdOn: booking?.createdOn,
    passengerRefs: [...new Set(fares.flatMap((f) => f.passengerRefs))],
    fares,
    offerSummary: { minimalPrice: { amount: cents, currency: prices[0]?.currency, scale: 2 } },
  };
  if (bookedOffer.summary !== undefined) offer.summary = bookedOffer.summary;
  return offer;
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
  if (faresOfOffer(bookedOffer).length > 0 && list(bookedOffer.admissions).length === 0) return fareOfferOfBooking(booking, bookedOffer);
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
// #1539: a pointer at what was named, and words that give the reason a
// product is not sold where or when it was named.
const NAMED_POINTER = /\/(productId|nonTripSearchCriteria|tripSpecification|fareSpecifications)(\/|$)/;
const PRODUCT_REASON = /\b(valid|only|ahead|airport|mode|zones?|day)\b/i;

/**
 * Whether a refusal says what applies (WARNING when not): for a wrong price,
 * an amount or a pointer at the price; for an outdated catalogue, a pointer at
 * the version or the word "catalog"; for a product not sold there (#1539), a
 * pointer at what was named or the reason in words (valid, only, ahead…).
 */
function namesWhatApplies(probe, body) {
  const pointers = list(body?.pointers).map((p) => String(p?.requestPointer || p || ''));
  const text = `${body?.title || ''} ${body?.detail || ''}`;
  if (probe === 'price') return pointers.some((p) => p.endsWith('/price')) || AMOUNT.test(text);
  if (probe === 'product') return pointers.some((p) => NAMED_POINTER.test(p)) || PRODUCT_REASON.test(body?.detail || '');
  return pointers.some((p) => p.endsWith('/catalogueVersion')) || /catalog|deliver/i.test(text);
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
    const probeNote = probe ? `; 🧪 probe: the ${probeText(probe, spec).member} is wrong on purpose, a refusal is expected` : '';
    const what = spec.fareSpecifications ? `${spec.fareSpecifications.length} fare(s) (${spec.fareSpecifications.map((f) => f.fareRef).join(', ')})` : spec.productId;
    const source = spec.fareSpecifications ? 'fare delivery' : 'catalogue';
    const paid = direct.usedPaymentMethods ? `; already paid (${direct.usedPaymentMethods.map((m) => m.type).join(', ')}, Flow 1): the booking is to be confirmed and issued at once` : '';
    log(`[INFO] 📦 Direct booking (${PROPOSAL}): no offer is asked. 02 books ${what} for ${spec.passengerRefs.length} passenger(s) at ${priceText(centsOf(spec.price), spec.price.currency)}, ${source} ${spec.catalogueVersion}${where}${paid}${probeNote}.`);
  }
  return true;
}

/** 02's builder: the offer specifications to send, or an empty list. */
function specificationsToSend() {
  const spec = parse(env('__directBookingSpec'), null);
  return isObject(spec) && !spec.error ? [spec] : [];
}

/** #1528, 02's builder: how the sale was paid (Flow 1), or null. */
function paymentMethodsToSend() {
  const spec = parse(env('__directBookingSpec'), null);
  if (!isObject(spec) || spec.error) return null;
  return directBookingOf(env('directBooking'))?.usedPaymentMethods || null;
}

// ── #1528, Flow 1: a booking already paid ──────────────────────────────────

const CONFIRMED = ['CONFIRMED', 'FULFILLED'];
const partsWithStatus = (booking) => list(booking?.bookedOffers).flatMap((bo, i) => ['admissions', 'reservations', 'ancillaries', 'fees', 'fares']
  .flatMap((key) => list(bo[key]).map((part, j) => ({ part, path: `bookedOffers[${i}].${key}[${j}]` }))));

/**
 * The checks of a booking already paid: confirmed (every booked part), issued
 * (its fulfilments, confirmed or fulfilled), and keeping how it was paid
 * (Booking.paymentMethods; a WARNING, OSDM 3.12 does not require it).
 */
function soldChecks(booking, methods) {
  const notConfirmed = partsWithStatus(booking).filter(({ part }) => !CONFIRMED.includes(part.status)).map(({ part, path }) => `${path} ${part.status ?? 'without status'}`);
  const fulfillments = list(booking?.fulfillments);
  const notIssued = fulfillments.filter((f) => !CONFIRMED.includes(f.status)).map((f) => `${f.id} ${f.status ?? 'without status'}`);
  const kept = new Set(list(booking?.paymentMethods).map((m) => m?.type));
  const missing = list(methods).map((m) => m.type).filter((type) => !kept.has(type));
  return [
    { name: `Direct booking already paid (${PROPOSAL}, Flow 1): the booking is confirmed (every booked part ${CONFIRMED.join(' or ')})`, ok: partsWithStatus(booking).length > 0 && notConfirmed.length === 0, message: notConfirmed.length ? `parts not confirmed: ${notConfirmed.join('; ')}` : 'the booking holds no booked part' },
    { name: `Direct booking already paid (${PROPOSAL}, Flow 1): the booking is issued (Booking.fulfillments, ${CONFIRMED.join(' or ')})`, ok: fulfillments.length > 0 && notIssued.length === 0, message: fulfillments.length ? `fulfilments not issued: ${notIssued.join('; ')}` : 'the booking lists no fulfilment: nothing is issued' },
    { level: 'warn', name: `Direct booking already paid (${PROPOSAL}, Flow 1): the booking keeps how it was paid (Booking.paymentMethods)`, ok: missing.length === 0, message: `not kept: ${missing.join(', ')}` },
  ];
}

// 02, Flow 1: the checks of the sale already paid, then the fulfilments it
// gave stand for a confirmation's (06), and the run goes on at 06b or 07.
function routeSoldBooking(booking, methods) {
  record(soldChecks(booking, methods));
  bru.setEnvVar('bookingId', booking.id);
  const confirmation = { fulfillments: list(booking.fulfillments), fulfillmentDocuments: list(booking.fulfillmentDocuments) };
  require('./confirmedFulfillments.js').keepConfirmation(confirmation);
  const fareBooking = require('./fareBooking.js');
  if (require('./fares.js').isFareSale()) {
    fareBooking.keepPartIds(booking);
    fareBooking.checkFareFulfillmentStep(confirmation);
  } else {
    bru.setEnvVar('admissionReservationAncillaryBookingPartsIds', [...new Set(partsWithStatus(booking).map(({ part }) => part.id).filter(Boolean))]);
    if (confirmation.fulfillments.length > 0) require('./bookings.js').validateFulfillments(confirmation.fulfillments, 0, CONFIRMED, false, confirmation.fulfillmentDocuments);
  }
  const next = require('./fulfillmentSteps.js').armFulfillmentReads(confirmation) ? '06b. GET Fulfillment' : '07. GET Booking after Fulfillments';
  log(`[INFO] 📦 Direct booking already paid (${PROPOSAL}, Flow 1): booking ${booking.id} is not confirmed again; its fulfilments are read next (${next}).`);
  bru.runner.setNextRequest(next);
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

// What the probe makes wrong, and what the refusal should name, in words.
const PROBE_TEXT = {
  price: { member: 'price', what: 'a price that is not the product\'s', applies: 'price of the product (an amount, or Problem.pointers at /offerSpecifications/0/price)' },
  catalogueVersion: { member: 'catalogue version', what: 'an outdated catalogue version', applies: 'current catalogue version (Problem.pointers at /offerSpecifications/0/catalogueVersion, or the word catalogue)' },
  product: { member: 'product', what: 'a product the provider does not sell for the places, zones or day named', applies: 'reason the product is not sold there or then (in the detail, or Problem.pointers at what was named)' },
};
// #1528: the same, for a booking of fares.
const FARE_PROBE_TEXT = {
  price: { member: 'fare price', what: 'a fare price that is not the fare\'s', applies: 'price of the fare (an amount, or Problem.pointers at a /price of the specification)' },
  catalogueVersion: { member: 'fare delivery', what: 'an outdated fare delivery', applies: 'current fare delivery (Problem.pointers at /offerSpecifications/0/catalogueVersion, or the word delivery)' },
  product: { member: 'fares', what: 'fares the provider does not sell for the section or day named', applies: 'reason the fares are not sold there or then (in the detail, or Problem.pointers at the fares named)' },
};
const probeText = (probe, spec) => (Array.isArray(spec?.fareSpecifications) ? FARE_PROBE_TEXT : PROBE_TEXT)[probe];

// 02, a probe: the refusal graded as any refusal probe, then whether it says what applies.
function gradeProbe(probe, status, body, spec) {
  const { what, applies } = probeText(probe, spec);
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

/**
 * 02's after-response, first; it answers what the step does next.
 * 'stop': a probe was graded, or a booking of fares holds none of the fares
 * specified, and the scenario ends. 'goOn': not a direct booking, or one
 * held to its specification whose booked offer stands for the offer of the
 * later steps (a booking of fares as a fare sale, #1528); the step goes on.
 * 'routed': the booking was already paid (Flow 1) and the next step is set.
 */
function checkDirectBooking(status, body) {
  if (!isDirectBooking()) return 'goOn';
  // #1258: the stop place or zone lookup 01's before-request made (01's own
  // after-response never ran); nothing found ends the scenario.
  if (require('./nonTrip.js').checkNonTripLookup(test)) return 'stop';
  const spec = parse(env('__directBookingSpec'), null);
  const probe = probeOf(env('directBookingExpectRejection'));
  if (probe) {
    gradeProbe(probe, status, body, spec);
    return 'stop';
  }
  if (status !== 200 || !isObject(body?.booking)) return 'goOn';
  if (!isObject(spec) || spec.error) {
    test(`Direct booking (${PROPOSAL}): the booking was specified`, () => { throw new Error(spec?.error || 'no specification was built at 01'); });
    return 'goOn';
  }
  const { checks, bookedOffer } = specificationChecks(spec, body.booking);
  record(checks);
  const ofFares = Array.isArray(spec.fareSpecifications);
  if (!bookedOffer) return ofFares ? 'stop' : 'goOn';
  const offer = offerOfBooking(body.booking, bookedOffer);
  bru.setEnvVar('offer', offer);
  bru.setEnvVar('offerId', offer.offerId);
  require('./bookingTrip.js').keepOfferTrips(offer, body.booking.trips);
  // #1528: a booking of fares is checked as a fare sale from here on (fareBooking.js).
  if (ofFares) bru.setEnvVar('__fareSale', 'true');
  log(`[INFO] 📦 Direct booking (${PROPOSAL}): the offer the provider made from the specification is booked offer ${offer.offerId}; the later reads of the booking are compared with it.`);
  const methods = directBookingOf(env('directBooking'))?.usedPaymentMethods;
  if (!methods) return 'goOn';
  routeSoldBooking(body.booking, methods);
  return 'routed';
}

module.exports = {
  PROPOSAL,
  centsOf,
  directBookingOf,
  probeOf,
  specificationOf,
  specificationChecks,
  offerOfBooking,
  soldChecks,
  namesWhatApplies,
  isDirectBooking,
  prepareDirectBooking,
  specificationsToSend,
  paymentMethodsToSend,
  checkDirectBooking,
};
