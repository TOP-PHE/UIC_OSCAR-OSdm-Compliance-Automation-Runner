// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * datafile-size.test.js — what a data file is once stored (#1717).
 *
 * The stored file is JSON indented by four spaces, so its size depends on its
 * nesting, not only on the body it came in. datafileSize.js counts that size
 * and the nesting without building the text; every writer refuses a file past
 * either bound (saveChecksRefusal), and the one function that writes the
 * stored file holds the same rule (writeDatafile).
 */

const fs = require('node:fs');
const path = require('node:path');

jest.mock('../../src/utils/at-rest', () => ({
  ...jest.requireActual('../../src/utils/at-rest'),
  encryptToFileAsync: jest.fn(async () => {}),
}));

const S = require('../../src/utils/datafileSize');
const { saveChecksRefusal } = require('../../src/utils/datafileSaveChecks');
const { writeDatafile } = require('../../src/utils/datafileWrite');
const { encryptToFileAsync } = require('../../src/utils/at-rest');
const { plainDeviations } = require('../../src/utils/knownDeviationProjection');

const DATA = path.join(__dirname, '..', '..', '..', 'Bruno_Collection', 'data_base');
const stored = (value) => JSON.stringify(value, null, 4).length;

// A value drawn from a seed: the same seed, the same value.
function drawer(seed) {
  let state = seed >>> 0;
  const next = () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 4294967296; };
  const pick = (list) => list[Math.floor(next() * list.length)];
  const texts = ['', 'a', 'Zürich HB', 'line\nbreak', 'quote " and \\ slash', 'tab\there', '{one} } {', '\u00e9\u00e8 \u20ac', '😀 emoji', 'x'.repeat(40)];
  const plain = () => pick([null, true, false, 0, -1, 3.14, 1e21, 1234567, pick(texts), pick(texts)]);
  const value = (room) => {
    const kind = room <= 0 ? 0 : Math.floor(next() * 5);
    if (kind <= 1) return plain();
    const size = Math.floor(next() * 5);                 // 0 entries too: [] and {}
    if (kind === 2) return Array.from({ length: size }, () => value(room - 1));
    const made = {};
    for (let i = 0; i < size; i++) made[pick(texts) + i] = next() < 0.1 ? undefined : value(room - 1);
    return made;
  };
  return () => value(6);
}

function levelsOf(value, level = 0) {
  if (value === null || typeof value !== 'object') return 0;
  let deepest = level;
  for (const key of Object.keys(value)) {
    const entry = value[key];
    if (entry !== null && typeof entry === 'object') deepest = Math.max(deepest, levelsOf(entry, level + 1));
  }
  return deepest;
}

const nested = (levels, inner) => { let v = inner; for (let i = 0; i < levels; i++) v = [v]; return v; };

describe('storedSize() counts what JSON.stringify(value, null, 4) writes', () => {
  test('on 3,000 drawn values, to the character, with their deepest level', () => {
    const draw = drawer(20261226);
    for (let i = 0; i < 3000; i++) {
      const value = draw();
      const text = JSON.stringify(value, null, 4);
      const got = S.storedSize(value);
      expect(got).toEqual({ chars: typeof text === 'string' ? text.length : 4, levels: levelsOf(value), over: null });
    }
  });

  test('on written-out cases: empty ones, a list in a list, a name with a quote, what an object leaves out', () => {
    const cases = [[], {}, [[]], [{}], { a: [] }, [1], { a: 1 }, { 'a"b': 'c' }, [undefined, () => 1, 2], { kept: 1, gone: undefined },
      { a: { b: { c: [1, 2, { d: null }] } } }, 'text', 12, null, true];
    for (const value of cases) expect(S.storedSize(value).chars).toBe(stored(value));
  });

  test('on every data file of the repository, which all sit far under both bounds', () => {
    const files = fs.readdirSync(DATA).filter((name) => name.endsWith('.json'));
    expect(files.length).toBeGreaterThan(4);
    for (const name of files) {
      const value = JSON.parse(fs.readFileSync(path.join(DATA, name), 'utf8'));
      const got = S.storedSize(value);
      expect(got).toEqual({ chars: stored(value), levels: levelsOf(value), over: null });
      expect(got.levels).toBeLessThanOrEqual(8);
      expect(got.chars).toBeLessThan(S.MAX_STORED_CHARS / 4);
      expect(S.sizeRefusal(value)).toBeNull();
    }
  });
});

describe('the two bounds', () => {
  test('a value at the last level allowed passes, one level deeper does not', () => {
    expect(S.storedSize(nested(S.MAX_LEVELS, [1]))).toMatchObject({ levels: S.MAX_LEVELS, over: null });
    expect(S.storedSize(nested(S.MAX_LEVELS + 1, [1]))).toMatchObject({ over: 'levels' });
    expect(S.storedSize(nested(S.MAX_LEVELS + 1, []))).toMatchObject({ over: 'levels' });   // an empty one counts too
  });

  test('a stored text of exactly the size allowed passes, one character more does not', () => {
    const value = { scenarios: [{ code: 'A', note: 'x'.repeat(500) }] };
    const exact = stored(value);
    expect(S.storedSize(value, { maxChars: exact })).toEqual({ chars: exact, levels: 2, over: null });
    expect(S.storedSize(value, { maxChars: exact - 1 }).over).toBe('size');
  });

  test('a small body is refused for what it would be stored as, not for what it is', () => {
    // 600 KB as it is sent, 26 MB once every number has its line behind 84 spaces.
    const wide = { scenarios: [{ code: 'A', extra: nested(18, new Array(300000).fill(1)) }] };
    expect(JSON.stringify(wide).length).toBeLessThan(700 * 1024);
    const got = S.storedSize(wide);
    expect(got.over).toBe('size');
    expect(got.levels).toBeLessThanOrEqual(S.MAX_LEVELS);
  });

  test('the count stops at the bound: it does not go on to the end of the file', () => {
    const scenarios = Array.from({ length: 120000 }, (_, i) => ({ code: `S${i}`, note: 'x'.repeat(200) }));
    const got = S.storedSize({ scenarios });
    expect(got.over).toBe('size');
    expect(got.chars).toBeLessThan(S.MAX_STORED_CHARS + 2000);   // one scenario past it at most
    expect(stored({ scenarios })).toBeGreaterThan(S.MAX_STORED_CHARS * 1.4);
  });

  test('the count keeps one frame a level: 200,000 levels are read without recursion', () => {
    const deep = nested(200000, 1);
    expect(S.storedSize(deep).over).toBe('levels');
    expect(S.storedSize(deep, { maxLevels: Infinity, maxChars: Infinity })).toMatchObject({ levels: 199999, over: null });
  });
});

describe('sizeRefusal() says which bound, and nothing of the file', () => {
  test('the nesting', () => {
    const said = S.sizeRefusal({ secret: nested(S.MAX_LEVELS + 1, ['do-not-repeat']) });
    expect(said).toContain(`nested more than ${S.MAX_LEVELS} levels`);
    expect(said).toContain('Nothing was changed');
    expect(said).not.toContain('do-not-repeat');
    expect(said).not.toContain('secret');
  });

  test('the stored size, in megabytes', () => {
    expect(S.sizeRefusal({ scenarios: [{ extra: nested(18, new Array(300000).fill(1)) }] })).toContain('larger than 20 MB');
  });

  test('null for a file within both', () => {
    expect(S.sizeRefusal({ scenarios: [{ code: 'A' }] })).toBeNull();
  });
});

describe('every writer holds the bounds', () => {
  const ordinary = { scenarios: [{ code: 'A', tripRequirementId: 1 }], tripRequirements: [{ id: 1 }] };

  test('saveChecksRefusal() refuses a file past a bound, whatever the stored file holds', () => {
    const deep = { ...ordinary, extra: nested(S.MAX_LEVELS + 1, [1]) };
    expect(saveChecksRefusal(ordinary, deep)).toContain('nested more than');
    // Not a rule about what a save adds: the same file already stored changes nothing.
    expect(saveChecksRefusal(deep, deep)).toContain('nested more than');
    expect(saveChecksRefusal(ordinary, ordinary)).toBeNull();
  });

  test('the size is looked at first: a file past it is not walked by the other checks', () => {
    const open = '{'.repeat(2);
    const both = { scenarios: [{ code: `A ${open}x}}` }], extra: nested(S.MAX_LEVELS + 1, [1]) };
    expect(saveChecksRefusal({}, both)).toContain('nested more than');
  });

  test('writeDatafile() writes nothing for a file past a bound', async () => {
    const deep = { ...ordinary, extra: nested(S.MAX_LEVELS + 1, [1]) };
    await expect(writeDatafile({ id: 'no-such-company', slug: 'size-test' }, deep))
      .rejects.toMatchObject({ code: 'EDATAFILESIZE', over: 'levels' });
    const wide = { ...ordinary, extra: nested(18, new Array(300000).fill(1)) };
    await expect(writeDatafile({ id: 'no-such-company', slug: 'size-test' }, wide))
      .rejects.toMatchObject({ code: 'EDATAFILESIZE', over: 'size' });
    expect(encryptToFileAsync).not.toHaveBeenCalled();
    expect(deep.knownDeviations).toBeUndefined();          // refused before the projection is put in
  });
});

describe('plainDeviations(): a known deviation list as a run may read it', () => {
  const OPEN = '{'.repeat(2);
  const CLOSE = '}'.repeat(2);

  test('a list with no template is the same list, not a copy', () => {
    const list = [{ step: 'GET Passenger', expectedStatus: 501, note: 'one { brace } and }} closing ones', active: true }];
    expect(plainDeviations(list)).toBe(list);
    expect(plainDeviations(undefined)).toBeUndefined();
    expect(plainDeviations('text')).toBe('text');
  });

  test('a template is broken up in a text, in a name and at any depth; the rest is kept', () => {
    const list = [
      { step: `GET ${OPEN}access_token${CLOSE}`, expectedStatus: 501, note: `see ${OPEN}process.env.X${CLOSE}`, active: true },
      { step: 'ok', [`${OPEN}k${CLOSE}`]: { deep: [`${OPEN}v${CLOSE}`, 7, null] } },
    ];
    const plain = plainDeviations(list);
    expect(JSON.stringify(plain)).not.toContain(OPEN);
    expect(plain[0]).toEqual({ step: 'GET { {access_token} }', expectedStatus: 501, note: 'see { {process.env.X} }', active: true });
    expect(plain[1]).toEqual({ step: 'ok', '{ {k} }': { deep: ['{ {v} }', 7, null] } });
    expect(JSON.stringify(list)).toContain(OPEN);            // the value given is not changed
  });

  test('braces in a row, however many, leave no two together', () => {
    for (const count of [3, 4, 5, 9]) {
      const plain = plainDeviations([{ note: `${'{'.repeat(count)}a${'}'.repeat(count)}` }]);
      expect(plain[0].note).not.toContain(OPEN);
      expect(plain[0].note).not.toContain(CLOSE);
      expect(plain[0].note.replaceAll(' ', '')).toBe(`${'{'.repeat(count)}a${'}'.repeat(count)}`);
    }
  });

  test('a value that cannot be written as JSON is no list: an empty one', () => {
    const loop = []; loop.push(loop);
    expect(plainDeviations(loop)).toEqual([]);
  });
});
