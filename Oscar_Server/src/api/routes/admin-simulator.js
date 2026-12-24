// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * admin-simulator.js — the OSDM simulator's accounts, managed by OSCAR's
 * administrators (#930, PR 2).
 *
 * GET    /v1/admin/simulator/config                           — the address, and whether a key is saved
 * PUT    /v1/admin/simulator/config                           — { url, key? }: tried, then saved
 * DELETE /v1/admin/simulator/config                           — forget the address and the key
 * GET    /v1/admin/simulator/version                          — the simulator's version, from its /healthz (#1010)
 * GET    /v1/admin/simulator/accounts                         — every provider and its accounts
 * POST   /v1/admin/simulator/accounts/:provider               — { clientId } or { kind }: a new account and its secret, once
 * DELETE /v1/admin/simulator/accounts/:provider/:clientId     — delete it
 * POST   /v1/admin/simulator/accounts/:provider/:clientId/reset-secret — a new secret, once
 * POST   /v1/admin/simulator/accounts/:provider/:clientId/subscription-key — { alone }: a new subscription key, once (#1631)
 * DELETE /v1/admin/simulator/accounts/:provider/:clientId/subscription-key — the account sends no key any more (#1631)
 * GET    /v1/admin/simulator/audit                            — the simulator's audit
 * GET    /v1/admin/simulator/stats?days=1|7|30|90|365         — what each account did, per provider and per day
 * GET    /v1/admin/simulator/runs?days=1|7|30|90|365          — the test sets OSCAR sent to the simulator, per provider and user (#930 PR 4)
 *
 * Administrators only. The simulator is called by services/simulatorAdmin.js,
 * naming the administrator; every change is in OSCAR's audit too. Answers are
 * built field by field from the simulator's, and carry no-store.
 */

const express = require('express');
const rateLimit = require('express-rate-limit');
const { requireAuth, requireRole } = require('../middleware/auth');
const { requireRecentCode } = require('../middleware/recentCode');
const { auditLog } = require('../helpers/shared');
const { tellOfAction } = require('../helpers/adminNotices');
const S = require('../../services/simulatorAdmin');
const { all } = require('../../db/db');
const { summarise } = require('../../utils/simulatorRuns');

const router = express.Router();

// Each request is one call to another host: a limit of its own, counted before
// anything else is done.
const simulatorLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { status: 429, title: 'Too Many Requests', detail: 'Too many simulator requests in a minute. Wait a moment.' },
});
router.use(simulatorLimiter);
router.use(requireAuth, requireRole('administrator'));
router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

// The simulator's own rules (config.js there): a provider key and a client id.
const PROVIDER = /^[a-z][a-z0-9-]{1,30}$/;
const CLIENT_ID = /^[\x21-\x39\x3B-\x7E]{3,64}$/;
const KINDS = new Set(['tst', 'tstmgr']);
const KEY_STATES = new Set(['none', 'withToken', 'alone']);

const problem = (res, status, detail) => res.status(status).json({ status, title: status === 400 ? 'Bad Request' : 'Simulator', detail });

function failed(res, err) {
  if (err instanceof S.SimulatorError) return problem(res, err.status, err.detail);
  throw err;
}

const text = (v, max = 200) => (typeof v === 'string' ? v.slice(0, max) : null);

// The accounts list, member by member.
function accountsView(body) {
  const providers = Array.isArray(body?.providers) ? body.providers : [];
  return {
    providers: providers.filter((p) => typeof p?.provider === 'string' && PROVIDER.test(p.provider)).map((p) => ({
      provider: p.provider,
      name: text(p.name, 80),
      osdmVersion: text(p.osdmVersion, 20),
      accounts: (Array.isArray(p.accounts) ? p.accounts : [])
        .filter((a) => typeof a?.clientId === 'string' && CLIENT_ID.test(a.clientId))
        .map((a) => ({
          clientId: a.clientId, createdAt: text(a.createdAt, 40), lastTokenAt: text(a.lastTokenAt, 40),
          // #1631: none, beside the token, or alone; null from a simulator before 0.86.0.
          subscriptionKey: KEY_STATES.has(a.subscriptionKey) ? a.subscriptionKey : null,
        })),
    })),
  };
}

// A new secret, member by member.
function secretView(body) {
  if (typeof body?.clientId !== 'string' || typeof body?.clientSecret !== 'string' || !/^[0-9a-f]{64}$/.test(body.clientSecret)) {
    throw new S.SimulatorError(502, 'The simulator answered without a usable secret.');
  }
  return { provider: text(body.provider, 40), clientId: body.clientId, clientSecret: body.clientSecret };
}

// #1631: a new subscription key, as the simulator answers it: shown this once.
function keyView(body) {
  if (typeof body?.clientId !== 'string' || typeof body?.subscriptionKey !== 'string' || !/^[0-9a-f]{64}$/.test(body.subscriptionKey)) {
    throw new S.SimulatorError(502, 'The simulator answered without a usable subscription key.');
  }
  return { provider: text(body.provider, 40), clientId: body.clientId, subscriptionKey: body.subscriptionKey, alone: body.alone === true };
}

// #1683: what the simulator's check of its journal and of its accounts found,
// member by member: fixed words, whole numbers, the names of a provider and of
// an account. Null from a simulator that makes no check (before 0.90.0).
const JOURNAL_STATES = new Set(['whole', 'broken', 'not_started', 'unreadable']);
const DIFFERENCE_KINDS = new Set(['no_line', 'changed', 'missing']);
const MAX_DIFFERENCES = 200;
const countOf = (v) => (Number.isInteger(v) && v >= 0 ? v : null);
const wordOf = (v) => (typeof v === 'string' && /^[a-z_]{1,40}$/.test(v) ? v : null);

function journalView(journal) {
  const first = journal.first && typeof journal.first === 'object' ? { line: countOf(journal.first.line), kind: wordOf(journal.first.kind) } : null;
  return {
    state: journal.state, lines: countOf(journal.lines), before: countOf(journal.before), tied: countOf(journal.tied),
    breaks: countOf(journal.breaks), first,
  };
}

function accountsCheckView(accounts) {
  const counts = accounts.counts && typeof accounts.counts === 'object' ? accounts.counts : {};
  const differences = (Array.isArray(accounts.differences) ? accounts.differences : []).slice(0, MAX_DIFFERENCES)
    .filter((d) => d && DIFFERENCE_KINDS.has(d.kind))
    .map((d) => ({ provider: text(d.provider, 40), clientId: text(d.clientId, 64), kind: d.kind }));
  return {
    readable: accounts.readable === true, compared: countOf(accounts.compared),
    counts: { no_line: countOf(counts.no_line), changed: countOf(counts.changed), missing: countOf(counts.missing) },
    differences,
  };
}

function checkView(check) {
  if (!check || typeof check !== 'object' || !check.journal || !JOURNAL_STATES.has(check.journal.state)) return null;
  const accounts = check.accounts && typeof check.accounts === 'object' ? check.accounts : {};
  return { checkedAt: text(check.checkedAt, 40), journal: journalView(check.journal), accounts: accountsCheckView(accounts) };
}

function auditView(body) {
  const entries = Array.isArray(body?.entries) ? body.entries.slice(0, 200) : [];
  return {
    entries: entries.map((e) => ({
      at: text(e?.at, 40), by: text(e?.by, 120), action: text(e?.action, 40),
      provider: text(e?.provider, 40), clientId: text(e?.clientId, 64),
      count: Number.isInteger(e?.count) ? e.count : null, address: text(e?.address, 64),
      alone: typeof e?.alone === 'boolean' ? e.alone : null,
      // #1683: what a start found of the journal's end (a line `journal_break_found`).
      kind: wordOf(e?.kind),
    })),
    check: checkView(body?.check),
  };
}

function checkProvider(provider) {
  if (!PROVIDER.test(provider)) throw new S.SimulatorError(400, 'Not a provider of the simulator.');
}

function checkClient(clientId) {
  if (!CLIENT_ID.test(clientId)) throw new S.SimulatorError(400, 'A client id is 3 to 64 printable characters, without a colon or a space.');
}

const actorOf = (req) => req.user.email;

// #1657: the administrators are told of what is changed here. The words name
// a provider and an account, never the address, the key or a secret.
const SETTINGS_CHANGED = "the settings of the OSDM simulator's administration were changed";
const ACCOUNT_CHANGED = 'an account of the OSDM simulator was changed';
const tell = (req, subject, done) => tellOfAction(req, { subject, done, page: '/admin-simulator.html' });

router.get('/config', (req, res) => res.json(S.configView()));

router.put('/config', requireRecentCode, async (req, res) => {
  const { url, key } = req.body || {};
  try {
    const view = await S.saveConfig({ url, key }, actorOf(req));
    auditLog(req.user.id, null, req.user.email, `simulator_config_saved:${key ? 'new_key' : 'same_key'}`, req);
    tell(req, SETTINGS_CHANGED, `the address of the OSDM simulator's administration was saved, ${key ? 'with a new key' : 'its key kept'}`);
    return res.json(view);
  } catch (err) {
    return failed(res, err);
  }
});

router.delete('/config', requireRecentCode, (req, res) => {
  S.removeConfig();
  auditLog(req.user.id, null, req.user.email, 'simulator_config_removed', req);
  tell(req, SETTINGS_CHANGED, "the address and the key of the OSDM simulator's administration were removed");
  return res.json(S.configView());
});

// #1010: what each simulator version brings that OSCAR relies on.
const NEEDS = Object.freeze({ trustedAddress: '0.56.0', metrics: '0.57.0', subscriptionKeys: '0.86.0', journalCheck: '0.90.0' });
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;

/** a >= b, both "N.N.N". */
function atLeast(a, b) {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < 3; i += 1) {
    if (x[i] !== y[i]) return x[i] > y[i];
  }
  return true;
}

// The version, field by field: only "N.N.N" is kept.
function versionView(body) {
  const version = typeof body?.version === 'string' && VERSION.test(body.version) ? body.version : null;
  const supports = Object.fromEntries(Object.entries(NEEDS).map(([what, from]) => [what, version ? atLeast(version, from) : null]));
  return { version, needs: { ...NEEDS }, supports };
}

router.get('/version', async (req, res) => {
  try {
    return res.json(versionView(await S.health()));
  } catch (err) {
    return failed(res, err);
  }
});

router.get('/accounts', async (req, res) => {
  try {
    const answer = await S.call({ method: 'GET', path: 'accounts', actor: actorOf(req) });
    return res.json(accountsView(answer.body));
  } catch (err) {
    return failed(res, err);
  }
});

router.post('/accounts/:provider', requireRecentCode, async (req, res) => {
  const { provider } = req.params;
  const { clientId, kind } = req.body || {};
  try {
    checkProvider(provider);
    const body = {};
    if (clientId !== undefined && clientId !== '') {
      if (typeof clientId !== 'string') throw new S.SimulatorError(400, 'The client id is text.');
      checkClient(clientId);
      body.clientId = clientId;
    } else if (kind !== undefined) {
      if (!KINDS.has(kind)) throw new S.SimulatorError(400, 'The kind of account is "tst" or "tstmgr".');
      body.kind = kind;
    }
    const answer = await S.call({ method: 'POST', path: `accounts/${encodeURIComponent(provider)}`, body, actor: actorOf(req) });
    const view = secretView(answer.body);
    auditLog(req.user.id, null, req.user.email, `simulator_account_added:${provider}/${view.clientId}`, req);
    tell(req, ACCOUNT_CHANGED, `the simulator account ${provider}/${view.clientId} was added`);
    return res.status(201).json(view);
  } catch (err) {
    return failed(res, err);
  }
});

router.delete('/accounts/:provider/:clientId', requireRecentCode, async (req, res) => {
  const { provider, clientId } = req.params;
  try {
    checkProvider(provider);
    checkClient(clientId);
    await S.call({ method: 'DELETE', path: `accounts/${encodeURIComponent(provider)}/${encodeURIComponent(clientId)}`, actor: actorOf(req) });
    auditLog(req.user.id, null, req.user.email, `simulator_account_deleted:${provider}/${clientId}`, req);
    tell(req, ACCOUNT_CHANGED, `the simulator account ${provider}/${clientId} was deleted`);
    return res.json({ provider, clientId, deleted: true });
  } catch (err) {
    return failed(res, err);
  }
});

router.post('/accounts/:provider/:clientId/reset-secret', requireRecentCode, async (req, res) => {
  const { provider, clientId } = req.params;
  try {
    checkProvider(provider);
    checkClient(clientId);
    const answer = await S.call({ method: 'POST', path: `accounts/${encodeURIComponent(provider)}/${encodeURIComponent(clientId)}/reset-secret`, actor: actorOf(req) });
    const view = secretView(answer.body);
    auditLog(req.user.id, null, req.user.email, `simulator_secret_reset:${provider}/${clientId}`, req);
    tell(req, ACCOUNT_CHANGED, `the secret of the simulator account ${provider}/${clientId} was replaced`);
    return res.json(view);
  } catch (err) {
    return failed(res, err);
  }
});

// #1631: an account's subscription key, beside its token or alone (the
// *Subscription key only* mode of API Config); shown once, like a secret.
router.post('/accounts/:provider/:clientId/subscription-key', requireRecentCode, async (req, res) => {
  const { provider, clientId } = req.params;
  const { alone = false } = req.body || {};
  try {
    checkProvider(provider);
    checkClient(clientId);
    if (typeof alone !== 'boolean') throw new S.SimulatorError(400, '"alone" is true or false.');
    const answer = await S.call({ method: 'POST', path: `accounts/${encodeURIComponent(provider)}/${encodeURIComponent(clientId)}/subscription-key`, body: { alone }, actor: actorOf(req) });
    const view = keyView(answer.body);
    auditLog(req.user.id, null, req.user.email, `simulator_subscription_key_set:${provider}/${clientId}:${view.alone ? 'alone' : 'with_token'}`, req);
    tell(req, ACCOUNT_CHANGED, `the simulator account ${provider}/${clientId} was given a subscription key`);
    return res.json(view);
  } catch (err) {
    return failed(res, err);
  }
});

router.delete('/accounts/:provider/:clientId/subscription-key', requireRecentCode, async (req, res) => {
  const { provider, clientId } = req.params;
  try {
    checkProvider(provider);
    checkClient(clientId);
    await S.call({ method: 'DELETE', path: `accounts/${encodeURIComponent(provider)}/${encodeURIComponent(clientId)}/subscription-key`, actor: actorOf(req) });
    auditLog(req.user.id, null, req.user.email, `simulator_subscription_key_removed:${provider}/${clientId}`, req);
    tell(req, ACCOUNT_CHANGED, `the subscription key of the simulator account ${provider}/${clientId} was removed`);
    return res.json({ provider, clientId, subscriptionKey: 'none' });
  } catch (err) {
    return failed(res, err);
  }
});

router.get('/audit', async (req, res) => {
  try {
    const answer = await S.call({ method: 'GET', path: 'audit', actor: actorOf(req) });
    return res.json(auditView(answer.body));
  } catch (err) {
    return failed(res, err);
  }
});

// #930 PR 3: the counters the simulator keeps, as it names them.
const COUNTERS = ['tokens', 'requests', 'offers', 'bookings', 'confirmations', 'refunds', 'exchanges', 'clientErrors', 'serverErrors'];
const PERIODS = new Set([1, 7, 30, 90, 365]);
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const countersOf = (v) => Object.fromEntries(COUNTERS.map((c) => [c, Number.isInteger(v?.[c]) && v[c] >= 0 ? v[c] : 0]));

// The statistics, member by member.
function statsView(body, days) {
  const providers = Array.isArray(body?.providers) ? body.providers : [];
  return {
    days,
    from: DAY.test(body?.from || '') ? body.from : null,
    to: DAY.test(body?.to || '') ? body.to : null,
    providers: providers.filter((p) => typeof p?.provider === 'string' && PROVIDER.test(p.provider)).map((p) => ({
      provider: p.provider,
      name: text(p.name, 80),
      totals: countersOf(p.totals),
      unidentified: countersOf(p.unidentified),
      accounts: (Array.isArray(p.accounts) ? p.accounts : [])
        .filter((a) => typeof a?.clientId === 'string' && CLIENT_ID.test(a.clientId))
        .map((a) => ({ clientId: a.clientId, ...countersOf(a) })),
    })),
    daily: (Array.isArray(body?.daily) ? body.daily : [])
      .filter((d) => DAY.test(d?.day || ''))
      .map((d) => ({ day: d.day, ...countersOf(d) })),
  };
}

// The last `days` days, today (UTC) included.
function periodOf(days, now = Date.now()) {
  const day = (ms) => new Date(ms).toISOString().slice(0, 10);
  return { from: day(now - (days - 1) * 86400000), to: day(now) };
}

router.get('/stats', async (req, res) => {
  const days = req.query.days === undefined ? 30 : Number(req.query.days);
  try {
    if (!PERIODS.has(days)) throw new S.SimulatorError(400, 'The period is 1, 7, 30, 90 or 365 days.');
    const { from, to } = periodOf(days);
    const answer = await S.call({ method: 'GET', path: `stats?from=${from}&to=${to}`, actor: actorOf(req) });
    return res.json(statsView(answer.body, days));
  } catch (err) {
    return failed(res, err);
  }
});

// #930 PR 4: OSCAR's own runs to the simulator. Nothing is asked of the
// simulator: the runs, their sets and their failed checks are OSCAR's.
router.get('/runs', (req, res) => {
  const days = req.query.days === undefined ? 30 : Number(req.query.days);
  if (!PERIODS.has(days)) return problem(res, 400, 'The period is 1, 7, 30, 90 or 365 days.');
  const url = S.configView().url;
  if (!url) return problem(res, 409, 'No simulator is set up yet: enter its address and key first.');
  const { from, to } = periodOf(days);
  // Only runs whose endpoint starts with the simulator's origin are read;
  // summarise() then keeps those under its address exactly.
  const rows = all(
    `SELECT r.id, r.api_base_used, r.batch_id, u.email,
            (SELECT COUNT(*) FROM run_assertions a WHERE a.run_id = r.id AND a.passed = 0) AS failed_checks
       FROM runs r JOIN users u ON u.id = r.user_id
      WHERE r.queued_at >= ? AND r.status != 'DELETED'
        AND instr(lower(r.api_base_used), ?) = 1`,
    [`${from} 00:00:00`, new URL(url).origin]
  );
  return res.json({ days, from, to, providers: summarise(rows, url) });
});

module.exports = router;
module.exports.views = { accountsView, secretView, keyView, auditView, checkView, statsView, periodOf, versionView, atLeast };
