// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * sessionCookie.js — the name and the attributes of the session cookie
 * (#1466). Pure: the environment is an argument.
 *
 * In production the cookie is `__Host-oscar_session`. A browser takes a
 * cookie of that prefix only when it is Secure, has Path=/ and names no
 * Domain: it can only have been set by this host, over https, for the whole
 * site. A cookie named `oscar_session` could also be set for a parent domain
 * by any other site of that domain, and the browser would send it here.
 *
 * Outside production the server answers on plain http, where a browser
 * refuses the prefix, so the name stays `oscar_session`.
 *
 * In production the earlier name is not read: a session signed in before
 * the change signs in once more.
 */

const PLAIN_NAME = 'oscar_session';
const HOST_NAME = '__Host-oscar_session';

const isSecure = (env = process.env) => env.NODE_ENV === 'production';

/** The name of the session cookie in this environment. */
const cookieName = (env = process.env) => (isSecure(env) ? HOST_NAME : PLAIN_NAME);

/** Its attributes, without a lifetime: what setting and clearing it share. */
function cookieOptions(env = process.env) {
  return { httpOnly: true, secure: isSecure(env), sameSite: 'Strict', path: '/' };
}

/** The session token among parsed cookies ({ name: value }), or null. */
function tokenFrom(cookies, env = process.env) {
  const value = cookies ? cookies[cookieName(env)] : null;
  return typeof value === 'string' && value !== '' ? value : null;
}

/**
 * The names to clear next to the session cookie when one is set or removed:
 * in production, the earlier name, which a browser may still hold.
 */
const earlierNames = (env = process.env) => (isSecure(env) ? [PLAIN_NAME] : []);

module.exports = { PLAIN_NAME, HOST_NAME, cookieName, cookieOptions, tokenFrom, earlierNames };
