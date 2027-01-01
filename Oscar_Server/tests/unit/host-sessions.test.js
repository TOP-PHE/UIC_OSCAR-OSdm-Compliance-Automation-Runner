// Copyright [2027] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * host-sessions.test.js — #1818: what the server reads of the sessions
 * opened over SSH on a Docker host (utils/hostSessions.js), and the metrics
 * made of it. The file is the host's: the server tells only what has the
 * form the host's script writes, and a session is told all the same when a
 * member of it has another form.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const S = require('../../src/utils/hostSessions');
const metrics = require('../../src/utils/metrics');

const NOW = new Date('2027-01-01T10:05:00Z');
const KEY = `ED25519 SHA256:${'Ab1+/'.repeat(8)}abc`;
const session = (over = {}) => ({ opened_at: '2027-01-01T10:00:00Z', account: 'ubuntu', method: 'publickey', key: KEY, key_name: 'laptop', from: '192.0.2.7', ...over });
const told = (over = {}) => ({ opened: '2027-01-01T10:00:00Z', account: 'ubuntu', method: 'publickey', key: KEY, key_name: 'laptop', from: '192.0.2.7', ...over });
const written = (over = {}) => ({ format: 1, read_at: '2027-01-01T10:04:30Z', sessions: [session()], ...over });

describe('viewOf(): a file as the script writes it', () => {
  test('when the journal was last read, and the sessions of a person, each with its six members', () => {
    expect(S.viewOf(written(), NOW)).toEqual({ state: 'reported', read_at: '2027-01-01T10:04:30Z', age_seconds: 30, ahead: false, sessions: [told()] });
  });

  test('no session since: a file with none is still the script\'s', () => {
    expect(S.viewOf(written({ sessions: [] }), NOW)).toEqual({ state: 'reported', read_at: '2027-01-01T10:04:30Z', age_seconds: 30, ahead: false, sessions: [] });
  });

  test('a session signed in without a key has none, and a key may have no name', () => {
    const view = S.viewOf(written({ sessions: [session({ method: 'password', key: '', key_name: '' }), session({ opened_at: '2027-01-01T10:01:00Z', key_name: '' })] }), NOW);
    expect(view.sessions).toEqual([told({ method: 'password', key: '', key_name: '' }), told({ opened: '2027-01-01T10:01:00Z', key_name: '' })]);
    expect(S.UNREAD).toBe('unread');
  });

  test('the forms take what sshd writes: accounts, ways to sign in, kinds of key, IPv4 and IPv6 addresses', () => {
    const fine = {
      account: ['root', 'ubuntu', 'deploy', 'a', 'svc_backup', 'first.last', 'user-1', '_apt', 'u'.repeat(64)],
      method: ['publickey', 'password', 'keyboard-interactive/pam', 'hostbased', 'gssapi-with-mic', 'none'],
      key: [KEY, `RSA SHA256:${'a'.repeat(43)}`, `ECDSA SHA256:${'B'.repeat(43)}`, `ED25519-SK SHA256:${'0'.repeat(43)}`, `ECDSA-SK SHA256:${'/'.repeat(43)}`, `ED25519-CERT SHA256:${'+'.repeat(43)}`],
      key_name: ['laptop', 'me@laptop', 'deploy-key', 'a', 'key_2027.01', 'phe+work@host', 'k'.repeat(64)],
      from: ['192.0.2.7', '203.0.113.255', '2001:db8::7', '::1', 'fe80::1%eth0', '2001:db8:0:0:0:0:0:7', '::ffff:192.0.2.7'],
    };
    for (const [name, values] of Object.entries(fine)) {
      for (const value of values) expect([name, value, S.viewOf(written({ sessions: [session({ [name]: value })] }), NOW).sessions[0][name]]).toEqual([name, value, value]);
    }
    expect(Object.keys(S.FORMS)).toEqual(Object.keys(fine));
  });
});

describe('viewOf(): what the file may hold besides', () => {
  test('a member of another form is told "unread", and the session is told all the same: never dropped', () => {
    const odd = {
      account: ['', 'a b', 'root;id', '<b>x</b>', '{{ x }}', '-rf', 'u'.repeat(65), 7, null, undefined, ['root'], 'ro\not'],
      method: ['', 'PublicKey', 'public key', 'p'.repeat(41), 3, null, '$(id)'],
      key: ['SHA256:abc', `ED25519 SHA256:${'a'.repeat(42)}`, `ED25519 SHA256:${'a'.repeat(44)}`, `ED25519 MD5:${'a'.repeat(43)}`, `ed25519 SHA256:${'a'.repeat(43)}`, `ED25519  SHA256:${'a'.repeat(43)}`, `${KEY} x`, 9, null, undefined],
      key_name: ['a b', '<i>n</i>', 'n'.repeat(65), '-n', '{{n}}', 'a"b', 4, null, undefined],
      from: ['', 'localhost', 'host.example', '192.0.2', '192.0.2.7 x', '192.0.2.7/24', 'a:b:c:g::1', '::1%eth0;id', '1'.repeat(90), 5, null],
    };
    for (const [name, values] of Object.entries(odd)) {
      for (const value of values) {
        const view = S.viewOf(written({ sessions: [session({ [name]: value })] }), NOW);
        expect([name, value, view.sessions]).toEqual([name, value, [told({ [name]: 'unread' })]]);
      }
    }
    // Every member at once: the session is still one, with its instant.
    const all = S.viewOf(written({ sessions: [{ opened_at: '2027-01-01T10:00:00Z' }] }), NOW);
    expect(all.sessions).toEqual([{ opened: '2027-01-01T10:00:00Z', account: 'unread', method: 'unread', key: 'unread', key_name: 'unread', from: 'unread' }]);
  });

  test('only a key and its name may be empty', () => {
    expect(S.viewOf(written({ sessions: [session({ key: '', key_name: '' })] }), NOW).sessions[0]).toMatchObject({ key: '', key_name: '' });
    for (const name of ['account', 'method', 'from']) {
      expect([name, S.viewOf(written({ sessions: [session({ [name]: '' })] }), NOW).sessions[0][name]]).toEqual([name, 'unread']);
    }
  });

  test('nothing else a session holds reaches the answer', () => {
    const view = S.viewOf(written({ sessions: [session({ port: 50122, host: 'vps.example', secret: 's3cr3t', kind: 'person' })], host: 'vps.example' }), NOW);
    expect(view.sessions).toEqual([told()]);
    const text = JSON.stringify(view);
    for (const word of ['50122', 'vps.example', 's3cr3t', 'person']) expect([word, text.includes(word)]).toEqual([word, false]);
  });

  test('an entry without the instant it was opened at is no session', () => {
    const entries = [null, 'ubuntu', 7, [], [session()], {}, session({ opened_at: 'now' }), session({ opened_at: '2027-13-45T00:00:00Z' }), session({ opened_at: 1798800000 }), session({ opened_at: undefined })];
    expect(S.viewOf(written({ sessions: [...entries, session()] }), NOW).sessions).toEqual([told()]);
    expect(S.viewOf(written({ sessions: entries }), NOW).sessions).toEqual([]);
  });

  test('a session given twice is told once; two that differ by one member are two', () => {
    expect(S.viewOf(written({ sessions: [session(), session(), session()] }), NOW).sessions).toEqual([told()]);
    for (const [name, other] of [['account', 'root'], ['method', 'password'], ['key', `RSA SHA256:${'a'.repeat(43)}`], ['key_name', 'desktop'], ['from', '192.0.2.8'], ['opened_at', '2027-01-01T10:00:01Z']]) {
      expect([name, S.viewOf(written({ sessions: [session(), session({ [name]: other })] }), NOW).sessions.length]).toEqual([name, 2]);
    }
  });

  test('the last fifty of a long list are told', () => {
    const many = Array.from({ length: 80 }, (_, i) => session({ opened_at: `2027-01-01T09:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}Z` }));
    const view = S.viewOf(written({ sessions: many }), NOW);
    expect(view.sessions).toHaveLength(50);
    expect(S.MAX_SESSIONS).toBe(50);
    expect(view.sessions[0].opened).toBe(many[30].opened_at);
    expect(view.sessions[49].opened).toBe(many[79].opened_at);
  });

  test('what is not a file of the script is unreadable', () => {
    for (const raw of [null, undefined, 'text', 7, [], [written()], {}, written({ read_at: 'yesterday' }), written({ read_at: '2027-13-45T00:00:00Z' }), written({ read_at: 1798800000 }),
      written({ read_at: undefined }), written({ sessions: 'none' }), written({ sessions: null }), written({ sessions: {} })]) {
      expect([JSON.stringify(raw), S.viewOf(raw, NOW)]).toEqual([JSON.stringify(raw), { state: 'unreadable' }]);
    }
  });
});

describe('viewOf(): how old the file is', () => {
  const at = (iso) => S.viewOf(written({ read_at: iso }), NOW);
  test('a session is told while the file is of the last six hours: a script that stopped tells nothing for ever', () => {
    expect(S.TOLD_FOR_S).toBe(6 * 3600);
    expect(at('2027-01-01T04:05:00Z')).toMatchObject({ state: 'reported', age_seconds: 6 * 3600, sessions: [told()] });
    expect(at('2027-01-01T04:04:59Z')).toMatchObject({ state: 'reported', age_seconds: 6 * 3600 + 1, ahead: false, sessions: [] });
    expect(at('2026-12-01T00:00:00Z')).toMatchObject({ state: 'reported', sessions: [] });
  });
  test('a file dated after now is not of this clock past an hour ahead: nothing of it is told, and it is no reading', () => {
    expect(at('2027-01-01T10:05:00Z')).toMatchObject({ age_seconds: 0, ahead: false, sessions: [told()] });
    expect(at('2027-01-01T11:05:00Z')).toMatchObject({ age_seconds: 0, ahead: false, sessions: [told()] });
    expect(at('2027-01-01T11:05:01Z')).toMatchObject({ age_seconds: 0, ahead: true, sessions: [] });
    expect(at('2037-01-01T00:00:00Z')).toMatchObject({ age_seconds: 0, ahead: true, sessions: [] });
  });
});

describe('readHostSessions(): the file', () => {
  let dir; let file;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-hs-')); file = path.join(dir, 'ssh-sessions.json'); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });
  // The script replaces the file by a rename: a new file under the same name.
  const replace = (body) => {
    const next = path.join(dir, `.next-${Math.random().toString(16).slice(2)}`);
    fs.writeFileSync(next, typeof body === 'string' ? body : JSON.stringify(body));
    fs.renameSync(next, file);
  };

  test('none', () => {
    expect(S.readHostSessions({ file, now: NOW })).toEqual({ state: 'none' });
  });
  test('a file is read', () => {
    replace(written());
    expect(S.readHostSessions({ file, now: NOW })).toMatchObject({ state: 'reported', sessions: [told()] });
  });
  test('what is not JSON, a folder, or a file over the size it can have, is unreadable', () => {
    replace('{ "format": 1,');
    expect(S.readHostSessions({ file, now: NOW })).toEqual({ state: 'unreadable' });
    replace(written({ pad: 'x'.repeat(S.MAX_BYTES) }));
    expect(S.readHostSessions({ file, now: NOW })).toEqual({ state: 'unreadable' });
    fs.rmSync(file);
    fs.mkdirSync(file);
    expect(S.readHostSessions({ file, now: NOW })).toEqual({ state: 'unreadable' });
  });
  test('the file holds fifty sessions, each member at its longest, within the size read', () => {
    const longest = session({ account: 'u'.repeat(64), method: 'keyboard-interactive/pam', key: `ED25519-SK SHA256:${'a'.repeat(43)}`, key_name: 'k'.repeat(64), from: '2001:0db8:0000:0000:0000:0000:0000:0007' });
    const text = JSON.stringify(written({ sessions: Array.from({ length: S.MAX_SESSIONS }, () => longest) }), null, 2);
    expect(Buffer.byteLength(text)).toBeLessThan(S.MAX_BYTES);
    // And not much more is read than that: the file is parsed at a scrape.
    expect(S.MAX_BYTES).toBe(64 * 1024);
    expect(Buffer.byteLength(text)).toBeGreaterThan(S.MAX_BYTES / 4);
  });
  test('it is looked for beside the database, or where the setting says', () => {
    expect(S.sessionsPath({ OSCAR_DB_PATH: path.join('x', 'data', 'oscar.db') })).toBe(path.join('x', 'data', 'ssh-sessions.json'));
    expect(S.sessionsPath({ OSCAR_SSH_SESSIONS_PATH: path.join('y', 's.json'), OSCAR_DB_PATH: path.join('x', 'oscar.db') })).toBe(path.join('y', 's.json'));
    expect(path.basename(S.sessionsPath({}))).toBe('ssh-sessions.json');
  });

  // The file is read at each scrape and written once a minute: it is parsed
  // once per file, and a new file is read at once.
  test('the same file is parsed once; the file that replaces it is read, and so is one that comes back after none', () => {
    replace(written());
    const parse = jest.spyOn(JSON, 'parse');
    try {
      for (let i = 0; i < 5; i += 1) expect(S.readHostSessions({ file, now: NOW }).sessions).toEqual([told()]);
      expect(parse).toHaveBeenCalledTimes(1);
      // What is told of the same file follows the clock: it is not kept.
      expect(S.readHostSessions({ file, now: new Date('2027-01-01T18:00:00Z') }).sessions).toEqual([]);
      expect(parse).toHaveBeenCalledTimes(1);
      replace(written({ sessions: [session({ account: 'root' })] }));
      expect(S.readHostSessions({ file, now: NOW }).sessions).toEqual([told({ account: 'root' })]);
      expect(parse).toHaveBeenCalledTimes(2);
      fs.rmSync(file);
      expect(S.readHostSessions({ file, now: NOW })).toEqual({ state: 'none' });
      replace(written({ sessions: [session({ account: 'root' })] }));
      expect(S.readHostSessions({ file, now: NOW }).sessions).toEqual([told({ account: 'root' })]);
      expect(parse).toHaveBeenCalledTimes(3);
    } finally {
      parse.mockRestore();
    }
  });
  test('a file that cannot be read is not kept: the next one is read', () => {
    replace('{ not json');
    expect(S.readHostSessions({ file, now: NOW })).toEqual({ state: 'unreadable' });
    expect(S.readHostSessions({ file, now: NOW })).toEqual({ state: 'unreadable' });
    replace(written());
    expect(S.readHostSessions({ file, now: NOW }).sessions).toEqual([told()]);
  });
  test('two files are read apart: what is kept of one is not answered for the other', () => {
    const other = path.join(dir, 'other.json');
    replace(written());
    fs.writeFileSync(other, JSON.stringify(written({ sessions: [] })));
    expect(S.readHostSessions({ file, now: NOW }).sessions).toHaveLength(1);
    expect(S.readHostSessions({ file: other, now: NOW }).sessions).toHaveLength(0);
    expect(S.readHostSessions({ file, now: NOW }).sessions).toHaveLength(1);
  });
});

describe('measuresOf(): what the metrics say', () => {
  test('no file, or an unreadable one: nothing reported, no reading, no session', () => {
    for (const view of [{ state: 'none' }, { state: 'unreadable' }]) {
      expect(S.measuresOf(view)).toEqual({ reported: 0, lastRead: 0, sessions: [] });
    }
  });
  test('a file: when the journal was last read, and its sessions', () => {
    expect(S.measuresOf(S.viewOf(written(), NOW))).toEqual({ reported: 1, lastRead: Date.parse('2027-01-01T10:04:30Z') / 1000, sessions: [told()] });
  });
  test('an old file keeps the time it was read, so that the rule sees it stopped; one dated after now has none', () => {
    expect(S.measuresOf(S.viewOf(written({ read_at: '2026-12-01T00:00:00Z' }), NOW))).toEqual({ reported: 1, lastRead: Date.parse('2026-12-01T00:00:00Z') / 1000, sessions: [] });
    expect(S.measuresOf(S.viewOf(written({ read_at: '2037-01-01T00:00:00Z' }), NOW))).toEqual({ reported: 1, lastRead: 0, sessions: [] });
    expect(S.measuresOf(S.viewOf(written({ read_at: '2027-01-01T10:30:00Z' }), NOW)).lastRead).toBe(Date.parse('2027-01-01T10:30:00Z') / 1000);
  });
});

describe('the metrics, read at each scrape', () => {
  let dir; let before;
  const lines = async () => (await metrics.register.metrics()).split('\n').filter((l) => l.startsWith('oscar_host_ssh_session'));
  const scraped = async () => Object.fromEntries((await lines()).map((l) => [l.slice(0, l.lastIndexOf(' ')), Number(l.slice(l.lastIndexOf(' ') + 1))]));
  const instantOf = (ms) => `${new Date(ms).toISOString().slice(0, 19)}Z`;
  const replace = (body) => {
    const next = path.join(dir, `.next-${Math.random().toString(16).slice(2)}`);
    fs.writeFileSync(next, typeof body === 'string' ? body : JSON.stringify(body));
    fs.renameSync(next, process.env.OSCAR_SSH_SESSIONS_PATH);
  };
  const seriesOf = (s) => `oscar_host_ssh_session_opened{account="${s.account}",method="${s.method}",key="${s.key}",key_name="${s.key_name}",from="${s.from}",opened="${s.opened}"}`;
  beforeEach(() => {
    before = process.env.OSCAR_SSH_SESSIONS_PATH;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-hs-metrics-'));
    process.env.OSCAR_SSH_SESSIONS_PATH = path.join(dir, 'ssh-sessions.json');
  });
  afterEach(() => {
    if (before === undefined) delete process.env.OSCAR_SSH_SESSIONS_PATH; else process.env.OSCAR_SSH_SESSIONS_PATH = before;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('no file (a host without the script, a cluster): reported 0, no reading, no session', async () => {
    expect(await scraped()).toEqual({ oscar_host_ssh_sessions_reported: 0, oscar_host_ssh_sessions_last_read_timestamp_seconds: 0 });
  });

  test('a session a person opened is one series that carries it, for as long as the file holds it', async () => {
    const readAt = instantOf(Date.now() - 30e3);
    const opened = instantOf(Date.now() - 90e3);
    replace(written({ read_at: readAt, sessions: [session({ opened_at: opened })] }));
    expect(await scraped()).toEqual({
      oscar_host_ssh_sessions_reported: 1, oscar_host_ssh_sessions_last_read_timestamp_seconds: Date.parse(readAt) / 1000,
      [seriesOf(told({ opened }))]: 1,
    });
    // A second session, then the first one gone from the file: each scrape says what the file says then.
    const second = session({ opened_at: instantOf(Date.now() - 60e3), account: 'root', method: 'password', key: '', key_name: '', from: '2001:db8::7' });
    replace(written({ read_at: readAt, sessions: [session({ opened_at: opened }), second] }));
    expect(Object.keys(await scraped()).filter((name) => name.startsWith('oscar_host_ssh_session_opened'))).toEqual([
      seriesOf(told({ opened })), seriesOf(told({ opened: second.opened_at, account: 'root', method: 'password', key: '', key_name: '', from: '2001:db8::7' })),
    ]);
    replace(written({ read_at: readAt, sessions: [second] }));
    expect(Object.keys(await scraped()).filter((name) => name.startsWith('oscar_host_ssh_session_opened'))).toHaveLength(1);
    replace(written({ read_at: readAt, sessions: [] }));
    expect(await scraped()).toEqual({ oscar_host_ssh_sessions_reported: 1, oscar_host_ssh_sessions_last_read_timestamp_seconds: Date.parse(readAt) / 1000 });
  });

  test('a file of a script that stopped: its sessions are told no longer, and its time stays for the rule', async () => {
    const readAt = instantOf(Date.now() - 7 * 3600e3);
    replace(written({ read_at: readAt, sessions: [session({ opened_at: instantOf(Date.now() - 8 * 3600e3) })] }));
    expect(await scraped()).toEqual({ oscar_host_ssh_sessions_reported: 1, oscar_host_ssh_sessions_last_read_timestamp_seconds: Date.parse(readAt) / 1000 });
  });

  test('what is not the script\'s file: reported 0, and nothing of it is told', async () => {
    replace('{ not json');
    expect(await scraped()).toEqual({ oscar_host_ssh_sessions_reported: 0, oscar_host_ssh_sessions_last_read_timestamp_seconds: 0 });
    replace({ sessions: [session()] });
    expect(await scraped()).toEqual({ oscar_host_ssh_sessions_reported: 0, oscar_host_ssh_sessions_last_read_timestamp_seconds: 0 });
  });

  test('a reading that fails is a scrape that says "not reported", not a scrape that fails', async () => {
    replace(written({ read_at: instantOf(Date.now()), sessions: [session({ opened_at: instantOf(Date.now() - 60e3) })] }));
    expect((await scraped()).oscar_host_ssh_sessions_reported).toBe(1);
    const reading = jest.spyOn(S, 'readHostSessions').mockImplementation(() => { throw new Error('the disk did not answer'); });
    try {
      expect(await scraped()).toEqual({ oscar_host_ssh_sessions_reported: 0, oscar_host_ssh_sessions_last_read_timestamp_seconds: 0 });
      expect(reading).toHaveBeenCalled();
    } finally {
      reading.mockRestore();
    }
    expect((await scraped()).oscar_host_ssh_sessions_reported).toBe(1);
  });

  test('a member of another form reaches the metric as "unread", never as what the file held', async () => {
    replace(written({ read_at: instantOf(Date.now()), sessions: [session({ opened_at: instantOf(Date.now() - 60e3), account: 'x"} 1\noscar_made_up{a="b', from: '<b>203.0.113.9</b>' })] }));
    const text = (await lines()).join('\n');
    expect(text).toContain('account="unread"');
    expect(text).toContain('from="unread"');
    for (const word of ['oscar_made_up', '<b>', '203.0.113.9']) expect([word, text.includes(word)]).toEqual([word, false]);
  });

  test('the labels of a session are the six the rule and the route read', () => {
    expect(metrics.HOST_SESSION_LABELS).toEqual(['account', 'method', 'key', 'key_name', 'from', 'opened']);
    expect(metrics.HOST_SESSION_LABELS.filter((label) => label !== 'opened')).toEqual(Object.keys(S.FORMS));
  });
});
