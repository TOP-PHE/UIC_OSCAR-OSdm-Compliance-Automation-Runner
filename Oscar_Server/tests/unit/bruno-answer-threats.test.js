// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * A provider's answer holding template text, markup meant to run in a
 * browser, or a redirect to a local or private address ends the run before
 * the next request, with one failed check and one "[INTRUSION]" line.
 */

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const LIB = path.join(__dirname, '../../../Bruno_Collection/library-bruno');
const T = require(path.join(LIB, 'answerThreats.js'));
const { referenceScriptReason } = require('../helpers/script-reason-reference');

const OPEN = '{' + '{';
const HANDLER = 'an event handler attribute in a tag';
const INTERNAL = 'a redirect to a loopback, private or link-local address';
const IN_BODY = 'the answer holds template text';
const IN_HEADER = 'a header of the answer holds template text';
const NOT_READ = 'the answer could not be read';

// Texts with "<", ">" or "on…=" that are no markup meant to run in a browser.
const ORDINARY = [
  'Paris <-> Lyon', 'a > b', 'a < b and c > d', 'price < 5 > 3', 'x<y', '<b>bold</b> text', '<br>',
  'Valid on <weekdays> only', 'Station "Bonn" one=1', '<a href="https://example.org/onwards">', '<p data-x=1>conditions</p>',
  'Carriage on the left = first class', 'refund <= 50% online=yes', '<<<<<<<<', '>>>>', '<', '',
];

// A JSON text with no "{{" in it, whose decoding holds template text.
const ENCODED = `{"zones":[{"id":"${'\\u007b'.repeat(2)}process.env.X}}"}]}`;
// A text written as a JSON string, so many times over.
const asJsonString = (text, times) => {
  let written = text;
  for (let i = 0; i < times; i++) written = JSON.stringify(written);
  return written;
};
// A value nested so many levels deep, arrays and objects in turn, around a leaf.
const nested = (levels, leaf) => {
  let value = leaf;
  for (let i = 0; i < levels; i++) value = i % 2 === 0 ? [value] : { next: value };
  return value;
};
const kindOf = (res) => { const threat = T.threatOf(res); return threat ? threat.kind : null; };
const saidOf = (res) => { const threat = T.threatOf(res); return threat ? threat.said : null; };

describe('holdsTemplate()', () => {
  test.each([
    [{ id: `${OPEN}process.env.OSCAR_RUN_SECRET}}` }, true],
    [`{"a":"x${OPEN}y"}`, true],
    [{ nested: [{ deep: `${OPEN}data_base_tmp}}` }] }, true],
    [Buffer.from(`${OPEN}a}}`), true],
    [{ id: 'BK-1', note: 'a {single} brace } {' }, false],
    ['', false], [null, false], [undefined, false],
  ])('%j → %s', (body, expected) => {
    expect(T.holdsTemplate(body)).toBe(expected);
  });
});

describe('scriptReason(): markup meant to run in a browser', () => {
  test.each([
    ['<img src=x onerror=alert(document.domain)>', HANDLER],
    ['<IMG SRC=x OnError = "alert(1)">', HANDLER],
    ['<svg/onload=alert(1)>', HANDLER],
    ['<svg><a onclick=x>', HANDLER],
    ['<body\tonpageshow=x', HANDLER],
    ['Zürich <script>alert(1)</script>', 'a script element'],
    ['<SCRIPT src="//x">', 'a script element'],
    ['<iframe src="https://example.org">', 'an iframe element'],
    ['go to javascript:alert(1)', 'a javascript: address'],
    [JSON.stringify({ summary: '<img src="x" onerror="alert(1)">' }), HANDLER],
  ])('%s → %s', (text, reason) => {
    expect(T.scriptReason(text)).toBe(reason);
  });

  test.each([
    ...ORDINARY,
    JSON.stringify({ description: 'Conditions: refund < 24h before departure, exchange > 1 day; Paris <-> Lyon' }),
  ])('ordinary text: %j', (text) => {
    expect(T.scriptReason(text)).toBe('');
    // #1560: in a body too, as a value, in a list and as a key.
    expect(T.threatOf({ status: 200, body: { description: text, list: [text, { [text]: text }] } })).toBeNull();
    expect(T.threatOf({ status: 200, body: text })).toBeNull();
  });

  test('linear in the size of the text', () => {
    const inputs = ['<a'.repeat(200000), '<a on'.repeat(100000), `<a ${'on'.repeat(200000)}`, `<${'a'.repeat(400000)}`, `< ${'on'.repeat(200000)}`, `<a ${' onx '.repeat(100000)}`];
    const started = Date.now();
    for (const text of inputs) expect(T.scriptReason(text)).toBe('');
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

// #1718: a tag is its first MAX_TAG characters at most, and its ">" is looked
// for there only.
describe('scriptReason(): a tag is read within its own length (#1718)', () => {
  const MAX_TAG = 1000;
  // "<a", spaces, then a handler whose "=" is the character number `at` of the tag.
  const handlerEndingAt = (at) => `<a${' '.repeat(at - 5)}onx=`;

  test('the helper puts the "=" where it says', () => {
    expect(handlerEndingAt(40).indexOf('=')).toBe(40);
    expect(handlerEndingAt(40)).toHaveLength(41);
  });

  test.each([
    ['its last character', MAX_TAG - 1, HANDLER],
    ['the character after its last', MAX_TAG, ''],
    ['well inside it', 500, HANDLER],
    ['well past it', 5000, ''],
  ])('a handler whose "=" is %s', (_where, at, reason) => {
    expect(T.scriptReason(handlerEndingAt(at))).toBe(reason);
    expect(T.scriptReason(`text ${handlerEndingAt(at)} more text>`)).toBe(reason);
    expect(T.scriptReason(handlerEndingAt(at))).toBe(referenceScriptReason(handlerEndingAt(at)));
  });

  test.each([
    ['a ">" before the handler ends the tag', '<a > onx=1', ''],
    ['a ">" after the handler does not', '<a onx=1 >', HANDLER],
    ['a "<" before the handler ends the tag', '<a < onx=1>', ''],
    ['the tag after an ended one is read', '<a > onx=1 <b onx=1>', HANDLER],
    ['a ">" far past the tag\'s length ends nothing', `<a onx=1${' '.repeat(3000)}>`, HANDLER],
    ['a ">" far past the tag\'s length, the handler past it too', `<a${' '.repeat(2000)}onx=1${' '.repeat(2000)}>`, ''],
    ['a ">" as the tag\'s last character', `<a${' '.repeat(MAX_TAG - 3)}> onx=1`, ''],
    ['a ">" as the character after its last', `<a${' '.repeat(MAX_TAG - 6)}onx=>`, HANDLER],
    ['no tag at all before a ">"', 'onx=1 >', ''],
  ])('%s', (_what, text, reason) => {
    expect(T.scriptReason(text)).toBe(reason);
    expect(referenceScriptReason(text)).toBe(reason);
  });

  // What the look passes over in its searches and copies, in characters: the
  // work it does, whatever the machine does beside.
  function charactersLookedAt(text) {
    const proto = String.prototype;
    const { indexOf, lastIndexOf, includes, slice, substring } = proto;
    let looked = 0;
    const from0 = (from, length) => Math.min(Math.max(Number(from) || 0, 0), length);
    proto.indexOf = function countedIndexOf(needle, from) {
      const at = indexOf.call(this, needle, from);
      looked += (at < 0 ? this.length : at + String(needle).length) - from0(from, this.length);
      return at;
    };
    proto.lastIndexOf = function countedLastIndexOf(...args) {
      looked += this.length;
      return lastIndexOf.apply(this, args);
    };
    proto.includes = function countedIncludes(needle, from) {
      const at = indexOf.call(this, needle, from);
      looked += (at < 0 ? this.length : at + String(needle).length) - from0(from, this.length);
      return at >= 0;
    };
    proto.slice = function countedSlice(...args) {
      const part = slice.apply(this, args);
      looked += part.length;
      return part;
    };
    proto.substring = function countedSubstring(...args) {
      const part = substring.apply(this, args);
      looked += part.length;
      return part;
    };
    let reason;
    try {
      reason = T.scriptReason(text);
    } finally {
      Object.assign(proto, { indexOf, lastIndexOf, includes, slice, substring });
    }
    return { looked, reason };
  }

  test('the count sees a search and a copy', () => {
    // Six searches for an element or a scheme over the 10 characters, one for
    // "<" and one for the next; the tag's length copied, its ">" looked for,
    // the tag up to it copied, and "on" looked for in that.
    const { looked, reason } = charactersLookedAt('<a href=x>');
    expect(reason).toBe('');
    expect(looked).toBe(6 * 10 + 1 + 9 + 10 + 10 + 9 + 9);
    expect('<a href=x>'.indexOf('h')).toBe(3);
  });

  // Texts with nothing to report, so that the look reads them to their end,
  // each made of `n` repeats.
  const SHAPES = {
    'unclosed tags': (n) => '<a'.repeat(n),
    'unclosed tags and one ">" at the very end': (n) => `${'<a'.repeat(n)}>`,
    'unclosed tags of the full length': (n) => `<a${' '.repeat(1200)}`.repeat(Math.ceil(n / 600)),
    'closed tags': (n) => '<a href="x">'.repeat(n),
    '"<" alone': (n) => '<'.repeat(n),
    'tags of "on" without "="': (n) => '<a on'.repeat(n),
    'one tag and "on" to the end': (n) => `<a ${'on'.repeat(n)}`,
    'handlers named without "=" past a ">"': (n) => `<a> ${' onx '.repeat(n)}`,
    'ordinary text': (n) => 'Paris <-> Lyon, a > b. '.repeat(n),
  };

  test.each(Object.keys(SHAPES))('the work grows as the text: %s', (shape) => {
    const perCharacter = [];
    for (const n of [2000, 8000, 32000]) {
      const text = SHAPES[shape](n);
      const { looked, reason } = charactersLookedAt(text);
      expect(reason).toBe('');
      perCharacter.push(looked / text.length);
    }
    // Six searches over the whole text, then each character passed over a few
    // times at most; the same at every size.
    for (const each of perCharacter) expect(each).toBeLessThan(12);
    expect(perCharacter[2]).toBeLessThan(perCharacter[0] * 1.1 + 0.1);
  });

  test('the former function looked at far more of such a text: the count tells them apart', () => {
    const text = '<a'.repeat(8000);
    const proto = String.prototype;
    const { indexOf } = proto;
    let looked = 0;
    proto.indexOf = function countedIndexOf(needle, from) {
      const at = indexOf.call(this, needle, from);
      looked += (at < 0 ? this.length : at + 1) - (from || 0);
      return at;
    };
    try { referenceScriptReason(text); } finally { proto.indexOf = indexOf; }
    expect(looked / text.length).toBeGreaterThan(1000);
  });

  // The same answers as the function of before, on texts drawn from the
  // pieces that make a tag, a handler, an element or an address, and around
  // the tag's length.
  test('the same answer as the former function on 30,000 drawn texts', () => {
    let seed = 1718;
    const random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    const below = (n) => Math.floor(random() * n);
    const pick = (list) => list[below(list.length)];
    const PIECES = ['<', '>', '<a', '<A', '<b ', '<img', '<svg/', ' on', 'on', 'ON', 'onx', 'onerror', '=', ' = ', '"', '\'', '/', ' ', '\t', '\n', '\f', 'a', 'x1', '<1', '<->', '</a>', '<a>', '<scr', 'ipt', 'javasc', 'ript:', 'é', 'İ', ' onx=', '"onx ="', '/ona\t=', ' onon=', '>on'];
    const RUNS = [() => 'a'.repeat(below(1200)), () => ' '.repeat(below(1200)), () => '<'.repeat(below(40)), () => '<a'.repeat(below(40)), () => ' '.repeat(990 + below(20)), () => ' onx'.repeat(below(300))];
    const drawn = () => {
      const parts = [];
      for (let i = 1 + below(pick([3, 8, 20, 60])); i > 0; i--) parts.push(random() < 0.15 ? pick(RUNS)() : pick(PIECES));
      return parts.join('');
    };
    const answers = {};
    const different = [];
    for (let i = 0; i < 30000; i++) {
      const text = drawn();
      const reason = T.scriptReason(text);
      answers[reason] = (answers[reason] || 0) + 1;
      if (reason !== referenceScriptReason(text)) different.push(text.slice(0, 120));
    }
    expect(different).toEqual([]);
    // The draw reaches each answer it can give.
    expect(answers[HANDLER]).toBeGreaterThan(1000);
    expect(answers['']).toBeGreaterThan(10000);
    expect(answers['a script element']).toBeGreaterThan(10);
    expect(answers['a javascript: address']).toBeGreaterThan(10);
  });
});

describe('redirectReason()', () => {
  test.each([
    [302, 'http://127.0.0.1:3001/data/x-datafile.json', INTERNAL],
    [301, 'http://localhost/x', INTERNAL],
    [307, 'https://api.localhost/x', INTERNAL],
    [302, 'http://10.1.2.3/', INTERNAL],
    [302, 'http://172.20.0.1/', INTERNAL],
    [302, 'http://192.168.1.1/', INTERNAL],
    [302, 'http://169.254.169.254/latest', INTERNAL],
    [302, 'http://0.0.0.0:3001/', INTERNAL],
    [302, 'http://[::1]:3001/', INTERNAL],
    [302, 'http://[::ffff:127.0.0.1]/', INTERNAL],
    [302, 'http://[fe80::1]/', INTERNAL],
    [302, 'http://[fd00::1]/', INTERNAL],
    [302, 'http://2130706433/', INTERNAL],
    [302, '//127.0.0.1/x', INTERNAL],
    [302, 'http://user@127.0.0.1/', INTERNAL],
    [302, 'file:///etc/hosts', 'a redirect to a file: address'],
    [303, 'javascript:alert(1)', 'a redirect to a javascript: address'],
  ])('%i %s', (status, location, reason) => {
    expect(T.redirectReason(status, location)).toBe(reason);
  });

  test.each([
    [302, 'https://osdm.example.org/bookings/1'], [302, '/bookings/1'], [302, ''], [304, 'http://127.0.0.1/'],
    [200, 'http://127.0.0.1/'], [201, 'http://localhost/bookings/1'], [302, 'http://172.32.0.1/'], [302, 'http://8.8.8.8/'],
  ])('%i %j is no threat', (status, location) => {
    expect(T.redirectReason(status, location)).toBe('');
  });

  test('without URL in the sandbox, the address is read by hand', () => {
    const saved = global.URL;
    try {
      global.URL = undefined;
      expect(T.redirectReason(302, 'http://user@127.0.0.1:3001/x?y#z')).toBe(INTERNAL);
      expect(T.redirectReason(302, 'http://[::1]:3001/')).toBe(INTERNAL);
      expect(T.redirectReason(302, 'https://osdm.example.org/b')).toBe('');
      expect(T.redirectReason(302, 'gopher:x')).toBe('a redirect to a gopher: address');
    } finally { global.URL = saved; }
  });
});

describe('the body is read as a script reads it (#1560)', () => {
  test.each([100, 5000, 20000])('a body nested %i levels deep is read like any other', (levels) => {
    expect(kindOf({ status: 200, body: { id: `${OPEN}a}}`, deep: nested(levels, 'x') } })).toBe('template');
    expect(kindOf({ status: 200, body: { deep: nested(levels, 'x'), id: `${OPEN}a}}` } })).toBe('template');
    expect(kindOf({ status: 200, body: nested(levels, `${OPEN}a}}`) })).toBe('template');
    expect(kindOf({ status: 200, body: nested(levels, { [`${OPEN}a}}`]: 1 }) })).toBe('template');
    expect(kindOf({ status: 200, body: nested(levels, '<script>x</script>') })).toBe('script');
    expect(T.threatOf({ status: 200, body: nested(levels, 'Paris <-> Lyon') })).toBeNull();
    expect(T.threatOf({ status: 200, body: { deep: nested(levels, 1), id: 'BK-1' } })).toBeNull();
  });

  test('a value that holds itself ends, and is read once', () => {
    const body = { id: 'BK-1', list: [] };
    body.self = body;
    body.list.push(body, body.list);
    expect(T.threatOf({ status: 200, body })).toBeNull();
    body.list.push({ note: `${OPEN}a}}` });
    expect(kindOf({ status: 200, body })).toBe('template');
  });

  test('keys are read as values are; numbers, booleans and null hold no text', () => {
    expect(T.holdsTemplate({ [`${OPEN}a}}`]: 1 })).toBe(true);
    expect(T.holdsTemplate({ list: [{ [`x${OPEN}`]: null }] })).toBe(true);
    expect(T.holdsScript({ '<script>': true })).toBe(true);
    expect(T.threatOf({ status: 200, body: { a: 1, b: true, c: null, d: [0, false, 2.5], e: {} } })).toBeNull();
    for (const body of [0, 7, true, false, null, undefined, [], {}]) expect(T.threatOf({ status: 200, body })).toBeNull();
  });

  test('strings are read in the order of the answer, a key before its value', () => {
    expect(T.holdsScript({ a: '<img', b: 'onerror=x' })).toBe(true);
    expect(T.holdsScript({ b: 'onerror=x', a: '<img' })).toBe(false);
    expect(T.holdsScript(['<img', 'onerror=x'])).toBe(true);
    expect(T.holdsScript(['onerror=x', '<img'])).toBe(false);
    expect(T.holdsScript([['<img'], { b: ['onerror=x'] }])).toBe(true);
    expect(T.holdsScript([{ b: ['onerror=x'] }, ['<img']])).toBe(false);
    expect(T.holdsScript({ '<img': 'onerror=x' })).toBe(true);
    expect(T.holdsScript({ 'onerror=x': '<img' })).toBe(false);
  });

  test('two strings are two texts: what ends one and starts the next is not one text', () => {
    expect(T.threatOf({ status: 200, body: { a: 'x{', b: '{y}}' } })).toBeNull();
    expect(T.threatOf({ status: 200, body: ['{', '{', { '{': '{' }] })).toBeNull();
    expect(T.threatOf({ status: 200, body: ['java', 'script:x', '<scr', 'ipt>'] })).toBeNull();
    // As in the JSON text of the answer: a name in one string and "=" at the start of the next are no attribute.
    expect(T.threatOf({ status: 200, body: { a: '<b one', b: '=1', '<i on': '=2' } })).toBeNull();
    expect(T.threatOf({ status: 200, body: { a: '<b onclick', b: '=1' } })).toBeNull();
    expect(T.threatOf({ status: 200, body: ['<b onclick', '=1', '<i onload', ['=2']] })).toBeNull();
    expect(kindOf({ status: 200, body: ['<b onclick=1'] })).toBe('script');
  });

  test('a string is read as it is, nothing escaped', () => {
    for (const space of ['\n', '\t', '\r', '\f', ' ']) {
      expect(T.scriptReason(`<img${space}onerror=alert(1)>`)).toBe(HANDLER);
      expect(kindOf({ status: 200, body: { trips: [{ summary: `<img${space}onerror=alert(1)>` }] } })).toBe('script');
    }
    expect(kindOf({ status: 200, body: { summary: '<img src="x"onerror="alert(1)">' } })).toBe('script');
    expect(kindOf({ status: 200, body: { summary: 'a "quoted" \\ text', id: `"${OPEN}"` } })).toBe('template');
  });

  describe('bytes are read as the text they are', () => {
    const bytesOf = (text) => new Uint8Array(Buffer.from(text, 'utf8'));
    const forms = (text) => {
      const bytes = bytesOf(text);
      const elsewhere = vm.runInNewContext(`new ArrayBuffer(${bytes.length})`);
      new Uint8Array(elsewhere).set(bytes);
      const viewElsewhere = vm.runInNewContext(`new Uint8Array(${bytes.length})`);
      viewElsewhere.set(bytes);
      return {
        'a Buffer': Buffer.from(text, 'utf8'),
        'a Uint8Array': bytes,
        'a Uint16Array': new Uint16Array(bytes.buffer),
        'a DataView': new DataView(bytes.buffer),
        'an ArrayBuffer': bytes.buffer,
        'an ArrayBuffer made in another context': elsewhere,
        'a Uint8Array made in another context': viewElsewhere,
      };
    };
    const TEMPLATE = `Z${String.fromCodePoint(0xFC)}rich ${OPEN}ab}}`; // 16 bytes
    const PLAIN = `Z${String.fromCodePoint(0xFC)}rich {ab} <-> x`;

    test.each(Object.keys(forms(TEMPLATE)))('%s', (form) => {
      expect(Buffer.byteLength(TEMPLATE) % 2).toBe(0);
      expect(T.holdsTemplate(forms(TEMPLATE)[form])).toBe(true);
      expect(kindOf({ status: 200, body: forms(TEMPLATE)[form] })).toBe('template');
      expect(kindOf({ status: 200, body: { document: [forms(TEMPLATE)[form]] } })).toBe('template');
      expect(kindOf({ status: 200, body: forms('<script>x()</script>')[form] })).toBe('script');
      expect(T.threatOf({ status: 200, body: forms(PLAIN)[form] })).toBeNull();
      expect(T.threatOf({ status: 200, body: { document: forms(PLAIN)[form] } })).toBeNull();
    });

    test('a text of several bytes a character is read as text', () => {
      const text = `${String.fromCodePoint(0x5B57)}${OPEN}${String.fromCodePoint(0x1F686)}}}`;
      expect(T.holdsTemplate(bytesOf(text))).toBe(true);
      // "<" then "script" as two-byte characters of another alphabet: no markup.
      expect(T.holdsScript(bytesOf(`<${String.fromCodePoint(0x73, 0x441, 0x72, 0x69, 0x70, 0x74)}>`))).toBe(false);
    });

    // A view shows a part of its buffer: that part is the answer, nothing else.
    const whole = bytesOf(`${OPEN}a}}plain${OPEN}b}}`);
    const part = (from, length) => new Uint8Array(whole.buffer, from, length);
    const partsRead = () => [part(0, 5), part(5, 5), part(10, 5), part(4, 6), part(5, 7)].map((view) => T.holdsTemplate(view));

    test('a view is read from its own first byte to its own last', () => {
      expect(partsRead()).toEqual([true, false, true, false, true]);
      expect(T.holdsTemplate(new DataView(whole.buffer, 5, 5))).toBe(false);
      expect(T.holdsTemplate(whole.buffer)).toBe(true);
    });

    // The bytes of a JSON text after a byte order mark: read as UTF-8, the mark is no part of the text.
    const marked = () => new Uint8Array([0xEF, 0xBB, 0xBF, ...Buffer.from(ENCODED)]);

    test('bytes are UTF-8 text: a byte order mark before a JSON text is no part of it', () => {
      expect(kindOf({ status: 200, body: marked() })).toBe('template');
      expect(kindOf({ status: 200, body: marked().buffer })).toBe('template');
      expect(T.threatOf({ status: 200, body: new Uint8Array([0xEF, 0xBB, 0xBF, ...Buffer.from('{"id":"BK-1"}')]) })).toBeNull();
    });

    test('an object that only looks like bytes is read as the object it is', () => {
      const note = `${OPEN}a}}`;
      const lookAlikes = [
        { byteLength: 16, note },
        { byteLength: 16, byteOffset: 0, buffer: new ArrayBuffer(16), note },
        { [Symbol.toStringTag]: 'ArrayBuffer', byteLength: 16, note },
        { [Symbol.toStringTag]: 'Uint8Array', length: 16, note },
        Object.assign(Object.create(ArrayBuffer.prototype), { note }),
      ];
      for (const body of lookAlikes) {
        expect(kindOf({ status: 200, body })).toBe('template');
        expect(kindOf({ status: 200, body: { list: [body] } })).toBe('template');
      }
      expect(T.threatOf({ status: 200, body: { byteLength: 16, byteOffset: 0, note: 'plain' } })).toBeNull();
      // An ArrayBuffer of no byte is bytes still: it holds nothing.
      expect(T.threatOf({ status: 200, body: new ArrayBuffer(0) })).toBeNull();
    });

    test('without TextDecoder in the sandbox, bytes are read with Buffer', () => {
      const saved = global.TextDecoder;
      try {
        global.TextDecoder = undefined;
        expect(partsRead()).toEqual([true, false, true, false, true]);
        expect(T.holdsTemplate(bytesOf(TEMPLATE))).toBe(true);
        expect(kindOf({ status: 200, body: marked() })).toBe('template');
        expect(T.threatOf({ status: 200, body: bytesOf(PLAIN) })).toBeNull();
      } finally { global.TextDecoder = saved; }
    });

    test('without Buffer in the sandbox, bytes are read with TextDecoder', () => {
      const saved = global.Buffer;
      const [held, plain, parts] = [bytesOf(TEMPLATE), bytesOf(PLAIN), [part(0, 5), part(5, 5), part(5, 7)]];
      let read;
      try {
        global.Buffer = undefined;
        read = [T.holdsTemplate(held), T.threatOf({ status: 200, body: plain }), parts.map((view) => T.holdsTemplate(view))];
      } finally { global.Buffer = saved; }
      expect(read).toEqual([true, null, [true, false, true]]);
    });

    test('with neither, bytes cannot be read: the look fails', () => {
      const saved = [global.TextDecoder, global.Buffer];
      const bytes = bytesOf(PLAIN);
      try {
        global.TextDecoder = undefined;
        global.Buffer = undefined;
        expect(() => T.threatOf({ status: 200, body: bytes })).toThrow();
        expect(T.threatOf({ status: 200, body: PLAIN })).toBeNull();
      } finally { [global.TextDecoder, global.Buffer] = saved; }
    });
  });

  test('linear in the size of the answer', () => {
    const offers = [];
    for (let i = 0; i < 30000; i++) offers.push({ offerId: `0f${i}`, summary: 'Paris <-> Lyon, second class <b', parts: [{ id: `p${i}`, refs: ['a', 'b'], price: { amount: i } }] });
    const wide = { offers };
    const deep = nested(400000, 'x');
    const text = JSON.stringify(wide);
    const started = Date.now();
    for (const body of [wide, deep, text, asJsonString(text, 3), Buffer.from(text), '['.repeat(400000), `"${'\\"'.repeat(200000)}`]) {
      expect(T.threatOf({ status: 200, headers: { 'content-type': 'application/json' }, body })).toBeNull();
    }
    expect(Date.now() - started).toBeLessThan(4000);
  });
});

describe('a text body is read as what it decodes to (#1560)', () => {
  test('the text itself holds no template text, its decoding does', () => {
    expect(ENCODED).not.toContain(OPEN);
    expect(JSON.parse(ENCODED).zones[0].id).toBe(`${OPEN}process.env.X}}`);
  });

  test.each([
    ['a JSON text', ENCODED],
    ['a JSON text written as a JSON string', asJsonString(ENCODED, 1)],
    ['the same, twice over', asJsonString(ENCODED, 2)],
    ['the same, three times over', asJsonString(ENCODED, 3)],
    ['a JSON text after a byte order mark', String.fromCodePoint(0xFEFF) + ENCODED],
    ['a JSON text with spaces around it', ` \n${ENCODED}\t `],
    ['a JSON text as bytes', Buffer.from(ENCODED)],
    ['a JSON string as bytes', new Uint8Array(Buffer.from(asJsonString(ENCODED, 2)))],
    ['a list of one JSON text', [ENCODED]],
    ['a JSON string of template text', `"${'\\u007b'.repeat(2)}x}}"`],
  ])('%s', (_what, body) => {
    expect(JSON.stringify(typeof body === 'string' ? body : [...body].join())).not.toContain(OPEN);
    expect(T.threatOf({ status: 200, body })).toEqual({ kind: 'template', reason: 'template text', said: IN_BODY });
  });

  test('a text is decoded four times, no more', () => {
    expect(kindOf({ status: 200, body: asJsonString(ENCODED, 3) })).toBe('template');
    expect(T.threatOf({ status: 200, body: asJsonString(ENCODED, 4) })).toBeNull();
    expect(T.threatOf({ status: 200, body: asJsonString(ENCODED, 9) })).toBeNull();
  });

  test('markup meant to run in a browser is found in a decoding too; template text comes first', () => {
    const markup = `{"summary":"${'\\u003c'}script>x()${'\\u003c'}/script>"}`;
    expect(markup).not.toContain('<');
    expect(T.scriptReason(markup)).toBe('');
    expect(T.threatOf({ status: 200, body: markup })).toEqual({ kind: 'script', reason: 'a script element', said: 'the answer holds a script element' });
    expect(kindOf({ status: 200, body: asJsonString(markup, 2) })).toBe('script');
    // The first markup found is the one said, whatever a later decoding holds.
    const both = asJsonString(`{"a":"${'\\u003c'}iframe>"}`, 1);
    expect(T.threatOf({ status: 200, body: `<script> ${both}` })).toEqual(expect.objectContaining({ kind: 'script', reason: 'a script element' }));
    expect(T.threatOf({ status: 200, body: JSON.stringify(`<embed> ${both}`) })).toEqual(expect.objectContaining({ reason: 'an embed element' }));
    // #1614: a member that is a JSON text is read decoded too, and template text comes first.
    expect(kindOf({ status: 200, body: `{"a":"<script>","b":${JSON.stringify(ENCODED)}}` })).toBe('template');
    expect(kindOf({ status: 200, body: `{"a":"<script>","b":${JSON.stringify('{"id":"BK-1"}')}}` })).toBe('script');
    expect(kindOf({ status: 200, body: JSON.stringify(`<script> ${OPEN}`) })).toBe('template');
    expect(kindOf({ status: 200, body: JSON.stringify(JSON.stringify({ a: '<script>', b: OPEN })) })).toBe('template');
    // Markup in the text, template text in what it decodes to: template text is said.
    const later = `{"a":"<script>","b":"${'\\u007b'.repeat(2)}x}}"}`;
    expect(later).not.toContain(OPEN);
    expect(T.scriptReason(later)).toBe('a script element');
    expect(kindOf({ status: 200, body: later })).toBe('template');
    expect(kindOf({ status: 200, body: asJsonString(later, 2) })).toBe('template');
  });

  test('markup found in a text is not forgotten when what the text decodes to holds none', () => {
    // A name written twice: the decoding keeps the last value, the text holds both.
    const twice = '{"a":"<embed>","a":"x"}';
    expect(JSON.parse(twice)).toEqual({ a: 'x' });
    expect(T.threatOf({ status: 200, body: twice })).toEqual({ kind: 'script', reason: 'an embed element', said: 'the answer holds an embed element' });
    expect(T.threatOf({ status: 200, body: asJsonString(twice, 2) })).toEqual(expect.objectContaining({ kind: 'script', reason: 'an embed element' }));
    expect(T.threatOf({ status: 200, body: '{"a":"y","a":"x"}' })).toBeNull();
  });

  test.each([
    'plain text, not JSON', 'Paris <-> Lyon', '"Paris <-> Lyon, plain words"', asJsonString('plain words {single} braces', 4),
    '5', '-1.5e3', 'true', 'false', 'null', '[]', '{}', '""', '[1,[2,[3]]]', '{"id":"BK-1","note":"a {single} brace } {"}',
    asJsonString('{"id":"BK-1","list":["a",{"b":"c"}]}', 3), '{"id":"BK-1"', '{id:1}', '\\u007b\\u007b', String.fromCodePoint(0xFEFF), '',
  ])('a text that holds none, decoded or not: %j', (body) => {
    expect(T.threatOf({ status: 200, body })).toBeNull();
    expect(T.threatOf({ status: 200, body: Buffer.from(body) })).toBeNull();
  });

  test('a decoding that fails for another reason than the text not being JSON is a failed look', () => {
    const parse = jest.spyOn(JSON, 'parse');
    try {
      parse.mockImplementation(() => { throw new RangeError('too much'); });
      expect(() => T.threatOf({ status: 200, body: '{"a":"plain text"}' })).toThrow(RangeError);
      expect(() => T.threatOf({ status: 200, body: { note: '["plain text"]' } })).toThrow(RangeError);
      parse.mockImplementation(() => { const error = new Error('not JSON'); error.name = 'SyntaxError'; throw error; });
      expect(T.threatOf({ status: 200, body: '{"a":"plain text"}' })).toBeNull();
      expect(T.threatOf({ status: 200, body: { note: '["plain text"]' } })).toBeNull();
    } finally { parse.mockRestore(); }
  });
});

describe('a string of an answer is read as what it decodes to (#1614)', () => {
  // A JSON string of template text: no "{{" in it, its decoding holds one.
  const QUOTED = `"${'\\u007b'.repeat(2)}x}}"`;
  // A JSON text inside a JSON text, so many times over, around a leaf text.
  const within = (levels, leaf) => {
    let text = leaf;
    for (let i = 0; i < levels; i++) text = JSON.stringify(i % 2 === 0 ? { next: text } : [text]);
    return text;
  };

  test.each([
    ['a member that is a JSON text', { offerId: 'OF-1', note: ENCODED }],
    ['a member that is a JSON text written as a JSON string', { note: asJsonString(ENCODED, 1) }],
    ['the same, three times over', { note: asJsonString(ENCODED, 3) }],
    ['an entry of a list that is a JSON text', { offers: [{ offerId: 'OF-1' }, ENCODED] }],
    ['a JSON text that is the only entry of a list among other lists', [['a'], [ENCODED], ['b']]],
    ['a key that is a JSON text', { id: 'BK-1', [ENCODED]: 1 }],
    ['a JSON text in a member of a member, however deep', { trips: [{ legs: [{ notes: [{ text: ENCODED }] }] }] }],
    ['a JSON text a thousand levels deep', nested(1000, ENCODED)],
    ['a JSON text with spaces around it in a member', { note: ` \n\t${ENCODED}\r ` }],
    ['a JSON text after a byte order mark in a member', { note: String.fromCodePoint(0xFEFF) + ENCODED }],
    ['a member that is a JSON string', { note: QUOTED }],
    ['a member that is a JSON list of one string', { note: `[${QUOTED}]` }],
    ['a JSON text among other members that are JSON too', { a: '{"id":"BK-1"}', b: '[1,2,3]', c: ENCODED, d: '"words"' }],
    ['a JSON text inside a JSON text in a member', { note: JSON.stringify({ id: 'BK-1', inner: ENCODED }) }],
    ['a member that is a JSON text, in a text body', JSON.stringify({ note: ENCODED })],
    ['a member that is a JSON text, in a body of bytes', Buffer.from(JSON.stringify({ list: [ENCODED] }))],
  ])('%s is read as what it decodes to', (_what, body) => {
    expect(JSON.stringify(Buffer.isBuffer(body) ? body.toString() : body)).not.toContain(OPEN);
    expect(T.threatOf({ status: 200, body })).toEqual({ kind: 'template', reason: 'template text', said: IN_BODY });
  });

  test('a string is decoded four levels from the body, no more: in an object as in a text body', () => {
    expect(QUOTED).not.toContain(OPEN);
    expect(JSON.parse(QUOTED)).toBe(`${OPEN}x}}`);
    // QUOTED is one decoding from its template text: `levels` more around it.
    for (const levels of [0, 1, 2, 3]) {
      expect(kindOf({ status: 200, body: { note: within(levels, QUOTED) } })).toBe('template');
      expect(kindOf({ status: 200, body: within(levels, QUOTED) })).toBe('template');
      expect(kindOf({ status: 200, body: { note: asJsonString(QUOTED, levels) } })).toBe('template');
    }
    for (const levels of [4, 5, 9]) {
      expect(T.threatOf({ status: 200, body: { note: within(levels, QUOTED) } })).toBeNull();
      expect(T.threatOf({ status: 200, body: within(levels, QUOTED) })).toBeNull();
      expect(T.threatOf({ status: 200, body: { note: asJsonString(QUOTED, levels) } })).toBeNull();
    }
  });

  test('markup meant to run in a browser is found in what a string decodes to; template text comes first', () => {
    const markup = `{"summary":"${'\\u003c'}script>x()${'\\u003c'}/script>"}`;
    expect(markup).not.toContain('<');
    expect(T.threatOf({ status: 200, body: { offers: [{ note: markup }] } }))
      .toEqual({ kind: 'script', reason: 'a script element', said: 'the answer holds a script element' });
    expect(kindOf({ status: 200, body: { note: asJsonString(markup, 2) } })).toBe('script');
    expect(kindOf({ status: 200, body: { a: markup, b: ENCODED } })).toBe('template');
    expect(kindOf({ status: 200, body: { a: ENCODED, b: markup } })).toBe('template');
    // The first markup found is the one said, whatever a later string or decoding holds.
    expect(T.threatOf({ status: 200, body: { a: '<embed>', b: markup } })).toEqual(expect.objectContaining({ reason: 'an embed element' }));
  });

  test('each string is decoded by itself: two strings are no JSON text together', () => {
    expect(T.threatOf({ status: 200, body: [`["${'\\u007b'.repeat(2)}x}}`, 'y"]'] })).toBeNull();
    expect(T.threatOf({ status: 200, body: { a: `{"a":"${'\\u007b'}`, b: `${'\\u007b'}x}}"}` } })).toBeNull();
    expect(T.threatOf({ status: 200, body: { a: '["{"]', b: '["{"]' } })).toBeNull();
    expect(T.threatOf({ status: 200, body: { note: '["{","{x}}"]' } })).toBeNull();
  });

  test.each([
    '{"id":"BK-1","list":["a",{"b":"c"}]}', '[1,[2,[3]]]', '[]', '{}', '""', '"Paris <-> Lyon, plain words"',
    '{"note":"a {single} brace } {"}', '["<b>bold</b> text","a > b"]', asJsonString('{"id":"BK-1"}', 9),
    '[x]', '{a}', '{id:1}', '"', '[', '{', '{"id":"BK-1"', '"open', 'closed"', '[1,2', '5', '-1.5e3', 'true', 'null',
    ' ', '', String.fromCodePoint(0xFEFF), '{ }', '[ ]', '\\u007b\\u007b', '{\\u007b', 'PT1H', '2026-12-14T10:00:00+01:00',
  ])('a member that holds none, decoded or not: %j', (text) => {
    expect(T.threatOf({ status: 200, body: { offerId: 'OF-1', note: text, list: [text], [text]: 1 } })).toBeNull();
  });

  test('only a text that starts and ends as an object, a list or a string in JSON is given to the decoder', () => {
    const parse = jest.spyOn(JSON, 'parse');
    try {
      const calls = (body) => { parse.mockClear(); T.threatOf({ status: 200, body }); return parse.mock.calls.length; };
      expect(calls({ a: 'plain', b: '5', c: 'true', d: 'null', e: '[', f: '{"a"', g: '"', h: '', i: ' ', j: '-1', k: '{"a":1]', l: '[1}' })).toBe(0);
      expect(calls('plain text')).toBe(0);
      expect(calls(['x'.repeat(100000), `[${'x'.repeat(100000)}`, `${'x'.repeat(100000)}]`])).toBe(0);
      expect(calls({ a: '[1]' })).toBe(1);
      expect(calls({ a: '[x]', b: '{y}', c: '"z"' })).toBe(3);
      expect(calls({ a: ' \n[1]\t' })).toBe(1);
    } finally { parse.mockRestore(); }
  });

  test('a value that a decoding holds twice, or that holds itself, is read and ends', () => {
    const same = '{"id":"BK-1"}';
    expect(T.threatOf({ status: 200, body: { a: same, b: same, c: [same, same] } })).toBeNull();
    const body = { id: 'BK-1', note: ENCODED };
    body.self = body;
    expect(kindOf({ status: 200, body })).toBe('template');
  });

  test('linear in the size of the answer, whatever its strings decode to', () => {
    const inner = JSON.stringify({ offerId: '0F-1', summary: 'Paris <-> Lyon, second class <b', parts: [{ id: 'p1', refs: ['a', 'b'], price: { amount: 1 } }] });
    const members = [];
    // Sized for a machine that measures its coverage: a few hundred
    // milliseconds here, seconds there, and far more for a look whose work
    // grows faster than the answer.
    for (let i = 0; i < 2000; i++) members.push({ id: `i${i}`, text: inner, twice: JSON.stringify(inner), list: '[1,2,3]', open: '[x]', brace: '{a}', quoted: '"q"' });
    const offers = [];
    for (let i = 0; i < 7500; i++) offers.push({ offerId: `0f${i}`, summary: 'Paris <-> Lyon, second class <b', parts: [{ id: `p${i}`, refs: ['a', 'b'], price: { amount: i } }] });
    const text = JSON.stringify({ offers });
    const started = Date.now();
    for (const body of [
      { members },
      { note: text }, { note: asJsonString(text, 3) }, { note: within(4, text) },
      Array.from({ length: 5000 }, () => '[x]'), Array.from({ length: 25000 }, () => '['),
      { note: `${'['.repeat(50000)}"x"${']'.repeat(50000)}` }, { note: `[${'x'.repeat(1000000)}]` }, { note: `"${'\\"'.repeat(125000)}"` },
      { note: ' '.repeat(1000000) }, { note: `[${' '.repeat(1000000)}` },
    ]) {
      expect(T.threatOf({ status: 200, headers: { 'content-type': 'application/json' }, body })).toBeNull();
    }
    expect(Date.now() - started).toBeLessThan(6000);
  });

  test('the look calls no function of its own from itself', () => {
    const source = fs.readFileSync(path.join(LIB, 'answerThreats.js'), 'utf8');
    for (const name of ['lookAtBody', 'pushDecodings', 'decodedOf', 'readsAsJson', 'stringsIn']) {
      const from = source.indexOf(`function ${name}(`);
      expect(from).toBeGreaterThan(-1);
      const body = source.slice(from + `function ${name}(`.length, source.indexOf('\n}\n', from));
      expect(body).not.toContain(`${name}(`);
      expect(body).not.toContain('lookAtBody(');
      expect(body).not.toContain('threatOf(');
    }
    // No level of decoding is a call inside a call: a text nested as deep as a body may be is read.
    expect(kindOf({ status: 200, body: { note: `${'['.repeat(100000)}${QUOTED}${']'.repeat(100000)}` } })).toBe('template');
  });
});

describe('template text in a header (#1560)', () => {
  const template = { kind: 'template', reason: 'template text in a header', said: IN_HEADER };
  class Headers {
    constructor(values) { Object.assign(this, values); }

    get(name) { return this[name]; }
  }

  test.each([
    ['a value', { 'content-type': `application/json; x=${OPEN}process.env.X}}` }],
    ['a value, whatever the header', { 'x-request-id': `${OPEN}a}}`, 'content-type': 'application/json' }],
    ['a name', { [`x-${OPEN}a}}`]: '1' }],
    ['one of several values', { 'set-cookie': ['a=1', `b=${OPEN}c}}`] }],
    ['a value that is not text', { 'x-meta': { note: [`${OPEN}a}}`] } }],
    ['headers that are an object of the engine', new Headers({ 'content-type': 'application/json', etag: `"${OPEN}a}}"` })],
    ['headers given as a list', [{ name: 'ETag', value: `${OPEN}a}}` }]],
    ['headers given as text', `ETag: ${OPEN}a}}`],
  ])('%s', (_what, headers) => {
    expect(T.threatOf({ status: 200, headers, body: { id: 'BK-1' } })).toEqual(template);
    expect(T.threatOf({ getStatus: () => 200, getHeaders: () => headers, getBody: () => ({ id: 'BK-1' }) })).toEqual(template);
    expect(T.threatOf({ status: 204, headers })).toEqual(template);
  });

  test('getHeaders() is read when the answer has it, headers otherwise', () => {
    const clean = { 'content-type': 'application/json' };
    const held = { etag: `${OPEN}a}}` };
    expect(T.threatOf({ getHeaders: () => held, headers: clean, body: {} })).toEqual(template);
    expect(T.threatOf({ getHeaders: () => clean, headers: held, body: {} })).toBeNull();
    expect(T.threatOf({ getHeaders: 'not a function', headers: held, body: {} })).toEqual(template);
  });

  test('a Location that holds template text is refused, redirect or not', () => {
    expect(T.threatOf({ status: 201, headers: { Location: `/bookings/${OPEN}a}}` }, body: {} })).toEqual(template);
    expect(T.threatOf({ status: 302, headers: { Location: `https://osdm.example.org/${OPEN}a}}` }, body: '' })).toEqual(template);
    // A redirect to a private address is said first.
    expect(kindOf({ status: 302, headers: { Location: 'http://127.0.0.1/', etag: `${OPEN}a}}` }, body: `${OPEN}` })).toBe('redirect');
  });

  test('the header is said before the body, template text before markup', () => {
    expect(saidOf({ status: 200, headers: { etag: `${OPEN}a}}` }, body: { id: `${OPEN}b}}` } })).toBe(IN_HEADER);
    expect(saidOf({ status: 200, headers: { etag: `${OPEN}a}}` }, body: '<script>' })).toBe(IN_HEADER);
    expect(saidOf({ status: 200, headers: { etag: 'W/"1"' }, body: { id: `${OPEN}b}}` } })).toBe(IN_BODY);
  });

  test('the look for markup stays on the body: a Link header, or any header with angle brackets, is no threat', () => {
    const headers = {
      link: '<https://provider.example/offers?page=2>; rel="next", <https://provider.example/offers?page=9>; rel="last"',
      'content-type': 'application/json;version=3.8.0',
      'x-note': '<a onclick=x>', 'x-frame': '<script>x()</script> javascript:x', 'x-meta': '{"a":{"b":1}}', 'x-braces': '{ {a} } }} {',
      'set-cookie': ['a=1; Path=/', 'b=2'], 'content-length': 2, 'x-empty': '', 'x-null': null,
    };
    expect(T.threatOf({ status: 200, headers, body: {} })).toBeNull();
    expect(T.threatOf({ status: 200, headers: new Headers(headers), body: { id: 'BK-1' } })).toBeNull();
    for (const none of [undefined, null, {}, [], '']) expect(T.threatOf({ status: 200, headers: none, body: {} })).toBeNull();
  });

  test('a header is read as it is, not as what it decodes to', () => {
    expect(T.threatOf({ status: 200, headers: { 'x-meta': ENCODED }, body: {} })).toBeNull();
    expect(T.threatOf({ status: 200, headers: [ENCODED], body: {} })).toBeNull();
    expect(T.threatOf({ status: 200, headers: asJsonString(ENCODED, 1), body: {} })).toBeNull();
    // The same text as a body is refused.
    expect(kindOf({ status: 200, headers: {}, body: [ENCODED] })).toBe('template');
  });

  test('the Location of a redirect is found among the other headers, whatever its place and its form', () => {
    const local = 'http://127.0.0.1/';
    expect(kindOf({ status: 302, headers: { 'content-type': 'text/html', 'x-other': 'https://osdm.example.org/', LOCATION: local }, body: '' })).toBe('redirect');
    expect(T.threatOf({ status: 302, headers: { 'x-other': local, location: 'https://osdm.example.org/b/1' }, body: '' })).toBeNull();
    expect(T.threatOf({ status: 302, headers: { 'x-other': local }, body: '' })).toBeNull();
    expect(kindOf({ status: 302, headers: { location: [local] }, body: '' })).toBe('redirect');
    // Of several values the first is the one a client follows.
    expect(kindOf({ status: 302, headers: { location: ['//127.0.0.1', 'b'] }, body: '' })).toBe('redirect');
    expect(T.threatOf({ status: 302, headers: { location: ['https://osdm.example.org/', local] }, body: '' })).toBeNull();
    // An answer whose status does not read as a number is no redirect.
    expect(T.threatOf({ headers: { location: local }, body: {} })).toBeNull();
    expect(T.threatOf({ status: 'moved', headers: { location: local }, body: {} })).toBeNull();
    expect(kindOf({ status: '302', headers: { location: local }, body: {} })).toBe('redirect');
  });
});

describe('checkAnswerThreats()', () => {
  let stops;
  let lines;
  beforeEach(() => {
    stops = 0;
    lines = [];
    global.bru = { runner: { stopExecution: () => { stops++; } } };
    global.validationLogger = (m) => lines.push(m);
  });
  afterAll(() => { delete global.bru; delete global.validationLogger; });

  const recorder = () => {
    const checks = [];
    const bruTest = (name, fn) => {
      try { fn(); checks.push({ name, passed: true }); } catch (e) { checks.push({ name, passed: false, error: e.message }); }
    };
    return { checks, bruTest };
  };
  const expectFn = (value, message) => ({ to: { equal: (want) => { if (value !== want) throw new Error(message); return true; } } });
  const req = (name) => ({ getName: () => name });

  test.each([
    ['template', { getStatus: () => 200, getBody: () => ({ booking: { id: `BK-${OPEN}process.env.OSCAR_RUN_SECRET}}` } }) }, '02. POST Create Booking', 'holds no template text'],
    ['script', { getStatus: () => 200, getBody: () => ({ trips: [{ summary: '<img src=x onerror=alert(document.domain)>' }] }) }, '01. POST Get Offer', 'no markup meant to run in a browser'],
    ['redirect', { getStatus: () => 302, getHeaders: () => ({ Location: 'http://127.0.0.1:3001/data/x-datafile.json' }), getBody: () => ({}) }, '05. GET Booking before Fulfillments', 'does not redirect to a local or private address'],
  ])('%s: one failed check, one [INTRUSION] line, the run stops', (kind, res, step, check) => {
    const { checks, bruTest } = recorder();
    expect(T.checkAnswerThreats(res, bruTest, expectFn, req(step))).toBe(kind);
    expect(checks).toEqual([expect.objectContaining({ passed: false, name: expect.stringContaining(check) })]);
    expect(stops).toBe(1);
    expect(lines).toHaveLength(1);
    expect(lines[0].startsWith(`[INTRUSION] kind=${kind} step=${step} [ERROR] `)).toBe(true);
    for (const secret of [OPEN, 'OSCAR_RUN_SECRET', '127.0.0.1', 'alert', '<']) expect(lines[0]).not.toContain(secret);
  });

  test('an answer with several threats is reported once, by its first kind', () => {
    const { checks, bruTest } = recorder();
    const res = { getStatus: () => 200, getBody: () => `<script>${OPEN}x}}</script>` };
    expect(T.checkAnswerThreats(res, bruTest, expectFn, req('01. POST Get Offer'))).toBe('template');
    expect(checks).toHaveLength(1);
    expect(lines).toHaveLength(1);
    expect(stops).toBe(1);
  });

  // 1.11.478: the line carries the run's tag the runner wrote, so the server
  // can tell it from a line a scenario's text prints.
  test('the line carries the run\'s tag when the runner gave one; none when it is not hex', () => {
    const { bruTest } = recorder();
    global.bru.getEnvVar = (name) => (name === '__intrusionTag' ? 'c'.repeat(32) : undefined);
    try {
      T.checkAnswerThreats({ getBody: () => `${OPEN}x}}` }, bruTest, expectFn, req('01. POST Get Offer'));
      expect(lines[0].startsWith(`[INTRUSION] tag=${'c'.repeat(32)} kind=template step=01. POST Get Offer [ERROR] `)).toBe(true);
      expect(T.intrusionLine('script', 's', 'r', '')).toBe('[INTRUSION] kind=script step=s [ERROR] r; the run stops here.');
      global.bru.getEnvVar = () => 'not hex] kind=x';
      expect(T.intrusionLine('script', 's', 'r')).toBe('[INTRUSION] kind=script step=s [ERROR] r; the run stops here.');
    } finally {
      delete global.bru.getEnvVar;
    }
  });

  test('a step name cannot add a level tag or a line', () => {
    const { bruTest } = recorder();
    T.checkAnswerThreats({ getBody: () => `${OPEN}x}}` }, bruTest, expectFn, req('x\n[INFO] y'));
    expect(lines).toEqual(['[INTRUSION] kind=template step=x  INFO  y [ERROR] the answer holds template text; the run stops here.']);
  });

  test('an ordinary answer, a public redirect or no answer at all records nothing and goes on', () => {
    const { checks, bruTest } = recorder();
    expect(T.checkAnswerThreats({ getStatus: () => 200, getBody: () => ({ id: 'BK-1', summary: 'Paris <-> Lyon' }) }, bruTest, expectFn, req('a'))).toBe('');
    expect(T.checkAnswerThreats({ status: 302, headers: { location: 'https://osdm.example.org/b/1' }, body: '' }, bruTest, expectFn)).toBe('');
    expect(T.checkAnswerThreats({ status: 200, headers: { link: '<https://osdm.example.org/b?page=2>; rel="next"' }, body: 'plain text, not JSON' }, bruTest, expectFn)).toBe('');
    expect(T.checkAnswerThreats({ status: 200, body: '"a JSON string of plain words"' }, bruTest, expectFn)).toBe('');
    expect(T.checkAnswerThreats({ status: 200, body: nested(20000, 'nothing') }, bruTest, expectFn)).toBe('');
    for (const none of [null, undefined, 0, '', false]) expect(T.checkAnswerThreats(none, bruTest, expectFn)).toBe('');
    expect(checks).toEqual([]);
    expect(lines).toEqual([]);
    expect(stops).toBe(0);
  });

  test('a threat is recorded when the request has no name', () => {
    for (const noName of [undefined, null, {}, { getName: () => '' }]) {
      lines.length = 0;
      const { checks, bruTest } = recorder();
      expect(T.checkAnswerThreats({ status: 200, body: `${OPEN}x}}` }, bruTest, expectFn, noName)).toBe('template');
      expect(checks).toHaveLength(1);
      expect(lines).toEqual(['[INTRUSION] kind=template step= [ERROR] the answer holds template text; the run stops here.']);
    }
    expect(stops).toBe(4);
  });

  // #1560: what the check and the line say of each answer refused as template text.
  test.each([
    ['in the body', { status: 200, body: { id: `${OPEN}a}}` } }, IN_BODY, 'The answer holds "{' + '{", which the test engine would fill in with its own variables in the next requests. The run stops here.'],
    ['in a decoding of the body', { status: 200, body: asJsonString(ENCODED, 1) }, IN_BODY, 'The answer holds "{' + '{", which the test engine would fill in with its own variables in the next requests. The run stops here.'],
    ['in a header', { status: 200, headers: { etag: `${OPEN}process.env.OSCAR_RUN_SECRET}}` }, body: {} }, IN_HEADER, 'A header of the answer holds "{' + '{", which the test engine would fill in with its own variables where the header is used. The run stops here.'],
    ['a body that cannot be read', { status: 200, getBody: () => { throw new Error(`no body ${OPEN}OSCAR_RUN_SECRET}}`); } }, NOT_READ, 'The answer could not be read, so nothing shows that it holds no template text. The run stops here.'],
    ['a look that fails', { get status() { throw new Error(`no status ${OPEN}OSCAR_RUN_SECRET}}`); } }, NOT_READ, 'The answer could not be read, so nothing shows that it holds no template text. The run stops here.'],
  ])('template text %s: its own words in the check and in the line', (_where, res, said, message) => {
    const { checks, bruTest } = recorder();
    expect(T.checkAnswerThreats(res, bruTest, expectFn, req('02. POST Create Booking'))).toBe('template');
    expect(checks).toEqual([{ name: '[OSDM] The answer holds no template text ("{' + '{")', passed: false, error: message }]);
    expect(lines).toEqual([`[INTRUSION] kind=template step=02. POST Create Booking [ERROR] ${said}; the run stops here.`]);
    expect(stops).toBe(1);
    expect(lines[0] + checks[0].error).not.toContain('OSCAR_RUN_SECRET');
  });

  test('without Buffer in the sandbox, a text answer is still read', () => {
    const saved = global.Buffer;
    try {
      global.Buffer = undefined;
      expect(T.holdsTemplate(`${OPEN}x}}`)).toBe(true);
      expect(T.holdsScript({ a: '<script>' })).toBe(true);
    } finally { global.Buffer = saved; }
  });
});

test('the collection runs the check on every answer, before anything else of its after-response', () => {
  const yml = fs.readFileSync(path.join(LIB, '../opencollection.yml'), 'utf8');
  const after = yml.indexOf('- type: after-response');
  const check = yml.indexOf('answerThreats.js").checkAnswerThreats(res, _tplTest, expect, req)', after);
  expect(after).toBeGreaterThan(-1);
  expect(check).toBeGreaterThan(after);
  expect(check).toBeLessThan(yml.indexOf('checkAuthRejection(res', after));
});

jest.mock('../../../Bruno_Collection/library-bruno/testCapture.js', () => ({
  bruTest: (name, fn) => { try { fn(); } catch { /* recorded as failed */ } },
  expectScale: () => {},
}));

describe('answers to requests a script sends itself (bru.sendRequest)', () => {
  const T = require('../../../Bruno_Collection/library-bruno/answerThreats.js');
  require('../../../Bruno_Collection/library-bruno/osdmPost.js');
  let lines;
  let stops;
  let sent;
  beforeEach(() => {
    lines = [];
    stops = 0;
    sent = null;
    global.validationLogger = (m) => lines.push(m);
    global.bru = {
      runner: { stopExecution: () => { stops++; } },
      getEnvVar: (k) => ({ api_base: 'https://provider.example', osdmVersion: '3.8.0', access_token: 't' })[k],
      sendRequest: (req, cb) => cb(null, sent),
    };
  });
  afterAll(() => { delete global.bru; delete global.validationLogger; });

  test('a template in the answer stops the run and is not handed back', async () => {
    sent = { status: 200, headers: {}, data: { trips: [{ id: '{' + '{data_base_tmp}}' }] } };
    const { postOsdm } = require('../../../Bruno_Collection/library-bruno/osdmPost.js');
    const res = await postOsdm('/trips-collection', {});
    expect(res).toEqual({ status: 0, body: null });
    expect(stops).toBe(1);
    expect(lines.some((l) => l.startsWith('[INTRUSION] kind=template step=script request /trips-collection'))).toBe(true);
  });

  test('a clean answer goes through untouched', async () => {
    sent = { status: 200, headers: {}, data: { trips: [{ id: 'T1' }] } };
    const { postOsdm } = require('../../../Bruno_Collection/library-bruno/osdmPost.js');
    expect((await postOsdm('/trips-collection', {})).body).toEqual({ trips: [{ id: 'T1' }] });
    expect(stops).toBe(0);
  });

  test('stopOnScriptAnswer reads the sendRequest shape: markup and a private redirect too', () => {
    expect(T.stopOnScriptAnswer({ status: 200, data: '<script>x</script>' }, '/x').kind).toBe('script');
    expect(T.stopOnScriptAnswer({ status: 302, headers: { Location: 'http://127.0.0.1/' }, data: '' }, '/x').kind).toBe('redirect');
    expect(T.stopOnScriptAnswer({ statusCode: 302, headers: { Location: 'http://127.0.0.1/' }, body: '' }, '/x').kind).toBe('redirect');
    expect(T.stopOnScriptAnswer({ status: 200, statusCode: 302, headers: { Location: 'http://127.0.0.1/' } }, '/x')).toBeNull();
    expect(T.stopOnScriptAnswer({ status: 200, body: `${OPEN}x}}` }, '/x').kind).toBe('template');
    expect(T.stopOnScriptAnswer({ status: 200, data: 'plain text', body: `${OPEN}x}}` }, '/x')).toBeNull();
    expect(T.stopOnScriptAnswer({ status: 200, data: { ok: true } }, '/x')).toBeNull();
    expect(T.stopOnScriptAnswer(null, '/x')).toBeNull();
    // A status of 0 and an empty text are the answer's own: the other member is not read in their place.
    expect(T.stopOnScriptAnswer({ status: 0, statusCode: 302, headers: { Location: 'http://127.0.0.1/' } }, '/x')).toBeNull();
    expect(T.stopOnScriptAnswer({ status: 200, data: '', body: `${OPEN}x}}` }, '/x')).toBeNull();
    expect(stops).toBe(4);
  });

  test('the step of a script request is its path: no query, no bracket or line break, 120 characters at most', () => {
    const hostile = { status: 200, data: `${OPEN}x}}` };
    const labels = ['/bookings/1?embed=ALL&x=[1]', '/a[1]\r\n/b', undefined, '', `/${'p'.repeat(200)}`];
    for (const label of labels) T.stopOnScriptAnswer(hostile, label);
    const steps = ['script request /bookings/1', 'script request /a 1   /b', 'script request ', 'script request ', `script request /${'p'.repeat(104)}`];
    expect(steps[4]).toHaveLength(120);
    expect(lines).toEqual(steps.map((step) => `[INTRUSION] kind=template step=${step} [ERROR] the answer holds template text; the run stops here.`));
  });

  // #1560: the answers a script reads after the look, read by the look as the script reads them.
  test.each([
    ['a text that decodes to template text', { status: 200, headers: {}, data: ENCODED }],
    ['the same, written as a JSON string', { status: 200, headers: {}, data: asJsonString(ENCODED, 1) }],
    ['the same, as bytes', { status: 200, headers: {}, data: new Uint8Array(Buffer.from(ENCODED)) }],
    ['a body nested thousands of levels deep', { status: 200, headers: {}, data: { zones: [{ id: `${OPEN}a}}`, deep: nested(20000, 'x') }] } }],
    ['template text in a header', { status: 200, headers: { 'content-type': `text/plain; a=${OPEN}b}}` }, data: 'not JSON' }],
  ])('%s stops the run and is not handed back', async (_what, answer) => {
    sent = answer;
    const { getOsdm } = require('../../../Bruno_Collection/library-bruno/osdmPost.js');
    expect(await getOsdm('/zones?embed=ALL')).toEqual({ status: 0, body: null });
    expect(stops).toBe(1);
    expect(lines.filter((l) => l.startsWith('[INTRUSION] '))).toEqual([expect.stringMatching(/^\[INTRUSION\] kind=template step=script request \/zones \[ERROR\] (the|a header of the) answer holds template text; the run stops here\.$/)]);
  });

  test.each([
    ['a text that is not JSON', 'Paris <-> Lyon', 'Paris <-> Lyon'],
    ['a JSON text', '{"zones":[{"id":"Z1"}]}', { zones: [{ id: 'Z1' }] }],
    ['bytes', new Uint8Array(Buffer.from('{"zones":[]}')), { zones: [] }],
  ])('%s that holds nothing goes through as before', async (_what, data, body) => {
    sent = { status: 200, headers: { link: '<https://provider.example/zones?page=2>; rel="next"' }, data };
    const { getOsdm } = require('../../../Bruno_Collection/library-bruno/osdmPost.js');
    expect(await getOsdm('/zones')).toEqual({ status: 200, body });
    expect(stops).toBe(0);
    expect(lines).toEqual([]);
  });

  test('an answer that cannot be read stops the run: the script gets nothing of it', () => {
    const unreadable = [
      { status: 200, headers: {}, get data() { throw new Error('no data'); } },
      { status: 200, get headers() { throw new Error('no headers'); }, data: {} },
      { get status() { throw new Error('no status'); }, headers: {}, data: {} },
      { status: 200, headers: {}, data: { get id() { throw new Error('no id'); } } },
      { status: 200, headers: { get etag() { throw new Error('no etag'); } }, data: {} },
    ];
    for (const answer of unreadable) {
      expect(T.stopOnScriptAnswer(answer, '/x?y=1')).toEqual({ kind: 'template', reason: 'an answer that could not be read', said: NOT_READ });
    }
    expect(stops).toBe(unreadable.length);
    expect(lines).toEqual(unreadable.map(() => `[INTRUSION] kind=template step=script request /x [ERROR] ${NOT_READ}; the run stops here.`));
  });
});
