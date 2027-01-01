// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * The administrator's routes (routes/admin.js under /v1/admin,
 * routes/admin-simulator.js under /v1/admin/simulator and
 * routes/admin-audit-trail.js under /v1/admin/audit-trail) not described in
 * openapi.js itself.
 */

const { bearer, pathParam, queryParam, jsonBody } = require('./common');

const tags = ['Admin'];

// routes/admin.js: administrators only; its writes share one limit.
const ADMIN = 'Administrators only. Writes (POST, PATCH, PUT, DELETE) share a limit of 60 per 5 minutes per address.';
const USER = '{ user: { id, email, role, status, company_id, company_name, company_slug, created_at, mfa_enabled } }';
const COMPANY = '{ id, name, slug, auth_mode, api_base, created_at, user_count }';

const userId = pathParam('id', 'The user\'s id');
const companyId = pathParam('id', 'The company\'s id');

const r401 = { description: 'Not signed in' };
const r403 = { description: 'Administrators only' };
const r404User = { description: 'No such user' };
const r404Company = { description: 'No such company' };
const r429 = { description: 'Too many requests' };

// routes/admin-audit-trail.js: the lines of the audit log are tied to one
// another (utils/auditChain.js), and a check reads them all.
const TRAIL = 'Administrators only, 30 requests a minute per address. Answers carry Cache-Control: no-store.';
const TRAIL_REPORT = '{ state (whole | broken | not_started | not_checked), checked_at, duration_ms, since, start_seq, end_seq, lines: { tied, before, not_tied }, breaks, kinds: [{ kind, count, text }], first: { kind, text, seq, line, at } | null, checking }';

// routes/admin-simulator.js: OSCAR is the only caller of the simulator's
// administration API, with the key saved for that address only.
const SIM = 'Administrators only, 60 requests a minute per address. Answers carry Cache-Control: no-store and are built field by field from the simulator\'s.';
const SIM_CALL = `${SIM} OSCAR calls the simulator's administration API at the saved address, with the key saved for that address, naming the administrator; the change is also in OSCAR's audit.`;
const simErrors = {
  401: r401, 403: r403,
  409: { description: 'No simulator set up, or no key saved for its address' },
  422: { description: 'The saved address is not one OSCAR may call' },
  429: r429,
  502: { description: 'The simulator did not answer, or answered something unusable' },
};
const provider = pathParam('provider', 'The simulator\'s provider key (lower-case letters, digits and hyphens)', null);
const clientId = pathParam('clientId', 'The account\'s client id (3 to 64 printable characters, no colon or space)', null);
const days = queryParam('days', 'The period in days, today (UTC) included: 1, 7, 30 (default), 90 or 365', { type: 'integer', enum: [1, 7, 30, 90, 365] });

module.exports = {
  '/v1/admin/users/{id}': {
    patch: { tags, summary: 'Change a user\'s e-mail, role or company', security: bearer,
      description: `${ADMIN} Body: { email?, role?, company_id? }. A company account keeps its company, and its e-mail; moving someone into a company, or naming a Test Manager where the company has one, is refused (409): that goes through the company's Test Manager. A company's only Test Manager keeps the role (409): they name another one first, and an account counts as a Test Manager once its owner has chosen a password; the company's accounts are told by e-mail when an administrator names a Test Manager where there was none. Administrators and certifiers belong to the UIC (the platform company): a company_id that names another company is refused for them (409). An administrator does not change their own role (409): another administrator does. A change of role is audited with the account and both roles, and told by e-mail: a certifier made an administrator, or back, to its owner, to every other administrator whose account is in use and, at its own address, to the administrator who acts; a Test Manager made a tester, to the company's Test Managers. Provider access and stored credentials follow a change of company or role. Answer: ${USER}.`,
      parameters: [userId], requestBody: jsonBody('{ email?, role?, company_id? }'),
      responses: { 200: { description: 'The user' }, 400: { description: 'A field refused, or nothing to change' }, 401: r401, 403: r403, 404: { description: 'No such user or company' }, 409: { description: 'E-mail already used; a change that is the company\'s Test Manager\'s; the company\'s only Test Manager; a company for an administrator or a certifier; the administrator\'s own role' }, 429: r429 } },
    delete: { tags, summary: 'Delete a user and their runs', security: bearer,
      description: `${ADMIN} Removes the user's runs and the comparisons that name them; login history is kept without the user. An administrator cannot delete their own account. The audit line names the role the account had; where it was the company's only Test Manager and accounts remain in the company, they and the deleted address are told by e-mail. Any other account of a company: its Test Managers are told by e-mail. An administrator's or a certifier's account: its address, every other administrator and, at its own address, the administrator who acts. Where the company has nobody to tell (its only account, or no Test Manager who has chosen a password), the deleted address and the other administrators are told. Answer: { deleted, id, email }.`,
      parameters: [userId],
      responses: { 200: { description: 'Deleted' }, 400: { description: 'Own account' }, 401: r401, 403: r403, 404: r404User, 429: r429 } },
  },
  '/v1/admin/users/{id}/approve': {
    post: { tags, summary: 'Activate a self-registered user awaiting approval (#449)', security: bearer,
      description: `${ADMIN} Only for a company with no active Test Manager: elsewhere a Test Manager approves. The audit line names the role approved; where it is Test Manager, the company's accounts are told by e-mail. Answer: ${USER}.`,
      parameters: [userId],
      responses: { 200: { description: 'The user, now active' }, 400: { description: 'The user is not awaiting approval' }, 401: r401, 403: r403, 404: r404User, 409: { description: 'The company has a Test Manager, who approves' }, 429: r429 } },
  },
  '/v1/admin/access-requests': {
    get: { tags, summary: 'Access requests waiting to be placed or confirmed', security: bearer,
      description: `${ADMIN} Requests whose e-mail is confirmed: { requests: [{ id, email, name, company_typed, state (verified | assigned), verified_at, company_id, company_name, assigned_at }] }.`,
      responses: { 200: { description: 'The requests' }, 401: r401, 403: r403, 429: r429 } },
  },
  '/v1/admin/access-requests/{id}/assign': {
    post: { tags, summary: 'Place an access request in a company', security: bearer,
      description: `${ADMIN} Body: { company_id, first_test_manager? }. A top-level company, not the platform. Its Test Managers are told and confirm it. A company with no active Test Manager gets its first one here, only with first_test_manager: true (409 with needs_first_test_manager otherwise); the person then receives the link to choose a password. Only a new company gets its first Test Manager this way: one that holds nothing (no user, no test data, no endpoint or header of its own, no provider, no link with another company). A company whose only Test Manager was invited and has not chosen a password yet has nobody to confirm: 409 with that reason. Audited.`,
      parameters: [pathParam('id', 'The request')], requestBody: jsonBody('{ company_id, first_test_manager? }'),
      responses: { 200: { description: '{ assigned: true, company } or { activated: true, user, company }' }, 400: { description: 'No company, or a provider or the platform' }, 401: r401, 403: r403, 404: { description: 'No such request waiting' }, 409: { description: 'First Test Manager to confirm, a company that is not new, a company whose only Test Manager has not chosen a password yet, or the e-mail has an account' }, 429: r429 } },
  },
  '/v1/admin/access-requests/{id}/refuse': {
    post: { tags, summary: 'Refuse an access request', security: bearer,
      description: `${ADMIN} The request is deleted and the person told. Audited.`,
      parameters: [pathParam('id', 'The request')],
      responses: { 200: { description: '{ refused: true }' }, 401: r401, 403: r403, 404: { description: 'No such request waiting' }, 429: r429 } },
  },
  '/v1/admin/users/{id}/reset-password': {
    post: { tags, summary: 'Refused: a password is its owner\'s', security: bearer,
      description: `${ADMIN} Answers 403 for every account since 1.11.592 (#1460): an administrator sets no password. Use send-reset, which sends the account's owner a link.`,
      parameters: [userId],
      responses: { 401: r401, 403: { description: 'An account\'s password is its owner\'s' }, 404: r404User, 429: r429 } },
  },
  '/v1/admin/users/{id}/mfa/reset': {
    post: { tags, summary: 'Reset a user\'s second factor (a lost phone)', security: bearer,
      description: `${ADMIN} The factor (or the one being set up) is removed and every session of the account ends (#1414). An administrator or a certifier sets up a new one at the next sign-in; another account signs in with its password until it turns one on again. Audited; the owner is told by e-mail, and for an administrator's or a certifier's factor the administrator who acts is told at its own address. An administrator does not reset their own (409): another administrator does, or the command on the server for the last one. A Company API account has none (409). Answer: { id, email, mfa_reset: true }.`,
      parameters: [userId],
      responses: { 200: { description: 'Reset' }, 401: r401, 403: r403, 404: r404User, 409: { description: 'The account has no second factor, is a Company API account, or is the administrator\'s own' }, 429: r429 } },
  },
  '/v1/admin/users/{id}/send-reset': {
    post: { tags, summary: 'Send a user a link to choose a new password', security: bearer,
      description: `${ADMIN} The link (24 hours, once) goes to the account's own e-mail only, never to the administrator. Audited. Answer: { sent, email }.`,
      parameters: [userId],
      responses: { 200: { description: 'Sent' }, 401: r401, 403: r403, 404: r404User, 429: r429 } },
  },
  '/v1/admin/users/{id}/generate-reset-link': {
    post: { tags, summary: 'A password-reset link to hand to the user, on a server that sends no e-mail', security: bearer,
      description: `${ADMIN} Only on a server with no mail server configured (issue #15), and only for an administrator's or a certifier's account: where OSCAR sends e-mail it answers 403 (#1460; use send-reset), and for a company account always. Replaces any earlier link of the user. The link is single-use and expires after 24 hours. It is built from APP_URL (503 without it), but on a developer's server (NODE_ENV development or test), where the request's host is used when APP_URL is not set. Audited. Answer: { id, email, resetUrl, expires_at, note }.`,
      parameters: [userId],
      responses: { 200: { description: 'The link' }, 401: r401, 403: { description: 'Administrators only; a platform account only; never where the server sends e-mail' }, 404: r404User, 429: r429, 503: { description: 'APP_URL is not set' } } },
  },
  '/v1/admin/activity': {
    get: { tags, summary: 'Server activity: totals, runs, logins', security: bearer,
      description: 'Administrators only. { totals, runs_last_24h, logins_last_24h, failed_logins_last_24h, run_status_distribution, top_submitters_last_7d, runs_in_progress, latest_auth_events, auth_events_range }. Without from and to, the 50 latest authentication events; with both, those in [from, to), at most 1,000.',
      parameters: [
        queryParam('from', 'UTC "YYYY-MM-DD HH:MM:SS", start of the range (with to)'),
        queryParam('to', 'UTC "YYYY-MM-DD HH:MM:SS", end of the range, excluded (with from)'),
      ],
      responses: { 200: { description: 'Activity' }, 401: r401, 403: r403 } },
  },
  '/v1/admin/companies': {
    get: { tags, summary: 'List the top-level companies', security: bearer,
      description: `Administrators only. Providers are not listed. { companies: [${COMPANY}] }.`,
      responses: { 200: { description: 'Companies' }, 401: r401, 403: r403 } },
    post: { tags, summary: 'Create a company', security: bearer,
      description: `${ADMIN} Body: { name, slug }; the slug is lower-cased, other characters than letters, digits and hyphens become hyphens. Answer: { company: ${COMPANY} }.`,
      requestBody: jsonBody('{ name, slug }'),
      responses: { 201: { description: 'Created' }, 400: { description: 'name and slug are required' }, 401: r401, 403: r403, 409: { description: 'Slug already used' }, 429: r429 } },
  },
  '/v1/admin/companies/{id}': {
    patch: { tags, summary: 'Rename a company or change its slug', security: bearer,
      description: `${ADMIN} Body: { name?, slug? }. The platform company cannot be changed. A provider is not a company here (404): its distributor's Test Managers rename it. Answer: { company: ${COMPANY} }.`,
      parameters: [companyId], requestBody: jsonBody('{ name?, slug? }'),
      responses: { 200: { description: 'The company' }, 400: { description: 'Platform company, or nothing to change' }, 401: r401, 403: r403, 404: r404Company, 409: { description: 'Slug already used' }, 429: r429 } },
    delete: { tags, summary: 'Delete a company with no users and no providers', security: bearer,
      description: `${ADMIN} Removes everything the company holds with it (every row naming it, its runs, findings and their comments, its data files), unread; the deletion stays in the audit log, and so do the lines that named the company, under no company. The list and the answers name a company by id, name and slug only, never its endpoint. The platform company cannot be deleted. A provider is not a company here (404). Answer: { deleted, id, name }.`,
      parameters: [companyId],
      responses: { 200: { description: 'Deleted' }, 400: { description: 'Platform company' }, 401: r401, 403: r403, 404: r404Company, 409: { description: 'The company still has users or providers' }, 429: r429 } },
  },
  '/v1/admin/alertmanager/apply': {
    post: { tags, summary: 'Write the alerting configuration from the server settings and reload the alert service', security: bearer,
      description: `${ADMIN} Built from the SMTP and alerting settings of the server configuration. Answers 200 whatever the outcome: { ok, mode, written, reloaded, configPath, reloadUrl, reloadStatus, reloadBody, error, alerting_file }, alerting_file being the file's state as GET /v1/admin/config gives it in server_info, read after the attempt (#1649). With no mail server or no recipient set, nothing is written and error says which is missing. On Kubernetes nothing is written: 409 with mode kubernetes and the commands that make Alertmanager's Secret (#1175).`,
      responses: { 200: { description: 'The outcome of each step' }, 401: r401, 403: r403, 409: { description: 'On Kubernetes: nothing written, the commands to run instead' }, 429: r429 } },
  },
  '/v1/admin/test-email': {
    post: { tags, summary: 'Send a test e-mail with the current SMTP settings', security: bearer,
      description: `${ADMIN} Also 6 per 5 minutes per administrator. Body: { to }. Answers 200 { ok: true, to, messageId, response, accepted, rejected }, or 200 { ok: false, to, error, code, command, responseCode, response } when the send failed: the SMTP server refused, or the connection could not be encrypted (code ETLS; the server sends on an encrypted connection only).`,
      requestBody: jsonBody('{ to }'),
      responses: { 200: { description: 'Sent, or the SMTP error' }, 400: { description: 'Not an e-mail address' }, 401: r401, 403: r403, 409: { description: 'SMTP not configured' }, 429: r429 } },
  },
  '/v1/admin/simulator/config': {
    get: { tags, summary: 'The OSDM simulator\'s address, and whether a key is saved for it (#930)', security: bearer,
      description: `${SIM} { url, keySet }; the key is never returned.`,
      responses: { 200: { description: 'The set-up' }, 401: r401, 403: r403, 429: r429 } },
    put: { tags, summary: 'Save the simulator\'s address and administration key, after trying them (#930)', security: bearer,
      description: `${SIM} Body: { url, key? }: a plain URL (no user, query or fragment); no key keeps the saved one, for the same address only. The pair is tried (the accounts list must answer) before anything is saved; the key is stored encrypted, sent only to the address it was saved with, and never returned. Answer: { url, keySet }.`,
      requestBody: jsonBody('{ url, key? }'),
      responses: { 200: { description: 'Saved' }, 400: { description: 'Address or key refused, or the key to enter again' }, 401: r401, 403: r403, 422: { description: 'Not saved: the trial failed' }, 429: r429 } },
    delete: { tags, summary: 'Forget the simulator\'s address and key (#930)', security: bearer,
      description: `${SIM} Answer: { url: null, keySet: false }.`,
      responses: { 200: { description: 'Removed' }, 401: r401, 403: r403, 429: r429 } },
  },
  '/v1/admin/account-review': {
    get: { tags, summary: 'The periodic review of the accounts, on one answer (#1684)', security: bearer,
      description: `Administrators only, 20 requests a minute per address. Answers carry Cache-Control: no-store. It reads and changes nothing; each reading is a line of the audit log (account_review_read:<days>d). { generatedAt, days, oldKeyDays, accounts, firstOriginLineAt, counts: { noOrigin, noOriginBefore, adminsWithoutSecondFactor, notSignedIn, waiting, keys, roleDiffers }, and one member per count: { count, lines, cut } }. noOrigin: accounts no line of the audit log says the origin of (noOriginBefore: those made before the audit log's first line of origin). adminsWithoutSecondFactor: active administrators with no second factor. notSignedIn: accounts in use whose last sign-in is older than the period. waiting: invitations not taken up (invited | invitation_expired) and accounts not approved. keys: read-only API keys and Company API account keys that still work, with reasons among old (made more than oldKeyDays ago), never_used, not_used_lately, depositor (deposited by someone who can no longer use them); a key is named by the first characters of its id, never by its name or prefix. roleDiffers: accounts whose role is not the one the latest audit line about their role says. A list holds 500 lines at most; count is whole.`,
      parameters: [queryParam('days', 'The period for "did not sign in" and "not used": 30, 90 (default), 180 or 365.')],
      responses: { 200: { description: 'The review' }, 400: { description: 'days is not one of the periods' }, 401: r401, 403: r403, 429: r429 } },
  },
  '/v1/admin/audit-trail': {
    get: { tags, summary: 'What the last check of the audit trail found (#1669)', security: bearer,
      description: `${TRAIL} { trail: ${TRAIL_REPORT} }. state is not_checked until the server's first check of the trail ends; checking is true while one is being made.`,
      responses: { 200: { description: 'The last check' }, 401: r401, 403: r403, 429: r429 } },
  },
  '/v1/admin/audit-trail/check': {
    post: { tags, summary: 'Check the audit trail now (#1669)', security: bearer,
      description: `${TRAIL} Reads the whole trail, a part at a time, and answers once it is read: { trail: ${TRAIL_REPORT} }. At most 6 a minute per address. A check asked while one is being made gets that one's report. Writes the audit line audit_trail_checked:<state>. It changes nothing of the trail: one that does not hold is started again by a command on the server only.`,
      responses: { 200: { description: 'The check' }, 401: r401, 403: r403, 429: r429 } },
  },
  '/v1/admin/host-check': {
    get: { tags, summary: 'The last daily check of a Docker host (read only, #1670)', security: bearer,
      description: 'Administrators only, 30 requests a minute per address. What the host\'s own script (oscar-host-check.sh, run by root once a day) last wrote in data/host-check.json: { state, checked_at, age_seconds, stale, release, lines: [{ id, state, codes, names, count }], counts, ssh_attempts, ssh_sessions }. state is none (no result: the check is not installed, or this is a cluster, which has none), unreadable, or reported. Each line (image, checkout, scripts, containers, proxy, ssh, firewall, alerting, destinations, sessions, fail2ban) is ok, differs, unknown (it could not be read) or skipped (by the host\'s setting); codes are words of fixed lists, names are containers or scripts, count a number of files or blocks. stale is true for a result older than two days. Since #1818: ssh_attempts is { since, refused, banned }, what fail2ban\'s jail sshd counted since the check before (since is null when they are counted from fail2ban\'s own start), or null when fail2ban was not read; ssh_sessions is { since, persons, promotions }, the sessions opened over SSH the host read in its journal since the check before, or null when they are not read on this host. Numbers only: no address, no account and no key is answered. No route starts the check or changes what it looks at.',
      responses: { 200: { description: 'The last result' }, 401: r401, 403: r403, 429: r429 } },
  },
  '/v1/admin/components': {
    get: { tags, summary: 'The open-source components the server carries, with version and licence (read only, #1757)', security: bearer,
      description: 'Administrators only, 30 requests a minute per address. Read from what is installed, once for the life of the process: { total, groups: [{ key, title, count, licences: [{ licence, count }], components: [{ name, version, licence }], unread? }] }. key is server (the npm packages of the server, without those only development needs), bruno (Bruno CLI\'s), runtime (Node.js and what it carries), pages (the script vendored for the pages) or system (the packages of the image\'s system). licence is empty where the source names none. unread, when a list could not be read, is not_found, too_large or not_readable; the group is then empty. No path of the server is answered. The Server Config page asks for it when its panel is opened.',
      responses: { 200: { description: 'The components, by group' }, 401: r401, 403: r403, 429: r429 } },
  },
  '/v1/admin/components/download': {
    get: { tags, summary: 'The same list as an .xlsx workbook (read only, #1757)', security: bearer,
      description: 'Administrators only, within the 30 requests a minute of the list. Two sheets: Components (group, name, version, licence) and Licences (group, licence, number of components). Every cell is text or a number, never a formula. The file is named oscar-components-<server version>.xlsx.',
      responses: { 200: { description: 'The workbook' }, 401: r401, 403: r403, 429: r429 } },
  },
  '/v1/admin/simulator/version': {
    get: { tags, summary: 'The simulator\'s version and what OSCAR needs of it (#1010)', security: bearer,
      description: `${SIM} Read from the simulator's public health check at the saved address; no key is sent. { version (N.N.N or null), needs, supports }.`,
      responses: { 200: { description: 'The version' }, ...simErrors, 409: { description: 'No simulator set up' } } },
  },
  '/v1/admin/simulator/accounts': {
    get: { tags, summary: 'Every simulator provider and its accounts (#930)', security: bearer,
      description: `${SIM_CALL} { providers: [{ provider, name, osdmVersion, accounts: [{ clientId, createdAt, lastTokenAt, subscriptionKey }] }] }, subscriptionKey none, withToken or alone (#1631, null before simulator 0.86.0); no secret, no key.`,
      responses: { 200: { description: 'Accounts' }, ...simErrors } },
  },
  '/v1/admin/simulator/accounts/{provider}': {
    post: { tags, summary: 'Add an account to a simulator provider; its secret is shown once (#930)', security: bearer,
      description: `${SIM_CALL} Body: { clientId } or { kind: tst | tstmgr }, or empty. Answer 201: { provider, clientId, clientSecret }. The simulator keeps only a digest of the secret: it cannot be shown again.`,
      parameters: [provider], requestBody: jsonBody('{ clientId } or { kind }', false),
      responses: { 201: { description: 'The account and its secret' }, 400: { description: 'Provider, client id or kind refused' }, 404: { description: 'Refused by the simulator' }, ...simErrors, 409: { description: 'No simulator set up, or refused by the simulator' } } },
  },
  '/v1/admin/simulator/accounts/{provider}/{clientId}': {
    delete: { tags, summary: 'Delete a simulator account (#930)', security: bearer,
      description: `${SIM_CALL} Answer: { provider, clientId, deleted }.`,
      parameters: [provider, clientId],
      responses: { 200: { description: 'Deleted' }, 400: { description: 'Provider or client id refused' }, 404: { description: 'Refused by the simulator' }, ...simErrors } },
  },
  '/v1/admin/simulator/accounts/{provider}/{clientId}/reset-secret': {
    post: { tags, summary: 'Give a simulator account a new secret, shown once (#930)', security: bearer,
      description: `${SIM_CALL} The old secret and the tokens made with it stop working. Answer: { provider, clientId, clientSecret }; it cannot be shown again.`,
      parameters: [provider, clientId],
      responses: { 200: { description: 'The new secret' }, 400: { description: 'Provider or client id refused' }, 404: { description: 'Refused by the simulator' }, ...simErrors } },
  },
  '/v1/admin/simulator/accounts/{provider}/{clientId}/subscription-key': {
    post: { tags, summary: 'Give a simulator account a subscription key, shown once (#1631)', security: bearer,
      description: `${SIM_CALL} Body { alone }: false, the key is sent beside the account's token; true, alone (the Subscription key only mode of API Config). A new key replaces the earlier one. Answer: { provider, clientId, subscriptionKey, alone }; the key cannot be shown again. Simulator 0.86.0 or later.`,
      parameters: [provider, clientId],
      requestBody: { required: false, content: { 'application/json': { schema: { type: 'object', properties: { alone: { type: 'boolean', default: false } } } } } },
      responses: { 200: { description: 'The new subscription key' }, 400: { description: 'Provider, client id or alone refused' }, 404: { description: 'Refused by the simulator' }, ...simErrors } },
    delete: { tags, summary: 'Take a simulator account\'s subscription key back (#1631)', security: bearer,
      description: `${SIM_CALL} The account sends its token alone again; the key stops working at once. Answer: { provider, clientId, subscriptionKey: 'none' }.`,
      parameters: [provider, clientId],
      responses: { 200: { description: 'Removed' }, 400: { description: 'Provider or client id refused' }, 404: { description: 'Refused by the simulator' }, ...simErrors } },
  },
  '/v1/admin/simulator/audit': {
    get: { tags, summary: 'The simulator\'s audit of account changes (#930)', security: bearer,
      description: `${SIM_CALL} { entries: [{ at, by, action, provider, clientId, count, address, alone, kind }], check }, at most 200 entries; never a secret. check (#1683, simulator 0.90.0; null before) is what the simulator found when it checked its journal and its accounts at this read: { checkedAt, journal: { state: whole | broken | not_started | unreadable, lines, before, tied, breaks, first: { line, kind } }, accounts: { readable, compared, counts: { no_line, changed, missing }, differences: [{ provider, clientId, kind }] } }.`,
      responses: { 200: { description: 'Audit' }, ...simErrors } },
  },
  '/v1/admin/simulator/stats': {
    get: { tags, summary: 'What each simulator account did, per provider and per day (#930)', security: bearer,
      description: `${SIM_CALL} Counters only (tokens, requests, offers, bookings, confirmations, refunds, exchanges, clientErrors, serverErrors). { days, from, to, providers: [{ provider, name, totals, unidentified, accounts: [{ clientId, … }] }], daily: [{ day, … }] }.`,
      parameters: [days],
      responses: { 200: { description: 'Statistics' }, 400: { description: 'Not one of the periods' }, ...simErrors } },
  },
  '/v1/admin/simulator/runs': {
    get: { tags, summary: 'The test sets OSCAR sent to the simulator, per provider and user (#930)', security: bearer,
      description: `${SIM} Read from OSCAR's own runs whose endpoint is under the saved simulator address; the simulator is not called. Counts only: { days, from, to, providers: [{ provider, totals, users: [{ email, sets, scenarios, scenariosPerSet, scenariosFailed, failedChecks }] }] }, totals with the same counters.`,
      parameters: [days],
      responses: { 200: { description: 'The test sets' }, 400: { description: 'Not one of the periods' }, 401: r401, 403: r403, 409: { description: 'No simulator set up' }, 429: r429 } },
  },
};
