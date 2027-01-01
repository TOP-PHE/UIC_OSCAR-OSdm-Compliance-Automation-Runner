# CI, GitHub settings and dependencies

The required checks and the events that start a workflow; Dependabot, `overrides` and combined dependency pull requests; the pinned Bruno CLI and base image; SonarCloud's app and its type check; the move to Express 5; the scans of the Kubernetes set-up and of the images; how a change is written down for its release (`changes/`). Code: `.github/workflows/`, `Oscar_Server/bruno-cli/`, the `package.json` files, `Oscar_Server/scripts/assemble-changes.js`.

- **CI required checks**, eight, as the protection of `main` answered on
  2026-12-10 (the record is *OSCAR - GitHub and CI set-up*, § 2, with the
  command to read them again in its § 10): `Lint, audit, test`, `Docker image
  build`, `Container image scan (Trivy)`, `Validate Bruno collection`,
  `Analyze (javascript-typescript)`, `Analyze (actions)` (required since a
  day between 2026-11-22 and 2026-12-10), `Scan repo for secrets`,
  `SonarCloud Code Analysis`; and the branch must be up to date. **GitHub
  requires jobs of the workflows, by their names.** *SonarQube Quality Gate
  check* is a step of the job `SonarCloud Code Analysis` (`sonar.yml`), not
  a check: a red gate fails that step, so the job, and that is how the gate
  holds a pull request (#460, 2026-07-02, cleared the accessibility and
  duplication backlog that kept `main`'s gate red). Run and **not**
  required: `label` (PR labeler), `CodeQL` (the results check), the
  SonarQube Cloud App's own `SonarCloud Code Analysis`, and the Kubernetes
  CI. Dependabot-triggered runs skip steps needing secrets (GitHub withholds
  secrets from bot PRs) but still report the job green.
- **No workflow is started by `pull_request_target`; a run that fails at
  start-up shows nowhere on its pull request** (#1565, 2026-12-10). Since 2 December
  2026 GitHub blocks that event by default in a public repository with no
  Actions event policy of its own (brownouts on 9 and 16 November, 16:00 to
  18:00 UTC). The path labeler was on it: thirty runs ended *Startup
  failure*, with no job, so no check, red or green, on any pull request;
  they only went unlabelled, for a week.
  - **The API gives `startup_failure` and no reason.** The reason is an
    annotation on the run's page, which is public: a fetch of
    `…/actions/runs/<id>` reads it without signing in. Read it before
    looking for a changed setting: here nothing had changed in the
    repository, and the same runs had failed for ninety minutes on 9
    November with another text ("a scheduled brownout").
  - `labeler.yml` runs on `pull_request` now: no policy was made, GitHub's
    protection stays whole. A pull request from a fork gets a read-only
    token there, so its job is skipped (`if:`); Dependabot's pull requests
    are labelled because the workflow asks for `pull-requests: write`
    itself. On `pull_request` the workflow file and `.github/labeler.yml`
    are the pull request's own, so a change to either is tried by its PR.
  - **A workflow that needs the event needs a policy first** (*Settings →
    Actions → Policies*, the maintainer's click, recorded in the set-up
    page, § 6). `workflow-events.test.js` fails on a workflow started by it.
  - **A label named in a configuration file must exist**: Dependabot does
    not create one, it comments on each pull request (it did for `docker`).
    `dependabot.yml` names `dependencies` and the path labeler's label for
    the directory; the same test holds it. The labels are listed in the
    set-up page, § 1: GitHub's settings are in no file.
  - List such runs: `gh api "repos/<owner>/<repo>/actions/runs?status=startup_failure"`.
- **An exact-version `overrides` entry is a ceiling, and will silently block
  Dependabot** (2026-09-05, #492 follow-up). `Oscar_Server/package.json`
  pinned `overrides: { "js-yaml": "4.2.0" }`; overrides outrank every
  dependency's own range, so two high-severity js-yaml advisories (#7 merge-key
  quadratic CPU, #18 `!!omap` quadratic CPU — patched in 4.3.0/4.3.1) could
  not be cleared no matter what Dependabot opened. Now `^4.3.1`, which keeps
  the original intent (one deduped js-yaml, floored at a patched version)
  without re-freezing it. If an override must pin an exact version, comment
  why, and revisit it whenever an advisory names that package. Symptom to
  recognise: a Dependabot alert that stays open with no PR, or a PR that
  changes nothing in the lockfile.
- **The Bruno CLI and the base image are pinned** (#545, v1.11.222). The
  CLI comes from `Oscar_Server/bruno-cli/package.json` + `package-lock.json`
  (exact `@usebruno/cli`, 4.2.1 at that release), installed with `npm ci`
  into `/opt/bruno-cli` by the Dockerfile and by `ci-collection.yml`, so CI
  validates the collection against the engine production runs. Production
  had moved from Bruno 3 to 4 at an unremarked rebuild; that is what this
  stops. Things that will bite:
  - **`/usr/local/bin/bru` is a symlink to `node_modules/.bin/bru`**, which
    is itself one. Node resolves the chain to `bin/bru.js`, so its relative
    requires work; `BRU_CMD` in `OSCAR_Deploy` names that path. Never `COPY`
    the link out of a stage: `COPY` resolves it and copies only the shim.
  - **The hand patches of #428/#532 are `overrides` now.** They failed with
    `EOVERRIDE` before only because a global install has no root package and
    axios was a *direct* dependency of the thing installed. Here the root's
    one dependency is `@usebruno/cli`, so overriding its dependencies is
    allowed. Keep them `^` floors. nanoid has none: 4.2.1 ships 3.3.18.
  - **`rimraf` ^6.1.4 there, and `glob` ^14 in the server, are for
    `minimatch` 11** (#1501, 1.11.605). The advisory on minimatch 7 to 10 is
    fixed in 11 only, and **minimatch 11 does not work under a glob below
    14** (the parts of a pattern are no longer regular expressions): override
    the package that asks for glob, or glob, never minimatch alone. In
    Bruno's tree `rimraf` is declared by two Google libraries and required by
    no file. **To prove that a change in Bruno's tree touches no run:**
    compare the two installed trees by file hash, delete from a copy of the
    new one the packages that differ, and replay with that copy. In the
    server both overrides are development only (Jest 30.5.2 asks glob `^13`,
    test-exclude 7 `^10`): remove them when those packages follow.
    `dependency-overrides.test.js` holds the floors, the range and "every
    glob gets the minimatch it asks for". `npm install --package-lock-only
    --before=<a week ago>` resolves a lockfile without the versions of the
    last days. **A recording made in chunks no longer reads a stale
    report** (#1507): a report is `replay/runs/<n>.json`, `<n>` the
    scenario's place in that call of `record`, and `runOne()` removes it
    before the run. A run of `bru` that writes no report is recorded as
    `bru wrote no report` (run that scenario again); before, it was read as
    the scenario an earlier chunk had recorded under the same number, and
    showed as a difference. **`replay.js` is tested**
    (`OSDM_Simulator/tests/replay.test.js`): its functions take their places
    as a value (`placesOf(root)`; the command's own are `PLACES`), and the
    test builds a small repository under the temporary folder, with a
    stand-in for the Bruno CLI named by `REPLAY_BRU_JS`
    (`tests/fixtures/replay-bru.js`: a report for the scenario asked, or
    none). **A new path the script reads or writes goes in `placesOf()`**,
    never from an argument or a variable of the environment, and a new line
    of the script needs a test that runs it: SonarCloud counts it as new
    code (one line no test ran failed the gate of #1504). **The two gaps
    seen then are closed** (#1515). `compare` threw on a scenario recorded
    as `{ error }` (no list of checks): it is now a difference of its own,
    `did not run in the first|second recording: …`; in both recordings for
    another reason, one difference; for the same reason none, but `compare`
    then ends with a `Not compared:` line naming them (`ranInNeither()`),
    after "the same" too: nothing was compared for them. `coverage`
    recognised no file on Windows: **a file's address in V8's coverage is a
    URL, with forward slashes on every system**, so the folder is looked for
    as `/library-bruno/`, never with `path.sep`, and `lineCoverage()` hands
    `read` the address, which the script opens through `fileURLToPath()`
    (the address's own path starts with `/C:/` there). Not inside
    `lineCoverage()`: on Windows `fileURLToPath()` refuses the made-up
    addresses of `replay-lib.test.js`. No test of `replay.test.js` is
    skipped on Windows.
  - **`parse5` ^8.1.1 and `css-what` ^8.1.0 there are ES modules only, and
    a script cannot require them** (#1651, 1.11.656). Their fixes are in
    those majors alone, and no `cheerio` asks for them yet (1.2.0, the
    latest, asks parse5 `^7.3.0`; `cheerio-select` and `css-select` 5 ask
    css-what `^6.1.0`), so they are floors over it. **Bruno's developer
    sandbox compiles what a script requires as CommonJS**
    (`sandbox/node-vm/cjs-loader.js` of `@usebruno/js` reads the file and
    wraps it in a function), whatever Node can do itself: a `require` that
    reaches an ES module fails the step with "Error loading module …". Lost
    to a script: `parse5` and its two companions, `css-what`, `css-select`,
    `cheerio-select`. **`cheerio` was already lost before the floors**: its
    `undici` reads the global `File`, which the sandbox does not give
    ("File is not defined"). Loaded by Node's own `require`, `cheerio`
    parses and selects the same with either tree. The collection requires
    `ajv` and modules of Node: `dependency-overrides.test.js` reads every
    script of the collection and fails on a `require` of a package that
    loads one of the two; it holds the two floors too. Remove them when
    `cheerio` follows. **What the runs load is read from V8's coverage**:
    `replay.js` sets `NODE_V8_COVERAGE` for every run, and each
    `replay/coverage/*.json` lists the files V8 compiled (`result[].url`: a
    `file:` address for a file Node loaded, the path for one the sandbox
    compiled). `record` empties that folder at each call, so read it after
    each chunk. In the 224 `_38` runs V8 compiled 1,238 files
    of the tree, in 190 packages: none of `parse5`, of the `entities` under
    it or of `css-what`, and none of the five packages that require them
    (`cheerio`, `cheerio-select`, `css-select`, the two parse5 companions).
    The replay gave the same recordings with the two trees (65,450 checks,
    73 failed as the scenarios expect) and the same exit codes.
  - **`domutils` ^4.1.0 is a third such floor, and `axios` ^1.21.0 a plain
    one** (#1675, 1.11.663). `axios` 1.21 is the line `@usebruno/cli` 4.4.0
    asks for itself (`1.21.0`); the lockfile held 1.20.0 under an older
    floor and takes 1.21.1. `domutils` is fixed in 4.1.0
    alone (there is no later 3.x), and `cheerio` 1.2.0 and `cheerio-select`
    2.1.0, the latest, still ask for 3: a floor over them again. Version 4
    is an ES module and brings a `domhandler` 6, a `dom-serializer` 3, a
    `domelementtype` 3 and an `entities` 9 of its own, under
    `domutils/node_modules`. **Unlike `parse5` 8, it does not work under
    `cheerio` at all**: loaded by Node's own `require`, every selection of
    `cheerio` and of `css-select` throws "adapter.isTag is not a function".
    Lost to a script besides those of #1651: `domutils` and `htmlparser2`
    ("Error loading module domutils: Unexpected token 'export'"), seen in a
    real `bru run --sandbox=developer` of a one-request collection with the
    two trees; `cheerio`, `cheerio-select` and `css-select` could not be
    required before either. **Remove the `domutils` floor when `cheerio`
    asks for 4 itself**: until then anything that would load `cheerio` in a
    run breaks, and `dependency-overrides.test.js` fails on a script of the
    collection that requires a package loading it. The proof is the one of
    #1651: the two trees by file hash (every difference in `axios`,
    `domutils` and the four folders under it), the files V8 compiled in the
    224 `_38` runs (the same 1,238 with either tree, six of `axios`, none of
    `domutils`, `htmlparser2`, `cheerio`, `cheerio-select`, `css-select`),
    and the replay (the same recordings: 65,450 checks, 73 failed as the
    scenarios expect). **Two recordings can be made side by side** on one
    simulator, each from a tree of its own (the collection writes its
    reports beside itself), with `SIM_TRUSTED_ADDRESSES=127.0.0.1,::1`:
    46 minutes for the 224 scenarios in chunks of 28.
  - **`js-yaml` ^4.3.3 and `ws` ^8.23.2 are two more plain floors, and a
    run loads both** (#1806, 1.11.714). The required image scan turned red
    on every pull request on 31 December 2026, a documentation one first:
    the advisories were new, the tree was the one that had passed the
    evening before. **An advisory on a package of the tree is corrected in
    a pull request of its own, from `main`**, never in the pull request
    that showed it; the others take `main` in once it is merged. The floors
    stand over `@usebruno/cli` and `@usebruno/converters` (js-yaml 4.3.2)
    and `@usebruno/requests` (ws 8.21.3). On the lockfile as it was, `npm
    install --package-lock-only --ignore-scripts` changed the two entries
    and nothing else, each to the newest version of its range (js-yaml
    4.3.3, ws 8.23.4): read `npm view <package> time` first, for the day
    each was published. **The proof by deleting the packages that differ
    does not hold for a package the runs load**: V8 compiled 25 files of
    `js-yaml` and 14 of `ws` in the 230 `_38` runs, and none of
    `minimatch`, `brace-expansion`, `glob` or `rimraf` (Dependabot's
    `minimatch` 11.0.31 is in the same pull request). So the proof is the
    two trees by file hash (every difference in those packages and in
    `@isaacs/nonrecursive-glob-match`) and the replay with both: the same
    recordings, byte for byte (67,027 checks, 74 failed as the scenarios
    expect), and the same 1,238 files compiled. **One recording after the
    other on one simulator takes 42 to 49 minutes a side** on a developer's
    machine, 12 of them in the eight scenarios of expiry, which wait a
    minute or more each. `npm audit` of the tree went from six high to
    none; the two moderate left are `glob` 14.0.6 and the `rimraf` above
    it, which no run loads and whose fix is in glob 15.
  - **`rimraf` ^6.1.7 there is for `glob` 15, and a Dependabot title can
    name a version its lockfile does not hold** (#1810, 1.11.715). The fix
    of every advisory on glob 9.2.0 to 15.0.13 is in glob 15, which
    `rimraf` asks for from 6.1.5 on; 6.1.7 asks `^15.0.19`, a glob with
    all of them. The floor is on the package that asks, as #1501 found,
    and the lockfile then holds `rimraf` 6.1.7, `glob` 15.0.20 and
    `path-scurry` 4.1.8: glob 15 asks for no `minipass` and its
    `path-scurry` for no `lru-cache`, so both leave the tree, and `npm
    audit` of the tree reports nothing. **Dependabot's pull request for a
    package another one asks for takes the newest version that package
    allows, whatever its title says**: #1808 was titled "glob from 14.0.6
    to 15.0.20" and its lockfile held 14.0.9, under `rimraf` 6.1.4
    (`^14.0.3`), which left the advisories fixed in 15 alone and `npm
    audit` at the same two findings. Read the lockfile's diff and `npm
    audit` of its tree, not the title; the repository's alerts give each
    advisory's first fixed version (`gh api
    repos/<owner>/<repo>/dependabot/alerts`). **The proof is the one of
    #1501**, since no run loads these packages: the two trees by file
    hash (every difference in `glob`, `rimraf` and `path-scurry`, and in
    `minipass` and the `lru-cache` under `path-scurry`, which are gone),
    then the 230 `_38` scenarios replayed with a copy of the new tree from
    which `glob`, `rimraf` and `path-scurry` are removed. Its recording is
    byte for byte the one of the tree of `main` (67,027 checks, 74 failed
    as the scenarios expect), and V8 compiled the same 1,238 files in 181
    packages. **A recording of the tree of `main` already made that day,
    with the same collection and simulator, can be the first side** (its
    `.about.json` names them): copied as `replay/before.json` beside its
    `.about.json`, it leaves one recording to make, 46 minutes.
    `dependency-overrides.test.js` holds the floor and "no glob below
    15.0.14" in that tree. The server's own lockfile, where glob is a
    development package under Jest, took glob 15 in a change of its own:
    the entry below.
  - **`glob` ^15.0.14 in the server is the same fix for its own lockfile,
    and its proof is the three calls Jest makes** (#1812, 1.11.716). There
    glob is a development package, in no image (`npm ci --omit=dev`):
    Jest 30.5.2 asks for the series 13 and test-exclude 7 for the series
    10, so the override decides, `^14` since #1501. No Dependabot pull
    request can propose 15 there: its job ends on
    `security_update_not_possible`, which shows as a failed *Dependabot*
    run on the commit of `main` and is no check of ours. The lockfile
    now holds `glob` 15.0.20 and `path-scurry` 4.1.8, the tarballs of
    the Bruno CLI's tree; `minipass` and the `lru-cache` under
    `path-scurry` leave it, and `npm audit` with the development
    packages goes from 17 findings (glob, then every package of Jest
    above it) to none. **Resolve with `--before=<a day>` when the newest
    versions are of the last hours**: a plain `npm install
    --package-lock-only` took a glob published nine hours earlier and two
    packages of the evening before; `--before=2026-12-31T00:00:00Z` gave
    the versions the other tree had proved. **Jest calls glob in three
    places, each as `glob.sync(pattern, { windowsPathsNoEscape: true
    })`**: a coverage threshold keyed by a pattern (`@jest/reporters`;
    the key `global` goes through it too, as a path that matches
    nothing), `projects` given as a pattern (`jest-config`; this
    repository has none), and the files named beside a module that is not
    found (`jest-runtime`). glob 15 no longer has the stream functions,
    which none of the three uses. **The proof, with the two versions:**
    that call on fourteen patterns over this repository (the same 1,256
    paths; glob 15 gives them in another order); a project of three test
    files that goes through the three places, run by each Jest install
    (the same tests found, the same coverage report, the same answer
    with a threshold met and with one missed; the files named beside a
    missing module are the same, in another order); then the whole suite
    with its coverage, as the CI runs it. `dependency-overrides.test.js`
    holds the floor and "no glob below 15.0.14" in the server's lockfile
    too. The overrides go when Jest asks for these versions itself.
  - **`--ignore-scripts`**: the one install script in the tree today is
    protobufjs's postinstall, a warning printer. When a Bruno upgrade adds a
    `hasInstallScript` to the lockfile, read that script before deciding;
    a missing native build fails at `bru --version` in the image build.
  - **Both `FROM` lines carry a digest.** Docker Hub rate-limits shared IPs
    (429); `mirror.gcr.io/v2/library/node/manifests/24-slim` and
    `public.ecr.aws` give the same index digest without an account. Read the
    index digest, not one platform's. **The simulator's
    `deploy/docker-compose.yml` names the same digest** (pinned by
    `OSDM_Simulator/tests/deploy.test.js`), and Dependabot's docker bump
    changes the Dockerfile only: add the compose line in the same PR
    (#969, 1.11.403). `OSCAR_Deploy/kubernetes/Dockerfile.run` names it
    too (`kubernetes-manifests.test.js`). **The scan of the raw image is
    red for as long as the npm it ships has a CRITICAL finding, whatever
    the digest** (`nodejs.org/dist/index.json` gives the npm of each
    release): `cross-spawn` 7.0.6 in the npm 10.9.9 of every Node 22 from
    2026-12-07, accepted in the weekly scan's list until the base image
    moved to Node 24, whose npm 11.21.3 holds no `cross-spawn` (#1703).
    OSCAR's images remove npm; the simulator's container runs the image as
    it is and never starts npm. A digest is moved for what Node and Debian
    fixed (#1651, 1.11.656: 22.23.4 to 22.24.0), and the simulator's host
    then needs `docker compose up -d`: its automatic update only restarts
    the container.
  - **A new Node major is one pull request that moves every place naming
    it** (#1703, 1.11.673: Node 22 to Node 24, before Node 22's end of life
    on 2027-04-30). The places: `.nvmrc`, each workflow's `node-version`,
    the three image lines, the four packages' `engines` and the root entry
    of the server's lockfile (`dev-tooling.test.js` and
    `OSDM_Simulator/tests/deploy.test.js` hold them together), then
    Dependabot's comment, `CONTRIBUTING.md` and the guides. Read four
    things before choosing the major. The Debian of its `-slim` tag, in
    `library/node` of `docker-library/official-images`: `24-slim` is
    bookworm as `22-slim` was, `26-slim` is trixie, a second move in the
    same step. The history of `node:sqlite` in the target's
    `doc/api/sqlite.md`: from 24.14 a database opens with SQLite's
    defensive flag (no `PRAGMA writable_schema`, no `journal_mode = OFF`,
    no write to a shadow table; OSCAR does none of them), from 24.15 the
    module is a release candidate and no longer prints its
    `ExperimentalWarning` when the server starts, and from 24.21
    `prepare()` throws on a text that holds no statement. The HTTP server
    changes inside a major too: from 24.16 an answer destroyed before its
    turn on its connection no longer closes that connection
    (`database-and-performance.md`, `cut(res)`). **So the suites are run
    under the version the image holds, not only the developer's**: 24.14.1
    passed where the image's 24.24.0 failed a test. A `node.exe` of
    `nodejs.org/dist/v<version>/win-x64/`, checked against the published
    `SHASUMS256.txt`, runs Jest and `bru.js` with nothing installed. The
    `engines` of the Bruno CLI's tree: `@usebruno/*` 4.4.0 declare none, and the
    narrowest of the tree, `@faker-js/faker` 10, takes 24 and later. The
    npm the image bundles, which needs no scanner and no Docker: an
    image's layers are tar files a registry serves, and
    `usr/local/lib/node_modules/npm/node_modules/*/package.json` names
    each package. The proof is the Bruno upgrade's: the suites under the
    new Node, and the replay of the `_38` scenarios with the old and the
    new Node running the same `bru.js`. An installed server takes the new
    Node with its release's image. **The simulator's host needs `docker
    compose up -d`**, as for a digest, and the simulator's version does
    not move for it: a version change only restarts the container, on the
    image it already had.
  - A new Bruno version is a server release (bump + `compatibility.json`),
    even though no server code changes: it is the engine of every run.
    **Prove it with the replay first**: record the `_38` scenarios with the
    old and the new `bru.js` (`REPLAY_BRU_JS`), then `compare`. 4.4.0
    (#1483, 1.11.611) gave the same recordings of the 221 `_38` scenarios as
    4.3.0, and the same exit codes (`run-exit.test.js` reads them). 4.3.0
    (#971, 1.11.404) gave the same 165 recordings as 4.2.1; nanoid is still
    3.3.18 and js-yaml 4.3.2 in its tree.
- **Several Dependabot npm PRs open at once: combine them** (2026-10-06, #547).
  `main` requires a branch to be up to date before merging, and every npm
  update touches `package-lock.json`, so five PRs mean five rounds of rebase
  and CI. Dependabot rebases its npm PRs about three minutes after the
  lockfile changes on `main`, and sometimes fails to ("tried to update this
  pull request, but something went wrong"). Instead: cherry-pick Dependabot's
  commits, unchanged, onto one branch from `main`, check `npm ci --dry-run`,
  and open one PR. It runs the full CI, which Dependabot's own runs do not
  (they skip the steps that need secrets), and Dependabot closes its PRs by
  itself once the combined one is on `main`. A dependency-only merge does not deploy: it needs
  a release entry of its own if it should ship (1.11.205 / 2026.230).
- **A new version of the mail library is tried as the real library, against
  a mail server on the loopback address** (#1756, 1.11.688: nodemailer 11,
  from 10.6.10). `mailer.test.js` replaces `nodemailer` by a stand-in: it
  holds what OSCAR asks of the library, and sees nothing of what the library
  does with it. `mailer-smtp.test.js` runs the installed library through
  `utils/mailer.js` against `tests/helpers/smtp-stand-in.js` (`node:net` and
  `node:tls`, on a port the system gives on 127.0.0.1): the dialogue,
  STARTTLS, the sign-in, the sender, the recipients, and each failure as its
  callers read it. Nothing leaves the machine, and the file takes half a
  second. **For a new major, run it with the old version too**: unpack
  `npm pack nodemailer@<old>` in a folder outside the repository, then
  `npx jest --testMatch="**/tests/unit/mailer-smtp.test.js"
  --moduleNameMapper='{"^nodemailer$":"<that folder>/package"}'`. What fails
  there is what the major changes for OSCAR: for 11.1.0, the five tests of a
  sender that is not an address, and nothing else. What no test of the
  repository shows is the real relay: after the release, *Server Config →
  Send Test Email*. What OSCAR asks of the library for the connection
  (`requireTLS`, 1.11.691) is in `access-and-sessions.md`, on the encrypted
  connection to the mail server. The stand-in listens on a loopback address
  only: its `address` option takes one of 127.0.0.0/8 and nothing else
  (#1767, for `ci/alert-mail.js`, which gives each of its cases an address
  and may ask for port 465).
  - **`SMTP_FROM` is `Name <address>` or the address alone.** Since
    nodemailer 11 a sender that is not one address (quotation marks kept
    around the whole value, a name without an address, text after the
    address) fails every send with `EENVELOPE`, command `API`, message
    `Invalid sender`, before any connection; 10.x sent under a sender it made
    up, or with none. `getConfig()` gives the value as the environment holds
    it, trimmed, quotation marks included. Since 1.11.690 Server Config and
    the start log say so before a send is tried, by the library's own
    reading (`access-and-sessions.md`, on a sender the mail library
    refuses).
  - **The certificate is made by the test and trusted by the process, never
    by an option given to `mailer.js`.** `tests/helpers/self-signed.js`
    writes a certificate for 127.0.0.1 under a key of the moment; `trust()`
    adds it to the authorities Node trusts by default
    (`tls.setDefaultCACertificates()`, Node 24.5 and later) and answers the
    function that takes it out again. `mailer.js` then checks the stand-in's
    certificate as it checks a relay's, a certificate that is not trusted is
    a case of the test, and the repository holds no key (the secret scan
    reads `tests/helpers/`).
  - **A TLS server of a test closes the connection of a handshake that
    failed.** Node emits `tlsClientError` and leaves the socket open: a
    client that speaks plain text to that port waits for the test's time
    limit, 20 s for one fault where 5 s tell it.
  - **A connection the mail server closes comes back as `ECONNECTION` or as
    `ESOCKET`**, as the close meets the library; the test takes both. What a
    caller needs is a rejection that carries a code, and it gets one at each
    step of the dialogue.
  - **A stricter reading of addresses is measured on the addresses OSCAR can
    hold**, those express-validator's `isEmail` accepts, not on the
    library's list of what it refuses. Of 30,000 drawn ones, none without a
    quoted local part (`"…"@domain`) is read differently by 11.1.0.
- **SonarQube Cloud GitHub App is installed** (2026-07-02) — the repo was
  previously wired via the CI-token upload path only (`SONAR_TOKEN` +
  `sonarcloud-github-action`), which posts a plain pass/fail check but no PR
  decoration. Installing the App at github.com/apps/sonarqubecloud (SonarCloud
  rebranded from "SonarCloud" — the old `github.com/apps/sonarcloud` URL
  404s) added a second, distinct `sonarqubecloud`-app check plus an actual
  bot PR comment (Quality Gate verdict + issue/coverage summary). Both
  integration paths now coexist and both need to stay green.
- **SonarCloud type-checks our JavaScript, and one type can cost 20 minutes**
  (#1064). With no tsconfig, SonarJS 14.3 builds a TypeScript 6 program over
  the sources ("using default options") for its type-aware rules; without it
  the JS sensor takes under a minute. TypeScript types an object literal of
  spreads whose values are each `{}` or `{ key }` as every combination of
  them: `checkProvider()` (simulator `config.js`) reached 21 such spreads and
  the analysis of `main` went from 8 to 37 minutes, all of it charged to the
  first file needing the type (`server.test.js`). Merge many optional parts
  with `Object.assign(target, ...parts)`, not one spread literal. To find the
  file that costs: run the scan with `-Dsonar.verbose=true` and take the time
  between consecutive "Cache entry created … js:ast:" lines (the analyzer's
  own "Analyzing file" lines arrive buffered, all at the end). On a PR only
  the changed files are analysed, so the PR touching the first file to need
  such a type pays for it. The scan step uses `sonarqube-scan-action`
  (v8; the old `sonarcloud-github-action` was a deprecated wrapper around
  it) and gets no `GITHUB_TOKEN`: the GitHub App decorates PRs.
  **Four browser scripts are never analysed** (`public/nav.js`,
  `public/js/banner.js`, `esc.js`, `findings.js`): SonarJS takes a file whose
  first 2 KB hold a `/* … */` comment followed by `(function (` for a bundle.
  `sonar.javascript.detectBundles=false` would analyse them (the minified
  check that skips `osdmRequestSchemas.js` is separate), but it brings 16
  `S9383` bugs (unhandled promises in `findings.js` and `nav.js`) into new
  code, so they must be fixed first.
- **Express 5 since 2026-09-05 (#492).** Arrived as a Dependabot bump —
  express 4.22.2 → 5.2.1 — because express 4 pins `qs: ~6.15.1`, so qs
  could not move to 6.16.0 without it. The whole migration was **one line**:
  the SPA fallback in `src/server.js`. Express 5 ships path-to-regexp v8,
  where a bare `'*'` route is a hard **parse error at require-time**
  (`TypeError: Missing parameter name at index 1: *`) — it does not fail a
  request, it fails `require('src/server.js')`, so `tests/unit/server.test.js`
  died as "Test suite failed to run" with **0 failed tests**, and CI reported
  `1343 passed` while silently never running that file's 30 tests. A suite
  count that drops while the test count stays green is the signature.
  - **Use `/{*splat}`, not `/*splat`.** The Express 5 migration guide's
    headline suggestion, `/*splat`, is *not* equivalent to Express 4's
    `'*'`: it matches every path **except** the root `/`. Only the braced
    `/{*splat}` matches the root too. Both load without error.
  - Nothing else needed changing — swept and verified: no other wildcard or
    regex route paths, no `:param?` optionals, no `req.query` assignment, no
    `req.param()`, no `res.send(<status>)`, no `res.redirect('back')`, no
    `app.del()`, no `req.host`. All 21 `req.body` destructuring sites already
    used `req.body || {}`, which matters because **Express 5 leaves
    `req.body` `undefined`** (not `{}`) when there is no body or the
    Content-Type doesn't match — verified empirically. The two unguarded
    `req.body.<prop>` reads (`admin.js:756`, `auth.js:357`) sit behind
    `express-validator` `validate([...])`, which 400s before the handler.
  - Peer deps were already Express-5-ready at their existing pins:
    express-rate-limit 8, express-validator 7, helmet 8, multer 2.3,
    swagger-ui-express 5.
  - **Touching the fallback line re-opened a dormant CodeQL alert.** The
    handler's `fs.existsSync`/`res.sendFile` had always been there, but
    CodeQL scopes to the PR's diff — editing line 573 made the whole handler
    "changed code" and `js/missing-rate-limiting` fired high-severity. Same
    trap as the coverage-push notes of `tests-and-code-quality.md`: a one-line edit can inherit an alert
    for code you didn't write. Fixed per this repo's standing convention (a
    real limiter, never a suppression) with a dedicated `spaShellLimiter` —
    its own bucket, not `fileDownloadLimiter`'s, because the SPA shell is the
    unauthenticated entry point for every navigation and must not consume the
    report-download budget.
- **The Kubernetes set-up is scanned in CI** (#1438, 1.11.585): Kubescape
  (job `kubescape`) on `scans/render.sh`'s render of the overlays, `runs/`,
  monitoring and the dispatcher's Jobs (`scans/run-pods.js`), kube-bench
  (CIS k3s) at the end of the k3s job. **A finding fails unless
  `OSCAR_Deploy/kubernetes/scans/accepted.json` accepts it with its reason**,
  and an entry that no longer matches fails too (`scans/check-scans.js`, no
  dependency). A new manifest, overlay or pod field is scanned with it: fix
  the finding, or add an entry the maintainer agrees to. The dispatcher's
  `RUN_POD_USER` names the run pods' uid:group (k3s: 1000:1000; empty on
  OpenShift), and it removes Secrets by label, never lists them.
- **Trivy scans every image we publish and every image we pin** (#1453,
  1.11.590).
  The required job *Container image scan (Trivy)* builds the three images
  with `build-images.sh` (server, run, cluster) and scans each. The
  Kubernetes CI's `kubescape` job runs `trivy config` on the same render and
  on the three Dockerfiles (each in a folder `dockerfile-<name>`), through
  `accepted.json`'s `trivy` list (check + `file`, `file:Kind/name`,
  `Kind/name`). `scan-images.yml` scans weekly, one job per image, the
  release's images on GHCR and every third-party image a deployment pins
  (`OSCAR_Deploy/scans/images.js`: compose and Kubernetes `image:` lines,
  Dockerfile FROMs, the kube-prometheus-stack chart rendered with helm),
  with no credential, and on a PR changing the scan or a pinned image (not
  `compatibility.json`: a release PR names images not yet published): **a new pinned image is scanned by itself, and must
  name its digest** (`image-scans.test.js`). The weekly rule (maintainer,
  2026-11-25): OSCAR's images fail on HIGH and CRITICAL, a third-party image
  on CRITICAL only, its HIGH listed (upstream fixes them, we only move pins). **The promotion builds without
  the cache**: from it, the `apt-get upgrade` layer was weeks old.
  **What no published version fixes is accepted in `OSCAR_Deploy/scans/accepted.json`** (#1693):
  image name, advisory, package, reason, and `until`, a day six months
  ahead at most. Neither Trivy step of the weekly job decides:
  `scans/check-image.js` reads the JSON report, applies the rule and the
  list, and fails on an entry that matches nothing (a moved pin fixed it:
  remove the entry), on a finding past its entry's day (look for a fixed
  version before giving a new day) and on an entry for one of OSCAR's own
  images. The reasons name versions: read them again when a pin moves
  (`image-scan-accepted.test.js`; the list is empty since #1703). **To know whether a
  newer image fixes a Go finding without a scanner, read the `go.mod` of
  its tag**; for npm inside `node`, `deps/npm/node_modules/<package>/package.json`
  of the Node tag. **A chart's image is overridden in its values by tag
  and digest; each sub-chart writes the digest its own way**
  (kube-state-metrics: `sha: sha256:…`, Grafana's sidecar: the hex alone):
  read the chart's `_helpers.tpl`. Promtail got no image after 3.6.11
  (May 2026) while Loki went on: its entry ended when a Docker host's
  logs were read by Alloy, as on k3s (#1698).
- **A pull request writes its change log text, its entry of the compatibility
  table and its news in one file of `changes/`, and a release places them;
  no pull request writes at the top of `CHANGELOG.md`, of
  `compatibility.json` or of the news index** (#1725, 1.11.712; the
  maintainer's decisions are on the issue). Before, every pull request wrote
  at the top of those three files: two open together changed the same lines,
  and the one merged second resolved them by hand. `changes/README.md` shows
  the file and says how it is written.
  - **`assemble-changes.js` places text and rewrites none.**
    `Oscar_Server/scripts/assemble-changes.js` places each text where a hand
    put it and removes the file: the change log text at the top of the first
    heading of its name under `## [Unreleased]`, a section of its own (the
    simulator's) above the first released one, the entry of the table above
    the first release of a lower number, the news at the top of the index.
    That it only places is what makes it provable:
    of the 400 merges before it, the 235 whose additions have a change's
    shape were cut into files and placed again, and each gave the files of
    its merge byte for byte, 86 of them but for one empty line the hand had
    left after the entry. Do not make it sort, wrap or format a text. The
    others are merges of an earlier way (`current_release` moved by each
    pull request, a section per server version), not a shape it misses.
  - **The numbers are taken as before, and a test refuses the same ones
    twice**: the next server version and the next
    release number, in `package.json`, its lockfile and the file of
    `changes/`. Two pull requests that take the same ones no longer conflict
    in a file, so `change-fragments.test.js` refuses it, naming the two
    files: no release number twice, no server version with the same
    collection twice, none the table already holds, and the newest entry
    names the versions the repository is at. `main` asks a branch to be up
    to date, so the pull request merged second meets the first one's file
    and fails until it takes the next numbers. A change of the collection
    alone keeps the server's version under a release number of its own
    (2026.760 and 2026.761 did), which is why a server version alone may be
    named twice.
  - **A release number opens with the year of its date, and a year's first
    release is 001** (#1815, 1.11.717; the maintainer's decision of
    1 January 2027): after 2026.770 comes 2027.001, then 2027.002. Until
    then every number was of the series of 2026 and nothing said what a new
    year does to it: a pull request that took 2026.771 passed every check.
    `yearProblems()` of `assemble-changes.js` reads the changes that wait
    and refuses three things, by the file's name: a number of another year
    than its entry's `date`, a new year whose lowest number is not 001, and
    a number written without the zeros of the first of its year (`2027.2`:
    the table is compared as text, and would hold it beside `2027.002`). It
    reads no entry the table holds: 2026.770 is dated 1 January 2027 and
    stays the last of its series. The year is the one of the entry's date,
    not of the merge or of the release: a pull request dated in December
    and merged in January keeps its number. Nothing else needed a change:
    the workflows and the deployment's scripts read a release as four
    digits, a dot and one to six digits, and order the tags as versions
    (tried on a copy of `main` with a change that took 2027.001).
  - **An entry of the table goes by its release number**, not above everything:
    a pull request that still wrote by hand, merged while a file waits, is
    then placed around and the table stays newest first.
  - **What needs a waiting text before its release reads `changes/`.**
    Between two releases the three files hold released text, and the lines
    written at their top before #1725, which stay. Two readers need more: the kind and k3s jobs of
    `ci-kubernetes.yml` run the command on their checkout before
    `build-images.sh`, because `ci/smoke.sh` asks the server they start for
    `compatibility_status: tested`; and
    `OSDM_Simulator/scripts/release-notes.js`, run at the merge that changes
    the simulator's version, reads a waiting section when the change log has
    none. A new job that starts a server of the pull request and asks
    whether its version is tested places the changes first: the test fails
    on a job with `smoke.sh` that the two do not cover.
  - **A server started from a checkout between two releases says
    *Untested combination*.** It reads the table as it is: its version's
    entry waits in `changes/`, so its banner and `/health` say so, where
    they named the entry's release. A release's commit holds every entry,
    and a released server says *Tested* as before. The same goes for images
    built by hand from a branch: `ci/smoke.sh` passes on them once the
    command has run in that checkout, which is then not one to commit from.
  - **The folder `changes/` is not a path of `ci-kubernetes.yml`**: every pull request
    has a file there, and the workflow is started by what it tests. The
    script is one of its paths.
  - **The release's pull request runs the command first**, then moves
    `current_release` and writes its section and the collection's manifest
    (`deployment.md`). The test places the waiting files in a copy at every
    pull request, so a file that cannot be placed fails the pull request
    that brings it.
  - **A news reaches the welcome page when its release is made**; a service
    notice that must show at once is still written in the index itself.
- **The list of the notes' entries is `Documentation/Developer_Notes/INDEX.md`,
  written by the script; `CLAUDE.md` names it on one line that starts with
  `@`, and holds no part of it** (#1725, second piece, 1.11.713). The list
  stood in `CLAUDE.md` between two marker lines: a pull request that added a
  rule to a note changed `CLAUDE.md` too, and the file was held to 1,000
  lines that the list alone came to fill (999 on 2026-12-29, 683 of them the
  list). `node Oscar_Server/scripts/developer-notes-index.js` now writes the
  file whole; the list is the one that stood in `CLAUDE.md`, a part per note
  under `##`.
  - **A session is given the file with `CLAUDE.md`, at its start.** Seen on
    2026-12-29, before the list moved: a cloud session started on the branch
    had the whole file in what it was given (its first line, its last three
    and lines of its middle, quoted before any tool call), under the same
    words as `CLAUDE.md` ("project instructions, checked into the
    codebase"), and so had a subagent it started. Claude Code's
    documentation says the same of the command-line program at its launch.
    Not tried: the desktop app and the command-line program on a person's
    machine, and a long session after its context was summed up. In a
    session, `/memory` lists the files it was given: that is where to look
    when in doubt.
  - **The line is the path from the folder of `CLAUDE.md`, with forward
    slashes, on a line of its own outside a block of code**:
    `@Documentation/Developer_Notes/INDEX.md`. The test holds it there, as
    the last line of section 2.
  - **An `@` of `CLAUDE.md` or of the index stands in a code span**
    (`` `@usebruno/cli` ``): outside one, a word that follows an `@` names a
    file to load, in a loaded file too. `developer-notes.test.js` fails on
    one.
  - **`CLAUDE.md` holds 400 lines** (319 when the list left). The limit was
    1,000 for the file with its list; the list is no longer counted, and has
    no limit of its own.
  - **A conflict in `INDEX.md` is answered by the script**: take either
    side, resolve the notes, run it again. The file is never edited by
    hand, and it is not a note: the script and the folder's README pass
    over it.
