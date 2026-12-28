// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * #1778: a corrected checklist imported again — the train sets, journeys and
 * trips an earlier one made that this one gives otherwise.
 */

const fs = require('node:fs');
const path = require('node:path');
const C = require('../../src/utils/checklistConfiguration');
const K = require('../../src/utils/checklistCorrections');
const CS = require('../../src/utils/checklistScenarios');
const TripApply = require('../../public/js/trip-apply');

const WINTER = Date.UTC(2026, 0, 15);
const SUMMER = Date.UTC(2026, 6, 15);
const A = '8503000';
const B = '8500010';
const D = '8700010';

// A service sheet: the product line, then its services [from, to, departs, arrives, number].
function sheet(n, product, ...services) {
  const out = { [`svc${n}.product`]: product };
  services.forEach((cells, i) => ['origin', 'destination', 'departure', 'arrival', 'number'].forEach((col, c) => { out[`svc${n}.service.${i + 1}.${col}`] = cells[c]; }));
  return out;
}
const WRONG = 'Fast train, operator Example Rail (urn:uic:rics:9999)';
const RIGHT = 'Fast train, operator urn:uic:rics:1185 (Example Rail)';
const wrong = sheet(1, WRONG, [A, B, '08:00', '09:00', 'X 1'], [A, B, '10:00', '11:00', 'X 2']);
const right = sheet(1, RIGHT, [A, B, '08:00', '09:00', 'Y 1'], [A, B, '10:00', '11:00', 'Y 2']);

// The rows a server stores for a checklist, with ids of their own.
function stored(answers, options, prefix = 'old') {
  let n = 0;
  return K.rowsAfter([], K.planChecklistTestData([], C.testDataOfChecklist(answers, { atMs: WINTER, ...options }).resources, { mode: 'add', newId: () => `${prefix}-${++n}` }));
}
const earlierOf = (...answers) => C.earlierTestData(answers);
function apply(existing, answers, { earlier = [], correct, mode = 'add', atMs = WINTER } = {}) {
  let n = 0;
  const plan = K.planChecklistTestData(existing, C.testDataOfChecklist(answers, { atMs }).resources, { mode, earlier, correct, newId: () => `new-${++n}` });
  return { plan, rows: K.rowsAfter(existing, plan) };
}
const seen = rows => rows.map(r => (r.resource_type === 'JOURNEY' ? `${r.id} journey ${r.data.legs.map(l => `${l.trainResourceId}#${l.serviceIndex}`).join(' ')}`
  : `${r.id} ${r.data.operatorCode.split(':').at(-1)} ${r.data.services.map(s => s.vehicleNumber).join(',')}`));

describe('the train sets', () => {
  test('a corrected set takes the new values and keeps its id; nothing is added beside it', () => {
    const { plan, rows } = apply(stored(wrong), right, { earlier: earlierOf(wrong) });
    expect(seen(rows)).toEqual(['old-1 1185 Y 1,Y 2']);
    expect(plan).toMatchObject({ create: [], deleteIds: [], trainsAdded: 0, left: [] });
    expect(plan.corrected).toEqual([{
      type: 'TRAIN', label: `Sheet 1: Fast train ${A}–${B}`,
      what: ['operator urn:uic:rics:9999 → urn:uic:rics:1185', 'train X 1 08:00–09:00 → Y 1 08:00–09:00', 'train X 2 10:00–11:00 → Y 2 10:00–11:00'],
    }]);
  });

  test('not when the Test Manager keeps them, nor without a checklist applied before', () => {
    expect(seen(apply(stored(wrong), right, { earlier: earlierOf(wrong), correct: false }).rows)).toEqual(['old-1 9999 X 1,X 2', 'new-1 1185 Y 1,Y 2']);
    expect(seen(apply(stored(wrong), right).rows)).toEqual(['old-1 9999 X 1,X 2', 'new-1 1185 Y 1,Y 2']);
  });

  test('both already there, from an import of before: the wrong one goes', () => {
    const existing = [...stored(wrong), ...stored(right, {}, 'right')];
    const { plan, rows } = apply(existing, right, { earlier: earlierOf(right, wrong) });
    expect(seen(rows)).toEqual(['right-1 1185 Y 1,Y 2']);
    expect(plan.corrected).toHaveLength(1);
  });

  test('a set stored by a server that kept the bracket after the operator is recognised (#1777)', () => {
    const answers = sheet(1, 'Fast train (FT), operator Example Rail (urn:uic:rics:1185)', [A, B, '08:00', '09:00', 'X 1']);
    const existing = stored(answers, { former: true });
    expect(existing[0].data.operatorCode).toBe('urn:uic:rics:1185)');
    const { plan, rows } = apply(existing, answers, { earlier: earlierOf(answers) });
    expect(seen(rows)).toEqual(['old-1 1185 X 1']);
    expect(plan.corrected[0].what).toEqual(['operator urn:uic:rics:1185) → urn:uic:rics:1185']);
  });

  test('a set changed by hand is left; one the provider was asked about is still recognised', () => {
    const [set] = stored(wrong);
    const byHand = { ...set, data: { ...set.data, daysOfWeek: ['MON'] } };
    expect(seen(apply([byHand], right, { earlier: earlierOf(wrong) }).rows)).toEqual(['old-1 9999 X 1,X 2', 'new-1 1185 Y 1,Y 2']);
    const probed = { ...set, data: { ...set.data, offerProbe: { findings: ['x'] } } };
    const { rows } = apply([probed], right, { earlier: earlierOf(wrong) });
    expect(seen(rows)).toEqual(['old-1 1185 Y 1,Y 2']);
    expect(rows[0].data.offerProbe).toBeUndefined();   // what was found is about the other values
  });

  test('the same checklist again adds nothing, in another season or after a check with the provider', () => {
    const existing = stored(right).map(r => ({ ...r, data: { ...r.data, offerProbe: { findings: [] } } }));
    const { plan, rows } = apply(existing, right, { earlier: earlierOf(right), atMs: SUMMER });
    expect(plan).toMatchObject({ create: [], update: [], deleteIds: [], corrected: [], alreadyThere: 1, held: ['old-1'] });
    expect(rows).toEqual(existing);
    // An offset the station's clocks never use is another time.
    const odd = structuredClone(existing);
    odd[0].data.services[0].departureTime = '08:00:00+05:00';
    expect(apply(odd, right).plan.create).toHaveLength(1);
  });

  test('a route the new checklist does not give is not corrected by it', () => {
    const { plan, rows } = apply(stored(wrong), sheet(1, RIGHT, [A, D, '08:00', '12:00', 'Y 9']), { earlier: earlierOf(wrong) });
    expect(seen(rows)).toEqual(['old-1 9999 X 1,X 2', 'new-1 1185 Y 9']);
    expect(plan.corrected).toEqual([]);
  });

  test('two sheets on one route: each corrected by its own; a sheet dropped is not taken for a corrected one', () => {
    const day = [A, B, '08:00', '09:00', 'X 1'];
    const night = [A, B, '23:00', '23:50', 'N 1'];
    const both = { ...sheet(1, WRONG, day), ...sheet(2, WRONG, night) };
    const fixed = { ...sheet(1, RIGHT, day), ...sheet(2, RIGHT, night) };
    expect(seen(apply(stored(both), fixed, { earlier: earlierOf(both) }).rows)).toEqual(['old-1 1185 X 1', 'old-2 1185 N 1']);
    // Sheet 2 dropped, sheet 1 as it was: nothing is corrected.
    expect(seen(apply(stored(both), sheet(1, WRONG, day), { earlier: earlierOf(both) }).rows)).toEqual(['old-1 9999 X 1', 'old-2 9999 N 1']);
    // Sheet 2 dropped, sheet 1 corrected: sheet 2 stays.
    expect(seen(apply(stored(both), sheet(1, RIGHT, day), { earlier: earlierOf(both) }).rows)).toEqual(['old-1 1185 X 1', 'old-2 9999 N 1']);
    // A sheet added before it, on the same route: the corrected one is still its own.
    const added = { ...sheet(1, RIGHT, day), ...sheet(2, RIGHT, night) };
    expect(seen(apply(stored(sheet(2, WRONG, night)), added, { earlier: earlierOf(sheet(2, WRONG, night)) }).rows)).toEqual(['old-1 1185 N 1', 'new-1 1185 X 1']);
    // A sheet added beside one that did not change: nothing is corrected.
    expect(seen(apply(stored(sheet(1, RIGHT, day)), added, { earlier: earlierOf(sheet(1, RIGHT, day)) }).rows)).toEqual(['old-1 1185 X 1', 'new-1 1185 N 1']);
    // The one sheet of the route, under another number.
    expect(seen(apply(stored(sheet(1, WRONG, day)), sheet(3, RIGHT, day), { earlier: earlierOf(sheet(1, WRONG, day)) }).rows)).toEqual(['old-1 1185 X 1']);
  });

  test('replace: every train goes, as before', () => {
    const { plan, rows } = apply(stored(wrong), right, { earlier: earlierOf(wrong), mode: 'replace' });
    expect(seen(rows)).toEqual(['new-1 1185 Y 1,Y 2']);
    expect(plan).toMatchObject({ corrected: [], update: [], deleteIds: ['old-1'] });
  });
});

describe('the journeys', () => {
  const leg = (code, i, cells) => Object.fromEntries(['from', 'to', 'departs', 'arrives', 'train'].map((col, c) => [`jrn.${code}.leg.${i}.${col}`, cells[c]]));
  const journey = (number, second) => ({
    'jrn.NRT_NRT.sold=ONE_OFFER': true,
    ...leg('NRT_NRT', 1, [A, B, '08:00', '09:00', number]), ...leg('NRT_NRT', 2, [B, D, '09:30', '12:00', second]),
  });

  test('a journey made by hand follows its train to the corrected set, on the same service', () => {
    const existing = [...stored(wrong), { id: 'hand', resource_type: 'JOURNEY', label: 'By hand', data: { legs: [{ trainResourceId: 'old-1', serviceIndex: 1 }, { trainResourceId: 'other', serviceIndex: 0 }] } }];
    // The services in another order, and both sets there.
    const swapped = sheet(1, RIGHT, [A, B, '10:00', '11:00', 'Y 2'], [A, B, '08:00', '09:00', 'Y 1']);
    expect(seen(apply(existing, swapped, { earlier: earlierOf(wrong) }).rows)).toEqual(['old-1 1185 Y 2,Y 1', 'hand journey old-1#0 other#0']);
    const both = [...existing, ...stored(swapped, {}, 'right')];
    expect(seen(apply(both, swapped, { earlier: earlierOf(wrong) }).rows)).toEqual(['hand journey right-1#0 other#0', 'right-1 1185 Y 2,Y 1']);
  });

  test('a set whose service a journey still needs is left, and said', () => {
    const existing = [...stored(wrong), { id: 'hand', resource_type: 'JOURNEY', label: 'By hand', data: { legs: [{ trainResourceId: 'old-1', serviceIndex: 1 }] } }];
    const { plan, rows } = apply(existing, sheet(1, RIGHT, [A, B, '08:00', '09:00', 'Y 1']), { earlier: earlierOf(wrong) });
    expect(seen(rows)).toEqual(['old-1 9999 X 1,X 2', 'hand journey old-1#1', 'new-1 1185 Y 1']);
    expect(plan.left).toEqual([{ label: `Sheet 1: Fast train ${A}–${B}`, reason: 'a journey of the Test Data runs on a train this checklist no longer gives' }]);
  });

  test('a combination given on other trains replaces the one of before', () => {
    const before = { ...wrong, ...journey('X 1', 'T 5') };
    const existing = stored(before);
    expect(seen(existing)).toEqual(['old-1 9999 X 1,X 2', 'old-2  T 5', 'old-3 journey old-1#0 old-2#0']);
    const { plan, rows } = apply(existing, { ...right, ...journey('Y 1', 'T 5') }, { earlier: earlierOf(before) });
    expect(seen(rows)).toEqual(['old-1 1185 Y 1,Y 2', 'old-2  T 5', 'new-1 journey old-1#0 old-2#0']);
    expect(plan.corrected.map(c => c.type)).toEqual(['TRAIN', 'JOURNEY']);
    // Only the operator corrected: the journey runs on the same trains and stays.
    const operator = { ...sheet(1, RIGHT, [A, B, '08:00', '09:00', 'X 1'], [A, B, '10:00', '11:00', 'X 2']), ...journey('X 1', 'T 5') };
    expect(seen(apply(existing, operator, { earlier: earlierOf(before) }).rows)).toEqual(['old-1 1185 X 1,X 2', 'old-2  T 5', 'old-3 journey old-1#0 old-2#0']);
  });

  test('a journey the new checklist gives on another train holds no set back', () => {
    const before = { ...wrong, ...journey('X 2', 'T 5') };
    before['jrn.NRT_NRT.leg.1.departs'] = '10:00';
    before['jrn.NRT_NRT.leg.1.arrives'] = '11:00';
    const existing = stored(before);
    expect(seen(existing)).toEqual(['old-1 9999 X 1,X 2', 'old-2  T 5', 'old-3 journey old-1#1 old-2#0']);
    // The 10:00 train is no longer given: the journey now leaves at 08:00.
    const { plan, rows } = apply(existing, { ...sheet(1, RIGHT, [A, B, '08:00', '09:00', 'Y 1']), ...journey('Y 1', 'T 5') }, { earlier: earlierOf(before) });
    expect(seen(rows)).toEqual(['old-1 1185 Y 1', 'old-2  T 5', 'new-1 journey old-1#0 old-2#0']);
    expect(plan.left).toEqual([]);
    expect(plan.corrected[0].what).toContain('train X 2 10:00–11:00: no longer given');
  });

  test('a multimodal entry and one without legs are not touched', () => {
    const odd = [{ id: 'm', resource_type: 'MULTIMODAL', label: 'M', data: { a: 1 } }, { id: 'j', resource_type: 'JOURNEY', label: 'J', data: {} }];
    expect(apply([...odd, ...stored(wrong)], right, { earlier: earlierOf(wrong) }).rows.slice(0, 2)).toEqual(odd);
  });
});

describe('where the scenarios copied go', () => {
  const base = path.join(__dirname, '..', '..', '..', 'Bruno_Collection', 'data_base');
  const read = (...f) => JSON.parse(fs.readFileSync(path.join(base, ...f), 'utf8'));
  const { framework } = read('reference', 'simulator-gamma.json');
  const choices = rows => ({
    trains: rows.filter(r => r.resource_type === 'TRAIN').map(r => ({ id: r.id, label: r.label, origin: r.data.originURN, destination: r.data.destinationURN, operatorCode: r.data.operatorCode, services: r.data.services.map((s, index) => ({ index, ...s })) })),
    journeys: [],
  });
  const trainsUsed = options => new Set(Object.values(CS.scenarioPlan({
    catalogue: read('scenario_catalogue.json'), simulator: read('simulator_datafile.json'), framework, existingCodes: [],
    testData: choices(C.testDataAfter(stored(wrong), C.testDataOfChecklist(right, { atMs: WINTER }).resources, 'add', options)),
  }).tripMap).map(m => m.train_id));

  test('on the checklist\'s own trains, corrected or added beside the old ones', () => {
    expect(trainsUsed({ earlier: earlierOf(wrong) })).toEqual(new Set(['old-1']));
    expect(trainsUsed({ earlier: earlierOf(wrong), correct: false })).toEqual(new Set(['new-1']));
  });
});

describe('the trips of the data file', () => {
  const corrections = K.trainCorrections(earlierOf(wrong), C.testDataOfChecklist(right, { atMs: SUMMER }).resources);
  const oldSet = stored(wrong)[0].data;
  const block = (i, over) => ({ ...TripApply.applyTrainService({ origin: '', destination: '', startDatetime: '', endDatetime: '', vehicleNumber: '', operatorCode: '', productCategoryRef: '', productCategoryName: '' }, oldSet, oldSet.services[i]), ...over });
  const datafile = {
    scenarios: [{ code: 'S1', tripRequirementId: 1 }, { code: 'S2', tripRequirementId: 2 }, { code: 'S3', tripRequirementId: 3, exchange: { tripRequirementId: 2 } }],
    tripRequirements: [
      { id: 1, tripType: 'SEARCH', trip: block(0), departureDay: 'SATURDAY' },
      { id: 2, tripType: 'SPECIFICATION', trip: {}, legs: [block(1), { origin: 'other' }] },
      { id: 3, tripType: 'SEARCH', trip: block(0, { startDatetime: '%TRIP_DATE%T07:55:00+01:00' }) },
      { id: 4, tripType: 'NON_TRIP', nonTrip: { by: 'ZONES' } },
      { id: 5, tripType: 'SEARCH', trip: block(1) },
      null,
    ],
  };
  const changes = K.tripCorrections(datafile, corrections);

  test('those that hold a train of the earlier checklist, with the scenarios that use them', () => {
    expect(changes.map(c => [c.index, c.scenarios])).toEqual([[0, ['S1']], [1, ['S2', 'S3']], [4, []]]);
    expect(changes[0].what).toEqual(['train X 1 08:00–09:00 → Y 1 08:00–09:00', 'operator urn:uic:rics:9999 → urn:uic:rics:1185']);
    expect(changes[0].trip).toMatchObject({ id: 1, departureDay: 'SATURDAY', trip: { vehicleNumber: 'Y 1', operatorCode: 'urn:uic:rics:1185', startDatetime: '%TRIP_DATE%T08:00:00+02:00' } });
    expect(changes[1].trip.legs).toEqual([expect.objectContaining({ vehicleNumber: 'Y 2' }), { origin: 'other' }]);
  });

  test('one changed by hand is left; the data file given is not changed', () => {
    const before = structuredClone(datafile);
    const after = K.withCorrectedTrips(datafile, changes);
    expect(datafile).toEqual(before);
    expect(after.tripRequirements[2]).toBe(datafile.tripRequirements[2]);
    expect(after.tripRequirements[0].trip.vehicleNumber).toBe('Y 1');
    // Corrected once: a second time finds nothing.
    expect(K.tripCorrections(after, corrections)).toEqual([]);
  });

  test('no trip, no data file, no correction: nothing', () => {
    expect(K.tripCorrections(null, corrections)).toEqual([]);
    expect(K.tripCorrections({}, corrections)).toEqual([]);
    expect(K.tripCorrections(datafile, [])).toEqual([]);
    // The season alone is not a correction.
    const same = K.trainCorrections(earlierOf(wrong), C.testDataOfChecklist(wrong, { atMs: SUMMER }).resources);
    expect(K.tripCorrections(datafile, same)).toEqual([]);
  });

  test('number and time both corrected: the same line of the table; with a line fewer, none is guessed', () => {
    const services = (...rows) => K.trainCorrections(earlierOf(wrong), C.testDataOfChecklist(sheet(1, RIGHT, ...rows), { atMs: WINTER }).resources)[0].services;
    expect(services([A, B, '08:05', '09:05', 'Y 1'], [A, B, '10:05', '11:05', 'Y 2'])).toEqual([0, 1]);
    expect(services([A, B, '12:00', '13:00', 'Y 3'])).toEqual([-1, -1]);
    expect(services([A, B, '10:00', '11:00', 'X 2'], [A, B, '08:00', '09:00', 'Y 1'], [A, B, '12:00', '13:00', 'Y 3'])).toEqual([1, 0]);
  });

  test('what the earlier checklist gave and this one does not is taken away', () => {
    // A server before #1777 read the operator of a provider's own scheme as the category.
    const answers = sheet(1, 'Fast train, operator Example Rail (urn:x_own:co:7)', [A, B, '08:00', '09:00', 'X 1']);
    const [old] = stored(answers, { former: true });
    expect(old.data).toMatchObject({ operatorCode: '', productCategoryRef: 'urn:x_own:co:7)' });
    const trip = TripApply.applyTrainService({ operatorCode: '' }, old.data, old.data.services[0]);
    const [change] = K.tripCorrections({ scenarios: [], tripRequirements: [{ id: 1, trip }] }, K.trainCorrections(earlierOf(answers), C.testDataOfChecklist(answers).resources));
    expect(change.trip.trip).toMatchObject({ operatorCode: 'urn:x_own:co:7', productCategoryRef: '', productCategoryName: 'Fast train', vehicleNumber: 'X 1' });
    const unnamed = K.trainCorrections(earlierOf(wrong), C.testDataOfChecklist(sheet(1, 'Fast train', [A, B, '08:00', '09:00', ''], [A, B, '10:00', '11:00', 'X 2']), { atMs: WINTER }).resources);
    expect(K.tripCorrections(datafile, unnamed)[0].trip.trip).toMatchObject({ operatorCode: '', vehicleNumber: '' });
  });

  test('a train corrected in another of its services leaves the trip as it is', () => {
    const second = K.trainCorrections(earlierOf(wrong), C.testDataOfChecklist(sheet(1, WRONG, [A, B, '08:00', '09:00', 'X 1'], [A, B, '10:00', '11:00', 'Y 2']), { atMs: SUMMER }).resources);
    expect(K.tripCorrections(datafile, second).map(c => c.index)).toEqual([1, 4]);
  });

  test('a train the new checklist no longer gives leaves its trips', () => {
    const fewer = K.trainCorrections(earlierOf(wrong), C.testDataOfChecklist(sheet(1, RIGHT, [A, B, '08:00', '09:00', 'Y 1']), { atMs: WINTER }).resources);
    expect(fewer[0].services).toEqual([0, -1]);
    expect(K.tripCorrections(datafile, fewer).map(c => c.index)).toEqual([0]);
  });
});
