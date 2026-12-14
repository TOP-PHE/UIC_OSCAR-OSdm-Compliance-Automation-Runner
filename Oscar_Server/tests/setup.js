// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * tests/setup.js — Loaded before every test file (jest setupFiles)
 *
 * Sets the env vars required for the app modules to load:
 * - ENCRYPTION_KEY: fixed test value (64 hex chars = 32 bytes)
 * - COLLECTION_PATH / BRU_CMD: dummy values (tests don't actually run Bruno)
 * - OSCAR_DB_PATH: per-test-process unique temp file so suites run in parallel
 * - NODE_ENV: 'test' (silences pino-pretty banner, sets info-level logs)
 *
 * And makes the two folders the modules expect: the dummy collection's, and
 * the server's data folder (data/), which a server's start makes.
 *
 * Each test file gets a FRESH database. To reset between tests within one
 * file, use the helpers in tests/helpers/db.js.
 */

const path = require('path');
const os   = require('os');
const fs   = require('fs');

process.env.NODE_ENV       = 'test';
process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
process.env.COLLECTION_PATH = path.join(os.tmpdir(), 'oscar-test-collection');
process.env.BRU_CMD         = 'bru-test-stub';
process.env.LOG_LEVEL       = 'silent';   // keep test output clean
// The suite's fixtures use local/example api_base + token_url values
// ("https://x", "https://vendor.example"). The S5 URL policy (utils/urlPolicy)
// would reject those as non-public, so the suite runs as a self-hosted box that
// permits private targets. Tests that exercise the policy's blocking flip this
// off themselves (it is read at call time); see url-policy.test.js and the
// store/use-time route tests.
process.env.ALLOW_PRIVATE_TARGETS = '1';
// A server loaded by a test starts the checkpoint thread, which would analyze
// the tables a minute in (#1238): in a long test file, after Jest has torn it
// down. db-statistics.test.js sets its own value.
process.env.OSCAR_DB_OPTIMIZE = 'off';

// Unique DB per test file (jest runs files in parallel by default). The name
// carries the run's id (tests/global-setup.js), so that the global teardown
// removes the databases of this run and of no other (#583). "solo" is a test
// file run without Jest's global setup.
const tmpDb = path.join(os.tmpdir(), `oscar-test-${process.env.OSCAR_TEST_RUN || 'solo'}-${process.pid}-${Date.now()}.db`);
process.env.OSCAR_DB_PATH = tmpDb;

// Ensure dummy collection dir exists so module load doesn't fail
if (!fs.existsSync(process.env.COLLECTION_PATH)) {
  fs.mkdirSync(process.env.COLLECTION_PATH, { recursive: true });
}

// The server's data folder. A server makes it at its start: db.js makes the
// folder of its database, which is data/ unless OSCAR_DB_PATH names another.
// This file names another (above), so under test nothing made data/ until a
// test stored a data file or a report there, and GET /health, whose write
// test needs the folder, answered 503 (ENOENT) in a test file run first in a
// fresh copy. The folder is made here and nothing is written in it: one that
// cannot be written still fails the tests that ask /health, and one that
// cannot be made fails here, with its path.
fs.mkdirSync(path.resolve(__dirname, '..', 'data'), { recursive: true });

// Cleanup: remove the test DB after the process exits. This works on Linux.
// On Windows the database is still open at this point and cannot be removed:
// there, tests/global-teardown.js removes it once the process has ended.
process.on('exit', () => {
  try { fs.unlinkSync(tmpDb); } catch (_) { /* ignore */ }
  try { fs.unlinkSync(tmpDb + '-journal'); } catch (_) { /* ignore */ }
  try { fs.unlinkSync(tmpDb + '-shm'); } catch (_) { /* ignore */ }
  try { fs.unlinkSync(tmpDb + '-wal'); } catch (_) { /* ignore */ }
});
