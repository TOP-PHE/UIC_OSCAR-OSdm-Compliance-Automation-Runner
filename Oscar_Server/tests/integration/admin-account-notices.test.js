// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * admin-account-notices.test.js — who is told by e-mail of what an
 * administrator changes among accounts (#1612):
 *  - the other active administrators, when an administrator or a certifier
 *    is invited, or made the other;
 *  - a company's active Test Managers, when an administrator changes the
 *    role of an account of their company or deletes one, where the whole
 *    company is not told already (admin-account-rules.test.js);
 * and the audit line of a role a Test Manager changes.
 * The mailer is a stand-in here: what is sent, and to whom.
 */

process.env.JWT_SECRET = 'test-jwt-secret-for-admin-account-notices';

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
const { deleteUserAccount } = require('../../src/utils/userDeletion');
const mailer = require('../../src/utils/mailer');

const app = express();
app.use(express.json());
app.use('/v1/admin', require('../../src/api/routes/admin'));
app.use('/v1/company/users', require('../../src/api/routes/company-users'));

const PLAT = ensurePlatformCompany().id;
const tag = () => uuidv4().slice(0, 8);
const mail = (s) => `${s}-${tag()}@notices.test`;
const sorted = (list) => [...list].sort((a, b) => a.localeCompare(b));

function addUser(role, companyId, { status = 'active' } = {}) {
  const user = { id: uuidv4(), email: mail(role.replace('_', '-')), role, companyId };
  run(`INSERT INTO users (id, company_id, email, password_hash, role, status) VALUES (?, ?, ?, 'x', ?, ?)`,
    [user.id, companyId, user.email, role, status]);
  return user;
}
function addCompany(name) {
  const company = { id: uuidv4(), name: `${name} ${tag()}` };
  run('INSERT INTO companies (id, name, slug) VALUES (?, ?, ?)', [company.id, company.name, `notices-${tag()}`]);
  return company;
}
function bearer(id) {
  const u = get('SELECT email, role, company_id FROM users WHERE id = ?', [id]);
  return `Bearer ${jwt.sign({ sub: id, email: u.email, companyId: u.company_id, role: u.role }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' })}`;
}
const as = (id) => ({
  post: (url, body = {}) => request(app).post(url).set('Authorization', bearer(id)).send(body),
  patch: (url, body) => request(app).patch(url).set('Authorization', bearer(id)).send(body),
  del: (url) => request(app).delete(url).set('Authorization', bearer(id)),
});
const row = (id) => get('SELECT * FROM users WHERE id = ?', [id]);
const lastLine = (userId) => all('SELECT event_type, company_id FROM auth_events WHERE user_id = ? ORDER BY id', [userId]).at(-1);
const notices = () => mailer.sendAccountNotice.mock.calls.map(([notice]) => notice);
const sentTo = () => sorted(notices().map(notice => notice.to));
const noticesTo = (address) => notices().filter(notice => notice.to === address);

// The administrators of this server: the one who acts, two others, and one
// whose account is not active. A certifier is no administrator.
let actor;
let first;
let second;
let made = [];
beforeAll(() => {
  actor = addUser('administrator', PLAT);
  first = addUser('administrator', PLAT);
  second = addUser('administrator', PLAT);
  addUser('administrator', PLAT, { status: 'pending' });
  addUser('certification_user', PLAT);
});
beforeEach(() => mailer.sendAccountNotice.mockClear());
// An account a test makes an administrator would be one of "the others" of
// the next test: it goes with the test.
afterEach(() => {
  for (const id of made) deleteUserAccount(id);
  made = [];
});
const keep = (user) => { made.push(user.id); return user; };

describe('the other administrators are told', () => {
  test.each([
    ['a certifier', 'certification_user', 'A certifier'],
    ['an administrator', 'administrator', 'An administrator'],
  ])('%s invited: every other active administrator, with who invited whom', async (words, role, heading) => {
    const email = mail('invited');
    const res = await as(actor.id).post('/v1/admin/users', { email, role });
    expect(res.status).toBe(201);
    made.push(res.body.user.id);
    // Not the one who invites, not the one invited, not an account that is
    // not active, not a certifier.
    expect(sentTo()).toEqual(sorted([first.email, second.email]));
    for (const notice of notices()) {
      expect(notice).toMatchObject({ subject: `OSCAR — ${words} was invited`, heading: `${heading} was invited` });
      expect(notice.lines[0]).toBe(`${actor.email} invited ${email} as ${words}.`);
      expect(notice.lines).toHaveLength(2);
      expect(notice.url).toMatch(/\/admin\.html\?tab=users$/);
    }
    expect(lastLine(actor.id).event_type).toBe(`user_invited:${email}:${role}`);
  });

  test('a certifier made an administrator, and back: the others are told, the owner by its own notice only', async () => {
    const account = keep(addUser('certification_user', PLAT));
    expect((await as(actor.id).patch(`/v1/admin/users/${account.id}`, { role: 'administrator' })).status).toBe(200);
    expect(sentTo()).toEqual(sorted([account.email, first.email, second.email]));
    expect(noticesTo(account.email).map(notice => notice.subject)).toEqual(['OSCAR — the role of your account changed']);
    expect(JSON.stringify(noticesTo(account.email))).not.toContain(actor.email);
    for (const other of [first, second]) {
      const [notice] = noticesTo(other.email);
      expect(notice).toMatchObject({ subject: 'OSCAR — a certifier was made an administrator', heading: 'A certifier was made an administrator' });
      expect(notice.lines[0]).toBe(`${actor.email} changed the account of ${account.email} from a certifier to an administrator.`);
      expect(notice.url).toMatch(/\/admin\.html\?tab=users$/);
    }

    mailer.sendAccountNotice.mockClear();
    expect((await as(actor.id).patch(`/v1/admin/users/${account.id}`, { role: 'certification_user' })).status).toBe(200);
    expect(sentTo()).toEqual(sorted([account.email, first.email, second.email]));
    const [back] = noticesTo(second.email);
    expect(back.subject).toBe('OSCAR — an administrator was made a certifier');
    expect(back.lines[0]).toBe(`${actor.email} changed the account of ${account.email} from an administrator to a certifier.`);
  });

  test('the same role sent again, a change refused, an invitation refused or into a company: no administrator is told', async () => {
    const account = keep(addUser('certification_user', PLAT));
    const company = addCompany('New');
    expect((await as(actor.id).patch(`/v1/admin/users/${account.id}`, { role: 'certification_user' })).status).toBe(200);
    expect((await as(actor.id).patch(`/v1/admin/users/${account.id}`, { role: 'administrator', company_id: company.id })).status).toBe(409);
    expect((await as(actor.id).patch(`/v1/admin/users/${actor.id}`, { role: 'certification_user' })).status).toBe(409);
    expect((await as(actor.id).post('/v1/admin/users', { email: account.email, role: 'administrator' })).status).toBe(409);
    const invited = await as(actor.id).post('/v1/admin/users', { email: mail('first-manager'), role: 'test_manager', company_id: company.id });
    expect(invited.status).toBe(201);
    expect(mailer.sendAccountNotice).not.toHaveBeenCalled();
  });

  test('a notice that cannot be sent undoes nothing', async () => {
    const account = keep(addUser('certification_user', PLAT));
    const email = mail('unsent');
    mailer.sendAccountNotice.mockImplementation(async () => { throw new Error('no mail today'); });
    try {
      const invited = await as(actor.id).post('/v1/admin/users', { email, role: 'certification_user' });
      expect(invited.status).toBe(201);
      made.push(invited.body.user.id);
      expect((await as(actor.id).patch(`/v1/admin/users/${account.id}`, { role: 'administrator' })).status).toBe(200);
      expect(mailer.sendAccountNotice).toHaveBeenCalled();
    } finally {
      mailer.sendAccountNotice.mockImplementation(async () => ({}));
    }
    expect(get('SELECT role FROM users WHERE email = ?', [email]).role).toBe('certification_user');
    expect(row(account.id).role).toBe('administrator');
  });
});

describe("a company's Test Managers are told", () => {
  // Two active Test Managers, one left pending, two testers; another company
  // with a Test Manager of its own.
  function aCompany() {
    const company = addCompany('Told');
    const other = addCompany('Elsewhere');
    addUser('test_manager', other.id);
    return {
      company,
      managers: [addUser('test_manager', company.id), addUser('test_manager', company.id)],
      pending: addUser('test_manager', company.id, { status: 'pending' }),
      testers: [addUser('company_user', company.id), addUser('company_user', company.id)],
    };
  }

  test('one of two Test Managers made a tester: the one who stays is told, and nobody else', async () => {
    const { company, managers: [changed, stays] } = aCompany();
    expect((await as(actor.id).patch(`/v1/admin/users/${changed.id}`, { role: 'company_user' })).status).toBe(200);
    expect(row(changed.id).role).toBe('company_user');
    expect(sentTo()).toEqual([stays.email]);
    const [notice] = notices();
    expect(notice).toMatchObject({
      subject: `OSCAR — an administrator changed a role in ${company.name}`,
      heading: `An administrator changed a role in ${company.name}`,
    });
    expect(notice.lines[0]).toBe(`An OSCAR administrator changed the account of ${changed.email}, of ${company.name}, from a Test Manager to a tester, and every session of that account ended.`);
    expect(notice.lines).toHaveLength(2);
    // The company is not told which administrator.
    expect(JSON.stringify(notice)).not.toContain(actor.email);
  });

  test('a tester deleted: each active Test Manager is told', async () => {
    const { company, managers, testers: [deleted] } = aCompany();
    expect((await as(actor.id).del(`/v1/admin/users/${deleted.id}`)).status).toBe(200);
    expect(row(deleted.id)).toBeUndefined();
    expect(sentTo()).toEqual(sorted(managers.map(manager => manager.email)));
    for (const notice of notices()) {
      expect(notice).toMatchObject({
        subject: `OSCAR — an administrator deleted an account of ${company.name}`,
        heading: `An administrator deleted an account of ${company.name}`,
      });
      expect(notice.lines[0]).toBe(`An OSCAR administrator deleted the account of ${deleted.email}, a tester of ${company.name}, with the runs that account had started.`);
      expect(JSON.stringify(notice)).not.toContain(actor.email);
    }
  });

  test('one of two Test Managers deleted: the one who stays is told', async () => {
    const { company, managers: [deleted, stays] } = aCompany();
    expect((await as(actor.id).del(`/v1/admin/users/${deleted.id}`)).status).toBe(200);
    expect(sentTo()).toEqual([stays.email]);
    expect(notices()[0].lines[0]).toContain(`deleted the account of ${deleted.email}, a Test Manager of ${company.name}`);
  });

  test('where the whole company is told, that e-mail stands: one each', async () => {
    const company = addCompany('Whole');
    const manager = addUser('test_manager', company.id);
    const tester = addUser('company_user', company.id);
    const other = addUser('company_user', company.id);
    // Its only Test Manager deleted.
    expect((await as(actor.id).del(`/v1/admin/users/${manager.id}`)).status).toBe(200);
    expect(sentTo()).toEqual(sorted([manager.email, tester.email, other.email]));
    expect(new Set(notices().map(notice => notice.subject))).toEqual(new Set([`OSCAR — ${company.name} has no Test Manager`]));
    // One of its users named Test Manager: the new one is told once too.
    mailer.sendAccountNotice.mockClear();
    expect((await as(actor.id).patch(`/v1/admin/users/${tester.id}`, { role: 'test_manager' })).status).toBe(200);
    expect(sentTo()).toEqual(sorted([tester.email, other.email]));
    expect(new Set(notices().map(notice => notice.subject))).toEqual(new Set([`OSCAR — ${company.name} has a new Test Manager`]));
  });

  test('nobody to tell: a company with no active Test Manager, and the UIC', async () => {
    const company = addCompany('None');
    const pending = addUser('test_manager', company.id, { status: 'pending' });
    const tester = addUser('company_user', company.id);
    const certifier = addUser('certification_user', PLAT);
    expect((await as(actor.id).patch(`/v1/admin/users/${pending.id}`, { role: 'company_user' })).status).toBe(200);
    expect((await as(actor.id).del(`/v1/admin/users/${tester.id}`)).status).toBe(200);
    expect((await as(actor.id).del(`/v1/admin/users/${certifier.id}`)).status).toBe(200);
    expect(mailer.sendAccountNotice).not.toHaveBeenCalled();
  });

  test('a change refused tells nobody', async () => {
    const { managers: [manager], testers: [tester] } = aCompany();
    // The company has Test Managers: they name its Test Managers.
    expect((await as(actor.id).patch(`/v1/admin/users/${tester.id}`, { role: 'test_manager' })).status).toBe(409);
    expect((await as(actor.id).patch(`/v1/admin/users/${manager.id}`, { role: 'administrator' })).status).toBe(409);
    expect((await as(actor.id).patch(`/v1/admin/users/${manager.id}`, { role: 'test_manager' })).status).toBe(200);
    expect(mailer.sendAccountNotice).not.toHaveBeenCalled();
  });

  test('a notice that cannot be sent undoes nothing', async () => {
    const { managers: [changed], testers: [deleted] } = aCompany();
    mailer.sendAccountNotice.mockImplementation(async () => { throw new Error('no mail today'); });
    try {
      expect((await as(actor.id).patch(`/v1/admin/users/${changed.id}`, { role: 'company_user' })).status).toBe(200);
      expect((await as(actor.id).del(`/v1/admin/users/${deleted.id}`)).status).toBe(200);
      expect(mailer.sendAccountNotice).toHaveBeenCalledTimes(2);
    } finally {
      mailer.sendAccountNotice.mockImplementation(async () => ({}));
    }
    expect(row(changed.id).role).toBe('company_user');
    expect(row(deleted.id)).toBeUndefined();
  });
});

describe('the audit line of a role a Test Manager changes', () => {
  test('names the account and both roles, under the company; the same role sent again is no change of role', async () => {
    const company = addCompany('Audited');
    const manager = addUser('test_manager', company.id);
    const tester = addUser('company_user', company.id);
    expect((await as(manager.id).patch(`/v1/company/users/${tester.id}`, { role: 'test_manager' })).status).toBe(200);
    expect(lastLine(manager.id)).toEqual({ event_type: `company_user_role_changed:${tester.email}:company_user:test_manager`, company_id: company.id });
    expect((await as(manager.id).patch(`/v1/company/users/${tester.id}`, { role: 'company_user' })).status).toBe(200);
    expect(lastLine(manager.id)).toEqual({ event_type: `company_user_role_changed:${tester.email}:test_manager:company_user`, company_id: company.id });
    expect((await as(manager.id).patch(`/v1/company/users/${tester.id}`, { role: 'company_user' })).status).toBe(200);
    expect(lastLine(manager.id)).toEqual({ event_type: `company_user_updated:${tester.id}`, company_id: company.id });
    // A Test Manager's change is the company's own: no e-mail of this kind.
    expect(mailer.sendAccountNotice).not.toHaveBeenCalled();
  });
});
