// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

// ── A batch's reports archive, received by the page (#405; #221 review, P6) ──
// The Dashboard asks GET /v1/runs/batch/:id/reports.zip and saves the file
// itself. The file comes as it is made, without a Content-Length, and can be
// hundreds of megabytes on a slow or mobile link. So the page:
//   - says how much has arrived, of about how much (the server's
//     X-Archive-Size-Estimate, for the label only: nothing is decided on it);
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

  const SIZE_HEADER = 'X-Archive-Size-Estimate';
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

  /** About how many bytes the file will be: the server's estimate, else a Content-Length, else 0. */
  function expectedBytes(headers) {
    const of = (name) => byteCount(headers && typeof headers.get === 'function' ? headers.get(name) : '');
    return of(SIZE_HEADER) || of('Content-Length');
  }

  /** How far the download is: "12 / 98 MB", or "12 MB" when the size is not known or is passed. */
  function progressText(received, expected) {
    if (expected > 0 && received <= expected) return megabytes(received) + ' / ' + megabytes(expected) + ' MB';
    return megabytes(received) + ' MB';
  }

  /** What the button says while the file is on its way. */
  function progressLabel(received, expected, started) {
    return started ? '⏳ ' + progressText(received, expected) : '⏳ Preparing…';
  }

  /**
   * Whether `tail`, the last 22 bytes of a file of `total` bytes, is the end
   * of a ZIP archive that is all there: the end record, without a comment,
   * whose directory ends where the record starts.
   */
  function zipIsWhole(tail, total) {
    if (!tail || tail.length !== END_RECORD || !(total >= END_RECORD)) return false;
    const u32 = (at) => (tail[at] | (tail[at + 1] << 8) | (tail[at + 2] << 16) | (tail[at + 3] << 24)) >>> 0;
    if (u32(0) !== 0x06054b50) return false;
    if (tail[20] !== 0 || tail[21] !== 0) return false;
    return u32(12) + u32(16) + END_RECORD === total;
  }

  /** What to tell the person when the file did not arrive whole. */
  function failureText(kind, received, expected) {
    const got = received > 0 ? progressText(received, expected) + ' received' : 'nothing received';
    const what = {
      stalled: 'The download stopped: nothing arrived for ' + Math.round(STALL_MS / 1000) + ' seconds (' + got + ').',
      interrupted: 'The download was interrupted (' + got + ').',
      incomplete: 'The file arrived incomplete (' + got + ').',
    }[kind] || 'The download failed (' + got + ').';
    return what + ' Nothing was saved. The connection may be slow or unstable: try again.';
  }

  function failure(kind, received, expected, cause) {
    const err = new Error(failureText(kind, received, expected));
    err.kind = kind;
    err.received = received;
    err.expected = expected;
    if (cause) err.cause = cause;
    return err;
  }

  /** The page's own fetch, clock and Blob, or the ones a test gives. */
  function environment(given) {
    return Object.assign({
      fetch: (...a) => globalThis.fetch(...a),
      AbortController: globalThis.AbortController,
      Blob: globalThis.Blob,
      setInterval: (...a) => globalThis.setInterval(...a),
      clearInterval: (...a) => globalThis.clearInterval(...a),
      now: () => Date.now(),
    }, given);
  }

  /**
   * Reads an answer's body to its end and gives it as one Blob; `seen(bytes)`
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
      seen(value.byteLength);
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
   *   onProgress(received, expected, started)  at each change, `started`
   *                                            false until the answer begins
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
    let received = 0;
    let expected = 0;
    let stalled = false;
    let lastAt = env.now();
    const watch = env.setInterval(() => {
      if (env.now() - lastAt < stallMs) return;
      stalled = true;
      controller.abort();
    }, Math.min(WATCH_MS, stallMs));

    try {
      onProgress(0, 0, false);
      const response = await env.fetch(url, { signal: controller.signal });
      if (!response.ok) return { response };
      expected = expectedBytes(response.headers);
      lastAt = env.now();
      onProgress(0, expected, true);
      const blob = await receive(response, env, (bytes) => {
        lastAt = env.now();
        received += bytes;
        onProgress(received, expected, true);
      });
      if (!(await isWholeArchive(blob))) throw failure('incomplete', received, expected);
      return { response, blob };
    } catch (err) {
      if (err?.kind) throw err;
      throw failure(stalled ? 'stalled' : 'interrupted', received, expected, err);
    } finally {
      env.clearInterval(watch);
    }
  }

  const api = Object.freeze({
    SIZE_HEADER,
    STALL_MS,
    megabytes,
    byteCount,
    expectedBytes,
    progressText,
    progressLabel,
    zipIsWhole,
    failureText,
    fetchArchive,
  });
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.OscarBatchDownload = api;
}(globalThis));
