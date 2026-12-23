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
 * the host's: the server answers only what it knows of it.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const H = require('../../src/utils/hostCheck');
const metrics = require('../../src/utils/metrics');

const NOW = new Date('2026-12-23T06:00:00Z');
const okLine = (id) => ({ id, state: 'ok', codes: [], names: [], count: null });
const published = (over = {}) => ({
  format: 2, checked_at: '2026-12-23T05:10:00Z', release: 'release-2026.708',
  lines: H.LINES.map(okLine), ...over,
});
const lineOf = (view, id) => view.lines.find((line) => line.id === id);

describe('viewOf(): a result as the script writes it', () => {
  test('a host as published: nine lines, all ok, in the order of LINES', () => {
    const view = H.viewOf(published(), NOW);
    expect(view).toEqual({
      state: 'reported', checked_at: '2026-12-23T05:10:00Z', age_seconds: 3000, stale: false, release: 'release-2026.708',
      lines: H.LINES.map(okLine), counts: { ok: H.LINES.length, differs: 0, unknown: 0, skipped: 0 },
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
    expect(view.counts).toEqual({ ok: 5, differs: 2, unknown: 1, skipped: 1 });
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
    expect(view.counts).toEqual({ ok: 8, differs: 0, unknown: 1, skipped: 0 });
  });

  // #1685: the check installed before this server has no line `destinations`. Its
  // result says its format: the line is told as one of a later check, and is
  // not counted as a line that could not be read (an alert at every release).
  test('a result of the check installed before (format 1) lacks the line of a later check: said so, left out, not "could not be read"', () => {
    const before = H.LINES.filter((id) => id !== 'destinations').map(okLine);
    for (const format of [1, undefined, null, 0, -3, '2', 1.5, true]) {
      const view = H.viewOf(published({ format, lines: before }), NOW);
      expect([format, lineOf(view, 'destinations')]).toEqual([format, { id: 'destinations', state: 'skipped', codes: ['older_check'], names: [], count: null }]);
      expect([format, view.counts]).toEqual([format, { ok: 8, differs: 0, unknown: 0, skipped: 1 }]);
    }
    expect(H.LINE_SINCE_FORMAT).toEqual({ destinations: 2 });
    expect(H.ANY_LINE).toContain('older_check');
  });

  test('a result of today\'s check (format 2 or later) that lacks that line is not excused; neither is an earlier line in any format', () => {
    const before = H.LINES.filter((id) => id !== 'destinations').map(okLine);
    for (const format of [2, 3, 40]) {
      expect([format, lineOf(H.viewOf(published({ format, lines: before }), NOW), 'destinations')]).toEqual([format, { id: 'destinations', state: 'unknown', codes: ['not_reported'], names: [], count: null }]);
    }
    const noSsh = H.viewOf(published({ format: 1, lines: before.filter((line) => line.id !== 'ssh') }), NOW);
    expect(lineOf(noSsh, 'ssh')).toMatchObject({ state: 'unknown', codes: ['not_reported'] });
    expect(noSsh.counts).toEqual({ ok: 7, differs: 0, unknown: 1, skipped: 1 });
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
      expect(H.measuresOf(view)).toEqual({ reported: 0, lastRun: 0, lines: { ok: 0, differs: 0, unknown: 0, skipped: 0 }, unknownDestinations: 0 });
    }
  });
  test('a result: when it ran, and its lines by state', () => {
    const lines = H.LINES.map(okLine);
    lines[5] = { id: 'ssh', state: 'differs', codes: ['passwords_accepted'], names: [], count: null };
    lines[7] = { id: 'alerting', state: 'skipped', codes: ['not_installed'], names: [], count: null };
    expect(H.measuresOf(H.viewOf(published({ lines }), NOW))).toEqual({
      reported: 1, lastRun: Date.parse('2026-12-23T05:10:00Z') / 1000, lines: { ok: 7, differs: 1, unknown: 0, skipped: 1 }, unknownDestinations: 0,
    });
    lines[8] = { id: 'destinations', state: 'differs', codes: ['unknown_destination'], names: [], count: 4 };
    expect(H.measuresOf(H.viewOf(published({ lines }), NOW))).toMatchObject({ lines: { ok: 6, differs: 2, unknown: 0, skipped: 1 }, unknownDestinations: 4 });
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
      'oscar_host_check_lines{state="ok"}': 7, 'oscar_host_check_lines{state="differs"}': 1,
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
});
