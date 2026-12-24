// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * recentCode.js — the guard of a sensitive action (#1695).
 *
 * An administrator's action that gives access, takes a protection away,
 * deletes data or changes where OSCAR sends something asks for a code from
 * the authenticator app given in the last ten minutes in that session
 * (utils/recentCode.js). Without one the action is refused before anything is
 * read or changed: 403 with `code: "mfa_code_needed"`, which the pages read
 * (public/js/code-prompt.js) to ask for the code and do the action again.
 *
 * A route names the guard in its own chain, after requireAuth:
 *   router.delete('/companies/:id', requireRecentCode, handler)
 * tests/unit/recent-code-routes.test.js reads the administrator routes: one
 * that writes either names the guard or is listed there as not asking.
 */

const { get } = require('../../db/db');
const Mfa = require('../helpers/mfa');
const RecentCode = require('../../utils/recentCode');

const CODE_NEEDED = 'mfa_code_needed';
const FACTOR_SQL = 'SELECT mfa_enabled_at, mfa_secret_enc FROM users WHERE id = ?';
const DETAIL = 'This action asks for a code from your authenticator app. Do it again and give the code '
  + 'when it is asked. (A tool gives the code at POST /v1/me/mfa/code, then does the action again.)';

function requireRecentCode(req, res, next) {
  // An account without a second factor has no code to give. An administrator
  // has one from the first sign-in (#1414): the sign-in is the only way to a
  // session, and it ends in the factor's set-up.
  if (!Mfa.isOn(get(FACTOR_SQL, [req.user.id]))) return next();
  if (RecentCode.isRecent(req.sessionJti, req.user.id)) return next();
  return res.status(403).json({ status: 403, title: 'Forbidden', code: CODE_NEEDED, detail: DETAIL });
}

/**
 * The guard for some requests of a route only: `applies(req)` says which.
 * The function it answers is named like the guard, so the routes test finds it.
 */
function requireRecentCodeWhen(applies) {
  return function requireRecentCodeSometimes(req, res, next) {
    return applies(req) ? requireRecentCode(req, res, next) : next();
  };
}

module.exports = { requireRecentCode, requireRecentCodeWhen, CODE_NEEDED };
