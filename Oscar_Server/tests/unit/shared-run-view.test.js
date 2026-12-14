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

// A report of a run is a text of any size (#1614): the time to replace grows
// with the text, not with the text times what is found in it.
describe('replaceEmails on a large text', () => {
  // The function as it was: one place at a time, the text put in lower case
  // again after each.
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

  // A drawing that gives the same values at every run.
  function drawing(seed) {
    let state = seed;
    return (n) => {
      state = (Math.imul(state, 1103515245) + 12345) >>> 0;
      return Math.floor((state / 4294967296) * n);
    };
  }
  const KELVIN = String.fromCodePoint(0x212a);          // lower case: k
  const DOTTED_I = String.fromCodePoint(0x130);         // lower case: two characters
  const SIGMA = String.fromCodePoint(0x3a3);            // lower case: by what stands around it
  const ADDRESSES = ['ann@uic.example', 'Bob.Smith@UIC.example', 'ab@a.b', 'aa@a', `${KELVIN}ate@uic.example`, `s${SIGMA}@uic.example`, `${SIGMA}@a.b`, 'x@', null, 'b@a.bab@a.b'];
  const NAMES = ['UIC', '', 'ann@uic.example (UIC)', 'ab@a.bab', `${DOTTED_I}stanbul`, `A${SIGMA}`, 'a', '(b@a.b)'];
  const PIECES = ['a', 'b', 'A', 'B', '@', '.', ' ', 'ann@uic.example', 'ANN@UIC.EXAMPLE', 'Ann@Uic.Example', 'bob.smith@uic.example',
    'ab@a.b', 'AB@A.B', 'aa@a', 'kate@uic.example', `${KELVIN}ATE@UIC.EXAMPLE`, `S${SIGMA}@UIC.EXAMPLE`, `${SIGMA}@a.b`, SIGMA, KELVIN, 'é', '"', '<'];

  test('the same result as one place at a time, on texts, addresses and names drawn at random', () => {
    const draw = drawing(20261214);
    let replaced = 0;
    for (let i = 0; i < 4000; i += 1) {
      // One text in eight holds the letter whose lower case takes two characters.
      const pieces = draw(8) === 0 ? [...PIECES, DOTTED_I] : PIECES;
      let text = '';
      for (let n = draw(30); n > 0; n -= 1) text += pieces[draw(pieces.length)];
      const emails = [];
      for (let n = 1 + draw(4); n > 0; n -= 1) emails.push(ADDRESSES[draw(ADDRESSES.length)]);
      const name = NAMES[draw(NAMES.length)];
      const expected = formerReplaceEmails(text, emails, name);
      if (replaceEmails(text, emails, name) !== expected) {
        throw new Error(`differs for ${JSON.stringify({ text, emails, name })}: ${JSON.stringify(replaceEmails(text, emails, name))}, was ${JSON.stringify(expected)}`);
      }
      if (expected !== text) replaced += 1;
    }
    // The drawing does replace: most texts hold an address.
    expect(replaced).toBeGreaterThan(1000);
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
        let text = '';
        for (let n = draw(30); n > 0; n -= 1) text += PIECES[draw(PIECES.length)];
        if (i % 10 === 0) text = long(text);
        const emails = [];
        for (let n = 1 + draw(4); n > 0; n -= 1) emails.push(ADDRESSES[draw(ADDRESSES.length)]);
        const name = NAMES[draw(NAMES.length)];
        expect(await replaceEmailsInTurns(text, emails, name)).toBe(replaceEmails(text, emails, name));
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
