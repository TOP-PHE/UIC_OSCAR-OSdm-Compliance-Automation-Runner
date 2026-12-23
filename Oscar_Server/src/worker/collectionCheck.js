// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * collectionCheck.js — #1671: reads the collection's folder and compares it
 * with the manifest the release published (utils/collectionFingerprint.js
 * holds the rules; this file only reads).
 *
 * What is read is what a run copies (run-pod/runLayout.js): the collection's
 * folders, file by file, and its two files. An entry a run would not copy as
 * a plain file (a link, a folder where a file is expected) is a difference.
 *
 * A file is read again only when it changed: its hash is kept with its size,
 * dates and inode, so a check of an unchanged folder lists it and reads no
 * content. A file system dates a file to a few milliseconds: a hash is kept
 * for later only when the file's dates were a while old when it was read
 * (SETTLED_MS), so a second change in the same instant as the first is read
 * too. Checks asked at the same moment share one reading.
 *
 * In pod mode nothing is compared: the collection a run starts is its pod's
 * image's, which the server does not hold. A folder that cannot be read is a
 * state of its own (unreadable), never "nothing to compare".
 */

const fs = require('node:fs');
const path = require('node:path');
const { COLLECTION_DIRS, COLLECTION_FILES } = require('../run-pod/runLayout');
const F = require('../utils/collectionFingerprint');

const MAX_ENTRIES = 5000;
const MAX_FILE_BYTES = 64 * 1024 * 1024;
const AT_ONCE = 32;
// A file whose dates are younger than this when it is read is read again at
// the next check.
const SETTLED_MS = 2000;
// How long a result answers the metrics without a new reading.
const FRESH_MS = 10_000;

const hashes = new Map();   // a file's path → { version, hash, settled }
let inFlight = null;
let last = null;            // { check, at }

const versionOf = (stat) => `${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}:${stat.ino}`;

async function statOrNull(file) {
  try {
    return await fs.promises.lstat(file, { bigint: true });
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

// The entries a run would meet, in the order they are found: { name, file,
// plain }. `name` is the path from the collection's folder, with "/".
// What the collection's folder holds of what a run copies: its folders, and
// what stands where a file (or a folder) is expected.
async function topOf(root) {
  const tops = await Promise.all([...COLLECTION_DIRS, ...COLLECTION_FILES].map(async (name) => {
    const file = path.join(root, name);
    return { name, file, stat: await statOrNull(file) };
  }));
  const entries = [];
  const folders = [];
  for (const { name, file, stat } of tops.filter((top) => top.stat)) {
    const isFolder = COLLECTION_DIRS.includes(name);
    if (isFolder && stat.isDirectory()) folders.push({ name, file });
    else entries.push({ name, file, plain: !isFolder && stat.isFile() });
  }
  return { entries, folders };
}

// What a level of folders holds: its entries, and the folders one level down.
async function levelOf(folders) {
  const lists = await Promise.all(folders.map(async (folder) => (
    { folder, found: await fs.promises.readdir(folder.file, { withFileTypes: true }) })));
  const entries = [];
  const deeper = [];
  for (const { folder, found } of lists) {
    for (const entry of found) {
      const here = { name: `${folder.name}/${entry.name}`, file: path.join(folder.file, entry.name) };
      if (entry.isDirectory()) deeper.push(here);
      else entries.push({ ...here, plain: entry.isFile() });
    }
  }
  return { entries, deeper };
}

// One level of folders at a time: a folder's depth is the collection's own.
// The limit counts the folders gone into with the entries, so that folders
// with nothing in them are bounded too.
async function entriesOf(root, maxEntries) {
  const top = await topOf(root);
  const entries = top.entries;
  let folders = top.folders;
  let seen = entries.length + folders.length;
  while (folders.length > 0) {
    const level = await levelOf(folders);
    seen += level.entries.length + level.deeper.length;
    if (seen > maxEntries) {
      entries.push(...level.entries.slice(0, Math.max(0, maxEntries - entries.length)));
      return { entries, cut: true };
    }
    entries.push(...level.entries);
    folders = level.deeper;
  }
  return { entries, cut: false };
}

async function hashOfEntry(entry, nowMs) {
  if (!entry.plain) return F.NOT_A_FILE;
  const stat = await statOrNull(entry.file);
  if (!stat) return null;
  if (!stat.isFile()) return F.NOT_A_FILE;
  if (stat.size > MAX_FILE_BYTES) return F.TOO_LARGE;
  const version = versionOf(stat);
  const kept = hashes.get(entry.file);
  if (kept?.settled && kept.version === version) return kept.hash;
  // Dates after now (a clock put back, a date written by hand) never settle.
  const youngest = stat.mtimeNs > stat.ctimeNs ? stat.mtimeNs : stat.ctimeNs;
  const settled = BigInt(Math.round(nowMs)) * 1_000_000n - youngest > BigInt(SETTLED_MS) * 1_000_000n;
  const hash = F.hashOf(await fs.promises.readFile(entry.file));
  hashes.set(entry.file, { version, hash, settled });
  return hash;
}

/** What the folder holds: { name: hash }, for the files a run copies. */
async function filesOf(root, { nowMs = Date.now(), maxEntries = MAX_ENTRIES } = {}) {
  const { entries, cut } = await entriesOf(root, maxEntries);
  // A file's name is a key: the object has no prototype, so a file named as
  // a member every object has is a file like another.
  const files = Object.create(null);
  // A few files at a time: a folder of thousands of files must not open them
  // all at once.
  for (let at = 0; at < entries.length; at += AT_ONCE) {
    const part = entries.slice(at, at + AT_ONCE);
    const found = await Promise.all(part.map((entry) => hashOfEntry(entry, nowMs)));
    part.forEach((entry, i) => { if (found[i] !== null) files[entry.name] = found[i]; });
  }
  if (cut) files[`(over ${maxEntries} entries: the others were not read)`] = F.NOT_A_FILE;
  const read = new Set(entries.map((entry) => entry.file));
  for (const file of hashes.keys()) if (!read.has(file)) hashes.delete(file);
  return files;
}

async function versionIn(root) {
  try {
    return (await fs.promises.readFile(path.join(root, 'VERSION'), 'utf8')).trim() || null;
  } catch {
    return null;
  }
}

/** The folder `root` compared with `manifest`. Throws when the folder cannot be read. */
async function compareFolder(root, manifest, options) {
  if (!F.isManifest(manifest)) return F.notCompared('no-manifest');
  const [version, files] = await Promise.all([versionIn(root), filesOf(root, options)]);
  return F.checkOf({ manifest, version, files });
}

// The manifest the release published: a file of the server's image, read once.
const MANIFEST_FILE = path.join(__dirname, '..', 'utils', 'collection-manifest.sha256');
let published;
function publishedManifest() {
  if (published === undefined) {
    try {
      published = F.manifestFrom(fs.readFileSync(MANIFEST_FILE, 'utf8'));
    } catch {
      published = null;
    }
  }
  return published;
}

const podMode = () => String(process.env.RUN_ISOLATION || 'local').trim().toLowerCase() === 'pod';

async function readNow() {
  let check;
  try {
    const root = process.env.COLLECTION_PATH || '';
    if (podMode()) check = F.notCompared('pod');
    else if (!root) check = F.notCompared('no-collection');
    else check = await compareFolder(root, publishedManifest());
  } catch (err) {
    check = F.unreadable(err?.code);
  }
  last = { check, at: Date.now() };
  return check;
}

/** The collection the server holds, compared now. Never throws. */
function checkCollection() {
  if (!inFlight) inFlight = readNow().finally(() => { inFlight = null; });
  return inFlight;
}

/** The last comparison, made again when it is older than a few seconds. Never throws. */
function currentCheck() {
  if (last && Date.now() - last.at < FRESH_MS) return Promise.resolve(last.check);
  return checkCollection();
}

function _forget() {
  hashes.clear();
  last = null;
}

module.exports = {
  MAX_ENTRIES,
  MAX_FILE_BYTES,
  FRESH_MS,
  SETTLED_MS,
  MANIFEST_FILE,
  filesOf,
  compareFolder,
  publishedManifest,
  checkCollection,
  currentCheck,
  _forget,
};
