// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * auditTrail.js — the server's audit trail (#1669).
 *
 * Every line of `auth_events` the server writes goes through write(): the
 * line is tied to the one before (utils/auditTrailStore.js), copied to the
 * server's log, which is kept outside the database, and the server remembers
 * where the trail ends.
 *
 * check() reads the whole trail and says whether it holds: when the server
 * starts, once a day, and when an administrator asks. A trail that does not
 * hold is an error line of the log, a metric, a line of the audit trail and
 * an e-mail to the administrators.
 *
 * Nothing here mends a trail. One that is broken stays reported as broken
 * until a command on the server starts it again (src/cli/audit-trail.js),
 * which the administrators are told too.
 */

const db = require('../db/db');
const C = require('./auditChain');
const Store = require('./auditTrailStore');
const { withoutRequest } = require('./requestOrigin');
const log = require('./logger').child({ module: 'audit-trail' });

const AT_START = withoutRequest("the server's start");
const BY_A_CHECK = withoutRequest('a check of the audit trail');

const DAY_MS = 24 * 60 * 60 * 1000;
/** A line that finds the trail not whole asks for a check, after this long. */
const SOON_MS = 1000;

// Through db each time, so that the statements are the server's own (timed,
// kept) and a test that watches db sees them.
const store = {
  get: (sql, params = []) => db.get(sql, params),
  all: (sql, params = []) => db.all(sql, params),
  run: (sql, params = []) => db.run(sql, params),
};

// What this process remembers. `seen` is the highest place it wrote or read:
// a trail that ends before it lost lines, whatever its record says.
const memory = { seen: 0, begun: false, startSeq: null, last: null, told: null, checking: null, soon: null };

let kept = null;   // { hex, key }: derived once per ENCRYPTION_KEY
function trailKey() {
  const hex = process.env.ENCRYPTION_KEY;
  if (kept?.hex !== hex) kept = { hex, key: C.keyFrom(hex) };
  return kept.key;
}

// A metric, a log line and an e-mail never stop the trail.
function quietly(fn) {
  try {
    return fn();
  } catch {
    return undefined;
  }
}

const metrics = () => require('./metrics');
const notices = () => require('../api/helpers/auditTrailNotices');
const nextTurn = () => new Promise((resolve) => { setImmediate(resolve); });

function rememberEnd(seq) {
  memory.seen = Math.max(memory.seen, Number(seq) || 0);
  quietly(() => metrics().auditTrailSeq.set(memory.seen));
}

function afterWrite(made) {
  // Inside a caller's transaction the line is not kept yet: its place is
  // remembered at the next line or check, never for a line that may be undone.
  if (!db.db.isTransaction) rememberEnd(made.seq);
  const { line } = made;
  quietly(() => log.info({
    audit: { seq: made.seq, line: line.id, at: line.created_at, event: line.event_type, email: line.email, ip: line.ip, tie: made.tie },
  }, 'audit line'));
  // A trail that starts under a running server, or a line that found its
  // end not whole: the check says what happened.
  if (memory.begun && (made.started || !made.whole) && memory.last?.state !== 'broken') checkSoon();
}

/**
 * Writes a line of the audit trail and ties it. Throws what the database
 * throws: for a caller whose own work must fail with the line.
 *   line  { userId, companyId, email, eventType, ip, userAgent }
 */
function writeOrThrow(line) {
  const made = Store.writeLine(store, trailKey(), line);
  quietly(() => afterWrite(made));
  return made;
}

/** Writes a line of the audit trail and ties it. Never throws: null when it could not. */
function write(line) {
  try {
    return writeOrThrow(line);
  } catch (err) {
    quietly(() => log.error({ err: err?.message }, 'audit line not written'));
    return null;
  }
}

/**
 * At the server's start, before it answers anything: finds the trail, or
 * starts it. A trail that starts is a line of its own and an e-mail to the
 * administrators, on a first start as on any other: on any other, it says
 * the record of the trail was taken out of the database.
 */
function begin() {
  try {
    const found = Store.ensureStarted(store, trailKey());
    memory.begun = true;
    memory.startSeq = found.startSeq;
    rememberEnd(found.endSeq);
    if (found.started) {
      write({ eventType: 'audit_trail_started', ip: AT_START.ip, userAgent: AT_START.userAgent });
      log.warn({ lines_before: found.linesBefore }, 'the audit trail starts here: the lines written before are not covered');
      quietly(() => notices().tellTrailStarted(found));
    }
    return found;
  } catch (err) {
    quietly(() => log.error({ err: err?.message }, 'the audit trail could not be started'));
    return null;
  }
}

function showInMetrics(report) {
  const m = metrics();
  for (const state of m.AUDIT_TRAIL_STATES) m.auditTrailState.set({ state }, state === report.state ? 1 : 0);
  if (report.state === 'not_checked') return;
  m.auditTrailBreaks.set(report.breaks);
  m.auditTrailChecked.set(Math.floor(Date.parse(report.checked_at) / 1000));
}

const markOf = (report) => `${report.breaks}:${report.first?.kind}:${report.first?.seq}:${report.first?.line}`;

function afterCheck(report) {
  rememberEnd(report.end_seq);
  memory.last = report;
  quietly(() => showInMetrics(report));
  const startedAgain = memory.startSeq !== null && report.start_seq !== null && report.start_seq !== memory.startSeq;
  if (report.start_seq !== null) memory.startSeq = report.start_seq;
  if (startedAgain) {
    quietly(() => log.warn({ since: report.since }, 'the audit trail was started again by a command on the server'));
    quietly(() => notices().tellTrailStartedAgain(report));
  }
  if (report.state !== 'broken') {
    memory.told = null;
    quietly(() => log.info({ state: report.state, lines: report.lines.tied, ms: report.duration_ms }, 'audit trail checked'));
    return;
  }
  quietly(() => log.error({ breaks: report.breaks, kinds: report.kinds, first: report.first }, 'the audit trail does not hold'));
  // Told once for what was found, not at each check that finds it again.
  const mark = markOf(report);
  if (memory.told === mark) return;
  memory.told = mark;
  write({ eventType: `audit_trail_broken:${report.first.kind}`, ip: BY_A_CHECK.ip, userAgent: BY_A_CHECK.userAgent });
  quietly(() => notices().tellTrailBroken(report));
}

async function runCheck() {
  let report;
  try {
    report = await Store.check(store, trailKey(), { seen: memory.seen, pause: nextTurn });
  } catch (err) {
    quietly(() => log.error({ err: err?.message }, 'the audit trail could not be checked'));
    report = { state: 'not_checked', checked_at: new Date().toISOString(), failed: true };
    memory.last = report;
    quietly(() => showInMetrics(report));
    return report;
  }
  afterCheck(report);
  return report;
}

/**
 * Reads the whole trail, a part at a time, and answers its report. A check
 * asked while one is being made gets that one's report.
 */
function check() {
  memory.checking ??= runCheck().finally(() => { memory.checking = null; });
  return memory.checking;
}

function checkSoon() {
  if (memory.soon) return;
  memory.soon = setTimeout(() => {
    memory.soon = null;
    check().catch(() => undefined);
  }, SOON_MS);
  memory.soon.unref();
}

/** The check when the server starts, then once a day. Answers how to stop them. */
function schedule({ firstAfterMs = 0, everyMs = DAY_MS } = {}) {
  const first = setTimeout(() => { check().catch(() => undefined); }, firstAfterMs);
  const daily = setInterval(() => { check().catch(() => undefined); }, everyMs);
  first.unref();
  daily.unref();
  return () => {
    clearTimeout(first);
    clearInterval(daily);
  };
}

/** The last check's report, or that none was made since the server started. */
function status() {
  return { ...(memory.last || { state: 'not_checked', checked_at: null }), checking: memory.checking !== null };
}

/** For tests: what the process remembers, forgotten. */
function _forget() {
  if (memory.soon) clearTimeout(memory.soon);
  Object.assign(memory, { seen: 0, begun: false, startSeq: null, last: null, told: null, checking: null, soon: null });
}

module.exports = { write, writeOrThrow, begin, check, schedule, status, _forget, _memory: memory, SOON_MS };
