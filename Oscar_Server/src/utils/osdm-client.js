// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * osdm-client.js — thin helpers for authenticated server-side calls to a
 * vendor's OSDM API (as opposed to the Bruno CLI run path).
 *
 * Mirrors the local `_postJson` helper in company-test-resources.js, factored
 * out so the Places discovery route (#450) can reuse it without duplicating the
 * auth-header / URL-join / timeout boilerplate.
 */

const { randomUUID } = require('node:crypto');
const { decrypt, colDecrypt } = require('../db/db');
const TraceContext = require('../../public/js/trace-context');
const { usableUrlRefusal } = require('./urlPolicy');
const { administrationRefusal } = require('../services/simulatorAdmin');
const { readBody } = require('./boundedBody');
const log = require('./logger').child({ module: 'osdm-client' });

const DEFAULT_TIMEOUT_MS = 20000;
// The most of an OSDM answer the server reads (a page of stop places, offers).
const MAX_OSDM_ANSWER_BYTES = 16 * 1024 * 1024;

/** Remove every trailing "/" in a single pass. */
function stripTrailingSlashes(s) {
  let end = s.length;
  while (end > 0 && s[end - 1] === '/') end--;
  return s.slice(0, end);
}

/**
 * GET {apiBase}/{path}. Returns { ok, status, json, text } and never throws on
 * a non-2xx — the caller decides how to handle it. Throws only on
 * network/timeout errors (AbortError on timeout), same as fetch.
 */
async function osdmGet(apiBase, path, token, extraHeaders = {}, timeoutMs = DEFAULT_TIMEOUT_MS) {
  const base = stripTrailingSlashes(String(apiBase));
  const rel  = String(path).replace(/^\/+/, '');
  const url  = `${base}/${rel}`;
  // S5: these server-side OSDM calls (places refresh, discover timetable) go to
  // the company api_base. Refuse a non-public target before the fetch, with DNS.
  // Nor to the administration path of the registered simulator.
  const urlRefusal = administrationRefusal(url, 'OSDM endpoint') || await usableUrlRefusal(url, 'OSDM endpoint');
  if (urlRefusal) throw new Error(urlRefusal);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        // #1624: no token in the subscription key mode.
        ...(token ? { 'Authorization': `Bearer ${token}` } : {}),
        'Accept': 'application/json',
        ...extraHeaders
      },
      // A redirect is answered, never followed (as credentialTest.js does).
      redirect: 'manual',
      signal: controller.signal
    });
    // The answer is read within the time limit and up to a size: a larger
    // one throws, as a network error does.
    const text = await readBody(res, MAX_OSDM_ANSWER_BYTES);
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch (_) { /* keep raw text */ }
    return { ok: res.ok, status: res.status, json, text };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Build the optional per-tester OSDM headers (Requestor + Azure APIM
 * subscription key) from a decrypted users row, mirroring the Bruno run path
 * and the discover-timetable route. Missing/undecryptable values are skipped.
 */
function buildTesterHeaders(userRow) {
  const headers = {};
  try { const r = userRow?.requestor_enc ? decrypt(userRow.requestor_enc) : null; if (r) headers.Requestor = r; } catch { /* optional header: a value that will not decrypt is left out */ }
  try { const k = userRow?.subscription_key_enc ? decrypt(userRow.subscription_key_enc) : null; if (k) headers['Ocp-Apim-Subscription-Key'] = k; } catch { /* optional header: a value that will not decrypt is left out */ }
  return headers;
}

/**
 * #477: merge a company's Dedicated Headers (`companies.extra_headers`, a
 * JSON array of `{name, value}` configured in API Config) into a headers
 * object, mutating and returning it. Mirrors the Bruno run path's identical
 * mechanism (`opencollection.yml`'s `__extraHeaders` block) exactly: a value
 * may contain `{{requestor}}`, `{{access_token}}` or
 * `{{Ocp-Apim-Subscription-Key}}` templates — resolved case-sensitively from
 * `headers`/`accessToken` (the same values `buildTesterHeaders`/the caller
 * already resolved), an unresolved var becomes an empty string, never the
 * literal `{{...}}`. Malformed/missing `extra_headers` is a silent no-op —
 * every server-side direct-call route (Timetable Discovery, Re-probe,
 * Places refresh) was otherwise missing these entirely, unlike the Bruno
 * run path which has always read them.
 */
function mergeDedicatedHeaders(headers, companyRow, accessToken) {
  const resolvedVars = {
    requestor: headers.Requestor || '',
    access_token: accessToken || '',
    'Ocp-Apim-Subscription-Key': headers['Ocp-Apim-Subscription-Key'] || ''
  };
  try {
    // S6: extra_headers is encrypted at rest; colDecrypt reads both the
    // encrypted form and any legacy-plaintext row.
    const stored = companyRow?.extra_headers ? colDecrypt(companyRow.extra_headers) : null;
    const raw = stored ? JSON.parse(stored) : null;
    if (!Array.isArray(raw)) return headers;
    for (const hdr of raw) {
      if (!hdr?.name) continue;
      const resolved = String(hdr.value == null ? '' : hdr.value)
        .replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_m, key) => {
          const v = resolvedVars[key];
          return v == null ? '' : String(v);
        });
      headers[hdr.name] = resolved;
    }
  } catch (e) {
    log.warn(`mergeDedicatedHeaders: ignoring malformed extra_headers for company ${companyRow?.id} — ${e.message}`);
  }
  return headers;
}

/**
 * #1070: the company's W3C trace context settings (its Test Framework's
 * `traceContext`), read once for a series of calls.
 */
function traceSettingsFor(companyId) {
  const { frameworkConfigOf } = require('../api/helpers/configurationStore');
  return TraceContext.settingsOf(frameworkConfigOf(companyId) || {});
}

/**
 * #1070: a copy of `headers` with a W3C traceparent (and tracestate) of its
 * own: each of OSCAR's own calls to a provider is a trace, as each search is.
 * A dedicated header of the same name is replaced, as in a run; none is
 * added when the Test Framework sends no trace context.
 */
function withTraceHeaders(headers, settings) {
  const trace = TraceContext.headersFor(settings || {}, randomUUID(), randomUUID().replaceAll('-', '').slice(16));
  const names = Object.keys(trace);
  const kept = Object.entries(headers || {}).filter(([name]) => !names.includes(name.toLowerCase()));
  return { ...Object.fromEntries(kept), ...trace };
}

module.exports = {
  MAX_OSDM_ANSWER_BYTES,
  osdmGet, buildTesterHeaders, mergeDedicatedHeaders, traceSettingsFor, withTraceHeaders, stripTrailingSlashes, DEFAULT_TIMEOUT_MS };
