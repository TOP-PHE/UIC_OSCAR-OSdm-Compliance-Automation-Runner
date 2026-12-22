// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * The browsers that have signed in to an account (#1487), kept in
 * `known_browser`: the SHA-256 of the token the browser's cookie holds, the
 * SHA-256 of the account's address (as `login_lock` keeps it), and the
 * browser's own counts for that account: of wrong passwords (#1421) and of
 * wrong two-factor codes (#1493), each with its series typed a few at a
 * time. The cookie is utils/browserCookie.js.
 *
 * A browser is known for an account from a completed sign-in (handing out a
 * session, api/helpers/sessions.js) or from a password reset it carried
 * through, for 90 days after its last sign-in. A password reset forgets the
 * account's other browsers.
 *
 * Its count of wrong codes is its own only once it has signed in with a code
 * (`codeProved`): a browser known by a password alone, or by a reset, goes
 * on the account's count of codes.
 *
 * Nothing here gives access. A request is looked up the same way whether its
 * address has an account or not.
 */

const { get, all, run } = require('../../db/db');
const { parseCookies } = require('../middleware/auth');
const { keyOf, stateFromRow, valuesOf } = require('../../utils/loginLock');
const { FORGET_BROWSER_CODES_SQL } = require('../../utils/mfaReset');
const B = require('../../utils/browserCookie');
const log = require('../../utils/logger').child({ module: 'known-browsers' });

const nowSeconds = () => Math.floor(Date.now() / 1000);

// One statement whatever the number of tokens: five places, the rest empty.
const FIVE = '(?, ?, ?, ?, ?)';
const five = (values) => [...values, '', '', '', '', ''].slice(0, B.MAX_TOKENS);

/** The tokens of the request's cookie, at most five. */
const tokensOf = (req) => B.tokensOf(parseCookies(req?.headers?.cookie)).slice(0, B.MAX_TOKENS);

/**
 * The browser of `req` as `normalizedEmail`'s account knows it:
 * { id, codeProved }, or null when it is not known for that address.
 */
function of(req, normalizedEmail, now = nowSeconds()) {
  const kept = tokensOf(req).map(B.keptOf);
  if (!kept.length) return null;
  const row = get(`SELECT token_hash, code_proved_at FROM known_browser
                   WHERE email_hash = ? AND expires_at >= ? AND token_hash IN ${FIVE}
                   ORDER BY last_used_at DESC LIMIT 1`,
  [keyOf(normalizedEmail), now, ...five(kept)]);
  return row ? { id: row.token_hash, codeProved: Number(row.code_proved_at) > 0 } : null;
}

// An account keeps its twenty best browsers: the one just added, then those
// that came back with their cookie (a script that signs in and keeps no
// cookie never does), the latest used first.
function trim(emailKey, justAdded) {
  run(`DELETE FROM known_browser
       WHERE email_hash = ? AND token_hash <> ? AND token_hash NOT IN (
         SELECT token_hash FROM known_browser
         WHERE email_hash = ? AND token_hash <> ?
         ORDER BY (last_used_at > created_at) DESC, last_used_at DESC, rowid DESC
         LIMIT ?)`,
  [emailKey, justAdded, emailKey, justAdded, B.MAX_PER_ACCOUNT - 1]);
}

function rememberNow(req, res, normalizedEmail, now, codeProved) {
  const emailKey = keyOf(normalizedEmail);
  const tokens = tokensOf(req);
  const rows = tokens.length
    ? all(`SELECT token_hash, email_hash FROM known_browser WHERE expires_at >= ? AND token_hash IN ${FIVE}`,
      [now, ...five(tokens.map(B.keptOf))])
    : [];
  const accountOf = new Map(rows.map((row) => [row.token_hash, row.email_hash]));
  const expires = now + B.MAX_AGE_SECONDS;

  let mine = tokens.find((token) => accountOf.get(B.keptOf(token)) === emailKey);
  // #1668: whether the account had seen this browser before this sign-in.
  const isNew = !mine;
  if (mine) {
    run('UPDATE known_browser SET last_used_at = ?, expires_at = ? WHERE token_hash = ?', [now, expires, B.keptOf(mine)]);
  } else {
    mine = B.newToken();
    run(`INSERT INTO known_browser (token_hash, email_hash, created_at, last_used_at, expires_at)
         VALUES (?, ?, ?, ?, ?)`, [B.keptOf(mine), emailKey, now, now, expires]);
    trim(emailKey, B.keptOf(mine));
  }
  // #1493: it signed in with a code of the account's factor.
  if (codeProved) run('UPDATE known_browser SET code_proved_at = ? WHERE token_hash = ?', [now, B.keptOf(mine)]);
  // The other accounts this browser is known for stay in the cookie; a token
  // the table no longer holds leaves it.
  const others = tokens.filter((token) => token !== mine && accountOf.has(B.keptOf(token)));
  res.cookie(B.cookieName(), B.valueOf([mine, ...others]), { ...B.cookieOptions(), maxAge: B.MAX_AGE_SECONDS * 1000 });
  return { isNew };
}

/**
 * The browser of `req` is known for `normalizedEmail` from now: its token is
 * kept, or kept 90 days more, and the cookie is set on `res`. `codeProved`
 * says the sign-in went through a two-factor code. Never throws: the sign-in
 * it follows has succeeded whatever happens here.
 *
 * Answers { isNew }: true when the account had not seen this browser before
 * (#1668), and null when the browser could not be kept, so that nothing is
 * said of a browser nothing is known of.
 */
function remember(req, res, normalizedEmail, now = nowSeconds(), { codeProved = false } = {}) {
  try {
    return rememberNow(req, res, String(normalizedEmail).toLowerCase(), now, codeProved);
  } catch (err) {
    log.warn({ err: err?.message }, 'The browser of a sign-in was not kept as known');
    return null;
  }
}

// A browser's two counts, each in the columns utils/loginLock.js names
// (L.STATE_KEYS, in that order): of wrong passwords, and of wrong codes.
const PASSWORD_COLUMNS = ['failures', 'failures_since', 'locked_until', 'lock_level', 'slow_failures', 'slow_last', 'slow_told_at'];
const CODE_COLUMNS = PASSWORD_COLUMNS.map((column) => `code_${column}`);
const readSql = (columns) => `SELECT ${columns.join(', ')} FROM known_browser WHERE token_hash = ?`;
const assignments = (columns) => columns.map((column) => `${column} = ?`).join(', ');
const writeSql = (columns) => `UPDATE known_browser SET ${assignments(columns)} WHERE token_hash = ?`;
const emptiedSql = (columns) => columns.map((column) => `${column} = 0`).join(', ');
const READ_PASSWORDS_SQL = readSql(PASSWORD_COLUMNS);
const WRITE_PASSWORDS_SQL = writeSql(PASSWORD_COLUMNS);
const READ_CODES_SQL = readSql(CODE_COLUMNS);
const WRITE_CODES_SQL = writeSql(CODE_COLUMNS);
const EMPTY_PASSWORDS_SQL = `UPDATE known_browser SET ${emptiedSql(PASSWORD_COLUMNS)} WHERE token_hash = ?`;

/**
 * The account's browsers are forgotten (a password reset): each is unknown
 * again. `except` (what of() answered for the browser that carries the reset
 * through, or null) is kept, its count of wrong passwords emptied: what it
 * keeps of the codes stays, since a password reset does not lift their pause.
 */
function forget(normalizedEmail, { except = null } = {}) {
  const emailKey = keyOf(String(normalizedEmail).toLowerCase());
  if (!except) {
    run('DELETE FROM known_browser WHERE email_hash = ?', [emailKey]);
    return;
  }
  run('DELETE FROM known_browser WHERE email_hash = ? AND token_hash <> ?', [emailKey, except.id]);
  run(EMPTY_PASSWORDS_SQL, [except.id]);
}

/** The account's factor is gone: what its browsers keep of its codes goes with it. */
function forgetCodes(normalizedEmail) {
  run(FORGET_BROWSER_CODES_SQL, [keyOf(String(normalizedEmail).toLowerCase())]);
}

/** A known browser's own count of wrong passwords (the shape of utils/loginLock.js). */
function lockStateOf(id) {
  return stateFromRow(get(READ_PASSWORDS_SQL, [id]), PASSWORD_COLUMNS);
}

/** Writes it; a browser forgotten meanwhile has no row, and nothing is written. */
function saveLockState(id, state) {
  run(WRITE_PASSWORDS_SQL, [...valuesOf(state), id]);
}

/** A known browser's own count of wrong two-factor codes (#1493), in the same shape. */
function codeStateOf(id) {
  return stateFromRow(get(READ_CODES_SQL, [id]), CODE_COLUMNS);
}

/** Writes it; a browser forgotten meanwhile has no row, and nothing is written. */
function saveCodeState(id, state) {
  run(WRITE_CODES_SQL, [...valuesOf(state), id]);
}

/** Removes the browsers whose 90 days have passed. */
function prune(now = nowSeconds()) {
  run('DELETE FROM known_browser WHERE expires_at < ?', [now]);
}

module.exports = { of, remember, forget, forgetCodes, lockStateOf, saveLockState, codeStateOf, saveCodeState, prune };
