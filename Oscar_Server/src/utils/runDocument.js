// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * runDocument.js — a file a run wrote is shown as a document, apart from
 * OSCAR's pages (#1466).
 *
 * A run's HTML report is written by the run's own processes, from what a
 * provider answered, and is opened by people of several companies (the
 * distributor, the operating company, certifiers). The `sandbox` directive
 * of the content security policy gives the document an origin of its own and
 * no script: whatever it holds, it reads no cookie, storage or page of
 * OSCAR, and sends no request in the reader's name.
 *
 * The directive is added to the policy the response already has.
 */
const fs = require('node:fs');
const path = require('node:path');
const { readReportFile } = require('./reportFile');
const { MAX_RESULT_BYTES } = require('./runResults');

// The one image a report loads from OSCAR (reportGenerator.js writes it in the
// title). A sandboxed document has an origin of its own, for which the
// policy's 'self' is no longer OSCAR: the image would not load. It is put in
// the document instead, as the policy's `data:` allows.
const ICON_SOURCE = 'src="/oscar-icon.svg"';
const ICON_FILE = path.join(__dirname, '..', '..', 'public', 'oscar-icon.svg');
let iconAttribute = null;

function inlineIcon() {
  if (iconAttribute === null) {
    try {
      iconAttribute = `src="data:image/svg+xml;base64,${fs.readFileSync(ICON_FILE).toString('base64')}"`;
    } catch {
      // No icon file: the report is served as it is, without its icon.
      iconAttribute = ICON_SOURCE;
    }
  }
  return iconAttribute;
}

/**
 * The HTML of a report as it is served in the sandbox: its icon inside it.
 * Takes and gives a Buffer; a document without that image is given back as
 * it is.
 */
function withInlineIcon(html) {
  const text = html.toString('utf8');
  if (!text.includes(ICON_SOURCE)) return html;
  return Buffer.from(text.split(ICON_SOURCE).join(inlineIcon()), 'utf8');
}

/**
 * The bytes of a file a run wrote, as it was (a report, Bruno's results),
 * for the routes that serve one (#1614). Read off the thread and a part at a
 * time, as every reader of a file of a run: such a file holds up to the
 * 100 MB of a run's file. One that holds more is not a run's: it is not
 * read, and the error's code is 'ETOOBIG'. A file stored compressed (#1743)
 * is inflated off the thread too, to that size at most. Rejects as the
 * read, the cipher's check or the check of the compressed bytes would.
 * @param {string} filePath a path the caller has checked
 * @returns {Promise<Buffer>}
 */
function readRunFile(filePath) {
  return readReportFile(filePath, { maxBytes: MAX_RESULT_BYTES });
}

function asRunDocument(res) {
  const policy = res.getHeader('Content-Security-Policy');
  const text = Array.isArray(policy) ? policy.join('; ') : String(policy || '');
  if (/(^|;)\s*sandbox(\s|;|$)/i.test(text)) return;
  res.setHeader('Content-Security-Policy', text ? `${text}; sandbox` : 'sandbox');
}

module.exports = { asRunDocument, withInlineIcon, readRunFile, ICON_SOURCE };
