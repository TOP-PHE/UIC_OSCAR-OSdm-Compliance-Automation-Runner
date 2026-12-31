# OSCAR — project memory for Claude

Working notes for picking this project back up cold. See also `README.md`
(monorepo layout), `CONTRIBUTING.md`, and each user's persistent auto-memory
(PR workflow habits, cross-session project context) — this file is the
in-repo counterpart: technical state, not personal working style.

The decisions and rules of each area are in `Documentation/Developer_Notes/`:
§ 2 says how to use them and lists them.

**Checkout warning (read this first).** If you were handed a working
directory that looks like a *flat* layout (`src/`, `public/`, `tests/` at
the repo root, no `Oscar_Server/`/`Bruno_Collection/` split), **stop** —
that's a stale, pre-migration checkout with git history **unrelated** to
this repo (`git merge-base HEAD origin/main` returns nothing). This
happened once already (2026-07-02): the fix was cloning a fresh copy of
`TOP-PHE/UIC_OSCAR-OSdm-Compliance-Automation-Runner` as a sibling
directory and working there instead. Check `ls` for the `Oscar_Server/` +
`Bruno_Collection/` split before doing anything else.

## 1. Purpose & scope

**OSCAR** (OSDM Conformance Automation Runner) is a multi-tenant platform that
runs [Bruno](https://www.usebruno.com/)-driven conformance test scenarios
against vendors' **OSDM** (Open Sale Distribution Model — the UIC rail-ticketing
interop API spec, versions 3.5.0–3.9.0 seen across vendors) implementations,
and turns the results into structured pass/fail reports a certifier can act on.

Each vendor/operator (SBB, CHAPS/ČD, Paxone, ÖBB, Bileto, Turnit, SNCF, Sqills…)
is a **company** (tenant): its own users, encrypted per-tester OSDM credentials,
a **Test Framework** (what OSDM capabilities it declares support for) and a
**datafile** (the actual test scenarios to run against it). A **Test Manager**
configures both; **testers** (`company_user`) run scenarios and read reports;
**certifiers** (`certification_user`) get a read-only view (unless the company
turns that off); an OSCAR **administrator** manages tenants, not test content.

## 2. Architecture decisions already made

- **Two halves in one repo.** `Oscar_Server/` is the Node.js control plane
  (auth, REST API, SQLite, run orchestration, the admin/tester web UI).
  `Bruno_Collection/` is the actual OSDM test content — `.bru` requests +
  `library-bruno/` (shared JS validators executed *inside* Bruno's sandbox).
  They version independently (see §4) but are released as tested-together
  pairs recorded in `compatibility.json`.
- **Stack:** Node 24+, built-in `node:sqlite` (no native compile step),
  **Express 5** (since 2026-09-05, #492 — see the Express 5 entry of `ci-and-dependencies.md`),
  `@usebruno/cli` as the actual HTTP-execution engine (spawned as a child
  process by `worker/runner.js`). Vanilla JS + template-literal HTML on the
  frontend — no framework, event delegation keyed on `data-action`.

**The other decisions, and the rules that came out of them, are in
`Documentation/Developer_Notes/`, one note per area.** They were entries of
this section until 2026-12-12; each was moved to its note as it was.

- **Before you change anything in an area, read its note in full.** A rule
  in a note binds like a rule written here. The list of
  `Documentation/Developer_Notes/INDEX.md` says what each note covers and
  gives the opening of each of its entries: the rule itself, in the note's
  own words. The last line of this section names that file after an `@`: a
  session loads it with this one (#1725; the list stood here before).
- **A new rule, decision or lesson goes in its area's note, never in this
  file**: an entry of its own that opens with the rule in bold. Then run
  `node Oscar_Server/scripts/developer-notes-index.js`, which writes that
  list from the notes. `developer-notes.test.js` fails while the list is not
  what the notes give, when a note is not laid out as one, and when this file
  grows back (400 lines in all, 40 lines of this section before the line
  that names the list).
- A change that touches several areas is written in the note of the code it
  changes most; the other notes name it in a line.

@Documentation/Developer_Notes/INDEX.md

## 3. OSCAR/OSDM conventions & terminology

| Term | Meaning |
|---|---|
| **OSDM** | Open Sale Distribution Model — the API spec under test |
| **Scenario** | one Bruno-driven test case, keyed by a `code` (e.g. `OTST_SALE_PATCH_SRCH_CRIT_1ADT_1LEG`) |
| **`OTST_` / `NHF_` prefix** | standard happy-path test / "**N**ot **H**appy **F**low" negative probe (should be rejected) |
| **Datafile** | per-company JSON: `scenarios[]` + shared resource lists (trips, passengers, purchasers, fulfillment options); AES-256-GCM encrypted at rest |
| **Test Framework** | per-company *declared-capability* config — separate from the datafile |
| **Finding** | one entry in Test Findings & Open Points; category ∈ `{open, provider_deviation, oscar_issue, not_supported, spec_question}`, severity ∈ `{major, minor, not_supported}`, status ∈ `{open→discussing→resolved}` |
| **Known deviation / baseline** | a finding promoted into the run engine's `knownDeviations[]` |
| **golden rule** | "what's not declared in the framework can't be tested" (#218) |
| **`wizData`** | the frontend's in-browser working copy of `{framework, resources, datafile}`, edited by `scenarios.js`, persisted via debounced auto-save |
| **`fw-*` actions** | the generic `data-action="fw-*"` convention for Test-Framework pill/toggle clicks (e.g. `fw-pill` → `fwTogglePill(el, modeKey, subKey, value)`) |
| **Bruno collection / OSCAR server** | `Bruno_Collection/` (requests + `library-bruno/` validators, versioned by `Bruno_Collection/VERSION`) / `Oscar_Server/` (API, Test Config, Test Framework, versioned by its `package.json`) |
| **Reference scenario** | a generic scenario of the scenario catalogue, offered to every company and copied into a company's data file as an ordinary scenario (#612) |
| **Scenario catalogue** | `Bruno_Collection/data_base/scenario_catalogue.json`: the reference scenarios, each naming the simulator scenario that supplies its data, what it tests and its number of checks on the simulator (#612) |
| **run / batch** | one Bruno CLI execution of one scenario is a *run*; a set submitted together is a *batch* |

## 4. Build / test / run

From `Oscar_Server/`:
```bash
npm install
npm start          # node src/server.js
npm run dev        # node --watch src/server.js (auto-reload)
npm run lint       # eslint on src/, public/, tests/, scripts/ and the Bruno library, then the pages' inline scripts
npm test           # jest (tests/unit + tests/integration)
npm run check      # what the required CI job "Lint, audit, test" runs (-- --list, --only lint, --skip audit)
```
Node 24+ required (built-in `node:sqlite`).

**The developer's tools** (#221 review; tooling, no version):
- **`npm run check` reads its steps from `ci-server.yml`** (job `lint-and-test`;
  `scripts/check.js`), so it runs what CI runs, but the installation. No step
  goes through a shell: a line is cut into words by the script and started as
  Node with npm's, Jest's or the step's own script. **A new step of that job
  is one command of `npm`, `npx jest` or `node`**, with nothing only a shell
  reads (a pipe, a variable, `&&`): `dev-tooling.test.js` fails otherwise.
- **A test that starts a command whose steps include the tests can start
  itself without end.** A fault in `--list` made the test run every step,
  Jest among them: the fault campaign left a chain of Jest runs behind. Each
  step is now told the command is running (`OSCAR_CHECK_RUNNING`), and the
  command then lists but refuses to run; the test starts it with that
  variable set, and the tests of `run()` pass `env: {}` so that they pass
  under `npm run check` too. After a fault campaign, look for the processes
  it left (`ps`), whatever its summary says.
- **`.nvmrc` is the Node version**, held by the same test to every
  workflow's `node-version`, the images' `FROM` lines and the four packages'
  `engines`: a Node upgrade changes them in one PR.
- **`.editorconfig` says what the files are**; the test reads the source
  folders for a tab at a line's start, a carriage return or a missing final
  newline. A file a tool writes without a final newline is set apart there.
- **`.githooks/pre-push`** runs the lints (opt-in: `git config core.hooksPath
  .githooks`). Nothing installs it; a hook has no extension, so
  `.gitattributes` names `.githooks/*` to keep its LF.
- **An npm of another version rewrites the whole lockfile** (`npm install
  --package-lock-only` dropped every `libc` field here): for a change of the
  root entry alone (`engines`), edit `packages[""]` by hand and prove it with
  `npm ci --dry-run`.

**Local checkout path (since 2026-08):**
`…\TrackOnPath\Contract\UIC\projets\OSDM\OTST\UIC-OSCAR\oscar-monorepo` — no
space in it, so plain `npm test` / `npx jest` work locally exactly as in CI.
(The previous checkout lived under `…/UIC_New_Revenue_Management project/…`;
the space broke `npx jest`'s default glob resolution — "0 tests found". If a
checkout ever lands in a path with a space again, the workaround is
`npx jest --rootDir="$(cd .. && pwd)" --testMatch="**/tests/**/*.test.js"`.
Since #754 Jest's `rootDir` is the repository root, not `Oscar_Server/`.)

**Claude Code worktrees (`…/oscar-monorepo/.claude/worktrees/<name>/`)** trip
over the `.claude` dot-directory twice. First, `npx jest` finds 0 tests, and so
does a positional path filter: use
`npx jest --rootDir="$(cd .. && pwd)" --testMatch="**/tests/**/*.test.js"`
(from `Oscar_Server/`; `rootDir` is the repository root since #754), and
`--testPathPatterns=<name>` to narrow. Second, `server.test.js` › *SPA fallback
› an unmatched deep GET…* fails with 500. Express's `send` refuses any absolute
path containing a dot-segment, so `res.sendFile(public/index.html)` 404s
internally. That one failure is the path, not the code: it passes in CI and in
the main checkout. Run the full suite from a dot-free path before calling a PR
green. What works:
`git archive <commit> | tar -x -C <short dir>`, then `npm ci && npx jest` in its
`Oscar_Server/`. Don't `git worktree add` into the session scratchpad: its path
is too long for git on Windows (`'$GIT_DIR' too big`), and too long for
`node_modules` too.

From `OSDM_Simulator/` (no install step, it has no dependency):
```bash
npm test           # node --test "tests/*.test.js"
node ../Oscar_Server/node_modules/eslint/bin/eslint.js . --max-warnings 0
```

**Version bookkeeping — bump per functional PR:**
- `Oscar_Server/package.json` (`version`) — server semver, bump on any
  `Oscar_Server/` change.
- `Bruno_Collection/VERSION` — bump **only** when `Bruno_Collection/` files
  change.
- `changes/<issue>-<words>.md` — the change log text, the `compatibility.json`
  entry and the news, placed at a release (#1725; `changes/README.md`).
- Pure CI/workflow-only changes (`.github/workflows/*.yml`) do **not** bump
  any of the three (established precedent, e.g. `695117a`, `a96aeb8`).
- `OSDM_Simulator/` has its own `package.json` version and bumps none of the
  three either: it is not part of a server/collection release (#575).

## 5. Key files

| File | Role |
|---|---|
| `Oscar_Server/src/db/schema.sql` + `db/db.js` + `db/migrations.js` | schema + versioned migration runner + the list of migrations it applies (its own file since #1728) |
| `Oscar_Server/src/api/routes/company.js` | datafile CRUD; `GET /datafile` serves the decrypted, gating-annotated datafile to Bruno |
| `Oscar_Server/src/api/routes/company-findings.js` | Test Findings CRUD + comments + baseline projection trigger |
| `Oscar_Server/src/api/routes/company-test-framework.js` | Test Framework CRUD + legacy migration |
| `Oscar_Server/src/api/routes/me-credentials.js` | per-tester OAuth/bearer credential storage (trims on store) |
| `Oscar_Server/src/worker/auth-profiles.js` | pluggable OAuth adapters + masked request-log helper |
| `Oscar_Server/src/worker/access-token.js` | resolves/caches a usable access token per tester |
| `Oscar_Server/src/worker/runner.js` | Bruno CLI run orchestrator; what a line of a run's output is (level, suite, request, scenario) is `worker/logParser.js` since #1728, the writer of a run's environment file (`buildEnvYml()`, `envVar()`, `yamlQuoted()`, `serverUrls()`) `worker/envFile.js`, and why a run is not started (`refusalBeforeStart()` and the rules it asks in turn) `worker/runRefusals.js` |
| `Oscar_Server/src/utils/frameworkGating.js` | golden-rule rule engine + datafile annotator |
| `Oscar_Server/src/utils/knownDeviationProjection.js` | projects baselined findings into `knownDeviations[]` |
| `Oscar_Server/src/utils/osdm-client.js` | shared vendor-call helper (`osdmGet` + `buildTesterHeaders`), #450 |
| `Oscar_Server/src/utils/datafileOwnership.js` | what a tester sees (`viewForTester`) and may change (`mergeTesterSave`) in the company datafile — pure, v1.11.197 |
| `Oscar_Server/src/api/helpers/provider-access.js` | `canUseCompany()`, the one rule for which company (own or provider) a member may act in, #540 |
| `Oscar_Server/src/api/routes/company-providers.js` | provider list/create/rename and tester access list, #540 |
| `Oscar_Server/public/providers.html` | Providers page (Test Managers): add/rename, endpoint, tester access, #540 |
| `Oscar_Server/src/utils/scenarioCopy.js` | rules of copying scenarios between providers, #540 |
| `Oscar_Server/public/js/trip-apply.js` | the one "Apply test data" implementation (browser + server), #540 |
| `Oscar_Server/public/js/framework-rules.js` | what a Test Framework may declare: the lists of values and the functions that say whether a framework declares one, for the server (seven modules of `src/utils/` require it) and for Test Config (`OscarFrameworkRules`), #1728 |
| `Oscar_Server/public/js/journey-planner.js` | Find journeys: chains Test Data's train sets into 2- or 3-leg journeys, no provider call, #711 |
| `Oscar_Server/src/utils/datafileVersion.js` | the data file version (ETag) a Test Config save is checked against, #540 |
| `Oscar_Server/src/utils/datafileSchema.js` | the upload's data file check: the collection's run-time schema rules, re-stated and pinned to `validators.js` by a test, #549 |
| `Oscar_Server/src/utils/testerCredentials.js` | a tester's OSDM credentials per (user, company), #540 |
| `Oscar_Server/src/utils/runSelections.js` | a tester's personal run list (`run_selections` table), v1.11.197 |
| `Oscar_Server/src/utils/datafileLock.js` | per-company lock every datafile writer takes, v1.11.197 |
| `Oscar_Server/src/utils/reportFile.js` | the one writer and the readers of a run's report file: compressed (one gzip member, level 1, off the thread), then encrypted under `at-rest.js`'s second envelope `OSCARZ`; reads either form with the most the report may hold, #1743 |
| `Oscar_Server/src/api/routes/company-places.js` | Places API cache: `POST /places/refresh` (paginated download) + `GET /places?q=` (ranked search), #450 |
| `Oscar_Server/public/js/scenarios.js` | the first file of Test Config's script (1,200 lines), **the big one** (over 10,000 lines) until #1728 cut it along its banners. It keeps the page's state, the lists and panels of what a Test Framework declares, and the loads; then, in the page's order: `scenarios-sections.js` (the three sections, the upload, the import and the search of the scenario list), `scenarios-detail.js` (the list of scenarios and the detail of one), `scenarios-state.js` (the changes of the working copy, Save & Apply and the downloads), `scenarios-wizard.js` (the creation wizard in its three steps, incl. `attachPlaceAutocomplete()`), `scenarios-events.js` (the three delegates with the tables they read and the page's first load). A test reads the script whole through `pageScript('scenarios')` of `tests/helpers/page-source.js` |
| `Oscar_Server/public/js/scenario-access.js` | the editor's read-only rule (`OscarScenarioAccess`): ownership pinned to `datafileOwnership.js`, plus the view-only allowlist for read-only cards — browser global and CommonJS, v1.11.203 (#515) |
| `tests/unit/scenario-access.test.js` | client/server ownership parity + default-deny lock + `scenarios.js` wiring checks (no DOM harness exists for `public/`) |
| `Oscar_Server/public/js/findings.js` | Test Findings & Open Points page |
| `Bruno_Collection/library-bruno/*.js` | shared validators run inside Bruno: `scenarioParser`, `requestsBuilder`, `offers` (the checks of the chosen offer's parts are `offerParts` since #1728), `bookings`, `refunds`, `exchanges`, `testCapture` (`bruTest()` assertion capture), `displays` (masked logging), `reportGenerator`/`mergeReport`, `loopback`, `osdmEnums` |
| `Bruno_Collection/json_validator/datafile.schema.json` | datafile JSON-schema contract |
| `compatibility.json`, `CHANGELOG.md` | version-pairing ledger + full release history |
| `sonar-project.properties` | SonarCloud scope/exclusions + the custom "OSCAR Gate" thresholds (ratcheted 35%→83% new-coverage / <4% duplication as the coverage push landed — see `tests-and-code-quality.md`) |
| `tests/unit/db-migrations.test.js` | runs the **real** migration path against throwaway DBs — the #208 regression-class guard |
| `tests/unit/runner.test.js` | `worker/runner.js` coverage — `child_process.spawn` fully mocked via a `makeFakeProc()` EventEmitter + `waitForSpawnCalls()` polling helper (never a fixed sleep) |
| `tests/unit/server.test.js` | `src/server.js` coverage — supertest against the real exported `app`; one isolated `NODE_ENV=production` re-require covers the HTTPS-redirect middleware; the `SPA fallback` block guards the Express 5 `/{*splat}` route pattern (#492) |
| `tests/helpers/loaded-server.js` + `tests/unit/loaded-server.test.js` | how a test file loads `src/server.js` (`loadServer()`) and ends what the load started (`afterAll(closeLoadedServers)`: listeners and checkpoint thread), or its process never ends when it is run alone; the test runs a process that must end by itself and reads the test files for the rule, 1.11.642 |
| `tests/integration/company-places.test.js` | Places API: refresh pagination/dedupe (stubbed `fetch`), ranked `?q=` search, role gating |
| `OSDM_Simulator/src/app.js` | the simulator's routing: provider from the path, token endpoint, Bearer check, per-client scope, 501 for what it does not provide (#575) |
| `OSDM_Simulator/src/osdm/offers.js`, `bookings.js` | the simulated answers: a trip built from the request, three offers, PREBOOKED → FULFILLED |
| `Bruno_Collection/data_base/simulator_datafile.json` | the simulator's data file, two sale scenarios per OSDM version (#614), the one copy for OSCAR and for a standalone run (#593); `OSDM_Simulator/tests/datafile.test.js` keeps it valid and answerable |
| `Bruno_Collection/README.md` | running the collection standalone (Bruno desktop and `bru run`), against the simulator's `gamma` (#593) |
| `Documentation/Server_Operations/OSCAR - OSDM Simulator.md` | installing the simulator on its own host and pointing a company at it |
| `Documentation/Server_Operations/OSCAR - GitHub and CI set-up.md` | the record of the GitHub settings (protection of `main`, required checks, environments and secret names, apps, workflows), SonarCloud and the test environments; GitHub keeps no history of its settings, so a change there is written here |
| `Documentation/Developer_Notes/` + `Oscar_Server/scripts/developer-notes-index.js` | the decisions and rules of each area, one note per area (#221 review, M8); the script writes the list of their entries in `Documentation/Developer_Notes/INDEX.md`, which § 2 names on a line that starts with `@`, and `tests/unit/developer-notes.test.js` holds that list to the notes and this file to its size |
| `OSCAR_Deploy/kubernetes/` | OSCAR as one pod on Kubernetes or OpenShift: bundle image, Kustomize base and overlays, CI deployment on kind (#1059); guide in `Documentation/Server_Operations/OSCAR - Kubernetes and OpenShift Deployment Guide.md` |
| `OSCAR_Deploy/kubernetes/measure/` + `Documentation/Server_Operations/OSCAR - Kubernetes run campaigns.md` | the read-only scripts that read a campaign (runs a minute, time per step, failures, one run), run in OSCAR's pod with the script on stdin, and every k3s campaign of November 2026 with what it found (#1340). **Add a campaign's line to that table when a setting is measured**, and compare settings back to back: two identical campaigns differed by a third on the shared VPS. Architecture as built: section 14.12 of the Solution Architecture |
| `Documentation/User_Guides/OSCAR_Checklist_TEMPLATE_Vxx.yy.docx` | questions to a provider before its first run (Part A every provider, chapter P product-based, chapter F fare-based since V01.06 / #938, Part B one sheet per service, Part C journeys with changes; found by `checklistFile()`) and an annex giving where each answer goes in OSCAR (#746). Since v2 (#795) every answer is a Word content control tagged with its answer name (`fw.…`, `api.…`, `data.…`, `info.…`), so a filled-in copy can be read back; it is generated from the sources kept in the private repository (`analysis/checklist-generator`), never edited by hand. Add the question and its annex row when a setting is added or moves. **Versioned since V1.03 (20/10/2026)**: `version.js` there holds the version and its history (title page, page header, a "Template versions" table after the Annex, custom property `OSCAR checklist template`); bump it with every change to a question, option, tag or the Annex, then `build-all.sh` rebuilds this file, the four simulator copies and the providers' copies with their answers |
| `Documentation/User_Guides/guide-pdf/` | the two scripts that make and check the Tester User Guide's PDF, with what they need and the two commands in its `README.md`. The PDF is made by hand, on a machine that has pandoc and the fonts; no CI job and no test runs the scripts (#1804) |
| `Documentation/Test_Coverage/OSCAR - What is tested.md` | what a run tests: the simulator per provider, what each Bruno step checks, the reference scenarios with scope, needs and checks (#640) |
| `Documentation/Test_Coverage/OSCAR - Checks by scenario.md` | generated by `replay.js describe`: every check of every step, and each scenario's distinctive checks (#640) |
| `Documentation/Server_Operations/OSCAR - OSDM Simulator scenarios.md` | every scenario of the simulator's data file: what it tests, what the simulator answers, the expected result and warnings (#603); pinned to the data file by `OSDM_Simulator/tests/datafile.test.js` |

## 6. Next steps

- **Open OTST point (#496, 2026-09-03):** OSDM defines `confirmedPrice` as
  net of confirmed refund amounts, but SBB INT still showed the pre-refund
  amount after REFUNDED. OSCAR only logs before/after at INFO; turning it
  into an assertion (or a per-company Known Deviation) waits for OTST/SBB to
  say whether that run was a partial refund or a deviation.
- **Left open by the v1.11.197 review (known, 2026-09-11):**
  - *Personal run lists are keyed by scenario code.* A Test Manager renaming a
    shared scenario drops it from every tester's personal list, and they must
    tick it again. There is no stable scenario id to key on; adding one is the
    real fix.
  - *Bruno ignores `purchaserListId`* and uses `purchaserList[0]` for every
    scenario (`library-bruno/scenarioParser.js`). The merge protects entry 0,
    but the collection should resolve the purchaser by id like the other lists.
  - (*Scenario codes reaching the Bruno env YAML unescaped*, and the run log
    listing codes, were fixed by tracker PR-03 in v1.11.208 / OTST_V2.0.102;
    see `runs-and-isolation.md`, on a run's child processes and environment file.)
- **#447–#450 (the prior batch) are all done.** #447/#448 merged earlier;
  **#449** (Test-Manager-gated registration) and **#450** (Places API lookup)
  both shipped 2026-07-01/02 — see `access-and-sessions.md` and
  `catalogue-and-test-data.md`. Nothing left open
  from that batch.
- **Coverage initiative (2026-07-02, PRs #461–#466) is substantially
  complete**: ~50% → ~88% line coverage on `Oscar_Server/src`, SonarQube
  Quality Gate is required + green (`ci-and-dependencies.md`). `public/**` stays excluded from the
  coverage metric. **`library-bruno/**` is measured since #754** and is raised
  PR after PR (maintainer decision 2026-10-15). Three things made it work, all
  in `Oscar_Server/package.json`:
  - Jest's `rootDir` is the repository root, with `roots` = `Oscar_Server` +
    `Bruno_Collection/library-bruno`.
  - The provider is `v8`. The babel provider does not instrument a file
    outside `Oscar_Server/`, and v8 keeps only files under `rootDir`; with
    either missing, the report silently has no `library-bruno` line.
  - lcov paths are written from the repository root (`projectRoot: '..'`),
    as Sonar's base directory expects.

  At #754: 44 of its 48 modules reached, ~81% of their lines (v8 counts);
  `Oscar_Server/src` ~95% under v8 (it read ~93% under babel: the two count
  differently). The weakest: `displays` 19%, `afterSalesRules` 42%,
  `placeProbes` 45%, `validators` 46%, `offers` 55%, `auth` 58%.
  `exchanges` went from 55% to 99% in #756 (`bruno-exchanges.test.js`),
  which also taught `tests/helpers/bruno-chai.js` `lengthOf.at.least(n)` and
  `eql(v, message)`: a chain the stub lacks throws inside the check and is
  recorded as a failure, so a validator's check can look failed in every
  unit test for that reason alone. Those figures are of October 2026: the
  coverage report of a run says today's. No test loads `schema`, and
  `mergeReport` is only run as a process of its own, which the coverage does
  not see: Sonar counts both as uncovered. A PR touching `library-bruno` is
  now held to the 83% new-code bar.
- **Issue backlog was swept and cross-checked against the code 2026-07-02**
  (the list below is freshly verified, not inherited guesswork — re-check
  with `gh issue list --state open` if much time has passed):
  - **Closed as already-implemented**, each updated with the exact PR/commit
    that did it: **#325** (PR #326, `dea4fcf`) and **#335** (duplicate of
    #336, itself closed via PR #337, `21d502b`) — both were implemented but
    never auto-linked, so they sat open; **#349** (logging-doctrine tracking
    issue — its own "remaining cleanup" checklist is now 100% resolved,
    verified item-by-item against current `Bruno_Collection/`, no single PR).
  - **Confirmed still genuinely open, real remaining work:**
    - (**#306**, the OAuth token in plaintext in the ephemeral Bruno env-yml,
      was listed here as unfixed. It was fixed the next day by PR #468 and
      closed on 2026-07-03; checked 2026-10-06.)
    - **#198/#199** — SNCF-specific scenarios (PRM/IRT, claims). #239,
      #222, #211 and #200 were closed in October 2026, each with what is
      built and an issue of its own for what is left.
    - **The fare programme (#242)** is built: offers #903–#905, booking and
      fulfilment #906, refund #907, fare reservations #255. Open with OTST:
      D5 (#244 case 2), D6 (the refund fee request form, provisional in
      #907), D7 (a real provider with fare mode). The old OTST issues
      #205–#207 and #243–#248 are closed on the maintainer's word only (D8).
  - **Explicitly reserved for the user's own review — do NOT close these:**
    **#226** (exchange → new offer request), **#221**
    (post-refactor code/comment review before merging to master). The user
    is handling these personally; leave them alone unless asked.
- **Flagged, not built:** extend gating (or a parallel mechanism) so the
  unrestricted `buildFulfillmentSection` scenario editor also warns when a
  selected type/media isn't declared in the Test Framework — needs a
  different shape than `frameworkGating.js`'s current boolean-flag engine
  (fulfillment options are a list of `{type, media}` objects).
- **CHAPS**: 8 conformance findings imported, awaiting the vendor's reply.
- **Paxone**: 10 existing findings had `scenarioCode` back-filled (one-off
  console script) — confirmed complete.
- Background/non-code workstreams tracked in the user's cross-session memory,
  not here: OBB dossier for Marcel Koseler, NeTEx↔OSDM / EUDIT-OPI /
  InterMoD-GT6 convergence analyses.
