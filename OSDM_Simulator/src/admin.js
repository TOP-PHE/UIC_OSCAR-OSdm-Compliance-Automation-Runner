// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * admin.js — the administration API of the simulator, under `/admin/api/`
 * (#930).
 *
 * Its one caller is the OSCAR server: OSCAR's administrators manage the
 * simulator's accounts from OSCAR's own pages, and the OSCAR server calls
 * these routes with a key both sides know. The simulator holds only the
 * SHA-256 of that key (`SIM_ADMIN_KEY_SHA256`); OSCAR holds the key itself,
 * encrypted. There is no sign-in, session or cookie here.
 *
 * Each request names the OSCAR administrator who asked (`X-Admin-Actor`), and
 * the audit keeps that name. Wrong keys are counted per address: after 10 in
 * 15 minutes, that address gets 429 whatever it sends.
 *
 * An OSDM client never reaches these routes: an OSDM token is not the key,
 * and `admin` cannot be a provider key.
 */

const crypto = require('node:crypto');
const { HttpError, sendJson, readBody, parseJsonObject } = require('./http');
const { AccountError } = require('./accounts');
const { callerKey } = require('./addresses');

const KEY_HEADER_PATTERN = /^bearer +(\S{1,512})$/i;
// Printable ASCII, so that an actor name cannot start a line of its own.
const ACTOR = /^[\x21-\x7E][\x20-\x7E]{0,119}$/;
const WINDOW_MS = 15 * 60 * 1000;
const FAILURES_PER_ADDRESS = 10;
const MAX_ACCOUNT_BODY = 1024;
const SHA256_HEX = /^[0-9a-f]{64}$/;

const digest = (text) => crypto.createHash('sha256').update(text, 'utf8').digest();

const notFound = () => new HttpError(404, 'NOT_FOUND', 'Not found');
const methodNotAllowed = (allowed) => new HttpError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed', undefined, { Allow: allowed.join(', ') });

function requireMethod(req, ...allowed) {
  if (!allowed.includes(req.method)) throw methodNotAllowed(allowed);
}

// Failures counted in a fixed window, per address (an IPv6 caller by its /64).
// The table cannot grow without end: when it is full, the address first seen
// leaves it. #1464: an address is never blocked because the table is full,
// only for its own failures.
function createFailureCounter(limit, now) {
  const MAX_TRACKED = 10000;
  let windowStart = now();
  let counts = new Map();
  let lineWritten = false;
  const turn = () => {
    if (now() - windowStart >= WINDOW_MS) {
      windowStart = now();
      counts = new Map();
      lineWritten = false;
    }
  };
  return {
    blocked(address) {
      turn();
      return (counts.get(callerKey(address)) || 0) >= limit;
    },
    /** Count one more failure; returns how many this address has in the window. */
    fail(address) {
      turn();
      const key = callerKey(address);
      if (!counts.has(key) && counts.size >= MAX_TRACKED) counts.delete(counts.keys().next().value);
      const n = (counts.get(key) || 0) + 1;
      counts.set(key, n);
      return n;
    },
    /**
     * #1723: whether a failure is written to the journal: the first of a
     * window, every address together, and no other. Answers when the window
     * ends (ms), or null for a failure that is not written.
     */
    written() {
      turn();
      if (lineWritten) return null;
      lineWritten = true;
      return windowStart + WINDOW_MS;
    },
  };
}

// A request's body: JSON, or nothing.
async function jsonBody(req) {
  const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  const raw = await readBody(req, MAX_ACCOUNT_BODY);
  if (raw.length === 0) return {};
  if (type !== 'application/json') throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'The body must be JSON');
  return parseJsonObject(raw);
}

/** Is this the SHA-256 of an administration key, as `SIM_ADMIN_KEY_SHA256` holds it? */
const isKeyDigest = (value) => typeof value === 'string' && SHA256_HEX.test(value);

/**
 * `keySha256`: the hex SHA-256 of the key. `accounts`: the data folder's
 * accounts (accounts.js).
 */
function createAdmin({ keySha256, accounts, stats = null, metrics = null, now = Date.now, log = () => {} }) {
  if (!isKeyDigest(keySha256)) throw new Error('createAdmin needs the SHA-256 of the key, in hex');
  const expected = Buffer.from(keySha256, 'hex');
  const failures = createFailureCounter(FAILURES_PER_ADDRESS, now);

  // The refusal of a key that is missing or wrong. Past the limit of its
  // address it is 429, and not counted for that address.
  //
  // #1723: the journal is the administrators' own actions. Of the keys
  // refused it keeps one line a window, the first, which says until when no
  // other is written. Each refusal is a line of the process's log, with its
  // address, and is counted in the metrics.
  function keyRefusal(address) {
    if (failures.blocked(address)) {
      metrics?.adminKeyRefused(true);
      return new HttpError(429, 'TOO_MANY_ATTEMPTS', 'Too many refused keys', 'Wait 15 minutes, or send the right key.', { 'Retry-After': String(WINDOW_MS / 1000) });
    }
    const count = failures.fail(address);
    metrics?.adminKeyRefused(false);
    log({ adminKeyRefused: { address, count } });
    const until = failures.written();
    if (until !== null) accounts.audit({ by: '?', action: 'admin_key_refused', address, until: new Date(until).toISOString() });
    return new HttpError(401, 'ADMIN_KEY_REFUSED', 'The administration key is missing or wrong', undefined, { 'WWW-Authenticate': 'Bearer' });
  }

  // The caller, or a refusal. Checked whatever the header holds, in constant
  // time, and before the refusals of its address are looked at: the right key
  // is answered whatever was refused before it from an address, which other
  // callers may share.
  function authenticate(req, address) {
    const match = KEY_HEADER_PATTERN.exec(req.headers.authorization || '');
    const same = crypto.timingSafeEqual(digest(match ? match[1] : ''), expected);
    if (!match || !same) throw keyRefusal(address);
    const actor = req.headers['x-admin-actor'];
    if (typeof actor !== 'string' || !ACTOR.test(actor)) {
      throw new HttpError(400, 'ADMIN_ACTOR', 'X-Admin-Actor must name the administrator', 'Printable ASCII, 1 to 120 characters.');
    }
    return actor;
  }

  // The change a request asks for, as a function; or the answer of a read.
  async function accountsRoute(req, res, actor, rest) {
    const [provider, clientId, action, ...more] = rest;
    if (more.length) throw notFound();
    if (provider === undefined) {
      requireMethod(req, 'GET');
      sendJson(res, 200, { providers: accounts.list() });
      return 200;
    }
    if (clientId === undefined) {
      requireMethod(req, 'POST');
      const body = await jsonBody(req);
      sendJson(res, 201, accounts.add(provider, { clientId: body.clientId, kind: body.kind }, actor));
      return 201;
    }
    if (action === undefined) {
      requireMethod(req, 'DELETE');
      accounts.remove(provider, clientId, actor);
      sendJson(res, 200, { provider, clientId, deleted: true });
      return 200;
    }
    if (action === 'reset-secret') {
      requireMethod(req, 'POST');
      sendJson(res, 200, accounts.resetSecret(provider, clientId, actor));
      return 200;
    }
    // #1631: a subscription key, beside the token or alone; or none.
    if (action === 'subscription-key') {
      requireMethod(req, 'POST', 'DELETE');
      if (req.method === 'DELETE') {
        sendJson(res, 200, accounts.removeSubscriptionKey(provider, clientId, actor));
        return 200;
      }
      const body = await jsonBody(req);
      sendJson(res, 200, accounts.setSubscriptionKey(provider, clientId, { alone: body.alone === undefined ? false : body.alone }, actor));
      return 200;
    }
    throw notFound();
  }

  // GET /admin/api/stats?from=YYYY-MM-DD&to=YYYY-MM-DD (#930 PR 3): the last
  // 30 days without them.
  function statsRoute(req, res) {
    requireMethod(req, 'GET');
    const query = new URL(req.url, 'https://simulator.invalid').searchParams;
    const today = new Date(now()).toISOString().slice(0, 10);
    const from = query.get('from') || new Date(now() - 29 * 86400000).toISOString().slice(0, 10);
    const to = query.get('to') || today;
    let answer;
    try {
      answer = stats.query({ from, to });
    } catch (error) {
      if (error instanceof RangeError) throw new HttpError(400, 'BAD_PERIOD', 'The period is not valid', error.message);
      throw error;
    }
    sendJson(res, 200, answer);
    return 200;
  }

  /** `/admin/...`: `rest` is the path after `admin`. Returns the status sent. */
  async function handle(req, res, rest, seen, address) {
    const [area, what, ...more] = rest;
    if (area !== 'api') throw notFound();
    const actor = authenticate(req, address);
    seen.client = `admin:${actor}`;
    if (what === 'audit' && more.length === 0) {
      requireMethod(req, 'GET');
      // #1683: with what the check of the journal and of the accounts finds, made at this read.
      sendJson(res, 200, { entries: accounts.auditTail(200), check: accounts.check() });
      return 200;
    }
    if (what === 'stats' && more.length === 0 && stats) return statsRoute(req, res);
    // #1005: the process, the host and the requests, for OSCAR's Prometheus.
    if (what === 'metrics' && more.length === 0 && metrics) {
      requireMethod(req, 'GET');
      sendJson(res, 200, metrics.snapshot());
      return 200;
    }
    if (what !== 'accounts') throw notFound();
    try {
      return await accountsRoute(req, res, actor, more);
    } catch (error) {
      if (error instanceof AccountError) throw new HttpError(error.status, error.code, error.message);
      throw error;
    }
  }

  return { handle };
}

module.exports = { createAdmin, isKeyDigest, createFailureCounter, WINDOW_MS };
