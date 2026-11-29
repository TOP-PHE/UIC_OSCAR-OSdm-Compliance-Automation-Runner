// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * datafileIdentifiers.js — the shape of what a data file names things by.
 *
 * A scenario's code, and the ids that tie a scenario to an entry of a list,
 * are identifiers: every page draws them, and they reach file names, logs and
 * reports. They are checked when a save adds them:
 *  - a code is plain text: no markup or quoting character, no control
 *    character, 200 characters at most;
 *  - an id is a whole number, or a short word of letters, digits, _ . : -
 *
 * What the stored file already holds is left as it is, so that an old file
 * stays saveable: only what a save adds is refused. The Test Framework's
 * overrule codes are held to the id's shape by frameworkCodesProblem().
 *
 * Pure: plain objects in, findings or a sentence out. Nothing recurses.
 */

const { RESOURCE_LISTS, refSlots } = require('./datafileOwnership');

const CODE_MAX = 200;
// < > " ' ` & and the control characters.
const CODE_REFUSED = /[<>"'`&\x00-\x1f\x7f]/;
const ID_WORD = /^[A-Za-z0-9_.:-]{1,64}$/;
const LISTED = 5;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const arr = (v) => (Array.isArray(v) ? v : []);

/** What is wrong with a scenario code, or null. */
function codeProblem(code) {
  if (code === undefined || code === null) return null;   // the editor and the schema say so
  if (typeof code !== 'string') return 'is not text';
  if (code.length > CODE_MAX) return `is longer than ${CODE_MAX} characters`;
  if (CODE_REFUSED.test(code)) return 'holds a character a code cannot have (< > " \' ` & or a control character)';
  return null;
}

/** What is wrong with an id, or null. */
function idProblem(id) {
  if (id === undefined || id === null || id === '') return null;   // names nothing
  if (typeof id === 'number') return Number.isSafeInteger(id) ? null : 'is not a whole number';
  if (typeof id === 'string') return ID_WORD.test(id) ? null : 'is neither a whole number nor a short word of letters, digits, _ . : -';
  return 'is neither a number nor a word';
}

/**
 * Every identifier of the file that is not one: [{ where, kind, value,
 * problem }]. `where` names a position, never the value.
 */
function identifierProblems(datafile) {
  const found = [];
  if (!isObj(datafile)) return found;
  const note = (where, kind, value, problem) => { if (problem) found.push({ where, kind, value, problem }); };
  const scenarios = arr(datafile.scenarios);
  scenarios.forEach((sc, i) => {
    if (isObj(sc)) note(`scenario ${i + 1}, its code`, 'code', sc.code, codeProblem(sc.code));
  });
  for (const [list, ref] of RESOURCE_LISTS) {
    const slots = refSlots(list, ref);
    scenarios.forEach((sc, i) => {
      if (!isObj(sc)) return;
      for (const slot of slots) {
        const id = slot.get(sc);
        note(`scenario ${i + 1}, ${ref}`, 'id', id, idProblem(id));
      }
    });
    arr(datafile[list]).forEach((entry, i) => {
      if (isObj(entry)) note(`${list}, entry ${i + 1}, its id`, 'id', entry.id, idProblem(entry.id));
    });
  }
  return found;
}

const signature = (p) => `${p.kind}|${typeof p.value}|${JSON.stringify(p.value)}`;

/** The identifiers `next` holds that are not ones, and that `stored` did not hold. */
function identifiersAddedBy(stored, next) {
  const before = new Set(identifierProblems(stored).map(signature));
  return identifierProblems(next).filter((p) => !before.has(signature(p)));
}

/** The sentence for a save that is refused, or null. */
function identifierRefusal(stored, next) {
  const added = identifiersAddedBy(stored, next);
  if (added.length === 0) return null;
  const shown = added.slice(0, LISTED).map((p) => `${p.where} ${p.problem}`).join('; ');
  const more = added.length > LISTED ? `; and ${added.length - LISTED} more` : '';
  return `This data file cannot be saved: ${shown}${more}. A scenario code is plain text, and the id of a list entry a whole number: correct ${added.length === 1 ? 'it' : 'them'} in Test Config.`;
}

/**
 * The Test Framework's overrule codes (iropsCodes.refund / .exchange) are
 * words: the sentence for a framework that is not saved, or null.
 */
function frameworkCodesProblem(framework) {
  const codes = framework?.iropsCodes;
  if (codes === undefined || codes === null) return null;
  if (!isObj(codes)) return 'The Test Framework\'s overrule codes (iropsCodes) are not an object.';
  for (const type of ['refund', 'exchange']) {
    const list = codes[type];
    if (list === undefined || list === null) continue;
    if (!Array.isArray(list)) return `The Test Framework's ${type} overrule codes are not a list.`;
    const bad = list.findIndex((code) => typeof code !== 'string' || !ID_WORD.test(code));
    if (bad !== -1) return `The Test Framework's ${type} overrule code ${bad + 1} is not a code: letters, digits, _ . : - only, 64 characters at most.`;
  }
  return null;
}

module.exports = { codeProblem, idProblem, identifierProblems, identifiersAddedBy, identifierRefusal, frameworkCodesProblem, CODE_MAX };
