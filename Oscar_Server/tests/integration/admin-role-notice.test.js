// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * admin-role-notice.test.js — #1460: the owner of a platform account is told
 * by e-mail when an administrator changes its role, in case they did not ask
 * for it. The mailer is a stand-in here: what is sent, and to whom.
 */

process.env.JWT_SECRET = 'test-jwt-secret-for-role-notice';

jest.mock('../../src/utils/mailer', () => {
  const real = jest.requireActual('../../src/utils/mailer');
  const mocked = {};
  for (const name of Object.keys(real)) mocked[name] = jest.fn(async () => ({}));
  mocked.isSmtpConfigured = jest.fn(() => true);
  return mocked;
});

const express = require('express');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const { randomUUID: uuidv4 } = require('node:crypto');
const { run, get } = require('../../src/db/db');
const { ensurePlatformCompany } = require('../../src/api/helpers/shared');
const mailer = require('../../src/utils/mailer');

const app = express();
app.use(express.json());
app.use('/v1/admin', require('../../src/api/routes/admin'));

const PLAT = ensurePlatformCompany().id;
const ADMIN = uuidv4();
const mail = (s) => `${s}-${uuidv4().slice(0, 8)}@notice.test`;
const add = (id, role, email) => run(`INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, 'x', ?)`, [id, PLAT, email, role]);
function bearer(id) {
  const u = get('SELECT email, role, company_id FROM users WHERE id = ?', [id]);
  return `Bearer ${jwt.sign({ sub: id, email: u.email, companyId: u.company_id, role: u.role }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' })}`;
}
const patch = (id, body) => request(app).patch(`/v1/admin/users/${id}`).set('Authorization', bearer(ADMIN)).send(body);

beforeAll(() => add(ADMIN, 'administrator', mail('admin')));
beforeEach(() => mailer.sendAccountNotice.mockClear());

describe('a platform account whose role changes', () => {
  test('its owner is told, at their own address, what it was and what it is', async () => {
    const cert = uuidv4();
    const email = mail('cert');
    add(cert, 'certification_user', email);
    expect((await patch(cert, { role: 'administrator' })).status).toBe(200);
    // Two e-mails: the owner's, and the one the administrator who acts
    // receives at its own address (admin-account-notices.test.js).
    const acting = get('SELECT email FROM users WHERE id = ?', [ADMIN]).email;
    const toOwner = () => mailer.sendAccountNotice.mock.calls.map(([notice]) => notice).filter(notice => notice.to === email);
    expect(mailer.sendAccountNotice.mock.calls.map(([notice]) => notice.to).sort()).toEqual([acting, email].sort());
    const [sent] = toOwner();
    expect(sent.subject).toContain('role of your account changed');
    expect(sent.lines.join(' ')).toContain('from a certifier to an administrator');
    expect(JSON.stringify(sent)).not.toContain(acting);
    mailer.sendAccountNotice.mockClear();
    expect((await patch(cert, { role: 'certification_user' })).status).toBe(200);
    expect(toOwner()[0].lines.join(' ')).toContain('from an administrator to a certifier');
  });

  test('the same role again, or a change that is refused, sends nothing', async () => {
    const cert = uuidv4();
    add(cert, 'certification_user', mail('same'));
    expect((await patch(cert, { role: 'certification_user' })).status).toBe(200);
    expect((await patch(cert, { email: mail('other') })).status).toBe(409);
    expect(mailer.sendAccountNotice).not.toHaveBeenCalled();
  });

  test('a notice that cannot be sent does not undo the change', async () => {
    const cert = uuidv4();
    add(cert, 'certification_user', mail('fail'));
    mailer.sendAccountNotice.mockImplementationOnce(async () => { throw new Error('no mail today'); });
    expect((await patch(cert, { role: 'administrator' })).status).toBe(200);
    expect(get('SELECT role FROM users WHERE id = ?', [cert]).role).toBe('administrator');
  });

  test('where the server sends e-mail, no link is handed over for a platform account', async () => {
    const cert = uuidv4();
    add(cert, 'certification_user', mail('link'));
    const res = await request(app).post(`/v1/admin/users/${cert}/generate-reset-link`).set('Authorization', bearer(ADMIN));
    expect(res.status).toBe(403);
    expect(get('SELECT COUNT(*) AS n FROM password_reset_tokens WHERE user_id = ?', [cert]).n).toBe(0);
  });
});
