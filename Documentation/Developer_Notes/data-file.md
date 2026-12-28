# The data file and who may change what

A company's data file: who may save or upload it, what a tester sees and may change, the checks every writer runs (templates, identifiers, system parameters), upload, download and restore. Code: `Oscar_Server/src/api/routes/company.js`, `Oscar_Server/src/utils/datafileOwnership.js`, `datafileTemplates.js` and `datafileSaveChecks.js`.

- **Authorise before you parse — and testers keep the datafile save, on
  purpose** (S2/S3, v1.11.195). `company.js` `authorizeDatafileWrite(policy)`
  runs as middleware *ahead of* any body parser. For the multipart upload that
  ordering is the fix: multer used to run first with a `diskStorage` whose
  filename was the live `{slug}-datafile.json`, so a refused upload had already
  replaced the file (and a failed validation then deleted it). Uploads now use
  `memoryStorage`; nothing reaches disk until authorised and validated. Any
  future upload route: guard first, parse second, never let a parser's storage
  target be the live artifact. Two policies — `uploadPolicy` (POST, whole-file
  replace) is Test-Manager-only; `savePolicy` (`PUT /datafile/json`, the Test
  Config **Save & Apply**) refuses administrators and certifiers but **admits
  testers**, because Test Config is on the tester menu and it is how testers
  author scenarios and set `scenariosToRun`, which `POST /v1/runs` reads. The
  2026-09-05 audit and our own remediation tracker both said "make PUT
  Test-Manager-only"; that would have stopped every tester from running
  anything but the Test Manager's selection. Do not "fix" it that way. What
  testers may change *within* that save is the next bullet.
- **A tester's save only touches their own scenarios; run lists are personal**
  (v1.11.197; maintainer decision 2026-09-11). `utils/datafileOwnership.js`,
  pure functions: **owned** = not shared and `created_by` is the tester's email;
  **visible** = owned, shared, or no `created_by` (old company scenarios —
  hiding those would empty old datafiles for testers). `GET /datafile` gives a
  tester `viewForTester`: others' private scenarios and the resource entries
  only they use are removed, and `scenariosToRun` is replaced by the tester's
  personal list. `PUT` runs `mergeTesterSave`: owned scenarios are replaced,
  added or deleted; everything else, including every company-level key, is kept
  as stored. Edits to read-only scenarios come back as `read_only_ignored`.
  A new scenario whose code someone else's already uses gets the next free
  code (`renamed`), so it is never dropped and never a 409. A stale copy of a
  scenario the TM deleted or un-shared is discarded, never revived as the
  tester's. **An independent review (4 lenses, every finding reproduced)
  broke the first version 16 ways; the fixes are pinned as lettered tests in
  `tests/unit/datafile-ownership.test.js`.** Things that will bite if
  forgotten:
  - **A tester never writes a company-level key**, first save included; only
    `osdmVersion`/`collection` strings from the editor's skeleton get through.
    Bruno's `setSystemInfoParameters` turns *every* `systemInfoParameters` key
    into an env var for every run, and every request is `{{api_base}}/…`, so a
    planted key sends colleagues' runs, and their bearer tokens, anywhere.
  - **`/data/:filename` is Test-Manager-only for sessions.** It serves the raw
    file. Bruno takes the loopback branch; nothing in `public/` calls it.
  - **Bruno reads `purchaserList[0]` for every scenario** and ignores
    `purchaserListId`, so entry 0 is everyone's and a tester cannot change or
    remove it. The real fix is in the collection (honour `purchaserListId`).
  - **A new link from an own scenario to an entry only hidden scenarios use
    is cut**; otherwise pointing at an id would reveal the entry in the view.
    Links a tester's stored scenario already had are kept, because they come
    from old aliasing, from before anything was hidden.
  - **Read-only comparison tolerates exactly the editor's two backfills**
    (`salesFlowActions` all-true, `offerSearchCriteria` `{}`). Anything wider
    hides real edits; anything narrower makes every save report false edits.
  - **Resource ids are minted in the browser** as max+1 over what the tester
    *sees*, so they can clash with a hidden scenario's entry. The merge never
    lets a tester's entry replace one another scenario references: it
    copies it to a fresh id (copy-on-write). Don't "simplify" this to an id
    match.
  - **Compare scenarios with `canonical()`**, which sorts keys and drops `__`
    keys: `GET` annotates `__featureNotDeclaredWarnings`, so an untouched
    scenario echoed back is not byte-equal.
  - **Every datafile writer takes `withDatafileLock(companyId)`**
    (`utils/datafileLock.js`): save, upload, and `reprojectDatafile`. The merge
    is read-modify-write across `await`s; without the lock, two overlapping
    saves lose one. It is in-process — correct for the single container, not
    for more than one.
  - **Personal run lists live in `run_selections`** (migration 26), not in the
    file: a Test Manager upload must not wipe them, and Bruno's file must not
    carry per-user state. `POST /v1/runs` expands a tester's batch from it,
    limited to what they can see; Test Managers use the file's
    `scenariosToRun`, which is now only the company default. Bruno still gets
    one `scenario_override` per run, and `/data/:filename` stays unfiltered.
  - **The editor applies the same rule, from one file** (v1.11.203, #515).
    `public/js/scenario-access.js` (`OscarScenarioAccess`, loaded before
    `scenarios.js`) holds `isOwnedBy` / `isVisibleTo`, and
    `tests/unit/scenario-access.test.js` pins them to the server's, so change
    both or neither. `isMine` / `isReadOnlyForMe` in `scenarios.js` just
    delegate. A read-only card is locked by two default-deny layers:
    `renderScenarioDetail()` disables every control whose `data-action` is not
    on the view-only allowlist (`READ_ONLY_CARD_ACTIONS`), and
    `isLockedControl()` makes the click/change/input delegates refuse such a
    control. **Draw a card only through `renderScenarioDetail()`**: the pre-#515
    lock lived in `toggleDetail()` and vanished on the first in-place re-render.
    **Add to the allowlist only an action that changes neither the scenario nor
    its resource entries.** A resource-entry edit to a read-only scenario is
    dropped by the merge *without* a `read_only_ignored` line, so the editor
    lock is the only feedback a tester gets. **Drawing must not write to the
    model:** `buildPurchaserSection` used to create an entry for a dangling
    `purchaserListId`, which made the next save report an untouched scenario
    as not kept. That lookup now lives in `purchaserEntryForCard()`, which
    returns before any write for a read-only scenario.
  - **The scenario list's search is display only** (#1314, 1.11.545):
    `scenarioSearch` is a page variable, never `state`; `applyScenarioSearch()`
    sets `hidden` on rows and never redraws them, at the end of `renderAll()`
    and after each tick. One rule, `scenarioMatchesSearch()`, for the rows and
    for Select All / Deselect All, which act on the scenarios shown
    (`runListAfterSelectShown()`). A new control that changes the run list
    calls `applyScenarioSearch()` after it (count, badge, "Show only ticked").
- **Datafile text is never a template** (tracker NEW-10, v1.11.209). Bruno
  fills in `{{...}}` wherever a value is used, and `{{access_token}}` is
  the token of whoever runs. **The collection hands the whole datafile to
  Bruno before every run**: `getScenarioData` stores it as the variable
  `data_base_tmp` and reads it back with `bru.getEnvVar`, which stringifies an
  object, fills in every template and parses it again, and the schema check
  then prints the value of any field that is not in its enum. So a template a
  tester typed into one of their own scenarios showed the token of whoever ran
  *any* scenario, in the run log, readable by the whole company. Both steps
  were checked with the real CLI. Bruno has no literal form for `{{`.
  `utils/datafileTemplates.js`, pure, holds two rules:
  - **A save may not add it** (`templatesAddedBy`): the tester's merged save,
    the Test Manager's whole-file save and the upload answer 400 naming the
    place. A template counts as stored when the same text is at the same
    place, or failing that anywhere; one more copy is new. Nothing else about
    the file is compared, so the editor's backfilled fields, `__` keys and
    reordering never make old text look new.
  - **No run starts while the datafile holds it** (`templatesInDatafile`,
    called from `refusedDatafileText()` in `worker/runRefusals.js`, before
    the token is resolved): every scenario, every entry of every root list,
    every other root key, except `systemInfoParameters` and
    `knownDeviations`.
  - **Whole file, not "the scenario being run".** The first version looked at
    the running scenario and the entries it points to. An independent review
    showed three holes in that (ids that are missing on both sides match in
    the collection, a save could re-point a clean scenario at an old entry,
    root `osdmVersion`), and reading `getScenarioData` showed it was the wrong
    shape altogether. Do not narrow it again.
  - **Nothing in that module recurses or compares every place with every
    other.** The same review stalled the first version for 17 s with a 195 KB
    save (a quadratic de-duplication) and crashed it with 3,000 levels of
    nesting (a recursive comparison). Sizes and depths are the client's choice.
  - **The runner fails closed:** a datafile that is there but cannot be read
    refuses the run. A missing one is left to the step that already reports it.
    Runner tests therefore seed a real datafile, not "any file that exists".
    The check sits inside the same `try`, so anything that goes wrong in it is
    a refusal too: a thrown `executeRun` leaves the run unmarked.
  - **`viewForTester` threw on a `null` scenario**, which a Test Manager's save
    can store: `GET /datafile` answered 500 to every tester, and the new check
    would have thrown with it. Found by running the first committed rule and
    the final one side by side on 150,000 random files (same places, counts
    and refusals), which is also how the rework was shown to change nothing.
    A fixture with odd scenarios needs a resource list as well, or the line
    that throws is never reached.
  - **What the person running is told** (`templatesForRunner`): a Test
    Manager, every place. A tester, the places in their `viewForTester` view,
    and for the rest one sentence, "in a part of the data file that you cannot
    see": no code, no field, no entry position, no count. A first attempt that
    only masked scenario codes still gave all of those away.
  - **The walk is a generator that reads one child at a time, and the looking
    stops at 1,000** (`STOP_AFTER`; the message then ends "and many more").
    A million templates in a 5 MB body are refused in a few milliseconds. An
    earlier version pushed every child of a list before reading the first and
    took 2.4 s for the same file; one before that built a text for every place
    and used 480 MB. A caller that stops early must not have paid for the
    whole value: keep `lookAtNext()` lazy. What still costs about a second is
    a save over a file that already *stores* several hundred thousand, which
    no save or upload can create any more.
  - **The Test Framework is held to the same rule** (1.11.476): the run's
    copy takes its values, so its three writers refuse `{{` anywhere but
    `traceContext.tracestate` (`frameworkTemplateProblem()`), the runner
    refuses a run whose framework holds one (`frameworkRunRefusal()`), and
    `/data` answers 409 when the run's copy holds one.
  - **Left alone on purpose:** dedicated headers (templates are their
    documented use) and `knownDeviations`, which the server writes itself
    (and whose text carries no `{{` since #1717: the bullet on the stored
    size, below).
    `systemInfoParameters` is held to the rule since 1.11.591 (next bullet).
  - **Every writer of a data file calls `saveChecksRefusal(stored, next)`**
    (`utils/datafileSaveChecks.js`, #1458, 1.11.591 / OTST_V2.0.275), never
    one check alone (a test scans the routes): the `{{` rule, then
    `datafileIdentifiers.js` (a scenario code is plain text, no
    `< > " ' \` &` or control character; a list id a whole number or a word
    of `[A-Za-z0-9_.:-]`), then `systemInfoParameters.js`. Each looks at what
    the save **adds**: a value the stored file holds stays saveable, so do
    not turn one into a whole-file rule. Refusals name a position
    (`scenario 4, its code`), never the value.
  - **`systemInfoParameters` holds `SYSTEM_INFO_KEYS` (`coachId`,
    `productId`) and nothing else**: each key becomes a variable of every
    run, so any other name could replace one of the run's own (its endpoint,
    its token, the loopback address). Three places: the save (an added key
    or value is a 400), the run's copy (`withListedSystemInfo()` in
    `runCalls.js`, first of the chain, with or without a framework; the
    stored file is not changed) and the collection
    (`setSystemInfoParameters()`, a WARNING for what it leaves out). The
    collection's list is pinned to the server's, and both to the variables
    the URLs of `01-System Infos Requests` read: **a new by-id request adds
    its key to both lists**. In `scenarioParser.js` the list is declared
    above `module.exports`, which names it (a `const` below it is a
    ReferenceError at load).
  - **The pages' escaper covers codes shown in words too**
    (`${esc(x.replaceAll('_',' '))}`): a list drawn from constants may also
    hold a value of the data file or the framework (a passenger's own
    category, the framework's overrule codes). `datafile-save-checks.test.js`
    refuses the unescaped form in `scenarios.js`. `frameworkCodesProblem()`
    holds the framework's overrule codes to words at its three writers;
    `companyEndpointChange()` and `refusedApiBase()` refuse `{{` in the OSDM
    endpoint.
  - Two test files cover the routes because `datafileMutationLimiter` allows
    a set number of writes per app instance: a test file that makes more gets
    429. **Since #1025 (1.11.429) it counts per user and company or provider**,
    60 per 15 minutes (`utils/datafileWriteLimit.js`, the address only without
    a user): a Test Manager setting up six providers ran out of the old 20 per
    address. Every data file writer shares it (save, upload, restore, delete,
    `PUT /reference`, `/reference/apply`, configuration import). Note that
    `ipKeyGenerator()` takes the IP string, not `(req, res)`.
- **An upload replaces the data file and nothing else; Download JSON is the
  stored file** (#549, v1.11.221). Rules that will bite:
  - **The upload's schema check is the collection's, not JSON Schema.**
    `utils/datafileSchema.js` re-states `validateDataFileJsonWithTemplate`
    (`library-bruno/validators.js`): type, enum, min/maxLength, required,
    `properties` only when `type` is the word `"object"`, `items` only when it
    is `"array"`, and its list of field names whose null passes. No AJV, no
    `minimum`: a stricter check would refuse files every run accepts.
    `tests/unit/datafile-schema.test.js` runs both over 3,000 broken variants
    of the sample files and fails on any disagreement, so change both or
    neither. It reads the schema from `COLLECTION_PATH` at each upload (the
    collection is refreshed without a restart), the repository copy as
    fallback; a test that needs the real schema sets `COLLECTION_PATH` to the
    repository's `Bruno_Collection`, because another test file briefly writes
    a stub schema into the shared dummy one.
  - **Uploaded bytes are stored as they are**, `knownDeviations` included, so
    a Test Manager's download uploaded again leaves the hash unchanged. Do not
    re-project or re-indent on upload.
  - **A download that is not the stored file carries a root marker**
    (`__oscarPersonalView` for a tester's view, `__oscarUnsavedEdits` for the
    page's working copy) and the upload refuses it (`NOT_THE_COMPANY_FILE` in
    `company.js`). A new export of a view or of unsaved state needs one too.
  - **One previous file per company**, `{slug}-datafile.previous.json`,
    encrypted, written only by an upload and a restore (never by Save &
    Apply: the next auto-save would replace it), before the live file. Restore
    swaps the two; delete removes both.
  - **The page never writes the framework or test data on upload.** Creating
    them from a file is `offerBuildFromUpload()`, asked, and only after a 404
    framework or a Test Data list with no train (`loadForEdit`, #534). Every
    upload test sends a schema-valid file: `tests/helpers/valid-datafile.js`.
  - A parser refusal is answered by `parseUpload` (400, or 413 for size); the
    global error handler only ever sees real errors.
  - **The JSON body parser's refusals are the client's too** (#725): the
    global handler answers `entity.parse.failed` 400 and `entity.too.large`
    413, each with its reason. Before, Test Config's Save & Apply with no data
    file loaded sent `null` and saw only "500: Internal Server Error";
    `saveDatafile()` now sends nothing when `state` is not an object.
  - **Copy scenarios shows its message where it is seen** (#727): `showMsg()`
    in `scenario-copy.js` scrolls the panel's note into view, and
    `hasUnsavedEdits()` only blocks a copy when a data file is loaded. Before,
    an edited page with no file could neither save nor copy, and the refusal
    sat screens above the Copy button. `scenario-copy-page.test.js` lifts both
    helpers out of the IIFE by text.
- **A data file is stored within a stated nesting and size** (#1717,
  1.11.675). The stored file is JSON indented by four spaces
  (`datafileWrite.js`): each value on a line of its own, behind four spaces
  per level. So what is stored depends on the nesting of what came in, not
  only on its size. `utils/datafileSize.js` (pure): `MAX_LEVELS`, 24 levels
  under the root (the data files in use have six), and `MAX_STORED_CHARS`,
  20 MB of stored text (four times the largest body a writer receives; the
  files in use are stored as 1.5 to 2 times their compact text).
  `storedSize()` counts both without building the text, without recursion,
  one frame a level, and stops at the first bound passed.
  `datafile-size.test.js` holds its count to
  `JSON.stringify(value, null, 4).length` on 3,000 drawn values and on every
  data file of the repository.
  - **It is a rule on the file to store, not on what a save adds**, unlike
    the three other save checks: `saveChecksRefusal()` calls
    `sizeRefusal(next)` first, whatever the stored file holds. The 400 names
    the bound and nothing of the file.
  - **`writeDatafile()` holds the same rule** (`DatafileSizeError`, before
    the projection is put in and the text is made), so a caller that left
    the checks out writes nothing. The configuration import looks before its
    own indenting (`datafilePartRefusal()` in `company.js`), and
    `reprojectDatafile()` leaves a stored file past its bounds as it is.
  - **A new place that makes the indented text of a data file calls
    `sizeProblem()` first.**
  - **A known deviation's text carries no `{{`.** `knownDeviations` is the
    one key the `{{` rule does not read, and a run reads the whole file as a
    template. `buildProjection()` breaks up `{{` and `}}` in `step` and
    `note` (`plain()`: a space after every brace followed by its like), and
    the run's copy passes the stored list through `plainDeviations()`
    (`withPlainKnownDeviations()` in `runCalls.js`), since an upload stores the
    file's own list as it is. The stored file is not changed, and a file
    holding no `{{` at all is not parsed there.
  - **A test app made by `buildAppWithRoute()` reads a JSON body of 100 KB
    at most** (its own `express.json()`): a save larger than that is sent to
    the server itself, loaded by `loadServer()` and closed by
    `closeLoadedServers()` in `afterAll` (`company-datafile-size.test.js`).
- **`mergeTesterSave()` is split by stage** (#1408, 1.11.576; M2, seventh
  and last function). `storedByOwner()`, `sortSentScenarios()` (the tester's
  own scenarios as they will be stored, the codes renamed, the read-only ones
  sent changed), `placedScenarios()`, then one `mergedList()` per resource
  list, with `ownEntries()` for the links of the tester's scenarios and
  `shareOrFork()` for a link to an entry that is not theirs (rules J and L,
  the copy-on-write). **A new rule of the merge goes in its stage**; the
  lettered tests of `datafile-ownership.test.js` still name the rules.
  **How it was proved**: a pure function needs no recorder. `trace-merge.js`
  loads the old and the new module (they require nothing), draws a stored
  file and a save from a case number (the tester's view echoed back and
  edited, as the editor does it), and compares what each answers or throws
  and the two inputs after the call: 200,000 cases, then one fault at a time
  in the new functions. **A fault that makes a loop endless hangs a Jest
  run** (Jest cannot stop a test that never gives the hand back, and four
  such faults held its four workers): the trace campaign runs each fault in
  a process it can stop and writes which did not end, and
  `mutate-jest-file.js` leaves those out. The faults showed five places the
  62 tests let through (a first save's resource lists among them): five
  tests were added. **The seven functions of M2 are split**; what the
  lint's records still hold are functions M2 did not name.
