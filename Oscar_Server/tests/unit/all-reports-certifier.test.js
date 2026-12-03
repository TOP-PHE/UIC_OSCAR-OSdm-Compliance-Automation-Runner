// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';
const { pageSource } = require('../helpers/page-source');

/**
 * #1533: All Reports gives a certifier the list of runs shared with it and
 * nothing else. Flag Delete, Purge, Restore, the selection boxes and the
 * pending-deletion card are the administrator's; the server refuses them to
 * anyone else (`POST /v1/runs/bulk-admin-action`).
 */

const path = require('node:path');
const vm = require('node:vm');

const PAGE = pageSource(path.join(__dirname, '../../public/admin.html'), 'utf8');

function loadFunction(name, context) {
  const lines = PAGE.split('\n');
  const start = lines.findIndex(l => l.startsWith(`function ${name}(`));
  const end = lines.findIndex((l, i) => i > start && l === '}');
  if (start < 0) throw new Error(`no function ${name}`);
  return vm.runInNewContext(`(${lines.slice(start, end + 1).join('\n')})`, context);
}

const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.codePointAt(0)};`);
const context = { esc, fmtDate: s => `date(${s})`, encodeURIComponent };
context.runActionsHtml = loadFunction('runActionsHtml', context);
const runRowHtml = loadFunction('runRowHtml', context);

const RUN = {
  id: '0e3ed932-1111-4222-8333-444455556666', company_name: 'DELTA', status: 'COMPLETED',
  submitted_by: 'tester@x.test', queued_at: '2026-11-24 18:35:52',
};
const cells = html => (html.match(/<td\b/g) || []).length;

test('a certifier gets the run, its company, status, author and date, and no control', () => {
  const row = runRowHtml(RUN, false);
  expect(row).toContain(`/run-detail.html?id=${RUN.id}`);
  expect(row).toContain('DELTA');
  expect(row).toContain('tester@x.test');
  expect(row).toContain('date(2026-11-24 18:35:52)');
  expect(cells(row)).toBe(5);
  expect(row).not.toContain('single-admin');
  expect(row).not.toContain('chk-run');
  expect(row).not.toContain('Flag Delete');
  expect(row).not.toContain('Purge');
});

test('the administrator keeps the selection box, Flag Delete and Purge', () => {
  const row = runRowHtml(RUN, true);
  expect(cells(row)).toBe(7);
  expect(row).toContain(`class="chk-run" value="${RUN.id}"`);
  expect(row).toContain('data-admin-action="soft_delete"');
  expect(row).toContain('data-admin-action="purge"');
  expect(row).not.toContain('data-admin-action="restore"');
});

test('a run the administrator deleted offers it Restore and Purge, and nobody else anything', () => {
  const deleted = { ...RUN, status: 'DELETED_BY_ADMIN', deleted_by: 'admin@x.test' };
  const admin = runRowHtml(deleted, true);
  expect(admin).toContain('data-admin-action="restore"');
  expect(admin).toContain('data-admin-action="purge"');
  expect(admin).not.toContain('data-admin-action="soft_delete"');
  const certifier = runRowHtml(deleted, false);
  expect(certifier).toContain('by admin@x.test');
  expect(certifier).not.toContain('single-admin');
});

test('the table draws its rows, columns and pending card for the administrator only', () => {
  expect(PAGE).toContain('mainRuns.map(r => runRowHtml(r, isAdmin))');
  expect(PAGE).toContain("pendingCard.style.display = isAdmin && pending.length > 0 ? 'block' : 'none';");
  expect(PAGE).toContain("document.querySelectorAll('#panel-reports .admin-only').forEach(el => { el.style.display = isAdmin ? '' : 'none'; });");
  expect(PAGE).toContain('<th class="admin-only"><input type="checkbox" id="chk-all-runs"');
  expect(PAGE).toContain('<th class="admin-only">Actions</th>');
});
