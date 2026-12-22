'use strict';

/**
 * The audit trail keeps the address and the browser of the request each line
 * comes from (#1656).
 *
 * The real routers, behind a proxy as in production: audited routes of six
 * route files are called, with a JSON body, with a file sent as a form, and
 * with none, and every line they wrote is read back. The source itself is read
 * call by call in tests/unit/request-origin.test.js.
 */

process.env.JWT_SECRET = 'test-jwt-secret-for-audit-origin';
process.env.COLLECTION_PATH = require('node:path').join(__dirname, '..', '..', '..', 'Bruno_Collection');

jest.mock('../../src/worker/queue', () => ({ enqueue: jest.fn(), on: jest.fn(), getStatus: jest.fn(() => ({})) }));

const crypto = require('node:crypto');
const fs = require('node:fs');
const express = require('express');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const { run, get, all } = require('../../src/db/db');
const { ensurePlatformCompany } = require('../../src/api/helpers/shared');
const { asValidDatafile } = require('../helpers/valid-datafile');

// The address the proxy hands over, and the one a caller would like believed.
const CLIENT = '203.0.113.45';
const CLAIMED = '198.51.100.99';
const BROWSER = 'OscarAuditTest/1.0 (integration)';

const app = express();
// One proxy in front, as on the VPS: the address is the entry it added.
app.set('trust proxy', 1);
app.use(express.json());
app.use('/v1/admin', require('../../src/api/routes/admin'));
app.use('/v1/company/providers', require('../../src/api/routes/company-providers'));
app.use('/v1/company/test-suites', require('../../src/api/routes/company-test-suites'));
app.use('/v1/company', require('../../src/api/routes/company-api-keys'));
app.use('/v1/company', require('../../src/api/routes/company'));

const COMPANY = crypto.randomUUID();
const tag = COMPANY.slice(0, 8);
const TM = { id: crypto.randomUUID(), email: `tm-${tag}@audit-origin.test`, role: 'test_manager', companyId: COMPANY };
const ADMIN = { id: crypto.randomUUID(), email: `admin-${tag}@audit-origin.test`, role: 'administrator', companyId: null };

const session = (u) => `Bearer ${jwt.sign({ sub: u.id, email: u.email, companyId: u.companyId, role: u.role }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' })}`;

/** A call as the proxy passes it on: what the caller wrote, then the proxy's own entry. */
const as = (u, method, url) => request(app)[method](url)
  .set('Authorization', session(u))
  .set('User-Agent', BROWSER)
  .set('X-Forwarded-For', `${CLAIMED}, ${CLIENT}`);

const linesOf = (u) => all('SELECT event_type, ip, user_agent FROM auth_events WHERE user_id = ? ORDER BY id', [u.id]);

beforeAll(() => {
  ADMIN.companyId = ensurePlatformCompany().id;
  run(`INSERT INTO companies (id, name, slug, api_base) VALUES (?, ?, ?, 'https://first.example/osdm')`, [COMPANY, `Audit Origin ${tag}`, `audit-origin-${tag}`]);
  for (const u of [TM, ADMIN]) {
    run(`INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, 'x', ?)`, [u.id, u.companyId, u.email, u.role]);
  }
});

afterAll(() => {
  for (const row of all('SELECT datafile_path FROM companies WHERE id = ? OR parent_id = ?', [COMPANY, COMPANY])) {
    if (row.datafile_path) fs.rmSync(row.datafile_path, { force: true });
  }
  run(`DELETE FROM server_config WHERE key = 'MAX_CONCURRENT_RUNS'`);
});

describe('audited routes, called through the proxy', () => {
  test('a JSON body: a suite, an API key, a provider, the company\'s endpoint', async () => {
    const suite = await as(TM, 'post', '/v1/company/test-suites').send({ name: `nightly-${tag}`, selection: { categories: ['happy'] } });
    expect(suite.status).toBe(201);
    const key = await as(TM, 'post', '/v1/company/api-keys').send({ name: 'CI dashboard' });
    expect(key.status).toBe(201);
    const provider = await as(TM, 'post', '/v1/company/providers').send({ name: `Provider ${tag}` });
    expect(provider.status).toBe(201);
    const endpoint = await as(TM, 'patch', '/v1/company').send({ api_base: 'https://second.example/osdm' });
    expect(endpoint.status).toBe(200);
  });

  test('a file sent as a form: the data file', async () => {
    const file = Buffer.from(JSON.stringify(asValidDatafile({ scenarios: [{ code: 'OTST_AUDIT_ORIGIN' }] })));
    const upload = await as(TM, 'post', '/v1/company/datafile').attach('datafile', file, 'datafile.json');
    expect([upload.status, upload.body.detail]).toEqual([200, undefined]);
  });

  test('no body: the data file removed', async () => {
    const removed = await as(TM, 'delete', '/v1/company/datafile');
    expect(removed.status).toBe(200);
  });

  test('an administrator\'s action: a server setting', async () => {
    const changed = await as(ADMIN, 'patch', '/v1/admin/config').send({ MAX_CONCURRENT_RUNS: 7 });
    expect(changed.status).toBe(200);
  });

  test('every line they wrote keeps the proxy\'s address and the browser', () => {
    const lines = [...linesOf(TM), ...linesOf(ADMIN)];
    const events = lines.map((line) => line.event_type.split(':')[0]);
    expect(events).toEqual(expect.arrayContaining([
      'test_suite_created', 'api_key_created', 'provider_created', 'company_update', 'datafile_uploaded', 'datafile_deleted', 'config_updated',
    ]));
    expect(lines.filter((line) => line.ip !== CLIENT || line.user_agent !== BROWSER)).toEqual([]);
  });

  test('never the address the caller wrote itself', () => {
    expect(get('SELECT COUNT(*) AS n FROM auth_events WHERE ip = ?', [CLAIMED]).n).toBe(0);
  });

  test('a caller that names no browser: the address, and no browser', async () => {
    const res = await request(app).post('/v1/company/api-keys')
      .set('Authorization', session(TM)).set('X-Forwarded-For', CLIENT).unset('User-Agent').send({ name: 'no browser' });
    expect(res.status).toBe(201);
    const last = linesOf(TM).at(-1);
    expect(last).toEqual({ event_type: 'api_key_created', ip: CLIENT, user_agent: null });
  });
});
