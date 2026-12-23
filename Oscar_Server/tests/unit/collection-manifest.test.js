// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * collection-manifest.test.js — #1671: the manifest the release publishes of
 * its collection (src/utils/collection-manifest.json) is the collection of
 * the release compatibility.json names as current.
 *
 *   - A release whose collection is a new version must write the manifest
 *     again: cd Oscar_Server && node scripts/generate-collection-manifest.js
 *   - While Bruno_Collection/VERSION is the manifest's version, the files a
 *     run copies are the manifest's: a change of the collection that does
 *     not move VERSION fails here.
 *   - Between two releases the collection may be a later version than the
 *     manifest's: nothing is compared then, here as on a server.
 */

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const C = require('../../src/worker/collectionCheck');
const F = require('../../src/utils/collectionFingerprint');
const { COLLECTION_DIRS, COLLECTION_FILES } = require('../../src/run-pod/runLayout');

const SERVER = path.join(__dirname, '..', '..');
const REPO = path.join(SERVER, '..');
const COLLECTION = path.join(REPO, 'Bruno_Collection');
const MANIFEST_FILE = path.join(SERVER, 'src', 'utils', 'collection-manifest.json');

const manifest = JSON.parse(fs.readFileSync(MANIFEST_FILE, 'utf8'));
const compatibility = JSON.parse(fs.readFileSync(path.join(REPO, 'compatibility.json'), 'utf8'));
const version = fs.readFileSync(path.join(COLLECTION, 'VERSION'), 'utf8').trim();
const REGENERATE = 'Run: cd Oscar_Server && node scripts/generate-collection-manifest.js';

// The files git tracks in what a run copies, or null where git cannot say
// (a copy of the repository without its history).
function trackedFiles() {
  try {
    const out = execFileSync('git', ['ls-files', '-z', '--', ...COLLECTION_DIRS, ...COLLECTION_FILES], { cwd: COLLECTION, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const names = out.split('\0').filter(Boolean);
    return names.length > 0 ? names.sort() : null;
  } catch {
    return null;
  }
}

describe('the manifest', () => {
  test('is one: a version, and a SHA-256 for each file', () => {
    expect(F.isManifest(manifest)).toBe(true);
    expect(Object.keys(manifest)).toEqual(['about', 'collection', 'fingerprint', 'files']);
    expect(manifest.about).toContain('generate-collection-manifest.js');
  });

  test('names its files in order, and its fingerprint is theirs', () => {
    const names = Object.keys(manifest.files);
    expect(names).toEqual([...names].sort());
    expect(manifest.fingerprint).toBe(F.fingerprintOf(manifest.files));
  });

  test('holds only what a run copies', () => {
    for (const name of Object.keys(manifest.files)) {
      const top = name.split('/')[0];
      expect([name, COLLECTION_DIRS.includes(top) || COLLECTION_FILES.includes(name)]).toEqual([name, true]);
      expect([name, name.includes('\\')]).toEqual([name, false]);
    }
  });

  test('is the collection of the current release', () => {
    const current = compatibility.releases.find((release) => release.release === compatibility.current_release);
    expect(typeof current?.collection).toBe('string');
    // A release whose collection is a new version writes the manifest again.
    expect([manifest.collection, REGENERATE]).toEqual([current.collection, REGENERATE]);
  });

  test('is in the server\'s image: under src/, which the image copies whole, and not left out of it', () => {
    const dockerfile = fs.readFileSync(path.join(SERVER, 'Dockerfile'), 'utf8');
    expect(dockerfile).toMatch(/^COPY src\/ src\/$/m);
    const ignored = fs.readFileSync(path.join(SERVER, '.dockerignore'), 'utf8').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    for (const pattern of ignored) expect([pattern, /json|^src|utils/.test(pattern)]).toEqual([pattern, false]);
    expect(C.publishedManifest()).toEqual(manifest);
  });
});

describe('the collection of the repository', () => {
  const sameVersion = version === manifest.collection;

  test('while it is the manifest\'s version, every file a run copies is as the manifest says', async () => {
    if (!sameVersion) {
      // A later version, between two releases: nothing to compare, as on a server.
      const found = await C.compareFolder(COLLECTION, manifest);
      expect(found.state).toBe('other_version');
      return;
    }
    const seen = await C.filesOf(COLLECTION);
    const tracked = trackedFiles();
    // A file of your own left in the collection's folders is not the
    // release's: only what git tracks counts, where git can say.
    const files = {};
    for (const name of Object.keys(seen)) if (!tracked || tracked.includes(name)) files[name] = seen[name];
    const found = F.checkOf({ manifest, version, files });
    // Changed without a new VERSION? Bump Bruno_Collection/VERSION. A
    // release? Write the manifest again.
    expect([found.changed, found.added, found.missing, REGENERATE]).toEqual([[], [], [], REGENERATE]);
    expect(found.state).toBe('same');
    if (tracked) expect(Object.keys(manifest.files)).toEqual(tracked);
  });

  test('the script that writes the manifest reads the folder as the server does', () => {
    const script = fs.readFileSync(path.join(SERVER, 'scripts', 'generate-collection-manifest.js'), 'utf8');
    expect(script).toContain("require('../src/worker/collectionCheck')");
    expect(script).toContain("require('../src/utils/collectionFingerprint')");
    expect(script).toContain("path.join(__dirname, '..', 'src', 'utils', 'collection-manifest.json')");
    // No name from the command line reaches a path.
    expect(script).not.toContain('process.argv');
  });

  test('what a run copies is what the run\'s layout lists, for the server and for a run pod alike', () => {
    const runner = fs.readFileSync(path.join(SERVER, 'src', 'worker', 'runner.js'), 'utf8');
    const check = fs.readFileSync(path.join(SERVER, 'src', 'worker', 'collectionCheck.js'), 'utf8');
    for (const text of [runner, check]) {
      expect(text).toMatch(/COLLECTION_DIRS, COLLECTION_FILES[^\n]*\n?[^\n]*require\('\.\.\/run-pod\/runLayout'\)/);
    }
  });
});
