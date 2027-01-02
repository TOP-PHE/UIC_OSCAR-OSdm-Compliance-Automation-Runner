# Developer notes: what each covers, and the opening of each of its entries

Written from the notes of this folder by `node Oscar_Server/scripts/developer-notes-index.js`, never by hand. The opening of an entry is its rule, in the note's own words: read the note of an area in full before changing anything there. `CLAUDE.md` names this file on a line that starts with `@`, so a session reads it with `CLAUDE.md`.

## `access-and-sessions.md`: Accounts, sessions and who may read what

How an account is made, signs in and keeps its session; two-factor authentication and the pauses of the sign-in; what an administrator may and may not do; the bootstrap route and the mail settings; and `canUserSeeRun()`, the one rule for reading a run. Code: `Oscar_Server/src/api/routes/auth.js` and `admin.js`, `Oscar_Server/src/api/middleware/auth.js`, `Oscar_Server/src/api/helpers/run-access.js`.

- An administrator's sensitive action asks for a recent code
- The administrators are told by e-mail of a sensitive administration action
- Who is told of an account invited, deleted or given another role is `api/helpers/adminAccountNotices.js`; `routes/admin.js` keeps the routes and what they refuse
- An audit line says where it comes from
- An export writes its audit line through `api/helpers/exports.js`
- The periodic review of the accounts is `utils/accountReview.js`, read by one route
  - A route that makes an account writes a line of origin, and the line's name goes in `ORIGIN_LINES`
  - The lines are read by name through the index on `event_type`
  - A key is shown by its dates only
- Access is asked, checked twice, then given; no company list is public
- A browser's session is the httpOnly cookie alone
  - The cookie's name and attributes are `utils/sessionCookie.js`
  - No page keeps or sends the session token.
  - A write names OSCAR's own origin, or none
  - A form body is read by `POST /v1/api/oauth/token` only.
  - A file a run wrote is served through `asRunDocument(res)`
  - To check pages in a browser
- The session secret and the link tokens are not in the database in clear; the two public forms answer first
- Small rules from the review's low findings
  - A link in an e-mail is `linkTo(req, '/page.html')`
  - Every refusal of `GET /data/<name>` is 404
  - A finding's `created_by` is the signed-in person
  - A shared run
  - A test request's answer reads what the account may still read
  - `cleanTokenError()` masks every form of a saved secret
  - A route that asks the account's password counts it in the sign-in pause
- A session follows the stored user
- Two-factor authentication
- The sign-in is locked per e-mail address
- A line of the audit log is written through `AuditTrail.write()`, which ties it to the line before; nothing else writes, changes or removes one
  - A new place that writes a line calls `auditLog()`, or `AuditTrail.write()` / `writeOrThrow()`
  - A line and its entry are one savepoint
  - The server only ever cuts a line's link to an account or a company
  - Writing never mends
  - `check()` reads in parts and gives the turn back after a full part only
  - What the database alone cannot say
  - A test that inserts into `auth_events` directly leaves lines that are not tied
- Wrong passwords and codes typed a few at a time make a series: its owner is told at the 20th, and a wrong one 3 hours later pauses the count
  - A state has seven members, and every store reads and writes it through `stateFromRow(row, columns)` and `valuesOf(state)`
  - `finish()` answers `toldNow` beside `lockedNow`, and each route that counts acts on both.
  - The 20th is answered as any wrong one, with or without an account
  - A row of `login_lock` lasts as long as its series
  - What ends a count ends its series
- An administrator manages companies, not their tests
- An administrator acts on other accounts, never on its own; a company keeps its Test Manager, and a provider is its distributor's
  - Its own role and its own second factor are another administrator's
  - An administrator or a certifier is placed in no company
  - A company's only active Test Manager keeps the role
  - An account counts once its owner has chosen a password
  - The audit line says what changed
  - What an administrator changes among accounts is told by e-mail to others than the one who acts
  - No deletion goes untold, and the administrator who acts on an account of the platform is told at its own address
  - A provider is not a company of `PATCH` / `DELETE /v1/admin/companies/:id`
  - A certifier's second factor is required
- The mail server's settings are the server's environment's; no page writes them
- A sender the mail library refuses is said before a send is tried, and the library is the one asked
  - No rule of OSCAR's says what an address is.
  - "No e-mail is sent" is said only where a send fails.
  - A hint never stops the page or the start.
  - `mail-sender.test.js` holds the helper to real sends
- OSCAR sends to the mail server on an encrypted connection, or sends nothing
  - There is no send without a sign-in.
  - No setting allows a sign-in without encryption.
  - Alertmanager's file says the same of the connection
  - What Alertmanager does with the file was run, on the two versions installed
  - The port decides nothing: on port 465 without `SMTP_SECURE=true` the file says `smtp_force_implicit_tls: false`
  - The alert e-mail is tried in CI by Alertmanager's own program, beside the mailer
  - An Alertmanager too old for the file is told in words
  - A failed send is told by its code.
- A new company holds nothing, and an invitation never taken up does not hold its address
  - `isNewCompany()` reads three lists
  - A column linked to `companies(id)` is named in `HELD_IN`, `HELD_BY` or `NOT_HELD`
  - An account made by invitation keeps `users.invited_until`
  - A lapsed invitation gives way
  - A link sent again by an administrator or a Test Manager keeps the invitation going
  - A Test Manager's invitation of an address that has an account is refused as before (409) and kept
- A developer's server is one whose `NODE_ENV` says so; the images say `production`
  - A link is answered, or written in the log, instead of sent
  - OSCAR's address is read from the request
  - `ENV NODE_ENV=production` is in every image
  - A developer sets `NODE_ENV=development`
  - What `production` alone decides is unchanged
  - The key of the second factor's challenges needs the session secret
  - A setting of `PATCH /v1/admin/config` is a name `CONFIG_SCHEMA` has of its own
- The bootstrap route creates the first administrator only
- `canUserSeeRun()` is the only run-visibility rule — route every new run-scoped read through it

## `catalogue-and-test-data.md`: The scenario catalogue, configurations and Test Data

Reference scenarios and how a copy is placed on a company's Test Data; a full configuration in one file; a provider's checklist import; the stop-place lookup, Find journeys, Discover timetable and the calendars of a trip. Code: `Oscar_Server/src/utils/scenarioCatalogue.js`, `catalogueMatch.js`, `configurationBundle.js`, `checklistConfiguration.js` and `tripCalendar.js`, `Oscar_Server/public/js/journey-planner.js`, `Oscar_Server/src/services/timetable-discovery.js`.

- Stop-place lookup via a cached OSDM `GET /places` bulk download
- A full configuration is the data file, the Test Framework and the Test Data in one file
- A provider's filled checklist sets up its Test Framework and Test Data
- The scenario catalogue is the simulator's scenarios under generic codes
- A through-ticket reference scenario says what it expects, and a copy keeps the legs it names only on a journey of as many legs
- Find journeys is a planner over Test Data, never the provider
- Discover timetable keeps the provider's connections
- A run goes on a day its trip's trains run

## `ci-and-dependencies.md`: CI, GitHub settings and dependencies

The required checks and the events that start a workflow; Dependabot, `overrides` and combined dependency pull requests; the pinned Bruno CLI and base image; SonarCloud's app and its type check; the move to Express 5; the scans of the Kubernetes set-up and of the images; how a change is written down for its release (`changes/`). Code: `.github/workflows/`, `Oscar_Server/bruno-cli/`, the `package.json` files, `Oscar_Server/scripts/assemble-changes.js`.

- CI required checks
- No workflow is started by `pull_request_target`; a run that fails at start-up shows nowhere on its pull request
  - The API gives `startup_failure` and no reason.
  - A workflow that needs the event needs a policy first
  - A label named in a configuration file must exist
- An exact-version `overrides` entry is a ceiling, and will silently block Dependabot
- The Bruno CLI and the base image are pinned
  - `/usr/local/bin/bru` is a symlink to `node_modules/.bin/bru`
  - The hand patches of #428/#532 are `overrides` now.
  - `rimraf` ^6.1.4 there, and `glob` ^14 in the server, are for `minimatch` 11
  - `parse5` ^8.1.1 and `css-what` ^8.1.0 there are ES modules only, and a script cannot require them
  - `domutils` ^4.1.0 is a third such floor, and `axios` ^1.21.0 a plain one
  - `js-yaml` ^4.3.3 and `ws` ^8.23.2 are two more plain floors, and a run loads both
  - `rimraf` ^6.1.7 there is for `glob` 15, and a Dependabot title can name a version its lockfile does not hold
  - `glob` ^15.0.14 in the server is the same fix for its own lockfile, and its proof is the three calls Jest makes
  - `--ignore-scripts`
  - Both `FROM` lines carry a digest.
  - A new Node major is one pull request that moves every place naming it
- Several Dependabot npm PRs open at once: combine them
- A new version of the mail library is tried as the real library, against a mail server on the loopback address
  - `SMTP_FROM` is `Name <address>` or the address alone.
  - The certificate is made by the test and trusted by the process, never by an option given to `mailer.js`.
  - A TLS server of a test closes the connection of a handshake that failed.
  - A connection the mail server closes comes back as `ECONNECTION` or as `ESOCKET`
  - A stricter reading of addresses is measured on the addresses OSCAR can hold
- SonarQube Cloud GitHub App is installed
- SonarCloud type-checks our JavaScript, and one type can cost 20 minutes
- Express 5 since 2026-09-05 (#492).
  - Use `/{*splat}`, not `/*splat`.
  - Touching the fallback line re-opened a dormant CodeQL alert.
- The Kubernetes set-up is scanned in CI
- Trivy scans every image we publish and every image we pin
- A pull request writes its change log text, its entry of the compatibility table and its news in one file of `changes/`, and a release places them; no pull request writes at the top of `CHANGELOG.md`, of `compatibility.json` or of the news index
  - `assemble-changes.js` places text and rewrites none.
  - The numbers are taken as before, and a test refuses the same ones twice
  - A release number opens with the year of its date, and a year's first release is 001
  - An entry of the table goes by its release number
  - What needs a waiting text before its release reads `changes/`.
  - A server started from a checkout between two releases says *Untested combination*.
  - The folder `changes/` is not a path of `ci-kubernetes.yml`
  - The release's pull request runs the command first
  - A news reaches the welcome page when its release is made
- The list of the notes' entries is `Documentation/Developer_Notes/INDEX.md`, written by the script; `CLAUDE.md` names it on one line that starts with `@`, and holds no part of it
  - A session is given the file with `CLAUDE.md`, at its start.
  - The line is the path from the folder of `CLAUDE.md`, with forward slashes, on a line of its own outside a block of code
  - An `@` of `CLAUDE.md` or of the index stands in a code span
  - `CLAUDE.md` holds 400 lines
  - A conflict in `INDEX.md` is answered by the script

## `collection-checks.md`: What the collection checks in a sale, a refund and an exchange

The rules of the checks in `Bruno_Collection/library-bruno/`, feature by feature: optional reads, booking prices, offer parts and booked parts, the trip sold, refunds and overrule codes, reduction cards, named and group products, classes per leg, reservations, offers by trip id, fulfilment documents, the Idempotency-Key test, exchanges, returns, limits and probes, and what the first runs on real providers taught. Fares have a note of their own (`fares.md`).

- "Not implemented" is a skip, not a failure — but only on the optional, read-only GETs
- Booking price members are lifecycle-scoped
- Offer parts and booked parts are paired by content, never by position
- The booking names the trip sold
- A booked part is compared with its offer part member by member
- A refund can come as one refund offer per fulfillment, and every offer is confirmed
- An overrule code is a technical cancellation: everything back, no fee
- A reduction card is sent, and proved applied twice
- A scenario can name the product it sells
- A group tariff is a COLLECTIVE request naming a group product
- A travel class per leg is read from the products covering each leg
- A mandatory reservation is read from the admission's relations and booked by itself
- Offers by trip id are asked from 01's own script
- Fulfilment documents are warnings; the refund receipt is awaited, and every simulator scenario is catalogued
- The Idempotency-Key test sends requests again from the step's script
- An exchange can name what it is for
- A return is two offer calls, in one of two models
  - SEPARATE
  - A return scenario is one with `returnInboundDate`
- What a real provider's first runs taught
  - A deadline is checked only in the state where OSDM requires it.
  - "At or before now" allows `CLOCK_TOLERANCE_MS`
  - "Now" is the provider's clock, measured on its answers
  - A by-id system-information request without an id is skipped
  - `purchaser` may go without an index in `requestedInformation`
  - Compare stop places with `sameStopPlace()`
  - A provider that stops answering must not hang a run
  - A run that gets 401 drops its token from the cache
  - A run renews its token before it expires
  - Query parameters go in the URL
  - After an exchange, the booking holds two sets of parts
  - Optional is optional
  - A step a script routes to must not be one the run filter skips
  - One placeSelection per reservation part
  - A body template sends every `{{name}}` it holds
  - Action PATCH confirms an exchange
  - A confirmed refund offer may name other fulfillments
  - A refund offer is held to what was asked
  - A request object writes only the members it has
  - A request member OSDM requires in full is sent in full or not at all
  - OSCAR's own request is checked against OSDM
  - A reservation's leg is never sent empty, and a booking may rename legs
  - A search goes by place and time; the train is chosen in the answer
  - A SPECIFICATION trip reads `legs[]` only, a SEARCH trip `trip{}` only
  - A negative probe answered 501 is "not supported"
  - No downloaded code runs, and no id comes from `Math.random`
  - An unset variable in a header template goes out as text
  - A timetable time takes the offset of the trip date
  - A reservation the provider says it ignored is "not supported"
  - Times to the second, deadlines by state, flags of refunded parts
  - Each expiry sub-run sells again from a clean sale
- A check follows the specification of the version it reads, and an extensible list is never a FAIL
  - Most OSDM code lists are `x-extensible-enum` ("listed values are examples")
  - Spellings change between versions.
  - A script in the wrong place in a request file is silently dropped.
  - The optional read-only requests are an exact-name set
  - A refund is checked against what it covered.
  - Never read a member outside `test()`
  - `tests/unit/bruno-osdm38-checks.test.js` runs the real validators
- Limits are declared, then tested at the limit and one past it
- After-sale refusals are probes sent from the step's own script
- Names are compared after the update, and an empty passenger list is a probe
- A scenario can name its own departure day, and the sales horizon is declared
- A passenger can be given an age on the day of travel
- A through ticket is checked where the scenario says what it expects, on the members OSDM already has; its tags go back in the booking only when the scenario says so
- What a real provider's catalogue run taught

## `collection-library.md`: How the collection's library is written

What holds for every module of `Bruno_Collection/library-bruno/` and every request file: the look at a provider's answer and what stops a run, a run's secret, W3C Trace Context, the masking of credential headers in the three reports, how a module reaches another, and the stage functions of the scenario parser (`scenarioParser.js`) and of the booking checks (`bookings.js`).

- W3C Trace Context on every OSDM request
- A request a script sends carries what the request files' requests carry
- An answer is looked at before anything reads it, and what is kept of a run names no secret
  - Bruno runs a request's own after-response script before the collection's
  - The look reads what a script reads
  - The offer of a sale is kept as the object it is, by `keepOffer()` alone
  - A token and a credential are text
  - Lines and checks are kept masked
  - A company's dedicated headers are masked in what is kept
  - The results file is masked before it is kept
  - A heredoc in a Bash command halves doubled backslashes
- A run's secret works from the run only; an answer meant to attack OSCAR stops the run
- A credential header is masked alike in three places, and a test holds them together
- `parseScenarioData()` is split by stage
- `postCreateBookingResponse()` is split by stage
- The checks of one after-sales condition are `checkAfterSalesCondition()`, for the three kinds of offer part
- The checks of an offer's parts are `offerParts.js` and an offer's flexibility is `offerFlexibility.js`; `offers.js` still exports both
- A library module takes what it uses from the module that defines it; one name is still read from the global object
  - A step's script has a global object of its own.
  - So a call behind `typeof name === 'function'` is a call that is not made, without a word, wherever the module is not loaded.
  - The one left
  - The look at an answer's `warnings` and `problems` is asked from `offers.js`
  - The fulfilments a refund offer or an exchange offer lists are looked at by `offerFulfillments.js`
  - A name taken from a module is one it exports
  - To know whether a name is there at a step
- A request a script routes to is a request that exists
- A request sent from a script names its options as the engine reads them: `headers`, a name → value object, and `data`

## `coverage-findings-and-ai.md`: The coverage report, test findings and the AI analysis

Known deviations and the findings suggested from runs; the AI analysis of results; the coverage of what the framework declares, by function and by capability, with its points, positions and published reports; and how a report reads its runs. Code: `Oscar_Server/src/utils/frameworkCoverage.js`, `capabilityCoverage.js`, `findingSuggestions.js` and `aiAnalysis.js`, `Oscar_Server/src/api/routes/company-coverage.js` and `company-findings.js`.

- Known-deviation baseline (#398).
  - A known deviation's line is one the run's company declares
  - Suggested from runs
- AI analysis of results
- Coverage of what the framework declares
- A coverage report reads a finished run once, in turns
  - In turns
  - Once
  - A new writer of `run_assertions`, `run_requests`, `run_events` or `run_warning_lines` for a finished run calls `forgetRunParts()`
  - Measure before changing it
  - To compare two versions of a report

## `data-file.md`: The data file and who may change what

A company's data file: who may save or upload it, what a tester sees and may change, the checks every writer runs (templates, identifiers, system parameters), upload, download and restore. Code: `Oscar_Server/src/api/routes/company.js`, `Oscar_Server/src/utils/datafileOwnership.js`, `datafileTemplates.js` and `datafileSaveChecks.js`.

- Authorise before you parse — and testers keep the datafile save, on purpose
- A tester's save only touches their own scenarios; run lists are personal
  - A tester never writes a company-level key
  - `/data/:filename` is Test-Manager-only for sessions.
  - Bruno reads `purchaserList[0]` for every scenario
  - A new link from an own scenario to an entry only hidden scenarios use is cut
  - Read-only comparison tolerates exactly the editor's two backfills
  - Resource ids are minted in the browser
  - Compare scenarios with `canonical()`
  - Every datafile writer takes `withDatafileLock(companyId)`
  - Personal run lists live in `run_selections`
  - The editor applies the same rule, from one file
  - The scenario list's search is display only
- Datafile text is never a template
  - A save may not add it
  - No run starts while the datafile holds it
  - Whole file, not "the scenario being run".
  - Nothing in that module recurses or compares every place with every other.
  - The runner fails closed:
  - `viewForTester` threw on a `null` scenario
  - What the person running is told
  - The walk is a generator that reads one child at a time, and the looking stops at 1,000
  - The Test Framework is held to the same rule
  - Left alone on purpose:
  - Every writer of a data file calls `saveChecksRefusal(stored, next)`
  - `systemInfoParameters` holds `SYSTEM_INFO_KEYS` (`coachId`, `productId`) and nothing else
  - The pages' escaper covers codes shown in words too
- An upload replaces the data file and nothing else; Download JSON is the stored file
  - The upload's schema check is the collection's, not JSON Schema.
  - Uploaded bytes are stored as they are
  - A download that is not the stored file carries a root marker
  - One previous file per company
  - The page never writes the framework or test data on upload.
  - The JSON body parser's refusals are the client's too
  - Copy scenarios shows its message where it is seen
- A data file is stored within a stated nesting and size
  - It is a rule on the file to store, not on what a save adds
  - `writeDatafile()` holds the same rule
  - A new place that makes the indented text of a data file calls `sizeProblem()` first.
  - A known deviation's text carries no `{{`.
  - A test app made by `buildAppWithRoute()` reads a JSON body of 100 KB at most
- `mergeTesterSave()` is split by stage

## `database-and-performance.md`: The database and the server's one thread

Migrations; what one caller may take of the thread and of the memory; how a run's warning lines are read; and what was measured of the cost of a run on the server's thread (log lines, results stored in slices, commits, checkpoints, statistics, indexes, kept statements). Code: `Oscar_Server/src/db/`, `Oscar_Server/src/worker/runLog.js`, `Oscar_Server/src/reports/structureResults.js`, `Oscar_Server/src/api/helpers/runWarnings.js`.

- A run's warning lines are read through `api/helpers/runWarnings.js`, never from `run_events` directly
- One caller does not hold the thread or the memory
  - A test request's answer is built in turns
  - What is kept in memory has a size, not only a count
  - The place lookup reads no JSON per keystroke
  - A run's call with a body: the secret first
  - A queued run's place is found once for the list
  - A launch reads its data file through `launchDatafile()`
  - A read made at each run, each poll or each load is made once per stored version of what it reads
  - A batch's reports are sent as the archive is made
  - A configured report reads 50 runs at most
  - An answer that lasts as long as its reader asks again what its route checked, cuts a reader that takes nothing, and is counted per account
  - Every wait of such an answer ends, and it reads nothing before it has its connection
  - Such an answer is cut through `cut(res)`, which closes the connection of one cut before its turn
  - A test of an answer that gives up counts what was taken, it does not wait to see it held
- A read of a run's requests names its columns, and none stored after the bodies unless it needs it
- Versioned SQLite migrations
- An index a migration makes is counted in the same step when the database holds statistics
- The runs of a user are read by date through `idx_runs_user_queued`
- What a run costs the server's one thread is measured
- A file of a run is read and written a part at a time, no reader parses one whole past 16 MB, and the results files in memory together have a budget
  - The file helpers
  - A route that serves a file of a run reads it through `readRunFile()`
  - A text is put in lower case once per address found, never once per place found; a whole report is rewritten an address at a turn
  - An address is replaced where it is in the text, whatever the letters before it: a place found in the lower case is brought back to the text
  - The entries of a results file are found by their bytes
  - A results file is masked on its bytes, in turns, before it is kept
  - `extractStructuredResults()`
  - `resultsRoom`
  - The comparison of two runs
- A run's report file is stored compressed, then encrypted, by `storeReportFile()`, and read by `readReportFile()` with the most the report may hold; nothing else writes or reads one
  - A file's first six bytes say its form, before anything is decrypted.
  - The compressed bytes are one gzip member, made by `zlib.gzip()` at level 1.
  - A read is bounded by its reader, never by the file.
  - A limit or a budget counts the report as it was
  - Off the thread means the calls, too.
  - In pod mode a report is compressed twice and inflated once
  - Nothing else changed its reading.
  - Measured
- A finished run keeps its detail for a time and its result without a limit; what computes a result reads nothing that goes
  - A new reader of the four columns, of `run_events` or of `run_artifacts` is one of two kinds.
  - What the result needed of the detail is kept before the detail goes, in three places.
  - The pass is `worker/runDetailRetention.js`, started by `server.js` alone
  - A writer of a finished run's rows forgets what is kept of that run in memory
  - A partial index is covering only when the column of its condition is among its columns.
  - A run shared with a certifier or an operator keeps its detail while it is shared
  - What an answer says of a run without its detail
  - Measured

## `deployment.md`: Deployment and operations

The VPS (Docker compose, promotion by digest, backups, compression at the proxy, restarts) and Kubernetes or OpenShift (one pod, k3s on one machine, the run pods' network, monitoring); secrets read from files. Code: `OSCAR_Deploy/`.

- A secret may come from a file
- The disaster-recovery status is read only
- Text answers are compressed by the proxy, never by OSCAR
- The VPS's proxy keeps its connections to the server, and is the one that closes them
  - The upstream's `keepalive_timeout` stays under the server's `KEEP_ALIVE_TIMEOUT_MS`
  - The `Connection` header is empty while OSCAR has no WebSocket and no server-sent events.
  - HTTP/2 is `listen … ssl http2;` on Ubuntu 24.04's nginx
  - What nginx buffers is measured with a reader on a link of Ethernet's packet size, never over the loopback.
  - The CI job's stand-in is a Node server with the server's own time-outs
  - A count of lines in a file that has comments is anchored at the line's start
  - A request of a CI step to this machine under a made-up name says `--noproxy '*'`
  - A CI step that gives nginx a new port looks that the port is free, and that nginx has it after the reload.
  - The daily check of the host reads a `proxy_pass` to an upstream block
- Under `pipefail`, a text is given to `grep -q` by a here-string, never by a pipe
  - It gave the daily host check a wrong `differs`
  - A test of such a line gives it a long text
  - The workflows follow the same rule
  - The cluster's Alloy has `--disable-reporting` too
- A Docker host's logs are sent to Loki by Alloy
  - The proof is the CI job *Docker host
  - Never `tail_from_end`
  - A host moves from Promtail by its positions
  - A stage's `source` may be a label of the entry
  - A list of settings that spans lines ends each line with a comma, the last one too
  - A line read back from Loki is compared without a line break at its end
  - A promotion does not make the monitoring again
- Loki keeps the logs one year and deletes none on request
  - Loki 3 refuses retention without `compactor.delete_request_store`
  - With retention on, Loki's own deletion mode serves `/loki/api/v1/delete` to whoever reaches it
  - `disabled` makes Loki 3.7 write an error and a warning at every query
  - A trial of the removal reads the disk and the compactor's figures, never a query.
  - The retention is applied ten minutes after the start, then every quarter of an hour
  - Loki and Alloy read their file at their start, and a promotion makes neither again
  - Loki prints a period in its largest whole unit, a year being 365 days
  - One search covers `max_query_length`, 30 days and an hour, whatever the period
  - A change of the period is a release
- No container mounts the Docker socket
- The VPS's `oscar` and `oscar-runner` containers are read-only
- The volume the server shares with Alertmanager is the server's to write; Alertmanager only reads it
  - No `depends_on` between the two
- The alert chain is watched by rules of its own, and one alert that always fires is mailed once a week
  - A metric name of a rule is read in the source of the pinned version
  - A labelled counter is summed before it meets another condition
  - The alert that always fires has a severity of its own
  - The annotations of these rules hold no `{{ }}`
  - On a cluster the group is left out
  - An installed VPS restarts Prometheus once
- The alert on failed runs reads the runs that are not the registered simulator's; the server tells them apart in a counter of its own
  - A counter of its own, not a second label on `oscar_runs_total`.
  - An address is the simulator's by `isSimulatorAddress()`
  - Where a run went is read when it ends, and nothing is kept
  - A run that cannot be placed is `other`
  - What it gives up:
  - The rule reads a metric the server writes since 1.11.719
- On a Docker host, the machine itself checks once a day that what runs is what the release published; the server only reads the result
  - Never add a route that starts the check or changes what it looks at
  - The script changes nothing but its own result.
  - git reads the checkout as the checkout's owner
  - A result is made in a folder the script alone writes, given its mode there, then moved into the data folder
  - A new line of the check
  - What the installation shows of a pass is the pass whole; the schedule script holds no number of lines
  - A shell script names none of its variables like one bash writes by itself
  - What cannot be read is `unknown`, never `ok`
  - nginx is read from `nginx -T`, which prints each file under a line that names it
  - The shell tests take 12 minutes under Git Bash on Windows
- On a Docker host the kernel can note where the runs' container connects to; the daily check compares it with what OSCAR knows
  - The server's part is a file
  - The host's part
  - It is the daily check's ninth line
  - Tests run the script on a stand-in machine
- On a Docker host a timer reads in the journal the sessions sshd accepted, and each one a person opened ends in one e-mail; nothing of it is where a session is opened
  - Never put a part of it where a session is opened
  - The host's part.
  - A promotion's session is told apart by its key, sends no e-mail, and there is no setting for it.
  - A key's line is read as it was when the session was opened, in files read whole.
  - The lines of a pass are chosen by the whole opening of sshd's line (`ACCEPTED_LINE`, the form of `ACCEPTED_RE`), then counted.
  - The server's part is `utils/hostSessions.js`, read for the metrics and by nothing else
  - A refused attempt sends no e-mail, neither one nor a series: the daily check carries a figure.
  - A gauge without a label always has a value
  - In bash, a large count in an expression of `[[ =~ ]]` is slow
  - The first pass of an installation waits for its turn
  - sshd set below `LogLevel INFO` writes no line for a session it accepts
  - The proof is the CI job *Docker host
  - The simulator's host and a cluster have none of it
- At each run the server compares the collection it copies with the manifest its release published; it tells, it refuses nothing
  - The manifest is written by the release's pull request, not by each change of the collection
  - A line end is not hashed
  - The manifest is kept as `sha256sum` prints its lines
  - What cannot be read is `unreadable`, never `not_compared`
  - The gauges make the comparison themselves at each scrape
  - A new folder or file a run copies
  - On a development set-up
  - A file system dates a file to a few milliseconds
- The server's process names its heap with its memory limit, its thread pool, and the time its public listener keeps a connection
  - The heap's ceiling is written beside the memory limit, in the same file
  - On a Docker host the `oscar` container has no memory limit, and gets none here
  - `UV_THREADPOOL_SIZE=16`
  - `KEEP_ALIVE_TIMEOUT_MS` (95000) and `HEADERS_TIMEOUT_MS` (100000)
  - The internal listener keeps Node's own
  - The start says what the process was given
  - A run's processes get none of these
  - This development machine sets `NODE_OPTIONS` itself
- Both images say `NODE_ENV=production`
- Deploy:
- The deploy script removes the server images of earlier releases itself: by digest, after the `deployed` line, and nothing in it fails a deploy
  - Kept: the digest in service, the one `.env` named before it was rewritten, and the one the container was made from
  - A removal names `ghcr.io/top-phe/oscar-server@<digest>` and nothing else
  - The list is `docker image ls --all --digests --format '{{.Repository}} {{.Digest}}'`, of every repository, and the script keeps the lines whose name is exactly the server's.
  - What docker answers stays out of the log
- Kubernetes and OpenShift: one pod
  - `replicas: 1` and `Recreate`, never more
  - The image's program is root's
  - The image is `USER 1000` by number and `/app/data` is group 0's too
  - Both containers' roots are read-only
  - The probes send `Host: localhost`
  - `METRICS_TOKEN`
  - Runs go to a `runner` container of the pod
  - Each release's cluster images are on GHCR
  - Moving data in or out of the volume is `oscar-data.sh`
  - One machine with k3s
  - Each of the pods' resolvers must answer the machine
  - On one machine k3s elects no leader
  - The nodes' own addresses are closed to the run pods by `apply-runs.sh`, not by `runs/` alone
  - `kubectl wait --all` waits for the objects there are: with none it ends at once, so what something else has just started is looked for first
  - The probe of what a run pod reaches answers what its tries say once the pod is in the node's rules: those of the second half of its time.
  - Pod mode holds about one run per vCPU
  - The k3s overlay has kept run pods on; the base and the other overlays leave them off
  - Monitoring on a cluster
  - OSCAR on k3s from a backup

## `fares.md`: Fares

Fare-based distribution from end to end: the distribution modes and fare declarations of the Test Framework, the checklist's chapter F, fare offers, the fare sale, its refund and fare reservations, the simulator's fare templates. Fares sold without a trip are in `framework-and-sale-features.md`. Code: `Bruno_Collection/library-bruno/fares.js`, `fareBooking.js`, `fareRefund.js` and `fareReservations.js`, `Oscar_Server/src/utils/distributionModes.js` and `fareDeclarations.js`, `OSDM_Simulator/src/osdm/fares.js`.

- Distribution modes
- Fare offers for a requested section

## `framework-and-sale-features.md`: The Test Framework and the sale features it declares

What a company's Test Framework declares and how that reaches a run: the golden rule and its two mechanisms, then each declaration from the framework editor to the collection's checks, the simulator and the catalogue (return models, partial refund scopes, offer request forms, offers without a trip, a booking without an offer, through tickets, place selection, offer search and request options, currencies, mandatory reservations, coach layouts), and the OSDM version. Code: `Oscar_Server/src/utils/frameworkGating.js` and the declaration modules beside it, the framework editor in `Oscar_Server/public/js/scenarios.js`, their modules in `Bruno_Collection/library-bruno/`.

- "Framework declares → scenario may exercise" golden rule (#218).
  - Return models
  - Partial refund scopes
  - Offer request forms
  - Offers without a trip
  - A booking without an offer asked first
  - Through tickets over several carriers are declared only when listed
  - Place selection flows
  - Offer search options
  - Currencies
  - A mandatory reservation without a seat choice
  - A reference scenario whose trip has several legs is greyed out in Copy scenarios
  - The run gets the annotation too
  - Coach layouts follow the seat map
- The OSDM version is checked and follows the Test Framework
- What a Test Framework may declare is one file, `public/js/framework-rules.js`, for the server and for Test Config: a new value is written there, once, and its texts beside the others

## `pages.md`: The pages

`Oscar_Server/public/`: a page's script is a file, every image is served by OSCAR, a failed load is not "nothing there yet", and the action tables of Test Config (`Oscar_Server/public/js/scenarios-events.js`, a part of the page's script, which is `scenarios.js` and the files cut from it).

- In the browser, only a 404 means "nothing there yet"
  - Load through `loadForEdit(url, what)`
  - Check every load before replacing anything.
  - Anything that reads-then-writes must stop on `failed`
  - Page functions can be tested without a browser.
- A click in Test Config is looked up in a table
- A change in Test Config is looked up in a table too
- An input in Test Config is looked up in a table too: no delegate of the page is a switch any more
- A page carries no script of its own
- A page's script may be several files, loaded in the order their code needs; the Report Builder's is two, Test Config's is cut along its banners
- A value a page did not write itself is drawn through the page's escaper, also when OSCAR made it
- Every image a page shows is served by OSCAR
- A download the page receives itself says how far it is, gives up when nothing arrives, and saves nothing that is not whole
  - A proxy closes a download its client stopped reading, and the browser does not always see it
  - `fetch()` gives a file cut short as a file
  - What a button says while it works is kept beside the list, not on the button
  - `oscarToast(message, kind, { stay: true })` stays until it is closed
  - The label counts the archive's files as they arrive, out of the server's `X-Archive-Entries`
  - A page module in one wrapper is written as `journey-planner.js` is
  - To try a link that goes silent or is cut

## `providers-and-credentials.md`: Providers, the OSDM endpoint and a tester's credentials

One company with several OSDM systems; whose the endpoint is to change; the API Config page; the token adapters; credentials tied to the endpoint they were saved for. Code: `Oscar_Server/src/api/helpers/provider-access.js`, `Oscar_Server/src/api/routes/company-providers.js`, `Oscar_Server/src/worker/auth-profiles.js` and `access-token.js`, `Oscar_Server/public/profile.html`.

- Auth-profile dispatcher
- Three authentication modes: bearer, oauth2, subscription_key
- Credentials go to the endpoint they were saved for
- OAuth2 credentials go to the token address they were entered for
- The company's OSDM endpoint is the Test Manager's to change
- The administration path of the registered simulator is no company's OSDM endpoint and no tester's token URL
- API Config is one page for the company and all its providers; "Working on" is for the working pages only
  - Every request of a section names its company or provider
  - The own company is read with an empty `X-Provider-Id`.
  - A section's fields are found by `data-f` inside the section, never by id.
  - A save re-reads its own section only.
  - A provider's name is text, never markup
  - Test my credentials
- Providers: one company, several OSDM systems
  - One access rule, `canUseCompany()`
  - The provider travels with each request
  - Credentials are per (user, company)
  - The runner re-checks
  - The pages (PR 2, v1.11.217) choose the provider per browser tab.
  - Scenario copy (PR 3, v1.11.218)
  - A save from a stale load is refused (v1.11.219)

## `runs-and-isolation.md`: Runs and their isolation

From a launch to stored results: the ceiling of waiting runs, pages of runs and batches, the choice of a batch, how a run's processes are started (child processes, the runner agent, a Kubernetes pod per run, kept pods), what reaches them, and the stages of the runner. Code: `Oscar_Server/src/worker/`, `Oscar_Server/src/run-pod/`, `Oscar_Server/src/run-dispatcher/`, `Oscar_Server/src/runner-agent/`, `Oscar_Server/src/api/routes/runs.js`.

- An account has a ceiling of runs waiting
- A page of runs is cut by runs, a batch must not be
- A batch is chosen at launch
- A run's processes are started by kind, through `worker/launcher.js`
- Nothing reaches a run's child processes or its environment file unfiltered
  - Any child process gets `env: childBaseEnv()`
  - Write a variable with `envVar(name, value)`, a scalar with `yamlQuoted()`. Never interpolate into that file
  - `tests/helpers/env-yml.js` is a strict reader
  - The proof that Bruno reads back the same value
  - `js-yaml` is a devDependency and the override is `"$js-yaml"`.
  - Escaping is not the end of it: Bruno expands `{{...}}` in a value when a script reads it
- `runSteps()` is split by stage
- What reads a line of a run's output is `worker/logParser.js`; `worker/runner.js` keeps the run's stages
- What a run asks of the server is `src/runCalls.js`; `server.js` registers the three calls of the public port and listens on the internal one
- A batch is read through `runs(company_id, batch_id)`, and shared in one transaction
- A line of a run's output is logged once it is whole, and a known deviation's line is one the run's company declares
  - A line holds `MAX_LINE_CHARS`
  - A character is decoded once whole, where bytes become text
  - A known deviation's line is one the run's company declares
  - The server's comparison and its line are the collection's.
- In a run's pod too, a file the run's processes wrote is read as the file it is, and copied as a new file
- A run pod asks a name with two dots or more as it is; an address inside the cluster is a Service's full name
  - `RUN_SERVER_URL` and `RUN_RESULTS_URL` are `oscar-internal.oscar.svc.cluster.local`
  - The run image's resolver is glibc's
  - The dispatcher warns at its start, it does not refuse
  - Proved by the CI on kind and on k3s
- The dispatcher follows its pods by one watch, and a run reads what its pod is, never what happened to it
  - One watch for every pod the dispatcher made
  - A watch that ends is followed by one list, and a new watch from the position that list gives.
  - What a pod was seen to be stays true; that a pod is not there, or is late, is judged in step only
  - The wait of #1272 is each run's own.
  - The Role gives `watch` on pods
  - The time of a watch is what finds a connection lost without a word.
  - The stand-in API server is `tests/helpers/fake-kube-api.js`
  - A test that reads a line of the dispatcher waits for that line, not for the stand-in's count of watches
  - Counted on the stand-in, at production's pace:
  - A run that ended does not show that the watch works; the dispatcher's own line does.

## `server-routes.md`: Rules for any server route

The size of a body, the reading of another system's answer, the rate limit a read route names, and the OpenAPI entry every route needs. Code: `Oscar_Server/src/utils/bodyLimits.js` and `boundedBody.js`, `Oscar_Server/src/api/openapi/`.

- A JSON body is 1 MB at most; the data file save reads its 5 MB after its authorisation
- An answer whose size OSCAR does not choose is read through `utils/boundedBody.js`
- A read route names its rate limit in its own chain; `/health` keeps its disk checks; the credential fingerprint is keyed
- The OpenAPI document (`/v1/docs`) describes every route
- The Server Config card says what runs, from `utils/serverFacts.js`; the open-source components are `utils/installedComponents.js`
  - The list is read from what is installed, not from the repository
  - A name, a version and a licence are other people's text.
  - In a container the system is the image's.
  - The workbook is an export
  - The workbook is a plain link, not a fetch
  - A list's file is opened once
  - dpkg's state is the third word of `Status:`.
  - Administrators only, and a read

## `simulator.md`: The OSDM simulator

`OSDM_Simulator/`: what it is and is not, its providers and their OSDM versions, its data file and scenarios, variants and faults, the replay that checks a change of the library, accounts and the administration API, statistics and Grafana, load limits, releases and deployment.

- `OSDM_Simulator/` is a stub OSDM provider for testing OSCAR, not a third half of the product
  - The provider check and the client check are two guards, and only a client id that exists on two providers tells them apart.
  - The collection sends a search's `departureTime` without an offset
  - Which passengers step 03 updates is `passengerUpdateScope`
  - To run the real collection against it locally:
  - One OSDM version per provider
  - Its data file is `Bruno_Collection/data_base/simulator_datafile.json`, the one copy
  - Accounts in a data folder, and an administration API
  - An account may hold a subscription key
  - The journal is tied line to line, and the accounts are compared with it
  - `node --test` takes a glob, not a directory
  - A body over the limit is read to its end before the 413
  - An answer whose head is sent is cut with `cut(res)`
  - `gamma` exchanges, and has a short-deadline stop place
  - Variants are chosen by a passenger's last name at booking
  - The replay is the before/after check for `library-bruno/`
  - A load test of OSCAR needs the simulator's limits raised
  - Tickets per passenger or per leg are chosen by the trip's stop place
  - A through trip is chosen by a leg's carrier or by the trip's stop place, and sold for the provider's own legs
  - A semi-flexible part states its conditions
  - What one caller may take of it is bounded
  - Its version is visible and released on its own
  - Three scanners stopped its first push, each on something the tests could not see.

## `test-automation-api.md`: The API for test automation

`/v1/api`: read-only API keys, Company API accounts and their sign-in, test requests, suites and results, the MCP server and the example client. Code: `Oscar_Server/src/api/routes/api.js` and `api-oauth.js`, `OSCAR_MCP/`, `OSCAR_API_TestTool/`.

- An API account's assertion is timed on OSCAR's clock, and its token names its key
- A key of the API follows whoever deposited it
- Read-only API keys (#503, PR 1 = 1.11.337).
- The API for test automation (#1342; decisions D1–D4 in the issue, all the maintainer's, 2026-11-20).

## `tests-and-code-quality.md`: Lint, tests and code quality

What ESLint reads and the two size limits with their baseline (`Oscar_Server/eslint.config.js`, `eslint.size-rules.js`); the lessons of the coverage push for writing tests; the method of the Sonar code-smell clean-ups.

- ESLint reads everything; SonarCloud's version follows `package.json`
- A new function is held to two limits by `npm run lint`
- Test coverage was a deliberate, ratcheted push
  - `at-rest.js` retries its rename, and a test that writes files should not need to
  - A test that opens a file must close it before removing it, and the test databases are removed by Jest's global teardown
  - Mutation-check any test written as a regression guard
  - A wait measured across two threads starts from one event, never from the two ends of a message
  - Two calls started together are answered in an order the test does not choose: a test says what holds in both orders
  - A test file passes alone, as the first Jest run of a fresh copy: what a server's start makes on the disk, `tests/setup.js` makes
  - A test file that loads the server loads it through `loadServer()` and ends with `afterAll(closeLoadedServers)`
- Sonar code-smell backlog: five behaviour-neutral PRs, tracked in #523
  - #528's method, for a library rewrite:
  - The findings are public.
  - `isNaN(x)` → `Number.isNaN(x)` is not a rename.
  - `a && a.b` → `a?.b` only differs when `a` is `0`, `''` or `false`
  - What Sonar accepts for an ignored exception (S2486)
  - A super-linear regex (S8786) is fixed by leaving one way to match
  - Not everything Sonar asks for is taken.
  - The pages have a compile check now
  - A trim after a collapse needs no quantifier.
  - Check the lines you touch for other findings first.
  - Reading "ignored exception" findings found a real defect, #534:
  - A linear-time test should fail in seconds, not minutes.
  - An action nothing awaits ends in `.catch(reportActionError)`
  - Flatten a nested conditional without touching the template.
  - Compare the old and the new page in a browser, by hash.
  - A commit that only renames can be proved.
  - `esc()` keeps `replace()` with a global regex, in every page.
  - A large diff in a file makes CodeQL report that file's old alerts as new.
  - Left open in `scenarios.js` on purpose (33):
  - PR 4, the pages, is #527 (v1.11.206): 90 of 113.
