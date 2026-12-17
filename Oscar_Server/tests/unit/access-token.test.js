// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * access-token.test.js — unit tests for the shared per-tester token resolver
 * (extracted from runner.js in #157). The DB layer and the vendor token-fetch
 * adapter are mocked so this exercises only the resolution + cache logic.
 */

jest.mock('../../src/db/db', () => ({
  run: jest.fn(),
  // The company's endpoint (utils/credentialEndpoint.js): none here.
  get: jest.fn(() => null),
  // Simple reversible "encryption" so the test can assert round-trips.
  encrypt: jest.fn((s) => (s == null ? null : 'enc:' + s)),
  decrypt: jest.fn((s) => (s == null ? null : String(s).replace(/^enc:/, ''))),
}));
jest.mock('../../src/worker/auth-profiles', () => ({
  fetchToken: jest.fn(),
}));

const db = require('../../src/db/db');
const { fetchToken } = require('../../src/worker/auth-profiles');
const { resolveAccessToken } = require('../../src/worker/access-token');

const log = { info: jest.fn(), error: jest.fn() };

beforeEach(() => {
  jest.clearAllMocks();
});

describe('resolveAccessToken — bearer mode', () => {
  test('returns the decrypted bearer token', async () => {
    const tok = await resolveAccessToken({ auth_mode: 'bearer', access_token_enc: 'enc:abc123' }, log);
    expect(tok).toBe('abc123');
    expect(fetchToken).not.toHaveBeenCalled();
  });

  test('throws when no bearer token is configured', async () => {
    await expect(
      resolveAccessToken({ auth_mode: 'bearer', access_token_enc: null }, log)
    ).rejects.toThrow(/Bearer token not configured/);
  });
});

// S5 (v1.11.211): the token URL is re-checked at use time, before the fetch.
// The suite allows private targets (tests/setup.js); off here. A structurally
// internal URL needs no DNS, so dns is not mocked in this file.
// #1624: the subscription key is the credential, and no token is asked.
describe('resolveAccessToken — subscription key mode', () => {
  test('no token: an empty one once the stored key reads, and no token endpoint is asked', async () => {
    const tok = await resolveAccessToken({ auth_mode: 'subscription_key', subscription_key_enc: 'enc:key-1', access_token_enc: 'enc:stale' }, log);
    expect(tok).toBe('');
    expect(fetchToken).not.toHaveBeenCalled();
  });

  test('refused without a key, or with one that does not decrypt: no run without a credential', async () => {
    await expect(resolveAccessToken({ auth_mode: 'subscription_key', subscription_key_enc: null }, log))
      .rejects.toThrow(/Subscription key not configured/);
    db.decrypt.mockImplementationOnce(() => { throw new Error('bad tag'); });
    await expect(resolveAccessToken({ auth_mode: 'subscription_key', subscription_key_enc: 'enc:x' }, log))
      .rejects.toThrow(/Subscription key not configured, or it cannot be read/);
  });
});

describe('resolveAccessToken — S5 URL policy at use time', () => {
  const PRIOR = process.env.ALLOW_PRIVATE_TARGETS;
  beforeEach(() => { process.env.ALLOW_PRIVATE_TARGETS = ''; });
  afterEach(() => { process.env.ALLOW_PRIVATE_TARGETS = PRIOR; });

  test.each([
    'https://127.0.0.1/token',
    'http://auth.vendor.com/token',
    'https://keycloak/token',
  ])('throws for %s before fetchToken is called', async (bad) => {
    await expect(resolveAccessToken({
      auth_mode: 'oauth2', oauth_profile: 'oauth2_basic',
      token_url: bad, client_id_enc: 'enc:c', client_secret_enc: 'enc:s',
    }, log)).rejects.toThrow(/public host/);
    expect(fetchToken).not.toHaveBeenCalled();
  });
});

describe('resolveAccessToken — oauth2 missing fields', () => {
  test('names every missing credential', async () => {
    await expect(
      resolveAccessToken({ auth_mode: 'oauth2', oauth_profile: 'oauth2_basic' }, log)
    ).rejects.toThrow(/missing: token_url, client_id, client_secret/);
  });

  test('flags the Sqills extra credential when required', async () => {
    await expect(
      resolveAccessToken({
        auth_mode: 'oauth2', oauth_profile: 'sqills_extension',
        token_url: 'https://t', client_id_enc: 'enc:c', client_secret_enc: 'enc:s',
        oauth_extra_enc: null,
      }, log)
    ).rejects.toThrow(/extra credential/);
  });
});

describe('resolveAccessToken — oauth2 cache', () => {
  const base = {
    id: 'u1', user_id: 'u1', company_id: 'c1', auth_mode: 'oauth2', oauth_profile: 'oauth2_basic',
    token_url: 'https://token', client_id_enc: 'enc:cid', client_secret_enc: 'enc:secret',
    oauth_scope: '',
  };

  // Resolve once with an empty cache so the implementation computes AND persists
  // its OWN credential fingerprint (#208), then read it back from the persist
  // call. Capturing the real value avoids re-implementing the hashing formula in
  // the test — the cache-hit test then supplies a fingerprint the code is
  // guaranteed to recognise for `base`'s exact credentials.
  async function captureCredFp() {
    fetchToken.mockResolvedValue({ token: 'seed', expiresIn: 3600 });
    await resolveAccessToken({ ...base }, log);
    const persist = db.run.mock.calls.find(([sql]) => sql.includes('tester_credentials') && sql.includes('cached_token_cred_fp'));
    return persist[1][4]; // bound params: user_id, company_id, token, expiry, credFp
  }

  test('reuses a still-valid cached token without fetching', async () => {
    const fp = await captureCredFp();
    fetchToken.mockClear(); // forget the seed fetch — a cache hit must not refetch
    const future = new Date(Date.now() + 3600 * 1000).toISOString();
    const tok = await resolveAccessToken(
      { ...base, cached_token_enc: 'enc:cachedtok', cached_token_expires_at: future,
        cached_token_cred_fp: fp }, log
    );
    expect(tok).toBe('cachedtok');
    expect(fetchToken).not.toHaveBeenCalled();
  });

  test('refetches when the credentials changed even though the cached token is still valid (#208)', async () => {
    fetchToken.mockResolvedValue({ token: 'freshtok', expiresIn: 3600 });
    const future = new Date(Date.now() + 3600 * 1000).toISOString();
    const tok = await resolveAccessToken(
      { ...base, cached_token_enc: 'enc:cachedtok', cached_token_expires_at: future,
        cached_token_cred_fp: 'STALE_FINGERPRINT_FROM_OLD_CREDS' }, log
    );
    // The still-valid-but-stale cache is bypassed; the current credentials are used.
    expect(tok).toBe('freshtok');
    expect(fetchToken).toHaveBeenCalledWith('oauth2_basic', expect.objectContaining({
      tokenUrl: 'https://token', clientId: 'cid', clientSecret: 'secret',
    }), log);
  });

  // The fingerprint is a keyed digest that names its form (#1377). One kept by
  // an earlier server is another kind of value: the token is asked again once,
  // and the run's log says why instead of "credentials changed".
  describe('a fingerprint kept by an earlier version of the server', () => {
    const future = () => new Date(Date.now() + 3600 * 1000).toISOString();
    const said = () => log.info.mock.calls.map(([line]) => line).join('\n');

    test('the token is asked again, and the log does not say the credentials changed', async () => {
      fetchToken.mockResolvedValue({ token: 'freshtok', expiresIn: 3600 });
      const tok = await resolveAccessToken(
        { ...base, cached_token_enc: 'enc:cachedtok', cached_token_expires_at: future(),
          cached_token_cred_fp: 'ab'.repeat(32) }, log);
      expect(tok).toBe('freshtok');
      expect(said()).toContain('kept by an earlier version of the server');
      expect(said()).not.toContain('credentials changed');
    });

    test('a fingerprint of this version that differs still says the credentials changed', async () => {
      fetchToken.mockResolvedValue({ token: 'freshtok', expiresIn: 3600 });
      const tok = await resolveAccessToken(
        { ...base, cached_token_enc: 'enc:cachedtok', cached_token_expires_at: future(),
          cached_token_cred_fp: `v2:${'0'.repeat(64)}` }, log);
      expect(tok).toBe('freshtok');
      expect(said()).toContain('credentials changed since the cached token was issued');
      expect(said()).not.toContain('earlier version');
    });

    test('what is kept after the new token is a fingerprint of this version', async () => {
      const fp = await captureCredFp();
      expect(fp).toMatch(/^v2:[0-9a-f]{64}$/);
    });
  });

  test('refetches when the cache is expired/within margin and persists when expires_in is given', async () => {
    fetchToken.mockResolvedValue({ token: 'freshtok', expiresIn: 3600 });
    const past = new Date(Date.now() - 1000).toISOString();
    const tok = await resolveAccessToken(
      { ...base, cached_token_enc: 'enc:old', cached_token_expires_at: past }, log
    );
    expect(tok).toBe('freshtok');
    // fetchToken received the decrypted client credentials.
    expect(fetchToken).toHaveBeenCalledWith('oauth2_basic', expect.objectContaining({
      tokenUrl: 'https://token', clientId: 'cid', clientSecret: 'secret',
    }), log);
    // Cache persisted with the encrypted token + an expiry.
    // #540: written to the (user, company) row the credentials came from.
    expect(db.run).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO tester_credentials'),
      expect.arrayContaining(['u1', 'c1', 'enc:freshtok'])
    );
  });

  test('clears the cache when the vendor returns no expires_in', async () => {
    fetchToken.mockResolvedValue({ token: 'freshtok', expiresIn: null });
    const tok = await resolveAccessToken({ ...base }, log);
    expect(tok).toBe('freshtok');
    expect(db.run).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO tester_credentials'),
      ['u1', 'c1', null, null, null]
    );
  });

  // ── forceRefresh (#204 / loopback /v1/runs/:runId/refresh-access-token) ──
  test('forceRefresh=true skips the cache and refetches even when the cache would have hit', async () => {
    const fp = await captureCredFp();
    fetchToken.mockClear();
    fetchToken.mockResolvedValue({ token: 'forcedfreshtok', expiresIn: 3600 });
    const future = new Date(Date.now() + 3600 * 1000).toISOString();
    const tok = await resolveAccessToken(
      { ...base, cached_token_enc: 'enc:cachedtok', cached_token_expires_at: future,
        cached_token_cred_fp: fp },
      log,
      { forceRefresh: true }
    );
    // Cache WOULD have hit (timeValid + fpMatch + cached_token_enc all true).
    // forceRefresh must bypass it and return the new token.
    expect(tok).toBe('forcedfreshtok');
    expect(fetchToken).toHaveBeenCalledTimes(1);
  });

  test('forceRefresh=false (default) preserves cache-hit behaviour (back-compat)', async () => {
    const fp = await captureCredFp();
    fetchToken.mockClear();
    const future = new Date(Date.now() + 3600 * 1000).toISOString();
    const tok = await resolveAccessToken(
      { ...base, cached_token_enc: 'enc:cachedtok', cached_token_expires_at: future,
        cached_token_cred_fp: fp },
      log
      // no opts arg → forceRefresh defaults to false
    );
    expect(tok).toBe('cachedtok');
    expect(fetchToken).not.toHaveBeenCalled();
  });

  test('returns the freshly-fetched token even when caching it throws (#208 regression)', async () => {
    // Reproduces the regression where the cached_token_cred_fp column was missing
    // on an un-migrated DB: the persist UPDATE threw "no such column" and failed
    // EVERY oauth2 run. A cache-write failure must NOT fail an otherwise-valid auth.
    fetchToken.mockResolvedValue({ token: 'freshtok', expiresIn: 3600 });
    db.run.mockImplementationOnce(() => { throw new Error('no such column: cached_token_cred_fp'); });
    const tok = await resolveAccessToken({ ...base }, log);
    expect(tok).toBe('freshtok');               // valid token still returned
    expect(log.error).toHaveBeenCalled();        // failure logged, not thrown
  });

  // #540: the cache belongs to one (user, company) row. Credentials that do
  // not name it must not be cached anywhere (the old code wrote users.id).
  test('a token is not cached for credentials that name no company', async () => {
    fetchToken.mockResolvedValue({ token: 'freshtok', expiresIn: 3600 });
    const { company_id: _omit, ...noCompany } = base;
    const tok = await resolveAccessToken(noCompany, log);
    expect(tok).toBe('freshtok');
    expect(db.run).not.toHaveBeenCalled();
    expect(log.error).toHaveBeenCalled();
  });
});

// #1327: the run's token refresh answers how long the token has left, so a
// run renews it before it expires.
describe('resolveAccessToken — onExpiry', () => {
  const base = {
    id: 'u1', user_id: 'u1', company_id: 'c1', auth_mode: 'oauth2', oauth_profile: 'oauth2_basic',
    token_url: 'https://token', client_id_enc: 'enc:cid', client_secret_enc: 'enc:secret',
    oauth_scope: '',
  };
  async function fingerprint() {
    fetchToken.mockResolvedValue({ token: 'seed', expiresIn: 3600 });
    await resolveAccessToken({ ...base }, log);
    const persist = db.run.mock.calls.find(([sql]) => sql.includes('tester_credentials') && sql.includes('cached_token_cred_fp'));
    fetchToken.mockClear();
    return persist[1][4];
  }

  test('a cached token: the cache\'s expiry', async () => {
    const fp = await fingerprint();
    const at = new Date(Date.now() + 90 * 1000).toISOString();
    const told = [];
    await resolveAccessToken({ ...base, cached_token_enc: 'enc:c', cached_token_expires_at: at, cached_token_cred_fp: fp },
      log, { onExpiry: (t) => told.push(t) });
    expect(fetchToken).not.toHaveBeenCalled();
    expect(told).toEqual([at]);
  });

  test('a token fetched with expires_in: now plus expires_in, as cached', async () => {
    fetchToken.mockResolvedValue({ token: 'fresh', expiresIn: 120 });
    const told = [];
    const before = Date.now();
    await resolveAccessToken({ ...base }, log, { forceRefresh: true, onExpiry: (t) => told.push(t) });
    expect(told).toHaveLength(1);
    const ms = Date.parse(told[0]) - before;
    expect(ms).toBeGreaterThanOrEqual(119 * 1000);
    expect(ms).toBeLessThanOrEqual(121 * 1000);
    const persist = db.run.mock.calls.find(([sql]) => sql.includes('cached_token_cred_fp'));
    expect(persist[1][3]).toBe(told[0]);
  });

  test('no expiry known: a fetch without expires_in, a static token', async () => {
    const told = [];
    fetchToken.mockResolvedValue({ token: 'fresh', expiresIn: null });
    await resolveAccessToken({ ...base }, log, { onExpiry: (t) => told.push(t) });
    await resolveAccessToken({ auth_mode: 'bearer', access_token_enc: 'enc:abc' }, log, { onExpiry: (t) => told.push(t) });
    expect(told).toEqual([]);
  });

  test('a caller that throws changes nothing: the token is returned', async () => {
    fetchToken.mockResolvedValue({ token: 'fresh', expiresIn: 120 });
    const tok = await resolveAccessToken({ ...base }, log, { onExpiry: () => { throw new Error('boom'); } });
    expect(tok).toBe('fresh');
  });
});

// #1467: a token is text, never a template: the test engine would replace
// "{{name}}" by the value of a variable in the header of every request.
describe('resolveAccessToken — a token holding "{{" is not used (#1467)', () => {
  test('a token typed in API Config', async () => {
    await expect(
      resolveAccessToken({ auth_mode: 'bearer', access_token_enc: 'enc:abc{{process.env.OSCAR_RUN_SECRET}}' }, log)
    ).rejects.toThrow(/The access token contains "\{\{"/);
  });

  test('a token a token endpoint answered', async () => {
    fetchToken.mockResolvedValueOnce({ token: 'tok-{{data_base_tmp}}', expiresIn: 600 });
    const row = {
      id: 'u1', user_id: 'u1', company_id: 'c1', auth_mode: 'oauth2', oauth_profile: 'oauth2_basic',
      token_url: 'https://token', client_id_enc: 'enc:cid', client_secret_enc: 'enc:secret', oauth_scope: '',
    };
    await expect(resolveAccessToken(row, log)).rejects.toThrow(/The access token contains "\{\{"/);
  });
});
