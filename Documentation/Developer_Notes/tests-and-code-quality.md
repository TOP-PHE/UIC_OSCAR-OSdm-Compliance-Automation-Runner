# Lint, tests and code quality

What ESLint reads and the two size limits with their baseline (`Oscar_Server/eslint.config.js`, `eslint.size-rules.js`); the lessons of the coverage push for writing tests; the method of the Sonar code-smell clean-ups.

- **ESLint reads everything; SonarCloud's version follows `package.json`**
  (#1381). `npm run lint` = `eslint src/ public/ tests/ scripts/`, then
  `npm run lint:library`, then the pages' inline scripts. The tests, the
  scripts and `Bruno_Collection/library-bruno` are read with
  `eslint.bug-rules.js` only: every rule an error, none about layout. The
  library's configuration is `Oscar_Server/eslint.library.config.js`, started
  from the repository root (with `-c`, ESLint's base folder is the one it is
  started from; a lint file inside `Bruno_Collection/` would be a collection
  change). `SHARED_THROUGH_GLOBAL` there lists the 1 name library modules
  use without requiring it (each ends with `Object.assign(globalThis,
  module.exports)`): **it may only get shorter** (34 until OTST_V2.0.285,
  32 until OTST_V2.0.287, 3 until OTST_V2.0.288, 2 until OTST_V2.0.289; the
  entry on the name left is in `collection-library.md`). `lint-config.test.js` reads
  the library without the list and asks that the undefined names be the list,
  name for name; it starts ESLint's CLI with a configuration of a moment,
  because **ESLint's API cannot be loaded under Jest** ("A dynamic import
  callback was invoked without --experimental-vm-modules"). `sonar.yml`
  passes `-Dsonar.projectVersion` from `Oscar_Server/package.json` (digits and
  dots only): kept by hand in `sonar-project.properties`, it stayed at
  1.11.178 from July to November 2026 and the gate counted all that time as
  new code. **SonarCloud's gate had a 35 % coverage floor until 2026-11-22, when the
  maintainer set it to the 83 % the properties file documents; a changed gate
  shows in `project_status` only after the next analysis**; its conditions are read without a token from
  `api/qualitygates/project_status` (*OSCAR - GitHub and CI set-up*, § 7, 10).
- **A new function is held to two limits by `npm run lint`** (#1385):
  `Oscar_Server/eslint.size-rules.js`, `complexity` 15 (variant `modified`: a
  `switch` counts once) and `max-lines-per-function` 100 (blank lines and
  comments out; the function's own first and last lines count), in the `src`,
  `public` and library blocks, not the tests. What was over them is ESLint's
  own baseline (bulk suppressions, ESLint 9.24+): `eslint-suppressions.json`
  (found by itself in the folder ESLint starts in: 101 + 16 since #1408) and
  `eslint-library-suppressions.json` (`--suppressions-location`, 78 + 20
  since #1407),
  paths with forward slashes from that folder. **One more function over a
  limit in a file fails (exit 1, every one of the file listed); one less
  fails too (exit 2, "suppressions left that do not occur anymore") until
  `npm run lint:baseline` prunes.** No script passes `--suppress-all` or
  `--suppress-rule` (a test): they would set any rule aside. The records
  were made once with `--suppress-rule complexity --suppress-rule
  max-lines-per-function`. Raising a count is a hand edit of the JSON and of
  the totals in `lint-config.test.js`. It is cyclomatic complexity, not
  Sonar's cognitive one (S3776): the two numbers differ for one function.
- **Test coverage was a deliberate, ratcheted push** (2026-07-02, 6 PRs:
  #461–#466) from ~50% to ~88% line coverage on `Oscar_Server/src`, biggest
  gaps first: the 3 previously-untested route files → `runs.js`/`admin.js`/
  `company.js` → `mailer.js`/`middleware/auth.js`/`worker/auth-profiles.js`
  → `worker/runner.js` (the Bruno orchestrator, hardest — `child_process`
  fully mocked, never a real subprocess) → `src/server.js` (the app entry
  point — real side effects at require-time: `process.exit(1)` on missing
  env, a real `app.listen()`). `sonar-project.properties` documents the
  `new_coverage` gate-floor ratchet history (35%→83%) — bump it again next
  time a batch meaningfully raises the overall number. **Hard-won lessons
  for writing more tests here, all learned the expensive way:**
  - Never emit synthetic events on a mocked `child_process` after a fixed
    `setImmediate`/sleep tick — the code under test may do several real
    `await`s before it actually calls `spawn()`; poll `spawn.mock.calls.length`
    instead, or the event fires before the listener is attached and the test
    hangs forever.
  - Never pick a "distinctive" fixed port for a test that calls a real
    `app.listen()` — it *will* eventually collide with something already
    bound on some CI runner. Use `PORT=0` (OS picks a free ephemeral port)
    instead; supertest wraps the exported Express `app` directly and never
    dials the real port anyway.
  - `runs.company_id` cascades on delete; `runs.user_id` does **not** — a
    test's own cleanup must delete `companies` before `users`, or a still-
    referencing `runs` row throws a foreign-key error.
  - Any new `os.tmpdir()` usage in a NEW test file must go through
    `fs.mkdtempSync(...)`, never a bare/predictable path — CodeQL
    (`js/insecure-temporary-file`) flags it as high severity, scoped to the
    PR's diff only (pre-existing code with the same shape isn't re-flagged).
  - Never build `new RegExp(someDynamicString)` to check if a string
    contains/matches something (even with manual `.replace()` escaping) —
    CodeQL (`js/incomplete-url-substring-sanitization`) flags it regardless
    of context. Use plain `.includes()`/`.toContain()` instead.
  - CodeQL notes (not just failures) on a PR's own diff block merging too,
    separately from the check-run status, if branch protection has "all
    conversations must be resolved" — an unused-import note is exactly the
    kind of thing that silently blocks merge behind a green checklist.
  - **`at-rest.js` retries its rename, and a test that writes files should not
    need to** (v1.11.196). On Windows, OneDrive, Defender and the indexer
    briefly lock a freshly written file. The atomic temp+rename in
    `encryptToFile` / `encryptToFileAsync` then failed with `EPERM` and left a
    `*.tmp.<hex>` behind: 14 of 400 back-to-back rewrites on this
    OneDrive-hosted checkout, which is why the local full suite used to flake.
    Both writers now retry the rename, and the cleanup `unlink`, on
    `EPERM`/`EBUSY`/`EACCES`: 10 attempts, 940 ms total. They remove the temp on
    final failure. This is on every platform, so Linux CI exercises the path.
    If a local full-suite failure still shows `EPERM`, the lock lasted over a
    second — that is new information, not the old flake. Tests that need to
    inject it mock `fs.renameSync` / `fs.promises.rename` (see
    `tests/unit/at-rest-rename-retry.test.js`), and read the schedule from the
    exported `RENAME_RETRY_DELAYS_MS` rather than restating it.
  - **A test that opens a file must close it before removing it, and the test
    databases are removed by Jest's global teardown** (#583). Windows does not
    let an open file be removed; Linux does, so CI never showed it. Three
    places had it wrong, and on the maintainer's PC four days of work had left
    2 GB in the temporary folder. `db-migration29.test.js` and
    `db-migrations.test.js` boot the real `db.js`, which opens its database and
    never closes it: they now call `.db.close()` on what they required (the
    migrations have run by then). The first of the two used to fail as "Test
    suite failed to run" on Windows, on every branch. `tests/setup.js` removes
    the per-file database in `process.on('exit')`, while it is still open:
    that works on Linux only. So `tests/global-setup.js` names the run
    (`OSCAR_TEST_RUN`, in the database's file name) and sweeps leftovers older
    than six hours, and `tests/global-teardown.js` removes the run's databases
    after the workers have ended. `tests/helpers/temp-files.js` holds the rule
    for "this entry is ours"; `oscar-test-collection` is not, and the test says
    so. With `--runInBand`, and when a single test file is run (Jest then runs
    it in its own process), the database is still open at teardown on Windows
    and waits for the next sweep: checked, one file left per such run. The
    simulator's tests keep their temporary folders under one root per process,
    removed at exit.
  - **Mutation-check any test written as a regression guard** — assert it
    actually fails against the bug it claims to catch, before trusting it.
    Live example (#492): a `GET /` test written to catch the wrong SPA
    wildcard passed under *both* spellings, because `express.static` is
    mounted first and answers `/` out of `index.html` before the fallback
    route is ever consulted. The guard looked right, ran green, and proved
    nothing. The real discriminator was the route pattern itself
    (`app.router.stack` → `layer.route.path` / `layer.match('/')`) — a
    deliberate, documented coupling to an Express internal, because it is
    the only place the difference is observable. **A guard must also fail
    short**: a test that says a file of 100 MB is not read counts the bytes
    of the answer (`.buffer().parse()` in supertest) instead of keeping its
    text, or the rule taken away makes Jest print the file (#1614). A run of
    `server.test.js` alone needs `--forceExit` and a time limit (below).
  - **A wait measured across two threads starts from one event, never from
    the two ends of a message** (`db-statistics.test.js`, the busy timeout's
    test; seen on #1562's check, 2026-12-10). A worker held SQLite's write
    lock 300 ms from when it *posted* `'locked'`; the main thread's clock
    started when it *received* it and asked for 200 ms. A message 117 ms late
    on a runner failed the required check (183 ms). Now the two share memory
    (`SharedArrayBuffer` in `workerData`): the main thread sets a flag just
    before its synchronous write (it can send no message while it waits), the
    worker sleeps on it with `Atomics.wait()` (a bound of 30 s, then it gives
    the lock back unasked), holds the lock a fixed time from there, closes its
    connection in a `finally` and ends by itself; the test awaits its `exit`,
    never `terminate()`. A message posted just before a blocking
    `Atomics.wait()` does reach the other thread. **CPU load did not
    reproduce it** (the old test passed 30 times under 24 busy processes): a
    busy loop of 150 ms on the main thread as the message arrives did, every
    time, and is the check that the new test no longer depends on it.
  - **Two calls started together are answered in an order the test does not
    choose: a test says what holds in both orders** (`run-datafile-copy.test.js`,
    seen 2026-12-14). Two `forChecks()` of one path started in one
    `Promise.all`: each asks the file system first, the one answered first
    reads the file (`'file'`) and the other takes what that one read
    (`'memory'`). The test named the first call as the reader, which is the
    usual order and no rule: one of a pull request's two test runs met the
    other. It now asks for one of each. **To try an order, delay one answer**:
    a `jest.spyOn(fs.promises, 'stat')` that waits 50 ms after the first
    call's answer gives the other order every time, and the test must pass
    with the wait on either call. It must still fail when the two no longer
    share the read.
  - **A test file passes alone, as the first Jest run of a fresh copy: what
    a server's start makes on the disk, `tests/setup.js` makes** (seen
    2026-12-14). `setup.js` puts the database in the temporary folder
    (`OSCAR_DB_PATH`), and `db.js` makes the folder of its database, no
    other: `Oscar_Server/data` at a real start, and under test nothing made
    it until a test stored a data file or a report there. Four tests of
    `server.test.js` ask `GET /health`, whose write test needs the folder:
    503 (`data_dir`: `ENOENT`) when that file ran first in a copy without
    `data/`. **A full run hid it.** With no earlier run to go by, Jest starts
    the largest test files first; `server.test.js` is the fifth, and two of
    the four before it (`runner.test.js`, `runs-routes.test.js`) store files
    in `data/`. CI is such a run each time. `setup.js` now makes the folder,
    writes nothing in it and catches nothing: a folder that cannot be written
    still gives the 503 and fails those tests, one that cannot be made stops
    every test file with its path. The server's start is unchanged.
    `test-setup.test.js` runs a copy of the set-up as a process in an empty
    folder: once `data/` is there no other test can tell. **To look for such
    a dependency, run each test file alone with the folder removed before
    each** (`rm -rf data`, then `npx jest --runTestsByPath <file>
    --forceExit`, in a `git archive` copy; four copies sharing one
    `node_modules` through a link took 20 minutes for the 429 files):
    `server.test.js` was the only one. `--forceExit`, because a test file
    that loads the server and closes nothing gives its results and then stays
    open: `server.test.js` did until 1.11.642, and seven integration files
    still do (the next entry).
  - **A test file that loads the server loads it through `loadServer()` and
    ends with `afterAll(closeLoadedServers)`**
    (`tests/helpers/loaded-server.js`; 1.11.642, seen 2026-12-14).
    `server.test.js` run alone gave its 92 results, then "Jest did not exit
    one second after the test run has completed", and never returned. A load
    of `src/server.js` starts two things nothing ended, and **either one keeps
    a process open** (checked by leaving each in turn): its listeners, and the
    checkpoint thread of the `db.js` loaded with it. The server gives the
    first, for the tests alone, as `_httpServers` on what it exports: one
    `http.Server`, two with `INTERNAL_PORT`. Not `listeners`: the app is an
    EventEmitter, which has a method of that name. `stopCheckpointThread()`
    ends the second. **The thread's `unref()` does not hold**:
    `startCheckpointThread()` adds its `message` listener after it, and a
    `message` listener added to a Worker refs its port again (plain Node 22,
    no Jest: `unref()` then `on('message')` stays open, the other order ends).
    `db.js` is left as it is, that order included: it is part of a real
    server's start (a server whose port is in use says "started" all the same,
    Express 5 giving the error to the callback of `listen()`, and that port of
    the thread is then all that keeps its process: seen on `main`, not
    changed). **A thread left running is more than an open handle.** Its
    messages are handled after Jest has torn the file's modules down, and
    `checkpointMetric()` requires the metrics at each: Jest prints "You are
    trying to `require` a file after the Jest environment has been torn down"
    and sets the exit code of its process to 1 (`bailIfTornDown` in
    `jest-runtime`). **After `jest.resetModules()` a load of the server has a
    `db.js` of its own**, with a thread only that `db.js` can stop.
    `loadServer()` takes it with the server, so the helper is required once,
    at the top of the file, and called for each load (`server.test.js` loads
    three). `loaded-server.test.js` holds the rule twice. A process of its own
    (`tests/helpers/loaded-server-process.js`, plain Node) loads the server as
    a test file does, on both ports and twice as after `jest.resetModules()`,
    closes it and must end by itself: no test can show from inside a Jest file
    that the file's process ends. What still keeps it 10 s later it names
    (`process.getActiveResourcesInfo()`) and ends with code 3. And the test
    files are read: none requires the server itself. **Seven integration files
    still do, named there in a list that may only get shorter**
    (`internal-run-port`, `kept-pod-end-to-end`, `kept-pods-port`,
    `kept-run-pool-end-to-end`, `provider-data-route`,
    `provider-refresh-revoked`, `run-datafile-copy`): each run alone stays
    open as `server.test.js` did. **In a full run such a file fails nothing.**
    It shows in the "torn down" lines (32 on `main`, four from each of the
    eight files that loaded the server; none from `server.test.js` since, none
    at all without the seven), and in "A worker process has failed to exit
    gracefully and has been force exited". **That line alone does not tell
    them: a full run prints it with nothing left open too.** Jest gives a
    worker 500 ms to end (`workerGracefulExitTimeout`). A worker of this suite
    has run some 140 test files and holds 1.5 to 1.8 GB: asked to end with
    nothing open but its own output, it fires `exit` within 2 ms and its
    process is gone 0.6 to 1 s later (a probe put in `jest-worker` for four
    runs, then taken out). With the delay at 10 s the line is gone without
    those files; with them, the two workers that had run them still held their
    listeners and their threads' ports and were ended by force. One more file
    outlived its results, by 5 s, until 1.11.655: `alertmanagerConfig.test.js`
    (`reload()` in `utils/alertmanagerConfig.js` left its timer when `fetch`
    failed; it clears it now). The other 423 test files, run alone, end by
    themselves. **To look at one file:
    `timeout -s KILL 60 npx jest <file>`, then the same with
    `--detectOpenHandles`.** A file that stays open fails no test: only the
    time limit tells it.
    **A third thing a load starts keeps nothing open and still outlived a
    short file** (#1827, 1.11.719): the check of the audit trail a server
    makes when it starts, asked by a timer of 0 ms and made in turns.
    `run-endpoint-counter.test.js`, 34 tests in under a second, passed them
    all when run alone and ended with code 1: what the check requires once
    made was required after the file's modules were gone. In a full run it
    only added two "torn down" lines, and the CI job was green.
    `closeLoadedServers()` gives that timer its turn, then waits for the
    check being made; it starts none. **Of a new test file run alone, read
    the exit code, not only the results.**
- **Sonar code-smell backlog: five behaviour-neutral PRs, tracked in #523**
  (started 2026-10-05; 1,333 smells on `main`, 0 bugs, gate green). PR 1,
  server code, is #524 (v1.11.199, merged). PR 2, the "possible defect"
  findings in the UI and the Bruno library, is #525 (v1.11.202 /
  OTST_V2.0.101). PR 3, `public/js/scenarios.js`, is #526 (v1.11.204): 340 of
  that file's 373 findings. PR 4, the HTML pages, is #527 (v1.11.206). PR 5,
  the Bruno library, is #528 (1.11.345 / OTST_V2.0.188): 377 of 426. The
  gate only judges new code, so none of this blocks a release. What they
  established:
  - **#528's method, for a library rewrite:** plan rewrites from the AST
    (espree, in `Oscar_Server/node_modules`), not from text. Offsets in
    Sonar's `textRange` count UTF-16 units: a line with an emoji shifts a
    Python index. Read every `a && a.b` → `a?.b` whose value is kept or
    passed on: `null` becomes `undefined`, and `a?.b()` throws where `a` is
    `''`. Bruno's sandbox has no `structuredClone` (its globals are listed in
    `@usebruno/js/src/sandbox/node-vm/constants.js`), so S7784 stays. The
    simulator replay (`record before` from a `git archive` copy of `main`,
    so the branch can be edited while it runs) is the check for the
    library. The two HTML report writers have no tests: run old and new
    on the replay's `runs/*.json` and on random variants of a
    `.report_tmp.json`, strip the footer's clock, then break each rewritten
    line to prove the comparison sees it. In `sed`, `&` in the replacement
    is the match: that garbled the first harness.
  - **The findings are public.** No token is needed:
    `https://sonarcloud.io/api/issues/search?componentKeys=TOP-PHE_UIC_OSCAR_Temporary&branch=main&resolved=false&ps=500`
    (add `&pullRequest=N` instead of `branch` for a PR). Each issue carries an
    exact `textRange`, so a rename-type rule can be applied by range and
    asserted against the text it expects.
  - **`isNaN(x)` → `Number.isNaN(x)` is not a rename.** `Number.isNaN` does
    not convert its argument: on a `Date` it is always false. Test
    `date.getTime()`. `parseInt` and `NaN`, by contrast, are the same objects
    under `Number`.
  - **`a && a.b` → `a?.b` only differs when `a` is `0`, `''` or `false`**, and
    then only if the value is stored or passed on. Read those sites; the ones
    in a condition, a `||` fallback or a `!!` need no thought.
  - **What Sonar accepts for an ignored exception (S2486)**, worked out from
    which catches it flags: it only looks at a `try` with two or more
    statements whose catch parameter is unused. `catch { … }` with no binding
    passes; so does an empty block that holds a comment. A comment next to a
    statement, with an unused `(_)`, does not.
  - **A super-linear regex (S8786) is fixed by leaving one way to match**, not
    by tuning quantifiers, and proved by running old and new over every string
    on a small alphabet (7–10 characters, a few million inputs, seconds in
    Node). Trailing-run trims (`/x+$/`) become a loop.
  - **Not everything Sonar asks for is taken.** `for…of` over a `Buffer`
    measured 5× slower than the indexed loop (`zip.js`, S4138), so it stays.
    Code inside an already-applied migration is not restyled either. A finding
    left open on purpose is named in the CHANGELOG entry with its reason.
  - **The pages have a compile check now** (`tests/unit/ui-scripts.test.js`,
    #525). ESLint ignores `public/` and the inline-script lint only looks for
    a stray closing script tag, so a syntax error in a page used to reach
    `main` unnoticed. The same file runs page helpers in a bare `vm` context:
    `loadFunction(file, name)` lifts a top-level function out of a page by its
    `function name(` line and the next `}` at column 0. Use it for any pure
    helper touched in PRs 3 and 4.
  - **A trim after a collapse needs no quantifier.** `/^_+|_+$/g` right after
    `.replace(/_+/g, '_')` only ever meets one character at each end, so
    `/^_|_$/g` is the same thing and cannot backtrack. It is not the same
    where underscores the user typed survive (the ancillary code in
    `scenarios.js`): that one needs a real trim.
  - **Check the lines you touch for other findings first.** A pre-existing
    smell on a line you rewrite is reported on the PR as new. Sonar's
    newer rules also matter here: 20 un-awaited promises in `scenarios.js`
    (S9383) were typed as *bugs*, and a PR that rewrites such a line fails
    the gate. #526 fixed them first, before any restyling. Check for a new
    bug-typed rule the same way before PRs 4 and 5.
  - **Reading "ignored exception" findings found a real defect, #534:** Test
    Config treated any failed datafile load as "no datafile yet", and the
    scenario wizard then saved a fresh file over the stored one. It was fixed
    on its own (v1.11.201, the `loadForEdit` entry of `pages.md`), not inside the
    clean-up PR. Reading a finding is worth more than clearing it.
  - **A linear-time test should fail in seconds, not minutes.** Size the input
    so the old pattern takes a few seconds (60,000 digits for `parseVersion`).
    At 100,000 a regression would have held CI for minutes before failing.
  - **An action nothing awaits ends in `.catch(reportActionError)`** (#526).
    The click, change and timer handlers of `scenarios.js` are not async, so
    a bare `saveDatafile();` loses any rejection. `reportActionError` logs it
    and shows the reason as a toast. `ui-scripts.test.js` reads the source
    for a top-level async function called as a bare statement; a new one
    fails it.
  - **Flatten a nested conditional without touching the template.** Either
    `let x = ''; if (cond) { x = <the same template>; }`, or work the inner
    piece out in a variable before the template. The text of the template
    does not change, so neither does the HTML. Sonar does not look across a
    function boundary: a condition inside an arrow function inside a template
    is not "nested".
  - **Compare the old and the new page in a browser, by hash.** With no DOM
    harness for `public/`, this is the check that a restyling of a render
    function changed nothing: on a throwaway server, capture what the page
    builds and draws (every card, the framework editor, the wizard, the file
    the wizard would save with `Math.random` fixed), put
    `git show main:…/scenarios.js` over the file, reload, capture again,
    compare. #526 compared 86 captures. Restore the file with
    `git checkout --` and check `git status` straight after.
  - **A commit that only renames can be proved.** Undo the rename in both the
    old and the new text with the same regex and compare: any other change
    shows. Used for `Number.parseInt` and `replaceAll`.
  - **`esc()` keeps `replace()` with a global regex, in every page.** Sonar
    (S7781) asks for `replaceAll('<', ...)`. #526 did that in `scenarios.js`
    and CodeQL stopped recognising the encoder: it reported three escaped
    values reaching `innerHTML` as XSS. The data-flow paths in the SARIF
    (`gh api repos/.../code-scanning/analyses/<id>` with
    `Accept: application/sarif+json`) run straight through the `replaceAll`
    chain. The security scanner wins; the five findings stay open. PR 4 will
    meet the same encoder copied into the HTML pages: leave it alone there
    too.
  - **A large diff in a file makes CodeQL report that file's old alerts as
    new.** #541's check failed with 16 alerts, 13 of them open on `main`
    since May. `gh api .../code-scanning/alerts?ref=refs/heads/main` tells
    old from new. The 12 high ones (`Math.random()` feeding fields CodeQL
    reads as personal data) were fixed for real with `randomInt()` on
    `crypto.getRandomValues()` (#542). The `CodeQL` results check is not in
    the required list (`Analyze (javascript-typescript)` is), so GitHub would
    have merged with it red: read the checks, not only the merge state.
  - **Left open in `scenarios.js` on purpose (33):** the 5 in `esc()`; 20 functions over the
    complexity limit (S3776) and the 72-case switch (S1479), not planned; 4
    sequential `await`s in a loop (S9382); 2 TODO comments (S1135);
    `e.returnValue` in the unsaved-changes prompt (S1874), which older
    browsers need.
  - **PR 4, the pages, is #527 (v1.11.206): 90 of 113.** Five HTML pages changed.
    What it added to the method:
    - **A page can be compared with itself without a browser.** Run the
      page's inline script from `main` and from the branch inside
      `with (proxy) { … }`, where the proxy answers every unknown name with a
      stub and a fake `document` records each write (`innerHTML`, text,
      `checked`, Blob content, fetch calls, dialogs). A closing
      `proxy.__hook = c => eval(c)` inside the block lets the test set the
      page's `let` state and call its functions. Same scenarios against both,
      and the two recordings must be equal. Scratch work, not in the repo.
    - **Then prove the comparison reaches the changed lines:** break each
      changed expression in turn and check that it reports a difference. The
      first run missed nine sites (a function never called, a `fetch` that
      never answered, a fake element without the attribute it was selected
      by). A comparison that says "identical" has shown nothing until this is
      done.
    - **`getAttribute('data-x')` and `dataset.x` differ for a missing
      attribute:** `null` against `undefined`. Harmless when the page writes
      the attribute itself, but read each site.
    - **Do not rewrite a read that feeds an open code-scanning alert.**
      `switchHttpTab()` in `report-builder.html` keeps `getAttribute`: the
      value is the source of alert 37, and `dataset` might hide the flow from
      CodeQL without fixing it. `gh api …/code-scanning/alerts?state=open`
      lists the lines to stay off.
    - **`word-break:break-word` → `overflow-wrap:anywhere`** is the same
      rendering by definition (CSS Text 3). Checked by measuring 1,600 layouts
      in Chromium, with a control showing the measurement tells other wrapping
      rules apart. `overflow-wrap:break-word` is *not* the same in table cells
      and min-content boxes.
    - **`<\/script>` inside an inline script is not a needless escape**
      (S6535), whatever Sonar says: the HTML parser needs it.
    - **Take a nested conditional out as a top-level function** when it
      depends only on its inputs. `loadFunction()` can then test it, and the
      host function's complexity does not go up.
    - **Left open on purpose (23):** 21 `replace(/x/g)` in the pages' encoders,
      the one `getAttribute` above, the one `<\/script>`. Three tests in
      `ui-scripts.test.js` pin them. Out of scope: 97 contrast and 8 other
      accessibility findings (decision pending), 15 functions over the
      complexity limit.
