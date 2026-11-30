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
 * browser's own count of wrong passwords for that account (#1421). The cookie
 * is utils/browserCookie.js.
 *
 * A browser is known for an account from a completed sign-in (handing out a
 * session, api/helpers/sessions.js) or from a password reset it carried
 * through, for 90 days after its last sign-in. A password reset forgets the
 * account's browsers first.
 *
 * Nothing here gives access. A request is looked up the same way whether its
 * address has an account or not.
 */

const { get, all, run } = require('../../db/db');
const { parseCookies } = require('../middleware/auth');
const { keyOf, emptyState } = require('../../utils/loginLock');
const B = require('../../utils/browserCookie');
const log = require('../../utils/logger').child({ module: 'known-browsers' });

const nowSeconds = () => Math.floor(Date.now() / 1000);

// One statement whatever the number of tokens: five places, the rest empty.
const FIVE = '(?, ?, ?, ?, ?)';
const five = (values) => [...values, '', '', '', '', ''].slice(0, B.MAX_TOKENS);

/** The tokens of the request's cookie, at most five. */
const tokensOf = (req) => B.tokensOf(parseCookies(req?.headers?.cookie)).slice(0, B.MAX_TOKENS);

/**
 * The browser of `req` as `normalizedEmail`'s account knows it: { id }, or
 * null when it is not known for that address.
 */
function of(req, normalizedEmail, now = nowSeconds()) {
  const kept = tokensOf(req).map(B.keptOf);
  if (!kept.length) return null;
  const row = get(`SELECT token_hash FROM known_browser
                   WHERE email_hash = ? AND expires_at >= ? AND token_hash IN ${FIVE}
                   ORDER BY last_used_at DESC LIMIT 1`,
  [keyOf(normalizedEmail), now, ...five(kept)]);
  return row ? { id: row.token_hash } : null;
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

function rememberNow(req, res, normalizedEmail, now) {
  const emailKey = keyOf(normalizedEmail);
  const tokens = tokensOf(req);
  const rows = tokens.length
    ? all(`SELECT token_hash, email_hash FROM known_browser WHERE expires_at >= ? AND token_hash IN ${FIVE}`,
      [now, ...five(tokens.map(B.keptOf))])
    : [];
  const accountOf = new Map(rows.map((row) => [row.token_hash, row.email_hash]));
  const expires = now + B.MAX_AGE_SECONDS;

  let mine = tokens.find((token) => accountOf.get(B.keptOf(token)) === emailKey);
  if (mine) {
    run('UPDATE known_browser SET last_used_at = ?, expires_at = ? WHERE token_hash = ?', [now, expires, B.keptOf(mine)]);
  } else {
    mine = B.newToken();
    run(`INSERT INTO known_browser (token_hash, email_hash, created_at, last_used_at, expires_at)
         VALUES (?, ?, ?, ?, ?)`, [B.keptOf(mine), emailKey, now, now, expires]);
    trim(emailKey, B.keptOf(mine));
  }
  // The other accounts this browser is known for stay in the cookie; a token
  // the table no longer holds leaves it.
  const others = tokens.filter((token) => token !== mine && accountOf.has(B.keptOf(token)));
  res.cookie(B.cookieName(), B.valueOf([mine, ...others]), { ...B.cookieOptions(), maxAge: B.MAX_AGE_SECONDS * 1000 });
}

/**
 * The browser of `req` is known for `normalizedEmail` from now: its token is
 * kept, or kept 90 days more, and the cookie is set on `res`. Never throws:
 * the sign-in it follows has succeeded whatever happens here.
 */
function remember(req, res, normalizedEmail, now = nowSeconds()) {
  try {
    rememberNow(req, res, String(normalizedEmail).toLowerCase(), now);
  } catch (err) {
    log.warn({ err: err?.message }, 'The browser of a sign-in was not kept as known');
  }
}

/** The account's browsers are forgotten (a password reset): each is unknown again. */
function forget(normalizedEmail) {
  run('DELETE FROM known_browser WHERE email_hash = ?', [keyOf(String(normalizedEmail).toLowerCase())]);
}

/** A known browser's own count of wrong passwords (the shape of utils/loginLock.js). */
function lockStateOf(id) {
  const row = get('SELECT failures, failures_since, locked_until, lock_level FROM known_browser WHERE token_hash = ?', [id]);
  if (!row) return emptyState();
  return {
    failures: Number(row.failures) || 0,
    failuresSince: Number(row.failures_since) || 0,
    lockedUntil: Number(row.locked_until) || 0,
    lockLevel: Number(row.lock_level) || 0,
  };
}

/** Writes it; a browser forgotten meanwhile has no row, and nothing is written. */
function saveLockState(id, state) {
  run(`UPDATE known_browser SET failures = ?, failures_since = ?, locked_until = ?, lock_level = ?
       WHERE token_hash = ?`, [state.failures, state.failuresSince, state.lockedUntil, state.lockLevel, id]);
}

/** Removes the browsers whose 90 days have passed. */
function prune(now = nowSeconds()) {
  run('DELETE FROM known_browser WHERE expires_at < ?', [now]);
}

module.exports = { of, remember, forget, lockStateOf, saveLockState, prune };
