// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * migrations.js — the versioned migrations of the database, in the order they
 * are applied (#1728: the list was 1,411 of the 2,221 lines of db.js).
 *
 * db.js applies them at its start, once each (its applyMigrations). An applied
 * migration is never edited: a database in service ran it as it was, and will
 * not run it again. A change of the schema is a new entry at the end of the
 * list (developer note *The database and the server's one thread*, on
 * versioned migrations).
 */

const crypto = require('node:crypto');
const checkIndexes = require('./checkIndexes');

// What the entries take from db.js: the connection, the key of the encrypted
// columns, and the two helpers that write on the connection. db.js gives them
// through migrationsFor() before it applies anything. They are names of this
// file, as they were names of db.js: no entry changed when the list moved, and
// no function holds the list, which would be one function of 1,400 lines.
let db;
let _key;
let _safeAlter;
let countedIfStatistics;

const MIGRATIONS = [
  { version: 2, name: 'runs-deletion-tracking', up: () => {
      _safeAlter('ALTER TABLE runs ADD COLUMN deleted_by TEXT');
      _safeAlter('ALTER TABLE runs ADD COLUMN previous_status TEXT');
  }},
  { version: 3, name: 'companies-subscription-key', up: () => {
      _safeAlter('ALTER TABLE companies ADD COLUMN subscription_key_enc TEXT');
  }},
  { version: 4, name: 'runs-concurrent-sessions', up: () => {
      _safeAlter('ALTER TABLE runs ADD COLUMN batch_id TEXT');
      _safeAlter('ALTER TABLE runs ADD COLUMN scenario_code TEXT');
  }},
  { version: 5, name: 'run-events-structured-metadata', up: () => {
      _safeAlter('ALTER TABLE run_events ADD COLUMN category TEXT');      // system, bruno, http, assertion, auth
      _safeAlter('ALTER TABLE run_events ADD COLUMN phase TEXT');         // setup, execution, reporting, teardown
      _safeAlter('ALTER TABLE run_events ADD COLUMN suite_name TEXT');
      _safeAlter('ALTER TABLE run_events ADD COLUMN request_name TEXT');
      _safeAlter('ALTER TABLE run_events ADD COLUMN http_status INTEGER');
  }},
  { version: 6, name: 'run-suites-scenario-name', up: () => {
      _safeAlter('ALTER TABLE run_suites ADD COLUMN scenario_name TEXT');
      // Backfill: copy runs.scenario_code onto suites that pre-date the column.
      // Idempotent — WHERE skips already-populated rows.
      try {
        db.exec(`
          UPDATE run_suites
             SET scenario_name = (SELECT scenario_code FROM runs WHERE runs.id = run_suites.run_id)
           WHERE scenario_name IS NULL
             AND (SELECT scenario_code FROM runs WHERE runs.id = run_suites.run_id) IS NOT NULL
        `);
      } catch (_) { /* best-effort backfill */ }
  }},
  { version: 7, name: 'run-events-scenario-milestones', up: () => {
      _safeAlter('ALTER TABLE run_events ADD COLUMN event_kind TEXT');     // 'log' | 'scenario_start' | 'scenario_retry' | 'scenario_skipped' | 'scenario_end'
      _safeAlter('ALTER TABLE run_events ADD COLUMN attempt_index INTEGER');
      _safeAlter('ALTER TABLE run_events ADD COLUMN attempt_total INTEGER');
      _safeAlter('ALTER TABLE run_events ADD COLUMN scenario_name TEXT');
      _safeAlter('ALTER TABLE run_requests ADD COLUMN vendor_capability TEXT');
  }},
  { version: 8, name: 'run-requests-context-json', up: () => {
      _safeAlter('ALTER TABLE run_requests ADD COLUMN context TEXT');
  }},
  { version: 9, name: 'backfill-event-suite-and-request', up: () => {
      // Re-parse each pre-v5 run's stdout into the new suite_name /
      // request_name columns, mirroring the LogParser state machine.
      // Scoped to runs that have no tagged events at all so we never
      // re-process a run we already backfilled.
      try {
        const runsToBackfill = db.prepare(`
          SELECT DISTINCT run_id FROM run_events
           WHERE run_id NOT IN (
             SELECT DISTINCT run_id FROM run_events
              WHERE suite_name IS NOT NULL OR request_name IS NOT NULL
           )
        `).all();
        const updateStmt = db.prepare(
          'UPDATE run_events SET suite_name = ?, request_name = ? WHERE id = ?'
        );
        const folderReqRe = /^([^()\\\/]+)[\\/]([^()]+?)\s+\(([^)]+)\)/;
        runsToBackfill.forEach(({ run_id }) => {
          const events = db.prepare(
            'SELECT id, message FROM run_events WHERE run_id = ? ORDER BY id ASC'
          ).all(run_id);
          let curSuite = null, curRequest = null;
          db.exec('BEGIN');
          try {
            events.forEach(e => {
              const trimmed = (e.message || '').trim();
              const m = trimmed.match(folderReqRe);
              if (m) { curSuite = m[1].trim(); curRequest = m[2].trim(); }
              if (curSuite || curRequest) updateStmt.run(curSuite, curRequest, e.id);
            });
            db.exec('COMMIT');
          } catch (_e) {
            db.exec('ROLLBACK');
          }
        });
      } catch (_) { /* best-effort backfill */ }
  }},
  { version: 10, name: 'companies-oauth-profile-adapters', up: () => {
      // Pluggable token-fetch profiles — see src/worker/auth-profiles.js for
      // the per-profile request shapes. Default 'oauth2_basic' preserves the
      // historical RFC 6749 client_secret_basic behaviour for every existing
      // company; switching to another profile is opt-in via the Profile UI.
      _safeAlter("ALTER TABLE companies ADD COLUMN oauth_profile TEXT NOT NULL DEFAULT 'oauth2_basic'");
      _safeAlter('ALTER TABLE companies ADD COLUMN oauth_scope TEXT');
      _safeAlter('ALTER TABLE companies ADD COLUMN oauth_extra_enc TEXT');
      _safeAlter('ALTER TABLE companies ADD COLUMN oauth_custom_template TEXT');
  }},
  { version: 11, name: 'companies-token-cache', up: () => {
      // Token cache — reuse a still-valid token across runs instead of
      // re-fetching on every scenario. Cleared on auth-config change.
      _safeAlter('ALTER TABLE companies ADD COLUMN cached_token_enc TEXT');
      _safeAlter('ALTER TABLE companies ADD COLUMN cached_token_expires_at TEXT');
  }},
  { version: 12, name: 'users-per-tester-credentials', up: () => {
      // Move OSDM credentials from companies (org-level) → users (per-tester).
      // After this migration:
      //   - companies keeps api_base, datafile_*, name/slug
      //   - users gains all auth/credential columns
      // The old companies columns are NOT dropped (SQLite makes that painful)
      // but nothing reads them anymore — a future cleanup migration could
      // NULL them out once we're confident in the new shape.
      _safeAlter("ALTER TABLE users ADD COLUMN auth_mode TEXT NOT NULL DEFAULT 'bearer'");
      _safeAlter('ALTER TABLE users ADD COLUMN access_token_enc TEXT');
      _safeAlter('ALTER TABLE users ADD COLUMN client_id_enc TEXT');
      _safeAlter('ALTER TABLE users ADD COLUMN client_secret_enc TEXT');
      _safeAlter('ALTER TABLE users ADD COLUMN token_url TEXT');
      _safeAlter("ALTER TABLE users ADD COLUMN oauth_profile TEXT NOT NULL DEFAULT 'oauth2_basic'");
      _safeAlter('ALTER TABLE users ADD COLUMN oauth_scope TEXT');
      _safeAlter('ALTER TABLE users ADD COLUMN oauth_extra_enc TEXT');
      _safeAlter('ALTER TABLE users ADD COLUMN oauth_custom_template TEXT');
      _safeAlter('ALTER TABLE users ADD COLUMN cached_token_enc TEXT');
      _safeAlter('ALTER TABLE users ADD COLUMN cached_token_expires_at TEXT');
      // #208: fingerprint of the credentials the cached token was issued for, so
      // the cache is invalidated when the tester changes any credential.
      _safeAlter('ALTER TABLE users ADD COLUMN cached_token_cred_fp TEXT');
      _safeAlter('ALTER TABLE users ADD COLUMN requestor_enc TEXT');
      _safeAlter('ALTER TABLE users ADD COLUMN subscription_key_enc TEXT');

      // Backfill: copy each company's credentials onto every user belonging
      // to that company. Existing testers keep working post-deploy without
      // having to re-enter credentials. The cached token is intentionally
      // NOT copied — let it refresh on first run under the new model so we
      // don't carry an old company-scoped cache into the user-scoped world.
      // COALESCE protects the NOT NULL columns when a company row was NULL.
      try {
        db.exec(`
          UPDATE users SET
            auth_mode             = COALESCE((SELECT auth_mode FROM companies c WHERE c.id = users.company_id), 'bearer'),
            access_token_enc      = (SELECT access_token_enc      FROM companies c WHERE c.id = users.company_id),
            client_id_enc         = (SELECT client_id_enc         FROM companies c WHERE c.id = users.company_id),
            client_secret_enc     = (SELECT client_secret_enc     FROM companies c WHERE c.id = users.company_id),
            token_url             = (SELECT token_url             FROM companies c WHERE c.id = users.company_id),
            oauth_profile         = COALESCE((SELECT oauth_profile FROM companies c WHERE c.id = users.company_id), 'oauth2_basic'),
            oauth_scope           = (SELECT oauth_scope           FROM companies c WHERE c.id = users.company_id),
            oauth_extra_enc       = (SELECT oauth_extra_enc       FROM companies c WHERE c.id = users.company_id),
            oauth_custom_template = (SELECT oauth_custom_template FROM companies c WHERE c.id = users.company_id),
            requestor_enc         = (SELECT requestor_enc         FROM companies c WHERE c.id = users.company_id),
            subscription_key_enc  = (SELECT subscription_key_enc  FROM companies c WHERE c.id = users.company_id);
        `);
      } catch (e) {
        // Logged + rethrown so boot halts loudly rather than leaving users
        // half-credentialed. The migration row won't be marked applied, so a
        // second boot retries idempotently (ALTERs are no-ops via _safeAlter).
        console.error('[db] v12 backfill failed:', e.message);
        throw e;
      }
  }},
  { version: 13, name: 'run-requests-http-traffic', up: () => {
      // Persist full request/response payloads + headers per HTTP call so
      // Report Builder can show them and let the user navigate the message
      // chain (e.g. booking → originating offer). Bodies are TEXT (JSON or
      // raw) — truncated upstream in structureResults.js to keep DB size
      // bounded (default 100 KB per body).
      _safeAlter('ALTER TABLE run_requests ADD COLUMN request_body TEXT');
      _safeAlter('ALTER TABLE run_requests ADD COLUMN request_headers TEXT');     // JSON
      _safeAlter('ALTER TABLE run_requests ADD COLUMN response_body TEXT');
      _safeAlter('ALTER TABLE run_requests ADD COLUMN response_headers TEXT');    // JSON
      // Chain navigation: a /bookings call references its originating /offers
      // result, etc. parent_request_id points to the run_requests.id of the
      // earlier call in the chain (NULL for chain roots and unlinked calls).
      _safeAlter('ALTER TABLE run_requests ADD COLUMN parent_request_id INTEGER');
      // Index for fast "show me children of this offer" lookups
      try { db.exec('CREATE INDEX IF NOT EXISTS idx_run_requests_parent ON run_requests(parent_request_id)'); }
      catch (_e) { /* benign */ }
  }},
  { version: 14, name: 'token-revocation-blacklist', up: () => {
      // Per-session token revocation (P3-11). Stores revoked JWT IDs (jti)
      // so individual sessions can be invalidated without rotating the global
      // secret. The jti claim is added to all new tokens at signing time.
      try {
        db.exec(`CREATE TABLE IF NOT EXISTS token_blacklist (
          jti        TEXT PRIMARY KEY,
          user_id    TEXT REFERENCES users(id) ON DELETE CASCADE,
          expires_at TEXT NOT NULL,
          revoked_at TEXT NOT NULL DEFAULT (datetime('now'))
        )`);
        db.exec('CREATE INDEX IF NOT EXISTS idx_token_blacklist_expires ON token_blacklist(expires_at)');
      } catch (_e) { /* benign if already exists */ }
  }},

  { version: 15, name: 'companies-share-reports-with-certifier', up: () => {
      // Per-company privacy toggle. When 0, certification_user role cannot
      // see this company's runs / reports — only the company's own
      // test_manager(s) and the platform administrator do. Default 1
      // preserves the historical "everyone with the role can see" behaviour
      // for existing companies; new companies default to 1 too — opt-in to
      // privacy, not opt-out, since most users will expect today's behaviour.
      _safeAlter('ALTER TABLE companies ADD COLUMN share_reports_with_certifier INTEGER NOT NULL DEFAULT 1');
  }},

  { version: 16, name: 'password-reset-tokens', up: () => {
      // Self-service password reset (issue #15). User submits email →
      // server generates a single-use UUID token, stores it here with a
      // 24h expiry, and emails the recipient a /reset-password.html?token=...
      // link. On confirm we update users.password_hash and DELETE the
      // token row (single-use). Cascading FK ensures stale tokens are
      // cleaned up if a user is deleted.
      try {
        db.exec(`CREATE TABLE IF NOT EXISTS password_reset_tokens (
          id           TEXT PRIMARY KEY,
          user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          token        TEXT NOT NULL UNIQUE,
          expires_at   TEXT NOT NULL,
          requested_ip TEXT,
          created_at   TEXT NOT NULL DEFAULT (datetime('now'))
        )`);
        db.exec('CREATE INDEX IF NOT EXISTS idx_password_reset_tokens_token ON password_reset_tokens(token)');
        db.exec('CREATE INDEX IF NOT EXISTS idx_password_reset_tokens_user  ON password_reset_tokens(user_id)');
      } catch (_e) { /* benign if already exists */ }
  }},

  { version: 17, name: 'scrub-historical-credentials-from-run-requests', up: () => {
      // Issue #17 retroactive scrub. PR #29 stops NEW runs from storing
      // credentials in run_requests, but rows that pre-date that fix still
      // hold plaintext Authorization / Ocp-Apim-Subscription-Key / etc. in
      // request_headers + response_headers, AND client_secret / access_token
      // bodies on /token POSTs. Walk every row and re-redact in place.
      //
      // Self-contained — does NOT import from src/reports/* on purpose:
      // migrations should keep working even if the importable code drifts.
      // Helpers here are an exact copy of the runtime redaction in
      // structureResults.js as of PR #29.
      const SENSITIVE = new Set([
        'authorization', 'proxy-authorization',
        'x-subscription-key', 'ocp-apim-subscription-key',
        'apikey', 'api-key', 'x-api-key',
        'x-auth-token', 'x-access-token',
        'x-requestor', 'cookie', 'set-cookie'
      ]);
      const REDACTED = '[REDACTED — credential]';
      function redactObj(obj) {
        if (!obj || typeof obj !== 'object') return obj;
        const out = Array.isArray(obj) ? [] : {};
        for (const [k, v] of Object.entries(obj)) {
          out[k] = SENSITIVE.has(String(k).toLowerCase()) ? REDACTED : v;
        }
        return out;
      }
      function redactHeadersJsonString(s) {
        if (s === null || s === undefined || s === '') return s;
        try {
          const parsed = JSON.parse(s);
          return JSON.stringify(redactObj(parsed));
        } catch (_e) {
          // Not JSON — assume already a marker / stringified value, leave it.
          return s;
        }
      }
      function isAuthUrl(u) { return /\/(token|login|auth|logon|oauth)/i.test(String(u || '')); }

      let rows;
      try {
        rows = db.prepare(`
          SELECT id, http_url, request_headers, response_headers,
                 request_body, response_body
            FROM run_requests
           WHERE request_headers  IS NOT NULL
              OR response_headers IS NOT NULL
              OR request_body     IS NOT NULL
              OR response_body    IS NOT NULL
        `).all();
      } catch (_e) {
        // Table doesn't exist (fresh install before run_requests migration ran)
        // or columns absent — nothing to scrub.
        return;
      }

      if (rows.length === 0) {
        console.log('[db] migration v17 — no run_requests rows to scrub');
        return;
      }

      const upd = db.prepare(`
        UPDATE run_requests
           SET request_headers = ?, response_headers = ?,
               request_body    = ?, response_body    = ?
         WHERE id = ?
      `);

      let scrubbed = 0;
      db.exec('BEGIN');
      try {
        for (const r of rows) {
          const auth = isAuthUrl(r.http_url);
          const newReqHdr = redactHeadersJsonString(r.request_headers);
          const newResHdr = redactHeadersJsonString(r.response_headers);
          const newReqBody = auth
            ? `${REDACTED} (auth-endpoint request body — typically client_id / client_secret / grant_type)`
            : r.request_body;
          const newResBody = auth
            ? `${REDACTED} (auth-endpoint response body — typically access_token / refresh_token)`
            : r.response_body;

          if (newReqHdr   !== r.request_headers
           || newResHdr   !== r.response_headers
           || newReqBody  !== r.request_body
           || newResBody  !== r.response_body) {
            upd.run(newReqHdr, newResHdr, newReqBody, newResBody, r.id);
            scrubbed++;
          }
        }
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
      console.log(`[db] migration v17 — scrubbed credentials from ${scrubbed} of ${rows.length} run_requests rows`);
  }},

  { version: 18, name: 'runs-per-run-share-with-certifier', up: () => {
      // Per-run share-with-certifier toggle (issue #60, v1.10.0).
      //
      // Replaces the all-or-nothing companies.share_reports_with_certifier
      // toggle as the gating mechanism for certifier visibility. The company-
      // wide toggle becomes a master kill switch: when set to 0 it overrides
      // every per-run share, allowing a vendor to revoke ALL certifier access
      // in one click. When set to 1 (default), per-run sharing decides.
      //
      // shared_with_certifier_at: ISO 8601 UTC timestamp of when the test
      //   manager opted to share. NULL = not shared (the safe default).
      // shared_with_certifier_by: email of the test manager who shared (for
      //   audit). NULL when not shared.
      _safeAlter('ALTER TABLE runs ADD COLUMN shared_with_certifier_at TEXT');
      _safeAlter('ALTER TABLE runs ADD COLUMN shared_with_certifier_by TEXT');

      // Backfill: any company that today has share_reports_with_certifier=1
      // (the legacy v15 toggle) gets ALL its terminal runs marked shared, so
      // existing certifier workflows don't suddenly go dark on rollover.
      // After v1.10.0 ships, test managers explicitly pick which NEW runs to
      // share — the bulk-share is purely a backward-compat preservation.
      try {
        db.exec(`
          UPDATE runs
             SET shared_with_certifier_at = COALESCE(completed_at, queued_at),
                 shared_with_certifier_by = 'system_migration_v18'
           WHERE shared_with_certifier_at IS NULL
             AND status IN ('COMPLETED', 'FAILED', 'CANCELLED')
             AND company_id IN (
               SELECT id FROM companies WHERE share_reports_with_certifier = 1
             )
        `);
        const cnt = db.prepare(
          "SELECT COUNT(*) AS n FROM runs WHERE shared_with_certifier_by = 'system_migration_v18'"
        ).get();
        console.log(`[db] migration v18 — backfilled ${cnt.n} terminal runs as 'shared with certifier' (legacy company-wide toggle preserved)`);
      } catch (e) {
        console.error('[db] v18 backfill failed:', e.message);
        throw e;
      }

      // Partial index for the certifier list-query: "all runs visible to me"
      // → WHERE shared_with_certifier_at IS NOT NULL ORDER BY shared_at DESC
      try {
        db.exec('CREATE INDEX IF NOT EXISTS idx_runs_shared_with_certifier ON runs(shared_with_certifier_at) WHERE shared_with_certifier_at IS NOT NULL');
      } catch (_e) { /* benign if already exists */ }
  }},

  { version: 19, name: 'at-rest-encrypt-sensitive-columns', up: () => {
      // Phase 2 of issue #60 (v1.11.0). Encrypts content of every existing
      // plaintext row in the sensitive columns by prepending the 'enc:v1:'
      // marker and AES-256-GCM ciphertext (same envelope as colEncrypt()).
      //
      // Idempotent — rows already carrying the prefix are skipped. Rows
      // with NULL stay NULL. Migration is wrapped in transactions per
      // table so a crash mid-migration leaves a half-encrypted state
      // that the helper handles transparently (colDecrypt's prefix check).
      //
      // Artifact + datafile files on disk are NOT touched by this DB
      // migration — they're encrypted-on-next-write by the runner /
      // company-routes. A separate operator script (in OSCAR_Deploy/scripts/)
      // can backfill those if desired, but it's not required: the read
      // helpers handle plaintext files transparently.
      const COL_PREFIX = 'enc:v1:';
      const tables = [
        { name: 'run_events',     col: 'message' },
        { name: 'run_requests',   col: 'request_body'    },
        { name: 'run_requests',   col: 'request_headers' },
        { name: 'run_requests',   col: 'response_body'   },
        { name: 'run_requests',   col: 'response_headers'},
        { name: 'run_requests',   col: 'context'         },
        { name: 'test_frameworks', col: 'config'          },
        { name: 'test_resources',  col: 'data'            },
      ];

      for (const { name, col } of tables) {
        let rows;
        // v1.11.1 fix: use explicit `id` primary key instead of `rowid`.
        // Node 22's built-in node:sqlite (DatabaseSync) does NOT expose
        // `rowid` as a row property when SELECTed without alias — `r.rowid`
        // comes back undefined and binding it fails with
        // "Provided value cannot be bound to SQLite parameter 2".
        // All four tables (run_events, run_requests, test_frameworks,
        // test_resources) have an `id` PK column, so this is uniform.
        try {
          rows = db.prepare(
            `SELECT id, "${col}" AS v FROM "${name}" WHERE "${col}" IS NOT NULL AND "${col}" != ''`
          ).all();
        } catch (_e) {
          // Table or column doesn't exist on this DB (typically a fresh
          // install where some rows haven't been created yet). Skip.
          continue;
        }
        if (rows.length === 0) {
          console.log(`[db] migration v19 — ${name}.${col}: no rows to encrypt`);
          continue;
        }

        const upd = db.prepare(`UPDATE "${name}" SET "${col}" = ? WHERE id = ?`);
        let encrypted = 0;
        let skipped = 0;
        let perRowErrors = 0;
        db.exec('BEGIN');
        try {
          for (const r of rows) {
            const v = r.v;
            if (typeof v !== 'string' || v.startsWith(COL_PREFIX)) {
              skipped++;
              continue;
            }
            try {
              // Inline AES-256-GCM encrypt + prefix (mirrors colEncrypt)
              const iv = crypto.randomBytes(12);
              const cipher = crypto.createCipheriv('aes-256-gcm', _key(), iv);
              const enc = Buffer.concat([cipher.update(v, 'utf8'), cipher.final()]);
              const tag = cipher.getAuthTag();
              const stored = COL_PREFIX + Buffer.concat([iv, tag, enc]).toString('base64');
              upd.run(stored, r.id);
              encrypted++;
            } catch (rowErr) {
              // Per-row isolation: a single bad row (NULL id, oversized value,
              // unbindable type) should not abort the whole table's migration.
              // Logged and counted; the row stays plaintext and will be
              // encrypted on its next natural write via colEncrypt.
              perRowErrors++;
              if (perRowErrors <= 5) {
                console.error(`[db] v19 row encrypt failed (${name}.${col} id=${r.id}): ${rowErr.message}`);
              }
            }
          }
          db.exec('COMMIT');
        } catch (e) {
          db.exec('ROLLBACK');
          console.error(`[db] migration v19 ${name}.${col} FAILED:`, e.message);
          throw e;
        }
        if (perRowErrors > 0) {
          console.warn(`[db] migration v19 ${name}.${col} — ${perRowErrors} rows could not be encrypted (left as plaintext, will encrypt on next write)`);
        }
        console.log(`[db] migration v19 — ${name}.${col}: encrypted ${encrypted} rows (skipped ${skipped} already-encrypted)`);
      }
  }},
  { version: 20, name: 'users-cached-token-cred-fp', up: () => {
      // #208 REGRESSION FIX. The cached_token_cred_fp ALTER was mistakenly added
      // inside the already-applied v12 migration, so the version-gated runner
      // (`if (m.version <= current) continue`) SKIPPED it on every existing DB —
      // the column was never created. resolveAccessToken() then tried to persist
      // the cache with `UPDATE users SET ... cached_token_cred_fp = ? ...`, which
      // threw "no such column: cached_token_cred_fp" and FAILED EVERY oauth2 run
      // (valid credentials included). Re-add it here as a NEW migration so
      // deployed DBs actually get the column. Idempotent: fresh DBs that already
      // ran the v12 ALTER simply no-op via _safeAlter. companies gets it too so
      // the migrated schema matches schema.sql (column is currently unused there
      // — resolveAccessToken caches against users — but kept consistent).
      _safeAlter('ALTER TABLE users ADD COLUMN cached_token_cred_fp TEXT');
      _safeAlter('ALTER TABLE companies ADD COLUMN cached_token_cred_fp TEXT');
  }},
  { version: 21, name: 'companies-extra-headers', up: () => {
      // Issue #426 — company-wide "dedicated headers". JSON array of
      // { name, value } injected on every OSDM request (value may carry
      // {{var}} templates resolved at send time). Lets a Test Manager add
      // operator-specific headers from API Config without a code change.
      _safeAlter('ALTER TABLE companies ADD COLUMN extra_headers TEXT');
  }},
  { version: 22, name: 'finding-scenario-code', up: () => {
      // Issue #447 (Wiremind) — link a finding to the datafile scenario.code
      // that revealed it, so re-testing a fix means "go run that scenario"
      // instead of re-deriving which one it was from the finding's prose.
      _safeAlter('ALTER TABLE finding ADD COLUMN scenario_code TEXT');
  }},
  { version: 23, name: 'users-pending-approval-status', up: () => {
      // Issue #449 — self-registered users now land as 'pending' until a
      // Test Manager (or administrator) of their company approves them,
      // replacing the old email-must-match-company-name gate.
      _safeAlter("ALTER TABLE users ADD COLUMN status TEXT NOT NULL DEFAULT 'active'");
  }},
  { version: 24, name: 'pending-registrations-company-slug', up: () => {
      // Issue #449 follow-up — store the company's stable slug (from the
      // registration dropdown) on the pending registration, so confirm
      // resolves the EXACT company that was picked instead of re-deriving a
      // slug from the display name via makeSlug(). A company whose slug was
      // frozen before a rename (display name 'Paxone' but slug 'paxone-gmbh')
      // otherwise fails the lookup — the "Unknown company" bug.
      _safeAlter('ALTER TABLE pending_registrations ADD COLUMN company_slug TEXT');
  }},
  { version: 25, name: 'places-cache', up: () => {
      // Issue #450 — per-company cache of the vendor's OSDM GET /places list,
      // bulk-downloaded on demand and used for a full-text stop-place lookup in
      // Test Config (Timetable Discovery + Train Resource editor). One row per
      // company. Places are public reference data (station names/URNs), so the
      // JSON blob is stored plaintext — not encrypted at rest like credentials
      // or test data.
      try {
        db.exec(`CREATE TABLE IF NOT EXISTS places_cache (
          company_id  TEXT PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
          places_json TEXT NOT NULL DEFAULT '[]',
          place_count INTEGER NOT NULL DEFAULT 0,
          cached_at   TEXT NOT NULL DEFAULT (datetime('now'))
        )`);
      } catch (_e) { /* benign if already exists */ }
  }},
  { version: 26, name: 'run-selections', up: () => {
      // v1.11.197 — a tester's personal run list, per (company, user). The
      // datafile's scenariosToRun stays the Test Manager's company default.
      // See utils/runSelections.js.
      try {
        db.exec(`CREATE TABLE IF NOT EXISTS run_selections (
          company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
          user_id    TEXT NOT NULL REFERENCES users(id)     ON DELETE CASCADE,
          codes_json TEXT NOT NULL DEFAULT '[]',
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          PRIMARY KEY (company_id, user_id)
        )`);
      } catch (_e) { /* benign if already exists */ }
  }},
  { version: 27, name: 'companies-extra-headers-encrypt', up: () => {
      // Tracker S6 — companies.extra_headers (the "Dedicated Headers" field,
      // presented as the home for vendor API keys) was stored plaintext, unlike
      // every other credential. Encrypt existing rows at rest with the same
      // enc:v1: envelope as the sensitive columns in migration v19. colDecrypt
      // reads both, so this is a cleanup — the write path now colEncrypts; a
      // row left plaintext by a crash still reads correctly.
      //
      // The crypto is inlined (local COL_PREFIX, hoisted _key()), exactly as
      // v19 does: the module-level COL_PREFIX / colEncrypt are `const`s defined
      // below this IIFE, so calling them here would hit the temporal dead zone.
      const COL_PREFIX = 'enc:v1:';
      let rows;
      try {
        rows = db.prepare(
          `SELECT id, extra_headers AS v FROM companies WHERE extra_headers IS NOT NULL AND extra_headers != ''`
        ).all();
      } catch (_e) {
        return;   // column absent on a very old DB — migration 21 adds it first
      }
      if (rows.length === 0) return;   // nothing to backfill — stay quiet (fresh DBs, tests)
      const upd = db.prepare('UPDATE companies SET extra_headers = ? WHERE id = ?');
      let encrypted = 0, skipped = 0;
      db.exec('BEGIN');
      try {
        for (const r of rows) {
          if (typeof r.v !== 'string' || r.v.startsWith(COL_PREFIX)) { skipped++; continue; }
          const iv = crypto.randomBytes(12);
          const cipher = crypto.createCipheriv('aes-256-gcm', _key(), iv);
          const enc = Buffer.concat([cipher.update(r.v, 'utf8'), cipher.final()]);
          const tag = cipher.getAuthTag();
          upd.run(COL_PREFIX + Buffer.concat([iv, tag, enc]).toString('base64'), r.id);
          encrypted++;
        }
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        console.error('[db] migration v27 companies.extra_headers FAILED:', e.message);
        throw e;
      }
      console.log(`[db] migration v27 — companies.extra_headers: encrypted ${encrypted} rows (skipped ${skipped} already-encrypted)`);
  }},
  { version: 28, name: 'companies-parent-id', up: () => {
      // #540 - a Provider connection is a child company (parent_id set). NULL =
      // top-level distributor / plain single-system company. The REFERENCES is
      // declared in schema.sql for fresh DBs; ALTER adds a bare column here on
      // existing ones (SQLite ALTER cannot add an inline FK, and the app
      // enforces the parent/child rule anyway).
      _safeAlter('ALTER TABLE companies ADD COLUMN parent_id TEXT');
  }},
  { version: 29, name: 'tester-credentials-per-provider', up: () => {
      // #540 - per-tester, per-provider credentials. The credential fields and
      // token cache used to live on the users row (one set per tester); with
      // distributor/provider companies a tester has one set per company tested.
      // Create the (user_id, company_id) table and copy each existing user's
      // credentials into a row for their OWN company. Values are AES-GCM
      // (enc:v1:) envelopes already, so they are copied verbatim - no
      // re-encryption. The users.* credential columns are left dormant for one
      // release as a rollback cushion and dropped in a later migration.
      // Idempotent: only inserts a (user, own-company) row not already present.
      try {
        db.exec(`CREATE TABLE IF NOT EXISTS tester_credentials (
          user_id                 TEXT NOT NULL REFERENCES users(id)     ON DELETE CASCADE,
          company_id              TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
          auth_mode               TEXT NOT NULL DEFAULT 'bearer',
          access_token_enc        TEXT,
          client_id_enc           TEXT,
          client_secret_enc       TEXT,
          token_url               TEXT,
          oauth_profile           TEXT NOT NULL DEFAULT 'oauth2_basic',
          oauth_scope             TEXT,
          oauth_extra_enc         TEXT,
          oauth_custom_template   TEXT,
          cached_token_enc        TEXT,
          cached_token_expires_at TEXT,
          cached_token_cred_fp    TEXT,
          requestor_enc           TEXT,
          subscription_key_enc    TEXT,
          updated_at              TEXT NOT NULL DEFAULT (datetime('now')),
          PRIMARY KEY (user_id, company_id)
        )`);
      } catch (_e) { /* benign if already exists (schema.sql creates it on fresh DBs) */ }
      try {
        db.exec(`INSERT INTO tester_credentials
            (user_id, company_id, auth_mode, access_token_enc, client_id_enc, client_secret_enc,
             token_url, oauth_profile, oauth_scope, oauth_extra_enc, oauth_custom_template,
             cached_token_enc, cached_token_expires_at, cached_token_cred_fp,
             requestor_enc, subscription_key_enc)
          SELECT u.id, u.company_id, u.auth_mode, u.access_token_enc, u.client_id_enc, u.client_secret_enc,
             u.token_url, u.oauth_profile, u.oauth_scope, u.oauth_extra_enc, u.oauth_custom_template,
             u.cached_token_enc, u.cached_token_expires_at, u.cached_token_cred_fp,
             u.requestor_enc, u.subscription_key_enc
          FROM users u
          WHERE EXISTS (SELECT 1 FROM companies c WHERE c.id = u.company_id)
            AND NOT EXISTS (
            SELECT 1 FROM tester_credentials tc WHERE tc.user_id = u.id AND tc.company_id = u.company_id
          )`);
        // A user whose company row is gone (possible only where foreign keys
        // were once off) has nowhere to put credentials; skip it, say so.
        const orphans = db.prepare(`SELECT COUNT(*) AS n FROM users u
          WHERE NOT EXISTS (SELECT 1 FROM companies c WHERE c.id = u.company_id)`).get().n;
        if (orphans) console.warn(`[db] migration v29: skipped ${orphans} user(s) whose company no longer exists`);
      } catch (e) {
        console.error('[db] migration v29 tester_credentials backfill FAILED:', e.message);
        throw e;
      }
  }},
  { version: 30, name: 'provider-access', up: () => {
      // #540 - which testers may use which provider (child company). A provider
      // is visible to Test Managers of its distributor always; to a tester only
      // if listed here. The distributor's OWN company is not listed - access to
      // it stays the existing tenant membership (users.company_id).
      try {
        db.exec(`CREATE TABLE IF NOT EXISTS provider_access (
          company_id  TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
          user_id     TEXT NOT NULL REFERENCES users(id)     ON DELETE CASCADE,
          granted_at  TEXT NOT NULL DEFAULT (datetime('now')),
          granted_by  TEXT,
          PRIMARY KEY (company_id, user_id)
        )`);
      } catch (_e) { /* benign if already exists */ }
  }},
  { version: 31, name: 'finding-suggestions', up: () => {
      // #735 - candidate findings drawn from a batch's failures, waiting for a
      // Test Manager's decision. A table of their own, not a status of
      // `finding`: every reader of `finding` (the page, the known-deviation
      // projection, the export) would otherwise have to leave drafts out.
      // group_key identifies the failure across batches, so a rejected one,
      // or one marked as OSCAR's, is not suggested again.
      db.exec(`CREATE TABLE IF NOT EXISTS finding_suggestion (
        id                 TEXT PRIMARY KEY,
        company_id         TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        group_key          TEXT NOT NULL,
        state              TEXT NOT NULL DEFAULT 'draft',
        draft              TEXT NOT NULL,
        scenarios          TEXT,
        runs               TEXT,
        occurrences        INTEGER NOT NULL DEFAULT 0,
        maybe_finding_id   TEXT,
        finding_id         TEXT,
        last_batch_id      TEXT,
        decided_by         TEXT,
        decided_at         TEXT,
        created_at         TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at         TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE (company_id, group_key)
      )`);
      db.exec('CREATE INDEX IF NOT EXISTS idx_finding_suggestion_company ON finding_suggestion(company_id, state)');
  }},
  { version: 32, name: 'ai-analysis-access', up: () => {
      // #801 - the AI analysis of results. The administrator's switch is per
      // top-level company; a Test Manager's request (one row per company and
      // user, updated in place: the audit log keeps the history) records the
      // text accepted, by version and hash, and the administrator's decision.
      _safeAlter('ALTER TABLE companies ADD COLUMN ai_analysis_enabled INTEGER NOT NULL DEFAULT 0');
      db.exec(`CREATE TABLE IF NOT EXISTS ai_access_request (
        id            TEXT PRIMARY KEY,
        company_id    TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        user_id       TEXT NOT NULL REFERENCES users(id)     ON DELETE CASCADE,
        state         TEXT NOT NULL DEFAULT 'pending',
        text_version  INTEGER NOT NULL,
        text_hash     TEXT NOT NULL,
        accepted_at   TEXT NOT NULL DEFAULT (datetime('now')),
        decided_by    TEXT,
        decided_at    TEXT,
        reason        TEXT,
        created_at    TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE (company_id, user_id)
      )`);
      db.exec('CREATE INDEX IF NOT EXISTS idx_ai_access_request_state ON ai_access_request(state)');
  }},
  { version: 33, name: 'ai-config', up: () => {
      // #801 PR 2 - a Test Manager's AI service, per company or provider, as
      // their access is: one row per (company or provider, user). The key is
      // encrypted (encrypt(), like the OSDM credentials) and never read back
      // to a browser. tested_* name what the last successful test reached.
      db.exec(`CREATE TABLE IF NOT EXISTS ai_config (
        company_id         TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        user_id            TEXT NOT NULL REFERENCES users(id)     ON DELETE CASCADE,
        connector          TEXT NOT NULL,
        base_url           TEXT NOT NULL,
        model              TEXT NOT NULL,
        api_key_enc        TEXT,
        monthly_token_cap  INTEGER,
        instruction        TEXT,
        tested_at          TEXT,
        tested_base_url    TEXT,
        tested_model       TEXT,
        created_at         TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at         TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (company_id, user_id)
      )`);
  }},
  { version: 34, name: 'ai-analysis', up: () => {
      // #801 PR 3 - an AI analysis of one batch or two compared. The result is
      // encrypted; input_hash is the sha256 of exactly what was sent (the
      // content itself is not kept). Read by every Test Manager who may use
      // the company or provider (company_id), through canUseCompany().
      db.exec(`CREATE TABLE IF NOT EXISTS ai_analysis (
        id             TEXT PRIMARY KEY,
        company_id     TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        user_id        TEXT NOT NULL REFERENCES users(id)     ON DELETE CASCADE,
        mode           TEXT NOT NULL,
        batch_a        TEXT NOT NULL,
        batch_b        TEXT,
        language       TEXT NOT NULL,
        connector      TEXT NOT NULL,
        model          TEXT NOT NULL,
        input_hash     TEXT NOT NULL,
        input_chars    INTEGER NOT NULL,
        summarised     INTEGER NOT NULL DEFAULT 0,
        status         TEXT NOT NULL DEFAULT 'running',
        input_tokens   INTEGER,
        output_tokens  INTEGER,
        result_enc     TEXT,
        error          TEXT,
        created_at     TEXT NOT NULL DEFAULT (datetime('now')),
        finished_at    TEXT
      )`);
      db.exec('CREATE INDEX IF NOT EXISTS idx_ai_analysis_company ON ai_analysis(company_id, created_at)');
      db.exec('CREATE INDEX IF NOT EXISTS idx_ai_analysis_user ON ai_analysis(user_id, created_at)');
  }},
  { version: 35, name: 'provider-checklist', up: () => {
      // #827 PR A - the answers of a company's or provider's filled set-up
      // checklist (the Word file of #795), one row per company or provider,
      // encrypted. Never the API Config or contact answers
      // (utils/checklistAnswers.js keptAnswers). Told to the AI analysis.
      db.exec(`CREATE TABLE IF NOT EXISTS provider_checklist (
        company_id     TEXT PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
        answers_enc    TEXT NOT NULL,
        answer_count   INTEGER NOT NULL,
        file_name      TEXT,
        imported_by    TEXT REFERENCES users(id) ON DELETE SET NULL,
        imported_at    TEXT NOT NULL DEFAULT (datetime('now'))
      )`);
  }},
  { version: 36, name: 'ai-model-cost', up: () => {
      // #831 - the cost of each AI analysis (US dollars, at the model's list
      // price when it ended), the hash of its input without the model (two
      // models asked the same thing share it), and the Test Manager's price
      // per million tokens for a model OSCAR has no price for.
      _safeAlter('ALTER TABLE ai_analysis ADD COLUMN cost_usd REAL');
      _safeAlter('ALTER TABLE ai_analysis ADD COLUMN content_hash TEXT');
      _safeAlter('ALTER TABLE ai_config ADD COLUMN price_input REAL');
      _safeAlter('ALTER TABLE ai_config ADD COLUMN price_output REAL');
  }},
  { version: 37, name: 'reference-configuration', up: () => {
      // #838 - a company or provider that follows a reference configuration
      // of the repository (simulator-alpha…), and the version of it the last
      // update applied (sha256 of the reference and its data file).
      _safeAlter('ALTER TABLE companies ADD COLUMN reference_name TEXT');
      _safeAlter('ALTER TABLE companies ADD COLUMN reference_version TEXT');
      _safeAlter('ALTER TABLE companies ADD COLUMN reference_applied_at TEXT');
  }},
  { version: 38, name: 'api-keys', up: () => {
      // #503 - read-only API keys, one company or provider each, made by a
      // Test Manager. Only the sha256 of the secret is kept; the prefix finds
      // the row and is shown on the page. A key dies with its creator.
      db.exec(`CREATE TABLE IF NOT EXISTS api_key (
        id            TEXT PRIMARY KEY,
        company_id    TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        created_by    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name          TEXT NOT NULL,
        prefix        TEXT NOT NULL UNIQUE,
        secret_hash   TEXT NOT NULL,
        scopes        TEXT NOT NULL,
        created_at    TEXT NOT NULL DEFAULT (datetime('now')),
        expires_at    TEXT NOT NULL,
        last_used_at  TEXT,
        revoked_at    TEXT,
        revoked_by    TEXT REFERENCES users(id) ON DELETE SET NULL
      )`);
      db.exec('CREATE INDEX IF NOT EXISTS idx_api_key_company ON api_key(company_id, created_at)');
  }},
  { version: 39, name: 'ai-setup', up: () => {
      // #848 - how a Test Manager's AI service is used across a distributor
      // and its providers: 'shared' (one service, the distributor's row of
      // ai_config, for every company or provider) or 'per_provider' (each its
      // own row, the #801 behaviour). No row reads as 'shared'. A Test Manager
      // who already has a service on a provider keeps 'per_provider', so no
      // analysis changes service with this migration.
      db.exec(`CREATE TABLE IF NOT EXISTS ai_setup (
        company_id  TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        user_id     TEXT NOT NULL REFERENCES users(id)     ON DELETE CASCADE,
        mode        TEXT NOT NULL CHECK (mode IN ('shared', 'per_provider')),
        updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (company_id, user_id)
      )`);
      db.exec(`INSERT OR IGNORE INTO ai_setup (company_id, user_id, mode)
               SELECT DISTINCT c.parent_id, a.user_id, 'per_provider'
                 FROM ai_config a JOIN companies c ON c.id = a.company_id
                WHERE c.parent_id IS NOT NULL`);
  }},
  { version: 40, name: 'checklist-import', up: () => {
      // #862 - every provider checklist imported in Test Config, kept with
      // its date: its answers (encrypted; never the api.* and meta.* ones),
      // the file's name and sha256, and what became of it. An import changes
      // nothing until a Test Manager applies it; applying writes the Test
      // Framework and the Test Data, and makes it the provider_checklist the
      // AI analysis is told about.
      db.exec(`CREATE TABLE IF NOT EXISTS checklist_import (
        id            TEXT PRIMARY KEY,
        company_id    TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        answers_enc   TEXT NOT NULL,
        answer_count  INTEGER NOT NULL,
        file_name     TEXT,
        file_sha256   TEXT NOT NULL,
        imported_by   TEXT REFERENCES users(id) ON DELETE SET NULL,
        imported_at   TEXT NOT NULL DEFAULT (datetime('now')),
        status        TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'applied', 'discarded')),
        decided_by    TEXT REFERENCES users(id) ON DELETE SET NULL,
        decided_at    TEXT
      )`);
      db.exec('CREATE INDEX IF NOT EXISTS idx_checklist_import_company ON checklist_import(company_id, imported_at)');
  }},
  { version: 41, name: 'run-sharing', up: () => {
      // #901 - a distributor's provider linked to the company that operates
      // it (one per provider), accepted by that company's Test Manager before
      // anything is shared; and the runs shared with it, one row per run and
      // company, revocable. A share counts only while its link is accepted.
      db.exec(`CREATE TABLE IF NOT EXISTS provider_operator (
        provider_id   TEXT PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
        operator_id   TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        status        TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'accepted', 'refused')),
        requested_by  TEXT REFERENCES users(id) ON DELETE SET NULL,
        requested_at  TEXT NOT NULL DEFAULT (datetime('now')),
        decided_by    TEXT REFERENCES users(id) ON DELETE SET NULL,
        decided_at    TEXT
      )`);
      db.exec('CREATE INDEX IF NOT EXISTS idx_provider_operator_operator ON provider_operator(operator_id)');
      db.exec(`CREATE TABLE IF NOT EXISTS run_share (
        run_id        TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        company_id    TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        shared_by     TEXT REFERENCES users(id) ON DELETE SET NULL,
        shared_at     TEXT NOT NULL DEFAULT (datetime('now')),
        revoked_by    TEXT REFERENCES users(id) ON DELETE SET NULL,
        revoked_at    TEXT,
        PRIMARY KEY (run_id, company_id)
      )`);
      db.exec('CREATE INDEX IF NOT EXISTS idx_run_share_company ON run_share(company_id, shared_at)');
  }},
  { version: 42, name: 'run-versions', up: () => {
      // #956 - what a run was made with, so that a coverage report can say
      // which results to make again: the server and collection versions, and
      // a hash of the scenario's content. Older runs leave them null.
      _safeAlter('ALTER TABLE runs ADD COLUMN server_version TEXT');
      _safeAlter('ALTER TABLE runs ADD COLUMN collection_version TEXT');
      _safeAlter('ALTER TABLE runs ADD COLUMN scenario_hash TEXT');
      _safeAlter('ALTER TABLE runs ADD COLUMN scenario_code TEXT');   // migration 1's, for the index
      db.exec('CREATE INDEX IF NOT EXISTS idx_runs_company_scenario ON runs(company_id, scenario_code, queued_at)');
  }},
  { version: 43, name: 'coverage-reports', up: () => {
      // #972 part 4 - a coverage report published by a Test Manager: numbered
      // per company or provider, frozen (the report and its comparison with
      // the previous shared report, encrypted), shared with the certifier
      // (which shares its runs) and possibly withdrawn. run_ids and summary
      // hold run UUIDs and counts only.
      db.exec(`CREATE TABLE IF NOT EXISTS coverage_report (
        id             TEXT PRIMARY KEY,
        company_id     TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        number         INTEGER NOT NULL,
        days           INTEGER NOT NULL,
        content        TEXT NOT NULL,
        comparison     TEXT,
        compared_with  TEXT,
        run_ids        TEXT NOT NULL,
        summary        TEXT,
        created_by     TEXT NOT NULL,
        created_at     TEXT NOT NULL DEFAULT (datetime('now')),
        shared_at      TEXT,
        shared_by      TEXT,
        withdrawn_at   TEXT,
        withdrawn_by   TEXT,
        UNIQUE (company_id, number)
      )`);
      db.exec('CREATE INDEX IF NOT EXISTS idx_coverage_report_shared ON coverage_report(shared_at)');
  }},
  { version: 44, name: 'finding-positions', up: () => {
      // #994 - the provider's position on a point of the coverage, kept on
      // the point's finding: which one (pointPositions.js), who took it (the
      // user's e-mail and role) and when, with its comment (also in the
      // finding's thread).
      _safeAlter('ALTER TABLE finding ADD COLUMN position TEXT');
      _safeAlter('ALTER TABLE finding ADD COLUMN position_by TEXT');
      _safeAlter('ALTER TABLE finding ADD COLUMN position_role TEXT');
      _safeAlter('ALTER TABLE finding ADD COLUMN position_at TEXT');
      _safeAlter('ALTER TABLE finding ADD COLUMN position_comment TEXT');
  }},
  { version: 45, name: 'run-batch-selection', up: () => {
      // #1029 PR 3 - what a batch chosen at launch ran: its selection (the
      // filters and values of utils/runFilters.js, no person, no secret), so
      // that the dashboard can say it. One row per batch launched with a
      // selection; a batch from the run list has none.
      db.exec(`CREATE TABLE IF NOT EXISTS run_batch (
        batch_id    TEXT PRIMARY KEY,
        company_id  TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        selection   TEXT NOT NULL,
        created_at  TEXT NOT NULL DEFAULT (datetime('now'))
      )`);
  }},
  { version: 46, name: 'sessions-valid-after', up: () => {
      // A session signed before this time (seconds, as a JWT's iat) is
      // refused: set when the user's password, role or company changes.
      _safeAlter('ALTER TABLE users ADD COLUMN sessions_valid_after INTEGER');
  }},
  { version: 47, name: 'intrusion-detection', up: () => {
      // An answer meant to attack OSCAR, met during a run (utils/intrusion.js):
      // which run, company and user, what kind, at which step and when; never
      // the answer. The company's endpoint is suspended until a Test Manager
      // resumes it (resumed_at / resumed_by close the event).
      db.exec(`CREATE TABLE IF NOT EXISTS security_event (
        id          TEXT PRIMARY KEY,
        run_id      TEXT NOT NULL,
        company_id  TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        user_id     TEXT,
        kind        TEXT NOT NULL,
        step        TEXT,
        detected_at TEXT NOT NULL DEFAULT (datetime('now')),
        resumed_at  TEXT,
        resumed_by  TEXT
      )`);
      db.exec('CREATE UNIQUE INDEX IF NOT EXISTS security_event_run ON security_event(run_id)');
      _safeAlter('ALTER TABLE companies ADD COLUMN endpoint_suspended_at TEXT');
      _safeAlter('ALTER TABLE companies ADD COLUMN endpoint_suspended_reason TEXT');
  }},
  { version: 48, name: 'credentials-endpoint', up: () => {
      // The origin of the OSDM endpoint a tester's credentials were saved for
      // (utils/credentialEndpoint.js): they go to no other. Existing rows get
      // their company's endpoint now, so nobody has to save again today.
      _safeAlter('ALTER TABLE tester_credentials ADD COLUMN credentials_endpoint TEXT');
      const rows = db.prepare(`SELECT tc.user_id, tc.company_id, c.api_base FROM tester_credentials tc
                                 JOIN companies c ON c.id = tc.company_id`).all();
      const set = db.prepare('UPDATE tester_credentials SET credentials_endpoint = ? WHERE user_id = ? AND company_id = ?');
      for (const r of rows) {
        let origin = null;
        try { origin = r.api_base ? new URL(String(r.api_base).trim()).origin : null; } catch { origin = null; }
        set.run(origin, r.user_id, r.company_id);
      }
  }},
  { version: 49, name: 'access-requests', up: () => {
      // Access asked by a visitor (utils/accessRequests.js): no company list is
      // shown; the request names the company in the visitor's own words, an
      // administrator places it, a Test Manager of that company confirms it.
      db.exec(`CREATE TABLE IF NOT EXISTS access_request (
        id               TEXT PRIMARY KEY,
        email            TEXT NOT NULL UNIQUE,
        full_name        TEXT NOT NULL,
        company_text     TEXT NOT NULL,
        token            TEXT UNIQUE,
        token_expires_at TEXT,
        state            TEXT NOT NULL DEFAULT 'unverified',
        verified_at      TEXT,
        company_id       TEXT REFERENCES companies(id) ON DELETE CASCADE,
        assigned_at      TEXT,
        created_at       TEXT NOT NULL DEFAULT (datetime('now'))
      )`);
      // Links already sent under the old registration keep working: they
      // become requests naming the company that was picked from the list.
      db.exec(`INSERT OR IGNORE INTO access_request (id, email, full_name, company_text, token, token_expires_at, state, created_at)
               SELECT id, email, '', company_name, token, expires_at, 'unverified', created_at FROM pending_registrations`);
      db.exec('DELETE FROM pending_registrations');
  }},
  { version: 50, name: 'certifiers-in-the-platform-company', up: () => {
      // Certifiers belong to the UIC (decision 3): the platform company, like
      // administrators. A certifier of another company moves there; their
      // sessions end with the move. Without a platform company yet, nothing
      // to move: it is made, with its first platform account, at run time.
      const platform = db.prepare("SELECT id FROM companies WHERE slug = 'platform-root'").get();
      if (!platform) return;
      db.prepare(`UPDATE users SET company_id = ?, sessions_valid_after = CAST(strftime('%s','now') AS INTEGER)
                   WHERE role = 'certification_user' AND company_id != ?`).run(platform.id, platform.id);
  }},
  { version: 51, name: 'platform-company-named-uic', up: () => {
      // The company of administrators and certifiers is the UIC's (decision
      // 3): it is named so. A name an administrator already changed is kept.
      db.prepare(`UPDATE companies SET name = 'UIC' WHERE slug = 'platform-root' AND name = 'OSCAR Platform'`).run();
  }},
  { version: 52, name: 'run-assertions-suite-index', up: () => {
      // Deleting a run's suites looks for their checks by suite: without this
      // index each suite read the whole table, and deleting an account with
      // many runs held the server for minutes.
      db.exec('CREATE INDEX IF NOT EXISTS idx_run_assertions_suite ON run_assertions(suite_id)');
  }},
  { version: 53, name: 'run-assertions-run-passed-index', up: () => {
      // The Run page's counts (and the coverage) count each latest run's
      // failed checks: with (run_id) alone every check's whole row was read,
      // 9 s while runs were going on production's data (#1202). The index on
      // (run_id, passed) answers that count by itself, and it starts with
      // run_id, so it replaces the old one: the table keeps as many indexes
      // to update at each write. schema.sql creates it at start; this removes
      // the old one, once.
      db.exec('CREATE INDEX IF NOT EXISTS idx_run_assertions_run_passed ON run_assertions(run_id, passed)');
      db.exec('DROP INDEX IF EXISTS idx_run_assertions_run');
  }},
  { version: 54, name: 'runs-list-indexes', up: () => {
      // The Dashboard's list of runs (#1227): its page is the company's
      // newest runs, and with (company_id) alone every run of the company was
      // read and sorted; its whole batches read `batch_id IN (…)`, which no
      // index held. Here, not in schema.sql: batch_id is a column migration 4
      // adds, and schema.sql runs before the migrations. A database marked
      // past migration 4 without that column (the upgrade tests build one)
      // gets it first; on any other the ALTER is a duplicate, and ignored.
      // status and user_id ride along: the list's total and a tester's page
      // are then read from the index alone, without a row a run.
      _safeAlter('ALTER TABLE runs ADD COLUMN batch_id TEXT');
      db.exec('CREATE INDEX IF NOT EXISTS idx_runs_company_queued ON runs(company_id, queued_at, id, status, user_id)');
      db.exec('CREATE INDEX IF NOT EXISTS idx_runs_company_batch ON runs(company_id, batch_id)');
  }},
  { version: 55, name: 'active-runs-index-fewer-check-indexes', up: () => {
      // #1239. The queue panel reads a company's queued and running runs every
      // 3 s: a partial index holds those runs only (schema.sql makes it at
      // start; here for a database already past it).
      db.exec("CREATE INDEX IF NOT EXISTS idx_runs_active ON runs(company_id, queued_at) WHERE status IN ('QUEUED', 'RUNNING')");
      // (company_id) alone is a prefix of idx_runs_company_queued (migration
      // 54), which also serves the cascade from companies.
      db.exec('DROP INDEX IF EXISTS idx_runs_company_id');
      // Each stored check updated 7 indexes. (company_id) alone is a prefix of
      // idx_run_assertions_key, which serves the cascade and a company's
      // deletion; no query reads (company_id, category) or (company_id,
      // domain): the category and domain filters read a run's or a request's
      // checks, by their own indexes. Every query on the two tables was read
      // with EXPLAIN QUERY PLAN first (db-indexes.test.js keeps a few).
      db.exec('DROP INDEX IF EXISTS idx_run_assertions_company');
      db.exec('DROP INDEX IF EXISTS idx_run_assertions_category');
      db.exec('DROP INDEX IF EXISTS idx_run_assertions_domain');
  }},
  { version: 56, name: 'checks-indexed-by-company-not-by-text', up: () => {
      // #1295. The checks' index (company_id, assertion_key) is sorted by the
      // text of the check: each check of a run landed on a page of its own, 860
      // pages of log a run on a database of 7.7 million checks, 94 without it.
      // The trends read by run now (checkTrends.js); the cascade from a deleted
      // company takes (company_id) alone, which migration 55 had removed as a
      // prefix of the other. The swap reads the old index and every check, so
      // it is made here only on a database small enough (checkIndexes.js): a
      // larger one keeps the old index, and an operator runs the command. Not
      // in schema.sql, which runs at every start and would make the new index,
      // or the old one again, on a database of any size.
      checkIndexes.swapAtStart(db);
  }},
  { version: 57, name: 'api-accounts', up: () => {
      // #1342 (D1) - a Company API account: a user of the role api_client,
      // which never signs in to the pages, plus its name and state here. Its
      // company is the distributor; the providers it may use are rows of
      // provider_access, as a tester's. A suspended account is users.status
      // 'suspended', with the time and the Test Manager here.
      db.exec(`CREATE TABLE IF NOT EXISTS api_account (
        user_id       TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        company_id    TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        name          TEXT NOT NULL,
        created_by    TEXT REFERENCES users(id) ON DELETE SET NULL,
        created_at    TEXT NOT NULL DEFAULT (datetime('now')),
        suspended_at  TEXT,
        suspended_by  TEXT REFERENCES users(id) ON DELETE SET NULL
      )`);
      db.exec('CREATE INDEX IF NOT EXISTS idx_api_account_company ON api_account(company_id, created_at)');
  }},
  { version: 58, name: 'api-account-keys', up: () => {
      // #1342 (D2) - a Company API account signs in with private_key_jwt: the
      // public keys its company gave (two at once at most, for a rotation),
      // never a private key or a secret. And the assertion ids already used,
      // kept until the assertion expires, so none is accepted twice.
      db.exec(`CREATE TABLE IF NOT EXISTS api_account_key (
        id            TEXT PRIMARY KEY,
        user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        company_id    TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        alg           TEXT NOT NULL,
        public_key    TEXT NOT NULL,
        fingerprint   TEXT NOT NULL,
        created_by    TEXT REFERENCES users(id) ON DELETE SET NULL,
        created_at    TEXT NOT NULL DEFAULT (datetime('now')),
        last_used_at  TEXT,
        revoked_at    TEXT,
        revoked_by    TEXT REFERENCES users(id) ON DELETE SET NULL
      )`);
      db.exec('CREATE INDEX IF NOT EXISTS idx_api_account_key_user ON api_account_key(user_id, created_at)');
      db.exec(`CREATE TABLE IF NOT EXISTS api_assertion_jti (
        user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        jti         TEXT NOT NULL,
        expires_at  INTEGER NOT NULL,
        PRIMARY KEY (user_id, jti)
      )`);
      db.exec('CREATE INDEX IF NOT EXISTS idx_api_assertion_jti_expiry ON api_assertion_jti(expires_at)');
  }},
  { version: 59, name: 'test-requests', up: () => {
      // #1342 PR 3 - a test request: one call of POST /v1/api/test-requests by
      // a Company API account, one batch per provider it names. `request` is
      // what it asked (providers, scenarios or selection), `batches` per
      // provider its batch id and the codes it did not find there. An
      // Idempotency-Key is the account's own: asked again, the same request
      // answers the same test request.
      db.exec(`CREATE TABLE IF NOT EXISTS test_request (
        id               TEXT PRIMARY KEY,
        user_id          TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        company_id       TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        reference        TEXT,
        idempotency_key  TEXT,
        request_hash     TEXT NOT NULL,
        request          TEXT NOT NULL,
        batches          TEXT,
        created_at       TEXT NOT NULL DEFAULT (datetime('now'))
      )`);
      db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_test_request_key ON test_request(user_id, idempotency_key) WHERE idempotency_key IS NOT NULL');
      db.exec('CREATE INDEX IF NOT EXISTS idx_test_request_user ON test_request(user_id, created_at)');
      db.exec('CREATE INDEX IF NOT EXISTS idx_test_request_company ON test_request(company_id)');
  }},
  { version: 60, name: 'test-suites', up: () => {
      // #1342 PR 4 - a named suite: a series of tests the distributor names
      // once and asks by its name through the API. A selection (the Run
      // page's filters), a list of codes, or both, as JSON.
      db.exec(`CREATE TABLE IF NOT EXISTS test_suite (
        id          TEXT PRIMARY KEY,
        company_id  TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        name        TEXT NOT NULL,
        selection   TEXT,
        codes       TEXT,
        created_by  TEXT REFERENCES users(id) ON DELETE SET NULL,
        created_at  TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at  TEXT
      )`);
      db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_test_suite_name ON test_suite(company_id, lower(name))');
  }},
  { version: 61, name: 'warning-lines-kept', up: () => {
      // The readers of a run's warnings walked its whole log (run_events has
      // one index, by run). The writer of the log now keeps each warning line
      // in run_warning_lines too (schema.sql: a new, small table), and the
      // runner marks a run when it starts. 0 for every run of before: those
      // are read from their log, as they were. Adding a column with a
      // constant default rewrites no row. No index is made on run_events: it
      // is the largest table, and making one reads it whole with the server
      // unable to write meanwhile.
      _safeAlter('ALTER TABLE runs ADD COLUMN warn_lines_kept INTEGER NOT NULL DEFAULT 0');
  }},
  { version: 62, name: 'two-factor', up: () => {
      // A second factor (#1414, api/helpers/mfa.js): the TOTP secret,
      // encrypted; the one being set up, until its first code; when it was
      // turned on; the last step accepted (a code is never accepted twice);
      // the wrong codes of the current window. Administrators must have one
      // from now on: their sessions signed before this update end, so the
      // next sign-in asks for it.
      _safeAlter('ALTER TABLE users ADD COLUMN mfa_secret_enc TEXT');
      _safeAlter('ALTER TABLE users ADD COLUMN mfa_pending_enc TEXT');
      _safeAlter('ALTER TABLE users ADD COLUMN mfa_enabled_at TEXT');
      _safeAlter('ALTER TABLE users ADD COLUMN mfa_last_step INTEGER');
      _safeAlter('ALTER TABLE users ADD COLUMN mfa_failures INTEGER NOT NULL DEFAULT 0');
      _safeAlter('ALTER TABLE users ADD COLUMN mfa_failures_since INTEGER');
      db.exec("UPDATE users SET sessions_valid_after = CAST(strftime('%s','now') AS INTEGER) WHERE role = 'administrator'");
  }},
  { version: 63, name: 'login-lock', up: () => {
      // The sign-in's lock per e-mail address (#1421, api/helpers/loginLock.js):
      // one row per address, by the SHA-256 of the address, whether it has an
      // account or not: wrong passwords of the window, the lock's end, its
      // place in a series. A row is removed once it no longer matters
      // (expires_at), so addresses typed at random do not pile up.
      db.exec(`CREATE TABLE IF NOT EXISTS login_lock (
        email_hash     TEXT PRIMARY KEY,
        failures       INTEGER NOT NULL DEFAULT 0,
        failures_since INTEGER NOT NULL DEFAULT 0,
        locked_until   INTEGER NOT NULL DEFAULT 0,
        lock_level     INTEGER NOT NULL DEFAULT 0,
        expires_at     INTEGER NOT NULL
      )`);
      db.exec('CREATE INDEX IF NOT EXISTS idx_login_lock_expires ON login_lock(expires_at)');
  }},
  { version: 64, name: 'link-tokens-kept-as-hash', up: () => {
      // #1477: the token of a link sent by e-mail (a password reset, a first
      // sign-in, an address confirmation) is kept as its SHA-256
      // (utils/linkTokens.js), never as itself. The rows stored before are
      // converted here, so a link already sent keeps working. A token is a
      // UUID of 36 characters and its hash has 64: a row already converted
      // is left as it is. The hash is written out here, not required from
      // the module: a migration that ran never changes.
      const { createHash } = require('node:crypto');
      const kept = (token) => createHash('sha256').update(String(token), 'utf8').digest('hex');
      const hasTable = db.prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = ?");
      // A table that is not there has nothing to convert.
      const convert = (table, selectSql, updateSql) => {
        if (!hasTable.get(table)) return;
        const update = db.prepare(updateSql);
        for (const row of db.prepare(selectSql).all()) update.run(kept(row.token), row.id);
      };
      convert('password_reset_tokens',
        'SELECT id, token FROM password_reset_tokens WHERE token IS NOT NULL AND length(token) <> 64',
        'UPDATE password_reset_tokens SET token = ? WHERE id = ?');
      convert('access_request',
        'SELECT id, token FROM access_request WHERE token IS NOT NULL AND length(token) <> 64',
        'UPDATE access_request SET token = ? WHERE id = ?');
      // The registrations of before 1.11.465: no route reads them any more.
      convert('pending_registrations',
        'SELECT id, token FROM pending_registrations WHERE token IS NOT NULL AND length(token) <> 64',
        'UPDATE pending_registrations SET token = ? WHERE id = ?');
  }},
  { version: 65, name: 'known-browsers', up: () => {
      // #1487: the browsers that have signed in to an account
      // (api/helpers/knownBrowsers.js). One row per browser and account: the
      // SHA-256 of the token the browser's cookie holds, the SHA-256 of the
      // account's address (as login_lock keeps it: no address, no user id),
      // and that browser's own count of wrong passwords (#1421), in the
      // columns of login_lock. Times are seconds. A row goes 90 days after
      // the browser's last sign-in (expires_at), or with a password reset.
      db.exec(`CREATE TABLE IF NOT EXISTS known_browser (
        token_hash     TEXT PRIMARY KEY,
        email_hash     TEXT NOT NULL,
        created_at     INTEGER NOT NULL,
        last_used_at   INTEGER NOT NULL,
        expires_at     INTEGER NOT NULL,
        failures       INTEGER NOT NULL DEFAULT 0,
        failures_since INTEGER NOT NULL DEFAULT 0,
        locked_until   INTEGER NOT NULL DEFAULT 0,
        lock_level     INTEGER NOT NULL DEFAULT 0
      )`);
      db.exec('CREATE INDEX IF NOT EXISTS idx_known_browser_email ON known_browser(email_hash)');
      db.exec('CREATE INDEX IF NOT EXISTS idx_known_browser_expires ON known_browser(expires_at)');
  }},
  { version: 66, name: 'company-link-codes', up: () => {
      // #1491: the code a company gives another company that tests its OSDM
      // system, so that one links its provider to it (utils/linkCode.js). A
      // company gets its code the first time it is read, so none is made
      // here; no two companies share one.
      _safeAlter('ALTER TABLE companies ADD COLUMN link_code TEXT');
      db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_companies_link_code ON companies(link_code) WHERE link_code IS NOT NULL');
  }},
  { version: 67, name: 'code-pause', up: () => {
      // #1493: the pause after wrong two-factor codes follows the rules of
      // the sign-in's pause (utils/loginLock.js). The account's count keeps
      // its two columns of migration 62 and gets the pause's end and its
      // place in a series; a browser known for the account (#1487) gets a
      // count of wrong codes of its own, used once it has signed in with a
      // code (code_proved_at). Times are seconds.
      _safeAlter('ALTER TABLE users ADD COLUMN mfa_locked_until INTEGER NOT NULL DEFAULT 0');
      _safeAlter('ALTER TABLE users ADD COLUMN mfa_lock_level INTEGER NOT NULL DEFAULT 0');
      for (const column of ['code_proved_at', 'code_failures', 'code_failures_since', 'code_locked_until', 'code_lock_level']) {
        _safeAlter(`ALTER TABLE known_browser ADD COLUMN ${column} INTEGER NOT NULL DEFAULT 0`);
      }
  }},
  { version: 68, name: 'public-form-mails', up: () => {
      // #1497: the e-mails the two public forms send are counted per address.
      // An account: its reset e-mails of the hour. A request for access that
      // is not confirmed: its confirmation e-mails of the day. And the link
      // of an invitation is told from a reset link (welcome), so that a reset
      // asked from the form does not undo it. A table that is not there (an
      // old test database) has nothing to count.
      const hasTable = db.prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = ?");
      const add = (table, column) => {
        if (hasTable.get(table)) _safeAlter(`ALTER TABLE ${table} ADD COLUMN ${column} INTEGER NOT NULL DEFAULT 0`);
      };
      add('users', 'reset_mails');
      add('users', 'reset_mails_since');
      add('access_request', 'mails');
      add('access_request', 'mails_since');
      add('password_reset_tokens', 'welcome');
  }},
  { version: 69, name: 'runs-of-a-user-by-date', up: () => {
      // #221 review. A Company API account reads the runs it launched, newest
      // first (GET /v1/api/runs): with (user_id) alone every run of the
      // account was read and sorted at each call. This index gives them in
      // date order; id and status ride along, so the page and its total are
      // read from the index alone, as idx_runs_company_queued (migration 54)
      // does for a company. schema.sql makes it at start; here for a database
      // already there, which needs the two steps below as well.
      db.exec('CREATE INDEX IF NOT EXISTS idx_runs_user_queued ON runs(user_id, queued_at, id, status)');
      countedIfStatistics('idx_runs_user_queued', 'runs');
      // (user_id) alone is a prefix of it, which also serves the look from
      // users when one is deleted. schema.sql no longer makes it.
      db.exec('DROP INDEX IF EXISTS idx_runs_user_id');
  }},
  { version: 70, name: 'two-factor-for-certifiers', up: () => {
      // Certifiers must have a second factor from now on, as administrators
      // since migration 62 (maintainer 2026-12-10; api/helpers/mfa.js). The
      // sessions of a certifier who has none end, so the next sign-in sets
      // it up; one whose factor is on signed in with a code already.
      db.exec(`UPDATE users SET sessions_valid_after = CAST(strftime('%s','now') AS INTEGER)
                WHERE role = 'certification_user' AND mfa_enabled_at IS NULL`);
  }},
  { version: 71, name: 'wrong-attempts-a-few-at-a-time', up: () => {
      // Maintainer 2026-12-10: wrong passwords, and wrong two-factor codes,
      // typed a few at a time make a series (utils/loginLock.js): its owner
      // is told at the 20th, and it pauses the count when it goes on. Every
      // count of the sign-in keeps the series' three numbers beside its own
      // four: how many, the time of the last one, and when its owner was
      // told. Times are seconds; 0 is "none".
      const SERIES = ['slow_failures', 'slow_last', 'slow_told_at'];
      const columns = [
        ...SERIES.map((column) => ['login_lock', column]),              // an address, for every browser not known
        ...SERIES.map((column) => ['known_browser', column]),           // a known browser's passwords
        ...SERIES.map((column) => ['known_browser', `code_${column}`]), // a known browser's codes
        ...SERIES.map((column) => ['users', `mfa_${column}`]),          // an account's codes
      ];
      for (const [table, column] of columns) {
        _safeAlter(`ALTER TABLE ${table} ADD COLUMN ${column} INTEGER NOT NULL DEFAULT 0`);
      }
  }},
  { version: 72, name: 'invitation-until', up: () => {
      // An account made by invitation keeps the time its link runs out, until
      // its owner chooses a password (utils/accessRequests.js). Past that
      // time it is an invitation never taken up, which does not hold its
      // address. NULL for every account of before: none of them lapses.
      _safeAlter('ALTER TABLE users ADD COLUMN invited_until TEXT');
  }},
  { version: 73, name: 'invitation-until-of-before', up: () => {
      // An account invited before migration 72 whose invitation's link is
      // still kept (password_reset_tokens.welcome, #1497) has not chosen its
      // password: a password chosen with any link deletes every link of the
      // account. It gets the time that link runs out, as an invitation made
      // since does, and so counts among its company's Test Managers once its
      // owner has chosen a password (utils/accessRequests.js). Where no such
      // link is kept, nothing says whether the account was taken up: it
      // stays as it is. A table that is not there (an old test database)
      // keeps no link.
      const links = db.prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'password_reset_tokens'").get();
      if (!links) return;
      db.exec(`UPDATE users
                  SET invited_until = (SELECT MAX(t.expires_at) FROM password_reset_tokens t WHERE t.user_id = users.id AND t.welcome = 1)
                WHERE invited_until IS NULL`);
  }},
  { version: 74, name: 'audit-trail-tied', up: () => {
      // The lines of the audit trail (auth_events) are tied to one another
      // (#1669, utils/auditChain.js): an entry per line written from the day
      // the trail starts, and one row saying where the trail starts and ends.
      // The values are made with a key that is not in the database, so the
      // tables are made here and filled by the server, which has the key.
      // No foreign key: an entry outlives the line it names, which is how a
      // line that was removed is found. The lines of before get no entry.
      db.exec(`CREATE TABLE IF NOT EXISTS audit_chain (
        seq          INTEGER PRIMARY KEY,
        event_id     INTEGER NOT NULL UNIQUE,
        user_hash    TEXT NOT NULL,
        company_hash TEXT NOT NULL,
        line_hash    TEXT NOT NULL,
        chain_hash   TEXT NOT NULL
      )`);
      db.exec(`CREATE TABLE IF NOT EXISTS audit_chain_head (
        id            INTEGER PRIMARY KEY CHECK (id = 1),
        base_event_id INTEGER NOT NULL,
        start_seq     INTEGER NOT NULL,
        started_at    TEXT NOT NULL,
        seq           INTEGER NOT NULL,
        chain_hash    TEXT NOT NULL,
        mac           TEXT NOT NULL
      )`);
  }},
  { version: 75, name: 'run-collection-check', up: () => {
      // What a run's start found of the collection it copies (#1671,
      // worker/collectionCheck.js): the state of the comparison with the
      // manifest the release published (same, differs, other_version,
      // unreadable) and the fingerprint of the files found. Both stay empty
      // for the runs of before and where nothing is compared (pod mode).
      // Adding a column rewrites no row.
      _safeAlter('ALTER TABLE runs ADD COLUMN collection_check TEXT');
      _safeAlter('ALTER TABLE runs ADD COLUMN collection_fingerprint TEXT');
  }},
  { version: 76, name: 'run-detail-kept-for-a-time', up: () => {
      // A run's detail is kept for a time, its result without a limit
      // (#1243, worker/runDetailRetention.js). The detail is the bodies and
      // headers of its requests and answers, its log and its report files.
      //
      // runs.detail_removed_at says since when a run's detail is gone; NULL
      // while it is kept, which is every run of before.
      _safeAlter('ALTER TABLE runs ADD COLUMN detail_removed_at TEXT');
      _safeAlter('ALTER TABLE runs ADD COLUMN shared_with_certifier_at TEXT');   // migration 18's, for the index
      // What stays of an answer's problem when its body goes
      // (utils/requestProblem.js). run_requests.problem_code is the code the
      // reports group a failure by, as utils/findingSuggestions.js
      // problemOf() reads it: NULL = not written (a request stored before
      // this column, whose body still says it); '' = written, the answer
      // names none. It is not encrypted: a code is a short name, as the
      // status beside it. problem_text is the problem's title and detail,
      // which a suggested finding quotes, encrypted as the body was.
      _safeAlter('ALTER TABLE run_requests ADD COLUMN problem_code TEXT');
      _safeAlter('ALTER TABLE run_requests ADD COLUMN problem_text TEXT');
      // The index the pass finds its next runs through: the runs whose detail
      // is kept, by the date they ended (else the date they were queued),
      // oldest first. Status and the certifier's share ride along, so a run
      // the pass leaves is passed over in the index, and the counts of the
      // Server Config page read no row of `runs`. The mark itself is its
      // last column, always empty there: without it SQLite reads each run's
      // row to check the condition the index was made with (39 ms against
      // 1.2 ms for 30,000 runs). A run leaves the index the day its detail
      // goes. Made here and not in schema.sql: it names columns a migration
      // adds.
      db.exec(`CREATE INDEX IF NOT EXISTS idx_runs_detail_kept
                 ON runs(COALESCE(completed_at, queued_at), id, status, shared_with_certifier_at, detail_removed_at)
               WHERE detail_removed_at IS NULL`);
      countedIfStatistics('idx_runs_detail_kept', 'runs');
  }},
];

/**
 * The list, for the db.js that asks: `given` is its connection and the three
 * functions named above. Everything else an entry uses is required here or
 * written out in the entry.
 */
function migrationsFor(given) {
  ({ db, _key, _safeAlter, countedIfStatistics } = given);
  return MIGRATIONS;
}

module.exports = { migrationsFor };
