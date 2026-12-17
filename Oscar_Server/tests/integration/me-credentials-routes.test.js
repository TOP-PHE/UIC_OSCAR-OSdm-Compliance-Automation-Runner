// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * me-credentials-routes.test.js — Integration tests for /v1/me/credentials
 *
 * Covers:
 *   - Authentication enforcement (401 without token)
 *   - GET  /v1/me/credentials   — returns sanitised credential profile (no secrets)
 *   - PATCH /v1/me/credentials  — validation + successful update + cache invalidation
 */

process.env.JWT_SECRET = 'test-jwt-secret-for-me-creds';

const jwt     = require('jsonwebtoken');
const { randomUUID: uuidv4 } = require('node:crypto');
const request = require('supertest');
const { buildAppWithRoute } = require('../helpers/test-app');
const { run, get } = require('../../src/db/db');

const app = buildAppWithRoute('/v1/me/credentials', '../../src/api/routes/me-credentials');

// ── Seed data ─────────────────────────────────────────────────────────────────
const companyId = uuidv4();
const userId    = uuidv4();

function makeToken(uid = userId, cid = companyId, role = 'company_user') {
  return jwt.sign(
    { sub: uid, email: 'tester@me-creds-test.com', companyId: cid, role },
    process.env.JWT_SECRET,
    { algorithm: 'HS256', expiresIn: '1h' }
  );
}

beforeAll(() => {
  run(`INSERT OR IGNORE INTO companies (id, name, slug) VALUES (?, 'Me Creds Co', 'me-creds-co')`, [companyId]);
  run(
    `INSERT OR IGNORE INTO users (id, company_id, email, password_hash, role)
     VALUES (?, ?, 'tester@me-creds-test.com', 'x', 'company_user')`,
    [userId, companyId]
  );
});

// ── Authentication guard ──────────────────────────────────────────────────────
describe('Authentication guard', () => {
  test('401 on GET without token', async () => {
    const res = await request(app).get('/v1/me/credentials');
    expect(res.status).toBe(401);
  });

  test('401 on PATCH without token', async () => {
    const res = await request(app)
      .patch('/v1/me/credentials')
      .send({ auth_mode: 'bearer' });
    expect(res.status).toBe(401);
  });
});

// ── GET /v1/me/credentials ────────────────────────────────────────────────────
describe('GET /v1/me/credentials', () => {
  test('200 returns sanitised credential profile', async () => {
    const token = makeToken();
    const res = await request(app)
      .get('/v1/me/credentials')
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    // Booleans for "is set?" — no raw secret values
    expect(typeof res.body.has_token).toBe('boolean');
    expect(typeof res.body.has_client_id).toBe('boolean');
    expect(typeof res.body.has_client_secret).toBe('boolean');
    expect(res.body.auth_mode).toBe('bearer');
    // Raw encrypted fields must NOT be present
    expect(res.body.access_token_enc).toBeUndefined();
    expect(res.body.client_secret_enc).toBeUndefined();
  });
});

// ── PATCH /v1/me/credentials ──────────────────────────────────────────────────
describe('PATCH /v1/me/credentials', () => {
  test('400 when no fields are provided', async () => {
    const token = makeToken();
    const res = await request(app)
      .patch('/v1/me/credentials')
      .set('Authorization', `Bearer ${token}`)
      .send({});
    expect(res.status).toBe(400);
    expect(res.body.detail).toMatch(/no fields/i);
  });

  test('400 when auth_mode is invalid', async () => {
    const token = makeToken();
    const res = await request(app)
      .patch('/v1/me/credentials')
      .set('Authorization', `Bearer ${token}`)
      .send({ auth_mode: 'unknown_mode' });
    expect(res.status).toBe(400);
    expect(res.body.detail).toMatch(/auth_mode/);
  });

  test('400 when oauth_profile is invalid', async () => {
    const token = makeToken();
    const res = await request(app)
      .patch('/v1/me/credentials')
      .set('Authorization', `Bearer ${token}`)
      .send({ oauth_profile: 'not_a_real_profile' });
    expect(res.status).toBe(400);
    expect(res.body.detail).toMatch(/oauth_profile/);
  });

  test('400 when oauth_custom_template is invalid JSON', async () => {
    const token = makeToken();
    const res = await request(app)
      .patch('/v1/me/credentials')
      .set('Authorization', `Bearer ${token}`)
      .send({ oauth_custom_template: 'not-json{' });
    expect(res.status).toBe(400);
    expect(res.body.detail).toMatch(/valid JSON/);
  });

  test('200 updates auth_mode successfully', async () => {
    const token = makeToken();
    const res = await request(app)
      .patch('/v1/me/credentials')
      .set('Authorization', `Bearer ${token}`)
      .send({ auth_mode: 'oauth2' });
    expect(res.status).toBe(200);
    expect(res.body.auth_mode).toBe('oauth2');
  });

  // S5 (v1.11.211): token_url is fetched server-side, so it must be a public
  // https address. The suite allows private targets (tests/setup.js); off here.
  describe('S5 — token_url must be a public https address', () => {
    const PRIOR = process.env.ALLOW_PRIVATE_TARGETS;
    beforeEach(() => { process.env.ALLOW_PRIVATE_TARGETS = ''; });
    afterEach(() => { process.env.ALLOW_PRIVATE_TARGETS = PRIOR; });

    test.each([
      'http://auth.vendor.com/token',
      'https://127.0.0.1/token',
      'https://192.168.1.9/oauth/token',
      'https://169.254.169.254/latest',
      'https://keycloak/token',
    ])('rejects %s and stores nothing', async (bad) => {
      const token = makeToken();
      const before = (get('SELECT token_url FROM tester_credentials WHERE user_id = ? AND company_id = ?', [userId, companyId]) || {}).token_url;
      const res = await request(app).patch('/v1/me/credentials')
        .set('Authorization', `Bearer ${token}`).send({ token_url: bad });
      expect(res.status).toBe(400);
      expect(res.body.detail).toContain('public host');
      expect((get('SELECT token_url FROM tester_credentials WHERE user_id = ? AND company_id = ?', [userId, companyId]) || {}).token_url).toBe(before);
    });

    test('accepts a public https token URL', async () => {
      const token = makeToken();
      const res = await request(app).patch('/v1/me/credentials')
        .set('Authorization', `Bearer ${token}`).send({ token_url: 'https://auth.vendor.com/oauth/token' });
      expect(res.status).toBe(200);
      expect((get('SELECT token_url FROM tester_credentials WHERE user_id = ? AND company_id = ?', [userId, companyId]) || {}).token_url).toBe('https://auth.vendor.com/oauth/token');
    });
  });

  test('200 stores encrypted access_token and reflects has_token: true', async () => {
    const token = makeToken();
    const res = await request(app)
      .patch('/v1/me/credentials')
      .set('Authorization', `Bearer ${token}`)
      .send({ auth_mode: 'bearer', access_token: 'my-secret-bearer-token' });
    expect(res.status).toBe(200);
    expect(res.body.has_token).toBe(true);
    // Raw value must never be returned
    expect(res.body.access_token).toBeUndefined();
    expect(res.body.access_token_enc).toBeUndefined();
    // DB should have an encrypted value, not plaintext
    const row = (get('SELECT access_token_enc FROM tester_credentials WHERE user_id = ? AND company_id = ?', [userId, companyId]) || {});
    expect(row.access_token_enc).toBeTruthy();
    expect(row.access_token_enc).not.toBe('my-secret-bearer-token');
  });

  test('200 setting auth credentials clears the token cache', async () => {
    // First seed a fake cached token
    run(
      `INSERT INTO tester_credentials (user_id, company_id, cached_token_enc, cached_token_expires_at) VALUES (?, ?, 'fake-cache', '2099-01-01T00:00:00Z')
       ON CONFLICT (user_id, company_id) DO UPDATE SET cached_token_enc = excluded.cached_token_enc, cached_token_expires_at = excluded.cached_token_expires_at`,
      [userId, companyId]
    );
    const token = makeToken();
    const res = await request(app)
      .patch('/v1/me/credentials')
      .set('Authorization', `Bearer ${token}`)
      .send({ client_id: 'new-client-id' });
    expect(res.status).toBe(200);
    // Cache must have been wiped
    expect(res.body.has_cached_token).toBe(false);
    const row = (get('SELECT cached_token_enc FROM tester_credentials WHERE user_id = ? AND company_id = ?', [userId, companyId]) || {});
    expect(row.cached_token_enc).toBeNull();
  });

  test('200 setting oauth_scope to null clears the field', async () => {
    const token = makeToken();
    const res = await request(app)
      .patch('/v1/me/credentials')
      .set('Authorization', `Bearer ${token}`)
      .send({ oauth_scope: null });
    expect(res.status).toBe(200);
    expect(res.body.oauth_scope).toBeNull();
  });

  test('200 stores subscription_key as encrypted', async () => {
    const token = makeToken();
    const res = await request(app)
      .patch('/v1/me/credentials')
      .set('Authorization', `Bearer ${token}`)
      .send({ subscription_key: 'my-sub-key' });
    expect(res.status).toBe(200);
    expect(res.body.has_subscription_key).toBe(true);
    const row = (get('SELECT subscription_key_enc FROM tester_credentials WHERE user_id = ? AND company_id = ?', [userId, companyId]) || {});
    expect(row.subscription_key_enc).not.toBe('my-sub-key');
  });
});

// ── Cleanup ───────────────────────────────────────────────────────────────────
// FK-safe cascade. Credential updates write to auth_events; without clearing
// those first the DELETE FROM users throws "FOREIGN KEY constraint failed".
afterAll(() => {
  const safeRun = (sql, params) => { try { run(sql, params); } catch (_) { /* ignore */ } };
  safeRun('DELETE FROM auth_events WHERE company_id = ?', [companyId]);
  safeRun('DELETE FROM users WHERE company_id = ?', [companyId]);
  safeRun('DELETE FROM companies WHERE id = ?', [companyId]);
});

// ── #1624: the subscription key mode ─────────────────────────────────────────
describe('PATCH /v1/me/credentials — the subscription key mode (#1624)', () => {
  const keyUser = uuidv4();
  beforeAll(() => {
    run(`INSERT OR IGNORE INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, 'key@me-creds-test.com', 'x', 'company_user')`,
      [keyUser, companyId]);
  });
  const patch = (body) => request(app).patch('/v1/me/credentials')
    .set('Authorization', `Bearer ${makeToken(keyUser)}`).send(body);

  test('the mode is refused without a key, taken with one, and keeps its key', async () => {
    const without = await patch({ auth_mode: 'subscription_key' });
    expect(without.status).toBe(400);
    expect(without.body.detail).toMatch(/needs a subscription key/);

    const withKey = await patch({ auth_mode: 'subscription_key', subscription_key: 'k'.repeat(40) });
    expect(withKey.status).toBe(200);
    expect(withKey.body.auth_mode).toBe('subscription_key');
    expect(withKey.body.has_subscription_key).toBe(true);

    // The key cannot be removed while the mode needs it; other fields still save.
    expect((await patch({ subscription_key: null })).status).toBe(400);
    expect((await patch({ subscription_key: '' })).status).toBe(400);
    expect((await patch({ requestor: 'r-1' })).status).toBe(200);

    // Another mode lets it go.
    const back = await patch({ auth_mode: 'bearer', subscription_key: null });
    expect(back.status).toBe(200);
    expect(back.body.auth_mode).toBe('bearer');
    expect(back.body.has_subscription_key).toBe(false);
  });

  test('a key stored before is enough to choose the mode', async () => {
    expect((await patch({ subscription_key: 'k2'.repeat(20) })).status).toBe(200);
    const res = await patch({ auth_mode: 'subscription_key' });
    expect(res.status).toBe(200);
    expect(res.body.auth_mode).toBe('subscription_key');
    expect((await patch({ auth_mode: 'bearer' })).status).toBe(200);
  });

  test('an unknown mode is refused, naming the three', async () => {
    const res = await patch({ auth_mode: 'none' });
    expect(res.status).toBe(400);
    expect(res.body.detail).toBe('auth_mode must be "bearer", "oauth2" or "subscription_key".');
  });
});
