// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * script-reason-reference.js — scriptReason() of the collection's
 * answerThreats.js as it was until OTST_V2.0.295: the ">" of a tag looked for
 * from its "<" to the end of the text.
 *
 * Kept as the reference the function of today is held to, answer for answer,
 * on drawn texts (bruno-answer-threats.test.js). Never used by a run.
 */

const MAX_TAG = 1000;
const ELEMENTS = [['<script', 'a script element'], ['<iframe', 'an iframe element'], ['<object', 'an object element'], ['<embed', 'an embed element']];
const SCHEMES = ['javascript:', 'vbscript:'];
const isLetter = (c) => c >= 'a' && c <= 'z';
const isSpace = (c) => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f';

function tagHasHandler(tag) {
  let from = 0;
  for (;;) {
    const at = tag.indexOf('on', from);
    if (at < 0) return false;
    from = at + 2;
    const before = tag[at - 1];
    if (!(isSpace(before) || before === '"' || before === '\'' || before === '/')) continue;
    let i = at + 2;
    if (!isLetter(tag[i])) continue;
    while (i < tag.length && isLetter(tag[i])) i++;
    while (i < tag.length && isSpace(tag[i])) i++;
    if (tag[i] === '=') return true;
  }
}

function referenceScriptReason(text) {
  const lower = String(text).toLowerCase();
  for (const [element, reason] of ELEMENTS) if (lower.includes(element)) return reason;
  for (const scheme of SCHEMES) if (lower.includes(scheme)) return `a ${scheme} address`;
  let at = lower.indexOf('<');
  while (at >= 0) {
    const next = lower.indexOf('<', at + 1);
    if (isLetter(lower[at + 1])) {
      const close = lower.indexOf('>', at + 1);
      let end = Math.min(at + MAX_TAG, lower.length);
      if (close >= 0) end = Math.min(end, close);
      if (next >= 0) end = Math.min(end, next);
      if (tagHasHandler(lower.slice(at, end))) return 'an event handler attribute in a tag';
    }
    at = next;
  }
  return '';
}

module.exports = { referenceScriptReason };
