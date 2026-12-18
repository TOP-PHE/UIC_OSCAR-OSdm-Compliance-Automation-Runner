// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * bruno-offer-fulfillments.test.js — the fulfilments a refund offer or an
 * exchange offer lists (#221, offerFulfillments.js).
 *
 * The look is made where such an offer is read. What it finds is sorted: a
 * failed check for what OSDM requires of a Fulfillment, for a status outside
 * OSDM's list and for a part the booking does not hold; a WARNING line, which
 * says what it rests on, for what OSDM leaves open. This file holds:
 *
 *  - the sorting, rule by rule, on the pure function;
 *  - what a run is told: one check per rule and offer, a line per warning,
 *    each with its reason;
 *  - what the look reads of the run (the booking, its parts, a fare sale) and
 *    that it writes nothing;
 *  - the two places that ask for it, refunds.js and exchanges.js.
 */

const { withBrunoExpect } = require('../helpers/bruno-chai.js');

let envStore = {};
let envWrites = [];
global.bru = {
  getEnvVar:    (k) => (Object.prototype.hasOwnProperty.call(envStore, k) ? envStore[k] : undefined),
  setEnvVar:    (k, v) => { envWrites.push(k); envStore[k] = v; },
  deleteEnvVar: (k) => { envWrites.push(k); delete envStore[k]; },
};

let mockResults = [];
let mockLogs = [];
jest.mock('../../../Bruno_Collection/library-bruno/displays.js', () => ({
  validationLogger: (line) => { mockLogs.push(line); },
}));
jest.mock('../../../Bruno_Collection/library-bruno/testCapture.js', () => ({
  bruTest: (name, fn) => {
    try { fn(); mockResults.push({ name, ok: true }); } catch (e) { mockResults.push({ name, ok: false, message: e.message }); }
  },
  expectTypeOrNull: () => {},
  expectScale: () => {},
}));
jest.mock('../../../Bruno_Collection/library-bruno/requestedInformation.js', () => ({
  processRequestedInformation: () => {},
  summariseRequestedInformation: () => '',
}));
global.validationLogger = (line) => { mockLogs.push(line); };

const { CLOCK_TOLERANCE_MS } = require('../../../Bruno_Collection/library-bruno/clockTolerance.js');
const { OSDM_FULFILLMENT_STATUSES } = require('../../../Bruno_Collection/library-bruno/osdmEnums.js');
const look = require('../../../Bruno_Collection/library-bruno/offerFulfillments.js');
const refunds = require('../../../Bruno_Collection/library-bruno/refunds.js');
const exchanges = require('../../../Bruno_Collection/library-bruno/exchanges.js');
global.validationLogger = (line) => { mockLogs.push(line); };

const NOW = Date.parse('2026-12-12T12:00:00Z');
const REQUIRED = 'fulfilments carry what OSDM requires of a Fulfillment (id, status, bookingRef, createdOn)';
const STATUS = "fulfilments have a status of OSDM's FulfillmentStatus";
const PARTS = 'fulfilments name booking parts of this booking only';

// A fulfilment with what OSDM requires of one, naming one part of the booking.
const fulfilment = (extra = {}) => ({
  id: 'F1', status: 'FULFILLED', bookingRef: 'B1', createdOn: '2026-12-12T11:00:00Z', bookingParts: [{ id: 'p1' }], ...extra,
});
const context = (extra = {}) => ({
  what: 'Refund offer[0]', bookingId: 'B1', knownPartIds: ['p1', 'p2'], expectedStatuses: ['CONFIRMED', 'FULFILLED'], nowMs: NOW, ...extra,
});
const checksOf = (fulfillments, extra) => look.offerFulfillmentChecks(fulfillments, context(extra));
const failedChecks = (checks) => checks.filter((c) => c.level === 'FAIL');
const check = (checks, part) => checks.find((c) => c.level === 'FAIL' && c.title.includes(part));
const warnings = (checks) => checks.filter((c) => c.level === 'WARNING' && !c.ok).map((c) => c.message);

function run(fn) {
  mockResults = [];
  mockLogs = [];
  envWrites = [];
  withBrunoExpect(fn);
  return { results: mockResults, logs: mockLogs, writes: envWrites };
}
const linesAt = (r, level) => r.logs.filter((line) => line.startsWith(`[${level}]`));

beforeEach(() => {
  envStore = {};
  delete global.req;
  global.validationLogger = (line) => { mockLogs.push(line); };
});

// ─── The sorting ────────────────────────────────────────────────────────────

describe('a fulfilment with what OSDM requires, of this booking, in the status expected', () => {
  test('passes the three checks and is told nothing', () => {
    const checks = checksOf([fulfilment()]);
    expect(failedChecks(checks).map((c) => [c.title, c.ok])).toEqual([
      [`Refund offer[0] ${REQUIRED}`, true],
      [`Refund offer[0] ${STATUS}`, true],
      [`Refund offer[0] ${PARTS}`, true],
    ]);
    expect(warnings(checks)).toEqual([]);
  });

  test('the checks come first, then the five warnings, in a fixed order', () => {
    expect(checksOf([fulfilment()]).map((c) => c.level)).toEqual(['FAIL', 'FAIL', 'FAIL', 'WARNING', 'WARNING', 'WARNING', 'WARNING', 'WARNING']);
  });

  test('the offer is named as it was given, "Offer" when it was not', () => {
    expect(check(checksOf([fulfilment()], { what: 'Exchange offer[2]' }), 'carry what OSDM requires').title).toBe(`Exchange offer[2] ${REQUIRED}`);
    expect(look.offerFulfillmentChecks([fulfilment()])[0].title).toBe(`Offer ${REQUIRED}`);
  });

  test('every status of OSDM passes the status check', () => {
    for (const status of OSDM_FULFILLMENT_STATUSES) {
      expect([status, check(checksOf([fulfilment({ status })]), 'have a status').ok]).toEqual([status, true]);
    }
    expect(OSDM_FULFILLMENT_STATUSES).toEqual(['AVAILABLE', 'ON_HOLD', 'CONFIRMED', 'FULFILLED', 'CHECKEDIN',
      'CANCELLED', 'RELEASED', 'REFUNDED', 'EXCHANGED', 'EXPIRED']);
  });
});

describe('what OSDM requires of every Fulfillment is a failed check', () => {
  test('the members are id, status, bookingRef and createdOn', () => {
    expect(look.REQUIRED_MEMBERS).toEqual(['id', 'status', 'bookingRef', 'createdOn']);
  });

  test.each(['id', 'status', 'bookingRef', 'createdOn'])('a fulfilment without %s fails it, by name', (member) => {
    for (const value of [undefined, null, '', 7, {}, ['x']]) {
      const found = check(checksOf([fulfilment({ [member]: value })]), 'carry what OSDM requires');
      expect(found.ok).toBe(false);
      expect(found.message).toContain(`has no ${member} (missing, empty or not text)`);
    }
  });

  test('the failure says what it rests on', () => {
    const found = check(checksOf([fulfilment({ createdOn: undefined })]), 'carry what OSDM requires');
    expect(found.message).toBe('fulfilment[0] (F1) has no createdOn (missing, empty or not text). '
      + 'OSDM requires id, status, bookingRef and createdOn of every Fulfillment (the same from OSDM 3.5 to 3.12): a failure.');
  });

  test('several members lacking are named together, and a fulfilment without id by its place', () => {
    const found = check(checksOf([fulfilment(), fulfilment({ id: undefined, bookingRef: '' })]), 'carry what OSDM requires');
    expect(found.message).toContain('fulfilment[1] has no id, bookingRef (missing, empty or not text)');
    expect(found.message).not.toContain('fulfilment[0]');
  });

  test.each([[null], ['F1'], [7], [['F1']], [undefined]])('an entry that is not an object (%p) fails it', (entry) => {
    const checks = checksOf([fulfilment(), entry]);
    expect(check(checks, 'carry what OSDM requires')).toMatchObject({ ok: false });
    expect(check(checks, 'carry what OSDM requires').message).toContain('fulfilment[1] is not an object');
    // And it is said once: nothing else is told of it.
    expect(check(checks, 'have a status').ok).toBe(true);
    expect(warnings(checks)).toEqual([]);
  });

  test('more than five are counted, not listed', () => {
    const many = Array.from({ length: 8 }, (_unused, i) => fulfilment({ id: `F${i}`, createdOn: undefined }));
    const found = check(checksOf(many), 'carry what OSDM requires');
    expect(found.message).toContain('fulfilment[4] (F4) has no createdOn');
    expect(found.message).not.toContain('fulfilment[5]');
    expect(found.message).toContain('; and 3 more. OSDM requires');
  });

  test('exactly five are all listed', () => {
    const five = Array.from({ length: 5 }, (_unused, i) => fulfilment({ id: `F${i}`, createdOn: undefined }));
    const found = check(checksOf(five), 'carry what OSDM requires');
    expect(found.message).toContain('fulfilment[4] (F4)');
    expect(found.message).not.toContain('more');
  });
});

describe('a status outside OSDM\'s list is a failed check', () => {
  test('it is quoted, with the list', () => {
    const found = check(checksOf([fulfilment(), fulfilment({ id: 'F2', status: 'USED' })]), 'have a status');
    expect(found.ok).toBe(false);
    expect(found.message).toBe("fulfilment[1] (F2) has status 'USED'. OSDM's FulfillmentStatus is a closed list "
      + '(AVAILABLE, ON_HOLD, CONFIRMED, FULFILLED, CHECKEDIN, CANCELLED, RELEASED, REFUNDED, EXCHANGED, EXPIRED): a failure.');
  });

  test('the case counts: OSDM writes its values in capitals', () => {
    expect(check(checksOf([fulfilment({ status: 'fulfilled' })]), 'have a status').ok).toBe(false);
  });

  test('a status that is not text is the required members\' finding, not this one', () => {
    const mixed = checksOf([fulfilment(), fulfilment({ id: 'F2', status: 7 })]);
    expect(check(mixed, 'carry what OSDM requires').ok).toBe(false);
    expect(check(mixed, 'have a status').ok).toBe(true);
    // No fulfilment has a status to read: the check is not made at all.
    expect(check(checksOf([fulfilment({ status: undefined })]), 'have a status')).toBeUndefined();
  });

  test('a status outside the list is not also said as "not the one expected"', () => {
    expect(warnings(checksOf([fulfilment({ status: 'USED' })]))).toEqual([]);
  });

  test('a long status is cut', () => {
    const found = check(checksOf([fulfilment({ status: 'X'.repeat(200) })]), 'have a status');
    expect(found.message).toContain(`'${'X'.repeat(60)}…'`);
    expect(found.message).not.toContain('X'.repeat(61));
  });
});

describe('a fulfilment naming a part the booking does not hold is a failed check', () => {
  test('the part is named, with what the failure rests on', () => {
    const found = check(checksOf([fulfilment({ bookingParts: [{ id: 'p1' }, { id: 'p9' }] })]), 'name booking parts');
    expect(found.ok).toBe(false);
    expect(found.message).toBe('fulfilment[0] (F1) names p9. OSDM: a fulfilment\'s bookingParts are "all booking parts that contributed to '
      + 'this fulfillment", and these are neither parts of the booking as it was read nor parts its fulfilments named at the confirmation. '
      + 'The answer contradicts the booking: a failure.');
  });

  test.each([[{}], [{ id: '' }], [{ id: 7 }], [null], ['p1']])('a reference without a text id (%p) is one', (reference) => {
    const found = check(checksOf([fulfilment({ bookingParts: [{ id: 'p1' }, reference] })]), 'name booking parts');
    expect(found.ok).toBe(false);
    expect(found.message).toContain('fulfilment[0] (F1) names a part without id.');
  });

  test('several unknown parts of one fulfilment are listed, more than five counted', () => {
    const parts = ['p1', 'x1', 'x2', 'x3', 'x4', 'x5', 'x6', 'x7'].map((id) => ({ id }));
    const found = check(checksOf([fulfilment({ bookingParts: parts })]), 'name booking parts');
    expect(found.message).toContain('names x1; x2; x3; x4; x5; and 2 more.');
  });

  test('it is not made when no fulfilment names a part', () => {
    expect(check(checksOf([fulfilment({ bookingParts: undefined }), fulfilment({ id: 'F2', bookingParts: [] })]), 'name booking parts')).toBeUndefined();
  });

  test.each([[undefined], [[]], ['p1'], [[7, '', null]]])('it is not made when no part of the booking is known (%p)', (knownPartIds) => {
    expect(check(checksOf([fulfilment({ bookingParts: [{ id: 'p9' }] })], { knownPartIds }), 'name booking parts')).toBeUndefined();
  });

  test('the parts of a fulfilment of another booking are not compared', () => {
    const other = checksOf([fulfilment({ bookingRef: 'B2', bookingParts: [{ id: 'p9' }] })]);
    expect(check(other, 'name booking parts')).toBeUndefined();
    const mixed = checksOf([fulfilment({ bookingRef: 'B2', bookingParts: [{ id: 'p9' }] }), fulfilment({ id: 'F2' })]);
    expect(check(mixed, 'name booking parts')).toMatchObject({ ok: true });
  });

  test('they are compared when the booking or the fulfilment\'s own booking is not known', () => {
    expect(check(checksOf([fulfilment({ bookingParts: [{ id: 'p9' }] })], { bookingId: undefined }), 'name booking parts').ok).toBe(false);
    expect(check(checksOf([fulfilment({ bookingRef: undefined, bookingParts: [{ id: 'p9' }] })]), 'name booking parts').ok).toBe(false);
  });
});

describe('what OSDM leaves open is a WARNING line that says what it rests on', () => {
  test('a fulfilment of another booking', () => {
    expect(warnings(checksOf([fulfilment({ bookingRef: 'B2' })]))).toEqual([
      'Refund offer[0]: fulfilment[0] (F1) is of booking B2, not of this booking (B1). OSDM describes bookingRef as "the id of the booking '
      + 'the fulfillment is part of" and does not say that an offer lists fulfilments of its own booking only: a warning, for a person to read. '
      + 'Their booking parts are not compared.',
    ]);
  });

  test('not said when the booking is not known, or the fulfilment names none', () => {
    expect(warnings(checksOf([fulfilment({ bookingRef: 'B2' })], { bookingId: undefined }))).toEqual([]);
    expect(warnings(checksOf([fulfilment({ bookingRef: 'B2' })], { bookingId: '' }))).toEqual([]);
    expect(warnings(checksOf([fulfilment({ bookingRef: undefined })]))).toEqual([]);
  });

  test('a status of OSDM\'s list that the step does not expect', () => {
    expect(warnings(checksOf([fulfilment({ status: 'CANCELLED' })]))).toEqual([
      'Refund offer[0]: fulfilment[0] (F1) has status CANCELLED, where OSCAR expects CONFIRMED or FULFILLED at this step. '
      + 'OSDM states no status for the fulfilments an offer lists: a warning, for a person to read. '
      + 'The booking\'s own fulfilments are checked when the booking is read.',
    ]);
  });

  test('the step may expect one status, given alone', () => {
    expect(warnings(checksOf([fulfilment()], { expectedStatuses: 'REFUNDED' }))[0]).toContain('has status FULFILLED, where OSCAR expects REFUNDED at this step');
    expect(warnings(checksOf([fulfilment({ status: 'REFUNDED' })], { expectedStatuses: 'REFUNDED' }))).toEqual([]);
  });

  test.each([[undefined], [null], [[]], [''], [[7, null]]])('nothing is said of the status when the step expects none (%p)', (expectedStatuses) => {
    expect(warnings(checksOf([fulfilment({ status: 'CANCELLED' })], { expectedStatuses }))).toEqual([]);
  });

  test.each([[undefined], [[]], [null], ['p1'], [{}]])('a fulfilment that names no booking part (%p)', (bookingParts) => {
    expect(warnings(checksOf([fulfilment({ bookingParts })]))).toEqual([
      'Refund offer[0]: fulfilment[0] (F1): no booking part named. OSDM leaves bookingParts optional ("If the fulfillment is made based on '
      + 'booking parts these references must be provided"): a warning, for a person to read. '
      + 'The booking\'s own fulfilments are held to it when the booking is read.',
    ]);
  });

  test('not said of a fare sale, whose fulfilments may name none', () => {
    expect(warnings(checksOf([fulfilment({ bookingParts: undefined })], { fareSale: true }))).toEqual([]);
    // Only the exact value: a text is not the flag.
    expect(warnings(checksOf([fulfilment({ bookingParts: undefined })], { fareSale: 'true' }))).toHaveLength(1);
  });

  test('a createdOn that does not read as a date', () => {
    expect(warnings(checksOf([fulfilment({ createdOn: 'yesterday' })]))).toEqual([
      "Refund offer[0]: fulfilment[0] (F1) has createdOn 'yesterday', which does not read as a date and time. "
      + 'OSDM gives createdOn the format date-time: a warning here, as when the booking is read.',
    ]);
  });

  test('a createdOn after OSCAR\'s clock, past the tolerance only', () => {
    const at = (ms) => new Date(NOW + ms).toISOString();
    expect(warnings(checksOf([fulfilment({ createdOn: at(CLOCK_TOLERANCE_MS) })]))).toEqual([]);
    expect(warnings(checksOf([fulfilment({ createdOn: at(-1) })]))).toEqual([]);
    expect(warnings(checksOf([fulfilment({ createdOn: at(CLOCK_TOLERANCE_MS + 1) })]))).toEqual([
      `Refund offer[0]: fulfilment[0] (F1) has createdOn ${at(CLOCK_TOLERANCE_MS + 1)}, after now (the provider's clock as measured on its answers) by more than 120 s. `
      + 'OSDM states no rule, and the provider\'s clock is not OSCAR\'s: a warning, for a person to read.',
    ]);
  });

  test('without a clock given, the machine\'s own is read', () => {
    const soon = new Date(Date.now() + 60_000).toISOString();
    const late = new Date(Date.now() + CLOCK_TOLERANCE_MS + 3_600_000).toISOString();
    expect(warnings(checksOf([fulfilment({ createdOn: soon })], { nowMs: undefined }))).toEqual([]);
    expect(warnings(checksOf([fulfilment({ createdOn: late })], { nowMs: undefined }))).toHaveLength(1);
  });

  test.each([[20261212], [{}], [''], [['soon']], [null]])('a createdOn that is not text (%p) is the required members\' finding only', (createdOn) => {
    const checks = checksOf([fulfilment({ createdOn })]);
    expect(check(checks, 'carry what OSDM requires').ok).toBe(false);
    expect(warnings(checks)).toEqual([]);
  });

  test('one line per rule, naming every fulfilment it is about', () => {
    const lines = warnings(checksOf([
      fulfilment({ status: 'CANCELLED' }), fulfilment({ id: 'F2', status: 'EXPIRED', bookingParts: [] }), fulfilment({ id: 'F3', bookingParts: [] }),
    ]));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('fulfilment[0] (F1) has status CANCELLED; fulfilment[1] (F2) has status EXPIRED, where OSCAR expects');
    expect(lines[1]).toContain('fulfilment[1] (F2); fulfilment[2] (F3): no booking part named.');
  });

  test('a long value of the answer is cut in a line', () => {
    const [line] = warnings(checksOf([fulfilment({ id: 'I'.repeat(100), bookingRef: 'R'.repeat(100) })]));
    expect(line).toContain(`fulfilment[0] (${'I'.repeat(60)}…) is of booking ${'R'.repeat(60)}…,`);
  });

  test('a value of sixty characters is quoted whole', () => {
    const [line] = warnings(checksOf([fulfilment({ id: 'I'.repeat(60), bookingRef: 'R'.repeat(60) })]));
    expect(line).toContain(`fulfilment[0] (${'I'.repeat(60)}) is of booking ${'R'.repeat(60)},`);
  });
});

describe('the look does not grow faster than the answer', () => {
  const timeOf = (count) => {
    const many = Array.from({ length: count }, (_unused, i) => fulfilment({ id: `F${i}`, status: 'USED', bookingRef: 'B2', bookingParts: [{ id: `x${i}` }] }));
    const start = process.hrtime.bigint();
    const checks = checksOf(many);
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    expect(check(checks, 'have a status').ok).toBe(false);
    return ms;
  };

  test('twenty times the fulfilments take far less than four hundred times the time', () => {
    timeOf(2000);
    const small = Math.max(timeOf(2000), 0.5);
    expect(timeOf(40000)).toBeLessThan(small * 200);
  });
});

describe('the parts an offer brings', () => {
  test('are those of its five lists, by their text ids', () => {
    expect(look.partIdsOfOffer({
      admissionOfferParts: [{ id: 'a1' }, { id: 'a2' }], reservationOfferParts: [{ id: 'r1' }], ancillaryOfferParts: [{ id: 'c1' }],
      fees: [{ id: 'fee1' }], fares: [{ id: 'fare1' }], products: [{ id: 'not a part' }],
    })).toEqual(['a1', 'a2', 'r1', 'c1', 'fee1', 'fare1']);
  });

  test('a list that is not one, a part without id and no offer give nothing', () => {
    expect(look.partIdsOfOffer({ admissionOfferParts: 'a1', reservationOfferParts: [null, {}, { id: 7 }, { id: '' }] })).toEqual([]);
    expect(look.partIdsOfOffer(undefined)).toEqual([]);
    expect(look.partIdsOfOffer(null)).toEqual([]);
  });
});

// ─── What a run is told ─────────────────────────────────────────────────────

describe('what a run is told', () => {
  const lookAt = (fulfillments, expected = ['CONFIRMED', 'FULFILLED'], offerParts) => run(() => (offerParts === undefined
    ? look.checkOfferFulfillments('Refund offer[0]', fulfillments, expected)
    : look.checkOfferFulfillments('Refund offer[0]', fulfillments, expected, offerParts)));

  beforeEach(() => {
    envStore = { bookingId: 'B1', admissionReservationAncillaryBookingPartsIds: ['p1', 'p2'] };
  });

  test('three passed checks and no line above DEBUG for fulfilments in order', () => {
    const r = lookAt([fulfilment(), fulfilment({ id: 'F2', bookingParts: [{ id: 'p2' }] })]);
    expect(r.results).toEqual([
      { name: `Refund offer[0] ${REQUIRED}`, ok: true },
      { name: `Refund offer[0] ${STATUS}`, ok: true },
      { name: `Refund offer[0] ${PARTS}`, ok: true },
    ]);
    expect(r.logs).toEqual(['[DEBUG] Refund offer[0]: 2 fulfilment(s) looked at']);
  });

  test.each([[undefined], [null], [[]], ['F1'], [{ id: 'F1' }]])('an offer that lists none (%p) gets no check and no line', (fulfillments) => {
    const r = lookAt(fulfillments);
    expect(r.results).toEqual([]);
    expect(r.logs).toEqual([]);
  });

  test('a failed check carries what was seen and what it rests on', () => {
    const r = lookAt([fulfilment({ status: 'USED', bookingRef: undefined, bookingParts: [{ id: 'p9' }] })]);
    expect(r.results.map((x) => [x.name, x.ok])).toEqual([
      [`Refund offer[0] ${REQUIRED}`, false],
      [`Refund offer[0] ${STATUS}`, false],
      [`Refund offer[0] ${PARTS}`, false],
    ]);
    expect(r.results[0].message).toContain('fulfilment[0] (F1) has no bookingRef (missing, empty or not text). OSDM requires');
    expect(r.results[1].message).toContain("has status 'USED'. OSDM's FulfillmentStatus is a closed list");
    expect(r.results[2].message).toContain('names p9. OSDM: a fulfilment\'s bookingParts are');
  });

  test('a warning is one WARNING line, with its reason; the checks stay passed', () => {
    const r = lookAt([fulfilment({ status: 'CANCELLED', bookingRef: 'B2', bookingParts: [], createdOn: 'soon' })]);
    expect(r.results.map((x) => x.ok)).toEqual([true, true]);
    expect(linesAt(r, 'WARNING')).toEqual([
      expect.stringMatching(/^\[WARNING\] Refund offer\[0\]: fulfilment\[0\] \(F1\) is of booking B2, not of this booking \(B1\)\. OSDM describes/),
      expect.stringMatching(/^\[WARNING\] Refund offer\[0\]: fulfilment\[0\] \(F1\) has status CANCELLED, where OSCAR expects CONFIRMED or FULFILLED at this step\. OSDM states/),
      expect.stringMatching(/^\[WARNING\] Refund offer\[0\]: fulfilment\[0\] \(F1\): no booking part named\. OSDM leaves bookingParts optional/),
      expect.stringMatching(/^\[WARNING\] Refund offer\[0\]: fulfilment\[0\] \(F1\) has createdOn 'soon', which does not read as a date and time\. OSDM gives/),
    ]);
    for (const line of linesAt(r, 'WARNING')) expect(line).toMatch(/: a warning(, for a person to read| here, as when the booking is read)\./);
  });

  test('a createdOn after the machine\'s clock is a WARNING line, never a failed check', () => {
    const r = lookAt([fulfilment({ createdOn: new Date(Date.now() + 3_600_000).toISOString() })]);
    expect(r.results.every((x) => x.ok)).toBe(true);
    expect(linesAt(r, 'WARNING')).toEqual([expect.stringContaining("after now (the provider's clock as measured on its answers) by more than 120 s")]);
  });

  describe('the parts of the booking it compares with', () => {
    const partsCheck = (r) => r.results.find((x) => x.name.includes('name booking parts'));
    const naming = (...ids) => [fulfilment({ bookingParts: ids.map((id) => ({ id })) })];

    test('are those of the booking as it was read, from a list or from text', () => {
      expect(partsCheck(lookAt(naming('p2'))).ok).toBe(true);
      envStore.admissionReservationAncillaryBookingPartsIds = '["p7"]';
      expect(partsCheck(lookAt(naming('p7'))).ok).toBe(true);
      expect(partsCheck(lookAt(naming('p2'))).ok).toBe(false);
    });

    test('and those the booking\'s fulfilments named at the confirmation, a fee among them', () => {
      expect(partsCheck(lookAt(naming('fee1'))).ok).toBe(false);
      envStore.__confirmedFulfillments = JSON.stringify([{ id: 'F1', status: 'FULFILLED', bookingParts: [{ id: 'p1' }, { id: 'fee1' }] }, { id: 'F2' }, null]);
      expect(partsCheck(lookAt(naming('fee1', 'p2'))).ok).toBe(true);
      envStore.__confirmedFulfillments = [{ id: 'F1', bookingParts: [{ id: 'fee2' }] }];
      expect(partsCheck(lookAt(naming('fee2'))).ok).toBe(true);
    });

    test('and those the offer itself brings', () => {
      expect(partsCheck(lookAt(naming('n1'))).ok).toBe(false);
      expect(partsCheck(lookAt(naming('n1', 'p1'), ['FULFILLED'], ['n1'])).ok).toBe(true);
      expect(partsCheck(lookAt(naming('n1'), ['FULFILLED'], 'n1')).ok).toBe(false);
    });

    test.each([[undefined], [''], ['not json'], ['{}'], [[]]])('with no part known (%p) nothing is compared, and a DEBUG line says so', (kept) => {
      envStore.admissionReservationAncillaryBookingPartsIds = kept;
      envStore.__confirmedFulfillments = 'not json';
      const r = lookAt(naming('p9'));
      expect(partsCheck(r)).toBeUndefined();
      expect(r.logs).toContain('[DEBUG] Refund offer[0]: no part of the booking is known at this step, so the parts its fulfilments name are not compared');
      expect(linesAt(r, 'WARNING')).toEqual([]);
    });
  });

  test('the booking is the run\'s: another one in the fulfilment is said, none known says nothing', () => {
    expect(linesAt(lookAt([fulfilment({ bookingRef: 'B2' })]), 'WARNING')).toHaveLength(1);
    delete envStore.bookingId;
    expect(linesAt(lookAt([fulfilment({ bookingRef: 'B2' })]), 'WARNING')).toEqual([]);
  });

  test('a fare sale is read from the run: its fulfilments may name no part', () => {
    expect(linesAt(lookAt([fulfilment({ bookingParts: undefined })]), 'WARNING')).toHaveLength(1);
    envStore.__fareSale = 'true';
    expect(linesAt(lookAt([fulfilment({ bookingParts: undefined })]), 'WARNING')).toEqual([]);
    envStore.__fareSale = 'false';
    expect(linesAt(lookAt([fulfilment({ bookingParts: undefined })]), 'WARNING')).toHaveLength(1);
  });

  test('nothing of the run is written: the fulfilment ids the next request names stay', () => {
    envStore.fulfillmentIds = ['KEPT'];
    const r = lookAt([fulfilment({ id: 'OTHER' }), fulfilment({ id: 'F2', status: 'USED', bookingParts: [{ id: 'p9' }] })]);
    expect(r.writes).toEqual([]);
    expect(envStore.fulfillmentIds).toEqual(['KEPT']);
  });

  test('the logger is the module\'s own, whatever the global object holds', () => {
    const before = global.validationLogger;
    global.validationLogger = () => { throw new Error('read from the global object'); };
    try {
      const r = lookAt([fulfilment({ status: 'CANCELLED' })]);
      expect(linesAt(r, 'WARNING')).toHaveLength(1);
    } finally {
      global.validationLogger = before;
    }
  });
});

// ─── The two places that ask for it ─────────────────────────────────────────

describe('a refund offer\'s fulfilments are looked at by refunds.js', () => {
  const money = (amount) => ({ currency: 'EUR', amount, scale: 2 });
  const refundOffer = (fulfillments, extra = {}) => ({
    id: 'RO1', status: 'PROPOSED', createdOn: new Date(Date.now() - 5000).toISOString(),
    validFrom: new Date(Date.now() - 1000).toISOString(), validUntil: new Date(Date.now() + 15 * 60_000).toISOString(),
    refundableAmount: money(14000), refundFee: money(0), fulfillments, ...extra,
  });
  const ofTheLook = (r) => r.results.filter((x) => x.name.includes('fulfilments '));

  beforeEach(() => {
    envStore = { bookingId: 'B1', admissionReservationAncillaryBookingPartsIds: ['p1'] };
  });

  test('once per offer, named by the offer, with the status the step expects', () => {
    const calls = [];
    const spy = jest.spyOn(look, 'checkOfferFulfillments').mockImplementation((...args) => { calls.push(args); });
    const given = refundOffer([fulfilment()]);
    try {
      run(() => refunds.validateRefundOfferResponse(given, 4, 'PROPOSED', ['CONFIRMED', 'FULFILLED']));
    } finally {
      spy.mockRestore();
    }
    expect(calls).toEqual([['Refund offer[4]', given.fulfillments, ['CONFIRMED', 'FULFILLED']]]);
  });

  test('with nothing of that name on the global object, the three checks are made and pass', () => {
    const before = Object.getOwnPropertyDescriptor(global, 'validateFulfillments');
    delete global.validateFulfillments;
    let r;
    try {
      r = run(() => refunds.validateRefundOfferResponse(refundOffer([fulfilment()]), 0, 'PROPOSED', ['CONFIRMED', 'FULFILLED']));
    } finally {
      if (before) Object.defineProperty(global, 'validateFulfillments', before);
    }
    expect(ofTheLook(r)).toEqual([
      { name: `Refund offer[0] ${REQUIRED}`, ok: true },
      { name: `Refund offer[0] ${STATUS}`, ok: true },
      { name: `Refund offer[0] ${PARTS}`, ok: true },
    ]);
  });

  test('and the function of that name on the global object is not called', () => {
    const before = Object.getOwnPropertyDescriptor(global, 'validateFulfillments');
    global.validateFulfillments = () => { throw new Error('read from the global object'); };
    try {
      const r = run(() => refunds.validateRefundOfferResponse(refundOffer([fulfilment()]), 0, 'PROPOSED', 'FULFILLED'));
      expect(ofTheLook(r)).toHaveLength(3);
    } finally {
      if (before) Object.defineProperty(global, 'validateFulfillments', before); else delete global.validateFulfillments;
    }
  });

  test('a fulfilment lacking a required member fails its check; one in another status is a WARNING', () => {
    const lacking = run(() => refunds.validateRefundOfferResponse(refundOffer([fulfilment({ bookingRef: undefined })]), 0, 'PROPOSED', ['FULFILLED']));
    expect(ofTheLook(lacking)[0]).toMatchObject({ ok: false });
    const other = run(() => refunds.validateRefundOfferResponse(refundOffer([fulfilment({ status: 'CANCELLED' })]), 0, 'CONFIRMED', ['REFUNDED']));
    expect(ofTheLook(other).every((x) => x.ok)).toBe(true);
    expect(linesAt(other, 'WARNING').filter((line) => line.includes('where OSCAR expects REFUNDED at this step'))).toHaveLength(1);
  });

  test('every offer of an answer is looked at, and the ids the next request names are left alone', () => {
    envStore.fulfillmentIds = ['KEPT'];
    const answer = { refundOffers: [refundOffer([fulfilment()]), refundOffer([fulfilment({ id: 'F2' })], { id: 'RO2' })] };
    const r = run(() => refunds.postPatchRefundOfferResponse(answer, ['PROPOSED'], ['CONFIRMED', 'FULFILLED']));
    expect(ofTheLook(r).map((x) => x.name)).toEqual([
      `Refund offer[0] ${REQUIRED}`, `Refund offer[0] ${STATUS}`, `Refund offer[0] ${PARTS}`,
      `Refund offer[1] ${REQUIRED}`, `Refund offer[1] ${STATUS}`, `Refund offer[1] ${PARTS}`,
    ]);
    expect(envStore.fulfillmentIds).toEqual(['KEPT']);
  });

  test('an offer that lists no fulfilment is the offer\'s own check, not this look\'s', () => {
    const r = run(() => refunds.validateRefundOfferResponse(refundOffer([]), 0, 'PROPOSED', ['FULFILLED']));
    expect(ofTheLook(r)).toEqual([]);
    expect(r.results.find((x) => x.name.includes('fulfillments is a non-empty array'))).toMatchObject({ ok: false });
  });
});

describe('an exchange offer\'s fulfilments are looked at by exchanges.js', () => {
  const price = (amount) => ({ amount, currency: 'EUR', scale: 2 });
  const exchangeOffer = (extra = {}) => ({
    offerId: 'X1', createdOn: '2026-01-01T10:00:00Z', preBookableUntil: '2099-01-01T10:00:00Z',
    passengerRefs: ['P1'], fulfillments: [fulfilment()], admissionOfferParts: [{ id: 'a1' }],
    exchangeFee: price(0), exchangePrice: price(100), ...extra,
  });
  const ofTheLook = (r) => r.results.filter((x) => x.name.includes('fulfilments '));

  beforeEach(() => {
    envStore = { bookingId: 'B1', admissionReservationAncillaryBookingPartsIds: ['p1'] };
  });

  test('where the offers are asked (step 10), every offer', () => {
    const answer = { exchangeOffers: [exchangeOffer(), exchangeOffer({ offerId: 'X2' })] };
    const r = run(() => exchanges.postPatchExchangeOffersResponse(answer, ['CONFIRMED', 'FULFILLED']));
    expect(ofTheLook(r).map((x) => [x.name, x.ok])).toEqual([
      [`Exchange offer[0] ${REQUIRED}`, true], [`Exchange offer[0] ${STATUS}`, true], [`Exchange offer[0] ${PARTS}`, true],
      [`Exchange offer[1] ${REQUIRED}`, true], [`Exchange offer[1] ${STATUS}`, true], [`Exchange offer[1] ${PARTS}`, true],
    ]);
  });

  test('and where the operation is read (steps 11 and 12)', () => {
    const answer = { exchangeOperation: { id: 'OP1', status: 'PREBOOKED', exchangeOffers: [exchangeOffer({ fulfillments: [fulfilment({ status: 'USED' })] })] } };
    const r = run(() => exchanges.postPatchExchangeOperationsResponse(answer, ['PREBOOKED'], ['CONFIRMED', 'FULFILLED']));
    expect(ofTheLook(r).map((x) => [x.name, x.ok])).toEqual([
      [`Exchange offer[0] ${REQUIRED}`, true], [`Exchange offer[0] ${STATUS}`, false], [`Exchange offer[0] ${PARTS}`, true],
    ]);
  });

  test('a part the exchange offer brings is a part its fulfilments may name; any other is not', () => {
    const own = run(() => exchanges.validateExchangeOfferResponse(
      exchangeOffer({ fulfillments: [fulfilment({ bookingParts: [{ id: 'p1' }, { id: 'a1' }] })] }), 0, ['FULFILLED']));
    expect(ofTheLook(own)[2]).toMatchObject({ ok: true });
    const unknown = run(() => exchanges.validateExchangeOfferResponse(
      exchangeOffer({ fulfillments: [fulfilment({ bookingParts: [{ id: 'z9' }] })] }), 0, ['FULFILLED']));
    expect(ofTheLook(unknown)[2]).toMatchObject({ ok: false });
  });
});
