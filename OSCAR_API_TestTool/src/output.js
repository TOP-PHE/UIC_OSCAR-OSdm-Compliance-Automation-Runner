// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * output.js — what the tool prints is plain text.
 *
 * The results of a test request name checks and their messages, and a message
 * can hold text that came from the provider under test. This tool is made to
 * run in a CI pipeline, and a CI system reads what a step prints: several take
 * lines of a given form as commands ("##vso[…]" and "##[…]" in Azure
 * Pipelines, "::name::" at the start of a line in GitHub Actions,
 * "##teamcity[…]" in TeamCity), and a terminal takes control sequences.
 *
 * So every line the tool prints goes through printable():
 *   - a control character (also a line break inside a value, and the Unicode
 *     line separators) becomes a space: one line stays one line;
 *   - "##" is written "# #", wherever it stands;
 *   - "::" at the start of a line is written ": :".
 *
 * The JUnit and JSON files the tool writes are data read by a parser, and are
 * not changed.
 */

const isControl = (code) => code < 0x20 || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029;

/** One line as it is printed. */
function printable(text) {
  let line = '';
  for (const ch of String(text)) line += isControl(ch.codePointAt(0)) ? ' ' : ch;
  // Each "#" that another follows gets a space after it.
  line = line.replace(/#(?=#)/g, '# ');
  const start = line.length - line.trimStart().length;
  return line.startsWith('::', start) ? `${line.slice(0, start)}: :${line.slice(start + 2)}` : line;
}

module.exports = { printable };
