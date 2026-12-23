#!/usr/bin/env node
/*
Copyright UIC, Union Internationale des Chemins de fer
Licensed under the Apache License, Version 2.0 (the "License");
http://www.apache.org/licenses/LICENSE-2.0
*/

'use strict';

/**
 * Generates Oscar_Server/src/utils/collection-manifest.sha256 (#1671): the
 * version of Bruno_Collection/ and the SHA-256 of every file a run copies,
 * as `sha256sum` prints them.
 * It is what a release publishes of its collection: the file is in the
 * server's image, and the server compares the collection it holds with it at
 * each run (src/worker/collectionCheck.js, which this script reads the
 * folder with).
 *
 *   cd Oscar_Server && node scripts/generate-collection-manifest.js
 *
 * Run it in the pull request of a release whose collection is a new version:
 * a test fails until the manifest is the current release's collection. Run
 * it on a clean checkout: a file of your own left in the collection's folders
 * would be written as published (the same test refuses it).
 */

const fs = require('node:fs');
const path = require('node:path');
const { filesOf, MANIFEST_FILE } = require('../src/worker/collectionCheck');
const { manifestText } = require('../src/utils/collectionFingerprint');

const REPO = path.resolve(__dirname, '..', '..');
const COLLECTION = path.join(REPO, 'Bruno_Collection');

async function main() {
  const files = await filesOf(COLLECTION);
  const collection = fs.readFileSync(path.join(COLLECTION, 'VERSION'), 'utf8').trim();
  fs.writeFileSync(MANIFEST_FILE, manifestText({ collection, files }));
  process.stdout.write(`Wrote ${Object.keys(files).length} files of ${collection} to ${path.relative(REPO, MANIFEST_FILE)}\n`);
}

main().catch((err) => {
  process.stderr.write(`${err.stack || err}\n`);
  process.exit(1);
});
