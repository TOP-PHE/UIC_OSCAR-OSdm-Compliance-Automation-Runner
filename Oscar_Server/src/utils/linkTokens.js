// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * linkTokens.js — how the token of a link sent by e-mail is kept (#1477).
 *
 * A password reset, a first sign-in and an address confirmation each go out
 * as a link holding a random token (a UUID). The database keeps the token's
 * SHA-256, never the token: what is stored opens no link. A token is random
 * and long, so a plain hash is enough (nothing to guess, no salt needed),
 * and it stays a key the tables can look up.
 *
 * Every writer stores `keptToken(token)`, every reader looks up
 * `keptToken(token)`. Migration 64 converted the rows stored before, so a
 * link already sent keeps working.
 */

const crypto = require('node:crypto');

const KEPT_RE = /^[0-9a-f]{64}$/;

/** What the database keeps for a link's token: its SHA-256, in hex. */
function keptToken(token) {
  return crypto.createHash('sha256').update(String(token), 'utf8').digest('hex');
}

/** Whether a stored value is already a kept token (and not one stored before #1477). */
function isKept(stored) {
  return typeof stored === 'string' && KEPT_RE.test(stored);
}

module.exports = { keptToken, isKept };
