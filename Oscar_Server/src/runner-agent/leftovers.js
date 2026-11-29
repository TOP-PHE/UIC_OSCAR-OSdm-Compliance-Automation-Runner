// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * leftovers.js — the processes a run left behind in the runner container
 * (#1474).
 *
 * In its container the agent is the first process (pid 1), and everything
 * else that descends from it is a run's process. A run's process that
 * outlives the run, or leaves its process group, becomes a child of the
 * first process: it descends from the agent and from no run that is still
 * going. Those are removed.
 *
 * A process started from outside the container (a health check, an
 * operator's `exec`) has no parent in the container: it does not descend
 * from the agent, and is left alone.
 *
 * Linux only, and only when the agent is pid 1: anywhere else the processes
 * around are not its own.
 */

const fs = require('node:fs');

/** One line of /proc/<pid>/stat: { pid, ppid, state }, or null. The name may hold spaces and brackets. */
function parseStat(text) {
  const open = text.indexOf('(');
  const close = text.lastIndexOf(')');
  if (open < 1 || close < open) return null;
  const pid = Number(text.slice(0, open).trim());
  const [state, ppid] = text.slice(close + 1).trim().split(' ');
  if (!Number.isInteger(pid) || !Number.isInteger(Number(ppid)) || !state) return null;
  return { pid, ppid: Number(ppid), state };
}

/** The processes of this pid namespace, from /proc. A process that ends while it is read is left out. */
function readProcesses(dir = '/proc') {
  const out = [];
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return out; }
  for (const name of names) {
    if (!/^\d+$/.test(name)) continue;
    let line = null;
    try { line = parseStat(fs.readFileSync(`${dir}/${name}/stat`, 'utf8')); } catch { line = null; }
    if (line) out.push(line);
  }
  return out;
}

/**
 * The pids to remove among `processes` ([{ pid, ppid, state }]): those that
 * descend from `self` without descending from one of `live` (the processes
 * of the runs that are going). A zombie holds nothing and is left.
 */
function leftoversOf(processes, { self, live }) {
  const parentOf = new Map(processes.map((p) => [p.pid, p.ppid]));
  const fromSelf = (pid) => {
    let at = pid;
    for (let hops = 0; hops < 128; hops += 1) {
      if (live.has(at)) return false;
      if (at === self) return true;
      const up = parentOf.get(at);
      if (up === undefined || up === 0 || up === at) return false;
      at = up;
    }
    return false;
  };
  return processes.filter((p) => p.pid !== self && p.state !== 'Z' && fromSelf(p.pid)).map((p) => p.pid);
}

/**
 * Removes them. Returns how many were signalled. `self` is the agent's pid;
 * nothing is done unless it is 1 on Linux. `read` and `kill` are given by tests.
 */
function removeLeftovers({ live, self = process.pid, platform = process.platform, read = readProcesses, kill = process.kill.bind(process) }) {
  if (platform !== 'linux' || self !== 1) return 0;
  let removed = 0;
  for (const pid of leftoversOf(read(), { self, live })) {
    try {
      kill(pid, 'SIGKILL');
      removed += 1;
    } catch { /* gone meanwhile */ }
  }
  return removed;
}

module.exports = { parseStat, readProcesses, leftoversOf, removeLeftovers };
