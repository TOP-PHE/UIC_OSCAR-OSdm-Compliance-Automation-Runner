// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * operator-link-code.test.js — #1491: a provider is linked to the company
 * that operates it by the code that company gives, never chosen in a list.
 * The link's acceptance and the sharing it allows are run-shares.test.js;
 * the code alone is unit/link-code.test.js.
 */

process.env.JWT_SECRET = 'test-jwt-secret-for-operator-link-code';

const express = require('express');
const jwt     = require('jsonwebtoken');
const request = require('supertest');
const { randomUUID } = require('node:crypto');
const { run, get, all } = require('../../src/db/db');
const { PLATFORM_SLUG } = require('../../src/api/helpers/shared');

const app = express();
app.use(express.json());
app.use('/v1/company/providers', require('../../src/api/routes/company-providers'));
app.use('/v1/company',           require('../../src/api/routes/company-run-shares'));
app.use((err, req, res, _next) => res.status(500).json({ status: 500, detail: err.message }));

const tag = randomUUID().slice(0, 8);
const CODE = /^[23456789ABCDEFGHJKMNPQRSTVWXYZ]{4}-[23456789ABCDEFGHJKMNPQRSTVWXYZ]{4}-[23456789ABCDEFGHJKMNPQRSTVWXYZ]{4}$/;

// D tests the system of O as its provider P; X is a third company.
const ids = {};
for (const k of ['D', 'P', 'P2', 'O', 'X']) ids[k] = randomUUID();
const NAMES = { D: `Distributor ${tag}`, O: `Operator ${tag}`, X: `Third ${tag}`, P: `Provider ${tag}`, P2: `Second provider ${tag}` };

const people = {};
function addUser(key, company, role) {
  const u = { id: randomUUID(), email: `${key.toLowerCase()}-${tag}@link-code.example`, role, companyId: ids[company] };
  run(`INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, 'x', ?)`, [u.id, u.companyId, u.email, role]);
  people[key] = u;
}
const as = (key) => ({ Authorization: `Bearer ${jwt.sign({ sub: people[key].id, email: people[key].email, companyId: people[key].companyId, role: people[key].role },
  process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' })}` });

const codeAs = (key) => request(app).get('/v1/company/providers/link-code').set(as(key));
const linkWith = (key, provider, body) => request(app).put(`/v1/company/providers/${ids[provider]}/operator`).set(as(key)).send(body);
const linkOf = (provider) => get('SELECT operator_id, status FROM provider_operator WHERE provider_id = ?', [ids[provider]]);

beforeAll(() => {
  for (const k of ['D', 'O', 'X']) run('INSERT INTO companies (id, name, slug) VALUES (?, ?, ?)', [ids[k], NAMES[k], `lc-${k.toLowerCase()}-${tag}`]);
  for (const k of ['P', 'P2']) run('INSERT INTO companies (id, name, slug, parent_id) VALUES (?, ?, ?, ?)', [ids[k], NAMES[k], `lc-${k.toLowerCase()}-${tag}`, ids.D]);
  addUser('TMD', 'D', 'test_manager');
  addUser('TD', 'D', 'company_user');
  addUser('TMO', 'O', 'test_manager');
  addUser('TMO2', 'O', 'test_manager');
  addUser('TO', 'O', 'company_user');
  addUser('TMX', 'X', 'test_manager');
});

afterAll(() => {
  // The links and the audit lines name the users and the companies: they go first.
  run('DELETE FROM provider_operator WHERE provider_id IN (?, ?)', [ids.P, ids.P2]);
  run('DELETE FROM auth_events WHERE email LIKE ?', [`%-${tag}@link-code.example`]);
  run('DELETE FROM companies WHERE parent_id = ?', [ids.D]);
  run('DELETE FROM companies WHERE id IN (?, ?, ?)', [ids.D, ids.O, ids.X]);
  run('DELETE FROM users WHERE email LIKE ?', [`%-${tag}@link-code.example`]);
});

describe('a company\'s link code', () => {
  test('is made at its first read, then stays: the same for every Test Manager of the company', async () => {
    expect(get('SELECT link_code FROM companies WHERE id = ?', [ids.O]).link_code).toBeNull();
    const first = await codeAs('TMO');
    expect(first.status).toBe(200);
    expect(Object.keys(first.body)).toEqual(['code']);
    expect(first.body.code).toMatch(CODE);
    expect((await codeAs('TMO')).body.code).toBe(first.body.code);
    expect((await codeAs('TMO2')).body.code).toBe(first.body.code);
    expect(get('SELECT link_code FROM companies WHERE id = ?', [ids.O]).link_code).toBe(first.body.code);
  });

  test('is its own: another company has another', async () => {
    const [o, x, d] = [await codeAs('TMO'), await codeAs('TMX'), await codeAs('TMD')];
    expect(new Set([o.body.code, x.body.code, d.body.code]).size).toBe(3);
  });

  test('is read by Test Managers only', async () => {
    expect((await codeAs('TO')).status).toBe(403);
    expect((await codeAs('TD')).status).toBe(403);
    expect((await request(app).get('/v1/company/providers/link-code')).status).toBe(401);
  });

  test('a provider has none: only a company of its own is linked to', () => {
    const rows = all('SELECT id, link_code FROM companies WHERE parent_id = ?', [ids.D]);
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row.link_code).toBeNull();
  });

  test('no two companies can hold the same code', async () => {
    const taken = (await codeAs('TMO')).body.code;
    expect(() => run('UPDATE companies SET link_code = ? WHERE id = ?', [taken, ids.X])).toThrow(/UNIQUE/);
  });
});

describe('linking a provider by the code', () => {
  let codeO;
  let codeX;
  beforeAll(async () => {
    codeO = (await codeAs('TMO')).body.code;
    codeX = (await codeAs('TMX')).body.code;
  });
  beforeEach(() => run('DELETE FROM provider_operator WHERE provider_id IN (?, ?)', [ids.P, ids.P2]));

  test('the code names the company: the link waits for its acceptance, and the answer names it', async () => {
    const res = await linkWith('TMD', 'P', { code: codeO });
    expect(res.status).toBe(200);
    expect(res.body.provider.operator).toMatchObject({ company_id: ids.O, company_name: NAMES.O, status: 'waiting' });
    expect(linkOf('P')).toEqual({ operator_id: ids.O, status: 'waiting' });
  });

  test('as it is typed: lower case, without its dashes, with spaces', async () => {
    const bare = codeO.split('-').join('');
    const typed = [codeO.toLowerCase(), bare, ` ${bare.slice(0, 4)} ${bare.slice(4, 8)} ${bare.slice(8)} `, `${bare.slice(0, 6)}-${bare.slice(6).toLowerCase()}`];
    for (const code of typed) {
      run('DELETE FROM provider_operator WHERE provider_id = ?', [ids.P]);
      const res = await linkWith('TMD', 'P', { code });
      expect(res.status).toBe(200);
      expect(linkOf('P').operator_id).toBe(ids.O);
    }
  });

  test('a code no company has: 404, the same words whatever it is, and no link', async () => {
    const unknown = codeO.startsWith('2') ? `3${codeO.slice(1)}` : `2${codeO.slice(1)}`;
    const res = await linkWith('TMD', 'P', { code: unknown });
    expect(res.status).toBe(404);
    expect(res.body.detail).toBe('No company has this code.');
    expect(linkOf('P')).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain(tag);
  });

  test('not a code: 400, and what the page of before sent is told to reload', async () => {
    const notCodes = [undefined, '', 'hello', codeO.slice(0, 13), `${codeO}X`, codeO.replace(/[2-9A-Z]/, '0'), 12345, ['x'], { code: codeO }, 'A'.repeat(41)];
    for (const code of notCodes) {
      const res = await linkWith('TMD', 'P', { code });
      expect(res.status).toBe(400);
      expect(res.body.detail).toMatch(/^code is required: the link code the operating company gave you/);
    }
    const old = await linkWith('TMD', 'P', { company_id: ids.O });
    expect(old.status).toBe(400);
    expect(old.body.detail).toMatch(/Reload the page/);
    expect(linkOf('P')).toBeUndefined();
  });

  test('one\'s own company\'s code: 400', async () => {
    const own = (await codeAs('TMD')).body.code;
    const res = await linkWith('TMD', 'P', { code: own });
    expect(res.status).toBe(400);
    expect(res.body.detail).toMatch(/^This is the code of your own company/);
  });

  test('the platform\'s company is never one, whatever code it holds', async () => {
    // This file's database has the platform's company or gets it here.
    if (!get('SELECT id FROM companies WHERE slug = ?', [PLATFORM_SLUG])) {
      run('INSERT INTO companies (id, name, slug) VALUES (?, ?, ?)', [randomUUID(), 'UIC', PLATFORM_SLUG]);
    }
    const platform = get('SELECT id, link_code FROM companies WHERE slug = ?', [PLATFORM_SLUG]);
    const code = platform.link_code || 'ZZZZ-ZZZZ-ZZZZ';
    if (!platform.link_code) run('UPDATE companies SET link_code = ? WHERE id = ?', [code, platform.id]);
    try {
      const res = await linkWith('TMD', 'P', { code });
      expect(res.status).toBe(404);
      expect(res.body.detail).toBe('No company has this code.');
      expect(linkOf('P')).toBeUndefined();
    } finally {
      if (!platform.link_code) run('UPDATE companies SET link_code = NULL WHERE id = ?', [platform.id]);
    }
  });

  test('the code of the company already linked keeps its acceptance; another company\'s starts a new wait', async () => {
    await linkWith('TMD', 'P', { code: codeO });
    const accept = await request(app).post(`/v1/company/run-share-links/${ids.P}/accept`).set({ ...as('TMO'), 'X-Provider-Id': '' });
    expect(accept.status).toBe(200);
    expect((await linkWith('TMD', 'P', { code: codeO })).body.provider.operator.status).toBe('accepted');
    const moved = await linkWith('TMD', 'P', { code: codeX });
    expect(moved.body.provider.operator).toMatchObject({ company_id: ids.X, status: 'waiting' });
  });

  test('a tester does not link, and a Test Manager links only a provider of their company', async () => {
    expect((await linkWith('TD', 'P', { code: codeO })).status).toBe(403);
    expect((await linkWith('TMX', 'P', { code: codeO })).status).toBe(404);
    expect(linkOf('P')).toBeUndefined();
  });
});

describe('no route lists the companies of OSCAR', () => {
  test('the list of before is gone, and the providers\' list names only the companies linked', async () => {
    expect((await request(app).get('/v1/company/providers/operator-companies').set(as('TMD'))).status).toBe(404);
    run('DELETE FROM provider_operator WHERE provider_id IN (?, ?)', [ids.P, ids.P2]);
    const before = await request(app).get('/v1/company/providers').set(as('TMD'));
    expect(JSON.stringify(before.body)).not.toContain(NAMES.O);
    expect(JSON.stringify(before.body)).not.toContain(NAMES.X);
    await linkWith('TMD', 'P', { code: (await codeAs('TMO')).body.code });
    const after = await request(app).get('/v1/company/providers').set(as('TMD'));
    expect(JSON.stringify(after.body)).toContain(NAMES.O);
    expect(JSON.stringify(after.body)).not.toContain(NAMES.X);
    // A provider's view never holds a code.
    expect(JSON.stringify(after.body)).not.toMatch(/link_code/);
  });
});
