// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * throughTickets.js — one ticket sold over several carriers (#1643). Pure.
 *
 * A through ticket is one contract of carriage for a journey of several
 * carriers. OSDM says under which regime an admission is one in two members:
 * `regulatoryConditions` (a closed list; `EU_PRR` is the European passenger
 * rights regulation, `CIT_AJC` CIT's Agreement on Journey Continuation, from
 * OSDM 3.8) and `throughTicketTags` (an extensible list; `RESPLUS` is the tag
 * of the Swedish regulation). An offer names the tags it holds, the booking
 * request may send them back (`OfferSelection.throughTicketTags`) and the
 * booked offer says which were applied (`appliedThroughTicketTags`).
 *
 * The Test Framework declares it in two keys:
 *   - `throughTicketRegimes`: the regimes the provider sells through tickets
 *     under, of THROUGH_TICKET_REGIMES. Declared only when listed: absent or
 *     empty is none, since most providers sell none.
 *   - `throughTicketTagsAtBooking`: true when the provider wants the tags it
 *     offered sent back in the booking request. Read only when a declared
 *     regime is a tag (`sendsThroughTicketTags()`); absent is false.
 *
 * A scenario says what it expects of the offer it books in
 * `regulatoryConditions` and `throughTicketTags` (each a list of values, or
 * its text: "a, b"), and may say itself whether the tags are sent back
 * (`sendThroughTicketTags`). The collection reads them
 * (library-bruno/throughTickets.js), and the server reads them the same way,
 * which a test holds; here is what the server does with them: the golden
 * rule's warnings, the run's copy, and what a framework writer refuses.
 */

// The regimes and the reading of a framework's are in the file the editor
// shares with the server (public/js/framework-rules.js, #1728).
const {
  THROUGH_TICKET_REGIMES, THROUGH_TICKET_CONDITIONS, THROUGH_TICKET_TAGS, declaredThroughTicketRegimes, sendsThroughTicketTags,
} = require('../../public/js/framework-rules.js');

// The server's words for a regime, for the coverage report and the catalogue.
const THROUGH_TICKET_TEXT = Object.freeze({
  EU_PRR: 'under the European passenger rights regulation (EU_PRR)',
  CIT_AJC: "under CIT's Agreement on Journey Continuation (CIT_AJC)",
  RESPLUS: 'tagged RESPLUS (the Swedish regulation)',
});
/** The words for a value a scenario expects: the regime's own, or "naming X" for a value that is no regime. */
const throughTicketWords = (value) => THROUGH_TICKET_TEXT[value] || `naming ${value}`;
// What is echoed of a value that is not a regime, in a refusal.
const MAX_ECHO = 40;
const MAX_NAMED = 5;

// What is read of a scenario's list, as the collection reads it: texts of
// this length at most, and this many of them.
const MAX_TEXT = 120;
const MAX_VALUES = 8;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
// A list a scenario gives as a list or as its text ("a, b").
function listOrText(value) {
  if (typeof value === 'string') return value.split(',');
  return Array.isArray(value) ? value : [];
}
// The texts of such a list, trimmed, each once, in the list's order.
function texts(value) {
  const read = listOrText(value).filter((v) => typeof v === 'string').map((v) => v.trim()).filter((v) => v !== '' && v.length <= MAX_TEXT);
  return [...new Set(read)].slice(0, MAX_VALUES);
}

/** True when the framework declares this regime. */
const throughTicketDeclared = (framework, regime) => declaredThroughTicketRegimes(framework).includes(regime);

/** The regulatory conditions a scenario expects of the offer it books. */
const regulatoryConditionsOf = (scenario) => (isObj(scenario) ? texts(scenario.regulatoryConditions) : []);

/** The through-ticket tags a scenario expects of the offer it books. */
const throughTicketTagsOf = (scenario) => (isObj(scenario) ? texts(scenario.throughTicketTags) : []);

/** Every value a scenario expects, conditions first, each once. */
const throughTicketValuesOf = (scenario) => [...new Set([...regulatoryConditionsOf(scenario), ...throughTicketTagsOf(scenario)])];

/** True when the scenario expects a regulatory condition or a through-ticket tag. */
const expectsThroughTicket = (scenario) => throughTicketValuesOf(scenario).length > 0;

/**
 * The framework's `throughTicket:<VALUE>` warnings for a scenario: one per
 * value it expects that is not a declared regime. A value no framework can
 * declare (`CIV`, a tag of another country) is not declared either.
 */
function undeclaredThroughTickets(scenario, framework) {
  const declared = declaredThroughTicketRegimes(framework);
  return throughTicketValuesOf(scenario).filter((value) => !declared.includes(value)).map((value) => `throughTicket:${value}`);
}

/**
 * On the run's copy of a data file: where the framework says the tags
 * offered are sent back at booking, each scenario that expects a tag and
 * does not say itself whether they are sent gets `sendThroughTicketTags:
 * true`. Returns how many scenarios were given it.
 */
function withThroughTicketTags(datafile, framework) {
  if (!sendsThroughTicketTags(framework) || !Array.isArray(datafile?.scenarios)) return 0;
  let count = 0;
  for (const sc of datafile.scenarios) {
    // Its own answer, yes or no, is kept; an empty text is no answer.
    if (throughTicketTagsOf(sc).length === 0 || (sc.sendThroughTicketTags != null && sc.sendThroughTicketTags !== '')) continue;
    sc.sendThroughTicketTags = true;
    count += 1;
  }
  return count;
}

// What a refusal names of the values that are no regime: a few, each cut.
const named = (values) => values.slice(0, MAX_NAMED).map((v) => String(v).slice(0, MAX_ECHO)).join(', ');

// The problem of framework.throughTicketRegimes, or null.
function regimesProblem(value) {
  if (value === undefined || value === null) return null;
  const regimes = THROUGH_TICKET_REGIMES.join(', ');
  if (!Array.isArray(value)) return `throughTicketRegimes must be a list of regimes (${regimes}).`;
  const unknown = value.filter((r) => !THROUGH_TICKET_REGIMES.includes(r));
  if (unknown.length > 0) return `throughTicketRegimes: ${named(unknown)} is not a through-ticket regime (${regimes}).`;
  if (new Set(value).size !== value.length) return 'throughTicketRegimes names a regime twice.';
  return null;
}

/**
 * What a framework writer refuses (400), as one sentence, or null:
 * `throughTicketRegimes` that is not a list, or a list naming a regime twice
 * or a value that is not one of THROUGH_TICKET_REGIMES;
 * `throughTicketTagsAtBooking` that is not true or false. Absent passes.
 */
function throughTicketProblem(framework) {
  if (!isObj(framework)) return null;
  const problem = regimesProblem(framework.throughTicketRegimes);
  if (problem) return problem;
  const atBooking = framework.throughTicketTagsAtBooking;
  if (atBooking !== undefined && atBooking !== null && typeof atBooking !== 'boolean') return 'throughTicketTagsAtBooking must be true or false.';
  return null;
}

module.exports = {
  THROUGH_TICKET_REGIMES, THROUGH_TICKET_CONDITIONS, THROUGH_TICKET_TAGS, THROUGH_TICKET_TEXT, throughTicketWords,
  declaredThroughTicketRegimes, sendsThroughTicketTags, throughTicketDeclared,
  regulatoryConditionsOf, throughTicketTagsOf, throughTicketValuesOf, expectsThroughTicket,
  undeclaredThroughTickets, withThroughTicketTags, throughTicketProblem,
};
