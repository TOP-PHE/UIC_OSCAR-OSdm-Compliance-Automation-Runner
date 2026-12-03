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
 * price the retailer computed). Each names either a product or fares (#1528):
 * - `productId`: a product of GET /products, so its travel class too, with
 *   `tripSpecification` (a product on a trip) or `nonTripSearchCriteria` (a
 *   product sold without a trip), as POST /offers takes them;
 * - or `fareSpecifications` [{ fareRef, section, passengerRefs, price }]:
 *   fares of the provider's fare delivery, each for one passenger on one
 *   section of the trip, which `tripSpecification` names (it gives the day of
 *   travel), as POST /offers takes a fare request (`requestedSections`);
 * - `passengerRefs`: externalRefs of the request's passengerSpecifications;
 * - `price`: what the retailer computed for those passengers (for fares, the
 *   sum of their prices);
 * - `catalogueVersion`: the version of the catalogue it computed it from (for
 *   fares, the fare delivery's id).
 *
 * The provider makes the offer itself, as POST /offers would, checks the
 * specification against it and books it: the rest of the sale (confirmation,
 * refund, exchange) is that of an offer asked first. Only the products the
 * profile lists (`directBooking.products`: fixed price, no quota, no yield),
 * and fares when it names its fare delivery (`directBooking.fareDeliveryId`),
 * may be sold so; anything that does not match is refused with a Problem
 * naming what applies (the price, the catalogue version, the fares sold).
 *
 * #1528, Flow 1 of the proposal: a booking the retailer has already sold
 * names how it was paid (`usedPaymentMethods`, OSDM's PaymentMethod, as
 * PATCH /bookings/{id} takes it). It is then created confirmed and issued in
 * the same call (app.js); without it, Flow 2: a pre-booking, confirmed on
 * payment.
 */

const { HttpError } = require('../http');

const MAX_SPECIFICATIONS = 4;
const MAX_FARES = 9;
const MAX_PAYMENT_METHODS = 4;
const MAX_TEXT = 120;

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

// The passengers a specification names, as POST /offers takes them.
function passengersOf(spec, specsByRef, where) {
  const refs = spec.passengerRefs;
  if (!Array.isArray(refs) || refs.length === 0 || !refs.every((r) => isText(r))) throw bad(`${where}.passengerRefs must name the passengers`, `/${where}/passengerRefs`);
  if (new Set(refs).size !== refs.length) throw bad(`${where}.passengerRefs names a passenger twice`, `/${where}/passengerRefs`);
  return refs.map((ref) => {
    const passenger = specsByRef.get(ref);
    if (!passenger) throw bad(`${where}.passengerRefs: "${ref}" is not the externalRef of a passengerSpecification`, `/${where}/passengerRefs`);
    const out = { externalRef: ref, type: isText(passenger.type, 30) ? passenger.type : 'PERSON' };
    if (typeof passenger.dateOfBirth === 'string') out.dateOfBirth = passenger.dateOfBirth;
    if (Array.isArray(passenger.cards)) out.cards = passenger.cards;
    return out;
  });
}

// #1528: what a specification describes, a product or fares (never both).
function formOf(spec, where) {
  const product = isSet(spec.productId);
  if (product === isSet(spec.fareSpecifications)) throw bad(`${where} must name either a product (productId) or fares (fareSpecifications)`, `/${where}`);
  return product ? 'product' : 'fares';
}

// The catalogue first: an outdated one makes every other value suspect. For
// fares, the catalogue is the fare delivery.
function checkCatalogue(spec, form, provider, where) {
  if (!isText(spec.catalogueVersion, 40)) throw bad(`${where}.catalogueVersion must name the catalogue the price comes from`, `/${where}/catalogueVersion`);
  const fares = form === 'fares';
  if (fares && !provider.directBooking.fareDeliveryId) {
    throw refused('DIRECT_BOOKING_NOT_ALLOWED', 'Fares not sold directly',
      `${where}: this provider sells no fare without an offer asked first: ask POST /offers for them.`, `/${where}/fareSpecifications`);
  }
  const current = fares ? provider.directBooking.fareDeliveryId : provider.directBooking.catalogueVersion;
  if (spec.catalogueVersion !== current) {
    const what = fares ? 'fare delivery' : 'catalogue';
    const again = fares ? 'the fares' : 'the products and prices';
    throw refused('CATALOGUE_VERSION_OUTDATED', 'Catalogue version outdated',
      `${where}.catalogueVersion: "${spec.catalogueVersion}" is not the current ${what}: "${current}". Read ${again} again.`, `/${where}/catalogueVersion`);
  }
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

// The offer request that makes the offer of a specification.
function offerRequestOf(spec, product, passengers, nonTripCodes, where) {
  const forms = ['tripSpecification', 'nonTripSearchCriteria'].filter((m) => isSet(spec[m]));
  if (forms.length !== 1) throw bad(`${where} must hold either tripSpecification or nonTripSearchCriteria`, `/${where}`);
  const nonTrip = forms[0] === 'nonTripSearchCriteria';
  if (nonTrip !== nonTripCodes.has(product.code)) {
    throw bad(`${where}: ${product.code} is sold ${nonTripCodes.has(product.code) ? 'without a trip (nonTripSearchCriteria)' : 'for a trip (tripSpecification)'}`, `/${where}/${forms[0]}`);
  }
  const criteria = { currency: spec.price.currency, travelClasses: [product.travelClass] };
  const request = { anonymousPassengerSpecifications: passengers, offerSearchCriteria: criteria };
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
  const product = productOf(spec, ctx.provider, ctx.products, where);
  const passengers = passengersOf(spec, ctx.specsByRef, where);
  const request = offerRequestOf(spec, product, passengers, ctx.nonTripCodes, where);
  const made = ctx.buildOfferCollection(request, ctx.provider, ctx.nowMs, ctx.known);
  const entry = offerOfProduct(made.remembered, product, passengers);
  if (!entry) {
    // The urban network (network.js) says why one of its products is not sold.
    const why = made.notOffered?.[product.code];
    const said = why ? [why] : (made.response.problems || []).map((p) => p.detail || p.title).filter(Boolean);
    throw refused('DIRECT_BOOKING_NOT_OFFERED', 'Product not offered',
      [`${product.summary} (${product.id}) is not sold for what ${where} names.`, ...said].join(' '), `/${where}`);
  }
  const price = entry.offer.offerSummary.minimalPrice;
  if (price.currency !== spec.price.currency || price.amount !== centsOf(spec.price)) {
    throw refused('PRICE_NOT_APPLICABLE', 'Price not applicable',
      `The price of ${product.summary} (${product.id}) for ${passengers.length} passenger(s) is ${priceText(price)}, not ${priceText(spec.price)}.`, `/${where}/price`);
  }
  return { entry, passengers };
}

// ── fares (#1528) ───────────────────────────────────────────────────────────

const isStopPlace = (place) => isObject(place) && isText(place.stopPlaceRef);
const stopPlace = (place) => ({ objectType: 'StopPlaceRef', stopPlaceRef: place.stopPlaceRef });
const sectionKey = (section) => `${section.startPlace.stopPlaceRef}|${section.endPlace.stopPlaceRef}`;

// One fare described: its reference, section, passenger and price.
function fareSpecificationOf(fare, refs, at) {
  if (!isObject(fare)) throw bad(`${at} must be an object`, `/${at}`);
  if (!isText(fare.fareRef)) throw bad(`${at}.fareRef must name a fare of the fare delivery`, `/${at}/fareRef`);
  const section = fare.section;
  if (!isObject(section) || !isStopPlace(section.startPlace) || !isStopPlace(section.endPlace)) {
    throw bad(`${at}.section must name its startPlace and endPlace (StopPlaceRef)`, `/${at}/section`);
  }
  const passengerRefs = fare.passengerRefs;
  if (!Array.isArray(passengerRefs) || passengerRefs.length !== 1 || !isText(passengerRefs[0])) {
    throw bad(`${at}.passengerRefs must name one passenger: this provider prices a fare per passenger`, `/${at}/passengerRefs`);
  }
  if (!refs.has(passengerRefs[0])) throw bad(`${at}.passengerRefs: "${passengerRefs[0]}" is not a passenger of this specification`, `/${at}/passengerRefs`);
  const cents = centsOf(fare.price);
  if (cents === null) throw bad(`${at}.price must be a Price (amount, currency, scale)`, `/${at}/price`);
  return { at, fareRef: fare.fareRef, section: { startPlace: stopPlace(section.startPlace), endPlace: stopPlace(section.endPlace) }, passengerRef: passengerRefs[0], price: fare.price, cents };
}

// The fares a specification describes: one per passenger, all on one section.
function fareSpecificationsOf(spec, passengers, where) {
  const fares = spec.fareSpecifications;
  if (!Array.isArray(fares) || fares.length === 0 || fares.length > MAX_FARES) throw bad(`${where}.fareSpecifications must hold 1 to ${MAX_FARES} fares`, `/${where}/fareSpecifications`);
  const refs = new Set(passengers.map((p) => p.externalRef));
  const described = fares.map((fare, j) => fareSpecificationOf(fare, refs, `${where}/fareSpecifications/${j}`));
  for (const ref of refs) {
    const count = described.filter((f) => f.passengerRef === ref).length;
    if (count !== 1) throw bad(`${where}.fareSpecifications must give each passenger one fare: "${ref}" has ${count}`, `/${where}/fareSpecifications`);
  }
  if (new Set(described.map((f) => sectionKey(f.section))).size !== 1) {
    throw bad(`${where}.fareSpecifications: this provider prices one section per offer specification; describe another section in another offer specification`, `/${where}/fareSpecifications`);
  }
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
      `${f.at}.fareRef: "${f.fareRef}" is not a fare of the current fare delivery for passenger ${f.passengerRef} on that section.`,
      refs.length ? `Fares for that passenger there: ${refs.join(', ')}.` : 'No fare is sold for that passenger there.',
      ...said,
    ].join(' '), `/${f.at}/fareRef`);
  }
}

// A specification of fares: the fare offer made as POST /offers would make
// it for that section, the one holding exactly the fares described, checked
// fare by fare, then in total.
function fareOffer(spec, ctx, where) {
  if (isSet(spec.nonTripSearchCriteria)) throw bad(`${where}: fares are sold for a trip: name it in tripSpecification`, `/${where}/nonTripSearchCriteria`);
  if (!isObject(spec.tripSpecification)) throw bad(`${where}.tripSpecification must name the trip the fares are for`, `/${where}/tripSpecification`);
  const passengers = passengersOf(spec, ctx.specsByRef, where);
  const described = fareSpecificationsOf(spec, passengers, where);
  const request = {
    anonymousPassengerSpecifications: passengers,
    tripSpecifications: [spec.tripSpecification],
    requestedSections: [described[0].section],
    offerSearchCriteria: { requestedOfferParts: ['FARE_ADMISSION'], travelClasses: ['FIRST', 'SECOND'] },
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
    const price = fareFor(entry.offer, f).prices[0];
    if (price.currency !== f.price.currency || price.amount !== f.cents) {
      throw refused('PRICE_NOT_APPLICABLE', 'Price not applicable',
        `The price of fare ${f.fareRef} for passenger ${f.passengerRef} is ${priceText(price)}, not ${priceText(f.price)}.`, `/${f.at}/price`);
    }
  }
  const currency = entry.offer.fares[0].prices[0].currency;
  const total = { amount: entry.offer.fares.reduce((sum, fare) => sum + fare.prices[0].amount, 0), currency, scale: 2 };
  if (spec.price.currency !== currency || centsOf(spec.price) !== total.amount) {
    throw refused('PRICE_NOT_APPLICABLE', 'Price not applicable',
      `The fares of ${where} add up to ${priceText(total)}, not ${priceText(spec.price)}.`, `/${where}/price`);
  }
  return { entry, passengers };
}

/**
 * The offers of a direct booking: for each specification, the offer made,
 * checked and remembered as if POST /offers had given it, and the selection
 * that books it. `buildOfferCollection` and `productsOf` are offers.js's.
 */
function offersOfSpecifications(body, provider, nowMs, { buildOfferCollection, productsOf, known }) {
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
    const form = formOf(spec, where);
    checkCatalogue(spec, form, provider, where);
    if (centsOf(spec.price) === null) throw bad(`${where}.price must be a Price (amount, currency, scale)`, `/${where}/price`);
    const { entry, passengers } = form === 'fares' ? fareOffer(spec, ctx, where) : productOffer(spec, ctx, where);
    remembered.push(entry);
    trips.push(...entry.trips);
    selections.push({ offerId: entry.offer.offerId, passengerRefs: passengers.map((p) => p.externalRef) });
  });
  return { selections, remembered, trips };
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

module.exports = { asksDirectBooking, answersDirectBooking, offersOfSpecifications, paymentMethodsOf, fareRefOf, centsOf, priceText };
