// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * runFilters.js — what a batch runs, chosen at launch (#1029). Pure.
 *
 * Every scenario of the data file has four facets, all computed, none tagged
 * by hand:
 *  - category: `intrusion` for the simulator's intrusion tests (#1519: an
 *    `attack.` fault, or a code `SIM_FAULT_ATTACK_`), which suspend the
 *    company's endpoint when OSCAR sees them; `simulated` for its other
 *    deliberate errors (a code `SIM_WRONG_` / `SIM_FAULT_`, or a scenario
 *    naming `simulatorFaults`); `refusal` for an expected refusal
 *    (`isRefusalTest()`: the `NHF_` codes and the refusal probes), else
 *    `happy`;
 *  - group: the group of its main capability, as the coverage report reads
 *    it (the catalogue entry's capability, else `derivedCapability()`);
 *    `groups` adds the groups that capability also belongs to at launch
 *    (`ALSO_IN`: a fare refund is a refund too, #1045), and a scenario is kept
 *    by any of their boxes;
 *  - form: the form of its offer request (`offerRequestFormOf()`);
 *  - modes: its distribution modes, product based and / or fare based, as
 *    the Test Framework's distribution check reads them
 *    (`distributionModesOf()`, #936; #1039);
 *  - its latest finished run: `never`, `failed` (a check failed, or the run
 *    ended FAILED) or `passed`, and whether it is to run again (never run, or
 *    older than the collection or the scenario, or not known).
 *
 * A selection { base, categories, modes, groups, forms, lastRun } keeps the
 * scenarios whose facets are all ticked: AND between the filters, OR within
 * one (a scenario of both modes is kept by either). `base` is `all` (every
 * scenario the person sees) or `list` (their run list); the route reads it.
 */

const K = require('./capabilities');
const { offerRequestFormOf } = require('./frameworkGating');
const { catalogueEntryForScenario } = require('./scenarioCatalogue');
const { scenarioHash, toRunAgain } = require('./frameworkCoverage');
const { DISTRIBUTION_MODES, distributionModesOf } = require('./distributionModes');

const CATEGORIES = Object.freeze(['happy', 'refusal', 'simulated', 'intrusion']);
const CATEGORY_TEXT = Object.freeze({
  happy: 'Happy flows', refusal: 'Expected refusals', simulated: 'Simulated errors',
  // #1519: an intrusion seen stops the run and suspends the endpoint, so the
  // rest of the batch is refused until a Test Manager resumes it.
  intrusion: 'Intrusion tests (suspend the endpoint)',
});
// The simulator's deliberate errors, whichever box: kept out of the coverage.
const SIMULATED_CATEGORIES = Object.freeze(['simulated', 'intrusion']);
const FORMS = Object.freeze(['SEARCH', 'SPECIFICATION', 'TRIP_IDS', 'NON_TRIP_PLACES', 'NON_TRIP_ZONES', 'NON_TRIP_NUTS']);
const FORM_TEXT = Object.freeze({
  SEARCH: 'Search', SPECIFICATION: 'Specification', TRIP_IDS: 'Trip id',
  NON_TRIP_PLACES: 'Without a trip: stop places', NON_TRIP_ZONES: 'Without a trip: zones', NON_TRIP_NUTS: 'Without a trip: NUTS codes',
});
const BASES = Object.freeze(['all', 'list']);
const LAST_RUNS = Object.freeze(['all', 'toRunAgain', 'failed']);
const LAST_RUN_TEXT = Object.freeze({ all: 'All', toRunAgain: 'To run again', failed: 'Failed at the last run' });
const MODES = DISTRIBUTION_MODES;
const MODE_TEXT = Object.freeze({ PRODUCT: 'Product based', FARE: 'Fare based' });
const SELECTION_KEYS = Object.freeze(['base', 'categories', 'modes', 'groups', 'forms', 'lastRun']);

/** What the page starts with: happy flows and expected refusals, everything else. */
const DEFAULT_SELECTION = Object.freeze({
  base: 'all', categories: ['happy', 'refusal'], modes: [...MODES], groups: [...K.GROUPS], forms: [...FORMS], lastRun: 'all',
});

// #1045: groups a capability also belongs to in the launch filters. The
// coverage report keeps one group, the main capability's; at launch a fare
// refund is kept by the Refund box as well as by Fares.
const ALSO_IN = Object.freeze({ 'fares.refund': Object.freeze(['Refund']) });

const SIMULATED_CODE = /^SIM_(?:WRONG|FAULT)_/;
const INTRUSION_PREFIX = 'SIM_FAULT_ATTACK_';
const arr = (v) => (Array.isArray(v) ? v : []);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const text = (v) => (typeof v === 'string' ? v : '');

// A scenario that asks the simulator for faults (#833), whatever its code.
const namesFaults = (scenario) => (Array.isArray(scenario.simulatorFaults)
  ? scenario.simulatorFaults.length > 0
  : text(scenario.simulatorFaults).trim() !== '');

// #1519: the faults a scenario asks, as words: a list, or a text split on
// spaces and commas, as the collection reads it (simulatorFaultsValue()).
const faultsOf = (scenario) => (Array.isArray(scenario.simulatorFaults)
  ? scenario.simulatorFaults.map(text)
  : text(scenario.simulatorFaults).split(/[\s,]+/));

// #1519: an intrusion test, whose answer OSCAR must refuse as an attack.
const isIntrusion = (scenario) => text(scenario.code).startsWith(INTRUSION_PREFIX)
  || faultsOf(scenario).some((f) => f.trim().startsWith('attack.'));

/** happy, refusal, simulated or intrusion. */
function categoryOf(scenario) {
  if (!isObj(scenario)) return 'happy';
  if (isIntrusion(scenario)) return 'intrusion';
  if (SIMULATED_CODE.test(text(scenario.code)) || namesFaults(scenario)) return 'simulated';
  return K.isRefusalTest(scenario) ? 'refusal' : 'happy';
}

// The scenario's main capability: its catalogue entry's, else derived.
function capabilityOf(scenario, datafile, entries) {
  const entry = catalogueEntryForScenario(scenario.code, arr(entries));
  return K.CAPABILITY.has(entry?.capability) ? entry.capability : K.derivedCapability(scenario, datafile);
}

// The group of a capability, as the coverage report reads it.
function groupOfCapability(capability) {
  const group = K.CAPABILITY.get(capability)?.group;
  return K.GROUPS.includes(group) ? group : 'Sale';
}

// #1045: every group whose box keeps a capability at launch: its own, then those it is also in.
function groupsOfCapability(capability) {
  const main = groupOfCapability(capability);
  const also = arr(ALSO_IN[capability]).filter((g) => g !== main && K.GROUPS.includes(g));
  return [main, ...also];
}

/** The group of the scenario's main capability, as the coverage report reads it. */
function groupOf(scenario, datafile, entries) {
  return groupOfCapability(capabilityOf(scenario, datafile, entries));
}

/** #1045: every group whose box keeps the scenario at launch: its own, then those its capability is also in. */
function groupsOf(scenario, datafile, entries) {
  return groupsOfCapability(capabilityOf(scenario, datafile, entries));
}

// A facet's groups; one made before `groups` existed has its group only.
const facetGroups = (facet) => (arr(facet?.groups).length > 0 ? facet.groups : [facet?.group]);

/** SEARCH, SPECIFICATION, TRIP_IDS, NON_TRIP_PLACES, NON_TRIP_ZONES or NON_TRIP_NUTS. */
function formOf(scenario, datafile) {
  const form = offerRequestFormOf(scenario, datafile);
  return FORMS.includes(form) ? form : 'SEARCH';
}

// A facet's modes; one that names none is a product sale, as modesOf() reads it.
const facetModes = (facet) => (arr(facet?.modes).length > 0 ? facet.modes : ['PRODUCT']);

/** #1039: PRODUCT and / or FARE; a scenario that names neither is a product sale. */
function modesOf(scenario, datafile) {
  const modes = distributionModesOf(scenario, datafile).filter((m) => MODES.includes(m));
  return modes.length > 0 ? modes : ['PRODUCT'];
}

/**
 * What the latest finished run says ({ status, failed, collection_version,
 * scenario_hash } or nothing): { lastRun, toRunAgain }.
 */
function lastRunOf(run, scenario, collectionVersion) {
  if (!isObj(run)) return { lastRun: 'never', toRunAgain: true };
  const failed = run.status === 'FAILED' || Number(run.failed) > 0;
  // Unknown (a run from before the versions were recorded) counts as to run again.
  const again = toRunAgain(run, { collectionVersion, hash: scenarioHash(scenario) }) !== false;
  return { lastRun: failed ? 'failed' : 'passed', toRunAgain: again };
}

/**
 * The facets of each scenario named in `codes`, in that order:
 * [{ code, category, modes, group, groups, form, lastRun, toRunAgain }]. `runs` maps a code
 * to its latest finished run.
 */
function facetsOf(codes, { datafile, entries = [], runs = {}, collectionVersion = null } = {}) {
  const byCode = new Map(arr(datafile?.scenarios).filter((s) => isObj(s) && typeof s.code === 'string').map((s) => [s.code, s]));
  return arr(codes).filter((code) => byCode.has(code)).map((code) => {
    const scenario = byCode.get(code);
    // #1726: the capability is worked out once; its group and its groups are read from it.
    const groups = groupsOfCapability(capabilityOf(scenario, datafile, entries));
    return {
      code, category: categoryOf(scenario), modes: modesOf(scenario, datafile), group: groups[0],
      groups,
      form: formOf(scenario, datafile),
      ...lastRunOf(runs?.[code], scenario, collectionVersion),
    };
  });
}

// One list of the selection: every value known, each once.
function listProblem(value, known, name) {
  if (value === undefined) return null;
  if (!Array.isArray(value)) return `selection.${name} must be a list`;
  const unknown = value.filter((v) => !known.includes(v));
  if (unknown.length > 0) return `selection.${name}: unknown value ${JSON.stringify(String(unknown[0])).slice(0, 60)} (known: ${known.join(', ')})`;
  return null;
}

/** Why a selection cannot be used, as a sentence; null when it can. */
function selectionProblem(selection) {
  if (!isObj(selection)) return 'selection must be an object';
  const extra = Object.keys(selection).find((k) => !SELECTION_KEYS.includes(k));
  if (extra) return `selection.${extra.slice(0, 40)} is not known (known: ${SELECTION_KEYS.join(', ')})`;
  if (selection.base !== undefined && !BASES.includes(selection.base)) return `selection.base must be one of ${BASES.join(', ')}`;
  if (selection.lastRun !== undefined && !LAST_RUNS.includes(selection.lastRun)) return `selection.lastRun must be one of ${LAST_RUNS.join(', ')}`;
  return listProblem(selection.categories, CATEGORIES, 'categories')
    || listProblem(selection.modes, MODES, 'modes')
    || listProblem(selection.groups, K.GROUPS, 'groups')
    || listProblem(selection.forms, FORMS, 'forms');
}

/** A selection with every missing key at its default. Call after selectionProblem(). */
function withDefaults(selection) {
  const s = isObj(selection) ? selection : {};
  return {
    base: s.base ?? DEFAULT_SELECTION.base,
    categories: s.categories ?? [...DEFAULT_SELECTION.categories],
    modes: s.modes ?? [...DEFAULT_SELECTION.modes],
    groups: s.groups ?? [...DEFAULT_SELECTION.groups],
    forms: s.forms ?? [...DEFAULT_SELECTION.forms],
    lastRun: s.lastRun ?? DEFAULT_SELECTION.lastRun,
  };
}

/** Whether a scenario's facets are all ticked. */
function keeps(facet, selection) {
  if (!selection.categories.includes(facet.category)) return false;
  // A scenario of both modes is kept by either box.
  if (!facetModes(facet).some((m) => selection.modes.includes(m))) return false;
  // #1045: a fare refund is kept by the Refund box or the Fares box.
  if (!facetGroups(facet).some((g) => selection.groups.includes(g)) || !selection.forms.includes(facet.form)) return false;
  if (selection.lastRun === 'toRunAgain') return facet.toRunAgain;
  if (selection.lastRun === 'failed') return facet.lastRun === 'failed';
  return true;
}

/** The codes a selection keeps, in the order of `facets`. */
function selectCodes(facets, selection) {
  const s = withDefaults(selection);
  return arr(facets).filter((f) => keeps(f, s)).map((f) => f.code);
}

/**
 * What the page shows before a launch: how many scenarios the base holds
 * (`total`), how many the selection keeps (`selected`), and how many of the
 * base each value holds, filter by filter (`counts`), with the labels.
 */
function previewOf(facets, selection) {
  const list = arr(facets);
  const tally = (values, key) => Object.fromEntries(values.map((v) => [v, list.filter((f) => f[key] === v).length]));
  return {
    total: list.length,
    selected: selectCodes(list, selection).length,
    counts: {
      categories: tally(CATEGORIES, 'category'),
      modes: Object.fromEntries(MODES.map((m) => [m, list.filter((f) => facetModes(f).includes(m)).length])),
      groups: Object.fromEntries(K.GROUPS.map((g) => [g, list.filter((f) => facetGroups(f).includes(g)).length])),
      forms: tally(FORMS, 'form'),
      lastRun: { all: list.length, toRunAgain: list.filter((f) => f.toRunAgain).length, failed: list.filter((f) => f.lastRun === 'failed').length },
    },
    labels: { categories: CATEGORY_TEXT, modes: MODE_TEXT, groups: Object.fromEntries(K.GROUPS.map((g) => [g, g])), forms: FORM_TEXT, lastRun: LAST_RUN_TEXT },
  };
}

// How the values of one filter read: nothing when it keeps every value, the
// values when there are three or fewer, else how many.
function valuesText(values, all, text, many) {
  if (values.length === all.length && key(values) === key(all)) return null;
  if (values.length > 3) return `${values.length} ${many}`;
  return values.map((v) => text[v] || v).join(' + ');
}
// Code-unit order: the same list in any order gives the same key.
function byCodeUnits(a, b) {
  if (a === b) return 0;
  return String(a) < String(b) ? -1 : 1;
}
const key = (list) => [...list].sort(byCodeUnits).join('|');

/**
 * What a batch ran, in words (#1029 PR 3): "Expected refusals · Refund",
 * "Run list · Happy flows + Expected refusals · Failed at the last run". A
 * filter that keeps everything is not said, the categories always are.
 */
function selectionLabel(selection) {
  const s = withDefaults(selection);
  const parts = [];
  if (s.base === 'list') parts.push('Run list');
  const categories = s.categories.length === CATEGORIES.length
    ? 'Every category'
    : s.categories.map((c) => CATEGORY_TEXT[c] || c).join(' + ');
  parts.push(categories, valuesText(s.modes, MODES, MODE_TEXT, 'modes'), valuesText(s.groups, K.GROUPS, {}, 'capabilities'),
    valuesText(s.forms, FORMS, FORM_TEXT, 'forms'));
  if (s.lastRun !== 'all') parts.push(LAST_RUN_TEXT[s.lastRun]);
  return parts.filter(Boolean).join(' · ');
}

module.exports = {
  selectionLabel,
  CATEGORIES, CATEGORY_TEXT, SIMULATED_CATEGORIES, MODES, MODE_TEXT, FORMS, FORM_TEXT, BASES, LAST_RUNS, LAST_RUN_TEXT, DEFAULT_SELECTION,
  categoryOf, modesOf, groupOf, groupsOf, formOf, lastRunOf, facetsOf, ALSO_IN, selectionProblem, withDefaults, selectCodes, previewOf,
};
