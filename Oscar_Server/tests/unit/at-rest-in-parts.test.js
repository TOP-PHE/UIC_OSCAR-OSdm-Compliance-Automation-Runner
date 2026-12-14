// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * utils/at-rest.js, a large file (#221): written and read a part at a time.
 * The file on disk is the one encryptBuffer() gives, so every reader reads
 * what either way wrote; its bytes are given only once the whole file has
 * passed the cipher's check; and the thread is left between two parts.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const at = require('../../src/utils/at-rest');

// Under data/artifacts: the only tree the writer accepts.
const SCRATCH = path.resolve(__dirname, '../../data/artifacts', `_in-parts-${crypto.randomBytes(6).toString('hex')}`);
const PART = at.PART_BYTES;

beforeAll(() => fs.mkdirSync(SCRATCH, { recursive: true }));
afterAll(() => fs.rmSync(SCRATCH, { recursive: true, force: true }));
afterEach(() => jest.restoreAllMocks());

const fileOf = (name) => path.join(SCRATCH, name);
// Bytes that differ from one place to the next, so a part at the wrong place shows.
function bytesOf(length) {
  const out = Buffer.allocUnsafe(length);
  for (let i = 0; i < length; i++) out[i] = (i * 31 + (i >> 8)) & 0xff;
  return out;
}

describe('a part is 1 MB', () => {
  test('the size above which a file is written a part at a time', () => {
    expect(PART).toBe(1024 * 1024);
  });
});

describe('a file written a part at a time', () => {
  test.each([
    ['one byte more than a part', PART + 1],
    ['two parts exactly', 2 * PART],
    ['three parts and a half', 3 * PART + PART / 2],
  ])('%s: the file decryptBuffer() reads, and both readers give its bytes', async (_what, length) => {
    const plain = bytesOf(length);
    const file = fileOf(`w-${length}`);
    await at.encryptToFileAsync(plain, file);
    const stored = fs.readFileSync(file);
    expect(stored.length).toBe(length + at.HEADER_LEN);
    expect(stored.subarray(0, at.MAGIC.length).equals(at.MAGIC)).toBe(true);
    expect(stored.includes(plain.subarray(0, 64))).toBe(false);
    expect(at.decryptBuffer(stored).equals(plain)).toBe(true);
    expect((await at.decryptFromFileInParts(file)).equals(plain)).toBe(true);
    expect((await at.decryptFromFileAsync(file)).equals(plain)).toBe(true);
  });

  test('the cipher is called once a part, on that part only', async () => {
    const update = jest.spyOn(crypto.Cipheriv.prototype, 'update');
    await at.encryptToFileAsync(bytesOf(2 * PART + 10), fileOf('w-calls'));
    expect(update.mock.calls.map(([piece]) => piece.length)).toEqual([PART, PART, 10]);
  });

  test('a file of a part or less is written in one call, as before', async () => {
    const open = jest.spyOn(fs.promises, 'open');
    const plain = bytesOf(PART);
    await at.encryptToFileAsync(plain, fileOf('w-small'));
    expect(open).not.toHaveBeenCalled();
    expect((await at.decryptFromFileAsync(fileOf('w-small'))).equals(plain)).toBe(true);
    // Text is written in one call too, whatever its length.
    const text = 'é'.repeat(PART);
    await at.encryptToFileAsync(text, fileOf('w-text'));
    expect(open).not.toHaveBeenCalled();
    expect((await at.decryptFromFileAsync(fileOf('w-text'))).toString('utf8')).toBe(text);
  });

  test('two files of the same bytes differ: each has its own IV', async () => {
    const plain = bytesOf(PART + 5);
    await at.encryptToFileAsync(plain, fileOf('w-iv-1'));
    await at.encryptToFileAsync(plain, fileOf('w-iv-2'));
    const one = fs.readFileSync(fileOf('w-iv-1'));
    const two = fs.readFileSync(fileOf('w-iv-2'));
    expect(one.subarray(6, 18).equals(two.subarray(6, 18))).toBe(false);
    expect(one.subarray(at.HEADER_LEN, at.HEADER_LEN + 64).equals(two.subarray(at.HEADER_LEN, at.HEADER_LEN + 64))).toBe(false);
  });

  test('the file takes its name once it is whole: a write that fails leaves no file and no temporary one', async () => {
    const file = fileOf('w-fails');
    const realOpen = fs.promises.open;
    let closed = 0;
    jest.spyOn(fs.promises, 'open').mockImplementation(async (...args) => {
      const handle = await realOpen.apply(fs.promises, args);
      let writes = 0;
      const realWrite = handle.write.bind(handle);
      const realClose = handle.close.bind(handle);
      handle.close = () => { closed++; return realClose(); };
      handle.write = async (...w) => {
        if (++writes === 3) throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
        return realWrite(...w);
      };
      return handle;
    });
    await expect(at.encryptToFileAsync(bytesOf(3 * PART), file)).rejects.toThrow('ENOSPC');
    expect(closed).toBe(1);
    expect(fs.existsSync(file)).toBe(false);
    expect(fs.readdirSync(SCRATCH).filter((name) => name.startsWith('w-fails'))).toEqual([]);
  });

  test('the file that was there stays until the new one is whole', async () => {
    const file = fileOf('w-replaced');
    const first = bytesOf(PART + 1);
    await at.encryptToFileAsync(first, file);
    jest.spyOn(crypto.Cipheriv.prototype, 'final').mockImplementation(() => { throw new Error('cipher failed'); });
    await expect(at.encryptToFileAsync(bytesOf(PART + 2), file)).rejects.toThrow('cipher failed');
    jest.restoreAllMocks();
    expect((await at.decryptFromFileInParts(file)).equals(first)).toBe(true);
  });

  test('a write that takes fewer bytes than given is finished', async () => {
    const file = fileOf('w-short-writes');
    const realOpen = fs.promises.open;
    jest.spyOn(fs.promises, 'open').mockImplementation(async (...args) => {
      const handle = await realOpen.apply(fs.promises, args);
      const realWrite = handle.write.bind(handle);
      // At most 300,000 bytes a call.
      handle.write = (buffer, offset, length, position) => realWrite(buffer, offset, Math.min(length, 300000), position);
      return handle;
    });
    const plain = bytesOf(PART + 12345);
    await at.encryptToFileAsync(plain, file);
    jest.restoreAllMocks();
    expect(at.decryptBuffer(fs.readFileSync(file)).equals(plain)).toBe(true);
  });

  test('the other requests are served while a large file is written', async () => {
    let turns = 0;
    let going = true;
    const turn = () => { if (going) { turns++; setImmediate(turn); } };
    setImmediate(turn);
    await at.encryptToFileAsync(bytesOf(6 * PART), fileOf('w-turns'));
    going = false;
    expect(turns).toBeGreaterThanOrEqual(6);
  });
});

describe('a file read a part at a time', () => {
  test.each([
    ['an empty file', 0],
    ['one byte', 1],
    ['a part exactly', PART],
    ['a part and a byte', PART + 1],
    ['two parts and a half', 2 * PART + PART / 2],
  ])('%s written in one call', async (_what, length) => {
    const plain = bytesOf(length);
    const file = fileOf(`r-${length}`);
    at.encryptToFile(plain, file);
    const read = await at.decryptFromFileInParts(file);
    expect(read.length).toBe(length);
    expect(read.equals(plain)).toBe(true);
  });

  test('the cipher is called once a part, through `timed`, and its check too', async () => {
    const plain = bytesOf(2 * PART + 7);
    const file = fileOf('r-timed');
    at.encryptToFile(plain, file);
    const realUpdate = crypto.Decipheriv.prototype.update;
    const realFinal = crypto.Decipheriv.prototype.final;
    let inside = false;
    let timedCalls = 0;
    let outside = 0;
    const sizes = [];
    jest.spyOn(crypto.Decipheriv.prototype, 'update').mockImplementation(function counted(piece, ...rest) {
      if (!inside) outside++;
      sizes.push(piece.length);
      return realUpdate.call(this, piece, ...rest);
    });
    jest.spyOn(crypto.Decipheriv.prototype, 'final').mockImplementation(function checked(...args) {
      if (!inside) outside++;
      sizes.push('check');
      return realFinal.apply(this, args);
    });
    const read = await at.decryptFromFileInParts(file, {
      timed: (fn) => {
        timedCalls++;
        inside = true;
        try { return fn(); } finally { inside = false; }
      },
    });
    expect(read.equals(plain)).toBe(true);
    expect(sizes).toEqual([PART, PART, 7, 'check']);
    expect(timedCalls).toBe(4);
    expect(outside).toBe(0);
  });

  test('a legacy plain file is read as it is, of any length', async () => {
    for (const length of [0, 5, at.HEADER_LEN, at.HEADER_LEN + 1, 2 * PART + 3]) {
      const plain = bytesOf(length);
      if (length >= 6) plain.write('{"a":1', 0);   // not the envelope's mark
      const file = fileOf(`r-plain-${length}`);
      fs.writeFileSync(file, plain);
      expect((await at.decryptFromFileInParts(file)).equals(plain)).toBe(true);
    }
  });

  test.each([
    ['its first byte after the header', at.HEADER_LEN],
    ['a byte of its second part', at.HEADER_LEN + PART + 100],
    ['its last byte', at.HEADER_LEN + 2 * PART + 9],
    ['a byte of its tag', 20],
    ['a byte of its IV', 8],
  ])('a file changed at %s gives an error, never bytes', async (_what, at_) => {
    const file = fileOf(`r-changed-${at_}`);
    at.encryptToFile(bytesOf(2 * PART + 10), file);
    const stored = fs.readFileSync(file);
    stored[at_] ^= 0x01;
    fs.writeFileSync(file, stored);
    let given = 'nothing';
    await expect(at.decryptFromFileInParts(file).then((bytes) => { given = bytes; })).rejects.toThrow();
    expect(given).toBe('nothing');
  });

  test('a file cut short gives an error: one that lost its end, and one that shrank while it was read', async () => {
    const file = fileOf('r-cut');
    at.encryptToFile(bytesOf(2 * PART + 10), file);
    fs.truncateSync(file, at.HEADER_LEN + PART + 5);
    await expect(at.decryptFromFileInParts(file)).rejects.toThrow();

    const shrinking = fileOf('r-shrinking');
    at.encryptToFile(bytesOf(2 * PART + 10), shrinking);
    const realOpen = fs.promises.open;
    jest.spyOn(fs.promises, 'open').mockImplementation(async (...args) => {
      const handle = await realOpen.apply(fs.promises, args);
      const realRead = handle.read.bind(handle);
      let reads = 0;
      handle.read = (...r) => (++reads === 3 ? Promise.resolve({ bytesRead: 0 }) : realRead(...r));
      return handle;
    });
    await expect(at.decryptFromFileInParts(shrinking)).rejects.toThrow('The file ended before its length: it changed while it was read.');
  });

  test('a file above `maxBytes` is not read: ETOOBIG, at the size exactly it is read', async () => {
    const file = fileOf('r-max');
    at.encryptToFile(bytesOf(1000), file);
    const size = 1000 + at.HEADER_LEN;
    const read = jest.spyOn(crypto.Decipheriv.prototype, 'update');
    const refusal = await at.decryptFromFileInParts(file, { maxBytes: size - 1 }).catch((err) => err);
    expect(refusal.code).toBe('ETOOBIG');
    expect(refusal.message).toBe(`The file holds ${size} bytes, more than the ${size - 1} that are read.`);
    expect(read).not.toHaveBeenCalled();
    expect((await at.decryptFromFileInParts(file, { maxBytes: size })).length).toBe(1000);
  });

  test('the file is closed whatever happens', async () => {
    const closed = [];
    const realOpen = fs.promises.open;
    jest.spyOn(fs.promises, 'open').mockImplementation(async (...args) => {
      const handle = await realOpen.apply(fs.promises, args);
      const realClose = handle.close.bind(handle);
      handle.close = () => { closed.push(args[0]); return realClose(); };
      return handle;
    });
    const good = fileOf('r-closed-good');
    const bad = fileOf('r-closed-bad');
    at.encryptToFile(bytesOf(PART + 1), good);
    at.encryptToFile(bytesOf(PART + 1), bad);
    const stored = fs.readFileSync(bad);
    stored[stored.length - 1] ^= 1;
    fs.writeFileSync(bad, stored);
    await at.decryptFromFileInParts(good);
    await at.decryptFromFileInParts(bad).catch(() => {});
    await at.decryptFromFileInParts(good, { maxBytes: 3 }).catch(() => {});
    expect(closed).toEqual([good, bad, good]);
  });

  test('the other requests are served while a large file is read', async () => {
    const file = fileOf('r-turns');
    at.encryptToFile(bytesOf(6 * PART), file);
    let turns = 0;
    let going = true;
    const turn = () => { if (going) { turns++; setImmediate(turn); } };
    setImmediate(turn);
    await at.decryptFromFileInParts(file);
    going = false;
    expect(turns).toBeGreaterThanOrEqual(6);
  });
});
