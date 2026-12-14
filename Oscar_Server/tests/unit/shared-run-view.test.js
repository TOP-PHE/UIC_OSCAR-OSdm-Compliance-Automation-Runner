// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/** shared-run-view.test.js — #901: what the company a run is shared with sees. */

const { replaceEmails, replaceEmailsInTurns, sharedRunRow, TURN_CHARS } = require('../../src/utils/sharedRunView');

describe('replaceEmails', () => {
  const emails = ['ann@uic.example', 'Bob.Smith@uic.example'];

  test('every one, whatever its case, as often as it comes', () => {
    expect(replaceEmails('by ann@uic.example and ANN@UIC.EXAMPLE, then bob.smith@uic.example.', emails, 'UIC'))
      .toBe('by UIC and UIC, then UIC.');
  });

  test('other text and other e-mails are left as they are', () => {
    expect(replaceEmails('{"email":"paula@example.org"}', emails, 'UIC')).toBe('{"email":"paula@example.org"}');
    expect(replaceEmails('', emails, 'UIC')).toBe('');
    expect(replaceEmails(null, emails, 'UIC')).toBeNull();
    expect(replaceEmails('ann@uic.example', null, 'UIC')).toBe('ann@uic.example');
  });

  test('a name that contains the e-mail does not loop', () => {
    expect(replaceEmails('x ann@uic.example y', ['ann@uic.example'], 'ann@uic.example (UIC)')).toBe('x ann@uic.example (UIC) y');
  });

  test('characters special to a regular expression are plain text', () => {
    expect(replaceEmails('a.b+c@d.example a-b+c@d.example', ['a.b+c@d.example'], 'D')).toBe('D a-b+c@d.example');
  });
});

// A drawing that gives the same values at every run.
function drawing(seed) {
  let state = seed;
  return (n) => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return Math.floor((state / 4294967296) * n);
  };
}

// Every character whose lower case is not as long as the character is, in
// the Node that runs the tests: asked of each one.
const OTHER_LENGTH = (() => {
  const found = [];
  for (let point = 0; point <= 0x10ffff; point += 1) {
    const char = String.fromCodePoint(point);
    if (char.toLowerCase().length !== char.length) found.push(char);
  }
  return found;
})();
const sameLength = (text) => text.toLowerCase().length === text.length;

const KELVIN = String.fromCodePoint(0x212a);          // lower case: k
const DOTTED_I = String.fromCodePoint(0x130);         // lower case: two characters
const SIGMA = String.fromCodePoint(0x3a3);            // lower case: by what stands around it
const DESERET = String.fromCodePoint(0x10400);        // two characters, and two in lower case
const HALF = DESERET[0];                              // each half alone is a character;
const OTHER_HALF = DESERET[1];                        // side by side, the two are one

// An address is replaced where it is in the text, whatever the letters
// before it, after it and in the name written in its place (#1616).
describe('replaceEmails, whatever the letters of the text', () => {
  const emails = ['ann@uic.example', 'Bob.Smith@uic.example'];

  test('the letters tried are those whose lower case is not as long as they are', () => {
    expect(OTHER_LENGTH).toContain(DOTTED_I);
    for (const letter of OTHER_LENGTH) expect(sameLength(letter)).toBe(false);
  });

  // A text as long as its lower case is read place for place: that holds
  // while no character is shorter in lower case, where another is longer.
  test('no character is shorter in lower case', () => {
    expect(OTHER_LENGTH.filter((letter) => letter.toLowerCase().length < letter.length)).toEqual([]);
  });

  test.each([1, 2, 3, 40, 1000])('an address is replaced where it is in the text, whatever the letters before it: %i of them', (count) => {
    for (const letter of OTHER_LENGTH) {
      const before = `${letter.repeat(count)} `;
      expect(replaceEmails(`${before}by ann@uic.example and ANN@UIC.EXAMPLE, then bob.smith@uic.example. END`, emails, 'UIC'))
        .toBe(`${before}by UIC and UIC, then UIC. END`);
      // A letter at a time between other text, up to the address itself.
      const spread = `${`${letter}a `.repeat(count)}${letter}`;
      expect(replaceEmails(`${spread}ann@uic.example${letter}`, emails, 'UIC')).toBe(`${spread}UIC${letter}`);
    }
  });

  test('whatever the letters after it, and between two addresses', () => {
    for (const letter of OTHER_LENGTH) {
      expect(replaceEmails(`by ann@uic.example at ${letter}stanbul`, emails, 'UIC')).toBe(`by UIC at ${letter}stanbul`);
      expect(replaceEmails(`ann@uic.example ${letter} ANN@uic.example ${letter}${letter} bob.smith@uic.example${letter}.`, emails, 'UIC'))
        .toBe(`UIC ${letter} UIC ${letter}${letter} UIC${letter}.`);
    }
  });

  test('whatever the characters of two places before it: each is counted once', () => {
    const before = `${DESERET}${DOTTED_I}😀${DOTTED_I}${OTHER_HALF}${HALF} ${HALF}`;
    expect(replaceEmails(`${before}ann@uic.example${OTHER_HALF}`, emails, 'UIC')).toBe(`${before}UIC${OTHER_HALF}`);
    expect(replaceEmails(`${before}${OTHER_HALF}ann@uic.example`, emails, 'UIC')).toBe(`${before}${OTHER_HALF}UIC`);
  });

  test('whatever the letters of the name written in its place: what follows the name is read from its end', () => {
    for (const letter of OTHER_LENGTH) {
      const name = `${letter}st ${letter}`;
      expect(replaceEmails('a ann@uic.example b ANN@uic.example c bob.smith@uic.example', emails, name)).toBe(`a ${name} b ${name} c ${name}`);
      // A name is not read for an address: neither inside it, nor astride its end.
      const long = `${letter.repeat(3)}ann@uic.example`;
      expect(replaceEmails('x ann@uic.example y ann@uic.example', ['ann@uic.example'], long)).toBe(`x ${long} y ${long}`);
      expect(replaceEmails('ab@a.bb@a.b', ['ab@a.b'], `${letter}a`)).toBe(`${letter}ab@a.b`);
    }
  });

  // Asked of a process of its own, with a time allowed: a name written in
  // place is written once per address found, whatever it holds itself, for
  // an address of plain characters and for another.
  test('a name is not read for an address, whatever the letters it holds before one', () => {
    const { execFileSync } = require('node:child_process');
    const other = `${DOTTED_I}a@b.c`;
    const asked = [
      { text: 'x ann@uic.example y ANN@uic.example z', emails: ['ann@uic.example'], name: `${DOTTED_I.repeat(15)}ann@uic.example (UIC)` },
      { text: `x ${other} y ${other.toLowerCase()} z`, emails: [other], name: `${other} (UIC)` },
      { text: `x ${other} y ${other.toLowerCase()} z`, emails: [other], name: `${DOTTED_I.repeat(8)}${other}` },
    ];
    const script = `const { replaceEmails } = require(${JSON.stringify(require.resolve('../../src/utils/sharedRunView'))});
      const asked = JSON.parse(process.argv[1]);
      process.stdout.write(JSON.stringify(asked.map(({ text, emails, name }) => replaceEmails(text, emails, name))));`;
    const out = execFileSync(process.execPath, ['-e', script, JSON.stringify(asked)], { encoding: 'utf8', timeout: 20000 });
    expect(JSON.parse(out)).toEqual(asked.map(({ name }) => `x ${name} y ${name} z`));
  });

  test('an address that holds such a letter is replaced whole, in the letter\'s case and in lower case', () => {
    for (const letter of OTHER_LENGTH) {
      const address = `${letter}a@b.c`;
      expect(replaceEmails(`x ${address} y ${address.toLowerCase()} z`, [address], 'D')).toBe('x D y D z');
      expect(replaceEmails(`${letter} ${address.toLowerCase()} ${letter}${address}`, [address.toLowerCase()], 'D')).toBe(`${letter} D ${letter}D`);
    }
  });

  test('a place that ends inside the lower case of a character takes the character whole', () => {
    // The lower case of the letter starts as the address ends.
    const [first] = DOTTED_I.toLowerCase();
    expect(replaceEmails(`x ab@a.${DOTTED_I} y ab@a.${first} z`, [`ab@a.${first}`], 'D')).toBe('x D y D z');
  });

  test('a whole report is rewritten the same, an address at a turn', async () => {
    const rest = ' '.repeat(TURN_CHARS);
    const out = await replaceEmailsInTurns(`${DOTTED_I.repeat(40)} by ann@uic.example, then BOB.SMITH@uic.example. END${rest}`, emails, `${DOTTED_I}st`);
    // The start is compared as a text, the rest as a whole: a long text is not shown.
    expect(out.slice(0, -TURN_CHARS)).toBe(`${DOTTED_I.repeat(40)} by ${DOTTED_I}st, then ${DOTTED_I}st. END`);
    expect(out.slice(-TURN_CHARS) === rest).toBe(true);
  });
});

// A report of a run is a text of any size (#1614): the time to replace grows
// with the text, not with the text times what is found in it.
describe('replaceEmails on a large text', () => {
  // The function as it was (#901): one place at a time, the text put in
  // lower case again after each, a place of the lower case read as the same
  // place of the text. What a company read of a text, of addresses and of a
  // name each as long as its lower case is what it reads now.
  function formerReplaceEmails(text, emails, name) {
    if (typeof text !== 'string' || text === '' || !Array.isArray(emails)) return text;
    let out = text;
    for (const email of emails) {
      if (typeof email !== 'string' || email.length < 3) continue;
      const needle = email.toLowerCase();
      let lower = out.toLowerCase();
      let at = lower.indexOf(needle);
      while (at !== -1) {
        out = out.slice(0, at) + name + out.slice(at + email.length);
        lower = out.toLowerCase();
        at = lower.indexOf(needle, at + name.length);
      }
    }
    return out;
  }

  // The places between two characters of `text`, each with the same place in
  // its lower case: counted from the lower case of what stands before it.
  function placesOf(text) {
    const places = [];
    let place = 0;
    for (const char of text) {
      places.push({ place, lower: text.slice(0, place).toLowerCase().length });
      place += char.length;
    }
    places.push({ place: text.length, lower: text.toLowerCase().length });
    return places;
  }

  // One place at a time, for any text (#1616): an address is looked for in
  // the lower case after the name last written, and the place found is every
  // character of the text whose lower case it holds.
  function oneAtATime(text, emails, name) {
    if (typeof text !== 'string' || text === '' || !Array.isArray(emails)) return text;
    let out = text;
    for (const email of emails) {
      if (typeof email !== 'string' || email.length < 3) continue;
      const needle = email.toLowerCase();
      let done = 0;
      let at = 0;
      while (at !== -1) {
        const places = placesOf(out);
        at = out.toLowerCase().indexOf(needle, places.find((p) => p.place >= done).lower);
        if (at !== -1) {
          const start = places.findLast((p) => p.lower <= at).place;
          const end = places.find((p) => p.lower >= at + needle.length).place;
          out = out.slice(0, start) + name + out.slice(end);
          done = start + name.length;
        }
      }
    }
    return out;
  }

  const ADDRESSES = ['ann@uic.example', 'Bob.Smith@UIC.example', 'ab@a.b', 'aa@a', `${KELVIN}ate@uic.example`, `s${SIGMA}@uic.example`, `${SIGMA}@a.b`, 'x@', null, 'b@a.bab@a.b'];
  const NAMES = ['UIC', '', 'ann@uic.example (UIC)', 'ab@a.bab', `${DOTTED_I}stanbul`, `A${SIGMA}`, 'a', '(b@a.b)'];
  const PIECES = ['a', 'b', 'A', 'B', '@', '.', ' ', 'ann@uic.example', 'ANN@UIC.EXAMPLE', 'Ann@Uic.Example', 'bob.smith@uic.example',
    'ab@a.b', 'AB@A.B', 'aa@a', 'kate@uic.example', `${KELVIN}ATE@UIC.EXAMPLE`, `S${SIGMA}@UIC.EXAMPLE`, `${SIGMA}@a.b`, SIGMA, KELVIN, 'é', '"', '<'];
  // What one text in three is drawn from as well: the letters whose lower
  // case is not as long as they are, their lower case and its parts,
  // addresses and names that hold them, and characters of two places.
  const LOWER_PARTS = OTHER_LENGTH.flatMap((letter) => [letter.toLowerCase(), ...letter.toLowerCase()]);
  const OTHER_PIECES = [...PIECES, ...OTHER_LENGTH, ...OTHER_LENGTH, ...OTHER_LENGTH, ...LOWER_PARTS, `${DOTTED_I}a@a.b`, `ab@a.${DOTTED_I}`,
    DESERET, DESERET.toLowerCase(), HALF, OTHER_HALF, '😀'];
  const OTHER_ADDRESSES = [...ADDRESSES, `${DOTTED_I}a@a.b`, `${DOTTED_I}a@a.b`.toLowerCase(), 'ab@a.i', `a${DESERET}@a.b`];
  const OTHER_NAMES = [...NAMES, ...OTHER_LENGTH, `${DOTTED_I.repeat(3)}ab@a.b`, `${DOTTED_I}a`, `U${HALF}`, `${OTHER_HALF}U`, DESERET];

  // A text, addresses and a name drawn: one in three with the other letters.
  function drawn(draw) {
    const other = draw(3) === 0;
    const [pieces, addresses, names] = other ? [OTHER_PIECES, OTHER_ADDRESSES, OTHER_NAMES] : [PIECES, ADDRESSES, NAMES];
    let text = '';
    for (let n = draw(30); n > 0; n -= 1) text += pieces[draw(pieces.length)];
    const emails = [];
    for (let n = 1 + draw(4); n > 0; n -= 1) emails.push(addresses[draw(addresses.length)]);
    return { text, emails, name: names[draw(names.length)] };
  }

  test('the same result as one place at a time, on texts, addresses and names drawn at random', () => {
    const draw = drawing(20261214);
    const counts = { replaced: 0, asBefore: 0, otherLength: 0 };
    for (let i = 0; i < 6000; i += 1) {
      const { text, emails, name } = drawn(draw);
      const expected = oneAtATime(text, emails, name);
      const got = replaceEmails(text, emails, name);
      if (got !== expected) throw new Error(`differs for ${JSON.stringify({ text, emails, name })}: ${JSON.stringify(got)}, one at a time ${JSON.stringify(expected)}`);
      if (expected !== text) counts.replaced += 1;
      // A text, addresses and a name each as long as its lower case: as before.
      if ([text, name, ...emails.filter((email) => typeof email === 'string')].every(sameLength)) {
        if (got !== formerReplaceEmails(text, emails, name)) throw new Error(`no longer as before for ${JSON.stringify({ text, emails, name })}: ${JSON.stringify(got)}`);
        counts.asBefore += 1;
      } else if (expected !== text) {
        counts.otherLength += 1;
      }
    }
    // The drawing does replace, in texts as long as their lower case and in the others.
    expect(counts.replaced).toBeGreaterThan(2000);
    expect(counts.asBefore).toBeGreaterThan(2000);
    expect(counts.otherLength).toBeGreaterThan(500);
  });

  test('a text that is not as long as its lower case is rewritten in a time that grows with the text too', () => {
    const row = `{"id":1,"at":"${DOTTED_I}stanbul","by":"Tester.One@Distributor.Example"},`;
    const text = row.repeat(10000);
    const started = Date.now();
    const out = replaceEmails(text, ['tester.one@distributor.example'], `${DOTTED_I}st`);
    const took = Date.now() - started;
    // The first row is compared as a text, the megabytes as a whole: a long text is not shown.
    const rewritten = row.replace('Tester.One@Distributor.Example', `${DOTTED_I}st`);
    expect(out.slice(0, rewritten.length)).toBe(rewritten);
    expect(out === rewritten.repeat(10000)).toBe(true);
    expect(took).toBeLessThan(2000);
  });

  test('an address found thousands of times in megabytes of text is replaced in a time that grows with the text', () => {
    // One place at a time, this text takes about ten seconds.
    const row = '{"id":1,"a":"some text of a report","by":"Tester.One@Distributor.Example"},';
    const text = row.repeat(40000);
    const started = Date.now();
    const out = replaceEmails(text, ['tester.one@distributor.example'], 'Distributor');
    const took = Date.now() - started;
    expect(out).toBe(row.replace('Tester.One@Distributor.Example', 'Distributor').repeat(40000));
    expect(took).toBeLessThan(2000);
  });

  test('addresses that are not in the text cost a search each: the text is put in lower case once', () => {
    const lowered = jest.spyOn(String.prototype, 'toLowerCase');
    try {
      const text = 'x'.repeat(2000);
      const emails = Array.from({ length: 50 }, (_, i) => `user${i}@uic.example`);
      lowered.mockClear();
      expect(replaceEmails(text, emails, 'UIC')).toBe(text);
      expect(lowered.mock.contexts.filter((value) => String(value).length === text.length)).toHaveLength(1);
      // An address that is found: once more for the addresses after it, and not once per place.
      lowered.mockClear();
      const found = `${'ann@uic.example '.repeat(100)}${'x'.repeat(400)}`;
      expect(replaceEmails(found, ['nobody@uic.example', 'ann@uic.example', ...emails], 'UIC')).toBe(`${'UIC '.repeat(100)}${'x'.repeat(400)}`);
      expect(lowered.mock.contexts.filter((value) => String(value).length >= 400)).toHaveLength(2);
    } finally {
      lowered.mockRestore();
    }
  });

  // A whole report of a run is rewritten by replaceEmailsInTurns().
  describe('an address at a turn of the thread', () => {
    // The turns given while `work` runs.
    async function turnsOf(work) {
      const turn = jest.spyOn(global, 'setImmediate');
      try {
        const result = await work();
        return { result, turns: turn.mock.calls.length };
      } finally {
        turn.mockRestore();
      }
    }
    const long = (text) => `${text}${' '.repeat(TURN_CHARS)}`;

    test('the same result as at once, for a short text and a long one', async () => {
      const draw = drawing(1614);
      for (let i = 0; i < 300; i += 1) {
        const { text, emails, name } = drawn(draw);
        // Held to one place at a time first, as the result at once is.
        const expected = oneAtATime(text, emails, name);
        expect(await replaceEmailsInTurns(text, emails, name)).toBe(expected);
        expect(replaceEmails(text, emails, name)).toBe(expected);
        // One text in ten is made long: what follows a text changes nothing of it.
        if (i % 10 === 0) expect(await replaceEmailsInTurns(long(text), emails, name) === long(expected)).toBe(true);
      }
    });

    test('what is not a text, or not a list of addresses, is given back as it is', async () => {
      expect(await replaceEmailsInTurns(null, ['ann@uic.example'], 'UIC')).toBeNull();
      expect(await replaceEmailsInTurns('', ['ann@uic.example'], 'UIC')).toBe('');
      expect(await replaceEmailsInTurns('ann@uic.example', null, 'UIC')).toBe('ann@uic.example');
    });

    test('a long text gives the thread a turn after each address looked for, found or not', async () => {
      const text = long('by ann@uic.example and BOB@uic.example');
      const { result, turns } = await turnsOf(() => replaceEmailsInTurns(text, ['ann@uic.example', 'nobody@uic.example', null, 'x@', 'bob@uic.example'], 'UIC'));
      expect(result).toBe(long('by UIC and UIC'));
      // Three addresses were looked for: what is not an address costs no turn.
      expect(turns).toBe(3);
    });

    test('a text that is long once a name is written in takes its turns from there; a short one takes none', async () => {
      const short = await turnsOf(() => replaceEmailsInTurns('by ann@uic.example', ['ann@uic.example', 'bob@uic.example'], 'UIC'));
      expect(short).toEqual({ result: 'by UIC', turns: 0 });
      const grown = await turnsOf(() => replaceEmailsInTurns('ab@a.b', ['nobody@uic.example', 'ab@a.b', 'bob@uic.example'], 'n'.repeat(TURN_CHARS)));
      expect(grown.result).toHaveLength(TURN_CHARS);
      expect(grown.turns).toBe(2);
    });

    test('another piece of work is served between two addresses of a long text', async () => {
      const served = [];
      const text = long('by ann@uic.example');
      const emails = Array.from({ length: 5 }, (_, i) => `user${i}@uic.example`);
      const rewriting = replaceEmailsInTurns(text, emails, 'UIC').then(() => served.push('rewritten'));
      setImmediate(() => served.push('another'));
      await rewriting;
      expect(served).toEqual(['another', 'rewritten']);
    });
  });
});

// The name is an administrator's to choose: written into a report's file, it
// must stay a name there.
describe('nameAs', () => {
  const { nameAs } = require('../../src/utils/sharedRunView');
  const hostile = `A&B <img src=x onerror=alert(1)> "quoted" 'single' \\ end`;

  test('in an HTML file: text, never markup', () => {
    const html = nameAs(hostile, 'html');
    expect(html).toBe('A&amp;B &lt;img src=x onerror=alert(1)&gt; &quot;quoted&quot; &#39;single&#39; \\ end');
    expect(html).not.toMatch(/[<>"']/);
    expect(replaceEmails('<td>ann@uic.example</td>', ['ann@uic.example'], nameAs('<b>UIC</b>', 'html'))).toBe('<td>&lt;b&gt;UIC&lt;/b&gt;</td>');
  });

  test('in a JSON file: inside a string, which it does not end', () => {
    const text = replaceEmails('{"by":"ann@uic.example","n":1}', ['ann@uic.example'], nameAs(hostile, 'json'));
    expect(JSON.parse(text)).toEqual({ by: hostile, n: 1 });
    expect(JSON.parse(`"${nameAs('line\nbreak\ttab', 'json')}"`)).toBe('line\nbreak\ttab');
  });

  test('for a value the answer encodes itself: as it is', () => {
    expect(nameAs(hostile)).toBe(hostile);
    expect(nameAs(hostile, 'text')).toBe(hostile);
    expect(nameAs(null, 'html')).toBe('');
    expect(nameAs(undefined)).toBe('');
  });
});

describe('sharedRunRow', () => {
  const view = { distributor: { id: 'd', name: 'UIC' }, provider: { id: 'p', name: 'CHAPS' } };

  test('the listed fields only, the distributor in place of the person', () => {
    const row = sharedRunRow({ id: 'r', company_id: 'p', status: 'COMPLETED', user_id: 'u', error_message: 'by ann@uic.example',
      deleted_by: 'ann@uic.example', shared_with_certifier_by: 'ann@uic.example', datafile_hash_used: 'h', exit_code: 0 }, view);
    expect(row).toEqual({ id: 'r', company_id: 'p', status: 'COMPLETED', exit_code: 0, submitted_by: 'UIC',
      shared: { distributor: 'UIC', provider: 'CHAPS' } });
  });
});
