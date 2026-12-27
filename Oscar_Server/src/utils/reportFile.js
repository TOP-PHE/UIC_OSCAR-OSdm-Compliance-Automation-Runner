// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * reportFile.js — a run's report file as it is stored: compressed, then
 * encrypted (#1743).
 *
 * A run's HTML report and its JSON results are text, and were 70 % of the
 * stored data. A report file is now compressed when it is stored, then
 * encrypted (an encrypted file does not compress). The files stored before
 * are not converted, and every reader takes both forms, for ever.
 *
 * The two forms, which a file's first six bytes tell apart before anything
 * is decrypted (utils/at-rest.js holds both envelopes):
 *   OSCAR1  the report as it is, encrypted: every file stored before, and a
 *           report that compression does not make smaller;
 *   OSCARZ  the report compressed, encrypted, with the size of the report as
 *           it was in clear in the header.
 *
 * The compressed bytes are one gzip member, as zlib writes it: ten bytes of
 * header, the report as raw DEFLATE at level 1 (what the batch archive
 * writes, utils/zip.js), then the CRC-32 of the report and its size. So the
 * size and the CRC are kept with the compressed bytes, zlib computes them
 * while it compresses and checks them while it inflates, both in its thread
 * pool, and the archive of a batch takes the DEFLATE bytes as they are.
 *
 * Off the server's thread: compressing and inflating are zlib's asynchronous
 * calls. What the thread still does for a report is the cipher, on a tenth
 * of the bytes it had.
 *
 * Reading is bounded by the reader, never by the file: `maxBytes` is the
 * most the report may hold as it was. A compressed file that states or
 * stores more is not read ('ETOOBIG', as a file stored as it is that holds
 * more); the others are inflated with that bound as the most zlib may give.
 * One that inflates past what it states, is cut, or whose size or CRC is
 * not the report's is refused with the code 'EREPORTFILE': for a reader, a
 * file that cannot be read, like one that fails the cipher's check.
 *
 *   storeReportFile(content, dstPath)            the only writer of a report file
 *   readReportFile(srcPath, { maxBytes, timed, onCounted })
 *                                                the report as it was, of either form
 *   readReportForArchive(srcPath, { maxBytes })  the same for the batch archive: a
 *                                                compressed report is not inflated
 *   countedBytesOf(srcPath)                      what the file counts for in a limit
 *                                                or a budget, from its first bytes
 *
 * Only a run's report files are stored this way (worker/runner.js and
 * utils/runResults.js): the data files and every other file of at-rest.js
 * are written as before, and a test says so.
 */

const zlib = require('node:zlib');
const atRest = require('./at-rest');
const { DEFLATE_LEVEL } = require('./zip');

// A gzip member as zlib writes it: no name, no comment, no extra field.
const GZIP_HEAD_LEN = 10;
const GZIP_TAIL_LEN = 8;
const GZIP_START = Buffer.from([0x1f, 0x8b, 0x08, 0x00]);   // gzip, DEFLATE, no optional field

// zlib's asynchronous calls give their output a chunk at a time, each one
// through the server's thread, and join the chunks there at the end. A chunk
// as large as what is expected makes it one piece, with nothing to join:
// measured, the thread's part of inflating 6.4 MB is 7 ms with zlib's
// default chunk (16 KB) and under 1 ms with one chunk.
const MIN_DEFLATE_CHUNK = 16 * 1024;                 // zlib's own
const MAX_DEFLATE_CHUNK = 8 * 1024 * 1024;
// A report takes a fifth to a tenth of its size: a quarter holds it.
const deflateChunk = (size) => Math.min(Math.max(Math.ceil(size / 4), MIN_DEFLATE_CHUNK), MAX_DEFLATE_CHUNK);
// Inflating: one byte more than the report may hold, so that zlib does not
// prepare a second chunk, and never gives more than that byte too many. 64
// is the smallest chunk zlib takes.
const inflateChunk = (most) => Math.max(most + 1, 64);

/** The error of a compressed report that cannot be read; `why` says which check it failed. */
function refusal(why, text) {
  return Object.assign(new Error(`The stored report cannot be read: ${text}.`), { code: 'EREPORTFILE', why });
}

/** `data` (a Buffer) as one gzip member at the archive's level, compressed off the caller's thread. */
function gzipped(data) {
  return new Promise((resolve, reject) => {
    zlib.gzip(data, { level: DEFLATE_LEVEL, chunkSize: deflateChunk(data.length) }, (err, out) => (err ? reject(err) : resolve(out)));
  });
}

/**
 * Stores a report file: compressed then encrypted, or encrypted as it is
 * when compression does not make the stored file smaller (an empty report,
 * a very short one, bytes that do not compress). Atomic like every write of
 * at-rest.js, within the same folders.
 * @param {Buffer|string} content
 * @param {string} dstPath
 * @returns {Promise<{ compressed: boolean, size: number }>} which form was
 *   stored, and the size of the report as it was
 */
async function storeReportFile(content, dstPath) {
  const data = Buffer.isBuffer(content) ? content : Buffer.from(String(content ?? ''), 'utf8');
  const size = data.length;
  if (size > 0 && size <= atRest.MAX_COMPRESSED_FROM) {
    const body = await gzipped(data);
    // Smaller on the disk: the compressed envelope's header is the longer one.
    if (body.length + atRest.COMPRESSED_HEADER_LEN < size + atRest.HEADER_LEN) {
      await atRest.encryptCompressedToFileAsync(body, size, dstPath);
      return { compressed: true, size };
    }
  }
  await atRest.encryptToFileAsync(data, dstPath);
  return { compressed: false, size };
}

/**
 * The parts of a compressed body: the report as raw DEFLATE, and the CRC-32
 * its trailer keeps. Refused when it is not one gzip member as zlib writes
 * it, or when its trailer does not state the size the file's header states.
 */
function partsOf(body, size) {
  if (body.length < GZIP_HEAD_LEN + GZIP_TAIL_LEN || !body.subarray(0, GZIP_START.length).equals(GZIP_START)) {
    throw refusal('form', 'its compressed bytes are not laid out as they are stored');
  }
  // No report is stored compressed that holds nothing.
  if (size < 1 || body.readUInt32LE(body.length - 4) !== size) throw refusal('size', 'it does not hold the size it states');
  return {
    deflated: body.subarray(GZIP_HEAD_LEN, body.length - GZIP_TAIL_LEN),
    crc: body.readUInt32LE(body.length - GZIP_TAIL_LEN),
  };
}

// Why zlib refused, by its code: past the most it may give, cut before its
// end, or bytes that are not the report's (its CRC, its length, its DEFLATE).
function whyOf(err) {
  if (err?.code === 'ERR_BUFFER_TOO_LARGE') return 'too_long';
  if (err?.code === 'Z_BUF_ERROR') return 'cut';
  return 'check';
}
const REFUSED = {
  too_long: 'it inflates past the size it states',
  cut: 'its compressed bytes end before the report does',
  check: 'its compressed bytes are not those of the report',
};

/**
 * The report a compressed body holds, inflated off the caller's thread, to
 * `most` bytes at most. zlib checks the CRC-32 and the length the trailer
 * keeps, and the trailer was held to the size the file's header states;
 * whatever zlib gives, a report of another length is refused here.
 */
async function inflated(body, size, most) {
  partsOf(body, size);
  return new Promise((resolve, reject) => {
    zlib.gunzip(body, { maxOutputLength: most, chunkSize: inflateChunk(most) }, (err, out) => {
      if (err) {
        const why = whyOf(err);
        reject(refusal(why, REFUSED[why]));
      } else if (out.length !== size) {
        reject(refusal('size', 'it does not hold the size it states'));
      } else {
        resolve(out);
      }
    });
  });
}

/**
 * A report file as it was, of either form, read off the caller's thread and a
 * part at a time (at-rest.js). The file's bytes are given only once the
 * cipher's check has passed and, for a compressed one, once zlib's has.
 * @param {string} srcPath a path the caller has checked
 * @param {object} options
 * @param {number} options.maxBytes the most the report holds as it was: past
 *   it the file is not read, and the error's code is 'ETOOBIG'
 * @param {(fn: Function) => any} [options.timed] runs each call of the cipher
 * @param {(bytes: number) => any} [options.onCounted] awaited with what the
 *   file counts for (countedBytesOf()) once its first bytes are read and
 *   before the rest is: a reader that takes room for the file takes it
 *   there, and the file is opened once
 * @returns {Promise<Buffer>}
 */
async function readReportFile(srcPath, { maxBytes, timed, onCounted } = {}) {
  const onForm = onCounted ? (form) => onCounted(countedOf(form)) : undefined;
  const stored = await atRest.decryptEitherFromFileInParts(srcPath, { maxBytes, timed, onForm });
  if (!stored.compressed) return stored.bytes;
  // What it states is within the reader's bound (at-rest.js refused it
  // otherwise) and is now the cipher's word: zlib gives no more than that.
  return inflated(stored.bytes, stored.size, Math.min(stored.size, maxBytes));
}

/**
 * A report file for the archive of a batch: `{ data }`, the report as it
 * was, for a file stored as it is; `{ deflated, size, crc }` for a compressed
 * one, which is not inflated: its DEFLATE bytes go in the archive as they
 * are, with the size and the CRC-32 kept beside them.
 * @param {string} srcPath a path the caller has checked
 * @param {object} options as readReportFile()
 */
async function readReportForArchive(srcPath, { maxBytes, timed } = {}) {
  const stored = await atRest.decryptEitherFromFileInParts(srcPath, { maxBytes, timed });
  if (!stored.compressed) return { data: stored.bytes };
  return { ...partsOf(stored.bytes, stored.size), size: stored.size };
}

// What a file counts for, from what its first bytes say (at-rest.js).
const countedOf = (form) => (form.compressed ? form.size + atRest.HEADER_LEN : form.stored);

/**
 * What a stored report file counts for in a limit or a budget: the length it
 * has on the disk when it is stored as it is. For a file stored as it is,
 * and for a plain file of long ago, that is its own length, which is what
 * was counted when every file was stored so; for a compressed one, the size
 * its header states and the header of a file stored as it is. So a report
 * counts the same whichever form it is stored in. Read from the file's
 * first bytes: nothing is decrypted, and the readers above check the size
 * they give.
 * @param {string} srcPath
 * @returns {Promise<number>}
 */
async function countedBytesOf(srcPath) {
  return countedOf(await atRest.storedFormOf(srcPath));
}

module.exports = { storeReportFile, readReportFile, readReportForArchive, countedBytesOf };
