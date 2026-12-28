// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * throughTickets.js — through tickets, as OSDM already holds them (#1643).
 *
 * A journey may be run by several carriers and sold by several systems. OSDM
 * has members for it: the regulatory conditions of an admission
 * (`regulatoryConditions`, a closed list: CIV, MD, EU_PRR and, from 3.8,
 * CIT_AJC), the through-ticket tags an offer carries and a booking sends back
 * (`throughTicketTags`, `appliedThroughTicketTags`; RESPLUS is the one value
 * OSDM lists), and an offer that covers part of a trip (`tripCoverage`).
 *
 * On a provider whose profile sets `throughTickets`, from OSDM 3.8:
 *
 *   partners        carriers of the simulator's network that are not this
 *                   provider. A specified leg that names one is run by it,
 *                   and this provider sells no admission for it. A partner
 *                   may have an agreement with this provider (`agreement`,
 *                   a regulatory condition) and a mode of its own (`mode`)
 *   regulatedFrom   a trip from this stop place is sold under EU_PRR
 *   taggedFrom      the admissions of a trip from this stop place carry the
 *                   through-ticket tag `tag`, and a booking of them sends it
 *                   back
 *
 * A trip with a partner's leg, or from one of the two stop places, is a
 * through trip. Of a through trip this provider offers its own legs, and,
 * when the request names `requestedSections`, those of them that lie in a
 * section asked: the offer, its admissions and its reservations cover these
 * legs only, and are priced and valid from the first to the last of them.
 *
 *   - `regulatoryConditions` of the admissions: EU_PRR on a trip from
 *     `regulatedFrom` or with a partner's leg, then the agreement of each
 *     partner whose leg is next to a leg sold;
 *   - `throughTicketTags` of the admissions: the tag, on a trip from
 *     `taggedFrom`. A booking of such an offer names the tag in its
 *     selection (`offers[].throughTicketTags`) or is refused, and the booked
 *     offer says it (`appliedThroughTicketTags`).
 *
 * Any other trip is answered as before, whatever sections the request names.
 * After-sales is not part of this: an exchange or a refund of a through trip
 * is any other's.
 */

const { HttpError } = require('../http');
const { rank } = require('./versionShapes');

const FROM_VERSION = rank('3.8');
const PASSENGER_RIGHTS = 'EU_PRR';
const MAX_TAGS = 8;
const MAX_TAG_LENGTH = 120;

const THROUGH = Symbol('through ticket');

/** The profile's rules, on a provider that has them and whose version has every member; null otherwise. */
function rulesOf(provider) {
  const rules = provider?.throughTickets;
  return rules && rank(provider.osdmVersion) >= FROM_VERSION ? rules : null;
}

const partnersOf = (rules) => rules.partners || [];
const carrierRefOf = (service) => (Array.isArray(service?.carriers) && typeof service.carriers[0]?.ref === 'string' ? service.carriers[0].ref : null);

/** The partner a specified leg names as its carrier, on a provider that has partners; null otherwise. */
function partnerNamed(service, provider) {
  const rules = rulesOf(provider);
  const asked = carrierRefOf(service);
  if (!rules || asked === null) return null;
  return partnersOf(rules).find((partner) => partner.ref === asked) || null;
}

const partnerOfLeg = (leg, rules) => partnersOf(rules).find((partner) => partner.ref === carrierRefOf(leg.timedLeg?.service)) || null;
const originOf = (trip) => trip.origin?.stopPlaceRef;
const leavesFrom = (trip, stopPlaceRef) => typeof stopPlaceRef === 'string' && originOf(trip) === stopPlaceRef;
const hasPartnerLeg = (trip, rules) => trip.legs.some((leg) => partnerOfLeg(leg, rules) !== null);

function isThroughTrip(trip, rules) {
  return hasPartnerLeg(trip, rules) || leavesFrom(trip, rules.regulatedFrom) || leavesFrom(trip, rules.taggedFrom);
}

const startOf = (leg) => leg.timedLeg?.start.stopPlaceRef.stopPlaceRef;
const endOf = (leg) => leg.timedLeg?.end.stopPlaceRef.stopPlaceRef;

/** The legs of a trip that lie in one of the sections: from the leg that leaves a section's start to the first that reaches its end. */
function legsInSections(trip, sections) {
  const inside = new Set();
  for (const { startPlace, endPlace } of sections) {
    const first = trip.legs.findIndex((leg) => startOf(leg) === startPlace.stopPlaceRef);
    const last = first < 0 ? -1 : trip.legs.findIndex((leg, i) => i >= first && endOf(leg) === endPlace.stopPlaceRef);
    for (let i = first; first >= 0 && i <= last; i += 1) inside.add(trip.legs[i]);
  }
  return inside;
}

/** What the admissions of a through trip carry, given the legs sold. */
function membersFor(trip, sold, rules) {
  const members = {};
  if (leavesFrom(trip, rules.regulatedFrom) || hasPartnerLeg(trip, rules)) {
    const nextToSold = (i) => sold.includes(trip.legs[i - 1]) || sold.includes(trip.legs[i + 1]);
    const agreements = trip.legs
      .map((leg, i) => (nextToSold(i) ? partnerOfLeg(leg, rules)?.agreement : undefined))
      .filter((agreement) => typeof agreement === 'string');
    members.regulatoryConditions = [...new Set([PASSENGER_RIGHTS, ...agreements])];
  }
  if (leavesFrom(trip, rules.taggedFrom)) members.throughTicketTags = [rules.tag];
  return members;
}

/**
 * What this provider sells of a trip. The trip itself, when it is not a
 * through trip. Otherwise a view of it: the same trip id, the legs sold, and
 * the places and times of the first and the last of them; null when it sells
 * no leg of it.
 */
function soldPartOf(trip, provider, sections = []) {
  const rules = rulesOf(provider);
  if (!rules || !isThroughTrip(trip, rules)) return trip;
  const asked = sections.length > 0 ? legsInSections(trip, sections) : null;
  const sold = trip.legs.filter((leg) => leg.timedLeg && partnerOfLeg(leg, rules) === null && (asked === null || asked.has(leg)));
  if (sold.length === 0) return null;
  const first = sold[0].timedLeg;
  const last = sold.at(-1).timedLeg;
  const part = {
    ...trip,
    legs: sold,
    origin: first.start.stopPlaceRef,
    originName: first.start.stopPlaceName,
    destination: last.end.stopPlaceRef,
    destinationName: last.end.stopPlaceName,
    startTime: first.start.serviceDeparture.timetabledTime,
    endTime: last.end.serviceArrival.timetabledTime,
  };
  Object.defineProperty(part, THROUGH, { value: membersFor(trip, sold, rules) });
  return part;
}

/** The members an admission of this part of a trip carries: none for a trip that is not a through trip. Lists of their own, each time. */
function membersOf(part) {
  const members = part?.[THROUGH];
  if (!members) return {};
  return Object.fromEntries(Object.entries(members).map(([name, values]) => [name, [...values]]));
}

/** The through-ticket tags the admissions of an offer carry. */
function tagsOffered(offer) {
  return [...new Set((offer.admissionOfferParts || []).flatMap((part) => part.throughTicketTags || []))];
}

const refusal = (code, title, detail, index) => new HttpError(400, code, title, detail, {}, { pointers: [{ requestPointer: `#/offers/${index}/throughTicketTags` }] });

/**
 * The through-ticket tags a booking applies to one offer it selects:
 * undefined when the offer carries none. A selection that names a tag the
 * offer does not carry is refused, and so is one that leaves out a tag the
 * offer carries.
 */
function tagsApplied(selection, offer, index, provider) {
  if (!rulesOf(provider)) return undefined;
  const offered = tagsOffered(offer);
  const sent = selection?.throughTicketTags ?? [];
  const readable = Array.isArray(sent) && sent.length <= MAX_TAGS
    && sent.every((tag) => typeof tag === 'string' && tag.length > 0 && tag.length <= MAX_TAG_LENGTH);
  if (!readable) {
    throw refusal('VALIDATION_ERROR', 'The request is not valid', `offers[${index}].throughTicketTags must hold at most ${MAX_TAGS} tags`, index);
  }
  if (sent.some((tag) => !offered.includes(tag))) {
    throw refusal('THROUGH_TICKET_TAG_NOT_OFFERED', 'Through-ticket tag not offered',
      `offers[${index}].throughTicketTags names a tag this offer does not carry.`, index);
  }
  if (offered.some((tag) => !sent.includes(tag))) {
    throw refusal('THROUGH_TICKET_TAGS_MISSING', 'Through-ticket tags missing',
      `This offer carries the through-ticket tag ${offered.join(', ')}: a booking of it sends it back in offers[${index}].throughTicketTags.`, index);
  }
  return offered.length > 0 ? offered : undefined;
}

module.exports = { partnerNamed, soldPartOf, membersOf, tagsOffered, tagsApplied, FROM_VERSION };
