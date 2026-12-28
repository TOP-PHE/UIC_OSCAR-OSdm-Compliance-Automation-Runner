# OSCAR — Self-Hosted Quick Start

A start-to-finish guide for an outside operator who wants to run their own
copy of OSCAR on their own VPS. Uses the **prebuilt public Docker image** —
no source compilation, no Node setup on the host, no GitHub credentials
required for the basic install.

If you're a member of the OSCAR maintainer team and you're touching the
canonical UIC deployment, this isn't your guide — see
`OSCAR - VPS Deployment Guide.md` (legacy host install) and
`auto-deploy-setup.md` (CI integration).

Running on **Kubernetes or OpenShift** rather than on a VPS? The same OSCAR
runs there as one pod: see `OSCAR - Kubernetes and OpenShift Deployment
Guide.md` (same folder), or section 10 of `installation-guide.md` for what
differs from this guide.

---

## What you'll have running, end-to-end

After ~15 minutes you'll have:

- **OSCAR server** (Node 24, SQLite, Bruno CLI baked in) — the prebuilt
  `ghcr.io/top-phe/oscar-server` image of the release you choose, named by
  its digest, auto-restarting via Docker. You move to a new release when you
  choose (Step 9)
- **Restarts from the host** — a systemd timer restarts OSCAR if its
  `/health` probe fails; no container holds the Docker socket
- **(Optional) Prometheus + Grafana + Loki + Alertmanager** — opt-in metrics
  + log aggregation + email alerts to admins

Total RAM footprint: ~250 MB without observability, ~700 MB with the full
stack. Disk: ~2 GB plus your run history.

```
Internet
   │  HTTPS
   ▼
┌─────────────────┐
│      nginx       │  TLS termination, /v1/auth/sso-check
│   (host service) │  Reverse-proxy → OSCAR :3001
└────────┬─────────┘                Grafana   :3000
         │                          Prometheus:9090
         ▼
┌─────────────────────────────────────────────────────────────┐
│  Docker network "oscar"                                       │
│  ┌────────┐  ┌──────┐  ┌───────────────┐                    │
│  │ oscar  │  │ auto │  │  alertmanager │                    │
│  │  app   │  │ heal │  │  prometheus   │                    │
│  └────┬───┘  └──────┘  │  grafana      │                    │
│       │ writes          │  loki         │                    │
│       ▼                 │  alloy        │                    │
│  ./data (bind mount)    └───────────────┘                    │
│   ├─ oscar.db                                                 │
│   ├─ artifacts/                                               │
│   └─ datafiles/                                               │
└─────────────────────────────────────────────────────────────┘
```

---

## Prerequisites

### VPS

| Resource | Minimum | Recommended |
|---|---|---|
| OS | Ubuntu 22.04 / Debian 12 / any modern Linux with Docker support | Ubuntu 24.04 LTS |
| vCPU | 2 | 4 |
| RAM | 2 GB | 4 GB (8 GB if running observability stack) |
| Disk | 20 GB | 40 GB SSD |
| Public IP | required | required |
| Open ports inbound | 22 (SSH), 80 (HTTP for Let's Encrypt), 443 (HTTPS) | same |

A budget VPS plan (~5 €/month at OVH, Hetzner, Contabo, DigitalOcean basic
droplet, etc.) is enough.

### Software on the VPS

You need exactly four things installed on the VPS itself:

```bash
sudo apt update && sudo apt install -y docker.io docker-compose-v2 nginx certbot python3-certbot-nginx git
```

That's it. **No Node, no npm, no Bruno on the host** — they're all inside
the Docker image.

### Domain name

You need a DNS record pointing to your VPS's IP. Anything works:
`oscar.example.org`, `osdm.your-company.com`, etc. The rest of this guide
uses `oscar.example.org` as a placeholder — substitute your own.

### About SSH keys — what you actually need (and what you don't)

This trips up a lot of people because the OSCAR repo's CI workflows mention
"deploy SSH keys" — those are **for the canonical UIC deployment only**,
not for you.

| SSH key | Who needs it | What it does |
|---|---|---|
| **Your laptop → your VPS** | ✅ You | The standard SSH key you use to log into your own VPS (`ssh ubuntu@oscar.example.org`). If you can already SSH in, you're done. |
| **GitHub Actions → UIC's VPS** | ❌ Not you | Used by the canonical `top-phe/UIC_OSCAR-...` repo to auto-redeploy on its own production VPS after each release tag. Outsiders don't have access to that VPS and don't need this key. |
| **GHCR pull credentials** | ❌ Not you | The OSCAR Docker image is on the **public** GitHub Container Registry — `docker pull ghcr.io/top-phe/oscar-server:stable` works without any login. |

**Bottom line:** if you can already `ssh ubuntu@oscar.example.org` from your
laptop, you have everything you need. No GitHub PAT, no deploy key, no
`docker login ghcr.io`.

(If you later want to *fork* the project and run your own CI auto-deploy
pipeline, you'd generate keys for that — but that's a separate, advanced
topic; the basic install doesn't need it.)

---

## Step 1 — Clone the repository

The repository is public, so this works from any machine without authentication:

```bash
ssh ubuntu@oscar.example.org      # your VPS
sudo mkdir -p /opt/OSCAR && sudo chown $USER /opt/OSCAR
git clone https://github.com/TOP-PHE/UIC_OSCAR-OSdm-Compliance-Automation-Runner.git /opt/OSCAR
cd /opt/OSCAR/OSCAR_Deploy
```

You only need the `OSCAR_Deploy/`, `Bruno_Collection/`, and
`compatibility.json` paths — the `Oscar_Server/` source tree is irrelevant
because we're using the prebuilt image. But cloning the whole repo is
simpler than cherry-picking and gives you the docs locally.

---

## Step 2 — Generate the three secrets

OSCAR needs three locally-generated secrets before first start. None of
them ever leave your VPS.

```bash
# 1. Encryption key for credentials at rest in the SQLite DB.
#    MUST be exactly 64 hex characters (32 bytes).
ENCRYPTION_KEY=$(openssl rand -hex 32) && echo "ENCRYPTION_KEY=$ENCRYPTION_KEY"

# 2. JWT signing secret for web sessions.
JWT_SECRET=$(openssl rand -hex 32) && echo "JWT_SECRET=$JWT_SECRET"

# 3. Bootstrap token used to create the very first admin account.
#    Needed once: it creates the first administrator only. Step 6 clears it.
PLATFORM_BOOTSTRAP_TOKEN=$(openssl rand -base64 36 | tr -d '=+/') && echo "PLATFORM_BOOTSTRAP_TOKEN=$PLATFORM_BOOTSTRAP_TOKEN"
```

Save all three values to a password manager (or just to a temp text file
you'll delete after Step 6 below). You'll paste them into the next step.

> **Why these matter:** lose `ENCRYPTION_KEY` and you lose access to every
> stored OAuth credential (the encrypted columns become unreadable).
> `JWT_SECRET` matters less than it looks: the server makes its session
> secret at its first start and keeps it in the database, so the `.env`
> line is not what signs sessions. To end every session, see *Security
> Operations Policy* 3.3 (users just log in again).
> `PLATFORM_BOOTSTRAP_TOKEN` is needed once, to create the first admin:
> once an administrator exists the route creates nobody (server 1.11.566).
> It is then a secret with no use, and Step 6 clears it.

---

## Step 3 — Configure the environment

```bash
cp /opt/OSCAR/OSCAR_Deploy/.env.example /opt/OSCAR/OSCAR_Deploy/.env
nano /opt/OSCAR/OSCAR_Deploy/.env       # or your editor of choice
```

Fill in **at minimum** these values from Step 2, your domain, and the
digest of the release you install:

```bash
OSCAR_IMAGE_DIGEST=<the release's digest, read below>
ENCRYPTION_KEY=<paste from step 2>
PLATFORM_BOOTSTRAP_TOKEN=<paste from step 2>
JWT_SECRET=<paste from step 2>
ALLOWED_REDIRECT_HOSTS=oscar.example.org   # your domain
```

The server image is named by its digest, never by a tag (a tag can be moved
to other content). Read the digest of the release you install:

```bash
R=release-2026.621   # ← the release you install
docker pull -q ghcr.io/top-phe/oscar-server:$R >/dev/null
docker inspect --format '{{index .RepoDigests 0}}' ghcr.io/top-phe/oscar-server:$R | cut -d@ -f2
```

and check it against the summary of that release's *Promote* run on GitHub
(Actions). *auto-deploy-setup.md*, "Which image to run", says more.

Everything else (`RUN_TIMEOUT_MS`, `MAX_CONCURRENT_RUNS`, `LOG_LEVEL`,
`ALERT_RECIPIENTS`, …) is **optional at first boot**. For these the `.env`
file only seeds the database on the very first start — after that they are
editable from the admin UI's *Server Config* tab without restarting the
server.

The mail server (`SMTP_*`) is the exception: it is read from `.env` at each
start and is not changed from the page. You can leave the block blank for
now and fill it in at Step 7.

---

## Step 4 — nginx + TLS

OSCAR doesn't terminate TLS itself — it expects an HTTPS reverse proxy in
front. nginx is the canonical choice and lets you get a free Let's Encrypt
certificate in 30 seconds.

### 4.1 — Minimal nginx site

```bash
sudo tee /etc/nginx/sites-available/oscar.example.org <<'EOF'
# The OSCAR container (bound to 127.0.0.1:3001 in compose), and the
# connections nginx keeps open to it: closed after a minute idle, under the
# 95 s OSCAR keeps one.
upstream oscar_server {
    server 127.0.0.1:3001;
    keepalive 16;
    keepalive_timeout 60s;
}
server {
    listen 80;
    server_name oscar.example.org;
    server_tokens off;   # no nginx version in the Server header
    # Security headers: OSCAR sends its own; add none here, hide none.

    location / {
        proxy_pass         http://oscar_server;
        proxy_http_version 1.1;
        proxy_set_header   Connection        "";
        proxy_set_header   Host              $host;
        proxy_set_header   X-Real-IP         $remote_addr;
        proxy_set_header   X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header   X-Forwarded-Proto $scheme;
        proxy_read_timeout 300;
    }
}
EOF

sudo ln -s /etc/nginx/sites-available/oscar.example.org /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
```

### 4.2 — Let's Encrypt (free TLS certificate)

```bash
sudo certbot --nginx -d oscar.example.org
# Follow the prompts. Choose redirect-HTTP-to-HTTPS when asked.
```

Certbot rewrites your nginx file to add the SSL block + auto-renewal. From
this point on, `https://oscar.example.org` works.

The listener certbot writes (`listen 443 ssl;`) serves HTTP/1.1 only. For
HTTP/2, on the nginx of Ubuntu 24.04 (the *installation guide*, section 6,
says why this form, and gives the full site with compression and buffers:
`OSCAR_Deploy/nginx/oscar.conf.example`):

```bash
sudo sed -i -E '/^\s*listen\s[^;]*\bssl\b/{/\bhttp2\b/!s/\bssl\b/ssl http2/}' /etc/nginx/sites-available/oscar.example.org
sudo nginx -t && sudo systemctl reload nginx
curl -s -o /dev/null -w 'HTTP/%{http_version}\n' --http2 https://oscar.example.org/index.html     # HTTP/2
```

> If you're enabling the optional observability stack (Step 8), you'll add
> three more nginx blocks for `/grafana/`, `/prometheus/`, `/auth/sso-check/`.
> Those snippets are in `OSCAR_Deploy/nginx/oscar-metrics.conf.snippet`.
> Skip for now if you're sticking to the basic install.

---

## Step 5 — Bring the stack up

```bash
cd /opt/OSCAR/OSCAR_Deploy
sudo docker compose up -d
```

What happens:
- Docker pulls `ghcr.io/top-phe/oscar-server@<your digest>` from the public
  GHCR (~150 MB)
- The `oscar` container starts, runs DB migrations, opens port 3001 on
  127.0.0.1 (nginx is the only thing reaching it from outside)
- Without `OSCAR_IMAGE_DIGEST` in `.env`, compose stops here and says so

```bash
# Restarts of an unhealthy OSCAR, from the host: a systemd timer, every 30 s
sudo bash /opt/OSCAR/OSCAR_Deploy/scripts/oscar-autoheal-schedule.sh install

# Verify everything is healthy
docker ps --format 'table {{.Names}}\t{{.Status}}'
# oscar should show "(healthy)" after ~30 s
systemctl list-timers oscar-autoheal.timer --no-pager

# Check the app responds
curl -s https://oscar.example.org/health | python3 -m json.tool
# Should show {"status":"ok", ...}

# Once the firewall and SSH by key are set too: the host's daily check of what
# runs against what the release published (Server Admin Guide, 13.15)
sudo /opt/OSCAR/OSCAR_Deploy/scripts/oscar-host-check-schedule.sh install
```

---

## Step 6 — Create the first administrator

OSCAR's web UI requires authentication, so you can't sign up via the
browser yet. The bootstrap token from Step 2 unlocks one-time admin
creation.

```bash
# Create your first admin user (replace email and password).
# Note: the bootstrap token goes in the X-Platform-Bootstrap-Token HEADER,
# not in the JSON body. Password policy: minimum 12 chars, must include
# uppercase, lowercase, and a digit.
curl -X POST https://oscar.example.org/v1/auth/bootstrap/platform-user \
  -H 'Content-Type: application/json' \
  -H 'X-Platform-Bootstrap-Token: PASTE_PLATFORM_BOOTSTRAP_TOKEN_HERE' \
  -d '{
    "email":    "you@example.org",
    "password": "ChooseAStrongPasswordHere123!",
    "role":     "administrator"
  }'
```

Expected response:
```json
{ "user": { "id": "...", "email": "you@example.org", "role": "administrator" } }
```

Now sign in at `https://oscar.example.org` with the credentials you just
created. Have your phone at hand: an administrator signs in with a second
factor (server 1.11.578), so this first sign-in asks you to scan a QR code
with an authenticator app (Google or Microsoft Authenticator, 1Password…)
and type its first code. You'll then land on the admin welcome page with
full access. A lost phone: *OSCAR - Server Admin Guide*, section 13.5.

After this, **clear the bootstrap token**. From server 1.11.566 the route
creates the first administrator only: once one exists it answers `409` and
creates nobody. A token left in `.env` is then a secret with no use; the
server says so at each start and *Server Config* shows it until it is
removed. Emptying the line is not enough: the container must be created
again.

```bash
# 1. Empty the line in the file. Prints 0 once it is empty.
sudo sed -i 's/^PLATFORM_BOOTSTRAP_TOKEN=.*/PLATFORM_BOOTSTRAP_TOKEN=/' /opt/OSCAR/OSCAR_Deploy/.env
sudo grep -c '^PLATFORM_BOOTSTRAP_TOKEN=..*' /opt/OSCAR/OSCAR_Deploy/.env
```

```bash
# 2. Create the container again, so that it starts without the token.
cd /opt/OSCAR/OSCAR_Deploy && sudo docker compose up -d oscar
```

> **Why `up -d` and not `restart`:** a container keeps the environment it
> was created with. `docker compose restart` keeps the container, so an
> edited `.env` is not read; `docker compose up -d oscar` sees the change
> and creates the container again. If you start OSCAR with more than one compose file
> (`-f docker-compose.yml -f docker-compose.metrics.yml`), name the same
> files here: the *installation-guide*, section 3, gives two lines that read
> them from the running container.

Then check that the running server no longer has it. The same call as
above, with any token, must answer `503` ("PLATFORM_BOOTSTRAP_TOKEN is not
configured on server"); a `401` means the server still holds a token:

```bash
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://oscar.example.org/v1/auth/bootstrap/platform-user -H 'Content-Type: application/json' -H 'X-Platform-Bootstrap-Token: none' -d '{"email":"check@example.org","password":"Check-1234567890"}'
```

Later administrators are invited from the **Admin** pages by an existing
one; the token is not needed for them.

---

## Step 7 — The mail server, in `.env`

The mail server is part of the installation, as the encryption key is: it
is set in `.env`, on the server. The admin UI's *Server Config* tab shows
the settings in use and sends a test e-mail; it does not change them
(since server 1.11.565). One mail server sends OSCAR's own e-mails and,
with Step 8, the alerts.

1. On the server, fill in the `SMTP_*` lines of `.env`:

   ```bash
   sudo nano /opt/OSCAR/OSCAR_Deploy/.env
   ```

   ```bash
   SMTP_HOST=smtp-relay.brevo.com
   SMTP_PORT=587
   SMTP_USER=<your relay's login>
   SMTP_PASS=<your relay's password or key>
   SMTP_FROM=OSCAR <noreply@yourdomain.org>
   ```

2. Create the container again, so that it starts with them (a `restart`
   keeps the container and its old values):

   ```bash
   cd /opt/OSCAR/OSCAR_Deploy && sudo docker compose up -d oscar
   ```

   The server is back within a minute. A run in progress would fail: do
   this when none is.

   Tested relays:

   | Provider | `SMTP_HOST` | `SMTP_PORT` | `SMTP_USER` | `SMTP_PASS` |
   |---|---|---|---|---|
   | Brevo (free 300/day) | `smtp-relay.brevo.com` | `587` | the funny `xxxxx@smtp-brevo.com` id from Brevo's *SMTP & API* page | the SMTP key starting `xsmtpsib-…` |
   | SendGrid | `smtp.sendgrid.net` | `587` | `apikey` | your SendGrid API key |
   | Gmail (workspace) | `smtp.gmail.com` | `587` | your Gmail address | a 16-char app password |
   | Mailgun | `smtp.mailgun.org` | `587` | postmaster@mg.yourdomain.com | the Mailgun SMTP password |

3. **Critical field:** `SMTP_FROM` — must be on a domain your relay has
   *verified*. The address recipients will see in their inbox. **Not** the
   SMTP login — those are different values. Common gotcha: pasting the
   relay's internal id (`xxxxx@smtp-brevo.com`) into `SMTP_FROM` makes
   every email get spam-filtered. *Server Config* says so under the mail
   settings if it spots this pattern.

4. Sign in as administrator → **Server Config**. Under **SMTP / Email
   Settings** the page shows the settings it reads and says they come from
   the server's environment. Click **Send test email** to yourself. If it
   arrives, SMTP is working end-to-end. If not, the verbatim relay error is
   shown on the page (typically `535 authentication failed` or `550 sender
   domain not verified`): correct `.env` and repeat step 2.

5. Once SMTP works, invitations, self-service password reset and admin
   alerts (Step 8) all work — they share this same mail server.

> **Upgrading an OSCAR whose mail server was set from the page.** Nothing
> stops: the settings saved earlier keep working, and *Server Config* says
> they were "saved from this page by an earlier version". They can no
> longer be changed there. Put them in `.env` as above when you next change
> them, or now: from the moment `.env` names a mail server (`SMTP_HOST`),
> its values are the ones read and the saved ones are ignored.

> **DNS hardening (recommended once you're past the test stage):**
> Add SPF + DKIM records for your domain in your DNS zone, following your
> SMTP relay's instructions. Without them, your emails will work but may
> land in spam. Brevo, SendGrid, etc. all show you the exact records to
> add and provide a "Verify" button. This is a one-time setup that
> benefits every email OSCAR sends.

---

## Step 8 — (Optional) Observability + alerting

If you want live dashboards, centralised logs, and email alerts when OSCAR
breaks, bring up the metrics overlay. Otherwise skip this section — the
basic install is complete.

```bash
cd /opt/OSCAR/OSCAR_Deploy

# Add the nginx snippet for /grafana/, /prometheus/, /auth/sso-check
# (paste the contents of nginx/oscar-metrics.conf.snippet inside your
# server { ... } block in /etc/nginx/sites-available/oscar.example.org,
# replace oscar.uic.org references with your domain, then reload)
sudo nginx -t && sudo systemctl reload nginx

# Bring up the full stack
sudo docker compose -f docker-compose.yml -f docker-compose.metrics.yml up -d
```

Then in the admin UI:

1. **Server Config tab → Alerting card** — fill in `ALERT_RECIPIENTS` (the
   admin email(s) that should receive alerts). Save.
2. Click **⚡ Apply alerting config to Alertmanager**. OSCAR generates
   `alertmanager.yml` from the mail server of Step 7 and the
   recipient list, writes it to a shared docker volume, and hot-reloads
   Alertmanager. The first line of the Alerting card says which file
   Alertmanager reads: it must read *the one OSCAR wrote from these
   settings* (*Server Admin Guide*, 14.7).
3. Verify with a synthetic alert:
   ```bash
   curl -XPOST http://127.0.0.1:9093/api/v2/alerts -H 'Content-Type: application/json' -d '[{
     "labels": { "alertname": "TestAlert", "severity": "critical" },
     "annotations": { "summary": "Synthetic test alert" }
   }]'
   # Should email all ALERT_RECIPIENTS within ~1 min
   ```
4. Visit `https://oscar.example.org/grafana/` to see the OSCAR · Overview
   and OSCAR · Logs dashboards.

Full operational reference: `OSCAR - Server Admin Guide.md` §§ 13–14.

---

## Step 9 — Moving to a new release

Nothing updates by itself: you move when you choose. Read the new release's
digest as in Step 3, then move the checkout to the same release (the
collection that image was tested with) and start the image:

```bash
R=release-2026.621   # ← the new release
D=sha256:...         # ← its digest, read as in Step 3
cd /opt/OSCAR && sudo git fetch --tags origin && sudo git checkout -q "$R"
cd /opt/OSCAR/OSCAR_Deploy
sudo sed -i "s/^OSCAR_IMAGE_DIGEST=.*/OSCAR_IMAGE_DIGEST=$D/" .env
sudo docker compose up -d oscar
```

With the observability stack, name the same compose files as when you
started it (Step 6's note). The full list of available tags is at
[github.com/TOP-PHE/UIC_OSCAR-…/pkgs/container/oscar-server](https://github.com/TOP-PHE/UIC_OSCAR-OSdm-Compliance-Automation-Runner/pkgs/container/oscar-server).

---

## Day-2 operations

### Backup the database

The SQLite DB lives at `/opt/OSCAR/OSCAR_Deploy/data/oscar.db`. A nightly
file copy is enough — SQLite is a single file:

```bash
# Add to root's crontab (`sudo crontab -e`):
0 3 * * * /usr/bin/cp /opt/OSCAR/OSCAR_Deploy/data/oscar.db /opt/OSCAR/backups/oscar-$(date +\%F).db && find /opt/OSCAR/backups -mtime +30 -delete
```

For a richer backup that survives mid-write, use SQLite's `.backup`
command from inside the container:

```bash
sudo docker exec oscar sqlite3 /app/data/oscar.db ".backup /app/data/backup.db"
sudo cp /opt/OSCAR/OSCAR_Deploy/data/backup.db /opt/OSCAR/backups/oscar-$(date +%F).db
```

### Check what's running

```bash
docker ps --format 'table {{.Names}}\t{{.Status}}\t{{.Image}}'
docker logs oscar --tail 50          # OSCAR application logs
docker logs oscar --since 5m -f      # follow live
```

### Verify image freshness

```bash
docker inspect oscar --format '{{.Config.Image}} {{.Image}}'
# The first part names the digest in .env (OSCAR_IMAGE_DIGEST)
```

### Move to a bigger VPS later

Easy because OSCAR is stateless except for the `data/` directory:
```bash
# On the OLD VPS
sudo docker compose down
sudo tar czf /tmp/oscar-data.tgz -C /opt/OSCAR/OSCAR_Deploy data .env
scp /tmp/oscar-data.tgz user@new-vps:/tmp/

# On the NEW VPS (after Steps 1–4 complete with the SAME .env)
sudo tar xzf /tmp/oscar-data.tgz -C /opt/OSCAR/OSCAR_Deploy
sudo docker compose up -d
# Update DNS A record → new IP. Done.
```

---

## Troubleshooting top 5

| Symptom | Likely cause | Fix |
|---|---|---|
| `docker pull` errors with `denied` / `unauthorized` | GHCR package is private | `docker logout ghcr.io && docker pull ghcr.io/top-phe/oscar-server:stable`. If still denied, the package owner needs to flip it to public. |
| `https://oscar.example.org` returns 502 Bad Gateway | OSCAR container down or wrong port | `docker logs oscar --tail 50` — usually a missing required env var (ENCRYPTION_KEY, JWT_SECRET) caught at startup |
| Bootstrap call returns 401 / 403 | Wrong / missing `PLATFORM_BOOTSTRAP_TOKEN` in `.env`, or the container was not created again after `.env` was edited (a `restart` keeps the old values) | `cd /opt/OSCAR/OSCAR_Deploy && sudo docker compose up -d oscar`, then re-curl |
| Test email answers `code: ETLS` at `command: STARTTLS` | The mail server offers no STARTTLS on `SMTP_PORT`. OSCAR sends its user, its password and its messages on an encrypted connection only (server 1.11.689) | Set `SMTP_PORT` to the port where the mail server offers STARTTLS (usually 587), or to its TLS port (usually 465) with `SMTP_SECURE=true`; create the container again |
| Test email "succeeds" but never arrives | `SMTP_FROM` on an unverified domain — relay accepts but recipient spam-filters | Use a sender on a domain your relay has verified. Add SPF + DKIM DNS records. Check spam folder. |
| Server runs but admin UI banner shows "untested combination" in red | `compatibility.json` doesn't list your image+collection combination | Either upgrade to a known-good combo, or accept the warning — runtime is unaffected |

For more, see `metrics-and-monitoring.md` (observability stack issues) and
`OSCAR - Server Admin Guide.md` §§ 9 + 14 (general OSCAR ops).

---

## What about contributing back?

The repository is public and accepts contributions:

- **File a bug** — open an issue at the repo's *Issues* tab. No special
  permissions needed; any GitHub account can create one.
- **Suggest a feature** — same place, label as enhancement.
- **Submit a fix** — fork, branch, PR. CI runs lint + tests + CodeQL +
  SonarCloud + Gitleaks automatically; once green, a maintainer reviews.

---

## License

OSCAR is published under the Apache License 2.0. You can run, modify,
fork, redistribute, and sell access to your own deployment freely. The
trademarks "OSCAR" and "OSDM" remain with their respective owners
(UIC, the OSDM working group); use them in good faith and only to refer
to the project itself.
