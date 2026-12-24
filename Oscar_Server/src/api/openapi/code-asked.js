// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * code-asked.js — the routes that ask for a recent code (#1695), said once.
 *
 * An administrator's sensitive action names the guard requireRecentCode in
 * its chain (api/middleware/recentCode.js). This list is the same routes, as
 * the OpenAPI document names them: withCodeAsked() adds the sentence and the
 * 403 to each entry. tests/unit/recent-code-routes.test.js holds the list to
 * the routes that name the guard, both ways.
 */

const NOTE = 'Asks for a code from the authenticator app given in the last ten minutes in this session, '
  + 'at the sign-in or at POST /v1/me/mfa/code: without one the answer is 403 with code "mfa_code_needed" '
  + 'and nothing is changed (#1695).';
const REFUSAL = 'no code from the authenticator app in the last ten minutes (code "mfa_code_needed")';

const ASKS = Object.freeze([
  'POST /v1/admin/users',
  'PATCH /v1/admin/users/{id}',
  'DELETE /v1/admin/users/{id}',
  'POST /v1/admin/users/{id}/approve',
  'POST /v1/admin/users/{id}/mfa/reset',
  'POST /v1/admin/users/{id}/generate-reset-link',
  'POST /v1/admin/access-requests/{id}/assign',
  'DELETE /v1/admin/companies/{id}',
  'POST /v1/admin/ai-access-requests/{id}/{decision}',
  'PATCH /v1/admin/config',
  'POST /v1/admin/alertmanager/apply',
  'POST /v1/admin/rotate-jwt-secret',
  'PUT /v1/admin/simulator/config',
  'DELETE /v1/admin/simulator/config',
  'POST /v1/admin/simulator/accounts/{provider}',
  'DELETE /v1/admin/simulator/accounts/{provider}/{clientId}',
  'POST /v1/admin/simulator/accounts/{provider}/{clientId}/reset-secret',
  'POST /v1/admin/simulator/accounts/{provider}/{clientId}/subscription-key',
  'DELETE /v1/admin/simulator/accounts/{provider}/{clientId}/subscription-key',
]);

// A route of which only some requests ask: said in its sentence.
const ONLY_WHEN = Object.freeze({
  'POST /v1/admin/ai-access-requests/{id}/{decision}': 'When the decision is approve: ',
});

function noteFor(key) {
  if (!Object.hasOwn(ONLY_WHEN, key)) return NOTE;
  return `${ONLY_WHEN[key]}${NOTE.charAt(0).toLowerCase()}${NOTE.slice(1)}`;
}

/** `paths` with each listed entry saying that it asks. A listed route that is not described throws. */
function withCodeAsked(paths) {
  const out = { ...paths };
  for (const key of ASKS) {
    const [method, path] = key.split(' ');
    const verb = method.toLowerCase();
    const entry = out[path]?.[verb];
    if (!entry) throw new Error(`OpenAPI: ${key} asks for a recent code and is not described`);
    const earlier = entry.responses?.[403]?.description || 'Administrators only';
    out[path] = {
      ...out[path],
      [verb]: {
        ...entry,
        description: [entry.description, noteFor(key)].filter(Boolean).join(' '),
        responses: { ...entry.responses, 403: { description: `${earlier}; or ${REFUSAL}` } },
      },
    };
  }
  return out;
}

module.exports = { ASKS, ONLY_WHEN, NOTE, withCodeAsked };
