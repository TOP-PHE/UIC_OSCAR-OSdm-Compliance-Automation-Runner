// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * sizedCache.js — values kept in memory within two bounds: so many of them,
 * and so many characters of JSON in all (#1462). The least recently used
 * goes first. One value never takes more than an eighth of the room: it is
 * not kept, and is read again when asked.
 *
 * A count alone does not bound memory when the values are of any size: 5,000
 * run details of up to 50,000 characters each are hundreds of megabytes.
 *
 * Pure but for what it holds.
 */

function createSizedCache({ maxEntries, maxChars }) {
  const kept = new Map();          // key → { value, size }
  let chars = 0;

  function drop(key) {
    const entry = kept.get(key);
    if (!entry) return;
    kept.delete(key);
    chars -= entry.size;
  }

  return {
    /** The value kept under `key` (now the most recently used), or undefined. */
    get(key) {
      const entry = kept.get(key);
      if (!entry) return undefined;
      kept.delete(key);
      kept.set(key, entry);
      return entry.value;
    },
    has: (key) => kept.has(key),
    /**
     * Keeps `value`; answers false when it is too large to keep. `size`: the
     * characters it is counted for, from a caller that knows them without
     * writing its JSON (a file it has just parsed).
     */
    set(key, value, size = JSON.stringify(value).length) {
      drop(key);
      if (size > maxChars / 8) return false;
      kept.set(key, { value, size });
      chars += size;
      while (kept.size > maxEntries || chars > maxChars) drop(kept.keys().next().value);
      return true;
    },
    /** Forgets the value kept under `key`, if any. */
    delete: drop,
    clear() {
      kept.clear();
      chars = 0;
    },
    stats: () => ({ entries: kept.size, chars }),
  };
}

module.exports = { createSizedCache };
