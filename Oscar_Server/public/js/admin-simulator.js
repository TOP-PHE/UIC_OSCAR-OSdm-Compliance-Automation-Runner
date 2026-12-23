/* global parseServerTs */  // nav.js
// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * admin-simulator.js — the OSDM simulator's accounts, for OSCAR's
 * administrators (#930, PR 2). Every call goes to /v1/admin/simulator, which
 * calls the simulator with its key; this page never sees the key after it is
 * typed. A new secret is shown once, in the box above the providers, and is
 * gone after a reload.
 *
 * Everything an answer holds is drawn as text, through the DOM, never as
 * HTML. whenText(), el(), keyState(), accountRow(), providerNode(), secretNode(),
 * keyNode(), auditWhat(), versionText() and auditNode() are top-level functions,
 * lifted by the page test with a small stand-in document; the rest is wiring.
 */

function whenText(value) {
  if (!value) return '—';
  if (typeof parseServerTs === 'function') {
    const d = parseServerTs(value);
    if (d && !Number.isNaN(d.getTime())) return d.toLocaleString();
  }
  return String(value);
}

// One element: `props` are attributes (`text` is its text), `children` nodes
// or text. Nothing is ever parsed as HTML: an answer's text stays text.
function el(doc, tag, props, children) {
  const node = doc.createElement(tag);
  for (const [name, value] of Object.entries(props || {})) {
    if (name === 'text') node.textContent = String(value);
    else node.setAttribute(name, String(value));
  }
  for (const child of children || []) {
    node.appendChild(typeof child === 'string' ? doc.createTextNode(child) : child);
  }
  return node;
}

// #1631: what an account sends besides its token, in words. null: a
// simulator before 0.86.0, which cannot say it.
const KEY_STATES = {
  none: 'none: its token alone',
  withToken: 'beside its token',
  alone: 'alone, no token (Subscription key only)',
};

function keyState(state) {
  return Object.hasOwn(KEY_STATES, state) ? KEY_STATES[state] : 'not known (simulator before 0.86.0)';
}

function accountRow(doc, provider, a) {
  const action = (name, label, cls) => el(doc, 'button', { class: 'btn btn-sm ' + cls, 'data-action': name, 'data-provider': provider, 'data-client': a.clientId, text: label });
  // #1631: no key button for a simulator that cannot say what an account sends.
  let keyActions = [];
  if (Object.hasOwn(KEY_STATES, a.subscriptionKey)) {
    keyActions = [action('key-with-token', 'Key beside token', 'btn-secondary'), ' ', action('key-alone', 'Key alone', 'btn-secondary')];
    if (a.subscriptionKey !== 'none') keyActions.push(' ', action('key-remove', 'Remove key', 'btn-secondary'));
  }
  return el(doc, 'tr', {}, [
    el(doc, 'td', {}, [el(doc, 'code', { text: a.clientId })]),
    el(doc, 'td', { text: whenText(a.createdAt) }),
    el(doc, 'td', { text: a.lastTokenAt ? whenText(a.lastTokenAt) : 'none since the start' }),
    el(doc, 'td', {}, [el(doc, 'div', { text: keyState(a.subscriptionKey) })].concat(keyActions.length ? [el(doc, 'div', { class: 'actions' }, keyActions)] : [])),
    el(doc, 'td', { class: 'actions' }, [action('reset', 'New secret', 'btn-secondary'), ' ', action('delete', 'Delete', 'btn-danger')]),
  ]);
}

function providerNode(doc, p) {
  const accounts = p.accounts || [];
  const head = el(doc, 'tr', {}, ['Client id', 'Created', 'Last token', 'Subscription key', ''].map((t) => el(doc, 'th', { text: t })));
  const table = accounts.length
    ? el(doc, 'div', { class: 'table-wrap' }, [el(doc, 'table', {}, [el(doc, 'thead', {}, [head]), el(doc, 'tbody', {}, accounts.map((a) => accountRow(doc, p.provider, a)))])])
    : el(doc, 'div', { class: 'empty', text: 'No account.' });
  const kinds = el(doc, 'select', { id: 'add-kind-' + p.provider, 'aria-label': 'Kind of account' }, [
    el(doc, 'option', { value: 'tst', text: 'tester (tstNN)' }),
    el(doc, 'option', { value: 'tstmgr', text: 'Test Manager (tstmgrNN)' }),
  ]);
  return el(doc, 'div', { class: 'card' }, [
    el(doc, 'div', { class: 'provider-head' }, [
      el(doc, 'h3', {}, [el(doc, 'code', { text: p.provider }), ' ' + (p.name || '')]),
      el(doc, 'span', { class: 'muted', text: 'OSDM ' + (p.osdmVersion || '?') + ' · ' + accounts.length + ' accounts' }),
    ]),
    table,
    el(doc, 'div', { class: 'add-row' }, [
      el(doc, 'label', { class: 'muted', for: 'add-id-' + p.provider, text: 'New account' }),
      el(doc, 'input', { type: 'text', id: 'add-id-' + p.provider, maxlength: '64', placeholder: 'client id, or empty for the next number' }),
      kinds,
      el(doc, 'button', { class: 'btn btn-primary btn-sm', 'data-action': 'add', 'data-provider': p.provider, text: 'Add' }),
    ]),
  ]);
}

function secretNode(doc, created) {
  return el(doc, 'div', { class: 'card' }, [
    el(doc, 'p', {}, [el(doc, 'strong', { text: 'Copy this secret now: it is shown only once.' }),
      ' The simulator keeps only a fingerprint of it, and nobody can show it again. Lost, it is reset.']),
    el(doc, 'p', {}, ['Account ', el(doc, 'code', { text: created.clientId }), ' on ', el(doc, 'code', { text: created.provider }), ':']),
    el(doc, 'div', { class: 'key-box' }, [
      el(doc, 'code', { id: 'new-secret-value', text: created.clientSecret }),
      el(doc, 'button', { class: 'btn btn-secondary btn-sm', 'data-action': 'copy', text: 'Copy' }),
      el(doc, 'button', { class: 'btn btn-secondary btn-sm', 'data-action': 'hide-secret', text: 'Done' }),
    ]),
  ]);
}

// #1631: a new subscription key, shown once like a secret. The key is said
// to go beside the token, or alone in the Subscription key only mode.
function keyNode(doc, given) {
  const how = given.alone
    ? 'Alone: in API Config, choose the mode Subscription key only and paste it; no token is asked.'
    : 'Beside the token: in API Config, keep the OAuth2 mode and paste it in the subscription key field; the token alone is refused from now on.';
  return el(doc, 'div', { class: 'card' }, [
    el(doc, 'p', {}, [el(doc, 'strong', { text: 'Copy this subscription key now: it is shown only once.' }),
      ' The simulator keeps only a fingerprint of it. Lost, give the account a new one.']),
    el(doc, 'p', {}, ['Account ', el(doc, 'code', { text: given.clientId }), ' on ', el(doc, 'code', { text: given.provider }), '. ' + how]),
    el(doc, 'div', { class: 'key-box' }, [
      el(doc, 'code', { id: 'new-secret-value', text: given.subscriptionKey }),
      el(doc, 'button', { class: 'btn btn-secondary btn-sm', 'data-action': 'copy', text: 'Copy' }),
      el(doc, 'button', { class: 'btn btn-secondary btn-sm', 'data-action': 'hide-secret', text: 'Done' }),
    ]),
  ]);
}

const AUDIT_WHAT = {
  account_added: 'added',
  account_deleted: 'deleted',
  secret_reset: 'new secret for',
  subscription_key_removed: 'removed the subscription key of',
  imported_clients_file: 'imported the clients file',
  admin_key_refused: 'refused a wrong key',
  accounts_recorded: 'wrote down the accounts as they were found',
  journal_break_found: 'found at its start that the journal\'s end was not the one it had written',
};

// #1683: what the simulator's check found, in words.
const JOURNAL_BREAKS = {
  changed: 'a line was changed',
  missing: 'lines are missing',
  moved: 'a line is not at its place',
  untied: 'a line was added outside the simulator',
  unreadable: 'a line does not read',
  start_missing: 'its first lines are missing',
  end_removed: 'lines were removed at its end',
  end_added: 'lines were added at its end outside the simulator',
  end_unknown: 'the end the simulator had written down is missing or does not read',
};
const DIFFERENCE_WHAT = {
  no_line: 'no line of the journal says where it comes from',
  changed: 'not as its last line of the journal left it',
  missing: 'in the journal, but not in the accounts file',
};

// The journal's state as one line: { text, warn }.
function journalText(journal) {
  const before = journal.before > 0 ? ' (' + journal.before + ' written before the check existed)' : '';
  if (journal.state === 'whole') return { text: 'Journal: it holds. ' + journal.tied + ' line(s) tied to one another' + before + '.', warn: false };
  if (journal.state === 'not_started') return { text: 'Journal: no line is tied yet' + before + '.', warn: false };
  if (journal.state === 'unreadable') return { text: 'Journal: the simulator could not read it.', warn: true };
  const first = journal.first || {};
  const what = JOURNAL_BREAKS[first.kind] || 'it does not hold';
  const where = first.line ? ' at line ' + first.line : '';
  return { text: 'Journal: it does not hold, in ' + (journal.breaks ?? '?') + ' place(s). The first' + where + ': ' + what + '.', warn: true };
}

// The accounts against the journal as one line: { text, warn }.
function accountsText(accounts) {
  if (!accounts.readable) return { text: 'Accounts: the simulator could not read its accounts file.', warn: true };
  const c = accounts.counts || {};
  const differing = (c.no_line || 0) + (c.changed || 0) + (c.missing || 0);
  if (differing === 0) return { text: 'Accounts: ' + (accounts.compared ?? '?') + ' compared with the journal, each as its last line says.', warn: false };
  return { text: 'Accounts: ' + differing + ' not as the journal says (of ' + (accounts.compared ?? '?') + ' compared). Each was changed outside the simulator.', warn: true };
}

// What the check found, as lines: the journal, the accounts, then each account that differs.
function checkLines(check) {
  if (!check) return [{ text: 'This simulator does not check its journal (before 0.90.0).', warn: false }];
  const lines = [journalText(check.journal), accountsText(check.accounts)];
  for (const d of check.accounts.differences || []) {
    lines.push({ text: d.provider + '/' + d.clientId + ': ' + (DIFFERENCE_WHAT[d.kind] || d.kind) + '.', warn: true });
  }
  return lines;
}

function auditWhat(e) {
  let verb = AUDIT_WHAT[e.action] || e.action || '?';
  if (e.action === 'subscription_key_set') verb = 'new subscription key (' + (e.alone ? 'alone' : 'beside the token') + ') for';
  if (e.clientId) return verb + ' ' + e.provider + '/' + e.clientId;
  if (e.action === 'imported_clients_file' || e.action === 'accounts_recorded') return verb + ' (' + (e.count ?? '?') + ' accounts)';
  if (e.address) return verb + ' from ' + e.address;
  return verb;
}

// #930 PR 3: the statistics' columns, in the simulator's names.
const STATS_COLUMNS = [
  ['tokens', 'Tokens'], ['requests', 'Requests'], ['offers', 'Offers'], ['bookings', 'Bookings'],
  ['confirmations', 'Confirmed'], ['refunds', 'Refunds'], ['exchanges', 'Exchanges'],
  ['clientErrors', '4xx'], ['serverErrors', '5xx'],
];

const anyCount = (c) => STATS_COLUMNS.some(([key]) => (c?.[key] || 0) > 0);

function statsRow(doc, label, counters, strong) {
  const cells = STATS_COLUMNS.map(([key]) => el(doc, 'td', { class: 'num', text: String(counters?.[key] || 0) }));
  const name = strong ? el(doc, 'strong', { text: label }) : el(doc, 'code', { text: label });
  return el(doc, 'tr', {}, [el(doc, 'td', {}, [name]), ...cells]);
}

function statsProviderNode(doc, p) {
  const head = el(doc, 'tr', {}, [el(doc, 'th', { text: 'Account' }), ...STATS_COLUMNS.map(([, t]) => el(doc, 'th', { class: 'num', text: t }))]);
  const rows = (p.accounts || []).map((a) => statsRow(doc, a.clientId, a, false));
  if (anyCount(p.unidentified)) rows.push(statsRow(doc, 'account not known', p.unidentified, true));
  rows.push(statsRow(doc, 'Total', p.totals, true));
  const body = (p.accounts || []).length || anyCount(p.unidentified)
    ? el(doc, 'div', { class: 'table-wrap' }, [el(doc, 'table', {}, [el(doc, 'thead', {}, [head]), el(doc, 'tbody', {}, rows)])])
    : el(doc, 'div', { class: 'empty', text: 'Not used in this period.' });
  return el(doc, 'div', { class: 'card' }, [
    el(doc, 'div', { class: 'provider-head' }, [el(doc, 'h3', {}, [el(doc, 'code', { text: p.provider }), ' ' + (p.name || '')])]),
    body,
  ]);
}

function statsNode(doc, stats) {
  const period = el(doc, 'p', { class: 'muted', text: 'From ' + (stats.from || '?') + ' to ' + (stats.to || '?') + ' (UTC days).' });
  return el(doc, 'div', {}, [period, ...(stats.providers || []).map((p) => statsProviderNode(doc, p))]);
}

// #930 PR 4: the test sets OSCAR sent to the simulator, per provider and user.
const RUN_COLUMNS = [
  ['sets', 'Sets'], ['scenarios', 'Scenarios'], ['scenariosPerSet', 'Scenarios per set'],
  ['scenariosFailed', 'Scenarios failed'], ['failedChecks', 'Failed checks'],
];

function runsRow(doc, label, counts, strong) {
  const cells = RUN_COLUMNS.map(([key]) => el(doc, 'td', { class: 'num', text: String(counts?.[key] ?? 0) }));
  const name = strong ? el(doc, 'strong', { text: label }) : el(doc, 'span', { text: label });
  return el(doc, 'tr', {}, [el(doc, 'td', {}, [name]), ...cells]);
}

function runsNode(doc, body) {
  const providers = body.providers || [];
  if (providers.length === 0) return el(doc, 'div', { class: 'empty', text: 'No test set was run on the simulator in this period.' });
  return el(doc, 'div', {}, providers.map((p) => {
    const head = el(doc, 'tr', {}, [el(doc, 'th', { text: 'User' }), ...RUN_COLUMNS.map(([, t]) => el(doc, 'th', { class: 'num', text: t }))]);
    const rows = (p.users || []).map((u) => runsRow(doc, u.email || '(unknown user)', u, false));
    rows.push(runsRow(doc, 'Total', p.totals, true));
    return el(doc, 'div', { class: 'card' }, [
      el(doc, 'div', { class: 'provider-head' }, [el(doc, 'h3', {}, [el(doc, 'code', { text: p.provider })])]),
      el(doc, 'div', { class: 'table-wrap' }, [el(doc, 'table', {}, [el(doc, 'thead', {}, [head]), el(doc, 'tbody', {}, rows)])]),
    ]);
  }));
}

// #1010: the simulator's version, and what an older one lacks.
const VERSION_NEEDS = { trustedAddress: 'the trusted address of the OSCAR server', metrics: 'the figures in Grafana', subscriptionKeys: 'the subscription keys of the accounts', journalCheck: 'the check of the journal and of the accounts' };

function versionText(v) {
  if (!v?.version) return { text: 'Simulator version: not given (before 0.15.0).', warn: true };
  const lacking = Object.keys(VERSION_NEEDS).filter((k) => v.supports?.[k] === false)
    .map((k) => VERSION_NEEDS[k] + ' (' + (v.needs?.[k] || '?') + ')');
  if (lacking.length === 0) return { text: 'Simulator version ' + v.version + '.', warn: false };
  return { text: 'Simulator version ' + v.version + ': too old for ' + lacking.join(' and ') + '. Update the simulator.', warn: true };
}

// #1683: the check's lines above the journal, as text.
function checkNode(doc, check) {
  return el(doc, 'div', { class: 'journal-check' }, checkLines(check).map((line) => el(doc, 'p', { class: line.warn ? 'check-warn' : 'muted', text: line.text })));
}

function auditNode(doc, entries) {
  if (!entries.length) return el(doc, 'div', { class: 'empty', text: 'Nothing yet.' });
  const head = el(doc, 'tr', {}, ['When', 'Who', 'What'].map((t) => el(doc, 'th', { text: t })));
  const rows = entries.map((e) => el(doc, 'tr', {}, [
    el(doc, 'td', { text: whenText(e.at) }), el(doc, 'td', { text: e.by || '?' }), el(doc, 'td', { text: auditWhat(e) }),
  ]));
  return el(doc, 'table', {}, [el(doc, 'thead', {}, [head]), el(doc, 'tbody', {}, rows)]);
}

(function () {
  if (typeof document === 'undefined') return;
  const providers = document.getElementById('providers');
  if (!providers) return;
  const BASE = '/v1/admin/simulator';

  function showMsg(text, ok) {
    const el = document.getElementById('msg');
    el.textContent = text;
    el.className = 'msg ' + (ok ? 'msg-ok' : 'msg-err');
    el.style.display = 'block';
    setTimeout(() => { el.style.display = 'none'; }, 8000);
  }
  async function readError(res, fallback) {
    const d = await res.json().catch(() => ({}));
    return d.detail || d.title || fallback;
  }
  function reportError(e) { showMsg(e?.message || 'Something went wrong.', false); }
  function showEmpty(box, text) { box.replaceChildren(el(document, 'div', { class: 'empty', text })); }

  async function loadConfig() {
    const res = await fetch(BASE + '/config');
    if (!res.ok) { showMsg(await readError(res, 'Could not read the set-up.'), false); return null; }
    const cfg = await res.json();
    document.getElementById('sim-url').value = cfg.url || '';
    document.getElementById('config-state').textContent = cfg.keySet ? 'Key saved.' : 'Not set up yet.';
    loadVersion(cfg).catch(reportError);
    return cfg;
  }

  async function loadVersion(cfg) {
    const box = document.getElementById('sim-version');
    box.textContent = '';
    box.style.color = '';
    if (!cfg.url) return;
    const res = await fetch(BASE + '/version');
    if (!res.ok) { box.textContent = 'Simulator version: ' + await readError(res, 'could not be read.'); box.style.color = '#c62828'; return; }
    const shown = versionText(await res.json());
    box.textContent = shown.text;
    if (shown.warn) box.style.color = '#c62828';
  }

  async function loadAccounts() {
    const res = await fetch(BASE + '/accounts');
    if (!res.ok) { showEmpty(providers, await readError(res, 'Could not read the accounts.')); return; }
    const list = (await res.json()).providers || [];
    if (list.length === 0) { showEmpty(providers, 'The simulator has no provider.'); return; }
    providers.replaceChildren(...list.map((p) => providerNode(document, p)));
  }

  async function loadAudit() {
    const box = document.getElementById('audit');
    const res = await fetch(BASE + '/audit');
    if (!res.ok) { showEmpty(box, await readError(res, 'Could not read the audit.')); return; }
    const body = await res.json();
    box.replaceChildren(checkNode(document, body.check), auditNode(document, body.entries || []));
  }

  async function loadRuns(days) {
    const box = document.getElementById('runs');
    const res = await fetch(BASE + '/runs?days=' + encodeURIComponent(days));
    if (!res.ok) { showEmpty(box, await readError(res, 'Could not read the test sets.')); return; }
    box.replaceChildren(runsNode(document, await res.json()));
  }

  async function loadStats() {
    const box = document.getElementById('stats');
    const days = document.getElementById('stats-days').value;
    loadRuns(days).catch(reportError);
    const res = await fetch(BASE + '/stats?days=' + encodeURIComponent(days));
    if (!res.ok) { showEmpty(box, await readError(res, 'Could not read the statistics.')); return; }
    box.replaceChildren(statsNode(document, await res.json()));
  }

  async function saveConfig() {
    const url = document.getElementById('sim-url').value.trim();
    const keyField = document.getElementById('sim-key');
    const res = await fetch(BASE + '/config', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(keyField.value ? { url, key: keyField.value } : { url }),
    });
    if (!res.ok) { showMsg(await readError(res, 'Not saved.'), false); return; }
    keyField.value = '';
    showMsg('Saved: the simulator answered with this key.', true);
    await loadConfig();
    await loadAccounts();
  }

  async function removeConfig() {
    if (!confirm('Forget the simulator\'s address and key? The simulator itself is not changed.')) return;
    const res = await fetch(BASE + '/config', { method: 'DELETE' });
    if (!res.ok) { showMsg(await readError(res, 'Not removed.'), false); return; }
    showMsg('The address and key are forgotten.', true);
    await loadConfig();
    showEmpty(providers, 'Not set up.');
  }

  function showSecret(created) {
    const box = document.getElementById('new-secret');
    box.replaceChildren(secretNode(document, created));
    box.style.display = 'block';
    box.scrollIntoView({ behavior: 'smooth' });
  }

  async function add(provider) {
    const clientId = document.getElementById('add-id-' + provider).value.trim();
    const kind = document.getElementById('add-kind-' + provider).value;
    const res = await fetch(BASE + '/accounts/' + encodeURIComponent(provider), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(clientId ? { clientId } : { kind }),
    });
    if (!res.ok) { showMsg(await readError(res, 'The account was not added.'), false); return; }
    showSecret(await res.json());
    await loadAccounts();
  }

  async function reset(provider, clientId) {
    if (!confirm('Give ' + clientId + ' a new secret? The old one, and every token asked with it, stop working at once.')) return;
    const res = await fetch(BASE + '/accounts/' + encodeURIComponent(provider) + '/' + encodeURIComponent(clientId) + '/reset-secret', { method: 'POST' });
    if (!res.ok) { showMsg(await readError(res, 'No new secret.'), false); return; }
    showSecret(await res.json());
  }

  // #1631: a new subscription key for an account, beside its token or alone.
  async function giveKey(provider, clientId, alone) {
    const how = alone ? 'alone (no token)' : 'beside its token';
    if (!confirm('Give ' + clientId + ' a new subscription key, sent ' + how + '? Its earlier key stops working at once'
      + (alone ? '.' : ', and its token alone is refused from now on.'))) return;
    const res = await fetch(BASE + '/accounts/' + encodeURIComponent(provider) + '/' + encodeURIComponent(clientId) + '/subscription-key', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ alone }),
    });
    if (!res.ok) { showMsg(await readError(res, 'No subscription key.'), false); return; }
    const box = document.getElementById('new-secret');
    box.replaceChildren(keyNode(document, await res.json()));
    box.style.display = 'block';
    box.scrollIntoView({ behavior: 'smooth' });
    await loadAccounts();
  }

  async function removeKey(provider, clientId) {
    if (!confirm('Take back the subscription key of ' + clientId + '? It stops working at once, and the account sends its token alone again.')) return;
    const res = await fetch(BASE + '/accounts/' + encodeURIComponent(provider) + '/' + encodeURIComponent(clientId) + '/subscription-key', { method: 'DELETE' });
    if (!res.ok) { showMsg(await readError(res, 'The subscription key was not removed.'), false); return; }
    showMsg('The subscription key of ' + clientId + ' is removed.', true);
    await loadAccounts();
  }

  async function remove(provider, clientId) {
    if (!confirm('Delete ' + clientId + ' on ' + provider + '? Its tokens stop working at once. This cannot be undone.')) return;
    const res = await fetch(BASE + '/accounts/' + encodeURIComponent(provider) + '/' + encodeURIComponent(clientId), { method: 'DELETE' });
    if (!res.ok) { showMsg(await readError(res, 'The account was not deleted.'), false); return; }
    showMsg(clientId + ' deleted.', true);
    await loadAccounts();
  }

  async function copy() {
    await navigator.clipboard.writeText(document.getElementById('new-secret-value')?.textContent || '');
    showMsg('Copied.', true);
  }

  function hideSecret() {
    const box = document.getElementById('new-secret');
    box.replaceChildren();
    box.style.display = 'none';
  }

  function showTab(name) {
    const tab = ['audit', 'stats'].includes(name) ? name : 'accounts';
    for (const view of ['accounts', 'stats', 'audit']) {
      document.getElementById(view + '-view').style.display = tab === view ? '' : 'none';
      document.getElementById(view + '-help').style.display = tab === view ? '' : 'none';
    }
    for (const link of document.querySelectorAll('[data-tab]')) link.classList.toggle('active', link.dataset.tab === tab);
    if (tab === 'audit') loadAudit().catch(reportError);
    if (tab === 'stats') loadStats().catch(reportError);
  }

  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-action]');
    if (!el) return;
    const { action, provider, client } = el.dataset;
    if (action === 'save-config') saveConfig().catch(reportError);
    else if (action === 'remove-config') removeConfig().catch(reportError);
    else if (action === 'add') add(provider).catch(reportError);
    else if (action === 'reset') reset(provider, client).catch(reportError);
    else if (action === 'delete') remove(provider, client).catch(reportError);
    else if (action === 'key-with-token') giveKey(provider, client, false).catch(reportError);
    else if (action === 'key-alone') giveKey(provider, client, true).catch(reportError);
    else if (action === 'key-remove') removeKey(provider, client).catch(reportError);
    else if (action === 'copy') copy().catch(reportError);
    else if (action === 'hide-secret') hideSecret();
  });
  document.getElementById('stats-days').addEventListener('change', () => loadStats().catch(reportError));
  window.addEventListener('hashchange', () => showTab(location.hash.slice(1)));

  showTab(location.hash.slice(1));
  loadConfig().then((cfg) => {
    if (cfg?.keySet) return loadAccounts();
    showEmpty(providers, 'Enter the simulator\'s address and key above.');
    return null;
  }).catch(reportError);
})();
