// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * requestOrigin.js: where a line of the audit trail comes from (#1656).
 *
 * A line written while a request is served keeps the request's address and
 * browser (`originOf(req)`), the way the sign-in lines always did. A line with
 * no request behind it (a run's own finding, a command on the server) keeps no
 * address and says why in place of the browser (`withoutRequest(why)`).
 *
 * No module of the server is loaded here: the command-line tools use it too.
 */

/** A browser's name is kept up to this length: what is kept has a size. */
const MAX_BROWSER = 512;

const NO_REQUEST = '(no request';

// The origins this module made: `originFor()` takes nothing else as one.
const made = new WeakSet();

function kept(origin) {
  Object.freeze(origin);
  made.add(origin);
  return origin;
}

/**
 * The address and the browser of a request.
 *
 * req.ip is the address the trusted proxy saw (trust proxy), never the
 * leftmost X-Forwarded-For entry, which the client writes.
 */
function originOf(req) {
  const browser = String(req.headers?.['user-agent'] || '');
  return kept({
    ip: req.ip || req.socket?.remoteAddress || null,
    userAgent: browser ? browser.slice(0, MAX_BROWSER) : null,
  });
}

/** The origin of a line no request is behind: no address, and why. */
function withoutRequest(why) {
  const reason = String(why || '').trim();
  return kept({ ip: null, userAgent: reason ? `${NO_REQUEST}: ${reason})` : `${NO_REQUEST})` });
}

/** What a line says when its writer named neither a request nor a reason. */
const NOT_SAID = withoutRequest('not said');

/**
 * The origin an audit line keeps for `from`: a request, an origin made here,
 * or nothing, which is said as it is.
 */
function originFor(from) {
  if (from && typeof from === 'object') {
    if (made.has(from)) return from;
    if (from.headers && typeof from.headers === 'object') return originOf(from);
  }
  return NOT_SAID;
}

module.exports = { originOf, withoutRequest, originFor, NOT_SAID, MAX_BROWSER };
