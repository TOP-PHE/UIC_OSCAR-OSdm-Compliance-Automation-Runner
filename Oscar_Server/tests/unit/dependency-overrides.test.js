// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * The `overrides` of the two package files, and what they are there for (#1501).
 *
 * An override outranks every range a package asks for, so:
 *  - written as an exact version it is a ceiling, and no later fix gets in;
 *  - it can put a package under one that cannot work with it. minimatch 11
 *    is that for a glob below 14: the parts of a pattern are no longer
 *    regular expressions, which those versions of glob read.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { builtinModules } = require('node:module');

const SERVER = path.join(__dirname, '..', '..');
const COLLECTION = path.join(SERVER, '..', 'Bruno_Collection');
const TREES = [
  { name: 'the server', dir: SERVER },
  { name: 'the Bruno CLI', dir: path.join(SERVER, 'bruno-cli') },
];
const json = (dir, file) => JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));

/** [major, minor, patch] of a plain version, else null. */
function numbersOf(version) {
  const parts = String(version).split('.');
  if (parts.length !== 3 || parts.some(part => !/^\d+$/.test(part))) return null;
  return parts.map(Number);
}

/** -1, 0 or 1. */
function compare(a, b) {
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return 0;
}

/** Whether a plain `version` is `floor` ([major, minor, patch]) or above. */
function atLeast(version, floor) {
  const got = numbersOf(version);
  return got !== null && compare(got, floor) >= 0;
}

/** Whether `version` is in `^floor`: the same major, and not below the floor. */
function inCaret(version, range) {
  const floor = numbersOf(range.slice(1));
  const got = numbersOf(version);
  return range.startsWith('^') && floor !== null && got !== null && got[0] === floor[0] && compare(got, floor) >= 0;
}

/** Every [where, value] of an overrides object, nested ones included. */
function overrideValues(overrides, where = '') {
  return Object.entries(overrides || {}).flatMap(([name, value]) => {
    const at = where ? `${where} > ${name}` : name;
    return typeof value === 'string' ? [[at, value]] : overrideValues(value, at);
  });
}

/** Where the lockfile holds what a package at `from` gets for `name`: its own copy, else the nearest above. */
function resolvedKey(packages, from, name) {
  let at = from;
  for (;;) {
    const key = `${at ? `${at}/` : ''}node_modules/${name}`;
    if (packages[key]) return key;
    if (!at) return null;
    const cut = at.lastIndexOf('/node_modules/');
    at = cut === -1 ? '' : at.slice(0, cut);
  }
}

/** The lockfile entry a package at `from` gets for `name`. */
function resolved(packages, from, name) {
  const key = resolvedKey(packages, from, name);
  return key === null ? null : packages[key];
}

/** The names of every package `name` loads when the root requires it: itself and what it depends on, all the way down. */
function loadedWith(packages, name) {
  const first = resolvedKey(packages, '', name);
  const seen = new Set(first === null ? [] : [first]);
  for (const key of seen) {
    for (const dependency of Object.keys(packages[key].dependencies || {})) {
      const next = resolvedKey(packages, key, dependency);
      if (next !== null) seen.add(next);
    }
  }
  return [...seen].map(key => key.slice(key.lastIndexOf('node_modules/') + 'node_modules/'.length));
}

/** The package a `require()` names, or null for a file of the collection or a module of Node. */
function packageRequired(specifier) {
  if (/^[./]/.test(specifier) || specifier.startsWith('node:') || builtinModules.includes(specifier)) return null;
  return specifier.split('/').slice(0, specifier.startsWith('@') ? 2 : 1).join('/');
}

/** Every package the scripts under `dir` require: the library's files and the request files. */
function packagesRequiredUnder(dir) {
  const files = fs.readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && /\.(?:js|cjs|mjs|yml|yaml|bru)$/.test(entry.name) && !entry.parentPath.split(path.sep).includes('node_modules'));
  const found = files.flatMap((file) => {
    const text = fs.readFileSync(path.join(file.parentPath, file.name), 'utf8');
    return [...text.matchAll(/\brequire\(\s*["'`]([^"'`]+)["'`]\s*\)/g)].map(match => packageRequired(match[1]));
  });
  return [...new Set(found.filter(Boolean))].sort((a, b) => a.localeCompare(b));
}

const named = (packages, name) => Object.entries(packages).filter(([key]) => key === `node_modules/${name}` || key.endsWith(`/node_modules/${name}`));

/** The lockfile holds no `name` below `floor`, and the override of `name` is a floor at or above it. */
function expectFloor(pkg, packages, name, floor) {
  const held = named(packages, name).map(([key, entry]) => [key, entry.version]);
  expect(held.length).toBeGreaterThan(0);
  expect(held.filter(([, version]) => !atLeast(version, floor))).toEqual([]);
  expect(pkg.overrides[name]).toMatch(/^\^\d+\.\d+\.\d+$/);
  expect(atLeast(pkg.overrides[name].slice(1), floor)).toBe(true);
}

describe.each(TREES)('the overrides of $name', ({ dir }) => {
  const pkg = json(dir, 'package.json');
  const { packages } = json(dir, 'package-lock.json');

  test('each one is a floor (^) or a reference to a dependency ($), never an exact version', () => {
    const values = overrideValues(pkg.overrides);
    expect(values.length).toBeGreaterThan(0);
    const wrong = values.filter(([, value]) => !/^\^\d+\.\d+\.\d+$/.test(value) && !/^\$[a-z@][a-z0-9@/._-]*$/.test(value));
    expect(wrong).toEqual([]);
  });

  test('the lockfile holds no minimatch from 7.0.0 up to 11.0.0', () => {
    const held = named(packages, 'minimatch').map(([key, entry]) => [key, entry.version]);
    expect(held.length).toBeGreaterThan(0);
    const inRange = held.filter(([, version]) => {
      const got = numbersOf(version);
      return got === null || (compare(got, [7, 0, 0]) >= 0 && compare(got, [11, 0, 1]) < 0);
    });
    expect(inRange).toEqual([]);
  });

  test('every glob gets a minimatch of the range it asks for', () => {
    const globs = named(packages, 'glob');
    expect(globs.length).toBeGreaterThan(0);
    const wrong = globs.filter(([key, entry]) => {
      const got = resolved(packages, key, 'minimatch');
      return !got || !inCaret(got.version, entry.dependencies.minimatch);
    }).map(([key, entry]) => `${key}@${entry.version} asks ${entry.dependencies.minimatch}`);
    expect(wrong).toEqual([]);
  });
});

/**
 * The floors of the Bruno CLI's tree that are fixes and nothing else.
 *
 * axios 1.22.0 (#1675, #1691): the first version without the advisory on
 * allowAbsoluteUrls. @usebruno/cli 4.4.0 asks for 1.21.0 itself: the override
 * takes it one minor above, which the replay of the 3.8 scenarios allows
 * (the same recordings with the two trees). To be read again when the CLI
 * moves.
 *
 * js-yaml 4.3.3 and ws 8.23.2 (#1806): the first versions without the
 * advisories the image scan reported on 31 December 2026. @usebruno/cli and
 * @usebruno/converters ask for js-yaml 4.3.2, @usebruno/requests for ws
 * 8.21.3. A run loads both packages: the proof is the replay of the 3.8
 * scenarios, which gives the same recordings with the two trees.
 *
 * rimraf 6.1.7 (#1810): the first version that asks for a glob with every
 * fix of the advisories on glob 9.2.0 to 15.0.13 (`glob` `^15.0.19`; rimraf
 * 6.1.4, the floor of #1501, asks `^14.0.3`, under which the newest glob is
 * 14.0.9). Two Google libraries declare rimraf and no file requires it, and
 * no run loads glob: the proof is the replay of the 3.8 scenarios with a
 * tree from which the packages that differ are removed. The floor is on
 * rimraf, the package that asks, and the test below holds what it is for.
 */
describe('the floors of the Bruno CLI\'s tree that are fixes', () => {
  const dir = path.join(SERVER, 'bruno-cli');
  const pkg = json(dir, 'package.json');
  const { packages } = json(dir, 'package-lock.json');
  const FIXES = { axios: [1, 22, 0], 'js-yaml': [4, 3, 3], ws: [8, 23, 2], rimraf: [6, 1, 7] };

  test.each(Object.entries(FIXES))('the lockfile holds no %s below its fix, and the override is a floor at or above it', (name, floor) => {
    expectFloor(pkg, packages, name, floor);
  });

  test('the lockfile holds no glob below 15.0.14, the first version with every fix', () => {
    const held = named(packages, 'glob').map(([key, entry]) => [key, entry.version]);
    expect(held.length).toBeGreaterThan(0);
    expect(held.filter(([, version]) => !atLeast(version, [15, 0, 14]))).toEqual([]);
  });
});

/**
 * The floor of the server's own tree that is a fix (#1812).
 *
 * glob 15.0.14 is the first version with every fix of the advisories on glob
 * 9.2.0 to 15.0.13. In the server glob is a development package: Jest 30.5.2
 * asks for the series 13 and test-exclude 7 for the series 10, so the
 * override is what decides; it was `^14` since #1501, for minimatch 11.
 * Jest calls `glob.sync(pattern, { windowsPathsNoEscape: true })` in three
 * places: a coverage threshold keyed by a pattern, `projects` given as a
 * pattern, and the files named beside a module that is not found. The proof
 * is those three calls with the two versions, then the whole suite with its
 * coverage report.
 */
describe('the floor of the server\'s own tree that is a fix', () => {
  const pkg = json(SERVER, 'package.json');
  const { packages } = json(SERVER, 'package-lock.json');

  test('the lockfile holds no glob below 15.0.14, and the override is a floor at or above it', () => {
    expectFloor(pkg, packages, 'glob', [15, 0, 14]);
  });
});

/**
 * Three floors of the Bruno CLI's tree are versions published as ES modules
 * only (#1651, #1675): parse5 from 8, css-what from 8 and domutils from 4
 * have no CommonJS build, and
 * their fixes are in those versions alone. Bruno's developer sandbox compiles
 * what a script requires as CommonJS (`sandbox/node-vm/cjs-loader.js` of
 * `@usebruno/js`), so a script cannot require them, nor a package that
 * requires one of them: the run's step fails on "Error loading module".
 * Nothing of a run loads them today; this is what keeps it so.
 */
describe('the packages of the Bruno CLI\'s tree that a script cannot require', () => {
  const dir = path.join(SERVER, 'bruno-cli');
  const pkg = json(dir, 'package.json');
  const { packages } = json(dir, 'package-lock.json');
  const FLOORS = { parse5: [8, 1, 1], 'css-what': [8, 1, 0], domutils: [4, 1, 0] };

  test.each(Object.entries(FLOORS))('the lockfile holds no %s below its fix, and the override is a floor at or above it', (name, floor) => {
    expectFloor(pkg, packages, name, floor);
  });

  test('the collection requires no package that loads one of them', () => {
    const required = packagesRequiredUnder(COLLECTION);
    // The reading finds what the collection does require.
    expect(required).toContain('ajv');
    const wrong = required.filter(name => loadedWith(packages, name).some(loaded => Object.hasOwn(FLOORS, loaded)));
    expect(wrong).toEqual([]);
  });

  test('cheerio, which Bruno offers to scripts, is one of the packages that load them', () => {
    expect(loadedWith(packages, 'cheerio')).toEqual(expect.arrayContaining(['cheerio', 'parse5', 'css-what', 'domutils']));
    // domutils 4 took htmlparser2 with it (#1675): a script could require that one before.
    expect(loadedWith(packages, 'htmlparser2')).toEqual(expect.arrayContaining(['domutils']));
    expect(loadedWith(packages, 'ajv')).not.toEqual(expect.arrayContaining(['parse5']));
  });
});

describe('the helpers of this file', () => {
  test('a caret range keeps the major and starts at its floor', () => {
    expect(inCaret('11.0.9', '^11.0.5')).toBe(true);
    expect(inCaret('11.0.4', '^11.0.5')).toBe(false);
    expect(inCaret('11.0.9', '^10.2.2')).toBe(false);
    expect(inCaret('11.0.9', '11.0.9')).toBe(false);
    expect(inCaret('11.0.9-beta', '^11.0.5')).toBe(false);
  });

  test('a package gets its own copy first, then the nearest one above it', () => {
    const packages = {
      'node_modules/minimatch': { version: '3.1.5' },
      'node_modules/glob/node_modules/minimatch': { version: '11.0.9' },
      'node_modules/a/node_modules/b': { version: '1.0.0' },
    };
    expect(resolved(packages, 'node_modules/glob', 'minimatch').version).toBe('11.0.9');
    expect(resolved(packages, 'node_modules/a/node_modules/b', 'minimatch').version).toBe('3.1.5');
    expect(resolved(packages, 'node_modules/a', 'nothing')).toBeNull();
  });

  test('nested overrides are read too', () => {
    expect(overrideValues({ a: '^1.0.0', b: { c: '2.0.0' } })).toEqual([['a', '^1.0.0'], ['b > c', '2.0.0']]);
  });

  test('a floor is met by its own version and by a later one, never by an earlier one or by a version with a suffix', () => {
    expect(atLeast('8.1.1', [8, 1, 1])).toBe(true);
    expect(atLeast('9.0.0', [8, 1, 1])).toBe(true);
    expect(atLeast('8.1.0', [8, 1, 1])).toBe(false);
    expect(atLeast('7.3.0', [8, 1, 1])).toBe(false);
    expect(atLeast('8.1.1-beta', [8, 1, 1])).toBe(false);
  });

  test('what a package loads is itself and its dependencies all the way down, each from the copy it gets', () => {
    const packages = {
      'node_modules/a': { dependencies: { b: '^1.0.0' } },
      'node_modules/b': { dependencies: { c: '^1.0.0', a: '^1.0.0' } },
      'node_modules/c': {},
      'node_modules/b/node_modules/c': { dependencies: { '@scope/d': '^2.0.0' } },
      'node_modules/@scope/d': {},
      'node_modules/e': {},
    };
    expect(loadedWith(packages, 'a').sort((x, y) => x.localeCompare(y))).toEqual(['@scope/d', 'a', 'b', 'c']);
    expect(loadedWith(packages, 'e')).toEqual(['e']);
    expect(loadedWith(packages, 'nothing')).toEqual([]);
  });

  test('a require names a package, unless it names a file or a module of Node', () => {
    expect(packageRequired('ajv')).toBe('ajv');
    expect(packageRequired('ajv/dist/2020')).toBe('ajv');
    expect(packageRequired('@usebruno/js/src/x')).toBe('@usebruno/js');
    expect(packageRequired('./validators')).toBeNull();
    expect(packageRequired('../library-bruno/offers.js')).toBeNull();
    expect(packageRequired('/abs/file.js')).toBeNull();
    expect(packageRequired('fs')).toBeNull();
    expect(packageRequired('node:crypto')).toBeNull();
  });

  test('the packages required under a folder are read from every file below it', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-requires-'));
    try {
      fs.mkdirSync(path.join(dir, 'deep', 'er'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'one.js'), 'const a = require("ajv"); const f = require(\'fs\'); require( `cheerio` );');
      fs.writeFileSync(path.join(dir, 'deep', 'er', 'two.yml'), 'script: |-\n  const p = require(\'parse5\');\n  const l = require("./local");\n  notrequire("x");');
      expect(packagesRequiredUnder(dir)).toEqual(['ajv', 'cheerio', 'parse5']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
