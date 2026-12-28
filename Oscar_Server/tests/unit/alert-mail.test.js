// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * alert-mail.test.js — the check that OSCAR's mailer and Alertmanager do the
 * same with the same mail settings (OSCAR_Deploy/kubernetes/ci/alert-mail.js,
 * step 4 of ci/alert-rules.sh).
 *
 * Alertmanager does not run here: its half of the script runs in the CI job
 * on Docker, with the program of the image the compose file pins. This file
 * holds what can be held without it:
 *  - the script's table: every case, and what the rule asks of it;
 *  - how the script reads what a mail server received, on conversations
 *    written here, among them those Alertmanager had on the file of before
 *    server 1.11.692;
 *  - the mailer's half, for real: the installed mail library, through
 *    src/utils/mailer.js, to the stand-in mail server, for each case that
 *    does not need port 465 (a port below 1024 is not every user's to
 *    listen on). So the table is the mailer's on every pull request, and
 *    the CI job holds Alertmanager to the same table.
 */

const fs = require('node:fs');
const path = require('node:path');

const check = require('../../../OSCAR_Deploy/kubernetes/ci/alert-mail');
const { smtpStandIn } = require('../helpers/smtp-stand-in');
const { selfSigned, trust } = require('../helpers/self-signed');
const { MAIL_KEYS } = require('../../src/utils/mailSettings');
const mailer = require('../../src/utils/mailer');

const SOURCE = fs.readFileSync(path.join(__dirname, '../../../OSCAR_Deploy/kubernetes/ci/alert-mail.js'), 'utf8');

const name = one => `${one.settings.name}, ${one.port.name}, ${one.server.name}`;

describe('the cases', () => {
  const all = check.cases();

  test('each form of the settings, on port 465 and on another, with each kind of mail server, once', () => {
    expect(all).toHaveLength(16);
    expect(new Set(all.map(name)).size).toBe(16);
    expect(check.SETTINGS.map(s => [s.name, s.secure, s.env])).toEqual([
      ['SMTP_SECURE not set', false, {}],
      ['SMTP_SECURE=true', true, { SMTP_SECURE: 'true' }],
    ]);
    expect(check.PORTS).toEqual([{ name: 'port 465', port: 465 }, { name: 'another port', port: 0 }]);
    expect(check.SERVERS.map(s => [s.name, s.encrypts])).toEqual([
      ['STARTTLS offered', 'starttls'],
      ['TLS from the first byte', 'first'],
      ['no TLS, AUTH PLAIN and LOGIN offered', null],
      ['no TLS, AUTH LOGIN alone offered', null],
    ]);
  });

  test('the stand-in a kind of mail server is made of', () => {
    const pair = { key: 'k', cert: 'c' };
    expect(check.SERVERS.map(s => s.options(pair))).toEqual([{ starttls: pair }, { tlsFirst: pair }, {}, { mechanisms: ['LOGIN'] }]);
  });

  test('each has a loopback address of its own, so that several can hold port 465 at once', () => {
    const addresses = all.map(one => one.address);
    expect(new Set(addresses).size).toBe(16);
    for (const address of addresses) expect(address).toMatch(/^127\.0\.0\.\d{2}$/);
  });

  // The rule, written out: a message leaves when the mail server encrypts
  // the way the settings ask, and only then.
  test.each([
    ['SMTP_SECURE not set', 'STARTTLS offered', true],
    ['SMTP_SECURE not set', 'TLS from the first byte', false],
    ['SMTP_SECURE not set', 'no TLS, AUTH PLAIN and LOGIN offered', false],
    ['SMTP_SECURE not set', 'no TLS, AUTH LOGIN alone offered', false],
    ['SMTP_SECURE=true', 'STARTTLS offered', false],
    ['SMTP_SECURE=true', 'TLS from the first byte', true],
    ['SMTP_SECURE=true', 'no TLS, AUTH PLAIN and LOGIN offered', false],
    ['SMTP_SECURE=true', 'no TLS, AUTH LOGIN alone offered', false],
  ])('%s, %s: a message must leave is %s, on port 465 as on another', (settings, server, must) => {
    const two = all.filter(one => one.settings.name === settings && one.server.name === server);
    expect(two.map(one => one.port.port).sort()).toEqual([0, 465]);
    expect(two.map(check.mustSend)).toEqual([must, must]);
  });
});

// A session as the stand-in keeps it (tests/helpers/smtp-stand-in.js).
const session = (wire, more = {}) => ({ wire, user: null, pass: null, from: null, to: [], message: null, tls: false, ...more });
const SENT = { user: 'relay-login@example.org', pass: 'p', message: 'Subject: x' };

describe('what a mail server received, as the script reads it', () => {
  test('a message after STARTTLS: only the name and the request for TLS were said before it', () => {
    const wire = ['EHLO localhost', 'STARTTLS', '(TLS starts)', 'EHLO localhost', 'AUTH PLAIN AHVzZXIAcGFzcw==', 'MAIL FROM:<a@x>', 'RCPT TO:<b@x>', 'DATA', 'QUIT'];
    expect(check.outcomeOf([session(wire, { ...SENT, tls: true })], false)).toEqual({
      sent: true, signedIn: true, encryption: 'STARTTLS', clear: ['EHLO', 'STARTTLS'], exposed: [],
    });
  });

  test('a message on a connection begun with TLS: nothing was said before it', () => {
    const wire = ['EHLO localhost', 'AUTH PLAIN AHVzZXIAcGFzcw==', 'MAIL FROM:<a@x>', 'RCPT TO:<b@x>', 'DATA', 'QUIT'];
    expect(check.outcomeOf([session(wire, { ...SENT, tls: true })], true)).toEqual({
      sent: true, signedIn: true, encryption: 'TLS from the first byte', clear: [], exposed: [],
    });
  });

  test('a mail server without TLS, left after its answer: the name alone, or the name and a refused STARTTLS', () => {
    expect(check.outcomeOf([session(['EHLO localhost', 'QUIT'])], false)).toEqual({
      sent: false, signedIn: false, encryption: null, clear: ['EHLO', 'QUIT'], exposed: [],
    });
    expect(check.outcomeOf([session(['EHLO [127.0.0.1]', 'STARTTLS'])], false)).toMatchObject({ sent: false, clear: ['EHLO', 'STARTTLS'], exposed: [] });
  });

  // What Alertmanager did on the file of before 1.11.692, SMTP_SECURE=true
  // and a port other than 465, with a mail server that has no TLS.
  test('a sign-in and a message without encryption are both named, and nothing of the user or the password is', () => {
    const wire = ['EHLO localhost', 'AUTH LOGIN', 'cmVsYXk=', 'cGFzcw==', 'MAIL FROM:<a@x>', 'RCPT TO:<b@x>', 'DATA', 'QUIT'];
    const outcome = check.outcomeOf([session(wire, SENT)], false);
    expect(outcome).toEqual({
      sent: true, signedIn: true, encryption: 'no encryption',
      clear: ['EHLO', 'AUTH', 'MAIL', 'RCPT', 'DATA', 'QUIT'], exposed: ['AUTH', 'MAIL', 'RCPT', 'DATA'],
    });
    expect(JSON.stringify(outcome)).not.toMatch(/cmVsYXk|cGFzcw|relay-login/);
  });

  test('a line that is not a command is not shown: the user and password of AUTH LOGIN, the first bytes of a TLS connection', () => {
    const hello = Buffer.from([0x16, 0x03, 0x01, 0x02, 0x00, 0x01, 0x00]).toString('utf8');
    expect(check.outcomeOf([session([hello, 'dXNl', 'cGFzc3dvcmQ', 'Mail', 'QUITE'])], false).clear).toEqual(['MAIL']);
    // What follows a command's first word is never kept.
    expect(check.outcomeOf([session(['auth plain AHVzZXIAcGFzcw=='])], false).clear).toEqual(['AUTH']);
  });

  test('several tries are read together: a message in one of them is a message', () => {
    const outcome = check.outcomeOf([
      session(['EHLO localhost', 'QUIT']),
      session(['EHLO localhost', 'STARTTLS', '(TLS starts)', 'EHLO localhost', 'MAIL FROM:<a@x>'], { message: 'm', tls: true }),
      session(['EHLO localhost', 'QUIT']),
    ], false);
    expect(outcome).toEqual({ sent: true, signedIn: false, encryption: 'STARTTLS', clear: ['EHLO', 'QUIT', 'STARTTLS'], exposed: [] });
    expect(check.outcomeOf([], false)).toEqual({ sent: false, signedIn: false, encryption: null, clear: [], exposed: [] });
  });
});

describe('what is not as the rule says', () => {
  const [sends] = check.cases().filter(check.mustSend);
  const [refuses] = check.cases().filter(one => !check.mustSend(one));
  const quiet = check.outcomeOf([session(['EHLO localhost', 'QUIT'])], false);
  const sentAfterStartTls = check.outcomeOf([session(['EHLO a', 'STARTTLS', '(TLS starts)', 'MAIL FROM:<a@x>'], { ...SENT, tls: true })], false);

  test('nothing, when a message leaves encrypted where it must and nothing is sent where it must not', () => {
    expect(check.faultsOf(sends, sentAfterStartTls)).toEqual([]);
    expect(check.faultsOf(refuses, quiet)).toEqual([]);
  });

  test('no message where one must leave, and a message where none must', () => {
    expect(check.faultsOf(sends, quiet)).toEqual(['no message left']);
    expect(check.faultsOf(refuses, sentAfterStartTls)).toEqual(['a message left']);
  });

  test('anything but the name, the request for TLS and the leave, on a connection not encrypted', () => {
    const inClear = check.outcomeOf([session(['EHLO a', 'AUTH LOGIN', 'MAIL FROM:<a@x>', 'RCPT TO:<b@x>', 'DATA'], SENT)], false);
    expect(check.faultsOf(sends, inClear)).toEqual(['sent without encryption: AUTH MAIL RCPT DATA', 'the message left without encryption']);
    expect(check.faultsOf(refuses, inClear)).toEqual(['a message left', 'sent without encryption: AUTH MAIL RCPT DATA', 'the message left without encryption']);
  });

  test('a user and a password sent, even when no message followed', () => {
    const signedIn = check.outcomeOf([session(['EHLO a', 'AUTH LOGIN'], { user: 'u', pass: 'p' })], false);
    expect(check.faultsOf(refuses, signedIn)).toEqual(['sent without encryption: AUTH', 'a user and a password were sent, and no message']);
  });

  test('a case that could not be tried is never right', () => {
    expect(check.faultsOf(refuses, { ...quiet, error: 'Alertmanager did not start on the rendered file: …' })).toEqual(['Alertmanager did not start on the rendered file: …']);
  });

  test('the table says each send, and counts those that are not as the rule says', () => {
    const one = { ...sends, mailer: sentAfterStartTls, alertmanager: sentAfterStartTls };
    const other = { ...refuses, mailer: quiet, alertmanager: { ...sentAfterStartTls, reason: null } };
    const right = check.report([one], 'Alertmanager 0.35.1');
    expect(right.wrong).toBe(0);
    expect(right.text).toMatch(/^Alertmanager 0\.35\.1 and OSCAR's mailer: /);
    expect(right.text).toContain('    ok      the mailer    sent, after STARTTLS\n    ok      Alertmanager  sent, after STARTTLS\n');
    expect(right.text).toMatch(/\nOK: 1 cases, .*\n$/);
    const wrong = check.report([one, other], 'Alertmanager 0.35.1');
    expect(wrong.wrong).toBe(1);
    expect(wrong.text).toContain('    NOT SO  Alertmanager  sent, after STARTTLS\n            a message left\n');
    expect(wrong.text).toMatch(/\nFAIL: 1 of 4 sends are not as the rule says\n$/);
  });
});

describe('what Alertmanager says of a notification it could not send', () => {
  const line = entry => JSON.stringify({ time: '2026-12-28T08:00:00Z', level: 'WARN', ...entry });

  test('the reason of the first such line of its log, in its own words', () => {
    expect(check.failureIn([
      'not a line of the log',
      line({ msg: 'Listening on', address: '127.0.0.1:9093' }),
      line({ msg: 'Loading configuration file failed', err: 'another matter' }),
      line({ msg: 'Notify attempt failed, will retry later', attempts: 1, err: 'create SMTP client: EOF' }),
      line({ msg: 'Notify attempt failed, will retry later', attempts: 2, err: 'later' }),
    ])).toBe('create SMTP client: EOF');
  });

  test('none while it has said nothing of a notification; a long reason is cut, its first line kept', () => {
    expect(check.failureIn([])).toBeNull();
    expect(check.failureIn([line({ msg: 'Completed loading of configuration file' })])).toBeNull();
    const long = check.failureIn([line({ msg: 'Error on notify', err: `${'x'.repeat(400)}\nsecond line` })]);
    expect(long).toBe(`${'x'.repeat(160)}…`);
  });
});

// The mailer's half of the script, as the script runs it: the installed mail
// library and the stand-in, on the loopback address.
describe('the mailer, for each case that does not need port 465', () => {
  const pair = selfSigned();
  let untrust;
  const envBefore = {};
  const oscar = { MAIL_KEYS, mailer, smtpStandIn };

  beforeAll(() => {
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

  const tried = check.cases().filter(one => one.port.port === 0);

  test('they are half of the cases', () => {
    expect(tried).toHaveLength(8);
  });

  test.each(tried.map(one => [name(one), one]))('%s: as the rule says', async (_name, one) => {
    const outcome = await check.byMailer(oscar, { ...one, address: '127.0.0.1', pair });

    expect(outcome.error).toBeUndefined();
    expect(check.faultsOf(one, outcome)).toEqual([]);
    expect(outcome.sent).toBe(check.mustSend(one));
    expect(outcome.exposed).toEqual([]);
    if (outcome.sent) {
      expect(outcome).toMatchObject({ signedIn: true, encryption: one.settings.secure ? 'TLS from the first byte' : 'STARTTLS', reason: null });
    } else {
      // No user, no password, and the library's own reason.
      expect(outcome.signedIn).toBe(false);
      expect(outcome.reason).toMatch(/^E[A-Z]+, /);
    }
  });

  test('a port the stand-in cannot listen on is a case that could not be tried', async () => {
    const holder = await smtpStandIn();
    const [one] = tried;
    const outcome = await check.byMailer(oscar, { ...one, address: '127.0.0.1', pair, port: { name: 'a port already held', port: holder.port } });
    await holder.close();

    expect(outcome.error).toBe(`the stand-in could not listen on 127.0.0.1:${holder.port} (EADDRINUSE)`);
    expect(check.faultsOf(one, outcome)).toContain(outcome.error);
  });
});

describe('the script itself', () => {
  // It runs in the server image, where only the server's own packages are:
  // every module it names itself is Node's.
  test('requires Node\'s own modules, and the server\'s by the path it is given', () => {
    const named = [...SOURCE.matchAll(/require\('([^']+)'\)/g)].map(m => m[1]);
    expect(named.length).toBeGreaterThan(5);
    for (const module of named) expect(module).toMatch(/^node:/);
    for (const part of ["'src', 'utils', 'mailer'", "'src', 'utils', 'alertmanagerConfig'", "'smtp-stand-in'", "'self-signed'"]) {
      expect([part, SOURCE.includes(part)]).toEqual([part, true]);
    }
  });

  test('gives Alertmanager the file the server renders, and trusts the stand-in\'s certificate by no setting of that file', () => {
    expect(SOURCE).toContain('fs.writeFileSync(file, oscar.alerting.renderConfig());');
    expect(SOURCE).toContain('`--config.file=${file}`');
    expect(SOURCE).toContain('SSL_CERT_FILE: trusted');
    // The file is given as it is written: nothing of it is changed on the way.
    expect(SOURCE).not.toMatch(/renderConfig\(\)\s*\.\s*replace/);
  });

  test('uses a database of its own, never the one of the folder it is started in', () => {
    expect(SOURCE).toContain("process.env.OSCAR_DB_PATH = path.join(work, 'oscar.db');");
    expect(SOURCE.indexOf('process.env.OSCAR_DB_PATH = ')).toBeLessThan(SOURCE.indexOf("require(path.join(at.server, 'src', 'utils', 'mailer'))"));
  });

  test('ends 1 when a send is not as the rule says', () => {
    expect(SOURCE).toContain('return wrong === 0 ? 0 : 1;');
  });
});
