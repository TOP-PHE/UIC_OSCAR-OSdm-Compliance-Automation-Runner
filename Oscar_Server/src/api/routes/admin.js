// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * admin.js — Administrator routes
 *
 * GET    /v1/admin/users                 — list users across platform
 * POST   /v1/admin/users                 — create user
 * PATCH  /v1/admin/users/:id             — update role/company/email
 * POST   /v1/admin/users/:id/approve     — activate a self-registered pending user (#449)
 * POST   /v1/admin/users/:id/reset-password — reset password
 * DELETE /v1/admin/users/:id             — delete user
 * GET    /v1/admin/activity              — server activity metrics
 * GET    /v1/admin/ai-access-requests    — Test Managers' requests for the AI analysis (#801)
 * POST   /v1/admin/ai-access-requests/:id/approve|refuse|revoke
 * GET    /v1/admin/backup-status         — disaster-recovery status, read only (#572)
 * GET    /v1/admin/host-check            — the last daily check of a Docker host, read only (#1670)
 * GET    /v1/admin/deployment            — where the server runs: kubernetes or docker (#1187)
 */

const express = require('express');
const rateLimit = require('express-rate-limit');
const { randomUUID: uuidv4 } = require('node:crypto');
const { get, all, run, transaction, getConfig } = require('../../db/db');
const { requireAuth, requireRole, normalizeRole, END_SESSIONS_SQL } = require('../middleware/auth');
const { ALLOWED_ROLES, PLATFORM_SLUG, resolveRole, ensurePlatformCompany, auditLog, linkTo } = require('../helpers/shared');
const { membershipChanged } = require('../helpers/provider-access');
const { validate, v } = require('../middleware/validate');
const { requireRecentCode, requireRecentCodeWhen } = require('../middleware/recentCode');
const { sendTestEmail, sendAiAccessNotice, sendAccountNotice, isSmtpConfigured } = require('../../utils/mailer');
const { tellAdministrators, tellActing, tellOfAction, tellAlertRecipients, ROLE_WORDS, asHeading, USERS_PAGE } = require('../helpers/adminNotices');
const { isDeveloperMode } = require('../../utils/serverMode');
const Mfa = require('../helpers/mfa');
const AiAccess = require('../../utils/aiAccess');
const { readBackupStatus } = require('../../utils/backupStatus');
const { readHostCheck } = require('../../utils/hostCheck');
const { purgeCompany } = require('../../utils/companyPurge');
const { deleteUserAccount } = require('../../utils/userDeletion');
const { planMove, applyMoves } = require('../../utils/datafileRename');
const { liveDatafilePath } = require('../../utils/datafileWrite');
const { withDatafileLock } = require('../../utils/datafileLock');
const path = require('node:path');
const AccessRequests = require('../../utils/accessRequests');
const { keptToken } = require('../../utils/linkTokens');
const sessionSecret = require('../../utils/sessionSecret');
const alertmanagerConfig = require('../../utils/alertmanagerConfig');
const mailSettings = require('../../utils/mailSettings');
const mailSender = require('../../utils/mailSender');
const bootstrapToken = require('../../utils/bootstrapToken');
const { allowPrivate } = require('../../utils/urlPolicy');
const { deploymentKind } = require('../../utils/deployment');
const { serverFacts } = require('../../utils/serverFacts');
const runDetailRetention = require('../../worker/runDetailRetention');
const { isPlainAddress, NOT_PLAIN } = require('../../utils/emailAddress');
const log = require('../../utils/logger').child({ module: 'admin' });

const router = express.Router();

router.use(requireAuth, requireRole('administrator'));

// ── Rate limiting on destructive admin endpoints ─────────────────────────────
// requireRole already gates these to authenticated administrators, so the
// brute-force angle (the usual rate-limit target) doesn't really apply.
// This is defence-in-depth: if an admin session token leaks, the attacker
// can't issue a high-velocity stream of user-deletions, password-resets, or
// role changes before the leak is noticed and the token is revoked. The
// limit is generous (60 mutating actions per 5 min per IP) so legitimate
// bulk-administration via the UI never trips it.
const adminMutationLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,  // 5-minute window
  max: 60,                   // 60 mutating requests per window per IP
  standardHeaders: true,
  legacyHeaders: false,
  message: { status: 429, title: 'Too Many Requests',
             detail: 'Too many admin write requests in a short window. Slow down or wait a few minutes.' }
});
// Apply only to mutating verbs — read-only GET endpoints (list users,
// activity metrics) stay unthrottled so dashboards refresh smoothly.
router.use((req, res, next) => {
  if (req.method === 'POST' || req.method === 'PATCH' || req.method === 'PUT' || req.method === 'DELETE') {
    return adminMutationLimiter(req, res, next);
  }
  next();
});

// ── Accounts: list, invite, change, delete ───────────────────────────────────

// A Company API account (#1342) is its company's Test Managers' to manage:
// the administrator lists it with the users and changes nothing of it (no
// role, e-mail, company, password, link, approval or deletion here). A
// company's deletion still removes it with the rest.
router.use('/users/:id', (req, res, next) => {
  if (req.method === 'GET') return next();
  const target = get('SELECT role FROM users WHERE id = ?', [String(req.params.id)]);
  if (target?.role !== 'api_client') return next();
  return res.status(409).json({ status: 409, title: 'Conflict',
    detail: "A Company API account is managed by its company's Test Managers, on their API Accounts page." });
});

function sanitizeUserRow(row) {
  return {
    id: row.id,
    email: row.email,
    role: normalizeRole(row.role),
    status: row.status || 'active',
    company_id: row.company_id,
    company_name: row.company_name,
    company_slug: row.company_slug,
    created_at: row.created_at,
    mfa_enabled: Boolean(row.mfa_enabled_at),
  };
}

router.get('/users', (req, res) => {
  const q = (req.query.q || '').toString().trim().toLowerCase();

  let rows;
  if (q) {
    rows = all(
      `SELECT u.id, u.email, u.role, u.status, u.company_id, u.created_at, u.mfa_enabled_at,
              c.name AS company_name, c.slug AS company_slug
       FROM users u
       JOIN companies c ON c.id = u.company_id
       WHERE lower(u.email) LIKE ? OR lower(c.name) LIKE ? OR lower(c.slug) LIKE ?
       ORDER BY u.created_at DESC`,
      [`%${q}%`, `%${q}%`, `%${q}%`]
    );
  } else {
    rows = all(
      `SELECT u.id, u.email, u.role, u.status, u.company_id, u.created_at, u.mfa_enabled_at,
              c.name AS company_name, c.slug AS company_slug
       FROM users u
       JOIN companies c ON c.id = u.company_id
       ORDER BY u.created_at DESC`
    );
  }

  return res.json({ users: rows.map(sanitizeUserRow) });
});

// Decision 3: an administrator never chooses a password. A platform account
// (administrator, certifier: the UIC's) is invited; it receives the link to
// choose its own. A company account goes to the company's Test Manager as an
// access request, except the first Test Manager of a new company.
router.post('/users', requireRecentCode,
  validate([
    v.body('email').isString().withMessage('email is required')
      .isEmail().withMessage('email must be a valid address')
      .custom(isPlainAddress).withMessage(NOT_PLAIN)
      .isLength({ max: 254 }),
    v.body('role').isString().withMessage('role is required')
      .isIn([...ALLOWED_ROLES, 'admin', 'member']).withMessage('role must be a recognised value'),
    v.body('company_id').optional({ values: 'falsy' }).isString()
      .matches(/^[0-9a-fA-F-]{36}$/).withMessage('company_id must be a UUID'),
  ]),
  async (req, res) => {
  const { email, role, company_id } = req.body || {};
  if ('password' in (req.body || {})) {
    return res.status(400).json({ status: 400, title: 'Bad Request', detail: 'No password is set here: the person receives a link to choose their own.' });
  }
  const resolvedRole = resolveRole(role);
  if (!resolvedRole) {
    return res.status(400).json({ status: 400, title: 'Bad Request', detail: 'role could not be resolved to a known value.' });
  }
  const lowerEmail = email.toLowerCase();
  // An invitation never taken up does not hold its address.
  AccessRequests.dropLapsedInvitation(lowerEmail, req.user, req);
  if (get('SELECT id FROM users WHERE email = ?', [lowerEmail])) {
    return res.status(409).json({ status: 409, title: 'Conflict', detail: 'Email already registered.' });
  }
  const needsCompany = resolvedRole === 'company_user' || resolvedRole === 'test_manager';
  if (!needsCompany) {
    const platform = ensurePlatformCompany();
    const done = await AccessRequests.invite({ email: lowerEmail, companyId: platform.id, role: resolvedRole });
    auditLog(req.user.id, platform.id, req.user.email, `user_invited:${lowerEmail}:${resolvedRole}`, req);
    AccessRequests.noticeActivated(done.user, 'the UIC', done.activationUrl);
    platformInvitedNotice(req, done.user);
    return res.status(201).json({ invited: true, user: sanitizeUserRow(userRowOf(done.user.id)) });
  }
  if (!company_id) {
    return res.status(400).json({ status: 400, title: 'Bad Request', detail: `company_id is required for ${resolvedRole}.` });
  }
  const company = get('SELECT id, name, slug FROM companies WHERE id = ? AND parent_id IS NULL', [company_id]);
  if (!company || company.slug === PLATFORM_SLUG) {
    return res.status(404).json({ status: 404, title: 'Not Found', detail: 'Target company not found.' });
  }
  const managers = AccessRequests.activeTestManagers(company.id);
  if (managers.length > 0) {
    const placed = AccessRequests.placeInCompany(lowerEmail, company);
    auditLog(req.user.id, company.id, req.user.email, `access_request_assigned:${lowerEmail}`, req);
    AccessRequests.noticeAssigned(placed, company, managers);
    return res.status(202).json({ placed: true, detail: `${company.name}'s Test Managers confirm who joins it: they have been told.` });
  }
  if (AccessRequests.awaitsTestManager(company.id)) {
    return res.status(409).json({ status: 409, title: 'Conflict', detail: AccessRequests.awaitedDetail(company.name) });
  }
  if (resolvedRole !== 'test_manager' || !AccessRequests.isNewCompany(company.id)) {
    return res.status(409).json({ status: 409, title: 'Conflict',
      detail: `${company.name} has no active Test Manager. Only a new company (no user, no test data, no endpoint, no link with another company) gets its first Test Manager from you; otherwise name one of its users Test Manager.` });
  }
  const done = await AccessRequests.invite({ email: lowerEmail, companyId: company.id, role: 'test_manager' });
  auditLog(req.user.id, company.id, req.user.email, `access_first_test_manager:${lowerEmail}`, req);
  AccessRequests.noticeActivated(done.user, company.name, done.activationUrl);
  return res.status(201).json({ invited: true, user: sanitizeUserRow(userRowOf(done.user.id)) });
});

function userRowOf(userId) {
  return get(
    `SELECT u.id, u.email, u.role, u.status, u.company_id, u.created_at, u.mfa_enabled_at,
            c.name AS company_name, c.slug AS company_slug
     FROM users u
     JOIN companies c ON c.id = u.company_id
     WHERE u.id = ?`,
    [userId]
  );
}

const COMPANY_ROLES = new Set(['company_user', 'test_manager']);

// What an administrator may not change on an account. Returns the refusal,
// or null.
//  - Its e-mail, whatever its role (#1460): it is the way in to its password.
//    A wrong address is corrected by deleting the account and inviting the
//    person again.
//  - On a company account (decision 3): a move to another company (an
//    invitation goes through that company's Test Manager), a promotion to
//    Test Manager where the company has one, and a role of the platform
//    (#1460): as a certifier or an administrator it would no longer be its
//    owner's alone, nor its company's.
//  - The role of a company's only Test Manager: the company's Test Managers
//    name its Test Managers, so they name another one first.
//  - The company of an administrator or a certifier: it belongs to the UIC.
function companyAccountRefusal(user, { email, role, companyId }) {
  const nowCompanyRole = COMPANY_ROLES.has(normalizeRole(user.role));
  const nextRole = role || normalizeRole(user.role);
  const intoCompany = COMPANY_ROLES.has(nextRole);
  if (email && email.toLowerCase() !== user.email) {
    return 'An account\'s e-mail is its owner\'s: it cannot be changed here. Delete the account and invite the person at the new address.';
  }
  if (nowCompanyRole && !intoCompany) {
    return 'A company account stays in its company: delete it, then invite the person as a certifier or an administrator.';
  }
  if (!intoCompany) return platformAccountRefusal(user, companyId);
  if (nextRole !== 'test_manager' && isOnlyTestManager(user)) return ONLY_TEST_MANAGER;
  const target = companyId || user.company_id;
  if (target !== user.company_id || !nowCompanyRole) {
    return 'Someone joins a company through its Test Manager: invite them to that company instead.';
  }
  if (nextRole === 'test_manager' && normalizeRole(user.role) !== 'test_manager'
      && AccessRequests.activeTestManagers(target).length > 0) {
    return 'This company has a Test Manager: they name its Test Managers.';
  }
  return null;
}

// An administrator or a certifier belongs to the UIC (migration 50).
function platformAccountRefusal(user, companyId) {
  return companyId && companyId !== user.company_id
    ? 'An administrator or a certifier belongs to the UIC: it is placed in no company.'
    : null;
}

const ONLY_TEST_MANAGER = 'This is the company\'s only Test Manager: they name another Test Manager first. Where the person has left, delete the account, then name one of the company\'s users Test Manager.';

// True for the one Test Manager a company has, as activeTestManagers()
// counts them: active, with a password its owner chose. An account invited
// and not taken up yet leaves the one who is there the only one.
function isOnlyTestManager(user) {
  if (normalizeRole(user.role) !== 'test_manager' || user.status !== 'active') return false;
  return AccessRequests.activeTestManagers(user.company_id).every(manager => manager.id === user.id);
}

// What an administrator does not do on its own account: another
// administrator does it (a second factor: the command on the server for the
// last one). Its own deletion is refused in the route.
const OWN_ROLE = 'Your own role is not yours to change: another administrator changes it.';
const OWN_FACTOR = 'Your own second factor is not yours to reset here: another administrator resets it, or the command on the server for the last administrator.';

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

router.patch('/users/:id', requireRecentCode,
  validate([
    v.param('id').matches(/^[0-9a-fA-F-]{36}$/).withMessage('id must be a UUID'),
    v.body('email').optional().isString().isEmail().withMessage('email must be a valid address').isLength({ max: 254 }),
    v.body('role').optional().isString()
      .isIn([...ALLOWED_ROLES, 'admin', 'member']).withMessage('role must be a recognised value'),
    v.body('company_id').optional({ values: 'falsy' }).isString()
      .matches(/^[0-9a-fA-F-]{36}$/).withMessage('company_id must be a UUID'),
  ]),
  (req, res) => {
  const userId = req.params.id;
  const { email, role, company_id } = req.body || {};

  const user = get('SELECT * FROM users WHERE id = ?', [userId]);
  if (!user) return res.status(404).json({ status: 404, title: 'Not Found', detail: 'User not found.' });
  const before = normalizeRole(user.role);
  const after = (role && resolveRole(role)) || before;
  if (req.user.id === userId && after !== before) {
    return res.status(409).json({ status: 409, title: 'Conflict', detail: OWN_ROLE });
  }
  const refusal = companyAccountRefusal(user, { email, role: role ? resolveRole(role) : null, companyId: company_id || null });
  if (refusal) return res.status(409).json({ status: 409, title: 'Conflict', detail: refusal });

  const updates = [];
  const values = [];

  if (email) {
    const lowerEmail = email.toLowerCase();
    // #1497: an address that changes is written in plain characters; the
    // account's own address, sent back as it is, passes whatever it holds.
    if (lowerEmail !== String(user.email).toLowerCase() && !isPlainAddress(lowerEmail)) {
      return res.status(400).json({ status: 400, title: 'Bad Request', detail: NOT_PLAIN });
    }
    const existing = get('SELECT id FROM users WHERE email = ? AND id != ?', [lowerEmail, userId]);
    if (existing) {
      return res.status(409).json({ status: 409, title: 'Conflict', detail: 'Email already in use by another user.' });
    }
    updates.push('email = ?');
    values.push(lowerEmail);
  }

  if (role) {
    const resolvedRole = resolveRole(role);
    if (!resolvedRole) {
      return res.status(400).json({ status: 400, title: 'Bad Request', detail: 'Invalid role value.' });
    }

    updates.push('role = ?');
    values.push(resolvedRole);

    if (resolvedRole === 'company_user' || resolvedRole === 'test_manager') {
      // Company-bound roles. Change the company only when a valid company_id is
      // provided; otherwise KEEP the user's current company. Changing the role
      // alone (e.g. Tester → Test Manager) must NOT move the user off their
      // company (issue #128 — previously test_manager fell into the platform
      // catch-all below). A company-bound role may not sit on the platform
      // company, so require company_id if the user is currently on it.
      if (company_id) {
        const targetCompany = get('SELECT id FROM companies WHERE id = ? AND parent_id IS NULL', [company_id]);
        if (!targetCompany) {
          return res.status(404).json({ status: 404, title: 'Not Found', detail: 'Target company not found.' });
        }
        updates.push('company_id = ?');
        values.push(company_id);
      } else {
        const platformCompany = ensurePlatformCompany();
        if (user.company_id === platformCompany.id) {
          return res.status(400).json({ status: 400, title: 'Bad Request', detail: `company_id is required for ${resolvedRole} (the user is currently on the platform company).` });
        }
        // Already on a real company and no company_id provided → keep it
        // (no company_id update is pushed).
      }
    } else {
      // Administrators and certifiers belong to the UIC (the platform company).
      const platformCompany = ensurePlatformCompany();
      updates.push('company_id = ?');
      values.push(platformCompany.id);
    }
  } else if (company_id) {
    const targetCompany = get('SELECT id FROM companies WHERE id = ? AND parent_id IS NULL', [company_id]);
    if (!targetCompany) {
      return res.status(404).json({ status: 404, title: 'Not Found', detail: 'Target company not found.' });
    }
    updates.push('company_id = ?');
    values.push(company_id);
  }

  if (updates.length === 0) {
    return res.status(400).json({ status: 400, title: 'Bad Request', detail: 'No update fields provided.' });
  }

  if (updates.some(u => u.startsWith('role') || u.startsWith('company_id'))) updates.push(END_SESSIONS_SQL);
  values.push(userId);
  // #540: grants and credentials follow a change of company or role.
  transaction(() => {
    run(`UPDATE users SET ${updates.join(', ')} WHERE id = ?`, values);
    membershipChanged(userId, user);
  });
  // The line says what changed: the account by its address, and both roles.
  auditLog(req.user.id, null, req.user.email,
    after === before ? `user_updated:${userId}` : `user_role_changed:${user.email}:${before}:${after}`, req);
  tellOfRoleChange(req, user, before, after);

  const updated = get(
    `SELECT u.id, u.email, u.role, u.status, u.company_id, u.created_at, u.mfa_enabled_at,
            c.name AS company_name, c.slug AS company_slug
     FROM users u
     JOIN companies c ON c.id = u.company_id
     WHERE u.id = ?`,
    [userId]
  );

  return res.json({ user: sanitizeUserRow(updated) });
});

router.post('/users/:id/approve', requireRecentCode, (req, res) => {
  const userId = req.params.id;

  const target = get('SELECT id, email, role, status, company_id FROM users WHERE id = ?', [userId]);
  if (!target) return res.status(404).json({ status: 404, title: 'Not Found', detail: 'User not found.' });
  if (target.status !== 'pending') {
    return res.status(400).json({ status: 400, title: 'Bad Request', detail: 'User is not awaiting approval.' });
  }
  // Decision 3: a company's Test Manager confirms who joins it. The
  // administrator approves alone only where the company has none.
  if (AccessRequests.activeTestManagers(target.company_id).length > 0) {
    return res.status(409).json({ status: 409, title: 'Conflict', detail: 'This company has a Test Manager: they approve who joins it.' });
  }

  run('UPDATE users SET status = ? WHERE id = ?', ['active', userId]);
  // The line says the role approved; a company that gets its Test Manager
  // this way is told, as when one of its users is named.
  const approvedRole = normalizeRole(target.role);
  auditLog(req.user.id, null, req.user.email, `user_approved:${target.email}:${approvedRole}`, req);
  if (approvedRole === 'test_manager') namedTestManagerNotice(req, target);
  // #1657: an administrator's or a certifier's account that comes into use this way.
  if (ROLE_WORDS[approvedRole]) {
    tellOfAction(req, {
      subject: `the account of ${ROLE_WORDS[approvedRole]} was approved`,
      done: `the account of ${target.email}, ${ROLE_WORDS[approvedRole]}, was approved`,
      concernedId: target.id,
      page: USERS_PAGE,
    });
  }

  const updated = get(
    `SELECT u.id, u.email, u.role, u.status, u.company_id, u.created_at, u.mfa_enabled_at,
            c.name AS company_name, c.slug AS company_slug
     FROM users u
     JOIN companies c ON c.id = u.company_id
     WHERE u.id = ?`,
    [userId]
  );

  return res.json({ user: sanitizeUserRow(updated) });
});

// An administrator never chooses the password of an account, whatever its
// role (#1460; a company account's since 1.11.466): the owner gets a link by
// e-mail (send-reset) and chooses it. The route stays, to say so.
router.post('/users/:id/reset-password', (req, res) => {
  const user = get('SELECT id FROM users WHERE id = ?', [String(req.params.id)]);
  if (!user) return res.status(404).json({ status: 404, title: 'Not Found', detail: 'User not found.' });
  return accountPasswordRefusal(res);
});

// ── POST /v1/admin/users/:id/generate-reset-link (issue #15 workaround) ──────
// Generates a self-service password-reset URL and returns it directly to the
// admin instead of emailing it to the user. Used when SMTP is misconfigured
// (issue #14) but a user still needs to reset their password — admin pastes
// the URL into Slack / Teams / in-person, user clicks it, sets new password.
//
// Same token table (password_reset_tokens), same 24h expiry, same single-
// use semantics as /v1/auth/password-reset/request — we just bypass the
// email send. Audit-logged so the trail of who-issued-what is recoverable.
// A company account's password is its owner's: the administrator sends the
// owner a link (send-reset) and never sets it or receives a link for it.
function companyPasswordRefusal(res) {
  return res.status(403).json({ status: 403, title: 'Forbidden',
    detail: 'A company account\'s password is its owner\'s: send them a reset e-mail instead.' });
}
// The same for any account (#1460).
function accountPasswordRefusal(res) {
  return res.status(403).json({ status: 403, title: 'Forbidden',
    detail: 'An account\'s password is its owner\'s: send them a reset e-mail instead.' });
}

router.post('/users/:id/send-reset', (req, res) => {
  const user = get('SELECT id, email FROM users WHERE id = ?', [req.params.id]);
  if (!user) return res.status(404).json({ status: 404, title: 'Not Found', detail: 'User not found.' });
  AccessRequests.sendPasswordReset(user);
  auditLog(req.user.id, null, req.user.email, `password_reset_sent:${user.email}`, req);
  return res.json({ sent: true, email: user.email });
});

// ── POST /v1/admin/users/:id/mfa/reset (#1414) ────────────────────────────────
// A lost phone: the account's second factor goes, and every one of its
// sessions ends. An administrator or a certifier sets up a new one at the
// next sign-in; any other account signs in with its password alone until it
// turns one on again. The owner is told by e-mail, in case they did not ask
// for it. Never one's own: another administrator resets it.
router.post('/users/:id/mfa/reset', requireRecentCode, (req, res) => {
  const user = get('SELECT id, email, role, mfa_enabled_at, mfa_pending_enc FROM users WHERE id = ?', [String(req.params.id)]);
  if (!user) return res.status(404).json({ status: 404, title: 'Not Found', detail: 'User not found.' });
  if (req.user.id === user.id) return res.status(409).json({ status: 409, title: 'Conflict', detail: OWN_FACTOR });
  if (!user.mfa_enabled_at && !user.mfa_pending_enc) {
    return res.status(409).json({ status: 409, title: 'Conflict', detail: 'This account has no second factor.' });
  }
  Mfa.removeFactor(user.id);
  auditLog(req.user.id, null, req.user.email, `mfa_reset:${user.email}`, req);
  const next = Mfa.isRequired(normalizeRole(user.role))
    ? 'At your next sign-in OSCAR will ask you to set up two-factor authentication again, with your authenticator app.'
    : 'You can sign in with your password, and turn two-factor authentication on again from your account page.';
  sendAccountNotice({
    to: user.email,
    subject: 'OSCAR — your two-factor authentication was reset',
    heading: 'Your two-factor authentication was reset',
    lines: ['An OSCAR administrator removed the second factor of your account, and every session of your account ended.',
      next,
      'If you did not ask for this, tell the OSCAR administrators at once.'],
    url: linkTo(req, '/index.html'),
  }).catch(err => log.warn({ err: err.message }, 'Two-factor reset notice not sent'));
  // #1657: every administrator is told, whatever the account; the account
  // itself has the e-mail above.
  const platformRole = ROLE_WORDS[normalizeRole(user.role)];
  tellOfAction(req, {
    subject: 'a second factor was reset',
    done: `the second factor of ${platformRole ? `${user.email}, ${platformRole},` : user.email} was reset`,
    concernedId: user.id,
    page: USERS_PAGE,
  });
  return res.json({ id: user.id, email: user.email, mfa_reset: true });
});

router.post('/users/:id/generate-reset-link', requireRecentCode, (req, res) => {
  const userId = req.params.id;
  const user = get('SELECT id, email, role FROM users WHERE id = ?', [userId]);
  if (!user) return res.status(404).json({ status: 404, title: 'Not Found', detail: 'User not found.' });
  if (COMPANY_ROLES.has(normalizeRole(user.role))) return companyPasswordRefusal(res);
  // The link is for a server that cannot send e-mail (issue #15). Where it
  // can, the owner gets the link, never the administrator (#1460).
  if (isSmtpConfigured()) {
    return res.status(403).json({ status: 403, title: 'Forbidden',
      detail: 'This server sends e-mail: send the account\'s owner a reset e-mail instead. A link is handed over only where no mail server is configured.' });
  }
  // The link is built from APP_URL only: the Host header is the client's to
  // write. A developer's server alone names itself as the request does.
  if (!process.env.APP_URL && !isDeveloperMode()) {
    return res.status(503).json({ status: 503, title: 'Service Unavailable', detail: 'APP_URL is not set on the server: the reset link cannot be built.' });
  }

  // Wipe any previous outstanding token for this user (one active link at a time)
  run('DELETE FROM password_reset_tokens WHERE user_id = ?', [user.id]);

  const token     = uuidv4();
  const id        = uuidv4();
  const PASSWORD_RESET_EXPIRY_HOURS = 24;
  const expiresAt = new Date(Date.now() + PASSWORD_RESET_EXPIRY_HOURS * 60 * 60 * 1000).toISOString();

  run(
    'INSERT INTO password_reset_tokens (id, user_id, token, expires_at, requested_ip) VALUES (?, ?, ?, ?, ?)',
    [id, user.id, keptToken(token), expiresAt, req.ip || null]
  );
  AccessRequests.keepInvitationUntil(user.id, expiresAt);

  const appUrl   = (process.env.APP_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
  const resetUrl = `${appUrl}/reset-password.html?token=${token}`;

  auditLog(req.user.id, null, req.user.email, `admin_generated_reset_link:${user.email}`, req);
  return res.json({
    id: userId,
    email: user.email,
    resetUrl,
    expires_at: expiresAt,
    note: 'Share this link with the user out-of-band (Slack/Teams/in-person). Single-use; expires in 24h.'
  });
});

router.delete('/users/:id', requireRecentCode, (req, res) => {
  const userId = req.params.id;

  if (req.user.id === userId) {
    return res.status(400).json({ status: 400, title: 'Bad Request', detail: 'You cannot delete your own account.' });
  }

  const user = get('SELECT id, email, role, status, company_id FROM users WHERE id = ?', [userId]);
  if (!user) return res.status(404).json({ status: 404, title: 'Not Found', detail: 'User not found.' });
  const onlyTestManager = isOnlyTestManager(user);

  deleteUserAccount(userId);

  // The line says the role the account had; who is told is tellOfDeletion().
  auditLog(req.user.id, user.company_id, req.user.email,
    `user_deleted:${user.email}:${normalizeRole(user.role)}${onlyTestManager ? ':only_test_manager' : ''}`, req);
  tellOfDeletion(req, user, onlyTestManager);
  return res.json({ deleted: true, id: userId, email: user.email });
});

router.get('/activity', (req, res) => {
  const totals = {
    users: get('SELECT COUNT(*) AS n FROM users').n,
    companies: get('SELECT COUNT(*) AS n FROM companies').n,
    runs: get("SELECT COUNT(*) AS n FROM runs WHERE status != 'DELETED'").n,
    comparisons: get('SELECT COUNT(*) AS n FROM report_comparisons').n
  };

  const runStatus = all(
    `SELECT status, COUNT(*) AS n
     FROM runs
     WHERE status != 'DELETED'
     GROUP BY status
     ORDER BY n DESC`
  );

  const runs24h = get(`SELECT COUNT(*) AS n FROM runs WHERE queued_at >= datetime('now', '-1 day') AND status != 'DELETED'`).n;
  const logins24h = get(`SELECT COUNT(*) AS n FROM auth_events WHERE event_type = 'login_success' AND created_at >= datetime('now', '-1 day')`).n;
  const failedLogins24h = get(`SELECT COUNT(*) AS n FROM auth_events WHERE event_type = 'login_failed' AND created_at >= datetime('now', '-1 day')`).n;

  const topSubmitters = all(
    `SELECT u.email, COUNT(*) AS runs
     FROM runs r
     JOIN users u ON u.id = r.user_id
     WHERE r.queued_at >= datetime('now', '-7 day') AND r.status != 'DELETED'
     GROUP BY u.email
     ORDER BY runs DESC
     LIMIT 10`
  );

  // #1017: who is running what now, by user and company or provider. Counts
  // only; the administrator's page already names submitters by e-mail.
  const runsInProgress = all(
    `SELECT u.email AS email, c.name AS company, p.name AS distributor,
            SUM(CASE WHEN r.status = 'RUNNING' THEN 1 ELSE 0 END) AS running,
            SUM(CASE WHEN r.status = 'QUEUED'  THEN 1 ELSE 0 END) AS queued
     FROM runs r
     JOIN users u ON u.id = r.user_id
     JOIN companies c ON c.id = r.company_id
     LEFT JOIN companies p ON p.id = c.parent_id
     WHERE r.status IN ('RUNNING', 'QUEUED')
     GROUP BY u.email, c.id
     ORDER BY running DESC, queued DESC, c.name, u.email
     LIMIT 200`
  );

  // Optional ?from=&to= (UTC datetimes "YYYY-MM-DD HH:MM:SS") — return login
  // events in that half-open range instead of the most-recent 50. The client
  // computes the range from the LOCAL day the admin picks (local midnight →
  // +24h, converted to UTC), so the day filter matches the local times shown in
  // the table. created_at is stored UTC in that exact format, so a lexical
  // string range is also chronological. Without the params, the historic
  // "latest 50" is returned.
  const TS_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
  const fromParam = (typeof req.query.from === 'string' && TS_RE.test(req.query.from)) ? req.query.from : null;
  const toParam   = (typeof req.query.to   === 'string' && TS_RE.test(req.query.to))   ? req.query.to   : null;
  const useRange  = !!(fromParam && toParam);

  const latestLogins = useRange
    ? all(
        `SELECT created_at, event_type, email, ip, user_agent
         FROM auth_events
         WHERE created_at >= ? AND created_at < ?
         ORDER BY created_at DESC
         LIMIT 1000`,
        [fromParam, toParam]
      )
    : all(
        `SELECT created_at, event_type, email, ip, user_agent
         FROM auth_events
         ORDER BY created_at DESC
         LIMIT 50`
      );

  return res.json({
    totals,
    runs_last_24h: runs24h,
    logins_last_24h: logins24h,
    failed_logins_last_24h: failedLogins24h,
    run_status_distribution: runStatus,
    top_submitters_last_7d: topSubmitters,
    runs_in_progress: runsInProgress,
    latest_auth_events: latestLogins,
    auth_events_range: useRange ? { from: fromParam, to: toParam } : null
  });
});

// ── Disaster recovery status (#572) ──────────────────────────────────────────
// Read only: what the host's backup scripts wrote in data/backup-status.json.
// No route here creates, schedules or downloads a backup (#572: the archive
// holds the encryption key and every tenant's data).
// It reads a file, so it has a limit of its own (30 a minute per address).
const backupStatusLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { status: 429, title: 'Too Many Requests', detail: 'Too many status reads. Wait a minute.' }
});
router.get('/backup-status', backupStatusLimiter, (req, res) => res.json(readBackupStatus()));

// ── The daily check of a Docker host (#1670) ────────────────────────────────
// Read only: what the host's own script last wrote in data/host-check.json.
// No route here starts that check or changes what it looks at: the check is
// the machine's, so that a session of OSCAR can neither run it nor quiet it.
// It reads a file, so it has a limit of its own (30 a minute per address).
const hostCheckLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { status: 429, title: 'Too Many Requests', detail: 'Too many reads of the host check. Wait a minute.' }
});
router.get('/host-check', hostCheckLimiter, (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(readHostCheck());
});

// ── GET /v1/admin/deployment (#1187) ─────────────────────────────────────────
// Where this server runs, so the Admin Dashboard points at what is published
// there: on Kubernetes Prometheus's page is not, Grafana's Explore is.
router.get('/deployment', (req, res) => res.json({ kind: deploymentKind() }));

// ── GET /v1/admin/security-events ────────────────────────────────────────────
// The intrusion attempts runs met (utils/intrusion.js): company, kind, step,
// times and who started the run. No test data: never the answer.
router.get('/security-events', (req, res) => {
  const events = all(
    `SELECT e.id, e.run_id, e.kind, e.step, e.detected_at, e.resumed_at, e.resumed_by,
            c.name AS company_name, u.email AS started_by
       FROM security_event e
       JOIN companies c ON c.id = e.company_id
       LEFT JOIN users u ON u.id = e.user_id
      ORDER BY e.detected_at DESC LIMIT 200`);
  res.json({ events });
});

// ── Access requests (decision 3) ─────────────────────────────────────────────
// The administrator places a request whose e-mail is confirmed in a company,
// or refuses it. A Test Manager of that company confirms it; where the company
// has none, the administrator creates its first one here (utils/accessRequests.js).

router.get('/access-requests', (req, res) => res.json({ requests: AccessRequests.waitingRequests() }));

router.post('/access-requests/:id/assign', requireRecentCode, async (req, res) => {
  const { company_id: companyId, first_test_manager: first } = req.body || {};
  if (typeof companyId !== 'string' || !companyId) {
    return res.status(400).json({ status: 400, title: 'Bad Request', detail: 'company_id is required.' });
  }
  const done = await AccessRequests.assignRequest(req.params.id, companyId, { firstTestManager: first === true, by: req.user, from: req });
  if (done.status) {
    return res.status(done.status).json({ status: done.status, title: done.status === 409 ? 'Conflict' : 'Bad Request',
      detail: done.detail, needs_first_test_manager: done.needsFirstTestManager === true });
  }
  if (done.activated) {
    auditLog(req.user.id, done.company.id, req.user.email, `access_first_test_manager:${done.user.email}`, req);
    AccessRequests.noticeActivated(done.user, done.company.name, done.activationUrl);
    return res.json({ activated: true, user: done.user, company: { id: done.company.id, name: done.company.name } });
  }
  auditLog(req.user.id, done.company.id, req.user.email, `access_request_assigned:${done.request.email}`, req);
  AccessRequests.noticeAssigned(done.request, done.company, done.managers);
  return res.json({ assigned: true, company: { id: done.company.id, name: done.company.name } });
});

router.post('/access-requests/:id/refuse', (req, res) => {
  const done = AccessRequests.refuseRequest(req.params.id);
  if (done.status) return res.status(done.status).json({ status: done.status, title: 'Not Found', detail: done.detail });
  auditLog(req.user.id, null, req.user.email, `access_request_refused:${done.request.email}`, req);
  // An address nobody confirmed is not written to.
  if (done.request.state !== 'unverified') AccessRequests.noticeRefused(done.request);
  return res.json({ refused: true });
});

// ── Company management ────────────────────────────────────────────────────────

router.get('/companies', (req, res) => {
  const rows = all(
    `SELECT c.id, c.name, c.slug, c.created_at,
            COUNT(u.id) AS user_count
     FROM companies c
     LEFT JOIN users u ON u.company_id = c.id
     WHERE c.parent_id IS NULL
     GROUP BY c.id
     ORDER BY c.created_at DESC`
  );
  return res.json({ companies: rows });
});

router.post('/companies', (req, res) => {
  const { name, slug } = req.body || {};
  if (!name || !slug) {
    return res.status(400).json({ status: 400, title: 'Bad Request', detail: 'name and slug are required.' });
  }
  if (typeof slug !== 'string') return res.status(400).json(SLUG_NOT_TEXT);
  const cleanSlug = slug.toLowerCase().replace(/[^a-z0-9-]/g, '-');
  const existing = get('SELECT id FROM companies WHERE slug = ?', [cleanSlug]);
  if (existing) {
    return res.status(409).json({ status: 409, title: 'Conflict', detail: 'Company slug already in use.' });
  }
  if (nameTaken(name, null)) return res.status(409).json(NAME_TAKEN);
  const id = uuidv4();
  run(`INSERT INTO companies (id, name, slug, auth_mode) VALUES (?, ?, ?, 'bearer')`, [id, String(name).trim(), cleanSlug]);
  const created = get(
    `SELECT c.id, c.name, c.slug, c.created_at, COUNT(u.id) AS user_count
     FROM companies c LEFT JOIN users u ON u.company_id = c.id WHERE c.id = ? GROUP BY c.id`,
    [id]
  );
  return res.status(201).json({ company: created });
});

// A provider is its distributor's Test Managers' (company-providers.js): for
// these two routes it is not a company, like in the list above.
const TOP_COMPANY_SQL = 'SELECT * FROM companies WHERE id = ? AND parent_id IS NULL';

router.patch('/companies/:id', async (req, res) => {
  const companyId = req.params.id;
  const company = get(TOP_COMPANY_SQL, [companyId]);
  if (!company) return res.status(404).json({ status: 404, title: 'Not Found', detail: 'Company not found.' });
  if (company.slug === PLATFORM_SLUG) {
    return res.status(400).json({ status: 400, title: 'Bad Request', detail: 'The platform root company cannot be modified.' });
  }
  const { name, slug } = req.body || {};
  // A new name may not be another company's; a name kept as it is passes,
  // so a company sharing its name since before this rule can still be saved.
  if (name && !sameName(name, company.name) && nameTaken(name, companyId)) return res.status(409).json(NAME_TAKEN);
  const plan = companyUpdates(companyId, name, slug);
  if (plan.refusal) return res.status(plan.refusal.status).json(plan.refusal);
  const { updates, values } = plan;
  if (updates.length === 0) return res.status(400).json({ status: 400, title: 'Bad Request', detail: 'No update fields provided.' });
  values.push(companyId);
  if (!plan.newSlug || plan.newSlug === company.slug) {
    run(`UPDATE companies SET ${updates.join(', ')} WHERE id = ?`, values);
    return res.json({ company: companyRow(companyId) });
  }
  // A new slug renames the data files with it (they are named after it).
  const refusal = await withDatafileLock(companyId, () => renameWithSlug(company, plan.newSlug, updates, values));
  if (refusal) return res.status(409).json({ status: 409, title: 'Conflict', detail: refusal });
  return res.json({ company: companyRow(companyId) });
});

// Two companies (not providers) never share a name: the lists, the access
// requests and the audit name them by it. Compared without case or spaces
// around; the platform company counts too.
const NAME_TAKEN = { status: 409, title: 'Conflict', detail: 'Another company already has this name.' };
const sameName = (a, b) => String(a).trim().toLowerCase() === String(b || '').trim().toLowerCase();
function nameTaken(name, exceptId) {
  return Boolean(get(`SELECT id FROM companies WHERE parent_id IS NULL AND lower(trim(name)) = ? AND id IS NOT ?`,
    [String(name).trim().toLowerCase(), exceptId]));
}

// #1722: a company's short name is a text; anything else is said to the caller.
const SLUG_NOT_TEXT = { status: 400, title: 'Bad Request', detail: 'slug must be a text.' };

// The SET clauses of a company update, or the refusal to send.
function companyUpdates(companyId, name, slug) {
  if (slug && typeof slug !== 'string') return { refusal: SLUG_NOT_TEXT };
  const newSlug = slug ? freeSlug(slug, companyId) : null;
  if (newSlug === false) return { refusal: { status: 409, title: 'Conflict', detail: 'Company slug already in use.' } };
  const updates = [];
  const values = [];
  if (name) { updates.push('name = ?'); values.push(String(name).trim()); }
  if (newSlug) { updates.push('slug = ?'); values.push(newSlug); }
  return { updates, values, newSlug };
}

// The company's row and data files take the new slug together, or neither.
function renameWithSlug(company, newSlug, updates, values) {
  const livePath = company.datafile_path || liveDatafilePath(company.slug);
  const plan = planMove(livePath, newSlug);
  if (plan.refusal) return plan.refusal;
  const undo = applyMoves(plan.moves);
  try {
    transaction(() => {
      run(`UPDATE companies SET ${updates.join(', ')} WHERE id = ?`, values);
      if (plan.moves.some(([from]) => from === path.resolve(livePath))) {
        run('UPDATE companies SET datafile_path = ? WHERE id = ?', [liveDatafilePath(newSlug), company.id]);
      }
    });
  } catch (err) {
    undo();
    throw err;
  }
  return null;
}

// The slug cleaned, or false when another company already uses it.
function freeSlug(slug, companyId) {
  const cleanSlug = slug.toLowerCase().replace(/[^a-z0-9-]/g, '-');
  return get('SELECT id FROM companies WHERE slug = ? AND id != ?', [cleanSlug, companyId]) ? false : cleanSlug;
}

function companyRow(companyId) {
  return get(
    `SELECT c.id, c.name, c.slug, c.created_at, COUNT(u.id) AS user_count
     FROM companies c LEFT JOIN users u ON u.company_id = c.id WHERE c.id = ? GROUP BY c.id`,
    [companyId]
  );
}

router.delete('/companies/:id', requireRecentCode, (req, res) => {
  const companyId = req.params.id;
  const company = get(TOP_COMPANY_SQL, [companyId]);
  if (!company) return res.status(404).json({ status: 404, title: 'Not Found', detail: 'Company not found.' });
  if (company.slug === PLATFORM_SLUG) {
    return res.status(400).json({ status: 400, title: 'Bad Request', detail: 'The platform root company cannot be deleted.' });
  }
  // #540: a distributor's providers keep their own data; deleting the
  // distributor would orphan them. Refused until provider deletion exists.
  const providerCount = get('SELECT COUNT(*) AS n FROM companies WHERE parent_id = ?', [companyId]).n;
  if (providerCount > 0) {
    return res.status(409).json({ status: 409, title: 'Conflict', detail: `Cannot delete a company that has ${providerCount} provider(s).` });
  }
  const userCount = get('SELECT COUNT(*) AS n FROM users WHERE company_id = ?', [companyId]).n;
  if (userCount > 0) {
    return res.status(409).json({ status: 409, title: 'Conflict', detail: `Cannot delete company with ${userCount} user(s). Reassign or delete them first.` });
  }
  // Everything the company holds goes with it, files included, unread
  // (utils/companyPurge.js). The audit trail stays.
  purgeCompany(company);
  // Recorded under no company: a line naming the deleted row would not be kept.
  auditLog(req.user.id, null, req.user.email, `company_deleted:${companyId}:${company.name}`, req);
  tellOfAction(req, {
    subject: 'a company was deleted',
    done: `the company ${company.name} was deleted, with everything it held`,
    page: '/admin.html?tab=companies',
  });
  return res.json({ deleted: true, id: companyId, name: company.name });
});

// ── AI analysis access requests (#801) ───────────────────────────────────────
// The administrator decides, one company or provider at a time (a Test
// Manager's request names each); the content of an analysis is never read here.

const AI_DECISIONS = {
  approve: { from: ['pending'], to: 'approved', event: 'ai_access_approved' },
  refuse:  { from: ['pending'], to: 'refused',  event: 'ai_access_refused' },
  revoke:  { from: ['approved'], to: 'revoked', event: 'ai_access_revoked' },
};

router.get('/ai-access-requests', (req, res) => {
  const rows = all(
    `SELECT r.id, r.state, r.text_version, r.accepted_at, r.decided_at, r.reason, r.created_at,
            c.id AS company_id, c.name AS company_name, p.name AS parent_name,
            u.email AS user_email, u.role AS user_role, d.email AS decided_by_email
       FROM ai_access_request r
       JOIN companies c ON c.id = r.company_id
       LEFT JOIN companies p ON p.id = c.parent_id
       JOIN users u ON u.id = r.user_id
       LEFT JOIN users d ON d.id = r.decided_by
      ORDER BY CASE r.state WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END, r.accepted_at DESC`);
  return res.json({
    textVersion: AiAccess.COMMITMENT.version,
    requests: rows.map(r => ({
      id: r.id, state: r.state, textVersion: r.text_version, acceptedAt: r.accepted_at,
      decidedAt: r.decided_at, decidedBy: r.decided_by_email || null, reason: r.reason,
      company: { id: r.company_id, name: r.company_name, providerOf: r.parent_name || null },
      user: { email: r.user_email, role: normalizeRole(r.user_role) },
    })),
  });
});

// #1695: approving gives an access, so it asks for a recent code; refusing
// or withdrawing one does not.
const approvesAiAccess = (req) => req.params.decision === 'approve';
router.post('/ai-access-requests/:id/:decision', requireRecentCodeWhen(approvesAiAccess), (req, res) => {
  const decision = Object.hasOwn(AI_DECISIONS, req.params.decision) ? AI_DECISIONS[req.params.decision] : null;
  if (!decision) return res.status(404).json({ status: 404, title: 'Not Found', detail: 'Unknown decision.' });
  const row = get(
    `SELECT r.*, c.name AS company_name, u.email AS user_email
       FROM ai_access_request r JOIN companies c ON c.id = r.company_id JOIN users u ON u.id = r.user_id
      WHERE r.id = ?`, [req.params.id]);
  if (!row) return res.status(404).json({ status: 404, title: 'Not Found', detail: 'Request not found.' });
  if (!decision.from.includes(row.state)) {
    return res.status(409).json({ status: 409, title: 'Conflict', detail: `This request is ${row.state}.` });
  }
  const rawReason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
  const reason = rawReason.slice(0, 500) || null;
  if (decision.to !== 'approved' && !reason) {
    return res.status(400).json({ status: 400, title: 'Bad Request', detail: 'Give the Test Manager a reason.' });
  }
  run(`UPDATE ai_access_request SET state = ?, decided_by = ?, decided_at = datetime('now'), reason = ? WHERE id = ?`,
    [decision.to, req.user.id, decision.to === 'approved' ? null : reason, row.id]);
  auditLog(req.user.id, row.company_id, req.user.email, `${decision.event}:${row.user_email}`, req);
  const verdict = { approved: 'approved', refused: 'refused', revoked: 'withdrawn' }[decision.to];
  sendAiAccessNotice({
    to: row.user_email,
    subject: `OSCAR — AI analysis access ${verdict}`,
    heading: `AI analysis access ${verdict}`,
    lines: [`Your access to the AI analysis of results for ${row.company_name} was ${verdict} by an OSCAR administrator.`,
      ...(reason && decision.to !== 'approved' ? [`Reason: ${reason}`] : [])],
    url: linkTo(req, '/ai-analysis.html'),
  }).catch(err => log.warn({ err: err.message }, 'AI access decision notice not sent'));
  return res.json({ id: row.id, state: decision.to });
});

// ══════════════════════════════════════════════════════════════════════════════
// Server configuration — runtime-editable settings
// ══════════════════════════════════════════════════════════════════════════════

const CONFIG_SCHEMA = {
  // #1004: up to 50. Each run is a Bruno process on this host: raise it in
  // steps and watch the host's memory and CPU, which the server's own metrics
  // do not show. Each company stays at its own Concurrent Session Limit (≤ 10).
  MAX_CONCURRENT_RUNS: { description: 'Max parallel runs (server-wide). Each run is a Bruno process on this host: raise it in steps and watch the host\'s memory and CPU', type: 'number', default: 10, min: 1, max: 50 },
  PARALLEL_STAGGER_MS: { description: 'Delay between batch launches (ms)', type: 'number', default: 2000, min: 0, max: 30000 },
  RUN_TIMEOUT_MS:      { description: 'Hard timeout per run (ms) — the effective budget is additionally clamped at the Run Budget Ceiling below', type: 'number', default: 600000, min: 60000, max: 3600000 },
  // #394: the runner's hard ceiling was env-only and invisible here, so the
  // panel accepted RUN_TIMEOUT_MS up to 3.6M while everything above 1.8M
  // silently did nothing (min(max(base, scenario waits), ceiling)). Exposing
  // it makes the clamp visible and editable; the DB value overrides the env.
  RUN_HARD_MAX_TIMEOUT_MS: { description: 'Server-wide ceiling (ms) on the per-run budget, including expired-flow Max-wait extensions — the runner clamps anything above it (default 1800000 = 30 min). E.g. an expired-offer test against a provider whose offers stay bookable for 30 min needs ≥ 1920000.', type: 'number', default: 1800000, min: 60000, max: 7200000 },
  // #646: a run whose Bruno stays silent this long (a request the provider
  // never answers) is stopped. 0 turns it off.
  RUN_IDLE_TIMEOUT_MS: { description: 'Stop a run whose Bruno writes nothing for this long (ms): a request the provider never answers (default 300000 = 5 min, 0 = off). Not applied to scenarios that wait on purpose (expiry tests, refund receipts).', type: 'number', default: 300000, min: 0, max: 3600000 },
  // #1336: on a cluster, a run's pod that took the run and writes no line is
  // given up, whatever the limit above says. 0 turns it off.
  RUN_FIRST_LINE_TIMEOUT_MS: { description: 'On a cluster (pods for runs), stop a run whose pod writes no line this long after taking it (ms; default 180000 = 3 min, 0 = off). Applied even when the Silent Run Limit is off: every scenario writes its first lines at once.', type: 'number', default: 180000, min: 0, max: 3600000 },
  // #1369: the runs one person or one Company API account may have queued or
  // running at once, all companies together. A launch that would go over is
  // refused (429) before anything is queued (helpers/runLaunch.js).
  MAX_WAITING_RUNS_PER_ACCOUNT: { description: 'Runs one person or one Company API account may have queued or running at once, all companies and providers together. A launch that would go over is refused and queues nothing (default 5000; a campaign is a few hundred scenarios on each of a few providers).', type: 'number', default: 5000, min: 100, max: 100000 },
  // #1489: the runs a company and its providers may have queued or running at
  // once, whoever launched them (helpers/runLaunch.js).
  MAX_WAITING_RUNS_PER_COMPANY: { description: 'Runs one company and its providers may have queued or running at once, whoever launched them. A launch that would go over is refused and queues nothing (default 10000: twice what one account may have waiting).', type: 'number', default: 10000, min: 100, max: 1000000 },
  // #1243: a run's detail (the bodies and headers of its requests and
  // answers, its log, its report files) is kept this many days; its result
  // is kept without a limit (worker/runDetailRetention.js). 0 keeps every
  // detail. Otherwise 30 days at least (`floor`): what was run this month is
  // still being read, and a number mistyped (9 for 90) is refused instead of
  // removing nearly every detail at the next pass.
  RUN_DETAIL_RETENTION_DAYS: { description: 'Days a finished run keeps its detail: the bodies and headers of its requests and answers, its log and its report files. Its result (its checks and their failure texts, its warnings, what the reports count) is kept without a limit. Default 90; 0 keeps every detail, otherwise 30 days at least. A run shared with a certifier or with an operator keeps its detail while it is shared. A detail removed cannot be brought back.', type: 'number', default: 90, min: 0, max: 3650, floor: 30, whole: true },
  // Logging — applied immediately on save
  LOG_LEVEL: {
    description: 'Server log verbosity (info = production-friendly, debug = verbose for troubleshooting)',
    type: 'enum',
    options: ['error', 'warn', 'info', 'debug', 'trace'],
    group: 'logging'
  },
  // SMTP settings — single source of truth, used by OSCAR (password reset,
  // verification, test email) AND by Alertmanager (after the operator clicks
  // "Apply alerting config" in the Alerting section, which regenerates
  // alertmanager.yml from these same values).
  SMTP_HOST:   { description: 'SMTP server hostname (e.g. smtp-relay.brevo.com)',      type: 'string', group: 'smtp' },
  SMTP_PORT:   { description: 'SMTP port (587 for STARTTLS, 465 for SSL)',             type: 'number', default: 587, min: 1, max: 65535, group: 'smtp' },
  SMTP_SECURE: { description: 'Use SSL/TLS — "true" for port 465, "false" for 587 (STARTTLS)', type: 'string', group: 'smtp' },
  SMTP_USER:   { description: 'SMTP authentication identity (often a relay-internal id like a731f1001@smtp-brevo.com — NOT the address recipients see)', type: 'string', group: 'smtp', label: 'SMTP login' },
  SMTP_PASS:   { description: 'SMTP password / API key (e.g. Brevo SMTP key starting with xsmtpsib-...)', type: 'string', group: 'smtp', sensitive: true, label: 'SMTP password' },
  SMTP_FROM:   { description: 'Sender shown in the From: header (must be an address your SMTP relay has verified — e.g. OSCAR Platform <noreply@yourdomain.com>)', type: 'string', group: 'smtp', label: 'Display "From" address' },
  // Alerting (v1.9) — used by alertmanagerConfig.js to regenerate alertmanager.yml.
  ALERT_RECIPIENTS:       { description: 'Admin emails to receive alerts — comma or newline separated. Same SMTP relay as above.', type: 'string', group: 'alerting' },
  ALERT_REPEAT_CRITICAL:  { description: 'How often to re-page critical alerts until acknowledged (e.g. 1h, 30m)', type: 'string', group: 'alerting' },
  ALERT_REPEAT_WARNING:   { description: 'How often to re-page warning alerts until acknowledged (e.g. 4h, 12h)', type: 'string', group: 'alerting' },
};

// A sensitive value is never answered whole: its first four characters, then ****.
function shownValue(schema, value) {
  if (!schema.sensitive || !value) return value;
  return value.length > 4 ? value.slice(0, 4) + '****' : '****';
}

/**
 * Server Config as the page reads it, after a read and after a save alike:
 * each setting's value (a sensitive one masked) and its schema. The mail
 * server's settings are marked read_only (#1363): the page shows them and
 * sends none back.
 */
function configView() {
  const config = {};
  for (const [key, schema] of Object.entries(CONFIG_SCHEMA)) {
    config[key] = { value: shownValue(schema, getConfig(key, '')), ...schema };
    if (mailSettings.isMailKey(key)) config[key].read_only = true;
  }
  return config;
}

// Where the mail settings in use come from, and what looks wrong in them,
// for the page's note (#1363).
function mailInfo() {
  const stored = Object.fromEntries(
    all("SELECT key, value FROM server_config WHERE key LIKE 'SMTP!_%' ESCAPE '!'").map(r => [r.key, r.value]));
  return {
    source: mailSettings.sourceOf(stored.SMTP_HOST),
    // The settings saved earlier that the environment replaces with another
    // value: their names, for the page to say an old .env may be in use.
    replaced: mailSettings.replacedByEnvironment(stored),
    warnings: smtpFromWarnings(getConfig('SMTP_FROM', ''), { SMTP_USER: getConfig('SMTP_USER', '') }),
  };
}

router.get('/config', (req, res) => {
  const config = configView();
  const mail = mailInfo();

  const serverInfo = {
    // #1757: the server's own version (a constant, "1.0.0", until then), its
    // release, the collection, what runs the tests, what holds the data and
    // the system it runs on (utils/serverFacts.js).
    ...serverFacts(get),
    node_version:    process.version,
    platform:        process.platform,
    collection_path: process.env.COLLECTION_PATH || '',
    bru_cmd:         process.env.BRU_CMD || '',
    uptime_seconds:  Math.floor(process.uptime()),
    db_path:         'data/oscar.db',
    // How Alertmanager gets these settings: on Kubernetes the page shows the
    // commands instead of the Apply button (#1175).
    alerting_mode:   alertmanagerConfig.alertingMode(),
    // #1363: 'environment', 'stored' (saved from this page by an earlier
    // version) or 'none', and the hints on the sender address: first, when
    // it is so, that the mail library refuses it and no e-mail is sent.
    mail_source:     mail.source,
    mail_replaced:   mail.replaced,
    mail_warnings:   mail.warnings,
    // #1365: the bootstrap token is still in the server's environment. An
    // administrator reads this, so one exists and the token is of no use.
    bootstrap_token_set: bootstrapToken.tokenSet(),
    // #1371: ALLOW_PRIVATE_TARGETS is on, so outbound calls are not kept to
    // public https addresses.
    private_targets_allowed: allowPrivate(),
    // #1243: the days a run's detail is kept, the finished runs that have
    // theirs today, those that wait for the next pass, those old enough that
    // keep it because they are shared, and the last pass.
    run_detail: runDetailRetention.counts(),
  };
  if (serverInfo.alerting_mode === 'kubernetes') serverInfo.alerting_commands = alertmanagerConfig.KUBERNETES_COMMANDS;
  // #1649: with a file, whose file Alertmanager has, whether the server's
  // user can write it, and why the last write or reload failed.
  else serverInfo.alerting_file = alertmanagerConfig.alertingFile();

  return res.json({ config, server_info: serverInfo });
});

// Hints on the sender address — never a refusal (the operator may want an
// unusual set-up), shown by the page under the mail settings. They come from
// the SMTP_USER-pasted-into-SMTP_FROM incident. Since #1363 they are given
// with a read of the settings, which the page no longer saves.
// The first one is of another weight (1.11.689): a sender the mail library
// refuses stops every e-mail, and the library itself is asked
// (utils/mailSender.js).
const INTERNAL_RELAY_DOMAINS = [
  'smtp-brevo.com', 'smtp.sendgrid.net', 'smtp-sendgrid.net',
  'smtp.mailgun.org', 'smtp.postmarkapp.com', 'smtp.mailtrap.io'
];
function smtpFromWarnings(value, allValues) {
  const w = [];
  const refused = mailSender.senderHint(value);
  if (refused) w.push(refused);
  const v = String(value || '').toLowerCase();
  if (INTERNAL_RELAY_DOMAINS.some(d => v.endsWith('@' + d) || v.includes('@' + d + '>'))) {
    w.push("This looks like an SMTP relay's internal authentication identity, not a sender address. Recipients will see this in the From: header and most receiving mail servers will reject the message. Use an address on a domain your relay has verified (e.g. noreply@yourdomain.com).");
  }
  const userVal = String(allValues.SMTP_USER || allValues.smtp_user || '').toLowerCase();
  if (userVal && (v === userVal || v.includes('<' + userVal + '>'))) {
    w.push('SMTP "From" address is the same as the SMTP login. These are usually different — the login authenticates you to the relay, the From: is what recipients see.');
  }
  return w;
}

// #1338: an empty number field is no value. The page sends every field, and
// a setting never stored is an empty one; Number('') is 0, so a save of the
// page turned the silent run limit and #1336's first-line limit off. Its
// stored value goes instead: the setting reads its environment variable,
// else its default, again. A typed 0 still means 0.
function isEmptyField(rawValue) {
  return rawValue === null || rawValue === undefined || String(rawValue).trim() === '';
}

/** Removes a setting's stored value. True when there was one. */
function backToDefault(key) {
  return run('DELETE FROM server_config WHERE key = ?', [key]).changes > 0;
}

// A number setting of a save: empty is no value (#1338), else within its limits.
function checkedNumber(key, schema, rawValue) {
  if (isEmptyField(rawValue)) return { reset: true };
  const value = Number(rawValue);
  if (Number.isNaN(value)) return { error: `${key}: must be a number` };
  if (schema.whole && !Number.isInteger(value)) return { error: `${key}: must be a whole number` };
  if (schema.min != null && value < schema.min) return { error: `${key}: minimum is ${schema.min}` };
  if (schema.max != null && value > schema.max) return { error: `${key}: maximum is ${schema.max}` };
  // A setting with a floor (#1243): 0 is its own meaning, and any other
  // value is the floor at least.
  if (schema.floor != null && value !== 0 && value < schema.floor) return { error: `${key}: 0, or ${schema.floor} at least` };
  return { value };
}

/**
 * What a save asks of one setting: { error }, { skip: true } (nothing asked),
 * { reset: true } (its stored value goes) or { value } (to store).
 */
function checkedSetting(key, schema, rawValue) {
  if (schema.type === 'number') return checkedNumber(key, schema, rawValue);
  const value = String(rawValue || '');
  if (schema.type === 'enum') {
    return schema.options?.includes(value)
      ? { value }
      : { error: `${key}: must be one of ${(schema.options || []).join(', ')}` };
  }
  // A sensitive value sent back masked was not changed.
  if (schema.sensitive && value.includes('****')) return { skip: true };
  return { value };
}

// The value a setting has before a save: the stored one, else what the
// server reads without one (its environment variable, else its default).
function settingBefore(key) {
  const stored = get('SELECT value FROM server_config WHERE key = ?', [key]);
  return stored ? String(stored.value) : String(getConfig(key, CONFIG_SCHEMA[key]?.default ?? ''));
}

/** Stores a setting. True when its value is another than before. */
function storeSetting(key, value, by) {
  const before = settingBefore(key);
  run(
    `INSERT INTO server_config (key, value, updated_at, updated_by)
     VALUES (?, ?, datetime('now'), ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
    [key, String(value), by]
  );
  // The log level is applied at once.
  if (key === 'LOG_LEVEL') {
    try { require('../../utils/logger').setLevel(String(value)); } catch (_) { /* ignore */ }
  }
  return before !== String(value);
}

/**
 * Applies what a save asks of one setting. Answers what the save reports
 * for it (nothing when there was nothing to remove), and adds its name to
 * `changed` when its value is another than before.
 */
function applySetting(key, schema, asked, by, changed) {
  if (asked.reset) {
    // #1338: an empty number field is no value; its stored one goes.
    if (!backToDefault(key)) return null;
    changed.push(key);
    return { key, value: 'default' };
  }
  if (storeSetting(key, asked.value, by)) changed.push(key);
  return { key, value: schema.sensitive ? '****' : String(asked.value) };
}

// #1657: the administrators are told which settings a save changed, by
// name and never by value: a page sends every field, so most saves name a
// few. When the list of alert recipients is among them, the addresses it
// held and those it holds are told as well.
function configChangeNotices(req, changed, recipientsBefore) {
  if (changed.length === 0) return;
  tellOfAction(req, {
    subject: 'Server Config was changed',
    done: `these settings of Server Config were changed: ${changed.join(', ')}`,
  });
  if (changed.includes('ALERT_RECIPIENTS')) {
    tellAlertRecipients(req, recipientsBefore, alertmanagerConfig.parseRecipients(getConfig('ALERT_RECIPIENTS', '')));
  }
}

// #1363: the mail server's settings are the server's environment's. A page
// from before sends every field back, the mail settings among them: one sent
// as it is shown asks for nothing, any other value is refused.
const MAIL_NOT_HERE = "the mail server's settings are set in the server's environment and are not changed from this page.";

function mailSettingAsShown(key, schema, rawValue) {
  const sent = String(rawValue ?? '').trim();
  const current = String(getConfig(key, '') ?? '');
  return sent === current || sent === shownValue(schema, current);
}

// A setting is a name the schema holds itself, never one it inherits.
const schemaOf = (key) => (Object.hasOwn(CONFIG_SCHEMA, key) ? CONFIG_SCHEMA[key] : null);

/**
 * A save, setting by setting: what was stored (`updated`), what was refused
 * (`errors`), the mail settings sent otherwise than as shown (`mailRefused`)
 * and the names whose stored value changed (`changed`).
 */
function saveSettings(body, email) {
  const updated = [];
  const errors  = [];
  const mailRefused = [];
  const changed = [];
  for (const [key, rawValue] of Object.entries(body)) {
    const schema = schemaOf(key);
    if (!schema) {
      errors.push(`Unknown config key: ${key}`);
      continue;
    }
    // Nothing of a mail setting is written or removed here, whatever is sent.
    if (mailSettings.isMailKey(key)) {
      if (!mailSettingAsShown(key, schema, rawValue)) mailRefused.push(key);
      continue;
    }

    const asked = checkedSetting(key, schema, rawValue);
    if (asked.error) { errors.push(asked.error); continue; }
    if (asked.skip) continue;
    const done = applySetting(key, schema, asked, email, changed);
    if (done) updated.push(done);
  }
  return { updated, errors, mailRefused, changed };
}

router.patch('/config', requireRecentCode, (req, res) => {
  const recipientsBefore = alertmanagerConfig.parseRecipients(getConfig('ALERT_RECIPIENTS', ''));
  const { updated, errors, mailRefused, changed } = saveSettings(req.body || {}, req.user.email);

  if (mailRefused.length > 0) {
    errors.push(`${mailRefused.join(', ')}: ${MAIL_NOT_HERE}`);
    auditLog(req.user.id, null, req.user.email, `config_mail_change_refused:${mailRefused.join(',')}`, req);
  }

  if (errors.length > 0 && updated.length === 0) {
    return res.status(400).json({ status: 400, title: 'Bad Request', detail: errors.join('; ') });
  }

  const changes = updated.map(u => `${u.key}=${u.value}`).join(',');
  auditLog(req.user.id, null, req.user.email, `config_updated:${changes}`, req);
  configChangeNotices(req, changed, recipientsBefore);

  // The configuration after the save, as a read gives it (sensitive values
  // masked). `warnings` stays in the answer for the page; the hints on the
  // sender address are now given with the read (server_info.mail_warnings).
  return res.json({ updated, errors, warnings: [], config: configView() });
});

// ── POST /v1/admin/alertmanager/apply (v1.9.0) ───────────────────────────────
// Regenerate alertmanager.yml from current Server Config (SMTP_* + ALERT_*),
// write it to the shared volume mounted into the alertmanager container, and
// hot-reload Alertmanager via its built-in /-/reload endpoint. No SSH or VPS
// file edits needed. Surfaces the verbatim outcome of every step so admins
// can self-diagnose if anything goes wrong.
// On Kubernetes nothing is written: 409 with the commands that make
// Alertmanager's Secret instead (#1175; a page from before it still shows the
// button).
router.post('/alertmanager/apply', requireRecentCode, async (req, res) => {
  const result = await alertmanagerConfig.applyConfig();
  if (result.mode === 'kubernetes') {
    auditLog(req.user.id, null, req.user.email, 'alertmanager_apply:kubernetes', req);
    return res.status(409).json(result);
  }
  auditLog(req.user.id, null, req.user.email,
    `alertmanager_apply:${result.ok ? 'ok' : 'failed'}:${result.error || ''}`, req);
  // 200 even on partial failure (file written, reload failed) — the response
  // carries the diagnostic detail. The UI surfaces it inline regardless, and
  // draws the file's state again from alerting_file (#1649).
  return res.json({ ...result, alerting_file: alertmanagerConfig.alertingFile() });
});

// ── POST /v1/admin/rotate-jwt-secret — invalidate all sessions ───────────────
// Generates a new JWT secret in the DB. All currently issued tokens become
// invalid immediately. Use after suspected token leak or scheduled rotation.
router.post('/rotate-jwt-secret', requireRecentCode, (req, res) => {
  // #1477: kept encrypted under ENCRYPTION_KEY (utils/sessionSecret.js).
  sessionSecret.replace(req.user.email);
  auditLog(req.user.id, null, req.user.email, 'jwt_secret_rotated', req);
  tellOfAction(req, {
    subject: 'the session secret was replaced',
    done: 'the session secret was replaced, which ended every session of every account',
  });
  return res.json({ rotated: true, message: 'JWT secret rotated. All existing sessions are now invalid.' });
});

// ── POST /v1/admin/test-email ────────────────────────────────────────────────
// Sends a small fixed-content email using the current SMTP config so the
// admin can verify end-to-end delivery without going through registration.
// Closes the diagnostic gap that issue #14 surfaced (only way to test SMTP
// was to attempt registration and SSH into the container for the log).
//
// Rate-limited to 6 sends per 5 minutes per admin user — generous for normal
// "configure-and-verify" loops, but blocks turning the endpoint into a small
// outbound spam relay if an admin account is ever compromised.
const testEmailLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 6,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `test-email:${req.user?.id}`,
  message: { status: 429, title: 'Too Many Requests', detail: 'Test-email rate limit: 6 per 5 minutes per admin.' }
});

router.post('/test-email',
  testEmailLimiter,
  // Use express-validator's isEmail() — same library and complexity-bounded
  // regex used everywhere else in this codebase. Avoids the polynomial-ReDoS
  // risk CodeQL flagged on a hand-rolled `[^\s@]+@[^\s@]+\.[^\s@]+` pattern
  // (multiple unbounded quantifiers on overlapping negated classes).
  validate([
    v.body('to').isString().withMessage('"to" is required')
      .isEmail().withMessage('"to" must be a valid email address')
      .isLength({ max: 254 }).withMessage('"to" is too long'),
  ]),
  async (req, res) => {
  const to = String(req.body.to).trim().toLowerCase();

  if (!isSmtpConfigured()) {
    auditLog(req.user.id, null, req.user.email, `test_email:not_configured:${to}`, req);
    return res.status(409).json({
      status: 409, title: 'SMTP Not Configured',
      detail: "SMTP_HOST, SMTP_USER and SMTP_PASS must all be set in the server's environment before sending a test email."
    });
  }

  try {
    const info = await sendTestEmail({ to, requestedBy: req.user.email });
    auditLog(req.user.id, null, req.user.email, `test_email:sent:${to}`, req);
    return res.json({
      ok: true,
      to,
      messageId: info.messageId,
      response:  info.response,
      accepted:  info.accepted,
      rejected:  info.rejected
    });
  } catch (err) {
    // Don't 5xx — this is a diagnostic endpoint and the failure detail is
    // the entire point. Return 200 with ok:false so the UI can surface the
    // specific SMTP error verbatim ("535 Authentication failed", etc.) to
    // the admin trying to debug their config.
    auditLog(req.user.id, null, req.user.email, `test_email:failed:${to}:${err.code || 'UNKNOWN'}`, req);
    return res.json({
      ok: false,
      to,
      error: err.message || String(err),
      code:  err.code || null,
      command: err.command || null,
      responseCode: err.responseCode || null,
      response: err.response || null
    });
  }
});

module.exports = router;
