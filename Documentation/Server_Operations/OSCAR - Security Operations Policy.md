# OSCAR — Security Operations Policy

> This document is Phase 3 of issue #60 (Vendor Data Sovereignty). Phases 1
> and 2 closed the application-level and on-disk-encryption gaps in code.
> This phase covers the things software cannot defend against on its own:
> who has root access to the production VPS, how keys are managed and
> rotated, how backups are protected, and what to do when something goes
> wrong.
>
> It is intentionally specific. Vague policies don't get followed. Procedures
> here are concrete enough to execute without further interpretation.

## License and Copyright
This document is the property of UIC (Union Internationale des Chemins de fer).
"This material is copyrighted by UIC, Union Internationale des Chemins de fer © 2026."

---

## 1. Purpose and Scope

OSCAR runs as a small Docker stack on a single VPS (currently
`oscar.uic.org`). The application code, audited and hardened across
v1.6–v1.11, defends against external attackers and against unintended
read paths from the UI / API. What it cannot defend against is the
human (or compromised account) with root SSH on the host running OSCAR —
that human can attach a debugger to the running process, read
`ENCRYPTION_KEY` out of memory, and decrypt anything.

This policy defines how UIC keeps the population of "people with that
level of access" small, accountable, and auditable.

**In scope:** the production OSCAR deployment at `oscar.uic.org`, its
host VPS, the `oscar` Docker container, its data volumes, its backups,
the GitHub repository and Container Registry that feed it.

**Out of scope:** vendor-side test environments, OSDM specification work,
the Bruno collection development workflow (covered by `CONTRIBUTING.md`).

---

## 2. Roles and Access Tiers

OSCAR distinguishes three tiers of "operator" with strictly different
permissions on the production host. The application-level roles
(administrator, test_manager, certifier, tester) are documented in the
Admin Guide § 15 and are unrelated to this hierarchy.

### 2.1 Tier A — Platform Operator (root SSH)

Can SSH into `oscar.uic.org` with `sudo` privileges. Can read raw disk,
attach debuggers, modify config, restart services, rotate secrets.

**Authorized count:** strictly two named individuals at any time.
Currently:
1. Patrick Heuguet (primary)
2. *Designated UIC IT contact — to be named*

**Access mechanism:** SSH key pair only. Password authentication is
disabled (`PasswordAuthentication no` in `/etc/ssh/sshd_config`).
Public keys are tracked in `~/.ssh/authorized_keys` for the `ubuntu`
user.

**Audit:** every `sudo` command is logged to `/var/log/auth.log`. Once a
quarter, logs are reviewed for unexpected activity.

**Every session is told (#1818).** On a Docker host where the reading is
installed, each session opened over SSH ends in an e-mail to the recipients
of the alerts: the account, the key by its fingerprint and its name, the
address and the time. The sessions of a Tier A operator too: an e-mail for a
session nobody opened is seen only if every session has one. The sessions of
a promotion, told apart by the deploy key, send none and are counted
(*OSCAR - Server Admin Guide*, 13.25). A session nobody opened: § 5.6.

### 2.2 Tier B — Platform Administrator (OSCAR admin UI)

Holds the `administrator` role in OSCAR's user table. Can manage users,
companies (metadata only), server config, alerts, observability stack
through the web UI. **Cannot read vendor test data** — that constraint
is enforced in code since v1.10.0 (issue #60 Phase 1).

**Authorized count:** at most three named individuals. Reviewed twice
yearly to remove inactive admins. Since server 1.11.640 every other active
administrator is told by e-mail when an administrator or a certifier is
invited, or when one is made the other; a company's active Test Managers
are told when an administrator changes the role of one of its accounts or
deletes one. Since server 1.11.641 the same holds when an administrator's
or a certifier's account is deleted, the administrator who acts on such an
account (its second factor reset included) is told at its own address what
was done from its account, and a deletion in a company that has nobody to
tell is told to the other administrators (*OSCAR - Server Admin Guide*,
13.1).

**Access mechanism:** OSCAR e-mail and password, then the code of an
authenticator app (TOTP, RFC 6238), required for every administrator since
server 1.11.578 (#1414) and for every certifier since server 1.11.633. A
lost phone is reset by another administrator, never by its owner
(*Manage Users* → *Reset 2FA*, audited, the owner told by e-mail), or, for
the last administrator, by `node src/cli/reset-mfa.js <e-mail>` run in
OSCAR's container by the Tier A operator (*OSCAR - Server Admin Guide*,
13.5). There are no recovery codes. Since server 1.11.581 (#1421) ten wrong
passwords within 15 minutes lock an e-mail address's sign-in, for 15
minutes doubled with each lock of a series, up to 24 hours; a password
reset lifts it (*Server Admin Guide*, 13.6). Since server 1.11.600 (#1487)
a browser that has signed in to an account has a count of its own for it:
wrong passwords typed elsewhere do not keep its owner out. Since server
1.11.603 (#1493) wrong two-factor codes are paused under the same rules
(ten in 15 minutes, 15 minutes doubled up to 24 hours, an e-mail to the
owner, a count of its own for a browser that signed in with a code); a
password reset does not lift that pause. Since server 1.11.634 wrong
passwords and wrong codes typed a few at a time are counted as a series,
which a right one ends: the owner is told by e-mail at the 20th, and a
wrong one 3 hours after that e-mail, or later, pauses the count under the
same rules (*Server Admin Guide*, 13.5 and 13.6). Since server 1.11.671
(#1695) an administrator's action that gives access, takes a protection
away, deletes data or changes where OSCAR sends something asks for a
code of the second factor given in the last ten minutes in that session
(*Server Admin Guide*, 13.5).

### 2.3 Tier C — UIC Certification Reviewer (certifier role)

Holds the `certification_user` role. Sees only runs that a vendor's Test
Manager has explicitly shared.

**Authorized count:** as needed for the certification workload.

**Access mechanism:** OSCAR username + password.

### 2.4 Strict separation

A person holding Tier A access **must not** also hold Tier B or Tier C
on the same identity. Use a different email address (e.g.
`patrick.heuguet+ops@trackonpath.com` for the OSCAR admin account) so
that a compromise of one does not cascade. This is enforced by policy,
not by code.

---

## 3. Key Management

OSCAR depends on four long-lived secrets. All four live in
`/opt/OSCAR/OSCAR_Deploy/.env` on the production host with file
permissions `600` (root only).

### 3.1 Inventory

| Secret | Used by | Rotation cadence | What breaks on rotation |
|---|---|---|---|
| `ENCRYPTION_KEY` | At-rest encryption (creds + run_events + run_requests + scenarios + artifact files) | **NEVER ROTATE** under normal conditions | Without re-encryption pass, all encrypted data becomes unreadable |
| `JWT_SECRET` | Web session tokens | On suspected leak; otherwise indefinite | All active web sessions invalidated; users must re-login |
| `PLATFORM_BOOTSTRAP_TOKEN` | Creation of the first administrator via `POST /v1/auth/bootstrap/platform-user`. From server 1.11.566 the route creates that one only: with an active administrator it answers `409` and creates nobody | Once the first administrator is created, it is cleared: the line emptied in `.env` **and the container created again** (`docker compose up -d oscar`; a `restart` keeps the old value) | The bootstrap endpoint returns 503 until set again |
| Brevo SMTP key | Outbound emails (alerts, password reset, verification) | When Brevo rotates / on suspected leak | Email delivery stops until re-configured |

### 3.2 `ENCRYPTION_KEY` — the most critical secret

This is the AES-256-GCM key used to encrypt **all** at-rest data —
OAuth credentials in `users` table, log content, HTTP traffic, scenarios,
artifact files. **Losing this key means losing read access to every
encrypted byte.**

#### Generation (already done — for reference only)

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

#### Storage

- Primary: `/opt/OSCAR/OSCAR_Deploy/.env` on the VPS, mode 600, or, from
  server 1.11.584 (#1430), the file `OSCAR_Deploy/secrets/encryption_key`
  (folder 700, file 400, owned by the container's user) mounted as a Docker
  secret by `docker-compose.secrets.yml`: the key is then not in the
  container's configuration (*Server Admin Guide*, 13.7)
- Backup: in a 1Password (or equivalent) vault entry owned by both Tier A
  operators. The vault entry's audit log shows every access.

**What stays, on purpose.** The key is on the same machine as the database
it protects. OSCAR restarts by itself (an update, a crash, the host's
reboot), so it must read its key without a person: a key typed at each start
would leave OSCAR down until someone comes. What limits the exposure: the file
is readable by root and the container's user only; the backup archive that
holds it is encrypted (GnuPG, AES-256) with a passphrase kept apart; the vault
copy is the way back if the machine is lost. Someone who holds root on the
machine holds the data and the key alike, whatever is done here.

**Never** commit this key to git. **Never** paste it into chat, email,
ticket systems, or screenshots. **Never** copy it to a developer's laptop.

#### Rotation procedure (only if suspected leak)

If rotation is genuinely required, it is a planned ~2 h maintenance
window because every encrypted value must be re-encrypted under the
new key:

1. Announce maintenance window via OSCAR welcome news + email to admins
2. Generate new key (above command)
3. SSH to VPS; create `data/oscar.db.backup` and `data/artifacts.tgz`
   snapshot
4. Run a one-shot Node script that:
   - Loads every encrypted column / file using the **old** key
   - Re-encrypts using the **new** key
   - Commits in a single transaction per table
5. Update `.env` with the new `ENCRYPTION_KEY`
6. `docker compose up -d --force-recreate oscar`
7. Verify with the three CLI checks from Admin Guide § 15.6
8. After 7 days with no rollback need, delete the old-key backup

A re-encryption script template lives at
`OSCAR_Deploy/scripts/rekey-encryption.sh.example` — not committed yet
(it's an aspirational future file; for now, rekey requires hand-written
code).

### 3.3 `JWT_SECRET` — session signing

Cheaper to rotate. Effect: every user logged in must log in again.

The secret is made by the server at its first start and kept in the database,
encrypted under `ENCRYPTION_KEY` since server 1.11.598 (#1477): a copy of the
database without that key signs no session. A `JWT_SECRET` line in `.env` is
not read. If `ENCRYPTION_KEY` is replaced by another key, the stored secret no
longer reads: the server makes a new one at its next start, says so in its
log, and every session ends.

#### Rotation procedure

A signed-in administrator calls `POST /v1/admin/rotate-jwt-secret`. The
server makes a new secret, stores it and uses it at once: no restart, no
file to edit. The action is written to the audit log.

No page has a button for it yet. From an Admin page of OSCAR, open the
browser's console (F12 → Console) and run:

```js
fetch('/v1/admin/rotate-jwt-secret', { method: 'POST' }).then(r => r.json()).then(console.log)
```

It answers `{ rotated: true, … }`. From that moment all existing JWTs are
invalid, the administrator's own included. Users see the "session expired"
toast and are bounced to login.

> **Not through `.env`.** The server makes its session secret at its first
> start and keeps it in the database; it does not read the `JWT_SECRET`
> line of `.env`. Writing a new value there and restarting rotates nothing.

### 3.4 SMTP credentials

Brevo SMTP key. Since server 1.11.565 it is held in the server's
environment (`SMTP_PASS` in `/opt/OSCAR/OSCAR_Deploy/.env`; the Secret on
Kubernetes), with the rest of the mail server's settings: *Server Config*
shows them and changes none. Also held in
`OSCAR_Deploy/alertmanager/alertmanager.yml` for Alertmanager — a file
OSCAR writes from the same settings when "Apply alerting config" is clicked.

Since server 1.11.691 OSCAR sends the key to the mail server on an encrypted
connection only (TLS from the first byte, or STARTTLS), and sends nothing to
a mail server that offers neither (*Server Admin Guide*, 7).

An OSCAR whose mail server was saved from the page by an earlier version
keeps using those saved settings (in the database) until `.env` names a mail
server; the page says which of the two it reads. Move them to `.env` at the
next rotation at the latest.

Rotate when Brevo rotates (their dashboard notifies) or on suspected
leak. Procedure: Brevo → SMTP & API → generate new key → write it as
`SMTP_PASS` in `.env` (with `SMTP_HOST` and the other `SMTP_*` values if
they are not there yet) → `cd /opt/OSCAR/OSCAR_Deploy && sudo docker compose
up -d oscar`, when no run is in progress → *Server Config* → "Send test
email" → "Apply alerting config".

---

## 4. Backup Policy

### 4.1 What gets backed up

The SQLite database **`oscar.db`** and the **artifact directory**
(`data/artifacts/`) and the **datafiles directory**
(`data/datafiles/`). Everything else (Bruno collection, code, container
images) lives in git / GHCR and is reproducible.

### 4.2 Frequency and retention

- **Daily** snapshot at 03:00 UTC via cron (host-level)
- Retention: 14 days rolling
- **Pre-upgrade** snapshot before any `docker compose pull oscar`
- Retention: until the next stable upgrade is confirmed working
- **Quarterly** archive moved to off-host cold storage (UIC fileshare),
  retained 4 years for audit

### 4.3 Encryption at rest of backups

Backups inherit OSCAR's at-rest encryption envelope automatically:
- `oscar.db` — sensitive columns already AES-256-GCM encrypted in place
  (v1.11.0)
- `data/artifacts/*` — files written from v1.11.0+ are OSCAR1-enveloped;
  earlier files remain plaintext until naturally re-written or until the
  optional bulk-encrypt script runs. From server 1.11.685 a run's report
  files are compressed, then encrypted under the same key, in an envelope
  of their own (`OSCARZ`): about a tenth of the size in a backup

For **defence in depth**, the rolling backup tarballs are themselves
encrypted with `gpg --symmetric --cipher-algo AES256` using a passphrase
stored in the same 1Password vault as `ENCRYPTION_KEY`.

```bash
# Daily cron (sudo crontab -e):
0 3 * * * tar -C /opt/OSCAR/OSCAR_Deploy -czf - data | \
          gpg --batch --yes --symmetric --cipher-algo AES256 \
              --passphrase-file /root/.oscar-backup-pass \
              -o /opt/OSCAR/backups/oscar-$(date +\%F).tgz.gpg && \
          find /opt/OSCAR/backups -mtime +14 -delete
```

### 4.4 Restore procedure

```bash
ssh ubuntu@oscar.uic.org
sudo docker compose stop oscar
sudo gpg --batch --decrypt --passphrase-file /root/.oscar-backup-pass \
     /opt/OSCAR/backups/oscar-YYYY-MM-DD.tgz.gpg | \
  sudo tar -C /opt/OSCAR/OSCAR_Deploy -xzf -
sudo docker compose up -d oscar
```

Restore is destructive — confirm with the data owner before doing it
during business hours.

---

## 5. Incident Response

### 5.1 Severity levels

| Severity | Definition | First-response target |
|---|---|---|
| **SEV-1** | Production-down, security breach confirmed, or data loss | 15 min — notify both Tier A operators |
| **SEV-2** | Production degraded (slow, partial failures) | 1 h — Tier A primary investigates |
| **SEV-3** | A single tester or company affected; platform broadly healthy | 4 business h |
| **SEV-4** | Minor cosmetic / non-blocking | Next sprint |

### 5.2 Communication channels during an incident

1. **Internal**: WhatsApp / Signal group with both Tier A operators
2. **External (administrators)**: email to admin distribution list
3. **External (users)**: status banner on `oscar.uic.org` welcome page
   (`Oscar_Server/public/news/index.json` — push a "Service notice"
   entry with `tag: "Operations"`)
4. **External (UIC stakeholders)**: dedicated email if SEV-1 lasts > 1 h

### 5.3 SEV-1 incident playbook — "OSCAR is down"

This morning's `502 Bad Gateway` outage exercised this. The proven
sequence:

```bash
# 1. Confirm scope
curl -i https://oscar.uic.org/health  # from outside the VPS

# 2. SSH in, inspect
ssh ubuntu@oscar.uic.org
docker ps --filter name=oscar --format 'table {{.Names}}\t{{.Status}}'
docker logs oscar --tail 80

# 3. Quick remediation if container is restart-looping
sudo docker compose -f /opt/OSCAR/OSCAR_Deploy/docker-compose.yml restart oscar

# 4. If the last release broke things, start the image deployed before it
#    (auto-deploy-setup.md, "Rolling back production")
journalctl -t oscar-deploy | grep deployed

# 5. If a migration crashed, mark it complete in the DB to skip it on next boot
sudo apt install -y sqlite3  # one-time
sudo docker stop oscar
sudo sqlite3 /opt/OSCAR/OSCAR_Deploy/data/oscar.db \
  "INSERT OR REPLACE INTO schema_version (version, applied_at) VALUES (<N>, datetime('now'));"
sudo docker compose up -d --force-recreate oscar
```

The full incident from this morning is documented in § 8 below as a
worked example.

### 5.4 Vendor reports a data leak suspicion

1. **Acknowledge within 1 h** — confirm receipt, set expectation that
   investigation will take 24–72 h
2. **Preserve evidence** — snapshot `oscar.db`, `data/artifacts/`, and
   the auth_events log to a read-only copy before any remediation
3. **Investigate**:
   - What did the vendor see / share? Get a screenshot or repro path
   - Check `auth_events` table for anomalous access to that company's
     data
   - Check Loki logs (`{container="oscar"}`) for the affected time
     window
   - Check the share table — did anyone unexpectedly flip
     `shared_with_certifier_at`?
4. **Determine class**:
   - **Application bug** (e.g. tenant filter missed an endpoint) →
     patch, deploy, rotate `JWT_SECRET` to invalidate any sessions that
     used the leak, notify the vendor
   - **Credential leak** (an admin's account compromised) → send that
     admin a reset e-mail (*Manage Users*; an administrator sets no
     password, 1.11.592) and reset their second factor, audit their recent
     actions, rotate `JWT_SECRET`
   - **Host compromise** (Tier A access taken over) → full rebuild —
     new VPS, new `ENCRYPTION_KEY` (with re-encrypt pass), notify all
     companies, possibly involve UIC legal
5. **Communicate** — vendor first, then UIC stakeholders, then a
   redacted post-mortem to all administrators

### 5.5 Suspected key leak

If any of the four long-lived secrets is suspected leaked:

- `ENCRYPTION_KEY` → SEV-1, rotate-and-re-encrypt window (§ 3.2)
- `JWT_SECRET` → SEV-2, immediate rotation (§ 3.3)
- `PLATFORM_BOOTSTRAP_TOKEN` → no risk once it is cleared, since the server
  then accepts none. If it was still set: clear it (§ 3.1: empty the line
  and create the container again), then read the list of administrators and
  certifiers for an account nobody knows. From server 1.11.566 a token used
  while an administrator exists creates no account, and the attempt is in the
  audit log (`bootstrap_refused:administrator_exists`). From server 1.11.566 a token used
  while an administrator exists creates no account, and the attempt is in the
  audit log (`bootstrap_refused:administrator_exists`)
- SMTP key → SEV-2, rotate in Brevo + write the new key in the server's
  environment (§ 3.4)

### 5.6 A session on the host that nobody opened (#1818)

An e-mail *SSH session opened* (*OSCAR - Server Admin Guide*, 13.25) that
no Tier A operator answers for is **SEV-1** until it is explained: whoever
holds a session of an account that can use `sudo` or Docker can read what
the machine holds.

1. **Ask first** — the other Tier A operator, by the incident channel
   (§ 5.2). Most such e-mails end here.
2. **Look, and keep what you see** — on the host:
   `sudo /usr/local/sbin/oscar-ssh-sessions show`, `who`, `last -n 20`, and
   the journal of that time. Copy them to read-only storage (§ 6.3) before
   anything is changed.
3. **Close the way in** — take the key's line out of the account's
   authorized keys, then end the session. The e-mail gives the key's
   fingerprint and the name its line has.
4. **Read what changed** — run the daily check of the host by hand
   (*Server Admin Guide*, 13.15): its lines `checkout`, `scripts`,
   `containers`, `ssh` and `firewall` say what is no longer as the release
   published it. Read the audit log of OSCAR for the same hours.
5. **Treat what the machine holds as read** — `ENCRYPTION_KEY` (§ 3.2),
   `JWT_SECRET` (§ 3.3), the SMTP key (§ 3.4), the deploy key
   (*OSCAR - Server Hardening*, 3.6) and the backups' key (§ 4.3): replace
   each. Where the session had root and what it did cannot be told, it is
   the *host compromise* of § 5.4: a new machine.
6. **Communicate** as in § 5.4, step 5.

Refused attempts are not incidents and send no e-mail: fail2ban's `sshd`
jail answers them, the daily check says that it is in service, and the
Admin Dashboard shows how many were refused and how many addresses were
banned since the check's pass before.

---

## 6. Audit and Compliance

### 6.1 What's logged

- **OSCAR application audit log** (`auth_events` table) — every login,
  privilege change, share toggle, password reset, JWT rotation,
  admin-config change
- **Host system log** (`/var/log/auth.log`, `journalctl`) — every SSH
  connection, every `sudo` command
- **Sessions opened over SSH** (#1818; `sudo /usr/local/sbin/oscar-ssh-sessions show` on a
  Docker host where the reading is installed) — each session sshd accepted
  in the last 30 days, a person's or a promotion's; a person's is also sent
  by e-mail as it is read
- **Container logs** (Loki since v1.7, sent by Alloy since #1698) — OSCAR stdout /
  stderr, all dependent containers, indefinite retention by default
- **Deployments** (`journalctl -t oscar-deploy`) — every checkout move and
  every image started, by digest

### 6.2 Periodic reviews

| Cadence | Reviewed | Owner |
|---|---|---|
| Weekly | Open issues + open security alerts on the repo | Primary Tier A |
| Monthly | OSCAR admin and certifier user list (revoke inactive) | Primary Tier A |
| As received | The e-mail of each session opened over SSH on the host (§ 2.1): is it one of ours? | Both Tier A |
| Weekly | Admin Dashboard, card *This host*: the lines `sessions` and `fail2ban`, and the attempts refused | Primary Tier A |
| Quarterly | Host `auth.log` for unexpected sessions / sudo | Primary Tier A |
| Quarterly | Backup integrity (decrypt + restore to test VPS) | Primary Tier A |
| Half-yearly | Tier B admin list + this policy itself | UIC IT contact |
| Yearly | Full pen-test or external review | UIC procurement |

### 6.3 Evidence preservation

If a SEV-1 or SEV-2 incident occurs, all artefacts (logs, DB snapshot,
authn events for ±24h) are preserved on read-only storage for **180
days** before any deletion. This survives the normal backup retention
window.

---

## 7. Known Operational Risks Not Closed by Code

These are documented limitations. Operational discipline (this policy)
is the only mitigation:

1. **Tier A operator with debugger access can read everything.** Memory
   inspection of the OSCAR Node process recovers `ENCRYPTION_KEY` and
   decrypted payloads. Mitigation: keep Tier A count strictly to two
   trusted individuals; review `sudo` log quarterly.
2. **Backup passphrase is held by the same humans who hold Tier A
   access.** A compromised Tier A operator can decrypt backups. No code
   mitigation possible; this is fundamentally a trust problem.
3. **`compatibility.json` warnings do not block boot** — a vendor or
   operator running an untested server / collection combination only
   gets a log warning. Intentional (lets us run release candidates
   without a hard-fail) but worth knowing.
4. **DNS hijack on `oscar.uic.org`** — if UIC's DNS provider is
   compromised, an attacker can route the hostname to their own server
   and harvest credentials. Mitigation: DNSSEC if UIC supports it;
   certificate-pinning is impractical for a web app.
5. **Build supply chain** — a compromise of GitHub Actions, the GHCR
   registry, or a package OSCAR depends on (npm, Bruno CLI) could land
   a backdoor in the next `:stable` image. Mitigation: Dependabot
   alerts, CodeQL + Sonar gates, Trivy scans (each PR's three images,
   and every week the release's images and the pinned third-party ones),
   Kubescape and Trivy on the manifests and Dockerfiles, and the operator
   reviewing release notes before manually unlocking auto-update if a
   suspicious release lands.

### 7.1 Outbound calls to addresses a company chooses (accepted scanner findings)

OSCAR calls addresses that its users type in, by design. Three fields are
involved:

| Field | Who sets it | What OSCAR does with it |
|---|---|---|
| OSDM endpoint (`companies.api_base`) | Test Manager | Every request of every run |
| OAuth token address (`token_url`) | Tester | The token fetch |
| AI service address (`ai_config.base_url`, #801/#831) | Test Manager with AI access approved by an administrator | The connection test, the list of models, each AI analysis |

CodeQL (`js/request-forgery`) and Sonar (`jssecurity:S5144`) report these
calls as server-side request forgery (SSRF). The findings are **accepted**:
calling the address the company chose is the function itself. The risk
they describe is real, and these controls cover it:

- **https on a public host only** (`utils/urlPolicy.js`). Refused:
  - loopback, private (RFC 1918), link-local (including the cloud
    metadata address `169.254.169.254`), unique-local and CGNAT ranges;
  - reserved ranges and single-label host names (Docker service names,
    `localhost`).

  The check runs when the field is saved, and again with a DNS lookup
  just before each call (`usableUrlRefusal()`).
  A name that does not resolve is refused too, with its own sentence and
  the lookup's error code. A failed lookup is tried twice more first
  (from 1.11.614, #1545): on a cluster one of CoreDNS's resolvers refused
  the machine, and one run in two was refused.
- **No redirect is followed** (`redirect: 'manual'`): a public address
  cannot bounce the call to an internal one.
- **No credentials or query in the AI address**: name, password, query
  and fragment are refused.
- **Bounded answers**: an AI answer over 256 KB is refused. Every call has
  a time limit: 30 s for a test, 15 s for the model list, 5 min for an
  analysis.
- **Who can set the AI address**: only an approved Test Manager, per
  company or provider. Every save and test is in the audit log.
- **Keys**: the AI key is encrypted at rest and never returned to a
  browser. It is masked in any error that echoes it, and only sent to the
  connector and host it was typed for (`keyRefusal()`).
- **`ALLOW_PRIVATE_TARGETS=1`** turns the address rule off. It is for
  development and self-hosted boxes only, and must never be set on the
  production server. From server 1.11.569 the server says so at each start
  (a warning) and *Admin → Server Config* shows it above the server
  information, for as long as it is on.

Accepted alerts, for the record:
- the AI connector's single `fetch` (`services/aiConnector.js`), accepted
  on `main` in 2026-10 and again on PR #832;
- the earlier OSDM endpoint and token fetch findings (tracker S5).

**Points worth testing in a penetration test:**
1. **DNS rebinding.** The DNS answer checked by `usableUrlRefusal()` and
   the one used by `fetch` come from two separate lookups. A host that
   answers public, then private, could slip between them.
2. **Address forms.** Mixed encodings that could reach an internal
   address despite the parser: IPv6 forms, decimal or octal IPv4,
   IPv4-mapped IPv6.
3. **Token cross-over.** Whether one company's AI key or OSDM token can
   be made to reach another company's address.
4. **Rate limits on outbound calls.**
   - Connection test and model list: 30 per 15 min.
   - Analyses: 20 per hour.
   - One analysis running per Test Manager.

### 7.2 What the AI analysis sends out of OSCAR

An analysis is sent to the company's own AI service, never to a service
OSCAR chooses. Before anything is sent:
- the Test Manager sees the exact text in a preview;
- the run must carry that preview's hash, which also covers the model;
- the commitment text is accepted per company or provider, and an
  administrator approves each request.

**What is sent:**
- failed checks, with the run's values replaced;
- HTTP statuses and OSDM problem codes;
- scenario codes and their purpose;
- the Test Framework's declarations;
- findings (title, category, step);
- extracts of the OSDM specification;
- the provider's set-up checklist answers, never the `api.*` or `meta.*`
  ones;
- for the 15 most failing groups, one request and answer each.

**What is masked in those request and answer samples**
(`utils/aiMask.js`):
- personal data of passengers and purchasers: names, birth date, gender,
  contact, address, cards, identity documents. A passenger's card
  (`cards[]`) keeps its type and its issuer, not its number (#1722);
- connection data: tokens, client ids, secrets, requestor, and the key of a
  gateway in front of a provider (`subscriptionKey`,
  `Ocp-Apim-Subscription-Key`, `x-api-key`) when a body holds one (#1722);
- web addresses, replaced by `<url>`;
- a Problem's title and detail, with its `code` or, when the provider gives
  none, with a `status` or a `type` beside them (#1722).

**Never sent:** headers.

Each analysis stores its model, token counts and cost (#831) in
`ai_analysis`, with the result encrypted.

---

## 8. Worked Example — 2026-05-15 v19 Migration Outage

### What happened

PR #61 (vendor data sovereignty, Phase 1 + 2) auto-merged at 07:20 UTC.
The CI pipeline built a new `:stable` image. Watchtower picked it up at
~12:31 UTC and recreated the `oscar` container. The container's
schema migration v19 crashed with
`TypeError: Provided value cannot be bound to SQLite parameter 2` —
the migration used `SELECT rowid` but Node 22's built-in `node:sqlite`
doesn't surface `rowid` as a row property without explicit aliasing.

Container exited 1 → autoheal restarted → same crash → restart-loop →
502 Bad Gateway visible to all users.

### Time to recovery: ~1 h 45 min from user-reported outage to full restoration

**12:31** — Watchtower applies v1.11.0 image.

**13:25** — User opens browser, sees 502.

**13:30** — User reports to Tier A primary (this conversation).

**13:35** — Initial diagnosis: container in restart loop, root cause
identified as v19 migration crash.

**13:40** — First recovery attempt: `:edge` image re-tag → OSCAR boots
on v1.2.0 (very old, but functional). Partial recovery — users can log
in but features missing.

**14:00** — Watchtower polled again, pulled v1.11.0, removed the `:edge`
image during cleanup. Container crash-loops AGAIN.

**14:08** — Recovery option B: install `sqlite3` on host, manually
INSERT `schema_version (version=19)`, recreate container. Migration
skipped, OSCAR boots cleanly on v1.11.0.

**14:11** — Container healthy. Full feature set restored.

**14:25** — Hotfix PR #62 (v1.11.1) merged; image built; Watchtower
will pick up the corrected migration on its next poll. No further user
action needed; new image is a no-op against `schema_version=19`.

### What worked

- Healthcheck + autoheal correctly identified the container as unhealthy
- Loki captured the full stack trace for diagnosis
- The schema_version manual bump was a clean recovery mechanism — the
  v19 migration is purely a one-time backfill, so skipping it leaves
  the system in a working state (existing rows stay plaintext, new
  writes encrypted via `colEncrypt`)
- The mixed-state read helpers (legacy plaintext + new ciphertext)
  designed for backward compat ALSO turned out to be the right design
  for partial-migration recovery

### What didn't work

- **No quick rollback to a known-good tagged image** — `:edge` was the
  only locally-cached fallback, and it was v1.2.0 (months stale).
  Lesson: keep at least the most recent two `:stable` versions
  available, either as tagged images on GHCR or pre-pulled on the host.
- **Watchtower's `image_name` log column is misleading** — it showed
  `image_name=...:stable` even while removing the previous `:edge`
  image. Made debugging slower than it needed to be.
- **The v19 migration was tested only on an empty DB.** Local CI tests
  exercised `colEncrypt` / `colDecrypt` thoroughly but never seeded
  rows + ran the migration end-to-end. Adding that test is on the
  backlog.

### Action items from this incident

| Item | Owner | Status |
|---|---|---|
| Pin the last 3 stable image tags to GHCR (`stable-1`, `stable-2`, `stable-3`) so rollback always has options | Tier A primary | TODO |
| Add an integration test that seeds rows, runs every migration, asserts data integrity | Backlog | TODO |
| Document the `INSERT OR REPLACE INTO schema_version` manual recovery in the Admin Guide | This document, § 5.3 | ✅ done |
| Quarterly fire-drill: practice the SEV-1 playbook on a staging VPS | Tier A primary | TODO (first drill: Q3 2026) |

---

## 9. Reading Guide

When something happens, which doc to open first:

| Situation | Read first |
|---|---|
| "Something is wrong with OSCAR" | This document § 5 (Incident response) |
| Need to understand what role can do what | Admin Guide § 13 + § 15 |
| Configuring SMTP, alerts, observability | Admin Guide § 14 |
| Setting up a new self-hosted instance | Self-Hosted Quick Start |
| Bringing a new admin onboard | This document § 2 + Admin Guide § 13.1 |
| Annual review of access lists | This document § 6.2 |
| Forensic investigation of an incident | This document § 5.4 + § 6.3 |

---

## 10. Change Log of This Policy

| Date | Change | Author |
|---|---|---|
| 2026-05-15 | Initial issue. Captures policy state after issue #60 Phases 1–3 land. Worked example from same-day v19 migration outage included. | Patrick Heuguet |
| 2026-10-18 | § 7.1 outbound calls to company-chosen addresses (accepted SSRF findings, points for the penetration test) and § 7.2 what the AI analysis sends. | Patrick Heuguet |
| 2027-01-01 | § 2.1 every session opened over SSH on the host is told by e-mail; § 5.6 a session nobody opened; § 6.1 and § 6.2 the list of sessions and its reviews (#1818). | Maintainer |

This policy is reviewed half-yearly (§ 6.2). Substantive changes are
recorded above with rationale.
