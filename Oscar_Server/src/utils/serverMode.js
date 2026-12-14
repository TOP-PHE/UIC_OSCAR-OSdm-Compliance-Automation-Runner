// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * serverMode.js — what NODE_ENV says of the server, pure.
 *
 * A developer's server is one whose NODE_ENV says so: `development`, or
 * `test` under Jest. A server whose NODE_ENV is not set is not one. What
 * only a developer's server does asks for the word:
 * - a link that gives access is put in the answer of a public form, or in
 *   the log, where no mail server is set (routes/auth.js, utils/mailer.js);
 * - a link is built from the request's host where APP_URL is not set
 *   (api/helpers/shared.js `linkTo()`, the administrator's reset link).
 * The images set `production` (Oscar_Server/Dockerfile, Dockerfile.bundle).
 */

const DEVELOPER_MODES = Object.freeze(['development', 'test']);

/** Whether the server is a developer's: its NODE_ENV says `development` or `test`. */
function isDeveloperMode(env = process.env) {
  return DEVELOPER_MODES.includes(env.NODE_ENV);
}

const NOT_NAMED = 'NODE_ENV is neither "production" nor "development": links are sent by e-mail only and built from APP_URL only, as in production, while the rest of production (HTTPS redirect, secure cookies) is off. Set NODE_ENV=production on a server people use, NODE_ENV=development on a developer\'s machine.';

/** The line the server writes at start when its mode is not named, else null. */
function startNotice(env = process.env) {
  return env.NODE_ENV === 'production' || isDeveloperMode(env) ? null : NOT_NAMED;
}

module.exports = { isDeveloperMode, startNotice, DEVELOPER_MODES };
