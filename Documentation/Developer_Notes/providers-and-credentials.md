# Providers, the OSDM endpoint and a tester's credentials

One company with several OSDM systems; whose the endpoint is to change; the API Config page; the token adapters; credentials tied to the endpoint they were saved for. Code: `Oscar_Server/src/api/helpers/provider-access.js`, `Oscar_Server/src/api/routes/company-providers.js`, `Oscar_Server/src/worker/auth-profiles.js` and `access-token.js`, `Oscar_Server/public/profile.html`.

- **Auth-profile dispatcher** (`worker/auth-profiles.js`): pluggable
  token-fetch adapters per vendor quirk — `oauth2_basic`, `oauth2_post`,
  `paxone_json`, `sqills_extension`, `custom` (user JSON template,
  case-insensitive `{{client_id}}`-style placeholders, optional
  `body_format:"raw"` for vendors whose token endpoint chokes on
  form-urlencoding special characters like `%`, #442). All credential fields
  are `.trim()`-ed both on store and at use-time (#440) — untrimmed
  paste-whitespace was a real, hard-to-diagnose 401 (CHAPS incident). Every
  token request is logged with a **default-deny secret mask** (#437): only an
  explicit allowlist of structural fields shows its value, everything else
  renders `***` / `(empty)`.
- **Three authentication modes: bearer, oauth2, subscription_key** (#1624
  part B). `AUTH_MODES` in `credentialsInput.js`. In `subscription_key` the
  key is the credential: `keyModeRefusal(stored, fields)` refuses a save
  that leaves the mode without one (the callers pass the stored row);
  `resolveAccessToken()` answers `''` once the key decrypts, else throws (no
  run starts); `missingCredentials()` asks for it at launch. **A caller of
  `resolveAccessToken()` that sends a request writes `Authorization` only
  with a token** (`osdmGet()`, `credentialTest.js`, `_postJson()`; a test
  reads the three). The runner sets no `OSCAR_ACCESS_TOKEN` and writes
  `__authMode` in the run's environment; the collection's
  `refreshAccessTokenIfNeeded()` asks nothing in that mode, and a 401 names
  the key when no token is set (`rejectionWords()` in `auth.js`,
  `credentialHint()` in `osdmCompliance.js`): only the words, never a check's
  name, which findings and drafts are keyed on (#735).
- **Credentials go to the endpoint they were saved for** (1.11.462).
  `tester_credentials.credentials_endpoint` (migration 48) is the endpoint's
  origin at the save; `credentialsEndpointProblem()`
  (`utils/credentialEndpoint.js`) makes `resolveAccessToken()` refuse when the
  company's endpoint now has another origin, so a changed endpoint never
  receives a tester's token or static credentials until the tester saves
  again. Any new path that sends a tester's credentials goes through
  `resolveAccessToken()`. Changing the endpoint drops the company's cached
  tokens. **Credentials saved while there was no endpoint are tied to
  none** (1.11.479): refused once an endpoint is set, until saved again
  (never tied at first use: whoever sets that endpoint would get them). Test
  fixtures that insert credentials call `tieToEndpoint()`
  (`tests/helpers/credentials.js`, also in `credentialsAsMigrated()`).
- **OAuth2 credentials go to the token address they were entered for**
  (#1647, 1.11.654). The client ID, the client secret and the extra
  credential are sent to the token URL, and a save that names none of them
  keeps those stored. `tokenAddressRefusal()`
  (`api/helpers/credentialsInput.js`, read by `credentialFieldsOf()` against
  the stored row) refuses a save that moves `token_url` to another origin
  (scheme, host, port) unless it names each stored value of
  `SENT_TO_THE_TOKEN_URL`, entered again or emptied. Those saved while there
  was no token URL are tied to none; another path on the same origin asks
  nothing. No column holds it: `saveCredentialFields()` is the only writer of
  these columns, so the rule holds at the save. **A new route that saves
  credentials passes the stored row to `credentialFieldsOf()`, and a new
  stored value that a token request carries goes in that list.**
  `credentials-token-address.test.js` runs both save routes against two
  stand-in token services on two addresses, and reads what the next token
  request sends.
- **The company's OSDM endpoint is the Test Manager's to change** (#544,
  v1.11.207). `companies.api_base` is company-wide: every run of every tester
  goes to it with that tester's token, and `PATCH /v1/company` used to take it
  from any member. The rule is `companyEndpointChange()` in
  `api/helpers/shared.js`, a pure function. It names `test_manager` and
  `administrator` itself: `isPlatformRole()` is also true for a certifier, who
  is only stopped earlier on that route by `resolveCompanyScope`. A tester who
  sends back exactly the stored value gets 200 with nothing written, because
  the page before 1.11.207 did that on every credential save and a page left
  open across an upgrade still does; keep that when touching the route. The
  audit event names the fields sent, not their values, and before this release
  every save by any role wrote one, so the log cannot show a past change.
  `tests/unit/profile-endpoint.test.js` runs an HTML page's own functions and
  `const` lines in a `vm`, the way `scenarios-load-guard.test.js` does for a
  script file.
- **The administration path of the registered simulator is no company's
  OSDM endpoint and no tester's token URL** (#1614, 1.11.641). That path
  (the address in `SIMULATOR_ADMIN_URL`, then `/admin`) is called by
  `services/simulatorAdmin.js` alone, with the administration key.
  `administrationRefusal(address, label)` there is the rule, and
  `isAdministrationPathOf(simulatorUrl, address)` its pure part: same host
  (case and a final dot apart), same port (the scheme's own when none is
  written), and a path that starts with the simulator's own path then
  `admin`, each segment read once decoded, in lower case, `.` and `..`
  followed. The simulator's providers (its address, then a provider's name)
  are addresses like any other. It is asked where an address is saved
  (`companyEndpointChange()`, so `PATCH /v1/company` and `POST
  /v1/company/providers`: 400; `credentialFieldsOf()` for the token URL) and
  again by every reader of a stored one, since one stored before the rule
  is still there: `refusedApiBase()` at the start of a run, `osdmGet()`,
  *Test my credentials*, the calls of Test Data, `resolveAccessToken()`.
  **A new reader of `companies.api_base` or of a token URL asks it beside
  `usableUrlRefusal()`.** The comparison is by name: another name of the
  same machine is not recognised, and the simulator's own count of wrong
  keys per address stays the answer there.
  `simulator-administration-address.test.js`; 14 changes that each take a
  part of the rule away fail it. The simulator's other addresses are its
  providers': `isSimulatorAddress()` says a company is on the registered
  simulator, for the count of runs by endpoint (#1827; `deployment.md`, on
  the alert on failed runs).
- **API Config is one page for the company and all its providers; "Working on"
  is for the working pages only** (#580, v1.11.220, maintainer feedback from
  the first real set-up). Configuration is a list: one section per company or
  provider, each saved on its own. Before, the page followed the selector, and
  the company's own card did not say what its credentials were for, so a
  second provider's credentials were typed over the first. Page only, no route
  changed. What holds it together:
  - **Every request of a section names its company or provider**
    (`inTarget(card)` adds `X-Provider-Id`). `nav.js` adds the selected
    provider only to a request that names none, so a request that forgot the
    header would silently act on whatever "Working on" says.
  - **The own company is read with an empty `X-Provider-Id`.** The server
    reads `''` as "names none" (`requestedProviderId`), and an empty header
    still counts as "named" for `nav.js`. Both halves are pinned by a test;
    change either and the company's section shows the selected provider.
  - **A section's fields are found by `data-f` inside the section, never by
    id.** The section is a `<template>` copied once per target, and
    `getElementById` would return the first copy's field. The template does
    carry ids, but only to tie each label to its field: Sonar types an input
    without a static `id` and `<label for>` as a *bug*
    (`Web:InputWithoutLabelCheck`, 12 of them failed the gate on the first
    push), and tying them by script is invisible to it. `addTarget()` makes
    those ids unique in each copy *before* the copy enters the page. Tests pin
    it: every id in the template is a labelled field, the rewrite comes before
    the insertion, and the script never looks a field up by id.
  - **A save re-reads its own section only.** Text typed in another section
    stays, and stays unsaved; that section is marked "not saved" and the page
    asks before it is left.
  - **A provider's name is text, never markup**: `textContent` in the section,
    `esc()` in the summary table. Checked in a browser with a provider named
    `Alpha <b>&`.
  - **Test my credentials** (#872): `POST /v1/me/credentials/test`
    (`me-credentials.js`, members only, 10 a minute per user) tests what is
    *saved* for `req.companyId`: `resolveAccessToken(…, { forceRefresh: true
    })`, then one `GET {api_base}/versions` with the run's headers
    (`services/credentialTest.js`: `urlPolicy`, `redirect: 'manual'`, 15 s,
    64 KB). `utils/credentialTestOutcome.js` (pure) classifies the answer and
    cleans the resolver's message: cut at ` Body: ` (two adapters quote the
    token answer, which may hold a token under another name) and every saved
    secret masked. The token never leaves the service; it writes only the
    token cache, as a run does. Audit `credentials_tested:<outcome>`. The
    page saves unsaved edits first (asked), and draws the result with
    `textContent` only (`showTestResult()`).
- **Providers: one company, several OSDM systems** (#540, PR 1 = v1.11.216;
  PR 2 the UI, PR 3 scenario copy with trip re-mapping). A provider is a child
  company (`companies.parent_id`) and reuses every per-company table by its own
  id; users only ever belong to top-level companies. Rules that will bite:
  - **One access rule, `canUseCompany()`** (`api/helpers/provider-access.js`):
    own company for every member; a child of it for the distributor's Test
    Managers, and for testers in `provider_access`. `enforceTenant` sets
    `req.companyId` from it and `canUserSeeRun` calls it. **Routes read
    `req.companyId`, never `req.user.companyId`**: `tests/unit/provider-access.test.js`
    counts every direct read in `src/` and fails on a new one; extend its
    allow-list only with a reason (user directory, `/me`, provider management).
  - **The provider travels with each request** (`X-Provider-Id` or
    `?provider_id=`), never in the body; there is no session-level "active
    provider". Absent = own company. Unknown or refused = 404.
  - **Credentials are per (user, company)** in `tester_credentials`
    (`utils/testerCredentials.js`); the token cache is written back to the same
    row. The `users.*` credential columns are dormant since migration 29 and are
    to be dropped by a later migration. Test fixtures that insert users with
    credentials call `credentialsAsMigrated()` (`tests/helpers/credentials.js`).
  - **The runner re-checks** (`refusedRunScope`): job company = run company, and
    the user may still use it. The run secret stays bound to the run's company.
  - A provider's endpoint goes through `companyEndpointChange()` like any
    company's; a duplicate within the family needs `allow_duplicate_endpoint`
    (audited). Deleting a provider is not built; deleting a distributor that has
    providers is refused. The administrator's two company routes answer 404
    for a provider (1.11.633, `access-and-sessions.md`).
  - **The pages (PR 2, v1.11.217) choose the provider per browser tab.**
    `nav.js` keeps it in `sessionStorage` (`oscar_provider`) and its fetch
    wrapper adds `X-Provider-Id` to a member's same-origin `/v1/` calls, except
    `UNSCOPED_PREFIXES` (`/v1/auth/`, `/v1/admin`, `/v1/company/users`,
    `/v1/company/providers`); a header the caller set wins. A 404 whose detail
    is exactly `Provider not found.` clears the choice and reloads. A new page
    needs nothing: any `fetch` through `nav.js` follows the selector. A request
    that does not go through `fetch` (a plain link to `/v1/...`) does not, so
    download routes must stay company-agnostic (`canUserSeeRun`) or be fetched.
    Pinned by `tests/unit/nav-provider.test.js`. `providers.html` is the Test
    Manager's page; it names the provider explicitly on each call.
  - **Scenario copy (PR 3, v1.11.218)**: `utils/scenarioCopy.js` (pure) +
    `routes/company-scenario-copy.js`. The target is the request's company, the
    source a body parameter checked with `canUseCompany()`. Trips are mapped
    once per entry and rebuilt with **`public/js/trip-apply.js`, the one
    implementation of "Apply test data"**: `scenarios.js` and the server both
    use it, so change it there only. Copied entries always get fresh ids, never
    an existing target entry (it may belong to others' hidden scenarios), and
    from `idAllocator()` (`datafileOwnership.js`, rule J, shared with the
    merge): not max+1 per list, which lands on a dangling reference. The
    write goes through `utils/datafileWrite.js`, shared with the Test Config
    save.
  - **A save from a stale load is refused (v1.11.219)**: `GET /datafile` sends
    an `ETag`, `PUT /datafile/json` takes `If-Match` / `If-None-Match: *` and
    answers 412 (`utils/datafileVersion.js`, pure). The version is of what the
    person sees: a tester's view with their run list, so colleagues' private
    saves do not conflict; `knownDeviations` left out, since the server
    rewrites it. **No header = go ahead**, for pages loaded before 1.11.219;
    do not make it required without a reason. The page sends it from
    `datafileSaveHeaders(datafileLoadedVersion)` (or the wizard's own load);
    a new save site in `scenarios.js` must too, and
    `scenarios-load-guard.test.js` counts the PUT sites. Upload, delete and the
    scenario copy are not checked, on purpose.
