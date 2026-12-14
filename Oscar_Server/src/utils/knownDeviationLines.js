// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * A known deviation's line of a run's log is one its company declares (#221).
 *
 * The collection writes the line when a step answers a status the company
 * declared as a known deviation (loopback.js noteKnownDeviation()), and the
 * readers of a run's warnings count the deviation as applied from that line
 * (coveragePoints.js knownDeviationOf()). A run's output also carries what
 * the provider answered. So each line of the output is looked at before it
 * is stored:
 *
 *   - a line holding the mark of a known deviation is one only when it begins
 *     with the mark, names its step as a request is named, and that step with
 *     that status is a deviation the run's company declares (its findings
 *     played in the runs, knownDeviationProjection.js). It is stored written
 *     again from the declaration: its note is the declared one;
 *   - any other line holding the mark is stored with other words
 *     (NOT_DECLARED). It stays a warning of the run, and no reader takes it
 *     for a known deviation.
 *
 * The step is compared as the collection compares it (loopback.js
 * _normStep()): known-deviation-lines.test.js holds the two together.
 */

const { KNOWN_DEVIATION_MARK: MARK, knownDeviationOf, knownDeviationLine } = require('./coveragePoints');

const NOT_DECLARED = '[WARNING] Known deviation (not declared): ';
// A request's name is far shorter, and has no folder before it.
const MAX_STEP_CHARS = 200;

// A step as the collection compares it: without its folder, without its number.
const normStep = (step) => String(step ?? '').trim().toLowerCase()
  .replace(/^.*\//, '')
  .replace(/^\d+\.\s*/, '')
  .trim();

const isRequestName = (step) => step.length <= MAX_STEP_CHARS && !step.includes('/');

/** The deviation of `list` ([{ step, expectedStatus, note, active }]) that a step and a status are. */
function declaredDeviation(list, step, status) {
  const target = normStep(step);
  const found = (Array.isArray(list) ? list : []).find((d) => d && d.active !== false
    && normStep(d.step) === target && Number(d.expectedStatus) === Number(status));
  return found || null;
}

/**
 * The reader of one run's lines. `declared()` gives the known deviations the
 * run's company declares; it is asked once, at the first line holding the
 * mark. Returns `line => the line to store`.
 */
function knownDeviationLines(declared) {
  let list = null;
  const declaredFor = (dev) => {
    list ??= declared();
    return declaredDeviation(list, dev.step, dev.status);
  };
  return (line) => {
    if (!line.includes(MARK)) return line;
    const dev = line.trimStart().startsWith(MARK) ? knownDeviationOf(line) : null;
    const found = dev && isRequestName(dev.step) ? declaredFor(dev) : null;
    if (!found) return line.replaceAll(MARK, NOT_DECLARED);
    return knownDeviationLine({ step: dev.step, status: dev.status, note: found.note });
  };
}

module.exports = { knownDeviationLines, declaredDeviation, normStep, NOT_DECLARED, MAX_STEP_CHARS };
