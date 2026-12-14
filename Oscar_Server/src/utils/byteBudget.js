// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * A budget of bytes held in memory at one time (#221).
 *
 * `take(bytes)` resolves with the function that gives the bytes back. It
 * resolves at once while what is held stays within the budget; past it, the
 * caller waits its turn behind those that asked before, so a large one is not
 * overtaken for ever by small ones. A caller alone is always let in, whatever
 * it holds: nothing waits for a room that cannot come.
 *
 * Giving back twice gives back once.
 */
function byteBudget(maxBytes) {
  let held = 0;
  const waiting = [];

  const fits = (bytes) => held === 0 || held + bytes <= maxBytes;
  const giveBack = (bytes) => {
    let given = false;
    return () => {
      if (given) return;
      given = true;
      held -= bytes;
      admit();
    };
  };
  function admit() {
    while (waiting.length > 0 && fits(waiting[0].bytes)) {
      const next = waiting.shift();
      held += next.bytes;
      next.resolve(giveBack(next.bytes));
    }
  }

  return {
    take(bytes) {
      const asked = Math.max(0, Number(bytes) || 0);
      return new Promise((resolve) => {
        waiting.push({ bytes: asked, resolve });
        admit();
      });
    },
    get held() { return held; },
    get waiting() { return waiting.length; },
  };
}

module.exports = { byteBudget };
