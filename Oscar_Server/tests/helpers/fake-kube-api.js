// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * A stand-in Kubernetes API server for the run dispatcher's tests: the
 * dispatcher's own client (run-dispatcher/kube.js) talks to it over HTTP, so
 * nothing of the client is replaced. Each Job gets a pod that plays a
 * scenario (log lines, an exit code, a pod that cannot pull its image or
 * never starts, a pod stopped for its memory), and deleting a Job stops its
 * pod as a cluster does.
 *
 * scripts: runId (or a kept pod's id) -> { lines, exitCode, reason, waiting,
 *   pending, hang, vanish, gone, goneAtLog, invalid, answerLost, conflicts,
 *   saidToExist, startsAfterMs, endLagMs, noPod }
 *   endLagMs: the container's end shows in the pod that long after its log
 *   closed (a kubelet writes the status a moment after the log's end).
 *   noPod: the Job is made and gets no pod (the runs' quota is full).
 *   pending: the pod stays Pending until startPodOf(runId).
 * s.down (#1272): while set, the API does not answer: 'reset' closes every
 *   new connection, { status, message } answers that instead.
 *
 * Watching pods (#1727): every change of a pod has a position
 * (resourceVersion), a list gives the latest one, and
 * GET …/pods?watch=true&resourceVersion=N sends the changes after N, one
 * line of JSON each, until the watch is ended.
 * s.podsDown: as s.down, for the lists and the watches of pods only.
 * s.listed: the position each list of pods gave, in order.
 * s.watch: { endsAfterMs, refuse, tooOld, silent, replayAll, noAnswer }
 *   endsAfterMs  the server ends a watch after this long (else after the
 *                timeoutSeconds asked)
 *   refuse       { status, reason, times } answers that to a watch request
 *                (times: to that many requests; without it, to every one)
 *   tooOld       { as, times }: the position asked is said too old, to that
 *                many requests: as 'event' (an ERROR line in a 200 answer)
 *                or as 'status' (HTTP 410)
 *   silent       a watch is accepted, then nothing is ever sent on it and it
 *                is never ended
 *   replayAll    a watch starts with every change since the start, whatever
 *                position was asked
 *   noAnswer     a watch request is taken and never answered
 * s.beforeList: called once, as the next list of pods is about to be
 *   answered: what it changes is in that list, and in no watch before it.
 * s.badLists: that many lists of pods are answered by something that is not
 *   a list.
 */

const http = require('node:http');
const { randomUUID } = require('node:crypto');
const J = require('../../src/run-dispatcher/jobSpec');

const KUBE_TOKEN = 'kube-token';

function fakeApi() {
  const s = {
    secrets: new Map(), jobs: new Map(), pods: new Map(), logs: new Map(), scripts: new Map(), calls: [], created: { jobs: [], secrets: [] }, down: null,
    rv: 0, events: [], watchers: [], beforeList: null, badLists: 0, podsDown: null, listed: [],
    watch: { endsAfterMs: null, refuse: null, tooOld: null, silent: false, replayAll: false, noAnswer: false },
  };
  const matches = (obj, selector) => !selector || selector.split(',').every((pair) => {
    const [k, v] = pair.split('=');
    return (obj.metadata.labels || {})[k] === v;
  });
  const json = (res, status, body) => { res.statusCode = status; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(body)); };
  const lineOf = (event) => `${JSON.stringify({ type: event.type, object: event.object })}\n`;
  const scriptOf = (pod) => {
    const job = s.jobs.get(pod.metadata.labels['job-name']);
    return job && s.scripts.get(job.metadata.labels[J.RUN_ID_LABEL] ?? job.metadata.labels[J.POD_ID_LABEL]);
  };

  // A change of a pod: it takes the next position, and every watch that
  // selects the pod is sent it.
  function changed(type, pod) {
    s.rv += 1;
    pod.metadata.resourceVersion = String(s.rv);
    const event = { rv: s.rv, type, object: structuredClone(pod) };
    s.events.push(event);
    for (const w of s.watchers) if (!w.silent && matches(pod, w.selector)) w.res.write(lineOf(event));
  }
  function removePod(name) {
    const pod = s.pods.get(name);
    if (!pod) return;
    s.pods.delete(name);
    changed('DELETED', pod);
  }

  const ending = new WeakSet();
  function endPod(pod, exitCode, reason) {
    const st = pod.status.containerStatuses[0];
    if (st.state.terminated || ending.has(pod)) return;
    const closeLog = () => { for (const res of s.logs.get(pod.metadata.name)?.watchers || []) res.end(); };
    const show = () => {
      st.state = { terminated: { exitCode, reason } };
      pod.status.phase = exitCode === 0 ? 'Succeeded' : 'Failed';
      if (s.pods.get(pod.metadata.name) === pod) changed('MODIFIED', pod);
    };
    const lag = scriptOf(pod)?.endLagMs || 0;
    if (lag === 0) { show(); closeLog(); return; }
    ending.add(pod);
    closeLog();
    setTimeout(show, lag);
  }
  function emit(pod, line) {
    const log = s.logs.get(pod.metadata.name);
    log.lines.push(line);
    for (const res of log.watchers) res.write(line);
  }
  // The pod runs: its lines, then its end, as its script says.
  function runPod(pod, job, script) {
    const name = pod.metadata.name;
    if (pod.status.containerStatuses[0].state.terminated || s.pods.get(name) !== pod) return;
    pod.status.phase = 'Running';
    pod.status.containerStatuses[0].state = { running: {} };
    changed('MODIFIED', pod);
    let i = 0;
    const tick = setInterval(() => {
      if (pod.status.containerStatuses[0].state.terminated || ending.has(pod)) { clearInterval(tick); return; }
      if (i < script.lines.length) { emit(pod, script.lines[i]); i += 1; return; }
      clearInterval(tick);
      if (script.hang) return;
      if (script.vanish) return vanish(pod, job);
      return endPod(pod, script.exitCode, script.reason || (script.exitCode === 0 ? 'Completed' : 'Error'));
    }, 5);
  }
  // The Job's deadline: its pod is removed, and the Job says why.
  function vanish(pod, job) {
    for (const res of s.logs.get(pod.metadata.name).watchers) res.end();
    job.status = { conditions: [{ type: 'Failed', status: 'True', reason: 'DeadlineExceeded' }] };
    removePod(pod.metadata.name);
  }
  function startPod(job) {
    // A run's script, or a kept pod's (#1320), by its id.
    const runId = job.metadata.labels[J.RUN_ID_LABEL] ?? job.metadata.labels[J.POD_ID_LABEL];
    const script = s.scripts.get(runId) || { lines: ['bru output\n'], exitCode: 0 };
    const startsAfterMs = script.startsAfterMs ?? 20;
    if (script.gone) {                          // the Job ended before its pod was ever seen running
      job.status = { conditions: [{ type: 'Failed', status: 'True', reason: script.gone }] };
      return;
    }
    if (script.noPod) return;                   // the Job controller cannot make the pod
    const name = `${job.metadata.name}-x1`;
    // A pod has its Job's template labels, and the Job controller's own.
    const pod = {
      metadata: { name, labels: { ...job.spec?.template?.metadata?.labels, 'job-name': job.metadata.name } },
      status: { phase: 'Pending', podIP: '10.1.0.9', containerStatuses: [{ name: J.CONTAINER, state: { waiting: { reason: 'ContainerCreating' } } }] },
    };
    s.pods.set(name, pod);
    s.logs.set(name, { lines: [], watchers: [] });
    if (script.waiting) pod.status.containerStatuses[0].state = { waiting: { reason: script.waiting, message: 'cannot pull' } };
    changed('ADDED', pod);
    if (script.waiting || script.pending) return;
    setTimeout(() => runPod(pod, job, script), startsAfterMs);
  }

  // GET …/pods?watch=true: the changes after the position asked, then each
  // one as it comes.
  function watch(res, url, selector) {
    if (s.watch.noAnswer) return undefined;
    const refuse = s.watch.refuse;
    if (refuse) {
      if (refuse.times !== undefined) {
        refuse.times -= 1;
        if (refuse.times <= 0) s.watch.refuse = null;
      }
      return json(res, refuse.status, { kind: 'Status', reason: refuse.reason, message: refuse.message || 'the watch is refused' });
    }
    const asked = url.searchParams.get('resourceVersion');
    const from = asked === null ? s.rv : Number(asked);
    const old = s.watch.tooOld;
    if (old) {
      old.times -= 1;
      if (old.times <= 0) s.watch.tooOld = null;
    }
    const tooOld = { kind: 'Status', status: 'Failure', reason: 'Expired', code: 410, message: `too old resource version: ${from} (${s.rv})` };
    if (old?.as === 'status') return json(res, 410, tooOld);
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    res.flushHeaders();
    if (old) {
      res.write(`${JSON.stringify({ type: 'ERROR', object: tooOld })}\n`);
      return res.end();
    }
    const watcher = { res, selector, silent: s.watch.silent };
    if (!watcher.silent) {
      for (const event of s.events) if ((s.watch.replayAll || event.rv > from) && matches(event.object, selector)) res.write(lineOf(event));
    }
    s.watchers.push(watcher);
    const seconds = Number(url.searchParams.get('timeoutSeconds') || 0);
    const endsAfterMs = s.watch.endsAfterMs ?? (seconds > 0 ? seconds * 1000 : null);
    const timer = endsAfterMs === null || watcher.silent ? null : setTimeout(() => res.end(), endsAfterMs);
    res.on('close', () => {
      clearTimeout(timer);
      const at = s.watchers.indexOf(watcher);
      if (at !== -1) s.watchers.splice(at, 1);
    });
    return undefined;
  }

  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      s.calls.push(`${req.method} ${req.url}`);
      if (s.down === 'reset') return req.socket.destroy();
      if (s.down) return json(res, s.down.status, { message: s.down.message });
      if (req.headers.authorization !== `Bearer ${KUBE_TOKEN}`) return json(res, 401, { message: 'Unauthorized' });
      const body = raw ? JSON.parse(raw) : null;
      const url = new URL(req.url, 'http://api');
      const parts = url.pathname.split('/').filter(Boolean);
      const at = parts.indexOf('namespaces');                  // …/namespaces/<ns>/<kind>[/<name>[/log]]
      const kind = parts[at + 2];
      const name = parts[at + 3] === undefined ? null : decodeURIComponent(parts[at + 3]);
      const selector = url.searchParams.get('labelSelector');
      const store = { secrets: s.secrets, jobs: s.jobs, pods: s.pods }[kind];
      if (req.method === 'GET' && !name && kind === 'pods' && s.podsDown) {
        return s.podsDown === 'reset' ? req.socket.destroy() : json(res, s.podsDown.status, { message: s.podsDown.message });
      }
      if (parts.at(-1) === 'log') {
        const podName = decodeURIComponent(parts.at(-2));
        const pod = s.pods.get(podName);
        const job = pod && s.jobs.get(pod.metadata.labels['job-name']);
        if (job && s.scripts.get(job.metadata.labels[J.RUN_ID_LABEL])?.goneAtLog) {
          // The deadline falls between the pod seen running and its log asked.
          job.status = { conditions: [{ type: 'Failed', status: 'True', reason: 'DeadlineExceeded' }] };
          removePod(podName);
        }
        if (!s.pods.has(podName)) return json(res, 404, { message: 'no pod' });
        res.statusCode = 200;
        const log = s.logs.get(podName);
        for (const line of log.lines) res.write(line);
        if (pod.status.containerStatuses[0].state.terminated || ending.has(pod)) return res.end();
        log.watchers.push(res);
        return undefined;
      }
      if (req.method === 'POST') {
        if (store.has(body.metadata.name)) return json(res, 409, { message: 'already exists' });
        const script = s.scripts.get(body.metadata.labels?.[J.RUN_ID_LABEL]);
        if (kind === 'jobs' && script?.invalid) return json(res, 422, { message: `Job.batch "${body.metadata.name}" is invalid` });
        // #1276: the runs' quota updated by two creations at once; nothing made.
        if (script?.conflicts?.[kind] > 0) {
          script.conflicts[kind] -= 1;
          return json(res, 409, {
            kind: 'Status', reason: 'Conflict',
            message: 'Operation cannot be fulfilled on resourcequotas "oscar-runs": the object has been modified; please apply your changes to the latest version and try again',
          });
        }
        // Said to exist, yet not made (then read 404).
        if (kind === 'jobs' && script?.saidToExist > 0) {
          script.saidToExist -= 1;
          return json(res, 409, { kind: 'Status', reason: 'AlreadyExists', message: `jobs.batch "${body.metadata.name}" already exists` });
        }
        const obj = { ...body, metadata: { ...body.metadata, uid: randomUUID() }, status: {} };
        store.set(obj.metadata.name, obj);
        s.created[kind].push(body);
        if (kind === 'jobs') startPod(obj);
        if (kind === 'jobs' && script?.answerLost && !script.lost) {
          script.lost = true;                   // made, but its answer never arrives
          return req.socket.destroy();
        }
        return json(res, 201, obj);
      }
      if (req.method === 'GET' && !name && kind === 'pods' && url.searchParams.get('watch') === 'true') return watch(res, url, selector);
      if (req.method === 'GET' && !name) {
        if (kind === 'pods' && s.badLists > 0) {
          s.badLists -= 1;
          return json(res, 200, { kind: 'Status' });
        }
        if (kind === 'pods' && s.beforeList) {
          const act = s.beforeList;
          s.beforeList = null;
          act();
        }
        if (kind === 'pods') s.listed.push(s.rv);
        return json(res, 200, { metadata: { resourceVersion: String(s.rv) }, items: [...store.values()].filter((o) => matches(o, selector)) });
      }
      // deletecollection, by label (#1438).
      if (req.method === 'DELETE' && !name) {
        for (const [key, o] of [...store]) if (matches(o, selector)) store.delete(key);
        return json(res, 200, { kind: 'Status', status: 'Success' });
      }
      const obj = store.get(name);
      if (!obj) return json(res, 404, { message: 'not found' });
      if (req.method === 'GET') return json(res, 200, obj);
      if (req.method === 'PATCH') { Object.assign(obj.metadata, body.metadata); return json(res, 200, obj); }
      if (req.method === 'DELETE') {
        store.delete(name);
        if (kind === 'jobs') {
          for (const pod of [...s.pods.values()].filter((p) => p.metadata.labels['job-name'] === name)) {
            endPod(pod, 143, 'Error');
            setTimeout(() => { if (s.pods.get(pod.metadata.name) === pod) removePod(pod.metadata.name); }, 30);
          }
        }
        return json(res, 200, { status: 'Success' });
      }
      return json(res, 405, { message: 'no' });
    });
  });
  const podOf = (runId) => s.pods.get(`${J.jobNameOf(runId)}-x1`);
  const cutWatch = () => { for (const w of [...s.watchers]) w.res.destroy(); };
  return {
    s,
    server,
    // The API server goes away: every log being followed and every watch is cut, not ended.
    cut() {
      for (const log of s.logs.values()) {
        for (const res of log.watchers) res.destroy();
        log.watchers.length = 0;
      }
      cutWatch();
    },
    // The watches alone: cut (the connection is lost) or ended (the server's own time is over).
    cutWatch,
    endWatch() { for (const w of [...s.watchers]) w.res.end(); },
    // A line the server writes on every watch, as it is.
    writeToWatch(text) { for (const w of s.watchers) w.res.write(text); },
    bookmark() { for (const w of s.watchers) w.res.write(`${JSON.stringify({ type: 'BOOKMARK', object: { kind: 'Pod', metadata: { resourceVersion: String(s.rv) } } })}\n`); },
    podOf,
    emitTo: (runId, line) => emit(podOf(runId), line),
    endRun: (runId, exitCode) => endPod(podOf(runId), exitCode, exitCode === 0 ? 'Completed' : 'Error'),
    // A pod its script left Pending starts now.
    startPodOf: (runId) => runPod(podOf(runId), s.jobs.get(J.jobNameOf(runId)), s.scripts.get(runId)),
    // The Job's deadline falls now: its pod is removed.
    vanishPodOf: (runId) => vanish(podOf(runId), s.jobs.get(J.jobNameOf(runId))),
    // A change of a pod that changes nothing the dispatcher reads.
    touch: (runId) => changed('MODIFIED', podOf(runId)),
    // The node gives the pod up before its container ever ran (an eviction).
    failPodOf(runId, reason) {
      const pod = podOf(runId);
      pod.status = { ...pod.status, phase: 'Failed', reason };
      changed('MODIFIED', pod);
    },
  };
}

module.exports = { fakeApi, KUBE_TOKEN };
