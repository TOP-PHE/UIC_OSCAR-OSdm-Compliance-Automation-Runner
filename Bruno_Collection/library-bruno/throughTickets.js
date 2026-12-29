/*
Copyright UIC, Union Internationale des Chemins de fer
Licensed under the Apache License, Version 2.0 (the "License");
http://www.apache.org/licenses/LICENSE-2.0
*/

'use strict';

/**
 * throughTickets.js — a through ticket, as OSDM already holds it (#1643,
 * layer 1).
 *
 * A provider that sells part of a journey under a regulatory regime, or as
 * one ticket with other carriers' legs, says so with members OSDM has had
 * since 3.4:
 * - `regulatoryConditions` on its admission offer parts and on the booked
 *   admissions (`RegulatoryCondition`, a closed list: `CIV`, `MD`, `EU_PRR`,
 *   and `CIT_AJC` from 3.8);
 * - `throughTicketTags` on its admission offer parts (`ThroughTicketTag`, an
 *   extensible list whose one listed value is `RESPLUS`), sent back in the
 *   booking request's selection (`OfferSelection.throughTicketTags`) where
 *   the provider wants them, and said by the booked offer
 *   (`appliedThroughTicketTags`);
 * - `tripCoverage.coveredLegIds`: the legs of the trip the offer covers, when
 *   it covers the sections asked (`requestedSections`) or its own legs only.
 *
 * Nothing here is checked unless the scenario says what it expects
 * (`regulatoryConditions`, `throughTicketTags`, `coveredLegs`), so a sale
 * that names none has the checks it had. The tags are sent back when the
 * scenario says so (`sendThroughTicketTags`), which the run's copy of the
 * data file takes from the Test Framework.
 *
 * Left out: the tags per passenger of OSDM#1354, which OSDM has not decided,
 * and after-sales.
 *
 * The pure part has no Bruno globals; the glue at the bottom has.
 */

require('./displays.js');
const { sameStopPlace } = require('./stopPlaces.js');
const { OSDM_THROUGH_TICKET_TAGS, regulatoryConditionsOf, classifyExtensibleCode } = require('./osdmEnums.js');

const MAX_VALUES = 8;
const MAX_TEXT = 120;
const MAX_LEG = 99;

const list = (value) => (Array.isArray(value) ? value : []);
/** A list a scenario gives as a list or as text ("a, b"). */
const listOrText = (value) => (typeof value === 'string' ? value.split(',') : list(value));
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isTagText = (value) => typeof value === 'string' && value.trim() !== '' && value.length <= MAX_TEXT;

/** The texts of a list, trimmed, once each, in the order given. */
function textsOf(value) {
  const texts = list(value).filter((v) => typeof v === 'string').map((v) => v.trim()).filter((v) => v !== '' && v.length <= MAX_TEXT);
  return [...new Set(texts)].slice(0, MAX_VALUES);
}

/** A stop place as its reference: the text itself, or the one a StopPlaceRef object holds. */
const refOf = (place) => (isObject(place) ? place.stopPlaceRef : place);

/** The leg numbers of a list (1 for the trip's first leg), once each, in order. */
function legNumbersOf(value) {
  const numbers = listOrText(value).filter((v) => typeof v === 'number' || typeof v === 'string').map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= MAX_LEG);
  return [...new Set(numbers)].sort((a, b) => a - b);
}

/**
 * What a scenario expects of a through ticket: the regulatory conditions of
 * the admissions sold, the tags of the admissions offered, the legs the offer
 * covers. null when it names none.
 */
function expectationsOf(scenario) {
  const conditions = textsOf(listOrText(scenario?.regulatoryConditions));
  const tags = textsOf(listOrText(scenario?.throughTicketTags));
  const coveredLegs = legNumbersOf(scenario?.coveredLegs);
  if (conditions.length === 0 && tags.length === 0 && coveredLegs.length === 0) return null;
  return { conditions, tags, coveredLegs };
}

/** A value of the provider as it is shown: its text, or that it is none. */
const textOrNot = (value) => (typeof value === 'string' ? value : 'a value that is not text');

const passed = (name) => ({ name, ok: true, level: 'fail', message: '' });
const failed = (name, message) => ({ name, ok: false, level: 'fail', message });

const partName = (part, i) => (part?.id ? `admission ${part.id}` : `admission ${i + 1}`);

/** "a, b and 2 more" of the first texts of a list. */
function shown(texts, most = 3) {
  const first = texts.slice(0, most).join('; ');
  return texts.length > most ? `${first} and ${texts.length - most} more` : first;
}

/** One check per value expected: every part of a list states it in `member`. */
function everyPartStates(parts, member, expected, nameOf, whatOf) {
  return expected.map((value) => {
    const name = nameOf(value);
    if (parts.length === 0) return failed(name, 'there is no admission to read it from');
    const without = parts.map((part, i) => ({ part, i }))
      .filter(({ part }) => !list(part?.[member]).includes(value))
      .map(({ part, i }) => `${whatOf(part, i)} states ${list(part?.[member]).length ? list(part[member]).join(', ') : 'none'}`);
    return without.length ? failed(name, shown(without)) : passed(name);
  });
}

/** Every value of `member` over the parts, with the part that holds it. */
function valuesOf(parts, member, whatOf) {
  return parts.flatMap((part, i) => {
    const held = part?.[member];
    if (held === undefined || held === null) return [];
    if (!Array.isArray(held)) return [{ value: held, where: whatOf(part, i), notAList: true }];
    return held.map((value) => ({ value, where: whatOf(part, i) }));
  });
}

/**
 * The regulatory conditions the admissions state are values of OSDM's closed
 * list for the version. [] when no admission states one.
 */
function conditionsInList(parts, osdmVersion, whatOf, what) {
  const held = valuesOf(parts, 'regulatoryConditions', whatOf);
  if (held.length === 0) return [];
  const listed = regulatoryConditionsOf(osdmVersion);
  const name = `Through ticket: the regulatory conditions of the admissions ${what} are values of RegulatoryCondition in OSDM ${osdmVersion}`;
  const wrong = held.filter(({ value, notAList }) => notAList || !listed.includes(value))
    .map(({ value, where, notAList }) => `${where}: ${notAList ? 'regulatoryConditions is not a list' : textOrNot(value)}`);
  return [wrong.length ? failed(name, `${shown(wrong)} (the list is closed: ${listed.join(', ')})`) : passed(name)];
}

/**
 * The tags the admissions carry are texts; one outside OSDM's listed values is
 * a warning, never a failure (the list is extensible). [] when none carries
 * one.
 */
function tagsAreText(parts, whatOf) {
  const held = valuesOf(parts, 'throughTicketTags', whatOf);
  if (held.length === 0) return [];
  const name = 'Through ticket: the through-ticket tags of the admissions offered are non-empty texts';
  const wrong = held.filter(({ value, notAList }) => notAList || !classifyExtensibleCode(value, OSDM_THROUGH_TICKET_TAGS).ok)
    .map(({ where, notAList }) => (notAList ? `${where}: throughTicketTags is not a list` : `${where}: a tag that is not a non-empty text`));
  const checks = [wrong.length ? failed(name, shown(wrong)) : passed(name)];
  const unlisted = [...new Set(held.filter(({ value, notAList }) => !notAList && isTagText(value) && !OSDM_THROUGH_TICKET_TAGS.includes(value)).map(({ value }) => value))];
  if (unlisted.length) {
    checks.push({ name: 'Through ticket: a tag outside the values OSDM lists', ok: false, level: 'warn',
      message: `${unlisted.join(', ')} is not one of the ThroughTicketTag values listed in the OSDM specification (${OSDM_THROUGH_TICKET_TAGS.join(', ')}). The list is extensible, so this is not a failure, but another distributor is unlikely to understand it.` });
  }
  return checks;
}

// ── The legs covered ────────────────────────────────────────────────────────

/** The timed legs of the trip an offer covers, in order: [] when the answer does not hold it. */
function timedLegsOf(offer, response) {
  const tripId = offer?.tripCoverage?.coveredTripId ?? list(offer?.admissionOfferParts).map((p) => p?.tripCoverage?.coveredTripId).find((id) => id != null);
  const trip = list(response?.trips).find((t) => t?.id != null && t.id === tripId);
  return list(trip?.legs).filter((leg) => isObject(leg?.timedLeg) && leg.id != null);
}

/** The numbers (1 for the first) of the timed legs whose ids a coverage names. */
function numbersOf(coverage, legs) {
  const ids = list(coverage?.coveredLegIds).map(String);
  return legs.map((leg, i) => (ids.includes(String(leg.id)) ? i + 1 : 0)).filter(Boolean);
}

const plural = (numbers) => (numbers.length > 1 ? 's' : '');
const legText = (numbers) => (numbers.length ? `leg${plural(numbers)} ${numbers.join(', ')}` : 'no leg');
const sameNumbers = (a, b) => a.length === b.length && a.every((n, i) => n === b[i]);

/** The legs the offer says it covers, and those its admissions cover together; null where nothing says. */
function coverageOf(offer, legs) {
  const admissions = list(offer?.admissionOfferParts).filter((part) => Array.isArray(part?.tripCoverage?.coveredLegIds));
  const together = [...new Set(admissions.flatMap((part) => numbersOf(part.tripCoverage, legs)))].sort((a, b) => a - b);
  return {
    offer: Array.isArray(offer?.tripCoverage?.coveredLegIds) ? numbersOf(offer.tripCoverage, legs) : null,
    admissions: admissions.length ? together : null,
  };
}

/** The offer, and its admissions together, cover exactly the legs expected. */
function checkCoveredLegs(expected, offer, response) {
  if (expected.length === 0) return [];
  const legs = timedLegsOf(offer, response);
  const ofTrip = legs.length ? `the trip's ${legs.length}` : 'the trip';
  const name = `Through ticket: the offer covers ${legText(expected)} of ${ofTrip}, and no other`;
  if (legs.length === 0) return [failed(name, 'the answer does not hold the trip the offer covers, with its legs')];
  if (expected.some((n) => n > legs.length)) return [failed(name, `the trip of the answer has ${legs.length} leg${legs.length > 1 ? 's' : ''}`)];
  const covered = coverageOf(offer, legs);
  if (covered.offer === null && covered.admissions === null) {
    return [failed(name, 'neither the offer nor its admissions say the legs they cover (tripCoverage.coveredLegIds)')];
  }
  const wrong = [];
  if (covered.offer !== null && !sameNumbers(covered.offer, expected)) wrong.push(`the offer covers ${legText(covered.offer)}`);
  if (covered.admissions !== null && !sameNumbers(covered.admissions, expected)) wrong.push(`its admissions cover ${legText(covered.admissions)}`);
  return [wrong.length ? failed(name, wrong.join('; ')) : passed(name)];
}

/** The numbers of the timed legs that lie in a section asked. */
function legsInSections(sections, legs) {
  const startOf = (leg) => refOf(leg.timedLeg?.start?.stopPlaceRef);
  const endOf = (leg) => refOf(leg.timedLeg?.end?.stopPlaceRef);
  const inside = new Set();
  for (const section of list(sections)) {
    const first = legs.findIndex((leg) => sameStopPlace(startOf(leg), refOf(section?.startPlace)));
    if (first < 0) continue;
    const last = legs.findIndex((leg, i) => i >= first && sameStopPlace(endOf(leg), refOf(section?.endPlace)));
    for (let i = first; i <= last; i += 1) inside.add(i + 1);
  }
  return inside;
}

/** With sections asked: no leg covered lies outside them. [] when none was asked or nothing says the legs. */
function checkWithinSections(sections, offer, response) {
  if (list(sections).length === 0) return [];
  const legs = timedLegsOf(offer, response);
  const covered = coverageOf(offer, legs);
  const numbers = [...new Set([...(covered.offer || []), ...(covered.admissions || [])])].sort((a, b) => a - b);
  if (legs.length === 0 || numbers.length === 0) return [];
  const name = 'Through ticket: the offer covers no leg outside the sections asked (requestedSections)';
  const inside = legsInSections(sections, legs);
  const outside = numbers.filter((n) => !inside.has(n));
  if (outside.length === 0) return [passed(name)];
  return [failed(name, `${legText(outside)} of the trip ${outside.length > 1 ? 'lie' : 'lies'} outside them`)];
}

// ── The offer and the booking ───────────────────────────────────────────────

const admissionsOffered = (offer) => list(offer?.admissionOfferParts).filter(isObject);
const admissionsBooked = (booking) => list(booking?.bookedOffers).flatMap((bookedOffer) => list(bookedOffer?.admissions)).filter(isObject);

/** The checks of the offer chosen at the offer step. */
function offerChecks(expected, offer, response, { osdmVersion, sections } = {}) {
  if (!expected) return [];
  const parts = admissionsOffered(offer);
  return [
    ...everyPartStates(parts, 'regulatoryConditions', expected.conditions,
      (c) => `Through ticket: every admission offered states the regulatory condition ${c}`, partName),
    ...conditionsInList(parts, osdmVersion, partName, 'offered'),
    ...everyPartStates(parts, 'throughTicketTags', expected.tags,
      (t) => `Through ticket: every admission offered carries the through-ticket tag ${t}`, partName),
    ...tagsAreText(parts, partName),
    ...checkCoveredLegs(expected.coveredLegs, offer, response),
    ...checkWithinSections(sections, offer, response),
  ];
}

/** The tags an offer's admissions carry, once each: what a booking of it sends back. */
function tagsOffered(offer) {
  const tags = admissionsOffered(offer).flatMap((part) => list(part.throughTicketTags)).filter(isTagText);
  return [...new Set(tags)].slice(0, MAX_VALUES);
}

/**
 * The booking against what was expected and sent. `sent` is the tags the
 * booking request named (null when it named none: the booked offer is then
 * not held to any).
 */
function bookingChecks(expected, sent, booking, { osdmVersion } = {}) {
  if (!expected) return [];
  const parts = admissionsBooked(booking);
  const bookedName = (part, i) => (part?.id ? `booked admission ${part.id}` : `booked admission ${i + 1}`);
  const checks = [
    ...everyPartStates(parts, 'regulatoryConditions', expected.conditions,
      (c) => `Through ticket: every booked admission states the regulatory condition ${c}`, bookedName),
    ...conditionsInList(parts, osdmVersion, bookedName, 'booked'),
  ];
  if (list(sent).length > 0) {
    const name = `Through ticket: the booked offer says the through-ticket tags it was booked with (${sent.join(', ')})`;
    const applied = [...new Set(list(booking?.bookedOffers).flatMap((bookedOffer) => list(bookedOffer?.appliedThroughTicketTags)))];
    const missing = sent.filter((tag) => !applied.includes(tag));
    const more = applied.filter((tag) => !sent.includes(tag)).map(textOrNot);
    const wrong = [missing.length ? `appliedThroughTicketTags does not name ${missing.join(', ')}` : '', more.length ? `it names ${more.join(', ')}, which the booking did not send` : ''].filter(Boolean);
    checks.push(wrong.length ? failed(name, wrong.join('; ')) : passed(name));
  }
  return checks;
}

/** The sentence a run prints for a value the Test Framework does not declare (`throughTicket:<VALUE>`). */
function notDeclaredWarning(scenario, field) {
  if (typeof field !== 'string' || !field.startsWith('throughTicket:')) return '';
  const value = field.slice('throughTicket:'.length);
  const what = regulatoryConditionsOf('3.12.0').includes(value) ? `the regulatory condition ${value}` : `the through-ticket tag ${value}`;
  return `[WARNING] Scenario "${scenario.code}" expects ${what} on what it sells, which the Test Framework does not declare (Through tickets). The run will proceed; the provider may not state it. Declare it in the Test Framework, or change what the scenario expects of a through ticket.`;
}

// ── Bruno glue ──────────────────────────────────────────────────────────────

const EXPECTED = 'throughTicketExpectations';
const SEND = 'sendThroughTicketTags';
const KEPT = '__throughTicketTags';

function readJson(name, fallback) {
  const raw = bru.getEnvVar(name);
  if (typeof raw !== 'string' || raw === '') return isObject(raw) || Array.isArray(raw) ? raw : fallback;
  try { return JSON.parse(raw); } catch { return fallback; }
}

/** What the scenario expects, as the parser kept it: null when nothing. */
function expected() {
  const kept = readJson(EXPECTED, null);
  return isObject(kept) ? { conditions: textsOf(kept.conditions), tags: textsOf(kept.tags), coveredLegs: legNumbersOf(kept.coveredLegs) } : null;
}

const sends = () => String(bru.getEnvVar(SEND)) === 'true';
const versionOfRun = () => require('./osdmVersion.js').getComplianceVersion();

/** The parser's part: what the scenario expects, and whether the tags are sent back. */
function setExpectations(scenario) {
  const expectations = expectationsOf(scenario);
  bru.setEnvVar(EXPECTED, expectations ? JSON.stringify(expectations) : null);
  bru.setEnvVar(SEND, scenario?.sendThroughTicketTags === true || scenario?.sendThroughTicketTags === 'true' ? 'true' : 'false');
  bru.setEnvVar(KEPT, null);
}

function record(checks) {
  checks.forEach((c) => {
    if (c.level === 'warn') validationLogger(`[WARNING] ${c.name}: ${c.message}`);
    else test(c.name, () => { if (!c.ok) throw new Error(c.message); });
  });
}

/**
 * The tags of an offer chosen, kept for the booking request under the offer's
 * id: texts only, a few at most. The one writer of the kept tags.
 */
function keepOfferedTags(offer) {
  const tags = tagsOffered(offer);
  const kept = readJson(KEPT, {});
  const byOffer = isObject(kept) ? kept : {};
  if (typeof offer?.offerId !== 'string' || tags.length === 0) return byOffer;
  byOffer[offer.offerId] = tags;
  bru.setEnvVar(KEPT, JSON.stringify(byOffer));
  return byOffer;
}

/** After an offer step: the checks of the offer chosen, and its tags kept when the booking sends them back. */
function checkOfferChosen(jsonData, offer) {
  if (isObject(offer)) {
    record(offerChecks(expected(), offer, jsonData, { osdmVersion: versionOfRun(), sections: readJson('requestedSections', []) }));
  }
  keepTagsToSend(offer);
}

/** After any offer step: the tags of the offer chosen are kept when the booking sends them back. */
function keepTagsToSend(offer) {
  if (sends() && isObject(offer)) keepOfferedTags(offer);
}

/** The booking request: each selection of an offer whose tags are kept names them. Gives the tags sent. */
function addTagsToSelections(selections) {
  if (!sends()) return [];
  const kept = readJson(KEPT, {});
  const sent = [];
  for (const selection of list(selections)) {
    const tags = isObject(kept) ? textsOf(kept[selection?.offerId]) : [];
    if (tags.length === 0) continue;
    selection.throughTicketTags = tags;
    sent.push(...tags);
  }
  if (sent.length) validationLogger(`[INFO] 🎫 Through ticket: the booking request sends back the tags offered (${[...new Set(sent)].join(', ')}) in offers[].throughTicketTags.`);
  return [...new Set(sent)];
}

/** The tags the booking request of this sale named: null when it named none. */
function tagsSent() {
  const request = readJson('BookingRequest', null);
  const sent = [...new Set(list(request?.offers).flatMap((selection) => textsOf(selection?.throughTicketTags)))];
  return sent.length ? sent : null;
}

/** After the booking is made: its admissions and its booked offers against what was expected and sent. */
function checkBooking(booking) {
  const expectations = expected();
  if (!expectations) return;
  const sent = tagsSent();
  record(bookingChecks(expectations, sent, booking, { osdmVersion: versionOfRun() }));
  if (!sent && expectations.tags.length) {
    const applied = [...new Set(list(booking?.bookedOffers).flatMap((bookedOffer) => textsOf(bookedOffer?.appliedThroughTicketTags)))];
    validationLogger(`[INFO] 🎫 Through ticket: the booking request named no tag (the Test Framework does not say the provider wants them back); the booked offer says ${applied.length ? applied.join(', ') : 'none'}.`);
  }
}

module.exports = {
  expectationsOf, offerChecks, bookingChecks, tagsOffered, checkCoveredLegs, checkWithinSections, notDeclaredWarning,
  setExpectations, checkOfferChosen, keepOfferedTags, keepTagsToSend, addTagsToSelections, checkBooking,
};
