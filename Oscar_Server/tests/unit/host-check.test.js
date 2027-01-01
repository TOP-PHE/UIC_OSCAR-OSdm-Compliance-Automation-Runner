// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * host-check.test.js — #1670: what the server reads of the daily check of a
 * Docker host (utils/hostCheck.js), and the metrics made of it. The file is
 * the host's: the server answers only what it knows of it. Since #1818 the
 * result also says what the check counted since its pass before: numbers and
 * instants.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const H = require('../../src/utils/hostCheck');
const metrics = require('../../src/utils/metrics');

const NOW = new Date('2026-12-23T06:00:00Z');
const okLine = (id) => ({ id, state: 'ok', codes: [], names: [], count: null });
const published = (over = {}) => ({
  format: 3, checked_at: '2026-12-23T05:10:00Z', release: 'release-2026.708',
  lines: H.LINES.map(okLine), ...over,
});
const lineOf = (view, id) => view.lines.find((line) => line.id === id);

describe('viewOf(): a result as the script writes it', () => {
  test('a host as published: eleven lines, all ok, in the order of LINES', () => {
    const view = H.viewOf(published(), NOW);
    expect(H.LINES).toEqual(['image', 'checkout', 'scripts', 'containers', 'proxy', 'ssh', 'firewall', 'alerting', 'destinations', 'sessions', 'fail2ban']);
    expect(view).toEqual({
      state: 'reported', checked_at: '2026-12-23T05:10:00Z', age_seconds: 3000, stale: false, release: 'release-2026.708',
      lines: H.LINES.map(okLine), counts: { ok: H.LINES.length, differs: 0, unknown: 0, skipped: 0 },
      ssh_attempts: null, ssh_sessions: null,
    });
  });

  test('a line that differs keeps its codes, names and count', () => {
    const lines = H.LINES.map(okLine);
    lines[1] = { id: 'checkout', state: 'differs', codes: ['files_changed'], names: [], count: 3 };
    lines[3] = { id: 'containers', state: 'differs', codes: ['container_image_differs'], names: ['oscar-loki', 'oscar-grafana'], count: null };
    lines[4] = { id: 'proxy', state: 'unknown', codes: ['proxy_not_read'], names: [], count: null };
    lines[6] = { id: 'firewall', state: 'skipped', codes: ['by_setting'], names: [], count: null };
    const view = H.viewOf(published({ lines }), NOW);
    expect(lineOf(view, 'checkout')).toEqual(lines[1]);
    expect(lineOf(view, 'containers')).toEqual(lines[3]);
    expect(view.counts).toEqual({ ok: H.LINES.length - 4, differs: 2, unknown: 1, skipped: 1 });
  });

  test('every word the lists hold is kept for its line, and only for its line', () => {
    for (const id of H.LINES) {
      const all = Object.values(H.CODES).flat();
      const lines = H.LINES.map(okLine).map((line) => (line.id === id ? { ...line, state: 'differs', codes: [...all, ...H.ANY_LINE] } : line));
      expect([id, lineOf(H.viewOf(published({ lines }), NOW), id).codes]).toEqual([id, [...new Set([...H.CODES[id], ...H.ANY_LINE])]]);
    }
  });

  test('the lists name every line, and no word twice in one line', () => {
    expect(Object.keys(H.CODES)).toEqual([...H.LINES]);
    for (const id of H.LINES) expect([id, new Set(H.CODES[id]).size]).toEqual([id, H.CODES[id].length]);
    expect(H.STATES).toEqual(['ok', 'differs', 'unknown', 'skipped']);
  });
});

describe('viewOf(): what the file may hold besides', () => {
  test('nothing the server does not know reaches the answer', () => {
    const lines = H.LINES.map(okLine);
    lines[0] = { id: 'image', state: 'differs', codes: ['server_runs_another_image', 'made_up', '/etc/shadow', 7, null], names: ['oscar', '/root/.ssh/id', 'a b', '<b>x</b>', 'ok.name-1_2', 9], count: 2, path: '/opt/OSCAR', secret: 's3cr3t' };
    lines.push({ id: 'backdoor', state: 'ok', codes: [], names: [] });
    const view = H.viewOf(published({ lines, host: 'vps.example', token: 'abc', release: 'release-2026.708; rm -rf /' }), NOW);
    expect(lineOf(view, 'image')).toEqual({ id: 'image', state: 'differs', codes: ['server_runs_another_image'], names: ['oscar', 'ok.name-1_2'], count: 2 });
    expect(view.lines.map((line) => line.id)).toEqual([...H.LINES]);
    expect(view.release).toBeNull();
    const text = JSON.stringify(view);
    for (const word of ['backdoor', 'made_up', 'shadow', '/root', '/opt', 's3cr3t', 'vps.example', 'abc', 'rm -rf', '<b>']) expect([word, text.includes(word)]).toEqual([word, false]);
  });

  test('a line the result lacks is said: it is not taken for a line as published', () => {
    const view = H.viewOf(published({ lines: H.LINES.filter((id) => id !== 'ssh').map(okLine) }), NOW);
    expect(lineOf(view, 'ssh')).toEqual({ id: 'ssh', state: 'unknown', codes: ['not_reported'], names: [], count: null });
    expect(view.counts).toEqual({ ok: H.LINES.length - 1, differs: 0, unknown: 1, skipped: 0 });
  });

  // #1685, #1818: the check installed before this server lacks the lines of a
  // later check. Its result says its format: such a line is told as one of a
  // later check, and is not counted as a line that could not be read (an
  // alert at every release).
  const LATER = ['destinations', 'sessions', 'fail2ban'];
  const older = { id: null, state: 'skipped', codes: ['older_check'], names: [], count: null };
  const missing = { id: null, state: 'unknown', codes: ['not_reported'], names: [], count: null };
  const saidOf = (view) => Object.fromEntries(LATER.map((id) => [id, lineOf(view, id)]));
  const each = (line) => Object.fromEntries(LATER.map((id) => [id, { ...line, id }]));

  test('each later line says the format of the check it came with', () => {
    expect(H.LINE_SINCE_FORMAT).toEqual({ destinations: 2, sessions: 3, fail2ban: 3 });
    expect(Object.keys(H.LINE_SINCE_FORMAT)).toEqual(LATER);
    expect(H.ANY_LINE).toContain('older_check');
  });

  test('a result of the first check (format 1) lacks the lines of a later check: said so, left out, not "could not be read"', () => {
    const before = H.LINES.filter((id) => !LATER.includes(id)).map(okLine);
    for (const format of [1, undefined, null, 0, -3, '2', 1.5, true]) {
      const view = H.viewOf(published({ format, lines: before }), NOW);
      expect([format, saidOf(view)]).toEqual([format, each(older)]);
      expect([format, view.counts]).toEqual([format, { ok: 8, differs: 0, unknown: 0, skipped: 3 }]);
    }
  });

  test('a result of the check of #1685 (format 2) has its own line and lacks the two of #1818', () => {
    const before = H.LINES.filter((id) => !['sessions', 'fail2ban'].includes(id)).map(okLine);
    const view = H.viewOf(published({ format: 2, lines: before }), NOW);
    expect(saidOf(view)).toEqual({ ...each(older), destinations: okLine('destinations') });
    expect(view.counts).toEqual({ ok: 9, differs: 0, unknown: 0, skipped: 2 });
    // Its own line, when it lacks it, is not excused.
    const without = H.viewOf(published({ format: 2, lines: before.filter((line) => line.id !== 'destinations') }), NOW);
    expect(saidOf(without)).toEqual({ ...each(older), destinations: { ...missing, id: 'destinations' } });
    // A check of before #1818 counted nothing of the attempts or the sessions.
    expect([view.ssh_attempts, view.ssh_sessions]).toEqual([null, null]);
  });

  test('a result of today\'s check (format 3 or later) that lacks a line is not excused; neither is an earlier line in any format', () => {
    const before = H.LINES.filter((id) => !LATER.includes(id)).map(okLine);
    for (const format of [3, 4, 40]) {
      const view = H.viewOf(published({ format, lines: before }), NOW);
      expect([format, saidOf(view)]).toEqual([format, each(missing)]);
      expect([format, view.counts]).toEqual([format, { ok: 8, differs: 0, unknown: 3, skipped: 0 }]);
    }
    const noSsh = H.viewOf(published({ format: 1, lines: before.filter((line) => line.id !== 'ssh') }), NOW);
    expect(lineOf(noSsh, 'ssh')).toMatchObject({ state: 'unknown', codes: ['not_reported'] });
    expect(noSsh.counts).toEqual({ ok: 7, differs: 0, unknown: 1, skipped: 3 });
  });

  test('a line a format 1 result does hold is read as it is', () => {
    const line = { id: 'destinations', state: 'differs', codes: ['unknown_destination'], names: [], count: 2 };
    expect(lineOf(H.viewOf(published({ format: 1, lines: [...H.LINES.filter((id) => id !== 'destinations').map(okLine), line] }), NOW), 'destinations')).toEqual(line);
  });

  test('the destinations a run reached that OSCAR does not know: their number, from a line that says so and nothing else', () => {
    const withLine = (line) => H.viewOf(published({ lines: [...H.LINES.filter((id) => id !== 'destinations').map(okLine), { id: 'destinations', names: [], ...line }] }), NOW);
    expect(H.unknownDestinationsOf(withLine({ state: 'differs', codes: ['unknown_destination'], count: 3 }))).toBe(3);
    expect(H.unknownDestinationsOf(withLine({ state: 'ok', codes: [], count: null }))).toBe(0);
    expect(H.unknownDestinationsOf(withLine({ state: 'ok', codes: ['unknown_destination'], count: 3 }))).toBe(0);
    expect(H.unknownDestinationsOf(withLine({ state: 'differs', codes: ['unknown_destination'], count: null }))).toBe(0);
    expect(H.unknownDestinationsOf(withLine({ state: 'differs', codes: ['unknown_destination'], count: -1 }))).toBe(0);
    expect(H.unknownDestinationsOf(withLine({ state: 'unknown', codes: ['nothing_noted'], count: 7 }))).toBe(0);
    // A line that differs for another reason, or for none it says, gives no count of destinations.
    expect(H.unknownDestinationsOf(withLine({ state: 'differs', codes: ['nothing_noted'], count: 7 }))).toBe(0);
    expect(H.unknownDestinationsOf(withLine({ state: 'differs', codes: [], count: 7 }))).toBe(0);
    expect(H.unknownDestinationsOf(withLine({ state: 'skipped', codes: ['noting_not_installed'], count: 7 }))).toBe(0);
    expect(H.unknownDestinationsOf({ state: 'none' })).toBe(0);
    expect(H.unknownDestinationsOf({ state: 'unreadable' })).toBe(0);
    // The words the script may say for the line are the server's, and no address is ever one of them.
    for (const code of H.CODES.destinations) expect(code).toMatch(/^[a-z0-9_]+$/);
    const odd = withLine({ state: 'differs', codes: ['unknown_destination', '203.0.113.9'], names: ['203.0.113.9', 'tcp/4444'], count: 1 });
    expect(lineOf(odd, 'destinations').codes).toEqual(['unknown_destination']);
  });

  test('a state the server does not know is "unknown", never "ok"', () => {
    for (const state of ['fine', 'OK', '', null, 1, undefined]) {
      const lines = H.LINES.map(okLine).map((line) => (line.id === 'ssh' ? { ...line, state } : line));
      expect([state, lineOf(H.viewOf(published({ lines }), NOW), 'ssh').state]).toEqual([state, 'unknown']);
    }
  });

  test('a line given twice counts once, as first given', () => {
    const lines = [...H.LINES.map(okLine), { id: 'ssh', state: 'differs', codes: ['passwords_accepted'], names: [], count: null }];
    const view = H.viewOf(published({ lines }), NOW);
    expect(lineOf(view, 'ssh').state).toBe('ok');
    const first = [{ id: 'ssh', state: 'differs', codes: ['passwords_accepted'], names: [], count: null }, ...H.LINES.map(okLine)];
    expect(lineOf(H.viewOf(published({ lines: first }), NOW), 'ssh').state).toBe('differs');
  });

  test('names: a word each, once, twelve at most; a count is a whole number or nothing', () => {
    const names = Array.from({ length: 20 }, (_, i) => `oscar-${i}`);
    const lines = H.LINES.map(okLine).map((line) => (line.id === 'containers' ? { ...line, state: 'differs', codes: ['container_image_differs'], names: [...names, 'oscar-0'] } : line));
    expect(lineOf(H.viewOf(published({ lines }), NOW), 'containers').names).toEqual(names.slice(0, 12));
    for (const count of [-1, 1.5, '3', Number.MAX_SAFE_INTEGER + 1, null, {}]) {
      const counted = H.LINES.map(okLine).map((line) => (line.id === 'checkout' ? { ...line, count } : line));
      expect([count, lineOf(H.viewOf(published({ lines: counted }), NOW), 'checkout').count]).toEqual([count, null]);
    }
    expect(NAME_OF('a'.repeat(60))).toBe(true);
    expect(NAME_OF('a'.repeat(61))).toBe(false);
  });

  test('what is not a result is unreadable', () => {
    for (const raw of [null, undefined, 'text', 7, [], [published()], {}, published({ checked_at: 'yesterday' }), published({ checked_at: '2026-13-45T00:00:00Z' }),
      published({ checked_at: 1797000000 }), published({ lines: 'all ok' }), published({ lines: null })]) {
      expect([JSON.stringify(raw), H.viewOf(raw, NOW)]).toEqual([JSON.stringify(raw), { state: 'unreadable' }]);
    }
  });

  test('lines that are no objects are passed over, and only the first of a long list are read', () => {
    const view = H.viewOf(published({ lines: [null, 'ssh', 3, ...H.LINES.map(okLine)] }), NOW);
    expect(view.counts.ok).toBe(H.LINES.length);
    const long = [...Array.from({ length: 4 * H.LINES.length }, () => ({ id: 'nothing' })), ...H.LINES.map(okLine)];
    expect(H.viewOf(published({ lines: long }), NOW).counts).toEqual({ ok: 0, differs: 0, unknown: H.LINES.length, skipped: 0 });
  });
});

describe('viewOf(): what the check counted since its pass before (#1818)', () => {
  const attempts = { since: '2026-12-22T05:10:00Z', refused: 214, banned: 9 };
  const sessions = { since: '2026-12-22T05:10:00Z', persons: 2, promotions: 1 };
  const counted = (over) => H.viewOf(published({ ssh_attempts: attempts, ssh_sessions: sessions, ...over }), NOW);

  test('the attempts refused and the addresses banned, the sessions of a person and of a promotion, each since an instant', () => {
    const view = counted();
    expect(view.ssh_attempts).toEqual(attempts);
    expect(view.ssh_sessions).toEqual(sessions);
    expect(counted({ ssh_attempts: { since: '2026-12-22T05:10:00Z', refused: 0, banned: 0 } }).ssh_attempts).toEqual({ since: '2026-12-22T05:10:00Z', refused: 0, banned: 0 });
  });

  test('fail2ban\'s totals, which the script keeps for its next pass, and anything else beside the numbers, do not reach the answer', () => {
    const view = counted({
      fail2ban_totals: { started: 1797000000, failed: 999, banned: 88 },
      ssh_attempts: { ...attempts, addresses: ['203.0.113.9'], last: '203.0.113.9' },
      ssh_sessions: { ...sessions, accounts: ['root'], keys: ['SHA256:x'], from: '198.51.100.7' },
    });
    expect(view).not.toHaveProperty('fail2ban_totals');
    expect(view.ssh_attempts).toEqual(attempts);
    expect(view.ssh_sessions).toEqual(sessions);
    const text = JSON.stringify(view);
    for (const word of ['203.0.113.9', '198.51.100.7', 'root', 'SHA256', '999', '1797000000']) expect([word, text.includes(word)]).toEqual([word, false]);
  });

  test('an instant the check could not tell is null, and the numbers are kept: they are then counted from fail2ban\'s own start', () => {
    for (const since of [null, undefined, 'yesterday', 1797000000, '2026-13-45T00:00:00Z', '<b>x</b>']) {
      expect([since, counted({ ssh_attempts: { ...attempts, since } }).ssh_attempts]).toEqual([since, { since: null, refused: 214, banned: 9 }]);
    }
  });

  test('both numbers, whole and from 0, or nothing: a number is never made up', () => {
    const bad = [-1, 1.5, '3', null, undefined, Number.MAX_SAFE_INTEGER + 1, 1e9 + 1, {}, [], true, Number.NaN];
    for (const value of bad) {
      expect([value, counted({ ssh_attempts: { ...attempts, refused: value } }).ssh_attempts]).toEqual([value, null]);
      expect([value, counted({ ssh_attempts: { ...attempts, banned: value } }).ssh_attempts]).toEqual([value, null]);
      expect([value, counted({ ssh_sessions: { ...sessions, persons: value } }).ssh_sessions]).toEqual([value, null]);
      expect([value, counted({ ssh_sessions: { ...sessions, promotions: value } }).ssh_sessions]).toEqual([value, null]);
    }
    expect(counted({ ssh_attempts: { ...attempts, refused: 1e9 } }).ssh_attempts.refused).toBe(1e9);
    for (const entry of [null, undefined, 'none', 7, [], [attempts], {}]) {
      expect([JSON.stringify(entry), counted({ ssh_attempts: entry, ssh_sessions: entry })]).toMatchObject([JSON.stringify(entry), { ssh_attempts: null, ssh_sessions: null }]);
    }
  });

  test('the two are read apart: one that is missing does not take the other away', () => {
    expect(counted({ ssh_attempts: null })).toMatchObject({ ssh_attempts: null, ssh_sessions: sessions });
    expect(counted({ ssh_sessions: null })).toMatchObject({ ssh_attempts: attempts, ssh_sessions: null });
    // The numbers of one are not read under the names of the other.
    expect(counted({ ssh_attempts: sessions, ssh_sessions: attempts })).toMatchObject({ ssh_attempts: null, ssh_sessions: null });
  });

  test('the words of the two lines name no address, no account and no key', () => {
    for (const code of [...H.CODES.sessions, ...H.CODES.fail2ban]) expect(code).toMatch(/^[a-z0-9_]+$/);
    const lines = H.LINES.map(okLine).map((line) => (line.id === 'fail2ban' ? { ...line, state: 'differs', codes: ['no_sshd_jail', '203.0.113.9'], names: ['203.0.113.9'], count: 3 } : line));
    expect(lineOf(H.viewOf(published({ lines }), NOW), 'fail2ban')).toEqual({ id: 'fail2ban', state: 'differs', codes: ['no_sshd_jail'], names: [], count: 3 });
  });

  test('a line that looks at addresses keeps no name: an address reads as one', () => {
    expect(H.NAMELESS).toEqual(['destinations', 'sessions', 'fail2ban']);
    const names = ['203.0.113.9', 'oscar', '2001-db8--7', 'root'];
    for (const id of H.LINES) {
      const lines = H.LINES.map(okLine).map((line) => (line.id === id ? { ...line, state: 'differs', names } : line));
      expect([id, lineOf(H.viewOf(published({ lines }), NOW), id).names]).toEqual([id, H.NAMELESS.includes(id) ? [] : names]);
    }
  });
});

// The rule a name is held to, as the answer shows it.
function NAME_OF(name) {
  const lines = H.LINES.map(okLine).map((line) => (line.id === 'scripts' ? { ...line, names: [name] } : line));
  return lineOf(H.viewOf(published({ lines }), NOW), 'scripts').names.length === 1;
}

describe('viewOf(): how old the result is', () => {
  const at = (iso) => H.viewOf(published({ checked_at: iso }), NOW);
  test('a check of the last two days is not stale; an older one is', () => {
    expect(at('2026-12-21T06:00:00Z')).toMatchObject({ age_seconds: 2 * 86400, stale: false });
    expect(at('2026-12-21T05:59:59Z')).toMatchObject({ age_seconds: 2 * 86400 + 1, stale: true });
    expect(H.STALE_AFTER_S).toBe(2 * 86400);
  });
  test('a result dated after now is not a check of this clock: stale past an hour ahead', () => {
    expect(at('2026-12-23T06:00:00Z')).toMatchObject({ age_seconds: 0, stale: false });
    expect(at('2026-12-23T07:00:00Z')).toMatchObject({ age_seconds: 0, stale: false });
    expect(at('2026-12-23T07:00:01Z')).toMatchObject({ age_seconds: 0, stale: true });
    expect(at('2036-01-01T00:00:00Z')).toMatchObject({ age_seconds: 0, stale: true });
  });
});

describe('readHostCheck(): the file', () => {
  let dir; let file;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-hc-')); file = path.join(dir, 'host-check.json'); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  test('none yet', () => {
    expect(H.readHostCheck({ file, now: NOW })).toEqual({ state: 'none' });
  });
  test('a result is read', () => {
    fs.writeFileSync(file, JSON.stringify(published()));
    expect(H.readHostCheck({ file, now: NOW })).toMatchObject({ state: 'reported', counts: { ok: H.LINES.length } });
  });
  test('what is not JSON, a folder, or a file over the size it can have, is unreadable', () => {
    fs.writeFileSync(file, '{ "format": 1,');
    expect(H.readHostCheck({ file, now: NOW })).toEqual({ state: 'unreadable' });
    fs.writeFileSync(file, JSON.stringify(published({ pad: 'x'.repeat(H.MAX_BYTES) })));
    expect(H.readHostCheck({ file, now: NOW })).toEqual({ state: 'unreadable' });
    fs.rmSync(file);
    fs.mkdirSync(file);
    expect(H.readHostCheck({ file, now: NOW })).toEqual({ state: 'unreadable' });
  });
  test('it is looked for beside the database, or where the setting says', () => {
    expect(H.statusPath({ OSCAR_DB_PATH: path.join('x', 'data', 'oscar.db') })).toBe(path.join('x', 'data', 'host-check.json'));
    expect(H.statusPath({ OSCAR_HOST_CHECK_PATH: path.join('y', 'hc.json'), OSCAR_DB_PATH: path.join('x', 'oscar.db') })).toBe(path.join('y', 'hc.json'));
    expect(path.basename(H.statusPath({}))).toBe('host-check.json');
  });
});

describe('measuresOf(): what the metrics say', () => {
  test('no result, or an unreadable one: nothing reported, no last run, no line', () => {
    for (const view of [{ state: 'none' }, { state: 'unreadable' }]) {
      expect(H.measuresOf(view)).toEqual({ reported: 0, lastRun: 0, lines: { ok: 0, differs: 0, unknown: 0, skipped: 0 }, unknownDestinations: 0, sshAttempts: null });
    }
  });
  test('a result: when it ran, and its lines by state', () => {
    const lines = H.LINES.map(okLine);
    lines[5] = { id: 'ssh', state: 'differs', codes: ['passwords_accepted'], names: [], count: null };
    lines[7] = { id: 'alerting', state: 'skipped', codes: ['not_installed'], names: [], count: null };
    expect(H.measuresOf(H.viewOf(published({ lines }), NOW))).toEqual({
      reported: 1, lastRun: Date.parse('2026-12-23T05:10:00Z') / 1000, lines: { ok: H.LINES.length - 2, differs: 1, unknown: 0, skipped: 1 }, unknownDestinations: 0, sshAttempts: null,
    });
    lines[8] = { id: 'destinations', state: 'differs', codes: ['unknown_destination'], names: [], count: 4 };
    expect(H.measuresOf(H.viewOf(published({ lines }), NOW))).toMatchObject({ lines: { ok: H.LINES.length - 3, differs: 2, unknown: 0, skipped: 1 }, unknownDestinations: 4 });
  });
  test('#1818: what the check counted of the attempts, when it counted them', () => {
    const attempts = { since: '2026-12-22T05:10:00Z', refused: 214, banned: 9 };
    expect(H.measuresOf(H.viewOf(published({ ssh_attempts: attempts }), NOW)).sshAttempts).toEqual(attempts);
    expect(H.measuresOf(H.viewOf(published({ ssh_attempts: { ...attempts, refused: -1 } }), NOW)).sshAttempts).toBeNull();
    expect(H.measuresOf(H.viewOf(published(), NOW)).sshAttempts).toBeNull();
    // The sessions are no measure of the check: the server reads them from the file of their own.
    expect(H.measuresOf(H.viewOf(published({ ssh_sessions: { since: null, persons: 1, promotions: 1 } }), NOW))).not.toHaveProperty('sshSessions');
  });
  test('a stale result keeps the time it ran; one dated after now has none', () => {
    expect(H.measuresOf(H.viewOf(published({ checked_at: '2026-12-01T05:10:00Z' }), NOW)).lastRun).toBe(Date.parse('2026-12-01T05:10:00Z') / 1000);
    expect(H.measuresOf(H.viewOf(published({ checked_at: '2036-01-01T00:00:00Z' }), NOW))).toMatchObject({ reported: 1, lastRun: 0 });
    expect(H.measuresOf(H.viewOf(published({ checked_at: '2026-12-23T06:30:00Z' }), NOW)).lastRun).toBe(Date.parse('2026-12-23T06:30:00Z') / 1000);
  });
});

describe('the metrics, read at each scrape', () => {
  let dir; let before;
  const scraped = async () => Object.fromEntries((await metrics.register.metrics()).split('\n')
    .filter((l) => l.startsWith('oscar_host_check')).map((l) => [l.slice(0, l.lastIndexOf(' ')), Number(l.slice(l.lastIndexOf(' ') + 1))]));
  beforeEach(() => {
    before = process.env.OSCAR_HOST_CHECK_PATH;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-hc-metrics-'));
    process.env.OSCAR_HOST_CHECK_PATH = path.join(dir, 'host-check.json');
  });
  afterEach(() => {
    if (before === undefined) delete process.env.OSCAR_HOST_CHECK_PATH; else process.env.OSCAR_HOST_CHECK_PATH = before;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('no result: reported 0, last run 0, every state 0', async () => {
    expect(await scraped()).toEqual({
      oscar_host_check_reported: 0, oscar_host_check_last_run_timestamp_seconds: 0,
      'oscar_host_check_lines{state="ok"}': 0, 'oscar_host_check_lines{state="differs"}': 0,
      'oscar_host_check_lines{state="unknown"}': 0, 'oscar_host_check_lines{state="skipped"}': 0,
    });
  });
  test('a result, then a newer one, then none: each scrape says what the file says then', async () => {
    const checkedAt = new Date(Date.now() - 600e3).toISOString().slice(0, 19) + 'Z';
    const lines = H.LINES.map(okLine);
    lines[0] = { id: 'image', state: 'differs', codes: ['server_runs_another_image'], names: [], count: null };
    lines[2] = { id: 'scripts', state: 'unknown', codes: ['no_script_installed'], names: [], count: null };
    fs.writeFileSync(process.env.OSCAR_HOST_CHECK_PATH, JSON.stringify(published({ checked_at: checkedAt, lines })));
    expect(await scraped()).toEqual({
      oscar_host_check_reported: 1, oscar_host_check_last_run_timestamp_seconds: Date.parse(checkedAt) / 1000,
      'oscar_host_check_lines{state="ok"}': H.LINES.length - 2, 'oscar_host_check_lines{state="differs"}': 1,
      'oscar_host_check_lines{state="unknown"}': 1, 'oscar_host_check_lines{state="skipped"}': 0,
    });
    // #1685: the number of destinations OSCAR does not know, and 0 for any other result.
    const unknownDestinations = async () => Number((await metrics.register.metrics()).split('\n').find((l) => l.startsWith('oscar_run_destinations_unknown ')).split(' ')[1]);
    expect(await unknownDestinations()).toBe(0);
    lines[8] = { id: 'destinations', state: 'differs', codes: ['unknown_destination'], names: [], count: 5 };
    fs.writeFileSync(process.env.OSCAR_HOST_CHECK_PATH, JSON.stringify(published({ checked_at: checkedAt, lines })));
    expect(await unknownDestinations()).toBe(5);
    fs.writeFileSync(process.env.OSCAR_HOST_CHECK_PATH, '{ not json');
    expect(await unknownDestinations()).toBe(0);
    fs.writeFileSync(process.env.OSCAR_HOST_CHECK_PATH, JSON.stringify(published({ checked_at: checkedAt })));
    expect((await scraped())['oscar_host_check_lines{state="ok"}']).toBe(H.LINES.length);
    fs.writeFileSync(process.env.OSCAR_HOST_CHECK_PATH, 'not a result');
    expect(await scraped()).toMatchObject({ oscar_host_check_reported: 0, oscar_host_check_last_run_timestamp_seconds: 0, 'oscar_host_check_lines{state="ok"}': 0 });
    fs.rmSync(process.env.OSCAR_HOST_CHECK_PATH);
    expect((await scraped()).oscar_host_check_reported).toBe(0);
  });
  test('the states of the metric are the module\'s', () => {
    expect(metrics.HOST_CHECK_STATES).toBe(H.STATES);
  });

  // #1818: two gauges of numbers and a third that says whether they are a count.
  test('the attempts refused and the addresses banned: the check\'s numbers while it counted them; otherwise 0, said not to be a count', async () => {
    const attempts = async () => Object.fromEntries((await metrics.register.metrics()).split('\n')
      .filter((l) => /^oscar_host_ssh_(attempts_counted|attempts_refused|addresses_banned)\b/.test(l)).map((l) => l.split(' ')).map(([name, value]) => [name.replace('oscar_host_ssh_', ''), Number(value)]));
    const checkedAt = new Date(Date.now() - 600e3).toISOString().slice(0, 19) + 'Z';
    const write = (over) => fs.writeFileSync(process.env.OSCAR_HOST_CHECK_PATH, JSON.stringify(published({ checked_at: checkedAt, ...over })));
    const NONE = { attempts_counted: 0, attempts_refused: 0, addresses_banned: 0 };
    expect(await attempts()).toEqual(NONE);
    write({ ssh_attempts: { since: checkedAt, refused: 214, banned: 9 } });
    expect(await attempts()).toEqual({ attempts_counted: 1, attempts_refused: 214, addresses_banned: 9 });
    // A day with no attempt is a count too.
    write({ ssh_attempts: { since: null, refused: 0, banned: 0 } });
    expect(await attempts()).toEqual({ attempts_counted: 1, attempts_refused: 0, addresses_banned: 0 });
    // fail2ban not read at the next check: the numbers of the day before are not kept.
    write({ ssh_attempts: { since: checkedAt, refused: 3, banned: 1 } });
    expect(await attempts()).toEqual({ attempts_counted: 1, attempts_refused: 3, addresses_banned: 1 });
    write({ ssh_attempts: null });
    expect(await attempts()).toEqual(NONE);
    write({ ssh_attempts: { since: checkedAt, refused: 3, banned: -1 } });
    expect(await attempts()).toEqual(NONE);
    fs.writeFileSync(process.env.OSCAR_HOST_CHECK_PATH, '{ not json');
    expect(await attempts()).toEqual(NONE);
    fs.rmSync(process.env.OSCAR_HOST_CHECK_PATH);
    expect(await attempts()).toEqual(NONE);
    // The three carry no label: a number each, nothing that names a caller.
    const text = await metrics.register.metrics();
    for (const name of ['attempts_counted', 'attempts_refused', 'addresses_banned']) {
      expect(text).toMatch(new RegExp(`^# TYPE oscar_host_ssh_${name} gauge$`, 'm'));
      expect(text).not.toMatch(new RegExp(`^oscar_host_ssh_${name}\\{`, 'm'));
    }
  });
});
