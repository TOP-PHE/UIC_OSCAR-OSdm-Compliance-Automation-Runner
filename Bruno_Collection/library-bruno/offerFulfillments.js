/*
Copyright UIC, Union Internationale des Chemins de fer
Licensed under the Apache License, Version 2.0 (the "License");
http://www.apache.org/licenses/LICENSE-2.0
*/

'use strict';

/**
 * offerFulfillments.js — the fulfilments a refund offer or an exchange offer
 * lists (#221).
 *
 * OSDM requires `fulfillments` of a RefundOffer ("fulfillments to be refunded
 * or replaced") and of an ExchangeOffer, at least one, each a Fulfillment.
 * They are looked at where such an offer is read: refund 10, 11 and 13,
 * exchange 10, 11 and 12. What is found is sorted by what it rests on, and
 * every line a run writes says which, so that a person can judge it:
 *
 *   a failed check — what OSDM requires of every Fulfillment (id, status,
 *                    bookingRef, createdOn: `Fulfillment.required`, the same
 *                    from OSDM 3.5 to 3.12); a status outside OSDM's closed
 *                    FulfillmentStatus list; a fulfilment naming a booking
 *                    part the booking does not hold, where the answer
 *                    contradicts the booking;
 *   a WARNING line — what OSDM leaves open or does not state: a fulfilment of
 *                    another booking, a status other than the one OSCAR
 *                    expects at the step, no booking part named, a
 *                    `createdOn` that does not read as a date or lies after
 *                    OSCAR's clock.
 *
 * One check per rule and offer, never one per fulfilment. A defect is said
 * once: a status that is not text is the required members' finding and not
 * the status list's; the parts of a fulfilment of another booking are not
 * compared. A fulfilment of a fare sale may name no part (OSDM#1699): nothing
 * is said of it. The documents of those fulfilments are not looked at here
 * (neither offer has `fulfillmentDocuments` in OSDM): they are looked at where
 * the booking is read. Nothing is kept: the fulfilment ids the next request
 * names are not touched.
 *
 * The pure part has no Bruno globals; the glue at the bottom has.
 */

const { OSDM_FULFILLMENT_STATUSES } = require('./osdmEnums.js');
const { CLOCK_TOLERANCE_MS } = require('./clockTolerance.js');
// #1626: 'now' on the provider's clock, as measured on its answers.
const { providerNowMs } = require('./providerClock.js');

/** `Fulfillment.required`, the same from OSDM 3.5 to 3.12. */
const REQUIRED_MEMBERS = ['id', 'status', 'bookingRef', 'createdOn'];

/** The kinds of parts an offer brings, which a fulfilment of that offer may name. */
const OFFER_PART_LISTS = ['admissionOfferParts', 'reservationOfferParts', 'ancillaryOfferParts', 'fees', 'fares'];

/** How many fulfilments one line names before it counts the rest. */
const SHOWN = 5;
/** How much of a value of the answer one line quotes. */
const QUOTED = 60;

/** What each finding rests on: the words a run writes after what it saw. */
const WHY = {
  required: 'OSDM requires id, status, bookingRef and createdOn of every Fulfillment (the same from OSDM 3.5 to 3.12): a failure',
  status: `OSDM's FulfillmentStatus is a closed list (${OSDM_FULFILLMENT_STATUSES.join(', ')}): a failure`,
  parts: 'OSDM: a fulfilment\'s bookingParts are "all booking parts that contributed to this fulfillment", '
    + 'and these are neither parts of the booking as it was read nor parts its fulfilments named at the confirmation. '
    + 'The answer contradicts the booking: a failure',
  otherBooking: 'OSDM describes bookingRef as "the id of the booking the fulfillment is part of" and does not say that an offer '
    + 'lists fulfilments of its own booking only: a warning, for a person to read. Their booking parts are not compared',
  expected: 'OSDM states no status for the fulfilments an offer lists: a warning, for a person to read. '
    + 'The booking\'s own fulfilments are checked when the booking is read',
  noParts: 'OSDM leaves bookingParts optional ("If the fulfillment is made based on booking parts these references must be provided"): '
    + 'a warning, for a person to read. The booking\'s own fulfilments are held to it when the booking is read',
  unreadable: 'OSDM gives createdOn the format date-time: a warning here, as when the booking is read',
  future: 'OSDM states no rule, and the provider\'s clock is not OSCAR\'s: a warning, for a person to read',
};

const isText = (value) => typeof value === 'string' && value !== '';
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
function list(value) { return Array.isArray(value) ? value : []; }

/** A value of the answer as a line quotes it: text, cut to a length. */
function quoted(value) {
  const text = isText(value) ? value : String(value);
  return text.length > QUOTED ? `${text.slice(0, QUOTED)}…` : text;
}

/** How a line names a fulfilment: its place in the list and, when it has one, its id. */
function nameOf(fulfillment, index) {
  return isText(fulfillment?.id) ? `fulfilment[${index}] (${quoted(fulfillment.id)})` : `fulfilment[${index}]`;
}

/** The fulfilments a line names: the first ones, then how many more. */
function said(items) {
  const shown = items.slice(0, SHOWN).join('; ');
  return items.length > SHOWN ? `${shown}; and ${items.length - SHOWN} more` : shown;
}

/** The statuses a step expects, as a list: the steps give a list or one value. */
function expectedOf(expectedStatuses) {
  return (Array.isArray(expectedStatuses) ? expectedStatuses : [expectedStatuses]).filter(isText);
}

/** A fulfilment that says it is of another booking than this one. */
function ofOtherBooking(fulfillment, bookingId) {
  return isText(bookingId) && isText(fulfillment.bookingRef) && fulfillment.bookingRef !== bookingId;
}

// ── The failed checks ───────────────────────────────────────────────────────

/** What OSDM requires of every Fulfillment. */
function requiredItems(entries) {
  return entries.flatMap(({ fulfillment, name }) => {
    if (!isObject(fulfillment)) return [`${name} is not an object`];
    const lacking = REQUIRED_MEMBERS.filter((member) => !isText(fulfillment[member]));
    return lacking.length > 0 ? [`${name} has no ${lacking.join(', ')} (missing, empty or not text)`] : [];
  });
}

/** A status outside OSDM's list. A status that is not text is the required members' finding. */
function statusItems(entries) {
  return entries
    .filter(({ fulfillment }) => isText(fulfillment?.status) && !OSDM_FULFILLMENT_STATUSES.includes(fulfillment.status))
    .map(({ fulfillment, name }) => `${name} has status '${quoted(fulfillment.status)}'`);
}

/**
 * The booking parts a fulfilment names that the booking does not hold:
 * { compared, items }. Nothing is compared when no part of the booking is
 * known, and for a fulfilment of another booking.
 */
function partItems(entries, context) {
  const known = new Set(list(context.knownPartIds).filter(isText));
  const named = entries.filter(({ fulfillment }) => isObject(fulfillment)
    && !ofOtherBooking(fulfillment, context.bookingId) && list(fulfillment.bookingParts).length > 0);
  if (known.size === 0 || named.length === 0) return { compared: false, items: [] };
  const items = named.flatMap(({ fulfillment, name }) => {
    const unknown = list(fulfillment.bookingParts).filter((part) => !known.has(part?.id));
    return unknown.length > 0
      ? [`${name} names ${said(unknown.map((part) => (isText(part?.id) ? quoted(part.id) : 'a part without id')))}`]
      : [];
  });
  return { compared: true, items };
}

// ── The warnings ────────────────────────────────────────────────────────────

/** A fulfilment that says it is of another booking. */
function otherBookingItems(entries, context) {
  return entries
    .filter(({ fulfillment }) => isObject(fulfillment) && ofOtherBooking(fulfillment, context.bookingId))
    .map(({ fulfillment, name }) => `${name} is of booking ${quoted(fulfillment.bookingRef)}`);
}

/** A status of OSDM's list that is not one the step expects. */
function unexpectedItems(entries, expected) {
  if (expected.length === 0) return [];
  return entries
    .filter(({ fulfillment }) => OSDM_FULFILLMENT_STATUSES.includes(fulfillment?.status) && !expected.includes(fulfillment.status))
    .map(({ fulfillment, name }) => `${name} has status ${fulfillment.status}`);
}

/** A fulfilment that names no booking part. Not said of a fare sale (OSDM#1699). */
function noPartItems(entries, context) {
  if (context.fareSale === true) return [];
  return entries
    .filter(({ fulfillment }) => isObject(fulfillment) && list(fulfillment.bookingParts).length === 0)
    .map(({ name }) => name);
}

/** A `createdOn` that does not read as a date, and one after OSCAR's clock: { unreadable, future }. */
function dateItems(entries, context) {
  const latest = (Number.isFinite(context.nowMs) ? context.nowMs : Date.now()) + CLOCK_TOLERANCE_MS;
  const unreadable = [];
  const future = [];
  for (const { fulfillment, name } of entries) {
    if (!isText(fulfillment?.createdOn)) continue;
    const time = new Date(fulfillment.createdOn).getTime();
    if (Number.isNaN(time)) unreadable.push(`${name} has createdOn '${quoted(fulfillment.createdOn)}'`);
    else if (time > latest) future.push(`${name} has createdOn ${quoted(fulfillment.createdOn)}`);
  }
  return { unreadable, future };
}

// ── What a run is told ──────────────────────────────────────────────────────

function failed(title, items, why) {
  return { level: 'FAIL', title, ok: items.length === 0, message: `${said(items)}. ${why}.` };
}

function warned(what, items, middle, why) {
  return { level: 'WARNING', ok: items.length === 0, message: `${what}: ${said(items)}${middle}. ${why}.` };
}

/**
 * The findings on the fulfilments one offer lists, in the order a run tells
 * them: [{ level: 'FAIL' | 'WARNING', title, ok, message }]. A FAIL entry is a
 * check, passed or not; a WARNING entry is a line, written when not ok.
 * `context`: { what, bookingId, knownPartIds, expectedStatuses, fareSale, nowMs }.
 */
function offerFulfillmentChecks(fulfillments, context = {}) {
  const what = context.what || 'Offer';
  const entries = list(fulfillments).map((fulfillment, index) => ({ fulfillment, name: nameOf(fulfillment, index) }));
  const expected = expectedOf(context.expectedStatuses);
  const checks = [
    failed(`${what} fulfilments carry what OSDM requires of a Fulfillment (id, status, bookingRef, createdOn)`,
      requiredItems(entries), WHY.required),
  ];
  if (entries.some(({ fulfillment }) => isText(fulfillment?.status))) {
    checks.push(failed(`${what} fulfilments have a status of OSDM's FulfillmentStatus`, statusItems(entries), WHY.status));
  }
  const parts = partItems(entries, context);
  if (parts.compared) {
    checks.push(failed(`${what} fulfilments name booking parts of this booking only`, parts.items, WHY.parts));
  }
  const dates = dateItems(entries, context);
  checks.push(
    warned(what, otherBookingItems(entries, context), `, not of this booking (${quoted(context.bookingId)})`, WHY.otherBooking),
    warned(what, unexpectedItems(entries, expected), `, where OSCAR expects ${expected.join(' or ')} at this step`, WHY.expected),
    warned(what, noPartItems(entries, context), ': no booking part named', WHY.noParts),
    warned(what, dates.unreadable, ', which does not read as a date and time', WHY.unreadable),
    warned(what, dates.future, `, after now (the provider's clock as measured on its answers) by more than ${CLOCK_TOLERANCE_MS / 1000} s`, WHY.future),
  );
  return checks;
}

/** The ids of the parts an offer brings: a fulfilment of that offer may name them. */
function partIdsOfOffer(offer) {
  return OFFER_PART_LISTS.flatMap((member) => list(offer?.[member]).map((part) => part?.id)).filter(isText);
}

// ── Bruno glue ──────────────────────────────────────────────────────────────

function readJson(name, fallback) {
  const raw = bru.getEnvVar(name);
  if (raw == null || raw === '') return fallback;
  if (typeof raw !== 'string') return raw;
  try { return JSON.parse(raw); } catch { return fallback; }
}

/**
 * The parts of the booking as OSCAR knows them: those of the booking as it
 * was read, those its fulfilments named at the confirmation (a fee among
 * them), and those the offer itself brings.
 */
function knownPartIds(offerPartIds) {
  const read = list(readJson('admissionReservationAncillaryBookingPartsIds', []));
  const named = list(readJson('__confirmedFulfillments', [])).flatMap((kept) => list(kept?.bookingParts).map((part) => part?.id));
  return [...new Set([...read, ...named, ...list(offerPartIds)])].filter(isText);
}

/**
 * The look at the fulfilments one offer lists: the checks, then the warnings.
 * An offer that lists none is said by the offer's own checks.
 */
function checkOfferFulfillments(what, fulfillments, expectedStatuses, offerPartIds = []) {
  if (!Array.isArray(fulfillments) || fulfillments.length === 0) return;
  const { validationLogger } = require('./displays.js');
  const { bruTest } = require('./testCapture.js');
  const context = {
    what,
    bookingId: bru.getEnvVar('bookingId'),
    knownPartIds: knownPartIds(offerPartIds),
    expectedStatuses,
    fareSale: bru.getEnvVar('__fareSale') === 'true',
    nowMs: providerNowMs(),
  };
  for (const check of offerFulfillmentChecks(fulfillments, context)) {
    if (check.level === 'FAIL') bruTest(check.title, () => { if (!check.ok) throw new Error(check.message); });
    else if (!check.ok) validationLogger(`[WARNING] ${check.message}`);
  }
  if (context.knownPartIds.length === 0) {
    validationLogger(`[DEBUG] ${what}: no part of the booking is known at this step, so the parts its fulfilments name are not compared`);
  }
  validationLogger(`[DEBUG] ${what}: ${fulfillments.length} fulfilment(s) looked at`);
}

module.exports = {
  REQUIRED_MEMBERS,
  offerFulfillmentChecks,
  partIdsOfOffer,
  checkOfferFulfillments,
};
