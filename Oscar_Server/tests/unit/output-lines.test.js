// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * The lines of a process's output, each one whole (worker/outputLines.js):
 * a piece of output ends anywhere, and a line is given once.
 */

const { lineFeeder, MAX_LINE_CHARS } = require('../../src/worker/outputLines');

function reader(max) {
  const lines = [];
  const feeder = max === undefined ? lineFeeder((line) => lines.push(line)) : lineFeeder((line) => lines.push(line), max);
  return { lines, feeder };
}

describe('a line is given once it is whole', () => {
  test('a line cut by the end of a piece waits for its end', () => {
    const { lines, feeder } = reader();
    feeder.write(Buffer.from('[WARNING] first ha'));
    expect(lines).toEqual([]);
    feeder.write(Buffer.from('lf\n[INFO] sec'));
    expect(lines).toEqual(['[WARNING] first half']);
    feeder.write(Buffer.from('ond\n'));
    expect(lines).toEqual(['[WARNING] first half', '[INFO] second']);
  });

  test('a line in three pieces is one line', () => {
    const { lines, feeder } = reader();
    for (const piece of ['a', 'b', 'c\n']) feeder.write(Buffer.from(piece));
    expect(lines).toEqual(['abc']);
  });

  test('the lines of one piece are given in order, an empty one as empty', () => {
    const { lines, feeder } = reader();
    feeder.write(Buffer.from('one\n\ntwo\nthree\n'));
    expect(lines).toEqual(['one', '', 'two', 'three']);
  });

  test('a piece that is only a line end ends the line held', () => {
    const { lines, feeder } = reader();
    feeder.write(Buffer.from('held'));
    feeder.write(Buffer.from('\n'));
    expect(lines).toEqual(['held']);
  });

  test('a piece given as text is read as one given as bytes', () => {
    const { lines, feeder } = reader();
    feeder.write('tex');
    feeder.write(Buffer.from('t and bytes\n'));
    expect(lines).toEqual(['text and bytes']);
  });

  test('a carriage return is the line\'s own: nothing is taken from a line', () => {
    const { lines, feeder } = reader();
    feeder.write(Buffer.from('windows\r\n'));
    expect(lines).toEqual(['windows\r']);
  });
});

describe('the end of the process', () => {
  test('a last line without a line end is given at the end, once', () => {
    const { lines, feeder } = reader();
    feeder.write(Buffer.from('whole\nlast words'));
    expect(lines).toEqual(['whole']);
    feeder.end();
    expect(lines).toEqual(['whole', 'last words']);
    feeder.end();
    expect(lines).toEqual(['whole', 'last words']);
  });

  test('nothing held, nothing given', () => {
    const { lines, feeder } = reader();
    feeder.write(Buffer.from('whole\n'));
    feeder.end();
    expect(lines).toEqual(['whole']);
  });

  test('a reader ended reads again from a line\'s start', () => {
    const { lines, feeder } = reader();
    feeder.write(Buffer.from('a'));
    feeder.end();
    feeder.write(Buffer.from('b\n'));
    expect(lines).toEqual(['a', 'b']);
  });
});

describe('a character cut by the end of a piece', () => {
  const bytes = Buffer.from('prix : 12 € payé\n', 'utf8');

  test('is read whole, wherever the cut falls', () => {
    for (let at = 1; at < bytes.length; at += 1) {
      const { lines, feeder } = reader();
      feeder.write(bytes.subarray(0, at));
      feeder.write(bytes.subarray(at));
      expect(lines).toEqual(['prix : 12 € payé']);
    }
  });

  test('byte by byte too', () => {
    const { lines, feeder } = reader();
    for (const byte of bytes) feeder.write(Buffer.from([byte]));
    expect(lines).toEqual(['prix : 12 € payé']);
  });

  test('left unfinished at the end, it is given as the replacement character', () => {
    const { lines, feeder } = reader();
    feeder.write(Buffer.from([0x61, 0xe2, 0x82]));
    feeder.end();
    expect(lines).toEqual(['a\ufffd']);
  });
});

describe('a line longer than the maximum', () => {
  test('is given at the maximum, and its rest is left out to its line end', () => {
    const { lines, feeder } = reader(10);
    feeder.write(Buffer.from('0123456789ABCDEF\nnext\n'));
    expect(lines).toEqual(['0123456789', 'next']);
  });

  test('alike when it comes in pieces: what follows the cut is never a line', () => {
    const { lines, feeder } = reader(10);
    feeder.write(Buffer.from('01234567'));
    expect(lines).toEqual([]);
    feeder.write(Buffer.from('89ABC'));
    expect(lines).toEqual(['0123456789']);
    feeder.write(Buffer.from('[WARNING] in the rest of the line'));
    feeder.write(Buffer.from(' still the rest\nnext'));
    expect(lines).toEqual(['0123456789']);
    feeder.write(Buffer.from(' line\n'));
    expect(lines).toEqual(['0123456789', 'next line']);
  });

  test('a line of the maximum exactly is whole', () => {
    const { lines, feeder } = reader(10);
    feeder.write(Buffer.from('0123456789'));
    expect(lines).toEqual([]);
    feeder.write(Buffer.from('\nnext\n'));
    expect(lines).toEqual(['0123456789', 'next']);
  });

  test('an output without a line end gives one line, and the end gives no other', () => {
    const { lines, feeder } = reader(10);
    for (let i = 0; i < 1000; i += 1) feeder.write(Buffer.from('xxxxxxx'));
    expect(lines).toEqual(['xxxxxxxxxx']);
    feeder.end();
    expect(lines).toEqual(['xxxxxxxxxx']);
    feeder.write(Buffer.from('after\n'));
    expect(lines).toEqual(['xxxxxxxxxx', 'after']);
  });

  test('a last line too long is given at the maximum', () => {
    const { lines, feeder } = reader(10);
    feeder.write(Buffer.from('whole\n0123456789'));
    feeder.end();
    expect(lines).toEqual(['whole', '0123456789']);
    const long = reader(10);
    long.feeder.write(Buffer.from('0123456789ABC'));
    long.feeder.end();
    expect(long.lines).toEqual(['0123456789']);
  });

  test('the maximum is a pipe\'s piece: a line that came whole comes whole', () => {
    expect(MAX_LINE_CHARS).toBe(64 * 1024);
    const { lines, feeder } = reader();
    feeder.write(Buffer.from(`${'x'.repeat(MAX_LINE_CHARS)}\n`));
    feeder.write(Buffer.from(`${'y'.repeat(MAX_LINE_CHARS + 5)}\nnext\n`));
    expect(lines.map((line) => line.length)).toEqual([MAX_LINE_CHARS, MAX_LINE_CHARS, 4]);
    expect(lines[2]).toBe('next');
  });
});

describe('what it is made with', () => {
  test('a function, and a maximum that is a whole number above zero', () => {
    expect(() => lineFeeder()).toThrow(TypeError);
    expect(() => lineFeeder('x')).toThrow(/onLine/);
    for (const max of [0, -1, 1.5, '10', null]) expect(() => lineFeeder(() => {}, max)).toThrow(/max/);
    expect(() => lineFeeder(() => {}, 1)).not.toThrow();
  });
});
