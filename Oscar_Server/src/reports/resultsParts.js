// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * The entries of a run's results file, found without parsing the file whole
 * (#221).
 *
 * The Bruno CLI writes `[ { "iterationIndex": 0, "results": [ entry, … ],
 * "summary": … } ]`, one entry a request, each holding what was sent and what
 * the provider answered. The file's size is the provider's answers', up to
 * the ceiling of a run's file. Parsed whole, it held the server's thread for
 * its whole length and took several times its size in memory.
 *
 * Here the file is read as bytes: `layoutOf()` finds where the list of
 * entries begins, and `spanReader()` gives each entry's place in the file, a
 * number of bytes at a time. The caller parses one entry at a time. JSON's
 * structure is ASCII, and no byte of a longer UTF-8 character is one of its
 * marks, so bytes are enough to tell where a value ends.
 *
 * Pure: bytes in, places out.
 */

const QUOTE = 0x22;
const BACKSLASH = 0x5c;
const COMMA = 0x2c;
const COLON = 0x3a;
const OPEN_LIST = 0x5b;
const CLOSE_LIST = 0x5d;
const OPEN_OBJECT = 0x7b;
const CLOSE_OBJECT = 0x7d;

// Where the list of entries must begin: the CLI writes it at the file's start.
const LAYOUT_BYTES = 1024 * 1024;
// One entry: a request, its answer and its checks. An answer is stored at
// 100 KB (MAX_BODY_SIZE); one of this size is read in one piece all the same.
const MAX_ENTRY_BYTES = 16 * 1024 * 1024;

const isSpace = (c) => c === 0x20 || c === 0x0a || c === 0x0d || c === 0x09;

function afterSpace(buf, from) {
  let i = from;
  while (i < buf.length && isSpace(buf[i])) i += 1;
  return i;
}

// The index after the string that opens at `from`, or -1 when it does not
// close before `limit`.
function afterString(buf, from, limit) {
  let i = from + 1;
  while (i < limit) {
    const c = buf[i];
    if (c === BACKSLASH) i += 2;
    else if (c === QUOTE) return i + 1;
    else i += 1;
  }
  return -1;
}

// The index after the list or object that opens at `from`, or -1.
function afterContainer(buf, from, limit) {
  let depth = 0;
  let i = from;
  while (i < limit) {
    const c = buf[i];
    if (c === QUOTE) {
      i = afterString(buf, i, limit);
      if (i < 0) return -1;
    } else {
      if (c === OPEN_LIST || c === OPEN_OBJECT) depth += 1;
      else if (c === CLOSE_LIST || c === CLOSE_OBJECT) depth -= 1;
      i += 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

// The index after the value that begins at `from`, or -1 when it does not end
// before `limit`.
function afterValue(buf, from, limit) {
  const c = buf[from];
  if (c === QUOTE) return afterString(buf, from, limit);
  if (c === OPEN_LIST || c === OPEN_OBJECT) return afterContainer(buf, from, limit);
  let i = from;
  while (i < limit && buf[i] !== COMMA && buf[i] !== CLOSE_LIST && buf[i] !== CLOSE_OBJECT && !isSpace(buf[i])) i += 1;
  return i < limit && i > from ? i : -1;
}

// A member's name, read as JSON reads it (a name may be written with escapes).
function nameAt(buf, from, to) {
  try {
    return JSON.parse(buf.toString('utf8', from, to));
  } catch {
    return null;
  }
}

// The member that begins at `i`: its name and where its value begins. Null
// when it is not written as a member is, or not whole before `limit`: a name
// that does not close gives -1, where no colon stands.
function memberAt(buf, i, limit) {
  if (buf[i] !== QUOTE) return null;
  const keyEnd = afterString(buf, i, limit);
  const colon = afterSpace(buf, keyEnd);
  if (buf[colon] !== COLON) return null;
  return { key: nameAt(buf, i, keyEnd), value: afterSpace(buf, colon + 1) };
}

// After the member whose value begins at `value`: where the next member
// begins, OBJECT_END when the object closes there, or NOT_READ (past every
// limit) when the value does not end before `limit` or nothing an object
// holds follows it. A value that does not end gives -1, where nothing stands.
const OBJECT_END = -1;
const NOT_READ = Infinity;
function afterMember(buf, value, limit) {
  const i = afterSpace(buf, afterValue(buf, value, limit));
  if (buf[i] === CLOSE_OBJECT) return OBJECT_END;
  return buf[i] === COMMA ? afterSpace(buf, i + 1) : NOT_READ;
}

/**
 * The member `name` of the object that opens at `from`: { at } where its
 * value begins, { absent: true } when the object has no such member, or
 * { unknown: true } when the object could not be read to that point before
 * `limit` (or is not written as an object is).
 */
function memberOf(buf, from, name, limit) {
  const unknown = { unknown: true };
  let i = afterSpace(buf, from + 1);
  if (buf[i] === CLOSE_OBJECT) return { absent: true };
  while (i < limit) {
    const member = memberAt(buf, i, limit);
    if (!member) return unknown;
    if (member.key === name) return member.value < limit ? { at: member.value } : unknown;
    i = afterMember(buf, member.value, limit);
    if (i === OBJECT_END) return { absent: true };
  }
  return unknown;
}

// Where a member that must be a list begins, or -1.
function listMember(buf, from, name, limit) {
  const member = memberOf(buf, from, name, limit);
  return member.at !== undefined && buf[member.at] === OPEN_LIST ? member.at : -1;
}

/**
 * Where the list of entries begins: { at }, the index of its `[`. Null when
 * the file is not laid out in one of the ways below; the caller then reads it
 * whole, if it is small.
 *
 *   [ { …, "results": [ entries ] }, … ]   the CLI's: the first iteration's
 *   [ entries ]                            a list whose first entry has no "results"
 *   { "results": [ entries ] }             or "testResults"
 */
function layoutOf(buf, budget = LAYOUT_BYTES) {
  const limit = Math.min(buf.length, budget);
  const first = afterSpace(buf, 0);
  if (buf[first] === OPEN_LIST) {
    const element = afterSpace(buf, first + 1);
    if (buf[element] !== OPEN_OBJECT) return null;
    const results = memberOf(buf, element, 'results', limit);
    if (results.absent) return { at: first };
    return results.at !== undefined && buf[results.at] === OPEN_LIST ? { at: results.at } : null;
  }
  if (buf[first] !== OPEN_OBJECT) return null;
  for (const name of ['results', 'testResults']) {
    const at = listMember(buf, first, name, limit);
    if (at >= 0) return { at };
  }
  return null;
}

class ResultsFileError extends Error {}

// What a byte is to the reader outside a string. Any other byte (of a number,
// of a name, a colon) is 0. The order is used: up to SPACE a byte changes
// nothing inside an entry, from CLOSE on it may end one.
const SPACE = 1;
const STRING = 2;
const OPEN = 3;
const CLOSE = 4;
const NEXT = 5;
const KIND = new Uint8Array(256);
for (const c of [0x20, 0x0a, 0x0d, 0x09]) KIND[c] = SPACE;
KIND[QUOTE] = STRING;
KIND[OPEN_LIST] = OPEN;
KIND[OPEN_OBJECT] = OPEN;
KIND[CLOSE_LIST] = CLOSE;
KIND[CLOSE_OBJECT] = CLOSE;
KIND[COMMA] = NEXT;

// Between two entries: nothing is expected yet, or an entry is due after a comma.
const NONE = -1;
const DUE = -2;

// How far into a string the reader goes byte by byte.
const NEAR_BYTES = 48;

// Whether the quote at `q` closes its string: an even number of backslashes
// stands before it. `opened` is where the string opened.
function closesString(buf, q, opened) {
  let k = q - 1;
  while (k > opened && buf[k] === BACKSLASH) k -= 1;
  return (q - 1 - k) % 2 === 0;
}

// The start of a string, byte by byte, an escape and its character together.
// Stops at the string's end (`opened` is then -1) or at `near`.
function passNear(buf, st, near) {
  let i = st.i;
  while (i < near) {
    const c = buf[i];
    i += c === BACKSLASH ? 2 : 1;
    if (c === QUOTE) {
      st.opened = -1;
      break;
    }
  }
  st.i = i;
}

// The rest of a long string, by a search for its next quote, which the
// backslashes before it tell closing or not. A quote past `limit` is awaited
// (`far`): the bytes before it are not looked at again.
function passFar(buf, st, limit) {
  if (st.quote < st.i) st.quote = buf.indexOf(QUOTE, st.i);
  if (st.quote < 0) st.quote = buf.length;
  st.far = st.quote >= limit;
  if (st.far) {
    st.i = limit;
    return;
  }
  if (closesString(buf, st.quote, st.opened)) st.opened = -1;
  st.i = st.quote + 1;
}

// Inside a string. A short one, most are, is passed byte by byte. The two
// ways are not mixed while a quote is awaited: a place reached by the search
// is not known to be outside an escape.
function passString(buf, st, limit) {
  if (!st.far) {
    passNear(buf, st, Math.min(limit, st.i + NEAR_BYTES));
    if (st.opened < 0 || st.i >= limit) return;
  }
  passFar(buf, st, limit);
}

// An entry's end at `i`: the comma after it (NEXT), or the end of the list.
// Returns what `start` becomes.
function entryEnd(buf, start, i, kind, spans) {
  if (start === DUE || (kind === NEXT && start < 0)) throw new ResultsFileError('The results file holds a list with an empty place in it.');
  if (kind === CLOSE && buf[i] !== CLOSE_LIST) throw new ResultsFileError('The results file is not written as a list of entries.');
  if (start >= 0) spans.push([start, i]);
  return kind === NEXT ? DUE : NONE;
}

// Between two entries: until one begins (`start` is then its place, and its
// first byte is not passed), the list ends or `limit` is reached. Returns
// whether the list has ended.
function passBetween(buf, st, limit, spans) {
  let i = st.i;
  let ended = false;
  while (i < limit) {
    const kind = KIND[buf[i]];
    if (kind === SPACE) {
      i += 1;
      continue;
    }
    if (kind >= CLOSE) {
      // The list's end; a comma here, or an end after one, is refused.
      st.start = entryEnd(buf, st.start, i, kind, spans);
      i += 1;
      ended = true;
    } else {
      st.start = i;
    }
    break;
  }
  st.i = i;
  return ended;
}

// What a byte of an entry adds to the lists and objects open inside it.
const DEPTH_STEP = new Int8Array(NEXT + 1);
DEPTH_STEP[OPEN] = 1;
DEPTH_STEP[CLOSE] = -1;

// Inside an entry, outside a string: until a string opens, the entry ends or
// `limit` is reached. Returns whether the list has ended with the entry.
// This loop is the cost of reading a file: it works on its own variables and
// calls nothing a byte.
function passEntry(buf, st, limit, spans) {
  let { i, depth } = st;
  let ended = false;
  while (i < limit) {
    const kind = KIND[buf[i]];
    i += 1;
    if (kind <= SPACE) continue;
    if (kind === STRING) {
      st.opened = i - 1;
      break;
    }
    if (depth > 0 || kind === OPEN) {
      depth += DEPTH_STEP[kind];
      continue;
    }
    // A comma or an end at the entry's own level: the entry's end.
    st.start = entryEnd(buf, st.start, i - 1, kind, spans);
    ended = kind === CLOSE;
    break;
  }
  st.i = i;
  st.depth = depth;
  return ended;
}

// Outside a string: until one opens, an entry ends, the list ends or `limit`
// is reached. Returns whether the list has ended. Between two entries at
// `limit`, passEntry() has nothing left to read.
function passOutside(buf, st, limit, spans) {
  if (st.start < 0 && passBetween(buf, st, limit, spans)) return true;
  return passEntry(buf, st, limit, spans);
}

/**
 * The reader of the list that opens at `at`. `read(maxBytes)` looks at that
 * many bytes more and returns the places of the entries that ended in them,
 * each [start, end) in `buf`; `done` is true once the list has closed. Throws
 * a ResultsFileError for a list that is not written as one, that ends before
 * it closes, or that holds an entry longer than `maxEntryBytes`.
 */
function spanReader(buf, at, maxEntryBytes = MAX_ENTRY_BYTES) {
  // Where the reading is, kept between two calls of read().
  const st = {
    i: at + 1,
    start: NONE,    // where the entry being read began; NONE or DUE between two entries
    depth: 0,       // lists and objects open inside the entry
    opened: -1,     // where the string being read opened; -1 outside a string
    quote: -1,      // the next quote of that string, when it is known already
    far: false,     // that quote is awaited
  };
  const reader = { done: false };

  reader.read = (maxBytes) => {
    const spans = [];
    const limit = Math.min(buf.length, st.i + maxBytes);
    while (st.i < limit && !reader.done) {
      if (st.opened >= 0) passString(buf, st, limit);
      else reader.done = passOutside(buf, st, limit, spans);
    }
    // An entry is read in one piece: one too long for that stops the reading.
    const longest = spans.reduce((most, [from, to]) => Math.max(most, to - from), st.start < 0 ? 0 : st.i - st.start);
    if (longest > maxEntryBytes) {
      throw new ResultsFileError(`One request of the run holds more than ${Math.floor(maxEntryBytes / 1048576)} MB with its answer: a request that long is not read.`);
    }
    if (!reader.done && st.i >= buf.length) throw new ResultsFileError('The results file ends before its list of entries does.');
    return spans;
  };
  return reader;
}

module.exports = { layoutOf, spanReader, memberOf, ResultsFileError, MAX_ENTRY_BYTES, LAYOUT_BYTES };
