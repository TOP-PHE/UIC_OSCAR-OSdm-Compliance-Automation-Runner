// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * lowerCasePlaces.js — a text with every place of a needle replaced by a
 * name, compared without case: where it is in the text, whatever the letters
 * before it, after it and of the name (#1616). Pure. Shared by the addresses
 * of a shared run (sharedRunView.js) and the hosts of an AI analysis's
 * download (aiAnalysisDownload.js, #1620). No regular expression is built
 * from a needle: it is data.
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
  at = 0;
  lower = 0;

  constructor(text) {
    this.text = text;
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
  lower = 0;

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

// The first place of `needle` in `text` after what is done of it: where it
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

// One needle, each place found before the next is looked for: the text is
// put in lower case again after each, and read on from the end of the name
// written in. Exact for any text and any needle, and its time grows with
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

// One needle, in one pass over `lower`, the text in lower case. The same
// result as one place at a time when the needle is plain ASCII: no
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

/**
 * `text` with every place of `needle` replaced by `name`. `needle` is in
 * lower case, and `lower` is `text` in lower case. A needle that holds
 * nothing is found nowhere.
 */
function replacedWhereItIs(text, lower, needle, name) {
  if (needle === '') return text;
  return isPlain(needle) ? replacedInOnePass(text, lower, needle, name) : replacedOneAtATime(text, needle, name);
}

module.exports = { replacedWhereItIs };
