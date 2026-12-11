// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * stop-key.test.js — M5 of the #221 review, the server's half: one rule says
 * which stop place of the Test Data a reference names, stopKey() of
 * public/js/journey-planner.js.
 *
 *   - a bare code is a UIC code, and the leading zeros of a numeric code do
 *     not count;
 *   - the spaces around do not count, nor the case of what comes before the
 *     code; the case of a code that is not a number does;
 *   - no reference gives '';
 *   - it is the only such rule of the server and of the pages, and every
 *     module takes it from journey-planner.js;
 *   - its time grows with the length of a reference, no faster.
 */

const fs = require('node:fs');
const path = require('node:path');

const SERVER = path.join(__dirname, '..', '..');
const PLANNER = path.join(SERVER, 'public', 'js', 'journey-planner.js');
const { stopKey } = require(PLANNER);

const LAUSANNE = 'urn:uic:stn:8501120';
const TAB = String.fromCodePoint(9);
const LINE = String.fromCodePoint(10);

describe('one stop place under several spellings', () => {
  test.each([
    ['the same text', LAUSANNE, LAUSANNE],
    ['a UIC code with its leading zeros', 'urn:uic:stn:008501120', LAUSANNE],
    ['a bare code', '8501120', LAUSANNE],
    ['a bare code with its leading zeros', '008501120', LAUSANNE],
    ['a number', 8501120, LAUSANNE],
    ['capitals before the code', 'URN:UIC:STN:8501120', LAUSANNE],
    ['capitals and leading zeros', 'Urn:Uic:Stn:08501120', LAUSANNE],
    ['a space before', ` ${LAUSANNE}`, LAUSANNE],
    ['a space after a bare code', '8501120 ', LAUSANNE],
    ['a tab before and a line end after', `${TAB}${LAUSANNE}${LINE}`, LAUSANNE],
    ['a code of zeros only', 'urn:uic:stn:000', '0'],
    ['a numeric code of a provider\'s own scheme, with leading zeros', 'urn:x_cze:cisjr:0123', 'urn:x_cze:cisjr:123'],
    ['a provider\'s own scheme in capitals', 'URN:X_BILETO:CODE:Praha', 'urn:x_bileto:code:Praha'],
    ['a bare name and the same name as a UIC reference', 'Lausanne', 'urn:uic:stn:Lausanne'],
  ])('%s', (_, a, b) => {
    expect(stopKey(a)).not.toBe('');
    expect(stopKey(a)).toBe(stopKey(b));
  });

  test('the key is the reference in full, the code without its leading zeros', () => {
    expect(stopKey(' URN:UIC:STN:008501120 ')).toBe(LAUSANNE);
    expect(stopKey('8501120')).toBe(LAUSANNE);
    expect(stopKey('urn:uic:stn:0')).toBe('urn:uic:stn:0');
    expect(stopKey('urn:x_bileto:code:Praha')).toBe('urn:x_bileto:code:Praha');
  });
});

describe('two stop places', () => {
  test.each([
    ['another code', 'urn:uic:stn:8501121', LAUSANNE],
    ['a code that holds the other', 'urn:uic:stn:85011200', LAUSANNE],
    ['zeros after the code', 'urn:uic:stn:85011200', 'urn:uic:stn:850112'],
    ['the same code in another scheme', 'urn:x_cze:cisjr:8501120', LAUSANNE],
    ['the same code in two registers of one scheme', 'urn:x_idfm:zdc:71370', 'urn:x_idfm:zda:71370'],
    ['a code that is not a number, in another case', 'urn:x_bileto:code:AbC', 'urn:x_bileto:code:abc'],
    ['a bare name in another case', 'Lausanne', 'lausanne'],
    ['a code that is not a number, with and without a leading zero', '0abc', 'abc'],
    ['two long codes that differ in their last digit', 'urn:uic:stn:12345678901234567890', 'urn:uic:stn:12345678901234567891'],
    ['a code of zeros and no code', 'urn:uic:stn:0', 'urn:uic:stn:'],
    ['a space inside the reference', 'urn:uic:stn: 8501120', LAUSANNE],
  ])('%s', (_, a, b) => {
    expect(stopKey(a)).not.toBe(stopKey(b));
  });
});

describe('no reference', () => {
  test.each([
    ['nothing', undefined], ['null', null], ['empty text', ''], ['spaces only', '   '],
    ['a tab and a line end', `${TAB}${LINE}`], ['an object', {}], ['a list', ['urn:uic:stn:1']],
    ['true', true], ['false', false], ['not a number', Number.NaN], ['infinity', Number.POSITIVE_INFINITY],
  ])('%s gives no key', (_, value) => {
    expect(stopKey(value)).toBe('');
  });

  test('a code of zeros is a reference', () => {
    expect(stopKey(0)).toBe('urn:uic:stn:0');
    expect(stopKey('0')).toBe('urn:uic:stn:0');
    expect(stopKey('urn:uic:stn:0')).not.toBe(stopKey(''));
  });
});

describe('the rule over a pool of values', () => {
  const pool = [
    LAUSANNE, 'urn:uic:stn:008501120', 'URN:UIC:STN:8501120', ` ${LAUSANNE} `, '8501120', '08501120', 8501120,
    'urn:uic:stn:8501121', 'urn:uic:stn:0', '000', 'urn:uic:stn:', 'urn:x_cze:cisjr:123', 'urn:x_cze:cisjr:0123',
    'URN:X_CZE:CISJR:123', 'urn:x_bileto:code:AbC', 'urn:x_bileto:code:abc', 'urn:x_idfm:zdc:71370',
    'urn:x_idfm:zda:71370', '0abc', 'abc', 'Lausanne', 'lausanne', '', ' ', null, undefined, {}, true,
  ];

  test('a key is its own key', () => {
    for (const value of pool) expect(stopKey(stopKey(value))).toBe(stopKey(value));
  });

  test('a key holds no space around and no capital before its code', () => {
    for (const value of pool) {
      const key = stopKey(value);
      const cut = key.lastIndexOf(':');
      expect(key).toBe(key.trim());
      expect(key.slice(0, cut + 1)).toBe(key.slice(0, cut + 1).toLowerCase());
    }
  });
});

describe('the only such rule of the server and of the pages', () => {
  const jsFiles = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return jsFiles(full);
    return entry.name.endsWith('.js') ? [full] : [];
  });
  const files = [...jsFiles(path.join(SERVER, 'src')), ...jsFiles(path.join(SERVER, 'public'))];
  const others = files.filter((file) => file !== PLANNER);
  const textOf = (file) => fs.readFileSync(file, 'utf8');
  const named = (file) => path.relative(SERVER, file).split(path.sep).join('/');

  test('no other file writes a stop place key of its own', () => {
    const DEFINED = /function\s+(?:stopKey|stationKey)\b|\b(?:stopKey|stationKey)\s*[:=]\s*(?:async\s*)?(?:function\b|\()/;
    expect(DEFINED.test(textOf(PLANNER))).toBe(true);
    expect(others.filter((file) => DEFINED.test(textOf(file))).map(named)).toEqual([]);
  });

  test('no module of the server takes the UIC prefix off a reference by itself', () => {
    const STRIPPED = /\.replace\(\s*\/\^?urn:uic:stn:/i;
    const inSrc = others.filter((file) => named(file).startsWith('src/'));
    expect(inSrc.length).toBeGreaterThan(100);
    expect(inSrc.filter((file) => STRIPPED.test(textOf(file))).map(named)).toEqual([]);
  });

  test('every module of the server that uses it takes it from journey-planner.js', () => {
    const TAKEN = /const \{[^}]*\bstopKey\b[^}]*\} = require\('\.\.\/\.\.\/public\/js\/journey-planner\.js'\);/;
    const users = others.filter((file) => named(file).startsWith('src/') && /\bstopKey\(/.test(textOf(file)));
    expect(users.map(named).sort()).toEqual([
      'src/services/journeyProbe.js', 'src/utils/catalogueMatch.js', 'src/utils/fareSections.js', 'src/utils/tripCalendar.js',
    ]);
    expect(users.filter((file) => !TAKEN.test(textOf(file))).map(named)).toEqual([]);
  });

  test('no module hands it on under its own name', () => {
    const handedOn = (file) => {
      const text = textOf(file);
      const at = text.lastIndexOf('module.exports');
      return at >= 0 && /\b(?:stopKey|stationKey)\b/.test(text.slice(at, text.indexOf('};', at)));
    };
    expect(others.filter((file) => named(file).startsWith('src/')).filter(handedOn).map(named)).toEqual([]);
  });
});

describe('the time taken', () => {
  // A reference may come from a file a person uploads. Sized so that a rule
  // that tries every split of a run of zeros takes several seconds here.
  test('grows with the length of a reference, no faster', () => {
    const zeros = '0'.repeat(100000);
    const spaces = ' '.repeat(100000);
    const values = [
      `urn:uic:stn:${zeros}x`, `urn:uic:stn:${zeros}`, `urn:uic:stn:${zeros}7`, `URN:UIC:STN:${zeros}7`,
      `${spaces}urn:uic:stn:7${spaces}`, `urn:uic:stn:${spaces}`, `urn:x_eva:stn:${zeros}x`, `${zeros}7`, `${zeros}x`,
    ];
    const started = Date.now();
    const keys = values.map((value) => stopKey(value));
    expect(Date.now() - started).toBeLessThan(1500);
    expect(keys[1]).toBe('urn:uic:stn:0');
    expect(keys[2]).toBe('urn:uic:stn:7');
    expect(keys[3]).toBe('urn:uic:stn:7');
    expect(keys[4]).toBe('urn:uic:stn:7');
    expect(keys[7]).toBe('urn:uic:stn:7');
    expect(keys[0]).toBe(`urn:uic:stn:${zeros}x`);
  });
});
