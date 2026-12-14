// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * simulator-administration-address.test.js — the administration path of the
 * OSDM simulator registered on the server (its address, then /admin) is
 * called by services/simulatorAdmin.js alone (#1614). It is never a
 * company's OSDM endpoint nor a tester's token URL: refused when it is
 * saved, and again where a stored one would be used. The simulator's
 * providers (its address, then a provider's name) stay what they are.
 */

process.env.JWT_SECRET = 'test-jwt-secret-for-simulator-administration-address';

jest.mock('../../src/worker/queue', () => ({ enqueue: jest.fn(), on: jest.fn(), getStatus: jest.fn(() => ({})) }));

const express = require('express');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const { randomUUID } = require('node:crypto');
const { run, get, encrypt } = require('../../src/db/db');
const { osdmGet } = require('../../src/utils/osdm-client');
const { testCredentials } = require('../../src/services/credentialTest');
const { setCredentials } = require('../../src/utils/testerCredentials');
const simulatorAdmin = require('../../src/services/simulatorAdmin');
const { companyEndpointChange } = require('../../src/api/helpers/shared');
const { refusedApiBase } = require('../../src/worker/runner');
const { credentialFieldsOf } = require('../../src/api/helpers/credentialsInput');

const app = express();
app.use(express.json());
app.use('/v1/company/providers', require('../../src/api/routes/company-providers'));
app.use('/v1/company', require('../../src/api/routes/company-test-resources'));
app.use('/v1/company', require('../../src/api/routes/company'));
app.use('/v1/me/credentials', require('../../src/api/routes/me-credentials'));

const SIMULATOR = 'https://simulator.example';
const COMPANY = randomUUID();
const MANAGER = randomUUID();
const TESTER = randomUUID();

function bearer(id) {
  const u = get('SELECT email, role, company_id FROM users WHERE id = ?', [id]);
  return `Bearer ${jwt.sign({ sub: id, email: u.email, companyId: u.company_id, role: u.role }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' })}`;
}
const register = (url) => run(
  `INSERT INTO server_config (key, value, updated_at, updated_by) VALUES (?, ?, datetime('now'), 'test')
   ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [simulatorAdmin.URL_KEY, url]);
const unregister = () => simulatorAdmin.removeConfig();
const endpointOf = (id) => get('SELECT api_base FROM companies WHERE id = ?', [id]).api_base;

beforeAll(() => {
  run(`INSERT INTO companies (id, name, slug, api_base) VALUES (?, 'Sim Address', ?, 'https://provider.example/osdm')`, [COMPANY, `sim-address-${COMPANY.slice(0, 8)}`]);
  run(`INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, 'x', 'test_manager')`, [MANAGER, COMPANY, `tm-${MANAGER.slice(0, 8)}@sim-address.test`]);
  run(`INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, 'x', 'company_user')`, [TESTER, COMPANY, `tester-${TESTER.slice(0, 8)}@sim-address.test`]);
});
beforeEach(() => register(SIMULATOR));
afterAll(unregister);

describe('which addresses are the simulator\'s administration path', () => {
  const under = simulatorAdmin.isAdministrationPathOf;

  test.each([
    'https://simulator.example/admin',
    'https://simulator.example/admin/',
    'https://simulator.example/admin/api',
    'https://simulator.example/admin/api/accounts',
    'https://simulator.example//admin/api',
    'https://simulator.example/%61dmin/api',
    'https://simulator.example/Admin/api',
    'https://SIMULATOR.example/admin',
    'https://simulator.example:443/admin',
    'https://simulator.example./admin',
    'https://simulator.example/alpha/../admin/api',
    'https://simulator.example/alpha/%2e%2e/admin',
    'https://simulator.example/admin?x=1',
    'https://simulator.example/admin#x',
    'https://someone@simulator.example/admin/api',
    'http://simulator.example:443/admin',
    '  https://simulator.example/admin  ',
    'https://simulator.example/admin/%E0%A4%A',
  ])('%s is', (address) => {
    expect(under(SIMULATOR, address)).toBe(true);
  });

  test.each([
    'https://simulator.example',
    'https://simulator.example/',
    'https://simulator.example/alpha',
    'https://simulator.example/gamma/',
    'https://simulator.example/administration',
    'https://simulator.example/alpha/admin',
    'https://simulator.example/healthz',
    'https://simulator.example:8443/admin',
    'https://other.example/admin',
    'https://simulator.example.org/admin',
    'not an address',
    'file:///admin',
    '',
    null,
    undefined,
    42,
  ])('%p is not', (address) => {
    expect(under(SIMULATOR, address)).toBe(false);
  });

  test('a simulator registered under a path: its administration path follows that path', () => {
    const behind = 'https://host.example/simulator';
    expect(under(behind, 'https://host.example/simulator/admin/api')).toBe(true);
    expect(under(behind, 'https://host.example/Simulator//admin')).toBe(true);
    expect(under(behind, 'https://host.example/simulator/alpha')).toBe(false);
    expect(under(behind, 'https://host.example/admin')).toBe(false);
    expect(under(`${behind}/`, 'https://host.example/simulator/admin')).toBe(true);
  });

  test('a port written or not, on either side', () => {
    expect(under('https://simulator.example:8443', 'https://simulator.example:8443/admin')).toBe(true);
    expect(under('https://simulator.example:8443', 'https://simulator.example/admin')).toBe(false);
    expect(under('http://simulator.example', 'http://simulator.example:80/admin')).toBe(true);
  });

  test('no simulator registered: no address is', () => {
    for (const none of ['', null, undefined, 'not an address']) {
      expect(under(none, 'https://simulator.example/admin')).toBe(false);
    }
    unregister();
    expect(simulatorAdmin.isAdministrationAddress('https://simulator.example/admin')).toBe(false);
    expect(simulatorAdmin.administrationRefusal('https://simulator.example/admin', 'OSDM endpoint')).toBeNull();
  });

  test('the registered simulator is the one read at each call', () => {
    expect(simulatorAdmin.isAdministrationAddress('https://simulator.example/admin/api')).toBe(true);
    expect(simulatorAdmin.isAdministrationAddress('https://simulator.example/alpha')).toBe(false);
    register('https://elsewhere.example');
    expect(simulatorAdmin.isAdministrationAddress('https://simulator.example/admin/api')).toBe(false);
    expect(simulatorAdmin.isAdministrationAddress('https://elsewhere.example/admin')).toBe(true);
  });
});

describe('a company\'s OSDM endpoint', () => {
  const REFUSAL = /administration address of the OSDM simulator/;

  test('the rule of the endpoint refuses it for a Test Manager, and takes a provider of the simulator', () => {
    expect(companyEndpointChange('test_manager', 'https://simulator.example/admin/api', null)).toMatchObject({ status: 400, detail: expect.stringMatching(REFUSAL) });
    expect(companyEndpointChange('test_manager', ' https://simulator.example//Admin ', 'https://provider.example/osdm')).toMatchObject({ status: 400 });
    expect(companyEndpointChange('test_manager', 'https://simulator.example/alpha', null)).toEqual({ write: 'https://simulator.example/alpha' });
    expect(companyEndpointChange('test_manager', 'https://simulator.example/gamma/', null)).toEqual({ write: 'https://simulator.example/gamma/' });
    // What the other roles are answered is as before.
    expect(companyEndpointChange('company_user', 'https://simulator.example/admin', null)).toMatchObject({ status: 403 });
  });

  test('PATCH /v1/company: 400 and nothing written; a provider of the simulator is saved', async () => {
    const refused = await request(app).patch('/v1/company').set('Authorization', bearer(MANAGER)).send({ api_base: 'https://simulator.example/admin/api' });
    expect(refused.status).toBe(400);
    expect(refused.body.detail).toMatch(REFUSAL);
    expect(endpointOf(COMPANY)).toBe('https://provider.example/osdm');

    const saved = await request(app).patch('/v1/company').set('Authorization', bearer(MANAGER)).send({ api_base: 'https://simulator.example/alpha' });
    expect(saved.status).toBe(200);
    expect(endpointOf(COMPANY)).toBe('https://simulator.example/alpha');
  });

  test('POST /v1/company/providers: 400 and no provider made; a provider of the simulator is made', async () => {
    const name = `Sim provider ${randomUUID().slice(0, 6)}`;
    const refused = await request(app).post('/v1/company/providers').set('Authorization', bearer(MANAGER)).send({ name, api_base: 'https://simulator.example/%61dmin' });
    expect(refused.status).toBe(400);
    expect(refused.body.detail).toMatch(REFUSAL);
    expect(get('SELECT COUNT(*) AS n FROM companies WHERE parent_id = ?', [COMPANY]).n).toBe(0);

    const made = await request(app).post('/v1/company/providers').set('Authorization', bearer(MANAGER)).send({ name, api_base: 'https://simulator.example/gamma' });
    expect(made.status).toBe(201);
    expect(get('SELECT api_base FROM companies WHERE parent_id = ?', [COMPANY]).api_base).toBe('https://simulator.example/gamma');
  });

  test('with no simulator registered the same address is saved as any other', async () => {
    unregister();
    const saved = await request(app).patch('/v1/company').set('Authorization', bearer(MANAGER)).send({ api_base: 'https://simulator.example/admin/api' });
    expect(saved.status).toBe(200);
    expect(endpointOf(COMPANY)).toBe('https://simulator.example/admin/api');
  });

  test('a run is not started on a stored endpoint that is one; it is on a provider of the simulator', async () => {
    const refusal = await refusedApiBase('https://simulator.example/admin/api');
    expect(refusal).toMatch(/^This run was not started\./);
    expect(refusal).toMatch(REFUSAL);
    expect(await refusedApiBase('https://simulator.example/alpha')).toBeNull();
    expect(await refusedApiBase('')).toBeNull();
    unregister();
    expect(await refusedApiBase('https://simulator.example/admin/api')).toBeNull();
  });
});

describe('an endpoint stored before the rule is called by no reader of it', () => {
  const REFUSAL = /administration address of the OSDM simulator/;
  const STORED = 'https://simulator.example/admin/api';
  const PROVIDER = 'https://simulator.example/alpha';
  let fetched;
  const store = (address) => {
    run('UPDATE companies SET api_base = ? WHERE id = ?', [address, COMPANY]);
    run(`INSERT INTO tester_credentials (user_id, company_id, auth_mode, access_token_enc) VALUES (?, ?, 'bearer', ?)
         ON CONFLICT(user_id, company_id) DO UPDATE SET auth_mode = 'bearer', access_token_enc = excluded.access_token_enc`,
    [MANAGER, COMPANY, encrypt('a-stored-token')]);
    setCredentials(MANAGER, COMPANY, { credentials_endpoint: new URL(address).origin });
  };
  beforeEach(() => {
    fetched = jest.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } }));
  });
  afterEach(() => fetched.mockRestore());

  test('a GET of the server to the provider', async () => {
    await expect(osdmGet(STORED, 'places', 'a-token')).rejects.toThrow(REFUSAL);
    expect(fetched).not.toHaveBeenCalled();
    await osdmGet(PROVIDER, 'places', 'a-token');
    expect(String(fetched.mock.calls[0][0])).toBe(`${PROVIDER}/places`);
  });

  test('Test my credentials: the endpoint is not asked for its versions', async () => {
    store(STORED);
    const refused = await testCredentials(MANAGER, COMPANY);
    expect(refused.api).toMatchObject({ ok: false, outcome: 'url_refused', error: expect.stringMatching(REFUSAL) });
    expect(fetched).not.toHaveBeenCalled();
    store(PROVIDER);
    await testCredentials(MANAGER, COMPANY);
    expect(String(fetched.mock.calls[0][0])).toBe(`${PROVIDER}/versions`);
  });

  test('Discover timetable: 400, and nothing is sent', async () => {
    store(STORED);
    const body = { originURN: 'urn:uic:stn:8500010', destinationURN: 'urn:uic:stn:8503000', days: 1 };
    const refused = await request(app).post('/v1/company/test-resources/discover-timetable').set('Authorization', bearer(MANAGER)).send(body);
    expect(refused.status).toBe(400);
    expect(refused.body.detail).toMatch(REFUSAL);
    expect(fetched).not.toHaveBeenCalled();
    store(PROVIDER);
    const asked = await request(app).post('/v1/company/test-resources/discover-timetable').set('Authorization', bearer(MANAGER)).send(body);
    expect(asked.status).toBe(200);
    expect(fetched).toHaveBeenCalled();
    expect(String(fetched.mock.calls[0][0]).startsWith(`${PROVIDER}/`)).toBe(true);
  });
});

describe('a tester\'s token URL', () => {
  const REFUSAL = /administration address of the OSDM simulator/;

  test('the fields of a save refuse it, and take a provider of the simulator', () => {
    expect(credentialFieldsOf({ token_url: 'https://simulator.example/admin/api/accounts' }).error).toMatch(REFUSAL);
    expect(credentialFieldsOf({ token_url: ' https://simulator.example//ADMIN ' }).error).toMatch(REFUSAL);
    expect(credentialFieldsOf({ token_url: 'https://simulator.example/alpha/token' }).fields).toMatchObject({ token_url: 'https://simulator.example/alpha/token' });
    unregister();
    expect(credentialFieldsOf({ token_url: 'https://simulator.example/admin/api' }).error).toBeUndefined();
  });

  test('PATCH /v1/me/credentials: 400 and nothing kept; a provider of the simulator is saved', async () => {
    const save = (token_url) => request(app).patch('/v1/me/credentials').set('Authorization', bearer(TESTER))
      .send({ auth_mode: 'oauth2', token_url, client_id: 'id', client_secret: 'secret' });
    const refused = await save('https://simulator.example/admin/api');
    expect(refused.status).toBe(400);
    expect(refused.body.detail).toMatch(REFUSAL);
    expect(get('SELECT COUNT(*) AS n FROM tester_credentials WHERE user_id = ? AND token_url IS NOT NULL', [TESTER]).n).toBe(0);
    expect((await save('https://simulator.example/alpha/token')).status).toBe(200);
    expect(get('SELECT token_url FROM tester_credentials WHERE user_id = ?', [TESTER]).token_url).toBe('https://simulator.example/alpha/token');
  });

  test('a token is not asked from a stored token URL that is one', async () => {
    const { resolveAccessToken } = require('../../src/worker/access-token');
    const fetched = jest.spyOn(globalThis, 'fetch').mockImplementation(async () => { throw new Error('no request is expected'); });
    const log = { info() {}, warn() {}, error() {} };
    // A row of no stored company: the credentials are held to no endpoint here.
    const row = {
      id: TESTER, company_id: randomUUID(), email: 'tester@sim-address.test', auth_mode: 'oauth2', oauth_profile: 'oauth2_basic',
      token_url: 'https://simulator.example/admin/api/accounts',
      client_id_enc: encrypt('id'), client_secret_enc: encrypt('secret'),
    };
    try {
      await expect(resolveAccessToken(row, log, {})).rejects.toThrow(REFUSAL);
      expect(fetched).not.toHaveBeenCalled();
      // A provider of the simulator is asked for its token.
      await expect(resolveAccessToken({ ...row, token_url: 'https://simulator.example/alpha/token' }, log, {})).rejects.toThrow();
      expect(fetched).toHaveBeenCalledTimes(1);
      expect(String(fetched.mock.calls[0][0])).toBe('https://simulator.example/alpha/token');
    } finally {
      fetched.mockRestore();
    }
  });
});
