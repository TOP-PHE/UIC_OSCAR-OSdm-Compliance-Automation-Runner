// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * processGroup.js — a run's process leads a group of its own, and the group
 * is what gets signalled.
 *
 * A run's process (Bruno, the report merger) can start others. Signalling
 * the one process that was started leaves those others running: with the
 * run's credentials in their memory, in the container where the next runs
 * execute. Started as the leader of a process group (POSIX: `detached`),
 * the process and what it starts are signalled together, when the run is
 * stopped and when it ends.
 *
 * A process that leaves its group (a session of its own) is not reached this
 * way: the runner agent removes those (runner-agent/leftovers.js).
 *
 * Only node: modules here: the runner agent loads this file.
 */

const POSIX = process.platform !== 'win32';
// Set on the children started here: only their group is ever signalled. A
// test's stand-in process, or a process on another machine (RemoteProcess),
// is signalled through its own kill().
const LEADS_GROUP = Symbol('leads a process group');

/** Options for spawn(): the child leads a group of its own, where groups exist. */
const groupOptions = () => (POSIX ? { detached: true } : {});

/**
 * Marks a child started with groupOptions(), and ends what is left of its
 * group when it ends: a process it started may hold its output open, and the
 * run would wait for it. Returns the child.
 */
function leadsGroup(child) {
  if (POSIX && child && Number.isInteger(child.pid) && child.pid > 1) {
    Object.defineProperty(child, LEADS_GROUP, { value: true });
    child.once('exit', () => endGroup(child));
  }
  return child;
}

/**
 * Signals a child and everything in its group. True when a signal was sent.
 * `kill` is process.kill, given by tests.
 */
function signalGroup(child, signal, kill = process.kill.bind(process)) {
  if (!child) return false;
  if (child[LEADS_GROUP]) {
    try {
      kill(-child.pid, signal);
      return true;
    } catch {
      // No such group, or one that cannot be signalled: the child itself, below.
    }
  }
  try { return child.kill(signal) !== false; } catch { return false; }
}

/**
 * Once the process has ended: what is left of its group ends too. Nothing
 * when it led no group (a process of another machine, a test's stand-in).
 */
function endGroup(child, kill = process.kill.bind(process)) {
  if (!child?.[LEADS_GROUP]) return false;
  try {
    kill(-child.pid, 'SIGKILL');
    return true;
  } catch {
    return false;                       // nothing left
  }
}

module.exports = { groupOptions, leadsGroup, signalGroup, endGroup, POSIX };
