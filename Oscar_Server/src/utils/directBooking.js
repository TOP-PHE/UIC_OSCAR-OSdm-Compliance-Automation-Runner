// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * directBooking.js — a booking made without an offer asked first (#1524).
 * Pure.
 *
 * The OSDM proposal UnionInternationalCheminsdeFer/OSDM#1621 ("Direct
 * Booking"), in no OSDM version yet: for a product of fixed price with no
 * quota and no yield, the retailer computes the offer from the provider's
 * catalogue and sends it with POST /bookings (`offerSpecifications`). A
 * scenario asks it with its `directBooking` { productId, price,
 * catalogueVersion }; the collection's `directBooking.js` builds and checks it.
 *
 * #1528: the same envelope for fares, `directBooking.fares` [{ fareRef,
 * price, catalogueVersion }] instead of a product (one per passenger), and
 * Flow 1, a sale already paid elsewhere (`directBooking.usedPaymentMethods`),
 * booked and issued in one call.
 *
 * #1636 (the OSDM architects' review): a price is optional, but for a sale
 * already paid; a fare names its own fare delivery (else the scenario's
 * `catalogueVersion`), and a booking of fares has no price of its own.
 *
 * The Test Framework declares it in `directBooking`: the forms the provider
 * takes, `TRIP` (a product for a trip, named by a trip specification),
 * `NON_TRIP` (a product sold without a trip), `FARE` (fares for a trip) and
 * `SOLD` (a sale already paid, with any of the others). Being a proposal, it
 * is declared only when listed: absent or empty is none.
 */

const DIRECT_BOOKING_FORMS = Object.freeze(['TRIP', 'NON_TRIP', 'FARE', 'SOLD']);
const DIRECT_BOOKING_TEXT = Object.freeze({ TRIP: 'for a trip', NON_TRIP: 'without a trip', FARE: 'of fares for a trip', SOLD: 'of a sale already paid (Flow 1)' });
// #1539: 'product', a product the provider does not sell for the places, zones or day named;
// #1636: 'fulfillmentOption', a fulfilment option the product does not have.
const PROBES = Object.freeze(['price', 'catalogueVersion', 'product', 'fulfillmentOption']);

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The forms a framework declares, in DIRECT_BOOKING_FORMS order: none when it lists none. */
function declaredDirectBookingForms(framework) {
  const raw = framework?.directBooking;
  return Array.isArray(raw) ? DIRECT_BOOKING_FORMS.filter((f) => raw.includes(f)) : [];
}

/** True when the framework declares this form. */
const directBookingDeclared = (framework, form) => declaredDirectBookingForms(framework).includes(form);

const isText = (v, max) => typeof v === 'string' && v.trim() !== '' && v.length <= max;

// The amount of a Price in cents (scale 2), or null when it is not one.
function centsOf(price) {
  if (!isObj(price) || !Number.isInteger(price.amount) || price.amount < 0) return null;
  if (typeof price.currency !== 'string' || !/^[A-Z]{3}$/.test(price.currency)) return null;
  const scale = price.scale === undefined || price.scale === null ? 2 : price.scale;
  if (!Number.isInteger(scale) || scale < 0 || scale > 4) return null;
  const cents = scale >= 2 ? price.amount / 10 ** (scale - 2) : price.amount * 10 ** (2 - scale);
  return Number.isInteger(cents) ? cents : null;
}

const MAX_FARES = 9;
const MAX_PAYMENT_METHODS = 4;
const priceOf = (p) => ({ amount: p.amount, currency: p.currency, scale: Number.isInteger(p.scale) ? p.scale : 2 });
const isSet = (v) => v !== undefined && v !== null && v !== '';

// A price given as it is kept: undefined when none is given, null when it does not read.
function givenPrice(value) {
  if (!isSet(value)) return undefined;
  return centsOf(value) === null ? null : priceOf(value);
}

// #1528, #1636: one fare, { fareRef, catalogueVersion, price? }, its delivery its own or the scenario's; null when it does not read.
function fareOf(f, delivery) {
  if (!isObj(f) || !isText(f.fareRef, 120)) return null;
  const version = isSet(f.catalogueVersion) ? f.catalogueVersion : delivery;
  const price = givenPrice(f.price);
  if (!isText(version, 40) || price === null) return null;
  return { fareRef: f.fareRef.trim(), catalogueVersion: version.trim(), ...(price ? { price } : {}) };
}

// The fares, one per passenger, or null.
function faresOf(value, delivery) {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_FARES) return null;
  const fares = value.map((f) => fareOf(f, delivery));
  return fares.includes(null) ? null : fares;
}

// #1528, Flow 1: [{ type, transactionId? }]; undefined when none is named, null when it does not read.
function paymentMethodsOf(value) {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_PAYMENT_METHODS) return null;
  const methods = value.map((m) => {
    if (!isObj(m) || !isText(m.type, 30)) return null;
    if (isSet(m.transactionId) && !isText(m.transactionId, 60)) return null;
    return isSet(m.transactionId) ? { type: m.type.trim(), transactionId: m.transactionId.trim() } : { type: m.type.trim() };
  });
  return methods.includes(null) ? null : methods;
}

// The product or the fares; null when neither reads. #1636: a product's
// price is optional, a fare form has no price of its own.
function soldOf(v) {
  if (isSet(v.productId) === isSet(v.fares)) return null;
  if (isSet(v.productId)) {
    const price = givenPrice(v.price);
    if (!isText(v.productId, 120) || !isText(v.catalogueVersion, 40) || price === null) return null;
    return { productId: v.productId.trim(), catalogueVersion: v.catalogueVersion.trim(), ...(price ? { price } : {}) };
  }
  if (isSet(v.price)) return null;
  if (isSet(v.catalogueVersion) && !isText(v.catalogueVersion, 40)) return null;
  const fares = faresOf(v.fares, v.catalogueVersion);
  return fares ? { fares } : null;
}

// What a sale names a price for: the product, or each fare.
const pricesNamed = (sold) => (sold.fares ? sold.fares.map((f) => f.price) : [sold.price]);

/**
 * The direct booking a scenario asks: { productId, catalogueVersion, price? }
 * or (#1528) { fares: [{ fareRef, catalogueVersion, price? }] }, with
 * `usedPaymentMethods` when it is already paid (then every price is given);
 * null when its `directBooking` is absent or not complete (Test Config keeps
 * a block being typed). The collection's directBookingOf()
 * (library-bruno/directBooking.js) reads it the same way, pinned by a test:
 * change both or neither.
 */
function directBookingOf(value) {
  if (!isObj(value)) return null;
  const sold = soldOf(value);
  const methods = paymentMethodsOf(value.usedPaymentMethods);
  if (!sold || methods === null) return null;
  if (methods && pricesNamed(sold).some((p) => !p)) return null;
  return { ...sold, ...(methods ? { usedPaymentMethods: methods } : {}) };
}

/** True when the scenario books directly (#1524). */
const isDirectBooking = (scenario) => isObj(scenario) && directBookingOf(scenario.directBooking) !== null;

/**
 * The form of a scenario's direct booking: FARE for fares (#1528), else from
 * its trip, NON_TRIP or TRIP; null when it books an offer. SOLD is not a form
 * of its own here: directBookingFormsOf() adds it.
 */
function directBookingFormOf(scenario, datafile) {
  if (!isDirectBooking(scenario)) return null;
  if (directBookingOf(scenario.directBooking).fares) return 'FARE';
  const trips = Array.isArray(datafile?.tripRequirements) ? datafile.tripRequirements : [];
  const trip = trips.find((t) => isObj(t) && t.id === scenario.tripRequirementId);
  return trip?.tripType === 'NON_TRIP' ? 'NON_TRIP' : 'TRIP';
}

/** Every form a scenario's direct booking needs declared: its form, and SOLD when it is already paid (#1528). */
function directBookingFormsOf(scenario, datafile) {
  const form = directBookingFormOf(scenario, datafile);
  if (!form) return [];
  return directBookingOf(scenario.directBooking).usedPaymentMethods ? [form, 'SOLD'] : [form];
}

/** What a direct booking probe makes wrong on purpose, or null. */
const directBookingProbeOf = (scenario) => (isObj(scenario) && PROBES.includes(scenario.directBookingExpectRejection) ? scenario.directBookingExpectRejection : null);

/** The framework's `directBooking:<FORM>` warnings for a scenario, one per form not declared. */
function undeclaredDirectBooking(scenario, framework, datafile) {
  return directBookingFormsOf(scenario, datafile).filter((form) => !directBookingDeclared(framework, form)).map((form) => `directBooking:${form}`);
}

/**
 * What a framework writer refuses (400): a value that is not a list, or a
 * list naming a form twice or one that is not one of DIRECT_BOOKING_FORMS. Absent passes.
 */
function directBookingProblem(value) {
  if (value === undefined || value === null) return null;
  const forms = DIRECT_BOOKING_FORMS.join(', ');
  if (!Array.isArray(value)) return `directBooking must be a list of forms (${forms}).`;
  const unknown = value.filter((f) => !DIRECT_BOOKING_FORMS.includes(f));
  if (unknown.length > 0) return `directBooking: ${unknown.map(String).join(', ')} is not a form of direct booking (${forms}).`;
  if (new Set(value).size !== value.length) return 'directBooking names a form twice.';
  return null;
}

module.exports = {
  DIRECT_BOOKING_FORMS, DIRECT_BOOKING_TEXT,
  declaredDirectBookingForms, directBookingDeclared, directBookingOf, isDirectBooking, directBookingFormOf, directBookingFormsOf, directBookingProbeOf,
  undeclaredDirectBooking, directBookingProblem,
};
