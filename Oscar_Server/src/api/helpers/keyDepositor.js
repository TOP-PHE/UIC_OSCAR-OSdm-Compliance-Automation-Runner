// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * keyDepositor.js — who stands behind a key of the API: the Test Manager who
 * made a read-only API key (#503) or deposited the public key of a Company
 * API account (#1342, #1489).
 *
 * A key is usable only while that person is still an active Test Manager who
 * may use the key's company (canUseCompany): it outlives neither the role nor
 * the account of whoever put it there. It is read at each use, so nothing has
 * to be revoked when a role, a company or an account changes, and a person
 * who is a Test Manager again stands behind their keys again.
 */

const { get } = require('../../db/db');
const { canUseCompany } = require('./provider-access');

/** Whether `userId` (a users.id, or nothing) still stands behind a key of `companyId`. */
function depositorStands(userId, companyId) {
  if (!userId) return false;
  const person = get('SELECT id, company_id, role, status FROM users WHERE id = ?', [userId]);
  if (person?.status !== 'active' || person.role !== 'test_manager') return false;
  return Boolean(canUseCompany({ id: person.id, companyId: person.company_id, role: 'test_manager' }, companyId));
}

module.exports = { depositorStands };
