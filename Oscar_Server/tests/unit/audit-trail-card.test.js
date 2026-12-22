// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * audit-trail-card.test.js — #1669: the Admin Dashboard's "Audit trail" card
 * (public/js/audit-trail-card.js). The page's own functions are run with a
 * stand-in for the document: what a check's report is drawn as, that only
 * text is written, and what the button asks of the server.
 */

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const metrics = require('../../src/utils/metrics');
const C = require('../../src/utils/auditChain');

const PUBLIC = path.join(__dirname, '..', '..', 'public');
const script = fs.readFileSync(path.join(PUBLIC, 'js', 'audit-trail-card.js'), 'utf8');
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
    tag, className: '', textContent: '', hidden: true, disabled: false, children: [], listeners: {},
    appendChild(child) { this.children.push(child); return child; },
    replaceChildren(...children) { this.children = children; },
    addEventListener(type, listener) { this.listeners[type] = listener; },
  };
}
const textsOf = (node, found = []) => {
  if (node.textContent) found.push(node.textContent);
  node.children.forEach((child) => textsOf(child, found));
  return found;
};
const classesOf = (node, found = {}) => {
  if (node.textContent) found[node.textContent] = node.className;
  node.children.forEach((child) => classesOf(child, found));
  return found;
};

function render(trail) {
  const ctx = { document: { createElement: element }, Number, Date, String };
  vm.runInNewContext(HELPERS + FUNCTIONS, ctx);
  const body = element('div');
  ctx.atRender(body, trail);
  return { texts: textsOf(body), classes: classesOf(body), ctx };
}

const WHOLE = {
  state: 'whole', checked_at: '2026-12-23T10:05:00.000Z', duration_ms: 12, since: '2026-12-23 10:00:00', start_seq: 1, end_seq: 5,
  lines: { tied: 5, before: 5609, not_tied: 0 }, breaks: 0, kinds: [], first: null, checking: false,
};
const BROKEN = {
  ...WHOLE, state: 'broken', breaks: 3,
  kinds: [{ kind: 'line_removed', count: 2, text: 'a line was removed' }, { kind: 'line_changed', count: 1, text: 'a line was changed' }],
  first: { kind: 'line_removed', text: 'a line was removed', seq: 4, line: 5321, at: null },
};

describe('what a report is drawn as', () => {
  test('a trail that holds', () => {
    const { texts, classes } = render(WHOLE);
    expect(texts).toEqual(expect.arrayContaining(['Audit trail', 'Holds', 'Last check', 'Covers the lines since', '2026-12-23 10:00:00 UTC',
      'Lines covered', '5', 'Lines from before, not covered', '5609', 'Places where it does not hold', '0']));
    expect(classes.Holds).toBe('dr-value ok');
    expect(classes['0']).toBe('dr-value');
    expect(texts.some((text) => text.startsWith('It stays reported'))).toBe(false);
  });

  test('a trail that does not hold: each kind with its count, the first place, and what ends it', () => {
    const { texts, classes } = render(BROKEN);
    expect(classes['Does NOT hold']).toBe('dr-value bad');
    expect(classes['3']).toBe('dr-value bad');
    expect(texts).toEqual(expect.arrayContaining([
      'a line was removed: 2', 'a line was changed: 1',
      'First: a line was removed (place 4 of the trail, line 5321 of the audit log).',
    ]));
    expect(texts.at(-1)).toMatch(/^It stays reported so until the trail is started again by a command on the server: see "The audit trail is tied and checked"/);
  });

  test('the first place with its time, and one that names no line', () => {
    const timed = render({ ...BROKEN, first: { kind: 'line_changed', text: 'a line was changed', seq: 9, line: 77, at: '2026-12-23 11:00:00' } });
    expect(timed.texts).toContain('First: a line was changed (place 9 of the trail, line 77 of the audit log, written 2026-12-23 11:00:00 UTC).');
    const record = render({ ...BROKEN, kinds: [], first: { kind: 'record_missing', text: 'the record that says where the trail starts and ends is missing', seq: null, line: null, at: null } });
    expect(record.texts).toContain('First: the record that says where the trail starts and ends is missing.');
  });

  test('not started, and not checked since the server started', () => {
    expect(render({ ...WHOLE, state: 'not_started', since: null, lines: { tied: 0, before: null, not_tied: 0 } }).texts)
      .toEqual(expect.arrayContaining(['Not started yet', '—']));
    const none = render({ state: 'not_checked', checked_at: null, checking: false });
    expect(none.texts).toEqual(expect.arrayContaining(['Not checked since the server started', 'Last check', '—']));
  });

  test('a check that could not be made, and no answer at all', () => {
    for (const trail of [{ state: 'not_checked', failed: true, checked_at: '2026-12-23T10:05:00.000Z' }, null, undefined]) {
      const { texts } = render(trail);
      expect(texts).toHaveLength(1);
      expect(texts[0]).toMatch(/^The audit trail could not be read at the last check/);
    }
  });

  test('a state the page does not know is drawn as unknown, not as holding', () => {
    const { texts } = render({ ...WHOLE, state: 'something_new' });
    expect(texts).not.toContain('Holds');
    expect(texts[1]).toBe('—');
  });

  test('what the server says is written as text, whatever it holds', () => {
    const markup = '<img src=x onerror=alert(1)>';
    const { texts } = render({ ...BROKEN, since: markup, kinds: [{ kind: 'x', count: 1, text: markup }], first: { kind: 'x', text: markup, seq: 1, line: 2, at: markup } });
    expect(texts).toEqual(expect.arrayContaining([`${markup} UTC`, `${markup}: 1`]));
    expect(script).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/);
  });

  test('the states the page knows are the server\'s', () => {
    const { ctx } = render(WHOLE);
    expect(Object.keys(ctx.AT_STATES).sort()).toEqual([...metrics.AUDIT_TRAIL_STATES].sort());
  });

  test('the page draws the server\'s own words for a break: it holds none of its own', () => {
    for (const words of Object.values(C.KINDS)) expect(script).not.toContain(words);
  });
});

describe('what the card asks of the server', () => {
  // The page as it loads: its elements by id, the user kept by the sign-in,
  // and a fetch that answers `answers` in turn.
  function loaded({ role = 'administrator', answers = [] } = {}) {
    const ids = { 'at-panel': element('section'), 'at-body': element('div'), 'at-check': element('button'), 'at-msg': element('span') };
    const asked = [];
    const pending = [];
    const ctx = {
      document: { createElement: element, getElementById: (id) => ids[id] },
      localStorage: { getItem: () => JSON.stringify({ role }) },
      fetch: (url, options) => {
        asked.push([url, options || null]);
        const answer = answers.shift();
        const promise = answer instanceof Error ? Promise.reject(answer) : Promise.resolve({ ok: answer.status === 200, status: answer.status, json: () => Promise.resolve(answer.body) });
        pending.push(promise.catch(() => undefined));
        return promise;
      },
      JSON, Number, Date, String, Error, Promise,
    };
    vm.runInNewContext(HELPERS + FUNCTIONS + AT_LOAD, ctx);
    const settled = async () => {
      for (let i = 0; i < 12; i += 1) await new Promise((resolve) => { setImmediate(resolve); });
    };
    return { ids, asked, settled };
  }

  test('an administrator: the panel is shown and the last check is read', async () => {
    const page = loaded({ answers: [{ status: 200, body: { trail: WHOLE } }] });
    await page.settled();
    expect(page.ids['at-panel'].hidden).toBe(false);
    expect(page.asked).toEqual([['/v1/admin/audit-trail', null]]);
    expect(textsOf(page.ids['at-body'])).toContain('Holds');
  });

  test('anyone else: nothing is shown and nothing is asked', async () => {
    for (const role of ['test_manager', 'company_user', 'certification_user', 'api_client', null]) {
      const page = loaded({ role });
      await page.settled();
      expect([role, page.ids['at-panel'].hidden, page.asked]).toEqual([role, true, []]);
    }
  });

  test('Check now: one POST, the button held meanwhile, the report drawn', async () => {
    const page = loaded({ answers: [{ status: 200, body: { trail: WHOLE } }, { status: 200, body: { trail: BROKEN } }] });
    await page.settled();
    const button = page.ids['at-check'];
    button.listeners.click();
    expect(button.disabled).toBe(true);
    expect(page.ids['at-msg'].textContent).toBe('Reading the trail…');
    await page.settled();
    expect(page.asked[1]).toEqual(['/v1/admin/audit-trail/check', { method: 'POST' }]);
    expect(button.disabled).toBe(false);
    expect(page.ids['at-msg'].textContent).toBe('Checked.');
    expect(textsOf(page.ids['at-body'])).toContain('Does NOT hold');
  });

  test('a check the server refuses: said in the card, the last report left, the button given back', async () => {
    const page = loaded({ answers: [{ status: 200, body: { trail: WHOLE } }, { status: 429, body: {} }] });
    await page.settled();
    page.ids['at-check'].listeners.click();
    await page.settled();
    expect(page.ids['at-msg'].textContent).toBe('The check could not be made (HTTP 429).');
    expect(textsOf(page.ids['at-body'])).toContain('Holds');
    expect(page.ids['at-check'].disabled).toBe(false);
  });

  test('a state that cannot be loaded says so', async () => {
    const page = loaded({ answers: [new Error('Failed to fetch')] });
    await page.settled();
    expect(textsOf(page.ids['at-body'])).toEqual(['The state of the audit trail could not be loaded (Failed to fetch).']);
  });

  test('the card calls its two routes and nothing else', () => {
    const urls = script.match(/fetch\('[^']*'/g);
    expect(urls).toEqual(["fetch('/v1/admin/audit-trail'", "fetch('/v1/admin/audit-trail/check'"]);
    expect(script.match(/method\s*:/g)).toHaveLength(1);
  });
});

describe('the page', () => {
  test('holds the card, hidden until the script shows it, and a button that is a button', () => {
    expect(html).toContain('<section class="dr" id="at-panel" hidden>');
    expect(html).toContain('<button type="button" id="at-check" class="at-button">Check now</button>');
    expect(html).toContain('<div id="at-body">');
    expect(html).toContain('<span id="at-msg" class="dr-note"></span>');
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);
  });

  test('loads the card\'s script after the dashboard\'s, whose helpers it uses', () => {
    const first = html.indexOf('<script src="/js/admin-dashboard.js"></script>');
    const second = html.indexOf('<script src="/js/audit-trail-card.js"></script>');
    expect(first).toBeGreaterThan(0);
    expect(second).toBeGreaterThan(first);
    expect(script).toContain('/* global drText, drWhen */');
  });

  test('the dashboard\'s own script still only reads', () => {
    expect(dashboard).not.toMatch(/method\s*:/);
  });
});
