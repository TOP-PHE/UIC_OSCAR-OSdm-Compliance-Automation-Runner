// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * admin-account-rules.test.js — what an administrator does on an account and
 * on a company, and what it leaves to others (#221 review):
 *  - its own role and its own second factor are another administrator's;
 *  - an administrator or a certifier belongs to the UIC, and to no company;
 *  - a company's only Test Manager keeps the role, and a company whose Test
 *    Managers an administrator changes is told (who else is told, and of
 *    what: admin-account-notices.test.js);
 *  - the audit line of a change names the account and both roles;
 *  - a provider is not a company of the two company routes.
 * The mailer is a stand-in here: what is sent, and to whom.
 */

process.env.JWT_SECRET = 'test-jwt-secret-for-admin-account-rules';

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
const { run, get, all } = require('../../src/db/db');
const { ensurePlatformCompany } = require('../../src/api/helpers/shared');
const mailer = require('../../src/utils/mailer');
const RecentCode = require('../../src/utils/recentCode');

const app = express();
app.use(express.json());
app.use('/v1/admin', require('../../src/api/routes/admin'));

const PLAT = ensurePlatformCompany().id;
const ADMIN = uuidv4();
const tag = () => uuidv4().slice(0, 8);
const mail = (s) => `${s}-${tag()}@rules.test`;

function addUser(role, companyId, { status = 'active' } = {}) {
  const user = { id: uuidv4(), email: mail(role.replace('_', '-')), role, companyId };
  run(`INSERT INTO users (id, company_id, email, password_hash, role, status) VALUES (?, ?, ?, 'x', ?, ?)`,
    [user.id, companyId, user.email, role, status]);
  return user;
}
function addCompany(name, parentId = null) {
  const id = uuidv4();
  run('INSERT INTO companies (id, name, slug, parent_id) VALUES (?, ?, ?, ?)', [id, `${name} ${tag()}`, `rules-${tag()}`, parentId]);
  return id;
}
function bearer(id) {
  const u = get('SELECT email, role, company_id FROM users WHERE id = ?', [id]);
  return `Bearer ${jwt.sign({ sub: id, email: u.email, companyId: u.company_id, role: u.role }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' })}`;
}
const as = (id) => ({
  patch: (url, body) => request(app).patch(`/v1/admin${url}`).set('Authorization', bearer(id)).send(body),
  post: (url) => request(app).post(`/v1/admin${url}`).set('Authorization', bearer(id)).send({}),
  del: (url) => request(app).delete(`/v1/admin${url}`).set('Authorization', bearer(id)),
});
const row = (id) => get('SELECT * FROM users WHERE id = ?', [id]);
const linesOf = (adminId) => all('SELECT event_type, company_id FROM auth_events WHERE user_id = ? ORDER BY id', [adminId]);
const lastLine = (adminId) => linesOf(adminId).at(-1);
const sentTo = () => mailer.sendAccountNotice.mock.calls.map(([notice]) => notice.to).sort((a, b) => a.localeCompare(b));

beforeAll(() => run(`INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, 'x', 'administrator')`, [ADMIN, PLAT, mail('admin')]));
beforeEach(() => mailer.sendAccountNotice.mockClear());

describe("an administrator's own account", () => {
  test('its role is another administrator\'s to change: refused, nothing written, no session ended', async () => {
    const self = addUser('administrator', PLAT);
    const lines = linesOf(self.id).length;
    for (const role of ['certification_user', 'test_manager', 'company_user']) {
      const res = await as(self.id).patch(`/users/${self.id}`, { role, company_id: addCompany('Own') });
      expect([role, res.status]).toEqual([role, 409]);
      expect(res.body.detail).toMatch(/another administrator/);
    }
    expect(row(self.id)).toMatchObject({ role: 'administrator', company_id: PLAT, sessions_valid_after: null });
    expect(linesOf(self.id)).toHaveLength(lines);
    expect(mailer.sendAccountNotice).not.toHaveBeenCalled();
  });

  test('the same role sent as it is passes, as the page sends it', async () => {
    const self = addUser('administrator', PLAT);
    expect((await as(self.id).patch(`/users/${self.id}`, { role: 'administrator' })).status).toBe(200);
    expect(row(self.id).role).toBe('administrator');
  });

  test('another administrator changes it', async () => {
    const other = addUser('administrator', PLAT);
    expect((await as(ADMIN).patch(`/users/${other.id}`, { role: 'certification_user' })).status).toBe(200);
    expect(row(other.id).role).toBe('certification_user');
  });

  test('its second factor is another administrator\'s to reset: refused, the factor and the sessions kept', async () => {
    const self = addUser('administrator', PLAT);
    run(`UPDATE users SET mfa_enabled_at = datetime('now'), mfa_secret_enc = 'kept' WHERE id = ?`, [self.id]);
    // #1695: the reset asks for a code given in this session a moment ago; this session has one.
    const jti = uuidv4();
    RecentCode.note(jti, self.id);
    const token = jwt.sign({ sub: self.id, email: self.email, companyId: PLAT, role: 'administrator', mfa: true, jti }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' });
    const res = await request(app).post(`/v1/admin/users/${self.id}/mfa/reset`).set('Authorization', `Bearer ${token}`).send({});
    expect(res.status).toBe(409);
    expect(res.body.detail).toMatch(/another administrator resets it/);
    expect(row(self.id)).toMatchObject({ mfa_secret_enc: 'kept', sessions_valid_after: null });
    expect(mailer.sendAccountNotice).not.toHaveBeenCalled();
    expect(linesOf(self.id).filter(line => line.event_type.startsWith('mfa_reset'))).toHaveLength(0);
    // Another administrator's reset is the way.
    expect((await as(ADMIN).post(`/users/${self.id}/mfa/reset`)).status).toBe(200);
    expect(row(self.id).mfa_secret_enc).toBeNull();
  });
});

describe('an administrator or a certifier belongs to the UIC', () => {
  test.each(['certification_user', 'administrator'])('a %s is placed in no company, with or without its role sent', async (role) => {
    const account = addUser(role, PLAT);
    const company = addCompany('Placed');
    for (const body of [{ company_id: company }, { role, company_id: company }]) {
      const res = await as(ADMIN).patch(`/users/${account.id}`, body);
      expect([Object.keys(body).join('+'), res.status]).toEqual([Object.keys(body).join('+'), 409]);
      expect(res.body.detail).toMatch(/belongs to the UIC/);
    }
    expect(row(account.id)).toMatchObject({ role, company_id: PLAT, sessions_valid_after: null });
  });

  test('its own company sent back, or none, passes', async () => {
    const account = addUser('certification_user', PLAT);
    expect((await as(ADMIN).patch(`/users/${account.id}`, { role: 'certification_user', company_id: PLAT })).status).toBe(200);
    expect((await as(ADMIN).patch(`/users/${account.id}`, { role: 'administrator' })).status).toBe(200);
    expect(row(account.id)).toMatchObject({ role: 'administrator', company_id: PLAT });
  });
});

describe("a company's only Test Manager", () => {
  test('keeps the role; with it kept, the administrator names no other', async () => {
    const company = addCompany('Only');
    const manager = addUser('test_manager', company);
    const tester = addUser('company_user', company);
    const demoted = await as(ADMIN).patch(`/users/${manager.id}`, { role: 'company_user' });
    expect(demoted.status).toBe(409);
    expect(demoted.body.detail).toMatch(/only Test Manager/);
    expect(row(manager.id)).toMatchObject({ role: 'test_manager', sessions_valid_after: null });
    expect((await as(ADMIN).patch(`/users/${tester.id}`, { role: 'test_manager' })).status).toBe(409);
    expect(row(tester.id).role).toBe('company_user');
    expect(mailer.sendAccountNotice).not.toHaveBeenCalled();
  });

  test('one of two goes back to tester, and the line names the account and both roles', async () => {
    const company = addCompany('Two');
    const first = addUser('test_manager', company);
    const stays = addUser('test_manager', company);
    addUser('company_user', company);
    expect((await as(ADMIN).patch(`/users/${first.id}`, { role: 'company_user' })).status).toBe(200);
    expect(row(first.id).role).toBe('company_user');
    expect(lastLine(ADMIN)).toEqual({ event_type: `user_role_changed:${first.email}:test_manager:company_user`, company_id: null });
    // Nobody was named Test Manager: the company's Test Manager is told of
    // the change, not the whole company.
    expect(sentTo()).toEqual([stays.email]);
  });

  test('a Test Manager who is not active is not the company\'s only one', async () => {
    const company = addCompany('Pending');
    const pending = addUser('test_manager', company, { status: 'pending' });
    expect((await as(ADMIN).patch(`/users/${pending.id}`, { role: 'company_user' })).status).toBe(200);
  });

  test('deleted where the person has left: the line says so, and the company and that address are told', async () => {
    const company = addCompany('Left');
    const manager = addUser('test_manager', company);
    const tester = addUser('company_user', company);
    const other = addUser('company_user', company);
    addUser('company_user', company, { status: 'pending' });
    addUser('api_client', company);
    const res = await as(ADMIN).del(`/users/${manager.id}`);
    expect(res.status).toBe(200);
    expect(row(manager.id)).toBeUndefined();
    expect(lastLine(ADMIN)).toEqual({ event_type: `user_deleted:${manager.email}:test_manager:only_test_manager`, company_id: company });
    expect(sentTo()).toEqual([manager.email, other.email, tester.email].sort((a, b) => a.localeCompare(b)));
    const notice = mailer.sendAccountNotice.mock.calls[0][0];
    expect(notice.subject).toMatch(/has no Test Manager/);
    expect(notice.lines.join(' ')).toContain(`deleted the account of ${manager.email}`);
    expect(JSON.stringify(notice)).not.toContain(row(ADMIN).email);

    // The administrator then names one of its users, and the company is told who.
    mailer.sendAccountNotice.mockClear();
    expect((await as(ADMIN).patch(`/users/${tester.id}`, { role: 'test_manager' })).status).toBe(200);
    expect(lastLine(ADMIN)).toEqual({ event_type: `user_role_changed:${tester.email}:company_user:test_manager`, company_id: null });
    expect(sentTo()).toEqual([other.email, tester.email].sort((a, b) => a.localeCompare(b)));
    const named = mailer.sendAccountNotice.mock.calls[0][0];
    expect(named.subject).toMatch(/has a new Test Manager/);
    expect(named.lines.join(' ')).toContain(`named ${tester.email} Test Manager`);
  });

  test('a Test Manager left pending and approved where the company has none: the line says the role, the company is told', async () => {
    const company = addCompany('Approved');
    const tester = addUser('company_user', company);
    const pendingTester = addUser('company_user', company, { status: 'pending' });
    const pendingManager = addUser('test_manager', company, { status: 'pending' });
    expect((await as(ADMIN).post(`/users/${pendingTester.id}/approve`)).status).toBe(200);
    expect(lastLine(ADMIN)).toEqual({ event_type: `user_approved:${pendingTester.email}:company_user`, company_id: null });
    expect(mailer.sendAccountNotice).not.toHaveBeenCalled();
    expect((await as(ADMIN).post(`/users/${pendingManager.id}/approve`)).status).toBe(200);
    expect(lastLine(ADMIN)).toEqual({ event_type: `user_approved:${pendingManager.email}:test_manager`, company_id: null });
    expect(sentTo()).toEqual([tester.email, pendingTester.email, pendingManager.email].sort((a, b) => a.localeCompare(b)));
    expect(mailer.sendAccountNotice.mock.calls[0][0].lines.join(' ')).toContain(`named ${pendingManager.email} Test Manager`);
  });

  test('deleted with nobody left in the company: the address deleted is told, and no account of a company', async () => {
    const company = addCompany('Empty');
    const manager = addUser('test_manager', company);
    expect((await as(ADMIN).del(`/users/${manager.id}`)).status).toBe(200);
    expect(lastLine(ADMIN).event_type).toBe(`user_deleted:${manager.email}:test_manager:only_test_manager`);
    // The other administrators too (admin-account-notices.test.js), never the one who acts.
    const administrators = all(`SELECT email FROM users WHERE role = 'administrator' AND id != ?`, [ADMIN]).map(r => r.email);
    expect(sentTo()).toEqual([manager.email, ...administrators].sort((a, b) => a.localeCompare(b)));
  });

  test('a notice that cannot be sent undoes nothing', async () => {
    const company = addCompany('Unsent');
    const manager = addUser('test_manager', company);
    addUser('company_user', company);
    mailer.sendAccountNotice.mockImplementation(async () => { throw new Error('no mail today'); });
    try {
      expect((await as(ADMIN).del(`/users/${manager.id}`)).status).toBe(200);
    } finally {
      mailer.sendAccountNotice.mockImplementation(async () => ({}));
    }
    expect(row(manager.id)).toBeUndefined();
  });
});

describe('the audit line of a deletion', () => {
  test('says the role the account had; a tester or one of two Test Managers is told to the Test Managers, a certifier to its address and the administrators', async () => {
    const company = addCompany('Audit');
    const manager = addUser('test_manager', company);
    const stays = addUser('test_manager', company);
    const tester = addUser('company_user', company);
    const certifier = addUser('certification_user', PLAT);
    expect((await as(ADMIN).del(`/users/${tester.id}`)).status).toBe(200);
    expect(lastLine(ADMIN).event_type).toBe(`user_deleted:${tester.email}:company_user`);
    expect(sentTo()).toEqual([manager.email, stays.email].sort((a, b) => a.localeCompare(b)));
    mailer.sendAccountNotice.mockClear();
    expect((await as(ADMIN).del(`/users/${manager.id}`)).status).toBe(200);
    expect(lastLine(ADMIN).event_type).toBe(`user_deleted:${manager.email}:test_manager`);
    expect(sentTo()).toEqual([stays.email]);
    mailer.sendAccountNotice.mockClear();
    expect((await as(ADMIN).del(`/users/${certifier.id}`)).status).toBe(200);
    expect(lastLine(ADMIN).event_type).toBe(`user_deleted:${certifier.email}:certification_user`);
    const administrators = all(`SELECT email FROM users WHERE role = 'administrator'`).map(r => r.email);
    expect(sentTo()).toEqual([certifier.email, ...administrators].sort((a, b) => a.localeCompare(b)));
  });
});

describe('a provider is not a company of the company routes', () => {
  test('PATCH and DELETE answer 404 and change nothing; its distributor is still renamed', async () => {
    const distributor = addCompany('Distributor');
    const provider = addCompany('Provider', distributor);
    const before = get('SELECT name, slug FROM companies WHERE id = ?', [provider]);
    const lines = linesOf(ADMIN).length;
    expect((await as(ADMIN).patch(`/companies/${provider}`, { name: `Renamed ${tag()}` })).status).toBe(404);
    expect((await as(ADMIN).patch(`/companies/${provider}`, { slug: `renamed-${tag()}` })).status).toBe(404);
    expect((await as(ADMIN).del(`/companies/${provider}`)).status).toBe(404);
    expect(get('SELECT name, slug FROM companies WHERE id = ?', [provider])).toEqual(before);
    expect(linesOf(ADMIN)).toHaveLength(lines);
    const name = `Distributor renamed ${tag()}`;
    const renamed = await as(ADMIN).patch(`/companies/${distributor}`, { name });
    expect(renamed.status).toBe(200);
    expect(renamed.body.company.name).toBe(name);
    // The distributor is still not deleted while it has a provider.
    expect((await as(ADMIN).del(`/companies/${distributor}`)).status).toBe(409);
  });
});
