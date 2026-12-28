// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * checklistCorrections.js — a corrected checklist imported again (#1778). Pure.
 *
 * Adding the Test Data of a checklist left out only what was already there to
 * the letter: a train whose number or operator the provider corrected was
 * another train, added beside the wrong one, which kept its journeys, its
 * trips, and took the scenarios copied next.
 *
 * The answers of every checklist applied are kept, so the Test Data they made
 * can be made again (`earlier`, one list of resources for each reading of each
 * checklist). A train set stored as one of them made it, that the new
 * checklist gives otherwise on the same route, is corrected: it takes the new
 * values and keeps its id, so the journeys on it stay. When the corrected set
 * is already there, the wrong one goes. A set changed by hand is not as a
 * checklist made it, and a route the new checklist does not give is not
 * corrected by it: both are left as they are.
 *
 * A trip of the data file holds a copy of its train's values (#787). One that
 * still holds those of an earlier checklist, all of them, is corrected too.
 */

const TripApply = require('../../public/js/trip-apply');
const { canonical, planTestData } = require('./configurationBundle');
const { refSlots } = require('./datafileOwnership');
const { offsetsOfStopPlace } = require('./stationZones');

const MAX_LISTED = 12;   // services or differences named for one train set

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const arr = v => (Array.isArray(v) ? v : []);
const ofType = (rows, type) => arr(rows).filter(r => r.resource_type === type);
const trainsById = rows => new Map(ofType(rows, 'TRAIN').map(r => [String(r.id), r]));

// ── Comparing ───────────────────────────────────────────────────────────────

const TIME = /^(\d{2}:\d{2}(?::\d{2})?)([+-]\d{2}:\d{2})$/;

// "08:00:00+02:00" → "08:00:00" when the offset is one the station's clocks
// use: a checklist gives local times, stored with the offset of the day of the
// import, so the same train read in summer and in winter is one train.
function localTime(time, station) {
  const m = TIME.exec(String(time ?? ''));
  return m && offsetsOfStopPlace(station).includes(m[2]) ? m[1] : String(time ?? '');
}

/**
 * A train set's data as one text, to tell whether two are the same: local
 * times, and without the last answer of the offer probe, which OSCAR adds.
 */
function trainKey(data) {
  const d = { ...(isObj(data) ? data : {}) };
  delete d.offerProbe;
  if (Array.isArray(d.services)) {
    d.services = d.services.map(s => (isObj(s) ? {
      ...s, departureTime: localTime(s.departureTime, d.originURN), arrivalTime: localTime(s.arrivalTime, d.destinationURN),
    } : s));
  }
  return canonical(d);
}

const rowKey = (data, type) => (type === 'TRAIN' ? trainKey(data) : canonical(data));

// ── In words ────────────────────────────────────────────────────────────────

const clock = time => /^\d{2}:\d{2}/.exec(String(time ?? ''))?.[0] || '';
const cut = list => (list.length > MAX_LISTED ? [...list.slice(0, MAX_LISTED), `… and ${list.length - MAX_LISTED} more`] : list);
const stationName = urn => String(urn || '').slice(String(urn || '').lastIndexOf(':') + 1);

// "IC 1 08:02–08:55"; what is missing is said, a trip specification needs it.
function serviceText(service) {
  const times = [clock(service?.departureTime), clock(service?.arrivalTime)].filter(Boolean).join('–');
  return [service?.vehicleNumber || 'no train number', times].filter(Boolean).join(' ');
}

/**
 * A train set or journey for the person reading (#1779): { type, label,
 * operator, services } or { type, label, legs }; `trains` by id (trainsById()).
 */
function described(row, trains) {
  const shown = { type: row.resource_type, label: row.label || '' };
  if (row.resource_type !== 'JOURNEY') {
    return { ...shown, operator: row.data?.operatorCode || '', services: cut(arr(row.data?.services).map(serviceText)) };
  }
  const legs = arr(row.data?.legs).map((leg) => {
    const train = trains.get(String(leg?.trainResourceId));
    if (!train) return 'a train set that is not in the Test Data';
    const route = `${stationName(train.data?.originURN)}–${stationName(train.data?.destinationURN)}`;
    return `${route} ${serviceText(arr(train.data?.services)[leg.serviceIndex])}`;
  });
  return { ...shown, legs: cut(legs) };
}

const SAID = Object.freeze({
  operatorCode: 'operator', productCategoryName: 'product', productCategoryRef: 'product category', daysOfWeek: 'days',
  ticketTypes: 'ticket type', travelClasses: 'travel classes', serviceClasses: 'service classes', accommodations: 'accommodation',
});
const valueText = v => (Array.isArray(v) ? v.join(', ') : String(v ?? '')) || 'none';

// What a correction changes in a train set, one line a difference.
function trainDifferences({ before, after, services }) {
  const out = Object.entries(SAID)
    .filter(([key]) => valueText(before[key]) !== valueText(after[key]))
    .map(([key, name]) => `${name} ${valueText(before[key])} → ${valueText(after[key])}`);
  arr(before.services).forEach((s, i) => {
    const now = after.services[services[i]];
    if (!now) out.push(`train ${serviceText(s)}: no longer given`);
    else if (serviceText(now) !== serviceText(s)) out.push(`train ${serviceText(s)} → ${serviceText(now)}`);
  });
  arr(after.services).forEach((s, j) => { if (!services.includes(j)) out.push(`train ${serviceText(s)}: added`); });
  return cut(out);
}

// ── What a checklist corrects ───────────────────────────────────────────────

// For each service of `before`, its index in `after`, or -1: the same number
// and time, else the same number, else the same time, else (as many services
// in both) the same line of the table.
function alignedServices(before, after) {
  const from = arr(before.services);
  const to = arr(after.services);
  const departure = (s, d) => localTime(s.departureTime, d.originURN);
  const sameNumber = (a, b) => Boolean(a.vehicleNumber) && a.vehicleNumber === b.vehicleNumber;
  const sameTime = (a, b) => Boolean(a.departureTime) && departure(a, before) === departure(b, after);
  const rules = [
    (a, b) => sameNumber(a, b) && sameTime(a, b),
    sameNumber,
    sameTime,
    (a, b, i, j) => i === j && from.length === to.length,
  ];
  const found = from.map(() => -1);
  for (const same of rules) {
    from.forEach((a, i) => {
      if (found[i] >= 0) return;
      found[i] = to.findIndex((b, j) => !found.includes(j) && same(a, b, i, j));
    });
  }
  return found;
}

const routeOf = r => `${r.data.originURN}|${r.data.destinationURN}`;
const sheetOf = r => String(r.label).split(':')[0];   // "Sheet 1", "Journey NRT_IRT, leg 2"

// The set of the new checklist that stands for each set of an earlier one:
// the same sheet and route, else the only one left on that route in both.
function twinsOf(before, after) {
  const givenBefore = new Set(before.map(r => trainKey(r.data)));
  const givenNow = new Set(after.map(r => trainKey(r.data)));
  const from = before.filter(r => !givenNow.has(trainKey(r.data)));
  const free = new Set(after.filter(r => !givenBefore.has(trainKey(r.data))));
  const twins = new Map();
  const pair = (a, b) => { twins.set(a, b); free.delete(b); };
  for (const a of from) {
    const same = [...free].find(b => routeOf(b) === routeOf(a) && sheetOf(b) === sheetOf(a));
    if (same) pair(a, same);
  }
  for (const a of from.filter(r => !twins.has(r))) {
    const left = [...free].filter(b => routeOf(b) === routeOf(a));
    const rivals = from.filter(r => !twins.has(r) && routeOf(r) === routeOf(a));
    if (left.length === 1 && rivals.length === 1) pair(a, left[0]);
  }
  return twins;
}

/**
 * The train sets of the `earlier` checklists (lists of resources, the latest
 * first) that `incoming`, the new one's, gives otherwise: [{ key, before,
 * after, label, services }], `services` naming for each service its index in
 * the corrected set, or -1.
 */
function trainCorrections(earlier, incoming) {
  const now = ofType(incoming, 'TRAIN');
  const seen = new Set();
  const out = [];
  for (const list of arr(earlier)) {
    for (const [a, b] of twinsOf(ofType(list, 'TRAIN'), now)) {
      const key = trainKey(a.data);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ key, before: a.data, after: b.data, label: b.label, services: alignedServices(a.data, b.data) });
    }
  }
  return out;
}

// A journey by what its legs run on, whatever the ids: null when a train is missing.
function journeySignature(journey, trains) {
  const legs = arr(journey.data?.legs).map((leg) => {
    const train = trains.get(String(leg?.trainResourceId));
    const s = arr(train?.data?.services)[leg?.serviceIndex];
    if (!s) return null;
    return [routeOf(train), s.vehicleNumber, localTime(s.departureTime, train.data.originURN), localTime(s.arrivalTime, train.data.destinationURN)];
  });
  return legs.length && legs.every(Boolean) ? JSON.stringify(legs) : null;
}

// The journeys of the earlier checklists that the new one gives on other
// trains: signatures. A journey is the combination it stands for ("Journey NRT_IRT").
function staleJourneys(earlier, incoming) {
  const trainsNow = trainsById(incoming);
  const now = new Map(ofType(incoming, 'JOURNEY').map(j => [sheetOf(j), journeySignature(j, trainsNow)]));
  const given = new Set(now.values());
  const stale = new Set();
  for (const list of arr(earlier)) {
    const trains = trainsById(list);
    for (const j of ofType(list, 'JOURNEY')) {
      const signature = journeySignature(j, trains);
      if (signature && now.has(sheetOf(j)) && !given.has(signature)) stale.add(signature);
    }
  }
  return stale;
}

// ── The plan ────────────────────────────────────────────────────────────────

const legOf = (moved, leg) => (isObj(leg) ? moved.get(String(leg.trainResourceId)) : undefined);

// A journey's data with its legs on the corrected sets, or null when a leg is
// on a service the corrected set no longer has.
function movedJourney(data, moved) {
  if (!Array.isArray(data.legs)) return data;
  const legs = data.legs.map((leg) => {
    const to = legOf(moved, leg);
    if (!to) return leg;
    const serviceIndex = to.services[Number(leg.serviceIndex) || 0];
    return serviceIndex >= 0 ? { ...leg, trainResourceId: to.id, serviceIndex } : null;
  });
  return legs.includes(null) ? null : { ...data, legs };
}

// key of a set of the new checklist → the id of the stored row that has it.
function holdersOf(existing, incoming) {
  const given = new Set(ofType(incoming, 'TRAIN').map(r => trainKey(r.data)));
  const holder = new Map();
  for (const r of ofType(existing, 'TRAIN')) {
    const key = trainKey(r.data);
    if (given.has(key) && !holder.has(key)) holder.set(key, r.id);
  }
  return holder;
}

// The train sets corrected, into `out`. Returns where each one went: its id →
// { id, services }. `journeys`: those that stay, whose legs must find a train.
function correctTrains(out, existing, incoming, corrections, journeys) {
  const byKey = new Map(corrections.map(c => [c.key, c]));
  const holder = holdersOf(existing, incoming);
  const moved = new Map();
  for (const r of ofType(existing, 'TRAIN')) {
    const c = byKey.get(trainKey(r.data));
    if (!c) continue;
    const now = trainKey(c.after);
    const to = { id: holder.get(now) ?? r.id, services: c.services };
    const alone = new Map([[String(r.id), to]]);
    if (journeys.some(j => !movedJourney(j.data || {}, alone))) {
      out.left.push({ label: r.label, reason: 'a journey of the Test Data runs on a train this checklist no longer gives' });
      continue;
    }
    moved.set(String(r.id), to);
    if (holder.has(now)) out.deleteIds.push(r.id);
    else {
      holder.set(now, r.id);
      out.update.push({ id: r.id, label: c.label, data: c.after });
    }
    out.corrected.push({ type: 'TRAIN', label: r.label, what: trainDifferences(c) });
  }
  return moved;
}

// The stored rows corrected: { update, deleteIds, corrected, left }.
function correctedRows(existing, incoming, { corrections, stale }) {
  const out = { update: [], deleteIds: [], corrected: [], left: [] };
  const trains = trainsById(existing);
  const isStale = j => stale.has(journeySignature(j, trains));
  const journeys = ofType(existing, 'JOURNEY');
  const staying = journeys.filter(j => !isStale(j));
  const moved = correctTrains(out, existing, incoming, corrections, staying);
  for (const j of journeys.filter(isStale)) {
    out.deleteIds.push(j.id);
    out.corrected.push({ type: 'JOURNEY', label: j.label, what: ['its legs run on the trains of this checklist'] });
  }
  for (const j of staying) {
    const data = movedJourney(j.data || {}, moved);
    if (canonical(data) !== canonical(j.data || {})) out.update.push({ id: j.id, label: j.label, data });
  }
  return out;
}

/** `existing` once `plan` is stored. */
function rowsAfter(existing, plan) {
  const gone = new Set(plan.deleteIds.map(String));
  const updated = new Map(plan.update.map(u => [String(u.id), u]));
  return [
    ...arr(existing).filter(r => !gone.has(String(r.id))).map(r => ({ ...r, ...updated.get(String(r.id)) })),
    ...plan.create,
  ];
}

/**
 * What storing a checklist's Test Data does: planTestData()'s plan, with
 * `update` [{ id, label, data }] and, when `mode` is add and `correct` true,
 * what the checklist corrects: `corrected` [{ type, label, what }] and `left`
 * [{ label, reason }], the sets that could not be.
 */
function planChecklistTestData(existing, incoming, { mode, earlier = [], correct = true, newId }) {
  const none = { update: [], deleteIds: [], corrected: [], left: [] };
  const own = mode === 'add' && correct
    ? correctedRows(existing, incoming, { corrections: trainCorrections(earlier, incoming), stale: staleJourneys(earlier, incoming) })
    : none;
  const plan = planTestData(rowsAfter(existing, { ...own, create: [] }), incoming, mode, newId, rowKey);
  return { ...plan, ...own, deleteIds: [...own.deleteIds, ...plan.deleteIds] };
}

/**
 * The rows with those `incoming` gives first, each part in its order: a
 * scenario copied with a checklist goes on a train of that checklist before
 * an older one of the same route.
 */
function checklistFirst(rows, incoming) {
  const given = new Set(ofType(incoming, 'TRAIN').map(r => trainKey(r.data)));
  const first = new Set(ofType(rows, 'TRAIN').filter(r => given.has(trainKey(r.data))).map(r => String(r.id)));
  const isFirst = r => (r.resource_type === 'JOURNEY'
    ? arr(r.data?.legs).every(leg => first.has(String(leg?.trainResourceId)))
    : first.has(String(r.id)));
  return [...arr(rows).filter(isFirst), ...arr(rows).filter(r => !isFirst(r))];
}

// ── The trips of the data file ──────────────────────────────────────────────

// "%TRIP_DATE%T08:00:00+01:00" → "08:00:00+01:00".
const timeOf = datetime => String(datetime ?? '').slice(String(datetime ?? '').lastIndexOf('T') + 1);

// A trip block's values, its times as the station's clocks show them.
function blockKey(block) {
  const at = (value, station) => String(value ?? '').replace(timeOf(value), time => localTime(time, station));
  return JSON.stringify({ ...block, startDatetime: at(block.startDatetime, block.origin), endDatetime: at(block.endDatetime, block.destination) });
}

// The block on the corrected train. Applying a train leaves what it does not
// name; here what the earlier one gave and this one does not is taken away.
function movedBlock(block, { before, after }, from, to) {
  const next = TripApply.applyTrainService({ ...block }, after, to);
  for (const key of ['operatorCode', 'productCategoryRef', 'productCategoryName']) if (before[key] && !after[key]) next[key] = '';
  if (from.vehicleNumber && !to.vehicleNumber) next.vehicleNumber = '';
  return next;
}

// The block as the new checklist gives it, or null when it does not hold the
// values of a train an earlier one gave, all of them, its route included.
function correctedBlock(block, corrections) {
  const key = blockKey(block);
  for (const c of corrections) {
    const i = arr(c.before.services).findIndex(s => (s.vehicleNumber || s.departureTime)
      && blockKey(TripApply.applyTrainService({ ...block }, c.before, s)) === key);
    if (i >= 0 && c.services[i] >= 0) return movedBlock(block, c, c.before.services[i], c.after.services[c.services[i]]);
  }
  return null;
}

const BLOCK_SAID = Object.freeze([
  ['train', b => serviceText({ vehicleNumber: b.vehicleNumber, departureTime: timeOf(b.startDatetime), arrivalTime: timeOf(b.endDatetime) })],
  ['operator', b => b.operatorCode || 'none'],
  ['product', b => b.productCategoryName || 'none'],
  ['product category', b => b.productCategoryRef || 'none'],
]);
const blockDifferences = (before, after) => BLOCK_SAID.filter(([, of]) => of(before) !== of(after)).map(([name, of]) => `${name} ${of(before)} → ${of(after)}`);

/**
 * The trips of a data file that still hold the values of a train an earlier
 * checklist gave and this one corrects: [{ index, scenarios, what, trip }],
 * `trip` the entry corrected. The data file is not changed.
 */
function tripCorrections(datafile, corrections) {
  if (!corrections.length) return [];
  const slots = refSlots('tripRequirements', 'tripRequirementId');
  const out = [];
  arr(datafile?.tripRequirements).forEach((entry, index) => {
    if (!isObj(entry)) return;
    const trip = { ...entry };
    const what = [];
    // A train corrected in another of its services changes nothing here.
    const correct = (block) => {
      const next = isObj(block) ? correctedBlock(block, corrections) : null;
      if (next) what.push(...blockDifferences(block, next));
      return next || block;
    };
    if (isObj(entry.trip)) trip.trip = correct(entry.trip);
    if (Array.isArray(entry.legs)) trip.legs = entry.legs.map(correct);
    if (!what.length) return;
    const scenarios = arr(datafile.scenarios).filter(s => slots.some(slot => slot.get(s) === entry.id)).map(s => String(s.code ?? ''));
    out.push({ index, scenarios, what: [...new Set(what)], trip });
  });
  return out;
}

/** The data file with those trips corrected; the one given is not changed. */
function withCorrectedTrips(datafile, changes) {
  const tripRequirements = [...datafile.tripRequirements];
  for (const { index, trip } of changes) tripRequirements[index] = trip;
  return { ...datafile, tripRequirements };
}

module.exports = {
  trainKey, trainsById, serviceText, described, trainCorrections, planChecklistTestData, rowsAfter, checklistFirst, tripCorrections, withCorrectedTrips,
};
