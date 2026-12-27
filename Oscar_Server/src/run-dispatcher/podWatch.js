// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * The pods the dispatcher made, followed by one watch (#1727).
 *
 * Until then each run listed its own pod once a second, from its Job's
 * creation to its pod running, and again after its log closed: 15 to 40
 * lists a run on a loaded cluster. Now one watch of every pod the dispatcher
 * made (by its managed-by label) keeps a copy of them, and each run reads its
 * pod there: one connection whatever the number of runs.
 *
 * A watch ends: when the API server's own time for it is over
 * (timeoutSeconds), when the connection is lost, or when the server answers
 * that the position asked is too old. Whatever the reason, the pods are then
 * listed once, and watched again from the position that list gives. A run
 * reads what its pod IS, never what happened to it: a change that fell
 * between two watches is in the list, and one sent twice changes nothing.
 *
 * The copy is "in step" from a list until its watch ends. What a pod was seen
 * to be stays true out of step (a container that ended stays ended); that a
 * pod is NOT there is only believed in step.
 *
 * The watch is open only while a run or a kept pod is followed, and a short
 * time after (lingerMs: the next run of a batch finds it). A dispatcher with
 * no run asks nothing. When it is left, one line of the log says how long the
 * pods were followed and what that asked of the API server: the lists, the
 * watches opened, the changes they sent.
 *
 * The Role must allow `watch` on pods (OSCAR_Deploy/kubernetes/runs). Where
 * it does not yet (the runs' namespace of an earlier release), the list
 * works and the watch is refused 403: the pods are then listed once every
 * pollMs, for all the runs together, and the log says what to apply.
 */

const P = require('../runner-agent/protocol');
const J = require('./jobSpec');

const WATCH_SECONDS = 60;             // the API server ends a watch after this long: a connection lost without a word is not followed for longer
const SILENCE_MS = 15 * 1000;         // a watch still open this long after its own end is taken for lost
const LINGER_MS = 30 * 1000;          // the watch stays open this long after the last pod followed
const LIST_ONLY_MS = 60 * 1000;       // after a watch the API server refuses, the pods are listed this long before the watch is tried again
const RETRY_MAX_MS = 8000;            // the longest pause between two tries
const MAX_EVENT = 1024 * 1024;        // one change of one pod, as JSON: far below this

const jobOf = (pod) => pod?.metadata?.labels?.['job-name'] || '';
// A pause that `wake()` ends early.
function pauseOf(ms, holder, key) {
  return new Promise((resolve) => {
    const timer = setTimeout(done, Math.max(0, Math.min(ms, 2 ** 31 - 1)));
    holder[key] = done;
    function done() {
      clearTimeout(timer);
      holder[key] = null;
      resolve();
    }
  });
}

/**
 * What one run reads of its Job's pods.
 *   now()        { pods, inStep }: the pods as last known, and whether that is what the API server holds
 *   changed(ms)  resolves at the next change of that, or after ms
 *   wake()       ends a changed() now
 *   release()    the Job is no longer followed
 * now() throws once the API has failed for too long, as a call of the API would.
 */
class Follower {
  wakeUp = null;                    // ends the changed() being waited for
  pending = false;                  // a change came while the run was not waiting

  constructor(watch, job) {
    this.watch = watch;
    this.job = job;
    this.since = Date.now();
    this.failuresBefore = watch.failures;
  }

  now() {
    this.pending = false;
    this.watch.check(this);
    return { pods: [...this.watch.pods.values()].filter((pod) => jobOf(pod) === this.job), inStep: this.watch.inStep };
  }

  changed(ms) {
    if (this.pending) return Promise.resolve();
    return pauseOf(Math.min(ms, this.watch.patienceLeft(this)), this, 'wakeUp');
  }

  wake() {
    if (this.wakeUp) this.wakeUp();
    else this.pending = true;
  }

  release() { this.watch.released(this); }
}

class PodWatch {
  /**
   * @param {{ kube: object, log?: object, apiWaitMs: number, pollMs?: number, retryMs?: number, seconds?: number,
   *   lingerMs?: number, silenceMs?: number, listOnlyMs?: number, isPassing: Function, failureOf: Function, unavailable: Function }} options
   *   seconds, lingerMs, silenceMs, listOnlyMs: the times above
   *   isPassing(err)    a failure waiting can cure (#1272)
   *   failureOf(err)    its word for the log, never the API's own
   *   unavailable(err)  the error a run ends with once the API failed for apiWaitMs
   */
  constructor({
    kube, log = console, apiWaitMs, pollMs = 1000, retryMs = 500,
    seconds = WATCH_SECONDS, lingerMs = LINGER_MS, silenceMs = SILENCE_MS, listOnlyMs = LIST_ONLY_MS,
    isPassing, failureOf, unavailable,
  }) {
    Object.assign(this, { kube, log, apiWaitMs, pollMs, retryMs, seconds, lingerMs, silenceMs, listOnlyMs, isPassing, failureOf, unavailable });
    this.pods = new Map();          // pod name -> the pod, as last listed or sent
    this.followers = new Set();
    this.inStep = false;            // the copy is what the API server holds
    this.failure = null;            // { since, err, passing, seq }: the list or the watch fails, and has since
    this.failures = 0;
    this.stream = null;             // the open watch
    this.looping = false;
    this.closed = false;
    this.linger = null;
    this.listOnlyUntil = 0;         // until then the pods are listed, not watched
    this.toldListOnly = false;
    this.wakeLoop = null;           // ends the loop's pause early
    this.asked = { since: 0, lists: 0, watches: 0, changes: 0 };   // what following the pods asked of the API server, since the loop began
  }

  wanted() { return !this.closed && (this.followers.size > 0 || this.linger !== null); }

  tellAll(job = null) {
    for (const f of this.followers) if (job === null || f.job === job) f.wake();
  }

  /** Follows the pods of one Job (a Follower). */
  follow(job) {
    const follower = new Follower(this, job);
    this.followers.add(follower);
    clearTimeout(this.linger);
    this.linger = null;
    this.start();
    return follower;
  }

  released(follower) {
    if (!this.followers.delete(follower)) return;
    follower.wake();
    if (this.followers.size > 0 || this.closed) return;
    clearTimeout(this.linger);
    this.linger = setTimeout(() => this.leave(), this.lingerMs);
    this.linger.unref?.();
  }

  // What a run is told when the API fails: at once when waiting cannot cure
  // it, and once it has failed for apiWaitMs of the run's own time.
  check(follower) {
    const failure = this.failure;
    if (!failure || failure.seq <= follower.failuresBefore) return;
    if (!failure.passing) throw failure.err;
    if (this.patienceLeft(follower) <= 0) throw this.unavailable(failure.err);
  }

  // While the API fails: how long before the run gives up.
  patienceLeft(follower) {
    if (!this.failure?.passing) return Infinity;
    return Math.max(this.failure.since, follower.since) + this.apiWaitMs - Date.now();
  }

  works() {
    if (this.failure) {
      this.log.info?.(`[run-dispatcher] watching the pods went through (after ${Math.round((Date.now() - this.failure.since) / 1000)} s)`);
    }
    this.failure = null;
    this.inStep = true;
    this.tellAll();
  }

  failed(err) {
    this.failures += 1;
    const passing = this.isPassing(err);
    if (!this.failure) {
      const forHowLong = passing ? ` for up to ${Math.round(this.apiWaitMs / 1000)} s` : '';
      this.log.warn?.(`[run-dispatcher] watching the pods failed (${this.failureOf(err)}); trying again${forHowLong}`);
    }
    this.failure = { since: this.failure?.since || Date.now(), err, passing, seq: this.failures };
    this.inStep = false;
    this.tellAll();
  }

  // One line of a watch. False when the watch is to be left: a line that is
  // not one, or the server's word that the position asked is too old (ERROR).
  took(text) {
    let event;
    try { event = JSON.parse(text); } catch { return false; }
    if (event?.type === 'ERROR') return false;
    const name = event?.object?.metadata?.name;
    if (typeof name !== 'string' || !['ADDED', 'MODIFIED', 'DELETED'].includes(event.type)) return true;   // a bookmark, or a kind added since
    this.asked.changes += 1;
    if (event.type === 'DELETED') this.pods.delete(name);
    else this.pods.set(name, event.object);
    this.tellAll(jobOf(event.object));
    return true;
  }

  // The watch from `version`, until it ends: its time over, cut, or left.
  async watchFrom(version) {
    const res = await this.kube.watchPods(J.MANAGED_SELECTOR, version, this.seconds);
    res.setEncoding('utf8');           // a character cut between two pieces is read whole
    this.stream = res;
    this.asked.watches += 1;
    if (this.toldListOnly) this.log.info?.('[run-dispatcher] the pods are watched again');
    this.toldListOnly = false;
    await new Promise((resolve) => {
      const end = () => {
        clearTimeout(lost);
        if (this.stream === res) this.stream = null;
        res.destroy();
        resolve();
      };
      const lost = setTimeout(end, this.seconds * 1000 + this.silenceMs);
      res.on('data', P.lineReader((text) => { if (!this.took(text)) end(); }, end, MAX_EVENT));
      res.on('end', end);
      res.on('close', end);
      res.on('error', end);
      if (!this.wanted()) end();
    });
  }

  // The list worked and the watch is refused: 403 is the Role of an earlier
  // release, which has no `watch`; any other refusal waiting does not cure is
  // an API server that has no watch to give. The pods are listed instead, and
  // the watch is tried again later: the day it is allowed, it is used.
  refusesTheWatch(err) { return err?.status === 403 || (Number.isInteger(err?.status) && !this.isPassing(err)); }

  listInstead(err) {
    if (!this.toldListOnly) {
      this.log.warn?.(`[run-dispatcher] the pods cannot be watched (${this.failureOf(err)}): they are listed every ${Math.round(this.pollMs / 100) / 10} s instead. `
        + 'Apply the runs\' namespace of this release (OSCAR_Deploy/kubernetes/runs): it gives the dispatcher the right to watch them.');
    }
    this.toldListOnly = true;
    this.listOnlyUntil = Date.now() + this.listOnlyMs;
  }

  // The pods as the API server holds them now; the position to watch from.
  async list() {
    this.asked.lists += 1;
    const list = await this.kube.listPods(J.MANAGED_SELECTOR);
    // An answer that is not a list (cut, or too long to be read whole) is
    // never taken for "no pod".
    if (!Array.isArray(list?.items)) throw Object.assign(new Error('the list of the pods could not be read'), { code: 'EBADLIST' });
    this.pods.clear();
    for (const pod of list.items) this.pods.set(pod.metadata.name, pod);
    this.works();
    return String(list.metadata?.resourceVersion ?? '');
  }

  // The watch of one round. True when the pods are to be listed instead.
  async watched(version) {
    try {
      await this.watchFrom(version);
    } catch (err) {
      // 410: the position the list gave is already too old. Listed again.
      if (err?.status === 410) return false;
      if (!this.refusesTheWatch(err)) throw err;
      this.listInstead(err);
      return true;
    }
    return false;
  }

  // One round: the pods listed, then watched until the watch ends. How long
  // to pause before the next one.
  async round(retryPause) {
    const started = Date.now();
    const after = { pause: retryPause, retryPause: Math.min(retryPause * 2, RETRY_MAX_MS) };
    const atOnce = { pause: 0, retryPause: this.retryMs };
    const listedOnly = { pause: this.pollMs, retryPause: this.retryMs };
    try {
      const version = await this.list();
      if (!this.wanted()) return atOnce;
      if (Date.now() < this.listOnlyUntil) return listedOnly;
      if (await this.watched(version)) return listedOnly;
    } catch (err) {
      this.failed(err);
      return after;
    }
    this.inStep = false;
    // A watch that lasted is followed by the next at once; one that ended
    // as it began is not asked again in a loop.
    return Date.now() - started >= this.retryMs ? atOnce : after;
  }

  async loop() {
    this.looping = true;
    this.asked = { since: Date.now(), lists: 0, watches: 0, changes: 0 };
    let retryPause = this.retryMs;
    while (this.wanted()) {
      const next = await this.round(retryPause);
      retryPause = next.retryPause;
      if (next.pause > 0 && this.wanted()) await pauseOf(next.pause, this, 'wakeLoop');
    }
    this.looping = false;
    this.inStep = false;
    this.pods.clear();
    this.said();
  }

  // What following the pods asked of the API server, from the first pod
  // followed to the watch left: one list and one watch a minute whatever the
  // number of runs, where each run listed its pod once a second. No watch
  // opened, a watch that sent no change, or more lists than a watch a minute
  // needs: a watch that does not work (ci/pods-watched.sh reads this line).
  said() {
    const { since, lists, watches, changes } = this.asked;
    this.log.info?.(`[run-dispatcher] the pods were followed for ${Math.round((Date.now() - since) / 1000)} s (lists: ${lists}, watches: ${watches}, changes received: ${changes})`);
  }

  start() {
    if (this.looping || this.closed) return;
    this.loop().catch((err) => {
      this.looping = false;
      this.log.warn?.(`[run-dispatcher] watching the pods stopped: ${err?.message || err}`);
    });
  }

  leave() {
    clearTimeout(this.linger);
    this.linger = null;
    if (this.wanted()) return;
    this.stream?.destroy();
    this.wakeLoop?.();
  }

  /** Nothing more is watched (the dispatcher closes). */
  close() {
    this.closed = true;
    this.leave();
    this.tellAll();
  }
}

const createPodWatch = (options) => new PodWatch(options);

module.exports = { createPodWatch, WATCH_SECONDS, LINGER_MS, SILENCE_MS, LIST_ONLY_MS };
