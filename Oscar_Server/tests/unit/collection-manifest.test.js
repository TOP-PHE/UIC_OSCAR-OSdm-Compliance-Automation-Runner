// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * collection-manifest.test.js — #1671: the manifest the release publishes of
 * its collection (src/utils/collection-manifest.sha256) is the collection of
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
const MANIFEST_FILE = path.join(SERVER, 'src', 'utils', 'collection-manifest.sha256');

// A checkout may write its line ends as CR LF: the text is read either way.
const manifestText = fs.readFileSync(MANIFEST_FILE, 'utf8').replaceAll('\r\n', '\n');
const manifest = F.manifestFrom(manifestText);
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
    expect(Object.keys(manifest)).toEqual(['collection', 'fingerprint', 'files']);
    expect(C.MANIFEST_FILE).toBe(MANIFEST_FILE);
  });

  test('is written exactly as the script writes it: files in order, the fingerprint theirs', () => {
    expect(manifestText).toBe(F.manifestText(manifest));
    const names = Object.keys(manifest.files);
    expect(names).toEqual([...names].sort());
    expect(manifest.fingerprint).toBe(F.fingerprintOf(manifest.files));
  });

  test('is kept as sha256sum prints its lines, under lines of comment', () => {
    const lines = manifestText.split('\n');
    expect(lines.pop()).toBe('');
    const comments = lines.filter((line) => line.startsWith('#'));
    expect(lines.slice(0, comments.length)).toEqual(comments);
    expect(comments.join('\n')).toContain('generate-collection-manifest.js');
    expect(comments).toContain(`# collection: ${manifest.collection}`);
    for (const line of lines.slice(comments.length)) expect(line).toMatch(/^[0-9a-f]{64} {2}\S.*$/);
    expect(lines.length - comments.length).toBe(Object.keys(manifest.files).length);
  });

  test('git keeps its line ends as LF on every machine, for the system\'s tool', () => {
    const attributes = fs.readFileSync(path.join(REPO, '.gitattributes'), 'utf8').split(/\r?\n/);
    expect(attributes).toContain('*.sha256 text eol=lf');
    expect(path.extname(MANIFEST_FILE)).toBe('.sha256');
  });

  test('no line gives a name and then a value: a hash comes first on its line', () => {
    // The form a secret scan reads as a credential is a name such as
    // "Access Token.yml", a colon or an equals sign, and a long value.
    for (const line of manifestText.split('\n')) expect([line, /[:=]\s*["']?[0-9a-f]{64}/.test(line) && !line.startsWith('# fingerprint: ')]).toEqual([line, false]);
    expect(manifestText).not.toContain('"');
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
    for (const pattern of ignored) expect([pattern, /sha256|^src|utils|^\*\*?$/.test(pattern)]).toEqual([pattern, false]);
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

  // The guide's own command, with the system's tool: on Linux, where a
  // checkout's line ends are the repository's.
  const onLinux = process.platform === 'linux' ? test : test.skip;
  onLinux('the system\'s sha256sum reads the manifest as it is, and finds the collection as published', () => {
    if (!sameVersion) return;
    const out = execFileSync('sha256sum', ['--check', '--quiet', MANIFEST_FILE], { cwd: COLLECTION, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    expect(out).toBe('');
  });

  test('the script that writes the manifest reads the folder as the server does, and writes the file the server reads', () => {
    const script = fs.readFileSync(path.join(SERVER, 'scripts', 'generate-collection-manifest.js'), 'utf8');
    expect(script).toContain("const { filesOf, MANIFEST_FILE } = require('../src/worker/collectionCheck');");
    expect(script).toContain("const { manifestText } = require('../src/utils/collectionFingerprint');");
    expect(script).toContain('fs.writeFileSync(MANIFEST_FILE, manifestText({ collection, files }));');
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
