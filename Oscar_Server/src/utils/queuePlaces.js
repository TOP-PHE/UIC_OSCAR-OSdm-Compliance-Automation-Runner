// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * queuePlaces.js — the place of each queued run in the queue it is listed in
 * (#221 review).
 *
 * The two routes that list a queue (the Dashboard's `GET /v1/runs/queue-status`
 * and the API's `GET /v1/api/queue`) gave each queued run its place by looking
 * for it in the list of the queued runs: for a queue of n runs, n looks of up
 * to n steps, on the server's one thread, and the Dashboard asks every few
 * seconds while a batch runs. The places are found once, here, in one pass.
 *
 * Pure: no database, no request.
 */

/**
 * `runs` in the queue's order, each with an `id` and a `status`.
 * Returns a Map from the id of each QUEUED run to its place: 1 is the next to start.
 * A run that is not queued has no place.
 */
function queuePlaces(runs) {
  const places = new Map();
  for (const run of runs) {
    if (run.status === 'QUEUED') places.set(run.id, places.size + 1);
  }
  return places;
}

module.exports = { queuePlaces };
