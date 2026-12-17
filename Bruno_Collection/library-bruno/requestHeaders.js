/*
Copyright UIC, Union Internationale des Chemins de fer
Licensed under the Apache License, Version 2.0 (the "License");
http://www.apache.org/licenses/LICENSE-2.0
*/

'use strict';

/**
 * requestHeaders.js — headers the collection adjusts on every request.
 *
 * #692: 47 request files carry `Requestor: {{requestor}}`. The runner writes
 * the `requestor` variable only when the tester's API Config has one, and
 * Bruno sends a template whose variable is missing as its text: every request
 * of a real provider's run went out with `Requestor: {{requestor}}`. With no
 * requestor, the header is left out instead.
 */

const isUnset = (value) => value == null || String(value).trim() === '';

/**
 * Remove every `Requestor` header (any case) when no requestor is set.
 * Returns true when one was removed.
 */
function dropUnsetRequestor(req, requestor) {
  if (!isUnset(requestor)) return false;
  const headers = (req && typeof req.getHeaders === 'function' && req.getHeaders()) || {};
  const names = Object.keys(headers).filter((name) => name.toLowerCase() === 'requestor');
  names.forEach((name) => req.deleteHeader(name));
  return names.length > 0;
}

/** The Requestor header for a request a script sends itself: none when unset. */
function requestorHeader(requestor) {
  return isUnset(requestor) ? {} : { Requestor: String(requestor) };
}

// #1624: the request files' "Authorization: Bearer {{access_token}}", the
// only form they write. A token request's own Basic header is another form.
// Read on the trimmed value: one way to match, so no backtracking.
const BEARER_TEMPLATE = /^Bearer(?:\s*\{\{\s*access_token\s*\}\})?$/i;

/**
 * #1624: remove the request files' `Authorization: Bearer {{access_token}}`
 * (any case) when no token is set: a provider that asks a subscription key
 * only would get that text, as the Requestor of #692. Any other Authorization
 * is left. Returns true when one was removed.
 */
function dropUnsetAuthorization(req, token) {
  if (!isUnset(token)) return false;
  const headers = (req && typeof req.getHeaders === 'function' && req.getHeaders()) || {};
  const names = Object.keys(headers)
    .filter((name) => name.toLowerCase() === 'authorization' && BEARER_TEMPLATE.test(String(headers[name] ?? '').trim()));
  names.forEach((name) => req.deleteHeader(name));
  return names.length > 0;
}

// #426: a dedicated header's {{name}}, filled in once from the run's variables.
const TEMPLATE = /\{\{\s*([\w.-]+)\s*\}\}/g;

/** A dedicated header's value, each {{name}} replaced once by the variable ('' when not set), never filled in again. */
function resolvedValue(value, getVar) {
  return String(value ?? '').replace(TEMPLATE, (_m, name) => {
    const v = getVar(name);
    return v == null ? '' : String(v);
  });
}

/**
 * #1624: what the provider is given beside a request's own headers, from the
 * run's variables, as [name, value] pairs in the order they are set: the
 * Azure API Management subscription key when set, then the company's
 * dedicated headers (`__extraHeaders`, #426), each {{name}} filled in. The
 * collection's before-request puts them on every request of the request
 * files, and providerHeaders() on every request a script sends.
 * A dedicated header list that cannot be read is told to `onError` and left
 * out; the key is given all the same.
 */
function accessHeaders(getVar, onError = () => {}) {
  const pairs = [];
  const key = getVar('Ocp-Apim-Subscription-Key');
  if (key) pairs.push(['Ocp-Apim-Subscription-Key', String(key)]);
  try {
    const raw = getVar('__extraHeaders');
    // The engine may give a JSON variable back as a value (#601).
    const list = typeof raw === 'string' && raw ? JSON.parse(raw) : raw;
    if (Array.isArray(list)) {
      for (const header of list) {
        if (header?.name) pairs.push([String(header.name), resolvedValue(header.value, getVar)]);
      }
    }
  } catch (err) {
    onError(err?.message || String(err));
  }
  return pairs;
}

/**
 * #1624: the headers of a request a script sends to the provider itself
 * (bru.sendRequest), as the request files' requests get them from their file
 * and the collection's before-request, in the same order (a later header
 * replaces an earlier one of the same name, whatever its case):
 *   Content-Type with the OSDM version (a request with a body), Accept,
 *   accept-language for a standalone SBB environment; Authorization only
 *   when a token is set; the Requestor when set (#692);
 *   accessHeaders(): the subscription key, the dedicated headers;
 *   the Requestor left out again when unset, whatever set it (as the
 *   collection's dropUnsetRequestor() does after the dedicated headers);
 *   the scenario's simulator faults (#833); the call's own (`extra`).
 * The caller wraps it in withTrace() (#1070), which comes last as in the
 * collection, and looks at the answer with stopOnScriptAnswer() (#1467).
 */
function providerHeaders(getVar, { body = false, extra = {} } = {}) {
  const headers = {};
  const put = (name, value) => {
    for (const other of Object.keys(headers)) if (other.toLowerCase() === name.toLowerCase()) delete headers[other];
    headers[name] = value;
  };
  if (body) put('Content-Type', `application/json;version=${getVar('osdmVersion')}`);
  put('Accept', 'application/json');
  // A standalone SBB environment, as the collection's before-request.
  if (getVar('API') === 'SBB') put('accept-language', 'en');
  const token = getVar('access_token');
  if (!isUnset(token)) put('Authorization', `Bearer ${token}`);
  Object.entries(requestorHeader(getVar('requestor'))).forEach(([name, value]) => put(name, value));
  accessHeaders(getVar).forEach(([name, value]) => put(name, value));
  if (isUnset(getVar('requestor'))) {
    Object.keys(headers).filter((name) => name.toLowerCase() === 'requestor').forEach((name) => delete headers[name]);
  }
  const faults = simulatorFaultsValue(getVar('simulatorFaults'));
  if (faults) put('X-Simulator-Faults', faults);
  Object.entries(extra || {}).forEach(([name, value]) => put(name, value));
  return headers;
}

// #833: the simulator's fault codes ("offer.price-below-parts"): nothing else
// reaches the header, so a template or a line break never does.
// Any word of safe characters goes out: the simulator refuses a code it does
// not know (400 UNKNOWN_FAULT), so a typing mistake shows instead of being dropped.
const FAULT_CODE = /^[A-Za-z0-9._-]{1,60}$/;
const MAX_FAULTS = 20;

/**
 * The X-Simulator-Faults value of a scenario's simulatorFaults (#833): a
 * list or "a, b", its codes joined by commas; '' when none.
 */
function simulatorFaultsValue(raw) {
  const list = Array.isArray(raw) ? raw : String(raw ?? '').split(/[\s,]+/);
  return [...new Set(list.map((c) => String(c).trim()).filter((c) => FAULT_CODE.test(c)))].slice(0, MAX_FAULTS).join(',');
}

/**
 * Put the scenario's faults on the request, for the OSDM simulator (#833 PR C):
 * the run variable `simulatorFaults`, set by the scenario parser. Returns the
 * value sent, or '' when the scenario names none (no header then).
 */
function applySimulatorFaults(req, value) {
  const faults = simulatorFaultsValue(value);
  if (faults && req && typeof req.setHeader === 'function') req.setHeader('X-Simulator-Faults', faults);
  return faults;
}

module.exports = {
  dropUnsetRequestor, requestorHeader, dropUnsetAuthorization, accessHeaders, providerHeaders,
  simulatorFaultsValue, applySimulatorFaults,
};
