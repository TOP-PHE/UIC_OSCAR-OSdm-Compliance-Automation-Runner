// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

// #617: the notes of a simulator-<version> release, from the CHANGELOG, or
// from a change that waits in `changes/` (#1725).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { releaseNotes, repositoryNotes, withoutBlocks, ROOT } = require('../scripts/release-notes');

const CHANGELOG = [
  '# Changelog',
  '',
  '## [server-1.0.2] / [collection-X.2] — 2026-10-12',
  '',
  'Issue #2, release 2026.2. Simulator 0.2.0.',
  '',
  '### Added',
  '',
  '- Something on the server.',
  '',
  '### Simulator 0.2.0',
  '',
  '- The simulator answers more.',
  '  On two lines.',
  '',
  '---',
  '',
  '## [server-1.0.1] / [collection-X.1] — 2026-10-11',
  '',
  'Issue #1, release 2026.1. Simulator 0.1.0.',
  '',
  '- **Simulator 0.1.0**: a first bullet',
  '  that goes on.',
  '- Not the simulator.',
  '',
  '## [server-1.0.0] / [collection-X.0] — 2026-10-10',
  '',
  'Issue #0, release 2026.0. Simulator 0.0.9.',
  '',
  '- Nothing named.',
].join('\n');

test('a "### Simulator" part is taken whole, after the release line', () => {
  assert.equal(releaseNotes(CHANGELOG, '0.2.0'),
    'Issue #2, release 2026.2. Simulator 0.2.0.\n\n- The simulator answers more.\n  On two lines.\n');
});

test('else the bullets that start with the version, with their continuation', () => {
  assert.equal(releaseNotes(CHANGELOG, '0.1.0'),
    'Issue #1, release 2026.1. Simulator 0.1.0.\n\n- **Simulator 0.1.0**: a first bullet\n  that goes on.\n');
});

test('a section that names the version and nothing more points to the CHANGELOG', () => {
  assert.equal(releaseNotes(CHANGELOG, '0.0.9'),
    'Issue #0, release 2026.0. Simulator 0.0.9.\n\nSee the CHANGELOG entry of this release.\n');
});

test('no section, or not a version: null', () => {
  assert.equal(releaseNotes(CHANGELOG, '0.3.0'), null);
  assert.equal(releaseNotes(CHANGELOG, '0.2'), null);
  assert.equal(releaseNotes(CHANGELOG, '0.2.0.'), null);
  // "Simulator 0.2.0" must not match a section of 0.2.0x.
  assert.equal(releaseNotes(CHANGELOG.replace('Simulator 0.2.0.', 'Simulator 0.2.01.'), '0.2.0'), null);
});

// A change as its pull request writes it: its texts under their headings, its
// section, then its two blocks.
const CHANGE = [
  '### Changed',
  '',
  '- **Something of the collection** (#3).',
  '',
  '## [simulator-0.3.0] — 2026-10-13',
  '',
  'Issue #3. Simulator 0.3.0. It answers one thing more.',
  '',
  '### Simulator 0.3.0',
  '',
  '- The simulator answers one thing more.',
  '',
  '```json compatibility',
  '{',
  '  "release": "2026.3",',
  '  "notes": [',
  '    "Simulator 9.9.9. is not named by a block."',
  '  ]',
  '}',
  '```',
  '',
  '```json news',
  '{',
  '  "id": "2026-10-13-one-thing-more"',
  '}',
  '```',
  '',
].join('\n');

// A repository in a folder of its own: a CHANGELOG, and the changes given.
function repository(t, changes) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'release-notes-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'CHANGELOG.md'), CHANGELOG);
  if (changes) {
    fs.mkdirSync(path.join(root, 'changes'));
    for (const [name, text] of Object.entries(changes)) fs.writeFileSync(path.join(root, 'changes', name), text);
  }
  return root;
}

test('a waiting change is read without its two blocks, and nothing else of it is dropped', () => {
  const kept = withoutBlocks(CHANGE);
  assert.equal(kept, CHANGE.slice(0, CHANGE.indexOf('```json compatibility')) + '\n');
  assert.equal(withoutBlocks(CHANGELOG), CHANGELOG);
  // A code block of the text itself is text.
  const sample = ['- An entry:', '', '```', 'a command', '```', ''].join('\n');
  assert.equal(withoutBlocks(sample), sample);
});

test('the notes of a version are those of the CHANGELOG, or else of a change that waits', (t) => {
  const expected = 'Issue #3. Simulator 0.3.0. It answers one thing more.\n\n- The simulator answers one thing more.\n';
  // No folder of changes at all, then an empty one: the CHANGELOG alone.
  assert.equal(repositoryNotes(repository(t), '0.3.0'), null);
  assert.equal(repositoryNotes(repository(t, {}), '0.3.0'), null);
  assert.equal(repositoryNotes(repository(t), '0.2.0'), releaseNotes(CHANGELOG, '0.2.0'));

  const root = repository(t, { '1-other.md': '### Fixed\n\n- **Not the simulator.**\n', '3-one-thing-more.md': CHANGE });
  assert.equal(repositoryNotes(root, '0.3.0'), expected);
  // What a block says is no section: the version it names has no notes.
  assert.equal(repositoryNotes(root, '9.9.9'), null);
  // The CHANGELOG comes first: a released version is read there.
  assert.equal(repositoryNotes(root, '0.2.0'), releaseNotes(CHANGELOG, '0.2.0'));

  // The changes are read by name, an issue's number as a number: #3 before #10.
  const later = CHANGE.replace('It answers one thing more.', 'It answers another.');
  assert.notEqual(later, CHANGE);
  const two = repository(t, { '10-another.md': later, '3-one-thing-more.md': CHANGE });
  assert.equal(repositoryNotes(two, '0.3.0'), expected);
});

test('the folder\'s README is not a change, and neither is a file that is not Markdown', (t) => {
  const root = repository(t, { 'README.md': CHANGE, 'notes.txt': CHANGE });
  assert.equal(repositoryNotes(root, '0.3.0'), null);
});

test('the current version has notes in the repository: in its CHANGELOG, or in a change that waits', () => {
  const { version } = require('../package.json');
  const notes = repositoryNotes(ROOT, version);
  assert.ok(notes, `neither CHANGELOG.md nor a change of changes/ names "Simulator ${version}."`);
  assert.ok(notes.startsWith('Issue #'), notes);
  assert.ok(fs.existsSync(path.join(ROOT, 'CHANGELOG.md')));
});

test('run as a program: the notes on stdout, or status 1 and one line', () => {
  const script = path.join(__dirname, '..', 'scripts', 'release-notes.js');
  const { version } = require('../package.json');
  const ok = spawnSync(process.execPath, [script, version], { encoding: 'utf8' });
  assert.equal(ok.status, 0);
  assert.match(ok.stdout, new RegExp(`Simulator ${version.replaceAll('.', '\\.')}\\.`));
  const missing = spawnSync(process.execPath, [script, '99.0.0'], { encoding: 'utf8' });
  assert.equal(missing.status, 1);
  assert.equal(missing.stderr.trim(), 'No section of the CHANGELOG or of a waiting change names Simulator 99.0.0.');
});
