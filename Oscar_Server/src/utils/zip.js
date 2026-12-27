// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * zip.js — a minimal, dependency-free ZIP writer.
 *
 * In keeping with this codebase's hand-rolled-over-dependency convention
 * (cf. utils/at-rest.js for the AES envelope, the cookie parser in auth.js),
 * we don't pull in `archiver` just to bundle a handful of text artifacts —
 * HTML reports + JSON results for one run-batch. An entry is its bytes as
 * they are (STORE) or compressed (DEFLATE, #1596), preceded by a local
 * header, followed by a central directory and an end-of-central-directory
 * record. No ZIP64: 65,535 entries and 4 GB at most.
 *
 *   buildZip([{ name, data }, ...]) -> Buffer   (a complete .zip, stored)
 *   zipWriter() -> { entry(name, data), deflatedEntry(name, data),
 *                    deflatedBytesEntry(name, deflated, { size, crc }), end(), entries }
 *       the same archive written entry by entry: entry() gives the bytes of
 *       one entry to send now, end() the directory that closes the archive.
 *       A batch's reports are sent this way (#221 review, P6): one report in
 *       memory at a time, where the whole archive was held twice.
 *       deflatedEntry() gives the same of an entry compressed off the
 *       caller's thread (zlib's asynchronous call, level 1): a batch's
 *       reports are text, and take about an eighth of their size that way.
 *       deflatedBytesEntry() gives the same of an entry whose bytes are raw
 *       DEFLATE already, with the size and the CRC-32 of what they inflate
 *       to (#1743): a report stored compressed goes in as it is stored,
 *       nothing inflated and nothing compressed again.
 *
 * `name` is the in-archive path (forward slashes), `data` a Buffer or string.
 */

const zlib = require('node:zlib');

// ── CRC-32 (IEEE 802.3) ──────────────────────────────────────────────────────
// zlib's, where this Node has it (22.2 and later): native code, about fifty
// times the table below. The table stays for a Node without it, and a test
// holds the two to the same value.
let _crcTable = null;
function tableCrc32(buf) {
  if (!_crcTable) {
    _crcTable = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      _crcTable[n] = c;
    }
  }
  let crc = -1;
  for (let i = 0; i < buf.length; i++) crc = (crc >>> 8) ^ _crcTable[(crc ^ buf[i]) & 0xFF];
  return (crc ^ -1) >>> 0;
}

const crc32 = typeof zlib.crc32 === 'function' ? (buf) => zlib.crc32(buf) : tableCrc32;

const SIG_LOCAL   = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_END     = 0x06054b50;
const DOS_TIME = 0;        // 00:00:00 — fixed, avoids timezone ambiguity
const DOS_DATE = 0x0021;   // 1980-01-01 (the DOS epoch); day/month must be >= 1

// What an archive without ZIP64 holds: its counts are 16 bits, its sizes and
// offsets 32.
const MAX_ENTRIES = 0xFFFF;
const MAX_BYTES = 0xFFFFFFFF;

const METHOD_STORE = 0;
const METHOD_DEFLATE = 8;
// #1596: level 1 already takes a report to about an eighth of its size, in
// under half the time of the default level.
const DEFLATE_LEVEL = 1;

/**
 * `data` (a Buffer) as raw DEFLATE, compressed off the caller's thread:
 * zlib's asynchronous call does the work in the thread pool. Rejects as zlib
 * does.
 */
function deflated(data) {
  return new Promise((resolve, reject) => {
    zlib.deflateRaw(data, { level: DEFLATE_LEVEL }, (err, out) => (err ? reject(err) : resolve(out)));
  });
}

const bufferOf = (content) => (Buffer.isBuffer(content) ? content : Buffer.from(String(content ?? ''), 'utf8'));

/**
 * An archive written entry by entry. `entry(name, data)` gives the buffers of
 * one entry, to send or keep in that order: its local header, its name, its
 * data (the caller's buffer itself, not a copy). `end()` gives the central
 * directory and the end record, and closes the writer. Of an entry the writer
 * keeps its directory record only (46 bytes and the name).
 *
 * `deflatedEntry(name, data)` resolves to the same three buffers of an entry
 * compressed off the caller's thread; the third is then the compressed data.
 * An entry that compression does not make smaller is stored as it is. One at
 * a time: an entry takes its place in the archive when its compression ends,
 * and its buffers are sent before the next is asked.
 *
 * `deflatedBytesEntry(name, deflated, { size, crc })` gives the three buffers
 * of an entry whose data is raw DEFLATE already; the third is `deflated`
 * itself. `size` and `crc` are those of the bytes it inflates to, as whoever
 * compressed them kept them: they are written as they are given, not checked
 * here (the reader of the archive checks them when it extracts). Throws a
 * TypeError for a size or a CRC that is not a whole number of 32 bits.
 *
 * entry() throws a RangeError, before anything is counted, for an entry the
 * format cannot hold: the 65,536th, a name over 65,535 bytes, one of more
 * than 4 GB, or one that would end past 4 GB. deflatedEntry() rejects with
 * the same. What was written until then is still closed by end().
 * `maxBytes` lowers the size an archive may reach (never raises it).
 */
function zipWriter({ maxBytes = MAX_BYTES } = {}) {
  const room = Math.min(maxBytes, MAX_BYTES);
  const central = [];   // central-directory records
  let offset = 0;       // offset of the next local header
  let count = 0;
  let closed = false;

  // One entry: `body` is what the archive holds of it, `method` how, `size`
  // the length of the entry's own bytes and `crcOf()` their CRC-32, asked
  // once the entry is known to fit.
  function put(name, { body, method, size, crcOf }) {
    if (closed) throw new Error('the archive is closed');
    const nameBuf = Buffer.from(String(name), 'utf8');
    if (count >= MAX_ENTRIES) throw new RangeError(`a ZIP holds ${MAX_ENTRIES} entries at most`);
    if (nameBuf.length > 0xFFFF) throw new RangeError('entry name too long for a ZIP');
    // The directory that follows must start within 4 GB too. An entry's own
    // size is written on 32 bits: a stored one is refused here by what it
    // takes, and deflatedEntry() compresses none that is longer.
    if (offset + 30 + nameBuf.length + body.length > room) throw new RangeError('a ZIP holds 4 GB at most');
    const crc = crcOf();

    const local = Buffer.alloc(30);
    local.writeUInt32LE(SIG_LOCAL, 0);
    local.writeUInt16LE(20, 4);            // version needed to extract (2.0)
    local.writeUInt16LE(0x0800, 6);        // general-purpose flags: bit 11 = UTF-8 names
    local.writeUInt16LE(method, 8);        // compression method: 0 = store, 8 = deflate
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);          // of the entry's own bytes
    local.writeUInt32LE(body.length, 18);  // compressed size (the size itself when stored)
    local.writeUInt32LE(size, 22);         // uncompressed size
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);            // extra-field length

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(SIG_CENTRAL, 0);
    cd.writeUInt16LE(20, 4);               // version made by
    cd.writeUInt16LE(20, 6);               // version needed
    cd.writeUInt16LE(0x0800, 8);           // flags (UTF-8)
    cd.writeUInt16LE(method, 10);
    cd.writeUInt16LE(DOS_TIME, 12);
    cd.writeUInt16LE(DOS_DATE, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(body.length, 20);
    cd.writeUInt32LE(size, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);               // extra-field length
    cd.writeUInt16LE(0, 32);               // file-comment length
    cd.writeUInt16LE(0, 34);               // disk number start
    cd.writeUInt16LE(0, 36);               // internal attributes
    cd.writeUInt32LE(0, 38);               // external attributes
    cd.writeUInt32LE(offset, 42);          // relative offset of local header
    central.push(cd, nameBuf);

    offset += local.length + nameBuf.length + body.length;
    count += 1;
    return [local, nameBuf, body];
  }

  // `data` as it is, or as `packed`, those bytes as raw DEFLATE.
  const putData = (name, data, packed) => put(name, {
    body: packed || data,
    method: packed ? METHOD_DEFLATE : METHOD_STORE,
    size: data.length,
    crcOf: () => crc32(data),
  });

  const entry = (name, content) => putData(name, bufferOf(content), null);

  async function deflatedEntry(name, content) {
    if (closed) throw new Error('the archive is closed');
    const data = bufferOf(content);
    // Over 4 GB: refused by put() as it is, nothing is compressed for it.
    const packed = data.length > MAX_BYTES ? null : await deflated(data);
    return putData(name, data, packed !== null && packed.length < data.length ? packed : null);
  }

  const is32Bits = (n) => Number.isInteger(n) && n >= 0 && n <= MAX_BYTES;

  function deflatedBytesEntry(name, deflatedBytes, { size, crc } = {}) {
    if (!Buffer.isBuffer(deflatedBytes)) throw new TypeError('deflatedBytesEntry expects the DEFLATE bytes as a Buffer');
    if (!is32Bits(size) || !is32Bits(crc)) throw new TypeError('deflatedBytesEntry expects the size and the CRC-32 of the entry');
    return put(name, { body: deflatedBytes, method: METHOD_DEFLATE, size, crcOf: () => crc });
  }

  function end() {
    if (closed) throw new Error('the archive is closed');
    closed = true;
    const centralBuf = Buffer.concat(central);
    const record = Buffer.alloc(22);
    record.writeUInt32LE(SIG_END, 0);
    record.writeUInt16LE(0, 4);                 // this disk number
    record.writeUInt16LE(0, 6);                 // disk with central dir start
    record.writeUInt16LE(count, 8);             // central-dir records on this disk
    record.writeUInt16LE(count, 10);            // total central-dir records
    record.writeUInt32LE(centralBuf.length, 12);
    record.writeUInt32LE(offset, 16);           // where the central directory starts
    record.writeUInt16LE(0, 20);                // .zip comment length
    return Buffer.concat([centralBuf, record]);
  }

  return { entry, deflatedEntry, deflatedBytesEntry, end, get entries() { return count; } };
}

function buildZip(entries) {
  if (!Array.isArray(entries)) throw new TypeError('buildZip expects an array of {name, data}');
  const writer = zipWriter();
  const parts = [];
  for (const e of entries) parts.push(...writer.entry(e.name, e.data));
  parts.push(writer.end());
  return Buffer.concat(parts);
}

// ── Reading one entry (#827) ──────────────────────────────────────────────────
// Enough to read word/document.xml out of a .docx: stored or deflated
// entries, found through the central directory. No ZIP64, no encryption.
// `maxBytes` bounds what one entry may inflate to, so a small file that
// inflates to gigabytes is refused, not read.

class ZipError extends Error {}

const END_MIN = 22;
const COMMENT_MAX = 0xFFFF;

function findEnd(buf) {
  const stop = Math.max(0, buf.length - END_MIN - COMMENT_MAX);
  for (let at = buf.length - END_MIN; at >= stop; at--) {
    if (buf.readUInt32LE(at) === SIG_END) return at;
  }
  throw new ZipError('not a ZIP file');
}

function centralEntries(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < END_MIN) throw new ZipError('not a ZIP file');
  const end = findEnd(buf);
  const count = buf.readUInt16LE(end + 10);
  let at = buf.readUInt32LE(end + 16);
  const entries = [];
  for (let i = 0; i < count; i++) {
    if (at + 46 > buf.length || buf.readUInt32LE(at) !== SIG_CENTRAL) throw new ZipError('damaged central directory');
    const nameLength = buf.readUInt16LE(at + 28);
    const extraLength = buf.readUInt16LE(at + 30);
    const commentLength = buf.readUInt16LE(at + 32);
    entries.push({
      name: buf.toString('utf8', at + 46, at + 46 + nameLength),
      flags: buf.readUInt16LE(at + 8),
      method: buf.readUInt16LE(at + 10),
      compressedSize: buf.readUInt32LE(at + 20),
      size: buf.readUInt32LE(at + 24),
      localOffset: buf.readUInt32LE(at + 42),
    });
    at += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

/** The bytes of the entry `name`, or null when the archive has none. */
function readZipEntry(buf, name, { maxBytes = 10 * 1024 * 1024 } = {}) {
  const entry = centralEntries(buf).find((e) => e.name === name);
  if (!entry) return null;
  if (entry.flags & 1) throw new ZipError('encrypted entry');
  if (entry.size > maxBytes) throw new ZipError('entry too large');
  const at = entry.localOffset;
  if (at + 30 > buf.length || buf.readUInt32LE(at) !== SIG_LOCAL) throw new ZipError('damaged entry');
  const start = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28);
  const data = buf.subarray(start, start + entry.compressedSize);
  if (data.length !== entry.compressedSize) throw new ZipError('damaged entry');
  if (entry.method === METHOD_STORE) return Buffer.from(data);
  if (entry.method !== METHOD_DEFLATE) throw new ZipError('unsupported compression');
  try {
    return zlib.inflateRawSync(data, { maxOutputLength: maxBytes });
  } catch {
    throw new ZipError('entry too large or damaged');
  }
}

module.exports = { buildZip, zipWriter, readZipEntry, centralEntries, ZipError, crc32, tableCrc32, MAX_ENTRIES, DEFLATE_LEVEL };
