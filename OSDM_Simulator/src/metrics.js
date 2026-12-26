// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * metrics.js — what the simulator and its host are doing, for OSCAR's
 * Prometheus (#1005). The simulator has no dependency, so nothing here speaks
 * Prometheus: `snapshot()` is JSON, read by the OSCAR server through the
 * administration API (`GET /admin/api/metrics`) and written out by OSCAR in
 * Prometheus's text format.
 *
 * Counted since the process started: requests by provider, method and status,
 * their duration by provider, the refusals of the rate limiter. Read at each
 * snapshot: the process (memory, CPU, event-loop delay), the host (memory,
 * swap, load, CPU time, the data folder's disk), the store. The host is read
 * in /proc, which a container shares with its host for these files; on a
 * system without them the host part is null.
 *
 * #1283: on a VPS that is an LXC container, LXC rewrites those files for the
 * VPS, but a Docker container in it mounts a /proc of its own, which shows the
 * provider's whole machine (189 GiB of memory and 43 GiB of swap in use, for a
 * VPS of 8 GiB that used none). `hostProc` names the folder the three files
 * are read from: the compose file mounts the VPS's own there
 * (`SIM_HOST_PROC`). The CPU count is read from the same `stat`.
 *
 * #1683: the last check of the administration journal and of the accounts
 * against it, as numbers (`watchJournal()` gives where to read it).
 *
 * Nothing names an account, a token or a body: a provider key, a method and a
 * status only.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { monitorEventLoopDelay } = require('node:perf_hooks');

const PROC = '/proc';

const BUCKETS = Object.freeze([0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10]);
const METHODS = new Set(['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'HEAD', 'OPTIONS']);
const STORE_KINDS = Object.freeze(['offer', 'trip', 'booking', 'fulfillment', 'idempotency']);
// Linux counts /proc/stat in clock ticks of 1/100 s on every platform it runs on.
const TICKS_PER_SECOND = 100;
const CPU_MODES = Object.freeze(['user', 'nice', 'system', 'idle', 'iowait', 'irq', 'softirq', 'steal']);

/** /proc/meminfo → bytes; null when a line is missing. */
function parseMeminfo(text) {
  const kb = {};
  for (const line of String(text).split('\n')) {
    const match = /^(\w+):\s+(\d+)\s*kB/.exec(line);
    if (match) kb[match[1]] = Number(match[2]) * 1024;
  }
  const need = ['MemTotal', 'MemAvailable', 'SwapTotal', 'SwapFree'];
  if (need.some((key) => kb[key] === undefined)) return null;
  return { memoryTotal: kb.MemTotal, memoryAvailable: kb.MemAvailable, swapTotal: kb.SwapTotal, swapFree: kb.SwapFree };
}

/** /proc/loadavg → [1, 5, 15] minutes; null when unreadable. */
function parseLoadavg(text) {
  const parts = String(text).trim().split(/\s+/).slice(0, 3).map(Number);
  return parts.length === 3 && parts.every(Number.isFinite) ? parts : null;
}

/** The "cpu" line of /proc/stat → seconds per mode, all CPUs together. */
function parseCpuSeconds(text) {
  const line = String(text).split('\n').find((l) => l.startsWith('cpu '));
  if (!line) return null;
  const values = line.trim().split(/\s+/).slice(1).map(Number);
  if (values.length < 4 || !values.every(Number.isFinite)) return null;
  const seconds = {};
  CPU_MODES.forEach((mode, i) => { if (i < values.length) seconds[mode] = values[i] / TICKS_PER_SECOND; });
  return seconds;
}

/** The "cpuN" lines of /proc/stat, one per CPU; null when there is none. */
function countCpus(text) {
  const n = String(text).split('\n').filter((l) => /^cpu\d+\s/.test(l)).length;
  return n > 0 ? n : null;
}

function readText(readFile, file) {
  try { return readFile(file, 'utf8'); } catch { return null; }
}

/** The host as `hostProc` shows it, or null where it says nothing. */
function hostOf({ readFile, statfs, dataDir, hostProc = PROC }) {
  const meminfo = readText(readFile, path.posix.join(hostProc, 'meminfo'));
  const memory = meminfo === null ? null : parseMeminfo(meminfo);
  const loadavgText = readText(readFile, path.posix.join(hostProc, 'loadavg'));
  const statText = readText(readFile, path.posix.join(hostProc, 'stat'));
  let disk = null;
  try {
    const s = statfs(dataDir || '/');
    disk = { total: s.blocks * s.bsize, free: s.bavail * s.bsize };
  } catch { disk = null; }
  if (!memory && loadavgText === null && statText === null && !disk) return null;
  return {
    ...memory,
    load: loadavgText === null ? null : parseLoadavg(loadavgText),
    cpuSeconds: statText === null ? null : parseCpuSeconds(statText),
    cpus: (statText === null ? null : countCpus(statText)) ?? os.cpus().length,
    disk,
  };
}

function createMetrics({
  version,
  store = null,
  dataDir = null,
  hostProc = PROC,
  now = Date.now,
  readFile = fs.readFileSync,
  statfs = fs.statfsSync,
  cpuUsage = () => process.cpuUsage(),
  memoryUsage = () => process.memoryUsage(),
  eventLoop = monitorEventLoopDelay({ resolution: 20 }),
} = {}) {
  const startedAt = now();
  const requests = new Map(); // "provider|method|status" → count
  const durations = new Map(); // provider → { buckets: [], sum, count }
  const refused = { trusted: 0, others: 0 };
  // #1723: the administration keys refused since the start: `refused`, a key
  // missing or wrong; `blocked`, a caller past the limit of its address.
  const adminKeys = { refused: 0, blocked: 0 };
  eventLoop.enable?.();

  /** One answered request. `ms` is its duration; provider may be absent. */
  function record({ provider, method, status, ms }) {
    const p = typeof provider === 'string' && provider ? provider : 'none';
    const m = METHODS.has(method) ? method : 'OTHER';
    const s = Number.isInteger(status) ? status : 0;
    const key = `${p}|${m}|${s}`;
    requests.set(key, (requests.get(key) || 0) + 1);
    let d = durations.get(p);
    if (!d) {
      d = { buckets: BUCKETS.map(() => 0), sum: 0, count: 0 };
      durations.set(p, d);
    }
    const seconds = Math.max(0, Number(ms) || 0) / 1000;
    BUCKETS.forEach((limit, i) => { if (seconds <= limit) d.buckets[i] += 1; });
    d.sum += seconds;
    d.count += 1;
  }

  // #1683: where the last check of the journal is read, once the accounts are there.
  let readCheck = null;
  function watchJournal(read) {
    readCheck = read;
  }

  /** The last check as numbers, or null: no data folder, no check yet, or a check that does not read. */
  function journalOf() {
    try {
      const check = readCheck ? readCheck() : null;
      if (!check) return null;
      return {
        state: check.journal.state, breaks: check.journal.breaks, tied: check.journal.tied,
        checkedAtSeconds: Date.parse(check.checkedAt) / 1000,
        accounts: { compared: check.accounts.compared, readable: check.accounts.readable, ...check.accounts.counts },
      };
    } catch {
      return null;
    }
  }

  /** A request the rate limiter refused (#1004: trusted or not). */
  function rateLimited(trusted) {
    refused[trusted ? 'trusted' : 'others'] += 1;
  }

  /** A request to the administration API refused for its key (#1723). */
  function adminKeyRefused(blocked) {
    adminKeys[blocked ? 'blocked' : 'refused'] += 1;
  }

  function eventLoopOf() {
    const p99 = eventLoop.percentile?.(99);
    const max = eventLoop.max;
    eventLoop.reset?.();
    const seconds = (ns) => (Number.isFinite(ns) && ns > 0 ? ns / 1e9 : 0);
    return { p99Seconds: seconds(p99), maxSeconds: seconds(max) };
  }

  function snapshot() {
    const memory = memoryUsage();
    const cpu = cpuUsage();
    const journal = journalOf();
    const storeEntries = {};
    if (store?.count) for (const kind of STORE_KINDS) {
      try { storeEntries[kind] = store.count(kind); } catch { /* a kind this store does not keep */ }
    }
    return {
      version,
      uptimeSeconds: Math.max(0, (now() - startedAt) / 1000),
      process: {
        residentBytes: memory.rss,
        heapUsedBytes: memory.heapUsed,
        heapTotalBytes: memory.heapTotal,
        cpuUserSeconds: cpu.user / 1e6,
        cpuSystemSeconds: cpu.system / 1e6,
        eventLoop: eventLoopOf(),
      },
      host: hostOf({ readFile, statfs, dataDir, hostProc }),
      requests: [...requests].map(([key, count]) => {
        const [provider, method, status] = key.split('|');
        return { provider, method, status: Number(status), count };
      }),
      durations: {
        buckets: BUCKETS,
        byProvider: Object.fromEntries([...durations].map(([p, d]) => [p, { counts: [...d.buckets], sum: d.sum, count: d.count }])),
      },
      rateLimited: { ...refused },
      adminKeys: { ...adminKeys },
      store: storeEntries,
      ...(journal ? { journal } : {}),
    };
  }

  return { record, rateLimited, adminKeyRefused, snapshot, watchJournal };
}

module.exports = { createMetrics, parseMeminfo, parseLoadavg, parseCpuSeconds, countCpus, BUCKETS };
