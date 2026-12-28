// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * bruno-offer-parts-alone.test.js — offerParts.js and offerFlexibility.js
 * loaded by themselves (#1728): neither needs offers.js to have been loaded
 * first, and neither loads it.
 *
 * A name a library module reads from the global object is there only where
 * the module that writes it was loaded (developer note *How the collection's
 * library is written*). offers.js writes its exports there, the part
 * validators and the two flexibility functions among them. So these tests
 * run where offers.js is never loaded, with the library's own displays.js,
 * testCapture.js and requestedInformation.js: nothing of the library is
 * replaced but offers.js, which fails the test if anything loads it.
 */

const { withBrunoExpect } = require('../helpers/bruno-chai.js');

jest.mock('../../../Bruno_Collection/library-bruno/offers.js', () => {
  throw new Error('offers.js was loaded');
});

const VALIDATORS = ['validateOfferParts', 'validateAdmissions', 'validateReservations', 'validateAncillaries'];

let env;
let vars;
let checks;
let lines;
beforeEach(() => {
  env = { loggingType: 'FULL' };
  vars = {};
  checks = [];
  lines = [];
  global.bru = {
    getEnvVar: (k) => env[k],
    setEnvVar: (k, v) => { env[k] = v; },
    getVar: (k) => vars[k],
    setVar: (k, v) => { vars[k] = v; },
  };
  // Bruno's own test(): the library's bruTest() runs the check, then registers its result here.
  global.test = (name, fn) => {
    try { fn(); checks.push([name, true]); } catch { checks.push([name, false]); }
  };
  jest.spyOn(console, 'log').mockImplementation((line) => { lines.push(String(line)); });
});
afterEach(() => {
  jest.restoreAllMocks();
});

const price = (amount) => ({ amount, currency: 'EUR', scale: 2 });
const OFFER = {
  offerId: 'O1',
  offerSummary: { minimalPrice: price(100), overallFlexibility: 'FULL_FLEXIBLE' },
  products: [{ flexibility: 'FULL_FLEXIBLE' }, { flexibility: 'NON_FLEXIBLE' }],
  tripCoverage: { coveredTripId: 'T1', coveredLegIds: ['L1'] },
  admissionOfferParts: [{
    id: 'A1', price: price(100), passengerRefs: ['P1'], isReusable: null,
    appliedPassengerTypes: [{ passengerRef: 'P1', type: 'A' }],
    requestedInformation: 'passengerSpecifications[ANY].dateOfBirth',
    ancillaries: [{ ancillaryGroup: { ancillaryRefs: [{ id: 'X1' }] } }],
    afterSalesConditions: [{ condition: 'REFUND', afterSaleFee: { amount: 10, currency: 'EUR' } }],
  }],
  reservationOfferParts: [{
    id: 'R1', price: price(5), passengerRefs: ['P1'], refundable: 'YES', exchangeable: 'NO', numericAvailability: 1,
    availablePlaces: [{ accommodationType: 'SEAT', numericAvailability: null }],
    afterSalesConditions: [{ condition: 'REFUND', afterSaleFee: price(2) }],
  }],
  ancillaryOfferParts: [{ id: 'X1', type: 'MEAL', price: price(3), afterSalesConditions: [{ condition: 'REFUND', afterSaleFee: price(1) }] }],
};

describe('offerParts.js by itself', () => {
  test('it loads without offers.js, gives the four validators and brings the logger it writes through', () => {
    delete global.validationLogger;
    let parts;
    jest.isolateModules(() => { parts = require('../../../Bruno_Collection/library-bruno/offerParts.js'); });
    expect(Object.keys(parts)).toEqual(VALIDATORS);
    for (const name of VALIDATORS) expect(typeof parts[name]).toBe('function');
    // displays.js, which the module requires itself, is what puts the logger on the global object.
    expect(typeof global.validationLogger).toBe('function');
    // It writes none of its own names there.
    for (const name of VALIDATORS) expect(global[name]).toBeUndefined();
  });

  test('the four validators run on an offer with every helper they take from another module', () => {
    env.scenarioType = 'SALE_REFUND';
    env.offerPassengerSpecifications = JSON.stringify([{ externalRef: 'P1' }, { externalRef: 'P2' }]);
    env.passengerAdditionalData = JSON.stringify([{}, {}]);
    const parts = require('../../../Bruno_Collection/library-bruno/offerParts.js');
    withBrunoExpect(() => { for (const name of VALIDATORS) parts[name](OFFER); });

    const named = (part) => checks.filter(([name]) => name.includes(part));
    // offerFlexibility.js: the summary's flexibility against the products'.
    expect(named('Offer overallFlexibility consistency - overallFlex: FULL_FLEXIBLE, derived (most restrictive): NON_FLEXIBLE')).toEqual([[expect.any(String), true]]);
    // osdmEnums.js: a passenger type outside OSDM's list is a warning, the check passes.
    expect(named('appliedPassengerTypes[0].type is a non-empty PassengerType code - value: A')).toEqual([[expect.any(String), true]]);
    expect(lines.filter((l) => l.includes("appliedPassengerTypes[0].type 'A' is not one of the PassengerType values"))).toHaveLength(1);
    // testCapture.js: a scale of 2, a null where OSDM allows one.
    expect(named('AdmissionOfferPart 1 price structure is valid')).toEqual([[expect.any(String), true]]);
    expect(named('AdmissionOfferPart 1 isReusable is a boolean or null')).toEqual([[expect.any(String), true]]);
    // envUtils.js: the party of two against one place.
    expect(lines.filter((l) => l.includes('availability below the requested party of 2'))).toHaveLength(1);
    // requestedInformation.js: what the admission asks is read, and a date of birth is to be given.
    expect(lines.filter((l) => l.includes('admissionOfferParts[0] requests additional information'))).toHaveLength(1);
    // The fees of the three kinds of part, added up for the refund the scenario makes.
    expect(env.admissionReservationAncillaryOfferPartsAftersalesConditions).toBe(13);
    expect(env.admissionReservationAncillaryOfferPartsIds).toEqual(['A1', 'R1', 'X1']);
    expect(checks.filter(([, ok]) => !ok)).toEqual([]);
    // Every check went through the library's bruTest(): kept for the report, then given to Bruno.
    expect(JSON.parse(vars.__rptTests).map((t) => t.name)).toEqual(checks.map(([name]) => name));
  });
});

describe('offerFlexibility.js by itself', () => {
  test('it loads without offers.js and gives the two readings of an offer\'s flexibility', () => {
    const flexibility = require('../../../Bruno_Collection/library-bruno/offerFlexibility.js');
    expect(Object.keys(flexibility)).toEqual(['deriveOfferFlexibilityFromProducts', 'offerFlexibility']);
    expect(flexibility.deriveOfferFlexibilityFromProducts(OFFER)).toBe('NON_FLEXIBLE');
    expect(flexibility.offerFlexibility(OFFER)).toBe('FULL_FLEXIBLE');
    expect(flexibility.offerFlexibility({ products: [{ flexibility: 'SEMI_FLEXIBLE' }] })).toBe('SEMI_FLEXIBLE');
    expect(flexibility.offerFlexibility({})).toBeUndefined();
  });
});
