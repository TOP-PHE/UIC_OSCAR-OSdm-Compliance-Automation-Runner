// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * installed-components.test.js: the open-source components the server
 * carries (#1757), read from what is installed. A name, a version and a
 * licence are other people's text: kept short and plain. No path of the
 * server is in what is answered.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const C = require('../../src/utils/installedComponents');
const { workbook } = require('../../src/utils/xlsxWorkbook');

const APP = path.resolve(__dirname, '../..');

describe('a text written by others is kept short and plain', () => {
  test('one line, no control character, cut at its length', () => {
    expect(C.plain(`a${String.fromCodePoint(0)}b${String.fromCodePoint(10)}c${String.fromCodePoint(0x2028)}d${String.fromCodePoint(0x9b)}e`, 50)).toBe('a b c d e');
    expect(C.plain('  spaced  ', 50)).toBe('spaced');
    expect(C.plain('x'.repeat(300), 214)).toHaveLength(214);
    expect(C.plain(12, 10)).toBe('12');
  });

  test('what is not a text or a number is nothing', () => {
    for (const value of [null, undefined, {}, [], true, () => 'x']) expect(C.plain(value, 10)).toBe('');
  });

  test('a licence is a text, an object naming its type, or a list of either', () => {
    expect(C.licenceText('MIT')).toBe('MIT');
    expect(C.licenceText({ type: 'ISC', url: 'https://example.org' })).toBe('ISC');
    expect(C.licenceText([{ type: 'MIT' }, 'Apache-2.0', {}])).toBe('MIT, Apache-2.0');
    expect(C.licenceText(undefined)).toBe('');
    expect(C.licenceText({ type: { type: 'BSD' } })).toBe('BSD');
    expect(C.licenceText('L'.repeat(500))).toHaveLength(120);
  });
});

describe('the packages npm installed, from its own list', () => {
  const lock = {
    packages: {
      '': { name: 'oscar-server', version: '9.9.9' },
      'node_modules/zeta': { version: '1.0.0', license: 'MIT' },
      'node_modules/@scope/alpha': { version: '2.10.0', license: 'Apache-2.0' },
      'node_modules/@scope/alpha/node_modules/zeta': { version: '1.0.0', license: 'MIT' },
      'node_modules/beta/node_modules/zeta': { version: '0.9.0', license: { type: 'ISC' } },
      'node_modules/jest': { version: '30.0.0', license: 'MIT', dev: true },
      'node_modules/linked': { link: true, resolved: '../elsewhere' },
      'node_modules/no-version': { license: 'MIT' },
      'node_modules/optional-one': { version: '3.0.0', optional: true },
      'node_modules/<img src=x onerror=alert(1)>': { version: '1.0.0', license: '<b>MIT</b>' },
    },
  };
  const rows = C.componentsOfLock(lock);

  test('a package nested in another is named by itself', () => {
    expect(C.nameOfLockPath('node_modules/a/node_modules/@s/b')).toBe('@s/b');
    expect(C.nameOfLockPath('node_modules/a')).toBe('a');
    expect(C.nameOfLockPath('a')).toBe('a');
  });

  test('one line per name and version, sorted, the versions as numbers', () => {
    expect(rows.map((r) => `${r.name}@${r.version}`)).toEqual([
      '@scope/alpha@2.10.0', '<img src=x onerror=alert(1)>@1.0.0', 'optional-one@3.0.0', 'zeta@0.9.0', 'zeta@1.0.0',
    ]);
  });

  test('what only development needs, a link and an entry without version are left out; the root too', () => {
    const names = rows.map((r) => r.name);
    for (const out of ['jest', 'linked', 'no-version', 'oscar-server', '']) expect(names).not.toContain(out);
  });

  test('the licence is the package\'s own word, or nothing', () => {
    const of = (name, version) => rows.find((r) => r.name === name && r.version === version).licence;
    expect(of('zeta', '0.9.0')).toBe('ISC');
    expect(of('optional-one', '3.0.0')).toBe('');
    // Kept as the text it is: the page escapes it.
    expect(of('<img src=x onerror=alert(1)>', '1.0.0')).toBe('<b>MIT</b>');
  });

  test('a list that is not one gives nothing, and never throws', () => {
    for (const odd of [null, undefined, 'text', 12, [], { packages: null }, { packages: 'x' }, { packages: { 'node_modules/a': null, 'node_modules/b': 'text' } }]) {
      expect(C.componentsOfLock(odd)).toEqual([]);
    }
  });

  test('it stops at its ceiling', () => {
    const many = { packages: {} };
    for (let i = 0; i < C.MAX_COMPONENTS + 50; i += 1) many.packages[`node_modules/p${i}`] = { version: '1.0.0' };
    expect(C.componentsOfLock(many)).toHaveLength(C.MAX_COMPONENTS);
  });
});

describe('what Node carries, the image\'s system and the vendored script', () => {
  test('Node itself first, then its parts by name', () => {
    const rows = C.runtimeParts({ zlib: '1.3', node: '24.1.0', openssl: '3.5.5', empty: '' });
    expect(rows.map((r) => `${r.name} ${r.version}`)).toEqual(['Node.js 24.1.0', 'openssl 3.5.5', 'zlib 1.3']);
    expect(C.runtimeParts(null)).toEqual([]);
    expect(C.runtimeParts()[0].name).toBe('Node.js');
  });

  test('the system\'s packages: those installed, not those removed', () => {
    const status = [
      'Package: libssl3\nStatus: install ok installed\nPriority: optional\nVersion: 3.0.17-1~deb12u2\nDescription: toolkit\n more text',
      'Package: removed-one\nStatus: deinstall ok config-files\nVersion: 1.0',
      'Package: adduser\nStatus: install ok installed\nVersion: 3.134',
      'Package: half\nStatus: install ok half-installed\nVersion: 2.0',
      'Status: install ok installed\nVersion: 1.0',
    ].join('\n\n');
    expect(C.systemPackages(status)).toEqual([
      { name: 'adduser', version: '3.134', licence: '' },
      { name: 'libssl3', version: '3.0.17-1~deb12u2', licence: '' },
    ]);
    expect(C.systemPackages('')).toEqual([]);
    expect(C.systemPackages(undefined)).toEqual([]);
  });

  test('a field is the first line of its name; a line that goes on with the one before names nothing', () => {
    const status = 'Package: tzdata\nStatus: install ok installed\nVersion: 2025b-0\nDescription: time zones\n Version: 9.9\n Package: other\n .\n Status: purge ok not-installed\nVersion: 0.0\n';
    expect(C.systemPackages(status)).toEqual([{ name: 'tzdata', version: '2025b-0', licence: '' }]);
    // Windows line ends, several empty lines between two packages, none after the last.
    expect(C.systemPackages('Package: a\r\nStatus: install ok installed\r\nVersion: 1\r\n\r\n\r\n\r\nPackage: b\r\nStatus: install ok installed\r\nVersion: 2').map((r) => `${r.name} ${r.version}`)).toEqual(['a 1', 'b 2']);
    expect(C.systemPackages('no colon here\n: starts with one\nPackage only')).toEqual([]);
  });

  test('the system\'s list stops at its ceiling, and a long run of empty lines costs nothing', () => {
    const many = 'Package: p\nStatus: install ok installed\nVersion: 1\n\n'.repeat(C.MAX_COMPONENTS + 300);
    expect(C.systemPackages(many)).toHaveLength(C.MAX_COMPONENTS);
    expect(C.systemPackages(`${'\n'.repeat(200000)}Package: last\nStatus: install ok installed\nVersion: 3\n`)).toEqual([{ name: 'last', version: '3', licence: '' }]);
  });

  test('the system\'s name, quoted or not', () => {
    expect(C.osReleaseName('NAME="Debian GNU/Linux"\nPRETTY_NAME="Debian GNU/Linux 12 (bookworm)"\nID=debian')).toBe('Debian GNU/Linux 12 (bookworm)');
    expect(C.osReleaseName('PRETTY_NAME=Alpine')).toBe('Alpine');
    expect(C.osReleaseName('ID=debian')).toBe('');
    expect(C.osReleaseName(undefined)).toBe('');
  });

  test('the system this process runs on has a name, a kernel and an architecture', () => {
    const none = { readFileSync: () => { throw Object.assign(new Error('no'), { code: 'ENOENT' }); } };
    const host = { type: () => 'Linux', release: () => '6.8.0-90-generic', arch: () => 'x64' };
    expect(C.systemOf(none, host)).toEqual({ name: 'Linux', kernel: '6.8.0-90-generic', arch: 'x64' });
    const debian = { readFileSync: () => 'PRETTY_NAME="Debian GNU/Linux 12 (bookworm)"\n' };
    expect(C.systemOf(debian, host).name).toBe('Debian GNU/Linux 12 (bookworm)');
    const here = C.systemOf();
    for (const key of ['name', 'kernel', 'arch']) expect(here[key]).toEqual(expect.any(String));
    expect(here.name).not.toBe('');
  });

  test('the vendored script, from its own notice in the repository', () => {
    const notice = fs.readFileSync(path.join(APP, 'public/vendor/vanilla-jsoneditor/NOTICE.md'), 'utf8');
    expect(C.vendoredPart(notice, 'vanilla-jsoneditor')).toEqual({ name: 'vanilla-jsoneditor', version: expect.stringMatching(/^\d+\.\d+\.\d+$/), licence: 'ISC' });
    // A notice that names no version names no component; one without a package takes its folder's name.
    expect(C.vendoredPart('# no table', 'folder')).toBeNull();
    expect(C.vendoredPart('| Version | **1.2.3** |', 'folder')).toEqual({ name: 'folder', version: '1.2.3', licence: '' });
  });

  test('a notice\'s table is read row by row: the first row of a label, whatever its case; a link is its words', () => {
    const notice = ['# A notice', '', '| | |', '|---|---|', '  | PACKAGE | [`the-name`](https://example.org/a(b)) |', 'x | Version | 7.7.7 |', '| version | **3.12.0** |', '| Version | 9.9.9 |',
      '| License | *ISC* (see [the file](./LICENSE)) |', '| Version only two bars', 'Version | 1 | 2 |'].join('\n');
    expect(C.vendoredPart(notice, 'folder')).toEqual({ name: 'the-name)', version: '3.12.0', licence: 'ISC (see the file)' });
    // Brackets that are no link stay; a link's opening is the bracket nearest before its address.
    expect(C.vendoredPart('| Version | [a] b [c](u) |', 'f').version).toBe('[a] b c');
    expect(C.vendoredPart('| Version | 1](u) and [2](v) |', 'f').version).toBe('1](u) and 2');
    expect(C.vendoredPart('| Version | [1.0](never closed |', 'f').version).toBe('[1.0](never closed');
    expect(C.vendoredPart('| Version |  |', 'f')).toBeNull();
    expect(C.vendoredPart(undefined, 'f')).toBeNull();
  });

  test('a notice of any size or shape is read in a time that follows its size', () => {
    const t0 = process.hrtime.bigint();
    for (const filler of ['[', '](', '[](', '|', '| Version |', '[a]('.repeat(3)]) {
      const big = filler.repeat(Math.ceil(600000 / filler.length));
      C.vendoredPart(`| Version | ${big} |\n${big}\n| ${big} | 1 |`, 'f');
      C.vendoredPart(big, 'f');
    }
    expect(Number(process.hrtime.bigint() - t0) / 1e6).toBeLessThan(2000);
  });

  test('licences counted, the most common first, then by name', () => {
    expect(C.licenceCounts([{ licence: 'MIT' }, { licence: '' }, { licence: 'ISC' }, { licence: 'MIT' }, { licence: 'Apache-2.0' }]))
      .toEqual([{ licence: 'MIT', count: 2 }, { licence: '', count: 1 }, { licence: 'Apache-2.0', count: 1 }, { licence: 'ISC', count: 1 }]);
  });
});

describe('read from an installation', () => {
  let dir;
  const write = (rel, text) => {
    const file = path.join(dir, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    return file;
  };
  const lockText = (packages) => JSON.stringify({ name: 'x', lockfileVersion: 3, packages });
  let bruCmd;

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-components-'));
    write('app/node_modules/.package-lock.json', lockText({ 'node_modules/express': { version: '5.3.0', license: 'MIT' }, 'node_modules/pino': { version: '10.4.0', license: 'MIT' } }));
    write('app/public/vendor/editor/NOTICE.md', '| Package | [`editor`](https://example.org) |\n| Version | **3.12.0** |\n| License | **ISC** |\n');
    write('app/public/vendor/no-notice/readme.txt', 'nothing');
    write('bruno/node_modules/.package-lock.json', lockText({ 'node_modules/@usebruno/cli': { version: '4.4.0', license: 'MIT' }, 'node_modules/axios': { version: '1.9.0', license: 'MIT' } }));
    write('bruno/node_modules/@usebruno/cli/package.json', JSON.stringify({ name: '@usebruno/cli', version: '4.4.0' }));
    bruCmd = write('bruno/node_modules/@usebruno/cli/bin/bru.js', '// the command');
    write('dpkg/status', 'Package: libc6\nStatus: install ok installed\nVersion: 2.36-9\n\nPackage: zlib1g\nStatus: install ok installed\nVersion: 1:1.2.13\n');
  });
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  const places = (over = {}) => ({
    appDir: path.join(dir, 'app'), publicDir: path.join(dir, 'app/public'), bruCmd, dpkgStatus: path.join(dir, 'dpkg/status'),
    versions: { node: '24.1.0', sqlite: '3.51.2' }, ...over,
  });

  test('the Bruno command leads to the folder Bruno is installed in, and to its version', () => {
    expect(C.brunoFolder(bruCmd)).toBe(fs.realpathSync(path.join(dir, 'bruno')));
    expect(C.brunoVersion(bruCmd)).toBe('4.4.0');
  });

  test('a bare name, a command that is not there, or one with no Bruno above it lead nowhere', () => {
    for (const cmd of ['bru', 'echo', '', undefined, null, 12, path.join(dir, 'missing/bru'), path.join(dir, 'dpkg/status')]) {
      expect([String(cmd), C.brunoFolder(cmd)]).toEqual([String(cmd), null]);
      expect([String(cmd), C.brunoVersion(cmd)]).toEqual([String(cmd), null]);
    }
  });

  test('a command that is not a full path is not followed, even when a file of that name is there', () => {
    // A name is found through PATH by the shell, never from the folder the server was started in.
    const asked = [];
    const io = { realpathSync: (file) => { asked.push(file); return bruCmd; }, existsSync: fs.existsSync, readFileSync: fs.readFileSync };
    for (const cmd of ['bru', './bru', 'node_modules/.bin/bru', path.join('..', 'bru')]) {
      expect([cmd, C.brunoFolder(cmd, io)]).toEqual([cmd, null]);
      expect([cmd, C.brunoVersion(cmd, io)]).toEqual([cmd, null]);
    }
    expect(asked).toEqual([]);
    expect(C.brunoFolder(bruCmd, io)).toBe(fs.realpathSync(path.join(dir, 'bruno')));
    expect(asked).toEqual([bruCmd]);
  });

  test('five groups, each with its lines, its count and its licences', async () => {
    const list = await C.readInstalled(places());
    expect(list.groups.map((g) => [g.key, g.count, g.unread])).toEqual([
      ['server', 2, undefined], ['bruno', 2, undefined], ['runtime', 2, undefined], ['pages', 1, undefined], ['system', 2, undefined],
    ]);
    expect(list.total).toBe(9);
    expect(list.groups[0].components).toEqual([{ name: 'express', version: '5.3.0', licence: 'MIT' }, { name: 'pino', version: '10.4.0', licence: 'MIT' }]);
    expect(list.groups[0].licences).toEqual([{ licence: 'MIT', count: 2 }]);
    expect(list.groups[1].title).toBe('Bruno CLI 4.4.0: npm packages');
    expect(list.groups[3].components).toEqual([{ name: 'editor', version: '3.12.0', licence: 'ISC' }]);
    expect(list.groups[4].components.map((c) => c.name)).toEqual(['libc6', 'zlib1g']);
  });

  test('a package with no licence in npm\'s list is asked for its own word, in either form', async () => {
    write('legacy/node_modules/.package-lock.json', lockText({
      'node_modules/old-form': { version: '1.6.0' },
      'node_modules/@scope/own-word': { version: '2.0.0' },
      'node_modules/old-form/node_modules/nested': { version: '0.1.0' },
      'node_modules/says-nothing': { version: '1.0.0' },
      'node_modules/no-file': { version: '1.0.0' },
      'node_modules/broken-file': { version: '1.0.0' },
      'node_modules/stated': { version: '1.0.0', license: 'ISC' },
    }));
    write('legacy/node_modules/old-form/package.json', JSON.stringify({ name: 'old-form', licenses: [{ type: 'MIT', url: 'https://example.org' }] }));
    write('legacy/node_modules/@scope/own-word/package.json', JSON.stringify({ license: 'Apache-2.0' }));
    write('legacy/node_modules/old-form/node_modules/nested/package.json', JSON.stringify({ license: { type: 'BSD-3-Clause' } }));
    write('legacy/node_modules/says-nothing/package.json', JSON.stringify({ name: 'says-nothing' }));
    write('legacy/node_modules/broken-file/package.json', '{ not json');
    // The list's own word wins: this file is never opened.
    write('legacy/node_modules/stated/package.json', JSON.stringify({ license: 'MIT' }));
    const opened = [];
    const io = { ...fs.promises, open: async (file, flags) => { opened.push(path.relative(path.join(dir, 'legacy'), file).replaceAll('\\', '/')); return fs.promises.open(file, flags); } };
    const list = await C.readInstalled(places({ appDir: path.join(dir, 'legacy') }), io);
    expect(list.groups[0].components.map((c) => `${c.name} ${c.licence}`)).toEqual([
      '@scope/own-word Apache-2.0', 'broken-file ', 'nested BSD-3-Clause', 'no-file ', 'old-form MIT', 'says-nothing ', 'stated ISC',
    ]);
    expect(opened).not.toContain('node_modules/stated/package.json');
    expect(opened).toContain('node_modules/old-form/node_modules/nested/package.json');
  });

  test('a place of the list that climbs out of the installation is never opened', async () => {
    write('outside/package.json', JSON.stringify({ license: 'MIT' }));
    write('climb/node_modules/.package-lock.json', lockText({
      'node_modules/../../outside': { version: '1.0.0' },
      'node_modules/a/../../../outside': { version: '1.1.0' },
      '../outside': { version: '1.2.0' },
      'node_modules/..': { version: '1.3.0' },
      'node_modules/a/node_modules/.': { version: '1.4.0' },
      [path.join(dir, 'outside').replaceAll('\\', '/')]: { version: '1.5.0' },
    }));
    const opened = [];
    const io = { ...fs.promises, open: async (file, flags) => { opened.push(file); return fs.promises.open(file, flags); } };
    const list = await C.readInstalled(places({ appDir: path.join(dir, 'climb') }), io);
    expect(list.groups[0].components.every((c) => c.licence === '')).toBe(true);
    expect(list.groups[0].count).toBeGreaterThan(0);
    expect(opened.filter((file) => file.endsWith('package.json') && !file.includes('@usebruno'))).toEqual([]);
  });

  test('no path of the installation is in what is answered', async () => {
    const text = JSON.stringify(await C.readInstalled(places()));
    for (const part of [dir, fs.realpathSync(dir), path.basename(dir), 'node_modules', '.package-lock']) expect(text).not.toContain(part);
  });

  test('a list that is not there, not JSON or too large says so in a fixed word, and the others are read', async () => {
    write('broken/node_modules/.package-lock.json', '{ not json');
    const missing = await C.readInstalled(places({ appDir: path.join(dir, 'nowhere'), bruCmd: 'bru', dpkgStatus: path.join(dir, 'nowhere/status') }));
    expect(missing.groups.map((g) => [g.key, g.count, g.unread])).toEqual([
      ['server', 0, 'not_found'], ['bruno', 0, 'not_found'], ['runtime', 2, undefined], ['pages', 1, undefined], ['system', 0, 'not_found'],
    ]);
    expect(missing.groups[1].title).toBe('Bruno CLI: npm packages');
    const broken = await C.readInstalled(places({ appDir: path.join(dir, 'broken') }));
    expect([broken.groups[0].count, broken.groups[0].unread]).toEqual([0, 'not_readable']);

    // Too large by its size: refused before a byte of it is read.
    let read = 0;
    const handle = (size, text) => ({ stat: async () => ({ isFile: () => true, size }), readFile: async () => { read += 1; return text; }, close: async () => {} });
    const tooLarge = await C.readInstalled(places(), { ...fs.promises, open: async () => handle(C.MAX_FILE_BYTES + 1, '{}') });
    expect(tooLarge.groups.filter((g) => g.unread === 'too_large').map((g) => g.key)).toEqual(['server', 'bruno', 'system']);
    expect(read).toBe(0);
    // One that grew past the size while it was read is refused too.
    const grew = await C.readInstalled(places(), { ...fs.promises, open: async () => handle(10, 'x'.repeat(C.MAX_FILE_BYTES + 1)) });
    expect(grew.groups.filter((g) => g.unread === 'too_large').map((g) => g.key)).toEqual(['server', 'bruno', 'system']);
    // A folder where a file is expected is not a list.
    const folder = await C.readInstalled(places({ dpkgStatus: path.join(dir, 'dpkg') }));
    expect([folder.groups[4].count, folder.groups[4].unread]).toEqual([0, 'not_readable']);
  });

  test('a file is opened once: checked and read on that opening, then closed, whatever happens', async () => {
    const log = [];
    const never = (what) => async () => { throw new Error(`${what} by the file's name`); };
    const io = {
      ...fs.promises,
      stat: never('stat'),
      readFile: never('readFile'),
      open: async (file, flags) => {
        const real = await fs.promises.open(file, flags);
        log.push(`open ${flags}`);
        return { stat: () => real.stat(), readFile: (...args) => real.readFile(...args), close: async () => { log.push('close'); return real.close(); } };
      },
    };
    const list = await C.readInstalled(places(), io);
    expect(list.groups.map((g) => [g.key, g.count, g.unread])).toEqual([
      ['server', 2, undefined], ['bruno', 2, undefined], ['runtime', 2, undefined], ['pages', 1, undefined], ['system', 2, undefined],
    ]);
    expect(log.filter((line) => line.startsWith('open'))).toEqual(Array(log.length / 2).fill('open r'));
    expect(log.filter((line) => line === 'close')).toHaveLength(log.length / 2);
    expect(log.length).toBeGreaterThanOrEqual(8);
    // A read that fails, a check that fails, a close that fails: each file is still closed, and the list says why.
    let closed = 0;
    const failing = (part) => ({
      stat: async () => { if (part === 'stat') throw new Error('stat'); return { isFile: () => true, size: 2 }; },
      readFile: async () => { if (part === 'read') throw new Error('read'); return '{}'; },
      close: async () => { closed += 1; if (part === 'close') throw new Error('close'); },
    });
    for (const part of ['stat', 'read']) {
      closed = 0;
      const broken = await C.readInstalled(places(), { ...fs.promises, open: async () => failing(part) });
      expect([part, broken.groups[0].unread, closed > 0]).toEqual([part, 'not_readable', true]);
    }
    closed = 0;
    const closes = await C.readInstalled(places(), { ...fs.promises, open: async () => failing('close') });
    expect([closes.groups[0].unread, closes.groups[0].count, closed > 0]).toEqual([undefined, 0, true]);
  });

  test('the same list as a workbook: every component with its group, then the licences counted', async () => {
    const list = await C.readInstalled(places());
    const sheets = C.sheetsOf(list);
    expect(sheets.map((s) => [s.name, s.columns.map((c) => c.title), s.rows.length])).toEqual([
      ['Components', ['Group', 'Name', 'Version', 'Licence'], 9],
      ['Licences', ['Group', 'Licence', 'Components'], 5],
    ]);
    expect(sheets[0].rows[0]).toEqual(['OSCAR server: npm packages', 'express', '5.3.0', 'MIT']);
    expect(sheets[0].rows.find((r) => r[1] === 'Node.js')).toEqual(['Node.js and what it carries', 'Node.js', '24.1.0', 'not stated']);
    expect(sheets[1].rows[0]).toEqual(['OSCAR server: npm packages', 'MIT', 2]);
    const file = workbook(sheets);
    expect(Buffer.isBuffer(file)).toBe(true);
    expect(file.subarray(0, 2).toString('latin1')).toBe('PK');
    expect(C.sheetsOf(null).map((s) => s.rows)).toEqual([[], []]);
  });
});

describe('what this server itself carries', () => {
  afterEach(() => C._forget());

  test('read once: the same answer comes back', async () => {
    const first = C.installed();
    expect(C.installed()).toBe(first);
    C._forget();
    expect(C.installed()).not.toBe(first);
    await first;
  });

  test('the server\'s own packages are there, each with a version, and none that only development needs', async () => {
    const list = await C.installed();
    const server = list.groups.find((g) => g.key === 'server');
    const own = require('../../package.json');
    for (const name of Object.keys(own.dependencies)) {
      const row = server.components.find((c) => c.name === name);
      expect([name, typeof row?.version]).toEqual([name, 'string']);
    }
    for (const name of Object.keys(own.devDependencies)) {
      if (Object.hasOwn(own.dependencies, name)) continue;
      // A development package may also be something a server package needs; jest and eslint are not.
      if (['jest', 'eslint', 'supertest'].includes(name)) expect(server.components.map((c) => c.name)).not.toContain(name);
    }
    expect(server.components.find((c) => c.name === 'express').licence).toBe('MIT');
    expect(list.groups.find((g) => g.key === 'pages').components.map((c) => c.name)).toEqual(['vanilla-jsoneditor']);
    expect(list.groups.find((g) => g.key === 'runtime').components[0]).toEqual({ name: 'Node.js', version: process.versions.node, licence: '' });
    expect(list.total).toBe(list.groups.reduce((sum, g) => sum + g.count, 0));
  });
});
