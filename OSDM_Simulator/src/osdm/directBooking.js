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
 * price the retailer computed). Each names:
 * - `productId`: a product of GET /products, so its travel class too;
 * - `tripSpecification` (a product on a trip) or `nonTripSearchCriteria` (a
 *   product sold without a trip), as POST /offers takes them;
 * - `passengerRefs`: externalRefs of the request's passengerSpecifications;
 * - `price`: what the retailer computed for those passengers;
 * - `catalogueVersion`: the version of the catalogue it computed it from.
 *
 * The provider makes the offer itself, as POST /offers would, checks the
 * specification against it and books it: the rest of the sale (confirmation,
 * refund, exchange) is that of an offer asked first. Only the products the
 * profile lists (`directBooking.products`: fixed price, no quota, no yield)
 * may be sold so; anything that does not match is refused with a Problem
 * naming what applies (the price, the catalogue version).
 */

const { HttpError } = require('../http');

const MAX_SPECIFICATIONS = 4;
const MAX_TEXT = 120;

const isText = (v, max = MAX_TEXT) => typeof v === 'string' && v.length > 0 && v.length <= max;
const bad = (detail, pointer) => new HttpError(400, 'VALIDATION_ERROR', 'The request is not valid', detail, {}, pointer ? { pointers: [{ requestPointer: pointer }] } : {});
const refused = (code, title, detail, pointer) => new HttpError(400, code, title, detail, {}, { pointers: [{ requestPointer: pointer }] });

/** True when the request asks a direct booking (it holds offerSpecifications). */
const asksDirectBooking = (body) => body?.offerSpecifications !== undefined && body?.offerSpecifications !== null;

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
  const forms = ['tripSpecification', 'nonTripSearchCriteria'].filter((m) => spec[m] !== undefined && spec[m] !== null);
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
  return remembered.find(({ offer }) => offer.admissionOfferParts.length > 0
    && offer.admissionOfferParts.every((part) => part.summaryProductId === product.id)
    && sortedText(offer.passengerRefs) === refs);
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
  const specsByRef = new Map(passengerSpecs.filter((s) => isText(s?.externalRef)).map((s) => [s.externalRef, s]));
  const products = productsOf(provider);
  const nonTripCodes = new Set((provider.nonTrip?.products || []).map((p) => p.code));
  const current = provider.directBooking.catalogueVersion;
  const selections = [];
  const remembered = [];
  const trips = [];
  specs.forEach((spec, i) => {
    const where = `offerSpecifications/${i}`;
    if (!spec || typeof spec !== 'object' || Array.isArray(spec)) throw bad(`${where} must be an object`, `/${where}`);
    // The catalogue first: an outdated one makes every other value suspect.
    if (!isText(spec.catalogueVersion, 40)) throw bad(`${where}.catalogueVersion must name the catalogue the price comes from`, `/${where}/catalogueVersion`);
    if (spec.catalogueVersion !== current) {
      throw refused('CATALOGUE_VERSION_OUTDATED', 'Catalogue version outdated',
        `${where}.catalogueVersion: "${spec.catalogueVersion}" is not the current catalogue: "${current}". Read the products and prices again.`, `/${where}/catalogueVersion`);
    }
    const asked = centsOf(spec.price);
    if (asked === null) throw bad(`${where}.price must be a Price (amount, currency, scale)`, `/${where}/price`);
    const product = productOf(spec, provider, products, where);
    const passengers = passengersOf(spec, specsByRef, where);
    const request = offerRequestOf(spec, product, passengers, nonTripCodes, where);
    const made = buildOfferCollection(request, provider, nowMs, known);
    const entry = offerOfProduct(made.remembered, product, passengers);
    if (!entry) {
      const said = (made.response.problems || []).map((p) => p.detail || p.title).filter(Boolean);
      throw refused('DIRECT_BOOKING_NOT_OFFERED', 'Product not offered',
        [`${product.summary} (${product.id}) is not sold for what ${where} names.`, ...said].join(' '), `/${where}`);
    }
    const price = entry.offer.offerSummary.minimalPrice;
    if (price.currency !== spec.price.currency || price.amount !== asked) {
      throw refused('PRICE_NOT_APPLICABLE', 'Price not applicable',
        `The price of ${product.summary} (${product.id}) for ${passengers.length} passenger(s) is ${priceText(price)}, not ${priceText(spec.price)}.`, `/${where}/price`);
    }
    remembered.push(entry);
    trips.push(...entry.trips);
    selections.push({ offerId: entry.offer.offerId, passengerRefs: passengers.map((p) => p.externalRef) });
  });
  return { selections, remembered, trips };
}

module.exports = { asksDirectBooking, answersDirectBooking, offersOfSpecifications, centsOf, priceText };
