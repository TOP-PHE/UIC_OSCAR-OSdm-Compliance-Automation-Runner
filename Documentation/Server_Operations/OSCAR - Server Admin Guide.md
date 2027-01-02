# OSCAR — Server Administrator Guide

## License and Copyright
This document is the property of UIC (Union Internationale des Chemins de fer).
"This material is copyrighted by UIC, Union Internationale des Chemins de fer © 2026."

---

## 1. Overview

OSCAR (OSDM Conformance Automation Runner) is a Node.js server process that runs locally on a Windows machine. It exposes a web interface on port 3001 and manages the execution of OTST Bruno test collections against OSDM API endpoints.

This guide covers day-to-day server operations for the administrator: starting, stopping, monitoring, and troubleshooting.

---

## 2. Prerequisites

Before starting the server, verify the following are in place:

| Item | Expected value / location |
|---|---|
| Node.js | v24 or higher. Run `node -v` to check. |
| Bruno CLI | `C:\Users\patri\AppData\Roaming\npm\bru.cmd` |
| OTST Collection | `C:\Users\patri\OneDrive\...\OTST_V2.0.1` |
| Server folder | `C:\Users\patri\OneDrive\...\UIC-OSCAR\oscar-server` |
| `.env` file | Must exist in the server folder root (see Section 7) |
| `node_modules` | Must exist. If not, run `npm install` once before first start. |

---

## 3. Starting the Server

### 3.1 Normal Start

Open a PowerShell window and run:

```powershell
cd "C:\Users\patri\OneDrive\Documents\TrackOnPath\Contract_execution\UIC_New_Revenue_Management project\projets\OSDM\OTST\UIC-OSCAR\oscar-server"
node src/server.js
```

You should see the startup banner:

```
╔═══════════════════════════════════════════════╗
║   OSCAR — OSDM Conformance Automation Runner  ║
║   http://localhost:3001                        ║
╚═══════════════════════════════════════════════╝

[server] Collection : C:\Users\patri\...\OTST_V2.0.1
[server] Bruno CLI  : C:\Users\patri\AppData\Roaming\npm\bru.cmd
[server] Data dir   : C:\Users\patri\...\oscar-server\data\datafiles
```

The server is ready when you see that banner. Open `http://localhost:3001` in a browser to access the web UI.

### 3.2 Development Mode (auto-restart on file changes)

```powershell
node --watch src/server.js
```

Use this during development only. The process restarts automatically when any source file changes.

**A developer's server says so: `NODE_ENV=development`** (server 1.11.635). With that line in `.env` and no mail server configured, the links OSCAR would send by e-mail (access request, password reset) are answered to the page that asked and written in the server's log, and they are built from the address the browser used when `APP_URL` is not set. A server whose `NODE_ENV` is not set does neither: it sends its links by e-mail only and builds them from `APP_URL` only, as a production server does, and says so in one line at each start. The container images set `NODE_ENV=production` themselves.

### 3.3 Keeping the PowerShell window open

The server process is attached to the PowerShell window. **Do not close the window** while the server needs to be running. If you close it, the server stops immediately.

To keep the server running in the background, use Windows Task Scheduler (see Section 6) or simply leave the PowerShell window minimized.

---

## 4. Stopping the Server

### 4.1 Clean Stop (recommended)

In the PowerShell window where the server is running, press:

```
Ctrl + C
```

This sends an interrupt signal. The server finishes any in-flight requests and exits cleanly. Any run currently executing will be interrupted.

### 4.2 Force Stop — Port Already in Use

If you try to start the server and get:

```
Error: listen EADDRINUSE: address already in use :::3001
```

It means a previous server process is still running (possibly from a previous PowerShell session that was closed without `Ctrl+C`).

**Find and kill the process occupying port 3001:**

```powershell
# Step 1 — find the process ID (PID) using port 3001
Get-NetTCPConnection -LocalPort 3001 -State Listen

# Step 2 — kill it (replace 1234 with the actual PID shown above)
Stop-Process -Id 1234 -Force
```

Or in a single command:

```powershell
Stop-Process -Id (Get-NetTCPConnection -LocalPort 3001 -State Listen).OwningProcess -Force
```

Then start the server normally.

### 4.3 Force Stop — Process Not Responding

If the Node.js process hangs and `Ctrl+C` is not working:

```powershell
# Kill all Node.js processes (use only if you have no other Node processes running)
Stop-Process -Name node -Force

# Or target a specific PID
Stop-Process -Id <PID> -Force
```

To find the PID of the OSCAR server process:

```powershell
Get-Process node | Select-Object Id, CPU, WorkingSet, StartTime
```

---

## 5. Checking Server Status

### 5.1 Health Check Endpoint

While the server is running, open a browser or run:

```powershell
Invoke-RestMethod http://localhost:3001/health
```

Expected response:

```json
{
  "status": "ok",
  "version": "1.0.0",
  "queue": {
    "depth": 0,
    "running": 0
  }
}
```

- `queue.depth` — number of runs waiting to execute.
- `queue.running` — number of runs currently executing (max 1 in MVP).

### 5.2 Checking if the Port is Occupied

```powershell
Get-NetTCPConnection -LocalPort 3001 -State Listen
```

If this returns a row, the server is running. If it returns nothing, the server is stopped.

### 5.3 Checking the Node.js Process

```powershell
Get-Process node
```

---

## 6. Restarting the Server

There is no daemon or service wrapper in the MVP. Restart = stop then start.

```powershell
# Stop (if running in this window)
Ctrl + C

# Or force stop if needed
Stop-Process -Id (Get-NetTCPConnection -LocalPort 3001 -State Listen).OwningProcess -Force

# Start again
node src/server.js
```

**When to restart:**
- After editing any file in `src/`.
- After editing `.env`.
- After running `npm install` to add or update packages.
- After a crash (the process exits automatically on unhandled exceptions).

---

## 7. Configuration — The `.env` File

All **boot-time** server configuration is in `oscar-server\.env`. The server reads this file on startup.

> **Since v1.7.0**, most operational settings (`MAX_CONCURRENT_RUNS`, `PARALLEL_STAGGER_MS`, `RUN_TIMEOUT_MS`, `LOG_LEVEL`) are also editable at runtime from **Admin → Server Config** in the web UI, **without a restart**. The DB value takes precedence over the matching `.env` value as soon as you save it. The `.env` file is still used to seed the database on first boot, and to hold the secrets that must exist before the DB is even open (`ENCRYPTION_KEY`, `OSCAR_DB_PATH`, `PORT`).
>
> **The mail server (`SMTP_*`) is the other way round since server 1.11.565** (#1363): it is part of the installation, so it is read from the server's environment (`.env`; on Kubernetes the settings and the Secret) and *Server Config* shows it without changing it. See "SMTP" below.

```ini
# Port the server listens on
PORT=3001

# Secret used to sign JWT authentication tokens
# Change before any production deployment
JWT_SECRET=oscar-uic-jwt-secret-change-before-production-deployment-2026

# 32-byte AES-256 key (64 hex characters) used to encrypt credentials in the database
# Generate a new one with: node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
# WARNING: changing this key will invalidate all stored encrypted credentials
ENCRYPTION_KEY=6db303fa21634cb8ddb0fb014306dfef4c93cb1f6af5975fcb0b29029148e34b

# Absolute path to the root of the OTST Bruno collection
COLLECTION_PATH=C:\Users\patri\OneDrive\...\OTST_V2.0.1

# Full path to the Bruno CLI command
BRU_CMD=C:\Users\patri\AppData\Roaming\npm\bru.cmd

# JSON_SCHEMA_URL (the OSDM data file JSON schema) is left unset: OSCAR
# serves the schema itself and gives each run its address. Do NOT use the
# deprecated OSDM-testing/exch_dev GitHub URL — its schema is out of sync
# and produces false-positive validation failures.
# JSON_SCHEMA_URL=

# Maximum time (ms) a single Bruno run is allowed to run before it is killed
RUN_TIMEOUT_MS=600000

# Maximum number of simultaneous runs (keep at 1 for MVP)
MAX_CONCURRENT_RUNS=1
```

### Environment Variables Reference

#### Required

| Variable | Description |
|----------|-------------|
| `ENCRYPTION_KEY` | AES-256-GCM key (64 hex chars) |
| `COLLECTION_PATH` | Absolute path to Bruno collection folder |
| `BRU_CMD` | Absolute path to `bru.cmd` (Windows) or `bru` (Linux) executable |

#### Optional

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT` | `3001` | Server port |
| `MAX_CONCURRENT_RUNS` | `10` | Global cap on parallel runs, 1 to 50 (also editable in admin UI). Each run is a Bruno process on the host: raise it in steps (20, 30, 40, 50) and at each step watch the host's memory and CPU (`docker stats`, `top`), which OSCAR's own metrics do not show. Stop when the runs finished a minute no longer go up. Each company also stays within its own *Concurrent Session Limit* (1 to 10) (#1004) |
| `PARALLEL_STAGGER_MS` | `2000` | Not applied: read, but no launch waits on it (#1015). Free slots are shared fairly instead: the company or provider with the fewest runs going gets the next one, then its batch with the fewest |
| `RUN_TIMEOUT_MS` | `600000` | Hard timeout per run (ms, default 10 min). A scenario can request a longer wait via `expiredBookingMaxWaitMinutes` (#204) — see the next row for the cap. |
| `RUN_HARD_MAX_TIMEOUT_MS` | `1800000` | **Server-wide ceiling** for the per-run hard timeout when a scenario opts into a longer wait (`expiredBookingMaxWaitMinutes` on the expired-booking test, #204). The runner extends the worker SIGTERM to `max(RUN_TIMEOUT_MS, scenario wait + buffer)` but never above this value. Default 30 min. Raise it if you need to test providers with confirmation deadlines longer than ~25 min — e.g. an expired-OFFER test against a provider whose `preBookableUntil` is offer +30 min needs ≥ `1920000`. Since #394 also editable in the admin panel (Server Config → "Run Budget Ceiling (ms)"); a value saved there is stored in `server_config` and **overrides this env var**. |
| `RUN_IDLE_TIMEOUT_MS` | `300000` | **Silent run limit** (#646). A run whose Bruno writes nothing for this long is stopped, with a log line saying that most often a request to the provider got no answer (a provider that is down, or blocks this server's address). `0` turns it off. Not applied to a run whose scenario waits on purpose: an expiry test switched on, with or without its max wait (#656), or a refund-receipt wait. The run log then says so ("No stop on silence for this run"). Also editable in the admin panel (Server Config → "Silent Run Limit (ms)"). |
| `RUN_FIRST_LINE_TIMEOUT_MS` | `180000` | **Run pod first line limit** (#1336), on a cluster only (`RUN_ISOLATION=pod`). A run whose pod, once it holds the run, writes no line for this long is stopped and its pod given up; the run reads *Run not finished*, to run again. Applied whatever the silent run limit says, expiry tests included: every scenario writes its first lines at once. The pod's work folder and Bruno's start took 28 s at most in the campaigns measured. `0` turns it off. Also editable in the admin panel (Server Config → "Run Pod First Line Limit (ms)"). |
| `TOKEN_WATCHDOG_INTERVAL_MS` | `300000` | **OAuth token watchdog tick interval** (#204). While a Bruno run is in flight, the runner ticks every N ms and calls `resolveAccessToken` on the cached per-tester token — the cache's own safety-margin check then decides whether to refetch from the OAuth server or no-op against cache. Keeps the cached token fresh under long-running scenario series. Default 5 min. Set to `0` to disable. Skipped automatically for bearer-mode runs. |
| `ALLOWED_ORIGINS` | (all) | Comma-separated CORS whitelist |
| `APP_URL` | `http://localhost:3001` | Base URL of the links OSCAR sends, and the address a Company API account names in its sign-in. Required on every server but a developer's (`NODE_ENV=development`): without it the administrator's reset link and the API's token endpoint answer `503` |
| `NODE_ENV` | (unset; `production` in the container images since server 1.11.635) | `production` on a server people use: HTTPS redirect, secure cookies, JSON logs. `development` on a developer's machine only: without a mail server, links are answered and logged instead of sent, and built from the request's address when `APP_URL` is not set (section 3.2). Not set, or any other word: neither of the two, with a line saying so at each start |
| `PLATFORM_BOOTSTRAP_TOKEN` | (unset) | Token for creating the first administrator. The route creates no other account once one exists (server 1.11.566); remove the token afterwards. While it is still set, the server says so at each start and *Server Config* shows it |

#### The server's process (server 1.11.676, #1719)

Three things of the Node process that runs the server are named, not left to
Node's defaults. The server says what it was given in one line at its start,
`Process settings`, with `keepAliveTimeoutMs`, `headersTimeoutMs`,
`heapLimitMb` and `threadPoolSize`.

| Variable | Default | Description |
|----------|---------|-------------|
| `KEEP_ALIVE_TIMEOUT_MS` | `95000` | How long the server keeps a connection nothing is sent on (1000 to 600000). Longer than the proxy in front keeps one (Traefik: 90 s), so that the proxy is the one that closes it. Name it only for a proxy that keeps a connection longer than 90 s |
| `HEADERS_TIMEOUT_MS` | `100000` | How long the server waits for a request's headers (1000 to 600000). Longer than the keep-alive: named no longer, or not named beside a longer keep-alive, it is the keep-alive and five seconds |
| `OSCAR_HEAP_MB` | `2048` | **Docker host only** (`OSCAR_Deploy/.env`). The heap's ceiling, in MB of old space: `docker-compose.yml` starts Node with `--max-old-space-size` of that value. On a cluster the ceiling is in the Deployment, beside the memory limit (512 under 1 GiB, 1536 under k3s's 3 GiB) |
| `UV_THREADPOOL_SIZE` | `16` in the deployment files (`4` when not named) | The threads Node reads files, resolves names, derives keys and compresses with. Node reads it before the server's code runs: it is in the container's environment, never read from a file by the server |

- **A value that cannot be used does not keep the server down.** The default
  is taken and a line of the start says which value and which default.
- **`heapLimitMb` is the ceiling V8 holds**: the old space named, and its
  young generation (560 for 512, 1728 for 1536, 2240 for 2048 on Node 24).
- **The heap's ceiling is not a memory limit.** On a Docker host the `oscar`
  container has no memory limit and gets none here; the ceiling is what Node
  took by itself on a machine of less than 15 GB.
- **The runs' processes get none of these**: a run's Bruno process starts
  from its own short list of variables.
- **Reading the proxy's `502`s.** A request the proxy sends on a connection
  the server has just closed never reaches the server: the proxy answers
  `502 Bad Gateway` itself, OSCAR's log has no line for it and
  `oscar_http_request_duration_seconds` does not count it. With the server
  keeping its idle connections longer than the proxy, the proxy closes them
  first and that case does not arise. To compare before and after on a
  cluster, count Traefik's own `502`s over a batch
  (`traefik_service_requests_total{code="502"}` where Traefik's metrics are
  scraped, or its access log where it is switched on). nginx as
  `oscar.conf.example` configures it keeps no idle connection to the server.

#### SMTP (required for invitations, password resets and alerts)

| Variable | Default | Description |
|----------|---------|-------------|
| `SMTP_HOST` | (unset) | SMTP server hostname. **Set, it makes the environment the source of every mail setting** |
| `SMTP_PORT` | `587` | SMTP port |
| `SMTP_SECURE` | `false` | `true`: TLS from the first byte (port 465). Any other value: the connection starts in plain text and STARTTLS encrypts it (port 587) before anything is sent on it. See the paragraph below |
| `SMTP_USER` | (unset) | SMTP username. OSCAR sends e-mail only when this and `SMTP_PASS` are both set |
| `SMTP_PASS` | (unset) | SMTP password |
| `SMTP_FROM` | `OSCAR Platform <noreply@oscar.uic.org>` | From header for emails: `Name <address>`, or the address alone. Since server 1.11.688 a value that is not one address (quotation marks kept around the whole value, a name without an address, text after the address) sends no e-mail, and *Send Test Email* answers `Invalid sender`. Since server 1.11.690 *Server Config* and the start log say so beforehand (below) |

**The connection to the mail server is encrypted, or nothing is sent (server
1.11.691, #1761).** OSCAR signs in to the mail server with `SMTP_USER` and
`SMTP_PASS`. It sends neither of them, and no message, on a connection that
is not encrypted:

| `SMTP_SECURE` | The connection | A mail server that cannot do it |
|---|---|---|
| `true` | TLS from the first byte, the mail server's certificate checked | the send fails (`ESOCKET`), as before |
| anything else | OSCAR asks for STARTTLS, checks the certificate, and signs in only then | **the send fails** with `code: ETLS` at `command: STARTTLS`, and the mail server receives no user, no password and no message. Before 1.11.691 OSCAR went on without encryption with a mail server whose answer offered no STARTTLS |

A send that fails this way is one like the others: *Send test email* shows
the code, the server's log line holds it, it is counted in
`oscar_smtp_send_total{result="failure"}` and the alert `OscarSmtpDegraded`
(14.2) fires.

**If *Send test email* answers `ETLS` after an upgrade**, the mail server
offers no STARTTLS on the port named: set `SMTP_PORT` to the port where it
does (usually 587), or to its TLS port (usually 465) with
`SMTP_SECURE=true`, then create the container again as below. No setting
allows a sign-in on a connection that is not encrypted. A mail server that
asks for no sign-in is not a case OSCAR has: without `SMTP_USER` or without
`SMTP_PASS` it sends nothing, as before.

**Alertmanager's alert e-mails follow the same rule (server 1.11.692,
#1765).** The file OSCAR writes for Alertmanager from these settings (14.3)
says so:

| `SMTP_SECURE` | In Alertmanager's file | What Alertmanager does |
|---|---|---|
| `true` | `smtp_require_tls: true` and `smtp_force_implicit_tls: true` | TLS from the first byte on the port named, whichever it is, then the sign-in. To a mail server that does not start with TLS on that port it sends nothing (`establish TLS connection to server` in its log) |
| anything else | `smtp_require_tls: true`, and on port 465 `smtp_force_implicit_tls: false` as well (server 1.11.694) | STARTTLS, then the sign-in, on port 465 as on any other. To a mail server that offers no STARTTLS it sends nothing (`'require_tls' is true … does not advertise the STARTTLS extension` in its log) |

Before 1.11.692 the file left the choice of TLS from the first byte to
Alertmanager, which makes it on port 465 only: with `SMTP_SECURE=true` and
another port, an alert e-mail did not take the connection OSCAR's own
e-mails take. With `SMTP_SECURE` not `true`, off port 465, the file is the
one of before, line for line.

**The port decides nothing: what *Send test email* shows is what an alert
e-mail does (server 1.11.694, #1767).** OSCAR reads `SMTP_SECURE` and never
the port. Left to itself, Alertmanager starts TLS at the first byte on port
465 whatever `SMTP_SECURE` says. From 1.11.694 the file says which on that
port too, so that for the same settings and the same mail server the two do
the same in every case: both send on a connection encrypted the same way,
or neither sends. The release's Alertmanager is run on these files beside
OSCAR's own mailer at each change of either (14.9).

- **On a Docker host there is nothing to do,** but for the case of the next
  line. The server writes the file at its start and Alertmanager reads it
  again.
- **`SMTP_PORT=465` without `SMTP_SECURE=true`: look before the upgrade to
  1.11.694.** Click **Send test email** on Server Config. If it fails (the
  usual case: port 465 is a TLS port), OSCAR's own e-mails do not leave
  today while the alert e-mails do, and from 1.11.694 the alert e-mails stop
  as well: set `SMTP_SECURE=true` and create the container again as below,
  and both leave. If the test e-mail arrives, the mail server offers
  STARTTLS on that port: the alert e-mails, which did not leave there until
  now, start to leave, and there is nothing to set.
- **On Kubernetes, with `SMTP_SECURE=true` or with port 465,** make
  Alertmanager's Secret again (guide *OSCAR - k3s on one VPS*, section 8a,
  step 1): the server does not write it.
- Alertmanager reads `smtp_force_implicit_tls` since its version 0.31.0;
  the compose file names 0.35.1 and the cluster's chart installs 0.34.1.
  With `SMTP_SECURE=true` or with port 465, an older Alertmanager refuses
  the whole file and goes on with the one it had: the **Alerting** section
  of Server Config says so and `OscarAlertmanagerConfigNotLoaded` fires
  (14.8). What to do is in 14.9.

**Where the mail settings come from (server 1.11.565, #1363).** The mail
server is part of the installation, as the encryption key is. *Server
Config* shows the settings in use and sends a test e-mail; it changes none
of them.

| The environment… | The settings read | *Server Config* says |
|---|---|---|
| names a mail server (`SMTP_HOST` set) | the environment's, all six; one it leaves out takes its default, never a saved value | "Set in the server's environment" |
| names none, and an earlier version saved one from the page | the saved ones, as before | "Saved from this page by an earlier version" |
| names none, and none was saved | none: no e-mail is sent | "No mail server is set" |

**To change the mail server:** edit the `SMTP_*` lines of
`/opt/OSCAR/OSCAR_Deploy/.env`, then create the container again, when no
run is in progress (a `restart` keeps the container and its old values):

```bash
cd /opt/OSCAR/OSCAR_Deploy && sudo docker compose up -d oscar
```

With the monitoring stack, name both compose files instead, or the server
comes back without the volume it shares with Alertmanager: the
*installation-guide*, section 3, gives two lines that read them from the
running container.

Then *Server Config* → **Send test email**, and, with the alerting stack,
**Apply alerting config** so that Alertmanager gets the new settings. On
Kubernetes: `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_FROM` in the
settings, `SMTP_PASS` in the Secret, apply and restart the server.

The server says once at its start where it reads them (`Mail settings: …`),
as a warning while they are still the saved ones. A mail server named by the
environment is not copied into the database.

**A sender that stops every e-mail (server 1.11.690).** The mail library
sends nothing under a sender it does not read as an address: no invitation,
no password reset, no notice. The server asks the library itself how it
reads `SMTP_FROM`, and says so in two places before any send is tried:

- *Server Config*, above the mail settings: *The mail library does not read
  the sender setting (SMTP_FROM) as a sender address: the server sends no
  e-mail until it is corrected…*, with the two forms to write and, at its
  end, what the library refuses.
- The start log, once, as a warning: `Mail settings: the mail library does
  not read SMTP_FROM as a sender address: no e-mail is sent until it is
  corrected. …` The line names the setting and never its value: *Server
  Config* shows the value as the server holds it.

| What the value looks like | Why it is refused | Write |
|---|---|---|
| `"OSCAR Platform <noreply@example.org>"` | The quotation marks written around the value are part of it: what set the environment did not take them away | `OSCAR Platform <noreply@example.org>` |
| `OSCAR Platform` | A name and no address | `OSCAR Platform <noreply@example.org>` |
| `OSCAR@UIC <noreply@example.org>` | An `@` in the name | `OSCAR at UIC <noreply@example.org>`, or the name between quotation marks: `"OSCAR@UIC" <noreply@example.org>` |
| `OSCAR Platform <noreply@example.org> production` | Text after the address | `OSCAR Platform production <noreply@example.org>` |

Whether quotation marks around a value are taken away depends on what reads
the file the environment is set in. *Server Config* settles it: when the
field shows the quotation marks, they are part of the value.

After the correction, create the server again as above: the line is gone
from the start log, the hint from the page, and **Send test email** shows
whether the mail server takes the sender.

The hint is given exactly where a send would fail: nothing else is judged.
A value the library still sends under gets none, even when it is neither of
the two forms (a closing bracket missing, two addresses, a space in the
address: `OSCAR <no reply@example.org>` leaves under `reply@example.org`).
Keep to the two forms.

All passwords must be at least 12 characters and contain uppercase, lowercase, and a digit.

### 7.1 Changing the Port

Edit `PORT=3001` to any free port, then restart. Access the UI at `http://localhost:<new_port>`.

### 7.2 Rotating the Encryption Key

> **Warning:** If you change `ENCRYPTION_KEY`, all previously encrypted credentials stored in the database (bearer tokens, client secrets, etc.) become unreadable. Every company profile will need to be reconfigured after a key rotation.

To generate a new key:

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

---

## 8. Data and File Locations

| Location | Contents |
|---|---|
| `data/oscar.db` | SQLite database — users, companies, runs, logs |
| `data/datafiles/` | Uploaded data files (`{slug}-datafile.json` per company, and `{slug}-datafile.previous.json`, the file the last upload replaced, §15.23) |
| `data/artifacts/` | Per-run artifacts: `{runId}/report.html`, `{runId}/.bru_results.json` |
| `{COLLECTION_PATH}/environments/` | Ephemeral `.yml` env files (created at run start, deleted at run end) |
| `{COLLECTION_PATH}/Validation_Reports/` | Raw HTML reports from `reportGenerator.js` (Bruno writes here) |

### 8.1 Database Backup

The entire state of OSCAR is contained in a single file: `data/oscar.db`.

To back it up (while the server is stopped):

```powershell
Copy-Item "data\oscar.db" "data\oscar.db.backup-$(Get-Date -Format 'yyyyMMdd')"
```

To restore, stop the server, replace `oscar.db` with the backup, and restart.

### 8.2 Cleaning Up Old Artifacts

Since server 1.11.684 the server removes the report files of old runs itself, with the rest of their detail: `data/artifacts/` holds one folder per run whose detail is kept, 90 days by default (section 13.21). Nothing has to be deleted by hand, and nothing should be: a folder removed by hand leaves the run's rows as they were, and its report links answer "not found".

Since server 1.11.685 a run's report files are stored compressed, then encrypted: the folder of a run takes about a tenth of what it took (section 13.22).

---

## 9. Common Issues and Fixes

### 9.1 Port Already in Use

```
Error: listen EADDRINUSE: address already in use :::3001
```

**Fix:**
```powershell
Stop-Process -Id (Get-NetTCPConnection -LocalPort 3001 -State Listen).OwningProcess -Force
node src/server.js
```

### 9.2 Missing Environment Variables on Start

```
[server] FATAL: Missing required environment variables: ENCRYPTION_KEY, COLLECTION_PATH
```

**Fix:** Check that `.env` exists in the `oscar-server` folder and contains all required keys. The server must be started from inside the `oscar-server` directory.

### 9.3 Run Stays QUEUED Forever

**Possible causes:**
- A previous run is still executing (MVP allows only 1 concurrent run).
- The previous run crashed mid-execution, leaving the queue locked.

**Fix:** Restart the server. Runs that were RUNNING when the server crashed will remain in RUNNING state in the database — update them manually if needed:

```powershell
# Open the SQLite database and manually fix stuck runs
node -e "
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync('data/oscar.db');
  const r = db.prepare(\"UPDATE runs SET status='FAILED', error_message='Server restarted during execution' WHERE status='RUNNING'\").run();
  console.log('Fixed', r.changes, 'stuck run(s)');
"
```

### 9.4 Bruno Not Found

```
[runner] Process error: spawn bru.cmd ENOENT
```

**Fix:** Verify `BRU_CMD` in `.env` points to the correct path:

```powershell
Test-Path "C:\Users\patri\AppData\Roaming\npm\bru.cmd"
# Should return: True
```

### 9.5 Run Completes But No HTML Report Artifact

Check the server logs for `[runner] No reportGenerator HTML found`. This means `reportGenerator.js` did not produce a report file in `Validation_Reports/`.

**Possible causes:**
- The Bruno collection errored before any assertion was written.
- The `COLLECTION_PATH` is wrong.
- `Validation_Reports/` directory could not be created.

### 9.6 SQLite Experimental Warning

```
ExperimentalWarning: SQLite is an experimental feature and might change at any time
```

Node.js 22 prints it, and Node.js 24 before 24.15. Since Node.js 24.15 the built-in `node:sqlite` module is a release candidate and prints nothing: the server image (Node.js 24.24) starts without this line. On an earlier Node.js, suppress it with:

```powershell
node --no-warnings src/server.js
```

### 9.7 Data File Not Found During Run

```
No data file uploaded. Upload a data file in your company profile before running.
```

**Fix:** Go to the company profile page (`/profile.html`) and upload a `datafile.json` for the company before submitting a run.

### 9.8 `npm audit` Warnings After Install

After `npm install` (or an `npm ci`), npm may print advisories like:

```
# npm audit report
uuid  <14.0.0
Severity: moderate
uuid: Missing buffer bounds check in v3/v5/v6 when buf is provided
fix available via `npm audit fix --force`
Will install uuid@14.0.0, which is a breaking change
```

**Do not run `npm audit fix --force` reflexively.** The `--force` flag disables npm's semver safety and accepts major-version upgrades — those can introduce breaking API changes that OSCAR's code hasn't been tested against.

**Policy for OSCAR:**

1. **Read the advisory first.** Many advisories describe vulnerabilities in API surfaces OSCAR doesn't use. For example, the uuid v3/v5/v6 buffer-bounds CVE is irrelevant to us because every OSCAR call site uses `uuid.v4()` only, never the vulnerable variants.
2. **`npm audit fix` (without `--force`)** is safe — it only applies patch and minor updates that the package.json's caret range (`^x.y.z`) already permits. Run this freely after upgrades.
3. **`npm audit fix --force`** is **forbidden** without prior review. It crosses semver-major boundaries and may replace a dependency with an incompatible successor in a single command. If an advisory genuinely affects OSCAR and only a major upgrade fixes it, raise it on the OSCAR repo so it can be tested on a branch before going to production.
4. **If someone already ran `--force` on the VPS**, revert from the committed files and reinstall pristinely:

   ```bash
   cd /home/oscaradmin/oscar-server
   git checkout package.json package-lock.json
   npm ci        # clean install — exact versions from the lock file
   pm2 restart oscar
   ```
   `npm ci` will recreate `node_modules` matching the lock file exactly; any ad-hoc version bump disappears.

5. **Filtering low-severity noise**, if you want to see only actionable items:

   ```bash
   npm audit --audit-level=high
   ```
   This suppresses `moderate` and lower, which is appropriate once you've confirmed they don't apply to OSCAR.

**Current status (April 2026):** the only outstanding advisory is the uuid v3/v5/v6 buffer-bounds issue (GHSA-w5hq-g745-h8pq). OSCAR is not exposed — all eight call sites use `v4` without a `buf` argument. No action required.

### 9.9 Intermittent "Failed to save data file" on Windows (OneDrive folder)

```
EPERM: operation not permitted, rename '...\data\datafiles\<slug>-datafile.json.tmp.<hex>' -> '...\data\datafiles\<slug>-datafile.json'
```

Seen only when OSCAR runs on Windows from a folder that OneDrive syncs,
which is how the local install in §1 is laid out. OSCAR writes datafiles and
report artifacts atomically. It writes a temp file, then renames it over the
real one. OneDrive, Defender and the search indexer briefly open any file
that was just written. A rename over such a file fails until they let go.
Before v1.11.196 that surfaced as an occasional 500 on **Save & Apply** or on
a datafile upload. It also left a stray `*.tmp.<hex>` file in `data/datafiles/`
or `data/artifacts/`. A measured rate was 14 of 400 back-to-back saves.

**Fix:** upgrade to v1.11.196 or later. The rename is now retried on
`EPERM` / `EBUSY` / `EACCES`: up to 10 attempts over about one second. If it
still fails, the temp file is removed. Stray `*.tmp.<hex>` files left by older
versions are safe to delete while the server is stopped.

If it still happens after upgrading, the lock is lasting longer than a second.
Exclude `data\` from OneDrive, or move the install outside the synced folder.
The Linux VPS deployment is not affected.

### 9.10 *Apply alerting config* answers "Could not write"

```
Could not write /etc/oscar-managed/alertmanager.yml: EACCES: permission denied, open '/etc/oscar-managed/alertmanager.yml'
```

On a Docker host with the monitoring stack, the server writes Alertmanager's
file on the volume the two containers share. The write is refused when the
volume's folder, or the file in it, does not belong to the server's user
(uid 1000). The line at the top of the **Alerting** section of Server Config
says so too, and the server's log holds the same reason at its start.

**Fix:** one step on the machine, then **Apply alerting config** again:
section 14.7.

A reason that ends with `EROFS: read-only file system` is another case: the
server was created without the monitoring stack's compose file, so it has no
such volume. Create it again naming both files (*installation-guide*,
section 3).

---

## 10. Verifying the Full Installation

Run this checklist after initial setup or after moving the server to a new machine:

```powershell
# 1. Check Node.js version (must be 22.5+)
node -v

# 2. Check Bruno CLI is accessible
& "C:\Users\patri\AppData\Roaming\npm\bru.cmd" --version

# 3. Check the collection folder exists
Test-Path "C:\Users\patri\OneDrive\Documents\TrackOnPath\Contract_execution\UIC_New_Revenue_Management project\projets\OSDM\OTST\Bruno_tests\OTST_Bruno_Workspace\OTST_V2.0.1"

# 4. Check .env file exists
Test-Path ".\oscar-server\.env"

# 5. Check dependencies are installed
Test-Path ".\oscar-server\node_modules"

# 6. Start the server and hit the health endpoint
node src/server.js
# In another window:
Invoke-RestMethod http://localhost:3001/health
```

---

## 11. Server Upgrade — GitHub Code Sync

OSCAR consists of two independent Git repositories that must be kept up to date:

| Component | GitHub Repository | Branch | VPS Path |
|---|---|---|---|
| OSCAR Server | https://github.com/TOP-PHE/OSCAR-OSdm-Compliance-Automation-Runner | `main` | `/home/oscaradmin/oscar-server` |
| OTST Bruno Collection | https://github.com/UnionInternationalCheminsdeFer/OSDM-testing | `Bruno-Enhancements` | `/home/oscaradmin/OTST_V2.0.1` |

> **Important:** The Bruno collection lives inside a subdirectory of the `OSDM-testing` repository (`collections-bruno/OTST_V2.0.1`). On the VPS, the folder `/home/oscaradmin/OTST_V2.0.1` is a sparse checkout or copy of that subdirectory. The `git pull` commands below assume the VPS folder is already connected to the correct remote and branch.

---

### 11.1 Upgrading the OSCAR Server (Windows — local)

**Step 1 — Stop the server**

```powershell
# Press Ctrl+C in the server window, or force stop:
Stop-Process -Id (Get-NetTCPConnection -LocalPort 3001 -State Listen).OwningProcess -Force
```

**Step 2 — Pull the latest code from GitHub**

```powershell
cd "C:\Users\patri\OneDrive\Documents\TrackOnPath\Contract_execution\UIC_New_Revenue_Management project\projets\OSDM\OTST\UIC-OSCAR\oscar-server"
git pull origin main
```

**Step 3 — Install or update dependencies**

Run this every time — it is a no-op if nothing changed in `package.json`:

```powershell
npm install
```

**Step 4 — Restart the server**

```powershell
node src/server.js
```

**Step 5 — Verify**

```powershell
Invoke-RestMethod http://localhost:3001/health
```

**Single-command upgrade (stop → pull → install → start):**

```powershell
Stop-Process -Id (Get-NetTCPConnection -LocalPort 3001 -State Listen).OwningProcess -Force; cd "C:\Users\patri\OneDrive\Documents\TrackOnPath\Contract_execution\UIC_New_Revenue_Management project\projets\OSDM\OTST\UIC-OSCAR\oscar-server"; git pull origin main; npm install; node src/server.js
```

---

### 11.2 Upgrading the Bruno OTST Collection (Windows — local)

The OTST Bruno collection is maintained by UIC on the `Bruno-Enhancements` branch. No server restart is needed after updating — the collection path is read at each run execution.

```powershell
cd "C:\Users\patri\OneDrive\Documents\TrackOnPath\Contract_execution\UIC_New_Revenue_Management project\projets\OSDM\OTST\GitHub_OSDM-Testing\OSDM-testing\O\collections-bruno\OTST_V2.0.1"
git pull origin Bruno-Enhancements
```

> **Note:** If the collection has moved to a new folder name (e.g. `OTST_V3.0.0`), update the `COLLECTION_PATH` variable in `.env` accordingly and restart the server.

---

### 11.3 Upgrading Bruno CLI

> **Docker deployments (v1.11.222+):** the image carries the Bruno CLI at the
> version fixed in `Oscar_Server/bruno-cli/package-lock.json`. Do not update it
> inside the container; a new version arrives with a new image (§15.24). On a
> machine without Docker, install the same version:
> `npm install -g @usebruno/cli@<version in Oscar_Server/bruno-cli/package.json>`.

To update the Bruno CLI to the latest version (non-Docker installations only):

```powershell
npm update -g @usebruno/cli
```

Verify the new version:

```powershell
bru --version
```

No server restart is needed — the CLI is invoked as an external process for each run.

---

### 11.4 Upgrading on VPS (Production)

> **The host itself** (SSH by key only, no root login, firewall, fail2ban,
> security updates, the deploy key's installed script) is set and checked as
> [`OSCAR - Server Hardening.md`](OSCAR%20-%20Server%20Hardening.md) says. Its
> section 2 is a checklist worth running after any change to the server.

#### OSCAR Server

If Git authentication fails because the token is invalid, follow this token sync procedure first.

**Step 1 — Generate a new token (if the old one expired)**

1. Go to https://github.com/settings/tokens.
2. Click **Generate new token (classic)**.
3. Set:
  - **Note:** OSCAR VPS deploy
  - **Expiration:** pick what suits you
  - **Scope:** check `repo`
4. Copy the `ghp_...` token (it is shown only once).

**Step 2 — Pull again, using the token as password**

When prompted by Git during pull, use your GitHub username and paste the token as the password.

```bash
cd /home/oscaradmin/oscar-server
git pull origin main
```

After this first authenticated pull, use your GitHub account password for subsequent pulls.

```bash
# SSH into the VPS
ssh oscaradmin@YOUR_VPS_IP

# If Git authentication fails because the token is invalid,
# recreate the GitHub token and use it for the first pull,
# then use your GitHub account password for subsequent pulls.

# Discard local package-lock changes before pulling,
# then pull latest code, install dependencies, restart
cd /home/oscaradmin/oscar-server
git checkout -- package-lock.json
git pull origin main
npm install
pm2 restart oscar

# Verify
curl http://localhost:3001/health
```

**Single-command version:**

```bash
cd /home/oscaradmin/oscar-server && git checkout -- package-lock.json && git pull origin main && npm install && pm2 restart oscar
```

> **If `npm install` prints an `npm audit` advisory:** do not run `npm audit fix --force` as a reflex — see [Section 9.8](#98-npm-audit-warnings-after-install) for how to evaluate advisories and revert if someone already forced a major-version bump.

#### Bruno OTST Collection

```bash
cd /home/oscaradmin/OSDM-testing
git stash
git pull origin Bruno-Enhancements
```

No server restart is needed.

#### Bruno CLI

```bash
sudo npm update -g @usebruno/cli
bru --version
```

---

### 11.5 Upgrade Checklist

| Step | Windows (local) | VPS (production) |
|---|---|---|
| Stop server | `Ctrl+C` or force stop | `pm2 stop oscar` |
| Pull OSCAR code | `git pull origin main` (in `oscar-server`) | `cd /home/oscaradmin/oscar-server && git pull origin main` |
| Install dependencies | `npm install` | `npm install` |
| Start server | `node src/server.js` | `pm2 restart oscar` |
| Pull Bruno collection | `git pull origin Bruno-Enhancements` (in OTST folder) | `cd /home/oscaradmin/OTST_V2.0.1 && git pull origin Bruno-Enhancements` |
| Update Bruno CLI | `npm update -g @usebruno/cli` | `sudo npm update -g @usebruno/cli` |
| Verify health | `Invoke-RestMethod http://localhost:3001/health` | `curl http://localhost:3001/health` |

---

## 12. Quick Reference Card

| Action | Command |
|---|---|
| Start server | `node src/server.js` |
| Start (dev, auto-reload) | `node --watch src/server.js` |
| Stop cleanly | `Ctrl + C` in server window |
| Force stop (port in use) | `Stop-Process -Id (Get-NetTCPConnection -LocalPort 3001 -State Listen).OwningProcess -Force` |
| Force stop (all Node) | `Stop-Process -Name node -Force` |
| Check if running | `Get-NetTCPConnection -LocalPort 3001 -State Listen` |
| Health check | `Invoke-RestMethod http://localhost:3001/health` |
| Backup database | `Copy-Item data\oscar.db data\oscar.db.backup` |
| Fix stuck runs | See Section 9.3 |
| Generate new encryption key | `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` |

---

## 13. Admin Web Tools (v1.6+)

Once you log in as **administrator**, the top navigation exposes a set of admin-only screens. None of them require SSH access — everything below is doable from a browser.

### 13.1 Manage Users / Companies

`/admin.html?tab=users` and `?tab=companies`. Create, rename, reassign, soft-delete users and companies. Notable details:

- **Reset password** for any user: *Send reset e-mail* sends the account's owner a link, and the owner chooses the password. An administrator sets no password and changes no e-mail, for any account (1.11.592, #1460; a company account's since 1.11.466). *Reset Link*, for a certifier's or an administrator's account, hands the link to you instead, but only on a server with no mail server configured (the first days of an installation, issue #15): where OSCAR sends e-mail it is refused. A company account is not made a certifier or an administrator: invite the person as one. The owner of a platform account is told by e-mail when its role changes.
- **What is another's to do** (server 1.11.633):
  - **Your own role and your own second factor**: another administrator changes the one and resets the other (*Reset 2FA* on your own line is refused; for the last administrator, the command of 13.5).
  - **A certifier or an administrator belongs to the UIC**: no company is chosen for it, and the page offers none.
  - **A company's only Test Manager keeps the role**: they name another Test Manager first, from their own *Manage Users*. Where the person has left, delete the account, then name one of the company's users Test Manager: the company's accounts, and the address deleted, are told by e-mail what you did, and the company is told who was named.
  - **A provider** is its distributor's Test Managers' (their *Providers* page): the company list does not show it, and renaming or deleting it from here is refused.
  - The audit log names the account and both roles for a change of role, and the role an account had when it is deleted.
- **Who is told by e-mail of what you change** (server 1.11.640, completed in 1.11.641), besides the audit log:
  - **The other administrators**, when you invite an administrator or a certifier, make one the other, or delete one (1.11.641): every other administrator receives an e-mail naming you and the account. The account itself has its own e-mail (its invitation, the notice of its new role, or the notice that it was deleted).
  - **You, at your own address** (1.11.641), when you invite, delete or change the role of an administrator or a certifier, or reset the second factor of one: the e-mail says what was done from your account. If it was not you, reset your password, which ends every session of your account, and tell the other administrators.
  - **No deletion goes untold** (1.11.641): where the company has nobody to tell (the account was its only one, or it has no Test Manager who has chosen a password), the address deleted and the other administrators receive the e-mail instead.
  - **An account counts once its owner has chosen a password** (1.11.641): an invitation not taken up yet is not written to, and is not one of the company's Test Managers. So a company's only Test Manager keeps the role while a second one is only invited; and where a company's only Test Manager is invited and has not come yet, nobody can confirm who joins: inviting someone else into it, or placing a request there, is refused with that reason. Send the invitation again, or delete that account and invite someone else.
  - **A company's Test Managers**, when you change the role of an account of their company (one of several Test Managers made a tester) or delete one of its accounts: each active Test Manager of the company receives an e-mail naming the account and what changed; it says that an administrator did it, not which one. Where the whole company is told (its only Test Manager deleted, a Test Manager named: above), that e-mail stands.
  - The e-mails leave after the change and are not waited for: a mail server that does not answer undoes nothing, and the audit log is the record.
- **A first Test Manager, into a new company only** (server 1.11.636): a company is new while it holds nothing, which now also means no OSDM endpoint, no dedicated header and no stored credential of its own, beside no user, no test data and no provider; and, since 1.11.641, no link with another company (it operates no provider of another company, and has no link code). For any other company without a Test Manager, name one of its users Test Manager.
- **An invitation never taken up lapses** (server 1.11.636): an invited person has 72 hours to choose a password. After that the account, which nobody ever signed in to, no longer holds its address: it goes when the address is invited again (by you or by any company's Test Manager), when an access request for it is placed or confirmed, or when its owner confirms a request for access. *Send reset e-mail* keeps the invitation going until the new link runs out (24 hours). The audit log keeps `invitation_lapsed:<address>` for the company that had invited, and `company_user_invite_refused:<address>` when a Test Manager invites an address that already has an account.
- **Privacy toggle** on each company (`share_reports_with_certifier`) controls whether `certification_user` accounts can see that company's runs. Default = on, matching legacy behaviour.
- **2FA badge and Reset 2FA** (server 1.11.578): a badge marks the accounts whose two-factor authentication is on; *Reset 2FA* removes it (a lost phone), see 13.5. Not your own: another administrator resets it (server 1.11.633).
- **The two public forms** (server 1.11.604, #1497; maintainer's decision of 2026-11-30):
  - **E-mails per address.** *Forgot password?* sends one address three e-mails an hour at most, whatever IP addresses ask (the form's own limit is five requests an hour per IP address); past that nothing is sent and the last link sent stays valid. A request for access sends one address three confirmation e-mails a day at most.
  - **An invitation is not undone by the form**: the link of the invitation stays valid next to a reset link, until a password is chosen with either. *Send reset e-mail*, here or on a company's *Manage Users*, still replaces every link of the account.
  - **A new address is written in plain characters (ASCII)**: no accent, no letter of another alphabet, in a request for access, an invitation, and an address you change. An address made of letters that only look like another's is refused, so the address you read in a request is the one written. An account made before keeps signing in and resetting its password.
  - **A request for access that is not confirmed gives way to a new one for the same address**: what was typed last stands, and the page of the link shows the name, the address and the company being confirmed. A confirmed request is never replaced by the form. Before 1.11.604 a first request, typed by anyone, held the address for a day.

### 13.2 Server Activity

`/admin.html?tab=activity`. Live counters: total runs / users / companies, runs in last 24 h, login successes vs. failures, top submitters, latest 50 auth events (the audit log: sign-ins and the actions of administrators and Test Managers alike, each with its address and browser, section 13.10). Refreshes on tab-switch.

### 13.3 Server Config (v1.7)

`/admin.html?tab=config`. Two cards:

- **Runtime Config** — change `MAX_CONCURRENT_RUNS`, `PARALLEL_STAGGER_MS`, `RUN_TIMEOUT_MS`, `LOG_LEVEL` and the alerting settings. Save applies immediately — the worker queue re-reads on every drain, the runner re-reads per run, and `LOG_LEVEL` swaps the active pino sink. **No restart needed.** Audit-logged.
  - **The mail server's settings are shown, not changed** (server 1.11.565, #1363): they are the server's environment's (section 7, "SMTP"). The page says where the ones in use come from. A save that asks for another value is refused, named in the answer and written to the audit log (`config_mail_change_refused`).
  - **A sender that stops every e-mail is said above the mail settings** (server 1.11.690): when the mail library does not read `SMTP_FROM` as a sender address, the page says that no e-mail is sent until it is corrected, how to write it, and what the library refuses (section 7, "SMTP"). The other hints on the sender (a relay's internal identity, the login used as sender) are advice and stop nothing.
  - **Max Waiting Runs per Account** (`MAX_WAITING_RUNS_PER_ACCOUNT`, server 1.11.568, #1369): the runs one person or one Company API account may have queued or running at once, all companies and providers together; 5,000 by default, 100 to 100,000. A launch that would go over is refused (`429`) and queues nothing. A campaign is a few hundred scenarios on each of a few providers: the default is there for a pipeline that asks in a loop, whose runs would otherwise fill the queue and the disk shared by every company.
  - **Max Waiting Runs per Company** (`MAX_WAITING_RUNS_PER_COMPANY`, server 1.11.601, #1489): the runs a company and its providers may have queued or running at once, whoever launched them; 10,000 by default, 100 to 1,000,000. A launch that would go over is refused the same way (`429`, nothing queued; the answer's `of` says `account` or `company`). The limit per account does not bound a company, which may have many people and several API accounts.
  - **Run Detail Kept (days)** (`RUN_DETAIL_RETENTION_DAYS`, server 1.11.684, #1243): how long a finished run keeps its detail; 90 by default, 30 to 3,650, and `0` keeps everything. The page says under the field how many finished runs have their detail today, how many wait for the next pass and what the last pass did. Section 13.21 says what the detail is, what stays, and what a first pass does.
  - **An empty number field means the default** (#1338). Saving it empty removes the stored value, and the setting reads its `.env` value, else its default, again; the empty field shows that default (*Empty = default (…)*). Type `0` to turn a limit off. Before 1.11.555 an empty field was stored as `0`. A save of the page turned the *Silent Run Limit* and the *Run Pod First Line Limit* off wherever they had never been set: check both after an upgrade.
- **Server Information** — read-only: what answers the page. Since server 1.11.687 (#1757) it shows the server's own version, its release and its collection, Node.js, the Bruno CLI that runs the tests, SQLite and the uptime; then the system the server runs on, where it is deployed, the database's migration and size, OpenSSL, the image the deployment names, and the two paths. A button opens the list of the open-source components the server carries. Section 13.24 says what each is. Useful when filing a bug or talking to support.

There is also a **Send test email** button — exercises the current SMTP config end-to-end and shows the verbatim SMTP error if delivery fails. Closes the diagnostic gap that issue #14 surfaced.

A **Rotate JWT Secret** button is available too — generates a fresh secret, invalidates every active session immediately. Use after a suspected token leak.

A change made here is sent by e-mail to the administrators, by the names of the settings and never their values (section 13.11).

### 13.4 Admin Dashboard (Grafana / Prometheus / Logs)

`/admin-dashboard.html`. Three tiles:

| Tile | Backed by | What it shows |
|---|---|---|
| **Grafana** | grafana/grafana | Live operational dashboards — HTTP latency, run throughput, queue depth, process resources. Pre-provisioned **OSCAR · Overview** dashboard. |
| **Prometheus** | prom/prometheus | Raw metrics database. Useful for ad-hoc PromQL, scrape-target health (`/prometheus/targets`), confirming alert state under `/prometheus/alerts`. On Kubernetes Prometheus's own page is not published: the tile reads *Prometheus, in Grafana* and opens Grafana → Explore, where the same queries run (#1187). |
| **Logs (Loki)** | grafana/loki + grafana/alloy | Centralised log aggregation across OSCAR + Bruno workers. Pre-provisioned **OSCAR · Logs** dashboard with errors-only view, full live tail, per-container filter. *Errors* are OSCAR's lines at level error or fatal, and other lines holding error, fatal or panic as a word of their own (#1187). |

All three are gated by **OSCAR SSO** — your OSCAR admin login auto-signs you in. No separate Grafana/Prometheus passwords. Non-admin accounts see a 401 if they try to navigate there.

In Grafana, every OSCAR administrator is an **Editor** (from server 1.11.498, #1193): dashboards and **Explore** (left menu), where PromQL and LogQL queries run, but not Grafana's own administration. The role comes from OSCAR at each sign-in, so a role set by hand in Grafana is replaced at the next one. Before 1.11.498 everyone was a Viewer, without Explore.

These tiles are **opt-in**. They light up only if the operator brought the metrics overlay up:

```bash
cd /opt/OSCAR/OSCAR_Deploy
sudo docker compose -f docker-compose.yml -f docker-compose.metrics.yml up -d
```

Full setup notes: [`metrics-and-monitoring.md`](metrics-and-monitoring.md).

---

### 13.5 Two-factor authentication (server 1.11.578, #1414)

**Every administrator and, since server 1.11.633, every certifier signs in with a second factor**: the password, then the six-digit code of an authenticator app (Google or Microsoft Authenticator, 1Password and the like, TOTP as RFC 6238 defines it). Every other account may turn it on from *My account* (the e-mail at the right of the menu bar).

- **The first sign-in after the update** (and the first sign-in of a new administrator) asks to set it up: scan the QR code with the app, or type the key shown under it, then type the first code. Have the phone at hand. The update ends the administrators' sessions open before it, so each administrator meets this page at the next sign-in. **Certifiers meet it after the update to 1.11.633** (maintainer's decision of 2026-12-10): it ends the sessions of the certifiers who have no second factor yet, and a certifier invited later sets it up at the first sign-in. Tell your certifiers before the update, so that they have a phone at hand.
- **The app's entry names the server** (server 1.11.580, #1418): `OSCAR (oscar.uic.org)`, the host of `APP_URL`, so that the entries of a production server and of a test server are told apart. A server without `APP_URL` names it `OSCAR`. An entry added before 1.11.580 keeps the name `OSCAR`: rename it in the app (its codes do not change), or turn the factor off and on again to get the new name.
- **A sensitive action asks for the code again** (server 1.11.671, #1695). An administrator's session lasts eight hours. An action that gives access, takes a protection away, deletes data or changes where OSCAR sends something needs a code given **in the last ten minutes, in that session**. The code of the sign-in counts, so nothing is asked right after signing in. Later the page opens a small window, *A code is asked for this action*: type the code your app shows, and the action is done. The actions of the next ten minutes ask nothing. Closing the window without a code leaves the action undone.
  - **Asked for:** inviting a user; changing a user's role, company or e-mail; approving a waiting user; *Reset 2FA*; making a reset link; deleting a user; placing an access request in a company; deleting a company; approving an AI analysis access; saving *Server Config*; applying the alerting configuration; renewing the session secret; every change on the *OSDM Simulator* page (connection, accounts, secrets, subscription keys).
  - **Not asked for:** reading any page; refusing an access request; refusing or withdrawing an AI access; creating or renaming a company; the reset e-mail sent to an account's owner; the test e-mail; the audit trail's check.
  - **A wrong code** is said in the window and counts for the pause of the codes, as at the sign-in (ten wrong codes in 15 minutes pause them). A code is taken once: one already used is refused, wait for the app's next one.
  - **After a restart of the server** (an update) the next sensitive action asks for a code: what was given is kept in memory only.
  - **A script that signs in as an administrator** acts for ten minutes after its sign-in. After that a sensitive action answers `403` with `"code": "mfa_code_needed"` and changes nothing; `POST /v1/me/mfa/code` with `{ "code": "123456" }` gives a code for ten more minutes.
  - **Each code given in the window is a line of the audit trail** (`mfa_code_given`): the account, the time and the address.
  - **The other roles** are asked nothing more: a Test Manager, a tester or a certifier works as before.
- **A lost phone:** another administrator opens *Manage Users* and clicks *Reset 2FA* on the account. The account is signed out everywhere and its owner receives an e-mail; at the next sign-in an administrator or a certifier sets up a new factor. There are no recovery codes, by decision. An administrator does not reset their own factor (server 1.11.633): another administrator does, as for a lost phone.
- **No other administrator can do it** (the last one lost their phone): from a shell on the server, with the account's e-mail.

  VPS (Docker):

  ```bash
  cd /opt/OSCAR/OSCAR_Deploy && docker compose exec oscar node src/cli/reset-mfa.js admin@example.org
  ```

  Kubernetes (k3s):

  ```bash
  kubectl -n oscar exec deploy/oscar -c oscar -- node src/cli/reset-mfa.js admin@example.org
  ```

  The command opens the database by itself, while the server runs; it says what it did, and the authentication log keeps a line `mfa_reset_by_command`.
- **The server's clock must be right.** A code is accepted one 30-second step either side of the server's time; a clock several minutes off refuses every code. The VPS and k3s machines keep their time with the system's NTP client (`timedatectl` shows *System clock synchronized: yes*).
- **Limits:** a code is never accepted twice; the steps of the sign-in share the sign-in's limit per address (`AUTH_RATE_LIMIT_MAX`).
- **Wrong codes are paused under the rules of the sign-in's pause** (13.6; server 1.11.603, #1493, maintainer's decision of 2026-11-30):
  - **Ten wrong codes within 15 minutes pause the account's codes** for 15 minutes; a pause that comes within 24 hours of the end of the last one lasts twice as long, up to 24 hours. While it lasts the right code is refused too (429 with `Retry-After`). A text that is not six digits is not counted.
  - **Wrong codes typed a few at a time are counted too** (server 1.11.634; maintainer's decision of 2026-12-10), under the rule of 13.6 for passwords: the 20th wrong code of a series tells the owner by e-mail, a wrong code 3 hours after that e-mail, or later, pauses the codes, and from then on each wrong code that follows a pause starts the next one. A right code ends the series; 30 days without a wrong one end it too while its owner was not told, and time alone does not once they were (server 1.11.641). A password reset does not end it; a reset of the factor does.
  - **A browser that has signed in to the account with a code keeps a count of its own.** Wrong codes typed elsewhere do not keep the owner out of it, and ten wrong codes in it pause that browser only. A browser known by a password alone, or by a password reset, goes on the account's count.
  - **The owner is told by e-mail**, once per pause. Wrong codes come after a right password: the e-mail says to reset the password if the codes were not theirs.
  - **A password reset does not lift it**: only its end does, or a reset of the factor (above), which lifts every pause of the account's codes. Until 1.11.603 the codes stopped only until the end of the 15 minutes, with no e-mail.
  - **Where to see it:** the authentication log keeps `mfa_locked:<seconds>s` when a pause starts, `mfa_wrong_series` when the owner is told of a series typed a few at a time, and `login_failed_mfa` for each code refused; the metric `oscar_login_attempts_total` counts the codes refused during a pause as `result="locked"`.
- **Scripts that sign in as an administrator** must send the code: `OSCAR_Deploy/scripts/oscar-user-management.ps1` asks for it; an administrator without a factor yet must first sign in once on the page.

### 13.6 Sign-in lock per address (server 1.11.581, #1421)

Besides the limit per IP address (`AUTH_RATE_LIMIT_MAX`, 50 attempts in 15 minutes), the sign-in counts wrong passwords **per e-mail address**:

- **Ten wrong passwords within 15 minutes lock the address** for 15 minutes. A lock that comes within 24 hours of the end of the last one lasts twice as long: 15, 30, 60 minutes… up to 24 hours.
- **Wrong passwords typed a few at a time are counted too** (server 1.11.634; maintainer's decision of 2026-12-10: an e-mail to the owner first, then a lock if it goes on). Beside its 15 minutes, each count keeps a series:
  - **A series** is the wrong passwords typed since the last right one, however far apart. A right password ends it, and so does a password reset carried through. **Time alone ends only a series its owner was not told of** (server 1.11.641; 24 hours for every series before): 30 days without a wrong password, counted from the end of the series' last lock. Once the owner has been told, the series goes on until a right password or a reset, and its row of `login_lock` is kept until then.
  - **The 20th wrong password of a series tells the owner by e-mail**, once a series. Nothing is locked, and the answer is that of any wrong password (401).
  - **A wrong password typed 3 hours after that e-mail, or later, locks the count**, under the rules above: 15 minutes, doubled up to 24 hours. From then on each wrong password that follows a lock starts the next one: one wrong password a lock, until the series ends.
  - An address without an account is counted and locked the same way, and nobody is written to; a Company API account too. A browser known for the account (below) keeps a series of its own, as it keeps its count.
  - The three numbers (20 wrong passwords, 3 hours, 30 days) are constants of `src/utils/loginLock.js`; there is no setting.
- **While it lasts, every password is refused**, the right one too (429 with `Retry-After`; the page says how long), from every browser that is not known for the account (next point). An address without an account is counted and answered the same way, so the answers never tell which addresses have one.
- **A browser that has signed in to the account keeps a count of its own** (server 1.11.600, #1487; maintainer's decision of 2026-11-30):
  - A completed sign-in (the password, and the code when two-factor authentication is on) leaves the browser a cookie, `__Host-oscar_browser` (httpOnly, `SameSite=Strict`, kept 90 days from the browser's last sign-in). The cookie gives no access: the password and the code are asked as before.
  - Wrong passwords typed in that browser go on its own count, under the same rules: ten in 15 minutes, 15 minutes doubled up to 24 hours. The pause of one count pauses no other. Wrong passwords typed elsewhere do not keep the owner out of a browser they have used, and ten wrong passwords in a known browser pause that browser only.
  - A new computer, a private window or erased cookies make a browser that is not known: it goes on the address's count, as before.
  - One browser is known for five accounts at most, and an account keeps twenty browsers; a browser that never came back with its cookie (a script that signs in) goes first.
- **A password reset carried through lifts it at once**: *Forgot password* on the sign-in page, or *Send reset e-mail* on *Manage Users*. There is no other way, by decision. A reset lifts every count of the account, forgets its known browsers, and makes the browser that carried it through a known one (server 1.11.600): its owner signs in from it at once, whatever is typed elsewhere meanwhile.
- **The settings that ask for the password count too** (server 1.11.599): turning two-factor authentication on or off asks the account's password, and a wrong one there counts as a wrong one at the sign-in. Ten in 15 minutes, wherever they were typed, pause the address.
- **The owner is told by e-mail**, once per lock, with the wait and the way to reset. The e-mail says what is paused: every browser but those known for the account, or one known browser. The e-mail of a series typed a few at a time (above) says that nothing is paused yet, and what a wrong password 3 hours later does. A Company API account (signed assertions) gets no such e-mail.
- **Where to see it:** the authentication log keeps `login_locked:<seconds>s` when an address is locked, `login_wrong_series` when the 20th wrong password of a series is typed (for an address without an account too), and `login_refused_locked` for each attempt refused meanwhile; the metric `oscar_login_attempts_total` counts the refusals as `result="locked"` (Grafana → *OSCAR · Overview*, the login panel).
- The table `login_lock` holds the SHA-256 of each address, never the address, and loses a row once it no longer matters: 24 hours after its last wrong password or the end of its last lock (15 minutes, for a row without a lock, until server 1.11.634). Migration 71 adds the series' three numbers to every count: the address's, a known browser's two, and the account's count of codes. The table `known_browser` (migration 65) holds the SHA-256 of each cookie's token and of the account's address, never either of them; a row goes 90 days after the browser's last sign-in, at a password reset, or with the account.

### 13.7 Secrets as files (server 1.11.584, #1430)

Every secret of the `.env` (`ENCRYPTION_KEY`, `SMTP_PASS`, `PLATFORM_BOOTSTRAP_TOKEN`, `METRICS_TOKEN`, `RUN_AGENT_TOKEN`) may be given as a file instead: `NAME_FILE` names a file holding the value, read once when the server starts. The value is then not in the container's configuration, where `docker inspect` shows every environment variable. `NAME` keeps working, and setting both stops the start with a clear message. A file that others than its owner can read is reported in the log.

**Switching a Docker installation** (the VPS), once its release is 1.11.584 or later, with no run going: the last step creates the server again. The values move from `.env` into files as they are, never new ones. Run the blocks one by one as root (`sudo -i`); each says what it should print, and nothing changes before step 5.

1. **Read the installation** (nothing changes, no value printed):

   ```bash
   cd /opt/OSCAR/OSCAR_Deploy
   for NAME in ENCRYPTION_KEY SMTP_PASS; do echo "$NAME set: $(grep -c "^$NAME=..*" .env)"; done
   grep '^COMPOSE_FILE=' .env || echo "COMPOSE_FILE: none"
   docker inspect oscar --format 'running from: {{ index .Config.Labels "com.docker.compose.project.config_files" }}'
   ```

   - Both secrets must print `set: 1`: `docker-compose.secrets.yml` reads both files, and the server refuses to start on an empty one. Without a mail password, move the key alone: put the override below in a file of your own beside the others (an untracked file does not stop the release refresh), name it instead of `docker-compose.secrets.yml` in steps 4 and 5, and leave `SMTP_PASS` out of the loops.

     ```yaml
     services:
       oscar:
         environment:
           ENCRYPTION_KEY_FILE: /run/secrets/encryption_key
         secrets: [encryption_key]
     secrets:
       encryption_key:
         file: ./secrets/encryption_key
     ```

   - `running from` names the compose files the server was made from: with the monitoring stack, `docker-compose.yml` and `docker-compose.metrics.yml`. Step 5 keeps them all. A server created again from fewer files loses what the others add (the monitoring stack's volume shared with Alertmanager, for one).

2. **A copy of `.env` to go back to** (it holds the key; removed in step 7):

   ```bash
   cd /opt/OSCAR/OSCAR_Deploy
   install -m 600 .env /root/env.before-secrets && echo "copy OK"
   ```

3. **The files**, for the container's user (uid 1000) alone:

   ```bash
   cd /opt/OSCAR/OSCAR_Deploy
   install -d -m 700 -o 1000 -g 1000 secrets
   for NAME in ENCRYPTION_KEY SMTP_PASS; do
     FILE="secrets/$(echo "$NAME" | tr 'A-Z' 'a-z')"
     install -m 400 -o 1000 -g 1000 /dev/null "$FILE"
     # The value as dotenv reads it: one pair of surrounding quotes is not part of it.
     grep -E "^$NAME=" .env | head -1 | cut -d= -f2- | sed -E "s/^([\"'])(.*)\1\$/\2/" | tr -d '\n' > "$FILE"
   done
   ls -l secrets
   ```

4. **Check before changing anything:**

   ```bash
   cd /opt/OSCAR/OSCAR_Deploy
   for NAME in ENCRYPTION_KEY SMTP_PASS; do
     FILE="secrets/$(echo "$NAME" | tr 'A-Z' 'a-z')"
     V=$(grep -E "^$NAME=" .env | head -1 | cut -d= -f2- | sed -E "s/^([\"'])(.*)\1\$/\2/")
     if [ -s "$FILE" ] && [ "$(cat "$FILE")" = "$V" ]; then echo "$NAME: OK ($(stat -c '%a %u' "$FILE"), $(wc -c < "$FILE") bytes)"; else echo "$NAME: DIFFERENT, stop here"; fi
   done
   FILES=$(docker inspect oscar --format '{{ index .Config.Labels "com.docker.compose.project.config_files" }}')
   docker compose $(printf -- '-f %s ' ${FILES//,/ }) -f docker-compose.secrets.yml config --quiet && echo "compose OK"
   ```

   Expected: each secret `OK (400 1000, …)`, the key 64 bytes, then `compose OK`. Anything else: stop, nothing has changed yet.

5. **Switch `.env`**: the two lines emptied, every compose file named in `COMPOSE_FILE` (the running ones, then the secrets), the file readable by its owner only:

   ```bash
   cd /opt/OSCAR/OSCAR_Deploy
   FILES=$(docker inspect oscar --format '{{ index .Config.Labels "com.docker.compose.project.config_files" }}')
   sed -i -E "s/^ENCRYPTION_KEY=.*/ENCRYPTION_KEY=/; s/^SMTP_PASS=.*/SMTP_PASS=/; /^COMPOSE_FILE=/d" .env
   [ -n "$(tail -c 1 .env)" ] && echo >> .env
   echo "COMPOSE_FILE=$(printf '%s' "$FILES" | tr ',' ':'):$PWD/docker-compose.secrets.yml" >> .env
   chmod 600 .env
   grep -E '^(ENCRYPTION_KEY|SMTP_PASS|COMPOSE_FILE)=' .env
   ```

6. **Create the server again, and check:**

   ```bash
   cd /opt/OSCAR/OSCAR_Deploy
   docker compose up -d oscar
   sleep 40
   docker compose logs --tail 40 oscar | grep -E 'read from files|FATAL'
   docker inspect oscar --format '{{range .Config.Env}}{{println .}}{{end}}' | grep -E '^(ENCRYPTION_KEY|SMTP_PASS)(_FILE)?='
   docker inspect oscar --format 'running from: {{ index .Config.Labels "com.docker.compose.project.config_files" }}'
   docker ps --filter name=^oscar$ --format '{{.Status}}'
   ```

   Expected: `[server] read from files: ENCRYPTION_KEY, SMTP_PASS`; `ENCRYPTION_KEY=` and `SMTP_PASS=` empty beside their `…_FILE=/run/secrets/…`; the files of step 1 plus `docker-compose.secrets.yml`; `(healthy)`. If the server does not start, go back with the copy and the files step 1 printed (here with the monitoring stack):

   ```bash
   cd /opt/OSCAR/OSCAR_Deploy
   cp /root/env.before-secrets .env
   docker compose -f docker-compose.yml -f docker-compose.metrics.yml up -d oscar
   ```

7. **Then:** open a run's report and the Test Config page in OSCAR (both are encrypted with the key), click *Send test email* on *Server Config*, and remove the copy with `shred -u /root/env.before-secrets`. Keep the vault copy of the key (*Security Operations Policy*, 3.2). The backup carries `secrets/` with `.env`, and the restore puts it back (`oscar-restore.sh`). A promotion keeps the switch: it creates the server again from the compose files the running one was made from (*auto-deploy-setup.md*, step 4).

**On Kubernetes** the Secret `oscar-secrets` stays as it is (`envFrom`). A cluster that wants files mounts that Secret as a volume and sets `ENCRYPTION_KEY_FILE` and the others to its paths.

### 13.8 Restarts and logs without the Docker socket (#1434)

No container mounts the Docker socket: whoever reaches it is root on the host.

- **Restarts.** A systemd timer of the host runs `oscar-autoheal` every 30 s. It restarts each container labelled `autoheal=true` (`oscar`, `oscar-runner`) that Docker reports `unhealthy`, as the `autoheal` container of earlier versions did. Its lines: `journalctl -t oscar-autoheal`. `scripts/oscar-autoheal-schedule.sh install` copies the script to `/usr/local/sbin/oscar-autoheal` (owned by root, outside the checkout) and starts the timer; `status` shows it, `remove` takes it away. Run `install` again after a release that changes `scripts/oscar-autoheal.sh`.
- **Logs.** Alloy reads the log files Docker writes for each container (`/var/lib/docker/containers`, read-only). Each line names its container and compose service, because every service of the compose files has the same `logging` block (`x-logging`: Docker's json-file driver, `tag` and `labels`). That block also caps each container's log at five files of 50 MB: Docker sets no cap by default. Promtail read these files until #1698 (13.20).

**Moving an installed server** (the VPS), once its checkout holds the release that brings this. As the deploy user.

The move makes again every container whose definition changed, **and with it brings the monitoring images to the versions the compose files pin**: on a server whose monitoring was started long ago, that is an upgrade too (on the production VPS, 2026-11-30: Grafana 11.4.0 to 13.3.1, two major versions). `oscar` and `oscar-runner` are made again only when no promotion has done it since the release that brought this.

**Look first** (nothing changes): the versions in service, and what would be made again.

```bash
cd /opt/OSCAR/OSCAR_Deploy
sudo docker ps --format '{{.Names}}  {{.Image}}  ({{.Status}})' | sed 's/@sha256:[0-9a-f]*//' | sort
FILES=$(sudo docker inspect oscar --format '{{index .Config.Labels "com.docker.compose.project.config_files"}}')
C="docker compose $(printf -- '-f %s ' ${FILES//,/ })"
sudo $C up -d --remove-orphans --dry-run 2>&1 | tail -30
```

- `Container oscar Running` and `Container oscar-runner Running`: they are not touched, and no run is interrupted. `Recreate` for either: choose a moment without a run.
- The simulation pulls nothing, so it ends with `No such image` for the first new image: that is not an error of the real command.
- `oscar-runner` must be among the services (`COMPOSE_PROFILES=isolated` in `.env` when the isolated profile runs): `sudo $C config --services` lists it.

**Back up Grafana's volume when its version changes**, with Grafana stopped. Grafana converts its database at the first start of a new version, and the only way back is this copy. Its dashboards and data sources come from the checkout's files, not from the database, which holds the users and their preferences.

```bash
cd /opt/OSCAR/OSCAR_Deploy
FILES=$(sudo docker inspect oscar --format '{{index .Config.Labels "com.docker.compose.project.config_files"}}')
C="docker compose $(printf -- '-f %s ' ${FILES//,/ })"
sudo $C stop grafana
sudo tar czf /root/grafana-data-$(date +%F).tgz -C /var/lib/docker/volumes/oscar_deploy_grafana-data/_data .
sudo tar tzf /root/grafana-data-$(date +%F).tgz | grep grafana.db
```

**The move** (the monitoring is away for about two minutes; the alerts by e-mail come back with it):

```bash
cd /opt/OSCAR/OSCAR_Deploy
# 1. The restarts from the host, before the container that did them goes.
sudo bash scripts/oscar-autoheal-schedule.sh install
# 2. The compose files the running server was made from.
FILES=$(docker inspect oscar --format '{{index .Config.Labels "com.docker.compose.project.config_files"}}')
echo "$FILES"
C="docker compose $(printf -- '-f %s ' ${FILES//,/ })"
# 3. The log reader of before stopped first (Promtail, which the compose
#    files no longer name), everything else made again with the logging
#    block (the old oscar-autoheal and oscar-promtail containers are
#    removed), then Alloy: it reads the new log files from their first
#    line, so nothing is sent twice.
sudo docker stop oscar-promtail
sudo $C up -d --remove-orphans $(sudo $C config --services | grep -vx alloy)
sudo $C up -d alloy
```

Without the monitoring stack (no `docker-compose.metrics.yml` in `$FILES`), step 3 is `sudo $C up -d --remove-orphans`.

**Then check:**

```bash
cd /opt/OSCAR/OSCAR_Deploy
docker ps --no-trunc --format '{{.Names}}  {{.Mounts}}' | grep docker.sock     # nothing
systemctl list-timers oscar-autoheal.timer --no-pager                # its next run
docker inspect oscar --format '{{.HostConfig.LogConfig.Type}} {{.HostConfig.LogConfig.Config}}'
#   json-file map[labels:com.docker.compose.service,com.docker.compose.project max-file:5 max-size:50m tag:{{.Name}}]
```

In Grafana, *OSCAR · Overview* shows its figures up to now, and *OSCAR · Logs* the containers' new lines. A promotion keeps all of it: it makes the server again from the same compose files (*auto-deploy-setup.md*, step 4).

What the first minutes can show, and that is not a fault:

- Loki answers `503` at `http://127.0.0.1:3100/ready` for its first minutes, then `ready`.
- *OSCAR · Logs* reads *No data* for `oscar` over the last hour when OSCAR wrote nothing in that hour: it keeps no access log, and an idle server is silent. Choose `oscar-grafana`, or a longer period.
- Alloy's log can have error lines about a timestamp that is too old at its start, when an old stopped container is still on the host: Loki refuses lines older than seven days. `docker ps -a` shows such a container.
- Grafana's log has `Database locked, sleeping then retrying` once at its first start (it goes on), and two `level=error` lines about `provisioning/plugins` and `provisioning/alerting`: folders the checkout does not have, since it provisions data sources and dashboards only.

### 13.9 Read-only containers (#1446)

The `oscar` and `oscar-runner` containers run with a read-only root file system (`read_only: true` in `docker-compose.yml`). What they write is on `./data` (database, data files, reports), the `run-workspaces` volume (the runs' folders), Alertmanager's volume (metrics overlay) and a `tmpfs` on `/tmp` of 1 GB, which is also HOME. A write anywhere else fails with `EROFS` in the container's log.

An installed server takes it when its containers are made again from the new compose file. The promotion that brings it does: `refresh-collection.sh` makes `oscar` again, and `oscar-runner` when the isolated profile runs one; moving to 13.8 does too. To make them again by hand, from the running server's compose files, and check:

```bash
cd /opt/OSCAR/OSCAR_Deploy
FILES=$(docker inspect oscar --format '{{index .Config.Labels "com.docker.compose.project.config_files"}}')
C="docker compose $(printf -- '-f %s ' ${FILES//,/ })"
sudo $C up -d oscar oscar-runner
docker inspect oscar oscar-runner --format '{{.Name}} read-only={{.HostConfig.ReadonlyRootfs}}'
```

Both lines end `read-only=true`. Then run a scenario, and `docker logs oscar 2>&1 | grep -c EROFS` (and `oscar-runner`) answer `0`.

### 13.10 The audit log: where each line comes from (server 1.11.658, #1656)

The audit log is the table *Recent Login Events* of **Admin → Server Activity** (`/admin.html?tab=activity`): the latest 50 lines, or a day of your choice. It holds the sign-ins, and every action an administrator, a Test Manager or a tester makes that OSCAR records (an invitation, a role, a deleted account, a server setting, a company's endpoint, a data file uploaded, an API key made). Only administrators read it.

Each line has two columns that say where it comes from:

| Column | What it holds |
|---|---|
| **IP** | The address the request came from. Behind a proxy it is **the address the proxy hands over**: the entry nginx (or the cluster's router) adds itself to `X-Forwarded-For`. The server counts one proxy in front unless `TRUST_PROXY_HOPS` says another number. It is never an address the caller wrote in a header. |
| **User-Agent** | The name the caller's browser or tool gave, kept up to 512 characters. A dash when it gave none. |

- **Since server 1.11.658 every line has both.** Before, only the sign-in lines did: an action made once signed in (an invitation, a setting, an upload) was recorded with its account and its time, without its address. The lines written before keep what they hold: a dash in the two columns.
- **A line with no request behind it says so.** It has no address, and in place of the browser it reads `(no request: …)` with the reason:
  - `(no request: a command on the server)`: the two-factor reset made on the server itself (section 13.5);
  - `(no request: found in a run)`: an endpoint suspended because of what a run met (`intrusion_detected:…`).
  A request line always has an address, so a caller that names its browser `(no request: …)` is not taken for one.
- **If every line shows the same private address** (`172.x.x.x`, `10.x.x.x`, `127.0.0.1`), the proxy does not hand the caller's address over: its `location` for OSCAR lacks `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;` (the example file `OSCAR_Deploy/nginx/oscar.conf.example` has it), or `TRUST_PROXY_HOPS` does not match the number of proxies in front.
- **Two lines to read together**: a sign-in from an address, then actions from another address under the same account within the same session, are worth a question to the account's owner.

### 13.11 What the administrators are told by e-mail (server 1.11.659, #1657)

OSCAR writes every administration action in the audit log (section 13.10). The sensitive ones it also sends by e-mail, so that an action nobody expected is seen without anyone opening a page.

**Who receives it**

- **The other administrators**: every administrator whose account is in use (active, its password chosen), but the one who acts. The e-mail names the account that acted.
- **The administrator who acts**, at its own address: *A change was made from your administrator account*. Its owner reads there what was done under its name, and what to do if it was not them.
- **The account the action is about** is not among "the others" when it has an e-mail of its own (an invitation, a role changed, a second factor reset, an account deleted).

**What it says**: what was done, from which account, when (UTC), and from which address. The address is the one the audit line of the same action keeps (section 13.10). **It holds no secret and no setting's value**: a setting is named, a simulator account is named, nothing more.

| Action | Told, besides the administrator who acts |
|---|---|
| An administrator or a certifier is invited | the other administrators |
| An invited administrator or certifier chooses its password: the account is in use | every administrator but that account (nobody is signed in: the address is the one the link was used from) |
| The pending account of an administrator or a certifier is approved | the other administrators |
| An administrator is made a certifier, or a certifier an administrator | the other administrators, and the account |
| The account of an administrator or a certifier is deleted | the other administrators, and the address deleted |
| An account is deleted in a company that has nobody to tell | the other administrators, and the address deleted (here the administrator who acts gets no e-mail of its own) |
| A second factor is reset, whatever the account | the other administrators, and the account |
| The session secret is replaced | the other administrators |
| A setting of Server Config is changed | the other administrators: the names of the settings changed. A save that changes nothing sends nothing |
| The list of alert recipients is changed | also the addresses it held and those it holds: each reads what became of its own address (added, taken off, kept), without the name of the administrator and without the other addresses |
| A company is deleted | the other administrators |
| The OSDM simulator: its address or key saved or removed; an account added or deleted; an account's secret replaced; a subscription key given or removed | the other administrators |

- **When you receive one you did not expect.** *A change was made from your administrator account* that you did not make: reset your password from the sign-in page (it ends every session of your account), then tell the other administrators. An e-mail naming another administrator: ask that administrator. In both cases read the audit log at the time the e-mail gives: the lines of that account and of that address say what else was done.
- **An e-mail that cannot be sent blocks nothing.** The action is made and written in the audit log. The failure is logged and counted (`oscar_smtp_send_total{result="failure"}`, alert `OscarSmtpDegraded`, section 14). On a server with no mail server configured nothing is sent.
- **Not sent:** the two-factor reset made by the command on the server (section 13.5) sends nothing, since that command opens the database alone; its audit line reads `(no request: a command on the server)`. The first administrator made with the bootstrap token has nobody to tell.
- **With a single administrator**, the only e-mail is the one to that administrator's own address. Two administrators or more is what makes these e-mails a second pair of eyes.

### 13.12 The server images of earlier releases, and the disk (#1652)

Each promotion pulls the server image of its release by its digest, about 800 MB. Until #1652 nothing removed the images of the releases before: a machine that had run 27 releases held 22 GB of server images no container used.

**What the deploy script does.** Once `oscar` is healthy on the new image, `refresh-collection.sh` removes the other images of `ghcr.io/top-phe/oscar-server`, except the one in service just before, which stays so that a way back downloads nothing (*auto-deploy-setup.md*, *Rolling back production*). It removes each by its digest and nothing else:

- never an image of another repository: those of Grafana, Prometheus, Loki, Alloy and Alertmanager are not its business;
- never a prune, and never a forced removal: Docker refuses an image a container uses, and the script then writes a `NOTE` line. The deploy is done by then and the promotion stays green;
- nothing when a promotion is run again on the release in service, and nothing when the server did not become healthy.

What it did is in the deploy log:

```bash
journalctl -t oscar-deploy --since "-30 days" | grep -E "images of|NOTE: docker"
```

The usual line is `images of ghcr.io/top-phe/oscar-server: 1 removed, 2 kept`.

**It takes effect once the installed copy of the script is the new one.** A promotion runs `/usr/local/sbin/oscar-refresh-collection`, a copy made by hand, never the checkout's file: *auto-deploy-setup.md*, step 4, *Updating the installed script*. Until then promotions go on as before and remove no image. The first promotion after it removes every earlier server image but the one it replaces.

The removal was tested with a stand-in for Docker, not on a real one. To see on the machine that Docker lists the server's images as the script reads them (this changes nothing):

```bash
sudo docker image ls --all --digests --format '{{.Repository}} {{.Digest}}' | grep -c '^ghcr.io/top-phe/oscar-server sha256:'
```

It prints how many server images the machine holds: 1 at least while the server runs. With `0` the script would remove nothing and write `NOTE: docker's list of images does not show …` in the deploy log: report it on the repository.

**A machine installed before: free the room once.** Look first:

```bash
df -h /
sudo docker system df
sudo docker image ls --all --digests ghcr.io/top-phe/oscar-server
sudo docker ps -a --format '{{.Names}}\t{{.Status}}'
```

Keep `--all`: a recent Docker may leave an image without a tag out of its list, and an image pulled by digest has none. Every container of the installation should be in the last list, running: an image is kept for a container that exists, even stopped, and removed when its container is gone.

```bash
sudo docker image prune -a
```

It asks to confirm, then removes **every image that no container uses, of every repository**: the server images of earlier releases, the monitoring images of versions the compose files no longer name, and the previous server image too (the next way back then downloads its image). The images of the containers listed above stay.

```bash
sudo docker builder prune -a
```

It asks to confirm, then removes **the build cache**: what `docker build` and `docker compose build` kept to build again faster (the *Build Cache* line of `docker system df`). A machine has some only when an image was built on it. Nothing that runs uses it; the next build on the machine starts from nothing.

Neither removes a container or a volume: no data goes. Do not use `docker system prune` for this: it also removes stopped containers and unused networks.

Then `df -h /` and `sudo docker system df` again. From there on the deploy script keeps the server's images to two.

### 13.13 A sign-in from a browser the account had not used (server 1.11.661, #1668)

OSCAR knows the browsers that have signed in to an account, by a cookie, for 90 days after their last sign-in (13.6). A sign-in from any other browser is told to the account's owner and written in the authentication log.

| What | Where |
|---|---|
| The e-mail | To the account's own address. Subject *OSCAR — sign-in to your account from a new browser*. |
| The line | `login_new_browser` in the authentication log, right after the sign-in's own line (`login_success`), with the same address and browser (13.10). |

- **What the e-mail says:** the account, when the sign-in was made (UTC), the address it came from (the one the proxy hands over), how the browser names itself (cut to 200 characters), whether a two-factor code was given, and what to do: nothing when it was the owner; a new password at once when it was not, then a word to the Test Manager or an administrator.
- **When it is sent:** at each completed sign-in from a browser the account does not know. That is every account, whatever its role, with or without a second factor. With a factor on, the password alone sends nothing: the e-mail follows the right code.
- **When it is not:** a browser the account knows; a wrong password or a wrong code (13.5 and 13.6 cover those); the browser that carried a password reset through, which is known from the reset; the session an account's page renews when its owner turns the factor on or off.
- **It holds no secret:** neither the session, nor the cookie that makes a browser known, nor anything of the password.
- **An e-mail that cannot be sent blocks no sign-in.** It is not waited for; the failure is logged and counted (`oscar_smtp_send_total{result="failure"}`, alert `OscarSmtpDegraded`). The line of the log is written either way.
- **A script that signs in with a password and keeps no cookie** is a new browser at each sign-in: one e-mail and one line each time. Give such a script a Company API account (*OSCAR - Test Automation API Guide*), which never signs in to the pages.

**When an owner says "it was not me".**

1. Have them choose a new password with *Forgot password?*: it ends every session of the account and forgets its other browsers. Do not wait for the rest.
2. Read the account's lines in the authentication log around that time: `login_new_browser` gives the address and the browser, and the lines after it say what was done from that session.
3. For an administrator's or a certifier's account, read 13.11 as well: the sensitive actions made from it were mailed to the other administrators.
4. If the account has a second factor and the code was given, the phone or the secret is in other hands too: reset the factor (13.5) once the password is changed.

### 13.14 The audit trail is tied and checked (#1669)

Every line of the audit log (13.10) written from the first start of server 1.11.662 is tied to the line before it. OSCAR reads the whole trail at each start, once a day and when an administrator asks, and says whether a line was removed, changed or added outside OSCAR.

**How a line is tied.** With each line the server keeps a value made from the line, from the value of the line before it and from a key derived from the server's `ENCRYPTION_KEY`. That key is not in the database. Whoever can write the database, and nothing else, cannot make the value of a line they add or change, and cannot take the last lines away without the record of the trail's end saying so.

| What | Where |
|---|---|
| The state of the trail | **Admin Dashboard**, card *Audit trail*: whether it holds, the last check, since when it covers the lines, and where it does not hold. **Check now** reads the trail again. |
| The e-mails | To every administrator whose account is in use: when the trail starts, when a check finds that it does not hold, when a command started it again. |
| The alerts | `OscarAuditTrailBroken`, `OscarAuditTrailShorter`, `OscarAuditTrailNotChecked` (14.2), on a server with the monitoring. |
| The lines of the audit log | `audit_trail_started`, `audit_trail_broken:<what>`, `audit_trail_checked:<state>` (a check an administrator asked for), `audit_trail_restarted:<reason>`. |
| The copy outside the database | Each line written is also a line of the server's log, `audit line`, with its place in the trail. Loki keeps it as long as it keeps the logs: one year (13.23). |

- **What a check names:** a line changed (its e-mail, event, address, browser or time, or its account or company pointed at another), a line removed, a line added, the last lines removed, and the record of the trail removed or changed. It gives the place in the trail, the line's number and its time, never what the line says.
- **What OSCAR does itself breaks nothing:** deleting an account or a company cuts the link of their lines, which stay. A check accepts a link that was cut and refuses one that names another account or company.
- **What is not covered:** the lines written before the trail started. They stay in the audit log as they are, and the card counts them.
- **The first start of this version** starts the trail and sends *OSCAR — the audit trail of this server starts* to the administrators, once. The same e-mail at any later time, when no administrator started the trail again, says that the record of the trail was taken out of the database.
- **Nothing is mended.** A trail that does not hold stays reported so, at each check and by the alert, until it is started again by a command on the server. Lines go on being written and tied meanwhile.
- **After the database was restored from a backup** the trail is the backup's, shorter than the one the server had: `OscarAuditTrailShorter` fires once where Prometheus saw the longer one, and the next check holds. No command is needed.
- **A changed `ENCRYPTION_KEY`** makes the record of the trail unreadable for the server, as it does the encrypted data: the check reports the record as changed, and the trail is started again by the command.

**When the trail does not hold.**

1. Read the card: the kind of break, the place, the line's number and time. **Check now** gives the present state.
2. Read what was there. The server's log holds a copy of each line written since the trail started, for as long as Loki keeps the logs (one year, 13.23): in Grafana, *OSCAR · Logs*, search `audit line` around the time given. Each copy names its place (`seq`) and the line's number (`line`). A backup made before the break holds the lines themselves (*OSCAR - Disaster Recovery*).
3. Find who could write the database: an account on the server, a copy of a backup, a tool run in the container. No page and no route of OSCAR removes or changes a line.
4. Once it is understood, start the trail again, giving the reason in a few words. From then on the lines written before are no longer covered; the reason is kept in the trail, and every administrator is told at the server's next check.

On a Docker host:

```bash
cd /opt/OSCAR/OSCAR_Deploy && docker compose exec oscar node src/cli/audit-trail.js check
cd /opt/OSCAR/OSCAR_Deploy && docker compose exec oscar node src/cli/audit-trail.js restart "why, in a few words"
```

On Kubernetes:

```bash
kubectl -n oscar exec deploy/oscar -c oscar -- node src/cli/audit-trail.js check
kubectl -n oscar exec deploy/oscar -c oscar -- node src/cli/audit-trail.js restart "why, in a few words"
```

`check` changes nothing and can be run at any time. `restart` is refused on a trail that holds, and asks a reason of ten characters at least. It is a command and no page on purpose: it takes access to the server, where the key of the trail is, and a session does not give that.

**What the check rests on.** The key of the trail is derived from the server's `ENCRYPTION_KEY`: keep that key as the guide says for the encrypted data (7.2), since whoever holds it can make a trail that holds. A trail that ends earlier than it did is said in three ways: by the server, which remembers the place it had reached while it runs; by the alert `OscarAuditTrailShorter` across a restart; and by the copy of each line in the log.

### 13.15 The daily check of the host (#1670)

On a Docker host, the machine itself compares once a day what runs on it with what the release published, and the Admin Dashboard shows what it found. It is the machine's check, not OSCAR's: a script of root's, run by a systemd timer, which reads and changes nothing but its own result. No page and no route starts it or changes what it looks at, so a session of OSCAR can neither run it nor quiet it. A cluster has no such check: its manifests are scanned in CI (*OSCAR - Kubernetes and OpenShift Deployment Guide*).

**Installing it**, once per host, and again after a release that changes the check (until then the check reports its own installed copy as differing):

```bash
sudo /opt/OSCAR/OSCAR_Deploy/scripts/oscar-host-check-schedule.sh install
```

It copies the check to `/usr/local/sbin/oscar-host-check` (root's, outside the checkout, like the deploy script and the restarts of 13.8), installs the timer `oscar-host-check.timer` (every day at 05:10 UTC, and ten minutes after the machine starts) and makes a first pass at once. The timer and its last passes, and the removal:

```bash
sudo /opt/OSCAR/OSCAR_Deploy/scripts/oscar-host-check-schedule.sh status
sudo /opt/OSCAR/OSCAR_Deploy/scripts/oscar-host-check-schedule.sh remove
```

By hand at any time, for instance after putting a difference right, so that the card and the alert follow at once:

```bash
sudo /usr/local/sbin/oscar-host-check
sudo /usr/local/sbin/oscar-host-check show
```

The first makes a pass and prints its eleven lines; the second prints the last result. The timer's passes are in the journal: `journalctl -t oscar-host-check`.

**A check installed from release 2026.713** (before #1680): typed in a terminal, the first of those two lines ends with `unbound variable` and writes no result; the passes of the timer are right. Until the check is installed again from a later release, start a pass the way the timer does:

```bash
sudo systemctl start oscar-host-check.service
sudo journalctl -t oscar-host-check -n 8 --no-pager -o cat
```

**What a line says.** Each line is **ok** (as published), **differs**, **unknown** (the check could not read it: a command that did not answer, a file it could not open) or **skipped** (left out by the host's own setting, below). A line that is unknown is reported like one that differs: what could be read yesterday and cannot be read today is worth a look.

| Line | As published when | When it differs |
|---|---|---|
| `image` | The server and its runner run the image whose digest `OSCAR_Deploy/.env` names, and it is the last image the deployment noted in the journal (`journalctl -t oscar-deploy`). | Another image was started by hand, or `.env` was changed. Promote the release again (*Promote · release tag*), or put `.env` back and make the server again from its compose files. |
| `checkout` | `/opt/OSCAR` is at the tag of the release `compatibility.json` names, with no file changed, added or removed. What git is told to leave out (`.env`, `data/`) does not count. | `git -C /opt/OSCAR status` names the files. The collection and the compose files are read from this checkout: a file changed there is in service. Put it back, remove what was added, or run *Refresh collection* for the release. |
| `scripts` | Each script installed outside the checkout (`oscar-refresh-collection`, `oscar-autoheal`, `oscar-host-check` and, where they are installed, `oscar-run-destinations` and `oscar-ssh-sessions` in `/usr/local/sbin`, and those of `/usr/local/lib/oscar-backup`) is the checkout's. | Expected after a release that changes one: read the new script, then install it again (the deploy script: *auto-deploy-setup.md*, *Updating the installed script*; the others: their own `…-schedule.sh install`). At any other time, a script root runs was changed. |
| `containers` | Every container of the compose project runs the image the compose files name. | Expected after a release that moves an image of the monitoring: 13.8 says how to bring it to the pinned versions (13.20 for the move from Promtail to Alloy). |
| `proxy` | Every block of nginx that hands requests to OSCAR's port sets `X-Forwarded-For` to the caller's address. A block counts when its `proxy_pass` names the port on this machine (`http://127.0.0.1:3001;`) or an `upstream` block that holds it (`http://oscar_server;`, the form of the example since #1727). | Without it OSCAR takes every caller for the proxy: the limits per address and the addresses of the audit log are wrong. Put the header lines of `OSCAR_Deploy/nginx/oscar.conf.example` back, `sudo nginx -t`, then reload nginx. |
| `ssh` | `sshd -T` says no password, no keyboard-interactive sign-in, and root by key at most. | *OSCAR - Server Hardening*, 3.3. Make sure a key lets you in before you close the session. |
| `firewall` | `ufw` is active and refuses what comes in by default. | *OSCAR - Server Hardening*, 3.4. |
| `alerting` | The file Alertmanager reads starts as the one OSCAR writes, and OSCAR's user can write it. | 14.7. Until then the alerts go where the other file says, or nowhere. |
| `destinations` | The runs' container connected to nothing but what OSCAR knows: the endpoints registered and this host's resolver. Only where the noting is installed (13.19); elsewhere the line is skipped. | 13.19 says what each word of the line means, and what to do when a destination is not known. |
| `sessions` | The reading of the sessions opened over SSH is installed and in service: its timer is active, its last pass ended well in the last ten minutes, and sshd writes the lines it reads (13.25). | A host without it differs: no e-mail says that a session was opened there. 13.25 says what each word of the line means. |
| `fail2ban` | fail2ban is in service with its `sshd` jail: `fail2ban-client status sshd` answers with the jail's counts. | *OSCAR - Server Hardening*, 3.5; 13.25 says what each word of the line means. |

**A check installed before #1721** is installed again once (the line above): the check now reads the checkout through git as the checkout's owner, with `setpriv` (util-linux, which Ubuntu and Debian have), and makes its result in a folder of root's before it moves it beside the database. Until then its `scripts` line says that the installed copy differs from the checkout's. Where `setpriv` cannot be run, the `checkout` line reads unknown.

**A check installed before #1727** does not know a `proxy_pass` to an `upstream` block. Install it again before the site of nginx is moved to that form (*installation-guide.md*, section 6): otherwise its `proxy` line reads unknown (`no_proxy_block_found`) from the next pass, and `OscarHostCheckDiffers` is sent. A host whose site still names the address needs nothing: the check reads both forms.

**A check installed before server 1.11.718** (#1818) has nine lines and no figure. Until it is installed again, the card shows the lines `sessions` and `fail2ban` as left out, with the word to install the check again, and the line `scripts` of its next pass says that the installed check is not the checkout's.

**A check installed before server 1.11.669** has eight lines. Until it is installed again, the card shows the ninth as left out, with the word to install the check again, and the line `scripts` of its next pass says that the installed check is not the checkout's.

**A line this host does not have.** A host behind another proxy, or behind a firewall of its provider, names the lines to leave out in `/etc/default/oscar-host-check`, which root writes and no script of OSCAR's touches:

```
OSCAR_HOST_CHECK_SKIP="proxy firewall"
```

Those lines are then reported as skipped, on the card too: leaving a line out is seen. The same file takes `OSCAR_APP_PORT` when nginx reaches OSCAR on another port than 3001.

**Where it is shown.** Admin Dashboard, card *This host*: the last check, the release the checkout is at, and a row per line with what differs, by name (a container, a script) or by number (files, blocks of nginx). Under the rows, four figures counted since the check's pass before (13.25): the attempts to sign in over SSH that fail2ban refused, the addresses it banned, the sessions a person opened and those of a promotion. Never a path, an address or what a file holds. The alerts `OscarHostCheckDiffers` and `OscarHostCheckNotRun` (14.2) say the same in the administrators' mailbox, on a host with the monitoring: the first while a line differs or cannot be read, the second when no result came in two days, which is also the case of a host where the check was never installed.

**What it is for.** It finds what drifted: a setting changed by hand and forgotten, a step of a release left undone, a file edited in place. The check and its result are files of the machine they describe, in root's hands like the rest of it; the alert that fires when the result stops coming is what tells a check that was stopped from a host that is as published.

### 13.16 The collection a run starts (#1671)

Every run copies the collection (the requests and the scripts of the tests) from a folder of the machine, and executes it with its tester's access to the provider. The server's image holds what its release published of that collection, the **manifest**: the collection's version and the SHA-256 of each file a run copies. The server compares the folder with the manifest at each run's start, and again at each reading of its metrics, so a change shows within seconds whether a run starts or not.

**What it finds.** One state at a time:

| State | Means | On the run | Alert |
|---|---|---|---|
| **same** | Every file is as published. | Nothing. | None. |
| **differs** | The version is the published one, and files are changed, added or missing. No release does that. | An error line in the run's log, naming up to five files of each kind. The run goes on. | `OscarCollectionDiffers` after 2 minutes. |
| **unreadable** | The folder could not be read. | An error line in the run's log, with the error's code. | The same alert. |
| **other_version** | The folder holds another version than the published one. Its files are not compared. | A line of information in the run's log. | `OscarCollectionOtherVersion` after 15 minutes. |
| **not_compared** | Nothing to compare: on Kubernetes with a pod per run, the collection a run starts is the run pod's image's, which the server does not hold. | Nothing. | None. |

The server refuses no run for it: it tells. Each run keeps the state found at its start and the fingerprint of the files found (`runs.collection_check`, `runs.collection_fingerprint`), so the runs that started with another collection than the published one can be listed afterwards.

**When `OscarCollectionDiffers` fires.** Treat it as a change made on the machine until you know who made it.

1. See what differs. The log of a run started since names the files. On the host, git says what the checkout holds that the release does not:

   ```bash
   git -C /opt/OSCAR status --short -- Bruno_Collection
   git -C /opt/OSCAR diff -- Bruno_Collection
   ```

   The manifest is written as `sha256sum` prints its lines, so the system's own tool checks the folder against the one the server's image holds, without git and without OSCAR. It prints the files that are changed or missing, and nothing when there is none (it does not see a file that was added):

   ```bash
   sudo docker exec oscar cat /app/src/utils/collection-manifest.sha256 | (cd /opt/OSCAR/Bruno_Collection && sha256sum --check --quiet -)
   ```

2. If nobody of the team made the change, keep what was found before putting anything back:

   ```bash
   sudo tar -C /opt/OSCAR -czf /root/collection-found-$(date +%F).tar.gz Bruno_Collection
   ```

3. Put the published collection back. The first line restores the files of the release, the second lists the files that were added; remove those once you have read them.

   ```bash
   git -C /opt/OSCAR checkout -- Bruno_Collection
   git -C /opt/OSCAR clean -n -- Bruno_Collection
   ```

4. List the runs that started meanwhile. Each of them sent its tester's access through a collection that was not the published one: when the change was not the team's, have those testers change their OSDM credentials.

   ```bash
   sudo docker exec oscar node -e "const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync('/app/data/oscar.db', { readOnly: true }); console.log(db.prepare(\"SELECT collection_check AS state, COUNT(*) AS runs, MIN(queued_at) AS first, MAX(queued_at) AS last FROM runs WHERE collection_check IN ('differs', 'unreadable', 'other_version') GROUP BY collection_check\").all())"
   ```

The alert goes at the next reading once the folder is as published. When a run started with the collection that differed, it stays half an hour after the last such run.

**When `OscarCollectionOtherVersion` fires.** It is expected for a moment during a promotion, which moves the collection just before the server, and for as long as a collection moved by hand to another release stays without that release's server: promote the release. If neither happened, compare `cat /opt/OSCAR/Bruno_Collection/VERSION` with the `collection_version` of `/health`, and go on as for a collection that differs.

**What it does not tell.** A line end is not compared (a checkout writes it by the machine's git settings). The folder is read, not the copy a run made of it a moment later. With a pod per run nothing is compared. The daily check of the host (13.15) compares the whole checkout with the release's tag once a day and from outside OSCAR; this one looks from inside, at each run.

**At a release.** The manifest is a file of the server, `Oscar_Server/src/utils/collection-manifest.sha256`. The pull request of a release whose collection is a new version writes it again (`node scripts/generate-collection-manifest.js`, from `Oscar_Server/`); a test refuses a release whose manifest is not its collection's.

### 13.17 Exports are noted in the audit log (server 1.11.666, #1682)

An export is a file OSCAR serves to be kept, or the results of a test request read through the API. From server 1.11.666 each export writes one line in the audit log (13.10): who took it, when, from which address, and what it was. The line never holds the content, nor the name of a file.

| Line (`event_type`) | Written when |
|---|---|
| `datafile_downloaded:stored_file` | A Test Manager downloads the data file (Test Config, *Download JSON*). |
| `datafile_downloaded:personal_view` | A tester downloads their own view of the data file. |
| `datafile_downloaded:stored_file_by_name` | A Test Manager reads the stored file at `/data/<name>`. No page does. A run's own read of its data file writes nothing. |
| `configuration_downloaded` | A full configuration (data file, Test Framework, Test Data) is downloaded. |
| `run_report_downloaded:<run>:html` or `:json` | A run's report, or its results file, is opened or downloaded from the run's page. |
| `batch_reports_downloaded:<batch>` | The archive of a batch's reports is downloaded. The line is written when the first report is sent. |
| `coverage_downloaded` | A coverage workbook is downloaded, by a member or by a certifier (for the runs shared with certifiers). |
| `coverage_report_downloaded:<report>` | A published coverage report is downloaded as a workbook. |
| `ai_analysis_downloaded:<analysis>` | An AI analysis is downloaded with its failing requests (noted since #867). |
| `test_request_results_read:<request>:json` or `:junit` | A Company API account reads the results of a test request. |
| `components_downloaded` | An administrator downloads the list of the open-source components the server carries (13.24, server 1.11.687). The line is under no company. |

- **The company of the line is the one whose data it is**, whoever took it: a certifier's download of a provider's report is a line of that provider, under the certifier's account.
- **The same export, by the same account, from the same address, is one line for ten minutes.** Results read page after page, or a report opened twice, are one export. From another address it is another line.
- **An export that is refused writes no line.**
- **Not noted:** what a page reads to draw itself (a run's page, Test Config's own read of the data file, the Report Builder), the status of a test request, and the lists of the read-only API. The proxy's access log keeps the address and the path of every request, without the account.

**Reading them.** *Admin → Server Activity* shows them with the other lines. To count the exports of the last seven days by day, account and kind, with the number of addresses they came from (read only):

```bash
sudo docker exec oscar node --no-warnings -e "const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync('/app/data/oscar.db', { readOnly: true }); const kinds = ['datafile_downloaded', 'configuration_downloaded', 'run_report_downloaded', 'batch_reports_downloaded', 'coverage_downloaded', 'coverage_report_downloaded', 'ai_analysis_downloaded', 'test_request_results_read']; const rows = db.prepare('SELECT substr(created_at, 1, 10) AS day, email, event_type, ip FROM auth_events WHERE created_at >= datetime(?, ?) ORDER BY id').all('now', '-7 days'); const seen = new Map(); for (const r of rows) { const kind = r.event_type.split(':')[0]; if (kinds.includes(kind) === false) continue; const key = [r.day, r.email, kind].join(' | '); const at = seen.get(key) || { lines: 0, from: new Set() }; at.lines += 1; at.from.add(r.ip); seen.set(key, at); } for (const [key, at] of seen) console.log(key, '|', at.lines, 'export(s) from', at.from.size, 'address(es)');"
```

**What is worth a question to the account's owner:** many `run_report_downloaded` lines of one account within minutes; an export from an address the account does not usually sign in from (the sign-in lines of 13.10 and the e-mail of 13.13 say which); a `configuration_downloaded` or `batch_reports_downloaded` nobody remembers asking for.

### 13.18 The periodic review of the accounts (server 1.11.668, #1684)

*Admin → Account Review* shows on one page what a review of the accounts looks at. Until 1.11.668 the same review took Manage Users, Server Activity, each company's API keys and a few queries on the database. The page reads and changes nothing: what a line calls for is done in *Manage Users*, or by the company's Test Manager for a key.

**When to read it.**

- Once a month.
- After an e-mail or an alert about an account: a sign-in from a new browser (13.13), a sign-in paused, an administration action you did not make.
- When an administrator or a Test Manager leaves.
- Before an audit.

If the audit trail does not hold (13.14), read that first: the review reads the audit log, and is worth what the log is worth.

**What it shows.** The counts first, one tile per list; a tile that counts something is red and leads to its list.

| List | What a line means | What to do |
|---|---|---|
| **Administrators without a second factor** | An active administrator that has no second factor. An administrator sets one up at its first sign-in, so this one has not signed in since the second factor is required, or was invited and never came. | Ask its owner to sign in. Delete an account nobody needs any more. |
| **Accounts with no line saying where they come from** | The account was made after the audit log's first line of origin, and no line says how: no invitation, no access request confirmed, no first Test Manager, no approval, no Company API account made, no bootstrap. It was not made through OSCAR's pages, or its address was changed since. | Ask who made it. If nobody did, treat it as an account an intruder made: delete it in *Manage Users*, and read the audit trail (13.14) and the host's check (13.15). |
| **Roles that are not what the audit log says** | The latest line about the account's role (its invitation, its approval or a change of role) names another role than the account has now. | A role changed in *Manage Users* writes such a line. One that has none was changed in the database. Put the role back, and find out who changed it. |
| **Accounts that did not sign in for the period** | An account in use (not an invitation, not a Company API account) whose last sign-in is older than the period chosen, or that never signed in and was made before it. | An account nobody uses is an account nobody watches. Its company's Test Manager deletes it; an administrator does for a platform account. |
| **Invitations not taken up, accounts not approved** | An invitation whose link is still good, one whose link ran out, or an account that waits for an approval. | An invitation that ran out is dropped when its address is invited again. An account waiting is approved or deleted. |
| **Keys that still work and are worth a look** | A read-only API key, or the public key of a Company API account, that still works and is one or more of: made more than a year ago; never used, or not used for the period; deposited by someone who is no longer an active Test Manager of its company. | The company's Test Managers manage their keys (*API keys*, *API accounts*): tell them. A key whose depositor no longer stands is already refused when it is used; it is revoked and deposited again. A key nobody uses is revoked. |

**The lines of origin.** An account has one when the audit log holds one of these lines for its address (for a Company API account, its id): `user_invited`, `company_user_invited`, `access_request_confirmed`, `access_first_test_manager`, `user_approved`, `company_user_approved`, `api_account_created`, and from 1.11.668 `bootstrap_account_created` (the route that makes the first administrator with `PLATFORM_BOOTSTRAP_TOKEN`, section 7, now writes it).

**Accounts made before the audit log noted origins** are listed apart, folded under that list, and counted on no tile: nothing could say where they come from. They are the accounts made before the day of the log's first line of origin, which the page gives. On an installation of before 1.11.465 they are the accounts of the first registration flow, and the first administrator. Read the list once and keep it: an account that appears there later was made with an earlier date, which no page does.

**What the page does not show.** A key's name, its prefix, or anything a key is checked with: a key is named by the first eight characters of its id, with its company, who deposited it and its dates. No password, no secret. Each list holds 500 lines at most; its count is whole.

**Limits.**

- An account is found in the audit log by its address as it is now. One whose address was changed since reads as an account with no line of origin.
- The last sign-in is the last `login_success` line of the account.
- The period (30, 90, 180 or 365 days; 90 by default) moves two lists only: the accounts that did not sign in, and the keys not used.

**Each reading is a line of the audit log**, `account_review_read:<days>d`, with the administrator, the time and the address: the page shows at once what is weak in the accounts, and who read it is worth knowing. For a script, the same answer is `GET /v1/admin/account-review?days=90` with an administrator's session (`/v1/docs` describes it).

### 13.19 Where the runs' container connects to (#1685)

On a Docker host whose runs have a container of their own (`oscar-runner`: *OSCAR - Server Hardening*, 4.1), the machine can note where that container opens connections to, and its daily check (13.15) compares them with what OSCAR knows. A run reaches its provider's endpoint and nothing else: anything else it reached is worth a look. It is the machine's own, like the daily check: a script of root's and a few rules of the kernel's packet filter. No page and no route installs it, stops it or reads the addresses. It is not installed by a release: you install it, once, when you want it.

**It notes and blocks nothing.** The rules sit in a table of their own (`inet oscar_run_destinations`) that no other tool reads. They have no verdict, so a packet goes on exactly as it would without them. For each new connection from the runs' network to anywhere outside it, the kernel keeps the destination's address, its protocol (TCP or UDP) and port, and when it was last seen. Never a packet, never what a connection carries. A destination is dropped two days after its last connection.

**Installing it.** It needs `python3`, which Ubuntu has, and `nft`, the command of the kernel's packet filter (package `nftables`). The installation says when one is missing. Where `nft` is missing, `sudo apt-get install nftables` brings it; leave the service that comes with it, `nftables.service`, disabled as the package leaves it: started, it loads a rule file of its own that begins by emptying every rule of the machine, Docker's and the firewall's included. This script never uses that service nor that file.

```bash
sudo /opt/OSCAR/OSCAR_Deploy/scripts/oscar-run-destinations.sh install
```

It copies itself to `/usr/local/sbin/oscar-run-destinations`, installs a timer (`oscar-run-destinations.timer`: every 15 minutes, and two minutes after the machine starts), puts the rules in place, and **proves that they note**: it has the runs' container open one connection to `192.0.2.1`, port 9 (an address reserved for documents, which answers nobody) and looks for it among what was noted. It ends with `noting works: …`.

If it ends with `was NOT noted`, the rules do not see the runs' network on this host, and nothing the check would then say means anything: remove it (below) and report it as an issue of the repository, with the output of the installation.

Then install the daily check again, so that it has its ninth line and compares the installed copy of this script with the checkout's (13.15):

```bash
sudo /opt/OSCAR/OSCAR_Deploy/scripts/oscar-host-check-schedule.sh install
```

**What is expected.** Two kinds of destination:

- **A host name and port OSCAR knows**, over TCP: the endpoint and the token address each company or provider registered, the endpoints the runs of the last three days were sent to (an endpoint changed yesterday is still where yesterday's runs went), and OSCAR's own address. The server writes them every five minutes in `data/run-destinations.txt`, as host names and ports and nothing else of an address. The timer resolves the names every 15 minutes and remembers what each answered for three days.
- **Port 53 of a resolver of this host**, when the names a run looks up leave by the runs' network: the resolvers of `/run/systemd/resolve/resolv.conf` and `/etc/resolv.conf`, and those of the container's own `dns` setting. On many hosts they do not leave that way: Docker's own resolver asks the host's resolvers itself, from the host, and nothing is noted for a name lookup (seen on a host with Docker 29 and `systemd-resolved`: a run's destination was noted, and no line of port 53). Both are normal; a list without a resolver is not a sign that the noting misses something.

Anything else is **NOT KNOWN**.

**Reading it.**

```bash
sudo /usr/local/sbin/oscar-run-destinations show
```

It lists each destination noted in the last two days: its address, protocol and port, when it was last seen, and the name it is known by or `NOT KNOWN`. The addresses stay on the machine: the daily check takes their number only, and the Admin Dashboard, the metric and the alert say a number.

**The line `destinations` of the daily check** says one of:

| The line says | What it means | What to do |
|---|---|---|
| ok | Everything noted is expected. | Nothing. |
| skipped, `noting_not_installed` | The noting is not installed on this host. | Install it, or leave it so: a line left out raises no alert. |
| differs, `unknown_destination`, with a number | The runs' container connected to that many destinations that are not expected. The alert `OscarRunDestinationsUnknown` (critical) fires after ten minutes; `OscarHostCheckDiffers` fires with it, since a line differs. | *When a destination is not known*, below. |
| unknown, `nothing_noted` | Runs ended with checks in the last day, the rules have been in place for a day or more, and no destination was noted: the rules do not see the runs. In the first day after an installation or a restart of the machine this is not concluded: the runs counted may be from before. | `sudo /usr/local/sbin/oscar-run-destinations selftest`. If it fails, the runs' network changed in a way the rules do not follow: report it. |
| unknown, `network_changed` | The rules are not in place, or are those of another range of addresses: the machine started less than two minutes ago, or the runs' network was made again. | The timer puts them back within 15 minutes. At once: `sudo systemctl start oscar-run-destinations.service`. |
| unknown, `known_not_read` | `data/run-destinations.txt` is not there, or is more than a day old. | The server writes it from 1.11.669, where the runs have a container of their own (`RUN_ISOLATION=isolated`). Is the server up, and is that its mode? |
| unknown, `network_not_read` | The runs' container is not there, is on several networks, or its network has no IPv4 range. | Is `oscar-runner` running? It is on the network `runs` alone (*Server Hardening*, 4.1). |
| unknown, `ipv6_not_noted` | The runs' network has IPv6, which the rules do not note. | Nothing is compared on such a host: leave the line out (`OSCAR_HOST_CHECK_SKIP="destinations"`, 13.15), or remove the noting. |
| unknown, `destinations_not_read` | `nft` or `python3` did not answer, or what was noted holds something the script does not read. | `sudo /usr/local/sbin/oscar-run-destinations show` says which. |

**When a destination is not known.** Look at it the same day.

1. `sudo /usr/local/sbin/oscar-run-destinations show` gives the address, the port and when it was last seen.
2. Whose address is it? `dig -x <address>`, and the provider's own published ranges. A provider whose name answers many changing addresses can show one the timer never met: if the address is the provider's, that is the explanation.
3. Which runs went on at that time? *Admin → Server Activity*, and the runs of that hour. A run that reached something else than its endpoint was led to: read its log and its scenario's data.
4. Until you know, act as for `OscarCollectionDiffers` (13.16): keep what you found, and let no more runs start for the company concerned.
5. Once it is explained, take the destination out, then run the daily check so that its line and the alerts follow at once:

```bash
sudo /usr/local/sbin/oscar-run-destinations forget <address> <tcp|udp> <port>
sudo systemctl start oscar-host-check.service
```

A destination taken out is noted again at its next connection.

**The proof again, and the removal.**

```bash
sudo /usr/local/sbin/oscar-run-destinations selftest
sudo /usr/local/sbin/oscar-run-destinations remove
```

`remove` takes out the rules, the timer, what was remembered and the installed copy. The daily check's line then says that the noting is not installed.

**Limits.**

- IPv4, TCP and UDP. Not IPv6, not ICMP.
- A name lookup is noted only where it leaves by the runs' network (above): on a host where Docker asks the resolvers itself, which names a run looked up is not known from this list. Where the run then connected to is.
- What stays inside the runs' network is not noted: the server, which the runs call there, and the address this host has on that network (its gateway). A connection to this host by its public address is noted.
- The kernel keeps what is noted in memory: a restart of the machine starts it again, and nothing is noted until the timer has put the rules back, two minutes after the start.
- A name is known by the addresses it answered in the last three days, as this host resolves it.
- What a Test Manager registers as an endpoint is known. This looks for a run that went elsewhere than where its company sends its runs, not at where companies send them.
- Only where the runs have a container of their own. With the runs started in the server's container, the server's own connections (the token addresses, the mail server) would be among them: the script refuses to install there. On a cluster the runs are pods, whose network a policy already bounds (*OSCAR - Kubernetes and OpenShift Deployment Guide*).
- The rules read the runs' network. The server is on it too, to answer the runs, and leaves for anywhere else by its other network; on a host set up otherwise, `show` lists the server's destinations as `NOT KNOWN`.

### 13.20 The containers' logs are sent by Alloy (#1698)

On a Docker host with the monitoring stack, the containers' logs are read and sent to Loki by Grafana Alloy: service `alloy` of `docker-compose.metrics.yml`, container `oscar-alloy`, file `OSCAR_Deploy/alloy/config.alloy`. Promtail did this until then. It reached its end of life in March 2026 and gets no new image; a cluster already ran Alloy.

**What stays as it was:**

- What is read: the log files Docker writes for each container, read-only, with no Docker socket (13.8).
- The labels of each line (`container`, `compose_service`, `compose_project`, `stream`), so *OSCAR · Logs* and every LogQL query.
- Loki, its file and what it keeps.

**What changes:**

- Prometheus reads Alloy where it read Promtail (job `alloy`, at `alloy:12345` on the monitoring network), and the alert `OscarPromtailDown` is now `OscarAlloyDown` (14.8).
- Alloy has a page of its own (its configuration, the files it reads). It answers on the monitoring network only: no port of the host is published.
- Alloy sends no usage report to Grafana Labs (`--disable-reporting`), as Loki sends none.
- The weekly image scan no longer accepts a finding for Promtail: no file pins its image.

**Moving an installed server**, once its checkout holds the release that brings this. As the deploy user. A promotion does not do it: it makes `oscar` and `oscar-runner` again and leaves the monitoring as it runs. Until the move, Promtail goes on sending the logs, and the daily check of the host (13.15) says that a container differs from the compose files (`oscar-promtail`).

```bash
cd /opt/OSCAR/OSCAR_Deploy
FILES=$(sudo docker inspect oscar --format '{{index .Config.Labels "com.docker.compose.project.config_files"}}')
C="docker compose $(printf -- '-f %s ' ${FILES//,/ })"
# 1. Promtail stopped: it writes where it read each file up to.
sudo docker stop oscar-promtail
# 2. Alloy, alone. At its first start it takes Promtail's positions and goes
#    on from there: no line is sent twice, none is lost. (Compose says that
#    oscar-promtail is an orphan container: step 3 removes it.)
sudo $C up -d --no-deps alloy
# 3. Promtail's container removed. Its volume stays: Alloy's service mounts it.
sudo docker rm oscar-promtail
# 4. Prometheus reads Alloy where it read Promtail.
sudo $C restart prometheus
```

**Then check**, a minute later:

```bash
sudo docker ps --filter name=oscar-alloy --format '{{.Names}}  {{.Image}}  ({{.Status}})' | sed 's/@sha256:[0-9a-f]*//'
sudo docker exec oscar-prometheus promtool query instant http://localhost:9090 'up{job="alloy"}'
curl -s -G http://127.0.0.1:3100/loki/api/v1/query --data-urlencode 'query=sum(count_over_time({container="oscar-prometheus"}[5m]))' | grep -o '"value":\[[^]]*\]'
sudo /usr/local/sbin/oscar-host-check
```

- The first names `oscar-alloy`, its image and `Up`.
- The second ends `=> 1 @[…]`. Nothing printed: Prometheus still has its earlier configuration. Make its container again, `sudo $C up -d --force-recreate prometheus`, then ask again.
- The third prints a `value` with the number of lines Loki got from Prometheus's container in the last five minutes: the lines of its restart, which Alloy sent. Nothing printed: `sudo docker logs oscar-alloy --tail 50`.
- The fourth is the daily check of the host, where it is installed (13.15): its `containers` line reads `ok` again.

What to know:

- **The volume `promtail-data` stays.** It holds the file where Promtail wrote its positions, which Alloy reads once, at its first start, while it has none of its own. A host installed since has an empty volume there, and Alloy reads each file from its first line.
- Alloy runs as root in its container, as Promtail did: the log files Docker writes are root's alone. It mounts them read-only.

### 13.21 How long a run's detail is kept (server 1.11.684, #1243)

A run is kept in two parts.

- **Its result is kept without a limit**: the run itself, its suites, its requests by name, address and HTTP status, every check with its failure text, its warning lines, and what the reports read of it (the problem code, title and detail of an answer that was an error, the lines of the offer request option report). Coverage, trends, finding suggestions, the Report Builder's figures, the detection of simulated errors and published coverage reports read the result: they say the same before and after.
- **Its detail is kept for a time**: the bodies and headers of its requests and answers, its log, and its report files (`data/artifacts/<run id>/`). This is nearly all of what a run takes on the disk.

**The setting** is *Run Detail Kept (days)* on *Server Config* (`RUN_DETAIL_RETENTION_DAYS`): 90 by default, 30 at least, 3,650 at most, a whole number. `0` keeps everything: nothing is ever removed. The floor of 30 days is there because the runs of the month are still being read and discussed with the provider, and so that a number mistyped (9 for 90) is refused instead of removing nearly every detail at the next pass. The same name in the server's environment is read while *Server Config* holds no value; a value outside these limits reads as 90.

**Which runs.** A finished run (completed, failed or cancelled) whose end is older than the setting. The date that counts is the one the run ended at, or the one it was queued at for a run that never started. **A run shared with certifiers, or with the company that operates its provider, keeps its detail while it is shared**; so do the runs of a published coverage report shared with certifiers, which are shared with it. Once the share is withdrawn, the run is taken at the next pass, its age still counted from its end. A run waiting for its deletion, or deleted, is not touched: deleting a run does what it did.

**The pass.** The first one comes ten minutes after the server starts, then one an hour. It takes the oldest run first, one run at a time, and waits after each: a tenth of a second, or three times as long as the run took if that is more. **It does nothing while a run is queued or running**: it stops when one starts, between two runs or in the middle of a large one, and is tried again a minute later. For one run it removes the files, then the rows, and writes last on the run that its detail is gone and since when; a run it could not finish (a file that cannot be removed, a run that started) is taken again at the next pass, from where it was. A file that is not there is not an error, and a link is removed as a link: what it names is never touched.

**What the server says of it:**

- *Server Config*, under the field: the finished runs that have their detail today, those that wait for the next pass, those old enough that keep it because they are shared, and the last pass (how many runs, and why it stopped if it did).
- One line of the audit log for each pass that removed something or left a run: `run_detail_removed:runs=<n>:left=<n>:days=<n>`. Counts only: no run, no company.
- In `/metrics`: `oscar_run_detail_removed_total`, `oscar_run_detail_waiting`, and the time the work held the server's thread, `oscar_run_work_seconds{work="detail_removal"}` (*Metrics and monitoring*, *A run's detail, kept for a time*; the row of that name of the dashboard *OSCAR · Overview*).
- In the server's log, a run that was left: its id, `files` or `rows`, and the code of the error (`EACCES`, `ENOTEMPTY`…). Five runs left in a row end the pass; the next one tries again. The usual cause is a folder of `data/artifacts/` the server's user cannot write.

**What a user sees.** The run stays in every list and every report with its result. Its page says, in a banner, *The detail of this run is no longer kept (removed on <date>)*, and shows its checks, their failure texts and its warnings as before; the log, the request and response of a step, the report files, a new comparison with another run and the batch's ZIP of reports say the same in place of their content. A comparison stored before stays readable.

**The first pass after the upgrade** meets every run older than the setting at once: on a server that has run for a year, some ten thousand. Measured on a scratch database of that shape (12,000 runs to do, each of 16 requests, 446 log lines, 259 checks and two report files, the disk cache emptied first): the pass needed 22 minutes without a run, held the server's thread 8 ms a run on average and 44 ms at most, 7 % of the time in all, and did no more work once a run was queued. The database file kept its size, with 72 % of its pages free for the runs to come, and the report files went from 11.9 GB to 1.4 GB. These are a development machine's figures: on a slower disk a run takes longer, and the pass waits longer after it. It needs no maintenance window: a launch stops it within a slice of work, and it goes on from there an hour, or a minute, later. To choose another number of days first, set it on *Server Config* in the ten minutes that follow the start, or put `RUN_DETAIL_RETENTION_DAYS` in the server's environment before the upgrade (`0` to remove nothing until you have decided).

**The disk.** The files leave the disk at once. The database file does not shrink: the pages the rows leave are used again by the runs that follow, so it stops growing for a while instead. Nothing compacts it (no `VACUUM`), and nothing needs to. A backup made before the pass still holds the detail; one made after does not.

**There is no way back** for a run whose detail was removed, other than a backup: check the number of days before the first pass.

### 13.22 A run's report files are stored compressed (server 1.11.685, #1743)

A run leaves two report files in `data/artifacts/<run id>/`: its HTML report and its JSON results. They are text, and they were 70 % of what a production server stored (20 GB beside a database of 8.8 GB, measured on 2026-12-27). Since server 1.11.685 the server compresses each of them when it stores it, then encrypts it. Nothing is to set and nothing shows in the pages: a report opens and downloads as the same file as before, byte for byte.

**What it gives.** A report file takes about a tenth of the place it took: production's own reports were measured at 10.3 times smaller (96 HTML reports and 96 results files, 68 MB), and a scratch set of 100 runs of the same shape went from 72.6 MB to 8.6 MB. A run's folder is about 0.07 MB where it was 0.71 MB on average. The backup of `data/artifacts/` shrinks by as much as the new runs replace the old ones; the database is not concerned.

**The files of before are left as they are.** Nothing converts them: the server reads both forms for ever, and the pass of section 13.21 removes the old ones as they reach the number of days kept. So the folder's size goes down over those days, not on the day of the upgrade.

**Telling the two forms apart.** A file's first six bytes say which it is, and nothing else of it can be read without the key:

```bash
sudo head -c 6 /opt/OSCAR/.../data/artifacts/<run id>/.bru_results.json
# "OSCARZ": compressed, then encrypted (stored by 1.11.685 or later)
# "OSCAR1": encrypted as it is (stored before, or a report that compression
#           does not make smaller, such as a report of a few bytes)
```

The data files of the companies and the other encrypted files are written as before (`OSCAR1`): only a run's report files are compressed.

**What the limits count.** The limits on what a run may leave (100 MB a file; 50 files and 200 MB a run for a run in a pod of its own) are on the reports as the run wrote them, as before, not on what they take on the disk. The same for `oscar_run_results_bytes` in `/metrics`.

**The server's thread.** Compressing and reading back are done in the process's thread pool, not on the server's thread. Measured on the 100 runs above, on a development machine: the thread is held as long as before while a run's files are written and its results stored (10.9 ms a run before, 10.8 after, 7 of them the storing of the checks, which is unchanged), and the archive of a batch's reports takes a quarter of the thread's time it took, since it puts a compressed report in as it is stored.

**A file that cannot be read.** A compressed file that was cut, changed where it is kept, or that is not the report that was stored is refused and answered as any report file that cannot be read: the report link answers an error, the batch's ZIP leaves that report out, a comparison says the results cannot be read. The server never gives the bytes of such a file.

**Copying, backing up, restoring.** The scripts copy files as they are and need nothing new: `oscar-backup.sh`, `oscar-restore.sh`, `kubernetes/oscar-data.sh`. `encrypt-existing-artifacts.sh` leaves a compressed report as it is, like any file already encrypted. A backup restored on a server of 1.11.685 or later reads whatever form its files have.

**Going back to an earlier server version.** A server before 1.11.685 does not know the compressed form. If you go back to one, the report files of the runs stored since the upgrade cannot be read there: such a report opened or downloaded, alone or in a batch's ZIP, is given as it is stored, which is encrypted bytes and not the report, and a comparison of such a run answers that its results cannot be read. Nothing is lost. The files are intact, and the runs, their checks with their failure texts, their warnings, their requests and their log are in the database, which this version does not change: the pages and the reports that read them say the same. The reports open again once the server is at 1.11.685 or later. The runs stored before the upgrade, and those the earlier version stores after you went back, are read by both.

### 13.23 How long the logs are kept (#1727)

Loki keeps a log line one year, counted from the line's own time, and removes what is older. Until #1727 it removed nothing, on the disk a Docker host shares with OSCAR's database; #1727 set 30 days, and #1754 one year: on a production server the logs of seven and a half months took 50 MB, and a fault found weeks later is read in them. The period is one line of `OSCAR_Deploy/loki/loki-config.yaml`, the file a Docker host and a cluster both read:

```yaml
limits_config:
  retention_period: 1y
```

**What this covers.** The containers' logs: the server's, the runner's and the monitoring's, which *OSCAR · Logs* and the log panel of *OSCAR · Overview* read. Not the database, not a run's results or its own output (13.21), not Prometheus's figures (15 days, its own setting).

**The copy of the audit lines is among them.** The server writes each line of the audit log in its log too (13.14), and that copy is kept one year like the rest. The audit log itself is in the database and is kept without a limit, with the backups. If the copy must stay longer, give the logs a longer period.

**Another period.** Change that line: 24 hours at least, in hours, days or years (`2160h`, `90d`, `1y`; Loki counts a year as 365 days); `0` keeps everything. Then make Loki's container again (below). A shorter period removes the older lines at the compactor's next pass; a longer one brings back nothing already removed. The file is the checkout's: changed on the server only, the daily check reports the checkout as differing (13.15). For a period that lasts, change the line in the repository the server is deployed from.

**One search covers 30 days and one hour at most.** This is Loki's own limit on a search (`max_query_length`), which the file leaves as it is, whatever the period. An older line is found by moving the dates of the search, in *OSCAR · Logs* as anywhere else: the year is kept, and read a month at a time.

**At the release that brings this, or another period**, as the deploy user. A promotion does not do it: it makes `oscar` and `oscar-runner` again and leaves the monitoring as it runs. Loki and Alloy read their files when they start:

```bash
cd /opt/OSCAR/OSCAR_Deploy
FILES=$(sudo docker inspect oscar --format '{{index .Config.Labels "com.docker.compose.project.config_files"}}')
C="docker compose $(printf -- '-f %s ' ${FILES//,/ })"
sudo $C up -d --no-deps --force-recreate loki alloy
```

Loki's volume stays, with every log it holds. While Loki is away, Alloy keeps where it was in each file, and sends the lines written meanwhile once Loki answers.

**What happens then:**

- **Ten minutes after Loki's start**, its compactor makes a first pass and takes out of the index, at once, everything older than one year. A server whose logs are younger loses nothing. A server that ran with the 30 days of #1727 has already lost what was older than 30 days: a longer period brings nothing back.
- **Two hours later** their files leave the disk: this is when the room comes back. Nothing brings them back.
- Then a pass every quarter of an hour: each takes out what has become older than one year.
- For a while after a pass, a query for a time that was taken out may still be answered, from what Loki holds in memory: 20 minutes in a trial.

**To check**, ten minutes after the start for the second line, two hours later for the third:

```bash
curl -s http://127.0.0.1:3100/config | grep -E '^ *(retention_enabled|retention_period|deletion_mode):'
curl -s http://127.0.0.1:3100/metrics | grep '^loki_compactor_apply_retention_last_successful_run_timestamp_seconds'
sudo du -sh "$(sudo docker volume inspect -f '{{.Mountpoint}}' "$(sudo docker volume ls -q --filter label=com.docker.compose.volume=loki-data)")"
```

- The first prints `retention_enabled: true`, `deletion_mode: disabled` and `retention_period: 1y` (and a `retention_period: 0s`, which is another setting's own and is not in use). Without them, Loki still runs with its earlier file: its container was not made again. With `retention_period: 30d`, it runs with the file of #1727: the checkout is at a release before #1754.
- The second prints nothing until the first pass, then the time of the last pass (seconds since 1970: `date -d @<the number without its decimals>`).
- The third is the room Loki's logs take on the disk.

Done this way on production on 2026-12-28, at release 2026.737: Loki and Alloy were made again with the command above, the first check printed the three values, and the second the time of a first pass. With seven and a half months of logs, nothing was older than one year.

**No deletion on request.** With the removal by age on, Loki would also accept a request to delete logs (`/loki/api/v1/delete`) from whoever reaches it, and Loki has no sign-in of its own: reaching it takes an account on the machine, or the right to edit an alert's contact point in Grafana. The file refuses it (`deletion_mode: disabled`): a request is answered 403, and logs leave by their age only. The price is in Loki's own log: Loki 3.7 writes an error and a warning at every query it answers, both saying `deletion is not available for this tenant`. Nothing has failed. Alloy leaves those two lines out of what it sends to Loki, so the dashboards do not show them and Loki does not store them; `docker logs oscar-loki` does, within the size Docker keeps for a container (13.8).

**On a cluster** the same file is in a ConfigMap. Apply the monitoring again, then restart Loki, which reads its file at its start:

```bash
sudo kubectl apply -k OSCAR_Deploy/kubernetes/monitoring/stack     # or the folder you apply: monitoring/site
sudo kubectl -n monitoring rollout restart statefulset/loki
```

The cluster's Alloy reads the pods of the namespace `oscar` only: Loki's two lines stay in its own pod's log.

### 13.24 What the server runs on, and the open-source components it carries (server 1.11.687, #1757)

*Admin → Server Config*, card *Server Information*. Until server 1.11.687 the card showed *Version 1.0.0*, a value written when the page was made and never changed, and *Platform linux*.

**The figures.**

| Figure | What it is |
|---|---|
| OSCAR server | The server's own version, the one a release lists. |
| Release | The release of `compatibility.json` that lists this server with this collection. *not listed* when none does. |
| Collection | The version of the collection the next run uses. |
| Node.js, SQLite | What runs the server and what holds its data. SQLite is the one Node carries. |
| Bruno CLI | The version of the engine that runs every test, read from where its command leads. *unknown* when the command is a bare name, as on a development machine. |
| Uptime | Since the server's last start. |

**The lines under them.**

- **System**: the name, the kernel and the architecture of the system the server runs on. **In a container this is the image's system, not the machine's.** A Docker host's own system, its Docker and its proxy are not visible from the server: read them on the host (`lsb_release -a`, `docker version`, `nginx -v`). The kernel is the machine's, since a container has none of its own.
- **Deployment**: Docker host or Kubernetes, and where a run's processes start (`RUN_ISOLATION`).
- **Database**: the migration it is at and the size of its file, without its write-ahead log.
- **OpenSSL**: the one Node carries.
- **Image**: the digest the deployment names (`OSCAR_IMAGE_DIGEST` on a Docker host), which is the image the release built. *not named by this deployment* elsewhere.
- A warning when the server and the collection are not a pair `compatibility.json` lists.

**The open-source components.** The button *Open-source components* opens a panel. The list is asked of the server only then. Five groups, each folded, with its number of components and its licences counted:

| Group | Read from |
|---|---|
| OSCAR server: npm packages | What npm installed for the server, without what only development needs |
| Bruno CLI: npm packages | The same list in Bruno's own folder |
| Node.js and what it carries | Node's own account of its parts (V8, OpenSSL, SQLite, zlib and the others) |
| Pages: vendored script | The notice of the script kept under `public/vendor/` |
| System packages of the image | The system's own list (`dpkg`) |

- Each line is the name, the version and the licence the component states for itself. Node's parts and the system's packages state no licence there: the line says *not stated*.
- The search keeps the lines whose name, version or licence holds the text typed.
- *Download (.xlsx)* gives the same list as a workbook: a sheet of the components, a sheet of the licences counted. It is what to hand to an auditor, and what to search when a security advisory names a component. The download writes a line in the audit log, as every export does (13.17: `components_downloaded`); opening the panel writes none.
- The list is what is installed in the running image, not what a file of the repository asks for: after an upgrade it is the new image's.
- **Administrators only**, as the rest of the page: a list of exact versions is not for everyone. Reading it changes nothing and names no path of the server.
- A group that says *its list was not found here* has no line: on a development machine Bruno's command may be a bare name or lead to an installation that keeps no list, and there is no system list outside a Debian image.

On Kubernetes the card and the list are the server pod's. A run pod has an image of its own (`oscar-run`), with the same Bruno.

### 13.25 The sessions opened over SSH on the host (#1818)

On a Docker host, each session opened over SSH ends in an e-mail to the recipients of the alerts: which account, which key, from which address, when. Your own sessions too: an e-mail for a session nobody opened is the one that matters, and it is seen only if each session has one.

It is the machine's own, like the daily check (13.15): a script of root's, run every minute by a systemd timer. It reads, in the host's journal, the lines sshd itself writes when it accepts a session, and leaves the sessions a person opened in `data/ssh-sessions.json`. The server reads that file, a rule of Prometheus makes one alert a session, and Alertmanager sends its e-mail: the chain that sends every other alert, and no other sender on the host. No page and no route installs it, stops it or changes what it reads. It is not installed by a release: you install it, once per host.

**Nothing of it is where a session is opened.** No file of sshd or of PAM is changed, and no program is started by a login: a session opens the same whether the reading is installed, stopped or broken. What it costs is a delay: a session is read within a minute, and its e-mail follows within about three.

**What the e-mail says.** Its subject is `[OSCAR] SSH session opened: <account> from <address>`. Its text gives the account, how it signed in (`publickey`, or another way where the host allows one), the key by its form and fingerprint (`ED25519 SHA256:…`, as `ssh-keygen -lf` prints it for a public key) with the name its line has in the account's authorized keys, the address the session came from, and when it was opened (UTC). One e-mail a session, and none when the alert ends. Where a value read in the journal has not the form of its kind, the e-mail says `unread` in its place and is sent all the same.

**A session of a promotion sends no e-mail.** A promotion opens a session with the deploy key (*OSCAR - Server Hardening*, 3.6), at each release and each refresh of the collection: an e-mail for each would bury the others. Such a session is told apart by its key, never by its account or its address: it is a promotion's when every line of the account's authorized keys that holds that key gives it the one command `/usr/local/sbin/oscar-refresh-collection`, closes forwarding (`restrict` or `no-port-forwarding`: a session that only forwards a port runs no command), and holds beside them only options that narrow a session (`no-pty`, `no-agent-forwarding`, `no-X11-forwarding`, `no-user-rc`, `from=`, `expiry-time=`). With any other option, another command, forwarding left open, or a key that cannot be found in the account's files, the session is a person's and has its e-mail. The files are those sshd itself names for that account (`sudo sshd -T -C user=<account>`, its `authorizedkeysfile`), and a session signed in with a certificate is always a person's. A key's line says what a session may do when the session opens: the files count as they were then. A session opened before the last change of one of them is a person's, so a promotion that runs in the minute you edit the file has its e-mail; and where an account's files hold more than is read (256 KB a file, 500 lines in all), none of its keys is read as the deploy key. Sessions of a promotion are listed on the host (`show`, below) and counted on the Admin Dashboard, in one line.

**Before installing: what is there** (reads only).

```bash
OSCAR_DIR=/opt/OSCAR
systemctl list-timers 'oscar-*' --no-pager
sudo sshd -T | grep -i -E '^(loglevel|authorizedkeysfile) '
sudo journalctl _UID=0 _COMM=sshd _COMM=sshd-session --since '1 day ago' --no-pager -o short-iso | grep ' Accepted ' | tail -n 5
sudo fail2ban-client status sshd
```

The third line shows the sessions of the last day as the script will read them, yours among them; `loglevel` is `INFO` unless it was changed (at `QUIET`, `FATAL` or `ERROR` sshd writes no such line, and the check says so). The last line is fail2ban's own account of its `sshd` jail (*OSCAR - Server Hardening*, 3.5).

**Installing it**, once per host, after the release that carries it is in service. Each line can be run again.

```bash
OSCAR_DIR=/opt/OSCAR
sudo "$OSCAR_DIR/OSCAR_Deploy/scripts/oscar-ssh-sessions.sh" install
sudo "$OSCAR_DIR/OSCAR_Deploy/scripts/oscar-host-check-schedule.sh" install
docker exec oscar-prometheus kill -HUP 1
```

The first copies the script to `/usr/local/sbin/oscar-ssh-sessions`, installs the timer `oscar-ssh-sessions.timer` and makes a first pass, which reads the last quarter of an hour of the journal: the session you install it from is among what it reads, and it says so (`this host's journal is read: 1 session(s) listed`). The second installs the daily check again, so that it has its two new lines and compares the installed copy of this script with the checkout's. The third has Prometheus read the rules of the release (a promotion does not make the monitoring again: 13.8). Alertmanager needs nothing: the server writes its file at its start, with the route of these e-mails.

**The proof.** Open one more session, from another terminal, and wait for its e-mail. Then, on the host:

```bash
sudo /usr/local/sbin/oscar-ssh-sessions show
sudo /usr/local/sbin/oscar-host-check
```

`show` lists the sessions read in the last 30 days, each with its kind (`person` or `promotion`), its account, its address and its key. The check prints its eleven lines: `sessions` and `fail2ban` read `ok`. After the next promotion, `show` lists its session as `promotion`; if it says `person`, the deploy key's line is not the one of *OSCAR - Server Hardening*, 3.6, and the e-mail you received for it said so first.

**Reading it, and removing it.**

```bash
OSCAR_DIR=/opt/OSCAR
sudo /usr/local/sbin/oscar-ssh-sessions show
systemctl status oscar-ssh-sessions.timer --no-pager
sudo journalctl -t oscar-ssh-sessions -n 20 --no-pager
sudo "$OSCAR_DIR/OSCAR_Deploy/scripts/oscar-ssh-sessions.sh" remove
```

A pass writes a line in the journal only when it read a session or could not end. `remove` takes out the timer, the host's own list, the file the server reads and the installed copy; the line `sessions` of the daily check then says that the reading is not installed.

**The line `sessions` of the daily check** says one of:

| The line says | What it means | What to do |
|---|---|---|
| ok | The timer is active, its last pass ended well less than ten minutes ago, and the file the server reads is there. | Nothing. |
| differs, `telling_not_installed` | The reading is not installed on this host: no e-mail says that a session was opened. | Install it (above). A host that is not to have it names the line in `OSCAR_HOST_CHECK_SKIP` (13.15): it is then shown as left out. |
| differs, `timer_not_active` | The timer is stopped. | `sudo systemctl enable --now oscar-ssh-sessions.timer`, or install it again. |
| differs, `sshd_not_logging` | sshd's `LogLevel` is below `INFO`: it writes no line for a session it accepts, so none can be read. | Put `LogLevel INFO` back in sshd's settings (its default), `sudo sshd -t`, then reload sshd. |
| differs, `no_pass_lately` | No pass ended in the last ten minutes, though the timer is active. | `sudo journalctl -t oscar-ssh-sessions -n 20 --no-pager` and `systemctl status oscar-ssh-sessions.service`. |
| differs, `result_not_written` | The last pass could not write `data/ssh-sessions.json`: the server's container is not there, or its data folder could not be written. | Is `oscar` running? Where the container has another name or the folder is elsewhere, set `OSCAR_CONTAINER` or `OSCAR_DATA_DIR` in `/etc/default/oscar-host-check` (13.15). |
| differs, `no_alertmanager` | The sessions are read, and this host has no Alertmanager to send their e-mail. | Install the monitoring (section 14), or remove the reading. |
| unknown, `journal_not_read` | `journalctl` did not answer the last pass. | `sudo journalctl _COMM=sshd -n 3 --no-pager` says why. |
| unknown, `sessions_not_read` | The script did not say how it is: it was not run as root, sshd did not give its settings, or its own notes could not be read. | `sudo /usr/local/sbin/oscar-ssh-sessions check` prints the line. |

**The line `fail2ban` of the daily check** says that fail2ban is in service with its `sshd` jail (*OSCAR - Server Hardening*, 3.5):

| The line says | What it means | What to do |
|---|---|---|
| ok | `fail2ban-client status sshd` answered with the jail's counts. | Nothing. |
| differs, `fail2ban_not_installed` | The command is not on this host. | *OSCAR - Server Hardening*, 3.5. |
| differs, `fail2ban_not_running` | fail2ban is installed and does not answer. | `sudo systemctl enable --now fail2ban`, then `sudo journalctl -u fail2ban -n 20 --no-pager`. |
| differs, `no_sshd_jail` | fail2ban runs without a jail named `sshd`. | Enable it: `[sshd]` with `enabled = true` in `/etc/fail2ban/jail.local`, then `sudo systemctl restart fail2ban`. |
| unknown, `fail2ban_not_read` | fail2ban answered something the check does not read. | `sudo fail2ban-client status sshd`. |

**Refused attempts send no e-mail**, neither one nor a series of them: on a machine that answers on port 22 they come all day, and fail2ban's jail is what answers them. The daily check carries a figure instead: the attempts fail2ban's `sshd` jail counted as failed and the addresses it banned since the check's last pass (since fail2ban's last start, when it was started again in between). The Admin Dashboard shows it on the card *This host*, with the sessions of a person and those of a promotion over the same time. Prometheus has the two counts too (`oscar_host_ssh_attempts_refused`, `oscar_host_ssh_addresses_banned`, with `oscar_host_ssh_attempts_counted` at 1 while they are a count), for a panel of your own; no rule reads them. Never an address: those stay in fail2ban's own log on the host (`sudo fail2ban-client status sshd`).

**The alerts** (14.2). `OscarHostSshSessionOpened` is the session's e-mail: it has its own route, is sent once, and is not repeated. `OscarHostSshSessionsNotRead` (warning) fires when the file has not been written for a quarter of an hour: the timer is stopped, the journal cannot be read, or the data folder cannot be written. Until it is put right no session is told.

**When an e-mail names a session you did not open.** Act the same hour.

1. On the host, `sudo /usr/local/sbin/oscar-ssh-sessions show`, then `who` and `last -n 20`: is the session still open, and what else was opened from that address?
2. Whose key is it? The e-mail gives its fingerprint and its name; `sudo ssh-keygen -lf /home/<account>/.ssh/authorized_keys` lists the fingerprints of an account's keys.
3. A key nobody answers for: take its line out of the account's authorized keys, end the session (`sudo pkill -KILL -t pts/<n>`, the terminal `who` names), then follow *OSCAR - Security Operations Policy*, § 5.6 (what the machine holds is treated as read: the encryption key, the session secret, the mail key, the deploy key).
4. Read the journal of that time: `sudo journalctl --since '<time>' --until '<time>' --no-pager`.

**Limits.**

- The e-mail comes after the session opened: it tells, it does not refuse. What refuses is the host's own set-up: keys only, the firewall, fail2ban (*OSCAR - Server Hardening*).
- A session is read within a minute. With the server or the monitoring stopped at that time, its e-mail is sent when they are back, for up to six hours after the session was read; past that it is listed on the host only.
- The reading and its list are files of the machine they describe, in root's hands like the rest of it. When the file stops being written, `OscarHostSshSessionsNotRead` says so within twenty minutes, and the daily check's line the next morning.
- Only what sshd accepts is a session here: a console of the hosting account, or a command run through Docker, is not.
- The last 50 sessions of a person are told at a time; the host's own list keeps 2,000 sessions, for 30 days.
- Two sessions of one account, with one key, from one address, opened in the same second, are one e-mail; the host's list holds both.
- The simulator's host has no such reading (*OSCAR - OSDM Simulator*), and on a cluster the nodes are the cluster operator's (*OSCAR - Kubernetes and OpenShift Deployment Guide*).

## 14. Operational Monitoring & Alerting (v1.8)

OSCAR ships a self-healing + paging stack so production incidents get caught and (where possible) fixed before an admin notices.

### 14.1 What's wired up

| Layer | Component | Behaviour |
|---|---|---|
| **Health probe** | Docker `healthcheck` on the `oscar` container | Hits `GET /health` every 30 s. Three failures in a row → container marked `unhealthy`. |
| **Auto-restart** | `oscar-autoheal`, a systemd timer of the host (#1434) | Every 30 s, any container labelled `autoheal=true` that goes unhealthy is restarted (13.8). No container holds the Docker socket. No human action needed for transient hangs. |
| **Metrics** | `prom/prometheus` (existing since v1.5) | Scrapes `/metrics` every 15 s. Evaluates the alert rules in `prometheus/alerts/oscar-alerts.yml`. |
| **Routing + email** | `prom/alertmanager` (new in v1.8) | Receives firing alerts, dedupes, groups, and emails the OSCAR admin distribution list. Re-pages criticals every 1 h until acknowledged, warnings every 4 h. |
| **Logs** | Loki (since v1.7) + Alloy (#1698; Promtail until then) | Centralised log aggregation — query via Grafana to triage what an alert actually meant. Alloy reads the containers' log files (13.8, 13.20). |
| **The alert chain** | Prometheus reads Alertmanager, Loki and Alloy too (server 1.11.657, #1655; Alloy since #1698) | Alerts when an alert e-mail is not delivered, when Prometheus cannot hand its alerts to Alertmanager, when Alertmanager did not load its configuration, when a rule cannot be evaluated, and when Alertmanager, Loki or Alloy stops answering. A weekly test e-mail says that the whole chain works (14.8). |

### 14.2 The default alert rules

| Alert | Severity | Fires when | Typical fix |
|---|---|---|---|
| `OscarServerDown` | critical | `/metrics` unscrapeable for 2 min | The host's `oscar-autoheal` timer usually restarts it within 60 s (`journalctl -t oscar-autoheal`). If it didn't, `docker ps` + `docker logs oscar`. |
| `OscarRestartLoop` | critical | >3 container restarts in 10 min | Persistent boot-time failure — DB corruption, full disk, broken migration, missing env var. Stop the restarts first (`sudo systemctl stop oscar-autoheal.timer`), debug, fix, restart, then `sudo systemctl start oscar-autoheal.timer`. |
| `OscarQueueStuck` | warning | `oscar_queue_depth > 0` AND no run ended in 10 min, for 5 min (could not fire before #1286) | Hung Bruno child: restart the OSCAR container, which kills zombie children. A campaign of long scenarios (expiry probes) holding every slot for over 10 min sets it off too: check the Dashboard before restarting. |
| `OscarRunFailureRateHigh` | warning | >50 % of runs FAILED over 15 min, for 10 min, the runs of the registered simulator left out (#1827; before #1286, 100 % from a single failure) | Vendor outage, expired OAuth credentials, or a bad collection update. A run is the simulator's when its company or provider has an OSDM endpoint that is an address of the simulator registered on this server: a campaign of deliberately wrong `SIM_WRONG_…` scenarios no longer fires it (before 1.11.719 it counted their failures too). It does not say that the simulator itself is out: *Production smoke · OSCAR API* does, every morning and after each promotion. |
| `OscarSmtpDegraded` | warning | Any SMTP failure in last 10 min | Read the mail settings in use on the Server Config tab (they are set in the server's environment). Use **Send test email** to reproduce. |
| `OscarLoginAttackBurst` | warning | >50 failed logins in 5 min | Possible brute force / credential stuffing. Check Server Activity for source IP, block at firewall. Each address under attack is locked after ten wrong passwords (13.6): `login_locked` lines in the authentication log name them. |
| `OscarHighMemory` | warning | RSS >1 GB for 15 min | Likely a leak. Snapshot heap before restarting if you want to investigate. |
| `OscarEventLoopLag` | warning | p99 lag >200 ms for 10 min (could not fire before server 1.11.502, #1205) | Heavy synchronous work: many runs at once, or a giant report-builder query. Grafana → *OSCAR · Overview* → row *OSCAR's thread* says which; lower *Max Concurrent Runs* if it is the runs. |
| `OscarRunnerMemoryHigh` | warning | With `RUN_ISOLATION=isolated`: the runner container uses more than 85 % of its memory limit, for 5 min | At the limit the runs in progress fail. Lower *Max Concurrent Runs* (about 250 MB a run), or raise `RUNNER_MEMORY_LIMIT` in `.env` and recreate `oscar-runner`. Grafana → *OSCAR · Overview* → *Runner memory against its limit*. |
| `OscarAlertingHeartbeat` | heartbeat | Always; mailed once a week, on Monday between 08:00 and 09:00 UTC | Nothing: it is the weekly test e-mail. A Monday without it is the signal (14.8). |
| `OscarAlertNotificationFailed` | critical | Alertmanager gave up on a notification in the last 15 min | An alert e-mail was not delivered. `docker logs oscar-alertmanager --tail 50`, then the mail server on Server Config (14.8). |
| `OscarAlertmanagerConfigNotLoaded` | warning | Alertmanager refused its configuration file, for 5 min | It goes on with the file it had. Server Config → Alerting gives the reason (14.7, 14.8); an Alertmanager too old for the file: 14.9. |
| `OscarAlertsNotReachingAlertmanager` | critical | Prometheus fails to send alerts to Alertmanager, drops some, or knows no Alertmanager, for 10 min | No alert is mailed. Is `oscar-alertmanager` running? (14.8) |
| `OscarAlertRuleFailing` | warning | A rule fails at each evaluation, for 10 min | Its alerts cannot fire. Prometheus's Rules page shows the error (14.8). |
| `OscarAlertmanagerDown` | critical | Alertmanager unscrapeable for 5 min | No alert is mailed. `docker logs oscar-alertmanager --tail 50` (14.8). |
| `OscarLokiDown` | warning | Loki unscrapeable for 5 min | No new log line is stored. `docker logs oscar-loki --tail 50` (14.8). |
| `OscarAlloyDown` | warning | Alloy unscrapeable for 5 min | No new log line is sent to Loki. `docker logs oscar-alloy --tail 50` (14.8). |
| `OscarAuditTrailBroken` | critical | The last check of the audit trail found a place where it does not hold | A line of the audit log was removed, changed or added outside OSCAR. Admin Dashboard, card *Audit trail*, says where (13.14). |
| `OscarAuditTrailShorter` | critical | The server started again with a trail that ends before the place it had reached in the last 30 min | Expected once after a restore from a backup. At any other time the last lines are gone: ask for a check (13.14). |
| `OscarAuditTrailNotChecked` | warning | No check of the audit trail ended in two days, for 30 min | The check fails or does not end: the server's log says why (*the audit trail could not be checked*). Ask for a check on the Admin Dashboard (13.14). |
| `OscarHostCheckDiffers` | warning | The host's daily check found a line that differs or could not be read, for 10 min | The Admin Dashboard's card *This host* names the lines. Put them right, then run the check by hand so that the alert goes (13.15). |
| `OscarRunDestinationsUnknown` | critical | On a host where the noting is installed, the daily check counted destinations the runs' container connected to that OSCAR does not know, for 10 min | `sudo oscar-run-destinations show` on the host lists them. Look the same day: whose address, which runs. Once explained, take it out and run the check again (13.19). |
| `OscarHostSshSessionOpened` | notice | A session was opened over SSH on the host by a person; one e-mail a session, by a route of its own, and none when it ends | Yours: nothing. One nobody opened: the same hour, whose key, what else from that address, then take the key out (13.25). |
| `OscarHostSshSessionsNotRead` | warning | On a host where the reading is installed, its file has not been written for a quarter of an hour, for 5 min | No session is told meanwhile. `systemctl status oscar-ssh-sessions.timer`, `journalctl -t oscar-ssh-sessions` (13.25). |
| `OscarHostCheckNotRun` | warning | No result of the host's daily check in two days, for 1 h | The check is not installed on this host, its timer is stopped, or its result was removed: `oscar-host-check-schedule.sh status`, then `install` (13.15). |
| `OscarCollectionDiffers` | critical | The collection the runs start has files that are not the release's, or cannot be read, for 2 min; or a run started so in the last 30 min | A run's log names the files. Keep what was found, put the published collection back, list the runs concerned (13.16). |
| `OscarCollectionOtherVersion` | warning | The collection is another version than the one the server's release published, for 15 min | Expected after a collection moved by hand to another release: promote that release. Otherwise as for a collection that differs (13.16). |

Rule definitions live in `OSCAR_Deploy/prometheus/alerts/oscar-alerts.yml`. Edit, then `docker exec oscar-prometheus kill -HUP 1` to reload without restart.

### 14.3 First-time setup (one-shot per VPS)

**Since v1.9.0 the alerting recipient list is managed from the Server Config
tab in OSCAR**, and Alertmanager's file is written from there. The mail
server itself is set in the server's environment (section 7, "SMTP").

**A new installation needs no step on the machine for that file** (from
server 1.11.655, #1649). The volume the two containers share is the
server's to write, whichever of the two Docker creates first, and Alertmanager
only reads it. The server writes the file at each start: the one made from
these settings once a mail server and a recipient are set; until then, and
only where no file is yet, one that sends nothing, so that Alertmanager
starts. A file that is there is never replaced by the one that sends nothing.
An installation made with an earlier version may need one step: 14.7.

After you `git pull` v1.9.0 on the VPS:

```bash
cd /opt/OSCAR/OSCAR_Deploy

# 1. Bring the stack up (alertmanager + a shared `alertmanager-config`
#    volume between OSCAR and Alertmanager). Force-recreate oscar + alertmanager
#    so they pick up the new mount.
sudo docker compose \
     -f docker-compose.yml \
     -f docker-compose.metrics.yml \
     up -d --force-recreate oscar alertmanager prometheus

# 2. Verify the containers.
docker ps --format 'table {{.Names}}\t{{.Status}}'
#    └── oscar should show "(healthy)" after ~30 s
curl -s http://127.0.0.1:9093/api/v2/status | head -20
#    └── alertmanager should respond. On a new volume it starts once the
#        server has written its file: Docker starts it again by itself, give
#        it a minute.
```

**Then in the OSCAR web UI:**

1. Log in as administrator → **Server Config tab**
2. Under **SMTP / Email Settings** — check that the page shows your mail server (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_FROM`; the password masked). It is set in the server's environment, not here: section 7, "SMTP".
3. Click **Send test email** to confirm SMTP is healthy end-to-end (uses these credentials → if you get the test email, alerts will work too).
4. Under **Alerting** — fill in `ALERT_RECIPIENTS` (comma-separated admin emails) and accept the default `1h` / `4h` re-page intervals. Click *Save*.
5. Click **⚡ Apply alerting config to Alertmanager**. The button generates `alertmanager.yml` from the same SMTP credentials you set above, writes it to the shared docker volume, hot-reloads Alertmanager, and surfaces the verbatim result inline.
   On Kubernetes (from server 1.11.495) the page shows no button but the commands that make Alertmanager's Secret from these values, to run on the machine: guide *OSCAR - k3s on one VPS*, section 8a, step 1.
6. Read the line at the top of the **Alerting** section: it says which file Alertmanager reads. *The file Alertmanager reads is the one OSCAR wrote from these settings* is the state to reach. Any other state is a warning that says why alerts are not sent from these settings, and what to do: 14.7.
7. Send the test alert of 14.4.

**Legacy cleanup (optional):** the v1.8.x host file
`/opt/OSCAR/OSCAR_Deploy/alertmanager/alertmanager.yml` is no longer
mounted or used. Safe to delete after the rollover.

### 14.4 Verifying the email path

The fastest end-to-end test is to manually fire a synthetic alert:

```bash
# Fire a fake critical alert — should email admins within ~1 min.
curl -XPOST http://127.0.0.1:9093/api/v2/alerts -H 'Content-Type: application/json' -d '[{
  "labels": { "alertname": "OscarTestAlert", "severity": "critical" },
  "annotations": { "summary": "Synthetic test alert — please ignore" }
}]'
```

Within ~30 s the alert appears in `https://oscar.uic.org/prometheus/alerts` (state: firing → wait for grouping window) → admin inbox.

If no email arrives:

0. Server Config → **Alerting**: the line at the top of the section says which file Alertmanager reads (14.7). Alerts go to the recipients only from the file OSCAR wrote from these settings.
1. `docker logs oscar-alertmanager --tail 50` — SMTP errors appear verbatim here.
2. Wrong recipient list? Edit `alertmanager.yml`, `docker exec oscar-alertmanager kill -HUP 1`, replay the curl.
3. SMTP working in OSCAR (test email succeeds) but not in Alertmanager? Different config files — Alertmanager has its own copy of credentials in its yml; they don't share with OSCAR's Server Config DB.

### 14.5 Silencing alerts during planned maintenance

```bash
# 4-hour silence for any alert matching alertname=OscarServerDown.
docker exec oscar-alertmanager amtool silence add \
    alertname=OscarServerDown \
    --duration=4h \
    --comment "Planned upgrade — PHE 2026-05-10" \
    --author "patrick.heuguet@trackonpath.com"

# List active silences
docker exec oscar-alertmanager amtool silence query

# Remove a silence by ID
docker exec oscar-alertmanager amtool silence expire <silence-id>
```

Or use the silences UI inside Grafana → Alerting → Silences.

### 14.6 Keeping the admin recipient list in sync

**Since v1.9.0** — edit `ALERT_RECIPIENTS` directly in the Server Config tab,
click *Save*, click *Apply alerting config*. Done in 10 seconds, audit-logged,
no VPS access needed. Two complementary patterns:

- **Distribution list** (lowest maintenance) — set `ALERT_RECIPIENTS` to a single
  list like `oscar-admins@uic.org` and manage membership in your mail provider.
- **Explicit list** — comma- or newline-separated emails. Add / remove members
  from the UI. Each save is audit-logged so the trail of who-added-whom is
  recoverable.

### 14.7 The file Alertmanager reads: its state, and a write that is refused (#1649)

On a Docker host, the **Alerting** section of Server Config starts with one
line that says which file Alertmanager reads. It is a warning whenever alerts
are not sent from the file OSCAR makes from the settings of the page.

| The line says | What it means | What to do |
|---|---|---|
| *The file Alertmanager reads is the one OSCAR wrote from these settings.* | Alerts go to the recipients of the page. | Send the test alert of 14.4. |
| *No alert is sent.* … *the one OSCAR wrote while no mail server or no recipient was set* | At its start the server found no file and nothing to make one from: it wrote one that sends nothing, so that Alertmanager starts. | Set the mail server (section 7, "SMTP") and at least one recipient, save, then **Apply alerting config**. |
| *The file Alertmanager reads was not written by OSCAR.* | Another file is in the volume: the one Alertmanager's image comes with, or one edited by hand. Alerts are not sent from the settings of the page. | **Apply alerting config** replaces it with OSCAR's. When the line adds that the server's user cannot write it: the step below. |
| *Alertmanager has no file from OSCAR.* | The volume holds no file. | **Apply alerting config**. When the write is refused: the step below. |
| *OSCAR cannot read the file Alertmanager reads.* | The file's rights keep the server's user from reading it. | The step below. |
| *This server shares no file with Alertmanager.* | The server was created without the monitoring stack's compose file. | With the monitoring stack, create it again naming both files: *installation-guide*, section 3. |

Two additions come with any of these lines when they apply:

- ***The server's user cannot write it***: a change of the settings does not
  reach Alertmanager until the step below is done.
- ***The last write or reload failed***, with the time and the reason the
  server met: the system's refusal of the write, or Alertmanager's answer to
  the reload, with the file's path. OSCAR puts no password in it. After a
  start of the whole machine it may show for a
  minute or two, while Alertmanager is not up yet: the server asks it again by
  itself. The server's log holds the same reason
  (`docker logs oscar 2>&1 | grep -i alertmanager`).

**An installation made before server 1.11.655: one step on the machine, when
the line says the server's user cannot write the file.** The volume's folder
then belongs to another user than the server's (uid 1000), and so does the
file in it: the server cannot write there, and **Apply alerting config**
answers `Could not write /etc/oscar-managed/alertmanager.yml: EACCES:
permission denied`. Give the folder and the file to the server's user, and to
group 65534, Alertmanager's, which reads them:

```bash
DIR=$(sudo docker inspect oscar --format '{{range .Mounts}}{{if eq .Destination "/etc/oscar-managed"}}{{.Source}}{{end}}{{end}}')
echo "$DIR"     # /var/lib/docker/volumes/oscar_deploy_alertmanager-config/_data
sudo ls -ln "$DIR"
sudo chown 1000:65534 "$DIR" "$DIR/alertmanager.yml"
```

`echo` shows nothing when the server has no such volume (the last row of the
table). When the folder holds no `alertmanager.yml`, name the folder alone
in the last line.

Then, in Server Config, click **Apply alerting config**. No container is
created again and nothing restarts.

**Check:** load Server Config again. The line reads *The file Alertmanager
reads is the one OSCAR wrote from these settings*, with no warning. Then send
the test alert of 14.4: it reaches the recipients.

Nothing else changes for such an installation: Alertmanager reads the file
its volume holds, as before, and now mounts the volume read-only.

### 14.8 The alert chain and the weekly test e-mail (#1655)

An alert reaches a mailbox by a chain: Prometheus evaluates the rules and
hands each firing alert to Alertmanager, and Alertmanager mails it through
the mail server. Loki and Alloy stand beside it: they keep the logs an
alert is read with. From server 1.11.657, on a Docker host with the
monitoring stack:

- **Prometheus reads Alertmanager, Loki and Alloy too** (jobs
  `alertmanager`, `loki` and `alloy` of `prometheus/prometheus.yml`, next
  to `oscar-server`, `osdm-simulator` and `prometheus`).
- **Seven alerts watch the chain** (group `oscar.alert-chain` of
  `prometheus/alerts/oscar-alerts.yml`): the table below.
- **A weekly test e-mail** goes to the alert recipients by the path every
  alert takes, and says that OSCAR's alerting works.

The existing alerts, their recipients and their repeat intervals are as
before.

**These alerts travel by the chain they watch.** While the mail server
refuses e-mails, the alert that says so is not delivered either. Each of
them shows on Prometheus's Alerts page (`https://<your host>/prometheus/alerts`)
whatever happens to its e-mail, and is mailed once the chain works again. The
weekly test e-mail is the one sign that needs no page to be opened: a Monday
without it says that something on the way is broken.

| Alert | What it means | What to do |
|---|---|---|
| `OscarAlertNotificationFailed` (critical) | In the last 15 minutes Alertmanager gave up on at least one notification: the mail server refused it or did not answer. Alerts may not have reached the recipients. | `docker logs oscar-alertmanager --tail 50` gives the mail server's answer. On the Server Config tab, check the mail server with **Send test email**, read the line at the top of **Alerting** (14.7), then **Apply alerting config** and send the test alert of 14.4. The alert ends 15 minutes after the last failure. |
| `OscarAlertmanagerConfigNotLoaded` (warning) | For 5 minutes: Alertmanager refused the last configuration file it was asked to read, and goes on with the one it had. A change of the mail server, of the recipients or of the repeat intervals is not in use. | The **Alerting** section of Server Config shows the reason Alertmanager gave (14.7); `docker logs oscar-alertmanager --tail 50` has it too. Correct the value it names (a repeat interval is written like `1h` or `30m`), save, then **Apply alerting config**. When the reason says that Alertmanager is earlier than 0.31.0: 14.9. |
| `OscarAlertsNotReachingAlertmanager` (critical) | For 10 minutes: Prometheus fails to send its alerts to Alertmanager, drops some, or knows no Alertmanager to send them to. No alert is mailed meanwhile. | Is Alertmanager running? `docker ps --filter name=oscar-alertmanager`, `docker logs oscar-alertmanager --tail 50`, `docker logs oscar-prometheus --tail 50`. `prometheus/prometheus.yml` names it under `alerting` (`alertmanager:9093`). |
| `OscarAlertRuleFailing` (warning) | For 10 minutes: a rule of the group the alert names (label `rule_group`: the rule file and the group) fails at each evaluation. The alerts of that rule cannot fire. | Prometheus's Rules page (`https://<your host>/prometheus/rules`) shows the rule and its error. Correct the rule file, then `docker exec oscar-prometheus kill -HUP 1`. |
| `OscarAlertmanagerDown` (critical) | Prometheus has had no answer from Alertmanager for 5 minutes. No alert is mailed while it is down, this one included. | `docker ps -a --filter name=oscar-alertmanager`, `docker logs oscar-alertmanager --tail 50`. Alertmanager does not start without a configuration file it accepts: the **Alerting** section of Server Config says which file it has (14.7). |
| `OscarLokiDown` (warning) | Prometheus has had no answer from Loki for 5 minutes. The containers' logs are not stored meanwhile, and *OSCAR · Logs* shows nothing new. Alerts and metrics go on. | `docker ps -a --filter name=oscar-loki`, `docker logs oscar-loki --tail 50`, `curl -s http://127.0.0.1:3100/ready`. |
| `OscarAlloyDown` (warning) | Prometheus has had no answer from Alloy for 5 minutes. The containers' logs are not sent to Loki meanwhile. Once it runs again, Alloy sends what it missed from the log files Docker keeps. Promtail's alert, `OscarPromtailDown`, until #1698. | `docker ps -a --filter name=oscar-alloy`, `docker logs oscar-alloy --tail 50`. |

A container made again (a move to new images, a restart) is away for less
than these delays, and sets none of them off.

**The weekly test e-mail.**

- **When:** every Monday between 08:00 and 09:00 UTC, usually in the first
  minutes of that hour (09:00 in Paris in winter, 10:00 in summer). Once: no
  second e-mail follows.
- **What it is:** the alert `OscarAlertingHeartbeat`, which always fires.
  Alertmanager holds it all week and mails it inside that hour only, to the
  *Alert Recipients* of Server Config. Its subject is
  `[OSCAR FIRING] OscarAlertingHeartbeat`; its text says that it is the
  weekly test of OSCAR's alerting, not an incident, and that there is nothing
  to do.
- **What it proves:** Prometheus evaluated its rules, handed the alert to
  Alertmanager, Alertmanager read the file OSCAR wrote and the mail server
  delivered the e-mail to that mailbox.
- **Between two Mondays** `OscarAlertingHeartbeat` shows as firing on
  Prometheus's Alerts page. That is its normal state.

**A Monday without it:** alerts may not reach you. In this order:

1. Prometheus's Alerts page, `https://<your host>/prometheus/alerts`.
   `OscarAlertingHeartbeat` must be there, firing. If it is not, Prometheus
   does not have the rules of this release: the step below.
2. On the same page, an alert of the table above that fires says which part
   of the chain is broken: follow its row.
3. Server Config → **Alerting**: the line at the top says which file
   Alertmanager reads (14.7). The weekly e-mail is sent only from the file
   OSCAR wrote from these settings. **Apply alerting config** writes it again.
4. `docker logs oscar-alertmanager --since 26h 2>&1 | tail -50`, read on the
   Monday: the mail server's answer to the e-mail, if it refused it.
5. The mailbox itself: the junk folder, and who is on the list. **Send test
   email** on Server Config and the test alert of 14.4 try the same mail
   server at any moment.

No e-mail is sent either when the machine or the monitoring stack was
stopped during that hour.

**The weekly e-mail arrives every 4 hours instead of once a week:** the file
Alertmanager reads was written before server 1.11.657 and has no weekly
window, so the alert takes the path of the warnings. Server Config →
**Alerting** → **Apply alerting config** writes the file of this version. When
the write is refused: 14.7.

**An installation made before server 1.11.657: one step on the machine, once
the release is in service.** The server writes Alertmanager's file at its
own start, so the weekly window is in place as soon as the release runs.
Prometheus reads its configuration and its rules when it starts: restart it,
with the compose files the `oscar` container was made from. Its figures are
kept (they are on its volume), and it is away for a few seconds.

```bash
cd /opt/OSCAR/OSCAR_Deploy
FILES=$(sudo docker inspect oscar --format '{{index .Config.Labels "com.docker.compose.project.config_files"}}')
C="docker compose $(printf -- '-f %s ' ${FILES//,/ })"
sudo $C restart prometheus
```

**Check**, a minute later:

```bash
sudo docker exec oscar-prometheus promtool query instant http://localhost:9090 'up{job=~"alertmanager|loki|alloy"}'
sudo docker exec oscar-prometheus promtool query instant http://localhost:9090 'ALERTS{alertname="OscarAlertingHeartbeat"}'
sudo docker exec oscar-alertmanager amtool config routes test --config.file=/etc/alertmanager/alertmanager.yml --tree alertname=OscarAlertingHeartbeat severity=heartbeat
```

- The first prints three lines, one for each of `alertmanager`, `loki` and
  `alloy`, each ending `=> 1 @[…]`. Fewer than three: Prometheus still has
  its earlier configuration. Make its container again:
  `sudo $C up -d --force-recreate prometheus`, then ask again.
- The second prints one line with `alertstate="firing"`.
- The third names the route of the weekly e-mail,
  `alertname=~"OscarAlertingHeartbeat|Watchdog"`, and ends with
  `oscar-admins`. When it names `default-route` alone, the file is from
  before this version: **Apply alerting config** (above).

The first weekly e-mail then arrives on the next Monday. A new installation
needs none of this: its containers are made from the files of the release.

**On Kubernetes** the chart's own alert that always fires, `Watchdog`, is the
weekly test e-mail, and the chart's own rules watch the chain: guide
*OSCAR - k3s on one VPS*, section 8a. The group `oscar.alert-chain` is a
Docker host's and is not installed there.

### 14.9 The connection to the mail server, and an Alertmanager too old for the file (#1767)

**What Alertmanager is told.** The file OSCAR writes says how the connection
to the mail server is encrypted, from `SMTP_SECURE` alone (section 7, "SMTP"):

| The settings | The lines of the file | The connection |
|---|---|---|
| `SMTP_SECURE=true`, any port | `smtp_require_tls: true`, `smtp_force_implicit_tls: true` | TLS from the first byte |
| `SMTP_SECURE` not `true`, port 465 | `smtp_require_tls: true`, `smtp_force_implicit_tls: false` | STARTTLS |
| `SMTP_SECURE` not `true`, any other port | `smtp_require_tls: true` | STARTTLS |

It is what OSCAR's own mailer does with the same settings. A mail server
that does not encrypt that way receives nothing from either: no user, no
password, no message.

**How this is held.** In the CI job that starts the release's services on a
Docker host, the program of the Alertmanager image the compose file names
and OSCAR's own mailer each send to a stand-in mail server on the machine's
loopback address: both forms of `SMTP_SECURE`, port 465 and another, and a
mail server with STARTTLS, with TLS from the first byte, and without TLS.
The job fails when the two do not do the same in one of these sixteen cases,
or when a user, a password or a message is sent on a connection that is not
encrypted. It runs when the file OSCAR writes, the mailer or the version of
Alertmanager changes, and every week. No real mail server is part of it:
**Send test email** and the test alert of 14.4 are the proof on your own.

**An Alertmanager earlier than 0.31.0 does not read
`smtp_force_implicit_tls`,** and refuses a file that names it: with
`SMTP_SECURE=true` (from server 1.11.692) or with port 465 (from 1.11.694).
The compose files name a later version since November 2026 (0.35.1 today),
and the production VPS has run the versions they name since 2026-11-30
(13.8). A promotion to a new release makes `oscar` and `oscar-runner` again
and leaves the monitoring as it runs: an Alertmanager container made before
November 2026 and not since is still 0.27.0, and the daily check of the
host says `differs` on its `containers` line (13.15).

| Where | What you see |
|---|---|
| Server Config → **Alerting** | *The last write or reload failed*: `Alertmanager at … is earlier than 0.31.0 and refused /etc/oscar-managed/alertmanager.yml, which OSCAR wrote` |
| Prometheus's Alerts page, and by e-mail | `OscarAlertmanagerConfigNotLoaded` (14.8) |
| `docker logs oscar-alertmanager --tail 50` | `field smtp_force_implicit_tls not found in type config.plain` |

Alertmanager goes on with the file it had: alerts are mailed as before the
upgrade, and a change of the mail server or of the recipients is not in
use. **It does not start again on the new file:** after a restart of its
container or of the machine, no alert is mailed until the step below is done.

Its version, then the container made again from the compose files the
`oscar` container was made from. Its silences are kept (they are on its
volume), and it is away for a few seconds:

```bash
sudo docker exec oscar-alertmanager alertmanager --version | head -1

cd /opt/OSCAR/OSCAR_Deploy
FILES=$(sudo docker inspect oscar --format '{{index .Config.Labels "com.docker.compose.project.config_files"}}')
C="docker compose $(printf -- '-f %s ' ${FILES//,/ })"
sudo $C up -d --force-recreate alertmanager
```

**Check:** the first command now prints the version the compose file names.
In Server Config, click **Apply alerting config**: the line at the top of
**Alerting** reads *The file Alertmanager reads is the one OSCAR wrote from
these settings*, with no warning (14.7). Then send the test alert of 14.4.

**On Kubernetes** the chart of the k3s guide (92.13.1) installs Alertmanager
0.34.1, which reads the line. A Secret keeps what the server that rendered
it wrote: make it again after a change of `SMTP_SECURE` or of the port, and
once after the upgrade when `SMTP_SECURE=true` or the port is 465 (guide
*OSCAR - k3s on one VPS*, section 8a, step 1).

---

## 15. Vendor Data Sovereignty (v1.10+)

This section documents the trust model OSCAR implements as of v1.10.0
(issue #60), and is honest about what software-only mechanisms can and
cannot defend against.

### 15.1 The trust model

| Asset | Visible to | Not visible to |
|---|---|---|
| Test framework configuration (Wizard Step 1) | Tester + Test Manager of the owning company | Other companies, Certifiers, Administrators |
| Data file (`{slug}-datafile.json`) | Tester + Test Manager of the owning company; Bruno subprocess on loopback | Other companies, Certifiers, Administrators |
| Test resources (Wizard Step 2) | Tester + Test Manager of the owning company | Other companies, Certifiers, Administrators |
| Scenarios (personal) | The tester who created them (edit); Test Managers of the owning company | Other testers, other companies, Certifiers, Administrators |
| Scenarios (shared, or with no owner) | All testers (read-only) + Test Managers (edit) of the owning company | Other companies, Certifiers, Administrators |
| Run list — what "Run the collection" runs | Each tester their own; Test Managers the company default | Other testers |
| Run results, artifacts, HTTP traffic | Tester + Test Manager of the owning company | Other companies, Administrators |
|  | **Plus** Certifiers — but ONLY for runs where the Test Manager has clicked "Share with certifiers" on that specific run | Certifiers without explicit per-run share |
| API credentials (per-tester) | The owning tester only — encrypted at rest | Everyone else, including admins, even on the database |
| OSDM API endpoint and dedicated headers (company-wide) | Tester (read-only) + Test Manager (edit) of the owning company; Administrators (§15.9) | Other companies, Certifiers |
| Audit log | Administrator only | Everyone else |

### 15.2 The certifier share gate

Certifier visibility of a run requires exactly one thing:

- **Per-run share** — `runs.shared_with_certifier_at` is set. The Test
  Manager flips this with the **Share with certifiers** button on the
  run-detail page, on the run's Dashboard row, for a whole batch from the
  batch's row (`POST`/`DELETE /v1/runs/batch/:batchId/share`, #1041: its
  finished runs only), or by sharing a published coverage report.
  Audit-logged per run. Default is unshared: a certifier sees nothing until
  someone deliberately shares it.

> **Corrected in v1.11.194.** This section previously described a second,
> company-wide gate — `companies.share_reports_with_certifier`, the legacy
> v15 master kill switch. **That toggle was removed in v1.11.15**; per-run
> sharing has been the sole gate ever since, and `PATCH /v1/company`
> rejects the field with an explanatory 400 if an old client still sends
> it. The column remains in the schema, unread, and migration 19's backfill
> used it once to seed per-run shares for companies that had it on. If you
> need an emergency lockout today, un-share the runs — there is no
> company-wide switch.

The share gate can be flipped by a Test Manager of the company. It cannot
be flipped by an Administrator, a Certifier, or another company.

### 15.3 What the Administrator role can and cannot do (v1.10+)

| Allowed | Not allowed |
|---|---|
| Create / edit / delete users and companies | Read any company's run results |
| Send an account's owner a password reset link | Read any company's HTTP traffic / artifacts |
| Configure the server (SMTP, alerts, runtime tuning) | Read any company's test framework or data file |
| View aggregate run counts (Server Activity tab) | Read any company's test scenarios |
| Confirm or restore tester-flagged deletions | Read any company's per-tester credentials (always encrypted) |
| Browse the audit log | Bypass the per-run share gate for certifiers |
| Configure observability (Prometheus / Grafana / Loki) | |

The **All Reports** tab in the admin panel, which previously showed every
run on the platform, now shows only the data-lifecycle queue: runs
testers have requested deletion of (`DELETION_REQUESTED`) and runs the
Administrator has flagged (`DELETED_BY_ADMIN`). Per-run content is
unreachable to the Administrator from this view; they can only act on
the lifecycle metadata (confirm deletion, restore).

A certifier reaches the same tab, as its list of the runs shared with
certifiers. Since 1.11.610 (#1533) it gets the list only: no selection
boxes, no *Flag Delete*, *Purge* or *Restore*, and no *Pending Deletion
Requests* card. The server already refused it every one of those actions
(`POST /v1/runs/bulk-admin-action` is administrators only).

If a genuine support case requires an Administrator to inspect a
specific report, the current procedure is to ask the company's Test
Manager to share the run with a designated certifier-role account
operated by support. (A future release may add a break-glass
admin-override with extra audit logging — not implemented in Phase 1.)

### 15.4 Threat model — what we defend against, what we don't

#### Defended in code (v1.10.0)

| Threat | Defence |
|---|---|
| Administrator browsing the UI sees a vendor's reports | `canUserSeeRun()` returns null for admin role; LIST endpoint short-circuits to data-lifecycle queue only |
| Anonymous user downloads `/artifacts/<uuid>/report.html` | Static-serve replaced with authenticated handler that calls `canUserSeeRun()` |
| Anonymous user downloads `/data/<slug>-datafile.json` | Static-serve replaced with handler that requires authenticated session matching the slug, OR a true-loopback request from Bruno |
| Certifier sees a run the Test Manager didn't share | Per-run share check (`runs.shared_with_certifier_at`) in `canUserSeeRun()`. Was a two-gate check until v1.11.15 removed the company-wide toggle — see §15.2. |
| Certifier from one company sees another company's data they shouldn't | Tenant scoping at the database query layer; certifier requests targeting opted-out companies return 404 (existence not disclosed) |
| Tester from company A reads company B's runs | Tenant middleware hard-pins `req.companyId` to the user's own company; cross-company query parameters are ignored for non-platform roles |
| Administrator or Certifier overwrites a vendor's datafile | **v1.11.195.** Role and company are checked as middleware before the upload is parsed; uploads are held in memory until authorised and valid; `PUT /datafile/json` refuses both roles (see §15.8) |

#### Defended in code (since earlier releases)

- API credentials encrypted at rest (AES-256-GCM, since v12)
- Credentials redacted from persisted reports (since v17 retroactive scrub)
- Self-service password reset, JWT rotation, granular roles
- 401 auto-logout, sticky session toast, rate limiting
- CodeQL / SonarCloud / Gitleaks / Trivy on every commit (the server, run and cluster images), and Trivy every week on the release's images and the pinned third-party ones

#### Defended in code (since v1.11.0 — Phase 2 at-rest encryption)

| Threat | Defence |
|---|---|
| Sysadmin with `sudo cat /opt/OSCAR/.../data/oscar.db \| strings` | Sensitive content columns (message, bodies, headers, scenarios, framework JSON) are AES-256-GCM ciphertext with `enc:v1:` prefix. Strings command yields only structural metadata (status, timestamps, http_status, suite_name). |
| Sysadmin `cat /opt/OSCAR/.../data/artifacts/<run>/report.html` | File starts with OSCAR1 magic + IV + tag; payload is ciphertext. `head -c 6` reveals `OSCAR1`, the rest is gibberish. Since server 1.11.685 a run's report file is compressed before it is encrypted and starts with `OSCARZ` (section 13.22): the marker, the IV, the tag and the size of the report, then ciphertext. |
| Sysadmin `cat /opt/OSCAR/.../data/datafiles/<slug>-datafile.json` | Same OSCAR1 envelope — JSON contents unreadable without the key. |
| Backup / cloud snapshot leaks | Same as live disk — every sensitive byte is ciphertext at rest. |
| A copy of the database without `ENCRYPTION_KEY` (a moved `data/` folder, a volume snapshot) | **Server 1.11.598 (#1477).** The secret that signs sessions is kept encrypted under `ENCRYPTION_KEY` (`server_config`, `enc:v1:` like the other secrets): the copy alone signs no session. The tokens of the links sent by e-mail (password reset, first sign-in, address confirmation) are kept as their SHA-256: what is stored opens no link. A secret or a token stored by an earlier version is converted at the first start of 1.11.598; sessions and links already sent go on. |
| Sysadmin (or a mid-run volume snapshot) reads the per-run Bruno env file under `environments/` | **Credential-free since #306** (server v1.11.179 / collection OTST_V2.0.95): the access token, subscription key and oauth-extra travel via the Bruno child **process environment**, never the file. Every credential-bearing path on disk is now encrypted or eliminated — a worker crash mid-run leaves nothing sensitive behind. |

#### NOT defended in code (operational policy required)

| Threat | Why software cannot stop it | Mitigation |
|---|---|---|
| Sysadmin attaches a debugger to the running OSCAR process | The process must decrypt to use; an attacker with PID-level access can extract `ENCRYPTION_KEY` from memory | **Phase 3** — operational policy: restrict who has root SSH; audit `sudo` usage; consider hardware-backed key storage (HSM / SGX) for higher-tier deployments |
| Sysadmin reads `/proc/<oscar_pid>/environ` | The key is passed via env var; visible to root via `/proc` | Same as above. Phase 3. |
| Compromised application code that exfiltrates the key | An attacker who can ship code into OSCAR can do anything the process can do | Branch protection, code review, signed commits, restricted CI. Already in place. |

### 15.5 Roadmap — Phase 3 (Phase 2 shipped in v1.11.0)

**Phase 2 — at-rest encryption** ✅ shipped in v1.11.0. Uses
application-level AES-256-GCM rather than SQLCipher, which:
- Reuses the existing `ENCRYPTION_KEY` infrastructure (no new key to manage)
- Avoids the Docker build complexity of native SQLCipher
- Encrypts both DB columns and artifact / datafile files in one design
- Same protection level: bytes on disk are ciphertext regardless of
  who opens them. See [`src/utils/at-rest.js`](../../Oscar_Server/src/utils/at-rest.js)
  + the `colEncrypt`/`colDecrypt` helpers in `db.js`.
- Keeps structural metadata (status, timestamps, http_status, suite
  names) in plaintext so SQL queries continue to work without per-row
  decrypt cost.

**Phase 3 — operational policy (no code)** ✅ shipped in v1.11.2 as
[`OSCAR - Security Operations Policy.md`](OSCAR%20-%20Security%20Operations%20Policy.md).
That document defines who has SSH access to production, how the
four long-lived secrets (ENCRYPTION_KEY, JWT_SECRET, SMTP key,
bootstrap token) are managed and rotated, backup encryption posture,
the SEV-1 incident playbook, the procedure when a vendor reports
data-leak suspicion, and a worked example using the 2026-05-15 v19
migration outage. It also records the operational risks the code
cannot defend against — debugger access by a Tier A operator, host
compromise, build supply chain — with concrete mitigations.

The honest truth: software gets you to the trust boundary at the
application layer + the on-disk layer. Beyond that — a sysadmin
attaching a debugger to the running OSCAR process and reading
`ENCRYPTION_KEY` out of memory — **only operational policy +
organisational discipline** prevent a privileged sysadmin from reading
data they shouldn't. The Security Operations Policy is that
discipline, written down.

### 15.6 Verifying the model on your deployment

After v1.10.0 deploys, three quick checks confirm the application-level
controls are active:

```bash
# 1. Authenticated artifact download — should require login.
curl -i https://oscar.example.org/artifacts/00000000-0000-0000-0000-000000000000/report.html
# Expected: HTTP/1.1 401 Unauthorized

# 2. Datafile download — same.
curl -i https://oscar.example.org/data/anyslug-datafile.json
# Expected: HTTP/1.1 401 Unauthorized  (or 404 if slug doesn't exist)

# 3. Admin run list — should show only data-lifecycle entries plus the notice.
#    Login as admin first, copy the __Host-oscar_session cookie (its name
#    since 1.11.594, #1466), then:
curl -s -H "Cookie: __Host-oscar_session=<paste>" https://oscar.example.org/v1/runs | python3 -m json.tool | head
# Expected: JSON with "notice" field about issue #60 and runs only in
#   DELETION_REQUESTED / DELETED_BY_ADMIN status.
```

After **v1.11.0** deploys, three more checks confirm the at-rest
encryption is active. Run these from the OSCAR host (need shell access
to the data directory):

```bash
# 4. Database — sensitive content should now be enc:v1: prefixed ciphertext.
sudo sqlite3 /opt/OSCAR/.../data/oscar.db "SELECT message FROM run_events LIMIT 1;"
# Expected (post-v1.11): "enc:v1:<base64 ciphertext>"
# (If you see plaintext, either the row pre-dates v1.11 — fine, the read
#  path handles it — or the v19 migration hasn't run yet.)

# 5. Artifact file — should start with one of the two magic headers.
sudo head -c 6 /opt/OSCAR/.../data/artifacts/<any-runid>/report.html
# Expected: "OSCARZ" for a report stored by server 1.11.685 or later
# (compressed, then encrypted), "OSCAR1" for one stored from v1.11 to
# 1.11.684, and for the rare report that compression does not make smaller.

# 6. Datafile — same envelope.
sudo head -c 6 /opt/OSCAR/.../data/datafiles/anyslug-datafile.json
# Expected (for datafiles uploaded after v1.11): "OSCAR1"
```

For belt-and-suspenders coverage of files that pre-date v1.11.0, run the
optional bulk-encrypt script:

```bash
sudo docker exec -it oscar /opt/OSCAR/OSCAR_Deploy/scripts/encrypt-existing-artifacts.sh
# Output:  ........... Backfill complete — encrypted: N, already encrypted: M, errors: 0
```

If all six behave as expected, Phase 1 + Phase 2 of issue #60 are in
effect. The remaining gap is the running-process memory threat — Phase 3
(operational policy).

### 15.7 v1.11.194 — the reporting endpoints joined the shared gate

The model above was implemented in `runs.js` in v1.10.0 and has been
accurate for the run list, artifact downloads and the datafile ever
since. It was **not** accurate for `reports.js`, which carried its own,
older role logic: five handlers branched on `isPlatformRole()` or on a
literal `req.user.role === 'certification_user'`, and in each case a
platform role skipped the per-run check entirely. Findings **S1** and
**S4** of the 2026-09-05 external readiness assessment.

What was reachable before this release, by a logged-in administrator or
certifier, without any run being shared:

| Endpoint | What it disclosed |
|---|---|
| `GET /v1/reports/requests/:id/messages` | Decrypted request/response bodies and headers of any run. `run_requests.id` is a plain `AUTOINCREMENT` integer, so the whole table was enumerable by counting. |
| `POST /v1/reports/compare` | Either run by id; the company-scope check under it defaulted to run A's own company, so it could not fail for a platform caller. |
| `GET /v1/reports/comparisons/:id` | The stored diff — the certifier privacy guard tested for the `certification_user` string, so an administrator fell through it. |
| `POST /v1/reports/configured` | Full assertion set, `run_events` log and capability-matrix context for any `run_ids` passed in the body. |
| `GET /v1/reports/trends[/summary]` | Assertion trend data for a company named in `x-company-id`, including `error_msg` — assertion text from the tenant's run. |
| `GET /v1/runs/batch/:batchId[/reports.zip]` | The batch's run ids, and the complete decrypted report artifacts as a ZIP. |

All of these now call `canUserSeeRun()`, the same function §15.4 credits.
Two consequences worth knowing before you field a support call:

- **A foreign-tenant caller on `/requests/:id/messages` now gets 404, not
  403.** 403 confirmed the row existed, which is what made the integer id
  space worth walking. Any client asserting on 403 there needs updating.
- **The Administrator's Report Builder, comparison list and trends are
  empty.** This is the intended end state of issue #60, not a fault. The
  menu entries remain reachable and will show nothing; the support
  procedure in §15.3 is unchanged — ask the company's Test Manager to
  share the run with a certifier-role account.

Fixed in the same change: `run_events.message` is encrypted at rest from
migration 19 on, and the `POST /configured` path returned it without
decrypting, so the Report Builder rendered every log line of a
post-migration run as `enc:v1:…`. The data was never wrong on disk — only
the read path.

### 15.8 v1.11.195 — datafile writes are authorised before anything touches disk

The trust model's datafile row — writable by "Tester + Test Manager of the
owning company", never by Certifiers or Administrators — was true for reads
and false for writes. Findings **S2** and **S3** of the 2026-09-05 external
readiness assessment:

| Route | What was reachable | Now |
|---|---|---|
| `POST /v1/company/datafile` (upload) | multer stored the upload **as the live `{slug}-datafile.json`, in plaintext, before the role check ran**. A tester on their own company, or an Administrator or Certifier naming any company in `?company_id=`, got a 403 — after their file had replaced the company's. | Role and company are checked first, and the upload is held in memory until it is authorised and valid. The only disk write is the atomic encrypted one. Test Managers only, as before. |
| `PUT /v1/company/datafile/json` (the scenario editor's Save & Apply) | Refused Certifiers only. An Administrator could rewrite **any** company's datafile by naming it. | Administrators and Certifiers refused. Testers and Test Managers write their own company only. |

Both routes ignore `?company_id=` / `X-Company-Id` for the roles they admit,
so a tester or Test Manager cannot reach another company's file.

**Why testers can still save.** Test Config is on the tester menu. Its Save &
Apply is how testers author their own scenarios and choose `scenariosToRun`,
which `POST /v1/runs` reads to decide what to run. Removing testers from this
route would stop them running anything but the Test Manager's selection.

**Closed in v1.11.197 — testers only change their own scenarios.** Until then a
tester's save replaced the whole company file, so it could alter shared scenarios
and other testers' private ones; the editor's read-only marking was browser-only.
Now the server merges a tester's save into the stored file
(`utils/datafileOwnership.js`):

- **Owned** = not shared, and `created_by` is the tester's email. A tester can
  create, change and delete only those.
- **Visible** = owned, shared, or with no `created_by` at all (older company
  scenarios). Other people's private scenarios are removed from what
  `GET /datafile` returns to a tester, together with the resource entries only
  they use.
- Everything else in the stored file is kept exactly as stored, including other
  scenarios, their resource entries, and company-level keys such as
  `systemInfoParameters`. A tester's edit to a read-only scenario is
  not kept, and the save response lists it (`read_only_ignored`). An edit to
  the resource entries a read-only scenario uses (its trip, passengers,
  purchaser, fulfillment options) is not kept either, and is not listed, because
  the scenario itself is unchanged. Since v1.11.203 the editor locks read-only
  scenario cards, so a tester is no longer offered either kind of edit
  (`public/js/scenario-access.js`, the same rule as `isOwnedBy`). A new
  scenario whose code someone else's already uses is stored under the next free
  code (`renamed` in the response), never dropped or overwritten. A stale copy
  of a scenario the Test Manager has since deleted or un-shared is discarded,
  not revived as the tester's.
- **Company configuration is never writable by a tester.** This includes the
  first save into an empty company. Bruno turns every key of
  `systemInfoParameters` into an environment variable for every run, so a
  planted `api_base` would have sent colleagues' runs, bearer token included,
  to a host of the tester's choosing. Since 1.11.591 that section holds the ids
  the System Info requests read (`coachId`, `productId`) and nothing else, for a
  Test Manager too: a save may not add another key, and the runs take the
  listed keys only (a WARNING line in the run log names what was left out).
- **`purchaserList[0]` is protected.** Bruno uses the first purchaser entry for
  every scenario, whatever the scenario's `purchaserListId` says. A tester
  cannot change or remove it, even when only their own scenario references it.
- A tester cannot newly point one of their scenarios at an entry that only
  hidden scenarios use; that would make it appear in their view.
- `/data/:filename` answers a logged-in session only for a Test Manager. It
  used to hand any tester of the company the whole unfiltered file. Bruno reads
  it with the run's secret (see §15.12), not as "a logged-in session".
- Resource ids are allocated by the browser from what the tester can see, so
  one can clash with a hidden scenario's entry. The merge never lets a tester's
  entry replace one that another scenario references: it copies the tester's
  version to a fresh id (copy-on-write).
- Every datafile write — save, upload, findings re-projection — runs under a
  per-company lock, so two saves at once cannot lose either one.
- **Run lists are personal**: what a tester ticks is stored per user (table
  `run_selections`, migration 26), and `POST /v1/runs` expands a tester's
  batch from it. The datafile's `scenariosToRun` is the Test Manager's company
  default. Bruno is unaffected: each run is still handed its one scenario.

Test Managers still see and save the whole file. Bruno still reads the
unfiltered file from `/data/:filename`, but now with the run's own secret
(§15.12), scoped to the run's company.

A side effect worth knowing when you field a support call: before this release,
a Test Manager who uploaded an invalid or oversized file lost the company's
datafile altogether. The upload had already replaced it, and the failure path
then deleted it, while `companies.datafile_path` still pointed at the old file.
If a company reports "our data file vanished after a failed upload" from
before v1.11.195, that is the cause. The Test Manager needs to upload or rebuild
it once. The fixed release leaves the previous file untouched.

### 15.9 v1.11.207 — only a Test Manager changes the company's OSDM endpoint

A company has one OSDM API endpoint (`companies.api_base`, shown as **OSDM API
Endpoint** on the API Config page). Every request of every run in that company
goes to it, with the access token of the tester who started the run.

Until this release `PATCH /v1/company` accepted `api_base` from any signed-in
member of the company, and the API Config page sent it with every save, whatever
the role. A tester could therefore point the whole company at another address
(issue #544). The dedicated headers on the same route were already
Test-Manager-only; the endpoint was not.

| Who sends `api_base` | Before | Now |
|---|---|---|
| Test Manager of the company | Stored | Stored, as before. Audit event `company_update:` followed by the fields sent. |
| Administrator naming the company (`?company_id=`) | Stored | Stored, as before, like the dedicated headers. |
| Tester, a different address | **Stored** | **403** "Only Test Managers can change the OSDM API endpoint." Nothing is written. |
| Tester, exactly the stored address | Stored again | 200, nothing written, no audit event. |
| Certifier | 403 | 403, as before. |

The fourth row exists for one reason. Before this release the page sent the
endpoint back unchanged each time a tester saved their credentials, and a page
left open across the upgrade still does. Refusing that would have broken the
tester's credential save until they reloaded. The comparison is exact after
trimming spaces: a different case, scheme, path or query is a change.

On the page, anyone who is not a Test Manager now sees the endpoint read-only,
with the line "Only a Test Manager of your company can change this address."
Their **Save** sends their own credentials and nothing else.

Two things for support:

- "I can no longer change the API address" from a tester is the intended
  behaviour. The company's Test Manager makes the change.
- The audit log cannot tell you whether a tester changed the endpoint before
  the upgrade. Until this release every save of the API Config page, by any
  role, wrote a `company_update:api_base…` event whether or not the address
  had changed, and the event does not record the address. If there is a doubt,
  have the Test Manager check the address shown on the page. From this release
  that event is written only for a Test Manager or an Administrator.

### 15.10 v1.11.208 — what a run's child processes receive, and how the environment file is written

Two findings of our own review of the 2026-09-05 assessment (tracker items NEW-01
and NEW-02), both in the code that starts a run.

**The report script inherited the server's secrets.** A run starts two child
processes: the Bruno CLI, then `library-bruno/mergeReport.js`. The Bruno spawn
was given an allowlisted environment. The second was given none, so it
inherited the server's whole environment: `ENCRYPTION_KEY`, `JWT_SECRET`, the
SMTP credentials. That script is a file of the collection, which is
bind-mounted and refreshed from GitHub on every push to `main`, not a file of
the server image. A script that printed or reported its environment would have
exposed the key that encrypts every company's data. Both children now start
from the same allowlist, and the report script gets none of the run's
credentials either.

This closes the inheritance and nothing more. Collection code still runs as the
same operating-system user as the server: a script written to do harm could
read the server's files, and on Linux the environment of the server process
itself. Keeping the collection trustworthy (who can push to `main`, branch
protection, the refresh workflow) remains the control for that. Running
collection code under a separate user is not done.

**A scenario code could redirect a run.** The environment file Bruno reads for
a run is YAML, and values were pasted into it between double quotes as they
came. A scenario code is free text a tester stores in the datafile. A code
holding a quote and a line break added variables of its own to the file,
including a second `api_base`, and Bruno uses the last one. The run's requests
then went to an address the tester chose, with the access token of whoever
started the run. That could be the Test Manager, whose run list "ALL" includes
testers' private scenarios, or a colleague once the Test Manager had shared the
scenario. Every value is now written through one escaping function, so a value
can neither break the file nor add to it.

**A scenario code could also be a template.** Bruno fills in `{{...}}` in a
value when a script reads it. A code written as
`{{process.env.OSCAR_ACCESS_TOKEN}}` was read as the access token of whoever
started the run, then reported as "not found" in the run log, which every member
of the company can read. Escaping cannot prevent that, and Bruno has no way to
write `{{` literally. The runner now refuses a run whose scenario code contains
`{{`: it is marked FAILED before a token is requested and before anything is
started. A failed run with that message in a Test Manager's batch is also the
sign that someone stored such a code.

**A scenario code need not be text.** The datafile is JSON, and a code could be
stored as an object or a list. Such a code could not be written to the runs
table, so a Test Manager's "run all" answered a server error for the whole
batch as long as one tester's scenario had one. Only text codes are run now;
the others are left out of the batch.

| | Before | Now |
|---|---|---|
| Environment of `mergeReport.js` | The server's, complete | The allowlist only |
| A scenario code with a `"` and a line break | Adds variables to the run | One value, passed to Bruno unchanged |
| A scenario code containing `{{` | Bruno replaces the template with a variable's value, the run's token for example, and the run log shows it | The run is refused before it starts, with a message asking for the scenario to be renamed |
| A scenario code that is not text (an object, a list) | The whole "run all" answers a server error | That scenario is left out of the batch |
| An API base URL or requestor with a `"` | The run fails: "Invalid API configuration" | Passed to Bruno unchanged |
| Run log when a run's scenario no longer exists | Lists every scenario code in the datafile | Gives the number of scenarios |

The last row is in the collection (OTST_V2.0.102). The datafile holds every
tester's scenarios, and the message is written to the run log of whoever
started the run. A tester could delete one of their own scenarios right after
starting its run and read the codes of everyone's private scenarios.

What to check on your deployment:

- Nothing has to be configured. Runs behave as before for ordinary values.
- **Whether a crafted code was ever stored cannot be seen from the server
  side**: an Administrator has no access to datafiles (§15.3). A Test Manager
  can look at the scenario codes in Test Config; a code containing a double
  quote, `{{`, or spreading over several lines would stand out. The editor itself
  only produces codes made of capital letters, digits and underscores, so any
  other code was stored through the API or an upload. If one is found,
  treat the access tokens of everyone who ran that scenario as exposed and
  have them replaced at the provider.
- If you maintain a fork of the collection that needs a server variable in
  `mergeReport.js`, it no longer receives it. Add the variable's name to
  `CHILD_ENV_ALLOWLIST` in `worker/runner.js`, never a secret.

### 15.11 v1.11.209 — text in a datafile is never read as a template

Found while fixing §15.10 (tracker item NEW-10). The test engine fills in a
double-brace template, `{{name}}`, wherever a value is used. One template
gives the access token of whoever started the run.

Before every run, the collection hands the **whole** datafile to the test
engine for a schema check, and that check prints the value of a field that is
not on its list of allowed values. It then builds the requests from the
scenario being run.

So a tester could type that template into a field of one of their own
scenarios, in the ordinary editor. From then on, the access token of anyone in
the company who ran **any** scenario was written into the log of that run, or
into one of its requests. Every member of the company can read a run's log and
HTTP traffic, and a certifier can once the run is shared. The mechanism was
confirmed with the real test engine; the complete path through a provider
sandbox was not replayed.

| | Before | Now |
|---|---|---|
| Saving text that contains `{{` in a scenario, a trip, a passenger list, a purchaser or fulfillment options | Stored | Refused: the message names the scenario and the field |
| Uploading a datafile that adds such text | Stored | Refused, the stored file stays |
| Starting a run while the datafile holds such text, anywhere | The template is filled in | The run is not started; the message says where |
| A datafile the server cannot read | The run starts and fails later | The run is not started, with the reason |
| Dedicated headers with `{{variable}}` | Filled in | Unchanged: that is their documented use, and only a Test Manager sets them |

Since v1.11.449 (issue #1070) the Test Framework's `tracestate` template also
holds double braces, and only three: `{{traceId}}`, `{{uuid}}` and
`{{parentId}}`, which OSCAR fills in itself. Any other name is refused when the
framework is saved, and the runner hands the test engine the template already
taken apart, so no `{{` of it reaches the engine.

A save is refused only for text it adds. Text someone stored earlier never
blocks a save of something else. It does block runs: **while one such text is
stored anywhere in a company's datafile, no run of that company starts**. That
is deliberate: the engine fills it in for every run.

What to check on your deployment:

- Nothing has to be configured.
- **If every run of a company fails at once with "This run was not started: the
  data file holds text that contains {{"**, such text is stored in that
  company's datafile. A Test Manager's run names every place. A tester's run
  names the places in their own scenarios, and otherwise says only that the
  text is in a part they cannot see. An Administrator cannot read the datafile (§15.3): the company's
  Test Manager opens the scenario in Test Config, removes the two curly braces
  from the field, and saves. Runs start again at once.
- If the text was not put there by accident, treat the access tokens of
  everyone in that company who ran anything while it was stored as exposed, and
  have them replaced at the provider.
- "The data file could not be read" on a run means the stored file is damaged.
  Before this release such a run was started anyway and failed later inside the
  test engine.

### 15.12 v1.11.210 — the loopback routes require a per-run secret

Audit tracker item S8-loopback. The server serves two things to the test engine
while a run is in flight, both on the loopback interface: the company's data
file (`GET /data/:filename`) and, for long scenarios, a fresh vendor access
token (`POST /v1/runs/:runId/refresh-access-token`).

Until this release both were gated on one thing only: the request came from
`127.0.0.1` with no `X-Forwarded-For` header. That single condition was enough
for **any** other process on the host, and for **any** fronting proxy that does
not add `X-Forwarded-For` (an L4/TCP forwarder, an nginx `stream` block, a
sidecar), to read **any** company's decrypted data file and a live vendor
token. Data-file names are the company slug, which is guessable. It also meant
a Test Manager who set the company's OSDM endpoint (`api_base`) to the server's
own `/data` route made the run copy another company's data file into its report.

Now trust is a per-run secret, not the source address:

- The server issues a random secret when it starts the test engine for a run,
  tied to that run's company, hands it to the engine through its process
  environment (never a file on disk), and destroys it when the run ends.
- The engine sends the secret back as a header on both calls. The routes
  require it, compare it in constant time, and bind it to the run's own
  company — a run of one company asking for another company's data file is
  answered `404`.
- The `127.0.0.1` / `X-Forwarded-For` test is gone. A signed-in Test Manager of
  the owning company is still accepted on `/data` (no page uses it; it is a
  fallback). The token-refresh route is secret-only.

What to check on your deployment:

- Nothing has to be configured. The secret is internal and per-run.
- A canonical nginx config ships at `OSCAR_Deploy/nginx/oscar.conf.example`.
  With the loopback trust gone, that config's `X-Forwarded-For` line is for
  correct client IPs in logs and rate limiting, not a security boundary — but
  do not front OSCAR with a plain TCP/stream forwarder that drops it.
- This release pairs the server (1.11.210) with the collection (OTST_V2.0.103):
  older collections do not send the header and their runs would be refused. On
  a normal deploy the bind-mounted collection updates before the server image
  is promoted, so the collection sends the header before the server requires
  it. If you pin versions by hand, move both together.
- The companion item — validating `api_base`/`token_url` so a run cannot be
  aimed at loopback or private-range addresses at all (tracker S5) — shipped in
  1.11.211; see §15.13.

### 15.13 v1.11.211 — api_base and token_url must be public https targets

Audit tracker item S5. Two fields the company's members set become outbound
requests the server makes: the company `api_base` (every OSDM request of every
run) and a tester's `token_url` (the OAuth token fetch). Neither was checked, so
either could point at the server's own host, the private network or a container
on the Docker network — `http://127.0.0.1:3001/…`, `http://grafana:3000`,
`https://169.254.169.254/…` (the cloud metadata address). The run or the token
fetch then reached that internal address and the reply came back in the run log
or the token error. §15.12 removed the loopback trust on OSCAR's own routes;
this stops the request being aimed inward at all.

From this release a target must be `https` and resolve to a public address.
Blocked: loopback, private, link-local, unique-local, carrier-grade NAT, the
unspecified / broadcast / multicast / reserved ranges, and any bare single-label
host name (a Docker service name, `localhost`). The check runs when the value is
saved (a 400, nothing stored) and again when it is used (the token fetch, the
server's own OSDM calls, and the start of a run, which is refused before a token
is fetched) — the second time with a DNS lookup, so a host name that resolves to
an internal address is caught too.

What to check on your deployment:

- **If your providers are genuinely on `localhost` or your LAN** (a self-hosted
  or development box), set `ALLOW_PRIVATE_TARGETS=1` in the server's `.env`, then
  create the container again (`docker compose up -d oscar`; a `restart` keeps the
  old environment). That turns the policy off. From server 1.11.569 the server
  says so at each start and *Server Config* shows it while it is on. A public VPS
  deployment must **not** set it.
- A Test Manager saving a non-public endpoint now gets a 400 that says it must be
  a public https host. A tester saving a non-public `token_url` gets the same.
- If a company's runs start failing with "This run was not started … public
  host", its `api_base` is non-public: either fix it in API Config, or (for a
  deliberately private deployment) set `ALLOW_PRIVATE_TARGETS=1`.

### 15.14 v1.11.212 — CORS fails closed without an allowlist

Audit tracker item S7-cors. When `ALLOWED_ORIGINS` was unset the server reflected
the CORS `Access-Control-Allow-Origin` header back to **any** site, with
credentials — so any web page a signed-in user visited could call the API with
their session. OSCAR is served same-origin (nginx fronts the SPA and the API on
one host), so with no allowlist the server now permits **no** cross-origin at all.

What to check on your deployment:

- A normal deployment (UI and API on the same host, as in the shipped nginx
  config) needs nothing — same-origin requests are unaffected.
- **Only if you serve the UI from a different origin than the API**, set
  `ALLOWED_ORIGINS` to that origin (comma-separated for several), e.g.
  `ALLOWED_ORIGINS=https://oscar.uic.org`. Listed origins are then allowed with
  credentials; everything else is refused. See `.env.example`.

### 15.15 v1.11.213 — dedicated headers are encrypted and not shown to others

Audit tracker item S6. The company "Dedicated Headers" field (API Config) is the
home for vendor API keys. It was stored in clear in the database and returned in
full by the company API — including to a platform administrator — unlike every
other credential, which is encrypted at rest and never sent back to a client.

From this release the dedicated-header values are encrypted at rest (the same
`enc:v1:` envelope as the other sensitive columns), and a migration encrypts any
existing rows on first boot. The values are returned **only** to the Test Manager
of the owning company — who sets them and needs them to edit. An administrator, a
tester and a certifier see the header **name** and whether a value is set, never
the value. Runs are unaffected: the engine reads the headers from the database
and decrypts them itself.

What to check on your deployment:

- Nothing to configure. The migration runs automatically; a row left in clear by
  an interrupted migration is still read correctly and re-encrypted on its next
  save.
- A Test Manager still sees and edits their company's dedicated headers as
  before. If an administrator reports they can no longer see the values, that is
  intended.
- The report-side counterpart is §15.16 (tracker NEW-03).

### 15.16 v1.11.214 — report headers are redacted by value, not just by name

Audit tracker item NEW-03. The reports a certifier reads (the stored request
traffic and the HTML report) used to hide credentials by matching a fixed list of
header **names**. A dedicated header a Test Manager named themselves — say
`X-My-Auth` carrying `{{access_token}}` — was not on that list, so its value (the
run's live token) showed in clear.

From this release the reports also hide a header **by its value**: any header
whose value is one of the run's own secrets (the access token, the subscription
key, the OAuth extra) is masked, whatever the header is called. Headers that do
not carry a secret stay visible on purpose — an OSDM version header, a
correlation or session-trace id (useful when chasing a problem with the vendor),
`Accept`, and so on — so you lose no diagnostic information.

Nothing to configure. This applies to new runs; traffic already stored from older
runs keeps whatever masking it had. The companion storage change (dedicated
headers encrypted at rest, §15.15) shipped in the previous release.

### 15.17 v1.11.215 — tenant text is escaped on every page (cross-tenant XSS)

Audit tracker item S11. Values a company controls — its API endpoint, a scenario
code, who submitted a run, an environment name — are shown on pages that a
certifier of another company opens. They were written into the page without
escaping (the dashboard had no escaping at all), so a company could store markup
that runs as code in another company's browser (a stored cross-site-scripting
weakness).

From this release every such value is escaped through one shared routine before
it reaches the page, on all pages. Nothing changes for ordinary values; only
characters that would otherwise be read as HTML are neutralised.

Nothing to configure. Two operator-facing notes:

- The browser code under `public/` is now checked by the linter (`npm run lint`),
  which previously only read the server code — this is what let the gap go
  unnoticed.
- After deploying, a quick load of the dashboard confirms the shared escaper
  (`js/esc.js`) is served and the pages render normally; it loads before the
  nav bar script on every page.

### 15.18 v1.11.216 — a distributor can test several providers (#540, server part)

A company can now own **providers**: one per OSDM system it tests (for a
distributor, each carrier it integrates). A provider has its own endpoint,
dedicated headers, data file, Test Framework, test resources, findings, runs and
reports. Users still belong to the company itself; nobody registers into a
provider, and the registration list and the admin company list show top-level
companies only.

Who may use a provider:

- every Test Manager of the owning company;
- a tester, once a Test Manager has granted it to them;
- nobody else. Any other request naming a provider answers "not found".

Each tester keeps a separate set of OSDM credentials per provider. On upgrade,
migrations 28–30 run automatically. Migration 29 copies every user's existing
credentials into the set for their own company, so nothing has to be re-entered.

This release has no screens for it yet. The API is ready
(`/v1/company/providers`, and the `X-Provider-Id` header on the existing
routes); the pages follow in the next release.

Notes for operators:

- A company that has providers cannot be deleted from the admin page.
- Within one company and its providers, two of them pointing at the same
  endpoint must be confirmed explicitly; the confirmation is in the audit log.

### 15.19 v1.11.217 — the provider pages (#540, user interface)

The screens for §15.18. Test Managers find a **Providers** entry in the menu to
add and rename providers, set each provider's OSDM endpoint and grant testers.
Members of a company that has providers get a **Working on** selector in the
menu bar; each browser tab works on the company or provider chosen there.

Nothing to configure, and no change for companies without providers. A request
made on a provider carries the `X-Provider-Id` header; the audit log records
provider creation, grants, withdrawals and confirmed duplicate endpoints.

### 15.20 v1.11.218 — copying scenarios between providers (#540)

On Test Config, a member who may work on more than one company or provider can
copy scenarios from one of them into the one their browser tab works on. Each
trip is re-pointed to a train or journey of the target's Test Data; fulfillment
options and the OSDM version follow the target's Test Framework. The copies
belong to the person who copied them. The endpoint, credentials, known
deviations and findings are never copied.

Nothing to configure. Each copy is written to the audit log as
`scenarios_copied:<source company id>:<count>` against the target company.

### 15.21 v1.11.219 — a save from a stale page is refused (#540)

Test Config now sends, with each save of the data file, the version of the file
it loaded. When the file has changed since (another tab, another person, a
scenario copy), the server answers 412 and writes nothing; the page keeps the
edits and asks the user to reload. A tester's version covers only what they can
see, so colleagues saving their own private scenarios do not block each other.

Nothing to configure. A page opened before the upgrade sends no version and
saves as before until it is reloaded. The whole-file upload and the delete are
not checked: they replace or remove the file on purpose.

### 15.22 v1.11.220 — API Config for the company and all its providers (#580)

API Config no longer follows the **Working on** selector. It shows one section
for the company and one for each provider the user may use, with a summary of
what is set, and each section is saved on its own.

Nothing to configure and nothing stored differently: the page sends, with each
request, the id of the company or provider of the section concerned
(`X-Provider-Id`), which the server has accepted since v1.11.216. Stored
endpoints and credentials are unchanged. A company without providers sees one
section, as before.

### 15.23 v1.11.221 — the data file upload and download are a safe round trip (#549)

- **An upload replaces the data file and nothing else.** The page used to
  rebuild the Test Framework from the uploaded file (replacing the stored one)
  and add trains to Test Data, before the upload was sent. Building them from a
  file is now offered only to a company that has none.
- **The server checks the file before replacing anything**: JSON, a JSON
  object, not a download marked as a tester's personal view or as unsaved
  edits, the data file schema, and the template rule (§15.11). A refusal is a
  4xx with the reason (400 with `problems` for the schema; a wrong file type is
  400 "Only JSON files are accepted.", it was a 500). The schema is read from
  the collection the runs use (`COLLECTION_PATH/json_validator/datafile.schema.json`,
  read at each upload, so a collection refresh applies at once), and applied
  with the collection's own rules (`utils/datafileSchema.js`, pinned by a test
  to `library-bruno/validators.js`). If the schema cannot be read, the upload
  answers 503 and nothing is replaced.
- **The previous file is kept**: `data/datafiles/{slug}-datafile.previous.json`,
  encrypted like the live file, one per company, written by an upload and by a
  restore only. `GET /v1/company/datafile/previous` describes it and
  `POST /v1/company/datafile/previous/restore` swaps it with the live file
  (Test Managers, under the per-company lock). A delete removes both. It is not
  served by `/data/:filename`. Include it in backups if you want the undo to
  survive a restore from backup; nothing else needs it.
- **`GET /v1/company/datafile/download`** is the page's **Download JSON**: for
  a Test Manager the stored file byte for byte, named
  `{slug}-datafile-{date}.json`; for a tester their view, marked with a root
  `__oscarPersonalView` key, which the upload refuses. Administrators and
  certifiers are refused, as on every data file route.
- **A full configuration** (#810, 1.11.322): Download's second choice,
  `GET /v1/company/configuration/download`, gives the data file, the Test
  Framework and the Test Data trains and journeys in one file,
  `{slug}-configuration-{date}.json`, marked with a root
  `__oscarConfiguration` key (no credential, endpoint or dedicated header).
  `POST /v1/company/configuration/import` takes the parts a Test Manager
  chooses (scenarios, framework, Test Data: add or replace), checks every part
  before writing, keeps the replaced data file as the previous one, and puts
  it back if the database step fails. The data-file upload refuses such a
  file. Test Managers only, both ways.
- Nothing to configure. The upload is still not checked against `If-Match`
  (§15.21): it replaces the file on purpose.

### 15.24 v1.11.222 — the image installs a fixed Bruno CLI on a fixed base image (#545)

Nothing to configure. What changes for an operator:

- **The Bruno CLI version is decided by a pull request, not by the day of the
  build.** The image installs Bruno CLI 4.2.1 (the version production already
  ran) and its whole dependency tree from
  `Oscar_Server/bruno-cli/package-lock.json`. `BRU_CMD=/usr/local/bin/bru`
  still works: that path is now a link to `/opt/bruno-cli`. To see the version
  of a running container: `sudo docker compose exec oscar bru --version`.
- **The base image is named by digest** (`node:22-slim@sha256:…`), so
  rebuilding the same release gives the same starting image. The Debian
  security updates (`apt-get upgrade`) are still applied at each build.
- A new Bruno or base image version reaches production only as a new server
  release, after CI has validated the collection against it.

### 15.25 v1.11.223 — code clean-up of the data file upload (#549)

Nothing to configure and nothing changes in behaviour: the upload's schema
check and the Test Config confirmation texts were restructured to clear code
quality findings. Same checks, same answers, same texts.


### 15.26 v1.11.237 — the scenario catalogue (#612)

Test Config's **📋 Copy scenarios from…** offers a **Scenario catalogue** of
reference scenarios. It is a file of the Bruno collection,
`data_base/scenario_catalogue.json`, read from the collection the runs use
(`COLLECTION_PATH`), so it is refreshed with the collection and carries its
version. Each entry names a scenario of the simulator's data file
(`data_base/simulator_datafile.json`), which supplies its data: the two files
must be deployed together, as they are with the collection.

`GET /v1/company/scenario-catalogue` lists the entries with what each needs the
Test Framework to declare and what the company's framework lacks; the copy is
the ordinary scenario copy with `source_id: "catalogue"`. Reference scenarios
needing an undeclared capability are refused. Administrators and certifiers
have no access, as on every data file route. When the catalogue cannot be read,
the route answers 503 and the copy panel says so; nothing else is affected.
Each copy is written to the audit log as `scenarios_copied:catalogue:<count>`.
