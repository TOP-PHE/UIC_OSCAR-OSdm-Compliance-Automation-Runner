// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * bruno-provider-clock.test.js — #1626: the provider's clock, measured on
 * its answers (Bruno_Collection/library-bruno/providerClock.js), and the
 * "at or before now" checks that read it.
 */

const path = require('node:path');

const LIB = path.resolve(__dirname, '../../../Bruno_Collection/library-bruno');

let envStore = {};
const mockLogCalls = [];
jest.mock('../../../Bruno_Collection/library-bruno/displays.js', () => ({
  validationLogger: (msg) => { mockLogCalls.push(String(msg)); },
}));

global.bru = {
  getEnvVar: (k) => (Object.hasOwn(envStore, k) ? envStore[k] : undefined),
  setEnvVar: (k, v) => { envStore[k] = v; },
};

const Clock = require(path.join(LIB, 'providerClock.js'));
const { CLOCK_TOLERANCE_MS } = require(path.join(LIB, 'clockTolerance.js'));

beforeEach(() => {
  envStore = {};
  mockLogCalls.length = 0;
});

const NOW = Date.parse('2026-12-18T10:00:00.400Z');
const httpDate = (ms) => new Date(ms).toUTCString();
function answer({ status = 200, date, body = {}, headers } = {}) {
  return {
    getStatus: () => status,
    getHeaders: () => headers || (date === undefined ? {} : { Date: date }),
    getBody: () => body,
  };
}
const request = (name, method = 'GET') => ({ getName: () => name, getMethod: () => method });

describe('readings', () => {
  test('a header by any case of its name', () => {
    expect(Clock.headerOf({ DATE: 'x' }, 'date')).toBe('x');
    expect(Clock.headerOf({ date: ['y', 'z'] }, 'date')).toBe('y');
    expect(Clock.headerOf(null, 'date')).toBe('');
  });

  test('the offset of a written time against the run\'s clock', () => {
    expect(Clock.offsetOf(httpDate(NOW - 92000), NOW)).toBe(-92400);
    expect(Clock.offsetOf('not a date', NOW)).toBeNull();
    expect(Clock.offsetOf('', NOW)).toBeNull();
    expect(Clock.offsetOf(undefined, NOW)).toBeNull();
  });

  test('the newest createdOn among what a POST answer made', () => {
    const body = {
      booking: { createdOn: '2026-12-18T09:00:00Z' },
      fulfillments: [{ createdOn: '2026-12-18T09:58:00Z' }, { createdOn: 'nonsense' }],
      offers: [{ createdOn: '2026-12-18T09:59:00Z' }],
    };
    expect(Clock.newestCreatedOn(body)).toBe(Date.parse('2026-12-18T09:59:00Z'));
    expect(Clock.newestCreatedOn({ trips: [{ createdOn: '2026-12-18T09:59:00Z' }] })).toBeNull();
    expect(Clock.newestCreatedOn([])).toBeNull();
    expect(Clock.newestCreatedOn(null)).toBeNull();
  });

  test('the words of an offset', () => {
    expect(Clock.offsetWords(-92400)).toBe('1 min 32 s behind');
    expect(Clock.offsetWords(90000)).toBe('1 min 30 s ahead of');
    expect(Clock.offsetWords(120000)).toBe('2 min ahead of');
    expect(Clock.offsetWords(-15000)).toBe('15 s behind');
    expect(Clock.offsetWords(-400)).toBe('in step with');
    // A Date header is in whole seconds and written before the answer travels.
    expect(Clock.offsetWords(-1999)).toBe('in step with');
    expect(Clock.offsetWords(2000)).toBe('2 s ahead of');
  });

  test('the smaller of the two readings is used: the side of waiting longer', () => {
    expect(Clock.chosenOffset(-90000, -95000)).toEqual({ offsetMs: -95000, from: 'createdOn' });
    expect(Clock.chosenOffset(-90000, -85000)).toEqual({ offsetMs: -90000, from: 'Date header' });
    expect(Clock.chosenOffset(null, 3000)).toEqual({ offsetMs: 3000, from: 'createdOn' });
    expect(Clock.chosenOffset(undefined, undefined)).toEqual({ offsetMs: null, from: '' });
  });
});

describe('what the run is told', () => {
  test('within the tolerance: an INFO line', () => {
    expect(Clock.clockLine(-92000, '01. POST Get Offer', true)).toBe("[INFO] 🕒 Provider's clock: 1 min 32 s behind OSCAR's clock (Date header of 01. POST Get Offer).");
    expect(Clock.clockLine(-92000, '01. POST Get Offer', false)).toBe("[INFO] 🕒 Provider's clock: 1 min 32 s behind the run's clock (Date header of 01. POST Get Offer).");
  });

  test('beyond it on OSCAR, whose clock is kept by NTP: a WARNING against the provider', () => {
    const line = Clock.clockLine(-(CLOCK_TOLERANCE_MS + 5000), 'x', true);
    expect(line).toMatch(/^\[WARNING\] 🕒 Provider's clock: 2 min 5 s behind OSCAR's clock, which is kept by NTP/);
  });

  test('beyond it in a standalone run: said only, the PC\'s clock may be the one off', () => {
    const line = Clock.clockLine(CLOCK_TOLERANCE_MS + 5000, 'x', false);
    expect(line).toMatch(/^\[INFO\] .*2 min 5 s ahead of the run's clock .*The run's own clock may be the one off\.$/);
  });
});

describe('an answer\'s clock, in the run', () => {
  test('the Date header is kept, with the request it came from, and told once', () => {
    Clock.noteAnswerClock(answer({ date: httpDate(NOW - 92000) }), request('01. POST Get Offer', 'POST'), NOW);
    expect(envStore.__providerClockOffsetMs).toBe('-92400');
    expect(envStore.__providerClockSource).toBe('01. POST Get Offer');
    Clock.noteAnswerClock(answer({ date: httpDate(NOW - 90000) }), request('03. PATCH Passenger'), NOW);
    expect(mockLogCalls).toEqual(["[INFO] 🕒 Provider's clock: 1 min 32 s behind the run's clock (Date header of 01. POST Get Offer)."]);
  });

  test('told again when it moves by more than 5 s', () => {
    Clock.noteAnswerClock(answer({ date: httpDate(NOW - 92000) }), request('a'), NOW);
    Clock.noteAnswerClock(answer({ date: httpDate(NOW - 98000) }), request('b'), NOW);
    expect(mockLogCalls).toHaveLength(2);
  });

  test('on OSCAR beyond the tolerance, a WARNING', () => {
    envStore.__runId = 'r1';
    Clock.noteAnswerClock(answer({ date: httpDate(NOW - 200000) }), request('a'), NOW);
    expect(mockLogCalls[0]).toMatch(/^\[WARNING\]/);
  });

  test('the createdOn of a 2xx answer to a POST only', () => {
    const body = { booking: { createdOn: new Date(NOW - 95000).toISOString() } };
    Clock.noteAnswerClock(answer({ body }), request('02. POST Create Booking', 'POST'), NOW);
    expect(envStore.__providerCreatedOnOffsetMs).toBe('-95000');
    envStore = {};
    Clock.noteAnswerClock(answer({ body }), request('07. GET Booking', 'GET'), NOW);
    Clock.noteAnswerClock(answer({ status: 400, body }), request('02. POST Create Booking', 'POST'), NOW);
    expect(envStore.__providerCreatedOnOffsetMs).toBeUndefined();
  });

  test('no Date header, no createdOn: nothing kept, nothing said', () => {
    Clock.noteAnswerClock(answer(), request('a', 'POST'), NOW);
    expect(envStore).toEqual({});
    expect(mockLogCalls).toEqual([]);
  });

  test('an answer to a request a script sends', () => {
    Clock.noteScriptAnswerClock({ status: 200, headers: { date: httpDate(NOW + 30000) } }, 'https://x/trips-collection?y=1', NOW);
    expect(envStore.__providerClockOffsetMs).toBe('29600');
    expect(envStore.__providerClockSource).toBe('script request https://x/trips-collection');
  });

  test('never throws', () => {
    expect(() => Clock.noteAnswerClock({ getHeaders: () => { throw new Error('x'); } }, null, NOW)).not.toThrow();
    expect(() => Clock.noteScriptAnswerClock({ get headers() { throw new Error('x'); } }, 'x', NOW)).not.toThrow();
    expect(() => Clock.noteAnswerClock(null, null, NOW)).not.toThrow();
  });

  test('"now" on the provider\'s clock: the run\'s clock plus the smaller offset', () => {
    expect(Clock.providerNowMs(NOW)).toBe(NOW);
    envStore.__providerClockOffsetMs = '-90000';
    envStore.__providerCreatedOnOffsetMs = '-95000';
    expect(Clock.providerNowMs(NOW)).toBe(NOW - 95000);
    expect(Clock.measuredOffset()).toMatchObject({ offsetMs: -95000, from: 'createdOn' });
  });
});

describe('every answer\'s clock is read', () => {
  test('by the answer look of each request, and of each script answer', () => {
    const answerThreats = require('node:fs').readFileSync(path.join(LIB, 'answerThreats.js'), 'utf8');
    expect(answerThreats).toContain("require('./providerClock.js').noteAnswerClock(res, req);");
    expect(answerThreats).toContain("require('./providerClock.js').noteScriptAnswerClock(r, label);");
  });

  test('the "at or before now" checks read the provider\'s now', () => {
    const fs = require('node:fs');
    const read = (f) => fs.readFileSync(path.join(LIB, f), 'utf8');
    expect(read('bookings.js')).toContain('to.be.at.most(providerNowMs() + CLOCK_TOLERANCE_MS)');
    expect(read('refunds.js')).toContain('const currentDate = new Date(providerNowMs());');
    expect(read('offerFulfillments.js')).toContain('nowMs: providerNowMs(),');
  });
});
