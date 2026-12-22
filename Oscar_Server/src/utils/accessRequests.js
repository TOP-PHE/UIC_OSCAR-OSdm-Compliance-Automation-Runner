// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * Access to OSCAR is asked, checked twice, then given (maintainer decision,
 * 2026-11-05). No list of companies is ever shown to a visitor.
 *
 *   1. A visitor asks: name, e-mail and the company they work for, typed.
 *      The answer is the same whatever exists (no company, no e-mail told).
 *   2. They confirm their e-mail with the link sent to it: state "verified".
 *   3. An administrator places the request in a company (state "assigned"),
 *      or refuses it. The administrator alone gives access only to the first
 *      Test Manager of a company that has none (it creates the first one).
 *   4. A Test Manager of that company confirms it, as a tester or a Test
 *      Manager, or refuses it.
 *   5. The account is made with no usable password, and the person receives a
 *      link to choose theirs: nobody else ever knows it.
 *
 * Rows are access_request (migration 49): one open request per e-mail. A
 * refused request is deleted (the audit log keeps the decision).
 */

const crypto = require('node:crypto');
const bcrypt = require('bcrypt');
const { get, all, run, transaction } = require('../db/db');
const { keptToken } = require('./linkTokens');
const log = require('./logger').child({ module: 'access-requests' });

const VERIFY_HOURS = 24;
const ACTIVATION_HOURS = 72;
const VERIFY_MAILS_PER_DAY = 3;
const VERIFY_MAIL_WINDOW_SECONDS = 24 * 60 * 60;
const ROLES = new Set(['company_user', 'test_manager']);

const hoursFromNow = h => new Date(Date.now() + h * 3600 * 1000).toISOString();
const appUrl = () => (process.env.APP_URL || 'http://localhost:3001').replace(/\/$/, '');

function clean(text, max) {
  return String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

// The confirmation e-mails an address is sent while its request is not
// confirmed (#1497): three in 24 hours, counted on the request.
function mailsSentOf(row, now) {
  const since = Number(row?.mails_since) || 0;
  if (!row || !since || now - since >= VERIFY_MAIL_WINDOW_SECONDS) return { mails: 0, since: now };
  return { mails: Number(row.mails) || 0, since };
}

/**
 * Step 1. Returns { token } when a link is to be sent, or null when nothing
 * is: the e-mail already has an account, a request for it is confirmed, or
 * the address was sent its three e-mails of the day. The caller answers the
 * same in every case.
 *
 * A request already confirmed is not replaced (1.11.480): the form cannot
 * undo someone's request. One that is not confirmed gives way to what is
 * typed now (#1497): whoever reads the mailbox owns it, and the page of the
 * link shows what is being confirmed. Before, a first request typed by
 * anyone held the address for a day. The e-mails stay bounded per address,
 * so the form still cannot flood one: past the third of the day nothing is
 * sent, and the last link sent stands for what was typed last.
 */
function createRequest({ email, name, company }) {
  const lowerEmail = String(email).toLowerCase().trim();
  // An invitation never taken up does not hold its address: its owner may
  // ask. The account goes when they confirm the address (verifyRequest()),
  // not here, where anyone types any address.
  if (get('SELECT id FROM users WHERE email = ?', [lowerEmail]) && !lapsedInvitation(lowerEmail)) return null;
  const row = get('SELECT id, state, token_expires_at, mails, mails_since FROM access_request WHERE email = ?', [lowerEmail]);
  if (row && row.state !== 'unverified') return null;
  const now = Math.floor(Date.now() / 1000);
  const open = stillOpen(row);
  const sent = open ? mailsSentOf(row, now) : { mails: 0, since: now };
  if (open && sent.mails >= VERIFY_MAILS_PER_DAY) {
    run('UPDATE access_request SET full_name = ?, company_text = ? WHERE id = ?', [clean(name, 120), clean(company, 160), row.id]);
    return null;
  }
  const token = crypto.randomUUID();
  transaction(() => {
    run('DELETE FROM access_request WHERE email = ?', [lowerEmail]);
    run(`INSERT INTO access_request (id, email, full_name, company_text, token, token_expires_at, state, mails, mails_since)
         VALUES (?, ?, ?, ?, ?, ?, 'unverified', ?, ?)`,
      [crypto.randomUUID(), lowerEmail, clean(name, 120), clean(company, 160), keptToken(token), hoursFromNow(VERIFY_HOURS),
        sent.mails + 1, sent.since]);
  });
  return { token, url: `${appUrl()}/verify-email.html?token=${token}` };
}

/** The request of a link that could not be sent goes: its address may ask again. */
function dropUnsent(token) {
  run(`DELETE FROM access_request WHERE token = ? AND state = 'unverified'`, [keptToken(token)]);
}

// A request that holds its address: confirmed, or a link not expired yet.
function stillOpen(row) {
  if (!row) return false;
  if (row.state !== 'unverified') return true;
  return !row.token_expires_at || new Date(row.token_expires_at) > new Date();
}

/** The request a verification link stands for, or { status, detail }. */
function requestOfToken(token) {
  const row = get(`SELECT * FROM access_request WHERE token = ? AND state = 'unverified'`, [keptToken(token)]);
  if (!row) return { status: 404, detail: 'Invalid or already used confirmation link.' };
  if (new Date(row.token_expires_at) < new Date()) {
    run('DELETE FROM access_request WHERE id = ?', [row.id]);
    return { status: 410, detail: 'This confirmation link has expired (24h limit). Please ask again.' };
  }
  return { row };
}

/** Step 2: the e-mail is confirmed; the request waits for an administrator. */
function verifyRequest(token, from = null) {
  const found = requestOfToken(token);
  if (!found.row) return found;
  // The address is its owner's from here: an invitation they never took up goes.
  dropLapsedInvitation(found.row.email, null, from);
  run(`UPDATE access_request SET state = 'verified', verified_at = datetime('now'), token = NULL, token_expires_at = NULL
       WHERE id = ?`, [found.row.id]);
  return { row: get('SELECT * FROM access_request WHERE id = ?', [found.row.id]) };
}

/** Requests waiting for an administrator or a Test Manager, as a view. */
function viewOf(row) {
  return {
    id: row.id,
    email: row.email,
    name: row.full_name,
    company_typed: row.company_text,
    state: row.state,
    verified_at: row.verified_at,
    company_id: row.company_id || null,
    company_name: row.company_name || null,
    assigned_at: row.assigned_at || null,
    // An address not confirmed yet: shown to the administrator, who can only
    // refuse it, with the time its confirmation link runs out.
    link_expires_at: row.state === 'unverified' ? row.token_expires_at : null,
  };
}

function waitingRequests() {
  return all(`SELECT r.*, c.name AS company_name FROM access_request r
                LEFT JOIN companies c ON c.id = r.company_id
               WHERE r.state IN ('verified', 'assigned', 'unverified')
               ORDER BY r.state = 'unverified', r.verified_at, r.created_at`).map(viewOf);
}

function requestsOfCompany(companyId) {
  return all(`SELECT r.*, c.name AS company_name FROM access_request r
                JOIN companies c ON c.id = r.company_id
               WHERE r.state = 'assigned' AND r.company_id = ?
               ORDER BY r.assigned_at`, [companyId]).map(viewOf);
}

// An account its owner uses: active, with a password its owner chose. One
// made by invitation keeps `invited_until` until that password is chosen
// (migration 72): until then it is nobody's yet. It counts for no rule on
// who a company's Test Managers are, and receives no notice sent to them or
// to the administrators.
const IN_USE_SQL = `status = 'active' AND invited_until IS NULL`;

function activeTestManagers(companyId) {
  return all(`SELECT id, email FROM users WHERE company_id = ? AND role = 'test_manager' AND ${IN_USE_SQL}`, [companyId]);
}

/** True where a Test Manager was invited to the company and has not chosen a password yet. */
function awaitsTestManager(companyId) {
  return Boolean(get(`SELECT 1 AS x FROM users WHERE company_id = ? AND role = 'test_manager' AND status = 'active' AND invited_until IS NOT NULL LIMIT 1`, [companyId]));
}

/** What the administrator is answered where the company's invited Test Manager has not come yet. */
const awaitedDetail = companyName => `${companyName}'s Test Manager was invited and has not chosen a password yet: nobody can confirm who joins the company until then. Send the invitation again from Manage Users, or delete that account to invite someone else.`;

/**
 * Makes the account, with no usable password, and the link that lets its
 * owner choose one. Returns { user, activationUrl }.
 */
async function activate(request, companyId, role) {
  return invite({ email: request.email, companyId, role }, () => run('DELETE FROM access_request WHERE id = ?', [request.id]));
}

/**
 * An invitation never taken up: the account of an address whose link ran out
 * before its owner chose a password ({ id, company_id }), or null. An
 * account's `invited_until` is the time its invitation's link runs out; the
 * password chosen with any link clears it (routes/auth.js).
 */
function lapsedInvitation(email) {
  const lowerEmail = String(email).toLowerCase().trim();
  return get('SELECT id, company_id FROM users WHERE email = ? AND invited_until IS NOT NULL AND invited_until < ?',
    [lowerEmail, new Date().toISOString()]) || null;
}

/**
 * A link sent again by an administrator or a Test Manager keeps an
 * invitation not taken up yet going until that link runs out. A link asked
 * from the public form does not: anyone types any address there.
 */
function keepInvitationUntil(userId, until) {
  run('UPDATE users SET invited_until = ? WHERE id = ? AND invited_until IS NOT NULL AND invited_until < ?', [until, userId, until]);
}

/**
 * An invitation never taken up does not hold its address: the account, which
 * nobody ever signed in to, goes when the address is invited again, placed
 * in a company, or confirmed by its owner. `by` is who asks ({ id, email }),
 * for the audit line; none when the owner confirms. `from` is the request
 * it is asked in, for that line's address and browser (#1656). Returns true
 * when an account went.
 */
function dropLapsedInvitation(email, by = null, from = null) {
  const lapsed = lapsedInvitation(email);
  if (!lapsed) return false;
  const lowerEmail = String(email).toLowerCase().trim();
  require('./userDeletion').deleteUserAccount(lapsed.id);
  // Required here: helpers/shared.js loads this module's callers.
  require('../api/helpers/shared').auditLog(by?.id || null, lapsed.company_id, by?.email || lowerEmail, `invitation_lapsed:${lowerEmail}`, from);
  return true;
}

/**
 * An account made by invitation: no usable password, and a link (72 hours,
 * once) for its owner to choose one. Nobody else ever knows the password.
 * `also` runs in the same transaction. Returns { user, activationUrl }.
 */
async function invite({ email, companyId, role }, also = () => {}) {
  const lowerEmail = String(email).toLowerCase().trim();
  const unusable = await bcrypt.hash(crypto.randomBytes(32).toString('base64'), 12);
  const userId = crypto.randomUUID();
  const token = crypto.randomUUID();
  transaction(() => {
    const until = hoursFromNow(ACTIVATION_HOURS);
    run(`INSERT INTO users (id, company_id, email, password_hash, role, status, invited_until) VALUES (?, ?, ?, ?, ?, 'active', ?)`,
      [userId, companyId, lowerEmail, unusable, role, until]);
    // welcome = 1 (#1497): the link of an invitation, which a password reset
    // asked from the public form does not undo.
    run('INSERT INTO password_reset_tokens (id, user_id, token, expires_at, requested_ip, welcome) VALUES (?, ?, ?, ?, NULL, 1)',
      [crypto.randomUUID(), userId, keptToken(token), until]);
    also();
  });
  return { user: { id: userId, email: lowerEmail, role }, activationUrl: `${appUrl()}/reset-password.html?token=${token}&welcome=1` };
}

// The tables that hold something of a company: its people, what they wrote
// and what their runs left. A table with a company_id is named here or in
// NOT_HELD, and a column that names a company under another name in HELD_BY:
// new-company.test.js reads the schema's links to companies(id) and fails
// for one that is in none of the three.
const HELD_IN = Object.freeze([
  'users', 'runs', 'test_frameworks', 'test_resources', 'finding',
  'ai_access_request', 'ai_analysis', 'ai_config', 'ai_setup',
  'api_account', 'api_account_key', 'api_key',
  'checklist_import', 'provider_checklist', 'coverage_report', 'finding_suggestion',
  'places_cache', 'provider_access',
  'report_comparisons', 'report_templates',
  'run_assertions', 'run_batch', 'run_requests', 'run_selections', 'run_share', 'run_suites',
  'test_request', 'test_suite', 'tester_credentials',
]);
// What names a company without being its own: the requests to join it and
// the history of sign-ins and of security events.
const NOT_HELD = Object.freeze(['access_request', 'auth_events', 'security_event']);
// What names a company under another column, and is its own all the same:
// its providers, companies of their own with their runs, data files and
// findings (#1460), and the "Operated by" links of providers (#901), which
// let the company that operates one read the runs shared with it.
const HELD_BY = Object.freeze([
  Object.freeze(['companies', 'parent_id']),
  Object.freeze(['provider_operator', 'operator_id']),
  Object.freeze(['provider_operator', 'provider_id']),
]);
// What its people put on the company's own row: the data file, the endpoint,
// the headers sent with it, the credentials an earlier version kept there,
// and the link code another company types to name it (#1491).
const HELD_ON_ROW = Object.freeze([
  'datafile_path', 'api_base', 'extra_headers', 'token_url',
  'access_token_enc', 'client_id_enc', 'client_secret_enc',
  'subscription_key_enc', 'oauth_extra_enc', 'oauth_custom_template', 'cached_token_enc',
  'link_code',
]);
const HELD_SQL = [...HELD_IN.map(table => [table, 'company_id']), ...HELD_BY]
  .map(([table, column]) => `SELECT 1 AS x FROM ${table} WHERE ${column} = ? LIMIT 1`);
const ROW_SQL = `SELECT ${HELD_ON_ROW.join(', ')} FROM companies WHERE id = ?`;

/**
 * A company nobody uses yet: it holds nothing. No user, no test data, no
 * endpoint or header of its own, nothing a run left, no provider, no link
 * with another company. Only there may the administrator alone bring in a
 * Test Manager: what a company holds is for the people its own Test Managers
 * let in.
 */
function isNewCompany(companyId) {
  if (HELD_SQL.some(sql => get(sql, [companyId]))) return false;
  const row = get(ROW_SQL, [companyId]);
  return !row || HELD_ON_ROW.every(name => row[name] === null || row[name] === '');
}

/** A link to choose a new password, sent to the account's own address only. */
function sendPasswordReset(user) {
  // A Company API account (#1342) has no password: no link is made for it.
  const stored = get('SELECT role FROM users WHERE id = ?', [user.id]);
  if (stored?.role === 'api_client') return;
  const token = crypto.randomUUID();
  const until = hoursFromNow(24);
  run('DELETE FROM password_reset_tokens WHERE user_id = ?', [user.id]);
  run('INSERT INTO password_reset_tokens (id, user_id, token, expires_at, requested_ip) VALUES (?, ?, ?, ?, NULL)',
    [crypto.randomUUID(), user.id, keptToken(token), until]);
  keepInvitationUntil(user.id, until);
  const resetUrl = `${appUrl()}/reset-password.html?token=${token}`;
  const { sendPasswordResetEmail } = require('./mailer');
  Promise.resolve()
    .then(() => sendPasswordResetEmail({ to: user.email, resetUrl }))
    .catch(err => log.error({ err: err.message }, 'password-reset e-mail not sent'));
}

/**
 * The administrator places someone in a company that has a Test Manager:
 * an access request the company's Test Manager confirms, as if the person
 * had asked. Returns the request.
 */
function placeInCompany(email, company) {
  const lowerEmail = String(email).toLowerCase().trim();
  const id = crypto.randomUUID();
  transaction(() => {
    run('DELETE FROM access_request WHERE email = ?', [lowerEmail]);
    run(`INSERT INTO access_request (id, email, full_name, company_text, state, verified_at, company_id, assigned_at)
         VALUES (?, ?, '', ?, 'assigned', datetime('now'), ?, datetime('now'))`, [id, lowerEmail, company.name, company.id]);
  });
  return get('SELECT * FROM access_request WHERE id = ?', [id]);
}

/**
 * Step 3, the administrator: place a verified (or already placed) request in
 * a top-level company. A company with no active Test Manager gets its first
 * one here, and only when the administrator says so (firstTestManager).
 * Returns { assigned } | { activated } | { status, detail }.
 */
async function assignRequest(id, companyId, { firstTestManager = false, by = null, from = null } = {}) {
  const request = get(`SELECT * FROM access_request WHERE id = ? AND state IN ('verified', 'assigned')`, [id]);
  if (!request) return { status: 404, detail: 'Request not found.' };
  const company = get('SELECT id, name, slug, parent_id FROM companies WHERE id = ?', [companyId]);
  const { PLATFORM_SLUG } = require('../api/helpers/shared');
  if (!company || company.parent_id || company.slug === PLATFORM_SLUG) {
    return { status: 400, detail: 'Choose a company (not a provider, not the platform).' };
  }
  dropLapsedInvitation(request.email, by, from);
  if (get('SELECT id FROM users WHERE email = ?', [request.email])) {
    run('DELETE FROM access_request WHERE id = ?', [id]);
    return { status: 409, detail: 'This e-mail already has an account.' };
  }
  const managers = activeTestManagers(company.id);
  if (managers.length === 0) {
    if (awaitsTestManager(company.id)) return { status: 409, detail: awaitedDetail(company.name) };
    if (!isNewCompany(company.id)) {
      return { status: 409, detail: `${company.name} has no active Test Manager but is not a new company (it has users, test data, an endpoint or a link with another company): name one of its users Test Manager first.` };
    }
    if (!firstTestManager) {
      return { status: 409, detail: `${company.name} has no Test Manager: confirming makes this person its first Test Manager.`, needsFirstTestManager: true };
    }
    const done = await activate(request, company.id, 'test_manager');
    return { activated: true, company, ...done };
  }
  run(`UPDATE access_request SET state = 'assigned', company_id = ?, assigned_at = datetime('now') WHERE id = ?`, [company.id, id]);
  return { assigned: true, company, request, managers };
}

/** Step 4, a Test Manager of the request's company. */
async function confirmRequest(id, companyId, role, by = null, from = null) {
  if (!ROLES.has(role)) return { status: 400, detail: 'role must be company_user or test_manager.' };
  const request = get(`SELECT * FROM access_request WHERE id = ? AND state = 'assigned' AND company_id = ?`, [id, companyId]);
  if (!request) return { status: 404, detail: 'Request not found.' };
  dropLapsedInvitation(request.email, by, from);
  if (get('SELECT id FROM users WHERE email = ?', [request.email])) {
    run('DELETE FROM access_request WHERE id = ?', [id]);
    return { status: 409, detail: 'This e-mail already has an account.' };
  }
  return activate(request, companyId, role);
}

/** A refusal, by the administrator (any waiting request) or a Test Manager (theirs). */
function refuseRequest(id, companyId = null) {
  const request = companyId
    ? get(`SELECT * FROM access_request WHERE id = ? AND state = 'assigned' AND company_id = ?`, [id, companyId])
    : get(`SELECT * FROM access_request WHERE id = ? AND state IN ('verified', 'assigned', 'unverified')`, [id]);
  if (!request) return { status: 404, detail: 'Request not found.' };
  run('DELETE FROM access_request WHERE id = ?', [id]);
  return { request };
}

/** Sends a notice without holding the answer; a failure is logged only. */
function notify(kind, message) {
  const { sendAccessNotice } = require('./mailer');
  Promise.resolve()
    .then(() => sendAccessNotice(message))
    .catch(err => log.error({ err: err.message, kind }, 'access-request notice not sent'));
}

function administratorEmails() {
  return all(`SELECT email FROM users WHERE role = 'administrator' AND ${IN_USE_SQL}`).map(r => r.email);
}

const manageUsersUrl = () => `${appUrl()}/admin.html?tab=users`;
const who = r => `${r.full_name || r.email} (${r.email})`;

/** The administrators are told a confirmed request waits to be placed. */
function noticeVerified(request) {
  const to = administratorEmails();
  if (to.length === 0) return;
  notify('to_administrators', {
    to,
    subject: 'OSCAR — An access request to place',
    heading: 'An access request is waiting',
    lines: [`${who(request)} asks for access and names the company "${request.company_text}".`,
      'Place it in a company, or refuse it, from Manage Users.'],
    url: manageUsersUrl(),
  });
}

/** The company's Test Managers are told a request waits for them. */
function noticeAssigned(request, company, managers) {
  notify('to_test_managers', {
    to: managers.map(m => m.email),
    subject: `OSCAR — An access request for ${company.name}`,
    heading: 'An access request is waiting for you',
    lines: [`${who(request)} asks to join ${company.name}.`,
      'Confirm it, as a tester or a Test Manager, or refuse it, from Manage Users.'],
    url: manageUsersUrl(),
  });
}

/** The person receives the link to choose their password. */
function noticeActivated(user, companyName, activationUrl) {
  const as = user.role === 'test_manager' ? 'a Test Manager' : 'a tester';
  notify('activation', {
    to: user.email,
    subject: 'OSCAR — Your access is ready',
    heading: 'Your access to OSCAR is ready',
    lines: [`You can now use OSCAR for ${companyName}, as ${as}.`,
      `Choose your password with the link below (valid ${ACTIVATION_HOURS} hours, once).`],
    url: activationUrl,
  });
}

function noticeRefused(request) {
  notify('refusal', {
    to: request.email,
    subject: 'OSCAR — Your access request',
    heading: 'Your access request was not accepted',
    lines: ['Your request for access to OSCAR was not accepted. If you think this is a mistake, contact the person who invited you to OSCAR.'],
  });
}

module.exports = {
  createRequest, dropUnsent, requestOfToken, verifyRequest, waitingRequests, requestsOfCompany,
  assignRequest, confirmRequest, refuseRequest, activeTestManagers, awaitsTestManager, awaitedDetail, IN_USE_SQL,
  invite, lapsedInvitation, dropLapsedInvitation, keepInvitationUntil, isNewCompany, HELD_IN, NOT_HELD, HELD_BY, HELD_ON_ROW, sendPasswordReset, placeInCompany,
  noticeVerified, noticeAssigned, noticeActivated, noticeRefused,
  VERIFY_HOURS, ACTIVATION_HOURS, VERIFY_MAILS_PER_DAY,
};
