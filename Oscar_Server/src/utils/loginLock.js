// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * loginLock.js — the rules of the sign-in's lock per e-mail address (#1421),
 * pure: every function takes the address's state and the time (seconds) and
 * answers a new state; api/helpers/loginLock.js reads and writes it.
 *
 * Maintainer's rules (2026-11-24):
 * - 10 wrong passwords within 15 minutes lock the address;
 * - the lock lasts 15 minutes and doubles when locks follow each other
 *   within 24 hours (15, 30, 60 minutes… up to 24 hours);
 * - while it lasts, every password is refused, the right one too;
 * - an address without an account is counted the same way, so the answers
 *   never tell which addresses have one;
 * - a password reset carried through lifts it (the helper deletes the state).
 *
 * Wrong passwords typed a few at a time are counted too (maintainer
 * 2026-12-10: an e-mail to the owner first, then a lock if it goes on for a
 * few hours). They make a series, which a right password ends:
 * - the 20th wrong password of a series tells the owner (`toldNow`), once;
 * - a wrong password 3 hours or more after that locks the address, under
 *   the lock's own rules above (15 minutes, doubled…), and so does each
 *   wrong password that follows a lock of the series: one guess a lock.
 * A series its owner was not told of ends by itself after 30 days without a
 * wrong one, counted from the end of its last lock. Once its owner was told
 * it does not end by time: a right password ends it, or what ends the count
 * (a password reset; for the codes, the factor removed).
 *
 * An attempt is counted as wrong when it starts (`begin`) and taken back when
 * its password proves right (`finish`): attempts sent together cannot pass
 * the limit while their passwords are being checked.
 *
 * Since #1487 an address has several such states, each under these rules:
 * one for every browser that is not known for the account, and one for each
 * browser that is (api/helpers/knownBrowsers.js). A state never reads another.
 */

const crypto = require('node:crypto');

/** The key of an address: the SHA-256 of the address as the sign-in reads it (lower case). */
function keyOf(normalizedEmail) {
  return crypto.createHash('sha256').update(String(normalizedEmail)).digest('hex');
}

const MAX_FAILURES = 10;
const WINDOW_SECONDS = 15 * 60;
const FIRST_LOCK_SECONDS = 15 * 60;
const MAX_LOCK_SECONDS = 24 * 60 * 60;
const SERIES_SECONDS = 24 * 60 * 60;   // a lock this soon after the last one ended doubles
// Wrong passwords a few at a time (the slow series).
const SLOW_FAILURES = 20;                      // the owner is told at this one
const SLOW_LOCK_AFTER_SECONDS = 3 * 60 * 60;   // still going this long after: locked
const SLOW_IDLE_SECONDS = 30 * 24 * 60 * 60;   // without a wrong one this long, a series its owner was not told of ends
// When a state whose series was told to its owner stops mattering: never by time.
const NO_EXPIRY = Number.MAX_SAFE_INTEGER;

/** The state of an address never seen, or whose state has expired. */
function emptyState() {
  return { failures: 0, failuresSince: 0, lockedUntil: 0, lockLevel: 0, slowFailures: 0, slowLast: 0, slowToldAt: 0 };
}

const NO_SERIES = Object.freeze({ slowFailures: 0, slowLast: 0, slowToldAt: 0 });

/** The members of a state, in the order every store names its columns. */
const STATE_KEYS = Object.freeze(Object.keys(emptyState()));

/** The state kept in `row`, whose columns are named in that order; an empty one without a row. */
function stateFromRow(row, columns) {
  if (!row) return emptyState();
  return Object.fromEntries(STATE_KEYS.map((key, i) => [key, Number(row[columns[i]]) || 0]));
}

/** A state's values in that order, for a statement that writes them. */
function valuesOf(state) {
  return STATE_KEYS.map((key) => Number(state[key]) || 0);
}

/**
 * The slow series of a state: as kept while it is going, else none. One its
 * owner was told of goes on whatever the time since its last wrong password.
 */
function seriesOf(state, now) {
  const last = Math.max(Number(state.slowLast) || 0, Number(state.lockedUntil) || 0);
  const told = (Number(state.slowToldAt) || 0) > 0;
  const going = (Number(state.slowLast) || 0) > 0 && (told || now - last < SLOW_IDLE_SECONDS);
  if (!going) return NO_SERIES;
  return { slowFailures: Number(state.slowFailures) || 0, slowLast: state.slowLast, slowToldAt: Number(state.slowToldAt) || 0 };
}

/** How long the `level`-th lock of a series lasts: 15 minutes, doubled each time, 24 hours at most. */
function lockSecondsFor(level) {
  const doublings = Math.min(Math.max(level, 1) - 1, 16);
  return Math.min(FIRST_LOCK_SECONDS * 2 ** doublings, MAX_LOCK_SECONDS);
}

/** Seconds left of the lock, 0 when there is none. */
function lockedFor(state, now) {
  return state.lockedUntil > now ? state.lockedUntil - now : 0;
}

function windowOpen(state, now) {
  return state.failuresSince > 0 && now - state.failuresSince < WINDOW_SECONDS;
}

/**
 * An attempt starts: { refused: seconds, state } — refused is the wait when
 * the address is locked (or its attempts of the window are all in flight),
 * else 0 and the attempt is counted.
 */
function begin(state, now) {
  const wait = lockedFor(state, now);
  if (wait) return { refused: wait, state };
  const failures = windowOpen(state, now) ? state.failures : 0;
  const since = failures ? state.failuresSince : now;
  if (failures >= MAX_FAILURES) {
    return { refused: Math.max(1, since + WINDOW_SECONDS - now), state };
  }
  const series = seriesOf(state, now);
  return {
    refused: 0,
    state: {
      ...state, failures: failures + 1, failuresSince: since,
      slowFailures: series.slowFailures + 1, slowLast: now, slowToldAt: series.slowToldAt,
    },
  };
}

/**
 * An attempt ends: { lockedNow: seconds, toldNow, state }. A right password
 * clears the count and ends the slow series (the lock, and the series of
 * locks it belongs to, stay). A wrong one stays counted. The tenth of the
 * window locks the address, and so does a wrong one of a slow series the
 * owner was told of 3 hours ago or more: lockedNow is then the lock's
 * length. The 20th wrong one of a slow series answers toldNow, once.
 */
function finish(state, now, ok) {
  if (ok) return { lockedNow: 0, toldNow: false, state: { ...state, failures: 0, failuresSince: 0, ...NO_SERIES } };
  if (lockedFor(state, now)) return { lockedNow: 0, toldNow: false, state };
  const told = Number(state.slowToldAt) || 0;
  const slowDue = told > 0 && now - told >= SLOW_LOCK_AFTER_SECONDS;
  if (state.failures >= MAX_FAILURES || slowDue) return locked(state, now);
  if (!told && (Number(state.slowFailures) || 0) >= SLOW_FAILURES) {
    return { lockedNow: 0, toldNow: true, state: { ...state, slowToldAt: now } };
  }
  return { lockedNow: 0, toldNow: false, state };
}

// The lock a wrong password starts now; the slow series is kept through it.
function locked(state, now) {
  const inSeries = state.lockedUntil > 0 && now - state.lockedUntil < SERIES_SECONDS;
  const level = inSeries ? state.lockLevel + 1 : 1;
  const seconds = lockSecondsFor(level);
  return {
    lockedNow: seconds,
    toldNow: false,
    state: {
      failures: 0, failuresSince: 0, lockedUntil: now + seconds, lockLevel: level,
      slowFailures: Number(state.slowFailures) || 0, slowLast: Number(state.slowLast) || 0, slowToldAt: Number(state.slowToldAt) || 0,
    },
  };
}

/**
 * When the state stops mattering: its window has passed and so has any
 * series it could start. Never, by time, while it keeps a series its owner
 * was told of.
 */
function expiresAt(state) {
  if (state.slowLast && state.slowToldAt) return NO_EXPIRY;
  const windowEnd = state.failuresSince ? state.failuresSince + WINDOW_SECONDS : 0;
  const seriesEnd = state.lockedUntil ? state.lockedUntil + SERIES_SECONDS : 0;
  const slowEnd = state.slowLast ? Math.max(state.slowLast, state.lockedUntil || 0) + SLOW_IDLE_SECONDS : 0;
  return Math.max(windowEnd, seriesEnd, slowEnd);
}

/** A wait in words for an answer or an e-mail: "15 minutes", "1 minute", "4 hours". */
function durationText(seconds) {
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  if (minutes < 120) return minutes === 1 ? '1 minute' : `${minutes} minutes`;
  const hours = Math.ceil(minutes / 60);
  return `${hours} hours`;
}

module.exports = {
  keyOf, emptyState, lockSecondsFor, lockedFor, begin, finish, expiresAt, durationText,
  STATE_KEYS, stateFromRow, valuesOf,
  MAX_FAILURES, WINDOW_SECONDS, FIRST_LOCK_SECONDS, MAX_LOCK_SECONDS, SERIES_SECONDS,
  SLOW_FAILURES, SLOW_LOCK_AFTER_SECONDS, SLOW_IDLE_SECONDS, NO_EXPIRY,
};
