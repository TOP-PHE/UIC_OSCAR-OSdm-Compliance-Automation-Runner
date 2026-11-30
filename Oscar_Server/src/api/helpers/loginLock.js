// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * The sign-in's lock per e-mail address (#1421). The rules are
 * utils/loginLock.js. Each function reads and writes in one go, with no
 * `await` between: two attempts never count from the same state.
 *
 * An address has one count for every browser that is not known for its
 * account, kept in `login_lock` by the SHA-256 of the address (an address
 * without an account is counted too, and the table holds no address), and
 * one count for each browser that is known for it (#1487), kept with that
 * browser by api/helpers/knownBrowsers.js. An attempt goes on the count of
 * the browser it comes from (`browser`, what KnownBrowsers.of() answered, or
 * null); a pause of one count pauses no other.
 */

const { get, run } = require('../../db/db');
const L = require('../../utils/loginLock');
const B = require('../../utils/browserCookie');
const KnownBrowsers = require('./knownBrowsers');
const { sendAccountNotice } = require('../../utils/mailer');
const log = require('../../utils/logger').child({ module: 'login-lock' });

const PRUNE_EVERY_SECONDS = 60;
let lastPrune = 0;

const nowSeconds = () => Math.floor(Date.now() / 1000);
const { keyOf } = L;

function addressStateOf(key) {
  const row = get('SELECT failures, failures_since, locked_until, lock_level FROM login_lock WHERE email_hash = ?', [key]);
  if (!row) return L.emptyState();
  return {
    failures: Number(row.failures) || 0,
    failuresSince: Number(row.failures_since) || 0,
    lockedUntil: Number(row.locked_until) || 0,
    lockLevel: Number(row.lock_level) || 0,
  };
}

function saveAddressState(key, state) {
  run(`INSERT INTO login_lock (email_hash, failures, failures_since, locked_until, lock_level, expires_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(email_hash) DO UPDATE SET failures = excluded.failures,
         failures_since = excluded.failures_since, locked_until = excluded.locked_until,
         lock_level = excluded.lock_level, expires_at = excluded.expires_at`,
  [key, state.failures, state.failuresSince, state.lockedUntil, state.lockLevel, L.expiresAt(state)]);
}

// The count an attempt goes on: the known browser's own, else the address's.
const stateOf = (normalizedEmail, browser) => (
  browser ? KnownBrowsers.lockStateOf(browser.id) : addressStateOf(keyOf(normalizedEmail)));

function save(normalizedEmail, browser, state) {
  if (browser) KnownBrowsers.saveLockState(browser.id, state);
  else saveAddressState(keyOf(normalizedEmail), state);
}

/** Removes the states that no longer matter, at most once a minute. */
function pruneIfDue(now) {
  if (now - lastPrune < PRUNE_EVERY_SECONDS) return;
  lastPrune = now;
  run('DELETE FROM login_lock WHERE expires_at < ?', [now]);
  KnownBrowsers.prune(now);
}

/**
 * An attempt of the sign-in starts for `normalizedEmail` from `browser`:
 * answers the seconds to wait when its count is locked (nothing is counted
 * then), else 0, and the attempt is counted until `finishAttempt()` says how
 * it went.
 */
function beginAttempt(normalizedEmail, { browser = null, now = nowSeconds() } = {}) {
  pruneIfDue(now);
  const { refused, state } = L.begin(stateOf(normalizedEmail, browser), now);
  if (!refused) save(normalizedEmail, browser, state);
  return refused;
}

/**
 * The attempt ended, its password right (`ok`) or not: answers the length of
 * the lock this attempt started (seconds), else 0.
 */
function finishAttempt(normalizedEmail, ok, { browser = null, now = nowSeconds() } = {}) {
  const { lockedNow, state } = L.finish(stateOf(normalizedEmail, browser), now, ok);
  save(normalizedEmail, browser, state);
  return lockedNow;
}

/**
 * A password reset was carried through: the address's lock and series go.
 * Its known browsers are the caller's to forget (KnownBrowsers.forget()).
 */
function clearLock(normalizedEmail) {
  run('DELETE FROM login_lock WHERE email_hash = ?', [keyOf(normalizedEmail)]);
}

/** The 429 answer of a locked count: the same for every address and browser. */
function lockedAnswer(res, seconds) {
  res.set('Retry-After', String(Math.max(1, Math.ceil(seconds))));
  return res.status(429).json({
    status: 429,
    title: 'Too Many Requests',
    detail: `Too many wrong passwords for this address. Sign-in is paused for ${L.durationText(seconds)}; a password reset lifts the pause.`,
  });
}

const KNOWN_DAYS = Math.round(B.MAX_AGE_SECONDS / 86_400);

// What the pause covers, for the owner's e-mail.
function pausedLine(browser, seconds, until) {
  const wait = `for ${L.durationText(seconds)}, until ${until} UTC`;
  if (browser) {
    return `Several wrong passwords were typed for your account in a short time, from a browser that had signed in to it before, so OSCAR refuses every password from that browser ${wait}.`;
  }
  return `Several wrong passwords were typed for your account in a short time, so OSCAR refuses every password for it ${wait}. A browser that signed in to your account in the last ${KNOWN_DAYS} days is not paused: you can still sign in from it.`;
}

/**
 * The e-mail to the owner of an account whose sign-in was just paused, never
 * awaited: the answer does not wait for the mail. Once per pause, from
 * wherever the tenth wrong password was typed (the sign-in, or a setting
 * that asks for the password); `browser` is the known browser it was typed
 * from, or null.
 */
function tellOwner(user, seconds, { browser = null } = {}) {
  let appUrl = process.env.APP_URL || 'http://localhost:3001';
  while (appUrl.endsWith('/')) appUrl = appUrl.slice(0, -1);
  const until = new Date(Date.now() + seconds * 1000).toISOString().replace('T', ' ').slice(0, 16);
  sendAccountNotice({
    to: user.email,
    subject: 'OSCAR — sign-in to your account is paused',
    heading: 'Sign-in to your account is paused',
    lines: [pausedLine(browser, seconds, until),
      'If it was you, wait, or reset your password from the sign-in page: a reset lifts the pause at once.',
      'If it was not you, someone may be trying to guess your password: reset it, and turn on two-factor authentication from your account page if it is not on yet.'],
    url: `${appUrl}/forgot-password.html`,
  }).catch(err => log.warn({ err: err.message }, 'Sign-in lock notice not sent'));
}

/** For the tests: the next prune runs at once. */
function _resetPrune() { lastPrune = 0; }

module.exports = { keyOf, beginAttempt, finishAttempt, clearLock, lockedAnswer, tellOwner, _resetPrune };
