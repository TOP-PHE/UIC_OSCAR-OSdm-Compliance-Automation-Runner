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
 * removed or changed (`end_unknown`). What a start finds that way is written
 * in the journal itself (`journal_break_found`), so that it is still said
 * after the next start.
 *
 * What this does not do: the tie holds no secret, so whoever can write the
 * data folder can write a journal that holds. Each line's place and tie also
 * go to the process's log, which is kept elsewhere.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');

const TIE_START = 'osdm-simulator-journal-v1';
const HEAD_FORMAT = 1;
// A journal past this size is not read whole for a check.
const MAX_CHECK_BYTES = 32 * 1024 * 1024;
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
 * Walks the journal's text. Answers its tied entries in order (`entries`), the
 * breaks met (`breaks`: { line, kind }, the line counted from 1), how many
 * lines came before the tie started (`before`) and where the tied part ends
 * (`last`: { seq, tie }, null when no line is tied). A break an earlier start
 * found and wrote down is a break of this walk too.
 */
function scan(text) {
  const lines = String(text).split('\n');
  const breaks = [];
  const entries = [];
  let before = 0;
  let total = 0;
  let last = null;
  lines.forEach((line, i) => {
    if (line === '') return;
    total += 1;
    const read = readLine(line);
    const at = i + 1;
    if (read === null) {
      breaks.push({ line: at, kind: 'unreadable' });
      return;
    }
    if (read.tie === undefined) {
      if (last === null) before += 1;
      else breaks.push({ line: at, kind: 'untied' });
      return;
    }
    const kind = tieBreakOf(last, read);
    if (kind !== null) breaks.push({ line: at, kind });
    // The walk goes on from what the line says of itself: one break is one line of the report.
    last = { seq: read.entry.seq, tie: read.tie };
    entries.push(read.entry);
    if (read.entry.action === BREAK_FOUND) breaks.push({ line: at, kind: KINDS.includes(read.entry.kind) ? read.entry.kind : 'changed' });
  });
  return { total, before, entries, breaks, last };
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

// The journal's text, read through one open file: its size is the size of what
// is read, whatever is written to it meanwhile.
function readText(file, maxBytes) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) return { error: 'ENOTFILE' };
    const { size } = stat;
    if (size > maxBytes) return { tooLarge: true };
    const bytes = Buffer.alloc(size);
    let read = 0;
    while (read < size) {
      const got = fs.readSync(fd, bytes, read, size - read, read);
      if (got === 0) break;
      read += got;
    }
    return { text: bytes.toString('utf8', 0, read) };
  } catch (error) {
    if (error.code === 'ENOENT') return { text: '' };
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
function createJournal({ file, headFile, write, now = Date.now, log = () => {}, maxBytes = MAX_CHECK_BYTES }) {
  // Where the tied part ends, as this process knows it.
  let head = null;

  // The journal as the start finds it, against the end the last process wrote
  // down. A journal that goes further is taken as it is (the process stopped
  // between its two writes); one that ends before, or whose last line is
  // another, is written down as a break.
  function start() {
    const read = readText(file, maxBytes);
    const kept = readHead(headFile);
    if (read.text === undefined) {
      // The journal does not read (the check says so): the lines go on from the end written down.
      head = kept;
      return;
    }
    const found = scan(read.text);
    head = found.last;
    if (!kept) {
      // Tied lines, and no end written down for them: that file was removed or changed.
      if (found.last) append({ by: 'system', action: BREAK_FOUND, kind: 'end_unknown', from: found.last.seq, to: found.last.seq });
      return;
    }
    const seq = found.last ? found.last.seq : 0;
    if (seq < kept.seq) append({ by: 'system', action: BREAK_FOUND, kind: 'end_removed', from: seq + 1, to: kept.seq });
    else if (seq === kept.seq && found.last && found.last.tie !== kept.tie) append({ by: 'system', action: BREAK_FOUND, kind: 'changed', from: seq, to: seq });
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

  /** The journal as it is now: its state, its breaks, and its tied entries for who compares with them. */
  function check() {
    const read = readText(file, maxBytes);
    const checkedAt = now();
    if (read.text === undefined) {
      return { state: 'unreadable', lines: 0, before: 0, tied: 0, breaks: 1, first: null, listed: [], entries: [], checkedAt };
    }
    const found = scan(read.text);
    const breaks = [...found.breaks];
    const end = endBreak(found.last, head, found.total);
    if (end) breaks.push(end);
    let state = 'whole';
    if (breaks.length > 0) state = 'broken';
    else if (found.last === null) state = 'not_started';
    return {
      state, lines: found.total, before: found.before, tied: found.entries.length,
      breaks: breaks.length, first: breaks[0] || null, listed: breaks.slice(0, MAX_BREAKS_LISTED),
      entries: found.entries, checkedAt,
    };
  }

  start();
  return { append, check, started };
}

module.exports = { createJournal, scan, tiedLine, tieOf, readLine, TIE_START, KINDS, BREAK_FOUND, MAX_BREAKS_LISTED, MAX_CHECK_BYTES };
