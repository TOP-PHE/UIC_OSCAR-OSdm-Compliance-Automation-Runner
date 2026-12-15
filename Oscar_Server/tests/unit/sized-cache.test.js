// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * sized-cache.test.js — #1462: what is kept in memory has a size, not only a
 * count; and a test request's answer is built in turns, by pages.
 */

const { createSizedCache } = require('../../src/utils/sizedCache');
const TR = require('../../src/utils/testRequests');

describe('a cache with a size', () => {
  test('the least recently used goes first, by count', () => {
    const cache = createSizedCache({ maxEntries: 3, maxChars: 1e6 });
    for (const key of ['a', 'b', 'c']) cache.set(key, { key });
    expect(cache.get('a')).toEqual({ key: 'a' });          // now the most recent
    cache.set('d', { key: 'd' });
    expect([cache.has('a'), cache.has('b'), cache.has('c'), cache.has('d')]).toEqual([true, false, true, true]);
    expect(cache.stats().entries).toBe(3);
  });

  test('and by size: the characters kept never pass the room', () => {
    const cache = createSizedCache({ maxEntries: 1000, maxChars: 1000 });
    for (let i = 0; i < 50; i++) cache.set(`k${i}`, 'x'.repeat(98));          // 100 characters of JSON each
    expect(cache.stats()).toEqual({ entries: 10, chars: 1000 });
    expect(cache.has('k49')).toBe(true);
    expect(cache.has('k39')).toBe(false);
    cache.set('k49', 'y');                               // the same key again: its old size goes
    expect(cache.stats()).toEqual({ entries: 10, chars: 903 });
  });

  test('a value larger than an eighth of the room is not kept, and takes nothing out', () => {
    const cache = createSizedCache({ maxEntries: 10, maxChars: 800 });
    cache.set('small', 'x');
    expect(cache.set('large', 'x'.repeat(200))).toBe(false);
    expect([cache.has('large'), cache.has('small')]).toEqual([false, true]);
    expect(cache.get('large')).toBeUndefined();
    cache.clear();
    expect(cache.stats()).toEqual({ entries: 0, chars: 0 });
  });

  test('a value is counted for the size its caller gives, and its JSON is then not written', () => {
    const cache = createSizedCache({ maxEntries: 10, maxChars: 800 });
    const loop = {};
    loop.self = loop;                                   // has no JSON
    expect(cache.set('given', loop, 60)).toBe(true);
    expect(cache.stats()).toEqual({ entries: 1, chars: 60 });
    expect(cache.get('given')).toBe(loop);
    // Too large by the size given, whatever its JSON would take.
    expect(cache.set('large', 'x', 101)).toBe(false);
    expect(cache.has('large')).toBe(false);
    // The room is held to the sizes given.
    for (let i = 0; i < 9; i += 1) cache.set(`k${i}`, 'x', 100);
    expect(cache.stats().chars).toBeLessThanOrEqual(800);
    expect(cache.has('given')).toBe(false);
    // Set again under its key: counted for its new size, not both.
    cache.clear();
    cache.set('again', 'x', 50);
    cache.set('again', 'x', 70);
    expect(cache.stats()).toEqual({ entries: 1, chars: 70 });
  });

  test('the run details are kept within 32 MB of JSON', () => {
    const D = require('../../src/api/helpers/runDetail');
    expect([D.MAX_KEPT, D.MAX_KEPT_CHARS]).toEqual([5000, 32 * 1024 * 1024]);
    expect(D.keptDetails()).toEqual({ entries: expect.any(Number), chars: expect.any(Number) });
  });
});

describe('the page of a results read', () => {
  test('100 runs by default, 200 at most, from an offset', () => {
    expect(TR.pageOf({})).toEqual({ offset: 0, limit: 100 });
    expect(TR.pageOf(undefined)).toEqual({ offset: 0, limit: 100 });
    expect(TR.pageOf({ offset: '300', limit: '200' })).toEqual({ offset: 300, limit: 200 });
    expect(TR.pageOf({ offset: '', limit: '' })).toEqual({ offset: 0, limit: 100 });
    for (const bad of [{ limit: '0' }, { limit: '201' }, { limit: '1.5' }, { limit: '-3' }, { offset: '-1' }, { offset: 'x' }, { offset: ['1', '2'] }, { limit: 5 }, { offset: '99999999' }]) {
      expect([JSON.stringify(bad), TR.pageOf(bad)]).toEqual([JSON.stringify(bad), null]);
    }
    expect([TR.DEFAULT_PAGE, TR.MAX_PAGE, TR.MAX_JUNIT_DETAIL]).toEqual([100, 200, 500]);
  });
});

describe('an answer built in turns', () => {
  const { inTurns, SLICE_MS } = require('../../src/api/routes/api-test-requests');

  test('after so many milliseconds of work the turn goes to the other requests', async () => {
    const now = jest.spyOn(Date, 'now');
    const turn = jest.spyOn(globalThis, 'setImmediate');
    try {
      let clock = 1000;
      now.mockImplementation(() => clock);
      const done = [];
      // Each piece of work takes 10 ms of the thread.
      const out = await inTurns([1, 2, 3, 4, 5, 6, 7], (n) => { clock += 10; done.push(n); return n * 2; });
      expect(out).toEqual([2, 4, 6, 8, 10, 12, 14]);
      expect(done).toEqual([1, 2, 3, 4, 5, 6, 7]);
      // 10, 20 ms: over the slice before the 3rd, the 5th and the 7th piece.
      expect(SLICE_MS).toBe(15);
      expect(turn).toHaveBeenCalledTimes(3);
    } finally {
      now.mockRestore();
      turn.mockRestore();
    }
  });

  test('quick work is done in one go', async () => {
    const turn = jest.spyOn(globalThis, 'setImmediate');
    try {
      expect(await inTurns([1, 2, 3], (n) => n)).toEqual([1, 2, 3]);
      expect(await inTurns([], (n) => n)).toEqual([]);
      expect(turn).not.toHaveBeenCalled();
    } finally {
      turn.mockRestore();
    }
  });
});
