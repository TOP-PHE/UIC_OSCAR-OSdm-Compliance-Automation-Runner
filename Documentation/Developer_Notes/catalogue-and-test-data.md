# The scenario catalogue, configurations and Test Data

Reference scenarios and how a copy is placed on a company's Test Data; a full configuration in one file; a provider's checklist import; the stop-place lookup, Find journeys, Discover timetable and the calendars of a trip. Code: `Oscar_Server/src/utils/scenarioCatalogue.js`, `catalogueMatch.js`, `configurationBundle.js`, `checklistConfiguration.js` and `tripCalendar.js`, `Oscar_Server/public/js/journey-planner.js`, `Oscar_Server/src/services/timetable-discovery.js`.

- **Stop-place lookup via a cached OSDM `GET /places` bulk download** (#450,
  2026-07-01). `places_cache` (one row/company, plaintext JSON — places are
  public reference data, not credentials) is populated on demand by
  `POST /v1/company/places/refresh` (test_manager only), which pages the
  vendor's `/places` endpoint via a new shared `utils/osdm-client.js`
  (`osdmGet` + `buildTesterHeaders`, factored out of the pre-existing
  discover-timetable vendor-call pattern in `company-test-resources.js`).
  `GET /v1/company/places?q=` does server-side ranked full-text filtering
  (name-prefix first). The scenario editor's `attachPlaceAutocomplete()`
  (lazily wired via a single delegated `focusin` listener on
  `[data-place-lookup]`) drives a typeahead on every origin/destination URN
  field — selecting fills the field with the place's URN; manual typing
  still always works, this is a pure assist. **Train Details takes any URN**
  as stations and operator (#1116, `isUrnRef()` in `scenarios.js`): OSDM's
  `StopPlaceRef` and `CompanyRef` are plain strings, and providers use
  schemes of their own (`urn:x_cze:cisjr:…`, `urn:x_bileto:code:…`).
- **A full configuration is the data file, the Test Framework and the Test
  Data in one file** (#810, 1.11.322). `utils/configurationBundle.js` (pure)
  builds and reads it (root `__oscarConfiguration: { format: 1 }`, which the
  data-file upload refuses through `NOT_THE_COMPANY_FILE`) and plans the Test
  Data (`planTestData()`: `add` skips an entry whose data the target holds,
  compared with `canonical()`; `replace` removes TRAIN and JOURNEY first).
  Routes in `company.js`: `GET /configuration/download`, `POST
  /configuration/import` (Test Manager, `uploadPolicy`, field
  `configuration`, choices as form fields, none guessed). **Only journeys name
  other resources** (`legs[].trainResourceId`): the data file holds copies of
  train values, so new ids are remapped in journeys and nowhere else; a new
  field that stores a resource id must be added to the remap. The data file
  goes through the upload's checks and `storeUpload()` with `undoable` (a
  snapshot of the two files and the company row), then the framework and Test
  Data in one `db.transaction`; a failed transaction calls the undo. The route
  calls `db.transaction` through the module so a test can make it fail. Values
  deeper than `MAX_DEPTH` are refused before anything recursive runs. The
  datafile part is stored re-indented (4 spaces), not as the source's bytes.
- **A provider's filled checklist sets up its Test Framework and Test Data**
  (#862, PR 1 = 1.11.346). `checklist_import` (migration 40) keeps every
  import: answers encrypted (never `api.*` / `meta.*`, as #827), file name,
  sha256, date, status waiting / applied / discarded; the file is not kept.
  Routes `company-checklist.js` (`/v1/company/checklists`, Test Manager,
  X-Provider-Id). **An import changes nothing**: the preview
  (`utils/checklistConfiguration.js`, pure) is set against the last applied
  import (else the AI analysis's `provider_checklist`), and the apply must
  carry its `hash` (`previewHash()`: import id, proposed framework, Test Data
  plan and rows), 409 with the new preview when anything moved. Framework =
  the current one with each answered question over it
  (`frameworkFromChecklist(answers, { base, unplaced })`, the #838 rules;
  unknown questions go to `unplaced` instead of throwing, which the
  simulator's generator still does). Test Data: a train per route of each
  `svc<n>` sheet, a journey per `jrn.<combo>` sold, planned by
  `planTestData` (add / replace). Station codes of 7 or 8 digits; times get
  the offset of the station's zone (`utils/stationZones.js`, the
  collection's table pinned by `checklist-configuration.test.js`), only for
  7-digit codes as the collection does. `storeFramework` / `storeTestData`
  live in `api/helpers/configurationStore.js` now (shared with #810/#838).
  The apply also writes `provider_checklist`. **PR 2 (1.11.349): the
  catalogue's scenarios.** `utils/checklistScenarios.js` (pure)
  `scenarioPlan()`: the entries the new framework declares everything for
  (`catalogueFor`, `missing` empty), not already in the data file by code,
  adapted (`adaptCatalogueDatafile`) and placed by `suggestTrip()`; a trip
  of several legs with no journey of as many legs, or no train at all, leaves
  its scenario out (`noJourney`, `noTestData`). The preview plans on the Test
  Data *after* the apply (`testDataAfter()`, ids `new-N`), and its hash covers
  the plan and the choice (`scenarios=copy|none`, default copy). The apply
  plans again on the stored rows and copies with `applyCopy()` under
  `withDatafileLock`, after the framework/Test Data transaction: a failed
  copy leaves them applied and answers `scenarios.error`. The reading half of
  Copy scenarios (catalogue, data file, `testDataChoices`) is
  `api/helpers/catalogueSource.js`, shared by both routes. **Ids in OSCAR are UUIDs** (`crypto.randomUUID()`): a page that
  validates an id read from an answer before putting it in a request address
  (Sonar's taint rules S8476/S5696) checks for a UUID (`checklistIdOf()`,
  `resourceIdOf()`), never `Number()`. #864 and #866 shipped a number check
  and their buttons sent nothing (#868); test such a function with a real id.
  **How an answer is read** is `utils/checklistReading.js` over
  `utils/urnText.js` (#1777, 1.11.701): `urnsIn()` cuts a URN at a space, a
  comma or a semicolon, then drops what the sentence puts after it
  (`trimmedUrn()`: a full stop, a quotation mark, a closing bracket without its
  opening one in the URN). A new answer holding a URN goes through `urnsIn()`.
  `isOddRicsCode()` is a note of the preview, never a refusal. **The reading of
  before is kept as `FORMER_READING`, for recognising only** (next lines):
  change `READING` again and the one it replaces joins it.
  **A corrected checklist corrects** (#1778, `utils/checklistCorrections.js`,
  pure). "Add" compared to the letter, so a corrected train was added beside
  the wrong one, which stayed first and took the scenarios copied next. Now the
  Test Data of the last 20 checklists *applied* is made again from their
  stored answers, in both readings (`earlierTestData()`): a stored set equal
  to one of them, which the new checklist gives otherwise on the same route
  (`twinsOf()`: same sheet, else the only one left on the route), is updated **in place** (its id stays, so
  do the journeys on it), or removed when the corrected one is already there
  (its journeys' legs move). Never touched: a set changed by hand (equal to
  none), a route the new checklist does not give (two checklists may be a
  union), a set whose service a hand-made journey still needs (`left`).
  Sets are compared by `trainKey()`: without `offerProbe` (OSCAR's own, else
  a re-import after a probe doubles every set), and with a time's offset left
  out when it is one of the station's two of the year. `planTestData()` takes
  that key as `keyOf`; #810 and #838 keep the default. **Trips hold a copy of
  a train's values** (#787): `tripCorrections()` corrects a block to which
  applying the earlier train changes nothing, in the exchange's trip too
  (`refSlots()`), and takes away what the earlier one gave and the new one does
  not (`movedBlock()`: `applyTrainService()` leaves what a train does not name). Choices `corrections` (replace | keep) and `trips` (correct |
  keep) are in the preview, the apply and the hash. Order of an apply:
  framework and Test Data in one transaction, the trips, the scenarios; each of
  the last two says its own `error`. The scenarios copied go on the checklist's
  own sets first (`checklistFirst()`).
  **What was read is shown** (#1779): `described()` gives a set its operator and
  trains, `scenarios.copy[].on` the train or journey of each scenario; the
  box's *Trains of the Test Data* reads `GET /test-resources` and calls the
  existing `POST /test-resources/reprobe-offers` on a click only, never at the
  import (it needs the endpoint and a token, and asks a real provider).
- **The scenario catalogue is the simulator's scenarios under generic codes**
  (#612, 1.11.237). `scenario_catalogue.json` holds no scenario data: each
  entry names a `SIM_…` scenario of `simulator_datafile.json` (`source`), says
  what it tests (`purpose`), how many checks it gave in the replay (`checks`)
  and may change only `…MaxWaitMinutes` fields (`set`).
  `utils/scenarioCatalogue.js` (pure) builds the data file from both and the
  requirements of each entry; the copy is the #540 one with `source_id:
  "catalogue"`, and an entry needing what the framework does not declare is
  refused (golden rule). `tests/unit/scenario-catalogue.test.js` keeps the file
  sound and schema-valid; `node scripts/replay.js catalogue` (simulator) checks
  the numbers against a recording. A scenario of the simulator that a
  catalogue entry names cannot be renamed or removed without the catalogue.
  **Each entry carries `needs`** (#681, OTST_V2.0.141): what it needs from
  the provider's data, equal to `dataNeedsOf()` of its source with
  `simulatorFacts(gamma.json)` (a test pins it; regenerate, never hand-edit).
  A reservation counts only if the scenario exercises it; an overrule code is
  a provider value, not a tariff need. Parts 2–3 of #681 use it to choose the
  train and tariff at copy time and to report what is left to complete.
  **Part 2 (1.11.255): `utils/catalogueMatch.js`, pure.** `adaptCatalogueDatafile()`
  runs in `copyContext()` on the catalogue only, so preview and copy see the
  same adapted scenarios: overrule code from `iropsCodes.refund` (a listed
  code it does *not* declare for the refusal probe), product removed,
  after-sale tariff from `offerCriteria.flexibilities` (#687,
  `afterSaleFlexibility()`: own if declared and not NON_FLEXIBLE, else the
  most flexible declared, FULL_FLEXIBLE if none). A provider may sell only
  non-flexible tariffs and refund them; never ask it for one it does not sell.
  Any other scenario with a flexibility (#691, `saleFlexibility()`): own if
  declared, else the most flexible declared, unchanged if none declared.
  The list is set in the Test Framework's 💶 Tariff Flexibility section
  (`fw-offer-pill`): before #691 no page showed it, so it was always the
  default three. `suggestTrip()` preselects a journey
  of as many legs, else the first train; Test Data carries no reservation or
  class, so those needs come back as `toCheck`, never guessed.
  **Where a copy goes (#1019, 1.11.427 / OTST_V2.0.231).** `suggestTrip()`
  and `otherRouteFor()` go through `trainServicesFor()`: a one-leg trip
  takes a train of its source's own route first (`sameRoute()`, stop places
  by `stopKey()`): on the simulator the stop places choose what is tested
  (`0000094` horizon, `0000095`/`96` ticketing, `0000099` expiry…), and
  placing every copy on the first train broke them. A trip specification
  goes only on a service naming its number and operator code
  (`namesBoth()`; `testDataChoices()` carries `operatorCode`), else gets
  none: the copy preview marks it to complete, the checklist apply leaves it
  out as `noNamedTrain`. The simulator references' trains all name both
  (`namedTrains()` in `buildReference()`: the provider's own carrier on
  every train, #1021; a search trip's train the number the simulator runs on
  its route, `simulatorTrainNumber()`, pinned to its `tripFromSearch()`,
  #1027: a number of OSCAR's own was in no answer, and every trip-id copy
  failed at 01; `testResourcesFromDatafile()`
  stays the data file's image, pinned to the page's `trainFromTrip`). A trip
  of several legs goes on a journey of as many legs, its own route first
  (`journeysFor()`, #1027: the partial refund by leg needs 0000095's ticket
  per leg); `testDataChoices()` gives journeys their `origin` and
  `destination`. A scenario naming a compartment needs OSDM 3.8 in the
  catalogue (`requestVersionOf()` in `scenarioCatalogue.js`, as the
  simulator's `reasonNotPossible()`).
  **Part 3 (1.11.256): the copy report, `public/js/copy-report.js`** (browser
  global and CommonJS, like `trip-apply.js`): ready / to complete / not
  allowed, shown live in Copy scenarios and returned by the copy. A copy never
  adds to a run list; when the copier's list is "ALL" (`runsAllAfterCopy()`,
  the same reading as `POST /v1/runs`) the report warns that scenarios to
  complete would run. It does not rewrite "ALL" into a list, on purpose.
- **A through-ticket reference scenario says what it expects, and a copy keeps
  the legs it names only on a journey of as many legs** (#1643 layer 1, the
  scenarios' part, 1.11.708 / OTST_V2.0.303). Six `_38` scenarios ride five
  through trips of gamma (67 to 71: `SIM_THROUGH_…`, and
  `SIM_WRONG_THROUGH_TAGS_LOST_38` outside the run list). They are copied from
  3.9 on and never for alpha and beta (`reasonNotPossible()`: the simulator
  answers a through ticket from OSDM 3.8), and the catalogue rules it the same
  (`requestVersionOf()`: 3.8 for a scenario with `regulatoryConditions`,
  `throughTicketTags` or `coveredLegs`; a test holds the two together). A trip
  copy keeps a partner's carrier, as the copies only replace gamma's own, and
  so do the references' trains (`namedTrains(resources, carrier, partners)`).
  A reference declares the regimes its profile gives
  (`withThroughTickets()`), the checklist having no question for them yet.
  Five catalogue entries, capability `sale.throughTicket`.
  **`coveredLegs` counts the legs of the scenario's own trip.**
  `moveCoveredLegs()` in `scenarioCopy.js` keeps it on a trip of as many legs
  and removes it on another, where the legs are then not checked; the
  conditions and the tags still are. `requestedSections` moves as a fare's
  does (`mappedSections()`): a place in the middle goes to the last but one,
  which is why the sections scenario asks from the trip's first stop place to
  its last but one, the first two legs of three. A section that ends at the
  trip's last stop place stays there on any trip. What Test Data cannot show
  is said in `toCheck` (`needsToCheck()`; a through ticket's section in its
  own words in `adaptFareScenario()`): whether the provider sells the chosen
  journey as a through ticket. No field of the scenario editor writes the
  three members yet.
- **Find journeys is a planner over Test Data, never the provider** (#711,
  1.11.270). `public/js/journey-planner.js` (pure; browser global and
  CommonJS, needs `trip-apply.js` first) chains TRAIN services into 2- or
  3-leg JOURNEY resources. Stop places compare with `stopKey()` (leading
  zeros dropped), times in UTC from their offset. Every leg of a journey runs
  on the trip date (`trip-apply.js` gives them all `%TRIP_DATE%`), so a
  service arriving after midnight counts its arrival on the next day and
  nothing can follow it: the wait check does that, with no separate rule. The
  search has a budget (`SEARCH_BUDGET`) and reports `truncated`. A result is
  pushed as an unsaved journey; the Journeys section is drawn closed, so the
  page opens it before showing the new journey. Unsaved train sets (no id)
  are left out. Each search answers with its time and values first, and an
  empty result with its reason, from `planJourneys().stats` (#730): without
  that, a search giving the same answer as the last one looked like no click.
  **The place lookup offers Test Data's stop places first** (#733,
  `findStopPlaces()` in the same file, merged with the cache by
  `mergePlaceLookups()` in `scenarios.js`): a real provider answers
  `GET /places` with 501, so its cache stays empty. Discover timetable stores
  `originName` / `destinationName` on a new set (on an existing one only with
  another change, like every descriptive field). The refresh route's 502
  carries `vendor_status`; 501/404/405 is told as "no list", not an error.
- **Discover timetable keeps the provider's connections** (#715, 1.11.272).
  Trips of 2 or 3 timed legs become JOURNEY resources over the services
  `groupAndMerge` stored (`harvestConnections()` / `journeysFromConnections()`,
  pure, in `services/timetable-discovery.js`; the route writes them after the
  trains). A leg is found by route, product category, service key and day;
  identical legs are never stored twice. `searchWith: 'trips-collection'`
  asks the trip search first, `/offers` on a failed or empty day. The
  simulator's search gives direct trips only, so only the tests show a
  connection.
  **The offer re-probe checks each service** (#787 PR 1, 1.11.312): it
  keeps the direct trains each `/offers` answer shows (`harvestTrips`) and
  the days answered, searches once more at the time of a service no answer
  showed (`askUnseenServices()`, at most 6 per route), then adds per set
  `serviceFindings()` (pure, `timetable-discovery.js`): a number the
  provider writes otherwise (`OSDM-104` / `OSDM_104`, compared without
  punctuation or case), another train at that time, a time, day, product
  category or operator that differs; at most 8, then "… and N more".
  `classifyOfferProbe` reads OSDM's WarningCollection `{ warnings: [...] }`.
  **Trips follow a corrected set** (#787 PR 2, 1.11.313): a trip keeps no
  link to its set ("Apply test data" copies values), so saving an edited set
  (`wizSaveTrain`) calls `offerTripUpdateFromTrain()`: blocks with the set's
  route and a service's number *as before the edit* (`blocksBuiltFrom()`,
  `trip-apply.js`) that the edit would change (`tripUpdatesFromTrain()`) are
  refilled after a confirmation, except trips of a read-only scenario.
  **A journey can be probed** (#813, 1.11.323): `POST
  /test-resources/:id/probe-journey` searches first stop place → last, at the
  first departure, on the next 3 days all its trains run (`probeDates()`,
  within 14), trips-collection then `/offers` (kept once one answers), in
  sequence. `services/journeyProbe.js` (pure) compares with the legs
  (`stopKey()`, train number without punctuation, `HH:MM`): found, the
  closest trip of as many legs and what differs, or not found with what is
  offered. Writes nothing; the page shows it under the row
  (`journeyProbeHtml()`, escaped). A journey whose train set is gone is a 400.
  **A trip it finds can be kept** (#815, 1.11.324): the answer's
  `offeredTrips` (`collectOfferedTrips()`: each trip once, weekdays seen),
  and `POST /test-resources/journey-from-trip` stores the legs with
  Discover's `groupAndMerge` then `journeysFromConnections`; the trip date
  check (`fitsOneTripDate`) runs before any write. `POST
  /test-resources/probe-journey` probes legs not saved as a journey (Find
  journeys). The page keeps answers in `probeResults` by key (`j<n>` /
  `f<n>`).
  **A saved journey not offered is replaced, not patched** (#865): under a
  saved journey (`j<n>`) the page shows no per-trip button but one "Replace
  this journey with the N trip(s) offered" (`probeOffersAsDefined()` says
  when there is nothing to change). `POST /test-resources/:id/replace-journey`
  checks every trip first (`checkedTrip()`), then in one `transaction()` keeps
  each (`keepTrip()`, the #815 path) and deletes the old journey unless a
  kept one is it; train sets stay. Find journeys results keep "Use this
  trip". Train numbers compare number by number (`numbersOf()`): `382/382`
  is `382`.
- **A run goes on a day its trip's trains run** (#717, 1.11.273 /
  OTST_V2.0.153). Trips keep no calendar, so the server matches each trip
  requirement against the TRAIN resources when it serves the run's copy
  (`withTripCalendars()` in `runCalls.js`, `utils/tripCalendar.js`): stop
  places and train number, else departure time. It writes `__operatingDays`
  and `__calendarNotes` there, never into the stored file. Test Data text in
  a note has `{{` broken up, because the run reads the file as a template.
  The collection's `tripDateFor()` (`library-bruno/tripCalendar.js`) moves an
  unnamed date forward to the first such day; a day the scenario names
  (`departureDay`, `departureDaysFromToday`) is kept and warned about.
  **A return goes on a day a train goes back** (#778, 1.11.305): the server
  also writes `__returnServices` (Test Data services from the trip's last stop
  place to its first: departure, number, days), and `dateForTrip()` takes the
  first day the outbound runs with one of those, leaving at or after the
  return time (`returnTime`, else the outbound time), `returnOffsetDays`
  later. None after that time is a WARNING with their times; no direct train
  back, or one without calendar, checks nothing.
  `POST /test-resources/fill-calendars` fills sets without days from 7 days
  of `/offers`, only when every service was seen (`calendarFromHarvest()`);
  Discovery's merge fills a calendarless twin instead of adding a set
  (`_uncalendaredTwin()`). `_vendorSession()` is the one place a route gets
  the provider's endpoint, token and headers.
