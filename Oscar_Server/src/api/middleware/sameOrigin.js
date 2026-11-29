// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * sameOrigin.js — a request that changes something comes from OSCAR's own
 * pages (#1466).
 *
 * A browser names where a write comes from: every POST, PUT, PATCH and DELETE
 * carries an `Origin` header, also from the same site. The session cookie is
 * SameSite=Strict, which stops other *sites*; a page of another host of the
 * same registrable domain is the same site, and its requests carry the
 * cookie. So the origin is checked here:
 *
 *   - no `Origin`: taken, unless the browser says `Sec-Fetch-Site:
 *     cross-site`. A client that is not a browser (a script, the test
 *     automation API, an API key, Bruno) sends neither, and cannot be made to
 *     send a session cookie by a page;
 *   - an `Origin` whose host is the host this request was sent to (`Host`,
 *     or `X-Forwarded-Host` behind a proxy that rewrites it), or the host of
 *     `APP_URL`: taken;
 *   - an `Origin` listed in `ALLOWED_ORIGINS` (the CORS list): taken;
 *   - anything else, `Origin: null` included: 403.
 *
 * Hosts are compared, not schemes: behind a proxy the scheme this process
 * sees depends on the proxy's settings, and a wrong guess there would refuse
 * every save.
 */

const WRITES = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function hostOf(address) {
  try {
    return new URL(String(address)).host.toLowerCase();
  } catch {
    return null;
  }
}

const firstOf = (header) => String(header || '').split(',')[0].trim().toLowerCase();

/**
 * Whether a write is taken. Pure: `headers` are the request's (lower-case
 * names), `allowedOrigins` the CORS list, `appUrl` OSCAR's public address.
 */
function writeAllowed(headers, { allowedOrigins = [], appUrl = '' } = {}) {
  const origin = headers.origin;
  if (origin === undefined) return firstOf(headers['sec-fetch-site']) !== 'cross-site';
  if (allowedOrigins.includes(origin)) return true;
  const host = hostOf(origin);
  if (!host) return false;
  const own = [firstOf(headers.host), firstOf(headers['x-forwarded-host']), hostOf(appUrl)].filter(Boolean);
  return own.includes(host);
}

function sameOriginWrites({ allowedOrigins = [], appUrl = process.env.APP_URL || '', log = null } = {}) {
  return function checkOrigin(req, res, next) {
    if (!WRITES.has(req.method) || writeAllowed(req.headers, { allowedOrigins, appUrl })) return next();
    // The host only: an Origin is a caller's text.
    log?.warn({ from: hostOf(req.headers.origin) || 'not an origin', host: firstOf(req.headers.host), path: req.path }, 'a write from another origin was refused');
    return res.status(403).json({ status: 403, title: 'Forbidden', detail: 'This request comes from another site than OSCAR.' });
  };
}

module.exports = { sameOriginWrites, writeAllowed };
