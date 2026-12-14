// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * developer-links.test.js — what only a developer's server does
 * (utils/serverMode.js: NODE_ENV says `development` or `test`), on a server
 * with no mail server: the link of a public form is its answer, the mailer
 * goes on without sending, and a link is built from the request's host
 * where APP_URL is not set. A server whose NODE_ENV is not set, or says
 * anything else, does none of it.
 */

process.env.JWT_SECRET = 'test-jwt-secret-for-developer-links';
process.env.AUTH_RATE_LIMIT_MAX = '1000';

const express = require('express');
const bcrypt  = require('bcrypt');
const jwt     = require('jsonwebtoken');
const request = require('supertest');
const { randomUUID } = require('node:crypto');
const { run, get } = require('../../src/db/db');
const mailer = require('../../src/utils/mailer');
const { linkTo } = require('../../src/api/helpers/shared');

const authRouter = require('../../src/api/routes/auth');
const app = express();
app.use(express.json());
app.use('/v1/auth', authRouter);
app.use('/v1/admin', require('../../src/api/routes/admin'));
app.use((err, req, res, _next) => res.status(500).json({ status: 500, detail: err.message }));

const COMPANY = randomUUID();
const ADMIN = randomUUID();
const DEVELOPER = ['development', 'test'];
const NOT_DEVELOPER = [undefined, '', 'staging', 'production'];

const saved = { NODE_ENV: process.env.NODE_ENV, APP_URL: process.env.APP_URL };
function mode(value) {
  if (value === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = value;
}
afterEach(() => {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
});

function addUser(role = 'company_user') {
  const id = randomUUID();
  const email = `${role}-${id.slice(0, 8)}@developer-links.example`;
  run('INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, ?, ?)',
    [id, COMPANY, email, bcrypt.hashSync('Developer-Links-1', 4), role]);
  return { id, email };
}

const adminToken = () => jwt.sign({ sub: ADMIN, email: 'admin@developer-links.example', companyId: COMPANY, role: 'administrator' },
  process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' });

beforeAll(() => {
  run(`INSERT INTO companies (id, name, slug, auth_mode) VALUES (?, 'Developer links', ?, 'bearer')`, [COMPANY, `developer-links-${COMPANY.slice(0, 8)}`]);
  run('INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, ?, ?)',
    [ADMIN, COMPANY, 'admin@developer-links.example', 'x', 'administrator']);
  expect(mailer.isSmtpConfigured()).toBe(false);
});

// The form takes five requests an hour from one address: one here for a
// developer's server (`test` is every other suite's mode), four for the rest.
describe('the password reset form, with no mail server', () => {
  test('answers the link on a developer\'s server', async () => {
    const user = addUser();
    mode('development');
    const res = await request(app).post('/v1/auth/password-reset/request').send({ email: user.email });
    expect(res.status).toBe(200);
    expect(res.body.resetUrl).toMatch(/reset-password\.html\?token=/);
  });

  test('answers no link anywhere else: the words of every answer, and nothing more', async () => {
    for (const value of NOT_DEVELOPER) {
      const user = addUser();
      mode(value);
      const res = await request(app).post('/v1/auth/password-reset/request').send({ email: user.email });
      await authRouter._afterAnswers();
      expect([value, res.status]).toEqual([value, 200]);
      expect(res.body).toEqual({ message: 'If an account exists for this email, a password-reset link has been sent.' });
    }
  });
});

describe('the access request form, with no mail server', () => {
  const ask = (email) => request(app).post('/v1/auth/register/request').send({ email, name: 'Someone', company: 'A company' });

  test('answers the link on a developer\'s server', async () => {
    for (const value of DEVELOPER) {
      mode(value);
      const res = await ask(`new-${randomUUID().slice(0, 8)}@developer-links.example`);
      expect(res.status).toBe(200);
      expect(res.body.verificationUrl).toMatch(/token=/);
    }
  });

  test('answers no link anywhere else', async () => {
    for (const value of NOT_DEVELOPER) {
      mode(value);
      const res = await ask(`new-${randomUUID().slice(0, 8)}@developer-links.example`);
      await authRouter._afterAnswers();
      expect([value, res.status]).toEqual([value, 200]);
      expect(JSON.stringify(res.body)).not.toMatch(/token=|verificationUrl|DEV MODE/);
    }
  });
});

describe('the mailer, with no mail server', () => {
  const senders = [
    ['a confirmation', () => mailer.sendVerificationEmail({ to: 'a@developer-links.example', verificationUrl: 'https://oscar.example.org/verify?token=abc' })],
    ['a request to approve', () => mailer.sendPendingApprovalEmail({ to: ['a@developer-links.example'], applicantEmail: 'b@developer-links.example', companyName: 'A company', reviewUrl: 'https://oscar.example.org/admin.html' })],
    ['a password reset', () => mailer.sendPasswordResetEmail({ to: 'a@developer-links.example', resetUrl: 'https://oscar.example.org/reset-password.html?token=abc' })],
    ['a notice', () => mailer.sendAccountNotice({ to: 'a@developer-links.example', subject: 'S', heading: 'H', lines: ['L'] })],
  ];

  test.each(senders)('%s goes on without sending on a developer\'s server', async (_name, send) => {
    for (const value of DEVELOPER) {
      mode(value);
      await expect(send()).resolves.toMatchObject({ devMode: true });
    }
  });

  test.each(senders)('%s is refused anywhere else', async (_name, send) => {
    for (const value of NOT_DEVELOPER) {
      mode(value);
      await expect(send()).rejects.toThrow('SMTP is not configured');
    }
  });
});

describe('a link, where APP_URL is not set', () => {
  const req = { protocol: 'https', get: (name) => (name.toLowerCase() === 'host' ? 'someone-else.example' : undefined) };

  test('takes the request\'s host on a developer\'s server only', () => {
    delete process.env.APP_URL;
    for (const value of DEVELOPER) {
      mode(value);
      expect(linkTo(req, '/index.html')).toBe('https://someone-else.example/index.html');
    }
    for (const value of NOT_DEVELOPER) {
      mode(value);
      expect([value, linkTo(req, '/index.html')]).toEqual([value, undefined]);
    }
  });

  test('the administrator\'s reset link is not built anywhere else: 503, and no token is kept', async () => {
    const user = addUser('certification_user');
    const generate = () => request(app).post(`/v1/admin/users/${user.id}/generate-reset-link`)
      .set('Authorization', `Bearer ${adminToken()}`).set('Host', 'someone-else.example');
    delete process.env.APP_URL;
    for (const value of NOT_DEVELOPER) {
      mode(value);
      const res = await generate();
      expect([value, res.status]).toEqual([value, 503]);
      expect(JSON.stringify(res.body)).not.toContain('someone-else.example');
      expect(get('SELECT COUNT(*) AS n FROM password_reset_tokens WHERE user_id = ?', [user.id]).n).toBe(0);
    }
    mode('development');
    const res = await generate();
    expect(res.status).toBe(200);
    expect(res.body.resetUrl).toMatch(/^http:\/\/someone-else\.example\/reset-password\.html\?token=/);
  });
});
