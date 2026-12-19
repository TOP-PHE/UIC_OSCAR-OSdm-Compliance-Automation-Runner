// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * redactResults.js — a run's results file, masked before it is kept (#1642).
 *
 * Bruno's JSON results file (.bru_results.json) is kept as the artifact
 * `json_results` of the run, and handed out as the `.json` of a batch's
 * archive. Bruno CLI masks in it the header names of its own list only: not
 * `Ocp-Apim-Subscription-Key`, not `Requestor`, not a company's dedicated
 * headers, and no value of the run in a URL or a body. Since #1624 the
 * subscription key can be a tester's only credential.
 *
 * Two maskings, on the file's bytes: the file is not parsed whole, it may
 * hold 100 MB (database-and-performance.md, a file of a run).
 *
 *   - By name, in each `headers` object, the one structureResults.js reads
 *     (an object of names, or Bruno's list of { name, value }): a header of
 *     the Report Builder's list or one of the company's dedicated headers, in
 *     any case, has its value written as maskCredentialValue() writes it. The
 *     Report Builder reads the file back and keeps such a value as it is
 *     (structureResults.js, maskedAlready()), so its rows are those of
 *     before. A value with nothing to hide stays (empty, null, an object,
 *     one Bruno masked: "Bearer ********"); the Report Builder masks it as
 *     before. A `headers` object is read up to MAX_HEADERS_BYTES.
 *   - By value: each value of the run, 8 characters or more, wherever it is
 *     written in a text: as JSON writes it, written again inside a text (a
 *     JSON body kept as text), or as a URL writes it. A value made of a
 *     number's characters is found in a number too, and its digits become 9.
 *     A `headers` object masked by name is masked by value too.
 *
 * A JSON text holds no line break of its own (RFC 8259 writes it \n), so
 * whether a place is inside a text is read from the start of its line at
 * most. A place inside an escape sequence (`\n1234…`) is not the value.
 *
 * The work is done in turns of TURN_MS: the server's thread is shared.
 */

const { performance } = require('node:perf_hooks');
const { SENSITIVE_HEADER_NAMES, REDACTED_MARKER, maskCredentialValue, maskedAlready } = require('./structureResults');

const TURN_MS = 15;
const WINDOW_BYTES = 1024 * 1024;
const MIN_VALUE_LENGTH = 8;
// A `headers` object larger than this is not read by name (HTTP servers take
// some tens of KB of headers): the values of the run are still masked in it.
const MAX_HEADERS_BYTES = 1024 * 1024;

const QUOTE = 0x22;
const BACKSLASH = 0x5c;
const COLON = 0x3a;
const NEWLINE = 0x0a;
const OPEN_LIST = 0x5b;
const CLOSE_LIST = 0x5d;
const OPEN_OBJECT = 0x7b;
const CLOSE_OBJECT = 0x7d;
const ZERO = 0x30;
const NINE = 0x39;
const LETTER_U = 0x75;
const HEADERS_KEY = Buffer.from('"headers"');

// Where a place of the file is, before its byte is read.
const OUTSIDE = 0;
const IN_TEXT = 1;
const AFTER_BACKSLASH = 2;
// \u then four hex digits: HEX_LAST is the last of them.
const HEX_LAST = 3;
const HEX_FIRST = 6;

// A value made of the characters of a number.
const NUMBER_CHARACTERS = /^[0-9eE.+-]+$/;
// What Bruno writes for a value it masked.
const BRUNO_MASKED = /^(?:(?:basic|bearer) )?\*{8}$/i;

const nextTurn = () => new Promise((resolve) => { setImmediate(resolve); });

// Waits for a turn of the thread once `turnMs` of work is done.
function turnTaker(turnMs) {
  let started = performance.now();
  return async () => {
    if (performance.now() - started < turnMs) return;
    await nextTurn();
    started = performance.now();
  };
}

const isSpace = (b) => b === 0x20 || b === 0x09 || b === NEWLINE || b === 0x0d;

// The text of a JSON string, without its quotes.
const jsonText = (text) => JSON.stringify(text).slice(1, -1);

function skipSpace(buf, at) {
  let i = at;
  while (i < buf.length && isSpace(buf[i])) i += 1;
  return i;
}

// The number of backslashes just before `at`, down to `from`.
function backslashesBefore(buf, at, from) {
  let i = at - 1;
  while (i >= from && buf[i] === BACKSLASH) i -= 1;
  return at - 1 - i;
}

// The end (after its closing quote) of the text that opens at `at`, or -1.
function textEnd(buf, at) {
  let quote = buf.indexOf(QUOTE, at + 1);
  while (quote !== -1 && backslashesBefore(buf, quote, at + 1) % 2 === 1) quote = buf.indexOf(QUOTE, quote + 1);
  return quote === -1 ? -1 : quote + 1;
}

// The end of the object or list that opens at `at`, or -1 past `limit` bytes
// or in a file cut short.
function containerEnd(buf, at, limit) {
  const last = Math.min(buf.length, at + limit);
  let depth = 0;
  let i = at;
  while (i < last) {
    const b = buf[i];
    if (b === QUOTE) {
      i = textEnd(buf, i);
      if (i === -1) return -1;
      continue;
    }
    if (b === OPEN_LIST || b === OPEN_OBJECT) depth += 1;
    else if (b === CLOSE_LIST || b === CLOSE_OBJECT) {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
    i += 1;
  }
  return -1;
}

// The object or list after the key that ends at `at` ("headers" read), as a
// place, or null.
function containerOfKey(buf, at) {
  const colon = skipSpace(buf, at);
  if (buf[colon] !== COLON) return null;
  const start = skipSpace(buf, colon + 1);
  if (buf[start] !== OPEN_OBJECT && buf[start] !== OPEN_LIST) return null;
  const end = containerEnd(buf, start, MAX_HEADERS_BYTES);
  return end === -1 ? null : { start, end };
}

// ── By value ──────────────────────────────────────────────────────────────────

/**
 * The forms of the values of the run, longest first: { needle, replacement,
 * number }. A value's masked form is written in its place, or the marker when
 * that form itself holds a character JSON escapes: a replacement is then
 * right in every kind of text.
 */
function valueForms(values) {
  const forms = new Map();
  const add = (text, replacement, number) => {
    if (text.length >= MIN_VALUE_LENGTH && !forms.has(text)) forms.set(text, { needle: Buffer.from(text, 'utf8'), replacement, number });
  };
  for (const value of new Set(values)) {
    if (typeof value !== 'string' || value.length < MIN_VALUE_LENGTH) continue;
    const masked = maskCredentialValue(value);
    const replacement = Buffer.from(jsonText(masked) === masked ? masked : REDACTED_MARKER, 'utf8');
    const once = jsonText(value);
    add(once, replacement, NUMBER_CHARACTERS.test(once));
    add(jsonText(once), replacement, false);
    try {
      add(encodeURIComponent(value), replacement, false);
    } catch { /* a value that cannot be written in a URL is not in one */ }
  }
  return [...forms.values()].sort((a, b) => b.needle.length - a.needle.length);
}

// The places where a form is written that start in [from, to).
function formPlacesIn(buf, forms, from, to, found) {
  for (const form of forms) {
    const area = buf.subarray(from, Math.min(buf.length, to + form.needle.length - 1));
    for (let at = area.indexOf(form.needle); at !== -1 && from + at < to; at = area.indexOf(form.needle, at + form.needle.length)) {
      found.push({ start: from + at, end: from + at + form.needle.length, form });
    }
  }
  return found;
}

function nextState(state, b) {
  switch (state) {
    case OUTSIDE: return b === QUOTE ? IN_TEXT : OUTSIDE;
    case IN_TEXT:
      if (b === BACKSLASH) return AFTER_BACKSLASH;
      return b === QUOTE ? OUTSIDE : IN_TEXT;
    case AFTER_BACKSLASH: return b === LETTER_U ? HEX_FIRST : IN_TEXT;
    case HEX_LAST: return IN_TEXT;
    default: return state - 1;
  }
}

// Where each place asked is, in the order of the file: read from the last
// place asked, or from the start of the place's line when that is later. A
// line can be long (a text body is one line): it is read a window at a time.
function placeReader(buf, { pause, windowBytes }) {
  let at = 0;
  let state = OUTSIDE;
  return async (target) => {
    for (let to = target; to > at; to -= windowBytes) {
      const from = Math.max(at, to - windowBytes);
      const line = buf.subarray(from, to).lastIndexOf(NEWLINE);
      if (line !== -1) {
        at = from + line + 1;
        state = OUTSIDE;
        break;
      }
      await pause();
    }
    while (at < target) {
      const stop = Math.min(target, at + windowBytes);
      for (; at < stop; at += 1) state = nextState(state, buf[at]);
      await pause();
    }
    return state;
  };
}

// A place outside a text is a number's: its digits become 9, its length stays.
function digitsHidden(buf, start, end) {
  const copy = Buffer.from(buf.subarray(start, end));
  for (let i = 0; i < copy.length; i += 1) if (copy[i] >= ZERO && copy[i] <= NINE) copy[i] = NINE;
  return copy;
}

// The place found, if it is the value: in a text and at the start of a
// character, or in a number.
function valuePlace(buf, place, state) {
  if (state === IN_TEXT) return { start: place.start, end: place.end, replacement: place.form.replacement, kind: 'text' };
  if (state === OUTSIDE && place.form.number) return { start: place.start, end: place.end, replacement: digitsHidden(buf, place.start, place.end), kind: 'number' };
  return null;
}

// One place for two values of the run that overlap in a text or a number.
function joined(buf, first, second) {
  if (first.kind === 'text' && second.kind === 'text') return { start: first.start, end: second.end, replacement: Buffer.from(REDACTED_MARKER, 'utf8'), kind: 'text' };
  if (first.kind === 'number' && second.kind === 'number') return { start: first.start, end: second.end, replacement: digitsHidden(buf, first.start, second.end), kind: 'number' };
  // Not in a JSON text: a `headers` object is whole, a value of the run is
  // inside one text or one number.
  throw new Error('two places to mask overlap in a way JSON does not allow');
}

// The places to replace, in order, none inside another.
function placesToReplace(buf, places) {
  places.sort((a, b) => a.start - b.start || b.end - a.end);
  const kept = [];
  for (const place of places) {
    const last = kept.at(-1);
    if (!last || place.start >= last.end) kept.push(place);
    else if (place.end > last.end) kept[kept.length - 1] = joined(buf, last, place);
  }
  return kept;
}

// The pieces of the file with each place replaced.
function piecesOf(buf, places) {
  const pieces = [];
  let at = 0;
  for (const place of places) {
    if (place.start > at) pieces.push(buf.subarray(at, place.start));
    pieces.push(place.replacement);
    at = place.end;
  }
  if (at < buf.length) pieces.push(buf.subarray(at));
  return pieces;
}

// The places of the values of the run in `buf`, from the places found.
async function valuePlaces(buf, found, work) {
  found.sort((a, b) => a.start - b.start || b.end - a.end);
  const whereIs = placeReader(buf, work);
  const places = [];
  for (const place of found) {
    const kept = valuePlace(buf, place, await whereIs(place.start));
    if (kept) places.push(kept);
    await work.pause();
  }
  return places;
}

// A short text of JSON (a `headers` object) with the values of the run masked.
async function valuesMasked(buf, forms, work) {
  const places = await valuePlaces(buf, formPlacesIn(buf, forms, 0, buf.length, []), work);
  return places.length === 0 ? buf : Buffer.concat(piecesOf(buf, placesToReplace(buf, places)));
}

// ── By name ───────────────────────────────────────────────────────────────────

// A header's value with nothing to hide: the Report Builder masks it as before.
const nothingToHide = (v) => v === null || (typeof v === 'object' && !Array.isArray(v))
  || (typeof v === 'string' && (v === '' || BRUNO_MASKED.test(v) || maskedAlready(v)));

// The headers as they are kept: those of `names` with their value masked, in
// the two forms structureResults.js reads. Null when none is.
function headersMasked(headers, names) {
  let changed = false;
  const masked = (name, value) => {
    if (!names.has(String(name).toLowerCase()) || nothingToHide(value)) return value;
    changed = true;
    return maskCredentialValue(value);
  };
  let out;
  if (Array.isArray(headers)) {
    out = headers.map((h) => (h && typeof h === 'object' && typeof h.name === 'string' && 'value' in h ? { ...h, value: masked(h.name, h.value) } : h));
  } else {
    out = {};
    for (const [name, value] of Object.entries(headers)) out[name] = masked(name, value);
  }
  return changed ? out : null;
}

// What a `headers` object is written as, or null when it stays.
async function headersReplacement(buf, { start, end }, names, forms, work) {
  let headers;
  try {
    headers = JSON.parse(buf.toString('utf8', start, end));
  } catch {
    return null;   // not JSON: the values of the run are masked in it all the same
  }
  const masked = headersMasked(headers, names);
  return masked && valuesMasked(Buffer.from(JSON.stringify(masked), 'utf8'), forms, work);
}

// ── The file ──────────────────────────────────────────────────────────────────

/**
 * The places to mask in `buf`, a window at a time: each `headers` object with
 * a header of `names`, and each value of the run.
 */
async function placesIn(buf, names, forms, work) {
  const { pause, windowBytes } = work;
  const found = [];
  const places = [];
  for (let from = 0; from < buf.length; from += windowBytes) {
    const to = Math.min(buf.length, from + windowBytes);
    const area = buf.subarray(from, Math.min(buf.length, to + HEADERS_KEY.length - 1));
    for (let at = area.indexOf(HEADERS_KEY); at !== -1 && from + at < to; at = area.indexOf(HEADERS_KEY, at + HEADERS_KEY.length)) {
      const place = containerOfKey(buf, from + at + HEADERS_KEY.length);
      const replacement = place && await headersReplacement(buf, place, names, forms, work);
      if (replacement) places.push({ ...place, replacement, kind: 'headers' });
    }
    formPlacesIn(buf, forms, from, to, found);
    await pause();
  }
  return places.concat(await valuePlaces(buf, found, work));
}

// The file with each place replaced, copied a window at a time.
async function rebuilt(buf, places, { pause, windowBytes }) {
  const pieces = piecesOf(buf, places);
  const out = Buffer.allocUnsafe(pieces.reduce((sum, piece) => sum + piece.length, 0));
  let written = 0;
  for (const piece of pieces) {
    for (let from = 0; from < piece.length; from += windowBytes) {
      written += piece.copy(out, written, from, Math.min(piece.length, from + windowBytes));
      await pause();
    }
  }
  return out;
}

/**
 * `buf`, a results file, with the credential headers and `dedicatedNames`
 * masked by name and the `values` of the run masked. Gives { content, places
 * }: the same buffer when nothing is masked. Throws when the places found
 * cannot be masked in a JSON text.
 * @param {Buffer} buf
 * @param {{ dedicatedNames?: Iterable<string>, values?: Iterable<string>, turnMs?: number, windowBytes?: number }} [options]
 */
async function redactResults(buf, { dedicatedNames = [], values = [], turnMs = TURN_MS, windowBytes = WINDOW_BYTES } = {}) {
  const work = { pause: turnTaker(turnMs), windowBytes };
  const names = new Set([...SENSITIVE_HEADER_NAMES, ...dedicatedNames].map((name) => String(name).toLowerCase()));
  const kept = placesToReplace(buf, await placesIn(buf, names, valueForms([...values]), work));
  if (kept.length === 0) return { content: buf, places: 0 };
  return { content: await rebuilt(buf, kept, work), places: kept.length };
}

module.exports = { redactResults, TURN_MS, WINDOW_BYTES, MIN_VALUE_LENGTH, MAX_HEADERS_BYTES };
