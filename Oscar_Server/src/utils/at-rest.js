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
 * True if the buffer carries OSCAR's at-rest envelope (magic + IV + tag).
 * Used to distinguish legacy plaintext files from encrypted ones during
 * the transition window AND after, since the v19 migration is optional.
 */
function isEncryptedBuffer(buf) {
  return Buffer.isBuffer(buf)
      && buf.length >= HEADER_LEN
      && buf.subarray(0, MAGIC.length).equals(MAGIC);
}

/**
 * Encrypt a Buffer (or anything Buffer.from() accepts). Returns a Buffer
 * with the OSCAR1 envelope prepended.
 */
function encryptBuffer(plaintext) {
  if (plaintext == null) return null;
  const buf = Buffer.isBuffer(plaintext) ? plaintext : Buffer.from(plaintext);
  const key = _key();
  const iv  = crypto.randomBytes(IV_LEN);
  const cipher = crypto.createCipheriv(ALGO, key, iv);
  const ciphertext = Buffer.concat([cipher.update(buf), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([MAGIC, iv, tag, ciphertext]);
}

/**
 * Decrypt a Buffer that was produced by encryptBuffer(). If the buffer has
 * no OSCAR1 magic header, returns it unchanged — this is the "legacy
 * plaintext" path that lets us deploy v1.11 without forcing every artifact
 * to be re-encrypted up front. A v19 migration handles the backfill.
 *
 * Throws on tampering: AES-GCM auth-tag failure surfaces as an exception,
 * never silently. Callers should treat that as a security alert.
 */
function decryptBuffer(buf) {
  if (buf == null) return null;
  if (!Buffer.isBuffer(buf)) buf = Buffer.from(buf);
  if (!isEncryptedBuffer(buf)) return buf;       // legacy plaintext fall-through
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
// and the file takes its name only after that (the caller's rename).
async function _writeEncryptedInParts(buf, tmp) {
  const iv = crypto.randomBytes(IV_LEN);
  const cipher = crypto.createCipheriv(ALGO, _key(), iv);
  const file = await fs.promises.open(tmp, 'w', 0o640);
  try {
    await _writeAll(file, Buffer.concat([MAGIC, iv, Buffer.alloc(TAG_LEN)]));
    for (let at = 0; at < buf.length; at += PART_BYTES) {
      await _writeAll(file, cipher.update(buf.subarray(at, at + PART_BYTES)));
    }
    await _writeAll(file, cipher.final());
    await _writeAll(file, cipher.getAuthTag(), MAGIC.length + IV_LEN);
  } finally {
    await file.close();
  }
}

function _cutShort() {
  return new Error('The file ended before its length: it changed while it was read.');
}

/**
 * decryptFromFileAsync() for a file that may be large: read and decrypted a
 * part at a time. Its bytes are given only once the whole file has passed
 * the cipher's check, so a file changed on disk gives an error, never bytes.
 * A legacy plain file is read as it is.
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
    if (size > maxBytes) {
      throw Object.assign(new Error(`The file holds ${size} bytes, more than the ${maxBytes} that are read.`), { code: 'ETOOBIG' });
    }
    const head = Buffer.alloc(Math.min(size, HEADER_LEN));
    if ((await file.read(head, 0, head.length, 0)).bytesRead < head.length) throw _cutShort();
    if (!isEncryptedBuffer(head)) return await _readPlainInParts(file, head, size);

    const decipher = crypto.createDecipheriv(ALGO, _key(), head.subarray(MAGIC.length, MAGIC.length + IV_LEN));
    decipher.setAuthTag(head.subarray(MAGIC.length + IV_LEN));
    const out = Buffer.allocUnsafe(size - HEADER_LEN);
    const part = Buffer.allocUnsafe(Math.min(PART_BYTES, out.length));
    let filled = 0;
    while (filled < out.length) {
      const { bytesRead } = await file.read(part, 0, Math.min(part.length, out.length - filled), HEADER_LEN + filled);
      if (bytesRead === 0) throw _cutShort();
      const at = filled;
      filled += timed(() => decipher.update(part.subarray(0, bytesRead)).copy(out, at));
    }
    timed(() => decipher.final());   // throws when the file is not the one that was written
    return out;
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
  HEADER_LEN,               // exported for tests
  MAGIC,                    // exported for tests
  PART_BYTES,               // exported for tests
  RENAME_RETRY_DELAYS_MS,   // exported for tests (frozen)
};
