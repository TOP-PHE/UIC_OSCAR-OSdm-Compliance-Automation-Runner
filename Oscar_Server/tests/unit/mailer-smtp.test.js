// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * mailer-smtp.test.js — the mail library itself, through src/utils/mailer.js
 *
 * mailer.test.js replaces nodemailer by a stand-in of its own, so it says
 * what mailer.js asks of the library and cannot see what the library does.
 * Here nothing of the library is replaced: the installed nodemailer talks
 * SMTP to a stand-in mail server on 127.0.0.1 (tests/helpers/smtp-stand-in.js)
 * and the tests read what arrived there. The mail settings are given the way
 * a server has them, in its environment.
 *
 * TLS is real too: the stand-in has a certificate made for the test
 * (tests/helpers/self-signed.js), trusted in this process for the time of
 * the file and by no setting of mailer.js, so the library checks it as it
 * checks a relay's.
 *
 * What it cannot say: whether a real relay accepts OSCAR's sender and
 * password. Only a send through that relay does (Server Config, Send Test
 * Email).
 */

const net = require('node:net');
const { smtpStandIn } = require('../helpers/smtp-stand-in');
const { selfSigned, trust } = require('../helpers/self-signed');
const { MAIL_KEYS } = require('../../src/utils/mailSettings');
const { smtpSends } = require('../../src/utils/metrics');
const mailer = require('../../src/utils/mailer');
const { refusedSender } = require('../../src/utils/mailSender');
const { tellOwner } = require('../../src/api/helpers/loginLock');

const USER = 'relay-login@example.org';
const PASS = 'not a real pass:word é/+=';
const SENDER = 'noreply@oscar.example.org';
const FROM = `OSCAR Platform <${SENDER}>`;
const LINK = 'https://oscar.example.org/page.html?token=0a1b2c';

let pair;
let untrust;
let stand = null;
let counted;
const envBefore = {};

beforeAll(() => {
  pair = selfSigned();
  untrust = trust(pair.cert);
  for (const key of MAIL_KEYS) envBefore[key] = process.env[key];
});

afterAll(() => {
  untrust();
  for (const key of MAIL_KEYS) {
    if (envBefore[key] === undefined) delete process.env[key];
    else process.env[key] = envBefore[key];
  }
});

beforeEach(() => { counted = jest.spyOn(smtpSends, 'inc'); });

afterEach(async () => {
  jest.restoreAllMocks();
  if (stand) await stand.close();
  stand = null;
});

// A stand-in mail server, and the server's mail settings naming it.
async function mailServer(options = {}, settings = {}) {
  stand = await smtpStandIn(options);
  for (const key of MAIL_KEYS) delete process.env[key];
  Object.assign(process.env, { SMTP_HOST: '127.0.0.1', SMTP_PORT: String(stand.port), SMTP_USER: USER, SMTP_PASS: PASS, SMTP_FROM: FROM }, settings);
  return stand;
}

const withStartTls = (more = {}) => ({ starttls: pair, accounts: { [USER]: PASS }, ...more });

// A line of the conversation without what changes from a machine or a send
// to the next: the name given at EHLO, the user and password of AUTH PLAIN.
const shape = line => line.replace(/^(EHLO|AUTH PLAIN) .*$/, '$1');

const bytesOf = text => Buffer.from(text.replaceAll(/=([0-9A-F]{2})/g, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16))), 'latin1').toString('utf8');

// A header as its reader sees it: folded lines joined, encoded words read.
function header(message, name) {
  const head = message.split('\r\n\r\n')[0].replaceAll(/\r\n[ \t]+/g, ' ');
  const line = head.split('\r\n').find(l => l.toLowerCase().startsWith(`${name.toLowerCase()}: `));
  if (!line) return null;
  return line.slice(name.length + 2)
    .replaceAll(/\?=\s+=\?UTF-8\?Q\?/g, '')
    .replaceAll(/=\?UTF-8\?Q\?(.*?)\?=/g, (_, word) => bytesOf(word.replaceAll('_', ' ')));
}

// The text of a message, its quoted-printable lines read.
const textOf = message => bytesOf(message.replaceAll('=\r\n', ''));

const notice = to => ({ to, subject: 'OSCAR — a notice', heading: 'A notice', lines: ['A first line.', 'A second line.'], url: LINK });

async function failureOf(promise) {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  throw new Error('the send did not fail');
}

async function until(check, what) {
  const end = Date.now() + 5000;
  while (!check()) {
    if (Date.now() > end) throw new Error(`never happened: ${what}`);
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

describe('a message the mail server accepts', () => {
  const MAILS = [
    ['the verification e-mail', 'verification', 'OSCAR — Confirm your e-mail address',
      to => mailer.sendVerificationEmail({ to, verificationUrl: LINK })],
    ['the password reset e-mail', 'password_reset', 'OSCAR — Password reset request',
      to => mailer.sendPasswordResetEmail({ to, resetUrl: LINK })],
    ['a notice to an account', 'account_security', 'OSCAR — a notice',
      to => mailer.sendAccountNotice(notice(to))],
  ];

  test.each(MAILS)('%s: TLS is asked first, then the user and password, then the message', async (_name, kind, subject, send) => {
    const server = await mailServer(withStartTls());
    const info = await send('new.tester@provider.example');

    expect(server.sessions).toHaveLength(1);
    const [session] = server.sessions;
    expect(session.wire.map(shape)).toEqual([
      'EHLO', 'STARTTLS', '(TLS starts)', 'EHLO', 'AUTH PLAIN',
      `MAIL FROM:<${SENDER}>`, 'RCPT TO:<new.tester@provider.example>', 'DATA',
    ]);
    expect({ user: session.user, pass: session.pass }).toEqual({ user: USER, pass: PASS });

    expect(header(session.message, 'From')).toBe(FROM);
    expect(header(session.message, 'To')).toBe('new.tester@provider.example');
    expect(header(session.message, 'Subject')).toBe(subject);
    expect(textOf(session.message)).toContain(LINK);

    expect(info.accepted).toEqual(['new.tester@provider.example']);
    expect(info.rejected).toEqual([]);
    expect(info.response).toMatch(/^250 /);
    expect(info.messageId).toMatch(/^<[^@>]+@oscar\.example\.org>$/);
    expect(counted).toHaveBeenCalledWith({ result: 'success', kind });
  });

  test('the test e-mail of Server Config says who asked for it and through which mail server', async () => {
    const server = await mailServer(withStartTls());
    const info = await mailer.sendTestEmail({ to: 'admin@oscar.example.org', requestedBy: 'admin@oscar.example.org' });

    const [session] = server.sessions;
    expect(session.to).toEqual(['admin@oscar.example.org']);
    expect(header(session.message, 'Subject')).toBe('OSCAR — SMTP test email');
    const text = textOf(session.message);
    expect(text).toContain('Requested by: admin@oscar.example.org');
    expect(text).toContain(`SMTP port:    ${server.port}`);
    expect(text).not.toContain(PASS);
    // What the route answers the page with.
    expect(info).toMatchObject({ accepted: ['admin@oscar.example.org'], rejected: [], response: expect.stringMatching(/^250 /) });
  });

  test('a notice to several administrators is one message, with a recipient line for each', async () => {
    const server = await mailServer(withStartTls());
    const admins = ['admin1@oscar.example.org', 'admin2@oscar.example.org', 'admin3@oscar.example.org'];
    const info = await mailer.sendSecurityAlert(notice(admins));

    expect(server.sessions).toHaveLength(1);
    const [session] = server.sessions;
    expect(session.wire.filter(line => line.startsWith('RCPT TO:'))).toEqual(admins.map(a => `RCPT TO:<${a}>`));
    expect(header(session.message, 'To')).toBe(admins.join(', '));
    expect(info.accepted).toEqual(admins);
  });

  test('the user and password go as AUTH LOGIN to a mail server that offers nothing else', async () => {
    const server = await mailServer(withStartTls({ mechanisms: ['LOGIN'] }));
    await mailer.sendAccessNotice(notice('manager@provider.example'));

    const [session] = server.sessions;
    expect(session.wire.map(shape).slice(0, 5)).toEqual(['EHLO', 'STARTTLS', '(TLS starts)', 'EHLO', 'AUTH LOGIN']);
    expect({ user: session.user, pass: session.pass }).toEqual({ user: USER, pass: PASS });
    expect(session.to).toEqual(['manager@provider.example']);
  });

  test('SMTP_SECURE=true: TLS from the first byte, then the same conversation', async () => {
    const server = await mailServer({ tlsFirst: pair, accounts: { [USER]: PASS } }, { SMTP_SECURE: 'true' });
    await mailer.sendAiAccessNotice(notice(['admin1@oscar.example.org']));

    const [session] = server.sessions;
    expect(session.tls).toBe(true);
    expect(session.wire.map(shape)).toEqual(['EHLO', 'AUTH PLAIN', `MAIL FROM:<${SENDER}>`, 'RCPT TO:<admin1@oscar.example.org>', 'DATA']);
    expect({ user: session.user, pass: session.pass }).toEqual({ user: USER, pass: PASS });
  });
});

describe('a mail server whose certificate is not trusted', () => {
  // The certificate is trusted for the file: not here.
  beforeAll(() => untrust());
  afterAll(() => { untrust = trust(pair.cert); });

  test.each([
    ['after STARTTLS', () => ({ starttls: pair }), {}],
    ['with TLS from the first byte', () => ({ tlsFirst: pair }), { SMTP_SECURE: 'true' }],
  ])('%s: the send fails, and no user or password is sent', async (_name, options, settings) => {
    const server = await mailServer(options(), settings);
    const err = await failureOf(mailer.sendAccountNotice(notice('tester@provider.example')));

    expect(err.code).toBe('ESOCKET');
    expect(err.message).toMatch(/self[- ]signed certificate/);
    for (const session of server.sessions) {
      expect(session.wire.some(line => line.startsWith('AUTH') || line.startsWith('MAIL'))).toBe(false);
      expect(session.user).toBeNull();
    }
    expect(counted).toHaveBeenCalledWith({ result: 'failure', kind: 'account_security' });
  });
});

// A stand-in given no certificate is a mail server without TLS: its EHLO
// answer offers AUTH at once and no STARTTLS, and it refuses the command.
describe('a mail server that offers no STARTTLS', () => {
  // What is sent to the stand-in line by line, and each of its answers.
  function spoken(port, lines) {
    return new Promise((resolve, reject) => {
      const answers = [];
      const socket = net.connect(port, '127.0.0.1');
      let pending = '';
      socket.on('error', reject);
      socket.on('data', (chunk) => {
        pending += chunk.toString('utf8');
        // An answer ends with the line whose code is followed by a space.
        const end = /^\d{3} .*\r\n$/m.exec(pending);
        if (!end || !pending.endsWith('\r\n')) return;
        answers.push(pending.trimEnd().split('\r\n'));
        pending = '';
        if (lines.length === 0) { socket.destroy(); resolve(answers); return; }
        socket.write(`${lines.shift()}\r\n`);
      });
    });
  }

  // The cases below mean what they say only if the stand-in would have taken
  // the sign-in on the plain connection.
  test('the stand-in itself: its EHLO answer offers AUTH and no STARTTLS, and it refuses the command', async () => {
    const server = await mailServer({ accounts: { [USER]: PASS } });
    const [greeting, ehlo, starttls] = await spoken(server.port, ['EHLO client.test', 'STARTTLS']);

    expect(greeting[0]).toMatch(/^220 /);
    expect(ehlo).toContain('250 AUTH PLAIN LOGIN');
    expect(ehlo.some(line => /STARTTLS/.test(line))).toBe(false);
    expect(starttls).toEqual(['502 5.5.1 Command not implemented']);
    expect(server.sessions[0].tls).toBe(false);
  });

  // Whatever a test asks of it, the stand-in is reached from this machine
  // alone: it listens on a loopback address, or does not listen. Were one
  // made all the same, it is closed here before the test fails.
  test.each(['0.0.0.0', '192.0.2.10', '::', '::1', 'localhost', '127.0.0.1.example.org', '1127.0.0.1', '127.0.0.256', '127.1'])('the stand-in itself: asked to listen on %s, it refuses', async (address) => {
    let made = null;
    let refusal = null;
    try { made = await smtpStandIn({ address }); } catch (err) { refusal = err; }
    if (made) await made.close();

    expect(made).toBeNull();
    expect(refusal.message).toBe(`the stand-in mail server listens on a loopback address only, not on ${address}`);
  });

  // Whether a port of an address answers: its greeting's code, or the refusal's.
  const greetingAt = (address, port) => new Promise((resolve) => {
    const socket = net.connect(port, address);
    socket.once('error', err => resolve(err.code));
    socket.once('data', (chunk) => { socket.destroy(); resolve(chunk.toString('utf8').slice(0, 3)); });
  });

  test('the stand-in itself: it listens on the port and the loopback address it is given, there only, and says which', async () => {
    const probe = net.createServer();
    await new Promise(resolve => probe.listen(0, '127.0.0.2', resolve));
    const { port } = probe.address();
    await new Promise(resolve => probe.close(resolve));

    stand = await smtpStandIn({ port, address: '127.0.0.2' });
    expect({ port: stand.port, address: stand.address }).toEqual({ port, address: '127.0.0.2' });
    expect(await greetingAt('127.0.0.2', port)).toBe('220');
    expect(await greetingAt('127.0.0.1', port)).toBe('ECONNREFUSED');
    await stand.close();

    // Without them: 127.0.0.1, and a port of the system's choice.
    stand = await smtpStandIn();
    expect(stand.address).toBe('127.0.0.1');
    expect(stand.port).toBeGreaterThan(0);
    expect(await greetingAt('127.0.0.1', stand.port)).toBe('220');
  });

  const MAILS = [
    ['the verification e-mail', 'verification', to => mailer.sendVerificationEmail({ to, verificationUrl: LINK })],
    ['the password reset e-mail', 'password_reset', to => mailer.sendPasswordResetEmail({ to, resetUrl: LINK })],
    ['the test e-mail of Server Config', 'test', to => mailer.sendTestEmail({ to, requestedBy: to })],
    ['a notice', 'account_security', to => mailer.sendAccountNotice(notice(to))],
  ];

  test.each(MAILS)('%s: the send fails, and no user, password or message is sent', async (_name, kind, send) => {
    const server = await mailServer({ accounts: { [USER]: PASS } });
    const err = await failureOf(send('tester@provider.example'));

    // What Send Test Email shows, and what a caller's log line holds.
    expect(err).toMatchObject({ code: 'ETLS', command: 'STARTTLS', responseCode: 502, response: '502 5.5.1 Command not implemented' });
    expect(err.message).not.toBe('');

    expect(server.sessions).toHaveLength(1);
    const [session] = server.sessions;
    expect(session.wire.map(shape)).toEqual(['EHLO', 'STARTTLS']);
    expect(session).toMatchObject({ tls: false, user: null, pass: null, from: null, to: [], message: null });
    expect(counted).toHaveBeenCalledWith({ result: 'failure', kind });
    expect(counted).not.toHaveBeenCalledWith({ result: 'success', kind });
  });

  // Only the word `true` asks for TLS from the first byte: any other value
  // of SMTP_SECURE is a connection that STARTTLS must encrypt.
  test.each([['not set', {}], ['false', { SMTP_SECURE: 'false' }], ['another word', { SMTP_SECURE: 'no' }]])('SMTP_SECURE %s: nothing follows the refused STARTTLS', async (_name, settings) => {
    const server = await mailServer({}, settings);
    const err = await failureOf(mailer.sendAccountNotice(notice('tester@provider.example')));

    expect(err.code).toBe('ETLS');
    expect(server.sessions[0].wire.map(shape)).toEqual(['EHLO', 'STARTTLS']);
  });

  // Not changed by `requireTLS`: the library speaks TLS first, to a mail
  // server that answers in plain text.
  test('SMTP_SECURE=true: the send fails as it did, and the mail server is sent no line at all', async () => {
    const server = await mailServer({}, { SMTP_SECURE: 'true' });
    const err = await failureOf(mailer.sendAccountNotice(notice('tester@provider.example')));

    expect(err.code).toBe('ESOCKET');
    expect(server.sessions.flatMap(session => session.wire.filter(line => /^[A-Z]{4}\b/.test(line)))).toEqual([]);
    expect(server.sessions.every(session => session.user === null && session.message === null)).toBe(true);
    expect(counted).toHaveBeenCalledWith({ result: 'failure', kind: 'account_security' });
  });

  test('a notice to several administrators: one connection, and none of them is named on it', async () => {
    const server = await mailServer();
    const err = await failureOf(mailer.sendSecurityAlert(notice(['admin1@oscar.example.org', 'admin2@oscar.example.org'])));

    expect(err.code).toBe('ETLS');
    expect(server.sessions).toHaveLength(1);
    expect(server.sessions[0].wire.some(line => /^(AUTH|MAIL|RCPT|DATA)\b/.test(line))).toBe(false);
  });
});

// OSCAR sends an e-mail only when a user and a password are set
// (isSmtpConfigured()): it has no send without a sign-in.
describe('no user or no password in the settings', () => {
  const nodeEnv = process.env.NODE_ENV;
  afterEach(() => { process.env.NODE_ENV = nodeEnv; });

  const WITHOUT = [['no user', { SMTP_USER: '' }], ['no password', { SMTP_PASS: '' }]];
  // With STARTTLS and without: the refusal comes before any connection.
  const SERVERS = [['a mail server with STARTTLS', () => ({ starttls: pair })], ['a mail server without TLS', () => ({})]];
  const CASES = WITHOUT.flatMap(([what, settings]) => SERVERS.map(([which, options]) => [what, which, settings, options]));

  test.each(CASES)('%s, %s: the send is refused and no connection is made', async (_what, _which, settings, options) => {
    const server = await mailServer(options(), settings);
    process.env.NODE_ENV = 'production';
    const err = await failureOf(mailer.sendAccountNotice(notice('tester@provider.example')));

    expect(err.message).toMatch(/^SMTP is not configured\./);
    expect(server.sessions).toHaveLength(0);
    expect(counted).not.toHaveBeenCalled();
  });

  test.each(CASES)('%s, %s, on a developer\'s server: nothing is sent either', async (_what, _which, settings, options) => {
    const server = await mailServer(options(), settings);

    expect(await mailer.sendAccountNotice(notice('tester@provider.example'))).toEqual({ devMode: true });
    expect(server.sessions).toHaveLength(0);
  });

  test.each(WITHOUT)('%s: Send Test Email is refused the same way', async (_what, settings) => {
    const server = await mailServer({}, settings);
    const err = await failureOf(mailer.sendTestEmail({ to: 'admin@oscar.example.org', requestedBy: 'admin@oscar.example.org' }));

    expect(err.code).toBe('NOT_CONFIGURED');
    expect(server.sessions).toHaveLength(0);
  });
});

describe('a send that fails comes back as a rejection that carries the reason', () => {
  test('a wrong password: the mail server\'s refusal, as Send Test Email shows it', async () => {
    const server = await mailServer(withStartTls({ accounts: { [USER]: 'another password' } }));
    const err = await failureOf(mailer.sendTestEmail({ to: 'admin@oscar.example.org', requestedBy: 'admin@oscar.example.org' }));

    expect(err).toMatchObject({ code: 'EAUTH', command: 'AUTH PLAIN', responseCode: 535, response: '535 5.7.8 Authentication credentials invalid' });
    expect(err.message).toContain('535 5.7.8');
    expect(server.sessions[0].wire.some(line => line.startsWith('MAIL'))).toBe(false);
    expect(counted).toHaveBeenCalledWith({ result: 'failure', kind: 'test' });
  });

  test('the only recipient refused: the refusal, and no message', async () => {
    const server = await mailServer(withStartTls({ refused: ['gone@provider.example'] }));
    const err = await failureOf(mailer.sendPasswordResetEmail({ to: 'gone@provider.example', resetUrl: LINK }));

    expect(err).toMatchObject({ code: 'EENVELOPE', command: 'RCPT TO', responseCode: 550, rejected: ['gone@provider.example'] });
    expect(err.message).toContain('550 5.1.1 <gone@provider.example>');
    expect(server.sessions[0].message).toBeNull();
    expect(counted).toHaveBeenCalledWith({ result: 'failure', kind: 'password_reset' });
  });

  test('one administrator of three refused: the message goes to the two others, and the answer names the third', async () => {
    const server = await mailServer(withStartTls({ refused: ['admin2@oscar.example.org'] }));
    const info = await mailer.sendSecurityAlert(notice(['admin1@oscar.example.org', 'admin2@oscar.example.org', 'admin3@oscar.example.org']));

    expect(info.accepted).toEqual(['admin1@oscar.example.org', 'admin3@oscar.example.org']);
    expect(info.rejected).toEqual(['admin2@oscar.example.org']);
    expect(server.sessions[0].to).toEqual(['admin1@oscar.example.org', 'admin3@oscar.example.org']);
    expect(server.sessions[0].message).not.toBeNull();
  });

  // Whether a connection closed by the other end reads as its end or as a
  // reset is the system's to say: the library names the first ECONNECTION
  // and the second ESOCKET.
  test.each(['connect', 'EHLO', 'AUTH', 'MAIL', 'DATA', 'message'])('the connection closed by the mail server at %s', async (moment) => {
    await mailServer(withStartTls({ closeAt: moment }));
    const err = await failureOf(mailer.sendAccountNotice(notice('tester@provider.example')));

    expect(err).toBeInstanceOf(Error);
    expect(['ECONNECTION', 'ESOCKET']).toContain(err.code);
    expect(err.message).not.toBe('');
    expect(counted).toHaveBeenCalledWith({ result: 'failure', kind: 'account_security' });
  });

  test('nothing listens where the settings say', async () => {
    const server = await mailServer();
    await server.close();
    const err = await failureOf(mailer.sendAccountNotice(notice('tester@provider.example')));

    expect(err).toMatchObject({ code: 'ESOCKET', command: 'CONN' });
    expect(err.message).toContain('ECONNREFUSED');
  });

  // Jest fails a test for a rejection nobody handles and for an error
  // thrown outside it, so this one fails too if the failure reaches anyone
  // but the caller's own catch.
  test('a caller that does not wait for its e-mail gets nothing back, whatever the mail server does', async () => {
    const server = await mailServer(withStartTls({ closeAt: 'MAIL' }));

    expect(tellOwner({ email: 'tester@provider.example' }, 900)).toBeUndefined();

    await until(() => counted.mock.calls.some(([labels]) => labels.result === 'failure' && labels.kind === 'account_security'), 'the failed send');
    await new Promise(resolve => setImmediate(resolve));
    expect(server.sessions[0].wire.at(-1)).toBe(`MAIL FROM:<${SENDER}>`);
  });
});

describe('the sender setting, SMTP_FROM', () => {
  test.each([
    ['a name and an address', FROM, FROM, SENDER],
    ['the address alone', SENDER, SENDER, SENDER],
    ['none: the default', '', 'OSCAR Platform <noreply@oscar.uic.org>', 'noreply@oscar.uic.org'],
  ])('%s is the sender of the message', async (_name, setting, shown, address) => {
    const server = await mailServer(withStartTls(), { SMTP_FROM: setting });
    await mailer.sendAccountNotice(notice('tester@provider.example'));

    expect(server.sessions[0].from).toBe(address);
    expect(header(server.sessions[0].message, 'From')).toBe(shown);
    // Server Config and the start line say nothing of it (utils/mailSender.js).
    expect(refusedSender(setting)).toBeNull();
  });

  // nodemailer 11 sends nothing under a sender it cannot read as one
  // address, where 10 sent the message under an address it made of the text,
  // or under none.
  test.each([
    ['the whole value kept inside double quotes', `"${FROM}"`],
    ['the whole value kept inside single quotes', `'${FROM}'`],
    ['a name and no address', 'OSCAR Platform'],
    ['a name that holds an @', `OSCAR@UIC <${SENDER}>`],
    ['text after the address', `${FROM} trailing`],
  ])('%s is not one address: the send fails and nothing reaches the mail server', async (_name, setting) => {
    const server = await mailServer(withStartTls(), { SMTP_FROM: setting });
    const err = await failureOf(mailer.sendAccountNotice(notice('tester@provider.example')));

    expect(err).toMatchObject({ code: 'EENVELOPE', command: 'API' });
    expect(err.message).toMatch(/^Invalid sender /);
    // What Server Config and the start line say beforehand is this refusal,
    // and names the same text (utils/mailSender.js).
    expect(err.message).toBe(`Invalid sender ${JSON.stringify(refusedSender(setting))}`);
    expect(server.sessions).toHaveLength(0);
    expect(counted).toHaveBeenCalledWith({ result: 'failure', kind: 'account_security' });
  });
});
