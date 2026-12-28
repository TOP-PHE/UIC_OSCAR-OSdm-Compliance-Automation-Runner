# Runs and their isolation

From a launch to stored results: the ceiling of waiting runs, pages of runs and batches, the choice of a batch, how a run's processes are started (child processes, the runner agent, a Kubernetes pod per run, kept pods), what reaches them, and the stages of the runner. Code: `Oscar_Server/src/worker/`, `Oscar_Server/src/run-pod/`, `Oscar_Server/src/run-dispatcher/`, `Oscar_Server/src/runner-agent/`, `Oscar_Server/src/api/routes/runs.js`.

- **An account has a ceiling of runs waiting** (#1369, 1.11.568).
  `waitingRoomRefusal(userId, wanted)` (`helpers/runLaunch.js`): the runs of
  one person or one Company API account that are QUEUED or RUNNING, all
  companies together, plus those asked, must not pass
  `MAX_WAITING_RUNS_PER_ACCOUNT` (Server Config, 5,000; the code's default
  and the schema's are pinned by `waiting-runs-ceiling.test.js`). Refused
  with 429 `{ waiting, wanted, limit }` **before anything is queued**: in
  `POST /v1/runs` after the codes are known, in `POST /v1/api/test-requests`
  on every provider's runs together and before the `test_request` row, so
  the Idempotency-Key is not used up. **A new route that queues runs calls
  it.** A rate limit on a route says how often it is called, not how much is
  waiting: the two are different limits. The count is `INDEXED BY
  idx_runs_active` with that index's exact `status IN ('QUEUED',
  'RUNNING')`: left to itself SQLite takes `idx_runs_user_queued` (the
  index on a run's user; `idx_runs_user_id` before migration 69) and walks
  the account's whole history.
  **A company has a ceiling too** (#1489, 1.11.601): the third argument,
  `waitingRoomRefusal(userId, wanted, companyId)`, adds the runs waiting
  for the company's family (the distributor and its providers,
  `waitingRunsOfCompany()`), whoever launched them, under
  `MAX_WAITING_RUNS_PER_COMPANY` (10,000). The account's ceiling answers
  first; the 429 says which in `of` (`account` / `company`). A launch route
  that names no company is held to the account's ceiling only: name it.
- **A page of runs is cut by runs, a batch must not be** (#986, 1.11.409).
  The dashboard groups `GET /v1/runs?limit=100` by batch, so a batch of 301
  read "100 scenarios". `whole_batches=1` adds the rest of each batch on the
  page with the page's own query (`listed.sql` + `listed.params`, so scope
  and hidden statuses cannot drift); rows may exceed `limit`. Any page that
  groups runs by batch asks for it.
  **Older pages go by cursor, not offset** (1.11.484): `before_at` +
  `before_id` (both or neither) read after the last run of the page before,
  in the order `queued_at DESC, id DESC` (a batch is queued in one second:
  the id breaks the tie); the answer's `next_before` is the base page's last
  row, taken before `whole_batches` adds rows. The Dashboard's *Show older
  batches* keeps the pages read in `olderRuns` and merges them under each
  refresh (`mergeRunPages()`).
  **The list reads `runs` alone; each run's counts are added for the rows
  read** (#1227, 1.11.509): `withRunCounts()` (reports, scenarios, the
  operator share date for a company's list only) by `run_id IN (…)` in
  chunks. Joined as `LEFT JOIN (SELECT … GROUP BY run_id)`, they aggregated
  the whole `run_suites` and `run_artifacts` at each call: on production's
  data the Dashboard, which asks every 3 s during a batch, held the
  server's thread 0.5 to 1 s each time (a CPU profile of the server found
  it). **Never join an aggregate over a whole table to a page of rows.**
  Migration 54: `runs(company_id, queued_at, id, status, user_id)` for the
  page (the total and a tester's page read from the index alone),
  `runs(company_id, batch_id)` for whole batches, which order by
  `+r.queued_at` (by the column, SQLite walked the company's runs in date
  order instead of using the batch index). `runs-list-counts.test.js`
  compares the answer with the old query's and reads every query's plan
  (no `SCAN`, no `MATERIALIZE`).
  **A finished run's counts are kept** (#1247, 1.11.527): `keptRunCounts`
  (`routes/runs.js`, 20,000 runs, least recently used first), for COMPLETED
  and FAILED only, served only while the row still reads so: the runner
  stores reports and suites before the final status, nothing writes them
  after. Never CANCELLED (an emergency stop writes it while the runner may
  still store), never the operator share date. **A new writer of
  `run_artifacts` or `run_suites` for a finished run must forget its kept
  counts.** A test that reads the count statements calls
  `forgetRunCounts()` first.
- **A batch is chosen at launch** (#1029, PR 1 = 1.11.431). `POST /v1/runs`
  takes `selection: { base, categories, groups, forms, lastRun }`; without it
  the run list runs, as before (every other caller, the API key's included).
  `utils/runFilters.js` (pure) computes each scenario's facets, none tagged:
  category `intrusion` (#1519, 1.11.606: an `attack.` fault or
  `SIM_FAULT_ATTACK_`; it suspends the endpoint, so it is never ticked with
  the simulated errors), `simulated` (`SIM_WRONG_` / `SIM_FAULT_`, or
  `simulatorFaults`), `refusal` (`isRefusalTest()`), else `happy`;
  `SIMULATED_CATEGORIES` (both simulator ones) is what `splitSimulated()`
  keeps out of the coverage; the group of the main
  capability, read as `capabilityCoverage` reads it (a test compares them);
  `offerRequestFormOf()`; the latest finished run (`api/helpers/
  runCandidates.js`: failed = FAILED or a failed check; to run again = never,
  older, or not known). The base `all` is what the person sees
  (`visibleCodes()` for a tester), `list` the run list. `POST
  /v1/runs/preview` counts with the same functions (its own limiter, nothing
  written). The Run page draws what the preview answers (values and labels
  are the server's, `run-selection-page.test.js` reads the drawing back)
  and sends the selection; the button is ready once a data file exists,
  whatever the run list holds.
  **The simulated errors are kept apart from the coverage** (PR 2 =
  1.11.432): `splitSimulated()` (`utils/simulatedErrors.js`, pure, the
  `simulated` category of `runFilters`) takes them out of the data file
  before `buildCoverage()` builds any view, so no point, form, matrix row or
  set-apart entry comes from them; `byCapability.simulatedErrors` lists each
  one detected (a SIM_WRONG_ failed a check; a SIM_FAULT_ had every fault
  reported, `faultDetection.detect()`), missed or not run, on the page,
  in the Markdown and a workbook sheet. `forPublication()` drops it. The
  page's words are pinned to `RESULT_TEXT` / `KIND_TEXT`.
  **A batch says what it ran** (PR 3 = 1.11.433): `POST /v1/runs` with a
  selection stores it, defaults filled in, in `run_batch` (migration 45, one
  row per batch, no person); `GET /v1/runs` adds `batch_label` to each run
  (`withBatchLabels()`, `runFilters.selectionLabel()`, null without a row
  or for one not read) and the dashboard draws it under the batch date
  (`batchLabelHtml()`, escaped). A filter keeping every value is not named.
  **A wrong answer meant to warn only** (#1033, 1.11.434): five
  `SIM_WRONG_FARE_` scenarios expect a WARNING and no failed check
  (`WARNING_ONLY` in `simulatedErrors.js`, the tag of the check by code
  without its version suffix); each is detected when its run gave that
  warning. `simulated-errors.test.js` holds the table to the rows of *OSCAR -
  OSDM Simulator scenarios* that say "no failed check": a new such scenario
  goes in both.
  **A batch can be chosen by distribution mode** (#1039, 1.11.435): facet
  `modes` (`modesOf()`, the Test Framework's `distributionModesOf()`, none =
  PRODUCT), selection `modes` (`PRODUCT` / `FARE`, both by default), the
  page's *Distribution* fieldset (`SELECT_FILTERS`). A scenario of both
  modes is kept by either box (`facetModes()`); the label names one mode.
  **A fare refund is under Refund too** (#1045, 1.11.448): a facet's
  `groups` (`groupsOf()`) is its main group, then those of `ALSO_IN`
  (`fares.refund` → Refund); kept by any of its boxes, counted under each
  (`facetGroups()`). `group` stays the coverage report's one group, which
  `run-filters.test.js` compares with `capabilityCoverageOf()`.
- **A run's processes are started by kind, through `worker/launcher.js`**
  (run isolation, part 1, 1.11.481): `launch('bru' | 'merge', { args, cwd,
  env })`, never a path, so a runner agent in another container (part 2,
  `RUN_ISOLATION=isolated`) can start exactly these two and nothing else.
  `RUN_ISOLATION` (default `local`, the old child processes) refuses runs
  for a mode it does not know; `RUN_WORKSPACES_DIR` moves the working
  folders out of `data/`. A new process a run needs is a new kind there.
  **The runner agent** (part 2, 1.11.482): `src/runner-agent/agent.js`
  (`protocol.js` pure, `worker/remoteProcess.js` the server's side). One TCP
  connection per process, newline JSON, `RUN_AGENT_TOKEN`; the agent checks
  kind, arguments, that the folder is a run folder of `RUN_WORKSPACES_DIR`
  (realpath, no link), keeps only `RUN_ENV_KEYS` of the env sent, and
  **refuses to start while it sees a server secret or the database**
  (`startupProblem()`). It must not load anything that opens the database:
  `worker/childEnv.js` holds the env allowlist for both.
  **The runner container's network** (#1468): `oscar-runner` is on the
  compose network `runs` alone, `oscar` on `default` and `runs`; no other
  service joins `runs` (`runner-network.test.js`, and the docker-host CI job).
  A new service the runs must not reach stays off it.
  **On the VPS** (part 3, 1.11.483): compose service `oscar-runner`
  (profile `isolated`), same image, no env_file / data / collection, volume
  `run-workspaces` shared. Not `network_mode: service:oscar` (a recreated
  `oscar` would leave it without network): Bruno reaches the server at
  `RUN_SERVER_URL` (isolated only), and `fromThisMachine()` also takes the
  runner container's address (`utils/runAgentPeer.js`, looked up again every
  30 s), the run's secret still required. **Those calls are not redirected
  to https in production** (`fromRunAgentContainer()` in `server.js`, before
  the redirect, #1127, 1.11.486): their `Host` is `oscar`, not `localhost`,
  and until then every isolated run on the VPS failed to load its data file
  (the collection follows no redirect). A check of isolated mode is made
  with `NODE_ENV=production`. Switching: `OSCAR - Server
  Hardening` 4.1. In isolated mode `oscar_run_processes` counts nothing (the
  processes are the runner's): the runner's own count is below.
  **The runner container says how loaded it is, in figures** (#1129,
  1.11.682). A status request (`{ v, token, kind: 'status' }`,
  `checkStatusRequest()`) is answered one line of four figures and the
  connection is closed: the processes going, their resident memory added
  up, the container's memory and its limit (cgroup). It starts nothing and
  takes no place among `maxProcesses`. **A new member of the answer is a
  figure, never anything of a run**: `statusFigures()` keeps the four
  names, each a number of 0 or more or null, on both sides. The processes
  counted are those the agent started and that have not ended, not the
  children `/proc` gives pid 1: what a run left behind stays a child of the
  agent until the container restarts. The server asks when `/metrics` is
  read, in isolated mode only (`utils/runnerMetrics.js`: the launcher's
  settings, one question at a time, kept 10 s, 1.5 s at most, never an
  error) and writes `oscar_runner_*` after the machine's lines; **no line
  while the runner does not answer**, as for a file that cannot be read. An
  agent of an earlier image refuses the kind, so the lines come with the
  runner container made from the new image. `runner-metrics.test.js` holds
  the dashboard, the rule `OscarRunnerMemoryHigh` (above 85 % of the limit
  for 5 minutes; its promtool cases are
  `prometheus/tests/runner-memory.test.yml`) and the guides to those names;
  the agent's side is in `runner-agent.test.js`, and `/metrics` with a real
  agent in `server.test.js`.
  **A run's processes end with it, and the runner container asks only what
  a run asks** (#1474, 1.11.596). `launchLocal()` starts each process as the
  leader of a process group (`worker/processGroup.js`: `groupOptions()`,
  `leadsGroup()`, `signalGroup()`, `endGroup()`; POSIX only, `node:` modules
  only since the agent loads it). `killRun()` and the agent's `stop()` signal
  the group; what is left of it is killed at the process's 'exit' (a process
  it started may hold its output open, and 'close' would wait). A group is
  signalled only for a child started there with a pid above 1: a test's
  stand-in or a `RemoteProcess` goes through its own `kill()`. The agent
  removes what a run left outside its group (`runner-agent/leftovers.js`,
  from `/proc`: descends from the agent and from no run going; at each
  'exit' and every 30 s), **only where it is pid 1 on Linux**: neither
  compose nor the pod gives it an init, and a `docker exec` or a probe has
  parent 0, so it is left alone. A removed process stays a zombie until the
  container restarts (Node collects only its own children). **From the
  runner container's address the server answers a run's three calls and 404
  to the rest** (`api/middleware/runnerCalls.js`, mounted first, by
  `req.socket.remoteAddress`, never a forwarding header): a new call a run
  makes to the public port goes in its `RUN_CALLS`. Not with the runner in
  the server's pod (shared loopback). The POSIX tests of
  `runner-agent.test.js` are skipped on Windows; the kind job's compose step
  checks both on real Docker (a `setsid sleep` left behind, four addresses).
  **No address a run uses may name the loopback once `RUN_SERVER_URL` is
  set** (1.11.523): the deployment files set `JSON_SCHEMA_URL` to
  `127.0.0.1:3001`, and from the move to isolated runs every run logged
  `Error loading the schema: … ECONNREFUSED` and skipped the data file
  check, unseen for a week because that check is registered in a
  `bru.sendRequest` callback and never counted. `serverUrls()` replaces a
  loopback `JSON_SCHEMA_URL` there (`schemaUrlFor()`), and the line is gone
  from every deployment file. A new address handed to a run comes from
  `serverUrls()`, never from a setting read as it is.
  **Option 4, a Kubernetes Job per run** (#1130, tracking issue; decided
  2026-11-07: a separate dispatcher holds the only Kubernetes rights, the run
  pod sends its results, kind CI first). The option 4 PRs bump the server
  version and **list it in `compatibility.json` without moving
  `current_release`** (the kind smoke test refuses a server version that is
  not listed; only a `current_release` change mints a release tag): they are
  released together by a last PR the maintainer merges. **PR 1 (1.11.487): the
  internal port.** `INTERNAL_PORT` set = a second Express app (`internalApp`,
  exported beside `app`) serving only a run's calls: `/data/:filename`
  (run secret only, no session fallback: `runDatafileHandler({ runCaller,
  allowSession })`), the schema, the token refresh
  (`refreshAccessTokenHandler({ runCaller })`) and `PUT
  /v1/runs/:runId/results/:name` (`express.raw`, 100 MB), kept by
  `utils/runResults.js` in `data/artifacts/<runId>/incoming/`, encrypted, one
  file per name, 50 files / 200 MB a run, names of the results only
  (`resultNameProblem()`). No session, no HTTPS redirect, its own limiter
  and JSON 404. `internalRunCaller` is `fromThisMachine` until the pod mode
  binds a run's secret to its pod. Never publish that port outside the
  cluster network.
  **PR 2 (1.11.488): the run image.** `OSCAR_Deploy/kubernetes/Dockerfile.run`
  (+ `.dockerignore`, repository-root context, built third by
  `build-images.sh`): Bruno from `bruno-cli`'s lockfile, `/collection`,
  `/opt/run-pod`, uid 1000, `/work` group 0, entrypoint
  `src/run-pod/entrypoint.js` → `runPod()`. **`src/run-pod/` requires only
  `node:` modules and its own files** (a test scans it): the image copies that
  folder and nothing else of the server. `runLayout.js` is shared with the
  runner and `runResults.js` (collection items, `bruRunArgs()`,
  `bruResultsName()`, `resultNameProblem()`): change a run's layout there
  only. Inputs `OSCAR_RUN_ID`, `OSCAR_ENV_NAME`, `OSCAR_RUN_ENV_YML` (base64),
  `OSCAR_RESULTS_URL`, `OSCAR_RUN_SECRET` and the credentials
  (`RUN_CREDENTIALS`, pinned to `childEnv.RUN_ENV_KEYS`); exit 2 = wrong
  inputs, 127 = Bruno missing, else Bruno's code. `Dockerfile.run`'s `FROM`
  and Bruno install are pinned to the server Dockerfile's.
  **PR 3 (1.11.489): the dispatcher**, `src/run-dispatcher/`
  (`dispatcher.js` entry, `jobSpec.js` pure, `kube.js` node:https client,
  token re-read per call). Agent protocol, kind `run` (`checkRunRequest()`;
  the agent's `checkRequest()` still takes `bru`/`merge` only). Per run: Secret
  `oscar-run-<runId>` (inputs as `stringData`), then the Job of that name,
  Secret patched to be owned by it; messages `started`, `pod` {address},
  `out`, `err`, `exit` {code, reason}. Exit 125 = never started (waiting
  reasons in `FAILED_WAITING`, `RUN_POD_START_TIMEOUT_MS`), 124 = deadline
  (Job condition `DeadlineExceeded`), 143 = stopped. Settings `RUN_IMAGE`,
  `RUN_RESULTS_URL`, `RUN_NAMESPACE`, `RUN_SERVICE_ACCOUNT` (default
  `oscar-run`), resources, `RUN_RUNTIME_CLASS`, `RUN_DISPATCHER_MAX_RUNS`.
  Everything it makes carries `app.kubernetes.io/managed-by=oscar-dispatcher`
  and is removed at its start. Tests use a stand-in API server
  (`run-dispatcher.test.js` `fakeApi()`): extend it, never mock the client.
  **A run pod keeps its folders in memory; its CPU limit is 1** (#1307,
  1.11.542; #1310, 1.11.543). Measured on the test machine once the
  server's thread was no longer the limit: the run pods were the first
  writer on the node's disk (~11 MB a run: the collection copied into
  `/work`), and at `RUN_CPU_LIMIT` 1 every run pod was throttled in a
  quarter to half of its periods (Bruno starts on several threads). #1307
  moved the folders to memory (certain: no disk write from run pods, the
  machine's writes halved) and set 2 CPUs. **The 2 CPUs gave nothing**: on
  16 CPUs with 15 runs going, the same runs a minute at 1 and at 2, and
  pods 2 to 4 s slower to start at 2; host CPU pressure 50 to 60 % either
  way, so the limit only moved the wait. Back to 1 in #1310. **How it was
  found: three batches of one evening, one setting changed, each measured
  the same way. The first batch after a deployment is an outlier, and two
  batches of different selections, hours or cache states compare nothing**
  (the node's shared disk went from 7 to 16 ms a write in one day by
  itself). `kubectl -n oscar set env deployment/oscar-dispatcher
  RUN_CPU_LIMIT=2` tries a value between two batches (`RUN_CPU_LIMIT-`
  undoes it; the dispatcher's restart removes the runs going). `work` and
  `tmp` are `emptyDir` `medium: Memory` with a
  `sizeLimit` (`FOLDER_SIZES`, counted in the pod's memory limit);
  `RUN_WORK_FOLDERS=disk` keeps them on the node. The quota of `oscar-runs`
  is pinned to 50 pods at the dispatcher's default limits by
  `kubernetes-manifests.test.js`: a new default size changes `runs/
  quota.yaml` too, and an upgraded cluster applies `runs/` again. **The
  kernel adds an ended process's I/O counters to whoever reaps it**: the
  run pods' writes read as `systemd`'s.
  **A run's time is measured step by step** (#1312, 1.11.544; first step
  of #1309, a run pod kept for a session). `worker/runTimeline.js` (pure
  but for the clock) keeps, per run in progress, the moments the server
  sees itself (`MARKS`: slot, launched, job, pod, output, call, upload,
  uploaded, exit, linked, done) and `stepsOf()` gives the steps between
  them (`SPANS`; `STEP_NAMES`, pinned to `metrics.RUN_STEPS`). **Nothing
  is read from what the run prints**: `output` is the moment the pod's
  first line arrives (pod mode only), `call` / `upload` / `uploaded` are
  noted by the run's calls in `runCalls.js` once the run's own secret is
  verified. The scenario's span is split with Bruno's own times of the
  requests (`SUM(run_suites.duration_ms)`: Bruno's `runDuration` covers a
  request's scripts and its answer), else given whole as `scenario`.
  `noteRunTimes()` observes `oscar_run_step_seconds{step}` and writes one
  line in the run's log, at the normal end only (a refused or cancelled
  run gives none); `executeRun()` drops the run's entry in its `finally`.
  The dispatcher follows its pods by a watch (#1727, 1.11.686): `pod` and
  `exit` are noted when the API server sends the pod's change. Until then
  it looked once a second, and both were known to the second, late by up to
  one. **A new moment is a name in `MARKS` and a span
  in `SPANS`; a new step is a label in `RUN_STEPS`, a word in
  `STEP_WORDS`, a row in *Metrics and monitoring* and in the panel's
  description** (`run-step-times.test.js` holds them together).
  **Kept run pods** (#1309, decided 2026-11-18 from that measure: about 8 s
  of a run's 30 are its pod's making and removal). Part 1 = #1316
  (1.11.546, listed, not released): a pod kept for the runs of one batch
  asks the internal port `POST /v1/run-pods/next` (header
  `X-OSCAR-Pod-Secret`, body nothing or `{ ended: { runId, code } }`) and is
  told *run* (the run's inputs) or *stop*. `worker/keptPods.js`, in memory
  like `runSecrets`: one batch, 20 runs, 30 s of waiting, another run only
  after Bruno's 0 or 1 and results received (`listRunResults()`), the run's
  secret bound to the pod's address at `handRun()`. **A call the pod's
  program never makes stops it and every pod of its company**, so the
  program never calls again after a call that got no answer (a retry would
  read as a call during a run). Stopped too by `recordIntrusion()` (first,
  whatever happens to the record), another endpoint (`PATCH /v1/company`)
  and new credentials (`PATCH /v1/me/credentials`: that user's pods). Parts
  2–5: the pod's program, the dispatcher, the queue and the setting (the
  present mode stays the default until the new one is measured), manifests.
  **Part 2 = #1318 (1.11.547, listed): the run image's loop.**
  `OSCAR_POD_SECRET` in the pod's environment makes `entrypoint.js` start
  `run-pod/keptPod.js`, else `runPod.js` as before. **A run's output goes
  to the internal port, sent by the pod itself** (the choice #1309 left
  open): `POST /v1/runs/:runId/output`, run secret, `{ seq, parts }`
  (`outputSender.js`), used once and in order by `worker/runOutput.js`,
  which part 4 opens for a run it hands. Each run: `/work/<runId>`, its own
  HOME, the run's credentials only, a process group of its own stopped at
  its end, `/tmp` emptied after. A process left behind (looked for only
  when the program is pid 1) makes the pod report `ended.clean: false`,
  and the server stops it (`not-clean`). Bruno's output no longer reaches
  the pod's log in that mode.
  **Part 3 = #1320 (1.11.548, listed): the dispatcher's `pod` request**
  (`checkPodRequest()`: podId, podSecret, deadlineSeconds) makes Secret
  `oscar-pod-<podId>` (pod secret + internal port only) and a Job with a
  run's pod spec (`jobOf()` shared); then as a run. The server side is
  `launcher.launchPod()` and `worker/keptPodStarter.js`
  `startKeptPod(batch, { deadlineSeconds })`: the dispatcher's address
  goes to `keptPods.bindAddress()` (mismatch: `keptPods.fault()`), its end
  to `keptPods.forget()` (`pod-ended` / `not-started`), and a pod the
  server gives up is removed: at once for `AT_ONCE` reasons, after
  `GRACE_MS` (30 s) otherwise. The pod's lines are logged as data, 64 KB.
  **Part 4 = #1322 (1.11.549, listed): `RUN_KEPT_PODS=on`** (pod mode
  only, off by default; another value refuses the runs) sends a run of a
  batch to `worker/keptRunPool.js` `launchKeptRun()`, an object that
  behaves as `launchRun()`'s, so nothing else of the runner changed. A
  waiting pod of the batch takes it, else one is started (unless enough
  are starting); a pod given up under a run ends it with 124/125/137/143
  (never 0 or 1, #1287). **The runner announces a kept run at once
  (`announce()`) and releases it in `executeRun()`'s `finally`**: a
  waiting pod is told stop when the queue holds nothing of its batch
  (`queue.queuedOf()`, wired by `queue.js`), nothing is announced and
  nothing waits. A run alone (no `batch_id`) keeps a pod of its own.
  **Part 5 = #1324 (1.11.550, release 2026.589: the whole released, still
  off by default).** `RUN_KEPT_PODS=off` in `base/settings.env` and the k3s
  overlay (a merge into `oscar-settings`, which the component leaves alone);
  the k3s guide's release block asks `KEPT_PODS` (else a new release goes
  back to off). `ci/kept-pods.sh` (kind pod mode and k3s, `kubectl set env`
  then a new port-forward) proves a batch of three in ONE kept pod. (On in
  the k3s overlay since #1727, and proved there as deployed: `deployment.md`,
  *The k3s overlay has kept run pods on*.)
  Metrics `oscar_kept_pods{state}` (collect from `keptPods.snapshot()`),
  `oscar_kept_pod_runs_total{pod}` (`first`/`again`, in the pool),
  `oscar_kept_pods_stopped_total{reason}` (in the starter's stop listener);
  row *Kept run pods*; alert `OscarKeptPodProtocolFault` in a group of its
  own, `oscar.kept-pods` (`run-pod-metrics.test.js` pins `oscar.run-pods`
  to its two alerts). `kept-pod-metrics.test.js` holds them together.
  **One exception to "never call again"** (found by this PR's first k3s
  run): a call whose connection was never made (`NOT_CONNECTED`: refused,
  name not found, unreachable, connect time-out) is made again for about
  30 s (`CONNECT_RETRY_DELAYS_MS`, `keptPod.js`). k3s puts a new pod's
  network policy in place a little after it starts, and the pod's first
  call, half a second in, was refused. Any other failure still ends the pod.
  **A run's end carries the value given for that run** (#1476, 1.11.597):
  `handRun()` makes an `endNonce` per run, sent beside `run` in the *run*
  answer; `keptPod.js` keeps it in the loop (never in `oneRun()`: no
  environment, folder or output holds it) and sends it back as
  `ended.nonce`; `afterRun()` takes an end only with it (`sameNonce()`),
  else it is a call the program never makes. `podCallOf()` reads `nonce` as
  text of at most 100 characters, so a wrong one reaches that rule. **The run
  image and the server go together**: an image older than 1.11.597 sends no
  value and its second run stops its company's pods; a server older than the
  image gives none and asks for none. In the run image **Node is
  execute-only** (`chmod 0711`, `Dockerfile.run`): a process started from a
  file its user cannot read is not dumpable, so another process of that user
  cannot read `/proc/1/environ` or `/proc/1/mem`; `ci/kept-pods.sh` asks a
  kept pod for both. Tests reach a run's value with `keptPods._endNonceOf()`.
  **A pod of one run meets it too** (#1326, 1.11.551 / OTST_V2.0.266):
  under a batch its data file read, 19 s after the run started, was refused
  for 2.5 s, while the provider was already reached (OSCAR's side of the
  policy names pods). `waitForServer()` (`runPod.js`, which now holds
  `NOT_CONNECTED` and the pauses) opens a TCP connection to the internal
  port before Bruno, no request, and starts Bruno anyway once the pauses are
  over. A data file not read at the scenario's start is a WARNING at step
  00 (`__scenarioLoadError`), no longer the failed "osdmVersion is
  available" check: the next step reads it again.
  **A pod's first line within 3 minutes** (#1336, 1.11.554): on etcd a
  kept pod took a run, then sat idle before Bruno (25 MB, no CPU) for an
  hour, the deadline of a database where `RUN_IDLE_TIMEOUT_MS` is 0
  (production's). `watchFirstLine()` (`runner.js`) arms at `'pod'`, is
  disarmed by the first stdout chunk (the dispatcher's words are stderr) or
  the end, and calls `killRun()`; `RUN_FIRST_LINE_TIMEOUT_MS` (180000, 0 =
  off, whatever the silence limit says). **A runner test of a stopped run
  uses `--forceExit` when the stop is taken out**: the run's own timers keep
  Jest from exiting, and a mutation check hung there. The k3s machine's
  inotify instances are 8192 (`k3s/sysctl-oscar.conf`, guide section 3 and
  9): at 128 a campaign cut run pods' logs ("failed to create fsnotify
  watcher").
  **An empty Server Config number field is the default, never 0** (#1338,
  1.11.555). The page sends every field, a setting never stored is `''`,
  and `Number('')` is 0: the first save after 2026.593 turned the new limit
  off, and very likely gave production `RUN_IDLE_TIMEOUT_MS = 0`. `PATCH
  /v1/admin/config` deletes the row for an empty number (`isEmptyField()`,
  `backToDefault()`, reported `KEY=default`); a typed 0 still stores 0.
  Every number setting of `CONFIG_SCHEMA` carries its `default`, pinned to
  the readers' own by `admin-routes.test.js`: **a new number setting needs
  its `default` there**. The page's empty field shows it
  (`configPlaceholder()`).
  **A run waits for the API** (#1272, 1.11.525): a 27 s k3s restart had
  failed 454 queued runs (any API error was final, and each freed slot took
  the next run at once). Every call of a run goes through `patiently()`
  (`clientOf(run)`): tried again while `isPassing()` (no answer = a system
  error code, the timeout's is `ETIMEDOUT`; 401/403/408/429/5xx) for up to
  `RUN_DISPATCHER_API_WAIT_MS` (2 min), the run keeping its slot. A cut log
  (closed without `end`) or a container still running is read again from
  `resumeFrom()` (2 s before the last output: a line may repeat, none is
  lost); a 409 on the Job is this run's own lost try (`getJob`). Refusals are
  logged with a status or code, **never the API's words** (they go to the
  server only). The runner marks a process error `RUN_PROCESS_ERROR` (banner
  on the run page). `fakeApi()` has `s.down`, `cut()`, `emitTo()`, `endRun()`.
  **Only Bruno's 0 and 1 are test results** (#1287, 1.11.531): any other exit
  (Bruno's 2–13 and 255, the pod's 124/125/137/143) is `RUN_NOT_FINISHED`,
  its meaning from `public/js/run-exit.js` (shared by the runner and the run
  page, `OscarRunExit`). A k3s restart made runs end with 255 partway, every
  check passed, and they read as the provider's failure. The coverage route
  leaves out every `NOT_A_RESULT` run (`NO_CHECKS`, `RUN_PROCESS_ERROR`,
  `RUN_NOT_FINISHED`): the finished run before it stands. A new "not a
  result" sentinel goes in that list. Local mode still resolves a signal as 1.
  **So do the two messages a server start writes** on the runs it finds
  RUNNING or QUEUED (#1291, 1.11.534: `RESTART_INTERRUPTED` /
  `RESTART_CANCELLED` in `run-exit.js`, taken by `reconcile.js`; the text
  is pinned, since earlier rows hold it). A restart mid-campaign fails the
  whole queue: those runs read "not run" in the coverage until then, and the
  run page showed them as an OAuth2 failure (`auth_mode_used` is written at
  queue time). **The run page's OAuth2 banner takes any `error_message` it
  does not know**: a new message a run can carry needs its own banner.
  **A 409 is read by its reason** (#1276, 1.11.528): `KubeError.reason` keeps
  `Status.reason` when it is one word. `Conflict` (two writes of the runs'
  quota met, nothing made: 15 runs starting at once on k3s) is passing;
  only `AlreadyExists` is "this run's Job" (`createRunJob()`), and a Job
  that then reads 404 is made again within the wait. A run was refused
  with `jobs.batch … not found` for it. Log lines: `<what> failed (HTTP 409
  Conflict); trying again …` / `<what> went through (after N s)`.
  **PR 4 (1.11.490): `RUN_ISOLATION=pod`.** `launchRun()` (launcher; `launch()`
  refuses kinds in pod mode) sends `{ kind: 'run', runId, envName, envYml
  (base64), deadlineSeconds, env }` to `RUN_AGENT_HOST:RUN_AGENT_PORT` (the
  dispatcher); `podProblem()` needs `RUN_SERVER_URL` and `INTERNAL_PORT`.
  `RemoteProcess` sends any request object and emits `pod` (address). In
  `executeRun`, `podMode` skips the workspace, the env file on disk, its
  deletion and `valDir`; step 10 is `linkUploadedResults()` (report names by
  `reportCodeOf()`, the date prefix the pod's). **The run's secret is bound
  to its pod's address** (`runSecrets.bindAddress()` from the `pod` message,
  `fromRunAddress()` on first use, both after the secret is verified:
  `verifiedRunCompany()`; `internalRunCaller()` adds the pod address in pod
  mode only). A mismatch withdraws the secret and stops the run
  (`onRunPodAddress()`).
  **PR 5: the manifests** (no version: deployment files, tests, CI).
  `OSCAR_Deploy/kubernetes/runs/` (applied alone, no `-n`: every object names
  `oscar-runs`; `kubectl apply -n oscar` would refuse them) and component
  `components/pod-runs/` (dispatcher, `oscar-internal`, server patch deleting
  the `runner` container, network policies, `oscar-dispatcher-settings`).
  **OSCAR's namespace `oscar` is written in four places** (RoleBinding
  subject, run pods' policy, `RUN_SERVER_URL`, `RUN_RESULTS_URL`). The kind
  CI deletes the isolated deployment's namespace and deploys pod mode in a
  fresh `oscar` (`smoke.sh` makes the first administrator), with
  `ci/pod-runs` opening 172.16.0.0/12:3002 to the simulator. A file of the
  K8s folder may hold several YAML documents: tests read with `loadAll`.
  **An overlay changes what a component sets with a patch, never a
  `configMapGenerator` merge**: kustomize (5.1+) runs an overlay's own
  generators before its components, so a merge into
  `oscar-dispatcher-settings` fails ("does not exist; cannot merge") and a
  merge of a key the component sets (`RUN_SERVER_URL`) is overwritten; the
  kind CI met the first. `kubernetes-manifests.test.js` refuses both, in
  every kustomization and in the guide's example (no kustomize runs locally).
  **PR 6 (1.11.491): metrics.** `oscar_run_pod_start_seconds` (from
  `launchRun()` to the pod's address) and `oscar_run_pods_ended_total
  {outcome}` (`podOutcomeOf()`: the dispatcher's 124 / 125 / 143, else
  `ran`; `refused` on an error), once per run (`watchRunPod()` in
  `runner.js`); row *Run pods* of *OSCAR · Overview*, group `oscar.run-pods`
  of `oscar-alerts.yml`, pinned by `run-pod-metrics.test.js`. A pod
  removed at its deadline before the dispatcher saw it running is read from
  the Job's conditions (`jobOutcome()`), else it read as never started.
  **A slow server must not lose a batch's results** (1.11.493, first
  restore of production data on the k3s test VPS, 2026-11-09). There, under
  144 runs, the server answered `/health` too slowly. Its readiness probe
  failed, and the `oscar-internal` Service refused every run pod's call,
  both the data file and the results. Every run read COMPLETED with 0
  checks. What changed:
  - `oscar-internal` has `publishNotReadyAddresses: true`; the public
    Service does not.
  - `sendResults()` (`runPod.js`) sends a file again on no connection or
    502/503/504, with `RETRY_DELAYS_MS` (about a minute) **shared by the
    whole run**. A 4xx is not sent again. `reasonOf()` logs the fetch
    cause.
  - The runner marks exit 0 with no stored check `FAILED` / `NO_CHECKS`.
    An extraction that throws leaves the status as Bruno's exit code gives
    it. `run-detail.html` has its own banner for it: any other
    `error_message` of an OAuth2 run reads as an OAuth2 failure, so a new
    sentinel needs the same.
  - `runner.test.js` stubs `extractStructuredResults` to one check by
    default.
  **The server touches a run's working folder only through
  `worker/runFolder.js`** (#1124, 1.11.485): the run's processes write that
  folder, so nothing there is followed as a link. Reads open with
  `O_NOFOLLOW | O_NONBLOCK` (Windows: lstat compared with the open file), a
  plain file of at most 100 MB, its folder's realpath equal to the expected
  one (`runFolderCheck()`, the workspace's real path + sub-folder; the
  collection's own folder, no workspace, is not checked) and, on Linux, the
  open fd's `/proc/self/fd` path equal to it. Writes unlink the name, then
  `O_EXCL`; folders are `mkdir` without `recursive`; the collection copy is
  `copyIntoRunFolder()`, never `fs.cp`. A refusal is `ERUNFILE`; the runner
  leaves the file out with an error line (`leftOutText()`). **A new file the
  server reads or writes in a run folder goes through that module**, never
  `fs.readFile` / `copyFile` / `stat` on a path there.
  `run-folder.test.js` uses real links (Windows: Developer Mode for file
  links, else skipped; CI runs them all).
- **Nothing reaches a run's child processes or its environment file
  unfiltered** (tracker PR-03 = NEW-01 + NEW-02, v1.11.208 / OTST_V2.0.102).
  `worker/runner.js` starts two children: the Bruno CLI, and the collection's
  `mergeReport.js`. A `spawn` with no `env` option inherits `process.env`,
  which is how `mergeReport.js` was handed `ENCRYPTION_KEY`. Values were pasted
  into the Bruno env yml between quotes; a scenario code is free text a tester
  stores, and one with a quote and a line break added a second `api_base`.
  Bruno uses the last one, so the run went there with the token of whoever ran
  it, and a Test Manager's "ALL" includes testers' private scenarios. Rules:
  - **Any child process gets `env: childBaseEnv()`** (`CHILD_ENV_ALLOWLIST`),
    plus what it must have. `runner.test.js` fails if a child receives a
    variable that is not on the list, so a new server secret is not passed on.
    This stops inheritance; it is not isolation. Collection code runs as the
    server's OS user and could read `/proc/<ppid>/environ` or the data
    directory. Do not describe the allowlist as protecting against a hostile
    collection.
  - **Write a variable with `envVar(name, value)`, a scalar with
    `yamlQuoted()`. Never interpolate into that file**, not even a number or a
    server-side value. `yamlQuoted` gives a one-line double-quoted scalar of
    printable ASCII: JSON escapes, plus `\uXXXX` from DEL upwards because some
    YAML parsers break lines on U+0085, U+2028 and U+2029.
    The two, `buildEnvYml()` and `serverUrls()` are `worker/envFile.js`
    since #1728 (1.11.696); the stage of `runner.js` that writes the file
    adds the run's own variables with the same `envVar()`.
    `runner-env-yml.test.js` fails when `runner.js` holds a `- name:` or a
    `value:` line of its own.
  - **`tests/helpers/env-yml.js` is a strict reader** that accepts the four
    line shapes and nothing else. `runner.test.js` reads the file `executeRun`
    writes through it; a line pasted by hand fails there.
  - **The proof that Bruno reads back the same value** is `js-yaml` in the unit
    tests (the parser Bruno 4.2.1 uses), and a scratch run of Bruno's own
    loader, `parseEnvironment` in `@usebruno/filestore`, over generated files.
    Running the real `bru` on a three-file collection with two local listeners
    is what showed "the last `api_base` wins".
  - **`js-yaml` is a devDependency and the override is `"$js-yaml"`.** npm
    refuses a direct dependency whose range differs from its override
    (`EOVERRIDE`), so the override follows the dependency.
  - **Escaping is not the end of it: Bruno expands `{{...}}` in a value when a
    script reads it** (`bru.getEnvVar`), and `{{process.env.OSCAR_ACCESS_TOKEN}}`
    is the run's token. Checked with the real CLI. A scenario code holding
    `{{` is therefore refused in `executeRun` before the token is resolved (a
    FAILED run, nothing spawned). Bruno has no literal form for `{{`. The
    dedicated headers keep their templates on purpose (Test Manager only).
    The rule is `refusedScenarioCode()`; it also refuses a code that is not
    text. `POST /v1/runs` leaves non-text codes out of a batch: an object
    cannot be bound to the runs table, and one tester's scenario used to turn
    the Test Manager's "ALL" into a 500. **A run whose `executeRun` throws is
    never marked FAILED** (the queue only logs it), so refuse, do not throw.
    The rest of a scenario's text is in `data-file.md` (NEW-10, "Datafile text is never a template").
  - A base URL or requestor holding a `"` no longer fails the run with
    `TOKEN_FORMAT_ERROR`. The detection stays as a safety net.
  - The collection counts the datafile's codes instead of listing them when a
    `scenario_override` is missing: the run log belongs to whoever started the
    run, and the file holds everyone's scenarios.
- **`runSteps()` is split by stage** (#1390, 1.11.572; M2, second function).
  `runSteps()` reads as the run does: `loadRun`, `markRunning`, the refusals
  (`refusalBeforeStart`), `prepareRun` (token, tester's values, data file,
  working folder, environment file), `runProcess` (one function per watcher:
  `armRunTimeout`, `watchSilence`, `armTokenWatchdog`, `followOutput`), then
  `finishRun`. **The stages share one object, `run`**: a stage takes what it
  needs by name and adds what the next ones need (`Object.assign(run, …)`);
  what the output showed is `run.seen`. A run that cannot go on before its
  process ends in `failRun(runId, reason)`, never in a status written by
  hand (`run-log-batches.test.js` counts the three writers). **How a split
  of a server function was proved** (scratch files, not in the repository):
  - a Jest set-up file (`--setupFilesAfterEnv`) records after each test what
    the runs left (log lines decrypted and in order, the runs' rows, the
    artifacts, the mocked `spawn` / `RemoteProcess` calls), old and new code
    on the same tests, the two records compared. A test's own `afterEach`
    clears the mocks before the set-up's reads them: keep the reference to
    `mock.calls` taken in `beforeEach`, which a clear leaves as it is;
  - one fault at a time in the new code, a copy of the module and of each
    test file per fault, Jest in a process of its own for each, ended at the
    first failed test by a test environment whose `handleTestEvent` exits.
  **Two unchanged copies go with every such run as a control**: twice they
  did not pass and the count was void. Several Jest processes share
  `os.tmpdir()/oscar-test-collection` (give each its own `TEMP`), and a
  record that holds the machine's `PATH` differs between `npx jest` and
  `node jest.js` (record the machine's variables by name only).
  `runner.test.js` gained 34 tests for what the faults showed no test held.
- **What reads a line of a run's output is `worker/logParser.js`;
  `worker/runner.js` keeps the run's stages** (#1728, 1.11.695).
  `inferLevel()` and the `LogParser` class, with their three patterns, moved
  as they were (202 lines); `runner.js` takes them by name and still exports
  them, so what took them from `runner.js` finds them there. The file reads
  lines and keeps the place a run is at: it takes one name from one module
  (`INTRUSION_MARK`), no database, no file, no process. **The lint's record
  of a function over a limit follows the function by hand**: the old file's
  count goes down by one, the new file gets its own entry, and the totals of
  `lint-config.test.js` do not move (`parse()`, complexity 30, went from
  `runner.js` to `logParser.js` so). **How a move of pure code was proved**
  (scratch files): the old `runner.js` and the new files each read the same
  532 streams of lines, 331,893 lines: what the Bruno CLI printed for 66
  scenarios on a local simulator (41,469 lines), each as printed, with the
  run naming its scenario, and in six seeded variants (level tags, marks,
  scenario and retry lines with one- and two-digit counters, request rows
  with statuses from 099 to 1000, stack frames, cut and doubled lines, what
  is not text). Compared line by line: what `parse()` answers, the level,
  and the parser's own state after. Every line of code of the new file was
  run. One fault at a time (131, two unchanged copies as control): the
  first streams left five unseen, four for want of a two-digit counter or of
  a 6xx status, added since; the last changes a letter of `oauth` in a
  pattern where `auth` already matches it.
  **The environment file's writer went the same way** (1.11.696):
  `worker/envFile.js` holds `serverUrls()` with its helpers, `yamlQuoted()`,
  `envVar()` and `buildEnvYml()`, 123 lines moved as they were; `runner.js`
  takes the four by name and still exports the three it exported. **A line
  a moved function logs keeps its module name**: the new file's logger is
  made with `{ module: 'runner' }`, so the one line it writes (a schema
  address on the loopback) is found in the log where it was. Compared, old
  against new: 10,060 files written (1,566 real scenario codes, then seeded
  variants of each argument), `yamlQuoted()` on 87,102 values (every UTF-16
  code unit alone among them), and `serverUrls()` under 15,093 settings of
  the four variables it reads, in sequences on a module loaded afresh, with
  every line logged. One fault at a time (102, two unchanged copies as
  control): the comparison left two unseen, both in how the runner's own
  stage writes its variables, which only a run shows; `runner.test.js`
  gained the test that sees them.
  **Why a run is not started went the same way** (1.11.697):
  `worker/runRefusals.js` holds `refusalBeforeStart()` and the eight
  functions it asks in turn (the run's company and member, a suspended
  endpoint, the scenario's code, the OSDM endpoint, the text of the data file
  and of the Test Framework, the OSDM version) with `datafileForChecks()`,
  158 lines moved as they were. `runner.js` takes five of them by name and
  still exports the three it exported; `refusedTesterValues()` stays with the
  stages, because it ends the run itself. The new file writes nothing: no
  status, no log line, no row. **A move that takes its `require` lines with
  it changes the order in which modules are first loaded**: here the same
  modules are loaded from `runner.js` (80) and from `server.js` (264), and
  23 of them after others than before. Read what each of those does when it
  is loaded before calling the move neutral (here: constants and caches of
  their own). **A helper of a few lines that both files need is written in
  both by the assembling script**, from the same lines (`fsExists()`), not
  exported from one for the other. Compared, old against new, on one seeded
  database, 18 data files and a name resolver that answers the same on both
  sides: 37,207 cases (each function alone on real and seeded values, then
  13,450 whole chains under six settings of the launcher), 23,567 of them
  refusals in 40 different sentences, with the count of the data file's
  reads and the names looked up, in order. **A name that does not resolve
  is asked three times over two seconds**: a comparison keeps such names to
  a few (the first run took six minutes for want of that, then 14 seconds).
  **The simulator's scenarios are shared with everyone**: a case about what
  a tester is told needs scenarios that are each one's own, and the two
  faults in who is told as a Test Manager stayed unseen until the cases had
  some. One fault at a time (135, two unchanged copies as control): one
  stays unseen, the removal of a line that answers "no refusal" for a
  company without a framework, which the rule after it answers too.
- **What a run asks of the server is `src/runCalls.js`; `server.js` registers
  the three calls of the public port and listens on the internal one**
  (#1728, 1.11.698). The run's copy of the data file with what is added to
  it, the data file's schema, a renewed token, the result files, the run's
  output and a kept pod's next run: 593 lines moved as they were, with
  `fromThisMachine()`, `verifiedRunCompany()`, `internalRunCaller()` and the
  internal port (`internalApp`) itself, which holds a run's calls and
  nothing else. **A call of a run on the public port is registered in
  `server.js`**, under `fileDownloadLimiter`, where the three stood: the
  tests that read the server's routes (`openapi-coverage`, `runner-calls`)
  read them there. **A call of the internal port is registered in
  `runCalls.js`**, and `server.js` adds nothing to that port
  (`run-calls.test.js`). The file is beside `server.js` because its code
  names folders and modules from where it is (`__dirname`, `./utils/…`).
  `fromRunAgentContainer()` is in both files, written by the assembling
  script from the same lines: `server.js` asks it before the redirect to
  https, `fromThisMachine()` after its own look at the forwarding headers.
  **A file cut out of one that a workflow names by path is added to that
  workflow's list in the same pull request**: `ci-kubernetes.yml` starts on
  `server.js` for what a run pod calls, and now on `runCalls.js` too
  (`kubernetes-manifests.test.js` holds both).
  **How a move of routes was proved** (scratch files): each side is a
  process of its own that loads one tree's `server.js` on two ports, with a
  database, a collection folder and a data folder of its own, the same
  seeds and the schema file at the same date; a script sends the same calls to
  both and records, for each, the answer (status, headers, length, a hash),
  the lines logged and the audit lines written, then the counters, the rows
  of each table and the files left. 2,186 recorded cases and 3,128 calls,
  in each of the three ways a run is started (child processes, the runner's
  container, a pod per run): every kind of account and session against
  four companies, the names of a file, the run's secret from this machine,
  the runner's container and elsewhere, stored files that cannot be read,
  the simulator's data file under the seven reference configurations and
  five providers' data files, 240 seeded variants of a data file with a
  Test Framework and Test Data, the token, result files (three in flight,
  100 MB), output batches, kept pods, and both rate limits to their end.
  What the record must not hold: a time, a random id, a port, the audit
  line's tie. **It holds the names a logger was made with** (`bindings()`):
  a line logged through a child logger is another line in the log, and the
  record did not show it until it kept them. **It holds no line that
  reports how long something took**: on a loaded machine the server warned
  of a slow statement of the script's own, a difference that came once and
  not again. A difference counts when it comes twice.
  **Two comparisons never run on one tree at a time**: the folder of the
  data files is named from where the code is, and four runs on the same
  tree wrote one another's files. **A rate limit is emptied between two
  groups of calls** (each limiter given a store the script can empty), or
  the 301st call of the script is refused for a reason that is not its
  own. Every line of code of the new file was run but four: the handlers'
  own checks of a run's id and secret, which `runSecretFirst()` answers
  before them, and the folder check after the name's pattern. One fault at
  a time (278, two unchanged copies as control): 252 seen at first. Nine
  more once the cases had what they pointed at: a child logger, a company
  whose name begins with a digit, two files in flight of which one ends, a
  file written again in place with the same size, a framework that adds
  nothing and one whose steps each change one scenario, a call without the
  secret whose body has not come. Seventeen stay unseen: seven in the four
  lines above, three in lines written for the move that change nothing as
  the two files are wired, five where both forms answer the same, one in
  the collection's default folder, one in what is answered to a caller
  that has gone.
- **A batch is read through `runs(company_id, batch_id)`, and shared in one
  transaction** (#221 review, P7, 1.11.622). No index names a batch alone: a
  read by `batch_id` only reads every run of every company. The four routes
  that share a batch (`batchRunsOf()` in `routes/runs.js`) read it over the
  family of the request's company (the distributor and its providers, as
  `waitingRunsOfCompany()` does), then `canUserSeeRun()` decides run by run:
  a member sees a run of no other company, so a provider's batch is found
  whether the request names the provider or not. `ORDER BY +queued_at`, as
  for whole batches (#1227). **A new read of a batch names the company, or
  the family**; `batch-sharing.test.js` reads the plan. A call's writes are
  one `transaction()`: a share and its audit line were two commits a run, and
  a call that failed partway left the runs before it shared.
  **Every other read of one batch is held to the same** (1.11.624): the
  API's `GET /v1/api/batches/:id` and its run list with `batch_id`,
  `GET /v1/runs/batch/:id` and its `reports.zip`. **Naming the company is
  not enough: the plan follows the database's statistics.** Without any
  (they are not refreshed by default since #1269), `company_id = ? AND
  batch_id = ? ORDER BY queued_at` is read through the index that gives the
  order, every run of the company, and a statement that also says
  `user_id = ?` through the index on the user, every run of the account;
  with statistics SQLite takes the batch's index by itself. So a read of a
  batch sorts by `+queued_at`, then by `id` (what the walk in date order
  gave two runs queued together), and an account's read names its company's
  family and `+user_id` (`batchScope()` in `routes/api.js`): an account's
  runs are in its company or one of its providers, and `canUserSeeRun()`
  refuses any other. `batch-reads.test.js` reads the plan of the statement
  each route runs. Measured on 60,000 runs of a company, a batch of 100:
  3 to 9 ms a call before, under 0.1 ms after; with statistics, the same
  0.06 ms both ways. Seen, left: a page of an account's runs *without* a
  batch sorts all the account's runs at each call (10 ms for 30,000), with
  or without statistics.
- **A line of a run's output is logged once it is whole, and a known
  deviation's line is one the run's company declares** (#221 review,
  1.11.637). A process's output comes in pieces that end anywhere, in a line
  or in a character. `worker/outputLines.js` `lineFeeder(onLine)` reads one
  stream: a line is given when its line end has come, what follows a piece's
  last line end waits for the next piece, and `end()` gives a last line that
  had no line end. `followOutput()` has one reader a stream and returns the
  function `runProcess()` calls when the process has closed or was lost;
  `runMergeReport()` reads alike, one log line a line. So a line's level,
  what `maskRunSecrets()` masks in it and what is read in it (the run's
  intrusion tag, a 401, a known deviation) are those of the line the process
  wrote. **A new reader of a process's output takes a `lineFeeder` a stream
  and ends it when the process has ended; it never splits a piece.**
  - **A line holds `MAX_LINE_CHARS`** (64 KB, a pipe's piece: a line that
    came whole before comes whole). One longer is given at that length and
    its rest is left out, to its line end: what follows the cut is never read
    as a line's start, and an output without a line end keeps no more than
    that in memory. A line is stored at 4,000 characters anyway
    (`logEvent()`).
  - **A character is decoded once whole, where bytes become text**: a
    `StringDecoder` a stream in the feeder, in the runner agent
    (`runner-agent/agent.js`), in the dispatcher's read of a pod's log
    (`run-dispatcher/dispatcher.js`, one decoder a read, since a read of the
    log starts at a line's start) and in a kept pod's sender
    (`run-pod/outputSender.js`, since #1309). Never `chunk.toString()` on a
    piece of a stream.
  - **A known deviation's line is one the run's company declares**
    (`utils/knownDeviationLines.js`). The readers of a run's warnings count a
    known deviation as applied from its line (`knownDeviationOf()`: the
    coverage's *Passed with deviation*, a run's detail, the API's
    `passed_with_deviation`), and a run's output is also made of what the
    provider answered. The Bruno CLI writes a script's `console.log` as it
    is, each of its lines at a line's start (tried with the pinned CLI). So
    `followOutput()` passes each line through `knownDeviationLines(declared)`
    before it is stored. A line holding the mark is a known deviation only
    when it begins with the mark, names its step as a request is named (no
    folder, 200 characters at most), and that step with that status is a
    deviation the run's company declares (`buildProjection()` of the run's
    company, asked once a run, at the first such line). It is then stored
    written again by `knownDeviationLine()`, with the declared note. Any
    other line holding the mark is stored with `[WARNING] Known deviation
    (not declared): ` in its place: a warning of the run, which
    `knownDeviationOf()` does not read. A finding taken out of the runs while
    a run goes on gives that line too.
  - **The server's comparison and its line are the collection's.** The step
    is compared as `_normStep()` compares it in `loopback.js`, and the line is
    written as `noteKnownDeviation()` writes it:
    `known-deviation-lines.test.js` holds both to the collection, on a table
    of steps. **A line the server reads back from a run's log is checked
    against what the server knows before it is stored, or carries the run's
    tag** (as `[INTRUSION]` lines do, `utils/intrusion.js`).
- **In a run's pod too, a file the run's processes wrote is read as the file
  it is, and copied as a new file** (#221 review, 1.11.639;
  `run-pod/runPod.js`). The run's processes write the work folder, so
  nothing there is followed as a link: what `worker/runFolder.js` is to the
  server, `openPlainFile()` is to the pod (`O_NOFOLLOW | O_NONBLOCK`, a
  plain file; Windows: lstat compared with the open file).
  `readPlainFile()` sends a result from it, and `copyPlainFile(from, to)`
  copies Bruno's results under the name `mergeReport.js` reads: a part at a
  time from the file opened, to a name removed first and opened with
  `O_EXCL`, never written through. `resultsForMerge()` is the one place
  both pods ask (`runPod()`, `keptPod.js`): results that are not a plain
  file are not copied, `mergeReport.js` is not run for that run and the
  log says why; a run that left no results says nothing, as before. **Never
  `fs.copyFile`, `fs.cp` or `fs.readFile` on a path of the work folder once
  Bruno has run.** A stream over a `FileHandle` opened that way did not end
  (`pipeline()` with `autoClose: false`): the copy reads and writes the two
  handles.
- **A run pod asks a name with two dots or more as it is; an address inside
  the cluster is a Service's full name** (#1727, 1.11.686;
  `run-dispatcher/jobSpec.js`, `DNS_NDOTS`). `jobOf()` gives a run pod and a
  kept pod `dnsConfig` with `ndots:2`, and names no `dnsPolicy`: the
  cluster's resolver and search domains stay. With the cluster's own 5, a
  provider's `api.example.com` was tried with each search domain first, at
  every connection Bruno opens.
  - **`RUN_SERVER_URL` and `RUN_RESULTS_URL` are
    `oscar-internal.oscar.svc.cluster.local`**, set by the component
    `pod-runs` alone. The three-part form has two dots: a run pod would ask
    the resolvers outside the cluster for it first, and on k3s one of those
    that refuses the machine fails names (`deployment.md`).
    `kubernetes-manifests.test.js` reads every deployment file, script and
    guide for that form, and `asksOutsideFirst()` is the rule in one place.
  - **The run image's resolver is glibc's** (`node:24-slim`): a name it
    fails to find as it is, it then tries with the search domains. Alpine's
    does not: on such an image the three-part form would not resolve at all.
  - **The dispatcher warns at its start, it does not refuse**
    (`startupNotes()`): an overlay of an installation may still give the
    three-part form, which works, slower.
  - **Proved by the CI on kind and on k3s**, where a run pod reaches the
    internal port by that name and the simulator by an address. Not measured:
    the questions a run saves.
- **The dispatcher follows its pods by one watch, and a run reads what its
  pod is, never what happened to it** (#1727, 1.11.686;
  `run-dispatcher/podWatch.js`). Each run listed its own pod once a second
  until then, from its Job made to its pod running, and again after its log
  closed. Now the pods are listed once and watched, and a run reads its pod
  in the copy the watch keeps (`follow(job)`: `now()`, `changed(ms)`).
  - **One watch for every pod the dispatcher made** (its `managed-by`
    label), not one per run: one connection and one list whatever the number
    of runs, where a watch per run would open as many connections as there
    are runs and list at each. It is open only while a run or a kept pod is
    followed, and 30 s after: a dispatcher with no run asks nothing.
  - **A watch that ends is followed by one list, and a new watch from the
    position that list gives.** Whatever ended it: its time over (60 s,
    `timeoutSeconds`), a lost connection, the server's word that the
    position is too old (HTTP 410, or an `ERROR` line), a line that is not
    one. **Never watch again from the last change received**: the list is
    what makes a change that fell between two watches read, and what makes
    one sent twice change nothing. A watch that ends as it began is asked
    again after a pause that doubles, not in a loop.
  - **What a pod was seen to be stays true; that a pod is not there, or is
    late, is judged in step only** (from a list until its watch ends). A run
    never ends as "pod gone" or "did not start" on a copy the API server no
    longer confirms. An answer to the list that is not a list is a failure,
    never "no pod".
  - **The wait of #1272 is each run's own.** While the list or the watch
    fails, a run gives up `RUN_DISPATCHER_API_WAIT_MS` after the later of the
    failure's start and the moment it began to follow; a refusal waiting
    cannot cure ends the runs that followed when it came, at once. The log
    has one line for the outage (`watching the pods failed (…)`), and one
    when it is over.
  - **The Role gives `watch` on pods** (`runs/dispatcher-role.yaml`), and
    nothing is written to a pod. Where the runs' namespace is still an
    earlier release's, the list works and the watch is refused 403: the
    pods are then listed every `pollMs` for all the runs together, the log
    says once what to apply, and the watch is tried again every minute. The
    Jobs are not watched: a Job that has no pod is read after 1, 2, 4 then
    every 8 `pollMs`.
  - **The time of a watch is what finds a connection lost without a word.**
    Node's HTTP/1.1 client has no ping: a watch asked for 60 s and still
    open 15 s past that is taken for lost. Raise `WATCH_SECONDS` and a
    silent loss is followed for as long.
  - **The stand-in API server is `tests/helpers/fake-kube-api.js`**, spoken
    to by the dispatcher's own client. Its `s.beforeList` puts a change
    between two watches, where no watch sends it. A test world waits for
    its runs' removals before it closes its API server: a removal still
    being tried keeps the test's process from ending.
  - **A test that reads a line of the dispatcher waits for that line, not
    for the stand-in's count of watches** (`run-dispatcher-watch.test.js`,
    seen on #1767's check, 2026-12-28). The stand-in counts a watch as it
    answers (`s.watchers`); the dispatcher writes `the pods are watched
    again` once it has that answer, a moment later. A test that waited for
    the count and read the log at once passed in one test run of a commit
    and failed in the other. **To try it, write the line later**: a wait of
    40 ms before the line in `watchFrom()` failed the old test every time,
    and the test must pass with it. It must still fail when the line is
    not written. A wait on `s.watchers` followed by an act on the stand-in
    (a watch ended or cut, a change sent) needs no more than the count.
  - **Counted on the stand-in, at production's pace:** a run made 12, 21 and
    44 calls when its pod took 3, 12 and 35 s to start (6, 15 and 38 lists);
    it makes 6 of its own, and the pods are listed once and watched once a
    minute for all the runs together. Ten runs at once: 210 calls, now 62.
    Not measured: runs a minute on a cluster.
  - **A run that ended does not show that the watch works; the dispatcher's
    own line does.** Where the pods are only listed, a run ends all the
    same. When the watch is left, the dispatcher writes `the pods were
    followed for 95 s (lists: 2, watches: 2, changes received: 14)`
    (`said()`): a watch opened that sent no change, or many lists for the
    time, is a watch that does not work. `ci/pods-watched.sh` reads that
    line on kind and on k3s after the last run in a pod, with the
    dispatcher's right to watch; a campaign reads it for what following the
    pods cost. The line's words and the script's `shape` go together: a test
    gives the script the line the dispatcher wrote.
