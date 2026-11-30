// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * link-code.test.js — the link code of a company (#1491): how one is drawn,
 * and how what a person typed is read. Its routes are
 * integration/operator-link-code.test.js.
 */

const fs = require('node:fs');
const path = require('node:path');
const L = require('../../src/utils/linkCode');

describe('a new code', () => {
  test('is twelve characters of the alphabet, in three groups', () => {
    for (let i = 0; i < 200; i++) {
      const code = L.newLinkCode();
      expect(code).toHaveLength(14);
      const groups = code.split('-');
      expect(groups.map((g) => g.length)).toEqual([4, 4, 4]);
      for (const ch of groups.join('')) expect(L.ALPHABET).toContain(ch);
    }
  });

  test('is drawn anew each time', () => {
    const codes = new Set(Array.from({ length: 500 }, () => L.newLinkCode()));
    expect(codes.size).toBe(500);
  });

  test('the alphabet has thirty characters and none that is misread by hand', () => {
    expect(L.ALPHABET).toHaveLength(30);
    expect(new Set(L.ALPHABET).size).toBe(30);
    for (const ch of '01ILOU') expect(L.ALPHABET).not.toContain(ch);
    expect(L.LENGTH).toBe(12);
    // The pattern that reads a code is written out: it must be this alphabet and this length.
    const source = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'utils', 'linkCode.js'), 'utf8');
    expect(source).toContain(`/^[${L.ALPHABET}]{${L.LENGTH}}$/`);
  });

  test('is drawn with the system\'s random source', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'utils', 'linkCode.js'), 'utf8');
    expect(source).toContain('crypto.randomInt(');
    expect(source).not.toContain('Math.random');
  });
});

describe('reading what a person typed', () => {
  const code = 'AB2C-D3EF-G4HJ';

  test('a code as it is kept reads as itself, and a new code reads as itself', () => {
    expect(L.readLinkCode(code)).toBe(code);
    for (let i = 0; i < 50; i++) {
      const drawn = L.newLinkCode();
      expect(L.readLinkCode(drawn)).toBe(drawn);
    }
  });

  test('the case, the spaces and the dashes are not looked at', () => {
    for (const typed of ['ab2c-d3ef-g4hj', 'AB2CD3EFG4HJ', ' ab2c d3ef g4hj ', 'AB2-CD3-EFG-4HJ', 'a b 2 c d 3 e f g 4 h j', '--AB2CD3EFG4HJ--']) {
      expect(L.readLinkCode(typed)).toBe(code);
    }
  });

  test('anything else is not a code', () => {
    const not = ['', ' ', '-', 'AB2C-D3EF-G4H', 'AB2C-D3EF-G4HJK', 'AB2C-D3EF-G4H0', 'AB2C-D3EF-G4HI', 'AB2C-D3EF-G4HO', 'AB2C_D3EF_G4HJ',
      'AB2C.D3EF.G4HJ', 'AB2C-D3EF-G4HJ\n', 'ÀB2C-D3EF-G4HJ', `${' '.repeat(30)}AB2CD3EFG4HJ`, 'A'.repeat(41)];
    for (const typed of not) expect(L.readLinkCode(typed)).toBeNull();
    for (const typed of [undefined, null, 12, {}, ['AB2C-D3EF-G4HJ'], true]) expect(L.readLinkCode(typed)).toBeNull();
  });

  test('a very long text is refused without being read', () => {
    const started = process.hrtime.bigint();
    expect(L.readLinkCode('A'.repeat(5_000_000))).toBeNull();
    expect(Number(process.hrtime.bigint() - started) / 1e6).toBeLessThan(200);
  });
});
