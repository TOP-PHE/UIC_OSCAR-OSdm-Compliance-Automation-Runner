// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * The changes that wait in `changes/`, placed in the files a release publishes (#1725).
 *
 *   node Oscar_Server/scripts/assemble-changes.js           places every waiting change, then removes its file
 *   node Oscar_Server/scripts/assemble-changes.js --check   says what waits and what is wrong with it; writes nothing
 *
 * A pull request writes one file of its own in `changes/` where it used to
 * edit the top of three files: its change log text under the `###` line it
 * belongs to, its entry of the compatibility table in a block that opens with
 * ```json compatibility, its news in a block that opens with ```json news.
 * Each text is written as it stands in its file today. This command places
 * each one where a hand put it: the change log text at the top of its heading
 * under `## [Unreleased]` (a section of its own, the simulator's, above the
 * first released section), the entry in `releases[]` above the first release
 * of a lower number (the top of the list, unless an entry written by hand has
 * come above it since), the news at the top of the index. It places text and
 * rewrites none.
 *
 * It is run by the pull request of a release, before `current_release` moves,
 * and by the CI jobs that build the images, so that the server they start
 * finds its own version in the table. `change-fragments.test.js` runs it on
 * the changes that wait, at every pull request.
 *
 * No place comes from the command line: they are the repository's own.
 */

const fs = require('node:fs');
const path = require('node:path');

const FOLDER = 'changes';
const README = 'README.md';
const UNRELEASED = '## [Unreleased]';
const RELEASES = '  "releases": [';
const FENCE = '```';
const BLOCKS = { '```json compatibility': 'compatibility', '```json news': 'news' };
const SECTION = /^## \[[^\]]+\]/;
const HEADING = /^### (\S.*)$/;
const RELEASE = /^[0-9]{4}\.[0-9]+$/;
const VERSION = /^[0-9]+\.[0-9]+\.[0-9]+$/;
const DAY = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
const COMPATIBILITY_KEYS = ['release', 'date', 'server', 'collection', 'min_collection', 'max_collection', 'notes'];
const NEWS_KEYS = ['id', 'date', 'tag', 'title', 'summary', 'content'];

function placesOf(root) {
  return {
    folder: path.join(root, FOLDER),
    changelog: path.join(root, 'CHANGELOG.md'),
    compatibility: path.join(root, 'compatibility.json'),
    news: path.join(root, 'Oscar_Server', 'public', 'news', 'index.json'),
    server: path.join(root, 'Oscar_Server', 'package.json'),
    collection: path.join(root, 'Bruno_Collection', 'VERSION'),
  };
}

const isText = (value) => typeof value === 'string' && value.trim() !== '';

/** What is wrong with an entry of the compatibility table, in words; null when nothing is. */
function compatibilityFault(entry) {
  if (Object.keys(entry).join() !== COMPATIBILITY_KEYS.join()) return `holds ${COMPATIBILITY_KEYS.join(', ')}, in that order`;
  const written = (value, pattern) => typeof value === 'string' && pattern.test(value);
  if (!written(entry.release, RELEASE)) return '"release" is a year, a dot and a number, in quotes';
  if (!written(entry.date, DAY)) return '"date" is a day, as 2026-12-29';
  if (!written(entry.server, VERSION)) return '"server" is a version of three numbers';
  if (![entry.collection, entry.min_collection, entry.max_collection].every(isText)) return 'the three collections are text';
  if (!Array.isArray(entry.notes) || entry.notes.length === 0 || !entry.notes.every(isText)) return '"notes" is a list of at least one text';
  return null;
}

/** What is wrong with a news, in words; null when nothing is. */
function newsFault(entry) {
  if (Object.keys(entry).join() !== NEWS_KEYS.join()) return `holds ${NEWS_KEYS.join(', ')}, in that order`;
  if (!NEWS_KEYS.every((key) => isText(entry[key]))) return 'each of its values is text';
  return null;
}

const FAULTS = { compatibility: compatibilityFault, news: newsFault };

/** A block read from the line that opens it: its text as written and what it holds. Throws on a block that cannot be placed. */
function blockOf(name, kind, lines, open) {
  const close = lines.indexOf(FENCE, open + 1);
  if (close === -1) throw new Error(`${name}, line ${open + 1}: the block is closed by a line of three backticks`);
  const text = lines.slice(open + 1, close).join('\n');
  let entry;
  try {
    entry = JSON.parse(text);
  } catch (err) {
    throw new Error(`${name}, line ${open + 1}: the block is not JSON (${err.message})`);
  }
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
    throw new Error(`${name}, line ${open + 1}: the block holds one object`);
  }
  if (text !== JSON.stringify(entry, null, 2)) {
    throw new Error(`${name}, line ${open + 1}: the block is laid out as its file is: two spaces a level, a value of a list on a line of its own`);
  }
  const fault = FAULTS[kind](entry);
  if (fault) throw new Error(`${name}, line ${open + 1}: the ${kind} block ${fault}`);
  return { text, entry, close };
}

/** The lines without the empty ones at their start and at their end. */
function trimmed(lines) {
  let first = 0;
  let last = lines.length;
  while (first < last && lines[first].trim() === '') first += 1;
  while (last > first && lines[last - 1].trim() === '') last -= 1;
  return lines.slice(first, last);
}

/** The change log parts of a change, checked: each entry is a list item, each section more than its heading. */
function changelogOf(name, parts) {
  const entries = [];
  const sections = [];
  for (const part of parts) {
    const lines = trimmed(part.lines);
    if (part.heading === null) {
      if (lines.length < 2) throw new Error(`${name}, line ${part.at}: a section holds text under its heading`);
      sections.push({ lines });
    } else {
      if (lines.length === 0 || !lines[0].startsWith('- ')) {
        throw new Error(`${name}, line ${part.at}: under a heading, the text opens with a list item ("- ")`);
      }
      entries.push({ heading: part.heading, lines });
    }
  }
  return { entries, sections };
}

/**
 * A change read from its file: its change log entries by heading, its
 * sections, its entry of the compatibility table and its news, each null or
 * empty when it has none. Throws on a file that cannot be placed.
 */
function fragmentOf(name, text) {
  if (text.includes('\r')) throw new Error(`${name}: a line ends with a line feed alone; this file has carriage returns`);
  const lines = text.split('\n');
  const blocks = { compatibility: null, news: null };
  const parts = [];
  let part = null;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const kind = BLOCKS[line];
    const heading = HEADING.exec(line);
    if (kind) {
      if (blocks[kind]) throw new Error(`${name}, line ${i + 1}: a change holds one ${kind} block`);
      blocks[kind] = blockOf(name, kind, lines, i);
      i = blocks[kind].close;
      part = null;
    } else if (SECTION.test(line)) {
      part = { heading: null, at: i + 1, lines: [line] };
      parts.push(part);
    } else if (heading && (part === null || part.heading !== null)) {
      part = { heading: heading[1], at: i + 1, lines: [] };
      parts.push(part);
    } else if (part) {
      part.lines.push(line);
    } else if (line.trim() !== '') {
      throw new Error(`${name}, line ${i + 1}: text that is under no heading and in no block`);
    }
  }
  const { entries, sections } = changelogOf(name, parts);
  if (entries.length + sections.length === 0 && !blocks.compatibility && !blocks.news) {
    throw new Error(`${name}: a change holds a change log text, an entry of the compatibility table or a news`);
  }
  const held = (block) => (block ? { text: block.text, entry: block.entry } : null);
  return { name, entries, sections, compatibility: held(blocks.compatibility), news: held(blocks.news) };
}

/** A release as two numbers, so that 2026.99 comes before 2026.100. */
const releaseNumber = (release) => release.split('.').map(Number);
const byRelease = (a, b) => {
  const [yearA, numberA] = releaseNumber(a);
  const [yearB, numberB] = releaseNumber(b);
  return yearA - yearB || numberA - numberB;
};
const byName = (a, b) => a.name.localeCompare(b.name, 'en', { numeric: true });

/**
 * The order in which changes are placed; each goes to the top, so the last
 * one placed ends first. Those that take a release number go by it, as the
 * hand edits did; the others (a workflow, a document, the simulator alone)
 * follow, by the name of their file.
 */
function inOrder(fragments) {
  const numbered = fragments.filter((fragment) => fragment.compatibility)
    .sort((a, b) => byRelease(a.compatibility.entry.release, b.compatibility.entry.release) || byName(a, b));
  const others = fragments.filter((fragment) => !fragment.compatibility).sort(byName);
  return [...numbered, ...others];
}

/** The changes that wait in a folder, in the order they are placed; its README is not one. */
function fragmentsIn(folder) {
  if (!fs.existsSync(folder)) return [];
  const names = fs.readdirSync(folder).filter((name) => name.endsWith('.md') && name !== README);
  return inOrder(names.map((name) => fragmentOf(name, fs.readFileSync(path.join(folder, name), 'utf8'))));
}

/** The line of the first released section under `## [Unreleased]`. */
function firstReleased(lines, unreleased) {
  const at = lines.findIndex((line, i) => i > unreleased && SECTION.test(line));
  if (at === -1) throw new Error('CHANGELOG.md: a released section follows "## [Unreleased]"');
  return at;
}

/** The change log with the changes' texts: an entry at the top of its heading, a section above the first released one. */
function withChangelog(text, fragments) {
  const lines = text.split('\n');
  const unreleased = lines.indexOf(UNRELEASED);
  if (unreleased === -1) throw new Error(`CHANGELOG.md: no line "${UNRELEASED}"`);
  for (const fragment of fragments) {
    for (const entry of fragment.entries) {
      const heading = lines.indexOf(`### ${entry.heading}`, unreleased);
      if (heading === -1 || heading > firstReleased(lines, unreleased)) {
        throw new Error(`${fragment.name}: CHANGELOG.md has no "### ${entry.heading}" under "${UNRELEASED}"`);
      }
      if (lines[heading + 1] !== '') throw new Error(`CHANGELOG.md, line ${heading + 2}: an empty line follows a heading`);
      lines.splice(heading + 2, 0, ...entry.lines);
    }
    for (const section of fragment.sections) {
      lines.splice(firstReleased(lines, unreleased), 0, ...section.lines, '', '---', '');
    }
  }
  return lines.join('\n');
}

/** A block's lines as an item above another of a list: moved in by the list's indent, a comma after it. */
function asFirstItem(text, indent) {
  const lines = text.split('\n').map((line) => indent + line);
  lines[lines.length - 1] += ',';
  return lines;
}

/** What a file's text holds, which must be JSON; the error names the file. */
function parsed(file, text) {
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`${file}: not JSON (${err.message})`);
  }
}

const blocksOf = (fragments, kind) => fragments.filter((fragment) => fragment[kind]).map((fragment) => fragment[kind]);

/**
 * The line of the table's text an entry goes above: the opening of the first
 * release of a lower number. The table is laid out as `JSON.stringify` does
 * it, so a release's line is its own and its entry opens on the line before.
 */
function placeOf(lines, release) {
  const below = parsed('compatibility.json', lines.join('\n')).releases.find((listed) => byRelease(listed.release, release) < 0);
  if (!below) throw new Error(`compatibility.json: no release under ${release}, which an entry goes above`);
  const at = lines.indexOf(`      "release": ${JSON.stringify(below.release)},`);
  if (lines[at - 1] !== '    {') throw new Error(`compatibility.json: the entry of release ${below.release} is not laid out as the others`);
  return at - 1;
}

/** The compatibility table with the changes' entries, each above the first release of a lower number. */
function withCompatibility(text, fragments) {
  const lines = text.split('\n');
  if (!lines.includes(RELEASES)) throw new Error(`compatibility.json: no line ${JSON.stringify(RELEASES)}`);
  for (const block of blocksOf(fragments, 'compatibility')) {
    lines.splice(placeOf(lines, block.entry.release), 0, ...asFirstItem(block.text, '    '));
  }
  return lines.join('\n');
}

/** The news index with the changes' news at its top. */
function withNews(text, fragments) {
  const lines = text.split('\n');
  if (lines[0] !== '[') throw new Error('the news index: its first line is "["');
  for (const block of blocksOf(fragments, 'news')) lines.splice(1, 0, ...asFirstItem(block.text, '  '));
  const out = lines.join('\n');
  parsed('the news index', out);
  return out;
}

/** The three files with the changes placed, from the three files as they are. */
function assembled(files, fragments) {
  return {
    changelog: withChangelog(files.changelog, fragments),
    compatibility: withCompatibility(files.compatibility, fragments),
    news: withNews(files.news, fragments),
  };
}

const pairOf = (entry) => `server ${entry.server} with collection ${entry.collection}`;
const NEXT = 'the change merged second takes the next release number, and the next version of what it changes';

/** One text per thing two waiting changes both say, with the names of their files. */
function saidTwice(waiting, say, what) {
  const by = new Map();
  for (const fragment of waiting) {
    const said = say(fragment.compatibility.entry);
    by.set(said, [...(by.get(said) || []), fragment.name]);
  }
  return [...by].filter(([, names]) => names.length > 1)
    .map(([said, names]) => `${names.join(' and ')} name the same ${what}, ${said}: ${NEXT}`);
}

/** What the table already holds of a waiting change's numbers, in words. */
function heldAlready(name, entry, released) {
  const out = [];
  if (released.some((listed) => listed.release === entry.release)) {
    out.push(`${name}: the table already holds release ${entry.release}: ${NEXT}`);
  }
  if (released.some((listed) => pairOf(listed) === pairOf(entry))) {
    out.push(`${name}: the table already holds ${pairOf(entry)}: ${NEXT}`);
  }
  return out;
}

const yearOf = (release) => release.slice(0, 4);
/** The lowest release number of a year among entries; undefined when none is of that year. */
const firstOf = (year, entries) => entries.map((listed) => listed.release)
  .filter((release) => yearOf(release) === year).sort(byRelease)[0];
/** A release written with as many digits after its dot as a model has: zeros in front. */
const writtenAs = (model, release) => `${yearOf(release)}.${String(releaseNumber(release)[1]).padStart(model.length - 5, '0')}`;

/**
 * What is wrong with the year of a waiting change's release number, in words;
 * null when nothing is. `released` is what the table holds, `entries` that
 * and the entries that wait.
 */
function yearFault(entry, released, entries) {
  const year = entry.date.slice(0, 4);
  if (yearOf(entry.release) !== year) return `is dated ${entry.date}: a release number opens with the year of its date, ${year}`;
  const begun = firstOf(year, released);
  const lowest = firstOf(year, entries);
  if (!begun && entry.release === lowest && releaseNumber(lowest)[1] !== 1) {
    return `is the first dated ${year}: the first release of a year is ${year}.001`;
  }
  const model = begun || `${year}.001`;
  const written = writtenAs(model, entry.release);
  return written === entry.release ? null : `is written ${written}: a number keeps the zeros of the first of its year, ${model}`;
}

/**
 * What is wrong with the year of the numbers the waiting changes take, in
 * words (#1815, the maintainer's decision of 1 January 2027). A release
 * number is a year, a dot and the count of that year's releases: it opens
 * with the year of its entry's date, the first of a year the table does not
 * hold yet is 001 (after 2026.770 comes 2027.001), and a number is written
 * as the first of its year is, with the same zeros in front. Only the changes
 * that wait are read: 2026.770, dated 1 January 2027, is the last of the
 * series of 2026, and stays.
 */
function yearProblems(waiting, released) {
  const entries = [...released, ...waiting.map((fragment) => fragment.compatibility.entry)];
  return waiting.flatMap(({ name, compatibility: { entry } }) => {
    const fault = yearFault(entry, released, entries);
    return fault ? [`${name}: release ${entry.release} ${fault}`] : [];
  });
}

/**
 * What is wrong with the numbers the waiting changes take, in words. A change
 * takes its release number and its versions as it always did; two changes
 * that take the same ones no longer conflict in a file, so this says it:
 * no release number twice, no server version with the same collection twice
 * (a change of the collection alone keeps the server's version), and the
 * newest entry names the versions the repository is at; then what
 * `yearProblems` says of a number's year. `matrix` is the compatibility
 * table as it is, `now` the server's version and the collection's.
 */
function numberProblems(fragments, matrix, now) {
  const waiting = fragments.filter((fragment) => fragment.compatibility);
  const out = [
    ...saidTwice(waiting, (entry) => `release ${entry.release}`, 'release number'),
    ...saidTwice(waiting, pairOf, 'version'),
    ...waiting.flatMap((fragment) => heldAlready(fragment.name, fragment.compatibility.entry, matrix.releases)),
    ...yearProblems(waiting, matrix.releases),
  ];
  const entries = [...matrix.releases, ...waiting.map((fragment) => fragment.compatibility.entry)];
  if (entries.length === 0) return out;
  const last = entries.reduce((a, b) => (byRelease(a.release, b.release) < 0 ? b : a));
  if (last.server !== now.server || last.collection !== now.collection) {
    out.push(`the newest entry, release ${last.release}, names ${pairOf(last)}; the repository is at ${pairOf(now)}`);
  }
  return out;
}

/** What the repository holds: the waiting changes, the three files, the versions. */
function read(root) {
  const places = placesOf(root);
  const text = (file) => fs.readFileSync(file, 'utf8');
  const files = { changelog: text(places.changelog), compatibility: text(places.compatibility), news: text(places.news) };
  const now = { server: JSON.parse(text(places.server)).version, collection: text(places.collection).trim() };
  return { places, files, now, fragments: fragmentsIn(places.folder) };
}

/** What is wrong with the waiting changes of a repository, in words: their numbers, then whether they can be placed. */
function problemsIn(root) {
  const problems = [];
  try {
    const state = read(root);
    problems.push(...numberProblems(state.fragments, parsed('compatibility.json', state.files.compatibility), state.now));
    assembled(state.files, state.fragments);
  } catch (err) {
    problems.push(err.message);
  }
  return problems;
}

/** Places the waiting changes of a repository in its three files and removes them. Throws, and writes nothing, when one cannot be placed. */
function write(root) {
  const { places, files, fragments } = read(root);
  const next = assembled(files, fragments);
  for (const key of Object.keys(next)) {
    if (next[key] !== files[key]) fs.writeFileSync(places[key], next[key]);
  }
  for (const fragment of fragments) fs.rmSync(path.join(places.folder, fragment.name));
  return fragments.map((fragment) => fragment.name);
}

function main(root, args, out) {
  const problems = problemsIn(root);
  if (problems.length > 0) {
    for (const problem of problems) out.write(`${problem}\n`);
    return 1;
  }
  if (args.includes('--check')) {
    const names = fragmentsIn(placesOf(root).folder).map((fragment) => fragment.name);
    out.write(`${FOLDER}/: ${names.length} waiting, nothing wrong${names.length ? `: ${names.join(', ')}` : ''}\n`);
    return 0;
  }
  const names = write(root);
  out.write(`${FOLDER}/: ${names.length} placed in CHANGELOG.md, compatibility.json and the news index, then removed\n`);
  return 0;
}

/** The sections that wait in a repository's changes, each as text: what the simulator's release notes are read from before a release. */
function waitingSections(root) {
  return fragmentsIn(placesOf(root).folder).flatMap((fragment) => fragment.sections.map((section) => `${section.lines.join('\n')}\n`));
}

module.exports = {
  FOLDER, README, COMPATIBILITY_KEYS, NEWS_KEYS,
  placesOf, fragmentOf, inOrder, fragmentsIn, withChangelog, withCompatibility, withNews, assembled,
  numberProblems, problemsIn, write, main, waitingSections,
};

if (require.main === module) process.exitCode = main(path.join(__dirname, '..', '..'), process.argv.slice(2), process.stdout);
