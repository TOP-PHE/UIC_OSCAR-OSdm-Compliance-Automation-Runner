// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * auditTrailNotices.js — what the administrators are told by e-mail about
 * the audit trail (#1669, utils/auditTrail.js): that it starts, that a check
 * found it broken, that a command on the server started it again.
 *
 * No request is behind these: the server tells them by itself, to every
 * administrator whose account is in use. Never awaited and never thrown. A
 * notice says where the trail does not hold (a place, a line's number and
 * time) and never what a line says.
 */

const { all } = require('../../db/db');
const { linkTo } = require('./shared');
const { sendAccountNotice } = require('../../utils/mailer');
const { IN_USE_SQL } = require('../../utils/accessRequests');
const { whenText, ACTIVITY_PAGE } = require('./adminNotices');
const log = require('../../utils/logger').child({ module: 'audit-trail-notices' });

const GUIDE = 'What to do is in the Server Admin Guide, section "The audit trail is tied and checked".';

// One e-mail. Whatever the mailer throws or rejects with is a rejection here,
// so that one e-mail that fails stops neither the others nor the caller.
async function send(notice) {
  await sendAccountNotice(notice);
}

/** One e-mail to every administrator whose account is in use. Answers how many. */
function tellEveryAdministrator({ subject, heading, lines }) {
  const administrators = all(`SELECT email FROM users WHERE role = 'administrator' AND ${IN_USE_SQL}`);
  const url = linkTo(null, ACTIVITY_PAGE);
  const told = [...lines, `When: ${whenText()}.`];
  for (const administrator of administrators) {
    send({ to: administrator.email, subject, heading, lines: told, url })
      .catch(err => log.warn({ err: err?.message }, 'Audit trail notice not sent'));
  }
  return administrators.length;
}

const linesWord = (n) => (Number(n) === 1 ? '1 line' : `${Number(n)} lines`);

/** The trail starts on this server: `found` is what the server's start found. */
function trailStartedNotice(found) {
  const before = Number(found.linesBefore) > 0
    ? `The ${linesWord(found.linesBefore)} written before are not covered: they stay in the audit log as they are.`
    : 'No line was written before it.';
  return {
    subject: 'OSCAR — the audit trail of this server starts',
    heading: 'The audit trail of this server starts',
    lines: [
      'From now on, each line of the audit log is tied to the one before it, and OSCAR checks at each start, once a day and when an administrator asks that no line was removed, changed or added outside OSCAR.',
      before,
      'This e-mail is expected once, at the first start of a version that ties the audit log. If it comes again later and no administrator started the trail again, the record of the trail was taken out of the database: look into it at once.',
      GUIDE,
    ],
  };
}

function whereText(first) {
  const parts = [];
  if (first.seq !== null && first.seq !== undefined) parts.push(`place ${first.seq} of the trail`);
  if (first.line !== null && first.line !== undefined) parts.push(`line ${first.line} of the audit log`);
  if (first.at) parts.push(`written ${first.at} UTC`);
  return parts.length ? ` (${parts.join(', ')})` : '';
}

/** A check found the trail broken: `report` is the check's. */
function trailBrokenNotice(report) {
  const places = Number(report.breaks) === 1 ? '1 place' : `${Number(report.breaks)} places`;
  return {
    subject: 'OSCAR — the audit trail does not hold',
    heading: 'The audit trail does not hold',
    lines: [
      `A check of the audit trail found ${places} where it does not hold. The first: ${report.first.text}${whereText(report.first)}.`,
      'The audit log was changed outside OSCAR, or a copy of the database from an earlier time was put back. OSCAR mends nothing: the trail stays reported as broken until it is started again by a command on the server.',
      GUIDE,
    ],
  };
}

/** A command on the server started the trail again. */
function trailStartedAgainNotice(report) {
  const when = report.since ? `, on ${report.since} UTC` : '';
  return {
    subject: 'OSCAR — the audit trail was started again',
    heading: 'The audit trail was started again',
    lines: [
      `A command on the server started the audit trail again${when}. The lines written before are no longer covered by the checks; the line "audit_trail_restarted" of the audit log gives the reason that was typed.`,
      'If no administrator did this, look into it at once: it takes access to the server itself.',
      GUIDE,
    ],
  };
}

const tellTrailStarted = (found) => tellEveryAdministrator(trailStartedNotice(found));
const tellTrailBroken = (report) => tellEveryAdministrator(trailBrokenNotice(report));
const tellTrailStartedAgain = (report) => tellEveryAdministrator(trailStartedAgainNotice(report));

module.exports = {
  tellTrailStarted, tellTrailBroken, tellTrailStartedAgain,
  trailStartedNotice, trailBrokenNotice, trailStartedAgainNotice, tellEveryAdministrator,
};
