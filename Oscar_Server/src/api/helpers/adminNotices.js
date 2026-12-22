// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * adminNotices.js: what OSCAR's administrators are told by e-mail of what one
 * of them does (#1612, #1614, #1657).
 *
 * One action, two readers:
 *   - the other administrators whose account is in use: who did what;
 *   - the administrator who acts, at its own address: what was done from its
 *     account, and what to do if it was not its owner.
 * Each notice says when the request came and from which address, the one the
 * audit line of the same action keeps (utils/requestOrigin.js).
 *
 * Never awaited and never thrown: the action is made whatever becomes of the
 * e-mail. A send that fails is logged here and counted by the mailer
 * (oscar_smtp_send_total{result="failure"}).
 *
 * A notice names an action by what it is about (an account, a company, the
 * name of a setting). It holds no secret and no setting's value: the callers
 * pass none, and admin-action-notices.test.js looks for them in what is sent.
 */

const { all } = require('../../db/db');
const { linkTo } = require('./shared');
const { normalizeRole } = require('../middleware/auth');
const { sendAccountNotice } = require('../../utils/mailer');
const { originOf } = require('../../utils/requestOrigin');
const { IN_USE_SQL } = require('../../utils/accessRequests');
const log = require('../../utils/logger').child({ module: 'admin-notices' });

const USERS_PAGE = '/admin.html?tab=users';
// Server Activity holds the audit log (Recent Login Events).
const ACTIVITY_PAGE = '/admin.html?tab=activity';

const ROLE_WORDS = { administrator: 'an administrator', certification_user: 'a certifier' };
const asHeading = (words) => `${words[0].toUpperCase()}${words.slice(1)}`;

const NOT_YOU = 'If it was not you, reset your password from the sign-in page, which ends every session of your account, and tell the other OSCAR administrators at once.';
const TOLD_OF_ACTIONS = 'Every OSCAR administrator is told when one of them does this. If you did not expect it, ask the administrator named above.';
const TOLD_IN_USE = 'Every OSCAR administrator is told when the account of an administrator or a certifier comes into use. If you did not expect it, look at the account in Manage Users.';

/** "2026-12-22 15:04 UTC". */
function whenText(now = new Date()) {
  return `${now.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

/** When the request came, and the address the server takes as its caller's. */
function whenAndFrom(req, now = new Date()) {
  const { ip } = originOf(req);
  return ip
    ? `When: ${whenText(now)}. From the address ${ip}.`
    : `When: ${whenText(now)}. The address it came from is not known.`;
}

// One e-mail. The call is made at once; whatever it throws or rejects with
// is a line of the log, never the caller's error.
function mail(notice, notSent) {
  new Promise((resolve) => { resolve(sendAccountNotice(notice)); })
    .catch(err => log.warn({ err: err?.message }, notSent));
}

/**
 * The other administrators: every administrator whose account is in use
 * (active, its password chosen) but the one who acts, and but the account
 * concerned, which has an e-mail of its own. The notice names who acted: its
 * readers are administrators, who read the same in the audit log. Answers how
 * many were told.
 */
function tellAdministrators(req, concernedId, notice, page = USERS_PAGE) {
  const acting = req.user?.id;
  const others = all(`SELECT id, email FROM users WHERE role = 'administrator' AND ${IN_USE_SQL}`)
    .filter(other => other.id !== acting && other.id !== concernedId);
  const lines = [...notice.lines, whenAndFrom(req)];
  for (const other of others) {
    mail({ to: other.email, subject: notice.subject, heading: notice.heading, lines, url: linkTo(req, page) }, 'Administrators notice not sent');
  }
  return others.length;
}

/**
 * The administrator who acts is told at its own address: the owner of the
 * account reads there what was done from it.
 */
function tellActing(req, done, page = USERS_PAGE) {
  mail({
    to: req.user.email,
    subject: 'OSCAR — a change made from your administrator account',
    heading: 'A change was made from your administrator account',
    lines: [`From your account, ${req.user.email}: ${done}.`, whenAndFrom(req), NOT_YOU],
    url: linkTo(req, page),
  }, 'Notice to the administrator who acts not sent');
}

/**
 * A sensitive administration action (#1657): the other administrators, and
 * the one who acts. `subject` and `done` are plain words ("the session secret
 * was replaced"); `concernedId` is the account the action is about, when it
 * is told by an e-mail of its own.
 */
function tellOfAction(req, { subject, done, concernedId = null, page = ACTIVITY_PAGE }) {
  tellAdministrators(req, concernedId, {
    subject: `OSCAR — ${subject}`,
    heading: asHeading(subject),
    lines: [`From the account of ${req.user.email}: ${done}.`, TOLD_OF_ACTIONS],
  }, page);
  tellActing(req, done, page);
}

/**
 * An invited administrator or certifier chose its password: the account is
 * in use from here. Every administrator but that account is told. Nobody is
 * signed in on that request: the address is the one the link was used from.
 */
function tellInvitationTakenUp(req, user) {
  const invitedAs = ROLE_WORDS[normalizeRole(user.role)];
  if (!invitedAs) return 0;
  const subject = `the account of ${invitedAs} is now in use`;
  return tellAdministrators(req, user.id, {
    subject: `OSCAR — ${subject}`,
    heading: asHeading(subject),
    lines: [`${user.email}, invited as ${invitedAs}, chose a password: the account is in use from now on.`, TOLD_IN_USE],
  });
}

const STAYS = 'Your address stays on the list.';
const ADDED = 'Your address was added to the list.';
const TAKEN_OFF = 'Your address was taken off the list.';

/**
 * The list of the addresses that receive the alerts changed: those it held
 * and those it holds are told, each what became of its own address. The
 * administrator is not named and no other address is given: a recipient of
 * alerts need not be an administrator. Answers how many were told.
 */
function tellAlertRecipients(req, before, after) {
  const key = (address) => String(address).toLowerCase();
  const was = new Map(before.map(address => [key(address), address]));
  const is = new Map(after.map(address => [key(address), address]));
  const same = was.size === is.size && [...was.keys()].every(address => is.has(address));
  if (same) return 0;
  const when = `When: ${whenText()}.`;
  const everyone = new Map([...was, ...is]);
  for (const [address, written] of everyone) {
    let became = TAKEN_OFF;
    if (is.has(address)) became = was.has(address) ? STAYS : ADDED;
    mail({
      to: written,
      subject: 'OSCAR — the list of alert recipients was changed',
      heading: 'The list of alert recipients was changed',
      lines: ['An OSCAR administrator changed, in Server Config, the list of the addresses that receive the alerts of this OSCAR server.',
        became, when,
        'If you did not expect this, tell the OSCAR administrators at once.'],
      url: linkTo(req, '/index.html'),
    }, 'Alert recipients notice not sent');
  }
  return everyone.size;
}

module.exports = {
  tellAdministrators, tellActing, tellOfAction, tellInvitationTakenUp, tellAlertRecipients,
  whenAndFrom, whenText, asHeading,
  ROLE_WORDS, NOT_YOU, TOLD_OF_ACTIONS, USERS_PAGE, ACTIVITY_PAGE,
};
