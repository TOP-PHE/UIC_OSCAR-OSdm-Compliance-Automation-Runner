// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * collectionFingerprint.js — #1671: the collection a run starts, compared
 * with the one the release published. Pure: no file is read here.
 *
 * The release publishes a manifest (collection-manifest.json, beside this
 * file, so in the server's image): the collection's version and the SHA-256
 * of every file a run copies. The server holds the collection in a folder of
 * the machine, which the image does not contain; what it finds there is
 * compared with the manifest:
 *
 *   same            every file is as published
 *   differs         the version is the published one, files are not
 *   other_version   the folder holds another version than the published one:
 *                   its files are not compared
 *   unreadable      the folder could not be read
 *   not_compared    nothing to compare (no manifest, or the collection is
 *                   the run pod's own)
 *
 * A line end is not compared: a checkout writes LF or CR LF by the machine's
 * git settings, and neither JavaScript, YAML nor JSON reads the two
 * differently.
 */

const crypto = require('node:crypto');

const STATES = Object.freeze(['same', 'differs', 'other_version', 'unreadable', 'not_compared']);
const KINDS = Object.freeze(['changed', 'added', 'missing']);

// What stands for a hash when an entry of the folder is not a plain file a
// run would copy (a link, a device), or is too large to be one of ours.
const NOT_A_FILE = 'not-a-file';
const TOO_LARGE = 'too-large';

const NAMED_AT_MOST = 5;
const NAME_LENGTH = 120;
const HEX_64 = /^[0-9a-f]{64}$/;
const CR_LF = Buffer.from([13, 10]);

/** The SHA-256 of a file's content, each CR LF read as LF. */
function hashOf(content) {
  const hash = crypto.createHash('sha256');
  let from = 0;
  let at = content.indexOf(CR_LF);
  while (at !== -1) {
    hash.update(content.subarray(from, at));
    from = at + 1;
    at = content.indexOf(CR_LF, from);
  }
  hash.update(from === 0 ? content : content.subarray(from));
  return hash.digest('hex');
}

/** One value for a whole set of files: { name: hash }, in the order of the names. */
function fingerprintOf(files) {
  const hash = crypto.createHash('sha256');
  for (const name of Object.keys(files).sort()) hash.update(`${JSON.stringify([name, files[name]])}\n`);
  return hash.digest('hex');
}

function isManifest(manifest) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return false;
  if (typeof manifest.collection !== 'string' || manifest.collection === '') return false;
  const files = manifest.files;
  if (!files || typeof files !== 'object' || Array.isArray(files)) return false;
  const names = Object.keys(files);
  return names.length > 0 && names.every((name) => HEX_64.test(files[name]));
}

/** What differs between the published files and those seen, by name. */
function differencesOf(published, seen) {
  const changed = [];
  const added = [];
  const missing = [];
  for (const name of Object.keys(seen)) {
    if (!Object.hasOwn(published, name)) added.push(name);
    else if (published[name] !== seen[name]) changed.push(name);
  }
  for (const name of Object.keys(published)) {
    if (!Object.hasOwn(seen, name)) missing.push(name);
  }
  return { changed: changed.sort(), added: added.sort(), missing: missing.sort() };
}

const NOTHING = Object.freeze({ changed: Object.freeze([]), added: Object.freeze([]), missing: Object.freeze([]) });

function notCompared(reason) {
  return { state: 'not_compared', reason, published: null, version: null, fingerprint: null, ...NOTHING };
}

/** The folder could not be read; `code` is the error's code, never its words. */
function unreadable(code) {
  const reason = /^[A-Z][A-Z0-9_]{0,30}$/.test(String(code)) ? String(code) : 'error';
  return { ...notCompared(reason), state: 'unreadable' };
}

/**
 * The comparison. `manifest` is the published one, `version` what the
 * folder's VERSION file says (null when it says nothing), `files` what was
 * found there: { name: hash }.
 */
function checkOf({ manifest, version, files }) {
  if (!isManifest(manifest)) return notCompared('no-manifest');
  const seen = files || {};
  const base = { published: manifest.collection, version: version || null, fingerprint: fingerprintOf(seen), reason: null };
  if (base.version !== manifest.collection) return { state: 'other_version', ...base, ...NOTHING };
  const differences = differencesOf(manifest.files, seen);
  const count = differences.changed.length + differences.added.length + differences.missing.length;
  return { state: count === 0 ? 'same' : 'differs', ...base, ...differences };
}

// A name as it can be written in a line of a run's log: the folder is the
// machine's, so a name found there is any text.
function shownName(name) {
  const plain = [...String(name)].map((c) => (c.codePointAt(0) < 32 || c.codePointAt(0) === 127 ? '?' : c)).join('');
  return plain.length > NAME_LENGTH ? `${plain.slice(0, NAME_LENGTH)}…` : plain;
}

function partOf(names, word) {
  if (names.length === 0) return null;
  const shown = names.slice(0, NAMED_AT_MOST).map(shownName).join(', ');
  const more = names.length > NAMED_AT_MOST ? `, and ${names.length - NAMED_AT_MOST} more` : '';
  return `${names.length} ${word} (${shown}${more})`;
}

/**
 * What a run's log says of the comparison: nothing for a collection as
 * published, and nothing where no comparison is made by design.
 * Returns { level, text } or null.
 */
function runLineOf(check) {
  if (check.state === 'differs') {
    const parts = [partOf(check.changed, 'changed'), partOf(check.added, 'added'), partOf(check.missing, 'missing')].filter(Boolean);
    return {
      level: 'error',
      text: `The collection this run starts is not the one the release published as ${check.published}: ${parts.join('; ')}. The run goes on; tell an administrator of this server.`,
    };
  }
  if (check.state === 'other_version') {
    return {
      level: 'info',
      text: `The collection this run starts is ${check.version || 'of no stated version'}; this server's release published ${check.published}. Its files were not compared.`,
    };
  }
  if (check.state === 'unreadable') {
    return {
      level: 'error',
      text: `The collection this run starts could not be compared with the release's: its folder could not be read (${check.reason}). The run goes on; tell an administrator of this server.`,
    };
  }
  if (check.state === 'not_compared' && check.reason === 'no-manifest') {
    return { level: 'info', text: 'The collection this run starts was not compared with a release\'s: this server holds no published manifest.' };
  }
  return null;
}

/** The figures the metrics give: one state, and the files by kind of difference. */
function measuresOf(check) {
  const state = STATES.includes(check?.state) ? check.state : 'not_compared';
  const files = {};
  for (const kind of KINDS) files[kind] = Array.isArray(check?.[kind]) ? check[kind].length : 0;
  return { state, files };
}

module.exports = {
  STATES,
  KINDS,
  NOT_A_FILE,
  TOO_LARGE,
  NAMED_AT_MOST,
  hashOf,
  fingerprintOf,
  isManifest,
  differencesOf,
  notCompared,
  unreadable,
  checkOf,
  runLineOf,
  measuresOf,
};
