// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * host-check-card.test.js — #1670: the Admin Dashboard's "This host" card
 * (public/js/host-check-card.js). The page's own functions are run with a
 * stand-in for the document: what a result is drawn as, that only text is
 * written, that the card has no control, and that its words are the
 * server's lists.
 */

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const H = require('../../src/utils/hostCheck');

const PUBLIC = path.join(__dirname, '..', '..', 'public');
const script = fs.readFileSync(path.join(PUBLIC, 'js', 'host-check-card.js'), 'utf8');
const dashboard = fs.readFileSync(path.join(PUBLIC, 'js', 'admin-dashboard.js'), 'utf8');
const html = fs.readFileSync(path.join(PUBLIC, 'admin-dashboard.html'), 'utf8');

// A top-level function of the dashboard's script, as it is written there.
function lift(name) {
  const start = dashboard.indexOf(`function ${name}(`);
  return dashboard.slice(start, dashboard.indexOf('\n}\n', start) + 3);
}
const HELPERS = lift('drWhen') + lift('drText');
// The card's functions, without the part that runs when the page loads.
const LOADS_AT = script.indexOf('\n(function () {\n') + 1;
const FUNCTIONS = script.slice(0, LOADS_AT);
const AT_LOAD = script.slice(LOADS_AT);

function element(tag) {
  return {
    tag, className: '', textContent: '', hidden: true, children: [], written: [],
    appendChild(child) { this.children.push(child); return child; },
    replaceChildren(...children) { this.children = children; },
    set innerHTML(value) { this.written.push(value); },
    set outerHTML(value) { this.written.push(value); },
    insertAdjacentHTML(_where, value) { this.written.push(value); },
  };
}
const textsOf = (node, found = []) => {
  if (node.textContent) found.push(node.textContent);
  node.children.forEach((child) => textsOf(child, found));
  return found;
};
const markupOf = (node, found = []) => {
  found.push(...node.written);
  node.children.forEach((child) => markupOf(child, found));
  return found;
};
const rowsOf = (body) => {
  const table = body.children.find((child) => child.tag === 'table');
  return table ? table.children.map((tr) => tr.children.map((cell) => [cell.textContent, cell.className])) : [];
};

function context() {
  const ctx = { document: { createElement: element }, Number, Date, String };
  vm.runInNewContext(HELPERS + FUNCTIONS, ctx);
  return ctx;
}
function render(view) {
  const ctx = context();
  const body = element('div');
  ctx.hcRender(body, view);
  return body;
}
const okLine = (id) => ({ id, state: 'ok', codes: [], names: [], count: null });
const NOW = new Date('2026-12-23T06:00:00Z');
const viewOf = (lines, over = {}) => H.viewOf({ format: 2, checked_at: '2026-12-23T05:10:00Z', release: 'release-2026.708', lines, ...over }, NOW);
const withLine = (line) => H.LINES.map(okLine).map((l) => (l.id === line.id ? { ...l, ...line } : l));

describe('the words of the card are the server\'s lists', () => {
  const ctx = context();
  const constant = (name) => vm.runInNewContext(`${FUNCTIONS}; ${name}`, { document: {}, Number, Date, String });
  test('a label for every line, in no other', () => {
    expect(Object.keys(constant('HC_LINES'))).toEqual([...H.LINES]);
  });
  test('a word and a colour for every state', () => {
    const states = constant('HC_STATES');
    expect(Object.keys(states)).toEqual([...H.STATES]);
    expect(states.ok[1]).toBe('ok');
    expect(states.differs[1]).toBe('bad');
    expect(states.unknown[1]).toBe('bad');
    expect(states.skipped[1]).toBe('');
  });
  test('a sentence for every word a line can say, and for no other', () => {
    const known = [...new Set([...Object.values(H.CODES).flat(), ...H.ANY_LINE])];
    expect(Object.keys(constant('HC_CODES')).sort()).toEqual([...known].sort());
    for (const text of Object.values(constant('HC_CODES'))) expect(text.length).toBeGreaterThan(10);
  });
  test('the functions are there', () => {
    expect(typeof ctx.hcRender).toBe('function');
    expect(typeof ctx.hcDetail).toBe('function');
  });
});

describe('what a result is drawn as', () => {
  test('a host as published: the counts, then one row a line, each "As published"', () => {
    const body = render(viewOf(H.LINES.map(okLine)));
    const texts = textsOf(body);
    expect(texts).toEqual(expect.arrayContaining(['Last check', 'Release at the checkout', 'release-2026.708', 'As published', 'Differ', 'Could not be read', 'Left out']));
    const rows = rowsOf(body);
    expect(rows.map((row) => row[0][0])).toEqual(['Server image', 'Checkout', 'Installed scripts', 'Containers', 'Proxy (nginx)', 'SSH', 'Firewall', 'Alerting file', 'Destinations of the runs']);
    for (const row of rows) expect(row.slice(1)).toEqual([['As published', 'hc-state ok'], ['', '']]);
    // Nothing to do: no closing note.
    expect(texts.some((text) => text.includes('next daily check'))).toBe(false);
  });

  test('a line that differs: its words, the names, the count, in red', () => {
    const body = render(viewOf(withLine({ id: 'containers', state: 'differs', codes: ['container_image_differs'], names: ['oscar-loki', 'oscar-grafana'] })));
    const row = rowsOf(body).find((r) => r[0][0] === 'Containers');
    expect(row[1]).toEqual(['Differs', 'hc-state bad']);
    expect(row[2][0]).toBe('A container runs another image than the compose files name: oscar-loki, oscar-grafana.');
    const files = rowsOf(render(viewOf(withLine({ id: 'checkout', state: 'differs', codes: ['files_changed', 'no_release_tag_at_head'], count: 3 })))).find((r) => r[0][0] === 'Checkout');
    expect(files[2][0]).toBe('Files of the checkout were changed or added; The checkout is not at a release tag (3).');
    expect(textsOf(body).some((text) => text.includes('next daily check'))).toBe(true);
  });

  test('a line that could not be read is red too; a line left out is not', () => {
    const rows = rowsOf(render(viewOf([
      ...H.LINES.filter((id) => !['proxy', 'firewall'].includes(id)).map(okLine),
      { id: 'proxy', state: 'unknown', codes: ['proxy_not_read'], names: [], count: null },
      { id: 'firewall', state: 'skipped', codes: ['by_setting'], names: [], count: null },
    ])));
    expect(rows.find((r) => r[0][0] === 'Proxy (nginx)').slice(1)).toEqual([['Could not be read', 'hc-state bad'], ['nginx did not give its configuration.', '']]);
    expect(rows.find((r) => r[0][0] === 'Firewall').slice(1)).toEqual([['Left out', 'hc-state'], ['Left out by the host\'s own setting (OSCAR_HOST_CHECK_SKIP).', '']]);
  });

  test('the counts are coloured when something differs or could not be read', () => {
    const classes = (view) => {
      const grid = render(view).children[0];
      return Object.fromEntries(grid.children.map((box) => [box.children[0].textContent, [box.children[1].textContent, box.children[1].className]]));
    };
    const fine = classes(viewOf(H.LINES.map(okLine)));
    expect(fine['As published']).toEqual([String(H.LINES.length), 'dr-value']);
    expect(fine.Differ).toEqual(['0', 'dr-value']);
    expect(fine['Could not be read']).toEqual(['0', 'dr-value']);
    const bad = classes(viewOf([...withLine({ id: 'ssh', state: 'differs', codes: ['passwords_accepted'] }).filter((l) => l.id !== 'image')]));
    expect(bad.Differ).toEqual(['1', 'dr-value bad']);
    expect(bad['Could not be read']).toEqual(['1', 'dr-value bad']);
    expect(bad['As published']).toEqual([String(H.LINES.length - 2), 'dr-value']);
  });

  test('the destinations of the runs: unknown ones are a difference with their number; a check installed before is told to be installed again', () => {
    const found = rowsOf(render(viewOf(withLine({ id: 'destinations', state: 'differs', codes: ['unknown_destination'], count: 2 })))).find((r) => r[0][0] === 'Destinations of the runs');
    expect(found[1]).toEqual(['Differs', 'hc-state bad']);
    expect(found[2][0]).toBe('The runs\' container connected to destinations OSCAR does not know. On the host: sudo oscar-run-destinations show (2).');
    const older = H.viewOf({ format: 1, checked_at: '2026-12-23T05:10:00Z', release: 'release-2026.708', lines: H.LINES.filter((id) => id !== 'destinations').map(okLine) }, new Date('2026-12-23T06:00:00Z'));
    const row = rowsOf(render(older)).find((r) => r[0][0] === 'Destinations of the runs');
    expect(row[1]).toEqual(['Left out', 'hc-state']);
    expect(row[2][0]).toContain('install it again');
    // Nothing differs and nothing is unread: no closing note.
    expect(textsOf(render(older)).some((text) => text.includes('next daily check'))).toBe(false);
    const absent = rowsOf(render(viewOf(withLine({ id: 'destinations', state: 'skipped', codes: ['noting_not_installed'] })))).find((r) => r[0][0] === 'Destinations of the runs');
    expect(absent.slice(1)).toEqual([['Left out', 'hc-state'], ['The noting of the runs\' destinations is not installed on this host (oscar-run-destinations.sh install).', '']]);
  });

  test('an old result is said old, in red', () => {
    const body = render(viewOf(H.LINES.map(okLine), { checked_at: '2026-12-01T05:10:00Z' }));
    const box = body.children[0].children[0];
    expect(box.children[0].textContent).toBe('Last check');
    expect(box.children[1].textContent).toMatch(/not a check of the last two days$/);
    expect(box.children[1].className).toBe('dr-value bad');
    expect(textsOf(body).some((text) => text.includes('next daily check'))).toBe(true);
    const fresh = render(viewOf(H.LINES.map(okLine))).children[0].children[0];
    expect(fresh.children[1].className).toBe('dr-value');
  });

  test('no result, and a result that cannot be read: one sentence each, saying what to do on the host', () => {
    const none = textsOf(render({ state: 'none' }));
    expect(none).toHaveLength(1);
    expect(none[0]).toMatch(/^No result yet\. On a Docker host, install the check on the host: oscar-host-check-schedule\.sh install\./);
    expect(textsOf(render(null))[0]).toMatch(/^No result yet/);
    const unreadable = textsOf(render({ state: 'unreadable' }));
    expect(unreadable).toHaveLength(1);
    expect(unreadable[0]).toMatch(/^The result on the host cannot be read\. On the host: oscar-host-check show\./);
  });

  test('a word or a line the card does not know is shown as it is, as text', () => {
    const body = render({ state: 'reported', checked_at: '2026-12-23T05:10:00Z', counts: {}, lines: [{ id: '<img src=x>', state: 'odd', codes: ['<b>new</b>'], names: ['<i>n</i>'], count: 2 }] });
    expect(rowsOf(body)[0]).toEqual([['<img src=x>', ''], ['—', 'hc-state'], ['<b>new</b>: <i>n</i> (2).', '']]);
    expect(markupOf(body)).toEqual([]);
  });

  test('only text is ever written', () => {
    expect(script).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
    const body = render(viewOf(withLine({ id: 'scripts', state: 'differs', codes: ['installed_script_differs'], names: ['oscar-autoheal'] })));
    expect(markupOf(body)).toEqual([]);
  });
});

describe('the card on the page', () => {
  function load({ role = 'administrator', kind = 'docker', view = { state: 'none' }, deploymentFails = false, checkFails = false } = {}) {
    const panel = element('section');
    const body = element('div');
    const asked = [];
    const ctx = {
      Number, Date, String, JSON, Error, Promise,
      localStorage: { getItem: () => JSON.stringify({ role }) },
      document: { createElement: element, getElementById: (id) => ({ 'hc-panel': panel, 'hc-body': body })[id] },
      fetch(url, options) {
        asked.push([url, options ? options.method || 'GET' : 'GET']);
        if (url === '/v1/admin/deployment') return deploymentFails ? Promise.reject(new Error('down')) : Promise.resolve({ ok: true, json: () => Promise.resolve({ kind }) });
        return Promise.resolve(checkFails ? { ok: false, status: 503 } : { ok: true, json: () => Promise.resolve(view) });
      },
    };
    vm.runInNewContext(HELPERS + FUNCTIONS + AT_LOAD, ctx);
    return { panel, body, asked, settled: () => new Promise((resolve) => { setTimeout(resolve, 20); }) };
  }

  test('an administrator on a Docker host: the card is shown with the result, read with two GETs', async () => {
    const page = load({ view: viewOf(H.LINES.map(okLine)) });
    await page.settled();
    expect(page.panel.hidden).toBe(false);
    expect(page.asked).toEqual([['/v1/admin/deployment', 'GET'], ['/v1/admin/host-check', 'GET']]);
    expect(rowsOf(page.body)).toHaveLength(H.LINES.length);
  });

  test('on a cluster the card stays hidden and the result is not asked for', async () => {
    const page = load({ kind: 'kubernetes' });
    await page.settled();
    expect(page.panel.hidden).toBe(true);
    expect(page.asked).toEqual([['/v1/admin/deployment', 'GET']]);
    // Nothing is drawn there, not even "no result".
    expect(textsOf(page.body)).toEqual([]);
  });

  test('where the server runs could not be read: the card is shown', async () => {
    const page = load({ deploymentFails: true });
    await page.settled();
    expect(page.panel.hidden).toBe(false);
    expect(textsOf(page.body)[0]).toMatch(/^No result yet/);
  });

  test('a result that could not be loaded is said so', async () => {
    const page = load({ checkFails: true });
    await page.settled();
    expect(page.panel.hidden).toBe(false);
    expect(textsOf(page.body)).toEqual(['The result of the host check could not be loaded (HTTP 503).']);
  });

  test('anyone else: nothing is asked, the card stays hidden', async () => {
    for (const role of ['test_manager', 'company_user', 'certification_user', null]) {
      const page = load({ role });
      await page.settled();
      expect([role, page.panel.hidden, page.asked]).toEqual([role, true, []]);
    }
  });

  test('the card has no control: no button, no form, no request that is not a GET', () => {
    const start = html.indexOf('<section class="dr" id="hc-panel"');
    const section = html.slice(start, html.indexOf('</section>', start));
    expect(start).toBeGreaterThan(-1);
    expect(section).not.toMatch(/<button|<form|<input|<a\s/);
    expect(section).toContain('id="hc-body"');
    expect(script).not.toMatch(/method:|addEventListener|\.onclick/);
    expect(script.match(/fetch\('[^']+'/g)).toEqual(["fetch('/v1/admin/deployment'", "fetch('/v1/admin/host-check'"]);
  });

  test('the page loads the card after the dashboard\'s own script, from a file', () => {
    // The addresses of the page's scripts, in the order the page names them.
    const tags = html.split('<script src="').slice(1).map((rest) => rest.slice(0, rest.indexOf('"')));
    expect(tags).toContain('/js/admin-dashboard.js');
    expect(tags.indexOf('/js/host-check-card.js')).toBeGreaterThan(tags.indexOf('/js/admin-dashboard.js'));
    expect(script).toMatch(/\/\* global drText, drWhen \*\//);
  });
});
