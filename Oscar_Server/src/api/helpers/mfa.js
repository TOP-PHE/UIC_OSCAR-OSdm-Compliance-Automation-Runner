// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * mfa.js — the second factor of an account (#1414).
 *
 * Maintainer's decisions (2026-11-23): required for administrators, offered
 * to every other account; a code of an authenticator app (utils/totp.js);
 * no recovery codes: another administrator resets it, and a command on the
 * server does it for the last one (src/cli/reset-mfa.js). Required for
 * certifiers too (2026-12-10): the two roles of the platform, which read or
 * manage more than one company.
 *
 * After a right password the sign-in answers a challenge instead of a
 * session when the account has a factor ('verify') or must set one up
 * ('setup'). The challenge is a short JWT signed with a key derived from the
 * session secret, under an audience of its own: it never passes for a
 * session, nor a session for it. A session that went through the factor
 * says so (`mfa: true`); sessionUser() refuses one that does not, for an
 * account whose factor is on.
 *
 * The secret is kept encrypted, never answered again after the set-up. A
 * code is accepted once (the last step is kept).
 *
 * Wrong codes are paused under the rules of the sign-in's pause (#1493,
 * maintainer 2026-11-30; utils/loginLock.js): ten wrong codes in fifteen
 * minutes pause the codes for fifteen minutes, doubled when pauses follow
 * each other within a day, a day at most, and the owner is told by e-mail.
 * The count is the account's, whatever address the codes come from; a
 * browser that has signed in to the account with a code before (#1487,
 * `browser.codeProved`) has a count of its own, so that codes typed
 * elsewhere do not keep its owner out. A password reset lifts nothing here:
 * only time, or a reset of the factor, does. The routes add a limit per
 * address.
 *
 * Wrong codes typed a few at a time make a series under those rules too
 * (maintainer 2026-12-10): the owner is told at the 20th, a wrong one 3
 * hours later pauses the codes, a right one ends the series.
 */

const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');
const { get, run, encrypt, decrypt } = require('../../db/db');
const { END_SESSIONS_SQL } = require('../middleware/auth');
const T = require('../../utils/totp');
const L = require('../../utils/loginLock');
const B = require('../../utils/browserCookie');
const KnownBrowsers = require('./knownBrowsers');
const { appUrl } = require('./loginLock');
const { qrDataUrl } = require('../../utils/qrCode');
const { REMOVE_FACTOR_SQL, REQUIRED_ROLES: REQUIRED_ROLE_LIST } = require('../../utils/mfaReset');
const { sendAccountNotice } = require('../../utils/mailer');
const log = require('../../utils/logger').child({ module: 'mfa' });

// One list for the server and the command (utils/mfaReset.js).
const REQUIRED_ROLES = new Set(REQUIRED_ROLE_LIST);
// The pause's numbers are the sign-in's (utils/loginLock.js).
const MAX_FAILURES = L.MAX_FAILURES;
const FAILURE_WINDOW_SECONDS = L.WINDOW_SECONDS;
const CHALLENGE_SECONDS = Object.freeze({ verify: 5 * 60, setup: 10 * 60 });
const CHALLENGE_AUDIENCE = 'oscar-mfa';
const MAX_CHALLENGE_LENGTH = 2048;

const USER_SQL = 'SELECT * FROM users WHERE id = ?';

/** True for a role that must have a second factor. */
function isRequired(role) {
  return REQUIRED_ROLES.has(role);
}

/** True when the account's second factor is on. */
function isOn(row) {
  return Boolean(row?.mfa_enabled_at && row.mfa_secret_enc);
}

/** What the sign-in asks after a right password: 'verify', 'setup' or null (a session). */
function stepAfterPassword(row, role) {
  if (isOn(row)) return 'verify';
  if (isRequired(role)) return 'setup';
  return null;
}

/** What a page shows of an account's factor. */
function stateOf(row, role) {
  return { enabled: isOn(row), required: isRequired(role), enabled_at: isOn(row) ? row.mfa_enabled_at : null };
}

// The challenge's key is made from the session secret, and there is no key
// without it: no challenge is signed or read then (utils/sessionSecret.js
// sets it at start).
function challengeKey() {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error('JWT_SECRET is not set');
  return crypto.createHmac('sha256', String(secret)).update('oscar-mfa-challenge-v1').digest();
}

/** A challenge for the next step of a sign-in: 'verify' or 'setup'. */
function signChallenge(userId, purpose) {
  return jwt.sign({ sub: userId, purpose, jti: crypto.randomUUID() }, challengeKey(),
    { algorithm: 'HS256', audience: CHALLENGE_AUDIENCE, expiresIn: CHALLENGE_SECONDS[purpose] });
}

/**
 * The account a challenge stands for, read now, or null: a challenge that is
 * malformed, expired, for another step, of an account gone or not active, or
 * signed before the account's sessions were ended.
 */
function readChallenge(token, purpose) {
  if (typeof token !== 'string' || token.length > MAX_CHALLENGE_LENGTH) return null;
  let payload;
  try {
    payload = jwt.verify(token, challengeKey(), { algorithms: ['HS256'], audience: CHALLENGE_AUDIENCE });
  } catch {
    return null;
  }
  if (payload.purpose !== purpose || typeof payload.sub !== 'string') return null;
  const row = get(USER_SQL, [payload.sub]);
  if (row?.status !== 'active') return null;
  const validAfter = Number(row.sessions_valid_after) || 0;
  const issuedAt = Number(payload.iat);
  // A challenge without a numeric iat is refused too, as sessionUser() does.
  if (validAfter && (!Number.isFinite(issuedAt) || issuedAt < validAfter)) return null;
  return row;
}

// ── The count of wrong codes (#1493) ─────────────────────────────────────────
// Kept in the shape utils/loginLock.js reads. A browser that has signed in to
// the account with a code has its own (api/helpers/knownBrowsers.js); every
// other request goes on the account's, in the users row.
const ownCount = (browser) => Boolean(browser?.codeProved);

// The account's own count, in the order of L.STATE_KEYS.
const ACCOUNT_COLUMNS = ['mfa_failures', 'mfa_failures_since', 'mfa_locked_until', 'mfa_lock_level', 'mfa_slow_failures', 'mfa_slow_last', 'mfa_slow_told_at'];
const ACCOUNT_ASSIGNMENTS = ACCOUNT_COLUMNS.map((column) => `${column} = ?`).join(', ');
const WRITE_ACCOUNT_SQL = `UPDATE users SET ${ACCOUNT_ASSIGNMENTS} WHERE id = ?`;

function codeStateOf(row, browser) {
  if (ownCount(browser)) return KnownBrowsers.codeStateOf(browser.id);
  return L.stateFromRow(row, ACCOUNT_COLUMNS);
}

function saveCodeState(row, browser, state) {
  if (ownCount(browser)) {
    KnownBrowsers.saveCodeState(browser.id, state);
    return;
  }
  const values = L.valuesOf(state);
  values[1] = values[1] || null;   // mfa_failures_since holds no 0 (migration 62)
  run(WRITE_ACCOUNT_SQL, [...values, row.id]);
}

/**
 * Checks a code against a secret kept in `column`: { ok: true, step } or
 * { ok: false, reason } with reason 'locked' (and retryAfter, seconds),
 * 'format', 'wrong' or 'replay'. A wrong or replayed code is counted; a code
 * that is not six digits is not. The wrong code that starts a pause (the
 * tenth of the window, or one of a series typed a few at a time that went on
 * after its owner was told) answers 'locked' with `lockedNow`, the pause's
 * length; the one its owner is told of answers `toldNow`. Nothing is awaited
 * between the read and the write: two requests never count from the same
 * state.
 */
function checkAgainst(row, column, code, nowMs, lastStep, browser) {
  const now = Math.floor(nowMs / 1000);
  const state = codeStateOf(row, browser);
  const wait = L.lockedFor(state, now);
  if (wait > 0) return { ok: false, reason: 'locked', retryAfter: wait };
  const secret = T.base32Decode(decrypt(row[column]) || '');
  const result = T.verifyCode(secret, code, nowMs, lastStep);
  if (result.ok) {
    // A right code clears the count and ends a series typed a few at a
    // time; a pause that ended, and its series of pauses, stay.
    saveCodeState(row, browser, L.finish(state, now, true).state);
    return result;
  }
  if (result.reason === 'format') return result;
  const counted = L.begin(state, now).state;
  const { lockedNow, toldNow, state: after } = L.finish(counted, now, false);
  saveCodeState(row, browser, after);
  if (lockedNow) return { ok: false, reason: 'locked', retryAfter: lockedNow, lockedNow };
  return toldNow ? { ...result, toldNow } : result;
}

/**
 * A code of the account's factor, at a sign-in or to turn the factor off.
 * `browser` is what KnownBrowsers.of() answered for the request, or null.
 */
function checkCode(userId, code, { browser = null, nowMs = Date.now() } = {}) {
  const row = get(USER_SQL, [userId]);   // read now: two requests never accept one code twice
  if (!isOn(row)) return { ok: false, reason: 'off' };
  const last = Number.isInteger(row.mfa_last_step) ? row.mfa_last_step : null;
  const result = checkAgainst(row, 'mfa_secret_enc', code, nowMs, last, browser);
  if (result.ok) run('UPDATE users SET mfa_last_step = ? WHERE id = ?', [result.step, userId]);
  return result;
}

/**
 * Starts setting up a factor: a new secret kept pending (encrypted) until a
 * first code proves the app holds it. Answers { secret, otpauth_uri, qr },
 * the QR code as an SVG data: URL; the only time the secret is answered.
 * The app's entry names this server (`issuerFor()`, #1418).
 */
function startSetup(row) {
  const secret = T.base32Encode(T.newSecret());
  run('UPDATE users SET mfa_pending_enc = ? WHERE id = ?', [encrypt(secret), row.id]);
  const uri = T.otpauthUri(secret, row.email, T.issuerFor(process.env.APP_URL));
  return { secret, otpauth_uri: uri, qr: qrDataUrl(uri) };
}

/**
 * Turns the factor on with a first code of the pending secret: { ok, step }
 * or { ok: false, reason } ('none' when nothing is being set up). Every
 * session of the account ends: the caller hands out the new one.
 */
function confirmSetup(userId, code, { browser = null, nowMs = Date.now() } = {}) {
  const row = get(USER_SQL, [userId]);
  if (!row?.mfa_pending_enc) return { ok: false, reason: 'none' };
  const result = checkAgainst(row, 'mfa_pending_enc', code, nowMs, null, browser);
  if (!result.ok) return result;
  run(`UPDATE users SET mfa_secret_enc = mfa_pending_enc, mfa_pending_enc = NULL,
         mfa_enabled_at = datetime('now'), mfa_last_step = ?,
         ${END_SESSIONS_SQL} WHERE id = ?`, [result.step, userId]);
  return result;
}

/**
 * Removes the factor (or the one being set up); every session of the account
 * ends, and every pause of its codes goes: the account's, and what its known
 * browsers kept of them (#1493).
 */
function removeFactor(userId) {
  const row = get('SELECT email FROM users WHERE id = ?', [userId]);
  run(REMOVE_FACTOR_SQL, [userId]);
  if (row?.email) KnownBrowsers.forgetCodes(row.email);
}

const KNOWN_DAYS = Math.round(B.MAX_AGE_SECONDS / 86_400);

// What the pause covers, for the owner's e-mail. A pause follows ten wrong
// codes in a quarter of an hour, or a series typed a few at a time that went
// on after its owner was told.
function pausedLine(browser, seconds, until) {
  const wait = `for ${L.durationText(seconds)}, until ${until} UTC`;
  if (ownCount(browser)) {
    return `Too many wrong two-factor codes were typed for your account, after its password, from a browser that had signed in to it before, so OSCAR refuses every code from that browser ${wait}.`;
  }
  return `Too many wrong two-factor codes were typed for your account, after its password, so OSCAR refuses every code for it ${wait}. A browser that signed in to your account with a code in the last ${KNOWN_DAYS} days is not paused: you can still sign in from it.`;
}

/**
 * The e-mail to the owner of an account whose codes were just paused (#1493),
 * never awaited: the answer does not wait for the mail. Once per pause;
 * `browser` is what KnownBrowsers.of() answered for the request, or null.
 */
function tellOwner(user, seconds, { browser = null } = {}) {
  const until = new Date(Date.now() + seconds * 1000).toISOString().replace('T', ' ').slice(0, 16);
  sendAccountNotice({
    to: user.email,
    subject: 'OSCAR — the two-factor codes of your account are paused',
    heading: 'The two-factor codes of your account are paused',
    lines: [pausedLine(browser, seconds, until),
      'If it was you, wait: the pause ends by itself. If your codes are refused although you type them as your app shows them, check that the clock of your phone is set automatically.',
      'If it was not you, someone knows your password: reset it from the sign-in page now. The pause of the codes stays until its end; a new password does not lift it.'],
    url: `${appUrl()}/forgot-password.html`,
  }).catch(err => log.warn({ err: err.message }, 'Code pause notice not sent'));
}

// What a series typed a few at a time leads to, for the owner's e-mail.
function seriesLines(browser) {
  const after = L.durationText(L.SLOW_LOCK_AFTER_SECONDS);
  if (ownCount(browser)) {
    return [
      `${L.SLOW_FAILURES} wrong two-factor codes have been typed for your account, after its password, from a browser that had signed in to it before, a few at a time, with no right one between them.`,
      `Nothing is paused yet. A wrong code typed from that browser ${after} from now, or later, pauses the codes from it: 15 minutes at first, longer each time it goes on.`,
    ];
  }
  return [
    `${L.SLOW_FAILURES} wrong two-factor codes have been typed for your account, after its password, a few at a time, with no right one between them.`,
    `Nothing is paused yet. A wrong code typed ${after} from now, or later, pauses the codes of your account: 15 minutes at first, longer each time it goes on. A browser that signed in to your account with a code in the last ${KNOWN_DAYS} days is not paused by it.`,
  ];
}

/**
 * The e-mail to the owner of an account for which wrong codes are typed a
 * few at a time (utils/loginLock.js: the 20th of a series), never awaited.
 * Once a series; `browser` is what KnownBrowsers.of() answered, or null.
 */
function tellOwnerOfSeries(user, { browser = null } = {}) {
  sendAccountNotice({
    to: user.email,
    subject: 'OSCAR — wrong two-factor codes for your account',
    heading: 'Wrong two-factor codes were typed for your account',
    lines: [...seriesLines(browser),
      'If it was you, check that the clock of your phone is set automatically: a right code typed from the same browser ends the count. Time alone does not end it.',
      'If it was not you, someone knows your password: reset it from the sign-in page now. The count of the codes stays; a new password does not end it.'],
    url: `${appUrl()}/forgot-password.html`,
  }).catch(err => log.warn({ err: err.message }, 'Notice of a series of wrong codes not sent'));
}

/**
 * What a refused code makes known, the same wherever it was typed: the pause
 * it started, or the series typed a few at a time it belongs to. `log(event)`
 * writes the authentication log's line; the owner gets the e-mail.
 */
function tellOf(result, user, { browser = null, log: logEvent }) {
  if (result.lockedNow) {
    logEvent(`mfa_locked:${result.lockedNow}s`);
    tellOwner(user, result.lockedNow, { browser });
  }
  if (result.toldNow) {
    logEvent('mfa_wrong_series');
    tellOwnerOfSeries(user, { browser });
  }
}

/** The refusal of a code, as a route answers it: [status, detail, headers]. */
function refusalOf(result) {
  if (result.reason === 'locked') {
    return [429, `Too many wrong codes. Codes are paused for ${L.durationText(result.retryAfter)}.`,
      { 'Retry-After': String(Math.max(1, Math.ceil(result.retryAfter))) }];
  }
  if (result.reason === 'format') return [400, 'The code is the six digits your authenticator app shows.', {}];
  if (result.reason === 'none') return [409, 'Nothing is being set up: start again.', {}];
  return [403, 'That code is not right. Type the code your authenticator app shows now.', {}];
}

module.exports = {
  isRequired, isOn, stepAfterPassword, stateOf, signChallenge, readChallenge,
  checkCode, startSetup, confirmSetup, removeFactor, refusalOf, tellOf, tellOwner, tellOwnerOfSeries,
  MAX_FAILURES, FAILURE_WINDOW_SECONDS, CHALLENGE_SECONDS, REQUIRED_ROLES,
};
