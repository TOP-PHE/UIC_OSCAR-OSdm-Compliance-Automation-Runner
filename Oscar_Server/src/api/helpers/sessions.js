// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * sessions.js — handing out a session (moved out of routes/auth.js, #1414).
 *
 * The sign-in, the second factor's steps and the page where an account turns
 * its own factor on or off all end with a new session: the JWT (HS256, 8
 * hours, a jti for the revocation list), the httpOnly cookie, and the line of
 * the authentication log. A session that went through the second factor says
 * so (`mfa: true`): sessionUser() refuses one without it for an account whose
 * factor is on.
 */

const jwt = require('jsonwebtoken');
const { randomUUID } = require('node:crypto');
const { get } = require('../../db/db');
const { normalizeRole } = require('../middleware/auth');
const { loginAttempts } = require('../../utils/metrics');
const SessionCookie = require('../../utils/sessionCookie');
const KnownBrowsers = require('./knownBrowsers');
const NewBrowser = require('./newBrowserNotice');
const { originOf } = require('../../utils/requestOrigin');
const AuditTrail = require('../../utils/auditTrail');
const RecentCode = require('../../utils/recentCode');

const JWT_EXPIRY     = '8h';
const JWT_EXPIRY_SEC = 8 * 60 * 60;   // same as JWT_EXPIRY in seconds

function signToken(user, company, { mfa = false } = {}) {
  const role = normalizeRole(user.role);
  const claims = { sub: user.id, email: user.email, companyId: company.id, role, jti: randomUUID() };
  if (mfa) claims.mfa = true;
  return jwt.sign(claims, process.env.JWT_SECRET, { expiresIn: JWT_EXPIRY });
}

// Sets an httpOnly, Secure, SameSite=Strict cookie named oscar_session with
// the JWT so the token never touches JavaScript-accessible storage.
// The token is also in the JSON body so CLI / API clients that rely on
// Bearer tokens continue to work.
function setSessionCookie(res, token) {
  // #1466: the name and attributes are in utils/sessionCookie.js. Secure is
  // only set in production: elsewhere the server answers on plain
  // http://localhost, where browsers refuse a Secure cookie.
  res.cookie(SessionCookie.cookieName(), token, { ...SessionCookie.cookieOptions(), maxAge: JWT_EXPIRY_SEC * 1000 });
  clearEarlierCookies(res);
}

// A browser may still hold the cookie under its earlier name: remove it.
function clearEarlierCookies(res) {
  for (const name of SessionCookie.earlierNames()) res.clearCookie(name, SessionCookie.cookieOptions());
}

/** Remove the session cookie (sign-out). */
function clearSessionCookie(res) {
  res.clearCookie(SessionCookie.cookieName(), SessionCookie.cookieOptions());
  clearEarlierCookies(res);
}

/** The address and the browser of a request (utils/requestOrigin.js, #1656). */
function authClientMeta(req) {
  return originOf(req);
}

function logAuthEvent({ userId = null, companyId = null, email = null, eventType, ip = null, userAgent = null }) {
  // Written and tied to the line before it (#1669). It throws as the
  // statement it replaces did: a sign-in is not answered without its line.
  AuditTrail.writeOrThrow({ userId, companyId, email, eventType, ip, userAgent });
}

/** Logs an authentication event of `user` for this request. */
function logUserEvent(req, user, eventType) {
  const meta = authClientMeta(req);
  logAuthEvent({ userId: user.id, companyId: user.company_id, email: user.email, eventType, ip: meta.ip, userAgent: meta.userAgent });
}

/**
 * A new session for `user` (a users row): the cookie is set and the answer's
 * body returned, { token, user, company }. `signIn` counts it as a sign-in
 * (the metric); an account turning its own factor on or off gets a session
 * of its own without one.
 *
 * Whoever gets a session has given the account's password, and its code when
 * the second factor is on: the browser is known for the account from here
 * (#1487), for the sign-in's count of wrong passwords.
 *
 * A sign-in from a browser the account had not used is a line of its own in
 * the authentication log, and its owner is told by e-mail (#1668). The e-mail
 * is not waited for: it delays and refuses no sign-in.
 */
function issueSession(req, res, user, { mfa = false, eventType = 'login_success', signIn = true } = {}) {
  const company = get('SELECT * FROM companies WHERE id = ?', [user.company_id]);
  const token = signToken(user, company, { mfa });
  // #1695: a session that starts with a code has just given one. It counts
  // for the sensitive actions of the next minutes, as a code given later does.
  if (mfa) RecentCode.note(jwt.decode(token).jti, user.id);
  logUserEvent(req, user, eventType);
  if (signIn) loginAttempts.inc({ result: 'success' });
  setSessionCookie(res, token);
  // #1493: a session that went through a code makes the browser's count of
  // wrong codes its own.
  const kept = KnownBrowsers.remember(req, res, user.email, undefined, { codeProved: mfa });
  if (signIn && kept?.isNew) {
    logUserEvent(req, user, NewBrowser.EVENT);
    NewBrowser.tellOwnerOfNewBrowser(req, user, { mfa });
  }
  return {
    token,
    user:    { id: user.id, email: user.email, role: normalizeRole(user.role) },
    company: { id: company.id, name: company.name, slug: company.slug },
  };
}

module.exports = {
  signToken, setSessionCookie, clearSessionCookie, authClientMeta, logAuthEvent, logUserEvent, issueSession,
  JWT_EXPIRY, JWT_EXPIRY_SEC,
};
