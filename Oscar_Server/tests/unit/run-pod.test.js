// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * The run pod's entrypoint (src/run-pod, run isolation option 4, #1130), with
 * a stand-in Bruno and mergeReport.js (Node scripts) and a local server that
 * takes the result files, as the server's internal port does.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { randomUUID, randomBytes } = require('node:crypto');
const {
  runPod, runInputs, reasonOf, tcpConnect, hostAndPort, waitForServer, readPlainFile, copyPlainFile, copyParts, resultsForMerge,
  RUN_CREDENTIALS, BASE_ENV, RETRY_DELAYS_MS, NOT_CONNECTED, CONNECT_RETRY_DELAYS_MS,
} = require('../../src/run-pod/runPod');
const L = require('../../src/run-pod/runLayout');
const { RUN_ENV_KEYS } = require('../../src/worker/childEnv');

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'run-pod-')));
afterAll(() => { fs.rmSync(root, { recursive: true, force: true }); });

// The collection in the image: a request folder, the library with a
// mergeReport.js that records how it was started and writes its report.
const collectionDir = path.join(root, 'collection');
fs.mkdirSync(path.join(collectionDir, '02-Common Requests'), { recursive: true });
fs.mkdirSync(path.join(collectionDir, 'library-bruno'), { recursive: true });
fs.writeFileSync(path.join(collectionDir, '02-Common Requests', '01. POST Get Offer.yml'), 'request: offer\n');
fs.writeFileSync(path.join(collectionDir, 'opencollection.yml'), 'name: OSCAR\n');
fs.writeFileSync(path.join(collectionDir, 'library-bruno', 'mergeReport.js'), `
const fs = require('fs');
fs.writeFileSync('merge-call.json', JSON.stringify({ argv: process.argv.slice(2), env: process.env }));
fs.writeFileSync('Validation_Reports/20261107_' + process.argv[2] + '_Report.html', '<html>merged</html>');
`);

// Bruno: its first arguments are the exit code to end with and a file to link
// to ('-' for none); it records how it
// was started, writes its results, a scenario report and a file that is no result.
const fakeBru = path.join(root, 'fake-bru.js');
fs.writeFileSync(fakeBru, `
const fs = require('fs');
const [code, linkTarget, ...args] = process.argv.slice(2);
fs.writeFileSync('bru-call.json', JSON.stringify({ args, env: process.env }));
const json = args[args.indexOf('--reporter-json') + 1];
fs.writeFileSync(json, JSON.stringify({ results: [] }));
fs.writeFileSync('Validation_Reports/20261107_x_SIM_SALE_Report.html', '<html>scenario</html>');
fs.writeFileSync('Validation_Reports/notes.txt', 'not a result');
if (linkTarget !== '-') fs.symlinkSync(linkTarget, 'Validation_Reports/linked_Report.html', 'file');
console.log('bru output');
process.exit(Number(code));
`);

// The server's internal port, as far as results go.
let server;
let received = [];
let answer = 201;
let answers = [];                                             // answered first, one per request
beforeAll(async () => {
  server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      received.push({ method: req.method, url: req.url, secret: req.headers['x-oscar-run-secret'], body: Buffer.concat(chunks).toString() });
      res.statusCode = answers.length > 0 ? answers.shift() : answer;
      res.end('{}');
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
});
afterAll(() => new Promise((resolve) => server.close(resolve)));
beforeEach(() => { received = []; answer = 201; answers = []; });

const YML = 'name: OTST_acme_1a2b3c4d_Env\nvariables:\n  - name: api_base\n    value: "https://p.example/osdm"\n';
function podEnv(over = {}) {
  return {
    PATH: process.env.PATH,
    HOME: root,
    SystemRoot: process.env.SystemRoot,                      // Windows needs it to start node; not passed on
    OSCAR_RUN_ID: randomUUID(),
    OSCAR_ENV_NAME: 'OTST_acme_1a2b3c4d_Env',
    OSCAR_RUN_ENV_YML: Buffer.from(YML).toString('base64'),
    OSCAR_RESULTS_URL: `http://127.0.0.1:${server.address().port}/`,
    OSCAR_RUN_SECRET: randomBytes(32).toString('hex'),
    OSCAR_ACCESS_TOKEN: 'provider-token',
    ENCRYPTION_KEY: 'the-server-key',                         // never reaches a child of the pod
    ...over,
  };
}
let n = 0;
// The pauses between two sends of a result are recorded, not waited.
let pausesTaken = [];
beforeEach(() => { pausesTaken = []; });
async function run(env, { exitCode = 0, linkTarget = '-', retryDelaysMs = [], connect, connectRetryDelaysMs = [] } = {}) {
  n += 1;
  const workDir = path.join(root, `work-${n}`);
  const lines = [];
  const code = await runPod({
    env, collectionDir, workDir, bru: [process.execPath, fakeBru, String(exitCode), linkTarget],
    stdio: 'ignore', log: (l) => lines.push(l),
    retryDelaysMs, sleep: async (ms) => { pausesTaken.push(ms); },
    connectRetryDelaysMs, ...(connect ? { connect } : {}),
  });
  const read = (f) => (fs.existsSync(path.join(workDir, f)) ? JSON.parse(fs.readFileSync(path.join(workDir, f), 'utf8')) : null);
  return { code, workDir, lines, bru: read('bru-call.json'), merge: read('merge-call.json') };
}

describe('a run in its pod', () => {
  test('the work folder holds the collection and the environment file', async () => {
    const env = podEnv();
    const { workDir } = await run(env);
    expect(fs.readFileSync(path.join(workDir, '02-Common Requests', '01. POST Get Offer.yml'), 'utf8')).toBe('request: offer\n');
    expect(fs.readFileSync(path.join(workDir, 'opencollection.yml'), 'utf8')).toBe('name: OSCAR\n');
    expect(fs.readFileSync(path.join(workDir, 'environments', 'OTST_acme_1a2b3c4d_Env.yml'), 'utf8')).toBe(YML);
  });

  test('Bruno is started as the server starts it, with the run\'s credentials and nothing of the server', async () => {
    const env = podEnv();
    const { bru } = await run(env);
    expect(bru.args).toEqual(L.bruRunArgs('OTST_acme_1a2b3c4d_Env', env.OSCAR_RUN_ID));
    const allowed = new Set([...BASE_ENV, ...RUN_CREDENTIALS]);
    // On Windows, Node adds the variables a process cannot start without (libuv); the pod runs Linux.
    const windowsAdds = /^(SystemRoot|SystemDrive|windir|TEMP|TMP|HOMEDRIVE|HOMEPATH|USERDOMAIN|USERNAME|USERPROFILE|LOGONSERVER|PATHEXT|ComSpec)$/i;
    const added = (k) => process.platform === 'win32' && windowsAdds.test(k);
    expect(Object.keys(bru.env).filter((k) => !allowed.has(k) && !added(k))).toEqual([]);
    expect(bru.env.OSCAR_ACCESS_TOKEN).toBe('provider-token');
    expect(bru.env.OSCAR_RUN_SECRET).toBe(env.OSCAR_RUN_SECRET);
    expect(bru.env).not.toHaveProperty('ENCRYPTION_KEY');
  });

  test('mergeReport.js gets the environment name and none of the run\'s credentials', async () => {
    const { merge } = await run(podEnv());
    expect(merge.argv).toEqual(['OTST_acme_1a2b3c4d_Env']);
    for (const name of RUN_CREDENTIALS) expect(merge.env).not.toHaveProperty(name);
    expect(merge.env).not.toHaveProperty('ENCRYPTION_KEY');
  });

  test('the result files are sent with the run\'s secret, and only they', async () => {
    const env = podEnv();
    const { code, lines } = await run(env);
    expect(code).toBe(0);
    const runId = env.OSCAR_RUN_ID;
    expect(received.map((r) => r.url)).toEqual([
      `/v1/runs/${runId}/results/${encodeURIComponent(L.bruResultsName(runId))}`,
      `/v1/runs/${runId}/results/20261107_OTST_acme_1a2b3c4d_Env_Report.html`,
      `/v1/runs/${runId}/results/20261107_x_SIM_SALE_Report.html`,
    ]);
    expect(received.every((r) => r.method === 'PUT' && r.secret === env.OSCAR_RUN_SECRET)).toBe(true);
    expect(received[2].body).toBe('<html>scenario</html>');
    expect(lines).toContain('[run-pod] bru ended with 0; 3 result file(s) sent');
  });

  test('Bruno\'s exit code is the pod\'s, and the results are sent all the same', async () => {
    const { code } = await run(podEnv(), { exitCode: 3 });
    expect(code).toBe(3);
    expect(received).toHaveLength(3);
  });

  test('a result the server refuses is logged; the pod still ends with Bruno\'s code', async () => {
    answer = 403;
    const { code, lines } = await run(podEnv());
    expect(code).toBe(0);
    expect(lines.filter((l) => l.includes('not sent: HTTP 403'))).toHaveLength(3);
  });

  test('a refusal is not sent again: only a server that cannot take it yet is', async () => {
    answer = 403;
    await run(podEnv(), { retryDelaysMs: [1000, 2000] });
    expect(received).toHaveLength(3);
    expect(pausesTaken).toEqual([]);
  });

  test('a server that answers 503 for a while gets the results once it takes them', async () => {
    answers = [503, 502];
    const { lines } = await run(podEnv(), { retryDelaysMs: [1000, 2000, 4000] });
    expect(lines).toContain('[run-pod] bru ended with 0; 3 result file(s) sent');
    expect(pausesTaken).toEqual([1000, 2000]);
    expect(received).toHaveLength(5);                          // the first file twice more
    expect(lines.some((l) => l.includes('not sent yet (HTTP 503); sent again in 1 s'))).toBe(true);
  });

  test('the pauses are the run\'s, not each file\'s: a server that stays away costs them once', async () => {
    answer = 503;
    const { lines } = await run(podEnv(), { retryDelaysMs: [1000, 2000] });
    expect(pausesTaken).toEqual([1000, 2000]);
    expect(received).toHaveLength(5);                          // 3 files, 2 sent again
    expect(lines.filter((l) => /not sent: HTTP 503$/.test(l))).toHaveLength(3);
    expect(lines).toContain('[run-pod] bru ended with 0; 0 result file(s) sent');
  });

  test('a server that cannot be reached is named with the reason, not only "fetch failed"', async () => {
    const closed = http.createServer();
    await new Promise((resolve) => closed.listen(0, '127.0.0.1', resolve));
    const port = closed.address().port;
    await new Promise((resolve) => closed.close(resolve));
    const { lines } = await run(podEnv({ OSCAR_RESULTS_URL: `http://127.0.0.1:${port}/` }), { retryDelaysMs: [1000] });
    expect(pausesTaken).toEqual([1000]);
    expect(lines.filter((l) => l.endsWith('not sent: fetch failed (ECONNREFUSED)'))).toHaveLength(3);
    expect(lines.some((l) => l.includes('not sent yet (fetch failed (ECONNREFUSED)); sent again in 1 s'))).toBe(true);
  });

  test('the default pauses last about a minute', () => {
    const total = RETRY_DELAYS_MS.reduce((a, b) => a + b, 0);
    expect(total).toBeGreaterThanOrEqual(45 * 1000);
    expect(total).toBeLessThanOrEqual(90 * 1000);
  });

  test('a link left in the results folder is not sent', async () => {
    const target = path.join(root, 'outside.html');
    fs.writeFileSync(target, 'outside');
    let linked = true;
    try { fs.symlinkSync(target, path.join(root, 'probe-link'), 'file'); } catch { linked = false; }
    if (!linked) return;                                        // Windows without Developer Mode; CI runs it
    const { lines } = await run(podEnv(), { linkTarget: target });
    expect(received.map((r) => r.url).some((u) => u.includes('linked_Report'))).toBe(false);
    expect(lines).toContain('[run-pod] linked_Report.html not sent: not a plain file');
  });

  test('results left as a link: mergeReport.js is not run, and nothing of the file named is sent', async () => {
    const outside = path.join(root, 'outside-results.json');
    fs.writeFileSync(outside, '{"outside":"of the run"}');
    let linked = true;
    try { fs.symlinkSync(outside, path.join(root, 'probe-results-link'), 'file'); } catch { linked = false; }
    if (!linked) return;                                        // Windows without Developer Mode; CI runs it
    // A Bruno that leaves its results as a link to its first argument.
    const linkingBru = path.join(root, 'linking-bru.js');
    fs.writeFileSync(linkingBru, `
const fs = require('fs');
const [target, ...args] = process.argv.slice(2);
fs.symlinkSync(target, args[args.indexOf('--reporter-json') + 1], 'file');
`);
    n += 1;
    const workDir = path.join(root, `work-${n}`);
    const lines = [];
    const code = await runPod({
      env: podEnv(), collectionDir, workDir, bru: [process.execPath, linkingBru, outside],
      stdio: 'ignore', log: (l) => lines.push(l), retryDelaysMs: [], sleep: async () => {}, connectRetryDelaysMs: [],
    });
    expect(code).toBe(0);
    expect(fs.existsSync(path.join(workDir, 'merge-call.json'))).toBe(false);
    expect(lines).toContain('[run-pod] mergeReport.js not run: the results are not read (not a plain file)');
    expect(received.some((r) => r.body.includes('of the run'))).toBe(false);
    expect(fs.readFileSync(outside, 'utf8')).toBe('{"outside":"of the run"}');
  });

  test('Bruno that cannot start ends the pod with 127', async () => {
    n += 1;
    const code = await runPod({ env: podEnv(), collectionDir, workDir: path.join(root, `work-${n}`), bru: [path.join(root, 'no-such-bru')], stdio: 'ignore', log: () => {} });
    expect(code).toBe(127);
  });
});

describe('a file of the run copied under another name', () => {
  const dir = path.join(root, 'copies');
  const at = (name) => path.join(dir, name);
  let links = true;
  beforeAll(() => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(at('outside.txt'), 'outside');
    try { fs.symlinkSync(at('outside.txt'), at('probe-link'), 'file'); } catch { links = false; }   // Windows without Developer Mode; CI runs them
  });

  test('a plain file is copied whole, a part at a time, as a file of its own', async () => {
    const content = randomBytes(2 * 1024 * 1024 + 517);
    fs.writeFileSync(at('results.json'), content);
    expect(await copyPlainFile(at('results.json'), at('copy.json'))).toEqual({ copied: true });
    expect(fs.readFileSync(at('copy.json')).equals(content)).toBe(true);
    expect(fs.lstatSync(at('copy.json')).isFile()).toBe(true);
    if (process.platform !== 'win32') expect(fs.statSync(at('copy.json')).mode & 0o777).toBe(0o600);
    // Copied again over itself: the copy of now.
    fs.writeFileSync(at('results.json'), 'shorter');
    expect(await copyPlainFile(at('results.json'), at('copy.json'))).toEqual({ copied: true });
    expect(fs.readFileSync(at('copy.json'), 'utf8')).toBe('shorter');
  });

  test('no such file: nothing is copied, and the reason is ENOENT', async () => {
    expect(await copyPlainFile(at('none.json'), at('none-copy.json'))).toEqual({ why: 'ENOENT' });
    expect(fs.existsSync(at('none-copy.json'))).toBe(false);
  });

  test('a link is not read as the file it names, nor a folder as a file', async () => {
    if (!links) return;
    fs.symlinkSync(at('outside.txt'), at('linked.json'), 'file');
    expect(await copyPlainFile(at('linked.json'), at('linked-copy.json'))).toEqual({ why: 'not a plain file' });
    expect(fs.existsSync(at('linked-copy.json'))).toBe(false);
    fs.mkdirSync(at('folder.json'));
    expect(await copyPlainFile(at('folder.json'), at('folder-copy.json'))).toEqual({ why: 'not a plain file' });
    expect(fs.existsSync(at('folder-copy.json'))).toBe(false);
  });

  test('a pipe is not waited on', async () => {
    if (process.platform === 'win32') return;
    require('node:child_process').execFileSync('mkfifo', [at('pipe.json')]);
    expect(await copyPlainFile(at('pipe.json'), at('pipe-copy.json'))).toEqual({ why: 'not a plain file' });
    expect(fs.existsSync(at('pipe-copy.json'))).toBe(false);
  });

  test('a write that takes a part of what it is given is gone on with: the copy is whole', async () => {
    // Ten bytes read as 7 then 3, written 4 at most at a time.
    const content = Buffer.from('0123456789');
    let read = 0;
    const source = {
      read: async (buffer, offset, length) => {
        const n = Math.min(read === 0 ? 7 : 3, content.length - read, length);
        content.copy(buffer, offset, read, read + n);
        read += n;
        return { bytesRead: n };
      },
    };
    const written = [];
    const target = {
      write: async (buffer, offset, length) => {
        const n = Math.min(4, length);
        written.push(Buffer.from(buffer.subarray(offset, offset + n)));
        return { bytesWritten: n };
      },
    };
    await copyParts(source, target);
    expect(written.map((w) => w.length)).toEqual([4, 3, 3]);
    expect(Buffer.concat(written).toString()).toBe('0123456789');
  });

  test('a result file is read when it holds something, and no more than a run\'s file may', async () => {
    fs.writeFileSync(at('empty.json'), '');
    expect(await readPlainFile(at('empty.json'))).toEqual({ why: '0 bytes' });
    fs.writeFileSync(at('sized.json'), 'abcde');
    expect((await readPlainFile(at('sized.json'))).content.toString()).toBe('abcde');
    // One byte past the 100 MB of a run's file: a length, nothing is written.
    fs.truncateSync(at('sized.json'), 100 * 1024 * 1024 + 1);
    // The reason alone is compared: a failure here must not print the file.
    expect((await readPlainFile(at('sized.json'))).why).toBe('104857601 bytes');
    fs.rmSync(at('sized.json'));
  });

  test('what was under the new name is removed, never written through: a link, a folder', async () => {
    if (!links) return;
    fs.writeFileSync(at('fresh.json'), 'the results');
    fs.writeFileSync(at('kept.txt'), 'kept as it is');
    fs.symlinkSync(at('kept.txt'), at('to-link.json'), 'file');
    expect(await copyPlainFile(at('fresh.json'), at('to-link.json'))).toEqual({ copied: true });
    expect(fs.readFileSync(at('kept.txt'), 'utf8')).toBe('kept as it is');
    expect(fs.lstatSync(at('to-link.json')).isSymbolicLink()).toBe(false);
    expect(fs.readFileSync(at('to-link.json'), 'utf8')).toBe('the results');
    fs.mkdirSync(at('to-folder.json'));
    fs.writeFileSync(path.join(at('to-folder.json'), 'inside'), 'x');
    expect(await copyPlainFile(at('fresh.json'), at('to-folder.json'))).toEqual({ copied: true });
    expect(fs.readFileSync(at('to-folder.json'), 'utf8')).toBe('the results');
  });

  test('the file opened is closed, copied or not, and so is the copy when the writing fails', async () => {
    const opened = [];
    const real = fs.promises.open;
    const spy = jest.spyOn(fs.promises, 'open').mockImplementation(async (...args) => {
      const handle = await real(...args);
      const entry = { file: path.basename(String(args[0])), closed: false };
      opened.push(entry);
      const close = handle.close.bind(handle);
      handle.close = async () => { entry.closed = true; return close(); };
      return handle;
    });
    try {
      fs.writeFileSync(at('closing.json'), 'to close');
      await copyPlainFile(at('closing.json'), at('closing-copy.json'));
      await copyPlainFile(dir, at('never.json'));                       // a folder: opened, not read
      expect(opened.map((o) => [o.file, o.closed])).toEqual([['closing.json', true], ['closing-copy.json', true], ['copies', true]]);
      // The writing fails: both are closed, and the failure is the caller's to see.
      opened.length = 0;
      const realRm = fs.promises.rm;
      jest.spyOn(fs.promises, 'rm').mockImplementation(async (...args) => {
        await realRm(...args);
        fs.mkdirSync(args[0]);                                           // the name is taken again before the copy is opened
      });
      await expect(copyPlainFile(at('closing.json'), at('taken.json'))).rejects.toThrow(/EEXIST/);
      expect(opened.map((o) => [o.file, o.closed])).toEqual([['closing.json', true]]);
    } finally {
      spy.mockRestore();
      jest.restoreAllMocks();
    }
  });
});

describe('Bruno\'s results under the name mergeReport.js reads', () => {
  const workOf = (name, { merge = true } = {}) => {
    const workDir = path.join(root, `merge-${name}`);
    fs.mkdirSync(path.join(workDir, L.REPORTS_DIR), { recursive: true });
    fs.mkdirSync(path.join(workDir, 'library-bruno'), { recursive: true });
    if (merge) fs.writeFileSync(path.join(workDir, 'library-bruno', 'mergeReport.js'), '');
    return workDir;
  };
  const runId = randomUUID();
  const resultsOf = (workDir) => path.join(workDir, L.REPORTS_DIR, L.bruResultsName(runId));
  const mergeOf = (workDir) => path.join(workDir, L.REPORTS_DIR, L.MERGE_RESULTS_NAME);

  test('copied when the script is there: it can be run', async () => {
    const workDir = workOf('plain');
    fs.writeFileSync(resultsOf(workDir), '{"results":[]}');
    const lines = [];
    expect(await resultsForMerge(workDir, runId, (l) => lines.push(l))).toBe(true);
    expect(fs.readFileSync(mergeOf(workDir), 'utf8')).toBe('{"results":[]}');
    expect(lines).toEqual([]);
  });

  test('no script, or no results: nothing to run, and not a word', async () => {
    const without = workOf('no-script', { merge: false });
    fs.writeFileSync(resultsOf(without), '{}');
    const lines = [];
    expect(await resultsForMerge(without, runId, (l) => lines.push(l))).toBe(false);
    expect(fs.existsSync(mergeOf(without))).toBe(false);
    expect(await resultsForMerge(workOf('no-results'), runId, (l) => lines.push(l))).toBe(false);
    expect(lines).toEqual([]);
  });

  test('results that are a link: the script is not run, and the log says why', async () => {
    const workDir = workOf('link');
    const outside = path.join(root, 'merge-outside.txt');
    fs.writeFileSync(outside, 'outside the run');
    try { fs.symlinkSync(outside, resultsOf(workDir), 'file'); } catch { return; }   // Windows without Developer Mode
    const lines = [];
    expect(await resultsForMerge(workDir, runId, (l) => lines.push(l))).toBe(false);
    expect(fs.existsSync(mergeOf(workDir))).toBe(false);
    expect(lines).toEqual(['[run-pod] mergeReport.js not run: the results are not read (not a plain file)']);
    expect(await resultsForMerge(workDir, runId, (l) => lines.push(l), '[kept-pod]')).toBe(false);
    expect(lines[1]).toBe('[kept-pod] mergeReport.js not run: the results are not read (not a plain file)');
  });
});

describe('inputs', () => {
  test.each([
    ['OSCAR_RUN_ID', 'not-a-run'],
    ['OSCAR_ENV_NAME', '../etc/passwd'],
    ['OSCAR_RUN_ENV_YML', ''],
    ['OSCAR_RESULTS_URL', 'file:///etc/passwd'],
    ['OSCAR_RESULTS_URL', 'http://user:pw@oscar:3003'],
    ['OSCAR_RUN_SECRET', 'short'],
  ])('%s = %p: nothing is started', async (name, value) => {
    const { code, bru, lines } = await run(podEnv({ [name]: value }));
    expect(code).toBe(2);
    expect(bru).toBeNull();
    expect(received).toEqual([]);
    expect(lines[0]).toMatch(/^\[run-pod\] Not started: /);
  });

  test('the address is kept without trailing slashes', () => {
    expect(runInputs(podEnv({ OSCAR_RESULTS_URL: 'http://oscar-internal:3003///' })).resultsBase).toBe('http://oscar-internal:3003');
  });
});

// #1326: on k3s, a new pod's network policy is in place a little after the
// pod starts, and OSCAR's internal port refuses it until then.
describe('Bruno starts once OSCAR\'s internal port is reached', () => {
  const refusedThen = (times, code = 'ECONNREFUSED') => {
    const calls = [];
    const connect = async (host, port) => {
      calls.push(`${host}:${port}`);
      if (calls.length <= times) throw Object.assign(new Error(code), { code });
    };
    return { connect, calls };
  };

  test('a refused connection is tried again after each pause, then Bruno starts', async () => {
    const { connect, calls } = refusedThen(2);
    const { code, lines, bru } = await run(podEnv({ OSCAR_RESULTS_URL: 'http://oscar-internal.oscar.svc:3003/' }),
      { connect, connectRetryDelaysMs: [500, 1000, 2000] });
    expect(code).toBe(0);
    expect(calls).toEqual(Array(3).fill('oscar-internal.oscar.svc:3003'));
    expect(pausesTaken.slice(0, 2)).toEqual([500, 1000]);
    expect(lines).toContain('[run-pod] OSCAR not reached yet (ECONNREFUSED); tried again in 0.5 s');
    const reached = lines.indexOf('[run-pod] OSCAR reached after 1.5 s');
    expect(reached).toBeGreaterThanOrEqual(0);
    expect(reached).toBeLessThan(lines.findIndex((l) => l.startsWith('[run-pod] started bru')));
    expect(bru).not.toBeNull();
  });

  test('reached at once: no pause and no line', async () => {
    const { connect, calls } = refusedThen(0);
    const { lines } = await run(podEnv(), { connect, connectRetryDelaysMs: [500] });
    expect(calls).toHaveLength(1);
    expect(lines.some((l) => l.includes('OSCAR'))).toBe(false);
  });

  test('still refused when the pauses are over: Bruno starts anyway, as before', async () => {
    const { connect, calls } = refusedThen(99, 'ETIMEDOUT');
    const { code, lines, bru } = await run(podEnv(), { connect, connectRetryDelaysMs: [500, 1000] });
    expect(calls).toHaveLength(3);
    expect(lines).toContain('[run-pod] OSCAR not reached (ETIMEDOUT); bru starts anyway');
    expect(bru).not.toBeNull();
    expect(code).toBe(0);
  });

  test('an error that is not "not reached" is not waited on', async () => {
    const { connect, calls } = refusedThen(99, 'EACCES');
    const { lines, bru } = await run(podEnv(), { connect, connectRetryDelaysMs: [500, 1000] });
    expect(calls).toHaveLength(1);
    expect(pausesTaken).toEqual([]);
    expect(lines).toContain('[run-pod] OSCAR not reached (EACCES); bru starts anyway');
    expect(bru).not.toBeNull();
  });

  test('the codes are the kept pod\'s, and the default pauses last about 30 s', () => {
    expect(require('../../src/run-pod/keptPod').NOT_CONNECTED).toBe(NOT_CONNECTED);
    expect(require('../../src/run-pod/keptPod').CONNECT_RETRY_DELAYS_MS).toBe(CONNECT_RETRY_DELAYS_MS);
    const total = CONNECT_RETRY_DELAYS_MS.reduce((a, b) => a + b, 0);
    expect(total).toBeGreaterThanOrEqual(20 * 1000);
    expect(total).toBeLessThanOrEqual(45 * 1000);
  });

  test('the connection opens and closes, and sends no request', async () => {
    await tcpConnect('127.0.0.1', server.address().port);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(received).toEqual([]);
  });

  test('a closed port is refused with its code', async () => {
    const closed = http.createServer();
    await new Promise((resolve) => closed.listen(0, '127.0.0.1', resolve));
    const port = closed.address().port;
    await new Promise((resolve) => closed.close(resolve));
    await expect(tcpConnect('127.0.0.1', port)).rejects.toMatchObject({ code: 'ECONNREFUSED' });
    const lines = [];
    const sleeps = [];
    expect(await waitForServer({ base: `http://127.0.0.1:${port}`, pauses: [500], sleep: async (ms) => { sleeps.push(ms); }, log: (l) => lines.push(l) }))
      .toBe(false);
    expect(sleeps).toEqual([500]);
    expect(lines).toEqual([
      '[run-pod] OSCAR not reached yet (ECONNREFUSED); tried again in 0.5 s',
      '[run-pod] OSCAR not reached (ECONNREFUSED); bru starts anyway',
    ]);
  });

  test('host and port of the internal address', () => {
    expect(hostAndPort('http://oscar-internal.oscar.svc:3003')).toEqual({ host: 'oscar-internal.oscar.svc', port: 3003 });
    expect(hostAndPort('http://oscar')).toEqual({ host: 'oscar', port: 80 });
    expect(hostAndPort('https://oscar')).toEqual({ host: 'oscar', port: 443 });
    expect(hostAndPort('http://[fd00::1]:3003')).toEqual({ host: 'fd00::1', port: 3003 });
  });
});

describe('why a send failed', () => {
  test('the cause\'s code, else its message, else the error\'s', () => {
    expect(reasonOf(new TypeError('fetch failed', { cause: Object.assign(new Error('connect'), { code: 'ENOTFOUND' }) })))
      .toBe('fetch failed (ENOTFOUND)');
    expect(reasonOf(new TypeError('fetch failed', { cause: new Error('other side closed') }))).toBe('fetch failed: other side closed');
    expect(reasonOf(new Error('The operation was aborted due to timeout'))).toBe('The operation was aborted due to timeout');
  });
});

describe('the run image holds nothing of the server', () => {
  test('Bruno\'s credentials are the server\'s list', () => {
    expect([...RUN_CREDENTIALS].sort()).toEqual([...RUN_ENV_KEYS].sort());
  });

  test('the run-pod folder requires Node\'s own modules and its own files only', () => {
    const dir = path.resolve(__dirname, '../../src/run-pod');
    for (const file of fs.readdirSync(dir)) {
      const text = fs.readFileSync(path.join(dir, file), 'utf8');
      for (const [, mod] of text.matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)) {
        expect([file, mod.startsWith('node:') || /^\.\/[A-Za-z]+$/.test(mod)]).toEqual([file, true]);
      }
    }
  });
});
