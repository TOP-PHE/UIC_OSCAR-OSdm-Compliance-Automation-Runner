// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * storedFramework.js — a company's Test Framework as a launch, a run's start
 * and the queue panel read it: decrypted and parsed once per stored version
 * (#1726).
 *
 * The column is encrypted at rest. A save writes a new text (a new
 * encryption each time), so the stored text is the version: while the row
 * holds the same text, the framework parsed from it is the framework.
 *
 * storedFramework(companyId) answers { found: false } for a company with no
 * framework stored, else { found: true, value, from }: the parsed framework,
 * frozen, since its readers share it and only read it; `from` is 'row' when
 * it was decrypted now, 'memory' when it was kept. It throws what the
 * decryption or the parse throws, and keeps nothing then.
 *
 * Kept per company within two bounds (sizedCache.js), the least recently
 * used dropped first. Never across companies: a value is kept under the
 * company whose row holds its text, and answered for that text only.
 */

const { get, colDecrypt } = require('../db/db');
const { createSizedCache } = require('./sizedCache');
const { deepFreeze } = require('./runDatafile');

const MAX_ENTRIES = 64;
// Of stored and decrypted text together.
const MAX_KEPT_CHARS = 16 * 1024 * 1024;
const kept = createSizedCache({ maxEntries: MAX_ENTRIES, maxChars: MAX_KEPT_CHARS });
const counts = { row: 0, memory: 0 };

function storedFramework(companyId) {
  const row = get('SELECT config FROM test_frameworks WHERE company_id = ?', [companyId]);
  if (!row?.config) return { found: false };
  const entry = kept.get(companyId);
  if (entry?.stored === row.config) {
    counts.memory++;
    return { found: true, value: entry.value, from: 'memory' };
  }
  const text = colDecrypt(row.config);
  const value = deepFreeze(JSON.parse(text));
  kept.set(companyId, { stored: row.config, value }, String(row.config).length + String(text).length);
  counts.row++;
  return { found: true, value, from: 'row' };
}

/**
 * The stored framework when it is an object, else null: for a company
 * without one, with one that cannot be read, or with one that is not an
 * object. What frameworkConfigOf() (api/helpers/configurationStore.js)
 * answers, but the kept, frozen value: for a reader that changes nothing in
 * it.
 */
function storedFrameworkObject(companyId) {
  try {
    const stored = storedFramework(companyId);
    const value = stored.found ? stored.value : null;
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

/** Forgets everything kept (tests). */
function forgetAll() {
  kept.clear();
  counts.row = 0;
  counts.memory = 0;
}

/** What is kept and how it was answered: { entries, chars, row, memory } (tests). */
const stats = () => ({ ...kept.stats(), ...counts });

module.exports = { storedFramework, storedFrameworkObject, forgetAll, stats, MAX_ENTRIES, MAX_KEPT_CHARS };
