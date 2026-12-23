/**
 * Copyright [2026] [International Union of Railways (UIC)]
 *
 *    Licensed under the Apache License, Version 2.0 (the "License");
 *    you may not use this file except in compliance with the License.
 *    You may obtain a copy of the License at
 *        http://www.apache.org/licenses/LICENSE-2.0
 */

/**
 * What a run may be expected to connect to, written for the host (#1685,
 * utils/runDestinations.js): host names and ports of the endpoints and token
 * addresses the companies registered, and of OSCAR, nothing else of an
 * address; and the runs of the last day. The host's script reads the file
 * (OSCAR_Deploy/scripts/oscar-run-destinations.sh, run-destinations-script.test.js).
 */

'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const R = require('../../src/utils/runDestinations');
const db = require('../../src/db/db');

const REPO_ROOT = path.join(__dirname, '..', '..', '..');
const SCRIPT = fs.readFileSync(path.join(REPO_ROOT, 'OSCAR_Deploy', 'scripts', 'oscar-run-destinations.sh'), 'utf8');
const NOW = Date.parse('2026-12-23T21:00:07.412Z');

describe('destinationOf(): a host name and a port, nothing else of an address', () => {
  test('https and http, with the port written or the scheme\'s own', () => {
    expect(R.destinationOf('https://api.provider.example/osdm/v3')).toEqual({ host: 'api.provider.example', port: 443 });
    expect(R.destinationOf('http://api.provider.example')).toEqual({ host: 'api.provider.example', port: 80 });
    expect(R.destinationOf('https://api.provider.example:8443/')).toEqual({ host: 'api.provider.example', port: 8443 });
    expect(R.destinationOf('http://sim.example:3002/gamma')).toEqual({ host: 'sim.example', port: 3002 });
    expect(R.destinationOf('  https://API.Provider.EXAMPLE/x  ')).toEqual({ host: 'api.provider.example', port: 443 });
    expect(R.destinationOf('https://203.0.113.7:9443/osdm')).toEqual({ host: '203.0.113.7', port: 9443 });
    expect(R.destinationOf('https://localhost/')).toEqual({ host: 'localhost', port: 443 });
  });

  test('a name before an "@", a path, a query and a fragment are never kept', () => {
    const kept = R.destinationOf('https://account:s3cr3t-word@login.provider.example:444/realms/private-realm/token?client_secret=another-s3cr3t#part');
    expect(kept).toEqual({ host: 'login.provider.example', port: 444 });
    expect(Object.keys(kept)).toEqual(['host', 'port']);
  });

  test('what is no http address of a name or an IPv4 address gives nothing', () => {
    const refused = ['', '   ', null, undefined, 12, {}, [], 'not an address', 'api.provider.example', 'ftp://files.example/x', 'file:///etc/passwd', 'javascript:alert(1)',
      'https://[2001:db8::1]/osdm', 'https://under_score.example/', 'https://example.org./', 'https://{{api_base}}/x', '{{api_base}}/offers', 'https://',
      `https://${'a'.repeat(260)}.example/`];
    for (const address of refused) expect([address, R.destinationOf(address)]).toEqual([address, null]);
  });

  test('a name it keeps is one the host\'s script takes', () => {
    const pattern = SCRIPT.match(/^HOSTNAME_RE='([^']+)'$/m)[1];
    expect(pattern).toBe('^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$');
    const scripts = new RegExp(pattern);
    for (const address of ['https://a.example/', 'https://a-b.c-d.example:81/', 'https://x/', 'https://10.1.2.3/', `https://${'a'.repeat(60)}.${'b'.repeat(60)}.example/`]) {
      const { host, port } = R.destinationOf(address);
      expect([host, scripts.test(host)]).toEqual([host, true]);
      expect(String(port)).toMatch(new RegExp(SCRIPT.match(/^PORT_RE='([^']+)'$/m)[1]));
    }
  });
});

describe('destinationsOf() and textOf()', () => {
  test('each host and port once, in the order of their text, whatever the order and the paths they came with', () => {
    expect(R.destinationsOf(['https://b.example/one', 'https://a.example:444/', 'https://b.example/two?x=1', null, 'nothing', 'http://b.example/', 'https://a.example/'])).toEqual([
      { host: 'a.example', port: 443 }, { host: 'a.example', port: 444 }, { host: 'b.example', port: 443 }, { host: 'b.example', port: 80 },
    ]);
    expect(R.destinationsOf([])).toEqual([]);
  });

  test('no more than the ceiling, which is the script\'s own', () => {
    const many = Array.from({ length: R.MAX_DESTINATIONS + 50 }, (_, i) => `https://h${i}.example/`);
    expect(R.destinationsOf(many)).toHaveLength(R.MAX_DESTINATIONS);
    expect(Number(SCRIPT.match(/^MAX_KNOWN=(\d+)$/m)[1])).toBe(R.MAX_DESTINATIONS);
  });

  test('the text: two comment lines, when it was written (to the second, UTC), the runs of the last day, then a line a destination', () => {
    const text = R.textOf({ destinations: [{ host: 'a.example', port: 443 }, { host: 'b.example', port: 8080 }], runsLastDay: 12, now: NOW });
    expect(text.split('\n')).toEqual([
      expect.stringMatching(/^# /), expect.stringMatching(/^# /),
      'written 2026-12-23T21:00:07Z', 'runs_last_day 12', 'host a.example 443', 'host b.example 8080', '',
    ]);
    // The words and the instant's form are those the script reads.
    for (const word of ['written)', 'runs_last_day)', 'host)']) expect(SCRIPT).toContain(`      ${word}`);
    expect(SCRIPT).toContain('[[ "$written" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$ ]]');
    expect(SCRIPT).toContain(`file="$dir/${R.FILE}"`);
  });

  test('a number of runs that is none is written as 0', () => {
    for (const runs of [-1, 1.5, NaN, null, undefined, '7', Infinity]) {
      expect([runs, R.textOf({ destinations: [], runsLastDay: runs, now: NOW }).split('\n')[3]]).toEqual([runs, 'runs_last_day 0']);
    }
    expect(R.textOf({ destinations: [], runsLastDay: 0, now: NOW }).endsWith('runs_last_day 0\n')).toBe(true);
  });
});

describe('where it applies, and where the file is', () => {
  test('a Docker host whose runs have a container of their own, and nowhere else', () => {
    expect(R.applies({ RUN_ISOLATION: 'isolated' })).toBe(true);
    expect(R.applies({ RUN_ISOLATION: 'isolated', KUBERNETES_SERVICE_HOST: '10.43.0.1' })).toBe(false);
    for (const mode of [undefined, '', 'local', 'pod', 'ISOLATED', 'isolated ']) expect([mode, R.applies({ RUN_ISOLATION: mode })]).toEqual([mode, false]);
  });

  test('next to the database, in data/, unless a setting names it', () => {
    expect(R.filePath({ OSCAR_DB_PATH: path.join('some', 'folder', 'oscar.db') })).toBe(path.join('some', 'folder', 'run-destinations.txt'));
    expect(path.basename(R.filePath({}))).toBe('run-destinations.txt');
    expect(path.basename(path.dirname(R.filePath({})))).toBe('data');
    expect(R.filePath({ OSCAR_RUN_DESTINATIONS_PATH: 'elsewhere.txt' })).toBe('elsewhere.txt');
  });
});

describe('writeKnown(): from the stored companies and credentials', () => {
  let dir; let file;
  const ids = { company: crypto.randomUUID(), other: crypto.randomUUID(), empty: crypto.randomUUID(), user: crypto.randomUUID() };
  const at = (ms) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
  const addRun = (companyId, status, queuedAt, sentTo = null) => db.run(
    'INSERT INTO runs (id, company_id, user_id, status, queued_at, api_base_used) VALUES (?, ?, ?, ?, ?, ?)',
    [crypto.randomUUID(), companyId, ids.user, status, queuedAt, sentTo]);

  beforeAll(() => {
    db.run('INSERT INTO companies (id, name, slug, api_base) VALUES (?, ?, ?, ?)', [ids.company, 'RD One', `rd-one-${ids.company.slice(0, 8)}`, 'https://api.rd-one.example/osdm/v3/secret-path?key=abc']);
    db.run('INSERT INTO companies (id, name, slug, api_base) VALUES (?, ?, ?, ?)', [ids.other, 'RD Two', `rd-two-${ids.other.slice(0, 8)}`, 'http://sim.rd-two.example:3002/gamma']);
    db.run('INSERT INTO companies (id, name, slug) VALUES (?, ?, ?)', [ids.empty, 'RD None', `rd-none-${ids.empty.slice(0, 8)}`]);
    db.run("INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, 'x', 'test_manager')", [ids.user, ids.company, `rd-${ids.user.slice(0, 8)}@rd-one.example`]);
    db.run("INSERT INTO tester_credentials (user_id, company_id, auth_mode, token_url) VALUES (?, ?, 'oauth2', ?)", [ids.user, ids.company, 'https://client:hidden-word@login.rd-one.example/realms/r/token']);
    db.run("INSERT INTO tester_credentials (user_id, company_id, auth_mode, token_url) VALUES (?, ?, 'oauth2', ?)", [ids.user, ids.other, '']);
    addRun(ids.company, 'COMPLETED', at(NOW - 3600e3));
    addRun(ids.company, 'COMPLETED', at(NOW - 23 * 3600e3));
    addRun(ids.other, 'COMPLETED', at(NOW - 60e3));
    // Not counted: older than a day, or not ended with checks.
    addRun(ids.company, 'COMPLETED', at(NOW - 25 * 3600e3));
    addRun(ids.company, 'FAILED', at(NOW - 3600e3));
    addRun(ids.other, 'QUEUED', at(NOW - 60e3));
    addRun(ids.other, 'CANCELLED', at(NOW - 60e3));
    // Where runs were sent: the endpoint of two days ago is still known, the one of four days ago no longer.
    addRun(ids.company, 'FAILED', at(NOW - 2 * 24 * 3600e3), 'https://former.rd-one.example:8443/osdm/old-path');
    addRun(ids.company, 'FAILED', at(NOW - 4 * 24 * 3600e3), 'https://long-gone.rd-one.example/osdm');
  });
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-rd-'));
    file = path.join(dir, 'run-destinations.txt');
  });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });
  afterAll(() => {
    db.run('DELETE FROM companies WHERE id IN (?, ?, ?)', [ids.company, ids.other, ids.empty]);
    db.run('DELETE FROM users WHERE id = ?', [ids.user]);
  });

  const write = (env = {}) => R.writeKnown({ all: db.all, get: db.get, now: NOW, env, file });

  test('the endpoints, the token addresses and OSCAR\'s own address: names and ports only', () => {
    const wrote = write({ APP_URL: 'https://oscar.rd.example/some/page' });
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    for (const line of ['host api.rd-one.example 443', 'host sim.rd-two.example 3002', 'host login.rd-one.example 443', 'host oscar.rd.example 443', 'host former.rd-one.example 8443']) {
      expect([line, lines.includes(line)]).toEqual([line, true]);
    }
    expect(lines.filter((l) => l.startsWith('host ')).length).toBe(wrote.destinations);
    expect(lines[2]).toBe('written 2026-12-23T21:00:07Z');
    expect(lines.some((l) => l.includes('long-gone'))).toBe(false);
    expect(R.RECENT_RUNS_MS).toBe(Number(SCRIPT.match(/^REMEMBER_S=(\d+)$/m)[1]) * 1000);
    // Nothing of an address but its host and port, and nothing of a person or a company.
    const text = fs.readFileSync(file, 'utf8');
    for (const word of ['secret-path', 'key=abc', 'client', 'hidden-word', 'realms', 'gamma', 'some/page', 'old-path', 'RD One', 'rd-one-', '@', ids.company, ids.user]) {
      expect([word, text.includes(word)]).toEqual([word, false]);
    }
    for (const line of lines.filter((l) => l && !l.startsWith('#'))) expect(line).toMatch(/^(written \S+|runs_last_day \d+|host [a-z0-9.-]+ \d+)$/);
  });

  test('the runs that ended with checks in the last day, whoever\'s they are', () => {
    const before = write().runsLastDay;
    // Three ended with checks in the last day; the failed, queued and cancelled ones and the one of 25 hours ago do not count.
    expect(before).toBe(3);
    addRun(ids.empty, 'COMPLETED', at(NOW - 5 * 60e3));
    expect(write().runsLastDay).toBe(before + 1);
    expect(fs.readFileSync(file, 'utf8')).toContain(`\nruns_last_day ${before + 1}\n`);
    // A day later, none of them counts.
    expect(R.runsOfLastDay({ all: db.all, get: db.get, now: NOW + 26 * 3600e3 })).toBe(0);
  });

  test('without an address of its own, OSCAR is not listed; the file is written whole, and nothing else is left beside it', () => {
    write({});
    expect(fs.readFileSync(file, 'utf8')).not.toContain('oscar.rd.example');
    write({ APP_URL: 'https://oscar.rd.example' });
    write({ APP_URL: 'not an address' });
    expect(fs.readFileSync(file, 'utf8')).not.toContain('oscar.rd.example');
    expect(fs.readdirSync(dir)).toEqual(['run-destinations.txt']);
    // Anyone on the host may read it: it holds nothing to hide (on Windows the mode says nothing).
    if (process.platform !== 'win32') expect(fs.statSync(file).mode & 0o777).toBe(0o644);
  });

  test('a folder that is not there: it throws, and the file of before stays', () => {
    write({});
    const kept = fs.readFileSync(file, 'utf8');
    expect(() => R.writeKnown({ all: db.all, get: db.get, now: NOW, env: {}, file: path.join(dir, 'missing', 'run-destinations.txt') })).toThrow();
    expect(fs.readFileSync(file, 'utf8')).toBe(kept);
  });
});

describe('schedule(): a moment after the start, then every five minutes, only where it applies', () => {
  const quiet = { warn: jest.fn() };
  beforeEach(() => { jest.useFakeTimers(); quiet.warn.mockClear(); });
  afterEach(() => { jest.useRealTimers(); });

  test('on a Kubernetes cluster, or with runs started in the server\'s container, nothing is ever written', () => {
    const all = jest.fn(() => []);
    for (const env of [{}, { RUN_ISOLATION: 'local' }, { RUN_ISOLATION: 'pod' }, { RUN_ISOLATION: 'isolated', KUBERNETES_SERVICE_HOST: '10.43.0.1' }]) {
      const stop = R.schedule({ all, get: jest.fn(), log: quiet, env });
      jest.advanceTimersByTime(3 * R.EVERY_MS);
      stop();
    }
    expect(all).not.toHaveBeenCalled();
  });

  test('where it applies: a first write, then one every five minutes, until stopped', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-rd-s-'));
    const env = { RUN_ISOLATION: 'isolated', OSCAR_RUN_DESTINATIONS_PATH: path.join(dir, 'run-destinations.txt') };
    const all = jest.fn((sql) => (sql.includes('api_base') ? [{ address: 'https://a.example/' }] : []));
    const get = jest.fn(() => ({ n: 0 }));
    const calls = () => all.mock.calls.filter(([sql]) => sql.includes('api_base')).length;
    const stop = R.schedule({ all, get, log: quiet, env, firstAfterMs: 1000 });
    expect(calls()).toBe(0);
    jest.advanceTimersByTime(1000);
    expect(calls()).toBe(1);
    expect(fs.readFileSync(env.OSCAR_RUN_DESTINATIONS_PATH, 'utf8')).toContain('host a.example 443\n');
    jest.advanceTimersByTime(R.EVERY_MS);
    expect(calls()).toBe(2);
    jest.advanceTimersByTime(2 * R.EVERY_MS);
    expect(calls()).toBe(4);
    stop();
    jest.advanceTimersByTime(5 * R.EVERY_MS);
    expect(calls()).toBe(4);
    expect(R.EVERY_MS).toBe(5 * 60 * 1000);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('a write that fails is said once in the log, without the server stopping, and tried again at the next turn', () => {
    // A folder of the test's own, in which the file's folder is not made.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-rd-f-'));
    const env = { RUN_ISOLATION: 'isolated', OSCAR_RUN_DESTINATIONS_PATH: path.join(dir, 'not-made', 'run-destinations.txt') };
    const stop = R.schedule({ all: () => [], get: () => ({ n: 0 }), log: quiet, env, firstAfterMs: 10 });
    jest.advanceTimersByTime(10);
    expect(quiet.warn).toHaveBeenCalledTimes(1);
    expect(quiet.warn.mock.calls[0][0]).toEqual({ err: 'ENOENT' });
    expect(quiet.warn.mock.calls[0][1]).toContain('run-destinations.txt');
    jest.advanceTimersByTime(R.EVERY_MS);
    expect(quiet.warn).toHaveBeenCalledTimes(2);
    stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('the server\'s entry file starts it, with its own reads of the database and its log', () => {
    const server = fs.readFileSync(path.join(REPO_ROOT, 'Oscar_Server', 'src', 'server.js'), 'utf8');
    expect(server).toContain("require('./utils/runDestinations').schedule({ all: dbAll, get: dbGet, log });");
  });
});
