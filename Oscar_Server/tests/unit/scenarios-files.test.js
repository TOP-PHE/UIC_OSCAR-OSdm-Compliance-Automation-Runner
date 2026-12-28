// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * scenarios-files.test.js — Test Config's script is several files (#1728):
 * scenarios.js, then the parts cut from it along its own banners, each moved
 * as it was. The page loads them one straight after another.
 *
 * No browser here. The files are read as text, and run in a bare `vm`
 * context whose page takes what the scripts do when they load: what they
 * wire and what they ask the server. The lists below are what the one file
 * did before the cut: two listeners, the three delegates, then the first
 * three requests of loadDatafile(), in that order.
 *
 * A file of a page shares its top-level names with the page's other files:
 * a name declared twice stops the second file from loading at all, and a
 * name read at load from a file that comes later is not there yet. Both are
 * held here; the lint holds that every name a file reads is declared in it
 * or named in its head.
 */

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { pageScript, pageScriptFiles, PUBLIC_DIR } = require('../helpers/page-source');

const read = (rel) => fs.readFileSync(path.join(PUBLIC_DIR, rel), 'utf8').replaceAll('\r\n', '\n');
const PAGE = read('scenarios.html');

// The files of the script, in the order the page loads them.
const FILES = ['js/scenarios.js', 'js/scenarios-events.js'];
const CODE = Object.fromEntries(FILES.map((rel) => [rel, read(rel)]));
const nameOf = (rel) => path.basename(rel);

// The names a page file declares at its top level: every one is at column 0.
function declared(code) {
  const names = [];
  for (const line of code.split('\n')) {
    const m = /^(?:async function|function|const|let|var|class) ([A-Za-z_$][\w$]*)/.exec(line);
    if (m) names.push(m[1]);
  }
  return names;
}

// A file's head: its lines before the licence. Each `/* global a, b */` comment
// there (it may span lines) is followed by a `//` comment that says where the
// names are defined.
function headOf(code) {
  const end = code.indexOf('\n// Copyright ');
  if (end === -1) throw new Error('no licence line after the head');
  const head = code.slice(0, end + 1);
  const lists = [...head.matchAll(/\/\* global ([^*]+)\*\/ {2}\/\/ ([^\n]*)\n/g)].map(([, names, where]) => ({
    names: names.split(',').map((s) => s.trim()).filter(Boolean),
    where,
  }));
  // Nothing in the head but these comments.
  const rest = head.replaceAll(/\/\* global [^*]+\*\/ {2}\/\/ [^\n]*\n/g, '');
  return { lists, rest, body: code.slice(end + 1) };
}
const wordsOf = (text) => new Set(text.match(/[A-Za-z_$][\w$]*/g));

// ── A page that takes what the scripts do at load ────────────────────────────
function standInPage() {
  const seen = { asked: [], wired: [] };
  const element = (id) => ({
    id, style: {}, dataset: {}, hidden: false, disabled: false, value: '', innerHTML: '', textContent: '', checked: false, children: [],
    classList: { add() {}, remove() {}, toggle() { return false; }, contains() { return false; } },
    addEventListener(type) { seen.wired.push(`${id}:${type}`); },
    appendChild() {}, setAttribute() {}, getAttribute: () => null, removeAttribute() {}, remove() {}, focus() {},
    querySelector: (sel) => element(`${id} ${sel}`), querySelectorAll: () => [], closest: () => null,
  });
  const elements = new Map();
  const byId = (id) => { if (!elements.has(id)) elements.set(id, element(id)); return elements.get(id); };
  const stored = {
    oscar_user: JSON.stringify({ id: 'u1', email: 'someone@example.org', role: 'test_manager' }),
    oscar_company: JSON.stringify({ id: 'c1', name: 'A company' }),
  };
  const storage = { getItem: (k) => (k in stored ? stored[k] : null), setItem() {}, removeItem() {} };
  const context = {
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
    JSON, Object, Array, String, Number, Boolean, Date, Set, Map, Promise, Math, RegExp, Error, TypeError, Symbol, Intl,
    encodeURIComponent, decodeURIComponent, structuredClone, URL, URLSearchParams, Blob, AbortController,
    localStorage: storage, sessionStorage: storage,
    document: {
      body: byId('body'), documentElement: byId('html'),
      getElementById: byId, querySelector: (sel) => byId(sel), querySelectorAll: () => [],
      createElement: (tag) => element(`<${tag}>`),
      addEventListener(type) { seen.wired.push(`document:${type}`); },
    },
    location: { href: 'http://127.0.0.1/scenarios.html', search: '', hash: '', pathname: '/scenarios.html', origin: 'http://127.0.0.1' },
    history: { replaceState() {}, pushState() {} },
    navigator: { userAgent: 'node' },
    crypto: { getRandomValues: (a) => a, randomUUID: () => '00000000-0000-4000-8000-000000000000' },
    // An answer that never comes: only what a script does before its first wait is looked at.
    fetch(url, options) { seen.asked.push(`${options?.method || 'GET'} ${url}`); return new Promise(() => {}); },
    addEventListener(type) { seen.wired.push(`window:${type}`); },
    removeEventListener() {},
    setTimeout() { return 0; }, clearTimeout() {}, setInterval() { return 0; }, clearInterval() {},
    confirm: () => true, alert() {}, prompt: () => null,
    // nav.js, loaded before the page's script
    logout() {}, oscarToast() {}, parseServerTs: (v) => new Date(v), oscarSelectedProvider: () => null,
  };
  context.window = context;
  context.globalThis = context;
  vm.createContext(context);
  // The files the page loads before its own script, as they are (js/banner.js
  // draws a banner and nav.js the menu: the script reads the three names above).
  const before = [...PAGE.matchAll(/<script src="\/([^"]+)">/g)].map((m) => m[1]);
  before.length = before.indexOf(FILES[0]);
  for (const rel of before.filter((r) => !['js/banner.js', 'nav.js'].includes(r))) vm.runInContext(read(rel), context, { filename: rel });
  return { context, seen };
}
function load(files) {
  const page = standInPage();
  const steps = [];
  for (const rel of files) {
    const wired = page.seen.wired.length;
    const asked = page.seen.asked.length;
    vm.runInContext(CODE[rel], page.context, { filename: rel });
    steps.push({ file: nameOf(rel), wired: page.seen.wired.slice(wired), asked: page.seen.asked.slice(asked) });
  }
  return steps;
}

describe("Test Config's script is several files, loaded one straight after another (#1728)", () => {
  test('the page loads them in this order, after the files they read and before the files that read them', () => {
    expect(pageScriptFiles('scenarios')).toEqual(FILES);
    const sources = [...PAGE.matchAll(/<script src="\/([^"]+)">/g)].map((m) => m[1]);
    expect(sources).toEqual([
      'js/banner.js', 'js/esc.js', 'nav.js',
      'js/scenario-access.js', 'js/framework-rules.js', 'js/trip-apply.js', 'js/trace-context.js', 'js/provider-time-zone.js', 'js/journey-planner.js',
      ...FILES,
      'js/copy-report.js', 'js/scenario-copy.js', 'js/reference-config.js', 'js/checklist-config.js',
    ]);
    expect(PAGE).toContain(FILES.map((rel) => `<script src="/${rel}"></script>\n`).join(''));
    // No file of public/js is a part of this script without being loaded by the page.
    const parts = fs.readdirSync(path.join(PUBLIC_DIR, 'js')).filter((f) => /^scenarios(-[a-z0-9-]+)?\.js$/.test(f)).map((f) => `js/${f}`);
    expect(parts.sort()).toEqual([...FILES].sort());
  });

  test('pageScript() gives the files one after another, each as it is', () => {
    expect(pageScript('scenarios').replaceAll('\r\n', '\n')).toBe(FILES.map((rel) => CODE[rel]).join(''));
    for (const rel of FILES) expect(CODE[rel].endsWith('\n')).toBe(true);
  });

  test('no file is in strict mode: the one file was not, and its code is as it was', () => {
    for (const rel of FILES) expect([nameOf(rel), /^\s*(['"])use strict\1/m.test(CODE[rel])]).toEqual([nameOf(rel), false]);
  });

  test('no name is declared at the top level of two files', () => {
    const where = new Map();
    const twice = [];
    for (const rel of FILES) {
      for (const name of declared(CODE[rel])) {
        if (where.has(name)) twice.push(`${name}: ${where.get(name)} and ${nameOf(rel)}`);
        where.set(name, nameOf(rel));
      }
    }
    expect(twice).toEqual([]);
    expect(declared(CODE['js/scenarios-events.js'])).toEqual(expect.arrayContaining(['findAction', 'CLICK_ACTIONS', 'CHANGE_ACTIONS', 'INPUT_ACTIONS']));
  });

  test.each(FILES)('%s: its head says which names it takes from which other file of the script, and each is declared there and read here', (rel) => {
    const { lists, rest, body } = headOf(CODE[rel]);
    expect(rest).toBe('');
    const own = new Set(declared(CODE[rel]));
    const words = wordsOf(body);
    const fromScript = lists.filter((l) => /^scenarios(-[a-z0-9-]+)?\.js\b/.test(l.where));
    const fromOthers = lists.filter((l) => !fromScript.includes(l));
    // One list for the files of public/ that are not this script's, first.
    expect(fromOthers).toHaveLength(1);
    expect(lists[0]).toBe(fromOthers[0]);
    const scriptNames = new Set(FILES.flatMap((f) => declared(CODE[f])));
    for (const name of fromOthers[0].names) expect([name, scriptNames.has(name)]).toEqual([name, false]);
    // One list per other file of the script it takes a name from.
    expect(fromScript.length).toBeGreaterThan(0);
    const named = fromScript.map((l) => /^(scenarios(?:-[a-z0-9-]+)?\.js)\b/.exec(l.where)[1]);
    expect(new Set(named).size).toBe(named.length);
    for (const [i, list] of fromScript.entries()) {
      const other = FILES.find((f) => nameOf(f) === named[i]);
      expect(other).toBeDefined();
      expect(other).not.toBe(rel);
      const there = new Set(declared(CODE[other]));
      expect(list.names.filter((n) => !there.has(n))).toEqual([]);
      expect(list.names.filter((n) => own.has(n))).toEqual([]);
      expect(list.names.filter((n) => !words.has(n))).toEqual([]);
      expect([...list.names].sort((a, b) => (a < b ? -1 : 1))).toEqual(list.names);
    }
    // And it names every name of another file of the script that it reads.
    const told = new Set(fromScript.flatMap((l) => l.names));
    const read_ = [...scriptNames].filter((n) => !own.has(n) && words.has(n));
    expect(read_.filter((n) => !told.has(n) && new RegExp(String.raw`(?<![.\w$'"-])${n.replaceAll('$', String.raw`\$`)}(?![\w$'":-])`).test(body.replaceAll(/\/\/[^\n]*/g, '')))).toEqual([]);
  });

  test('scenarios.js takes one name from the file after it, and reads it inside a function only', () => {
    const { lists } = headOf(CODE['js/scenarios.js']);
    expect(lists[1].names).toEqual(['fwTimeZoneHtml']);
    expect(lists[1].where).toMatch(/^scenarios-events\.js, a later part of this page's script/);
    const lines = CODE['js/scenarios.js'].split('\n');
    const uses = lines.map((l, i) => [l, i]).filter(([l]) => /\bfwTimeZoneHtml\(/.test(l));
    expect(uses.length).toBeGreaterThan(0);
    // A line of a function's body is indented; a statement run at load starts at column 0.
    for (const [l] of uses) expect(l).toMatch(/^\s+\S/);
  });
});

describe('what each file does when it loads', () => {
  test('scenarios.js alone loads: it wires two listeners and asks the server nothing', () => {
    const [first] = load(['js/scenarios.js']);
    expect(first.wired).toEqual(['window:beforeunload', 'body:focusin']);
    expect(first.asked).toEqual([]);
  });

  test('scenarios-events.js then wires the three delegates and asks for the data file: the page starts with the last file', () => {
    const [first, events] = load(FILES);
    expect(first).toEqual({ file: 'scenarios.js', wired: ['window:beforeunload', 'body:focusin'], asked: [] });
    expect(events.wired).toEqual(['body:click', 'body:change', 'body:input']);
    // What the one file asked before its first wait: loadDatafile() starts with these three.
    expect(events.asked).toEqual(['GET /v1/company/test-framework', 'GET /v1/company/test-resources', 'GET /v1/company']);
  });

  test('the first load is the last line of the last file, and no other file asks for it at its top level', () => {
    const last = CODE[FILES.at(-1)].trimEnd().split('\n');
    expect(last.at(-1)).toBe('loadDatafile().catch(reportActionError);');
    expect(last.at(-2)).toMatch(/^\/\/ ── Init ─+$/);
    const atTopLevel = FILES.flatMap((rel) => CODE[rel].split('\n').filter((l) => /^loadDatafile\(/.test(l)).map(() => nameOf(rel)));
    expect(atTopLevel).toEqual([nameOf(FILES.at(-1))]);
    expect(declared(CODE['js/scenarios.js'])).toContain('loadDatafile');
  });

  test('a later file does not load before scenarios.js: it reads its names as it loads', () => {
    expect(() => load(['js/scenarios-events.js'])).toThrow(/is not defined/);
  });

  test('every top-level function of the files starts and ends at column 0, as the tests that lift one by its text need', () => {
    for (const rel of FILES) {
      const lines = CODE[rel].split('\n');
      const starts = lines.map((l, i) => i).filter((i) => /^(?:async )?function [A-Za-z_$][\w$]*\(/.test(lines[i]));
      expect(starts.length).toBeGreaterThan(10);
      const broken = [];
      for (const i of starts) {
        // A function written on one line ends there; any other ends at the next line that is just `}`.
        const oneLine = /\}\s*(?:\/\/.*)?$/.test(lines[i]) && !/\{\s*(?:\/\/.*)?$/.test(lines[i]);
        const end = oneLine ? i : lines.findIndex((x, j) => j > i && x === '}');
        try { new vm.Script(`(${lines.slice(i, end + 1).join('\n')}\n)`); } catch (e) { broken.push(`${nameOf(rel)}:${i + 1} ${e.message}`); }
      }
      expect(broken).toEqual([]);
    }
  });
});
