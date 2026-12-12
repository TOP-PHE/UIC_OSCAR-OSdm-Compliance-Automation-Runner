'use strict';

/**
 * The developer notes and their list in CLAUDE.md (#221).
 *
 * The decisions and rules of each area are in `Documentation/Developer_Notes/`,
 * one note per area; CLAUDE.md, which every session reads whole, lists the
 * opening of each entry. Three things are held here:
 *
 *   - the list in CLAUDE.md is what the notes give (it is written by
 *     `node Oscar_Server/scripts/developer-notes-index.js`, never typed);
 *   - a note is laid out so that the list can be made from it;
 *   - CLAUDE.md does not grow back: a rule goes in a note.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const notes = require('../../scripts/developer-notes-index');

const ROOT = path.join(__dirname, '..', '..', '..');
const places = notes.placesOf(ROOT);

// CLAUDE.md was 6,279 lines when its entries were moved to the notes, 726 after.
const MAX_LINES = 1000;
// Section 2, before the list: the two entries on the repository's shape, and how the notes are used.
const MAX_BEFORE_THE_LIST = 40;
const TOP_FOLDERS = ['Oscar_Server/', 'Bruno_Collection/', 'OSDM_Simulator/', 'OSCAR_Deploy/', 'OSCAR_MCP/',
  'OSCAR_API_TestTool/', 'Documentation/', '.github/'];

const quoted = (text) => [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1]);

describe('the notes of the repository', () => {
  const memory = fs.readFileSync(places.memory, 'utf8');
  const lines = memory.split('\n');
  const read = notes.notesIn(places.notes);

  test('each note is laid out as one: a title, what it covers, entries that open in bold', () => {
    expect(read.length).toBeGreaterThanOrEqual(18);
    for (const note of read) {
      expect(note.title).not.toBe('');
      expect(note.covers.length).toBeGreaterThan(40);
      expect(note.entries.length).toBeGreaterThan(0);
    }
  });

  test('the list in CLAUDE.md is what the notes give', () => {
    const made = notes.withIndex(memory, notes.indexOf(read));
    // Said in words: the two texts are 50 KB each, and a diff of them says less than the command to run.
    const state = made === memory
      ? 'up to date'
      : 'not what the notes give: run `node Oscar_Server/scripts/developer-notes-index.js`';
    expect(state).toBe('up to date');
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
    const list = lines.indexOf(notes.START);
    expect(second).toBeGreaterThan(0);
    expect(list).toBeGreaterThan(second);
    expect(list - second).toBeLessThanOrEqual(MAX_BEFORE_THE_LIST);
  });

  test('section 2 of CLAUDE.md ends with the list: no entry is added after it', () => {
    const end = lines.indexOf(notes.END);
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
      '### `a.md`: Area A', '', 'Covers A.', '',
      '- One', '  - One, a', '  - One, b', '- Two', '',
      '### `b.md`: Area B', '', 'Covers B.', '',
      '- Three', '',
    ].join('\n'));
  });

  test('is put between the two marker lines, and what stood there is replaced', () => {
    const text = `before\n${notes.START}\nold list\n${notes.END}\nafter\n`;
    expect(notes.withIndex(text, 'new\nlist\n')).toBe(`before\n${notes.START}\n\nnew\nlist\n\n${notes.END}\nafter\n`);
  });

  test('putting it twice changes nothing more', () => {
    const once = notes.withIndex(`a\n${notes.START}\n${notes.END}\nb\n`, notes.indexOf(two));
    expect(notes.withIndex(once, notes.indexOf(two))).toBe(once);
  });

  test.each([
    ['no marker line', 'a\nb\n'],
    ['the first marker only', `a\n${notes.START}\nb\n`],
    ['the second marker only', `a\n${notes.END}\nb\n`],
    ['the markers in the wrong order', `${notes.END}\n${notes.START}\n`],
    ['a marker twice', `${notes.START}\n${notes.START}\n${notes.END}\n`],
  ])('refuses a text with %s', (_what, text) => {
    expect(() => notes.withIndex(text, 'list')).toThrow(/two marker lines/);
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
    fs.writeFileSync(notes.placesOf(root).memory, `# Memory\n\n${notes.START}\n${notes.END}\n\n## Next\n`);
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('reads the notes of the folder by name, and neither its README nor another file', () => {
    expect(notes.notesIn(notes.placesOf(root).notes).map((note) => note.name)).toEqual(['a-area.md', 'b-area.md']);
  });

  test('the order is by name, whatever the order the folder gives its files in', () => {
    const listed = jest.spyOn(fs, 'readdirSync').mockReturnValue(['b-area.md', notes.README, 'picture.png', 'a-area.md']);
    try {
      expect(notes.notesIn(notes.placesOf(root).notes).map((note) => note.name)).toEqual(['a-area.md', 'b-area.md']);
    } finally {
      listed.mockRestore();
    }
  });

  test('writes the list once, then finds it up to date', () => {
    expect(notes.write(root)).toEqual({ changed: true, notes: 2, entries: 2 });
    const written = fs.readFileSync(notes.placesOf(root).memory, 'utf8');
    expect(written).toBe([
      '# Memory', '', notes.START, '',
      '### `a-area.md`: Area A', '', 'Covers A.', '', '- Rule of A', '  - Under it', '',
      '### `b-area.md`: Area B', '', 'Covers B.', '', '- Rule of B', '',
      notes.END, '', '## Next', '',
    ].join('\n'));
    const writes = jest.spyOn(fs, 'writeFileSync');
    try {
      expect(notes.write(root)).toEqual({ changed: false, notes: 2, entries: 2 });
      expect(writes).not.toHaveBeenCalled();
    } finally {
      writes.mockRestore();
    }
    expect(fs.readFileSync(notes.placesOf(root).memory, 'utf8')).toBe(written);
  });

  test('a new entry of a note changes the list', () => {
    notes.write(root);
    fs.appendFileSync(path.join(notes.placesOf(root).notes, 'b-area.md'), '- **A second rule of B**\n');
    expect(notes.write(root)).toEqual({ changed: true, notes: 2, entries: 3 });
    expect(fs.readFileSync(notes.placesOf(root).memory, 'utf8')).toContain('- Rule of B\n- A second rule of B\n');
  });

  test('a note that is not laid out as one stops the writing, and nothing is written', () => {
    const before = fs.readFileSync(notes.placesOf(root).memory, 'utf8');
    fs.appendFileSync(path.join(notes.placesOf(root).notes, 'a-area.md'), '- not in bold\n');
    expect(() => notes.write(root)).toThrow(/a-area\.md, line 7/);
    expect(fs.readFileSync(notes.placesOf(root).memory, 'utf8')).toBe(before);
  });

  test('the command says what it did', () => {
    const said = [];
    const out = { write: (text) => said.push(text) };
    notes.main(root, out);
    notes.main(root, out);
    expect(said).toEqual([
      'CLAUDE.md: the index of 2 notes, 2 entries, written\n',
      'CLAUDE.md: the index of 2 notes, 2 entries, already up to date\n',
    ]);
  });
});
