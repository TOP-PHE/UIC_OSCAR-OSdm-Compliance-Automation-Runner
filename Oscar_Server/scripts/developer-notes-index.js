// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * The index of `Documentation/Developer_Notes/` in `CLAUDE.md` (#221).
 *
 *   node Oscar_Server/scripts/developer-notes-index.js
 *
 * `CLAUDE.md` is read whole at the start of every session; a note is read when
 * its area is worked on. The index ties the two: for each note, what it covers
 * and the opening of each of its entries, which is the rule itself, in bold.
 * It is made from the notes and never typed: this command writes it between
 * the two marker lines of `CLAUDE.md`, and `developer-notes.test.js` fails
 * while what stands there is not what the notes give.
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

const START = '<!-- developer-notes-index:start -->';
const END = '<!-- developer-notes-index:end -->';
const NOTES_FOLDER = path.join('Documentation', 'Developer_Notes');
const README = 'README.md';
// An opening is a sentence, not a paragraph: looked for on this many lines.
const OPENING_LINES = 8;

function placesOf(root) {
  return { memory: path.join(root, 'CLAUDE.md'), notes: path.join(root, NOTES_FOLDER) };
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

/** The notes of a folder, by file name; its README is not one. */
function notesIn(folder) {
  return fs.readdirSync(folder)
    .filter((name) => name.endsWith('.md') && name !== README)
    .sort((a, b) => a.localeCompare(b, 'en'))
    .map((name) => noteOf(name, fs.readFileSync(path.join(folder, name), 'utf8')));
}

/** The index as text: one part per note, an item per entry, its sub-entries under it. */
function indexOf(notes) {
  const out = [];
  for (const note of notes) {
    out.push(`### \`${note.name}\`: ${note.title}`, '', note.covers, '');
    for (const entry of note.entries) {
      out.push(`- ${entry.opening}`);
      for (const sub of entry.subs) out.push(`  - ${sub}`);
    }
    out.push('');
  }
  return out.join('\n');
}

/** The text with the index between its two marker lines. Throws when the markers are not there, each once and in order. */
function withIndex(text, index) {
  const lines = text.split('\n');
  const starts = lines.flatMap((line, i) => (line === START ? [i] : []));
  const ends = lines.flatMap((line, i) => (line === END ? [i] : []));
  if (starts.length !== 1 || ends.length !== 1 || ends[0] < starts[0]) {
    throw new Error('CLAUDE.md holds the two marker lines of the index, each once and in order');
  }
  return [...lines.slice(0, starts[0] + 1), '', index.trimEnd(), '', ...lines.slice(ends[0])].join('\n');
}

/** Writes the index of the notes under `root` in its CLAUDE.md, when it differs. */
function write(root) {
  const places = placesOf(root);
  const notes = notesIn(places.notes);
  const now = fs.readFileSync(places.memory, 'utf8');
  const next = withIndex(now, indexOf(notes));
  if (next !== now) fs.writeFileSync(places.memory, next);
  const entries = notes.reduce((sum, note) => sum + note.entries.length, 0);
  return { changed: next !== now, notes: notes.length, entries };
}

function main(root, out) {
  const done = write(root);
  out.write(`CLAUDE.md: the index of ${done.notes} notes, ${done.entries} entries, ${done.changed ? 'written' : 'already up to date'}\n`);
}

module.exports = { START, END, NOTES_FOLDER, README, placesOf, openingOf, noteOf, notesIn, indexOf, withIndex, write, main };

if (require.main === module) main(path.join(__dirname, '..', '..'), process.stdout);
