// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * loaded-server-process.js — a process that does what a test file loading
 * the server does, without Jest: the set-up of a test file, the server on
 * two free ports, loaded twice as a file that calls jest.resetModules() loads
 * it, then closeLoadedServers(). Started by loaded-server.test.js, and by
 * hand to see for oneself:
 *
 *   node tests/helpers/loaded-server-process.js
 *
 * It never calls process.exit() when all is well: it must end by itself,
 * which is what a test file's process has to do once its results are given.
 * Its last line on stdout says what was open before and after the closing,
 * load by load. When something still keeps it open GRACE_MS later, it names
 * it on stderr and ends with code 3, so that a fault is told in seconds.
 */

const path = require('node:path');

const GRACE_MS = 10000;
const READY_MS = 30000;
const SRC = path.resolve(__dirname, '..', '..', 'src') + path.sep;

require('../setup');
process.env.PORT = '0';
process.env.INTERNAL_PORT = '0';
// The thread is one of the two things to close: started here whatever the
// shell says (inline is a setting of a server, never of the tests).
process.env.OSCAR_DB_CHECKPOINTS = 'thread';

const { loadServer, closeLoadedServers } = require('./loaded-server');

// What jest.resetModules() does to the server: its modules are forgotten, so
// that the next load is a server and a db.js of their own, with listeners
// and a thread of their own. The helper is not of src/ and keeps its list.
function forgetServerModules() {
  for (const file of Object.keys(require.cache)) {
    if (file.startsWith(SRC)) delete require.cache[file];
  }
}

const loaded = [];
for (let i = 0; i < 2; i += 1) {
  forgetServerModules();
  loaded.push({ server: loadServer(), db: require('../../src/db/db') });
}

const open = () => loaded.map(({ server, db }) => ({
  listening: server._httpServers.map((listener) => listener.listening),
  thread: db.checkpointState().running,
}));
const started = () => open().every((load) => load.thread && load.listening.every(Boolean));

async function main() {
  // A checkpoint thread says it is ready a moment after its load.
  const limit = Date.now() + READY_MS;
  while (!started() && Date.now() < limit) await new Promise((resolve) => setTimeout(resolve, 10));
  const before = open();
  await closeLoadedServers();
  console.log(JSON.stringify({ before, after: open() }));
  // Not counted among what keeps the process: it only runs if something else
  // does. A PipeWrap in its list is this process's own output, read by a test.
  setTimeout(() => {
    console.error(`still open ${GRACE_MS / 1000} s after the closing: ${process.getActiveResourcesInfo().join(', ')}`);
    process.exit(3);
  }, GRACE_MS).unref();
}

main().catch((err) => {
  console.error(err);
  process.exit(2);
});
