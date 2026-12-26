// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * journal.js — the administration journal (`<data>/audit.log`) can be checked
 * (#1683).
 *
 * Each line the simulator writes is tied to the line before it: it carries
 * its place (`seq`) and a `tie`, the SHA-256 of the tie before it and of what
 * the line says. A line removed, changed or moved then shows: the ties after
 * it no longer hold. The lines written before this change carry no tie: the
 * check starts at the first line that has one, and says how many came before.
 *
 * The end of the journal is known twice: in the process while it runs, and in
 * `<data>/audit.head` for the next start. A journal that ends before the place
 * the simulator last wrote had lines removed at its end, and a journal with
 * tied lines whose end was not written down, or does not read, had that file
 * removed or changed (`end_unknown`). A journal that goes one line further
 * than the end written down is taken as it is: the process stopped between
 * its two writes. One that goes further than that had lines added
 * (`end_added`, #1723). What a start finds that way is written in the journal
 * itself (`journal_break_found`), so that it is still said after the next
 * start.
 *
 * #1723: the journal is read a piece at a time, at a start and at a check,
 * so its size is no limit: nothing is kept of a line once it is walked but
 * where the tied part ends, the first breaks and what the caller asks to be
 * handed (`onEntry`).
 *
 * What this does not do: the tie holds no secret, so whoever can write the
 * data folder can write a journal that holds. Each line's place and tie also
 * go to the process's log, which is kept elsewhere.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const { StringDecoder } = require('node:string_decoder');

const TIE_START = 'osdm-simulator-journal-v1';
const HEAD_FORMAT = 1;
// #1723: the journal is read in pieces of this size.
const PIECE_BYTES = 1024 * 1024;
// A line the simulator writes is a few hundred characters, and the longest,
// the states of every account, about 150 an account. One longer than this is
// not kept to be read: it counts as a line that does not read.
const MAX_LINE_CHARS = 8 * 1024 * 1024;
const MAX_BREAKS_LISTED = 20;
const TIED = /^(.*),"tie":"([0-9a-f]{64})"\}$/;
// What a break is, in one word.
const KINDS = Object.freeze(['changed', 'missing', 'moved', 'untied', 'unreadable', 'start_missing', 'end_removed', 'end_added', 'end_unknown']);
// The line a start writes when the journal's end is not the one last written.
const BREAK_FOUND = 'journal_break_found';

const sha256 = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex');
const tieOf = (prev, body) => sha256(`${prev}\n${body}`);

/** The text of a line: what it says, then its tie. */
function tiedLine(entry, seq, prev) {
  const body = JSON.stringify({ ...entry, seq });
  const tie = tieOf(prev, body);
  return { text: `${body.slice(0, -1)},"tie":"${tie}"}`, tie };
}

/** One line as read: { entry, tie, body } when it is tied, { entry } when it is not, null when it does not read. */
function readLine(line) {
  const tied = TIED.exec(line);
  try {
    if (!tied) {
      const entry = JSON.parse(line);
      return entry && typeof entry === 'object' && !Array.isArray(entry) && entry.tie === undefined ? { entry } : null;
    }
    const body = `${tied[1]}}`;
    const entry = JSON.parse(body);
    return entry && typeof entry === 'object' && Number.isInteger(entry.seq) ? { entry, tie: tied[2], body } : null;
  } catch {
    return null;
  }
}

/**
 * What breaks the tie at a tied line, in one word, or null: the line is read
 * against the tied line before it (`last`, null for the first tied line).
 */
function tieBreakOf(last, read) {
  const { seq } = read.entry;
  if (last === null) {
    if (seq !== 1) return 'start_missing';
    return read.tie === tieOf(TIE_START, read.body) ? null : 'changed';
  }
  if (seq > last.seq + 1) return 'missing';
  if (seq < last.seq + 1) return 'moved';
  return read.tie === tieOf(last.tie, read.body) ? null : 'changed';
}

/**
 * Walks the journal a line at a time: `line(text)` for each line in order (an
 * empty one counts for its place only), `unreadable()` for a line that was not
 * kept to be read, then `found()`. It answers how many lines there are
 * (`total`), how many came before the tie started (`before`), how many are
 * tied (`tied`), the breaks met (`breakCount`, and the first `maxBreaks` of
 * them in `breaks`: { line, kind }, the line counted from 1) and where the
 * tied part ends (`last`: { seq, tie }, null when no line is tied). A break
 * an earlier start found and wrote down is a break of this walk too. A tied
 * entry is handed to `onEntry` and not kept.
 */
function createWalk({ onEntry = () => {}, maxBreaks = MAX_BREAKS_LISTED } = {}) {
  const breaks = [];
  let breakCount = 0;
  let before = 0;
  let total = 0;
  let tied = 0;
  let at = 0;
  let last = null;
  const broken = (kind) => {
    breakCount += 1;
    if (breaks.length < maxBreaks) breaks.push({ line: at, kind });
  };
  function unreadable() {
    at += 1;
    total += 1;
    broken('unreadable');
  }
  function line(text) {
    if (text === '') {
      at += 1;
      return;
    }
    const read = readLine(text);
    if (read === null) {
      unreadable();
      return;
    }
    at += 1;
    total += 1;
    if (read.tie === undefined) {
      if (last === null) before += 1;
      else broken('untied');
      return;
    }
    const kind = tieBreakOf(last, read);
    if (kind !== null) broken(kind);
    // The walk goes on from what the line says of itself: one break is one line of the report.
    last = { seq: read.entry.seq, tie: read.tie };
    tied += 1;
    onEntry(read.entry);
    if (read.entry.action === BREAK_FOUND) broken(KINDS.includes(read.entry.kind) ? read.entry.kind : 'changed');
  }
  return { line, unreadable, found: () => ({ total, before, tied, breaks, breakCount, last }) };
}

/**
 * Walks the journal's text, whole. Answers what createWalk() finds, with
 * every break and the tied entries in order (`entries`).
 */
function scan(text) {
  const entries = [];
  const walk = createWalk({ onEntry: (entry) => entries.push(entry), maxBreaks: Infinity });
  for (const line of String(text).split('\n')) walk.line(line);
  return { ...walk.found(), entries };
}

/** The journal's end against the end the simulator knows: a break, or null. */
function endBreak(last, head, total) {
  if (!head) return null;
  const seq = last ? last.seq : 0;
  if (seq < head.seq) return { line: total, kind: 'end_removed' };
  if (seq > head.seq) return { line: total, kind: 'end_added' };
  if (last && last.tie !== head.tie) return { line: total, kind: 'changed' };
  return null;
}

// Cuts what is read into lines for a walk. A character cut by the end of a
// piece is read once whole. Of a line longer than MAX_LINE_CHARS nothing is
// kept: it is told to the walk as one line that does not read.
function lineFeeder(walk) {
  const decoder = new StringDecoder('utf8');
  // The line being read; null once it is longer than a line may be.
  let pending = '';
  const keep = (part) => {
    if (pending === null) return;
    pending = pending.length + part.length > MAX_LINE_CHARS ? null : pending + part;
  };
  function take(text) {
    let from = 0;
    for (let end = text.indexOf('\n'); end !== -1; end = text.indexOf('\n', from)) {
      keep(text.slice(from, end));
      if (pending === null) walk.unreadable();
      else walk.line(pending);
      pending = '';
      from = end + 1;
    }
    keep(text.slice(from));
  }
  return {
    bytes: (bytes) => take(decoder.write(bytes)),
    // What follows the last line break is a line too.
    end() {
      take(decoder.end());
      if (pending === null) walk.unreadable();
      else if (pending !== '') walk.line(pending);
    },
  };
}

// The journal, walked through one open file a piece at a time: what is read
// is the file as it was when it was opened, whatever is written to it
// meanwhile. { found } or { error }; a journal that is not there yet is an
// empty one.
function walkFile(file, { onEntry, pieceBytes = PIECE_BYTES } = {}) {
  const walk = createWalk({ onEntry });
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) return { error: 'ENOTFILE' };
    const feed = lineFeeder(walk);
    const piece = Buffer.alloc(Math.max(1, Math.min(pieceBytes, stat.size)));
    let at = 0;
    while (at < stat.size) {
      const got = fs.readSync(fd, piece, 0, Math.min(piece.length, stat.size - at), at);
      if (got === 0) break;
      feed.bytes(piece.subarray(0, got));
      at += got;
    }
    feed.end();
    return { found: walk.found() };
  } catch (error) {
    if (error.code === 'ENOENT') return { found: walk.found() };
    return { error: error.code || 'unreadable' };
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function readHead(headFile) {
  try {
    const head = JSON.parse(fs.readFileSync(headFile, 'utf8'));
    const ok = head?.format === HEAD_FORMAT && Number.isInteger(head.seq) && head.seq >= 0 && typeof head.tie === 'string';
    return ok ? { seq: head.seq, tie: head.tie } : null;
  } catch {
    return null;
  }
}

/**
 * The journal of a data folder. `write(file, text)` replaces a file as a whole
 * (accounts.js writeAtomically); `log` takes what goes to the process's log.
 */
function createJournal({ file, headFile, write, now = Date.now, log = () => {}, pieceBytes = PIECE_BYTES }) {
  // Where the tied part ends, as this process knows it.
  let head = null;

  // The journal as the start finds it, against the end the last process wrote
  // down. A journal that goes one line further is taken as it is (the process
  // stopped between its two writes); one that ends before, whose last line is
  // another, or that goes further than one line, is written down as a break.
  function start() {
    const read = walkFile(file, { pieceBytes });
    const kept = readHead(headFile);
    if (!read.found) {
      // The journal does not read (the check says so): the lines go on from the end written down.
      head = kept;
      return;
    }
    const { found } = read;
    head = found.last;
    if (!kept) {
      // Tied lines, and no end written down for them: that file was removed or changed.
      if (found.last) append({ by: 'system', action: BREAK_FOUND, kind: 'end_unknown', from: found.last.seq, to: found.last.seq });
      return;
    }
    const seq = found.last ? found.last.seq : 0;
    if (seq < kept.seq) append({ by: 'system', action: BREAK_FOUND, kind: 'end_removed', from: seq + 1, to: kept.seq });
    else if (seq === kept.seq && found.last && found.last.tie !== kept.tie) append({ by: 'system', action: BREAK_FOUND, kind: 'changed', from: seq, to: seq });
    // #1723: the process writes a line, then its end. One line past the end
    // written down is that; more were not written by it.
    else if (seq > kept.seq + 1) append({ by: 'system', action: BREAK_FOUND, kind: 'end_added', from: kept.seq + 1, to: seq });
  }

  /** Whether a line was ever tied here: before that, the accounts have nothing to be compared with. */
  const started = () => head !== null;

  /** One more line. Never throws for the head file: the line is written. */
  function append(entry) {
    const prev = head || { seq: 0, tie: TIE_START };
    const seq = prev.seq + 1;
    const line = tiedLine({ at: new Date(now()).toISOString(), ...entry }, seq, prev.tie);
    fs.appendFileSync(file, `${line.text}\n`, { mode: 0o600 });
    head = { seq, tie: line.tie };
    try {
      write(headFile, `${JSON.stringify({ format: HEAD_FORMAT, seq, tie: line.tie })}\n`);
    } catch (error) {
      log({ journalHeadError: error.code || error.message });
    }
    // A copy of the line's place outside the data folder.
    log({ journal: { seq, action: entry.action, tie: line.tie } });
    return { seq, tie: line.tie };
  }

  /**
   * The journal as it is now: its state and its breaks. Its tied entries are
   * handed in their order to `onEntry`, for who compares with them, and are
   * not kept here. When the journal does not read, what was handed before
   * that is of no use: the state says so.
   */
  function check({ onEntry } = {}) {
    const read = walkFile(file, { onEntry, pieceBytes });
    const checkedAt = now();
    if (!read.found) {
      return { state: 'unreadable', lines: 0, before: 0, tied: 0, breaks: 1, first: null, listed: [], checkedAt };
    }
    const { found } = read;
    const listed = [...found.breaks];
    let breaks = found.breakCount;
    const end = endBreak(found.last, head, found.total);
    if (end) {
      breaks += 1;
      if (listed.length < MAX_BREAKS_LISTED) listed.push(end);
    }
    let state = 'whole';
    if (breaks > 0) state = 'broken';
    else if (found.last === null) state = 'not_started';
    return {
      state, lines: found.total, before: found.before, tied: found.tied,
      breaks, first: listed[0] || null, listed, checkedAt,
    };
  }

  start();
  return { append, check, started };
}

module.exports = { createJournal, scan, tiedLine, tieOf, readLine, TIE_START, KINDS, BREAK_FOUND, MAX_BREAKS_LISTED, PIECE_BYTES, MAX_LINE_CHARS };
