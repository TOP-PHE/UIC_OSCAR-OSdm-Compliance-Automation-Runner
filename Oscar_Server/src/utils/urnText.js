// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * urnText.js — the URNs a sentence holds (#1777). Pure.
 *
 * A provider writes its checklist in its own words: "operator Example Rail
 * (urn:uic:rics:1185)." A URN ends at a space, a comma or a semicolon; what
 * the sentence puts right after it is not part of it: a full stop, a colon, a
 * quotation mark, a closing bracket whose opening one stands before the URN.
 * A pair of brackets inside a URN is part of it, as RFC 8141 allows.
 */

const URN = /urn:[^\s,;]+/g;
const SENTENCE_MARKS = new Set([...'.:!?…"\'`”’»>']);
const OPENING = Object.freeze({ ')': '(', ']': '[', '}': '{' });

const countOf = (text, char) => text.split(char).length - 1;

/** `raw`, a URN as cut at a space, without what the sentence put after it. */
function trimmedUrn(raw) {
  // The closing brackets of each kind that have no opening one in the URN.
  const extra = {};
  for (const [closing, opening] of Object.entries(OPENING)) extra[closing] = countOf(raw, closing) - countOf(raw, opening);
  let end = raw.length;
  while (end > 0) {
    const last = raw[end - 1];
    if (extra[last] > 0) extra[last]--;
    else if (!SENTENCE_MARKS.has(last)) break;
    end--;
  }
  return raw.slice(0, end);
}

/** The URNs of `text`, in order: [{ urn, at }], `at` where each one starts. */
function urnsIn(text, trim = trimmedUrn) {
  return [...String(text ?? '').matchAll(URN)].map(m => ({ urn: trim(m[0]), at: m.index }));
}

// A company of the RICS register is four letters or digits: OSDM takes "a
// RICS company code or compatible ERA company code", and the ERA's have letters.
const RICS = /^urn:uic:rics:/i;
const RICS_COMPANY = /^urn:uic:rics:[a-z0-9]{4}$/i;

/** Whether `urn` says it is a RICS company code and is not four letters or digits. */
const isOddRicsCode = urn => RICS.test(urn) && !RICS_COMPANY.test(urn);

module.exports = { urnsIn, trimmedUrn, isOddRicsCode };
