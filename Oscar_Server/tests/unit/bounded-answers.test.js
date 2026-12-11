// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * The server reads an answer whose size it does not choose up to a size: a
 * token endpoint, an OSDM API, an AI service or the simulator answering
 * without end is cut off, and the server keeps running. A real local server
 * streams the answer.
 *
 * One module does that reading, utils/boundedBody.js (M5 of the #221
 * review): readBody() for a whole answer (a longer one is an error),
 * readStart() for the start of one. No service holds a reader of its own.
 */

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');

const { readBody, readStart } = require('../../src/utils/boundedBody');
const { osdmGet, MAX_OSDM_ANSWER_BYTES } = require('../../src/utils/osdm-client');
const { fetchToken } = require('../../src/worker/auth-profiles');

const quiet = { info() {}, error() {}, warn() {}, debug() {} };
const KB = 1024;
const MB = 1024 * 1024;
const SRC = path.join(__dirname, '..', '..', 'src');

let server;
let base;
let sent;

// Streams `size` bytes of a JSON string, 64 KB a write, and stops when the
// client goes away. `sent` counts what was written.
function stream(res, size) {
  const chunk = Buffer.alloc(64 * 1024, 'a');
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.write('{"access_token":"');
  sent = 0;
  const more = () => {
    while (sent < size) {
      sent += chunk.length;
      if (!res.write(chunk)) return res.once('drain', more);
    }
    res.end('"}');
  };
  res.on('close', () => { sent = Math.min(sent, size); });
  more();
}

// A JSON object of exactly `size` bytes, sent at once.
function exact(res, size) {
  sent = size;
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(`{"a":"${'x'.repeat(size - 8)}"}`);
}

// What the stand-in for the simulator answers to /<kind>/healthz.
const HEALTH = {
  'sim-endless': (res) => stream(res, 64 * MB),
  'sim-exact': (res) => exact(res, 256 * KB),
  'sim-over': (res) => exact(res, 256 * KB + 1),
  // An answer that breaks off: 1,000 bytes announced, six sent.
  'sim-broken': (res) => {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': '1000' });
    res.write('{"a":"');
    setTimeout(() => res.destroy(), 20);
  },
};

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const health = HEALTH[url.pathname.split('/')[1]];
    if (health && url.pathname.endsWith('/healthz')) return health(res);
    if (url.searchParams.has('exact')) return exact(res, Number(url.searchParams.get('exact')));
    return stream(res, Number(url.searchParams.get('size')));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
});

describe('readBody()', () => {
  const answer = (text) => new Response(text);

  test('reads an answer within the size', async () => {
    expect(await readBody(answer('{"a":1}'), 100)).toBe('{"a":1}');
  });

  test('an answer of exactly the size is read', async () => {
    expect(await readBody(answer('x'.repeat(10)), 10)).toBe('x'.repeat(10));
  });

  test('a longer answer throws ANSWER_TOO_LARGE', async () => {
    await expect(readBody(answer('x'.repeat(11)), 10)).rejects.toMatchObject({ code: 'ANSWER_TOO_LARGE' });
  });

  test('no body reads as empty', async () => {
    expect(await readBody({ body: null }, 10)).toBe('');
  });

  test('an answer without a stream is read through text(), within the size', async () => {
    expect(await readBody({ text: async () => 'abc' }, 10)).toBe('abc');
    await expect(readBody({ text: async () => 'x'.repeat(11) }, 10)).rejects.toMatchObject({ code: 'ANSWER_TOO_LARGE' });
  });

  test('its size is counted in bytes too', async () => {
    const euro = String.fromCodePoint(0x20AC);        // three bytes in UTF-8
    expect(await readBody({ text: async () => euro.repeat(4) }, 12)).toBe(euro.repeat(4));
    await expect(readBody({ text: async () => euro.repeat(4) }, 11)).rejects.toMatchObject({ code: 'ANSWER_TOO_LARGE' });
  });
});

describe('readStart()', () => {
  const answer = (text) => new Response(text);

  test('an answer within the size is read whole', async () => {
    expect(await readStart(answer('{"a":1}'), 100)).toBe('{"a":1}');
  });

  test('an answer of exactly the size is read whole', async () => {
    expect(await readStart(answer('x'.repeat(10)), 10)).toBe('x'.repeat(10));
  });

  test('a longer answer gives its first bytes, and no error', async () => {
    expect(await readStart(answer('0123456789abc'), 10)).toBe('0123456789');
  });

  test('the size is counted in bytes', async () => {
    const euro = String.fromCodePoint(0x20AC);        // three bytes in UTF-8
    expect(await readStart(answer(euro.repeat(4)), 6)).toBe(euro.repeat(2));
    await expect(readBody(answer(euro.repeat(4)), 11)).rejects.toMatchObject({ code: 'ANSWER_TOO_LARGE' });
    expect(await readBody(answer(euro.repeat(4)), 12)).toBe(euro.repeat(4));
  });

  test('no body reads as empty', async () => {
    expect(await readStart({ body: null }, 10)).toBe('');
  });

  test('an answer without a stream is its text(), cut the same way', async () => {
    expect(await readStart({ text: async () => 'abc' }, 10)).toBe('abc');
    expect(await readStart({ text: async () => 'x'.repeat(11) }, 10)).toBe('x'.repeat(10));
  });

  test('a longer answer is not read to its end', async () => {
    const res = await fetch(`${base}/any?size=${64 * MB}`);
    const text = await readStart(res, 1000);
    expect(Buffer.byteLength(text)).toBe(1000);
    expect(text.startsWith('{"access_token":"aaa')).toBe(true);
    expect(sent).toBeLessThan(16 * MB);
  });
});

describe('an answer that comes in pieces', () => {
  // An answer whose stream gives `bytes` in pieces of the given sizes, in
  // turn. `seen` says what was done with the reader.
  function inPieces(text, sizes, { failAt = 0 } = {}) {
    const bytes = Buffer.from(text);
    const seen = { reads: 0, cancelled: false, readsAfterCancel: 0 };
    let at = 0;
    let turn = 0;
    const reader = {
      async read() {
        seen.reads += 1;
        if (seen.cancelled) seen.readsAfterCancel += 1;
        if (seen.reads === failAt) throw Object.assign(new Error('the connection was reset'), { code: 'ECONNRESET' });
        if (at >= bytes.length) return { done: true, value: undefined };
        const value = new Uint8Array(bytes.subarray(at, at + sizes[turn % sizes.length]));
        turn += 1;
        at += value.length;
        return { done: false, value };
      },
      async cancel() { seen.cancelled = true; },
    };
    return { res: { body: { getReader: () => reader } }, seen };
  }
  const TEN = '0123456789';
  const PIECES = [[100], [1], [3], [10], [9, 1], [4, 6], [6, 4], [2, 3, 5]];

  test.each(PIECES)('an answer of exactly the size is read whole, in pieces of %j', async (...sizes) => {
    for (const read of [readBody, readStart]) {
      const { res, seen } = inPieces(TEN, sizes);
      expect(await read(res, 10)).toBe(TEN);
      expect(seen.cancelled).toBe(false);
    }
  });

  test.each(PIECES)('one byte more is too large for readBody(), in pieces of %j', async (...sizes) => {
    const { res, seen } = inPieces(`${TEN}!`, sizes);
    await expect(readBody(res, 10)).rejects.toMatchObject({ code: 'ANSWER_TOO_LARGE', message: expect.stringContaining('larger than') });
    expect(seen).toMatchObject({ cancelled: true, readsAfterCancel: 0 });
  });

  test.each(PIECES)('readStart() gives the first bytes of a longer answer, in pieces of %j', async (...sizes) => {
    const { res, seen } = inPieces(`${TEN}and the rest, which is not kept`, sizes);
    expect(await readStart(res, 10)).toBe(TEN);
    expect(seen).toMatchObject({ cancelled: true, readsAfterCancel: 0 });
  });

  test('nothing is read past the piece that crosses the size', async () => {
    const long = 'x'.repeat(1000);
    for (const read of [(res) => readBody(res, 10).catch(() => 'too large'), (res) => readStart(res, 10)]) {
      const { res, seen } = inPieces(long, [4]);
      await read(res);
      expect(seen.reads).toBe(3);                    // 4 + 4, then the piece that crosses
    }
  });

  test('a size of nothing reads nothing of an answer', async () => {
    const { res, seen } = inPieces(TEN, [4]);
    expect(await readStart(res, 0)).toBe('');
    expect(seen).toMatchObject({ reads: 1, cancelled: true });
    await expect(readBody(inPieces(TEN, [4]).res, 0)).rejects.toMatchObject({ code: 'ANSWER_TOO_LARGE' });
    expect(await readBody(inPieces('', [4]).res, 0)).toBe('');
  });

  test('a stream that cannot be cancelled changes nothing', async () => {
    const stuck = () => {
      const { res } = inPieces(`${TEN}and more`, [4]);
      const reader = res.body.getReader();
      reader.cancel = async () => { throw new Error('the stream is locked'); };
      return res;
    };
    await expect(readBody(stuck(), 10)).rejects.toMatchObject({ code: 'ANSWER_TOO_LARGE' });
    expect(await readStart(stuck(), 10)).toBe(TEN);
  });

  test('a read that fails is the caller\'s own error, not a size', async () => {
    for (const read of [readBody, readStart]) {
      await expect(read(inPieces(TEN, [4], { failAt: 1 }).res, 100)).rejects.toMatchObject({ code: 'ECONNRESET' });
      await expect(read(inPieces(TEN, [4], { failAt: 3 }).res, 100)).rejects.toMatchObject({ code: 'ECONNRESET' });
    }
  });

  test('the error says the size in KB', async () => {
    await expect(readBody(inPieces('x'.repeat(5000), [512]).res, 4096)).rejects.toThrow('The answer is larger than 4 KB; OSCAR does not read it.');
  });
});

describe('a provider answering without end', () => {
  test('a token answer over 1 MB fails with a plain reason, and is not read to its end', async () => {
    const ctx = { tokenUrl: `${base}/token?size=${64 * MB}`, clientId: 'id', clientSecret: 's', scope: '' };
    await expect(fetchToken('oauth2_post', ctx, quiet)).rejects.toThrow(/larger than 1024 KB/);
    expect(sent).toBeLessThan(16 * MB);
  });

  test('a token answer within the size still works', async () => {
    const ctx = { tokenUrl: `${base}/token?size=${64 * 1024}`, clientId: 'id', clientSecret: 's', scope: '' };
    await expect(fetchToken('oauth2_post', ctx, quiet)).resolves.toBeTruthy();
  });

  test('an OSDM answer over the limit throws instead of filling the memory', async () => {
    await expect(osdmGet(base, `places?size=${MAX_OSDM_ANSWER_BYTES + 4 * MB}`, 'token'))
      .rejects.toMatchObject({ code: 'ANSWER_TOO_LARGE' });
  });

  test('an OSDM answer within the limit is read', async () => {
    const r = await osdmGet(base, `places?size=${MB}`, 'token');
    expect(r.ok).toBe(true);
    expect(r.text.length).toBeGreaterThan(MB);
  });
});

describe('the simulator answering OSCAR without end', () => {
  const { run } = require('../../src/db/db');
  const S = require('../../src/services/simulatorAdmin');
  const at = (kind) => run(
    `INSERT INTO server_config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    [S.URL_KEY, `${base}/${kind}`]
  );
  afterAll(() => run('DELETE FROM server_config WHERE key = ?', [S.URL_KEY]));

  test('an answer over 256 KB is refused in the simulator\'s words, and is not read to its end', async () => {
    at('sim-endless');
    await expect(S.health()).rejects.toMatchObject({ status: 502, detail: 'The simulator answered with more than 256 KB.' });
    expect(sent).toBeLessThan(16 * MB);
  });

  test('an answer of exactly 256 KB is read', async () => {
    at('sim-exact');
    const body = await S.health();
    expect(body.a).toHaveLength(256 * KB - 8);
  });

  test('one byte more is refused', async () => {
    at('sim-over');
    await expect(S.health()).rejects.toMatchObject({ status: 502, detail: 'The simulator answered with more than 256 KB.' });
  });

  test('an answer that breaks off is "could not be reached", never a size', async () => {
    at('sim-broken');
    const failure = await S.health().catch((err) => err);
    expect(failure).toBeInstanceOf(S.SimulatorError);
    expect(failure.status).toBe(502);
    expect(failure.detail).toMatch(/^The simulator could not be reached/);
    expect(failure.detail).not.toContain('256 KB');
  });
});

describe('an AI service answering without end', () => {
  const { callModel, MAX_ANSWER_BYTES } = require('../../src/services/aiConnector');
  const config = { connector: 'anthropic', baseUrl: 'http://127.0.0.1', model: 'm', apiKey: 'k'.repeat(40) };
  const ask = (query) => callModel(config, { url: `${base}/v1/messages?${query}`, headers: {}, body: {} });

  test('an answer over 256 KB is said so, and is not read to its end', async () => {
    expect(MAX_ANSWER_BYTES).toBe(256 * KB);
    expect(await ask(`size=${64 * MB}`)).toEqual({ ok: false, error: 'The AI service sent an answer larger than 256 KB.' });
    expect(sent).toBeLessThan(16 * MB);
  });

  test('an answer of exactly 256 KB is read: what is wrong with it is its shape, not its size', async () => {
    const got = await ask(`exact=${256 * KB}`);
    expect(got.ok).toBe(false);
    expect(got.error).toContain('not in the shape');
  });

  test('one byte more is too large', async () => {
    expect((await ask(`exact=${256 * KB + 1}`)).error).toBe('The AI service sent an answer larger than 256 KB.');
  });
});

describe('one bounded reading in the server', () => {
  // Every .js file of src/, by its path from src/ with forward slashes.
  function sources(dir = SRC, found = {}) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) sources(full, found);
      else if (entry.name.endsWith('.js')) found[path.relative(SRC, full).split(path.sep).join('/')] = fs.readFileSync(full, 'utf8');
    }
    return found;
  }
  // A file's code without its comments, so that a word in a sentence is not a call.
  const code = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((line) => !/^\s*\/\//.test(line)).join('\n');
  const files = Object.entries(sources()).map(([name, text]) => [name, code(text)]);

  test('no other file reads the stream of an answer', () => {
    const readers = files.filter(([, text]) => text.includes('getReader(')).map(([name]) => name);
    expect(readers).toEqual(['utils/boundedBody.js']);
  });

  test('every file that sends a request reads its answer through it', () => {
    // The one call whose answer is OSCAR's own: Alertmanager's reload, on
    // OSCAR's network. (A run pod's calls go to the OSCAR server through
    // `fetchImpl`, and src/run-pod/ requires nothing of the server.)
    const OWN_SERVICE = ['utils/alertmanagerConfig.js'];
    const senders = files.filter(([, text]) => /(^|[^.\w])fetch\(/.test(text)).map(([name]) => name);
    expect(senders).toEqual(expect.arrayContaining([
      'services/aiConnector.js', 'services/credentialTest.js', 'services/simulatorAdmin.js',
      'utils/osdm-client.js', 'worker/auth-profiles.js', 'api/routes/company-test-resources.js',
    ]));
    const withoutIt = senders.filter((name) => !/require\('[./]+\/(utils\/)?boundedBody'\)/.test(Object.fromEntries(files)[name]));
    expect(withoutIt).toEqual(OWN_SERVICE);
  });

  test('no service keeps a reader or an error code of its own', () => {
    const own = files.filter(([name, text]) => name !== 'utils/boundedBody.js' && /readCapped|AI_ANSWER_TOO_LARGE|function readBody|function readStart/.test(text));
    expect(own.map(([name]) => name)).toEqual([]);
  });

  test('the test of saved credentials reads the start of the answer; the two others the whole of it', () => {
    const uses = (name, call) => Object.fromEntries(files)[name].includes(call);
    expect(uses('services/credentialTest.js', 'await readStart(res, MAX_ANSWER_BYTES)')).toBe(true);
    expect(uses('services/credentialTest.js', 'readBody(')).toBe(false);
    expect(uses('services/aiConnector.js', 'await readBody(res, MAX_ANSWER_BYTES)')).toBe(true);
    expect(uses('services/simulatorAdmin.js', 'await readBody(res, MAX_ANSWER_BYTES)')).toBe(true);
  });
});
