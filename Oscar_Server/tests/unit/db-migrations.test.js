// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * db-migrations.test.js — SQL migration SMOKE TEST (regression guard for #208).
 *
 * The #208 prod outage came from a column (`cached_token_cred_fp`) whose
 * `ALTER TABLE` was added to an ALREADY-APPLIED migration, so it never ran on
 * existing DBs → resolveAccessToken's UPDATE threw "no such column" and failed
 * every OAuth run. The existing unit test mocks the DB, so it could not catch it.
 *
 * These tests run the REAL migration path (schema.sql + the versioned migrations
 * of db/migrations.js, which db.js applies) against throwaway temp databases
 * and assert:
 *   1. fresh install — all migrations apply cleanly and produce every column the
 *      runtime depends on (the "schema contract");
 *   2. upgrade — a DB that is already at a high schema_version but MISSING a
 *      required column gets it back from a NEW migration (the exact #208 class).
 *
 * db.js opens its DB from OSCAR_DB_PATH at require-time and runs schema + all
 * migrations as a side effect, so each test points it at a fresh temp file via
 * jest.isolateModules().
 */

const fs   = require('fs');
const os   = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const SCHEMA_SQL = path.resolve(__dirname, '../../src/db/schema.sql');

// Columns the runtime code reads/writes — extend this when code starts depending
// on a new column. `cached_token_cred_fp` is the #208 regression guard.
const REQUIRED_COLUMNS = {
  users: [
    'id', 'email', 'company_id', 'role',
    'auth_mode', 'access_token_enc', 'client_id_enc', 'client_secret_enc',
    'token_url', 'oauth_profile', 'oauth_scope', 'oauth_extra_enc', 'oauth_custom_template',
    'cached_token_enc', 'cached_token_expires_at', 'cached_token_cred_fp',
    'requestor_enc', 'subscription_key_enc',
  ],
  finding: [
    'id', 'company_id', 'title', 'step', 'scenario_code', 'expected_status',
    'observed', 'interpretation', 'category', 'severity', 'status',
    'baseline_in_run', 'raise_to_osdm', 'evidence', 'created_by',
  ],
  // #450 — per-company OSDM /places cache (migration 25).
  places_cache: ['company_id', 'places_json', 'place_count', 'cached_at'],
  // v1.11.197 — a tester's personal run list (migration 26).
  run_selections: ['company_id', 'user_id', 'codes_json', 'updated_at'],
};

let _tmpFiles = [];
function tempDbPath() {
  const f = path.join(os.tmpdir(), `oscar-mig-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
  _tmpFiles.push(f);
  return f;
}
afterAll(() => {
  for (const f of _tmpFiles) {
    for (const suffix of ['', '-journal', '-wal', '-shm']) {
      try { fs.rmSync(f + suffix, { force: true }); } catch (_e) { /* best-effort */ }
    }
  }
});

// Open a throwaway read connection and return the column names of a table.
function columnsOf(dbFile, table) {
  const d = new DatabaseSync(dbFile);
  try {
    return d.prepare(`PRAGMA table_info(${table})`).all().map((r) => r.name);
  } finally {
    d.close();
  }
}

// Require db.js fresh against `dbFile` — this runs schema.sql + all migrations —
// then close the connection it opened. The migrations have run by then, and a
// file that is still open cannot be removed on Windows: the clean-up above
// used to leave every one of these databases behind there (#583).
function bootDbAgainst(dbFile) {
  jest.isolateModules(() => {
    process.env.OSCAR_DB_PATH = dbFile;
    require('../../src/db/db').db.close();
  });
}

describe('DB migrations — fresh install', () => {
  test('all migrations apply cleanly and produce the required schema contract', () => {
    const dbFile = tempDbPath();
    expect(() => bootDbAgainst(dbFile)).not.toThrow();

    // schema_version is the migration ledger — must exist after boot.
    expect(columnsOf(dbFile, 'schema_version')).toContain('version');

    for (const [table, cols] of Object.entries(REQUIRED_COLUMNS)) {
      const have = columnsOf(dbFile, table);
      const missing = cols.filter((c) => !have.includes(c));
      expect(missing).toEqual([]); // names the missing columns if it fails
    }
  });
});

describe('the list of migrations (db/migrations.js)', () => {
  const { migrationsFor } = require('../../src/db/migrations');

  test('the versions follow one another from 2, each with a name of its own and its up()', () => {
    const list = migrationsFor({});
    expect(list.map((m) => m.version)).toEqual(list.map((_m, i) => i + 2));
    expect(new Set(list.map((m) => m.name)).size).toBe(list.length);
    for (const m of list) {
      expect([m.version, Object.keys(m), typeof m.up]).toEqual([m.version, ['version', 'name', 'up'], 'function']);
      expect(m.name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    }
  });

  test('db.js applies it whole: a new database holds every version, in order', () => {
    const dbFile = tempDbPath();
    bootDbAgainst(dbFile);
    const d = new DatabaseSync(dbFile);
    try {
      const applied = d.prepare('SELECT version FROM schema_version ORDER BY version').all().map((r) => r.version);
      // Version 1 is schema.sql's own.
      expect(applied).toEqual([1, ...migrationsFor({}).map((m) => m.version)]);
    } finally {
      d.close();
    }
  });

  test('an entry calls what the db.js that asked last gave it', () => {
    const calls = [];
    const given = (who) => ({
      db: { exec: (sql) => calls.push([who, 'db.exec', sql.replaceAll(/\s+/g, ' ').trim()]) },
      _key: () => { calls.push([who, '_key']); return Buffer.alloc(32, 7); },
      _safeAlter: (sql) => calls.push([who, '_safeAlter', sql]),
      countedIfStatistics: (index, table) => calls.push([who, 'countedIfStatistics', index, table]),
    });
    const first = migrationsFor(given('first'));
    first.find((m) => m.version === 2).up();
    expect(calls).toEqual([
      ['first', '_safeAlter', 'ALTER TABLE runs ADD COLUMN deleted_by TEXT'],
      ['first', '_safeAlter', 'ALTER TABLE runs ADD COLUMN previous_status TEXT'],
    ]);
    // Migration 69 makes an index on the connection and has it counted.
    calls.length = 0;
    first.find((m) => m.version === 69).up();
    expect(calls).toEqual([
      ['first', 'db.exec', 'CREATE INDEX IF NOT EXISTS idx_runs_user_queued ON runs(user_id, queued_at, id, status)'],
      ['first', 'countedIfStatistics', 'idx_runs_user_queued', 'runs'],
      ['first', 'db.exec', 'DROP INDEX IF EXISTS idx_runs_user_id'],
    ]);
    // A second db.js (a test that loads the server twice) gets the same list, on its own connection.
    calls.length = 0;
    const second = migrationsFor(given('second'));
    expect(second).toBe(first);
    first.find((m) => m.version === 3).up();
    expect(calls).toEqual([['second', '_safeAlter', 'ALTER TABLE companies ADD COLUMN subscription_key_enc TEXT']]);
  });
});

describe('DB migrations — upgrade from an existing DB (the #208 regression class)', () => {
  test('a required column missing on an already-versioned DB is restored by a migration', () => {
    const dbFile = tempDbPath();

    // ── Simulate a deployed DB that ran the OLD migrations: seed the schema,
    //    DROP the column, and mark the DB as already at a high version so the
    //    column can ONLY come back from a *new* migration (version > 19) — never
    //    from re-running an already-applied one. This is exactly the #208 state.
    {
      const d = new DatabaseSync(dbFile);
      d.exec(fs.readFileSync(SCHEMA_SQL, 'utf8'));
      try { d.exec('ALTER TABLE users DROP COLUMN cached_token_cred_fp'); } catch (_e) { /* already absent */ }
      d.exec('DELETE FROM schema_version WHERE version >= 20');
      d.exec("INSERT OR IGNORE INTO schema_version (version) VALUES (19)");
      d.close();
    }
    // Pre-condition: the column is genuinely gone.
    expect(columnsOf(dbFile, 'users')).not.toContain('cached_token_cred_fp');

    // ── Boot db.js → migrations with version > 19 must run and restore it.
    bootDbAgainst(dbFile);

    // Regression guard: the column is present again. Fails loudly if a required
    // column is ever buried in an already-applied migration instead of a new one.
    expect(columnsOf(dbFile, 'users')).toContain('cached_token_cred_fp');
  });

  // #447 — finding.scenario_code (migration 22). Same shape as the #208 guard
  // above: simulate a DB that already ran migrations up to 21 (the finding
  // table exists, without scenario_code) and confirm ONLY the new migration
  // brings the column back — never a re-run of an already-applied one.
  test('finding.scenario_code (added in migration 22) is restored on an already-versioned DB', () => {
    const dbFile = tempDbPath();
    {
      const d = new DatabaseSync(dbFile);
      d.exec(fs.readFileSync(SCHEMA_SQL, 'utf8'));
      try { d.exec('ALTER TABLE finding DROP COLUMN scenario_code'); } catch (_e) { /* already absent */ }
      d.exec('DELETE FROM schema_version WHERE version >= 22');
      d.exec('INSERT OR IGNORE INTO schema_version (version) VALUES (21)');
      d.close();
    }
    expect(columnsOf(dbFile, 'finding')).not.toContain('scenario_code');

    bootDbAgainst(dbFile);

    expect(columnsOf(dbFile, 'finding')).toContain('scenario_code');
  });

  // #450 — places_cache (migration 25). Simulate a DB already at version 24
  // WITHOUT the table and confirm migration 25 creates it. `CREATE TABLE IF NOT
  // EXISTS` in migration 25 means the table can only appear from the new
  // migration running, never from schema.sql being re-applied here.
  test('places_cache (added in migration 25) is created on an already-versioned DB', () => {
    const dbFile = tempDbPath();
    {
      const d = new DatabaseSync(dbFile);
      d.exec(fs.readFileSync(SCHEMA_SQL, 'utf8'));
      try { d.exec('DROP TABLE IF EXISTS places_cache'); } catch (_e) { /* already absent */ }
      d.exec('DELETE FROM schema_version WHERE version >= 25');
      d.exec('INSERT OR IGNORE INTO schema_version (version) VALUES (24)');
      d.close();
    }
    expect(columnsOf(dbFile, 'places_cache')).toEqual([]); // table gone

    bootDbAgainst(dbFile);

    expect(columnsOf(dbFile, 'places_cache')).toContain('places_json');
  });

  // v1.11.197 — run_selections (migration 26). Same shape as the places_cache
  // case: a DB already at version 25 without the table must gain it on boot.
  test('run_selections (added in migration 26) is created on an already-versioned DB', () => {
    const dbFile = tempDbPath();
    {
      const d = new DatabaseSync(dbFile);
      d.exec(fs.readFileSync(SCHEMA_SQL, 'utf8'));
      try { d.exec('DROP TABLE IF EXISTS run_selections'); } catch (_e) { /* already absent */ }
      d.exec('DELETE FROM schema_version WHERE version >= 26');
      d.exec('INSERT OR IGNORE INTO schema_version (version) VALUES (25)');
      d.close();
    }
    expect(columnsOf(dbFile, 'run_selections')).toEqual([]); // table gone

    bootDbAgainst(dbFile);

    expect(columnsOf(dbFile, 'run_selections')).toEqual(expect.arrayContaining(['company_id', 'user_id', 'codes_json']));
  });

  // Tracker S6 — companies.extra_headers encryption (migration 27). Simulate a
  // DB already at version 26 holding a PLAINTEXT dedicated-header row, and
  // confirm migration 27 encrypts it in place at boot (the enc:v1 envelope),
  // leaving no plaintext secret in the column.
  test('companies.extra_headers (plaintext) is encrypted at rest by migration 27', () => {
    const dbFile = tempDbPath();
    const SECRET = 'sk-live-MIGRATION-SECRET-xyz';
    const plaintext = JSON.stringify([{ name: 'X-Api-Key', value: SECRET }]);
    {
      const d = new DatabaseSync(dbFile);
      d.exec(fs.readFileSync(SCHEMA_SQL, 'utf8'));
      // The companies table + extra_headers column exist from schema.sql / an
      // earlier migration; seed a plaintext row and pin the version at 26.
      d.prepare("INSERT INTO companies (id, name, slug, extra_headers) VALUES ('mig27-co', 'Mig27', 'mig27-co', ?)").run(plaintext);
      d.exec('DELETE FROM schema_version WHERE version >= 27');
      d.exec('INSERT OR IGNORE INTO schema_version (version) VALUES (26)');
      d.close();
    }
    // Pre-condition: stored in clear.
    const before = readExtraHeaders(dbFile);
    expect(before).toBe(plaintext);

    bootDbAgainst(dbFile);

    const after = readExtraHeaders(dbFile);
    expect(after.startsWith('enc:v1:')).toBe(true);     // encrypted envelope
    expect(after).not.toContain(SECRET);                // no plaintext secret left
    expect(after).not.toBe(plaintext);
  });

  // #848 - migration 39: a Test Manager who already has a service on a provider
  // keeps one service per provider; one with the company's service only, or
  // none, gets the new default (no row = shared).
  test('ai_setup (migration 39) keeps per_provider for a Test Manager with a provider service', () => {
    const dbFile = tempDbPath();
    bootDbAgainst(dbFile);
    {
      const d = new DatabaseSync(dbFile);
      d.exec(`INSERT INTO companies (id, name, slug) VALUES ('m39-co', 'Co', 'm39-co');
              INSERT INTO companies (id, name, slug, parent_id) VALUES ('m39-p', 'P', 'm39-p', 'm39-co');
              INSERT INTO users (id, company_id, email, password_hash, role) VALUES ('m39-a', 'm39-co', 'a@m39', 'x', 'test_manager');
              INSERT INTO users (id, company_id, email, password_hash, role) VALUES ('m39-b', 'm39-co', 'b@m39', 'x', 'test_manager');
              INSERT INTO ai_config (company_id, user_id, connector, base_url, model) VALUES ('m39-p', 'm39-a', 'anthropic', 'https://x', 'm');
              INSERT INTO ai_config (company_id, user_id, connector, base_url, model) VALUES ('m39-co', 'm39-a', 'anthropic', 'https://x', 'm');
              INSERT INTO ai_config (company_id, user_id, connector, base_url, model) VALUES ('m39-co', 'm39-b', 'anthropic', 'https://x', 'm');
              DROP TABLE ai_setup;
              DELETE FROM schema_version WHERE version >= 39;`);
      d.close();
    }
    bootDbAgainst(dbFile);
    const d = new DatabaseSync(dbFile);
    try {
      expect(d.prepare('SELECT company_id, user_id, mode FROM ai_setup ORDER BY user_id').all().map(r => ({ ...r })))
        .toEqual([{ company_id: 'm39-co', user_id: 'm39-a', mode: 'per_provider' }]);
    } finally {
      d.close();
    }
  });

  // #1202: the Run page's counts read each latest run's failed checks. With
  // (run_id) alone every check's whole row was read; (run_id, passed) answers
  // the count from the index, and replaces the old one on an existing DB.
  test('run_assertions(run_id, passed) replaces (run_id) and covers the count of failed checks (migration 53)', () => {
    const dbFile = tempDbPath();
    bootDbAgainst(dbFile);
    {
      const d = new DatabaseSync(dbFile);
      d.exec(`DROP INDEX idx_run_assertions_run_passed;
              CREATE INDEX idx_run_assertions_run ON run_assertions(run_id);
              DELETE FROM schema_version WHERE version >= 53;`);
      d.close();
    }
    bootDbAgainst(dbFile);
    const d = new DatabaseSync(dbFile);
    try {
      const indexes = d.prepare("SELECT name FROM pragma_index_list('run_assertions')").all().map(r => r.name);
      expect(indexes).toContain('idx_run_assertions_run_passed');
      expect(indexes).not.toContain('idx_run_assertions_run');
      expect(d.prepare("SELECT name FROM pragma_index_info('idx_run_assertions_run_passed')").all().map(r => r.name))
        .toEqual(['run_id', 'passed']);
      // The counts of runCandidates.js and of the coverage report (coverageRuns.js), as they write them.
      for (const columns of ['run_id, SUM(CASE WHEN passed = 1 THEN 0 ELSE 1 END) AS failed',
        'run_id, COUNT(*) AS total, SUM(CASE WHEN passed = 1 THEN 0 ELSE 1 END) AS failed']) {
        const plan = d.prepare(`EXPLAIN QUERY PLAN SELECT ${columns}
                                  FROM run_assertions WHERE run_id IN (?, ?) GROUP BY run_id`).all('a', 'b')
          .map(r => r.detail).join(' | ');
        expect([columns, plan]).toEqual([columns, expect.stringContaining('COVERING INDEX idx_run_assertions_run_passed')]);
      }
    } finally {
      d.close();
    }
    const countQueries = {
      'api/helpers/runCandidates.js': 'SUM(CASE WHEN passed = 1 THEN 0 ELSE 1 END) AS failed\n                           FROM run_assertions WHERE run_id IN (${marks}) GROUP BY run_id',
      'api/helpers/coverageRuns.js': 'SUM(CASE WHEN passed = 1 THEN 0 ELSE 1 END) AS failed\n                      FROM run_assertions WHERE run_id IN (${MARKS}) GROUP BY run_id',
    };
    for (const [file, countQuery] of Object.entries(countQueries)) {
      expect([file, fs.readFileSync(path.resolve(__dirname, '../../src', file), 'utf8').includes(countQuery)]).toEqual([file, true]);
    }
  });

  // #1414: the second factor's columns, and the administrators' sessions
  // ended, so that their next sign-in asks for a factor they do not have yet.
  test('two-factor columns on an existing DB; only the administrators\' sessions end (migration 62)', () => {
    const dbFile = tempDbPath();
    bootDbAgainst(dbFile);
    const MFA_COLUMNS = ['mfa_secret_enc', 'mfa_pending_enc', 'mfa_enabled_at', 'mfa_last_step', 'mfa_failures', 'mfa_failures_since'];
    {
      const d = new DatabaseSync(dbFile);
      for (const column of MFA_COLUMNS) d.exec(`ALTER TABLE users DROP COLUMN ${column}`);
      d.exec(`DELETE FROM schema_version WHERE version >= 62;
              INSERT INTO companies (id, name, slug) VALUES ('mig62-co', 'Mig 62', 'mig-62');
              INSERT INTO users (id, company_id, email, password_hash, role) VALUES
                ('mig62-admin', 'mig62-co', 'admin@mig62.example', 'x', 'administrator'),
                ('mig62-tester', 'mig62-co', 'tester@mig62.example', 'x', 'company_user');`);
      d.close();
    }
    bootDbAgainst(dbFile);
    expect(columnsOf(dbFile, 'users')).toEqual(expect.arrayContaining(MFA_COLUMNS));
    const d = new DatabaseSync(dbFile);
    try {
      const after = d.prepare('SELECT id, sessions_valid_after AS v, mfa_failures FROM users WHERE id LIKE ? ORDER BY id').all('mig62-%');
      expect(after.map(r => [r.id, typeof r.v, r.mfa_failures])).toEqual([['mig62-admin', 'number', 0], ['mig62-tester', 'object', 0]]);
    } finally {
      d.close();
    }
  });

  // Maintainer 2026-12-10: a certifier's factor is required too. The sessions
  // of the certifiers who have none end, so that their next sign-in sets it
  // up; a certifier whose factor is on, and every other role, keep theirs.
  test('only the sessions of certifiers without a second factor end (migration 70)', () => {
    const dbFile = tempDbPath();
    bootDbAgainst(dbFile);
    {
      const d = new DatabaseSync(dbFile);
      d.exec(`DELETE FROM schema_version WHERE version >= 70;
              INSERT INTO companies (id, name, slug) VALUES ('mig70-co', 'Mig 70', 'mig-70');
              INSERT INTO users (id, company_id, email, password_hash, role, mfa_enabled_at) VALUES
                ('mig70-admin', 'mig70-co', 'admin@mig70.example', 'x', 'administrator', NULL),
                ('mig70-cert', 'mig70-co', 'cert@mig70.example', 'x', 'certification_user', NULL),
                ('mig70-cert-on', 'mig70-co', 'cert-on@mig70.example', 'x', 'certification_user', '2026-12-01 10:00:00'),
                ('mig70-tester', 'mig70-co', 'tester@mig70.example', 'x', 'company_user', NULL),
                ('mig70-tm', 'mig70-co', 'tm@mig70.example', 'x', 'test_manager', NULL);`);
      d.close();
    }
    bootDbAgainst(dbFile);
    const d = new DatabaseSync(dbFile);
    try {
      const after = d.prepare('SELECT id, sessions_valid_after AS v FROM users WHERE id LIKE ? ORDER BY id').all('mig70-%');
      expect(after.map(r => [r.id, typeof r.v])).toEqual([
        ['mig70-admin', 'object'], ['mig70-cert', 'number'], ['mig70-cert-on', 'object'],
        ['mig70-tester', 'object'], ['mig70-tm', 'object']]);
      expect(d.prepare('SELECT 1 AS x FROM schema_version WHERE version = 70').get()).toEqual({ x: 1 });
    } finally {
      d.close();
    }
  });

  // An account made by invitation keeps the time its link runs out. The
  // accounts of before keep none: none of them is an invitation that lapsed.
  test('an account gets the time of its invitation, empty for the accounts of before (migration 72)', () => {
    const dbFile = tempDbPath();
    bootDbAgainst(dbFile);
    {
      const d = new DatabaseSync(dbFile);
      d.exec(`ALTER TABLE users DROP COLUMN invited_until;
              DELETE FROM schema_version WHERE version >= 72;
              INSERT INTO companies (id, name, slug) VALUES ('mig72-co', 'Mig 72', 'mig-72');
              INSERT INTO users (id, company_id, email, password_hash, role) VALUES ('mig72-user', 'mig72-co', 'user@mig72.example', 'x', 'company_user');`);
      d.close();
    }
    expect(columnsOf(dbFile, 'users')).not.toContain('invited_until');
    bootDbAgainst(dbFile);
    expect(columnsOf(dbFile, 'users')).toContain('invited_until');
    const d = new DatabaseSync(dbFile);
    try {
      expect({ ...d.prepare("SELECT email, role, invited_until FROM users WHERE id = 'mig72-user'").get() })
        .toEqual({ email: 'user@mig72.example', role: 'company_user', invited_until: null });
      expect(d.prepare('SELECT 1 AS x FROM schema_version WHERE version = 72').get()).toEqual({ x: 1 });
    } finally {
      d.close();
    }
  });

  // An account invited before migration 72 whose invitation's link is still
  // kept has not chosen its password: it gets the time that link runs out.
  // An account with a reset link only, with no link, or that already has a
  // time, stays as it is.
  test('an account of before whose invitation\'s link is kept gets that link\'s time (migration 73)', () => {
    const dbFile = tempDbPath();
    bootDbAgainst(dbFile);
    {
      const d = new DatabaseSync(dbFile);
      d.exec(`DELETE FROM schema_version WHERE version >= 73;
              INSERT INTO companies (id, name, slug) VALUES ('mig73-co', 'Mig 73', 'mig-73');
              INSERT INTO users (id, company_id, email, password_hash, role, invited_until) VALUES
                ('mig73-invited', 'mig73-co', 'invited@mig73.example', 'x', 'test_manager', NULL),
                ('mig73-lapsed', 'mig73-co', 'lapsed@mig73.example', 'x', 'test_manager', NULL),
                ('mig73-reset', 'mig73-co', 'reset@mig73.example', 'x', 'test_manager', NULL),
                ('mig73-there', 'mig73-co', 'there@mig73.example', 'x', 'test_manager', NULL),
                ('mig73-since', 'mig73-co', 'since@mig73.example', 'x', 'company_user', '2026-12-20T10:00:00.000Z');
              INSERT INTO password_reset_tokens (id, user_id, token, expires_at, welcome) VALUES
                ('mig73-t1', 'mig73-invited', 'mig73-token-1', '2099-01-01T00:00:00.000Z', 1),
                ('mig73-t2', 'mig73-lapsed', 'mig73-token-2', '2026-11-01T00:00:00.000Z', 1),
                ('mig73-t3', 'mig73-reset', 'mig73-token-3', '2099-01-01T00:00:00.000Z', 0),
                ('mig73-t4', 'mig73-since', 'mig73-token-4', '2099-01-01T00:00:00.000Z', 1);`);
      d.close();
    }
    bootDbAgainst(dbFile);
    const d = new DatabaseSync(dbFile);
    try {
      const after = d.prepare('SELECT id, invited_until FROM users WHERE id LIKE ? ORDER BY id').all('mig73-%');
      expect(after.map(r => [r.id, r.invited_until])).toEqual([
        ['mig73-invited', '2099-01-01T00:00:00.000Z'],
        ['mig73-lapsed', '2026-11-01T00:00:00.000Z'],
        ['mig73-reset', null],
        ['mig73-since', '2026-12-20T10:00:00.000Z'],
        ['mig73-there', null],
      ]);
      expect(d.prepare('SELECT 1 AS x FROM schema_version WHERE version = 73').get()).toEqual({ x: 1 });
    } finally {
      d.close();
    }
  });

  // Maintainer 2026-12-10: every count of the sign-in keeps a series typed a
  // few at a time beside its own four numbers. The counts and pauses going
  // on stay as they were, and their series starts empty.
  test('every count of the sign-in gets its series, and keeps what it held (migration 71)', () => {
    const SERIES = ['slow_failures', 'slow_last', 'slow_told_at'];
    const added = [
      ...SERIES.map(c => ['login_lock', c]), ...SERIES.map(c => ['known_browser', c]),
      ...SERIES.map(c => ['known_browser', `code_${c}`]), ...SERIES.map(c => ['users', `mfa_${c}`])];
    const dbFile = tempDbPath();
    bootDbAgainst(dbFile);
    {
      const d = new DatabaseSync(dbFile);
      for (const [table, column] of added) d.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
      d.exec(`DELETE FROM schema_version WHERE version >= 71;
              INSERT INTO companies (id, name, slug) VALUES ('mig71-co', 'Mig 71', 'mig-71');
              INSERT INTO users (id, company_id, email, password_hash, role, mfa_failures, mfa_failures_since, mfa_locked_until, mfa_lock_level)
                VALUES ('mig71-user', 'mig71-co', 'user@mig71.example', 'x', 'company_user', 4, 100, 4102444800, 2);
              INSERT INTO login_lock (email_hash, failures, failures_since, locked_until, lock_level, expires_at)
                VALUES ('mig71-address', 3, 100, 4102444800, 2, 4102531200);
              INSERT INTO known_browser (token_hash, email_hash, created_at, last_used_at, expires_at, failures, code_failures, code_lock_level)
                VALUES ('mig71-browser', 'mig71-address', 1, 1, 4102444800, 5, 6, 1);`);
      d.close();
    }
    for (const [table, column] of added) expect(columnsOf(dbFile, table)).not.toContain(column);
    bootDbAgainst(dbFile);
    for (const [table, column] of added) expect(columnsOf(dbFile, table)).toContain(column);
    const d = new DatabaseSync(dbFile);
    try {
      expect({ ...d.prepare("SELECT * FROM login_lock WHERE email_hash = 'mig71-address'").get() }).toEqual({
        email_hash: 'mig71-address', failures: 3, failures_since: 100, locked_until: 4102444800, lock_level: 2, expires_at: 4102531200,
        slow_failures: 0, slow_last: 0, slow_told_at: 0 });
      expect({ ...d.prepare("SELECT failures, code_failures, code_lock_level, slow_failures, slow_last, slow_told_at, code_slow_failures, code_slow_last, code_slow_told_at FROM known_browser WHERE token_hash = 'mig71-browser'").get() })
        .toEqual({ failures: 5, code_failures: 6, code_lock_level: 1, slow_failures: 0, slow_last: 0, slow_told_at: 0, code_slow_failures: 0, code_slow_last: 0, code_slow_told_at: 0 });
      expect({ ...d.prepare("SELECT mfa_failures, mfa_failures_since, mfa_locked_until, mfa_lock_level, mfa_slow_failures, mfa_slow_last, mfa_slow_told_at FROM users WHERE id = 'mig71-user'").get() })
        .toEqual({ mfa_failures: 4, mfa_failures_since: 100, mfa_locked_until: 4102444800, mfa_lock_level: 2, mfa_slow_failures: 0, mfa_slow_last: 0, mfa_slow_told_at: 0 });
      expect(d.prepare('SELECT 1 AS x FROM schema_version WHERE version = 71').get()).toEqual({ x: 1 });
    } finally {
      d.close();
    }
  });

  // #1477: the tokens of the links sent by e-mail are kept as their SHA-256.
  // The rows stored before are converted, and a row already converted stays.
  test('link tokens stored in clear are kept as their SHA-256, once (migration 64)', () => {
    const { createHash } = require('node:crypto');
    const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex');
    const reset = '11111111-2222-4333-8444-555555555555';
    const request = '66666666-7777-4888-9999-aaaaaaaaaaaa';
    const old = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff';
    const already = sha256('a link converted before');
    const dbFile = tempDbPath();
    bootDbAgainst(dbFile);
    {
      const d = new DatabaseSync(dbFile);
      d.exec(`DELETE FROM schema_version WHERE version >= 64;
              INSERT INTO companies (id, name, slug) VALUES ('mig64-co', 'Mig 64', 'mig-64');
              INSERT INTO users (id, company_id, email, password_hash, role) VALUES
                ('mig64-a', 'mig64-co', 'a@mig64.example', 'x', 'company_user'),
                ('mig64-b', 'mig64-co', 'b@mig64.example', 'x', 'company_user');
              INSERT INTO password_reset_tokens (id, user_id, token, expires_at) VALUES
                ('mig64-r1', 'mig64-a', '${reset}', '2099-01-01T00:00:00.000Z'),
                ('mig64-r2', 'mig64-b', '${already}', '2099-01-01T00:00:00.000Z');
              INSERT INTO access_request (id, email, full_name, company_text, token, token_expires_at, state) VALUES
                ('mig64-q1', 'c@mig64.example', 'C', 'Acme', '${request}', '2099-01-01T00:00:00.000Z', 'unverified'),
                ('mig64-q2', 'd@mig64.example', 'D', 'Acme', NULL, NULL, 'verified');
              INSERT INTO pending_registrations (id, email, company_name, token, expires_at) VALUES
                ('mig64-p1', 'e@mig64.example', 'Acme', '${old}', '2099-01-01T00:00:00.000Z');`);
      d.close();
    }
    const read = () => {
      const d = new DatabaseSync(dbFile);
      try {
        const of = (table) => Object.fromEntries(d.prepare(`SELECT id, token FROM ${table} WHERE id LIKE 'mig64-%'`).all().map(r => [r.id, r.token]));
        return { ...of('password_reset_tokens'), ...of('access_request'), ...of('pending_registrations') };
      } finally {
        d.close();
      }
    };
    bootDbAgainst(dbFile);
    const converted = read();
    expect(converted).toEqual({
      'mig64-r1': sha256(reset), 'mig64-r2': already,
      'mig64-q1': sha256(request), 'mig64-q2': null,
      'mig64-p1': sha256(old),
    });
    // What the server looks a link up by is what the migration wrote.
    const { keptToken } = require('../../src/utils/linkTokens');
    expect(converted['mig64-r1']).toBe(keptToken(reset));
    expect(JSON.stringify(converted)).not.toContain(reset);
    // A second start changes nothing.
    bootDbAgainst(dbFile);
    expect(read()).toEqual(converted);
  });

  // #1421: the sign-in's lock per address, a table of its own and its index.
  test('the login_lock table on an existing DB (migration 63)', () => {
    const dbFile = tempDbPath();
    bootDbAgainst(dbFile);
    {
      const d = new DatabaseSync(dbFile);
      d.exec('DROP TABLE login_lock; DELETE FROM schema_version WHERE version >= 63;');
      d.close();
    }
    bootDbAgainst(dbFile);
    // Migration 71 then adds what a count keeps of wrong passwords typed a few at a time.
    expect(columnsOf(dbFile, 'login_lock')).toEqual(['email_hash', 'failures', 'failures_since', 'locked_until', 'lock_level', 'expires_at',
      'slow_failures', 'slow_last', 'slow_told_at']);
    const d = new DatabaseSync(dbFile);
    try {
      const indexes = d.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'login_lock'").all().map(r => r.name);
      expect(indexes).toContain('idx_login_lock_expires');
    } finally {
      d.close();
    }
  });

  // #1487: the browsers that have signed in to an account, a table of its own
  // with a count of wrong passwords per browser; the address's count stays.
  test('the known_browser table on an existing DB (migration 65)', () => {
    const dbFile = tempDbPath();
    bootDbAgainst(dbFile);
    {
      const d = new DatabaseSync(dbFile);
      d.exec(`DROP TABLE known_browser; DELETE FROM schema_version WHERE version >= 65;
              INSERT INTO login_lock (email_hash, failures, failures_since, locked_until, lock_level, expires_at)
              VALUES ('mig65-address', 3, 100, 0, 0, 4102444800);`);
      d.close();
    }
    bootDbAgainst(dbFile);
    // Migration 67 (#1493) then adds what a browser keeps of the two-factor codes.
    expect(columnsOf(dbFile, 'known_browser')).toEqual([
      'token_hash', 'email_hash', 'created_at', 'last_used_at', 'expires_at',
      'failures', 'failures_since', 'locked_until', 'lock_level',
      'code_proved_at', 'code_failures', 'code_failures_since', 'code_locked_until', 'code_lock_level',
      // Migration 71: the series typed a few at a time, of passwords and of codes.
      'slow_failures', 'slow_last', 'slow_told_at', 'code_slow_failures', 'code_slow_last', 'code_slow_told_at']);
    const d = new DatabaseSync(dbFile);
    try {
      const indexes = d.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'known_browser'").all().map(r => r.name);
      expect(indexes).toEqual(expect.arrayContaining(['idx_known_browser_email', 'idx_known_browser_expires']));
      expect(d.prepare('SELECT COUNT(*) AS n FROM known_browser').get().n).toBe(0);
      // The count of an address as it was: a pause going on is not lifted.
      expect(d.prepare("SELECT failures FROM login_lock WHERE email_hash = 'mig65-address'").get().failures).toBe(3);
      expect(d.prepare('SELECT MAX(version) AS v FROM schema_version').get().v).toBeGreaterThanOrEqual(65);
    } finally {
      d.close();
    }
  });

  // #1491: a company's link code, a column of its own; no code is made by the migration.
  test('the companies\' link_code column on an existing DB (migration 66)', () => {
    const dbFile = tempDbPath();
    bootDbAgainst(dbFile);
    {
      const d = new DatabaseSync(dbFile);
      d.exec(`DROP INDEX idx_companies_link_code; ALTER TABLE companies DROP COLUMN link_code;
              DELETE FROM schema_version WHERE version >= 66;
              INSERT INTO companies (id, name, slug) VALUES ('mig66-a', 'Mig 66 A', 'mig-66-a'), ('mig66-b', 'Mig 66 B', 'mig-66-b');`);
      d.close();
    }
    bootDbAgainst(dbFile);
    expect(columnsOf(dbFile, 'companies')).toContain('link_code');
    const d = new DatabaseSync(dbFile);
    try {
      expect(d.prepare("SELECT COUNT(*) AS n FROM companies WHERE id LIKE 'mig66-%' AND link_code IS NULL").get().n).toBe(2);
      // No two companies hold one code; companies without a code are as many as there are.
      d.exec("UPDATE companies SET link_code = 'AAAA-BBBB-CCCC' WHERE id = 'mig66-a'");
      expect(() => d.exec("UPDATE companies SET link_code = 'AAAA-BBBB-CCCC' WHERE id = 'mig66-b'")).toThrow(/UNIQUE/);
      expect(d.prepare('SELECT MAX(version) AS v FROM schema_version').get().v).toBeGreaterThanOrEqual(66);
    } finally {
      d.close();
    }
    // A second start changes nothing.
    bootDbAgainst(dbFile);
    expect(columnsOf(dbFile, 'companies').filter((c) => c === 'link_code')).toHaveLength(1);
  });

  // #1493: the pause of the two-factor codes: two columns of the account, five of a known browser.
  test('the code pause columns on an existing DB (migration 67)', () => {
    const dbFile = tempDbPath();
    bootDbAgainst(dbFile);
    const USER_COLUMNS = ['mfa_locked_until', 'mfa_lock_level'];
    const BROWSER_COLUMNS = ['code_proved_at', 'code_failures', 'code_failures_since', 'code_locked_until', 'code_lock_level'];
    {
      const d = new DatabaseSync(dbFile);
      for (const column of USER_COLUMNS) d.exec(`ALTER TABLE users DROP COLUMN ${column}`);
      for (const column of BROWSER_COLUMNS) d.exec(`ALTER TABLE known_browser DROP COLUMN ${column}`);
      d.exec(`DELETE FROM schema_version WHERE version >= 67;
              INSERT INTO companies (id, name, slug) VALUES ('mig67-co', 'Mig 67', 'mig-67');
              INSERT INTO users (id, company_id, email, password_hash, role, mfa_failures, mfa_failures_since)
                VALUES ('mig67-a', 'mig67-co', 'a@mig67.example', 'x', 'company_user', 7, 1700000000);
              INSERT INTO known_browser (token_hash, email_hash, created_at, last_used_at, expires_at, failures)
                VALUES ('mig67-token', 'mig67-address', 100, 200, 4102444800, 4);`);
      d.close();
    }
    bootDbAgainst(dbFile);
    expect(columnsOf(dbFile, 'users')).toEqual(expect.arrayContaining(USER_COLUMNS));
    expect(columnsOf(dbFile, 'known_browser')).toEqual(expect.arrayContaining(BROWSER_COLUMNS));
    const d = new DatabaseSync(dbFile);
    try {
      // A count going on is kept; nobody is paused, and no browser has signed in with a code yet.
      expect({ ...d.prepare("SELECT mfa_failures, mfa_failures_since, mfa_locked_until, mfa_lock_level FROM users WHERE id = 'mig67-a'").get() })
        .toEqual({ mfa_failures: 7, mfa_failures_since: 1700000000, mfa_locked_until: 0, mfa_lock_level: 0 });
      expect({ ...d.prepare("SELECT failures, code_proved_at, code_failures, code_failures_since, code_locked_until, code_lock_level FROM known_browser WHERE token_hash = 'mig67-token'").get() })
        .toEqual({ failures: 4, code_proved_at: 0, code_failures: 0, code_failures_since: 0, code_locked_until: 0, code_lock_level: 0 });
      expect(d.prepare('SELECT MAX(version) AS v FROM schema_version').get().v).toBeGreaterThanOrEqual(67);
    } finally {
      d.close();
    }
    // A second start changes nothing.
    bootDbAgainst(dbFile);
    expect(columnsOf(dbFile, 'users').filter((c) => c === 'mfa_locked_until')).toHaveLength(1);
  });

  // #1497: the e-mails of the two public forms counted per address, and an invitation's link told from a reset link.
  test('the public forms\' counts on an existing DB (migration 68)', () => {
    const dbFile = tempDbPath();
    bootDbAgainst(dbFile);
    const ADDED = [['users', 'reset_mails'], ['users', 'reset_mails_since'], ['access_request', 'mails'], ['access_request', 'mails_since'], ['password_reset_tokens', 'welcome']];
    {
      const d = new DatabaseSync(dbFile);
      for (const [table, column] of ADDED) d.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
      d.exec(`DELETE FROM schema_version WHERE version >= 68;
              INSERT INTO companies (id, name, slug) VALUES ('mig68-co', 'Mig 68', 'mig-68');
              INSERT INTO users (id, company_id, email, password_hash, role) VALUES ('mig68-a', 'mig68-co', 'a@mig68.example', 'x', 'company_user');
              INSERT INTO password_reset_tokens (id, user_id, token, expires_at) VALUES ('mig68-link', 'mig68-a', 'mig68-kept', '2099-01-01T00:00:00.000Z');
              INSERT INTO access_request (id, email, full_name, company_text, token, token_expires_at, state)
                VALUES ('mig68-q', 'q@mig68.example', 'Q', 'Acme', 'mig68-q-kept', '2099-01-01T00:00:00.000Z', 'unverified');`);
      d.close();
    }
    bootDbAgainst(dbFile);
    for (const [table, column] of ADDED) expect(columnsOf(dbFile, table)).toContain(column);
    const d = new DatabaseSync(dbFile);
    try {
      // What was there keeps working: a link sent before is a reset link, and nothing has been counted yet.
      expect({ ...d.prepare("SELECT reset_mails, reset_mails_since FROM users WHERE id = 'mig68-a'").get() }).toEqual({ reset_mails: 0, reset_mails_since: 0 });
      expect({ ...d.prepare("SELECT token, welcome FROM password_reset_tokens WHERE id = 'mig68-link'").get() }).toEqual({ token: 'mig68-kept', welcome: 0 });
      expect({ ...d.prepare("SELECT state, mails, mails_since FROM access_request WHERE id = 'mig68-q'").get() }).toEqual({ state: 'unverified', mails: 0, mails_since: 0 });
      expect(d.prepare('SELECT MAX(version) AS v FROM schema_version').get().v).toBeGreaterThanOrEqual(68);
    } finally {
      d.close();
    }
    // A second start changes nothing.
    bootDbAgainst(dbFile);
    expect(columnsOf(dbFile, 'users').filter((c) => c === 'reset_mails')).toHaveLength(1);
  });
});

function readExtraHeaders(dbFile) {
  const d = new DatabaseSync(dbFile);
  try {
    return d.prepare("SELECT extra_headers AS v FROM companies WHERE id = 'mig27-co'").get().v;
  } finally {
    d.close();
  }
}
