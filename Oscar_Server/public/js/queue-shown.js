// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

// ── What a queue panel lists (#1640) ───────────────────────────────────────
// The Dashboard and New Run ask GET /v1/runs/queue-status every few seconds
// and listed every run it gave, one line each: a batch of every simulator
// scenario (220 runs, 3 at a time) made the Dashboard's panel 5,000 px tall
// and put its runs table out of view. A panel lists the runs going and the
// next MAX_QUEUED_SHOWN queued, then one line for the others; the runs table
// below lists every run.
//
// Loaded by dashboard.html and run.html before their own script (browser
// global OscarQueueShown) and required by the tests.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.OscarQueueShown = api;
}(globalThis, function () {
  'use strict';

  const MAX_QUEUED_SHOWN = 10;

  /**
   * The runs a panel lists, in the queue's order: every run that is not
   * queued (the runs going), and the first `maxQueued` queued ones. `more`
   * counts the queued runs left out.
   */
  function queueShown(runs, maxQueued = MAX_QUEUED_SHOWN) {
    const shown = [];
    let queued = 0;
    let more = 0;
    for (const run of Array.isArray(runs) ? runs : []) {
      if (run?.status === 'QUEUED') {
        queued += 1;
        if (queued > maxQueued) {
          more += 1;
          continue;
        }
      }
      shown.push(run);
    }
    return { shown, more };
  }

  /** The line under the list, '' when no run is left out. */
  function moreText(more) {
    return Number(more) > 0 ? `… and ${Number(more)} more queued` : '';
  }

  return { MAX_QUEUED_SHOWN, queueShown, moreText };
}));
