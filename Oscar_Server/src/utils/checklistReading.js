// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * checklistReading.js — one free-text answer of the set-up checklist read as
 * a value: a station, a local time, a product with its operator (#862, moved
 * out of checklistConfiguration.js by #1777). Pure.
 *
 * READING is how answers are read. FORMER_READING is how they were read before
 * #1777, when a URN kept the bracket or the full stop after it: the Test Data
 * made then is recognised by it (checklistCorrections.js, #1778), nothing is
 * ever read by it to be stored.
 */

const { offsetOfStopPlace } = require('./stationZones');
const { urnsIn } = require('./urnText');

const textOf = v => (typeof v === 'string' ? v.trim() : '');

// "urn:uic:stn:8503000", "8503000 Zürich HB" → the stop place's URN, or ''.
// A code of 7 or 8 digits is kept as written (some providers give the check
// digit too).
function stationOf(text, trim) {
  const t = textOf(text);
  const urn = /urn:uic:stn:\d+/.exec(t);
  if (urn) return urn[0];
  const code = /(?:^|\D)(\d{7,8})(?!\d)/.exec(t);
  if (code) return `urn:uic:stn:${code[1]}`;
  return urnsIn(t, trim)[0]?.urn || '';
}

// "8:05", "08.05", "08h05" → "08:05:00" with the station's offset when its
// zone is known, else without one.
function timeAt(text, station, atMs) {
  const m = /^(\d{1,2})[:.h](\d{2})/.exec(textOf(text));
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return '';
  const time = `${m[1].padStart(2, '0')}:${m[2]}:00`;
  const offset = offsetOfStopPlace(station, atMs);
  return offset ? time + offset : time;
}

const isOperator = u => /:(rics|carrier|operator)s?:/i.test(u);
const isCategory = u => /(sbc|product-?category)/i.test(u);

// The operator among the URNs of a product line: the one right after the word
// "operator", else one whose scheme names a company, else (#1777) the first
// after the word that is not a category: "operator Example Rail (urn:x_own:co:7)".
function operatorOf(text, urns) {
  const word = /operator\s*(?::\s*)?(?=urn:)/i.exec(text);
  const right = word && urns.find(u => u.at === word.index + word[0].length);
  if (right) return right.urn;
  const named = urns.find(u => isOperator(u.urn));
  if (named) return named.urn;
  const after = /\boperator\b/i.exec(text)?.index ?? Infinity;
  return urns.find(u => u.at > after && !isCategory(u.urn))?.urn || '';
}

// "EuroCity, urn:uic:sbc:EC; operator urn:uic:rics:1185" → name, category, operator.
function productOf(text) {
  const t = textOf(text);
  const urns = urnsIn(t);
  const operatorCode = operatorOf(t, urns);
  const others = urns.map(u => u.urn).filter(u => u !== operatorCode);
  const productCategoryRef = others.find(isCategory) || others[0] || '';
  // The name is what comes before the first URN, without the bracket opening it.
  const head = t.split(/[,;]/)[0];
  const name = head.split('urn:')[0].trim().replace(/[([]$/, '').trim();
  return { productCategoryName: name, productCategoryRef, operatorCode };
}

// ── Before #1777 ────────────────────────────────────────────────────────────
const asWritten = raw => raw;

function formerProductOf(text) {
  const t = textOf(text);
  const urns = urnsIn(t, asWritten).map(u => u.urn);
  const operatorAt = /operator\s*(?::\s*)?(urn:[^\s,;]+)/i.exec(t);
  const operatorCode = operatorAt ? operatorAt[1] : (urns.find(isOperator) || '');
  const others = urns.filter(u => u !== operatorCode);
  const head = t.split(/[,;]/)[0].trim();
  return {
    productCategoryName: head.startsWith('urn:') ? '' : head,
    productCategoryRef: others.find(isCategory) || others[0] || '',
    operatorCode,
  };
}

const READING = Object.freeze({ stationOf: text => stationOf(text), productOf });
const FORMER_READING = Object.freeze({ stationOf: text => stationOf(text, asWritten), productOf: formerProductOf });

module.exports = { textOf, stationOf, timeAt, productOf, READING, FORMER_READING };
