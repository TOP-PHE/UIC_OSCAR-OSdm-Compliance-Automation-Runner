// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * bruno-non-trip.test.js — #1258: offers without a trip, by stop places or
 * by zones (library-bruno/nonTrip.js), and the parser's NON_TRIP branch.
 */

let envStore = {};
let sent = [];
let answers = [];
global.bru = {
  getEnvVar: (k) => (Object.prototype.hasOwnProperty.call(envStore, k) ? envStore[k] : undefined),
  setEnvVar: (k, v) => { envStore[k] = v; },
  deleteEnvVar: (k) => { delete envStore[k]; },
  sendRequest: (options, callback) => { sent.push(options); const next = answers.shift(); callback(null, next); },
};

let mockLogs = [];
jest.mock('../../../Bruno_Collection/library-bruno/displays.js', () => ({
  validationLogger: (line) => { mockLogs.push(line); },
  logStepStart: () => {},
}));

const NT = require('../../../Bruno_Collection/library-bruno/nonTrip.js');

const CENTRAL = 'urn:uic:stn:0000040';
const AIRPORT = 'urn:uic:stn:0000041';
const stop = (stopPlaceRef) => ({ objectType: 'StopPlaceRef', stopPlaceRef });
const route = (...refs) => ({ seqNb: 1, route: { routeItemList: refs.map((id) => ({ station: { objectType: 'StopPlace', id, name: id } })) } });
const admission = (extra = {}) => ({
  objectType: 'AdmissionOfferPart',
  id: 'A1',
  regionalValiditySummary: { description: 'Central - Airport', shortDescription: 'C - A' },
  regionalValidities: [route(CENTRAL, AIRPORT)],
  ...extra,
});
const PLACES = { by: 'PLACES', places: [stop(CENTRAL), stop(AIRPORT)], zones: [] };
const ZONES = { by: 'ZONES', places: [], zones: [{ id: 'SIM-CITY', carrier: 'urn:x_osdm_simulator:carrier:gamma' }] };
const failed = (checks) => checks.filter((c) => !c.ok && c.level !== 'warn').map((c) => c.name);
const warned = (checks) => checks.filter((c) => !c.ok && c.level === 'warn').map((c) => c.name);

beforeEach(() => {
  envStore = { api_base: 'https://provider.example/osdm', osdmVersion: '3.8.0', access_token: 'tok' };
  sent = [];
  answers = [];
  mockLogs = [];
});

describe('the trip requirement', () => {
  test('stop places as URNs or UIC codes, two or more', () => {
    const r = NT.nonTripRequirementOf({ tripType: 'NON_TRIP', nonTrip: { by: 'PLACES', places: ['0000040', AIRPORT], validFrom: '%TRIP_DATE%T00:00:00+01:00' } });
    expect(r.problem).toBeUndefined();
    expect(r.places).toEqual([stop('urn:uic:stn:0000040'), stop(AIRPORT)]);
    expect(r.validFrom).toBe('%TRIP_DATE%T00:00:00+01:00');
  });

  test('by is PLACES when not given; a lookup name stands in for the places', () => {
    const r = NT.nonTripRequirementOf({ nonTrip: { places: [], placeLookup: '  Simtown ' } });
    expect(r).toMatchObject({ by: 'PLACES', places: [], placeLookup: 'Simtown' });
  });

  test('refused: no nonTrip, an unknown by, one place, a place that is no stop place, nothing to look up, a zone without carrier', () => {
    for (const requirement of [
      { tripType: 'NON_TRIP' },
      { nonTrip: { by: 'LINES' } },
      { nonTrip: { places: [CENTRAL] } },
      { nonTrip: { places: [CENTRAL, 'Simtown Airport'] } },
      { nonTrip: { places: 'AUTO' } },
      { nonTrip: { by: 'ZONES', zones: [{ id: 'SIM-CITY' }] } },
    ]) {
      expect(NT.nonTripRequirementOf(requirement).problem).toEqual(expect.any(String));
    }
  });

  test('zones given, or none (AUTO) to take one from GET /zones', () => {
    expect(NT.nonTripRequirementOf({ nonTrip: { by: 'zones', zones: [{ id: 'Z1', carrier: 'urn:c' }] } }).zones).toEqual([{ id: 'Z1', carrier: 'urn:c' }]);
    expect(NT.nonTripRequirementOf({ nonTrip: { by: 'ZONES', zones: 'AUTO' } })).toMatchObject({ by: 'ZONES', zones: [] });
  });
});

describe('the request', () => {
  test('nonTripSearchCriteria, and no trip member left', () => {
    const request = {
      tripSearchCriteria: { origin: stop(CENTRAL) }, tripIds: ['T'], requestedSections: [], anonymousPassengerSpecifications: [{ externalRef: 'P1' }],
    };
    const out = NT.nonTripOfferRequest(request, NT.nonTripCriteria({ ...PLACES, validFrom: '2026-11-20T00:00:00+01:00' }));
    expect(out).toEqual({
      anonymousPassengerSpecifications: [{ externalRef: 'P1' }],
      nonTripSearchCriteria: { validFrom: '2026-11-20T00:00:00+01:00', places: [stop(CENTRAL), stop(AIRPORT)] },
    });
    expect(NT.nonTripCriteria(ZONES)).toEqual({ zones: ZONES.zones });
  });

  test('POST /places asks stop places only', () => {
    expect(NT.placeRequest('Praha')).toEqual({ placeInput: { name: 'Praha' }, restrictions: { type: 'STOP', numberOfResults: 5 } });
  });
});

describe('the lookups', () => {
  test('POST /places: the stop places are kept, another kind of place is warned and left out', () => {
    const body = { places: [
      { objectType: 'StopPlace', id: CENTRAL, name: 'Central' },
      { objectType: 'Address', id: 'urn:addr:1', name: 'Main street 1' },
      { objectType: 'StopPlace', id: AIRPORT, name: 'Airport' },
    ] };
    const r = NT.checkPlaceAnswer(200, body, 'Simtown');
    expect(r.stops.map((p) => p.id)).toEqual([CENTRAL, AIRPORT]);
    expect(failed(r.checks)).toEqual([]);
    expect(warned(r.checks)).toEqual(['POST /places: only stop places for a request of type STOP']);
  });

  test('POST /places: fewer than two stop places fails; 501 is not implemented, with no check', () => {
    expect(failed(NT.checkPlaceAnswer(200, { places: [{ objectType: 'StopPlace', id: CENTRAL, name: 'C' }] }, 'x').checks))
      .toEqual(['POST /places: at least two stop places to ask offers between']);
    expect(NT.checkPlaceAnswer(501, null, 'x')).toEqual({ checks: [], stops: [], notImplemented: true });
    expect(failed(NT.checkPlaceAnswer(500, null, 'x').checks)).toEqual(['POST /places (“x”): HTTP 200 — actual 500']);
  });

  test('GET /zones: the first zone with an id and a carrier', () => {
    const r = NT.checkZonesAnswer(200, { zones: [{ id: 'NO-CARRIER' }, { id: 'Z1', carrier: 'urn:c', name: 'Z' }] });
    expect(r.zone).toMatchObject({ id: 'Z1', carrier: 'urn:c' });
    expect(failed(r.checks)).toEqual([]);
    expect(failed(NT.checkZonesAnswer(200, { zones: [] }).checks)).toHaveLength(1);
    expect(NT.checkZonesAnswer(404, null).notImplemented).toBe(true);
  });
});

describe('the offers', () => {
  test('a right answer passes: no trip, no coverage, the validity names the places asked', () => {
    const checks = NT.checkNonTripOffers({ offers: [{ offerId: 'O1', admissionOfferParts: [admission()] }] }, PLACES, '3.8.0');
    expect(failed(checks)).toEqual([]);
    expect(warned(checks)).toEqual([]);
  });

  test('a trip, or a trip coverage, fails', () => {
    const body = { trips: [{ id: 'T1' }], offers: [{ offerId: 'O1', tripCoverage: { coveredTripId: 'T1' }, admissionOfferParts: [admission({ tripCoverage: { coveredTripId: 'T1' } })] }] };
    expect(failed(NT.checkNonTripOffers(body, PLACES, '3.8.0'))).toEqual([
      'Non-trip offers: the answer gives no trip',
      'Non-trip offers: no offer or offer part covers a trip (tripCoverage absent)',
    ]);
  });

  test('no regional validity fails; no summary is a warning', () => {
    const part = admission();
    delete part.regionalValidities;
    delete part.regionalValiditySummary;
    const checks = NT.checkNonTripOffers({ offers: [{ admissionOfferParts: [part] }] }, PLACES, '3.8.0');
    expect(failed(checks)).toEqual(['Non-trip offers: each admission says where it is valid (regionalValidities) — 1 admission']);
    expect(warned(checks)).toEqual(['Non-trip offers: each admission has a regionalValiditySummary with its description']);
  });

  test('3.6 expects the one regionalValidity; from 3.7 the deprecated member alone is a warning', () => {
    const single = admission({ regionalValidities: undefined, regionalValidity: route(CENTRAL, AIRPORT) });
    const body = { offers: [{ admissionOfferParts: [single] }] };
    const old = NT.checkNonTripOffers(body, PLACES, '3.6.0');
    expect(failed(old)).toEqual([]);
    expect(warned(old)).toEqual([]);
    expect(old[2].name).toContain('(regionalValidity)');
    expect(warned(NT.checkNonTripOffers(body, PLACES, '3.8.0'))).toEqual(['Non-trip offers: regionalValidities, not the deprecated regionalValidity (OSDM 3.7+)']);
  });

  test('a validity naming nothing fails; one leaving a place out, or a zone of another carrier, warns', () => {
    expect(failed(NT.checkNonTripOffers({ offers: [{ admissionOfferParts: [admission({ regionalValidities: [{ seqNb: 1 }] })] }] }, PLACES, '3.8.0')))
      .toEqual(['Non-trip offers: each regional validity names a zone, route, train link, line or polygon']);
    expect(warned(NT.checkNonTripOffers({ offers: [{ admissionOfferParts: [admission({ regionalValidities: [route('urn:uic:stn:40', 'urn:uic:stn:0000099')] })] }] }, PLACES, '3.8.0')))
      .toEqual(['Non-trip offers: the regional validity names every stop place asked']);
    const zone = (carrier) => admission({ regionalValidities: [{ seqNb: 1, zone: { carrier, name: 'City' } }] });
    expect(warned(NT.checkNonTripOffers({ offers: [{ admissionOfferParts: [zone('urn:x_osdm_simulator:carrier:gamma')] }] }, ZONES, '3.8.0'))).toEqual([]);
    expect(warned(NT.checkNonTripOffers({ offers: [{ admissionOfferParts: [zone('urn:other')] }] }, ZONES, '3.8.0')))
      .toEqual(['Non-trip offers: the regional validity names a zone of the carrier asked']);
  });

  // The one rule of the library (stopPlaces.js, tested in bruno-stop-places.test.js).
  test('a stop place asked is named under another spelling: no leading zeros, capitals, a space after', () => {
    const named = (...refs) => warned(NT.checkNonTripOffers({ offers: [{ admissionOfferParts: [admission({ regionalValidities: [route(...refs)] })] }] }, PLACES, '3.8.0'));
    expect(named('urn:uic:stn:40', 'urn:uic:stn:41')).toEqual([]);
    expect(named('URN:UIC:STN:0000040', `${AIRPORT} `)).toEqual([]);
    expect(named('urn:uic:stn:40', 'urn:uic:stn:42')).toEqual(['Non-trip offers: the regional validity names every stop place asked']);
    expect(NT.sameStopPlace).toBeUndefined();
  });
});

describe('the booking', () => {
  test('booked admissions keep the validity, nothing covers a trip', () => {
    const booking = { bookedOffers: [{ admissions: [{ ...admission(), objectType: 'Admission' }] }], fulfillments: [{ id: 'F1' }] };
    expect(failed(NT.checkNonTripBooking(booking, PLACES, '3.8.0', 'Confirmed'))).toEqual([]);
    const covered = { bookedOffers: [{ tripCoverage: { coveredTripId: 'T' }, admissions: [{ objectType: 'Admission' }] }] };
    expect(failed(NT.checkNonTripBooking(covered, PLACES, '3.8.0', 'Pre-booked'))).toEqual([
      'Pre-booked: non-trip booking — nothing covers a trip (tripCoverage absent)',
      'Pre-booked: non-trip booking: each admission says where it is valid (regionalValidities) — 1 admission',
    ]);
  });
});

describe('the run (01 before-request and after-response)', () => {
  const recorded = [];
  const test2 = (name, fn) => { try { fn(); recorded.push({ name, ok: true }); } catch (e) { recorded.push({ name, ok: false, message: e.message }); } };
  beforeEach(() => { recorded.length = 0; });

  test('not a non-trip sale: nothing is sent or changed', async () => {
    envStore.TripType = 'SEARCH';
    envStore.OfferCollectionRequest = '{"tripSearchCriteria":{}}';
    await NT.prepareNonTripRequest();
    expect(sent).toEqual([]);
    expect(envStore.OfferCollectionRequest).toBe('{"tripSearchCriteria":{}}');
    expect(NT.checkNonTripLookup(test2)).toBe(false);
  });

  test('stop places from POST /places, then the request without a trip', async () => {
    envStore.TripType = 'NON_TRIP';
    envStore.nonTripRequirement = JSON.stringify({ by: 'PLACES', places: [], placeLookup: 'Simtown', zones: [], validFrom: '2026-11-20T00:00:00+01:00' });
    envStore.OfferCollectionRequest = JSON.stringify({ anonymousPassengerSpecifications: [{ externalRef: 'P1' }] });
    answers.push({ status: 200, data: { places: [{ objectType: 'StopPlace', id: CENTRAL, name: 'Central' }, { objectType: 'StopPlace', id: AIRPORT, name: 'Airport' }] } });
    await NT.prepareNonTripRequest();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ method: 'POST', url: 'https://provider.example/osdm/places' });
    expect(JSON.parse(sent[0].data)).toEqual(NT.placeRequest('Simtown'));
    expect(sent[0].headers.traceparent).toEqual(expect.any(String));
    expect(JSON.parse(envStore.OfferCollectionRequest).nonTripSearchCriteria).toEqual({ validFrom: '2026-11-20T00:00:00+01:00', places: [stop(CENTRAL), stop(AIRPORT)] });
    expect(NT.checkNonTripLookup(test2)).toBe(false);
    expect(recorded.every((r) => r.ok)).toBe(true);
    expect(recorded.length).toBeGreaterThan(0);
  });

  test('a zone from GET /zones; none ends the scenario with a failed check', async () => {
    envStore.TripType = 'NON_TRIP';
    envStore.nonTripRequirement = JSON.stringify({ by: 'ZONES', places: [], zones: [], validFrom: null });
    envStore.OfferCollectionRequest = '{}';
    answers.push({ status: 200, data: { zones: [{ id: 'SIM-CITY', carrier: 'urn:c', name: 'City' }] } });
    await NT.prepareNonTripRequest();
    expect(sent[0]).toMatchObject({ method: 'GET', url: 'https://provider.example/osdm/zones' });
    expect(sent[0].data).toBeUndefined();
    expect(sent[0].headers['Content-Type']).toBeUndefined();
    expect(JSON.parse(envStore.OfferCollectionRequest).nonTripSearchCriteria).toEqual({ zones: [{ id: 'SIM-CITY', carrier: 'urn:c' }] });
    expect(JSON.parse(envStore.__nonTripAsked)).toMatchObject({ by: 'ZONES', zones: [{ id: 'SIM-CITY', carrier: 'urn:c' }] });

    answers.push({ status: 501, data: { code: 'NOT_IMPLEMENTED' } });
    envStore.OfferCollectionRequest = '{}';
    await NT.prepareNonTripRequest();
    expect(NT.checkNonTripLookup(test2)).toBe(true);
    expect(recorded.filter((r) => !r.ok).map((r) => r.name)).toEqual(['Non-trip offers: a zone to ask offers in']);
  });

  test('the offer and booking checks run for a non-trip sale only', () => {
    envStore.TripType = 'NON_TRIP';
    envStore.__nonTripAsked = JSON.stringify(PLACES);
    NT.recordNonTripOfferChecks({ offers: [{ admissionOfferParts: [admission()] }] }, test2);
    expect(recorded.map((r) => r.ok)).toEqual([true, true, true]);
    recorded.length = 0;
    envStore.TripType = 'SEARCH';
    NT.recordNonTripOfferChecks({ trips: [{}], offers: [] }, test2);
    NT.recordNonTripBookingChecks({}, 'Confirmed', test2);
    expect(recorded).toEqual([]);
  });
});

describe('the parser', () => {
  const { nonTripRequest } = require('../../../Bruno_Collection/library-bruno/scenarioParser.js');
  // The parser logs through the global logger, as in Bruno's sandbox.
  beforeEach(() => { global.validationLogger = (line) => { mockLogs.push(line); }; });
  afterEach(() => { delete global.validationLogger; });

  test('the requirement, its validity on the trip date in the zone of the first stop place', () => {
    // A Czech station (54…): 20 November is winter time, +01:00 as written.
    nonTripRequest({ tripType: 'NON_TRIP', nonTrip: { places: ['5457076', 'urn:uic:stn:5400014'] } }, '2026-11-20');
    expect(JSON.parse(envStore.nonTripRequirement)).toEqual({
      by: 'PLACES', places: [stop('urn:uic:stn:5457076'), stop('urn:uic:stn:5400014')], placeLookup: null, zones: [], nutsCodes: [],
      validFrom: '2026-11-20T00:00:00+01:00',
    });
    // In July the zone's offset is +02:00.
    nonTripRequest({ tripType: 'NON_TRIP', nonTrip: { places: ['5457076', '5400014'], validFrom: '%TRIP_DATE%T06:00:00+01:00' } }, '2027-07-01');
    expect(JSON.parse(envStore.nonTripRequirement).validFrom).toBe('2027-07-01T06:00:00+02:00');
  });

  test('zones left to OSCAR', () => {
    nonTripRequest({ tripType: 'NON_TRIP', nonTrip: { by: 'ZONES', zones: [] } }, '2026-11-20');
    expect(JSON.parse(envStore.nonTripRequirement)).toMatchObject({ by: 'ZONES', zones: [], validFrom: '2026-11-20T00:00:00+01:00' });
  });
});

// ── #1266: the after-sale of a sale without a trip ──────────────────────────

describe('the exchange (#1266)', () => {
  const recorded = [];
  const test2 = (name, fn) => { try { fn(); recorded.push({ name, ok: true }); } catch (e) { recorded.push({ name, ok: false, message: e.message }); } };
  beforeEach(() => { recorded.length = 0; });
  const CITY = [{ id: 'SIM-CITY', carrier: 'urn:x_osdm_simulator:carrier:gamma' }];

  test('its nonTripSearchCriteria: the sale\'s, on another day, or another trip\'s own stop places or zones', () => {
    const sale = { validFrom: '2026-11-25T00:00:00+01:00', zones: CITY };
    expect(NT.exchangeNonTripCriteria(sale, null)).toEqual(sale);
    expect(NT.exchangeNonTripCriteria(sale, { validFrom: '2026-11-26T00:00:00+01:00', criteria: null }))
      .toEqual({ validFrom: '2026-11-26T00:00:00+01:00', zones: CITY });
    expect(NT.exchangeNonTripCriteria(sale, { validFrom: '2026-11-26T00:00:00+01:00', criteria: { places: [stop(CENTRAL), stop(AIRPORT)] } }))
      .toEqual({ validFrom: '2026-11-26T00:00:00+01:00', places: [stop(CENTRAL), stop(AIRPORT)] });
    expect(NT.exchangeNonTripCriteria({ zones: CITY }, null)).toEqual({ zones: CITY });
    expect(NT.exchangeNonTripCriteria(null, null)).toBeNull();
    expect(NT.askedOfCriteria(sale)).toEqual({ by: 'ZONES', places: [], zones: CITY, nutsCodes: [] });
    expect(NT.askedOfCriteria({ places: [stop(CENTRAL)] })).toEqual({ by: 'PLACES', places: [stop(CENTRAL)], zones: [], nutsCodes: [] });
    expect(NT.askedOfCriteria(undefined)).toBeNull();
  });

  test('the exchange offers and the parts it added are checked as a non-trip sale\'s, under names of their own', () => {
    envStore.TripType = 'NON_TRIP';
    envStore.__nonTripAsked = JSON.stringify(ZONES);
    envStore.requestExchangeOffersBodyData = JSON.stringify({ nonTripSearchCriteria: { places: [stop(CENTRAL), stop(AIRPORT)] } });
    NT.recordNonTripExchangeOfferChecks({ exchangeOffers: [{ admissionOfferParts: [admission({ tripCoverage: { coveredTripId: 'T1' } })] }] }, test2);
    expect(recorded.filter((r) => !r.ok).map((r) => r.name)).toEqual(['Non-trip exchange offers: no offer or offer part covers a trip (tripCoverage absent)']);
    // Judged against the exchange's request (places), not the sale's zone.
    expect(recorded.every((r) => r.name.startsWith('Non-trip exchange offers: '))).toBe(true);
    expect(mockLogs.some((l) => l.includes('names a zone of the carrier asked'))).toBe(false);

    recorded.length = 0;
    NT.recordNonTripExchangedPartsChecks([{ list: 'admissions', part: admission() }, { list: 'reservations', part: { id: 'R1' } }], 'Exchanged parts (confirmed)', test2);
    expect(recorded.map((r) => [r.name.split(' — ')[0].split(': each')[0], r.ok])).toEqual([
      ['Exchanged parts (confirmed): non-trip booking', true],
      ['Exchanged parts (confirmed): non-trip booking', true],
    ]);

    recorded.length = 0;
    envStore.TripType = 'SEARCH';
    NT.recordNonTripExchangeOfferChecks({ exchangeOffers: [] }, test2);
    NT.recordNonTripExchangedPartsChecks([{ list: 'admissions', part: admission() }], 'Exchanged parts (confirmed)', test2);
    envStore.TripType = 'NON_TRIP';
    NT.recordNonTripExchangedPartsChecks([], 'Exchanged parts (pre-booked)', test2);
    expect(recorded).toEqual([]);
  });

  describe('the parser', () => {
    const { prepareExchangeTrip } = require('../../../Bruno_Collection/library-bruno/scenarioParser.js');
    beforeEach(() => { global.validationLogger = (line) => { mockLogs.push(line); }; });
    afterEach(() => { delete global.validationLogger; });
    const trips = [
      { id: 47, tripType: 'NON_TRIP', nonTrip: { by: 'ZONES', zones: [] } },
      { id: 51, tripType: 'NON_TRIP', nonTrip: { by: 'ZONES', zones: [{ id: 'SIM-SOUTH', carrier: 'urn:c' }] } },
      { id: 52, tripType: 'NON_TRIP', nonTrip: { by: 'PLACES', places: [], placeLookup: 'Simtown' } },
      { id: 1, tripType: 'SEARCH', trip: { origin: 'urn:uic:stn:1', destination: 'urn:uic:stn:2', startDatetime: '%TRIP_DATE%T08:00:00+01:00' } },
    ];
    const exchange = (block, tripRequirementId = 47) => {
      envStore.__travelDay = '2026-11-25';
      prepareExchangeTrip({ scenarioType: 'EXCHANGE', tripRequirementId, exchange: block }, { tripRequirements: trips });
    };

    test('a day later: the sale\'s zone, valid from that day', () => {
      exchange({ dateOffsetDays: 1, offerSearchCriteria: { travelClasses: ['FIRST'] } });
      expect(envStore.exchangeTripType).toBe('NON_TRIP');
      expect(JSON.parse(envStore.exchangeNonTrip)).toEqual({ validFrom: '2026-11-26T00:00:00+01:00', criteria: null });
      expect(JSON.parse(envStore.exchangeOfferSearchCriteria)).toEqual({ travelClasses: ['FIRST'] });
      expect(envStore.__exchangeTripAsked).toBeUndefined();
    });

    test('another trip without a trip: its own zone; one left to a lookup keeps the sale\'s', () => {
      exchange({ tripRequirementId: 51 });
      expect(JSON.parse(envStore.exchangeNonTrip)).toEqual({ validFrom: '2026-11-25T00:00:00+01:00', criteria: { zones: [{ id: 'SIM-SOUTH', carrier: 'urn:c' }] } });
      exchange({ tripRequirementId: 52 });
      expect(JSON.parse(envStore.exchangeNonTrip).criteria).toBeNull();
      expect(mockLogs.some((l) => l.includes('leaves its stop places or zone to a lookup'))).toBe(true);
    });

    test('a trip and an offer without a trip are never mixed', () => {
      exchange({ tripRequirementId: 1 });
      expect(envStore.exchangeTripType).toBeUndefined();
      exchange({ tripRequirementId: 47, dateOffsetDays: 1 }, 1);
      expect(envStore.exchangeTripType).toBeUndefined();
      expect(mockLogs.filter((l) => l.includes('is not tested'))).toHaveLength(2);
    });
  });
});

// ── #1266: offers in regions named by NUTS codes ────────────────────────────

describe('NUTS codes (#1266)', () => {
  const recorded = [];
  const test2 = (name, fn) => { try { fn(); recorded.push({ name, ok: true }); } catch (e) { recorded.push({ name, ok: false, message: e.message }); } };
  const jestTest = global.test;
  const NUTS = { by: 'NUTS', places: [], zones: [], nutsCodes: ['XS111'] };
  const nutsZone = (nutsCode) => admission({ regionalValidities: [{ seqNb: 1, zone: { carrier: 'urn:c', name: 'City', zoneIds: [100], ...(nutsCode ? { nutsCode } : {}) } }] });
  beforeEach(() => {
    recorded.length = 0;
    global.test = test2;
    global.validationLogger = (line) => { mockLogs.push(line); };
  });
  afterEach(() => { global.test = jestTest; delete global.validationLogger; });

  test('the requirement: codes named, or none to take them from GET /zones; codes not in NUTS form are refused', () => {
    expect(NT.nonTripRequirementOf({ nonTrip: { by: 'nuts', nutsCodes: [' XS111 ', 'DE21'] } })).toMatchObject({ by: 'NUTS', nutsCodes: ['XS111', 'DE21'] });
    expect(NT.nonTripRequirementOf({ nonTrip: { by: 'NUTS' } })).toMatchObject({ by: 'NUTS', nutsCodes: [] });
    expect(NT.nonTripRequirementOf({ nonTrip: { by: 'NUTS', nutsCodes: 'AUTO' } })).toMatchObject({ by: 'NUTS', nutsCodes: [] });
    for (const nutsCodes of [['xs111'], ['X1'], ['XS1111'], ['XS111', 'XS111'], [12], Array.from({ length: 11 }, (_, i) => 'XS' + i)]) {
      expect(NT.nonTripRequirementOf({ nonTrip: { by: 'NUTS', nutsCodes } }).problem).toContain('NUTS codes');
    }
    expect(NT.namesWhere({ by: 'NUTS', nutsCodes: ['XS111'] })).toBe(true);
    expect(NT.namesWhere({ by: 'NUTS', nutsCodes: [] })).toBe(false);
    expect(NT.namesWhere({ by: 'ZONES', zones: [] })).toBe(false);
    expect(NT.namesWhere({ by: 'PLACES', places: [stop(CENTRAL)] })).toBe(true);
  });

  test('the request sends the codes, and the codes read back from a request', () => {
    expect(NT.nonTripCriteria({ ...NUTS, validFrom: '2026-11-20T00:00:00+01:00' })).toEqual({ validFrom: '2026-11-20T00:00:00+01:00', nutsCodes: ['XS111'] });
    expect(NT.askedOfCriteria({ nutsCodes: ['XS111'] })).toEqual({ by: 'NUTS', places: [], zones: [], nutsCodes: ['XS111'] });
  });

  test('GET /zones: the first zone listing NUTS codes', () => {
    const r = NT.checkZonesAnswer(200, { zones: [{ id: 'Z0', carrier: 'urn:c' }, { id: 'Z1', carrier: 'urn:c', nutsCodes: ['XS111'] }] });
    expect(r.zone.id).toBe('Z0');
    expect(r.nutsZone.id).toBe('Z1');
    expect(NT.checkZonesAnswer(200, { zones: [{ id: 'Z0', carrier: 'urn:c', nutsCodes: [] }] }).nutsZone).toBeNull();
    expect(NT.checkZonesAnswer(501, null).nutsZone).toBeNull();
  });

  test('a validity naming a code asked passes; another code, or none, warns', () => {
    expect(warned(NT.checkNonTripOffers({ offers: [{ admissionOfferParts: [nutsZone('XS111')] }] }, NUTS, '3.8.0'))).toEqual([]);
    for (const part of [nutsZone('XS112'), nutsZone(null), admission()]) {
      const checks = NT.checkNonTripOffers({ offers: [{ admissionOfferParts: [part] }] }, NUTS, '3.8.0');
      expect(failed(checks)).toEqual([]);
      expect(warned(checks)).toEqual(['Non-trip offers: the regional validity names a NUTS code asked (Zone.nutsCode)']);
    }
    const booked = { bookedOffers: [{ admissions: [{ ...nutsZone('XS112'), objectType: 'Admission' }] }] };
    expect(warned(NT.checkNonTripBooking(booked, NUTS, '3.8.0', 'Confirmed'))).toEqual(['Confirmed: non-trip booking: the regional validity names a NUTS code asked (Zone.nutsCode)']);
  });

  test('the run: codes from GET /zones; no zone listing any ends the scenario with a failed check', async () => {
    envStore.TripType = 'NON_TRIP';
    envStore.nonTripRequirement = JSON.stringify({ by: 'NUTS', places: [], zones: [], nutsCodes: [], validFrom: null });
    envStore.OfferCollectionRequest = '{}';
    answers.push({ status: 200, data: { zones: [{ id: 'SIM-CITY', carrier: 'urn:c', name: 'City', nutsCodes: ['XS111'] }] } });
    await NT.prepareNonTripRequest();
    expect(sent[0]).toMatchObject({ method: 'GET', url: 'https://provider.example/osdm/zones' });
    expect(JSON.parse(envStore.OfferCollectionRequest).nonTripSearchCriteria).toEqual({ nutsCodes: ['XS111'] });
    expect(JSON.parse(envStore.__nonTripAsked)).toEqual({ by: 'NUTS', places: [], zones: [], nutsCodes: ['XS111'] });
    expect(NT.checkNonTripLookup(test2)).toBe(false);
    expect(mockLogs.some((l) => l.includes('NUTS code(s) XS111, of zone SIM-CITY (City)'))).toBe(true);

    for (const answer of [{ status: 200, data: { zones: [{ id: 'SIM-CITY', carrier: 'urn:c' }] } }, { status: 501, data: {} }]) {
      recorded.length = 0;
      answers.push(answer);
      envStore.OfferCollectionRequest = '{}';
      await NT.prepareNonTripRequest();
      expect(NT.checkNonTripLookup(test2)).toBe(true);
      expect(recorded.filter((r) => !r.ok).map((r) => r.name)).toEqual(['Non-trip offers: a NUTS code to ask offers in']);
      expect(envStore.OfferCollectionRequest).toBe('{}');
    }

    // Codes named: nothing is looked up.
    sent.length = 0;
    envStore.nonTripRequirement = JSON.stringify({ by: 'NUTS', places: [], zones: [], nutsCodes: ['XS999'], validFrom: null });
    await NT.prepareNonTripRequest();
    expect(sent).toEqual([]);
    expect(JSON.parse(envStore.OfferCollectionRequest).nonTripSearchCriteria).toEqual({ nutsCodes: ['XS999'] });
  });

  test('the unknown code probe: off does nothing; a refusal or no offer passes, offers fail', () => {
    envStore.__nonTripAsked = JSON.stringify({ ...NUTS, nutsCodes: ['XS999'] });
    envStore.nutsCodeExpectRejection = 'false';
    expect(NT.checkUnknownNutsRefused(400, {})).toBe(false);
    expect(recorded).toEqual([]);

    envStore.nutsCodeExpectRejection = 'true';
    expect(NT.checkUnknownNutsRefused(400, { code: 'NUTS_CODE_UNKNOWN', title: 'Unknown NUTS code', status: 400, detail: 'XS999' })).toBe(true);
    expect(recorded.length).toBeGreaterThan(0);
    expect(recorded.filter((r) => !r.ok)).toEqual([]);
    expect(recorded.every((r) => r.name.startsWith('🧪 Unknown NUTS code probe'))).toBe(true);
    // A refusal is graded as a Problem, not as an answer without offers.
    expect(recorded.some((r) => r.name.includes('no offer is given'))).toBe(false);

    recorded.length = 0;
    mockLogs.length = 0;
    expect(NT.checkUnknownNutsRefused(200, { offers: [] })).toBe(true);
    expect(recorded).toEqual([{ name: '🧪 Unknown NUTS code probe [POST /offers]: no offer is given', ok: true }]);
    expect(mockLogs.some((l) => l.startsWith('[WARNING] 🧪 Unknown NUTS code probe: no offer and no problem'))).toBe(true);
    mockLogs.length = 0;
    expect(NT.checkUnknownNutsRefused(200, { offers: [], problems: [{ code: 'OFFER_NO_RESULTS' }] })).toBe(true);
    expect(mockLogs.some((l) => l.includes('explains it with 1 problem(s): OFFER_NO_RESULTS'))).toBe(true);

    recorded.length = 0;
    expect(NT.checkUnknownNutsRefused(200, { offers: [{ offerId: 'O1' }] })).toBe(true);
    expect(recorded.filter((r) => !r.ok).map((r) => r.message)).toEqual(['POST /offers gave 1 offer(s) for NUTS code(s) XS999']);
  });

  test('#1444, fares without a trip: off does nothing; a refusal or no fare passes; fares given are a warning, never a failure', () => {
    envStore.nonTripFaresExpectRejection = 'false';
    expect(NT.checkNonTripFaresRefused(400, {})).toBe(false);
    expect(recorded).toEqual([]);

    envStore.nonTripFaresExpectRejection = 'true';
    expect(NT.checkNonTripFaresRefused(400, { code: 'FARE_WITHOUT_TRIP_NOT_SUPPORTED', title: 'Fares need a trip', status: 400, detail: 'd' })).toBe(true);
    expect(recorded.length).toBeGreaterThan(0);
    expect(recorded.filter((r) => !r.ok)).toEqual([]);
    expect(recorded.every((r) => r.name.startsWith('🧪 Fares without a trip probe'))).toBe(true);
    expect(recorded.some((r) => r.name.includes('no fare is given'))).toBe(false);

    recorded.length = 0;
    expect(NT.checkNonTripFaresRefused(200, { offers: [{ offerId: 'P', products: [{}] }] })).toBe(true);
    expect(recorded).toEqual([{ name: '🧪 Fares without a trip probe [POST /offers]: no fare is given', ok: true }]);

    recorded.length = 0;
    mockLogs.length = 0;
    expect(NT.checkNonTripFaresRefused(200, { offers: [{ offerId: 'F1', fares: [{ id: 'x' }] }, { offerId: 'R1', reservationOfferParts: [{ mode: 'FARE_MODE' }] }] })).toBe(true);
    expect(recorded).toEqual([]);
    expect(mockLogs.filter((l) => l.startsWith('[WARNING] 🧪 Fares without a trip probe: 2 offer(s) hold fares'))).toHaveLength(1);
    expect(mockLogs.some((l) => l.includes('(F1, R1)'))).toBe(true);
    expect(NT.holdsFares({ reservationOfferParts: [{ mode: 'PRODUCT_MODE' }] })).toBe(false);
  });

  test('#1444: step 01 grades the probe before the status check, and both reset lists name it', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const root = path.join(__dirname, '..', '..', '..', 'Bruno_Collection');
    const step = fs.readFileSync(path.join(root, '02-Common Requests', '01. POST Get Offer.yml'), 'utf8');
    expect(step.indexOf('checkNonTripFaresRefused(')).toBeGreaterThan(step.indexOf('checkUnknownNutsRefused('));
    expect(step.indexOf('checkNonTripFaresRefused(')).toBeLessThan(step.indexOf('checkDepartureRefused') === -1 ? Infinity : step.indexOf('checkDepartureRefused'));
    for (const file of [path.join(root, 'library-bruno', 'scenarioParser.js'), path.join(root, 'opencollection.yml')]) {
      expect(fs.readFileSync(file, 'utf8')).toMatch(/"nutsCodeExpectRejection", "nonTripFaresExpectRejection"/);
    }
  });

  test('the parser: the requirement by NUTS, and an exchange naming other codes', () => {
    const { nonTripRequest, prepareExchangeTrip } = require('../../../Bruno_Collection/library-bruno/scenarioParser.js');
    nonTripRequest({ tripType: 'NON_TRIP', nonTrip: { by: 'NUTS', nutsCodes: ['XS111'] } }, '2026-11-20');
    expect(JSON.parse(envStore.nonTripRequirement)).toMatchObject({ by: 'NUTS', nutsCodes: ['XS111'], validFrom: '2026-11-20T00:00:00+01:00' });
    envStore.__travelDay = '2026-11-25';
    const trips = [
      { id: 60, tripType: 'NON_TRIP', nonTrip: { by: 'NUTS', nutsCodes: [] } },
      { id: 61, tripType: 'NON_TRIP', nonTrip: { by: 'NUTS', nutsCodes: ['XS112'] } },
    ];
    prepareExchangeTrip({ scenarioType: 'EXCHANGE', tripRequirementId: 60, exchange: { tripRequirementId: 61 } }, { tripRequirements: trips });
    expect(JSON.parse(envStore.exchangeNonTrip)).toEqual({ validFrom: '2026-11-25T00:00:00+01:00', criteria: { nutsCodes: ['XS112'] } });
    prepareExchangeTrip({ scenarioType: 'EXCHANGE', tripRequirementId: 61, exchange: { tripRequirementId: 60 } }, { tripRequirements: trips });
    expect(JSON.parse(envStore.exchangeNonTrip).criteria).toBeNull();
  });
});
