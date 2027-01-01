// Copyright [2027] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

// session-mail.js: a session opened over SSH on a Docker host ends in one
// e-mail (#1818), by the programs a host runs.
//
//   node session-mail.js --prometheus <the prometheus program>
//                        --alertmanager <the alertmanager program>
//                        --sessions <the file the host's script wrote>
//                        [--absent <a text no e-mail may hold>]...
//                        [--rules <oscar-alerts.yml>]
//                        [--server <Oscar_Server>] [--helpers <its tests/helpers>]
//
// The chain, each part the real one:
//
//   - the file is the one OSCAR_Deploy/scripts/oscar-ssh-sessions.sh writes
//     (data/ssh-sessions.json); in CI it is written by that script, from the
//     journal of a runner on which a session was opened over SSH;
//   - the server's own metrics (src/utils/metrics.js, which reads the file
//     through src/utils/hostSessions.js), served as the server serves them;
//   - Prometheus itself, on the rule file of OSCAR_Deploy/prometheus/alerts,
//     scraping those metrics under the job name the rules read;
//   - Alertmanager itself, on the file the server renders
//     (src/utils/alertmanagerConfig.js renderConfig());
//   - a stand-in mail server on the loopback address
//     (tests/helpers/smtp-stand-in.js), which keeps what it is sent.
//
// It ends 0 when the stand-in received one e-mail for each session of the
// file and no other: its subject names the account and the address, its text
// holds the key and the instant, no text given with --absent is in any
// e-mail (a promotion's key), and no second e-mail comes for a session while
// Prometheus evaluates the rule twice more. It ends 1 otherwise, and when a
// part could not be started: what could not be tried is never counted as
// right.
//
// Nothing leaves the machine: every part listens on the loopback address, the
// certificate is made for the run and trusted for the run alone (SSL_CERT_FILE
// for Alertmanager: no setting of the rendered file), and the user, the
// password and the recipient are made up.
//
// By hand, on Linux: the two programs are in their releases' archives
// (compare an archive with the release's sha256sums.txt before it is
// opened), and the server's packages are installed (`npm ci` in Oscar_Server).

const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { parseArgs } = require('node:util');

const USER = 'relay-login@example.org';
const PASS = 'not a real pass:word';
const FROM = 'OSCAR Alerts <noreply@oscar.example.org>';
const RECIPIENT = 'alerts@oscar.example.org';
const LOOPBACK = '127.0.0.1';

// How long the e-mails may take: the programs' start, a scrape, an
// evaluation of the group (30 s) and the route's wait.
const MAIL_TIMEOUT_MS = 150_000;
// Two more evaluations of the group, and a flush of Alertmanager: a second
// e-mail for a session would have come.
const QUIET_MS = 75_000;
const POLL_MS = 500;
const STOP_TIMEOUT_MS = 5000;
const SCRAPE = '5s';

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
    probe.listen(0, LOOPBACK, () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

function options(argv = process.argv.slice(2)) {
  const { values } = parseArgs({
    args: argv,
    options: {
      prometheus: { type: 'string' }, alertmanager: { type: 'string' }, sessions: { type: 'string' },
      absent: { type: 'string', multiple: true }, rules: { type: 'string' }, server: { type: 'string' }, helpers: { type: 'string' },
    },
  });
  if (!values.prometheus || !values.alertmanager || !values.sessions) {
    throw new Error('usage: node session-mail.js --prometheus <program> --alertmanager <program> --sessions <ssh-sessions.json> [--absent <text>]... [--rules <oscar-alerts.yml>] [--server <Oscar_Server>] [--helpers <its tests/helpers>]');
  }
  const server = path.resolve(values.server || path.join(__dirname, '..', '..', '..', 'Oscar_Server'));
  return {
    prometheus: path.resolve(values.prometheus),
    alertmanager: path.resolve(values.alertmanager),
    sessions: path.resolve(values.sessions),
    absent: values.absent || [],
    rules: path.resolve(values.rules || path.join(__dirname, '..', '..', 'prometheus', 'alerts', 'oscar-alerts.yml')),
    server,
    helpers: path.resolve(values.helpers || path.join(server, 'tests', 'helpers')),
  };
}

/**
 * The server's own modules, on a database of this run's own and on the
 * sessions file given. What db.js prints while it loads is left out.
 */
function loadServer(at, work) {
  process.env.OSCAR_DB_PATH = path.join(work, 'oscar.db');
  process.env.OSCAR_SSH_SESSIONS_PATH = at.sessions;
  process.env.ENCRYPTION_KEY = process.env.ENCRYPTION_KEY || crypto.randomBytes(32).toString('hex');
  process.env.LOG_LEVEL = 'silent';
  const say = console.log;
  console.log = () => {};
  try {
    const { MAIL_KEYS } = require(path.join(at.server, 'src', 'utils', 'mailSettings'));
    for (const key of MAIL_KEYS) delete process.env[key];
    process.env.ALERT_RECIPIENTS = RECIPIENT;
    return {
      metrics: require(path.join(at.server, 'src', 'utils', 'metrics')),
      sessions: require(path.join(at.server, 'src', 'utils', 'hostSessions')),
      alerting: require(path.join(at.server, 'src', 'utils', 'alertmanagerConfig')),
      ...require(path.join(at.helpers, 'smtp-stand-in')),
      ...require(path.join(at.helpers, 'self-signed')),
    };
  } finally {
    console.log = say;
  }
}

/** The server's metrics on a port of the loopback address, as GET /metrics gives them. */
function serveMetrics(oscar) {
  const server = http.createServer((req, res) => {
    oscar.metrics.register.metrics().then((text) => {
      res.writeHead(200, { 'content-type': oscar.metrics.register.contentType });
      res.end(text);
    }, () => { res.writeHead(500); res.end(); });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, LOOPBACK, () => resolve({
      port: server.address().port,
      close: () => new Promise((done) => { server.closeAllConnections(); server.close(() => done()); }),
    }));
  });
}

/** A program started with its log kept, line by line. */
function start(program, args, env) {
  const log = [];
  const child = spawn(program, args, { env: { PATH: process.env.PATH || '', ...env }, stdio: ['ignore', 'ignore', 'pipe'] });
  let pending = '';
  child.stderr.on('data', (chunk) => {
    pending += chunk.toString('utf8');
    const lines = pending.split('\n');
    pending = lines.pop();
    log.push(...lines);
  });
  return { child, log, ended: () => child.exitCode !== null || child.signalCode !== null };
}

function stop({ child }) {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) { resolve(); return; }
    const force = setTimeout(() => child.kill('SIGKILL'), STOP_TIMEOUT_MS);
    child.once('exit', () => { clearTimeout(force); resolve(); });
    child.kill('SIGTERM');
  });
}

async function ready(program, name, url) {
  await until(async () => {
    if (program.ended()) throw new Error(`${name} did not start: ${program.log.at(-1) || 'no line in its log'}`);
    try { return (await fetch(url)).ok; } catch { return false; }
  }, MAIL_TIMEOUT_MS, `${name} to be ready`);
}

/** Prometheus's file: the server's metrics under the job the rules read, the rule file, and the Alertmanager of this run. */
function prometheusFile(at, metricsPort, alertmanagerPort) {
  return [
    'global:',
    `  scrape_interval: ${SCRAPE}`,
    `  evaluation_interval: ${SCRAPE}`,
    'rule_files:',
    `  - ${JSON.stringify(at.rules)}`,
    'alerting:',
    '  alertmanagers:',
    '    - static_configs:',
    `        - targets: ['${LOOPBACK}:${alertmanagerPort}']`,
    'scrape_configs:',
    '  - job_name: oscar-server',
    '    static_configs:',
    `      - targets: ['${LOOPBACK}:${metricsPort}']`,
    '',
  ].join('\n');
}

/** A header of a message as the stand-in received it, unfolded; '' when it has none. */
function headerOf(message, name) {
  const head = message.split(/\r?\n\r?\n/)[0].replaceAll(/\r?\n[ \t]+/g, ' ');
  const line = head.split(/\r?\n/).find(one => one.toLowerCase().startsWith(`${name.toLowerCase()}:`));
  return line ? line.slice(name.length + 1).trim() : '';
}

const ENTITIES = Object.freeze({ amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'' });

/**
 * The text of a message as a person reads it: its quoted-printable lines put
 * together, its HTML's elements left out, and the characters HTML writes by
 * number or by name written as they are.
 */
function textOf(message) {
  const bytes = message.replaceAll(/=\r?\n/g, '').replaceAll(/=([0-9A-F]{2})/g, (all, hex) => String.fromCodePoint(Number.parseInt(hex, 16)));
  return Buffer.from(bytes, 'latin1').toString('utf8')
    .replaceAll(/<style[\s\S]*?<\/style>/g, ' ')
    .replaceAll(/<[^>]+>/g, ' ')
    .replaceAll(/&#(\d+);/g, (all, code) => String.fromCodePoint(Number(code)))
    .replaceAll(/&([a-z]+);/g, (all, name) => ENTITIES[name] ?? all)
    .replaceAll(/\s+/g, ' ');
}

/** The subject Alertmanager's route gives the e-mail of a session. */
function subjectOf(session) {
  return `[OSCAR] SSH session opened: ${session.account} from ${session.from}`;
}

/**
 * Why what the stand-in received is not one e-mail a session: a list, empty
 * when it is. `messages` are { subject, text, to }.
 */
function faultsOf(sessions, messages, absent = []) {
  const faults = [];
  const told = new Set();
  for (const session of sessions) {
    const mine = messages.filter(message => message.subject === subjectOf(session) && message.text.includes(session.opened));
    if (mine.length === 0) { faults.push(`no e-mail for the session of ${session.account} from ${session.from} opened at ${session.opened}`); continue; }
    if (mine.length > 1) faults.push(`${mine.length} e-mails for the session of ${session.account} opened at ${session.opened}`);
    for (const message of mine) told.add(message);
    const [first] = mine;
    for (const [what, text] of [['the account', session.account], ['the address', session.from], ['the key', session.key], ['the key\'s name', session.key_name], ['how it signed in', session.method]]) {
      if (text && !first.text.includes(text)) faults.push(`the e-mail of the session opened at ${session.opened} does not say ${what}`);
    }
    if (!first.to.includes(RECIPIENT)) faults.push(`the e-mail of the session opened at ${session.opened} was not sent to the alert recipients`);
  }
  const others = messages.filter(message => !told.has(message));
  for (const message of others) faults.push(`an e-mail that is no session's: ${message.subject}`);
  for (const text of absent) {
    if (messages.some(message => message.text.includes(text) || message.subject.includes(text))) faults.push(`an e-mail holds a text it must not hold (${text})`);
  }
  return faults;
}

function messagesOf(stand) {
  return stand.sessions.filter(session => session.message !== null).map(session => ({
    subject: headerOf(session.message, 'Subject'),
    text: textOf(session.message),
    to: session.to,
  }));
}

async function main() {
  const at = options();
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-session-mail-'));
  const oscar = loadServer(at, work);
  const started = [];
  let stand = null;
  let served = null;
  try {
    const view = oscar.sessions.readHostSessions();
    if (view.state !== 'reported') throw new Error(`the server does not read ${at.sessions} as a file of the host's script (${view.state})`);
    if (view.sessions.length === 0) throw new Error(`${at.sessions} holds no session to tell`);

    const pair = oscar.selfSigned({ ip: LOOPBACK, commonName: 'OSCAR check mail server' });
    stand = await oscar.smtpStandIn({ starttls: pair, accounts: { [USER]: PASS } });
    Object.assign(process.env, { SMTP_HOST: LOOPBACK, SMTP_PORT: String(stand.port), SMTP_USER: USER, SMTP_PASS: PASS, SMTP_FROM: FROM });
    const alertingFile = path.join(work, 'alertmanager.yml');
    fs.writeFileSync(alertingFile, oscar.alerting.renderConfig());
    const trusted = path.join(work, 'trusted.pem');
    fs.writeFileSync(trusted, pair.cert);

    served = await serveMetrics(oscar);
    const alertmanagerPort = await freePort();
    const alertmanager = start(at.alertmanager, [
      `--config.file=${alertingFile}`, `--storage.path=${path.join(work, 'alertmanager')}`,
      `--web.listen-address=${LOOPBACK}:${alertmanagerPort}`, '--cluster.listen-address=', '--log.format=json',
    ], { HOME: work, SSL_CERT_FILE: trusted });
    started.push(alertmanager);
    await ready(alertmanager, 'Alertmanager', `http://${LOOPBACK}:${alertmanagerPort}/-/ready`);

    const prometheusPort = await freePort();
    const file = path.join(work, 'prometheus.yml');
    fs.writeFileSync(file, prometheusFile(at, served.port, alertmanagerPort));
    const prometheus = start(at.prometheus, [
      `--config.file=${file}`, `--storage.tsdb.path=${path.join(work, 'prometheus')}`,
      `--web.listen-address=${LOOPBACK}:${prometheusPort}`, '--log.format=json',
    ], { HOME: work });
    started.push(prometheus);
    await ready(prometheus, 'Prometheus', `http://${LOOPBACK}:${prometheusPort}/-/ready`);

    process.stdout.write(`${view.sessions.length} session(s) in the file; waiting for their e-mails\n`);
    await until(() => {
      for (const program of started) if (program.ended()) throw new Error(`a program ended: ${program.log.at(-1) || 'no line in its log'}`);
      return messagesOf(stand).length >= view.sessions.length;
    }, MAIL_TIMEOUT_MS, 'the e-mails of the sessions');
    await pause(QUIET_MS);

    const messages = messagesOf(stand);
    for (const message of messages) process.stdout.write(`received: ${message.subject}\n          ${message.text.slice(0, 600)}\n`);
    const faults = faultsOf(view.sessions, messages, at.absent);
    for (const fault of faults) process.stdout.write(`NOT SO: ${fault}\n`);
    process.stdout.write(faults.length === 0
      ? `OK: ${view.sessions.length} session(s), one e-mail each, and no other e-mail\n`
      : `FAIL: ${faults.length} thing(s) are not as they must be\n`);
    return faults.length === 0 ? 0 : 1;
  } finally {
    for (const program of started.reverse()) await stop(program);
    if (served) await served.close();
    if (stand) await stand.close();
    fs.rmSync(work, { recursive: true, force: true });
  }
}

if (require.main === module) {
  main().then((code) => { process.exit(code); }, (err) => {
    process.stderr.write(`session-mail.js: ${err.stack || err.message}\n`);
    process.exit(1);
  });
}

module.exports = { options, prometheusFile, headerOf, textOf, subjectOf, faultsOf };
