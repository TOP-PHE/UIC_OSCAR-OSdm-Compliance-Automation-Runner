// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * dashboard-batch-download.test.js — the Dashboard's download of a batch's
 * reports (#405; #221 review, P6), without a browser: the page's own code,
 * lifted out of js/dashboard.js, run with a stand-in for the page.
 *
 * js/batch-download.js receives the file (batch-download.test.js). Held here
 * is what the page does with it:
 *   - the batch's button says how far the download is, and the list drawn
 *     again (every few seconds while a run is active) keeps it;
 *   - a download on its way is not started a second time;
 *   - a file that did not arrive whole leaves a message that stays and a
 *     button that says so, until it is used again;
 *   - the file is saved under the server's name;
 *   - a message can stay until it is closed (nav.js).
 */

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const D = require('../../public/js/batch-download');

const PUBLIC = path.resolve(__dirname, '../../public');
const DASHBOARD = fs.readFileSync(path.join(PUBLIC, 'js/dashboard.js'), 'utf8').replaceAll('\r\n', '\n');
const PAGE = fs.readFileSync(path.join(PUBLIC, 'dashboard.html'), 'utf8');
const NAV = fs.readFileSync(path.join(PUBLIC, 'nav.js'), 'utf8');

const FROM = '// Bulk download (#405)';
const TO = '// Share / unshare a single run with certifiers';
const CODE = DASHBOARD.slice(DASHBOARD.indexOf(FROM), DASHBOARD.indexOf(TO));

const MB = 1024 * 1024;
const IDLE_TITLE = 'Download all 3 reports in this batch as a ZIP';

/** A button of the list, as renderRuns draws it. */
function button(batchId) {
  return { dataset: { action: 'download-batch', batchId }, title: IDLE_TITLE, textContent: '⬇ Reports', style: { background: '#eceff1', color: '#455a64' } };
}

/**
 * The page around the download: its buttons, what it was asked, and a
 * download the test drives (progress(...), then arrive / answer / fail).
 */
function page(batches = ['b-one', 'b-two']) {
  const p = { buttons: batches.map(button), asked: [], toasts: [], saved: [], loggedOut: 0, revoked: [] };
  const fetchArchive = jest.fn((url, opts) => {
    const call = { url, opts };
    call.done = new Promise((resolve, reject) => { call.resolve = resolve; call.reject = reject; });
    p.asked.push(call);
    return call.done;
  });
  const context = vm.createContext({
    OscarBatchDownload: { ...D, fetchArchive },
    document: {
      querySelectorAll: (selector) => {
        if (selector !== '[data-action="download-batch"]') throw new Error(`unexpected selector ${selector}`);
        return p.buttons;
      },
      createElement: (tag) => {
        const a = { tag, clicked: 0, removed: 0, click() { a.clicked += 1; }, remove() { a.removed += 1; } };
        p.saved.push(a);
        return a;
      },
      body: { appendChild: (el) => { el.attached = true; } },
    },
    URL: { createObjectURL: (blob) => `blob:${blob.size}`, revokeObjectURL: (url) => p.revoked.push(url) },
    setTimeout: (fn) => { fn(); },
    oscarToast: (message, kind, opts) => {
      const toast = { message, kind, opts, removed: 0, remove() { toast.removed += 1; } };
      p.toasts.push(toast);
      return toast;
    },
    logout: () => { p.loggedOut += 1; },
    console,
  });
  Object.assign(p, vm.runInContext(`${CODE}\n;({ DOWNLOAD_IDLE, batchDownloads, paintBatchDownloads, setBatchDownload, saveArchive, downloadBatch })`, context, { filename: 'dashboard.js#download' }));
  p.fetchArchive = fetchArchive;
  p.of = (batchId) => p.buttons.find((b) => b.dataset.batchId === batchId);
  // The list drawn again: new buttons, as the page's HTML gives them.
  p.redraw = () => { p.buttons = batches.map(button); if (p.batchDownloads.size) p.paintBatchDownloads(); };
  return p;
}
const answer = (status, { headers = {}, body = {} } = {}) => ({ status, ok: status >= 200 && status < 300, headers: new Headers(headers), json: async () => body });
const failureOf = (kind, received, files, expected) => Object.assign(new Error(D.failureText(kind, received, files, expected)), { kind, received, files, expected });

describe('the button of a batch while its reports come', () => {
  test('says how far the download is, then is itself again and the file is saved under the server\'s name', async () => {
    const p = page();
    const done = p.downloadBatch('b-one');
    expect(p.asked).toHaveLength(1);
    expect(p.asked[0].url).toBe('/v1/runs/batch/b-one/reports.zip');
    expect(p.of('b-one').textContent).toBe('⏳ Preparing…');
    const { onProgress } = p.asked[0].opts;
    onProgress(0, 0, 0, false);
    expect(p.of('b-one').textContent).toBe('⏳ Preparing…');
    onProgress(0, 0, 478, true);
    expect(p.of('b-one').textContent).toBe('⏳ 0 of 478 files, 0.0 MB');
    onProgress(12 * MB, 400, 478, true);
    expect(p.of('b-one').textContent).toBe('⏳ 400 of 478 files, 12 MB');
    expect(p.of('b-one').title).toBe(IDLE_TITLE);
    expect(p.of('b-two').textContent).toBe('⬇ Reports');          // another batch's button is not touched
    p.asked[0].resolve({ response: answer(200, { headers: { 'Content-Disposition': 'attachment; filename="sbb_2026-12-13_batch-ef8987d3.zip"' } }), blob: new Blob([Buffer.alloc(5000)]) });
    await done;
    expect(p.of('b-one').textContent).toBe('⬇ Reports');
    expect(p.of('b-one').title).toBe(IDLE_TITLE);
    expect(p.of('b-one').style).toEqual({ background: '#eceff1', color: '#455a64' });
    expect(p.batchDownloads.size).toBe(0);
    expect(p.saved).toHaveLength(1);
    expect(p.saved[0]).toMatchObject({ tag: 'a', href: 'blob:5000', download: 'sbb_2026-12-13_batch-ef8987d3.zip', attached: true, clicked: 1, removed: 1 });
    expect(p.revoked).toEqual(['blob:5000']);
    expect(p.toasts).toEqual([]);
  });

  test('a file name the server did not give is made from the batch', async () => {
    const p = page(['0123456789abcdef']);
    const done = p.downloadBatch('0123456789abcdef');
    p.asked[0].resolve({ response: answer(200), blob: new Blob(['x']) });
    await done;
    expect(p.saved[0].download).toBe('batch-01234567.zip');
  });

  test('the button is painted only when what it says changes', async () => {
    const p = page();
    p.downloadBatch('b-one');
    const { onProgress } = p.asked[0].opts;
    let painted = 0;
    const b = p.of('b-one');
    let text = b.textContent;
    Object.defineProperty(b, 'textContent', { get: () => text, set: (v) => { painted += 1; text = v; } });
    onProgress(12 * MB, 400, 478, true);
    onProgress(12 * MB + 1000, 400, 478, true);
    onProgress(12 * MB + 200000, 400, 478, true);
    expect(painted).toBe(1);
    onProgress(13 * MB, 400, 478, true);
    expect(painted).toBe(2);
    expect(text).toBe('⏳ 400 of 478 files, 13 MB');
    // One more file, the same size shown: the button says so.
    onProgress(13 * MB + 1000, 401, 478, true);
    expect(painted).toBe(3);
    expect(text).toBe('⏳ 401 of 478 files, 13 MB');
  });

  test('the list drawn again keeps what the button says', async () => {
    const p = page();
    p.downloadBatch('b-one');
    p.asked[0].opts.onProgress(40 * MB, 300, 478, true);
    const before = p.of('b-one');
    p.redraw();
    expect(p.of('b-one')).not.toBe(before);
    expect(p.of('b-one').textContent).toBe('⏳ 300 of 478 files, 40 MB');
    expect(p.of('b-two').textContent).toBe('⬇ Reports');
    // And what arrives next is put on the button that is on the page now.
    p.asked[0].opts.onProgress(41 * MB, 310, 478, true);
    expect(p.of('b-one').textContent).toBe('⏳ 310 of 478 files, 41 MB');
    expect(before.textContent).toBe('⏳ 300 of 478 files, 40 MB');
  });

  test('the page draws the list, then puts the downloads back on it', () => {
    const start = DASHBOARD.indexOf('function renderRuns(');
    const render = DASHBOARD.slice(start, DASHBOARD.indexOf('\n}\n', start));
    const drawn = render.indexOf('el.innerHTML = html;');
    expect(drawn).toBeGreaterThan(0);
    expect(render.indexOf('if (batchDownloads.size) paintBatchDownloads();')).toBeGreaterThan(drawn);
    expect(render).toContain('data-action="download-batch" data-batch-id="${batchId}"');
    // "⏳ 22 / 59 MB" is wider than "⬇ Reports": the button keeps one line.
    expect(render).toContain('white-space:nowrap">⬇ Reports</button>');
  });

  test('a download on its way is not started a second time, another batch\'s is its own', async () => {
    const p = page();
    p.downloadBatch('b-one');
    p.downloadBatch('b-one');
    p.redraw();
    p.downloadBatch('b-one');
    expect(p.asked).toHaveLength(1);
    p.downloadBatch('b-two');
    expect(p.asked).toHaveLength(2);
    p.asked[1].opts.onProgress(5 * MB, 7, 0, true);
    expect(p.of('b-two').textContent).toBe('⏳ 5.0 MB');
    expect(p.of('b-one').textContent).toBe('⏳ Preparing…');
  });

  test('the batch is written into the address as one segment', () => {
    const p = page(['a b/c?d']);
    p.downloadBatch('a b/c?d');
    expect(p.asked[0].url).toBe('/v1/runs/batch/a%20b%2Fc%3Fd/reports.zip');
  });

  test('once it has ended it can be asked again', async () => {
    const p = page();
    const done = p.downloadBatch('b-one');
    p.asked[0].resolve({ response: answer(200), blob: new Blob(['x']) });
    await done;
    p.downloadBatch('b-one');
    expect(p.asked).toHaveLength(2);
  });
});

describe('a file that did not arrive whole', () => {
  test('the message stays until it is closed, and the button says so until it is used again', async () => {
    const p = page();
    const done = p.downloadBatch('b-one');
    p.asked[0].opts.onProgress(12 * MB, 400, 478, true);
    p.asked[0].reject(failureOf('stalled', 12 * MB, 400, 478));
    await done;
    const message = D.failureText('stalled', 12 * MB, 400, 478);
    expect(p.toasts).toHaveLength(1);
    expect(p.toasts[0]).toMatchObject({ message, kind: 'error', opts: { stay: true } });
    expect(p.of('b-one').textContent).toBe('⚠ Retry');
    expect(p.of('b-one').title).toBe(message);
    expect(p.of('b-one').style).toEqual({ background: '#fff3e0', color: '#e65100' });
    expect(p.saved).toEqual([]);
    // Drawn again, it still says so.
    p.redraw();
    expect(p.of('b-one').textContent).toBe('⚠ Retry');
    expect(p.of('b-one').title).toBe(message);
    expect(p.of('b-two').textContent).toBe('⬇ Reports');
    expect(p.of('b-two').style).toEqual({ background: '#eceff1', color: '#455a64' });
  });

  test('used again: the message of before goes, and the download starts', async () => {
    const p = page();
    const first = p.downloadBatch('b-one');
    p.asked[0].reject(failureOf('interrupted', 3 * MB, 0));
    await first;
    expect(p.toasts[0].removed).toBe(0);
    const second = p.downloadBatch('b-one');
    expect(p.toasts[0].removed).toBe(1);
    expect(p.asked).toHaveLength(2);
    expect(p.of('b-one').textContent).toBe('⏳ Preparing…');
    expect(p.of('b-one').title).toBe(IDLE_TITLE);
    expect(p.of('b-one').style).toEqual({ background: '#eceff1', color: '#455a64' });
    p.asked[1].resolve({ response: answer(200), blob: new Blob(['x']) });
    await second;
    expect(p.of('b-one').textContent).toBe('⬇ Reports');
    expect(p.saved).toHaveLength(1);
    expect(p.toasts).toHaveLength(1);
  });

  test.each(['stalled', 'interrupted', 'incomplete'])('%s: the module\'s own words', async (kind) => {
    const p = page();
    const done = p.downloadBatch('b-one');
    p.asked[0].reject(failureOf(kind, 5 * MB, 100, 478));
    await done;
    expect(p.toasts[0].message).toBe(D.failureText(kind, 5 * MB, 100, 478));
  });

  test('a failure that is not the module\'s is told as a network error', async () => {
    const p = page();
    const done = p.downloadBatch('b-one');
    p.asked[0].reject(new TypeError('Failed to fetch'));
    await done;
    expect(p.toasts[0]).toMatchObject({ message: 'Network error during download: Failed to fetch', kind: 'error', opts: { stay: true } });
    expect(p.of('b-one').textContent).toBe('⚠ Retry');
  });
});

describe('an answer that is not the file', () => {
  test('a session that ended: signed out, the button itself again', async () => {
    const p = page();
    const done = p.downloadBatch('b-one');
    p.asked[0].resolve({ response: answer(401) });
    await done;
    expect(p.loggedOut).toBe(1);
    expect(p.toasts).toEqual([]);
    expect(p.of('b-one').textContent).toBe('⬇ Reports');
    expect(p.batchDownloads.size).toBe(0);
  });

  test('a refusal is said in the server\'s words, in a message that goes by itself', async () => {
    const p = page();
    const none = p.downloadBatch('b-one');
    p.asked[0].resolve({ response: answer(404, { body: { title: 'No reports', detail: 'No downloadable artifacts found for this batch yet.' } }) });
    await none;
    const many = p.downloadBatch('b-one');
    p.asked[1].resolve({ response: answer(429, { body: { title: 'Too Many Requests' } }) });
    await many;
    const odd = p.downloadBatch('b-one');
    p.asked[2].resolve({ response: { ...answer(502), json: async () => { throw new Error('not JSON'); } } });
    await odd;
    expect(p.toasts.map((t) => [t.message, t.kind, t.opts])).toEqual([
      ['Download failed (404): No downloadable artifacts found for this batch yet.', 'error', undefined],
      ['Download failed (429): Too Many Requests', 'error', undefined],
      ['Download failed (502): Unknown error', 'error', undefined],
    ]);
    expect(p.loggedOut).toBe(0);
    expect(p.saved).toEqual([]);
    expect(p.of('b-one').textContent).toBe('⬇ Reports');
    expect(p.batchDownloads.size).toBe(0);
  });
});

describe('the page around it', () => {
  test('loads the module before its own script', () => {
    const module = PAGE.indexOf('<script src="/js/batch-download.js"></script>');
    const own = PAGE.indexOf('<script src="/js/dashboard.js"></script>');
    expect(module).toBeGreaterThan(0);
    expect(own).toBeGreaterThan(module);
    expect(DASHBOARD.split('\n')[0]).toContain('OscarBatchDownload');
  });

  test('a click on the button starts the download of its batch', () => {
    expect(DASHBOARD).toContain('downloadBatch(dlEl.dataset.batchId).catch(oscarReportError);');
  });

  test('the module is the browser\'s global under the name the page uses', () => {
    const context = vm.createContext({});
    vm.runInContext(fs.readFileSync(path.join(PUBLIC, 'js/batch-download.js'), 'utf8'), context, { filename: 'batch-download.js' });
    expect(Object.keys(context.OscarBatchDownload).sort()).toEqual(Object.keys(D).sort());
    expect(context.OscarBatchDownload.progressLabel(0, 0, 0, false)).toBe('⏳ Preparing…');
  });
});

describe('a message that stays (nav.js)', () => {
  function openNav() {
    const timers = [];
    const made = [];
    const element = (tag) => {
      const el = { tag, style: {}, children: [], removed: 0, appendChild(c) { el.children.push(c); }, remove() { el.removed += 1; } };
      made.push(el);
      return el;
    };
    const storage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
    const win = { fetch: () => Promise.resolve(new Response('{}')), localStorage: storage, sessionStorage: storage,
      location: { href: 'https://oscar.example/dashboard.html', origin: 'https://oscar.example' }, esc: (s) => String(s) };
    const body = element('body');
    const context = vm.createContext({ ...win, URL, Headers, Response, console,
      setTimeout: (fn, ms) => { timers.push({ fn, ms }); },
      document: { getElementById: () => null, createElement: element, body } });
    context.window = context;
    vm.runInContext(NAV, context, { filename: 'nav.js' });
    return { toast: context.oscarToast, timers, body };
  }

  test('an error goes by itself after twelve seconds', () => {
    const nav = openNav();
    const t = nav.toast('gone soon', 'error');
    expect(nav.timers.map((x) => x.ms)).toEqual([12000]);
    expect(t.removed).toBe(0);
    nav.timers[0].fn();
    expect(t.removed).toBe(1);
  });

  test('with stay it is there until it is closed, and the caller gets it to take away', () => {
    const nav = openNav();
    const t = nav.toast('still there', 'error', { stay: true });
    expect(nav.timers).toEqual([]);
    expect(t.children.map((c) => c.textContent)).toEqual(['⛔', 'still there', '✕']);
    t.children[2].onclick();
    expect(t.removed).toBe(1);
  });

  test('other options, or none, leave it as it was', () => {
    const nav = openNav();
    nav.toast('a', 'info');
    nav.toast('b', 'warning', {});
    nav.toast('c', 'success', { stay: false });
    nav.toast('d');
    expect(nav.timers.map((x) => x.ms)).toEqual([7000, 12000, 7000, 7000]);
  });
});
