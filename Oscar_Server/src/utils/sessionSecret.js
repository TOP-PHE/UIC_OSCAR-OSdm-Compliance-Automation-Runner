// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * sessionSecret.js — the secret that signs sessions, as the database keeps
 * it (#1477).
 *
 * The secret is made at the first start and kept in `server_config`, so that
 * sessions outlive a restart. It is kept encrypted under ENCRYPTION_KEY, as
 * the other secrets of the database are (db.js colEncrypt): a copy of the
 * database alone signs nothing. The keys derived from it (the second
 * factor's challenge, the API access tokens) follow.
 *
 * A secret stored in clear by an earlier version is encrypted at the next
 * start; sessions go on. A stored secret that this ENCRYPTION_KEY cannot
 * read is replaced, and every session ends: with another key, nothing else
 * of the database reads either.
 */

const crypto = require('node:crypto');
const { get, run, colEncrypt, colDecrypt } = require('../db/db');

const KEY = 'JWT_SECRET';
const newSecret = () => crypto.randomBytes(32).toString('hex');

function store(secret, by) {
  run(
    `INSERT INTO server_config (key, value, updated_at, updated_by)
     VALUES (?, ?, datetime('now'), ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
    [KEY, colEncrypt(secret), by ?? null]);
}

/**
 * At start: the secret goes to process.env.JWT_SECRET, where the server reads
 * it. Answers what was done: 'read', 'made' (first start), 'converted' (it
 * was stored in clear) or 'replaced' (it could not be read).
 */
function load() {
  const row = get('SELECT value FROM server_config WHERE key = ?', [KEY]);
  let secret = row ? colDecrypt(row.value) : null;
  let outcome = 'read';
  if (!row) outcome = 'made';
  else if (!secret) outcome = 'replaced';
  else if (secret === row.value) outcome = 'converted';     // no prefix: colDecrypt gave it back as it was
  if (!secret) secret = newSecret();
  if (outcome !== 'read') store(secret, null);
  process.env.JWT_SECRET = secret;
  return outcome;
}

/** A new secret, on an administrator's request: every session ends. */
function replace(by) {
  const secret = newSecret();
  store(secret, by);
  process.env.JWT_SECRET = secret;
}

/** Whether what the database holds for the secret is encrypted (for the tests and the start's line). */
function storedEncrypted() {
  const row = get('SELECT value FROM server_config WHERE key = ?', [KEY]);
  return Boolean(row) && colDecrypt(row.value) !== row.value;
}

module.exports = { load, replace, storedEncrypted };
