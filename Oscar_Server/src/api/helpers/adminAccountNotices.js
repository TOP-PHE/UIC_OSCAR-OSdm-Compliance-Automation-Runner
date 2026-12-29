// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * adminAccountNotices.js: who is told by e-mail of what an administrator
 * changes among accounts (#1460, #1612, #1614), besides the audit line.
 *
 * The routes of routes/admin.js call four of these functions:
 *   - platformInvitedNotice(): an administrator or a certifier is invited;
 *   - namedTestManagerNotice(): a company that had no Test Manager has one;
 *   - tellOfRoleChange(): the one place a change of role is told from;
 *   - tellOfDeletion(): the one place a deletion is told from.
 * The others are what those two choose among: the owner of the account, the
 * other administrators and the one who acts (tellAdministrators() and
 * tellActing() of adminNotices.js), the whole company (tellCompany()) or its
 * Test Managers (tellTestManagers()). The two last answer how many they
 * told, so that no deletion goes untold (untoldDeletionNotice()).
 *
 * Never awaited and never thrown: the change is made whatever becomes of the
 * e-mail. A notice to a company does not name the administrator; a notice to
 * the administrators does.
 *
 * It was part of routes/admin.js until #1728 and moved as it was. A send
 * that fails is logged under the name it had there.
 */

const { get, all } = require('../../db/db');
const { normalizeRole } = require('../middleware/auth');
const { linkTo } = require('./shared');
const { sendAccountNotice } = require('../../utils/mailer');
const { tellAdministrators, tellActing, ROLE_WORDS, asHeading } = require('./adminNotices');
const AccessRequests = require('../../utils/accessRequests');
const log = require('../../utils/logger').child({ module: 'admin' });

// The two roles of a company's accounts; an administrator and a certifier
// belong to the platform.
const COMPANY_ROLES = new Set(['company_user', 'test_manager']);

// A company is told what an administrator changed among its Test Managers:
// every account of the company its owner uses (active, its password chosen),
// and `also`. Never awaited. Answers how many of the company were told: a
// company with no such account is told nothing, it has nobody to tell.
function tellCompany(req, companyId, noticeFor, also = []) {
  const company = get('SELECT name FROM companies WHERE id = ?', [companyId]);
  if (!company) return 0;
  const people = all(`SELECT email, role FROM users WHERE company_id = ? AND ${AccessRequests.IN_USE_SQL}`, [companyId])
    .filter(member => COMPANY_ROLES.has(normalizeRole(member.role)))
    .map(member => member.email);
  if (people.length === 0) return 0;
  for (const to of new Set([...people, ...also])) {
    sendAccountNotice({ to, ...noticeFor(company.name), url: linkTo(req, '/index.html') })
      .catch(err => log.warn({ err: err.message }, 'Test Manager notice not sent'));
  }
  return people.length;
}

function namedTestManagerNotice(req, user) {
  tellCompany(req, user.company_id, companyName => ({
    subject: `OSCAR — ${companyName} has a new Test Manager`,
    heading: `${companyName} has a new Test Manager`,
    lines: [`An OSCAR administrator named ${user.email} Test Manager of ${companyName}, which had none.`,
      'If you did not expect this, tell the OSCAR administrators at once.'],
  }));
}

function onlyTestManagerDeletedNotice(req, user) {
  return tellCompany(req, user.company_id, companyName => ({
    subject: `OSCAR — ${companyName} has no Test Manager`,
    heading: `${companyName} has no Test Manager`,
    lines: [`An OSCAR administrator deleted the account of ${user.email}, the only Test Manager of ${companyName}.`,
      'An administrator can now name one of the company\'s users Test Manager.',
      'If you did not expect this, tell the OSCAR administrators at once.'],
  }), [user.email]);
}

// The owner of a platform account is told when its role changes (#1460), in
// case they did not ask for it. Never awaited: the change is made.
function roleChangeNotice(req, user, nextRole) {
  const before = normalizeRole(user.role);
  if (!nextRole || nextRole === before || !ROLE_WORDS[nextRole] || !ROLE_WORDS[before]) return;
  sendAccountNotice({
    to: user.email,
    subject: 'OSCAR — the role of your account changed',
    heading: 'The role of your account changed',
    lines: [`An OSCAR administrator changed your account from ${ROLE_WORDS[before]} to ${ROLE_WORDS[nextRole]}, and every session of your account ended.`,
      'If you did not expect this, tell the OSCAR administrators at once.'],
    url: linkTo(req, '/index.html'),
  }).catch(err => log.warn({ err: err.message }, 'Role change notice not sent'));
}

// The other administrators are told what one of them does among the accounts
// of the platform (an administrator or a certifier invited, deleted, one
// made the other), and the administrator who acts is told at its own
// address: tellAdministrators() and tellActing(), helpers/adminNotices.js.
const TOLD_AS_ADMINISTRATOR = 'Every OSCAR administrator is told when an administrator or a certifier is invited, deleted, or made the other. If you did not expect this, ask the administrator named above.';
function platformInvitedNotice(req, invited) {
  const invitedAs = ROLE_WORDS[invited.role];
  tellAdministrators(req, invited.id, {
    subject: `OSCAR — ${invitedAs} was invited`,
    heading: asHeading(`${invitedAs} was invited`),
    lines: [`${req.user.email} invited ${invited.email} as ${invitedAs}.`, TOLD_AS_ADMINISTRATOR],
  });
  tellActing(req, `${invited.email} was invited as ${invitedAs}`);
}

function platformRoleNotice(req, user, before, after) {
  if (!ROLE_WORDS[before] || !ROLE_WORDS[after]) return;
  tellAdministrators(req, user.id, {
    subject: `OSCAR — ${ROLE_WORDS[before]} was made ${ROLE_WORDS[after]}`,
    heading: asHeading(`${ROLE_WORDS[before]} was made ${ROLE_WORDS[after]}`),
    lines: [`${req.user.email} changed the account of ${user.email} from ${ROLE_WORDS[before]} to ${ROLE_WORDS[after]}.`, TOLD_AS_ADMINISTRATOR],
  });
  tellActing(req, `the account of ${user.email} was changed from ${ROLE_WORDS[before]} to ${ROLE_WORDS[after]}`);
}

// An administrator's or a certifier's account deleted: its address, the
// other administrators, and the administrator who acts.
function platformDeletedNotice(req, user) {
  const was = ROLE_WORDS[normalizeRole(user.role)];
  sendAccountNotice({
    to: user.email,
    subject: 'OSCAR — your account was deleted',
    heading: 'Your account was deleted',
    lines: [`An OSCAR administrator deleted your account, ${user.email}: you were ${was} of OSCAR.`,
      'If you did not expect this, tell the OSCAR administrators at once.'],
    url: linkTo(req, '/index.html'),
  }).catch(err => log.warn({ err: err.message }, 'Deletion notice not sent'));
  tellAdministrators(req, user.id, {
    subject: `OSCAR — the account of ${was} was deleted`,
    heading: asHeading(`the account of ${was} was deleted`),
    lines: [`${req.user.email} deleted the account of ${user.email}, ${was}.`, TOLD_AS_ADMINISTRATOR],
  });
  tellActing(req, `the account of ${user.email}, ${was}, was deleted`);
}

// A company's active Test Managers are told what an administrator did to an
// account of their company: its role changed, the account deleted. Where
// the whole company is told (tellCompany()), that e-mail stands instead.
// Never awaited; the administrator is not named, as in tellCompany(). A
// company with no active Test Manager has nobody to tell, and so has the
// UIC for an administrator's or a certifier's account.
function tellTestManagers(req, companyId, noticeFor) {
  const company = get('SELECT name FROM companies WHERE id = ?', [companyId]);
  if (!company) return 0;
  const managers = AccessRequests.activeTestManagers(companyId);
  for (const manager of managers) {
    sendAccountNotice({ to: manager.email, ...noticeFor(company.name), url: linkTo(req, '/index.html') })
      .catch(err => log.warn({ err: err.message }, 'Test Manager notice not sent'));
  }
  return managers.length;
}

const COMPANY_ROLE_WORDS = { test_manager: 'a Test Manager', company_user: 'a tester' };

function companyRoleNotice(req, user, before, after) {
  tellTestManagers(req, user.company_id, companyName => ({
    subject: `OSCAR — an administrator changed a role in ${companyName}`,
    heading: `An administrator changed a role in ${companyName}`,
    lines: [`An OSCAR administrator changed the account of ${user.email}, of ${companyName}, from ${COMPANY_ROLE_WORDS[before]} to ${COMPANY_ROLE_WORDS[after]}, and every session of that account ended.`,
      'If you did not expect this, tell the OSCAR administrators at once.'],
  }));
}

function companyAccountDeletedNotice(req, user) {
  return tellTestManagers(req, user.company_id, companyName => ({
    subject: `OSCAR — an administrator deleted an account of ${companyName}`,
    heading: `An administrator deleted an account of ${companyName}`,
    lines: [`An OSCAR administrator deleted the account of ${user.email}, ${COMPANY_ROLE_WORDS[normalizeRole(user.role)]} of ${companyName}, with the runs that account had started.`,
      'If you did not expect this, tell the OSCAR administrators at once.'],
  }));
}

// An account deleted in a company that has nobody to tell (its only account,
// or no Test Manager and nobody else in use): the address deleted and the
// other administrators are told instead, so that no deletion goes untold.
function untoldDeletionNotice(req, user) {
  const companyName = get('SELECT name FROM companies WHERE id = ?', [user.company_id])?.name || 'its company';
  const was = COMPANY_ROLE_WORDS[normalizeRole(user.role)] || 'an account';
  sendAccountNotice({
    to: user.email,
    subject: `OSCAR — your account of ${companyName} was deleted`,
    heading: 'Your account was deleted',
    lines: [`An OSCAR administrator deleted your account, ${user.email}, ${was} of ${companyName}, with the runs it had started.`,
      'If you did not expect this, tell the OSCAR administrators at once.'],
    url: linkTo(req, '/index.html'),
  }).catch(err => log.warn({ err: err.message }, 'Deletion notice not sent'));
  tellAdministrators(req, user.id, {
    subject: `OSCAR — an account of ${companyName} was deleted`,
    heading: `An account of ${companyName} was deleted`,
    lines: [`${req.user.email} deleted the account of ${user.email}, ${was} of ${companyName}, which has nobody to be told of it.`,
      'Every OSCAR administrator is told when an account is deleted in a company that has nobody to tell. If you did not expect this, ask the administrator named above.'],
  });
}

// Who is told of an account deleted, besides the audit line. An
// administrator's or a certifier's: its address, the other administrators
// and the administrator who acts. A company's: the whole company and the
// address deleted where it was its only Test Manager, else its Test
// Managers; and where the company has nobody to tell, the address deleted
// and the other administrators.
function tellOfDeletion(req, user, onlyTestManager) {
  if (ROLE_WORDS[normalizeRole(user.role)]) return platformDeletedNotice(req, user);
  const told = onlyTestManager ? onlyTestManagerDeletedNotice(req, user) : companyAccountDeletedNotice(req, user);
  if (!told) untoldDeletionNotice(req, user);
}

// Who is told of a change of role, besides the audit line: the owner of an
// administrator's or a certifier's account and the other administrators; the
// company whose Test Manager is named where it had none; else the company's
// Test Managers.
function tellOfRoleChange(req, user, before, after) {
  if (after === before) return;
  roleChangeNotice(req, user, after);
  platformRoleNotice(req, user, before, after);
  if (after === 'test_manager') namedTestManagerNotice(req, user);
  else if (COMPANY_ROLES.has(after)) companyRoleNotice(req, user, before, after);
}

module.exports = { COMPANY_ROLES, platformInvitedNotice, namedTestManagerNotice, tellOfDeletion, tellOfRoleChange };
