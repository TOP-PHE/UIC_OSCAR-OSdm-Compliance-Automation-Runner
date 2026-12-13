// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * mfaReset.js — what removing an account's second factor writes (#1414), pure.
 *
 * Shared by the server (api/helpers/mfa.js: an administrator's reset, an
 * account turning its own factor off) and by the command run on the server
 * for the last administrator (src/cli/reset-mfa.js), which opens the
 * database by itself and must not load the server's modules. Every session
 * of the account ends in the same UPDATE, as for a password change.
 */

const { keyOf } = require('./loginLock');

// The roles that must keep a second factor (maintainer 2026-11-23 and
// 2026-12-10): one list for the server (api/helpers/mfa.js) and the command.
const REQUIRED_ROLES = Object.freeze(['administrator', 'certification_user']);

const REMOVE_FACTOR_SET = [
  'mfa_secret_enc = NULL',
  'mfa_pending_enc = NULL',
  'mfa_enabled_at = NULL',
  'mfa_last_step = NULL',
  'mfa_failures = 0',
  'mfa_failures_since = NULL',
  // #1493: the pause of the account's codes and its place in a series go too.
  'mfa_locked_until = 0',
  'mfa_lock_level = 0',
  // …and what the account keeps of wrong codes typed a few at a time.
  'mfa_slow_failures = 0',
  'mfa_slow_last = 0',
  'mfa_slow_told_at = 0',
  "sessions_valid_after = CAST(strftime('%s','now') AS INTEGER)",
].join(', ');

const REMOVE_FACTOR_SQL = `UPDATE users SET ${REMOVE_FACTOR_SET} WHERE id = ?`;

// #1493: what the browsers known for the account (#1487) keep of its codes
// goes with the factor: each browser's own count of wrong codes, and that it
// once signed in with a code of that factor. The rows are found by the
// SHA-256 of the account's address, as the sign-in's pause keeps it.
const FORGET_BROWSER_CODES_SQL = `UPDATE known_browser
  SET code_failures = 0, code_failures_since = 0, code_locked_until = 0, code_lock_level = 0,
      code_slow_failures = 0, code_slow_last = 0, code_slow_told_at = 0, code_proved_at = 0
  WHERE email_hash = ?`;

/** The key of the account's browsers: its address as the sign-in reads it. */
const browsersKeyOf = (email) => keyOf(String(email).toLowerCase());

module.exports = { REQUIRED_ROLES, REMOVE_FACTOR_SET, REMOVE_FACTOR_SQL, FORGET_BROWSER_CODES_SQL, browsersKeyOf };
