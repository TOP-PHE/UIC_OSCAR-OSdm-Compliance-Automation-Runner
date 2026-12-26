// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * file-names.test.js — a download's file name starts with the company or
 * provider it is about (#1002).
 */

const { fileNamePrefix, fileNameFor, quotedFileName, MAX_PREFIX, MAX_QUOTED } = require('../../src/utils/fileNames');
const { SAMPLES } = require('../helpers/file-name-samples');

describe('the start of a file name', () => {
  test.each(SAMPLES)('%p gives %p', (name, prefix) => {
    expect(fileNamePrefix(name)).toBe(prefix);
  });

  test('60 characters at most, never ending with a dash', () => {
    const cut = fileNamePrefix(`${'a'.repeat(59)} b`);
    expect(cut).toBe('a'.repeat(59));
    expect(fileNamePrefix('x'.repeat(200))).toHaveLength(MAX_PREFIX);
  });

  test('always safe in a Content-Disposition header', () => {
    for (const [name] of SAMPLES) expect(fileNamePrefix(name)).toMatch(/^[A-Za-z0-9-]*$/);
  });

  test('a name with nothing left keeps the file name as it was', () => {
    expect(fileNameFor('Provider A', 'oscar-coverage-2026-10-27.xlsx')).toBe('Provider-A-oscar-coverage-2026-10-27.xlsx');
    expect(fileNameFor('日本', 'oscar-coverage-report-3.xlsx')).toBe('oscar-coverage-report-3.xlsx');
    expect(fileNameFor(null, 'x.md')).toBe('x.md');
  });

  test('linear on a long name', () => {
    const started = Date.now();
    fileNamePrefix('-é'.repeat(200000));
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

// #1722: a file name as it stands between the quotes of a Content-Disposition header.
describe('a file name in the quoted form', () => {
  test('the names OSCAR gives its downloads are unchanged', () => {
    for (const name of ['Provider-A-oscar-coverage-2026-10-27.xlsx', 'report_OTST_SALE_1ADT.html', 'acme-datafile.json', 'acme-configuration-2026-12-26.json',
      'oscar-reports-batch (3 of 12).zip', 'a b.c-d_e+f=g,h;i\'j']) {
      expect(quotedFileName(name)).toBe(name);
    }
  });

  test('a quote, a backslash, a line end, a control character and a character outside ASCII are each one underscore', () => {
    expect(quotedFileName('a"b')).toBe('a_b');
    expect(quotedFileName(String.raw`a\b`)).toBe('a_b');
    expect(quotedFileName('a\r\nb')).toBe('a__b');
    expect(quotedFileName('a\u0000b\u007fc')).toBe('a_b_c');
    expect(quotedFileName('Čé日.json')).toBe('___.json');
    expect(quotedFileName('x"; filename*=UTF-8\'\'y.html')).toBe('x_; filename*=UTF-8\'\'y.html');
  });

  test('what is left always fits between two quotes', () => {
    const every = Array.from({ length: 0x250 }, (_, code) => String.fromCodePoint(code)).join('');
    for (const name of [every, `"${every}"`, '\\"\\"', '\u2028\u2029\ufeff']) expect(quotedFileName(name)).toMatch(/^[\x20-\x21\x23-\x5B\x5D-\x7E]+$/);
  });

  test('200 characters at most; nothing, or blanks alone, is "download"', () => {
    expect(MAX_QUOTED).toBe(200);
    expect(quotedFileName('x'.repeat(500))).toBe('x'.repeat(200));
    for (const none of [undefined, null, '', '   ']) expect(quotedFileName(none)).toBe('download');
    expect(quotedFileName('  a.json ')).toBe('a.json');
    expect(quotedFileName(12)).toBe('12');
  });
});

