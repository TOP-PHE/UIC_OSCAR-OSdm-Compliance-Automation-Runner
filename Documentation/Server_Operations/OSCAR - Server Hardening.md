# OSCAR — Server Hardening

## License and Copyright
This document is the property of UIC (Union Internationale des Chemins de fer).
"This material is copyrighted by UIC, Union Internationale des Chemins de fer © 2026."

---

## 1. What this page is for

The OSCAR server and the OSDM simulator each run on a Linux host of their own
(Ubuntu 24.04 in production). The containers are hardened by their compose
files; the host is not, and the host decides whether someone can become
`root` on the machine. This page is the list of host settings both servers
must have, how to check them, and how to set them without locking yourself
out.

It does not replace the external penetration test: it covers the settings
such a test would find first.

## 2. The checklist

Run on each host, as the administration user (`ubuntu`). Every line says what
it must show.

```bash
# The applications do not run as root
docker exec oscar id                 # OSCAR host:     uid=1000(node)
docker exec osdm-simulator id        # simulator host: uid=1000

# The containers have no privileges
docker inspect oscar osdm-simulator --format '{{.Name}} cap_drop={{.HostConfig.CapDrop}} opts={{.HostConfig.SecurityOpt}} ro={{.HostConfig.ReadonlyRootfs}}'
#   /oscar          cap_drop=[ALL] opts=[no-new-privileges:true] ro=false
#   /osdm-simulator cap_drop=[ALL] opts=[no-new-privileges:true] ro=true

# Only 22, 80 and 443 listen on every address; everything else on 127.0.0.1
sudo ss -tlnp

# Firewall: deny incoming by default, allow 22, 80, 443
sudo ufw status verbose

# SSH: keys only, no root
sudo sshd -T | grep -Ei '^(permitrootlogin|passwordauthentication|kbdinteractiveauthentication) '
#   permitrootlogin no               (or prohibit-password, see 3.3)
#   passwordauthentication no
#   kbdinteractiveauthentication no

# Each deploy key runs one installed script, outside the checkout
sudo grep -ho '^command="[^"]*"' /home/*/.ssh/authorized_keys
#   OSCAR host:     command="/usr/local/sbin/oscar-refresh-collection"
#   simulator host: command="/usr/local/sbin/osdm-simulator-update"

# Who is root in practice: sudo, and the docker group (the Docker socket is root)
getent group sudo docker

# Brute-force protection and security updates
systemctl is-active fail2ban                       # active
sudo fail2ban-client status sshd                   # the jail "sshd", with its counts
cat /etc/apt/apt.conf.d/20auto-upgrades            # both values "1"

# OSCAR host: each session opened over SSH is told by e-mail (3.7)
systemctl is-active oscar-ssh-sessions.timer       # active

# Containers that can reach the Docker socket (each is root on the host):
# none since #1434
docker ps --format '{{.Names}}  {{.Image}}  {{.Mounts}}' | grep docker.sock
```

On the OSCAR host, several of these lines are looked at every day by the
machine itself, with the image in service, the checkout and the installed
scripts, and the Admin Dashboard shows what differs (*Server Admin Guide*,
13.15). Install it once:

```bash
sudo /opt/OSCAR/OSCAR_Deploy/scripts/oscar-host-check-schedule.sh install
```

Where the runs have a container of their own (4.1), the machine can also
note where that container connects to, and the same daily check compares it
with the endpoints OSCAR knows (*Server Admin Guide*, 13.19). It notes and
blocks nothing. Install it once, then the daily check again:

```bash
sudo /opt/OSCAR/OSCAR_Deploy/scripts/oscar-run-destinations.sh install
sudo /opt/OSCAR/OSCAR_Deploy/scripts/oscar-host-check-schedule.sh install
```

On the OSCAR host, each session opened over SSH can end in an e-mail to the
recipients of the alerts, and the same daily check then says that this
telling and fail2ban's `sshd` jail are in service (3.7; *Server Admin Guide*,
13.25). Nothing of it is where a session is opened. Install it once, then
the daily check again:

```bash
sudo /opt/OSCAR/OSCAR_Deploy/scripts/oscar-ssh-sessions.sh install
sudo /opt/OSCAR/OSCAR_Deploy/scripts/oscar-host-check-schedule.sh install
```

And from outside, once a host name points at the server: a TLS test of the
name (for example SSL Labs), and `nmap -Pn -p- <host>` showing 22, 80 and 443
only.

## 3. Setting it

### 3.1 Before you start: who has already logged in

```bash
sudo journalctl -u ssh --since "30 days ago" | grep -c "Failed password"
sudo journalctl -u ssh --since "30 days ago" | grep "Accepted" | awk '{print $7, $9, $11}' | sort | uniq -c
last -i | head -20
```

The second line lists each successful login with its method (`password` or
`publickey`), account and address. Every address must be yours or GitHub's
(the deploy key). An address you do not know is an incident: stop here, keep
the server as it is, and treat it as compromised (Disaster Recovery page),
rather than hardening a machine someone else may already hold.

### 3.2 An administration user with a key

Keep the session you are working in open until the end of 3.3, and test each
step in a **second** window.

On your own computer (PowerShell or a shell):

```bash
ssh-keygen -t ed25519          # if you have no key yet
cat ~/.ssh/id_ed25519.pub      # PowerShell: type $env:USERPROFILE\.ssh\id_ed25519.pub
```

On the server, as `root` (or with `sudo`):

```bash
install -d -m 700 -o ubuntu -g ubuntu /home/ubuntu/.ssh
echo 'ssh-ed25519 AAAA... you@your-pc' >> /home/ubuntu/.ssh/authorized_keys
chown ubuntu:ubuntu /home/ubuntu/.ssh/authorized_keys
chmod 600 /home/ubuntu/.ssh/authorized_keys
passwd ubuntu                  # for sudo only; SSH will not accept it
```

In the second window: `ssh ubuntu@<host>`, then `sudo id` must print `uid=0`.
Do not go on until it does.

### 3.3 SSH: keys only, no root

```bash
sudo tee /etc/ssh/sshd_config.d/00-hardening.conf >/dev/null <<'EOF'
PermitRootLogin no
PasswordAuthentication no
KbdInteractiveAuthentication no
EOF
sudo sshd -t && sudo systemctl reload ssh
```

- The file name starts with `00-` because `sshd` keeps the first value it
  reads, and a file the hosting provider put in `sshd_config.d/` may set the
  opposite. `sshd -T` shows the value in force, whichever file set it.
- If something needs `root` over SSH with a key (a backup pulled by another
  machine, a provider tool), use `PermitRootLogin prohibit-password` instead
  of `no`, and know what that key is: `sudo cat /root/.ssh/authorized_keys`.
- Check with the `sshd -T` line of section 2, then log in again as `ubuntu`
  from a **new** window before closing the old one.

### 3.4 Firewall

```bash
sudo apt install -y ufw
sudo ufw default deny incoming && sudo ufw default allow outgoing
sudo ufw allow 22/tcp && sudo ufw allow 80/tcp && sudo ufw allow 443/tcp
sudo ufw enable
sudo ufw status verbose
```

Docker writes its own firewall rules for the ports a container publishes, and
`ufw` does not see them. That is why every port in the compose files is
published on `127.0.0.1` only (`"127.0.0.1:3001:3001"`): keep it that way for
any new service, or `ufw` will not protect it.

### 3.5 Brute-force protection and security updates

```bash
sudo apt install -y fail2ban unattended-upgrades
sudo systemctl enable --now fail2ban
sudo dpkg-reconfigure -plow unattended-upgrades    # answer Yes
```

fail2ban's default `sshd` jail is enough once passwords are off: it keeps the
logs readable and slows down scanning.

On the OSCAR host the daily check says each morning that fail2ban is in
service with that jail (its line `fail2ban`), and carries a figure: the
attempts the jail counted as failed and the addresses it banned since the
pass before. The Admin Dashboard shows it on the card *This host*. A refused
attempt sends no e-mail, neither one nor a series of them: on a machine that
answers on port 22 they come all day (*Server Admin Guide*, 13.25). What the
jail holds now, on either host:

```bash
sudo fail2ban-client status sshd
```

### 3.6 Deploy keys

Each host has one deploy key, used by a GitHub workflow, and pinned in
`authorized_keys` to a single script with
`command="…",no-agent-forwarding,no-port-forwarding,no-pty,no-X11-forwarding`.
The script is a **copy installed outside the checkout**, so a change merged
into `main` cannot change what the key runs:

| Host | Account | Installed copy | Source | Set-up |
|---|---|---|---|---|
| OSCAR | `ubuntu` | `/usr/local/sbin/oscar-refresh-collection` | `OSCAR_Deploy/scripts/refresh-collection.sh` | `auto-deploy-setup.md`, step 4 |
| Simulator | `simdeploy` | `/usr/local/sbin/osdm-simulator-update` | `OSDM_Simulator/deploy/update.sh` | `OSCAR - OSDM Simulator.md`, §7 "Automatic update" |

The OSCAR key's script also starts the image whose digest the promotion
sends, after checking its form (`auto-deploy-setup.md`, step 4).

When the source changes on `main`, read it, then copy it again by hand with
the same `install -m 0755 -o root -g root …` line. The OSCAR script logs a
`NOTE` (`journalctl -t oscar-deploy`) while the two differ.

The deploy account is in the `docker` group, which is root in practice: the
pinned command is what keeps the key from being a root shell. Never add a
deploy key without `command=`.

On the OSCAR host the sessions of this key are told apart from a person's
(3.7): they send no e-mail, and are listed and counted as a promotion's. A
key is read as the deploy key when every line that holds it in the account's
authorized keys gives it that one command, closes forwarding (`restrict` or
`no-port-forwarding`), and holds beside them only options that narrow a
session (the other `no-…` options above, `from=`, `expiry-time=`). With
anything else on its line, or without forwarding closed, each of its sessions
is told as a person's. The line counts as it was when the session was opened:
a session opened before the file was last changed is told as a person's too.

### 3.7 Each session opened is told by e-mail (#1818)

On the OSCAR host, a session opened over SSH ends in an e-mail to the
recipients of the alerts: the account, the key by its fingerprint and the
name its line has, the address it came from, and when. Your own sessions
too. The machine reads, every minute, the lines sshd writes in its journal
when it accepts a session; the server, a rule of Prometheus and Alertmanager
send the e-mail, as for any alert.

**A login never depends on it.** Nothing is added to sshd's or PAM's files
and no program is started by a login: with the reading stopped or broken, a
session opens as before and its e-mail is what is missing. The daily check
then says so (its line `sessions`), and the alert
`OscarHostSshSessionsNotRead` within twenty minutes.

Look first (reads only), then install; each line can be run again:

```bash
OSCAR_DIR=/opt/OSCAR
systemctl is-active oscar-ssh-sessions.timer
sudo sshd -T | grep -i '^loglevel '                # INFO, sshd's default
sudo "$OSCAR_DIR/OSCAR_Deploy/scripts/oscar-ssh-sessions.sh" install
sudo "$OSCAR_DIR/OSCAR_Deploy/scripts/oscar-host-check-schedule.sh" install
docker exec oscar-prometheus kill -HUP 1
sudo /usr/local/sbin/oscar-ssh-sessions show
```

The last line lists the sessions read, the one you are in among them, each
as a person's or a promotion's. *Server Admin Guide*, 13.25, has what the
e-mail says, what each word of the check's line means, and what to do with
an e-mail for a session nobody opened.

**The simulator's host has no such e-mail.** It runs neither an OSCAR server
nor an Alertmanager, and a second sender of e-mail is not installed on a
host for this. What that host has is the settings of this page (keys only,
the firewall, fail2ban) and its journal, read by hand with the lines of 3.1
and:

```bash
sudo journalctl _UID=0 _COMM=sshd _COMM=sshd-session --since '30 days ago' --no-pager -o short-iso | grep ' Accepted '
sudo fail2ban-client status sshd
```

**On a cluster** the nodes are the cluster operator's: who opens a session
on a node, and who is told, is that operator's to set up
(*OSCAR - Kubernetes and OpenShift Deployment Guide*).

## 4. What the compose files already do

| | OSCAR (`OSCAR_Deploy/docker-compose.yml`) | Simulator (`OSDM_Simulator/deploy/docker-compose.yml`) |
|---|---|---|
| User | `node` (uid 1000), from the image | `1000:1000` |
| Capabilities | none (`cap_drop: ALL`) | none |
| `no-new-privileges` | yes | yes |
| Processes | at most 2048 (`pids_limit`) | at most 64; 256 MB of memory |
| Root file system | writable (Bruno and the server write outside `/app/data`) | read-only |
| Port | `127.0.0.1:3001` | `127.0.0.1:3002` |
| Image | `ghcr.io/top-phe/oscar-server` by the digest the promotion built (`OSCAR_IMAGE_DIGEST` in `.env`), itself built from a base image named by digest | `node:24-slim` by digest, the same as OSCAR's Dockerfile |

The OSCAR settings were checked with the real server and the real Bruno CLI
under those limits: `/health` answers 200, and two complete scenarios against
the simulator gave the same checks as without them. A change to the compose
file takes effect at the next `docker compose up -d`, not at a restart.

### 4.1 Isolating the runs (runner container)

A run executes the Bruno collection's code. By default (`RUN_ISOLATION=local`)
it runs inside the `oscar` container, as the server's own user, next to the
database and the server's secrets. With run isolation, it runs in a second
container, `oscar-runner`, made from the same image, that has **none of the
server's data or secrets**: no `.env`, no `./data`, no collection mount. The
two containers share only the runs' working folders (volume `run-workspaces`).
The runner refuses to start if it can see a server secret or the database.

To switch, on the VPS:

```bash
cd /opt/OSCAR/OSCAR_Deploy
# One shared secret between the server and the runner (never written elsewhere).
echo "RUN_AGENT_TOKEN=$(openssl rand -hex 32)" | sudo tee -a .env >/dev/null
echo "RUN_ISOLATION=isolated"                   | sudo tee -a .env >/dev/null
echo "COMPOSE_PROFILES=isolated"                | sudo tee -a .env >/dev/null
sudo docker compose -f docker-compose.yml -f docker-compose.metrics.yml up -d
sudo docker compose -f docker-compose.yml -f docker-compose.metrics.yml ps
sudo docker logs oscar-runner          # "[runner-agent] listening on 0.0.0.0:3002"
```

Then check that the runner sees nothing of the server, and run one scenario:

```bash
sudo docker exec oscar-runner sh -c 'ls /app/data; env | grep -c -E "ENCRYPTION_KEY|JWT_SECRET|SMTP" || true'
# → an empty data folder, and 0
```

Each run's log shows `[runner-agent] started bru in <run id>` in
`docker logs oscar-runner`. To go back: `RUN_ISOLATION=local` in `.env`, then
`up -d` (the runner may keep running; it is not used).

**The runner's network** (#1468). The runner container is on a network of its
own, `runs`, which it shares with the `oscar` container alone: code a run
executes reaches the server (the run's calls) and the providers, not
Prometheus, Alertmanager or anything else on the host's other networks. It
takes effect when the two containers are next started (a promotion does it).
To check, on the VPS:

```bash
sudo docker inspect oscar-runner --format '{{range $name, $_ := .NetworkSettings.Networks}}{{$name}} {{end}}'
# → one network, whose name ends in _runs
sudo docker inspect oscar --format '{{range $name, $_ := .NetworkSettings.Networks}}{{$name}} {{end}}'
# → two networks: …_default and …_runs
```

**What the runner may ask the server** (#1474, server 1.11.596). From the
runner container's address the server answers the three calls a run makes
(its data file, the data file's schema, a renewed access token; each needs the
run's secret) and answers 404 to anything else, whatever the request's headers
say: the pages, the API and the sign-in are not for the place where the runs'
code executes. To check, on the VPS:

```bash
sudo docker exec oscar-runner node -e 'fetch("http://oscar:3001/health").then((r) => console.log(r.status))'
# → 404
```

With the runner in the server's pod (Kubernetes, OpenShift) the two share the
pod's loopback, and the server cannot tell their requests apart: this holds on
the VPS. A pod per run reaches the server's internal port only, which serves
a run's calls and nothing else.

**A run's processes end with it** (#1474). Each process of a run leads a
process group: stopping a run stops what it started, and what it started ends
when it ends. A process a run left behind in the runner container outside its
group is ended within 30 seconds, with a line in `docker logs oscar-runner`:
`[runner-agent] removed N process(es) a run left behind`. That line is worth a
look: an ordinary run leaves nothing. A command started by hand with
`docker exec oscar-runner …` is left alone while it lasts; one put in the
background (`&`) is ended once the command that started it returns.

Isolated mode needs server 1.11.486 or later. Before it, the server sent the
runner's calls (data file, schema, token refresh) to https, and every run
stopped at its first offer request with "Required scenario variable … is
empty or not set". On an earlier version, stay on `RUN_ISOLATION=local`.

The runner's memory is capped at 6 GB (`mem_limit` in `docker-compose.yml`;
one run takes about 80 MB, so 20 at once about 1.6 GB). To change it, set
`RUNNER_MEMORY_LIMIT` in `.env` (for example `RUNNER_MEMORY_LIMIT=4g`), then
`up -d`. When the cap is reached, Docker stops the runner: the runs in
progress fail, and the container restarts on its own.

The server reads and writes the runs' working folders as files of those
folders only: it never follows a link there, reads plain files of at most
100 MB, and always writes new files and folders (since 1.11.485). A report
that does not pass is left out of the run's artifacts, with a line in the
run's log.

What stays shared on purpose: the run's own provider token and its company's
data file, which the run needs; and runs that execute at the same moment share
the runner container. On Kubernetes or OpenShift, each run can have a pod of
its own (`RUN_ISOLATION=pod`): *OSCAR - Kubernetes and OpenShift Deployment
Guide*, section 10a.

No container holds the Docker socket (#1434). The restarts of an unhealthy
container are a systemd timer of the host (*Server Admin Guide*, 13.8),
Alloy reads the containers' log files, and `watchtower` is gone: the
release workflow starts the image it built through the pinned deploy key
above. The check of section 2 lists nothing.

### 4.2 Still open

- (Closed by #1446.) The `oscar` and `oscar-runner` containers' root file
  systems are read-only on the VPS too: what they write is on `./data`, the
  `run-workspaces` volume, Alertmanager's volume and a `tmpfs` on `/tmp`
  (HOME too). On Kubernetes since #1441. The CI proves both with real runs.
