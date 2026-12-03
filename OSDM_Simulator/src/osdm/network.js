// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * network.js — an urban network sold without a trip (#1539), on the model of
 * Île-de-France Mobilités (IDFM): the business case of a retailer that books
 * a ticket directly (OSDM proposal #1621) on a network of several modes.
 *
 * The stop places are IDFM's, from its stop register (Référentiel des arrêts,
 * Licence Ouverte v2.0, Etalab; the profile's `network.source` says when they
 * were read), written as URNs of the simulator's own scheme:
 * `urn:x_idfm:zdc:<id>` for an interchange (zone de correspondance: every mode
 * there) and `urn:x_idfm:zda:<id>` for the stop place of one mode in it (zone
 * d'arrêt). The products follow IDFM's tariff of 1 January 2026 under the
 * simulator's own codes (`SIM_IDF_…`). What chooses the product is what
 * chooses it on that network, never the fare zone:
 * - the mode: a ticket for metro, train and RER, another for bus and tram;
 *   naming one mode's stop place (a zone d'arrêt) keeps to that mode;
 * - an airport station: the metro, train and RER ticket is not valid there,
 *   the airport ticket only there;
 * - the duration: a day pass, sold for the zones, at most `daysAhead` days
 *   ahead;
 * - the passenger's age on the day: free under `ages.freeUnder`, the reduced
 *   price under `ages.reducedUnder`.
 * A single ticket is asked between two stop places; the day pass in zones.
 * Prices are fixed, in the network's currency only. A product that is not
 * sold for what was asked has a reason, which a direct booking of it gives.
 *
 * A request naming the network's stop places or zones is answered here; one
 * naming them with the provider's own is refused. Every profile holds the
 * network (#824); a direct booking of it is zeta's, as any direct booking.
 */

const crypto = require('crypto');
const { HttpError } = require('../http');
const { withOfferConditions } = require('./afterSales');
const { selectProducts } = require('./productSelection');

const SCHEME = 'urn:x_idfm:';
const DAY_MS = 24 * 60 * 60 * 1000;
const MODE_WORDS = { METRO: 'metro', RAIL: 'train and RER', TRAM: 'tram', BUS: 'bus' };
const REFUND = { NON_FLEXIBLE: ['NO', 'NO'], SEMI_FLEXIBLE: ['WITH_CONDITION', 'WITH_CONDITION'], FULL_FLEXIBLE: ['YES', 'YES'] };

const bad = (detail) => new HttpError(400, 'VALIDATION_ERROR', 'The offer request is not valid', detail);
const randomId = () => crypto.randomBytes(8).toString('hex');
const isSet = (v) => v !== undefined && v !== null;
const modesText = (modes) => modes.map((m) => MODE_WORDS[m] || m).join(', ');

// ── where ──────────────────────────────────────────────────────────────────

/** The interchange and, for one mode's stop place, the stop a URN names; null when the network has none. */
function placeOfRef(network, ref) {
  for (const place of network.places) {
    if (place.id === ref) return { place, stop: null };
    const stop = place.stops.find((s) => s.id === ref);
    if (stop) return { place, stop };
  }
  return null;
}

const zoneOfId = (network, id) => network.zones.find((z) => z.id === id) || null;

/** True when a non-trip request names the network's stop places or zones; refused when it mixes them with the provider's own. */
function asksNetwork(criteria, provider) {
  const network = provider.network;
  if (!network || !criteria || typeof criteria !== 'object' || Array.isArray(criteria)) return false;
  const refs = Array.isArray(criteria.places) ? criteria.places.map((p) => p?.stopPlaceRef) : [];
  const zones = Array.isArray(criteria.zones) ? criteria.zones.map((z) => z?.id) : [];
  const ours = [...refs.map((r) => typeof r === 'string' && r.startsWith(SCHEME)), ...zones.map((id) => Boolean(zoneOfId(network, id)))];
  if (!ours.includes(true)) return false;
  if (ours.includes(false)) throw bad(`nonTripSearchCriteria: the stop places and zones of the ${network.name} (${SCHEME}…, ${network.zones[0].id}…) cannot be asked with others`);
  return true;
}

// The two ends of a single ticket: stop places of the network, two interchanges.
function endsAsked(list, network) {
  if (list.length !== 2) throw bad(`nonTripSearchCriteria.places: a ticket of the ${network.name} is asked between two stop places (${list.length} named)`);
  const ends = list.map((given, i) => {
    if (!given || given.objectType !== 'StopPlaceRef' || typeof given.stopPlaceRef !== 'string') throw bad(`nonTripSearchCriteria.places[${i}]: only a StopPlaceRef is provided`);
    const found = placeOfRef(network, given.stopPlaceRef);
    if (!found) throw bad(`nonTripSearchCriteria.places[${i}]: "${given.stopPlaceRef.slice(0, 60)}" is not a stop place of the ${network.name} (GET /places lists them)`);
    const modes = found.stop ? [found.stop.mode] : [...new Set(found.place.stops.map((s) => s.mode))];
    return { ref: given.stopPlaceRef, name: (found.stop || found.place).name, place: found.place, modes };
  });
  if (ends[0].place.id === ends[1].place.id) throw bad(`nonTripSearchCriteria.places: both stop places are in one interchange (${ends[0].place.name})`);
  return ends;
}

// The zones asked: zones of the network, defined by its authority.
function zonesAsked(list, network) {
  if (list.length === 0 || list.length > network.zones.length) throw bad(`nonTripSearchCriteria.zones must hold 1 to ${network.zones.length} zones`);
  return list.map((given, i) => {
    const zone = zoneOfId(network, given?.id);
    if (!zone) throw bad(`nonTripSearchCriteria.zones[${i}] is not a zone of the ${network.name} (GET /zones lists them)`);
    if (given.carrier !== network.authority) throw bad(`nonTripSearchCriteria.zones[${i}].carrier: zone "${zone.id}" is defined by ${network.authority}`);
    return zone;
  });
}

/** What a request asks of the network: `{ kind: 'places', ends }` or `{ kind: 'zones', zones }`. */
function askedOf(criteria, network) {
  const kinds = ['places', 'zones', 'nutsCodes'].filter((m) => isSet(criteria[m]));
  if (kinds.length !== 1 || !Array.isArray(criteria[kinds[0]])) throw bad('nonTripSearchCriteria must name either places or zones');
  if (kinds[0] === 'places') return { kind: 'places', ends: endsAsked(criteria.places, network) };
  return { kind: 'zones', zones: zonesAsked(criteria.zones, network) };
}

// ── what is sold ───────────────────────────────────────────────────────────

// The local day (YYYY-MM-DD) of an instant, in an offset.
function dayAt(ms, offset) {
  const sign = offset.startsWith('-') ? -1 : 1;
  const minutes = sign * (Number(offset.slice(1, 3)) * 60 + Number(offset.slice(4, 6)));
  return new Date(ms + minutes * 60000).toISOString().slice(0, 10);
}

const daysBetween = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);

// Why a product sold by places is not sold between the two ends, or null.
function placeRefusal(product, ends) {
  const without = ends.find((end) => !end.modes.some((m) => product.modes.includes(m)));
  if (without) {
    return `${product.name} is valid on ${modesText(product.modes)} only; ${without.name} (${without.ref}) is asked for ${modesText(without.modes)}.`;
  }
  const airport = ends.find((end) => end.place.airport);
  if (product.airports === 'EXCLUDED' && airport) {
    return `${product.name} is not valid at an airport station (${airport.place.name}): the airport ticket is.`;
  }
  if (product.airports === 'REQUIRED' && !airport) return `${product.name} is sold to or from an airport station only.`;
  return null;
}

/**
 * Why a product is not sold for what was asked, or null when it is: the kind
 * of request (between stop places, in zones), the modes and airport stations
 * of the two ends, the day of a pass (not past, at most `daysAhead` ahead).
 */
function refusalOf(product, asked, { day, today }) {
  if (product.by === 'PLACES' && asked.kind !== 'places') return `${product.name} is asked between two stop places, not in zones.`;
  if (product.by === 'ZONES' && asked.kind !== 'zones') return `${product.name} is asked for the zones, not between stop places.`;
  if (asked.kind === 'places') return placeRefusal(product, asked.ends);
  const ahead = daysBetween(today, day);
  if (ahead < 0) return `${product.name} is not sold for a day already past (${day}).`;
  if (isSet(product.daysAhead) && ahead > product.daysAhead) {
    return `${product.name} is sold at most ${product.daysAhead} days ahead: ${day} is ${ahead} days ahead.`;
  }
  return null;
}

// The age of a passenger on a day, or null without a date of birth.
function ageOn(dateOfBirth, day) {
  if (typeof dateOfBirth !== 'string') return null;
  const [y, m, d] = dateOfBirth.split('-').map(Number);
  const [ty, tm, td] = day.split('-').map(Number);
  return ty - y - (tm < m || (tm === m && td < d) ? 1 : 0);
}

/** A passenger's price of a product on a day, in hundredths, and the band that gave it. */
function priceOf(product, passenger, day, network) {
  const age = ageOn(passenger.dateOfBirth, day);
  if (age !== null && age < network.ages.freeUnder) return { amount: 0, band: 'free' };
  if (age !== null && age < network.ages.reducedUnder && isSet(product.reducedPrice)) return { amount: product.reducedPrice, band: 'reduced' };
  return { amount: product.price, band: age !== null && age >= network.ages.reducedUnder ? 'adult' : 'full' };
}

function appliedTypeOf(passenger, band, network) {
  // The types of gamma's age bands (ageTariffs.js): a young child free, a child reduced.
  if (band === 'free') return [{ passengerRef: passenger.externalRef, type: 'YOUNG_CHILD', description: `Child under ${network.ages.freeUnder}: travels free` }];
  if (band === 'reduced') return [{ passengerRef: passenger.externalRef, type: 'CHILD', description: `Child aged ${network.ages.freeUnder} to ${network.ages.reducedUnder - 1}: reduced price` }];
  if (band === 'adult') return [{ passengerRef: passenger.externalRef, type: 'ADULT', description: `Aged ${network.ages.reducedUnder} or more: full price` }];
  return null;
}

// ── the answer ─────────────────────────────────────────────────────────────

function regionalValidityOf(asked, network) {
  if (asked.kind === 'places') {
    return [{
      seqNb: 1,
      route: {
        routeSummary: asked.ends.map((e) => e.name).join(' - '),
        routeItem: { routeItemIndices: [0, 1] },
        routeItemList: asked.ends.map((e) => ({ station: { objectType: 'StopPlace', id: e.ref, name: e.name } })),
      },
    }];
  }
  // A day pass is valid in every zone of the network.
  return network.zones.map((zone, i) => ({ seqNb: i + 1, zone: { carrier: network.authority, name: zone.name, zoneIds: [zone.zoneId] } }));
}

function summaryOf(product, asked, network) {
  const where = asked.kind === 'places'
    ? `between ${asked.ends.map((e) => e.name).join(' and ')}`
    : `in ${network.zones[0].name} to ${network.zones.at(-1).name.replace(/^Zone /, '')}`;
  const minutes = product.validityMinutes;
  const how = minutes % 1440 === 0 ? 'for the day' : `for ${minutes} minutes from the first validation`;
  return { description: `${product.name}, valid ${where}, ${how}`, shortDescription: asked.kind === 'places' ? asked.ends.map((e) => e.name).join(' - ') : network.name };
}

// One offer of a product: per passenger an admission at its price.
function offerOf(product, asked, ctx) {
  const { network, passengers, day, validity, fulfillmentOptions, nowMs, h } = ctx;
  const osdmProduct = h.productOf(product);
  const createdOn = new Date(nowMs).toISOString();
  const from = product.by === 'ZONES' ? Date.parse(`${day}T00:00:00${network.utcOffset}`) : validity.ms;
  const offset = product.by === 'ZONES' ? network.utcOffset : validity.offset;
  const summary = summaryOf(product, asked, network);
  const validities = regionalValidityOf(asked, network);
  const [refundable, exchangeable] = REFUND[product.flexibility];
  const admissionOfferParts = passengers.map((passenger) => {
    const { amount, band } = priceOf(product, passenger, day, network);
    const applied = appliedTypeOf(passenger, band, network);
    return withOfferConditions({
      objectType: 'AdmissionOfferPart',
      id: `${h.idPrefix}-ADM-${randomId()}`,
      summary: `${product.name}, ${summary.shortDescription}`,
      createdOn,
      validFrom: h.isoAt(from, offset),
      validUntil: h.isoAt(from + product.validityMinutes * 60000, offset),
      price: { amount, currency: network.currency, scale: 2 },
      ...(applied ? { appliedPassengerTypes: applied } : {}),
      offerMode: 'INDIVIDUAL',
      isReusable: false,
      passengerRefs: [passenger.externalRef],
      refundable,
      exchangeable,
      summaryProductId: osdmProduct.id,
      products: [{ productId: osdmProduct.id }],
      availableFulfillmentOptions: fulfillmentOptions,
      isReservationRequired: false,
      regionalValiditySummary: summary,
      regionalValidities: structuredClone(validities),
    });
  });
  return {
    offerId: `${h.idPrefix}-OFR-${randomId()}`,
    summary: `${product.name}, ${summary.shortDescription}`,
    offerSummary: {
      minimalPrice: { amount: admissionOfferParts.reduce((sum, part) => sum + part.price.amount, 0), currency: network.currency, scale: 2 },
      overallServiceClass: osdmProduct.serviceClass,
      overallTravelClass: osdmProduct.travelClass,
      overallFlexibility: product.flexibility,
    },
    createdOn,
    preBookableUntil: new Date(nowMs + h.lifetimeMs).toISOString(),
    passengerRefs: passengers.map((p) => p.externalRef),
    products: [osdmProduct],
    admissionOfferParts,
  };
}

// The network sells in its own currency only, and in one class.
function checkCriteria(criteria, network) {
  const currency = criteria?.currency;
  if (isSet(currency) && currency !== '' && currency !== network.currency) {
    throw new HttpError(400, 'CURRENCY_NOT_SUPPORTED', 'Currency not supported', `The ${network.name} sells in ${network.currency} only (${String(currency).slice(0, 3)} asked).`);
  }
  const classes = Array.isArray(criteria?.travelClasses) ? criteria.travelClasses.filter((c) => c === 'FIRST' || c === 'SECOND') : [];
  return classes.length === 0 || classes.includes('SECOND');
}

/**
 * The answer to a non-trip request naming the network: an offer per product
 * sold for it (kept to the products asked), `notOffered` the reason of each
 * product that is not. None sold: OFFER_NO_RESULTS with those reasons.
 * `h` holds offers.js's helpers (instant, isoAt, passengersOf,
 * fulfillmentOptionsOf, productOf, idPrefix, lifetimeMs).
 */
function networkCollection(body, provider, nowMs, h) {
  const network = provider.network;
  const criteria = body.offerSearchCriteria;
  const inClass = checkCriteria(criteria, network);
  const asked = askedOf(body.nonTripSearchCriteria, network);
  const from = body.nonTripSearchCriteria.validFrom;
  const validity = isSet(from) ? h.instant(from, 'nonTripSearchCriteria.validFrom', provider) : { ms: nowMs, offset: network.utcOffset };
  const day = dayAt(validity.ms, network.utcOffset);
  const passengers = h.passengersOf(body, provider);
  const ctx = { network, passengers, day, validity, fulfillmentOptions: h.fulfillmentOptionsOf(body), nowMs, h };
  const notOffered = {};
  const built = [];
  for (const product of network.products) {
    const why = inClass ? refusalOf(product, asked, { day, today: dayAt(nowMs, network.utcOffset) }) : `The ${network.name} has one class (SECOND).`;
    if (why) notOffered[product.code] = why;
    else built.push(offerOf(product, asked, ctx));
  }
  const selected = selectProducts(criteria, built, { nonTrip: true });
  const problems = [...selected.problems];
  if (selected.offers.length === 0 && built.length === 0) {
    problems.push({ code: 'OFFER_NO_RESULTS', title: 'No offer found', detail: Object.values(notOffered).join(' ') });
  }
  const remembered = selected.offers.map((offer) => ({ offer, trips: [], passengers, oneFulfillment: false, shortLivedMs: null, replacement: null }));
  const response = { anonymousPassengerSpecifications: passengers, offers: selected.offers };
  if (problems.length > 0) response.problems = problems;
  return { response, remembered, trips: [], notOffered };
}

// ── master data ────────────────────────────────────────────────────────────

/** The network's stop places for GET /places: its interchanges. */
const stopPlacesOf = (provider) => (provider.network ? provider.network.places.map((p) => ({ objectType: 'StopPlace', id: p.id, name: p.name })) : []);

/** GET /places/{id}: an interchange or one mode's stop place of the network, or null. */
function stopPlaceById(provider, id) {
  if (!provider.network) return null;
  const found = placeOfRef(provider.network, id);
  if (!found) return null;
  const name = found.stop ? `${found.stop.name} (${MODE_WORDS[found.stop.mode]})` : found.place.name;
  return { objectType: 'StopPlace', id, name };
}

/** The network's fare zones for GET /zones, each with the interchanges in it, defined by its authority. */
function zoneDefinitionsOf(provider) {
  const network = provider.network;
  if (!network) return [];
  return network.zones.map((zone) => {
    const places = network.places.filter((p) => p.fareZone === zone.fareZone).map((p) => ({ objectType: 'StopPlaceRef', stopPlaceRef: p.id }));
    return { id: zone.id, name: zone.name, carrier: network.authority, ...(places.length > 0 ? { places } : {}) };
  });
}

module.exports = {
  SCHEME, asksNetwork, askedOf, refusalOf, priceOf, ageOn, dayAt, networkCollection,
  stopPlacesOf, stopPlaceById, zoneDefinitionsOf,
};
