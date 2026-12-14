// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * sharedRunView.js — what the company a run is shared with sees of it (#901).
 * Pure.
 *
 * The distributor's people are named by the distributor, never by e-mail:
 * every e-mail of the distributor's users is replaced by its name in the run
 * log and the reports, and the run row loses the fields that name a person
 * or an internal state of the distributor.
 */

// True for a text of plain ASCII characters only.
function isPlain(text) {
  for (let i = 0; i < text.length; i += 1) if (text.codePointAt(i) > 0x7f) return false;
  return true;
}

// One address, each place found before the next is looked for: `lower` is
// written again after each. Exact for any text and any address, and its time
// grows with the text times what is found: for what the pass below cannot do.
function replacedOneAtATime(text, email, needle, name) {
  let out = text;
  let lower = out.toLowerCase();
  let at = lower.indexOf(needle);
  while (at !== -1) {
    out = out.slice(0, at) + name + out.slice(at + email.length);
    lower = out.toLowerCase();
    at = lower.indexOf(needle, at + name.length);
  }
  return out;
}

// One address, in one pass over `lower`, the text in lower case. The same
// result as one place at a time when a place in `lower` is the same place in
// the text, before and after the name is written in (as many characters in
// lower case, for the text and for the name: one letter, the dotted capital
// I, takes two), and the address is plain ASCII, so that no character around
// a place changes what is found after it.
function replacedInOnePass(text, lower, needle, name) {
  const pieces = [];
  let from = 0;
  let at = lower.indexOf(needle);
  while (at !== -1) {
    pieces.push(text.slice(from, at));
    from = at + needle.length;
    at = lower.indexOf(needle, from);
  }
  pieces.push(text.slice(from));
  return pieces.join(name);
}

// What a replacement holds between two addresses: the text so far, its lower
// case while it is known, and the name as it is written.
function replacing(text, name) {
  const written = String(name);
  return { out: text, lower: null, name, written, namePlaces: written.toLowerCase().length === written.length };
}

// One address replaced in `state.out`. False for what is not an address:
// nothing was looked for.
function replaceOne(state, email) {
  if (typeof email !== 'string' || email.length < 3) return false;
  const needle = email.toLowerCase();
  state.lower ??= state.out.toLowerCase();
  if (!state.lower.includes(needle)) return true;
  state.out = state.namePlaces && state.lower.length === state.out.length && isPlain(needle)
    ? replacedInOnePass(state.out, state.lower, needle, state.written)
    : replacedOneAtATime(state.out, email, needle, state.name);
  state.lower = null;
  return true;
}

const replaceable = (text, emails) => typeof text === 'string' && text !== '' && Array.isArray(emails);

/**
 * `text` with every one of `emails` replaced by `name`, compared without
 * case. No regular expression is built from the e-mails.
 *
 * The text is put in lower case once, and again only after an address was
 * found in it, never once per place found (#1614). An address that is not in
 * the text costs one search.
 */
function replaceEmails(text, emails, name) {
  if (!replaceable(text, emails)) return text;
  const state = replacing(text, name);
  for (const email of emails) replaceOne(state, email);
  return state.out;
}

// A text of this many characters or more is rewritten an address at a turn
// of the thread: below it, all the addresses of a company take a few
// milliseconds.
const TURN_CHARS = 256 * 1024;
const nextTurn = () => new Promise((resolve) => { setImmediate(resolve); });

/**
 * As replaceEmails(), for a whole report of a run, a text of any size
 * (#1614): each address is one search of the text, so the requests waiting
 * for the thread are served between two addresses.
 */
async function replaceEmailsInTurns(text, emails, name) {
  if (!replaceable(text, emails)) return text;
  const state = replacing(text, name);
  for (const email of emails) {
    if (replaceOne(state, email) && state.out.length >= TURN_CHARS) await nextTurn();
  }
  return state.out;
}

const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/**
 * The distributor's name as the text it is written into takes it: in a
 * report's HTML file, in a JSON file (inside a string), or as it is for a
 * value the answer encodes itself. The name is an administrator's to choose:
 * it must not become markup, nor end a string.
 */
function nameAs(name, kind) {
  const text = String(name ?? '');
  if (kind === 'html') return text.replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);
  if (kind === 'json') return JSON.stringify(text).slice(1, -1);
  return text;
}

// The run row fields the company shared with may see.
const RUN_FIELDS = [
  'id', 'company_id', 'status', 'batch_id', 'scenario_code', 'queued_at', 'started_at', 'completed_at',
  'exit_code', 'api_base_used', 'env_name_used', 'auth_mode_used',
];

/** The run row as the company shared with sees it. */
function sharedRunRow(run, view) {
  const out = {};
  for (const key of RUN_FIELDS) if (key in (run || {})) out[key] = run[key];
  out.submitted_by = view.distributor.name;
  out.shared = { distributor: view.distributor.name, provider: view.provider.name };
  return out;
}

module.exports = { replaceEmails, replaceEmailsInTurns, nameAs, sharedRunRow, RUN_FIELDS, TURN_CHARS };
