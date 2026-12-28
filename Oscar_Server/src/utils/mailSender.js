// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * mailSender.js — whether the mail library sends under the sender setting
 * (SMTP_FROM), said before a send is tried (#1762, 1.11.690, after #1759).
 *
 * Every e-mail of the server goes out under SMTP_FROM. Since nodemailer 11 a
 * send whose sender the library does not read as an address fails before any
 * connection (EENVELOPE, command API, "Invalid sender …"): a value that is
 * not Name <address> or the address alone stops every e-mail, and until now
 * only Send Test Email said so.
 *
 * This module holds no rule of its own on what an address is, so it cannot
 * drift from the library: it asks the installed nodemailer for its reading
 * of a From header, the one a send consults before it connects
 * (getRefusedAddresses() of the composed message). mail-sender.test.js holds
 * the answer to a real send, value by value.
 *
 * What it does not say: a value the library still sends under, whatever its
 * shape, gets no hint. "No e-mail is sent" is only said when it is true.
 */

const MailComposer = require('nodemailer/lib/mail-composer');

// The most of a refused value shown in a hint.
const SHOWN_MAX = 200;

// The last value asked and its answer: the setting changes with a restart
// (the environment) or not at all (a stored one), and Server Config is read
// at each load of the page.
let asked = null;
let answer = null;

/**
 * The library's own answer: the text it refuses as a sender, or null when
 * it sends under the value. A message the library cannot build is a message
 * it does not send, so a failure here is a refusal of the whole value.
 */
function askLibrary(from) {
  try {
    const refused = new MailComposer({ from }).compile().getRefusedAddresses().from;
    return refused ? String(refused) : null;
  } catch {
    return from;
  }
}

/**
 * What the mail library refuses in a sender setting, as its "Invalid sender"
 * error names it, or null when it sends under the value. An empty setting is
 * no value: the default is the sender.
 * `value`: the setting as mailer.js gives it to the library.
 */
function refusedSender(value) {
  if (typeof value !== 'string' || value.trim() === '') return null;
  if (value !== asked) {
    answer = askLibrary(value);
    asked = value;
  }
  return answer;
}

// One short line of what the library refuses, for a page to show as text.
// White space and the control characters: \s already holds tab to carriage
// return (U+0009 to U+000D), so the two ranges name the others.
function shown(text) {
  const line = text.replaceAll(/[\s\u0000-\u0008\u000e-\u001f\u007f]+/g, ' ').trim();
  return line.length > SHOWN_MAX ? `${line.slice(0, SHOWN_MAX)}…` : line;
}

// The ways to a refused sender met so far, said with the two forms: the
// library is the one that reads the value, this only tells where to look.
const NOT_IN_IT = 'no quotation marks around the whole value (they are kept as part of it), no @ in the name, nothing after the address';

/**
 * The hint of Server Config when the sender setting is refused, else null.
 * It names the two forms to write and what the library refuses: the page
 * shows the setting itself beside it.
 */
function senderHint(value) {
  const refused = refusedSender(value);
  if (refused === null) return null;
  return 'The mail library does not read the sender setting (SMTP_FROM) as a sender address: the server sends no e-mail until it is corrected, '
    + 'no invitation and no password reset. Write it as Name <address> (for example OSCAR Platform <noreply@yourdomain.com>) '
    + `or as the address alone: ${NOT_IN_IT}. What the library refuses: ${shown(refused)}`;
}

/**
 * What the server says once at its start when the sender setting is refused:
 * { level, text }, else null. The setting is named, never its value: Server
 * Config shows it.
 */
function startLine(value) {
  if (refusedSender(value) === null) return null;
  return {
    level: 'warn',
    text: 'Mail settings: the mail library does not read SMTP_FROM as a sender address: no e-mail is sent until it is corrected. '
      + `Write it as Name <address> or as the address alone: ${NOT_IN_IT}. Server Config shows the value as the server holds it.`,
  };
}

module.exports = { refusedSender, senderHint, startLine, SHOWN_MAX };
