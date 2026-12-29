// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * variants.js — answers that differ from the happy path (#611), so that the
 * WARNING and FAIL branches of the collection's validators run too.
 *
 * On a provider whose profile sets `variants`, a booking takes the variants
 * named by the last names of its passengers: "Simvariant-<name>", any case.
 * They hold for the life of the booking.
 *
 *   per-passenger           one fulfillment per passenger, and a refund
 *                           scoped by passenger or booking part is offered
 *   reordered               booked parts and passengers in the reverse order
 *   minimal                 optional members left out (bookingCode, summaries)
 *   main-passenger-only     a passenger other than the first cannot be
 *                           changed (400 BOOKING_PASSENGER_PROPERTY_NOT_MODIFIABLE)
 *   main-names-only         only the first passenger's names are kept: no
 *                           date of birth, no contact, nothing for the others
 *   ignores-place-preferences the place properties asked are not given (#766)
 *   gives-other-place       a named place is moved to the next free seat (#766)
 *   ignores-reference-place the seats near a reference place are in another coach (#766)
 *   refuses-bare-place-selection a placeSelection asking nothing (no places,
 *                           compartments, reference place or accommodations)
 *                           is refused with 400 (#793): send none instead
 *   one-fulfillment-per-refund-request a refund offer request naming more
 *                           than one fulfillment is refused with 501
 *                           VALUE_NOT_SUPPORTED (#883): ask one at a time
 *   booking-without-fulfillments GET /bookings/{id} answers "fulfillments": []
 *                           whatever was issued, as a real provider does
 *                           (#1045); POST /fulfillments, GET /fulfillments/{id}
 *                           and the refund still know them. OSDM does not
 *                           require Booking.fulfillments.
 *   booking-without-trip    POST /bookings and GET /bookings/{id} answer
 *                           without trips and without any trip coverage
 *                           (booked offers, parts, fulfillments), as some
 *                           real providers do (#1299); the stored booking
 *                           keeps them. OSDM requires none of them.
 *   booking-price-change    every admission is booked 1.00 dearer than
 *                           offered, provisionalPrice with them, and the
 *                           answer of POST /bookings carries a problem
 *                           OFFER_PART_PRICE_CHANGE, as OSDM allows (osdm.io,
 *                           Processes, "Price changes when creating a
 *                           booking") (#1300)
 *   wrong-booking-price     provisionalPrice one cent off the sum of its parts
 *   wrong-fulfillment-status the fulfillments issued say AVAILABLE
 *   wrong-refund-amount     refundableAmount one cent off its breakdown
 *   wrong-exchange-amount   amountToBePaid one cent off its identity
 *   wrong-exchange-keeps-trip the exchange offers are for the booking's own
 *                           trip, whatever trip the request asks for (#959)
 *   wrong-through-tags-lost the booked offer of a trip sold with a
 *                           through-ticket tag does not say the tag it was
 *                           booked with (appliedThroughTicketTags) (#1643)
 *   fare-not-in-fulfillment the fare fulfilment leaves the last fare out of
 *                           its bookingParts (and, from 3.11, of its
 *                           billingReferences) (#906)
 *   fare-fulfillment-document the fare fulfilment carries a PDF ticket, which
 *                           OSDM gives a fare fulfilment none of (#906)
 *   fare-wrong-combining-fee the refund of a COMBINING fare takes the fee of
 *                           another of its windows than the one valid then (#907)
 *   fare-ignores-refund-fee the refund of a CLUSTERING fare ignores the
 *                           refundFee the client states, and applies the
 *                           fare's own conditions (#907)
 *   fare-reservation-product-mode a fare reservation (a bicycle place) is
 *                           booked without distributionMode, so in product
 *                           mode (#255)
 *
 * The six "wrong-" variants and the five "fare-" ones are deliberately wrong: each must make a check of
 * the collection fail. The offers of a trip from `variants.wrongOffersFrom`
 * are wrong too (minimalPrice one cent off), for the offer validators.
 */

const PREFIX = 'simvariant-';
const NAMES = new Set([
  'per-passenger', 'reordered', 'minimal', 'main-passenger-only', 'main-names-only', 'ignores-place-preferences', 'gives-other-place', 'ignores-reference-place', 'refuses-bare-place-selection', 'one-fulfillment-per-refund-request', 'booking-without-fulfillments', 'booking-without-trip', 'booking-price-change',
  'wrong-booking-price', 'wrong-fulfillment-status', 'wrong-refund-amount', 'wrong-exchange-amount', 'wrong-exchange-keeps-trip', 'wrong-through-tags-lost',
  'fare-not-in-fulfillment', 'fare-fulfillment-document', 'fare-wrong-combining-fee', 'fare-ignores-refund-fee', 'fare-reservation-product-mode',
]);

const VARIANTS = Symbol('variants');
// #1300: what booking-price-change adds to each admission (1.00 at scale 2).
const PRICE_CHANGE = 100;

/** The variants a booking request names, on a provider that has them. */
function variantsOf(specs, provider) {
  const found = new Set();
  if (!provider.variants) return found;
  for (const spec of Array.isArray(specs) ? specs : []) {
    const name = typeof spec?.detail?.lastName === 'string' ? spec.detail.lastName.toLowerCase() : '';
    if (name.startsWith(PREFIX) && NAMES.has(name.slice(PREFIX.length))) found.add(name.slice(PREFIX.length));
  }
  return found;
}

function keepVariants(booking, variants) {
  Object.defineProperty(booking, VARIANTS, { value: variants });
}

const has = (booking, name) => booking[VARIANTS]?.has(name) === true;

/** What a variant changes in a booking just made. */
function shapeNewBooking(booking) {
  if (has(booking, 'reordered')) {
    for (const bookedOffer of booking.bookedOffers) bookedOffer.admissions.reverse();
    booking.passengers.reverse();
  }
  if (has(booking, 'minimal')) {
    delete booking.bookingCode;
    for (const bookedOffer of booking.bookedOffers) {
      delete bookedOffer.summary;
      for (const part of [...bookedOffer.admissions, ...(bookedOffer.reservations || [])]) delete part.summary;
    }
  }
  if (has(booking, 'wrong-booking-price')) booking.provisionalPrice.amount += 1;
  if (has(booking, 'wrong-through-tags-lost')) for (const bookedOffer of booking.bookedOffers) delete bookedOffer.appliedThroughTicketTags;
  if (has(booking, 'booking-price-change')) changePrices(booking);
  shapePassengers(booking);
}

/**
 * #1300 (booking-price-change): a price changed at pre-booking. The part's
 * price is replaced, never changed in place: it is the offer's own object.
 */
function changePrices(booking) {
  let added = 0;
  for (const bookedOffer of booking.bookedOffers) {
    for (const part of bookedOffer.admissions) {
      part.price = { ...part.price, amount: part.price.amount + PRICE_CHANGE };
      added += PRICE_CHANGE;
    }
  }
  booking.provisionalPrice = { ...booking.provisionalPrice, amount: booking.provisionalPrice.amount + added };
}

/**
 * Some providers keep only the main passenger's first name and last name, and no date of
 * birth (main-names-only): what else a booking or an update gives is dropped.
 */
function shapePassengers(booking) {
  if (!has(booking, 'main-names-only')) return;
  booking.passengers.forEach((passenger, index) => {
    delete passenger.dateOfBirth;
    const { firstName, lastName } = passenger.detail || {};
    if (index === 0 && (firstName || lastName)) passenger.detail = { firstName, lastName };
    else delete passenger.detail;
  });
}

/** Some providers let only the main passenger be changed (main-passenger-only). */
const mayChangePassenger = (booking, passengerId) =>
  !has(booking, 'main-passenger-only') || booking.passengers[0]?.id === passengerId;

/** One group of parts per passenger, for the per-passenger variant. */
function groupsByPassenger(parts) {
  const groups = new Map();
  for (const part of parts) {
    const key = (part.passengerIds || []).join('+');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(part);
  }
  return [...groups.values()];
}

/** The fulfillments a variant changes once issued. */
function shapeIssuedFulfillments(booking) {
  if (has(booking, 'wrong-fulfillment-status')) {
    for (const fulfillment of booking.fulfillments) fulfillment.status = 'AVAILABLE';
  }
}

// The members that say which trip a holder covers.
const COVERAGE = ['tripCoverage', 'inboundTripCoverage'];
const PART_LISTS = ['admissions', 'reservations', 'ancillaries', 'fees', 'fares'];

function withoutCoverage(holder) {
  const copy = { ...holder };
  for (const key of COVERAGE) delete copy[key];
  return copy;
}

/**
 * The booking as an answer gives it (#1299): for booking-without-trip, a copy
 * without trips and without any trip coverage. The stored booking is not
 * changed.
 */
function bookingAsAnswered(booking) {
  if (!has(booking, 'booking-without-trip')) return booking;
  const copy = { ...booking };
  delete copy.trips;
  copy.bookedOffers = (booking.bookedOffers || []).map((bookedOffer) => {
    const offer = withoutCoverage(bookedOffer);
    for (const key of PART_LISTS) if (Array.isArray(bookedOffer[key])) offer[key] = bookedOffer[key].map(withoutCoverage);
    return offer;
  });
  if (Array.isArray(booking.fulfillments)) copy.fulfillments = booking.fulfillments.map(withoutCoverage);
  return copy;
}

/**
 * The problems the answer of POST /bookings carries (#1300): for
 * booking-price-change, OFFER_PART_PRICE_CHANGE (osdm.io, Errors & Problems:
 * "A request to confirm an offer results in bookedofferparts with a price
 * change"). An object to spread into the answer.
 */
function bookingProblems(booking) {
  if (!has(booking, 'booking-price-change')) return {};
  const changed = booking.bookedOffers.reduce((n, bookedOffer) => n + bookedOffer.admissions.length, 0);
  return { problems: [{
    // The URN form of OSDM's examples (osdm.io, Errors & Problems).
    code: 'urn:uic:problem:OFFER_PART_PRICE_CHANGE',
    title: 'Price change',
    detail: `The price of ${changed} booked offer part(s) changed at pre-booking.`,
  }] };
}

/**
 * The booking as GET /bookings/{id} gives it: for booking-without-fulfillments,
 * a copy listing no fulfilment; for booking-without-trip (#1299), one without
 * its trips. The stored booking is not changed.
 */
function bookingAsRead(booking) {
  const answered = bookingAsAnswered(booking);
  return has(booking, 'booking-without-fulfillments') ? { ...answered, fulfillments: [] } : answered;
}

/**
 * The ids of the parts a refund specification names, within one fulfillment
 * (`heldIds`, the parts it holds), or null when it names none.
 */
function scopedPartIds(booking, heldIds, spec, parts) {
  const held = new Set(heldIds);
  const byPart = Array.isArray(spec?.bookingPartIds) ? spec.bookingPartIds.filter((id) => typeof id === 'string') : [];
  const byPassenger = Array.isArray(spec?.passengerIds) ? spec.passengerIds.filter((id) => typeof id === 'string') : [];
  if (byPart.length === 0 && byPassenger.length === 0) return null;
  return parts
    .filter((p) => held.has(p.id))
    .filter((p) => byPart.length === 0 || byPart.includes(p.id))
    .filter((p) => byPassenger.length === 0 || (p.passengerIds || []).some((id) => byPassenger.includes(id)))
    .map((p) => p.id);
}

module.exports = {
  variantsOf, keepVariants, has, shapeNewBooking, shapePassengers, mayChangePassenger, groupsByPassenger, shapeIssuedFulfillments, scopedPartIds, bookingAsRead, bookingAsAnswered, bookingProblems,
};
