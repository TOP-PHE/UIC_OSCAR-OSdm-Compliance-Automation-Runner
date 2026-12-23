// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';
const { pageSource } = require('../helpers/page-source');

/**
 * admin-simulator-page.test.js — #930 PR 2: what the OSDM Simulator page
 * draws. The pure functions are lifted out of public/js/admin-simulator.js by
 * text, as api-keys-page.test.js does; the menu entry is checked in nav.js.
 */

const path = require('node:path');
const vm = require('node:vm');

const PUBLIC_DIR = path.resolve(__dirname, '../../public');
const read = rel => pageSource(path.join(PUBLIC_DIR, rel), 'utf8').replaceAll('\r\n', '\n');
const SOURCE = read('js/admin-simulator.js');

function lift(name, context) {
  const lines = SOURCE.split('\n');
  const start = lines.findIndex(l => l.startsWith(`function ${name}(`));
  if (start < 0) throw new Error(`${name} not found`);
  const end = lines.findIndex((l, i) => i > start && l === '}');
  return vm.runInNewContext(`(${lines.slice(start, end + 1).join('\n')})`, context, { filename: `admin-simulator.js#${name}` });
}

const AUDIT_WHAT = (() => {
  const lines = SOURCE.split('\n');
  const start = lines.findIndex(l => l.startsWith('const AUDIT_WHAT'));
  const end = lines.findIndex((l, i) => i > start && l === '};');
  return vm.runInNewContext(`${lines.slice(start, end + 1).join('\n')}\nAUDIT_WHAT`);
})();

// A stand-in document: elements keep their attributes and children as data,
// so a test sees exactly what the page would put on screen, and that nothing
// was ever parsed as HTML.
const fakeDoc = {
  createElement: (tag) => ({
    tag, attrs: {}, children: [],
    setAttribute(name, value) { this.attrs[name] = value; },
    appendChild(child) { this.children.push(child); return child; },
    set textContent(v) { this.children = [{ text: v }]; },
  }),
  createTextNode: (text) => ({ text }),
};
const textOf = (n) => (n.text !== undefined ? n.text : n.children.map(textOf).join(''));
const all = (n, pred, out = []) => {
  if (n.tag && pred(n)) out.push(n);
  for (const c of n.children || []) all(c, pred, out);
  return out;
};

const whenText = lift('whenText', { parseServerTs: undefined, Number });
const el = lift('el', { Object, String });
const KEY_STATES = (() => {
  const lines = SOURCE.split('\n');
  const start = lines.findIndex(l => l.startsWith('const KEY_STATES'));
  const end = lines.findIndex((l, i) => i > start && l === '};');
  return vm.runInNewContext(`${lines.slice(start, end + 1).join('\n')}\nKEY_STATES`);
})();
const keyState = lift('keyState', { KEY_STATES, Object });
const accountRow = lift('accountRow', { el, whenText, keyState, KEY_STATES, Object });
const keyNode = lift('keyNode', { el });
const providerNode = lift('providerNode', { el, accountRow });
const secretNode = lift('secretNode', { el });
const auditWhat = lift('auditWhat', { AUDIT_WHAT });
const auditNode = lift('auditNode', { el, whenText, auditWhat });
const STATS_COLUMNS = (() => {
  const lines = SOURCE.split('\n');
  const start = lines.findIndex(l => l.startsWith('const STATS_COLUMNS'));
  const end = lines.findIndex((l, i) => i > start && l === '];');
  return vm.runInNewContext(`${lines.slice(start, end + 1).join('\n')}\nSTATS_COLUMNS`);
})();
const anyCount = (c) => STATS_COLUMNS.some(([key]) => (c?.[key] || 0) > 0);
const statsRow = lift('statsRow', { el, String, STATS_COLUMNS });
const statsProviderNode = lift('statsProviderNode', { el, statsRow, anyCount, STATS_COLUMNS });
const statsNode = lift('statsNode', { el, statsProviderNode });
const RUN_COLUMNS = (() => {
  const lines = SOURCE.split('\n');
  const start = lines.findIndex(l => l.startsWith('const RUN_COLUMNS'));
  const end = lines.findIndex((l, i) => i > start && l === '];');
  return vm.runInNewContext(`${lines.slice(start, end + 1).join('\n')}\nRUN_COLUMNS`);
})();
const runsRow = lift('runsRow', { el, String, RUN_COLUMNS });
const runsNode = lift('runsNode', { el, runsRow, RUN_COLUMNS });

const GAMMA = {
  provider: 'gamma', name: 'Gamma <Rail>', osdmVersion: '3.8.0',
  accounts: [{ clientId: 'gamma.tst01', createdAt: '2026-10-23T07:00:00.000Z', lastTokenAt: null }],
};

test('a provider shows its accounts, each with New secret and Delete, and the add row', () => {
  const card = providerNode(fakeDoc, GAMMA);
  const text = textOf(card);
  expect(text).toContain('gamma Gamma <Rail>');
  expect(text).toContain('OSDM 3.8.0 · 1 accounts');
  expect(text).toContain('gamma.tst01');
  expect(text).toContain('none since the start');
  const buttons = all(card, (n) => n.tag === 'button').map((b) => b.attrs);
  expect(buttons).toEqual([
    expect.objectContaining({ 'data-action': 'reset', 'data-provider': 'gamma', 'data-client': 'gamma.tst01' }),
    expect.objectContaining({ 'data-action': 'delete', 'data-provider': 'gamma', 'data-client': 'gamma.tst01' }),
    expect.objectContaining({ 'data-action': 'add', 'data-provider': 'gamma' }),
  ]);
  expect(all(card, (n) => n.tag === 'input')[0].attrs.id).toBe('add-id-gamma');
  expect(all(card, (n) => n.tag === 'label')[0].attrs.for).toBe('add-id-gamma');
  expect(all(card, (n) => n.tag === 'option').map((o) => o.attrs.value)).toEqual(['tst', 'tstmgr']);
});

test('a provider without accounts says so', () => {
  expect(textOf(providerNode(fakeDoc, { ...GAMMA, accounts: [] }))).toContain('No account.');
});

test('text from an answer stays text: a client id with markup is a text node and an attribute value, never HTML', () => {
  const card = providerNode(fakeDoc, { ...GAMMA, accounts: [{ clientId: 'a"><img src=x>', createdAt: null }] });
  expect(all(card, (n) => n.tag === 'img')).toEqual([]);
  expect(all(card, (n) => n.tag === 'button')[0].attrs['data-client']).toBe('a"><img src=x>');
  expect(textOf(card)).toContain('a"><img src=x>');
});

test('a new secret is shown with Copy and Done', () => {
  const box = secretNode(fakeDoc, { provider: 'gamma', clientId: 'gamma<x>', clientSecret: 'ab'.repeat(32) });
  expect(textOf(box)).toContain('shown only once');
  expect(textOf(box)).toContain('Account gamma<x> on gamma:');
  expect(textOf(all(box, (n) => n.attrs.id === 'new-secret-value')[0])).toBe('ab'.repeat(32));
  expect(all(box, (n) => n.tag === 'button').map((b) => b.attrs['data-action'])).toEqual(['copy', 'hide-secret']);
});

// #1631: the subscription key of each account.
test('each account says what it sends besides its token, with the buttons that change it', () => {
  const row = (subscriptionKey) => accountRow(fakeDoc, 'gamma', { clientId: 'gamma.k', createdAt: null, subscriptionKey });
  const actions = (n) => all(n, (b) => b.tag === 'button').map((b) => b.attrs['data-action']);
  expect(textOf(row('none'))).toContain('none: its token alone');
  expect(actions(row('none'))).toEqual(['key-with-token', 'key-alone', 'reset', 'delete']);
  expect(textOf(row('withToken'))).toContain('beside its token');
  expect(actions(row('withToken'))).toEqual(['key-with-token', 'key-alone', 'key-remove', 'reset', 'delete']);
  expect(textOf(row('alone'))).toContain('alone, no token (Subscription key only)');
  expect(actions(row('alone'))).toEqual(['key-with-token', 'key-alone', 'key-remove', 'reset', 'delete']);
  // A simulator before 0.86.0 says nothing of keys: no button to ask it what it cannot do.
  for (const state of [undefined, null, 'constructor', '<b>x</b>']) {
    expect(textOf(row(state))).toContain('not known (simulator before 0.86.0)');
    expect(actions(row(state))).toEqual(['reset', 'delete']);
  }
  const buttons = all(row('alone'), (b) => b.tag === 'button').map((b) => b.attrs);
  expect(buttons[2]).toEqual(expect.objectContaining({ 'data-provider': 'gamma', 'data-client': 'gamma.k' }));
  expect(textOf(providerNode(fakeDoc, GAMMA))).toContain('Subscription key');
});

test('a new subscription key is shown once with Copy and Done, and says where it goes', () => {
  const alone = keyNode(fakeDoc, { provider: 'gamma', clientId: 'gamma<x>', subscriptionKey: 'cd'.repeat(32), alone: true });
  expect(textOf(alone)).toContain('shown only once');
  expect(textOf(alone)).toContain('Account gamma<x> on gamma. Alone: in API Config, choose the mode Subscription key only');
  expect(textOf(all(alone, (n) => n.attrs.id === 'new-secret-value')[0])).toBe('cd'.repeat(32));
  expect(all(alone, (n) => n.tag === 'button').map((b) => b.attrs['data-action'])).toEqual(['copy', 'hide-secret']);
  const beside = keyNode(fakeDoc, { provider: 'gamma', clientId: 'gamma.k', subscriptionKey: 'cd'.repeat(32), alone: false });
  expect(textOf(beside)).toContain('Beside the token: in API Config, keep the OAuth2 mode');
  expect(all(beside, (n) => n.tag === 'x')).toEqual([]);
});

test('the page sends the key actions to the route, and draws the key as text', () => {
  expect(SOURCE).toContain("else if (action === 'key-with-token') giveKey(provider, client, false).catch(reportError);");
  expect(SOURCE).toContain("else if (action === 'key-alone') giveKey(provider, client, true).catch(reportError);");
  expect(SOURCE).toContain("else if (action === 'key-remove') removeKey(provider, client).catch(reportError);");
  expect(SOURCE).toContain("'/subscription-key', {\n      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ alone }),");
  expect(SOURCE).toContain("'/subscription-key', { method: 'DELETE' });");
  expect(SOURCE).toContain('box.replaceChildren(keyNode(document, await res.json()));');
});

test('the audit says who did what, in words', () => {
  expect(auditWhat({ action: 'subscription_key_set', provider: 'gamma', clientId: 'gamma.k', alone: true })).toBe('new subscription key (alone) for gamma/gamma.k');
  expect(auditWhat({ action: 'subscription_key_set', provider: 'gamma', clientId: 'gamma.k', alone: false })).toBe('new subscription key (beside the token) for gamma/gamma.k');
  expect(auditWhat({ action: 'subscription_key_removed', provider: 'gamma', clientId: 'gamma.k' })).toBe('removed the subscription key of gamma/gamma.k');
  expect(auditWhat({ action: 'account_added', provider: 'zeta', clientId: 'zeta.tst04' })).toBe('added zeta/zeta.tst04');
  expect(auditWhat({ action: 'secret_reset', provider: 'zeta', clientId: 'zeta.tst04' })).toBe('new secret for zeta/zeta.tst04');
  expect(auditWhat({ action: 'imported_clients_file', count: 36 })).toBe('imported the clients file (36 accounts)');
  expect(auditWhat({ action: 'admin_key_refused', address: '203.0.113.9' })).toBe('refused a wrong key from 203.0.113.9');
  expect(auditWhat({ action: 'something_new' })).toBe('something_new');
  // #1683: the two lines the simulator writes by itself about its journal.
  expect(auditWhat({ action: 'accounts_recorded', count: 40 })).toBe('wrote down the accounts as they were found (40 accounts)');
  expect(auditWhat({ action: 'journal_break_found', kind: 'end_removed' })).toBe('found at its start that the journal\'s end was not the one it had written');
  const table = auditNode(fakeDoc, [{ at: '2026-10-23T07:00:00Z', by: 'admin<b>@x', action: 'account_deleted', provider: 'beta', clientId: 'beta.x' }]);
  expect(textOf(table)).toContain('admin<b>@x');
  expect(all(table, (n) => n.tag === 'b')).toEqual([]);
  expect(textOf(table)).toContain('deleted beta/beta.x');
  expect(textOf(auditNode(fakeDoc, []))).toBe('Nothing yet.');
});

test('the statistics show one table per provider: its accounts, the requests of no known account, the total', () => {
  const zero = Object.fromEntries(STATS_COLUMNS.map(([k]) => [k, 0]));
  const stats = {
    from: '2026-10-17', to: '2026-10-23',
    providers: [
      { provider: 'gamma', name: 'Gamma', totals: { ...zero, tokens: 3, requests: 9, offers: 2, clientErrors: 2 },
        unidentified: { ...zero, clientErrors: 1, requests: 1 },
        accounts: [{ clientId: 'gamma<b>', ...zero, tokens: 3, requests: 8, offers: 2, clientErrors: 1 }] },
      { provider: 'beta', name: 'Beta', totals: zero, unidentified: zero, accounts: [] },
    ],
  };
  const node = statsNode(fakeDoc, stats);
  const text = textOf(node);
  expect(text).toContain('From 2026-10-17 to 2026-10-23');
  expect(text).toContain('Not used in this period.');
  const rows = all(node, (n) => n.tag === 'tr').map((r) => r.children.map(textOf));
  expect(rows[0]).toEqual(['Account', 'Tokens', 'Requests', 'Offers', 'Bookings', 'Confirmed', 'Refunds', 'Exchanges', '4xx', '5xx']);
  expect(rows[1]).toEqual(['gamma<b>', '3', '8', '2', '0', '0', '0', '0', '1', '0']);
  expect(rows[2]).toEqual(['account not known', '0', '1', '0', '0', '0', '0', '0', '1', '0']);
  expect(rows[3]).toEqual(['Total', '3', '9', '2', '0', '0', '0', '0', '2', '0']);
  expect(all(node, (n) => n.tag === 'b')).toEqual([]);
  // Every counter the route passes on has its column.
  const passed = Object.keys(require('../../src/api/routes/admin-simulator').views.statsView({ providers: [{ provider: 'gamma', accounts: [] }] }, 1).providers[0].totals);
  expect(STATS_COLUMNS.map(([k]) => k)).toEqual(passed);
});

test('the test sets show one table per provider: its users and the total, from the route\'s counts', () => {
  const counts = { sets: 2, scenarios: 3, scenariosPerSet: 1.5, scenariosFailed: 1, failedChecks: 4 };
  const node = runsNode(fakeDoc, { providers: [{ provider: 'gamma', totals: counts, users: [{ email: 'tester<b>@x', ...counts }] }] });
  const rows = all(node, (n) => n.tag === 'tr').map((r) => r.children.map(textOf));
  expect(rows).toEqual([
    ['User', 'Sets', 'Scenarios', 'Scenarios per set', 'Scenarios failed', 'Failed checks'],
    ['tester<b>@x', '2', '3', '1.5', '1', '4'],
    ['Total', '2', '3', '1.5', '1', '4'],
  ]);
  expect(all(node, (n) => n.tag === 'b')).toEqual([]);
  expect(textOf(runsNode(fakeDoc, { providers: [] }))).toBe('No test set was run on the simulator in this period.');
  const { summarise } = require('../../src/utils/simulatorRuns');
  const keys = Object.keys(summarise([{ id: 'r', api_base_used: 'https://s.example/gamma', email: 'x' }], 'https://s.example')[0].totals);
  expect(RUN_COLUMNS.map(([k]) => k)).toEqual(keys);
});

test('the page sets no HTML from data: no innerHTML at all', () => {
  expect(SOURCE).not.toContain('innerHTML');
});

test('the menu offers the page to administrators, and the page loads its script after nav.js', () => {
  const nav = read('nav.js');
  const adminBlock = nav.slice(nav.indexOf('if (isAdmin) {'), nav.indexOf('} else if (isCertif) {'));
  expect(adminBlock).toContain("{ href: '/admin-simulator.html',     label: 'OSDM Simulator',   page: 'admin-simulator' }");
  const html = read('admin-simulator.html');
  expect(html.indexOf('/nav.js')).toBeLessThan(html.indexOf('/js/admin-simulator.js'));
  expect(html).toContain('id="oscar-nav" data-page="admin-simulator"');   // drawn by nav.js (#1423)
});

test('the page never keeps the key: the key field is cleared after a save and never filled from an answer', () => {
  expect(SOURCE).toContain("keyField.value = '';");
  expect(SOURCE).not.toMatch(/sim-key'\)\.value\s*=\s*cfg/);
  expect(SOURCE).not.toMatch(/localStorage|sessionStorage/);
});

// #1010: the simulator's version, and what an older one lacks.
test('the version line says what a simulator too old for OSCAR lacks, from the route\'s own answer', () => {
  const lines = SOURCE.split('\n');
  const start = lines.findIndex(l => l.startsWith('const VERSION_NEEDS'));
  const VERSION_NEEDS = vm.runInNewContext(`${lines[start]}\nVERSION_NEEDS`);
  const versionText = lift('versionText', { VERSION_NEEDS, Object });
  const { versionView } = require('../../src/api/routes/admin-simulator').views;
  // Every need the route names has its words on the page.
  expect(Object.keys(VERSION_NEEDS)).toEqual(Object.keys(versionView({ version: '1.0.0' }).needs));
  expect(versionText(versionView({ version: '0.90.0' }))).toEqual({ text: 'Simulator version 0.90.0.', warn: false });
  // #1683: the check of the journal and of the accounts needs 0.90.0.
  expect(versionText(versionView({ version: '0.86.0' }))).toEqual({
    text: 'Simulator version 0.86.0: too old for the check of the journal and of the accounts (0.90.0). Update the simulator.', warn: true });
  // #1631: the subscription keys of the accounts need 0.86.0.
  expect(versionText(versionView({ version: '0.85.0' }))).toEqual({
    text: 'Simulator version 0.85.0: too old for the subscription keys of the accounts (0.86.0) and the check of the journal and of the accounts (0.90.0). Update the simulator.', warn: true });
  expect(versionText(versionView({ version: '0.56.3' })).text).toBe(
    'Simulator version 0.56.3: too old for the figures in Grafana (0.57.0) and the subscription keys of the accounts (0.86.0) and the check of the journal and of the accounts (0.90.0). Update the simulator.');
  expect(versionText(versionView({ version: '0.55.0' })).text).toBe(
    'Simulator version 0.55.0: too old for the trusted address of the OSCAR server (0.56.0) and the figures in Grafana (0.57.0) and the subscription keys of the accounts (0.86.0) and the check of the journal and of the accounts (0.90.0). Update the simulator.');
  expect(versionText(versionView({ status: 'ok' }))).toEqual({ text: 'Simulator version: not given (before 0.15.0).', warn: true });
  expect(versionText(versionView({ version: '<b>1</b>' })).warn).toBe(true);
});

// #1683: what the simulator's check of its journal and of its accounts found.
describe('the check of the journal and of the accounts (#1683)', () => {
  const constOf = (name) => {
    const lines = SOURCE.split('\n');
    const start = lines.findIndex(l => l.startsWith(`const ${name} = {`));
    const end = lines.findIndex((l, i) => i > start && l === '};');
    return vm.runInNewContext(`${lines.slice(start, end + 1).join('\n')}\n${name}`);
  };
  const JOURNAL_BREAKS = constOf('JOURNAL_BREAKS');
  const DIFFERENCE_WHAT = constOf('DIFFERENCE_WHAT');
  const journalText = lift('journalText', { JOURNAL_BREAKS });
  const accountsText = lift('accountsText', {});
  const checkLines = lift('checkLines', { journalText, accountsText, DIFFERENCE_WHAT });
  const checkNode = lift('checkNode', { el, checkLines });
  const { checkView } = require('../../src/api/routes/admin-simulator').views;
  const whole = { checkedAt: 'x', journal: { state: 'whole', lines: 43, before: 2, tied: 41, breaks: 0, first: null }, accounts: { readable: true, compared: 40, counts: { no_line: 0, changed: 0, missing: 0 }, differences: [] } };

  test('a journal that holds and accounts as it says: two quiet lines', () => {
    expect(checkLines(checkView(whole))).toEqual([
      { text: 'Journal: it holds. 41 line(s) tied to one another (2 written before the check existed).', warn: false },
      { text: 'Accounts: 40 compared with the journal, each as its last line says.', warn: false },
    ]);
    expect(journalText({ state: 'whole', tied: 3, before: 0 }).text).toBe('Journal: it holds. 3 line(s) tied to one another.');
    expect(journalText({ state: 'not_started', before: 57 })).toEqual({ text: 'Journal: no line is tied yet (57 written before the check existed).', warn: false });
  });

  test('a journal that does not hold names its first place and what it is; one that does not read says so', () => {
    expect(journalText({ state: 'broken', breaks: 2, first: { line: 7, kind: 'missing' } })).toEqual({ text: 'Journal: it does not hold, in 2 place(s). The first at line 7: lines are missing.', warn: true });
    expect(journalText({ state: 'broken', breaks: 1, first: { line: null, kind: null } }).text).toBe('Journal: it does not hold, in 1 place(s). The first: it does not hold.');
    expect(journalText({ state: 'broken', breaks: null, first: null }).text).toBe('Journal: it does not hold, in ? place(s). The first: it does not hold.');
    expect(journalText({ state: 'unreadable' })).toEqual({ text: 'Journal: the simulator could not read it.', warn: true });
  });

  test('every kind of break the simulator knows has its words, and every kind of difference', () => {
    const { KINDS } = require('../../../OSDM_Simulator/src/journal');
    expect(Object.keys(JOURNAL_BREAKS).sort()).toEqual([...KINDS].sort());
    const { ACCOUNT_KINDS } = require('../../src/utils/simulatorMetricsText');
    expect(Object.keys(DIFFERENCE_WHAT)).toEqual(ACCOUNT_KINDS);
  });

  test('accounts that are not as the journal says are counted, then named one by one with what differs', () => {
    const check = checkView({ ...whole, accounts: { readable: true, compared: 40, counts: { no_line: 1, changed: 1, missing: 1 }, differences: [
      { provider: 'gamma', clientId: 'gamma.by-hand', kind: 'no_line' }, { provider: 'gamma', clientId: 'gamma.tst01', kind: 'changed' }, { provider: 'beta', clientId: 'beta.gone', kind: 'missing' },
    ] } });
    expect(checkLines(check).slice(1)).toEqual([
      { text: 'Accounts: 3 not as the journal says (of 40 compared). Each was changed outside the simulator.', warn: true },
      { text: 'gamma/gamma.by-hand: no line of the journal says where it comes from.', warn: true },
      { text: 'gamma/gamma.tst01: not as its last line of the journal left it.', warn: true },
      { text: 'beta/beta.gone: in the journal, but not in the accounts file.', warn: true },
    ]);
    expect(accountsText({ readable: false })).toEqual({ text: 'Accounts: the simulator could not read its accounts file.', warn: true });
  });

  test('a simulator that makes no check says so in one line', () => {
    expect(checkLines(null)).toEqual([{ text: 'This simulator does not check its journal (before 0.90.0).', warn: false }]);
  });

  test('the lines are drawn as text, a warning apart from a quiet line: an account\'s name with markup stays text', () => {
    const check = checkView({ ...whole, accounts: { readable: true, compared: 1, counts: { no_line: 1, changed: 0, missing: 0 }, differences: [{ provider: 'gamma', clientId: '<img src=x onerror=1>', kind: 'no_line' }] } });
    const node = checkNode(fakeDoc, check);
    expect(node.children.map((p) => [p.tag, p.attrs.class])).toEqual([['p', 'muted'], ['p', 'check-warn'], ['p', 'check-warn']]);
    expect(textOf(node.children[2])).toBe('gamma/<img src=x onerror=1>: no line of the journal says where it comes from.');
    expect(all(node, (n) => n.tag === 'img')).toEqual([]);
  });

  test('the page draws the check above the journal, from the audit\'s own answer', () => {
    expect(SOURCE).toContain('box.replaceChildren(checkNode(document, body.check), auditNode(document, body.entries || []));');
  });
});
