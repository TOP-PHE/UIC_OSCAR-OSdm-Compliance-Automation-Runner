// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * bruno-through-tickets.test.js — #1643, layer 1: what a scenario expects of
 * a through ticket (regulatory conditions, through-ticket tags, the legs an
 * offer covers), checked on the offer chosen and on the booking, and the tags
 * sent back in the booking request. The answers are the simulator's own
 * where it has them.
 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..', '..');
const COLLECTION = path.join(ROOT, 'Bruno_Collection');
const LIB = path.join(COLLECTION, 'library-bruno');
const lib = require(path.join(LIB, 'throughTickets.js'));
const { regulatoryConditionsOf, OSDM_THROUGH_TICKET_TAGS } = require(path.join(LIB, 'osdmEnums.js'));
const { buildOfferCollection } = require('../../../OSDM_Simulator/src/osdm/offers');
const { createBooking } = require('../../../OSDM_Simulator/src/osdm/bookings');
const { loadProviders } = require('../../../OSDM_Simulator/src/config');

const providers = loadProviders(path.join(ROOT, 'OSDM_Simulator', 'providers'));
const gamma = providers.get('gamma');
const NOW = Date.parse('2026-11-02T09:00:00Z');
const STN = (n) => `urn:uic:stn:00000${String(n).padStart(2, '0')}`;
const [MERIDIAN, CITYBUS] = gamma.throughTickets.partners;

// ── Answers made by hand ────────────────────────────────────────────────────

// A timed leg as OSDM gives it: each end names its stop place in a StopPlaceRef object.
const place = (n) => ({ objectType: 'StopPlaceRef', stopPlaceRef: STN(n) });
const timed = (n) => ({ id: `L${n}`, timedLeg: { start: { stopPlaceRef: place(n) }, end: { stopPlaceRef: place(n + 1) } } });
const transfer = (n) => ({ id: `W${n}`, transferLeg: {} });
const trip3 = { id: 'T', legs: [timed(1), timed(2), timed(3)] };
const answer = { trips: [trip3] };
const cover = (...ids) => ({ coveredTripId: 'T', coveredLegIds: ids });
const admission = (more = {}) => ({ id: 'A1', tripCoverage: cover('L1', 'L2', 'L3'), ...more });
const offerOf = (parts, coverage = cover('L1', 'L2', 'L3')) => ({ offerId: 'O1', tripCoverage: coverage, admissionOfferParts: parts });
const expecting = (more) => ({ conditions: [], tags: [], coveredLegs: [], ...more });
const outcome = (checks) => checks.map((c) => [c.ok ? 'pass' : c.level, c.name, c.message]);
const failures = (checks) => checks.filter((c) => !c.ok && c.level === 'fail');

// ── Answers of the simulator ────────────────────────────────────────────────

function leg(from, to, startHour, endHour, carrierRef) {
  const at = (hour) => `2026-11-20T${String(hour).padStart(2, '0')}:00:00+01:00`;
  const service = { vehicleNumbers: [String(100 + startHour)] };
  if (carrierRef) service.carriers = [{ ref: carrierRef }];
  return { timedLeg: {
    start: { stopPlaceRef: { objectType: 'StopPlaceRef', stopPlaceRef: from }, serviceDeparture: { timetabledTime: at(startHour) } },
    end: { stopPlaceRef: { objectType: 'StopPlaceRef', stopPlaceRef: to }, serviceArrival: { timetabledTime: at(endHour) } },
    service,
  } };
}

function simulated(legs, more = {}, provider = gamma) {
  const request = {
    objectType: 'OfferCollectionRequest',
    tripSpecifications: [{ legs }],
    anonymousPassengerSpecifications: [{ externalRef: '00001', type: 'PERSON', dateOfBirth: '1990-01-15' }],
    ...more,
  };
  const { response, remembered } = buildOfferCollection(request, provider, NOW);
  return { response, offer: response.offers[0], byId: new Map(remembered.map((e) => [e.offer.offerId, e])) };
}

function booked(found, selection = {}, lastName = 'Example', provider = gamma) {
  const request = {
    offers: [{ offerId: found.offer.offerId, passengerRefs: ['00001'], ...selection }],
    passengerSpecifications: [{ externalRef: '00001', type: 'PERSON', detail: { firstName: 'Alex', lastName } }],
  };
  return { request, booking: createBooking(request, (id) => found.byId.get(id), provider, NOW) };
}

describe('what a scenario expects', () => {
  test('lists, or the same as text; trimmed, once each; legs in order', () => {
    expect(lib.expectationsOf({ regulatoryConditions: ['EU_PRR', ' CIT_AJC ', 'EU_PRR'], throughTicketTags: ['RESPLUS'], coveredLegs: [2, 1, 2] }))
      .toEqual({ conditions: ['EU_PRR', 'CIT_AJC'], tags: ['RESPLUS'], coveredLegs: [1, 2] });
    expect(lib.expectationsOf({ regulatoryConditions: 'EU_PRR, CIT_AJC', throughTicketTags: ' RESPLUS ', coveredLegs: '3, 1' }))
      .toEqual({ conditions: ['EU_PRR', 'CIT_AJC'], tags: ['RESPLUS'], coveredLegs: [1, 3] });
  });

  test('one member alone is enough; nothing named is nothing expected', () => {
    expect(lib.expectationsOf({ coveredLegs: [1] })).toEqual({ conditions: [], tags: [], coveredLegs: [1] });
    expect(lib.expectationsOf({ throughTicketTags: ['RESPLUS'] })).toEqual({ conditions: [], tags: ['RESPLUS'], coveredLegs: [] });
    for (const scenario of [undefined, null, {}, { regulatoryConditions: [], throughTicketTags: '', coveredLegs: null }, { sendThroughTicketTags: true }]) {
      expect(lib.expectationsOf(scenario)).toBeNull();
    }
  });

  test('what is not a text or a leg number is left out; a list is cut at eight values', () => {
    expect(lib.expectationsOf({ regulatoryConditions: [7, null, {}, '', '  ', 'x'.repeat(121), 'EU_PRR'] })).toEqual({ conditions: ['EU_PRR'], tags: [], coveredLegs: [] });
    expect(lib.expectationsOf({ coveredLegs: [null, '', ' ', 0, -1, 1.5, true, 100, '2', 99] })).toEqual({ conditions: [], tags: [], coveredLegs: [2, 99] });
    expect(lib.expectationsOf({ throughTicketTags: Array.from({ length: 12 }, (_, i) => `T${i}`) }).tags).toHaveLength(8);
    expect(lib.expectationsOf({ regulatoryConditions: 7, coveredLegs: {} })).toBeNull();
  });
});

describe('the lists of OSDM', () => {
  test('RegulatoryCondition is CIV, MD and EU_PRR, and CIT_AJC from 3.8; ThroughTicketTag lists RESPLUS', () => {
    for (const version of ['3.4.0', '3.5.0', '3.6.0', '3.7.0']) expect(regulatoryConditionsOf(version)).toEqual(['CIV', 'MD', 'EU_PRR']);
    for (const version of ['3.8.0', '3.9.0', '3.10.0', '3.11.0', '3.12.0']) expect(regulatoryConditionsOf(version)).toEqual(['CIV', 'MD', 'EU_PRR', 'CIT_AJC']);
    expect(OSDM_THROUGH_TICKET_TAGS).toEqual(['RESPLUS']);
  });

  test('they are the lists of the OSDM schemas the simulator\'s answers are held to', () => {
    const schemas = JSON.parse(fs.readFileSync(path.join(ROOT, 'OSDM_Simulator', 'tests', 'fixtures', 'osdm-response-schemas.json'), 'utf8')).versions;
    const { requestSchemas } = require(path.join(LIB, 'osdmRequestSchemas.js'));
    expect(Object.keys(requestSchemas).length).toBeGreaterThanOrEqual(9);
    for (const [version, doc] of Object.entries(requestSchemas)) {
      expect([version, doc.schemas.RegulatoryCondition.enum]).toEqual([version, regulatoryConditionsOf(version)]);
      expect(Object.keys(doc.schemas.OfferSelection.properties)).toContain('throughTicketTags');
    }
    for (const [version, doc] of Object.entries(schemas)) {
      expect([version, Object.keys(doc.schemas.AdmissionOfferPart.properties)]).toEqual([version, expect.arrayContaining(['regulatoryConditions', 'throughTicketTags'])]);
      expect(Object.keys(doc.schemas.BookedOffer.properties)).toContain('appliedThroughTicketTags');
      expect(Object.keys(doc.schemas.Admission.properties)).toContain('regulatoryConditions');
    }
  });
});

describe('the offer chosen', () => {
  test('nothing expected, nothing checked', () => {
    expect(lib.offerChecks(null, offerOf([admission({ regulatoryConditions: ['NOT_ONE'] })]), answer, { osdmVersion: '3.8.0' })).toEqual([]);
  });

  test('every admission states each condition expected', () => {
    const parts = [admission({ regulatoryConditions: ['EU_PRR', 'CIT_AJC'] }), admission({ id: 'A2', regulatoryConditions: ['EU_PRR'] }), admission({ id: undefined })];
    const checks = lib.offerChecks(expecting({ conditions: ['EU_PRR', 'CIT_AJC'] }), offerOf(parts), answer, { osdmVersion: '3.8.0' });
    expect(outcome(checks)).toEqual([
      ['fail', 'Through ticket: every admission offered states the regulatory condition EU_PRR', 'admission 3 states none'],
      ['fail', 'Through ticket: every admission offered states the regulatory condition CIT_AJC', 'admission A2 states EU_PRR; admission 3 states none'],
      ['pass', 'Through ticket: the regulatory conditions of the admissions offered are values of RegulatoryCondition in OSDM 3.8.0', ''],
    ]);
    const all = lib.offerChecks(expecting({ conditions: ['EU_PRR'] }), offerOf([parts[0], parts[1]]), answer, { osdmVersion: '3.8.0' });
    expect(failures(all)).toEqual([]);
    expect(all).toHaveLength(2);
  });

  test('an offer without an admission fails each of them; more than three are counted', () => {
    const none = lib.offerChecks(expecting({ conditions: ['EU_PRR'], tags: ['RESPLUS'] }), offerOf([]), answer, { osdmVersion: '3.8.0' });
    expect(outcome(none)).toEqual([
      ['fail', 'Through ticket: every admission offered states the regulatory condition EU_PRR', 'there is no admission to read it from'],
      ['fail', 'Through ticket: every admission offered carries the through-ticket tag RESPLUS', 'there is no admission to read it from'],
    ]);
    const five = lib.offerChecks(expecting({ conditions: ['EU_PRR'] }), offerOf([1, 2, 3, 4, 5].map((n) => admission({ id: `A${n}` }))), answer, { osdmVersion: '3.8.0' });
    expect(five[0].message).toBe('admission A1 states none; admission A2 states none; admission A3 states none and 2 more');
  });

  test('the conditions stated are values of the closed list of the version read', () => {
    const offer = offerOf([admission({ regulatoryConditions: ['EU_PRR', 'CIT_AJC'] })]);
    const on = (version) => lib.offerChecks(expecting({ conditions: ['EU_PRR'] }), offer, answer, { osdmVersion: version })[1];
    expect(on('3.8.0').ok).toBe(true);
    expect(on('3.12.0').ok).toBe(true);
    expect(on('3.7.0')).toEqual(expect.objectContaining({
      ok: false, level: 'fail',
      name: 'Through ticket: the regulatory conditions of the admissions offered are values of RegulatoryCondition in OSDM 3.7.0',
      message: 'admission A1: CIT_AJC (the list is closed: CIV, MD, EU_PRR)',
    }));
    const odd = offerOf([admission({ regulatoryConditions: 'EU_PRR' }), admission({ id: 'A2', regulatoryConditions: ['EU_PRR', 7] }), admission({ id: 'A3', regulatoryConditions: null })]);
    expect(lib.offerChecks(expecting({ coveredLegs: [1, 2, 3] }), odd, answer, { osdmVersion: '3.8.0' })[0].message)
      .toBe('admission A1: regulatoryConditions is not a list; admission A2: a value that is not text (the list is closed: CIV, MD, EU_PRR, CIT_AJC)');
    // No admission states one: the list is not checked.
    const silent = lib.offerChecks(expecting({ coveredLegs: [1, 2, 3] }), offerOf([admission()]), answer, { osdmVersion: '3.8.0' });
    expect(silent.map((c) => c.name)).toEqual(['Through ticket: the offer covers legs 1, 2, 3 of the trip\'s 3, and no other']);
  });

  test('every admission carries each tag expected; the tags are texts; one OSDM does not list is a warning', () => {
    const tagged = offerOf([admission({ throughTicketTags: ['RESPLUS'] }), admission({ id: 'A2', throughTicketTags: ['RESPLUS', 'LOCAL_TAG'] })]);
    const checks = lib.offerChecks(expecting({ tags: ['RESPLUS'] }), tagged, answer, { osdmVersion: '3.8.0' });
    expect(outcome(checks)).toEqual([
      ['pass', 'Through ticket: every admission offered carries the through-ticket tag RESPLUS', ''],
      ['pass', 'Through ticket: the through-ticket tags of the admissions offered are non-empty texts', ''],
      ['warn', 'Through ticket: a tag outside the values OSDM lists', expect.stringMatching(/^LOCAL_TAG is not one of the ThroughTicketTag values listed in the OSDM specification \(RESPLUS\)\. The list is extensible, so this is not a failure/)],
    ]);
    const missing = lib.offerChecks(expecting({ tags: ['RESPLUS'] }), offerOf([admission({ throughTicketTags: ['OTHER'] }), admission({ id: 'A2' })]), answer, { osdmVersion: '3.8.0' });
    expect(missing[0]).toEqual(expect.objectContaining({ ok: false, message: 'admission A1 states OTHER; admission A2 states none' }));
    const odd = offerOf([admission({ throughTicketTags: 'RESPLUS' }), admission({ id: 'A2', throughTicketTags: ['RESPLUS', '', 7] })]);
    const texts = lib.offerChecks(expecting({ coveredLegs: [1, 2, 3] }), odd, answer, { osdmVersion: '3.8.0' });
    expect(texts[0]).toEqual(expect.objectContaining({
      ok: false, level: 'fail', name: 'Through ticket: the through-ticket tags of the admissions offered are non-empty texts',
      message: 'admission A1: throughTicketTags is not a list; admission A2: a tag that is not a non-empty text; admission A2: a tag that is not a non-empty text',
    }));
    expect(texts.filter((c) => c.level === 'warn')).toEqual([]);
  });

  test('the legs covered: the offer and its admissions together, exactly those expected', () => {
    const name = (legs) => `Through ticket: the offer covers ${legs} of the trip's 3, and no other`;
    const check = (expected, offer, response = answer) => outcome(lib.checkCoveredLegs(expected, offer, response));
    expect(check([], offerOf([admission()]))).toEqual([]);
    expect(check([1, 2], offerOf([admission({ tripCoverage: cover('L1', 'L2') })], cover('L1', 'L2')))).toEqual([['pass', name('legs 1, 2'), '']]);
    expect(check([2], offerOf([admission({ tripCoverage: cover('L2') })], cover('L2')))).toEqual([['pass', name('leg 2'), '']]);
    // One admission per leg: together they cover what the offer covers.
    expect(check([1, 3], offerOf([admission({ tripCoverage: cover('L3') }), admission({ tripCoverage: cover('L1') })], cover('L1', 'L3')))[0][0]).toBe('pass');
    expect(check([1], offerOf([admission()]))).toEqual([['fail', name('leg 1'), 'the offer covers legs 1, 2, 3; its admissions cover legs 1, 2, 3']]);
    expect(check([1, 2], offerOf([admission({ tripCoverage: cover('L1') })], cover('L1', 'L2')))).toEqual([['fail', name('legs 1, 2'), 'its admissions cover leg 1']]);
    expect(check([1, 2], offerOf([admission({ tripCoverage: cover('L1', 'L2') })], cover('L9')))).toEqual([['fail', name('legs 1, 2'), 'the offer covers no leg']]);
    // As many legs as expected, but others.
    expect(check([1, 2], offerOf([admission({ tripCoverage: cover('L2', 'L3') })], cover('L2', 'L3'))))
      .toEqual([['fail', name('legs 1, 2'), 'the offer covers legs 2, 3; its admissions cover legs 2, 3']]);
    // Only one of the two says the legs: it is the one read.
    expect(check([1], offerOf([admission({ tripCoverage: { coveredTripId: 'T' } })], cover('L1')))[0][0]).toBe('pass');
    expect(check([1], offerOf([admission({ tripCoverage: cover('L1') })], { coveredTripId: 'T' }))[0][0]).toBe('pass');
    expect(check([1], offerOf([admission({ tripCoverage: { coveredTripId: 'T' } })], { coveredTripId: 'T' })))
      .toEqual([['fail', name('leg 1'), 'neither the offer nor its admissions say the legs they cover (tripCoverage.coveredLegIds)']]);
  });

  test('the legs are the trip\'s timed legs, numbered from 1; the trip is the one the offer covers', () => {
    const withWalk = { trips: [{ id: 'OTHER', legs: [timed(7)] }, { id: 'T', legs: [timed(1), transfer(1), timed(2), { timedLeg: {} }, timed(3)] }] };
    expect(lib.checkCoveredLegs([2, 3], offerOf([admission({ tripCoverage: cover('L2', 'L3') })], cover('L2', 'W1', 'L3')), withWalk)[0].ok).toBe(true);
    // The trip named by the admissions when the offer names none; ids compared as text.
    const numbered = { trips: [{ id: 'T', legs: [{ ...timed(1), id: 1 }, { ...timed(2), id: 2 }] }] };
    expect(lib.checkCoveredLegs([2], { admissionOfferParts: [{ tripCoverage: { coveredTripId: 'T', coveredLegIds: ['2'] } }] }, numbered)[0].ok).toBe(true);
    expect(lib.checkCoveredLegs([1], { admissionOfferParts: [{ tripCoverage: { coveredTripId: 'T', coveredLegIds: [1] } }] }, numbered)[0].ok).toBe(true);
    expect(outcome(lib.checkCoveredLegs([1], offerOf([admission()]), { trips: [] })))
      .toEqual([['fail', 'Through ticket: the offer covers leg 1 of the trip, and no other', 'the answer does not hold the trip the offer covers, with its legs']]);
    expect(lib.checkCoveredLegs([1], { admissionOfferParts: [{}] }, answer)[0].message).toBe('the answer does not hold the trip the offer covers, with its legs');
    expect(lib.checkCoveredLegs([4], offerOf([admission()]), answer)[0].message).toBe('the trip of the answer has 3 legs');
    expect(lib.checkCoveredLegs([2], offerOf([admission()], cover('L1')), { trips: [{ id: 'T', legs: [timed(1)] }] })[0].message).toBe('the trip of the answer has 1 leg');
  });

  test('with sections asked, no leg covered lies outside them', () => {
    const name = 'Through ticket: the offer covers no leg outside the sections asked (requestedSections)';
    const sections = [{ startPlace: STN(2), endPlace: STN(4) }];
    const within = offerOf([admission({ tripCoverage: cover('L2', 'L3') })], cover('L2', 'L3'));
    expect(outcome(lib.checkWithinSections(sections, within, answer))).toEqual([['pass', name, '']]);
    expect(outcome(lib.checkWithinSections(sections, offerOf([admission()]), answer))).toEqual([['fail', name, 'leg 1 of the trip lies outside them']]);
    expect(lib.checkWithinSections([{ startPlace: STN(3), endPlace: STN(4) }], offerOf([admission()]), answer)[0].message).toBe('legs 1, 2 of the trip lie outside them');
    // Two sections; a place given as an object or as its reference; an admission that covers more than its offer says.
    expect(lib.checkWithinSections([{ startPlace: STN(1), endPlace: STN(2) }, { startPlace: { stopPlaceRef: STN(3) }, endPlace: STN(4) }],
      offerOf([admission({ tripCoverage: cover('L1', 'L3') })], cover('L1', 'L3')), answer)[0].ok).toBe(true);
    expect(lib.checkWithinSections(sections, offerOf([admission()], cover('L2', 'L3')), answer)[0].message).toBe('leg 1 of the trip lies outside them');
    // A leg whose ends are given as text, and a UIC code written without its zeros.
    const plain = { trips: [{ id: 'T', legs: [{ id: 'L1', timedLeg: { start: { stopPlaceRef: 'urn:uic:stn:1' }, end: { stopPlaceRef: 'urn:uic:stn:2' } } }] }] };
    expect(lib.checkWithinSections([{ startPlace: place(1), endPlace: place(2) }], offerOf([], cover('L1')), plain)[0].ok).toBe(true);
    // A trip that comes back to a stop place: a section ends at the first leg, from its start on, that reaches its end.
    const back = { trips: [{ id: 'T', legs: [timed(1), timed(2), { id: 'L3', timedLeg: { start: { stopPlaceRef: place(3) }, end: { stopPlaceRef: place(2) } } }] }] };
    expect(lib.checkWithinSections([{ startPlace: STN(3), endPlace: STN(2) }], offerOf([], cover('L3')), back)[0].ok).toBe(true);
    // A section against the trip, or off it, holds no leg.
    expect(lib.checkWithinSections([{ startPlace: STN(4), endPlace: STN(2) }], within, answer)[0].message).toBe('legs 2, 3 of the trip lie outside them');
    expect(lib.checkWithinSections([{ startPlace: STN(8), endPlace: STN(9) }, null], within, answer)[0].ok).toBe(false);
    // A section that starts off the trip holds no leg, even when its end is on it.
    expect(lib.checkWithinSections([{ startPlace: STN(8), endPlace: STN(3) }], offerOf([], cover('L1', 'L2')), answer)[0].message).toBe('legs 1, 2 of the trip lie outside them');
    // No section asked, no trip, or nothing that says the legs: not checked.
    expect(lib.checkWithinSections([], within, answer)).toEqual([]);
    expect(lib.checkWithinSections(null, within, answer)).toEqual([]);
    expect(lib.checkWithinSections(sections, within, {})).toEqual([]);
    expect(lib.checkWithinSections(sections, { tripCoverage: { coveredTripId: 'T' }, admissionOfferParts: [] }, answer)).toEqual([]);
  });

  test('the tags an offer carries: texts, once each, eight at most', () => {
    expect(lib.tagsOffered(offerOf([admission({ throughTicketTags: ['RESPLUS', 'B'] }), admission({ throughTicketTags: ['RESPLUS', 'C', '', 7, 'x'.repeat(121)] }), null, 'x']))).toEqual(['RESPLUS', 'B', 'C']);
    expect(lib.tagsOffered(offerOf([admission({ throughTicketTags: Array.from({ length: 12 }, (_, i) => `T${i}`) })]))).toHaveLength(8);
    for (const offer of [null, {}, offerOf([admission()]), offerOf([admission({ throughTicketTags: 'RESPLUS' })])]) expect(lib.tagsOffered(offer)).toEqual([]);
  });
});

describe('the booking', () => {
  const bookingOf = (admissions, applied) => ({ bookedOffers: [{ admissions, ...(applied === undefined ? {} : { appliedThroughTicketTags: applied }) }] });

  test('every booked admission states each condition expected, in the closed list of the version', () => {
    const booking = { bookedOffers: [
      { admissions: [{ id: 'B1', regulatoryConditions: ['EU_PRR', 'CIT_AJC'] }] },
      { admissions: [{ regulatoryConditions: ['EU_PRR'] }, null] },
    ] };
    expect(outcome(lib.bookingChecks(expecting({ conditions: ['EU_PRR', 'CIT_AJC'] }), null, booking, { osdmVersion: '3.7.0' }))).toEqual([
      ['pass', 'Through ticket: every booked admission states the regulatory condition EU_PRR', ''],
      ['fail', 'Through ticket: every booked admission states the regulatory condition CIT_AJC', 'booked admission 2 states EU_PRR'],
      ['fail', 'Through ticket: the regulatory conditions of the admissions booked are values of RegulatoryCondition in OSDM 3.7.0', 'booked admission B1: CIT_AJC (the list is closed: CIV, MD, EU_PRR)'],
    ]);
    expect(lib.bookingChecks(null, ['RESPLUS'], booking, { osdmVersion: '3.8.0' })).toEqual([]);
    expect(lib.bookingChecks(expecting({ conditions: ['EU_PRR'] }), null, {}, { osdmVersion: '3.8.0' })[0].message).toBe('there is no admission to read it from');
  });

  test('the booked offer says the tags the booking sent, and no other', () => {
    const name = 'Through ticket: the booked offer says the through-ticket tags it was booked with (RESPLUS)';
    const check = (applied, sent = ['RESPLUS']) => outcome(lib.bookingChecks(expecting({ tags: ['RESPLUS'] }), sent, bookingOf([{ id: 'B1' }], applied), { osdmVersion: '3.8.0' }));
    expect(check(['RESPLUS'])).toEqual([['pass', name, '']]);
    expect(check(undefined)).toEqual([['fail', name, 'appliedThroughTicketTags does not name RESPLUS']]);
    expect(check([])).toEqual([['fail', name, 'appliedThroughTicketTags does not name RESPLUS']]);
    expect(check(['RESPLUS', 'OTHER', 7])).toEqual([['fail', name, 'it names OTHER, a value that is not text, which the booking did not send']]);
    expect(check(['OTHER'])).toEqual([['fail', name, 'appliedThroughTicketTags does not name RESPLUS; it names OTHER, which the booking did not send']]);
    // Two booked offers: what they say together.
    const two = { bookedOffers: [{ appliedThroughTicketTags: ['A'] }, { appliedThroughTicketTags: ['B'] }] };
    expect(lib.bookingChecks(expecting({ tags: ['A'] }), ['A', 'B'], two, {})[0].ok).toBe(true);
    // No tag sent: the booked offer is held to none.
    expect(check(undefined, null)).toEqual([]);
    expect(check(undefined, [])).toEqual([]);
  });
});

describe('the sentence for a value the Test Framework does not declare', () => {
  test('a regulatory condition and a tag are named as what they are', () => {
    const scenario = { code: 'S1' };
    expect(lib.notDeclaredWarning(scenario, 'throughTicket:CIT_AJC')).toBe('[WARNING] Scenario "S1" expects the regulatory condition CIT_AJC on what it sells, which the Test Framework does not declare (Through tickets). The run will proceed; the provider may not state it. Declare it in the Test Framework, or change what the scenario expects of a through ticket.');
    expect(lib.notDeclaredWarning(scenario, 'throughTicket:RESPLUS')).toMatch(/expects the through-ticket tag RESPLUS on what it sells/);
    for (const field of ['currency:EUR', 'throughTicket', undefined, null, 7]) expect(lib.notDeclaredWarning(scenario, field)).toBe('');
  });

  test('the parser prints it among the others', () => {
    const parser = fs.readFileSync(path.join(LIB, 'scenarioParser.js'), 'utf8');
    expect(parser).toMatch(/directBookingWarning\(scenario, field\)\s+\|\| require\('\.\/throughTickets\.js'\)\.notDeclaredWarning\(scenario, field\) \|\| capabilityWarning\(scenario, field\)/);
  });
});

describe('the steps, with a stand-in Bruno', () => {
  let env;
  let results;
  let logs;
  beforeEach(() => {
    env = {};
    results = [];
    logs = [];
    global.bru = { getEnvVar: (k) => env[k], setEnvVar: (k, v) => { env[k] = v; } };
    global.test = (name, fn) => { try { fn(); results.push([name, 'pass']); } catch (e) { results.push([name, 'fail', e.message]); } };
    global.validationLogger = (line) => logs.push(line);
  });
  afterEach(() => { delete global.bru; delete global.test; });

  const warnings = () => logs.filter((l) => l.startsWith('[WARNING]'));

  test('the parser keeps what is expected and whether the tags are sent back, and forgets the tags of the sale before', () => {
    env.__throughTicketTags = '{"OLD":["X"]}';
    lib.setExpectations({ regulatoryConditions: 'EU_PRR', coveredLegs: [1], sendThroughTicketTags: true });
    expect(env).toEqual({ throughTicketExpectations: '{"conditions":["EU_PRR"],"tags":[],"coveredLegs":[1]}', sendThroughTicketTags: 'true', __throughTicketTags: null });
    lib.setExpectations({ sendThroughTicketTags: 'true' });
    expect(env).toEqual({ throughTicketExpectations: null, sendThroughTicketTags: 'true', __throughTicketTags: null });
    for (const value of [false, 'false', '', null, undefined, 1, 'yes']) {
      lib.setExpectations({ sendThroughTicketTags: value });
      expect([value, env.sendThroughTicketTags]).toEqual([value, 'false']);
    }
    lib.setExpectations(undefined);
    expect(env.sendThroughTicketTags).toBe('false');
  });

  test('a scenario that expects nothing has no check at the offer step and none at the booking', () => {
    const found = simulated([leg(STN(1), STN(2), 8, 9), leg(STN(2), STN(3), 10, 11, MERIDIAN.ref)]);
    lib.setExpectations({});
    lib.checkOfferChosen(found.response, found.offer);
    lib.checkBooking(booked(found).booking);
    expect(results).toEqual([]);
    expect(logs).toEqual([]);
    expect(env.__throughTicketTags).toBeNull();
  });

  test('a chain with a partner, as the simulator answers it: its own leg, under EU_PRR and the agreement', () => {
    const found = simulated([leg(STN(1), STN(2), 8, 9), leg(STN(2), STN(3), 10, 11, MERIDIAN.ref), leg(STN(3), STN(4), 12, 13, CITYBUS.ref)]);
    lib.setExpectations({ regulatoryConditions: ['EU_PRR', 'CIT_AJC'], coveredLegs: [1] });
    env.osdmVersion = '3.8.0';
    lib.checkOfferChosen(found.response, found.offer);
    const { request, booking } = booked(found);
    env.BookingRequest = JSON.stringify(request);
    lib.checkBooking(booking);
    expect(results).toEqual([
      ['Through ticket: every admission offered states the regulatory condition EU_PRR', 'pass'],
      ['Through ticket: every admission offered states the regulatory condition CIT_AJC', 'pass'],
      ['Through ticket: the regulatory conditions of the admissions offered are values of RegulatoryCondition in OSDM 3.8.0', 'pass'],
      ['Through ticket: the offer covers leg 1 of the trip\'s 3, and no other', 'pass'],
      ['Through ticket: every booked admission states the regulatory condition EU_PRR', 'pass'],
      ['Through ticket: every booked admission states the regulatory condition CIT_AJC', 'pass'],
      ['Through ticket: the regulatory conditions of the admissions booked are values of RegulatoryCondition in OSDM 3.8.0', 'pass'],
    ]);
    expect(warnings()).toEqual([]);
  });

  test('the same chain under OSDM 3.7 fails for the condition 3.7 does not list', () => {
    const found = simulated([leg(STN(1), STN(2), 8, 9), leg(STN(2), STN(3), 10, 11, MERIDIAN.ref)]);
    lib.setExpectations({ regulatoryConditions: ['EU_PRR'] });
    env.osdmVersion = '3.7.0';
    lib.checkOfferChosen(found.response, found.offer);
    expect(results.filter((r) => r[1] === 'fail')).toEqual([[
      'Through ticket: the regulatory conditions of the admissions offered are values of RegulatoryCondition in OSDM 3.7.0', 'fail',
      expect.stringMatching(/: CIT_AJC \(the list is closed: CIV, MD, EU_PRR\)$/),
    ]]);
  });

  test('the sections asked, as the simulator answers them: the legs of the section, and no leg outside', () => {
    const legs = [leg(STN(11), STN(2), 8, 9), leg(STN(2), STN(3), 10, 11), leg(STN(3), STN(4), 12, 13)];
    const sections = [{ startPlace: { objectType: 'StopPlaceRef', stopPlaceRef: STN(2) }, endPlace: { objectType: 'StopPlaceRef', stopPlaceRef: STN(4) } }];
    const found = simulated(legs, { requestedSections: sections });
    lib.setExpectations({ regulatoryConditions: ['EU_PRR'], coveredLegs: [2, 3] });
    env.requestedSections = JSON.stringify([{ startPlace: STN(2), endPlace: STN(4) }]);
    lib.checkOfferChosen(found.response, found.offer);
    expect(results.slice(2)).toEqual([
      ['Through ticket: the offer covers legs 2, 3 of the trip\'s 3, and no other', 'pass'],
      ['Through ticket: the offer covers no leg outside the sections asked (requestedSections)', 'pass'],
    ]);
    // The whole trip offered where a section was asked: both checks fail.
    results = [];
    lib.checkOfferChosen(found.response, simulated(legs).offer);
    expect(results.slice(2).map((r) => r.slice(1))).toEqual([
      ['fail', 'the offer covers legs 1, 2, 3; its admissions cover legs 1, 2, 3'],
      ['fail', 'leg 1 of the trip lies outside them'],
    ]);
  });

  test('a tag, as the simulator answers it: kept under the offer\'s id, sent back, and said by the booked offer', () => {
    const found = simulated([leg(STN(12), STN(2), 8, 9), leg(STN(2), STN(3), 10, 11)]);
    lib.setExpectations({ throughTicketTags: ['RESPLUS'], coveredLegs: [1, 2], sendThroughTicketTags: true });
    lib.checkOfferChosen(found.response, found.offer);
    expect(JSON.parse(env.__throughTicketTags)).toEqual({ [found.offer.offerId]: ['RESPLUS'] });
    const selections = [{ offerId: found.offer.offerId, passengerRefs: ['00001'] }, { offerId: 'ANOTHER', passengerRefs: ['00001'] }];
    expect(lib.addTagsToSelections(selections)).toEqual(['RESPLUS']);
    expect(selections).toEqual([{ offerId: found.offer.offerId, passengerRefs: ['00001'], throughTicketTags: ['RESPLUS'] }, { offerId: 'ANOTHER', passengerRefs: ['00001'] }]);
    expect(logs.filter((l) => l.includes('sends back the tags offered (RESPLUS)'))).toHaveLength(1);
    const { request, booking } = booked(found, { throughTicketTags: selections[0].throughTicketTags });
    env.BookingRequest = JSON.stringify(request);
    lib.checkBooking(booking);
    expect(results).toEqual([
      ['Through ticket: every admission offered carries the through-ticket tag RESPLUS', 'pass'],
      ['Through ticket: the through-ticket tags of the admissions offered are non-empty texts', 'pass'],
      ['Through ticket: the offer covers legs 1, 2 of the trip\'s 2, and no other', 'pass'],
      ['Through ticket: the booked offer says the through-ticket tags it was booked with (RESPLUS)', 'pass'],
    ]);
    expect(warnings()).toEqual([]);
  });

  test('the simulator\'s wrong variant, a booked offer that does not say its tag, fails that check alone', () => {
    const found = simulated([leg(STN(12), STN(2), 8, 9)]);
    lib.setExpectations({ throughTicketTags: ['RESPLUS'], sendThroughTicketTags: true });
    lib.checkOfferChosen(found.response, found.offer);
    const { request, booking } = booked(found, { throughTicketTags: ['RESPLUS'] }, 'Simvariant-Wrong-Through-Tags-Lost');
    env.BookingRequest = JSON.stringify(request);
    results = [];
    lib.checkBooking(booking);
    expect(results).toEqual([['Through ticket: the booked offer says the through-ticket tags it was booked with (RESPLUS)', 'fail', 'appliedThroughTicketTags does not name RESPLUS']]);
  });

  test('without the switch no tag is kept or sent, the booked offer is held to none, and a line says so', () => {
    const found = simulated([leg(STN(12), STN(2), 8, 9)]);
    lib.setExpectations({ throughTicketTags: ['RESPLUS'] });
    lib.checkOfferChosen(found.response, found.offer);
    expect(env.__throughTicketTags).toBeNull();
    const selections = [{ offerId: found.offer.offerId }];
    expect(lib.addTagsToSelections(selections)).toEqual([]);
    expect(selections).toEqual([{ offerId: found.offer.offerId }]);
    // Tags left by something else are not sent either.
    env.__throughTicketTags = JSON.stringify({ [found.offer.offerId]: ['RESPLUS'] });
    expect(lib.addTagsToSelections(selections)).toEqual([]);
    expect(selections).toEqual([{ offerId: found.offer.offerId }]);
    env.__throughTicketTags = null;
    env.BookingRequest = JSON.stringify({ offers: selections });
    results = [];
    lib.checkBooking({ bookedOffers: [{ admissions: [], appliedThroughTicketTags: ['RESPLUS'] }] });
    expect(results).toEqual([]);
    expect(logs.filter((l) => l.startsWith('[INFO]'))).toEqual([expect.stringMatching(/the booking request named no tag .*; the booked offer says RESPLUS\.$/)]);
    logs = [];
    env.BookingRequest = undefined;
    lib.checkBooking({ bookedOffers: [{}] });
    expect(logs).toEqual([expect.stringMatching(/the booked offer says none\.$/)]);
    // A scenario that expects no tag gets no such line.
    lib.setExpectations({ regulatoryConditions: ['EU_PRR'] });
    logs = [];
    lib.checkBooking({ bookedOffers: [{ admissions: [{ regulatoryConditions: ['EU_PRR'] }] }] });
    expect(logs).toEqual([]);
  });

  test('the switch alone sends back whatever tags the offer carries, with no check', () => {
    const found = simulated([leg(STN(12), STN(2), 8, 9)]);
    lib.setExpectations({ sendThroughTicketTags: true });
    lib.checkOfferChosen(found.response, found.offer);
    lib.keepTagsToSend(null);
    const selections = [{ offerId: found.offer.offerId }];
    lib.addTagsToSelections(selections);
    expect(selections[0].throughTicketTags).toEqual(['RESPLUS']);
    env.BookingRequest = JSON.stringify({ offers: selections });
    lib.checkBooking({ bookedOffers: [{}] });
    expect(results).toEqual([]);
  });

  test('an offer without a tag, or without an id, keeps nothing; a second offer is kept beside the first', () => {
    env.sendThroughTicketTags = 'true';
    expect(lib.keepOfferedTags({ offerId: 'O1', admissionOfferParts: [{}] })).toEqual({});
    expect(lib.keepOfferedTags({ admissionOfferParts: [{ throughTicketTags: ['A'] }] })).toEqual({});
    expect(lib.keepOfferedTags({ offerId: 7, admissionOfferParts: [{ throughTicketTags: ['A'] }] })).toEqual({});
    expect(env.__throughTicketTags).toBeUndefined();
    lib.keepOfferedTags({ offerId: 'OUT', admissionOfferParts: [{ throughTicketTags: ['A'] }] });
    lib.keepTagsToSend({ offerId: 'IN', admissionOfferParts: [{ throughTicketTags: ['B', 'A'] }] });
    expect(JSON.parse(env.__throughTicketTags)).toEqual({ OUT: ['A'], IN: ['B', 'A'] });
    const selections = [{ offerId: 'OUT' }, { offerId: 'IN' }, { offerId: 'NONE' }, null];
    // A tag two selections name is said once.
    expect(lib.addTagsToSelections(selections)).toEqual(['A', 'B']);
    expect(selections).toEqual([{ offerId: 'OUT', throughTicketTags: ['A'] }, { offerId: 'IN', throughTicketTags: ['B', 'A'] }, { offerId: 'NONE' }, null]);
    // What is kept is read again as texts; a value that is not the kept map is none.
    for (const kept of ['not json', '[]', '"x"', { OUT: 'A' }]) {
      env.__throughTicketTags = kept;
      const again = [{ offerId: 'OUT' }];
      lib.addTagsToSelections(again);
      expect([kept, again]).toEqual([kept, [{ offerId: 'OUT' }]]);
    }
    env.__throughTicketTags = 'not json';
    lib.keepOfferedTags({ offerId: 'O2', admissionOfferParts: [{ throughTicketTags: ['Z'] }] });
    expect(JSON.parse(env.__throughTicketTags)).toEqual({ O2: ['Z'] });
    expect(lib.addTagsToSelections(undefined)).toEqual([]);
  });

  test('a tag OSDM does not list is a warning line of the run, never a failed check', () => {
    lib.setExpectations({ throughTicketTags: ['LOCAL'] });
    lib.checkOfferChosen(answer, offerOf([admission({ throughTicketTags: ['LOCAL'] })]));
    expect(results.filter((r) => r[1] === 'fail')).toEqual([]);
    expect(warnings()).toEqual([expect.stringMatching(/^\[WARNING\] Through ticket: a tag outside the values OSDM lists: LOCAL is not one of the ThroughTicketTag values/)]);
  });

  test('an offer that is not an object is not read; what was kept of the expectations is read again as it must be', () => {
    lib.setExpectations({ regulatoryConditions: ['EU_PRR'], sendThroughTicketTags: true });
    for (const offer of [null, undefined, 'x', []]) lib.checkOfferChosen(answer, offer);
    expect(results).toEqual([]);
    for (const kept of ['not json', '[]', '', undefined]) {
      env.throughTicketExpectations = kept;
      lib.checkOfferChosen(answer, offerOf([admission()]));
      lib.checkBooking({});
      expect([kept, results]).toEqual([kept, []]);
    }
    // Kept as an object (an engine that keeps values as they are): read as it is.
    env.throughTicketExpectations = { conditions: ['EU_PRR'], tags: 7, coveredLegs: null };
    lib.checkOfferChosen(answer, offerOf([admission({ regulatoryConditions: ['EU_PRR'] })]));
    expect(results.map((r) => r[1])).toEqual(['pass', 'pass']);
  });
});

describe('where the steps call it', () => {
  const read = (...p) => fs.readFileSync(path.join(COLLECTION, ...p), 'utf8');

  test('01 checks the offer chosen after its currency; 01b keeps the inbound offer\'s tags', () => {
    expect(read('02-Common Requests', '01. POST Get Offer.yml')).toMatch(/offers\.js"\)\.checkOfferCurrency\(jsonData\);\n(\s+\/\/[^\n]*\n)+\s+require\(bru\.getEnvVar\("library_base"\) \+ "offers\.js"\)\.checkOfferThroughTicket\(jsonData\);/);
    expect(read('02-Common Requests', '01b. POST Get Return Offer.yml')).toMatch(/displayOfferResponse\(jsonData\);\n(\s+\/\/[^\n]*\n)+\s+require\(bru\.getEnvVar\("library_base"\) \+ "offers\.js"\)\.keepReturnOfferThroughTicketTags\(\);/);
    const offers = read('library-bruno', 'offers.js');
    expect(offers).toMatch(/function checkOfferThroughTicket\(jsonData\) \{\n\s+require\('\.\/throughTickets\.js'\)\.checkOfferChosen\(jsonData, chosenOffer\(\)\);/);
    expect(offers).toMatch(/function keepReturnOfferThroughTicketTags\(\) \{\n\s+require\('\.\/throughTickets\.js'\)\.keepTagsToSend\(chosenOffer\(\)\);/);
    const exported = require(path.join(LIB, 'offers.js'));
    expect(typeof exported.checkOfferThroughTicket).toBe('function');
    expect(typeof exported.keepReturnOfferThroughTicketTags).toBe('function');
  });

  test('the parser, the two reset lists, the booking request and the booking stage', () => {
    const parser = read('library-bruno', 'scenarioParser.js');
    expect(parser).toMatch(/function setSaleExpectations\(scenario\) \{[\s\S]*?require\('\.\/throughTickets\.js'\)\.setExpectations\(scenario\);\n\}/);
    for (const text of [parser, read('opencollection.yml')]) {
      expect(text).toContain('"__directBookingSpec", "throughTicketExpectations", "sendThroughTicketTags", "__throughTicketTags",');
    }
    expect(read('library-bruno', 'requestsBuilder.js')).toMatch(/offers\.push\(offer\);\n {2}\}\n(\s+\/\/[^\n]*\n)+ {2}require\('\.\/throughTickets\.js'\)\.addTagsToSelections\(offers\);/);
    expect(read('library-bruno', 'bookings.js')).toMatch(/keepFirstBookedOffer\(booking\);\n(\s+\/\/[^\n]*\n)+ {2}if \(isCreateBookingStep\(\)\) require\('\.\/throughTickets\.js'\)\.checkBooking\(booking\);/);
  });

  test('the data file schema names the four fields of a scenario', () => {
    const schema = JSON.parse(read('json_validator', 'datafile.schema.json'));
    const fields = schema.properties.scenarios.items.properties;
    for (const name of ['regulatoryConditions', 'throughTicketTags']) {
      expect([name, fields[name].type, fields[name].maxItems]).toEqual([name, ['array', 'string', 'null'], 8]);
    }
    expect(fields.sendThroughTicketTags.enum).toEqual([true, false, 'true', 'false', '', null]);
    expect(fields.coveredLegs.type).toEqual(['array', 'string', 'null']);
    for (const name of ['regulatoryConditions', 'throughTicketTags', 'sendThroughTicketTags', 'coveredLegs']) expect(fields[name].description).toMatch(/^Through tickets \(#1643\)/);
  });
});
