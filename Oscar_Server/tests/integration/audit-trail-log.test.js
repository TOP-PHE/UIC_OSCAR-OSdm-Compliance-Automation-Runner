// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * audit-trail-log.test.js — #1669: what the audit trail writes in the
 * server's log, which is kept outside the database: a copy of each line
 * written, with its place, and what a start or a check found.
 *
 * The logger is a stand-in that keeps what it is given.
 */

jest.mock('../../src/utils/logger', () => {
  const lines = [];
  const make = (bindings) => {
    const logger = { level: 'info', setLevel() {}, child: (more) => make({ ...bindings, ...more }) };
    for (const level of ['trace', 'debug', 'info', 'warn', 'error', 'fatal']) {
      logger[level] = (first, second) => { lines.push({ level, module: bindings.module, fields: typeof first === 'string' ? {} : first, text: typeof first === 'string' ? first : second }); };
    }
    return logger;
  };
  const root = make({});
  root.__lines = lines;
  return root;
});
jest.mock('../../src/utils/mailer', () => ({
  ...jest.requireActual('../../src/utils/mailer'),
  sendAccountNotice: jest.fn(() => Promise.resolve()),
}));

const db = require('../../src/db/db');
const logger = require('../../src/utils/logger');
const AuditTrail = require('../../src/utils/auditTrail');

const { run, get } = db;
const logged = (text) => logger.__lines.filter((line) => line.module === 'audit-trail' && line.text === text);

beforeEach(() => {
  run('DELETE FROM audit_chain');
  run('DELETE FROM audit_chain_head');
  run('DELETE FROM auth_events');
  AuditTrail._forget();
  logger.__lines.length = 0;
});

test('each line written is copied to the log, with its place and its tie', () => {
  AuditTrail.begin();
  logger.__lines.length = 0;
  const made = AuditTrail.write({ userId: null, email: 'someone@example.org', eventType: 'user_deleted:gone@example.org', ip: '192.0.2.7', userAgent: 'Firefox/Linux' });
  const copies = logged('audit line');
  expect(copies).toHaveLength(1);
  const entry = get('SELECT * FROM audit_chain WHERE event_id = ?', [made.line.id]);
  expect(copies[0]).toMatchObject({
    level: 'info',
    fields: { audit: { seq: 2, line: made.line.id, at: made.line.created_at, event: 'user_deleted:gone@example.org', email: 'someone@example.org', ip: '192.0.2.7', tie: entry.chain_hash } },
  });
  expect(Object.keys(copies[0].fields.audit).sort()).toEqual(['at', 'email', 'event', 'ip', 'line', 'seq', 'tie']);
});

test('one copy a line, in the order of the trail', () => {
  AuditTrail.begin();
  logger.__lines.length = 0;
  for (let i = 1; i <= 5; i += 1) AuditTrail.write({ eventType: `event:${i}` });
  expect(logged('audit line').map((line) => [line.fields.audit.seq, line.fields.audit.event])).toEqual([[2, 'event:1'], [3, 'event:2'], [4, 'event:3'], [5, 'event:4'], [6, 'event:5']]);
});

test('a line that could not be written is not copied: the log says it was not written, and not what it said', () => {
  AuditTrail.begin();
  logger.__lines.length = 0;
  const real = db.run;
  const spy = jest.spyOn(db, 'run').mockImplementation((sql, params) => {
    if (String(sql).startsWith('INSERT INTO audit_chain ')) throw new Error('disk full');
    return real(sql, params);
  });
  try {
    expect(AuditTrail.write({ email: 'someone@example.org', eventType: 'not_kept' })).toBeNull();
  } finally {
    spy.mockRestore();
  }
  expect(logged('audit line')).toEqual([]);
  expect(logged('audit line not written')).toEqual([{ level: 'error', module: 'audit-trail', fields: { err: 'disk full' }, text: 'audit line not written' }]);
  expect(JSON.stringify(logger.__lines)).not.toContain('not_kept');
});

test('a logger that throws stops no line', () => {
  AuditTrail.begin();
  const failing = jest.spyOn(logger.__lines, 'push').mockImplementation(() => { throw new Error('log pipe closed'); });
  let made;
  try {
    made = AuditTrail.write({ eventType: 'written_all_the_same' });
  } finally {
    failing.mockRestore();
  }
  expect(made).toMatchObject({ seq: 2 });
  expect(get("SELECT id FROM auth_events WHERE event_type = 'written_all_the_same'")).toBeDefined();
});

test('a trail that starts is a warning, with the lines it does not cover', () => {
  for (let i = 1; i <= 3; i += 1) run("INSERT INTO auth_events (email, event_type) VALUES ('old@example.org', ?)", [`before:${i}`]);
  AuditTrail.begin();
  expect(logged('the audit trail starts here: the lines written before are not covered')).toEqual([
    { level: 'warn', module: 'audit-trail', fields: { lines_before: 3 }, text: 'the audit trail starts here: the lines written before are not covered' },
  ]);
  expect(logged('audit line').map((line) => line.fields.audit.event)).toEqual(['audit_trail_started']);
});

test('a check says what it found: a trail that holds, then one that does not, by place and never by content', async () => {
  AuditTrail.begin();
  for (let i = 1; i <= 4; i += 1) AuditTrail.write({ email: 'someone@example.org', eventType: `event:${i}` });
  logger.__lines.length = 0;
  await AuditTrail.check();
  expect(logged('audit trail checked')).toHaveLength(1);
  expect(logged('audit trail checked')[0]).toMatchObject({ level: 'info', fields: { state: 'whole', lines: 5 } });

  const line = get("SELECT id FROM auth_events WHERE event_type = 'event:3'");
  run("UPDATE auth_events SET email = 'tampered@example.org' WHERE id = ?", [line.id]);
  logger.__lines.length = 0;
  await AuditTrail.check();
  const found = logged('the audit trail does not hold');
  expect(found).toHaveLength(1);
  expect(found[0]).toMatchObject({ level: 'error', fields: { breaks: 1, first: { kind: 'line_changed', seq: 4, line: line.id } } });
  expect(JSON.stringify(found)).not.toContain('tampered@example.org');
  expect(JSON.stringify(found)).not.toContain('event:3');
});

test('a check that cannot read is an error line', async () => {
  AuditTrail.begin();
  const Store = require('../../src/utils/auditTrailStore');
  const spy = jest.spyOn(Store, 'check').mockRejectedValueOnce(new Error('database is locked'));
  logger.__lines.length = 0;
  try {
    await AuditTrail.check();
  } finally {
    spy.mockRestore();
  }
  expect(logged('the audit trail could not be checked')).toEqual([
    { level: 'error', module: 'audit-trail', fields: { err: 'database is locked' }, text: 'the audit trail could not be checked' },
  ]);
});
