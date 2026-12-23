// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * audit-trail.js — the audit trail from a command on the server (#1669):
 *
 *   node src/cli/audit-trail.js check
 *   node src/cli/audit-trail.js restart "<why, in a few words>"
 *
 * `check` reads the whole trail and says whether it holds, as the server
 * does. `restart` starts again a trail that does not hold: the lines written
 * before are no longer covered, and a line of the trail keeps the reason
 * typed. It is a command and no page on purpose: it takes access to the
 * server, where the key of the trail is, and a session does not give that.
 * The server tells its administrators at its next check.
 *
 * Run in the server's container. It opens the database alone and loads no
 * part of the server.
 */

const fs = require('node:fs');
const path = require('node:path');
const Store = require('../utils/auditTrailStore');
const { storeOf, keyOrNull, hasTrail } = require('../utils/auditTrailCommand');
const { withoutRequest } = require('../utils/requestOrigin');

const FROM_A_COMMAND = withoutRequest('a command on the server');

const USAGE = 'usage: node src/cli/audit-trail.js check\n       node src/cli/audit-trail.js restart "<why, in a few words>"';
const MAX_REASON = 200;
const MIN_REASON = 10;

/** The reason typed, as one line of plain text. */
function reasonOf(text) {
  let reason = '';
  for (const char of String(text || '')) {
    const code = char.codePointAt(0);
    reason += code < 32 || code === 127 ? ' ' : char;
  }
  return reason.split(' ').filter(Boolean).join(' ').slice(0, MAX_REASON);
}

const linesWord = (n) => (Number(n) === 1 ? '1 line' : `${Number(n)} lines`);

function where(first) {
  const parts = [];
  if (first.seq !== null) parts.push(`place ${first.seq} of the trail`);
  if (first.line !== null) parts.push(`line ${first.line} of the audit log`);
  if (first.at) parts.push(`written ${first.at} UTC`);
  return parts.length ? ` (${parts.join(', ')})` : '';
}

/** A check's report in words, one line an item. */
function wordsOf(report) {
  if (report.state === 'not_started') return ['The audit trail is not started: the server starts it at its next start.'];
  if (report.state === 'whole') {
    return [`The audit trail holds: ${linesWord(report.lines.tied)} tied since ${report.since} UTC; `
      + `${linesWord(report.lines.before)} written before are not covered. Read in ${report.duration_ms} ms.`];
  }
  const places = Number(report.breaks) === 1 ? '1 place' : `${report.breaks} places`;
  return [
    `The audit trail does NOT hold: ${places}.`,
    ...report.kinds.map((kind) => `  - ${kind.text}: ${kind.count}`),
    `First: ${report.first.text}${where(report.first)}.`,
  ];
}

async function restart(db, key, reason, log) {
  const store = storeOf(db);
  const before = await Store.check(store, key);
  for (const line of wordsOf(before)) log(line);
  if (before.state !== 'broken') {
    log('Nothing to start again: only a trail that does not hold is started again.');
    return 1;
  }
  const head = Store.startTrail(store, key);
  Store.writeLine(store, key, {
    eventType: `audit_trail_restarted:${reason}`, ip: FROM_A_COMMAND.ip, userAgent: FROM_A_COMMAND.userAgent,
  });
  log(`The audit trail is started again (${head.started_at} UTC). The lines written before are no longer covered.`);
  log("The server's administrators are told at its next check: within a day, or when one of them asks for a check.");
  return 0;
}

// What was asked: { command, reason }, or { tooShort } for a restart whose
// reason is too short, or nothing the command knows.
function askedOf(args) {
  const [command, ...rest] = args;
  if (command === 'check' && rest.length === 0) return { command };
  if (command !== 'restart' || rest.length !== 1) return {};
  const reason = reasonOf(rest[0]);
  return reason.length >= MIN_REASON ? { command, reason } : { tooShort: true };
}

async function onDatabase(file, asked, key, log) {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(file, asked.command === 'check' ? { readOnly: true, timeout: 30000 } : { timeout: 30000 });
  try {
    if (!hasTrail(db)) {
      log('This database has no audit trail yet: the server makes it at its first start with this version.');
      return 1;
    }
    if (asked.command === 'restart') return await restart(db, key, asked.reason, log);
    const report = await Store.check(storeOf(db), key);
    for (const line of wordsOf(report)) log(line);
    return report.state === 'broken' ? 1 : 0;
  } finally {
    db.close();
  }
}

async function main(args, { log = console.log, env = process.env, file = env.OSCAR_DB_PATH || path.resolve(__dirname, '../../data/oscar.db') } = {}) {
  const asked = askedOf(args);
  if (!asked.command) {
    log(USAGE);
    if (asked.tooShort) log(`The reason is kept in the audit trail: at least ${MIN_REASON} characters.`);
    return 2;
  }
  if (!fs.existsSync(file)) {
    log(`no database at ${file}`);
    return 1;
  }
  const key = keyOrNull(env);
  if (!key) {
    log("The server's ENCRYPTION_KEY is not in this command's environment: run it in the server's container.");
    return 2;
  }
  return onDatabase(file, asked, key, log);
}

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (err) => {
    console.error(err?.message || String(err));
    process.exitCode = 1;
  });
}

module.exports = { main, USAGE, reasonOf, wordsOf, MIN_REASON, MAX_REASON };
