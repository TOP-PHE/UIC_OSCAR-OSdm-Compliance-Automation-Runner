// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * company-test-framework-routes.test.js — Integration tests for the test
 * framework configuration routes (/v1/company/test-framework, Wizard Step 1).
 *
 * Covers:
 *   - Auth + role gating: 401 without a token; 403 for administrator + certifier
 *     on both read and write; test framework is test data (issue #60), so it is
 *     tester-readable but test_manager-write only.
 *   - GET returns 404 when nothing is configured; 200 with the decrypted config
 *     once a framework exists (config is encrypted at rest via colEncrypt).
 *   - PUT create → GET round-trip; PUT accepts both { config: {...} } and a bare
 *     config object; PUT update overwrites the previous config.
 *   - DELETE removes the framework (test_manager only; 403 for a tester).
 *   - The lazy salesFlows migration path on GET (applyFrameworkMigration) —
 *     an un-stamped config gets stamped with _salesFlowsMigratedAt on read.
 */

process.env.JWT_SECRET = 'test-jwt-secret-for-tf-routes';

const jwt     = require('jsonwebtoken');
const fs      = require('node:fs');
const os      = require('node:os');
const path    = require('node:path');
const { randomUUID: uuidv4 } = require('node:crypto');
const request = require('supertest');
const { buildAppWithRoute } = require('../helpers/test-app');
const { run, colEncrypt } = require('../../src/db/db');
const { encryptBuffer } = require('../../src/utils/at-rest');

const app = buildAppWithRoute('/v1/company', '../../src/api/routes/company-test-framework');

// ── Seed data (unique uuids so this file never collides with other suites) ──────
const companyId = uuidv4();
const tmId       = uuidv4();
const testerId   = uuidv4();
const certId     = uuidv4();
const adminId    = uuidv4();

function makeToken(role, uid, cid = companyId) {
  return jwt.sign(
    { sub: uid, email: `${role}@tf-routes-test.com`, companyId: cid, role },
    process.env.JWT_SECRET,
    { algorithm: 'HS256', expiresIn: '1h' }
  );
}

beforeAll(() => {
  run(`INSERT OR IGNORE INTO companies (id, name, slug) VALUES (?, 'TF Route Test', ?)`, [companyId, `tf-route-test-${companyId}`]);
  run(`INSERT OR IGNORE INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, 'tm@tf-routes-test.com', 'x', 'test_manager')`, [tmId, companyId]);
  run(`INSERT OR IGNORE INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, 'tester@tf-routes-test.com', 'x', 'company_user')`, [testerId, companyId]);
  run(`INSERT OR IGNORE INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, 'cert@tf-routes-test.com', 'x', 'certification_user')`, [certId, companyId]);
  run(`INSERT OR IGNORE INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, 'admin@tf-routes-test.com', 'x', 'administrator')`, [adminId, companyId]);
});

// ── Auth + role gating ──────────────────────────────────────────────────────────
describe('test-framework — auth + role gating', () => {
  test('401 on GET without a token', async () => {
    const res = await request(app).get('/v1/company/test-framework');
    expect(res.status).toBe(401);
  });

  test('401 on PUT without a token', async () => {
    const res = await request(app).put('/v1/company/test-framework').send({ config: {} });
    expect(res.status).toBe(401);
  });

  test('403 on GET for certification_user (test data — no access)', async () => {
    const res = await request(app).get('/v1/company/test-framework')
      .set('Authorization', `Bearer ${makeToken('certification_user', certId)}`);
    expect(res.status).toBe(403);
  });

  test('403 on GET for administrator (test data — no access)', async () => {
    const res = await request(app).get('/v1/company/test-framework')
      .set('Authorization', `Bearer ${makeToken('administrator', adminId)}`);
    expect(res.status).toBe(403);
  });

  test('403 on PUT for certification_user (write is test_manager-only)', async () => {
    const res = await request(app).put('/v1/company/test-framework')
      .set('Authorization', `Bearer ${makeToken('certification_user', certId)}`)
      .send({ config: { hacked: true } });
    expect(res.status).toBe(403);
  });

  test('403 on PUT for administrator (write is test_manager-only)', async () => {
    const res = await request(app).put('/v1/company/test-framework')
      .set('Authorization', `Bearer ${makeToken('administrator', adminId)}`)
      .send({ config: { hacked: true } });
    expect(res.status).toBe(403);
  });

  test('403 on DELETE for a tester (write is test_manager-only)', async () => {
    const res = await request(app).delete('/v1/company/test-framework')
      .set('Authorization', `Bearer ${makeToken('company_user', testerId)}`);
    expect(res.status).toBe(403);
  });
});

// ── GET when nothing is configured ──────────────────────────────────────────────
describe('test-framework — GET with no config', () => {
  test('404 for a tester when no framework exists yet', async () => {
    const res = await request(app).get('/v1/company/test-framework')
      .set('Authorization', `Bearer ${makeToken('company_user', testerId)}`);
    expect(res.status).toBe(404);
    expect(res.body.title).toBe('Not Found');
  });
});

// ── PUT create / update + GET round-trip ────────────────────────────────────────
describe('test-framework — PUT create/update + GET', () => {
  test('200 test_manager creates a framework via { config: {...} }', async () => {
    const res = await request(app).put('/v1/company/test-framework')
      .set('Authorization', `Bearer ${makeToken('test_manager', tmId)}`)
      .send({ config: { profile: 'OTST', salesFlows: ['sale'], _salesFlowsMigratedAt: '2026-01-01T00:00:00.000Z' } });
    expect(res.status).toBe(200);
    expect(res.body.saved).toBe(true);
    expect(res.body.updated_at).toBeTruthy();
  });

  // #785: a version typed "3..0.5" went into every request of every run.
  test('400 for an OSDM version that is not one; 3.0.5 and 3.8 pass', async () => {
    const put = (osdmVersion) => request(app).put('/v1/company/test-framework')
      .set('Authorization', `Bearer ${makeToken('test_manager', tmId)}`)
      .send({ config: { profile: 'OTST', salesFlows: ['sale'], _salesFlowsMigratedAt: '2026-01-01T00:00:00.000Z', osdmVersion } });
    const bad = await put('3..0.5');
    expect(bad.status).toBe(400);
    expect(bad.body.detail).toContain('"3..0.5" is not a version');
    expect((await put('3.0.5')).status).toBe(200);
    expect((await put('3.8')).status).toBe(200);
  });

  // #1458: an overrule code is a word; the pages show it.
  test('400 for an overrule code that is not a word; standard and provider codes pass', async () => {
    const put = (iropsCodes) => request(app).put('/v1/company/test-framework')
      .set('Authorization', `Bearer ${makeToken('test_manager', tmId)}`)
      .send({ config: { profile: 'OTST', salesFlows: ['sale'], _salesFlowsMigratedAt: '2026-01-01T00:00:00.000Z', iropsCodes } });
    const bad = await put({ refund: ['PAYMENT_FAILURE', 'X</option><b>'], exchange: [] });
    expect(bad.status).toBe(400);
    expect(bad.body.detail).toContain('refund overrule code 2 is not a code');
    expect(bad.body.detail).not.toContain('<b>');
    expect((await put({ refund: 'DISRUPTION' })).status).toBe(400);
    expect((await put({ refund: ['PAYMENT_FAILURE', 'x_cze:STRIKE-1'], exchange: ['DISRUPTION'] })).status).toBe(200);
  });

  // #936: product-based, fare-based or both; never none.
  test('400 for distribution modes that are none or not modes; one or both pass, absent passes', async () => {
    const put = (distributionModes) => request(app).put('/v1/company/test-framework')
      .set('Authorization', `Bearer ${makeToken('test_manager', tmId)}`)
      .send({ config: { profile: 'OTST', salesFlows: ['sale'], _salesFlowsMigratedAt: '2026-01-01T00:00:00.000Z', distributionModes } });
    const empty = await put([]);
    expect(empty.status).toBe(400);
    expect(empty.body.detail).toContain('one or both');
    expect((await put(['PRODUCT', 'TICKET'])).body.detail).toContain('"TICKET", which is not a mode');
    expect((await put(['FARE'])).status).toBe(200);
    expect((await put(['PRODUCT', 'FARE'])).status).toBe(200);
    expect((await put(undefined)).status).toBe(200);
  });

  // #1524: the forms of direct booking (an OSDM proposal), a list of TRIP / NON_TRIP.
  test('400 for direct booking forms that are not a list of forms; a list or none passes', async () => {
    const put = (directBooking) => request(app).put('/v1/company/test-framework')
      .set('Authorization', `Bearer ${makeToken('test_manager', tmId)}`)
      .send({ config: { profile: 'OTST', salesFlows: ['sale'], _salesFlowsMigratedAt: '2026-01-01T00:00:00.000Z', directBooking } });
    expect((await put('TRIP')).body.detail).toContain('directBooking must be a list of forms');
    expect((await put(['TRIP', 'ZONE'])).body.detail).toContain('ZONE is not a form of direct booking');
    expect((await put(['TRIP', 'TRIP'])).status).toBe(400);
    expect((await put(['NON_TRIP', 'TRIP'])).status).toBe(200);
    expect((await put([])).status).toBe(200);
    expect((await put(undefined)).status).toBe(200);
  });

  // #1643: the regimes of a through ticket over several carriers, and whether the tags are sent back at booking.
  test('400 for through-ticket regimes that are not a list of regimes, or a switch that is no boolean; good ones are stored', async () => {
    const put = (extra) => request(app).put('/v1/company/test-framework')
      .set('Authorization', `Bearer ${makeToken('test_manager', tmId)}`)
      .send({ config: { profile: 'OTST', salesFlows: ['sale'], _salesFlowsMigratedAt: '2026-01-01T00:00:00.000Z', ...extra } });
    const stored = async () => (await request(app).get('/v1/company/test-framework').set('Authorization', `Bearer ${makeToken('test_manager', tmId)}`)).body.config;
    const before = await stored();
    const refused = async (extra, sentence) => {
      const res = await put(extra);
      expect([extra, res.status, res.body.detail]).toEqual([extra, 400, sentence]);
    };
    await refused({ throughTicketRegimes: 'EU_PRR' }, 'throughTicketRegimes must be a list of regimes (EU_PRR, CIT_AJC, RESPLUS).');
    await refused({ throughTicketRegimes: ['EU_PRR', 'CIV'] }, 'throughTicketRegimes: CIV is not a through-ticket regime (EU_PRR, CIT_AJC, RESPLUS).');
    await refused({ throughTicketRegimes: ['RESPLUS', 'RESPLUS'] }, 'throughTicketRegimes names a regime twice.');
    await refused({ throughTicketRegimes: ['RESPLUS'], throughTicketTagsAtBooking: 'yes' }, 'throughTicketTagsAtBooking must be true or false.');
    // A value with markup in it is answered as JSON text, cut short.
    const long = await put({ throughTicketRegimes: [`<b>${'x'.repeat(200)}`] });
    expect(long.status).toBe(400);
    expect(long.body.detail.length).toBeLessThan(140);
    // Nothing of a refused framework is stored.
    expect(await stored()).toEqual(before);

    expect((await put({ throughTicketRegimes: ['RESPLUS', 'EU_PRR'], throughTicketTagsAtBooking: true })).status).toBe(200);
    expect(await stored()).toMatchObject({ throughTicketRegimes: ['RESPLUS', 'EU_PRR'], throughTicketTagsAtBooking: true });
    expect((await put({ throughTicketRegimes: [] })).status).toBe(200);
    expect((await put({})).status).toBe(200);
    const after = await stored();
    expect([Object.hasOwn(after, 'throughTicketRegimes'), Object.hasOwn(after, 'throughTicketTagsAtBooking')]).toEqual([false, false]);
  });

  // #937: what a fare provider sells; a typo is refused, not read as "not declared".
  test('400 for fare declarations OSCAR does not know; known ones pass', async () => {
    const put = (fares) => request(app).put('/v1/company/test-framework')
      .set('Authorization', `Bearer ${makeToken('test_manager', tmId)}`)
      .send({ config: { profile: 'OTST', salesFlows: ['sale'], _salesFlowsMigratedAt: '2026-01-01T00:00:00.000Z', distributionModes: ['FARE'], fares } });
    expect((await put({ cluster: ['NON_FLEX'] })).body.detail).toContain('"cluster", which is not a fare declaration');
    expect((await put({ clusters: ['CHEAP'] })).status).toBe(400);
    expect((await put({ freeUnderAge: 0 })).body.detail).toContain('freeUnderAge must be a whole number');
    expect((await put({ clusters: ['NON_FLEX'], salesFlows: ['SALE', 'REFUND_FULL'], statedRefundFee: true, reservations: ['BICYCLE'], freeUnderAge: 6 })).status).toBe(200);
  });

  // #227 part 2: the offer request options settings and the provider's codes.
  test('400 for offer request options settings or codes that cannot be stored; good ones pass', async () => {
    const put = (extra) => request(app).put('/v1/company/test-framework')
      .set('Authorization', `Bearer ${makeToken('test_manager', tmId)}`)
      .send({ config: { profile: 'OTST', salesFlows: ['sale'], _salesFlowsMigratedAt: '2026-01-01T00:00:00.000Z', ...extra } });
    expect((await put({ offerOptionDiscovery: { maxRequests: 2 } })).body.detail).toContain('from 3 to 200');
    expect((await put({ offerOptionDiscovery: { budget: 30 } })).body.detail).toContain('"budget", which it does not know');
    expect((await put({ promotionCodes: [{ code: '{{access_token}}' }] })).body.detail).toContain('template');
    expect((await put({ offerOptionDiscovery: { maxRequests: 40, invalidValues: 'skip' }, corporateCodes: [{ code: 'ACME', issuer: 'urn:x:acme' }], promotionCodes: [] })).status).toBe(200);
  });

  // A run's copy takes values from the framework: "{{" is never stored there.
  test('400 for a framework holding "{{" anywhere but the trace state', async () => {
    const put = (extra) => request(app).put('/v1/company/test-framework')
      .set('Authorization', `Bearer ${makeToken('test_manager', tmId)}`)
      .send({ config: { profile: 'OTST', salesFlows: ['sale'], _salesFlowsMigratedAt: '2026-01-01T00:00:00.000Z', ...extra } });
    const refused = await put({ reductionCards: [{ code: '{{access_token}}', issuer: '1080' }] });
    expect(refused.status).toBe(400);
    expect(refused.body.detail).toContain('reductionCards[0].code');
    expect((await put({ products: [{ code: 'P1', name: '{{x}}' }] })).status).toBe(400);
    expect((await put({ reductionCards: [{ code: 'BC50', issuer: '1080' }] })).status).toBe(200);
  });

  // #1070: the W3C trace context; a tracestate W3C would refuse is never stored.
  test('400 for a trace context W3C would refuse; a good one is stored', async () => {
    const put = (traceContext) => request(app).put('/v1/company/test-framework')
      .set('Authorization', `Bearer ${makeToken('test_manager', tmId)}`)
      .send({ config: { profile: 'OTST', salesFlows: ['sale'], _salesFlowsMigratedAt: '2026-01-01T00:00:00.000Z', traceContext } });
    expect((await put({ tracestate: 'processid = {{uuid}}' })).body.detail).toContain('is not a tracestate key');
    expect((await put({ tracestate: 'processid={{access_token}}' })).body.detail).toContain('is not a value OSCAR fills in');
    expect((await put({ send: 'no' })).status).toBe(400);
    expect((await put({ sampled: false, tracestate: 'processid={{uuid}}' })).status).toBe(200);
    const stored = await request(app).get('/v1/company/test-framework').set('Authorization', `Bearer ${makeToken('test_manager', tmId)}`);
    expect(stored.body.config.traceContext).toEqual({ sampled: false, tracestate: 'processid={{uuid}}' });
    expect((await put(undefined)).status).toBe(200);
  });

  // #1625: the zone in which the provider counts its days, an IANA name.
  test('400 for a time zone that is not one; an IANA name is stored', async () => {
    const put = (timeZone) => request(app).put('/v1/company/test-framework')
      .set('Authorization', `Bearer ${makeToken('test_manager', tmId)}`)
      .send({ config: { profile: 'OTST', salesFlows: ['sale'], _salesFlowsMigratedAt: '2026-01-01T00:00:00.000Z', timeZone } });
    for (const wrong of ['+02:00', 'Mars/Olympus', '', 'Europe/Prague{{x}}', 2]) {
      const refused = await put(wrong);
      expect(refused.status).toBe(400);
      expect(refused.body.detail).toMatch(/is not a time zone|contains "\{\{"/);
    }
    expect((await put('Europe/Prague')).status).toBe(200);
    const stored = await request(app).get('/v1/company/test-framework').set('Authorization', `Bearer ${makeToken('test_manager', tmId)}`);
    expect(stored.body.config.timeZone).toBe('Europe/Prague');
    expect((await put(undefined)).status).toBe(200);
  });

  test('200 GET returns the decrypted config for a tester', async () => {
    const res = await request(app).get('/v1/company/test-framework')
      .set('Authorization', `Bearer ${makeToken('company_user', testerId)}`);
    expect(res.status).toBe(200);
    expect(res.body.id).toBeTruthy();
    expect(res.body.config.profile).toBe('OTST');
    expect(res.body.config.salesFlows).toEqual(['sale']);
    expect(res.body.created_at).toBeTruthy();
  });

  test('200 GET returns the same config for the test_manager', async () => {
    const res = await request(app).get('/v1/company/test-framework')
      .set('Authorization', `Bearer ${makeToken('test_manager', tmId)}`);
    expect(res.status).toBe(200);
    expect(res.body.config.profile).toBe('OTST');
  });

  test('200 PUT accepts a bare config object (no { config } wrapper) and overwrites', async () => {
    const res = await request(app).put('/v1/company/test-framework')
      .set('Authorization', `Bearer ${makeToken('test_manager', tmId)}`)
      .send({ profile: 'NHF', salesFlows: ['sale', 'refund'], _salesFlowsMigratedAt: '2026-01-01T00:00:00.000Z' });
    expect(res.status).toBe(200);
    expect(res.body.saved).toBe(true);

    const after = await request(app).get('/v1/company/test-framework')
      .set('Authorization', `Bearer ${makeToken('test_manager', tmId)}`);
    expect(after.status).toBe(200);
    // Update overwrote the previous config wholesale.
    expect(after.body.config.profile).toBe('NHF');
    expect(after.body.config.salesFlows).toEqual(['sale', 'refund']);
  });
});

// ── Lazy salesFlows migration on GET (applyFrameworkMigration) ──────────────────
describe('test-framework — lazy salesFlows migration on GET', () => {
  test('an un-stamped config gets stamped with _salesFlowsMigratedAt on read', async () => {
    // Write an encrypted framework row directly, WITHOUT the migration stamp,
    // to force the migration branch on the next GET.
    const legacy = colEncrypt(JSON.stringify({ profile: 'OTST', salesFlows: [] }));
    run(`UPDATE test_frameworks SET config = ? WHERE company_id = ?`, [legacy, companyId]);

    const res = await request(app).get('/v1/company/test-framework')
      .set('Authorization', `Bearer ${makeToken('test_manager', tmId)}`);
    expect(res.status).toBe(200);
    // The migration stamps the config so it runs only once per framework.
    expect(res.body.config._salesFlowsMigratedAt).toBeTruthy();
  });

  test('migration reads scenarios from the company datafile when present', async () => {
    // Point the company at a real encrypted datafile carrying scenarios, then
    // reset the framework to un-stamped so the migration reads + parses it.
    // Use mkdtempSync for a private (0700) temp dir — writing straight into
    // os.tmpdir() trips CodeQL's js/insecure-temporary-file.
    const dfDir  = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-df-'));
    const dfPath = path.join(dfDir, 'datafile.enc');
    const plain  = Buffer.from(JSON.stringify({ scenarios: [{ code: 'X', name: 'x' }] }), 'utf8');
    fs.writeFileSync(dfPath, encryptBuffer(plain));
    run(`UPDATE companies SET datafile_path = ? WHERE id = ?`, [dfPath, companyId]);

    const legacy = colEncrypt(JSON.stringify({ profile: 'OTST', salesFlows: [] }));
    run(`UPDATE test_frameworks SET config = ? WHERE company_id = ?`, [legacy, companyId]);

    const res = await request(app).get('/v1/company/test-framework')
      .set('Authorization', `Bearer ${makeToken('test_manager', tmId)}`);
    expect(res.status).toBe(200);
    expect(res.body.config._salesFlowsMigratedAt).toBeTruthy();

    fs.rmSync(dfDir, { recursive: true, force: true });
    run(`UPDATE companies SET datafile_path = NULL WHERE id = ?`, [companyId]);
  });
});

// ── DELETE ──────────────────────────────────────────────────────────────────────
describe('test-framework — DELETE', () => {
  test('200 test_manager deletes the framework, then GET is 404', async () => {
    const del = await request(app).delete('/v1/company/test-framework')
      .set('Authorization', `Bearer ${makeToken('test_manager', tmId)}`);
    expect(del.status).toBe(200);
    expect(del.body.deleted).toBe(true);

    const after = await request(app).get('/v1/company/test-framework')
      .set('Authorization', `Bearer ${makeToken('test_manager', tmId)}`);
    expect(after.status).toBe(404);
  });
});

// ── Cleanup ─────────────────────────────────────────────────────────────────────
afterAll(() => {
  const safeRun = (sql, params) => { try { run(sql, params); } catch (_) { /* ignore */ } };
  safeRun('DELETE FROM test_frameworks WHERE company_id = ?', [companyId]);
  safeRun('DELETE FROM auth_events WHERE company_id = ?', [companyId]);
  safeRun('DELETE FROM users WHERE company_id = ?', [companyId]);
  safeRun('DELETE FROM companies WHERE id = ?', [companyId]);
});
