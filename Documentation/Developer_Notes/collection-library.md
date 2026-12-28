# How the collection's library is written

What holds for every module of `Bruno_Collection/library-bruno/` and every request file: the look at a provider's answer and what stops a run, a run's secret, W3C Trace Context, the masking of credential headers in the three reports, how a module reaches another, and the stage functions of the scenario parser (`scenarioParser.js`) and of the booking checks (`bookings.js`).

- **W3C Trace Context on every OSDM request** (#1070, 1.11.449 /
  OTST_V2.0.244). OSDM declares `traceparent` / `tracestate` on every
  operation. **One trace per sale** (maintainer): each send of `01. POST Get
  Offer` starts one (`isFlowStart()`), every later request carries it with a
  parent-id of its own; a request with no sale open starts its own; token
  requests get none. `library-bruno/traceContext.js`: `applyTraceContext()`
  in the collection's before-request, after the dedicated headers, which it
  replaces (one warning a run); **every `bru.sendRequest` to the provider
  wraps its headers in `withTrace()`** (`trace-context.test.js` scans for
  it; it never throws and logs nothing, and a test pinning such a request's
  exact headers must expect its `traceparent`). The module logs through the
  global `validationLogger` when one is set: requiring `displays.js` replaces
  a test's own logger. The flow is `__traceUuid`, cleared in the /versions list only, **never
  in the parser's or the sub-run's reset**: those run inside 01's own script,
  after the collection-level script started the new trace. Test Framework
  `traceContext: { send, sampled, tracestate }` (absent = sampled, no
  tracestate); the tracestate template takes `{{traceId}}`, `{{uuid}}`,
  `{{parentId}}` only, checked against W3C's grammar by
  `traceContextProblem()` at the three framework writers
  (`public/js/trace-context.js`, shared by page, server and tests). The runner
  writes `runSettingsOf()` as `__traceContext`, the template already parsed:
  **no `{{` may reach Bruno**. The server's own calls add
  `withTraceHeaders(headers, traceSettingsFor(companyId))` at each fetch (a
  trace per request). The trace start line uses 🔗: 🧭 is the runner's
  offer-option report marker.
- **A request a script sends carries what the request files' requests
  carry** (#1624 part A, OTST_V2.0.291). `providerHeaders(getVar, { body,
  extra })` (`requestHeaders.js`) gives `Content-Type` with the version
  (`body`), `Accept`, the token when one is set, the Requestor rule (#692),
  the subscription key and the dedicated headers (`accessHeaders()`, the
  collection's before-request's own), the scenario's simulator faults and the
  call's own (`extra`: `Idempotency-Key`); a later header replaces an
  earlier one of the same name whatever its case. **Every `bru.sendRequest`
  to the provider takes its headers from it**, inside `withTrace()`
  (`bruno-request-headers.test.js` scans for it). With no token set, the
  collection's before-request drops the request files' `Authorization:
  Bearer {{access_token}}` (`dropUnsetAuthorization()`, before the
  dedicated headers, so one named Authorization stays; an INFO line once a
  run): Bruno sent the template as text.
- **An answer is looked at before anything reads it, and what is kept of a
  run names no secret** (#1467, 1.11.595 / OTST_V2.0.276).
  - **Bruno runs a request's own after-response script before the
    collection's** (its default "sandwich" order; `scripts.flow: sequential`
    would reverse it for everything, which the collection's script does not
    allow), and a script that throws ends them all. So **the first line of
    every request file's after-response script is**
    `if (require(bru.getEnvVar("library_base") + "answerThreats.js").answerRefused(res, req)) return;`
    (`bruno-request-files.test.js` fails without it; `bruno-answer-refused.test.js`
    runs each real script with a hostile answer). The collection's own look
    (`checkAnswerThreats`) stays first in its script, and does not repeat a
    refusal (`__answerRefusedAt`). A new request file starts with that line.
  - On a refused answer the step's own checks are not made: the three
    `SIM_FAULT_ATTACK_*` scenarios have fewer checks, one failed each.
  - **The look reads what a script reads** (#1560, OTST_V2.0.283;
    collection only, the server's three kinds unchanged).
    - `stringsOf()` is the text of a body or of headers: every key and
      string, as they are (nothing escaped), in the answer's order, each
      apart from the next as in JSON text, by a loop with a stack and a seen
      set. **Never `JSON.stringify` there**: the look reads the strings as a
      script reads them, whatever the depth of the value. Bytes are read as
      UTF-8 text.
    - `lookAtBody()` also reads what each string decodes to as JSON, four
      levels from the body at most (`MAX_DECODINGS`; every string since
      #1614, OTST_V2.0.290, a text body alone before): the engine decodes
      an answer once, and a script decodes a text once more, whether a text
      answer to a request it sent or a value it kept and reads back
      (`parseEnvJson()`, `fromEnv()`). Only a text that starts and ends as
      the JSON of an object, a list or a string is given to the decoder
      (`readsAsJson()`): any other costs no decoding. **A loop over the
      values of one level, then of the next: no function of the look calls
      itself**, and a level holds no more text than the answer. Measured:
      about 3 µs for a string that reads as JSON and is not; an honest wide
      answer, 81 ms where 67.
    - Template text is looked for in every header's name and value. **Markup
      is looked for in the body only**: a `Link` header holds angle
      brackets, and a false positive suspends a provider's endpoint.
    - **A tag is its first `MAX_TAG` characters at most, and its `>` is
      looked for there only** (#1718, OTST_V2.0.296; `tagAt()`). A tag ends
      at its `>`, at the next `<` or after `MAX_TAG` characters, whichever
      comes first, so every character of a text is read a fixed number of
      times, whatever the text holds. **A search made at each `<` stays
      within the tag**: one that goes on to the end of the text is made once
      per `<`. `bruno-answer-threats.test.js` counts the characters the look
      passes over in its searches and copies (through `String.prototype`,
      put back before any `expect`) on nine shapes of text at three sizes,
      and holds the function to the one of before
      (`tests/helpers/script-reason-reference.js`) on 30,000 drawn texts.
      **A test of "linear" counts the work done**; a clock beside it is a
      second opinion, and fails on a loaded machine first.
    - **An answer that cannot be read, or a look that fails, is refused**
      (kind `template`, "the answer could not be read"). `threatOf()`
      throws when the look fails; the three callers go through
      `threatOrNotRead()`. No answer at all is not a refusal. So **the look
      must not throw on any form an engine gives**: a new form is a test
      first.
    - **The collection's after-response quotes nothing of a refused answer**
      (`_answerRefused`, true until a look found nothing): H1 says "not
      quoted", H2 is not made. A new check there that quotes the answer does
      the same.
    - The parameter check's probes get `stopOnScriptAnswer()` like every
      request sent from a script. That request is on no scenario's path: its
      script is run by `bruno-answer-refused.test.js`, as the collection's
      own after-response is (up to `// ── #736`).
    - **A change to the look is proved twice**: the replay (no difference on
      the 221 `_38` scenarios), and faults, one at a time in the new code,
      each in a copy of the tree and a Jest process of its own, unchanged
      copies as a control (the tests that name the module:
      `bruno-answer-threats`, `bruno-answer-refused`,
      `bruno-request-files`, `trace-context`).
  - **The offer of a sale is kept as the object it is, by `keepOffer()`
    alone** (#1614, OTST_V2.0.290; `envUtils.js`). The later steps read
    `offer` back through helpers that decode a text, so what is kept is the
    value the answer held and the look saw: a JSON object, or nothing (it
    throws, and says what the value is, never what it holds). The three
    steps that choose an offer go through it (`offers.js`, `fares.js`,
    `directBooking.js`), and an entry of `offers[]` that is not an object
    makes the envelope malformed ("Offers found in response" fails).
    `bruno-kept-values.test.js` fails for another writer of `offer` or
    `offerId`. Of the 105 names the library reads back decoded, `offer` was
    the only value of an answer kept as it came. **A new value of an answer
    that a later step reads decoded is kept through one function that says
    what it must be.**
  - **A token and a credential are text**: `resolveAccessToken()` refuses a
    token holding `{{`; `credentialsInput.js` refuses it in every field but
    the custom token request (the server fills that one in); the runner
    refuses a run on such a stored value (`refusedTesterValues()`).
  - **Lines and checks are kept masked**: `worker/runLineSecrets.js` holds a
    run's access token (renewed ones too), subscription key, extra credential
    and run secret while it goes on (`holdRunSecrets()` in `processEnvOf()`,
    forgotten in `executeRun()`'s `finally`); `logEvent()` and `storeCheck()`
    mask them. A new value handed to a run's processes is held there too.
  - **A company's dedicated headers are masked in what is kept**, by name and
    by value: `runDedicatedHeaders()` (`structureResults.js`), and in the
    reports `reportGenerator.js` (`_dedicatedHeaders()`, from `__extraHeaders`)
    which notes the names in its capture (`meta.maskedHeaders`) for
    `mergeReport.js`, a process without the run's variables.
  - **The results file is masked before it is kept** (#1642, 1.11.660).
    Bruno's own JSON results (the artifact `json_results`, the `.json` of
    a batch's archive) mask only Bruno's list of header names: the
    subscription key was kept in clear. `reports/redactResults.js` masks
    the file's bytes before `storeArtifact()`, in both modes
    (`maskedResults()` in `runner.js`, for `mergeAndStoreResults()` and
    `linkUploadedResult()`): the Report Builder's names and the company's
    dedicated names in each `headers` object, and by value the run's held
    values and `secretsOfRun()`'s wherever they are written in a text. A
    file it cannot mask is not kept. **A new copy of a run's file that is
    kept or handed out is masked the same way.** The Report Builder reads
    the file back with the same rows: `redactHeaders()` keeps a value
    masked already (`maskedAlready()`). Files kept before 1.11.660 are not
    rewritten (the maintainer's choice, 2026-12-19): they keep the key until
    their run is deleted, and testers were told to change it.
  - To regenerate a few sections of *Checks by scenario* from a partial
    recording, take their head from `describeRecording()` and keep their
    distinctive checks (counted over every scenario).
  - **A heredoc in a Bash command halves doubled backslashes**, and a command
    over about 8 KB fails to parse: write regular expressions with care in
    test files made that way (or compare plain strings).
- **A run's secret works from the run only; an answer meant to attack OSCAR
  stops the run** (1.11.458 / OTST_V2.0.249, 1.11.460 / OTST_V2.0.250).
  `fromThisMachine()` (`runCalls.js`): the two loopback routes take
  `X-OSCAR-Run-Secret` only from 127.0.0.1 / ::1 with no forwarding header.
  `library-bruno/answerThreats.js`, first in the collection's after-response,
  refuses an answer holding `{{` (Bruno would fill it in with its variables,
  the data file and `process.env` included, in the next request), markup
  meant to run in a browser, or a redirect to a loopback / private address:
  one failed check, one `[INTRUSION] tag=<tag> kind=<kind> step=<request>
  [ERROR] …` line, `stopExecution()`. **The tag is the run's own**
  (1.11.478): the runner writes a random `__intrusionTag` in the environment
  file, and `onIntrusionLine()` acts only on a line carrying it, so a
  scenario's name or an answer that prints the mark changes nothing. Checks use `.to.equal(true)`, never a getter
  (Sonar S905). The runner hands that line to `utils/intrusion.js`
  `onIntrusionLine()`: a `security_event` (migration 47, never the answer),
  the endpoint suspended (`companies.endpoint_suspended_at`; `POST /v1/runs`
  409, a queued run refused) until a Test Manager resumes it or saves another
  endpoint, the company's cached tokens dropped, an audit line, an e-mail to
  the administrators. Simulator faults `attack.*` and their `SIM_FAULT_ATTACK_*`
  scenarios prove it end to end.
  **A script-sent request's answer gets the same look** (1.11.475 /
  OTST_V2.0.253, `stopOnScriptAnswer()`): a new `bru.sendRequest` to the
  provider calls it on its answer and uses nothing when it answers a threat.
- **A credential header is masked alike in three places, and a test holds
  them together** (M5 of the #221 review, OTST_V2.0.286). The server's
  `reports/structureResults.js` (the Report Builder), the collection's
  `reportGenerator.js` (the report of the run, in Bruno's sandbox) and
  `mergeReport.js` (the merged report, a script of its own) cannot share a
  module. `credential-masking-parity.test.js` lifts the list of names, the
  marker and the function from each file's text and asks that they answer
  alike; it runs the real `mergeReport.js` in a folder of a moment, and
  fails on a fourth copy. **Change the three, or none.** Until then the
  merged report did not name `Requestor` and showed it another way.
  `mergeReport.js` masks by name only: its process holds none of the run's
  values. `worker/runLineSecrets.js` masks a run's log lines, another form
  on purpose. The results file is masked with the server's list and
  function, which `reports/redactResults.js` imports: not a fourth copy
  (#1642). **A request Bruno skipped is in its report with the headers
  its file declares**, templates as written (`Requestor: {{requestor}}`):
  the raw runs of a replay hold 84 such headers, none of them sent.
- **`parseScenarioData()` is split by stage** (#1388, OTST_V2.0.269; M2 of
  the #221 review, one function a PR). `scenarioToRun()` chooses the
  scenario, `loadScenario()` calls one function per stage **in the order of
  the old function**: a stage reads what an earlier one set (the expired-flow
  queue reads the switches and the booking-flow actions; the exchange trip and
  the passengers read `__travelDay`). A new scenario field goes in its
  stage's function: a switch is `flagText(scenario.x)`, an optional value
  `filledOrNull()`, a word with a default `wordOr()`, so it adds no path.
  **How a split of a library function is proved** (scratch scripts, not in
  the repository):
  - the new file is assembled by a script from the old file's line ranges, so
    moved code is never typed again, and the tokens of each moved range are
    compared (espree, comments included);
  - a harness runs the old and the new function in a process each, with a
    recording `bru`, a fixed `Date` and `crypto.randomUUID`, on every
    scenario of every data file, the ways of choosing a scenario and seeded
    variants, and compares the SHA-256 of all it does (reads, sets, removals,
    log lines, checks, return or throw, the data file after);
  - `NODE_V8_COVERAGE` says which new lines the cases never ran (cases were
    added until none), and one fault at a time in the new code says what the
    comparison does not see;
  - then the replay, which compares checks and warnings only.
  The harness' own generator must tolerate what its earlier changes left (a
  list made a string): pass a change over, never crash. **Jest, a replay and
  such a run together overload this PC**: a replay scenario went from 9 to
  49 s; run them one after the other.
- **`postCreateBookingResponse()` is split by stage** (#1407,
  OTST_V2.0.270; M2, sixth function). It reads as the list of its stages,
  **in the order of before**: the booking itself, the passengers' ids, the
  confirmation deadline, the information asked for, the first booked offer,
  the price members, the price change and the provisional price, the booked
  parts, the fulfilments, the number of passengers. A new check of a booking
  goes in its stage's function, or in a new stage called from the list.
  `listFromEnv()` / `objectFromEnv()` read a variable of the run as a list
  or an object (`[]` / `{}` when it is not set or does not read): use them,
  not a bare `JSON.parse`. **How it was proved** (the #1388 method, scratch
  scripts): `trace-bookings.js` runs the old and the new function with a
  recording `bru`, a fixed clock and chai's own `expect`, on **the bookings a
  simulator replay recorded** (the raw runs hold every answer: the offer
  chosen is the one the booking request names) and on seeded variants of
  them. **A variable the function does not set is answered from a pool by the
  case and the variable's name alone**, so both versions get the same value
  whatever the order of their reads; a pool of odd values for a variable a
  called function reads (`"1"` for a list) cut half the cases short at the
  first stage, so each variable read was given a pool of plausible values.
  **The runs kept from an earlier replay were a fares replay** (no booked
  part in 84 of 94): the comparison passed and proved little; look at what
  the base cases hold (`look-parts.js`) before trusting them.
  `replay-chunks.js` keeps each chunk's raw runs with
  `REPLAY_KEEP_RUNS=<folder>` (`record` clears its own at each call). The
  two replays (before on a tree of `main`, after on the branch) can run at
  the same time on one simulator: 6 minutes a chunk of 30 each; Jest or a
  fault campaign beside them doubles a scenario's time. **The library reads
  and writes its two report variables whole at each log line**: a recording
  `bru` that keeps them made a 289-fault campaign three hours; answered
  empty there (`TRACE_LIGHT=1`), 13 s a run. **A test may read the order of
  two lines of a module's text** (`bruno-booking-trip.test.js`' wiring test
  did, and failed on the split): run every test file that names the module,
  not only its own. `mutate-jest-file.js` tries the trace campaign's faults
  against a Jest file (a copy of module and test per fault, one Jest run).
- **The checks of one after-sales condition are `checkAfterSalesCondition()`,
  for the three kinds of offer part** (#1728, OTST_V2.0.299).
  `validateAdmissions()`, `validateReservations()` and
  `validateAncillaries()` each held the same 45 lines; each now calls the one
  function of `offers.js`, inside the part's own check, so an expectation
  that fails there fails that check as before. It takes the sum of the fees
  counted so far, which each validator reads from the run's variables, and
  returns it: the fee of a condition of the scenario's own after-sales kind
  is added and kept in the run's variables. **A new check of an after-sales
  condition goes in that function**, once for the three. **How it was
  proved** (the #1388 method, scratch scripts): `trace.js` loads the
  `offers.js` of the old and of the new tree with a recording `bru`, a fixed
  clock and chai's own `expect`, and runs the four part validators in the
  step's order on **the offers a simulator replay received** (the raw runs
  of the 224 `_38` scenarios hold 815 distinct ones) and on seeded variants
  of them. **The simulator's offers hold few after-sales conditions, no
  place and one form of requested information**: the variants add them
  (fees, dates, places, the simulator's real requested-information
  expressions, an admission naming an ancillary), or most of the validators'
  lines are never run. **An expectation outside `test()` shows by its
  message, and only when it fails**: a value that fails it must be among the
  cases (a date given as a number), or a fault in that line is not seen.
  `bruno-offer-parts.test.js` runs every line of the four validators; the
  whole suite ran 291 of their 726 before it.
- **The checks of an offer's parts are `offerParts.js` and an offer's
  flexibility is `offerFlexibility.js`; `offers.js` still exports both**
  (#1728, OTST_V2.0.300). `validateOfferParts()`, `validateAdmissions()`,
  `validateReservations()` and `validateAncillaries()`, with
  `checkAfterSalesCondition()` and their helpers, moved as they were.
  `deriveOfferFlexibilityFromProducts()` and `offerFlexibility()` have a
  module of their own because the choice of an offer (`offers.js`) and the
  check of the summary against the products (`offerParts.js`) both read
  them, and neither of those two modules requires the other for it.
  `offers.js` requires the two modules and keeps the six names in its
  exports: a step's script, the names `offers.js` puts on the global object
  and the tests find them where they were. **A new check of a part goes in
  `offerParts.js`; what chooses an offer stays in `offers.js`.**
  `offerParts.js` takes what it uses from the modules that define it and
  requires `displays.js` for the logger. **A name the moved code no longer
  required was still found in the comparison of traces**, on the global
  object, where `offers.js` and the modules it loads leave their names: only
  a load without `offers.js` shows such a miss, and
  `bruno-offer-parts-alone.test.js` loads each of the two modules that way.
  **The lint's record follows the functions over a limit to the new file by
  hand** (9 and 1 left for `offers.js`, 3 and 5 for `offerParts.js`): the
  baseline script prunes a count, it does not move one, and the totals of
  `lint-config.test.js` do not change. Proved as the step before it, on the
  same offers and the same replay.
- **A library module takes what it uses from the module that defines it;
  one name is still read from the global object** (M6 of the #221
  review, OTST_V2.0.287: 3 names, from 32; OTST_V2.0.288: 2;
  OTST_V2.0.289: 1).
  - **A step's script has a global object of its own.** A name a module
    wrote there (`Object.assign(globalThis, module.exports)`) is present
    only where that script, or a module it loads, loaded the module. Read on the
    real engine (OTST_V2.0.287): `checkWarningsAndProblems` was there at 02,
    whose script loads `offers.js`, and not at 05, a few requests later in
    the same run.
  - **So a call behind `typeof name === 'function'` is a call that is not
    made, without a word, wherever the module is not loaded.** Never write
    one: require the module. From a module that requires nothing (`model.js`,
    `displays.js`), at the top, by destructuring. From any other, at the
    call (`require('./x.js').fn()`), the library's own form: two modules
    that require each other hand each other an unfinished `exports` at load,
    since each sets `module.exports = {…}` after its first requires.
  - **The one left**, with its reason in `eslint.library.config.js`:
    `validationLogger` (the unit tests put their own on the global object).
  - **The look at an answer's `warnings` and `problems` is asked from
    `offers.js`** since OTST_V2.0.288, in `postCreateBookingResponse()`,
    `postPatchRefundOfferResponse()` and
    `postPatchExchangeOperationsResponse()`: at every booking read (02, 05,
    07, 12 to 17), at the refund offer steps (10, 11, 13) and at the
    exchange operation steps (11, 12); since OTST_V2.0.289 where the
    exchange offers are asked too (10, `postPatchExchangeOffersResponse()`).
    Until then it was made at the offer steps and at 02 only. One check per list that is not empty, and per
    step; none for an answer that carries neither, so no number of checks
    moved on the simulator. It logs through the global object's logger: a
    unit test that loads one of those three modules with `displays.js`
    mocked sets `global.validationLogger` itself.
  - **The fulfilments a refund offer or an exchange offer lists are looked
    at by `offerFulfillments.js`** (OTST_V2.0.289, server 1.11.621; the
    maintainer's decision of 2026-12-12: made after sorting, each line
    saying what it rests on, for a person to judge). At the refund's 10, 11,
    13 and the exchange's 10, 11, 12. Until then `refunds.js` and
    `exchanges.js` called `validateFulfillments` behind `typeof`, a call
    that was never made there.
    - **A failed check** for what OSDM requires of every Fulfillment (`id`,
      `status`, `bookingRef`, `createdOn`: the same from OSDM 3.5 to 3.12),
      for a status outside OSDM's closed list (`OSDM_FULFILLMENT_STATUSES`
      in `osdmEnums.js`, the one copy: `bookings.js` reads it too) and for
      a booking part named that the booking does not hold.
    - **A WARNING line** for what OSDM leaves open: a fulfilment of another
      booking (its parts are then not compared), a status other than the
      step's, no booking part named (not said of a fare sale, OSDM#1699), a
      `createdOn` that does not read as a date or lies after OSCAR's clock.
      **Each line ends with what it rests on** (`WHY` in the module): a new
      finding there gets its words, and a failure says "a failure", a
      warning "a warning, for a person to read".
    - One check per rule and offer, never one per fulfilment (the fulfilments
      are named in the message: five, then a count); a defect is said once
      (a status that is not text is the required members' finding).
    - **The parts of the booking it compares with** are those of the booking
      as it was read (`admissionReservationAncillaryBookingPartsIds`), those
      the confirmation's fulfilments named (`__confirmedFulfillments`:
      OSCAR keeps no fee id, and a BookingPartReference may name a fee) and,
      for an exchange, those the offer itself brings (`partIdsOfOffer()`).
      None known: nothing is compared, and a DEBUG line says so.
    - **It writes nothing.** `validateFulfillments` is for a booking's own
      fulfilments: it rewrites `fulfillmentIds`, from which the next refund
      or exchange request is built, and it reads documents neither offer
      has in OSDM. Do not call it on an offer's fulfilments.
    - On the simulator: 642 more checks over 50 of the 242 replayed
      scenarios (three per offer and step), all passed, no warning and no
      failed check moved; 31 of the catalogue's `checks` moved. The WARNING
      and FAIL paths were read on the real engine with a scratch copy whose
      simulator gives defective fulfilments in its refund offers (the probe
      method below, on the simulator's side: `held` in its `refunds.js`).
      **It has never read a real provider's refund or exchange offer**: its
      first runs there are to be read with that in mind.
    - **A change of check names regenerates three things** from one
      recording: the catalogue's `checks` (`replay.js catalogue` says which),
      *Checks by scenario* (`describe`) and the server's
      `simulator-checks.json` (a server version). The two last are made from
      253 scenarios: the 242 of the replay and the 11 `_36` / `_37` ones of
      alpha and beta. **Put the recording in the committed page's order of
      scenarios before `describe`**, or every section of the page moves.
  - **A name taken from a module is one it exports**:
    `bruno-shared-names.test.js` reads every `const { a, b } = require(…)`
    of the library and of the request files against the module's exports.
    A name it does not export is `undefined` until the step that calls it.
  - **To know whether a name is there at a step**, ask the engine: a copy of
    the tree with `test('PROBE <site>:' + typeof name, () => {})` before the
    call, a handful of scenarios through the replay, and the recording lists
    each probe under its step. Do not infer it from reading: a module loads
    others, at its top or at a call.
- **A request a script routes to is a request that exists** (#221 review, C4;
  `bruno-routing-targets.test.js`). `bru.runner.setNextRequest(name)` finds a
  request by its `info.name`. Bruno takes a name no request carries without a
  word and goes on to the next request of the folder, so a step renamed, or a
  name mistyped, makes a branch that silently never runs (it happened once:
  the comment in `02. POST Create Booking.yml` tells it). The test reads every
  request file, the collection's own scripts and every module of the library:
  - a name given to `setNextRequest` as a literal is a request's name;
  - so is a string written like one (two digits, a letter at most, a dot, a
    space, a capital) on a line of code: that is how a function returns a
    name, a ternary chooses one and a step compares itself with one. A
    request's name followed by ` (…)` is a label for a log line. A line that
    is a comment is not read;
  - two requests never share a name.

  **A request renamed is renamed in every script that names it**: the test
  says where. A name built at run time (a variable, a template with a value in
  it) is not seen by it.

- **A request sent from a script names its options as the engine reads
  them: `headers`, a name → value object, and `data`** (#1614,
  OTST_V2.0.290; `bruno-script-requests.test.js`). The pinned CLI hands
  `bru.sendRequest()`'s options to its HTTP client as they are written: an
  option under another name (`header`, `body`), or headers written as a list
  of `{ key, value }`, is not read, without a word. The test reads every
  `bru.sendRequest` call of the request files and of the library, and fails
  for an option outside `url`, `method`, `headers`, `data`, `proxy`,
  `maxRedirects` and `timeout`, for a call without a `url` and a `method`,
  and for one that follows a redirect. `req.getHeaders()` gives a plain
  object in that engine, not a list: the offer step's authorization check
  reads both forms and leaves out a header whose variable is not set (#692).
  Its answer gets `stopOnScriptAnswer()` before its status is read, as every
  request sent from a script. The engine gives an answer that is not 2xx as
  an error: a branch that reads such a status in the callback's answer is not
  reached. **A request sent from a script is proved by what the provider
  receives** (a local provider that records it), not by a script that ends
  without an error.
