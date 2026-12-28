// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * offers.js — the answer to POST /offers.
 *
 * There is no timetable. The trip is built from the request: the same origin,
 * destination and time always give the same trip and the same prices, and a
 * different provider gives a different carrier, currency, price and id prefix.
 *
 * A return is answered in both of the OSDM ways (#594):
 *  - separate directions: the inbound search names the outbound offer it goes
 *    with (`returnSearchParameters.outwardOfferIds`), and gets inbound offers;
 *  - both directions: the inbound search names the outbound trip
 *    (`returnSearchParameters.outboundTripIds`, OSDM 3.7 and later), and gets
 *    offers that cover the outbound and the inbound trip, with a return price.
 * An id this client was not given is refused, as is naming both.
 *
 * Offers can be asked for trips named by id (`tripIds`, #602): trips this
 * client was given by POST /trips-collection or in an earlier answer. An
 * unknown id is refused.
 *
 * A passenger's reduction card is applied when the provider knows it (#597):
 * the passenger's price is reduced and its admissions name the card in
 * `appliedPassengerTypes`. An unknown card is reported in `problems`.
 *
 * A group product (#599) is offered only when the request asks for the
 * COLLECTIVE offer mode and the group meets the product's rules: one admission
 * per direction for the whole group, priced for the group, naming the
 * passenger type of each passenger, without card reductions. When no group
 * offer can be made, the answer holds the individual offers and a Problem
 * saying why, as OSDM asks of a provider that falls back to the other mode.
 */

const crypto = require('node:crypto');
const { HttpError } = require('../http');
const { applyRequestOptions } = require('./requestOptions');
const { cardsOf, applyCards, reducedPrice, unknownCardProblem, appliedCardType } = require('./reductionCards');
const { reservationsOfDirection, reservationProductOf } = require('./reservations');
const { selectProducts } = require('./productSelection');
const persons = require('./persons');
const ticketing = require('./ticketing');
const { horizonProblem } = require('./salesHorizon');
const ageTariffs = require('./ageTariffs');
const { fareOffersOf, fareClassesOf, asksOnlyFares, noFareOfferProblem, nearbyStopsOf, nearbyTripOffers, asksFares: asksFareAdmissions, sectionsOf } = require('./fares');
const { nonTripFareOffersOf, nonTripFareProductsOf, withoutFareTags } = require('./nonTripFares');
const { withOfferConditions } = require('./afterSales');
const nonTrip = require('./nonTrip');
const network = require('./network');
const replacements = require('./replacements');
const throughTickets = require('./throughTickets');

const MAX_PASSENGERS = 19;
const MAX_TRIPS = 4;
const MAX_LEGS = 6;
const MAX_REF_LENGTH = 120;
// #1464: an answer is built for each passenger on each leg of each trip asked
// (of each pair of trips, for a return), so their product is what a request
// costs the simulator. The largest request of the simulator data file asks
// 20; the three limits above, taken together, allowed 3,648.
const MAX_PASSENGER_LEGS = 240;
const OFFER_LIFETIME_MS = 30 * 60 * 1000;

const FLEXIBILITIES = [
  { key: 'FULL_FLEXIBLE', label: 'Flex', factor: 1.6, refundable: 'YES', exchangeable: 'YES' },
  { key: 'SEMI_FLEXIBLE', label: 'Semi-flex', factor: 1.3, refundable: 'WITH_CONDITION', exchangeable: 'WITH_CONDITION' },
  { key: 'NON_FLEXIBLE', label: 'Saver', factor: 1, refundable: 'NO', exchangeable: 'NO' },
];
const TRAVEL_CLASSES = { SECOND: 1, FIRST: 1.5 };

// The tariffs a provider sells (#598): its named products when its profile
// lists them, else one per flexibility, as before. A named product takes its
// refund and exchange conditions from its flexibility.
function tariffsOf(provider) {
  if (!provider.products) return FLEXIBILITIES;
  return provider.products.map((p) => {
    const flexibility = FLEXIBILITIES.find((f) => f.key === p.flexibility);
    return { ...flexibility, label: p.name, factor: p.factor, code: p.code, name: p.name, isTrainBound: p.isTrainBound, group: p.group };
  });
}

const serviceClassOf = (travelClass) => (travelClass === 'FIRST' ? { type: 'HIGH', name: 'First' } : { type: 'STANDARD', name: 'Standard' });

// The OSDM product of a tariff in a travel class.
function productOf(tariff, travelClass, provider) {
  const serviceClass = serviceClassOf(travelClass);
  const named = tariff.code !== undefined;
  return {
    id: named ? `${provider.idPrefix}-PRD-${tariff.code}-${travelClass}` : `${provider.idPrefix}-PRD-${tariff.key}-${travelClass}`,
    code: named ? tariff.code : `${provider.idPrefix}-${tariff.key}-${travelClass}`,
    summary: named ? tariff.name : `${provider.name} ${tariff.label}`,
    type: 'ADMISSION',
    owner: provider.carrier.ref,
    flexibility: tariff.key,
    serviceClass,
    travelClass,
    isTrainBound: named ? tariff.isTrainBound : tariff.key === 'NON_FLEXIBLE',
  };
}

// #1266: the OSDM product of a non-trip product in a travel class: its type is
// its tag (single ride, pass, multi-ride), never bound to a train.
function nonTripProductOf(item, travelClass, provider) {
  return {
    id: `${provider.idPrefix}-PRD-${item.code}-${travelClass}`,
    code: item.code,
    summary: item.name,
    type: item.type,
    owner: provider.carrier.ref,
    flexibility: item.flexibility,
    serviceClass: serviceClassOf(travelClass),
    travelClass,
    isTrainBound: false,
  };
}

// The travel classes a tariff is sold in: a group product may be second class only.
const classesOf = (tariff) => Object.keys(TRAVEL_CLASSES).filter((c) => c === 'SECOND' || !tariff.group?.secondClassOnly);

/**
 * The products of a provider, for GET /products: each tariff in each class,
 * and its upgrade to first class when some trains run in second class only;
 * then what is sold without a trip, in each class (#1266).
 */
function productsOf(provider) {
  return withDirectFulfillmentOptions(allProductsOf(provider), provider);
}

// #1636: a provider that answers a direct booking (OSDM#1621, zeta) names the
// fulfilment options of each product it sells so, which a direct booking may ask.
function withDirectFulfillmentOptions(products, provider) {
  const direct = provider.osdmDevelopment ? provider.directBooking : null;
  if (!direct) return products;
  return products.map((p) => (direct.products.includes(p.code) ? { ...p, fulfillmentOptions: direct.fulfillmentOptions.map((o) => ({ ...o })) } : p));
}

function allProductsOf(provider) {
  return tariffsOf(provider).flatMap((tariff) => [
    ...classesOf(tariff).map((c) => productOf(tariff, c, provider)),
    ...(provider.secondClassOnlyCategories && !tariff.group ? [upgradeProductOf(tariff, provider)] : []),
  ]).concat(provider.reservations ? FLEXIBILITIES.map((f) => reservationProductOf(f, provider)) : [])
    .concat(provider.nonTrip ? provider.nonTrip.products.flatMap((item) => Object.keys(TRAVEL_CLASSES).map((c) => nonTripProductOf(item, c, provider))) : [])
    // #1449: the fares sold without a trip, each with its tag.
    .concat(nonTripFareProductsOf(provider, { classes: Object.keys(TRAVEL_CLASSES), serviceClassOf }))
    .concat(replacements.productsOf(provider, nonTripProductOf))
    // The urban network sold without a trip (network.js), in one class.
    .concat(provider.network ? provider.network.products.map((item) => nonTripProductOf(item, 'SECOND', provider)) : []);
}
const DEFAULT_FULFILLMENT_OPTIONS = [{ type: 'ETICKET', media: 'PDF_A4' }];
const PRODUCT_CATEGORY = { productCategoryRef: 'urn:x_osdm_simulator:product-category:IC', name: 'InterCity', shortName: 'IC' };
// An offer that covers both directions costs this share of two single ones.
const RETURN_FACTOR = 0.9;

const bad = (detail) => new HttpError(400, 'VALIDATION_ERROR', 'The offer request is not valid', detail);
// What the provider made of a passenger's cards: a hidden property (a symbol,
// not enumerable), so that it is never sent back with the passenger.
const CARDS_APPLIED = Symbol('cards applied');
const randomId = () => crypto.randomBytes(8).toString('hex');
const hashOf = (text) => crypto.createHash('sha256').update(text, 'utf8').digest();

// A short text taken from a request. Refused when it is not text or too long;
// what is kept is only ever sent back inside JSON.
function ref(value, what) {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_REF_LENGTH) throw bad(`${what} is missing or not valid`);
  return value;
}

// A date-time of a request: { ms, offset }. The offset is the one the request
// wrote. A local time without one, which the OSCAR collection sends for a
// search, is read in the provider's own offset, so that the answer is always a
// complete date-time.
function instant(value, what, provider) {
  if (typeof value !== 'string' || value.length > 40 || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)) {
    throw bad(`${what} is missing or not a date-time`);
  }
  const zone = /(Z|[+-]\d{2}:\d{2})$/.exec(value);
  const offset = zone ? zone[1] : provider.utcOffset;
  const ms = Date.parse(zone ? value : value + offset);
  if (Number.isNaN(ms)) throw bad(`${what} is not a date-time`);
  return { ms, offset };
}

// The same instant written in that offset.
function isoAt(ms, offset) {
  if (offset === 'Z') return new Date(ms).toISOString().replace('.000Z', 'Z');
  const sign = offset.startsWith('-') ? -1 : 1;
  const minutes = sign * (Number(offset.slice(1, 3)) * 60 + Number(offset.slice(4, 6)));
  return new Date(ms + minutes * 60000).toISOString().replace('.000Z', '') + offset;
}

function isoDuration(ms) {
  const minutes = Math.max(1, Math.round(ms / 60000));
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `PT${h ? h + 'H' : ''}${m || !h ? m + 'M' : ''}`;
}

const stopPlace = (value, what) => ({ objectType: 'StopPlaceRef', stopPlaceRef: ref(value?.stopPlaceRef, what) });
// No station list: the name is made from the last part of the reference.
const stopName = (stopPlaceRef) => `Station ${stopPlaceRef.split(':').pop()}`;

// The category of a specified leg's train (#600): the request's, when it
// names one in plain text; the simulator's InterCity otherwise.
function categoryOf(service) {
  const asked = service?.productCategory;
  const text = (v, max) => typeof v === 'string' && v.length > 0 && v.length <= max;
  if (!text(asked?.shortName, 10)) return PRODUCT_CATEGORY;
  const out = { shortName: asked.shortName, name: text(asked.name, 60) ? asked.name : asked.shortName };
  // #833: OSDM requires the reference: the request's, else one of the simulator's.
  out.productCategoryRef = text(asked.productCategoryRef, MAX_REF_LENGTH) ? asked.productCategoryRef
    : `urn:x_osdm_simulator:product-category:${encodeURIComponent(asked.shortName)}`;
  return out;
}

function buildLeg({ from, to, start, end, vehicleNumber, category = PRODUCT_CATEGORY, ptMode = 'TRAIN', partner = null }, provider) {
  // #1643: a leg that names a partner of this provider is run by it.
  const carrier = partner || provider.carrier;
  return {
    timedLeg: {
      start: { stopPlaceRef: from, stopPlaceName: stopName(from.stopPlaceRef), serviceDeparture: { timetabledTime: isoAt(start.ms, start.offset) } },
      end: { stopPlaceRef: to, stopPlaceName: stopName(to.stopPlaceRef), serviceArrival: { timetabledTime: isoAt(end.ms, end.offset) } },
      service: {
        mode: { ptMode: partner?.mode || ptMode },
        productCategory: category,
        vehicleNumbers: [vehicleNumber],
        carriers: [{ ref: carrier.ref, name: carrier.name }],
      },
      duration: isoDuration(end.ms - start.ms),
    },
  };
}

function finishTrip(legs, externalRef, provider) {
  const first = legs[0].timedLeg;
  const last = legs.at(-1).timedLeg;
  const startMs = Date.parse(first.start.serviceDeparture.timetabledTime);
  const endMs = Date.parse(last.end.serviceArrival.timetabledTime);
  if (endMs <= startMs) throw bad('a trip must end after it starts');
  // The id is a digest of the trip itself: the same request gives the same id.
  const id = `${provider.idPrefix}-TRIP-${hashOf(provider.key + JSON.stringify(legs)).toString('hex').slice(0, 12)}`;
  legs.forEach((leg, i) => { leg.id = `${id}-L${i + 1}`; });
  const trip = {
    id,
    summary: `${first.start.stopPlaceName} - ${last.end.stopPlaceName}`,
    direction: 'OUT_BOUND',
    origin: first.start.stopPlaceRef,
    originName: first.start.stopPlaceName,
    destination: last.end.stopPlaceRef,
    destinationName: last.end.stopPlaceName,
    startTime: first.start.serviceDeparture.timetabledTime,
    endTime: last.end.serviceArrival.timetabledTime,
    duration: isoDuration(endMs - startMs),
    transfers: legs.length - 1,
    legs: legs.map((leg) => ({ id: leg.id, timedLeg: leg.timedLeg })),
  };
  if (externalRef !== undefined) trip.externalRef = ref(externalRef, 'tripSpecifications.externalRef');
  return trip;
}

// A search: one direct trip, leaving when asked (through its first via, two
// legs: #780 PR B). Its length and its train
// number come from the two places, so they do not change between two calls.
// `departure` (#602) is another departure of the same line, that many steps
// from the one asked for, `shiftMs` later: it has a train number of its own.
function tripFromSearch(criteria, provider, { departure = 0, shiftMs = 0 } = {}) {
  if (!criteria || typeof criteria !== 'object') throw bad('tripSearchCriteria is not valid');
  const from = stopPlace(criteria.origin, 'tripSearchCriteria.origin');
  const to = stopPlace(criteria.destination, 'tripSearchCriteria.destination');
  const seed = hashOf(`${from.stopPlaceRef}|${to.stopPlaceRef}`);
  const lengthMs = (45 + (seed.readUInt16BE(0) % 240)) * 60000;
  let start;
  let end;
  if (criteria.departureTime !== undefined) {
    start = instant(criteria.departureTime, 'tripSearchCriteria.departureTime', provider);
    start.ms += shiftMs;
    end = { ms: start.ms + lengthMs, offset: start.offset };
  } else {
    end = instant(criteria.arrivalTime, 'tripSearchCriteria.arrivalTime', provider);
    end.ms += shiftMs;
    start = { ms: end.ms - lengthMs, offset: end.offset };
  }
  const asked = criteria.parameters?.dataFilter?.vehicleFilter;
  const askedNumber = asked?.exclude === false && Array.isArray(asked.vehicleNumbers) ? asked.vehicleNumbers[0] : undefined;
  const vehicleNumber = departure === 0 && typeof askedNumber === 'string' && askedNumber.length > 0 && askedNumber.length <= 20
    ? askedNumber
    : String(1000 + (((seed.readUInt16BE(2) + 37 * departure) % 9000) + 9000) % 9000);
  const via = viaOf(criteria);
  if (!via) return finishTrip([buildLeg({ from, to, start, end, vehicleNumber }, provider)], undefined, provider);
  // #780 PR B: a search through a via changes there, after its dwell time.
  const half = Math.round(lengthMs / 2 / 60000) * 60000;
  const arrive = { ms: start.ms + half, offset: start.offset };
  const leave = { ms: arrive.ms + via.dwellMs, offset: start.offset };
  const last = { ms: end.ms + via.dwellMs, offset: end.offset };
  if (criteria.departureTime === undefined) {
    // Arrival basis: the trip still arrives when asked, it leaves earlier.
    for (const t of [start, arrive, leave]) t.ms -= via.dwellMs;
    last.ms = end.ms;
  }
  const second = String((Number(vehicleNumber) || 1000) + 1);
  return finishTrip([
    buildLeg({ from, to: via.place, start, end: arrive, vehicleNumber }, provider),
    buildLeg({ from: via.place, to, start: leave, end: last, vehicleNumber: second }, provider),
  ], undefined, provider);
}

// #780 PR B: the first via of a search, with its dwell time (ISO minutes or
// hours; 10 minutes when none is given). null without a via.
function viaOf(criteria) {
  const first = Array.isArray(criteria.vias) ? criteria.vias[0] : undefined;
  if (!first?.viaPlace) return null;
  const place = stopPlace(first.viaPlace, 'tripSearchCriteria.vias[0].viaPlace');
  const m = /^PT(?:(\d{1,2})H)?(?:(\d{1,3})M)?$/.exec(typeof first.dwellTime === 'string' ? first.dwellTime : '');
  const minutes = m && (m[1] || m[2]) ? Number(m[1] || 0) * 60 + Number(m[2] || 0) : 10;
  return { place, dwellMs: minutes * 60000 };
}

const TRAM_CATEGORY = { productCategoryRef: 'urn:x_osdm_simulator:product-category:T', name: 'Tramway', shortName: 'T' };

/**
 * #1045 (fares variant nearbyStopTrip): the second trip of the search, as a
 * real provider gave it: by tram from the stop by the station asked
 * (`stops.tramStop`) five minutes after the direct trip, a six-minute walk
 * from the tram's last stop to another station, then a train from there to
 * the destination, arriving after the direct trip.
 */
function nearbyStopTrip(direct, stops, provider) {
  const offset = direct.startTime.slice(-6);
  const t0 = Date.parse(direct.startTime) + 5 * 60000;
  const at = (minutes) => ({ ms: t0 + minutes * 60000, offset });
  const place = (stopPlaceRef) => ({ objectType: 'StopPlaceRef', stopPlaceRef });
  const rideMinutes = Math.round((Date.parse(direct.endTime) - Date.parse(direct.startTime)) / 60000);
  const number = String((Number(direct.legs[0].timedLeg.service.vehicleNumbers[0]) || 1000) + 2);
  const tram = buildLeg({ from: place(stops.tramStop), to: place(stops.tramEnd), start: at(0), end: at(8), vehicleNumber: '2', category: TRAM_CATEGORY, ptMode: 'TRAM' }, provider);
  const train = buildLeg({ from: place(stops.change), to: { ...stops.end }, start: at(20), end: at(20 + rideMinutes), vehicleNumber: number }, provider);
  const seed = `${provider.key}nearby${JSON.stringify([tram, train])}`;
  const id = `${provider.idPrefix}-TRIP-${hashOf(seed).toString('hex').slice(0, 12)}`;
  const walk = {
    start: place(stops.tramEnd), end: place(stops.change), transferMode: 'WALK', continuousMode: 'WALK', duration: 'PT6M',
    timeWindowStart: isoAt(at(8).ms, offset), timeWindowEnd: isoAt(at(14).ms, offset),
  };
  const first = tram.timedLeg.start;
  const last = train.timedLeg.end;
  return {
    id,
    summary: `${first.stopPlaceName} - ${last.stopPlaceName}`,
    direction: 'OUT_BOUND',
    origin: first.stopPlaceRef,
    originName: first.stopPlaceName,
    destination: last.stopPlaceRef,
    destinationName: last.stopPlaceName,
    startTime: first.serviceDeparture.timetabledTime,
    endTime: last.serviceArrival.timetabledTime,
    duration: isoDuration((20 + rideMinutes) * 60000),
    transfers: 1,
    legs: [{ id: `${id}-L1`, timedLeg: tram.timedLeg }, { id: `${id}-L2`, transferLeg: walk }, { id: `${id}-L3`, timedLeg: train.timedLeg }],
  };
}

// A specified trip: the legs of the request, served by this provider.
function tripFromSpecification(spec, provider) {
  if (!spec || !Array.isArray(spec.legs) || spec.legs.length === 0 || spec.legs.length > MAX_LEGS) throw bad('tripSpecifications.legs is not valid');
  const legs = spec.legs.map((leg, i) => {
    const timed = leg?.timedLeg;
    if (!timed?.start || !timed.end) throw bad(`tripSpecifications.legs[${i}].timedLeg is not valid`);
    const numbers = Array.isArray(timed.service?.vehicleNumbers) ? timed.service.vehicleNumbers : [];
    return buildLeg({
      from: stopPlace(timed.start.stopPlaceRef, `legs[${i}].start.stopPlaceRef`),
      to: stopPlace(timed.end.stopPlaceRef, `legs[${i}].end.stopPlaceRef`),
      start: instant(timed.start.serviceDeparture?.timetabledTime, `legs[${i}].start.serviceDeparture`, provider),
      end: instant(timed.end.serviceArrival?.timetabledTime, `legs[${i}].end.serviceArrival`, provider),
      vehicleNumber: typeof numbers[0] === 'string' && numbers[0].length > 0 && numbers[0].length <= 20 ? numbers[0] : '1000',
      category: categoryOf(timed.service),
      partner: throughTickets.partnerNamed(timed.service, provider),
    }, provider);
  });
  return finishTrip(legs, spec.externalRef, provider);
}

// Trips named by id (#602): each must be one this client was given, by
// POST /trips-collection or in an earlier offer answer. A copy, so that what
// is stored is never changed.
function tripsById(body, known) {
  if (body.tripIds.length > MAX_TRIPS) throw bad(`at most ${MAX_TRIPS} tripIds`);
  if (body.inboundTripIds !== undefined && body.inboundTripIds !== null) throw bad('inboundTripIds: a return by trip ids is not provided by this simulator');
  return body.tripIds.map((id, i) => {
    const trip = known.trip?.(ref(id, `tripIds[${i}]`));
    if (!trip) throw bad(`tripIds[${i}]: "${id}" is not a trip this client was given`);
    return structuredClone(trip);
  });
}

function tripsOf(body, provider, known) {
  if (Array.isArray(body.tripIds) && body.tripIds.length > 0) return tripsById(body, known);
  if (Array.isArray(body.tripSpecifications) && body.tripSpecifications.length > 0) {
    if (body.tripSpecifications.length > MAX_TRIPS) throw bad(`at most ${MAX_TRIPS} tripSpecifications`);
    return body.tripSpecifications.map((spec) => tripFromSpecification(spec, provider));
  }
  if (body.tripSearchCriteria !== undefined) return [tripFromSearch(body.tripSearchCriteria, provider)];
  throw bad('tripIds, tripSearchCriteria or tripSpecifications is required');
}

function passengersOf(body, provider) {
  const list = body.anonymousPassengerSpecifications;
  if (!Array.isArray(list) || list.length === 0 || list.length > MAX_PASSENGERS) {
    throw bad(`anonymousPassengerSpecifications must hold 1 to ${MAX_PASSENGERS} passengers`);
  }
  const seen = new Set();
  return list.map((p, i) => {
    const externalRef = ref(p?.externalRef, `anonymousPassengerSpecifications[${i}].externalRef`);
    if (seen.has(externalRef)) throw bad(`anonymousPassengerSpecifications: externalRef "${externalRef}" appears twice`);
    seen.add(externalRef);
    const out = { externalRef, type: typeof p.type === 'string' && p.type.length <= 30 ? p.type : 'PERSON' };
    if (typeof p.dateOfBirth === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(p.dateOfBirth)) out.dateOfBirth = p.dateOfBirth;
    const cards = cardsOf(p, `anonymousPassengerSpecifications[${i}]`);
    if (cards.length > 0) out.cards = cards;
    Object.defineProperty(out, CARDS_APPLIED, { value: applyCards(cards, provider) });
    return out;
  });
}

// The values of a criterion that this simulator knows; all of them when the
// request names none it knows.
function wanted(criteria, field, known) {
  const asked = Array.isArray(criteria?.[field]) ? criteria[field].filter((v) => known.includes(v)) : [];
  return asked.length > 0 ? asked : null;
}

// #780: the service class of each travel class (productOf gives them).
const SERVICE_CLASS_OF = { FIRST: 'HIGH', SECOND: 'STANDARD' };
const SERVICE_CLASSES = ['BEST', 'HIGH', 'STANDARD', 'BASIC'];

// The travel classes offered: those asked, else second class only; with
// service classes asked, only the travel classes that have one of them (any
// travel class when none is asked). BEST and BASIC are not sold: no offer.
function classesAsked(criteria) {
  const travel = wanted(criteria, 'travelClasses', Object.keys(TRAVEL_CLASSES));
  const service = wanted(criteria, 'serviceClassTypes', SERVICE_CLASSES);
  if (!service) return travel || ['SECOND'];
  return (travel || Object.keys(TRAVEL_CLASSES)).filter((c) => service.includes(SERVICE_CLASS_OF[c]));
}

// #780: the simulator sells nothing without an admission. Asked for offer
// parts without ADMISSION (or ALL), it answers as usual and says the member
// was ignored.
function offerPartsIgnored(criteria) {
  const parts = wanted(criteria, 'requestedOfferParts', ['ADMISSION', 'RESERVATION', 'ANCILLARY', 'FARE_ADMISSION', 'FARE_RESERVATION', 'FARE_ANCILLARY', 'CONTINUOUS_SERVICE', 'ALL']);
  if (!parts || parts.includes('ADMISSION') || parts.includes('ALL')) return null;
  return {
    code: 'PARAMETER_NOT_SUPPORTED',
    title: "Parameter 'offerSearchCriteria.requestedOfferParts' was ignored.",
    detail: `No offer without an admission is sold (asked: ${parts.join(', ')}); offers with admissions are given.`,
    pointers: [{ requestPointer: '/offerSearchCriteria/requestedOfferParts' }],
  };
}

// The warning about the offer parts asked, when no fare is given: fare parts
// only and no fare to give (#1046), else product parts without an admission
// (#780). None when the answer is empty for another reason already said.
function partsProblemOf({ productsAsked, fareOffers, unanswered, body, criteria, provider }) {
  if (fareOffers.length > 0) return null;
  if (productsAsked) return offerPartsIgnored(criteria);
  return unanswered ? null : noFareOfferProblem(body, criteria, provider);
}

function fulfillmentOptionsOf(body) {
  const asked = Array.isArray(body.requestedFulfillmentOptions) ? body.requestedFulfillmentOptions : [];
  const options = asked
    .filter((o) => typeof o?.type === 'string' && typeof o.media === 'string' && o.type.length <= 30 && o.media.length <= 30)
    .slice(0, 6)
    .map((o) => ({ type: o.type, media: o.media }));
  return options.length > 0 ? options : DEFAULT_FULFILLMENT_OPTIONS;
}

const coverageOf = (trip) => ({ coveredTripId: trip.id, coveredLegIds: trip.legs.map((leg) => leg.id) });

// The price of one passenger for one trip.
function priceOfTrip(trip, flexibility, travelClass, provider) {
  const seed = hashOf(`${trip.origin.stopPlaceRef}|${trip.destination.stopPlaceRef}`);
  const baseCents = 1500 + (seed.readUInt16BE(4) % 8500);
  return Math.round(baseCents * flexibility.factor * TRAVEL_CLASSES[travelClass] * provider.priceFactor);
}

// The passenger type and card an admission was priced with, when a card was
// applied; nothing otherwise, as before cards existed.
function appliedPassengerTypesOf(passenger, provider) {
  const { applied } = passenger[CARDS_APPLIED];
  if (!applied) return {};
  return {
    appliedPassengerTypes: [{
      passengerRef: passenger.externalRef,
      type: passenger.type === 'PERSON' ? 'ADULT' : passenger.type,
      description: `${passenger.type === 'PERSON' ? 'Adult' : passenger.type} with ${applied.name}`,
      appliedReductionCardTypes: [appliedCardType(applied, provider)],
      appliedReductions: [{ type: 'REDUCTION_CARD', code: applied.code, issuer: provider.carrier.ref }],
    }],
  };
}

// ── Group products (#599) ───────────────────────────────────────────────────

const AGE_LIMIT = 15;
const localDay = (trip) => trip.startTime.slice(0, 10);
const isWeekend = (day) => [0, 6].includes(new Date(`${day}T12:00:00Z`).getUTCDay());

// The age of a passenger on a day, or null without a date of birth.
function ageOn(dateOfBirth, day) {
  if (!dateOfBirth) return null;
  const [y, m, d] = dateOfBirth.split('-').map(Number);
  const [ty, tm, td] = day.split('-').map(Number);
  const beforeBirthday = tm < m || (tm === m && td < d);
  return ty - y - (beforeBirthday ? 1 : 0);
}

// A passenger without a date of birth counts as aged 15 or more.
function isOver15(passenger, day) {
  const age = ageOn(passenger.dateOfBirth, day);
  return age === null || age >= AGE_LIMIT;
}

/**
 * Why a group product cannot be offered to these passengers, on these trips,
 * in this class; null when it can. The ages are taken on the day of the first
 * trip.
 */
function groupRefusal(tariff, passengers, trips, travelClass) {
  const rules = tariff.group;
  const count = passengers.length;
  if (count < rules.minPassengers || count > rules.maxPassengers) {
    return `${tariff.name}: ${rules.minPassengers} to ${rules.maxPassengers} passengers, not ${count}`;
  }
  const over15 = passengers.filter((p) => isOver15(p, localDay(trips[0]))).length;
  if (rules.maxOver15 !== undefined && over15 > rules.maxOver15) {
    return `${tariff.name}: at most ${rules.maxOver15} passengers aged 15 or more, not ${over15}`;
  }
  if (rules.weekendOnly && !trips.every((t) => isWeekend(localDay(t)))) return `${tariff.name}: on a Saturday or a Sunday only`;
  if (rules.secondClassOnly && travelClass !== 'SECOND') return `${tariff.name}: in second class only`;
  return null;
}

// The price of a group from the price of one passenger.
function groupPrice(single, count, rules) {
  if (rules.pricedPassengers !== undefined) return single * rules.pricedPassengers;
  return single + (count - 1) * Math.round(single * rules.followerPercent / 100);
}

// The passenger type each member of a group was priced as.
function groupPassengerTypes(passengers, day) {
  return passengers.map((p) => {
    const adult = isOver15(p, day);
    return { passengerRef: p.externalRef, type: adult ? 'ADULT' : 'CHILD', description: adult ? 'Adult in a group' : 'Child in a group' };
  });
}

// ── Travel class per leg (#600) ─────────────────────────────────────────────

// The legs of a trip whose train runs in second class only: a category the
// provider names in `secondClassOnlyCategories`.
function secondClassOnlyLegs(trip, provider) {
  const categories = provider.secondClassOnlyCategories || [];
  return trip.legs.filter((leg) => categories.includes(leg.timedLeg.service.productCategory?.shortName));
}

// The supplement from second to first class of a tariff.
function upgradeProductOf(tariff, provider) {
  const key = tariff.code ?? tariff.key;
  return {
    id: `${provider.idPrefix}-PRD-UPG-${key}`,
    code: `${provider.idPrefix}_UPGRADE_${key}`,
    summary: `Upgrade to first class (${tariff.label})`,
    type: 'UPGRADE_POINT2POINT',
    owner: provider.carrier.ref,
    flexibility: tariff.key,
    serviceClass: { type: 'HIGH', name: 'First' },
    travelClass: 'FIRST',
    isTrainBound: tariff.isTrainBound ?? tariff.key === 'NON_FLEXIBLE',
  };
}

const legMs = (leg) => Date.parse(leg.timedLeg.end.serviceArrival.timetabledTime) - Date.parse(leg.timedLeg.start.serviceDeparture.timetabledTime);
const legIdsOf = (legs) => legs.map((leg) => leg.id);

// First class asked on a trip with a leg in second class only: per passenger,
// a second-class admission for the whole trip and, on the legs that have a
// first class, an upgrade part priced as the difference on those legs.
function upgradedAdmissions(trip, ctx, secondOnly) {
  const { passengers, tariff, singlePrice, provider } = ctx;
  const upgradeLegs = trip.legs.filter((leg) => !secondOnly.includes(leg));
  const share = upgradeLegs.reduce((sum, leg) => sum + legMs(leg), 0) / trip.legs.reduce((sum, leg) => sum + legMs(leg), 0);
  const base = productOf(tariff, 'SECOND', provider);
  const upgrade = upgradeProductOf(tariff, provider);
  return passengers.flatMap((passenger) => {
    const second = singlePrice(trip, passenger, 'SECOND');
    const extra = Math.round((singlePrice(trip, passenger, 'FIRST') - second) * share);
    return [
      { passengers: [passenger], amount: second, applied: appliedPassengerTypesOf(passenger, provider), offerMode: 'INDIVIDUAL', product: base, legIds: legIdsOf(trip.legs) },
      { passengers: [passenger], amount: extra, applied: {}, offerMode: 'INDIVIDUAL', product: upgrade, legIds: legIdsOf(upgradeLegs) },
    ];
  });
}

// The admissions of one direction: one per passenger, or one for the whole
// group, each with its passengers, its price, its applied passenger types, its
// product and the legs it covers. First class on a trip with a leg in second
// class only gives an upgrade part besides (#600).
function admissionsOfDirection(trip, ctx) {
  const { passengers, tariff, travelClass, singlePrice, provider } = ctx;
  const product = productOf(tariff, travelClass, provider);
  if (tariff.group) {
    return [{
      passengers,
      amount: groupPrice(singlePrice(trip, null, travelClass), passengers.length, tariff.group),
      applied: { appliedPassengerTypes: groupPassengerTypes(passengers, localDay(trip)) },
      offerMode: 'COLLECTIVE',
      product,
      legIds: legIdsOf(trip.legs),
    }];
  }
  const secondOnly = travelClass === 'FIRST' ? secondClassOnlyLegs(trip, provider) : [];
  if (secondOnly.length > 0) return upgradedAdmissions(trip, ctx, secondOnly);
  // #705: priced by age on a trip from the age-tariff stop place.
  const admissions = passengers.map((passenger) => ageTariffs.priced({
    passengers: [passenger],
    amount: singlePrice(trip, passenger, travelClass),
    applied: appliedPassengerTypesOf(passenger, provider),
    offerMode: 'INDIVIDUAL',
    product,
    legIds: legIdsOf(trip.legs),
  }, trip, provider));
  // #697: a trip sold per leg has one admission per passenger and leg.
  return ticketing.modeOf([trip], provider) === 'per-leg' ? ticketing.splitByLeg(trip, admissions) : admissions;
}

// An offer for `trip`, or, given `inboundTrip`, for both directions: one
// admission per passenger and direction, or, for a group product, one per
// direction for the whole group; each covers its own trip.
function buildOffer({ trip, inboundTrip, passengers, flexibility, travelClass, fulfillmentOptions, provider, nowMs, lifetimeMs = OFFER_LIFETIME_MS }) {
  const coverage = coverageOf(trip);
  const directions = inboundTrip ? [trip, inboundTrip] : [trip];
  const factor = inboundTrip ? RETURN_FACTOR : 1;
  // A group pays no card reduction: its single price is the full one.
  const singlePrice = (t, passenger, cls) => reducedPrice(Math.round(priceOfTrip(t, flexibility, cls, provider) * factor), passenger?.[CARDS_APPLIED].applied);
  const price = (amount) => ({ amount, currency: provider.currency, scale: 2 });
  const createdOn = new Date(nowMs).toISOString();
  const product = productOf(flexibility, travelClass, provider);
  const { serviceClass } = product;
  const ctx = { passengers, tariff: flexibility, travelClass, singlePrice, provider };
  const admissionOfferParts = directions.flatMap((t) => admissionsOfDirection(t, ctx).map((part) => withOfferConditions({
    objectType: 'AdmissionOfferPart',
    id: `${provider.idPrefix}-ADM-${randomId()}`,
    summary: `${part.product.summary}, ${part.product.serviceClass.name} class`,
    createdOn,
    validFrom: t.startTime,
    validUntil: t.endTime,
    price: price(part.amount),
    tripCoverage: { coveredTripId: t.id, coveredLegIds: part.legIds },
    ...part.applied,
    offerMode: part.offerMode,
    isReusable: false,
    passengerRefs: part.passengers.map((p) => p.externalRef),
    refundable: flexibility.refundable,
    exchangeable: flexibility.exchangeable,
    summaryProductId: part.product.id,
    products: [{ productId: part.product.id, legIds: part.legIds }],
    availableFulfillmentOptions: fulfillmentOptions,
    isReservationRequired: false,
    // #1643: the regulatory conditions and the through-ticket tags of a through trip.
    ...throughTickets.membersOf(t),
  })));
  const products = [...new Map(admissionOfferParts.map((part) => [part.summaryProductId, null])).keys()]
    .map((id) => [product, productOf(flexibility, 'SECOND', provider), upgradeProductOf(flexibility, provider)].find((p) => p.id === id));
  // A first-class offer with an upgrade part is first class where offered only.
  const mixed = products.some((p) => p.type === 'UPGRADE_POINT2POINT');
  // #601: the seat reservations of the trains that have one, each admission
  // pointing to those of its trip; a mandatory one is part of the price.
  const reservations = directions.flatMap((t) => reservationsOfDirection(t, { passengers, tariff: flexibility, provider, createdOn, price, fulfillmentOptions }));
  linkAdmissionsToReservations(admissionOfferParts, products, reservations);
  const total = [...admissionOfferParts, ...reservations.filter((r) => r.mandatory).map((r) => r.part)]
    .reduce((sum, part) => sum + part.price.amount, 0);
  const offer = {
    offerId: `${provider.idPrefix}-OFR-${randomId()}`,
    summary: mixed ? `${product.summary}, first class where the train has one` : `${product.summary}, ${serviceClass.name} class`,
    offerSummary: {
      minimalPrice: price(total),
      // #833: overallServiceClass is required; a first class on some legs only has no overall travel class.
      overallServiceClass: serviceClass,
      ...(mixed ? {} : { overallTravelClass: travelClass }),
      overallFlexibility: flexibility.key,
    },
    createdOn,
    preBookableUntil: new Date(nowMs + lifetimeMs).toISOString(),
    passengerRefs: passengers.map((p) => p.externalRef),
    products,
    tripCoverage: coverage,
    admissionOfferParts,
  };
  if (reservations.length > 0) offer.reservationOfferParts = reservations.map((r) => r.part);
  if (inboundTrip) offer.inboundTripCoverage = coverageOf(inboundTrip);
  return offer;
}

// Each admission (not an upgrade) points to the reservations of its trip,
// and the offer lists the reservation product.
function linkAdmissionsToReservations(admissionOfferParts, products, reservations) {
  if (reservations.length === 0) return;
  for (const admission of admissionOfferParts.filter((part) => !part.summaryProductId.includes('-UPG-'))) {
    const own = reservations.filter((r) => r.part.tripCoverage.coveredTripId === admission.tripCoverage.coveredTripId);
    if (own.length === 0) continue;
    admission.reservations = own.map((r) => r.relation);
    admission.isReservationRequired = own.some((r) => r.mandatory);
  }
  products.push(reservations[0].product);
}

// What a return request asks, from the trip it searches with:
// { outwardOfferIds } (separate directions), { outboundTripIds } (both
// directions), or null. A date of a later inbound journey (first call) is no
// return request of its own.
function returnOf(body) {
  const params = body.tripSearchCriteria?.returnSearchParameters
    ?? (Array.isArray(body.tripSpecifications) ? body.tripSpecifications[0]?.returnSearchParameters : undefined);
  if (params == null) return null;
  if (typeof params !== 'object' || Array.isArray(params)) throw bad('returnSearchParameters is not valid');
  const ids = (field) => {
    const value = params[field];
    if (value == null) return null;
    if (!Array.isArray(value) || value.length === 0 || value.length > MAX_TRIPS) throw bad(`returnSearchParameters.${field} must hold 1 to ${MAX_TRIPS} ids`);
    return value.map((id, i) => ref(id, `returnSearchParameters.${field}[${i}]`));
  };
  const outwardOfferIds = ids('outwardOfferIds');
  const outboundTripIds = ids('outboundTripIds');
  if (outwardOfferIds && outboundTripIds) throw bad('returnSearchParameters: give outwardOfferIds or outboundTripIds, not both');
  if (outwardOfferIds) return { outwardOfferIds };
  if (outboundTripIds) return { outboundTripIds };
  return null;
}

const notGiven = (field, id) => bad(`returnSearchParameters.${field}: "${id}" is not one this client was given`);

// For a return request: checks that what it names was given to this client,
// marks the searched trips IN_BOUND, and gives the outbound trips it names
// (both directions), or none.
function outboundTripsOf(asked, known, trips) {
  if (!asked) return [];
  for (const trip of trips) trip.direction = 'IN_BOUND';
  for (const id of asked.outwardOfferIds || []) {
    if (!known.offer?.(id)) throw notGiven('outwardOfferIds', id);
  }
  return (asked.outboundTripIds || []).map((id) => {
    const outbound = known.trip?.(id);
    if (!outbound) throw notGiven('outboundTripIds', id);
    return outbound;
  });
}

// Whether a tariff is offered: a group product only to a COLLECTIVE request
// whose group meets its rules. Why one is not goes into `refusals`.
function isOffered(tariff, { collective, passengers, covered, travelClass, refusals, provider }) {
  // #600: no first-class offer where no leg has a first class.
  if (travelClass === 'FIRST' && covered.every((t) => secondClassOnlyLegs(t, provider).length === t.legs.length)) return false;
  if (!tariff.group) return true;
  if (!collective) return false;
  const refusal = groupRefusal(tariff, passengers, covered, travelClass);
  if (refusal) refusals.add(refusal);
  return !refusal;
}

// The Problem of a COLLECTIVE request answered with individual offers only.
function noCollectiveOfferProblem(refusals) {
  const why = refusals.size > 0 ? `the group does not meet the rules (${[...refusals].join('; ')})` : 'this provider sells no group product';
  return {
    code: 'COLLECTIVE_OFFER_NOT_AVAILABLE',
    title: 'No collective offer',
    detail: `No collective offer: ${why}. Individual offers are given instead.`,
  };
}

// The Problems of an answer: each card not applied (#597), and a COLLECTIVE
// request answered without a collective offer (#599).
function problemsOf(passengers, offers, collective, refusals) {
  const problems = passengers
    .filter((p) => p[CARDS_APPLIED].unknown.length > 0)
    .map((p) => unknownCardProblem(p.externalRef, p[CARDS_APPLIED].unknown));
  const hasCollective = offers.some((o) => o.admissionOfferParts.some((part) => part.offerMode === 'COLLECTIVE'));
  if (collective && !hasCollective) problems.push(noCollectiveOfferProblem(refusals));
  return problems;
}

/**
 * The OfferCollectionResponse for this request and provider, and what has to
 * be remembered of each offer for the booking that may follow. `known` reads
 * back what this client was given before: `known.offer(id)`, `known.trip(id)`;
 * a return request and a request by trip ids (#602) use it.
 */
// #611: a trip from the provider's short-deadline stop place gives offers,
// and then the booking, refund offers and exchange offers made from them,
// that expire after `shortDeadlines.seconds`: the expired-X probes of the
// collection then wait a minute, not half an hour. Null otherwise.
function shortLivedMsOf(trips, provider) {
  const short = provider.shortDeadlines;
  const from = (t) => t.origin?.stopPlaceRef === short.stopPlaceRef || clockSkewMsOf([t], provider) !== 0;
  if (!short || !trips.some(from)) return null;
  return short.seconds * 1000;
}

// #1626: the provider's clock for trips from a stop place of `clockSkews`, in
// ms from the real time; 0 for any other trip.
function clockSkewMsOf(trips, provider) {
  const skew = (provider.clockSkews || []).find((s) => trips.some((t) => t.origin?.stopPlaceRef === s.stopPlaceRef));
  return skew ? skew.seconds * 1000 : 0;
}

// #781: the provider as it sells in the currency asked. Its own currency, or
// none asked: as it is. Another one it sells in: that currency and its price
// factor. One it does not sell, from a provider that names the others it
// sells: refused. A provider that names none answers in its own, as before.
function inCurrency(provider, criteria) {
  const asked = criteria?.currency;
  if (asked == null || asked === '' || asked === provider.currency) return provider;
  if (typeof asked !== 'string' || !/^[A-Z]{3}$/.test(asked)) throw bad('offerSearchCriteria.currency is not an ISO 4217 code');
  if (!provider.otherCurrencies) return provider;
  const other = provider.otherCurrencies[asked];
  if (!other) {
    const sold = [provider.currency, ...Object.keys(provider.otherCurrencies)].join(', ');
    throw new HttpError(400, 'CURRENCY_NOT_SUPPORTED', 'Currency not supported', `No offer is sold in ${asked}. Sold in: ${sold}.`);
  }
  return { ...provider, currency: asked, priceFactor: other.priceFactor };
}

// The offers of each trip (or pair of trips), class and tariff, and what the
// simulator remembers of each.
function offersOfPairs(pairs, ctx) {
  const { classes, flexibilities, collective, passengers, refusals, fulfillmentOptions, provider, nowMs, shortLivedMs, sections = [] } = ctx;
  const offers = [];
  const remembered = [];
  for (const { trip, inboundTrip } of pairs) {
    const covered = inboundTrip ? [trip, inboundTrip] : [trip];
    // #1643: of a through trip, the legs this provider sells; no offer when it sells none.
    const sold = covered.map((t) => throughTickets.soldPartOf(t, provider, sections));
    if (sold.includes(null)) continue;
    for (const travelClass of classes) {
      for (const flexibility of flexibilities.filter((f) => isOffered(f, { collective, passengers, covered, travelClass, refusals, provider }))) {
        const offer = buildOffer({ trip: sold[0], inboundTrip: sold[1], passengers, flexibility, travelClass, fulfillmentOptions, provider, nowMs, lifetimeMs: shortLivedMs || OFFER_LIFETIME_MS });
        offers.push(offer);
        remembered.push({ offer, trips: covered, passengers, oneFulfillment: flexibility.group?.oneFulfillment === true, shortLivedMs });
      }
    }
  }
  return { offers, remembered };
}

// #611: what the offers of a trip from a variant stop place carry.
function applyStopPlaceVariants(trips, provider, offers, remembered) {
  // The requested-information stop place asks for each passenger's date of
  // birth and phone number.
  if (persons.asksForInformation(trips, provider)) {
    for (const offer of offers) for (const part of offer.admissionOfferParts) part.requestedInformation = persons.REQUESTED;
    for (const entry of remembered) entry.asksInfo = true;
  }
  // The wrong-offers stop place gives offers one cent off.
  const wrongFrom = provider.variants?.wrongOffersFrom;
  if (wrongFrom && trips.some((t) => t.origin?.stopPlaceRef === wrongFrom)) {
    for (const offer of offers) offer.offerSummary.minimalPrice.amount += 1;
  }
}

// #1045: a search from the nearbyStopTrip station gets one more trip, by tram
// from a stop by that station, and its fare offers after the others. No trip
// and no offer otherwise. `ctx` is what fareOffersOf() takes.
function nearbyOf(ctx) {
  const stops = nearbyStopsOf(ctx.body, ctx.provider);
  if (!stops) return { trips: [], offers: [] };
  const trip = nearbyStopTrip(ctx.trips[0], stops, ctx.provider);
  return { trips: [trip], offers: nearbyTripOffers(ctx, trip) };
}

// ── Offers without a trip (#1258) ───────────────────────────────────────────

const TRIP_MEMBERS = ['tripIds', 'tripSpecifications', 'tripSearchCriteria', 'inboundTripIds', 'inboundTripSpecifications'];

// True for a request asking a non-trip offer: nonTripSearchCriteria and no
// trip. Both together are refused.
function isNonTripRequest(body) {
  if (!body || typeof body !== 'object' || body.nonTripSearchCriteria === undefined || body.nonTripSearchCriteria === null) return false;
  const withTrip = TRIP_MEMBERS.filter((m) => body[m] !== undefined && body[m] !== null);
  if (withTrip.length > 0) throw bad(`nonTripSearchCriteria cannot go with ${withTrip.join(', ')}`);
  return true;
}

// One non-trip offer: per passenger an admission valid where asked, for a day
// from `validFrom`, without trip coverage.
function buildNonTripOffer({ asked, validity, passengers, item, travelClass, fulfillmentOptions, provider, nowMs }) {
  const seed = hashOf(`non-trip|${asked.key}`);
  const flexibility = FLEXIBILITIES.find((f) => f.key === item.flexibility);
  // Priced by the product's factor, the same for the same places or zones.
  const base = Math.max(1, Math.round((800 + (seed.readUInt16BE(4) % 1200)) * item.factor * TRAVEL_CLASSES[travelClass] * provider.priceFactor));
  const price = (amount) => ({ amount, currency: provider.currency, scale: 2 });
  const createdOn = new Date(nowMs).toISOString();
  const product = nonTripProductOf(item, travelClass, provider);
  const regionalValidities = nonTrip.regionalValiditiesOf(asked, provider);
  const regionalValiditySummary = nonTrip.regionalValiditySummaryOf(asked, item);
  const admissionOfferParts = passengers.map((passenger) => withOfferConditions({
    objectType: 'AdmissionOfferPart',
    id: `${provider.idPrefix}-ADM-${randomId()}`,
    summary: `${product.summary}, ${product.serviceClass.name} class, ${regionalValiditySummary.shortDescription}`,
    createdOn,
    validFrom: isoAt(validity.ms, validity.offset),
    validUntil: isoAt(validity.ms + item.validityMinutes * 60 * 1000, validity.offset),
    price: price(reducedPrice(base, passenger[CARDS_APPLIED].applied)),
    ...appliedPassengerTypesOf(passenger, provider),
    offerMode: 'INDIVIDUAL',
    isReusable: false,
    passengerRefs: [passenger.externalRef],
    refundable: flexibility.refundable,
    exchangeable: flexibility.exchangeable,
    summaryProductId: product.id,
    products: [{ productId: product.id }],
    availableFulfillmentOptions: fulfillmentOptions,
    isReservationRequired: false,
    regionalValiditySummary,
    regionalValidities: structuredClone(regionalValidities),
  }));
  return {
    offerId: `${provider.idPrefix}-OFR-${randomId()}`,
    summary: `${product.summary}, ${product.serviceClass.name} class, ${regionalValiditySummary.shortDescription}`,
    offerSummary: {
      minimalPrice: price(admissionOfferParts.reduce((sum, part) => sum + part.price.amount, 0)),
      overallServiceClass: product.serviceClass,
      overallTravelClass: travelClass,
      overallFlexibility: flexibility.key,
    },
    createdOn,
    preBookableUntil: new Date(nowMs + OFFER_LIFETIME_MS).toISOString(),
    passengerRefs: passengers.map((p) => p.externalRef),
    products: [product],
    admissionOfferParts,
  };
}

// #1444: a request asking fare parts (FARE_ADMISSION, FARE_RESERVATION, FARE_ANCILLARY).
const asksFares = (criteria) => Array.isArray(criteria?.requestedOfferParts)
  && criteria.requestedOfferParts.some((part) => typeof part === 'string' && part.startsWith('FARE_'));
const faresNeedATrip = () => new HttpError(400, 'FARE_WITHOUT_TRIP_NOT_SUPPORTED', 'Fares need a trip',
  'This provider gives fares for a trip only; ask products, or name a trip.', {}, { pointers: [{ requestPointer: '/offerSearchCriteria/requestedOfferParts' }] });

// #1449: only fare parts were asked without a trip, and none of them is sold.
function noNonTripFareProblem(criteria) {
  const asked = criteria.requestedOfferParts.filter((p) => typeof p === 'string').join(', ');
  return {
    code: 'OFFER_NO_RESULTS',
    title: 'No offer found',
    detail: `Only fare parts were asked (${asked}), so no product is offered; without a trip this provider sells fare admissions only (FARE_ADMISSION), for the flexibilities and tags it lists.`,
  };
}

/**
 * The answer to a non-trip offer request: no trip, an offer per class and
 * non-trip product sold for the kind of request (#1266: a single ride, a pass
 * in zones, a multi-ride card), kept to the product tags or codes asked. The
 * wrong variants (nonTrip.applyVariants) are chosen by the first stop place.
 * #1449: fares asked are sold too (nonTripFares.js), alone when only fare
 * parts are asked; a profile without `nonTrip.fares` refuses them (#1444).
 */
function buildNonTripCollection(request, providerAsIs, nowMs) {
  if (!providerAsIs.nonTrip) throw bad('nonTripSearchCriteria: this provider sells offers for trips only');
  // The urban network's stop places or zones: its own products and rules (network.js).
  if (network.asksNetwork(request.nonTripSearchCriteria, providerAsIs)) {
    return network.networkCollection(request, providerAsIs, nowMs, {
      instant, isoAt, passengersOf, fulfillmentOptionsOf, idPrefix: providerAsIs.idPrefix, lifetimeMs: OFFER_LIFETIME_MS,
      productOf: (item) => nonTripProductOf(item, 'SECOND', providerAsIs),
    });
  }
  const asked = nonTrip.nonTripAsked(request.nonTripSearchCriteria, providerAsIs);
  const faresAsked = asksFares(request.offerSearchCriteria);
  if (faresAsked && !providerAsIs.nonTrip.fares) throw faresNeedATrip();
  // #1437: optional parameters this provider ignores, refuses or answers
  // without offers, from its own stop place or zone.
  const options = applyRequestOptions(request, [], providerAsIs, asked);
  const { body } = options;
  const criteria = body.offerSearchCriteria;
  const provider = inCurrency(providerAsIs, criteria);
  const from = body.nonTripSearchCriteria.validFrom;
  const validity = from === undefined || from === null
    ? { ms: nowMs, offset: provider.utcOffset }
    : instant(from, 'nonTripSearchCriteria.validFrom', provider);
  const passengers = passengersOf(body, provider);
  const askedFlexibilities = wanted(criteria, 'flexibilities', FLEXIBILITIES.map((f) => f.key));
  // #1266: a region asked by NUTS code is sold what a zone is.
  const by = asked.kind === 'places' ? 'PLACES' : 'ZONES';
  const items = provider.nonTrip.products.filter((p) => p.by.includes(by) && (!askedFlexibilities || askedFlexibilities.includes(p.flexibility)));
  const fulfillmentOptions = fulfillmentOptionsOf(body);
  // #1266: a lost ticket or card asked (TICKET_LOST / CARD_LOST) is answered
  // with its replacement only.
  const lost = replacements.lostAsked(criteria, provider);
  const offerOf = (item, travelClass) => buildNonTripOffer({ asked, validity, passengers, item, travelClass, fulfillmentOptions, provider, nowMs });
  // #1449: a request asking fare parts only gets no product offer.
  const productsAsked = !asksOnlyFares(criteria);
  let built = [];
  if (lost.length > 0) {
    built = lost.flatMap((kind) => classesAsked(criteria).map((travelClass) => replacements.asReplacement(
      offerOf(replacements.itemOf(kind, provider), travelClass), kind, provider, `${provider.idPrefix}-FEE-${randomId()}`)));
  } else if (productsAsked) {
    built = classesAsked(criteria).flatMap((travelClass) => items.map((item) => offerOf(item, travelClass)));
  }
  nonTrip.applyVariants(asked, built, provider);
  // #1449: the fare tags asked choose fares, not products.
  const selected = selectProducts(withoutFareTags(criteria, provider), built, { nonTrip: true });
  // Fare admissions only: fare reservations and ancillaries are not sold without a trip.
  const fareOffers = asksFareAdmissions(criteria) && lost.length === 0 ? nonTripFareOffersOf({
    asked, criteria, classes: fareClassesOf(criteria), day: isoAt(validity.ms, validity.offset).slice(0, 10), passengers, provider, nowMs, lifetimeMs: OFFER_LIFETIME_MS,
    serviceClassOf, classFactor: (travelClass) => TRAVEL_CLASSES[travelClass],
  }) : [];
  const offers = options.noOffer ? [] : [...selected.offers, ...fareOffers];
  const productProblems = selected.problems;
  const replacementOf = (offer) => replacements.KINDS.find((kind) => offer.products?.[0]?.productTags?.includes(kind)) || null;
  const remembered = offers.map((offer) => ({
    offer, trips: [], passengers, oneFulfillment: Array.isArray(offer.fares), shortLivedMs: null, replacement: lost.length > 0 ? replacementOf(offer) : null,
  }));
  const problems = [...problemsOf(passengers, built, false, new Set()), ...productProblems, ...options.problems];
  if (faresAsked && !productsAsked && fareOffers.length === 0 && !options.noOffer) problems.push(noNonTripFareProblem(criteria));
  const response = { anonymousPassengerSpecifications: passengers, offers };
  if (problems.length > 0) response.problems = problems;
  return { response, remembered, trips: [] };
}

// #1464: refuse a request that asks more passenger legs than one answer holds.
function checkPassengerLegs(passengers, pairs) {
  const legsOf = (trip) => (Array.isArray(trip?.legs) && trip.legs.length > 0 ? trip.legs.length : 1);
  const legs = pairs.reduce((n, pair) => n + legsOf(pair.trip) + (pair.inboundTrip ? legsOf(pair.inboundTrip) : 0), 0);
  if (passengers.length * legs > MAX_PASSENGER_LEGS) {
    throw bad(`${passengers.length} passengers on ${legs} legs (every trip asked, and both directions of a return) is more than one request may ask: at most ${MAX_PASSENGER_LEGS} passenger legs. Ask fewer trips or passengers at a time.`);
  }
}

function buildOfferCollection(asked, providerAsIs, realNowMs, known = {}) {
  if (isNonTripRequest(asked)) return buildNonTripCollection(asked, providerAsIs, realNowMs);
  const trips = tripsOf(asked, providerAsIs, known);
  // #1626: the offers of a trip from a stop place on a clock of its own are made on it.
  const clockSkewMs = clockSkewMsOf(trips, providerAsIs);
  const nowMs = realNowMs + clockSkewMs;
  // #227: optional parameters this provider ignores, refuses or answers without offers.
  const options = applyRequestOptions(asked, trips, providerAsIs);
  const { body } = options;
  // #780: the variant stop place answers as if no criteria were sent.
  const ignoresOptions = trips.some((t) => t.origin?.stopPlaceRef === providerAsIs.variants?.ignoresOfferOptionsFrom);
  const criteria = ignoresOptions ? undefined : body.offerSearchCriteria;
  const provider = inCurrency(providerAsIs, criteria);
  const shortLivedMs = shortLivedMsOf(trips, provider);
  const passengers = passengersOf(body, provider);
  const outboundTrips = outboundTripsOf(returnOf(body), known, trips);
  // #704: a departure in the past is refused; one beyond the horizon gets no offer.
  const beyondHorizon = horizonProblem([...outboundTrips, ...trips], provider, nowMs);
  const askedFlexibilities = wanted(criteria, 'flexibilities', FLEXIBILITIES.map((f) => f.key));
  const flexibilities = tariffsOf(provider).filter((f) => !askedFlexibilities || askedFlexibilities.includes(f.key));
  const classes = classesAsked(criteria);
  const fulfillmentOptions = fulfillmentOptionsOf(body);
  const collective = criteria?.offerMode === 'COLLECTIVE';
  const refusals = new Set();
  // Both directions: one offer covers an outbound trip and an inbound one.
  const pairs = outboundTrips.length > 0
    ? outboundTrips.flatMap((outbound) => trips.map((inbound) => ({ trip: outbound, inboundTrip: inbound })))
    : trips.map((trip) => ({ trip }));
  checkPassengerLegs(passengers, pairs);
  // #1046: a request asking for fare parts only gets no product offer.
  const productsAsked = !asksOnlyFares(criteria);
  const built = offersOfPairs(beyondHorizon || !productsAsked ? [] : pairs, {
    classes, flexibilities, collective, passengers, refusals, fulfillmentOptions, provider, nowMs, shortLivedMs,
    sections: sectionsOf(body),
  });
  const { remembered } = built;
  applyStopPlaceVariants(trips, provider, built.offers, remembered);
  // #780: offers asked by product tag or product code.
  const { offers: productOffers, problems: productProblems } = productsAsked ? selectProducts(criteria, built.offers) : { offers: [], problems: [] };
  // #903: fare offers for a requested section, next to the product offers
  // (alone when only fare parts are asked, #1046).
  const fareContext = {
    body, criteria, trips, passengers, provider, nowMs, lifetimeMs: shortLivedMs || OFFER_LIFETIME_MS, fulfillmentOptions,
    cardOf: (p) => p[CARDS_APPLIED].applied,
  };
  const fareOffers = beyondHorizon ? [] : fareOffersOf(fareContext);
  const nearby = beyondHorizon ? { trips: [], offers: [] } : nearbyOf(fareContext);
  const offers = options.noOffer ? [] : [...productOffers, ...fareOffers, ...nearby.offers];
  // #906: a fare offer is booked like any other, so it is remembered too.
  for (const offer of fareOffers) remembered.push({ offer, trips, passengers, oneFulfillment: true, shortLivedMs });
  for (const offer of nearby.offers) remembered.push({ offer, trips: nearby.trips, passengers, oneFulfillment: true, shortLivedMs });
  const allTrips = [...outboundTrips, ...trips, ...nearby.trips];
  const problems = [...problemsOf(passengers, built.offers, collective && productsAsked, refusals), ...productProblems, ...options.problems];
  const partsProblem = partsProblemOf({ productsAsked, fareOffers, unanswered: beyondHorizon || options.noOffer, body, criteria, provider });
  if (partsProblem) problems.push(partsProblem);
  if (beyondHorizon) problems.push(beyondHorizon);
  const response = { anonymousPassengerSpecifications: passengers, trips: allTrips, offers };
  if (problems.length > 0) response.problems = problems;
  keepClock(remembered, clockSkewMs);
  return { response, remembered, trips: allTrips, clockSkewMs };
}

// #1626: the booking of offers made on a clock of their own is on that clock too.
function keepClock(remembered, clockSkewMs) {
  if (clockSkewMs === 0) return;
  for (const entry of remembered) entry.clockSkewMs = clockSkewMs;
}

module.exports = { buildOfferCollection, productsOf, tripFromSearch, OFFER_LIFETIME_MS, MAX_PASSENGER_LEGS };
