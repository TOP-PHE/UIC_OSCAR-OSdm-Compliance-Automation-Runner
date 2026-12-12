'use strict';

/**
 * A request a script routes to is a request that exists (#221 review, C4).
 *
 * `bru.runner.setNextRequest(name)` finds a request by its name. Bruno takes a
 * name no request carries without a word and goes on to the next request of
 * the folder: a step renamed, or a name mistyped, makes a branch that silently
 * never runs. It happened once (the comment in `02. POST Create Booking.yml`
 * tells it). Held here, over every request file, the collection's own scripts
 * and every module of the library:
 *
 *   - a name given to `setNextRequest` as a literal is a request's name;
 *   - a string written like a request's name on a line of code is one: that
 *     is how a function returns a name, a ternary chooses one and a step
 *     compares itself with one. A request's name followed by ` (…)` is a
 *     label for a log line;
 *   - two requests never share a name.
 *
 * A comment may name what it likes: a line that is a comment is not read.
 */

const fs = require('node:fs');
const path = require('node:path');
const yaml = require('js-yaml');

const COLLECTION = path.join(__dirname, '..', '..', '..', 'Bruno_Collection');

// Two digits, a letter at most, a dot, a space, a capital: "06b. GET Fulfillment".
const WRITTEN_LIKE_A_NAME = /(["'`])(\d{2}[a-z]?\. [A-Z][^"'`\n]*)\1/g;
// The whole argument is one literal.
const DIRECT_TARGET = /setNextRequest\(\s*(["'`])([^"'`\n]*)\1\s*\)/g;

const isComment = (line) => {
  const text = line.trimStart();
  return text.startsWith('//') || text.startsWith('*') || text.startsWith('/*');
};

/** What a pattern finds on the lines of code of a text: [{ line, text }]. */
function found(pattern, code) {
  const out = [];
  code.split('\n').forEach((line, i) => {
    if (isComment(line)) return;
    for (const match of line.matchAll(pattern)) out.push({ line: i + 1, text: match[2] });
  });
  return out;
}

const directTargets = (code) => found(DIRECT_TARGET, code);
const namesWritten = (code) => found(WRITTEN_LIKE_A_NAME, code);

/** A name, or a name and a label in brackets after it. */
const namesARequest = (text, names) => names.has(text) || [...names].some((name) => text.startsWith(`${name} (`));

const scriptsOf = (doc, key) => {
  const list = doc?.[key]?.scripts;
  return Array.isArray(list) ? list.filter((s) => s && typeof s.code === 'string') : [];
};

/** The collection read: its requests by name, and every piece of code that can route. */
function readCollection() {
  const requests = [];
  const sources = [];
  const folders = fs.readdirSync(COLLECTION, { withFileTypes: true })
    .filter((d) => d.isDirectory() && /^\d\d-/.test(d.name)).map((d) => d.name);
  const ownScripts = (file) => {
    const doc = yaml.load(fs.readFileSync(path.join(COLLECTION, file), 'utf8'));
    for (const script of scriptsOf(doc, 'request')) sources.push({ where: `${file} (${script.type})`, code: script.code });
  };
  ownScripts('opencollection.yml');
  for (const folder of folders) {
    for (const name of fs.readdirSync(path.join(COLLECTION, folder))) {
      const file = `${folder}/${name}`;
      if (name === 'opencollection.yml') ownScripts(file);
      if (!name.endsWith('.yml') || name === 'folder.yml' || name === 'opencollection.yml') continue;
      const doc = yaml.load(fs.readFileSync(path.join(COLLECTION, file), 'utf8'));
      requests.push({ file, name: doc?.info?.name });
      for (const script of scriptsOf(doc, 'runtime')) sources.push({ where: `${file} (${script.type})`, code: script.code });
    }
  }
  for (const name of fs.readdirSync(path.join(COLLECTION, 'library-bruno'))) {
    if (name.endsWith('.js')) sources.push({ where: `library-bruno/${name}`, code: fs.readFileSync(path.join(COLLECTION, 'library-bruno', name), 'utf8') });
  }
  return { requests, sources };
}

describe('the requests a script routes to', () => {
  const { requests, sources } = readCollection();
  const names = new Set(requests.map((r) => r.name));

  test('the collection was read: its requests, their scripts, the library', () => {
    expect(requests.length).toBeGreaterThanOrEqual(54);
    expect(sources.filter((s) => s.where.startsWith('library-bruno/')).length).toBeGreaterThanOrEqual(80);
    expect(sources.some((s) => s.where.startsWith('opencollection.yml'))).toBe(true);
    // The test would hold nothing if it found no routing at all.
    expect(sources.flatMap((s) => directTargets(s.code)).length).toBeGreaterThanOrEqual(40);
    expect(sources.flatMap((s) => namesWritten(s.code)).length).toBeGreaterThanOrEqual(100);
  });

  test('every request has a name, and no two requests share one', () => {
    expect(requests.filter((r) => typeof r.name !== 'string' || r.name === '').map((r) => r.file)).toEqual([]);
    const twice = requests.filter((r, i) => requests.findIndex((other) => other.name === r.name) !== i);
    expect(twice.map((r) => `${r.name} (${r.file})`)).toEqual([]);
  });

  test('a name given to setNextRequest is a request\'s name', () => {
    const wrong = sources.flatMap((s) => directTargets(s.code)
      .filter((t) => !names.has(t.text))
      .map((t) => `${s.where}, line ${t.line}: "${t.text}"`));
    expect(wrong).toEqual([]);
  });

  test('a string written like a request\'s name, on a line of code, is one', () => {
    const wrong = sources.flatMap((s) => namesWritten(s.code)
      .filter((t) => !namesARequest(t.text, names))
      .map((t) => `${s.where}, line ${t.line}: "${t.text}"`));
    expect(wrong).toEqual([]);
  });
});

describe('how the scripts are read', () => {
  const names = new Set(['01. POST Get Offer', '06b. GET Fulfillment', 'Post Offer-Req param chk']);

  test('a literal given to setNextRequest is found, with its line, whatever its quotes and its shape', () => {
    const code = [
      'if (a) {',
      "  bru.runner.setNextRequest('01. POST Get Offer');",
      '  bru.runner.setNextRequest( "Post Offer-Req param chk" );',
      '  bru.setNextRequest(`06b. GET Fulfillment`);',
      '}',
    ].join('\n');
    expect(directTargets(code)).toEqual([
      { line: 2, text: '01. POST Get Offer' },
      { line: 3, text: 'Post Offer-Req param chk' },
      { line: 4, text: '06b. GET Fulfillment' },
    ]);
  });

  test('what is not a literal is not a direct target: a variable, null, a call', () => {
    const code = 'bru.runner.setNextRequest(next);\nbru.runner.setNextRequest(null);\nbru.runner.setNextRequest(req.getName());\n'
      + 'bru.runner.setNextRequest(require(base + "steps.js").nextOf(res));';
    expect(directTargets(code)).toEqual([]);
  });

  test('a name a ternary chooses, a function returns or a step compares itself with is found', () => {
    const code = [
      'bru.runner.setNextRequest(due ? "01. POST Get Offer" : "06b. GET Fulfillment");',
      "function next() { return '05. GET Booking'; }",
      "if (req.getName() === '07. GET Booking after') { go(); }",
    ].join('\n');
    expect(namesWritten(code)).toEqual([
      { line: 1, text: '01. POST Get Offer' },
      { line: 1, text: '06b. GET Fulfillment' },
      { line: 2, text: '05. GET Booking' },
      { line: 3, text: '07. GET Booking after' },
    ]);
  });

  test('a line that is a comment is not read, and neither is a string of another shape', () => {
    const code = [
      '// the old "05. PATCH Multi Passenger" was a silent bug',
      ' * `06. POST … Fulfillments.yml` holds it',
      '/* "09. POST Gone" */',
      "const FLOW_START = '01. post get offer';",
      "log('step 3. Done');",
      "const version = '3.8. Then';",
    ].join('\n');
    expect(namesWritten(code)).toEqual([]);
  });

  test('a name is a request\'s, alone or with a label in brackets after it', () => {
    expect(namesARequest('01. POST Get Offer', names)).toBe(true);
    expect(namesARequest('06b. GET Fulfillment (exchange)', names)).toBe(true);
    expect(namesARequest('01. POST Get Offers', names)).toBe(false);
    expect(namesARequest('01. POST Get Offer again', names)).toBe(false);
    expect(namesARequest('06. GET Fulfillment', names)).toBe(false);
  });
});
