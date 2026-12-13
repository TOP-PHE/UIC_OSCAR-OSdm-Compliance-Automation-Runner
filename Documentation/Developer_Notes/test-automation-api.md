# The API for test automation

`/v1/api`: read-only API keys, Company API accounts and their sign-in, test requests, suites and results, the MCP server and the example client. Code: `Oscar_Server/src/api/routes/api.js` and `api-oauth.js`, `OSCAR_MCP/`, `OSCAR_API_TestTool/`.

- **An API account's assertion is timed on OSCAR's clock, and its token
  names its key** (#1367, 1.11.567). `lifetimeRefusal()`
  (`utils/clientAssertion.js`): `exp` at most `MAX_LIFETIME_S` +
  `CLOCK_TOLERANCE_S` after the check, an `iat` not later than the
  tolerance. **Never bound a lifetime by two values the caller writes**: `exp
  − iat` alone let an assertion with no `iat` live for years, and
  `jsonwebtoken` checks neither a future `iat` nor a maximum life unless
  asked. A token carries `key`, the id of the account's key that signed the
  assertion; `accountOf()` (`middleware/apiCaller.js`) refuses it once that
  key is revoked, so revoking a key ends its tokens and leaves the other
  key's. A token without `key` is one from before, good for its quarter of
  an hour. In a test, `jwt.sign()` writes its own `iat` unless
  `noTimestamp`, and with `noTimestamp` it removes one given: sign with
  `noTimestamp: claims.iat === undefined`. The token endpoint takes 30
  requests a minute from an address: a test file that asks many tokens is a
  file of its own.
- **A key of the API follows whoever deposited it** (#503, #1489,
  1.11.601). `depositorStands(userId, companyId)`
  (`api/helpers/keyDepositor.js`): an active Test Manager who
  `canUseCompany()` the key's company, read at each use. A read-only API key
  (`middleware/apiKey.js`) and a Company API account's public key use it: in
  `api-oauth.js` `keysOf()` (an assertion signed with such a key is an
  unknown key's, the same `invalid_client`) and in `apiCaller.js`
  `keyStillActive()` (a token already obtained stops too). Nothing is
  revoked: the keys list answers `state: 'not_usable'` with a note, and a
  Test Manager revokes the key and deposits it again. **A new kind of key
  or credential a Test Manager deposits for a machine goes through it.**
- **Read-only API keys (#503, PR 1 = 1.11.337).** A Test Manager makes a key
  for the company or provider of the request (`company-api-keys.js`,
  `api_key` migration 38; `utils/apiKeys.js` pure). `oscar_<8 hex>_<43
  base64url>`: the prefix finds the row, only the sha256 of the secret is
  stored, the key is answered once by the POST. **A key works under `/v1/api`
  only**: `requireAuth` refuses any `oscar_` bearer with a pointer there, and
  `routes/api.js` ends in its own 404 so a key never reaches another router or
  the page fallback. `requireApiKey` (`middleware/apiKey.js`) reads the
  Authorization header only, answers one 401 for every refusal, and checks at
  each call: not revoked, not expired, creator an active `test_manager` who
  `canUseCompany()` the key's company. The principal is `{ role: 'api_key',
  keyCompanyId }`: `canUserSeeRun()` gives it that one company's runs, not its
  providers' (`keyCompanyId`, not `companyId`, which the provider-access guard
  counts). Two rate limits: by address before the key, then per key.
  **PR 2 (1.11.338): the read routes** `runs`, `runs/:id`,
  `runs/:id/assertions`, `batches/:batchId`, `queue` (OpenAPI tag *API*).
  Every run goes through `visibleRun()` = `canUserSeeRun()` and not
  deleted / asked to delete / flagged (all three a 404, like none). Answers
  are built field by field (`runView()`), never from a row: no body, header,
  URL, log, endpoint, `error_message` or person. A query parameter that is
  not one plain value of its list is a 400 (Express 5 gives an array for a
  repeated one). Bodies and logs wait for a `bodies:read` scope.
  **PR 3: `OSCAR_MCP/`, a read-only MCP server** over stdio (own version
  0.1.0, no dependency, linted and tested in the required job like the
  simulator; not in `compatibility.json`). One tool per GET of `/v1/api`
  (`src/tools.js`), arguments checked before any call; `src/client.js` sends
  GET only, to `OSCAR_URL` only (`https`, `http` for loopback), under
  `/v1/api/` only, `redirect: 'manual'`, 4 MB / 30 s; the key is never
  written (tests check stdout and stderr). JSON-RPC by hand in
  `src/protocol.js` (initialize, ping, tools/list, tools/call), no SDK.
  **A new `/v1/api` GET needs its tool**: `mcp-end-to-end.test.js` pins the
  tools to the OpenAPI paths and runs the server against the real router.
- **The API for test automation (#1342; decisions D1–D4 in the issue, all
  the maintainer's, 2026-11-20).** A company's own CI launches tests and
  reads their results through `/v1/api`, as a **Company API account**,
  authenticated by OAuth client credentials with `private_key_jwt`; polling
  only (no webhook); results only (where it failed and warned, never bodies
  or logs). Six PRs, each listed in `compatibility.json` without moving
  `current_release`; the last one releases the programme with the news and
  the guide. **PR 1 (1.11.556): the account.** A user of role `api_client`
  plus `api_account` (migration 57: name, created_by, suspended_at/by;
  suspended = `users.status 'suspended'`), its company the distributor, its
  providers in `provider_access` (`MEMBER_ROLES` includes it, so
  `canUseCompany()` treats it as a tester). **It never has a session**:
  `sessionUser()` returns null for its role whatever the token, which is
  what keeps it from the ~30 page routes guarded only by
  `denyAdminAndCertifier()` (a deny-list); its password is a random bcrypt
  nobody knows, its e-mail `<slug>.<8 hex>@api-account.invalid`, sign-in
  answers 401 and `sendPasswordReset()` / the reset request make no link.
  `company-users.js` filters it out of every lookup (`role != 'api_client'`),
  `admin.js` answers 409 to any change of one (`router.use('/users/:id')`).
  Runs: it reads its own (`mayRead()`, `runScopeSql()`), testers read its
  runs (`COMPANY_WIDE_RUNNERS`). `/v1/company/api-accounts` (Test Managers;
  the distributor of the request's company) manages it; its OSDM
  credentials go through `api/helpers/credentialsInput.js`, shared with
  `PATCH /v1/me/credentials`, for the company the request names, which the
  account must be given (409). Page `api-accounts.html`; API Config opened
  as `profile.html?api_account=<uuid>` (`API_ACCOUNT_ID`,
  `credentialsUrl()`) edits only that account's credentials. **A new route
  that reads users by company decides whether an API account belongs in its
  answer.** **PR 2 (1.11.557): signing in.** `api_account_key` (migration
  58; PEM public keys, ES256 P-256 or PS256 RSA 2048+, two active,
  `fingerprint` = SHA-256 of the SPKI, base64url) and `api_assertion_jti`.
  `POST /v1/api/oauth/token` (`api-oauth.js`, mounted **before**
  `/v1/api`, whose router asks a key or token on every route): form only,
  `utils/clientAssertion.js` `verifyAssertion()` (alg from the allow-list
  only, so HS256-with-the-public-key and `none` fail), `aud` = token URL or
  `oscarBase()` (`APP_URL`; production never reads the Host header), jti
  once. The token (`utils/apiAccessTokens.js`) is HS256 with a key derived
  from `JWT_SECRET` ("oscar-api-access-token/v1"), so it never verifies as a
  session nor a session as it. `/v1/api` uses `requireApiCaller`
  (`middleware/apiCaller.js`: an `oscar_` key goes to `requireApiKey`) and
  `needScope('runs:read')`; `callerScope()` in `api.js` reads an
  account's own runs, by date through `idx_runs_user_queued` (migration 69,
  1.11.632; `database-and-performance.md`). Suspension sets `sessions_valid_after`: tokens issued
  before it stay dead after a resume. **Every refusal on `/v1/api` keeps the
  key's text** ("Missing, invalid, expired or revoked API key."), pinned by
  `api-keys.test.js`. **PR 3 (1.11.558): test requests.**
  `POST /v1/api/test-requests` / `GET /v1/api/test-requests/:id`
  (`api-test-requests.js`'s handlers, **registered on `api.js`'s own
  router**: `openapi-coverage.test.js` walks one router's stack, so a nested
  router's routes count as missing). Each `/v1/api` route names its scope
  (`read` / `write` in `api.js`); a method-wide check turned unknown
  routes into 403 and broke `api-keys.test.js`'s 404s. Every provider is
  checked first (`launchReadiness()` in `api/helpers/runLaunch.js`, shared
  with `POST /v1/runs`), then one batch per provider (`enqueueBatch()`);
  the account sees `visibleCodes()` (shared and ownerless scenarios).
  `test_request` (migration 59) holds the request and `batches` JSON; the
  Idempotency-Key row is inserted before queueing (unique (user, key)).
  Verdicts are `utils/testRequests.js` (pure): `not_a_result` for the
  runner's sentinels or a run with no check. The runner refuses a suspended
  account's queued runs. **An `/v1/api` path with a GET has no other
  method** (`mcp-end-to-end.test.js`), hence POST on
  `/test-requests` and GET on `/test-requests/{id}`; each new GET needs its
  MCP tool, and `OSCAR_MCP/tests` count and list the tools.
  **PR 4 (1.11.559): named suites** (`test_suite`, migration 60; unique
  `(company_id, lower(name))`). `utils/testSuites.js`: `suiteOf()`
  (selection and/or codes) and `suiteCodes()` (the selection's codes, then
  the listed ones the provider has; the rest `not_found`).
  `/v1/company/test-suites` (Test Managers write, members read), the Run
  page's card (`public/js/test-suites.js` reads the page's own top-level
  `runSelection`, so it is loaded **after** the page's inline script),
  `GET /v1/api/suites` (+ MCP `oscar_list_suites`), and `suite` in a test
  request (resolved by name in the account's company before planning).
  **A suite or selection keeps its base** (#1353, 1.11.563): `base: 'list'`
  is each provider's own run list at the launch (`selectionBaseOf()` in
  `api-test-requests.js`: the data file's `scenariosToRun` among the shared
  scenarios; none or ALL = every one), never a tester's personal list.
  `suiteOf()` and `requestOf()` forced `all` until then.
  **PR 5 (1.11.560): results.** `GET /v1/api/test-requests/:id/results`
  (`?format=junit`, `utils/junitReport.js`): per run `failures` (problem
  code from an error answer's body, the code only), `warnings`
  (`isWarningLine()` lines of `run_events`) and `deviations`
  (`knownDeviationOf()`, never also a warning), from
  `api/helpers/runDetail.js`, which keeps a **finished** run's detail (the
  runner stores everything before the final status; a new writer of a
  finished run's checks or log lines must forget it). The status route reads
  the detail of passing runs only, to tell `passed_with_deviation`.
  **PR 6 (1.11.561, release 2026.600 of the whole):** `OSCAR_MCP` 0.2.0
  signs in as an account (`src/auth.js`: JWS by `crypto.sign`, ES256 with
  `dsaEncoding: 'ieee-p1363'`, PS256 with salt length 32, which
  jsonwebtoken verifies; `mcp-account.test.js` proves both against the real
  endpoint), scope `runs:read` only. Guide *OSCAR - Test Automation API
  Guide*. **Each part's server version was listed without moving
  `current_release`; this one moved it.**
  **The example client, `OSCAR_API_TestTool/`** (#1349, no version, like
  `OSCAR_MCP`: own `package.json`, no dependency, linted and tested in the
  required job, in Sonar; not in `compatibility.json`). `src/oscar.js` signs
  in as the MCP server does, `src/run.js` asks, waits and reports; guide
  § 10 checks a set-up with it step by step and quotes its messages and the
  server's refusals (`runLaunch.js`, `api-oauth.js`): change those texts,
  change § 10 too. **Everything it prints goes through `printable()`**
  (`src/output.js`, #1472, 0.2.1): results hold text a provider gave, and
  the CI that runs the tool reads its output for commands (`##vso[…]`,
  `::name::`). `oscar-test.js` writes through `say` / `sayError` only (a
  test counts its `write(` calls); a new place that prints does the same.
