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

// A character past this one takes two places of a text.
const ONE_PLACE_MAX = 0xffff;

// How many characters the lower case of a character takes: asked of
// toLowerCase(). For a character of one place it is asked the first time the
// character is met, then kept (0: not asked yet).
const LOWER_LENGTHS = new Uint8Array(ONE_PLACE_MAX + 1);
function lowerLengthOf(point) {
  if (point > ONE_PLACE_MAX) return String.fromCodePoint(point).toLowerCase().length;
  let length = LOWER_LENGTHS[point];
  if (length === 0) {
    length = String.fromCodePoint(point).toLowerCase().length;
    LOWER_LENGTHS[point] = length;
  }
  return length;
}

/**
 * The places of a text and of its lower case, read side by side from the
 * start of the text (#1616). A letter may take more characters in lower case
 * than it is: every place after it is then further on in the lower case.
 * `lower` is, in the lower case, the place `at` of the text, between two
 * characters. Each character is asked how long its own lower case is: no
 * letter is named here. Places are asked in the order of the text, which is
 * read once.
 */
class Places {
  constructor(text) {
    this.text = text;
    this.at = 0;
    this.lower = 0;
  }

  // Reads on, a character at a time, while the place is before `end` in the
  // text and before `lowerEnd` in the lower case. Gives where the last
  // character read starts: the place itself when none was.
  read(end, lowerEnd) {
    const { text } = this;
    const stop = Math.min(end, text.length);
    let { at, lower } = this;
    let last = at;
    while (at < stop && lower < lowerEnd) {
      last = at;
      const point = text.codePointAt(at);
      if (point < 0x80) {
        at += 1;
        lower += 1;
      } else {
        at += point > ONE_PLACE_MAX ? 2 : 1;
        lower += lowerLengthOf(point);
      }
    }
    this.at = at;
    this.lower = lower;
    return last;
  }

  // On to the first place between two characters at or after `place` of the text.
  reach(place) {
    this.read(place, Infinity);
  }

  // Where the character starts, in the text, whose lower case holds `place`
  // of the lower case.
  startOf(place) {
    return this.read(Infinity, place + 1);
  }

  // Where the character ends, in the text, whose lower case ends at `place`
  // of the lower case or holds it.
  endOf(place) {
    this.read(Infinity, place);
    return this.at;
  }
}

// The same for a text as long as its lower case: a place of one is the same
// place of the other. No character is shorter in lower case, so none is
// longer in such a text (shared-run-view.test.js asks every character).
class SamePlaces {
  constructor() {
    this.lower = 0;
  }

  reach(place) {
    this.lower = place;
  }

  startOf(place) {
    return place;
  }

  endOf(place) {
    this.lower = place;
    return place;
  }
}

const placesOf = (text, lower) => (lower.length === text.length ? new SamePlaces() : new Places(text));

// The first place of an address in `text` after what is done of it: where it
// starts and ends in the text. null when there is none.
function placeAfter(text, needle, done) {
  const lower = text.toLowerCase();
  const places = placesOf(text, lower);
  places.reach(done);
  const at = lower.indexOf(needle, places.lower);
  if (at === -1) return null;
  // A place starts at or after what is done and takes a character at least,
  // whatever was read: each one leaves less of the text to read.
  const start = Math.max(places.startOf(at), done);
  return { start, end: Math.max(places.endOf(at + needle.length), start + 1) };
}

// One address, each place found before the next is looked for: the text is
// put in lower case again after each, and read on from the end of the name
// written in. Exact for any text and any address, and its time grows with
// the text times what is found: for what the pass below cannot do.
function replacedOneAtATime(text, needle, name) {
  let out = text;
  let place = placeAfter(out, needle, 0);
  while (place) {
    out = out.slice(0, place.start) + name + out.slice(place.end);
    place = placeAfter(out, needle, place.start + name.length);
  }
  return out;
}

// One address, in one pass over `lower`, the text in lower case. The same
// result as one place at a time when the address is plain ASCII: no
// character around a place, nor of the name written in, then changes what is
// found after it. A place found in `lower` is every character of the text
// whose lower case it holds, in whole or in part (#1616).
function replacedInOnePass(text, lower, needle, name) {
  const places = placesOf(text, lower);
  const pieces = [];
  let from = 0;
  let at = lower.indexOf(needle);
  while (at !== -1) {
    pieces.push(text.slice(from, places.startOf(at)));
    from = places.endOf(at + needle.length);
    // The search goes on after the place found, whatever was read.
    at = lower.indexOf(needle, Math.max(places.lower, at + needle.length));
  }
  pieces.push(text.slice(from));
  return pieces.join(name);
}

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
  state.out = isPlain(needle)
    ? replacedInOnePass(state.out, state.lower, needle, state.name)
    : replacedOneAtATime(state.out, needle, state.name);
  state.lower = null;
  return true;
}

const replaceable = (text, emails) => typeof text === 'string' && text !== '' && Array.isArray(emails);

/**
 * `text` with every one of `emails` replaced by `name`, compared without
 * case. No regular expression is built from the e-mails.
 *
 * An address found is replaced where it is in the text, whatever the letters
 * before it, after it and of the name (#1616).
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
