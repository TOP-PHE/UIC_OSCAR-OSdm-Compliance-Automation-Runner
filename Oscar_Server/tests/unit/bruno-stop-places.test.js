// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * bruno-stop-places.test.js — whether two stop place references name one stop
 * place (library-bruno/stopPlaces.js; #644, M5 of the #221 review):
 *
 *   - what the rule takes as one place, and what it does not;
 *   - no reference is the same place as nothing;
 *   - it is the library's only such rule, and every module takes it from
 *     stopPlaces.js;
 *   - its time grows with the length of a reference, no faster.
 */

const fs = require('node:fs');
const path = require('node:path');

const LIBRARY = path.join(__dirname, '..', '..', '..', 'Bruno_Collection', 'library-bruno');
const { sameStopPlace, stopPlaceKey } = require(path.join(LIBRARY, 'stopPlaces.js'));

const LAUSANNE = 'urn:uic:stn:8501120';
const TAB = String.fromCodePoint(9);
const LINE = String.fromCodePoint(10);

describe('one stop place under several spellings', () => {
  test.each([
    ['the same text', LAUSANNE, LAUSANNE],
    ['a UIC code with its leading zeros', 'urn:uic:stn:008501120', LAUSANNE],
    ['the example of #644', 'urn:uic:stn:005433295', 'urn:uic:stn:5433295'],
    ['capitals', 'URN:UIC:STN:8501120', LAUSANNE],
    ['capitals and leading zeros', 'Urn:Uic:Stn:08501120', LAUSANNE],
    ['a space before', ` ${LAUSANNE}`, LAUSANNE],
    ['a space after', `${LAUSANNE} `, LAUSANNE],
    ['a tab before and a line end after', `${TAB}${LAUSANNE}${LINE}`, LAUSANNE],
    ['spaces, capitals and leading zeros together', '  URN:uic:STN:0008501120 ', LAUSANNE],
    ['the code 0, whatever its number of zeros', 'urn:uic:stn:0', 'urn:uic:stn:000'],
    ["a provider's own scheme in capitals", 'URN:X_CZE:CISJR:123', 'urn:x_cze:cisjr:123'],
    ["a provider's own scheme with a space after", 'urn:x_bileto:code:abc ', 'urn:x_bileto:code:abc'],
    ['a bare code under two cases', 'Lausanne', 'lausanne'],
    ['a number and its digits', 8501120, '8501120'],
  ])('%s', (_what, a, b) => {
    expect(sameStopPlace(a, b)).toBe(true);
    expect(sameStopPlace(b, a)).toBe(true);
    expect(stopPlaceKey(a)).toBe(stopPlaceKey(b));
  });
});

describe('two stop places', () => {
  test.each([
    ['another UIC code', LAUSANNE, 'urn:uic:stn:8501121'],
    ['a code that holds the other', 'urn:uic:stn:85011200', LAUSANNE],
    ["leading zeros in a provider's own scheme: every character counts there", 'urn:x_eva:stn:05433295', 'urn:x_eva:stn:5433295'],
    ['the same code in two schemes', 'urn:x_idfm:zdc:71370', 'urn:x_idfm:zda:71370'],
    ['a UIC code and the same digits in another scheme', LAUSANNE, 'urn:x_eva:stn:8501120'],
    ['leading zeros after a prefix as long as the UIC one', 'urn:x_ab:st:007', 'urn:x_ab:st:7'],
    ['a UIC code and the same digits after a prefix as long as the UIC one', 'urn:uic:stn:7', 'urn:x_ab:st:7'],
    ['a bare code and its URN', '8501120', LAUSANNE],
    ['a bare code with a leading zero and without', '08501120', '8501120'],
    ['no code and the code 0', 'urn:uic:stn:', 'urn:uic:stn:0'],
    ['a UIC reference whose code is not digits only', 'urn:uic:stn:08501120x', 'urn:uic:stn:8501120x'],
    ['a space inside the reference', 'urn:uic:stn: 8501120', LAUSANNE],
    ['a reference and nothing', LAUSANNE, null],
    ['a reference and empty text', LAUSANNE, ''],
  ])('%s', (_what, a, b) => {
    expect(sameStopPlace(a, b)).toBe(false);
    expect(sameStopPlace(b, a)).toBe(false);
  });
});

describe('no reference is the same place as nothing', () => {
  const shared = { stopPlaceRef: LAUSANNE };
  const NONE = [
    ['null', null], ['undefined', undefined], ['empty text', ''], ['a space', ' '], ['spaces and a tab', `  ${TAB}`],
    ['not a number', Number.NaN], ['an infinite number', Infinity], ['true', true], ['false', false],
    ['an object', shared], ['an empty object', {}], ['a list', [LAUSANNE]], ['an empty list', []],
  ];

  test.each(NONE)('%s has no key', (_what, value) => {
    expect(stopPlaceKey(value)).toBe('');
  });

  test.each(NONE)('%s is not the same place as itself', (_what, value) => {
    expect(sameStopPlace(value, value)).toBe(false);
  });

  test('nor as any other missing reference, nor as a reference', () => {
    for (const [, a] of NONE) {
      for (const [, b] of NONE) expect(sameStopPlace(a, b)).toBe(false);
      expect(sameStopPlace(a, LAUSANNE)).toBe(false);
      expect(sameStopPlace(LAUSANNE, a)).toBe(false);
    }
  });
});

describe('the rule over many pairs', () => {
  const POOL = [
    LAUSANNE, 'urn:uic:stn:008501120', 'URN:UIC:STN:8501120', ` ${LAUSANNE} `, 'urn:uic:stn:8501121', 'urn:uic:stn:0', 'urn:uic:stn:00',
    'urn:uic:stn:', 'urn:uic:stn:85a', 'urn:x_eva:stn:05433295', 'urn:x_eva:stn:5433295', 'urn:x_cze:cisjr:123', 'URN:X_CZE:CISJR:123',
    '8501120', '08501120', 8501120, 0, 'Lausanne', 'lausanne', '', ' ', null, undefined, true, {}, [],
  ];

  test('the same place is the same key, and a key is never empty for a place', () => {
    for (const a of POOL) {
      for (const b of POOL) {
        const same = sameStopPlace(a, b);
        expect(same).toBe(stopPlaceKey(a) !== '' && stopPlaceKey(a) === stopPlaceKey(b));
        expect(sameStopPlace(b, a)).toBe(same);
      }
    }
  });

  test('a reference that holds text is the same place as itself', () => {
    for (const a of POOL.filter((v) => typeof v === 'string' && v.trim() !== '')) expect(sameStopPlace(a, a)).toBe(true);
  });

  test('the same place as the same place is the same place', () => {
    for (const a of POOL) {
      for (const b of POOL) {
        for (const c of POOL) {
          if (sameStopPlace(a, b) && sameStopPlace(b, c)) expect(sameStopPlace(a, c)).toBe(true);
        }
      }
    }
  });

  test('the key of a UIC code is written without its leading zeros, in lower case', () => {
    expect(stopPlaceKey('  URN:UIC:STN:0008501120 ')).toBe(LAUSANNE);
    expect(stopPlaceKey('urn:uic:stn:000')).toBe('urn:uic:stn:0');
    expect(stopPlaceKey('urn:x_eva:stn:05433295')).toBe('urn:x_eva:stn:05433295');
  });
});

describe("the library's only rule", () => {
  const files = fs.readdirSync(LIBRARY).filter((name) => name.endsWith('.js'));
  const textOf = (name) => fs.readFileSync(path.join(LIBRARY, name), 'utf8');
  const users = files.filter((name) => name !== 'stopPlaces.js' && textOf(name).includes('sameStopPlace'));

  test('stopPlaces.js requires nothing', () => {
    expect(textOf('stopPlaces.js')).not.toContain('require(');
  });

  test('no other module writes a rule of that name', () => {
    const DEFINED = /function\s+sameStopPlace\b|\bsameStopPlace\s*[:=]\s*(?:async\s*)?(?:function\b|\()/;
    expect(DEFINED.test(textOf('stopPlaces.js'))).toBe(true);
    expect(users.filter((name) => DEFINED.test(textOf(name)))).toEqual([]);
  });

  test('every module that uses it takes it from stopPlaces.js', () => {
    expect(users.length).toBeGreaterThanOrEqual(8);
    const TAKEN = "const { sameStopPlace } = require('./stopPlaces.js');";
    expect(users.filter((name) => !textOf(name).includes(TAKEN))).toEqual([]);
  });

  test('no module hands it on under its own name', () => {
    const handedOn = (name) => {
      const text = textOf(name);
      const at = text.lastIndexOf('module.exports');
      return at >= 0 && text.slice(at, text.indexOf('};', at)).includes('sameStopPlace');
    };
    expect(handedOn('stopPlaces.js')).toBe(true);
    expect(users.filter(handedOn)).toEqual([]);
  });
});

describe('the time taken', () => {
  // A reference is the provider's text. Sized so that a rule that tries every
  // split of a run of zeros takes several seconds here.
  test('grows with the length of a reference, no faster', () => {
    const zeros = '0'.repeat(100000);
    const spaces = ' '.repeat(100000);
    const pairs = [
      [`urn:uic:stn:${zeros}x`, 'urn:uic:stn:1'],
      [`urn:uic:stn:${zeros}`, 'urn:uic:stn:0'],
      [`urn:uic:stn:${zeros}7`, 'urn:uic:stn:7'],
      [`URN:UIC:STN:${zeros}7`, `urn:uic:stn:${zeros}8`],
      [`${spaces}urn:uic:stn:7${spaces}`, 'urn:uic:stn:7'],
      [`urn:uic:stn:${spaces}`, `urn:uic:stn:${zeros}`],
      [`urn:x_eva:stn:${zeros}x`, `urn:x_eva:stn:${zeros}`],
    ];
    const started = Date.now();
    const answers = pairs.map(([a, b]) => sameStopPlace(a, b));
    expect(Date.now() - started).toBeLessThan(1500);
    expect(answers).toEqual([false, true, true, false, true, false, false]);
  });
});
