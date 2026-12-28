// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * page-source.js — a page as the browser runs it (#1423). The pages' scripts
 * live in public/js/<page>.js, loaded by a `<script src>` where the inline
 * block stood, so that the content security policy can refuse inline scripts.
 * The tests that lift a page's functions out of its text read the page
 * through `pageSource()`: each `<script src="/js/<page>.js">` of the page's
 * own file comes back as an inline block, at the same place. Called like
 * `fs.readFileSync(file, 'utf8')`; any other file is read as it is.
 *
 * A page's script may be in several files since #1728: `/js/<page>.js` and
 * `/js/<page>-<part>.js` (report-builder-coverage.js is the first). Each
 * comes back at the place of its own tag, so the page reads as its one
 * inline block did: the parts in the order the page loads them.
 */

const fs = require('node:fs');
const path = require('node:path');

const PUBLIC_DIR = path.resolve(__dirname, '../../public');
const MOVED = 'moved out of the page (#1423)';
const OWN_SCRIPT = /<script src="\/js\/([a-z0-9-]+)\.js"><\/script>/g;

function pageSource(file) {
  const full = path.resolve(file);
  const text = fs.readFileSync(full, 'utf8');
  if (!full.endsWith('.html') || path.dirname(full) !== PUBLIC_DIR) return text;
  const page = path.basename(full, '.html');
  return text.replace(OWN_SCRIPT, (tag, name) => {
    if (name !== page && !name.startsWith(`${page}-`)) return tag;
    const code = fs.readFileSync(path.join(PUBLIC_DIR, 'js', `${name}.js`), 'utf8');
    // Only a script that was the page's own inline code: account.js and the
    // like were files of their own before.
    return code.includes(MOVED) ? `<script>\n${code}</script>` : tag;
  });
}

/**
 * The files of a page's script, as `public/` names them and in the order the
 * page loads them: `js/<page>.js`, then each `js/<page>-<part>.js` (#1728).
 */
function pageScriptFiles(page) {
  const html = fs.readFileSync(path.join(PUBLIC_DIR, `${page}.html`), 'utf8');
  const files = [];
  for (const [, name] of html.matchAll(OWN_SCRIPT)) {
    if (name === page || name.startsWith(`${page}-`)) files.push(`js/${name}.js`);
  }
  if (files[0] !== `js/${page}.js`) throw new Error(`${page}.html does not load /js/${page}.js before the other files of its script`);
  return files;
}

/**
 * A page's script as one text (#1728): its files one after another, in the
 * order the page loads them, each as it is on the disk. A test that looks
 * for a function, a table or a line of the page's script reads it here,
 * whichever file a cut has put it in. Every top-level function of these
 * files starts and ends at column 0, so a function lifted from this text by
 * its first and last line is the function of one file.
 */
function pageScript(page) {
  return pageScriptFiles(page).map((rel) => fs.readFileSync(path.join(PUBLIC_DIR, rel), 'utf8')).join('');
}

module.exports = { pageSource, pageScript, pageScriptFiles, PUBLIC_DIR };
