// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

// #1239: the indexes of runs and run_assertions. A partial index holds the
// runs queued or running, which the Dashboard's queue panel reads every 3 s.
// Four indexes no query needed went: each stored check updated 7 indexes.
// #1295: the checks' index by company and text of the check went too; an
// index by company alone finds a deleted company's checks.
// #221 review (migration 69): the runs a user launched are indexed by queue
// date, for the list a Company API account reads; (user_id) alone went. On a
// database that holds statistics the new index is counted in the same step.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { all } = require('../../src/db/db');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-indexes-'));
afterAll(() => {
  fs.rmSync(tempDir, { recursive: true, force: true });
});

const indexesOf = (table, query = all) => query(`PRAGMA index_list(${table})`)
  .filter((ix) => ix.origin === 'c')
  .map((ix) => ix.name)
  .sort((a, b) => a.localeCompare(b));
const planOf = (sql, params = []) => all(`EXPLAIN QUERY PLAN ${sql}`, params).map((row) => row.detail).join(' | ');

describe('the indexes after migration 55 (#1239)', () => {
  test('runs: the active runs have their own; (company_id) alone and (user_id) alone are gone', () => {
    expect(indexesOf('runs')).toEqual([
      'idx_runs_active', 'idx_runs_company_batch', 'idx_runs_company_queued', 'idx_runs_company_scenario',
      'idx_runs_detail_kept', 'idx_runs_shared_with_certifier', 'idx_runs_status', 'idx_runs_user_queued',
    ]);
  });

  test('run_assertions: four indexes, each one read by a query or a cascade; none by the text of the check (#1295)', () => {
    expect(indexesOf('run_assertions')).toEqual([
      'idx_run_assertions_company', 'idx_run_assertions_request', 'idx_run_assertions_run_passed', 'idx_run_assertions_suite',
    ]);
    expect(all('PRAGMA index_info(idx_run_assertions_company)').map((column) => column.name)).toEqual(['company_id']);
  });

  test('every foreign key of both tables has an index that starts with it (a cascade finds its rows)', () => {
    for (const table of ['runs', 'run_assertions']) {
      const firstColumns = new Set(all(`PRAGMA index_list(${table})`)
        .map((ix) => all(`PRAGMA index_info(${ix.name})`)[0]?.name));
      for (const fk of all(`PRAGMA foreign_key_list(${table})`)) {
        expect([table, fk.from, firstColumns.has(fk.from)]).toEqual([table, fk.from, true]);
      }
    }
  });
});

describe('the queries those indexes serve (#1239)', () => {
  test('the queue panel reads the active runs\' index alone', () => {
    const plan = planOf(`
      SELECT r.id, r.status, r.scenario_code, r.batch_id, r.queued_at, r.started_at,
             r.user_id, u.email AS user_email
      FROM runs r
      JOIN users u ON u.id = r.user_id
      WHERE r.company_id = ? AND r.status IN ('QUEUED', 'RUNNING')
      ORDER BY r.queued_at ASC`, ['c']);
    expect(plan).toContain('USING INDEX idx_runs_active (company_id=?)');
    expect(plan).not.toContain('TEMP B-TREE');
  });

  test.each([
    ['a company\'s runs', 'SELECT COUNT(*) FROM runs WHERE company_id = ?', 'runs'],
    ['a company\'s runs deleted', 'DELETE FROM runs WHERE company_id = ?', 'runs'],
    ['a company\'s checks deleted', 'DELETE FROM run_assertions WHERE company_id = ?', 'run_assertions'],
    ['a company\'s checks deleted through its runs', 'DELETE FROM run_assertions WHERE run_id IN (SELECT id FROM runs WHERE company_id = ?)', 'run_assertions'],
  ])('%s: an index, never the whole table', (_name, sql, table) => {
    const params = (sql.match(/\?/g) || []).map(() => 'x');
    const plan = planOf(sql, params);
    expect(plan).toMatch(/USING (COVERING )?INDEX idx_/);
    expect(plan).not.toMatch(new RegExp(`SCAN ${table}( |$)`));
  });

  test('no statement of the server names the index by the text of the check (#1295)', () => {
    // The trends read by run: check-trends.test.js holds their plans.
    const sources = (folder) => fs.readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) return sources(full);
      return /\.(js|sql)$/.test(entry.name) ? [full] : [];
    });
    const src = path.resolve(__dirname, '../../src');
    const naming = sources(src).filter((file) => fs.readFileSync(file, 'utf8').includes('idx_run_assertions_key'))
      .map((file) => path.relative(src, file).replaceAll(path.sep, '/'));
    // The module that removes it, and the comments of the migrations
    // (db/migrations.js since #1728: db.js no longer names it).
    expect(naming.sort((a, b) => a.localeCompare(b))).toEqual(['db/checkIndexes.js', 'db/migrations.js']);
    const schema = fs.readFileSync(path.join(src, 'db/schema.sql'), 'utf8');
    expect(schema).not.toMatch(/CREATE INDEX[^;]*ON run_assertions\(company_id/);
  });
});

describe('migration 55 on a database that had the old indexes (#1239)', () => {
  test('it makes the active runs\' index and removes the four', () => {
    const file = path.join(tempDir, 'old.db');
    const boot = () => {
      const saved = process.env.OSCAR_DB_PATH;
      let fresh;
      try {
        process.env.OSCAR_DB_PATH = file;
        jest.isolateModules(() => { fresh = require('../../src/db/db'); });
      } finally {
        if (saved === undefined) delete process.env.OSCAR_DB_PATH;
        else process.env.OSCAR_DB_PATH = saved;
      }
      return fresh;
    };
    const first = boot();
    first.db.close();
    // As a database at migration 54 was: the four indexes, not the new one.
    const old = new DatabaseSync(file);
    old.exec(`
      DROP INDEX idx_runs_active;
      CREATE INDEX idx_runs_company_id ON runs(company_id);
      DROP INDEX idx_run_assertions_company;
      CREATE INDEX idx_run_assertions_key      ON run_assertions(company_id, assertion_key);
      CREATE INDEX idx_run_assertions_company  ON run_assertions(company_id);
      CREATE INDEX idx_run_assertions_category ON run_assertions(company_id, category);
      CREATE INDEX idx_run_assertions_domain   ON run_assertions(company_id, domain);
      DELETE FROM schema_version WHERE version >= 55;`);
    old.close();
    const again = boot();
    try {
      const q = (sql) => again.db.prepare(sql).all();
      expect(indexesOf('runs', q)).toContain('idx_runs_active');
      expect(indexesOf('runs', q)).not.toContain('idx_runs_company_id');
      // (company_id) is there again, made by migration 56 once the index by
      // the text of the check, which stood for it, is gone (#1295).
      expect(indexesOf('run_assertions', q)).toEqual([
        'idx_run_assertions_company', 'idx_run_assertions_request', 'idx_run_assertions_run_passed', 'idx_run_assertions_suite',
      ]);
      expect(q('SELECT MAX(version) AS v FROM schema_version')[0].v).toBeGreaterThanOrEqual(55);
    } finally {
      again.db.close();
    }
  });
});

// ── The runs of a user by queue date (migration 69, #221 review) ─────────────

const HIDDEN_MARKS = '?, ?, ?';
// GET /v1/api/runs for a Company API account, as routes/api.js writes its two statements.
const ACCOUNT_PAGE = `SELECT r.id FROM runs r WHERE r.user_id = ? AND r.status NOT IN (${HIDDEN_MARKS}) ORDER BY r.queued_at DESC, r.id ASC LIMIT ? OFFSET ?`;
const ACCOUNT_TOTAL = `SELECT COUNT(*) AS n FROM runs r WHERE r.user_id = ? AND r.status NOT IN (${HIDDEN_MARKS})`;
// The Dashboard's page of a company, for a Test Manager (routes/runs.js).
const COMPANY_PAGE = `SELECT r.id, r.company_id, c.name AS company_name, r.status, r.queued_at, r.user_id, r.batch_id, r.scenario_code, u.email AS submitted_by
  FROM runs r
  JOIN users u ON u.id = r.user_id
  JOIN companies c ON c.id = r.company_id
  WHERE r.company_id = ? AND r.status NOT IN ('DELETION_REQUESTED', 'DELETED')
  ORDER BY r.queued_at DESC, r.id DESC
  LIMIT ? OFFSET ?`;
const nulls = (sql) => Array.from(sql.matchAll(/\?/g), () => null);

describe('the runs of a user by queue date (migration 69)', () => {
  test('the index holds the user, the queue date, the id and the status, in that order', () => {
    expect(all('PRAGMA index_info(idx_runs_user_queued)').map((column) => column.name)).toEqual(['user_id', 'queued_at', 'id', 'status']);
  });

  test('an account\'s page is read from that index alone, in date order: no run is read to be sorted', () => {
    const plan = planOf(ACCOUNT_PAGE, nulls(ACCOUNT_PAGE));
    expect(plan).toContain('SEARCH r USING COVERING INDEX idx_runs_user_queued (user_id=?)');
    // Only two runs queued in the same second are put in order (the id decides).
    expect(plan).not.toContain('TEMP B-TREE FOR ORDER BY');
  });

  test('its total is read from that index alone too', () => {
    expect(planOf(ACCOUNT_TOTAL, nulls(ACCOUNT_TOTAL))).toBe('SEARCH r USING COVERING INDEX idx_runs_user_queued (user_id=?)');
  });

  test('those are the statements the route runs, and the Dashboard\'s the one read below', () => {
    const source = (file) => fs.readFileSync(path.resolve(__dirname, '../../src/api/routes', file), 'utf8');
    const api = source('api.js');
    expect(api).toContain('`SELECT COUNT(*) AS n FROM runs r WHERE ${clause}`');
    expect(api).toContain('`SELECT r.id FROM runs r WHERE ${clause} ORDER BY ${byDate} DESC, r.id ASC LIMIT ? OFFSET ?`');
    expect(api).toContain('return { sql: `${alias}.user_id = ?`, params: [req.apiAccount.id] };');
    const runs = source('runs.js');
    expect(runs).toContain("WHERE r.company_id = ?${ownScope} AND r.status NOT IN ('DELETION_REQUESTED', 'DELETED')`");
    expect(runs).toContain('ORDER BY r.queued_at DESC, r.id DESC');
  });

  test('schema.sql makes it and no longer makes the index on the user alone (it runs at every start)', () => {
    const schema = fs.readFileSync(path.resolve(__dirname, '../../src/db/schema.sql'), 'utf8');
    const made = 'CREATE INDEX IF NOT EXISTS idx_runs_user_queued ON runs(user_id, queued_at, id, status)';
    expect(schema).toContain(`${made};`);
    expect(schema).not.toMatch(/CREATE INDEX[^;]*idx_runs_user_id/);
    // The migration names the same index: whichever runs first, the other finds it made.
    const migrations = fs.readFileSync(path.resolve(__dirname, '../../src/db/migrations.js'), 'utf8');
    expect(migrations).toContain(`db.exec('${made}');`);
    expect(migrations.match(/CREATE INDEX[^;']*idx_runs_user_queued[^;']*/g)).toEqual([made]);
  });
});

describe('migration 69 on a database that had the index on the user alone', () => {
  let count = 0;
  /** A database as one at migration 68 was, prepared by `prepare(connection)`, then started again. */
  function upgraded(prepare = () => {}) {
    count += 1;
    const file = path.join(tempDir, `user-index-${count}.db`);
    const boot = () => {
      const saved = process.env.OSCAR_DB_PATH;
      let fresh;
      try {
        process.env.OSCAR_DB_PATH = file;
        jest.isolateModules(() => { fresh = require('../../src/db/db'); });
      } finally {
        if (saved === undefined) delete process.env.OSCAR_DB_PATH;
        else process.env.OSCAR_DB_PATH = saved;
      }
      return fresh;
    };
    boot().db.close();
    const old = new DatabaseSync(file);
    old.exec(`
      DROP INDEX idx_runs_user_queued;
      CREATE INDEX idx_runs_user_id ON runs(user_id);
      DELETE FROM schema_version WHERE version >= 69;`);
    prepare(old);
    old.close();
    return boot();
  }

  // COMPANIES companies, PEOPLE people who each launched in all of them, RUNS
  // runs: enough for statistics to tell one index from another.
  const RUNS = 6000;
  const COMPANIES = 5;
  const PEOPLE = 4;
  function withRuns(old) {
    for (let c = 0; c < COMPANIES; c += 1) {
      old.exec(`INSERT INTO companies (id, name, slug) VALUES ('ix-co${c}', 'Index Co ${c}', 'ix-co${c}')`);
    }
    for (let u = 0; u < PEOPLE; u += 1) {
      old.exec(`INSERT INTO users (id, company_id, email, password_hash, role) VALUES ('ix-u${u}', 'ix-co0', 'u${u}@ix.test', 'x', 'test_manager')`);
    }
    old.exec(`
      WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < ${RUNS - 1})
      INSERT INTO runs (id, company_id, user_id, status, scenario_code, queued_at, batch_id)
      SELECT printf('ix-run-%06d', i), 'ix-co' || (i % ${COMPANIES}), 'ix-u' || ((i / ${COMPANIES}) % ${PEOPLE}), 'COMPLETED', 'OTST_X',
             datetime('2026-01-01', '+' || i || ' minutes'), 'b' || (i / 60) FROM n`);
  }
  const statisticsOf = (q) => (q("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'sqlite_stat1'").length === 0
    ? null
    : Object.fromEntries(q("SELECT idx, stat FROM sqlite_stat1 WHERE tbl = 'runs'").map((row) => [row.idx, row.stat])));
  /** How the connection reads `sql`, after a real read of it: a plan alone does not look at the schema. */
  function planAfterRead(db, sql, params) {
    db.prepare(sql).all(...params);
    return db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params).map((row) => row.detail);
  }

  test('it makes the new index and removes the old one; a database without statistics gets none', () => {
    const again = upgraded(withRuns);
    try {
      const q = (sql) => again.db.prepare(sql).all();
      expect(indexesOf('runs', q)).toContain('idx_runs_user_queued');
      expect(indexesOf('runs', q)).not.toContain('idx_runs_user_id');
      expect(statisticsOf(q)).toBeNull();
      expect(q('SELECT MAX(version) AS v FROM schema_version')[0].v).toBeGreaterThanOrEqual(69);
      // The rows are all there, read through the new index.
      expect(again.db.prepare('SELECT COUNT(*) AS n FROM runs INDEXED BY idx_runs_user_queued WHERE user_id = ?').get('ix-u1').n).toBe(RUNS / PEOPLE);
    } finally {
      again.db.close();
    }
  });

  test('on a database that holds statistics the new index is counted in the same step, and nothing else is', () => {
    // Statistics taken, then LATER more runs: a count made now tells itself from the one of before.
    const LATER = 200;
    let others;
    const again = upgraded((old) => {
      withRuns(old);
      old.exec('ANALYZE');
      others = old.prepare("SELECT tbl, idx, stat FROM sqlite_stat1 WHERE idx IS NOT 'idx_runs_user_id' ORDER BY tbl, idx").all();
      old.exec(`
        WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < ${LATER - 1})
        INSERT INTO runs (id, company_id, user_id, status, scenario_code, queued_at, batch_id)
        SELECT printf('ix-later-%06d', i), 'ix-co0', 'ix-u0', 'COMPLETED', 'OTST_X', datetime('2026-06-01', '+' || i || ' minutes'), 'later' FROM n`);
    });
    try {
      const q = (sql) => again.db.prepare(sql).all();
      const statistics = statisticsOf(q);
      // The table's rows as they are now, then the rows a user has: what SQLite could not know of an index made after the ANALYZE.
      expect(statistics.idx_runs_user_queued).toMatch(new RegExp(`^${RUNS + LATER} ${(RUNS + LATER) / PEOPLE} `));
      expect(statistics.idx_runs_user_id).toBeUndefined();
      // A later migration that makes an index counts its own the same way: migration 76 (#1243) ran again here.
      expect(statistics.idx_runs_detail_kept).toMatch(new RegExp(`^${RUNS + LATER} 1 `));
      // Every other index, of runs and of any table, keeps the statistics it had: the indexes made were read, not the database.
      expect(statistics.idx_runs_company_queued).toMatch(new RegExp(`^${RUNS} ${RUNS / COMPANIES} `));
      const untouched = (rows) => rows.filter((row) => row.idx !== 'idx_runs_detail_kept').map((row) => ({ ...row }));
      expect(untouched(q("SELECT tbl, idx, stat FROM sqlite_stat1 WHERE idx IS NOT 'idx_runs_user_queued' ORDER BY tbl, idx"))).toEqual(untouched(others));
      expect(others.length).toBeGreaterThan(5);
    } finally {
      again.db.close();
    }
  });

  test('and with them the Dashboard\'s page of a company keeps its own index: no user is walked, nothing is sorted', () => {
    const again = upgraded((old) => { withRuns(old); old.exec('ANALYZE'); });
    try {
      const plan = planAfterRead(again.db, COMPANY_PAGE, ['ix-co1', 100, 0]);
      const runsRead = plan.filter((step) => /\b(SEARCH|SCAN) r\b/.test(step));
      expect(runsRead).toEqual(['SEARCH r USING INDEX idx_runs_company_queued (company_id=?)']);
      expect(plan.join(' | ')).not.toMatch(/SCAN u\b|TEMP B-TREE/);
      // And the account's page takes the new one.
      expect(planAfterRead(again.db, ACCOUNT_PAGE, ['ix-u1', 'a', 'b', 'c', 50, 0]).join(' | '))
        .toContain('SEARCH r USING COVERING INDEX idx_runs_user_queued (user_id=?)');
    } finally {
      again.db.close();
    }
  });

  test('statistics that hold nothing of runs: nothing is counted, every index of runs is still guessed alike', () => {
    const again = upgraded((old) => { withRuns(old); old.exec('ANALYZE'); old.exec("DELETE FROM sqlite_stat1 WHERE tbl = 'runs'"); });
    try {
      const q = (sql) => again.db.prepare(sql).all();
      expect(statisticsOf(q)).toEqual({});
      expect(indexesOf('runs', q)).toContain('idx_runs_user_queued');
    } finally {
      again.db.close();
    }
  });

  test('started again, the migration is not run a second time and the statistics are as they were', () => {
    const again = upgraded((old) => { withRuns(old); old.exec('ANALYZE'); });
    const before = statisticsOf((sql) => again.db.prepare(sql).all());
    const file = again.db.prepare('PRAGMA database_list').all()[0].file;
    again.db.close();
    const saved = process.env.OSCAR_DB_PATH;
    let third;
    try {
      process.env.OSCAR_DB_PATH = file;
      jest.isolateModules(() => { third = require('../../src/db/db'); });
    } finally {
      if (saved === undefined) delete process.env.OSCAR_DB_PATH;
      else process.env.OSCAR_DB_PATH = saved;
    }
    try {
      const q = (sql) => third.db.prepare(sql).all();
      expect(statisticsOf(q)).toEqual(before);
      expect(indexesOf('runs', q)).not.toContain('idx_runs_user_id');
    } finally {
      third.db.close();
    }
  });
});
