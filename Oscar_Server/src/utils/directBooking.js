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
 * The Test Framework declares it in `directBooking`: the forms the provider
 * takes, `TRIP` (a product for a trip, named by a trip specification) and
 * `NON_TRIP` (a product sold without a trip). Being a proposal, it is declared
 * only when listed: absent or empty is none.
 */

const DIRECT_BOOKING_FORMS = Object.freeze(['TRIP', 'NON_TRIP']);
const DIRECT_BOOKING_TEXT = Object.freeze({ TRIP: 'for a trip', NON_TRIP: 'without a trip' });
const PROBES = Object.freeze(['price', 'catalogueVersion']);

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

/**
 * The direct booking a scenario asks: { productId, price, catalogueVersion },
 * or null when its `directBooking` is absent or not complete (Test Config
 * keeps a block being typed). The collection's directBookingOf()
 * (library-bruno/directBooking.js) reads it the same way, pinned by a test:
 * change both or neither.
 */
function directBookingOf(value) {
  if (!isObj(value) || !isText(value.productId, 120) || !isText(value.catalogueVersion, 40) || centsOf(value.price) === null) return null;
  const price = { amount: value.price.amount, currency: value.price.currency, scale: Number.isInteger(value.price.scale) ? value.price.scale : 2 };
  return { productId: value.productId.trim(), price, catalogueVersion: value.catalogueVersion.trim() };
}

/** True when the scenario books directly (#1524). */
const isDirectBooking = (scenario) => isObj(scenario) && directBookingOf(scenario.directBooking) !== null;

/** The form of a scenario's direct booking, from its trip: NON_TRIP or TRIP; null when it books an offer. */
function directBookingFormOf(scenario, datafile) {
  if (!isDirectBooking(scenario)) return null;
  const trips = Array.isArray(datafile?.tripRequirements) ? datafile.tripRequirements : [];
  const trip = trips.find((t) => isObj(t) && t.id === scenario.tripRequirementId);
  return trip?.tripType === 'NON_TRIP' ? 'NON_TRIP' : 'TRIP';
}

/** What a direct booking probe makes wrong on purpose, or null. */
const directBookingProbeOf = (scenario) => (isObj(scenario) && PROBES.includes(scenario.directBookingExpectRejection) ? scenario.directBookingExpectRejection : null);

/** The framework's `directBooking:<FORM>` warning for a scenario, or none. */
function undeclaredDirectBooking(scenario, framework, datafile) {
  const form = directBookingFormOf(scenario, datafile);
  return form && !directBookingDeclared(framework, form) ? [`directBooking:${form}`] : [];
}

/**
 * What a framework writer refuses (400): a value that is not a list, or a
 * list naming a form twice or one that is not TRIP / NON_TRIP. Absent passes.
 */
function directBookingProblem(value) {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value)) return 'directBooking must be a list of forms (TRIP, NON_TRIP).';
  const unknown = value.filter((f) => !DIRECT_BOOKING_FORMS.includes(f));
  if (unknown.length > 0) return `directBooking: ${unknown.map(String).join(', ')} is not a form of direct booking (TRIP, NON_TRIP).`;
  if (new Set(value).size !== value.length) return 'directBooking names a form twice.';
  return null;
}

module.exports = {
  DIRECT_BOOKING_FORMS, DIRECT_BOOKING_TEXT,
  declaredDirectBookingForms, directBookingDeclared, directBookingOf, isDirectBooking, directBookingFormOf, directBookingProbeOf,
  undeclaredDirectBooking, directBookingProblem,
};
