# The OSDM simulator

`OSDM_Simulator/`: what it is and is not, its providers and their OSDM versions, its data file and scenarios, variants and faults, the replay that checks a change of the library, accounts and the administration API, statistics and Grafana, load limits, releases and deployment.

- **`OSDM_Simulator/` is a stub OSDM provider for testing OSCAR, not a third
  half of the product** (#575, 2026-10-08, written for the external security
  test). It issues its own tokens and answers a basic sale; everything else is
  501. No dependency, own `package.json`, not in `compatibility.json`, not
  deployed with the server: it runs on a host of its own behind nginx, because
  `urlPolicy.js` (S5) only lets a run go to https on a public address and that
  rule must not be loosened for it. Three providers, `alpha` / `beta` /
  `gamma`, named by the first path segment, so OSCAR needs no change (one
  endpoint per company, one per provider under #540). What to keep in mind:
  - **The provider check and the client check are two guards, and only a
    client id that exists on two providers tells them apart.** The first tests
    passed with `claims.provider === provider.key` removed, because no id was
    shared. `tests/helpers.js` has `same-id` on alpha and beta for that.
  - **The collection sends a search's `departureTime` without an offset**
    (`2026-10-18T08:00:00`). It is read in the provider's `utcOffset`, and the
    answer always carries an offset.
  - **Which passengers step 03 updates is `passengerUpdateScope`** (#642,
    1.11.238): `ALL`, or `MAIN` (the first only; some providers refuse the others with
    400 `BOOKING_PASSENGER_PROPERTY_NOT_MODIFIABLE`). The parser builds
    `passengerAdditionalData` from it and `patchPassengers`: an updated
    passenger is expected with the `update*` values, any other with the
    booked ones (before 1.11.238 a scenario with `patchPassengers: false`
    failed five checks). In 03/04 a detail sent but not returned is a
    WARNING, a different one a FAIL. The simulator's `Main-Passenger-Only` /
    `Main-Names-Only` variants are what proves both.
  - **To run the real collection against it locally:** a throw-away OSCAR
    server with `ALLOW_PRIVATE_TARGETS=1` and `BRU_CMD=bru.cmd` set before
    `require('src/server.js')`. The local `Oscar_Server/.env` has
    `BRU_CMD=echo`, and dotenv does not replace a variable already set: without
    that line a run "completes" with no request made. Seed the company and a
    Test Manager, then `PATCH /v1/company`, `PATCH /v1/me/credentials`,
    `PUT /v1/company/datafile/json`, `POST /v1/runs`.
  - **One OSDM version per provider** (#614): `alpha` 3.6.0, `beta` 3.7.0,
    `gamma` 3.8.0, `delta` 3.9.0 (#858, 1.11.355 / simulator 0.38.0: PLN,
    30-minute tokens, beta's six sale scenarios as `_39`, reference
    `simulator-delta`; the checklist's A1.2 offers 3.9, from the generator in
    the private repository: a new version there regenerates the public
    checklist and the four simulator ones, then
    `generate-reference-configurations.js`). **OSCAR knows OSDM 3.9.0** (#858, 1.11.354): the repository's
    3.9 file is gh-pages' `…v3.9.0.bundled.yml` renamed, and the three
    generators (request, response, references) produce 3.9 from it. 3.9
    changed no schema OSCAR sends or reads (the generated 3.9 sets equal
    3.8's, a test pins it); its one change is `format: date-time` on the
    search date-times, which OSCAR still sends without an offset until the
    OSDM working group answers. **OSCAR knows OSDM 3.10.0 in development** (#920 PR 1,
    1.11.378): `OSDM-online-api-v3.10.0.yml` is the branch
    `patches-osdm-v3.10` bundled with `redocly bundle` at a **pinned
    commit**, written in its header and in `osdm-dev.json` (same folder);
    move the pin only in a PR that regenerates the three files. 3.10 adds
    `POST /trips-collections` (in the request operations too) and changes
    `AccountingRef`, `BookedOffer`, `CoachDeckLayout`, `PaymentMethod`,
    `Problem`. `versionFor()` quotes it only when it is the nearest; none
    declared still takes the latest *released* version, and an extract of it
    names the branch and commit (`development`). **Never compare OSDM
    versions as decimals**: `parseFloat('3.10')` is 3.1, which read 3.10 as
    older than 3.4 (`personContact.js`, `scenarioParser.js`, fixed); use
    `atLeast()` (`osdmVersion.js`), and a test refuses `parseFloat(…version`
    in the library. Checklist template V1.04 offers 3.10 in A1.2. **`epsilon` answers in 3.10** (#920 step 2, simulator 0.47.0): SEK +
    EUR, `osdmDevelopment` { branch, commit } in its profile, equal to
    `osdm-dev.json` (a test), shown by `/healthz` under `development`; its
    answers are gamma's (3.10 only adds optional members so far) plus `POST
    /trips-collections` (`501` below 3.10). **Its scenarios (#920 step 3,
    1.11.380):** every `_38` scenario has a `_310` copy (`version-copies-lib.js`,
    SEK / EUR; `baseOf()` strips two or three digits), checklist
    `…_Simulator_epsilon.docx` (private generator `epsilon.js`), reference
    `simulator-epsilon`. The reference check of the checklist's version takes
    `3.10` as 3.10.x only, never 3.1 (`buildReference()`). A scenario suffix is
    `suffixOfVersion()` (`310`), never `slice(0, 3)`. **3.10 and 3.11 are released, `zeta`
    follows 3.12 in development** (#925, 1.11.381 / OTST_V2.0.214, simulator 0.49.0): OSDM
    tagged and published 3.10 and 3.11 on 21/10/2026, and `master` prepares
    3.12. `osdm-dev.json` now pins `master` (3.12.0); the 3.10 file is the
    released one (identical, parsed, to the gh-pages bundle); 3.11 is the
    gh-pages bundle renamed. The generators produce 3.4–3.12 (3.11 = 3.10 plus
    optional members and the deprecated booking `requestedFulfillmentType` /
    `preferredFulfillmentMedia`, which OSCAR does not send; 3.12 = 3.11 so
    far). `zeta` (NOK + EUR, 5-minute tokens) carries `osdmDevelopment`, which
    epsilon dropped; `_312` copies, checklist (template V1.05: A1.2 offers 3.11
    and 3.12) and reference `simulator-zeta`. **`eta` answers in the released
    3.11** (#1556, simulator 0.82.0: DKK + EUR, 20-minute tokens, `_311`
    copies, trips `311xx`; reference `simulator-eta` and its checklist in part 2,
    server 1.11.615; then the checks of what 3.11 adds). Unknown-provider tests use `agnostos` (the
    Greek "unknown god"), never a Greek letter: the next provider takes it.
    A weekly scheduled task (Monday 8:35 Paris) reports OSDM's new commits,
    tags and issues (milestones 3.10–4.0) in French; it never acts on its own. **Since #824 (0.34.0) the three have the same
    functions**: alpha and beta hold every optional key of gamma's profile
    with the same values, and a second currency each (alpha EUR + CHF, beta
    CHF + EUR); `tests/config.test.js` pins it, so a new function goes in all
    three files. Tests of a provider without a function use `plain`
    (`tests/fixtures/providers/`, loaded by `tests/helpers.js` only, never
    shipped). Only a COMBINED return is not run on alpha: OSDM 3.6 has no
    `outboundTripIds`. **Since #833 (0.35.0) each answers in its own
    version's shapes** (`src/osdm/versionShapes.js`, applied at send time:
    the routes still build 3.8; below 3.8 documents are held by each
    fulfilment, below 3.7 `inboundTripCoverage` & co. go). **Every answer a
    simulator test receives is checked against the OSDM response schema of
    the provider's version** (`tests/osdm-conformance.js`, from `call()`):
    a new member or answer that OSDM does not have fails a test. The schemas
    are generated (`Oscar_Server/scripts/generate-osdm-response-schemas.js`
    → `tests/fixtures/osdm-response-schemas.json`, 3.8 pinned); remove a member
    by name in `versionShapes.js` only when the earlier version has it in no
    schema. `Problem.pointers` are ProblemPointer objects; the collection
    reads both forms (`pointerText()`). Restarting a local simulator: check
    the new process did start (EADDRINUSE) before recording a replay.
    **Faults on demand (#833 PR B, 0.36.0)**: `src/osdm/faults.js`, asked by
    the header `X-Simulator-Faults` or a token scope `sim-faults:…` (claim
    `f`); unknown codes are refused. A fault changes a copy of one answer
    (after `shapeAnswer`), never the stored state; error faults change the
    Problem in `handle()`'s catch. Each entry's `expect` (step, check text,
    level) is what OSCAR must report; the detection report (PR D) reads it,
    so a fault without a reliable expectation does not belong there.
    **PR C (1.11.332 / OTST_V2.0.185): one `SIM_FAULT_<CODE>_38` scenario per
    fault** (gamma, out of the run list), field `simulatorFaults` → env var →
    header on every request (`applySimulatorFaults()`, `requestHeaders.js`,
    in the collection's before-request and 01's loop-back branch); any safe
    word goes out, so a typo is the simulator's 400, never a silent drop.
    `datafile.test.js` pins one scenario per catalogue code. The first run
    showed two OSCAR gaps: a refusal without `Problem.code` passed silently
    (now a WARNING in `validateProblemResponse()`), and an HTML answer to a
    booking read crashed the step's script ("Post-Response Script Error"):
    every GET Booking step now starts with `jsonObjectOrStop()`
    (`loopback.js`), one failed check and the scenario stops.
    **#881 (1.11.359)**: a booking lacking a passenger leaves no id at its
    index; 03 and 04 now go through `choosePassenger()`
    (`passengerSteps.js`), one WARNING per passenger left out, the step
    skipped when none is left. They used to send `…/passengers/undefined`.
    **PR D (1.11.333): the detection report.** `utils/faultDetection.js`
    (pure): `detect()` matches each (run, fault) of a batch with the
    catalogue's `expect` (FAIL = a failed check of that step whose text holds
    the check; WARNING = a `[WARNING]` line of the run's log, decrypted from
    `run_events`, or a failure), `scoreAnalysis()` reads an AI analysis on the
    faults OSCAR *failed* only (warnings are never sent to it): explained =
    a provider group naming an expected step and the scenario (or none),
    misattributed = another owner, missed = no group. Owner, step and
    scenario only, never the cause's wording. `simulator-faults.json` is
    **generated** (`scripts/generate-simulator-faults.js`) from the
    simulator's `faults.js`, which is not deployed; a test fails until the
    two agree. Route `GET /ai-analysis/fault-detection?batch=&analysis=`
    (Test Manager, no model called); page buttons in the AI analysis card.
    `tests/helpers/fault-replay.json` is the replay's failures and warnings of
    the 12 SIM_FAULT scenarios: re-extract it when a fault's checks move.
    **Reference configurations (#838, PR 1 = 1.11.334 / OTST_V2.0.186):**
    `Bruno_Collection/data_base/reference/simulator-<provider>.json`, what a
    company testing that provider must hold: framework (the editor's
    `emptyFramework()`, restated as `defaultFramework()` and pinned by a test,
    with every `fw.*` answer of the provider's checklist over it; IRREGULAR
    codes always get the mandatory four; a list asked with nothing ticked is
    `[]`), Test Data (`testResourcesFromDatafile()`: a train per distinct leg,
    a journey per trip of several legs) and run list (the provider's OSDM
    version, no `SIM_WRONG_`/`SIM_FAULT_`). The scenarios are named, not
    copied: `configurationOf()` joins reference and data file in the #810
    format. **Generated** (`scripts/generate-reference-configurations.js`)
    from the checklist, the profile and the data file: a test fails until it
    is rerun after any of them changes, and a checklist question the module
    does not place stops the generator. The OSDM version is the profile's
    (`3.6.0`), checked against the checklist's (`3.6`).
    **PR 2 (1.11.335): following a reference.** `companies.reference_name`
    / `reference_version` / `reference_applied_at` (migration 37); routes
    `GET`/`PUT /v1/company/reference` and `POST /reference/apply` in
    `company.js`. The update is the #810 import with every part `replace`
    (`applyConfiguration()`, under the datafile lock), never the endpoint
    or credentials. `utils/referenceStore.js` reads a name of the fixed
    list only, from `COLLECTION_PATH/data_base` (pulled on every push to
    main: no call to GitHub), the repository copy as fallback; its
    version is sha256 of the reference + data file text, so either moving
    reads as "not up to date": in Test Config's box
    (`public/js/reference-config.js`) and on the run page
    (`referenceNoticeText()` in `run.html`), both pinned by
    `reference-config-page.test.js`. The data file
    holds each sale scenario once per version (`_36`, `_37`, `_38`), and
    `tests/datafile.test.js` keeps one pair per provider version. Below 3.8
    the collection asks `/coach-layouts` instead of `/coach-deck-layouts`;
    nothing else it sends in a sale changes.
    **A version per provider (#912, 1.11.374 / OTST_V2.0.207):** a
    reference's Test Data and version come from its provider's part of the
    data file only (`providerPartOf()`: the scenarios of its OSDM version,
    `SIM_WRONG_`/`SIM_FAULT_` included, the list entries they name,
    `purchaserList[0]`, the other root keys but `scenariosToRun`). Before,
    `versionOf()` hashed the whole file, so fare scenarios added for gamma
    flagged every delta company "not up to date". The update still stores the
    whole data file. A new resource list or a field naming an entry must be
    added to `RESOURCE_LISTS` there, or a change to it goes unseen.
    **Every version runs every scenario it can express (#914, 1.11.375 /
    OTST_V2.0.208, simulator 0.44.0):** each `_38` scenario has `_36`,
    `_37` and `_39` copies, appended by `OSDM_Simulator/scripts/
    version-copies.js` (rules in `version-copies-lib.js`: a copy differs in
    code, `osdmVersion`, description and currencies: gamma's CZK / EUR become
    the provider's own / second one; `reasonNotPossible()` leaves out, by
    rule, a COMBINED return and `productSelections` on 3.6 and a named
    compartment below 3.8). Every copy was replayed on its provider: the
    WRONG / FAULT ones fail as their `_38` twins. `datafile.test.js` fails until a new `_38`
    scenario has its copies; its other tests read the file without the
    generated copies (`isGeneratedCopy`), and the scenarios document gives
    them no row. **A copy asks its own provider's carrier** (#1022,
    OTST_V2.0.233): a trip naming gamma's carrier has one copy per provider
    (`tripCopyOf()`, id = version suffix + the trip's two digits: trip 4 is
    3604 … 31204, so gamma's trips stay under 100), and a scenario copy, its
    exchange's trip included, goes on it. The script now *syncs*
    (`syncedText()`): adds, rewrites or removes a copy's block of text, so a
    change to a gamma trip reaches its copies. `isGeneratedTrip` keeps the
    other tests on gamma's trips. `trainKey()` of `testResourcesFromDatafile()`
    ignores the operator, so the whole file's Test Data has one train for a
    trip and its copies: build Test Data per provider (`providerPartOf()`), as
    the references do. An update from a reference now stores the provider's part
    only (`configurationOf()`), so a delta company holds delta's scenarios.
    Found on the way: below 3.8 the simulator lost the refund receipt (the
    booking's list went, no fulfilment names it); it is a `Document` of
    `Booking.documents` now. A standalone run renews its token when it names
    `standalone_token_url` (`renewStandaloneToken()`, `auth.js`; the replay
    does), since beta's two-minute tokens died in long waits.
  - **Its data file is `Bruno_Collection/data_base/simulator_datafile.json`,
    the one copy** for OSCAR and for a standalone run (#593), with
    `environments/OTST_Simulator_Env.yml` and `00-Access Token/Simulator Access
    Token.yml`; steps in `Bruno_Collection/README.md`. Two traps found running
    it with `bru` 4.2.1: a `bru run` of the whole collection leaves out
    `00-Access Token` (that folder carries its own `opencollection.yml`), so
    name the folders; and `scenarioTarget` in a collection run repeats the
    same scenario without end; one scenario is `scenario_override`, as OSCAR
    does. Standalone and through OSCAR give the same checks (171 and 230
    through OSCAR since #613), plus the two of the token request standalone. **`bru run` writes the
    run's variables back into the environment file** (secret variables
    excepted): check its size before committing it; #593's first push carried
    918 lines of run state.
  - **Accounts in a data folder, and an administration API** (#930, PR 1 =
    simulator 0.51.0). With `SIM_DATA_DIR` (`deploy/data` in the compose
    file) the accounts are `accounts.json` (SHA-256 of each secret, made from
    `clients.json` on the first start only) and `src/accounts.js` changes the
    `clients` Map *in place*, so `app.js` reads it as before. A token carries
    `s`, 16 hex of its secret's digest (`secretTag()`): a reset or a
    delete-and-re-add refuses the old tokens without a clock. `/admin/api/`
    (`src/admin.js`) has **one caller, the OSCAR server** (maintainer
    decision: OSCAR's administrators manage the simulator, no login of its
    own): `Authorization: Bearer <key>`, the simulator holding only
    `SIM_ADMIN_KEY_SHA256` (`deploy/.env`), `X-Admin-Actor` = the OSCAR
    administrator, kept in `audit.log` (never a secret). A first version with
    its own sign-in, sessions, CSRF and `make-admin.js` was dropped before
    merge. Without the key there is no `/admin` (404). The automatic update
    only restarts the container, so an installed simulator gets the data
    folder and the key at its next `up -d`, which needs `deploy/data` made
    first (owner 1000): Docker would make it as root and the start would
    stop. PR 3–4 are the statistics.
    **PR 2 (1.11.383): OSCAR's page**, *Admin → OSDM Simulator*
    (`admin-simulator.html`, routes `/v1/admin/simulator/…`, administrators
    only). `services/simulatorAdmin.js` is the one place OSCAR calls the
    simulator: address in `server_config` (`SIMULATOR_ADMIN_URL`), key
    encrypted (`SIMULATOR_ADMIN_KEY_ENC`) and sent only to the address it was
    saved with (`SIMULATOR_ADMIN_KEY_URL`, `keyRefusal()`), tried before it is
    saved (accounts list, else 422): what is tried is written as `…_PENDING_…`
    and read back from the database, never passed from the request to
    `fetch` (CodeQL's SSRF rule stopped the first version), then removed; urlPolicy, `redirect: 'manual'`, 15 s,
    256 KB, key masked. The route file is mounted before `/v1/admin`. Its
    integration test runs the real simulator code from `OSDM_Simulator/src`
    on a loopback port, so a change to the simulator's API fails there.
    **PR 3 (1.11.384 / simulator 0.52.0): statistics.** `src/stats.js`
    counts each request per UTC day, provider and account from method, path
    and status only (`countersOf()`), in `<data>/stats.json` (flushed each
    minute and on close, `SIM_STATS_RETENTION_DAYS`); a wrong secret or token
    names no known account and counts as the provider's `unidentified`.
    `GET /admin/api/stats?from&to`, OSCAR `GET /v1/admin/simulator/stats?days=`
    (1/7/30/90/365, `statsView()` counter by counter) and the page's
    Statistics tab. **A secret is never shown again** (only its SHA-256 is
    kept, on purpose): to hand one over, give a new one.
    **PR 4 (1.11.385): the test sets, from OSCAR's own runs.** `GET
    /v1/admin/simulator/runs?days=` reads `runs` (+ failed `run_assertions`)
    whose `api_base_used` is under the saved simulator address
    (`utils/simulatorRuns.js` `providerOfBase()`: same origin, the next
    segment is the provider); sets = distinct `batch_id`. Nothing is added to
    a run's requests, so no provider gets a header it does not know. Counts
    only, per provider and user e-mail (the admin dashboard already lists
    submitters by e-mail).
    **The simulator's version (#1010, 1.11.423):** `GET
    /v1/admin/simulator/version` reads the public `/healthz` at the saved
    address through `S.health()`, which sends no key (`send()` adds
    `Authorization` and `X-Admin-Actor` only with a secret). `versionView()`
    keeps `N.N.N` only and says which of `NEEDS` (trusted address 0.56.0,
    Grafana 0.57.0, subscription keys 0.86.0) it has; the page's `VERSION_NEEDS` is pinned to it. A
    new OSCAR feature that needs a newer simulator adds its line to both.
  - **An account may hold a subscription key** (#1624, 0.84.0): `subscription_key`
    beside its secret in the clients file (the secret's rules), kept as
    `subscriptionKeySha256` in `accounts.json`; `subscriptionKeyMatches()`
    (`config.js`) after the token check asks it in `Ocp-Apim-Subscription-Key`
    (401 `SUBSCRIPTION_KEY_MISSING` / `_INVALID`, API Management's words); an
    account without one is answered as before. `createApp()` takes
    `subscriptionKeys` (provider → client → digest), which `accounts.js` keeps in
    step like `clients`. The replay passes the account's key to Bruno. **Given
    from OSCAR since 0.86.0** (#1631): `setSubscriptionKey()` /
    `removeSubscriptionKey()` (`accounts.js`), route
    `POST|DELETE /admin/api/accounts/<p>/<id>/subscription-key` (`{ alone }`),
    the key drawn like a secret and answered once; `list()` says
    `subscriptionKey` `none` / `withToken` / `alone` (`keyStateOf()`). OSCAR's
    `admin-simulator.js` relays both (`keyView()`, audit
    `simulator_subscription_key_set:<p>/<id>:alone|with_token`), and its
    tests are a file of their own (`admin-simulator-keys.test.js`): the route
    allows 60 calls a minute.
    **`key_only: true`** (#1624 part B, 0.85.0, needs the key): the account
    is answered on its key alone, no token (`keyOnlyAccount()` before the
    token check, every key-only account of the provider compared);
    `createApp()` takes `keyOnly` (provider → Set), kept in step by
    `accounts.js` as `keyOnly` in `accounts.json`.
  - **The journal is tied line to line, and the accounts are compared with
    it** (#1683, simulator 0.90.0, server 1.11.667). `src/journal.js`
    (`createJournal({ file, headFile, write, now, log })`): a line is its
    JSON body with `seq`, then `,"tie":"…"}` (SHA-256 of the tie before and
    of the body, start `TIE_START`); the end is kept in memory, in
    `<data>/audit.head` and printed by `server.js` (`journalLine()`).
    `scan()` names breaks by `KINDS`; a start that finds the journal ends
    before, or differs from, the head, or tied lines with no readable head
    (`end_unknown`), writes a `journal_break_found` line,
    which is a break of every later check: **a break stays until journal
    and head are both moved aside** (the guide's commands, two tests).
    **Every writer of the journal goes through `audit()` of `accounts.js`**
    (`journal.append`), and **a line about one account carries `state:
    stateNow(key, id)`** (`stateOf()`: a digest of the stored digests, the
    key's mode and `createdAt`): a new action on an account goes in
    `ONE_STATE`, a line for all accounts in `ALL_STATES`, or the next
    check reads the account as changed by hand. A folder of before gets
    one `accounts_recorded` line at its first start. `accounts.check()`
    reads the accounts **file** (not the memory) against
    `statesInJournal()`: `no_line`, `changed`, `missing`. It runs at
    creation, daily (`server.js`), and at each `GET /admin/api/audit`,
    whose answer carries it; `auditTail()` strips `tie`, `state`,
    `states`. `metrics.watchJournal(() => accounts.lastCheck())` puts the
    numbers in the snapshot (`journal`), OSCAR's relay writes
    `osdm_sim_journal_*` / `osdm_sim_accounts_*` (`addJournal()`, fixed
    states and kinds only), `checkView()` (`admin-simulator.js`) keeps
    fixed words, whole numbers and names, and the page draws
    `checkLines()`. `JOURNAL_BREAKS` on the page is pinned to the
    simulator's `KINDS`, `DIFFERENCE_WHAT` to the relay's
    `ACCOUNT_KINDS`; the three alerts to their promtool cases by
    `simulator-journal-alerts.test.js`. An OSCAR test that builds a
    simulator calls `metrics.watchJournal()` as `server.js` does.
    **#1723 (simulator 0.92.0): the journal is the administrators' actions,
    read a piece at a time.** `walkFile()` reads the file in pieces of
    `PIECE_BYTES` through a `StringDecoder` and hands each line to
    `createWalk()`, which keeps where the tied part ends, the counts and the
    first `MAX_BREAKS_LISTED` breaks, nothing else: **`check()` no longer
    answers `entries`; who compares with them passes `onEntry`**, as
    `accounts.check()` does with `journalStates().take`. A line over
    `MAX_LINE_CHARS` is dropped as it comes and counts as one that does not
    read. There is no size past which a journal is not read; the walk is
    synchronous, about 9 ms a megabyte (110 MB in 1 s, measured), at a start,
    daily and at each `GET /admin/api/audit`. `scan(text)` is the same walk
    over a text in hand, with every break and the entries, for the tests.
    **At a start, one line past the end written down is the process stopped
    between its two writes; more is a break** (`end_added`, written as
    `journal_break_found`). **A refused key writes no line of its own**: the
    first of a window does (`createFailureCounter().written()`, with
    `until`), each one is a line of the process's log (`refusedKeyLine()`,
    printable) and a count of the snapshot (`adminKeys`), which OSCAR's
    relay does not write out. The action `admin_key_refusals_not_written` is
    no longer written; journals of before hold it.
  - **`node --test` takes a glob, not a directory**, on Node 22 and later
    (`node --test "tests/*.test.js"`), and its lcov reporter does not create the
    destination directory. Sonar's coverage run starts from the repository root
    so that the report's paths are `OSDM_Simulator/src/...`.
  - **A body over the limit is read to its end before the 413**, without being
    kept, up to a second limit. Answering while the caller is still sending
    closes the connection under its feet and it never sees the status.
  - **An answer whose head is sent is cut with `cut(res)`** (`src/http.js`,
    #1714, 0.91.0), never a bare `res.destroy()`. An answer destroyed before
    its turn on its connection (another answer goes first: `res.socket` is
    null) has no connection to close, and since Node 24.16 Node no longer
    closes it when the turn comes: the caller waits on a connection nothing
    answers on. `cut()` closes it at that moment ('socket'). The server's
    twin is `cut(res)` in `helpers/batchReports.js` (#1703).
    `tests/answer-cut.test.js` writes two requests on one connection (`net`),
    with `startSimulator({ serve })` to do something around a request.
    **Node 24.14 still closes that connection by itself**: on such a Node
    only the stand-in tests tell the change apart; the test on a real
    connection does on Node 24.16 and later (the CI's, the image's).
  - **`gamma` exchanges, and has a short-deadline stop place** (#611, 0.16.0).
    Exchange state is a hidden `Symbol` on the booking (never serialised);
    with an exchange pre-booked, `POST …/fulfillments` confirms the exchange,
    not the booking. A trip from `urn:uic:stn:0000099` makes everything that
    comes from it expire after 60 s: only the `SIM_NHF_EXPIRED_*` scenarios use
    that trip, and the data-file test keeps it so. A pre-booked booking past its
    limit is read with its parts `RELEASED` (the collection checks that).
    Scenario data is appended to `simulator_datafile.json` as text, never by
    re-dumping the file (its formatting is hand-kept).
  - **Variants are chosen by a passenger's last name at booking**
    (`Simvariant-<name>`, #611, 0.17.0), because offers are anonymous; a
    variant holds for the booking's life (hidden `Symbol`). The
    `SIM_WRONG_*` scenarios fail on purpose and stay out of the run list;
    `SIM_WRONG_BOOKING_PRICE_38` fails "provisionalPrice is the sum of the
    pre-booked parts" at 02 and 05 since #991 (1.11.414): `prebookedSum()`
    (`bookings.js`) adds every PREBOOKED admission, reservation, ancillary,
    fee and fare, and compares nothing when a part is unpriced or in another
    currency. Until then it was a WARNING that never showed, and the
    scenario passed: a WRONG scenario with no failed check is a gap to close.
  - **The replay is the before/after check for `library-bruno/`** (#611,
    0.19.0): `node scripts/replay.js record before|after`, `compare`,
    `coverage`, in `OSDM_Simulator/`. Two recordings of one commit compare
    equal; anything that differs between runs on its own must be added to
    `VOLATILE` in `replay-lib.js`, never compared loosely. A full recording
    takes about 13 minutes, most of it in the expiry probes. Coverage from a
    full recording was 70.7 % of the loaded `library-bruno/` lines (#528 can
    restyle the covered lines and compare old/new functions for the rest).
    `describe` (#640, 0.21.0) writes `Documentation/Test_Coverage/OSCAR -
    Checks by scenario.md` from `replay/after.json`: every check of every
    step, values a run met shown as `N`/`…` (`checkText()`), and per scenario
    its steps and the checks at most four scenarios make. It is generated:
    record and regenerate after a collection release, never edit it. The
    reference-scenario tables of `OSCAR - What is tested.md` are pinned to
    `scenario_catalogue.json` by `tests/what-is-tested.test.js`. The failure
    counts of the `SIM_WRONG_*` rows in `OSCAR - OSDM Simulator scenarios.md`
    are not pinned: they had drifted to twice the real number (#678). Check
    them against the regenerated page when a collection change moves a check.
  - **A load test of OSCAR needs the simulator's limits raised** (#676): every
    run comes from the OSCAR server's address, about 4 requests a second
    each, against 50/s in nginx and 3,000/min in the simulator. The page's
    section 7 raises them through `deploy/docker-compose.override.yml`
    (git-ignored, so the update's `pull --ff-only` still works; applied by
    `up -d`, never by `restart`) and puts them back. OSCAR caps first: 10 per
    company (Test Framework), 20 per server (`MAX_CONCURRENT_RUNS`).
    **Since #1004 (1.11.420 / simulator 0.56.0) the server's ceiling is 50
    and the OSCAR server is trusted once**: `SIM_TRUSTED_ADDRESSES` (IP
    addresses only, `::ffff:` read as IPv4, `plainAddress()`) get
    `SIM_TRUSTED_REQUESTS_PER_MINUTE` (30,000) in `createRateLimiter()`, and
    the nginx example's `geo $osdm_trusted` sends them to a zone of their own
    (300/s): an empty `limit_req_zone` key is not counted, so each address is
    in one zone only. Checked with a real nginx on a local stub, never with
    `nginx -t` alone. **The simulator in Grafana (#1005, 1.11.421 /
    simulator 0.57.0)**: `src/metrics.js` counts requests (provider, method,
    status, duration; the administration API left out) and 429s, and reads
    the process and the host's `/proc` at each `GET /admin/api/metrics`.
    OSCAR relays it at `/metrics?source=simulator` (`services/simulatorMetrics.js`,
    10 s cache; `utils/simulatorMetricsText.js` writes `osdm_sim_*`, labels a
    plain word or `other`), so Prometheus (job `osdm-simulator`) holds no key
    and the simulator opens nothing. Dashboard `osdm-simulator.json`, rules
    `osdm-simulator-alerts.yml`; `simulator-monitoring-config.test.js` pins
    their metric names to the relay's: rename on both sides or neither.
    Checked with promtool and a local Prometheus: a stub serving text needs
    `fallback_scrape_protocol`, OSCAR's route sends the content type.
    **The simulator's VPS is an LXC container** (#1283, simulator 0.69.0):
    LXC rewrites `/proc/meminfo`, `stat` and `loadavg` for the VPS, not for a
    Docker container in it, whose `/proc` is the provider's whole machine
    (189 GiB, 43 GiB of swap in use: a false `SimulatorSwapInUse`). The
    compose file mounts the VPS's three files read-only at
    `/run/osdm-simulator/host` and `SIM_HOST_PROC` names it; `hostOf()`
    never falls back to `/proc`, and counts the CPUs from that `stat`. A
    figure read in a container is checked against `head /proc/meminfo` on
    the host before it is trusted.
    **The OSCAR server's machine (#1013, 1.11.424)**: a run is a Bruno child
    process, invisible to `oscar_node_process_*`. `utils/hostMetrics.js`
    (parsers pure, `snapshot()` takes the reader) appends to `/metrics` the
    machine (`oscar_host_*` from `/proc`), the container's memory (cgroup)
    and `oscar_run_processes` (the server's direct children, counted, their
    VmRSS added; never a name or argument). It is plain text after the
    registry's, not prom-client gauges: an unreadable file gives no line,
    where a reset gauge would read 0 and fire an alert. Row *OSCAR host* and
    four `oscar.host` alerts; `host-metrics.test.js` pins their names to the
    text. With `RUN_ISOLATION=isolated` the runs' processes are the runner
    container's, written as `oscar_runner_*` (#1129, `runs-and-isolation.md`).
    **The load has a `period` label the CPU count has not: divide with
    `ignoring(period)`** (found on a local Prometheus, pinned by the test).
    **A server metric with labels is summed before it meets another series**
    (#1286): `oscar_runs_total{status="FAILED"} / oscar_runs_total` divided
    FAILED by FAILED (`OscarRunFailureRateHigh` read 100 % from one
    failure), and `oscar_queue_depth > 0 and rate(oscar_runs_total…)`
    matched nothing (`OscarQueueStuck` never fired). Use `sum without
    (status) (…)`. `alert-label-matching.test.js` reads the labelled
    metrics from the registry and checks every VPS and cluster rule.
    One run ≈ 0.2 CPU and 250 MB: *Max Concurrent Runs* ≈ 4 per CPU.
    **A free run slot is shared fairly** (#1015, 1.11.425): `nextJobIndex()`
    (`worker/queue.js`, pure) gives it to the company or provider with the
    fewest runs going (under its limit; a tie to the oldest queued), then to
    its batch with the fewest (`batchKeyOf()`: a run alone is its own batch).
    Before, the first queued eligible run won, so a provider launched first
    kept every slot its runs freed. `PARALLEL_STAGGER_MS` is read, never
    applied. `queue-fairness.test.js` replays a three-provider campaign.
    **Runs by company or provider in Grafana** (#1017, 1.11.426):
    `oscar_company_*` (`utils/companyRunMetrics.js`, labels `company` +
    `distributor`, never a user), the gauges set from `queue.companyCounts()`
    in `server.js`'s 5 s interval, requests counted from `run_requests` when a
    run ends. Who runs what is Admin → Server Activity (`runs_in_progress`).
    `company-run-metrics.test.js` pins the dashboard's names to the server's.
  - **Tickets per passenger or per leg are chosen by the trip's stop place**
    (#697, 0.23.0, profile `ticketing`): on `gamma` a trip from
    `urn:uic:stn:0000096` gets one ticket per passenger, one from `0000095`
    one admission per passenger and leg and one ticket per leg; only those
    bookings (and the `per-passenger` variant) accept a refund scoped by
    passenger or booking part. They are the sources of the catalogue's
    `OTST_REFUND_PARTIAL_PASSENGER_2ADT` / `_LEG_1ADT`. A variant (last name)
    cannot be a reference scenario's source: the copy would send that name
    to the provider.
  - **A through trip is chosen by a leg's carrier or by the trip's stop place,
    and sold for the provider's own legs** (#1643, 0.93.0, profile
    `throughTickets`, `src/osdm/throughTickets.js`). Its scenarios, their
    copies from 3.9 and the catalogue's five entries are in
    `catalogue-and-test-data.md`. It is what OSDM already
    holds, read from 3.8 (`rulesOf()`: the key is in the seven profiles, as
    `config.test.js` wants, and alpha and beta answer nothing of it). A
    specified leg that names one of the profile's `partners` is run by it
    (`buildLeg()` no longer gives every leg the provider's carrier); a trip
    with such a leg, or from `regulatedFrom` (`0000011`) or `taggedFrom`
    (`0000012`), is a through trip. **Only a through trip reads
    `requestedSections` for its product offers**: any other trip is answered
    whole, as before, so no earlier scenario moves. `soldPartOf()` gives a
    *view* of the trip (same id, the legs sold, the places and times of the
    first and last of them) and `buildOffer()` is given the views: what reads
    `trip.legs`, the price and the validity follows by itself, and what is
    remembered and booked keeps the whole trips. An admission's
    `regulatoryConditions` and `throughTicketTags` come from the view
    (`membersOf()`, a list of its own each time: a booked part must never
    share a list with its offer part). `admissionFrom()` is a list of members:
    a new member of an admission offer part reaches the booking only if it is
    added there. An offer that carries tags is booked with them sent back
    (`tagsApplied()`: `THROUGH_TICKET_TAGS_MISSING`, or
    `THROUGH_TICKET_TAG_NOT_OFFERED`, which does not write back what was
    sent), and the booked offer says them. Left out on purpose: after-sales
    (an exchanged booked offer says no tag) and the tags per passenger of
    OSDM#1354, which wait for OSDM's votes.
  - **A semi-flexible part states its conditions** (#950, 0.53.0):
    `src/osdm/afterSales.js` gives WITH_CONDITION parts one REFUND and one
    EXCHANGE condition (a quarter of the price, no window), on offer parts
    (`afterSalesConditions`) and booked parts (`afterSaleConditions`); the
    refund and the exchange take their fee from it. That showed a collection
    defect: **an exchange fee is held to the schedule of the parts given up**
    (the selected offer's, `exchangedOfferParts()` in `exchanges.js`), never
    the new offer's, and not at all for a partial exchange. **A full replay
    no longer fits in a 2-hour background task** (all versions, ~900
    scenarios): record the `_38` ones and those *Checks by scenario* names,
    before and after, with the codes on the command line.
  - **What one caller may take of it is bounded** (#1464, 0.78.0), since
    every company's runs share the one process. Rules for new code there:
    - **What the store keeps has a size** (`store.js`, JSON text): 8 MB an
      account (`SIM_MAX_STORE_MB_PER_CLIENT`), 32 MB in all
      (`SIM_MAX_STORE_MB`), oldest first; `sweep()` each minute removes what
      is past its time to live. A booking is counted again after each request
      that names it (`bookingChars()` in `app.js`). **Hidden state on a
      booking (a `Symbol`) is not in its JSON text**: count it there
      (`exchanges.keptChars()`) and bound it by number (64 exchange offers,
      100 refund offers). **An offer is counted for what is remembered, not
      for what was answered** (0.83.0, `rememberOffers()` in `app.js`): its
      own size and its share of the trips and passengers it is remembered
      with. The offers remembered are not always the offers answered (a
      request option answered without offers, offers asked by product).
    - An idempotent answer is kept as text (`{ fingerprint, text }`).
    - **A request's work is bounded where it is built**: an offer request by
      240 passenger legs (`checkPassengerLegs()`); a new list read from a
      request gets its maximum, and a new pattern applied to a request's text
      is linear with a maximum length (`isEmail()`).
    - A caller that is not in `SIM_TRUSTED_ADDRESSES` has 20 s of working
      time a minute, by address and account (`createWorkBudget()`); the
      wait for a body is not counted. Tests give `workClock` (the test
      simulator's `appOptions`), since their own clock stands still.
    - **The path is taken as written** (`pathAsWritten()`): never read
      `req.url` through `new URL()` for routing without it. Callers are
      counted by `callerKey()` (`addresses.js`: IPv6 by /64); a full table
      drops its first entry, it never refuses a new caller.
    - `SIM_ADMIN_ADDRESSES` (optional) keeps `/admin` to the OSCAR servers.
    - **The administration key is read before the refusals of its address**
      (0.83.0, `authenticate()` in `admin.js`): the right key is always
      answered, since an address may be several callers'. A key that is
      missing or wrong gets `429` past ten refusals, neither counted nor
      written. The key is 32 random bytes: the count keeps the audit short,
      it is not what protects the key. OSCAR's text for that `429` is
      `refusalText()` in `services/simulatorAdmin.js` (server 1.11.639).
    - A name given by a caller or an administrator never indexes a plain
      object: `Object.create(null)` or a `Map` (`stats.js`); a profile's own
      table, read from JSON, is asked with `Object.hasOwn()` first
      (`reservationKind()`, 0.83.0).
    - Measured: the objects kept take up to twice their JSON text, and the
      container has 256 MB: do not raise the two store defaults together
      without measuring (`node --max-old-space-size=128`).
  - **Its version is visible and released on its own** (#617, 0.15.0):
    `/healthz` returns `{status, version}`; a version change on `main` tags
    `simulator-<version>` with a GitHub release whose notes
    `scripts/release-notes.js` reads from the CHANGELOG (the section whose
    first line says `Simulator <version>.`; a version it does not find stops
    the workflow, and `tests/release-notes.test.js` fails first). Since #1725
    a pull request writes that section in its file of `changes/`, and the
    script reads it there when the CHANGELOG has none yet
    (`ci-and-dependencies.md`). The same
    change updates the installed simulator (`simulator-deploy.yml`, forced SSH
    command = a copy of `deploy/update.sh` outside the checkout). Only on a
    version change: a restart clears every booking and token.
  - It is linted and tested in the required `Lint, audit, test` job (a new
    workflow would not be a required check), with the ESLint that
    `Oscar_Server` installs.
  - **Three scanners stopped its first push, each on something the tests could
    not see.** Gitleaks (`curl-auth-user`) fires on a `curl` example that
    passes a quoted name and secret with its user option, in a document and
    even when the secret is a placeholder, and it scans every commit of the
    PR, so a later commit does not clear it: write the example with the
    credentials in the body and shell variables, and amend. CodeQL
    (`js/user-controlled-bypass`) fires on `match && tokens.verify(match[1])`:
    a call named *verify* that the caller's input can skip; call it always and
    let it refuse what is not a token. Sonar (S8707) counts a command-line
    argument that reaches a file path as a vulnerability, and one
    vulnerability fails the gate like one bug does: `make-clients.js` now
    writes to one of two fixed places.
