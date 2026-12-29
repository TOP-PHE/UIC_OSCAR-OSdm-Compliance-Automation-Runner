// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

// #1643: through tickets, as OSDM already holds them: partner carriers, the
// legs a provider sells of a trip, regulatory conditions, and through-ticket
// tags sent back at booking.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { checkProvider } = require('../src/config');
const { buildOfferCollection } = require('../src/osdm/offers');
const { createBooking } = require('../src/osdm/bookings');
const throughTickets = require('../src/osdm/throughTickets');
const { PROVIDERS_DIR, loadAllProviders, offerRequest, bookingRequest, startSimulator, tokenFor, call, SECRETS } = require('./helpers');

const providers = loadAllProviders();
const gamma = providers.get('gamma');
const NOW = Date.parse('2026-11-02T09:00:00Z');
const RULES = gamma.throughTickets;
const [MERIDIAN, CITYBUS] = RULES.partners;
const STN = (n) => `urn:uic:stn:00000${String(n).padStart(2, '0')}`;

// A leg of a trip specification: from, to, the hours it leaves and arrives, and its carrier (the provider's own when none).
function leg(from, to, startHour, endHour, carrierRef) {
  const at = (hour) => `2026-11-20T${String(hour).padStart(2, '0')}:00:00+01:00`;
  const service = { vehicleNumbers: [String(100 + startHour)] };
  if (carrierRef) service.carriers = [{ ref: carrierRef }];
  return {
    timedLeg: {
      start: { stopPlaceRef: { objectType: 'StopPlaceRef', stopPlaceRef: from }, serviceDeparture: { timetabledTime: at(startHour) } },
      end: { stopPlaceRef: { objectType: 'StopPlaceRef', stopPlaceRef: to }, serviceArrival: { timetabledTime: at(endHour) } },
      service,
    },
  };
}

function specified(legs, more = {}) {
  const request = offerRequest({ tripSpecifications: [{ legs }], ...more });
  delete request.tripSearchCriteria;
  return request;
}

const section = (from, to) => ({ startPlace: { objectType: 'StopPlaceRef', stopPlaceRef: from }, endPlace: { objectType: 'StopPlaceRef', stopPlaceRef: to } });

// Three legs of the provider's own, from the regulated stop place.
const ownThree = (from = RULES.regulatedFrom) => [leg(from, STN(2), 8, 9), leg(STN(2), STN(3), 10, 11), leg(STN(3), STN(4), 12, 13)];
// The provider's leg, then the partner's with an agreement, then the bus.
const chain = () => [leg(STN(1), STN(2), 8, 9), leg(STN(2), STN(3), 10, 11, MERIDIAN.ref), leg(STN(3), STN(4), 12, 13, CITYBUS.ref)];

function offered(request, provider = gamma) {
  const { response, remembered } = buildOfferCollection(request, provider, NOW);
  return { response, remembered, trip: response.trips[0], offer: response.offers[0], byId: new Map(remembered.map((e) => [e.offer.offerId, e])) };
}

function book(found, selectionMore = {}, lastName = 'Example', provider = gamma) {
  const request = bookingRequest(found.offer);
  Object.assign(request.offers[0], selectionMore);
  request.passengerSpecifications[0].detail.lastName = lastName;
  return createBooking(request, (id) => found.byId.get(id), provider, NOW);
}

const refusalOf = (fn) => { try { fn(); } catch (err) { return err; } return null; };

test('every provider holds the same through-ticket rules, and they are read from OSDM 3.8', () => {
  for (const key of ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'eta', 'zeta']) {
    assert.deepEqual(providers.get(key).throughTickets, RULES, key);
  }
  assert.equal(providers.get('plain').throughTickets, undefined);
  assert.deepEqual(RULES, {
    regulatedFrom: STN(11),
    taggedFrom: STN(12),
    tag: 'RESPLUS',
    partners: [
      { ref: 'urn:x_osdm_simulator:carrier:meridian', name: 'Meridian Rail (simulated partner)', agreement: 'CIT_AJC' },
      { ref: 'urn:x_osdm_simulator:carrier:citybus', name: 'Citybus (simulated urban bus)', mode: 'BUS' },
    ],
  });
  // The partners are carriers of their own: none is a provider's.
  const own = [...providers.values()].map((p) => p.carrier.ref);
  for (const partner of RULES.partners) assert.equal(own.includes(partner.ref), false, partner.ref);
});

test('a leg that names a partner is run by it, in its own mode; any other leg is the provider\'s', () => {
  const { trip } = offered(specified([...chain(), leg(STN(4), STN(5), 14, 15, 'urn:x_osdm_simulator:carrier:unknown')]));
  const services = trip.legs.map((l) => l.timedLeg.service);
  assert.deepEqual(services.map((s) => s.carriers), [
    [{ ref: gamma.carrier.ref, name: gamma.carrier.name }],
    [{ ref: MERIDIAN.ref, name: MERIDIAN.name }],
    [{ ref: CITYBUS.ref, name: CITYBUS.name }],
    [{ ref: gamma.carrier.ref, name: gamma.carrier.name }],
  ]);
  assert.deepEqual(services.map((s) => s.mode.ptMode), ['TRAIN', 'TRAIN', 'BUS', 'TRAIN']);
});

test('of a trip with a partner\'s leg the provider offers its own legs, under EU_PRR and the agreement of the partner next to them', () => {
  const { trip, response } = offered(specified(chain()));
  const [first] = trip.legs;
  assert.ok(response.offers.length > 0);
  for (const offer of response.offers) {
    assert.deepEqual(offer.tripCoverage, { coveredTripId: trip.id, coveredLegIds: [first.id] });
    for (const part of offer.admissionOfferParts) {
      assert.deepEqual(part.tripCoverage, { coveredTripId: trip.id, coveredLegIds: [first.id] });
      assert.deepEqual(part.products.map((p) => p.legIds), [[first.id]]);
      assert.deepEqual(part.regulatoryConditions, ['EU_PRR', 'CIT_AJC']);
      assert.equal(part.throughTicketTags, undefined);
      // Valid for the leg sold, not for the whole trip.
      assert.equal(part.validFrom, first.timedLeg.start.serviceDeparture.timetabledTime);
      assert.equal(part.validUntil, first.timedLeg.end.serviceArrival.timetabledTime);
    }
  }
  // The trip itself is answered whole.
  assert.equal(trip.legs.length, 3);
});

test('the price is the price of the part sold', () => {
  const whole = offered(specified([leg(STN(1), STN(2), 8, 9)])).offer;
  const part = offered(specified(chain())).offer;
  assert.equal(part.offerSummary.minimalPrice.amount, whole.offerSummary.minimalPrice.amount);
  assert.equal(part.admissionOfferParts[0].price.amount, whole.admissionOfferParts[0].price.amount);
});

test('a partner without an agreement gives no condition of its own; one that is not next to a leg sold gives none either', () => {
  // The provider's leg, then the bus: EU_PRR alone.
  const bus = offered(specified([leg(STN(1), STN(2), 8, 9), leg(STN(2), STN(3), 10, 11, CITYBUS.ref)])).offer;
  assert.deepEqual(bus.admissionOfferParts[0].regulatoryConditions, ['EU_PRR']);
  // The provider's leg, the bus, then the partner with an agreement: the agreement's leg is not next to the leg sold.
  const far = offered(specified([leg(STN(1), STN(2), 8, 9), leg(STN(2), STN(3), 10, 11, CITYBUS.ref), leg(STN(3), STN(4), 12, 13, MERIDIAN.ref)])).offer;
  assert.deepEqual(far.admissionOfferParts[0].regulatoryConditions, ['EU_PRR']);
  // The partner's leg between two of the provider's: both are sold, in one admission, and the agreement is named once.
  const { trip, offer } = offered(specified([leg(STN(1), STN(2), 8, 9), leg(STN(2), STN(3), 10, 11, MERIDIAN.ref), leg(STN(3), STN(4), 12, 13)]));
  assert.deepEqual(offer.admissionOfferParts[0].tripCoverage.coveredLegIds, [trip.legs[0].id, trip.legs[2].id]);
  assert.deepEqual(offer.admissionOfferParts[0].regulatoryConditions, ['EU_PRR', 'CIT_AJC']);
});

test('a trip of partners only gets no offer, and the trip is still answered', () => {
  const { response } = offered(specified([leg(STN(1), STN(2), 8, 9, MERIDIAN.ref), leg(STN(2), STN(3), 10, 11, CITYBUS.ref)]));
  assert.deepEqual(response.offers, []);
  assert.equal(response.trips.length, 1);
});

test('a trip from the regulated stop place is sold whole under EU_PRR', () => {
  const { trip, offer } = offered(specified(ownThree()));
  assert.deepEqual(offer.tripCoverage.coveredLegIds, trip.legs.map((l) => l.id));
  for (const part of offer.admissionOfferParts) {
    assert.deepEqual(part.regulatoryConditions, ['EU_PRR']);
    assert.equal(part.throughTicketTags, undefined);
  }
  // Each admission has a list of its own.
  const parts = offered(specified(ownThree(), { anonymousPassengerSpecifications: [{ externalRef: '00001', type: 'PERSON' }, { externalRef: '00002', type: 'PERSON' }] })).offer.admissionOfferParts;
  assert.equal(parts.length, 2);
  assert.notEqual(parts[0].regulatoryConditions, parts[1].regulatoryConditions);
});

test('with requested sections, the provider offers the legs of the sections asked', () => {
  const { trip, offer } = offered(specified(ownThree(), { requestedSections: [section(STN(2), STN(4))] }));
  const [, second, third] = trip.legs;
  assert.deepEqual(offer.tripCoverage.coveredLegIds, [second.id, third.id]);
  for (const part of offer.admissionOfferParts) {
    assert.deepEqual(part.tripCoverage.coveredLegIds, [second.id, third.id]);
    assert.deepEqual(part.regulatoryConditions, ['EU_PRR']);
    assert.equal(part.validFrom, second.timedLeg.start.serviceDeparture.timetabledTime);
  }
  // Two sections: the legs of both.
  const both = offered(specified(ownThree(), { requestedSections: [section(RULES.regulatedFrom, STN(2)), section(STN(3), STN(4))] }));
  assert.deepEqual(both.offer.tripCoverage.coveredLegIds, [both.trip.legs[0].id, both.trip.legs[2].id]);
  // A section and a partner's leg: the provider's legs of the section.
  const mixed = offered(specified(chain(), { requestedSections: [section(STN(1), STN(3))] }));
  assert.deepEqual(mixed.offer.tripCoverage.coveredLegIds, [mixed.trip.legs[0].id]);
});

test('sections that hold no leg the provider sells give no offer', () => {
  // A section that is not on the trip, one that runs against it, one that ends off it, and one that starts off it.
  for (const sections of [[section(STN(7), STN(8))], [section(STN(3), STN(2))], [section(RULES.regulatedFrom, STN(9))], [section(STN(7), STN(3))]]) {
    assert.deepEqual(offered(specified(ownThree(), { requestedSections: sections })).response.offers, [], JSON.stringify(sections));
  }
  assert.deepEqual(offered(specified(chain(), { requestedSections: [section(STN(2), STN(3))] })).response.offers, []);
});

test('a trip that is not a through trip is answered as before, whatever sections are asked', () => {
  const legs = () => [leg(STN(1), STN(2), 8, 9), leg(STN(2), STN(3), 10, 11)];
  const plainOffer = offered(specified(legs()));
  const withSections = offered(specified(legs(), { requestedSections: [section(STN(2), STN(3))] }));
  assert.deepEqual(withSections.offer.tripCoverage.coveredLegIds, withSections.trip.legs.map((l) => l.id));
  assert.equal(withSections.offer.offerSummary.minimalPrice.amount, plainOffer.offer.offerSummary.minimalPrice.amount);
  for (const part of withSections.offer.admissionOfferParts) {
    assert.equal(part.regulatoryConditions, undefined);
    assert.equal(part.throughTicketTags, undefined);
  }
});

test('a return: each direction is sold for the legs the provider sells of it', () => {
  const outbound = offered(specified(chain()));
  const tripsById = new Map(outbound.response.trips.map((t) => [t.id, t]));
  const request = offerRequest({ tripSpecifications: [{ legs: [leg(STN(4), STN(1), 16, 17)], returnSearchParameters: { outboundTripIds: [outbound.trip.id] } }] });
  delete request.tripSearchCriteria;
  const { response } = buildOfferCollection(request, gamma, NOW, { trip: (id) => tripsById.get(id) });
  const [pair] = response.offers;
  const inbound = response.trips.find((t) => t.id !== outbound.trip.id);
  // The outbound direction: the provider's leg of it. The inbound one, its own: whole.
  assert.deepEqual(pair.tripCoverage, { coveredTripId: outbound.trip.id, coveredLegIds: [outbound.trip.legs[0].id] });
  assert.deepEqual(pair.inboundTripCoverage, { coveredTripId: inbound.id, coveredLegIds: inbound.legs.map((l) => l.id) });
  const out = pair.admissionOfferParts.filter((p) => p.tripCoverage.coveredTripId === outbound.trip.id);
  const back = pair.admissionOfferParts.filter((p) => p.tripCoverage.coveredTripId === inbound.id);
  assert.equal(out.length, 1);
  assert.equal(back.length, 1);
  assert.deepEqual(out[0].regulatoryConditions, ['EU_PRR', 'CIT_AJC']);
  assert.equal(back[0].regulatoryConditions, undefined);
  // A return whose outbound trip is one of partners only gets no offer.
  const partners = offered(specified([leg(STN(1), STN(2), 8, 9, MERIDIAN.ref)]));
  const none = offerRequest({ tripSpecifications: [{ legs: [leg(STN(2), STN(1), 16, 17)], returnSearchParameters: { outboundTripIds: [partners.trip.id] } }] });
  delete none.tripSearchCriteria;
  assert.deepEqual(buildOfferCollection(none, gamma, NOW, { trip: () => partners.trip }).response.offers, []);
});

test('a trip from the tagged stop place carries the tag; a booking sends it back and the booked offer says it', () => {
  const found = offered(specified([leg(RULES.taggedFrom, STN(2), 8, 9), leg(STN(2), STN(3), 10, 11)]));
  for (const part of found.offer.admissionOfferParts) {
    assert.deepEqual(part.throughTicketTags, ['RESPLUS']);
    assert.equal(part.regulatoryConditions, undefined);
  }
  assert.deepEqual(throughTickets.tagsOffered(found.offer), ['RESPLUS']);
  const booking = book(found, { throughTicketTags: ['RESPLUS'] });
  assert.deepEqual(booking.bookedOffers[0].appliedThroughTicketTags, ['RESPLUS']);
  // The tag is the offer's, never the booked admission's.
  for (const admission of booking.bookedOffers[0].admissions) assert.equal(admission.throughTicketTags, undefined);
});

test('a booking that leaves the tag out is refused, and so is one that names a tag the offer does not carry', () => {
  const found = offered(specified([leg(RULES.taggedFrom, STN(2), 8, 9)]));
  for (const selection of [{}, { throughTicketTags: [] }, { throughTicketTags: null }]) {
    const missing = refusalOf(() => book(found, selection));
    assert.equal(missing?.status, 400, JSON.stringify(selection));
    assert.equal(missing.code, 'THROUGH_TICKET_TAGS_MISSING');
    assert.match(missing.detail, /RESPLUS/);
    assert.deepEqual(missing.extra.pointers, [{ requestPointer: '#/offers/0/throughTicketTags' }]);
  }
  const other = refusalOf(() => book(found, { throughTicketTags: ['RESPLUS', 'OTHER'] }));
  assert.equal(other?.code, 'THROUGH_TICKET_TAG_NOT_OFFERED');
  // What is sent is not written back.
  assert.doesNotMatch(other.detail, /OTHER/);
  // An offer without a tag refuses one too.
  const untagged = offered(specified(ownThree()));
  assert.equal(refusalOf(() => book(untagged, { throughTicketTags: ['RESPLUS'] }))?.code, 'THROUGH_TICKET_TAG_NOT_OFFERED');
  assert.equal(book(untagged).bookedOffers[0].appliedThroughTicketTags, undefined);
});

test('tags that cannot be read are refused before anything is booked', () => {
  const found = offered(specified([leg(RULES.taggedFrom, STN(2), 8, 9)]));
  const unreadable = ['RESPLUS', '', 0, false, { throughTicketTags: 'RESPLUS' }, [1], [''], ['x'.repeat(121)], new Array(9).fill('RESPLUS')];
  for (const value of unreadable) {
    const err = refusalOf(() => book(found, { throughTicketTags: value }));
    assert.equal(err?.code, 'VALIDATION_ERROR', JSON.stringify(value).slice(0, 40));
    assert.equal(err.status, 400);
  }
});

test('a booked admission keeps its regulatory conditions, in a list of its own', () => {
  const found = offered(specified(chain()));
  const booking = book(found);
  const [admission] = booking.bookedOffers[0].admissions;
  assert.deepEqual(admission.regulatoryConditions, ['EU_PRR', 'CIT_AJC']);
  assert.notEqual(admission.regulatoryConditions, found.offer.admissionOfferParts[0].regulatoryConditions);
  assert.deepEqual(admission.tripCoverage.coveredLegIds, [found.trip.legs[0].id]);
  // The booking holds the whole trip, partner legs included.
  assert.equal(booking.trips[0].legs.length, 3);
  assert.equal(booking.bookedOffers[0].appliedThroughTicketTags, undefined);
});

test('the wrong variant books without saying the tag', () => {
  const found = offered(specified([leg(RULES.taggedFrom, STN(2), 8, 9)]));
  const booking = book(found, { throughTicketTags: ['RESPLUS'] }, 'Simvariant-Wrong-Through-Tags-Lost');
  assert.equal(booking.bookedOffers[0].appliedThroughTicketTags, undefined);
  // The request is still held to the tag.
  assert.equal(refusalOf(() => book(found, {}, 'Simvariant-Wrong-Through-Tags-Lost'))?.code, 'THROUGH_TICKET_TAGS_MISSING');
});

test('the part sold is priced from its first stop place to its last', () => {
  const part = offered(specified(ownThree(), { requestedSections: [section(STN(2), STN(4))] })).offer;
  const alone = offered(specified([leg(STN(2), STN(3), 10, 11), leg(STN(3), STN(4), 12, 13)])).offer;
  const whole = offered(specified(ownThree())).offer;
  assert.equal(part.offerSummary.minimalPrice.amount, alone.offerSummary.minimalPrice.amount);
  assert.notEqual(part.offerSummary.minimalPrice.amount, whole.offerSummary.minimalPrice.amount);
  // The other end: the first two legs of three.
  const start = offered(specified(ownThree(), { requestedSections: [section(RULES.regulatedFrom, STN(3))] })).offer;
  const startAlone = offered(specified([leg(RULES.regulatedFrom, STN(2), 8, 9), leg(STN(2), STN(3), 10, 11)])).offer;
  assert.equal(start.offerSummary.minimalPrice.amount, startAlone.offerSummary.minimalPrice.amount);
  assert.notEqual(start.offerSummary.minimalPrice.amount, whole.offerSummary.minimalPrice.amount);
});

test('a section is read along the trip: on a trip that comes back to a stop place, from the leg that leaves its start', () => {
  const loop = [leg(RULES.regulatedFrom, STN(2), 8, 9), leg(STN(2), STN(3), 10, 11), leg(STN(3), STN(2), 12, 13)];
  const { trip, offer } = offered(specified(loop, { requestedSections: [section(STN(3), STN(2))] }));
  assert.deepEqual(offer.tripCoverage.coveredLegIds, [trip.legs[2].id]);
});

test('a partner before the leg sold counts as one after it, and an agreement is named once', () => {
  const before = offered(specified([leg(STN(1), STN(2), 8, 9, MERIDIAN.ref), leg(STN(2), STN(3), 10, 11)]));
  assert.deepEqual(before.offer.tripCoverage.coveredLegIds, [before.trip.legs[1].id]);
  assert.deepEqual(before.offer.admissionOfferParts[0].regulatoryConditions, ['EU_PRR', 'CIT_AJC']);
  const around = offered(specified([leg(STN(1), STN(2), 8, 9, MERIDIAN.ref), leg(STN(2), STN(3), 10, 11), leg(STN(3), STN(4), 12, 13, MERIDIAN.ref)]));
  assert.deepEqual(around.offer.admissionOfferParts[0].regulatoryConditions, ['EU_PRR', 'CIT_AJC']);
});

test('of two trips asked together, the one that is not sold takes nothing from the other', () => {
  const sold = [leg(STN(3), STN(4), 8, 9)];
  const alone = offered(specified(sold));
  const request = offerRequest({ tripSpecifications: [{ legs: [leg(STN(1), STN(2), 8, 9, MERIDIAN.ref)] }, { legs: sold }] });
  delete request.tripSearchCriteria;
  const { response } = buildOfferCollection(request, gamma, NOW);
  assert.equal(response.trips.length, 2);
  assert.equal(response.offers.length, alone.response.offers.length);
  for (const offer of response.offers) assert.equal(offer.tripCoverage.coveredTripId, response.trips[1].id);
});

test('a return whose inbound trip has a partner\'s leg is sold for the provider\'s legs of it', () => {
  const outbound = offered(specified([leg(STN(1), STN(4), 8, 9)]));
  const request = offerRequest({ tripSpecifications: [{
    legs: [leg(STN(4), STN(3), 16, 17), leg(STN(3), STN(1), 18, 19, MERIDIAN.ref)],
    returnSearchParameters: { outboundTripIds: [outbound.trip.id] },
  }] });
  delete request.tripSearchCriteria;
  const { response } = buildOfferCollection(request, gamma, NOW, { trip: () => outbound.trip });
  const [pair] = response.offers;
  const inbound = response.trips.find((t) => t.id !== outbound.trip.id);
  assert.deepEqual(pair.tripCoverage.coveredLegIds, outbound.trip.legs.map((l) => l.id));
  assert.deepEqual(pair.inboundTripCoverage, { coveredTripId: inbound.id, coveredLegIds: [inbound.legs[0].id] });
  const back = pair.admissionOfferParts.filter((p) => p.tripCoverage.coveredTripId === inbound.id);
  assert.deepEqual(back.map((p) => p.regulatoryConditions), [['EU_PRR', 'CIT_AJC']]);
  assert.deepEqual(back.map((p) => p.tripCoverage.coveredLegIds), [[inbound.legs[0].id]]);
});

test('the tag sent eight times is one tag; a refusal names the selection it is about', () => {
  const found = offered(specified([leg(RULES.taggedFrom, STN(2), 8, 9)]));
  const booking = book(found, { throughTicketTags: new Array(8).fill('RESPLUS') });
  assert.deepEqual(booking.bookedOffers[0].appliedThroughTicketTags, ['RESPLUS']);
  // Two offers in one booking: the second is the one without its tag.
  const other = offered(specified([leg(RULES.taggedFrom, STN(3), 8, 9)]));
  const byId = new Map([...found.byId, ...other.byId]);
  const request = bookingRequest(found.offer);
  request.offers[0].throughTicketTags = ['RESPLUS'];
  request.offers.push({ ...request.offers[0], offerId: other.offer.offerId, throughTicketTags: undefined });
  const err = refusalOf(() => createBooking(request, (id) => byId.get(id), gamma, NOW));
  assert.equal(err?.code, 'THROUGH_TICKET_TAGS_MISSING');
  assert.deepEqual(err.extra.pointers, [{ requestPointer: '#/offers/1/throughTicketTags' }]);
  request.offers[1].throughTicketTags = ['OTHER'];
  const notOffered = refusalOf(() => createBooking(request, (id) => byId.get(id), gamma, NOW));
  assert.equal(notOffered?.code, 'THROUGH_TICKET_TAG_NOT_OFFERED');
  assert.deepEqual(notOffered.extra.pointers, [{ requestPointer: '#/offers/1/throughTicketTags' }]);
  // Both with their tag: both booked offers say it.
  request.offers[1].throughTicketTags = ['RESPLUS'];
  const both = createBooking(request, (id) => byId.get(id), gamma, NOW);
  assert.deepEqual(both.bookedOffers.map((b) => b.appliedThroughTicketTags), [['RESPLUS'], ['RESPLUS']]);
});

test('below OSDM 3.8, and on a provider without the rules, nothing of it is answered', () => {
  for (const key of ['alpha', 'beta', 'plain']) {
    const provider = providers.get(key);
    const through = offered(specified(chain()), provider);
    for (const l of through.trip.legs) assert.equal(l.timedLeg.service.carriers[0].ref, provider.carrier.ref, key);
    assert.deepEqual(through.offer.tripCoverage.coveredLegIds, through.trip.legs.map((l) => l.id), key);
    const tagged = offered(specified([leg(RULES.taggedFrom, STN(2), 8, 9)], { requestedSections: [section(RULES.taggedFrom, STN(2))] }), provider);
    for (const part of [...through.offer.admissionOfferParts, ...tagged.offer.admissionOfferParts]) {
      assert.equal(part.regulatoryConditions, undefined, key);
      assert.equal(part.throughTicketTags, undefined, key);
    }
    // A tag sent is not read there, as before.
    const booking = book(tagged, { throughTicketTags: ['ANYTHING'] }, 'Example', provider);
    assert.equal(booking.bookedOffers[0].appliedThroughTicketTags, undefined, key);
  }
  assert.equal(throughTickets.partnerNamed({ carriers: [{ ref: MERIDIAN.ref }] }, providers.get('beta')), null);
  assert.deepEqual(throughTickets.partnerNamed({ carriers: [{ ref: MERIDIAN.ref }] }, gamma), MERIDIAN);
  assert.equal(throughTickets.partnerNamed({ carriers: [] }, gamma), null);
  assert.equal(throughTickets.partnerNamed(undefined, gamma), null);
  assert.deepEqual(throughTickets.membersOf(undefined), {});
});

test('every provider from 3.8 answers the same', () => {
  for (const key of ['gamma', 'delta', 'epsilon', 'eta', 'zeta']) {
    const provider = providers.get(key);
    const through = offered(specified(chain()), provider);
    assert.deepEqual(through.offer.admissionOfferParts[0].regulatoryConditions, ['EU_PRR', 'CIT_AJC'], key);
    assert.deepEqual(through.offer.tripCoverage.coveredLegIds, [through.trip.legs[0].id], key);
    const tagged = offered(specified([leg(RULES.taggedFrom, STN(2), 8, 9)]), provider);
    assert.deepEqual(book(tagged, { throughTicketTags: ['RESPLUS'] }, 'Example', provider).bookedOffers[0].appliedThroughTicketTags, ['RESPLUS'], key);
  }
});

test('over HTTP, on gamma and zeta: each answer is an OSDM answer of the provider\'s version', async () => {
  const sim = await startSimulator();
  try {
    for (const key of ['gamma', 'zeta']) {
      const token = await tokenFor(sim.base, key, SECRETS[key][0]);
      // A chain with the partner and the bus.
      const through = await call(sim.base, token, 'POST', `/${key}/offers`, specified(chain()));
      assert.equal(through.status, 200, key);
      const [offer] = through.body.offers;
      assert.deepEqual(offer.admissionOfferParts[0].regulatoryConditions, ['EU_PRR', 'CIT_AJC']);
      assert.deepEqual(offer.tripCoverage.coveredLegIds, [through.body.trips[0].legs[0].id]);
      const booked = await call(sim.base, token, 'POST', `/${key}/bookings`, bookingRequest(offer));
      assert.equal(booked.status, 200, key);
      assert.deepEqual(booked.body.booking.bookedOffers[0].admissions[0].regulatoryConditions, ['EU_PRR', 'CIT_AJC']);
      const read = await call(sim.base, token, 'GET', `/${key}/bookings/${booked.body.booking.id}`);
      assert.deepEqual(read.body.booking.bookedOffers[0].admissions[0].regulatoryConditions, ['EU_PRR', 'CIT_AJC']);
      assert.equal(read.body.booking.trips[0].legs[2].timedLeg.service.carriers[0].ref, CITYBUS.ref);

      // The tagged stop place, with sections: refused without the tag, booked and confirmed with it.
      const tagged = await call(sim.base, token, 'POST', `/${key}/offers`, specified(ownThree(RULES.taggedFrom), { requestedSections: [section(STN(2), STN(4))] }));
      assert.equal(tagged.status, 200, key);
      const [taggedOffer] = tagged.body.offers;
      assert.deepEqual(taggedOffer.admissionOfferParts[0].throughTicketTags, ['RESPLUS']);
      assert.equal(taggedOffer.tripCoverage.coveredLegIds.length, 2);
      const refused = await call(sim.base, token, 'POST', `/${key}/bookings`, bookingRequest(taggedOffer));
      assert.equal(refused.status, 400, key);
      assert.equal(refused.body.code, 'THROUGH_TICKET_TAGS_MISSING');
      assert.deepEqual(refused.body.pointers, [{ requestPointer: '#/offers/0/throughTicketTags' }]);
      const request = bookingRequest(taggedOffer);
      request.offers[0].throughTicketTags = ['RESPLUS'];
      const kept = await call(sim.base, token, 'POST', `/${key}/bookings`, request);
      assert.equal(kept.status, 200, key);
      assert.deepEqual(kept.body.booking.bookedOffers[0].appliedThroughTicketTags, ['RESPLUS']);
      const confirmed = await call(sim.base, token, 'POST', `/${key}/bookings/${kept.body.booking.id}/fulfillments`, {});
      assert.equal(confirmed.status, 200, key);
      const after = await call(sim.base, token, 'GET', `/${key}/bookings/${kept.body.booking.id}`);
      assert.deepEqual(after.body.booking.bookedOffers[0].appliedThroughTicketTags, ['RESPLUS']);
    }
  } finally {
    await sim.close();
  }
});

test('a profile whose through-ticket rules cannot be read stops the start', () => {
  const raw = JSON.parse(fs.readFileSync(path.join(PROVIDERS_DIR, 'gamma.json'), 'utf8'));
  const withRules = (rules) => checkProvider('gamma', { ...raw, throughTickets: rules });
  const partner = raw.throughTickets.partners[0];
  const wrong = [
    null, 'yes', {},
    { regulatedFrom: '' }, { taggedFrom: 7, tag: 'RESPLUS' },
    { regulatedFrom: STN(11), taggedFrom: STN(11), tag: 'RESPLUS' },
    { taggedFrom: STN(12) }, { regulatedFrom: STN(11), tag: 'RESPLUS' },
    { taggedFrom: STN(12), tag: 'res plus' }, { taggedFrom: STN(12), tag: 'X'.repeat(41) }, { taggedFrom: STN(12), tag: '' },
    { partners: [] }, { partners: 'meridian' }, { partners: new Array(5).fill(partner).map((p, i) => ({ ...p, ref: `${p.ref}${i}` })) },
    { partners: [null] }, { partners: [{ ref: partner.ref }] }, { partners: [{ ...partner, name: '' }] },
    { partners: [{ ...partner, agreement: 'RESPLUS' }] }, { partners: [{ ...partner, mode: 'SHIP' }] },
    { partners: [partner, partner] }, { partners: [{ ...partner, ref: raw.carrier.ref }] },
  ];
  for (const rules of wrong) {
    assert.throws(() => withRules(rules), /"throughTickets" is missing or not valid/, JSON.stringify(rules).slice(0, 80));
  }
  // Each part alone is a set of rules.
  assert.deepEqual(withRules({ regulatedFrom: STN(11) }).throughTickets, { regulatedFrom: STN(11) });
  assert.deepEqual(withRules({ taggedFrom: STN(12), tag: 'RESPLUS' }).throughTickets, { taggedFrom: STN(12), tag: 'RESPLUS' });
  assert.deepEqual(withRules({ partners: [{ ref: partner.ref, name: partner.name }] }).throughTickets, { partners: [{ ref: partner.ref, name: partner.name }] });
  // What a profile says beside what is read is not kept.
  assert.deepEqual(withRules({ regulatedFrom: STN(11), other: true, partners: [{ ...partner, more: 1 }] }).throughTickets, { regulatedFrom: STN(11), partners: [partner] });
  assert.equal(checkProvider('gamma', { ...raw, throughTickets: undefined }).throughTickets, undefined);
  // Rules that name a stop place only never read a leg's carrier as a partner.
  const stopOnly = checkProvider('gamma', { ...raw, throughTickets: { regulatedFrom: STN(11) } });
  assert.equal(throughTickets.partnerNamed({ carriers: [{ ref: MERIDIAN.ref }] }, stopOnly), null);
  assert.deepEqual(offered(specified(chain()), stopOnly).offer.admissionOfferParts[0].regulatoryConditions, undefined);
});
