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

const { replacedWhereItIs } = require('./lowerCasePlaces');

// What a replacement holds between two addresses: the text so far, its lower
// case while it is known, and the name as it is written.
function replacing(text, name) {
  return { out: text, lower: null, name: String(name) };
}

// One address replaced in `state.out`. False for what is not an address:
// nothing was looked for.
function replaceOne(state, email) {
  if (typeof email !== 'string' || email.length < 3) return false;
  const needle = email.toLowerCase();
  state.lower ??= state.out.toLowerCase();
  if (!state.lower.includes(needle)) return true;
  state.out = replacedWhereItIs(state.out, state.lower, needle, state.name);
  state.lower = null;
  return true;
}

const replaceable = (text, emails) => typeof text === 'string' && text !== '' && Array.isArray(emails);

/**
 * `text` with every one of `emails` replaced by `name`, compared without
 * case. No regular expression is built from the e-mails.
 *
 * An address found is replaced where it is in the text, whatever the letters
 * before it, after it and of the name (#1616; lowerCasePlaces.js).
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
  // #1243: since when the run's detail is no longer kept.
  'detail_removed_at',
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
