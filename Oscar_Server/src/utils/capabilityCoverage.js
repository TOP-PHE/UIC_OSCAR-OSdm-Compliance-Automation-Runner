// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * capabilityCoverage.js — the coverage report by capability (#972). Pure.
 *
 * Rules (the issue's R1–R5, R7 and its decision 1):
 *   R1  A failed check counts against the scenario's own (main) capability,
 *       never against what every scenario of the flow shares. A failure at an
 *       optional operation's step is that operation's (R7).
 *   R2  The steps a run went through prove their capabilities, whatever
 *       happened later; so do the traits of a stage that went through (a
 *       return, a card…). A step proves only what it did.
 *   R3  A catalogue entry is one test, whatever its forms (_SPEC, _TRIPID)
 *       and copies (_2). A scenario neither in the run list nor run is set
 *       apart, not counted.
 *   R4  Expected refusals (NHF_, refusal probes) are rows of their own; their
 *       result never changes the capability they probe. The steps they went
 *       through still prove what they did.
 *   R5  Results: passed, deviation (passed with an accepted deviation,
 *       decision 3), points (passed, with failed checks), blocked (no run
 *       reached it), not-supported (the provider answered 501, or an optional
 *       read "not implemented" as #488 reads it), not-tested (declared, not
 *       run), out-of-scope (not declared, or declared not supported).
 *       A run is blocked only by a failed check, which it names with its step
 *       and point, whatever capability that check counts against (a 401 at an
 *       optional read stops a run too). A run that made no request to the
 *       provider tested nothing: not run. A run that ended before its
 *       capability with nothing failed ended as it is written: passed for
 *       what it went through (#1008).
 *   R6  The points to look at, each once (coveragePoints.js). A failed check
 *       of an accepted deviation is not a point of its capability: it reads
 *       "Passed with deviation". One of OSCAR's points does not count against
 *       the provider at all (maintainer, 2026-10-26). Nor does one the
 *       provider says it does not support (#994): its capability reads "Not
 *       supported by the provider" when nothing else failed.
 *   R7  An optional operation is its own row: masterData, the seat map, the
 *       fulfilment read, the refund receipt, a withdrawal, Idempotency-Key.
 */

const K = require('./capabilities');
const P = require('./coveragePoints');
const { stepKey } = require('./findingSuggestions');
const { catalogueEntryForScenario } = require('./scenarioCatalogue');
const { classifyCategory } = require('../reports/classifier');
const { declarationOf } = require('./coverageMatrix');
const {
  declaredFunctions, frameworkOf, isBlockingCheck: isBlocking, scenarioHash, toRunAgain,
} = require('./frameworkCoverage');
const {
  DISTRIBUTION_MODES, DISTRIBUTION_MODE_TEXT, declaredDistributionModes, distributionModesOf,
} = require('./distributionModes');

const arr = (v) => (Array.isArray(v) ? v : []);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const NOT_IMPLEMENTED_READ = new Set([403, 404, 405, 500, 501]);
const MAX_CHECK_TEXT = 300;
const MAX_PROVEN_CODES = 10;
const RESULT_TEXT = Object.freeze({
  passed: 'Passed', deviation: 'Passed with deviation', points: 'Passed with points', blocked: 'Blocked', 'not-supported': 'Not supported by the provider',
  'not-tested': 'Not tested', 'out-of-scope': 'Out of scope', refused: 'Refused as expected', 'not-refused': 'Not refused',
  'not-run': 'Not run',
});

// What the framework says of a capability: the function ids it stands for
// (any declared makes it declared), or a flag that says "not supported".
const CAPABILITY_FUNCTIONS = Object.freeze({
  'offers.search': ['offerRequestForm:SEARCH'], 'offers.specification': ['offerRequestForm:SPECIFICATION'],
  'offers.tripIds': ['offerRequestForm:TRIP_IDS'],
  'offers.nonTripPlaces': ['offerRequestForm:NON_TRIP_PLACES'], 'offers.nonTripZones': ['offerRequestForm:NON_TRIP_ZONES'],
  'offers.nonTripNuts': ['offerRequestForm:NON_TRIP_NUTS'],
  'return.separate': ['returnModel:SEPARATE'], 'return.combined': ['returnModel:COMBINED'],
  'refund.full': ['salesFlow:REFUND_FULL'], 'refund.technical': ['salesFlow:REFUND_IROPS'],
  'refund.partial.fulfillment': ['partialRefund:FULFILLMENT'], 'refund.partial.passenger': ['partialRefund:PASSENGER'],
  'refund.partial.leg': ['partialRefund:LEG'], 'exchange.full': ['salesFlow:EXCHANGE_FULL'], sale: ['distribution:PRODUCT'],
  'fares.offers': ['distribution:FARE'], 'fares.sale': ['distribution:FARE'], 'fares.refund': ['distribution:FARE'],
  'fares.reservation': ['distribution:FARE'], 'fares.nonTrip': ['fare:nonTrip'],
  'sale.direct': ['directBooking:TRIP', 'directBooking:NON_TRIP', 'directBooking:FARE', 'directBooking:SOLD'],
  'sale.throughTicket': ['throughTicket:EU_PRR', 'throughTicket:CIT_AJC', 'throughTicket:RESPLUS'],
  'reservation.preferences': ['placeSelection:AUTOMATIC_PLACE_SELECTION_PREFERENCES'],
  'reservation.nearby': ['placeSelection:AUTOMATIC_PLACE_SELECTION_NEARBY'],
  'reservation.namedPlace': ['placeSelection:MANUAL_PLACE_SELECTION_WITHOUT_FEE', 'placeSelection:MANUAL_PLACE_SELECTION_WITH_FEE'],
});
const DECLARED_NOT_SUPPORTED = Object.freeze({ 'passengers.update': 'passengerUpdate', purchaser: 'purchaserAfterBooking' });

// ── One run ─────────────────────────────────────────────────────────────────

const isProbe = (check) => String(check.assertion_name ?? '').trimStart().startsWith('🧪');

// A step answered "not implemented": 501 anywhere, or what #488 reads as
// "not implemented" on an optional read.
function stepNotSupported(name, statuses) {
  if (statuses.length === 0) return false;
  if (statuses.every((s) => s === 501)) return true;
  return K.isOptionalRead(name) && statuses.every((s) => NOT_IMPLEMENTED_READ.has(s));
}

/**
 * The steps of a run, in order, each once: { name, state (passed / failed /
 * not-supported), failures (its failed checks, probes apart), accepted (those
 * of an accepted deviation), unsupported (those of what the provider does not
 * support, #994), oscar (those of OSCAR's points), deviation (an accepted
 * deviation or a known deviation was met there), blocking }. `accepted`,
 * `unsupported` and `oscar` are sets of the run's check objects.
 */
function stepsOf(run, { accepted, unsupported, oscar, deviations } = {}) {
  const steps = stepsByName(run?.steps);
  for (const check of arr(run?.checks)) {
    const step = isObj(check) ? steps.get(check.request_name) : undefined;
    if (step) bucketOf(step, check, { accepted, unsupported, oscar }).push(check);
  }
  const deviated = new Set(arr(deviations).map((d) => stepKey(d.step)));
  return [...steps.values()].map((s) => withState(s, deviated));
}

function bucketOf(step, check, { accepted, unsupported, oscar }) {
  if (accepted?.has(check)) return step.accepted;
  if (unsupported?.has(check)) return step.unsupported;
  if (oscar?.has(check)) return step.oscar;
  return isProbe(check) ? step.probes : step.failures;
}

// A run's step rows, one entry per request name in order, with its HTTP statuses.
function stepsByName(rows) {
  const steps = new Map();
  for (const row of arr(rows)) {
    if (!isObj(row) || typeof row.request_name !== 'string') continue;
    if (!steps.has(row.request_name)) steps.set(row.request_name, { name: row.request_name, statuses: [], failures: [], probes: [], accepted: [], unsupported: [], oscar: [] });
    const status = Number(row.http_status);
    if (Number.isInteger(status) && status > 0) steps.get(row.request_name).statuses.push(status);
  }
  return steps;
}

// A step's state, once its statuses and failed checks are known.
function withState(step, deviated = new Set()) {
  const failed = step.failures.length > 0;
  const notSupported = stepNotSupported(step.name, step.statuses);
  let state = failed ? 'failed' : 'passed';
  if (notSupported) state = 'not-supported';
  return {
    ...step, notSupported, state, deviation: step.accepted.length > 0 || deviated.has(stepKey(step.name)),
    blocking: step.failures.some(isBlocking) || (failed && step.statuses.some((s) => s >= 500)),
  };
}

const capabilitiesOfStep = (step, traits) => K.stepCapabilities(step.name, traits);
const goalStepsOf = (def) => (def.goal === 'masterData' ? K.SYSTEM_INFO_STEPS : arr(def.goal));

// The steps a capability's result is read from, and whether it was reached.
function stepsFor(capability, steps, traits) {
  const def = K.CAPABILITY.get(capability) || { stage: 'sale' };
  if (def.goal) {
    const own = steps.filter((s) => capabilitiesOfStep(s, traits).includes(capability));
    const goals = new Set(goalStepsOf(def));
    return { def, own, reached: steps.some((s) => goals.has(s.name)), goals: steps.filter((s) => goals.has(s.name)) };
  }
  const roles = K.STAGE_ROLES[def.stage] || K.STAGE_ROLES.sale;
  const own = steps.filter((s) => roles.has(K.roleOf(s.name)));
  const goal = K.STAGE_GOAL[def.stage] || K.SALE_GOAL;
  return { def, own, reached: steps.some((s) => s.name === goal), goals: steps.filter((s) => s.name === goal) };
}

// A step whose failures are not the main capability's (R7): an optional
// operation's step other than the main capability's own, or one the provider
// does not support.
function chargedTo(step, main, traits) {
  if (step.notSupported) return false;
  const caps = capabilitiesOfStep(step, traits);
  if (caps.includes(main)) return true;
  return !caps.some((c) => K.CAPABILITY.get(c)?.optional);
}

const failureText = (check) => (check ? String(check.assertion_name ?? '').slice(0, MAX_CHECK_TEXT) : null);

// A run that went through: points when a check failed, else passed, with an
// accepted deviation or without (decision 3).
function passedResult(failures, deviation) {
  if (failures.length > 0) return 'points';
  return deviation ? 'deviation' : 'passed';
}

// A failed check of a prerequisite (no trip, no offer…): the scenario could
// not go on to what it tests.
const isPrerequisite = (check) => isObj(check)
  && (check.category === 'prerequisite' || classifyCategory(String(check.assertion_name ?? '')) === 'prerequisite');

// An expected refusal (R4): not refused when a check failed, else refused,
// or not refused as an accepted deviation. A run whose failed checks are all
// prerequisites stopped before it asked what should be refused: blocked
// (#1027: a trip-id form with no trip to ask for read "not refused").
function refusalOutcome(failures, deviation) {
  if (failures.length > 0) return failures.every((f) => isPrerequisite(f.check)) ? 'blocked' : 'not-refused';
  return deviation ? 'deviation' : 'refused';
}

// Nothing failed but what the provider says it does not support (#994), even
// when the run stopped on it: "not supported", at its first such step; else null.
function declinedResult(charged, failures) {
  const declined = failures.length === 0 ? charged.find((s) => s.unsupported.length > 0) : null;
  return declined ? { result: 'not-supported', step: declined.name, check: failureText(declined.unsupported[0]) } : null;
}

// What a run that never reached its capability says, when no failed check of
// its own capability says it (#1008).
const NO_REQUEST = 'The run made no request to the provider: it stopped before Bruno ran, or its results were not stored. Its log says why.';
const ENDED_AS_WRITTEN = 'The scenario ended after this step, as it is written: no check failed.';
const STOPPED_SILENTLY = 'The run stopped after this step without a failed check. Its log says why.';

// Every failed check of a step, whatever it counts against: its failures and
// probes, and those of an accepted deviation, of what the provider does not
// support and of OSCAR's points.
const allChecksOf = (step) => [...step.failures, ...step.probes, ...step.accepted, ...step.unsupported, ...step.oscar];

// The failed check that stopped a run: one of the last step it went through,
// a blocking one first. A failure the run went on after did not stop it.
function stoppingCheck(steps) {
  const last = steps.at(-1);
  const checks = last ? allChecksOf(last) : [];
  if (checks.length === 0) return null;
  const severe = last.statuses.some((s) => s >= 500);
  return { step: last.name, check: checks.find((c) => severe || isBlocking(c)) || checks[0] };
}

// A run that did not reach its capability: blocked by the failed check that
// stopped it (one of its capability's own first), not run when it made no
// request, else it ended there as it is written (a COMPLETED run: passed for
// what it went through) or stopped without a check (not run).
function notReached(steps, first, { deviation, status }) {
  const stop = first || stoppingCheck(steps);
  if (stop) return { result: 'blocked', step: stop.step, check: failureText(stop.check), stopCheck: stop.check };
  if (steps.length === 0) return { result: 'not-run', step: null, check: NO_REQUEST };
  const step = steps.at(-1).name;
  if (status === 'COMPLETED') return { result: passedResult([], deviation), step, check: ENDED_AS_WRITTEN };
  return { result: 'not-run', step, check: STOPPED_SILENTLY };
}

/**
 * The result of a run for its main capability (R1, R5): passed, deviation,
 * points, blocked, not-supported or not-run; for a refusal test, refused,
 * deviation, not-refused, blocked (#1027) or not-run. With the step and check to look at
 * first, and for a blocked run the check that blocked it (`stopCheck`).
 */
function mainResult(steps, main, traits, { refusal, status }) {
  const charged = steps.filter((s) => chargedTo(s, main, traits));
  const failures = charged.flatMap((s) => [...s.failures, ...s.probes].map((c) => ({ step: s.name, check: c, blocking: s.blocking || isBlocking(c) })));
  const deviation = charged.some((s) => s.deviation);
  const first = failures.find((f) => f.blocking) || failures[0] || null;
  const at = first ? { step: first.step, check: failureText(first.check) } : { step: null, check: null };
  // A run that made no request refused nothing, and proved nothing (#1008).
  if (steps.length === 0) return { result: 'not-run', step: null, check: NO_REQUEST };
  if (refusal) {
    const result = refusalOutcome(failures, deviation);
    return result === 'blocked' ? { result, ...at, stopCheck: first.check } : { result, ...at };
  }
  const { own, reached, goals } = stepsFor(main, steps, traits);
  if (reached && goals.length > 0 && goals.every((s) => s.notSupported)) {
    return { result: 'not-supported', step: goals[0].name, check: `answered HTTP ${goals[0].statuses.at(-1)}` };
  }
  const declined = declinedResult(charged, failures);
  if (declined) return declined;
  if (!reached) return notReached(steps, first, { deviation, status });
  if (own.some((s) => s.state === 'failed' && s.blocking && chargedTo(s, main, traits))) return { result: 'blocked', ...at, stopCheck: first.check };
  return { result: passedResult(failures, deviation), ...at };
}

// What a run proves of a capability other than its main one (R1, R2, R7):
// passed, not-supported, or an optional operation's own points or deviation;
// else nothing (null). A failure or deviation at a step every flow shares is
// the main capability's, as its point is.
function sideResult(capability, steps, traits) {
  const { def, own, reached } = stepsFor(capability, steps, traits);
  if (!reached || own.length === 0) return null;
  if (own.every((s) => s.notSupported)) return 'not-supported';
  const ownRow = Boolean(def.optional && def.goal);
  if (own.some((s) => s.state === 'failed')) return ownRow ? 'points' : null;
  if (ownRow && own.some((s) => s.unsupported.length > 0)) return 'not-supported';
  return ownRow && own.some((s) => s.deviation) ? 'deviation' : 'passed';
}

/**
 * Everything one run says: its main result, what it proves of the other
 * capabilities ({ capability: passed | deviation | not-supported | points }),
 * and its steps. `accepted`, `unsupported` and `oscar` hold the failed checks
 * of accepted deviations, of what the provider does not support and of
 * OSCAR's points, `deviations` the known deviations the run applied.
 */
function runEvidence(run, { main, traits, refusal, accepted, unsupported, oscar, deviations }) {
  const steps = stepsOf(run, { accepted, unsupported, oscar, deviations });
  const side = new Set(steps.flatMap((s) => capabilitiesOfStep(s, traits)));
  for (const f of arr(traits?.features)) side.add(f);
  // A refusal's result is a row of its own (R4): the capability it probes
  // still gets what its steps proved.
  if (!refusal) side.delete(main);
  const proven = {};
  for (const capability of side) {
    const result = sideResult(capability, steps, traits);
    // A failure at the steps of the capability a refusal probes is the
    // refusal's point (R4): that capability takes only what went through.
    if (result && !(refusal && capability === main && result === 'points')) proven[capability] = result;
  }
  return { main: mainResult(steps, main, traits, { refusal, status: run?.status }), proven, steps };
}

// ── The report ──────────────────────────────────────────────────────────────

const WENT_THROUGH = new Set(['passed', 'deviation']);

/** The combined result of several results (R5): null when there is none. */
function combine(results) {
  const list = results.filter(Boolean);
  if (list.length === 0) return null;
  if (list.every((r) => r === 'not-supported')) return 'not-supported';
  const problems = list.filter((r) => r === 'points' || r === 'blocked');
  if (problems.length === 0) return list.includes('deviation') ? 'deviation' : 'passed';
  return list.some((r) => WENT_THROUGH.has(r)) || problems.includes('points') ? 'points' : 'blocked';
}

// An expected refusal's result from its forms: not refused when a form was
// not; else what the forms that asked say; blocked when every form run
// stopped before it asked (#1027). A blocked form stays listed with its point.
function refusalResult(forms) {
  const run = forms.filter((f) => f.result !== 'not-run');
  if (run.length === 0) return 'not-run';
  if (run.some((f) => f.result === 'not-refused')) return 'not-refused';
  const asked = run.filter((f) => f.result !== 'blocked');
  if (asked.length === 0) return 'blocked';
  return asked.some((f) => f.result === 'deviation') ? 'deviation' : 'refused';
}

/** What the framework says of a capability: declared, not-declared, every-value, declared-not-supported, or null. */
function capabilityDeclaration(capability, fw, declaredIds) {
  const flag = DECLARED_NOT_SUPPORTED[capability];
  if (flag && fw[flag] === false) return 'declared-not-supported';
  const ids = CAPABILITY_FUNCTIONS[capability];
  if (!ids) return null;
  const answers = ids.map((id) => declarationOf(id, fw, declaredIds));
  if (answers.includes('declared')) return 'declared';
  return answers.every((a) => a === 'not-declared') ? 'not-declared' : 'every-value';
}

// The scenarios that count (R3): in the run list, or run in the window. A
// run list of null is "ALL", as POST /v1/runs reads it.
function inScope(code, runList, runs) {
  return runList === null || runList.has(code) || Boolean(runs[code]);
}

// The data file's run list as a set of codes, or null for every scenario.
function runListOf(datafile) {
  const list = datafile?.scenariosToRun;
  return list == null || list === 'ALL' ? null : new Set(arr(list).filter((c) => typeof c === 'string'));
}

// One form of a test: a scenario, its run and its result. A blocked form
// names the point of the check that blocked it (#1008), whatever capability
// that point counts against.
function formOf(item, { collectionVersion, pointOf }) {
  const { scenario, run, evidence } = item;
  const form = {
    code: scenario.code, form: item.traits.form, result: evidence ? evidence.main.result : 'not-run',
    toRunAgain: toRunAgain(run, { collectionVersion, hash: scenarioHash(scenario) }),
  };
  if (run) Object.assign(form, { runId: run.id, at: run.completed_at || run.queued_at || null, step: evidence.main.step, check: evidence.main.check });
  const point = evidence?.main.stopCheck ? pointOf?.get(evidence.main.stopCheck) : null;
  if (Number.isInteger(point?.number)) form.point = point.number;
  return form;
}

// #1053: the distribution modes a scenario counts in, product when none is read.
function modesOfScenario(scenario, datafile) {
  const modes = distributionModesOf(scenario, datafile);
  return modes.length > 0 ? modes : ['PRODUCT'];
}

// Each scenario of the report: its test, main capability, traits and run.
function scenarioItems({ datafile, catalogue, runs, runList }) {
  const items = [];
  const apart = [];
  for (const scenario of arr(datafile?.scenarios)) {
    if (!isObj(scenario) || typeof scenario.code !== 'string' || scenario.code === '') continue;
    const entry = catalogueEntryForScenario(scenario.code, catalogue);
    if (!inScope(scenario.code, runList, runs)) {
      apart.push({ code: scenario.code, entry: entry?.code || null });
      continue;
    }
    items.push({
      scenario, entry, testKey: entry?.code || scenario.code, run: runs[scenario.code] || null,
      main: K.CAPABILITY.has(entry?.capability) ? entry.capability : K.derivedCapability(scenario, datafile),
      refusal: K.isRefusalTest(scenario), traits: K.traitsOf(scenario, datafile),
      modes: modesOfScenario(scenario, datafile),
    });
  }
  return { items, apart };
}

// The failed checks of the items' runs, as linkFailures() reads them.
function failuresOf(items) {
  return items.filter((item) => item.run).flatMap((item) => arr(item.run.checks).filter(isObj)
    .map((check) => ({ check, run: item.run, code: item.scenario.code })));
}

// Each item's evidence and form, once the accepted deviations and OSCAR's
// points are known.
function withEvidence(items, { accepted, unsupported, oscar, pointOf, collectionVersion }) {
  for (const item of items) {
    item.evidence = item.run
      ? runEvidence(item.run, { main: item.main, traits: item.traits, refusal: item.refusal, accepted, unsupported, oscar, deviations: item.deviations })
      : null;
    item.form = formOf(item, { collectionVersion, pointOf });
  }
}

// The capability a step's problems are read under (R1, R7): the main one when
// they count against it, else the optional operation the step is.
function capabilityOfStep(step, item) {
  if (chargedTo(step, item.main, item.traits)) return item.main;
  const caps = capabilitiesOfStep(step, item.traits);
  return caps.find((c) => K.CAPABILITY.get(c)?.optional) || caps[0] || item.main;
}

// One problem seen in a run, as pointsOf() reads it.
function seenAt(item, step, extra) {
  const capability = step ? capabilityOfStep(step, item) : item.main;
  return {
    ...extra, capability, refusal: item.refusal && capability === item.main,
    test: { key: item.testKey, entry: item.entry?.code || null }, code: item.scenario.code, run: item.run,
  };
}

// Every failed check and known deviation of the items' runs.
function seenOf(items) {
  const seen = [];
  for (const item of items) {
    const steps = item.run ? stepsOf(item.run) : [];
    for (const step of steps) {
      const severe = step.statuses.some((s) => s >= 500);
      for (const check of [...step.failures, ...step.probes]) {
        seen.push(seenAt(item, step, { check, blocking: severe || isBlocking(check) }));
      }
    }
    for (const deviation of arr(item.deviations)) {
      seen.push(seenAt(item, steps.find((s) => stepKey(s.name) === stepKey(deviation.step)), { deviation, blocking: false }));
    }
  }
  return seen;
}

// The tests (R3): one per catalogue entry, else per scenario, with their forms.
function testsOf(items) {
  const tests = new Map();
  for (const item of items) {
    if (!tests.has(item.testKey)) {
      tests.set(item.testKey, {
        key: item.testKey, entry: item.entry?.code || null, capability: item.main, refusal: item.refusal,
        purpose: item.entry?.purpose || (typeof item.scenario.description === 'string' ? item.scenario.description : ''), forms: [],
      });
    }
    tests.get(item.testKey).forms.push(item.form);
  }
  for (const test of tests.values()) {
    test.result = test.refusal ? refusalResult(test.forms) : (combine(test.forms.map((f) => (f.result === 'not-run' ? null : f.result))) || 'not-run');
  }
  return [...tests.values()];
}

// What every run proves of each capability, by capability: [{ code, result }].
function sideEvidenceOf(items) {
  const out = new Map();
  for (const item of items) {
    for (const [capability, result] of Object.entries(item.evidence?.proven || {})) {
      if (!out.has(capability)) out.set(capability, []);
      out.get(capability).push({ code: item.scenario.code, result });
    }
  }
  return out;
}

// A row's points: those counted against it, and those that blocked one of its
// forms (#1008: a 401 at an optional read blocks the scenario after it, and
// its point is that read's), each once, in order.
function rowPointsOf(points, tests) {
  const blocking = tests.flatMap((t) => t.forms.map((f) => f.point)).filter(Number.isInteger);
  return [...new Set([...points, ...blocking])].sort((a, b) => a - b);
}

function capabilityRow(def, tests, side, { declaration, points }) {
  const formResults = tests.flatMap((t) => t.forms.map((f) => (f.result === 'not-run' ? null : f.result)));
  let result = combine([...formResults, ...side.map((s) => s.result)]) || 'not-tested';
  if (declaration === 'not-declared' || declaration === 'declared-not-supported') result = 'out-of-scope';
  const proven = side.filter((s) => WENT_THROUGH.has(s.result)).map((s) => s.code);
  return {
    id: def.id, group: def.group, label: def.label, optional: Boolean(def.optional), result, declaration,
    tests: tests.map(({ key, entry, purpose, result: r, forms }) => ({ key, entry, purpose, result: r, forms })),
    provenBy: { count: proven.length, codes: proven.slice(0, MAX_PROVEN_CODES) },
    sideProblems: side.filter((s) => !WENT_THROUGH.has(s.result)),
    points: rowPointsOf(points, tests),
  };
}

// The capability rows of some tests: a row for each capability a test or a
// run proves, or that the framework declares (#1053: `shown` says which of
// those declared rows belong to the mode read).
function capabilityRowsOf(tests, side, { fw, declaredIds, points, shown = () => true, belongs = () => true }) {
  const rows = [];
  for (const def of K.CAPABILITIES) {
    if (!belongs(def)) continue;
    const own = tests.filter((t) => !t.refusal && t.capability === def.id);
    const evidence = side.get(def.id) || [];
    const declaration = capabilityDeclaration(def.id, fw, declaredIds);
    if (own.length === 0 && evidence.length === 0 && (declaration !== 'declared' || !shown(def))) continue;
    const rowPoints = numbersOf(points.filter((p) => p.capability === def.id && !p.expectedRefusal));
    rows.push(capabilityRow(def, own, evidence, { declaration, points: rowPoints }));
  }
  return rows;
}

function refusalsOf(tests, points) {
  return tests.filter((t) => t.refusal).map(({ key, entry, purpose, capability, result, forms }) => ({
    key, entry, purpose, capability, capabilityLabel: K.CAPABILITY.get(capability)?.label || capability, result, forms,
    points: numbersOf(points.filter((p) => p.expectedRefusal && p.tests.some((t) => t.key === key))),
  }));
}

// #1053: a declared capability not tested is listed under its own mode only:
// the fares group under fare-based distribution, the others under product.
// The fares group is never a row of product-based distribution, even for a
// scenario that asks fares and books the product (it counts in both modes):
// what it proves of the product sale is read on the other rows.
const ownMode = (def) => (def.group === 'Fares' ? 'FARE' : 'PRODUCT');
const belongsTo = (mode, capability) => mode === 'FARE' || K.CAPABILITY.get(capability)?.group !== 'Fares';

// The scenario codes a point was met in.
const pointCodes = (p) => arr(p.tests).flatMap((t) => arr(t.codes));

/**
 * #1053: one section per distribution mode, when the framework declares
 * fare-based distribution or a fare scenario is read; else null (a product
 * provider's report is as before). The points keep the report's numbers.
 */
function modesSplit(items, { fw, declaredIds, points, truncated }) {
  const fare = declaredDistributionModes(fw).includes('FARE') || items.some((i) => i.modes.includes('FARE'));
  if (!fare) return null;
  return DISTRIBUTION_MODES.map((mode) => {
    const of = items.filter((i) => i.modes.includes(mode));
    const codes = new Set(of.map((i) => i.scenario.code));
    const modePoints = points.filter((p) => belongsTo(mode, p.capability) && pointCodes(p).some((c) => codes.has(c)));
    const tests = testsOf(of).filter((t) => belongsTo(mode, t.capability));
    const capabilities = capabilityRowsOf(tests, sideEvidenceOf(of), {
      fw, declaredIds, points: modePoints, shown: (def) => ownMode(def) === mode, belongs: (def) => belongsTo(mode, def.id),
    });
    const expectedRefusals = refusalsOf(tests, modePoints);
    return {
      mode, label: DISTRIBUTION_MODE_TEXT[mode], scenarios: of.length, capabilities, expectedRefusals,
      summary: summaryOf({ capabilities, expectedRefusals, notTested: [], apart: [], points: modePoints, truncated }),
    };
  });
}

// #1053: each point names the modes of the scenarios it was met in, when the
// report is split.
function withPointModes(points, items, byMode) {
  if (!byMode) return points;
  const modesOf = new Map(items.map((i) => [i.scenario.code, i.modes]));
  return points.map((p) => {
    const modes = new Set(pointCodes(p).flatMap((c) => modesOf.get(c) || []));
    return { ...p, modes: DISTRIBUTION_MODES.filter((m) => modes.has(m)) };
  });
}

const COUNTED = new Set(['passed', 'deviation', 'points', 'blocked', 'not-supported']);
const numbersOf = (points) => points.map((p) => p.number);

function summaryOf({ capabilities, expectedRefusals, notTested, apart, points, truncated }) {
  const count = (r) => capabilities.filter((c) => c.result === r).length;
  const kinds = (k) => points.filter((p) => p.kind === k).length;
  return {
    tested: capabilities.filter((c) => COUNTED.has(c.result)).length,
    passed: count('passed'), deviation: count('deviation'), points: count('points'), blocked: count('blocked'),
    notSupported: count('not-supported'), notTested: count('not-tested'), outOfScope: count('out-of-scope'),
    expectedRefusals: {
      total: expectedRefusals.length, refused: expectedRefusals.filter((r) => r.result === 'refused').length,
      deviation: expectedRefusals.filter((r) => r.result === 'deviation').length,
      notRefused: expectedRefusals.filter((r) => r.result === 'not-refused').length, blocked: expectedRefusals.filter((r) => r.result === 'blocked').length,
      notRun: expectedRefusals.filter((r) => r.result === 'not-run').length,
    },
    pointsToLookAt: {
      total: points.length, provider: kinds('provider'), accepted: kinds('accepted'), unsupported: kinds('unsupported'), questions: kinds('question'),
      oscar: kinds('oscar'),
      truncated,
    },
    declaredWithoutScenario: notTested.length, apart: apart.length,
  };
}

/**
 * The coverage by capability.
 *   framework, datafile   as coverageOf() (the data file as the reader sees it)
 *   catalogue             the catalogue's entries
 *   runs                  { code: latest finished run } with `steps` (its
 *                         run_requests: request_name, http_status) and
 *                         `checks` (its failed checks: request_name,
 *                         assertion_name, category, severity, http_status,
 *                         problem_code), in run order
 *   warnings              { code: [the latest run's [WARNING] lines] }, for
 *                         the known deviations it applied
 *   findings              the company's findings, resolved ones included
 *   suggestions           the #735 drafts: { accepted: { key: findingId },
 *                         oscarIssues: [key] }
 *   functions             coverageOf()'s functions, for the declared ones
 *                         without a scenario
 * -> { capabilities, expectedRefusals, points, apart, notTested, summary }
 */
function capabilityCoverageOf({
  framework, datafile, catalogue = [], runs = {}, warnings = {}, findings = [], suggestions = {}, functions = [], collectionVersion = null,
}) {
  const fw = frameworkOf(framework);
  const declaredIds = new Set(declaredFunctions(fw).map((f) => f.id));
  const { items, apart } = scenarioItems({ datafile, catalogue: arr(catalogue), runs: runs || {}, runList: runListOf(datafile) });
  for (const item of items) item.deviations = item.run ? P.knownDeviationsOf(warnings?.[item.scenario.code]) : [];
  const links = P.linkFailures(failuresOf(items), { findings, suggestions });
  const { points, truncated, accepted, unsupported, oscar, pointOf } = P.pointsOf(seenOf(items), {
    links, findings, capabilities: K.CAPABILITIES.map((c) => c.id), label: (id) => K.CAPABILITY.get(id)?.label || id,
  });
  withEvidence(items, { accepted, unsupported, oscar, pointOf, collectionVersion });
  const tests = testsOf(items);
  const capabilities = capabilityRowsOf(tests, sideEvidenceOf(items), { fw, declaredIds, points });
  const expectedRefusals = refusalsOf(tests, points);
  const notTested = arr(functions).filter((f) => f.state === 'not-covered' || f.state === 'never-run')
    .map((f) => ({ id: f.id, group: f.group, label: f.label, state: f.state }));
  const byMode = modesSplit(items, { fw, declaredIds, points, truncated });
  return {
    capabilities, expectedRefusals, points: withPointModes(points, items, byMode), apart, notTested,
    summary: summaryOf({ capabilities, expectedRefusals, notTested, apart, points, truncated }),
    ...(byMode ? { byMode } : {}),
  };
}

module.exports = {
  capabilityCoverageOf, runEvidence, stepsOf, combine, capabilityDeclaration, RESULT_TEXT, CAPABILITY_FUNCTIONS,
};
