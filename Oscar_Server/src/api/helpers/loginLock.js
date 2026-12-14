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
 *
 * Each count keeps, beside its quarter of an hour, the series of wrong
 * passwords typed a few at a time (maintainer 2026-12-10): `finishAttempt()`
 * says when its owner is to be told, and `tellOwnerOfSeries()` writes to them.
 * The row of a series its owner was told of is kept until a right password
 * or a reset ends the series (`L.expiresAt()`): the prune leaves it.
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

// The columns of a count, in the order of L.STATE_KEYS.
const COLUMNS = ['failures', 'failures_since', 'locked_until', 'lock_level', 'slow_failures', 'slow_last', 'slow_told_at'];
const READ_SQL = `SELECT ${COLUMNS.join(', ')} FROM login_lock WHERE email_hash = ?`;
const WRITE_SQL = `INSERT INTO login_lock (email_hash, ${COLUMNS.join(', ')}, expires_at)
  VALUES (?, ${COLUMNS.map(() => '?').join(', ')}, ?)
  ON CONFLICT(email_hash) DO UPDATE SET ${COLUMNS.map((column) => `${column} = excluded.${column}`).join(', ')},
    expires_at = excluded.expires_at`;

const addressStateOf = (key) => L.stateFromRow(get(READ_SQL, [key]), COLUMNS);

function saveAddressState(key, state) {
  run(WRITE_SQL, [key, ...L.valuesOf(state), L.expiresAt(state)]);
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
 * The attempt ended, its password right (`ok`) or not: answers
 * { lockedNow, toldNow }, the length of the lock this attempt started
 * (seconds, else 0), and whether it is the wrong password of a series typed
 * a few at a time that its owner is told of (once a series).
 */
function finishAttempt(normalizedEmail, ok, { browser = null, now = nowSeconds() } = {}) {
  const { lockedNow, toldNow, state } = L.finish(stateOf(normalizedEmail, browser), now, ok);
  save(normalizedEmail, browser, state);
  return { lockedNow, toldNow };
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

// What the pause covers, for the owner's e-mail. A pause follows ten wrong
// passwords in a quarter of an hour, or a series typed a few at a time that
// went on after its owner was told.
function pausedLine(browser, seconds, until) {
  const wait = `for ${L.durationText(seconds)}, until ${until} UTC`;
  if (browser) {
    return `Too many wrong passwords were typed for your account from a browser that had signed in to it before, so OSCAR refuses every password from that browser ${wait}.`;
  }
  return `Too many wrong passwords were typed for your account, so OSCAR refuses every password for it ${wait}. A browser that signed in to your account in the last ${KNOWN_DAYS} days is not paused: you can still sign in from it.`;
}

/** The server's address for a link in an e-mail of the pauses, without a final slash. */
function appUrl() {
  let url = process.env.APP_URL || 'http://localhost:3001';
  while (url.endsWith('/')) url = url.slice(0, -1);
  return url;
}

/**
 * The e-mail to the owner of an account whose sign-in was just paused, never
 * awaited: the answer does not wait for the mail. Once per pause, from
 * wherever the wrong password that starts it was typed (the sign-in, or a
 * setting that asks for the password); `browser` is the known browser it was
 * typed from, or null.
 */
function tellOwner(user, seconds, { browser = null } = {}) {
  const until = new Date(Date.now() + seconds * 1000).toISOString().replace('T', ' ').slice(0, 16);
  sendAccountNotice({
    to: user.email,
    subject: 'OSCAR — sign-in to your account is paused',
    heading: 'Sign-in to your account is paused',
    lines: [pausedLine(browser, seconds, until),
      'If it was you, wait, or reset your password from the sign-in page: a reset lifts the pause at once.',
      'If it was not you, someone may be trying to guess your password: reset it, and turn on two-factor authentication from your account page if it is not on yet.'],
    url: `${appUrl()}/forgot-password.html`,
  }).catch(err => log.warn({ err: err.message }, 'Sign-in lock notice not sent'));
}

// What a series typed a few at a time leads to, for the owner's e-mail.
function seriesLines(browser) {
  const after = L.durationText(L.SLOW_LOCK_AFTER_SECONDS);
  if (browser) {
    return [
      `${L.SLOW_FAILURES} wrong passwords have been typed for your account from a browser that had signed in to it before, a few at a time, with no right one between them.`,
      `Nothing is paused yet. A wrong password typed from that browser ${after} from now, or later, pauses the sign-in from it: 15 minutes at first, longer each time it goes on.`,
    ];
  }
  return [
    `${L.SLOW_FAILURES} wrong passwords have been typed for your account, a few at a time, with no right one between them.`,
    `Nothing is paused yet. A wrong password typed ${after} from now, or later, pauses the sign-in to your account: 15 minutes at first, longer each time it goes on. A browser that signed in to your account in the last ${KNOWN_DAYS} days is not paused by it.`,
  ];
}

/**
 * The e-mail to the owner of an account for which wrong passwords are typed
 * a few at a time (utils/loginLock.js: the 20th of a series), never awaited.
 * Once a series; `browser` is the known browser they were typed from, or null.
 */
function tellOwnerOfSeries(user, { browser = null } = {}) {
  sendAccountNotice({
    to: user.email,
    subject: 'OSCAR — wrong passwords for your account',
    heading: 'Wrong passwords were typed for your account',
    lines: [...seriesLines(browser),
      'If it was you, sign in with the right password from the same browser, or reset your password from the sign-in page: either ends the count at once. Time alone does not end it.',
      'If it was not you, someone may be trying to guess your password: reset it, and turn on two-factor authentication from your account page if it is not on yet.'],
    url: `${appUrl()}/forgot-password.html`,
  }).catch(err => log.warn({ err: err.message }, 'Notice of a series of wrong passwords not sent'));
}

/** For the tests: the next prune runs at once. */
function _resetPrune() { lastPrune = 0; }

module.exports = { keyOf, beginAttempt, finishAttempt, clearLock, lockedAnswer, tellOwner, tellOwnerOfSeries, appUrl, _resetPrune };
