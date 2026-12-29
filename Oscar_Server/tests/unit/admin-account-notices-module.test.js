// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * admin-account-notices-module.test.js — who is told of an account invited,
 * deleted or given another role (api/helpers/adminAccountNotices.js).
 *
 * The notices were part of routes/admin.js until #1728. What each says and
 * to whom is tested where it was, through the administrator's routes
 * (admin-account-notices, admin-account-rules, admin-role-notice,
 * admin-action-notices). This file holds what the move added: that admin.js
 * takes the notices of the new file and keeps none, and that a send that
 * fails is still a line of the log under the name it had.
 */

const fs = require('node:fs');
const path = require('node:path');

const SRC = path.join(__dirname, '../../src/api');
const TAKEN = ['COMPANY_ROLES', 'platformInvitedNotice', 'namedTestManagerNotice', 'tellOfDeletion', 'tellOfRoleChange'];
// The thirteen functions that moved, and the two values only they read.
const MOVED = [
  'tellCompany', 'namedTestManagerNotice', 'onlyTestManagerDeletedNotice', 'roleChangeNotice',
  'platformInvitedNotice', 'platformRoleNotice', 'platformDeletedNotice', 'tellTestManagers',
  'companyRoleNotice', 'companyAccountDeletedNotice', 'untoldDeletionNotice', 'tellOfDeletion', 'tellOfRoleChange',
];

describe('the account notices are a file of their own (#1728)', () => {
  const routes = fs.readFileSync(path.join(SRC, 'routes', 'admin.js'), 'utf8');
  const helper = fs.readFileSync(path.join(SRC, 'helpers', 'adminAccountNotices.js'), 'utf8');

  test('admin.js takes the notices of helpers/adminAccountNotices.js and holds none itself', () => {
    const own = require('../../src/api/helpers/adminAccountNotices');
    expect(Object.keys(own)).toEqual(TAKEN);
    expect([...own.COMPANY_ROLES]).toEqual(['company_user', 'test_manager']);
    for (const name of TAKEN.slice(1)) expect(typeof own[name]).toBe('function');
    expect(routes).toContain(`const { ${TAKEN.join(', ')} } = require('../helpers/adminAccountNotices');`);
    for (const name of MOVED) {
      expect(routes).not.toMatch(new RegExp(String.raw`function ${name}\b`));
      expect(helper.match(new RegExp(String.raw`^function ${name}\(`, 'gm'))).toHaveLength(1);
    }
    for (const value of ['COMPANY_ROLES', 'COMPANY_ROLE_WORDS', 'TOLD_AS_ADMINISTRATOR']) {
      expect(routes).not.toContain(`const ${value} =`);
      expect(helper.split(`const ${value} =`)).toHaveLength(2);
    }
    // What the routes still read of the set, and what they call.
    expect(routes.split('COMPANY_ROLES.has(')).toHaveLength(4);
    for (const call of ['platformInvitedNotice(req, ', 'namedTestManagerNotice(req, ', 'tellOfDeletion(req, ', 'tellOfRoleChange(req, ']) {
      expect(routes).toContain(call);
    }
    // The helper requires no route: the routes require it.
    expect(helper).not.toMatch(/require\('\.\.\/routes\//);
  });

  test('a send that fails is a line of the log under the name it had, and the caller goes on', async () => {
    const lines = [];
    let own;
    jest.isolateModules(() => {
      jest.doMock('../../src/utils/logger', () => {
        const child = (bindings) => ({ warn: (...args) => lines.push([bindings.module, ...args]), info() {}, error() {}, debug() {}, child });
        return { child, warn() {}, info() {}, error() {}, debug() {} };
      });
      jest.doMock('../../src/utils/mailer', () => ({ sendAccountNotice: jest.fn(() => Promise.reject(new Error('mailbox full'))) }));
      jest.doMock('../../src/db/db', () => ({ get: () => ({ name: 'Alpha Rail' }), all: () => [{ email: 'tm@alpha.example', role: 'test_manager' }] }));
      jest.doMock('../../src/utils/accessRequests', () => ({ IN_USE_SQL: "status = 'active' AND invited_until IS NULL", activeTestManagers: () => [] }));
      own = require('../../src/api/helpers/adminAccountNotices');
    });
    const req = { user: { id: 'a-1', email: 'root@uic.example' }, headers: {}, get: () => undefined };
    const user = { id: 'u-1', email: 'gone@alpha.example', role: 'test_manager', company_id: 'co-a' };
    expect(() => own.tellOfDeletion(req, user, true)).not.toThrow();
    await new Promise((resolve) => { setImmediate(resolve); });
    // The company's one account in use and the address deleted: two sends, two lines.
    expect(lines).toEqual([
      ['admin', { err: 'mailbox full' }, 'Test Manager notice not sent'],
      ['admin', { err: 'mailbox full' }, 'Test Manager notice not sent'],
    ]);
    jest.dontMock('../../src/utils/logger');
    jest.dontMock('../../src/utils/mailer');
    jest.dontMock('../../src/db/db');
    jest.dontMock('../../src/utils/accessRequests');
  });
});
