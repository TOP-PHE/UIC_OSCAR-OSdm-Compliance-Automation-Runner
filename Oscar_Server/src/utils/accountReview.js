// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * accountReview.js — the periodic review of the accounts (#1684), as pure
 * functions over rows: what an administrator looks at once a month or once a
 * quarter, on one page instead of five.
 *
 *   noOrigin                   accounts no line of the audit log says the
 *                              origin of (an invitation, an access request
 *                              confirmed, a first Test Manager, an approval,
 *                              a Company API account made, the bootstrap)
 *   adminsWithoutSecondFactor  active administrators with no second factor
 *   notSignedIn                accounts in use that did not sign in for the
 *                              period asked
 *   waiting                    invitations not taken up, accounts not approved
 *   keys                       read-only API keys and Company API account
 *                              keys that still work and are old, not used, or
 *                              deposited by someone who can no longer use them
 *   roleDiffers                accounts whose role is not the one the latest
 *                              audit line about their role says
 *
 * It reads and changes nothing, and gives nothing an administrator does not
 * already read: the accounts' addresses, roles and dates (Manage Users), the
 * audit log's own lines (Server Activity), and of a key its dates, never its
 * name, its prefix or anything it is checked with.
 *
 * An account is found in the audit log by its address as it is now: one whose
 * address was changed since reads as an account with no origin line.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const PERIODS = Object.freeze([30, 90, 180, 365]);
const DEFAULT_DAYS = 90;
/** A key made longer ago than this is old, whatever its use. */
const OLD_KEY_DAYS = 365;
/** The lines listed behind a count; the count itself is whole. */
const MAX_LINES = 500;

// The lines that say where an account comes from. `role`: where the line says
// the role the account was given (a place among its parts, or the role itself).
const ORIGIN_LINES = Object.freeze({
  user_invited: { role: 1 },
  company_user_invited: { role: 1 },
  access_request_confirmed: { role: 1 },
  access_first_test_manager: { role: 'test_manager' },
  user_approved: { role: 1 },
  company_user_approved: {},
  bootstrap_account_created: { role: 1 },
});
// A Company API account is named by its id, not by an address.
const API_ACCOUNT_LINE = 'api_account_created';
// The lines that say a role changed: <name>:<address>:<before>:<after>.
const ROLE_LINES = Object.freeze(['user_role_changed', 'company_user_role_changed']);
/** Every line name the review reads, for who fetches them. */
const LINE_NAMES = Object.freeze([...Object.keys(ORIGIN_LINES), API_ACCOUNT_LINE, ...ROLE_LINES]);

const KEY_REASONS = Object.freeze(['old', 'never_used', 'not_used_lately', 'depositor']);

/** A date of the database ("2026-12-23 20:00:00", UTC) or an ISO date, as milliseconds; NaN when it is neither. */
function msOf(value) {
  if (typeof value !== 'string' || value === '') return Number.NaN;
  const plain = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value) ? `${value.replace(' ', 'T')}Z` : value;
  return Date.parse(plain);
}

const isoOf = (value) => {
  const ms = msOf(value);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
};

const lower = (text) => String(text || '').toLowerCase();

/** A line's name and parts: "user_invited:a@b.example:test_manager" → { name, parts: [address, role] }. */
function partsOf(eventType) {
  const text = String(eventType || '');
  const cut = text.indexOf(':');
  if (cut < 1) return null;
  return { name: text.slice(0, cut), parts: text.slice(cut + 1).split(':') };
}

function roleSaidBy(name, parts) {
  if (ROLE_LINES.includes(name)) return parts[2] || null;
  const where = ORIGIN_LINES[name]?.role;
  if (typeof where === 'string') return where;
  return typeof where === 'number' ? parts[where] || null : null;
}

/**
 * One audit line as the review reads it, or null when it names no account:
 * whose it is (`key`), whether it says where the account comes from, the role
 * it names if it names one, and what is kept of it.
 */
function lineSaid(line) {
  const read = partsOf(line.event_type);
  if (!read?.parts[0]) return null;
  const ofApiAccount = read.name === API_ACCOUNT_LINE;
  return {
    key: ofApiAccount ? `id:${read.parts[0]}` : lower(read.parts[0]),
    isOrigin: ofApiAccount || Object.hasOwn(ORIGIN_LINES, read.name),
    role: roleSaidBy(read.name, read.parts),
    said: { line: read.name, at: isoOf(line.created_at), by: line.email || null },
  };
}

/**
 * What the audit lines say of the accounts. `lines`: { id, event_type, email,
 * created_at } in the order of their ids. Answers, by address in small
 * letters (by id for a Company API account): the first line that says where
 * the account comes from (`origins`), the latest that says its role
 * (`roles`), and when the first origin line of all was written (`firstAt`).
 */
function readLines(lines) {
  const origins = new Map();
  const roles = new Map();
  let firstAt = null;
  for (const line of lines) {
    const read = lineSaid(line);
    if (read === null) continue;
    if (read.isOrigin) {
      if (!origins.has(read.key)) origins.set(read.key, read.said);
      // The first origin line whose time reads.
      firstAt ??= read.said.at;
    }
    if (read.role) roles.set(read.key, { ...read.said, role: read.role });
  }
  return { origins, roles, firstAt };
}

const keyOfUser = (user, isApiAccount) => (isApiAccount ? `id:${user.id}` : lower(user.email));

function accountOf(user, normalizeRole) {
  return {
    id: user.id, email: user.email, role: normalizeRole(user.role), status: user.status || 'active',
    company: user.company_name || null, createdAt: isoOf(user.created_at),
  };
}

/** A list cut to what is listed, with its whole count. */
function listed(items) {
  return { count: items.length, lines: items.slice(0, MAX_LINES), cut: items.length > MAX_LINES };
}

function withoutOrigin(users, read, { normalizeRole, isApiAccount }) {
  const found = [];
  for (const user of users) {
    if (read.origins.has(keyOfUser(user, isApiAccount(user)))) continue;
    const made = msOf(user.created_at);
    // Made before the audit log wrote any origin line: nothing could say it.
    const before = read.firstAt === null || (!Number.isNaN(made) && made < Date.parse(read.firstAt));
    found.push({ ...accountOf(user, normalizeRole), beforeFirstLine: before });
  }
  return found;
}

function staleSignIns(users, lastSignIn, { nowMs, days, normalizeRole, isApiAccount }) {
  const limit = nowMs - days * DAY_MS;
  const found = [];
  for (const user of users) {
    if (isApiAccount(user) || (user.status || 'active') !== 'active' || user.invited_until) continue;
    const last = msOf(lastSignIn.get(user.id));
    const since = Number.isNaN(last) ? msOf(user.created_at) : last;
    if (Number.isNaN(since) || since >= limit) continue;
    found.push({ ...accountOf(user, normalizeRole), lastSignInAt: Number.isNaN(last) ? null : new Date(last).toISOString() });
  }
  return found;
}

// A Company API account is never invited nor waiting for an approval: none can be listed here.
function waitingAccounts(users, { nowMs, normalizeRole }) {
  const found = [];
  for (const user of users) {
    if (user.status === 'pending') {
      found.push({ ...accountOf(user, normalizeRole), kind: 'not_approved', until: null });
    } else if (user.invited_until) {
      const until = msOf(user.invited_until);
      found.push({ ...accountOf(user, normalizeRole), kind: until < nowMs ? 'invitation_expired' : 'invited', until: isoOf(user.invited_until) });
    }
  }
  return found;
}

function administratorsWithoutFactor(users, lastSignIn, { normalizeRole }) {
  return users
    .filter((user) => normalizeRole(user.role) === 'administrator' && (user.status || 'active') === 'active' && !user.mfa_enabled_at)
    .map((user) => ({ ...accountOf(user, normalizeRole), invited: Boolean(user.invited_until), lastSignInAt: isoOf(lastSignIn.get(user.id)) }));
}

function rolesThatDiffer(users, read, { normalizeRole, isApiAccount }) {
  const found = [];
  for (const user of users) {
    if (isApiAccount(user)) continue;
    const said = read.roles.get(lower(user.email));
    if (!said || normalizeRole(said.role) === normalizeRole(user.role)) continue;
    found.push({ ...accountOf(user, normalizeRole), lineRole: normalizeRole(said.role), line: said.line, lineAt: said.at, lineBy: said.by });
  }
  return found;
}

/** Why a key that still works is worth a look: the reasons, in the order of KEY_REASONS. */
function keyReasons(key, { nowMs, days, depositorStands }) {
  const made = msOf(key.created_at);
  const used = msOf(key.last_used_at);
  const limit = nowMs - days * DAY_MS;
  const reasons = [];
  if (!Number.isNaN(made) && made < nowMs - OLD_KEY_DAYS * DAY_MS) reasons.push('old');
  if (Number.isNaN(used)) {
    if (!Number.isNaN(made) && made < limit) reasons.push('never_used');
  } else if (used < limit) {
    reasons.push('not_used_lately');
  }
  if (!depositorStands(key.created_by, key.company_id)) reasons.push('depositor');
  return reasons;
}

/**
 * The keys that still work and are worth a look. `apiKeys`: rows of api_key;
 * `accountKeys`: rows of api_account_key with their account's `suspended_at`.
 * A key that no longer works (revoked, expired, its account suspended) is
 * left out: there is nothing to do about it.
 */
function keysToLookAt({ apiKeys, accountKeys }, options) {
  const { nowMs } = options;
  const found = [];
  const add = (kind, key, extra) => {
    const reasons = keyReasons(key, options);
    if (reasons.length === 0) return;
    found.push({
      kind, id: String(key.id).slice(0, 8), company: key.company_name || null, depositedBy: key.depositor_email || null,
      createdAt: isoOf(key.created_at), lastUsedAt: isoOf(key.last_used_at), ...extra, reasons,
    });
  };
  for (const key of apiKeys) {
    // A key whose end does not read is not one that works.
    const ends = msOf(key.expires_at);
    if (key.revoked_at || Number.isNaN(ends) || ends <= nowMs) continue;
    add('api_key', key, { expiresAt: isoOf(key.expires_at), account: null });
  }
  for (const key of accountKeys) {
    if (key.revoked_at || key.suspended_at) continue;
    add('account_key', key, { expiresAt: null, account: String(key.user_id).slice(0, 8) });
  }
  return found;
}

/**
 * The review. `rows`: { users, lines, signIns: [{ user_id, at }], apiKeys,
 * accountKeys }; `options`: { nowMs, days, normalizeRole, isApiAccount(user),
 * depositorStands(userId, companyId) }.
 */
function reviewOf(rows, options) {
  const days = PERIODS.includes(options.days) ? options.days : DEFAULT_DAYS;
  const settings = { ...options, days };
  const read = readLines(rows.lines);
  const lastSignIn = new Map(rows.signIns.map((row) => [row.user_id, row.at]));
  const without = withoutOrigin(rows.users, read, settings);
  const sections = {
    noOrigin: listed(without.filter((account) => !account.beforeFirstLine)),
    noOriginBefore: listed(without.filter((account) => account.beforeFirstLine)),
    adminsWithoutSecondFactor: listed(administratorsWithoutFactor(rows.users, lastSignIn, settings)),
    notSignedIn: listed(staleSignIns(rows.users, lastSignIn, settings)),
    waiting: listed(waitingAccounts(rows.users, settings)),
    keys: listed(keysToLookAt(rows, settings)),
    roleDiffers: listed(rolesThatDiffer(rows.users, read, settings)),
  };
  const counts = Object.fromEntries(Object.entries(sections).map(([name, section]) => [name, section.count]));
  return {
    generatedAt: new Date(options.nowMs).toISOString(), days, oldKeyDays: OLD_KEY_DAYS, accounts: rows.users.length,
    firstOriginLineAt: read.firstAt, counts, ...sections,
  };
}

module.exports = {
  reviewOf, readLines, partsOf, keyReasons, msOf,
  PERIODS, DEFAULT_DAYS, OLD_KEY_DAYS, MAX_LINES, ORIGIN_LINES, API_ACCOUNT_LINE, ROLE_LINES, LINE_NAMES, KEY_REASONS,
};
