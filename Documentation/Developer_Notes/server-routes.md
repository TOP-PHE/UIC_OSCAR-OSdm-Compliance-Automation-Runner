# Rules for any server route

The size of a body, the reading of another system's answer, the rate limit a read route names, and the OpenAPI entry every route needs. Code: `Oscar_Server/src/utils/bodyLimits.js` and `boundedBody.js`, `Oscar_Server/src/api/openapi/`.

- **A JSON body is 1 MB at most; the data file save reads its 5 MB after its
  authorisation** (#1371, 1.11.569). `utils/bodyLimits.js`:
  `generalJsonParser()` is the public app's only JSON parser and skips one
  request, `PUT /v1/company/datafile/json` (`isDatafileSave()`), whose own
  `datafileJsonParser()` sits in the route after the limiter and
  `authorizeDatafileWrite()`. **A new route that needs a larger JSON body
  gets a parser of its own after its authorisation, and its path in
  `isDatafileSave()`'s place**; `body-limits.test.js` lists the users of
  `datafileJsonParser()`. A test app whose own `express.json()` already read
  the body makes the route's parser a no-op, so route tests are unchanged.
  **supertest resets a request still being sent when an early answer comes**
  (`read ECONNRESET` for a 20 MB body refused before it is read): a real
  client gets its answer; test such a case with `app.listen(0)` and `fetch`.
  `ALLOW_PRIVATE_TARGETS` is said at each start and on Server Config
  (`server_info.private_targets_allowed`), with the bootstrap token's and the
  mail settings' notes: **a setting that turns a protection off is shown
  while it is on.**
- **An answer whose size OSCAR does not choose is read through
  `utils/boundedBody.js`** (M5 of the #221 review, 1.11.619).
  `readBody(res, max)`: the whole answer, a longer one an error with code
  `ANSWER_TOO_LARGE`. `readStart(res, max)`: its first `max` bytes, never an
  error for its size (the test of saved credentials). What is past the size
  is not downloaded. A caller with words of its own for an answer too large
  reads the code (`simulatorAdmin.js`, `aiConnector.js`); none holds a
  reader. Until then three services each had one, and an answer of exactly
  the size was refused by one of them. `bounded-answers.test.js` fails on
  `getReader(` in another file of `src/`, and on a file that calls `fetch(`
  without the module (but `alertmanagerConfig.js`: OSCAR's own
  Alertmanager). **A new call to another system reads its answer through
  it.** `OSCAR_MCP` keeps a reader of its own: a package with no dependency
  on the server. **In a fault campaign, a Jest failure that quotes a whole
  answer (64 MB here) overflows `spawnSync`'s buffer, and the status `null`
  reads as a run that hung**: write Jest's report with `--outputFile`.
- **A read route names its rate limit in its own chain; `/health` keeps its
  disk checks; the credential fingerprint is keyed** (#1377, 1.11.570). CodeQL
  reads a limit only where the route names it (`router.get(path, limiter, …)`),
  not one set with `router.use()` or in `server.js` for a whole router:
  `GET /health` (`healthLimiter`, 300 a minute), `GET /v1/auth/me`
  (`sessionReadLimiter`, 600, before `requireAuth`), `GET
  /v1/runs/:id/artifacts/:aid` (`artifactReadLimiter`, 300), `POST
  /v1/auth/logout` (`signOutLimiter`, 300, before `requireAuth`; 1.11.617).
  **The sign-out's limit is its own, never the sign-in's**: counted with
  `/login` it halved the sign-in budget of testers who switch accounts.
  `sign-out-limit.test.js` holds both ways, in a file of its own since it
  uses the limits up. `utils/healthChecks.js` `diskChecks()` keeps the data
  folder's write test and the free space for `KEEP_MS` (10 s, under the
  shortest probe period). **An answer anyone can read carries an error's code
  (`errorCode()`), never `err.message`**: the words can hold a path, and go to
  the log. `utils/credentialFingerprint.js`:
  `tester_credentials.cached_token_cred_fp` is `v2:` + scrypt salted with a key
  derived from `ENCRYPTION_KEY`, awaited (Node's thread pool, `COST` N 1024,
  2 ms). An HMAC there is still `js/insufficient-password-hash` for CodeQL,
  which reads a field named `oauth_*` as a password and any `createHash` /
  `createHmac` as a fast hash. A fingerprint of an earlier version never
  matches, so the token is asked again once (`isCurrentForm()` chooses the log
  line). **`access-token.js` held a raw NUL**: an editing tool had stored the
  typed escape as the character, git read the file as binary and showed no
  diff. Make such a character with `String.fromCodePoint()`;
  `credential-fingerprint.test.js` refuses a NUL in any source file, and a raw
  replacement character (U+FFFD, #1412): SonarCloud's scanner takes one for a
  wrongly decoded file and shows "problems with file encoding" on the project;
  its log names the file (`Invalid character encountered in file …`). **In Git
  Bash an argument that starts with `//` loses a slash** (MSYS path
  conversion): `export MSYS_NO_PATHCONV=1` before passing a comment line as an
  anchor. **On a pull request CodeQL reports on the changed lines only**
  ("Persisted N diff range(s)"); the whole reading is `main`'s next analysis.
- **The OpenAPI document (`/v1/docs`) describes every route** (1.11.453).
  `src/api/openapi.js` holds the older entries, `src/api/openapi/*.js` one
  module per area, merged by `mergePaths()` (a method described twice
  throws). `tests/unit/openapi-coverage.test.js` reads the routes from the
  routers mounted in `server.js` and the app's own handlers, and fails on a
  route without its entry or an entry without its route: **a new route needs
  its entry in the same PR.** Only the page fallback is left out.
- **The Server Config card says what runs, from `utils/serverFacts.js`; the
  open-source components are `utils/installedComponents.js`** (#1757,
  1.11.687). `server_info.version` was the constant `'1.0.0'` from the
  page's first day: nobody had set the card beside `/health`, which has
  answered the real version all along. A new fact of the card is a member of
  `serverFacts()`.
  - **The list is read from what is installed, not from the repository**:
    npm's own list beside the packages (`node_modules/.package-lock.json`,
    with each licence; the image holds no `package-lock.json` of the server),
    Bruno's found from the real file of `BRU_CMD`, `process.versions`, the
    vendored script's `NOTICE.md`, dpkg's status file. Read once for the
    life of the process: a new image is a new process.
  - **A name, a version and a licence are other people's text.** `plain()`
    keeps each to one short line, the page draws each through `esc()`, the
    workbook writes text cells. No path of the server is answered: a test
    looks for the installation's folder in the answer.
  - **In a container the system is the image's.** The machine's own (a
    Docker host's Ubuntu, its Docker, its proxy) is not visible from the
    server, and is never brought in by mounting the host's files: a host
    fact belongs to the daily check of the host.
  - **The workbook is an export** (#1682): `asDownload(req, res,
    'components', …)` writes its audit line (`components_downloaded`, under
    no company) and names the file. The first run of the whole suite
    refused the header written by hand: `export-audit.test.js` lists every
    place that writes it. What the panel reads to draw itself is no export.
  - **The workbook is a plain link, not a fetch**: an administrator's route
    names no company, and the session cookie goes with a navigation of the
    same site. A route a provider's choice changes is fetched instead.
  - **A list's file is opened once** (`textOf()`): its size is checked and
    its text read on that opening. Checked by name, then read by name, is
    two looks at what may be two files: CodeQL said so on the pull request.
    A test hands an `io` whose `open` gives the handle.
  - **dpkg's state is the third word of `Status:`.** A pattern on
    `installed$` took `half-installed` for installed; the first run of the
    tests showed it.
  - **Administrators only, and a read**: `recent-code-routes.test.js` asks
    nothing of a route that does not write.
