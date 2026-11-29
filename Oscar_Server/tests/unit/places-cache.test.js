// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * places-cache.test.js — #1462: the stop places a provider lists, as the
 * lookup of Test Config reads them. What is cached is bounded, the stored
 * list is parsed once per version, and a lookup gives the places it gave
 * before, in the same order.
 */

const P = require('../../src/utils/placesCache');

beforeEach(() => P.forget());

describe('what is cached is bounded', () => {
  test('a place is an id, a name and a type of so many characters', () => {
    expect(P.normalizePlace({ id: 'urn:uic:stn:8500010', name: ' Basel SBB ', objectType: 'StopPlace' }))
      .toEqual({ id: 'urn:uic:stn:8500010', name: 'Basel SBB', objectType: 'StopPlace' });
    expect(P.normalizePlace({ id: 7 })).toEqual({ id: '7', name: '7', objectType: '' });
    const long = P.normalizePlace({ id: 'a', name: 'n'.repeat(5000), objectType: 't'.repeat(5000) });
    expect([long.name.length, long.objectType.length]).toEqual([P.MAX_NAME, P.MAX_TYPE]);
    expect(P.normalizePlace({ id: 'i'.repeat(P.MAX_ID + 1), name: 'x' })).toBeNull();
    for (const none of [null, 'x', {}, { name: 'no id' }]) expect(P.normalizePlace(none)).toBeNull();
  });

  test('each place once, so many places, so many characters in all', () => {
    const few = P.createCollector({ maxPlaces: 3 });
    expect([few.add({ id: 'a' }), few.add({ id: 'a' }), few.add({}), few.add({ id: 'b' })]).toEqual([true, false, false, true]);
    expect(few.full()).toBeNull();
    expect(few.add({ id: 'c' })).toBe(true);
    expect(few.full()).toBe('places');
    expect(few.add({ id: 'd' })).toBe(false);
    expect(few.list().map((p) => p.id)).toEqual(['a', 'b', 'c']);

    const small = P.createCollector({ maxChars: 400 });
    let taken = 0;
    for (let i = 0; i < 100; i++) if (small.add({ id: `id-${i}`, name: 'n'.repeat(50) })) taken += 1;
    expect(small.full()).toBe('size');
    expect(taken).toBe(small.list().length);
    expect(JSON.stringify(small.list()).length).toBeLessThan(400 + 100);
  });

  test('a download at the bounds stores at most twice the size a lookup reads', () => {
    const gathered = P.createCollector();
    for (let i = 0; gathered.full() === null; i++) gathered.add({ id: `urn:x:${i}`, name: 'n'.repeat(P.MAX_NAME), objectType: 't'.repeat(P.MAX_TYPE) });
    expect(gathered.full()).toBe('size');
    expect(JSON.stringify(gathered.list()).length).toBeLessThan(2 * P.MAX_CHARS);
  });
});

describe('the stored list is read once per version', () => {
  const stored = JSON.stringify([{ id: 'urn:1', name: 'Basel', objectType: 'StopPlace' }, { id: 'urn:2', name: 'Bern' }]);

  test('the second lookup reads no JSON; a new version does', () => {
    const read = jest.fn(() => stored);
    const first = P.indexFor('c1', '2026-11-29 10:00:00', read);
    const second = P.indexFor('c1', '2026-11-29 10:00:00', read);
    expect(read).toHaveBeenCalledTimes(1);
    expect(second).toBe(first);
    expect(first.names).toEqual(['basel', 'bern']);
    P.indexFor('c1', '2026-11-29 11:00:00', read);
    expect(read).toHaveBeenCalledTimes(2);
    P.forget('c1');
    P.indexFor('c1', '2026-11-29 11:00:00', read);
    expect(read).toHaveBeenCalledTimes(3);
  });

  test('a few companies are kept, the least recently asked goes', () => {
    const read = jest.fn(() => stored);
    for (let i = 0; i < P.KEPT; i++) P.indexFor(`c${i}`, 'v', read);
    P.indexFor('c0', 'v', read);                    // asked again: the most recent now
    P.indexFor('one-more', 'v', read);              // c1 goes
    expect(read).toHaveBeenCalledTimes(P.KEPT + 1);
    P.indexFor('c0', 'v', read);
    expect(read).toHaveBeenCalledTimes(P.KEPT + 1);
    P.indexFor('c1', 'v', read);
    expect(read).toHaveBeenCalledTimes(P.KEPT + 2);
  });

  test('a list larger than a refresh can make is not parsed; text that is not a list gives none', () => {
    const large = P.indexFor('big', 'v', () => `[${'x'.repeat(2 * P.MAX_CHARS)}`);
    expect([large.tooLarge, large.places.length]).toEqual([true, 0]);
    for (const [name, text] of [['bad', '{not json'], ['object', '{"a":1}'], ['nothing', undefined], ['odd', '[null, 3, "x", {"id":"ok","name":"Ok"}]']]) {
      const index = P.indexFor(name, 'v', () => text);
      expect([name, index.tooLarge, index.places.length]).toEqual([name, false, name === 'odd' ? 1 : 0]);
    }
  });
});

describe('a lookup', () => {
  // The lookup as it was written before #1462, over the parsed list.
  function before(places, q, limit) {
    const scored = [];
    for (const p of places) {
      const name = (p.name || '').toLowerCase();
      const id = (p.id || '').toLowerCase();
      const inName = name.indexOf(q);
      const inId = id.indexOf(q);
      if (inName === -1 && inId === -1) continue;
      let rank;
      if (inName === 0) rank = 0;
      else if (inName > 0) rank = 1;
      else rank = 2;
      scored.push({ p, rank, pos: inName === -1 ? inId : inName });
    }
    scored.sort((a, b) => (a.rank - b.rank) || (a.pos - b.pos) || a.p.name.localeCompare(b.p.name));
    return scored.slice(0, limit).map((s) => s.p);
  }

  test('a name that starts with the text, then a name that holds it, then an id', () => {
    const index = P.indexFor('c', 'v', () => JSON.stringify([
      { id: 'urn:uic:stn:1', name: 'Lausanne' }, { id: 'urn:uic:stn:2', name: 'Basel SBB' },
      { id: 'urn:bas:3', name: 'Zürich HB' }, { id: 'urn:uic:stn:4', name: 'Bad Basel' }, { id: 'urn:uic:stn:5', name: 'Basel Bad Bf' },
    ]));
    expect(P.search(index, 'bas', 20).map((p) => p.name)).toEqual(['Basel Bad Bf', 'Basel SBB', 'Bad Basel', 'Zürich HB']);
    expect(P.search(index, 'bas', 2).map((p) => p.name)).toEqual(['Basel Bad Bf', 'Basel SBB']);
    expect(P.search(index, 'nothing', 20)).toEqual([]);
    expect(P.search(index, 'bas', 500)).toHaveLength(4);
  });

  test('gives the places the lookup gave before, in the same order (2,000 drawn lists)', () => {
    let seed = 20261129;
    const next = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed; };
    const word = (letters, length) => Array.from({ length }, () => letters[next() % letters.length]).join('');
    for (let round = 0; round < 2000; round++) {
      const places = Array.from({ length: next() % 40 }, (_, i) => ({ id: `urn:${word('abx:', 4)}${i}`, name: word('abAB x', 1 + (next() % 6)) }));
      const q = word('abx', 1 + (next() % 2));
      const limit = 1 + (next() % 12);
      const index = P.indexFor('drawn', `v${round}`, () => JSON.stringify(places));
      expect(P.search(index, q, limit)).toEqual(before(index.places, q, limit));
    }
  });

  test('over 100,000 places takes a few milliseconds, not a parse of the list', () => {
    const places = Array.from({ length: 100000 }, (_, i) => ({ id: `urn:uic:stn:${8500000 + i}`, name: `Station ${i} ${i % 7 === 0 ? 'Basel' : 'Bern'}` }));
    const index = P.indexFor('many', 'v', () => JSON.stringify(places));
    const started = Date.now();
    for (let i = 0; i < 20; i++) P.search(index, 'basel', 20);
    expect(Date.now() - started).toBeLessThan(2000);            // 20 lookups; one was over a second before
    expect(P.search(index, 'basel', 20)).toHaveLength(20);
  });
});
