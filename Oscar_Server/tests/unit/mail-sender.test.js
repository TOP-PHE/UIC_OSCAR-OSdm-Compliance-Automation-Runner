// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * mail-sender.test.js — the hint on a sender the mail library refuses
 * (src/utils/mailSender.js), held to the library's own sends.
 *
 * Nothing of the library is replaced. Each value is given to the installed
 * nodemailer for a real send through its JSON transport, which builds the
 * message and connects to nothing: the helper names a refusal where that
 * send fails with "Invalid sender", names the same text, and says nothing
 * where the message is made. mailer-smtp.test.js holds the same for its own
 * cases, through mailer.js and an SMTP conversation.
 *
 * The server's side of the hint (GET /v1/admin/config) is in
 * admin-routes.test.js, the page's in ui-scripts.test.js.
 */

const fs = require('node:fs');
const path = require('node:path');
const nodemailer = require('nodemailer');
const MailComposer = require('nodemailer/lib/mail-composer');
const { refusedSender, senderHint, startLine, SHOWN_MAX } = require('../../src/utils/mailSender');

const SENDER = 'noreply@oscar.example.org';
const FROM = `OSCAR Platform <${SENDER}>`;
const DEFAULT = 'OSCAR Platform <noreply@oscar.uic.org>';

// The two forms the guides give, the mailer's default, and a name written
// the way an address header allows.
const ACCEPTED = [
  ['a name and an address', FROM],
  ['the address alone', SENDER],
  ['the default of the mailer', DEFAULT],
  ['a name between quotation marks', `"OSCAR Platform" <${SENDER}>`],
  ['a name that holds an @, between quotation marks', `"OSCAR@UIC" <${SENDER}>`],
  ['a name with an accent', `Plate-forme OSCAR é <${SENDER}>`],
  ['spaces around the value, as a stored one may have', `  ${FROM}  `],
];

// The shapes that stop every e-mail since nodemailer 11: [name, setting,
// what the library names in its refusal].
const REFUSED = [
  ['the whole value kept inside double quotes', `"${FROM}"`, `"${FROM}"`],
  ['the whole value kept inside single quotes', `'${FROM}'`, `'${FROM}'`],
  ['the address alone kept inside double quotes', `"${SENDER}"`, `"${SENDER}"`],
  ['a name and no address', 'OSCAR Platform', 'OSCAR Platform'],
  ['a name that holds an @', `OSCAR@UIC <${SENDER}>`, `OSCAR@UIC <${SENDER}>`],
  ['text after the address', `${FROM} trailing`, `${FROM} trailing`],
  ['an address without its domain', 'OSCAR Platform <noreply>', 'OSCAR Platform noreply'],
  ['two @ in the address', 'noreply@oscar@example.org', 'noreply@oscar@example.org'],
  ['a second entry meant as an address', `${FROM}, other@`, 'other@'],
];

// Neither of the two forms, and the library sends all the same, under a
// sender it makes of the text: [name, setting, the sender of the envelope].
const STILL_SENT = [
  ['the closing bracket missing', `OSCAR Platform <${SENDER}`, SENDER],
  ['no bracket at all', `OSCAR Platform ${SENDER}`, SENDER],
  ['a space in the address', 'OSCAR <no reply@oscar.example.org>', 'reply@oscar.example.org'],
  ['two addresses', `${SENDER}, other@example.org`, SENDER],
  ['a second entry that is a name', `${FROM}, Other`, SENDER],
];

const transport = nodemailer.createTransport({ jsonTransport: true });

// A real send of the library with this sender: its envelope, or its failure.
async function sendOf(from) {
  try {
    const info = await transport.sendMail({ from, to: 'tester@provider.example', subject: 'a subject', text: 'a text' });
    return { envelope: info.envelope };
  } catch (error) {
    return { error };
  }
}

// What differs between the helper and a real send for this value, or null.
async function differenceFor(value) {
  const refused = refusedSender(value);
  const { envelope, error } = await sendOf(value);
  if (refused === null) {
    if (error) return `${JSON.stringify(value)}: said sent, and the send failed: ${error.message}`;
    // The SMTP transport refuses, under the same words, an envelope sender
    // that holds one of these.
    return /[\r\n<>]/.test(String(envelope.from)) ? `${JSON.stringify(value)}: an envelope sender the SMTP transport refuses` : null;
  }
  if (!error) return `${JSON.stringify(value)}: said refused (${refused}), and the message was made`;
  const same = error.code === 'EENVELOPE' && error.command === 'API' && error.message === `Invalid sender ${JSON.stringify(refused)}`;
  return same ? null : `${JSON.stringify(value)}: said refused (${refused}), the send says ${error.code} ${error.message}`;
}

afterEach(() => jest.restoreAllMocks());

describe('what the helper says is what a send of the installed library does', () => {
  test.each(ACCEPTED)('%s: the message is made, nothing is refused', async (_name, setting) => {
    expect(refusedSender(setting)).toBeNull();
    expect((await sendOf(setting)).error).toBeUndefined();
    expect(await differenceFor(setting)).toBeNull();
  });

  test.each(REFUSED)('%s: the send fails with "Invalid sender", and the helper names the same text', async (_name, setting, named) => {
    expect(refusedSender(setting)).toBe(named);
    const { error } = await sendOf(setting);
    expect(error).toMatchObject({ code: 'EENVELOPE', command: 'API', message: `Invalid sender ${JSON.stringify(named)}` });
    expect(await differenceFor(setting)).toBeNull();
  });

  // "No e-mail is sent" is said only where it is true: these values are not
  // one of the two forms, and a message leaves under them.
  test.each(STILL_SENT)('%s: the library still sends, so nothing is said', async (_name, setting, envelopeSender) => {
    expect((await sendOf(setting)).envelope.from).toBe(envelopeSender);
    expect(refusedSender(setting)).toBeNull();
    expect(senderHint(setting)).toBeNull();
    expect(startLine(setting)).toBeNull();
  });

  // Values made of the pieces a sender setting is written with, drawn in a
  // fixed order: the same ones at each run.
  test('4,000 values drawn from the pieces of a sender: the same answer as a send, for each', async () => {
    const pieces = ['OSCAR', 'Platform', 'noreply', SENDER, 'a@b.org', 'oscar.example.org', '@', '<', '>', '"', "'", ',', ';', ':', '(', ')',
      '\\', '.', ' ', ' ', '\t', 'é', '<>', `<${SENDER}>`];
    let seed = 20261228;
    const next = (below) => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return (seed >>> 8) % below;
    };
    const differences = [];
    const counts = { refused: 0, sent: 0 };
    for (let i = 0; i < 4000; i += 1) {
      let value = '';
      for (let n = 1 + next(7); n > 0; n -= 1) value += pieces[next(pieces.length)];
      counts[refusedSender(value) === null ? 'sent' : 'refused'] += 1;
      const difference = await differenceFor(value);
      if (difference) differences.push(difference);
    }
    expect(differences).toEqual([]);
    // Both answers are met often: the draw is not one-sided.
    expect(counts.refused).toBeGreaterThan(500);
    expect(counts.sent).toBeGreaterThan(500);
  });
});

describe('the helper itself', () => {
  test.each([
    ['an empty setting', ''],
    ['spaces only', '   '],
    ['no setting', undefined],
    ['null', null],
    ['a number', 42],
  ])('%s is no value: the default is the sender, the library is not asked', (_name, setting) => {
    const compile = jest.spyOn(MailComposer.prototype, 'compile');
    expect(refusedSender(setting)).toBeNull();
    expect(senderHint(setting)).toBeNull();
    expect(startLine(setting)).toBeNull();
    expect(compile).not.toHaveBeenCalled();
  });

  test('the library is asked once for a value read again, and again for another', () => {
    const compile = jest.spyOn(MailComposer.prototype, 'compile');
    const first = 'A first name and no address';
    for (let i = 0; i < 3; i += 1) expect(refusedSender(first)).toBe(first);
    expect(senderHint(first)).not.toBeNull();
    expect(startLine(first)).not.toBeNull();
    expect(compile).toHaveBeenCalledTimes(1);

    expect(refusedSender(FROM)).toBeNull();
    expect(refusedSender(FROM)).toBeNull();
    expect(compile).toHaveBeenCalledTimes(2);

    // One answer is kept, the last one: never the answer of another value.
    expect(refusedSender(first)).toBe(first);
    expect(compile).toHaveBeenCalledTimes(3);
  });

  test('a message the library cannot build is not sent: the whole value is refused, and nothing is thrown', () => {
    jest.spyOn(MailComposer.prototype, 'compile').mockImplementation(() => { throw new Error('the library failed'); });
    const setting = 'Unreadable <unreadable@oscar.example.org>';
    expect(refusedSender(setting)).toBe(setting);
    expect(senderHint(setting)).toContain(`What the library refuses: ${setting}`);
    expect(startLine(setting).level).toBe('warn');
  });
});

describe('the hint of Server Config', () => {
  test.each(REFUSED)('%s: it says that no e-mail is sent, the two forms, and what is refused', (_name, setting, named) => {
    const hint = senderHint(setting);
    expect(hint).toContain('SMTP_FROM');
    expect(hint).toContain('the server sends no e-mail until it is corrected');
    expect(hint).toContain('Name <address>');
    expect(hint).toContain('or as the address alone');
    expect(hint.endsWith(`What the library refuses: ${named}`)).toBe(true);
  });

  test.each(ACCEPTED)('%s: no hint', (_name, setting) => {
    expect(senderHint(setting)).toBeNull();
  });

  test('what is refused is shown as one short line', () => {
    const long = `${'A very long name '.repeat(400)}and no address`;
    const hint = senderHint(long);
    const shown = hint.slice(hint.indexOf('What the library refuses: ') + 'What the library refuses: '.length);
    expect(shown).toHaveLength(SHOWN_MAX + 1);
    expect(shown.endsWith('…')).toBe(true);
    expect(long.startsWith(shown.slice(0, SHOWN_MAX))).toBe(true);
    expect(hint.length).toBeLessThan(800);

    // A line break or a control character of the value is not in the hint.
    jest.spyOn(MailComposer.prototype, 'compile').mockImplementation(() => { throw new Error('the library failed'); });
    const broken = senderHint('A name\r\non two lines,\u0000\u0007  \tand\u001b\u000e no address\u007f');
    expect(broken.endsWith('What the library refuses: A name on two lines, and no address')).toBe(true);
  });
});

describe("the line of the server's start", () => {
  test.each(REFUSED)('%s: a warning that names the setting and the two forms, never the value', (_name, setting) => {
    const line = startLine(setting);
    expect(line.level).toBe('warn');
    expect(line.text).toMatch(/^Mail settings: /);
    expect(line.text).toContain('SMTP_FROM');
    expect(line.text).toContain('no e-mail is sent until it is corrected');
    expect(line.text).toContain('Name <address> or as the address alone');
    expect(line.text).toContain('Server Config shows the value');
    for (const part of [setting, SENDER, 'OSCAR Platform', 'OSCAR@UIC', 'trailing', 'other@']) expect(line.text).not.toContain(part);
  });

  test.each(ACCEPTED)('%s: no line', (_name, setting) => {
    expect(startLine(setting)).toBeNull();
  });

  test('the server says it at its start, of the sender its mailer reads', () => {
    const read = file => fs.readFileSync(path.join(__dirname, '../../src', file), 'utf8');
    const server = read('server.js');
    expect(server).toContain("const senderStart = mailSender.startLine(dbGetConfig('SMTP_FROM', ''));");
    expect(server).toContain('if (senderStart) log[senderStart.level](senderStart.text);');
    // An empty setting is the default, which is one the library sends under.
    const defaults = read('utils/mailer.js').match(/getConfig\('SMTP_FROM', '([^']*)'\)/g);
    expect(defaults).toHaveLength(4);
    for (const one of defaults) expect(one).toBe(`getConfig('SMTP_FROM', '${DEFAULT}')`);
    expect(refusedSender(DEFAULT)).toBeNull();
  });
});

// The guide gives examples and quotes the two texts: held here, so that a
// new version of the library or a new wording does not leave it behind.
describe('the Server Admin Guide says what the server does', () => {
  const guide = fs.readFileSync(path.join(__dirname, '../../../Documentation/Server_Operations/OSCAR - Server Admin Guide.md'), 'utf8');
  const start = guide.indexOf('**A sender that stops every e-mail (server ');
  const section = guide.slice(start, guide.indexOf('\nAll passwords must be', start));
  const oneLine = section.replaceAll(/\s+/g, ' ');
  const codeOf = cell => [...cell.matchAll(/`([^`]+)`/g)].map(m => m[1]);
  const rows = section.split('\n').filter(line => line.startsWith('| `')).map(line => line.split(' | '));

  test('the section is there, with its table of four values', () => {
    expect(start).toBeGreaterThan(0);
    expect(rows).toHaveLength(4);
    for (const row of rows) expect(row).toHaveLength(3);
  });

  test('each value of the table is refused by the library, and each way to write it is sent', async () => {
    for (const [value, , write] of rows) {
      const [refused] = codeOf(value);
      expect(refusedSender(refused)).not.toBeNull();
      expect((await sendOf(refused)).error).toMatchObject({ code: 'EENVELOPE', command: 'API' });
      const written = codeOf(write);
      expect(written.length).toBeGreaterThan(0);
      for (const good of written) {
        expect(refusedSender(good)).toBeNull();
        expect((await sendOf(good)).envelope.from).toBe('noreply@example.org');
      }
    }
  });

  test('the two texts it quotes are the ones the server gives', () => {
    const hint = senderHint('OSCAR Platform');
    const quotedHint = oneLine.match(/above the mail settings: \*(.+?)…\*/)[1];
    expect(hint.startsWith(quotedHint)).toBe(true);
    const quotedLine = oneLine.match(/as a warning: `(.+?) …`/)[1];
    expect(startLine('OSCAR Platform').text.startsWith(quotedLine)).toBe(true);
  });

  test('the value it gives as still sent leaves under the sender it says', async () => {
    expect(oneLine).toContain('`OSCAR <no reply@example.org>` leaves under `reply@example.org`');
    expect((await sendOf('OSCAR <no reply@example.org>')).envelope.from).toBe('reply@example.org');
    expect(senderHint('OSCAR <no reply@example.org>')).toBeNull();
  });
});
