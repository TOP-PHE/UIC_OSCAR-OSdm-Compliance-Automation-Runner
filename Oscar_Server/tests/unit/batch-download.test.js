// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * batch-download.test.js — how the Dashboard receives a batch's reports
 * archive (public/js/batch-download.js; #405, #221 review P6).
 *
 * The file comes without a Content-Length and can take minutes on a slow
 * link. Held here, without a browser (Node's own Response, Blob and streams):
 *
 *   - the label says how much has arrived, of about how much;
 *   - a download from which nothing arrives any more is given up, and one
 *     that is slow but alive is not;
 *   - nothing is handed over that is not a whole archive, whether the cut was
 *     told (an error of the stream) or not (a stream that just ends);
 *   - an answer that is not the file is left to the caller;
 *   - the header the page reads is the one the server writes.
 */

const { ReadableStream } = require('node:stream/web');
const D = require('../../public/js/batch-download');
const zipFile = require('../../src/utils/zip');
const { SIZE_HEADER } = require('../../src/api/helpers/batchReports');

const MB = 1024 * 1024;

/** A real archive of `n` reports of `size` bytes, as the server writes it. */
function archive(n = 3, size = 2000) {
  const zip = zipFile.zipWriter();
  const parts = [];
  for (let i = 0; i < n; i += 1) parts.push(...zip.entry(`OTST_DL_${i}.html`, Buffer.alloc(size, 65 + (i % 26))));
  parts.push(zip.end());
  return Buffer.concat(parts);
}
const tailOf = (buf) => new Uint8Array(buf.subarray(buf.length - 22));

describe('what the label says', () => {
  test('megabytes: one decimal under 10 MB, none from there', () => {
    expect(D.megabytes(0)).toBe('0.0');
    expect(D.megabytes(450 * 1024)).toBe('0.4');
    expect(D.megabytes(9.94 * MB)).toBe('9.9');
    expect(D.megabytes(10 * MB)).toBe('10');
    expect(D.megabytes(72596497)).toBe('69');
    expect(D.megabytes(-5)).toBe('0.0');
    expect(D.megabytes(undefined)).toBe('0.0');
    expect(D.megabytes('junk')).toBe('0.0');
  });

  test('how far: of about how much when that is known, alone when it is not or is passed', () => {
    expect(D.progressText(12 * MB, 98 * MB)).toBe('12 / 98 MB');
    expect(D.progressText(98 * MB, 98 * MB)).toBe('98 / 98 MB');
    expect(D.progressText(12 * MB, 0)).toBe('12 MB');
    expect(D.progressText(99 * MB, 98 * MB)).toBe('99 MB');
    expect(D.progressText(0, 5 * MB)).toBe('0.0 / 5.0 MB');
    expect(D.progressText(0, 0)).toBe('0.0 MB');                    // nothing yet, of a size not known
  });

  test('the button: preparing until the answer begins, then how far', () => {
    expect(D.progressLabel(0, 0, false)).toBe('⏳ Preparing…');
    expect(D.progressLabel(5 * MB, 98 * MB, false)).toBe('⏳ Preparing…');
    expect(D.progressLabel(0, 98 * MB, true)).toBe('⏳ 0.0 / 98 MB');
    expect(D.progressLabel(12 * MB, 0, true)).toBe('⏳ 12 MB');
    expect(D.progressLabel(0, 0, true)).toBe('⏳ 0.0 MB');
  });
});

describe('about how large the file will be', () => {
  const headers = (h) => new Headers(h);

  test('a count of bytes is a whole number above zero', () => {
    expect(D.byteCount('4142')).toBe(4142);
    expect(D.byteCount(' 4142 ')).toBe(4142);
    expect(D.byteCount(4142)).toBe(4142);
    for (const not of ['', null, undefined, '0', '-5', '1.5', '1e9', '12abc', 'abc', '0x10', '1'.repeat(16), {}, []]) expect(D.byteCount(not)).toBe(0);
  });

  test('the server\'s estimate first, else a Content-Length, else not known', () => {
    expect(D.expectedBytes(headers({ [D.SIZE_HEADER]: '5000', 'Content-Length': '7000' }))).toBe(5000);
    expect(D.expectedBytes(headers({ 'Content-Length': '7000' }))).toBe(7000);
    expect(D.expectedBytes(headers({ [D.SIZE_HEADER]: 'junk', 'Content-Length': '7000' }))).toBe(7000);
    expect(D.expectedBytes(headers({}))).toBe(0);
    expect(D.expectedBytes(null)).toBe(0);
    expect(D.expectedBytes({})).toBe(0);
  });

  test('the page reads the header the server writes', () => {
    expect(D.SIZE_HEADER).toBe(SIZE_HEADER);
    expect(D.SIZE_HEADER).toBe('X-Archive-Size-Estimate');
  });
});

describe('a whole archive ends with its directory', () => {
  const whole = archive();

  test('the server\'s archive is whole', () => {
    expect(D.zipIsWhole(tailOf(whole), whole.length)).toBe(true);
    const one = archive(1, 0);
    expect(D.zipIsWhole(tailOf(one), one.length)).toBe(true);
  });

  test('an archive cut anywhere is not', () => {
    for (const cut of [1, 21, 22, 23, 100, whole.length - 30, whole.length - 22]) {
      const part = whole.subarray(0, whole.length - cut);
      const tail = part.length >= 22 ? tailOf(part) : null;
      expect(D.zipIsWhole(tail, part.length)).toBe(false);
    }
  });

  test('its last record, with another length, is not', () => {
    const tail = tailOf(whole);
    expect(D.zipIsWhole(tail, whole.length + 1)).toBe(false);
    expect(D.zipIsWhole(tail, whole.length - 1)).toBe(false);
    expect(D.zipIsWhole(tail, 22)).toBe(false);
  });

  test('each member of the last record counts', () => {
    const changed = (at, by) => { const t = tailOf(whole); t[at] = (t[at] + by) & 0xFF; return t; };
    for (const at of [0, 1, 2, 3]) expect(D.zipIsWhole(changed(at, 1), whole.length)).toBe(false);        // its signature
    for (const at of [12, 13, 14, 15]) expect(D.zipIsWhole(changed(at, 1), whole.length)).toBe(false);    // the directory's size
    for (const at of [16, 17, 18, 19]) expect(D.zipIsWhole(changed(at, 1), whole.length)).toBe(false);    // where it starts
    for (const at of [20, 21]) expect(D.zipIsWhole(changed(at, 1), whole.length)).toBe(false);            // a comment: OSCAR writes none
  });

  test('a directory that starts past 2 GB is read as it is written', () => {
    // 0x90000000 has its top bit set: read as a signed number it would be negative.
    const tail = new Uint8Array(22);
    tail.set([0x50, 0x4b, 0x05, 0x06], 0);
    new DataView(tail.buffer).setUint32(12, 1000, true);
    new DataView(tail.buffer).setUint32(16, 0x90000000, true);
    expect(D.zipIsWhole(tail, 0x90000000 + 1000 + 22)).toBe(true);
    expect(D.zipIsWhole(tail, 1000 + 22)).toBe(false);
  });

  test('what is not 22 bytes is not a last record', () => {
    expect(D.zipIsWhole(null, 100)).toBe(false);
    expect(D.zipIsWhole(undefined, 100)).toBe(false);
    expect(D.zipIsWhole(new Uint8Array(21), 21)).toBe(false);
    expect(D.zipIsWhole(new Uint8Array(23), 23)).toBe(false);
    // A last record with something after it: the 22 bytes must be the file's own end.
    expect(D.zipIsWhole(new Uint8Array([...tailOf(whole), 0]), whole.length)).toBe(false);
    expect(D.zipIsWhole(tailOf(whole), undefined)).toBe(false);
    expect(D.zipIsWhole(tailOf(whole), 0)).toBe(false);
  });
});

describe('what the person is told', () => {
  test('each way of failing says what arrived, that nothing was saved, and to try again', () => {
    const stalled = D.failureText('stalled', 72 * MB, 98 * MB);
    expect(stalled).toBe('The download stopped: nothing arrived for 60 seconds (72 / 98 MB received). Nothing was saved. The connection may be slow or unstable: try again.');
    expect(D.failureText('interrupted', 72 * MB, 0)).toBe('The download was interrupted (72 MB received). Nothing was saved. The connection may be slow or unstable: try again.');
    expect(D.failureText('incomplete', 3 * MB, 98 * MB)).toBe('The file arrived incomplete (3.0 / 98 MB received). Nothing was saved. The connection may be slow or unstable: try again.');
    expect(D.failureText('stalled', 0, 0)).toContain('(nothing received)');
    expect(D.failureText('other', 5 * MB, 0)).toBe('The download failed (5.0 MB received). Nothing was saved. The connection may be slow or unstable: try again.');
  });

  test('the wait it names is the one kept', () => {
    expect(D.STALL_MS).toBe(60000);
    expect(D.failureText('stalled', 0, 0)).toContain(`${D.STALL_MS / 1000} seconds`);
  });
});

// ── fetchArchive, on a clock of its own ──────────────────────────────────────

/**
 * A world for one download: a clock the test moves, the watch it was asked
 * to keep, and an answer whose body the test feeds.
 *   push(bytes)  one more part       end()   the body ends
 *   fail(err)    the body fails      tick(ms) time passes, the watch looks
 *   answer()     the answer begins, in a world made with answers: false
 */
function world({ status = 200, headers = { 'Content-Type': 'application/zip' }, answers = true } = {}) {
  const w = { now: 1000, watches: [], cleared: [], asked: [], progress: [], aborted: false };
  let body;
  const stream = new ReadableStream({ start(c) { body = c; } });
  let answer;
  const answered = new Promise((resolve, reject) => { answer = { resolve, reject }; });
  w.env = {
    now: () => w.now,
    setInterval: (fn, ms) => { w.watches.push({ fn, ms }); return w.watches.length; },
    clearInterval: (id) => { w.cleared.push(id); },
    fetch: (url, init) => {
      w.asked.push({ url, init });
      init.signal.addEventListener('abort', () => {
        w.aborted = true;
        const gone = new globalThis.DOMException('The operation was aborted.', 'AbortError');
        answer.reject(gone);
        try { body.error(gone); } catch { /* already closed */ }
      });
      if (answers) w.answer();
      return answered;
    },
  };
  w.answer = () => answer.resolve(new Response(stream, { status, headers }));   // for a world made with answers: false
  w.push = (bytes) => body.enqueue(new Uint8Array(bytes));
  w.end = () => body.close();
  w.fail = (err) => body.error(err);
  w.tick = (ms) => { w.now += ms; for (const watch of w.watches) watch.fn(); };
  w.start = (opts = {}) => D.fetchArchive('/v1/runs/batch/b1/reports.zip', {
    env: w.env, onProgress: (...a) => w.progress.push(a), ...opts,
  });
  return w;
}
// Lets what was started go as far as it can.
const settle = async () => { for (let i = 0; i < 20; i += 1) await new Promise((r) => setImmediate(r)); };
const bytesOf = async (blob) => Buffer.from(await blob.arrayBuffer());

describe('receiving the archive', () => {
  test('a whole archive, part after part: the file, and how far it was at each part', async () => {
    const zip = archive(4, 3000);
    const w = world({ headers: { 'Content-Type': 'application/zip', [D.SIZE_HEADER]: String(zip.length - 400) } });
    const done = w.start();
    await settle();
    expect(w.asked).toHaveLength(1);
    expect(w.asked[0].url).toBe('/v1/runs/batch/b1/reports.zip');
    expect(w.asked[0].init.signal).toBeInstanceOf(AbortSignal);
    w.push(zip.subarray(0, 5000));
    await settle();
    w.push(zip.subarray(5000, 9000));
    await settle();
    w.push(zip.subarray(9000));
    w.end();
    const { response, blob } = await done;
    expect(response.status).toBe(200);
    expect(blob.type).toBe('application/zip');
    expect((await bytesOf(blob)).equals(zip)).toBe(true);
    const about = zip.length - 400;
    expect(w.progress).toEqual([[0, 0, false], [0, about, true], [5000, about, true], [9000, about, true], [zip.length, about, true]]);
    expect(w.aborted).toBe(false);
  });

  test('the watch is kept while the file comes, and let go at the end', async () => {
    const zip = archive();
    const w = world();
    const done = w.start();
    await settle();
    expect(w.watches).toHaveLength(1);
    expect(w.watches[0].ms).toBe(5000);
    expect(w.cleared).toEqual([]);
    w.push(zip);
    w.end();
    await done;
    expect(w.cleared).toEqual([1]);
  });

  test('a file without an announced size is received all the same', async () => {
    const zip = archive();
    const w = world();
    const done = w.start();
    await settle();
    w.push(zip);
    w.end();
    const { blob } = await done;
    expect(blob.size).toBe(zip.length);
    expect(w.progress.at(-1)).toEqual([zip.length, 0, true]);
  });

  test('a large file is kept in pieces and comes out as it went in', async () => {
    // Past the 8 MB at which parts are folded, several times, in parts that do not fall on it.
    const zip = archive(5, 5 * MB);
    const w = world();
    const blobs = [];
    w.env.Blob = class extends Blob { constructor(parts, opts) { super(parts, opts); blobs.push(parts.length); } };
    const done = w.start();
    await settle();
    const step = 3 * MB + 17;
    for (let at = 0; at < zip.length; at += step) { w.push(zip.subarray(at, Math.min(zip.length, at + step))); await settle(); }
    w.end();
    const { blob } = await done;
    expect(blob.size).toBe(zip.length);
    expect((await bytesOf(blob)).equals(zip)).toBe(true);
    // 25 MB in parts of 3 MB: folded every three parts (9 MB), then what is left, then the file itself.
    expect(blobs).toEqual([3, 3, 3, blobs.at(-1)]);
    expect(blobs.at(-1)).toBe(3);
  });

  test('an answer that is not the file is left to the caller, its body unread', async () => {
    for (const status of [401, 403, 404, 429, 500]) {
      const w = world({ status, headers: { 'Content-Type': 'application/json' } });
      const done = w.start();
      await settle();
      const out = await done;
      expect(out.blob).toBeUndefined();
      expect(out.response.status).toBe(status);
      expect(out.response.bodyUsed).toBe(false);
      expect(w.progress).toEqual([[0, 0, false]]);
      expect(w.cleared).toEqual([1]);
      expect(w.aborted).toBe(false);
    }
  });
});

describe('a download that does not arrive whole', () => {
  const failed = async (promise) => { try { await promise; } catch (e) { return e; } throw new Error('it did not fail'); };

  test('nothing arrives any more: given up after the wait, and said so', async () => {
    const zip = archive(4, 3000);
    const w = world({ headers: { [D.SIZE_HEADER]: String(zip.length) } });
    const done = w.start();
    await settle();
    w.push(zip.subarray(0, 4000));
    await settle();
    w.tick(55000);
    await settle();
    expect(w.aborted).toBe(false);                 // 55 s: still waited for
    w.tick(5000);
    const err = await failed(done);
    expect(w.aborted).toBe(true);
    expect(err.kind).toBe('stalled');
    expect(err.received).toBe(4000);
    expect(err.expected).toBe(zip.length);
    expect(err.message).toBe(D.failureText('stalled', 4000, zip.length));
    expect(w.cleared).toEqual([1]);
  });

  test('the wait starts again at each part: slow, but alive, is received', async () => {
    const zip = archive(6, 1000);
    const w = world();
    const done = w.start();
    await settle();
    const step = Math.ceil(zip.length / 6);
    for (let at = 0; at < zip.length; at += step) {
      w.tick(50000);                               // five minutes in all, never a minute without a part
      await settle();
      w.push(zip.subarray(at, Math.min(zip.length, at + step)));
      await settle();
    }
    w.end();
    const { blob } = await done;
    expect(blob.size).toBe(zip.length);
    expect(w.aborted).toBe(false);
  });

  test('an empty part is not something that arrived', async () => {
    const w = world();
    const done = w.start();
    await settle();
    for (let i = 0; i < 2; i += 1) { w.tick(20000); w.push([]); await settle(); }
    expect(w.aborted).toBe(false);                 // 40 s
    w.tick(20000);                                 // a minute with empty parts only
    const err = await failed(done);
    expect(err.kind).toBe('stalled');
    expect(err.received).toBe(0);
    expect(w.progress).toEqual([[0, 0, false], [0, 0, true]]);
  });

  test('no answer at all: given up after the wait, nothing received', async () => {
    const w = world({ answers: false });
    const done = w.start();
    await settle();
    w.tick(59000);
    await settle();
    expect(w.aborted).toBe(false);
    w.tick(1000);
    const err = await failed(done);
    expect(err.kind).toBe('stalled');
    expect(err.received).toBe(0);
    expect(err.message).toContain('(nothing received)');
    expect(w.cleared).toEqual([1]);
  });

  test('the wait counts again from the answer', async () => {
    // 50 s before the answer, then 50 s before the first part: neither is a minute.
    const zip = archive();
    const w = world({ answers: false });
    const done = w.start();
    await settle();
    w.tick(50000);
    await settle();
    w.answer();
    await settle();
    w.tick(50000);
    await settle();
    expect(w.aborted).toBe(false);
    w.push(zip);
    w.end();
    const { blob } = await done;
    expect(blob.size).toBe(zip.length);
  });

  test('the link fails on the way: interrupted, with what had arrived', async () => {
    const zip = archive(4, 3000);
    const w = world({ headers: { [D.SIZE_HEADER]: String(zip.length) } });
    const done = w.start();
    await settle();
    w.push(zip.subarray(0, 6000));
    await settle();
    w.fail(new TypeError('network error'));
    const err = await failed(done);
    expect(err.kind).toBe('interrupted');
    expect(err.received).toBe(6000);
    expect(err.message).toBe(D.failureText('interrupted', 6000, zip.length));
    expect(err.cause).toBeInstanceOf(TypeError);
    expect(w.cleared).toEqual([1]);
  });

  test('the request itself fails: interrupted, nothing received', async () => {
    const w = world({ answers: false });
    w.env.fetch = () => Promise.reject(new TypeError('Failed to fetch'));
    const err = await failed(w.start());
    expect(err.kind).toBe('interrupted');
    expect(err.received).toBe(0);
    expect(w.cleared).toEqual([1]);
  });

  test('a file that ends early without a word is not handed over', async () => {
    const zip = archive(4, 3000);
    for (const kept of [0, 10, 21, 22, 5000, zip.length - 1]) {
      const w = world();
      const done = w.start();
      await settle();
      if (kept) w.push(zip.subarray(0, kept));
      w.end();
      const err = await failed(done);
      expect(err.kind).toBe('incomplete');
      expect(err.received).toBe(kept);
      expect(err.message).toBe(D.failureText('incomplete', kept, 0));
    }
  });

  test('a shorter wait can be asked, and is looked at as often', async () => {
    const w = world();
    const done = w.start({ stallMs: 2000 });
    await settle();
    expect(w.watches[0].ms).toBe(2000);
    w.tick(1999);
    await settle();
    expect(w.aborted).toBe(false);
    w.tick(1);
    expect((await failed(done)).kind).toBe('stalled');
  });

  test('the last part arrives as the wait runs out: the file is the file', async () => {
    const zip = archive();
    const w = world();
    const done = w.start();
    await settle();
    w.push(zip);
    w.end();
    w.tick(60000);                                 // the watch gives up on a file that is all there
    const { blob } = await done;
    expect(blob.size).toBe(zip.length);
  });
});
