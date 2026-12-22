// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * runLineSecrets.js — the secrets of a run that is going on, so that no line
 * kept of it holds one (#1467).
 *
 * A run's processes have its access token, its subscription key and its run
 * secret in their environment. A line they print is kept in the run's log,
 * which the people of the company read, certifiers and an operating company
 * too when the run is shared. Whatever makes one of those values reach a
 * line (a provider's answer echoed, a script's mistake), the line is kept
 * with the value masked.
 *
 * The values are held in memory while the run goes on, and forgotten when it
 * ends. Only values of 8 characters or more are masked: a shorter one would
 * mask ordinary text.
 */

const MIN_LENGTH = 8;
// runId → Set of values
const held = new Map();

/** Add values to mask in the lines of a run. Others than long text are left out. */
function holdRunSecrets(runId, values) {
  const kept = held.get(runId) || new Set();
  for (const value of values) {
    if (typeof value === 'string' && value.length >= MIN_LENGTH) kept.add(value);
  }
  if (kept.size > 0) held.set(runId, kept);
}

/** The values held for a run (#1642: masked in its results file too). */
function heldRunSecrets(runId) {
  return [...(held.get(runId) || [])];
}

/** Forget a run's values: it ended. */
function forgetRunSecrets(runId) {
  held.delete(runId);
}

// The head and the tail of a long value let two lines be told to hold the
// same one; a short value is masked whole.
function masked(value) {
  return value.length >= 24
    ? `${value.slice(0, 4)}…[masked ${value.length - 6} chars]…${value.slice(-2)}`
    : '[masked]';
}

/** The line as it is kept: each value of the run masked. Never a pattern built from a value. */
function maskRunSecrets(runId, line) {
  const kept = held.get(runId);
  if (!kept || typeof line !== 'string') return line;
  let text = line;
  for (const value of kept) {
    if (text.includes(value)) text = text.split(value).join(masked(value));
  }
  return text;
}

module.exports = { holdRunSecrets, heldRunSecrets, forgetRunSecrets, maskRunSecrets, MIN_LENGTH };
