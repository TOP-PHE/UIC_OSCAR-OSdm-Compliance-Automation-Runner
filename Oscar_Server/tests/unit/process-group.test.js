// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * process-group.test.js — a run's process leads a group of its own, and the
 * group is what gets signalled (#1474); what a run left behind outside its
 * group is found and removed (runner-agent/leftovers.js).
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

// The module as a POSIX system or as Windows loads it.
function groupModuleOn(platform) {
  const real = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { ...real, value: platform });
  let loaded;
  try {
    jest.isolateModules(() => { loaded = require('../../src/worker/processGroup'); });
  } finally {
    Object.defineProperty(process, 'platform', real);
  }
  return loaded;
}

function child(pid) {
  const proc = new EventEmitter();
  if (pid !== undefined) proc.pid = pid;
  proc.kill = jest.fn(() => true);
  return proc;
}

const errorOf = (code) => Object.assign(new Error(code), { code });

describe('a process group per run (POSIX)', () => {
  const G = groupModuleOn('linux');

  test('the process is started as the leader of a group of its own', () => {
    expect(G.groupOptions()).toEqual({ detached: true });
  });

  test('its group is what gets signalled', () => {
    const proc = G.leadsGroup(child(4321));
    const kill = jest.fn();
    expect(G.signalGroup(proc, 'SIGTERM', kill)).toBe(true);
    expect(kill).toHaveBeenCalledWith(-4321, 'SIGTERM');
    expect(proc.kill).not.toHaveBeenCalled();
  });

  test('no such group, or one that cannot be signalled: the process itself is', () => {
    for (const code of ['ESRCH', 'EPERM']) {
      const proc = G.leadsGroup(child(4321));
      const kill = jest.fn(() => { throw errorOf(code); });
      expect(G.signalGroup(proc, 'SIGTERM', kill)).toBe(true);
      expect(proc.kill).toHaveBeenCalledWith('SIGTERM');
    }
  });

  test('a process that is gone, with its group: nothing was signalled', () => {
    const proc = G.leadsGroup(child(4321));
    proc.kill = jest.fn(() => false);                            // as a ChildProcess that ended answers
    const kill = jest.fn(() => { throw errorOf('ESRCH'); });
    expect(G.signalGroup(proc, 'SIGKILL', kill)).toBe(false);
  });

  test('when it ends, what is left of its group ends too', () => {
    const proc = child(4321);
    const real = process.kill;
    const kill = jest.fn();
    process.kill = kill;
    try {
      G.leadsGroup(proc);
      proc.emit('exit', 0, null);
    } finally {
      process.kill = real;
    }
    expect(kill).toHaveBeenCalledWith(-4321, 'SIGKILL');
  });

  test('endGroup: only for a process that leads a group, and never an error', () => {
    const kill = jest.fn(() => { throw errorOf('ESRCH'); });
    expect(G.endGroup(child(4321), kill)).toBe(false);          // never marked
    expect(kill).not.toHaveBeenCalled();
    expect(G.endGroup(G.leadsGroup(child(4321)), kill)).toBe(false);
    expect(kill).toHaveBeenCalledWith(-4321, 'SIGKILL');
    expect(G.endGroup(null, kill)).toBe(false);
  });

  test('no group is ever signalled for a process without a pid of its own', () => {
    // A stand-in, a process that did not start, and the pids a negative
    // signal would turn into "every process" (0, 1: -0 and -1).
    for (const pid of [undefined, null, 0, 1, -5, 2.5, '77']) {
      const proc = G.leadsGroup(child(pid));
      const kill = jest.fn();
      expect(G.signalGroup(proc, 'SIGTERM', kill)).toBe(true);
      expect(kill).not.toHaveBeenCalled();
      expect(proc.kill).toHaveBeenCalledWith('SIGTERM');
      expect(proc.listenerCount('exit')).toBe(0);
    }
  });

  test('a process of another machine is signalled through its own kill()', () => {
    const remote = { kill: jest.fn() };                          // returns nothing, as RemoteProcess does
    const kill = jest.fn();
    expect(G.signalGroup(remote, 'SIGTERM', kill)).toBe(true);
    expect(remote.kill).toHaveBeenCalledWith('SIGTERM');
    expect(kill).not.toHaveBeenCalled();
  });

  test('nothing to signal, or a kill() that fails or says no: false, never an error', () => {
    expect(G.signalGroup(null, 'SIGTERM')).toBe(false);
    expect(G.signalGroup({ kill: () => false }, 'SIGTERM')).toBe(false);
    expect(G.signalGroup({ kill: () => { throw new Error('gone'); } }, 'SIGTERM')).toBe(false);
  });

  test('leadsGroup gives back what it was given', () => {
    const proc = child(4321);
    expect(G.leadsGroup(proc)).toBe(proc);
    expect(G.leadsGroup(undefined)).toBeUndefined();
  });
});

describe('where there are no process groups (Windows)', () => {
  const G = groupModuleOn('win32');

  test('the process is started as before, and signalled itself', () => {
    expect(G.groupOptions()).toEqual({});
    const proc = G.leadsGroup(child(4321));
    const kill = jest.fn();
    expect(G.signalGroup(proc, 'SIGTERM', kill)).toBe(true);
    expect(kill).not.toHaveBeenCalled();
    expect(proc.kill).toHaveBeenCalledWith('SIGTERM');
    expect(proc.listenerCount('exit')).toBe(0);
  });
});

describe('what a run left behind', () => {
  const L = require('../../src/runner-agent/leftovers');
  const S = 'S';
  // The agent (1); a run going (10) and its child (11); what a run that is
  // over left (20, and 21 under it); a health check started from outside
  // (30, 31); a process that ended and waits to be collected (40).
  const table = [
    { pid: 1, ppid: 0, state: S }, { pid: 10, ppid: 1, state: S }, { pid: 11, ppid: 10, state: S },
    { pid: 20, ppid: 1, state: S }, { pid: 21, ppid: 20, state: 'R' },
    { pid: 30, ppid: 0, state: S }, { pid: 31, ppid: 30, state: S }, { pid: 40, ppid: 1, state: 'Z' },
  ];

  test('parseStat reads pid, state and parent, whatever the name holds', () => {
    expect(L.parseStat('42 (node) S 1 42 42 0 -1 4194560')).toEqual({ pid: 42, ppid: 1, state: 'S' });
    expect(L.parseStat('42 (a b) c) R) Z 7 42 42 0')).toEqual({ pid: 42, ppid: 7, state: 'Z' });
    for (const text of ['', 'garbage', '42 node S 1', '(x) S 1', 'x (y) S 1', '42 (y) S', '42 (y)  ']) {
      expect([text, L.parseStat(text)]).toEqual([text, null]);
    }
  });

  test('the processes that descend from the agent and from no run still going', () => {
    expect(L.leftoversOf(table, { self: 1, live: new Set([10]) })).toEqual([20, 21]);
  });

  test('a run going keeps its processes; once it is over they are left behind', () => {
    expect(L.leftoversOf(table, { self: 1, live: new Set([10, 20]) })).toEqual([]);
    expect(L.leftoversOf(table, { self: 1, live: new Set() })).toEqual([10, 11, 20, 21]);
  });

  test('never the agent, what was started from outside, or a process that already ended', () => {
    const found = L.leftoversOf(table, { self: 1, live: new Set() });
    for (const pid of [1, 30, 31, 40]) expect(found).not.toContain(pid);
  });

  test('a table that loops, or a parent that is not listed, ends the search', () => {
    const odd = [{ pid: 1, ppid: 0, state: S }, { pid: 50, ppid: 51, state: S }, { pid: 51, ppid: 50, state: S },
      { pid: 60, ppid: 999, state: S }, { pid: 70, ppid: 70, state: S }];
    expect(L.leftoversOf(odd, { self: 1, live: new Set() })).toEqual([]);
  });

  test('removed only where the agent is the first process of a Linux container', () => {
    const kill = jest.fn();
    const read = jest.fn(() => table);
    const live = new Set([10]);
    expect(L.removeLeftovers({ live, self: 1, platform: 'linux', read, kill })).toBe(2);
    expect(kill.mock.calls).toEqual([[20, 'SIGKILL'], [21, 'SIGKILL']]);

    kill.mockClear();
    read.mockClear();
    expect(L.removeLeftovers({ live, self: 4242, platform: 'linux', read, kill })).toBe(0);
    expect(L.removeLeftovers({ live, self: 1, platform: 'darwin', read, kill })).toBe(0);
    expect(L.removeLeftovers({ live, self: 1, platform: 'win32', read, kill })).toBe(0);
    expect(read).not.toHaveBeenCalled();
    expect(kill).not.toHaveBeenCalled();
  });

  test('a process that ended meanwhile is not an error, and is not counted', () => {
    const kill = jest.fn((pid) => { if (pid === 20) throw errorOf('ESRCH'); });
    expect(L.removeLeftovers({ live: new Set([10]), self: 1, platform: 'linux', read: () => table, kill })).toBe(1);
  });

  test('here, where the tests run, it removes nothing', () => {
    // Jest's worker is not the first process of a container of its own.
    expect(process.pid).not.toBe(1);
    expect(L.removeLeftovers({ live: new Set() })).toBe(0);
  });

  test('readProcesses reads a /proc: the numbered entries with a stat file', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-proc-'));
    try {
      for (const [name, stat] of [['1', '1 (node) S 0 1 1'], ['27', '27 (sh) R 1 27 27'], ['300', 'unreadable'], ['self', '9 (x) S 1']]) {
        fs.mkdirSync(path.join(dir, name));
        fs.writeFileSync(path.join(dir, name, 'stat'), stat);
      }
      fs.mkdirSync(path.join(dir, '55'));                      // ended while it was read: no stat file
      fs.writeFileSync(path.join(dir, 'uptime'), '1 1');
      const found = L.readProcesses(dir).sort((a, b) => a.pid - b.pid);
      expect(found).toEqual([{ pid: 1, ppid: 0, state: 'S' }, { pid: 27, ppid: 1, state: 'R' }]);
      expect(L.readProcesses(path.join(dir, 'missing'))).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
