// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * db.js — SQLite database connection and helpers
 * Uses Node.js built-in node:sqlite (available from Node 22.5+).
 * No native compilation required — works on any platform with Node 22+.
 */

const path   = require('node:path');
const fs     = require('node:fs');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const checkIndexes = require('./checkIndexes');
const { migrationsFor } = require('./migrations');
const mailSettings = require('../utils/mailSettings');

// ── Paths ─────────────────────────────────────────────────────────────────────
// OSCAR_DB_PATH env var overrides the default DB location — used by test
// suites to run against a temp/in-memory DB without polluting dev data.
const DATA_DIR   = path.resolve(__dirname, '../../data');
const DB_PATH    = process.env.OSCAR_DB_PATH || path.join(DATA_DIR, 'oscar.db');
const SCHEMA_SQL = path.resolve(__dirname, 'schema.sql');

// Ensure parent directory exists for whichever DB path we're using
const DB_PARENT = path.dirname(DB_PATH);
if (!fs.existsSync(DB_PARENT)) fs.mkdirSync(DB_PARENT, { recursive: true });

// ── When a COMMIT waits for the disk (#1224) ─────────────────────────────────
// SQLite's default, FULL, makes every COMMIT wait for the journal to reach the
// disk: 7 ms a COMMIT and 10 to 24 % of the server's one thread during a batch
// on the k3s test machine (#1221). In WAL mode (schema.sql), NORMAL syncs the
// journal at each checkpoint only. The database stays safe from corruption; a
// power loss or a system crash, not a crash of OSCAR alone, can roll back the
// last transactions. OSCAR_DB_SYNCHRONOUS=FULL keeps the old behaviour. Not
// in another journal mode: there NORMAL could corrupt the file on a power loss.
// Read before the database is opened: a wrong value stops the start first.
function synchronousSetting(value) {
  if (value === undefined || value === '') return 'NORMAL';
  const mode = String(value).trim().toUpperCase();
  if (mode === 'NORMAL' || mode === 'FULL') return mode;
  throw new Error(`OSCAR_DB_SYNCHRONOUS must be NORMAL or FULL, not "${value}"`);
}

const SYNCHRONOUS = synchronousSetting(process.env.OSCAR_DB_SYNCHRONOUS);

// Where the checkpoints run (#1230, startCheckpointThread() below): `thread`,
// the default, or `inline` (inside the COMMITs, as before). Read here too, so
// a wrong value stops the start before the database is opened.
function checkpointsSetting(value) {
  if (value === undefined || value === '') return 'thread';
  const mode = String(value).trim().toLowerCase();
  if (mode === 'thread' || mode === 'inline') return mode;
  throw new Error(`OSCAR_DB_CHECKPOINTS must be thread or inline, not "${value}"`);
}

const CHECKPOINTS = checkpointsSetting(process.env.OSCAR_DB_CHECKPOINTS);

// The database's statistics (#1238, the checkpoint thread below): `off`, the
// default since #1269, never; `daily` has the checkpoint thread run SQLite's
// PRAGMA optimize a minute after the start and then once a day. An ANALYZE
// reads every index of its table in full to count it, whatever the analysis
// limit, and holds the write lock all along: on the k3s test machine, just
// after a restart (10 GB not yet in memory), one table took over a minute,
// and every write of the server (sign-ins, a run's results) failed after its
// 5 s busy timeout. Without the thread (OSCAR_DB_CHECKPOINTS=inline) there is
// none either: it must never run on the server's thread. Read here, so a
// wrong value stops the start.
function optimizeSetting(value) {
  if (value === undefined || value === '') return 'off';
  const mode = String(value).trim().toLowerCase();
  if (mode === 'daily' || mode === 'off') return mode;
  throw new Error(`OSCAR_DB_OPTIMIZE must be daily or off, not "${value}"`);
}

const OPTIMIZE = optimizeSetting(process.env.OSCAR_DB_OPTIMIZE);

// From how many milliseconds a statement of all/get/run is logged as slow
// (#1234, observeStatements() below): 50 by default, a whole number from 1
// to 60000. Read here too, so a wrong value stops the start first.
function slowStatementSetting(value) {
  if (value === undefined || value === '') return 50;
  const text = String(value).trim();
  const ms = /^\d{1,5}$/.test(text) ? Number(text) : Number.NaN;
  if (ms >= 1 && ms <= 60000) return ms;
  throw new Error(`OSCAR_DB_SLOW_MS must be a whole number of milliseconds from 1 to 60000, not "${value}"`);
}

const SLOW_MS = slowStatementSetting(process.env.OSCAR_DB_SLOW_MS);

// ── SQLite's memory on the server's connection (#1237) ────────────────────────
// SQLite's defaults are a page cache of 2 MB, no memory map, and temporary
// sorts and groupings in files. With a database of 10 GB, each lookup or
// insert that misses those 2 MB asks the operating system for its page, and
// run_assertions has 7 indexes: each stored check touches 8 B-trees.
// - OSCAR_DB_CACHE_MB, the page cache: 64 by default, 2 to 1024.
// - OSCAR_DB_MMAP_MB, the memory map: 256 by default, 0 (none) to 2047
//   (Node's SQLite maps 2 GB at most). The mapped pages are the kernel's own
//   cache of the database file, not a second copy.
// - OSCAR_DB_TEMP_STORE, temporary storage: MEMORY (the default) or FILE.
// Read here, so a wrong value stops the start before the database is opened.
function wholeNumberSetting(name, value, fallback, min, max, unit = 'megabytes') {
  if (value === undefined || value === '') return fallback;
  const text = String(value).trim();
  const n = /^\d{1,4}$/.test(text) ? Number(text) : Number.NaN;
  if (n >= min && n <= max) return n;
  throw new Error(`${name} must be a whole number of ${unit} from ${min} to ${max}, not "${value}"`);
}

function cacheSetting(value) {
  return wholeNumberSetting('OSCAR_DB_CACHE_MB', value, 64, 2, 1024);
}

function mmapSetting(value) {
  return wholeNumberSetting('OSCAR_DB_MMAP_MB', value, 256, 0, 2047);
}

function tempStoreSetting(value) {
  if (value === undefined || value === '') return 'MEMORY';
  const mode = String(value).trim().toUpperCase();
  if (mode === 'MEMORY' || mode === 'FILE') return mode;
  throw new Error(`OSCAR_DB_TEMP_STORE must be MEMORY or FILE, not "${value}"`);
}

const CACHE_MB = cacheSetting(process.env.OSCAR_DB_CACHE_MB);
const MMAP_MB = mmapSetting(process.env.OSCAR_DB_MMAP_MB);
const TEMP_STORE = tempStoreSetting(process.env.OSCAR_DB_TEMP_STORE);

// ── When the checkpoint thread copies the log (#1294) ─────────────────────────
// The first write after a complete checkpoint starts the write-ahead log again
// from its beginning, and SQLite then syncs the log to the disk, with
// synchronous NORMAL too. That write is the server's: a checkpoint every
// second (#1230) made one disk sync a second on the server's thread, 0.1 to
// 0.4 s each during a batch on the k3s test machine (about 200 COMMITs over
// 0.1 s per 5 minutes). The thread still looks at the log every second, but
// copies it only when it is worth it:
// - OSCAR_DB_CHECKPOINT_MB, when the log file is larger: 16 by default, 1 to
//   1024;
// - OSCAR_DB_CHECKPOINT_SECONDS, when the last checkpoint is older: 30 by
//   default, 1 to 600.
// Read here, so a wrong value stops the start before the database is opened.
function checkpointSizeSetting(value) {
  return wholeNumberSetting('OSCAR_DB_CHECKPOINT_MB', value, 16, 1, 1024);
}

function checkpointWaitSetting(value) {
  return wholeNumberSetting('OSCAR_DB_CHECKPOINT_SECONDS', value, 30, 1, 600, 'seconds');
}

const CHECKPOINT_MB = checkpointSizeSetting(process.env.OSCAR_DB_CHECKPOINT_MB);
const CHECKPOINT_SECONDS = checkpointWaitSetting(process.env.OSCAR_DB_CHECKPOINT_SECONDS);

// The encryption key as last read (#1241, _key() below). Here, before the
// migrations: some encrypt rows while this file loads (migration 27), and a
// `let` read before its line throws.
let keyRead = { hex: null, key: null };

// ── Open database ─────────────────────────────────────────────────────────────
// The busy timeout (#1238): another connection may hold the write lock for a
// moment, the checkpoint thread's when it analyzes a table. A write here then
// waits, up to 5 s, instead of failing with "database is locked". Without that
// other writer, nothing ever waits.
const BUSY_TIMEOUT_MS = 5000;
const db = new DatabaseSync(DB_PATH, { timeout: BUSY_TIMEOUT_MS });

// The PRAGMAs take no bound value: their text holds whole numbers checked
// above, never the setting's own text.
db.exec(`PRAGMA cache_size = -${Number(CACHE_MB) * 1024}`);
db.exec(`PRAGMA mmap_size = ${Number(MMAP_MB) * 1024 * 1024}`);
db.exec(TEMP_STORE === 'FILE' ? 'PRAGMA temp_store = FILE' : 'PRAGMA temp_store = MEMORY');

// Apply schema (idempotent — all statements use IF NOT EXISTS)
const schema = fs.readFileSync(SCHEMA_SQL, 'utf8');
db.exec(schema);

if (db.prepare('PRAGMA journal_mode').get().journal_mode === 'wal') {
  db.exec(SYNCHRONOUS === 'FULL' ? 'PRAGMA synchronous = FULL' : 'PRAGMA synchronous = NORMAL');
}
const SYNCHRONOUS_NAMES = ['OFF', 'NORMAL', 'FULL', 'EXTRA'];

/**
 * What the server's connection uses (#1237), read from the connection, not
 * from the settings: `cacheBytes` (SQLite gives a negative cache size in
 * KiB, a positive one in pages), `mmapBytes` (0 for a database in memory,
 * which SQLite does not map) and `tempStore` as SQLite numbers it: 0 its
 * build's default (files here), 1 files, 2 memory.
 */
function memorySettings(connection = db) {
  const cache = Number(connection.prepare('PRAGMA cache_size').get().cache_size);
  const pageSize = Number(connection.prepare('PRAGMA page_size').get().page_size);
  const mmap = connection.prepare('PRAGMA mmap_size').get();
  return {
    cacheBytes: cache < 0 ? -cache * 1024 : cache * pageSize,
    mmapBytes: Number(mmap?.mmap_size ?? 0),
    tempStore: Number(connection.prepare('PRAGMA temp_store').get().temp_store),
  };
}

const TEMP_STORE_NAMES = ['default', 'files', 'memory'];

function megabytes(bytes) {
  return `${Math.round(bytes / (1024 * 1024))} MB`;
}

// ── Versioned migrations ──────────────────────────────────────────────────────
// Each migration declares its version + a short name + an `up` function. The
// schema_version table tracks the highest version applied so the runner skips
// migrations already in place — gives a clear deployment log and removes the
// "run-everything-every-boot" noise of the previous loop.
//
// ALTER TABLE failures (typically "duplicate column" when a column from an
// older loose-migration era is already present) are caught inside each `up`
// so we still mark the version as applied — the desired schema state is
// reached either way. Real errors are re-thrown so they surface at boot.
// The list is migrations.js (#1728). Its entries call the connection and three
// functions of this file, which it is given here.
const MIGRATIONS = migrationsFor({ db, _key, _safeAlter, countedIfStatistics });

// An index a migration makes on a table whose statistics the database holds
// (sqlite_stat1: an ANALYZE ran on it once) is counted in the same step.
// SQLite knows nothing of an index made since, takes it for one that finds a
// handful of rows, and other statements leave their own index for it: with
// idx_runs_user_queued left uncounted, the Dashboard's page of a company read
// every run of every user and sorted them. A database without statistics
// gets none here: every index is then guessed alike. One index is read, not
// the table, and before the server answers anything; it is no licence to
// ANALYZE a large table at start. Both names are the migration's own text.
function countedIfStatistics(indexName, table) {
  const kept = db.prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'sqlite_stat1'").get();
  if (!kept) return false;
  if (!db.prepare('SELECT 1 AS x FROM sqlite_stat1 WHERE tbl = ? LIMIT 1').get(table)) return false;
  db.exec(`ANALYZE ${indexName}`);
  return true;
}

// Tolerant ALTER wrapper: SQLite throws on a duplicate column, which is
// expected when a column from an earlier loose-migration era is already
// present. Anything else surfaces.
function _safeAlter(sql) {
  try { db.exec(sql); }
  catch (e) {
    const msg = String(e?.message || '');
    const benign = /duplicate column name|already exists/i.test(msg);
    if (!benign) throw e;
  }
}

(function applyMigrations() {
  // Read the highest version already applied. The bare schema.sql seeds
  // version=1 (base tables present), so a brand-new DB starts there.
  const row = db.prepare('SELECT MAX(version) AS v FROM schema_version').get();
  const current = row?.v || 0;
  const insertVersion = db.prepare(
    "INSERT OR REPLACE INTO schema_version (version, applied_at) VALUES (?, datetime('now'))"
  );
  let applied = 0;
  for (const m of MIGRATIONS) {
    if (m.version <= current) continue;
    try {
      m.up();
      insertVersion.run(m.version);
      console.log(`[db] migration v${m.version} "${m.name}" applied`);
      applied++;
    } catch (e) {
      console.error(`[db] migration v${m.version} "${m.name}" FAILED:`, e.message);
      throw e; // halt the boot — leaving a half-migrated DB silent is worse
    }
  }
  if (applied === 0) {
    const top = MIGRATIONS.length > 0 ? MIGRATIONS.at(-1).version : current;
    console.log(`[db] schema up to date (version ${Math.max(current, top)})`);
  }
})();

// ── Seed server_config from env vars (only inserts if key doesn't exist) ─────
(function seedServerConfig() {
  const defaults = {
    MAX_CONCURRENT_RUNS: process.env.MAX_CONCURRENT_RUNS || '10',
    PARALLEL_STAGGER_MS: process.env.PARALLEL_STAGGER_MS || '2000',
    RUN_TIMEOUT_MS:      process.env.RUN_TIMEOUT_MS      || '600000',
    // SMTP settings. Kept as before for a server whose environment names no
    // mail server; when it names one (#1363) they are read from the
    // environment and never copied here (see the loop below).
    SMTP_HOST:   process.env.SMTP_HOST   || '',
    SMTP_PORT:   process.env.SMTP_PORT   || '587',
    SMTP_SECURE: process.env.SMTP_SECURE || 'false',
    SMTP_USER:   process.env.SMTP_USER   || '',
    SMTP_PASS:   process.env.SMTP_PASS   || '',
    SMTP_FROM:   process.env.SMTP_FROM   || 'OSCAR Platform <noreply@oscar.uic.org>',
    // Logging level: 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace'
    LOG_LEVEL:   process.env.LOG_LEVEL   || (process.env.NODE_ENV === 'production' ? 'info' : 'debug'),
    // Alerting (v1.9.0) — used by src/utils/alertmanagerConfig.js to regenerate
    // alertmanager.yml from a single source of truth (this DB). Empty by
    // default so the alerting card on the Server Config tab prompts the
    // operator to fill it in before clicking "Apply alerting config".
    ALERT_RECIPIENTS:      process.env.ALERT_RECIPIENTS      || '',
    ALERT_REPEAT_CRITICAL: process.env.ALERT_REPEAT_CRITICAL || '1h',
    ALERT_REPEAT_WARNING:  process.env.ALERT_REPEAT_WARNING  || '4h',
  };
  // #1363: a mail server named by the environment stays there. Its password
  // has no reason to be written into the database as well.
  const mailFromEnvironment = mailSettings.fromEnvironment();
  for (const [key, val] of Object.entries(defaults)) {
    if (mailFromEnvironment && mailSettings.isMailKey(key)) continue;
    const exists = db.prepare('SELECT key FROM server_config WHERE key = ?').get(key);
    if (!exists) {
      db.prepare('INSERT INTO server_config (key, value) VALUES (?, ?)').run(key, val);
    }
  }
})();

// A large database whose checks are still indexed by their text: said at
// each start, until an operator has run the command (#1295).
const CHECK_INDEXES_PENDING = checkIndexes.pendingText(checkIndexes.stateOf(db));
if (CHECK_INDEXES_PENDING) console.warn(CHECK_INDEXES_PENDING);

const STARTED_WITH = memorySettings();
console.log(`[db] SQLite ready → ${DB_PATH} (synchronous ${SYNCHRONOUS_NAMES[db.prepare('PRAGMA synchronous').get().synchronous]}, checkpoints ${CHECKPOINTS}, statistics ${CHECKPOINTS === 'thread' ? OPTIMIZE : 'off'}, cache ${megabytes(STARTED_WITH.cacheBytes)}, memory map ${megabytes(STARTED_WITH.mmapBytes)}, temporary storage ${TEMP_STORE_NAMES[STARTED_WITH.tempStore]})`);

// ── Encryption helpers ────────────────────────────────────────────────────────
const ALGO = 'aes-256-gcm';

// The key is read from its hex text once, and again only when ENCRYPTION_KEY
// changes (tests change it): reading it at each call was about 10 % of a log
// line's 13 to 18 µs (#1241). createCipheriv copies the key it is given, so
// the one Buffer is never changed. `keyRead` is declared before the database
// opens: the migrations encrypt with it while this file loads.
function _key() {
  const hex = process.env.ENCRYPTION_KEY || '';
  if (hex === keyRead.hex) return keyRead.key;
  if (hex.length !== 64) {
    throw new Error('ENCRYPTION_KEY must be exactly 64 hex characters. Generate with: node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"');
  }
  keyRead = { hex, key: Buffer.from(hex, 'hex') };
  return keyRead.key;
}

function encrypt(plaintext) {
  if (plaintext == null || plaintext === '') return null;
  const key = _key();
  const iv  = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGO, key, iv);
  const enc  = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const tag  = cipher.getAuthTag();
  return Buffer.concat([iv, tag, enc]).toString('base64');
}

function decrypt(encoded) {
  if (encoded == null || encoded === '') return null;
  const key = _key();
  const buf  = Buffer.from(encoded, 'base64');
  const iv   = buf.subarray(0, 12);
  const tag  = buf.subarray(12, 28);
  const enc  = buf.subarray(28);
  const decipher = crypto.createDecipheriv(ALGO, key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
}

// ── Statements prepared once (#1241) ──────────────────────────────────────────
// all/get/run prepared their SQL at every call: a read of one run by id took
// 45 to 70 µs so, 9 to 13 µs prepared once (measured on the maintainer's PC).
// The statements are kept by their SQL text, the 200 used last. A kept
// statement is the same as a new one: Node clears its parameters between two
// calls (one not given reads NULL), and SQLite prepares it again by itself
// when the schema changes (checked: a column added, a table made again). The
// helpers run a statement to its end, so one is never used twice at once.
const STATEMENT_CACHE_SIZE = 200;
const statements = new Map();   // SQL → statement, the one used last at the end
let keepingStatements = true;

function statementFor(sql) {
  if (!keepingStatements) return db.prepare(sql);
  let statement = statements.get(sql);
  if (statement) {
    statements.delete(sql);
  } else {
    statement = db.prepare(sql);
    if (statements.size >= STATEMENT_CACHE_SIZE) statements.delete(statements.keys().next().value);
  }
  statements.set(sql, statement);
  return statement;
}

/**
 * Tests that read each statement through db.prepare() turn the keeping off
 * (false), so that every call prepares, as before #1241; true turns it on
 * again. Either way the statements kept so far are let go.
 */
function keepStatements(on) {
  keepingStatements = Boolean(on);
  statements.clear();
}

/** How many statements are kept, for the tests. */
function keptStatements() {
  return statements.size;
}

// ── Generic query helpers ─────────────────────────────────────────────────────
function all(sql, params = []) {
  return timed(sql, () => statementFor(sql).all(...params));
}

function get(sql, params = []) {
  return timed(sql, () => statementFor(sql).get(...params));
}

function run(sql, params = []) {
  return timed(sql, () => statementFor(sql).run(...params));
}

// ── Slow statements (#1234) ───────────────────────────────────────────────────
// Each statement of all/get/run holds the server's one thread for its whole
// time, and nothing said which one did: 7 rounds of measurement on the k3s
// test machine found them one by one. Once server.js asks for it
// (observeStatements()), each one's time goes into a histogram, and one of
// OSCAR_DB_SLOW_MS or more is counted and logged with its SQL (lists of ?
// shortened) and the place in OSCAR's code that ran it. Never its values:
// they are passed apart from the SQL. Scripts and tests that only load this
// file time nothing. Statements a module prepares itself (the results slices,
// the run log batches) are timed as run work already.
let statementObserver = null;

/** `{ seconds, slow, log }`: a histogram, a counter and a logger; null stops. */
function observeStatements(observer) {
  statementObserver = observer || null;
}

function timed(sql, fn) {
  const observer = statementObserver;
  if (!observer) return fn();
  const started = process.hrtime.bigint();
  try {
    return fn();
  } finally {
    noteStatement(observer, sql, Number(process.hrtime.bigint() - started) / 1e6);
  }
}

function noteStatement(observer, sql, ms) {
  try {
    observer.seconds?.observe(ms / 1000);
    if (ms < SLOW_MS) return;
    observer.slow?.inc();
    observer.log?.warn({ ms: Math.round(ms), sql: sqlShape(sql), from: callerOf(new Error('where').stack) }, 'slow database statement');
  } catch { /* a metric or a log line never stops a statement */ }
}

// The SQL on one line, a list of ? as one, 400 characters at most.
function sqlShape(sql) {
  const flat = String(sql).replaceAll(/\s+/g, ' ').trim().replaceAll(/\?(?: ?, ?\?)+/g, '?…');
  return flat.length > 400 ? `${flat.slice(0, 400)}…` : flat;
}

// The first frame of the stack outside this file: "src/api/routes/runs.js:385".
const SERVER_ROOT = path.resolve(__dirname, '../..');

function callerOf(stack) {
  for (const line of String(stack).split('\n').slice(1)) {
    const text = line.trim();
    const open = text.lastIndexOf('(');
    const where = open >= 0 ? text.slice(open + 1).replace(/\)$/, '') : text.replace(/^at /, '');
    const parts = where.split(':');
    if (parts.length < 3) continue;
    const file = parts.slice(0, -2).join(':');
    if (file === __filename || file.startsWith('node:')) continue;
    return `${path.relative(SERVER_ROOT, file).split(path.sep).join('/')}:${parts.at(-2)}`;
  }
  return null;
}

// ── At-rest column encryption (Phase 2 of issue #60, v1.11.0) ───────────────
// Wraps the existing encrypt()/decrypt() with a versioned prefix marker so
// reads can transparently distinguish "encrypted v1" rows from legacy
// plaintext rows. The forward-compat read path (colDecrypt) is what makes
// migration v19 optional — even before backfill, mixed plaintext/encrypted
// rows render correctly.
//
// Used for sensitive content columns where SSH-level read access would
// otherwise reveal vendor data:
//   - run_events.message              (log stream content)
//   - run_requests.request_body       (HTTP traffic in)
//   - run_requests.request_headers    (sensitive headers)
//   - run_requests.response_body      (HTTP traffic out)
//   - run_requests.response_headers
//   - test_frameworks.config          (vendor capability declaration)
//   - test_resources.data             (test trains / trips definitions)
//
// NOT applied to columns we still need to query/sort/filter on (status,
// timestamps, company_id, http_status, suite_name, etc.). Those remain
// plaintext — but they're metadata, not vendor data.

const COL_PREFIX = 'enc:v1:';

function colEncrypt(plaintext) {
  if (plaintext == null || plaintext === '') return plaintext;
  return COL_PREFIX + encrypt(String(plaintext));
}

function colDecrypt(stored) {
  if (stored == null || stored === '') return stored;
  if (typeof stored !== 'string') return stored;
  if (!stored.startsWith(COL_PREFIX)) return stored;   // legacy plaintext
  try {
    return decrypt(stored.slice(COL_PREFIX.length));
  } catch (err) {
    // AES-GCM auth-tag failure on a value with our prefix is a real
    // security alert — either the row was tampered with, or the
    // ENCRYPTION_KEY rotated without re-encryption. Surface but never
    // crash the request — return null so the caller keeps working with
    // missing data instead of a 500.
    console.error('[db.colDecrypt] decryption failed for prefixed value:', err.message);
    return null;
  }
}

// ── Server config helper ─────────────────────────────────────────────────────
// Reads from server_config table first, falls back to env var, then default.
// This allows runtime changes via the admin UI without server restart.
//
// The mail server's settings are the exception (#1363, utils/mailSettings.js):
// when the environment names a mail server, each of them is the
// environment's, and what server_config holds for them is not read. The
// environment is read at each call, as the stored values are.
//
// The stored value is read through get(), as every other read (#221 review):
// its statement is kept (#1241) where it was prepared again at each call, and
// the queue asks at each of its turns; a slow read is logged (#1234). The
// value itself is never kept: a change in Server Config is read at the next call.
const CONFIG_SQL = 'SELECT value FROM server_config WHERE key = ?';

function getConfig(key, defaultValue) {
  if (mailSettings.isMailKey(key) && mailSettings.fromEnvironment()) {
    return mailSettings.environmentValue(key) ?? defaultValue;
  }
  const row = get(CONFIG_SQL, [key]);
  return row ? row.value : (process.env[key] || defaultValue);
}

// ── Transaction helper ────────────────────────────────────────────────────────
// BEGIN is outside the try: when it fails (a caller already inside a
// transaction), nothing of the caller's is rolled back.
function transaction(fn) {
  db.exec('BEGIN');
  try {
    fn();
    timedCommit();
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

// The COMMIT runs on the server's one thread and is timed (#1221). With
// synchronous FULL (OSCAR_DB_SYNCHRONOUS, #1224) each one waits for the
// journal to reach the disk; with NORMAL, the default, only the COMMIT that
// takes the journal past 1,000 pages does, as it also copies them into the
// database file (a checkpoint), unless a thread of its own checkpoints
// (#1230, below). A failed COMMIT is timed too. The histogram is loaded at the
// first commit, not with this file: scripts that only read the database need
// no metrics.
let commitSeconds = null;

function timedCommit() {
  const started = process.hrtime.bigint();
  try {
    db.exec('COMMIT');
  } finally {
    try {
      commitSeconds ??= require('../utils/metrics').dbCommitSeconds;
      commitSeconds.observe(Number(process.hrtime.bigint() - started) / 1e9);
    } catch { /* a metric never stops a commit */ }
  }
}

// ── Checkpoints in a thread of their own (#1230) ─────────────────────────────
// SQLite's automatic checkpoint runs inside the COMMIT that takes the
// write-ahead log past 1,000 pages: that COMMIT copies the log into the
// database file and waits for the disk, 0.1 to 0.26 s on the server's one
// thread (k3s test machine, 2026.548). startCheckpointThread() (server.js)
// turns it off on this connection once a worker thread, with a connection of
// its own, checkpoints (checkpointWorker.js): a passive checkpoint never
// blocks a reader or a writer. The thread looks at the log every second and
// copies it when it passes a size or an age (#1294, the settings above), not
// at every look. When that thread fails, ends or reports nothing for
// `staleMs`, this connection checkpoints by itself again
// (checkpointsInline()), so the log never grows without bound. Scripts and
// tests that only load this file keep checkpointing in their COMMITs.
let checkpointer = null;

function checkpointMetric(name) {
  try {
    return require('../utils/metrics')[name];
  } catch {
    return null;
  }
}

function setCheckpointThreadGauge(on) {
  try { checkpointMetric('dbCheckpointThread')?.set(on ? 1 : 0); } catch { /* a metric never stops the database */ }
}

function onCheckpointMessage(state, msg) {
  if (checkpointer !== state) return;
  state.lastSeen = Date.now();
  if (msg?.type === 'ready') {
    db.exec('PRAGMA wal_autocheckpoint = 0');
    // #1294: the log file is cut back to the limit when it starts again, so
    // its size says how much it holds, which is what the thread looks at.
    db.exec(`PRAGMA journal_size_limit = ${Number(state.limitBytes)}`);
    state.running = true;
    setCheckpointThreadGauge(true);
    console.log(`[db] checkpoints run in a thread of their own, when the log passes ${megabytes(state.limitBytes)} or every ${state.maxWaitMs / 1000} s`);
    return;
  }
  // #1269: the thread runs one ANALYZE and posts nothing until it ends, which
  // may take minutes. The watchdog does not count that time (it is no sign of
  // a dead thread), and no checkpoint is missed: the ANALYZE holds the write
  // lock, so nothing else writes meanwhile.
  if (msg?.type === 'analyzing') {
    state.analyzing = { table: String(msg.table), since: state.lastSeen, told: false };
    return;
  }
  state.analyzing = null;
  if (msg?.type === 'optimized') {
    onStatistics(state, msg);
    return;
  }
  // #1294: at each look the thread says the size of the log file, whether it
  // copied it ('checkpoint') or left it for later ('waiting').
  if (msg?.type === 'waiting' || msg?.type === 'checkpoint') {
    state.walBytes = Math.max(Number(msg.walBytes) || 0, 0);
    try { checkpointMetric('dbWalBytes')?.set(state.walBytes); } catch { /* a metric never stops the database */ }
  }
  if (msg?.type !== 'checkpoint') return;
  const log = Number(msg.log);
  const copied = Number(msg.checkpointed);
  state.count += 1;
  state.last = { seconds: Number(msg.seconds), log, checkpointed: copied, busy: Number(msg.busy) };
  try {
    checkpointMetric('dbCheckpointSeconds')?.observe(state.last.seconds);
    checkpointMetric('dbWalFrames')?.set(Math.max(log, 0));
    checkpointMetric('dbWalFramesNotCopied')?.set(Math.max(log - copied, 0));
  } catch { /* a metric never stops the database */ }
}

// The thread analyzed the tables SQLite said would benefit (#1238). SQLite
// reads the statistics when a connection reads the schema. Another
// connection's ANALYZE changes rows of sqlite_stat1, not the schema (only the
// first one ever creates that table), so this connection would keep the
// statistics it read at the start (checked: its plans stayed the same while a
// new connection's changed). It reads them again with ANALYZE sqlite_schema,
// about a millisecond. Logged with the tables' names, never a value of theirs.
function onStatistics(state, msg) {
  const tables = Array.isArray(msg.tables) ? msg.tables : [];
  let reloadMs = null;
  let error = msg.error ? String(msg.error) : null;
  if (tables.length > 0) {
    const started = process.hrtime.bigint();
    try {
      db.exec('ANALYZE sqlite_schema');
      reloadMs = Number(process.hrtime.bigint() - started) / 1e6;
    } catch (e) {
      error = error || `the statistics were not read again (${e.message})`;
    }
  }
  state.statistics = {
    at: new Date().toISOString(),
    seconds: Number(msg.seconds),
    tables: tables.map((t) => String(t.name)),
    reloadMs,
    error,
  };
  try {
    for (const t of tables) checkpointMetric('dbAnalyzeSeconds')?.observe(Number(t.seconds));
    checkpointMetric('dbOptimizeRuns')?.inc({ outcome: error ? 'failed' : 'done' });
  } catch { /* a metric never stops the database */ }
  const names = state.statistics.tables.join(', ');
  const took = `${state.statistics.seconds.toFixed(1)} s`;
  if (error) {
    console.error(`[db] statistics: ${tables.length} tables analyzed in ${took} (${names}), then: ${error}`);
  } else if (tables.length > 0) {
    console.log(`[db] statistics: ${tables.length} tables analyzed in ${took} (${names}), read again in ${reloadMs.toFixed(1)} ms`);
  } else {
    console.log('[db] statistics: no table needed them again');
  }
}

// The thread is let go: this connection checkpoints in its COMMITs again,
// SQLite's default of 1,000 pages.
function release(state) {
  checkpointer = null;
  state.stopping = true;
  clearInterval(state.watchdog);
  try {
    db.exec('PRAGMA wal_autocheckpoint = 1000');
    db.exec('PRAGMA journal_size_limit = -1');
  } catch { /* the connection is closed */ }
  setCheckpointThreadGauge(false);
}

// The watchdog (#1230): a thread silent for `staleMs` is given up, unless it
// said it is analyzing a table (#1269). An analysis that long is told once:
// it holds the write lock, and the server's writes fail after their busy
// timeout until it ends.
function watch(state, staleMs) {
  if (Date.now() - state.lastSeen <= staleMs) return;
  if (!state.analyzing) {
    checkpointsInline(state, `the checkpoint thread reported nothing for ${staleMs / 1000} s`);
    return;
  }
  if (state.analyzing.told) return;
  state.analyzing.told = true;
  console.error(`[db] statistics: ${state.analyzing.table} analyzed for over ${staleMs / 1000} s, holding the write lock: `
    + `the server's writes fail after ${BUSY_TIMEOUT_MS / 1000} s until it ends (OSCAR_DB_OPTIMIZE=off stops the statistics)`);
}

// The thread failed, ended or went silent: it is given up for good.
function checkpointsInline(state, reason) {
  if (checkpointer !== state) return;
  release(state);
  if (!state.exited) state.worker.terminate().catch(() => { /* already gone */ });
  console.error(`[db] ${reason}: the server's connection checkpoints by itself again`);
}

/**
 * Starts the checkpoint thread (OSCAR_DB_CHECKPOINTS=thread, the default, in
 * WAL mode). Gives the Worker, or null when the COMMITs keep checkpointing.
 * The thread looks at the log every `intervalMs` and copies it when its file
 * is larger than `limitBytes` or its last checkpoint older than `maxWaitMs`
 * (#1294; 0 for either: at every look, as before).
 * With OSCAR_DB_OPTIMIZE=daily (off by default since #1269) the same thread
 * updates SQLite's statistics `optimizeDelayMs` after the start, then every
 * `optimizeEveryMs`, pausing `optimizePauseMs` after each table (#1238).
 */
function startCheckpointThread({
  intervalMs = 1000, staleMs = 60000,
  limitBytes = CHECKPOINT_MB * 1024 * 1024, maxWaitMs = CHECKPOINT_SECONDS * 1000,
  optimizeDelayMs = 60000, optimizeEveryMs = 24 * 3600 * 1000, optimizePauseMs = 250,
} = {}) {
  if (checkpointer) return checkpointer.worker;
  if (CHECKPOINTS !== 'thread') return null;
  if (db.prepare('PRAGMA journal_mode').get().journal_mode !== 'wal') return null;
  // Whole numbers, whatever a caller gives: one goes into a PRAGMA's text.
  const limit = Math.max(Math.floor(Number(limitBytes)) || 0, 0);
  const wait = Math.max(Math.floor(Number(maxWaitMs)) || 0, 0);
  const { Worker } = require('node:worker_threads');
  const worker = new Worker(path.join(__dirname, 'checkpointWorker.js'), {
    workerData: {
      dbPath: DB_PATH, intervalMs, busyMs: BUSY_TIMEOUT_MS, limitBytes: limit, maxWaitMs: wait,
      optimize: OPTIMIZE === 'daily', optimizeDelayMs, optimizeEveryMs, optimizePauseMs,
    },
  });
  const state = {
    worker, running: false, stopping: false, exited: false, lastSeen: Date.now(), last: null, count: 0, watchdog: null,
    statistics: null, analyzing: null, limitBytes: limit, maxWaitMs: wait, walBytes: 0,
  };
  checkpointer = state;
  worker.unref();
  worker.on('message', (msg) => onCheckpointMessage(state, msg));
  worker.on('error', (err) => checkpointsInline(state, `the checkpoint thread failed (${err.message})`));
  worker.on('exit', (code) => {
    state.exited = true;
    if (!state.stopping) checkpointsInline(state, `the checkpoint thread ended (code ${code})`);
  });
  state.watchdog = setInterval(() => watch(state, staleMs), Math.max(Math.min(staleMs / 4, 15000), 10));
  state.watchdog.unref();
  return worker;
}

/**
 * Stops the checkpoint thread (tests): it closes its connection and ends, and
 * the COMMITs checkpoint again. Resolves when the thread has ended.
 */
function stopCheckpointThread() {
  const state = checkpointer;
  if (!state) return Promise.resolve();
  release(state);
  if (state.exited) return Promise.resolve();
  return new Promise((resolve) => {
    const late = setTimeout(() => state.worker.terminate().catch(() => { /* already gone */ }), 5000);
    state.worker.once('exit', () => {
      clearTimeout(late);
      resolve();
    });
    state.worker.postMessage({ type: 'stop' });
  });
}

/** Where the checkpoints run now, for the tests and a diagnosis. */
function checkpointState() {
  const state = checkpointer;
  return {
    mode: CHECKPOINTS, running: Boolean(state?.running), count: state?.count ?? 0, last: state?.last ?? null,
    optimize: OPTIMIZE, statistics: state?.statistics ?? null, analyzing: state?.analyzing?.table ?? null,
    limitBytes: state?.limitBytes ?? null, maxWaitMs: state?.maxWaitMs ?? null, walBytes: state?.walBytes ?? null,
  };
}

module.exports = {
  db, all, get, run, transaction, encrypt, decrypt, colEncrypt, colDecrypt, getConfig, synchronousSetting,
  checkpointsSetting, startCheckpointThread, stopCheckpointThread, checkpointState,
  checkpointSizeSetting, checkpointWaitSetting,
  slowStatementSetting, observeStatements, sqlShape, callerOf,
  cacheSetting, mmapSetting, tempStoreSetting, memorySettings, optimizeSetting,
  keepStatements, keptStatements, STATEMENT_CACHE_SIZE,
};
