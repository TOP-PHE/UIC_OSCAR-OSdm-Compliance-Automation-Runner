// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * zip.test.js — unit tests for the hand-rolled ZIP writer (#405).
 * Validates the archive structure (signatures, central directory, EOCD), the
 * CRC-32 (cross-checked against zlib.crc32 where available), the entries
 * compressed off the thread (#1596) and the entries put in as the DEFLATE
 * bytes they already are (#1743).
 */

const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { buildZip, zipWriter, readZipEntry, centralEntries, crc32, tableCrc32, MAX_ENTRIES, DEFLATE_LEVEL } = require('../../src/utils/zip');
const { referenceZip, referenceCrc32 } = require('../helpers/zip-reference');

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_END = 0x06054b50;

describe('buildZip (store-mode ZIP writer)', () => {
  test('produces a structurally valid archive with correct signatures and counts', () => {
    const entries = [
      { name: 'a.json', data: '{"x":1}' },
      { name: 'sub/b.html', data: '<html>ö✓</html>' },   // UTF-8 name-safe + UTF-8 data
      { name: 'c.txt', data: Buffer.from('line1\nline2') },
    ];
    const zip = buildZip(entries);
    expect(Buffer.isBuffer(zip)).toBe(true);

    // First bytes are a local file header.
    expect(zip.readUInt32LE(0)).toBe(SIG_LOCAL);

    // End-of-central-directory lives in the final 22 bytes (no zip comment).
    const eocd = zip.length - 22;
    expect(zip.readUInt32LE(eocd)).toBe(SIG_END);
    expect(zip.readUInt16LE(eocd + 8)).toBe(3);    // entries on this disk
    expect(zip.readUInt16LE(eocd + 10)).toBe(3);   // total entries

    // Central directory: offset + size must end exactly at the EOCD, and begin
    // with the central-directory signature.
    const cdSize = zip.readUInt32LE(eocd + 12);
    const cdOff = zip.readUInt32LE(eocd + 16);
    expect(cdOff + cdSize).toBe(eocd);
    expect(zip.readUInt32LE(cdOff)).toBe(SIG_CENTRAL);

    // Names + payloads appear verbatim (store mode = no compression).
    expect(zip.includes(Buffer.from('a.json'))).toBe(true);
    expect(zip.includes(Buffer.from('sub/b.html'))).toBe(true);
    expect(zip.includes(Buffer.from('{"x":1}'))).toBe(true);
    expect(zip.includes(Buffer.from('<html>ö✓</html>'))).toBe(true);
  });

  test('CRC-32 in the first local header matches zlib (when available)', () => {
    const data = Buffer.from('the quick brown fox jumps over the lazy dog');
    const zip = buildZip([{ name: 'f.txt', data }]);
    const crcInHeader = zip.readUInt32LE(14) >>> 0;   // local header CRC-32 field
    const zlib = require('zlib');
    if (typeof zlib.crc32 === 'function') {
      expect(crcInHeader).toBe(zlib.crc32(data) >>> 0);
    } else {
      expect(crcInHeader).not.toBe(0);   // at least a non-trivial CRC was written
    }
  });

  test('an empty entry list yields just the EOCD record', () => {
    const zip = buildZip([]);
    expect(zip.length).toBe(22);
    expect(zip.readUInt32LE(0)).toBe(SIG_END);
    expect(zip.readUInt16LE(10)).toBe(0);
  });
});

// #221 review, P6: the writer gives an entry at a time, and takes zlib's
// CRC-32. The archive is the one of before, byte for byte.
describe('the archive is the one the former writer built', () => {
  const drawn = (bytes) => crypto.randomBytes(bytes);
  const LISTS = {
    'no entry': [],
    'one empty entry': [{ name: 'empty.txt', data: '' }],
    'text, bytes, an entry without data': [
      { name: 'a.json', data: '{"x":1}' }, { name: 'sub/b.html', data: '<html>ö✓</html>' },
      { name: 'c.bin', data: drawn(70000) }, { name: 'none' }, { name: 'null', data: null },
    ],
    'names that are not ASCII, and one that is not text': [
      { name: 'été/rapport_SALE_Zürich.html', data: 'x' }, { name: 42, data: 'y' }, { name: '日本.json', data: drawn(3) },
    ],
    'three hundred entries': Array.from({ length: 300 }, (_, i) => ({ name: `run_${i}/report.html`, data: drawn(i * 7) })),
  };

  test.each(Object.keys(LISTS))('%s', (name) => {
    const entries = LISTS[name];
    const zip = buildZip(entries);
    expect(zip.equals(referenceZip(entries))).toBe(true);
    // And it reads back: each entry by its name.
    for (const e of entries) {
      const data = Buffer.isBuffer(e.data) ? e.data : Buffer.from(String(e.data ?? ''), 'utf8');
      expect(readZipEntry(zip, String(e.name)).equals(data)).toBe(true);
    }
  });

  test('buildZip refuses what is not a list, as before', () => {
    expect(() => buildZip('a.zip')).toThrow(TypeError);
    expect(() => buildZip(undefined)).toThrow('buildZip expects an array of {name, data}');
  });
});

describe('zipWriter(): an archive written entry by entry', () => {
  test('entry() gives the header, the name and the data itself; end() closes the same archive', () => {
    const entries = [{ name: 'a.json', data: Buffer.from('{"x":1}') }, { name: 'b/c.html', data: Buffer.from('<p>ö</p>') }];
    const writer = zipWriter();
    expect(writer.entries).toBe(0);
    const sent = [];
    for (const [i, e] of entries.entries()) {
      const parts = writer.entry(e.name, e.data);
      expect(parts).toHaveLength(3);
      expect(parts[0]).toHaveLength(30);
      expect(parts[1].toString('utf8')).toBe(e.name);
      // The caller's buffer, not a copy of it: a report is in memory once.
      expect(parts[2]).toBe(e.data);
      expect(writer.entries).toBe(i + 1);
      sent.push(...parts);
    }
    sent.push(writer.end());
    expect(Buffer.concat(sent).equals(referenceZip(entries))).toBe(true);
  });

  test('a string is an entry of its UTF-8 bytes', () => {
    const writer = zipWriter();
    const [, , data] = writer.entry('t.txt', 'ö✓');
    expect(data.equals(Buffer.from('ö✓', 'utf8'))).toBe(true);
  });

  test('a closed archive takes no entry and is not closed twice', () => {
    const writer = zipWriter();
    writer.entry('a', 'x');
    writer.end();
    expect(() => writer.entry('b', 'y')).toThrow('the archive is closed');
    expect(() => writer.end()).toThrow('the archive is closed');
    expect(writer.entries).toBe(1);
  });

  test('the 65,536th entry is refused, and the archive of the 65,535 before it is whole', () => {
    expect(MAX_ENTRIES).toBe(65535);
    const writer = zipWriter();
    const parts = [];
    for (let i = 0; i < MAX_ENTRIES; i += 1) parts.push(...writer.entry(`e${i}`, i === MAX_ENTRIES - 1 ? 'the last' : ''));
    expect(() => writer.entry('one too many', 'x')).toThrow(RangeError);
    expect(() => writer.entry('one too many', 'x')).toThrow('a ZIP holds 65535 entries at most');
    expect(writer.entries).toBe(MAX_ENTRIES);
    parts.push(writer.end());
    const zip = Buffer.concat(parts);
    expect(zip.readUInt16LE(zip.length - 22 + 10)).toBe(MAX_ENTRIES);
    expect(readZipEntry(zip, `e${MAX_ENTRIES - 1}`).toString()).toBe('the last');
    expect(readZipEntry(zip, 'one too many')).toBeNull();
  });

  test('a name over 65,535 bytes is refused, one of 65,535 is taken', () => {
    const writer = zipWriter();
    expect(() => writer.entry('n'.repeat(65536), 'x')).toThrow(RangeError);
    expect(writer.entries).toBe(0);
    writer.entry('n'.repeat(65535), 'x');
    expect(writer.entries).toBe(1);
  });

  test('an entry that would end past the size is refused before it is counted; the one that just fits is taken', () => {
    // 30 bytes of header, a 5-byte name and the data: 135 for 100 bytes.
    const writer = zipWriter({ maxBytes: 300 });
    writer.entry('a.bin', Buffer.alloc(100));
    expect(() => writer.entry('b.bin', Buffer.alloc(131))).toThrow('a ZIP holds 4 GB at most');
    expect(() => writer.entry('b.bin', Buffer.alloc(131))).toThrow(RangeError);
    expect(writer.entries).toBe(1);
    const fits = writer.entry('b.bin', Buffer.alloc(130));   // ends at 300 exactly
    const zip = Buffer.concat([...zipWriter().entry('a.bin', Buffer.alloc(100)), ...fits, writer.end()]);
    expect(zip.equals(referenceZip([{ name: 'a.bin', data: Buffer.alloc(100) }, { name: 'b.bin', data: Buffer.alloc(130) }]))).toBe(true);
  });

  test('the size cannot be raised past what the format holds', () => {
    // 4 GB is not allocated here: the limit asked is far past it, and an entry
    // is refused by the format's own.
    const writer = zipWriter({ maxBytes: Number.MAX_SAFE_INTEGER });
    const huge = Buffer.alloc(0);
    Object.defineProperty(huge, 'length', { value: 0xFFFFFFFF });
    expect(() => writer.entry('huge', huge)).toThrow('a ZIP holds 4 GB at most');
  });
});

// #1596: an entry compressed off the caller's thread.
describe('zipWriter().deflatedEntry(): an entry compressed as it is put in', () => {
  afterEach(() => jest.restoreAllMocks());
  const TEXT = Buffer.from(`<html><body>${'<tr><td>a check of a run</td><td class="pass">PASS</td></tr>\n'.repeat(3000)}</body></html>`, 'utf8');
  const localOf = (parts) => ({
    method: parts[0].readUInt16LE(8), crc: parts[0].readUInt32LE(14), compressed: parts[0].readUInt32LE(18), size: parts[0].readUInt32LE(22),
    nameLength: parts[0].readUInt16LE(26), flags: parts[0].readUInt16LE(6), signature: parts[0].readUInt32LE(0),
  });

  test('gives the header, the name and the compressed data: method 8, both sizes, the checksum of the entry\'s own bytes', async () => {
    const writer = zipWriter();
    const parts = await writer.deflatedEntry('OTST_A.html', TEXT);
    expect(parts).toHaveLength(3);
    expect(parts[1].toString('utf8')).toBe('OTST_A.html');
    expect(localOf(parts)).toEqual({ method: 8, crc: zlib.crc32(TEXT), compressed: parts[2].length, size: TEXT.length, nameLength: 11, flags: 0x0800, signature: SIG_LOCAL });
    expect(parts[2].length).toBeLessThan(TEXT.length / 5);
    expect(zlib.inflateRawSync(parts[2]).equals(TEXT)).toBe(true);
    expect(writer.entries).toBe(1);
    const zip = Buffer.concat([...parts, writer.end()]);
    expect(centralEntries(zip)).toEqual([{ name: 'OTST_A.html', flags: 0x0800, method: 8, compressedSize: parts[2].length, size: TEXT.length, localOffset: 0 }]);
    expect(readZipEntry(zip, 'OTST_A.html').equals(TEXT)).toBe(true);
    // The directory's record gives the same checksum.
    expect(zip.readUInt32LE(zip.readUInt32LE(zip.length - 22 + 16) + 16)).toBe(zlib.crc32(TEXT));
  });

  test('a string is an entry of its UTF-8 bytes, compressed', async () => {
    const writer = zipWriter();
    const text = 'é✓ '.repeat(2000);
    const zip = Buffer.concat([...await writer.deflatedEntry('é.txt', text), writer.end()]);
    expect(readZipEntry(zip, 'é.txt').toString('utf8')).toBe(text);
    expect(centralEntries(zip)[0]).toMatchObject({ method: 8, size: Buffer.byteLength(text) });
  });

  test('an entry that compression does not make smaller is held as it is: the same bytes as entry() gives', async () => {
    for (const data of [crypto.randomBytes(5000), Buffer.alloc(0), Buffer.from('x'), undefined, null]) {
      const writer = zipWriter();
      const parts = await writer.deflatedEntry('as-it-is.bin', data);
      const plain = zipWriter().entry('as-it-is.bin', data);
      expect(Buffer.concat(parts).equals(Buffer.concat(plain))).toBe(true);
      expect(localOf(parts).method).toBe(0);
      // The caller's buffer itself, not a copy.
      if (Buffer.isBuffer(data)) expect(parts[2]).toBe(data);
      expect(Buffer.concat([...parts, writer.end()]).equals(referenceZip([{ name: 'as-it-is.bin', data }]))).toBe(true);
    }
  });

  test('smaller by one byte is compressed, the same length is not', async () => {
    const data = Buffer.from('0123456789');
    const deflate = jest.spyOn(zlib, 'deflateRaw');
    deflate.mockImplementationOnce((input, options, done) => done(null, Buffer.alloc(input.length, 7)));
    expect(localOf(await zipWriter().deflatedEntry('same.bin', data))).toMatchObject({ method: 0, compressed: 10, size: 10 });
    deflate.mockImplementationOnce((input, options, done) => done(null, Buffer.alloc(input.length - 1, 7)));
    const parts = await zipWriter().deflatedEntry('less.bin', data);
    expect(localOf(parts)).toMatchObject({ method: 8, compressed: 9, size: 10 });
    expect(parts[2].equals(Buffer.alloc(9, 7))).toBe(true);
  });

  test('the compression is zlib\'s asynchronous call at the stated level, once per entry, never a synchronous one', async () => {
    const off = jest.spyOn(zlib, 'deflateRaw');
    const on = [jest.spyOn(zlib, 'deflateRawSync'), jest.spyOn(zlib, 'deflateSync'), jest.spyOn(zlib, 'gzipSync')];
    const writer = zipWriter();
    await writer.deflatedEntry('a.html', TEXT);
    await writer.deflatedEntry('b.html', TEXT);
    writer.entry('c.html', TEXT);
    expect(off).toHaveBeenCalledTimes(2);
    expect(off.mock.calls.map(([input, options]) => [input, options])).toEqual([[TEXT, { level: 1 }], [TEXT, { level: 1 }]]);
    expect(DEFLATE_LEVEL).toBe(1);
    for (const spy of on) expect(spy).not.toHaveBeenCalled();
  });

  test('entries compressed and entries as they are in one archive: each is found where the directory says, and reads back', async () => {
    const writer = zipWriter();
    const files = [
      { name: 'one.html', data: TEXT, packed: true }, { name: 'two.bin', data: crypto.randomBytes(3000), packed: false },
      { name: 'three.json', data: Buffer.from(JSON.stringify({ list: Array.from({ length: 500 }, (_, i) => ({ check: i, status: 'pass' })) })), packed: true },
      { name: 'four.txt', data: Buffer.from('held as it is by entry()'), packed: false }, { name: 'five.html', data: TEXT, packed: true },
    ];
    const parts = [];
    for (const f of files) parts.push(...(f.name === 'four.txt' ? writer.entry(f.name, f.data) : await writer.deflatedEntry(f.name, f.data)));
    const zip = Buffer.concat([...parts, writer.end()]);
    const entries = centralEntries(zip);
    expect(entries.map((e) => [e.name, e.method])).toEqual(files.map((f) => [f.name, f.packed ? 8 : 0]));
    let at = 0;
    for (const [i, e] of entries.entries()) {
      expect(e.localOffset).toBe(at);
      expect(zip.readUInt32LE(at)).toBe(SIG_LOCAL);
      at += 30 + Buffer.byteLength(e.name) + e.compressedSize;
      expect(readZipEntry(zip, e.name).equals(files[i].data)).toBe(true);
    }
    // The directory starts where the last entry ends, and the end record says so.
    expect(zip.readUInt32LE(zip.length - 22 + 16)).toBe(at);
    expect(zip.readUInt32LE(at)).toBe(SIG_CENTRAL);
    expect(zip.length).toBeLessThan(referenceZip(files).length / 3);
  });

  test('what the format cannot hold is refused before it is counted, and the archive of before it is whole', async () => {
    // The size is judged on what an entry takes in the archive: far over 4,000 bytes as it is, under it compressed.
    const writer = zipWriter({ maxBytes: 4000 });
    const first = await writer.deflatedEntry('a.html', TEXT);
    const taken = 30 + 6 + first[2].length;
    expect(taken).toBeLessThan(2000);
    expect(TEXT.length).toBeGreaterThan(4000);
    // Random bytes are held as they are: 30 + 5 + n. One byte past the room is refused, the last that fits is taken.
    const room = 4000 - taken - 35;
    await expect(writer.deflatedEntry('b.bin', crypto.randomBytes(room + 1))).rejects.toThrow('a ZIP holds 4 GB at most');
    await expect(writer.deflatedEntry('b.bin', crypto.randomBytes(room + 1))).rejects.toThrow(RangeError);
    const other = zipWriter({ maxBytes: 4000 });
    await other.deflatedEntry('a.html', TEXT);
    await expect(other.deflatedEntry('b.bin', crypto.randomBytes(room))).resolves.toHaveLength(3);
    await expect(writer.deflatedEntry('n'.repeat(65536), 'x')).rejects.toThrow('entry name too long for a ZIP');
    expect(writer.entries).toBe(1);
    const zip = Buffer.concat([...first, writer.end()]);
    expect(centralEntries(zip)).toHaveLength(1);
    expect(readZipEntry(zip, 'a.html').equals(TEXT)).toBe(true);
  });

  test('an entry of more than 4 GB is refused as it is: nothing is compressed for it', async () => {
    // 4 GB is not allocated here: a buffer that says it is that long.
    const deflate = jest.spyOn(zlib, 'deflateRaw');
    const huge = Buffer.alloc(0);
    Object.defineProperty(huge, 'length', { value: 0x100000000 });
    const writer = zipWriter();
    await expect(writer.deflatedEntry('huge.html', huge)).rejects.toThrow('a ZIP holds 4 GB at most');
    expect(deflate).not.toHaveBeenCalled();
    expect(writer.entries).toBe(0);
    // One of exactly 4 GB less a byte is the format's to hold: it is compressed, then judged on what it takes.
    const most = Buffer.alloc(0);
    Object.defineProperty(most, 'length', { value: 0xFFFFFFFF });
    deflate.mockImplementationOnce((input, options, done) => done(null, Buffer.alloc(10)));
    const parts = await writer.deflatedEntry('most.html', most);
    expect(parts[0].readUInt32LE(22)).toBe(0xFFFFFFFF);
    expect(parts[0].readUInt32LE(18)).toBe(10);
    // entry() refuses the same 4 GB.
    expect(() => zipWriter().entry('huge.html', huge)).toThrow('a ZIP holds 4 GB at most');
  });

  test('a compression that fails rejects as zlib does, and counts nothing', async () => {
    jest.spyOn(zlib, 'deflateRaw').mockImplementationOnce((input, options, done) => done(new Error('zlib said no')));
    const writer = zipWriter();
    await expect(writer.deflatedEntry('a.html', TEXT)).rejects.toThrow('zlib said no');
    expect(writer.entries).toBe(0);
    const zip = Buffer.concat([...await writer.deflatedEntry('a.html', TEXT), writer.end()]);
    expect(centralEntries(zip)).toMatchObject([{ name: 'a.html', localOffset: 0 }]);
  });

  test('a closed archive takes no compressed entry, whether closed before or while it was compressed', async () => {
    const closed = zipWriter();
    closed.end();
    const deflate = jest.spyOn(zlib, 'deflateRaw');
    await expect(closed.deflatedEntry('late.html', TEXT)).rejects.toThrow('the archive is closed');
    expect(deflate).not.toHaveBeenCalled();
    const writer = zipWriter();
    const pending = writer.deflatedEntry('late.html', TEXT);
    writer.end();
    await expect(pending).rejects.toThrow('the archive is closed');
    expect(writer.entries).toBe(0);
  });
});

// #1743: an entry whose bytes are raw DEFLATE already, as a report stored
// compressed is.
describe('zipWriter().deflatedBytesEntry(): an entry put in as the DEFLATE bytes it already is', () => {
  afterEach(() => jest.restoreAllMocks());
  const TEXT = Buffer.from(`<html><body>${'<tr><td>a check of a run</td><td class="pass">PASS</td></tr>\n'.repeat(3000)}</body></html>`, 'utf8');
  const PACKED = zlib.deflateRawSync(TEXT, { level: 1 });
  const about = { size: TEXT.length, crc: zlib.crc32(TEXT) };

  test('gives the header, the name and the bytes themselves: method 8, the size and the checksum it was given', () => {
    const writer = zipWriter();
    const parts = writer.deflatedBytesEntry('OTST_A.html', PACKED, about);
    expect(parts).toHaveLength(3);
    expect(parts[2]).toBe(PACKED);                               // the caller's buffer, not a copy
    expect(parts[1].toString('utf8')).toBe('OTST_A.html');
    expect([parts[0].readUInt32LE(0), parts[0].readUInt16LE(6), parts[0].readUInt16LE(8)]).toEqual([SIG_LOCAL, 0x0800, 8]);
    expect([parts[0].readUInt32LE(14), parts[0].readUInt32LE(18), parts[0].readUInt32LE(22)]).toEqual([about.crc, PACKED.length, TEXT.length]);
    expect(writer.entries).toBe(1);
    const zip = Buffer.concat([...parts, writer.end()]);
    expect(centralEntries(zip)).toEqual([{ name: 'OTST_A.html', flags: 0x0800, method: 8, compressedSize: PACKED.length, size: TEXT.length, localOffset: 0 }]);
    expect(readZipEntry(zip, 'OTST_A.html').equals(TEXT)).toBe(true);
    expect(zip.readUInt32LE(zip.readUInt32LE(zip.length - 22 + 16) + 16)).toBe(about.crc);
  });

  test('the archive is the one deflatedEntry() makes of the same file, byte for byte', async () => {
    const one = zipWriter();
    const two = zipWriter();
    const a = Buffer.concat([...one.deflatedBytesEntry('OTST_A.html', PACKED, about), one.end()]);
    const b = Buffer.concat([...await two.deflatedEntry('OTST_A.html', TEXT), two.end()]);
    expect(a.equals(b)).toBe(true);
  });

  test('nothing is compressed, inflated or summed for it', () => {
    const calls = ['deflateRaw', 'deflateRawSync', 'inflateRaw', 'inflateRawSync', 'gunzip', 'gunzipSync', 'crc32'].map((name) => jest.spyOn(zlib, name));
    const writer = zipWriter();
    writer.deflatedBytesEntry('a.html', PACKED, about);
    writer.end();
    for (const spy of calls) expect(spy).not.toHaveBeenCalled();
  });

  test('the size and the checksum are written as given: a reader of the archive is the one that checks them', () => {
    const writer = zipWriter();
    const parts = writer.deflatedBytesEntry('wrong.html', PACKED, { size: TEXT.length, crc: 7 });
    expect(parts[0].readUInt32LE(14)).toBe(7);
    // Zero is a size and a checksum like another: an entry of nothing.
    const empty = zlib.deflateRawSync(Buffer.alloc(0), { level: 1 });
    const other = zipWriter();
    const zip = Buffer.concat([...other.deflatedBytesEntry('empty.txt', empty, { size: 0, crc: 0 }), other.end()]);
    expect(readZipEntry(zip, 'empty.txt')).toHaveLength(0);
    // The largest the format writes.
    expect(writer.deflatedBytesEntry('most.html', PACKED, { size: 0xFFFFFFFF, crc: 0xFFFFFFFF })[0].readUInt32LE(22)).toBe(0xFFFFFFFF);
  });

  test('with the other entries in one archive: each is found where the directory says, and reads back', async () => {
    const writer = zipWriter();
    const json = Buffer.from(JSON.stringify({ list: Array.from({ length: 500 }, (_, i) => ({ check: i, status: 'pass' })) }));
    const parts = [
      ...writer.entry('one.txt', 'held as it is'),
      ...writer.deflatedBytesEntry('two.html', PACKED, about),
      ...await writer.deflatedEntry('three.json', json),
      ...writer.deflatedBytesEntry('four.json', zlib.deflateRawSync(json, { level: 1 }), { size: json.length, crc: zlib.crc32(json) }),
    ];
    const zip = Buffer.concat([...parts, writer.end()]);
    expect(centralEntries(zip).map((e) => [e.name, e.method])).toEqual([['one.txt', 0], ['two.html', 8], ['three.json', 8], ['four.json', 8]]);
    let at = 0;
    for (const e of centralEntries(zip)) {
      expect(e.localOffset).toBe(at);
      at += 30 + Buffer.byteLength(e.name) + e.compressedSize;
    }
    expect(readZipEntry(zip, 'one.txt').toString()).toBe('held as it is');
    expect(readZipEntry(zip, 'two.html').equals(TEXT)).toBe(true);
    expect(readZipEntry(zip, 'three.json').equals(json)).toBe(true);
    expect(readZipEntry(zip, 'four.json').equals(json)).toBe(true);
  });

  test('what is not DEFLATE bytes with their size and checksum is refused, and counts nothing', () => {
    const writer = zipWriter();
    expect(() => writer.deflatedBytesEntry('a.html', PACKED.toString('latin1'), about)).toThrow(TypeError);
    expect(() => writer.deflatedBytesEntry('a.html', null, about)).toThrow('deflatedBytesEntry expects the DEFLATE bytes as a Buffer');
    for (const wrong of [undefined, {}, { size: TEXT.length }, { crc: about.crc }, { size: -1, crc: 1 }, { size: 1.5, crc: 1 }, { size: 1, crc: -1 },
      { size: 0x100000000, crc: 1 }, { size: 1, crc: 0x100000000 }, { size: '10', crc: 1 }, { size: 10, crc: '1' }, { size: Number.NaN, crc: 1 }]) {
      expect(() => writer.deflatedBytesEntry('a.html', PACKED, wrong)).toThrow('deflatedBytesEntry expects the size and the CRC-32 of the entry');
      expect(() => writer.deflatedBytesEntry('a.html', PACKED, wrong)).toThrow(TypeError);
    }
    expect(writer.entries).toBe(0);
  });

  test('what the format cannot hold is refused before it is counted, on what the entry takes in the archive', () => {
    const writer = zipWriter({ maxBytes: 30 + 6 + PACKED.length });
    // One byte more than the room: refused, though its own size would be written.
    expect(() => zipWriter({ maxBytes: 30 + 6 + PACKED.length - 1 }).deflatedBytesEntry('a.html', PACKED, about)).toThrow(RangeError);
    expect(() => writer.deflatedBytesEntry('n'.repeat(65536), PACKED, about)).toThrow('entry name too long for a ZIP');
    expect(writer.entries).toBe(0);
    // Exactly the room: taken, whatever the size it inflates to.
    expect(writer.deflatedBytesEntry('a.html', PACKED, about)).toHaveLength(3);
    expect(TEXT.length).toBeGreaterThan(30 + 6 + PACKED.length);
    expect(() => writer.deflatedBytesEntry('b.html', PACKED, about)).toThrow('a ZIP holds 4 GB at most');
    expect(writer.entries).toBe(1);
  });

  test('a closed archive takes none', () => {
    const writer = zipWriter();
    writer.end();
    expect(() => writer.deflatedBytesEntry('late.html', PACKED, about)).toThrow('the archive is closed');
  });
});

describe('CRC-32', () => {
  test('the known value of "123456789"', () => {
    expect(crc32(Buffer.from('123456789'))).toBe(0xCBF43926);
    expect(tableCrc32(Buffer.from('123456789'))).toBe(0xCBF43926);
  });

  test("zlib's and the table's are the same on drawn bytes, and the former writer's", () => {
    for (const bytes of [0, 1, 2, 255, 256, 4097, 300000]) {
      const data = crypto.randomBytes(bytes);
      const value = crc32(data);
      expect(value).toBe(tableCrc32(data));
      expect(value).toBe(referenceCrc32(data));
      expect(value).toBeGreaterThanOrEqual(0);
      expect(Number.isInteger(value)).toBe(true);
    }
  });

  test("zlib's is the one taken where this Node has it", () => {
    const zlib = require('node:zlib');
    // Node 22.2 and later; the image and CI run Node 24.
    expect(typeof zlib.crc32).toBe('function');
    const spy = jest.spyOn(zlib, 'crc32');
    try {
      crc32(Buffer.from('abc'));
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });
});
