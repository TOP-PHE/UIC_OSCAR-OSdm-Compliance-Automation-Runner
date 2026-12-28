// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * utils/reportFile.js (#1743): a run's report file is compressed, then
 * encrypted. The file says which form it holds before anything is decrypted;
 * every file stored before stays readable as it is; a compressed file is
 * never given as the bytes it is stored as; reading is bounded by the reader
 * and not by the file; and only report files take the compressed form.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const at = require('../../src/utils/at-rest');
const reportFile = require('../../src/utils/reportFile');
const { storeReportFile, readReportFile, readReportForArchive, countedBytesOf } = reportFile;
const { crc32, DEFLATE_LEVEL } = require('../../src/utils/zip');

// Under data/artifacts: the only tree the writers accept.
const SCRATCH = path.resolve(__dirname, '../../data/artifacts', `_report-file-${crypto.randomBytes(6).toString('hex')}`);
const SRC = path.resolve(__dirname, '../../src');
const MB = 1024 * 1024;
const MOST = 100 * MB;

beforeAll(() => fs.mkdirSync(SCRATCH, { recursive: true }));
afterAll(() => fs.rmSync(SCRATCH, { recursive: true, force: true }));
afterEach(() => jest.restoreAllMocks());

let made = 0;
const fileOf = (name = `f-${++made}`) => path.join(SCRATCH, name);

// A report of text, as a run's are: it compresses well.
const htmlOf = (lines = 3000) => Buffer.from(`<html><body>${Array.from({ length: lines },
  (_, n) => `<tr><td>step ${n % 9}</td><td>check ${n} — Zürich ✓</td><td class="pass">PASS</td></tr>`).join('\n')}</body></html>`, 'utf8');
// Text that compresses to more than a part: its compressed bytes are written and read a part at a time.
const textOf = (bytes) => Buffer.from(crypto.randomBytes(Math.ceil(bytes * 3 / 4)).toString('base64').slice(0, bytes), 'latin1');

const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0, 0); return b; };
// The compressed bytes of a report as they are stored: one gzip member.
const gz = (data, level = DEFLATE_LEVEL) => zlib.gzipSync(data, { level });
/** A file of the compressed form holding `body` and stating `size`: what a writer could not write. */
async function crafted(body, size) {
  const file = fileOf();
  await at.encryptCompressedToFileAsync(body, size, file);
  return file;
}
const read = (file, maxBytes = MOST) => readReportFile(file, { maxBytes });

describe('the stored form of a report', () => {
  test('a report is stored compressed, then encrypted: the file says so in its first bytes, and states the size of the report', async () => {
    const html = htmlOf();
    const file = fileOf('report.html');
    await expect(storeReportFile(html, file)).resolves.toEqual({ compressed: true, size: html.length });
    const stored = fs.readFileSync(file);
    expect(stored.subarray(0, 6).toString('latin1')).toBe('OSCARZ');
    expect(at.COMPRESSED_MAGIC.toString('latin1')).toBe('OSCARZ');
    // The marker, the IV and the tag where the first envelope has them, then the size.
    expect(at.COMPRESSED_HEADER_LEN).toBe(at.HEADER_LEN + 4);
    expect(stored.readUInt32LE(at.HEADER_LEN)).toBe(html.length);
    // Much smaller than the report, and nothing of it or of its compressed bytes in clear.
    expect(stored.length).toBeLessThan(html.length / 5);
    const compressed = gz(html);
    expect(stored.length).toBe(at.COMPRESSED_HEADER_LEN + compressed.length);
    expect(stored.includes(Buffer.from('<td'))).toBe(false);
    expect(stored.includes(compressed.subarray(0, 16))).toBe(false);
    expect(stored.includes(compressed.subarray(-8))).toBe(false);
  });

  test('what is encrypted is one gzip member: the report as raw DEFLATE at the archive\'s level, with its CRC-32 and its size', async () => {
    const html = htmlOf(500);
    const file = fileOf();
    await storeReportFile(html, file);
    const { compressed, size, bytes } = await at.decryptEitherFromFileInParts(file, { maxBytes: MOST });
    expect(compressed).toBe(true);
    expect(size).toBe(html.length);
    expect(DEFLATE_LEVEL).toBe(1);
    // Ten bytes of header without any optional field, the DEFLATE bytes, the CRC-32 and the size.
    expect(bytes.subarray(0, 4).toString('hex')).toBe('1f8b0800');
    expect(bytes.subarray(10, -8).equals(zlib.deflateRawSync(html, { level: 1 }))).toBe(true);
    expect(bytes.readUInt32LE(bytes.length - 8)).toBe(crc32(html));
    expect(bytes.readUInt32LE(bytes.length - 4)).toBe(html.length);
    expect(zlib.gunzipSync(bytes).equals(html)).toBe(true);
  });

  test('two files of the same report differ: each has its own IV', async () => {
    const html = htmlOf(200);
    const [a, b] = [fileOf(), fileOf()];
    await storeReportFile(html, a);
    await storeReportFile(html, b);
    const [one, two] = [fs.readFileSync(a), fs.readFileSync(b)];
    expect(one.length).toBe(two.length);
    expect(one.subarray(6, 18).equals(two.subarray(6, 18))).toBe(false);
    expect(one.subarray(at.COMPRESSED_HEADER_LEN).equals(two.subarray(at.COMPRESSED_HEADER_LEN))).toBe(false);
  });

  test.each([
    ['an empty report', Buffer.alloc(0)],
    ['a report of one byte', Buffer.from('x')],
    ['a short report', Buffer.from('{"results":[]}')],
    ['bytes that do not compress', crypto.randomBytes(5000)],
  ])('%s, which compression does not make smaller, is stored as before', async (_what, data) => {
    const file = fileOf();
    await expect(storeReportFile(data, file)).resolves.toEqual({ compressed: false, size: data.length });
    const stored = fs.readFileSync(file);
    expect(stored.subarray(0, 6).toString('latin1')).toBe('OSCAR1');
    expect(stored.length).toBe(data.length + at.HEADER_LEN);
    // The file every reader of before reads.
    expect(at.decryptBuffer(stored).equals(data)).toBe(true);
    expect((await read(file)).equals(data)).toBe(true);
  });

  test('a report that holds nothing is stored as before without a call to zlib', async () => {
    const gzip = jest.spyOn(zlib, 'gzip');
    await storeReportFile(Buffer.alloc(0), fileOf());
    expect(gzip).not.toHaveBeenCalled();
    await storeReportFile(Buffer.from('x'), fileOf());
    expect(gzip).toHaveBeenCalledTimes(1);
  });

  test('smaller means smaller on the disk: the compressed form\'s header is four bytes longer', async () => {
    // Found by size: the first text whose stored file is smaller compressed.
    let n = 1;
    const text = (k) => Buffer.from('a'.repeat(k));
    while (gz(text(n)).length + at.COMPRESSED_HEADER_LEN >= n + at.HEADER_LEN) n += 1;
    const [last, first] = [fileOf(), fileOf()];
    await expect(storeReportFile(text(n - 1), last)).resolves.toEqual({ compressed: false, size: n - 1 });
    await expect(storeReportFile(text(n), first)).resolves.toEqual({ compressed: true, size: n });
    expect(fs.statSync(first).size).toBeLessThan(n + at.HEADER_LEN);
    expect(fs.statSync(last).size).toBe(n - 1 + at.HEADER_LEN);
  });

  test('a report given as text is stored as its UTF-8 bytes', async () => {
    const text = 'Zürich → Genève ✓ '.repeat(400);
    const file = fileOf();
    await expect(storeReportFile(text, file)).resolves.toEqual({ compressed: true, size: Buffer.byteLength(text) });
    expect((await read(file)).toString('utf8')).toBe(text);
  });

  test('the file takes its name once it is whole, within the folders at-rest.js writes in', async () => {
    const html = htmlOf(300);
    await expect(storeReportFile(html, path.resolve(__dirname, '../../data/elsewhere.html'))).rejects.toThrow('refusing to write outside allowed dirs');
    const file = fileOf('replaced.html');
    await storeReportFile(html, file);
    // A compressed file is renamed through fs's callback (at-rest.js says why).
    const renamed = jest.spyOn(fs, 'rename').mockImplementation((from, to, done) => done(Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' })));
    await expect(storeReportFile(htmlOf(301), file)).rejects.toThrow('ENOSPC');
    expect(renamed).toHaveBeenCalledTimes(1);
    expect(renamed.mock.calls[0][1]).toBe(file);
    jest.restoreAllMocks();
    // The file that was there stays, and no temporary file is left.
    expect((await read(file)).equals(html)).toBe(true);
    expect(fs.readdirSync(SCRATCH).filter((name) => name.startsWith('replaced.html'))).toEqual(['replaced.html']);
  });
});

describe('reading a report back', () => {
  test('a report of each form, and a plain file of long ago, are read as they were', async () => {
    const html = htmlOf();
    const [compressed, asItIs, plain] = [fileOf(), fileOf(), fileOf()];
    await storeReportFile(html, compressed);
    await at.encryptToFileAsync(html, asItIs);       // what every version before this one wrote
    fs.writeFileSync(plain, html);                   // before files were encrypted
    expect(fs.readFileSync(compressed).subarray(0, 6).toString('latin1')).toBe('OSCARZ');
    expect(fs.readFileSync(asItIs).subarray(0, 6).toString('latin1')).toBe('OSCAR1');
    for (const file of [compressed, asItIs, plain]) expect((await read(file)).equals(html)).toBe(true);
  });

  test('compressed bytes of more than a part are written and read a part at a time, the cipher called once a part', async () => {
    const text = textOf(3 * MB);
    const compressedLength = gz(text).length;
    expect(compressedLength).toBeGreaterThan(2 * at.PART_BYTES);
    expect(compressedLength).toBeLessThan(text.length);
    const file = fileOf();
    const sealed = jest.spyOn(crypto.Cipheriv.prototype, 'update');
    await expect(storeReportFile(text, file)).resolves.toEqual({ compressed: true, size: text.length });
    const parts = [at.PART_BYTES, at.PART_BYTES, compressedLength - 2 * at.PART_BYTES];
    expect(sealed.mock.calls.map(([piece]) => piece.length)).toEqual(parts);
    expect(fs.statSync(file).size).toBe(at.COMPRESSED_HEADER_LEN + compressedLength);
    const opened = jest.spyOn(crypto.Decipheriv.prototype, 'update');
    expect((await read(file)).equals(text)).toBe(true);
    expect(opened.mock.calls.map(([piece]) => piece.length)).toEqual(parts);
  });

  test('`timed` runs each call of the cipher, and nothing of the inflating', async () => {
    const text = textOf(2 * MB);
    const file = fileOf();
    await storeReportFile(text, file);
    const pieces = Math.ceil(gz(text).length / at.PART_BYTES);
    let calls = 0;
    const timed = (fn) => { calls += 1; return fn(); };
    expect((await readReportFile(file, { maxBytes: MOST, timed })).equals(text)).toBe(true);
    expect(calls).toBe(pieces + 1);                  // each part, then the cipher's check
  });

  test('a reader that takes room for the file is told what it counts for once its first bytes are read: the file is opened once, and nothing is decrypted before', async () => {
    const html = htmlOf(800);
    const [compressed, asItIs, plain] = [fileOf(), fileOf(), fileOf()];
    await storeReportFile(html, compressed);
    await at.encryptToFileAsync(html, asItIs);
    fs.writeFileSync(plain, html);
    const opened = jest.spyOn(fs.promises, 'open');
    const cipher = jest.spyOn(crypto, 'createDecipheriv');
    const inflate = jest.spyOn(zlib, 'gunzip');
    for (const [file, counts] of [[compressed, html.length + at.HEADER_LEN], [asItIs, html.length + at.HEADER_LEN], [plain, html.length]]) {
      for (const spy of [opened, cipher, inflate]) spy.mockClear();
      const told = [];
      const bytes = await readReportFile(file, {
        maxBytes: MOST,
        onCounted: async (counted) => {
          // Waited for: the rest of the file is read once this has ended.
          await new Promise((resolve) => setTimeout(resolve, 20));
          told.push({ counted, decrypted: cipher.mock.calls.length, inflated: inflate.mock.calls.length });
        },
      });
      expect(told).toEqual([{ counted: counts, decrypted: 0, inflated: 0 }]);
      // Then the rest: decrypted unless it is a plain file, inflated when compressed.
      expect([cipher.mock.calls.length, inflate.mock.calls.length]).toEqual([file === plain ? 0 : 1, file === compressed ? 1 : 0]);
      expect(await countedBytesOf(file)).toBe(counts);
      expect(bytes.equals(html)).toBe(true);
      // Once for the read; countedBytesOf() just above opens it by itself.
      expect(opened.mock.calls.filter(([name]) => name === file)).toHaveLength(2);
    }
  });

  test('a reader that cannot take its room reads nothing: its error is the read\'s, and the file is closed', async () => {
    const file = fileOf();
    await storeReportFile(htmlOf(800), file);
    const cipher = jest.spyOn(crypto, 'createDecipheriv');
    const open = jest.spyOn(fs.promises, 'open');
    await expect(readReportFile(file, { maxBytes: MOST, onCounted: async () => { throw new Error('no room'); } })).rejects.toThrow('no room');
    expect(cipher).not.toHaveBeenCalled();
    const handle = await open.mock.results[0].value;
    expect(handle.fd).toBe(-1);                       // closed
    // A file that holds more than the reader reads is told all the same, then refused: nothing is decrypted.
    const told = [];
    await expect(readReportFile(file, { maxBytes: 100, onCounted: (counted) => told.push(counted) })).rejects.toMatchObject({ code: 'ETOOBIG' });
    expect(told).toHaveLength(1);
    expect(cipher).not.toHaveBeenCalled();
  });

  test('what a file counts for is read from its first bytes, and is the same for each form: nothing is decrypted', async () => {
    const html = htmlOf(800);
    const [compressed, asItIs, plain, empty] = [fileOf(), fileOf(), fileOf(), fileOf()];
    await storeReportFile(html, compressed);
    await at.encryptToFileAsync(html, asItIs);
    fs.writeFileSync(plain, html);
    await storeReportFile(Buffer.alloc(0), empty);
    const opened = jest.spyOn(crypto, 'createDecipheriv');
    // The length of the file stored as it is: what its length on the disk said before reports were compressed.
    expect(fs.statSync(asItIs).size).toBe(html.length + at.HEADER_LEN);
    expect(await countedBytesOf(asItIs)).toBe(html.length + at.HEADER_LEN);
    expect(await countedBytesOf(compressed)).toBe(html.length + at.HEADER_LEN);
    expect(fs.statSync(compressed).size).toBeLessThan(html.length / 8);
    // A plain file of long ago counts for its own length, as it did.
    expect(await countedBytesOf(plain)).toBe(html.length);
    expect(await countedBytesOf(empty)).toBe(at.HEADER_LEN);
    expect(opened).not.toHaveBeenCalled();
    await expect(countedBytesOf(fileOf('not-there'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  test('for the archive of a batch a compressed report is not inflated: its DEFLATE bytes, its size and its CRC-32', async () => {
    const html = htmlOf();
    const [compressed, asItIs] = [fileOf(), fileOf()];
    await storeReportFile(html, compressed);
    await at.encryptToFileAsync(html, asItIs);
    const inflate = jest.spyOn(zlib, 'gunzip');
    const kept = await readReportForArchive(compressed, { maxBytes: MOST });
    expect(Object.keys(kept).sort()).toEqual(['crc', 'deflated', 'size']);
    expect(kept.size).toBe(html.length);
    expect(kept.crc).toBe(crc32(html));
    expect(zlib.inflateRawSync(kept.deflated).equals(html)).toBe(true);
    expect(inflate).not.toHaveBeenCalled();
    // A report stored as it is: its bytes.
    const whole = await readReportForArchive(asItIs, { maxBytes: MOST });
    expect(Object.keys(whole)).toEqual(['data']);
    expect(whole.data.equals(html)).toBe(true);
  });
});

describe('off the server\'s thread', () => {
  test('compressing and inflating are zlib\'s asynchronous calls: no synchronous one is made, and no CRC is computed here', async () => {
    const html = htmlOf();
    const file = fileOf();
    const names = Object.keys(zlib).filter((name) => /Sync$/.test(name)).concat('crc32');
    expect(names).toEqual(expect.arrayContaining(['gzipSync', 'gunzipSync', 'deflateRawSync', 'inflateRawSync', 'crc32']));
    const spies = names.map((name) => jest.spyOn(zlib, name));
    const gzip = jest.spyOn(zlib, 'gzip');
    const gunzip = jest.spyOn(zlib, 'gunzip');
    await storeReportFile(html, file);
    expect((await read(file)).equals(html)).toBe(true);
    await readReportForArchive(file, { maxBytes: MOST });
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    expect(gzip).toHaveBeenCalledTimes(1);
    expect(gunzip).toHaveBeenCalledTimes(1);
    expect(gzip.mock.calls[0][1]).toMatchObject({ level: 1 });
  });

  test('the module names no synchronous call of zlib', () => {
    const source = fs.readFileSync(path.join(SRC, 'utils/reportFile.js'), 'utf8');
    const code = source.replaceAll(/\/\*[\s\S]*?\*\/|\/\/.*/g, '');
    expect(code).not.toMatch(/Sync\b|crc32\(/);
    expect(code).toMatch(/zlib\.gzip\(/);
    expect(code).toMatch(/zlib\.gunzip\(/);
  });

  test('zlib gives its output in one piece: a chunk as large as what is expected, so nothing is joined on the thread', async () => {
    const html = htmlOf(20000);                       // about 1.3 MB
    const file = fileOf();
    const gzip = jest.spyOn(zlib, 'gzip');
    const gunzip = jest.spyOn(zlib, 'gunzip');
    const joined = jest.spyOn(Buffer, 'concat');
    await storeReportFile(html, file);
    // A quarter of the report holds its compressed bytes; never under zlib's own 16 KB.
    expect(gzip.mock.calls[0][1].chunkSize).toBe(Math.ceil(html.length / 4));
    expect(gz(html).length).toBeLessThan(html.length / 4);
    await storeReportFile(htmlOf(10), fileOf());
    expect(gzip.mock.calls[1][1].chunkSize).toBe(16 * 1024);
    joined.mockClear();
    await read(file);
    expect(gunzip.mock.calls[0][1].chunkSize).toBe(html.length + 1);
    // No join of the report's size on the way back.
    expect(joined.mock.calls.filter(([list, total]) => (total ?? list.reduce((n, b) => n + b.length, 0)) >= html.length)).toEqual([]);
  });
});

describe('reading is bounded by the reader, never by the file', () => {
  test('zlib is given the reader\'s bound as the most it may give, or less when the file states less', async () => {
    const html = htmlOf(400);
    const file = fileOf();
    await storeReportFile(html, file);
    const gunzip = jest.spyOn(zlib, 'gunzip');
    await read(file, MOST);
    await read(file, html.length);
    expect(gunzip.mock.calls.map(([, options]) => options.maxOutputLength)).toEqual([html.length, html.length]);
    for (const [, options] of gunzip.mock.calls) expect(options.maxOutputLength).toBeLessThanOrEqual(MOST);
  });

  test('a file that states more than the reader reads is not read: ETOOBIG, before anything is decrypted', async () => {
    const html = htmlOf(400);
    const file = fileOf();
    await storeReportFile(html, file);
    const opened = jest.spyOn(crypto, 'createDecipheriv');
    const gunzip = jest.spyOn(zlib, 'gunzip');
    await expect(read(file, html.length - 1)).rejects.toMatchObject({ code: 'ETOOBIG' });
    await expect(readReportForArchive(file, { maxBytes: html.length - 1 })).rejects.toMatchObject({ code: 'ETOOBIG' });
    expect(opened).not.toHaveBeenCalled();
    expect(gunzip).not.toHaveBeenCalled();
    // One byte more is enough.
    await expect(read(file, html.length)).resolves.toBeInstanceOf(Buffer);
  });

  test('a file that stores more than the reader reads is not read either, whatever it states', async () => {
    // States 10 bytes and stores 5,000: not a file a writer made.
    const file = await crafted(crypto.randomBytes(5000), 10);
    const opened = jest.spyOn(crypto, 'createDecipheriv');
    await expect(read(file, 4999)).rejects.toMatchObject({ code: 'ETOOBIG' });
    expect(opened).not.toHaveBeenCalled();
    // As long as that on the disk, and nothing written: the file is looked at, never read.
    const long = fileOf();
    await storeReportFile(htmlOf(400), long);
    fs.truncateSync(long, MOST + at.COMPRESSED_HEADER_LEN + 1);
    await expect(read(long)).rejects.toMatchObject({ code: 'ETOOBIG' });
    expect(opened).not.toHaveBeenCalled();
  });

  test('a file stored as it is is read up to the same size as before: the bound and a header', async () => {
    const file = fileOf();
    fs.writeFileSync(file, '');
    fs.truncateSync(file, 5000 + at.HEADER_LEN + 1);
    await expect(read(file, 5000)).rejects.toMatchObject({ code: 'ETOOBIG' });
    fs.truncateSync(file, 5000 + at.HEADER_LEN);
    await expect(read(file, 5000)).resolves.toHaveLength(5000 + at.HEADER_LEN);   // a plain file of that length
  });

  test('a file that inflates past the size it states is refused, and zlib gave no more than that size', async () => {
    // 20,000 bytes compressed, under a header and a trailer that state 1,000.
    const body = gz(htmlOf(300).subarray(0, 20000));
    u32(1000).copy(body, body.length - 4);
    const file = await crafted(body, 1000);
    const gunzip = jest.spyOn(zlib, 'gunzip');
    await expect(read(file)).rejects.toMatchObject({ code: 'EREPORTFILE', why: 'too_long' });
    // One byte past what it states is all zlib had room for.
    expect(gunzip.mock.calls[0][1]).toEqual({ maxOutputLength: 1000, chunkSize: 1001 });
    // The same for the smallest report and for a large one.
    const tiny = gz(Buffer.from('ab'));
    u32(1).copy(tiny, tiny.length - 4);
    await expect(read(await crafted(tiny, 1))).rejects.toMatchObject({ code: 'EREPORTFILE' });
    const large = gz(textOf(2 * MB));
    u32(MB).copy(large, large.length - 4);
    await expect(read(await crafted(large, MB))).rejects.toMatchObject({ code: 'EREPORTFILE', why: 'too_long' });
  });

  test('the size a file states is under the cipher\'s check: one changed where it is kept is refused there, before anything is inflated', async () => {
    const html = htmlOf(300);
    const file = fileOf();
    await storeReportFile(html, file);
    const bytes = fs.readFileSync(file);
    expect(bytes.readUInt32LE(at.HEADER_LEN)).toBe(html.length);
    bytes.writeUInt32LE(html.length + 1, at.HEADER_LEN);
    fs.writeFileSync(file, bytes);
    const gunzip = jest.spyOn(zlib, 'gunzip');
    // The cipher's own refusal: not the one of a size that does not match, which comes after it.
    const refused = await read(file).catch((err) => err);
    expect(Buffer.isBuffer(refused)).toBe(false);
    expect(typeof refused.message).toBe('string');
    expect(refused.code).not.toBe('EREPORTFILE');
    expect(gunzip).not.toHaveBeenCalled();
    // The same for the archive's reader, which inflates nothing.
    const forArchive = await readReportForArchive(file, { maxBytes: MOST }).catch((err) => err);
    expect(typeof forArchive.message).toBe('string');
    expect(forArchive.deflated).toBeUndefined();
    expect(forArchive.code).not.toBe('EREPORTFILE');
    // Put back, the file is the report again.
    bytes.writeUInt32LE(html.length, at.HEADER_LEN);
    fs.writeFileSync(file, bytes);
    expect((await read(file)).equals(html)).toBe(true);
  });

  test('a file that states it holds nothing is refused: no report is stored compressed that holds nothing', async () => {
    // The writer refuses to state it; a file made by other means would.
    const file = await crafted(gz(Buffer.alloc(0)), 1);
    const bytes = fs.readFileSync(file);
    // What the cipher binds is checked first: a size changed on the disk never reaches zlib.
    bytes.writeUInt32LE(0, at.HEADER_LEN);
    fs.writeFileSync(file, bytes);
    const gunzip = jest.spyOn(zlib, 'gunzip');
    await expect(read(file)).rejects.toThrow();
    expect(gunzip).not.toHaveBeenCalled();
    // Bound by the cipher to a body that holds nothing: refused as a size that is not the report's.
    jest.spyOn(at, 'decryptEitherFromFileInParts').mockResolvedValue({ compressed: true, size: 0, bytes: gz(Buffer.alloc(0)) });
    await expect(read(file)).rejects.toMatchObject({ code: 'EREPORTFILE', why: 'size' });
    await expect(readReportForArchive(file, { maxBytes: MOST })).rejects.toMatchObject({ code: 'EREPORTFILE', why: 'size' });
    expect(gunzip).not.toHaveBeenCalled();
  });
});

describe('a compressed file that is not the report that was stored is refused by code', () => {
  const report = htmlOf(300);

  test('cut before its end', async () => {
    // Stored blocks, so that what is left is valid as far as it goes.
    const whole = gz(report, 0);
    const cut = Buffer.concat([whole.subarray(0, whole.length - 8 - 500), u32(report.length)]);
    await expect(read(await crafted(cut, report.length))).rejects.toMatchObject({ code: 'EREPORTFILE', why: 'cut' });
  });

  test('a CRC-32 that is not the report\'s', async () => {
    const body = gz(report);
    body[body.length - 8] ^= 0x01;
    await expect(read(await crafted(body, report.length))).rejects.toMatchObject({ code: 'EREPORTFILE', why: 'check' });
  });

  test('DEFLATE bytes that are not the report\'s', async () => {
    const body = gz(report);
    body[body.length - 20] ^= 0xff;
    await expect(read(await crafted(body, report.length))).rejects.toMatchObject({ code: 'EREPORTFILE' });
  });

  test('a size that is not the report\'s: in the header, in the trailer, or in both', async () => {
    const body = gz(report);
    // The header states one byte more, or one less, than the trailer.
    await expect(read(await crafted(body, report.length + 1))).rejects.toMatchObject({ code: 'EREPORTFILE', why: 'size' });
    await expect(read(await crafted(body, report.length - 1))).rejects.toMatchObject({ code: 'EREPORTFILE', why: 'size' });
    // Both state one byte more than the report holds: zlib's own check of the length.
    const longer = Buffer.from(body);
    u32(report.length + 1).copy(longer, longer.length - 4);
    await expect(read(await crafted(longer, report.length + 1))).rejects.toMatchObject({ code: 'EREPORTFILE', why: 'check' });
    // The report, then bytes that are not part of it and end as the size stated.
    const followed = Buffer.concat([body, Buffer.from('more'), u32(report.length + 9)]);
    await expect(read(await crafted(followed, report.length + 9))).rejects.toMatchObject({ code: 'EREPORTFILE', why: 'check' });
    // Two reports one after the other: longer than the second one states.
    const twice = Buffer.concat([body, body]);
    await expect(read(await crafted(twice, report.length))).rejects.toMatchObject({ code: 'EREPORTFILE', why: 'too_long' });
  });

  test('whatever zlib gives, a report of another length than the file states is refused', async () => {
    const file = await crafted(gz(report), report.length);
    jest.spyOn(zlib, 'gunzip').mockImplementation((_body, _options, done) => done(null, report.subarray(0, report.length - 1)));
    await expect(read(file)).rejects.toMatchObject({ code: 'EREPORTFILE', why: 'size' });
  });

  test('bytes that are not laid out as a compressed report', async () => {
    const body = gz(report);
    const named = Buffer.from(body);
    named[3] = 0x08;                                   // a gzip member that says it carries a name
    await expect(read(await crafted(named, report.length))).rejects.toMatchObject({ code: 'EREPORTFILE', why: 'form' });
    await expect(read(await crafted(zlib.deflateRawSync(report), report.length))).rejects.toMatchObject({ code: 'EREPORTFILE', why: 'form' });
    await expect(read(await crafted(Buffer.from('short'), 5))).rejects.toMatchObject({ code: 'EREPORTFILE', why: 'form' });
    await expect(read(await crafted(Buffer.alloc(0), 5))).rejects.toMatchObject({ code: 'EREPORTFILE', why: 'form' });
  });

  test('the archive of a batch takes none of them either, where it can tell without inflating', async () => {
    const body = gz(report);
    await expect(readReportForArchive(await crafted(body, report.length + 1), { maxBytes: MOST })).rejects.toMatchObject({ code: 'EREPORTFILE', why: 'size' });
    await expect(readReportForArchive(await crafted(zlib.deflateRawSync(report), report.length), { maxBytes: MOST })).rejects.toMatchObject({ code: 'EREPORTFILE', why: 'form' });
  });

  test('the refusal says nothing of the file: a sentence of its own, and a code', async () => {
    const body = gz(report);
    body[body.length - 8] ^= 0x01;
    const err = await read(await crafted(body, report.length)).catch((e) => e);
    expect(err.message).toBe('The stored report cannot be read: its compressed bytes are not those of the report.');
    expect(err.message).not.toContain(SCRATCH);
  });
});

describe('a file changed where it is kept gives an error, never bytes', () => {
  async function storedReport() {
    const file = fileOf();
    await storeReportFile(htmlOf(300), file);
    return { file, bytes: fs.readFileSync(file) };
  }
  const changed = async (change) => {
    const { file, bytes } = await storedReport();
    fs.writeFileSync(file, change(bytes));
    return file;
  };
  const flipped = (at_) => (bytes) => { bytes[at_] ^= 0x01; return bytes; };

  test.each([
    ['the size it states', at.HEADER_LEN],
    ['its tag', 20],
    ['its first compressed byte', at.COMPRESSED_HEADER_LEN],
    ['its last byte', -1],
  ])('%s: the cipher\'s check fails, and nothing is inflated', async (_what, place) => {
    const file = await changed((bytes) => flipped(place < 0 ? bytes.length + place : place)(bytes));
    const gunzip = jest.spyOn(zlib, 'gunzip');
    await expect(read(file)).rejects.toThrow();
    await expect(readReportForArchive(file, { maxBytes: MOST })).rejects.toThrow();
    expect(gunzip).not.toHaveBeenCalled();
  });

  test('a compressed file whose marker is changed to the first envelope\'s is not decrypted as one, and the other way round', async () => {
    const asFirst = await changed((bytes) => { at.MAGIC.copy(bytes, 0); return bytes; });
    await expect(read(asFirst)).rejects.toThrow();
    expect(() => at.decryptBuffer(fs.readFileSync(asFirst))).toThrow();
    const first = fileOf();
    await at.encryptToFileAsync(htmlOf(300), first);
    const bytes = fs.readFileSync(first);
    at.COMPRESSED_MAGIC.copy(bytes, 0);
    fs.writeFileSync(first, bytes);
    await expect(read(first)).rejects.toThrow();
  });

  test('cut: at its end, inside its header, down to its marker alone', async () => {
    const { bytes } = await storedReport();
    for (const length of [bytes.length - 5, at.COMPRESSED_HEADER_LEN, at.COMPRESSED_HEADER_LEN - 1, at.HEADER_LEN, 20, 6]) {
      const file = fileOf();
      fs.writeFileSync(file, bytes.subarray(0, length));
      // Never the bytes of the file, as a plain file of long ago would be given.
      await expect(read(file)).rejects.toThrow();
      await expect(readReportForArchive(file, { maxBytes: MOST })).rejects.toThrow();
    }
    const inHeader = fileOf();
    fs.writeFileSync(inHeader, bytes.subarray(0, 20));
    await expect(read(inHeader)).rejects.toMatchObject({ code: 'ECUT' });
    await expect(countedBytesOf(inHeader)).rejects.toMatchObject({ code: 'ECUT' });
  });
});

describe('a compressed file is never taken for a plain file of long ago', () => {
  test('every reader of at-rest.js refuses it by code, and gives none of its bytes', async () => {
    const file = fileOf();
    await storeReportFile(htmlOf(), file);
    const stored = fs.readFileSync(file);
    const refused = { code: 'ECOMPRESSED' };
    expect(() => at.decryptBuffer(stored)).toThrow(expect.objectContaining(refused));
    expect(() => at.decryptBuffer(stored.subarray(0, 10))).toThrow(expect.objectContaining(refused));   // cut inside its header too
    expect(() => at.decryptFromFile(file)).toThrow(expect.objectContaining(refused));
    await expect(at.decryptFromFileAsync(file)).rejects.toMatchObject(refused);
    await expect(at.decryptFromFileInParts(file)).rejects.toMatchObject(refused);
    await expect(at.decryptFromFileInParts(file, { maxBytes: MOST })).rejects.toMatchObject(refused);
  });

  test('it is a file that is encrypted already: what encrypts the files of before leaves it as it is', async () => {
    const file = fileOf();
    await storeReportFile(htmlOf(), file);
    const stored = fs.readFileSync(file);
    expect(at.isEncryptedBuffer(stored)).toBe(true);
    expect(at.isCompressedBuffer(stored)).toBe(true);
    // The first envelope, and a plain file, are told as before.
    const first = at.encryptBuffer('x');
    expect(at.isEncryptedBuffer(first)).toBe(true);
    expect(at.isCompressedBuffer(first)).toBe(false);
    expect(at.isEncryptedBuffer(Buffer.from('<html>plain</html>'))).toBe(false);
    expect(at.isCompressedBuffer(Buffer.from('<html>plain</html>'))).toBe(false);
    expect(at.isCompressedBuffer('OSCARZ')).toBe(false);
    // OSCAR_Deploy/scripts/encrypt-existing-artifacts.sh asks exactly this before it writes.
    const script = fs.readFileSync(path.resolve(__dirname, '../../../OSCAR_Deploy/scripts/encrypt-existing-artifacts.sh'), 'utf8');
    expect(script).toContain('if (at.isEncryptedBuffer(content)) { skipped++; continue; }');
  });

  test('the writer of the compressed envelope takes what a compressed report is, and nothing else', async () => {
    const body = gz(htmlOf(100));
    await expect(at.encryptCompressedToFileAsync('text', 10, fileOf())).rejects.toThrow(TypeError);
    for (const size of [0, -1, 1.5, 2 ** 32, Number.NaN, '10', undefined]) {
      await expect(at.encryptCompressedToFileAsync(body, size, fileOf())).rejects.toThrow(RangeError);
    }
    await expect(at.encryptCompressedToFileAsync(body, 10, path.resolve(__dirname, '../../data/elsewhere.bin'))).rejects.toThrow('refusing to write outside allowed dirs');
    expect(at.MAX_COMPRESSED_FROM).toBe(2 ** 32 - 1);
  });
});

describe('only a run\'s report files take the compressed form', () => {
  // Text that compresses to a hundredth: were a writer of at-rest.js to compress, it would show.
  const text = Buffer.from('{"scenarios":[' + '{"code":"OTST_SALE","label":"a sale"},'.repeat(40000) + '{}]}');

  test('every writer of at-rest.js writes the first envelope, as long as the file it is given', async () => {
    expect(text.length).toBeGreaterThan(at.PART_BYTES);
    const isFirst = (stored, data) => {
      expect(stored.subarray(0, 6).toString('latin1')).toBe('OSCAR1');
      expect(stored.length).toBe(data.length + at.HEADER_LEN);
      expect(at.decryptBuffer(stored).equals(data)).toBe(true);
    };
    const small = text.subarray(0, 4000);
    isFirst(at.encryptBuffer(text), text);
    const [sync, async_, inParts, copied, source] = [fileOf(), fileOf(), fileOf(), fileOf(), fileOf()];
    at.encryptToFile(text, sync);
    isFirst(fs.readFileSync(sync), text);
    await at.encryptToFileAsync(small, async_);
    isFirst(fs.readFileSync(async_), small);
    await at.encryptToFileAsync(text, inParts);          // above a part: written a part at a time
    isFirst(fs.readFileSync(inParts), text);
    fs.writeFileSync(source, text);
    await at.copyAndEncryptFileAsync(source, copied);
    isFirst(fs.readFileSync(copied), text);
  });

  test('a company\'s data file is written as before', async () => {
    const { writeDatafile } = require('../../src/utils/datafileWrite');
    const source = fs.readFileSync(path.join(SRC, 'utils/datafileWrite.js'), 'utf8');
    expect(typeof writeDatafile).toBe('function');
    expect(source).toContain("const { encryptToFileAsync } = require('./at-rest');");
    expect(source).toContain('await encryptToFileAsync(content, filePath);');
    expect(source).not.toContain('reportFile');
  });

  // Every file of the server, with its comments taken out.
  function sources(dir = SRC) {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) return sources(full);
      if (!entry.name.endsWith('.js')) return [];
      const code = fs.readFileSync(full, 'utf8').replaceAll(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');
      return [{ file: path.relative(SRC, full).replaceAll('\\', '/'), code }];
    });
  }
  const filesWith = (pattern) => sources().filter(({ code }) => pattern.test(code)).map(({ file }) => file).sort((a, b) => a.localeCompare(b));

  test('the compressed envelope is written and read by utils/reportFile.js alone', () => {
    expect(filesWith(/encryptCompressedToFileAsync|decryptEitherFromFileInParts|storedFormOf|COMPRESSED_MAGIC/))
      .toEqual(['utils/at-rest.js', 'utils/reportFile.js']);
  });

  test('a report file is stored by the runner and by what keeps a run pod\'s results, and by nothing else', () => {
    expect(filesWith(/storeReportFile\(/)).toEqual(['utils/reportFile.js', 'utils/runResults.js', 'worker/runner.js']);
    // The readers: a report served, a batch's archive, a run's checks stored, two runs compared, a pod's file read back.
    expect(filesWith(/require\(['"][./]+(utils\/)?reportFile['"]\)/)).toEqual([
      'api/helpers/batchReports.js', 'reports/diff.js', 'reports/structureResults.js',
      'utils/runDocument.js', 'utils/runResults.js', 'worker/runner.js',
    ]);
  });

  test('no reader of a report file is left on a reader of at-rest.js, which refuses a compressed one', () => {
    const readers = /decryptFromFile(Async|InParts)?\(|decryptBuffer\(/;
    for (const file of ['api/helpers/batchReports.js', 'reports/diff.js', 'reports/structureResults.js', 'utils/runDocument.js', 'utils/runResults.js']) {
      const { code } = sources().find((s) => s.file === file);
      expect({ file, onAtRest: readers.test(code) }).toEqual({ file, onAtRest: false });
    }
    // Those that still read through at-rest.js read data files, never a file of data/artifacts/<runId>/.
    expect(filesWith(readers)).toEqual([
      'api/helpers/catalogueSource.js', 'api/routes/company-ai-analysis-results.js', 'api/routes/company-test-framework.js',
      'api/routes/company.js', 'runCalls.js', 'utils/at-rest.js', 'utils/knownDeviationProjection.js', 'utils/runDatafile.js',
    ]);
  });
});
