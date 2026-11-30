// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * browserCookie.js — the cookie of a browser that has signed in to an
 * account (#1487). Pure but for the random token: the environment is an
 * argument. api/helpers/knownBrowsers.js reads and writes the table.
 *
 * The cookie holds one token per account the browser is known for, the
 * latest first, at most five, joined by dots. A token is 32 random bytes in
 * base64url (43 characters); the server keeps its SHA-256 only. It says
 * nothing of the account: no address, no id.
 *
 * It gives no access. It only says which count of wrong passwords a sign-in
 * goes on (#1421): a browser known for the account has a count of its own.
 *
 * Its name and attributes are the session cookie's (#1466): `__Host-` in
 * production, httpOnly, SameSite=Strict, for the whole site.
 */

const crypto = require('node:crypto');
const SessionCookie = require('./sessionCookie');

const PLAIN_NAME = 'oscar_browser';
const HOST_NAME = '__Host-oscar_browser';

const MAX_AGE_SECONDS = 90 * 24 * 60 * 60;   // since the browser's last completed sign-in to the account
const MAX_TOKENS = 5;                        // accounts one browser is known for
const MAX_PER_ACCOUNT = 20;                  // browsers one account keeps

const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
// Five tokens and their dots: a longer value is not one of ours.
const MAX_VALUE_LENGTH = MAX_TOKENS * 43 + (MAX_TOKENS - 1);

const isSecure = (env = process.env) => env.NODE_ENV === 'production';

/** The name of the cookie in this environment. */
const cookieName = (env = process.env) => (isSecure(env) ? HOST_NAME : PLAIN_NAME);

/** Its attributes, without a lifetime: the session cookie's. */
const cookieOptions = (env = process.env) => SessionCookie.cookieOptions(env);

/** A new token: 32 random bytes, base64url. */
const newToken = () => crypto.randomBytes(32).toString('base64url');

/** What the server keeps of a token: its SHA-256, in hexadecimal. */
const keptOf = (token) => crypto.createHash('sha256').update(String(token), 'utf8').digest('hex');

/**
 * The tokens among parsed cookies ({ name: value }), in the cookie's order,
 * each once. A value that is not five tokens at most gives none: it is not
 * one this server wrote.
 */
function tokensOf(cookies, env = process.env) {
  const value = cookies ? cookies[cookieName(env)] : null;
  if (typeof value !== 'string' || value === '' || value.length > MAX_VALUE_LENGTH) return [];
  const tokens = value.split('.');
  if (!tokens.every((token) => TOKEN_RE.test(token))) return [];
  return [...new Set(tokens)];
}

/** The cookie's value for `tokens`, the first five. */
const valueOf = (tokens) => tokens.slice(0, MAX_TOKENS).join('.');

module.exports = {
  PLAIN_NAME, HOST_NAME, MAX_AGE_SECONDS, MAX_TOKENS, MAX_PER_ACCOUNT,
  cookieName, cookieOptions, newToken, keptOf, tokensOf, valueOf,
};
