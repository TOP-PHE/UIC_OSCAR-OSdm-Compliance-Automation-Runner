// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * zip.test.js — unit tests for the hand-rolled store-mode ZIP writer (#405).
 * Validates the archive structure (signatures, central directory, EOCD) and
 * the CRC-32 (cross-checked against zlib.crc32 where available).
 */

const crypto = require('node:crypto');
const { buildZip, zipWriter, readZipEntry, crc32, tableCrc32, MAX_ENTRIES } = require('../../src/utils/zip');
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
    // Node 22.2 and later; the image and CI run a later 22.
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
