'use strict';

/**
 * reports/resultsParts.js (#221): the entries of a results file, found by
 * their bytes. What the reader gives is held to what JSON.parse gives of the
 * same file, whatever the number of bytes it looks at a time.
 */

const { layoutOf, spanReader, memberOf, ResultsFileError, MAX_ENTRY_BYTES } = require('../../src/reports/resultsParts');

// Every entry of the list at `at`, read `step` bytes at a time.
function entriesOf(text, at, step = 7, max = MAX_ENTRY_BYTES) {
  const buf = Buffer.from(text);
  const reader = spanReader(buf, at, max);
  const out = [];
  let calls = 0;
  while (!reader.done) {
    for (const [from, to] of reader.read(step)) out.push(JSON.parse(buf.toString('utf8', from, to)));
    if (++calls > buf.length + 2) throw new Error('the reader does not end');
  }
  return out;
}

const TRICKY = [
  'plain',
  '',
  'a "quoted" word',
  'brackets ] } [ { , inside',
  'a backslash \\ alone',
  'two backslashes \\\\ and a quote "',
  'ends with a backslash \\',
  '\\"',
  '\\\\\\"\\\\',
  'line\nbreak\ttab\r',
  'Zürich → Genève, 日本, 🚆',
  '\u0000\u001f control',
  'x'.repeat(300) + '"' + 'y'.repeat(300) + '\\' + 'z'.repeat(300),
  '\\"'.repeat(200),
  '\\'.repeat(101) + '"',
];

describe('the list of entries is found where the file holds it', () => {
  const entries = [{ name: 'one' }, { name: 'two' }];

  test('the layout the Bruno CLI writes: the first iteration\'s results', () => {
    const text = JSON.stringify([{ iterationIndex: 0, results: entries, summary: { total: 2 } }, { iterationIndex: 1, results: [{ name: 'other' }] }], null, 2);
    const layout = layoutOf(Buffer.from(text));
    expect(text[layout.at]).toBe('[');
    expect(entriesOf(text, layout.at)).toEqual(entries);
  });

  test.each([
    ['written on one line', JSON.stringify([{ iterationIndex: 0, results: entries }])],
    ['with other members before the results', JSON.stringify([{ summary: { results: 'not these', list: [1, { a: ']' }] }, note: 'x ] "results": [', results: entries }])],
    ['a list of entries', JSON.stringify(entries, null, 4)],
    ['an object with results', JSON.stringify({ summary: {}, results: entries }, null, 2)],
    ['an object with testResults', JSON.stringify({ testResults: entries })],
    ['an object with both: results', JSON.stringify({ testResults: [{ name: 'no' }], results: entries })],
    ['space around everything', ` \n\t[ \n { "iterationIndex" : 0 ,\r\n "results" :\n [ ${entries.map((e) => JSON.stringify(e)).join(' ,\n ')} ] } ] `],
  ])('%s', (_what, text) => {
    const layout = layoutOf(Buffer.from(text));
    expect(layout).not.toBeNull();
    expect(entriesOf(text, layout.at)).toEqual(entries);
  });

  test('a member\'s name is read as JSON reads it', () => {
    const text = '[ { "resul\\u0074s": [ {"name":"one"} ] } ]';
    expect(JSON.parse(text)[0].results).toHaveLength(1);
    expect(entriesOf(text, layoutOf(Buffer.from(text)).at)).toEqual([{ name: 'one' }]);
  });

  test('an empty list of results holds no entry', () => {
    const text = JSON.stringify([{ iterationIndex: 0, results: [] }]);
    expect(entriesOf(text, layoutOf(Buffer.from(text)).at)).toEqual([]);
  });

  test.each([
    ['an empty file', ''],
    ['an empty list', '[]'],
    ['a list of numbers', '[1, 2]'],
    ['a list of lists', '[[{"results":[]}]]'],
    ['a text', '"results"'],
    ['a number', '42'],
    ['an object without results', '{"summary":{}}'],
    ['results that are not a list', '[{"results":{"a":1}}]'],
    ['results that are null', '[{"results":null}]'],
    ['an object whose results are not a list', '{"results":"x","testResults":7}'],
    ['a byte order mark first', '﻿[{"results":[]}]'],
    ['an object that is not written as one', '[{results:[]}]'],
    ['a member without its value', '[{"results"'],
  ])('%s is not laid out as a list of entries', (_what, text) => {
    expect(layoutOf(Buffer.from(text))).toBeNull();
  });

  test('the list is looked for at the file\'s start only', () => {
    const far = JSON.stringify([{ padding: 'x'.repeat(5000), results: [{ name: 'one' }] }]);
    expect(layoutOf(Buffer.from(far), 1000)).toBeNull();
    expect(layoutOf(Buffer.from(far), 6000)).not.toBeNull();
    // A list of entries whose first one does not end in that much: not known.
    const longFirst = JSON.stringify([{ name: 'x'.repeat(5000) }, { name: 'two' }]);
    expect(layoutOf(Buffer.from(longFirst), 1000)).toBeNull();
    expect(layoutOf(Buffer.from(longFirst), 6000)).toEqual({ at: 0 });
  });

  test('memberOf tells a member that is absent from one it could not reach', () => {
    const buf = Buffer.from('{"a":[1,{"b":"}"}],"c":"x","d":3}');
    expect(buf[memberOf(buf, 0, 'c', buf.length).at]).toBe(0x22);
    expect(memberOf(buf, 0, 'zz', buf.length)).toEqual({ absent: true });
    expect(memberOf(buf, 0, 'c', 10)).toEqual({ unknown: true });
    expect(memberOf(Buffer.from('{}'), 0, 'a', 2)).toEqual({ absent: true });
    expect(memberOf(Buffer.from('{"a" 1}'), 0, 'b', 7)).toEqual({ unknown: true });
    expect(memberOf(Buffer.from('{"a":1 "b":2}'), 0, 'b', 13)).toEqual({ unknown: true });
    expect(memberOf(Buffer.from('{"a":tru'), 0, 'b', 8)).toEqual({ unknown: true });
  });

  test('memberOf reads an object written as one: a name, a colon, a value, a comma between two', () => {
    const member = (text, name, limit = text.length) => memberOf(Buffer.from(text), 0, name, limit);
    expect(member('{"a":1,"b":2}', 'b')).toEqual({ at: 11 });
    expect(member('{x":1,"b":2}', 'b')).toEqual({ unknown: true });
    expect(member('{"a"x1,"b":2}', 'b')).toEqual({ unknown: true });
    expect(member('{"a":"v"x"b":2}', 'b')).toEqual({ unknown: true });
    // A name or a value that does not close is not passed over.
    expect(member('{":1}', 'b')).toEqual({ unknown: true });
    expect(member('{"a":"}', 'b')).toEqual({ unknown: true });
    // A value that begins at the limit is not known yet.
    expect(member('{"a":1}', 'a', 5)).toEqual({ unknown: true });
    expect(member('{"a":1}', 'a', 6)).toEqual({ at: 5 });
  });
});

describe('the entries of a list are the ones JSON.parse gives', () => {
  const list = [
    ...TRICKY,
    ...TRICKY.map((text) => ({ [text]: text, nested: [text, { deep: [[text]] }] })),
    0, -1.5e10, true, false, null, [], {}, [[]], [{}], { a: {} },
  ];

  test.each([
    ['on one line', JSON.stringify(list)],
    ['indented by two', JSON.stringify(list, null, 2)],
    ['indented by a tab', JSON.stringify(list, null, '\t')],
  ])('%s, whatever the number of bytes read at a time', (_what, text) => {
    for (const step of [1, 2, 3, 5, 16, 47, 48, 49, 64, 1000, text.length * 4]) {
      expect(entriesOf(text, 0, step)).toEqual(list);
    }
  });

  test('a list drawn at random, read by steps drawn at random', () => {
    // A generator with a seed: the same lists at every run.
    let seed = 20261213;
    const next = (n) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    const value = (depth) => {
      const kind = next(depth > 3 ? 4 : 7);
      if (kind === 0) return TRICKY[next(TRICKY.length)];
      if (kind === 1) return next(1000) - 500;
      if (kind === 2) return [true, false, null][next(3)];
      if (kind === 3) return TRICKY[next(TRICKY.length)] + next(10);
      if (kind === 4) return Array.from({ length: next(4) }, () => value(depth + 1));
      return Object.fromEntries(Array.from({ length: next(4) }, (_, i) => [`${TRICKY[next(TRICKY.length)]}${i}`, value(depth + 1)]));
    };
    for (let round = 0; round < 60; round++) {
      const drawn = Array.from({ length: next(8) }, () => value(0));
      const text = JSON.stringify(drawn, null, [0, 1, 2, '\t'][next(4)]);
      expect(entriesOf(text, 0, 1 + next(90))).toEqual(drawn);
    }
  });

  test('the places are given once each, in the order of the file, and nothing after the list is read', () => {
    const text = '[ {"a":1} , "two", [3] ] trailing ] } , text';
    const buf = Buffer.from(text);
    const reader = spanReader(buf, 0);
    const first = reader.read(12);
    expect(first.map(([from, to]) => text.slice(from, to).trim())).toEqual(['{"a":1}']);
    expect(reader.done).toBe(false);
    const rest = reader.read(1000);
    expect(rest.map(([from, to]) => text.slice(from, to).trim())).toEqual(['"two"', '[3]']);
    expect(reader.done).toBe(true);
    expect(reader.read(1000)).toEqual([]);
  });

  test('an entry begins at its own first byte, and a list that holds space only has no entry', () => {
    expect(spanReader(Buffer.from('[ 1 , {"a":2} ]'), 0).read(100)).toEqual([[2, 4], [6, 14]]);
    const empty = spanReader(Buffer.from('[ \n ]'), 0);
    expect(empty.read(100)).toEqual([]);
    expect(empty.done).toBe(true);
  });

  test('a read looks at no more bytes than it is given', () => {
    const text = JSON.stringify(Array.from({ length: 50 }, (_, i) => ({ i })));
    const reader = spanReader(Buffer.from(text), 0);
    // 8 bytes an entry and its comma: 16 bytes end two entries at most.
    expect(reader.read(16).length).toBeLessThanOrEqual(2);
    const long = JSON.stringify(['x'.repeat(5000), 'y']);
    const slow = spanReader(Buffer.from(long), 0);
    let calls = 0;
    while (!slow.done) { slow.read(100); calls++; }
    expect(calls).toBeGreaterThanOrEqual(50);
  });
});

describe('a list that is not written as one stops the reading', () => {
  const failure = (text, step = 5, max = MAX_ENTRY_BYTES) => {
    try {
      entriesOf(text, 0, step, max);
    } catch (err) {
      return err;
    }
    return null;
  };

  test.each([
    ['an empty place between two entries', '[1,,2]'],
    ['an empty place first', '[,1]'],
    ['an empty place last', '[1,]'],
    ['only a comma', '[,]'],
  ])('%s', (_what, text) => {
    const err = failure(text);
    expect(err).toBeInstanceOf(ResultsFileError);
    expect(err.message).toBe('The results file holds a list with an empty place in it.');
  });

  test('a list closed as an object', () => {
    const err = failure('[1}');
    expect(err).toBeInstanceOf(ResultsFileError);
    expect(err.message).toBe('The results file is not written as a list of entries.');
  });

  test.each([
    ['cut in an entry', '[{"a":1},{"b":'],
    ['cut in a string', '[{"a":"text that does not en'],
    ['cut in a long string', `["${'x'.repeat(400)}`],
    ['cut after an escape', '["a\\'],
    ['cut between two entries', '[1, 2 '],
    ['never closed', '[[1,2],[3]'],
  ])('a file %s', (_what, text) => {
    for (const step of [1, 5, 1000]) {
      const err = failure(text, step);
      expect(err).toBeInstanceOf(ResultsFileError);
      expect(err.message).toBe('The results file ends before its list of entries does.');
    }
  });

  test('an entry longer than the longest read: when it ends, and before it does', () => {
    const text = JSON.stringify([{ a: 1 }, { long: 'x'.repeat(3 * 1048576) }, { b: 2 }]);
    const message = 'One request of the run holds more than 2 MB with its answer: a request that long is not read.';
    // Read in one go: the entry has ended.
    const whole = failure(text, text.length, 2 * 1048576);
    expect(whole).toBeInstanceOf(ResultsFileError);
    expect(whole.message).toBe(message);
    // Read a part at a time: stopped once it has passed the length, not at its end.
    const buf = Buffer.from(text);
    const reader = spanReader(buf, 0, 2 * 1048576);
    let looked = 0;
    let err = null;
    try {
      while (!reader.done) { reader.read(65536); looked += 65536; }
    } catch (e) { err = e; }
    expect(err).toBeInstanceOf(ResultsFileError);
    expect(err.message).toBe(message);
    expect(looked).toBeLessThan(2 * 1048576 + 3 * 65536);
    // At the length exactly, it is read.
    const fits = JSON.stringify(['x'.repeat(1000)]);
    expect(entriesOf(fits, 0, 100, 1002)).toEqual(['x'.repeat(1000)]);
    expect(failure(fits, 100, 1001)).toBeInstanceOf(ResultsFileError);
  });
});
