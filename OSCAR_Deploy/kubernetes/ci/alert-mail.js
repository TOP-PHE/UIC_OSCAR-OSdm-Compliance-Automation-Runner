// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

// alert-mail.js: OSCAR's mailer and Alertmanager, given the same mail
// settings and the same mail server, do the same.
//
//   node alert-mail.js --alertmanager <the alertmanager program>
//                      [--server <Oscar_Server>] [--helpers <its tests/helpers>]
//
// For each form of the mail settings (SMTP_SECURE set to `true` or not, port
// 465 or another) and each kind of mail server (STARTTLS offered, TLS from
// the first byte, no TLS at all), two sends are made to a stand-in mail
// server on a loopback address (tests/helpers/smtp-stand-in.js):
//
//   - one by the server's own mailer (src/utils/mailer.js), which is the
//     installed mail library talking SMTP;
//   - one by Alertmanager itself, started on the file the server renders
//     from those settings (src/utils/alertmanagerConfig.js renderConfig()),
//     and given one alert for the administrators.
//
// What the stand-in received says what each did. The rule both are held to
// (Documentation/Developer_Notes/access-and-sessions.md):
//
//   - a message leaves only on an encrypted connection: TLS from the first
//     byte when SMTP_SECURE is `true`, else after STARTTLS, whatever the port;
//   - to a mail server that does not encrypt that way, nothing is sent: no
//     user, no password, no message.
//
// The script ends 0 when every send is as the rule says, 1 when one is not or
// could not be tried (an Alertmanager that refuses the file, a port that
// could not be listened on): what could not be tried is never counted as
// right. The table it prints names each case.
//
// Nothing leaves the machine. The stand-in listens on loopback addresses
// only (a case of its own each, 127.0.0.<n>, so that several can hold port
// 465 at once), its certificates are made for the run and trusted for the
// run alone (this process's list for the mailer, SSL_CERT_FILE for
// Alertmanager: no setting of the rendered file), and the user, the password
// and the addresses are made up.
//
// In CI, kubernetes/ci/alert-rules.sh runs it in the server image, with the
// program of the Alertmanager image docker-compose.metrics.yml pins, in a
// container that has no network. By hand, on Linux: the program is in the
// release's archive (github.com/prometheus/alertmanager/releases; compare
// the archive with the release's sha256sums.txt before it is opened), and
// the server's packages are installed (`npm ci` in Oscar_Server).
//
// Alertmanager waits `group_wait` (30 s in the rendered file) before its
// first notification of a group: every case is started at once, so the whole
// takes under a minute.

const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');
const { parseArgs } = require('node:util');

const USER = 'relay-login@example.org';
const PASS = 'not a real pass:word';
const FROM = 'OSCAR Alerts <noreply@oscar.example.org>';
const RECIPIENT = 'alerts@oscar.example.org';

// How long a case may take: Alertmanager's start, its group_wait and a try.
const CASE_TIMEOUT_MS = 120_000;
const POLL_MS = 250;
// After the send or its failure is seen, the time left for the last lines of
// the conversation (QUIT) to arrive.
const SETTLE_MS = 500;
const STOP_TIMEOUT_MS = 5000;

const SETTINGS = Object.freeze([
  { name: 'SMTP_SECURE not set', secure: false, env: {} },
  { name: 'SMTP_SECURE=true', secure: true, env: { SMTP_SECURE: 'true' } },
]);

// `encrypts`: how this mail server encrypts a connection, if it does.
const SERVERS = Object.freeze([
  { name: 'STARTTLS offered', encrypts: 'starttls', options: pair => ({ starttls: pair }) },
  { name: 'TLS from the first byte', encrypts: 'first', options: pair => ({ tlsFirst: pair }) },
  { name: 'no TLS, AUTH PLAIN and LOGIN offered', encrypts: null, options: () => ({}) },
  { name: 'no TLS, AUTH LOGIN alone offered', encrypts: null, options: () => ({ mechanisms: ['LOGIN'] }) },
]);

// 0: a port the system chooses.
const PORTS = Object.freeze([{ name: 'port 465', port: 465 }, { name: 'another port', port: 0 }]);

/** Every case: a form of the settings, a port, a mail server, and a loopback address of its own. */
function cases() {
  const all = [];
  for (const settings of SETTINGS) {
    for (const port of PORTS) {
      for (const server of SERVERS) all.push({ settings, port, server, address: `127.0.0.${10 + all.length}` });
    }
  }
  return all;
}

/**
 * The rule: a message leaves when, and only when, the mail server encrypts
 * the way the settings ask. The port is not part of it.
 */
function mustSend(one) {
  return one.server.encrypts === (one.settings.secure ? 'first' : 'starttls');
}

// The commands of SMTP. A line that starts with none of them is not a
// command (the two lines of AUTH LOGIN that carry the user and the password,
// the first bytes of a TLS connection read as text) and is never shown.
const COMMANDS = new Set(['EHLO', 'HELO', 'STARTTLS', 'AUTH', 'MAIL', 'RCPT', 'DATA', 'BDAT', 'RSET', 'NOOP', 'VRFY', 'EXPN', 'HELP', 'QUIT']);
// What a client may say before the connection is encrypted: its name, the
// request for TLS, and its leave.
const BEFORE_ENCRYPTION = new Set(['EHLO', 'HELO', 'STARTTLS', 'QUIT', 'RSET', 'NOOP']);

/**
 * What a client did, read from the stand-in's sessions: whether a message
 * arrived and how its connection was encrypted, whether a user and password
 * arrived, and the SMTP commands sent on a connection not yet encrypted
 * (the command's first word only: never what follows it).
 */
function outcomeOf(sessions, tlsFirst) {
  const clear = [];
  let sent = false;
  let signedIn = false;
  let encryption = null;
  for (const session of sessions) {
    const starts = session.wire.indexOf('(TLS starts)');
    let before = [];
    if (!tlsFirst) before = starts === -1 ? session.wire : session.wire.slice(0, starts);
    for (const line of before) {
      const word = line.split(' ')[0].toUpperCase();
      if (COMMANDS.has(word) && !clear.includes(word)) clear.push(word);
    }
    if (session.user !== null) signedIn = true;
    if (session.message !== null) {
      sent = true;
      if (tlsFirst) encryption = 'TLS from the first byte';
      else encryption = starts === -1 ? 'no encryption' : 'STARTTLS';
    }
  }
  return { sent, signedIn, encryption, clear, exposed: clear.filter(word => !BEFORE_ENCRYPTION.has(word)) };
}

/** Why this outcome is not as the rule says: a list, empty when it is. */
function faultsOf(one, outcome) {
  const faults = [];
  if (outcome.error) faults.push(outcome.error);
  if (outcome.sent !== mustSend(one)) faults.push(mustSend(one) ? 'no message left' : 'a message left');
  if (outcome.exposed.length > 0) faults.push(`sent without encryption: ${outcome.exposed.join(' ')}`);
  if (outcome.sent && outcome.encryption === 'no encryption') faults.push('the message left without encryption');
  if (!outcome.sent && outcome.signedIn) faults.push('a user and a password were sent, and no message');
  return faults;
}

function describe(outcome) {
  if (outcome.sent) return `sent, ${outcome.encryption === 'STARTTLS' ? 'after STARTTLS' : `with ${outcome.encryption}`}`;
  const said = outcome.clear.length > 0 ? `said before leaving: ${outcome.clear.join(' ')}` : 'no SMTP line said';
  return `nothing sent (${said})${outcome.reason ? `: ${outcome.reason}` : ''}`;
}

// A reason as the table shows it: its first line, and REASON_CHARS of it.
const REASON_CHARS = 160;
function shortly(text) {
  const line = String(text).split('\n')[0].trim();
  return line.length > REASON_CHARS ? `${line.slice(0, REASON_CHARS)}…` : line;
}

const pause = ms => new Promise((resolve) => { setTimeout(resolve, ms); });

async function until(check, ms, what) {
  const end = Date.now() + ms;
  for (;;) {
    const found = await check();
    if (found) return found;
    if (Date.now() > end) throw new Error(`waited ${Math.round(ms / 1000)} s for ${what}`);
    await pause(POLL_MS);
  }
}

/** A port of the loopback address nobody holds at this moment. */
function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

function options() {
  const { values } = parseArgs({
    options: { alertmanager: { type: 'string' }, server: { type: 'string' }, helpers: { type: 'string' } },
  });
  if (!values.alertmanager) throw new Error('usage: node alert-mail.js --alertmanager <the alertmanager program> [--server <Oscar_Server>] [--helpers <its tests/helpers>]');
  const server = path.resolve(values.server || path.join(__dirname, '..', '..', '..', 'Oscar_Server'));
  return {
    alertmanager: path.resolve(values.alertmanager),
    server,
    helpers: path.resolve(values.helpers || path.join(server, 'tests', 'helpers')),
  };
}

/**
 * The server's own modules, on a database of this run's own: never the one
 * of the folder the script is started in. What db.js prints while it loads
 * (each step that makes the new database) is left out.
 */
function loadServer(at, work) {
  process.env.OSCAR_DB_PATH = path.join(work, 'oscar.db');
  process.env.ENCRYPTION_KEY = process.env.ENCRYPTION_KEY || crypto.randomBytes(32).toString('hex');
  process.env.LOG_LEVEL = 'silent';
  const say = console.log;
  console.log = () => {};
  try {
    const { MAIL_KEYS } = require(path.join(at.server, 'src', 'utils', 'mailSettings'));
    for (const key of MAIL_KEYS) delete process.env[key];
    process.env.ALERT_RECIPIENTS = RECIPIENT;
    return {
      MAIL_KEYS,
      mailer: require(path.join(at.server, 'src', 'utils', 'mailer')),
      alerting: require(path.join(at.server, 'src', 'utils', 'alertmanagerConfig')),
      ...require(path.join(at.helpers, 'smtp-stand-in')),
      ...require(path.join(at.helpers, 'self-signed')),
    };
  } finally {
    console.log = say;
  }
}

/** The mail settings of a case in this process's environment, as a server has them. */
function settle(oscar, one, port) {
  for (const key of oscar.MAIL_KEYS) delete process.env[key];
  Object.assign(process.env, {
    SMTP_HOST: one.address, SMTP_PORT: String(port), SMTP_USER: USER, SMTP_PASS: PASS, SMTP_FROM: FROM,
  }, one.settings.env);
}

function standIn(oscar, one) {
  return oscar.smtpStandIn({
    ...one.server.options(one.pair), accounts: { [USER]: PASS }, address: one.address, port: one.port.port,
  });
}

/** One send by the server's mailer, to a stand-in of its own. */
async function byMailer(oscar, one) {
  let stand;
  try {
    stand = await standIn(oscar, one);
  } catch (err) {
    return { ...outcomeOf([], false), error: `the stand-in could not listen on ${one.address}:${one.port.port} (${err.code || err.message})` };
  }
  let reason = null;
  try {
    settle(oscar, one, stand.port);
    await oscar.mailer.sendAccountNotice({
      to: RECIPIENT, subject: 'OSCAR, a notice of the check', heading: 'A notice', lines: ['A line of the check of the alert e-mails.'],
    });
  } catch (err) {
    reason = shortly(`${err.code || 'error'}, ${err.message}`);
  }
  // The send has ended either way: what decides the outcome has arrived.
  await stand.close();
  return { ...outcomeOf(stand.sessions, one.server.encrypts === 'first'), reason };
}

// What Alertmanager says of a notification it could not send, in its log
// (JSON lines): the reason, in its own words.
function failureIn(lines) {
  for (const line of lines) {
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    if (entry.err && /notif/i.test(String(entry.msg))) return shortly(entry.err);
  }
  return null;
}

function stop(child) {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) { resolve(); return; }
    const force = setTimeout(() => child.kill('SIGKILL'), STOP_TIMEOUT_MS);
    child.once('exit', () => { clearTimeout(force); resolve(); });
    child.kill('SIGTERM');
  });
}

/**
 * One alert given to an Alertmanager started on the file the server renders
 * for this case, with a stand-in of its own. Answers the outcome, with
 * `error` when the case could not be tried.
 */
async function byAlertmanager(oscar, one, at, dir) {
  const none = outcomeOf([], false);
  let stand;
  try {
    stand = await standIn(oscar, one);
  } catch (err) {
    return { ...none, error: `the stand-in could not listen on ${one.address}:${one.port.port} (${err.code || err.message})` };
  }
  // The settings, the file and its place: nothing waits between them, so no
  // other case's settings are read.
  settle(oscar, one, stand.port);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'alertmanager.yml');
  fs.writeFileSync(file, oscar.alerting.renderConfig());
  const trusted = path.join(dir, 'trusted.pem');
  fs.writeFileSync(trusted, one.pair.cert);

  const web = `127.0.0.1:${await freePort()}`;
  const log = [];
  const child = spawn(at.alertmanager, [
    `--config.file=${file}`, `--storage.path=${path.join(dir, 'data')}`,
    `--web.listen-address=${web}`, '--cluster.listen-address=', '--log.format=json',
  ], { env: { PATH: process.env.PATH || '', HOME: dir, SSL_CERT_FILE: trusted }, stdio: ['ignore', 'ignore', 'pipe'] });
  let pending = '';
  child.stderr.on('data', (chunk) => {
    pending += chunk.toString('utf8');
    const lines = pending.split('\n');
    pending = lines.pop();
    log.push(...lines);
  });
  const ended = () => child.exitCode !== null || child.signalCode !== null;

  try {
    await until(async () => {
      if (ended()) throw new Error(`Alertmanager did not start on the rendered file: ${log.at(-1) || 'no line in its log'}`);
      try { return (await fetch(`http://${web}/-/ready`)).ok; } catch { return false; }
    }, CASE_TIMEOUT_MS, 'Alertmanager to be ready');
    const given = await fetch(`http://${web}/api/v2/alerts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify([{
        labels: { alertname: 'OscarAlertMailCheck', severity: 'critical', service: 'oscar' },
        annotations: { summary: 'An alert of the check of the alert e-mails.' },
      }]),
    });
    if (!given.ok) throw new Error(`Alertmanager did not take the alert (${given.status})`);
    await until(() => {
      if (ended()) throw new Error('Alertmanager ended before it tried to send');
      return stand.sessions.some(session => session.message !== null) || failureIn(log) !== null;
    }, CASE_TIMEOUT_MS, 'Alertmanager to send the alert or to say why not');
    await pause(SETTLE_MS);
    return { ...outcomeOf(stand.sessions, one.server.encrypts === 'first'), reason: failureIn(log) };
  } catch (err) {
    return { ...outcomeOf(stand.sessions, one.server.encrypts === 'first'), error: err.message };
  } finally {
    await stop(child);
    await stand.close();
  }
}

function report(all, version) {
  const lines = [`${version} and OSCAR's mailer: the same mail settings, the same mail server (a stand-in on a loopback address)`, ''];
  let wrong = 0;
  let group = null;
  for (const one of all) {
    const title = `${one.settings.name}, ${one.port.name}`;
    if (title !== group) { lines.push(title); group = title; }
    lines.push(`  ${one.server.name}: ${mustSend(one) ? 'a message must leave' : 'nothing must be sent'}`);
    for (const [who, outcome] of [['the mailer', one.mailer], ['Alertmanager', one.alertmanager]]) {
      const faults = faultsOf(one, outcome);
      wrong += faults.length > 0 ? 1 : 0;
      lines.push(`    ${faults.length > 0 ? 'NOT SO' : 'ok    '}  ${who.padEnd(12)}  ${describe(outcome)}`);
      for (const fault of faults) lines.push(`            ${fault}`);
    }
  }
  lines.push('', wrong === 0
    ? `OK: ${all.length} cases, the mailer and Alertmanager do the same in each, and nothing is sent without encryption`
    : `FAIL: ${wrong} of ${all.length * 2} sends are not as the rule says`);
  return { text: `${lines.join('\n')}\n`, wrong };
}

async function main() {
  const at = options();
  const version = execFileSync(at.alertmanager, ['--version'], { encoding: 'utf8' }).split('\n')[0].replace(/ \(.*$/, '').replace(/^alertmanager, version/, 'Alertmanager');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-alert-mail-'));
  const oscar = loadServer(at, work);
  const all = cases();
  // A name of its own for each certificate: a client looks a certificate up
  // by its name among the ones it trusts.
  for (const one of all) one.pair = oscar.selfSigned({ ip: one.address, commonName: `OSCAR check mail server ${one.address}` });
  // Trusted by this process for the run, as a relay's authority is: no
  // setting of the mailer names a certificate.
  const untrust = all.map(one => oscar.trust(one.pair.cert));
  try {
    // The mailer's sends one after the other (they share this process's
    // settings), then Alertmanager's all at once.
    for (const one of all) one.mailer = await byMailer(oscar, one);
    const tried = await Promise.all(all.map((one, i) => byAlertmanager(oscar, one, at, path.join(work, `case-${i}`))));
    for (const [i, one] of all.entries()) one.alertmanager = tried[i];
  } finally {
    for (const end of untrust.reverse()) end();
    fs.rmSync(work, { recursive: true, force: true });
  }
  const { text, wrong } = report(all, version);
  process.stdout.write(text);
  return wrong === 0 ? 0 : 1;
}

if (require.main === module) {
  main().then((code) => { process.exit(code); }, (err) => {
    process.stderr.write(`alert-mail.js: ${err.stack || err.message}\n`);
    process.exit(1);
  });
}

module.exports = { SETTINGS, SERVERS, PORTS, cases, mustSend, outcomeOf, faultsOf, describe, failureIn, byMailer, report };
