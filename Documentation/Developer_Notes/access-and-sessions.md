# Accounts, sessions and who may read what

How an account is made, signs in and keeps its session; two-factor authentication and the pauses of the sign-in; what an administrator may and may not do; the bootstrap route and the mail settings; and `canUserSeeRun()`, the one rule for reading a run. Code: `Oscar_Server/src/api/routes/auth.js` and `admin.js`, `Oscar_Server/src/api/middleware/auth.js`, `Oscar_Server/src/api/helpers/run-access.js`.

- **An administrator's sensitive action asks for a recent code** (#1695,
  1.11.671; maintainer 2026-12-24: the list of actions and the ten minutes).
  `api/middleware/recentCode.js` `requireRecentCode` is the first of the
  route's own chain, after the router's `requireAuth`: without a code given
  in the last ten minutes **in that session** it answers 403 with `code:
  "mfa_code_needed"`, and nothing is read or changed. `utils/recentCode.js`
  keeps, in memory, the session's id (the token's `jti`, `req.sessionJti`
  set by `requireAuth`) with its account and until when. It is written by
  `issueSession(…, { mfa: true })` (the sign-in's code counts, so the CI's
  scripts act right after signing in) and by `POST /v1/me/mfa/code`
  (`checkCode()`: taken once, the pause of the codes; audit
  `mfa_code_given`). A code per action would not do: a code is taken once,
  so two actions in a row would wait for the next code. **An account
  without a factor is asked nothing** (as `sessionUser()` for #1414: tests
  sign administrator tokens for accounts without one; the sign-in is the
  only way to a session, and it ends in the set-up). **A new administrator
  route that writes names the guard, or goes in `NOT_ASKING` of
  `recent-code-routes.test.js` with its reason**; one that asks goes in
  `ASKS` of `openapi/code-asked.js`, which writes the sentence and the 403
  into its OpenAPI entry (`withCodeAsked()`). A test that signs a session
  by hand for an account **with** a factor and calls such a route gives it
  a `jti` and calls `RecentCode.note(jti, userId)`. Pages:
  `public/js/code-prompt.js`, loaded right after `nav.js` by every page
  whose scripts name `/v1/admin` (a test), wraps `fetch`: on that refusal
  it asks for the code in a `<dialog>` made with text only, gives it, and
  sends the request again (a text address and a text body only; requests
  refused together share one window). The script is a plain IIFE: the size
  rule counts a factory function handed to a wrapper, not an IIFE.
- **The administrators are told by e-mail of a sensitive administration
  action** (#1657, 1.11.659; the first of these notices are #1612 and #1614).
  `api/helpers/adminNotices.js`: `tellOfAction(req, { subject, done,
  concernedId, page })` tells the other administrators in use
  (`tellAdministrators()`: active, password chosen, but the one who acts and
  the account concerned) and the one who acts at its own address
  (`tellActing()`); each notice ends with `whenAndFrom(req)`, the address
  being `originOf(req)`'s, the audit line's own. Called for: a second factor
  reset (any account), a platform account approved, the session secret
  replaced, a Server Config save (`configChangeNotices()`: the names of the
  settings whose stored value changed, `storeSetting()` now answers that; a
  save that changes nothing tells nobody), a company deleted, and the seven
  writes of `admin-simulator.js`. `tellInvitationTakenUp(req, user)` (the
  password-choice route of `auth.js`, when `invited_until` was set):
  every administrator but that account. `tellAlertRecipients(req, before,
  after)`: the addresses the list held and holds, each its own status, no
  administrator named, no other address. **Never awaited, never thrown**
  (`mail()`); **no secret and no setting's value in a notice**: pass names.
  **A new sensitive administration action calls `tellOfAction()` beside its
  `auditLog()`**, and gets its row in `admin-action-notices.test.js` and in
  the Server Admin Guide, 13.11. The command-line factor reset sends nothing
  (it opens the database alone).
- **Who is told of an account invited, deleted or given another role is
  `api/helpers/adminAccountNotices.js`; `routes/admin.js` keeps the routes
  and what they refuse** (#1728, 1.11.707). The thirteen functions that tell
  a company, its Test Managers, the owner of a platform account and the
  other administrators (`tellCompany()` to `tellOfRoleChange()`, 179 lines)
  moved as they were, with `COMPANY_ROLES`, the set of a company's two
  roles, which the routes read from there. The routes call four of them
  (`platformInvitedNotice()`, `namedTestManagerNotice()`,
  `tellOfRoleChange()`, `tellOfDeletion()`); the module exports those and
  the set, nothing else. **A new notice about an account is written there**,
  and exported only when a route calls it; what a sensitive action tells the
  administrators stays `adminNotices.js`, which the module requires. Neither
  requires a route. **A send that fails there is logged under `admin`**, the
  name these lines had (`admin-account-notices-module.test.js`, which also
  fails when a notice is written again in `admin.js`).
  **How the move was proved** (scratch files): each side is a process that
  loads one tree's `routes/admin.js` with the mailer, the log and the reads
  of the database recorded, one clock, and the private functions within
  reach (a line added to the file as it is loaded: nothing is exported for
  it). 27 calls made as the routes make them and 6,000 drawn from a seed
  over 60 sets of accounts (roles of before, accounts invited or on hold, a
  company that is gone, a mailer that refuses, throws or refuses late, a
  request without an address, OSCAR with and without an address of its own)
  do the same on both sides: what each answers or throws, 5,656 e-mails, the
  lines of the log, 7,900 reads. A row dated by the database's own clock is
  given its date by the seed, or two runs of the same code differ. No line
  of the module is left unreached (V8's coverage); of 187 faults, one at a
  time with two unchanged copies, the comparison sees 184, and the routes'
  tests the three in the line `admin.js` keeps for its own routes.
- **An audit line says where it comes from** (#1656, 1.11.658).
  `utils/requestOrigin.js` (no module of the server loaded: the command-line
  tools use it): `originOf(req)` is the address the trusted proxy saw
  (`req.ip`, never a header the caller writes) and the browser, kept to 512
  characters; `withoutRequest(why)` is the origin of a line no request is
  behind: no address, and `(no request: <why>)` in place of the browser.
  `auditLog(userId, companyId, email, eventType, from)` takes the request as
  its fifth argument, or `withoutRequest('…')`; with neither the line is
  written as `(no request: not said)`. **A new audit call passes `req`**, and
  a helper that audits takes the request from its caller
  (`dropLapsedInvitation(email, by, from)` in `utils/accessRequests.js`).
  **A new writer of `auth_events` writes `ip` and `user_agent`**: the four
  writers are `auditLog()`, `logAuthEvent()` (the sign-in lines, which read a
  request through the same `originOf()`), `utils/intrusion.js` (`found in a
  run`) and `cli/reset-mfa.js` (`a command on the server`). A line written
  after the answer reads the request before it (`afterAnswer()` in
  `routes/auth.js`). `request-origin.test.js` reads every call of `src/` from
  its syntax tree (espree, which loads under Jest; ESLint's API does not) and
  refuses a call with four arguments, a made-up origin or an empty reason;
  `audit-origin.test.js` goes through audited routes of six route files
  behind a proxy (a JSON body, a file sent as a form, no body). No
  per-request context (`AsyncLocalStorage`) was used, on purpose. It was
  tried on a scratch app, and its store does come through Express 5's
  parsers; it was left out because on Node 22 it is built on async hooks,
  which run at every asynchronous step of the one thread (not measured
  here), and because it hides where a line gets its origin.

- **An export writes its audit line through `api/helpers/exports.js`**
  (#1682, 1.11.666). An export is a file OSCAR serves to be kept, or the
  results of a test request read through the API; what a page reads to draw
  itself is not one. `asDownload(req, res, kind, { companyId, what, filename,
  inline, by })` writes the line, then names the file in the answer;
  `noteExport(req, kind, about)` writes the line alone (the API's results,
  the stored data file read at `/data/<name>` by a person). `EXPORTS` gives
  each kind its event. Since #1722 (1.11.679) the name is written through
  `quotedFileName()` (`utils/fileNames.js`): printable ASCII without the
  quote and the backslash, any other character an underscore, 200
  characters at most, `download` when nothing is left; a name made by
  `fileNameFor()` or a stored file's name is unchanged by it, and the one
  header written by hand (`GET /v1/company/datafile`) uses it too.
  **A new download goes through `asDownload()`**:
  `export-audit.test.js` refuses a quoted `Content-Disposition` in `src/` but
  in the places of its `BY_HAND` (the helper itself; `GET /v1/company/datafile`,
  Test Config's own read), pins where each kind is noted (`NOTED`: a call
  added or removed fails), and asks each call for a kind written in so many
  words. Rules of a line:
  - `companyId` is the company or provider whose data it is, whoever takes it
    (a certifier, the operator of a shared run);
  - `what` is an identifier or a word (`plainWhat()`), **never a file's name**:
    a report's name holds its scenario's code;
  - `by` when the route keeps its account elsewhere than in `req.user` (the
    routes of `server.js` and of `runCalls.js`);
  - the same export by the same account from the same address is one line
    for `SAME_EXPORT_MS` (ten minutes, counted from the line written; kept in
    memory, 5,000 at most; a clock that went back writes);
  - it never throws: an export is not refused for its line.
  `sendBatchReports()` takes `begin(fileName)`, the route's `asDownload`,
  called when the first report is about to be sent: an archive refused or
  empty writes no line. In a handler at the complexity limit, a choice the
  line needs is made outside it (`formOfRunFile()` in `server.js`).
  **Each route's own test file reads the line its export wrote**
  (`tests/helpers/export-lines.js`: `linesAddedBy(kind, companyId, act)`
  forgets what was remembered, then answers the lines added). **A route under
  a rate limit is not asked once more for it**: `coverage-routes.test.js` and
  `api-test-results.test.js` read, at the end of the file, what their own
  downloads left (three more requests answered 429). **A test file that
  deletes its users deletes their `auth_events` lines first**: the line names
  its user, and the deletion ended "FOREIGN KEY constraint failed" as a
  suite that failed to run.

- **The periodic review of the accounts is `utils/accountReview.js`, read by
  one route** (#1684, 1.11.668). `GET /v1/admin/account-review?days=`
  (`admin-account-review.js`, administrators, mounted before `/v1/admin`)
  fetches the rows and calls `reviewOf(rows, options)` (pure): `noOrigin` /
  `noOriginBefore`, `adminsWithoutSecondFactor`, `notSignedIn`, `waiting`,
  `keys`, `roleDiffers`, each `{ count, lines, cut }` (`MAX_LINES` 500) with
  `counts` beside. It changes nothing and writes one line per reading
  (`account_review_read:<days>d`). Page `admin-review.html` +
  `js/admin-review.js` (`SECTIONS`, drawn as text nodes; its words are pinned
  to the module's lists by `admin-review-page.test.js`). Rules to keep:
  - **A route that makes an account writes a line of origin, and the line's
    name goes in `ORIGIN_LINES`** (its `role`: where the line says the role
    given, a place among its parts or the role itself); a line that changes a
    role goes in `ROLE_LINES`. Without it the account is listed as made
    outside OSCAR's pages. The bootstrap route writes
    `bootstrap_account_created:<address>:<role>` since then
    (`noteBootstrapAccount()` in `auth.js`, apart from the handler, which is
    at the complexity limit).
  - **The lines are read by name through the index on `event_type`**
    (`linesNamed()`: from `<name>:` to `<name>;`, the character after `:`),
    never by a `LIKE` over the whole audit log.
  - An account is matched by its address in small letters (a Company API
    account by `id:<user id>`); the first line of origin by id is the
    origin, the latest line that says a role is the role. An account made
    before the first line of origin of all is said apart, not as a finding.
  - **A key is shown by its dates only**: the first eight characters of its
    id, its company, who deposited it. Never its name, its prefix, its hash,
    a public key or a fingerprint (the route's test looks for each). A key
    that no longer works (revoked, expired, its account on hold) is left
    out. `depositorStands()` is the rule of #1489, unchanged.
  - Dates of the database (`YYYY-MM-DD HH:MM:SS`, UTC) and ISO dates are
    both read by `msOf()`; a date that does not read is no date, never 0.

- **Access is asked, checked twice, then given; no company list is public**
  (1.11.465, maintainer decision 2026-11-05; replaces #449's dropdown).
  `utils/accessRequests.js`, table `access_request` (migration 49, one open
  request per e-mail): a visitor sends name, e-mail and the company *typed*
  (`POST /v1/auth/register/request`, the same answer whatever exists; an
  e-mail with an account gets nothing), confirms the e-mail by a click
  (`/register/confirm`, no account, no password), an administrator places it
  in a top-level company or refuses it (`/v1/admin/access-requests`), a Test
  Manager of that company confirms it as tester or Test Manager, or refuses it
  (`/v1/company/users/access-requests`). The account is made with an unusable
  password and a `password_reset_tokens` link (72 h, `reset-password.html?
  welcome=1`): nobody but its owner knows the password. **The administrator
  alone creates only the first Test Manager** of a company with none, and only
  with `first_test_manager: true`; it approves a user left `pending` by the
  old flow only there too. Notices go through `sendAccessNotice()`, never
  awaited: Manage Users' *Access Requests* card is the reliable signal.
  A refused request is deleted (the audit log keeps it).
  **The confirmation e-mail carries nothing typed** (1.11.480: it goes to an
  address nobody confirmed); a confirmed request is not replaced
  (`createRequest()` in `accessRequests.js`).
  **The two public forms count their e-mails per address** (#1497, 1.11.604,
  migration 68; maintainer 2026-11-30). A request that is not confirmed
  **gives way** to what is typed now (before, a first request typed by
  anyone held the address for a day): a new link, three e-mails a day per
  address (`access_request.mails`, `mails_since`); past that nothing is
  sent, but what is typed is kept and the last link stands for it, which is
  why `register/check-token` answers the name too and the page shows it.
  The reset form sends an address three e-mails an hour
  (`users.reset_mails`, `resetLinkFor()`), and deletes only reset links
  (`password_reset_tokens.welcome = 0`): **an invitation's link is never
  undone by the form**, and a password chosen with either link deletes every
  link of the account. **A new address is plain ASCII**
  (`utils/emailAddress.js` `isPlainAddress()`, in the four validator chains
  where an address comes in and in the administrator's e-mail change); the
  sign-in and the reset form take any address, so an account made before
  keeps working. A test of either form that sends more than five requests
  sets `trust proxy` and an `X-Forwarded-For` per request: the forms' own
  limit is per IP address.
  **The administrator sees unconfirmed requests too** (1.11.469): greyed,
  with their link's expiry (`link_expires_at`, never the token), refuse
  only, and no e-mail to an address nobody confirmed.
  **Invitations, not passwords** (1.11.466): `POST /v1/admin/users` and
  `POST /v1/company/users` refuse a password and call `invite()`; an
  administrator's invitation into a company with a Test Manager becomes an
  assigned request (`placeInCompany()`, 202). **A first Test Manager only
  into a new company** (`isNewCompany()`: one that holds nothing, further
  down; **and no provider**, #1460: a provider is a company of its own,
  with its own runs and files), for an invitation and an access request:
  otherwise the administrator could empty a company and bring in its own.
  On a company account the administrator changes no e-mail, moves no one
  into a company and names no Test Manager where one is
  (`companyAccountRefusal()`, 409), and neither sets nor receives a
  password (`reset-password` / `generate-reset-link` 403; `send-reset` mails
  the owner). **The password and the e-mail of every account are its
  owner's since 1.11.592** (#1460): `reset-password` answers 403 whatever
  the role, an e-mail change 409 for a certifier or an administrator too,
  and `generate-reset-link` only answers on a server with no mail server
  configured (`isSmtpConfigured()`), for a platform account. A company
  account is not made a certifier or an administrator (409: it would leave
  its company's rules; the person is invited as one), and the owner of a
  platform account is told when its role changes (`roleChangeNotice()`,
  never awaited). A new admin route that acts on someone else's account
  goes through `companyAccountRefusal()`, or says why it need not.
  **A Test Manager changes no account's e-mail either** (1.11.472,
  `PATCH /v1/company/users/:id` 409; the same e-mail passes). Certifiers, like administrators, belong to the platform
  company (migration 50), named UIC since 1.11.467 (migration 51; slug
  `platform-root` unchanged). **Two companies never share a name** (1.11.470,
  `nameTaken()` in `admin.js`, any case; providers excluded; keeping one's own
  name passes). `denyAdminAndCertifier`/`requireTestManager` live
  once in `api/helpers/shared.js`.
- **A browser's session is the httpOnly cookie alone** (#1466, 1.11.594).
  - **The cookie's name and attributes are `utils/sessionCookie.js`**:
    `__Host-oscar_session` in production (Secure, `Path=/`, no `Domain`: only
    OSCAR's own host can set it), `oscar_session` elsewhere (plain http, where
    a browser refuses the prefix). The earlier name is not read in
    production. Read the cookie through `sessionTokenOf(req)`
    (`middleware/auth.js`), set and clear it through `setSessionCookie()` /
    `clearSessionCookie()` (`helpers/sessions.js`): never by name.
  - **No page keeps or sends the session token.** `nav.js` removes a stored
    `oscar_token` on every page; `authHeaders` in `admin.js` and
    `scenarios.js` is empty. An answer that renews the session of a signed-in
    user sets the cookie and carries no `token` (`renewedSession()` in
    `me-mfa.js`); only the sign-in answers do, for tools. **A new route that
    issues a session to a signed-in user does the same.**
  - **A write names OSCAR's own origin, or none** (`middleware/sameOrigin.js`,
    ahead of the body parsers): the `Origin` of a POST, PUT, PATCH or DELETE
    must be the host asked (`Host`, `X-Forwarded-Host`), `APP_URL`'s, or one
    of `ALLOWED_ORIGINS`; hosts are compared, not schemes. No `Origin` passes
    (not a browser), unless `Sec-Fetch-Site: cross-site`. `SameSite=Strict`
    does not stop a page of another host of the same domain: this does.
  - **A form body is read by `POST /v1/api/oauth/token` only.** A new route
    that takes a form mounts its own `express.urlencoded`.
  - **A file a run wrote is served through `asRunDocument(res)`**
    (`utils/runDocument.js`): `sandbox` in its policy, so an origin of its
    own and no script. There `'self'` is no longer OSCAR: an HTML report must
    hold what it shows. `withInlineIcon()` puts the one image the collection's
    report loads (`/oscar-icon.svg`) in the document; a test fails when the
    report writes another `<img>`.
  - **To check pages in a browser** on a throwaway server: sign in through
    the form (seed users with a real bcrypt hash), or in development set
    `document.cookie = 'oscar_session=<a JWT signed with the stored secret>'`
    and `localStorage.oscar_user`. Production mode works on
    `http://localhost` (Chromium takes a `__Host-` cookie there). With
    `MSYS_NO_PATHCONV=1`, curl writes to `nul`, not `/dev/null`.
- **The session secret and the link tokens are not in the database in
  clear; the two public forms answer first** (#1477, 1.11.598).
  `utils/sessionSecret.js` keeps `JWT_SECRET` in `server_config` under
  `colEncrypt()`: `load()` at start (`made` / `converted` from a clear value /
  `replaced` when this `ENCRYPTION_KEY` cannot read it / `read`),
  `replace(by)` for the rotation route. **A test or a script that needs the
  secret reads `process.env.JWT_SECRET` in the server's process, never the
  table.** `utils/linkTokens.js` `keptToken()` is the SHA-256 every writer
  stores and every reader looks up for `password_reset_tokens.token` and
  `access_request.token` (migration 64 converts the rows of before, by
  length: a UUID has 36 characters, a hash 64). **A test reads a link where
  the server hands it to the mailer** (`tests/helpers/sent-links.js`
  `watchSentLinks()`: `AccessRequests.noticeActivated`,
  `mailer.sendPasswordResetEmail`), never from the table. `POST
  /v1/auth/register/request` and `/password-reset/request` call `res.json`
  with the generic answer, then do everything in `afterAnswer()`
  (`setImmediate`): the user lookup, the row, the mail. No 503 any more: a
  mail that fails is logged, and an access request that was not sent is
  dropped (`dropUnsent()`). A developer's server with no mail server is the
  one exception (`linkIsAnswered()`: the link is the answer; what a
  developer's server is, further down). Tests wait with
  `authRouter._afterAnswers()`. **The sign-in pause (#1421) is unchanged**:
  its rules are the maintainer's (a reset is the only way to lift it).
- **Small rules from the review's low findings** (#1482, 1.11.599):
  - **A link in an e-mail is `linkTo(req, '/page.html')`** (`helpers/shared.js`):
    `APP_URL`, and the request's host on a developer's server only (no
    `APP_URL` elsewhere = no link). `link-to.test.js` counts the
    `req.get('host')` left.
  - **Every refusal of `GET /data/<name>` is 404**, a company's like a
    provider's, on both ports.
  - **A finding's `created_by` is the signed-in person**; a body's
    `createdBy` is a source label, stored as "label (entered by e-mail)".
  - **A shared run** (#901): a text field added to a route it reaches goes
    through `sharedTextOf()` (checks and requests: `shownTexts()`), and the
    distributor's name written into a file goes through `nameAs(name,
    'html' | 'json')`.
    **A request's name and address are answered in four places**, each
    through `shownTexts(row, REQUEST_TEXTS, shown)` (1.11.630): its line in
    the checks, its line in the list of requests, the request read by
    itself, and there the request it follows and those that follow it.
    `run-shares.test.js` holds `READS`, the reads a shared run has, to the
    routes of `runs.js` that call `readableRun()`, and asks each as both
    companies: **a read added there is added to `READS`**, with what is
    asked of it, and a text added to a read is seeded with an address.
    An address is replaced where it is in the text, whatever its letters
    (#1616, 1.11.643): the entry on it in `database-and-performance.md`.
  - **A test request's answer reads what the account may still read**
    (`batchesOf(row, user)`): no deleted run, a provider it was taken off is
    `withdrawn` and makes the request `incomplete`.
  - **`cleanTokenError()` masks every form of a saved secret**
    (`secretForms()`: URL-encoded, base64, the Basic pair); any line that
    quotes a token failure goes through `tokenErrorText()`.
  - **A route that asks the account's password counts it in the sign-in
    pause** (`passwordRefusal()` in `me-mfa.js`: `LoginLock.beginAttempt()`,
    `finishAttempt()`, `tellOwner()`); never a bare `bcrypt.compare` there.
- **A session follows the stored user** (1.11.455). `sessionUser()`
  (`middleware/auth.js`) reads the user at each request: missing, not
  `active`, another role or company than the token's, or a token signed
  before `users.sessions_valid_after` (migration 46) is a 401. Any new code
  that changes a password, role or company sets `END_SESSIONS_SQL` in the
  same UPDATE. **A test token must stand for a stored user** with that role
  and company, or the route answers 401.
- **Two-factor authentication** (#1414; maintainer 2026-11-23: required for
  administrators, and for certifiers since 1.11.633 (maintainer 2026-12-10,
  see the entry on what is another administrator's to do), offered to every
  other account, TOTP, no recovery codes:
  another administrator resets it, a command on the server for the last
  one; a QR code without dependency). **PR 1 (1.11.577)**:
  `utils/totp.js` (RFC 6238, base32, `otpauth://`; `verifyCode()` takes one
  step either side and never a step at or before `lastStep`) and
  `utils/qrCode.js` (byte mode, level M, versions 1–40, SVG / `data:` URL),
  pure, unused until PR 2. `qr-code.test.js` compares all 40 versions and 8
  masks with segno through `tests/helpers/qr-reference.json`, made by
  `scripts/qr-reference.py` (not run by CI; segno on `PYTHONPATH`). **segno
  1.6.6 adds a 0x00 codeword when the stream ends on a byte boundary**
  (`8 - length % 8` without `% 8`); the script puts that right, so regenerate
  through it, never with plain segno. The auto-chosen mask is not compared:
  encoders read penalty rule N3 differently.
  **PR 2 (1.11.578): the flow.** `api/helpers/mfa.js`: after a right
  password `/v1/auth/login` answers `{ mfa: 'verify' | 'setup', mfa_token }`
  for an account with a factor or a role in `REQUIRED_ROLES`
  (administrator, certifier); `/v1/auth/mfa/verify`, `/mfa/setup`, `/mfa/setup/confirm`
  go on. **The challenge is signed with an HMAC of `JWT_SECRET`
  (`oscar-mfa-challenge-v1`) under audience `oscar-mfa`**: never a session,
  and a session never a challenge. Sessions are made by
  `api/helpers/sessions.js` `issueSession()` only (moved out of
  `routes/auth.js`); one that went through the factor carries `mfa: true`,
  and **`sessionUser()` refuses a session without it when
  `users.mfa_enabled_at` is set**. It is not checked by role on purpose: 34
  test files sign administrator tokens without it. Migration 62 ended the
  administrators' sessions instead, and the sign-in is the only path to one.
  `checkCode()` reads the row again and keeps `mfa_last_step` (no code
  twice). A malformed code does not count. **Wrong codes are paused under
  the rules of the sign-in's pause** (#1493, 1.11.603, migration 67;
  maintainer 2026-11-30): `checkAgainst()` reads and writes a state of
  `utils/loginLock.js` (the tenth wrong code answers 429 with `lockedNow`,
  doubling to 24 h, `Mfa.tellOwner()`). The count is the account's
  (`users.mfa_failures…mfa_lock_level`), or the browser's own
  (`known_browser.code_*`) **only when that browser signed in with a code**
  (`browser.codeProved`, set by `issueSession(…, { mfa: true })`): a browser
  known by a password or by a reset would otherwise give a fresh count of
  codes to whoever can reset the password. For the same reason **a password
  reset lifts no pause of the codes**, and the browser that carries a reset
  keeps its row (`forget(address, { except })`). Only time or
  `removeFactor()` lifts it (`forgetCodes()`; the CLI runs
  `FORGET_BROWSER_CODES_SQL`). `checkCode()` and `confirmSetup()` take
  `{ browser, nowMs }`. Pinned by `code-pause.test.js` (twelve mutations). `/v1/me/mfa` (+ `/setup` with the
  password, `/confirm`, `DELETE` with password and code). Turning the factor
  on or off ends the sessions and answers a new one. **A wrong password or
  code answers 403, never 401** (nav.js signs out on 401). Admin
  `POST /v1/admin/users/:id/mfa/reset` (audit `mfa_reset:<email>`, e-mail
  `sendAccountNotice()`). `src/cli/reset-mfa.js` for the last administrator
  opens the database alone (`utils/mfaReset.js` holds the SQL both use).
  Pages: `public/js/mfa-setup.js` (DOM only, a QR used only when it is an
  SVG `data:` URL of base64), the sign-in steps in `index.html`,
  `account.html` (the e-mail in the menu bar), the *2FA* badge and *Reset
  2FA* in `admin.html`. **Ending sessions works to the second**: a token
  signed in the second they end stays valid, as for a password change. The
  tests wait for the next second (`nextSecond()` in `two-factor.test.js`).
  CI: `OSCAR_Deploy/kubernetes/ci/totp.sh` (RFC 6238 in bash) lets
  `smoke.sh` set up the first administrator's factor (its secret goes in the
  account file) and `check-monitoring.sh` sign in with it.
  **The app's entry names the server** (#1418, 1.11.580): issuer
  `OSCAR (<host>)` from `APP_URL` (`issuerFor()`; `OSCAR` alone without it
  or for a host that is not a plain name, an IPv6 address holding colons).
  `otpauthUri()` writes every value with `encodeURIComponent` (a space
  `%20`, as the Key Uri Format's own example), never `URLSearchParams`'
  `+`. Nothing is stored: an entry made before keeps the name `OSCAR`.
- **The sign-in is locked per e-mail address** (#1421, 1.11.581; maintainer
  2026-11-24): ten wrong passwords in 15 minutes lock it 15 minutes,
  doubled within a 24-hour series, 24 hours at most; every password is
  refused meanwhile, before bcrypt runs. Rules `utils/loginLock.js` (pure),
  table `login_lock` (migration 63, SHA-256 of the address, `expires_at`)
  in `api/helpers/loginLock.js`. **An address without an account is counted
  the same way and must answer the same** (a test compares statuses, waits
  and bodies): never answer from whether the account exists. An attempt is
  counted at `beginAttempt()`, before the `await`, and taken back by
  `finishAttempt(ok)`, so attempts in flight cannot pass the limit. Only a
  password reset carried through lifts it (`clearLock()`).
  **A browser that has signed in to the account has a count of its own**
  (#1487, 1.11.600, migration 65; maintainer 2026-11-30, who keeps "no lift
  by an administrator"). Cookie `__Host-oscar_browser`
  (`utils/browserCookie.js`: one random token per account, five at most, 90
  days from the last sign-in; no access), table `known_browser` (SHA-256 of
  the token and of the address, and the count's own columns),
  `api/helpers/knownBrowsers.js`. `issueSession()` keeps the browser
  (`remember()`, which never throws), so a password alone never does when a
  code is asked. **Every `beginAttempt()`, `finishAttempt()` and
  `tellOwner()` takes `{ browser }`, what `KnownBrowsers.of(req, address)`
  answered**, looked up before any account is read and the same way for an
  address without one; a new route that asks the password does the same. A
  reset calls `clearLock()`, `forget()`, then `remember()` for the browser
  that carried it through. An account keeps twenty browsers, those that
  never came back with their cookie going first (`trim()`). Pinned by
  `known-browsers.test.js`: nine changes that each take a rule away fail it.
  **A sign-in from a browser the account had not used tells its owner**
  (#1668, 1.11.661). `remember()` answers `{ isNew }`, or null when the
  browser could not be kept (nothing is said of a browser nothing is known
  of). `issueSession()` then, for a sign-in only (`signIn`; never a session
  renewed by the account page), writes the line `login_new_browser` and
  calls `tellOwnerOfNewBrowser()` (`api/helpers/newBrowserNotice.js`): when,
  the address of `originOf(req)`, the browser's own name cut to 200
  characters, whether a code was given, and a link made by `linkTo()`. Not
  awaited, never thrown. The browser that carries a reset through is kept by
  the reset itself, so its next sign-in is not new. **A test file that
  counts the account notices and signs in through the route mocks
  `tellOwnerOfNewBrowser`** (three do), or its counts hold one notice more
  per new browser; `new-browser-notice.test.js` is the notice's own.
- **A line of the audit log is written through `AuditTrail.write()`, which
  ties it to the line before; nothing else writes, changes or removes one**
  (#1669, 1.11.662, migration 74). `utils/auditChain.js` (pure) makes the
  values: per line an entry of `audit_chain` (its `seq`, the line's id, a
  value for what the line says, one each for its account and its company,
  one tying it to the entry before), and the one row of `audit_chain_head`
  (where the trail starts and ends). All are HMACs with a key derived from
  `ENCRYPTION_KEY`, which is not in the database.
  `utils/auditTrailStore.js` is the only file that holds `INTO auth_events`,
  with a command's fallback (`utils/auditTrailCommand.js`);
  `utils/auditTrail.js` is the server's side (the log copy, the metrics, the
  check, the e-mails of `api/helpers/auditTrailNotices.js`).
  - **A new place that writes a line calls `auditLog()`, or
    `AuditTrail.write()` / `writeOrThrow()`**; a command that opens the
    database alone calls `writeLineAlone()`. `request-origin.test.js` lists
    the files that hand a line, `audit-trail.test.js` the files that name
    the table.
  - **A line and its entry are one savepoint**: a transaction of its own, or
    a part of the caller's. Inside a caller's transaction the place is not
    remembered until the next line or check (`db.db.isTransaction`): a line
    that is undone must not read as a line removed.
  - **The server only ever cuts a line's link to an account or a company**
    (`userDeletion.js`, `companyPurge.js`): the check accepts a link that is
    NULL and refuses one that names another. A new column of `auth_events`
    the server may change later is held apart in the same way, never put in
    `lineHash()`. Changing what `lineHash()` covers makes every line written
    before fail its check.
  - **Writing never mends**: `placeOf()` ties a line after the last entry
    there is, and moves the record only while the trail is whole at its end.
    Only `startTrail()` makes a record: at a server's start when there is
    neither record nor entry (`begin()`: the line `audit_trail_started` and
    an e-mail to the administrators), or by the command
    `src/cli/audit-trail.js restart "<why>"` on a trail that does not hold.
    No route starts a trail.
  - **`check()` reads in parts and gives the turn back after a full part
    only**: one that comes short reached the end, and the record is read in
    that same turn. Pausing after every part never ended when a line was
    written at each pause.
  - **What the database alone cannot say** (its end put back as it was, the
    lines since removed) is said by `memory.seen` while the server runs, and
    by `oscar_audit_trail_seq` across a restart: `OscarAuditTrailShorter`
    takes `max()` over the series, since each pod is one on Kubernetes.
  - **A test that inserts into `auth_events` directly leaves lines that are
    not tied**: harmless unless the file runs a check. `audit-trail.test.js`
    starts each test from an empty table (`fresh()`), and `_forget()` there
    is a restart of the server's memory.
- **Wrong passwords and codes typed a few at a time make a series: its
  owner is told at the 20th, and a wrong one 3 hours later pauses the
  count** (#221 review, 1.11.634, migration 71; maintainer 2026-12-10: an
  e-mail to the owner first, then a lock if it goes on a few hours). The
  numbers are constants of `utils/loginLock.js` (`SLOW_FAILURES` 20,
  `SLOW_LOCK_AFTER_SECONDS` 3 h, `SLOW_IDLE_SECONDS` 30 days since
  1.11.641, 24 h before), the maintainer's to change. A series is the wrong
  ones since the last right one; a right one ends it (`finish(ok)`). **Time
  alone ends only a series its owner was not told of**: 30 days without a
  wrong one, counted from the end of its last lock (`seriesOf()`); one its
  owner was told of goes on until a right one, or what ends the count
  (#1614). The lock it starts is the window's own (`locked()`: 15 minutes
  doubled), and keeps the series, so each wrong one after a lock locks
  again. `login-lock.test.js` pins, for two rhythms kept up for 30 days, how
  many passwords are compared and how often the owner is told: change a
  number and read them again.
  - **A state has seven members, and every store reads and writes it
    through `stateFromRow(row, columns)` and `valuesOf(state)`**, its
    columns named in the order of `STATE_KEYS`: `login_lock`,
    `known_browser` twice (passwords, and `code_*`), `users.mfa_*`. A new
    member is a column in each of the four lists and a migration;
    `utils/mfaReset.js` empties the codes' columns by name, for the server
    and the command.
  - **`finish()` answers `toldNow` beside `lockedNow`, and each route that
    counts acts on both.** Passwords: `finishAttempt()` answers
    `{ lockedNow, toldNow }`, then `tellOwnerOfSeries()` and `tellOwner()`.
    Codes: `checkAgainst()` puts `toldNow` on the refusal, and
    `Mfa.tellOf(result, user, { browser, log })` writes the line and the
    e-mail for the sign-in and for *My account*. Lines `login_wrong_series`,
    `mfa_wrong_series`.
  - **The 20th is answered as any wrong one, with or without an account**
    (401; 403 for a code): the e-mail and nothing else tells the owner, and
    an address without an account is counted and paused alike.
    `wrong-attempts-series.test.js` compares the two through the 20th and
    the pause.
  - **A row of `login_lock` lasts as long as its series** (`expiresAt()`:
    30 days after the last wrong password or the end of its last lock, and
    `NO_EXPIRY` for a series its owner was told of: the prune leaves that
    row to a right password or a reset).
  - **What ends a count ends its series**: a password reset
    (`clearLock()`, and `forget()` empties the kept browser's columns from
    `PASSWORD_COLUMNS`), `removeFactor()` for the codes. A password reset
    does not end a series of codes.
- **An administrator manages companies, not their tests** (1.11.463,
  maintainer decision). It creates, renames and deletes companies and users,
  and never starts a run on a company (`POST /v1/runs` and `/preview` 403,
  the runner refuses its queued runs, `credentialsFor()` has no fallback to
  its own set) nor reads or changes `GET` / `PATCH /v1/company`. Its company
  list names no endpoint. A new route that touches a company's test set-up
  refuses administrators (`denyAdminAndCertifier()`). **Deleting a company
  is `purgeCompany()`** (`utils/companyPurge.js`): every table with a
  `company_id` column, read from the schema, plus the rows of its runs and
  findings, provider links, pending registrations and data files; the
  audit line is written under no company, and the lines that named the
  company stay, under no company too (1.11.641: a line cannot name a row
  that is gone, and one that did refused the deletion). **A new slug renames the data files** (1.11.471,
  `utils/datafileRename.js`, under the data file lock; old names renamed at
  start by `alignDatafileNames()`).
  **Deleting an account is `deleteUserAccount()`** (`utils/userDeletion.js`,
  1.11.468), for the administrator and the Test Manager: its runs go by
  cascade, so every table that cascade reaches needs an index on its key
  (`run_assertions.suite_id` had none: the deletion held the server for
  minutes, a 504). `user-deletion.test.js` fails on a new unindexed one.
- **An administrator acts on other accounts, never on its own; a company
  keeps its Test Manager, and a provider is its distributor's** (#221
  review, 1.11.633).
  - **Its own role and its own second factor are another administrator's**:
    `PATCH /v1/admin/users/:id` answers 409 for a role other than its own
    (`OWN_ROLE`; the same role, which the page sends, passes), `POST
    …/mfa/reset` 409 on its own id (`OWN_FACTOR`), as `DELETE` already
    answered 400. A new admin route that acts on an account asks the same
    question: is it the administrator's own.
  - **An administrator or a certifier is placed in no company**
    (`companyAccountRefusal()`: a `company_id` other than its own, with or
    without `role`, is 409). The page offers a company for a tester or a
    Test Manager only.
  - **A company's only active Test Manager keeps the role**
    (`isOnlyTestManager()`, 409), as `company-users.js` holds a company's
    own Test Managers to. Deleting that account stays possible (the person
    has left, and nobody else can), and the company is then told: every
    account of the company in use and the address deleted
    (`onlyTestManagerDeletedNotice()`), and again when the administrator
    names one of its users, or approves a Test Manager left `pending`
    (`namedTestManagerNotice()`). Both go through `tellCompany()`, never
    awaited. **A new admin route that makes someone a company's Test Manager
    tells the company the same way.**
  - **An account counts once its owner has chosen a password** (#1614,
    1.11.641): `IN_USE_SQL` (`utils/accessRequests.js`) is `status =
    'active' AND invited_until IS NULL`. It is who `activeTestManagers()`
    lists, so who the rule of the only Test Manager counts and who confirms
    a request to join, and who `tellCompany()`, `tellTestManagers()`,
    `tellAdministrators()` and `administratorEmails()` write to. A company
    whose only Test Manager is invited and not there yet has nobody to
    confirm: `POST /v1/admin/users` and the placing of a request answer 409
    with the reason (`awaitsTestManager()`, `awaitedDetail()`), where they
    answered 202 and left a request nobody could confirm. Migration 73
    gives `invited_until` to the accounts invited before migration 72 whose
    invitation's link is still kept; where no link is kept, nothing says
    whether the account was taken up, and it stays counted. **A new list of
    people to count or to tell reads `IN_USE_SQL`**, not `status` alone.
    `company-users.js` counts a company's Test Managers its own way
    (`countTestManagers()`, by status): a Test Manager's own rule, left as
    it was.
  - **The audit line says what changed**: `user_role_changed:<e-mail>:<role
    before>:<role after>` (under no company, as `user_updated` is), and
    `user_deleted:<e-mail>:<role>`, with `:only_test_manager` where it was;
    `user_approved:<e-mail>:<role>`. A new line about an account names it by its address: an id says
    nothing once the account is gone. A Test Manager's change of role says
    the same under its company (`company-users.js`, 1.11.640):
    `company_user_role_changed:<e-mail>:<role before>:<role after>`, and
    `company_user_updated:<id>` only where no role changed.
  - **What an administrator changes among accounts is told by e-mail to
    others than the one who acts** (#1612, 1.11.640), never awaited, besides
    the audit line. **The other administrators whose account is in use**
    (`tellAdministrators()`: not the one who acts, not the account
    concerned, which has an e-mail of its own) when an administrator or a
    certifier is invited (`platformInvitedNotice()`), made the other
    (`platformRoleNotice()`) or deleted (`platformDeletedNotice()`, which
    writes to the address deleted too); the notice names who acted, its
    readers being administrators. **A company's Test Managers**
    (`tellTestManagers()`) when the role of an account of their company
    changes (`companyRoleNotice()`) or the account is deleted
    (`companyAccountDeletedNotice()`), unless `tellCompany()` tells the
    whole company; the notice does not name the administrator, as none sent
    to a company does. A change of role is told from one place,
    `tellOfRoleChange()`, a deletion from one place, `tellOfDeletion()`. A
    Test Manager's own change is the company's: audited, told to nobody.
    **A new admin route that makes, raises or removes an account tells the
    same people**, or says why it need not.
  - **No deletion goes untold, and the administrator who acts on an
    account of the platform is told at its own address** (#1614, 1.11.641).
    `tellCompany()` and `tellTestManagers()` answer how many they told:
    where a deletion would tell nobody (the company's only account, or no
    Test Manager in use), `untoldDeletionNotice()` writes to the address
    deleted and to the other administrators. `tellActing(req, done)` writes
    to the administrator who acts what was done from its account, when it
    invites, deletes or changes the role of an administrator or a
    certifier, or resets the second factor of one: the owner of the account
    reads there what a session of it did. Resetting a second factor tells
    the other administrators nothing; asking the code of the second factor
    again before such an action is the maintainer's to decide, and not
    built.
  - **A provider is not a company of `PATCH` / `DELETE
    /v1/admin/companies/:id`** (`TOP_COMPANY_SQL`, 404), as it is not one of
    the list: its distributor's Test Managers rename it
    (`company-providers.js`), and deleting one is not built.
  - **A certifier's second factor is required** (maintainer 2026-12-10):
    `REQUIRED_ROLES` in `mfa.js` holds the two roles of the platform.
    Migration 70 ends the sessions of the certifiers who have no factor;
    one whose factor is on keeps its sessions. `sessionUser()` still does
    not check by role (the two-factor entry says why): **a role added to
    `REQUIRED_ROLES` needs its migration**, or the sessions open before go
    on without a factor until they expire.
  - Pinned by `admin-account-rules.test.js`, the certifier's block of
    `two-factor.test.js` and migration 70's test in `db-migrations.test.js`:
    32 changes that each take a rule away fail one of them. The e-mails of
    1.11.640 and 1.11.641, the Test Manager's audit line and who counts:
    `admin-account-notices.test.js` (26 changes that each take a rule away
    failed it at 1.11.640, 21 more at 1.11.641, with migration 73's test).
- **The mail server's settings are the server's environment's; no page
  writes them** (#1363, 1.11.565, maintainer decision 2026-11-22: the mail
  server is part of the deployment). `utils/mailSettings.js` (pure):
  `MAIL_KEYS` are the six `SMTP_*`; once the environment names a mail server
  (`SMTP_HOST`), `getConfig()` (`db.js`) answers each of them from the
  environment, a missing one being its default, never the stored value. With
  none in the environment, the values an earlier version saved from Server
  Config are read as before (`stored`), so an upgrade stops no e-mail.
  `PATCH /v1/admin/config` looks at a mail key before anything is stored or
  removed: sent as it is shown (a page from before sends every field) it
  asks for nothing, else it is refused and audited
  (`config_mail_change_refused`). `GET` marks them `read_only` and gives
  `server_info.mail_source` / `mail_replaced` / `mail_warnings`; the page
  draws them with ids `cfg-shown-<KEY>`, which `saveConfig()` does not
  collect. **A save answers `configView()`, the view a read gives**: never
  build that answer from `getConfig()` directly (a sensitive value is
  masked in one place, `shownValue()`). A first start copies no mail setting
  of the environment into the database. **An `.env` may still hold the mail
  server of a first installation**: `replacedByEnvironment()` names the saved
  settings it replaces (start line, page), names only. A new setting that
  decides where OSCAR sends something belongs to the environment the same
  way; `mail-settings.test.js` lists the files of `src/` that write
  `server_config`, and a new writer fails it. `SMTP_FROM` is `Name <address>`
  or the address alone: with any other value no e-mail leaves since
  nodemailer 11 (1.11.688; `ci-and-dependencies.md`, on a new version of the
  mail library, and `mailer-smtp.test.js`). The next entry is what says so
  to an administrator.
- **A sender the mail library refuses is said before a send is tried, and
  the library is the one asked** (#1762, after #1759; 1.11.690). Since nodemailer 11
  a send whose sender is not an address fails before any connection, so a
  wrong `SMTP_FROM` stops every e-mail, and only *Send Test Email* said so.
  `utils/mailSender.js`: `refusedSender(value)` gives the setting to the
  installed library for its reading of a From header, the one a send
  consults before it connects (`new MailComposer({ from }).compile()
  .getRefusedAddresses().from`), and answers the text the `Invalid sender`
  error names, or null. `senderHint()` makes of it the first of
  `server_info.mail_warnings` (`smtpFromWarnings()`, `routes/admin.js`);
  `startLine()` makes a warning of the start (`server.js`), which names the
  setting and never its value. The page is not changed: it draws the hint
  as the other ones, through `esc()`, and the hint needs it (`Name
  <address>` holds the name of an HTML element).
  - **No rule of OSCAR's says what an address is.** The library's reading
    is not one a short rule follows: it sends under a value without its
    closing bracket, under the first of two addresses, under `reply@…` for
    `OSCAR <no reply@…>`, and refuses `(a@b.org`. On 4,000 values drawn from
    the pieces a sender is written with, the address parser the library
    exports, taken alone, gives another answer than a send for 407, and a
    pattern written for the two forms for 617. A new hint on an address
    asks the composed message the same way.
  - **"No e-mail is sent" is said only where a send fails.** A value that is
    neither of the two forms and still leaves gets no hint. Do not widen
    the hint to "not one of the two forms" under the same words: it would
    say what is not true.
  - **A hint never stops the page or the start.** A message the library
    cannot build is one it does not send: `askLibrary()` answers the whole
    value as refused and throws nothing. One answer is kept, the last
    value's: Server Config is read at each load of the page, and the
    library reads a long value in a time that grows with it (up to 0.8 s
    measured for a value of a million characters).
  - **`mail-sender.test.js` holds the helper to real sends**, through the
    library's JSON transport, which builds the message and connects to
    nothing: the named values, the 4,000 drawn ones (the same at each run),
    and the examples of the *Server Admin Guide*'s table, read from the
    guide. `mailer-smtp.test.js` holds it for its own cases through
    `mailer.js`. With a new major of the library, a difference shows there
    first; the subpath `nodemailer/lib/mail-composer` is required when the
    server loads, so a version without it fails every test that loads the
    server.
- **OSCAR sends to the mail server on an encrypted connection, or sends
  nothing** (#1761, 1.11.691). `createTransport()` of `utils/mailer.js`, the
  one place that makes a transport, gives the mail library `requireTLS:
  true`. With `SMTP_SECURE` not `true` the library then asks for STARTTLS
  whatever the mail server's EHLO answer offers; a mail server that has none
  is sent no user, no password and no message, and the send is a rejection
  with `code: 'ETLS'`, `command: 'STARTTLS'` and the mail server's refusal.
  Without the option nodemailer (10.6.10 and 11.1.0 alike) goes on in plain
  text with a mail server whose answer offers no STARTTLS, and signs in
  there: that is how OSCAR's settings were passed until 1.11.691. With
  `SMTP_SECURE=true` the connection is TLS from its first byte and the option
  asks nothing more. **Never give the transport an option that loosens the
  connection** (`ignoreTLS`, `opportunisticTLS`, `tls.rejectUnauthorized:
  false`): `mailer.test.js` holds the whole object given to the library, and
  `mailer-smtp.test.js` what the installed library then sends to a mail
  server without TLS (a stand-in given neither `starttls` nor `tlsFirst`: it
  offers AUTH at once and answers 502 to STARTTLS).
  - **There is no send without a sign-in.** `isSmtpConfigured()` asks for
    `SMTP_HOST`, `SMTP_USER` and `SMTP_PASS`: without a user or without a
    password every send is refused before any connection (a developer's
    server answers `devMode`), and the library itself refuses empty
    credentials (`EAUTH`). So the rule has no case "without a user". A mail
    server that asks for no sign-in would be a new thing to decide:
    `isSmtpConfigured()`, `auth` left out, and whether such a send may go
    without encryption.
  - **No setting allows a sign-in without encryption.** If one is ever
    wanted it is the maintainer's decision, a name of `MAIL_KEYS` read from
    the server's environment and written by no page, and
    `alertmanagerConfig.js` is given the same.
  - **Alertmanager's file says the same of the connection** (#1765,
    1.11.692; `renderConfig()` of `utils/alertmanagerConfig.js`):
    `smtp_require_tls: true` in every file, and with `SMTP_SECURE=true`
    `smtp_force_implicit_tls: true` as well, which is TLS from the first
    byte on the port named. By itself Alertmanager starts TLS at the first
    byte on port 465 only, and until 1.11.692 the file left the choice to
    it, with `smtp_require_tls: false`. **Never write `smtp_require_tls:
    false`, and give the receiver no TLS setting of its own** (a receiver's
    wins over the block's). **The second line is written only where
    Alertmanager's own choice would not be the mailer's**: `true` with
    `SMTP_SECURE=true`, and `false` on port 465 without it (the sub-entry
    on the port, below). With STARTTLS off port 465 the block is the one of
    before, line for line (`alertmanagerConfig.test.js` holds it), and
    Alertmanager reads the line since 0.31.0 only (0.30.0 refuses the whole
    file: `field smtp_force_implicit_tls not found`). `mailer.test.js` holds
    the transport and the file to the same choice from the same settings,
    for each value of `SMTP_SECURE` and port 465 among the ports.
  - **What Alertmanager does with the file was run, on the two versions
    installed**: 0.35.1 (the compose file's) and 0.34.1 (the cluster's
    chart, 92.13.1), each with the file as `renderConfig()` writes it,
    against the tests' stand-in. STARTTLS then the sign-in with a mail
    server that offers it, and nothing sent to one that does not; with
    `SMTP_SECURE=true`, TLS from the first byte then the sign-in, on port
    465 and on another port, and nothing sent to a mail server that does
    not start with TLS. The two versions did the same in each case. On a
    cluster the operator reads the Secret through types of its own before
    Alertmanager does (0.94.1 with that chart): its reading was run on
    both forms and passes both lines on. `ci/alert-rules.sh` gives both
    forms to the pinned Alertmanager's `amtool`, so a new pin that does not
    read them fails there; **a new chart version is not run by any job**:
    look that its Alertmanager and its operator read
    `smtp_force_implicit_tls`. 1.11.692 left one difference, port 465 with
    `SMTP_SECURE` not `true`: the next sub-entry.
  - **The port decides nothing: on port 465 without `SMTP_SECURE=true` the
    file says `smtp_force_implicit_tls: false`** (#1767, 1.11.694). The
    mailer reads `SMTP_SECURE` and never the port (nodemailer chooses by
    port 465 only when `secure` is not given, and `createTransport()` always
    gives it). By itself Alertmanager starts TLS at the first byte on 465:
    there, with `SMTP_SECURE` not `true`, it sent by TLS to a mail server
    the mailer could not reach, and sent nothing to one that offers
    STARTTLS on that port, where the mailer's e-mails leave. With the line,
    both ask for STARTTLS there, so **what *Send test email* shows is what
    an alert e-mail does**, in every case. The line is written on port 465
    only (`ALERTMANAGER_TLS_PORT`, the port read as the mailer reads it):
    on any other port Alertmanager asks for STARTTLS by itself, so the file
    of an installation on STARTTLS off port 465 stays the one of before and
    needs no Alertmanager 0.31.0. For an installation with port 465, no
    `SMTP_SECURE=true` and a mail server that starts with TLS there (its
    own e-mails never left): the alert e-mails stop too, until
    `SMTP_SECURE=true` is set. The guide says to look before the upgrade
    (Server Admin Guide, 7). **A new form of the mail settings is a new
    line of `SETTINGS` in `ci/alert-mail.js`**, below.
  - **The alert e-mail is tried in CI by Alertmanager's own program, beside
    the mailer** (#1767; `kubernetes/ci/alert-mail.js`, step 4 of
    `ci/alert-rules.sh`). Sixteen cases: `SMTP_SECURE` `true` or not, port
    465 or another, and a mail server with STARTTLS, with TLS from the
    first byte, and without TLS (offering AUTH PLAIN and LOGIN, or LOGIN
    alone). In each, one send by `utils/mailer.js` and one by Alertmanager
    started on the file `renderConfig()` writes, each to a stand-in of its
    own. The rule is `mustSend()`: a message leaves when, and only when,
    the mail server encrypts the way `SMTP_SECURE` asks; and before the
    connection is encrypted a client says its name, asks for TLS and
    leaves, nothing else (`BEFORE_ENCRYPTION`). A case that could not be
    tried is a failure, never a pass. Measured with the file of before
    1.11.692: 5 of the 32 sends were not as the rule says; with 1.11.692's:
    2 (port 465 without `SMTP_SECURE=true`); with 1.11.694's: none, for
    0.35.1 and for 0.34.1 alike.
    - The program is the one the pinned image starts, taken out of it
      (`docker create`, `docker cp` of its entrypoint: no path and no
      version is written in the script) and run in a container of the
      server image **with no network** (`--network none`). Port 465 is one
      of the cases: `net.ipv4.ip_unprivileged_port_start=0` lets the
      image's user listen on it, in that container only.
    - **Each case has a loopback address of its own** (127.0.0.10 and up),
      so that several stand-ins hold port 465 at once: Alertmanager waits
      `group_wait` (30 s) before its first e-mail, and sixteen in turn
      would take eight minutes. Started together, the step takes under a
      minute. `smtpStandIn({ address, port })` refuses an address that is
      not of 127.0.0.0/8.
    - **Each certificate has a name of its own**: with one name for
      several trusted at once, a client checks a mail server against
      another's certificate and refuses it. The process trusts them for
      the run (`trust()`), Alertmanager by `SSL_CERT_FILE`: no setting of
      the mailer or of the rendered file names a certificate.
    - Jest holds what needs no Alertmanager (`alert-mail.test.js`): the
      table, how a conversation is read (among them those of the file of
      before 1.11.692), and the mailer's half for real on the eight cases
      off port 465. The script requires `node:` modules only, and the
      server's by the path it is given: it runs where the server's
      packages are, and adds none.
    - `ci-kubernetes.yml` starts on `alertmanagerConfig.js`, `mailer.js`,
      `mailSettings.js` and the two helpers too, and on the compose files
      (a new pin of Alertmanager) as before. **A new chart version is
      still run by no job**: by hand, `node alert-mail.js --alertmanager
      <the program of that version>` (its archive compared with the
      release's `sha256sums.txt` first).
  - **An Alertmanager too old for the file is told in words** (#1767;
    `reloadFailure()`, `MIN_ALERTMANAGER`). Its answer to the reload names
    the setting and no version (`UNKNOWN_SETTING`); the reason kept for
    Server Config then opens with what it means and names the guide's
    14.9, inside the first `KEPT_ERROR_CHARS`. Run on 0.27.0 and 0.30.1
    with a file that names the line: the reload answers 500, Alertmanager
    goes on with the file it had, and **it does not start again on the new
    one**. `alertmanagerConfig.test.js` holds the compose file's pin to
    `MIN_ALERTMANAGER` and the reason to the guide's section.
  - **A failed send is told by its code.** *Send test email* shows the
    library's answer through `testEmailFailureText()` (`admin.js`), which
    says what `ETLS` means; `test-email-smtp.test.js` runs the route and the
    installed library against the stand-in, with STARTTLS and without.
- **A new company holds nothing, and an invitation never taken up does
  not hold its address** (#221, 1.11.636).
  - **`isNewCompany()` reads three lists** (`utils/accessRequests.js`):
    `HELD_IN`, the tables that hold something of a company (its people,
    what they wrote, what their runs left); `HELD_BY`, what names a company
    under another column (`companies.parent_id`, its providers, and both
    columns of `provider_operator`, the "Operated by" links); `HELD_ON_ROW`,
    what its people put on its own row (data file, endpoint, headers sent
    with it, its link code, the credentials an earlier version kept there).
    One row, or one value, and the company is not new: the administrator
    names one of its users Test Manager, and brings in nobody.
  - **A column linked to `companies(id)` is named in `HELD_IN`, `HELD_BY` or
    `NOT_HELD`** (the requests to join and the history: `access_request`,
    `auth_events`, `security_event`). `new-company.test.js` reads the
    schema's foreign keys (since 1.11.641, #1614; the columns named
    `company_id` before) and fails for a column in none of the three, then
    puts one real row in each: **a migration that adds such a column adds
    its name**, whatever the column is called.
  - **An account made by invitation keeps `users.invited_until`**
    (migration 72), the time its link runs out; the password chosen with
    any link clears it (`password-reset/confirm`, the one place a password
    is set). `lapsedInvitation(email)` is the account whose time is past:
    nobody ever signed in to it.
  - **A lapsed invitation gives way**, through `dropLapsedInvitation(email,
    by)`, to the next invitation of its address (`POST /v1/company/users`,
    `POST /v1/admin/users`), to an access request placed or confirmed, and
    to its owner confirming the address (`verifyRequest()`). **Never at the
    public form's first step**, where anyone types any address: the request
    is made and the account stays until the address is confirmed. The line
    `invitation_lapsed:<address>` is kept for the company that had invited.
  - **A link sent again by an administrator or a Test Manager keeps the
    invitation going** until that link runs out (`keepInvitationUntil()`); a
    link asked from the public form does not.
  - **A Test Manager's invitation of an address that has an account is
    refused as before (409) and kept** (`company_user_invite_refused:
    <address>`): an address has one account, and addresses tried one after
    the other are seen in the audit log.
  - Pinned by `new-company.test.js`, `lapsed-invitations.test.js` and
    migration 72's test in `db-migrations.test.js`: 33 changes that each
    take a rule away fail one of them (4 more at 1.11.641, one for each
    member of `HELD_BY` and for the link code).
- **A developer's server is one whose `NODE_ENV` says so; the images say
  `production`** (#221, 1.11.635). `utils/serverMode.js` `isDeveloperMode()`
  is true for `development` and `test`, written exactly so, and for nothing
  else: a `NODE_ENV` that is not set is not a developer's. **What only a
  developer's server does asks `isDeveloperMode()`, never `NODE_ENV !==
  'production'`**:
  - **A link is answered, or written in the log, instead of sent** when no
    mail server is configured: `linkIsAnswered()` (`routes/auth.js`) for the
    two public forms, and the three senders of `utils/mailer.js`
    (`sendVerificationEmail`, `sendPasswordResetEmail`, `sendNotice`),
    which throw on any other
    server: the forms still answer their generic message, and a notice that
    is not sent is a line of the log without its link.
  - **OSCAR's address is read from the request** when `APP_URL` is not set:
    `linkTo()`, the administrator's reset link (`generate-reset-link`, 503
    elsewhere) and `Tokens.oscarBase()`, the address an API account's
    assertion names (503 elsewhere). The Host header is the caller's to
    write.
  - **`ENV NODE_ENV=production` is in every image** (`Oscar_Server/Dockerfile`
    and `OSCAR_Deploy/kubernetes/Dockerfile.bundle` since this change,
    `Dockerfile.run` before it), so a container started by hand is in
    production like the ones the compose file and the manifests start. A start whose `NODE_ENV` names neither mode says so in one line
    (`startNotice()`).
  - **A developer sets `NODE_ENV=development`** (`.env.example`) to get the
    links without a mail server; Jest sets `test` (`tests/setup.js`).
  - **What `production` alone decides is unchanged**: the HTTPS redirect,
    the `Secure` cookies and their `__Host-` names, the refusal of every
    origin when `ALLOWED_ORIGINS` is empty, JSON log lines at `info`. Whether
    a `NODE_ENV` that is not set should get those too is the maintainer's to
    say: it would close `http://localhost` to a server started without it.
  - **The key of the second factor's challenges needs the session secret**:
    `challengeKey()` (`helpers/mfa.js`) throws without `JWT_SECRET`, so no
    challenge is signed or read with a key anyone could compute. The server
    does not start without the secret; the rule holds for a script or a
    test that loads the helper alone.
  - **A setting of `PATCH /v1/admin/config` is a name `CONFIG_SCHEMA` has of
    its own** (`Object.hasOwn`): `constructor`, `toString` and the other
    names every object inherits are unknown keys, refused and named in
    `errors` like any other.
  - Pinned by `server-mode.test.js`, `developer-links.test.js`,
    `link-to.test.js`, the last test of `api-oauth.test.js`, and tests of
    `two-factor.test.js` and `admin-routes.test.js`: 32 changes that each
    take a rule away fail one of them.
- **The bootstrap route creates the first administrator only** (#1365,
  1.11.566). `POST /v1/auth/bootstrap/platform-user` is the one route that
  makes an account with a password sent, on the word of
  `PLATFORM_BOOTSTRAP_TOKEN`. Once an *active* administrator exists
  (`utils/bootstrapToken.js` `administratorExists()`, the status
  `sessionUser()` asks) it answers 409 and creates nobody, for a certifier
  too; with none it works, which is the way back in for an installation
  locked out. The order is fixed and tested: the token (401), then the
  administrator rule, then the body. A refusal is audited
  (`bootstrap_refused:administrator_exists`). A token still set is said at
  each start and on Server Config (`server_info.bootstrap_token_set`). The
  guides had promised this behaviour for months while the code answered for
  as long as the token was set: **a guide that states what a route refuses
  needs a test of that refusal**. Tests that need an administrator insert the
  row; only `auth-routes.test.js` and the kind CI's `smoke.sh` call the route.
- **`canUserSeeRun()` is the only run-visibility rule — route every new
  run-scoped read through it** (`src/api/helpers/run-access.js`, v1.10.0/#60,
  enforced everywhere as of v1.11.194). It returns the run row or `null`;
  `null` means answer **404**, never 403 — several run id spaces are guessable
  (`run_requests.id` is a plain `AUTOINCREMENT` integer), so a 403 confirms
  existence and makes enumeration worth doing. Policy: administrator → always
  `null` (operations role, no test-data read); `certification_user` → only runs
  with `shared_with_certifier_at` set (the company-wide
  `share_reports_with_certifier` toggle was removed in v1.11.15 and is dead
  schema); tester/test_manager → own company; unknown role → fail closed.
  **A tester's runs are theirs** (1.11.477, maintainer decision 2026-11-06):
  a tester reads their own runs and the Test Managers', never a colleague
  tester's (`testerReads()`); lists and aggregates that read runs by company
  add `runScopeSql(user, alias)` (trends, comparisons, coverage, the Run
  page's last-run facets); the queue gives a colleague's run its place only.
  A tester shares their own runs with certifiers (`sharesWithCertifiers()`),
  and only those: **reading is not sharing** (#1458, 1.11.591). A tester
  reads the Test Managers' and API accounts' runs, so the four certifier
  sharing routes also ask `sharesRun(user, runRow)` (a Test Manager, or the
  run's own tester): 403 for a run read but not theirs, and a batch is cut
  to their own runs. A new action on a run a tester may only read needs the
  same question.
  **A whole batch is shared with certifiers** (#1041, 1.11.436):
  `POST`/`DELETE /v1/runs/batch/:batchId/share` over `batchRunsOf()` (each
  run through `canUserSeeRun()`), finished runs only, an earlier share kept,
  one audit event per run (`shareWithCertifier()`, shared with the per-run
  route); the Dashboard's `batchCertifierAction()` asks first.
  **The failure mode to watch for is a second copy of the policy.** `reports.js`
  grew its own — five handlers branching on `isPlatformRole()` or on the literal
  string `'certification_user'` — and each one was a bypass: findings S1/S4 of
  the 2026-09-05 external assessment, fixed in v1.11.194 (PR-01). A literal role
  comparison in a data-read path is the smell; `isPlatformRole()` is for
  *routing* decisions (which query shape to run), never for *authorisation*.
  Note that `canUserSeeRun` returns `SELECT *`, so project the row before
  returning it or the response silently widens.
  **A run shared with another company is read through `canUserReadRun()`,
  never `canUserSeeRun()`** (#901, PR 1 = 1.11.370). A distributor's Test
  Manager links a provider to the company that operates it
  (`provider_operator`, migration 41; `PUT /v1/company/providers/:id/operator`),
  **naming it by its link code, never chosen in a list** (#1491, 1.11.602,
  migration 66, maintainer 2026-11-30): `companies.link_code`
  (`utils/linkCode.js`: twelve characters of a thirty-character alphabet,
  `XXXX-XXXX-XXXX`, made at its first read by `linkCodeOf()`), read by the
  company's own Test Managers at `GET /v1/company/providers/link-code`, and
  typed by the distributor's (`readLinkCode()`: case, spaces and dashes not
  looked at). **No route lists the companies of OSCAR**, as no page does
  since 1.11.465: a new feature that names another company asks for
  something that company gave. A company's answer is built field by field
  (`safeCompany()`, `providerView()`), so the code is in no other answer;
  that company's Test Manager accepts (`/v1/company/run-share-links`), then
  runs are shared one by one or by batch (`run_share`,
  `/v1/runs/:id/share-with-operator`). `canUserReadRun()` (`run-access.js`) is
  `canUserSeeRun()` or a share that counts (`helpers/run-shares.js`
  `sharedViewOf()`: not revoked, link to that company accepted, sharer still an
  active Test Manager of the distributor, reader an active Test Manager of that
  company). **Only read routes call it**: `canUserSeeRun()` also guards
  delete, cancel, certifier sharing and compare, so widening it would let the
  other company change the distributor's runs (a mutation test checks it). A
  run read through a share carries a non-enumerable `sharedView`; the route
  then shows `sharedRunRow()` and passes every text through
  `replaceEmails()` (`utils/sharedRunView.js`): the distributor's users are
  named by the distributor, never by e-mail. A new read route a shared run
  should reach does both; any other keeps `canUserSeeRun()`.
  **The pages (PR 2, 1.11.371):** Providers ("Operated by", and the
  acceptance card for the other side), Dashboard (`operatorShareFor()`,
  `batchOperatorAction()`, every action ending `-operator`; the "Shared with
  your company" list), run page (`showSharedNote()`, no certifier share on a
  shared run). The links and the shared list are read with `X-Provider-Id: ''`:
  they belong to the own company whatever is selected. Re-linking the same
  company keeps its acceptance. Pinned by `run-share-pages.test.js`.
