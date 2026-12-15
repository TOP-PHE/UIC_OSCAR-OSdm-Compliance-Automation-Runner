// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * new-company.test.js — a new company is one that holds nothing
 * (utils/accessRequests.js isNewCompany()): no row of any table that holds
 * something of a company, nothing its people put on its own row, and no
 * provider. Only there does the administrator alone bring in a first Test
 * Manager.
 */

process.env.JWT_SECRET = 'test-jwt-secret-for-new-company';

const express = require('express');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const { randomUUID } = require('node:crypto');
const { run, get, all } = require('../../src/db/db');
const { ensurePlatformCompany } = require('../../src/api/helpers/shared');
const AccessRequests = require('../../src/utils/accessRequests');

const app = express();
app.use(express.json());
app.use('/v1/admin', require('../../src/api/routes/admin'));

const PLAT = ensurePlatformCompany().id;
const ADMIN = randomUUID();
const mail = (s) => `${s}-${randomUUID().slice(0, 8)}@new-company.test`;

function newCompany(name = 'Nobody yet') {
  const id = randomUUID();
  run('INSERT INTO companies (id, name, slug) VALUES (?, ?, ?)', [id, `${name} ${id.slice(0, 6)}`, `nc-${id.slice(0, 8)}`]);
  return id;
}
function bearer() {
  const u = get('SELECT email, role, company_id FROM users WHERE id = ?', [ADMIN]);
  return `Bearer ${jwt.sign({ sub: ADMIN, email: u.email, companyId: u.company_id, role: u.role }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' })}`;
}
const inviteFirst = (companyId) => request(app).post('/v1/admin/users').set('Authorization', bearer())
  .send({ email: mail('first'), role: 'test_manager', company_id: companyId });

beforeAll(() => {
  run(`INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, 'x', 'administrator')`, [ADMIN, PLAT, mail('admin')]);
});

describe('the tables that hold something of a company', () => {
  const withCompany = all("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").map((r) => r.name)
    .filter((table) => all(`PRAGMA table_info(${table})`).some((column) => column.name === 'company_id'));

  test('each table with a company_id is held, or named as not held', () => {
    const named = [...AccessRequests.HELD_IN, ...AccessRequests.NOT_HELD];
    expect(withCompany.filter((table) => !named.includes(table))).toEqual([]);
    // And no name is left of a table that went, or written twice.
    expect(named.filter((table) => !withCompany.includes(table))).toEqual([]);
    expect(new Set(named).size).toBe(named.length);
  });

  // Every column the schema links to a company's row, whatever its name:
  // "<table>.<column>" for each foreign key to companies(id).
  const linked = all("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").map((r) => r.name)
    .flatMap((table) => all(`PRAGMA foreign_key_list(${table})`)
      .filter((key) => key.table === 'companies')
      .map((key) => `${table}.${key.from}`));

  test('each column linked to a company is held, or named as not held', () => {
    const classed = [
      ...AccessRequests.HELD_IN.map((table) => `${table}.company_id`),
      ...AccessRequests.NOT_HELD.map((table) => `${table}.company_id`),
      ...AccessRequests.HELD_BY.map(([table, column]) => `${table}.${column}`),
    ];
    expect(linked.length).toBeGreaterThan(30);
    expect(linked.filter((column) => !classed.includes(column))).toEqual([]);
    // And no name is left of a column that went, or written twice.
    expect(classed.filter((column) => !linked.includes(column))).toEqual([]);
    expect(new Set(classed).size).toBe(classed.length);
  });

  test('what names a company under another column: its providers, and the companies that operate a provider', () => {
    expect(AccessRequests.HELD_BY.map(([table, column]) => `${table}.${column}`).sort())
      .toEqual(['companies.parent_id', 'provider_operator.operator_id', 'provider_operator.provider_id']);
  });

  test('what names a company without being its own: the requests to join and the history', () => {
    expect([...AccessRequests.NOT_HELD].sort()).toEqual(['access_request', 'auth_events', 'security_event']);
  });

  test('the company\'s own row: each name is a column of it', () => {
    const columns = all('PRAGMA table_info(companies)').map((column) => column.name);
    expect(AccessRequests.HELD_ON_ROW.filter((name) => !columns.includes(name))).toEqual([]);
    expect(AccessRequests.HELD_ON_ROW).toEqual(expect.arrayContaining(['datafile_path', 'api_base', 'extra_headers', 'link_code']));
  });
});

describe('a new company holds nothing', () => {
  test('a company just made is new', () => {
    expect(AccessRequests.isNewCompany(newCompany())).toBe(true);
  });

  // One row of the company in `table`, whatever else the table asks: every
  // column that must hold something gets a value of its type. The links to
  // other tables and the tables' own checks are set aside for the insertion.
  function addRowOf(table, companyId, named = 'company_id') {
    const columns = all(`PRAGMA table_info(${table})`).filter((column) => column.name === named || (column.notnull && column.dflt_value === null));
    const value = (column) => {
      if (column.name === named) return companyId;
      return /INT|REAL|NUM/i.test(column.type) ? 1 : `x-${randomUUID()}`;
    };
    run('PRAGMA foreign_keys = OFF');
    run('PRAGMA ignore_check_constraints = ON');
    try {
      run(`INSERT INTO ${table} (${columns.map((column) => column.name).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`, columns.map(value));
    } finally {
      run('PRAGMA ignore_check_constraints = OFF');
      run('PRAGMA foreign_keys = ON');
    }
  }

  test.each([...AccessRequests.HELD_IN])('a row of it in %s: not new', (table) => {
    const id = newCompany();
    expect(AccessRequests.isNewCompany(id)).toBe(true);
    addRowOf(table, id);
    expect(get(`SELECT COUNT(*) AS n FROM ${table} WHERE company_id = ?`, [id]).n).toBe(1);
    expect(AccessRequests.isNewCompany(id)).toBe(false);
  });

  test.each([...AccessRequests.NOT_HELD])('a row naming it in %s leaves it new', (table) => {
    const id = newCompany();
    addRowOf(table, id);
    expect(get(`SELECT COUNT(*) AS n FROM ${table} WHERE company_id = ?`, [id]).n).toBe(1);
    expect(AccessRequests.isNewCompany(id)).toBe(true);
  });

  test.each([...AccessRequests.HELD_ON_ROW])('something on its own row (%s): not new', (column) => {
    const id = newCompany();
    run(`UPDATE companies SET ${column} = ? WHERE id = ?`, ['https://osdm.example/api', id]);
    expect(AccessRequests.isNewCompany(id)).toBe(false);
    // Emptied again, it holds nothing.
    run(`UPDATE companies SET ${column} = '' WHERE id = ?`, [id]);
    expect(AccessRequests.isNewCompany(id)).toBe(true);
    run(`UPDATE companies SET ${column} = NULL WHERE id = ?`, [id]);
    expect(AccessRequests.isNewCompany(id)).toBe(true);
  });

  test.each(AccessRequests.HELD_BY.map(([table, column]) => [`${table}.${column}`, table, column]))('a row naming it in %s: not new', (_name, table, column) => {
    const id = newCompany();
    expect(AccessRequests.isNewCompany(id)).toBe(true);
    addRowOf(table, id, column);
    expect(get(`SELECT COUNT(*) AS n FROM ${table} WHERE ${column} = ?`, [id]).n).toBe(1);
    expect(AccessRequests.isNewCompany(id)).toBe(false);
  });

  test('a provider of its own: not new', () => {
    const id = newCompany();
    run('INSERT INTO companies (id, name, slug, parent_id) VALUES (?, ?, ?, ?)', [randomUUID(), `Provider ${id.slice(0, 6)}`, `ncp-${id.slice(0, 8)}`, id]);
    expect(AccessRequests.isNewCompany(id)).toBe(false);
  });
});

describe('the administrator brings a first Test Manager into a new company only', () => {
  test('201 into a company that holds nothing', async () => {
    const id = newCompany();
    const res = await inviteFirst(id);
    expect(res.status).toBe(201);
    expect(get('SELECT COUNT(*) AS n FROM users WHERE company_id = ?', [id]).n).toBe(1);
  });

  test.each([
    ['an endpoint', 'api_base', 'https://osdm.example/api'],
    ['headers sent with it', 'extra_headers', 'kept-encrypted'],
    ['a token address', 'token_url', 'https://osdm.example/token'],
  ])('409 into a company with no user that keeps %s', async (_what, column, value) => {
    const id = newCompany();
    run(`UPDATE companies SET ${column} = ? WHERE id = ?`, [value, id]);
    const res = await inviteFirst(id);
    expect(res.status).toBe(409);
    expect(res.body.detail).toContain('no endpoint');
    expect(get('SELECT COUNT(*) AS n FROM users WHERE company_id = ?', [id]).n).toBe(0);
    // What the company kept is as it was.
    expect(get(`SELECT ${column} AS v FROM companies WHERE id = ?`, [id]).v).toBe(value);
  });

  // A company that operates a provider of another company reads the runs
  // shared with it, and its link code is what that other company typed: both
  // are the company's own, whoever its accounts are.
  function operatedBy(operatorId) {
    const distributor = newCompany('Distributor');
    const provider = randomUUID();
    run('INSERT INTO companies (id, name, slug, parent_id) VALUES (?, ?, ?, ?)', [provider, `Provider ${provider.slice(0, 6)}`, `ncp-${provider.slice(0, 8)}`, distributor]);
    run(`INSERT INTO provider_operator (provider_id, operator_id, status) VALUES (?, ?, 'accepted')`, [provider, operatorId]);
  }

  test.each([
    ['operates a provider of another company', (id) => operatedBy(id)],
    ['has a link code', (id) => run('UPDATE companies SET link_code = ? WHERE id = ?', [`NC${id.slice(0, 10).toUpperCase()}`, id])],
  ])('409 into a company that %s, once its only account is deleted', async (_what, give) => {
    const id = newCompany();
    const only = randomUUID();
    run(`INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, 'x', 'test_manager')`, [only, id, mail('only')]);
    give(id);
    const deleted = await request(app).delete(`/v1/admin/users/${only}`).set('Authorization', bearer());
    expect(deleted.status).toBe(200);
    expect(get('SELECT COUNT(*) AS n FROM users WHERE company_id = ?', [id]).n).toBe(0);
    expect(AccessRequests.isNewCompany(id)).toBe(false);
    const res = await inviteFirst(id);
    expect(res.status).toBe(409);
    expect(res.body.detail).toContain('no link with another company');
    expect(get('SELECT COUNT(*) AS n FROM users WHERE company_id = ?', [id]).n).toBe(0);
  });

  test('409 for an access request placed as first Test Manager of such a company', async () => {
    const id = newCompany();
    run('UPDATE companies SET api_base = ? WHERE id = ?', ['https://osdm.example/api', id]);
    const requestId = randomUUID();
    const email = mail('asked');
    run(`INSERT INTO access_request (id, email, full_name, company_text, state, verified_at) VALUES (?, ?, 'A', 'x', 'verified', datetime('now'))`, [requestId, email]);
    const res = await request(app).post(`/v1/admin/access-requests/${requestId}/assign`).set('Authorization', bearer())
      .send({ company_id: id, first_test_manager: true });
    expect(res.status).toBe(409);
    expect(res.body.detail).toContain('not a new company');
    expect(get('SELECT id FROM users WHERE email = ?', [email])).toBeUndefined();
  });
});
