// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * admin-account-review.js — /v1/admin/account-review (#1684): the periodic
 * review of the accounts on one answer. Administrators only.
 *
 * It reads and changes nothing: no account, no key, no line. The rules are
 * utils/accountReview.js; this file fetches the rows and answers. Each
 * reading is a line of the audit log (`account_review_read:<days>d`): the
 * page shows at once what is weak in the accounts, and who read it is worth
 * knowing.
 */

const express = require('express');
const rateLimit = require('express-rate-limit');

const { all } = require('../../db/db');
const { requireAuth, requireRole, normalizeRole } = require('../middleware/auth');
const { isApiAccountRole } = require('../../utils/apiAccounts');
const { depositorStands } = require('../helpers/keyDepositor');
const { auditLog } = require('../helpers/shared');
const Review = require('../../utils/accountReview');

const router = express.Router();

// The review reads every account and every origin line: a few a minute are enough.
const reviewLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { status: 429, title: 'Too Many Requests', detail: 'The review of the accounts was read several times in the last minute. Wait a moment.' },
});

/** The audit lines of one name: every line that starts with "<name>:" (";" is the character after ":"). */
function linesNamed(name) {
  return all('SELECT id, event_type, email, created_at FROM auth_events WHERE event_type >= ? AND event_type < ?', [`${name}:`, `${name};`]);
}

function rowsOfReview() {
  const users = all(
    `SELECT u.id, u.email, u.role, u.status, u.company_id, u.created_at, u.mfa_enabled_at, u.invited_until, c.name AS company_name
       FROM users u JOIN companies c ON c.id = u.company_id
      ORDER BY u.created_at, u.id`);
  const lines = Review.LINE_NAMES.flatMap(linesNamed).sort((a, b) => a.id - b.id);
  const signIns = all(
    `SELECT user_id, MAX(created_at) AS at FROM auth_events
      WHERE event_type = 'login_success' AND user_id IS NOT NULL GROUP BY user_id`);
  const apiKeys = all(
    `SELECT k.id, k.company_id, k.created_by, k.created_at, k.expires_at, k.last_used_at, k.revoked_at,
            c.name AS company_name, u.email AS depositor_email
       FROM api_key k JOIN companies c ON c.id = k.company_id LEFT JOIN users u ON u.id = k.created_by
      ORDER BY k.created_at, k.id`);
  const accountKeys = all(
    `SELECT k.id, k.user_id, k.company_id, k.created_by, k.created_at, k.last_used_at, k.revoked_at, a.suspended_at,
            c.name AS company_name, u.email AS depositor_email
       FROM api_account_key k JOIN companies c ON c.id = k.company_id
       LEFT JOIN api_account a ON a.user_id = k.user_id LEFT JOIN users u ON u.id = k.created_by
      ORDER BY k.created_at, k.id`);
  return { users, lines, signIns, apiKeys, accountKeys };
}

/** The period asked: one of the periods offered, the default when none is asked, null when it is another. */
function daysAsked(value) {
  if (value === undefined) return Review.DEFAULT_DAYS;
  const days = typeof value === 'string' && /^\d{1,3}$/.test(value) ? Number(value) : Number.NaN;
  return Review.PERIODS.includes(days) ? days : null;
}

router.get('/', reviewLimiter, requireAuth, requireRole('administrator'), (req, res) => {
  res.set('Cache-Control', 'no-store');
  const days = daysAsked(req.query.days);
  if (days === null) {
    return res.status(400).json({ status: 400, title: 'Bad Request', detail: `days is one of ${Review.PERIODS.join(', ')}.` });
  }
  const review = Review.reviewOf(rowsOfReview(), {
    nowMs: Date.now(),
    days,
    normalizeRole,
    isApiAccount: (user) => isApiAccountRole(normalizeRole(user.role)),
    depositorStands,
  });
  auditLog(req.user.id, null, req.user.email, `account_review_read:${days}d`, req);
  return res.json(review);
});

module.exports = router;
module.exports.daysAsked = daysAsked;
