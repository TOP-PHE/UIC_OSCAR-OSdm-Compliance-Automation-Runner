// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

// ── A batch's reports archive, received by the page (#405; #221 review, P6) ──
// The Dashboard asks GET /v1/runs/batch/:id/reports.zip and saves the file
// itself. The file comes as it is made, without a Content-Length, and can be
// tens of megabytes on a slow or mobile link. So the page:
//   - says how much has arrived, and how many of the archive's files have
//     begun out of how many (the server's X-Archive-Entries, counted here as
//     the bytes arrive; for the label only: nothing is decided on it). The
//     reports are compressed in the archive (#1596), so its size is not
//     known before it is made;
//   - gives up when nothing has arrived for STALL_MS: a proxy closes a
//     download its client stopped reading, and a browser on a link that went
//     silent does not always see that close;
//   - saves nothing that is not a whole archive: the file must end with its
//     directory, wherever the cut was made and whether or not it was told.
//
// Loaded by dashboard.html before dashboard.js (browser global
// OscarBatchDownload) and required by tests/unit/batch-download.test.js.
(function (root) {
  'use strict';

  const ENTRIES_HEADER = 'X-Archive-Entries';
  const LOCAL_HEADER = 30;         // a ZIP entry's own header, before its name
  const STALL_MS = 60000;          // nothing received for this long: given up
  const WATCH_MS = 5000;           // how often that is looked at
  const FOLD_BYTES = 8 * 1024 * 1024;
  const MB = 1024 * 1024;
  const END_RECORD = 22;           // a ZIP's last record, without a comment

  /** A count of bytes in megabytes: one decimal under 10 MB, none from there. */
  function megabytes(bytes) {
    const mb = Math.max(0, Number(bytes) || 0) / MB;
    return mb < 10 ? mb.toFixed(1) : String(Math.round(mb));
  }

  /** A header's count of bytes: a whole number above zero, else 0 (not known). */
  function byteCount(text) {
    const s = String(text == null ? '' : text).trim();
    if (!/^\d{1,15}$/.test(s)) return 0;
    return Number(s);
  }

  /** How many files the archive will hold at most: the server's count, else 0 (not known). */
  function expectedFiles(headers) {
    return byteCount(headers && typeof headers.get === 'function' ? headers.get(ENTRIES_HEADER) : '');
  }

  /**
   * Counts the files of an archive as its bytes arrive. Each entry starts
   * with a header that gives the length of its name and of its data, so the
   * next header is found without reading the data. `take(part)` is given each
   * part received and answers how many files have begun. The count stops at
   * the archive's directory, and at anything that is not an entry as OSCAR
   * writes it: it is for a label, never a reason to refuse a file.
   */
  function entryCounter() {
    const head = new Uint8Array(LOCAL_HEADER);
    let have = 0;      // bytes of the header in hand
    let skip = 0;      // bytes of name and data still to pass
    let files = 0;
    let over = false;
    const u16 = (at) => head[at] | (head[at + 1] << 8);
    const u32 = (at) => (u16(at) | (u16(at + 2) << 16)) >>> 0;
    return function take(part) {
      let at = 0;
      while (!over && at < part.length) {
        if (skip > 0) {
          const passed = Math.min(skip, part.length - at);
          skip -= passed;
          at += passed;
          continue;
        }
        const taken = Math.min(LOCAL_HEADER - have, part.length - at);
        head.set(part.subarray(at, at + taken), have);
        have += taken;
        at += taken;
        if (have < LOCAL_HEADER) break;
        have = 0;
        // Not an entry (the directory starts here), or one whose sizes follow its data.
        if (u32(0) !== 0x04034b50 || (u16(6) & 8) !== 0) over = true;
        else {
          files += 1;
          skip = u16(26) + u16(28) + u32(18);
        }
      }
      return files;
    };
  }

  /**
   * How far the download is: "12 of 98 files, 3.4 MB", or "3.4 MB" when the
   * number of files is not known or is passed.
   */
  function progressText(received, files, expected) {
    const size = megabytes(received) + ' MB';
    if (expected > 0 && files <= expected) return files + ' of ' + expected + ' files, ' + size;
    return size;
  }

  /** What the button says while the file is on its way. */
  function progressLabel(received, files, expected, started) {
    return started ? '⏳ ' + progressText(received, files, expected) : '⏳ Preparing…';
  }

  /**
   * Whether `tail`, the last 22 bytes of a file of `total` bytes, is the end
   * of a ZIP archive that is all there: the end record, without a comment,
   * whose directory ends where the record starts.
   */
  function zipIsWhole(tail, total) {
    if (tail?.length !== END_RECORD) return false;
    const u32 = (at) => (tail[at] | (tail[at + 1] << 8) | (tail[at + 2] << 16) | (tail[at + 3] << 24)) >>> 0;
    if (u32(0) !== 0x06054b50) return false;
    if (tail[20] !== 0 || tail[21] !== 0) return false;
    return u32(12) + u32(16) + END_RECORD === total;
  }

  /** What to tell the person when the file did not arrive whole. */
  function failureText(kind, received, files, expected) {
    const got = received > 0 ? progressText(received, files, expected) + ' received' : 'nothing received';
    const what = {
      stalled: 'The download stopped: nothing arrived for ' + Math.round(STALL_MS / 1000) + ' seconds (' + got + ').',
      interrupted: 'The download was interrupted (' + got + ').',
      incomplete: 'The file arrived incomplete (' + got + ').',
    }[kind] || 'The download failed (' + got + ').';
    return what + ' Nothing was saved. The connection may be slow or unstable: try again.';
  }

  function failure(kind, at, cause) {
    const err = new Error(failureText(kind, at.received, at.files, at.expected));
    err.kind = kind;
    err.received = at.received;
    err.files = at.files;
    err.expected = at.expected;
    if (cause) err.cause = cause;
    return err;
  }

  /** The page's own fetch, clock and Blob, or the ones a test gives. */
  function environment(given) {
    return {
      fetch: (...a) => globalThis.fetch(...a),
      AbortController: globalThis.AbortController,
      Blob: globalThis.Blob,
      setInterval: (...a) => globalThis.setInterval(...a),
      clearInterval: (...a) => globalThis.clearInterval(...a),
      now: () => Date.now(),
      ...given,
    };
  }

  /**
   * Reads an answer's body to its end and gives it as one Blob; `seen(part)`
   * is told of each part. Parts are folded into a Blob every few megabytes,
   * so that the page does not hold the whole file twice.
   */
  async function receive(response, env, seen) {
    const reader = response.body.getReader();
    const folded = [];
    let parts = [];
    let loose = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value?.byteLength) continue;
      parts.push(value);
      loose += value.byteLength;
      if (loose >= FOLD_BYTES) { folded.push(new env.Blob(parts)); parts = []; loose = 0; }
      seen(value);
    }
    if (parts.length) folded.push(new env.Blob(parts));
    return new env.Blob(folded, { type: 'application/zip' });
  }

  /** Whether what was received is a whole archive: its last bytes say so. */
  async function isWholeArchive(blob) {
    if (blob.size < END_RECORD) return false;
    const tail = new Uint8Array(await blob.slice(blob.size - END_RECORD).arrayBuffer());
    return zipIsWhole(tail, blob.size);
  }

  /**
   * Asks `url` and receives the archive.
   *   { response }        an answer that is not the file (401, 404, 429, …):
   *                       the caller reads it;
   *   { response, blob }  the whole archive.
   * Rejects with an Error whose `kind` is 'stalled', 'interrupted' or
   * 'incomplete' and whose message is for the person.
   *
   *   onProgress(received, files, expected, started)
   *                                            at each change: the bytes
   *                                            received, the files begun, the
   *                                            files to come at most (0: not
   *                                            known); `started` false until
   *                                            the answer begins
   *   stallMs                                  the wait, STALL_MS by default
   *   env: { fetch, AbortController, Blob, setInterval, clearInterval, now }
   *        the page's own by default; a test gives its own clock.
   */
  async function fetchArchive(url, options) {
    const opts = options || {};
    const env = environment(opts.env);
    const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : () => {};
    const stallMs = opts.stallMs > 0 ? opts.stallMs : STALL_MS;

    // One watch for the whole download: it gives up when nothing has come
    // since `lastAt`, counted from the request, then from the answer, then
    // from each part.
    const controller = new env.AbortController();
    const at = { received: 0, files: 0, expected: 0 };
    const filesIn = entryCounter();
    let stalled = false;
    let lastAt = env.now();
    const watch = env.setInterval(() => {
      if (env.now() - lastAt < stallMs) return;
      stalled = true;
      controller.abort();
    }, Math.min(WATCH_MS, stallMs));

    try {
      onProgress(0, 0, 0, false);
      const response = await env.fetch(url, { signal: controller.signal });
      if (!response.ok) return { response };
      at.expected = expectedFiles(response.headers);
      lastAt = env.now();
      onProgress(0, 0, at.expected, true);
      const blob = await receive(response, env, (part) => {
        lastAt = env.now();
        at.received += part.byteLength;
        at.files = filesIn(part);
        onProgress(at.received, at.files, at.expected, true);
      });
      if (!(await isWholeArchive(blob))) throw failure('incomplete', at);
      return { response, blob };
    } catch (err) {
      if (err?.kind) throw err;
      throw failure(stalled ? 'stalled' : 'interrupted', at, err);
    } finally {
      env.clearInterval(watch);
    }
  }

  const api = Object.freeze({
    ENTRIES_HEADER,
    STALL_MS,
    megabytes,
    byteCount,
    expectedFiles,
    entryCounter,
    progressText,
    progressLabel,
    zipIsWhole,
    failureText,
    fetchArchive,
  });
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.OscarBatchDownload = api;
}(globalThis));
