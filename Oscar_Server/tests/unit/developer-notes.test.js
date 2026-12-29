'use strict';

/**
 * The developer notes and their list in CLAUDE.md (#221).
 *
 * The decisions and rules of each area are in `Documentation/Developer_Notes/`,
 * one note per area; CLAUDE.md, which every session reads whole, lists the
 * opening of each entry. Three things are held here:
 *
 *   - the list of `Documentation/Developer_Notes/INDEX.md` is what the notes
 *     give (it is written by
 *     `node Oscar_Server/scripts/developer-notes-index.js`, never typed);
 *   - CLAUDE.md names that file on a line that starts with `@`, which is how
 *     a session loads it with CLAUDE.md (#1725: the list stood in CLAUDE.md
 *     itself before);
 *   - a note is laid out so that the list can be made from it;
 *   - CLAUDE.md does not grow back: a rule goes in a note.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const notes = require('../../scripts/developer-notes-index');

const ROOT = path.join(__dirname, '..', '..', '..');
const places = notes.placesOf(ROOT);

// CLAUDE.md was 6,279 lines when its entries were moved to the notes and 726
// after, the list among them; the limit was then 1,000 for the two together.
// Without the list (683 lines when it left, #1725) it is 319 lines.
const MAX_LINES = 400;
// Section 2, before the line that names the list: the two entries on the repository's shape, and how the notes are used.
const MAX_BEFORE_THE_LIST = 40;
const TOP_FOLDERS = ['Oscar_Server/', 'Bruno_Collection/', 'OSDM_Simulator/', 'OSCAR_Deploy/', 'OSCAR_MCP/',
  'OSCAR_API_TestTool/', 'Documentation/', '.github/'];

const quoted = (text) => [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1]);

describe('the notes of the repository', () => {
  const memory = fs.readFileSync(places.memory, 'utf8');
  const lines = memory.split('\n');
  const read = notes.notesIn(places.notes);
  const index = fs.readFileSync(places.index, 'utf8');
  // A text without its code spans: what a line that names a file is looked for in.
  const outsideCode = (text) => text.replaceAll(/`[^`\n]*`/g, '');

  test('each note is laid out as one: a title, what it covers, entries that open in bold', () => {
    expect(read.length).toBeGreaterThanOrEqual(18);
    for (const note of read) {
      expect(note.title).not.toBe('');
      expect(note.covers.length).toBeGreaterThan(40);
      expect(note.entries.length).toBeGreaterThan(0);
    }
  });

  test('the list of INDEX.md is what the notes give', () => {
    const made = notes.indexFile(read);
    // Said in words: the two texts are 50 KB each, and a diff of them says less than the command to run.
    const state = made === index
      ? 'up to date'
      : 'not what the notes give: run `node Oscar_Server/scripts/developer-notes-index.js`';
    expect(state).toBe('up to date');
    // Every note has its part, and every entry its line.
    for (const note of read) {
      expect(index).toContain(`\n## \`${note.name}\`: ${note.title}\n\n${note.covers}\n\n- ${note.entries[0].opening}\n`);
    }
    expect(index.split('\n').filter((line) => line.startsWith('- '))).toHaveLength(read.reduce((sum, note) => sum + note.entries.length, 0));
  });

  test('CLAUDE.md names the index on one line of its own that starts with "@", the file the script writes', () => {
    expect(notes.IMPORT).toBe('@Documentation/Developer_Notes/INDEX.md');
    // The path is read from the folder of CLAUDE.md: the root.
    expect(path.join(ROOT, ...notes.IMPORT.slice(1).split('/'))).toBe(places.index);
    expect(lines.filter((line) => line === notes.IMPORT)).toHaveLength(1);
    // Such a line is not read inside a block of code.
    const before = lines.slice(0, lines.indexOf(notes.IMPORT));
    expect(before.filter((line) => line.startsWith('```')).length % 2).toBe(0);
    expect(before.at(-1)).toBe('');
    expect(lines[lines.indexOf(notes.IMPORT) + 1]).toBe('');
  });

  test('no other "@" of CLAUDE.md or of the index names a file to load: each stands in a code span', () => {
    const named = (text) => outsideCode(text).split('\n').filter((line) => line.includes('@'));
    expect(named(memory)).toEqual([notes.IMPORT]);
    expect(named(index)).toEqual([]);
  });

  test('the list is in the index only: CLAUDE.md holds no part of a note', () => {
    expect(lines.filter((line) => /^#+ `[a-z0-9-]+\.md`: /.test(line))).toEqual([]);
    expect(memory).not.toContain('developer-notes-index:');
    expect(index.split('\n').filter((line) => /^## `[a-z0-9-]+\.md`: /.test(line))).toHaveLength(read.length);
  });

  test('an entry is listed once: no two entries of a note open alike', () => {
    for (const note of read) {
      const openings = note.entries.map((entry) => entry.opening);
      expect(openings.filter((o, i) => openings.indexOf(o) !== i)).toEqual([]);
    }
  });

  test('CLAUDE.md does not grow back', () => {
    expect(lines.length).toBeLessThanOrEqual(MAX_LINES);
    const second = lines.findIndex((line) => line.startsWith('## 2. '));
    const list = lines.indexOf(notes.IMPORT);
    expect(second).toBeGreaterThan(0);
    expect(list).toBeGreaterThan(second);
    expect(list - second).toBeLessThanOrEqual(MAX_BEFORE_THE_LIST);
  });

  test('section 2 of CLAUDE.md ends with the line that names the list: no entry is added after it', () => {
    const end = lines.indexOf(notes.IMPORT);
    const third = lines.findIndex((line) => line.startsWith('## 3. '));
    expect(third).toBeGreaterThan(end);
    expect(lines.slice(end + 1, third).filter((line) => line !== '')).toEqual([]);
  });

  test('what a note says it covers names places that exist', () => {
    const missing = [];
    for (const note of read) {
      for (const name of quoted(note.covers)) {
        if (TOP_FOLDERS.some((folder) => name.startsWith(folder)) && !fs.existsSync(path.join(ROOT, name))) {
          missing.push(`${note.name}: ${name}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });

  test('the folder\'s README names every note, and no note that is not there', () => {
    const readme = fs.readFileSync(path.join(places.notes, notes.README), 'utf8');
    const linked = [...readme.matchAll(/\]\(([a-z0-9-]+\.md)\)/g)].map((m) => m[1]).sort((a, b) => a.localeCompare(b, 'en'));
    expect(linked).toEqual(read.map((note) => note.name));
    // The index is a file of the folder and no note: the README says what it is.
    expect(readme).toContain(`[\`${notes.INDEX}\`](${notes.INDEX})`);
  });
});

describe('the opening of an entry', () => {
  test('is what stands between its first two bold marks', () => {
    expect(notes.openingOf(['- **A rule.** Why it holds.'], 0)).toBe('A rule.');
    expect(notes.openingOf(['  - **A sub-rule** (#12): the rest'], 0)).toBe('A sub-rule');
  });

  test('is read over the lines it spans, as one line', () => {
    const lines = ['- **A rule that is long enough to go on', '  to a second line, and', '  a third** (#1).', '  More.'];
    expect(notes.openingOf(lines, 0)).toBe('A rule that is long enough to go on to a second line, and a third');
  });

  test('an entry that does not open in bold has none', () => {
    expect(notes.openingOf(['- A rule, **then** bold.'], 0)).toBeNull();
    expect(notes.openingOf(['- plain'], 0)).toBeNull();
    expect(notes.openingOf(['- *in italics first*, then **bold**'], 0)).toBeNull();
  });

  test('is one line whatever the spaces inside it', () => {
    expect(notes.openingOf(['- **A  rule\twith   spaces ** after'], 0)).toBe('A rule with spaces');
  });

  test('a bold that never closes, or closes too far, is not an opening', () => {
    expect(notes.openingOf(['- **never closed'], 0)).toBeNull();
    const far = ['- **opened', ...Array.from({ length: 12 }, () => '  and on'), '  closed** here'];
    expect(notes.openingOf(far, 0)).toBeNull();
  });
});

describe('a note read', () => {
  const head = '# A title\n\nWhat the note covers, in one line.\n\n';

  test('gives its title, what it covers, its entries and their sub-entries in bold', () => {
    const text = `${head}- **First.** Text\n  that goes on.\n  - **Under the first** more\n  - plain sub-entry\n    - **deeper, not listed**\n- **Second**\n\n## A heading is allowed\n\n- **Third.**\n`;
    expect(notes.noteOf('a.md', text)).toEqual({
      name: 'a.md',
      title: 'A title',
      covers: 'What the note covers, in one line.',
      entries: [
        { opening: 'First.', subs: ['Under the first'] },
        { opening: 'Second', subs: [] },
        { opening: 'Third.', subs: [] },
      ],
    });
  });

  test('an indented line before the first entry belongs to none, and is not listed', () => {
    const text = `${head}  - **A sub-entry of nothing**\n- **First**\n`;
    expect(notes.noteOf('a.md', text).entries).toEqual([{ opening: 'First', subs: [] }]);
  });

  test.each([
    ['no title', 'A note\n\nCovers.\n\n- **One**\n', /first line/],
    ['an empty title', '# \n\nCovers.\n\n- **One**\n', /first line/],
    ['nothing said of what it covers', '# T\n\n\n\n- **One**\n', /what the note covers/],
    ['no empty line after the title', '# T\nCovers.\n\n- **One**\n', /what the note covers/],
    ['a line between the title and what it covers', '# T\nA subtitle\nCovers.\n\n- **One**\n', /what the note covers/],
    ['what it covers on two lines', '# T\n\nCovers,\non two lines.\n\n- **One**\n', /what the note covers/],
    ['an entry that does not open in bold', `${head}- **One**\n- two, not bold\n`, /a\.md, line 6: an entry opens with its rule in bold/],
    ['text that belongs to no entry', `${head}- **One**\nA stray paragraph.\n`, /a\.md, line 6: text that belongs to no entry/],
    ['no entry', `${head}`, /at least one entry/],
  ])('refuses a note with %s', (_what, text, message) => {
    expect(() => notes.noteOf('a.md', text)).toThrow(message);
  });
});

describe('the list made from the notes', () => {
  const two = [
    { name: 'a.md', title: 'Area A', covers: 'Covers A.', entries: [{ opening: 'One', subs: ['One, a', 'One, b'] }, { opening: 'Two', subs: [] }] },
    { name: 'b.md', title: 'Area B', covers: 'Covers B.', entries: [{ opening: 'Three', subs: [] }] },
  ];

  test('has a part per note: its file and title, what it covers, an item per entry', () => {
    expect(notes.indexOf(two)).toBe([
      '## `a.md`: Area A', '', 'Covers A.', '',
      '- One', '  - One, a', '  - One, b', '- Two', '',
      '## `b.md`: Area B', '', 'Covers B.', '',
      '- Three', '',
    ].join('\n'));
  });

  test('its file opens with a title and what the file is, and ends with one line break', () => {
    const file = notes.indexFile(two).split('\n');
    expect(file[0]).toMatch(/^# Developer notes/);
    expect(file[1]).toBe('');
    expect(file[2]).toContain('`node Oscar_Server/scripts/developer-notes-index.js`');
    expect(file[2]).toContain('never by hand');
    expect(file[3]).toBe('');
    expect(file.slice(4).join('\n')).toBe(`${notes.indexOf(two).trimEnd()}\n`);
    expect(notes.indexFile(two).endsWith('- Three\n')).toBe(true);
  });

  test('the file of the same notes is the same file', () => {
    expect(notes.indexFile(two)).toBe(notes.indexFile(structuredClone(two)));
  });
});

describe('writing the list', () => {
  let root;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-notes-'));
    const folder = notes.placesOf(root).notes;
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'b-area.md'), '# Area B\n\nCovers B.\n\n- **Rule of B**\n');
    fs.writeFileSync(path.join(folder, 'a-area.md'), '# Area A\n\nCovers A.\n\n- **Rule of A** and why\n  - **Under it**\n');
    fs.writeFileSync(path.join(folder, notes.README), '# Not a note\n');
    fs.writeFileSync(path.join(folder, 'picture.png'), 'not a note either');
    fs.writeFileSync(notes.placesOf(root).memory, `# Memory\n\n${notes.IMPORT}\n\n## Next\n`);
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('reads the notes of the folder by name, and neither its README nor another file', () => {
    expect(notes.notesIn(notes.placesOf(root).notes).map((note) => note.name)).toEqual(['a-area.md', 'b-area.md']);
  });

  test('the index it wrote is no note: the notes are read the same with it in the folder', () => {
    notes.write(root);
    expect(fs.existsSync(notes.placesOf(root).index)).toBe(true);
    expect(notes.notesIn(notes.placesOf(root).notes).map((note) => note.name)).toEqual(['a-area.md', 'b-area.md']);
  });

  test('the order is by name, whatever the order the folder gives its files in', () => {
    const listed = jest.spyOn(fs, 'readdirSync').mockReturnValue(['b-area.md', notes.README, notes.INDEX, 'picture.png', 'a-area.md']);
    try {
      expect(notes.notesIn(notes.placesOf(root).notes).map((note) => note.name)).toEqual(['a-area.md', 'b-area.md']);
    } finally {
      listed.mockRestore();
    }
  });

  test('writes the list once, then finds it up to date', () => {
    const memory = fs.readFileSync(notes.placesOf(root).memory, 'utf8');
    expect(fs.existsSync(notes.placesOf(root).index)).toBe(false);
    expect(notes.write(root)).toEqual({ changed: true, notes: 2, entries: 2 });
    const written = fs.readFileSync(notes.placesOf(root).index, 'utf8');
    expect(written.split('\n').slice(4)).toEqual([
      '## `a-area.md`: Area A', '', 'Covers A.', '', '- Rule of A', '  - Under it', '',
      '## `b-area.md`: Area B', '', 'Covers B.', '', '- Rule of B', '',
    ]);
    expect(written).toBe(notes.indexFile(notes.notesIn(notes.placesOf(root).notes)));
    const writes = jest.spyOn(fs, 'writeFileSync');
    try {
      expect(notes.write(root)).toEqual({ changed: false, notes: 2, entries: 2 });
      expect(writes).not.toHaveBeenCalled();
    } finally {
      writes.mockRestore();
    }
    expect(fs.readFileSync(notes.placesOf(root).index, 'utf8')).toBe(written);
    // The file beside the notes is the only one written: CLAUDE.md is as it was.
    expect(fs.readFileSync(notes.placesOf(root).memory, 'utf8')).toBe(memory);
  });

  test('a file changed by hand is written again from the notes', () => {
    notes.write(root);
    const written = fs.readFileSync(notes.placesOf(root).index, 'utf8');
    fs.appendFileSync(notes.placesOf(root).index, '- A line typed by hand\n');
    expect(notes.write(root)).toEqual({ changed: true, notes: 2, entries: 2 });
    expect(fs.readFileSync(notes.placesOf(root).index, 'utf8')).toBe(written);
  });

  test('only "no file yet" is read as nothing: a place that cannot be read is an error, and nothing is written', () => {
    // A folder where the file goes: reading it fails for another reason than its absence.
    fs.mkdirSync(notes.placesOf(root).index);
    const writes = jest.spyOn(fs, 'writeFileSync');
    try {
      expect(() => notes.write(root)).toThrow();
      expect(writes).not.toHaveBeenCalled();
    } finally {
      writes.mockRestore();
    }
  });

  test('a new entry of a note changes the list', () => {
    notes.write(root);
    fs.appendFileSync(path.join(notes.placesOf(root).notes, 'b-area.md'), '- **A second rule of B**\n');
    expect(notes.write(root)).toEqual({ changed: true, notes: 2, entries: 3 });
    expect(fs.readFileSync(notes.placesOf(root).index, 'utf8')).toContain('- Rule of B\n- A second rule of B\n');
  });

  test('a note that is not laid out as one stops the writing, and nothing is written', () => {
    notes.write(root);
    const before = fs.readFileSync(notes.placesOf(root).index, 'utf8');
    fs.appendFileSync(path.join(notes.placesOf(root).notes, 'a-area.md'), '- not in bold\n');
    expect(() => notes.write(root)).toThrow(/a-area\.md, line 7/);
    expect(fs.readFileSync(notes.placesOf(root).index, 'utf8')).toBe(before);
  });

  test('the command says what it did', () => {
    const said = [];
    const out = { write: (text) => said.push(text) };
    notes.main(root, out);
    notes.main(root, out);
    expect(said).toEqual([
      'Documentation/Developer_Notes/INDEX.md: the index of 2 notes, 2 entries, written\n',
      'Documentation/Developer_Notes/INDEX.md: the index of 2 notes, 2 entries, already up to date\n',
    ]);
  });
});
