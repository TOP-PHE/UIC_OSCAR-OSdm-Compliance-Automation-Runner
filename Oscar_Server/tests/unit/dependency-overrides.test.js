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
const path = require('node:path');

const SERVER = path.join(__dirname, '..', '..');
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

/** The lockfile entry a package at `from` gets for `name`: its own copy, else the nearest above. */
function resolved(packages, from, name) {
  let at = from;
  for (;;) {
    const key = `${at ? `${at}/` : ''}node_modules/${name}`;
    if (packages[key]) return packages[key];
    if (!at) return null;
    const cut = at.lastIndexOf('/node_modules/');
    at = cut === -1 ? '' : at.slice(0, cut);
  }
}

const named = (packages, name) => Object.entries(packages).filter(([key]) => key === `node_modules/${name}` || key.endsWith(`/node_modules/${name}`));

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
});
