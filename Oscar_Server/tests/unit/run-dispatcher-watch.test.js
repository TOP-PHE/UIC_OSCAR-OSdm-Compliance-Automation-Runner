// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * The run dispatcher follows its pods by one watch (#1727,
 * src/run-dispatcher/podWatch.js), where each run listed its own pod once a
 * second. Against the stand-in Kubernetes API server (helpers/fake-kube-api),
 * spoken to by the dispatcher's own client: nothing of the client is replaced.
 *
 * What a run is told and in which order, its exit codes, the wait for an API
 * that does not answer and a kept pod are in run-dispatcher.test.js, which
 * runs on the watch too. Here: what the watch itself must hold. The calls a
 * run makes, a watch that ends in each of its ways, a change that falls
 * between two watches, a change sent twice, and what is done where the pods
 * cannot be watched.
 */

const net = require('node:net');
const { randomUUID, randomBytes } = require('node:crypto');
const P = require('../../src/runner-agent/protocol');
const J = require('../../src/run-dispatcher/jobSpec');
const { createKubeClient } = require('../../src/run-dispatcher/kube');
const D = require('../../src/run-dispatcher/dispatcher');
const W = require('../../src/run-dispatcher/podWatch');
const { fakeApi, KUBE_TOKEN } = require('../helpers/fake-kube-api');

const AGENT_TOKEN = randomBytes(24).toString('hex');
const SELECTOR = 'labelSelector=app.kubernetes.io%2Fmanaged-by%3Doscar-dispatcher';
const PODS = '/api/v1/namespaces/oscar-runs/pods';
jest.setTimeout(20000);

const listen = (server) => new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
async function until(check, ms = 5000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out');
    await sleep(5);
  }
}

// ── A dispatcher and an API server of its own for each test ──────────────────
const worlds = [];
async function world({ env = {}, pollMs = 10, retryMs = 10, watching = {}, timeoutMs } = {}) {
  const api = fakeApi();
  await listen(api.server);
  const kube = createKubeClient({ base: `http://127.0.0.1:${api.server.address().port}`, token: KUBE_TOKEN, namespace: 'oscar-runs', timeoutMs });
  const logged = [];
  const log = { info: (line) => logged.push(['info', line]), warn: (line) => logged.push(['warn', line]) };
  const dispatcher = D.createDispatcher({
    kube,
    settings: D.settingsOf({
      RUN_AGENT_TOKEN: AGENT_TOKEN, RUN_IMAGE: 'registry.example.org/oscar/oscar-run:ci',
      RUN_RESULTS_URL: 'http://oscar-internal.oscar.svc.cluster.local:3003', RUN_POD_START_TIMEOUT_MS: '3000',
      RUN_DISPATCHER_API_WAIT_MS: '1000', ...env,
    }),
    log, pollMs, retryMs, watching,
  });
  await listen(dispatcher);
  const sockets = [];
  const w = {
    api, kube, dispatcher, logged,
    warnings: () => logged.filter(([level]) => level === 'warn').map(([, line]) => line),
    infos: () => logged.filter(([level]) => level === 'info').map(([, line]) => line),
    // Sends a request; resolves with the messages once the dispatcher ends the connection.
    ask(msg, { onMessage } = {}) {
      return new Promise((resolve) => {
        const messages = [];
        const socket = net.connect(dispatcher.address().port, '127.0.0.1', () => socket.write(P.line(msg)));
        sockets.push(socket);
        socket.on('data', P.lineReader((text) => {
          const m = JSON.parse(text);
          messages.push(m);
          onMessage?.(m, socket);
        }, () => {}));
        socket.on('close', () => resolve(messages));
        socket.on('error', () => {});
      });
    },
    // The calls of the API so far, by what they are.
    calls: () => api.s.calls.map(kindOf),
    count: (kind) => api.s.calls.map(kindOf).filter((k) => k === kind).length,
    async close() {
      for (const socket of sockets) socket.destroy();
      api.s.down = null;
      api.s.podsDown = null;
      // A run that ended removes its Job and its Secret after its last
      // message: the API server stays until it has, or the dispatcher would
      // go on trying, and the test's process would not end.
      await until(() => api.s.jobs.size === 0 && api.s.secrets.size === 0, 3000).catch(() => {});
      await new Promise((resolve) => { dispatcher.close(resolve); });
      api.server.closeAllConnections?.();
      await new Promise((resolve) => { api.server.close(resolve); });
    },
  };
  worlds.push(w);
  return w;
}
afterEach(async () => { for (const w of worlds.splice(0)) await w.close(); });

function kindOf(call) {
  const [method, url] = call.split(' ');
  const u = new URL(url, 'http://api');
  const parts = u.pathname.split('/');
  const named = parts.length > 6;                       // …/namespaces/<ns>/<kind>/<name>
  if (parts.at(-1) === 'log') return 'GET log';
  if (parts.includes('pods')) return u.searchParams.get('watch') === 'true' ? 'WATCH pods' : 'LIST pods';
  if (parts.includes('jobs')) return method === 'GET' ? (named ? 'GET job' : 'LIST jobs') : `${method} job`;
  return `${method} secret`;
}
function runRequest(over = {}) {
  return {
    v: P.VERSION, token: AGENT_TOKEN, kind: 'run', runId: randomUUID(), envName: 'OTST_acme_1a2b3c4d_Env',
    envYml: Buffer.from('name: x\n').toString('base64'), deadlineSeconds: 600,
    env: { OSCAR_RUN_SECRET: randomBytes(32).toString('hex') },
    ...over,
  };
}
const out = (messages) => messages.filter((m) => m.t === 'out').map((m) => m.d).join('');
const errors = (messages) => messages.filter((m) => m.t === 'err').map((m) => m.d).join('');
const kinds = (messages) => messages.map((m) => m.t);
const last = (messages) => messages[messages.length - 1];
const OWN_CALLS = ['DELETE job', 'DELETE secret', 'GET log', 'PATCH secret', 'POST job', 'POST secret'];
// The Job and the Secret of a run are removed after its last message.
const removed = (w, req) => until(() => !w.api.s.jobs.has(J.jobNameOf(req.runId)) && !w.api.s.secrets.has(J.jobNameOf(req.runId))
  && w.count('DELETE job') >= 1 && w.count('DELETE secret') >= 1);

// ── The calls a run makes ────────────────────────────────────────────────────
describe('the calls of the Kubernetes API a run makes (#1727)', () => {
  test('six of its own, and the pods listed once and watched once, however long its pod takes to start', async () => {
    const w = await world();
    const req = runRequest();
    // Thirty times the dispatcher's pace before the pod runs: thirty lists of that pod, before the watch.
    w.api.s.scripts.set(req.runId, { lines: ['line 1\n', 'line 2\n'], exitCode: 3, startsAfterMs: 300, endLagMs: 50 });
    const messages = await w.ask(req);
    expect(kinds(messages)).toEqual(['started', 'pod', 'out', 'out', 'exit']);
    expect(messages[1]).toEqual({ t: 'pod', address: '10.1.0.9' });
    expect(out(messages)).toBe('line 1\nline 2\n');
    expect(last(messages)).toMatchObject({ t: 'exit', code: 3 });
    await removed(w, req);
    expect(w.calls().sort()).toEqual([...OWN_CALLS, 'LIST pods', 'WATCH pods'].sort());
    // The list and the watch are of every pod the dispatcher made, not of this run's: the next run shares them.
    expect(w.api.s.calls.filter((c) => c.includes('/pods?'))).toEqual([
      `GET ${PODS}?${SELECTOR}`,
      `GET ${PODS}?watch=true&${SELECTOR}&resourceVersion=${w.api.s.listed[0]}&timeoutSeconds=${W.WATCH_SECONDS}`,
    ]);
    // The Job itself is not read: it had its pod at once.
    expect(w.count('GET job')).toBe(0);
  });

  test('five runs, three at once then two: thirty calls of their own, and still one list and one watch', async () => {
    const w = await world();
    const run = async (exitCode) => {
      const req = runRequest();
      w.api.s.scripts.set(req.runId, { lines: [`run ${exitCode}\n`], exitCode, startsAfterMs: 60 });
      const messages = await w.ask(req);
      expect([out(messages), last(messages).code]).toEqual([`run ${exitCode}\n`, exitCode]);
      await removed(w, req);
    };
    await Promise.all([run(1), run(2), run(3)]);
    await Promise.all([run(4), run(5)]);
    await until(() => w.count('DELETE secret') === 5 && w.count('DELETE job') === 5);
    expect(w.count('LIST pods')).toBe(1);
    expect(w.count('WATCH pods')).toBe(1);
    expect(w.api.s.calls).toHaveLength(5 * OWN_CALLS.length + 2);
  });

  test('the watch stays a moment after the last run, then is left: a dispatcher with no run asks nothing', async () => {
    expect(W.LINGER_MS).toBe(30000);
    const w = await world({ watching: { lingerMs: 80 } });
    const first = runRequest();
    await w.ask(first);
    expect(w.api.s.watchers).toHaveLength(1);              // still open: a run that follows finds it
    await until(() => w.api.s.watchers.length === 0);
    await removed(w, first);
    const asked = w.api.s.calls.length;
    await sleep(200);
    expect(w.api.s.calls).toHaveLength(asked);
    // The next run opens it again: one list, one watch.
    const second = runRequest();
    expect(last(await w.ask(second))).toMatchObject({ t: 'exit', code: 0 });
    expect([w.count('LIST pods'), w.count('WATCH pods')]).toEqual([2, 2]);
  });

  test('a run that follows within that moment finds the watch open', async () => {
    const w = await world({ watching: { lingerMs: 300 } });
    await w.ask(runRequest());
    await sleep(100);
    await w.ask(runRequest());
    expect([w.count('LIST pods'), w.count('WATCH pods')]).toEqual([1, 1]);
  });

  test('closing the dispatcher ends the watch', async () => {
    const w = await world();
    await w.ask(runRequest());
    expect(w.api.s.watchers).toHaveLength(1);
    await new Promise((resolve) => { w.dispatcher.close(resolve); });
    await until(() => w.api.s.watchers.length === 0);
  });

  test('a kept pod is followed by the same watch', async () => {
    const w = await world();
    const pod = { v: P.VERSION, token: AGENT_TOKEN, kind: 'pod', podId: randomUUID(), podSecret: randomBytes(32).toString('base64url'), deadlineSeconds: 7200 };
    w.api.s.scripts.set(pod.podId, { lines: ['[kept-pod] ready\n'], exitCode: 0, startsAfterMs: 100 });
    const [kept, run] = await Promise.all([w.ask(pod), w.ask(runRequest())]);
    expect(kinds(kept)).toEqual(['started', 'pod', 'out', 'exit']);
    expect(last(run)).toMatchObject({ t: 'exit', code: 0 });
    expect([w.count('LIST pods'), w.count('WATCH pods')]).toEqual([1, 1]);
  });

  test('a Job that gets no pod is read at a pace that doubles, not once a second', async () => {
    const w = await world({ pollMs: 20, env: { RUN_POD_START_TIMEOUT_MS: '400' } });
    const req = runRequest();
    w.api.s.scripts.set(req.runId, { noPod: true });
    const messages = await w.ask(req);
    expect(errors(messages)).toBe('[run-dispatcher] The run\'s pod did not start: the pod did not start within 0 s (not scheduled)\n');
    expect(last(messages)).toMatchObject({ t: 'exit', code: D.EXIT_NOT_STARTED });
    // After 20, 60, 140 and 300 ms. Before the watch: the pod and the Job, twenty times each.
    expect(w.count('GET job')).toBeGreaterThanOrEqual(3);
    expect(w.count('GET job')).toBeLessThanOrEqual(5);
    expect(w.count('LIST pods')).toBe(1);
  });

  test('the pod\'s address and the run\'s end are told when the change comes, not at the dispatcher\'s next look', async () => {
    // Its pace is 3 s here: before the watch, the address came up to 3 s after the pod ran, and the end up to 3 s after it.
    const w = await world({ pollMs: 3000, env: { RUN_POD_START_TIMEOUT_MS: '30000' } });
    const req = runRequest();
    w.api.s.scripts.set(req.runId, { lines: ['line 1\n'], exitCode: 0, startsAfterMs: 100, endLagMs: 100 });
    const at = {};
    const started = Date.now();
    const messages = await w.ask(req, { onMessage: (m) => { at[m.t] = Date.now() - started; } });
    expect(kinds(messages)).toEqual(['started', 'pod', 'out', 'exit']);
    expect(at.pod).toBeLessThan(1000);
    expect(at.exit).toBeLessThan(1500);
  });

  test('a pod the node gives up before its container ran (an eviction) ends the run as not started, with the reason', async () => {
    const w = await world({ pollMs: 3000 });
    const req = runRequest();
    w.api.s.scripts.set(req.runId, { lines: [], exitCode: 0, pending: true });
    const started = Date.now();
    const messages = await w.ask(req, {
      onMessage: (m) => { if (m.t === 'started') setTimeout(() => w.api.failPodOf(req.runId, 'Evicted'), 50); },
    });
    expect(kinds(messages)).toEqual(['started', 'err', 'exit']);
    expect(errors(messages)).toBe('[run-dispatcher] The run\'s pod did not start: Evicted\n');
    expect(last(messages)).toMatchObject({ t: 'exit', code: D.EXIT_NOT_STARTED });
    expect(Date.now() - started).toBeLessThan(1500);       // at the change, not at the pod's time to start
  });

  test('a run stopped while it has no pod ends at once, not at the next look', async () => {
    const w = await world({ pollMs: 3000 });
    const req = runRequest();
    w.api.s.scripts.set(req.runId, { noPod: true });
    const started = Date.now();
    const messages = await w.ask(req, {
      onMessage: (m, socket) => { if (m.t === 'started') setTimeout(() => socket.write(P.line({ t: 'kill', signal: 'SIGTERM' })), 50); },
    });
    expect(last(messages)).toMatchObject({ t: 'exit', code: D.EXIT_STOPPED });
    expect(Date.now() - started).toBeLessThan(1500);
  });
});

// ── A watch ends ─────────────────────────────────────────────────────────────
describe('a watch ends: the pods are listed once, and watched again from what the list gives (#1727)', () => {
  // Every watch but the first starts from the position of the list just before it.
  function eachWatchFollowsItsList(w) {
    const pods = w.api.s.calls.filter((c) => c.includes('/pods?'));
    const watches = pods.filter((c) => c.includes('watch=true'));
    expect(watches.length).toBeGreaterThanOrEqual(1);
    let lists = 0;
    for (const [i, call] of pods.entries()) {
      if (!call.includes('watch=true')) { lists += 1; continue; }
      expect(pods[i - 1]).toBe(`GET ${PODS}?${SELECTOR}`);
      expect(new URL(call, 'http://api').searchParams.get('resourceVersion')).toBe(String(w.api.s.listed[lists - 1]));
    }
  }

  test('its time over, again and again during a run: one address, every line once, the exit code', async () => {
    const w = await world();
    w.api.s.watch.endsAfterMs = 40;
    const req = runRequest();
    const lines = Array.from({ length: 40 }, (_, i) => `line ${i}\n`);
    w.api.s.scripts.set(req.runId, { lines, exitCode: 6, startsAfterMs: 150, endLagMs: 60 });
    const messages = await w.ask(req);
    expect(messages.filter((m) => m.t === 'pod')).toEqual([{ t: 'pod', address: '10.1.0.9' }]);
    expect(out(messages)).toBe(lines.join(''));
    expect(messages.filter((m) => m.t === 'exit')).toEqual([expect.objectContaining({ code: 6 })]);
    expect(w.count('WATCH pods')).toBeGreaterThanOrEqual(4);
    // One list for each watch (the last list may still await its watch).
    expect(w.count('LIST pods') - w.count('WATCH pods')).toBeLessThanOrEqual(1);
    expect(w.count('LIST pods') - w.count('WATCH pods')).toBeGreaterThanOrEqual(0);
    eachWatchFollowsItsList(w);
    // An ended watch is the ordinary course: nothing of it in the log.
    expect(w.warnings()).toEqual([]);
  });

  test('the API server asks for the time the dispatcher names, and ends the watch then', async () => {
    const w = await world({ watching: { seconds: 0.05 } });
    const req = runRequest();
    w.api.s.scripts.set(req.runId, { lines: ['a\n'], exitCode: 0, startsAfterMs: 200 });
    expect(last(await w.ask(req))).toMatchObject({ t: 'exit', code: 0 });
    expect(w.count('WATCH pods')).toBeGreaterThanOrEqual(3);
    expect(w.api.s.calls.filter((c) => c.includes('watch=true')).every((c) => c.endsWith('&timeoutSeconds=0.05'))).toBe(true);
    expect(W.WATCH_SECONDS).toBe(60);
  });

  test('a pod that starts between two watches is read in the list', async () => {
    const w = await world();
    const req = runRequest();
    w.api.s.scripts.set(req.runId, { lines: ['line 1\n'], exitCode: 2, pending: true });
    const asked = w.ask(req);
    await until(() => w.api.s.watchers.length === 1 && w.api.podOf(req.runId));
    // The watch ends; the pod starts before the list is answered: no watch ever sends that change.
    w.api.s.beforeList = () => w.api.startPodOf(req.runId);
    w.api.endWatch();
    const messages = await asked;
    expect(kinds(messages)).toEqual(['started', 'pod', 'out', 'exit']);
    expect(last(messages)).toMatchObject({ t: 'exit', code: 2 });
    const running = w.api.s.events.find((e) => e.type === 'MODIFIED' && e.object.status.phase === 'Running');
    expect(running.rv).toBeLessThanOrEqual(w.api.s.listed[1]);
    eachWatchFollowsItsList(w);
  });

  test('a pod that ends while the connection is lost is read in the list', async () => {
    const w = await world();
    const req = runRequest();
    w.api.s.scripts.set(req.runId, { lines: ['line 1\n'], hang: true });
    const messages = [];
    const asked = w.ask(req, { onMessage: (m) => messages.push(m) });
    await until(() => out(messages) === 'line 1\n');
    w.api.s.beforeList = () => w.api.endRun(req.runId, 7);
    w.api.cutWatch();                                       // cut, not ended
    expect(last(await asked)).toMatchObject({ t: 'exit', code: 7 });
    expect(out(messages)).toBe('line 1\n');
    eachWatchFollowsItsList(w);
  });

  test('a pod removed between two watches (its Job\'s deadline) ends the run as timed out', async () => {
    const w = await world();
    const req = runRequest();
    w.api.s.scripts.set(req.runId, { lines: ['line 1\n'], hang: true });
    const messages = [];
    const asked = w.ask(req, { onMessage: (m) => messages.push(m) });
    await until(() => out(messages) === 'line 1\n');
    w.api.s.beforeList = () => w.api.vanishPodOf(req.runId);
    w.api.endWatch();
    expect(last(await asked)).toMatchObject({ t: 'exit', code: D.EXIT_TIMEOUT, reason: 'DeadlineExceeded' });
    expect(errors(messages)).toBe('[run-dispatcher] The run\'s pod was stopped: DeadlineExceeded\n');
  });

  test.each([
    ['in a line of the watch', 'event'],
    ['as the answer to the watch (410)', 'status'],
  ])('a position said too old, %s: listed again, watched again, and the run goes on', async (_how, as) => {
    const w = await world();
    w.api.s.watch.tooOld = { as, times: 2 };
    const req = runRequest();
    w.api.s.scripts.set(req.runId, { lines: ['line 1\n'], exitCode: 5, startsAfterMs: 150 });
    const messages = await w.ask(req);
    expect(kinds(messages)).toEqual(['started', 'pod', 'out', 'exit']);
    expect(last(messages)).toMatchObject({ t: 'exit', code: 5 });
    expect([w.count('LIST pods'), w.count('WATCH pods')]).toEqual([3, 3]);
    eachWatchFollowsItsList(w);
    // Not a failure of the API: no run is told, and the log has no warning.
    expect(w.warnings()).toEqual([]);
  });

  test.each([
    ['a line that is not JSON', (w) => w.api.writeToWatch('{"type":"MODIFIED","object":\n')],
    ['a line longer than a change of a pod can be', (w) => w.api.writeToWatch('x'.repeat(1024 * 1024 + 1))],
    ['the server\'s word, in the middle of a watch, that it cannot go on', (w) => w.api.writeToWatch(`${JSON.stringify({ type: 'ERROR', object: { kind: 'Status', code: 500 } })}\n`)],
  ])('%s: the watch is left, the pods listed again', async (_what, write) => {
    const w = await world();
    const req = runRequest();
    w.api.s.scripts.set(req.runId, { lines: ['line 1\n'], hang: true });
    const messages = [];
    const asked = w.ask(req, { onMessage: (m) => messages.push(m) });
    await until(() => out(messages) === 'line 1\n' && w.api.s.watchers.length === 1);
    write(w);
    await until(() => w.count('LIST pods') === 2 && w.api.s.watchers.length === 1);
    w.api.endRun(req.runId, 4);
    expect(last(await asked)).toMatchObject({ t: 'exit', code: 4 });
    eachWatchFollowsItsList(w);
  });

  test('a character of a change cut between two pieces of the watch is read whole', async () => {
    const w = await world();
    const req = runRequest();
    w.api.s.scripts.set(req.runId, { lines: [], exitCode: 0, pending: true });
    const asked = w.ask(req);
    await until(() => w.api.s.watchers.length === 1 && w.api.podOf(req.runId));
    const pod = structuredClone(w.api.podOf(req.runId));
    pod.status.containerStatuses[0].state = { waiting: { reason: 'ImagePullBackOff', message: 'image « café » refusée' } };
    const bytes = Buffer.from(`${JSON.stringify({ type: 'MODIFIED', object: pod })}\n`, 'utf8');
    const cut = bytes.indexOf(Buffer.from('é', 'utf8')) + 1;   // inside the two bytes of the character
    w.api.writeToWatch(bytes.subarray(0, cut));
    await sleep(40);
    w.api.writeToWatch(bytes.subarray(cut));
    const messages = await asked;
    expect(errors(messages)).toBe('[run-dispatcher] The run\'s pod did not start: ImagePullBackOff image « café » refusée\n');
    expect(last(messages)).toMatchObject({ t: 'exit', code: D.EXIT_NOT_STARTED });
  });

  test('a watch that says nothing past its time is taken for lost', async () => {
    const w = await world({ watching: { seconds: 0.05, silenceMs: 60 } });
    w.api.s.watch.silent = true;
    const req = runRequest();
    w.api.s.scripts.set(req.runId, { lines: ['line 1\n'], exitCode: 0, pending: true });
    const asked = w.ask(req);
    await until(() => w.api.s.watchers.length === 1 && w.api.podOf(req.runId));
    w.api.s.watch.silent = false;                           // the next watch speaks; this one never will, and is never ended
    w.api.startPodOf(req.runId);
    expect(last(await asked)).toMatchObject({ t: 'exit', code: 0 });
    expect(w.count('WATCH pods')).toBeGreaterThanOrEqual(2);
    expect(W.SILENCE_MS).toBe(15000);
  });

  test('a watch that ends as it begins is not asked again in a loop', async () => {
    const w = await world({ retryMs: 40 });
    w.api.s.watch.endsAfterMs = 0;
    const req = runRequest();
    w.api.s.scripts.set(req.runId, { lines: ['line 1\n'], exitCode: 0, startsAfterMs: 400 });
    expect(last(await w.ask(req))).toMatchObject({ t: 'exit', code: 0 });
    // Pauses of 40, 80, 160, 320 ms: a handful of watches in half a second, not hundreds.
    expect(w.count('WATCH pods')).toBeGreaterThanOrEqual(2);
    expect(w.count('WATCH pods')).toBeLessThanOrEqual(8);
  });
});

// ── Changes of other pods, and changes sent twice ────────────────────────────
describe('a run reads its own pod, as it is (#1727)', () => {
  test('two runs at once: each has its pod, its lines and its exit code', async () => {
    const w = await world();
    const slow = runRequest();
    const fast = runRequest();
    w.api.s.scripts.set(slow.runId, { lines: ['slow\n'], exitCode: 5, pending: true });
    w.api.s.scripts.set(fast.runId, { lines: ['fast\n'], exitCode: 3 });
    const slowAsked = w.ask(slow);
    await until(() => w.api.podOf(slow.runId));              // the first pod the watch knows is not the second run's
    const messages = await w.ask(fast);
    expect([out(messages), last(messages).code]).toEqual(['fast\n', 3]);
    w.api.startPodOf(slow.runId);
    const others = await slowAsked;
    expect([out(others), last(others).code]).toEqual(['slow\n', 5]);
  });

  test('bookmarks, and changes that change nothing: one address, one exit', async () => {
    const w = await world();
    const req = runRequest();
    w.api.s.scripts.set(req.runId, { lines: ['line 1\n'], hang: true });
    const messages = [];
    const asked = w.ask(req, { onMessage: (m) => messages.push(m) });
    await until(() => out(messages) === 'line 1\n');
    w.api.bookmark();
    for (let i = 0; i < 5; i++) w.api.touch(req.runId);
    w.api.writeToWatch(`${JSON.stringify({ type: 'A_KIND_ADDED_SINCE', object: { metadata: { name: 'x' } } })}\n`);
    w.api.emitTo(req.runId, 'line 2\n');
    await until(() => out(messages) === 'line 1\nline 2\n');
    w.api.endRun(req.runId, 0);
    expect(kinds(await asked)).toEqual(['started', 'pod', 'out', 'out', 'exit']);
    expect([w.count('LIST pods'), w.count('WATCH pods')]).toEqual([1, 1]);
  });

  test('a server that sends every change again at each watch: one address, every line once, one exit', async () => {
    const w = await world();
    w.api.s.watch.replayAll = true;
    await w.ask(runRequest());                              // an earlier run: its pod came, ran, ended and was removed
    const req = runRequest();
    w.api.s.scripts.set(req.runId, { lines: ['line 1\n'], hang: true });
    const messages = [];
    const asked = w.ask(req, { onMessage: (m) => messages.push(m) });
    await until(() => out(messages) === 'line 1\n');
    for (let i = 0; i < 3; i++) {
      const lists = w.count('LIST pods');
      w.api.endWatch();
      await until(() => w.count('LIST pods') === lists + 1 && w.api.s.watchers.length === 1);
    }
    w.api.emitTo(req.runId, 'line 2\n');
    await until(() => out(messages) === 'line 1\nline 2\n');
    w.api.endRun(req.runId, 9);
    expect(kinds(await asked)).toEqual(['started', 'pod', 'out', 'out', 'exit']);
    expect(last(messages)).toMatchObject({ t: 'exit', code: 9 });
  });
});

// ── The API does not answer ──────────────────────────────────────────────────
describe('while the pods cannot be read (#1272, on the watch)', () => {
  test('past the wait, a run that awaits its pod is refused, in the watch\'s name', async () => {
    const w = await world({ env: { RUN_DISPATCHER_API_WAIT_MS: '300' } });
    const req = runRequest();
    w.api.s.scripts.set(req.runId, { lines: [], exitCode: 0, pending: true });
    let downAt = 0;
    const messages = await w.ask(req, {
      onMessage: (m) => {
        if (m.t !== 'started') return;
        downAt = Date.now();
        w.api.s.down = 'reset';
        w.api.cut();
      },
    });
    const waited = Date.now() - downAt;
    expect(last(messages).t).toBe('refused');
    expect(last(messages).reason).toMatch(/^the run could not be dispatched: the Kubernetes API still failed after 0 s \(watching the pods: /);
    expect(waited).toBeGreaterThanOrEqual(280);
    expect(waited).toBeLessThan(1500);
    const name = J.jobNameOf(req.runId);
    expect(w.warnings()).toContain('[run-dispatcher] watching the pods failed (ECONNRESET); trying again for up to 0 s');
    expect(w.warnings()).toContain(`[run-dispatcher] ${name} refused: the run could not be dispatched (the Kubernetes API still failed after 0 s (watching the pods: ECONNRESET))`);
    // One line of the watch for the whole outage, not one at each try.
    expect(w.warnings().filter((line) => line.includes('watching the pods failed'))).toHaveLength(1);
    // Tried again after 10, 20, 40, 80 ms and so on: a few lists in that time, not one after the other.
    expect(w.count('LIST pods')).toBeGreaterThanOrEqual(3);
    expect(w.count('LIST pods')).toBeLessThanOrEqual(10);
    // What the run made is removed once the API answers.
    w.api.s.down = null;
    await until(() => !w.api.s.jobs.has(name) && !w.api.s.secrets.has(name));
  });

  test('a pod that starts while the API is away is not said late: lateness is judged on what the API server holds', async () => {
    const w = await world({ env: { RUN_POD_START_TIMEOUT_MS: '150', RUN_DISPATCHER_API_WAIT_MS: '5000' } });
    const req = runRequest();
    w.api.s.scripts.set(req.runId, { lines: ['line 1\n'], exitCode: 2, pending: true });
    const messages = await w.ask(req, {
      onMessage: (m) => {
        if (m.t !== 'started') return;
        w.api.s.down = 'reset';
        w.api.cut();
        setTimeout(() => w.api.startPodOf(req.runId), 100);   // within its time to start
        setTimeout(() => { w.api.s.down = null; }, 350);      // the API answers after that time is over
      },
    });
    expect(errors(messages)).toBe('');
    expect(kinds(messages)).toEqual(['started', 'pod', 'out', 'exit']);
    expect(last(messages)).toMatchObject({ t: 'exit', code: 2 });
    expect(w.infos().some((line) => line.startsWith('[run-dispatcher] watching the pods went through (after'))).toBe(true);
  });

  test('a run stopped while the API is away ends as stopped, at once: it does not wait for the API to say how its pod ended', async () => {
    const w = await world({ env: { RUN_DISPATCHER_API_WAIT_MS: '5000' } });
    const req = runRequest();
    w.api.s.scripts.set(req.runId, { lines: ['working\n'], hang: true });
    let stoppedAt = 0;
    const messages = await w.ask(req, {
      onMessage: (m, socket) => {
        if (m.t !== 'out') return;
        w.api.s.down = 'reset';                // the API is away, the run's log and the watch are cut
        w.api.cut();
        setTimeout(() => { stoppedAt = Date.now(); socket.write(P.line({ t: 'kill', signal: 'SIGTERM' })); }, 150);
      },
    });
    expect(last(messages)).toMatchObject({ t: 'exit', code: D.EXIT_STOPPED });
    expect(Date.now() - stoppedAt).toBeLessThan(1500);
    // What the run made is removed once the API answers.
    w.api.s.down = null;
    await removed(w, req);
  });

  test('a refusal waiting cannot cure ends the run at once', async () => {
    const w = await world({ env: { RUN_DISPATCHER_API_WAIT_MS: '5000' } });
    const req = runRequest();
    w.api.s.scripts.set(req.runId, { lines: [], exitCode: 0, pending: true });
    const started = Date.now();
    const messages = await w.ask(req, {
      onMessage: (m) => {
        if (m.t !== 'started') return;
        w.api.s.podsDown = { status: 400, message: 'the request is not one' };
        w.api.cutWatch();
      },
    });
    expect(last(messages)).toEqual({ t: 'refused', reason: 'the run could not be dispatched: the request is not one' });
    expect(Date.now() - started).toBeLessThan(2000);
    expect(w.warnings()).toContain('[run-dispatcher] watching the pods failed (HTTP 400); trying again');
  });

  test('such a refusal from before a run began is not that run\'s', async () => {
    const w = await world({ retryMs: 400, env: { RUN_DISPATCHER_API_WAIT_MS: '5000' } });
    const first = runRequest();
    w.api.s.scripts.set(first.runId, { lines: [], exitCode: 0, pending: true });
    const refused = await w.ask(first, {
      onMessage: (m) => {
        if (m.t !== 'started') return;
        w.api.s.podsDown = { status: 400, message: 'the request is not one' };
        w.api.cutWatch();
      },
    });
    expect(last(refused).t).toBe('refused');
    // The pods can be read again, and the watch is in its pause: what it last heard is that refusal.
    w.api.s.podsDown = null;
    const second = runRequest();
    w.api.s.scripts.set(second.runId, { lines: ['line 1\n'], exitCode: 0 });
    const messages = await w.ask(second);
    expect(kinds(messages)).toEqual(['started', 'pod', 'out', 'exit']);
  });

  test('each run waits its own time: one that began to follow during the outage is refused later', async () => {
    const w = await world({ env: { RUN_DISPATCHER_API_WAIT_MS: '400' } });
    const first = runRequest();
    const second = runRequest();
    for (const req of [first, second]) w.api.s.scripts.set(req.runId, { lines: [], exitCode: 0, pending: true });
    const ended = {};
    let secondAsked;
    const firstAsked = w.ask(first, {
      onMessage: (m) => {
        if (m.t !== 'started') return;
        // The pods cannot be read; a Secret and a Job can still be made.
        w.api.s.podsDown = 'reset';
        w.api.cutWatch();
        setTimeout(() => { secondAsked = w.ask(second, { onMessage: (n) => { if (n.t === 'started') ended.secondStarted = Date.now(); } }).then((all) => { ended.second = Date.now(); return all; }); }, 250);
      },
    }).then((all) => { ended.first = Date.now(); return all; });
    expect(last(await firstAsked).t).toBe('refused');
    await until(() => secondAsked);
    expect(last(await secondAsked).t).toBe('refused');
    expect(ended.second - ended.secondStarted).toBeGreaterThanOrEqual(380);
    expect(ended.second - ended.first).toBeGreaterThanOrEqual(150);
  });

  test('a list that is not one is never taken for "no pod"', async () => {
    const w = await world({ env: { RUN_DISPATCHER_API_WAIT_MS: '5000' } });
    const req = runRequest();
    w.api.s.scripts.set(req.runId, { lines: ['line 1\n'], hang: true });
    const messages = [];
    const asked = w.ask(req, { onMessage: (m) => messages.push(m) });
    await until(() => out(messages) === 'line 1\n');
    w.api.s.badLists = 1e9;
    w.api.endWatch();
    await until(() => w.warnings().includes('[run-dispatcher] watching the pods failed (EBADLIST); trying again for up to 5 s'));
    // The container ends while the list cannot be read: its pod is not "gone".
    w.api.endRun(req.runId, 0);
    await sleep(100);
    expect(messages.some((m) => m.t === 'exit')).toBe(false);
    w.api.s.badLists = 0;
    expect(last(await asked)).toMatchObject({ t: 'exit', code: 0 });
  });

  test('a watch request the API server takes and never answers is given up, and asked again', async () => {
    const w = await world({ timeoutMs: 100, env: { RUN_DISPATCHER_API_WAIT_MS: '5000' } });
    w.api.s.watch.noAnswer = true;
    const req = runRequest();
    w.api.s.scripts.set(req.runId, { lines: ['line 1\n'], exitCode: 0, startsAfterMs: 400 });
    const asked = w.ask(req);
    await until(() => w.warnings().includes('[run-dispatcher] watching the pods failed (ETIMEDOUT); trying again for up to 5 s'));
    w.api.s.watch.noAnswer = false;
    expect(last(await asked)).toMatchObject({ t: 'exit', code: 0 });
  });
});

// ── Where the pods cannot be watched ─────────────────────────────────────────
describe('what a run asks of the watch', () => {
  // A watch of the test's own beside the dispatcher's, on the same API
  // server, with the dispatcher's client: what follow() gives a run.
  test('a change that comes while a run is not waiting is not lost: its next wait ends at once, and only that one', async () => {
    const w = await world();
    const req = runRequest();
    w.api.s.scripts.set(req.runId, { lines: ['working\n'], hang: true });
    let socketOf;
    const running = new Promise((resolve) => {
      w.ask(req, { onMessage: (m, socket) => { if (m.t === 'out') { socketOf = socket; resolve(); } } });
    });
    await running;
    const watch = W.createPodWatch({
      kube: w.kube, log: { info() {}, warn() {} }, apiWaitMs: 1000, pollMs: 10, retryMs: 10,
      isPassing: D.isPassing, failureOf: (err) => String(err?.message), unavailable: (err) => err,
    });
    const follower = watch.follow(J.jobNameOf(req.runId));
    try {
      await until(() => follower.now().inStep && follower.now().pods.length === 1 && w.api.s.watchers.length === 2);
      // The run reads its pod, then does something else: the change comes meanwhile.
      follower.now();
      w.api.touch(req.runId);
      await sleep(100);
      let asked = Date.now();
      await follower.changed(5000);
      expect(Date.now() - asked).toBeLessThan(1000);
      // Once read, it is no longer new: the next wait is a wait.
      follower.now();
      asked = Date.now();
      await follower.changed(200);
      expect(Date.now() - asked).toBeGreaterThanOrEqual(180);
      // A change that comes while the run waits ends that wait.
      follower.now();
      asked = Date.now();
      setTimeout(() => w.api.touch(req.runId), 50);
      await follower.changed(5000);
      expect(Date.now() - asked).toBeLessThan(1000);
      // Another Job's follower is not told of this pod's changes.
      const other = watch.follow('oscar-run-of-another');
      other.now();
      w.api.touch(req.runId);
      await sleep(50);
      asked = Date.now();
      await other.changed(200);
      expect(Date.now() - asked).toBeGreaterThanOrEqual(180);
      other.release();
    } finally {
      follower.release();
      watch.close();
      socketOf.write(P.line({ t: 'kill', signal: 'SIGTERM' }));
      await removed(w, req);
    }
  });
});

describe('while the pods cannot be read, a run waits for the watch\'s next word', () => {
  const podIn = (state) => ({ metadata: { name: 'oscar-run-x-x1' }, status: { phase: 'Running', containerStatuses: [{ name: J.CONTAINER, state }] } });

  // The watch tells a run when the pods are read again, or when its wait is
  // over (Follower.changed() is cut short by either): the run asks for a
  // long wait then, it does not look again every millisecond for two minutes.
  test('the end of a run is not looked for in a loop', async () => {
    const waits = [];
    let looks = 0;
    const follower = {
      now: () => {
        looks += 1;
        return looks <= 3 ? { pods: [podIn({ running: {} })], inStep: false } : { pods: [podIn({ terminated: { exitCode: 3 } })], inStep: true };
      },
      changed: (ms) => { waits.push(ms); return sleep(5); },
    };
    const ended = await D.exitOf(follower, null, 'oscar-run-x', 'oscar-run-x-x1', { pollMs: 1, tries: 1 });
    expect(ended).toMatchObject({ code: 3 });
    expect(waits).toHaveLength(3);
    for (const ms of waits) expect(ms).toBeGreaterThanOrEqual(1000);
  });

  // In step, a pod still running after its log closed is looked at until
  // its time is over, not longer.
  test('in step, the wait for the container\'s end stops at its time', async () => {
    const waits = [];
    const follower = { now: () => ({ pods: [podIn({ running: {} })], inStep: true }), changed: (ms) => { waits.push(ms); return sleep(ms); } };
    const ended = await D.exitOf(follower, null, 'oscar-run-x', 'oscar-run-x-x1', { pollMs: 10, tries: 5 });
    expect(ended).toEqual({ running: true });
    for (const ms of waits) expect(ms).toBeLessThanOrEqual(50);
  });
});

describe('where the dispatcher may list the pods and not watch them (the Role of an earlier release)', () => {
  const WARNING = '[run-dispatcher] the pods cannot be watched (HTTP 403 Forbidden): they are listed every 0.1 s instead. '
    + 'Apply the runs\' namespace of this release (OSCAR_Deploy/kubernetes/runs): it gives the dispatcher the right to watch them.';

  test('the runs go on from lists made for all of them together; the log says once what to apply', async () => {
    const w = await world({ pollMs: 100, watching: { listOnlyMs: 10000 } });
    w.api.s.watch.refuse = { status: 403, reason: 'Forbidden' };
    const run = async (exitCode) => {
      const req = runRequest();
      w.api.s.scripts.set(req.runId, { lines: [`run ${exitCode}\n`], exitCode, startsAfterMs: 250 });
      const messages = await w.ask(req);
      expect(kinds(messages)).toEqual(['started', 'pod', 'out', 'exit']);
      expect([out(messages), last(messages).code]).toEqual([`run ${exitCode}\n`, exitCode]);
    };
    const started = Date.now();
    await Promise.all([run(1), run(2), run(3)]);
    const lasted = Date.now() - started;
    await run(4);
    expect(w.warnings()).toEqual([WARNING]);
    // One watch tried, then lists at the dispatcher's pace: for the three runs together, not for each.
    expect(w.count('WATCH pods')).toBe(1);
    expect(w.count('LIST pods')).toBeGreaterThanOrEqual(3);
    expect(w.count('LIST pods')).toBeLessThanOrEqual(Math.ceil((Date.now() - started) / 100) + 2);
    expect(lasted).toBeLessThan(3000);
    expect(W.LIST_ONLY_MS).toBe(60000);
  });

  test('the watch is tried again later, and used the day it is allowed', async () => {
    const w = await world({ pollMs: 20, watching: { listOnlyMs: 150 } });
    w.api.s.watch.refuse = { status: 403, reason: 'Forbidden' };
    const req = runRequest();
    w.api.s.scripts.set(req.runId, { lines: ['line 1\n'], hang: true });
    const messages = [];
    const asked = w.ask(req, { onMessage: (m) => messages.push(m) });
    await until(() => out(messages) === 'line 1\n');
    // Refused again after its pause: no second line in the log.
    await until(() => w.count('WATCH pods') >= 2);
    expect(w.warnings()).toHaveLength(1);
    w.api.s.watch.refuse = null;                            // the runs' namespace of this release is applied
    await until(() => w.api.s.watchers.length === 1);
    // The stand-in counts the watch as it answers; the dispatcher writes its line once it has the answer.
    await until(() => w.infos().includes('[run-dispatcher] the pods are watched again'));
    const lists = w.count('LIST pods');
    await sleep(150);
    expect(w.count('LIST pods')).toBe(lists);               // watched: no more lists
    w.api.endRun(req.runId, 0);
    expect(last(await asked)).toMatchObject({ t: 'exit', code: 0 });
  });

  test('any other refusal of the watch that waiting does not cure is taken the same way', async () => {
    const w = await world({ pollMs: 20 });
    w.api.s.watch.refuse = { status: 405, reason: 'MethodNotAllowed' };
    const req = runRequest();
    w.api.s.scripts.set(req.runId, { lines: ['line 1\n'], exitCode: 0, startsAfterMs: 100 });
    expect(last(await w.ask(req))).toMatchObject({ t: 'exit', code: 0 });
    expect(w.warnings()).toHaveLength(1);
    expect(w.warnings()[0]).toMatch(/^\[run-dispatcher\] the pods cannot be watched \(HTTP 405 MethodNotAllowed\): they are listed every 0 s instead\./);
  });

  test('a refusal of the watch that waiting cures is waited for, as any failure of the API', async () => {
    const w = await world({ env: { RUN_DISPATCHER_API_WAIT_MS: '5000' } });
    w.api.s.watch.refuse = { status: 503, reason: 'ServiceUnavailable', times: 3 };
    const req = runRequest();
    w.api.s.scripts.set(req.runId, { lines: ['line 1\n'], exitCode: 0, startsAfterMs: 100 });
    expect(last(await w.ask(req))).toMatchObject({ t: 'exit', code: 0 });
    expect(w.warnings()).toContain('[run-dispatcher] watching the pods failed (HTTP 503 ServiceUnavailable); trying again for up to 5 s');
    expect(w.warnings().some((line) => line.includes('cannot be watched'))).toBe(false);
    expect(w.count('WATCH pods')).toBe(4);
  });
});

// ── The client ───────────────────────────────────────────────────────────────
describe('the client\'s watch', () => {
  test('asks the changes of the pods of a label after a position, for a number of seconds, and gives them as they come', async () => {
    const w = await world();
    const req = runRequest();
    w.api.s.scripts.set(req.runId, { lines: [], exitCode: 0, pending: true });
    const asked = w.ask(req);
    await until(() => w.api.podOf(req.runId));
    const stream = await w.kube.watchPods('app.kubernetes.io/managed-by=oscar-dispatcher', '0', 30);
    let text = '';
    stream.setEncoding('utf8');
    stream.on('data', (piece) => { text += piece; });
    await until(() => text.endsWith('\n'));
    const first = JSON.parse(text.split('\n')[0]);
    expect([first.type, first.object.metadata.labels['job-name']]).toEqual(['ADDED', J.jobNameOf(req.runId)]);
    expect(w.api.s.calls).toContain(`GET ${PODS}?watch=true&${SELECTOR}&resourceVersion=0&timeoutSeconds=30`);
    stream.destroy();
    w.api.startPodOf(req.runId);
    await asked;
  });

  test('a refused watch is an error with its status and its reason, as any call', async () => {
    const w = await world();
    w.api.s.watch.refuse = { status: 403, reason: 'Forbidden', message: 'pods is forbidden' };
    await expect(w.kube.watchPods('a=b', '0', 30)).rejects.toMatchObject({ status: 403, reason: 'Forbidden', message: 'pods is forbidden' });
  });

  test('a watch never answered is given up as "no answer"; a followed log has no such limit', async () => {
    const w = await world({ timeoutMs: 80 });
    w.api.s.watch.noAnswer = true;
    const started = Date.now();
    await expect(w.kube.watchPods('a=b', '0', 30)).rejects.toMatchObject({ code: 'ETIMEDOUT', message: 'the API server did not answer in time' });
    expect(Date.now() - started).toBeGreaterThanOrEqual(70);
    // A watch that began is not cut by that limit: it lasts as long as the API server lets it.
    w.api.s.watch.noAnswer = false;
    const stream = await w.kube.watchPods('a=b', '0', 30);
    await sleep(200);
    expect(stream.destroyed).toBe(false);
    stream.destroy();
  });
});

// A run ends as well where the pods are only listed: so that a cluster can
// show its watch works, the dispatcher says what following its pods asked.
describe('what following the pods asked of the API server, in one line of the log (#1727)', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { spawnSync } = require('node:child_process');
  const yaml = require('js-yaml');

  const REPO = path.resolve(__dirname, '../../..');
  const SCRIPT = path.join(REPO, 'OSCAR_Deploy/kubernetes/ci/pods-watched.sh');
  const hasBash = process.platform !== 'win32' && spawnSync('bash', ['-c', 'true']).status === 0;
  const bashTest = hasBash ? test : test.skip;
  const SHAPE = /^\[run-dispatcher\] the pods were followed for (\d+) s \(lists: (\d+), watches: (\d+), changes received: (\d+)\)$/;
  const said = (w) => w.infos().filter((line) => line.includes('the pods were followed for'));
  const figures = (line) => SHAPE.exec(line).slice(1).map(Number);
  const check = (log) => spawnSync('bash', [SCRIPT, 'check'], { input: log, encoding: 'utf8' });
  const lineOf = (seconds, lists, watches, changes) => `[run-dispatcher] the pods were followed for ${seconds} s (lists: ${lists}, watches: ${watches}, changes received: ${changes})`;
  // The changes the stand-in sent after its list number `n`: the ones a watch opened from that list carries.
  const sentAfterList = (w, n) => w.api.s.events.filter((e) => e.rv > w.api.s.listed[n]).length;

  test('once the watch is left: one list, one watch, and the changes of the run\'s pod', async () => {
    const w = await world({ watching: { lingerMs: 80 } });
    const req = runRequest();
    w.api.s.scripts.set(req.runId, { lines: ['a\n'], exitCode: 0, startsAfterMs: 50 });
    expect(last(await w.ask(req))).toMatchObject({ t: 'exit', code: 0 });
    expect(said(w)).toEqual([]);                           // not while the watch is open
    await until(() => said(w).length === 1);
    const [seconds, lists, watches, changes] = figures(said(w)[0]);
    expect([lists, watches]).toEqual([w.count('LIST pods'), w.count('WATCH pods')]);
    expect([lists, watches]).toEqual([1, 1]);
    // The pod started and ended, at the least. The pod made before the list is in the list: no watch sends it.
    expect(changes).toBeGreaterThanOrEqual(2);
    expect(changes).toBe(sentAfterList(w, 0));
    expect(changes).toBeLessThan(w.api.s.events.length);
    expect(seconds).toBeLessThan(5);
  });

  test('each time the pods are followed anew, the count starts again', async () => {
    const w = await world({ watching: { lingerMs: 60 } });
    await w.ask(runRequest());
    await until(() => said(w).length === 1);
    const first = sentAfterList(w, 0);
    expect(figures(said(w)[0]).slice(1)).toEqual([1, 1, first]);
    await w.ask(runRequest());
    await until(() => said(w).length === 2);
    expect([w.count('LIST pods'), w.count('WATCH pods')]).toEqual([2, 2]);
    expect(figures(said(w)[1]).slice(1)).toEqual([1, 1, sentAfterList(w, 1)]);
    expect(sentAfterList(w, 1)).toBeGreaterThanOrEqual(2);
  });

  test('a watch the API server ends is counted with the list that follows it', async () => {
    const w = await world({ watching: { lingerMs: 60, seconds: 0.05 } });
    const req = runRequest();
    w.api.s.scripts.set(req.runId, { lines: ['a\n'], exitCode: 0, startsAfterMs: 200 });
    await w.ask(req);
    await until(() => said(w).length === 1);
    const [, lists, watches] = figures(said(w)[0]);
    expect([lists, watches]).toEqual([w.count('LIST pods'), w.count('WATCH pods')]);
    expect(lists).toBeGreaterThanOrEqual(3);                // watches of 50 ms: a list for each
  });

  test('where the watch is refused the line says so: lists, no watch opened, no change received', async () => {
    const w = await world({ pollMs: 20, watching: { lingerMs: 60, listOnlyMs: 10000 } });
    w.api.s.watch.refuse = { status: 403, reason: 'Forbidden' };
    const req = runRequest();
    w.api.s.scripts.set(req.runId, { lines: ['a\n'], exitCode: 0, startsAfterMs: 100 });
    expect(last(await w.ask(req))).toMatchObject({ t: 'exit', code: 0 });
    await until(() => said(w).length === 1);
    const [, lists, watches, changes] = figures(said(w)[0]);
    expect([watches, changes]).toEqual([0, 0]);
    expect(lists).toBe(w.count('LIST pods'));
    expect(lists).toBeGreaterThanOrEqual(3);
  });

  test('a line of a watch that is not a pod\'s change is not counted', async () => {
    const w = await world({ watching: { lingerMs: 80 } });
    const req = runRequest();
    w.api.s.scripts.set(req.runId, { lines: ['a\n'], hang: true });
    const messages = [];
    const asked = w.ask(req, { onMessage: (m) => messages.push(m) });
    await until(() => out(messages) === 'a\n');
    w.api.bookmark();
    w.api.endRun(req.runId, 0);
    await asked;
    await until(() => said(w).length === 1);
    expect(figures(said(w)[0])[3]).toBe(sentAfterList(w, 0));
  });

  bashTest('ci/pods-watched.sh takes the line the dispatcher writes, and what it must refuse', async () => {
    const w = await world({ watching: { lingerMs: 80 } });
    await w.ask(runRequest());
    await until(() => said(w).length === 1);
    const started = '[run-dispatcher] started oscar-run-1';
    const real = check(`${started}\n${said(w)[0]}\n`);
    expect([real.status, real.stdout.trim(), real.stderr]).toEqual([0, said(w)[0], '']);
    // Several stretches, each held: the first that fails is named.
    expect(check(`${lineOf(95, 2, 2, 14)}\n${lineOf(31, 1, 1, 5)}\n`).status).toBe(0);
    const refused = (log, why) => {
      const result = check(log);
      expect([result.status, result.stderr.trim()]).toEqual([1, `FAIL: ${why}`]);
    };
    refused(`${started}\n`, 'the dispatcher\'s log has no line of what it asked');
    refused(`${lineOf(95, 4, 0, 0)}\n`, `no watch was opened: ${lineOf(95, 4, 0, 0)}`);
    refused(`${lineOf(95, 2, 2, 14)}\n${lineOf(95, 2, 2, 0)}\n`, `the watch sent no change of a pod: ${lineOf(95, 2, 2, 0)}`);
    // A watch a minute: 95 s is 5 lists at the most; a watch that ends as it opens makes many.
    expect(check(`${lineOf(95, 5, 5, 14)}\n`).status).toBe(0);
    refused(`${lineOf(95, 6, 6, 14)}\n`, `more lists than the watches of that time need: ${lineOf(95, 6, 6, 14)}`);
    refused(`${lineOf(95, 2, 2, 14)} and more\n`, `a line this script cannot read: ${lineOf(95, 2, 2, 14)} and more`);
    for (const word of [
      '[run-dispatcher] the pods cannot be watched (HTTP 403 Forbidden): they are listed every 1 s instead. Apply the runs\' namespace of this release',
      '[run-dispatcher] watching the pods failed (the API server does not answer); trying again for up to 120 s',
      '[run-dispatcher] watching the pods stopped: boom',
    ]) refused(`${word}\n${lineOf(95, 2, 2, 14)}\n`, `the dispatcher says its watch did not hold: ${word}`);
  });

  describe('on a cluster, with a kubectl of the test\'s own', () => {
    const made = [];
    afterAll(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }); });

    /** Runs the script; `logs` are what `kubectl logs` prints at each read, the last one from then on. */
    function run({ can = 'yes', logs, env = {} }) {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-pods-watched-'));
      made.push(root);
      const bin = path.join(root, 'bin');
      fs.mkdirSync(bin);
      logs.forEach((text, i) => fs.writeFileSync(path.join(root, `log-${i + 1}`), text));
      fs.writeFileSync(path.join(bin, 'kubectl'), [
        '#!/usr/bin/env bash',
        'echo "$*" >> "$STUB_ROOT/calls"',
        'case "$*" in',
        '  "auth can-i "*) echo "$STUB_CAN" ;;',
        '  *" logs "*) n=$(grep -c " logs " "$STUB_ROOT/calls"); if [ "$n" -gt "$STUB_LOGS" ]; then n=$STUB_LOGS; fi; cat "$STUB_ROOT/log-$n" ;;',
        '  *) echo "a call the script is not to make: $*" >&2; exit 1 ;;',
        'esac',
        '',
      ].join('\n'));
      fs.chmodSync(path.join(bin, 'kubectl'), 0o755);
      const result = spawnSync('bash', [SCRIPT], {
        env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, STUB_ROOT: root, STUB_CAN: can, STUB_LOGS: String(logs.length), WAIT_PAUSE: '0', ...env },
        encoding: 'utf8',
      });
      return { status: result.status, stdout: result.stdout, stderr: result.stderr.trim(), calls: fs.readFileSync(path.join(root, 'calls'), 'utf8').trim().split('\n') };
    }
    const started = (name) => `[run-dispatcher] started ${name}\n`;

    bashTest('it asks whether the dispatcher may watch, waits for the line of the last pod started, and holds every line', () => {
      const early = `${started('oscar-run-1')}${lineOf(40, 1, 1, 6)}\n${started('oscar-pod-2')}`;
      const result = run({ logs: [early, early, `${early}${lineOf(95, 2, 2, 14)}\n`] });
      expect([result.status, result.stderr]).toEqual([0, '']);
      expect(result.calls).toEqual([
        'auth can-i watch pods -n oscar-runs --as=system:serviceaccount:oscar:oscar-dispatcher',
        '-n oscar logs deploy/oscar-dispatcher', '-n oscar logs deploy/oscar-dispatcher', '-n oscar logs deploy/oscar-dispatcher',
      ]);
      expect(result.stdout).toContain(`${lineOf(40, 1, 1, 6)}\n${lineOf(95, 2, 2, 14)}\nOK: the dispatcher followed its pods by the watch\n`);
    });

    bashTest('a dispatcher that may not watch, one that started no pod, and a last pod with no line after it are refused', () => {
      const whole = `${started('oscar-run-1')}${lineOf(40, 1, 1, 6)}\n`;
      expect(run({ can: 'no', logs: [whole] })).toMatchObject({ status: 1, stderr: 'FAIL: the dispatcher may not watch pods in oscar-runs (kubectl auth can-i: no)' });
      expect(run({ logs: [`${lineOf(40, 1, 1, 6)}\n`] })).toMatchObject({ status: 1, stderr: 'FAIL: the dispatcher started no pod: nothing to read' });
      const waiting = run({ logs: [`${whole}${started('oscar-run-2')}`], env: { WAIT_TRIES: '3' } });
      expect(waiting).toMatchObject({ status: 1, stderr: 'FAIL: no line of what the dispatcher asked after the last pod it started: [run-dispatcher] started oscar-run-2' });
      expect(waiting.calls.filter((c) => c.includes(' logs '))).toHaveLength(3);
      // The lines are held on the cluster too, not only waited for.
      expect(run({ logs: [`${started('oscar-run-1')}${lineOf(40, 1, 1, 0)}\n`] })).toMatchObject({ status: 1, stderr: `FAIL: the watch sent no change of a pod: ${lineOf(40, 1, 1, 0)}` });
    });

    test('the other namespaces are the script\'s to be told', () => {
      const text = fs.readFileSync(SCRIPT, 'utf8');
      expect(text).toContain('kubectl auth can-i watch pods -n "$RUNS_NAMESPACE" --as="system:serviceaccount:$OSCAR_NAMESPACE:oscar-dispatcher"');
      expect(text).toContain('kubectl -n "$OSCAR_NAMESPACE" logs deploy/oscar-dispatcher');
    });
  });

  test('both clusters of the CI run it after their last run in a pod', () => {
    const workflow = yaml.load(fs.readFileSync(path.join(REPO, '.github/workflows/ci-kubernetes.yml'), 'utf8'));
    for (const job of ['kind', 'k3s']) {
      const runs = workflow.jobs[job].steps.map((step) => step.run || '');
      const proof = runs.findIndex((text) => text.includes('OSCAR_Deploy/kubernetes/ci/pods-watched.sh'));
      const lastRun = runs.findLastIndex((text) => /ci\/(smoke|kept-pods)\.sh/.test(text));
      expect(proof).toBeGreaterThan(lastRun);
      expect(workflow.jobs[job].steps[proof].if).toBeUndefined();
    }
  });
});
