// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * reports-routes.test.js — Integration tests for /v1/reports/*
 * (src/api/routes/reports.js — the report comparison / builder / trends routes).
 *
 * Covers as much of the (large) route file as practical:
 *   - Auth gating (401 without a token)
 *   - Templates CRUD: GET (empty → populated), POST (create + 400), DELETE (404 + happy path)
 *   - Trends: GET /trends/summary and GET /trends (with seeded assertions + validation)
 *   - Compare: POST /compare (validation, cross-tenant, non-COMPLETED, 404s, and the
 *     full happy path — seeding real encrypted .bru_results.json artifacts so the
 *     diff engine runs — plus the cached re-fetch branch)
 *   - Comparisons: GET /comparisons and GET /comparisons/:id (404 + happy path)
 *   - Configured report builder: POST /configured (validation, cross-tenant 403,
 *     and a fully-seeded structured report exercising suites/requests/events/matrix)
 *   - Request messages: GET /requests/:id/messages (400, 404, and a seeded request)
 *
 * The DB is the shared test SQLite (tests/setup.js sets JWT_SECRET + ENCRYPTION_KEY).
 * Everything seeded here uses a unique company uuid and the '@reports-routes-test.com'
 * email domain, and is cleaned up in afterAll.
 */

process.env.JWT_SECRET = 'test-jwt-secret-for-reports-routes';

const jwt     = require('jsonwebtoken');
const fs      = require('fs');
const path    = require('path');
const { randomUUID: uuidv4 } = require('node:crypto');
const request = require('supertest');
const { buildAppWithRoute } = require('../helpers/test-app');
const { run, get, all, colEncrypt } = require('../../src/db/db');
const { encryptToFile } = require('../../src/utils/at-rest');

const app = buildAppWithRoute('/v1/reports', '../../src/api/routes/reports');

// ── Identities ────────────────────────────────────────────────────────────────
const companyId      = uuidv4();   // the tenant under test
const otherCompanyId = uuidv4();   // a foreign tenant (cross-tenant checks)
const userId         = uuidv4();   // company_user in companyId
const otherUserId    = uuidv4();   // company_user in otherCompanyId
const adminId        = uuidv4();   // platform (administrator)
const certId         = uuidv4();   // platform (certification_user); every token is a stored user (sessionUser)
const colleagueId    = uuidv4();   // another company_user in companyId

// Runs: two COMPLETED runs with artifacts (for /compare), one non-completed run,
// and one COMPLETED run in the other company.
const runA        = uuidv4();
const runB        = uuidv4();
const runQueued   = uuidv4();
const runForeign  = uuidv4();

const ARTIFACTS_DIR = path.resolve(__dirname, '../../data/artifacts');
const dirsToClean   = [];

// Integer PK ids captured after seeding run_suites / run_requests.
let suiteId;
let requestPassId;   // a PASS request row (for /requests/:id/messages)

function makeToken(role, uid = userId, cid = companyId) {
  return jwt.sign(
    { sub: uid, email: `${role}@reports-routes-test.com`, companyId: cid, role },
    process.env.JWT_SECRET,
    { algorithm: 'HS256', expiresIn: '1h' }
  );
}

// Write a real at-rest-encrypted .bru_results.json for a run so the diff engine
// (src/reports/diff.js → parseResults) can read + decrypt it.
function seedResultsArtifact(runId, results) {
  const dir = path.join(ARTIFACTS_DIR, runId);
  fs.mkdirSync(dir, { recursive: true });
  dirsToClean.push(dir);
  encryptToFile(JSON.stringify(results), path.join(dir, '.bru_results.json'));
}

beforeAll(() => {
  // Companies + users
  run(`INSERT OR IGNORE INTO companies (id, name, slug) VALUES (?, 'Reports Route Test', 'reports-route-test')`, [companyId]);
  run(`INSERT OR IGNORE INTO companies (id, name, slug) VALUES (?, 'Reports Other Co',  'reports-other-co')`,  [otherCompanyId]);
  run(`INSERT OR IGNORE INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, 'user@reports-routes-test.com', 'x', 'company_user')`, [userId, companyId]);
  run(`INSERT OR IGNORE INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, 'other@reports-routes-test.com', 'x', 'company_user')`, [otherUserId, otherCompanyId]);
  run(`INSERT OR IGNORE INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, 'admin@reports-routes-test.com', 'x', 'administrator')`, [adminId, companyId]);
  run(`INSERT OR IGNORE INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, 'cert@reports-routes-test.com', 'x', 'certification_user')`, [certId, companyId]);
  run(`INSERT OR IGNORE INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, 'colleague@reports-routes-test.com', 'x', 'company_user')`, [colleagueId, companyId]);

  // ── Runs ──────────────────────────────────────────────────────────────────
  run(`INSERT INTO runs (id, company_id, user_id, status, api_base_used, scenario_code, env_name_used, queued_at, completed_at)
       VALUES (?, ?, ?, 'COMPLETED', 'https://a.example', 'SALE_A', 'OTST_Env', datetime('now'), datetime('now'))`, [runA, companyId, userId]);
  run(`INSERT INTO runs (id, company_id, user_id, status, api_base_used, scenario_code, env_name_used, queued_at, completed_at)
       VALUES (?, ?, ?, 'COMPLETED', 'https://b.example', 'SALE_B', 'OTST_Env', datetime('now'), datetime('now'))`, [runB, companyId, userId]);
  run(`INSERT INTO runs (id, company_id, user_id, status, queued_at)
       VALUES (?, ?, ?, 'QUEUED', datetime('now'))`, [runQueued, companyId, userId]);
  run(`INSERT INTO runs (id, company_id, user_id, status, queued_at, completed_at)
       VALUES (?, ?, ?, 'COMPLETED', datetime('now'), datetime('now'))`, [runForeign, otherCompanyId, otherUserId]);

  // Encrypted results artifacts so compareRuns() can diff runA vs runB.
  // runB flips one assertion from pass→fail and adds a new one, so the diff
  // exercises several categories (UNCHANGED_PASS, PASSED_TO_FAILED, ADDED).
  seedResultsArtifact(runA, [
    { suiteName: 'Suite1', filename: 'req1.bru', tests: [
      { name: 'status 200', status: 'passed' },
      { name: 'has offer',  status: 'passed' },
    ] },
  ]);
  seedResultsArtifact(runB, [
    { suiteName: 'Suite1', filename: 'req1.bru', tests: [
      { name: 'status 200', status: 'passed' },
      { name: 'has offer',  status: 'failed', error: 'missing offer' },
      { name: 'new check',  status: 'passed' },
    ] },
  ]);

  // ── run_suites / run_requests / run_assertions / run_events for runA ────────
  // Used by POST /configured (structured report) and /requests/:id/messages.
  run(`INSERT INTO run_suites (run_id, company_id, scenario_name, suite_name, total, passed, failed)
       VALUES (?, ?, 'Sale Scenario', '01-Common', 2, 1, 1)`, [runA, companyId]);
  suiteId = get(`SELECT id FROM run_suites WHERE run_id = ? AND suite_name = '01-Common'`, [runA]).id;

  // A PASS request (with stored request/response bodies for the messages endpoint)…
  run(`INSERT INTO run_requests
       (suite_id, run_id, company_id, request_name, http_method, http_url, http_status, duration_ms, result, vendor_capability, context, request_headers, request_body, response_headers, response_body)
       VALUES (?, ?, ?, 'Get Offers', 'GET', 'https://a.example/offers', 200, 42, 'PASS', 'IMPLEMENTED', ?, ?, ?, ?, ?)`,
    [suiteId, runA, companyId, JSON.stringify({ mode: 'sale' }),
     JSON.stringify({ Accept: 'application/json' }), '{"q":1}',
     JSON.stringify({ 'Content-Type': 'application/json' }), '{"offers":[]}']);
  requestPassId = get(`SELECT id FROM run_requests WHERE run_id = ? AND request_name = 'Get Offers'`, [runA]).id;

  // …and a FAIL request (so capability matrix + chain navigation have >1 row).
  run(`INSERT INTO run_requests
       (suite_id, run_id, company_id, request_name, http_method, http_url, http_status, duration_ms, result, vendor_capability, context)
       VALUES (?, ?, ?, 'Book Offer', 'POST', 'https://a.example/bookings', 500, 88, 'FAIL', 'ERROR', NULL)`,
    [suiteId, runA, companyId]);
  const requestFailId = get(`SELECT id FROM run_requests WHERE run_id = ? AND request_name = 'Book Offer'`, [runA]).id;

  // Assertions: one passing (on the PASS request), one failing (on the FAIL request).
  run(`INSERT INTO run_assertions
       (request_id, suite_id, run_id, company_id, assertion_key, assertion_name, category, domain, severity, passed)
       VALUES (?, ?, ?, ?, 'Suite1|Get Offers|status 200', 'status is 200', 'http_status', 'offer', 'major', 1)`,
    [requestPassId, suiteId, runA, companyId]);
  run(`INSERT INTO run_assertions
       (request_id, suite_id, run_id, company_id, assertion_key, assertion_name, category, domain, severity, passed, error_msg)
       VALUES (?, ?, ?, ?, 'Suite1|Book Offer|status 201', 'status is 201', 'http_status', 'booking', 'critical', 0, 'got 500')`,
    [requestFailId, suiteId, runA, companyId]);

  // Events: a normal log tied to a surviving request + a scenario milestone.
  run(`INSERT INTO run_events (run_id, level, message, category, phase, suite_name, request_name, event_kind)
       VALUES (?, 'info', 'requesting offers', 'http', 'execution', '01-Common', 'Get Offers', 'log')`, [runA]);
  run(`INSERT INTO run_events (run_id, level, message, event_kind, scenario_name, attempt_index, attempt_total)
       VALUES (?, 'info', 'scenario starting', 'scenario_start', 'Sale Scenario', 1, 1)`, [runA]);
});

// ── Auth ────────────────────────────────────────────────────────────────────
describe('reports — auth', () => {
  test('401 on GET /templates without a token', async () => {
    const res = await request(app).get('/v1/reports/templates');
    expect(res.status).toBe(401);
  });

  test('401 on POST /compare without a token', async () => {
    const res = await request(app).post('/v1/reports/compare').send({ run_a_id: runA, run_b_id: runB });
    expect(res.status).toBe(401);
  });
});

// ── Templates CRUD ────────────────────────────────────────────────────────────
describe('reports — templates', () => {
  let templateId;

  test('GET /templates returns an array (initially without our template)', async () => {
    const res = await request(app).get('/v1/reports/templates').set('Authorization', `Bearer ${makeToken('company_user')}`);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.templates)).toBe(true);
    expect(res.body.templates.find(t => t.name === 'My Template')).toBeUndefined();
  });

  test('400 POST /templates without a name', async () => {
    const res = await request(app).post('/v1/reports/templates')
      .set('Authorization', `Bearer ${makeToken('company_user')}`)
      .send({ config: { status: 'failed' } });
    expect(res.status).toBe(400);
  });

  test('201 POST /templates creates a template', async () => {
    const res = await request(app).post('/v1/reports/templates')
      .set('Authorization', `Bearer ${makeToken('company_user')}`)
      .send({ name: 'My Template', config: { status: 'failed', domains: ['offer'] } });
    expect(res.status).toBe(201);
    expect(res.body.id).toBeTruthy();
    expect(res.body.name).toBe('My Template');
    expect(res.body.config.status).toBe('failed');
    templateId = res.body.id;
  });

  test('GET /templates now includes the created template (config parsed)', async () => {
    const res = await request(app).get('/v1/reports/templates').set('Authorization', `Bearer ${makeToken('company_user')}`);
    expect(res.status).toBe(200);
    const t = res.body.templates.find(x => x.id === templateId);
    expect(t).toBeTruthy();
    expect(t.config.status).toBe('failed');
    expect(t.created_by).toBe('user@reports-routes-test.com');
  });

  test('404 DELETE /templates/:id for an unknown id', async () => {
    const res = await request(app).delete(`/v1/reports/templates/${uuidv4()}`)
      .set('Authorization', `Bearer ${makeToken('company_user')}`);
    expect(res.status).toBe(404);
  });

  test('403 DELETE another user\'s template (non-platform)', async () => {
    const res = await request(app).delete(`/v1/reports/templates/${templateId}`)
      .set('Authorization', `Bearer ${makeToken('company_user', colleagueId)}`);
    expect(res.status).toBe(403);
  });

  test('200 DELETE own template', async () => {
    const res = await request(app).delete(`/v1/reports/templates/${templateId}`)
      .set('Authorization', `Bearer ${makeToken('company_user')}`);
    expect(res.status).toBe(200);
    expect(res.body.deleted).toBe(true);
  });
});

// ── Templates: who sees and deletes them ─────────────────────────────────────
// A template is its author's and, saved by a member, its company's. A platform
// role reads, writes and deletes its own only, whatever company it names.
describe('reports — templates across companies and roles', () => {
  const certifierId = uuidv4();
  const tmId = uuidv4();
  const asCertifier = () => `Bearer ${makeToken('certification_user', certifierId)}`;
  const asAdmin = () => `Bearer ${makeToken('administrator', adminId)}`;
  let otherCompanyTemplate;
  let ownCompanyTemplate;

  beforeAll(async () => {
    run(`INSERT OR IGNORE INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, 'certifier@reports-routes-test.com', 'x', 'certification_user')`, [certifierId, companyId]);
    run(`INSERT OR IGNORE INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, 'tm@reports-routes-test.com', 'x', 'test_manager')`, [tmId, companyId]);
    const other = await request(app).post('/v1/reports/templates')
      .set('Authorization', `Bearer ${makeToken('company_user', otherUserId, otherCompanyId)}`)
      .send({ name: 'Other company template', config: {} });
    otherCompanyTemplate = other.body.id;
    const own = await request(app).post('/v1/reports/templates')
      .set('Authorization', `Bearer ${makeToken('company_user')}`)
      .send({ name: 'Own company template', config: {} });
    ownCompanyTemplate = own.body.id;
  });

  afterAll(() => {
    run('DELETE FROM report_templates WHERE user_id IN (?, ?, ?)', [certifierId, adminId, tmId]);
    run('DELETE FROM users WHERE id IN (?, ?)', [certifierId, tmId]);
  });

  test.each([['certifier', asCertifier], ['administrator', asAdmin]])('a %s naming another company lists none of its templates', async (_who, auth) => {
    for (const q of ['', `?company_id=${otherCompanyId}`, `?company_id=${companyId}`]) {
      const res = await request(app).get(`/v1/reports/templates${q}`).set('Authorization', auth());
      expect(res.status).toBe(200);
      const ids = res.body.templates.map(t => t.id);
      expect(ids).not.toContain(otherCompanyTemplate);
      expect(ids).not.toContain(ownCompanyTemplate);
    }
  });

  test.each([['certifier', asCertifier], ['administrator', asAdmin]])('a %s cannot delete a company\'s template (404, kept)', async (_who, auth) => {
    const res = await request(app).delete(`/v1/reports/templates/${otherCompanyTemplate}?company_id=${otherCompanyId}`).set('Authorization', auth());
    expect(res.status).toBe(404);
    expect(get('SELECT id FROM report_templates WHERE id = ?', [otherCompanyTemplate])).toBeTruthy();
  });

  test('a certifier\'s template is its own: not shown to the company it named', async () => {
    const made = await request(app).post(`/v1/reports/templates?company_id=${companyId}`)
      .set('Authorization', asCertifier()).send({ name: 'Certifier template', config: {} });
    expect(made.status).toBe(201);
    expect(get('SELECT company_id FROM report_templates WHERE id = ?', [made.body.id]).company_id).toBeNull();
    const member = await request(app).get('/v1/reports/templates').set('Authorization', `Bearer ${makeToken('company_user')}`);
    expect(member.body.templates.map(t => t.id)).not.toContain(made.body.id);
    const mine = await request(app).get('/v1/reports/templates').set('Authorization', asCertifier());
    expect(mine.body.templates.map(t => t.id)).toContain(made.body.id);
  });

  test('a member of another company cannot see or delete it (404)', async () => {
    const list = await request(app).get('/v1/reports/templates').set('Authorization', `Bearer ${makeToken('company_user')}`);
    expect(list.body.templates.map(t => t.id)).not.toContain(otherCompanyTemplate);
    const res = await request(app).delete(`/v1/reports/templates/${otherCompanyTemplate}`).set('Authorization', `Bearer ${makeToken('company_user')}`);
    expect(res.status).toBe(404);
  });

  test('a Test Manager of the company deletes a colleague\'s template', async () => {
    const res = await request(app).delete(`/v1/reports/templates/${ownCompanyTemplate}`)
      .set('Authorization', `Bearer ${makeToken('test_manager', tmId)}`);
    expect(res.status).toBe(200);
    expect(get('SELECT id FROM report_templates WHERE id = ?', [ownCompanyTemplate])).toBeUndefined();
  });
});

// ── Trends ──────────────────────────────────────────────────────────────────
describe('reports — trends', () => {
  test('GET /trends/summary returns top_failures (includes the seeded failing assertion)', async () => {
    const res = await request(app).get('/v1/reports/trends/summary').set('Authorization', `Bearer ${makeToken('company_user')}`);
    expect(res.status).toBe(200);
    expect(res.body.company_id).toBe(companyId);
    expect(Array.isArray(res.body.top_failures)).toBe(true);
    const hit = res.body.top_failures.find(r => r.assertion_key === 'Suite1|Book Offer|status 201');
    expect(hit).toBeTruthy();
    expect(hit.fail_count).toBeGreaterThanOrEqual(1);
  });

  test('400 GET /trends without assertion_key', async () => {
    const res = await request(app).get('/v1/reports/trends').set('Authorization', `Bearer ${makeToken('company_user')}`);
    expect(res.status).toBe(400);
  });

  test('GET /trends returns points for a known assertion_key', async () => {
    const res = await request(app)
      .get('/v1/reports/trends?assertion_key=Suite1%7CBook%20Offer%7Cstatus%20201')
      .set('Authorization', `Bearer ${makeToken('company_user')}`);
    expect(res.status).toBe(200);
    expect(res.body.assertion_key).toBe('Suite1|Book Offer|status 201');
    expect(Array.isArray(res.body.points)).toBe(true);
    expect(res.body.points.length).toBeGreaterThanOrEqual(1);
    expect(res.body.points[0].passed).toBe(false);
    expect(res.body.points[0].severity).toBe('critical');
  });

  // S4 (v1.11.194). Both trends queries scope on a caller-supplied
  // x-company-id and previously ran it for any role. /trends returns
  // error_msg — assertion text from the tenant's run — so this is disclosure,
  // not just an aggregate count.
  const KEY = 'Suite1|Book Offer|status 201';
  const ENC_KEY = 'Suite1%7CBook%20Offer%7Cstatus%20201';

  test('a platform administrator gets no trend data for a company it names', async () => {
    const token = makeToken('administrator', adminId);
    const summary = await request(app).get('/v1/reports/trends/summary')
      .set('Authorization', `Bearer ${token}`).set('x-company-id', companyId);
    expect(summary.status).toBe(200);
    expect(summary.body.top_failures).toEqual([]);

    const points = await request(app).get(`/v1/reports/trends?assertion_key=${ENC_KEY}`)
      .set('Authorization', `Bearer ${token}`).set('x-company-id', companyId);
    expect(points.status).toBe(200);
    expect(points.body.points).toEqual([]);
  });

  test('a certifier sees trend data only from runs shared with it', async () => {
    const token = makeToken('certification_user', certId);
    const before = await request(app).get(`/v1/reports/trends?assertion_key=${ENC_KEY}`)
      .set('Authorization', `Bearer ${token}`).set('x-company-id', companyId);
    expect(before.status).toBe(200);
    expect(before.body.points).toEqual([]);

    run("UPDATE runs SET shared_with_certifier_at = datetime('now') WHERE id = ?", [runA]);
    try {
      const after = await request(app).get(`/v1/reports/trends?assertion_key=${ENC_KEY}`)
        .set('Authorization', `Bearer ${token}`).set('x-company-id', companyId);
      expect(after.status).toBe(200);
      expect(after.body.points.length).toBeGreaterThanOrEqual(1);

      const summary = await request(app).get('/v1/reports/trends/summary')
        .set('Authorization', `Bearer ${token}`).set('x-company-id', companyId);
      expect(summary.body.top_failures.some(r => r.assertion_key === KEY)).toBe(true);
    } finally {
      run('UPDATE runs SET shared_with_certifier_at = NULL WHERE id = ?', [runA]);
    }
  });
});

// ── Compare ─────────────────────────────────────────────────────────────────
describe('reports — POST /compare', () => {
  test('400 when run ids are missing', async () => {
    const res = await request(app).post('/v1/reports/compare')
      .set('Authorization', `Bearer ${makeToken('company_user')}`).send({});
    expect(res.status).toBe(400);
  });

  test('400 when run_a_id === run_b_id', async () => {
    const res = await request(app).post('/v1/reports/compare')
      .set('Authorization', `Bearer ${makeToken('company_user')}`)
      .send({ run_a_id: runA, run_b_id: runA });
    expect(res.status).toBe(400);
  });

  test('404 when run A does not exist', async () => {
    const res = await request(app).post('/v1/reports/compare')
      .set('Authorization', `Bearer ${makeToken('company_user')}`)
      .send({ run_a_id: uuidv4(), run_b_id: runB });
    expect(res.status).toBe(404);
  });

  test('409 when a run is not COMPLETED', async () => {
    const res = await request(app).post('/v1/reports/compare')
      .set('Authorization', `Bearer ${makeToken('company_user')}`)
      .send({ run_a_id: runA, run_b_id: runQueued });
    expect(res.status).toBe(409);
  });

  test('404 cross-tenant: cannot compare a foreign run', async () => {
    // runForeign belongs to otherCompanyId; scoped query returns nothing → 404.
    const res = await request(app).post('/v1/reports/compare')
      .set('Authorization', `Bearer ${makeToken('company_user')}`)
      .send({ run_a_id: runA, run_b_id: runForeign });
    expect(res.status).toBe(404);
  });

  let comparisonId;

  test('201 computes + stores a diff for two COMPLETED runs', async () => {
    const res = await request(app).post('/v1/reports/compare')
      .set('Authorization', `Bearer ${makeToken('company_user')}`)
      .send({ run_a_id: runA, run_b_id: runB });
    expect(res.status).toBe(201);
    expect(res.body.id).toBeTruthy();
    expect(res.body.cached).toBe(false);
    expect(res.body.summary).toBeTruthy();
    // runB dropped one assertion pass→fail and added one.
    expect(res.body.summary.passed_to_failed).toBeGreaterThanOrEqual(1);
    expect(res.body.summary.added).toBeGreaterThanOrEqual(1);
    expect(Array.isArray(res.body.items)).toBe(true);
    comparisonId = res.body.id;
  });

  test('200 second compare returns the cached snapshot', async () => {
    const res = await request(app).post('/v1/reports/compare')
      .set('Authorization', `Bearer ${makeToken('company_user')}`)
      .send({ run_a_id: runA, run_b_id: runB });
    expect(res.status).toBe(200);
    expect(res.body.cached).toBe(true);
    expect(res.body.id).toBe(comparisonId);
  });

  // S4 (v1.11.194). The platform branch read either run by id, and the company
  // check underneath defaulted targetCompanyId to run A's own company — so it
  // could never fail for a platform caller. Both roles now get 404: existence
  // is not disclosed.
  test('404 for a platform administrator naming the company', async () => {
    const res = await request(app).post('/v1/reports/compare')
      .set('Authorization', `Bearer ${makeToken('administrator', adminId)}`)
      .set('x-company-id', companyId)
      .send({ run_a_id: runA, run_b_id: runB });
    expect(res.status).toBe(404);
  });

  test('404 for a certifier while the runs are unshared', async () => {
    const res = await request(app).post('/v1/reports/compare')
      .set('Authorization', `Bearer ${makeToken('certification_user', certId)}`)
      .set('x-company-id', companyId)
      .send({ run_a_id: runA, run_b_id: runB });
    expect(res.status).toBe(404);
  });

  // #221: the results files are read off the thread, a part at a time, so
  // other requests are served while a comparison is made. What was checked
  // before the reading is checked again after it. The pair is B then A: one
  // that is not stored yet.
  describe('what was true before the files were read is asked again', () => {
    const storedFor = (a, b) => all('SELECT id FROM report_comparisons WHERE company_id = ? AND run_a_id = ? AND run_b_id = ?', [companyId, a, b]);
    // Runs `during` once, when the first results file is opened.
    function whileReading(during) {
      const realOpen = fs.promises.open;
      let done = false;
      return jest.spyOn(fs.promises, 'open').mockImplementation((...args) => {
        if (!done && String(args[0]).endsWith('.bru_results.json')) {
          done = true;
          during();
        }
        return realOpen.apply(fs.promises, args);
      });
    }
    afterEach(() => jest.restoreAllMocks());

    test('a run the caller may no longer read: 404, and nothing is stored', async () => {
      const open = whileReading(() => run('UPDATE runs SET company_id = ? WHERE id = ?', [otherCompanyId, runA]));
      try {
        const res = await request(app).post('/v1/reports/compare')
          .set('Authorization', `Bearer ${makeToken('company_user')}`)
          .send({ run_a_id: runB, run_b_id: runA });
        expect(open).toHaveBeenCalled();
        expect(res.status).toBe(404);
        expect(res.body.title).toBe('Run B not found.');
        expect(res.body.summary).toBeUndefined();
        expect(storedFor(runB, runA)).toEqual([]);
      } finally {
        run('UPDATE runs SET company_id = ? WHERE id = ?', [companyId, runA]);
      }
    });

    test('and so for the first run of the two', async () => {
      whileReading(() => run('UPDATE runs SET company_id = ? WHERE id = ?', [otherCompanyId, runB]));
      try {
        const res = await request(app).post('/v1/reports/compare')
          .set('Authorization', `Bearer ${makeToken('company_user')}`)
          .send({ run_a_id: runB, run_b_id: runA });
        expect(res.status).toBe(404);
        expect(res.body.title).toBe('Run A not found.');
        expect(storedFor(runB, runA)).toEqual([]);
      } finally {
        run('UPDATE runs SET company_id = ? WHERE id = ?', [companyId, runB]);
      }
    });

    test('a comparison another request stored meanwhile is the one answered: the pair is stored once', async () => {
      const other = uuidv4();
      whileReading(() => run(
        'INSERT INTO report_comparisons (id, company_id, run_a_id, run_b_id, diff_json) VALUES (?, ?, ?, ?, ?)',
        [other, companyId, runB, runA, JSON.stringify({ summary: { total: 0 }, items: [] })]
      ));
      try {
        const res = await request(app).post('/v1/reports/compare')
          .set('Authorization', `Bearer ${makeToken('company_user')}`)
          .send({ run_a_id: runB, run_b_id: runA });
        expect(res.status).toBe(200);
        expect(res.body.cached).toBe(true);
        expect(res.body.id).toBe(other);
        expect(storedFor(runB, runA)).toEqual([{ id: other }]);
      } finally {
        run('DELETE FROM report_comparisons WHERE id = ?', [other]);
      }
    });

    test('results larger than what is parsed in one piece are not compared: 422, and the answer says which run', async () => {
      const large = uuidv4();
      run(`INSERT INTO runs (id, company_id, user_id, status, queued_at, completed_at) VALUES (?, ?, ?, 'COMPLETED', datetime('now'), datetime('now'))`, [large, companyId, userId]);
      seedResultsArtifact(large, []);
      // A file of that length without its bytes: its size is all that is looked at.
      fs.truncateSync(path.join(ARTIFACTS_DIR, large, '.bru_results.json'), 16 * 1024 * 1024 + 35);
      try {
        const res = await request(app).post('/v1/reports/compare')
          .set('Authorization', `Bearer ${makeToken('company_user')}`)
          .send({ run_a_id: runA, run_b_id: large });
        expect(res.status).toBe(422);
        expect(res.body.detail).toBe(`The results of run ${large} hold more than 16 MB: results that large are not compared.`);
        expect(storedFor(runA, large)).toEqual([]);
      } finally {
        run('DELETE FROM runs WHERE id = ?', [large]);
      }
    });
  });
});

// ── Comparisons listing / retrieval ───────────────────────────────────────────
describe('reports — comparisons', () => {
  test('GET /comparisons lists the stored comparison', async () => {
    const res = await request(app).get('/v1/reports/comparisons').set('Authorization', `Bearer ${makeToken('company_user')}`);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.comparisons)).toBe(true);
    const hit = res.body.comparisons.find(c => c.run_a_id === runA && c.run_b_id === runB);
    expect(hit).toBeTruthy();
  });

  // S4 (v1.11.194). Was "lists across companies" and asserted only that the
  // body was an array — so it stayed green while the endpoint handed an
  // administrator every tenant's comparison metadata. Issue #60 makes that an
  // empty list; the assertion now pins the count, not just the type.
  test('GET /comparisons returns nothing for a platform administrator', async () => {
    const res = await request(app).get('/v1/reports/comparisons').set('Authorization', `Bearer ${makeToken('administrator', adminId)}`);
    expect(res.status).toBe(200);
    expect(res.body.comparisons).toEqual([]);
  });

  test('GET /comparisons lists a comparison to a certifier naming the company only once both runs are shared', async () => {
    const token = makeToken('certification_user', certId);
    const listed = async () => (await request(app).get(`/v1/reports/comparisons?company_id=${companyId}`)
      .set('Authorization', `Bearer ${token}`)).body.comparisons.some(c => c.run_a_id === runA && c.run_b_id === runB);
    expect(await listed()).toBe(false);
    run("UPDATE runs SET shared_with_certifier_at = datetime('now') WHERE id = ?", [runA]);
    try {
      expect(await listed()).toBe(false);
      run("UPDATE runs SET shared_with_certifier_at = datetime('now') WHERE id = ?", [runB]);
      expect(await listed()).toBe(true);
    } finally {
      run('UPDATE runs SET shared_with_certifier_at = NULL WHERE id IN (?, ?)', [runA, runB]);
    }
  });

  test('GET /comparisons/:id is 404 for a certifier until both runs are shared', async () => {
    const list = await request(app).get('/v1/reports/comparisons').set('Authorization', `Bearer ${makeToken('company_user')}`);
    const id = list.body.comparisons.find(c => c.run_a_id === runA && c.run_b_id === runB).id;
    const token = makeToken('certification_user', certId);

    const before = await request(app).get(`/v1/reports/comparisons/${id}`).set('Authorization', `Bearer ${token}`);
    expect(before.status).toBe(404);

    // Sharing only run A is not enough — the diff discloses both sides.
    run("UPDATE runs SET shared_with_certifier_at = datetime('now') WHERE id = ?", [runA]);
    try {
      const half = await request(app).get(`/v1/reports/comparisons/${id}`).set('Authorization', `Bearer ${token}`);
      expect(half.status).toBe(404);

      run("UPDATE runs SET shared_with_certifier_at = datetime('now') WHERE id = ?", [runB]);
      const after = await request(app).get(`/v1/reports/comparisons/${id}`).set('Authorization', `Bearer ${token}`);
      expect(after.status).toBe(200);
      expect(after.body.run_a.id).toBe(runA);
      expect(Object.keys(after.body.run_a).sort()).toEqual(['api_base_used', 'id', 'queued_at', 'shared_with_certifier_at', 'status']);
    } finally {
      run('UPDATE runs SET shared_with_certifier_at = NULL WHERE id IN (?, ?)', [runA, runB]);
    }
  });

  test('404 GET /comparisons/:id for an unknown id', async () => {
    const res = await request(app).get(`/v1/reports/comparisons/${uuidv4()}`).set('Authorization', `Bearer ${makeToken('company_user')}`);
    expect(res.status).toBe(404);
  });

  test('GET /comparisons/:id returns the stored diff with run metadata', async () => {
    // Fetch the id via the list first.
    const list = await request(app).get('/v1/reports/comparisons').set('Authorization', `Bearer ${makeToken('company_user')}`);
    const id = list.body.comparisons.find(c => c.run_a_id === runA && c.run_b_id === runB).id;

    const res = await request(app).get(`/v1/reports/comparisons/${id}`).set('Authorization', `Bearer ${makeToken('company_user')}`);
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(id);
    expect(res.body.run_a.id).toBe(runA);
    expect(res.body.run_b.id).toBe(runB);
    expect(res.body.summary).toBeTruthy();
  });
});

// ── Configured report builder ─────────────────────────────────────────────────
describe('reports — POST /configured', () => {
  test('400 when run_ids is missing / not an array', async () => {
    const res = await request(app).post('/v1/reports/configured')
      .set('Authorization', `Bearer ${makeToken('company_user')}`).send({});
    expect(res.status).toBe(400);
  });

  // #1242: the report is built in one piece, so the number of runs it reads is stated.
  describe('a report reads a stated number of runs (#1242)', () => {
    const { MAX_CONFIGURED_RUNS } = require('../../src/api/routes/reports');
    const ask = run_ids => request(app).post('/v1/reports/configured')
      .set('Authorization', `Bearer ${makeToken('company_user')}`).send({ run_ids });

    test('the maximum is 50, and the OpenAPI document gives it', () => {
      expect(MAX_CONFIGURED_RUNS).toBe(50);
      const route = require('../../src/api/openapi').paths['/v1/reports/configured'].post;
      expect(route.description).toContain(`run_ids names ${MAX_CONFIGURED_RUNS} runs at most`);
      expect(route.responses[400].description).toContain(`more than ${MAX_CONFIGURED_RUNS} of them`);
    });

    test('one run more than the maximum is 400, and the answer names the maximum', async () => {
      const res = await ask(new Array(MAX_CONFIGURED_RUNS + 1).fill(runA));
      expect(res.status).toBe(400);
      expect(res.body.status).toBe(400);
      expect(res.body.detail).toBe(`run_ids names ${MAX_CONFIGURED_RUNS + 1} runs: a report reads ${MAX_CONFIGURED_RUNS} at most.`);
      expect(res.body.max_run_ids).toBe(MAX_CONFIGURED_RUNS);
      expect(res.body.assertions).toBeUndefined();
    });

    test('the maximum is refused before any run is looked up', async () => {
      // Runs of another company would answer 403 with their ids: over the maximum, none is read.
      const res = await ask(new Array(MAX_CONFIGURED_RUNS + 1).fill(runForeign));
      expect(res.status).toBe(400);
      expect(res.body.foreign_run_ids).toBeUndefined();
    });

    test('the maximum itself is answered', async () => {
      const res = await ask(new Array(MAX_CONFIGURED_RUNS).fill(runA));
      expect(res.status).toBe(200);
      expect(res.body.run_ids).toHaveLength(MAX_CONFIGURED_RUNS);
      expect(res.body.summary.total).toBe(2);
    });
  });

  test('403 when a run_id belongs to another company (non-platform)', async () => {
    const res = await request(app).post('/v1/reports/configured')
      .set('Authorization', `Bearer ${makeToken('company_user')}`)
      .send({ run_ids: [runForeign] });
    expect(res.status).toBe(403);
    expect(res.body.foreign_run_ids).toContain(runForeign);
  });

  test('200 builds a structured report for a seeded run', async () => {
    const res = await request(app).post('/v1/reports/configured')
      .set('Authorization', `Bearer ${makeToken('company_user')}`)
      .send({ run_ids: [runA], title: 'My Conformance Report' });
    expect(res.status).toBe(200);
    expect(res.body.title).toBe('My Conformance Report');
    expect(res.body.run_ids).toEqual([runA]);

    // Summary: 2 assertions seeded (1 pass, 1 fail).
    expect(res.body.summary.total).toBe(2);
    expect(res.body.summary.passed).toBe(1);
    expect(res.body.summary.failed).toBe(1);

    // Grouped rollups.
    expect(Array.isArray(res.body.by_domain)).toBe(true);
    expect(res.body.by_domain.find(d => d.domain === 'booking')).toBeTruthy();
    expect(Array.isArray(res.body.by_category)).toBe(true);

    // Suites → requests hierarchy.
    expect(res.body.suites.length).toBe(1);
    const suite = res.body.suites[0];
    expect(suite.suite_name).toBe('01-Common');
    expect(suite.requests.length).toBe(2);

    // Events: normal log (surviving request) + scenario milestone both survive.
    expect(Array.isArray(res.body.events)).toBe(true);
    expect(res.body.events.some(e => e.event_kind === 'scenario_start')).toBe(true);

    // Capability matrix built directly from run_requests (2 endpoints).
    expect(Array.isArray(res.body.capability_matrix)).toBe(true);
    expect(res.body.capability_matrix.length).toBe(2);

    // Raw assertions list.
    expect(res.body.assertions.length).toBe(2);
  });

  test('200 with status=passed filter returns only passing assertions', async () => {
    const res = await request(app).post('/v1/reports/configured')
      .set('Authorization', `Bearer ${makeToken('company_user')}`)
      .send({ run_ids: [runA], filters: { status: 'passed', domains: ['offer'], categories: ['http_status'], severities: ['major'] } });
    expect(res.status).toBe(200);
    expect(res.body.summary.total).toBe(1);
    expect(res.body.summary.passed).toBe(1);
    expect(res.body.summary.failed).toBe(0);
  });

  // S4 (v1.11.194). These three replace a test that asserted the opposite —
  // "200 for a platform admin ... (skips ownership pre-check)" — which encoded
  // the bypass as intended behaviour. Platform roles no longer skip the run
  // gate: an administrator has no test-data read at all (issue #60), and a
  // certifier sees a run only once the test_manager has shared it.
  test('403 for a platform administrator — issue #60 removes admin test-data reads', async () => {
    const res = await request(app).post('/v1/reports/configured')
      .set('Authorization', `Bearer ${makeToken('administrator', adminId)}`)
      .set('x-company-id', companyId)
      .send({ run_ids: [runA], filters: { status: 'failed' } });
    expect(res.status).toBe(403);
    expect(res.body.foreign_run_ids).toContain(runA);
  });

  test('403 for a certifier while the run is unshared', async () => {
    const res = await request(app).post('/v1/reports/configured')
      .set('Authorization', `Bearer ${makeToken('certification_user', certId)}`)
      .set('x-company-id', companyId)
      .send({ run_ids: [runA], filters: { status: 'failed' } });
    expect(res.status).toBe(403);
    expect(res.body.foreign_run_ids).toContain(runA);
  });

  test('200 for a certifier once the test_manager shares the run', async () => {
    run(`UPDATE runs SET shared_with_certifier_at = datetime('now') WHERE id = ?`, [runA]);
    try {
      const res = await request(app).post('/v1/reports/configured')
        .set('Authorization', `Bearer ${makeToken('certification_user', certId)}`)
        .set('x-company-id', companyId)
        .send({ run_ids: [runA], filters: { status: 'failed' } });
      expect(res.status).toBe(200);
      expect(res.body.summary.failed).toBe(1);
    } finally {
      run(`UPDATE runs SET shared_with_certifier_at = NULL WHERE id = ?`, [runA]);
    }
  });

  // V11b: run_events.message is encrypted at rest from migration 19 onward.
  // This path returned it without colDecrypt, so Report Builder rendered every
  // log line of a post-migration run as ciphertext.
  test('log lines are decrypted, not returned as ciphertext', async () => {
    const secret = 'offer request failed with 500';
    run(`INSERT INTO run_events (run_id, level, message, category, phase, suite_name, request_name, event_kind)
         VALUES (?, 'error', ?, 'http', 'execution', '01-Common', 'Get Offers', 'log')`,
    [runA, colEncrypt(secret)]);
    try {
      const res = await request(app).post('/v1/reports/configured')
        .set('Authorization', `Bearer ${makeToken('company_user')}`)
        .send({ run_ids: [runA], filters: {} });
      expect(res.status).toBe(200);
      const messages = (res.body.events || []).map(e => e.message);
      expect(messages).toContain(secret);
      expect(messages.some(m => String(m || '').startsWith('enc:'))).toBe(false);
    } finally {
      run(`DELETE FROM run_events WHERE run_id = ? AND level = 'error'`, [runA]);
    }
  });
});

// #227 part 3: the offer request options report, read back from the log lines
// the runner files under category 'offer_options'.
describe('reports — POST /configured, offer request options', () => {
  test('a run that ran the discovery gets its report; others none', async () => {
    const lines = [
      '[INFO] 🧭 Offer request options (#227) — OSDM 3.8.0, budget 30 request(s), 4 used, seed 7.',
      '[INFO] 🧭 Phase 1, mandatory members only: answered — 3 offer(s)',
      '[INFO] 🧭   promotionCodes [declared] = [{"code":"SIM-PROMO-10"}] (declared): HTTP 200, accepted',
      '[INFO] 🧭   embed: HTTP 500, error — Internal error',
    ];
    for (const line of lines) {
      run(`INSERT INTO run_events (run_id, level, message, category, event_kind) VALUES (?, 'info', ?, 'offer_options', 'log')`, [runA, colEncrypt(line)]);
    }
    try {
      const res = await request(app).post('/v1/reports/configured')
        .set('Authorization', `Bearer ${makeToken('company_user')}`)
        .send({ run_ids: [runA], filters: {} });
      expect(res.status).toBe(200);
      expect(res.body.offer_options).toHaveLength(1);
      const [entry] = res.body.offer_options;
      expect(entry.run_id).toBe(runA);
      expect(entry.counts).toEqual({ accepted: 1, error: 1 });
      expect(entry.report.options[0]).toMatchObject({ option: 'promotionCodes', declared: true, status: 200, source: 'declared', result: 'accepted' });
      expect(entry.report.options[1]).toMatchObject({ option: 'embed', status: 500, result: 'error', message: 'Internal error' });
    } finally {
      run(`DELETE FROM run_events WHERE run_id = ? AND category = 'offer_options'`, [runA]);
    }
    const none = await request(app).post('/v1/reports/configured')
      .set('Authorization', `Bearer ${makeToken('company_user')}`)
      .send({ run_ids: [runA], filters: {} });
    expect(none.body.offer_options).toEqual([]);
  });
});

// ── Request messages ──────────────────────────────────────────────────────────
describe('reports — GET /requests/:id/messages', () => {
  test('400 for a non-numeric request id', async () => {
    const res = await request(app).get('/v1/reports/requests/not-a-number/messages')
      .set('Authorization', `Bearer ${makeToken('company_user')}`);
    expect(res.status).toBe(400);
  });

  test('404 for an unknown numeric request id', async () => {
    const res = await request(app).get('/v1/reports/requests/999999999/messages')
      .set('Authorization', `Bearer ${makeToken('company_user')}`);
    expect(res.status).toBe(404);
  });

  test('200 returns the raw exchange + chain navigation for a seeded request', async () => {
    const res = await request(app).get(`/v1/reports/requests/${requestPassId}/messages`)
      .set('Authorization', `Bearer ${makeToken('company_user')}`);
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(requestPassId);
    expect(res.body.request_name).toBe('Get Offers');
    expect(res.body.suite_name).toBe('01-Common');
    expect(res.body.http_method).toBe('GET');
    expect(res.body.req_body).toBe('{"q":1}');
    expect(res.body.resp_body).toBe('{"offers":[]}');
    expect(res.body.req_headers).toEqual({ Accept: 'application/json' });
    // Book Offer was inserted after Get Offers → it's the next id in the chain.
    expect(res.body.next_id).toBeTruthy();
    expect(res.body.total).toBeGreaterThanOrEqual(2);
  });

  test('200 with failed_only=true narrows the chain', async () => {
    const res = await request(app).get(`/v1/reports/requests/${requestPassId}/messages?failed_only=true`)
      .set('Authorization', `Bearer ${makeToken('company_user')}`);
    expect(res.status).toBe(200);
    expect(res.body.failed_only).toBe(true);
  });

  // S1 (v1.11.194). Was asserted as 403 — which itself confirmed the request
  // exists. The gate now answers 404 for anything the caller may not see, so a
  // foreign tenant cannot enumerate request ids by reading the status code.
  test('404 when a user from another company requests it', async () => {
    const res = await request(app).get(`/v1/reports/requests/${requestPassId}/messages`)
      .set('Authorization', `Bearer ${makeToken('company_user', otherUserId, otherCompanyId)}`);
    expect(res.status).toBe(404);
  });

  test('404 for a platform administrator — issue #60 removes admin test-data reads', async () => {
    const res = await request(app).get(`/v1/reports/requests/${requestPassId}/messages`)
      .set('Authorization', `Bearer ${makeToken('administrator', adminId)}`)
      .set('x-company-id', companyId);
    expect(res.status).toBe(404);
  });

  test('404 for a certifier while unshared, 200 once the run is shared', async () => {
    const token = makeToken('certification_user', certId);
    const before = await request(app).get(`/v1/reports/requests/${requestPassId}/messages`)
      .set('Authorization', `Bearer ${token}`)
      .set('x-company-id', companyId);
    expect(before.status).toBe(404);

    run("UPDATE runs SET shared_with_certifier_at = datetime('now') WHERE id = ?", [runA]);
    try {
      const after = await request(app).get(`/v1/reports/requests/${requestPassId}/messages`)
        .set('Authorization', `Bearer ${token}`)
        .set('x-company-id', companyId);
      expect(after.status).toBe(200);
      expect(after.body.id).toBe(requestPassId);
    } finally {
      run('UPDATE runs SET shared_with_certifier_at = NULL WHERE id = ?', [runA]);
    }
  });
});

// ── Cleanup ───────────────────────────────────────────────────────────────────
afterAll(() => {
  const safe = (sql, p) => { try { run(sql, p); } catch (_) { /* ignore */ } };
  const bothCompanies = [companyId, otherCompanyId];
  safe('DELETE FROM report_comparisons WHERE company_id IN (?, ?)', bothCompanies);
  safe('DELETE FROM report_templates   WHERE company_id IN (?, ?)', bothCompanies);
  safe('DELETE FROM run_assertions WHERE company_id IN (?, ?)', bothCompanies);
  safe('DELETE FROM run_events     WHERE run_id IN (SELECT id FROM runs WHERE company_id IN (?, ?))', bothCompanies);
  safe('DELETE FROM run_requests   WHERE company_id IN (?, ?)', bothCompanies);
  safe('DELETE FROM run_suites     WHERE company_id IN (?, ?)', bothCompanies);
  safe('DELETE FROM run_artifacts  WHERE run_id IN (SELECT id FROM runs WHERE company_id IN (?, ?))', bothCompanies);
  safe('DELETE FROM runs           WHERE company_id IN (?, ?)', bothCompanies);
  safe('DELETE FROM users          WHERE company_id IN (?, ?)', bothCompanies);
  safe('DELETE FROM companies      WHERE id IN (?, ?)', bothCompanies);
  dirsToClean.forEach(d => { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) { /* ignore */ } });
});
