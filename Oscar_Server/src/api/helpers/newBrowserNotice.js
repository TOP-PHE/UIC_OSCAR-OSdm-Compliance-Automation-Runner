// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * The e-mail to an account's owner when the account is signed in to from a
 * browser OSCAR had not seen for it (#1668).
 *
 * A browser is known for an account from a completed sign-in or from a
 * password reset it carried through (api/helpers/knownBrowsers.js). Whoever
 * signs in from another one has given the right password, and the right code
 * when the second factor is on: the owner is the one person who can say
 * whether it was them. So the e-mail says when, from which address and with
 * which browser, and what to do when it was not.
 *
 * It holds no secret: neither a token nor the cookie that makes a browser
 * known. It is sent without being waited for, and whatever the mail server
 * answers is a line of the log, never the sign-in's error.
 */

const { linkTo } = require('./shared');
const { whenAndFrom } = require('./adminNotices');
const { normalizeRole } = require('../middleware/auth');
const { sendAccountNotice } = require('../../utils/mailer');
const { originOf } = require('../../utils/requestOrigin');
const B = require('../../utils/browserCookie');
const log = require('../../utils/logger').child({ module: 'new-browser-notice' });

/** The line of the authentication log for such a sign-in. */
const EVENT = 'login_new_browser';

/** How long a browser stays known after its last sign-in, in days. */
const KNOWN_DAYS = Math.round(B.MAX_AGE_SECONDS / 86400);

// What the browser says of itself is its own to write: it is quoted, cut
// short, as text (the mailer escapes every line it puts in the page).
const MAX_BROWSER_TEXT = 200;

const PLATFORM_ROLES = new Set(['administrator', 'certification_user']);

function browserLine(req) {
  const { userAgent } = originOf(req);
  return userAgent
    ? `Browser, as it names itself: ${userAgent.slice(0, MAX_BROWSER_TEXT)}`
    : 'The browser did not name itself.';
}

// Who an account's owner turns to: a platform account has no Test Manager.
function whoToTell(role) {
  return PLATFORM_ROLES.has(normalizeRole(role)) ? 'an OSCAR administrator' : 'your Test Manager or an OSCAR administrator';
}

/**
 * The notice of a sign-in to `user`'s account from a browser it had not
 * used, as sendAccountNotice() takes it. `mfa` says the sign-in went through
 * a two-factor code.
 */
function newBrowserNotice(req, user, { mfa = false, now = new Date() } = {}) {
  const proved = mfa ? 'The password and the two-factor code were right.' : 'The password was right.';
  return {
    to: user.email,
    subject: 'OSCAR — sign-in to your account from a new browser',
    heading: 'Your account was signed in to from a new browser',
    lines: [
      `The OSCAR account ${user.email} was signed in to from a browser OSCAR had not seen for it. ${proved}`,
      whenAndFrom(req, now),
      browserLine(req),
      `If it was you, there is nothing to do: OSCAR knows this browser for your account from now on, for ${KNOWN_DAYS} days after its last sign-in. A browser that keeps no cookie is new at each sign-in.`,
      `If it was not you, choose a new password now with "Forgot password" on OSCAR's sign-in page: a new password ends every session of your account and makes its other browsers unknown again. Then tell ${whoToTell(user.role)}.`,
    ],
    url: linkTo(req, '/forgot-password.html'),
  };
}

const notSent = (err) => log.warn({ err: err?.message }, 'Notice of a sign-in from a new browser not sent');

/**
 * Sends it to the account's owner. Not waited for, and never the caller's
 * error: the sign-in it follows has succeeded whatever happens here.
 */
function tellOwnerOfNewBrowser(req, user, options) {
  try {
    Promise.resolve(sendAccountNotice(newBrowserNotice(req, user, options))).catch(notSent);
  } catch (err) {
    notSent(err);
  }
}

module.exports = { EVENT, KNOWN_DAYS, MAX_BROWSER_TEXT, newBrowserNotice, tellOwnerOfNewBrowser };
