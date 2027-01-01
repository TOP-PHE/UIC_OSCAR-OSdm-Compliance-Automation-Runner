// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * #1725: a pull request writes its change log text, its entry of the
 * compatibility table and its news in one file of `changes/`, and
 * `scripts/assemble-changes.js` places them in the three files a release
 * publishes. This holds the script to those files as they are read today: by
 * the server at its start, by the simulator's release notes, by the tests and
 * the workflows that read the table.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const yaml = require('js-yaml');
const tool = require('../../scripts/assemble-changes');
const simulator = require('../../../OSDM_Simulator/scripts/release-notes');

const ROOT = path.resolve(__dirname, '../../..');
const read = (...parts) => fs.readFileSync(path.join(ROOT, ...parts), 'utf8');
const laidOut = (value) => `${JSON.stringify(value, null, 2)}\n`;

// ── Small files, written as the real ones are ────────────────────────────────

const CHANGELOG = [
  '# Changelog',
  '',
  '## [Unreleased]',
  '',
  '### Fixed',
  '',
  '- **An earlier fix** (#1).',
  '',
  '### Changed',
  '',
  '- **An earlier change** (#2).',
  '  - With a detail.',
  '',
  '### Fixed',
  '',
  '- **A fix under the second heading of that name** (#3).',
  '',
  '---',
  '',
  '## [server-1.0.1] / [collection-X.1] — 2026-10-11',
  '',
  'Issue #4, release 2026.9.',
  '',
  '### Removed',
  '',
  '- **Something** (#4).',
  '',
].join('\n');

const entry = (release, server, collection = 'X.1') => ({
  release,
  date: '2026-10-12',
  server,
  collection,
  min_collection: 'X.0',
  max_collection: 'X.x',
  notes: [`Server ${server}: a note.`],
});
const news = (id) => ({ id, date: 'October 12, 2026', tag: 'Feature', title: `Title of ${id}`, summary: 'One sentence.', content: 'The text.' });
const table = (...releases) => laidOut({ description: 'A table.', current_release: '2026.9', releases });
const TABLE = table(entry('2026.9', '1.0.1'), entry('2026.8', '1.0.0', 'X.0'));
const NEWS = laidOut([news('earlier')]);

const block = (kind, value) => ['```json ' + kind, JSON.stringify(value, null, 2), '```', ''];
/** A change as a pull request writes it: entries by heading, then a section, then its two blocks. */
function changeText({ entries = { Changed: ['- **A change** (#10).', '  - A detail.'] }, section = null, compatibility = null, item = null } = {}) {
  const lines = [];
  for (const [heading, text] of Object.entries(entries)) lines.push(`### ${heading}`, '', ...text, '');
  if (section) lines.push(...section, '');
  if (compatibility) lines.push(...block('compatibility', compatibility));
  if (item) lines.push(...block('news', item));
  return lines.join('\n');
}
const SECTION = [
  '## [simulator-0.3.0] — 2026-10-12',
  '',
  'Issue #10. Simulator 0.3.0. It answers one thing more.',
  '',
  '### Simulator 0.3.0',
  '',
  '- The simulator answers one thing more.',
];
const change = (name, parts) => tool.fragmentOf(name, changeText(parts));

// ── A change, read from its file ─────────────────────────────────────────────

describe('a change, read from its file', () => {
  test('its texts are kept as written: entries by heading, a section, the two blocks', () => {
    const compatibility = entry('2026.10', '1.0.2');
    const item = news('a-change');
    const read1 = change('10-a-change.md', {
      entries: { Changed: ['- **A change** (#10).', '  - A detail.'], Fixed: ['- **A fix** (#10).'] },
      section: SECTION,
      compatibility,
      item,
    });
    expect(read1.name).toBe('10-a-change.md');
    expect(read1.entries).toEqual([
      { heading: 'Changed', lines: ['- **A change** (#10).', '  - A detail.'] },
      { heading: 'Fixed', lines: ['- **A fix** (#10).'] },
    ]);
    // A "###" line under a "## [" line is the section's own.
    expect(read1.sections).toEqual([{ lines: SECTION }]);
    expect(read1.compatibility).toEqual({ text: JSON.stringify(compatibility, null, 2), entry: compatibility });
    expect(read1.news).toEqual({ text: JSON.stringify(item, null, 2), entry: item });
  });

  test('empty lines around a text are dropped, those inside it are kept', () => {
    const text = ['### Added', '', '', '- **One** (#10).', '', '  Its second paragraph.', '', '', '### Fixed', '- **Two** (#10).', ''].join('\n');
    expect(tool.fragmentOf('a.md', text).entries).toEqual([
      { heading: 'Added', lines: ['- **One** (#10).', '', '  Its second paragraph.'] },
      { heading: 'Fixed', lines: ['- **Two** (#10).'] },
    ]);
  });

  test('a change may be one thing only: a text, a section, an entry or a news', () => {
    expect(change('a.md', {}).compatibility).toBeNull();
    expect(change('a.md', {}).news).toBeNull();
    expect(change('a.md', { entries: {}, section: SECTION }).entries).toEqual([]);
    expect(change('a.md', { entries: {}, compatibility: entry('2026.10', '1.0.2') }).sections).toEqual([]);
    // A section is its heading and its text: two lines are one, with or without an empty line between them.
    expect(tool.fragmentOf('a.md', '## [simulator-0.3.0] — 2026-10-12\n- A text.\n').sections).toEqual([{ lines: ['## [simulator-0.3.0] — 2026-10-12', '- A text.'] }]);
    expect(change('a.md', { entries: {}, item: news('n') }).news.entry.id).toBe('n');
  });

  test('a code block of the text itself is text; a block read is closed by its own line', () => {
    const text = ['### Changed', '', '- **A change** (#10):', '', '```', 'a command', '```', '', ...block('news', news('n'))].join('\n');
    const read1 = tool.fragmentOf('a.md', text);
    expect(read1.entries[0].lines).toEqual(['- **A change** (#10):', '', '```', 'a command', '```']);
    expect(read1.news.entry.id).toBe('n');
  });

  const good = entry('2026.10', '1.0.2');
  const without = (key) => Object.fromEntries(Object.entries(good).filter(([name]) => name !== key));
  const refused = [
    ['text under no heading', 'Some words.\n', /line 1: text that is under no heading and in no block/],
    ['text after a block', ['### Changed', '', '- **A change** (#10).', '', ...block('compatibility', good), 'Some words.', ''].join('\n'),
      /^10-a-change\.md, line 19: text that is under no heading and in no block$/],
    ['a heading with nothing under it', '### Changed\n\n', /line 1: under a heading, the text opens with a list item/],
    ['a text that is not a list item', '### Changed\n\nSome words.\n', /line 1: under a heading, the text opens with a list item/],
    ['a section that is its heading alone', '## [simulator-0.3.0] — 2026-10-12\n\n', /line 1: a section holds text under its heading/],
    ['nothing at all', '\n\n', /a change holds a change log text, an entry of the compatibility table or a news/],
    ['line ends of another system', '### Changed\r\n\r\n- **A change** (#10).\r\n', /a line ends with a line feed alone; this file has carriage returns/],
    ['two entries of the table', [...block('compatibility', good), ...block('compatibility', good)].join('\n'), /line 15: a change holds one compatibility block/],
    ['two news', [...block('news', news('a')), ...block('news', news('b'))].join('\n'), /line 12: a change holds one news block/],
    ['a block left open', '```json news\n{\n', /line 1: the block is closed by a line of three backticks/],
    ['a block that is not JSON', '```json news\n{ "id": \n```\n', /line 1: the block is not JSON/],
    ['a block that is a list', '```json news\n[]\n```\n', /line 1: the block holds one object/],
    ['a block that is null', '```json news\nnull\n```\n', /line 1: the block holds one object/],
    ['a block laid out otherwise', ['```json compatibility', JSON.stringify(good, null, 4), '```', ''].join('\n'),
      /^10-a-change\.md, line 1: the block is laid out as its file is: two spaces a level, a value of a list on a line of its own$/],
    ['an entry on one line', ['### Changed', '', '- **A change** (#10).', '', '```json compatibility', JSON.stringify(good), '```', ''].join('\n'),
      /^10-a-change\.md, line 5: the block is laid out as its file is/],
    ['an entry without its notes', block('compatibility', without('notes')).join('\n'),
      /^10-a-change\.md, line 1: the compatibility block holds release, date, server, collection, min_collection, max_collection, notes, in that order$/],
    ['an entry with a member more', block('compatibility', { ...good, more: 1 }).join('\n'), /in that order/],
    ['an entry in another order', block('compatibility', { date: good.date, ...without('date') }).join('\n'), /in that order/],
    ['a release that is not one', block('compatibility', { ...good, release: 'release-2026.10' }).join('\n'), /"release" is a year, a dot and a number, in quotes/],
    ['a release that is a number', block('compatibility', { ...good, release: 2026.1 }).join('\n'), /"release" is a year, a dot and a number, in quotes/],
    ['a date that is not a day', block('compatibility', { ...good, date: 'October 12, 2026' }).join('\n'), /the compatibility block "date" is a day, as 2026-12-29$/],
    ['a server that is not a version', block('compatibility', { ...good, server: 'v1.0.2' }).join('\n'), /"server" is a version of three numbers/],
    ['an empty collection', block('compatibility', { ...good, collection: ' ' }).join('\n'), /the three collections are text/],
    ['a range that is not text', block('compatibility', { ...good, max_collection: null }).join('\n'), /the three collections are text/],
    ['notes that are not a list', block('compatibility', { ...good, notes: 'A note.' }).join('\n'), /"notes" is a list of at least one text/],
    ['no note', block('compatibility', { ...good, notes: [] }).join('\n'), /"notes" is a list of at least one text/],
    ['a note that is not text', block('compatibility', { ...good, notes: ['A note.', 3] }).join('\n'), /"notes" is a list of at least one text/],
    ['a news without its content', block('news', { id: 'n', date: 'd', tag: 't', title: 'T', summary: 'S' }).join('\n'),
      /^10-a-change\.md, line 1: the news block holds id, date, tag, title, summary, content, in that order$/],
    ['a news with an empty title', ['### Changed', '', '- **A change** (#10).', '', ...block('news', { ...news('n'), title: '' })].join('\n'),
      /^10-a-change\.md, line 5: the news block each of its values is text$/],
  ];
  test.each(refused)('refused, with the file and the line: %s', (_what, text, message) => {
    expect(() => tool.fragmentOf('10-a-change.md', text)).toThrow(message);
    expect(() => tool.fragmentOf('10-a-change.md', text)).toThrow(/^10-a-change\.md/);
  });
});

// ── Placing ──────────────────────────────────────────────────────────────────

describe('the change log, with changes placed', () => {
  const lines = (text) => text.split('\n');

  test('a text goes to the top of the first heading of its name under "Unreleased", and no line is added to it', () => {
    const out = tool.withChangelog(CHANGELOG, [change('a.md', { entries: { Fixed: ['- **A new fix** (#10).', '  - A detail.'] } })]);
    const expected = lines(CHANGELOG);
    expected.splice(6, 0, '- **A new fix** (#10).', '  - A detail.');
    expect(lines(out)).toEqual(expected);
  });

  test('each text of a change goes under its own heading', () => {
    const out = lines(tool.withChangelog(CHANGELOG, [change('a.md', { entries: { Changed: ['- **C** (#10).'], Fixed: ['- **F** (#10).'] } })]));
    expect(out.slice(4, 8)).toEqual(['### Fixed', '', '- **F** (#10).', '- **An earlier fix** (#1).']);
    expect(out.slice(9, 13)).toEqual(['### Changed', '', '- **C** (#10).', '- **An earlier change** (#2).']);
    expect(out).toHaveLength(lines(CHANGELOG).length + 2);
  });

  test('a section goes above the first released one, with the rule that parts two sections', () => {
    const out = lines(tool.withChangelog(CHANGELOG, [change('a.md', { entries: {}, section: SECTION })]));
    const at = lines(CHANGELOG).indexOf('## [server-1.0.1] / [collection-X.1] — 2026-10-11');
    expect(out.slice(at - 2, at + SECTION.length + 4)).toEqual(['---', '', ...SECTION, '', '---', '', '## [server-1.0.1] / [collection-X.1] — 2026-10-11']);
    expect(out).toHaveLength(lines(CHANGELOG).length + SECTION.length + 3);
  });

  test('the last change placed ends first, under a heading and among the sections', () => {
    const second = SECTION.map((line) => line.replaceAll('0.3.0', '0.4.0'));
    const out = lines(tool.withChangelog(CHANGELOG, [
      change('a.md', { entries: { Changed: ['- **First** (#10).'] }, section: SECTION }),
      change('b.md', { entries: { Changed: ['- **Second** (#11).'] }, section: second }),
    ]));
    expect(out.slice(8, 13)).toEqual(['### Changed', '', '- **Second** (#11).', '- **First** (#10).', '- **An earlier change** (#2).']);
    expect(out.indexOf(second[0])).toBeLessThan(out.indexOf(SECTION[0]));
    expect(out.indexOf(SECTION[0])).toBeLessThan(out.indexOf('## [server-1.0.1] / [collection-X.1] — 2026-10-11'));
  });

  test('a heading "Unreleased" does not have is refused, also when a released section has it', () => {
    expect(() => tool.withChangelog(CHANGELOG, [change('a.md', { entries: { Removed: ['- **R** (#10).'] } })]))
      .toThrow('a.md: CHANGELOG.md has no "### Removed" under "## [Unreleased]"');
    expect(() => tool.withChangelog(CHANGELOG, [change('a.md', { entries: { Deprecated: ['- **D** (#10).'] } })]))
      .toThrow('a.md: CHANGELOG.md has no "### Deprecated" under "## [Unreleased]"');
  });

  test('a change log that is not laid out as expected is refused, not guessed', () => {
    const one = change('a.md', {});
    expect(() => tool.withChangelog(CHANGELOG.replace('## [Unreleased]', '## Unreleased'), [one])).toThrow('CHANGELOG.md: no line "## [Unreleased]"');
    expect(() => tool.withChangelog(CHANGELOG.replace('### Changed\n\n', '### Changed\n'), [one])).toThrow('CHANGELOG.md, line 10: an empty line follows a heading');
    const noRelease = CHANGELOG.slice(0, CHANGELOG.indexOf('---'));
    expect(() => tool.withChangelog(noRelease, [one])).toThrow('CHANGELOG.md: a released section follows "## [Unreleased]"');
  });

  test('with no change, the file is the file', () => {
    expect(tool.withChangelog(CHANGELOG, [])).toBe(CHANGELOG);
    expect(tool.withCompatibility(TABLE, [])).toBe(TABLE);
    expect(tool.withNews(NEWS, [])).toBe(NEWS);
  });
});

describe('the compatibility table and the news index, with changes placed', () => {
  const numbered = (name, release, server) => change(name, { compatibility: entry(release, server) });

  test('an entry goes to the top of the list, and the file stays laid out as it was', () => {
    const added = entry('2026.10', '1.0.2');
    const out = tool.withCompatibility(TABLE, [change('a.md', { compatibility: added })]);
    const expected = JSON.parse(TABLE);
    expected.releases.unshift(added);
    expect(out).toBe(laidOut(expected));
  });

  test('an entry goes above the first release of a lower number: under one written by hand since', () => {
    const withHand = table(entry('2026.11', '1.0.3'), entry('2026.9', '1.0.1'), entry('2026.8', '1.0.0', 'X.0'));
    const out = JSON.parse(tool.withCompatibility(withHand, [numbered('a.md', '2026.10', '1.0.2')]));
    expect(out.releases.map((listed) => listed.release)).toEqual(['2026.11', '2026.10', '2026.9', '2026.8']);
  });

  test('a release is a year and a number: 2026.100 is above 2026.99', () => {
    const base = table(entry('2026.99', '1.0.1'), entry('2026.98', '1.0.0', 'X.0'));
    const out = JSON.parse(tool.withCompatibility(base, [numbered('a.md', '2026.100', '1.0.2'), numbered('b.md', '2027.1', '1.0.3')]));
    expect(out.releases.map((listed) => listed.release)).toEqual(['2027.1', '2026.100', '2026.99', '2026.98']);
  });

  test('a table that cannot take the entry is refused', () => {
    const one = [numbered('a.md', '2026.10', '1.0.2')];
    expect(() => tool.withCompatibility(JSON.stringify(JSON.parse(TABLE)), one)).toThrow('compatibility.json: no line "  \\"releases\\": ["');
    expect(() => tool.withCompatibility(TABLE, [numbered('a.md', '2026.7', '1.0.2')])).toThrow('compatibility.json: no release under 2026.7, which an entry goes above');
    const otherwise = TABLE.replace('      "release": "2026.9",', '      "release":  "2026.9",');
    expect(() => tool.withCompatibility(otherwise, one)).toThrow('compatibility.json: the entry of release 2026.9 is not laid out as the others');
  });

  test('a news goes to the top of the index, the last one placed first', () => {
    const out = tool.withNews(NEWS, [change('a.md', { item: news('first') }), change('b.md', { item: news('second') })]);
    expect(out).toBe(laidOut([news('second'), news('first'), news('earlier')]));
  });

  test('an index that is not a list laid out as expected is refused', () => {
    const one = [change('a.md', { item: news('n') })];
    expect(() => tool.withNews(JSON.stringify([news('earlier')]), one)).toThrow('the news index: its first line is "["');
    expect(() => tool.withNews('[\n  {\n', one)).toThrow(/^the news index: not JSON \(/);
    expect(() => tool.withCompatibility(`${TABLE}}`, [change('a.md', { compatibility: entry('2026.10', '1.0.2') })])).toThrow(/^compatibility\.json: not JSON \(/);
  });

  test('changes are placed by release number, then those that take none by name', () => {
    const names = tool.inOrder([
      change('b-no-number.md', {}),
      numbered('z.md', '2026.100', '1.0.4'),
      change('a-no-number.md', {}),
      numbered('y.md', '2026.99', '1.0.3'),
      numbered('x.md', '2027.2', '1.0.5'),
    ]).map((one) => one.name);
    expect(names).toEqual(['y.md', 'z.md', 'x.md', 'a-no-number.md', 'b-no-number.md']);
    // A name opens with an issue's number: #2 comes before #10, among those of one release number too.
    const byIssue = tool.inOrder([change('10-b.md', {}), change('2-a.md', {}), numbered('10-d.md', '2026.99', '1.0.3'), numbered('2-c.md', '2026.99', '1.0.3')]);
    expect(byIssue.map((one) => one.name)).toEqual(['2-c.md', '10-d.md', '2-a.md', '10-b.md']);
  });
});

// ── The numbers ──────────────────────────────────────────────────────────────

describe('the numbers the waiting changes take', () => {
  const matrix = JSON.parse(TABLE);
  const numbered = (name, release, server, collection) => change(name, { compatibility: entry(release, server, collection) });
  const problems = (changes, now) => tool.numberProblems(changes, matrix, now);

  test('nothing is wrong with changes that each take the next', () => {
    const changes = [numbered('a.md', '2026.10', '1.0.2'), numbered('b.md', '2026.11', '1.0.3'), change('c.md', {})];
    expect(problems(changes, { server: '1.0.3', collection: 'X.1' })).toEqual([]);
    expect(problems([], { server: '1.0.1', collection: 'X.1' })).toEqual([]);
    expect(problems([change('c.md', {})], { server: '1.0.1', collection: 'X.1' })).toEqual([]);
  });

  test('a change of the collection alone keeps the server\'s version, under a number of its own', () => {
    const changes = [numbered('a.md', '2026.10', '1.0.2'), numbered('b.md', '2026.11', '1.0.2', 'X.2')];
    expect(problems(changes, { server: '1.0.2', collection: 'X.2' })).toEqual([]);
  });

  test('two waiting changes that take the same release number are refused, by name', () => {
    // Two pull requests cut from the same commit: the same release number, the same version.
    const same = [numbered('a.md', '2026.10', '1.0.2'), numbered('b.md', '2026.10', '1.0.2'), numbered('c.md', '2026.11', '1.0.3')];
    expect(problems(same, { server: '1.0.3', collection: 'X.1' })).toEqual([
      'a.md and b.md name the same release number, release 2026.10: the change merged second takes the next release number, and the next version of what it changes',
      'a.md and b.md name the same version, server 1.0.2 with collection X.1: the change merged second takes the next release number, and the next version of what it changes',
    ]);
    // The same number under two versions is refused as well.
    const number = [numbered('a.md', '2026.10', '1.0.2'), numbered('b.md', '2026.10', '1.0.2', 'X.2'), numbered('c.md', '2026.11', '1.0.3', 'X.2')];
    expect(problems(number, { server: '1.0.3', collection: 'X.2' })).toEqual([
      'a.md and b.md name the same release number, release 2026.10: the change merged second takes the next release number, and the next version of what it changes',
    ]);
  });

  test('two waiting changes that take the same server version with the same collection are refused', () => {
    const changes = [numbered('a.md', '2026.10', '1.0.2'), numbered('b.md', '2026.11', '1.0.2')];
    expect(problems(changes, { server: '1.0.2', collection: 'X.1' })).toEqual([
      'a.md and b.md name the same version, server 1.0.2 with collection X.1: the change merged second takes the next release number, and the next version of what it changes',
    ]);
  });

  test('a number or a version the table already holds is refused', () => {
    expect(problems([numbered('a.md', '2026.9', '1.0.2')], { server: '1.0.2', collection: 'X.1' })).toEqual([
      'a.md: the table already holds release 2026.9: the change merged second takes the next release number, and the next version of what it changes',
      'the newest entry, release 2026.9, names server 1.0.1 with collection X.1; the repository is at server 1.0.2 with collection X.1',
    ]);
    expect(problems([numbered('a.md', '2026.10', '1.0.1')], { server: '1.0.1', collection: 'X.1' })).toEqual([
      'a.md: the table already holds server 1.0.1 with collection X.1: the change merged second takes the next release number, and the next version of what it changes',
    ]);
  });

  test('the newest entry names the versions the repository is at: the server\'s, and the collection\'s', () => {
    const changes = [numbered('a.md', '2026.10', '1.0.2')];
    expect(problems(changes, { server: '1.0.3', collection: 'X.1' })).toEqual([
      'the newest entry, release 2026.10, names server 1.0.2 with collection X.1; the repository is at server 1.0.3 with collection X.1',
    ]);
    expect(problems(changes, { server: '1.0.2', collection: 'X.2' })).toEqual([
      'the newest entry, release 2026.10, names server 1.0.2 with collection X.1; the repository is at server 1.0.2 with collection X.2',
    ]);
    // A version taken and no entry for it: the table's newest is not the repository's.
    expect(problems([], { server: '1.0.2', collection: 'X.1' })).toEqual([
      'the newest entry, release 2026.9, names server 1.0.1 with collection X.1; the repository is at server 1.0.2 with collection X.1',
    ]);
    expect(tool.numberProblems([], { releases: [] }, { server: '1.0.2', collection: 'X.1' })).toEqual([]);
  });
});

// ── A repository in a folder of its own ──────────────────────────────────────

const made = [];
afterAll(() => {
  for (const root of made) fs.rmSync(root, { recursive: true, force: true });
});

/** A repository's seven places in a new folder, from the texts given; `changes` is name → text. */
function repository({ changelog = CHANGELOG, compatibility = TABLE, index = NEWS, server = '1.0.1', collection = 'X.1', changes = {} } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'changes-'));
  made.push(root);
  const places = tool.placesOf(root);
  for (const file of [places.news, places.server, places.collection]) fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.mkdirSync(places.folder);
  fs.writeFileSync(places.changelog, changelog);
  fs.writeFileSync(places.compatibility, compatibility);
  fs.writeFileSync(places.news, index);
  fs.writeFileSync(places.server, laidOut({ name: 'oscar-server', version: server }));
  fs.writeFileSync(places.collection, `${collection}\n`);
  for (const [name, text] of Object.entries(changes)) fs.writeFileSync(path.join(places.folder, name), text);
  return root;
}
const filesOf = (root) => {
  const places = tool.placesOf(root);
  return { changelog: fs.readFileSync(places.changelog, 'utf8'), compatibility: fs.readFileSync(places.compatibility, 'utf8'), news: fs.readFileSync(places.news, 'utf8') };
};
const waitingIn = (root) => fs.readdirSync(tool.placesOf(root).folder).sort();
const output = () => {
  const lines = [];
  return { write: (text) => lines.push(text), lines };
};

const TWO = {
  '10-a-change.md': changeText({ section: SECTION, compatibility: entry('2026.10', '1.0.2'), item: news('a-change') }),
  '11-a-fix.md': changeText({ entries: { Fixed: ['- **A fix** (#11).'] }, compatibility: entry('2026.11', '1.0.3') }),
  '12-a-document.md': changeText({ entries: { Changed: ['- **A document** (#12).'] } }),
  'README.md': 'How a change is written.\n',
};

// ── The year of a release number (#1815) ─────────────────────────────────────

describe('the year of a release number', () => {
  const matrix = JSON.parse(TABLE);
  const on = (date, release, server) => ({ ...entry(release, server), date });
  const dated = (name, release, server, date) => change(name, { compatibility: on(date, release, server) });
  // The small table once the year 2027 has begun.
  const begun = { releases: [on('2027-01-04', '2027.001', '1.0.2'), ...matrix.releases] };
  const at = (server) => ({ server, collection: 'X.1' });

  test('the first release dated in a new year is 001 of that year, and the next ones follow it', () => {
    expect(tool.numberProblems([dated('a.md', '2027.001', '1.0.2', '2027-01-04')], matrix, at('1.0.2'))).toEqual([]);
    const two = [dated('a.md', '2027.001', '1.0.2', '2027-01-04'), dated('b.md', '2027.002', '1.0.3', '2027-01-05')];
    expect(tool.numberProblems(two, matrix, at('1.0.3'))).toEqual([]);
    expect(tool.numberProblems([dated('b.md', '2027.002', '1.0.3', '2027-01-05')], begun, at('1.0.3'))).toEqual([]);
  });

  test('a number of another year than its date is refused: the series of the year before does not go on', () => {
    expect(tool.numberProblems([dated('a.md', '2026.10', '1.0.2', '2027-01-04')], matrix, at('1.0.2'))).toEqual([
      'a.md: release 2026.10 is dated 2027-01-04: a release number opens with the year of its date, 2027',
    ]);
    expect(tool.numberProblems([dated('a.md', '2027.001', '1.0.2', '2026-12-31')], matrix, at('1.0.2'))).toEqual([
      'a.md: release 2027.001 is dated 2026-12-31: a release number opens with the year of its date, 2026',
    ]);
  });

  test('a new year starts at 001: the count of the year before is not carried into it', () => {
    expect(tool.numberProblems([dated('a.md', '2027.10', '1.0.2', '2027-01-04')], matrix, at('1.0.2'))).toEqual([
      'a.md: release 2027.10 is the first dated 2027: the first release of a year is 2027.001',
    ]);
    // Said once, of the lowest of the year.
    const two = [dated('a.md', '2027.010', '1.0.2', '2027-01-04'), dated('b.md', '2027.011', '1.0.3', '2027-01-05')];
    expect(tool.numberProblems(two, matrix, at('1.0.3'))).toEqual([
      'a.md: release 2027.010 is the first dated 2027: the first release of a year is 2027.001',
    ]);
    // Once the table holds the year, its count is the pull requests' to take, as before.
    expect(tool.numberProblems([dated('b.md', '2027.010', '1.0.3', '2027-01-05')], begun, at('1.0.3'))).toEqual([]);
  });

  test('a number keeps the zeros of the first of its year', () => {
    expect(tool.numberProblems([dated('a.md', '2027.1', '1.0.2', '2027-01-04')], matrix, at('1.0.2'))).toEqual([
      'a.md: release 2027.1 is written 2027.001: a number keeps the zeros of the first of its year, 2027.001',
    ]);
    expect(tool.numberProblems([dated('b.md', '2027.2', '1.0.3', '2027-01-05')], begun, at('1.0.3'))).toEqual([
      'b.md: release 2027.2 is written 2027.002: a number keeps the zeros of the first of its year, 2027.001',
    ]);
    expect(tool.numberProblems([dated('b.md', '2027.0002', '1.0.3', '2027-01-05')], begun, at('1.0.3'))).toEqual([
      'b.md: release 2027.0002 is written 2027.002: a number keeps the zeros of the first of its year, 2027.001',
    ]);
    // Past 999 a number takes the digits it needs.
    expect(tool.numberProblems([dated('b.md', '2027.1000', '1.0.3', '2027-12-30')], begun, at('1.0.3'))).toEqual([]);
    // The small table's year began without a zero (2026.8): 2026.10 is written as it is.
    expect(tool.numberProblems([dated('a.md', '2026.10', '1.0.2', '2026-10-12')], matrix, at('1.0.2'))).toEqual([]);
  });

  test('an entry the table holds is not read again: the last of a year may be dated in the next', () => {
    const held = { releases: [on('2027-01-01', '2026.10', '1.0.2'), ...matrix.releases] };
    expect(tool.numberProblems([dated('a.md', '2027.001', '1.0.3', '2027-01-04')], held, at('1.0.3'))).toEqual([]);
  });

  test('the command says it by the file\'s name, and places nothing', () => {
    const root = repository({ server: '1.0.2', changes: { '10-a-change.md': changeText({ compatibility: on('2027-01-04', '2026.10', '1.0.2') }) } });
    const before = filesOf(root);
    const out = output();
    expect(tool.main(root, [], out)).toBe(1);
    expect(out.lines).toEqual(['10-a-change.md: release 2026.10 is dated 2027-01-04: a release number opens with the year of its date, 2027\n']);
    expect(filesOf(root)).toEqual(before);
    expect(waitingIn(root)).toEqual(['10-a-change.md']);
  });

  test('this repository\'s table: a year that follows another began at 001', () => {
    const { releases } = JSON.parse(read('compatibility.json'));
    const years = [...new Set(releases.map((listed) => listed.release.slice(0, 4)))].sort();
    expect(years[0]).toBe('2026');
    for (const year of years.slice(1)) {
      const numbers = releases.map((listed) => listed.release).filter((release) => release.startsWith(`${year}.`));
      expect(numbers).toContain(`${year}.001`);
      expect(numbers.filter((release) => !/^[0-9]{4}\.[0-9]{3,}$/.test(release))).toEqual([]);
    }
  });
});

describe('the command, on a repository', () => {
  test('it places every waiting change in the three files, removes it, and leaves the README', () => {
    const root = repository({ server: '1.0.3', changes: TWO });
    const before = filesOf(root);
    const out = output();
    expect(tool.main(root, [], out)).toBe(0);
    expect(out.lines).toEqual(['changes/: 3 placed in CHANGELOG.md, compatibility.json and the news index, then removed\n']);
    expect(waitingIn(root)).toEqual(['README.md']);

    const after = filesOf(root);
    const changes = tool.inOrder(Object.entries(TWO).filter(([name]) => name !== 'README.md').map(([name, text]) => tool.fragmentOf(name, text)));
    expect(after).toEqual(tool.assembled(before, changes));
    expect(JSON.parse(after.compatibility).releases.map((listed) => listed.release)).toEqual(['2026.11', '2026.10', '2026.9', '2026.8']);
    expect(JSON.parse(after.news).map((item) => item.id)).toEqual(['a-change', 'earlier']);
    const lines = after.changelog.split('\n');
    expect(lines.slice(4, 7)).toEqual(['### Fixed', '', '- **A fix** (#11).']);
    expect(lines.slice(9, 14)).toEqual(['### Changed', '', '- **A document** (#12).', '- **A change** (#10).', '  - A detail.']);

    // Placed once: a second run finds nothing waiting and changes nothing.
    expect(tool.main(root, [], output())).toBe(0);
    expect(filesOf(root)).toEqual(after);
  });

  test('--check says what waits and writes nothing', () => {
    const root = repository({ server: '1.0.3', changes: TWO });
    const before = filesOf(root);
    const out = output();
    expect(tool.main(root, ['--check'], out)).toBe(0);
    expect(out.lines).toEqual(['changes/: 3 waiting, nothing wrong: 10-a-change.md, 11-a-fix.md, 12-a-document.md\n']);
    expect(filesOf(root)).toEqual(before);
    expect(waitingIn(root)).toEqual(Object.keys(TWO).sort());

    const none = output();
    expect(tool.main(repository(), ['--check'], none)).toBe(0);
    expect(none.lines).toEqual(['changes/: 0 waiting, nothing wrong\n']);
  });

  test('a repository without the folder has nothing waiting', () => {
    const root = repository();
    fs.rmSync(tool.placesOf(root).folder, { recursive: true });
    expect(tool.fragmentsIn(tool.placesOf(root).folder)).toEqual([]);
    expect(tool.problemsIn(root)).toEqual([]);
    expect(tool.write(root)).toEqual([]);
  });

  test.each([
    ['a change that cannot be read', { '13-bad.md': 'Some words.\n' }, '1.0.3', ['13-bad.md, line 1: text that is under no heading and in no block']],
    ['a heading the change log does not have', { '13-bad.md': changeText({ entries: { Removed: ['- **R** (#13).'] } }) }, '1.0.3',
      ['13-bad.md: CHANGELOG.md has no "### Removed" under "## [Unreleased]"']],
    ['numbers taken twice', { '13-bad.md': changeText({ compatibility: entry('2026.11', '1.0.3') }) }, '1.0.3', [
      '11-a-fix.md and 13-bad.md name the same release number, release 2026.11: the change merged second takes the next release number, and the next version of what it changes',
      '11-a-fix.md and 13-bad.md name the same version, server 1.0.3 with collection X.1: the change merged second takes the next release number, and the next version of what it changes',
    ]],
    ['a version with no entry', {}, '1.0.4',
      ['the newest entry, release 2026.11, names server 1.0.3 with collection X.1; the repository is at server 1.0.4 with collection X.1']],
  ])('with %s, it says so, ends with status 1 and writes nothing', (_what, more, server, expected) => {
    const root = repository({ server, changes: { ...TWO, ...more } });
    const before = filesOf(root);
    const waiting = waitingIn(root);
    for (const args of [[], ['--check']]) {
      const out = output();
      expect(tool.main(root, args, out)).toBe(1);
      expect(out.lines).toEqual(expected.map((line) => `${line}\n`));
    }
    expect(tool.problemsIn(root)).toEqual(expected);
    expect(filesOf(root)).toEqual(before);
    expect(waitingIn(root)).toEqual(waiting);
  });

  test('a change that cannot be placed stops the writing before any file is written', () => {
    const root = repository({ server: '1.0.3', changes: { ...TWO, '13-bad.md': changeText({ entries: { Removed: ['- **R** (#13).'] } }) } });
    const before = filesOf(root);
    expect(() => tool.write(root)).toThrow('13-bad.md: CHANGELOG.md has no "### Removed"');
    expect(filesOf(root)).toEqual(before);
    expect(waitingIn(root)).toHaveLength(5);
  });

  test('a repository whose files are missing is a problem said, not a crash', () => {
    const root = repository();
    fs.rmSync(tool.placesOf(root).compatibility);
    expect(tool.problemsIn(root)).toHaveLength(1);
    expect(tool.problemsIn(root)[0]).toMatch(/compatibility\.json/);
    expect(tool.main(root, ['--check'], output())).toBe(1);
  });

  test('a table that is not JSON is said by the file\'s name, with or without a change that waits', () => {
    for (const changes of [{}, TWO]) {
      const root = repository({ compatibility: `${TABLE}}`, server: '1.0.3', changes });
      const before = filesOf(root);
      expect(tool.problemsIn(root)).toHaveLength(1);
      expect(tool.problemsIn(root)[0]).toMatch(/^compatibility\.json: not JSON \(/);
      expect(tool.main(root, [], output())).toBe(1);
      expect(filesOf(root)).toEqual(before);
      expect(waitingIn(root)).toEqual(Object.keys(changes).sort());
    }
  });
});

// ── What reads the files today ───────────────────────────────────────────────

describe('the files with the changes placed are the files their readers read today', () => {
  let saved;
  beforeEach(() => {
    saved = { path: process.env.COLLECTION_PATH, file: process.env.COMPATIBILITY_FILE };
  });
  afterEach(() => {
    for (const [name, value] of [['COLLECTION_PATH', saved.path], ['COMPATIBILITY_FILE', saved.file]]) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  });

  /** What the server says of its version, started on a repository's table and on a collection of the version given. */
  function versionInfo(root, collection) {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'changes-collection-'));
    made.push(folder);
    fs.writeFileSync(path.join(folder, 'VERSION'), `${collection}\n`);
    process.env.COLLECTION_PATH = folder;
    process.env.COMPATIBILITY_FILE = tool.placesOf(root).compatibility;
    let info;
    jest.isolateModules(() => { info = require('../../src/utils/versionInfo').getVersionInfo(); });
    return info;
  }

  // The real server reads its version from the real package.json: the waiting
  // entry of this copy takes that version, under a release above the table's.
  const SERVER = JSON.parse(read('Oscar_Server', 'package.json')).version;

  test('the server at its start: its version is a tested one once its entry is placed, and not before', () => {
    const root = repository({
      compatibility: table(entry('2026.9', '0.0.1'), entry('2026.8', '0.0.0', 'X.0')),
      server: SERVER,
      changes: { '10-a-change.md': changeText({ compatibility: entry('2026.10', SERVER) }) },
    });
    expect(versionInfo(root, 'X.1')).toMatchObject({ server_version: SERVER, release_label: null, compatibility_status: 'untested_combination' });
    expect(tool.main(root, [], output())).toBe(0);
    expect(versionInfo(root, 'X.1')).toMatchObject({ server_version: SERVER, collection_version: 'X.1', release_label: '2026.10', compatibility_status: 'tested' });
  });

  test('the simulator\'s release notes: the same from the change that waits and from the change log once placed', () => {
    const root = repository({ server: '1.0.3', changes: TWO });
    const waiting = simulator.repositoryNotes(root, '0.3.0');
    expect(waiting).toBe('Issue #10. Simulator 0.3.0. It answers one thing more.\n\n- The simulator answers one thing more.\n');
    expect(simulator.releaseNotes(filesOf(root).changelog, '0.3.0')).toBeNull();

    expect(tool.main(root, [], output())).toBe(0);
    expect(simulator.releaseNotes(filesOf(root).changelog, '0.3.0')).toBe(waiting);
    expect(simulator.repositoryNotes(root, '0.3.0')).toBe(waiting);
  });

  test('the two readers of a change agree on what a block is', () => {
    const text = TWO['10-a-change.md'];
    const kept = simulator.withoutBlocks(text);
    expect(kept).not.toContain('```');
    expect(kept).not.toContain('"release"');
    const read1 = tool.fragmentOf('10-a-change.md', text);
    for (const line of [...read1.entries.flatMap((one) => one.lines), ...read1.sections.flatMap((one) => one.lines)]) expect(kept).toContain(line);
    expect(tool.waitingSections(repository({ server: '1.0.3', changes: TWO }))).toEqual([`${SECTION.join('\n')}\n`]);
  });

  test('the tests and workflows that read the table: every entry is written as they expect, newest first', () => {
    const root = repository({ server: '1.0.3', changes: TWO });
    expect(tool.main(root, [], output())).toBe(0);
    const after = filesOf(root);
    const compat = JSON.parse(after.compatibility);
    // The file's layout: what jq, sed and a hand read.
    expect(after.compatibility).toBe(laidOut(compat));
    expect(after.news).toBe(laidOut(JSON.parse(after.news)));
    expect(after.compatibility.split('\n')[2]).toBe('  "current_release": "2026.9",');
    // workflow-scripts.test.js: the two patterns of the tags.
    for (const listed of compat.releases) {
      expect(listed.server).toMatch(/^[0-9]+\.[0-9]+\.[0-9]+$/);
      expect(listed.release).toMatch(/^[0-9]{4}\.[0-9]+$/);
      expect(Object.keys(listed)).toEqual(tool.COMPATIBILITY_KEYS);
    }
    // collection-manifest.test.js: the entry `current_release` names is still there, once.
    expect(compat.releases.filter((listed) => listed.release === compat.current_release)).toHaveLength(1);
  });
});

// ── This repository ──────────────────────────────────────────────────────────

describe('this repository', () => {
  const folder = path.join(ROOT, tool.FOLDER);

  test('its three files are laid out as the script expects', () => {
    const compat = read('compatibility.json');
    expect(compat).toBe(laidOut(JSON.parse(compat)));
    const index = read('Oscar_Server', 'public', 'news', 'index.json');
    expect(index).toBe(laidOut(JSON.parse(index)));
    for (const listed of JSON.parse(compat).releases) expect(Object.keys(listed)).toEqual(tool.COMPATIBILITY_KEYS);
    const releases = JSON.parse(compat).releases.map((listed) => listed.release);
    expect(new Set(releases).size).toBe(releases.length);
    expect(read('CHANGELOG.md').split('\n').filter((line) => line === '## [Unreleased]')).toHaveLength(1);
  });

  test('the folder holds changes and its README, nothing else', () => {
    expect(fs.existsSync(path.join(folder, tool.README))).toBe(true);
    for (const name of fs.readdirSync(folder)) {
      if (name === tool.README) continue;
      // A name the script would pass over is a change nobody places.
      expect(name).toMatch(/^[0-9]+-[a-z0-9]+(-[a-z0-9]+)*\.md$/);
      expect(fs.statSync(path.join(folder, name)).isFile()).toBe(true);
    }
  });

  test('the changes that wait take numbers of their own and can be placed', () => {
    expect(tool.problemsIn(ROOT)).toEqual([]);
  });

  test('with them placed, in a copy, the server finds its own version in the table', () => {
    const places = tool.placesOf(ROOT);
    const changes = Object.fromEntries(fs.readdirSync(folder).map((name) => [name, fs.readFileSync(path.join(folder, name), 'utf8')]));
    const now = { server: JSON.parse(read('Oscar_Server', 'package.json')).version, collection: read('Bruno_Collection', 'VERSION').trim() };
    const root = repository({
      changelog: fs.readFileSync(places.changelog, 'utf8'),
      compatibility: fs.readFileSync(places.compatibility, 'utf8'),
      index: fs.readFileSync(places.news, 'utf8'),
      ...now,
      changes,
    });
    const before = filesOf(root);
    const waiting = tool.fragmentsIn(folder);
    expect(tool.main(root, [], output())).toBe(0);
    const after = filesOf(root);

    const compat = JSON.parse(after.compatibility);
    expect(after.compatibility).toBe(laidOut(compat));
    expect(after.news).toBe(laidOut(JSON.parse(after.news)));
    expect(compat.releases.find((listed) => listed.server === now.server && listed.collection === now.collection)).toBeDefined();
    expect(compat.releases).toHaveLength(JSON.parse(before.compatibility).releases.length + waiting.filter((one) => one.compatibility).length);
    expect(compat.current_release).toBe(JSON.parse(before.compatibility).current_release);
    expect(JSON.parse(after.news)).toHaveLength(JSON.parse(before.news).length + waiting.filter((one) => one.news).length);

    // Placing adds lines and changes none: without the lines added, the change log is the one before.
    const added = waiting.flatMap((one) => [...one.entries.flatMap((part) => part.lines), ...one.sections.flatMap((part) => [...part.lines, '', '---', ''])]);
    expect(after.changelog.split('\n')).toHaveLength(before.changelog.split('\n').length + added.length);
    const rest = before.changelog.split('\n');
    let next = 0;
    for (const line of after.changelog.split('\n')) if (line === rest[next]) next += 1;
    expect(next).toBe(rest.length);

    // The simulator's current version has its notes before and after.
    const version = JSON.parse(read('OSDM_Simulator', 'package.json')).version;
    expect(simulator.repositoryNotes(ROOT, version)).toBe(simulator.releaseNotes(after.changelog, version));
  });
});

// ── Where the command is run ─────────────────────────────────────────────────

describe('the jobs that build the images place the waiting changes first', () => {
  const workflow = yaml.load(read('.github', 'workflows', 'ci-kubernetes.yml'));
  const COMMAND = 'node Oscar_Server/scripts/assemble-changes.js';

  test.each(['kind', 'k3s'])('the %s job: after Node is set up, before build-images.sh', (name) => {
    const steps = workflow.jobs[name].steps;
    const place = steps.findIndex((step) => step.run === COMMAND);
    const node = steps.findIndex((step) => String(step.uses).startsWith('actions/setup-node@'));
    const build = steps.findIndex((step) => String(step.run).includes('build-images.sh'));
    expect(place).toBeGreaterThan(node);
    expect(node).toBeGreaterThan(-1);
    expect(build).toBeGreaterThan(place);
    // The first step that reads the table is the build: nothing between starts a server.
    expect(steps.filter((step) => step.run === COMMAND)).toHaveLength(1);
  });

  test('no other job builds the images of a pull request and asks the server whether its version is tested', () => {
    for (const [name, job] of Object.entries(workflow.jobs)) {
      const asks = job.steps.some((step) => String(step.run).includes('smoke.sh'));
      expect([name, asks]).toEqual([name, ['kind', 'k3s'].includes(name)]);
    }
    expect(read('OSCAR_Deploy', 'kubernetes', 'ci', 'smoke.sh')).toContain('compatibility_status');
  });

  test('a change of the script starts the workflow, on a pull request and on main', () => {
    // GitHub reads the key `on`; YAML 1.1 reads it as true.
    const on = workflow.on || workflow.true;
    expect(on.pull_request.paths).toContain('Oscar_Server/scripts/assemble-changes.js');
    expect(on.push.paths).toContain('Oscar_Server/scripts/assemble-changes.js');
  });

  test('the script takes no place from its command line: it writes in its own repository only', () => {
    const source = read('Oscar_Server', 'scripts', 'assemble-changes.js');
    expect(source).toContain("main(path.join(__dirname, '..', '..'), process.argv.slice(2), process.stdout)");
    expect(source.match(/process\.argv/g)).toHaveLength(1);
  });
});
