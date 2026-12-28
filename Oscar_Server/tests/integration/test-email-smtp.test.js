// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * test-email-smtp.test.js — what Send Test Email answers, the route and the
 * installed mail library together, against the stand-in mail server on
 * 127.0.0.1 (tests/helpers/smtp-stand-in.js): a mail server that offers
 * STARTTLS, and one that offers none. It is what an administrator does after
 * a release (Server Config, Send Test Email), without the real relay.
 *
 * mailer-smtp.test.js says the same of mailer.js alone, for every kind of
 * e-mail.
 */

process.env.JWT_SECRET = 'test-jwt-secret-for-test-email-smtp';

const jwt = require('jsonwebtoken');
const { randomUUID } = require('node:crypto');
const request = require('supertest');
const { buildAppWithRoute } = require('../helpers/test-app');
const { smtpStandIn } = require('../helpers/smtp-stand-in');
const { selfSigned, trust } = require('../helpers/self-signed');
const { MAIL_KEYS } = require('../../src/utils/mailSettings');
const { run, all } = require('../../src/db/db');

const app = buildAppWithRoute('/v1/admin', '../../src/api/routes/admin');

const USER = 'relay-login@example.org';
const PASS = 'not a real pass:word';
const ADMIN = 'admin@test-email-smtp.example';
const adminId = randomUUID();
const companyId = randomUUID();
const token = jwt.sign({ sub: adminId, email: ADMIN, companyId, role: 'administrator' }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' });

let pair;
let untrust;
let stand = null;
const envBefore = {};

beforeAll(() => {
  pair = selfSigned();
  untrust = trust(pair.cert);
  for (const key of MAIL_KEYS) envBefore[key] = process.env[key];
  run("INSERT INTO companies (id, name, slug) VALUES (?, 'Test Email Co', 'test-email-smtp-co')", [companyId]);
  run("INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, '$2b$12$fakehash', 'administrator')", [adminId, companyId, ADMIN]);
});

afterAll(() => {
  untrust();
  for (const key of MAIL_KEYS) {
    if (envBefore[key] === undefined) delete process.env[key];
    else process.env[key] = envBefore[key];
  }
  run('DELETE FROM auth_events WHERE user_id = ?', [adminId]);
  run('DELETE FROM users WHERE id = ?', [adminId]);
  run('DELETE FROM companies WHERE id = ?', [companyId]);
});

afterEach(async () => {
  if (stand) await stand.close();
  stand = null;
});

// A stand-in mail server, and the server's mail settings naming it.
async function mailServer(options) {
  stand = await smtpStandIn({ accounts: { [USER]: PASS }, ...options });
  for (const key of MAIL_KEYS) delete process.env[key];
  Object.assign(process.env, { SMTP_HOST: '127.0.0.1', SMTP_PORT: String(stand.port), SMTP_USER: USER, SMTP_PASS: PASS, SMTP_FROM: 'OSCAR Platform <noreply@oscar.example.org>' });
  return stand;
}

const sendTest = to => request(app).post('/v1/admin/test-email').set('Authorization', `Bearer ${token}`).send({ to });
const auditLines = () => all("SELECT event_type FROM auth_events WHERE user_id = ? AND event_type LIKE 'test_email:%' ORDER BY rowid", [adminId]).map(row => row.event_type);
const shape = line => line.replace(/^(EHLO|AUTH PLAIN) .*$/, '$1');

describe('POST /v1/admin/test-email, through the installed mail library', () => {
  test('a mail server that offers STARTTLS: the message is taken, after TLS and the sign-in', async () => {
    const server = await mailServer({ starttls: pair });
    const res = await sendTest('first@test-email-smtp.example');

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, to: 'first@test-email-smtp.example', accepted: ['first@test-email-smtp.example'], rejected: [] });
    expect(res.body.response).toMatch(/^250 /);
    expect(server.sessions[0].wire.map(shape).slice(0, 5)).toEqual(['EHLO', 'STARTTLS', '(TLS starts)', 'EHLO', 'AUTH PLAIN']);
    expect(server.sessions[0].message).not.toBeNull();
    expect(auditLines()).toContain('test_email:sent:first@test-email-smtp.example');
  });

  test('a mail server that offers no STARTTLS: the answer says so, and no user, password or message was sent', async () => {
    const server = await mailServer({});
    const res = await sendTest('second@test-email-smtp.example');

    // A failed send is an answer of the diagnosis, not a failure of the route.
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      ok: false,
      to: 'second@test-email-smtp.example',
      // The library's own sentence: it names the step, and the page shows it as it is.
      error: expect.stringContaining('STARTTLS'),
      code: 'ETLS',
      command: 'STARTTLS',
      responseCode: 502,
      response: '502 5.5.1 Command not implemented',
    });
    expect(server.sessions).toHaveLength(1);
    expect(server.sessions[0].wire.map(shape)).toEqual(['EHLO', 'STARTTLS']);
    expect(server.sessions[0]).toMatchObject({ user: null, pass: null, message: null });
    expect(auditLines()).toContain('test_email:failed:second@test-email-smtp.example:ETLS');
  });
});
