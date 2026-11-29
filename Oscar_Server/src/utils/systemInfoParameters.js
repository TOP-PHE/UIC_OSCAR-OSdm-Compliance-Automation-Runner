// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * systemInfoParameters.js — the data file's root `systemInfoParameters`.
 *
 * Each of its keys becomes a variable of every run of the company
 * (`setSystemInfoParameters()` in the collection's scenarioParser.js). It is
 * there for the ids the by-id System Info requests read, so those are the
 * keys it may hold, and nothing else: any other name would replace a
 * variable the run itself uses.
 *
 * Three places hold to the list:
 *  - a save may not add another key, nor a value that is not an id
 *    (systemInfoRefusal(), with the other save checks);
 *  - the run's copy of the data file carries the listed keys only
 *    (withAllowedSystemInfo()), whatever the stored file holds;
 *  - the collection sets the listed keys only. Its own list is pinned to
 *    this one by a test: change both or neither.
 *
 * Pure.
 */

const SYSTEM_INFO_KEYS = Object.freeze(['coachId', 'productId']);
const VALUE_MAX = 200;
const LISTED = 5;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** What is wrong with a value, or null. */
function valueProblem(value) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string' && typeof value !== 'number') return 'is neither text nor a number';
  const text = String(value);
  if (text.length > VALUE_MAX) return `is longer than ${VALUE_MAX} characters`;
  if (text.includes('{{')) return 'contains "{{"';
  if (/[\x00-\x1f\x7f]/.test(text)) return 'holds a control character';
  return null;
}

/** What the file's systemInfoParameters hold that they may not: [{ key, value, problem }]. */
function systemInfoProblems(datafile) {
  const params = isObj(datafile) ? datafile.systemInfoParameters : undefined;
  if (params === undefined || params === null) return [];
  if (!isObj(params)) return [{ key: null, value: null, problem: 'systemInfoParameters is not an object' }];
  const found = [];
  for (const key of Object.keys(params)) {
    if (!SYSTEM_INFO_KEYS.includes(key)) found.push({ key, value: params[key], problem: 'is not a system information parameter' });
    else {
      const problem = valueProblem(params[key]);
      if (problem) found.push({ key, value: params[key], problem });
    }
  }
  return found;
}

const signature = (p) => `${p.key}|${typeof p.value}|${JSON.stringify(p.value)}`;

/** What `next` holds that it may not, and that `stored` did not hold. */
function systemInfoAddedBy(stored, next) {
  const before = new Set(systemInfoProblems(stored).map(signature));
  return systemInfoProblems(next).filter((p) => !before.has(signature(p)));
}

/** A key as it is shown: its first characters, on one line. */
const shownKey = (key) => JSON.stringify(String(key).slice(0, 40));

/** The sentence for a save that is refused, or null. */
function systemInfoRefusal(stored, next) {
  const added = systemInfoAddedBy(stored, next);
  if (added.length === 0) return null;
  const shown = added.slice(0, LISTED).map((p) => (p.key === null ? p.problem : `${shownKey(p.key)} ${p.problem}`)).join('; ');
  const more = added.length > LISTED ? `; and ${added.length - LISTED} more` : '';
  return `This data file cannot be saved: in systemInfoParameters, ${shown}${more}. `
    + `It holds the ids the System Info requests read (${SYSTEM_INFO_KEYS.join(', ')}), each null, a number or plain text.`;
}

/**
 * The run's copy: systemInfoParameters cut to the listed keys with a value
 * that is one. Changes `datafile` in place; answers the number of keys taken
 * out (0 = untouched).
 */
function withAllowedSystemInfo(datafile) {
  if (!isObj(datafile) || datafile.systemInfoParameters === undefined || datafile.systemInfoParameters === null) return 0;
  const params = datafile.systemInfoParameters;
  if (!isObj(params)) { datafile.systemInfoParameters = {}; return 1; }
  let removed = 0;
  for (const key of Object.keys(params)) {
    if (!SYSTEM_INFO_KEYS.includes(key) || valueProblem(params[key])) { delete params[key]; removed += 1; }
  }
  return removed;
}

module.exports = { SYSTEM_INFO_KEYS, VALUE_MAX, valueProblem, systemInfoProblems, systemInfoAddedBy, systemInfoRefusal, withAllowedSystemInfo };
