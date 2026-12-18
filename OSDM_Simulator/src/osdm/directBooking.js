// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * directBooking.js — a booking made without an offer asked first: the OSDM
 * proposal UnionInternationalCheminsdeFer/OSDM#1621 ("Direct Booking"), in no
 * OSDM version yet. Only a provider on OSDM's version in development (zeta,
 * `osdmDevelopment`) answers it; the others say it is not in their version.
 *
 * POST /bookings may hold `offerSpecifications` (a draft of the proposal:
 * Manuel Quemerais' offer specification, with the catalogue version and the
 * price the retailer computed). Each names either a product or fares (#1528),
 * in the form the OSDM architects' review left (#1636):
 * - a product: `productId` (a product of GET /products, so its travel class
 *   too) with `tripSpecification` (a product on a trip) or
 *   `nonTripSearchCriteria` (a product sold without a trip), as POST /offers
 *   takes them; `passengerRefs` (externalRefs of the request's
 *   passengerSpecifications); `price`, what the retailer computed for them;
 *   `catalogueVersion`, the catalogue it computed it from;
 * - fares: `tripSpecification` (the trip: it gives the day of travel and the
 *   section) and `fareSpecifications` [{ fareRef, catalogueVersion,
 *   passengerRefs, price }], each a fare of a fare delivery (its id is the
 *   catalogue version, so the fares of one trip may come from several) for
 *   one passenger. No section: the fare and the trip fix it. No passengers,
 *   price or catalogue version on the specification: each fare has its own;
 * - either form may ask `requestedFulfillmentOptions` (OSDM's
 *   FulfillmentOption, as an offer request does), each one of the product's:
 *   GET /products names them on the products sold directly.
 *
 * The provider makes the offer itself, as POST /offers would, checks the
 * specification against it and books it: the rest of the sale (confirmation,
 * refund, exchange) is that of an offer asked first. Only the products the
 * profile lists (`directBooking.products`: fixed price, no quota, no yield),
 * and fares when it names its fare delivery (`directBooking.fareDeliveryId`),
 * may be sold so; anything that does not match is refused with a Problem
 * naming what applies (the catalogue version, the product, the fares sold).
 *
 * The price (#1636). A pre-booking (Flow 2) may leave it out: the provider
 * books at its own price. One that differs is booked at the provider's price
 * too, and the answer says so with OFFER_PART_PRICE_CHANGE, as OSDM says a
 * price changed at booking. A sale already paid (Flow 1) must give it, and
 * one that differs is refused (PRICE_NOT_APPLICABLE): the money is taken.
 *
 * #1528, Flow 1 of the proposal: a booking the retailer has already sold
 * names how it was paid (`usedPaymentMethods`, OSDM's PaymentMethod, as
 * PATCH /bookings/{id} takes it). It is then created confirmed and issued in
 * the same call (app.js); without it, Flow 2: a pre-booking, confirmed on
 * payment. A sale the retailer issues itself and declares later is an open
 * point of the review, not answered here.
 */

const { HttpError } = require('../http');

const MAX_SPECIFICATIONS = 4;
const MAX_FARES = 9;
const MAX_PAYMENT_METHODS = 4;
const MAX_FULFILLMENT_OPTIONS = 6;
const MAX_TEXT = 120;
// The URN form of OSDM's examples (osdm.io, Errors & Problems), as variants.js writes it.
const PRICE_CHANGE = 'urn:uic:problem:OFFER_PART_PRICE_CHANGE';

const isText = (v, max = MAX_TEXT) => typeof v === 'string' && v.length > 0 && v.length <= max;
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isSet = (v) => v !== undefined && v !== null;
const bad = (detail, pointer) => new HttpError(400, 'VALIDATION_ERROR', 'The request is not valid', detail, {}, pointer ? { pointers: [{ requestPointer: pointer }] } : {});
const refused = (code, title, detail, pointer) => new HttpError(400, code, title, detail, {}, { pointers: [{ requestPointer: pointer }] });

/** True when the request asks a direct booking (it holds offerSpecifications). */
const asksDirectBooking = (body) => isSet(body?.offerSpecifications);

/** True for a provider that answers the proposal: on OSDM's version in development, with a catalogue. */
const answersDirectBooking = (provider) => Boolean(provider.osdmDevelopment && provider.directBooking);

/** A Price as text: "4.60 EUR". */
function priceText(price) {
  const scale = Number.isInteger(price?.scale) ? price.scale : 2;
  return `${(price.amount / 10 ** scale).toFixed(scale)} ${price.currency}`;
}

/** The amount of a Price in cents (scale 2), or null when it is not one. */
function centsOf(price) {
  if (!price || typeof price !== 'object' || !Number.isInteger(price.amount) || price.amount < 0) return null;
  if (typeof price.currency !== 'string' || !/^[A-Z]{3}$/.test(price.currency)) return null;
  const scale = price.scale === undefined || price.scale === null ? 2 : price.scale;
  if (!Number.isInteger(scale) || scale < 0 || scale > 4) return null;
  const cents = scale >= 2 ? price.amount / 10 ** (scale - 2) : price.amount * 10 ** (2 - scale);
  return Number.isInteger(cents) ? cents : null;
}

/**
 * #1528: a fare's reference in the simulator's fare delivery: its accounting
 * id, its travel class and its cluster, as `SIM-T06-57137-10001-SECOND-FULL_FLEX`.
 * The accounting id alone names the same template fare in both classes.
 */
function fareRefOf(fare) {
  return [fare?.accountingRef?.accountingIds?.[0], fare?.travelClass, fare?.combinationConstraint?.[0]?.referenceCluster].join('-');
}

// A passenger named by its externalRef, as POST /offers takes it.
function passengerOf(ref, specsByRef, at) {
  const passenger = specsByRef.get(ref);
  if (!passenger) throw bad(`${at}.passengerRefs: "${ref}" is not the externalRef of a passengerSpecification`, `/${at}/passengerRefs`);
  const out = { externalRef: ref, type: isText(passenger.type, 30) ? passenger.type : 'PERSON' };
  if (typeof passenger.dateOfBirth === 'string') out.dateOfBirth = passenger.dateOfBirth;
  if (Array.isArray(passenger.cards)) out.cards = passenger.cards;
  return out;
}

// #1528: what a specification describes, a product or fares (never both).
function formOf(spec, where) {
  const product = isSet(spec.productId);
  if (product === isSet(spec.fareSpecifications)) throw bad(`${where} must name either a product (productId) or fares (fareSpecifications)`, `/${where}`);
  return product ? 'product' : 'fares';
}

// The catalogue first: an outdated one makes every other value suspect. For
// a fare, the catalogue is its fare delivery.
function checkCatalogue(version, current, fares, at) {
  if (!isText(version, 40)) throw bad(`${at}.catalogueVersion must name the ${fares ? 'fare delivery the fare comes from' : 'catalogue the price comes from'}`, `/${at}/catalogueVersion`);
  if (version === current) return;
  const what = fares ? 'fare delivery' : 'catalogue';
  const again = fares ? 'the fares' : 'the products and prices';
  throw refused('CATALOGUE_VERSION_OUTDATED', 'Catalogue version outdated',
    `${at}.catalogueVersion: "${version}" is not the current ${what}: "${current}". Read ${again} again.`, `/${at}/catalogueVersion`);
}

/**
 * #1636: the price a specification or a fare gives, { price, cents }, or null
 * when it gives none. A sale already paid (Flow 1) must give it.
 */
function priceGiven(value, paid, at) {
  if (!isSet(value)) {
    if (paid) throw bad(`${at}.price must be given for a sale already paid (usedPaymentMethods): it is the price the customer paid`, `/${at}/price`);
    return null;
  }
  const cents = centsOf(value);
  if (cents === null) throw bad(`${at}.price must be a Price (amount, currency, scale)`, `/${at}/price`);
  return { price: value, cents };
}

/**
 * #1636: a price given that is not the one that applies. A sale already paid
 * is refused; a pre-booking is booked at the price that applies, and the
 * answer says the change (OFFER_PART_PRICE_CHANGE), pointing at the price given.
 */
function checkPrice({ applies, given, what, at, ctx }) {
  if (!given || (applies.currency === given.price.currency && applies.amount === given.cents)) return;
  const detail = `The price of ${what} is ${priceText(applies)}, not ${priceText(given.price)}`;
  if (ctx.paid) throw refused('PRICE_NOT_APPLICABLE', 'Price not applicable', `${detail}.`, `/${at}/price`);
  ctx.priceChanges.push({ code: PRICE_CHANGE, title: 'Price change', detail: `${detail}: booked at ${priceText(applies)}.`, pointers: [{ requestPointer: `/${at}/price` }] });
}

/**
 * #1636: the fulfilment options a specification asks (OSDM FulfillmentOption,
 * type and media), each one of `options`; null when it asks none (the
 * offer's own then).
 */
function fulfillmentOptionsAsked(spec, options, what, where) {
  const asked = spec.requestedFulfillmentOptions;
  if (!isSet(asked)) return null;
  const at = `${where}/requestedFulfillmentOptions`;
  if (!Array.isArray(asked) || asked.length === 0 || asked.length > MAX_FULFILLMENT_OPTIONS) throw bad(`${where}.requestedFulfillmentOptions must hold 1 to ${MAX_FULFILLMENT_OPTIONS} options`, `/${at}`);
  return asked.map((o, k) => {
    if (!isObject(o) || !isText(o.type, 30) || !isText(o.media, 30)) throw bad(`${at}/${k} must name a type and a media (FulfillmentOption)`, `/${at}/${k}`);
    if (!options.some((known) => known.type === o.type && known.media === o.media)) {
      const offered = options.map((known) => `${known.type} ${known.media}`).join(', ');
      throw refused('FULFILLMENT_OPTION_NOT_AVAILABLE', 'Fulfillment option not available',
        `${at}/${k}: ${o.type} ${o.media} is not a fulfilment option of ${what}; it has ${offered}.`, `/${at}/${k}`);
    }
    return { type: o.type, media: o.media };
  });
}

// ── a product ───────────────────────────────────────────────────────────────

// The product a specification names, among those of GET /products.
function productOf(spec, provider, products, where) {
  if (!isText(spec.productId)) throw bad(`${where}.productId must name a product of GET /products`, `/${where}/productId`);
  const product = products.find((p) => p.id === spec.productId);
  if (!product) throw refused('PRODUCT_NOT_FOUND', 'Product not found', `${where}.productId: "${spec.productId}" is not a product of this provider (GET /products lists them).`, `/${where}/productId`);
  if (!provider.directBooking.products.includes(product.code)) {
    throw refused('DIRECT_BOOKING_NOT_ALLOWED', 'Product not sold directly',
      `${product.summary} (${product.id}) is not sold without an offer: ask POST /offers for it. Sold directly: ${provider.directBooking.products.join(', ')}.`, `/${where}/productId`);
  }
  return product;
}

// The passengers a specification of a product names.
function passengersOf(spec, specsByRef, where) {
  const refs = spec.passengerRefs;
  if (!Array.isArray(refs) || refs.length === 0 || !refs.every((r) => isText(r))) throw bad(`${where}.passengerRefs must name the passengers`, `/${where}/passengerRefs`);
  if (new Set(refs).size !== refs.length) throw bad(`${where}.passengerRefs names a passenger twice`, `/${where}/passengerRefs`);
  return refs.map((ref) => passengerOf(ref, specsByRef, where));
}

// The offer request that makes the offer of a specification: in the currency
// of the price given, else the provider's own.
function offerRequestOf({ spec, product, passengers, given, options, nonTripCodes, where }) {
  const forms = ['tripSpecification', 'nonTripSearchCriteria'].filter((m) => isSet(spec[m]));
  if (forms.length !== 1) throw bad(`${where} must hold either tripSpecification or nonTripSearchCriteria`, `/${where}`);
  const nonTrip = forms[0] === 'nonTripSearchCriteria';
  if (nonTrip !== nonTripCodes.has(product.code)) {
    throw bad(`${where}: ${product.code} is sold ${nonTripCodes.has(product.code) ? 'without a trip (nonTripSearchCriteria)' : 'for a trip (tripSpecification)'}`, `/${where}/${forms[0]}`);
  }
  const criteria = { travelClasses: [product.travelClass], ...(given ? { currency: given.price.currency } : {}) };
  const request = { anonymousPassengerSpecifications: passengers, offerSearchCriteria: criteria };
  if (options) request.requestedFulfillmentOptions = options;
  if (nonTrip) request.nonTripSearchCriteria = spec.nonTripSearchCriteria;
  else request.tripSpecifications = [spec.tripSpecification];
  return request;
}

// What was made for a specification: the offer of its product for exactly its passengers.
const sortedText = (values) => [...values].sort((a, b) => String(a).localeCompare(String(b))).join('|');
function offerOfProduct(remembered, product, passengers) {
  const refs = sortedText(passengers.map((p) => p.externalRef));
  return remembered.find(({ offer }) => Array.isArray(offer.admissionOfferParts) && offer.admissionOfferParts.length > 0
    && offer.admissionOfferParts.every((part) => part.summaryProductId === product.id)
    && sortedText(offer.passengerRefs) === refs);
}

// A specification of a product: the offer made, checked against it.
function productOffer(spec, ctx, where) {
  checkCatalogue(spec.catalogueVersion, ctx.provider.directBooking.catalogueVersion, false, where);
  const product = productOf(spec, ctx.provider, ctx.products, where);
  const passengers = passengersOf(spec, ctx.specsByRef, where);
  const given = priceGiven(spec.price, ctx.paid, where);
  const options = fulfillmentOptionsAsked(spec, product.fulfillmentOptions || [], `${product.summary} (${product.id})`, where);
  const request = offerRequestOf({ spec, product, passengers, given, options, nonTripCodes: ctx.nonTripCodes, where });
  const made = ctx.buildOfferCollection(request, ctx.provider, ctx.nowMs, ctx.known);
  const entry = offerOfProduct(made.remembered, product, passengers);
  if (!entry) {
    // The urban network (network.js) says why one of its products is not sold.
    const why = made.notOffered?.[product.code];
    const said = why ? [why] : (made.response.problems || []).map((p) => p.detail || p.title).filter(Boolean);
    throw refused('DIRECT_BOOKING_NOT_OFFERED', 'Product not offered',
      [`${product.summary} (${product.id}) is not sold for what ${where} names.`, ...said].join(' '), `/${where}`);
  }
  const what = `${product.summary} (${product.id}) for ${passengers.length} passenger(s)`;
  checkPrice({ applies: entry.offer.offerSummary.minimalPrice, given, what, at: where, ctx });
  return { entry, passengers };
}

// ── fares (#1528, #1636) ────────────────────────────────────────────────────

const stopPlace = (ref) => ({ objectType: 'StopPlaceRef', stopPlaceRef: ref });

// The section a trip specification covers: its first stop place to its last.
function sectionOfTrip(trip, where) {
  const legs = Array.isArray(trip.legs) ? trip.legs : [];
  const start = legs[0]?.timedLeg?.start?.stopPlaceRef?.stopPlaceRef;
  const end = legs.at(-1)?.timedLeg?.end?.stopPlaceRef?.stopPlaceRef;
  if (!isText(start) || !isText(end)) throw bad(`${where}.tripSpecification must name the stop places its timed legs start and end at`, `/${where}/tripSpecification`);
  return { startPlace: stopPlace(start), endPlace: stopPlace(end) };
}

// What the fare form leaves to each fare: a specification of fares gives none of it.
const PER_FARE = ['passengerRefs', 'price', 'catalogueVersion'];

// One fare described: its delivery first, then its reference, passenger and price.
function fareSpecificationOf(fare, ctx, at) {
  if (!isObject(fare)) throw bad(`${at} must be an object`, `/${at}`);
  checkCatalogue(fare.catalogueVersion, ctx.provider.directBooking.fareDeliveryId, true, at);
  if (!isText(fare.fareRef)) throw bad(`${at}.fareRef must name a fare of the fare delivery`, `/${at}/fareRef`);
  if (isSet(fare.section)) throw bad(`${at}.section is not part of the fare form: the fare and the trip fix the section`, `/${at}/section`);
  const passengerRefs = fare.passengerRefs;
  if (!Array.isArray(passengerRefs) || passengerRefs.length !== 1 || !isText(passengerRefs[0])) {
    throw bad(`${at}.passengerRefs must name one passenger: this provider prices a fare per passenger`, `/${at}/passengerRefs`);
  }
  const passenger = passengerOf(passengerRefs[0], ctx.specsByRef, at);
  return { at, fareRef: fare.fareRef, passenger, passengerRef: passengerRefs[0], given: priceGiven(fare.price, ctx.paid, at) };
}

// The fares a specification describes: one per passenger.
function fareSpecificationsOf(spec, ctx, where) {
  const fares = spec.fareSpecifications;
  if (!Array.isArray(fares) || fares.length === 0 || fares.length > MAX_FARES) throw bad(`${where}.fareSpecifications must hold 1 to ${MAX_FARES} fares`, `/${where}/fareSpecifications`);
  const described = fares.map((fare, j) => fareSpecificationOf(fare, ctx, `${where}/fareSpecifications/${j}`));
  const twice = described.find((f, j) => described.findIndex((g) => g.passengerRef === f.passengerRef) !== j);
  if (twice) throw bad(`${where}.fareSpecifications must give each passenger one fare: "${twice.passengerRef}" has more`, `/${twice.at}/passengerRefs`);
  return described;
}

// The fare of an offer described by `f`: its reference, for its passenger alone.
const fareFor = (offer, f) => offer.fares.find((fare) => fareRefOf(fare) === f.fareRef && Array.isArray(fare.passengerRefs) && fare.passengerRefs.length === 1 && fare.passengerRefs[0] === f.passengerRef);

// Each fare described is a fare of the delivery for its passenger there.
function checkFaresKnown(described, offered, made) {
  for (const f of described) {
    if (offered.some(({ offer }) => fareFor(offer, f))) continue;
    const refs = [...new Set(offered.flatMap(({ offer }) => offer.fares.filter((fare) => fare.passengerRefs?.includes(f.passengerRef)).map(fareRefOf)))];
    const said = (made.response.problems || []).map((p) => p.detail || p.title).filter(Boolean);
    throw refused('FARE_NOT_FOUND', 'Fare not found', [
      `${f.at}.fareRef: "${f.fareRef}" is not a fare of the current fare delivery for passenger ${f.passengerRef} on that trip.`,
      refs.length ? `Fares for that passenger there: ${refs.join(', ')}.` : 'No fare is sold for that passenger there.',
      ...said,
    ].join(' '), `/${f.at}/fareRef`);
  }
}

// A specification of fares: the fare offer made as POST /offers would make it
// for the trip, the one holding exactly the fares described, checked fare by fare.
function fareOffer(spec, ctx, where) {
  if (!ctx.provider.directBooking.fareDeliveryId) {
    throw refused('DIRECT_BOOKING_NOT_ALLOWED', 'Fares not sold directly',
      `${where}: this provider sells no fare without an offer asked first: ask POST /offers for them.`, `/${where}/fareSpecifications`);
  }
  const misplaced = PER_FARE.find((m) => isSet(spec[m]));
  if (misplaced) throw bad(`${where}.${misplaced} is not part of the fare form: passengers, prices and catalogue versions are given per fare (fareSpecifications)`, `/${where}/${misplaced}`);
  if (isSet(spec.nonTripSearchCriteria)) throw bad(`${where}: fares are sold for a trip: name it in tripSpecification`, `/${where}/nonTripSearchCriteria`);
  if (!isObject(spec.tripSpecification)) throw bad(`${where}.tripSpecification must name the trip the fares are for`, `/${where}/tripSpecification`);
  const described = fareSpecificationsOf(spec, ctx, where);
  const passengers = described.map((f) => f.passenger);
  const options = fulfillmentOptionsAsked(spec, ctx.provider.directBooking.fulfillmentOptions, 'the fares sold directly', where);
  const request = {
    anonymousPassengerSpecifications: passengers,
    tripSpecifications: [spec.tripSpecification],
    requestedSections: [sectionOfTrip(spec.tripSpecification, where)],
    offerSearchCriteria: { requestedOfferParts: ['FARE_ADMISSION'], travelClasses: ['FIRST', 'SECOND'] },
    ...(options ? { requestedFulfillmentOptions: options } : {}),
  };
  const made = ctx.buildOfferCollection(request, ctx.provider, ctx.nowMs, ctx.known);
  const offered = made.remembered.filter(({ offer }) => Array.isArray(offer.fares) && offer.fares.length > 0);
  checkFaresKnown(described, offered, made);
  const entry = offered.find(({ offer }) => offer.fares.length === described.length && described.every((f) => fareFor(offer, f)));
  if (!entry) {
    throw refused('DIRECT_BOOKING_NOT_OFFERED', 'Fares not offered together',
      `The fares ${where} names are not sold in one offer: an offer holds fares of one travel class and one cluster.`, `/${where}/fareSpecifications`);
  }
  for (const f of described) {
    checkPrice({ applies: fareFor(entry.offer, f).prices[0], given: f.given, what: `fare ${f.fareRef} for passenger ${f.passengerRef}`, at: f.at, ctx });
  }
  return { entry, passengers };
}

/**
 * The offers of a direct booking: for each specification, the offer made,
 * checked and remembered as if POST /offers had given it, and the selection
 * that books it; `priceChanges`, the OFFER_PART_PRICE_CHANGE problems of a
 * pre-booking whose prices differ (#1636). `buildOfferCollection` and
 * `productsOf` are offers.js's; `paid` is true for a sale already paid (Flow 1).
 */
function offersOfSpecifications(body, provider, nowMs, { buildOfferCollection, productsOf, known, paid = false }) {
  if (!answersDirectBooking(provider)) {
    throw bad(`offerSpecifications is not part of OSDM ${provider.osdmVersion}: a booking without an offer asked first is the proposal UnionInternationalCheminsdeFer/OSDM#1621, answered by the provider on OSDM's version in development only.`, '/offerSpecifications');
  }
  const specs = body.offerSpecifications;
  if (!Array.isArray(specs) || specs.length === 0 || specs.length > MAX_SPECIFICATIONS) throw bad(`offerSpecifications must hold 1 to ${MAX_SPECIFICATIONS} specifications`, '/offerSpecifications');
  const passengerSpecs = Array.isArray(body.passengerSpecifications) ? body.passengerSpecifications : [];
  const ctx = {
    provider,
    nowMs,
    known,
    paid,
    priceChanges: [],
    buildOfferCollection,
    products: productsOf(provider),
    specsByRef: new Map(passengerSpecs.filter((s) => isText(s?.externalRef)).map((s) => [s.externalRef, s])),
    nonTripCodes: new Set([...(provider.nonTrip?.products || []), ...(provider.network?.products || [])].map((p) => p.code)),
  };
  const selections = [];
  const remembered = [];
  const trips = [];
  specs.forEach((spec, i) => {
    const where = `offerSpecifications/${i}`;
    if (!isObject(spec)) throw bad(`${where} must be an object`, `/${where}`);
    const { entry, passengers } = formOf(spec, where) === 'fares' ? fareOffer(spec, ctx, where) : productOffer(spec, ctx, where);
    remembered.push(entry);
    trips.push(...entry.trips);
    selections.push({ offerId: entry.offer.offerId, passengerRefs: passengers.map((p) => p.externalRef) });
  });
  return { selections, remembered, trips, priceChanges: ctx.priceChanges };
}

/**
 * #1528, Flow 1: how a booking already sold was paid (`usedPaymentMethods`),
 * as the booking keeps it (Booking.paymentMethods), or null when the request
 * names none (Flow 2). Only with offerSpecifications: an offer asked first is
 * paid at its confirmation, as before.
 */
function paymentMethodsOf(body) {
  const methods = body?.usedPaymentMethods;
  if (!isSet(methods)) return null;
  if (!asksDirectBooking(body)) {
    throw bad('usedPaymentMethods: a booking already paid is a direct booking (OSDM proposal #1621, Flow 1): it needs offerSpecifications. An offer asked first is paid at its confirmation.', '/usedPaymentMethods');
  }
  if (!Array.isArray(methods) || methods.length === 0 || methods.length > MAX_PAYMENT_METHODS) throw bad(`usedPaymentMethods must hold 1 to ${MAX_PAYMENT_METHODS} payment methods`, '/usedPaymentMethods');
  return methods.map((method, i) => {
    if (!isObject(method) || !isText(method.type, 30)) throw bad(`usedPaymentMethods/${i}.type must say how it was paid (PaymentType: CARD, CASH, …)`, `/usedPaymentMethods/${i}/type`);
    return isText(method.transactionId) ? { type: method.type, transactionId: method.transactionId } : { type: method.type };
  });
}

module.exports = { asksDirectBooking, answersDirectBooking, offersOfSpecifications, paymentMethodsOf, fareRefOf, centsOf, priceText, PRICE_CHANGE };
