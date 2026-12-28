// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * report-builder-files.test.js — the Report Builder's script is two files
 * (#1728): report-builder.js, then report-builder-coverage.js, the coverage
 * report, which was the end of the first and moved as it was.
 *
 * No browser here. The files are read as text, and run in a bare `vm`
 * context whose page takes what the scripts do when they load: what they
 * ask the server, in which order, and what they wire. The lists below are
 * what the one file did before the cut.
 */

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { pageSource, PUBLIC_DIR } = require('../helpers/page-source');

const read = (rel) => fs.readFileSync(path.join(PUBLIC_DIR, rel), 'utf8').replaceAll('\r\n', '\n');
const PAGE = read('report-builder.html');
const FIRST = read('js/report-builder.js');
const COVERAGE = read('js/report-builder-coverage.js');

// The names a page file declares at its top level: every one is at column 0.
function declared(code) {
  const names = [];
  for (const line of code.split('\n')) {
    const m = /^(?:async function|function|const|let|var) ([A-Za-z_$][\w$]*)/.exec(line);
    if (m) names.push(m[1]);
  }
  return names;
}
// The names a `/* global a, b */` line of a file's head gives.
const globalsOf = (line) => (/^\/\* global ([^*]+) \*\//.exec(line) || ['', ''])[1].split(',').map((s) => s.trim()).filter(Boolean);

// ── A page that takes what the scripts do at load ────────────────────────────
function pageFor(role) {
  const seen = { asked: [], wired: [], shown: [] };
  const element = (id) => ({
    id, style: {}, dataset: {}, hidden: false, disabled: false, value: '365', innerHTML: '', textContent: '', options: [], checked: false,
    classList: { add() {}, remove() {}, toggle() { return false; }, contains() { return false; } },
    addEventListener(type) { seen.wired.push(`${id}:${type}`); },
    appendChild() {}, setAttribute() {}, querySelector: (sel) => element(`${id} ${sel}`), querySelectorAll: () => [],
  });
  const elements = new Map();
  const byId = (id) => { if (!elements.has(id)) elements.set(id, element(id)); return elements.get(id); };
  const stored = {
    oscar_user: JSON.stringify({ id: 'u1', email: 'someone@example.org', role }),
    oscar_company: JSON.stringify({ id: 'c1', name: 'A company' }),
  };
  const context = {
    console, JSON, Object, Array, String, Number, Boolean, Date, Set, Map, Promise, encodeURIComponent, Blob: function Blob() {}, URL: {},
    localStorage: { getItem: (k) => (k in stored ? stored[k] : null), setItem() {}, removeItem() {} },
    document: {
      getElementById: byId, querySelector: (sel) => byId(sel), querySelectorAll: () => [],
      createElement: (tag) => element(`<${tag}>`),
      addEventListener(type) { seen.wired.push(`document:${type}`); },
    },
    // An answer that never comes: only what a script does before its first wait is looked at.
    fetch(url) { seen.asked.push(String(url)); return new Promise(() => {}); },
    // js/esc.js and nav.js, loaded before both files by the page
    esc: require('../../public/js/esc.js').esc,
    logout() {}, oscarReportError() {}, parseServerTs: (v) => new Date(v),
    setTimeout() {}, confirm: () => true,
  };
  context.window = context;
  context.window.location = { href: '/report-builder.html' };
  vm.createContext(context);
  return { context, seen, elements };
}
// The page's own files in the page's order, each a script of its own as in a browser.
function load(role, files) {
  const page = pageFor(role);
  for (const [name, code] of files) vm.runInContext(code, page.context, { filename: name });
  return page;
}
const BOTH = [['report-builder.js', FIRST], ['report-builder-coverage.js', COVERAGE]];

describe('the page loads its two files in the order their code needs', () => {
  // The opening tags as the page writes them: a tag with another attribute (defer, async, a type) is not one of them.
  const sources = [...PAGE.matchAll(/<script src="([^"]+)">/g)].map((m) => m[1]);

  test('the coverage report is the last script, straight after report-builder.js', () => {
    expect(sources).toEqual(['/js/banner.js', '/js/esc.js', '/nav.js', '/js/report-builder.js', '/js/report-builder-coverage.js']);
    expect(PAGE).toContain('<script src="/js/report-builder.js"></script>\n<script src="/js/report-builder-coverage.js"></script>\n</body>');
  });

  test('read through pageSource(), the page holds both files where their tags are, in that order', () => {
    const page = pageSource(path.join(PUBLIC_DIR, 'report-builder.html')).replaceAll('\r\n', '\n');
    expect(page).not.toContain('<script src="/js/report-builder');
    expect(page).toContain(`<script>\n${FIRST}</script>\n<script>\n${COVERAGE}</script>\n</body>`);
    // The scripts that were files of their own before stay tags.
    for (const src of ['/js/banner.js', '/js/esc.js', '/nav.js']) expect(page).toContain(`<script src="${src}"></script>`);
  });
});

describe('each file holds its own names', () => {
  const first = declared(FIRST);
  const coverage = declared(COVERAGE);

  test('no name is declared twice, in a file or across the two', () => {
    expect(first.length).toBeGreaterThan(50);
    expect(coverage.length).toBeGreaterThan(100);
    const all = [...first, ...coverage];
    expect(all.filter((n, i) => all.indexOf(n) !== i)).toEqual([]);
  });

  test('the report of a run is in the first file, the coverage report in the second', () => {
    for (const name of ['loadRuns', 'renderRunsList', 'generateReport', 'renderReport', 'exportCSV', 'loadTemplateList', 'escHtml']) expect(first).toContain(name);
    for (const name of ['loadCoverage', 'coverageHtml', 'capabilityHtml', 'saveCoveragePosition', 'exportCoverageMarkdown', 'exportCoverageExcel',
      'publishCoverage', 'loadPublished', 'showPublished', 'onPublishedClick', 'simulatedErrorsHtml', 'coverageData', 'canPublish']) expect(coverage).toContain(name);
    expect(coverage.filter((n) => /^(coverage|capability|simulatedError|published|publish|COVERAGE|CAPABILITY)/.test(n)).length).toBeGreaterThan(90);
    expect(first.filter((n) => /^(coverage|capability|simulatedError|published|publish|COVERAGE|CAPABILITY)/.test(n))).toEqual([]);
  });

  test('what the coverage file takes from report-builder.js is declared there, and the lint is told of nothing else', () => {
    const [fromNav, fromFirst] = COVERAGE.split('\n').slice(0, 2);
    expect(fromNav).toMatch(/^\/\* global oscarReportError \*\/ {2}\/\/ nav\.js, loaded before it by the page$/);
    expect(fromFirst).toMatch(/^\/\* global [^*]+ \*\/ {2}\/\/ report-builder\.js, loaded before it by the page$/);
    expect(globalsOf(fromFirst)).toEqual(['company', 'userRole', 'isPlatformUser', 'isCertifier', 'escHtml', 'loadRuns']);
    for (const name of globalsOf(fromFirst)) expect(first).toContain(name);
    expect(read('nav.js')).toMatch(/^function oscarReportError\(/m);
    // Nothing else of the file is a `global` line: a name it uses and does not
    // declare is one of these, or `npm run lint` refuses it (no-undef).
    expect(COVERAGE.split('\n').filter((l) => l.includes('/* global'))).toHaveLength(2);
    // report-builder.js is told of nav.js's names only: it uses none of the coverage file's.
    expect(FIRST.split('\n').filter((l) => l.includes('/* global'))).toEqual(['/* global logout, oscarReportError, parseServerTs */  // nav.js, loaded before it by the page']);
  });

  test('report-builder.js names nothing of the coverage report but in its last comment', () => {
    const code = FIRST.slice(0, FIRST.indexOf('/* ── The coverage report, and the page\'s first reading of its runs'));
    expect(code.length).toBeGreaterThan(50000);
    for (const name of coverage) expect(code).not.toMatch(new RegExp(`(^|[^\\w$.'-])${name.replaceAll('$', '\\$')}\\b(?!['-])`, 'm'));
  });
});

describe('the first reading of the runs is the last thing the page does', () => {
  test('it is the last line of the last file, and report-builder.js calls loadRuns() nowhere at its top level', () => {
    expect(COVERAGE.trimEnd().split('\n').slice(-2)).toEqual([expect.stringMatching(/^\/\* ── Init ─+ \*\/$/), 'loadRuns().catch(oscarReportError);']);
    expect(FIRST.split('\n').filter((l) => /^loadRuns\(/.test(l))).toEqual([]);
    expect(FIRST).toContain('\nasync function loadRuns() {\n');
  });

  // What the page asks while it loads, in order, for each kind of account:
  // the lists the one file gave before #1728.
  test.each([
    ['test_manager', ['/v1/company/coverage/reports', '/v1/runs?limit=200']],
    ['company_user', ['/v1/runs?limit=200']],
    ['certification_user', ['/v1/certifier/coverage', '/v1/certifier/coverage-reports', '/v1/runs?limit=200']],
    ['administrator', ['/v1/runs?limit=200']],
  ])('a %s: the coverage report asks first, the runs last', (role, asked) => {
    expect(load(role, BOTH).seen.asked).toEqual(asked);
  });

  test.each([
    ['test_manager', true, ['coverage-btn:click', 'coverage-md-btn:click', 'coverage-xlsx-btn:click', 'coverage-body:click', 'coverage-body:click', 'coverage-body:submit', 'coverage-view:change',
      'published-list:click', 'published-body:click', 'published-view:change', 'coverage-publish-btn:click']],
    ['company_user', true, ['coverage-btn:click', 'coverage-md-btn:click', 'coverage-xlsx-btn:click', 'coverage-body:click', 'coverage-body:click', 'coverage-body:submit', 'coverage-view:change']],
    ['certification_user', true, ['coverage-btn:click', 'coverage-md-btn:click', 'coverage-xlsx-btn:click', 'coverage-body:click', 'coverage-body:click', 'coverage-body:submit', 'coverage-view:change',
      'coverage-company:change', 'published-list:click', 'published-body:click', 'published-view:change']],
    ['administrator', false, []],
  ])('a %s: what the coverage file wires, after everything the first file wired', (role, card, wired) => {
    const alone = load(role, BOTH.slice(0, 1));
    const both = load(role, BOTH);
    expect(alone.seen.wired.length).toBeGreaterThan(15);
    expect(both.seen.wired.slice(0, alone.seen.wired.length)).toEqual(alone.seen.wired);
    expect(both.seen.wired.slice(alone.seen.wired.length)).toEqual(wired);
    expect(both.elements.get('coverage-card')?.style.display === 'block').toBe(card);
  });

  test('report-builder.js alone wires the report of a run and asks nothing: the page starts with the second file', () => {
    const alone = load('test_manager', BOTH.slice(0, 1));
    expect(alone.seen.asked).toEqual([]);
    expect(alone.seen.wired).toEqual(expect.arrayContaining(['runs-list:change', 'runs-list:click', 'generate-btn:click', 'export-csv-btn:click', 'http-content:click', 'logs-content:click']));
    expect(alone.seen.wired.filter((w) => /^(coverage|published)/.test(w))).toEqual([]);
  });

  test('the coverage file does not load before report-builder.js: it reads its names as it loads', () => {
    expect(() => load('test_manager', BOTH.slice(1))).toThrow(/isPlatformUser is not defined/);
    expect(() => load('test_manager', [BOTH[1], BOTH[0]])).toThrow(/isPlatformUser is not defined/);
  });
});
