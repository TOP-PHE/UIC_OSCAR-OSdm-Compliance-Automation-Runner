// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * auditChain.js — how the lines of the audit trail are tied to one another
 * (#1669). Pure: it reads no database and keeps nothing.
 *
 * Each line of `auth_events` written from the day the trail starts gets an
 * entry in `audit_chain`:
 *
 *   seq           1, 2, 3… in the order the lines were written
 *   event_id      the line's id
 *   user_hash     the account the line names
 *   company_hash  the company the line names
 *   line_hash     what the line says, with the two values above
 *   chain_hash    this entry and the one before it
 *
 * and the one row of `audit_chain_head` says where the trail starts and where
 * it ends. Every value is an HMAC-SHA-256 with a key derived from the
 * server's ENCRYPTION_KEY, which is not in the database: whoever can write
 * the database alone cannot make an entry that fits a line added, changed or
 * put back, nor a record of the end that fits a trail cut short.
 *
 * What a line says is its id, e-mail, event, address, browser and time. Its
 * links to an account and to a company are held apart, because the server
 * cuts them itself when the account or the company is deleted
 * (utils/userDeletion.js, utils/companyPurge.js) and the line stays: a link
 * that is cut is accepted, a link that names another account or company is
 * not.
 *
 * placeOf() says where the next line goes, walk() and end() read a trail and
 * name every place it does not hold. The first one named is what a check
 * reports first.
 */

const crypto = require('node:crypto');

const PURPOSE = 'oscar-audit-trail/v1';

/** What the first entry of a trail, or of a trail started again, is tied to. */
const START = 'start';

/** The kinds of break a check names, in the words of its report. */
const KINDS = Object.freeze({
  record_missing: 'the record that says where the trail starts and ends is missing',
  record_changed: 'the record that says where the trail starts and ends was changed',
  end_removed: 'the last lines were removed',
  end_differs: 'the trail goes on after the end its record names',
  entry_missing: 'the tie of one or more lines is gone',
  entry_changed: 'the tie of a line was changed or moved',
  line_removed: 'a line was removed',
  line_changed: 'a line was changed',
  line_not_tied: 'a line was written without being tied to the others',
});

/** The key of the trail, from the server's ENCRYPTION_KEY (64 hex characters). */
function keyFrom(hex) {
  if (typeof hex !== 'string' || !/^[0-9a-fA-F]{64}$/.test(hex)) {
    throw new Error('ENCRYPTION_KEY must be exactly 64 hex characters (32 bytes).');
  }
  return crypto.createHmac('sha256', Buffer.from(hex, 'hex')).update(PURPOSE).digest();
}

// One value per purpose. The parts are written as JSON, so that two lists of
// parts never give the same text.
function tied(key, purpose, parts) {
  return crypto.createHmac('sha256', key).update(`${purpose}\n${JSON.stringify(parts)}`).digest('base64url');
}

const textOrNull = (value) => (value === undefined || value === null ? null : String(value));

/** The account (`kind` "user") or the company (`kind` "company") a line names. */
function linkHash(key, eventId, kind, value) {
  return tied(key, 'link', [Number(eventId), kind, textOrNull(value)]);
}

/** What `line` (a row of auth_events) says, with the two links it was written with. */
function lineHash(key, line, userHash, companyHash) {
  return tied(key, 'line', [
    Number(line.id), textOrNull(line.email), String(line.event_type),
    textOrNull(line.ip), textOrNull(line.user_agent), String(line.created_at),
    String(userHash), String(companyHash),
  ]);
}

/** An entry and the one before it. */
function chainHash(key, previous, seq, eventId, hash) {
  return tied(key, 'chain', [String(previous), Number(seq), Number(eventId), String(hash)]);
}

/** The record of where a trail starts and ends. */
function headMac(key, head) {
  return tied(key, 'head', [
    Number(head.base_event_id), Number(head.start_seq), String(head.started_at),
    Number(head.seq), String(head.chain_hash),
  ]);
}

/** True when `head` (the row of audit_chain_head) is as the server wrote it. */
function headHolds(key, head) {
  if (!head || typeof head.mac !== 'string') return false;
  const made = Buffer.from(headMac(key, head));
  const kept = Buffer.from(head.mac);
  return made.length === kept.length && crypto.timingSafeEqual(made, kept);
}

/**
 * The record of a trail that starts: after the line `baseEventId` and after
 * the entry `lastSeq`, neither of which it covers.
 */
function headAtStart(key, { baseEventId, lastSeq, startedAt }) {
  const head = {
    base_event_id: Number(baseEventId), start_seq: Number(lastSeq) + 1, started_at: String(startedAt),
    seq: Number(lastSeq), chain_hash: START,
  };
  return { ...head, mac: headMac(key, head) };
}

/** `head` once `entry` is the trail's last. */
function headAfter(key, head, entry) {
  const moved = {
    base_event_id: Number(head.base_event_id), start_seq: Number(head.start_seq), started_at: String(head.started_at),
    seq: entry.seq, chain_hash: entry.chain_hash,
  };
  return { ...moved, mac: headMac(key, moved) };
}

/**
 * Where the next line goes: its seq, what it is tied to, and whether the
 * record of the end moves with it.
 *   head  the row of audit_chain_head, or nothing
 *   last  the last entry there is ({ seq, chain_hash }), or nothing
 * The record moves only while the trail is whole at its end. On a trail that
 * is not, the line is tied after the last entry there is and the record is
 * left as it is: writing a line never mends a trail, and never fails for one
 * that is broken.
 */
function placeOf(key, head, last) {
  const lastSeq = last ? Number(last.seq) : 0;
  if (!headHolds(key, head)) {
    return { seq: lastSeq + 1, previous: last ? String(last.chain_hash) : START, moves: false };
  }
  const endSeq = Number(head.seq);
  const atStart = endSeq === Number(head.start_seq) - 1 && head.chain_hash === START;
  const whole = atStart
    ? lastSeq <= endSeq
    : lastSeq === endSeq && last.chain_hash === head.chain_hash;
  if (whole) return { seq: endSeq + 1, previous: String(head.chain_hash), moves: true };
  return { seq: Math.max(lastSeq, endSeq) + 1, previous: last ? String(last.chain_hash) : START, moves: false };
}

/** The entry that ties `line` at the place `placeOf()` gave. */
function entryFor(key, place, line) {
  const userHash = linkHash(key, line.id, 'user', line.user_id);
  const companyHash = linkHash(key, line.id, 'company', line.company_id);
  const hash = lineHash(key, line, userHash, companyHash);
  return {
    seq: place.seq, event_id: Number(line.id), user_hash: userHash, company_hash: companyHash,
    line_hash: hash, chain_hash: chainHash(key, place.previous, place.seq, line.id, hash),
  };
}

/** A check that has read nothing yet, of a trail whose first entry is `startSeq`. */
function begin(startSeq = 1) {
  return { entries: 0, lastSeq: Number(startSeq) - 1, lastHash: START, first: null, breaks: 0, kinds: {} };
}

function note(state, kind, at, count = 1) {
  state.kinds[kind] = (state.kinds[kind] || 0) + count;
  state.breaks += count;
  state.first ??= { kind, seq: at.seq ?? null, eventId: at.eventId ?? null, at: at.at ?? null };
}

// A link that was cut (the account or the company is deleted) is accepted;
// one that names something is the one the line was written with, or a change.
function linkHolds(key, eventId, kind, value, hash) {
  return value === null || value === undefined || linkHash(key, eventId, kind, value) === hash;
}

function lineHolds(key, row) {
  const line = { id: row.event_id, email: row.email, event_type: row.event_type, ip: row.ip, user_agent: row.user_agent, created_at: row.created_at };
  return lineHash(key, line, row.user_hash, row.company_hash) === row.line_hash
    && linkHolds(key, row.event_id, 'user', row.user_id, row.user_hash)
    && linkHolds(key, row.event_id, 'company', row.company_id, row.company_hash);
}

/**
 * Reads `rows`, in the order of their seq and following those already read:
 * each is an entry of audit_chain with the line it names (`line_id`, null
 * when the line is gone, and the line's own columns). Every break is counted
 * in `state`, and the first is kept.
 */
function walk(key, state, rows) {
  for (const row of rows) {
    const seq = Number(row.seq);
    const eventId = Number(row.event_id);
    const there = row.line_id !== null && row.line_id !== undefined;
    const at = { seq, eventId, at: there ? String(row.created_at) : null };
    if (seq !== state.lastSeq + 1) {
      note(state, 'entry_missing', { seq: state.lastSeq + 1 }, seq - state.lastSeq - 1);
    } else if (row.chain_hash !== chainHash(key, state.lastHash, seq, eventId, row.line_hash)) {
      note(state, 'entry_changed', at);
    }
    if (!there) note(state, 'line_removed', at);
    else if (!lineHolds(key, row)) note(state, 'line_changed', at);
    state.entries += 1;
    state.lastSeq = seq;
    state.lastHash = String(row.chain_hash);
  }
  return state;
}

/**
 * Ends a check once every entry is read.
 *   head     the row of audit_chain_head, which holds (headHolds)
 *   untied   { count, firstId, firstAt }: the lines the trail covers that
 *            have no entry
 *   seen     the highest seq this server wrote or read, or 0: the trail
 *            cannot end before it
 */
function end(key, state, { head, untied = null, seen = 0 }) {
  if (untied && untied.count > 0) {
    note(state, 'line_not_tied', { eventId: untied.firstId, at: untied.firstAt }, untied.count);
  }
  const endSeq = Number(head.seq);
  if (endSeq > state.lastSeq) {
    note(state, 'end_removed', { seq: state.lastSeq + 1 }, endSeq - state.lastSeq);
  } else if (endSeq < state.lastSeq || head.chain_hash !== state.lastHash) {
    note(state, 'end_differs', { seq: endSeq + 1 });
  }
  // A record of the end put back as it was earlier fits what is left of the
  // trail: only what this server remembers having written says lines went.
  const known = Math.max(endSeq, state.lastSeq);
  if (Number(seen) > known) note(state, 'end_removed', { seq: known + 1 }, Number(seen) - known);
  return state;
}

/** A check that could not read the trail: its record is missing or was changed. */
function withoutRecord(head) {
  const state = begin();
  note(state, head ? 'record_changed' : 'record_missing', {});
  return state;
}

module.exports = {
  PURPOSE, START, KINDS, keyFrom, linkHash, lineHash, chainHash, headMac, headHolds, headAtStart, headAfter,
  placeOf, entryFor, begin, walk, end, withoutRecord,
};
