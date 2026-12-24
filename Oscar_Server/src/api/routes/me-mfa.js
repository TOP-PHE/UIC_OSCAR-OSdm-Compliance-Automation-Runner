// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * me-mfa.js — an account's own second factor (#1414).
 *
 * GET    /v1/me/mfa          — { enabled, required, enabled_at }
 * POST   /v1/me/mfa/setup    — { password } → { secret, otpauth_uri, qr }
 * POST   /v1/me/mfa/confirm  — { code } → the factor is on; a new session
 * DELETE /v1/me/mfa          — { password, code } → the factor is off; a new session
 * POST   /v1/me/mfa/code     — { code } → good for the sensitive actions of the next ten minutes (#1695)
 *
 * Any signed-in account; an administrator's or a certifier's factor is
 * required, so it cannot be turned off here (another administrator resets
 * it). Turning the factor on
 * or off ends every session of the account, and the answer carries the new
 * one (cookie and token), as a sign-in does. A wrong password or code is a
 * 403, never a 401: the pages read a 401 as a session that ended.
 */

const express = require('express');
const bcrypt = require('bcrypt');
const rateLimit = require('express-rate-limit');
const { get } = require('../../db/db');
const { requireAuth } = require('../middleware/auth');
const { validate, v } = require('../middleware/validate');
const Mfa = require('../helpers/mfa');
const LoginLock = require('../helpers/loginLock');
const KnownBrowsers = require('../helpers/knownBrowsers');
const RecentCode = require('../../utils/recentCode');
const { issueSession, logUserEvent } = require('../helpers/sessions');

const router = express.Router();

// Per address, with the sign-in's setting (AUTH_RATE_LIMIT_MAX, 50 by default).
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: Number.parseInt(process.env.AUTH_RATE_LIMIT_MAX || '50', 10),
  standardHeaders: true,
  legacyHeaders: false,
  message: { status: 429, title: 'Too Many Requests', detail: 'Too many attempts. Please try again later.' }
});

const password = v.body('password').isString().withMessage('password is required').isLength({ min: 1, max: 200 }).withMessage('password length 1–200 chars');
const code = v.body('code').isString().withMessage('code is required').isLength({ max: 20 }).withMessage('code is too long');

const userRow = id => get('SELECT * FROM users WHERE id = ?', [id]);
const problem = (res, status, detail, headers = {}) => res.status(status).set(headers).json({
  status, title: { 400: 'Bad Request', 403: 'Forbidden', 409: 'Conflict', 429: 'Too Many Requests' }[status], detail });
// A code refused. The wrong one that starts a pause of the codes (#1493), or
// the one of a series typed a few at a time, tells the owner, as at the
// sign-in.
const refuse = (req, res, row, result, browser) => {
  Mfa.tellOf(result, row, { browser, log: (event) => logUserEvent(req, row, event) });
  const [status, detail, headers] = Mfa.refusalOf(result);
  return problem(res, status, detail, headers);
};

// The browser a code comes from, as the account knows it (#1487, #1493).
const browserOf = (req, row) => KnownBrowsers.of(req, String(row.email).toLowerCase());

router.get('/', limiter, requireAuth, (req, res) => {
  res.json(Mfa.stateOf(userRow(req.user.id), req.user.role));
});

// The account's password, checked as the sign-in checks it (#1421): a wrong
// one counts for the pause of the address's sign-in, and while the address
// is paused nothing is compared. It goes on the count the sign-in would use
// from this browser (#1487): the browser's own when it is known for the
// account. Answers the refusal, or null when the password is right.
async function passwordRefusal(req, res, row) {
  const address = String(row.email).toLowerCase();
  const browser = KnownBrowsers.of(req, address);
  const wait = LoginLock.beginAttempt(address, { browser });
  if (wait) return LoginLock.lockedAnswer(res, wait);
  const right = await bcrypt.compare(req.body.password, row.password_hash);
  const { lockedNow, toldNow } = LoginLock.finishAttempt(address, right, { browser });
  if (right) return null;
  if (toldNow) {
    logUserEvent(req, row, 'login_wrong_series');
    LoginLock.tellOwnerOfSeries(row, { browser });
  }
  if (!lockedNow) return problem(res, 403, 'That password is not right.');
  logUserEvent(req, row, `login_locked:${lockedNow}s`);
  LoginLock.tellOwner(row, lockedNow, { browser });
  return LoginLock.lockedAnswer(res, lockedNow);
}

router.post('/setup', limiter, requireAuth, validate([password]), async (req, res) => {
  const row = userRow(req.user.id);
  if (Mfa.isOn(row)) return problem(res, 409, 'Two-factor authentication is already on.');
  if (await passwordRefusal(req, res, row)) return undefined;
  logUserEvent(req, row, 'mfa_setup_started');
  return res.json(Mfa.startSetup(row));
});

router.post('/confirm', limiter, requireAuth, validate([code]), (req, res) => {
  const row = userRow(req.user.id);
  if (Mfa.isOn(row)) return problem(res, 409, 'Two-factor authentication is already on.');
  const browser = browserOf(req, row);
  const result = Mfa.confirmSetup(row.id, req.body.code, { browser });
  if (!result.ok) return refuse(req, res, row, result, browser);
  const session = renewedSession(req, res, row.id, { mfa: true, eventType: 'mfa_enabled', signIn: false });
  return res.json({ ...Mfa.stateOf(userRow(row.id), req.user.role), ...session });
});

// #1466: the session renewed for someone already signed in is the cookie
// alone. The answer names the user and the company, not the token: a page
// has no use for it, and what a page cannot read cannot be taken from it.
function renewedSession(req, res, userId, options) {
  const session = { ...issueSession(req, res, userRow(userId), options) };
  delete session.token;
  return session;
}

router.delete('/', limiter, requireAuth, validate([password, code]), async (req, res) => {
  const row = userRow(req.user.id);
  if (!Mfa.isOn(row)) return problem(res, 409, 'Two-factor authentication is not on.');
  if (Mfa.isRequired(req.user.role)) {
    return problem(res, 403, 'An administrator or a certifier must keep two-factor authentication. Another administrator can reset it.');
  }
  if (await passwordRefusal(req, res, row)) return undefined;
  const browser = browserOf(req, row);
  const result = Mfa.checkCode(row.id, req.body.code, { browser });
  if (!result.ok) return refuse(req, res, row, result, browser);
  Mfa.removeFactor(row.id);
  const session = renewedSession(req, res, row.id, { eventType: 'mfa_disabled', signIn: false });
  return res.json({ ...Mfa.stateOf(userRow(row.id), req.user.role), ...session });
});

// #1695: a code given again, before a sensitive action. It is checked as the
// sign-in's is (taken once, a wrong one counted for the pause of the codes),
// and is good for ten minutes in this session (utils/recentCode.js).
router.post('/code', limiter, requireAuth, validate([code]), (req, res) => {
  const row = userRow(req.user.id);
  if (!Mfa.isOn(row)) return problem(res, 409, 'Two-factor authentication is not on.');
  if (!req.sessionJti) return problem(res, 409, 'This session cannot keep a code. Sign in again.');
  const browser = browserOf(req, row);
  const result = Mfa.checkCode(row.id, req.body.code, { browser });
  if (!result.ok) return refuse(req, res, row, result, browser);
  RecentCode.note(req.sessionJti, row.id);
  logUserEvent(req, row, 'mfa_code_given');
  return res.json({ good_for_seconds: RecentCode.GOOD_FOR_SECONDS });
});

module.exports = router;
