// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * admin-review.js — the Account Review page (#1684): the periodic review of
 * the accounts, read from GET /v1/admin/account-review. It reads and changes
 * nothing. Everything is drawn as text nodes: an address, a company's name or
 * a role comes from the database and is never parsed as HTML.
 */

// One piece of the page: a tag, a class, a text, children.
function piece(doc, tag, className, text, children) {
  const made = doc.createElement(tag);
  if (className) made.setAttribute('class', className);
  if (text !== undefined && text !== null) made.textContent = String(text);
  for (const child of children || []) made.appendChild(child);
  return made;
}

// A date of the answer, as its day; a dash when there is none.
function dayOf(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : '—';
}

const ROLE_WORDS = {
  administrator: 'administrator',
  certification_user: 'certifier',
  test_manager: 'Test Manager',
  company_user: 'tester',
  api_client: 'Company API account',
};

function roleWord(role) {
  return Object.hasOwn(ROLE_WORDS, role) ? ROLE_WORDS[role] : String(role || '?');
}

const WAITING_WORDS = {
  invited: 'invited, link good until',
  invitation_expired: 'invited, link ran out on',
  not_approved: 'waiting for an approval',
};

function waitingText(line) {
  const words = Object.hasOwn(WAITING_WORDS, line.kind) ? WAITING_WORDS[line.kind] : String(line.kind || '?');
  return line.until ? words + ' ' + dayOf(line.until) : words;
}

// The words of the route's reasons (utils/accountReview.js KEY_REASONS).
const KEY_REASON_WORDS = {
  old: 'made more than a year ago',
  never_used: 'never used',
  not_used_lately: 'not used for the period',
  depositor: 'deposited by someone who can no longer use it',
};

function reasonsText(reasons) {
  return (reasons || []).map((reason) => (Object.hasOwn(KEY_REASON_WORDS, reason) ? KEY_REASON_WORDS[reason] : String(reason))).join('; ');
}

const KEY_KIND_WORDS = { api_key: 'read-only API key', account_key: 'key of a Company API account' };

const LINE_WORDS = {
  user_invited: 'invited by an administrator',
  company_user_invited: 'invited by a Test Manager',
  access_request_confirmed: 'access request confirmed',
  access_first_test_manager: 'first Test Manager of its company',
  user_approved: 'approved by an administrator',
  bootstrap_account_created: 'made by the bootstrap route',
  user_role_changed: 'role changed by an administrator',
  company_user_role_changed: 'role changed by a Test Manager',
};

function lineWord(name) {
  return Object.hasOwn(LINE_WORDS, name) ? LINE_WORDS[name] : String(name || '?');
}

// The sections, in the order of the page: the count's words, what a line
// means, the columns, and the cells of a line.
const SECTIONS = [
  {
    key: 'adminsWithoutSecondFactor',
    tile: 'Administrators without a second factor',
    title: 'Administrators without a second factor',
    about: 'An administrator sets up a second factor at its first sign-in. One listed here has not signed in since the second factor is required, or was invited and never came. An account nobody needs any more is deleted in Manage Users.',
    columns: ['Address', 'Made', 'Last sign-in', 'Note'],
    cells: (line) => [line.email, dayOf(line.createdAt), dayOf(line.lastSignInAt), line.invited ? 'invitation not taken up' : ''],
  },
  {
    key: 'noOrigin',
    tile: 'Accounts with no line of origin',
    title: 'Accounts with no line saying where they come from',
    about: 'Every account is made by an invitation, an access request confirmed, an approval, or as a Company API account, and each writes a line in the audit log. An account listed here was made after the first such line and has none: it was not made through OSCAR\'s pages, or its address was changed since. Ask who made it.',
    columns: ['Address', 'Role', 'Company', 'Made', 'State'],
    cells: (line) => [line.email, roleWord(line.role), line.company || '—', dayOf(line.createdAt), line.status],
  },
  {
    key: 'roleDiffers',
    tile: 'Roles that are not the audit log\'s',
    title: 'Roles that are not what the audit log says',
    about: 'The latest line of the audit log about the account\'s role (its invitation, its approval or a change of role) names another role than the account has now. A role is changed in Manage Users, which writes such a line: one changed otherwise was changed outside OSCAR\'s pages.',
    columns: ['Address', 'Company', 'Role now', 'Role in the line', 'The line', 'Written', 'By'],
    cells: (line) => [line.email, line.company || '—', roleWord(line.role), roleWord(line.lineRole), lineWord(line.line), dayOf(line.lineAt), line.lineBy || '—'],
  },
  {
    key: 'notSignedIn',
    tile: 'Accounts that did not sign in for the period',
    title: 'Accounts that did not sign in for the period',
    about: 'Accounts in use (not an invitation, not a Company API account) whose last sign-in is older than the period, or that never signed in and were made before it. An account nobody uses is an account nobody watches: its company\'s Test Manager deletes it, or an administrator for an account of the platform.',
    columns: ['Address', 'Role', 'Company', 'Made', 'Last sign-in'],
    cells: (line) => [line.email, roleWord(line.role), line.company || '—', dayOf(line.createdAt), line.lastSignInAt ? dayOf(line.lastSignInAt) : 'never'],
  },
  {
    key: 'waiting',
    tile: 'Invitations not taken up, accounts not approved',
    title: 'Invitations not taken up, accounts not approved',
    about: 'An invitation whose link ran out is dropped when its address is invited again. An account that waits for an approval is approved or deleted in Manage Users.',
    columns: ['Address', 'Role', 'Company', 'Made', 'State'],
    cells: (line) => [line.email, roleWord(line.role), line.company || '—', dayOf(line.createdAt), waitingText(line)],
  },
  {
    key: 'keys',
    tile: 'Keys worth a look',
    title: 'Keys that still work and are worth a look',
    about: 'Read-only API keys, and the public keys of Company API accounts, that still work. A key deposited by someone who is no longer an active Test Manager of its company is refused until another Test Manager revokes it and deposits it again. The company\'s Test Managers manage their keys (API keys, API accounts); a key nobody uses is revoked.',
    columns: ['Kind', 'Company', 'Key', 'Deposited by', 'Made', 'Last used', 'Expires', 'Why'],
    cells: (line) => [
      Object.hasOwn(KEY_KIND_WORDS, line.kind) ? KEY_KIND_WORDS[line.kind] : String(line.kind || '?'), line.company || '—', line.id,
      line.depositedBy || 'nobody (the account is gone)', dayOf(line.createdAt), line.lastUsedAt ? dayOf(line.lastUsedAt) : 'never', dayOf(line.expiresAt), reasonsText(line.reasons),
    ],
  },
];

// The accounts made before the audit log noted origins: said apart, under the origins.
const BEFORE = {
  key: 'noOriginBefore',
  columns: ['Address', 'Role', 'Company', 'Made', 'State'],
  cells: (line) => [line.email, roleWord(line.role), line.company || '—', dayOf(line.createdAt), line.status],
};

function tableOf(doc, columns, cells, lines) {
  const head = piece(doc, 'tr', null, null, columns.map((column) => piece(doc, 'th', null, column)));
  const rows = lines.map((line) => piece(doc, 'tr', null, null, cells(line).map((cell) => piece(doc, 'td', null, cell))));
  return piece(doc, 'div', 'table-wrap', null, [piece(doc, 'table', null, null, [piece(doc, 'thead', null, null, [head]), piece(doc, 'tbody', null, null, rows)])]);
}

function cutNote(doc, section) {
  return section.cut ? [piece(doc, 'p', 'muted', 'The first ' + section.lines.length + ' of ' + section.count + ' are listed.')] : [];
}

// What is said under the origins of the accounts made before any origin line.
function beforeNode(doc, review) {
  const before = review.noOriginBefore;
  if (!before || before.count === 0) return [];
  const since = review.firstOriginLineAt ? 'before ' + dayOf(review.firstOriginLineAt) + ', the day of the audit log\'s first line of origin' : 'while the audit log holds no line of origin';
  const words = before.count + ' account(s) were made ' + since + ': nothing could say where they come from. They are listed for the record.';
  const fold = piece(doc, 'details', null, null, [piece(doc, 'summary', 'muted', words), tableOf(doc, BEFORE.columns, BEFORE.cells, before.lines), ...cutNote(doc, before)]);
  return [fold];
}

function sectionNode(doc, def, review) {
  const section = review[def.key] || { count: 0, lines: [], cut: false };
  const title = def.key === 'notSignedIn' ? def.title.replace('the period', review.days + ' days') : def.title;
  const children = [piece(doc, 'h3', null, title + ' (' + section.count + ')'), piece(doc, 'p', 'about', def.about)];
  if (section.count === 0) children.push(piece(doc, 'div', 'empty', 'None.'));
  else children.push(tableOf(doc, def.columns, def.cells, section.lines), ...cutNote(doc, section));
  if (def.key === 'noOrigin') children.push(...beforeNode(doc, review));
  const card = piece(doc, 'div', 'card', null, children);
  card.setAttribute('id', 'review-' + def.key);
  return card;
}

// The counts first: one tile per section, a warning's colour when it counts something.
function countsNode(doc, review) {
  const tiles = SECTIONS.map((def) => {
    const count = review.counts?.[def.key] ?? 0;
    const words = def.key === 'notSignedIn' ? def.tile.replace('the period', review.days + ' days') : def.tile;
    const tile = piece(doc, 'a', count > 0 ? 'tile tile-warn' : 'tile', null, [piece(doc, 'span', 'tile-count', count), piece(doc, 'span', 'tile-words', words)]);
    tile.setAttribute('href', '#review-' + def.key);
    return tile;
  });
  return piece(doc, 'div', 'tiles', null, tiles);
}

function readText(review) {
  return 'Read on ' + dayOf(review.generatedAt) + ' at ' + String(review.generatedAt || '').slice(11, 16) + ' UTC: ' + review.accounts + ' account(s).';
}

function showMessage(text) {
  const box = document.getElementById('msg');
  box.textContent = text;
  box.className = text ? 'msg error' : 'msg';
  box.style.display = text ? 'block' : 'none';
}

async function loadReview() {
  const days = document.getElementById('review-days').value;
  const counts = document.getElementById('counts');
  const sections = document.getElementById('sections');
  showMessage('');
  try {
    const res = await fetch('/v1/admin/account-review?days=' + encodeURIComponent(days));
    if (res.status === 401) return;
    const body = await res.json();
    if (!res.ok) {
      showMessage(body.detail || 'The review could not be read.');
      return;
    }
    document.getElementById('review-read').textContent = readText(body);
    counts.replaceChildren(countsNode(document, body));
    sections.replaceChildren(...SECTIONS.map((def) => sectionNode(document, def, body)));
  } catch (error) {
    console.error('The review could not be read', error);
    showMessage('The review could not be read. Check the connection and try again.');
  }
}

if (typeof document !== 'undefined' && document.getElementById('review-days')) {
  document.getElementById('review-days').addEventListener('change', () => { loadReview().catch(() => {}); });
  document.getElementById('review-refresh').addEventListener('click', () => { loadReview().catch(() => {}); });
  loadReview().catch(() => {});
}
