// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * admin-review-page.test.js — #1684: what the Account Review page draws from
 * the route's answer. The page's script is run whole in a context with no
 * page behind it (it then starts nothing), and its functions are called on an
 * answer made by the route's own rules (utils/accountReview.js).
 */

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Review = require('../../src/utils/accountReview');

const PUBLIC_DIR = path.resolve(__dirname, '../../public');
const read = (rel) => fs.readFileSync(path.join(PUBLIC_DIR, rel), 'utf8').replaceAll('\r\n', '\n');
const SOURCE = read('js/admin-review.js');
const HTML = read('admin-review.html');

// A document that keeps what is made, so a test sees exactly what the page
// would put on screen, and that nothing was ever parsed as HTML.
const fakeDoc = {
  createElement: (tag) => ({
    tag, attrs: {}, children: [],
    setAttribute(name, value) { this.attrs[name] = value; },
    appendChild(child) { this.children.push(child); return child; },
    set textContent(v) { this.children = [{ text: v }]; },
  }),
  getElementById: () => null,
};
const textOf = (n) => (n.text === undefined ? n.children.map(textOf).join('') : n.text);
const all = (n, pred, out = []) => {
  if (n.tag && pred(n)) out.push(n);
  for (const c of n.children || []) all(c, pred, out);
  return out;
};
const rowsOf = (node) => all(node, (n) => n.tag === 'tr').map((tr) => tr.children.map(textOf));

const page = vm.runInNewContext(
  `${SOURCE}\n;({ piece, dayOf, roleWord, waitingText, reasonsText, lineWord, tableOf, sectionNode, countsNode, beforeNode, readText, SECTIONS, BEFORE, KEY_REASON_WORDS, LINE_WORDS, WAITING_WORDS, KEY_KIND_WORDS, ROLE_WORDS })`,
  { document: fakeDoc, console, Object, String }, { filename: 'admin-review.js' });

const DAY = 24 * 3600 * 1000;
const NOW = Date.parse('2026-12-23T20:00:00Z');
const ago = (days) => new Date(NOW - days * DAY).toISOString().slice(0, 19).replace('T', ' ');
const user = (email, extra = {}) => ({ id: `id-${email}`, email, role: 'company_user', status: 'active', company_name: 'A Co', created_at: ago(5), mfa_enabled_at: null, invited_until: null, ...extra });

// An answer with one line in every list, made by the route's own rules.
const answer = Review.reviewOf({
  users: [
    user('first@a.example', { created_at: ago(100) }),
    user('admin@a.example', { role: 'administrator', created_at: ago(50) }),
    user('nobody@a.example', { created_at: ago(40) }),
    user('before@a.example', { created_at: ago(400), status: 'suspended' }),
    user('stale@a.example', { created_at: ago(300) }),
    user('invited@a.example', { created_at: ago(3), invited_until: new Date(NOW + DAY).toISOString() }),
    user('by-hand@a.example', { role: 'test_manager', created_at: ago(20) }),
  ],
  lines: [
    { id: 1, event_type: 'user_invited:first@a.example:company_user', email: 'root@a.example', created_at: ago(100) },
    { id: 2, event_type: 'user_invited:admin@a.example:administrator', email: 'root@a.example', created_at: ago(50) },
    { id: 3, event_type: 'company_user_invited:stale@a.example:company_user', email: 'tm@a.example', created_at: ago(300) },
    { id: 4, event_type: 'company_user_invited:invited@a.example:company_user', email: 'tm@a.example', created_at: ago(3) },
    { id: 5, event_type: 'company_user_invited:by-hand@a.example:company_user', email: 'tm@a.example', created_at: ago(20) },
  ],
  signIns: [{ user_id: 'id-first@a.example', at: ago(1) }, { user_id: 'id-nobody@a.example', at: ago(1) }, { user_id: 'id-by-hand@a.example', at: ago(1) }, { user_id: 'id-stale@a.example', at: ago(200) }],
  apiKeys: [{ id: 'abcdef0123456789', company_id: 'c', company_name: 'A Co', created_by: 'u', depositor_email: 'gone@a.example', created_at: ago(500), last_used_at: null, expires_at: new Date(NOW + DAY).toISOString() }],
  accountKeys: [],
}, { nowMs: NOW, days: 90, normalizeRole: (r) => r, isApiAccount: () => false, depositorStands: () => false });

describe('what the route answers and what the page knows are the same things', () => {
  test('one section per count, in the page\'s order, and the accounts made before the lines under the origins', () => {
    const keys = page.SECTIONS.map((s) => s.key);
    expect([...keys, page.BEFORE.key].sort()).toEqual(Object.keys(answer.counts).sort());
    expect(keys).toEqual(['adminsWithoutSecondFactor', 'noOrigin', 'roleDiffers', 'notSignedIn', 'waiting', 'keys']);
  });

  test('every reason of a key, every line that can say a role and every kind of waiting has its words', () => {
    expect(Object.keys(page.KEY_REASON_WORDS)).toEqual(Review.KEY_REASONS);
    const sayARole = [...Object.keys(Review.ORIGIN_LINES).filter((name) => Review.ORIGIN_LINES[name].role !== undefined), ...Review.ROLE_LINES];
    expect(Object.keys(page.LINE_WORDS).sort()).toEqual(sayARole.sort());
    expect(Object.keys(page.WAITING_WORDS)).toEqual(['invited', 'invitation_expired', 'not_approved']);
    expect(Object.keys(page.KEY_KIND_WORDS)).toEqual(['api_key', 'account_key']);
  });

  test('the periods offered are the route\'s, the default selected', () => {
    const options = [...HTML.matchAll(/<option value="(\d+)"( selected)?>/g)].map((m) => [Number(m[1]), Boolean(m[2])]);
    expect(options.map(([days]) => days)).toEqual(Review.PERIODS);
    expect(options.filter(([, selected]) => selected).map(([days]) => days)).toEqual([Review.DEFAULT_DAYS]);
  });
});

describe('the counts first', () => {
  test('one tile per section, with its count; a count above zero is drawn as a warning and leads to its section', () => {
    const tiles = page.countsNode(fakeDoc, answer).children;
    expect(tiles.map((t) => [textOf(t.children[0]), t.attrs.class, t.attrs.href])).toEqual(page.SECTIONS.map((s) => ['1', 'tile tile-warn', `#review-${s.key}`]));
    const none = page.countsNode(fakeDoc, { counts: {}, days: 30 }).children;
    expect(none.map((t) => [textOf(t.children[0]), t.attrs.class])).toEqual(page.SECTIONS.map(() => ['0', 'tile']));
    expect(textOf(tiles[3].children[1])).toBe('Accounts that did not sign in for 90 days');
  });
});

describe('then the lines behind each count', () => {
  const section = (key) => page.sectionNode(fakeDoc, page.SECTIONS.find((s) => s.key === key), answer);

  test('a section says its count, what a line means, then its lines under their columns', () => {
    const node = section('adminsWithoutSecondFactor');
    expect(node.attrs).toEqual({ class: 'card', id: 'review-adminsWithoutSecondFactor' });
    expect(textOf(node.children[0])).toBe('Administrators without a second factor (1)');
    expect(node.children[1].attrs.class).toBe('about');
    expect(rowsOf(node)).toEqual([['Address', 'Made', 'Last sign-in', 'Note'], ['admin@a.example', '2026-11-03', '—', '']]);
  });

  test('the lines of each section, as words', () => {
    expect(rowsOf(section('noOrigin'))[1]).toEqual(['nobody@a.example', 'tester', 'A Co', '2026-11-13', 'active']);
    expect(rowsOf(section('roleDiffers'))[1]).toEqual(['by-hand@a.example', 'A Co', 'Test Manager', 'tester', 'invited by a Test Manager', '2026-12-03', 'tm@a.example']);
    expect(rowsOf(section('notSignedIn'))[1]).toEqual(['stale@a.example', 'tester', 'A Co', '2026-02-26', '2026-06-06']);
    expect(rowsOf(section('waiting'))[1]).toEqual(['invited@a.example', 'tester', 'A Co', '2026-12-20', 'invited, link good until 2026-12-24']);
    expect(rowsOf(section('keys'))[1]).toEqual(['read-only API key', 'A Co', 'abcdef01', 'gone@a.example', '2025-08-10', 'never', '2026-12-24',
      'made more than a year ago; never used; deposited by someone who can no longer use it']);
    expect(textOf(section('notSignedIn').children[0])).toBe('Accounts that did not sign in for 90 days (1)');
  });

  test('the accounts made before the audit log noted origins are folded under the origins, with the day of its first line', () => {
    const fold = section('noOrigin').children.at(-1);
    expect(fold.tag).toBe('details');
    expect(textOf(fold.children[0])).toBe('1 account(s) were made before 2026-09-14, the day of the audit log\'s first line of origin: nothing could say where they come from. They are listed for the record.');
    expect(rowsOf(fold)[1]).toEqual(['before@a.example', 'tester', 'A Co', '2025-11-18', 'suspended']);
    expect(page.beforeNode(fakeDoc, { noOriginBefore: { count: 0, lines: [] } })).toEqual([]);
    const noLine = page.beforeNode(fakeDoc, { noOriginBefore: { count: 2, lines: [], cut: false }, firstOriginLineAt: null });
    expect(textOf(noLine[0].children[0])).toContain('2 account(s) were made while the audit log holds no line of origin');
  });

  test('a section that counts nothing says None; a list that was cut says how many are listed', () => {
    const empty = page.sectionNode(fakeDoc, page.SECTIONS[0], { days: 90 });
    expect(empty.children.map((c) => c.attrs.class)).toEqual([undefined, 'about', 'empty']);
    expect(textOf(empty.children[2])).toBe('None.');
    const cut = page.sectionNode(fakeDoc, page.SECTIONS[4], { days: 90, waiting: { count: 507, cut: true, lines: [answer.waiting.lines[0]] } });
    expect(textOf(cut.children.at(-1))).toBe('The first 1 of 507 are listed.');
  });

  test('words the page does not know are shown as they come; a key nobody deposited says so', () => {
    expect([page.roleWord('auditor'), page.lineWord('made_some_other_way'), page.reasonsText(['old', 'made_up']), page.waitingText({ kind: 'held' })])
      .toEqual(['auditor', 'made_some_other_way', 'made more than a year ago; made_up', 'held']);
    expect(page.roleWord('constructor')).toBe('constructor');
    const line = { kind: 'account_key', id: '12345678', company: null, depositedBy: null, createdAt: null, lastUsedAt: '2026-12-01T00:00:00.000Z', expiresAt: null, reasons: ['depositor'] };
    expect(page.SECTIONS[5].cells(line)).toEqual(['key of a Company API account', '—', '12345678', 'nobody (the account is gone)', '—', '2026-12-01', '—', 'deposited by someone who can no longer use it']);
  });

  test('text from the database stays text: an address with markup is a text node, never HTML', () => {
    const hostile = { ...answer, noOrigin: { count: 1, cut: false, lines: [{ ...answer.noOrigin.lines[0], email: '<img src=x onerror=alert(1)>@a.example', company: '<b>Co</b>' }] } };
    const node = page.sectionNode(fakeDoc, page.SECTIONS[1], hostile);
    expect(rowsOf(node)[1].slice(0, 3)).toEqual(['<img src=x onerror=alert(1)>@a.example', 'tester', '<b>Co</b>']);
    expect(all(node, (n) => n.tag === 'img' || n.tag === 'b')).toEqual([]);
    expect(SOURCE).not.toMatch(/innerHTML|insertAdjacentHTML|outerHTML|document\.write/);
  });

  test('the head says when the review was read and how many accounts', () => {
    expect(page.readText(answer)).toBe('Read on 2026-12-23 at 20:00 UTC: 7 account(s).');
    expect([page.dayOf(null), page.dayOf('soon'), page.dayOf('2026-12-23 20:00:00')]).toEqual(['—', '—', '2026-12-23']);
  });
});

describe('the page in OSCAR', () => {
  test('the menu offers it to administrators only, and the page loads its script after nav.js', () => {
    const nav = read('nav.js');
    const adminBlock = nav.slice(nav.indexOf('if (isAdmin) {'), nav.indexOf('} else if (isCertif) {'));
    expect(adminBlock).toContain("{ href: '/admin-review.html',        label: 'Account Review',   page: 'admin-review'    }");
    expect(nav.split('admin-review.html')).toHaveLength(2);
    expect(HTML.indexOf('/nav.js')).toBeLessThan(HTML.indexOf('/js/admin-review.js'));
    expect(HTML).toContain('id="oscar-nav" data-page="admin-review"');
    for (const id of ['msg', 'review-days', 'review-refresh', 'review-read', 'counts', 'sections']) expect([id, HTML.includes(`id="${id}"`)]).toEqual([id, true]);
  });

  test('it reads one route, with the period chosen, and writes nothing anywhere', () => {
    expect(SOURCE.match(/fetch\(/g)).toHaveLength(1);
    expect(SOURCE).toContain("fetch('/v1/admin/account-review?days=' + encodeURIComponent(days))");
    expect(SOURCE).not.toMatch(/method:|localStorage|sessionStorage/);
  });
});
