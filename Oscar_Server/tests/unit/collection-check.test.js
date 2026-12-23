// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * collection-check.test.js — #1671: the server reads the collection's folder
 * and compares it with the manifest the release published
 * (src/worker/collectionCheck.js).
 *
 * The folder read here is a copy of the repository's own collection, made
 * for this file: what a run copies of it, and its VERSION. The manifest is
 * made from that copy at the start, so the tests hold whatever the
 * repository's collection and its published manifest are at the time.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const C = require('../../src/worker/collectionCheck');
const F = require('../../src/utils/collectionFingerprint');
const { COLLECTION_DIRS, COLLECTION_FILES } = require('../../src/run-pod/runLayout');

const REPO_COLLECTION = path.join(__dirname, '..', '..', '..', 'Bruno_Collection');
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-collection-check-'));
const COPY = path.join(ROOT, 'collection');

// A clock ten seconds ahead: every file's dates have settled, so a hash is
// kept from one check to the next.
const later = () => ({ nowMs: Date.now() + 10_000 });

let manifest;
const check = (options = later()) => C.compareFolder(COPY, manifest, options);
const at = (name) => path.join(COPY, ...name.split('/'));

// What a file holds, or null when it is not there: read in one go, with no
// look at the path first.
function contentOrNull(file) {
  try {
    return fs.readFileSync(file);
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

// A file's dates, read from the file once it is open.
function datesOf(file) {
  const fd = fs.openSync(file, 'r');
  try {
    return fs.fstatSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

async function withFile(name, content, run) {
  const file = at(name);
  const before = contentOrNull(file);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  try {
    return await run();
  } finally {
    if (before === null) fs.rmSync(file, { force: true }); else fs.writeFileSync(file, before);
  }
}

beforeAll(async () => {
  fs.mkdirSync(COPY);
  for (const dir of COLLECTION_DIRS) fs.cpSync(path.join(REPO_COLLECTION, dir), path.join(COPY, dir), { recursive: true });
  for (const file of [...COLLECTION_FILES, 'VERSION']) fs.copyFileSync(path.join(REPO_COLLECTION, file), path.join(COPY, file));
  const files = await C.filesOf(COPY);
  manifest = { collection: fs.readFileSync(path.join(COPY, 'VERSION'), 'utf8').trim(), files: { ...files } };
});

afterAll(() => {
  fs.rmSync(ROOT, { recursive: true, force: true });
});

beforeEach(() => {
  C._forget();
});

describe('the folder as published', () => {
  test('reports nothing: same, no file named', async () => {
    const found = await check();
    expect([found.state, found.changed, found.added, found.missing]).toEqual(['same', [], [], []]);
    expect(found.published).toBe(manifest.collection);
    expect(found.fingerprint).toBe(F.fingerprintOf(manifest.files));
    expect(F.runLineOf(found)).toBeNull();
  });

  test('holds what a run copies: the collection\'s folders, file by file, and its two files', () => {
    const names = Object.keys(manifest.files);
    expect(names.length).toBeGreaterThan(100);
    for (const name of names) {
      const top = name.split('/')[0];
      expect([name, COLLECTION_DIRS.includes(top) || COLLECTION_FILES.includes(name)]).toEqual([name, true]);
      expect([name, manifest.files[name]]).toEqual([name, expect.stringMatching(/^[0-9a-f]{64}$/)]);
    }
    for (const dir of COLLECTION_DIRS) expect([dir, names.some((name) => name.startsWith(`${dir}/`))]).toEqual([dir, true]);
    for (const file of COLLECTION_FILES) expect(names).toContain(file);
    expect(names).not.toContain('VERSION');
  });

  test('what a run does not copy is not looked at', async () => {
    fs.mkdirSync(at('environments'), { recursive: true });
    fs.mkdirSync(at('Validation_Reports'), { recursive: true });
    await withFile('environments/Mine.yml', 'name: mine\n', () => withFile('Validation_Reports/report.html', '<p>', () => withFile('README.md', '# mine\n', async () => {
      expect((await check()).state).toBe('same');
    })));
  });
});

describe('a file that is not as published', () => {
  const SCRIPT = 'library-bruno/offers.js';

  test('one file changed: the difference is seen and names the file, and the line of a run\'s log names it', async () => {
    const original = fs.readFileSync(at(SCRIPT));
    await withFile(SCRIPT, Buffer.concat([original, Buffer.from('\n// one line more\n')]), async () => {
      const found = await check();
      expect([found.state, found.changed, found.added, found.missing]).toEqual(['differs', [SCRIPT], [], []]);
      expect(F.runLineOf(found).text).toContain(`1 changed (${SCRIPT})`);
      expect(found.fingerprint).not.toBe(F.fingerprintOf(manifest.files));
    });
    expect((await check()).state).toBe('same');
  });

  test('one character changed, the size and the dates kept: seen as well', async () => {
    const file = at(SCRIPT);
    const original = fs.readFileSync(file);
    const dates = datesOf(file);
    expect((await check()).state).toBe('same');
    const other = Buffer.from(original);
    const position = other.indexOf(Buffer.from('a'));
    other[position] = 'b'.codePointAt(0);
    fs.writeFileSync(file, other);
    fs.utimesSync(file, dates.atime, dates.mtime);
    try {
      expect(other.length).toBe(original.length);
      expect(other.equals(original)).toBe(false);
      expect((await check()).changed).toEqual([SCRIPT]);
    } finally {
      fs.writeFileSync(file, original);
    }
  });

  test('the same lines ending in CR LF: not a difference', async () => {
    const text = fs.readFileSync(at(SCRIPT), 'utf8').replaceAll('\r\n', '\n');
    await withFile(SCRIPT, text.replaceAll('\n', '\r\n'), async () => {
      expect((await check()).state).toBe('same');
    });
  });

  test('a file added, in a folder of requests and in a folder of its own', async () => {
    await withFile('02-Common Requests/99. One more.yml', 'info:\n  name: one more\n', () => withFile('library-bruno/deeper/still/extra.js', '// extra\n', async () => {
      const found = await check();
      expect([found.state, found.changed, found.missing]).toEqual(['differs', [], []]);
      expect(found.added).toEqual(['02-Common Requests/99. One more.yml', 'library-bruno/deeper/still/extra.js']);
    }));
    fs.rmSync(at('library-bruno/deeper'), { recursive: true, force: true });
  });

  test('a file missing', async () => {
    const file = at('opencollection.yml');
    const original = fs.readFileSync(file);
    fs.rmSync(file);
    try {
      const found = await check();
      expect([found.state, found.changed, found.added, found.missing]).toEqual(['differs', [], [], ['opencollection.yml']]);
    } finally {
      fs.writeFileSync(file, original);
    }
  });

  test('a folder in a file\'s place, and a file in a folder\'s place', async () => {
    const file = at('opencollection.yml');
    const original = fs.readFileSync(file);
    fs.rmSync(file);
    fs.mkdirSync(file);
    try {
      const found = await check();
      expect(found.state).toBe('differs');
      expect(found.changed).toEqual(['opencollection.yml']);
    } finally {
      fs.rmSync(file, { recursive: true, force: true });
      fs.writeFileSync(file, original);
    }
    const folder = at('04-Exchange');
    const aside = path.join(ROOT, 'exchange-aside');
    fs.renameSync(folder, aside);
    fs.writeFileSync(folder, 'not a folder');
    try {
      const found = await check();
      expect(found.state).toBe('differs');
      expect(found.added).toEqual(['04-Exchange']);
      expect(found.missing.length).toBeGreaterThan(0);
      expect(found.missing.every((name) => name.startsWith('04-Exchange/'))).toBe(true);
    } finally {
      fs.rmSync(folder, { force: true });
      fs.renameSync(aside, folder);
    }
  });

  test('a link in a file\'s place is a difference, whatever it points at', async () => {
    const file = at(SCRIPT);
    const aside = path.join(ROOT, 'offers-aside.js');
    fs.renameSync(file, aside);
    let linked = true;
    try {
      fs.symlinkSync(aside, file);
    } catch {
      linked = false;   // Windows without the right to make links: CI makes them
    }
    try {
      if (linked) {
        const found = await check();
        expect([found.state, found.changed]).toEqual(['differs', [SCRIPT]]);
      }
    } finally {
      fs.rmSync(file, { force: true });
      fs.renameSync(aside, file);
    }
  });

  test('more entries than the limit: the others are not read, and that is a difference', async () => {
    const found = await C.compareFolder(COPY, manifest, { ...later(), maxEntries: 12 });
    expect(found.state).toBe('differs');
    expect(found.added).toEqual(['(over 12 entries: the others were not read)']);
    expect(found.missing.length).toBe(Object.keys(manifest.files).length - 12);
    expect(C.MAX_ENTRIES).toBe(5000);
  });

  test('the limit is far above what the collection holds', async () => {
    const total = Object.keys(manifest.files).length;
    expect(total).toBeLessThan(C.MAX_ENTRIES / 5);
    expect((await C.compareFolder(COPY, manifest, { ...later(), maxEntries: total + 60 })).state).toBe('same');
  });

  test('the limit is the number of entries and of folders gone into, to the unit', async () => {
    const foldersIn = (dir) => 1 + fs.readdirSync(at(dir), { recursive: true, withFileTypes: true }).filter((entry) => entry.isDirectory()).length;
    const exact = Object.keys(manifest.files).length + COLLECTION_DIRS.reduce((sum, dir) => sum + foldersIn(dir), 0);
    expect((await C.compareFolder(COPY, manifest, { ...later(), maxEntries: exact })).state).toBe('same');
    const oneLess = await C.compareFolder(COPY, manifest, { ...later(), maxEntries: exact - 1 });
    expect([oneLess.state, oneLess.added]).toEqual(['differs', [`(over ${exact - 1} entries: the others were not read)`]]);
  });

  test('folders with nothing in them are counted too: a tree of empty folders is not gone into without end', async () => {
    const base = at('library-bruno/empty');
    for (let i = 0; i < 30; i++) fs.mkdirSync(path.join(base, `d${i}`, 'e', 'f'), { recursive: true });
    const spy = jest.spyOn(fs.promises, 'readdir');
    try {
      const total = Object.keys(manifest.files).length;
      const found = await C.compareFolder(COPY, manifest, { ...later(), maxEntries: total + 60 });
      expect(found.state).toBe('differs');
      expect(found.added).toEqual([`(over ${total + 60} entries: the others were not read)`]);
      // The folders three levels down were never listed.
      expect(spy.mock.calls.filter((call) => String(call[0]).endsWith(`${path.sep}f`))).toEqual([]);
    } finally {
      spy.mockRestore();
      fs.rmSync(base, { recursive: true, force: true });
    }
  });
});

describe('the version the folder states', () => {
  test('another version: other_version, and its files are not compared', async () => {
    await withFile('VERSION', 'OTST_V9.9.9\n', () => withFile('library-bruno/offers.js', '// replaced\n', async () => {
      const found = await check();
      expect([found.state, found.version, found.published]).toEqual(['other_version', 'OTST_V9.9.9', manifest.collection]);
      expect([found.changed, found.added, found.missing]).toEqual([[], [], []]);
      expect(F.runLineOf(found).level).toBe('info');
    }));
  });

  test('no version stated: other_version too', async () => {
    const file = at('VERSION');
    const original = fs.readFileSync(file);
    fs.rmSync(file);
    try {
      expect((await check()).state).toBe('other_version');
      fs.writeFileSync(file, '   \n');
      expect((await check()).state).toBe('other_version');
    } finally {
      fs.writeFileSync(file, original);
    }
  });
});

describe('what is read at each check', () => {
  const contentReads = (spy) => spy.mock.calls.map((call) => String(call[0])).filter((file) => path.basename(file) !== 'VERSION');

  test('a folder that did not change is listed, and no file\'s content is read again', async () => {
    const spy = jest.spyOn(fs.promises, 'readFile');
    try {
      await check();
      expect(contentReads(spy)).toHaveLength(Object.keys(manifest.files).length);
      spy.mockClear();
      expect((await check()).state).toBe('same');
      expect(contentReads(spy)).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });

  test('after a change, the changed file alone is read again', async () => {
    await check();
    const spy = jest.spyOn(fs.promises, 'readFile');
    try {
      await withFile('03-Refund/extra.yml', 'info:\n  name: extra\n', async () => {
        expect((await check()).added).toEqual(['03-Refund/extra.yml']);
        expect(contentReads(spy)).toEqual([at('03-Refund/extra.yml')]);
      });
    } finally {
      spy.mockRestore();
    }
  });

  test('a file whose dates are of this instant is read again at the next check', async () => {
    const now = { nowMs: Date.now() };
    await withFile('03-Refund/young.yml', 'info:\n  name: young\n', async () => {
      await check(now);
      const spy = jest.spyOn(fs.promises, 'readFile');
      try {
        await check(now);
        expect(contentReads(spy)).toContain(at('03-Refund/young.yml'));
      } finally {
        spy.mockRestore();
      }
    });
    expect(C.SETTLED_MS).toBe(2000);
  });

  test('a file whose content was changed and whose date was put back has not settled either', async () => {
    const now = { nowMs: Date.now() };
    await withFile('03-Refund/put-back.yml', 'info:\n  name: put back\n', async () => {
      const hourAgo = new Date(Date.now() - 3_600_000);
      fs.utimesSync(at('03-Refund/put-back.yml'), hourAgo, hourAgo);
      await check(now);
      const spy = jest.spyOn(fs.promises, 'readFile');
      try {
        await check(now);
        expect(contentReads(spy)).toContain(at('03-Refund/put-back.yml'));
      } finally {
        spy.mockRestore();
      }
    });
  });

  test('a file larger than a file of the collection can be is a difference, and is not read', async () => {
    const big = at('data_base/huge.json');
    fs.writeFileSync(big, '');
    fs.truncateSync(big, C.MAX_FILE_BYTES + 1);
    const spy = jest.spyOn(fs.promises, 'readFile');
    try {
      const found = await check();
      expect([found.state, found.added]).toEqual(['differs', ['data_base/huge.json']]);
      expect(contentReads(spy)).not.toContain(big);
      expect(C.MAX_FILE_BYTES).toBe(64 * 1024 * 1024);
    } finally {
      spy.mockRestore();
      fs.rmSync(big, { force: true });
    }
  });

  test('a file dated after now is read at every check', async () => {
    const file = at('library-bruno/offers.js');
    const dates = datesOf(file);
    const ahead = new Date(Date.now() + 3_600_000);
    fs.utimesSync(file, ahead, ahead);
    try {
      await check();
      const spy = jest.spyOn(fs.promises, 'readFile');
      try {
        expect((await check()).state).toBe('same');
        expect(contentReads(spy)).toEqual([file]);
      } finally {
        spy.mockRestore();
      }
    } finally {
      fs.utimesSync(file, dates.atime, dates.mtime);
    }
  });
});

describe('the server\'s own check', () => {
  const env = { ...process.env };
  const published = C.publishedManifest();

  beforeEach(() => {
    process.env.COLLECTION_PATH = COPY;
    delete process.env.RUN_ISOLATION;
  });

  afterEach(() => {
    for (const name of ['COLLECTION_PATH', 'RUN_ISOLATION']) {
      if (env[name] === undefined) delete process.env[name]; else process.env[name] = env[name];
    }
    jest.restoreAllMocks();
  });

  test('compares the folder COLLECTION_PATH names with the manifest in the server\'s image', async () => {
    expect(F.isManifest(published)).toBe(true);
    const found = await C.checkCollection();
    expect(found.published).toBe(published.collection);
    // The copy is the repository's collection: as published when the
    // repository is at the release's version, another version between two.
    expect(found.state).toBe(manifest.collection === published.collection ? 'same' : 'other_version');
  });

  test('a server whose image holds no manifest it can read compares nothing, and a run\'s log says so', async () => {
    for (const held of [null, 'not a manifest\n', '']) {
      let fresh;
      jest.isolateModules(() => { fresh = require('../../src/worker/collectionCheck'); });
      const real = fs.readFileSync;
      const spy = jest.spyOn(fs, 'readFileSync').mockImplementation((file, ...rest) => {
        if (String(file) !== fresh.MANIFEST_FILE) return real(file, ...rest);
        if (held === null) throw Object.assign(new Error('no such file'), { code: 'ENOENT' });
        return held;
      });
      try {
        expect(fresh.publishedManifest()).toBeNull();
        const found = await fresh.checkCollection();
        expect([held, found.state, found.reason]).toEqual([held, 'not_compared', 'no-manifest']);
        expect(F.runLineOf(found)).toEqual({ level: 'info', text: 'The collection this run starts was not compared with a release\'s: this server holds no published manifest.' });
      } finally {
        spy.mockRestore();
      }
    }
  });

  test('the manifest is read once, however many checks are made', async () => {
    let fresh;
    jest.isolateModules(() => { fresh = require('../../src/worker/collectionCheck'); });
    const spy = jest.spyOn(fs, 'readFileSync');
    await fresh.checkCollection();
    await fresh.checkCollection();
    fresh.publishedManifest();
    expect(spy.mock.calls.filter((call) => String(call[0]) === fresh.MANIFEST_FILE)).toHaveLength(1);
  });

  test('checks asked at the same moment share one reading', async () => {
    const spy = jest.spyOn(fs.promises, 'readdir');
    const [first, second, third] = [C.checkCollection(), C.checkCollection(), C.checkCollection()];
    expect(second).toBe(first);
    expect(third).toBe(first);
    await first;
    const once = spy.mock.calls.length;
    expect(once).toBeGreaterThan(0);
    await C.checkCollection();
    expect(spy.mock.calls.length).toBe(2 * once);
  });

  test('with a pod per run nothing is compared, and the folder is not read', async () => {
    const spy = jest.spyOn(fs.promises, 'readdir');
    for (const mode of ['pod', ' POD ']) {
      process.env.RUN_ISOLATION = mode;
      expect(await C.checkCollection()).toMatchObject({ state: 'not_compared', reason: 'pod' });
    }
    expect(spy).not.toHaveBeenCalled();
    for (const mode of ['local', 'isolated', '']) {
      process.env.RUN_ISOLATION = mode;
      expect([mode, (await C.checkCollection()).state === 'not_compared']).toEqual([mode, false]);
    }
  });

  test('with no collection named nothing is compared', async () => {
    delete process.env.COLLECTION_PATH;
    expect(await C.checkCollection()).toMatchObject({ state: 'not_compared', reason: 'no-collection' });
  });

  test('a folder that cannot be read is unreadable, with the error\'s code, and nothing is thrown', async () => {
    jest.spyOn(fs.promises, 'readdir').mockRejectedValue(Object.assign(new Error('EACCES: permission denied, scandir \'/collection/library-bruno\''), { code: 'EACCES' }));
    const found = await C.checkCollection();
    expect(found).toMatchObject({ state: 'unreadable', reason: 'EACCES' });
    expect(JSON.stringify(found)).not.toContain('permission denied');
    expect(F.runLineOf(found).text).toContain('could not be read (EACCES)');
  });

  test('an entry that cannot be looked at is unreadable too: only "not there" is read as absent', async () => {
    jest.spyOn(fs.promises, 'lstat').mockRejectedValue(Object.assign(new Error('refused'), { code: 'EACCES' }));
    expect(await C.checkCollection()).toMatchObject({ state: 'unreadable', reason: 'EACCES' });
  });

  test('a folder that is not there: every published file is missing', async () => {
    process.env.COLLECTION_PATH = path.join(ROOT, 'no-such-folder');
    fs.mkdirSync(process.env.COLLECTION_PATH);
    fs.writeFileSync(path.join(process.env.COLLECTION_PATH, 'VERSION'), `${published.collection}\n`);
    const found = await C.checkCollection();
    expect(found.state).toBe('differs');
    expect(found.missing).toHaveLength(Object.keys(published.files).length);
  });

  test('the metrics\' reading is the last one while it is a few seconds old, then a new one', async () => {
    const spy = jest.spyOn(fs.promises, 'readdir');
    const clock = jest.spyOn(Date, 'now');
    const start = 1_800_000_000_000;
    clock.mockReturnValue(start);
    await C.currentCheck();
    const once = spy.mock.calls.length;
    expect(once).toBeGreaterThan(0);
    clock.mockReturnValue(start + C.FRESH_MS - 1);
    await C.currentCheck();
    expect(spy.mock.calls.length).toBe(once);
    clock.mockReturnValue(start + C.FRESH_MS);
    await C.currentCheck();
    expect(spy.mock.calls.length).toBe(2 * once);
    expect(C.FRESH_MS).toBe(10_000);
  });

  test('a run\'s own check is a new reading, however young the last one', async () => {
    const spy = jest.spyOn(fs.promises, 'readdir');
    await C.currentCheck();
    const once = spy.mock.calls.length;
    await C.checkCollection();
    expect(spy.mock.calls.length).toBe(2 * once);
  });
});
