// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * server-info-page.test.js: what the Server Config page says of the server
 * and of the open-source components it carries (#1757).
 *
 * The page's own functions are lifted out of public/js/admin.js and run on
 * what the server's modules answer. A name, a version and a licence are other
 * people's text: the page draws each as text.
 */

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { esc } = require('../../public/js/esc.js');
const Facts = require('../../src/utils/serverFacts');
const Components = require('../../src/utils/installedComponents');
const { MODES } = require('../../src/worker/launcher');

const PUBLIC = path.resolve(__dirname, '../../public');
const SCRIPT = fs.readFileSync(path.join(PUBLIC, 'js/admin.js'), 'utf8').replaceAll('\r\n', '\n');
const PAGE = fs.readFileSync(path.join(PUBLIC, 'admin.html'), 'utf8').replaceAll('\r\n', '\n');
const LINES = SCRIPT.split('\n');

/** The text of a top-level `function name(…) { … }` or `const NAME = { … };` of the page. */
function textOf(opening, closing) {
  const start = LINES.findIndex((line) => line.startsWith(opening));
  if (start === -1) throw new Error(`admin.js: no top-level "${opening}"`);
  const end = LINES.findIndex((line, i) => i > start && line === closing);
  if (end === -1) throw new Error(`admin.js: no "${closing}" at column 0 after "${opening}"`);
  return LINES.slice(start, end + 1).join('\n');
}

const FUNCTIONS = ['formatUptime', 'serverInfoTiles', 'sizeText', 'serverSystemText', 'serverInfoLines', 'compatibilityNote',
  'componentMatches', 'licenceSummaryText', 'componentsGroupHtml', 'componentsGroupsHtml', 'componentsPanelHtml'];
const CONSTANTS = ['RUN_ISOLATION_WORDS', 'COMPATIBILITY_NOTES', 'COMPONENTS_UNREAD'];

const page = vm.createContext({ esc });
vm.runInContext([
  ...CONSTANTS.map((name) => textOf(`const ${name} = {`, '};')),
  ...FUNCTIONS.map((name) => textOf(`function ${name}(`, '}')),
  `({ ${[...FUNCTIONS, ...CONSTANTS].join(', ')} })`,
].join('\n'), page, { filename: 'admin.js#1757' });
const P = vm.runInContext(`({ ${[...FUNCTIONS, ...CONSTANTS].join(', ')} })`, page);

const hostile = '<img src=x onerror=alert(1)>"\'&';

describe('the card says what answers', () => {
  const facts = { ...Facts.serverFacts(() => ({ v: 76, page_count: 2048, page_size: 4096 })), node_version: process.version, uptime_seconds: 3723, collection_path: '/collection', bru_cmd: '/usr/local/bin/bru' };

  test('its figures: the server\'s version, the release, the collection, what runs the tests and holds the data', () => {
    const tiles = P.serverInfoTiles(facts);
    expect(tiles.map((t) => t.l)).toEqual(['OSCAR server', 'Release', 'Collection', 'Node.js', 'Bruno CLI', 'SQLite', 'Uptime']);
    expect(tiles[0].n).toBe(require('../../package.json').version);
    expect(tiles[3].n).toBe(process.version);
    expect(tiles[5].n).toBe(process.versions.sqlite);
    expect(tiles[6].n).toBe('1h 2m');
  });

  test('what the server does not know is said, never left empty', () => {
    const tiles = P.serverInfoTiles({ uptime_seconds: 0 });
    expect(tiles.map((t) => t.n)).toEqual(['unknown', 'not listed', 'unknown', 'unknown', 'unknown', 'unknown', '0m']);
  });

  test('the page no longer shows a constant, nor the bare platform', () => {
    expect(SCRIPT).not.toContain("l: 'Version'");
    expect(SCRIPT).not.toContain("{ n: si.platform, l: 'Platform' }");
    const section = SCRIPT.slice(SCRIPT.indexOf('async function loadConfig()'), SCRIPT.indexOf('async function saveConfig()'));
    const order = ['serverInfoTiles(si)', 'serverInfoLines(si)', 'compatibilityNote(si.compatibility_status)', 'bootstrapTokenNote(si.bootstrap_token_set)'];
    let from = 0;
    for (const text of order) {
      const at = section.indexOf(text, from);
      expect([text, at >= from]).toEqual([text, true]);
      from = at + text.length;
    }
  });

  test('a size in the unit that reads best', () => {
    expect(P.sizeText(0)).toBe('0 bytes');
    expect(P.sizeText(1023)).toBe('1023 bytes');
    expect(P.sizeText(1024)).toBe('1.0 KB');
    expect(P.sizeText(9209544704)).toBe('8.6 GB');
    expect(P.sizeText(5 * 1024 ** 5)).toBe('5120.0 TB');
    for (const odd of [null, undefined, '12', -1, Number.NaN, Infinity]) expect(P.sizeText(odd)).toBe('');
  });

  test('its lines: the system, where it runs, the database, OpenSSL, the image, the two paths', () => {
    const html = P.serverInfoLines({ ...facts, system: { name: 'Debian GNU/Linux 12 (bookworm)', kernel: '6.8.0-90-generic', arch: 'x64' }, deployment: 'docker', run_isolation: 'isolated', image_digest: `sha256:${'a'.repeat(64)}` });
    for (const text of ['<strong style="color:#546e7a">System:</strong>', 'Debian GNU/Linux 12 (bookworm) · kernel 6.8.0-90-generic · x64',
      'in a container, the image&#39;s, not the machine&#39;s', 'Docker host · runs started in the runner container', 'migration 76 · 8.0 MB',
      `sha256:${'a'.repeat(64)}`, '>/collection<', '>/usr/local/bin/bru<']) expect(html).toContain(text);
    expect(P.serverInfoLines({ deployment: 'kubernetes', run_isolation: 'pod' })).toContain('Kubernetes · each run in a pod of its own');
  });

  test('what is not known is said in words', () => {
    const html = P.serverInfoLines({});
    for (const text of ['>unknown<', 'Docker host · runs: unknown mode', 'not named by this deployment']) expect(html).toContain(text);
    expect(P.serverInfoLines({ run_isolation: 'constructor' })).toContain('runs: unknown mode');
    expect(P.serverSystemText({})).toBe('unknown');
    expect(P.serverSystemText({ system: { name: 'Linux' } })).toBe('Linux');
  });

  test('every value is drawn as text', () => {
    const html = P.serverInfoLines({ system: { name: hostile, kernel: hostile, arch: hostile }, openssl_version: hostile, image_digest: hostile, collection_path: hostile, bru_cmd: hostile });
    expect(html).not.toContain('<img');
    expect(html.split(esc(hostile)).length - 1).toBe(7);
    const tiles = P.serverInfoTiles({ version: hostile, uptime_seconds: 1 });
    expect(tiles[0].n).toBe(hostile);
    // The tiles are drawn through esc() where they are laid out.
    expect(SCRIPT).toMatch(/\$\{esc\(k\.n\)\}<\/div><div class="l">\$\{esc\(k\.l\)\}<\/div>/);
  });

  test('a pair no release names is said on the card; a tested one says nothing', () => {
    expect(P.compatibilityNote('tested')).toBe('');
    expect(P.compatibilityNote('untested_combination')).toContain('are not a pair the compatibility table lists');
    expect(P.compatibilityNote('matrix_missing')).toContain('was not found');
    for (const odd of [undefined, null, '', 'constructor', '__proto__', hostile]) expect(P.compatibilityNote(odd)).toBe('');
  });

  test('the page\'s words are the server\'s: the run modes and the states of the pair', () => {
    expect(Object.keys(P.RUN_ISOLATION_WORDS)).toEqual([...MODES]);
    const versionInfo = fs.readFileSync(path.resolve(__dirname, '../../src/utils/versionInfo.js'), 'utf8');
    const states = [...versionInfo.slice(versionInfo.indexOf('function compatibilityStatus()')).matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).slice(0, 3);
    expect(states).toEqual(['tested', 'untested_combination', 'matrix_missing']);
    expect(Object.keys(P.COMPATIBILITY_NOTES)).toEqual(states.filter((s) => s !== 'tested'));
  });
});

describe('the open-source components, in a panel opened by a click', () => {
  const list = {
    total: 6,
    groups: [
      { key: 'server', title: 'OSCAR server: npm packages', count: 3, licences: [{ licence: 'MIT', count: 2 }, { licence: '', count: 1 }],
        components: [{ name: '@scope/alpha', version: '2.10.0', licence: 'MIT' }, { name: 'express', version: '5.3.0', licence: 'MIT' }, { name: 'zeta', version: '1.0.0', licence: '' }] },
      { key: 'bruno', title: 'Bruno CLI: npm packages', count: 0, licences: [], components: [], unread: 'not_found' },
      { key: 'runtime', title: 'Node.js and what it carries', count: 2, licences: [{ licence: '', count: 2 }],
        components: [{ name: 'Node.js', version: '24.1.0', licence: '' }, { name: 'openssl', version: '3.5.5', licence: '' }] },
      { key: 'system', title: `System packages of the image (${hostile})`, count: 1, licences: [{ licence: hostile, count: 1 }],
        components: [{ name: hostile, version: hostile, licence: hostile }] },
    ],
  };

  test('the panel says what it lists, and has its search and its download', () => {
    const html = P.componentsPanelHtml(list);
    expect(html).toContain('6 components, as installed on this server.');
    expect(html).toContain('<label for="components-search"');
    expect(html).toContain('<input id="components-search" type="search"');
    expect(html).toContain('<a class="btn btn-secondary" href="/v1/admin/components/download" target="_blank" rel="noopener"');
    expect(html).toContain('<div id="components-groups">');
  });

  test('a group is folded, with its count and its licences; one that was not read says why', () => {
    const html = P.componentsGroupsHtml(list, '');
    expect(html.match(/<details /g)).toHaveLength(4);
    expect(html).not.toContain('<details style="margin-top:8px" open>');
    expect(html).toContain('<strong>OSCAR server: npm packages</strong>: 3<span style="color:#78909c"> · MIT 2, not stated 1</span>');
    expect(html).toContain('<strong>Bruno CLI: npm packages</strong>: 0 (its list was not found here)');
    expect(html).toContain('<tr><td class="mono">express</td><td class="mono">5.3.0</td><td>MIT</td></tr>');
    expect(html).toContain('<td>not stated</td>');
  });

  test('a search shows the lines that match, unfolded, and hides the groups without one', () => {
    const html = P.componentsGroupsHtml(list, '  EXPRESS ');
    expect(html.match(/<details /g)).toHaveLength(1);
    expect(html).toContain('<details style="margin-top:8px" open>');
    expect(html).toContain('<strong>OSCAR server: npm packages</strong>: 1 of 3');
    expect(html).not.toContain('@scope/alpha');
    // By version and by licence too.
    expect(P.componentsGroupsHtml(list, '3.5.5')).toContain('>openssl<');
    expect(P.componentsGroupsHtml(list, 'mit').match(/<tr><td/g)).toHaveLength(2);
    expect(P.componentsGroupsHtml(list, 'nothing-has-this')).toBe('<p style="font-size:12px;color:#78909c;margin-top:8px">No component matches this search.</p>');
  });

  test('a name, a version and a licence are drawn as text', () => {
    const html = P.componentsGroupsHtml(list, '');
    expect(html).not.toContain('<img');
    expect(html.split(esc(hostile)).length - 1).toBe(5);
    expect(P.componentsGroupsHtml({ groups: [{ title: 't', count: 1, licences: [], components: [], unread: hostile }] }, '')).not.toContain('<img');
  });

  test('the five most common licences, then how many more', () => {
    const many = ['A', 'B', 'C', 'D', 'E', 'F', 'G'].map((licence, i) => ({ licence, count: 9 - i }));
    expect(P.licenceSummaryText(many)).toBe('A 9, B 8, C 7, D 6, E 5 and 2 more');
    expect(P.licenceSummaryText(many.slice(0, 2))).toBe('A 9, B 8');
    expect(P.licenceSummaryText(undefined)).toBe('');
    expect(P.licenceSummaryText([{ licence: 'MIT', count: 2 }, { licence: '', count: 1 }])).toBe('MIT 2, not stated 1');
  });

  test('a group that states no licence has no summary: each of its lines says so', () => {
    expect(P.licenceSummaryText([{ licence: '', count: 27 }])).toBe('');
    expect(P.licenceSummaryText([])).toBe('');
    const html = P.componentsGroupsHtml(list, '');
    expect(html).toContain('<strong>Node.js and what it carries</strong>: 2<span style="color:#78909c"></span>');
    expect(html).toContain('<td class="mono">openssl</td><td class="mono">3.5.5</td><td>not stated</td>');
  });

  test('the page\'s words for a list that was not read are the server\'s', () => {
    const source = fs.readFileSync(path.resolve(__dirname, '../../src/utils/installedComponents.js'), 'utf8');
    const words = new Set([...source.matchAll(/'(not_found|too_large|not_readable)'/g)].map((m) => m[1]));
    expect(Object.keys(P.COMPONENTS_UNREAD).sort((a, b) => a.localeCompare(b, 'en'))).toEqual([...words].sort((a, b) => a.localeCompare(b, 'en')));
  });

  test('the page draws what the server\'s own list gives', async () => {
    const real = await Components.installed();
    const html = P.componentsPanelHtml(real);
    expect(html).toContain(`${real.total} components`);
    expect(html.match(/<details /g)).toHaveLength(real.groups.length);
    expect(html).toContain('<td class="mono">express</td>');
    Components._forget();
  });
});

describe('the panel\'s wiring', () => {
  test('the page has the button and the panel, closed, in the Server Information card', () => {
    const card = PAGE.slice(PAGE.indexOf('<h3>Server Information</h3>'), PAGE.indexOf('<h3>Runtime Configuration</h3>'));
    expect(card).toContain('<button class="btn btn-secondary" id="btn-components" type="button" aria-expanded="false" aria-controls="components-panel">Open-source components</button>');
    expect(card).toContain('<div id="components-panel" hidden></div>');
  });

  test('the script wires both, and reports a failed opening', () => {
    expect(SCRIPT).toContain("document.getElementById('btn-components').addEventListener('click', function () { toggleComponents().catch(oscarReportError); });");
    expect(SCRIPT).toContain("if (e.target && e.target.id === 'components-search') searchComponents(e.target.value);");
  });

  function panelPage(answer) {
    const elements = {
      'btn-components': { textContent: 'Open-source components', attributes: {}, setAttribute(name, value) { this.attributes[name] = value; } },
      'components-panel': { hidden: true, textContent: '', innerHTML: '' },
      'components-groups': { innerHTML: '' },
    };
    const calls = [];
    const context = vm.createContext({
      esc, authHeaders: {},
      document: { getElementById: (id) => elements[id] },
      fetch: async (url) => { calls.push(url); return answer(); },
    });
    vm.runInContext([
      ...CONSTANTS.map((name) => textOf(`const ${name} = {`, '};')),
      ...FUNCTIONS.map((name) => textOf(`function ${name}(`, '}')),
      'let _componentsList = null;',
      textOf('async function toggleComponents(', '}'),
      textOf('function searchComponents(', '}'),
    ].join('\n'), context);
    return { elements, calls, toggle: () => vm.runInContext('toggleComponents()', context), search: (value) => vm.runInContext(`searchComponents(${JSON.stringify(value)})`, context) };
  }

  const answer = { total: 1, groups: [{ key: 'server', title: 'OSCAR server: npm packages', count: 1, licences: [{ licence: 'MIT', count: 1 }], components: [{ name: 'express', version: '5.3.0', licence: 'MIT' }] }] };

  test('the list is asked when the panel opens, once; closing and opening again asks nothing', async () => {
    const t = panelPage(() => ({ ok: true, status: 200, json: async () => answer }));
    await t.toggle();
    expect(t.calls).toEqual(['/v1/admin/components']);
    expect(t.elements['components-panel'].hidden).toBe(false);
    expect(t.elements['components-panel'].innerHTML).toContain('1 components, as installed on this server.');
    expect(t.elements['btn-components'].attributes['aria-expanded']).toBe('true');
    expect(t.elements['btn-components'].textContent).toBe('Hide the open-source components');
    await t.toggle();
    expect(t.elements['components-panel'].hidden).toBe(true);
    expect(t.elements['btn-components'].attributes['aria-expanded']).toBe('false');
    expect(t.elements['btn-components'].textContent).toBe('Open-source components');
    await t.toggle();
    expect(t.calls).toHaveLength(1);
    expect(t.elements['components-panel'].hidden).toBe(false);
  });

  test('a search redraws the groups only', async () => {
    const t = panelPage(() => ({ ok: true, status: 200, json: async () => answer }));
    t.search('express');
    expect(t.elements['components-groups'].innerHTML).toBe('');
    await t.toggle();
    const panel = t.elements['components-panel'].innerHTML;
    t.search('nothing-has-this');
    expect(t.elements['components-groups'].innerHTML).toContain('No component matches this search.');
    expect(t.elements['components-panel'].innerHTML).toBe(panel);
  });

  test('a read that failed says so as text, and is asked again at the next opening', async () => {
    let ok = false;
    const t = panelPage(() => (ok ? { ok: true, status: 200, json: async () => answer } : { ok: false, status: 429 }));
    await t.toggle();
    expect(t.elements['components-panel'].textContent).toBe('The list of components could not be read (HTTP 429).');
    expect(t.elements['components-panel'].innerHTML).toBe('');
    await t.toggle();
    ok = true;
    await t.toggle();
    expect(t.calls).toHaveLength(2);
    expect(t.elements['components-panel'].innerHTML).toContain('<div id="components-groups">');
  });
});

describe('what the server says of itself (utils/serverFacts.js)', () => {
  test('the image named by the deployment: a digest, or nothing', () => {
    const digest = `sha256:${'0123456789abcdef'.repeat(4)}`;
    expect(Facts.imageDigestOf({ OSCAR_IMAGE_DIGEST: digest })).toBe(digest);
    expect(Facts.imageDigestOf({ OSCAR_IMAGE_DIGEST: ` ${digest}\n` })).toBe(digest);
    for (const odd of [undefined, '', 'latest', 'sha256:abc', `sha256:${'G'.repeat(64)}`, `${digest}x`, hostile]) expect(Facts.imageDigestOf({ OSCAR_IMAGE_DIGEST: odd })).toBeNull();
    expect(Facts.imageDigestOf({})).toBeNull();
  });

  test('how the runs start: one of the launcher\'s modes, else unknown', () => {
    for (const mode of MODES) expect(Facts.runIsolationOf(mode)).toBe(mode);
    for (const odd of ['', 'docker', 'POD', hostile]) expect(Facts.runIsolationOf(odd)).toBe('unknown');
    expect([...MODES, 'unknown']).toContain(Facts.runIsolationOf());
  });

  test('the database: its migration and its size, each unknown when it is not a whole number', () => {
    const answers = { 'SELECT MAX(version) AS v FROM schema_version': { v: 76 }, 'PRAGMA page_count': { page_count: 10 }, 'PRAGMA page_size': { page_size: 4096 } };
    expect(Facts.databaseOf((sql) => answers[sql])).toEqual({ migration: 76, bytes: 40960 });
    expect(Facts.databaseOf(() => undefined)).toEqual({ migration: null, bytes: null });
    expect(Facts.databaseOf(() => ({ v: '76', page_count: -1, page_size: 1.5 }))).toEqual({ migration: null, bytes: null });
    expect(Facts.databaseOf(() => { throw new Error('locked'); })).toEqual({ migration: null, bytes: null });
  });

  test('the version is the package\'s, and the rest has its shape', () => {
    const facts = Facts.serverFacts(() => ({ v: 1, page_count: 1, page_size: 4096 }), {});
    expect(facts.version).toBe(require('../../package.json').version);
    expect(Object.keys(facts)).toEqual(['version', 'release', 'collection_version', 'compatibility_status', 'bruno_version', 'sqlite_version',
      'openssl_version', 'system', 'database', 'deployment', 'run_isolation', 'image_digest']);
    expect(facts.deployment).toBe('docker');
    expect(Facts.serverFacts(() => ({}), { KUBERNETES_SERVICE_HOST: '10.0.0.1' }).deployment).toBe('kubernetes');
    expect(facts.image_digest).toBeNull();
  });

  test('the Bruno command is read once', () => {
    Facts._forget();
    const first = Facts.brunoVersionOf({ BRU_CMD: 'bru' });
    expect(first).toBeNull();
    expect(Facts.brunoVersionOf({ BRU_CMD: '/somewhere/else' })).toBe(first);
    Facts._forget();
  });
});
