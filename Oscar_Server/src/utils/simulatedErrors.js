// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * simulatedErrors.js — the simulator's deliberate errors, kept apart from the
 * provider's coverage (#1029 PR 2). Pure.
 *
 * A simulated error is a scenario whose category is `simulated`
 * (`runFilters.categoryOf()`): a `SIM_WRONG_` code, which fails on purpose, or
 * a `SIM_FAULT_` code or `simulatorFaults`, which asks the simulator for
 * faults. Their failures say how well OSCAR sees an error, not how the
 * provider conforms: they are left out of every coverage view and of a
 * published report, and listed on their own, each one
 *  - **detected**: a wrong scenario whose latest finished run failed a check,
 *    or, for the few OSCAR is meant to see as a WARNING only
 *    (`WARNING_ONLY`), whose run gave that WARNING; a fault scenario whose
 *    every fault OSCAR reported as its catalogue expects
 *    (`faultDetection.detect()`, the fault detection report's rule);
 *  - **missed**: it ran, and that did not happen;
 *  - **not run**: no finished run.
 */

const { categoryOf, SIMULATED_CATEGORIES } = require('./runFilters');
const { faultsOfScenario, detect } = require('./faultDetection');

const arr = (v) => (Array.isArray(v) ? v : []);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

const RESULTS = Object.freeze(['detected', 'missed', 'not-run']);
const RESULT_TEXT = Object.freeze({ detected: 'Detected', missed: 'Missed', 'not-run': 'Not run' });
const KIND_TEXT = Object.freeze({ wrong: 'Wrong answer', fault: 'Fault' });

/**
 * A data file without its simulated errors, and those scenarios:
 * { datafile, simulated }. The run list loses them too.
 */
function splitSimulated(datafile) {
  const scenarios = arr(datafile?.scenarios);
  // #1519: the intrusion tests are simulated errors too, in a box of their own.
  const simulated = scenarios.filter((s) => isObj(s) && SIMULATED_CATEGORIES.includes(categoryOf(s)));
  if (simulated.length === 0) return { datafile, simulated };
  const codes = new Set(simulated.map((s) => s.code));
  const out = { ...datafile, scenarios: scenarios.filter((s) => !simulated.includes(s)) };
  if (Array.isArray(datafile.scenariosToRun)) out.scenariosToRun = datafile.scenariosToRun.filter((c) => !codes.has(c));
  return { datafile: out, simulated };
}

const firstFailure = (run) => {
  const check = arr(run?.checks).find(isObj);
  return check ? { step: check.request_name || null, check: String(check.assertion_name ?? '').slice(0, 300) } : { step: null, check: null };
};

/**
 * The wrong answers OSCAR is meant to see as a WARNING only, by code without
 * its version suffix, each with the tag of the check that warns. The
 * simulator's scenarios document says "no failed check" for exactly these:
 * simulated-errors.test.js holds the two together.
 */
const WARNING_ONLY = Object.freeze({
  SIM_WRONG_FARE_UNKNOWN_CLUSTER: '[fares O10]',
  SIM_WRONG_FARE_WIDER_CLUSTERS: '[fares O11]',
  SIM_WRONG_FARE_FULFILLMENT_DOCUMENT: '[fares F2]',
  // #1045: what a fare says against the request.
  SIM_WRONG_FARE_CARD_NOT_HELD: '[fares O16]',
  SIM_WRONG_FARE_AGES_OUTSIDE: '[fares O17]',
  SIM_WRONG_FARE_OTHER_CLASS: '[fares O18]',
  SIM_WRONG_FARE_DATES_OFFSET: '[fares O19]',
  SIM_WRONG_FARE_COVERED_LEG: '[fares O20]',
  // #1266: where a non-trip offer is valid, against what was asked.
  SIM_WRONG_NONTRIP_OTHER_PLACES_1ADT: 'the regional validity names every stop place asked',
  SIM_WRONG_NONTRIP_OTHER_CARRIER_1ADT: 'the regional validity names a zone of the carrier asked',
});
const baseCode = (code) => String(code).replace(/_\d{2,3}$/, '');

// A wrong-answer scenario: detected when a check failed, or when it is meant
// to warn only and its run gave that warning.
function wrongEntry(scenario, run, warnings) {
  if (Number(run.failed) > 0 || arr(run.checks).length > 0) return { result: 'detected', ...firstFailure(run) };
  const tag = Object.hasOwn(WARNING_ONLY, baseCode(scenario.code)) ? WARNING_ONLY[baseCode(scenario.code)] : null;
  const line = tag ? arr(warnings).find((l) => typeof l === 'string' && l.includes(tag)) : undefined;
  if (line) return { result: 'detected', step: null, check: line.slice(line.indexOf('[WARNING]')).slice(0, 300) };
  const check = tag
    ? `The run passed every check and gave no ${tag} warning: OSCAR did not see the error.`
    : 'The run passed every check: OSCAR did not see the error.';
  return { result: 'missed', step: null, check };
}

// A fault scenario: detected when every fault was reported as expected.
function faultEntry(scenario, run, warnings) {
  const report = detect({
    runs: [{ runId: run.id, scenarioCode: scenario.code }], scenarios: [scenario],
    failures: arr(run.checks).filter(isObj).map((c) => ({ runId: run.id, step: c.request_name, check: c.assertion_name })),
    warnings: arr(warnings).map((message) => ({ runId: run.id, message })),
  });
  const faults = report.faults.map((f) => ({ code: f.code, title: f.title, known: f.known, detected: f.detected }));
  const missed = faults.filter((f) => !f.detected);
  return {
    result: faults.length > 0 && missed.length === 0 ? 'detected' : 'missed',
    faults,
    step: null,
    check: missed.length === 0 ? null : `Not reported: ${missed.map((f) => f.code).join(', ')}`,
  };
}

/**
 * The simulated errors of a coverage report: { summary, entries }. `runs`
 * maps a code to its latest finished run (with `checks`, its failed checks),
 * `warnings` a code to its run's [WARNING] lines.
 */
function simulatedErrorsOf(simulated, runs = {}, warnings = {}) {
  const entries = arr(simulated).filter(isObj).map((scenario) => {
    const faults = faultsOfScenario(scenario);
    const kind = faults.length > 0 ? 'fault' : 'wrong';
    const run = runs?.[scenario.code];
    const base = { code: scenario.code, kind, description: typeof scenario.description === 'string' ? scenario.description : '' };
    if (!isObj(run)) return { ...base, result: 'not-run', faults: faults.map((code) => ({ code })), step: null, check: null, runId: null, at: null };
    const seen = kind === 'fault' ? faultEntry(scenario, run, warnings?.[scenario.code]) : { ...wrongEntry(scenario, run, warnings?.[scenario.code]), faults: [] };
    return { ...base, ...seen, runId: run.id ?? null, at: run.completed_at || run.queued_at || null };
  });
  const count = (r) => entries.filter((e) => e.result === r).length;
  return { summary: { total: entries.length, detected: count('detected'), missed: count('missed'), notRun: count('not-run') }, entries };
}

module.exports = { RESULTS, RESULT_TEXT, KIND_TEXT, WARNING_ONLY, splitSimulated, simulatedErrorsOf };
