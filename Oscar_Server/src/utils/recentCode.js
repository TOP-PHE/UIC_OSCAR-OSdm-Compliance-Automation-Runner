// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * recentCode.js — the code an account gave a moment ago (#1695). Pure but for
 * the clock and what it keeps.
 *
 * Before a sensitive action an administrator gives a code from the
 * authenticator app again. A code given is good for ten minutes, for the
 * session it was given in: this module keeps, per session, until when. A code
 * per action would not do: a code is taken once (#1414), so two actions in a
 * row would wait for the next code, up to thirty seconds.
 *
 * Kept in memory: one process serves OSCAR, and after a restart the next
 * sensitive action asks for a code, nothing more. The guard that reads it is
 * api/middleware/recentCode.js; the sign-in and POST /v1/me/mfa/code write it.
 */

const GOOD_FOR_SECONDS = 10 * 60;
// Sessions kept at most. An account gives a code a few times an hour; past
// this number the oldest goes, and its next sensitive action asks again.
const MAX_KEPT = 5000;
const MAX_ID_LENGTH = 200;

const kept = new Map();   // session id → { userId, until (ms) }

const isId = (value) => typeof value === 'string' && value.length > 0 && value.length <= MAX_ID_LENGTH;

function dropPast(nowMs) {
  for (const [sessionId, entry] of kept) {
    if (entry.until <= nowMs) kept.delete(sessionId);
  }
}

/**
 * A code was given in this session, by this account, now. Answers false, and
 * keeps nothing, for a session or an account that is not named.
 */
function note(sessionId, userId, nowMs = Date.now()) {
  if (!isId(sessionId) || !isId(userId)) return false;
  dropPast(nowMs);
  kept.delete(sessionId);   // noted again: it becomes the latest
  while (kept.size >= MAX_KEPT) kept.delete(kept.keys().next().value);
  kept.set(sessionId, { userId, until: nowMs + GOOD_FOR_SECONDS * 1000 });
  return true;
}

/**
 * The seconds for which the code given in this session by this account is
 * still good; 0 when none was given there, or when it is past.
 */
function secondsLeft(sessionId, userId, nowMs = Date.now()) {
  // Only what note() took is kept: a session that is not named is not found.
  const entry = kept.get(sessionId);
  if (!entry || entry.userId !== userId) return 0;
  if (entry.until <= nowMs) {
    kept.delete(sessionId);
    return 0;
  }
  return Math.ceil((entry.until - nowMs) / 1000);
}

/** True while a code given in this session by this account is still good. */
function isRecent(sessionId, userId, nowMs = Date.now()) {
  return secondsLeft(sessionId, userId, nowMs) > 0;
}

/** For tests: nothing kept. */
function _reset() {
  kept.clear();
}

/** For tests: the number of sessions kept. */
function _size() {
  return kept.size;
}

module.exports = { GOOD_FOR_SECONDS, MAX_KEPT, note, secondsLeft, isRecent, _reset, _size };
