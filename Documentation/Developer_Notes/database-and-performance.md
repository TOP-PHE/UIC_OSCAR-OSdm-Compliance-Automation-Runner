# The database and the server's one thread

Migrations; what one caller may take of the thread and of the memory; how a run's warning lines are read; and what was measured of the cost of a run on the server's thread (log lines, results stored in slices, commits, checkpoints, statistics, indexes, kept statements). Code: `Oscar_Server/src/db/`, `Oscar_Server/src/worker/runLog.js`, `Oscar_Server/src/reports/structureResults.js`, `Oscar_Server/src/api/helpers/runWarnings.js`.

- **A run's warning lines are read through `api/helpers/runWarnings.js`,
  never from `run_events` directly** (#1383, 1.11.571). The log's writer
  (`runLog.js` `writeLine()`) writes a line of level `warn` a second time in
  `run_warning_lines` (`event_id` = the id of its `run_events` row, same
  transaction, same stored text), and the runner sets `runs.warn_lines_kept`
  in the statement that starts the run (migration 61, default 0).
  `warningRowsOf(runIds, limit)` (500 runs a call at most) and
  `warningRowsOfBatch(companyId, batchId, statuses, limit)` read a marked run
  from that table, any other from its log, and merge by the log line's id:
  the same rows and order as `… WHERE level = 'warn' … ORDER BY id LIMIT ?`,
  which `run-warnings.test.js` holds against the old statements on drawn
  data. **A new reader of warnings goes through the helper**, or it walks
  whole logs again (1.9 s against 48 ms for 300 runs on the bench). **The
  runs of before are not copied while they have their log, and `run_events`
  gets no index**: it is the largest table (the #1295 rule). A run of before
  is copied and marked the day its log goes (#1243, the entry on a run's
  detail below). `FINISHED` in `batchFailures.js` is a
  `Set`: a helper that takes it spreads it (`statuses.length` was undefined,
  "column index out of range"; a scratch call with an array had passed).
  **A file of the collection is parsed once per version by
  `utils/keptJsonFile.js` `keptJson()`** (moved out of `catalogueSource.js`),
  frozen, and the same object comes back while the file is the same:
  `referenceStore.js` keeps a reference's version under its two objects, and
  the references share the catalogue's parsed data file.
- **One caller does not hold the thread or the memory** (#1462, 1.11.593).
  Three places where a caller chose the size of the work:
  - **A test request's answer is built in turns** (`inTurns()` in
    `api-test-requests.js`: 15 ms of work, then `setImmediate`), so
    `requestAnswer()` is async and every caller awaits it. **Its detail
    comes by pages** (`TR.pageOf()`: `offset`, `limit` 100 by default, 200 at
    most; `page.next` in the answer); verdicts and counts are always the
    whole request's. JUnit lists every run and details the first
    `TR.MAX_JUNIT_DETAIL` (`page.everyRun`). `resultsLimiter`: 20 a minute an
    account. A new reader of results follows `page.next`
    (`allResults()` in `OSCAR_API_TestTool`, the MCP tool's `limit` /
    `offset`).
  - **What is kept in memory has a size, not only a count**
    (`utils/sizedCache.js`: entries and characters of JSON, a value over an
    eighth of the room not kept). `runDetail.js` uses it (5,000 runs,
    32 MB), and `runDatafile.js` since 1.11.639 (32 entries and 48 MB of
    data file text, for the parsed files and for the runs' copies each: a
    data file is of the size its company gives it). A caller that knows a
    value's size without writing its JSON gives it: `set(key, value, size)`
    (a file just parsed: the length of its text; a promise has no JSON, so
    the reads under way are a `Map` beside the cache, emptied as each ends).
    A new cache of values of any size uses it too. **A parsed data file is
    counted for what its text holds, not for its layout on disk** (#1614,
    1.11.641; `runDatafile.textHeld()`): the spaces and line ends between
    two values are not in the parsed file. A data file of 4.88 MB of JSON
    is 7.40 MB written indented by four, over the 6 MB a value may take,
    and was read at each use (31 to 48 ms a read, measured); counted
    5.26 MB, it is kept. A run's copy with nothing added is still made at
    each run when the file on disk is over 6 MB (65 to 75 ms).
  - **The place lookup reads no JSON per keystroke** (`utils/placesCache.js`):
    `indexFor(companyId, cached_at, readJson)` parses once per version, keeps
    four companies; the refresh calls `forget()` (two refreshes within one
    second have the same `cached_at`). `createCollector()` bounds what a
    refresh keeps (id 200, name 200, type 40, 8 MB of JSON). The search is
    pinned to the former code on drawn lists: change both or neither.
  - **A run's call with a body: the secret first** (`runSecretFirst()` in
    `runCalls.js`, ahead of `express.raw` / `express.json` on the internal
    port). body-parser answers 413 only once the body it reads off has come:
    a test cannot wait for it on a body that is announced and never sent.
    `withRunLock()` (`runResults.js`) stores one file of a run at a time.
  - Lowering a function under the complexity limit leaves an unused entry
    in `eslint-suppressions.json`, and the lint then exits 2: run it with
    `--prune-suppressions` and commit the file.
  - **A queued run's place is found once for the list** (#221 review,
    1.11.623): the two queue routes looked for each queued run in the list
    of the queued runs, n looks of up to n steps. `utils/queuePlaces.js`
    gives every place in one pass; a new list that numbers its rows does
    the same (a `Map` built once, never `indexOf` per row).
  - **A launch reads its data file through `launchDatafile()`** (#221 review,
    P2; 1.11.628; `helpers/runLaunch.js`). `POST /v1/runs`, its preview at
    each click of a filter, and each provider of a test request of the API
    read, decrypted and parsed the company's data file on the thread, each
    time; the runner read it again at the first run's start. They share the
    runner's copy now (`runDatafile.forChecks()`): read once per version of
    the file, **frozen**. A launch only reads its data file: every file of
    `src/` is strict, so code of that path that writes into it throws.
    `launchReadiness()` is async and every caller awaits it; its refusals
    are word for word those of before. The simulator's data file (1.8 MB of
    JSON): 9 to 13 ms at each launch before; 18 to 21 ms the first time for
    a version (the freeze costs about 7 ms), then under 0.1 ms. Twenty reads
    in a row: about 200 ms before, 16 after. Counted as
    `oscar_run_datafile_reads_total{use="launch"}`. A new reader of the data
    file on the launch path asks `launchDatafile()`, never
    `decryptFromFile()`; `launch-datafile.test.js` counts the reads of a
    launch, of a preview and of a test request. **Measure the whole route
    before sizing a gain**: the read was a tenth of a preview (110 to 150 ms
    on 1,541 scenarios, the facets of `runFilters.js`; P8, open).
  - **A read made at each run, each poll or each load is made once per stored
    version of what it reads** (#1726, 1.11.680). Four of them:
    - *The Test Framework* of a launch (`concurrentLimitOf()`), of a run's
      start (the template check, the OSDM version, the trace settings and
      time zone) and of the queue panel (`GET /v1/runs/queue-status`, asked
      every few seconds) is `storedFramework(companyId)`
      (`utils/storedFramework.js`). The column is encrypted afresh at each
      save, so the stored text is the version: while the row holds the same
      text, the framework parsed from it is answered, **frozen**, from
      memory (64 companies, 16 MB of text, the least recently read dropped
      first; never across companies). It throws what the decryption or the
      parse throws and keeps nothing then: each caller keeps its own answer
      for a framework that cannot be read. **A reader that changes the
      framework asks `frameworkConfigOf()`**, which parses a copy.
    - *The template check of a run's start* is `runRefusalFor(datafile,
      runner)` (`utils/datafileTemplates.js`): its answer is kept with the
      frozen data file the runs of a batch share, per person (a Test Manager,
      or a tester's address: a tester is told of their own scenarios only).
    - *`GET /v1/company/datafile`* parses the stored file once, for the
      tester's view, the version (`versionOfParsed()` in
      `utils/datafileVersion.js`) and the annotation. The version is taken
      before the annotation writes in what was parsed.
    - *The facets of a preview* work out a scenario's capability once
      (`groupOfCapability()`, `groupsOfCapability()` in `utils/runFilters.js`).
    Measured on the simulator's data file: the framework
    0.128 ms a read before, 0.012 ms from memory; the template check 9.6 ms
    (a Test Manager) or 28 ms (a tester) at each run before, once per person
    and version of the file now; `GET /v1/company/datafile` 27.4 to 14.9 ms
    for a Test Manager and 43.8 to 31.6 ms for a tester; the facets 59.7 to
    25.5 ms. The answers are those of before: the old and the new facets
    were compared on 29,720 of them, and each test of a kept value asks the
    code of before for the same input. Left as they are: the welcome page's
    news index, the 3 s poll of the queue panel itself, and the reads of the
    collection inside a run.
  - **A batch's reports are sent as the archive is made** (#221 review, P6;
    1.11.629; `helpers/batchReports.js`). `GET
    /v1/runs/batch/:batchId/reports.zip` read and decrypted every report on
    the thread, kept them all and built the archive in one block beside
    them: for 100 runs (49 MB) the thread was held 240 ms and 110 MB of
    buffers were taken; for 300 runs, 700 ms and up to 316 MB (now 7 to 35
    ms and under 32 MB for both). A report is now read off the thread, put in the
    archive and sent before the next is read: `zipWriter()` in
    `utils/zip.js` gives one entry's bytes (`entry()`), then the directory
    (`end()`). The server waits for a client that reads slowly (`send()`:
    `drain`, or `close`) and reads nothing more for one that went away. The
    file is the one of before, byte for byte
    (`tests/helpers/zip-reference.js` keeps the former writer), without a
    `Content-Length`. **Once a file has started, nothing but the file can be
    answered**: what the format cannot hold (65,535 entries, 4 GB) is 500
    before the first byte and cuts the connection after it, never an archive
    closed without its reports. **A test that waits for a file read waits
    for what it looks at, not for turns of the loop** (`until()` in
    `batch-reports-stream.test.js`): thirty `setImmediate` were not always
    enough for a read of 1 KB. A function taken out of a file leaves the
    lint's record one short: `npm run lint:baseline`.
    **Since #1596 each report is compressed as it is put in the archive**
    (`zipWriter().deflatedEntry()`, DEFLATE level 1): reports are text, and
    on a slow link the size of the file is the whole wait. The compression
    is zlib's asynchronous call, in the thread pool like the read and the
    decryption, still one report at a time: **never a synchronous zlib call
    on a report** (`zip.test.js` and `batch-reports-stream.test.js` spy on
    both). An entry that compression does not make smaller is held as it is;
    the checksum is of the entry's own bytes, the bounds of the format hold
    on what an entry takes in the archive and on its own size. The archive
    holds the files of before, byte for byte once extracted, and is no longer
    the same bytes as the former writer's: the tests compare what is
    extracted (`readZipEntry()`, and zlib by hand), never the archive.
    Measured on 300 runs of real reports (600 files, 157 MB): the file is
    18 MB, 8.7 times smaller; the longest stretch the thread gives no turn
    is the same (18 to 25 ms before, 17 to 26 ms after, one round of eight
    at 32 ms); its active time over the whole archive is of the same order
    (0.8 to 1.2 s before, 0.9 to 1.3 s after the first round); compression
    takes about 4 ms per MB in the thread pool, so over a link that is not
    the limit the file comes in 1.5 to 1.9 s where it came in 1.0 to 1.2 s.
    The size of the file is not known before it is made, so the answer says
    how many files it will hold at most (`X-Archive-Entries`), for the page
    that receives it: `pages.md`. It is not an answer compressed by the
    server (`deployment.md`): the archive is the file itself, and no proxy
    compresses `application/zip`.
  - **A configured report reads 50 runs at most** (#1242, 1.11.677;
    `MAX_CONFIGURED_RUNS` in `routes/reports.js`). `POST
    /v1/reports/configured` builds its answer in one piece on the thread:
    1.1 s of thread for 300 runs, and 0.7 s to write the answer, measured.
    The Report Builder asks for one run. One run more than the maximum is
    400 with `max_run_ids`, before any run is looked up; a report over more
    runs is asked in several calls. A new route that takes a list of runs
    states its maximum the same way. When this was checked every other
    heavy read was bounded or cut in turns, so no read is moved to a
    read-only connection in a worker thread (#1242, closed).
  - **An answer that lasts as long as its reader asks again what its route
    checked, cuts a reader that takes nothing, and is counted per account**
    (#221 review, 1.11.639; `helpers/batchReports.js`). The archive of a
    batch takes the time its reader takes, so the route's checks are not
    made once. `mayRead(run)` is asked before each report is read: the
    route gives `userFromRequest(req)` then `canUserSeeRun()`, what a
    request made at that moment would be answered (a session ended, a role
    or a company changed, a provider withdrawn, a run deleted). A run no
    longer the caller's is left out while nothing was sent and cuts the
    connection after (`stillRead()`), as the format's limits do.
    `readerTook()` looks every `IDLE_MS` (a minute) at
    `res.writableLength`: no less waiting than at the look before is a
    reader that took nothing, and the connection is cut; `drain` alone
    would wait for a whole report, which a slow reader may take longer
    than a minute to read. `archivePlace(account)` gives one account
    `ARCHIVES_AT_ONCE` (2) files at a time, given back in the route's
    `finally`; a third is 429 with `Retry-After`. **A new route that
    streams what it reads as it goes does the three.**
  - **Every wait of such an answer ends, and it reads nothing before it has
    its connection** (#1614, 1.11.641; `helpers/batchReports.js`). An answer
    that follows another on its connection has no socket of its own until
    that one has ended (`res.socket` is `null`), and says neither `drain`
    nor `close` meanwhile. So a wait (`waitOn()`) ends on the answer's
    event, on the close of the request's connection (`connectionOf()`), once
    the answer is destroyed (`gone()`), and at the look of each `IDLE_MS`;
    `turnCame()` waits for the answer's turn, for the time allowed a reader,
    before the first report is read. `sendBatchReports()` ends in a
    `finally` that cuts a file started and not closed as a whole archive:
    whatever ended it, the route's own `finally` gives the place back and
    nothing of the archive stays held. **Its tests are on raw sockets**
    (`batch-reports-connection.test.js`: `app.listen(0)` and `net`, several
    requests written on one connection): supertest opens a connection a
    request. A stand-in for the answer needs `writableEnded` and
    `socket: null`; a test where the look must not come uses the route's
    own minute and checks `clearInterval`. Not reached through
    `OSCAR_Deploy/nginx/oscar.conf.example` as written (one connection to
    OSCAR a request), reached by a client that speaks to Node itself.
  - **Such an answer is cut through `cut(res)`, which closes the connection
    of one cut before its turn** (#1703, 1.11.673;
    `helpers/batchReports.js`). An answer destroyed while it has no socket
    has nothing to close. Up to Node 24.15, Node closed the connection
    itself when the answer's turn came (`socketDestroyOnConnect`, in
    `OutgoingMessage.destroy()`). From 24.16 the answer says `close` at the
    next tick, is still given its connection once the answer before it has
    ended (`'socket'`), and nothing is sent on it: the connection stays open
    on a request nothing answers, until its client gives up. `cut()` asks
    the closing itself on `'socket'`, whatever the Node, and adds nothing to
    an answer that has its connection. Found by
    `batch-reports-connection.test.js` under Node 24.24.0, which passed
    under 24.14.1; `batch-reports-stream.test.js` holds it under any Node (a
    stand-in answer is given its connection after the cut). No other code of
    the server destroys an answer; one that does calls `cut()`.
  - **A test of an answer that gives up counts what was taken, it does not
    wait to see it held** (#1710). `batch-reports-connection.test.js` waited
    for the two places of an account to be held together, while the second
    answer gives its place back `idleMs` (60 ms) after it asked: a machine
    that reached the first answer's last report later than that never saw
    it, and CI failed once. The routes of the test count the places they
    take. A wait on a state that ends by itself is a race with the clock.
- **A read of a run's requests names its columns, and none stored after the
  bodies unless it needs it** (#221 review, P9; 1.11.627). `run_requests`
  holds a request's two bodies, its two sets of headers and its context,
  encrypted, of any size. SQLite stores a row's columns in the table's order
  and reads one by walking the row up to it: `SELECT *` reads every page the
  bodies fill, and so does `parent_request_id`, added to the table after
  them. Five runs of 2.5 MB of bodies, file cache emptied: 25 to 30 ms with
  every column, 13 to 16 with the line and the parent, 1.1 to 1.5 with the
  line. `GET /v1/runs/:id/assertions` reads a request's line
  (`REQUEST_LINE_COLUMNS` in `runs.js`) and decrypts nothing: an answer of
  186 KB where it was 3.3 MB, 3 ms of the thread where it was 15. A request's
  bodies are read one request at a time (`GET /:id/requests/:reqId`).
  `run-checks-read.test.js` holds the line to the columns stored before the
  first large one, and every column of the table to the line or to its list
  of those left out: **a column added to `run_requests` is put in one of the
  two in the same PR.** A `NULL` costs nothing to read wherever it is stored
  (it is in the row's header): a bench of such a read needs real values.
  Seen, not changed: the list `GET /:id/requests` asks `parent_request_id`,
  which it shows, and so walks the bodies.
- **Versioned SQLite migrations** (`db/migrations.js`, applied by
  `db/db.js`): each migration is
  `{version, name, up()}`, applied once, tracked in `schema_version`. **Never
  edit an already-applied migration** — a column added inside one that already
  ran silently never executes on deployed DBs (the #208 outage class; guarded
  by `tests/unit/db-migrations.test.js`, which boots the real migration path
  against throwaway DBs, including an "already-versioned DB missing a column"
  regression scenario). Always add a *new* migration instead: a new entry at
  the end of the list in `db/migrations.js`. The list was 1,411 lines of
  `db.js` until #1728 (1.11.693) and moved as it was, byte for byte. Its
  entries call four names of `db.js` (`db`, `_key`, `_safeAlter`,
  `countedIfStatistics`), which `db.js` gives through `migrationsFor()` before
  it applies anything; `crypto` and `checkIndexes` are required by the file
  itself. **The list stays at the top level of its file**: inside a function
  it would be one function of 1,400 lines for the lint, and every entry would
  move a level. A test that read `db.js` for the text of a migration reads
  `migrations.js`; one that holds `db.js` to a rule (no PRAGMA built from a
  value but three, one kind of COMMIT) holds both files.
- **An index a migration makes is counted in the same step when the
  database holds statistics** (#221 review; migration 69, 1.11.632).
  `ANALYZE` is off by default since #1269, but a database analysed once
  keeps `sqlite_stat1`. An index made after that has no row there, and
  SQLite takes an index it knows nothing of for one that finds a handful of
  rows: statements that have nothing to do with it leave their own index for
  it. Tried on 180,000 runs with statistics and one new index of `runs` not
  counted: 14 of 19 statements of the Dashboard, the coverage report, the
  check trends and the API changed plan; a Test Manager's page of runs
  became a scan of `users`, a search by user and a sort. Counted, only the
  statements the index is for change. `countedIfStatistics(indexName,
  table)` in `db.js`, called right after the `CREATE INDEX`: where
  `sqlite_stat1` holds rows of that table it runs `ANALYZE <index>`, that
  index alone (31 ms on that bench), and no other statistic moves; a
  database with no statistics, or with none of that table, gets none, and
  so every index is still guessed alike there. **A migration that makes an
  index calls it.** It reads one index, before the server answers anything:
  it is no licence to `ANALYZE` a table or the database at start.
  `db-indexes.test.js` puts a database back as it was before migration 69,
  without statistics, with them, and with statistics of other tables only,
  then runs the real migration.
- **The runs of a user are read by date through `idx_runs_user_queued`**
  (#221 review; migration 69, 1.11.632): `runs(user_id, queued_at, id,
  status)`, the mirror of `idx_runs_company_queued`, made by `schema.sql`
  and by the migration. It replaces `idx_runs_user_id`: `(user_id)` alone is
  its first column, so `runs` holds as many indexes as before, and
  `schema.sql` no longer makes the old one (it runs at every start, before
  the migrations). What it is for: `GET /v1/api/runs` of a Company API
  account read every run of the account and sorted them at each call.
  Account of 30,000 runs among 180,000: a page 11 ms to 0.05, the total
  5 ms to 3 (both read in the index alone), the whole call 24-27 ms to
  8-10; `GET /v1/api/queue` of an account 7.7 ms to 3.6. `api.js` is not
  changed: its statements were already written for such an index. Read
  through it too: a tester's own page of runs on the Dashboard (same rows,
  same order; 6.4 ms to 0.1 for a tester with 20 runs, unchanged for one
  with many). Not helped: a filter on one scenario code, which it does not
  hold. Without `status` the total and a page far in the list read the
  table (5 to 7 ms, 19 ms). **Its cost** is one more index entry of four
  columns at each write of a run in `runs`: 0.2 ms to 0.3 for a run's three
  writes on the bench, which says nothing of a server's disk. Made in 0.2 s
  on 180,000 runs, 1.5 s on a million. `api-account-runs-list.test.js` holds
  every page, the total and the filters to the runs as written, and each
  statement to one search of the index.
- **What a run costs the server's one thread is measured** (#1205,
  1.11.502): `oscar_run_work_seconds{work}`, `oscar_run_log_*`, the HTTP
  metric's `listener` (`internal` = the run pods' calls), row *OSCAR's
  thread* of *OSCAR · Overview*. A new piece of synchronous work done per
  run gets its `timeRunWork()` kind. The first reading (15 runs, k3s):
  log lines took half the thread and up to 85 %, requests waited up to
  6.8 s. **Run log lines are written together since #1210 (1.11.503)**:
  `logEvent()` queues them (`worker/runLog.js`, the only writer of
  `run_events`, a test), one transaction every 200 ms; one INSERT a line
  was one commit waiting for the disk, 1.8 ms against 0.07 measured. The
  runner writes every status through `writeRunStatus()` (lines first),
  `executeRun()` writes them in a `finally`, and the live log route calls
  `flushRunLogs()` before it reads: **a new reader of a running run's
  log does the same**. A batch that fails falls back to one line at a
  time; inside a caller's transaction the lines join it (BEGIN stays
  outside the `try`, so a ROLLBACK never undoes the caller's work).
  **A run's results are stored in slices since #1214 (1.11.505)**: with
  six providers at once they took 34 % of the thread, 2.2–3 s a run in one
  block. `extractStructuredResults()` is `async`: the file is read off the
  thread, `planOf()` decrypts, parses and plans in one block (in parts
  since 1.11.638: the last entry of this note), then
  `storeSlice()` stores requests for about `SLICE_MS` (20) per
  transaction, `setImmediate` between slices; statements are prepared once
  a run, and a failed slice calls `removeStored()` (all or nothing). Work
  done in slices is timed with `metrics.runWorkClock(kind)` (each slice
  added, the sum observed once), never `timeRunWork()` around an `await`,
  which would count the waits. Proved identical to `main`'s rows on
  synthetic results; tests pass `sliceMs: 0` for one request a slice.
  With it the waits fell from 7.3 to 3.1 s at most, not below 1.6 s, so
  `planOf()`'s block is timed apart since #1218 (1.11.506): kind
  `results_read` (`timeRead`, observed only when `onFileRead` saw a file)
  and `oscar_run_results_bytes`. If it is the block left, the next step
  is a worker thread for the read and the rows, the inserts staying on
  the main thread. It was not (2026.545: 16–21 ms a run), but storing
  still took 1.8 s a run and requests waited 0.3–1 s: **each COMMIT of
  `transaction()` is timed since #1221 (1.11.507)**,
  `oscar_db_commit_seconds` (`timedCommit()`, the histogram required at
  the first commit). Commit through `transaction()`: a test refuses a
  COMMIT in any file but `db.js`. SQLite's default, FULL, made each
  COMMIT wait for the disk: 7 ms each, 10–24 % of the thread during a
  batch. **Since #1224 (1.11.508) the server's connection uses
  `synchronous = NORMAL`** in WAL mode only (maintainer's decision: a
  power loss can roll back the last transactions, never corrupt the
  file); `OSCAR_DB_SYNCHRONOUS=FULL` keeps the old way, read before the
  database is opened (a wrong value stops the start). The mode in use is
  `oscar_db_synchronous`, set by `server.js`: a `PRAGMA synchronous` on a
  connection of its own reads that connection's, not the server's.
  With it (2026.547) a COMMIT's median fell from 7 to 0.7 ms, but requests
  still waited 0.5–1 s and the GC explained a few of those only. A CPU
  profile of the server during a batch (its inspector opened through
  `kubectl exec`, on the test machine only) named the Dashboard's
  `GET /v1/runs`: 14 s of 120, fixed by #1227 (1.11.509, the entry on
  pages of runs in `runs-and-isolation.md`). **When the metrics stop explaining a wait, profile the
  thread** before adding another metric.
  The next profile (2026.548) showed COMMITs that checkpoint, 90–261 ms
  each. **Since #1230 (1.11.510) a thread of its own checkpoints**:
  `startCheckpointThread()` (`db.js`, called by `server.js` only, so
  scripts and tests that load `db.js` keep SQLite's own checkpoints)
  starts `checkpointWorker.js` (only `node:` modules), whose connection
  runs `PRAGMA wal_checkpoint(PASSIVE)` every second. Only once it is
  ready does the server's connection set `wal_autocheckpoint = 0`. A
  thread that fails, ends or is silent for 60 s is given up for good
  (`checkpointsInline()`): `wal_autocheckpoint = 1000` again, gauge
  `oscar_db_checkpoint_thread` 0, and the log never grows without bound.
  `OSCAR_DB_CHECKPOINTS=inline` keeps the old way. A wrong value stops
  the start before the database opens. `stopCheckpointThread()` (tests)
  lets the thread close its connection: Windows cannot remove a file
  still open. A test file that started the thread stops it, or its process
  never ends: the thread's `unref()` does not hold (the entry on a test file
  that loads the server, in `tests-and-code-quality.md`).
  **The thread copies the log past a size or an age, not every second**
  (#1294, 1.11.536, step 1 of the performance audit of 2026-11-17). With
  `synchronous = NORMAL` SQLite still syncs the log to the disk at the
  first write after a *complete* checkpoint (the log starts again), and
  that write is the server's: a checkpoint a second was one disk sync a
  second on the server's thread (about 200 COMMITs over 0.1 s per 5 min on
  the test machine; reproduced: 1.32 ms against 0.026 ms). The worker
  looks every second (`isDue()`): the log file larger than
  `OSCAR_DB_CHECKPOINT_MB` (16) and written since the last checkpoint, a
  last checkpoint older than `OSCAR_DB_CHECKPOINT_SECONDS` (30), or frames
  the last one could not copy. The server's connection sets
  `journal_size_limit` to that size (the file is cut back when the log
  starts again, so its size says what it holds). Each look posts
  `waiting` or `checkpoint`, which is also what the watchdog listens for;
  gauge `oscar_db_wal_bytes`. **A test that counts checkpoints passes
  `{ limitBytes: 0, maxWaitMs: 0 }`** (one at every look, as before).
  **The checks are indexed by company, not by company and text** (#1295,
  1.11.537, step 2 of that audit). `idx_run_assertions_key (company_id,
  assertion_key)` gave each check of a run a page of its own: 860 pages of
  log a run on 7.7 million checks, 94 with `idx_run_assertions_company
  (company_id)`, which a deleted company's cascade needs (with none, the
  whole table is read). The trend routes read by run
  (`api/helpers/checkTrends.js`: the latest 500 finished runs, 10 a slice,
  `runs_read` / `more_runs`); `purgeCompany()` deletes checks, requests
  and suites through the runs (`THROUGH_RUNS`). **The swap is
  `db/checkIndexes.js`**: migration 56 makes it only up to
  `AT_START_MAX_CHECKS` (500,000, read as `MAX(id)`); a larger database
  keeps the old index, warns at each start (`pendingText()`), and an
  operator runs `node src/db/checkIndexes.js --apply` in the server's
  container (one transaction, the old index first so the file does not
  grow, sort files beside the database, refused with a run queued or
  running). **Neither index is in `schema.sql`**: it runs at every start,
  and making an index on a large table takes minutes (151 s for the old
  one on the bench). So the server works with either index, and a test of
  a statement on `run_assertions` must not assume which. An index to make
  on a large table goes the same way: a guarded migration and a command,
  never `schema.sql`. Still without an index by company: `run_requests`
  (a deleted company's cascade reads it whole, as before).
  **The command reads before it changes** (#1305, 1.11.538). Its first
  run on a server (the test machine, 8.5 million checks) removed the old
  index in 442 s and took a quarter of an hour in all, every write
  failing meanwhile, silent until a part ended: a `DROP INDEX` reads every
  page of the index in key order (about 700 pages a second on that disk),
  under the write lock. Now two parts (`PARTS`), each its own change:
  `readOldIndex()` / `readChecks()` read first as a reader, `doPart()`
  looks for runs again, then changes. It says each step before it starts,
  progress every 10 s, and writes to `check-indexes.log` beside the
  database (Ctrl-C ends `kubectl exec`, not the command). **A duration
  measured on the bench says nothing of a server's disk**: give none for
  a server before one has run it. A long statement run by hand says what
  it does before it starts, and reads outside the write lock what it can.
  **The review of #1233** (2026-11-13) read the database access instead
  of measuring one more round; its plan is #1234–#1243, in order.
  **#1234 (1.11.511): slow statements are logged.** `all`/`get`/`run`
  go through `timed()` once `server.js` calls `observeStatements({
  seconds, slow, log })` (scripts and tests time nothing): histogram
  `oscar_db_statement_seconds`, counter `oscar_db_slow_statements_total`,
  and from `OSCAR_DB_SLOW_MS` (50) a warning `slow database statement`
  with `ms`, `sql` (`sqlShape()`: one line, `?` lists shortened) and
  `from` (`callerOf()`: the first frame outside `db.js`). **Never the
  values**: a test passes a secret and looks for it. A metric or a log
  line never stops a statement. *OSCAR · Logs* lists them.
  **#1235 (1.11.513): the data file is read once per version.** The
  runner's four checks share `runDatafile.forChecks(path)`: parsed once
  per version of the file (`fileVersion()`: size, mtime and ctime in ns,
  inode), **frozen** (a check that writes into it throws, so the checks
  stay readers), and shared by the runs starting together (the promise is
  kept). `GET /data` with a run's secret serves `runDatafile.runCopy()`,
  keyed by company and `runCopyVersion()` (the file's version, the stored
  framework and the TRAIN rows, hashed: a save re-encrypts, so any save
  makes a new copy). 32 entries of each, least recent dropped. A new input
  of the run's copy must go into `runCopyVersion()`. Metric
  `oscar_run_datafile_reads_total{use, from}`. **A Grafana series put on
  the right axis is matched by its legend's exact name, and a legend
  never says "(right y-axis)"**: Grafana adds it, and a `byRegexp` matcher
  was not applied (`run-work-metrics.test.js`).
  **#1236 (1.11.514): the catalogue is read once per version.**
  `collectionJson()` (`catalogueSource.js`) keeps each file of the
  collection parsed and **frozen** while its `fileVersion()` is the same
  (the collection is refreshed without a restart, so it is looked at each
  call). The Run page's facets (`facetsFor()`), the coverage report and
  the AI analysis read `catalogueEntries()`, never the simulator's data
  file (1.7 MB, about 15 ms a call before). Every reader works on copies
  (`catalogueDatafile()` clones): a new one that writes into what it is
  given throws (`catalogue-source-kept.test.js`).
  **#1246 (1.11.515): the latest run of each scenario asked.**
  `latestRunStates(companyId, user, codes)` (`runCandidates.js`) is one
  statement: the codes as one `json_each(?)` list, a correlated
  `LIMIT 1` per code **`INDEXED BY idx_runs_company_scenario`**. Left to
  itself the planner took `idx_runs_company_queued` (it gives the order),
  which walks every run of the company for a code never run: when an
  index gives the ORDER BY but not the equality, check the plan. The
  failed checks of a finished run are counted once and kept (50,000 runs):
  the runner stores them before the final status, and nothing else writes
  `run_assertions`; a new writer of a finished run's checks must drop
  that cache. `run-candidates-latest.test.js` compares with the old
  reading on 400 drawn runs. **#1256 (1.11.516): read in slices.** After
  a restart, the first count of a company (up to 500 runs, cold disk)
  held the thread 1.1 to 1.6 s: both reads now go 50 runs / 100 codes a
  slice (`inSlices()`) with `setImmediate` between, so `latestRunStates()`,
  `facetsFor()`, the preview and the launch's `queueBatch()` are async. A call keeps its
  own counts (another request may evict the cache between its slices).
  **#1237 (1.11.517): SQLite's memory.** The server's connection sets
  `cache_size` 64 MB, `mmap_size` 256 MB and `temp_store = MEMORY` before
  the schema (SQLite's defaults: 2 MB, no map, files);
  `OSCAR_DB_CACHE_MB` (2–1024), `OSCAR_DB_MMAP_MB` (0–2047: Node's SQLite
  caps the map at `0x7fff0000`) and `OSCAR_DB_TEMP_STORE` (MEMORY/FILE),
  read before the database opens. A PRAGMA takes no bound value: its text
  holds a checked `Number`, never the setting's text (`db-memory.test.js`
  counts two such PRAGMAs). `memorySettings()` reads what the connection
  uses (a `:memory:` database has no `mmap_size` row) for the start-up
  line and the gauges `oscar_db_memory_bytes{use}` / `oscar_db_temp_store`.
  The checkpoint thread's connection keeps the defaults. To be measured on
  the test machine (one batch with the three set to SQLite's defaults).
  **#1238 (1.11.518): statistics.** The checkpoint thread runs
  `PRAGMA optimize(0x10003)` (lists only), then each `ANALYZE "main"."t"`
  alone (`analysis_limit` 1000, 250 ms pause), a minute after the start and
  daily; `OSCAR_DB_OPTIMIZE=off` stops it. **The server's connection has a
  busy timeout of 5 s** (`new DatabaseSync(…, { timeout })`; Node's
  default 0 failed a write at once while another connection held the
  lock). **Another connection's ANALYZE is not seen** once
  `sqlite_stat1` exists (rows change, the schema does not), so
  `onStatistics()` runs `ANALYZE sqlite_schema`; `EXPLAIN QUERY PLAN`
  alone never looks at the schema version, so a plan test runs a real
  query first. An error of the statistics never ends the thread.
  **Off by default since #1269 (1.11.524)**: `analysis_limit` bounds the
  sample only, each index is still read in full to count it (measured:
  a limited ANALYZE as long as a walk of the index), under the write lock.
  On the k3s test machine a minute after a restart (10 GB, cold), one
  table took over 60 s: two sign-ins failed "database is locked" after
  the 5 s busy timeout, and the watchdog gave the silent thread up. The
  worker now posts `analyzing` before each ANALYZE and `watch()` does not
  count that time (one error line past `staleMs`); `daily` stays a choice.
  **Never run ANALYZE while the server serves writes on a large database.**
  **#1239 (1.11.519): indexes.** `idx_runs_active` (partial, `status IN
  ('QUEUED', 'RUNNING')`, in schema.sql and migration 55) serves the queue
  panel; the query must keep that exact `IN` for SQLite to use it.
  Migration 55 drops `idx_runs_company_id` and `idx_run_assertions_company
  | _category | _domain`, **removed from schema.sql too** (schema.sql runs at
  every start and would make them again). A new index is a cost on every
  stored check: read the queries first (`db-indexes.test.js`).
  `inferParentRequestId(plan, url, scenario)` looks in `plan.stored` (the
  run's stored requests by scenario, last 30), no query.
  **#1240 (1.11.520): a slice checks its time after each check.** A
  request is stored in steps, `storeStep()`: `startRequest()` (its row,
  its suite's when first), `storeNextCheck()`, then `finishRequest()`
  with the last check (suite totals when last); `plan.next` is the
  request being stored. With `sliceMs` 0 a slice is one step. Histogram
  `oscar_results_slice_seconds`.
  **#1720 (1.11.678): a request's row is written once, with its totals.**
  A row of `run_requests` holds the bodies of its request and of its
  answer, and SQLite writes a whole row at each change of it. The checks
  of an entry are read before its row is written (`checksOf(entry)`), so
  `totalsOf()` counts them then and `REQUEST_SQL` inserts `total`,
  `passed`, `failed`, `result` and `vendor_capability` with the rest: **no
  statement updates a request's row afterwards** (`results-store-slices`
  reads the statements the store runs). A reader may see, while the run
  stores (its status is still RUNNING), a request whose row counts checks
  that are not all stored yet. The suite's totals are still written after
  its last request: a suite's row is small. The rows stored are the same,
  table by table: compared with the code of before on 600 drawn results
  files under four slice settings and on 56 results files of the Bruno CLI
  (118 suites, 836 requests, 10,082 checks). On those 56 files the log
  takes 3 to 5 % fewer pages (the gain is for a request whose row and its
  totals fell in two slices); the time is the same.
  **#1241 (1.11.521): statements kept.** `all`/`get`/`run` go through
  `statementFor(sql)` (a Map of 200, least recently used goes). **A test
  that reads the statements a route runs through `jest.spyOn(db,
  'prepare')` calls `keepStatements(false)`** in `beforeAll` (and `true`
  after), or a repeated query never reaches `prepare`. `_key()` keeps the
  key while `ENCRYPTION_KEY` is the same text.
  **`getConfig()` reads through `get()` since 1.11.625** (#221 review): it
  prepared its statement at each call (5 µs a read against 1.7 measured),
  and the queue asks at each turn. The statement is kept, never the value:
  a change in Server Config is read at the next call. A read written with
  `db.prepare()` in a function called often is neither kept nor timed:
  give it to `all`/`get`/`run`.
- **A file of a run is read and written a part at a time, no reader parses
  one whole past 16 MB, and the results files in memory together have a
  budget** (#221 review, 1.11.638). A run's results file is as large as the
  provider's answers, up to the 100 MB of a run's file, for rows that keep
  100 KB of each answer. Decrypted and parsed whole, a file of that size
  held the thread for about a second on one machine (decrypted 0.24 s, made
  text 0.1 s, parsed 0.72 s) and was in memory some five times over; the
  server's container has 1 GiB on Kubernetes.
  - **The file helpers** (`utils/at-rest.js`): `encryptToFileAsync()`
    writes a buffer above `PART_BYTES` (1 MB) a part at a time, the same
    envelope as `encryptBuffer()`'s: the tag's place in the header is
    written last and the file takes its name after that.
    `decryptFromFileInParts(path, { maxBytes, timed })` reads the same way
    and gives the bytes only once the cipher's check has passed. The wait
    for the disk between two parts leaves the thread to other requests.
    **A new reader of a file of a run uses it**, with a `maxBytes`;
    `decryptFromFileAsync()` stays for the files OSCAR sizes itself.
  - **A route that serves a file of a run reads it through `readRunFile()`**
    (#1614, 1.11.641; `utils/runDocument.js`): the helper above, with the
    ceiling of a run's file. `GET /v1/runs/:id/artifacts/:aid` and
    `GET /artifacts/:runId/:filename` did the last reads of a run's file in
    one block (15.5 MB: 22 ms of the thread, 5 at most now; 100 MB: 249 ms,
    40 at most). A file past the ceiling is the 500 of a file that cannot
    be read. `health-checks.test.js` pins the first line of the second
    route: a line added before it moves that test.
  - **A text is put in lower case once per address found, never once per
    place found; a whole report is rewritten an address at a turn** (#1614,
    1.11.641; `utils/sharedRunView.js`). A run shared with another company
    is shown with the distributor's addresses replaced. `replaceEmails()`
    lower-cased the whole text again after each place it replaced: 8.6 s of
    the thread for a report of 15.5 MB with 438 places, 32 ms now.
    `replaceEmails()` is for a field, `replaceEmailsInTurns()` for a file
    (`TURN_CHARS`, 256 KB, then a turn of the thread). The one-pass
    replacement is held to one place at a time, `replacedOneAtATime()`, by a
    test on texts drawn at random: **change both or neither** (what a place
    is: the next entry).
  - **An address is replaced where it is in the text, whatever the letters
    before it: a place found in the lower case is brought back to the text**
    (#1616, 1.11.643; `utils/lowerCasePlaces.js` since #1620). An address
    is looked for in the text's lower case, and a letter may take more
    characters there than
    it is (one does today, and takes two). For a text that is not as long as
    its lower case, `Places` reads the two side by side, each character
    asked the length of its own lower case (no letter is named), and the
    place replaced is every character whose lower case the place found
    holds, in whole or in part. A text as long as its lower case is read
    place for place (`SamePlaces`): the test asks every character, and none
    is shorter in lower case. What follows a name written in is read from
    the end of the name, so the one pass is for every address of plain
    ASCII, whatever the text and the name; one place at a time stays for the
    other addresses. 15.5 MB with 438 places: about 40 ms before and after
    for a text as long as its lower case, about 0.2 s for one that is not
    (its lower case alone takes 73 ms a time, the reading 40). The test's
    own `oneAtATime()` counts a place another way (the lower case of what
    stands before each character) and is the reference on texts drawn at
    random, such letters among them; the former loop stays the reference
    for a text, addresses and a name each as long as its lower case. **A
    test compares a long text as a whole** (`===`), never through
    `toBe()`, which prints both; the names written in are tried in a
    process of its own, with a time allowed.
    Since #1620 (1.11.644) the reading and the two ways of replacing are
    `utils/lowerCasePlaces.js` (`replacedWhereItIs()`), moved out of
    `sharedRunView.js` unchanged, and the hosts of an AI analysis's
    download go through it too: `shared-run-view.test.js` and
    `ai-analysis-download.test.js` both hold a change of it.
  - **The entries of a results file are found by their bytes**
    (`reports/resultsParts.js`): `layoutOf()` finds the list (the CLI's
    `[ { "results": [`, a list of entries, an object with `results` or
    `testResults`), `spanReader()` gives each entry's place, so many bytes
    a call. Its tests hold it to `JSON.parse` on the same text at every
    step size, with lists drawn at random. **Its loop is the cost of
    reading a file in parts**, as much as parsing the same bytes (2.7 ms a
    MB measured, after 8 at first): measure before changing it (`node` on
    a file of 100 MB, not a unit test, where it runs slower). A short string is passed byte by byte, the rest of a long one
    by a search for its next quote; a place reached by that search is not
    known to be outside an escape, so the two are never mixed inside one
    wait (`far`): the tests caught exactly that.
  - **A results file is masked on its bytes, in turns, before it is kept**
    (#1642, 1.11.660; `reports/redactResults.js`). The `headers`
    objects are found by `Buffer.indexOf` and parsed one at a time (1 MB
    at most); each value of the run is found by `Buffer.indexOf` a window
    at a time (`WINDOW_BYTES`, 1 MB); whether a place is inside a text is
    read from the start of its line, a long line a window at a time. 116 MB
    with 2,751 places: 166–205 ms in all, no step longer than 18 ms but for
    a garbage collection; one line of 50 MB: 22 ms at most. A first version
    matched the names anywhere in a lower-case copy of the file: 1.7–2 s,
    steps of 130 ms (a string's `indexOf` cost 6.6 ms a MB for 13 names,
    `Buffer.indexOf` 0.2). **A search over a whole file is
    `Buffer.indexOf`, never a string's.** Its tests hold it to a
    reference that parses the file, on 300 files drawn at random at four
    window sizes.
  - **`extractStructuredResults()`** reads in slices as it stores:
    `timeRead` runs each piece (a part decrypted, a slice of entries
    found and parsed), so `results_read` is the sum of its pieces. A file
    up to `SMALL_FILE_BYTES` (1 MB) is parsed whole as before: one piece,
    about a slice. Above it, finding the entries adds about 40 % to the
    read (2.7 MB: 14 ms in one block before, 20 ms in pieces; 62 MB: 0.7 s
    either way, in pieces of 30 ms at most). An entry is kept parsed up
    to `KEEP_BYTES` (8 MB) of the file; past it, it is parsed again in the
    slice that stores it (`entryOf()`). An entry longer than `MAX_ENTRY_BYTES` (16 MB),
    or a file of more than that which is not laid out as a list of
    entries: the run's results are not stored and its log says why. A
    file whose requests are all left out stores nothing, without the
    error line it gave.
  - **`resultsRoom`** (`utils/byteBudget.js`, 256 MB): a run takes its
    file's size before it reads it and gives it back once its results are
    stored; past the budget the next runs wait their turn, in order, and
    one alone is always let in.
  - **The comparison of two runs** (`reports/diff.js`) parses a file
    whole: it reads one up to 16 MB, through the same reader, and answers
    422 past it. Its route awaits now, so **it asks again after the read
    what it checked before it** (`canUserSeeRun()` for both runs, the
    stored comparison): a route that awaits between a check and a write
    does the same.
  - The call that takes a pod's result file keeps the body it was given,
    not a copy of it. Still whole in memory, each for the time of a call:
    that body (`express.raw`, two a run at most) and the run's file the
    runner reads before it stores it, with its masked copy (#1642).
  - Proved on the file the pinned CLI writes and on 300 files drawn at
    random, in every layout: the rows stored are those the code before
    stored, entry kept or read again. Tests pass `smallBytes: 0` (every
    file in parts), `keepBytes: 0` (every entry read again) and a `room`
    of their own.
- **A run's report file is stored compressed, then encrypted, by
  `storeReportFile()`, and read by `readReportFile()` with the most the
  report may hold; nothing else writes or reads one** (#1743, 1.11.685; the
  maintainer's decision of 2026-12-27, written with its measure in the
  issue). The HTML report and the JSON results of a run are text and were
  70 % of what production stores (20 GB beside a database of 8.8 GB). A
  report is compressed when it is stored, since an encrypted file does not
  compress: never by a later pass. The files stored before are not
  converted (the retention of #1243 removes them), and every reader takes
  both forms for ever. The module is `utils/reportFile.js`; the two
  envelopes are `utils/at-rest.js`'s, because the key, the cipher, the
  folder a file may be written in and the reading in parts are there, and a
  form that reader did not know would be a plain file to it.
  - **A file's first six bytes say its form, before anything is
    decrypted.** `OSCAR1` is a file as it is, encrypted: every file stored
    before, a report that compression does not make smaller on the disk
    (the compressed form's header is four bytes longer), and every other
    file of `at-rest.js`. `OSCARZ` is a compressed report: marker, IV, tag,
    the size of the report as it was (32 bits, little-endian, in clear),
    then the ciphertext. The marker and the size are under the cipher's
    check (its additional data): one changed where the file is kept is
    refused before anything is inflated. `isEncryptedBuffer()` knows both;
    `decryptBuffer()`, `decryptFromFile*()` and `decryptFromFileInParts()`
    refuse an `OSCARZ` file (`ECOMPRESSED`) and never give it back as the
    plain file of long ago, whose branch is for a file with neither marker.
    **A new writer of a file that is not a run's report keeps
    `encryptToFileAsync()`**: `report-file.test.js` reads the source for
    the callers of `storeReportFile()` and `encryptCompressedToFileAsync()`.
  - **The compressed bytes are one gzip member, made by `zlib.gzip()` at
    level 1.** Ten bytes of header, the report as raw DEFLATE, then its
    CRC-32 and its size: zlib computes both while it compresses and checks
    both while it inflates, in its thread pool, and the DEFLATE bytes are,
    byte for byte, those `zip.js` `deflated()` gives for the same report.
    So the archive of a batch puts a compressed report in as it is stored
    (`readReportForArchive()`, then `zipWriter().deflatedBytesEntry(name,
    bytes, { size, crc })`): nothing is inflated and nothing compressed for
    it, and the archive is the same file whichever form its reports are
    stored in. A report stored as it is goes through `deflatedEntry()` as
    before.
  - **A read is bounded by its reader, never by the file.** `maxBytes` is
    the most the report may hold as it was: `MAX_RESULT_BYTES` for a
    report served, the archive, a pod's file and the results read to be
    stored, `MAX_ENTRY_BYTES` for the comparison. A compressed file that
    states or stores more is not read (`ETOOBIG`, the code of a file as it
    is that holds more); the others are inflated with
    `maxOutputLength` at the smaller of what the file states and that
    bound. One that inflates past it, is cut, or whose size or CRC is not
    the report's is refused with the code `EREPORTFILE` (`why`: `form`,
    `size`, `too_long`, `cut`, `check`). **A reader answers it as its file
    that cannot be read, by the code, never by the message**: the 500 of a
    report served, the 422 of a comparison, a report left out of an
    archive, a run whose results are not stored and whose log says so.
  - **A limit or a budget counts the report as it was**
    (`countedBytesOf()`: the size the header states plus the 34 bytes of
    the first envelope, which is the length of the same report stored as it
    is). The 50 files and 200 MB a run of `runResults.js`, `resultsRoom`
    and `oscar_run_results_bytes` mean what they meant: what a run may send
    and what a read holds in memory, not what the disk holds.
    `extractStructuredResults()` is told that count by the reader once the
    file's first bytes are read (`onCounted`), takes its room there, and
    the rest is read after: the file is opened once. `listRunResults()`
    reads the folder's names and opens nothing.
  - **Off the thread means the calls, too.** Compressing and inflating are
    zlib's asynchronous calls; what the thread does for a report is the
    cipher on a tenth of the bytes, and the calls themselves. One
    asynchronous zlib call takes about 0.2 to 0.3 ms of the thread from a
    cold start whatever the size, 4 bytes or 6 MB, so three things keep a
    small report at the cost it had. The output is asked in one chunk
    (`chunkSize`: a quarter of the report to compress, the bound plus one
    byte to inflate), since zlib hands each chunk over on the thread and
    joins them there: inflating 6.4 MB took 7 ms of the thread with the
    default 16 KB and under 1 ms in one chunk. The compressed envelope's
    one write and its rename go through `fs`'s callbacks, about 0.05 ms a
    file less than `fs.promises`. And the results reader opens its file
    once (above). A report of an empty buffer makes no zlib call.
  - **In pod mode a report is compressed twice and inflated once**: stored
    compressed by the call that takes the pod's file, read back by the
    runner, masked if it is the results, and stored again by
    `storeArtifact()`. All of it is off the thread; the run image, the
    pod's program and what a pod sends are unchanged.
  - **Nothing else changed its reading.** The retention pass removes files
    by their path; the backup, restore and `oscar-data.sh` scripts copy
    files; `encrypt-existing-artifacts.sh` skips a file `isEncryptedBuffer()`
    knows, so a compressed report is left as it is. A server of an earlier
    version does not know `OSCARZ` and takes such a file for a plain one:
    the changelog of 1.11.685 says what going back means.
  - **Measured** on 100 runs of the measured shape (two files a run, 0.36
    MB a file on average, two runs of 6 MB a file, 72.6 MB in all), on the
    development machine, main and branch in turn, four rounds each, the
    thread's active time read from the event loop's utilisation. On the
    disk: 72.6 MB as before, 8.6 MB now (8.4 times; production's own
    reports gave 10.3). The two files of a run written: 1.30 ms of the
    thread a run before, 1.12 now (the 98 ordinary runs 1.17 to 1.08, a run
    of 6 MB 7.4 to 3.2). Its results read and stored: 9.56 ms a run before,
    9.70 now, of which the storing in slices, whose code is the same, 7.09
    and 7.20; without those slices the whole of a run is 3.77 ms before and
    3.62 now. `results_read` of `oscar_run_work_seconds`: 2.01 to 1.88 ms a
    run. The event loop's delay while the runs are stored: 3.7 to 2.6 ms on
    average, 19.9 to 16.1 ms at the 99th percentile, 65 and 70 ms at most.
    The one place that takes more: around the read of a small results
    file, the inflate call's own cost, about 0.16 ms a run outside the
    clocks, for 0.13 ms less cipher inside them; read alone from a cold
    start, a results file of 0.35 MB takes 0.43 to 0.51 ms of the thread as
    it is and 0.70 to 0.74 compressed, one of 1 MB 0.8 to 2.5 and 1.2 to
    1.3, one of 6.4 MB 4.1 to 4.9 and 2.4 to 2.8. Each HTML report read
    back: 0.46 ms both. The archive of the 100 runs: 294 ms of the thread
    before, 79 now, made in 0.09 s where it took 0.55 s. Writing takes
    longer on the clock (the 98 runs' files in 0.30 s where they took
    0.16 s): it is the thread pool's time. Two identical rounds differ by
    up to 5 %: compare back to back, several rounds.
- **A finished run keeps its detail for a time and its result without a
  limit; what computes a result reads nothing that goes** (#1243, 1.11.684;
  the maintainer's decision of 2026-12-27, written with its measure in the
  issue). The detail is what is opened to see what was exchanged: the four
  body and header columns of `run_requests`, the run's log (`run_events`)
  and its report files (`run_artifacts` and `data/artifacts/<runId>/`). The
  result is the run's row, its suites, its requests by name and status,
  every check with its failure text (`run_assertions`) and its warning
  lines. `runs.detail_removed_at` (migration 76) says since when a run's
  detail is gone; nothing is ever removed of a result. The setting is
  `RUN_DETAIL_RETENTION_DAYS` of Server Config: 90 by default, 0 keeps
  everything, otherwise 30 to 3650 whole days (`floor` and `whole` in
  `CONFIG_SCHEMA`; the pass reads any value outside them as 90).
  - **A new reader of the four columns, of `run_events` or of
    `run_artifacts` is one of two kinds.** One that *shows* the detail says
    that it is gone, with the words of `utils/runDetailGone.js`
    (`goneTitle()`, `goneProblem()`: "The detail of this run is no longer
    kept (removed on <day>)") and the status its route had for "nothing
    there": never an empty page, never a 500. One that *computes a result*
    reads what stays, and `run-detail-result-kept.test.js` is extended with
    it: that test builds runs with everything, reads the coverage (by
    capability, points, by function), a published report's comparison, the
    trends, the suggested findings, a batch's failures, the offer option
    report, the fault detection and the Company API's results, runs the
    pass and compares. `api/helpers/runDetail.js` is of the second kind in
    spite of its name: a run's failed checks and warnings for the API.
  - **What the result needed of the detail is kept before the detail
    goes, in three places.** (1) What an answer said was wrong:
    `run_requests.problem_code` (in clear; `''` when the answer names none,
    `NULL` while nothing was written) and `problem_text` (the title and
    detail as JSON, encrypted), written when a run's results are stored
    (`structureResults.js`) and by the pass for a run stored before, in the
    statement that empties the four columns. Both go through
    `utils/requestProblem.js`; a reader takes the column first and the body
    only where the code is `NULL` (`batchFailures.js`, `coverageRuns.js`,
    `runDetail.js`). (2) The warning lines of a run that is not marked
    `warn_lines_kept`: copied to `run_warning_lines` under the ids of their
    log lines, and the run marked, before any line of its log goes;
    `run-warnings.test.js` holds the three readers to the rows their old
    statements gave. (3) Two kinds of log lines stay in `run_events`: those
    of category `offer_options` (the offer request option report) and a
    line of another level than `warn` that holds a `[WARNING]` line (the
    fault detection and the known deviations read them, through
    `logRowsWithWarningsOf()`). The log route serves none of them for a run
    without its detail.
  - **The pass is `worker/runDetailRetention.js`, started by `server.js`
    alone** (`schedule()`: the first ten minutes after a start, then one an
    hour, timers that do not keep the process; `closeLoadedServers` stops
    it in tests). It takes the runs COMPLETED, FAILED or CANCELLED that
    ended (`completed_at`, else `queued_at`) before the limit, are not
    shared and are not done, oldest first, by pages of 50 read through
    `idx_runs_detail_kept`. For one run: its files first (through
    `listRunFolder()` and `removeRunFile()`, a link removed as a link, a
    folder deeper than two levels left), then its rows in slices of about
    20 ms, each one `transaction()`, in an order that lets a slice stop
    anywhere (file rows, requests four at a time, the warning lines, the
    log 500 lines at a time, the mark last). Every step can be done again:
    a run interrupted or left is taken whole by the next pass. A pause
    follows each slice and each run (100 ms, or three times the time just
    spent). **Nothing while a run is QUEUED or RUNNING**: the pass looks
    before each run and between two slices, stops, and is tried again a
    minute later. Five runs in a row that cannot be done end the pass; an
    error is logged by its code, never its text. One audit line a pass that
    did something, with counts only (`run_detail_removed:runs=N:left=M:days=D`).
  - **A writer of a finished run's rows forgets what is kept of that run
    in memory**: `forgetRunCountsOf()` (`routes/runs.js`), `forgetDetail()`
    (`api/helpers/runDetail.js`) and `forgetRunPart()`
    (`api/helpers/coverageRuns.js`), each for one run. `server.js` gives the
    three to the pass as `onRunChanged`, called for a run changed whole or
    in part.
  - **A partial index is covering only when the column of its condition is
    among its columns.** `idx_runs_detail_kept` is
    `(COALESCE(completed_at, queued_at), id, status,
    shared_with_certifier_at, detail_removed_at) WHERE detail_removed_at IS
    NULL`: without the last column SQLite reads each run's row to check the
    condition (39 ms against 1.2 ms for 30,000 runs). The pass's four reads
    of `runs` name the index (`INDEXED BY`) and `run-detail-retention.test.js`
    reads their plans. No index on `run_requests` or `run_events` (the
    #1295 rule): a run's rows are found by the indexes they have.
  - **A run shared with a certifier or an operator keeps its detail while
    it is shared** (`runs.shared_with_certifier_at`, or a `run_share` row
    not revoked): proposed with the decision and confirmed by the
    maintainer on 2026-12-27. Once it is no longer shared, the next pass
    takes it if it is old enough: its age is counted from its end, not from
    the day the share ended.
  - **What an answer says of a run without its detail** (statuses as they
    were). 200 with `detail_removed_at`: `GET /v1/runs/:id` and the lists,
    `/logs` (no line), `/requests` and one request (the four `null`),
    `/artifacts` (none), `/v1/reports/requests/:id/messages`, and
    `/v1/reports/configured` (`detail_removed: [{ run_id,
    detail_removed_at }]`, the lines of the other runs). 404 with the
    sentence: a report file by id or by name, and `reports.zip` when no run
    of the batch has its reports (it holds those of the runs that do).
    422 with the sentence: `POST /v1/reports/compare`, which reads two
    results files (a comparison stored before is still answered). The
    Company API and the MCP tools answer what they did.
  - **Measured** on a scratch database made with `db.js`: 13,540 runs of
    production's shape (16 requests, 446 log lines, 259 checks, two report
    files of 0.9 MB together), 12,000 of them older than the limit, 0.69 MB
    of database a run where production has 0.38, the file cache emptied
    first. The 12,000 went in 22 minutes, 111 ms a run with its pause. A
    run's rows hold the thread 8.0 ms on average (median 7.7, 95th
    percentile 10.8, 99th 12.9, longest 44); a run is one slice, two for 9
    of the 12,000; the longest slice is 40 ms (the read of a run's answers
    from a cold disk) and two of 12,009 pass 25 ms. The thread is held 7 % of the time;
    the event loop's delay is 1.2 ms on average, 11.7 ms at the 99.9th
    percentile, 42 ms at most. A run queued in the middle: the pass did no
    more work and ended 104 ms later, its pause; a pass asked while a run
    is queued or running takes 2 ms. The page's counts take 21 ms on a cold
    disk, under 1 ms after. The database file keeps its size (9.3 GB) with
    72 % of its pages free for the runs to come; the report files go from
    11.9 GB to 1.4 GB. **The pause is 100 ms for the disk, not for the
    thread**: with 25 ms the same pass took 8 minutes and 8 slices of
    12,010 took more than 50 ms, one of them 0.62 s, nearly all of it in
    their COMMIT: a write to the journal that met the disk busy with the
    checkpoints and the files being freed; with 100 ms no slice passes 41 ms, and the one that passes 30 ms
    spent 0.1 ms in its COMMIT. A pass has no hour to keep.
