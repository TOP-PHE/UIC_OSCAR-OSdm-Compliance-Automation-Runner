// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

// #1235: the run's copy of the data file (GET /data/:filename with a run's
// secret) is made once per version of the data file, the Test Framework and
// the Test Data, then served from memory. Before, every run of a batch
// decrypted, parsed and rewrote the same file on the server's thread.

const fs = require('node:fs');
const path = require('node:path');
const request = require('supertest');
const { randomUUID: uuidv4 } = require('node:crypto');

jest.mock('../../src/worker/access-token');
process.env.PORT = '0';
const app = require('../../src/server');
const { run, colEncrypt } = require('../../src/db/db');
const { encryptToFile } = require('../../src/utils/at-rest');
const runSecrets = require('../../src/utils/runSecrets');
const metrics = require('../../src/utils/metrics');
const runDatafile = require('../../src/utils/runDatafile');

const DATAFILES_DIR = path.resolve(__dirname, '../../data/datafiles');
const made = [];

function seedCompany(name) {
  const id = uuidv4();
  const slug = `rdc-${name}-${id.slice(0, 8)}`;
  run('INSERT INTO companies (id, name, slug) VALUES (?, ?, ?)', [id, `${name} ${id}`, slug]);
  fs.mkdirSync(DATAFILES_DIR, { recursive: true });
  const filePath = path.join(DATAFILES_DIR, `${slug}-datafile.json`);
  made.push({ id, filePath });
  return { id, slug, filePath };
}

function storeDatafile(company, datafile) {
  encryptToFile(Buffer.from(JSON.stringify(datafile)), company.filePath);
}

function storeFramework(company, framework) {
  run('DELETE FROM test_frameworks WHERE company_id = ?', [company.id]);
  run('INSERT INTO test_frameworks (id, company_id, config) VALUES (?, ?, ?)', [uuidv4(), company.id, colEncrypt(JSON.stringify(framework))]);
}

// The run's copy, as a run of `company` reads it.
async function runCopy(company) {
  const runId = uuidv4();
  const secret = runSecrets.issue(runId, company.id);
  try {
    return await request(app).get(`/data/${company.slug}-datafile.json`)
      .set('X-OSCAR-Run-Id', runId)
      .set('X-OSCAR-Run-Secret', secret);
  } finally {
    runSecrets.revoke(runId);
  }
}

async function reads(from) {
  const text = await metrics.register.getSingleMetricAsString('oscar_run_datafile_reads_total');
  const m = new RegExp(`\\{use="copy",from="${from}"\\} (\\d+)`).exec(text);
  return m ? Number(m[1]) : 0;
}

beforeEach(() => runDatafile.forgetAll());

afterAll(() => {
  for (const c of made) {
    fs.rmSync(c.filePath, { force: true });
    run('DELETE FROM companies WHERE id = ?', [c.id]);
  }
});

describe('the run\'s copy of the data file, made once per version (#1235)', () => {
  test('the second run gets the same bytes, from memory', async () => {
    const c = seedCompany('same');
    storeFramework(c, { osdmVersion: '3.8.0', salesFlows: ['SALE'] });
    storeDatafile(c, { scenarios: [{ code: 'S1' }, { code: 'S2', osdmVersion: '3.6.0' }] });
    const fileBefore = await reads('file');
    const memoryBefore = await reads('memory');
    const first = await runCopy(c);
    const second = await runCopy(c);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.text).toBe(first.text);
    expect(first.body.scenarios[0].osdmVersion).toBe('3.8.0');
    expect(await reads('file')).toBe(fileBefore + 1);
    expect(await reads('memory')).toBe(memoryBefore + 1);
    // Made again from nothing, the same bytes.
    runDatafile.forgetAll();
    expect((await runCopy(c)).text).toBe(first.text);
  });

  test('a new data file, a new framework or a new train makes a new copy', async () => {
    const c = seedCompany('change');
    storeFramework(c, { osdmVersion: '3.8.0' });
    storeDatafile(c, { scenarios: [{ code: 'S1' }] });
    expect((await runCopy(c)).body.scenarios[0].osdmVersion).toBe('3.8.0');

    storeFramework(c, { osdmVersion: '3.7.0' });
    expect((await runCopy(c)).body.scenarios[0].osdmVersion).toBe('3.7.0');

    storeDatafile(c, { scenarios: [{ code: 'S1' }, { code: 'NEW' }] });
    expect((await runCopy(c)).body.scenarios.map((s) => s.code)).toEqual(['S1', 'NEW']);

    const fileBefore = await reads('file');
    run(`INSERT INTO test_resources (id, company_id, resource_type, label, data) VALUES (?, ?, 'TRAIN', 'T', ?)`,
      [uuidv4(), c.id, colEncrypt(JSON.stringify({ services: [] }))]);
    expect((await runCopy(c)).status).toBe(200);
    expect(await reads('file')).toBe(fileBefore + 1);
  });

  test('each company gets its own copy', async () => {
    const a = seedCompany('alpha');
    const b = seedCompany('beta');
    storeDatafile(a, { scenarios: [{ code: 'ONLY_A' }] });
    storeDatafile(b, { scenarios: [{ code: 'ONLY_B' }] });
    for (let i = 0; i < 2; i++) {
      expect((await runCopy(a)).body.scenarios.map((s) => s.code)).toEqual(['ONLY_A']);
      expect((await runCopy(b)).body.scenarios.map((s) => s.code)).toEqual(['ONLY_B']);
    }
  });

  test('a copy holding "{{" is still refused when it is kept', async () => {
    const c = seedCompany('template');
    storeFramework(c, { products: [{ code: '{{access_token}}' }] });
    storeDatafile(c, { scenarios: [{ code: 'A', offerOptionDiscovery: true }] });
    for (let i = 0; i < 2; i++) {
      const res = await runCopy(c);
      expect(res.status).toBe(409);
      expect(res.text).not.toContain('access_token');
    }
  });
});

describe('the runner\'s checks read the data file once per version (#1235)', () => {
  test('the parsed file is kept, frozen, shared, and read again once it changes', async () => {
    const c = seedCompany('checks');
    storeDatafile(c, { scenarios: [{ code: 'S1' }] });
    const [one, two] = await Promise.all([runDatafile.forChecks(c.filePath), runDatafile.forChecks(c.filePath)]);
    expect([one.from, two.from].sort()).toEqual(['file', 'memory']);
    expect(two.value).toBe(one.value);
    expect(Object.isFrozen(one.value.scenarios[0])).toBe(true);
    expect(() => { one.value.scenarios[0].code = 'CHANGED'; }).toThrow(TypeError);
    expect((await runDatafile.forChecks(c.filePath)).from).toBe('memory');

    storeDatafile(c, { scenarios: [{ code: 'S2' }] });
    const after = await runDatafile.forChecks(c.filePath);
    expect(after.from).toBe('file');
    expect(after.value.scenarios[0].code).toBe('S2');
  });

  test('a read under way is shared for the version it reads: a file changed meanwhile is read for itself', async () => {
    const c = seedCompany('changed-meanwhile');
    storeDatafile(c, { scenarios: [{ code: 'BEFORE' }] });
    // The first read has the file's bytes and is held there.
    const readFile = fs.promises.readFile.bind(fs.promises);
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    let reads = 0;
    const spy = jest.spyOn(fs.promises, 'readFile').mockImplementation(async (file, ...rest) => {
      const bytes = await readFile(file, ...rest);
      if (file !== c.filePath) return bytes;
      reads += 1;
      if (reads === 1) await held;
      return bytes;
    });
    try {
      const first = runDatafile.forChecks(c.filePath);
      while (reads === 0) await new Promise((resolve) => { setImmediate(resolve); });
      storeDatafile(c, { scenarios: [{ code: 'AFTER' }] });
      const second = await runDatafile.forChecks(c.filePath);
      expect(second.from).toBe('file');
      expect(second.value.scenarios[0].code).toBe('AFTER');
      release();
      expect((await first).value.scenarios[0].code).toBe('BEFORE');
      expect(reads).toBe(2);
      // The file of now is answered, whichever read ended last.
      const now = await runDatafile.forChecks(c.filePath);
      expect(now.value.scenarios[0].code).toBe('AFTER');
    } finally {
      release();
      spy.mockRestore();
    }
  });

  test('a file that cannot be read is tried again at the next run', async () => {
    const c = seedCompany('broken');
    fs.writeFileSync(c.filePath, 'not json');
    await expect(runDatafile.forChecks(c.filePath)).rejects.toThrow();
    storeDatafile(c, { scenarios: [{ code: 'FIXED' }] });
    expect((await runDatafile.forChecks(c.filePath)).value.scenarios[0].code).toBe('FIXED');
  });

  test('kept for at most MAX_ENTRIES companies, the least recent dropped first', () => {
    let makes = 0;
    const make = () => { makes += 1; return { body: Buffer.from('{}'), holdsTemplates: false }; };
    for (let i = 0; i <= runDatafile.MAX_ENTRIES; i++) runDatafile.runCopy(`company-${i}`, 'v1', make);
    expect(makes).toBe(runDatafile.MAX_ENTRIES + 1);
    expect(runDatafile.runCopy(`company-${runDatafile.MAX_ENTRIES}`, 'v1', make).from).toBe('memory');
    expect(runDatafile.runCopy('company-0', 'v1', make).from).toBe('file');
  });
});

// A data file is of the size its company gives it: what is kept of the data
// files has a size, not only a count (#221 review).
describe('what is kept of the data files has a size', () => {
  const MB = 1024 * 1024;
  // A data file of about `mb` megabytes of text.
  const datafileOf = (mb, code) => ({ scenarios: [{ code }], note: 'x'.repeat(Math.round(mb * MB)) });

  test('the room is 48 MB of data file text, for the parsed files and for the copies each', () => {
    expect(runDatafile.MAX_KEPT_CHARS).toBe(48 * MB);
    expect(runDatafile.stats()).toEqual({ checks: { entries: 0, chars: 0 }, copies: { entries: 0, chars: 0 } });
  });

  test('a parsed file is counted for the text it was parsed from, once, whoever reads it', async () => {
    const c = seedCompany('sized');
    storeDatafile(c, datafileOf(0.5, 'SIZED'));
    const text = JSON.stringify(datafileOf(0.5, 'SIZED')).length;
    const [first, second] = await Promise.all([runDatafile.forChecks(c.filePath), runDatafile.forChecks(c.filePath)]);
    // One of the two reads the file and the other takes what that one read. Which
    // of them it is follows the order the file system answered their two stats in.
    expect([first.from, second.from]).toEqual(expect.arrayContaining(['file', 'memory']));
    expect(second.value).toBe(first.value);
    expect(runDatafile.stats().checks).toEqual({ entries: 1, chars: text });
    expect((await runDatafile.forChecks(c.filePath)).from).toBe('memory');
    expect(runDatafile.stats().checks).toEqual({ entries: 1, chars: text });
    // A new version takes the place of the one before, it is not kept beside it.
    storeDatafile(c, datafileOf(0.25, 'SMALLER'));
    expect((await runDatafile.forChecks(c.filePath)).value.scenarios[0].code).toBe('SMALLER');
    expect(runDatafile.stats().checks).toEqual({ entries: 1, chars: JSON.stringify(datafileOf(0.25, 'SMALLER')).length });
  });

  test('parsed files past the room: the least recently read is read again, long before the count is reached', async () => {
    const companies = [];
    for (let i = 0; i < 9; i += 1) {
      const c = seedCompany(`room-${i}`);
      storeDatafile(c, datafileOf(5.5, `ROOM_${i}`));
      companies.push(c);
    }
    for (const c of companies) expect((await runDatafile.forChecks(c.filePath)).from).toBe('file');
    const { entries, chars } = runDatafile.stats().checks;
    expect(chars).toBeLessThanOrEqual(runDatafile.MAX_KEPT_CHARS);
    expect(entries).toBe(8);
    expect(entries).toBeLessThan(runDatafile.MAX_ENTRIES);
    expect((await runDatafile.forChecks(companies[8].filePath)).from).toBe('memory');
    expect((await runDatafile.forChecks(companies[1].filePath)).from).toBe('memory');
    expect((await runDatafile.forChecks(companies[0].filePath)).from).toBe('file');
  });

  test('a file over an eighth of the room is not kept: it is read at each use, and what is kept stays', async () => {
    const small = seedCompany('kept-small');
    storeDatafile(small, datafileOf(0.1, 'KEPT'));
    await runDatafile.forChecks(small.filePath);
    const before = runDatafile.stats().checks;
    const large = seedCompany('too-large');
    storeDatafile(large, datafileOf(6.5, 'LARGE'));
    const first = await runDatafile.forChecks(large.filePath);
    expect(first.from).toBe('file');
    expect(first.value.scenarios[0].code).toBe('LARGE');
    expect(Object.isFrozen(first.value)).toBe(true);
    expect((await runDatafile.forChecks(large.filePath)).from).toBe('file');
    expect(runDatafile.stats().checks).toEqual(before);
    expect((await runDatafile.forChecks(small.filePath)).from).toBe('memory');
  });

  test('a run\'s copy is counted for what its maker says, and for its JSON when it says nothing', () => {
    const copy = { body: Buffer.alloc(1000, 0x20), holdsTemplates: false };
    runDatafile.runCopy('sized-a', 'v1', () => copy, (made) => made.body.length);
    expect(runDatafile.stats().copies).toEqual({ entries: 1, chars: 1000 });
    runDatafile.runCopy('sized-b', 'v1', () => ({ text: 'abcd' }));
    expect(runDatafile.stats().copies).toEqual({ entries: 2, chars: 1000 + '{"text":"abcd"}'.length });
    // Asked again: the copy kept, and nothing counted twice.
    expect(runDatafile.runCopy('sized-a', 'v1', () => { throw new Error('made again'); }, () => 0).copy).toBe(copy);
    expect(runDatafile.stats().copies.chars).toBe(1000 + '{"text":"abcd"}'.length);
  });

  test('copies past the room: the least recently served is made again; one over an eighth of the room is made at each run', () => {
    let makes = 0;
    const make = (mb) => () => { makes += 1; return { body: Buffer.alloc(Math.round(mb * MB)), holdsTemplates: false }; };
    const sizeOf = (made) => made.body.length;
    for (let i = 0; i < 9; i += 1) runDatafile.runCopy(`room-${i}`, 'v1', make(5.5), sizeOf);
    expect(makes).toBe(9);
    expect(runDatafile.stats().copies.entries).toBe(8);
    expect(runDatafile.stats().copies.chars).toBeLessThanOrEqual(runDatafile.MAX_KEPT_CHARS);
    expect(runDatafile.runCopy('room-8', 'v1', make(5.5), sizeOf).from).toBe('memory');
    expect(runDatafile.runCopy('room-0', 'v1', make(5.5), sizeOf).from).toBe('file');
    makes = 0;
    expect(runDatafile.runCopy('large', 'v1', make(6.5), sizeOf).from).toBe('file');
    expect(runDatafile.runCopy('large', 'v1', make(6.5), sizeOf).from).toBe('file');
    expect(makes).toBe(2);
  });

  test('the copy a run is served is counted for the bytes it is served', async () => {
    const c = seedCompany('served');
    storeDatafile(c, { scenarios: [{ code: 'SERVED' }] });
    const served = await runCopy(c);
    expect(served.status).toBe(200);
    expect(runDatafile.stats().copies).toEqual({ entries: 1, chars: Buffer.byteLength(served.text) });
  });
});

describe('the copy of a run carries the listed systemInfoParameters only', () => {
  test('other keys, and values that are not ids, are left out; the stored file is not changed', async () => {
    const c = seedCompany('sysinfo');
    const stored = { scenarios: [{ code: 'S1' }], systemInfoParameters: { coachId: 'C-1', productId: { a: 1 }, api_base: 'https://elsewhere.example', __intrusionTag: 't' } };
    storeDatafile(c, stored);
    const withoutFramework = await runCopy(c);
    expect(withoutFramework.status).toBe(200);
    expect(withoutFramework.body.systemInfoParameters).toEqual({ coachId: 'C-1' });
    storeFramework(c, { osdmVersion: '3.8.0' });
    const withFramework = await runCopy(c);
    expect(withFramework.body.systemInfoParameters).toEqual({ coachId: 'C-1' });
    expect(withFramework.body.scenarios[0].osdmVersion).toBe('3.8.0');
    const { decryptFromFile } = require('../../src/utils/at-rest');
    expect(JSON.parse(decryptFromFile(c.filePath).toString('utf8'))).toEqual(stored);
  });

  test('a file with the listed keys only is served as it is stored', async () => {
    const c = seedCompany('sysinfo-plain');
    const stored = { scenarios: [{ code: 'S1' }], systemInfoParameters: { coachId: null, productId: null } };
    storeDatafile(c, stored);
    expect((await runCopy(c)).text).toBe(JSON.stringify(stored));
  });
});
