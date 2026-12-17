'use strict';

/**
 * auth.js — access-token acquisition handling (#208)
 *
 * Shared by every vendor "Access Token" request (00-Access Token/*). Previously
 * each request only did `console.error("No access_token found")` on failure —
 * no assertion, no clear message, no stop — so an invalid OAuth credential let
 * the run continue and cascade into misleading 4xx errors on every downstream
 * request (the tester could not tell the real cause was a bad token).
 *
 * handleAccessTokenResponse():
 *   - on success: stores access_token and records a passing assertion
 *     (NEVER logs the token value — security);
 *   - on failure (non-2xx or no token): emits a clear, actionable diagnostic
 *     naming the likely cause (OAuth credentials), records a FAILING assertion,
 *     clears any stale token, and STOPS the run so the cascade never happens.
 */

const { validationLogger } = require('./displays.js');
const { bruTest } = require('./testCapture.js');

/**
 * @param {object} res   the Bruno response object (res.getStatus(), res.getBody())
 * @param {object} [opts] { vendor: string }
 * @returns {boolean} true when a token was acquired
 */
function handleAccessTokenResponse(res, opts) {
  opts = opts || {};
  const vendor = opts.vendor || 'provider';

  let status = -1;
  try { status = res.getStatus(); } catch (_e) { /* ignore */ }
  let body = null;
  try { body = res.getBody(); } catch (_e) { /* non-JSON / empty */ }

  // The OAuth token field varies by vendor (access_token / accessToken).
  let token = null;
  if (body && typeof body === 'object') {
    const fields = ['access_token', 'accessToken', 'token'];
    for (const field of fields) {
      const v = body[field];
      if (typeof v === 'string' && v.length > 0) { token = v; break; }
    }
  }

  const ok = status >= 200 && status < 300 && !!token;

  if (ok) {
    bru.setEnvVar('access_token', token);
    // SECURITY: never log the token value.
    validationLogger(`[INFO] ✅ Access token acquired for ${vendor} (HTTP ${status}).`);
    bruTest(`Authentication: access token acquired for ${vendor}`, function () {
      expect(token, 'access token should be a non-empty string').to.be.a('string').and.not.be.empty;
    });
    return true;
  }

  // ── Failure: clear, actionable, fail-fast ──────────────────────────────────
  let providerMsg = '';
  if (body && typeof body === 'object') {
    const e = body.error_description || body.error || body.message || body.title;
    if (e) providerMsg = ' Provider response: ' + (typeof e === 'string' ? e : JSON.stringify(e)) + '.';
  } else if (typeof body === 'string' && body.trim() !== '') {
    providerMsg = ' Provider response: ' + body.slice(0, 200) + '.';
  }

  const msg = `AUTHENTICATION FAILED for ${vendor}: could not obtain an access token (HTTP ${status}).`
    + providerMsg
    + ` Check the OAuth credentials (client_id / client_secret / scope / token URL) configured for ${vendor} in the environment`
    + ` — invalid credentials are the usual cause. The run is stopped here so the missing token does not cascade into misleading 4xx errors on every following request.`;

  validationLogger(`[ERROR] ❌ ${msg}`);
  bru.setEnvVar('access_token', ''); // clear any stale token

  bruTest(`Authentication: access token acquired for ${vendor}`, function () {
    expect(ok, msg).to.be.true;
  });

  try { bru.runner.stopExecution(); } catch (_e) { /* not in a runner context */ }
  return false;
}

/**
 * Stop the run fast on an authentication rejection (#208). Called from the
 * collection-level after-response for every request. Covers the case the
 * token-step handler can't: a bearer/static token that is present but
 * EXPIRED/REVOKED (the server can't know without calling the provider, so it
 * injects the dead token and every request 401/403s). On the first such
 * rejection we surface a clear message, fail an assertion, and stop the run so
 * the dead token doesn't cascade into failures on every following request.
 *
 * Keyed strictly on 401/403 (a *rejected* credential). A 404/400 means a wrong
 * endpoint / bad request, not an auth problem, and is left alone — as is the
 * token-acquisition request itself (handled by handleAccessTokenResponse).
 *
 * @param {object} res      Bruno response
 * @param {string} reqName  the current request's name
 * @returns {boolean} true when an auth rejection was detected (run stopped)
 */
// The optional, read-only requests that osdmCompliance.js classifies as "not
// implemented by this provider" on 403/404/405/500/501 (#488/#489): the
// System-Info GETs, GET Passenger, GET Refund Offer and GET Exchange Offer.
// Exact request names, like the report's CAPABILITY_PROBE_ENDPOINTS, so a
// business request can never be mistaken for one. #613 F9.
const OPTIONAL_READ_PROBES = new Set([
  '00. GET System Version Check', '01. GET Coach', '02. GET Coach By Id',
  '04. GET Passenger Categories', '05. GET Promotion Codes', '06. GET Reduction Cards',
  '07. GET Zones', '08. GET Products', '09. GET Product By ProductId', '10. GET Product Tags',
  '04. GET Passenger', '11. GET Refund Offer', '12. GET Exchange Offer',
  '06b. GET Fulfillment',
]);
function isOptionalReadProbe(reqName) {
  return OPTIONAL_READ_PROBES.has(String(reqName || '').trim());
}

// Why a 401/403 does not stop the run, or null when it does (#430, #613 F9).
function authRejectionExemption(status, reqName, reqUrl, name) {
  const url = String(reqUrl || '').toLowerCase();
  if (/\/versions(\?|$)/.test(url) || name.includes('system version') || name.includes('version check')) {
    return 'GET /versions is an optional capability probe';
  }
  // #613 F9: a 403 on an optional read-only request is classified as "not
  // implemented by this provider" (#488); stopping the run on it contradicted
  // that rule. A 401 still stops: it means the token, not the endpoint.
  if (status === 403 && isOptionalReadProbe(reqName)) {
    return 'a 403 on an optional read-only request is treated as "not implemented by this provider"';
  }
  if (String(bru.getEnvVar('stepFailurePolicy') || 'HARD_STOP').toUpperCase() !== 'HARD_STOP') {
    return 'step-failure policy is CONTINUE';
  }
  try {
    const { knownDeviationFor } = require(bru.getEnvVar('library_base') + 'loopback.js');
    if (knownDeviationFor(reqName, status)) return 'this status is a documented known deviation';
  } catch (_e) { /* loopback unavailable — treat as not a known deviation */ }
  return null;
}

// #1624: what a 401/403 says was refused. With no token set (the
// subscription key mode, or a standalone run without one) it is the
// subscription key; otherwise the token, as before.
function rejectionWords(status, reqName) {
  const head = `AUTHENTICATION REJECTED (HTTP ${status}) on "${reqName || 'request'}". `;
  if (String(bru.getEnvVar('access_token') ?? '').trim() === '') {
    return {
      cause: 'a missing, invalid or inactive subscription key',
      stop: head
        + 'No access token is sent in this run: your subscription key (Ocp-Apim-Subscription-Key) is most likely missing, invalid or inactive. '
        + 'Check it in Profile → API Configuration and re-run. '
        + 'The run is stopped here so the rejected key does not cascade into failures on every following request.',
    };
  }
  return {
    cause: 'an expired/invalid token',
    stop: head
      + 'Your access / bearer token is most likely invalid or expired. '
      + 'Update the token (or OAuth credentials) in Profile → API Configuration and re-run. '
      + 'The run is stopped here so the rejected token does not cascade into failures on every following request.',
  };
}

function checkAuthRejection(res, reqName, reqUrl) {
  const name = String(reqName || '').toLowerCase();
  if (name.includes('token') || name.includes('access')) return false; // token step handles itself

  let status = -1;
  try { status = res.getStatus(); } catch (_e) { return false; }
  if (status !== 401 && status !== 403) return false;

  // ── #430: hard-stop only when the 401/403 really looks like a dead token ──
  // The fail-fast (#208) prevents a rejected token from cascading 401/403 over
  // every request. But some providers answer 401/403 to mean "endpoint not
  // supported", and that must NOT abort the whole run. We flag the rejection
  // but DO NOT stop when ANY of:
  //   (a) the request is the System Version Check (GET /versions) — an optional
  //       capability probe; a genuinely dead token is still caught at the first
  //       business request, one step later;
  //   (b) the active step-failure policy is not HARD_STOP (the tester chose
  //       CONTINUE to see the whole flow despite failures); or
  //   (c) the tester has baselined this step+status as a known deviation; or
  //   (d) a 403 on an optional read-only request (#613 F9, see above).
  const words = rejectionWords(status, reqName);
  const why = authRejectionExemption(status, reqName, reqUrl, name);
  if (why) {
    validationLogger(`[WARNING] ⚠️ HTTP ${status} on "${reqName || 'request'}" — run continues (${why}). `
      + `If this is ${words.cause} rather than an unsupported endpoint, the following requests will also 401/403.`);
    return false; // flagged, but no hard stop
  }

  const msg = words.stop;

  validationLogger(`[ERROR] ❌ ${msg}`);
  bruTest(`Authentication accepted on "${reqName || 'request'}"`, function () {
    expect(status, msg).to.not.be.oneOf([401, 403]);
  });
  try { bru.runner.stopExecution(); } catch (_e) { /* not in a runner context */ }
  return true;
}

// S8-loopback: the run's secret OSCAR handed this child in OSCAR_RUN_SECRET, as
// a request header for the loopback refresh call. Standalone Bruno has none, so
// this is empty and the call simply carries no secret.
function oscarRunSecretHeader() {
  try {
    const s = bru.getProcessEnv('OSCAR_RUN_SECRET');
    if (s) return { 'X-OSCAR-Run-Secret': s };
  } catch (_e) { /* standalone Bruno — no OSCAR environment */ }
  return {};
}

/**
 * refreshAccessTokenIfNeeded() — call OSCAR's loopback refresh endpoint to
 * pick up a fresh access token before a request. The endpoint respects the
 * server-side per-tester token cache: a still-valid token is returned as-is
 * (no OAuth round-trip), so this is cheap enough to call at the start of
 * every scenario as a watchdog (#204 token-watchdog).
 *
 * When `opts.force === true`, the endpoint forces a fresh OAuth fetch
 * regardless of the cache — used in `06.yml` after the expired-booking
 * test's long wait, where we know the cached token may be near or past
 * the provider's actual TTL even if its `expires_in`-derived expiry says
 * otherwise (vendors are sometimes economical with the truth).
 *
 * Failure modes (network error, endpoint unreachable, server 5xx) log a
 * `[WARNING]` and return false WITHOUT touching the env. The downstream
 * request then proceeds with the original token; if the provider rejects
 * with 401/403, `checkAuthRejection()` will surface a clear actionable
 * message.
 *
 * @param {object} [opts]
 * @param {boolean} [opts.force=false]  force the OAuth round-trip
 * @param {string}  [opts.callerLabel='request']  for diagnostic messages
 * @returns {Promise<boolean>} true when the env var was updated
 */
// #914: a standalone run has no OSCAR to renew its token, and a wait (the
// refund receipt, the expiry probes) can outlive a short-lived one (beta's two
// minutes). With `standalone_token_url` set, the client-credentials request of
// the run's own token step is sent again, at most once a minute. Never logs
// the token.
const STANDALONE_RENEWAL_MS = 60 * 1000;
async function renewStandaloneToken(callerLabel) {
  const url = bru.getEnvVar('standalone_token_url');
  const clientId = bru.getEnvVar('client_id');
  const clientSecret = bru.getEnvVar('client_secret');
  if (!url || !clientId || !clientSecret) return false;
  const last = Number(bru.getEnvVar('__standaloneTokenAt') || 0);
  if (Date.now() - last < STANDALONE_RENEWAL_MS) return false;
  const form = `grant_type=client_credentials&client_id=${encodeURIComponent(clientId)}&client_secret=${encodeURIComponent(clientSecret)}`;
  try {
    const resp = await new Promise(function (resolve, reject) {
      bru.sendRequest(
        { url: url, method: 'POST', maxRedirects: 0, headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, data: form },
        function (err, r) { if (err && !err.response) reject(err); else resolve(r || err.response); }
      );
    });
    let body = resp?.data ?? resp?.body ?? null;
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = null; } }
    if ((resp?.status || resp?.statusCode) === 200 && body?.access_token) {
      bru.setEnvVar('access_token', body.access_token);
      bru.setEnvVar('__standaloneTokenAt', String(Date.now()));
      return true;
    }
    validationLogger(`[WARNING] auth: the standalone token renewal before ${callerLabel} answered ${resp?.status || resp?.statusCode || 0}; the run goes on with its token.`);
  } catch (err) {
    validationLogger(`[WARNING] auth: the standalone token renewal before ${callerLabel} could not be sent (${err?.message || err}); the run goes on with its token.`);
  }
  return false;
}

async function refreshAccessTokenIfNeeded(opts) {
  opts = opts || {};
  const force        = opts.force === true;
  const callerLabel  = opts.callerLabel || 'request';
  // #1624: the subscription key mode has no token to renew.
  if (bru.getEnvVar('__authMode') === 'subscription_key') return false;
  const runId        = bru.getEnvVar('__runId');
  const loopbackBase = bru.getEnvVar('oscar_loopback_base') || 'http://127.0.0.1:3001';
  if (!runId) {
    // Not in a runner-managed run, or the env var was never injected
    // (older runner builds). A standalone run that names its token endpoint
    // (`standalone_token_url`, the simulator replay does, #914) renews the
    // token itself; otherwise skip silently — auth.js's older logic still
    // protects the run via checkAuthRejection on 401/403.
    return renewStandaloneToken(callerLabel);
  }
  const url = `${loopbackBase}/v1/runs/${runId}/refresh-access-token${force ? '?force=1' : ''}`;
  // S8-loopback: the route requires this run's secret (oscarRunSecretHeader).
  // Without it the endpoint 403s and we fall back to the existing token (logged
  // below), so an older runner that does not set it degrades, it does not break.
  const headers = { 'Content-Type': 'application/json', ...oscarRunSecretHeader() };
  try {
    const resp = await new Promise(function (resolve, reject) {
      bru.sendRequest(
        { url: url, method: 'POST', proxy: false, maxRedirects: 0, headers: headers },
        function (err, r) { if (err) reject(err); else resolve(r); }
      );
    });
    const status = (resp && (resp.status || resp.statusCode)) || 0;
    let body = null;
    try { body = typeof resp.body === 'string' ? JSON.parse(resp.body) : (resp.body || resp.data || null); } catch (_e) { body = null; }
    if (status >= 200 && status < 300 && body?.access_token) {
      bru.setEnvVar('access_token', body.access_token);
      rememberRenewal(body.expires_in, Date.now());
      if (force) {
        validationLogger(`[INFO] auth: access_token force-refreshed via OSCAR loopback before ${callerLabel}.`);
      }
      // Cache-hit path is deliberately silent — quiet log when nothing changed.
      return true;
    }
    validationLogger(`[WARNING] auth: refresh-access-token endpoint returned status=${status}${body?.detail ? ' detail="' + String(body.detail).slice(0, 200) + '"' : ''} — ${callerLabel} will use the original token. If it 401/403s, that's why.`);
    return false;
  } catch (err) {
    const msg = (err?.message) ? err.message : String(err);
    validationLogger(`[WARNING] auth: refresh-access-token request failed (${msg}) — ${callerLabel} will use the original token. If it 401/403s, that's why.`);
    return false;
  }
}

// #1327: a scenario can outlive the token renewed at its start. OSCAR hands
// out a token with more than 60 s left, and a provider's tokens may last two
// minutes (beta): a refund 74 s after step 01 was refused with 401. OSCAR's
// answer says how long the token it gave has left (`expires_in`, when it
// knows), and the run renews once that time, less RENEW_MARGIN_S, is passed:
// OSCAR then gives a new token, since its own has less than 60 s left. Never
// sooner than MIN_RENEWAL_GAP_S after the last try, so a token that lives
// less than the margin, or a renewal that fails, costs one call every 10 s
// at most, not one per request. A static token has no `expires_in`: never
// renewed by time.
const RENEW_MARGIN_S = 55;
const MIN_RENEWAL_GAP_S = 10;
const RENEW_AFTER_VAR = '__tokenRenewAfter';
// The run's first token, given by the runner at its start: when it expires,
// in ms since the epoch, when OSCAR knows. It holds until the first renewal,
// so a run that waits before step 01 (a slow provider, a cluster that
// restarts) renews that token too.
const FIRST_EXPIRY_VAR = '__tokenExpiresAt';

/** When to renew, in ms since the epoch, from OSCAR's `expires_in`; null when it gave none. */
function renewalTime(expiresIn, now) {
  const left = Number(expiresIn);
  if (expiresIn === null || expiresIn === undefined || expiresIn === '' || !Number.isFinite(left)) return null;
  return now + Math.max(MIN_RENEWAL_GAP_S, left - RENEW_MARGIN_S) * 1000;
}

function rememberRenewal(expiresIn, now) {
  const at = renewalTime(expiresIn, now);
  bru.deleteEnvVar(FIRST_EXPIRY_VAR);                       // the first token is replaced
  if (at === null) bru.deleteEnvVar(RENEW_AFTER_VAR);
  else bru.setEnvVar(RENEW_AFTER_VAR, String(at));
}

/** When to renew: the time kept, else from the first token's expiry; 0 when none is known. */
function renewalDue() {
  const kept = Number(bru.getEnvVar(RENEW_AFTER_VAR) || 0);
  if (kept) return kept;
  const first = Number(bru.getEnvVar(FIRST_EXPIRY_VAR) || 0);
  return first > 0 ? first - RENEW_MARGIN_S * 1000 : 0;
}

/**
 * Renews the run's token when its renewal time has passed (the collection's
 * before-request, before every request). Nothing to do, and no call, while
 * the time is not passed or none is known. The time moves MIN_RENEWAL_GAP_S
 * on first, so a renewal that fails is tried again 10 s later at the soonest.
 * @returns {Promise<boolean>} true when the token was renewed
 */
async function renewTokenWhenDue(callerLabel) {
  const at = renewalDue();
  const now = Date.now();
  if (!at || now < at) return false;
  bru.setEnvVar(RENEW_AFTER_VAR, String(now + MIN_RENEWAL_GAP_S * 1000));
  return refreshAccessTokenIfNeeded({ callerLabel });
}

module.exports = {
  handleAccessTokenResponse, checkAuthRejection, refreshAccessTokenIfNeeded, isOptionalReadProbe,
  renewTokenWhenDue, renewalTime, RENEW_MARGIN_S, MIN_RENEWAL_GAP_S, RENEW_AFTER_VAR, FIRST_EXPIRY_VAR,
};

// Expose to global for the eval/require loader flows (matches the other modules).
try {
  Object.assign(globalThis, module.exports);
} catch (e) {
  console.log('[DEBUG] [library-bruno] globalThis exposure skipped: ' + (e?.message));
}
