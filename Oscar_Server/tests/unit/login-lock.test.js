// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * login-lock.test.js — the rules of the sign-in's lock per address (#1421),
 * utils/loginLock.js: counting, the lock, its series and the attempts in
 * flight. The sign-in itself is integration/login-lock.test.js.
 */

const L = require('../../src/utils/loginLock');

const T0 = 1_800_000_000;   // a time, in seconds

/** `n` wrong passwords one second apart from `state` at `now`: the last finish's answer. */
function wrong(state, now, n) {
  let result = { state, lockedNow: 0 };
  for (let i = 0; i < n; i++) {
    const started = L.begin(result.state, now + i);
    expect(started.refused).toBe(0);
    result = L.finish(started.state, now + i, false);
  }
  return result;
}

/** Wrong passwords one second apart from `state` at `now` until one locks: that finish's answer, and how many it took. */
function untilLocked(state, now) {
  let result = { state, lockedNow: 0 };
  let typed = 0;
  while (!result.lockedNow) {
    result = L.finish(L.begin(result.state, now + typed).state, now + typed, false);
    typed += 1;
  }
  return { ...result, typed };
}

/** Nine wrong passwords every 16 minutes from `state` at `now`, until `stop(result)`: every finish's answer, with its time. */
function nineAQuarter(state, now, stop, limit = 5000) {
  const answers = [];
  let current = state;
  for (let round = 0; answers.length < limit; round++) {
    for (let i = 0; i < 9; i++) {
      const at = now + round * 16 * 60 + i;
      const started = L.begin(current, at);
      if (started.refused) continue;   // locked: nothing is typed
      const result = L.finish(started.state, at, false);
      current = result.state;
      answers.push({ ...result, at });
      if (stop(result) || answers.length >= limit) return answers;
    }
  }
  return answers;
}

describe('counting wrong passwords', () => {
  test('the tenth wrong password of 15 minutes locks the address for 15 minutes', () => {
    const nine = wrong(L.emptyState(), T0, 9);
    expect(nine.lockedNow).toBe(0);
    expect(nine.state.failures).toBe(9);
    const ten = wrong(nine.state, T0 + 9, 1);
    expect(ten.lockedNow).toBe(15 * 60);
    expect(ten.state).toEqual({
      failures: 0, failuresSince: 0, lockedUntil: T0 + 9 + 900, lockLevel: 1,
      slowFailures: 10, slowLast: T0 + 9, slowToldAt: 0,   // the series goes on through the lock
    });
  });

  test('while locked every attempt is refused, with the seconds left, and nothing is counted', () => {
    const { state } = wrong(L.emptyState(), T0, 10);
    const at = T0 + 9 + 100;
    expect(L.begin(state, at)).toEqual({ refused: 800, state });
    expect(L.lockedFor(state, at)).toBe(800);
    expect(L.begin(state, T0 + 9 + 900).refused).toBe(0);   // the lock has ended
  });

  test('wrong passwords spread over more than 15 minutes do not add up', () => {
    const nine = wrong(L.emptyState(), T0, 9);
    const later = wrong(nine.state, T0 + 15 * 60 + 1, 1);
    expect(later.lockedNow).toBe(0);
    expect(later.state.failures).toBe(1);
  });

  test('a right password clears the count', () => {
    const nine = wrong(L.emptyState(), T0, 9);
    const started = L.begin(nine.state, T0 + 20);
    const right = L.finish(started.state, T0 + 20, true);
    expect(right).toEqual({ lockedNow: 0, toldNow: false, state: L.emptyState() });
    expect(wrong(right.state, T0 + 21, 9).lockedNow).toBe(0);
  });

  test('attempts in flight together never pass the limit', () => {
    let state = L.emptyState();
    for (let i = 0; i < 10; i++) {
      const started = L.begin(state, T0);
      expect(started.refused).toBe(0);
      state = started.state;
    }
    const eleventh = L.begin(state, T0 + 5);
    expect(eleventh.refused).toBe(15 * 60 - 5);
    expect(eleventh.state).toBe(state);
    // Their passwords prove wrong one after the other: the tenth locks.
    const locks = [];
    for (let i = 0; i < 10; i++) {
      const done = L.finish(state, T0 + 6, false);
      locks.push(done.lockedNow);
      state = done.state;
    }
    expect(locks.filter(Boolean)).toEqual([900]);
  });
});

describe('a series of locks doubles', () => {
  test('15, 30, 60 minutes… when each lock comes within 24 hours of the last one\'s end', () => {
    let state = L.emptyState();
    let now = T0;
    const lengths = [];
    for (let i = 0; i < 9; i++) {
      const result = untilLocked(state, now);
      lengths.push(result.lockedNow);
      state = result.state;
      now = state.lockedUntil + 60;   // a minute after the lock ends
    }
    expect(lengths.map(s => s / 60)).toEqual([15, 30, 60, 120, 240, 480, 960, 1440, 1440]);
  });

  test('a lock more than 24 hours after the last one ended starts a new series', () => {
    const first = wrong(L.emptyState(), T0, 10);
    const second = wrong(first.state, first.state.lockedUntil + 60, 10);
    expect(second.lockedNow).toBe(1800);
    const fresh = wrong(second.state, second.state.lockedUntil + 24 * 3600, 10);
    expect(fresh.lockedNow).toBe(900);
    expect(fresh.state.lockLevel).toBe(1);
  });

  test('a right password between locks does not end the series', () => {
    const first = wrong(L.emptyState(), T0, 10);
    const now = first.state.lockedUntil + 10;
    const right = L.finish(L.begin(first.state, now).state, now, true);
    expect(wrong(right.state, now + 1, 10).lockedNow).toBe(1800);
  });

  test('the length is never more than 24 hours, however long the series', () => {
    expect(L.lockSecondsFor(0)).toBe(900);
    expect(L.lockSecondsFor(1)).toBe(900);
    expect(L.lockSecondsFor(8)).toBe(24 * 3600);
    expect(L.lockSecondsFor(1e6)).toBe(24 * 3600);
  });
});

describe('wrong passwords typed a few at a time', () => {
  const HOUR = 3600;
  const DAY = 24 * HOUR;

  test('the numbers are the maintainer\'s: told at the 20th, locked when it goes on 3 hours, over after 30 days without one where its owner was not told', () => {
    expect([L.SLOW_FAILURES, L.SLOW_LOCK_AFTER_SECONDS, L.SLOW_IDLE_SECONDS]).toEqual([20, 3 * HOUR, 30 * DAY]);
  });

  test('nine every quarter of an hour never lock by the window, and the 20th tells the owner, once', () => {
    const answers = nineAQuarter(L.emptyState(), T0, () => false, 40);
    expect(answers.slice(0, 40).map(a => a.toldNow).indexOf(true)).toBe(19);
    expect(answers.filter(a => a.toldNow)).toHaveLength(1);
    expect(answers.every(a => a.lockedNow === 0)).toBe(true);
    expect(answers[19].state.slowToldAt).toBe(answers[19].at);
    expect(answers[18].state.slowToldAt).toBe(0);
  });

  test('a wrong password 3 hours after the owner was told locks the count, and not one before', () => {
    const answers = nineAQuarter(L.emptyState(), T0, r => r.lockedNow > 0);
    const told = answers.find(a => a.toldNow).at;
    const lock = answers.at(-1);
    expect(lock.lockedNow).toBe(15 * 60);
    expect(lock.at - told).toBeGreaterThanOrEqual(3 * HOUR);
    expect(answers.at(-2).at - told).toBeLessThan(3 * HOUR);
    // Exactly at the three hours, from the state the owner was told in.
    const state = answers.find(a => a.toldNow).state;
    const justBefore = L.finish(L.begin(state, told + 3 * HOUR - 1).state, told + 3 * HOUR - 1, false);
    const onTime = L.finish(L.begin(state, told + 3 * HOUR).state, told + 3 * HOUR, false);
    expect([justBefore.lockedNow, onTime.lockedNow]).toEqual([0, 900]);
  });

  test('once it locks, each wrong password after a lock locks again, twice as long: one a lock', () => {
    let { state } = nineAQuarter(L.emptyState(), T0, r => r.lockedNow > 0).at(-1);
    const lengths = [15];
    for (let i = 0; i < 8; i++) {
      const next = untilLocked(state, state.lockedUntil + 60);
      expect(next.typed).toBe(1);
      lengths.push(next.lockedNow / 60);
      state = next.state;
    }
    expect(lengths).toEqual([15, 30, 60, 120, 240, 480, 960, 1440, 1440]);
  });

  test('a right password ends the series: the count starts again and the owner was never told', () => {
    const nineteen = nineAQuarter(L.emptyState(), T0, () => false, 19).at(-1);
    expect(nineteen.state.slowFailures).toBe(19);
    const now = nineteen.at + 60;
    const right = L.finish(L.begin(nineteen.state, now).state, now, true);
    expect(right.state).toEqual(L.emptyState());
    const after = nineAQuarter(right.state, now + 1, () => false, 19);
    expect(after.some(a => a.toldNow)).toBe(false);
    expect(after.at(-1).state.slowFailures).toBe(19);
  });

  test('a right password after the owner was told ends it too: a wrong one 3 hours later locks nothing', () => {
    const told = nineAQuarter(L.emptyState(), T0, r => r.toldNow).at(-1);
    const now = told.at + 60;
    const right = L.finish(L.begin(told.state, now).state, now, true);
    const later = told.at + 3 * HOUR + 5;
    const wrongLater = L.finish(L.begin(right.state, later).state, later, false);
    expect(wrongLater).toMatchObject({ lockedNow: 0, toldNow: false });
    expect(wrongLater.state).toMatchObject({ slowFailures: 1, slowToldAt: 0 });
  });

  test('30 days without a wrong password end a series its owner was not told of, and not a second less', () => {
    const nineteen = nineAQuarter(L.emptyState(), T0, () => false, 19).at(-1);
    const within = nineteen.at + 30 * DAY - 1;
    expect(L.finish(L.begin(nineteen.state, within).state, within, false)).toMatchObject({ toldNow: true, state: { slowFailures: 20 } });
    const past = nineteen.at + 30 * DAY;
    expect(L.finish(L.begin(nineteen.state, past).state, past, false)).toMatchObject({ toldNow: false, state: { slowFailures: 1, slowToldAt: 0 } });
  });

  test('the 30 days count from the end of the series\' last lock', () => {
    // The tenth of its window: locked, and its owner not told.
    const { state } = wrong(L.emptyState(), T0, 10);
    expect(state).toMatchObject({ slowFailures: 10, slowToldAt: 0 });
    const within = state.lockedUntil + 30 * DAY - 1;
    expect(L.finish(L.begin(state, within).state, within, false).state.slowFailures).toBe(11);
    const past = state.lockedUntil + 30 * DAY;
    expect(L.finish(L.begin(state, past).state, past, false).state.slowFailures).toBe(1);
  });

  test('a series its owner was told of does not end by time: a wrong password a year later is paused', () => {
    const told = nineAQuarter(L.emptyState(), T0, r => r.toldNow).at(-1);
    const later = told.at + 365 * DAY;
    const next = L.finish(L.begin(told.state, later).state, later, false);
    expect(next).toMatchObject({ lockedNow: 900, toldNow: false });
    expect(next.state).toMatchObject({ slowFailures: 21, slowToldAt: told.at });
    // And after that pause, however long after: one wrong password a pause.
    const again = next.state.lockedUntil + 400 * DAY;
    expect(L.finish(L.begin(next.state, again).state, again, false)).toMatchObject({ lockedNow: 900, toldNow: false, state: { slowToldAt: told.at } });
  });

  test('a right password ends it, however long after: the next wrong one is the first of a series', () => {
    const told = nineAQuarter(L.emptyState(), T0, r => r.toldNow).at(-1);
    const later = told.at + 365 * DAY;
    const right = L.finish(L.begin(told.state, later).state, later, true);
    expect(right).toMatchObject({ lockedNow: 0, toldNow: false });
    expect(right.state).toEqual(L.emptyState());
    const wrongAfter = L.finish(L.begin(right.state, later + 60).state, later + 60, false);
    expect(wrongAfter).toMatchObject({ lockedNow: 0, toldNow: false, state: { slowFailures: 1, slowToldAt: 0 } });
  });

  test('a series told of goes on after its pauses: 24 hours after one ended, a wrong password is paused from 15 minutes again', () => {
    const answers = nineAQuarter(L.emptyState(), T0, r => r.lockedNow > 0);
    const told = answers.find(a => a.toldNow).at;
    const { state } = answers.at(-1);
    const within = state.lockedUntil + 24 * HOUR - 1;
    expect(L.finish(L.begin(state, within).state, within, false).lockedNow).toBe(1800);
    const past = state.lockedUntil + 24 * HOUR;
    expect(L.finish(L.begin(state, past).state, past, false)).toMatchObject({ lockedNow: 900, toldNow: false, state: { slowToldAt: told } });
  });

  // Rounds of `n` wrong passwords, nine to 16 minutes, each round starting
  // `silence` after the last one of the round before, for as long as a round
  // starts within `days` days. Each is begun and, unless refused, compared.
  function rounds(n, silence, days) {
    let state = L.emptyState();
    const seen = { rounds: 0, typed: 0, compared: 0, told: 0, pauses: 0, toldInRound: null };
    for (let start = T0; start < T0 + days * DAY; seen.rounds += 1) {
      let last = start;
      for (let i = 0; i < n; i++) {
        last = start + Math.floor(i / 9) * 16 * 60 + (i % 9);
        seen.typed += 1;
        const started = L.begin(state, last);
        if (started.refused) continue;
        seen.compared += 1;
        const done = L.finish(started.state, last, false);
        state = done.state;
        if (done.toldNow) { seen.told += 1; seen.toldInRound ??= seen.rounds; }
        if (done.lockedNow) seen.pauses += 1;
      }
      start = last + silence;
    }
    return seen;
  }

  test('thirty days of nineteen wrong passwords and a day without one: the owner is told at the second round, and 67 are compared where 570 were', () => {
    const seen = rounds(19, DAY + 60, 30);
    expect(seen).toMatchObject({ rounds: 30, typed: 570, told: 1, toldInRound: 1 });
    expect(seen.compared).toBe(67);
    expect(seen.pauses).toBe(29);
  });

  test('thirty days of 126 wrong passwords in 3 hours and a day without one: told once, and 155 are compared where 3,402 were', () => {
    const seen = rounds(126, DAY + 60, 30);
    expect(seen).toMatchObject({ rounds: 27, typed: 3402, told: 1, toldInRound: 0 });
    expect(seen.compared).toBe(155);
    expect(seen.pauses).toBe(29);
  });

  test('nineteen wrong passwords and thirty days without one, again and again: nobody is told, and nothing is paused', () => {
    expect(rounds(19, 30 * DAY, 90)).toMatchObject({ rounds: 3, typed: 57, compared: 57, told: 0, pauses: 0 });
  });

  test('the 20th that is also the tenth of its window locks; the next wrong one tells the owner', () => {
    const first = wrong(L.emptyState(), T0, 10);
    const second = wrong(first.state, first.state.lockedUntil + 1, 10);
    expect(second).toMatchObject({ lockedNow: 1800, toldNow: false, state: { slowFailures: 20, slowToldAt: 0 } });
    const next = wrong(second.state, second.state.lockedUntil + 1, 1);
    expect(next).toMatchObject({ lockedNow: 0, toldNow: true });
  });

  test('attempts in flight together tell the owner once', () => {
    let { state } = nineAQuarter(L.emptyState(), T0, () => false, 18).at(-1);
    const now = T0 + 5 * HOUR;
    for (let i = 0; i < 3; i++) state = L.begin(state, now).state;
    const told = [];
    for (let i = 0; i < 3; i++) {
      const done = L.finish(state, now + 1, false);
      told.push(done.toldNow);
      state = done.state;
    }
    expect(told).toEqual([true, false, false]);
  });

  test('three days of nine wrong passwords a quarter of an hour: 136 are compared, where 2,592 were', () => {
    const end = T0 + 3 * 24 * HOUR;
    let state = L.emptyState();
    let typed = 0;
    let compared = 0;
    for (let window = T0; window < end; window += 15 * 60) {
      for (let i = 0; i < 9; i++) {
        typed += 1;
        const started = L.begin(state, window + i);
        if (started.refused) continue;
        compared += 1;
        state = L.finish(started.state, window + i, false).state;
      }
    }
    // Nine a quarter of an hour never reached the pause after ten: each was compared.
    expect(typed).toBe(2592);
    expect(compared).toBe(136);
  });
});

describe('a state in a store', () => {
  test('its members are read and written in one order, whatever the columns are called', () => {
    expect(L.STATE_KEYS).toEqual(['failures', 'failuresSince', 'lockedUntil', 'lockLevel', 'slowFailures', 'slowLast', 'slowToldAt']);
    const columns = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
    const row = { a: 3, b: T0, c: T0 + 9, d: 2, e: 21, f: T0 + 5, g: T0 + 1, other: 'x' };
    const state = L.stateFromRow(row, columns);
    expect(state).toEqual({ failures: 3, failuresSince: T0, lockedUntil: T0 + 9, lockLevel: 2, slowFailures: 21, slowLast: T0 + 5, slowToldAt: T0 + 1 });
    expect(L.valuesOf(state)).toEqual([3, T0, T0 + 9, 2, 21, T0 + 5, T0 + 1]);
  });

  test('no row, or a column that holds nothing, is an empty count', () => {
    expect(L.stateFromRow(undefined, [])).toEqual(L.emptyState());
    expect(L.stateFromRow({ a: null }, ['a', 'b', 'c', 'd', 'e', 'f', 'g'])).toEqual(L.emptyState());
    expect(L.valuesOf({ failures: 1 })).toEqual([1, 0, 0, 0, 0, 0, 0]);
  });
});

describe('what the state keeps', () => {
  test('it matters until its window, the series its lock could start, and its series typed a few at a time have passed', () => {
    expect(L.expiresAt(L.emptyState())).toBe(0);
    const one = wrong(L.emptyState(), T0, 1);
    expect(L.expiresAt(one.state)).toBe(T0 + L.SLOW_IDLE_SECONDS);
    expect(L.expiresAt({ ...one.state, slowLast: 0 })).toBe(T0 + 900);
    const locked = wrong(L.emptyState(), T0, 10);
    expect(L.expiresAt(locked.state)).toBe(locked.state.lockedUntil + L.SLOW_IDLE_SECONDS);
    expect(L.expiresAt({ ...locked.state, slowLast: 0 })).toBe(locked.state.lockedUntil + 24 * 3600);
  });

  test('a series its owner was told of is kept: it ends with a right password or a reset, never by time', () => {
    const told = nineAQuarter(L.emptyState(), T0, r => r.toldNow).at(-1);
    expect(L.expiresAt(told.state)).toBe(L.NO_EXPIRY);
    expect(L.NO_EXPIRY).toBe(Number.MAX_SAFE_INTEGER);
    const paused = nineAQuarter(L.emptyState(), T0, r => r.lockedNow > 0).at(-1);
    expect(L.expiresAt(paused.state)).toBe(L.NO_EXPIRY);
    // Ended by a right password, it matters no longer than any other count.
    const right = L.finish(L.begin(told.state, told.at + 60).state, told.at + 60, true);
    expect(L.expiresAt(right.state)).toBe(0);
  });

  test('a wait in words', () => {
    expect(L.durationText(1)).toBe('1 minute');
    expect(L.durationText(60)).toBe('1 minute');
    expect(L.durationText(61)).toBe('2 minutes');
    expect(L.durationText(900)).toBe('15 minutes');
    expect(L.durationText(119 * 60)).toBe('119 minutes');
    expect(L.durationText(4 * 3600)).toBe('4 hours');
    expect(L.durationText(24 * 3600)).toBe('24 hours');
  });
});
