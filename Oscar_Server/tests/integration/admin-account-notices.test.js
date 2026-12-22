// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * admin-account-notices.test.js — who is told by e-mail of what an
 * administrator changes among accounts (#1612, #1614):
 *  - the other administrators, when an administrator or a certifier is
 *    invited, deleted, or made the other; the administrator who acts is told
 *    at its own address too; a second factor reset on any account is told
 *    the same way (#1657), and each of these notices says when the request
 *    came and from which address;
 *  - a company's Test Managers, when an administrator changes the role of an
 *    account of their company or deletes one, where the whole company is not
 *    told already (admin-account-rules.test.js); where the company has
 *    nobody to tell, the address deleted and the other administrators;
 *  - an account counts, as a Test Manager or as someone to tell, once its
 *    owner has chosen a password;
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
const AccessRequests = require('../../src/utils/accessRequests');

const app = express();
app.use(express.json());
app.use('/v1/admin', require('../../src/api/routes/admin'));
app.use('/v1/company/users', require('../../src/api/routes/company-users'));

const PLAT = ensurePlatformCompany().id;
const tag = () => uuidv4().slice(0, 8);
const mail = (s) => `${s}-${tag()}@notices.test`;
const sorted = (list) => [...list].sort((a, b) => a.localeCompare(b));

// `invited`: an account made by invitation whose owner has not chosen a
// password yet (users.invited_until, the time its link runs out).
function addUser(role, companyId, { status = 'active', invited = false } = {}) {
  const user = { id: uuidv4(), email: mail(role.replace('_', '-')), role, companyId };
  run(`INSERT INTO users (id, company_id, email, password_hash, role, status, invited_until) VALUES (?, ?, ?, 'x', ?, ?, ?)`,
    [user.id, companyId, user.email, role, status, invited ? new Date(Date.now() + 72 * 3600 * 1000).toISOString() : null]);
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
const ACTING = { subject: 'OSCAR — a change made from your administrator account', heading: 'A change was made from your administrator account' };
// #1657: a notice to administrators says when the request came and from
// which address (here the test's own, the loopback).
const WHEN_AND_FROM = /^When: \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC\. From the address (::ffff:)?127\.0\.0\.1\.$/;

// The administrators of this server: the one who acts, two others, one whose
// account is not active and one invited who has not chosen a password yet.
// A certifier is no administrator.
let actor;
let first;
let second;
let notInUse = [];
let made = [];
beforeAll(() => {
  actor = addUser('administrator', PLAT);
  first = addUser('administrator', PLAT);
  second = addUser('administrator', PLAT);
  notInUse = [addUser('administrator', PLAT, { status: 'pending' }), addUser('administrator', PLAT, { invited: true })];
  addUser('certification_user', PLAT);
});
// The one notice the administrator who acts receives: what was done from its
// account, and what to do if it was not its owner.
function expectActingTold(done) {
  const own = noticesTo(actor.email);
  expect(own).toHaveLength(1);
  expect(own[0]).toMatchObject(ACTING);
  expect(own[0].lines[0]).toBe(`From your account, ${actor.email}: ${done}.`);
  expect(own[0].lines[1]).toMatch(WHEN_AND_FROM);
  expect(own[0].lines[2]).toMatch(/^If it was not you, reset your password/);
  expect(own[0].lines).toHaveLength(3);
  expect(own[0].url).toMatch(/\/admin\.html\?tab=users$/);
}
beforeEach(() => { mailer.sendAccountNotice.mockClear(); mailer.sendAccessNotice.mockClear(); });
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
    // The others and, by a notice of its own, the one who invites. Not the
    // one invited, not an account that is not active or whose owner has not
    // chosen a password yet, not a certifier.
    expect(sentTo()).toEqual(sorted([actor.email, first.email, second.email]));
    for (const other of [first, second]) {
      const [notice] = noticesTo(other.email);
      expect(notice).toMatchObject({ subject: `OSCAR — ${words} was invited`, heading: `${heading} was invited` });
      expect(notice.lines[0]).toBe(`${actor.email} invited ${email} as ${words}.`);
      expect(notice.lines).toHaveLength(3);
      expect(notice.lines[2]).toMatch(WHEN_AND_FROM);
      expect(notice.url).toMatch(/\/admin\.html\?tab=users$/);
    }
    expectActingTold(`${email} was invited as ${words}`);
    expect(lastLine(actor.id).event_type).toBe(`user_invited:${email}:${role}`);
  });

  test('a certifier made an administrator, and back: the others are told, the owner by its own notice only', async () => {
    const account = keep(addUser('certification_user', PLAT));
    expect((await as(actor.id).patch(`/v1/admin/users/${account.id}`, { role: 'administrator' })).status).toBe(200);
    expect(sentTo()).toEqual(sorted([account.email, actor.email, first.email, second.email]));
    expectActingTold(`the account of ${account.email} was changed from a certifier to an administrator`);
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
    expect(sentTo()).toEqual(sorted([account.email, actor.email, first.email, second.email]));
    expectActingTold(`the account of ${account.email} was changed from an administrator to a certifier`);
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

describe("an administrator's or a certifier's account deleted, or its second factor reset", () => {
  test.each([
    ['a certifier', 'certification_user', 'The account of a certifier was deleted'],
    ['an administrator', 'administrator', 'The account of an administrator was deleted'],
  ])('%s deleted: its address, every other administrator with who did it, and the one who acts', async (words, role, heading) => {
    const account = addUser(role, PLAT);
    expect((await as(actor.id).del(`/v1/admin/users/${account.id}`)).status).toBe(200);
    expect(row(account.id)).toBeUndefined();
    expect(sentTo()).toEqual(sorted([account.email, actor.email, first.email, second.email]));
    const [own] = noticesTo(account.email);
    expect(own).toMatchObject({ subject: 'OSCAR — your account was deleted', heading: 'Your account was deleted' });
    expect(own.lines[0]).toBe(`An OSCAR administrator deleted your account, ${account.email}: you were ${words} of OSCAR.`);
    expect(own.url).toMatch(/\/index\.html$/);
    // The account deleted is not told which administrator.
    expect(JSON.stringify(own)).not.toContain(actor.email);
    for (const other of [first, second]) {
      const [notice] = noticesTo(other.email);
      expect(notice).toMatchObject({ subject: `OSCAR — the account of ${words} was deleted`, heading });
      expect(notice.lines[0]).toBe(`${actor.email} deleted the account of ${account.email}, ${words}.`);
      expect(notice.lines).toHaveLength(3);
      expect(notice.lines[2]).toMatch(WHEN_AND_FROM);
      expect(notice.url).toMatch(/\/admin\.html\?tab=users$/);
    }
    expectActingTold(`the account of ${account.email}, ${words}, was deleted`);
    expect(lastLine(actor.id).event_type).toBe(`user_deleted:${account.email}:${role}`);
  });

  test.each([
    ['a certifier', 'certification_user'],
    ['an administrator', 'administrator'],
  ])('the second factor of %s reset: its owner as before, every other administrator, and the one who acts', async (words, role) => {
    const account = keep(addUser(role, PLAT));
    run(`UPDATE users SET mfa_enabled_at = datetime('now'), mfa_secret_enc = 'kept' WHERE id = ?`, [account.id]);
    expect((await as(actor.id).post(`/v1/admin/users/${account.id}/mfa/reset`)).status).toBe(200);
    expect(row(account.id).mfa_enabled_at).toBeNull();
    // The account has its own notice only, an administrator's too.
    expect(sentTo()).toEqual(sorted([account.email, actor.email, first.email, second.email]));
    expect(noticesTo(account.email).map(notice => notice.subject)).toEqual(['OSCAR — your two-factor authentication was reset']);
    const done = `the second factor of ${account.email}, ${words}, was reset`;
    for (const other of [first, second]) {
      const [notice] = noticesTo(other.email);
      expect(notice).toMatchObject({ subject: 'OSCAR — a second factor was reset', heading: 'A second factor was reset' });
      expect(notice.lines[0]).toBe(`From the account of ${actor.email}: ${done}.`);
      expect(notice.lines[2]).toMatch(WHEN_AND_FROM);
      expect(notice.lines).toHaveLength(3);
    }
    expectActingTold(done);
  });

  test('the second factor of an account of a company reset: its owner, and every administrator (#1657)', async () => {
    const company = addCompany('Factor');
    const tester = addUser('company_user', company.id);
    run(`UPDATE users SET mfa_enabled_at = datetime('now'), mfa_secret_enc = 'kept' WHERE id = ?`, [tester.id]);
    expect((await as(actor.id).post(`/v1/admin/users/${tester.id}/mfa/reset`)).status).toBe(200);
    expect(sentTo()).toEqual(sorted([tester.email, actor.email, first.email, second.email]));
    expect(noticesTo(first.email)[0].lines[0]).toBe(`From the account of ${actor.email}: the second factor of ${tester.email} was reset.`);
    expectActingTold(`the second factor of ${tester.email} was reset`);
  });

  test('a refusal tells nobody: its own account, an account that is not there, no factor to reset', async () => {
    const account = keep(addUser('certification_user', PLAT));
    expect((await as(actor.id).del(`/v1/admin/users/${actor.id}`)).status).toBe(400);
    expect((await as(actor.id).del(`/v1/admin/users/${uuidv4()}`)).status).toBe(404);
    expect((await as(actor.id).post(`/v1/admin/users/${account.id}/mfa/reset`)).status).toBe(409);
    expect((await as(actor.id).post(`/v1/admin/users/${actor.id}/mfa/reset`)).status).toBe(409);
    expect(mailer.sendAccountNotice).not.toHaveBeenCalled();
  });

  test('a notice that cannot be sent undoes nothing', async () => {
    const account = addUser('certification_user', PLAT);
    mailer.sendAccountNotice.mockImplementation(async () => { throw new Error('no mail today'); });
    try {
      expect((await as(actor.id).del(`/v1/admin/users/${account.id}`)).status).toBe(200);
      expect(mailer.sendAccountNotice).toHaveBeenCalledTimes(4);
    } finally {
      mailer.sendAccountNotice.mockImplementation(async () => ({}));
    }
    expect(row(account.id)).toBeUndefined();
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

  test('a role changed in a company with no Test Manager in use: nobody to tell', async () => {
    const company = addCompany('None');
    const pending = addUser('test_manager', company.id, { status: 'pending' });
    addUser('company_user', company.id);
    expect((await as(actor.id).patch(`/v1/admin/users/${pending.id}`, { role: 'company_user' })).status).toBe(200);
    expect(mailer.sendAccountNotice).not.toHaveBeenCalled();
  });

  // No deletion goes untold: where the company has nobody to tell, the
  // address deleted and the other administrators are.
  test.each([
    ['its only account, a Test Manager', 'test_manager', 'a Test Manager', []],
    ['its only account, a tester', 'company_user', 'a tester', []],
    ['a tester of a company with no Test Manager', 'company_user', 'a tester', ['company_user']],
    ['a tester where the only Test Manager has not chosen a password yet', 'company_user', 'a tester', ['invited']],
    ['a tester where the only Test Manager is not active', 'company_user', 'a tester', ['pending']],
  ])('%s deleted: the address deleted and every other administrator', async (_what, role, words, others) => {
    const company = addCompany('Untold');
    for (const other of others) {
      if (other === 'invited') addUser('test_manager', company.id, { invited: true });
      else if (other === 'pending') addUser('test_manager', company.id, { status: 'pending' });
      else addUser(other, company.id);
    }
    const deleted = addUser(role, company.id);
    expect((await as(actor.id).del(`/v1/admin/users/${deleted.id}`)).status).toBe(200);
    expect(row(deleted.id)).toBeUndefined();
    // Not the administrator who acts, not the accounts left in the company.
    expect(sentTo()).toEqual(sorted([deleted.email, first.email, second.email]));
    const [own] = noticesTo(deleted.email);
    expect(own).toMatchObject({ subject: `OSCAR — your account of ${company.name} was deleted`, heading: 'Your account was deleted' });
    expect(own.lines[0]).toBe(`An OSCAR administrator deleted your account, ${deleted.email}, ${words} of ${company.name}, with the runs it had started.`);
    expect(JSON.stringify(own)).not.toContain(actor.email);
    for (const other of [first, second]) {
      const [notice] = noticesTo(other.email);
      expect(notice).toMatchObject({ subject: `OSCAR — an account of ${company.name} was deleted`, heading: `An account of ${company.name} was deleted` });
      expect(notice.lines[0]).toBe(`${actor.email} deleted the account of ${deleted.email}, ${words} of ${company.name}, which has nobody to be told of it.`);
      expect(notice.lines).toHaveLength(3);
      expect(notice.lines[2]).toMatch(WHEN_AND_FROM);
      expect(notice.url).toMatch(/\/admin\.html\?tab=users$/);
    }
  });

  test('where the company is told, the administrators are not: one or the other', async () => {
    const { managers, testers: [deleted] } = aCompany();
    expect((await as(actor.id).del(`/v1/admin/users/${deleted.id}`)).status).toBe(200);
    expect(sentTo()).toEqual(sorted(managers.map(manager => manager.email)));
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

describe('an account counts once its owner has chosen a password', () => {
  // A Test Manager who uses the account, one invited who has not chosen a
  // password yet, and a tester.
  function withInvited() {
    const company = addCompany('Invited');
    return {
      company,
      manager: addUser('test_manager', company.id),
      invited: addUser('test_manager', company.id, { invited: true }),
      tester: addUser('company_user', company.id),
    };
  }

  test('the one Test Manager who has is the company\'s only one: the role is kept', async () => {
    const { manager, invited } = withInvited();
    const res = await as(actor.id).patch(`/v1/admin/users/${manager.id}`, { role: 'company_user' });
    expect(res.status).toBe(409);
    expect(res.body.detail).toMatch(/only Test Manager/);
    expect(row(manager.id)).toMatchObject({ role: 'test_manager', sessions_valid_after: null });
    expect(mailer.sendAccountNotice).not.toHaveBeenCalled();
    // Once the other has chosen a password, the company has two.
    run('UPDATE users SET invited_until = NULL WHERE id = ?', [invited.id]);
    expect((await as(actor.id).patch(`/v1/admin/users/${manager.id}`, { role: 'company_user' })).status).toBe(200);
    expect(sentTo()).toEqual([invited.email]);
  });

  test('deleted, that Test Manager was the only one: the line says so, the company is told, not the one invited', async () => {
    const { manager, invited, tester } = withInvited();
    expect((await as(actor.id).del(`/v1/admin/users/${manager.id}`)).status).toBe(200);
    expect(lastLine(actor.id).event_type).toBe(`user_deleted:${manager.email}:test_manager:only_test_manager`);
    expect(sentTo()).toEqual(sorted([manager.email, tester.email]));
    expect(noticesTo(invited.email)).toEqual([]);
  });

  test('the one invited is not told as a Test Manager, and is not the company\'s only Test Manager', async () => {
    const { manager, invited, tester } = withInvited();
    expect((await as(actor.id).del(`/v1/admin/users/${tester.id}`)).status).toBe(200);
    expect(sentTo()).toEqual([manager.email]);
    mailer.sendAccountNotice.mockClear();
    expect((await as(actor.id).del(`/v1/admin/users/${invited.id}`)).status).toBe(200);
    expect(lastLine(actor.id).event_type).toBe(`user_deleted:${invited.email}:test_manager`);
    expect(sentTo()).toEqual([manager.email]);
  });

  test('a company whose only Test Manager is invited: the administrator names one of its users, and places nobody', async () => {
    const company = addCompany('Awaited');
    const invited = addUser('test_manager', company.id, { invited: true });
    const tester = addUser('company_user', company.id);
    // Nobody is there to confirm who joins: an invitation is refused, with the reason.
    const email = mail('placed');
    const placed = await as(actor.id).post('/v1/admin/users', { email, role: 'company_user', company_id: company.id });
    expect(placed.status).toBe(409);
    expect(placed.body.detail).toMatch(/has not chosen a password yet/);
    expect(get('SELECT COUNT(*) AS n FROM access_request WHERE email = ?', [email]).n).toBe(0);
    const second = await as(actor.id).post('/v1/admin/users', { email, role: 'test_manager', company_id: company.id });
    expect(second.status).toBe(409);
    expect(second.body.detail).toMatch(/has not chosen a password yet/);
    expect(get('SELECT id FROM users WHERE email = ?', [email])).toBeUndefined();
    expect(mailer.sendAccessNotice).not.toHaveBeenCalled();
    // One of its users is named, as in a company with no Test Manager: the
    // company is told, and the one invited is not.
    expect((await as(actor.id).patch(`/v1/admin/users/${tester.id}`, { role: 'test_manager' })).status).toBe(200);
    expect(sentTo()).toEqual([tester.email]);
    expect(noticesTo(invited.email)).toEqual([]);
  });

  test('an access request is not placed as first Test Manager where one is invited', async () => {
    const company = addCompany('Asked');
    addUser('test_manager', company.id, { invited: true });
    const requestId = uuidv4();
    const email = mail('asked');
    run(`INSERT INTO access_request (id, email, full_name, company_text, state, verified_at) VALUES (?, ?, 'A', 'x', 'verified', datetime('now'))`, [requestId, email]);
    const res = await as(actor.id).post(`/v1/admin/access-requests/${requestId}/assign`, { company_id: company.id, first_test_manager: true });
    expect(res.status).toBe(409);
    expect(res.body.detail).toMatch(/has not chosen a password yet/);
    expect(get('SELECT state, company_id FROM access_request WHERE id = ?', [requestId])).toEqual({ state: 'verified', company_id: null });
    expect(mailer.sendAccessNotice).not.toHaveBeenCalled();
  });

  test('a request waiting to be placed is told to the administrators whose account is in use', async () => {
    AccessRequests.noticeVerified({ email: mail('waits'), full_name: 'W', company_text: 'x' });
    await Promise.resolve();   // the notice is sent in the turn that follows
    expect(mailer.sendAccessNotice).toHaveBeenCalledTimes(1);
    const { to } = mailer.sendAccessNotice.mock.calls[0][0];
    expect(to).toEqual(expect.arrayContaining([actor.email, first.email, second.email]));
    for (const account of notInUse) expect(to).not.toContain(account.email);
  });

  test('a request placed in a company is told to the Test Managers who have chosen a password', async () => {
    const { company, manager } = withInvited();
    const email = mail('joins');
    const res = await as(actor.id).post('/v1/admin/users', { email, role: 'company_user', company_id: company.id });
    expect(res.status).toBe(202);
    expect(mailer.sendAccessNotice).toHaveBeenCalledTimes(1);
    expect(mailer.sendAccessNotice.mock.calls[0][0].to).toEqual([manager.email]);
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
