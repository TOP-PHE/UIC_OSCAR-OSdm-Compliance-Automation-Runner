// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * at-rest.js — application-level at-rest encryption for files and large
 * blobs. Used by Phase 2 of issue #60 to make sensitive content on disk
 * (artifact HTML/JSON, company datafiles) unreadable to anyone with raw
 * filesystem access — even an SSH-equipped sysadmin running `cat` on the
 * file. Plaintext is recoverable only inside the OSCAR process, which holds
 * the ENCRYPTION_KEY in memory.
 *
 * Format (single-shot AES-256-GCM, file-as-a-whole):
 *
 *   ┌────────┬─────┬─────┬───────────────────────┐
 *   │ MAGIC  │ IV  │ TAG │   ciphertext...       │
 *   │ 6 byte │ 12  │ 16  │   variable            │
 *   └────────┴─────┴─────┴───────────────────────┘
 *      "OSCAR1"             AES-256-GCM output
 *
 * The 6-byte MAGIC ("OSCAR1") doubles as a version + a backward-compat
 * marker: if a file's first 6 bytes are not "OSCAR1", decryptBuffer()
 * treats the input as a legacy plaintext file and returns it unchanged.
 * This lets the v1.11 release land WITHOUT a forced migration of existing
 * artifacts — old reports remain readable; only new writes are encrypted.
 * A v19 migration optionally re-encrypts in place.
 *
 * A second envelope, for a report file stored compressed (#1743):
 *
 *   ┌────────┬─────┬─────┬──────┬────────────────────┐
 *   │ MAGIC  │ IV  │ TAG │ SIZE │   ciphertext...    │
 *   │ 6 byte │ 12  │ 16  │  4   │   variable         │
 *   └────────┴─────┴─────┴──────┴────────────────────┘
 *      "OSCARZ"            what the compressed bytes inflate to (32 bits,
 *                          little-endian), in clear and authenticated
 *
 * The marker says which form a file holds before anything is decrypted. The
 * size is what the stored file's length said until now (an encrypted file is
 * as long as its content), so it says nothing new; it is bound to the
 * ciphertext with the marker (the cipher's additional authenticated data),
 * so a file whose marker or size was changed fails the cipher's check like
 * one whose content was. What the ciphertext holds and how it is inflated
 * and checked is utils/reportFile.js's, the only writer and the only reader
 * of this envelope: the writers of this module, which the data files use,
 * write the first envelope only, and its readers refuse the second (code
 * 'ECOMPRESSED'). They never give its bytes back as a plain file of long ago.
 *
 * Implementation note — why one-shot, not streaming:
 *   AES-GCM authenticates the whole ciphertext via a tag emitted at the
 *   end of encryption. To verify a streamed read, the receiver must
 *   buffer the entire payload before trusting any byte. OSCAR's
 *   artifacts are bounded (HTML reports < 1 MB, datafiles < 5 MB) so
 *   buffering the whole file is safe and the code stays simple.
 */

const crypto = require('node:crypto');
const fs     = require('node:fs');

const ALGO   = 'aes-256-gcm';
const MAGIC  = Buffer.from('OSCAR1', 'utf8');   // 6 bytes — file format marker
const IV_LEN = 12;
const TAG_LEN = 16;
const HEADER_LEN = MAGIC.length + IV_LEN + TAG_LEN;   // = 34
// The second envelope (#1743): a report file stored compressed. Same length
// of marker, IV and tag at the same places, then the size in clear.
const COMPRESSED_MAGIC = Buffer.from('OSCARZ', 'utf8');
const SIZE_LEN = 4;
const COMPRESSED_HEADER_LEN = HEADER_LEN + SIZE_LEN;   // = 38
const MAX_COMPRESSED_FROM = 0xFFFFFFFF;                // what 32 bits state
const NO_CLEAR = Buffer.alloc(0);

/**
 * Resolve the AES key from ENCRYPTION_KEY env var (64-char hex = 32 bytes).
 * Throws if missing or wrong length — fails fast at boot rather than at
 * first encrypt/decrypt call.
 */
function _key() {
  const hex = process.env.ENCRYPTION_KEY || '';
  if (hex.length !== 64) {
    throw new Error('ENCRYPTION_KEY must be exactly 64 hex characters (32 bytes). Generate with: node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"');
  }
  return Buffer.from(hex, 'hex');
}

/**
 * True if the buffer carries one of OSCAR's two at-rest envelopes: the first
 * (magic + IV + tag) or the second, of a report file stored compressed.
 * Used to distinguish legacy plaintext files from encrypted ones during
 * the transition window AND after, since the v19 migration is optional: a
 * file of either envelope is encrypted already, and is not encrypted again.
 */
function isEncryptedBuffer(buf) {
  return holdsFirstEnvelope(buf) || isCompressedBuffer(buf);
}

function holdsFirstEnvelope(buf) {
  return Buffer.isBuffer(buf)
      && buf.length >= HEADER_LEN
      && buf.subarray(0, MAGIC.length).equals(MAGIC);
}

/**
 * True if the buffer starts with the marker of the second envelope, a report
 * file stored compressed (#1743). Whatever its length: one cut inside its
 * header is a compressed file that cannot be read, never a plain file.
 */
function isCompressedBuffer(buf) {
  return Buffer.isBuffer(buf)
      && buf.length >= COMPRESSED_MAGIC.length
      && buf.subarray(0, COMPRESSED_MAGIC.length).equals(COMPRESSED_MAGIC);
}

// The error of a reader of this module given a file of the second envelope.
function _compressedNotRead() {
  return Object.assign(
    new Error('The file holds a compressed report: it is read through utils/reportFile.js.'),
    { code: 'ECOMPRESSED' });
}

// One envelope around `buf`: `clear` is what the second one says in clear
// after the tag, bound to the ciphertext with the marker.
function _sealed(buf, magic = MAGIC, clear = NO_CLEAR) {
  const iv = crypto.randomBytes(IV_LEN);
  const cipher = crypto.createCipheriv(ALGO, _key(), iv);
  if (clear.length > 0) cipher.setAAD(Buffer.concat([magic, clear]));
  const ciphertext = Buffer.concat([cipher.update(buf), cipher.final()]);
  return Buffer.concat([magic, iv, cipher.getAuthTag(), clear, ciphertext]);
}

/**
 * Encrypt a Buffer (or anything Buffer.from() accepts). Returns a Buffer
 * with the OSCAR1 envelope prepended.
 */
function encryptBuffer(plaintext) {
  if (plaintext == null) return null;
  return _sealed(Buffer.isBuffer(plaintext) ? plaintext : Buffer.from(plaintext));
}

/**
 * Decrypt a Buffer that was produced by encryptBuffer(). If the buffer has
 * no OSCAR1 magic header, returns it unchanged — this is the "legacy
 * plaintext" path that lets us deploy v1.11 without forcing every artifact
 * to be re-encrypted up front. A v19 migration handles the backfill.
 *
 * Throws on tampering: AES-GCM auth-tag failure surfaces as an exception,
 * never silently. Callers should treat that as a security alert.
 *
 * Throws too (code 'ECOMPRESSED') for a report file stored compressed: its
 * bytes are not what it holds, and its reader is utils/reportFile.js.
 */
function decryptBuffer(buf) {
  if (buf == null) return null;
  if (!Buffer.isBuffer(buf)) buf = Buffer.from(buf);
  if (isCompressedBuffer(buf)) throw _compressedNotRead();
  if (!holdsFirstEnvelope(buf)) return buf;      // legacy plaintext fall-through
  const iv         = buf.subarray(MAGIC.length, MAGIC.length + IV_LEN);
  const tag        = buf.subarray(MAGIC.length + IV_LEN, MAGIC.length + IV_LEN + TAG_LEN);
  const ciphertext = buf.subarray(HEADER_LEN);
  const key = _key();
  const decipher = crypto.createDecipheriv(ALGO, key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

/**
 * Generate an unguessable temp-file suffix. CodeQL js/insecure-temporary-file
 * objects to predictable patterns like pid+Date.now() because a co-located
 * attacker could pre-create the file as a symlink to /etc/shadow and wait
 * for our writer to overwrite it. crypto.randomBytes makes that race
 * impossible — 16 random bytes = 2^128 possible suffixes.
 */
function _tmpSuffix() {
  return '.tmp.' + crypto.randomBytes(16).toString('hex');
}

/**
 * Path-allowlist guard. Helper-driven writes are constrained to OSCAR's
 * own managed data directories — never anywhere else on disk. Closes
 * CodeQL js/path-injection on the writeFile call sites by making the
 * safety property locally evident: the helper itself rejects any path
 * outside the allowlist before it ever opens a file descriptor.
 *
 * Allowed prefixes (computed once at module load):
 *   <repo>/data/artifacts/
 *   <repo>/data/datafiles/
 *
 * No env-var extension here on purpose: any user-controllable input that
 * widens this list (e.g. via process.env) becomes a CodeQL taint source.
 * Tests use a sub-path under data/artifacts (already in the allowlist)
 * with a random per-suite component, so they don't need an extension.
 */
const path = require('node:path');
const _DATA_ROOT = path.resolve(__dirname, '../../data');
const _ALLOWED_WRITE_DIRS = [
  path.join(_DATA_ROOT, 'artifacts'),
  path.join(_DATA_ROOT, 'datafiles'),
];

function _assertWritablePath(dstPath) {
  const resolved = path.resolve(dstPath);
  for (const dir of _ALLOWED_WRITE_DIRS) {
    if (resolved === dir) continue;                     // can't write the dir itself
    if (resolved.startsWith(dir + path.sep)) return resolved;
  }
  throw new Error(`at-rest: refusing to write outside allowed dirs: ${dstPath}`);
}

/**
 * Retry on a file Windows is briefly holding.
 *
 * On Windows, OneDrive, Defender and the search indexer open freshly written
 * files for a moment. A rename over such a file — or an unlink of it — fails
 * with EPERM, EBUSY or EACCES until they let go. Measured 2026-09-11 on a
 * checkout inside OneDrive: 14 of 400 back-to-back rewrites of one datafile hit
 * EPERM. The write failed outright, and its `<dst>.tmp.<hex>` file was left
 * behind. graceful-fs handles the same problem on win32 with a backoff retry.
 *
 * The retry applies on every platform, not just win32. On Linux these codes
 * mean a real permission or mount problem that retrying will not fix, so the
 * only cost is failing about a second later — and keeping one code path means
 * Linux CI exercises it too. The schedule is 10 attempts, waiting 940 ms in
 * total, most of it in the last few waits.
 */
const RENAME_RETRY_CODES     = new Set(['EPERM', 'EBUSY', 'EACCES']);
const RENAME_RETRY_DELAYS_MS = Object.freeze([10, 20, 30, 50, 80, 100, 150, 200, 300]);

// Blocks the thread without spinning, so the sync writer stays synchronous.
const _SLEEP_CELL = new Int32Array(new SharedArrayBuffer(4));
function _sleepSync(ms) { Atomics.wait(_SLEEP_CELL, 0, 0, ms); }

function _retryOnLockSync(op) {
  for (let attempt = 0; ; attempt++) {
    try {
      return op();
    } catch (err) {
      if (!RENAME_RETRY_CODES.has(err.code) || attempt >= RENAME_RETRY_DELAYS_MS.length) throw err;
      _sleepSync(RENAME_RETRY_DELAYS_MS[attempt]);
    }
  }
}

async function _retryOnLock(op) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await op();
    } catch (err) {
      if (!RENAME_RETRY_CODES.has(err.code) || attempt >= RENAME_RETRY_DELAYS_MS.length) throw err;
      await new Promise(resolve => setTimeout(resolve, RENAME_RETRY_DELAYS_MS[attempt]));
    }
  }
}

// Best effort, and retried too: the file that blocked the rename may be the
// temp file itself. Never throws — the caller rethrows the original error.
function _discardTempSync(tmp) {
  try { _retryOnLockSync(() => fs.unlinkSync(tmp)); } catch (_) { /* nothing more we can do */ }
}
async function _discardTemp(tmp) {
  try { await _retryOnLock(() => fs.promises.unlink(tmp)); } catch (_) { /* nothing more we can do */ }
}

/**
 * Convenience: encrypt a Buffer/string and write it to a file. Atomic via
 * temp+rename so a crash mid-write leaves the previous version intact
 * (matters for the datafile path which is read by Bruno during runs).
 * The rename is retried while Windows holds the file (see _retryOnLock), and
 * on failure the temp file is removed, so a failed write leaves nothing behind.
 *
 * dstPath must be an absolute path under one of OSCAR's writable
 * directories (data/artifacts, data/datafiles). Caller is responsible
 * for that — we don't re-validate here because the helper is called
 * from many sites with their own scoping logic; adding a global allow-
 * list would be brittle.
 */
function encryptToFile(plaintext, dstPath) {
  const safe = _assertWritablePath(dstPath);
  const enc = encryptBuffer(plaintext);
  const tmp = safe + _tmpSuffix();
  try {
    fs.writeFileSync(tmp, enc, { mode: 0o640 });
    _retryOnLockSync(() => fs.renameSync(tmp, safe));
  } catch (err) {
    _discardTempSync(tmp);
    throw err;
  }
}

/**
 * Convenience: read a file written by encryptToFile() (or a legacy
 * plaintext file pre-v1.11) and return the decrypted Buffer.
 */
function decryptFromFile(srcPath) {
  const buf = fs.readFileSync(srcPath);
  return decryptBuffer(buf);
}

/**
 * Async variant of encryptToFile. Same atomic temp+rename guarantee, same
 * retry and cleanup. Preferred from inside async code paths (runner.js does
 * parallel writes for multi-scenario runs — sync I/O would serialize them on
 * the event loop).
 */
async function encryptToFileAsync(plaintext, dstPath) {
  const safe = _assertWritablePath(dstPath);
  const tmp = safe + _tmpSuffix();
  try {
    if (Buffer.isBuffer(plaintext) && plaintext.length > PART_BYTES) await _writeEncryptedInParts(plaintext, tmp);
    else await fs.promises.writeFile(tmp, encryptBuffer(plaintext), { mode: 0o640 });
    await _retryOnLock(() => fs.promises.rename(tmp, safe));
  } catch (err) {
    await _discardTemp(tmp);
    throw err;
  }
}

/** Async variant of decryptFromFile. */
async function decryptFromFileAsync(srcPath) {
  const buf = await fs.promises.readFile(srcPath);
  return decryptBuffer(buf);
}

// ── A large file, a part at a time (#221) ───────────────────────────────────
// A file of a run holds up to 100 MB. Encrypted or decrypted by one call of
// the cipher, it held the server's one thread for its whole length (about a
// quarter of a second at that size) and was in memory two or three times.
// Above PART_BYTES a file is written, and with decryptFromFileInParts() read,
// a part at a time: one call of the cipher a part, and the wait for the disk
// between two parts leaves the thread to the other requests.
const PART_BYTES = 1024 * 1024;

// Every byte of `piece`, at `position` of the file or where the last write ended.
async function _writeAll(file, piece, position = null) {
  let done = 0;
  while (done < piece.length) {
    const { bytesWritten } = await file.write(piece, done, piece.length - done, position === null ? null : position + done);
    done += bytesWritten;
  }
}

// The envelope of encryptBuffer(), written a part at a time. The tag is known
// once the last part is encrypted: its place in the header is written last,
// and the file takes its name only after that (the caller's rename). The
// second envelope is written the same way, as _sealed() makes it.
async function _writeEncryptedInParts(buf, tmp, magic = MAGIC, clear = NO_CLEAR) {
  const iv = crypto.randomBytes(IV_LEN);
  const cipher = crypto.createCipheriv(ALGO, _key(), iv);
  if (clear.length > 0) cipher.setAAD(Buffer.concat([magic, clear]));
  const file = await fs.promises.open(tmp, 'w', 0o640);
  try {
    await _writeAll(file, Buffer.concat([magic, iv, Buffer.alloc(TAG_LEN), clear]));
    for (let at = 0; at < buf.length; at += PART_BYTES) {
      await _writeAll(file, cipher.update(buf.subarray(at, at + PART_BYTES)));
    }
    await _writeAll(file, cipher.final());
    await _writeAll(file, cipher.getAuthTag(), magic.length + IV_LEN);
  } finally {
    await file.close();
  }
}

function _cutShort() {
  return Object.assign(new Error('The file ended before its length: it changed while it was read.'), { code: 'ECUT' });
}

function _tooBig(size, maxBytes) {
  return Object.assign(new Error(`The file holds ${size} bytes, more than the ${maxBytes} that are read.`), { code: 'ETOOBIG' });
}

// The first bytes of an open file: as many as the longer header, or the file.
async function _headOf(file, size) {
  const head = Buffer.alloc(Math.min(size, COMPRESSED_HEADER_LEN));
  if ((await file.read(head, 0, head.length, 0)).bytesRead < head.length) throw _cutShort();
  return head;
}

// What an envelope holds from `at` to the end of the file, decrypted a part
// at a time. `head` is the file's first bytes (marker, IV and tag are at the
// same places in both envelopes); `aad` is what the second one binds to its
// ciphertext. The bytes are given only once the cipher's check has passed.
async function _decryptInParts(file, size, head, { at, aad = null, timed }) {
  const decipher = crypto.createDecipheriv(ALGO, _key(), head.subarray(MAGIC.length, MAGIC.length + IV_LEN));
  decipher.setAuthTag(head.subarray(MAGIC.length + IV_LEN, HEADER_LEN));
  if (aad) decipher.setAAD(aad);
  const out = Buffer.allocUnsafe(size - at);
  const part = Buffer.allocUnsafe(Math.min(PART_BYTES, out.length));
  let filled = 0;
  while (filled < out.length) {
    const { bytesRead } = await file.read(part, 0, Math.min(part.length, out.length - filled), at + filled);
    if (bytesRead === 0) throw _cutShort();
    const to = filled;
    filled += timed(() => decipher.update(part.subarray(0, bytesRead)).copy(out, to));
  }
  timed(() => decipher.final());   // throws when the file is not the one that was written
  return out;
}

/**
 * decryptFromFileAsync() for a file that may be large: read and decrypted a
 * part at a time. Its bytes are given only once the whole file has passed
 * the cipher's check, so a file changed on disk gives an error, never bytes.
 * A legacy plain file is read as it is. A report file stored compressed is
 * not read here (code 'ECOMPRESSED'): utils/reportFile.js reads one.
 * @param {string} srcPath
 * @param {object} [options]
 * @param {number} [options.maxBytes] a file that holds more is not read: the
 *   error's code is 'ETOOBIG'
 * @param {(fn: Function) => any} [options.timed] runs each call of the cipher
 * @returns {Promise<Buffer>}
 */
async function decryptFromFileInParts(srcPath, { maxBytes = Infinity, timed = (fn) => fn() } = {}) {
  const file = await fs.promises.open(srcPath, 'r');
  try {
    const { size } = await file.stat();
    if (size > maxBytes) throw _tooBig(size, maxBytes);
    const head = await _headOf(file, size);
    if (isCompressedBuffer(head)) throw _compressedNotRead();
    if (!holdsFirstEnvelope(head)) return await _readPlainInParts(file, head, size);
    return await _decryptInParts(file, size, head, { at: HEADER_LEN, timed });
  } finally {
    await file.close();
  }
}

// ── The second envelope: a report file stored compressed (#1743) ─────────────
// For utils/reportFile.js alone, which compresses, inflates and checks: here
// the compressed bytes are a body like any other, and `size` a number kept
// in clear beside them.

function _sizeField(size) {
  const field = Buffer.alloc(SIZE_LEN);
  field.writeUInt32LE(size, 0);
  return field;
}

// A compressed report is small, so what storing it takes of the server's
// thread is the calls themselves, not its bytes. Its write and its rename go
// through fs's callbacks, which take less of the thread than fs.promises:
// measured from a cold start, about 0.05 ms a file, and with it a small
// report stored compressed takes the thread no longer than one stored as it
// is (the figures are in database-and-performance.md).
const _writeFileOnce = (file, data, options) => new Promise((resolve, reject) => {
  fs.writeFile(file, data, options, (err) => (err ? reject(err) : resolve()));
});
const _renameOnce = (from, to) => new Promise((resolve, reject) => {
  fs.rename(from, to, (err) => (err ? reject(err) : resolve()));
});

/**
 * Writes `body`, the compressed bytes of a file of `size` bytes, under the
 * second envelope. The same atomic write as encryptToFileAsync(), within the
 * same folders, a part at a time above PART_BYTES.
 * @param {Buffer} body
 * @param {number} size what `body` inflates to, 1 to 4 GB less one byte
 * @param {string} dstPath
 */
async function encryptCompressedToFileAsync(body, size, dstPath) {
  if (!Buffer.isBuffer(body)) throw new TypeError('at-rest: the compressed bytes are a Buffer');
  if (!Number.isInteger(size) || size < 1 || size > MAX_COMPRESSED_FROM) {
    throw new RangeError('at-rest: the size a compressed file states is 1 to 4294967295');
  }
  const safe = _assertWritablePath(dstPath);
  const tmp = safe + _tmpSuffix();
  const clear = _sizeField(size);
  try {
    if (body.length > PART_BYTES) await _writeEncryptedInParts(body, tmp, COMPRESSED_MAGIC, clear);
    else await _writeFileOnce(tmp, _sealed(body, COMPRESSED_MAGIC, clear), { mode: 0o640 });
    await _retryOnLock(() => _renameOnce(tmp, safe));
  } catch (err) {
    await _discardTemp(tmp);
    throw err;
  }
}

// What a stored file says of itself in its first bytes: its length on the
// disk, whether it is a compressed report and, for one, the size it states
// (else null). A compressed file cut inside its header cannot be read.
function _formOf(head, stored) {
  if (!isCompressedBuffer(head)) return { stored, compressed: false, size: null };
  if (head.length < COMPRESSED_HEADER_LEN) throw _cutShort();
  return { stored, compressed: true, size: head.readUInt32LE(HEADER_LEN) };
}

// The compressed body of an open file of the second envelope, and the size it
// states.
async function _readCompressedInParts(file, { stored, size }, head, { maxBytes, timed }) {
  // Neither what it states nor what it stores is more than the reader reads.
  if (size > maxBytes) throw _tooBig(size, maxBytes);
  if (stored - COMPRESSED_HEADER_LEN > maxBytes) throw _tooBig(stored - COMPRESSED_HEADER_LEN, maxBytes);
  const aad = Buffer.concat([head.subarray(0, COMPRESSED_MAGIC.length), head.subarray(HEADER_LEN)]);
  return { compressed: true, size, bytes: await _decryptInParts(file, stored, head, { at: COMPRESSED_HEADER_LEN, aad, timed }) };
}

/**
 * A file of either envelope, or a plain file of long ago, read a part at a
 * time as decryptFromFileInParts() reads. `maxBytes` is the most the file
 * holds as it was: a file stored as it is is read up to that and its header
 * (what decryptFromFileInParts()'s callers asked), a compressed one when it
 * neither states nor stores more. Past it the error's code is 'ETOOBIG'.
 * `onForm`, when given, is awaited with what storedFormOf() gives, once the
 * file's first bytes are read and before anything else is: a reader that
 * must take room for the file takes it there, with the file opened once. The
 * file stays open while it waits.
 * @returns {Promise<{ compressed: boolean, size: number, bytes: Buffer }>}
 *   `bytes` is the file as it was and `size` its length; for a compressed
 *   file, `bytes` is its compressed body, decrypted and not inflated, and
 *   `size` what the file states it inflates to
 */
async function decryptEitherFromFileInParts(srcPath, { maxBytes = Infinity, timed = (fn) => fn(), onForm = null } = {}) {
  const file = await fs.promises.open(srcPath, 'r');
  try {
    const { size: stored } = await file.stat();
    const head = await _headOf(file, stored);
    const form = _formOf(head, stored);
    if (onForm) await onForm(form);
    if (form.compressed) return await _readCompressedInParts(file, form, head, { maxBytes, timed });
    if (stored > maxBytes + HEADER_LEN) throw _tooBig(stored, maxBytes + HEADER_LEN);
    const bytes = holdsFirstEnvelope(head)
      ? await _decryptInParts(file, stored, head, { at: HEADER_LEN, timed })
      : await _readPlainInParts(file, head, stored);
    return { compressed: false, size: bytes.length, bytes };
  } finally {
    await file.close();
  }
}

/**
 * What a stored file says of itself in its first bytes; nothing is decrypted.
 * @returns {Promise<{ stored: number, compressed: boolean, size: number|null }>}
 *   `stored` is the file's length on the disk; for a compressed file,
 *   `size` is what it states it inflates to (not yet checked by the cipher:
 *   for a count or a budget, nothing to rely on), else null
 */
async function storedFormOf(srcPath) {
  const file = await fs.promises.open(srcPath, 'r');
  try {
    const { size: stored } = await file.stat();
    return _formOf(await _headOf(file, stored), stored);
  } finally {
    await file.close();
  }
}

// A legacy plain file: `head` is its first bytes, already read.
async function _readPlainInParts(file, head, size) {
  const out = Buffer.allocUnsafe(size);
  head.copy(out, 0);
  let filled = head.length;
  while (filled < size) {
    const { bytesRead } = await file.read(out, filled, Math.min(PART_BYTES, size - filled), filled);
    if (bytesRead === 0) throw _cutShort();
    filled += bytesRead;
  }
  return out;
}

/**
 * Encrypt a source file to a destination path. Reads src in one shot,
 * writes dst encrypted. Used by runner.js to copy+encrypt artifacts in
 * a single step.
 */
async function copyAndEncryptFileAsync(srcPath, dstPath) {
  const plaintext = await fs.promises.readFile(srcPath);
  await encryptToFileAsync(plaintext, dstPath);
}

module.exports = {
  encryptBuffer,
  decryptBuffer,
  encryptToFile,
  decryptFromFile,
  encryptToFileAsync,
  decryptFromFileAsync,
  decryptFromFileInParts,
  copyAndEncryptFileAsync,
  isEncryptedBuffer,
  // The second envelope (#1743), for utils/reportFile.js alone.
  isCompressedBuffer,
  encryptCompressedToFileAsync,
  decryptEitherFromFileInParts,
  storedFormOf,
  COMPRESSED_MAGIC,
  COMPRESSED_HEADER_LEN,
  MAX_COMPRESSED_FROM,
  HEADER_LEN,               // exported for tests
  MAGIC,                    // exported for tests
  PART_BYTES,               // exported for tests
  RENAME_RETRY_DELAYS_MS,   // exported for tests (frozen)
};
