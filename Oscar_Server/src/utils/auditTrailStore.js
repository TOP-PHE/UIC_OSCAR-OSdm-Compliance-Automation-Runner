// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * auditTrailStore.js — the audit trail in the database (#1669): the one place
 * that writes a line of `auth_events`, ties it to the one before
 * (utils/auditChain.js) and reads the trail back.
 *
 * The database is given as `store`, { get, all, run } taking (sql, params):
 * the server gives db/db.js, a command that opens the database alone
 * (src/cli) gives its own connection. It requires nothing else, so that such
 * a command loads no part of the server.
 *
 * A line and its tie are written together or not at all, in a savepoint: it
 * is a transaction of its own, or a part of the caller's when the caller is
 * in one.
 */

const C = require('./auditChain');

const LINE_COLUMNS = 'id, user_id, company_id, email, event_type, ip, user_agent, created_at';
const INSERT_LINE = `INSERT INTO auth_events (user_id, company_id, email, event_type, ip, user_agent, created_at)
  VALUES (?, ?, ?, ?, ?, ?, datetime('now')) RETURNING ${LINE_COLUMNS}`;
const HEAD = 'SELECT base_event_id, start_seq, started_at, seq, chain_hash, mac FROM audit_chain_head WHERE id = 1';
const LAST_ENTRY = 'SELECT seq, chain_hash FROM audit_chain ORDER BY seq DESC LIMIT 1';
const INSERT_ENTRY = 'INSERT INTO audit_chain (seq, event_id, user_hash, company_hash, line_hash, chain_hash) VALUES (?, ?, ?, ?, ?, ?)';
const PUT_HEAD = `INSERT INTO audit_chain_head (id, base_event_id, start_seq, started_at, seq, chain_hash, mac) VALUES (1, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(id) DO UPDATE SET base_event_id = excluded.base_event_id, start_seq = excluded.start_seq,
    started_at = excluded.started_at, seq = excluded.seq, chain_hash = excluded.chain_hash, mac = excluded.mac`;
const LINES_NOW = "SELECT COALESCE(MAX(id), 0) AS last, datetime('now') AS now FROM auth_events";
const LINES_BEFORE = 'SELECT COUNT(*) AS n FROM auth_events WHERE id <= ?';
// An entry with the line it names. The line's columns are null when it is gone.
const ENTRIES = `SELECT c.seq, c.event_id, c.user_hash, c.company_hash, c.line_hash, c.chain_hash,
    e.id AS line_id, e.user_id, e.company_id, e.email, e.event_type, e.ip, e.user_agent, e.created_at
  FROM audit_chain c LEFT JOIN auth_events e ON e.id = c.event_id
  WHERE c.seq > ? ORDER BY c.seq LIMIT ?`;
// The lines the trail covers that no entry of it names. An entry from before
// the trail started again is not read by a check, so it ties nothing here.
const UNTIED = `SELECT COUNT(*) AS n, MIN(e.id) AS first FROM auth_events e
  WHERE e.id > ? AND e.id <= ?
    AND NOT EXISTS (SELECT 1 FROM audit_chain c WHERE c.event_id = e.id AND c.seq >= ?)`;
const LINE_TIME = 'SELECT created_at FROM auth_events WHERE id = ?';

/** Entries read in one go by a check, and ids looked at for lines without a tie. */
const ENTRIES_A_SLICE = 500;
const IDS_A_SLICE = 5000;

const SAVEPOINT = 'audit_trail';

// `fn` whole or not at all.
function whole(store, fn) {
  store.run(`SAVEPOINT ${SAVEPOINT}`);
  let made;
  try {
    made = fn();
  } catch (err) {
    try {
      store.run(`ROLLBACK TO ${SAVEPOINT}`);
      store.run(`RELEASE ${SAVEPOINT}`);
    } catch { /* the first error is the one to tell */ }
    throw err;
  }
  store.run(`RELEASE ${SAVEPOINT}`);
  return made;
}

const headOf = (store) => store.get(HEAD) || null;
const lastEntryOf = (store) => store.get(LAST_ENTRY) || null;

function putHead(store, head) {
  store.run(PUT_HEAD, [head.base_event_id, head.start_seq, head.started_at, head.seq, head.chain_hash, head.mac]);
}

// Ties `line`, a row of auth_events just written. With neither record nor
// entry, the trail starts with this line.
function tie(store, key, line) {
  let head = headOf(store);
  const last = lastEntryOf(store);
  const started = !head && !last;
  if (started) {
    head = C.headAtStart(key, { baseEventId: Number(line.id) - 1, lastSeq: 0, startedAt: line.created_at });
    putHead(store, head);
  }
  const place = C.placeOf(key, head, last);
  const entry = C.entryFor(key, place, line);
  store.run(INSERT_ENTRY, [entry.seq, entry.event_id, entry.user_hash, entry.company_hash, entry.line_hash, entry.chain_hash]);
  if (place.moves) putHead(store, C.headAfter(key, head, entry));
  return { seq: entry.seq, tie: entry.chain_hash, whole: place.moves, started };
}

/**
 * Writes a line of the audit trail and ties it.
 *   line  { userId, companyId, email, eventType, ip, userAgent }
 * Answers { line, seq, tie, whole, started }: the row written, its place,
 * whether the trail was whole at its end, and whether it started with this
 * line.
 */
function writeLine(store, key, line) {
  return whole(store, () => {
    const written = store.get(INSERT_LINE, [
      line.userId ?? null, line.companyId ?? null, line.email ?? null, String(line.eventType),
      line.ip ?? null, line.userAgent ?? null,
    ]);
    return { line: written, ...tie(store, key, written) };
  });
}

/**
 * Starts the trail after every line and every entry there is: none of them
 * is covered from here on. It is how a trail begins on a server that has
 * lines from before, and how one that is broken is started again.
 */
function startTrail(store, key) {
  return whole(store, () => {
    const head = headOf(store);
    const last = lastEntryOf(store);
    const lastSeq = Math.max(last ? Number(last.seq) : 0, C.headHolds(key, head) ? Number(head.seq) : 0);
    const lines = store.get(LINES_NOW);
    const fresh = C.headAtStart(key, { baseEventId: Number(lines.last), lastSeq, startedAt: lines.now });
    putHead(store, fresh);
    return fresh;
  });
}

/**
 * What a server finds when it starts: a trail to go on with, or none, which
 * it starts. Answers { started, holds, startSeq, endSeq, since, linesBefore }.
 */
function ensureStarted(store, key) {
  let head = headOf(store);
  const last = lastEntryOf(store);
  const started = !head && !last;
  if (started) head = startTrail(store, key);
  const holds = C.headHolds(key, head);
  return {
    started,
    holds,
    startSeq: holds ? Number(head.start_seq) : null,
    endSeq: Math.max(last ? Number(last.seq) : 0, holds ? Number(head.seq) : 0),
    since: holds ? String(head.started_at) : null,
    linesBefore: holds ? Number(store.get(LINES_BEFORE, [head.base_event_id]).n) : null,
  };
}

const noPause = () => undefined;

function reportOf({ state, head = null, untied = 0, linesBefore = null, startedMs }) {
  const first = state?.first
    ? { kind: state.first.kind, text: C.KINDS[state.first.kind], seq: state.first.seq, line: state.first.eventId, at: state.first.at }
    : null;
  let result = 'not_started';
  if (state) result = state.breaks === 0 ? 'whole' : 'broken';
  return {
    state: result,
    checked_at: new Date().toISOString(),
    duration_ms: Date.now() - startedMs,
    since: head ? String(head.started_at) : null,
    start_seq: head ? Number(head.start_seq) : null,
    end_seq: state ? state.lastSeq : 0,
    lines: { tied: state ? state.entries : 0, before: linesBefore, not_tied: untied },
    breaks: state ? state.breaks : 0,
    kinds: Object.entries(state ? state.kinds : {}).map(([kind, count]) => ({ kind, count, text: C.KINDS[kind] })),
    first,
  };
}

// The lines the trail covers that have no entry, read by ranges of ids.
async function untiedLines(store, head, lastId, pause, idsASlice) {
  const untied = { count: 0, firstId: null, firstAt: null };
  for (let from = Number(head.base_event_id); from < lastId; from += idsASlice) {
    const found = store.get(UNTIED, [from, from + idsASlice, head.start_seq]);
    if (Number(found.n) > 0) {
      untied.count += Number(found.n);
      untied.firstId ??= Number(found.first);
    }
    await pause();
  }
  if (untied.firstId !== null) untied.firstAt = store.get(LINE_TIME, [untied.firstId])?.created_at ?? null;
  return untied;
}

// Reads every entry after the last one `state` read, a part at a time, and
// answers the record of the trail as it stands once the last is read.
// The turn is given back after a full part only. One that comes short reached
// the end: the next reading, made at once, finds nothing, and the record is
// read right after it, with no turn given in between. Pausing after every
// part would never end on a server that writes a line at each pause.
async function walkToTheEnd(store, key, state, { entriesASlice, pause }) {
  let after = state.lastSeq;
  for (;;) {
    const rows = store.all(ENTRIES, [after, entriesASlice]);
    if (rows.length === 0) return headOf(store);
    C.walk(key, state, rows);
    after = Number(rows.at(-1).seq);
    if (rows.length >= entriesASlice) await pause();
  }
}

/**
 * Reads the whole trail and says whether it holds.
 *   seen   the highest seq the caller remembers (0 when it remembers none)
 *   pause  awaited between two readings, so that a server gives the turn back
 * Lines may be written while it reads: the record of the end is read last,
 * in the same turn as the reading that found no entry left.
 */
async function check(store, key, { seen = 0, pause = noPause, entriesASlice = ENTRIES_A_SLICE, idsASlice = IDS_A_SLICE, again = true } = {}) {
  const startedMs = Date.now();
  const head = headOf(store);
  if (!head && !lastEntryOf(store)) return reportOf({ state: null, startedMs });
  if (!C.headHolds(key, head)) return reportOf({ state: C.withoutRecord(head), startedMs });

  const lastId = Number(store.get(LINES_NOW).last);
  const linesBefore = Number(store.get(LINES_BEFORE, [head.base_event_id]).n);
  const untied = await untiedLines(store, head, lastId, pause, idsASlice);

  const state = C.begin(head.start_seq);
  const end = await walkToTheEnd(store, key, state, { entriesASlice, pause });
  if (!C.headHolds(key, end)) return reportOf({ state: C.withoutRecord(end), startedMs });
  if (Number(end.start_seq) !== Number(head.start_seq)) {
    // Started again while it was read: what was read is of the trail before.
    if (again) return check(store, key, { seen, pause, entriesASlice, idsASlice, again: false });
    return reportOf({ state: C.withoutRecord(end), startedMs });
  }
  C.end(key, state, { head: end, untied, seen });
  return reportOf({ state, head: end, untied: untied.count, linesBefore, startedMs });
}

module.exports = {
  writeLine, startTrail, ensureStarted, check, headOf,
  INSERT_LINE, HEAD, ENTRIES_A_SLICE, IDS_A_SLICE,
};
