// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * collection-fingerprint.test.js — #1671: the rules of the comparison of the
 * collection a run starts with the manifest the release published
 * (src/utils/collectionFingerprint.js). No file is read here.
 */

const crypto = require('node:crypto');
const F = require('../../src/utils/collectionFingerprint');

const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');
const A = sha('a');
const B = sha('b');
const C = sha('c');
const manifest = (files = { 'library-bruno/a.js': A, 'opencollection.yml': B }) => ({ collection: 'OTST_V2.0.1', files });

describe('the hash of a file', () => {
  test('is the SHA-256 of its bytes when it holds no CR LF', () => {
    for (const text of ['', 'one line', 'two\nlines\n', 'a lone \r is kept', '\n\r in that order is kept']) {
      expect([text, F.hashOf(Buffer.from(text))]).toEqual([text, sha(text)]);
    }
  });

  test('reads CR LF as LF, wherever it stands and however often', () => {
    const pairs = [
      ['a\r\nb\r\n', 'a\nb\n'],
      ['\r\n', '\n'],
      ['\r\nstart', '\nstart'],
      ['end\r\n', 'end\n'],
      ['x\r\n\r\ny', 'x\n\ny'],
      ['x\r\r\ny', 'x\r\ny'],
    ];
    for (const [windows, unix] of pairs) expect([windows, F.hashOf(Buffer.from(windows))]).toEqual([windows, sha(unix)]);
  });

  test('tells any other change, a blank at a line\'s end included', () => {
    const base = F.hashOf(Buffer.from('const a = 1;\n'));
    for (const other of ['const a = 2;\n', 'const a = 1; \n', 'const a = 1;\n\n', 'const a = 1;', ' const a = 1;\n']) {
      expect([other, F.hashOf(Buffer.from(other)) === base]).toEqual([other, false]);
    }
  });

  test('takes bytes that are no text', () => {
    const bytes = Buffer.from([0, 255, 13, 10, 13, 10, 7]);
    expect(F.hashOf(bytes)).toBe(crypto.createHash('sha256').update(Buffer.from([0, 255, 10, 10, 7])).digest('hex'));
  });
});

describe('the order of names', () => {
  test('is the order of their code units, the same on every machine, whatever its language', () => {
    const names = ['b.js', 'a.js', 'B.js', 'A.js', 'é.js', 'z.js', '10.yml', '9.yml', 'a/b.js', 'a b.js', 'a-b.js', 'a_b.js'];
    expect(names.toSorted(F.byCodeUnit)).toEqual(['10.yml', '9.yml', 'A.js', 'B.js', 'a b.js', 'a-b.js', 'a.js', 'a/b.js', 'a_b.js', 'b.js', 'z.js', 'é.js']);
    expect([F.byCodeUnit('a', 'b'), F.byCodeUnit('b', 'a'), F.byCodeUnit('a', 'a')]).toEqual([-1, 1, 0]);
  });

  test('the names a comparison gives, and the lines of a manifest, are in that order', () => {
    const files = { 'é.js': A, 'B.js': A, 'a.js': A, 'A.js': A };
    const check = F.checkOf({ manifest: manifest({ 'kept.js': B }), version: 'OTST_V2.0.1', files: { ...files, 'kept.js': B } });
    expect(check.added).toEqual(['A.js', 'B.js', 'a.js', 'é.js']);
    const gone = F.checkOf({ manifest: manifest(files), version: 'OTST_V2.0.1', files: {} });
    expect(gone.missing).toEqual(['A.js', 'B.js', 'a.js', 'é.js']);
    const lines = F.manifestText(manifest(files)).split('\n').filter((line) => line && !line.startsWith('#'));
    expect(lines.map((line) => line.slice(66))).toEqual(['A.js', 'B.js', 'a.js', 'é.js']);
  });
});

describe('the fingerprint of a set of files', () => {
  test('does not depend on the order the files were found in', () => {
    expect(F.fingerprintOf({ x: A, y: B })).toBe(F.fingerprintOf({ y: B, x: A }));
  });

  test('changes with a name, a hash, a file more or a file less', () => {
    const base = F.fingerprintOf({ x: A, y: B });
    for (const other of [{ x: A, z: B }, { x: A, y: C }, { x: A, y: B, z: C }, { x: A }, {}]) {
      expect([JSON.stringify(other), F.fingerprintOf(other) === base]).toEqual([JSON.stringify(other), false]);
    }
  });

  test('keeps a name apart from a hash, whatever the name holds', () => {
    expect(F.fingerprintOf({ 'a\n': 'b' })).not.toBe(F.fingerprintOf({ a: '\nb' }));
    expect(F.fingerprintOf({ 'a","b': 'c' })).not.toBe(F.fingerprintOf({ a: 'b","c' }));
  });

  test('is 64 hexadecimal characters', () => {
    expect(F.fingerprintOf({})).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('a manifest', () => {
  test('names a version and at least one file, each with a SHA-256', () => {
    expect(F.isManifest(manifest())).toBe(true);
    const wrong = [null, undefined, 'text', [], {}, { collection: 'X' }, { files: { a: A } }, { collection: '', files: { a: A } },
      { collection: 'X', files: {} }, { collection: 'X', files: [] }, { collection: 'X', files: { a: 'abc' } },
      { collection: 'X', files: { a: A.toUpperCase() } }, { collection: 7, files: { a: A } }, { collection: 'X', files: { a: A, b: null } }];
    for (const one of wrong) expect([JSON.stringify(one), F.isManifest(one)]).toEqual([JSON.stringify(one), false]);
  });
});

describe('the manifest as it is kept', () => {
  const kept = manifest({ 'library-bruno/a.js': A, 'opencollection.yml': B, '00-Access Token/One Access Token.yml': C });
  const text = F.manifestText(kept);

  test('one line a file, as sha256sum prints them, in the order of the names, under lines of comment', () => {
    const lines = text.split('\n');
    expect(lines.slice(-4)).toEqual([
      `${C}  00-Access Token/One Access Token.yml`,
      `${A}  library-bruno/a.js`,
      `${B}  opencollection.yml`,
      '',
    ]);
    const comments = lines.slice(0, -4);
    expect(comments.every((line) => line.startsWith('# '))).toBe(true);
    expect(comments).toContain('# collection: OTST_V2.0.1');
    expect(comments).toContain(`# fingerprint: ${F.fingerprintOf(kept.files)}`);
    expect(text).not.toContain('\r');
  });

  test('read back, it is the same manifest, with its fingerprint', () => {
    expect(F.manifestFrom(text)).toEqual({ collection: 'OTST_V2.0.1', fingerprint: F.fingerprintOf(kept.files), files: kept.files });
    expect(F.isManifest(F.manifestFrom(text))).toBe(true);
    expect(F.manifestText(F.manifestFrom(text))).toBe(text);
  });

  test('read with CR LF line ends, as a checkout may write them, it is the same', () => {
    expect(F.manifestFrom(text.replaceAll('\n', '\r\n'))).toEqual(F.manifestFrom(text));
  });

  test('a name may hold blanks, and one every object has', () => {
    const odd = manifest({ 'a  name with   blanks.yml': A, constructor: B, __proto__x: C });
    const files = Object.create(null);
    Object.assign(files, odd.files);
    Object.defineProperty(files, '__proto__', { value: A, enumerable: true });
    const back = F.manifestFrom(F.manifestText({ collection: 'OTST_V2.0.1', files }));
    expect(Object.keys(back.files).sort()).toEqual(['__proto__', '__proto__x', 'a  name with   blanks.yml', 'constructor']);
    expect(Object.getOwnPropertyDescriptor(back.files, '__proto__').value).toBe(A);
    expect(back.files.constructor).toBe(B);
  });

  test('a name the form cannot hold is refused when it is written', () => {
    for (const name of ['two\nlines.js', 'a\rb.js', 'back\\slash.js', '#not-a-comment.js']) {
      expect(() => F.manifestText(manifest({ [name]: A }))).toThrow('a file\'s name the manifest cannot hold');
    }
  });

  test('a text that is not a manifest is none: null, never a part of one', () => {
    const lines = text.split('\n');
    const without = (start) => lines.filter((line) => !line.startsWith(start)).join('\n');
    const wrong = {
      'no version': without('# collection: '),
      'no fingerprint': without('# fingerprint: '),
      'a fingerprint that is not the files\'': text.replace(`# fingerprint: ${F.fingerprintOf(kept.files)}`, `# fingerprint: ${A}`),
      'a file changed after the fingerprint was made': text.replace(`${B}  opencollection.yml`, `${C}  opencollection.yml`),
      'a file more than the fingerprint counts': `${text}${C}  one-more.js\n`,
      'a file named twice': `${text}${B}  opencollection.yml\n`,
      'a line that is neither': `${text}not a line of a manifest\n`,
      'one blank between hash and name': text.replace(`${A}  library-bruno/a.js`, `${A} library-bruno/a.js`),
      'a hash in capitals': text.replace(A, A.toUpperCase()),
      'a short hash': text.replace(A, A.slice(0, 40)),
      'no file': lines.filter((line) => line.startsWith('#')).join('\n'),
      'nothing': '',
    };
    for (const [what, one] of Object.entries(wrong)) expect([what, F.manifestFrom(one)]).toEqual([what, null]);
    for (const none of [null, undefined, 7, {}, Buffer.from(text)]) expect(F.manifestFrom(none)).toBeNull();
  });

  test('the first version line counts, and another line of comment says nothing', () => {
    const more = text.replace('# collection: OTST_V2.0.1', '# collection: OTST_V2.0.1\n# collection: OTST_V9.9.9\n# collection: two words\n# a note: with a colon');
    expect(F.manifestFrom(more).collection).toBe('OTST_V2.0.1');
  });
});

describe('the comparison', () => {
  const published = manifest();

  test('every file as published: same, and nothing named', () => {
    const check = F.checkOf({ manifest: published, version: 'OTST_V2.0.1', files: { ...published.files } });
    expect(check).toEqual({
      state: 'same', published: 'OTST_V2.0.1', version: 'OTST_V2.0.1', reason: null,
      fingerprint: F.fingerprintOf(published.files), changed: [], added: [], missing: [],
    });
  });

  test('a file changed, one added, one missing: differs, each named under its kind, in the order of the names', () => {
    const check = F.checkOf({
      manifest: manifest({ 'b.js': A, 'a.js': A, 'gone.js': B, 'c/kept.js': C }),
      version: 'OTST_V2.0.1',
      files: { 'b.js': B, 'a.js': C, 'new/z.js': A, 'new/a.js': A, 'c/kept.js': C },
    });
    expect(check.state).toBe('differs');
    expect(check.changed).toEqual(['a.js', 'b.js']);
    expect(check.added).toEqual(['new/a.js', 'new/z.js']);
    expect(check.missing).toEqual(['gone.js']);
  });

  test('one difference of any kind is enough', () => {
    const files = published.files;
    const cases = {
      changed: { ...files, 'opencollection.yml': C },
      added: { ...files, 'library-bruno/more.js': C },
      missing: { 'library-bruno/a.js': A },
    };
    for (const [kind, seen] of Object.entries(cases)) {
      const check = F.checkOf({ manifest: published, version: 'OTST_V2.0.1', files: seen });
      expect([kind, check.state, check[kind].length]).toEqual([kind, 'differs', 1]);
    }
  });

  test('an entry that is no plain file, or too large, is a difference', () => {
    for (const mark of [F.NOT_A_FILE, F.TOO_LARGE]) {
      const changed = F.checkOf({ manifest: published, version: 'OTST_V2.0.1', files: { ...published.files, 'opencollection.yml': mark } });
      expect([mark, changed.state, changed.changed]).toEqual([mark, 'differs', ['opencollection.yml']]);
      const added = F.checkOf({ manifest: published, version: 'OTST_V2.0.1', files: { ...published.files, 'library-bruno': mark } });
      expect([mark, added.state, added.added]).toEqual([mark, 'differs', ['library-bruno']]);
    }
  });

  test('a file named as a member every object has is a file like another', () => {
    const files = Object.create(null);
    Object.assign(files, published.files);
    files.constructor = A;
    // An own member here: the object has no prototype.
    Object.defineProperty(files, '__proto__', { value: B, enumerable: true });
    const check = F.checkOf({ manifest: published, version: 'OTST_V2.0.1', files });
    expect(check.added).toEqual(['__proto__', 'constructor']);
    const asPublished = { collection: 'OTST_V2.0.1', files: JSON.parse(`{"constructor":"${A}","__proto__":"${B}","library-bruno/a.js":"${A}","opencollection.yml":"${B}"}`) };
    expect(F.checkOf({ manifest: asPublished, version: 'OTST_V2.0.1', files }).state).toBe('same');
  });

  test('another version, or none stated: other_version, and the files are not compared', () => {
    for (const version of ['OTST_V2.0.2', 'otst_v2.0.1', ' OTST_V2.0.1', null, undefined, '']) {
      const check = F.checkOf({ manifest: published, version, files: { 'only-this.js': A } });
      expect([version, check.state, check.changed, check.added, check.missing]).toEqual([version, 'other_version', [], [], []]);
      expect(check.published).toBe('OTST_V2.0.1');
      expect(check.fingerprint).toBe(F.fingerprintOf({ 'only-this.js': A }));
    }
  });

  test('no manifest, or one that is not one: not compared, with the reason', () => {
    for (const none of [null, undefined, {}, { collection: 'X', files: {} }]) {
      const check = F.checkOf({ manifest: none, version: 'OTST_V2.0.1', files: published.files });
      expect(check).toEqual({ state: 'not_compared', reason: 'no-manifest', published: null, version: null, fingerprint: null, changed: [], added: [], missing: [] });
    }
  });

  test('no file found at all: every published file is missing', () => {
    const check = F.checkOf({ manifest: published, version: 'OTST_V2.0.1', files: undefined });
    expect([check.state, check.missing]).toEqual(['differs', ['library-bruno/a.js', 'opencollection.yml']]);
  });

  test('a folder that could not be read is a state of its own, with the error\'s code and never its words', () => {
    expect(F.unreadable('EACCES')).toMatchObject({ state: 'unreadable', reason: 'EACCES', fingerprint: null, changed: [], added: [], missing: [] });
    for (const odd of [undefined, null, '', 'permission denied, open /app/secret', 'eacces', 'E'.repeat(40), 7]) {
      expect([odd, F.unreadable(odd).reason]).toEqual([odd, 'error']);
    }
  });

  test('the states are these five', () => {
    expect(F.STATES).toEqual(['same', 'differs', 'other_version', 'unreadable', 'not_compared']);
    expect(F.KINDS).toEqual(['changed', 'added', 'missing']);
  });
});

describe('what a run\'s log says', () => {
  const published = manifest();
  const checkWith = (files, version = 'OTST_V2.0.1') => F.checkOf({ manifest: published, version, files });

  test('nothing for a collection as published', () => {
    expect(F.runLineOf(checkWith({ ...published.files }))).toBeNull();
  });

  test('nothing where no comparison is made by design', () => {
    for (const reason of ['pod', 'no-collection']) expect(F.runLineOf(F.notCompared(reason))).toBeNull();
  });

  test('a difference: an error line that names the files by kind, and says the run goes on', () => {
    const line = F.runLineOf(checkWith({ 'library-bruno/a.js': C, 'library-bruno/new.js': A }));
    expect(line.level).toBe('error');
    expect(line.text).toBe('The collection this run starts is not the one the release published as OTST_V2.0.1: '
      + '1 changed (library-bruno/a.js); 1 added (library-bruno/new.js); 1 missing (opencollection.yml). '
      + 'The run goes on; tell an administrator of this server.');
  });

  test('a kind with no file is left out of the line', () => {
    const line = F.runLineOf(checkWith({ ...published.files, 'more.js': A }));
    expect(line.text).toContain(': 1 added (more.js). The run goes on');
    expect(line.text).not.toMatch(/changed|missing/);
  });

  test('five files of a kind are named, the others counted', () => {
    const files = { ...published.files };
    for (let i = 1; i <= 8; i++) files[`added-${i}.js`] = A;
    const line = F.runLineOf(checkWith(files));
    expect(F.NAMED_AT_MOST).toBe(5);
    expect(line.text).toContain('8 added (added-1.js, added-2.js, added-3.js, added-4.js, added-5.js, and 3 more)');
    expect(line.text).not.toContain('added-6.js');
  });

  test('a name found in the folder is written as text of one line and of a bounded length', () => {
    const odd = `bad${String.fromCodePoint(10)}name${String.fromCodePoint(27)}[31m${String.fromCodePoint(127)}`;
    const long = 'x'.repeat(500);
    const line = F.runLineOf(checkWith({ ...published.files, [odd]: A, [long]: A }));
    expect(line.text).toContain('bad?name?[31m?');
    expect(line.text).toContain(`${'x'.repeat(120)}…`);
    expect(line.text).not.toContain('x'.repeat(121));
    expect([...line.text].every((c) => c.codePointAt(0) >= 32 && c.codePointAt(0) !== 127)).toBe(true);
  });

  test('another version: a line of information that names both', () => {
    expect(F.runLineOf(checkWith({}, 'OTST_V2.0.9'))).toEqual({
      level: 'info',
      text: 'The collection this run starts is OTST_V2.0.9; this server\'s release published OTST_V2.0.1. Its files were not compared.',
    });
    expect(F.runLineOf(checkWith({}, null)).text).toContain('is of no stated version; this server\'s release published OTST_V2.0.1.');
  });

  test('a folder that could not be read: an error line with the code', () => {
    const line = F.runLineOf(F.unreadable('EACCES'));
    expect(line.level).toBe('error');
    expect(line.text).toBe('The collection this run starts could not be compared with the release\'s: its folder could not be read (EACCES). The run goes on; tell an administrator of this server.');
  });

  test('a server without a manifest says that nothing was compared', () => {
    expect(F.runLineOf(F.notCompared('no-manifest'))).toEqual({
      level: 'info',
      text: 'The collection this run starts was not compared with a release\'s: this server holds no published manifest.',
    });
  });
});

describe('the figures the metrics give', () => {
  test('one state, and the files by kind', () => {
    const check = F.checkOf({ manifest: manifest(), version: 'OTST_V2.0.1', files: { 'library-bruno/a.js': C, x: A, y: A } });
    expect(F.measuresOf(check)).toEqual({ state: 'differs', files: { changed: 1, added: 2, missing: 1 } });
  });

  test('nothing known is not_compared, with no file', () => {
    for (const none of [null, undefined, {}, { state: 'made-up' }]) {
      expect(F.measuresOf(none)).toEqual({ state: 'not_compared', files: { changed: 0, added: 0, missing: 0 } });
    }
  });
});
