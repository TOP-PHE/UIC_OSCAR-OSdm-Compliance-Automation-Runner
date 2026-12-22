// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * audit-trail.test.js — #1669: the lines of the audit log are tied to one
 * another in the database, and a check reads them all.
 *
 * On the real database of this test file: the server writes lines, something
 * changes the database outside the server (plain SQL here), and the check
 * must name it. What the server does itself (an account or a company
 * deleted, a transaction undone) must leave the trail whole.
 */

process.env.JWT_SECRET = 'test-jwt-secret-for-audit-trail';

jest.mock('../../src/utils/mailer', () => ({
  ...jest.requireActual('../../src/utils/mailer'),
  sendAccountNotice: jest.fn(() => Promise.resolve()),
}));

const fs = require('node:fs');
const path = require('node:path');
const jwt = require('jsonwebtoken');
const { randomUUID } = require('node:crypto');
const request = require('supertest');
const { buildAppWithRoute } = require('../helpers/test-app');
const db = require('../../src/db/db');
const AuditTrail = require('../../src/utils/auditTrail');
const Store = require('../../src/utils/auditTrailStore');
const C = require('../../src/utils/auditChain');
const metrics = require('../../src/utils/metrics');
const { auditLog } = require('../../src/api/helpers/shared');
const { withoutRequest } = require('../../src/utils/requestOrigin');
const { sendAccountNotice } = require('../../src/utils/mailer');
const { deleteUserAccount } = require('../../src/utils/userDeletion');
const { purgeCompany } = require('../../src/utils/companyPurge');
const { main: trailCommand } = require('../../src/cli/audit-trail');
const { main: resetCommand } = require('../../src/cli/reset-mfa');

const { run, get, all } = db;
const KEY = C.keyFrom(process.env.ENCRYPTION_KEY);
const store = { get: (sql, params = []) => db.get(sql, params), all: (sql, params = []) => db.all(sql, params), run: (sql, params = []) => db.run(sql, params) };
const FILE = process.env.OSCAR_DB_PATH;

const companyId = randomUUID();
const ROLES = ['administrator', 'company_user', 'test_manager', 'certification_user'];
const userIds = Object.fromEntries(ROLES.map((role) => [role, randomUUID()]));
const emailOf = (role) => `${role}@trail-test.example`;
const token = (role) => jwt.sign({ sub: userIds[role], email: emailOf(role), companyId, role }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' });
const secondAdminId = randomUUID();
const invitedAdminId = randomUUID();

beforeAll(() => {
  run("INSERT INTO companies (id, name, slug) VALUES (?, 'Trail Test Co', ?)", [companyId, `trail-test-${companyId.slice(0, 8)}`]);
  for (const role of ROLES) {
    run("INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, 'x', ?)", [userIds[role], companyId, emailOf(role), role]);
  }
  run("INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, 'second-admin@trail-test.example', 'x', 'administrator')", [secondAdminId, companyId]);
  // Invited, its password not chosen yet: not an account in use.
  run("INSERT INTO users (id, company_id, email, password_hash, role, invited_until) VALUES (?, ?, 'invited-admin@trail-test.example', 'x', 'administrator', datetime('now', '+2 days'))", [invitedAdminId, companyId]);
});

// A database with no line and no trail, and a server that remembers nothing.
function fresh() {
  run('DELETE FROM audit_chain');
  run('DELETE FROM audit_chain_head');
  run('DELETE FROM auth_events');
  AuditTrail._forget();
  sendAccountNotice.mockClear();
}

const write = (eventType, more = {}) => AuditTrail.write({ email: 'someone@example.org', eventType, ip: '192.0.2.1', userAgent: 'Firefox/Linux', ...more });
function writeMany(count, prefix = 'event') {
  for (let i = 1; i <= count; i += 1) write(`${prefix}:${i}`);
}
const lineOf = (eventType) => get('SELECT * FROM auth_events WHERE event_type = ?', [eventType]);
const entryOf = (eventId) => get('SELECT * FROM audit_chain WHERE event_id = ?', [eventId]);
const head = () => get('SELECT * FROM audit_chain_head WHERE id = 1');
const count = (table) => Number(get(`SELECT COUNT(*) AS n FROM ${table}`).n);
const kindsOf = (report) => Object.fromEntries(report.kinds.map((kind) => [kind.kind, kind.count]));
// A trail on a server that has started: place 1 is the trail's own first
// line (audit_trail_started), place n + 1 is `event:n`.
function started(lines) {
  fresh();
  AuditTrail.begin();
  sendAccountNotice.mockClear();
  writeMany(lines);
}
const settle = () => new Promise((resolve) => { setImmediate(resolve); });

beforeEach(fresh);
afterAll(fresh);

describe('the lines the server writes', () => {
  test('a line of the audit log gets its entry, and the record of the end moves with it', async () => {
    auditLog(userIds.administrator, companyId, emailOf('administrator'), 'something_done', withoutRequest('a test'));
    const line = lineOf('something_done');
    expect(line).toMatchObject({ user_id: userIds.administrator, company_id: companyId, email: emailOf('administrator') });
    expect(entryOf(line.id)).toMatchObject({ seq: 1, event_id: line.id });
    expect(head()).toMatchObject({ base_event_id: line.id - 1, start_seq: 1, seq: 1, chain_hash: entryOf(line.id).chain_hash });
    const report = await AuditTrail.check();
    expect(report).toMatchObject({ state: 'whole', breaks: 0, kinds: [], first: null, start_seq: 1, end_seq: 1, lines: { tied: 1, before: 0, not_tied: 0 } });
  });

  test('each line takes the next place', () => {
    writeMany(7);
    expect(all('SELECT seq FROM audit_chain ORDER BY seq').map((row) => row.seq)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(count('auth_events')).toBe(7);
    expect(head().seq).toBe(7);
  });

  test('what an entry holds says nothing of its line', () => {
    write('secret_looking_event:someone@example.org', { email: 'reader@example.org', ip: '203.0.113.77' });
    const kept = JSON.stringify([all('SELECT * FROM audit_chain'), head()]);
    for (const text of ['someone@example.org', 'reader@example.org', '203.0.113.77', 'secret_looking_event', 'Firefox']) expect(kept).not.toContain(text);
  });

  test('the answer of a write names the line and its place', () => {
    const made = write('one');
    expect(made).toMatchObject({ seq: 1, whole: true, started: true, line: { event_type: 'one', email: 'someone@example.org' } });
    expect(write('two')).toMatchObject({ seq: 2, whole: true, started: false });
  });

  test('the lines written before the trail are counted, and not covered', async () => {
    for (let i = 1; i <= 3; i += 1) run("INSERT INTO auth_events (email, event_type) VALUES ('old@example.org', ?)", [`before:${i}`]);
    const found = AuditTrail.begin();
    expect(found).toMatchObject({ started: true, holds: true, startSeq: 1, linesBefore: 3 });
    writeMany(2);
    const report = await AuditTrail.check();
    expect(report).toMatchObject({ state: 'whole', lines: { tied: 3, before: 3, not_tied: 0 } });
    // Not covered: a change to one of them is not seen. The guide says so.
    run("UPDATE auth_events SET email = 'changed@example.org' WHERE event_type = 'before:2'");
    expect((await AuditTrail.check()).state).toBe('whole');
  });

  test('a database with no line and no trail is not started, and that is no break', async () => {
    expect(await AuditTrail.check()).toMatchObject({ state: 'not_started', breaks: 0, since: null, lines: { tied: 0 } });
  });

  test('three hundred lines, each at its place', async () => {
    db.transaction(() => { for (let i = 1; i <= 300; i += 1) AuditTrail.writeOrThrow({ eventType: `bulk:${i}` }); });
    expect(count('audit_chain')).toBe(300);
    expect(await AuditTrail.check()).toMatchObject({ state: 'whole', end_seq: 300, lines: { tied: 300 } });
  });
});

describe('what a check finds when the database was changed outside the server', () => {
  const CHANGES = {
    'the event': "event_type = 'login_success'",
    'the e-mail': "email = 'other@example.org'",
    'the address': "ip = '198.51.100.200'",
    'the browser': "user_agent = 'curl/8'",
    'the time': "created_at = '2020-01-01 00:00:00'",
    'the account, pointed at another': `user_id = '${userIds.test_manager}'`,
    'the company, pointed at another': `company_id = '${companyId}'`,
  };

  test.each(Object.entries(CHANGES))('a line changed: %s', async (_what, change) => {
    started(6);
    const line = lineOf('event:4');
    run(`UPDATE auth_events SET ${change} WHERE id = ?`, [line.id]);
    const report = await AuditTrail.check();
    expect(report.state).toBe('broken');
    expect(kindsOf(report)).toEqual({ line_changed: 1 });
    expect(report.first).toMatchObject({ kind: 'line_changed', text: 'a line was changed', seq: 5, line: line.id });
  });

  test('a line removed', async () => {
    started(6);
    const line = lineOf('event:3');
    run('DELETE FROM auth_events WHERE id = ?', [line.id]);
    const report = await AuditTrail.check();
    expect(kindsOf(report)).toEqual({ line_removed: 1 });
    expect(report.first).toEqual({ kind: 'line_removed', text: 'a line was removed', seq: 4, line: line.id, at: null });
  });

  test('a line removed with its entry', async () => {
    started(6);
    const line = lineOf('event:3');
    run('DELETE FROM auth_events WHERE id = ?', [line.id]);
    run('DELETE FROM audit_chain WHERE event_id = ?', [line.id]);
    const report = await AuditTrail.check();
    expect(kindsOf(report)).toEqual({ entry_missing: 1 });
    expect(report.first).toMatchObject({ kind: 'entry_missing', seq: 4, line: null });
  });

  test('a line added', async () => {
    started(6);
    run("INSERT INTO auth_events (email, event_type, ip) VALUES ('ghost@example.org', 'made_up', '192.0.2.9')");
    const added = lineOf('made_up');
    const report = await AuditTrail.check();
    expect(kindsOf(report)).toEqual({ line_not_tied: 1 });
    expect(report.first).toMatchObject({ kind: 'line_not_tied', line: added.id, at: added.created_at });
    expect(report.lines.not_tied).toBe(1);
  });

  test('a line added with an entry copied from another line', async () => {
    started(6);
    run("INSERT INTO auth_events (email, event_type, ip) VALUES ('ghost@example.org', 'made_up', '192.0.2.9')");
    const added = lineOf('made_up');
    const copied = entryOf(lineOf('event:6').id);
    run('INSERT INTO audit_chain (seq, event_id, user_hash, company_hash, line_hash, chain_hash) VALUES (?, ?, ?, ?, ?, ?)',
      [copied.seq + 1, added.id, copied.user_hash, copied.company_hash, copied.line_hash, copied.chain_hash]);
    const report = await AuditTrail.check();
    expect(report.state).toBe('broken');
    expect(report.first.seq).toBe(copied.seq + 1);
    expect(kindsOf(report)).toMatchObject({ entry_changed: 1, line_changed: 1 });
  });

  test('a line added with an entry of an older stretch of the trail ties nothing', async () => {
    started(3);
    // The trail is started again, as the command does: its first three places are no longer read.
    Store.startTrail(store, KEY);
    write('after');
    run("INSERT INTO auth_events (email, event_type) VALUES ('ghost@example.org', 'made_up')");
    const added = lineOf('made_up');
    run('UPDATE audit_chain SET event_id = ? WHERE seq = 2', [added.id]);
    const report = await AuditTrail.check();
    expect(kindsOf(report)).toEqual({ line_not_tied: 1 });
  });

  test('the last lines removed with their entries', async () => {
    started(6);
    const gone = [lineOf('event:5').id, lineOf('event:6').id];
    for (const id of gone) {
      run('DELETE FROM auth_events WHERE id = ?', [id]);
      run('DELETE FROM audit_chain WHERE event_id = ?', [id]);
    }
    const report = await AuditTrail.check();
    expect(kindsOf(report)).toEqual({ end_removed: 2 });
    expect(report.first).toMatchObject({ kind: 'end_removed', text: 'the last lines were removed', seq: 6 });
  });

  test('the last lines removed and the record put back as it was: what the server remembers says so', async () => {
    started(4);
    const earlier = head();
    writeMany(2, 'later');
    expect((await AuditTrail.check()).state).toBe('whole');
    for (const event of ['later:1', 'later:2']) {
      const { id } = lineOf(event);
      run('DELETE FROM auth_events WHERE id = ?', [id]);
      run('DELETE FROM audit_chain WHERE event_id = ?', [id]);
    }
    run('UPDATE audit_chain_head SET seq = ?, chain_hash = ?, mac = ? WHERE id = 1', [earlier.seq, earlier.chain_hash, earlier.mac]);
    const report = await AuditTrail.check();
    expect(kindsOf(report)).toEqual({ end_removed: 2 });
    expect(report.first.seq).toBe(6);
  });

  test('the same on a server that has restarted since: the place of the last line in the metrics is lower, which is what the alert reads', async () => {
    started(4);
    const earlier = head();
    writeMany(2, 'later');
    const before = (await metrics.register.getSingleMetricAsString('oscar_audit_trail_seq')).match(/^oscar_audit_trail_seq (\d+)$/m)[1];
    for (const event of ['later:1', 'later:2']) {
      const { id } = lineOf(event);
      run('DELETE FROM auth_events WHERE id = ?', [id]);
      run('DELETE FROM audit_chain WHERE event_id = ?', [id]);
    }
    run('UPDATE audit_chain_head SET seq = ?, chain_hash = ?, mac = ? WHERE id = 1', [earlier.seq, earlier.chain_hash, earlier.mac]);
    AuditTrail._forget();
    AuditTrail.begin();
    // The alert OscarAuditTrailShorter reads this drop; the check finds nothing.
    metrics.auditTrailSeq.set(AuditTrail._memory.seen);
    const after = (await metrics.register.getSingleMetricAsString('oscar_audit_trail_seq')).match(/^oscar_audit_trail_seq (\d+)$/m)[1];
    expect([Number(before), Number(after)]).toEqual([7, 5]);
    expect((await AuditTrail.check()).state).toBe('whole');
  });

  test('the record of the trail removed', async () => {
    started(6);
    run('DELETE FROM audit_chain_head');
    const report = await AuditTrail.check();
    expect(kindsOf(report)).toEqual({ record_missing: 1 });
    expect(report.first).toMatchObject({ kind: 'record_missing', seq: null, line: null });
    expect(report.lines.tied).toBe(0);
  });

  test.each([['base_event_id', 999999], ['start_seq', 3], ['started_at', '2020-01-01 00:00:00'], ['seq', 2], ['chain_hash', 'x'], ['mac', 'x']])(
    'the record of the trail changed: %s', async (column, value) => {
      started(6);
      run(`UPDATE audit_chain_head SET ${column} = ? WHERE id = 1`, [value]);
      const report = await AuditTrail.check();
      expect(kindsOf(report)).toEqual({ record_changed: 1 });
    });

  test('the trail emptied under a running server: the next line starts one, and the check says lines went', async () => {
    started(6);
    run('DELETE FROM audit_chain');
    run('DELETE FROM audit_chain_head');
    const made = write('after_the_emptying');
    expect(made).toMatchObject({ seq: 1, started: true });
    const report = await AuditTrail.check();
    expect(report.state).toBe('broken');
    expect(kindsOf(report)).toMatchObject({ end_removed: 6 });
  });

  test('every entry removed, the record left', async () => {
    started(6);
    run('DELETE FROM audit_chain');
    const report = await AuditTrail.check();
    expect(kindsOf(report)).toEqual({ line_not_tied: 7, end_removed: 7 });
  });

  test('a break stays found at each check, and one put right is found no more', async () => {
    started(6);
    const line = lineOf('event:2');
    run("UPDATE auth_events SET ip = '198.51.100.1' WHERE id = ?", [line.id]);
    expect((await AuditTrail.check()).state).toBe('broken');
    expect((await AuditTrail.check()).state).toBe('broken');
    run('UPDATE auth_events SET ip = ? WHERE id = ?', [line.ip, line.id]);
    expect((await AuditTrail.check()).state).toBe('whole');
  });
});

describe('what the server does itself leaves the trail whole', () => {
  test('an account deleted: its lines stay, without the account', async () => {
    const userId = randomUUID();
    run("INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, 'leaving@trail-test.example', 'x', 'company_user')", [userId, companyId]);
    AuditTrail.begin();
    for (let i = 1; i <= 3; i += 1) write(`by_the_account:${i}`, { userId, companyId, email: 'leaving@trail-test.example' });
    deleteUserAccount(userId);
    expect(all("SELECT user_id FROM auth_events WHERE event_type LIKE 'by_the_account:%'").map((row) => row.user_id)).toEqual([null, null, null]);
    expect(await AuditTrail.check()).toMatchObject({ state: 'whole', breaks: 0 });
  });

  test('a company deleted: its lines stay, under no company', async () => {
    const id = randomUUID();
    const slug = `trail-gone-${id.slice(0, 8)}`;
    run("INSERT INTO companies (id, name, slug) VALUES (?, 'Trail Gone Co', ?)", [id, slug]);
    AuditTrail.begin();
    for (let i = 1; i <= 3; i += 1) write(`of_the_company:${i}`, { companyId: id });
    purgeCompany({ id, slug, datafile_path: null });
    expect(all("SELECT company_id FROM auth_events WHERE event_type LIKE 'of_the_company:%'").map((row) => row.company_id)).toEqual([null, null, null]);
    expect(await AuditTrail.check()).toMatchObject({ state: 'whole', breaks: 0 });
  });

  test('a transaction undone takes the line and its entry with it', async () => {
    started(3);
    const seen = AuditTrail._memory.seen;
    expect(() => db.transaction(() => {
      AuditTrail.writeOrThrow({ eventType: 'undone' });
      throw new Error('undo');
    })).toThrow('undo');
    expect(lineOf('undone')).toBeUndefined();
    expect(count('audit_chain')).toBe(4);
    expect(AuditTrail._memory.seen).toBe(seen);
    expect((await AuditTrail.check()).state).toBe('whole');
  });

  test('a transaction kept keeps both', async () => {
    started(3);
    db.transaction(() => { AuditTrail.writeOrThrow({ eventType: 'kept' }); });
    expect(entryOf(lineOf('kept').id).seq).toBe(5);
    expect((await AuditTrail.check()).state).toBe('whole');
  });
});

describe('writing never mends, and never half writes', () => {
  test('a line whose entry cannot be written is not written either', async () => {
    started(3);
    const real = db.run;
    const spy = jest.spyOn(db, 'run').mockImplementation((sql, params) => {
      if (String(sql).startsWith('INSERT INTO audit_chain ')) throw new Error('disk full');
      return real(sql, params);
    });
    try {
      expect(write('half')).toBeNull();
      expect(() => AuditTrail.writeOrThrow({ eventType: 'half_too' })).toThrow('disk full');
    } finally {
      spy.mockRestore();
    }
    expect(lineOf('half')).toBeUndefined();
    expect(lineOf('half_too')).toBeUndefined();
    expect(count('auth_events')).toBe(4);
    expect((await AuditTrail.check()).state).toBe('whole');
    expect(write('next')).toMatchObject({ seq: 5, whole: true });
  });

  test('auditLog never throws, whatever the database does', () => {
    const spy = jest.spyOn(db, 'get').mockImplementation(() => { throw new Error('database is locked'); });
    try {
      expect(() => auditLog(null, null, 'x@example.org', 'refused', withoutRequest('a test'))).not.toThrow();
    } finally {
      spy.mockRestore();
    }
    expect(lineOf('refused')).toBeUndefined();
  });

  test('on a trail whose end is broken a line is still written and tied, and the trail stays broken', async () => {
    started(6);
    const kept = head();
    for (const event of ['event:5', 'event:6']) {
      const { id } = lineOf(event);
      run('DELETE FROM auth_events WHERE id = ?', [id]);
      run('DELETE FROM audit_chain WHERE event_id = ?', [id]);
    }
    const made = write('on_a_broken_trail');
    expect(made).toMatchObject({ seq: 8, whole: false, started: false });
    expect(entryOf(made.line.id)).toMatchObject({ seq: 8 });
    expect(head()).toEqual(kept);
    const report = await AuditTrail.check();
    expect(report.state).toBe('broken');
    expect(kindsOf(report)).toMatchObject({ entry_missing: 2 });
    // Place 9 is the line the check wrote of what it found.
    expect(lineOf('audit_trail_broken:entry_missing')).toBeDefined();
    expect(write('and_another')).toMatchObject({ seq: 10, whole: false });
    expect((await AuditTrail.check()).state).toBe('broken');
  });

  test('without its record a line is tied after the last entry, and no record is made', async () => {
    started(4);
    run('DELETE FROM audit_chain_head');
    expect(write('without_record')).toMatchObject({ seq: 6, whole: false, started: false });
    expect(head()).toBeUndefined();
    expect(kindsOf(await AuditTrail.check())).toEqual({ record_missing: 1 });
  });

  test('with its record put back to the start of the trail a line is still written, and the check says the trail goes on after it', async () => {
    fresh();
    AuditTrail.begin();
    const atStart = get('SELECT * FROM audit_chain_head WHERE id = 1');
    writeMany(4);
    run('UPDATE audit_chain_head SET seq = ?, chain_hash = ?, mac = ? WHERE id = 1', [atStart.seq, atStart.chain_hash, atStart.mac]);
    const made = write('after_the_record_was_put_back');
    expect(made).toMatchObject({ seq: 6, whole: false });
    expect(lineOf('after_the_record_was_put_back')).toBeDefined();
    expect(head()).toMatchObject({ seq: atStart.seq, mac: atStart.mac });
    const report = await AuditTrail.check();
    expect(report.state).toBe('broken');
    expect(kindsOf(report)).toMatchObject({ end_differs: 1 });
  });

  test('a line that finds the trail not whole asks for a check', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    try {
      started(4);
      await AuditTrail.check();
      run('DELETE FROM audit_chain_head');
      write('finds_it_broken');
      expect(AuditTrail.status().state).toBe('whole');
      jest.advanceTimersByTime(AuditTrail.SOON_MS + 10);
      for (let i = 0; i < 20 && AuditTrail.status().state !== 'broken'; i += 1) await settle();
      expect(AuditTrail.status().state).toBe('broken');
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('reading a long trail, and one that goes on meanwhile', () => {
  function bulk(lines) {
    fresh();
    AuditTrail.begin();
    db.transaction(() => { for (let i = 1; i <= lines; i += 1) AuditTrail.writeOrThrow({ eventType: `bulk:${i}`, email: 'bulk@example.org' }); });
  }

  test('it gives the turn back between its readings', async () => {
    bulk(1200);
    let pauses = 0;
    const report = await Store.check(store, KEY, { pause: () => { pauses += 1; } });
    expect(report).toMatchObject({ state: 'whole', lines: { tied: 1201 } });
    expect(pauses).toBeGreaterThanOrEqual(Math.ceil(1201 / Store.ENTRIES_A_SLICE));
  });

  test('lines written while it reads are no break', async () => {
    bulk(1200);
    let extra = 0;
    const report = await Store.check(store, KEY, { pause: () => { extra += 1; write(`meanwhile:${extra}`); } });
    expect(report.state).toBe('whole');
    expect(extra).toBeGreaterThan(2);
    expect((await AuditTrail.check()).state).toBe('whole');
  });

  test('lines without a tie are looked for over every range of ids, and the first is named', async () => {
    bulk(5);
    for (let i = 1; i <= 10; i += 1) run("INSERT INTO auth_events (email, event_type) VALUES ('ghost@example.org', ?)", [`made_up:${i}`]);
    write('a_line_of_the_server_among_them');
    for (let i = 11; i <= 14; i += 1) run("INSERT INTO auth_events (email, event_type) VALUES ('ghost@example.org', ?)", [`made_up:${i}`]);
    let pauses = 0;
    const report = await Store.check(store, KEY, { idsASlice: 3, pause: () => { pauses += 1; } });
    expect(kindsOf(report)).toEqual({ line_not_tied: 14 });
    expect(report.lines.not_tied).toBe(14);
    expect(report.first.line).toBe(lineOf('made_up:1').id);
    expect(pauses).toBeGreaterThanOrEqual(7);
    expect(kindsOf(await Store.check(store, KEY))).toEqual({ line_not_tied: 14 });
  });

  test('a break in any part of a long trail is found', async () => {
    bulk(1200);
    for (const n of [1, 499, 500, 501, 1000, 1200]) {
      const line = lineOf(`bulk:${n}`);
      run("UPDATE auth_events SET email = 'x@example.org' WHERE id = ?", [line.id]);
      const report = await AuditTrail.check();
      expect([n, report.state, report.first?.line]).toEqual([n, 'broken', line.id]);
      run('UPDATE auth_events SET email = ? WHERE id = ?', [line.email, line.id]);
    }
    expect((await AuditTrail.check()).state).toBe('whole');
  });

  test('a trail started again while it is read is read again', async () => {
    bulk(1200);
    run("UPDATE auth_events SET email = 'x@example.org' WHERE event_type = 'bulk:7'");
    let once = true;
    const report = await Store.check(store, KEY, { pause: () => { if (once) { once = false; Store.startTrail(store, KEY); } } });
    expect(report).toMatchObject({ state: 'whole', start_seq: 1202, lines: { tied: 0 } });
  });

  test('a trail started again twice while it is read: the check does not go on for ever, and says it could not read', async () => {
    bulk(1200);
    const report = await Store.check(store, KEY, { pause: () => { Store.startTrail(store, KEY); write('to_move_the_end'); } });
    expect(report.state).toBe('broken');
    expect(kindsOf(report)).toEqual({ record_changed: 1 });
  });

  test('the record removed while the trail is read', async () => {
    bulk(1200);
    let once = true;
    const report = await Store.check(store, KEY, { pause: () => { if (once) { once = false; run('DELETE FROM audit_chain_head'); } } });
    expect(kindsOf(report)).toEqual({ record_missing: 1 });
  });

  test('the check is made when the server starts, then at each period, until it is stopped', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    const spy = jest.spyOn(Store, 'check');
    try {
      bulk(3);
      const stop = AuditTrail.schedule({ firstAfterMs: 5, everyMs: 1000 });
      const made = async () => { for (let i = 0; i < 10; i += 1) await settle(); return spy.mock.calls.length; };
      expect(await made()).toBe(0);
      jest.advanceTimersByTime(6);
      expect(await made()).toBe(1);
      jest.advanceTimersByTime(1000);
      expect(await made()).toBe(2);
      jest.advanceTimersByTime(1000);
      expect(await made()).toBe(3);
      stop();
      jest.advanceTimersByTime(5000);
      expect(await made()).toBe(3);
      expect(AuditTrail.status().state).toBe('whole');
    } finally {
      spy.mockRestore();
      jest.useRealTimers();
    }
  });

  test('the server checks once a day unless told otherwise', () => {
    jest.useFakeTimers();
    const interval = jest.spyOn(global, 'setInterval');
    try {
      const stop = AuditTrail.schedule();
      expect(interval.mock.calls.at(-1)[1]).toBe(24 * 60 * 60 * 1000);
      stop();
    } finally {
      interval.mockRestore();
      jest.useRealTimers();
    }
  });

  test('two checks asked at once are one reading', async () => {
    bulk(600);
    const spy = jest.spyOn(Store, 'check');
    try {
      const [a, b] = await Promise.all([AuditTrail.check(), AuditTrail.check()]);
      expect(a).toBe(b);
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });

  test('a check that cannot read says so, and the next one reads', async () => {
    bulk(10);
    const spy = jest.spyOn(Store, 'check').mockRejectedValueOnce(new Error('database is locked'));
    try {
      expect(await AuditTrail.check()).toMatchObject({ state: 'not_checked', failed: true });
      expect(AuditTrail.status()).toMatchObject({ state: 'not_checked', failed: true, checking: false });
      expect((await AuditTrail.check()).state).toBe('whole');
    } finally {
      spy.mockRestore();
    }
  });
});

describe('what the administrators are told', () => {
  const toldTo = () => sendAccountNotice.mock.calls.map((call) => call[0].to).sort();
  const ADMINS = [emailOf('administrator'), 'second-admin@trail-test.example'].sort();

  test('a trail that starts: a line of its own, and an e-mail to every administrator whose account is in use', () => {
    for (let i = 1; i <= 4; i += 1) run("INSERT INTO auth_events (email, event_type) VALUES ('old@example.org', ?)", [`before:${i}`]);
    AuditTrail.begin();
    expect(lineOf('audit_trail_started')).toMatchObject({ user_id: null, email: null, ip: null });
    expect(lineOf('audit_trail_started').user_agent).toContain("the server's start");
    expect(toldTo()).toEqual(ADMINS);
    const notice = sendAccountNotice.mock.calls[0][0];
    expect(notice.subject).toBe('OSCAR — the audit trail of this server starts');
    expect(notice.lines.join(' ')).toContain('The 4 lines written before are not covered');
    expect(notice.lines.join(' ')).toContain('If it comes again later');
  });

  test('a server that starts on a trail it finds tells nothing', () => {
    AuditTrail.begin();
    sendAccountNotice.mockClear();
    AuditTrail._forget();
    expect(AuditTrail.begin()).toMatchObject({ started: false, holds: true });
    expect(sendAccountNotice).not.toHaveBeenCalled();
    expect(all("SELECT id FROM auth_events WHERE event_type = 'audit_trail_started'")).toHaveLength(1);
  });

  test('a server that starts on a trail whose record alone is gone starts none: the check says the record is missing', async () => {
    started(5);
    run('DELETE FROM audit_chain_head');
    AuditTrail._forget();
    expect(AuditTrail.begin()).toMatchObject({ started: false, holds: false, startSeq: null, endSeq: 6, linesBefore: null });
    expect(sendAccountNotice).not.toHaveBeenCalled();
    expect(get('SELECT * FROM audit_chain_head WHERE id = 1')).toBeUndefined();
    expect(all("SELECT id FROM auth_events WHERE event_type = 'audit_trail_started'")).toHaveLength(1);
    const report = await AuditTrail.check();
    expect(kindsOf(report)).toEqual({ record_missing: 1 });
  });

  test('a trail that starts again at a restart, its record gone: the same e-mail, which then is the warning', () => {
    started(5);
    run('DELETE FROM audit_chain');
    run('DELETE FROM audit_chain_head');
    AuditTrail._forget();
    expect(AuditTrail.begin()).toMatchObject({ started: true, linesBefore: 6 });
    expect(toldTo()).toEqual(ADMINS);
    expect(sendAccountNotice.mock.calls[0][0].subject).toBe('OSCAR — the audit trail of this server starts');
  });

  test('a check that finds the trail broken: once for what it found, and a line of the trail', async () => {
    started(6);
    const line = lineOf('event:4');
    run("UPDATE auth_events SET email = 'tampered@example.org' WHERE id = ?", [line.id]);
    await AuditTrail.check();
    expect(toldTo()).toEqual(ADMINS);
    const notice = sendAccountNotice.mock.calls[0][0];
    expect(notice.subject).toBe('OSCAR — the audit trail does not hold');
    expect(notice.lines[0]).toBe(`A check of the audit trail found 1 place where it does not hold. The first: a line was changed (place 5 of the trail, line ${line.id} of the audit log, written ${line.created_at} UTC).`);
    expect(lineOf('audit_trail_broken:line_changed')).toMatchObject({ user_id: null, ip: null });
    await AuditTrail.check();
    await AuditTrail.check();
    expect(sendAccountNotice).toHaveBeenCalledTimes(2);
    expect(all("SELECT id FROM auth_events WHERE event_type = 'audit_trail_broken:line_changed'")).toHaveLength(1);
  });

  test('the e-mail says where, never what a line says', async () => {
    started(6);
    run("UPDATE auth_events SET email = 'tampered@example.org', event_type = 'made_to_look_fine' WHERE event_type = 'event:4'");
    await AuditTrail.check();
    const sent = JSON.stringify(sendAccountNotice.mock.calls);
    for (const text of ['tampered@example.org', 'someone@example.org', 'made_to_look_fine', 'event:4', '192.0.2.1', 'Firefox']) expect(sent).not.toContain(text);
  });

  test('one more break is told, and a trail put right then broken again too', async () => {
    started(6);
    const first = lineOf('event:2');
    run("UPDATE auth_events SET ip = '198.51.100.1' WHERE id = ?", [first.id]);
    await AuditTrail.check();
    run("UPDATE auth_events SET ip = '198.51.100.1' WHERE event_type = 'event:5'");
    await AuditTrail.check();
    expect(sendAccountNotice).toHaveBeenCalledTimes(4);
    run('UPDATE auth_events SET ip = ? WHERE id IN (SELECT id FROM auth_events WHERE ip = ?)', [first.ip, '198.51.100.1']);
    expect((await AuditTrail.check()).state).toBe('whole');
    expect(sendAccountNotice).toHaveBeenCalledTimes(4);
    run("UPDATE auth_events SET ip = '198.51.100.1' WHERE id = ?", [first.id]);
    await AuditTrail.check();
    expect(sendAccountNotice).toHaveBeenCalledTimes(6);
  });

  test('a trail put right, then broken the same way again, is told again', async () => {
    started(6);
    const line = lineOf('event:2');
    const breakIt = () => run("UPDATE auth_events SET ip = '198.51.100.1' WHERE id = ?", [line.id]);
    breakIt();
    await AuditTrail.check();
    await AuditTrail.check();
    expect(sendAccountNotice).toHaveBeenCalledTimes(2);
    run('UPDATE auth_events SET ip = ? WHERE id = ?', [line.ip, line.id]);
    expect((await AuditTrail.check()).state).toBe('whole');
    breakIt();
    const again = await AuditTrail.check();
    expect(again.first).toMatchObject({ kind: 'line_changed', line: line.id });
    expect(sendAccountNotice).toHaveBeenCalledTimes(4);
    expect(all("SELECT id FROM auth_events WHERE event_type = 'audit_trail_broken:line_changed'")).toHaveLength(2);
  });

  test('a mailer that throws for one administrator still tries the other, and stops nothing', async () => {
    started(3);
    sendAccountNotice.mockImplementation(() => { throw new Error('mailer broken'); });
    try {
      run("UPDATE auth_events SET ip = '198.51.100.1' WHERE event_type = 'event:2'");
      expect((await AuditTrail.check()).state).toBe('broken');
      await settle();
      expect(sendAccountNotice.mock.calls.map((call) => call[0].to).sort()).toEqual(ADMINS);
    } finally {
      sendAccountNotice.mockImplementation(() => Promise.resolve());
    }
  });

  test('an e-mail that cannot be sent stops neither the start nor the check', async () => {
    sendAccountNotice.mockImplementation(() => Promise.reject(new Error('mail server down')));
    try {
      expect(AuditTrail.begin()).toMatchObject({ started: true });
      writeMany(3);
      run("UPDATE auth_events SET ip = '198.51.100.1' WHERE event_type = 'event:2'");
      expect((await AuditTrail.check()).state).toBe('broken');
      sendAccountNotice.mockImplementation(() => { throw new Error('mailer broken'); });
      run("UPDATE auth_events SET ip = '198.51.100.1' WHERE event_type = 'event:3'");
      expect((await AuditTrail.check()).state).toBe('broken');
      await settle();
    } finally {
      sendAccountNotice.mockImplementation(() => Promise.resolve());
    }
  });
});

describe('the command on the server', () => {
  const said = [];
  const log = (line) => said.push(String(line));
  const env = { ENCRYPTION_KEY: process.env.ENCRYPTION_KEY };
  const command = (args, options = {}) => { said.length = 0; return trailCommand(args, { log, env, file: FILE, ...options }); };
  const REASON = 'restored from the backup of 21 December after the incident';

  test('check: a trail that holds', async () => {
    started(5);
    expect(await command(['check'])).toBe(0);
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/^The audit trail holds: 6 lines tied since \d{4}-\d\d-\d\d \d\d:\d\d:\d\d UTC; 0 lines written before are not covered\. Read in \d+ ms\.$/);
  });

  test('check: a trail that does not hold', async () => {
    started(5);
    const line = lineOf('event:3');
    run('DELETE FROM auth_events WHERE id = ?', [line.id]);
    expect(await command(['check'])).toBe(1);
    expect(said).toEqual([
      'The audit trail does NOT hold: 1 place.',
      '  - a line was removed: 1',
      `First: a line was removed (place 4 of the trail, line ${line.id} of the audit log).`,
    ]);
  });

  test('check changes nothing', async () => {
    started(5);
    const before = JSON.stringify([all('SELECT * FROM auth_events'), all('SELECT * FROM audit_chain'), head()]);
    await command(['check']);
    expect(JSON.stringify([all('SELECT * FROM auth_events'), all('SELECT * FROM audit_chain'), head()])).toBe(before);
  });

  test('restart: a trail that does not hold is started again, with the reason kept', async () => {
    started(5);
    run("UPDATE auth_events SET ip = '198.51.100.1' WHERE event_type = 'event:3'");
    expect((await AuditTrail.check()).state).toBe('broken');
    sendAccountNotice.mockClear();
    expect(await command(['restart', REASON])).toBe(0);
    expect(said.at(-2)).toMatch(/^The audit trail is started again \(.* UTC\)\. The lines written before are no longer covered\.$/);
    const restarted = lineOf(`audit_trail_restarted:${REASON}`);
    expect(restarted).toMatchObject({ ip: null });
    expect(restarted.user_agent).toContain('a command on the server');
    expect(head()).toMatchObject({ start_seq: 8, seq: 8 });
    // The server's next check finds the new trail, whole, and tells the administrators.
    const report = await AuditTrail.check();
    expect(report).toMatchObject({ state: 'whole', start_seq: 8, lines: { tied: 1, not_tied: 0 } });
    expect(sendAccountNotice.mock.calls.map((call) => call[0].subject)).toEqual(['OSCAR — the audit trail was started again', 'OSCAR — the audit trail was started again']);
    expect(write('goes_on')).toMatchObject({ seq: 9, whole: true });
    expect((await AuditTrail.check()).state).toBe('whole');
    expect(sendAccountNotice).toHaveBeenCalledTimes(2);
  });

  test('restart: refused on a trail that holds, and on one that is not started', async () => {
    started(5);
    const kept = head();
    expect(await command(['restart', REASON])).toBe(1);
    expect(said.at(-1)).toBe('Nothing to start again: only a trail that does not hold is started again.');
    expect(head()).toEqual(kept);
    fresh();
    expect(await command(['restart', REASON])).toBe(1);
    expect(head()).toBeUndefined();
  });

  test('restart: a reason is asked, of ten characters at least', async () => {
    started(5);
    run('DELETE FROM audit_chain_head');
    for (const args of [['restart'], ['restart', ''], ['restart', 'too short'], ['restart', REASON, 'more'], ['check', 'more'], ['mend'], []]) {
      expect([args, await command(args)]).toEqual([args, 2]);
      expect(said[0]).toMatch(/^usage: /);
    }
    expect(head()).toBeUndefined();
  });

  test('restart: the reason is kept as one line of plain text, cut at 200 characters', async () => {
    started(2);
    run('DELETE FROM audit_chain_head');
    const typed = `line one\nline two\tand\u0000 a   lot of spaces ${'x'.repeat(300)}`;
    expect(await command(['restart', typed])).toBe(0);
    const kept = get("SELECT event_type FROM auth_events WHERE event_type LIKE 'audit_trail_restarted:%'").event_type.slice('audit_trail_restarted:'.length);
    expect(kept).toHaveLength(200);
    expect(kept.startsWith('line one line two and a lot of spaces xxx')).toBe(true);
  });

  test('without the key of the trail the command does nothing', async () => {
    started(5);
    run('DELETE FROM audit_chain_head');
    for (const args of [['check'], ['restart', REASON]]) {
      expect(await command(args, { env: {} })).toBe(2);
      expect(said).toEqual(["The server's ENCRYPTION_KEY is not in this command's environment: run it in the server's container."]);
    }
    expect(head()).toBeUndefined();
  });

  test('with another key the trail does not hold, and is not this command\'s to read', async () => {
    started(5);
    expect(await command(['check'], { env: { ENCRYPTION_KEY: 'ab'.repeat(32) } })).toBe(1);
    expect(said[0]).toBe('The audit trail does NOT hold: 1 place.');
    expect(said[1]).toContain('was changed');
  });

  test('a database that is not there', async () => {
    expect(await command(['check'], { file: path.join(path.dirname(FILE), 'no-such-oscar.db') })).toBe(1);
    expect(said[0]).toMatch(/^no database at /);
    expect(fs.existsSync(path.join(path.dirname(FILE), 'no-such-oscar.db'))).toBe(false);
  });

  test('the two-factor reset command ties its line', async () => {
    started(3);
    const lines = [];
    expect(resetCommand([emailOf('company_user')], { log: (line) => lines.push(line), env, file: FILE })).toBe(0);
    expect(lines).toHaveLength(1);
    expect(entryOf(lineOf('mfa_reset_by_command').id)).toMatchObject({ seq: 5 });
    expect((await AuditTrail.check()).state).toBe('whole');
  });

  test('without the key its line is written all the same, the command says it is not tied, and the check names it', async () => {
    started(3);
    const lines = [];
    expect(resetCommand([emailOf('company_user')], { log: (line) => lines.push(line), env: {}, file: FILE })).toBe(0);
    expect(lines).toHaveLength(2);
    expect(lines[1]).toMatch(/^Its line of the audit log is not tied to the audit trail/);
    const line = lineOf('mfa_reset_by_command');
    expect(line).toMatchObject({ email: emailOf('company_user') });
    const report = await AuditTrail.check();
    expect(kindsOf(report)).toEqual({ line_not_tied: 1 });
    expect(report.first.line).toBe(line.id);
  });
});

describe('GET /v1/admin/audit-trail and POST /v1/admin/audit-trail/check', () => {
  const app = buildAppWithRoute('/v1/admin/audit-trail', '../../src/api/routes/admin-audit-trail');
  const as = (role) => ({ Authorization: `Bearer ${token(role)}` });

  test('administrators only', async () => {
    for (const [method, url] of [['get', '/v1/admin/audit-trail'], ['post', '/v1/admin/audit-trail/check']]) {
      expect([url, (await request(app)[method](url)).status]).toEqual([url, 401]);
      for (const role of ['company_user', 'test_manager', 'certification_user']) {
        expect([url, role, (await request(app)[method](url).set(as(role))).status]).toEqual([url, role, 403]);
      }
    }
    expect(count('auth_events')).toBe(0);
  });

  test('before any check: not checked', async () => {
    const res = await request(app).get('/v1/admin/audit-trail').set(as('administrator'));
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toEqual({ trail: { state: 'not_checked', checked_at: null, checking: false } });
  });

  test('a check asked: its report, a line of the audit log, and the same report read afterwards', async () => {
    started(4);
    const res = await request(app).post('/v1/admin/audit-trail/check').set(as('administrator')).set('User-Agent', 'TrailTest/1');
    expect(res.status).toBe(200);
    expect(res.body.trail).toMatchObject({ state: 'whole', breaks: 0, kinds: [], first: null, lines: { tied: 5, before: 0, not_tied: 0 }, checking: false });
    expect(Object.keys(res.body.trail).sort()).toEqual(['breaks', 'checked_at', 'checking', 'duration_ms', 'end_seq', 'first', 'kinds', 'lines', 'since', 'start_seq', 'state']);
    expect(lineOf('audit_trail_checked:whole')).toMatchObject({ user_id: userIds.administrator, email: emailOf('administrator'), user_agent: 'TrailTest/1' });
    const read = await request(app).get('/v1/admin/audit-trail').set(as('administrator'));
    expect(read.body.trail).toEqual(res.body.trail);
    expect((await AuditTrail.check()).state).toBe('whole');
  });

  test('a check that finds a break answers it, and changes nothing of the trail', async () => {
    started(4);
    const line = lineOf('event:2');
    run('DELETE FROM auth_events WHERE id = ?', [line.id]);
    const kept = head();
    const res = await request(app).post('/v1/admin/audit-trail/check').set(as('administrator'));
    expect(res.body.trail).toMatchObject({ state: 'broken', breaks: 1, kinds: [{ kind: 'line_removed', count: 1, text: 'a line was removed' }], first: { kind: 'line_removed', seq: 3, line: line.id } });
    expect(lineOf('audit_trail_checked:broken')).toBeDefined();
    expect(head().start_seq).toBe(kept.start_seq);
    expect((await request(app).post('/v1/admin/audit-trail/check').set(as('administrator'))).body.trail.state).toBe('broken');
  });
});

describe('the metrics', () => {
  const metric = async (name) => metrics.register.getSingleMetricAsString(name);

  test('a trail that holds, then one that does not', async () => {
    started(4);
    await AuditTrail.check();
    let state = await metric('oscar_audit_trail_state');
    expect(state).toContain('oscar_audit_trail_state{state="whole"} 1');
    expect(state).toContain('oscar_audit_trail_state{state="broken"} 0');
    expect(state).toContain('oscar_audit_trail_state{state="not_checked"} 0');
    expect(await metric('oscar_audit_trail_breaks')).toMatch(/^oscar_audit_trail_breaks 0$/m);
    expect(await metric('oscar_audit_trail_seq')).toMatch(/^oscar_audit_trail_seq 5$/m);
    const checked = Number((await metric('oscar_audit_trail_last_check_timestamp_seconds')).match(/^oscar_audit_trail_last_check_timestamp_seconds (\d+)$/m)[1]);
    expect(Math.abs(checked - Date.now() / 1000)).toBeLessThan(120);

    run('DELETE FROM auth_events WHERE event_type IN (?, ?)', ['event:1', 'event:3']);
    await AuditTrail.check();
    state = await metric('oscar_audit_trail_state');
    expect(state).toContain('oscar_audit_trail_state{state="whole"} 0');
    expect(state).toContain('oscar_audit_trail_state{state="broken"} 1');
    expect(await metric('oscar_audit_trail_breaks')).toMatch(/^oscar_audit_trail_breaks 2$/m);
  });

  test('the place of the last line follows each line written', async () => {
    started(2);
    expect(await metric('oscar_audit_trail_seq')).toMatch(/^oscar_audit_trail_seq 3$/m);
    write('one_more');
    expect(await metric('oscar_audit_trail_seq')).toMatch(/^oscar_audit_trail_seq 4$/m);
  });

  test('a check that could not be made shows as not checked, and keeps the time of the last one made', async () => {
    started(2);
    await AuditTrail.check();
    const before = await metric('oscar_audit_trail_last_check_timestamp_seconds');
    const spy = jest.spyOn(Store, 'check').mockRejectedValueOnce(new Error('database is locked'));
    try {
      await AuditTrail.check();
    } finally {
      spy.mockRestore();
    }
    expect(await metric('oscar_audit_trail_state')).toContain('oscar_audit_trail_state{state="not_checked"} 1');
    expect(await metric('oscar_audit_trail_last_check_timestamp_seconds')).toBe(before);
  });
});

describe('the one place that writes a line', () => {
  const SRC = path.join(__dirname, '..', '..', 'src');
  function sources(dir, found = []) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) sources(full, found);
      else if (entry.name.endsWith('.js')) found.push(full);
    }
    return found;
  }
  const files = sources(SRC).map((file) => ({ name: path.relative(SRC, file).split(path.sep).join('/'), text: fs.readFileSync(file, 'utf8') }));
  const naming = (pattern) => files.filter((file) => pattern.test(file.text)).map((file) => file.name).sort();

  test('only the trail\'s store inserts into auth_events, and the command\'s fallback for a database without a trail', () => {
    expect(naming(/INTO\s+auth_events/i)).toEqual(['utils/auditTrailCommand.js', 'utils/auditTrailStore.js']);
  });

  test('no file of the server removes a line', () => {
    expect(naming(/DELETE\s+FROM\s+auth_events/i)).toEqual([]);
  });

  test('the server changes a line only to cut its link to a deleted account or company', () => {
    expect(naming(/UPDATE\s+auth_events/i)).toEqual(['utils/companyPurge.js', 'utils/userDeletion.js']);
    const updates = files.flatMap((file) => file.text.match(/UPDATE\s+auth_events[^'`"]*/gi) || []);
    expect(updates.sort()).toEqual(['UPDATE auth_events SET company_id = NULL WHERE company_id = ?', 'UPDATE auth_events SET user_id = NULL WHERE user_id = ?']);
  });

  test('only the trail\'s store and the migration write the trail\'s two tables', () => {
    expect(naming(/(INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+audit_chain/i)).toEqual(['utils/auditTrailStore.js']);
  });

  test('the server starts the trail before it listens, and checks it then and daily', () => {
    const server = files.find((file) => file.name === 'server.js').text;
    const begin = server.indexOf('auditTrail.begin();');
    expect(begin).toBeGreaterThan(0);
    expect(server.indexOf('auditTrail.schedule();')).toBeGreaterThan(begin);
    expect(server.indexOf('app.listen(')).toBeGreaterThan(begin);
  });
});
