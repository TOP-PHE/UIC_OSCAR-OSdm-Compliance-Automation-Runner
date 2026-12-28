// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * page-constant.js — a constant of Test Config's script, as the page makes
 * it (#1728). The lists a Test Framework may hold are read by the page from
 * public/js/framework-rules.js, so a table of the page is no longer text a
 * test can evaluate by itself:
 *
 *   const FW_… = fwListWithTexts(OscarFrameworkRules.…, { VALUE: 'text', … });
 *
 * `pageConstant(name)` runs the page's own statement with the real rules
 * file and the page's own fwListWithTexts(), and gives what the page holds.
 * `pageTableTexts(name)` gives the values the page wrote a text for, so that
 * a test can hold "a text for each value of the server's, and for no other".
 *
 * The statement runs from the line `const NAME = ` at column 0 to the first
 * line that ends with `;` (the rows of a table end with a comma). A cut in
 * the wrong place does not parse, and the test fails on it.
 */

const vm = require('node:vm');

const { pageScript } = require('./page-source');
const OscarFrameworkRules = require('../../public/js/framework-rules.js');

// The page's script whole: its files one after another, in the order the page loads them (#1728).
const pageLines = () => pageScript('scenarios').replaceAll('\r\n', '\n').split('\n');

function statementOf(lines, name) {
  const start = lines.findIndex((l) => l.startsWith(`const ${name} = `));
  if (start === -1) throw new Error(`scenarios.js: no top-level "const ${name} = " at column 0`);
  const end = lines.findIndex((l, i) => i >= start && l.endsWith(';'));
  if (end === -1) throw new Error(`scenarios.js: the statement of ${name} has no end`);
  return lines.slice(start, end + 1).join('\n');
}

function functionOf(lines, name) {
  const start = lines.findIndex((l) => l.startsWith(`function ${name}(`));
  if (start === -1) throw new Error(`scenarios.js: no top-level "function ${name}(" at column 0`);
  const end = lines.findIndex((l, i) => i > start && l === '}');
  if (end === -1) throw new Error(`scenarios.js: no closing brace at column 0 after function ${name}`);
  return lines.slice(start, end + 1).join('\n');
}

/** The value of the page's constant `name`; `context` gives the other page names its statement reads. */
function pageConstant(name, context = {}) {
  const lines = pageLines();
  const code = `${functionOf(lines, 'fwListWithTexts')}\n${statementOf(lines, name)}\n${name};`;
  return vm.runInNewContext(code, { OscarFrameworkRules, ...context }, { filename: `js/scenarios.js#${name}` });
}

/** The values the page wrote a text for in the table `name`, in the page's order. */
function pageTableTexts(name) {
  const code = `${statementOf(pageLines(), name)}\n${name};`;
  const fwListWithTexts = (_values, texts) => Object.keys(texts);
  return vm.runInNewContext(code, { OscarFrameworkRules, fwListWithTexts }, { filename: `js/scenarios.js#${name}` });
}

module.exports = { pageConstant, pageTableTexts, OscarFrameworkRules };
