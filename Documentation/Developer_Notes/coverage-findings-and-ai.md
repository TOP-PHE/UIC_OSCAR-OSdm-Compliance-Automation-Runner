# The coverage report, test findings and the AI analysis

Known deviations and the findings suggested from runs; the AI analysis of results; the coverage of what the framework declares, by function and by capability, with its points, positions and published reports; and how a report reads its runs. Code: `Oscar_Server/src/utils/frameworkCoverage.js`, `capabilityCoverage.js`, `findingSuggestions.js` and `aiAnalysis.js`, `Oscar_Server/src/api/routes/company-coverage.js` and `company-findings.js`.

- **Known-deviation baseline (#398).** Per-company "Test Findings & Open
  Points" register (`finding`/`finding_comment`): a threaded conformance
  dialogue, not a bug tracker — OSCAR opens a finding (observation + spec
  reading), the vendor's team replies/classifies (`provider_deviation` /
  `oscar_issue` / `not_supported` / `spec_question`). A finding marked
  `baseline_in_run=1` with a `step` + numeric `expected_status` projects into
  the served datafile's `knownDeviations[]`, so that *exact* documented HTTP
  status reports as a passing "known deviation" (still logged as a
  `[WARNING]`) instead of a hard FAIL. Any *other* status still fails — this
  can't be used to hide a regression. Extended (#447) with `scenario_code`,
  linking a finding to the scenario that revealed it.
  - **A known deviation's line is one the run's company declares** (#221
    review, 1.11.637): the runner stores it written again from the
    declaration, and any other line holding its mark as an ordinary warning.
    `knownDeviationOf()` reads what is stored. The rule is in
    `runs-and-isolation.md`, on the lines of a run's output.
  - **Suggested from runs** (#735, 1.11.284): a batch's failed checks
    (`run_assertions` + the request's problem) grouped into drafts, rules
    only, no model. `utils/findingSuggestions.js` (pure): the key is step +
    check text with the run's values out (`checkText()`) + HTTP status + the
    problem code **of an error answer only** (a 200 may carry warning
    problems that have nothing to do with the failed check). Matching:
    `same` (a past draft's key, or same step and error status / problem
    code / check text) shows "still seen" and makes no draft; `maybe` (same
    step and scenario) still makes the draft, naming the finding, because one
    step of one scenario fails in several ways and a wrong "still seen" hides
    a new problem. A 2xx status never matches by itself. Drafts live in
    `finding_suggestion` (migration 31), **not** as a `finding` status, so no
    reader of `finding` has to leave them out; `draft` is encrypted. Test
    Manager only, testers and certifiers get 403. Rejected and OSCAR-issue
    keys are not suggested again; an OSCAR issue never becomes a finding.
    Accepting goes through `createFinding()` (`api/helpers/findings.js`),
    the same as "Open a finding". The route file is mounted **before**
    `company-findings.js`, whose `GET /findings/:id` would take
    "suggestions" for an id. Tuned on a real provider's batch (35 failures →
    18 groups); that data stays in the private repository. **Part 3
    (1.11.285): a draft's simulator hint** (`simulatorHint()`), from
    `src/utils/simulator-checks.json`, **generated** by
    `scripts/generate-simulator-checks.js` from `OSDM_Simulator/replay/after.json`
    (keys: `hintKey()` = `stepKey|checkText`, the grouping's own; `SIM_WRONG_*`
    left out). Regenerate it with each replay recording, as `describe` is; a
    stale table only loses hints, it never gives a wrong category. The step
    must match exactly after `stepKey()`: "GET Booking after Fulfillments" is
    not "GET Booking".
- **AI analysis of results** (#801; PR 1 = 1.11.318, access only; per
  provider since 1.11.320). Two locks, no switch: a Test Manager's
  `ai_access_request`, **one row per (company or provider, user)**, naming
  the commitment text accepted by version and sha256 (`utils/aiAccess.js`,
  which holds the text: change the text = bump `version`, and every approved
  Test Manager accepts again without a new approval), and the
  administrator's approve / refuse / revoke of each row (`admin.js`, reason
  required to refuse or withdraw). The Test Manager ticks the targets: the
  distributor (`topCompanyOf()`, from `req.companyId`, never
  `req.user.companyId`) and its providers that `canUseCompany()` admits
  (`targetsOf()`); a refusal for one provider leaves the others open, so
  never decide access for the distributor as a whole. A request naming one
  target already waiting or approved saves nothing (409). The 1.11.318
  administrator switch is gone; `companies.ai_analysis_enabled` (migration
  32) is dormant. PR 3 is the analysis; the plan is in #801.
  **PR 2 (1.11.325): the AI service**, per (company or provider, Test
  Manager) like the access, only where it is approved (`ai_config`,
  migration 33; the target is `req.companyId`, X-Provider-Id). Anthropic
  Messages or OpenAI-compatible Chat Completions, by plain `fetch` in
  `services/aiConnector.js` (the one place OSCAR calls an AI): address
  through `urlPolicy.js`, `redirect: 'manual'`, 256 KB answer cap, 30 s.
  A new service, address, model or key is tested before it is saved
  (`needsTest()`, 422 when it fails). A stored key goes only to the
  service and host it was typed for (`keyRefusal()`), is never returned or
  logged, and is masked in echoed errors (`maskKey()`). Tests use a local
  stub, never a real service.
  **PR 3 (1.11.326): the analysis** (`company-ai-analysis-results.js`,
  `utils/aiAnalysis.js` pure, `ai_analysis` migration 34). Preview then run:
  the run must carry the preview's `hash` (sha256 of instructions + input),
  so nothing is sent that was not shown. The input is the #735 grouping
  (`api/helpers/batchFailures.js`, shared): check and sample error through
  `checkText()`, problem *code* only (title and detail can hold names), the
  framework without `_` keys, findings' title/category/step. Two batches:
  OSCAR computes fixed / still / new by group key, the model only explains.
  Over ~50k tokens it is summarised by step. The call runs after a 202
  (`callModel()`, 5 min); one running per Test Manager; a stale `running`
  reads `interrupted`. The monthly cap is counted from `ai_analysis`
  tokens. History is read by any Test Manager `canUseCompany()` admits
  (`req.companyId`), approved or not; an answer not in the JSON asked is
  kept raw as `unreadable`.
  **#827 PR A (1.11.327): context.** The provider's filled set-up
  checklist (.docx, #795) is imported per company or provider
  (`company-ai-checklist.js`, `provider_checklist` migration 35, encrypted);
  `utils/checklistAnswers.js` (pure) reads the content controls by tag and
  **never keeps `api.*` or `meta.*`**; `contextOf()` is what the model gets
  (info/data/svc/jrn answers and `fw.*` comments, 20k chars, service
  sheets cut first). `utils/zip.js` `readZipEntry()` reads one entry with an
  inflation bound. The instructions name the declared OSDM version
  (`systemPrompt({ osdmVersion })`), and each scenario carries its
  catalogue `purpose` (`catalogueEntryOf()`: same code, else the longest
  code it extends with `_`). The tests read the simulator's alpha checklist
  in `Documentation/`: regenerating it changes their counts.
  **#827 PR B (1.11.328): OSDM references.** Each group names its
  `operation` (`utils/osdmReferences.js` `operationOf()`: the request's
  method and URL, the template whose path ends the URL's; the URL is never
  sent). `input.osdmReference` is the extract of the declared version
  (`versionFor()`: exact, else nearest, else latest; `exact` says which),
  request + 2xx responses + named schemas two levels down, level by level
  across operations, 30k chars, 12 operations. `osdm-references.json` is
  **generated** (`scripts/generate-osdm-references.js`, 3.4–3.8 from
  gh-pages, 3.8 copied from the repository first); a test pins its 3.8.
  **#827 PR C (1.11.329): questioning the test.** The 15 most failing
  groups carry `sample` { request, response } (`sampleOf` in
  `buildInput()`, read by the route from `run_requests` bodies of the
  company, never headers or URL), masked by `utils/aiMask.js`: personal
  keys (names, birth date, gender, contact, address, cards, identity
  documents…) and connection keys anywhere, URLs to `<url>`, a Problem's
  title/detail (its code kept), long text, lists of more than 3, 6k chars
  a sample. Maintainer's rule: everything else a run sends or receives is
  test data. Owners are provider / oscar / **configuration** / unclear,
  each group has an `action`; an OSCAR group can be copied as issue
  Markdown (`issueText()`, page only). The commitment text went to
  version 2 with it: what is sent changed, so every Test Manager accepts
  again (no new approval).
  **#1722 (1.11.679): three more things the mask knows.** A Problem is
  known by its code beside a title or a detail (`problemOf()` answers
  `'whole'`: both masked, whatever they hold) or, without a code that is a
  text, by a code, a status or a type beside a title or a detail **that is
  a text** (`'texts'`: the texts are masked; one that is an object is read
  like any member, since a passenger has a type and a detail too, and its
  detail is an object). A card of a passenger (`cards[]`) keeps its type
  and issuer, not its `number`: `CARD_LISTS` names the lists and
  `CARD_MEMBERS` what is masked in their items only, so a `number`
  elsewhere (a coach, a seat) is still sent. `subscriptionKey`,
  `Ocp-Apim-Subscription-Key` and `x-api-key` are connection keys as members
  of a body, like the others (`norm()` drops `-` and `_`). **A new member to
  mask in one kind of object only goes through `also`**, the set
  `maskValue()` hands down to a list's items, never in `PERSONAL`, which
  masks the name everywhere. The same change (other notes name it): a
  download's name in the quoted form (`access-and-sessions.md`), two values
  escaped in the pages (`pages.md`), and `POST` / `PATCH
  /v1/admin/companies` answer 400 (`slug must be a text.`) for a slug that
  is not one.
  **#831 (1.11.330): models, cost, spend.** `utils/aiModels.js` (pure)
  holds the Anthropic models and their list prices ($/M tokens; Haiku 5.5's
  second rate above 100K input), `costOf()`, `spendOf()` and the suggested
  limit and instruction. Change prices there only; a stored
  `ai_analysis.cost_usd` is never recomputed, older rows are priced at
  today's list. A model not listed takes the Test Manager's
  `ai_config.price_input`/`price_output`, else has no price. The analysis
  may name its `model` (`modelFor()`): the preview's `hash` includes it,
  `contentHash` (stored as `content_hash`) does not, which is how the
  history tells analyses sent the same input. `POST /config/models` asks
  the service's `GET /v1/models` through the same guarded `exchange()` as
  `callModel()` (`aiConnector.js`), the stored key under `keyRefusal()`.
  Migration 36.
  **#848 PR 1 (1.11.339): one service for all, or one per provider.**
  `ai_setup` (migration 39) holds a Test Manager's mode per distributor:
  `shared` (no row = shared, the default) uses the distributor's
  `ai_config` row for every company or provider; `per_provider` is the
  #801 behaviour. **`configOf()` is the row in use** (`serviceOwnerOf()`);
  the config routes write that row, `rowOf()` reads one company's own. A
  shared service has one monthly limit over the whole family
  (`usageScopeOf()`). Access stays per target in both modes. The migration
  gives `per_provider` to every Test Manager who already had a provider
  service, so no analysis changed service. `GET`/`PUT /ai-analysis/setup`
  (switching deletes nothing; unused services are listed `inUse: false`),
  `GET /ai-analysis/overview` (per target: access, service used, every Test
  Manager's analyses and cost via `M.totalOf()`; totals by `M.sumOf()`).
  **PR 2 (1.11.340): the page in three tabs**, Connection / Usage status /
  Analysis (`#connection`, `#status`, `#analysis`; opens on Analysis when a
  service is configured). The analysis is asked step by step, each step
  `hidden` until the one before is chosen (`step()`): target, batch,
  checklist (`checklistHtml()` asks keep or import; without one stored,
  import or go on without), send. After an import or removal the checklist
  step is drawn again from what is stored (`loadChecklist()`). The overview
  names no service where access is not approved. Checked in Chromium on a
  throwaway server: seed with `require('src/db/db')` under
  `OSCAR_DB_PATH`, sign a token with the `server_config` JWT secret, put it
  in `localStorage.oscar_token`.
  **#823 PR 1 (1.11.341): warnings and scenario versions.** The first real
  analysis (the whole simulator data file run on alpha, OSDM 3.6.0) blamed
  OSCAR for `_38` scenarios: it knew neither their version nor what the
  framework leaves undeclared. Now `warningsOfBatch()`
  (`batchFailures.js`: `run_events` level `warn`, lines holding
  `[WARNING]`, step = `request_name`, finished runs only) feeds
  `warningGroupsOf()` (`groupFailures()` over `warningText()`). A warning
  line is one whose *first* level tag is `[WARNING]` (`isWarningLine()`,
  1.11.342): the runner stores at level `warn` any line naming the tag, and
  a `[DEBUG] … skip with a [WARNING] too.` line was sent as "too.". Sent as
  `warnings` (or `warningComparison` gone / stillWarned / new), never mixed
  with the failures; too large → warnings by step first, then failures.
  `scenariosOf(id, framework)` annotates the data file, so
  `scenarios[]` carries `osdmVersion` and `notDeclaredInTestFramework`.
  That run also showed a simulator gap, closed by simulator 0.37.0 (#852):
  `…/booked-offers/{id}/reservations` (`addReservations()`, every version,
  the only form in 3.6) next to `…/offer-parts` (3.7 and later only; the
  collection picks by version).
  **#823 PR 2 (1.11.344): finding drafts.** `POST /ai-analysis/history/:id/
  groups/:index/draft` puts a group in `finding_suggestion` (#735) under
  key `ai:<analysis>:<index>` (`draftKeyOf()`; one per group, 409 after):
  `draftOfAnalysisGroup()` (pure) names analysis, model and batches, shows
  the AI's owner in `source.owner` and the evidence, and keeps `category`
  `open`, never the owner. `GET /history/:id` returns `drafts` by group
  index; Test Findings shows the origin (`draftOrigin()` in `findings.js`).
  **#867: the download.** `GET /ai-analysis/history/:id/download` (the
  history's readers, a done analysis, else 409) writes the groups and,
  for each, the failing requests of its batches at the steps and
  scenarios it names (`utils/aiAnalysisDownload.js`, pure): the first of
  each run and step, 3 a group, the later batch first, the rest counted.
  Bodies as stored, **not masked** (the company's test data; the page
  says so). Never in the file: headers (not even read), the endpoint's
  host (out of the URL, `<host>` in bodies), credentials in the query or
  in a body member named like one (`isConnectionName()`). The JSON walk
  is a loop. Fences are longer than any backtick run of the body. Body
  20 KB, file 4 MB. The page puts only a UUID (`analysisIdOf()`) in the
  button and the address. **A host is left out of a body where it is,
  whatever its case and whatever the letters of the body** (#1620,
  1.11.644): `withoutHosts()` goes through `utils/lowerCasePlaces.js`
  (`replacedWhereItIs()`, the reading of #1616, shared with a shared
  run's addresses), never through a split of the exact case.
- **Coverage of what the framework declares** (#956, PR 1 = 1.11.395).
  `utils/frameworkCoverage.js` (pure): `declaredFunctions()` makes one row
  per *explicit* declaration (`id` like `salesFlow:SALE`,
  `offerOption:travelClasses:FIRST`, `card:<code>`, `limit:maxPassengers`;
  an absent list is "every value" and gives no row; distribution defaults
  to PRODUCT), `functionsOf(scenario, datafile)` the ids one scenario
  exercises, from the gating and catalogue helpers (`salesFlowsOf`,
  `offerRequestFormOf`, `placeSelectionFlowOf`…): **a new declaration
  adds its row in both**. A PERSON passenger is an ADULT unless it names
  `expectedPassengerType`; a refund or exchange with an overrule code is
  `salesFlow:<TYPE>_IROPS` + `overrule:<code>`; no currency asked = the
  default currency. `coverageOf()` joins the latest *finished* run per code
  (`latestRunsOf()`, COMPLETED or FAILED; checks from `run_assertions`),
  open findings by `scenario_code`, and lists `notDeclared` (the #218
  warnings, on a copy). Route `GET /v1/company/coverage?days=`
  (`company-coverage.js`; members only like the findings, a tester on
  `viewForTester`; `req.companyId`). Migration 42: `runs.server_version`,
  `collection_version` (`currentCollectionVersion()`, read at each run:
  the collection is refreshed without a restart) and `scenario_hash`
  (`scenarioHash()`, sha256 of `canonical()`), written by
  `recordRunVersions()` after the runner's refusals, never throwing; "to
  run again" is null for runs before it.
  **PR 2 (1.11.396): the page**, a card of the Report Builder not tied to
  the run selected (`coverageHtml()`, members only: `isPlatformUser` hides
  it), and its Markdown export (`coverageMarkdown()`; `mdCell()` escapes
  `\`, `|` and `<` and joins lines, so a text never breaks a table or reads
  as HTML). `ui-scripts.test.js` runs them on the server module's own answer:
  a field renamed in `coverageOf()` fails there.
  **PR 3 (1.11.397): by flow and element, and Excel.** `utils/coverageMatrix.js`
  (pure) `coverageMatrixOf()`: one row per (flow, element), the flow being
  `mainFlowOf()` (the after-sale, IROPS with a code, else SALE), the
  elements every `functionsOf()` id but the flows, listed whether declared
  or not. "Not supported (not declared)" only where #218 warns
  (`warnedElements()` maps the warning names to ids; a flow the framework
  leaves out counts too), so a probe of what is not declared keeps its run's
  result; "Not supported (declared)" rows come from `passengerUpdate` /
  `purchaserAfterBooking` false and `declarationsOf()` false. **The
  provider's "not supported" warnings (`providerRefusalsOf()`, read from
  `run_events` level `warn`) are a count beside the result, never the
  result**: they are about one request (often an optional read), and
  putting them in the result marked every element of the scenario. The page
  pins its `COVERAGE_STATES` / `COVERAGE_DECLARATIONS` to `RESULT_TEXT` /
  `DECLARATION_TEXT`. `GET /coverage/download` answers an .xlsx made by
  `utils/xlsxWorkbook.js` (hand-written OOXML over `zip.js`, inline strings
  only, so no cell is a formula; checked with openpyxl).
  **PR 4 (1.11.398): blocking or not.** `failureOf()` reads a run's failed
  checks (`run_assertions` + step): blocking = category `http_status` /
  `script_error` / `prerequisite` or severity critical, else the run is
  `defects` ("Passed with defects"); unread failures count as failed.
  **Blocking is read again from the check's text** (#982 category, #988
  severity: a UUID holding "500" made a check critical; no offer / no trip
  at 01 is a `prerequisite`), so a rule fix changes stored runs' coverage.
  Checked against a real provider's 301 Bruno result files: test such a
  change by replaying them through `failureOf()`.
  **The category is read again from the check's text** (`isBlockingCheck()`,
  #982, 1.11.408, shared with `byCapability`): the collection's main status
  check, "HTTP response status — expected 200, actual: N", was stored as
  `business_logic` until then, so a 400 never blocked.
  `stateOf()` (shared by both views): failed > defects > passed > never
  run. Rows carry `counts.withDefects` and `failedScenarios` (blocked first,
  run id, first failed step and check); the page links a run only for a
  UUID (`coverageRunIdOf()`). **Under an after-sale flow only
  `partialRefund:` and `overrule:` elements are rows** (`shownUnder()`): the
  trip, passengers and currency of a refund belong to the sale before it.
  **#972 PR 1 (1.11.401 / OTST_V2.0.225): by capability.** On a real
  provider the report above read "9 functions failed" for a campaign whose
  tests mostly passed, so `byCapability` (`utils/capabilityCoverage.js`,
  pure) reads it the way an assessment does. Each scenario has one main
  capability (one of `CAPABILITIES` in `utils/capabilities.js`): the catalogue entry's
  `capability`, else `derivedCapability()`. A simulator scenario takes the
  entry it is the source of, in any version (`catalogueEntryForScenario()`).
  The rules (#972 R1–R7):
  - a failed check counts only against the main capability, except at an
    optional operation's step, which is that operation's own row;
  - the steps a run went through prove theirs: `STEP_ROLES` names every
    request of the collection, a test fails on a new one without a role;
  - a stage that went through proves the scenario's traits (`traitsOf()`);
  - a catalogue entry is one test whatever its forms and copies;
  - expected refusals (`isRefusalTest()`) are rows of their own;
  - a 501, or #488's "not implemented" on an optional read, is "not
    supported by the provider".
  The route now reads each latest run's steps (`run_requests`) too.
  `DATA_DRIVEN` in `capability-coverage.test.js` lists the seven entries
  whose capability their source's fields cannot tell; any other entry must
  equal `derivedCapability()` of its source. G1: an `expectedProduct` named
  by words is the declared product (`productIdsOf()`). G2: #937's fare
  declarations have rows once FARE is declared (`fareRows()`), and a
  bicycle under a fare reservation is that reservation. Parts 3–4: the
  page and exports, and published reports for the certifier (#972's two
  decision comments).
  **PR 2 (1.11.405): points to look at and "Passed with deviation".**
  `byCapability.points` (`utils/coveragePoints.js`, pure): the latest runs'
  failed checks grouped with the #735 key (`groupKeyOf()`, so the route now
  reads each failed check's HTTP status and an error answer's problem code),
  linked to a finding by `matchFinding()`'s sure match only. Kinds, in
  numbering order: provider, accepted, question (`spec_question`), oscar
  (`oscar_issue`, a #735 draft marked OSCAR's, an `[OSCAR request]` check;
  listed apart, not counted since PR 3). **Accepted = a `provider_deviation` finding
  that is resolved** (maintainer, 2026-10-26), or a known deviation the run
  applied, read from the collection's "[WARNING] Known deviation
  (documented): <step> returned HTTP <status>" line (`knownDeviationOf()`,
  pinned to `noteKnownDeviation()` by `coverage-points.test.js`: change
  both or neither). Its failures move to `step.accepted`; a run that went
  through reads `deviation` ("Passed with deviation"), a blocked one stays
  blocked. A deviation follows its point like a failure (R1): a capability
  proven on the way takes it only at an optional operation's own step
  (`sideResult()`; on the simulator a card scenario's accepted 01c failure
  first marked the offers by search). The route reads every finding for this (resolved included); a
  point shows only id, title, category, status.
  **PR 3 (1.11.406): the page and the exports**, and three choices of the
  maintainer (2026-10-26). (1) **OSCAR's points do not count against the
  provider**: their checks go to `step.oscar`. (2) **One problem = one
  point whatever the step** (`placeOf()`: capability, refusal, check text,
  problem code; a generic status check, `STATUS_CHECK` of
  `findingSuggestions.js`, keeps its step). A point lists `steps` and its
  #735 `keys` (for part 4), takes the first finding any key links to, and
  is OSCAR's when any key is. `pointsOf()` hands back the check objects of
  accepted and OSCAR's points (`accepted`, `oscar`), and `stepsOf()` sorts
  by object, not by key: the points are made from steps read once without
  them, then the results. (3) First and last seen stay on the latest runs.
  Page: view **By capability** first and by default (`capabilityHtml()`
  and its helpers, `CAPABILITY_RESULTS` / `POINT_KINDS` pinned to
  `RESULT_TEXT` / `KIND_ORDER`); a point number is linked only when whole,
  a run only for a UUID, a 2xx status is not printed. `ui-scripts.test.js`
  lifts every function of the section into one context (the names between
  the section's comment and `coverageTitle()`): a new helper needs no
  wiring. Markdown and the workbook (seven sheets: Summary, Capabilities,
  Expected refusals, Points to look at, then the detail) in the same order.
  G3: the function view folds its scenarios; G4: "By function declared" is
  level 2. The coverage lists wrap long codes (`overflow-wrap:anywhere`).
  **PR 4 (1.11.407): published reports for the certifier** (decision 4).
  `coverage_report` (migration 43): numbered per company or provider,
  `content` and `comparison` encrypted, `run_ids` and `summary` (counts)
  plain. `company-coverage-reports.js` (Test Managers only, testers never:
  a report holds testers' private scenarios): publish builds
  `buildCoverage()` (exported by `company-coverage.js`, the same report as
  the route) and stores it with `comparisonOf()` (`utils/coverageReports.js`,
  pure) against the last report **shared and not withdrawn**: points
  still / new / fixed (their tests ran again) / not run again, matched by
  any shared #735 key, and the capabilities whose result moved. Share sets
  `shared_at` and `runs.shared_with_certifier_at` of the report's runs, of
  that company, finished, not shared yet (whatever `run_ids` holds).
  **Withdraw** (maintainer, 2026-10-26) hides it from the certifier, keeps
  it listed and its runs shared; a withdrawn report is not shared again.
  `certifier-coverage-reports.js` (`/v1/certifier`, certifiers only):
  shared and not withdrawn, every company, names and dates, never an
  e-mail; 404 otherwise.
  **A certifier builds a live coverage too** (#1043, 1.11.437): `GET
  /v1/certifier/coverage` lists the companies or providers with a report
  shared and not withdrawn, `/coverage/:companyId` (and `/download`) is
  `buildCoverage()` for a `certification_user`: `latestRuns(…, true)`
  (runs with `shared_with_certifier_at` only) and a data file cut to the
  scenarios those runs ran (`sharedScenariosOnly()`, no `viewForTester`),
  then `forPublication()`. Any other company is a 404. The page's
  coverage card shows a company list to certifiers (`coverageUrl()`,
  `coverageCompaniesHtml()`); `isCertifier` is declared beside
  `isPlatformUser`, since the card's set-up reads it before the
  published card's. The workbook takes the comparison as its second
  sheet, *Since report N*. Page: *Publish this report* after Show coverage,
  the *Published Coverage Reports* card for Test Managers and certifiers
  (`publishedListHtml()`, `comparisonHtml()`, `publishedHtml()`; a report id
  reaches an address only through `coverageRunIdOf()`); a report shown
  clears the live coverage, so one set of point anchors is on the page.
  **A point number opens its point under the row** (#984, 1.11.411):
  hidden rows drawn with the table (`capabilityPointRows()`, no anchor id,
  so ids stay unique), `toggleCoveragePoint()` on `coverage-body` and
  `published-body`; the number keeps its link to the list at the end.
  **The provider takes a position on a point** (#994, 1.11.418):
  `POST /v1/company/coverage/positions` (`company-coverage-positions.js`,
  Test Managers and testers, members only) finds the point again by its
  `id` (sha256 of its `placeOf()` id, the same while the problem is) in
  `buildCoverage()` as the caller reads it (a tester's view), then puts
  the position on its finding, opened from the point when it has none
  (`utils/pointPositions.js`, pure: seven positions, each a category and a
  status; only "on purpose" resolves, since a resolved provider_deviation
  is an accepted one), links its #735 keys as accepted drafts and puts the
  comment in the thread. Migration 44: `finding.position`,
  `position_by`, `position_role`, `position_at`, `position_comment`.
  It counts at once (maintainer, 2026-10-27). A finding `not_supported`
  makes the point kind `unsupported` (`step.unsupported`, not counted;
  the capability reads not-supported when nothing else failed, even when
  the run stopped on it), **never under `ALWAYS_REQUIRED`**
  (`capabilities.js`: sale, offers.search) **nor for an expected
  refusal**: there it stays the provider's, and the route refuses it.
  `forPublication()` (`coverageReports.js`) freezes a report without the
  author's e-mail, the comment and the `positions` choices. The page's
  `capabilityPositionChoices()` is pinned to `positionRefusal()` by
  `ui-scripts.test.js`.
  **A point says what it expected and what was seen** (#990, 1.11.413 /
  OTST_V2.0.228): `observed` { text, at, code } is the failure text
  (`run_assertions.error_msg`, one line, 500 characters) of the latest run
  that met the point, the first met in that run; `check` loses a leading
  pictograph (`plainCheck()`) but the #735 keys keep the stored text, so
  comparisons of published reports do not move. The page draws
  **Expected:** / **Seen:** (`capabilityProblemLines()`), a known deviation
  stays one line, a report published before has no *Seen*. Rows of
  `failedChecksOf()` now hold `error_msg`: every reader picks named
  fields, never the whole row; keep it so. A declared option the provider
  does not take fails in words (`notTakenText()`, `NOT_TAKEN_WORDS`); the
  report lines keep the result codes, which `offerOptionReport.js` reads
  back. **"Parameters", not "members"** (maintainer, 2026-10-27; OSDM's own
  word, `PARAMETER_NOT_SUPPORTED`) for the fields of a request wherever a
  reader sees them; `reportOf()` still reads the phase 1 line of earlier
  logs. Response fields are not parameters: the passenger checks' "optional
  member" stays. The simulator data file's descriptions keep "members":
  changing them would move every simulator reference's version.
  **Export file names start with the company or provider** (#1002,
  1.11.419): `utils/fileNames.js` `fileNameFor()` (letters and digits,
  accents dropped, other runs one dash, 60 characters), used by both
  workbook routes (a certifier's file takes the report's provider, not the
  distributor). The page takes the workbook's name from Content-Disposition
  (`downloadFileName()`, plain names only) and builds the Markdown's with
  `coverageFilePrefix()`, pinned to the server's by `ui-scripts.test.js`
  over `tests/helpers/file-name-samples.js`.
  **An expected refusal's forms are folded** (#996, 1.11.415): counts in a
  fixed order, every form under *Forms* (`capabilityRefusalFormsHtml()`), as
  the function view folds its scenarios (G3). The forms not refused are one
  line per step (#999, 1.11.417; three at most): one line per form made a
  not-refused row dozens of lines tall, its copies failing the same way. A helper of the coverage section keeps its constants
  inside it: `ui-scripts.test.js` lifts the section's functions only.
  **"Blocked" needs a failed check, and names it** (#1008, 1.11.422). A
  simulator company read "28 blocked, 11 passed with points, 0 points to
  look at": `mainResult()` read any run that did not reach its capability's
  step as blocked, and looked for a reason only among the checks charged to
  that capability. Now `notReached()`: the charged failure, else a failed
  check of the *last* step the run went through, whatever it counts against
  (`stoppingCheck()`: a 401 at an optional read stops the run, its point is
  *Reference data*'s); the form carries that point's number (`point`, from
  `pointsOf()`'s `pointOf` map) and the row lists it (`rowPointsOf()`). **A
  run with no stored step made no request** (refused before Bruno, token not
  obtained, killed before its report): `not-run`, never blocked, never
  "refused as expected". A COMPLETED run that ended before its capability
  with nothing failed reads passed, at the step it ended (as written); a
  FAILED one, `not-run`. A refusal's failure at the steps of the capability
  it probes never gives that capability "points". A drawn-runs test in
  `capability-coverage.test.js` holds both promises.
  **Split by distribution mode** (#1053, 1.11.441): when the framework
  declares FARE or a fare scenario is read, `capabilityCoverageOf()` adds
  `byMode` [{ mode, label, scenarios, capabilities, expectedRefusals,
  summary }] (`modesSplit()`): each item's `modes` are
  `distributionModesOf()` (none = PRODUCT), a scenario of both counts in
  both, the *Fares* group is never a row of PRODUCT (`belongsTo()`), a
  declared row without evidence only in its own mode (`ownMode()`). The
  points stay one numbered list, each with `modes` (`withPointModes()`);
  a mode's points are those met in its scenarios. Without the split the
  answer is unchanged (no `byMode`, no point `modes`). `withOfferOptions()`
  writes its line on each mode's row; `comparisonOf()` compares
  `mode:id` when both reports are split; the workbook adds a
  *Distribution* column (`rowsByMode()`), the page and the Markdown one
  section per mode (`capabilityTablesHtml()`, `capabilityTablesMarkdown()`).
  **A refusal stopped before it asked is blocked** (#1027, 1.11.430): a
  form whose failed checks are all prerequisites (the classifier's
  category: no trip, no offer) reads `blocked` with its point
  (`refusalOutcome()`), not `not-refused`; `refusalResult()` takes the
  forms that asked, `blocked` only when every form run was. The summary's
  `expectedRefusals.blocked` is on the page, in the Markdown, the workbook
  and a published report's counts.
- **A coverage report reads a finished run once, in turns** (P4 of the #221
  review, 1.11.620). `api/helpers/coverageRuns.js` `runPartsOf(ids)` is how
  `buildCoverage()` reads what a run holds: its numbers of checks, its failed
  checks with the problem code of an error answer, its steps, the `[WARNING]`
  lines of its log.
  - **In turns**: ten runs a reading, the thread given back between two
    readings once 15 ms of work is done (`TURN_MS`), and between the report's
    three views. `latestRuns()` and `buildCoverage()` are async.
  - **Once**: what a finished run holds is kept as JSON text
    (`utils/sizedCache.js`, 20,000 runs, 32 MB) and each report gets objects
    of its own (`JSON.parse`): the views may change them. **The list of runs
    is asked at each report**, so a new run or a run taken away shows at once.
  - **A new writer of `run_assertions`, `run_requests`, `run_events` or
    `run_warning_lines` for a finished run calls `forgetRunParts()`**:
    `coverage-runs.test.js` lists the four files that write them, and the
    route names none of these tables. The fourth is the pass that removes
    the detail of an old run (#1243, 1.11.684): it calls `forgetRunPart()`
    for each run it changes, and what a report reads of a run is kept
    before its detail goes (the entry on it in
    `database-and-performance.md`; the problem code of an error answer is
    read from `run_requests.problem_code` first).
  - Limits per reading (`PER_READ`) and per report (`IN_ALL`); a reading that
    reaches one is not kept. Each statement has one text whatever the number
    of runs (a short list is filled with its first id) and reads by an index.
  - **Measure before changing it**: on a campaign of 242 scenarios (1,936
    runs, 527,624 checks) a report took 60 ms with the data in memory before
    this change, 14 of them in the database: after #1384 (warning lines) and
    #1236 (the catalogue) the reads were no longer the cost, the one block
    was. What is left is the three views, some 30 ms. The bench is made from
    a replay's recording (`after.json`: each scenario's steps, checks and
    warnings become rows); evict the database file from the file cache
    (`posix_fadvise(DONTNEED)` after a `wal_checkpoint(TRUNCATE)`) to see a
    cold report, and read `/proc/self/io` for what it reads.
  - **To compare two versions of a report**, run each in a process of its own
    on the same database (`git archive` of `main` beside the branch) and
    compare the SHA-256 of `JSON.stringify(report)`, for the first call and
    the later ones.
