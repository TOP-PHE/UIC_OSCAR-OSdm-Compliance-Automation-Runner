// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * runDatafile.js — the data file as the runs read it, read once per version
 * (#1235).
 *
 * At each run's start the data file was decrypted and parsed up to seven
 * times on the server's thread: four times by the runner's checks, then by
 * GET /data/:filename, which made the run's copy (framework warnings, trip
 * calendars, template check). On the simulator's data file (1.7 MB) that is
 * about 150 ms a run, and every run of a batch reads the same file.
 *
 * - forChecks(path): the parsed file, frozen, for the runner's checks (they
 *   only read it). One read per version of the file; runs starting together
 *   share it.
 * - runCopy(companyId, version, make): the run's copy, made once per version
 *   of the data file, the Test Framework and the Test Data, which the caller
 *   puts in `version`.
 *
 * Kept per path and per company, within two bounds each (sizedCache.js): at
 * most MAX_ENTRIES, and MAX_KEPT_CHARS of data file text in all, the least
 * recently used dropped first. A data file is of the size its company gives
 * it, so a count alone would not bound what is kept. A file over an eighth of
 * the room is not kept: it is read again when asked. Never across companies:
 * the copy is kept under the company the run's secret was issued for.
 *
 * A parsed file is counted for what its text holds, not for its layout on
 * disk (textHeld(), #1614): OSCAR writes a data file indented, a third of the
 * file and more, and the parsed file holds none of that. A run's copy is the
 * bytes it is served: it is counted for them.
 */

const fs = require('node:fs');
const { decryptFromFileAsync } = require('./at-rest');
const { createSizedCache } = require('./sizedCache');

const MAX_ENTRIES = 32;
// Of data file text, for the parsed files and for the runs' copies each. The
// parsed file takes a few times its text in memory.
const MAX_KEPT_CHARS = 48 * 1024 * 1024;
const forChecksByPath = createSizedCache({ maxEntries: MAX_ENTRIES, maxChars: MAX_KEPT_CHARS });
const runCopyByCompany = createSizedCache({ maxEntries: MAX_ENTRIES, maxChars: MAX_KEPT_CHARS });
// The reads under way, by path: the runs starting together share one.
const reading = new Map();

/**
 * The version of a file on disk, from a `{ bigint: true }` stat: OSCAR writes
 * a data file as a new file renamed over the old one (a new inode), and any
 * write in place changes its times to the nanosecond.
 */
function fileVersion(stat) {
  return `${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}:${stat.ino}`;
}

/**
 * What the text of a data file holds, however it is laid out: its length
 * less each line break and the blanks and tabs that follow it. A line break
 * is never inside a JSON string, so nothing of a value is left out, and a
 * file written without a layout is counted for its length. One search a
 * line: 3 ms for 7 MB.
 */
function textHeld(buf) {
  let layout = 0;
  let at = buf.indexOf(0x0a);
  while (at !== -1) {
    let next = at + 1;
    while (buf[next] === 0x20 || buf[next] === 0x09) next += 1;
    layout += next - at;
    at = buf.indexOf(0x0a, next);
  }
  return buf.length - layout;
}

/** Freezes a parsed value and everything in it, without recursion. */
function deepFreeze(value) {
  const stack = [value];
  while (stack.length > 0) {
    const v = stack.pop();
    if (v === null || typeof v !== 'object' || Object.isFrozen(v)) continue;
    Object.freeze(v);
    for (const key of Object.keys(v)) stack.push(v[key]);
  }
  return value;
}

/**
 * The data file at `path`, parsed and frozen: { value, from } where `from`
 * is 'file' when it was read now, 'memory' when it was kept. Rejects as the
 * read or the parse would.
 */
async function forChecks(path) {
  const version = fileVersion(await fs.promises.stat(path, { bigint: true }));
  const kept = forChecksByPath.get(path);
  if (kept?.version === version) return { value: kept.value, from: 'memory' };
  const underWay = reading.get(path);
  if (underWay?.version === version) return { value: await underWay.promise, from: 'memory' };
  const promise = decryptFromFileAsync(path).then((buf) => {
    const value = deepFreeze(JSON.parse(buf.toString('utf8')));
    // Counted for the text it was parsed from, less its layout.
    forChecksByPath.set(path, { version, value }, textHeld(buf));
    return value;
  });
  const entry = { version, promise };
  reading.set(path, entry);
  try {
    return { value: await promise, from: 'file' };
  } finally {
    if (reading.get(path) === entry) reading.delete(path);
  }
}

/**
 * The run's copy of a company's data file: { copy, from }. `make()` makes it
 * (synchronously) when none is kept for `version`; what it throws is thrown.
 * `sizeOf(copy)` says what the copy is counted for: the length of its text
 * (of its JSON, when the caller does not say).
 */
function runCopy(companyId, version, make, sizeOf = (copy) => JSON.stringify(copy).length) {
  const kept = runCopyByCompany.get(companyId);
  if (kept?.version === version) return { copy: kept.copy, from: 'memory' };
  const copy = make();
  runCopyByCompany.set(companyId, { version, copy }, sizeOf(copy));
  return { copy, from: 'file' };
}

/** Forgets everything kept (tests). */
function forgetAll() {
  forChecksByPath.clear();
  runCopyByCompany.clear();
  reading.clear();
}

/** What is kept: { checks, copies }, each { entries, chars } (tests). */
const stats = () => ({ checks: forChecksByPath.stats(), copies: runCopyByCompany.stats() });

module.exports = { forChecks, runCopy, fileVersion, deepFreeze, textHeld, forgetAll, stats, MAX_ENTRIES, MAX_KEPT_CHARS };
