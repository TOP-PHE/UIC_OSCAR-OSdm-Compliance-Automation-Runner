// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * The result files a run sends to the server (utils/runResults.js, #1130):
 * kept compressed and encrypted in a folder the server owns (#1743), one file
 * per name, within a run's limits, which are on what the run sent.
 */

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, randomBytes } = require('node:crypto');
const zlib = require('node:zlib');
const R = require('../../src/utils/runResults');
const atRest = require('../../src/utils/at-rest');
const { isEncryptedBuffer } = atRest;

const ARTIFACTS_DIR = path.resolve(__dirname, '../../data/artifacts');
const runs = [];
function newRun() {
  const id = randomUUID();
  runs.push(id);
  return id;
}
afterAll(() => {
  for (const id of runs) fs.rmSync(path.join(ARTIFACTS_DIR, id), { recursive: true, force: true });
});

describe('result file names', () => {
  test.each([
    '20261107_uic-zeta_1a2b3c4d_SIM_SALE_1ADT_312_Report.html',
    '20261107_uic-zeta_1a2b3c4d_Report.html',
    '.bru_results_1a2b3c4d.json',
    '.report_tmp.json',
  ])('%s is a result file', (name) => {
    expect(R.resultNameProblem(name)).toBeNull();
  });

  test.each([
    '', '.', '..', '../oscar.db', 'a/b.json', 'a\\b.json', '..json', 'a..b.json',
    'report.html.exe', 'report', 'oscar.db', '.bru_results.json\0', 7, null,
  ])('%p is not', (name) => {
    expect(R.resultNameProblem(name)).not.toBeNull();
  });
});

describe('keeping a run\'s result files', () => {
  test('a file is kept encrypted, listed and read back as it was sent', async () => {
    const runId = newRun();
    const content = Buffer.from('{"results":[]}');
    await R.storeRunResult(runId, '.bru_results_1a2b3c4d.json', content);
    expect(await R.listRunResults(runId)).toEqual(['.bru_results_1a2b3c4d.json']);
    const onDisk = fs.readFileSync(path.join(ARTIFACTS_DIR, runId, 'incoming', '.bru_results_1a2b3c4d.json'));
    expect(isEncryptedBuffer(onDisk)).toBe(true);
    expect((await R.readRunResult(runId, '.bru_results_1a2b3c4d.json')).equals(content)).toBe(true);
  });

  test('a file is read back a part at a time, up to the size of a result file (#221)', async () => {
    const runId = newRun();
    const name = '.bru_results_1a2b3c4d.json';
    // More than a part: the file is written, then read, a part at a time.
    // Bytes that do not compress, so the file is stored as it is (#1743).
    const content = randomBytes(2 * 1024 * 1024 + 17);
    await R.storeRunResult(runId, name, content);
    expect((await R.readRunResult(runId, name)).equals(content)).toBe(true);
    // A file of more than a result file holds, without its bytes: its size is all that is looked at.
    fs.truncateSync(path.join(ARTIFACTS_DIR, runId, 'incoming', name), R.MAX_RESULT_BYTES + 35);
    await expect(R.readRunResult(runId, name)).rejects.toMatchObject({ code: 'ETOOBIG' });
  });

  test('the call that takes a result file keeps the body it was given, not a copy of it (#221)', () => {
    // The handler is in src/runCalls.js since #1728.
    const calls = fs.readFileSync(path.resolve(__dirname, '../../src/runCalls.js'), 'utf8');
    const from = calls.indexOf('const storeRunResultHandler =');
    const to = calls.indexOf('function internalRunCaller(');
    expect(from).toBeGreaterThan(-1);
    expect(to).toBeGreaterThan(from);
    const handler = calls.slice(from, to);
    expect(handler).toContain('const content = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);');
    expect(handler).not.toMatch(/Buffer\.from\(req\.body\)|Buffer\.concat/);
  });

  test('a name is sent once', async () => {
    const runId = newRun();
    await R.storeRunResult(runId, 'a_Report.html', Buffer.from('<html>1</html>'));
    await expect(R.storeRunResult(runId, 'a_Report.html', Buffer.from('<html>2</html>')))
      .rejects.toMatchObject({ status: 409 });
    expect((await R.readRunResult(runId, 'a_Report.html')).toString()).toBe('<html>1</html>');
  });

  test('a run sends at most so many files', async () => {
    const runId = newRun();
    for (let i = 0; i < R.MAX_RESULT_FILES; i++) await R.storeRunResult(runId, `f${i}_Report.html`, Buffer.from('x'));
    await expect(R.storeRunResult(runId, 'one_more_Report.html', Buffer.from('x'))).rejects.toMatchObject({ status: 413 });
  });

  // #1462: the count is read, then the file written; together, each read the same count.
  test('the limits hold for files that arrive together: one file of a run at a time', async () => {
    const runId = newRun();
    const sent = await Promise.allSettled(
      Array.from({ length: R.MAX_RESULT_FILES + 30 }, (_, i) => R.storeRunResult(runId, `p${i}_Report.html`, Buffer.from('x'))));
    expect(sent.filter((s) => s.status === 'fulfilled')).toHaveLength(R.MAX_RESULT_FILES);
    expect(sent.filter((s) => s.status === 'rejected').every((s) => s.reason.status === 413)).toBe(true);
    expect(await R.listRunResults(runId)).toHaveLength(R.MAX_RESULT_FILES);
    // The same name twice at once: kept once, refused once.
    const other = newRun();
    const twice = await Promise.allSettled([1, 2].map(() => R.storeRunResult(other, 'same_Report.html', Buffer.from('x'))));
    expect(twice.map((s) => s.status).sort()).toEqual(['fulfilled', 'rejected']);
    // A refused file does not stop the next one of the run.
    await expect(R.storeRunResult(other, 'next_Report.html', Buffer.from('x'))).resolves.toBeUndefined();
  });

  test('a bad name, an empty file, a body that is not bytes and a bad run id are refused', async () => {
    const runId = newRun();
    await expect(R.storeRunResult(runId, '../oscar.db', Buffer.from('x'))).rejects.toMatchObject({ status: 400 });
    await expect(R.storeRunResult(runId, 'a_Report.html', Buffer.alloc(0))).rejects.toMatchObject({ status: 400 });
    await expect(R.storeRunResult(runId, 'a_Report.html', { not: 'bytes' })).rejects.toMatchObject({ status: 400 });
    await expect(R.storeRunResult('../x', 'a_Report.html', Buffer.from('x'))).rejects.toMatchObject({ status: 400 });
    expect(await R.listRunResults(runId)).toEqual([]);
  });

  test('a file over the limit is refused before anything is written', async () => {
    const runId = newRun();
    const big = { length: R.MAX_RESULT_BYTES + 1 };
    Object.setPrototypeOf(big, Buffer.prototype);           // a Buffer by type, without 100 MB of memory
    await expect(R.storeRunResult(runId, 'big_Report.html', big)).rejects.toMatchObject({ status: 413 });
    expect(fs.existsSync(path.join(ARTIFACTS_DIR, runId, 'incoming'))).toBe(false);
  });

  // #1743: a file a run sent is kept compressed like every report file.
  describe('a file is kept compressed, and a run\'s limits are on what it sent', () => {
    const MB = 1024 * 1024;
    const incoming = (runId, name) => path.join(ARTIFACTS_DIR, runId, 'incoming', name);
    const report = Buffer.from(`<html>${'<tr><td>a check of a run</td><td class="pass">PASS</td></tr>\n'.repeat(4000)}</html>`);
    afterEach(() => jest.restoreAllMocks());

    // A file kept in the folder without its megabytes: one stored compressed
    // that states `bytes`, or one stored as it is of that many bytes.
    async function kept(runId, name, bytes, form) {
      fs.mkdirSync(path.join(ARTIFACTS_DIR, runId, 'incoming'), { recursive: true });
      if (form === 'compressed') return atRest.encryptCompressedToFileAsync(zlib.gzipSync(Buffer.from('x'), { level: 1 }), bytes, incoming(runId, name));
      fs.writeFileSync(incoming(runId, name), atRest.encryptBuffer(Buffer.from('x')));
      return fs.truncateSync(incoming(runId, name), bytes + atRest.HEADER_LEN);
    }

    test('a report is stored compressed then encrypted, and read back as it was sent', async () => {
      const runId = newRun();
      await R.storeRunResult(runId, 'a_Report.html', report);
      const onDisk = fs.readFileSync(incoming(runId, 'a_Report.html'));
      expect(onDisk.subarray(0, 6).toString('latin1')).toBe('OSCARZ');
      expect(onDisk.readUInt32LE(atRest.HEADER_LEN)).toBe(report.length);
      expect(onDisk.length).toBeLessThan(report.length / 8);
      expect(onDisk.includes(Buffer.from('a check of a run'))).toBe(false);
      expect((await R.readRunResult(runId, 'a_Report.html')).equals(report)).toBe(true);
      // Nothing is left beside it.
      expect(fs.readdirSync(path.join(ARTIFACTS_DIR, runId, 'incoming'))).toEqual(['a_Report.html']);
    });

    test('a file that compression does not make smaller is stored as it is', async () => {
      const runId = newRun();
      const bytes = randomBytes(4096);
      await R.storeRunResult(runId, 'a_Report.html', bytes);
      const onDisk = fs.readFileSync(incoming(runId, 'a_Report.html'));
      expect(onDisk.subarray(0, 6).toString('latin1')).toBe('OSCAR1');
      expect(onDisk.length).toBe(bytes.length + atRest.HEADER_LEN);
      expect((await R.readRunResult(runId, 'a_Report.html')).equals(bytes)).toBe(true);
    });

    test.each(['compressed', 'as it is'])('the bytes of a run are those it sent: a file kept %s counts for what it held, and the header of before', async (form) => {
      const runId = newRun();
      // Two files of 100 MB less ten bytes together, each counted with the 34 bytes of a file stored as it is.
      await kept(runId, 'one_Report.html', 100 * MB - atRest.HEADER_LEN, form);
      await kept(runId, 'two_Report.html', 100 * MB - atRest.HEADER_LEN - 10, form);
      await expect(R.storeRunResult(runId, 'three_Report.html', Buffer.alloc(11, 0x61))).rejects.toMatchObject({ status: 413, message: `A run's result files hold at most ${R.MAX_RUN_RESULT_BYTES} bytes together.` });
      expect(fs.existsSync(incoming(runId, 'three_Report.html'))).toBe(false);
      await expect(R.storeRunResult(runId, 'three_Report.html', Buffer.alloc(10, 0x61))).resolves.toBeUndefined();
      expect(await R.listRunResults(runId)).toEqual(['one_Report.html', 'three_Report.html', 'two_Report.html']);
    });

    test('what a compressed file takes on the disk is not what it counts for', async () => {
      const runId = newRun();
      // 60 MB of text is some kilobytes once stored: the fourth such file is over what a run sends.
      const text = Buffer.alloc(60 * MB, 'a check of a run ');
      for (const name of ['one', 'two', 'three']) await R.storeRunResult(runId, `${name}_Report.html`, text);
      const onDisk = ['one', 'two', 'three'].reduce((sum, name) => sum + fs.statSync(incoming(runId, `${name}_Report.html`)).size, 0);
      expect(onDisk).toBeLessThan(3 * MB);
      await expect(R.storeRunResult(runId, 'four_Report.html', text)).rejects.toMatchObject({ status: 413 });
      expect(await R.listRunResults(runId)).toHaveLength(3);
      expect((await R.readRunResult(runId, 'two_Report.html')).equals(text)).toBe(true);
    }, 60000);

    test('the files of a run are listed by name: none is opened for it', async () => {
      const runId = newRun();
      await R.storeRunResult(runId, 'b_Report.html', report);
      await R.storeRunResult(runId, 'a_Report.html', report);
      const opened = jest.spyOn(fs.promises, 'open');
      const stat = jest.spyOn(fs.promises, 'stat');
      expect(await R.listRunResults(runId)).toEqual(['a_Report.html', 'b_Report.html']);
      expect(opened).not.toHaveBeenCalled();
      expect(stat).not.toHaveBeenCalled();
    });

    test('a file that is not the one sent is refused when read back, by its code', async () => {
      const runId = newRun();
      await R.storeRunResult(runId, 'a_Report.html', report);
      // Another report's compressed bytes under this one's size.
      const other = zlib.gzipSync(Buffer.from('another report'), { level: 1 });
      await atRest.encryptCompressedToFileAsync(other, report.length, incoming(runId, 'a_Report.html'));
      await expect(R.readRunResult(runId, 'a_Report.html')).rejects.toMatchObject({ code: 'EREPORTFILE', why: 'size' });
      // One that states more than a result file holds: refused on what it states.
      await kept(runId, 'b_Report.html', R.MAX_RESULT_BYTES + 1, 'compressed');
      await expect(R.readRunResult(runId, 'b_Report.html')).rejects.toMatchObject({ code: 'ETOOBIG' });
    });
  });

  test('the files go once linked; a run that sent none lists none', async () => {
    const runId = newRun();
    await R.storeRunResult(runId, 'a_Report.html', Buffer.from('x'));
    await R.removeRunResults(runId);
    expect(await R.listRunResults(runId)).toEqual([]);
    expect(await R.listRunResults(newRun())).toEqual([]);
    expect(await R.listRunResults('not-a-run')).toEqual([]);
  });
});
