// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * admin-action-notices.test.js — the administrators are told by e-mail of
 * the sensitive administration actions (#1657):
 *  - the session secret replaced, a setting of Server Config changed, a
 *    company deleted, a second factor reset, the account of an administrator
 *    or a certifier approved, the simulator's administration settings or one
 *    of its accounts changed: every other administrator in use, and the one
 *    who acts at its own address;
 *  - an invited administrator or certifier that chooses its password: every
 *    administrator but that account;
 *  - the list of alert recipients changed: the addresses it held and those
 *    it holds, each told of its own address only;
 *  - each notice says who, when and from which address (the one the proxy
 *    hands over, never one the caller claims), and holds no secret and no
 *    setting's value;
 *  - an e-mail that cannot be sent blocks no action.
 * The mailer is a stand-in here (what is sent, and to whom), and so are the
 * calls to the simulator.
 */

process.env.JWT_SECRET = 'test-jwt-secret-for-admin-action-notices';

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
const { run, get, all, getConfig } = require('../../src/db/db');
const { ensurePlatformCompany } = require('../../src/api/helpers/shared');
const { deleteUserAccount } = require('../../src/utils/userDeletion');
const { keptToken } = require('../../src/utils/linkTokens');
const mailer = require('../../src/utils/mailer');
const S = require('../../src/services/simulatorAdmin');
const Notices = require('../../src/api/helpers/adminNotices');

// One proxy in front, as in production: the address is the one it hands
// over, the last of X-Forwarded-For, never one the caller wrote before it.
const CLAIMED = '198.51.100.99';
const HANDED_OVER = '203.0.113.45';
const app = express();
app.set('trust proxy', 1);
app.use(express.json());
app.use('/v1/auth', require('../../src/api/routes/auth'));
app.use('/v1/admin/simulator', require('../../src/api/routes/admin-simulator'));
app.use('/v1/admin', require('../../src/api/routes/admin'));

const PLAT = ensurePlatformCompany().id;
const tag = () => uuidv4().slice(0, 8);
const mail = (s) => `${s}-${tag()}@actions.test`;
const sorted = (list) => [...list].sort((a, b) => a.localeCompare(b));

function addUser(role, companyId, { status = 'active', invited = false } = {}) {
  const user = { id: uuidv4(), email: mail(role.replace('_', '-')), role, companyId };
  run(`INSERT INTO users (id, company_id, email, password_hash, role, status, invited_until) VALUES (?, ?, ?, 'x', ?, ?, ?)`,
    [user.id, companyId, user.email, role, status, invited ? new Date(Date.now() + 72 * 3600 * 1000).toISOString() : null]);
  return user;
}
function addCompany(name) {
  const company = { id: uuidv4(), name: `${name} ${tag()}` };
  run('INSERT INTO companies (id, name, slug) VALUES (?, ?, ?)', [company.id, company.name, `actions-${tag()}`]);
  return company;
}
// Signed at the call: the session secret is replaced by one of the tests.
function bearer(id) {
  const u = get('SELECT email, role, company_id FROM users WHERE id = ?', [id]);
  return `Bearer ${jwt.sign({ sub: id, email: u.email, companyId: u.company_id, role: u.role }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' })}`;
}
const from = (call) => call.set('X-Forwarded-For', `${CLAIMED}, ${HANDED_OVER}`);
const as = (id) => ({
  post: (url, body = {}) => from(request(app).post(url)).set('Authorization', bearer(id)).send(body),
  put: (url, body = {}) => from(request(app).put(url)).set('Authorization', bearer(id)).send(body),
  patch: (url, body) => from(request(app).patch(url)).set('Authorization', bearer(id)).send(body),
  del: (url) => from(request(app).delete(url)).set('Authorization', bearer(id)),
});
const notices = () => mailer.sendAccountNotice.mock.calls.map(([notice]) => notice);
const sentTo = () => sorted(notices().map(notice => notice.to));
const noticesTo = (address) => notices().filter(notice => notice.to === address);
const lastLine = (userId) => all('SELECT event_type, ip FROM auth_events WHERE user_id = ? ORDER BY id', [userId]).at(-1);

const ACTING = { subject: 'OSCAR — a change made from your administrator account', heading: 'A change was made from your administrator account' };
const WHEN_AND_FROM = /^When: \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC\. From the address 203\.0\.113\.45\.$/;
const heading = (subject) => `${subject[0].toUpperCase()}${subject.slice(1)}`;

// The administrators of this server: the one who acts, two others, one whose
// account is not active and one invited who has not chosen a password yet.
// A certifier is no administrator.
let actor;
let first;
let second;
let made = [];
beforeAll(() => {
  actor = addUser('administrator', PLAT);
  first = addUser('administrator', PLAT);
  second = addUser('administrator', PLAT);
  addUser('administrator', PLAT, { status: 'pending' });
  addUser('administrator', PLAT, { invited: true });
  addUser('certification_user', PLAT);
});
beforeEach(() => { mailer.sendAccountNotice.mockClear(); });
afterEach(() => {
  jest.restoreAllMocks();
  for (const id of made) deleteUserAccount(id);
  made = [];
});
const keep = (user) => { made.push(user.id); return user; };

/**
 * One action told: the two other administrators in use read who did what,
 * the one who acts reads it at its own address, each with when and from
 * where; `also` are the other addresses told by the same action.
 */
function expectActionTold({ subject, done, page, also = [] }) {
  expect(sentTo()).toEqual(sorted([actor.email, first.email, second.email, ...also]));
  for (const other of [first, second]) {
    const told = noticesTo(other.email);
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({ subject: `OSCAR — ${subject}`, heading: heading(subject) });
    expect(told[0].lines[0]).toBe(`From the account of ${actor.email}: ${done}.`);
    expect(told[0].lines[1]).toBe(Notices.TOLD_OF_ACTIONS);
    expect(told[0].lines[2]).toMatch(WHEN_AND_FROM);
    expect(told[0].lines).toHaveLength(3);
    expect(told[0].url.endsWith(page)).toBe(true);
  }
  const own = noticesTo(actor.email);
  expect(own).toHaveLength(1);
  expect(own[0]).toMatchObject(ACTING);
  expect(own[0].lines[0]).toBe(`From your account, ${actor.email}: ${done}.`);
  expect(own[0].lines[1]).toMatch(WHEN_AND_FROM);
  expect(own[0].lines[2]).toBe(Notices.NOT_YOU);
  expect(own[0].lines).toHaveLength(3);
  expect(own[0].url.endsWith(page)).toBe(true);
  // The address a caller claims is in no notice, and the audit line of the
  // action keeps the same address as the e-mails.
  expect(JSON.stringify(notices())).not.toContain(CLAIMED);
  expect(lastLine(actor.id).ip).toBe(HANDED_OVER);
}

const ACTIVITY = '/admin.html?tab=activity';
const SIMULATOR = '/admin-simulator.html';
const SIM_SETTINGS = "the settings of the OSDM simulator's administration were changed";
const SIM_ACCOUNT = 'an account of the OSDM simulator was changed';
const SIM_URL = 'https://simulator.actions.test/admin/api/';
const SIM_KEY = 'k3y-of-the-simulator-administration-0123456789';
const SIM_SECRET = 'ab'.repeat(32);
const SIM_SUBSCRIPTION = 'cd'.repeat(32);

// The simulator is not called: what its administration would answer.
function simulatorAnswers() {
  jest.spyOn(S, 'saveConfig').mockImplementation(async () => ({ configured: true }));
  jest.spyOn(S, 'removeConfig').mockImplementation(() => {});
  jest.spyOn(S, 'configView').mockImplementation(() => ({ configured: false }));
  jest.spyOn(S, 'call').mockImplementation(async ({ method, path }) => {
    if (path.endsWith('/subscription-key') && method === 'POST') {
      return { body: { provider: 'gamma', clientId: 'actions.tst01', subscriptionKey: SIM_SUBSCRIPTION, alone: false } };
    }
    if (method === 'POST') return { body: { provider: 'gamma', clientId: 'actions.tst01', clientSecret: SIM_SECRET } };
    return { body: {} };
  });
}

describe('every administrator is told of a sensitive administration action', () => {
  test('the session secret replaced', async () => {
    const before = process.env.JWT_SECRET;
    expect((await as(actor.id).post('/v1/admin/rotate-jwt-secret')).status).toBe(200);
    expect(process.env.JWT_SECRET).not.toBe(before);
    expectActionTold({
      subject: 'the session secret was replaced',
      done: 'the session secret was replaced, which ended every session of every account',
      page: ACTIVITY,
    });
    // Neither secret is in what is sent.
    expect(JSON.stringify(notices())).not.toContain(before);
    expect(JSON.stringify(notices())).not.toContain(process.env.JWT_SECRET);
  });

  test('a setting of Server Config changed: its name, never its value; a save that changes nothing tells nobody', async () => {
    run(`DELETE FROM server_config WHERE key IN ('MAX_CONCURRENT_RUNS', 'ALERT_REPEAT_WARNING')`);
    const save = { MAX_CONCURRENT_RUNS: 17, ALERT_REPEAT_WARNING: '7h13m' };
    expect((await as(actor.id).patch('/v1/admin/config', save)).status).toBe(200);
    expectActionTold({
      subject: 'Server Config was changed',
      done: 'these settings of Server Config were changed: MAX_CONCURRENT_RUNS, ALERT_REPEAT_WARNING',
      page: ACTIVITY,
    });
    // The lines are compared whole above: a name each, no value.
    expect(JSON.stringify(notices())).not.toContain('7h13m');

    // The page sends every field at each save: the same values again change nothing.
    mailer.sendAccountNotice.mockClear();
    expect((await as(actor.id).patch('/v1/admin/config', save)).status).toBe(200);
    expect(mailer.sendAccountNotice).not.toHaveBeenCalled();

    // One of the two changed: it alone is named. An emptied number field
    // goes back to its default, which is a change too.
    expect((await as(actor.id).patch('/v1/admin/config', { MAX_CONCURRENT_RUNS: '', ALERT_REPEAT_WARNING: '7h13m' })).status).toBe(200);
    expect(noticesTo(first.email)[0].lines[0]).toBe(`From the account of ${actor.email}: these settings of Server Config were changed: MAX_CONCURRENT_RUNS.`);
  });

  test('a first save that stores the values the server already uses tells nobody', async () => {
    // A page sends every field: on a new installation nothing is stored yet.
    run(`DELETE FROM server_config WHERE key IN ('MAX_WAITING_RUNS_PER_ACCOUNT', 'ALERT_REPEAT_CRITICAL')`);
    const used = Number(getConfig('MAX_WAITING_RUNS_PER_ACCOUNT', 5000));
    const save = { MAX_WAITING_RUNS_PER_ACCOUNT: used, ALERT_REPEAT_CRITICAL: getConfig('ALERT_REPEAT_CRITICAL', '') };
    expect((await as(actor.id).patch('/v1/admin/config', save)).status).toBe(200);
    expect(get(`SELECT value FROM server_config WHERE key = 'MAX_WAITING_RUNS_PER_ACCOUNT'`).value).toBe(String(used));
    expect(mailer.sendAccountNotice).not.toHaveBeenCalled();
    run(`DELETE FROM server_config WHERE key IN ('MAX_WAITING_RUNS_PER_ACCOUNT', 'ALERT_REPEAT_CRITICAL')`);
  });

  test('a save that is refused tells nobody', async () => {
    expect((await as(actor.id).patch('/v1/admin/config', { NOT_A_SETTING: 'x' })).status).toBe(400);
    expect(mailer.sendAccountNotice).not.toHaveBeenCalled();
  });

  test('a company deleted', async () => {
    const company = addCompany('Deleted');
    expect((await as(actor.id).del(`/v1/admin/companies/${company.id}`)).status).toBe(200);
    expectActionTold({
      subject: 'a company was deleted',
      done: `the company ${company.name} was deleted, with everything it held`,
      page: '/admin.html?tab=companies',
    });
  });

  test('the account of a certifier approved: the others and the one who acts', async () => {
    const account = keep(addUser('certification_user', PLAT, { status: 'pending' }));
    expect((await as(actor.id).post(`/v1/admin/users/${account.id}/approve`)).status).toBe(200);
    expectActionTold({
      subject: 'the account of a certifier was approved',
      done: `the account of ${account.email}, a certifier, was approved`,
      page: '/admin.html?tab=users',
    });
  });

  test('the account of an administrator approved: that account is not among the others', async () => {
    const account = keep(addUser('administrator', PLAT, { status: 'pending' }));
    expect((await as(actor.id).post(`/v1/admin/users/${account.id}/approve`)).status).toBe(200);
    expectActionTold({
      subject: 'the account of an administrator was approved',
      done: `the account of ${account.email}, an administrator, was approved`,
      page: '/admin.html?tab=users',
    });
  });

  describe('the OSDM simulator', () => {
    beforeEach(simulatorAnswers);
    // What the simulator's administration holds or answers is in no notice.
    afterEach(() => {
      const sent = JSON.stringify(notices());
      for (const secret of [SIM_URL, 'simulator.actions.test', SIM_KEY, SIM_SECRET, SIM_SUBSCRIPTION]) expect(sent).not.toContain(secret);
    });

    test('its address saved with a new key', async () => {
      expect((await as(actor.id).put('/v1/admin/simulator/config', { url: SIM_URL, key: SIM_KEY })).status).toBe(200);
      expectActionTold({ subject: SIM_SETTINGS, done: "the address of the OSDM simulator's administration was saved, with a new key", page: SIMULATOR });
    });

    test('its address saved, the key kept', async () => {
      expect((await as(actor.id).put('/v1/admin/simulator/config', { url: SIM_URL })).status).toBe(200);
      expectActionTold({ subject: SIM_SETTINGS, done: "the address of the OSDM simulator's administration was saved, its key kept", page: SIMULATOR });
    });

    test('its address and key removed', async () => {
      expect((await as(actor.id).del('/v1/admin/simulator/config')).status).toBe(200);
      expectActionTold({ subject: SIM_SETTINGS, done: "the address and the key of the OSDM simulator's administration were removed", page: SIMULATOR });
    });

    test('an account added', async () => {
      expect((await as(actor.id).post('/v1/admin/simulator/accounts/gamma', { clientId: 'actions.tst01' })).status).toBe(201);
      expectActionTold({ subject: SIM_ACCOUNT, done: 'the simulator account gamma/actions.tst01 was added', page: SIMULATOR });
    });

    test('an account deleted', async () => {
      expect((await as(actor.id).del('/v1/admin/simulator/accounts/gamma/actions.tst01')).status).toBe(200);
      expectActionTold({ subject: SIM_ACCOUNT, done: 'the simulator account gamma/actions.tst01 was deleted', page: SIMULATOR });
    });

    test("an account's secret replaced", async () => {
      expect((await as(actor.id).post('/v1/admin/simulator/accounts/gamma/actions.tst01/reset-secret')).status).toBe(200);
      expectActionTold({ subject: SIM_ACCOUNT, done: 'the secret of the simulator account gamma/actions.tst01 was replaced', page: SIMULATOR });
    });

    test('a subscription key given to an account, then removed', async () => {
      expect((await as(actor.id).post('/v1/admin/simulator/accounts/gamma/actions.tst01/subscription-key', { alone: false })).status).toBe(200);
      expectActionTold({ subject: SIM_ACCOUNT, done: 'the simulator account gamma/actions.tst01 was given a subscription key', page: SIMULATOR });
      mailer.sendAccountNotice.mockClear();
      expect((await as(actor.id).del('/v1/admin/simulator/accounts/gamma/actions.tst01/subscription-key')).status).toBe(200);
      expectActionTold({ subject: SIM_ACCOUNT, done: 'the subscription key of the simulator account gamma/actions.tst01 was removed', page: SIMULATOR });
    });

    test('a change the simulator refuses tells nobody', async () => {
      S.call.mockImplementation(async () => { throw new S.SimulatorError(502, 'The simulator did not answer.'); });
      expect((await as(actor.id).post('/v1/admin/simulator/accounts/gamma/actions.tst01/reset-secret')).status).toBe(502);
      expect((await as(actor.id).post('/v1/admin/simulator/accounts/Not-A-Provider', {})).status).toBe(400);
      expect(mailer.sendAccountNotice).not.toHaveBeenCalled();
    });
  });
});

describe('the list of alert recipients changed', () => {
  const OLD = 'old-ops@recipients.test';
  const KEPT = 'kept-ops@recipients.test';
  const NEW = 'new-ops@recipients.test';
  const store = (value) => run(
    `INSERT INTO server_config (key, value, updated_at, updated_by) VALUES ('ALERT_RECIPIENTS', ?, datetime('now'), 'test')
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [value]);
  afterAll(() => run(`DELETE FROM server_config WHERE key = 'ALERT_RECIPIENTS'`));

  test('the addresses it held and those it holds are told, each of its own address only', async () => {
    store(`${OLD}, ${KEPT}`);
    expect((await as(actor.id).patch('/v1/admin/config', { ALERT_RECIPIENTS: `${KEPT}, ${NEW}` })).status).toBe(200);
    // The administrators read the setting's name, never an address of the list.
    expectActionTold({
      subject: 'Server Config was changed',
      done: 'these settings of Server Config were changed: ALERT_RECIPIENTS',
      page: ACTIVITY,
      also: [OLD, KEPT, NEW],
    });
    const became = { [OLD]: 'Your address was taken off the list.', [KEPT]: 'Your address stays on the list.', [NEW]: 'Your address was added to the list.' };
    for (const address of [OLD, KEPT, NEW]) {
      const told = noticesTo(address);
      expect(told).toHaveLength(1);
      expect(told[0]).toMatchObject({ subject: 'OSCAR — the list of alert recipients was changed', heading: 'The list of alert recipients was changed' });
      expect(told[0].lines[1]).toBe(became[address]);
      expect(told[0].lines[2]).toMatch(/^When: \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC\.$/);
      expect(told[0].lines).toHaveLength(4);
      // Its own address only, and neither the administrator nor where the request came from.
      const text = JSON.stringify({ ...told[0], to: '' });
      for (const other of [OLD, KEPT, NEW, actor.email, HANDED_OVER, CLAIMED]) expect(text).not.toContain(other);
    }
  });

  test('the same addresses in another order or case: the setting changed, the list did not', async () => {
    store(`${OLD}, ${KEPT}`);
    expect((await as(actor.id).patch('/v1/admin/config', { ALERT_RECIPIENTS: `${KEPT.toUpperCase()}; ${OLD}` })).status).toBe(200);
    expect(sentTo()).toEqual(sorted([actor.email, first.email, second.email]));
  });

  test('a list emptied: those it held are told', async () => {
    store(`${OLD}, ${KEPT}`);
    expect((await as(actor.id).patch('/v1/admin/config', { ALERT_RECIPIENTS: '' })).status).toBe(200);
    expect(sentTo()).toEqual(sorted([actor.email, first.email, second.email, OLD, KEPT]));
    expect(noticesTo(OLD)[0].lines[1]).toBe('Your address was taken off the list.');
  });
});

describe('an invited account that chooses its password', () => {
  const PASSWORD = 'Chosen-password-2026';
  function invited(role, companyId) {
    const account = keep(addUser(role, companyId, { invited: true }));
    const token = uuidv4();
    run('INSERT INTO password_reset_tokens (id, user_id, token, expires_at, requested_ip, welcome) VALUES (?, ?, ?, ?, NULL, 1)',
      [uuidv4(), account.id, keptToken(token), new Date(Date.now() + 3600 * 1000).toISOString()]);
    return { account, token };
  }
  const choose = (token) => from(request(app).post('/v1/auth/password-reset/confirm')).send({ token, password: PASSWORD });

  test.each([
    ['an administrator', 'administrator'],
    ['a certifier', 'certification_user'],
  ])('%s: every administrator in use but that account, with the address the link was used from', async (words, role) => {
    const { account, token } = invited(role, PLAT);
    expect((await choose(token)).status).toBe(200);
    expect(get('SELECT invited_until FROM users WHERE id = ?', [account.id]).invited_until).toBeNull();
    // Nobody acts here: the three administrators in use, not the account.
    expect(sentTo()).toEqual(sorted([actor.email, first.email, second.email]));
    for (const told of notices()) {
      expect(told).toMatchObject({ subject: `OSCAR — the account of ${words} is now in use`, heading: `The account of ${words} is now in use` });
      expect(told.lines[0]).toBe(`${account.email}, invited as ${words}, chose a password: the account is in use from now on.`);
      expect(told.lines[2]).toMatch(WHEN_AND_FROM);
      expect(told.lines).toHaveLength(3);
      expect(told.url).toMatch(/\/admin\.html\?tab=users$/);
    }
    const sent = JSON.stringify(notices());
    expect(sent).not.toContain(PASSWORD);
    expect(sent).not.toContain(token);
    expect(sent).not.toContain(CLAIMED);
  });

  test('a tester or a Test Manager invited tells no administrator', async () => {
    const company = addCompany('Invited');
    for (const role of ['company_user', 'test_manager']) {
      const { token } = invited(role, company.id);
      expect((await choose(token)).status).toBe(200);
    }
    expect(mailer.sendAccountNotice).not.toHaveBeenCalled();
  });

  test('an administrator already in use that resets its password tells nobody', async () => {
    const account = keep(addUser('administrator', PLAT));
    const token = uuidv4();
    run('INSERT INTO password_reset_tokens (id, user_id, token, expires_at, requested_ip) VALUES (?, ?, ?, ?, NULL)',
      [uuidv4(), account.id, keptToken(token), new Date(Date.now() + 3600 * 1000).toISOString()]);
    expect((await choose(token)).status).toBe(200);
    expect(mailer.sendAccountNotice).not.toHaveBeenCalled();
  });

  test('a link that is not valid tells nobody', async () => {
    expect((await choose(uuidv4())).status).toBe(404);
    expect(mailer.sendAccountNotice).not.toHaveBeenCalled();
  });
});

describe('an e-mail that cannot be sent blocks no action', () => {
  test('the mailer rejects every e-mail: each action is made', async () => {
    simulatorAnswers();
    mailer.sendAccountNotice.mockImplementation(async () => { throw new Error('no mail today'); });
    try {
      const company = addCompany('Unsent');
      const pending = keep(addUser('certification_user', PLAT, { status: 'pending' }));
      const tester = addUser('company_user', addCompany('Factor').id);
      run(`UPDATE users SET mfa_enabled_at = datetime('now'), mfa_secret_enc = 'kept' WHERE id = ?`, [tester.id]);
      run(`DELETE FROM server_config WHERE key IN ('MAX_CONCURRENT_RUNS', 'ALERT_RECIPIENTS')`);

      expect((await as(actor.id).patch('/v1/admin/config', { MAX_CONCURRENT_RUNS: 9, ALERT_RECIPIENTS: 'ops@recipients.test' })).status).toBe(200);
      expect(get(`SELECT value FROM server_config WHERE key = 'MAX_CONCURRENT_RUNS'`).value).toBe('9');
      expect((await as(actor.id).del(`/v1/admin/companies/${company.id}`)).status).toBe(200);
      expect(get('SELECT id FROM companies WHERE id = ?', [company.id])).toBeUndefined();
      expect((await as(actor.id).post(`/v1/admin/users/${pending.id}/approve`)).status).toBe(200);
      expect(get('SELECT status FROM users WHERE id = ?', [pending.id]).status).toBe('active');
      expect((await as(actor.id).post(`/v1/admin/users/${tester.id}/mfa/reset`)).status).toBe(200);
      expect(get('SELECT mfa_enabled_at FROM users WHERE id = ?', [tester.id]).mfa_enabled_at).toBeNull();
      expect((await as(actor.id).post('/v1/admin/simulator/accounts/gamma/actions.tst01/reset-secret')).status).toBe(200);
      expect((await as(actor.id).put('/v1/admin/simulator/config', { url: SIM_URL, key: SIM_KEY })).status).toBe(200);
      const secret = process.env.JWT_SECRET;
      expect((await as(actor.id).post('/v1/admin/rotate-jwt-secret')).status).toBe(200);
      expect(process.env.JWT_SECRET).not.toBe(secret);
      // Every one of them asked for its e-mails.
      expect(mailer.sendAccountNotice.mock.calls.length).toBeGreaterThanOrEqual(7 * 3);
    } finally {
      mailer.sendAccountNotice.mockImplementation(async () => ({}));
      run(`DELETE FROM server_config WHERE key IN ('MAX_CONCURRENT_RUNS', 'ALERT_RECIPIENTS')`);
    }
  });
});

describe('the words of a notice', () => {
  // A request as a route hands it over, for a call made without a route.
  const asked = () => ({ user: { id: actor.id, email: actor.email }, headers: {}, ip: HANDED_OVER, protocol: 'https', get: () => 'oscar.actions.test' });

  test('a mailer that throws at the call is no error of the action either', () => {
    mailer.sendAccountNotice.mockImplementation(() => { throw new Error('no mailer today'); });
    try {
      expect(() => Notices.tellOfAction(asked(), { subject: 'a thing was done', done: 'a thing was done' })).not.toThrow();
      expect(mailer.sendAccountNotice).toHaveBeenCalledTimes(3);
    } finally {
      mailer.sendAccountNotice.mockImplementation(async () => ({}));
    }
  });

  test('a request with no address says so', () => {
    const at = new Date('2026-12-22T15:04:59Z');
    expect(Notices.whenAndFrom({ headers: {} }, at)).toBe('When: 2026-12-22 15:04 UTC. The address it came from is not known.');
    expect(Notices.whenAndFrom({ headers: {}, ip: '203.0.113.45' }, at)).toBe('When: 2026-12-22 15:04 UTC. From the address 203.0.113.45.');
  });

  test('the others are the administrators whose account is in use', () => {
    const others = all(`SELECT id FROM users WHERE role = 'administrator' AND id != ?`, [actor.id]);
    const told = Notices.tellAdministrators(asked(), null, { subject: 's', heading: 'h', lines: ['l'] });
    // The two others in use; the pending and the invited accounts are not counted.
    expect(told).toBe(2);
    expect(others.length).toBeGreaterThan(2);
    expect(sentTo()).toEqual(sorted([first.email, second.email]));
  });
});
