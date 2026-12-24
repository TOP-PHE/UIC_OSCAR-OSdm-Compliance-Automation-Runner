// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * The code an account gave a moment ago (#1695), utils/recentCode.js: good
 * for ten minutes, for the session it was given in and the account that gave
 * it.
 */

const R = require('../../src/utils/recentCode');

const NOW = 1_800_000_000_000;
const TEN_MINUTES = 10 * 60 * 1000;

beforeEach(() => R._reset());

describe('a code given a moment ago', () => {
  test('is good for ten minutes', () => {
    expect(R.GOOD_FOR_SECONDS).toBe(600);
    expect(R.note('session-a', 'user-1', NOW)).toBe(true);
    expect(R.secondsLeft('session-a', 'user-1', NOW)).toBe(600);
    expect(R.isRecent('session-a', 'user-1', NOW + 1)).toBe(true);
  });

  test('to the millisecond: good before the tenth minute, not at it', () => {
    R.note('session-a', 'user-1', NOW);
    expect(R.secondsLeft('session-a', 'user-1', NOW + TEN_MINUTES - 1)).toBe(1);
    expect(R.isRecent('session-a', 'user-1', NOW + TEN_MINUTES - 1)).toBe(true);
    expect(R.isRecent('session-a', 'user-1', NOW + TEN_MINUTES)).toBe(false);
    expect(R.secondsLeft('session-a', 'user-1', NOW + TEN_MINUTES)).toBe(0);
  });

  test('what is past is no longer kept once it was asked for', () => {
    R.note('session-a', 'user-1', NOW);
    expect(R._size()).toBe(1);
    expect(R.isRecent('session-a', 'user-1', NOW + TEN_MINUTES + 5)).toBe(false);
    expect(R._size()).toBe(0);
  });

  test('counts for the session it was given in, not for another of the same account', () => {
    R.note('session-a', 'user-1', NOW);
    expect(R.isRecent('session-b', 'user-1', NOW)).toBe(false);
    expect(R.secondsLeft('session-b', 'user-1', NOW)).toBe(0);
  });

  test('counts for the account that gave it, not for another under the same session id', () => {
    R.note('session-a', 'user-1', NOW);
    expect(R.isRecent('session-a', 'user-2', NOW)).toBe(false);
    // Asking for another account takes nothing from the one that gave it.
    expect(R.isRecent('session-a', 'user-1', NOW)).toBe(true);
  });

  test('given again: ten minutes from the later one', () => {
    R.note('session-a', 'user-1', NOW);
    R.note('session-a', 'user-1', NOW + 60_000);
    expect(R._size()).toBe(1);
    expect(R.isRecent('session-a', 'user-1', NOW + TEN_MINUTES + 59_999)).toBe(true);
    expect(R.isRecent('session-a', 'user-1', NOW + TEN_MINUTES + 60_000)).toBe(false);
  });

  test('without a time given, the clock is read', () => {
    R.note('session-a', 'user-1');
    expect(R.isRecent('session-a', 'user-1')).toBe(true);
    expect(R.secondsLeft('session-a', 'user-1')).toBeGreaterThan(590);
  });
});

describe('a session or an account that is not named', () => {
  const NOT_NAMES = [undefined, null, '', 0, 42, {}, [], true, 'x'.repeat(201)];

  test.each(NOT_NAMES.map((value) => [typeof value === 'string' ? `text of ${value.length}` : String(JSON.stringify(value)), value]))(
    'keeps nothing and is never recent: %s', (_name, value) => {
      expect(R.note(value, 'user-1', NOW)).toBe(false);
      expect(R.note('session-a', value, NOW)).toBe(false);
      expect(R._size()).toBe(0);
      R.note('session-a', 'user-1', NOW);
      expect(R.isRecent(value, 'user-1', NOW)).toBe(false);
      expect(R.isRecent('session-a', value, NOW)).toBe(false);
      expect(R.secondsLeft(value, value, NOW)).toBe(0);
      expect(R.isRecent('session-never-noted', value, NOW)).toBe(false);
    });

  test('a name of 200 characters is one', () => {
    expect(R.note('s'.repeat(200), 'user-1', NOW)).toBe(true);
    expect(R.isRecent('s'.repeat(200), 'user-1', NOW)).toBe(true);
  });
});

describe('what is kept has a size', () => {
  test('codes that are past go when one is noted', () => {
    R.note('session-old', 'user-1', NOW);
    R.note('session-new', 'user-2', NOW + TEN_MINUTES);
    expect(R._size()).toBe(1);
    expect(R.isRecent('session-new', 'user-2', NOW + TEN_MINUTES)).toBe(true);
  });

  test('at most MAX_KEPT sessions: one more, and the oldest goes', () => {
    for (let i = 0; i < R.MAX_KEPT; i += 1) R.note(`session-${i}`, 'user-1', NOW);
    expect(R._size()).toBe(R.MAX_KEPT);
    R.note('session-more', 'user-1', NOW);
    expect(R._size()).toBe(R.MAX_KEPT);
    expect(R.isRecent('session-0', 'user-1', NOW)).toBe(false);
    expect(R.isRecent('session-1', 'user-1', NOW)).toBe(true);
    expect(R.isRecent('session-more', 'user-1', NOW)).toBe(true);
  });

  test('a session noted again is the latest: it is not the one that goes', () => {
    // One place is left, so noting session-0 again makes nothing go.
    for (let i = 0; i < R.MAX_KEPT - 1; i += 1) R.note(`session-${i}`, 'user-1', NOW);
    R.note('session-0', 'user-1', NOW);
    R.note('session-more', 'user-1', NOW);
    expect(R._size()).toBe(R.MAX_KEPT);
    R.note('session-one-too-many', 'user-1', NOW);
    expect(R.isRecent('session-0', 'user-1', NOW)).toBe(true);
    expect(R.isRecent('session-1', 'user-1', NOW)).toBe(false);
    expect(R.isRecent('session-2', 'user-1', NOW)).toBe(true);
  });
});
