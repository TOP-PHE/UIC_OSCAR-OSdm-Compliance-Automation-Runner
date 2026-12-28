// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * serverFacts.js — what the Server Config page says of the server that
 * answers it (#1757): its version, its release, the collection it runs, what
 * runs the tests, what holds the data, and the system it runs on.
 *
 * Until #1757 the page showed a version written as a constant ("1.0.0") and a
 * platform ("linux") that named neither the image's system nor the machine's.
 *
 * In a container the system is the image's: the machine's own (a Docker
 * host's Ubuntu, its Docker, its proxy) is not visible from here.
 */

const { getVersionInfo, currentCollectionVersion } = require('./versionInfo');
const { deploymentKind } = require('./deployment');
const { isolationMode, MODES } = require('../worker/launcher');
const Components = require('./installedComponents');

/** The image the deployment names, when it names one: `sha256:` and 64 hex digits, else null. */
function imageDigestOf(env = process.env) {
  const digest = typeof env.OSCAR_IMAGE_DIGEST === 'string' ? env.OSCAR_IMAGE_DIGEST.trim() : '';
  return /^sha256:[0-9a-f]{64}$/.test(digest) ? digest : null;
}

/** Where a run's processes start: the launcher's own reading, one of its modes, else `unknown`. */
function runIsolationOf(mode = isolationMode()) {
  return MODES.includes(mode) ? mode : 'unknown';
}

/** The migration the database is at and the size of its file, from SQLite's own header. */
function databaseOf(get) {
  const number = (row, key) => (row && Number.isSafeInteger(row[key]) && row[key] >= 0 ? row[key] : null);
  let migration = null;
  let bytes = null;
  try {
    migration = number(get('SELECT MAX(version) AS v FROM schema_version'), 'v');
    const pages = number(get('PRAGMA page_count'), 'page_count');
    const size = number(get('PRAGMA page_size'), 'page_size');
    bytes = pages !== null && size !== null ? pages * size : null;
  } catch {
    // The page says "unknown": a card about the server does not fail on it.
  }
  return { migration, bytes };
}

let bruno; // read once: the command does not move while the server runs

function brunoVersionOf(env = process.env) {
  if (bruno === undefined) bruno = Components.brunoVersion(env.BRU_CMD || '');
  return bruno;
}

/**
 * The members #1757 adds to `server_info`, and the real `version`.
 * `get` is the database's own `get`.
 */
function serverFacts(get, env = process.env) {
  const versions = getVersionInfo();
  const known = (value) => (typeof value === 'string' && value !== '' && value !== 'unknown' ? value : null);
  return {
    version: known(versions.server_version),
    release: known(versions.release_label),
    collection_version: known(currentCollectionVersion()) || known(versions.collection_version),
    compatibility_status: versions.compatibility_status,
    bruno_version: brunoVersionOf(env),
    sqlite_version: known(process.versions.sqlite),
    openssl_version: known(process.versions.openssl),
    system: Components.systemOf(),
    database: databaseOf(get),
    deployment: deploymentKind(env),
    run_isolation: runIsolationOf(),
    image_digest: imageDigestOf(env),
  };
}

/** Tests only: read the Bruno command again. */
function _forget() {
  bruno = undefined;
}

module.exports = { serverFacts, imageDigestOf, runIsolationOf, databaseOf, brunoVersionOf, _forget };
