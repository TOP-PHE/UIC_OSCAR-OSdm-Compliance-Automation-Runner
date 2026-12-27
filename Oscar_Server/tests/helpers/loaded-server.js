// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * loaded-server.js — loads src/server.js for a test file, and ends what the
 * load started when the file ends.
 *
 * Requiring the server starts two things that outlive the tests of a file:
 * - its listeners (app.listen() on PORT, and a second one with INTERNAL_PORT),
 *   which the server gives as `_httpServers`;
 * - the checkpoint thread of the db.js loaded with it. Its `unref()` does not
 *   hold: the `message` listener db.js adds after it refs the thread's port
 *   again.
 * Either one keeps the process: the file run alone gave its results and
 * never returned. And the thread's messages went on being handled after Jest
 * had torn the file's modules down ("You are trying to `require` a file
 * after the Jest environment has been torn down", which makes the exit code
 * 1).
 *
 *   const { loadServer, closeLoadedServers } = require('../helpers/loaded-server');
 *   process.env.PORT = '0';
 *   const app = loadServer();
 *   afterAll(closeLoadedServers);
 *
 * Require this file once, at the top of the test file: it keeps the list of
 * the file's loads. After jest.resetModules() a new load of the server has a
 * db.js of its own, with a thread of its own, which only that db.js can stop:
 * loadServer() takes it with the server, so call it again for each load.
 */

const loads = [];

/** src/server.js as `require` gives it, kept with the db.js loaded with it. */
function loadServer() {
  const server = require('../../src/server');
  loads.push({ server, db: require('../../src/db/db') });
  return server;
}

/**
 * Ends what every load so far started.
 * @returns {Promise<void>} once none of them listens and their threads have ended
 */
async function closeLoadedServers() {
  for (const { server, db } of loads.splice(0)) {
    // The timer of the pass that removes the detail of old runs (#1243).
    server._stopRunDetailPass?.();
    await Promise.all(server._httpServers.map((listener) => new Promise((resolve) => listener.close(resolve))));
    await db.stopCheckpointThread();
  }
}

module.exports = { loadServer, closeLoadedServers };
