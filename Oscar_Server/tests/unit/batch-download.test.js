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
 *   - the label says how much has arrived, and how many of the archive's
 *     files out of how many (#1596);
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
const { ENTRIES_HEADER } = require('../../src/api/helpers/batchReports');

const MB = 1024 * 1024;

/** A real archive of `n` reports of `size` bytes, each stored as it is. */
function archive(n = 3, size = 2000) {
  const zip = zipFile.zipWriter();
  const parts = [];
  for (let i = 0; i < n; i += 1) parts.push(...zip.entry(`OTST_DL_${i}.html`, Buffer.alloc(size, 65 + (i % 26))));
  parts.push(zip.end());
  return Buffer.concat(parts);
}
/** The same of reports of text, compressed as the server sends a batch's (#1596). */
async function compressedArchive(n = 3, size = 20000) {
  const zip = zipFile.zipWriter();
  const parts = [];
  for (let i = 0; i < n; i += 1) {
    const text = `<html><body>${`<p>step ${i}: a line of a report, said again</p>`.repeat(Math.ceil(size / 45))}</body></html>`;
    parts.push(...await zip.deflatedEntry(`OTST_DL_${i}.html`, text));
  }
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

  test('how far: the files begun out of the files to come when that is known, the size alone when it is not or is passed', () => {
    expect(D.progressText(12 * MB, 120, 478)).toBe('120 of 478 files, 12 MB');
    expect(D.progressText(14 * MB, 478, 478)).toBe('478 of 478 files, 14 MB');
    expect(D.progressText(12 * MB, 120, 0)).toBe('12 MB');
    expect(D.progressText(12 * MB, 479, 478)).toBe('12 MB');
    expect(D.progressText(0, 0, 478)).toBe('0 of 478 files, 0.0 MB');
    expect(D.progressText(0, 0, 0)).toBe('0.0 MB');                 // nothing yet, of a number not known
  });

  test('the button: preparing until the answer begins, then how far', () => {
    expect(D.progressLabel(0, 0, 0, false)).toBe('⏳ Preparing…');
    expect(D.progressLabel(5 * MB, 12, 478, false)).toBe('⏳ Preparing…');
    expect(D.progressLabel(0, 0, 478, true)).toBe('⏳ 0 of 478 files, 0.0 MB');
    expect(D.progressLabel(12 * MB, 120, 478, true)).toBe('⏳ 120 of 478 files, 12 MB');
    expect(D.progressLabel(12 * MB, 120, 0, true)).toBe('⏳ 12 MB');
    expect(D.progressLabel(0, 0, 0, true)).toBe('⏳ 0.0 MB');
  });
});

describe('how many files the archive will hold', () => {
  const headers = (h) => new Headers(h);

  test('a count of bytes is a whole number above zero', () => {
    expect(D.byteCount('4142')).toBe(4142);
    expect(D.byteCount(' 4142 ')).toBe(4142);
    expect(D.byteCount(4142)).toBe(4142);
    for (const not of ['', null, undefined, '0', '-5', '1.5', '1e9', '12abc', 'abc', '0x10', '1'.repeat(16), {}, []]) expect(D.byteCount(not)).toBe(0);
  });

  test('the server\'s count, else not known: a length of the answer is not a number of files', () => {
    expect(D.expectedFiles(headers({ [D.ENTRIES_HEADER]: '478', 'Content-Length': '7000' }))).toBe(478);
    expect(D.expectedFiles(headers({ 'Content-Length': '7000' }))).toBe(0);
    expect(D.expectedFiles(headers({ [D.ENTRIES_HEADER]: 'junk' }))).toBe(0);
    expect(D.expectedFiles(headers({ 'X-Archive-Size-Estimate': '5000' }))).toBe(0);
    expect(D.expectedFiles(headers({}))).toBe(0);
    expect(D.expectedFiles(null)).toBe(0);
    expect(D.expectedFiles({})).toBe(0);
  });

  test('the page reads the header the server writes', () => {
    expect(D.ENTRIES_HEADER).toBe(ENTRIES_HEADER);
    expect(D.ENTRIES_HEADER).toBe('X-Archive-Entries');
    expect(D.SIZE_HEADER).toBeUndefined();
  });
});

// #1596: the files of an archive counted as its bytes arrive.
describe('the files counted as the archive arrives', () => {
  // The count after each part of `zip` cut at `cuts`.
  function counts(zip, cuts) {
    const take = D.entryCounter();
    const edges = [0, ...cuts, zip.length];
    return edges.slice(1).map((end, i) => take(new Uint8Array(zip.subarray(edges[i], end))));
  }
  // Where each entry's header ends in `zip`, from its directory.
  const headerEnds = (zip) => zipFile.centralEntries(zip).map((e) => e.localOffset + 30);

  test('a stored archive in one part, and a compressed one: every file', async () => {
    expect(counts(archive(4, 3000), [])).toEqual([4]);
    const zip = await compressedArchive(7);
    expect(zipFile.centralEntries(zip).every((e) => e.method === 8 && e.compressedSize < e.size)).toBe(true);
    expect(counts(zip, [])).toEqual([7]);
    expect(counts(archive(0), [])).toEqual([0]);
  });

  test('a file is counted when its header has arrived whole, not a byte before', async () => {
    for (const zip of [archive(4, 3000), await compressedArchive(5)]) {
      const ends = headerEnds(zip);
      for (const [i, end] of ends.entries()) {
        expect(counts(zip, [end - 1])[0]).toBe(i);
        expect(counts(zip, [end])[0]).toBe(i + 1);
      }
      expect(counts(zip, ends)).toEqual([...ends.map((_, i) => i + 1), ends.length]);
    }
  });

  test('whatever the parts, the count ends at the number of files and never goes back', async () => {
    const zip = await compressedArchive(9, 6000);
    for (const step of [1, 7, 29, 30, 31, 64, 1000, zip.length]) {
      const cuts = [];
      for (let at = step; at < zip.length; at += step) cuts.push(at);
      const seen = counts(zip, cuts);
      expect(seen.at(-1)).toBe(9);
      expect(seen.every((n, i) => i === 0 || n >= seen[i - 1])).toBe(true);
    }
  });

  test('an entry of no bytes, and names of any length, are passed as they are', () => {
    const zip = zipFile.zipWriter();
    const parts = [...zip.entry('', ''), ...zip.entry('a'.repeat(300) + '.json', 'x'), ...zip.entry('é日本.html', Buffer.alloc(70000, 1)), zip.end()];
    const whole = Buffer.concat(parts);
    expect(counts(whole, [])).toEqual([3]);
    // The headers end at 30, at 60 and, after a name of 305 bytes and one byte of data, at 396.
    expect(counts(whole, [10, 31, 61, 395, 396, 70500])).toEqual([0, 1, 2, 2, 3, 3, 3]);
  });

  test('the count stops at the directory: its records, whose data may look like anything, are not files', () => {
    const zip = archive(3, 100);
    const ends = headerEnds(zip);
    const directory = zip.length - (22 + zipFile.centralEntries(zip).length * (46 + 'OTST_DL_0.html'.length));
    const take = D.entryCounter();
    expect(take(new Uint8Array(zip.subarray(0, directory)))).toBe(3);
    // Bytes that follow, an entry header among them, change nothing.
    const again = archive(2, 50);
    expect(take(new Uint8Array(zip.subarray(directory)))).toBe(3);
    expect(take(new Uint8Array(again))).toBe(3);
    expect(ends).toHaveLength(3);
  });

  test('what is not an archive as OSCAR writes it is not counted, and is no error', () => {
    const take = D.entryCounter();
    expect(take(new Uint8Array(Buffer.from('<html>not an archive at all, but long enough to be read as a header</html>')))).toBe(0);
    expect(take(new Uint8Array(archive(2)))).toBe(0);
    // An entry whose sizes follow its data (flag bit 3) cannot be passed: the count stops there.
    const zip = archive(3, 100);
    const second = headerEnds(zip)[1] - 30;
    const flagged = Buffer.from(zip);
    flagged[second + 6] |= 8;
    expect(D.entryCounter()(new Uint8Array(flagged))).toBe(1);
    expect(D.entryCounter()(new Uint8Array(0))).toBe(0);
  });

  test('once the count has stopped, nothing that follows is counted, wherever it starts', () => {
    // 30 bytes that are no entry, then an archive that starts where a header would be looked for.
    const take = D.entryCounter();
    expect(take(new Uint8Array(30))).toBe(0);
    expect(take(new Uint8Array(archive(2)))).toBe(0);
    // The same after a flagged entry whose name and data end where a header would: 14 + 106 bytes = 4 times 30.
    const zip = archive(3, 106);
    const second = headerEnds(zip)[1] - 30;
    expect((headerEnds(zip)[2] - 30 - (second + 30)) % 30).toBe(0);
    const flagged = Buffer.from(zip);
    flagged[second + 6] |= 8;
    expect(D.entryCounter()(new Uint8Array(flagged))).toBe(1);
  });

  test('an entry with an extra field after its name is passed whole', () => {
    // As another tool may write one: 9 bytes between the name and the data.
    const one = archive(1, 50);
    const nameEnd = 30 + 'OTST_DL_0.html'.length;
    const head = Buffer.from(one.subarray(0, nameEnd));
    head.writeUInt16LE(9, 28);
    const entry = Buffer.concat([head, Buffer.alloc(9, 7), one.subarray(nameEnd, nameEnd + 50)]);
    expect(counts(Buffer.concat([entry, archive(2, 10)]), [])).toEqual([3]);
    expect(counts(Buffer.concat([entry, archive(2, 10)]), [nameEnd + 9 + 50 + 29, nameEnd + 9 + 50 + 30])).toEqual([1, 2, 3]);
  });

  test('a size past 2 GB is read as it is written', () => {
    // One header alone, naming 3 GB of data: the next 3 GB are passed, not read as headers.
    const head = Buffer.from(archive(1, 10).subarray(0, 30 + 'OTST_DL_0.html'.length));
    head.writeUInt32LE(3 * 1024 * MB, 18);
    const take = D.entryCounter();
    expect(take(new Uint8Array(head))).toBe(1);
    expect(take(new Uint8Array(archive(2, 10)))).toBe(1);
    // The same with no name: what follows the header at once is data, not the next header.
    const unnamed = Buffer.from(Buffer.concat(zipFile.zipWriter().entry('', '')).subarray(0, 30));
    unnamed.writeUInt32LE(3 * 1024 * MB, 18);
    const other = D.entryCounter();
    expect(other(new Uint8Array(unnamed))).toBe(1);
    expect(other(new Uint8Array(archive(2, 10)))).toBe(1);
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
    const stalled = D.failureText('stalled', 12 * MB, 400, 478);
    expect(stalled).toBe('The download stopped: nothing arrived for 60 seconds (400 of 478 files, 12 MB received). Nothing was saved. The connection may be slow or unstable: try again.');
    expect(D.failureText('interrupted', 72 * MB, 400, 0)).toBe('The download was interrupted (72 MB received). Nothing was saved. The connection may be slow or unstable: try again.');
    expect(D.failureText('incomplete', 3 * MB, 20, 478)).toBe('The file arrived incomplete (20 of 478 files, 3.0 MB received). Nothing was saved. The connection may be slow or unstable: try again.');
    expect(D.failureText('stalled', 0, 0, 0)).toContain('(nothing received)');
    expect(D.failureText('stalled', 0, 0, 478)).toContain('(nothing received)');
    expect(D.failureText('other', 5 * MB, 3, 0)).toBe('The download failed (5.0 MB received). Nothing was saved. The connection may be slow or unstable: try again.');
  });

  test('the wait it names is the one kept', () => {
    expect(D.STALL_MS).toBe(60000);
    expect(D.failureText('stalled', 0, 0, 0)).toContain(`${D.STALL_MS / 1000} seconds`);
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
    const w = world({ headers: { 'Content-Type': 'application/zip', [D.ENTRIES_HEADER]: '4' } });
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
    // An entry is 3,044 bytes here: two have begun in the first 5,000, three in 9,000.
    expect(w.progress).toEqual([[0, 0, 0, false], [0, 0, 4, true], [5000, 2, 4, true], [9000, 3, 4, true], [zip.length, 4, 4, true]]);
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

  test('a compressed archive, as the server sends a batch\'s: the file as it came, its files counted', async () => {
    const zip = await compressedArchive(6);
    const w = world({ headers: { 'Content-Type': 'application/zip', [D.ENTRIES_HEADER]: '6' } });
    const done = w.start();
    await settle();
    const half = Math.floor(zip.length / 2);
    w.push(zip.subarray(0, half));
    await settle();
    w.push(zip.subarray(half));
    w.end();
    const { blob } = await done;
    expect((await bytesOf(blob)).equals(zip)).toBe(true);
    expect(w.progress.at(-1)).toEqual([zip.length, 6, 6, true]);
    expect(w.progress[2][1]).toBeGreaterThan(0);
    expect(w.progress[2][1]).toBeLessThan(6);
  });

  test('a file without an announced number of files is received all the same', async () => {
    const zip = archive();
    const w = world();
    const done = w.start();
    await settle();
    w.push(zip);
    w.end();
    const { blob } = await done;
    expect(blob.size).toBe(zip.length);
    expect(w.progress.at(-1)).toEqual([zip.length, 3, 0, true]);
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
      expect(w.progress).toEqual([[0, 0, 0, false]]);
      expect(w.cleared).toEqual([1]);
      expect(w.aborted).toBe(false);
    }
  });
});

describe('a download that does not arrive whole', () => {
  const failed = async (promise) => { try { await promise; } catch (e) { return e; } throw new Error('it did not fail'); };

  test('nothing arrives any more: given up after the wait, and said so', async () => {
    const zip = archive(4, 3000);
    const w = world({ headers: { [D.ENTRIES_HEADER]: '4' } });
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
    expect(err.files).toBe(2);
    expect(err.expected).toBe(4);
    expect(err.message).toBe(D.failureText('stalled', 4000, 2, 4));
    expect(err.message).toContain('(2 of 4 files, 0.0 MB received)');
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
    expect(w.progress).toEqual([[0, 0, 0, false], [0, 0, 0, true]]);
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
    const w = world({ headers: { [D.ENTRIES_HEADER]: '4' } });
    const done = w.start();
    await settle();
    w.push(zip.subarray(0, 6000));
    await settle();
    w.fail(new TypeError('network error'));
    const err = await failed(done);
    expect(err.kind).toBe('interrupted');
    expect(err.received).toBe(6000);
    expect(err.message).toBe(D.failureText('interrupted', 6000, 2, 4));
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
