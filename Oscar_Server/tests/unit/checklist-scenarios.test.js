// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * #862 PR 2: which reference scenarios a provider's checklist copies, on the
 * real catalogue and the simulator's data file.
 */

const fs = require('node:fs');
const path = require('node:path');
const CS = require('../../src/utils/checklistScenarios');
const { catalogueFor } = require('../../src/utils/scenarioCatalogue');

const base = path.join(__dirname, '..', '..', '..', 'Bruno_Collection', 'data_base');
const catalogue = JSON.parse(fs.readFileSync(path.join(base, 'scenario_catalogue.json'), 'utf8'));
const simulator = JSON.parse(fs.readFileSync(path.join(base, 'simulator_datafile.json'), 'utf8'));
const framework = JSON.parse(fs.readFileSync(path.join(base, 'reference', 'simulator-gamma.json'), 'utf8')).framework;

const train = { id: 't1', label: 'T', origin: 'A', destination: 'B', operatorCode: 'urn:x:op', services: [{ index: 0, vehicleNumber: '1', departureTime: '08:00', arrivalTime: '09:00' }] };
const journey2 = { id: 'j2', label: 'J', legs: 2 };
// #1643: two through-ticket entries ride a trip of three legs.
const journey3 = { id: 'j3', label: 'J3', legs: 3 };
const plan = (testData, existingCodes = []) => CS.scenarioPlan({ catalogue, simulator, framework, testData, existingCodes });

test('a train and journeys of two and of three legs: every entry the framework declares is copied, on them', () => {
  const p = plan({ trains: [train], journeys: [journey2, journey3] });
  const allowed = catalogueFor(catalogue, simulator, framework).filter(e => e.missing.length === 0).map(e => e.code);
  expect(p.copy.map(c => c.code)).toEqual(allowed);
  expect(p.noJourney).toEqual([]);
  expect(p.noTestData).toEqual([]);
  expect(p.noNamedTrain).toEqual([]);
  const mappings = Object.values(p.tripMap);
  // #1779: each says what its trip goes on; an offer without a trip, nothing.
  const on = code => p.copy.find(c => c.code === code).on;
  expect(on('OTST_SALE_ONE_WAY_1ADT')).toEqual(['1 08:00–09:00, operator urn:x:op']);
  expect(on('OTST_NONTRIP_ZONES_1ADT')).toEqual([]);
  expect(p.copy.some(c => c.on[0] === 'J')).toBe(true);
  expect(mappings).toContainEqual({ type: 'train', train_id: 't1', service_index: 0 });
  expect(mappings).toContainEqual({ type: 'journey', journey_id: 'j2' });
  expect(mappings).toContainEqual({ type: 'journey', journey_id: 'j3' });
  expect(mappings.every(m => m.type === 'train' || ['j2', 'j3'].includes(m.journey_id))).toBe(true);
  // #1643: without the journey of three legs, the two entries that ride one are left out and said so, and no other.
  const two = plan({ trains: [train], journeys: [journey2] });
  expect(two.noJourney).toEqual([{ code: 'OTST_THROUGH_PARTIAL_CHAIN_1ADT', legs: [3] }, { code: 'OTST_THROUGH_SECTIONS_1ADT', legs: [3] }]);
  expect(two.copy.map(c => c.code)).toEqual(allowed.filter(code => !two.noJourney.some(n => n.code === code)));
  expect(Object.values(two.tripMap).every(m => m.type === 'train' || m.journey_id === 'j2')).toBe(true);
});

test('no journey of two legs: the scenarios with such a trip are left out, and said so', () => {
  const p = plan({ trains: [train], journeys: [] });
  expect(p.noJourney.length).toBeGreaterThan(0);
  const left = new Set(p.noJourney.map(n => n.code));
  for (const c of p.copy) expect(left.has(c.code)).toBe(false);
  expect(p.noJourney[0].legs).toEqual([2]);
});

test('a train naming no operator code: the trip specifications are left out, and said so (#1019)', () => {
  const p = plan({ trains: [{ ...train, operatorCode: '' }], journeys: [journey2] });
  // A specification copy, and an entry whose own trip is a one-leg specification (a seat map).
  expect(p.noNamedTrain).toEqual(expect.arrayContaining(['OTST_SALE_ONE_WAY_1ADT_SPEC', 'OTST_SALE_NAMED_PLACE_2ADT']));
  expect(p.noNamedTrain).not.toContain('OTST_SALE_ONE_WAY_1ADT');
  expect(p.copy.map(c => c.code)).toEqual(expect.arrayContaining(['OTST_SALE_ONE_WAY_1ADT', 'OTST_SALE_ONE_WAY_1ADT_TRIPID']));
  expect(p.noTestData).toEqual([]);
  const left = new Set(p.noNamedTrain);
  for (const c of p.copy) expect(left.has(c.code)).toBe(false);
  expect(p.copy.some(c => c.code.endsWith('_TRIPID'))).toBe(true);
});

test('no Test Data at all: nothing is copied but what asks offers without a trip (#1258)', () => {
  const p = plan({ trains: [], journeys: [] });
  expect(p.copy.map(c => c.code)).toEqual(['OTST_NONTRIP_PLACES_1ADT', 'OTST_NONTRIP_ZONES_1ADT', 'OTST_NONTRIP_SINGLE_RIDE_BY_TAG', 'OTST_NONTRIP_PASS_BY_TAG', 'OTST_NONTRIP_PRODUCT_BY_CODE_1ADT', 'OTST_NONTRIP_REFUND_1ADT', 'OTST_NONTRIP_EXCHANGE_1ADT', 'OTST_NONTRIP_TICKET_LOST_1ADT', 'OTST_NONTRIP_CARD_LOST_1ADT', 'NHF_NONTRIP_CARD_LOST_UNKNOWN_1ADT', 'OTST_NONTRIP_NUTS_1ADT', 'NHF_NONTRIP_NUTS_UNKNOWN_1ADT', 'OTST_NONTRIP_SALE_SINGLE_RIDE_BY_TAG_1ADT', 'OTST_NONTRIP_SALE_PASS_BY_TAG_1ADT', 'OTST_NONTRIP_SALE_MULTI_RIDE_BY_TAG_1ADT', 'OTST_NONTRIP_OFFER_OPTION_DISCOVERY_PLACES', 'OTST_NONTRIP_OFFER_OPTION_DISCOVERY_ZONES', 'OTST_NONTRIP_FARES_ZONE_1ADT', 'OTST_NONTRIP_FARES_NUTS_1ADT', 'OTST_NONTRIP_FARES_PLACES_1ADT']);
  expect(p.noTestData.length).toBeGreaterThan(0);
  expect(p.noTestData.some(code => code.startsWith('OTST_NONTRIP_'))).toBe(false);
});

test('codes the data file holds are already there, not copied again', () => {
  const all = plan({ trains: [train], journeys: [journey2] });
  const held = all.copy.slice(0, 3).map(c => c.code);
  const p = plan({ trains: [train], journeys: [journey2] }, held);
  expect(p.alreadyThere).toEqual(held);
  expect(p.copy.map(c => c.code)).toEqual(all.copy.slice(3).map(c => c.code));
});

test('the page sees the plan without the source data file and the trip map', () => {
  const shown = CS.shownPlan(plan({ trains: [train], journeys: [] }), 'none');
  expect(Object.keys(shown).sort()).toEqual(['alreadyThere', 'choice', 'copy', 'noJourney', 'noNamedTrain', 'noTestData', 'notDeclared']);
  expect(shown.choice).toBe('none');
});

test('helpers', () => {
  expect(CS.mappingOf('train::abc::2')).toEqual({ type: 'train', train_id: 'abc', service_index: 2 });
  expect(CS.mappingOf('journey::j1')).toEqual({ type: 'journey', journey_id: 'j1' });
  expect(CS.codesOf({ scenarios: [{ code: 'A' }, null, { code: '' }, { code: 7 }, { code: 'B' }] })).toEqual(['A', 'B']);
  expect(CS.codesOf(null)).toEqual([]);
});

// #959: the exchange to another route goes on another train than its sale.
test('two routes in the Test Data: the exchange to another route is copied onto both', () => {
  const back = { ...train, id: 't2', origin: 'B', destination: 'C', services: [{ index: 3, vehicleNumber: '2', departureTime: '10:00', arrivalTime: '11:00' }] };
  const p = plan({ trains: [train, back], journeys: [journey2] });
  expect(p.copy.find(c => c.code === 'OTST_EXCHANGE_OTHER_ROUTE_1ADT').on).toEqual(['1 08:00–09:00, operator urn:x:op', '2 10:00–11:00, operator urn:x:op']);
  const source = p.source.scenarios.find(s => s.code === 'OTST_EXCHANGE_OTHER_ROUTE_1ADT');
  expect(p.tripMap[String(source.tripRequirementId)]).toEqual({ type: 'train', train_id: 't1', service_index: 0 });
  expect(p.tripMap[String(source.exchange.tripRequirementId)]).toEqual({ type: 'train', train_id: 't2', service_index: 3 });
});
