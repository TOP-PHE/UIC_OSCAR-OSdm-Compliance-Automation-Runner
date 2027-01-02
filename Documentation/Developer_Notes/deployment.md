# Deployment and operations

The VPS (Docker compose, promotion by digest, backups, compression at the proxy, restarts) and Kubernetes or OpenShift (one pod, k3s on one machine, the run pods' network, monitoring); secrets read from files. Code: `OSCAR_Deploy/`.

- **A secret may come from a file** (#1430, 1.11.584): `NAME_FILE` for
  every secret of the `.env` (`SECRET_NAMES` in `utils/secretFiles.js`),
  read by `loadSecretFiles()` in `server.js` right after dotenv, before the
  required variables are checked; both `NAME` and `NAME_FILE` is refused.
  **A new secret read from the environment goes in `SECRET_NAMES`**, and in
  the runner agent's `SERVER_SECRETS` (with its `_FILE` name) if the
  agent must not see it. `docker-compose.secrets.yml` (optional) mounts
  files from `OSCAR_Deploy/secrets/` (git-ignored); backup and restore carry
  that folder.
- **The disaster-recovery status is read only** (#572, 1.11.353). The host
  scripts write `data/backup-status.json` through
  `OSCAR_Deploy/scripts/oscar-backup-status.sh` (`backup-ok`, `backup-failed`
  from `oscar-backup.sh`'s exit trap, `schedule` from
  `oscar-backup-schedule.sh`, `drill` by hand): dates, a size, counts and the
  frequency, never a path, name or secret. `GET /v1/admin/backup-status`
  (`utils/backupStatus.js`) answers only the members it knows, each checked;
  the Admin Dashboard draws it with text only. **Never add a route that
  creates, schedules or downloads a backup**: the archive holds
  `ENCRYPTION_KEY` and every tenant's data (#572), and
  `admin-backup-status.test.js` fails on any other backup path or method.
  `backup-status.test.js` runs `oscar-backup.sh` with stub `sqlite3`, `gpg`
  and `docker` in `PATH` (the stub gpg writes what tar sends, so the test
  lists the archive's members). **A backup copies only the database first**
  (2026-11-08): the data files and reports are read in place and streamed
  through tar and gpg into a hidden `.part`, renamed when whole. The old
  copy-then-compress-then-encrypt needed three times `data/`'s size (close to
  60 GB free for 19 GB of data).
  The script refuses before writing when the snapshot and archive would leave
  less than `OSCAR_BACKUP_MIN_FREE_MB` free; tar's exit 1 (a file changed
  while read) is accepted.
- **Text answers are compressed by the proxy, never by OSCAR** (#1379). The
  server's one thread serves every page and every run, so it has no
  compression (`kubernetes-manifests.test.js` refuses the dependency). The
  archive of a batch's reports is not such an answer: its entries are
  compressed as the file is made, in the thread pool
  (`database-and-performance.md`, #1596). nginx:
  `gzip_types` in `OSCAR_Deploy/nginx/oscar.conf.example`. **Ubuntu's
  `nginx.conf` has `gzip on;` alone, which compresses `text/html` only**:
  production sent the 556 KB of `scenarios.js` and every JSON answer as they
  were until then. k3s: a Traefik `compress` Middleware
  (`overlays/k3s/compression.yaml`, nginx's types plus `text/html`; the Ingress
  names its middlewares in one annotation, comma-separated). ingress-nginx and
  OpenShift compress per controller, not per Ingress or Route: the guide says
  so, the files set nothing. The job `nginx` of `ci-kubernetes.yml` runs
  Ubuntu's nginx with the example in front of a stand-in, and the k3s job asks
  Traefik for a compressed answer: neither Docker nor nginx is on the
  maintainer's PC. **An installed nginx is changed by hand**: the example is
  copied once, at installation. On production it was done with a file of its
  own, `/etc/nginx/conf.d/oscar-compression.conf`, holding the `gzip_*` lines
  without `gzip on;` (Ubuntu's `nginx.conf` has it at the http level, and a
  second one there is a duplicate): the guide gives that command. A `grep -r`
  over `sites-enabled` reads nothing: it does not follow the links there.
  **Production's `oscar` container is made from two compose files** (the base
  one and the metrics overlay, which gives it the volume it shares with
  Alertmanager): create it again with both, never a bare `docker compose up -d
  oscar`. The container's label `com.docker.compose.project.config_files`
  names them; the installation guide's two lines read it (#1397).
- **The VPS's proxy keeps its connections to the server, and is the one that
  closes them** (#1727). `oscar.conf.example` names the server in an
  `upstream` block with `keepalive`, and its `location /` asks it in HTTP/1.1
  with an empty `Connection` header. A `proxy_pass` to the address, or a
  `Connection` header of any other value, opens a connection for each request:
  on Ubuntu's nginx 1.24, ten requests of one browser connection were ten
  connections to the server before, and one since.
  - **The upstream's `keepalive_timeout` stays under the server's
    `KEEP_ALIVE_TIMEOUT_MS`** (60 s under 95 s), with ten seconds between
    them at least: a request sent on a connection the server has just closed
    is answered 502. `nginx-example.test.js` reads both figures; the CI job
    sees the proxy close an idle connection after 60 s.
  - **The `Connection` header is empty while OSCAR has no WebSocket and no
    server-sent events.** A test reads `src/` and `public/` for either. The
    day a page has one, its location gets `Upgrade` lines of its own, as
    Grafana's has (`oscar-metrics.conf.snippet`).
  - **HTTP/2 is `listen … ssl http2;` on Ubuntu 24.04's nginx**, the form of
    nginx up to 1.25.0, which refuses `http2 on;` (`unknown directive`).
    certbot writes the listener, as `listen 443 ssl;`: the guide's one `sed`
    adds the word. The CI job runs that command on a listener written as
    certbot writes it, and fails the day its nginx accepts `http2 on;`, which
    is the day to change the form.
  - **What nginx buffers is measured with a reader on a link of Ethernet's
    packet size, never over the loopback.** Over `lo` (packets of 64 KB) the
    kernel takes megabytes for a slow reader, and nginx writes no temporary
    file whatever its sizes. Through a veth pair (1500 bytes), answers of
    573 KB, 930 KB and 2.4 MB each went through a file with nginx's own sizes
    (36 KB), a fast reader's too; with the example's (1 MB), the last one
    only. The file is removed from its folder as soon as it is opened: it is
    seen in `/proc/<worker>/fd`, or by the `warn` line of the error log,
    which Ubuntu's `nginx.conf` does not write (its level is `error`).
  - **The CI job's stand-in is a Node server with the server's own
    time-outs** (`OSCAR_Deploy/nginx/ci/stand-in.js`), which says on each
    answer the connection it came on, and lists who closed each. Python's
    `http.server` answered in HTTP/1.0 and kept nothing. Node's own agent
    reads an answer's `Keep-Alive` header and closes first; nginx does not: a
    test of "the server closes" uses a bare socket.
  - **A count of lines in a file that has comments is anchored at the line's
    start**: the example quotes the listener it tells to write, and
    `grep -c 'listen 443 ssl http2'` counted two.
  - **A request of a CI step to this machine under a made-up name says
    `--noproxy '*'`**: with `--resolve` alone, a proxy the environment names
    is asked instead.
  - **A CI step that gives nginx a new port looks that the port is free, and
    that nginx has it after the reload.** GitHub's runner held 443 at the
    step's first run: nginx could not bind it, the reload left what was
    served before, and the only word of it was in nginx's error log
    (`bind() to 0.0.0.0:443 failed`). The step takes 443, or the next port
    free, and says which program holds a port it leaves.
  - **The daily check of the host reads a `proxy_pass` to an upstream block**
    that holds OSCAR's port (`proxy_upstreams()`), as one to the address. An
    installed check is installed again before the site is changed: the one
    before reads `no_proxy_block_found`, which is alerted. A name with another
    character than letters, digits, `_`, `.` and `-` is not read, so that no
    name is a regular expression of its own.
- **Under `pipefail`, a text is given to `grep -q` by a here-string, never by
  a pipe** (#1701). `printf '%s\n' "$text" | grep -q …` reads "not found" when
  grep leaves at its first match while printf still writes: printf is stopped
  by SIGPIPE, and the pipe's status is its 141. Now and then with a short
  text, every time with one longer than a pipe holds.
  - **It gave the daily host check a wrong `differs`** (the firewall's line),
    once, in a required job; the same could be mailed from a host.
  - `grep -q … <<< "$text"` has grep's status alone; for a list,
    `<<< "$(printf '%s\n' "${list[@]}")"`.
  - **A test of such a line gives it a long text** (300 KB makes it sure, also
    under Git Bash), with what is looked for in its first lines:
    `host-check-script.test.js`, which also refuses the form in every script
    of `OSCAR_Deploy/scripts` and `OSCAR_Deploy/kubernetes/ci` that sets
    pipefail.
  - A writer that is another program writing once (`docker ps … | grep -q`)
    and a `printf '%s'` of one line are left as they are.
  - **The workflows follow the same rule** (#1713). A step that names no
    shell runs under `bash -e`, without pipefail; the steps that looked
    through a text this way all set it themselves (`set -euo pipefail`).
    In `promote-release.yml` a wrong "not found" for the `deployed …` line
    would have failed a promotion that deployed; in `ci-kubernetes.yml` the
    look for nginx's version in an error page would have passed for
    nothing. `workflow-scripts.test.js` refuses `printf` or `echo` piped
    into a `grep -q` in any workflow's script, one short value included
    (one write, so never wrong, but one rule is easier to hold).
  - **The cluster's Alloy has `--disable-reporting` too** (#1713), as a
    Docker host's.
- **A Docker host's logs are sent to Loki by Alloy** (#1698; Promtail until
  then, which gets no new image). `OSCAR_Deploy/alloy/config.alloy`, service
  `alloy` of the metrics overlay: root, for the log files Docker writes; on
  `monitoring` alone, no host port; `--disable-reporting`; Prometheus's job
  `alloy` at `alloy:12345`, alert `OscarAlloyDown`.
  - **The proof is the CI job *Docker host***: it makes Loki and Alloy from
    the compose files on real Docker (`docker compose create`, then `up -d
    --no-deps`), and asks Loki for each test line under its labels.
    `docker-socket.test.js` reads Alloy's file as text (`bodyOf()`,
    `settingsOf()`): it has no parser here, and neither Docker nor Alloy is
    on the maintainer's PC.
  - **Never `tail_from_end`**: a new container's file is found up to ten
    seconds after its first lines (the server's start-up lines, after each
    deployment), and they would be skipped.
  - **A host moves from Promtail by its positions**: `legacy_positions_file`
    and the `promtail-data` volume, mounted read-only, taken once at Alloy's
    first start while it has no positions of its own. The CI job writes such
    a file and asks that the line before it is not sent again. Both can go
    once no host runs Promtail.
  - **A stage's `source` may be a label of the entry** (`filename`), as with
    Promtail: the CI's container without a name gets its id from it
    (Alloy's documentation does not say so).
  - **A list of settings that spans lines ends each line with a comma, the
    last one too**: Alloy refuses the file otherwise ("missing ',' in field
    list"). The first CI run found it; a test holds it since.
  - **A line read back from Loki is compared without a line break at its
    end**: Docker's file keeps one in each line it logs, and the CI check
    strips it in case it is sent on (whether Alloy sends it was not looked
    at).
  - **A promotion does not make the monitoring again**: a change of a
    monitoring service needs its step in the guide (*Server Admin Guide*,
    13.20), and until then the daily host check says `differs`.
- **Loki keeps the logs one year and deletes none on request** (#1727,
  #1754): `limits_config.retention_period` in
  `OSCAR_Deploy/loki/loki-config.yaml`, the one file a Docker host and a
  cluster read, applied by the compactor. Until #1727 nothing was removed,
  on the disk a Docker host shares with the database; #1727 set 30 days, a
  proposal made before anything was measured, and #1754 one year
  (maintainer, 2026-12-27: production's logs of seven and a half months
  took 50 MB). The copy of the audit lines the server writes in its log is kept
  as long as the logs: the guides say so.
  - **Loki 3 refuses retention without `compactor.delete_request_store`**,
    and does not start. `-verify-config` on the pinned image says it in a
    second: `docker run --rm -v <file>:/etc/loki/loki-config.yaml:ro <image>
    -config.file=/etc/loki/loki-config.yaml -verify-config`.
  - **With retention on, Loki's own deletion mode serves
    `/loki/api/v1/delete` to whoever reaches it**: answered 204 on 3.7.11,
    and Loki has no sign-in. Grafana's data source refuses the request, but
    the test of a webhook contact point, which an Editor may write, sends it.
    `deletion_mode: disabled` answers 403. The CI job asks.
  - **`disabled` makes Loki 3.7 write an error and a warning at every query**
    ("deletion is not available for this tenant"; `gennumber_loader.go` keeps
    nothing after an error and asks again). No setting stops it. On a Docker
    host Alloy leaves those two lines out (`stage.match`, after the labels it
    selects on and after `stage.output`, so that the line is the container's
    text), and counts them. A cluster's Alloy reads the namespace `oscar`
    only.
  - **A trial of the removal reads the disk and the compactor's figures,
    never a query.** Shortened to `24h`, `1m` and `1m`, the pinned Loki took
    a line five days old out of its index at the first pass after that index
    had reached the store (15 minutes after the line was written, without a
    restart), and its file off the disk two minutes later. The line was still
    answered for 20 minutes after the pass, from Loki's memory. After a
    restart it is answered again, from the ingester's journal.
  - **The retention is applied ten minutes after the start, then every
    quarter of an hour** (`compaction_interval: 10m`): no CI job waits for
    it. The job *Docker host* reads `/config`, which is what Loki runs with,
    once `/ready` answers: it says 503 for Loki's first twenty seconds or so
    (the ingester waits 15 s), and a step that asks at once fails.
  - **Loki and Alloy read their file at their start, and a promotion makes
    neither again**: `up -d --no-deps --force-recreate loki alloy` with the
    compose files of the running server (Server Admin Guide, 13.23).
  - **Loki prints a period in its largest whole unit, a year being 365
    days** (`model.Duration` of prometheus/common; years and weeks only
    when nothing is left over): `365d` reads `1y` on `/config`, `168h`
    reads `1w`, `721h` reads `30d1h`. The file says `1y`, so that the CI
    step compares Loki's answer with the file's own text, and `hoursOf()`
    of `loki-retention.test.js` knows the units.
  - **One search covers `max_query_length`, 30 days and an hour, whatever
    the period** (Loki's default, `721h`). The file leaves it: the admin
    guide says the year is read a month at a time, and the CI step reads
    the value from `/config`. Raising it is a change to measure first, on
    a server that holds a year of logs.
  - **A change of the period is a release**: a Docker host's checkout moves
    to the release a promotion names, and a file changed on the host only
    makes the daily check report the checkout as differing. Release
    2026.737 carried this file alone, with the server version unchanged.
- **No container mounts the Docker socket** (#1434): restarts of unhealthy
  containers are a host timer (`scripts/oscar-autoheal.sh`, installed to
  `/usr/local/sbin` by `oscar-autoheal-schedule.sh`), and Alloy reads the
  containers' json-file logs, whose lines name their container through the
  compose files' shared `logging` block (`x-logging`, one per file: **a new
  service names `logging: *logging`**). `docker-socket.test.js` and the CI
  job *Docker host* hold it.
- **The VPS's `oscar` and `oscar-runner` containers are read-only** (#1446,
  as on Kubernetes since #1441): `read_only: true`, a `tmpfs` on `/tmp`,
  `HOME=/tmp`. **A new place they write is a volume first**, or it fails with
  `EROFS`. The kind job runs the real compose file (isolated mode, the job's
  image, `smoke.sh` with `OSCAR_CONTAINER=oscar`) and checks it.
- **The volume the server shares with Alertmanager is the server's to write;
  Alertmanager only reads it** (#1649, 1.11.655; VPS with the monitoring
  overlay). Docker gives a new, empty volume the content and the owner of the
  image folder it is first mounted on, so:
  - the server image makes `/etc/oscar-managed` and gives it to uid 1000
    (group 0 with the owner's rights, read by the others), and Alertmanager
    mounts `alertmanager-config` read-only and `nocopy` (long syntax):
    whichever container is created first, the folder is the server's and
    nothing of Alertmanager's image is in it. **A volume a container writes
    and another's image has a folder for is mounted `nocopy` by the other.**
  - **No `depends_on` between the two**: created before its file is written,
    Alertmanager ends and `restart: unless-stopped` starts it again.
  - The server's start is `seedAtStart()` (`utils/alertmanagerConfig.js`):
    the file from Server Config, or, with no mail server or no recipient,
    `silentConfig()` (one `null` receiver) written with an exclusive create
    (`wx`): **only where no file is; a file that is there is never replaced
    by the one that sends nothing**. The button (`applyConfig()`) writes
    nothing when nothing is set. The file is written before the function
    first waits, so before the server answers a request. What the file says
    of the connection to the mail server is in `access-and-sessions.md`, on
    OSCAR sending on an encrypted connection (#1765).
  - `alertingFile()` is what Server Config says: the state read from the
    file's first two lines (`OSCAR_MARK`, `SILENT_MARK`: change a mark and
    files written before read as not OSCAR's), whether the server's user can
    write it, and the reason of the last write or reload that failed, kept in
    memory. `server_info.alerting_file`, file mode only. **A new state gets
    its words in `alertingFileNote()` (`public/js/admin.js`) and its row in
    the Server Admin Guide's 14.7**: `ui-scripts.test.js` and
    `alerting-volume.test.js` hold the three together.
  - A volume made before keeps its owner: the guide's step is `chown
    1000:65534` of the folder and the file **on the host** (the container
    has no capability to do it).
  - Docker's part cannot be tried on the maintainer's PC:
    `kubernetes/ci/alerting-volume.sh`, started by `smoke.sh` when
    `OSCAR_CONTAINER` is set (the kind job's compose step), reads the mounts
    from `docker compose config` and tries both orders on a new volume, then
    a volume holding Alertmanager's own file and the guide's step.
- **The alert chain is watched by rules of its own, and one alert that always
  fires is mailed once a week** (#1655, 1.11.657; VPS with the monitoring
  overlay). Prometheus reads Alertmanager, Loki and Alloy too
  (`prometheus/prometheus.yml`: each job names a service of
  `docker-compose.metrics.yml` at the port its command or configuration
  file gives, on a network Prometheus is on), and the group
  `oscar.alert-chain` of `oscar-alerts.yml` reads those jobs and
  Prometheus's own.
  - **A metric name of a rule is read in the source of the pinned version**,
    not remembered: Prometheus v3.17.0 (`notifier/`, `rules/group.go`) and
    Alertmanager v0.35.1 (`notify/metrics.go`, `config/coordinator.go`).
    Since 3.16 `prometheus_notifications_errors_total` and `…_dropped_total`
    carry an `alertmanager` label. Read again at the move from v3.16.0 to
    v3.17.0 (2026-12-22): the four files of `notifier/` are the same, and
    `prometheus_rule_evaluation_failures_total` keeps its one label,
    `rule_group`. A new pin is a new reading:
    `ci/alert-rules.sh` looks for each figure, with its labels, in what the
    pinned images really answer.
  - **A labelled counter is summed before it meets another condition**
    (`sum without (alertmanager)`, `sum without (integration, reason)`): one
    alert whatever the reason or the Alertmanager. The conditions of
    `OscarAlertsNotReachingAlertmanager` are joined by `or`, which compares
    label sets without the metric's name: one alert, not one per condition
    (two alerts with the same labels would fail the rule's evaluation).
  - **The alert that always fires has a severity of its own**
    (`OscarAlertingHeartbeat`, `vector(1)`, `severity: heartbeat`): an
    `info` alert is never mailed. `WEEKLY_TEST` in `alertmanagerConfig.js`
    is its route in `renderConfig()`: `alertname =~
    "OscarAlertingHeartbeat|Watchdog"` to the administrators,
    `active_time_intervals` naming a `time_intervals` entry (Monday 08:00 to
    09:00; no `location` is UTC) and `repeat_interval: 2h`. **The repeat
    interval is longer than the window**, so one e-mail per window (read in
    Alertmanager's `TimeActiveStage` and `DedupStage`; nothing here runs an
    Alertmanager for a week). The route stands before `severity = "info"`;
    `InfoInhibitor` alone goes to `null` before it. The two example files
    hold the same route and interval.
  - **The annotations of these rules hold no `{{ }}`**: `promtool test
    rules` compares an alert's annotations whole, and the unit tests
    (`prometheus/tests/alert-chain.test.yml`) give them word for word.
    `alert-chain.test.js` fails when they differ, when an alert has no case
    that fires or none that does not, and when the guide's tables miss one.
  - **On a cluster the group is left out** (`DOCKER_HOST_GROUPS` in
    `monitoring/generate-rules.js`): its rules select a Docker host's job
    names, the chart kube-prometheus-stack has its own rules for
    Alertmanager and Prometheus, and its own `Watchdog`, which the same
    route mails. `monitoring/oscar/loki-service-monitor.yaml` and Loki's
    network policy give Prometheus Loki's figures (the chart's `TargetDown`
    then covers it); Alloy shows its figures to its own pod only. The
    Secret is the administrator's: made again once (k3s guide 8a, step 1).
  - **An installed VPS restarts Prometheus once** (Server Admin Guide,
    14.8): `prometheus.yml` is read at start. The server writes
    Alertmanager's file at its own start; a file from before 1.11.657 mails
    the heartbeat by the default route, every `ALERT_REPEAT_WARNING`.
  - No Prometheus, Alertmanager or Docker runs on the maintainer's PC:
    `kubernetes/ci/alert-rules.sh`, started by `smoke.sh` like
    `alerting-volume.sh`, runs `promtool check config`, `check rules` and
    `test rules`, renders the configuration in the server image and gives it
    to `amtool check-config` and `amtool config routes test --tree` (the
    tree names the route taken: the receiver alone does not tell the weekly
    route from the default one), then starts the four services as the
    compose file does. **`ci-kubernetes.yml` starts on
    `OSCAR_Deploy/prometheus/alerts/**`, not on `prometheus/prometheus.yml`
    nor `prometheus/tests/**`**: a change of those two alone does not start
    the job. Its step 4 (#1767) has the pinned Alertmanager's own program
    and the server's mailer send to a stand-in mail server, in a container
    without network: `access-and-sessions.md`, on the alert e-mail tried in
    CI.
- **The alert on failed runs reads the runs that are not the registered
  simulator's; the server tells them apart in a counter of its own** (#1827,
  1.11.719). A run that ends is counted in `oscar_runs_total{status}` as
  before, and in `oscar_runs_by_endpoint_total{endpoint, status}`:
  `simulator` when its company or provider has an OSDM endpoint that is an
  address of the simulator registered on the server, `other` for every
  other run. `OscarRunFailureRateHigh` reads `endpoint="other"`, on a Docker
  host and in the cluster's copy. A batch of the simulator's error
  simulations ends FAILED by design: 39 runs of 50 fired the alert on
  2 January 2027 with nothing wrong (the maintainer's decision, that day).
  - **A counter of its own, not a second label on `oscar_runs_total`.**
    `OscarQueueStuck` sets `oscar_queue_depth`, which has no label, against
    that counter summed without `status`: a label more, left in the sum,
    matches nothing, and the alert never fires again (the fault of #1286).
    Nor a count of the simulator's runs taken away from the total: the rule
    would divide one difference of two rates by another.
  - **An address is the simulator's by `isSimulatorAddress()`** of
    `services/simulatorAdmin.js`: the same host and port as the registered
    address, under its own path, the administration path left out. The
    registered address is read at each call.
  - **Where a run went is read when it ends, and nothing is kept**
    (`endpointOf()` of `utils/companyRunMetrics.js`: the company's
    `api_base`, then the registered address, two reads by key and nothing
    parsed). A company moved from the simulator to its own system counts
    from its next run. The labels of #1017 are kept until the next start:
    that would not do here.
  - **A run that cannot be placed is `other`**: a company that is not
    found, a read that fails, a server with no registered simulator. The
    alert counts what it cannot place.
  - **What it gives up:** an outage of the simulator no longer fires this
    alert. *Production smoke · OSCAR API* runs simulator scenarios through
    production every morning and after each promotion, and fails by itself.
    `OscarQueueStuck` still reads every run: a simulator's run ending is a
    run ending.
  - **The rule reads a metric the server writes since 1.11.719**: beside an
    older server it has no series and never fires. On a Docker host the
    rule files come with the checkout, and Prometheus reads them when it is
    told to (`docker exec oscar-prometheus kill -HUP 1`), after the
    promotion.
  - `run-endpoint-counter.test.js` loads the server and sends the queue's
    two events; ten changes that each take a part of it away fail it.
    `prometheus/tests/run-failure-rate.test.yml` is the rule's own test
    for `promtool`, run in CI; the Jest file holds its annotations to the
    rule's.
- **On a Docker host, the machine itself checks once a day that what runs is
  what the release published; the server only reads the result** (#1670,
  1.11.664). `OSCAR_Deploy/scripts/oscar-host-check.sh`, installed as
  `/usr/local/sbin/oscar-host-check` by `oscar-host-check-schedule.sh` (a
  copy of root's outside the checkout and a daily systemd timer, like the
  restarts of #1434), writes `data/host-check.json`: eight lines (`image`,
  `checkout`, `scripts`, `containers`, `proxy`, `ssh`, `firewall`,
  `alerting`), each `ok`, `differs`, `unknown` (it could not be read) or
  `skipped` (the host's `OSCAR_HOST_CHECK_SKIP`), with words of fixed lists,
  names of containers and scripts, and a count. `utils/hostCheck.js` reads
  it: `viewOf()` answers only what it knows, each member checked, and
  `measuresOf()` feeds the gauges `oscar_host_check_*`, read at each scrape.
  `GET /v1/admin/host-check` answers it, and the Admin Dashboard's card *This
  host* (`public/js/host-check-card.js`) draws it as text.
  - **Never add a route that starts the check or changes what it looks
    at**: it is the machine's, so that a session of OSCAR can neither run it
    nor quiet it. `admin-host-check.test.js` fails on any other path or
    method, and on a file of `src/` that names the result besides the four
    that read or describe it.
  - **The script changes nothing but its own result.** It asks docker for
    `inspect`, `ps` and `compose … config --images` only, and git through
    `--no-optional-locks` (it must not write the checkout's index).
    `host-check-script.test.js` reads the script for anything else.
  - **git reads the checkout as the checkout's owner** (#1721). The checkout
    is the deploy user's and the check is root's: `check_checkout()` reads
    the folder's owner (`stat -c '%u:%g'`) and, when the caller is another
    user, runs git through `setpriv --reuid … --regid … --clear-groups` with
    an environment that names no git settings of the caller's (`HOME` and
    `XDG_CONFIG_HOME` that do not exist, `GIT_CONFIG_GLOBAL=/dev/null`). No
    `safe.directory` is given any more: the owner reads its own checkout.
    Run by the owner, or in a checkout of root's own, git is run as it is.
    `setpriv` is util-linux's; where it cannot be run the line is `unknown`
    (`not_a_checkout`). The tests of that pass need root and another user's
    checkout: they run where the tests are root's, and are skipped in CI.
  - **A result is made in a folder the script alone writes, given its mode
    there, then moved into the data folder** (#1721;
    `oscar-host-check.sh` and `oscar-backup-status.sh`). The data folder is
    the server's user's. The file is written under `mktemp -d` in `/run`
    (where the caller may write there, else the temporary folder), `chmod
    644` there, moved to the data folder under a name of its own (`mv -fT`:
    a rename, or from another file system a new file under a name that must
    not exist), then renamed to the result's name: that name holds a whole
    result at every moment, and nothing is written, and no mode is changed,
    through a name of the data folder. **A new script of root's that leaves
    a file in `data/` does the same**; `host-check-script.test.js` and
    `backup-status.test.js` read the two scripts for a redirection or a
    `chmod` that names the data folder.
  - **A new line of the check** is its `check_<line>()` in the script and
    its id in the script's `CHECK_LINES`, its id in `LINES` and its words in
    `CODES` of `utils/hostCheck.js`, its label and sentences in the card,
    its row in the Admin Guide (13.15): `host-check-script.test.js`,
    `host-check-card.test.js` and `host-check-alerts.test.js` hold them
    together.
  - **What the installation shows of a pass is the pass whole; the schedule
    script holds no number of lines** (#1824). `install` notes the instant
    before it starts its first pass and shows what the journal took since;
    `status` shows the last lines of the form the check prints, as many as
    `CHECK_LINES` has words in the copy root runs. Both held a count ("the
    last ten", "the last twelve") from the time the check had eight lines:
    with eleven, the installation showed ten and the check was thought to
    have lost one. So a new line of the check changes nothing in
    `oscar-host-check-schedule.sh`. `host-check-script.test.js` runs that
    script on a stand-in machine (`sudo`, `install`, `tee`, `systemctl`,
    `docker` and `journalctl` first in `PATH`) and refuses
    `tail -n <a number>` in it.
  - **A shell script names none of its variables like one bash writes by
    itself** (#1680). bash writes the window's height in `LINES` and its
    width in `COLUMNS` after each command it starts, when its error output
    is a terminal (`checkwinsize`, on by default in a script too since bash
    5.0); `SECONDS` counts, `RANDOM` is drawn at each read. The check kept
    its lines in `LINES`: started by systemd, and by every test, it worked;
    started by hand from a terminal it ended on `unbound variable` and wrote
    no result (production, 2026-12-23). `shell-own-variables.test.js`
    refuses such a name in every `*.sh` and in the workflows' scripts.
    `host-check-script.test.js` runs a pass in a terminal made by
    util-linux's `script` (Linux only, so in CI; a terminal made without a
    window has no size, hence its `stty rows … cols …`), after a control
    that shows bash does replace `LINES` there. **A script a person starts
    by hand is tested from a terminal too**: without one, a test runs it as
    a timer does, not as a person does.
  - **What cannot be read is `unknown`, never `ok`**, and is alerted like a
    difference (`OscarHostCheckDiffers`). No result of the last two days is
    `OscarHostCheckNotRun`, which also fires where the check was never
    installed. Both are the group `oscar.host-check`, a Docker host's only
    (`DOCKER_HOST_GROUPS` of `generate-rules.js`): a cluster has no such
    check, and the card stays hidden there (`GET /v1/admin/deployment`).
  - **nginx is read from `nginx -T`, which prints each file under a line
    that names it** (an included file is not put in the place of its
    `include`): the awk of `proxy_blocks()` starts again at each file and
    follows nginx's own rule, that a block which sets any `proxy_set_header`
    takes none from the levels above. An image is compared without its tag
    when it names a digest (`plain_image()`).
  - **The shell tests take 12 minutes under Git Bash on Windows**
    (`OSCAR_TEST_BASH=1`) and seconds on Linux: run them alone, in the
    background.
- **On a Docker host the kernel can note where the runs' container connects
  to; the daily check compares it with what OSCAR knows** (#1685, 1.11.669).
  Opt-in: `OSCAR_Deploy/scripts/oscar-run-destinations.sh install`, never a
  release's doing.
  - **The server's part is a file**, `data/run-destinations.txt`
    (`utils/runDestinations.js`, started by `server.js`): `written <instant>`,
    `runs_last_day <n>`, `host <name> <port>` lines, from `companies.api_base`,
    `tester_credentials.token_url`, the `api_base_used` of the runs of three
    days and `APP_URL`. A host name and a port, nothing else of an address.
    Written only where `applies()`: `RUN_ISOLATION=isolated` and no cluster.
    **A new kind of address a run legitimately reaches goes in
    `knownAddresses()`**, or every host that installed the noting gets an
    alert.
  - **The host's part** is nftables rules without a verdict in a table of
    their own (`inet oscar_run_destinations`: two sets with a 2-day timeout,
    updated for each new connection from the runs' subnet to outside it), a
    15-minute timer (`refresh`: the rules for the subnet as it is, the names
    resolved and remembered three days in `/var/lib/oscar-run-destinations`),
    and `check`, which prints one line `<state> <code> <count>`. `since`
    there is the instant the table was last made (an installation, a
    restart of the machine): "runs were made and nothing was noted" is
    concluded only a day after it, or the first check after an installation
    raises an alert for the runs of the day before. **The rules
    file declares the table and its sets and never deletes them**: declared
    again as they are they keep their elements, so a network made again loses
    nothing that was noted.
  - **It is the daily check's ninth line**, `destinations`
    (`check_destinations()` in `oscar-host-check.sh` takes only the words it
    knows, a count that is a number, never an address). The result's
    `format` is 2. **A line added to the check needs its format**:
    `LINE_SINCE_FORMAT` in `hostCheck.js` makes a result of an earlier format
    read `skipped / older_check` for it, where `not_reported` would raise
    `OscarHostCheckDiffers` on every host at the release, before anyone can
    install the new check.
  - `oscar_run_destinations_unknown` and `OscarRunDestinationsUnknown`
    (critical) are a group of their own, `oscar.run-destinations`, in
    `DOCKER_HOST_GROUPS` (the cluster takes none): `host-check-alerts.test.js`
    pins `oscar.host-check` to its two alerts.
  - **Tests run the script on a stand-in machine** (`run-destinations-script.test.js`:
    docker, nft, getent, systemctl and id are commands of the test). What they
    cannot hold is that the rules note a connection on a real kernel: the
    script's `selftest` proves it on the machine (one connection from the
    runs' container to 192.0.2.1 port 9, looked for among what was noted),
    and an installation ends with it. `nft -n -j` is read by `python3`, and an
    element the reader does not know fails the reading: a destination is
    never passed over.
  - A container's name lookups go to Docker's own resolver. Where that one
    asks the host's resolvers **from the container's network**, they are
    among what is noted: port 53 of a resolver of the host's resolv.conf
    files is expected (`resolvers()`). **On production it asks from the
    host**, and no line of port 53 is noted (seen 2026-12-24, Docker 29,
    systemd-resolved; #1691): never write that a resolver line must show.
- **On a Docker host a timer reads in the journal the sessions sshd accepted,
  and each one a person opened ends in one e-mail; nothing of it is where a
  session is opened** (#1818, 1.11.718). Opt-in:
  `OSCAR_Deploy/scripts/oscar-ssh-sessions.sh install`, never a release's
  doing. The way is the one the daily check has: a file the host writes, the
  server reads it, a gauge, a rule, Alertmanager. No second sender on the
  host.
  - **Never put a part of it where a session is opened**: no PAM module, no
    line of `sshd_config`, no program a login starts. The hosts accept keys
    only, so a fault there is a host nobody reaches. The script reads, within
    a minute, the line sshd wrote by itself
    (`journalctl _UID=0 _COMM=sshd _COMM=sshd-session`: the writer as the
    journal notes it, never a word of the line). `ssh-sessions-script.test.js`
    reads the script for any file of sshd or of PAM; the CI job compares
    `/etc/ssh`, `/etc/pam.d` and `sshd -T` before and after, and opens a
    session with the reading broken on purpose.
  - **The host's part.** The place in the journal, and a list of 30 days, are
    root's in `/var/lib/oscar-ssh-sessions`; `data/ssh-sessions.json` holds
    the sessions of a person for six hours from the pass that read them, the
    last 50. A pass writes the list, then the result, and the place in the
    journal last: lines read twice are one session, lines passed over would
    be none. A value goes on only in the form `hostSessions.js` has for it
    (`FORMS`, pinned to the script by a test), else it is written `unread`:
    the session is told all the same, never dropped.
  - **A promotion's session is told apart by its key, sends no e-mail, and
    there is no setting for it.** The fingerprint sshd wrote is looked for
    among the account's authorized keys, in the files sshd names for that
    account (`sshd -T -C user=<account>`). It is a promotion's only when
    every line that holds the key gives it the one deploy command, closes
    forwarding (`restrict` or `no-port-forwarding`: a session that forwards a
    port runs no command) and, beside them, holds options that narrow a
    session; a session signed in with a certificate is a person's; whatever
    is not read that way is a person's. Such sessions are listed by `show`
    and counted by the daily check, in one line of the card.
  - **A key's line is read as it was when the session was opened, in files
    read whole.** The pass reads the file up to a minute after the session
    was opened: so the file system is asked when the file was last changed
    (`stat -c %Z`, the change time the file system itself keeps), and a
    promotion's key counts only for a session opened after that instant,
    the very second left out. The file is opened once:
    what is read and what is asked are of the same open file, and it is
    asked once the file is read. A file is read to `MAX_KEYS_BYTES`, an
    account's files to `MAX_KEYS_LINES`: where they hold more, or the file
    system says no instant, no key of the account is a promotion's. The
    doubt always goes to an e-mail. The tests' stand-in machine has a `stat`
    that answers "an hour ago", since its files are written a moment before
    the pass; one test removes it and runs on the file system itself.
  - **The lines of a pass are chosen by the whole opening of sshd's line
    (`ACCEPTED_LINE`, the form of `ACCEPTED_RE`), then counted.** A pass
    reads `MAX_A_PASS` sessions, the latest; a line that only holds the
    words is not among them. Never cut a list before it is read strictly.
  - **The server's part is `utils/hostSessions.js`, read for the metrics and
    by nothing else**: no route serves a session. One series a session
    (`oscar_host_ssh_session_opened`, its six labels are the session), and
    the rule is that series itself:
    `last_over_time(…[15m]) == 1`, so that a server that restarts or a scrape
    that fails does not end the alert and start it again, each start being an
    e-mail. Its route (`SSH_SESSION` in `alertmanagerConfig.js`) makes each
    session a group, sends nothing at the alert's end, and repeats after
    48 h: longer than the six hours and a quarter the alert lasts, shorter
    than the five days Alertmanager remembers what it sent.
    `OscarHostSshSessionsNotRead` says that the file is no longer written.
    The group `oscar.host-sessions` is in `DOCKER_HOST_GROUPS`; a cluster
    takes none of it. `host-sessions-alerts.test.js` holds the rules, their
    promtool cases, the route, the CI script and the guides together.
  - **A refused attempt sends no e-mail, neither one nor a series: the daily
    check carries a figure.** Its lines `sessions` and `fail2ban` came with
    format 3 (`LINE_SINCE_FORMAT`). The figure is the difference of the totals
    of fail2ban's `sshd` jail with those the result before kept
    (`fail2ban_totals`), while fail2ban is the same process; after a restart
    of fail2ban, its totals since that start. Three gauges give it to
    Prometheus, and no rule reads them: a test holds that.
  - **A gauge without a label always has a value**, so 0 reads as a count:
    "not counted" is a gauge of its own (`oscar_host_ssh_attempts_counted`).
    **A label without a value is no label** for Prometheus: a session signed
    in without a key has neither `key` nor `key_name` in what promtool
    expects, and the rule's words say `{{ if $labels.key }}`.
  - **In bash, a large count in an expression of `[[ =~ ]]` is slow**:
    `{16,12000}` cost a third of a second at each match, and a pass of 36
    sessions lasted ten minutes. A length is compared apart
    (`${#text}`). What a pass works out is kept for the pass in associative
    arrays, by a function that sets a variable: no `$( )` for each line of
    each file.
  - **The first pass of an installation waits for its turn** (`flock -w`):
    `enable --now` starts the timer's own pass, which holds the lock, and a
    pass that left at once had the installation say that no session was
    found.
  - **sshd set below `LogLevel INFO` writes no line for a session it
    accepts**: `check` reads `sshd -T` and says `sshd_not_logging`.
  - **The proof is the CI job *Docker host*** (`kubernetes/ci/host-sessions.sh`):
    sshd, the journal, systemd's timer, fail2ban and the daily check are the
    runner's own, then `session-mail.js` gives the file to the server's
    metrics, Prometheus and Alertmanager of the pinned images, and a stand-in
    mail server. The refused attempts come from a network namespace:
    fail2ban leaves the machine's own addresses out of its count. A session
    of that check is opened a second after the one before: two sessions of
    one account from one address in the same second are one series.
  - **The simulator's host and a cluster have none of it**: that host has no
    Alertmanager and no OSCAR server (its guide gives the commands that read
    its sessions by hand), and a cluster's nodes are its operator's.
- **At each run the server compares the collection it copies with the
  manifest its release published; it tells, it refuses nothing** (#1671,
  1.11.665). `src/utils/collection-manifest.sha256` (the collection's version
  and the SHA-256 of each file of `COLLECTION_DIRS` and `COLLECTION_FILES`,
  `run-pod/runLayout.js`) is in the server's image, which the folder of the
  machine cannot change. `utils/collectionFingerprint.js` (pure) holds the
  rules, `worker/collectionCheck.js` reads the folder: a file is hashed again
  only when its size, dates or inode changed, and checks asked at the same
  moment share one reading. States: `same`, `differs`, `other_version` (the
  folder's `VERSION` is not the manifest's: files not compared), `unreadable`,
  `not_compared` (pod mode, or no manifest). `noteCollectionCheck()` in the
  runner writes `runs.collection_check` and `collection_fingerprint`
  (migration 75) and, unless the state is `same`, one line of the run's log.
  - **The manifest is written by the release's pull request, not by each
    change of the collection**: `cd Oscar_Server && node
    scripts/generate-collection-manifest.js`, on a clean checkout.
    `collection-manifest.test.js` asks two things: the manifest's version is
    the collection of `compatibility.json`'s current release, and while
    `Bruno_Collection/VERSION` is that version, every file git tracks in the
    run's folders has the manifest's hash and no other file is named. So a
    change of the collection that does not move `VERSION` fails there, and a
    release PR that moves `current_release` to a new collection fails until
    the script is run. Between two releases `main` reads `other_version`.
    The release's pull request first places the changes that wait in
    `changes/` (#1725; `ci-and-dependencies.md`).
  - **A line end is not hashed** (`hashOf()` reads CR LF as LF): a Windows
    checkout writes CR LF, and the manifest must be the same from either
    machine. The hashes are then the SHA-256 of the bytes git holds.
  - **The manifest is kept as `sha256sum` prints its lines** (the hash, two
    blanks, the name; `manifestText()` / `manifestFrom()`), under comment
    lines for the version and the fingerprint: on a host `sha256sum --check`
    reads it as it is (the guide's command, which a test runs on Linux). **Do
    not make it JSON again with the name before the hash**: the secret scan
    reads a name such as "Access Token.yml" followed by a long value as a
    credential, and it reads every commit of a pull request, so a later
    commit does not clear a finding.
  - **What cannot be read is `unreadable`, never `not_compared`**, and is
    alerted with `differs` (`OscarCollectionDiffers`, critical): a folder
    made unreadable must not quiet the check. An entry a run would not copy
    as a plain file (a link, a folder in a file's place) is a difference, and
    so are more than 5,000 entries.
  - **The gauges make the comparison themselves at each scrape**
    (`currentCheck()`, a result of 10 s at most), so the alert follows the
    folder with no run started; `oscar_run_collection_checks_total{state}`
    counts each run's own, set to 0 for every state at start (a rule that
    reads an increase needs the series before its first run). The rules are
    the group `oscar.collection`, on a cluster too.
  - **A new folder or file a run copies** goes in `runLayout.js`'s lists:
    the check, the script and the test read them from there.
  - **On a development set-up** whose collection is the release's version, a
    file of your own left in the collection's folders (a data file git is
    told to leave out) reads `differs` at each run: it is true, and it stops
    nothing. The test of the manifest counts only what git tracks, so it
    passes there; the script that writes the manifest does not, hence "on a
    clean checkout".
  - **A file system dates a file to a few milliseconds**: a kept hash is used
    again only when the file's dates were two seconds old when it was read
    (`SETTLED_MS`), as git does for its index. Tests give the check a clock
    ten seconds ahead (`{ nowMs }`) when they need a hash to be kept.
- **The server's process names its heap with its memory limit, its thread
  pool, and the time its public listener keeps a connection** (#1719,
  1.11.676). None of the three is left to Node's defaults.
  - **The heap's ceiling is written beside the memory limit, in the same
    file**: `NODE_OPTIONS=--max-old-space-size=512` under `limits.memory:
    1Gi` (`base/deployment.yaml`), 1536 under k3s's 3 GiB
    (`overlays/k3s/server-memory.yaml`): half of the limit, which is what
    Node 24 took from it when nothing was named (measured under a memory
    cgroup: 1 GiB gives a ceiling of 560 MB, 512 of old space and its young
    generation; 3 GiB gives 1728). **A patch that changes the limit changes
    both**; `kubernetes-manifests.test.js` holds the two together and keeps
    384 MB outside the heap (SQLite's 64 MB of cache and 256 MB of memory
    map, and as much again as the cache).
  - **On a Docker host the `oscar` container has no memory limit, and gets
    none here** (not measured: the maintainer's call). Its ceiling is
    `OSCAR_HEAP_MB` (2048, what Node takes on a machine of less than 15 GB),
    which `docker-compose.yml` turns into `NODE_OPTIONS`.
  - **`UV_THREADPOOL_SIZE=16`** is in the container's environment
    (`settings.env`, `docker-compose.yml`): libuv reads it before any of the
    server's code runs, so setting it from the server would be too late.
  - **`KEEP_ALIVE_TIMEOUT_MS` (95000) and `HEADERS_TIMEOUT_MS` (100000)**
    are the public listener's (`utils/processSettings.js`, pure). The first
    is longer than the 90 s Traefik keeps an idle connection: the proxy
    closes it first. The second is longer than the first, as Node asks. A
    value that cannot be used is replaced by the default and said at the
    start: the server does not stay down for it.
  - **The internal listener keeps Node's own**: its callers are the runs'
    processes, which connect without a proxy and follow the time the server
    announces on each answer.
  - **The start says what the process was given**, in one line (`Process
    settings`): `heapLimitMb` is V8's own ceiling, not the number named.
  - **A run's processes get none of these**: `childBaseEnv()` hands neither
    `NODE_OPTIONS` nor `UV_THREADPOOL_SIZE` on (`process-settings.test.js`
    holds it), and the runner container names neither.
  - **This development machine sets `NODE_OPTIONS` itself**
    (`--max-old-space-size=8192`): measure a default with `NODE_OPTIONS=`
    in front of the command.
  - `server.js` keeps the text `httpServers.push(app.listen(PORT`, which two
    tests cut the file at; the time-outs are set on the line after the call.
  - Not measured: Traefik's `502`s over a batch, before and after (the k3s
    test machine was off).
- **Both images say `NODE_ENV=production`** (#221, 1.11.635), as the
  compose file and the manifests already did for the containers they start.
  What a developer's server alone does, and why a container started by hand
  must not be one, is in `access-and-sessions.md`.
- **Deploy:** VPS Docker image; `Bruno_Collection/` + `compatibility.json` are
  **bind-mounted, not baked into the image**. **The VPS checkout moves to the
  release the promotion names, and to no other** (#1510; until then, the
  newest `release-*` tag on `main`, so a promotion of 645 with tag 646
  already pushed took 646's collection): `refresh-collection.sh` (its
  installed copy) takes `release-YYYY.NNN`, then a digest or nothing, and
  refuses a request without a release, a tag `main` does not hold, and a tag
  behind the checkout; a later tag on `main` is a NOTE in its log.
  `promote-release.yml` sends its tag and digest; `refresh-collection.yml`
  (manual) asks for the tag. **A copy installed before refuses the new
  request** ("not an image digest"): the workflow says to install the new
  one (`auto-deploy-setup.md`, *Updating the installed script*). **The
  backup timer runs root's copy too**, `/usr/local/lib/oscar-backup/`,
  installed by `oscar-backup-schedule.sh`, whose `status` says when the
  checkout's file differs. `OSCAR_TEST_BASH=1` runs the shell tests of
  `deploy-by-digest.test.js` and `backup-schedule.test.js` on Windows under
  Git Bash. Deploy jobs name a GitHub environment (`production`: promote and
  refresh, `release`: auto-tag, `simulator`): **a new job that needs a deploy
  secret names its environment**, never a repository secret.
  `promote-release.yml` takes `release-YYYY.NNN` tags on `main` only, and
  event values reach scripts through `env:` only. **No `run:` script of any
  workflow holds a `${{ … }}`** (#1495, `workflow-scripts.test.js`): a step
  output, an input or the workflow's own `env` is read as an environment
  value. `auto-tag-on-release.yml` takes the server version and
  `current_release` only when written as `N.N.N` and `YYYY.N`, else it stops
  before tagging. **A workflow file is merged only while no auto-tag run
  waits** (a waiting run approved afterwards fails with GH013: releases
  2026.637 and 2026.638 were lost that way on 2026-11-29). Every `OSCAR_Deploy` image
  is pinned by digest (Dependabot `docker-compose`); the metrics overlay puts
  Grafana, Loki and Alloy on a `monitoring` network the `oscar` container
  is not on.
  **Production runs the digest the promotion built** (#1428): the deploy
  step sends `steps.build.outputs.digest` to the forced command, which reads
  it as data (nothing, or `sha256:` + 64 hex; anything else exit 2 before
  anything moves), pulls it, writes `OSCAR_IMAGE_DIGEST` in `.env`
  (`docker-compose.yml` requires it, `:?`), recreates `oscar` (and
  `oscar-runner`) from the running container's `com.docker.compose.*` labels
  and waits for healthy on that image. No Watchtower: nothing on the VPS
  follows a tag. The step greps the script's `deployed <image>@<digest>`
  line (`deploy-by-digest.test.js` pins both, and runs the script on a real
  git checkout with a stub docker; Linux only, `OSCAR_TEST_BASH=1` under Git
  Bash). A changed script reaches the VPS only when copied by hand.
  **A pipe of the script is read to its end** (first promotion of 2026.692):
  under `set -o pipefail`, a reader that stops early (`head`, `grep -q`)
  makes the writer's SIGPIPE the pipeline's status whenever the writer has
  more to say, and `set -e` then stops the script with 141 and no line. The
  changed files are cut with `sed -n '1,20p'`; a pipe that may stop early
  ends in `|| true` when its status does not matter.
- **The deploy script removes the server images of earlier releases itself:
  by digest, after the `deployed` line, and nothing in it fails a deploy**
  (#1652; on 2026-12-22 the VPS held 27 of them, 22.5 GB, its disk at 90 %).
  `remove_earlier_images()` in `refresh-collection.sh`, called once, as
  `remove_earlier_images || true`, between the `deployed` line the promotion
  reads and `exit 0`: never before the server is healthy on the new image,
  never on a failure, never without a digest in the request.
  - **Kept: the digest in service, the one `.env` named before it was
    rewritten, and the one the container was made from** (`PREVIOUS`, and
    `WAS_RUNNING`: `{{.Config.Image}}` read before `compose up`; they differ
    when `.env` was changed by hand). When neither is a digest of the
    repository other than the new one (a promotion run again, an `.env`
    that names no digest), the image before is not known and **nothing is
    removed**: a call that changes nothing must not remove more than a
    deploy would.
  - **A removal names `ghcr.io/top-phe/oscar-server@<digest>` and nothing
    else**: one reference of that repository, so an image of another
    repository is not touched even where it has the same digest. No
    `--force` (docker refuses an image a container uses), and no prune: it
    would take the monitoring stack's images and the image kept for the way
    back.
  - **The list is `docker image ls --all --digests --format '{{.Repository}}
    {{.Digest}}'`, of every repository, and the script keeps the lines whose
    name is exactly the server's.** `--all`: without it the CLI's current
    source leaves out every image without a tag, and an image pulled by
    digest has none (`image/list.go`, read on 2026-12-22; at 29.0.0 it left
    out only an image with neither tag nor digest). `--digests`: without it,
    an image held by digests alone is one line that names no digest
    (`formatter/image.go`). Both are read, not tried on a real Docker: so
    nothing is removed unless the list shows the digest just started.
  - **What docker answers stays out of the log** (it can name a path or a
    container): the `NOTE` line gives how many images docker did not remove
    and the first one's digest, after `images of <repository>: N removed, M
    kept`.
  - The stub docker of `deploy-by-digest.test.js` holds its images as the
    lines of a file and lists them as the CLI does (nothing without `--all`,
    no digest without `--digests`); a removal takes out the one line its
    reference names. **A change of the script is tried on a copy of the files
    the test reads** (`REPO_ROOT` is three folders above the test), never on
    the checkout's script: a campaign stopped half-way then leaves nothing to
    put back.
- **Kubernetes and OpenShift: one pod** (#1059, 1.11.443). `OSCAR_Deploy/kubernetes/`
  and *OSCAR - Kubernetes and OpenShift Deployment Guide*. On a cluster the
  collection is **in the image**: `build-images.sh` builds the server image
  and a bundle (`Dockerfile.bundle`: + `Bruno_Collection/` + `compatibility.json`
  of the same checkout; the context is the repository root, and
  `Dockerfile.bundle.dockerignore` keeps the local `Validation_Reports/` out).
  Kustomize `base/` + `overlays/kubernetes` (Ingress, `fsGroup: 1000`) and
  `overlays/openshift` (Route; no uid or fsGroup: the SCC chooses). Rules
  that will bite:
  - **`replicas: 1` and `Recreate`, never more**: SQLite, the in-memory queue
    and `withDatafileLock` are one process's.
  - **The image's program is root's** (#1489, 1.11.601): no `chown` of
    `/app`, `chmod -R go-w /app`, and under `/app` only `/app/data` and
    `/app/run-workspaces` belong to the server's user (outside it,
    `/etc/oscar-managed` since #1649: the folder of Alertmanager's file on
    a Docker host). `ci/smoke.sh` reads owner and mode in the running
    container.
  - **The image is `USER 1000` by number and `/app/data` is group 0's too**
    (OpenShift: any uid in group 0; Kubernetes checks `runAsNonRoot` only
    against a numeric user). `HOME=/tmp` (an emptyDir) in the settings.
  - **Both containers' roots are read-only** (#1441): the server and Bruno
    write on `/app/data`, `/app/run-workspaces` and `/tmp` only. **A new
    place a server or a run writes is a volume first**, or it fails with
    `EROFS`; the CI looks for that in the logs (kind and k3s), and Kubescape's
    C-0017 is no longer accepted.
  - **The probes send `Host: localhost`**: in production every other host is
    redirected to https (400 once `ALLOWED_REDIRECT_HOSTS` is set).
  - **`METRICS_TOKEN`** (`utils/clusterSettings.js` `metricsAllowed()`): set,
    `/metrics` answers only that bearer token, else 404; unset, as before
    (nginx guards it on the VPS). **`TRUST_PROXY_HOPS`** (default 1; not 0–5
    stops the start).
  - `.github/workflows/ci-kubernetes.yml` (not required; on its paths and
    weekly, `ubuntu-24.04` for kind/kubectl/jq): the server image under uid
    1000740000 / gid 0 with no volume, then kind with "restricted" pod
    security: `ci/openshift-like` driven by `ci/smoke.sh` (bash + curl + jq,
    not Node: a script reading the data file and sending it is CodeQL's
    `js/file-access-to-http`) until `SIM_SALE_SEARCH_1ADT_38` passes on the
    simulator started on the runner (pods reach it at the kind network's
    gateway), then `ci/kubernetes`. The Route is only rendered.
    `kubernetes-manifests.test.js` pins paths, port, hosts, limits (to
    `nginx/oscar.conf.example`) and the settings to what the server reads.
  - **Runs go to a `runner` container of the pod** (run isolation 4/4):
    same image, `node src/runner-agent/agent.js`, env from its own Secret
    `oscar-runner` (`RUN_AGENT_TOKEN`) and literals only, volumes the shared
    `run-workspaces` emptyDir and its own `/tmp`; `RUN_ISOLATION=isolated` in
    `settings.env`. The pod's loopback is shared (no `RUN_SERVER_URL`), its
    processes are not (no `shareProcessNamespace`). Probes are `exec`: the
    agent listens on 127.0.0.1 only. The kind CI checks the runner holds no
    server secret, no database and sees no server process.
  - **Each release's cluster images are on GHCR** (`publish-cluster-images.yml`,
    on the `release-*` tag; `workflow_dispatch` for an earlier one):
    `ghcr.io/top-phe/oscar` and `oscar-run`, tagged with the release only,
    built by `build-images.sh`. The overlays name them with a release
    `compatibility.json` lists (a test), not necessarily the current one.
    **Its push is tried again, in the same job** (#1662, `push_image()`,
    `PUSH_TRIES` 5, `PUSH_PAUSE_SECONDS` 20): `docker push` asks the registry
    for each layer right after it has sent it, and stops for good on `unknown
    blob` when the registry does not know it yet. Release 2026.708: three
    runs stopped there, on another layer each time (the 8th, the 18th, the
    2nd), and the registry knew the layer minutes later. **A new run of the
    job is not a second try**: it builds the images again, so every layer is
    new and sent again. The server image is pushed by buildx
    (`promote-release.yml`), which makes no such check. A release whose job
    failed is published by `workflow_dispatch` with its tag: the workflow
    file is `main`'s, the checkout the tag's, so **the step's script holds
    its retry itself, not a file of the checkout**.
    `cluster-images-push.test.js` runs the step's own script with stand-ins
    for `docker` and `sleep`.
  - **Moving data in or out of the volume is `oscar-data.sh`** (`load` a VPS
    backup's `data/`, `save` a cold copy): OSCAR's Deployment to 0, a pod
    made from that Deployment's own image, security context and claim (jq),
    the database checked. **The database's `server_config` wins over
    `settings.env`** (`MAX_CONCURRENT_RUNS` is read once, at the first
    start), so a moved database keeps the VPS's values; the mail server is
    the exception since #1363 (the settings and the Secret win once they
    name one, a moved database's saved one is used until then). The kind CI
    moves the first deployment's data into the second and reads it back.
  - **One machine with k3s** (guide *OSCAR - k3s on one VPS*): `k3s/`
    (k3s's `config.yaml`, a `HelmChartConfig` of its Traefik, both put in
    place *before* the install) and `overlays/k3s` (pod mode, Traefik
    Ingress + `buffering` Middleware for the 50 MB limit, named
    `oscar-<name>@kubernetescrd`). **The Traefik chart turns values into
    arguments, and an empty map gives none**: `tlsChallenge: true`, never
    `{}`. **ingress-nginx is retired upstream since March 2026**:
    `overlays/kubernetes` still names it. The CI job `k3s` installs the
    pinned `K3S_VERSION` (equal to the guide's, a test) on the runner and
    checks the redirect, the 413, the client address in `auth_events.ip`
    and the run pods' network.
    **k3s keeps its state in embedded etcd** (#1271, `cluster-init: true`
    in `k3s/config.yaml`): on kine over SQLite, k3s's default, a compaction
    under a batch ended "Transaction commit failed" and k3s exited, runs
    frozen 2 min, new ones failed. k3s converts a machine on SQLite at the
    first start reading the key (`migrateFromSQLite()` in its etcd.go:
    every /registry/ key copied, `state.db` renamed `state.db.migrated`);
    the CI job starts k3s without the key and converts it with the guide's
    own line (section 9, *k3s on etcd*), a test pinning both. A machine is
    converted only with no run going.
  - **Each of the pods' resolvers must answer the machine** (#1545, 1.11.614).
    CoreDNS sends each query to one of its upstreams at random and logs
    nothing of what they answer: on the k3s test machine `9.9.9.9` (the
    guide's second resolver until then) refused every query, and a lookup of
    a provider's name failed about one time in four from OSCAR's pod, never
    from the machine (systemd-resolved keeps to a server that answers). Runs
    were refused "resolves to a private … address" (`urlPolicy.js` read any
    failed lookup so) or ended exit 1 with every check passed (Bruno counts a
    request in error). Now the guide gives `1.1.1.1 8.8.8.8` after a check of
    each (section 3), section 9 *The pods' resolvers* mends a machine set up
    before; `usableUrlRefusal()` says *could not be resolved (<code>, 3
    tries)* after two more tries (`DNS_RETRY_DELAYS_MS`; a time-out is not
    tried again); the run page has a banner for any *This run was not
    started* message (it read as an OAuth2 failure). **A failed lookup is
    still a refusal**: never let it through. To measure such a failure:
    lookups from OSCAR's pod (`node -e` with `dns.lookup`), CoreDNS's
    `coredns_dns_responses_total` by `rcode` through promtool, and a raw
    DNS query to each upstream from the machine.
  - **On one machine k3s elects no leader** (#1548). On etcd (#1271) k3s
    keeps leader election on, as for several servers (on SQLite it turns it
    off itself: `NoLeaderElect = !etcdConfig.LeaderElect`), and a controller
    that cannot renew its lease ends the whole process. On the test machine a
    disk stall of minutes made k3s exit (`leaderelection lost` after `apply
    request took too long`), and its restart left Traefik's container
    "Unknown": pod `Pending`, no web until the pod was deleted.
    `k3s/config.yaml` passes `leader-elect=false` to the controller manager,
    the scheduler and the cloud controller manager. k3s's own controllers
    (wrangler, leases `k3s` and `k3s-etcd`) have no switch: the drop-in
    `k3s/leader-election.conf` sets `CATTLE_ELECTION_LEASE_DURATION` 10m and
    `CATTLE_ELECTION_RENEW_DEADLINE` 9m (wrangler names the holder by the host
    name, so a restart takes the lease back at once). Guide section 9 *No
    leader election on one machine*, two rows of section 11; the k3s CI job
    finds no lease of the three and `k3s` at 600 s. **For one machine only**:
    the three lines go before a second server joins. A stall is read in
    `journalctl -u k3s`: `systemd[1]` lines give the exit, and a start where
    etcd takes minutes between `restore consistentIndex` and `recovered v2
    store from snapshot` is the disk.
  - **The nodes' own addresses are closed to the run pods by
    `apply-runs.sh`, not by `runs/` alone** (#1502). A node's public address
    is a "public address" for the policy, and NetworkPolicy cannot select
    nodes: the script reads each node's InternalIP and ExternalIP
    (`NODE_ADDRESSES` adds others), writes `overlays/site-runs/` (git
    leaves it alone) with one JSON-patch `add` per address at
    `/spec/egress/2/to/0|1/ipBlock/except/-`, and applies it. **The third
    egress rule of `runs/network-policy.yaml` and its two blocks keep their
    place** (`run-pods-node-addresses.test.js`). The guides run the script
    wherever they applied `runs`; `kubectl apply -k runs` afterwards takes
    the exceptions out. `ci/node-addresses.sh` gives the runner a public
    address (203.0.113.10 on `lo`) and probes before (open) and after
    (closed). `probe-run-network.sh` fails when its pod did not run: it
    read `closed` before, which a check for "closed" took as a pass.
    **A first apply of a new runs' namespace can end `serviceaccounts
    "default" already exists`** (#1505): Kubernetes makes that account a
    moment after the namespace, between kubectl's read and its create. It
    failed the k3s job twice in two days. `apply-runs.sh` and the CI's two
    steps apply a second time; the Kubernetes guide says to.
    **The CI's wait for the monitoring CRDs is tried again** (#1776): a CRD
    just made has no status, and `kubectl wait --for condition=established`
    then stops at once with `.status.conditions accessor error`. The k3s
    job's step first looks until both CRDs have conditions; the chart writes
    a CRD more than once, so the status can be empty again between that look
    and the wait (seen once, on #1773). The wait is the condition of an `if`
    in a loop of five tries, and the step fails by itself, saying why, when
    none passed (`kubernetes-monitoring.test.js`). A wait on something a
    chart has just made is written that way, never as a bare command under
    `set -e`.
  - **`kubectl wait --all` waits for the objects there are: with none it
    ends at once, so what something else has just started is looked for
    first** (seen on #1820, 2027-01-01). The k3s job's install step ran
    `kubectl wait node --all --for=condition=Ready --timeout=180s` right
    after k3s's install. k3s answers before its kubelet has registered the
    machine: the list of Nodes was empty, and kubectl ended with `error: no
    matching resources found`, exit 1, 16 ms before the Node was made. The
    time given is for a condition of objects that exist: it was never used.
    The step had passed every run until then; no log says by how much.
    The step now looks until `kubectl get nodes -o name` prints a line (90
    looks, 2 s apart), fails by itself, saying why, when none came, and only
    then waits for the condition. **The look reads what is listed, never
    kubectl's status**: `kubectl get` of an empty list ends 0.
    What is not that case, and was left: a `rollout status`, or a wait on a
    named object, right after the `kubectl apply`, `create` or `set env`
    that stored the object (it is there when that command returns, and
    `rollout status` waits while the change has not been seen: "Waiting for
    deployment spec update to be observed"); and the wait for the Node after
    a restart of k3s (the conversion to etcd in the CI, the guide's section
    9), where the Node is in the datastore from before. The case is an
    object made later by something else (k3s's kubelet, a Helm job, an
    operator): for Traefik's Deployment and the monitoring's workloads the
    job already looked first. Not established: that k3s always makes
    Traefik's CRDs before its Deployment. The wait for
    `middlewares.traefik.io` runs after Traefik's rollout (45 to 51 s after
    k3s's start in three runs, answered at once); if it fails one day, it is
    #1776's case.
    `k3s-node-wait.test.js` runs the step's own lines with stand-ins for
    kubectl and sleep, and fails on the step of before. **A real kubectl is
    tried without a cluster**: the binary of `dl.k8s.io`, checked against
    its published `.sha256`, and an API server of a few lines of Node that
    answers `/api`, `/apis`, `/api/v1` and the list and the watch of one
    kind. kubectl 1.36 and 1.37 watch with `sendInitialEvents=true` and wait
    for the bookmark that ends the list (annotation
    `k8s.io/initial-events-end`): a stand-in that sends none leaves `kubectl
    wait` waiting. Tried so, with the runner's kubectl (1.37.3) and the
    pinned k3s's (1.36.6): the step of before (the error of #1820, after
    about 50 ms), then the new lines with a Node that comes late, a server
    that refuses at first, and no Node at all (the step's own error line
    after three minutes). The guide asks `get nodes` by hand after the
    install: its table says what *No resources found* means there.
  - **The probe of what a run pod reaches answers what its tries say once
    the pod is in the node's rules: those of the second half of its
    time.** A node takes a new pod's address into its rules a moment after
    the pod starts (#1308 measured 0.6 s on k3s), and a try made in that
    moment says nothing of the policy. `ci/probe-run-network.sh` gives its
    pod the file beside it, `ci/probe-run-network.js` (`node -e`, then the
    host, the port and the time), which tries for `PROBE_SECONDS`, every
    half second, and ends 0 (`open`: every try of the second half
    connected), 10 (`closed`: none did) or 11 (`changing`: they did not
    agree). The script prints the word; any other exit, like a pod that
    did not run, fails it: a Node that fails ends 1, which is why the
    answers do not. **A check compares the word with the one it expects,
    so `changing` passes none**: never write one that reads "not open" as
    closed, or "not closed" as open. The tries are printed on the error
    output with their times, so a job's log keeps what the pod saw from
    its first moment on. Before, the first try that connected
    was the answer: the step *What a run pod may reach* failed at its
    first attempt five times in five days on k3s and once on kind, each
    time with an answer given before the ten seconds a `closed` takes, and
    passed when run again. Tests: `run-pod-probe.test.js` (the rule with a
    clock of the test's own, the file as the pod's Node gets it, the
    script with a stand-in `kubectl`).
  - **Pod mode holds about one run per vCPU** (#1150, measured on the 6
    vCPU k3s test machine with production's data): Bruno's start takes 0.4
    to 0.7 CPU, then about 0.25, plus the pod's making and removal. 10 and
    20 at once filled the CPUs; the server, never throttled, waited for a
    CPU and answered `/health` late, so its probes took it out of service
    and nearly restarted it. Since then the base Deployment's probes wait
    minutes (readiness 15 s × 10, liveness 30 s × 10) and the server
    requests a whole CPU (limit 2); `kubernetes-manifests.test.js` pins
    both. A database moved from the VPS keeps the VPS's *Max Concurrent
    Runs*: lower it on a cluster. **The k3s overlay gives the server 3 GiB**
    (#1254, `overlays/k3s/server-memory.yaml`; the base keeps 1Gi): SQLite
    reads the database through the kernel's page cache, counted in the
    container's memory, and at 1 GiB a 10 GB database stayed on disk
    (results stored 2 to 3 times slower at a batch's start). A limit raised
    with `kubectl set resources` is undone by the next `apply -k`: change
    the overlay instead.
  - **The k3s overlay has kept run pods on; the base and the other overlays
    leave them off** (#1727, the maintainer's choice of 2026-12-27, from the
    campaigns on etcd: 22 to 32 runs a minute with kept pods, 15 with a pod
    for each run). `RUN_KEPT_PODS=on` is a merge into `oscar-settings` in
    `overlays/k3s` alone: `kept-pod-metrics.test.js` holds the base to off
    and every other overlay to not setting it. **An overlay that has them on
    names a release from 2026.638 on, for both images** (#1476: a run's end
    is taken only with the value the server gave for that run): the overlay
    moved from release 2026.529 to 2026.732. **A release listed in
    `compatibility.json` has cluster images only if it was tagged**: 2026.731,
    2026.733 and 2026.734 are listed and have none. Look before naming one,
    without an account: a token from
    `https://ghcr.io/token?scope=repository:top-phe/oscar:pull`, then `GET
    https://ghcr.io/v2/top-phe/oscar/manifests/release-YYYY.NNN` (200 or
    404), and the same for `oscar-run`. **The k3s CI job sets nothing before
    it proves the overlay's setting** (a step that set it would prove the
    step): the smoke step looks that the server has `on`, and its one run
    goes to a kept pod (`started oscar-pod-`); `ci/kept-pods.sh` proves one
    kept pod for a batch of three; a last step switches to `off` and proves
    a pod for each run (`KEPT_PODS=off`). The kind job switches it on over
    the base's off, as before. The k3s guide's release block is printed with
    `KEPT_PODS=on`: a machine that ran with off writes `off` there.
  - **Monitoring on a cluster** (#1147, guide k3s section 8a).
    `monitoring/stack` (k3s): kube-prometheus-stack as a k3s `HelmChart`
    (pinned `version`; release name `kube-prometheus-stack`, so the
    Services are `kube-prometheus-stack-grafana`, `…-prometheus`), Loki
    (the VPS's image and `loki-config.yaml`, via `OSCAR_Deploy/loki/
    kustomization.yaml`), Alloy (`config.alloy`, a Role in `oscar` only:
    **never the run pods' logs**, a run's output is test data), Grafana at
    `/grafana` behind a Traefik **ForwardAuth on `/v1/auth/sso-check`**:
    Grafana's `auth.proxy.header_name` must be in the Middleware's
    `authResponseHeaders` (Traefik then removes a visitor's own copy).
    Network policies: only Traefik reaches Grafana, so its ServiceMonitor is
    off. `monitoring/oscar` (any Prometheus Operator, applied once the CRDs
    and the operator are up): ServiceMonitor relabelled to the VPS's jobs
    `oscar-server` / `osdm-simulator`, **`prometheus-rules.yaml` generated
    from `OSCAR_Deploy/prometheus/alerts/` by `monitoring/generate-rules.js`**
    (a VPS alert change regenerates it, or the test fails), cluster rules on
    `namespace="oscar-runs", container="run"` (pinned to `jobSpec.js`), and
    dashboards as ConfigMaps without hash (`OSCAR_Deploy/grafana/
    kustomization.yaml` lists every VPS dashboard; a new one goes there).
    The k3s CI applies both and runs `ci/check-monitoring.sh`; a run of the
    smoke scenario lasts less than the 15 s scrape, so it checks the run
    memory figures on a run-shaped pod of its own. OSCAR's namespace `oscar`
    is now also written in the Alloy Role, `config.alloy`, the ServiceMonitor
    and the ForwardAuth address. Pinned by `kubernetes-monitoring.test.js`.
    **To ask Prometheus something from the machine, `promtool` inside its
    container** (#1517): `kubectl -n monitoring exec
    prometheus-kube-prometheus-stack-prometheus-0 -c prometheus -- promtool
    query instant http://localhost:9090 'up{job="oscar-server"}'`. The image
    holds neither `curl` nor `wget`. The guide gives that line after the
    monitoring is installed or updated, and `ci/check-monitoring.sh` runs it:
    change both or neither. **A `/health` asked the second a rollout ends can
    answer `no available server`, 503** (Traefik takes the new pod a moment
    later): the guide's four such lines use `curl --retry 5 --retry-delay 3`,
    which asks again on a 503 without `-f`.
    **The ServiceMonitor reads `METRICS_TOKEN` from `oscar-metrics`** (#1479),
    a Secret holding that one key, made by the guides from the server's
    token in `oscar-secrets` (the two change together). kube-state-metrics
    has every collector of its chart but `secrets` (a collector is a right
    to list, cluster-wide: on a new chart version compare with its list),
    and `grafana.rbac.namespaced` is true. `check-monitoring.sh` asks the
    cluster with `kubectl auth can-i … --as` for every service account of
    `monitoring`: only the operator may read OSCAR's Secrets (it builds
    Prometheus's configuration, and its chart has no namespaced role).
    **Alertmanager's Secret is never written by the server** (maintainer,
    2026-11-09: a Kubernetes right for the internet-facing server was
    refused). Admin → *Alerting* → *Apply* writes the VPS's file only. On a
    cluster the administrator makes the Secret from Server Config with
    `kubectl exec … node -e "console.log = console.error; …renderConfig()"`
    (k3s guide 8a step 1; `db.js` prints to stdout on load, hence the
    redirect). `renderConfig()` routes the chart's `InfoInhibitor` and
    `info` alerts to a `null` receiver, as the example file does (since
    1.11.494), and mails its Watchdog once a week (since 1.11.657, the entry
    on the alert chain above; from 1.11.494 to 1.11.656 the Watchdog went to
    `null` too). A Secret keeps what the server that rendered it wrote:
    with `SMTP_SECURE=true`, one made before 1.11.692 has no
    `smtp_force_implicit_tls` (#1765) and is made again; so is one made
    before 1.11.694 for port 465 without it (#1767).
  - **OSCAR on k3s from a backup** (1.11.494, k3s guide section 6a): the
    recovery and the move from the VPS. The k3s overlay in the repository
    names an older release than production: a restore sets `newTag` and
    `RUN_IMAGE` to the backup's `release_tag` (`manifest.json`) or later, and
    checks out the same tag, never an earlier one.
  - Not tested on a real OpenShift yet.
