// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * The index of `Documentation/Developer_Notes/`, a file of its own beside the
 * notes (#221, #1725).
 *
 *   node Oscar_Server/scripts/developer-notes-index.js
 *
 * `CLAUDE.md` is read whole at the start of every session; a note is read when
 * its area is worked on. The index ties the two: for each note, what it covers
 * and the opening of each of its entries, which is the rule itself, in bold.
 * It is made from the notes and never typed: this command writes
 * `Documentation/Developer_Notes/INDEX.md` whole, and
 * `developer-notes.test.js` fails while that file is not what the notes give.
 *
 * `CLAUDE.md` names the file on a line of its own that starts with `@`: a
 * session loads the file such a line names together with `CLAUDE.md`. Until
 * #1725 the index stood in `CLAUDE.md` itself, which every pull request that
 * added a rule then changed.
 *
 * A note is: a `# title`, an empty line, one line saying what it covers, an
 * empty line, then its entries. An entry is a list item at the start of a line
 * that opens with its rule in bold; a sub-entry (two spaces) is listed when it
 * opens in bold too.
 *
 * No place comes from the command line: they are the repository's own.
 */

const fs = require('node:fs');
const path = require('node:path');

const NOTES_FOLDER = path.join('Documentation', 'Developer_Notes');
const README = 'README.md';
const INDEX = 'INDEX.md';
// The line of `CLAUDE.md` that names the index. The path is read from the
// folder of `CLAUDE.md`, with forward slashes on every system.
const IMPORT = '@Documentation/Developer_Notes/INDEX.md';
// What the file opens with, above the part of the first note.
const HEAD = [
  '# Developer notes: what each covers, and the opening of each of its entries',
  '',
  'Written from the notes of this folder by `node Oscar_Server/scripts/developer-notes-index.js`, never by hand. '
    + 'The opening of an entry is its rule, in the note\'s own words: read the note of an area in full before changing anything there. '
    + '`CLAUDE.md` names this file on a line that starts with `@`, so a session reads it with `CLAUDE.md`.',
  '',
];
// An opening is a sentence, not a paragraph: looked for on this many lines.
const OPENING_LINES = 8;

function placesOf(root) {
  const notes = path.join(root, NOTES_FOLDER);
  return { memory: path.join(root, 'CLAUDE.md'), notes, index: path.join(notes, INDEX) };
}

/** What stands between an entry's first `**` and the next one, on one line; null when it does not open in bold. */
function openingOf(lines, at) {
  let text = lines[at].replace(/^ *- /, '');
  if (!text.startsWith('**')) return null;
  text = text.slice(2);
  const last = Math.min(lines.length, at + OPENING_LINES);
  for (let i = at + 1; i < last && !text.includes('**'); i += 1) text += ` ${lines[i].trim()}`;
  const close = text.indexOf('**');
  if (close === -1) return null;
  return text.slice(0, close).split(/\s+/).filter(Boolean).join(' ');
}

/** A note read: its title, what it covers, its entries with their sub-entries. Throws on a note that is not laid out as one. */
function noteOf(name, text) {
  const lines = text.split('\n');
  const title = lines[0].startsWith('# ') ? lines[0].slice(2).trim() : '';
  if (!title) throw new Error(`${name}: the first line is "# " and the note's title`);
  if (lines[1] !== '' || !lines[2] || lines[3] !== '') {
    throw new Error(`${name}: the third line says what the note covers, with an empty line before and after`);
  }
  const entries = [];
  for (let i = 4; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.startsWith('- ')) {
      const opening = openingOf(lines, i);
      if (!opening) throw new Error(`${name}, line ${i + 1}: an entry opens with its rule in bold`);
      entries.push({ opening, subs: [] });
    } else if (line.startsWith('  - ') && entries.length) {
      const opening = openingOf(lines, i);
      if (opening) entries[entries.length - 1].subs.push(opening);
    } else if (line !== '' && !line.startsWith(' ') && !line.startsWith('#')) {
      throw new Error(`${name}, line ${i + 1}: text that belongs to no entry`);
    }
  }
  if (!entries.length) throw new Error(`${name}: a note holds at least one entry`);
  return { name, title, covers: lines[2].trim(), entries };
}

/** The notes of a folder, by file name; its README is not one, and neither is the index made from them. */
function notesIn(folder) {
  return fs.readdirSync(folder)
    .filter((name) => name.endsWith('.md') && name !== README && name !== INDEX)
    .sort((a, b) => a.localeCompare(b, 'en'))
    .map((name) => noteOf(name, fs.readFileSync(path.join(folder, name), 'utf8')));
}

/** The index as text: one part per note, an item per entry, its sub-entries under it. */
function indexOf(notes) {
  const out = [];
  for (const note of notes) {
    out.push(`## \`${note.name}\`: ${note.title}`, '', note.covers, '');
    for (const entry of note.entries) {
      out.push(`- ${entry.opening}`);
      for (const sub of entry.subs) out.push(`  - ${sub}`);
    }
    out.push('');
  }
  return out.join('\n');
}

/** The index's file as text: what it opens with, then the index. */
function indexFile(notes) {
  return `${[...HEAD, indexOf(notes).trimEnd()].join('\n')}\n`;
}

/** A file's text, or null when there is no such file yet. */
function textOf(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

/** Writes the index of the notes under `root` in its file beside them, when it differs. */
function write(root) {
  const places = placesOf(root);
  const notes = notesIn(places.notes);
  const now = textOf(places.index);
  const next = indexFile(notes);
  if (next !== now) fs.writeFileSync(places.index, next);
  const entries = notes.reduce((sum, note) => sum + note.entries.length, 0);
  return { changed: next !== now, notes: notes.length, entries };
}

function main(root, out) {
  const done = write(root);
  out.write(`${IMPORT.slice(1)}: the index of ${done.notes} notes, ${done.entries} entries, ${done.changed ? 'written' : 'already up to date'}\n`);
}

module.exports = { NOTES_FOLDER, README, INDEX, IMPORT, placesOf, openingOf, noteOf, notesIn, indexOf, indexFile, write, main };

if (require.main === module) main(path.join(__dirname, '..', '..'), process.stdout);
