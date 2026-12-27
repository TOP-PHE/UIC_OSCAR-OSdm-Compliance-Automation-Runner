# OSCAR - GitHub and CI set-up

What the repository's GitHub settings, CI, SonarCloud and test environments
are, and why. This page is a **record**: GitHub keeps no history of its
settings, so a change made there is written here in the same PR, or in one of
its own.

Read on 2026-11-22 from GitHub's API (§ 10 gives the commands). Secrets are
named here, **never their values**: GitHub never shows a value again, and a
lost value is replaced, not recovered. Read again on 2026-12-10: the
protection of `main` (§ 2), the labels (§ 1) and the workflow runs that
failed at start-up (§ 6).

Related pages:
- *auto-deploy-setup.md*: making the deploy keys and the GHCR token;
- *OSCAR - Production smoke test*: the `oscar-smoke` environment and its account;
- *OSCAR - OSDM Simulator*: the simulator's host;
- `CONTRIBUTING.md`: local development, tests, pinned versions, releases.

## 1. Repository

| Setting | Value | Why |
|---|---|---|
| Visibility | **public** | The code is UIC's open source. Nothing secret is in it: credentials live in environments (§ 4) |
| Merge methods | squash, merge commit and rebase allowed; **squash by convention** | One commit per PR on `main`. `--match-head-commit` names the commit the checks ran on |
| Auto-merge | allowed | Used on request only, never by default |
| Delete head branches on merge | on | |
| *Always suggest updating PR branches* | off | |
| Code owners | `@TOP-PHE` for everything (`.github/CODEOWNERS`) | |
| Labels | 23, read on 2026-12-10: `audit-2026-05-20`, `bug`, `ci`, `collection`, `dependencies`, `deploy`, `docs`, `documentation`, `duplicate`, `enhancement`, `good first issue`, `help wanted`, `invalid`, `javascript`, `priority: P0-now`, `priority: P1-high`, `priority: P2-backlog`, `question`, `release`, `security`, `server`, `simulator`, `wontfix` | The path labeler applies eight of them (`.github/labeler.yml`). Dependabot's are in § 8. A label a configuration file names must be in this list: nothing creates it |

## 2. Protection of `main`

A classic branch protection rule. A ruleset named *main branch* exists but is
**disabled**: the classic rule is the one in force.

- **Required status checks**, eight of them, and the branch must be **up to
  date** before merging. Each is a job of a workflow, required as a check of
  GitHub Actions:
  - `Lint, audit, test` (CI · Server)
  - `Docker image build` (CI · Server)
  - `Container image scan (Trivy)` (CI · Server)
  - `Validate Bruno collection` (CI · Bruno collection)
  - `Analyze (javascript-typescript)` (CodeQL)
  - `Analyze (actions)` (CodeQL)
  - `Scan repo for secrets` (Gitleaks)
  - `SonarCloud Code Analysis` (SonarCloud)
- **Linear history** required; **conversations must be resolved**.
- **Pull request** required, with **0 approvals** (one maintainer); stale reviews are dismissed.
- Administrators are not held to it (`enforce_admins` off). By convention
  nobody merges with `--admin`.

`Analyze (actions)` is CodeQL's analysis of the workflow files themselves.
It runs again since #1375 (2026-11-22): the workflow files had left the list
of languages in May 2026, and their alerts stayed open unseen. It was not
required on 2026-11-22, and it was when the protection was read again on
2026-12-10. It was added to the rule between those two dates; GitHub does not
say on which day.

**Checks that run but are not required.** Read them before merging; GitHub
does not hold a PR on them:

| Check | Why it matters |
|---|---|
| `CodeQL` (the results check) | A new alert in a PR's diff shows here, not in `Analyze`. A large diff re-reports a file's old alerts. On a PR, CodeQL reports on the changed lines only: the whole reading is the next analysis of `main` |
| `Kubernetes deployment (kind)`, `k3s on one machine` (CI · Kubernetes) | On their paths and weekly. Auto-merge once merged a PR with the k3s job red (#1337) |
| `SonarCloud Code Analysis` from the *SonarQube Cloud* GitHub App | Its PR comment. The required check of the same name comes from the workflow |
| `label` (PR labeler) | The path labels of the PR. Skipped on a pull request from a fork. From 3 December 2026 until `labeler.yml` left `pull_request_target` it did not show at all, on any PR: its runs failed at start-up, which gives no check (§ 6) |

## 3. Tags

Ruleset **release tag** (active) on `refs/tags/release-*` and
`refs/tags/server-v*`: creation, update, deletion and force-push are refused.
The only bypass is the **OSCAR Release Bot** GitHub App (§ 5): only
`auto-tag-on-release.yml` mints these tags. A release tag starts the
promotion (§ 6).

Simulator tags (`simulator-*`) are not under this ruleset.

## 4. Environments

Every secret a workflow needs to reach outside lives in an **environment**,
never as a repository secret. Each environment admits only the branches or
tags listed.

| Environment | Protection | Branches / tags | Secrets | Used by |
|---|---|---|---|---|
| `production` | **reviewer `TOP-PHE` required** | `main`, tags `release-*` | `SSH_DEPLOY_KEY`, `SSH_KNOWN_HOSTS` | `promote-release.yml`, `refresh-collection.yml` |
| `release` | **reviewer `TOP-PHE` required** | `main` | `OSCAR_RELEASE_APP_ID`, `OSCAR_RELEASE_APP_PRIVATE_KEY` | `auto-tag-on-release.yml` |
| `simulator` | **reviewer `TOP-PHE` required** | `main` | `SIMULATOR_SSH_KEY`, `SIMULATOR_KNOWN_HOSTS`, `SIMULATOR_SSH_TARGET`, `SIMULATOR_URL` | `simulator-deploy.yml` |
| `oscar-smoke` | none (it must start by itself) | `main` | `OSCAR_SMOKE_CLIENT_ID`, `OSCAR_SMOKE_PRIVATE_KEY` | `production-smoke.yml` |

- **Every promotion waits for the maintainer's approval**, because of
  `production`'s reviewer. A job needing the deploy key cannot run unattended,
  and that is on purpose. The production smoke test has its own environment
  for that reason.
- The SSH deploy key on the production VPS is pinned, in `authorized_keys`, to
  the installed copy of `refresh-collection.sh`: whatever command is sent, that
  script runs (*auto-deploy-setup.md*). The simulator's key is pinned the same
  way to its update script.
- `simulator-deploy.yml`'s header still says "Secrets (repository)": they are
  in the `simulator` environment.
- No environment holds variables. `production-smoke.yml` reads two optional
  ones, `OSCAR_SMOKE_PROVIDER` and `OSCAR_SMOKE_SCENARIOS`.

**Repository secrets:** only `SONAR_TOKEN` (§ 7). It must reach pull request
builds, which an environment would hold up. **Repository variables:** none.
**Dependabot secrets:** none: Dependabot's runs skip the steps that need
secrets and still report green.

## 5. GitHub Apps and integrations

| App | What for |
|---|---|
| **SonarQube Cloud** (github.com/apps/sonarqubecloud) | Decorates PRs: its own check, and a comment with the gate's verdict and the new issues. The workflow's scan does not need `GITHUB_TOKEN` for this |
| **OSCAR Release Bot** (the repository's own app) | `auto-tag-on-release.yml` pushes `release-*` / `server-v*` tags with its token, the only actor the tag ruleset lets through. Its key is in the `release` environment; to rotate it, see the workflow's header |
| **Dependabot** | Version and security updates (§ 8) |

## 6. Workflows

| File | Name | Runs on | What it does |
|---|---|---|---|
| `ci-server.yml` | CI · Server | push, PR | Lint (server, pages, tests, scripts and the Bruno library), audit, unit and integration tests (server, simulator, MCP server, API test tool); Docker build; Trivy scan of the three images a release publishes (server, run, cluster) |
| `ci-collection.yml` | CI · Bruno collection | push, PR | Validates the collection with the pinned Bruno CLI |
| `ci-kubernetes.yml` | CI · Kubernetes | PR and push on its paths, weekly | OSCAR on kind (OpenShift-like and Kubernetes) and on k3s, a run on the simulator; Kubescape and Trivy on the manifests and Dockerfiles, kube-bench on k3s (`scans/accepted.json`). Not required |
| `codeql.yml` | CodeQL | push, PR, weekly | Analysis of the JavaScript and of the workflow files (`javascript-typescript`, `actions`), config `.github/codeql/codeql-config.yml` |
| `gitleaks.yml` | Gitleaks (secret scan) | push, PR | Every commit of the PR |
| `sonar.yml` | SonarCloud | PR, push on its paths (§ 7) | Tests with coverage (server, simulator, MCP, API test tool), then the scan |
| `labeler.yml` | PR labeler | PR, not from a fork | Labels by path (`.github/labeler.yml`). On `pull_request` since December 2026: see below |
| `publish-image.yml` | Publish · server image to GHCR | push to `main` | `:edge`, `:sha-…`, `:server-v…`. Production unchanged |
| `auto-tag-on-release.yml` | Release · auto-tag on merge | push to `main` | When `compatibility.json#current_release` changes, mints `release-YYYY.NNN` |
| `promote-release.yml` | Promote · release tag → :stable image | tag `release-*` | **Waits for approval** (`production`). Builds the image (`:stable`, `:release-…`), moves the VPS checkout to the release and starts the server on the image's digest; red if it is not healthy |
| `refresh-collection.yml` | Refresh · Bruno collection on production VPS | manual | Moves the VPS checkout to the release typed in (`release_tag`), which must be on `main` and not behind the checkout. Waits for approval |
| `publish-cluster-images.yml` | Publish · cluster images to GHCR | tag `release-*`, manual | The bundle and run images for Kubernetes. A push the registry refuses is sent again in the same job (#1662). When the job fails all the same, run it by hand with the release's tag (`release_tag`): it has no approval |
| `simulator-release.yml` | Simulator · tag and release | push to `main` | A new simulator version gets its tag and GitHub release |
| `simulator-deploy.yml` | Simulator · update the installed simulator | push to `main` | On a version change, updates the simulator's host over SSH |
| `scan-images.yml` | Scan · published and pinned images (weekly) | Monday 05:47 UTC, manual, PR on its paths (the scan, a pinned image) | Trivy on the current release's images on GHCR and on every third-party image a deployment pins, kube-prometheus-stack's included; one job per image; red on a HIGH or CRITICAL finding with a fix for OSCAR's images, on a CRITICAL one for a third-party image, whose HIGH findings are listed (#1453). A finding of a third-party image that no published version fixes can be accepted in `OSCAR_Deploy/scans/accepted.json`, with its reason and the day the acceptance ends (six months at most); an entry that matches nothing any more, or a finding past its entry's day, is red (#1693) |
| `production-smoke.yml` | Production smoke · OSCAR API | after a promotion, daily 06:17 UTC, manual | Three GAMMA scenarios through the test automation API, as a company's CI would |

**Actions settings:** every action allowed, but by convention each is pinned
to a full commit SHA with its version in a comment (`CONTRIBUTING.md`,
*Pinned GitHub Actions*). The default `GITHUB_TOKEN` is **read-only**, and
workflows cannot approve PRs. Each workflow declares the permissions it needs.
Values from an event reach a script through `env:` only, never written into
the script.

**`pull_request_target` is blocked here by GitHub's default, and no workflow
uses it.** Recorded on 2026-12-10 (#1565).

- **GitHub's change.** Since 2 December 2026 GitHub gives every public
  repository that has no Actions event policy of its own a default policy
  that blocks workflows started by `pull_request_target`
  ([changelog of 2026-11-02](https://github.blog/changelog/2026-11-02-pull_request_target-blocked-by-default-december-2/),
  [Securely using pull_request_target](https://docs.github.com/en/actions/reference/security/securely-using-pull_request_target)).
  It was tried on 9 and 16 November, from 16:00 to 18:00 UTC each time.
  Nothing was changed in this repository's settings.
- **What it did here.** `labeler.yml` was the one workflow on that event.
  Its runs ended *Startup failure*: six on 9 November between 16:25 and
  17:57 UTC, then every run from 3 December 04:36 UTC (thirty when counted
  on 10 December). The last one that worked is of 2 December 16:25 UTC. No
  pull request opened in those days got its path labels.
- **Where the reason is.** On the run's page, as an annotation; the API gives
  the conclusion `startup_failure` and no reason (§ 10). In November:
  "Workflows are being blocked due to a scheduled brownout of the default
  `pull_request_target` protection for affected public repositories." Since
  December: "GitHub restricts `pull_request_target` on public repositories by
  default. To allow the event trigger, configure an Actions policy."
- **Such a run has no job, so no check**: nothing shows on the pull request,
  red or green, and no required check can catch it. The Actions tab is the
  only place it is seen.
- **What was decided** (#1565). The labeler runs on `pull_request`. It needed the
  other event for one thing only, a token that may write on a pull request
  from a fork, and none of the last 300 pull requests came from one. So
  **no Actions policy was made, and GitHub's protection stays whole**. What
  it costs: a pull request from a fork is not labelled (the job is skipped;
  label it by hand). Dependabot's pull requests are labelled, because the
  workflow asks for `pull-requests: write` itself. On this event the
  workflow file is the pull request's own, so #1565 was labelled by the new
  workflow before it was merged, while the one on `main` failed once more.
- **If a workflow ever needs the event**, it needs a policy first:
  *Settings → Actions → Policies*, a policy whose event rule allows
  `pull_request_target`, for that workflow's file only and not the whole
  repository, enforcement *Active*
  ([Governing execution of GitHub Actions workflows](https://docs.github.com/en/actions/how-tos/administer/control-workflow-execution)).
  That is a setting: write it here. These pages of GitHub's were read
  through a search engine on 2026-12-10, not opened; check the names of the
  fields on the page itself. `workflow-events.test.js` fails on a workflow
  started by that event, so that the question comes before the merge.

## 7. SonarCloud

- **Organization** `top-phe`, **project** `TOP-PHE_UIC_OSCAR_Temporary`
  (`sonar-project.properties` holds sources, tests, exclusions and the
  coverage reports).
- **Scan:** `sonar.yml` with `sonarqube-scan-action`, token `SONAR_TOKEN`
  (repository secret). On a PR, only the changed files are analysed. The
  job's last step, *SonarQube Quality Gate check*, waits for the gate's
  verdict and fails the job when the gate is red: the gate holds a pull
  request through the required check `SonarCloud Code Analysis` (§ 2), and
  GitHub requires nothing under the step's name.
- **When `main` is analysed:** on a push that touches a folder
  `sonar-project.properties` names as a source or as tests (the server, the
  collection's library, the simulator, the MCP server, the API test tool),
  that file or the workflow. Any other merge (a guide, a data file of the
  collection, a deployment file) starts none, and SonarCloud goes on showing
  `main` as of the last analysis. Every pull request is analysed, whatever it
  touches: the check is required, and a required check with a path filter
  would never report. An analysis of `main` can be started by hand
  (`gh workflow run sonar.yml --ref main`). The collection's library had no
  path until #1747; `lint-config.test.js` holds the paths to the properties
  file.
- **Quality gate "OSCAR Gate"**, set in SonarCloud, not in the repository.
  Its conditions on new code, as SonarCloud answers them (§ 10):

  | Condition | Fails when | Read on 2026-11-22 |
  |---|---|---|
  | Reliability rating | worse than A: **one new bug fails it** | A |
  | Security rating | worse than A: one new vulnerability fails it | A |
  | Maintainability rating | worse than A. Code smells alone do not fail it while the rating stays A | A |
  | Coverage | below **83 %** | 95.2 % |
  | Duplicated lines | above 4 % | 0.1 % |
  | Security hotspots reviewed | below 100 % | 100 % |

  The coverage floor is the one `sonar-project.properties` documents. It had
  stayed at 35 % in SonarCloud while the repository recorded a floor raised
  step by step to 83 %; it was set to 83 % on 2026-11-22 (*Quality Gates →
  OSCAR Gate*, by an administrator of the organization). Change the two
  together. A changed gate shows in the answer of § 10 only after the next
  analysis: that answer gives the conditions as the last analysis was judged.
- **New code** is what changed since the previous *version* of the project
  (SonarCloud's "previous version" period). The version is the server's:
  `sonar.yml` reads it from `Oscar_Server/package.json` at each analysis and
  passes it to the scan (#1381). Until then it was a number kept by hand in
  `sonar-project.properties`, which stayed at 1.11.178 from 2 July to November
  2026: the gate counted four and a half months of code as new.
- **Reading a PR's issues** needs no token (the project is public):
  `https://sonarcloud.io/api/issues/search?componentKeys=TOP-PHE_UIC_OSCAR_Temporary&pullRequest=<N>&resolved=false`
  (`&branch=main` for `main`).
- Pages under `Oscar_Server/public/` are excluded from coverage: a PR touching
  only pages reads 0 % on new code, and the gate still passes.

## 8. Security and dependency features

- **Secret scanning** and **push protection**: on. Validity checks and
  non-provider patterns: off.
- **Dependabot security updates**: on. **Version updates**
  (`.github/dependabot.yml`):
  - npm in `Oscar_Server` and in `Oscar_Server/bruno-cli` (the pinned Bruno
    CLI): weekly;
  - Docker in `Oscar_Server` and docker-compose in `OSCAR_Deploy`: weekly;
  - GitHub Actions: monthly.
- **Dependabot's labels:** `dependencies`, and the label the path labeler
  gives the directory (`server`, `deploy`, `ci`). Dependabot does not create
  a label that is missing: it comments on each of its pull requests ("The
  following labels could not be found"). It did so for `docker`, which the
  two Docker entries named and the repository does not have, until December
  2026. `workflow-events.test.js` holds `dependabot.yml` to `dependencies`
  and the labeler's labels.
- **Several Dependabot npm PRs at once:** they are combined into one PR
  (cherry-picked unchanged) rather than rebased one after another
  (`Documentation/Developer_Notes/ci-and-dependencies.md`).
- **CodeQL**, **Gitleaks** and **Trivy**, as required checks (§ 2). CodeQL
  reads the JavaScript and the workflow files, and both analyses are
  required; its results check, `CodeQL`, is not.
  Trivy scans the server, run and cluster images of each PR; every week it
  scans the release's images again and the third-party images the
  deployments pin (`scan-images.yml`), since a flaw found after a build is
  not seen otherwise. What the weekly scan accepts is written in
  `OSCAR_Deploy/scans/accepted.json`, each entry with its reason and its
  end date: the maintainer agrees to each one, and an entry is looked at
  again when its day comes (the scan turns red).

## 9. Test environments outside GitHub

| What | Where | Used for |
|---|---|---|
| **Production** | `oscar.uic.org`, a VPS with Docker; runs the digest the last promotion built | The real service. Promotion only, after approval |
| **k3s test machine** | a VPS of its own, OSCAR on k3s | Load and recovery rehearsals (*OSCAR - k3s on one VPS*). Never production data unless decided |
| **OSDM simulator** | a VPS of its own, behind nginx (*OSCAR - OSDM Simulator*) | Six providers `alpha` … `zeta`, one per OSDM version. Updated by `simulator-deploy.yml`; managed from OSCAR, *Admin → OSDM Simulator* |
| **Simulator company in OSCAR** | company **UIC Simulateurs** in production, its providers ALPHA … ZETA | Manual tests and the API checks |

API accounts of *UIC Simulateurs*:
- **TOP_Gamma_API**: manual tests with `OSCAR_API_TestTool/`. It may test the six simulators.
- **GitHub production smoke**: `production-smoke.yml`, GAMMA only. Its key
  exists only in the `oscar-smoke` environment.

Locally, see `CONTRIBUTING.md`. `CLAUDE.md` § 4 covers working trees outside
OneDrive (`C:/t/…`) and their `node_modules` link.

## 10. Reading the settings again

With the GitHub CLI, as the repository's administrator:

```bash
R=TOP-PHE/UIC_OSCAR-OSdm-Compliance-Automation-Runner
gh api repos/$R --jq '{visibility, allow_squash_merge, allow_auto_merge, delete_branch_on_merge}'
gh api repos/$R/branches/main/protection --jq '{strict: .required_status_checks.strict, checks: [.required_status_checks.checks[].context]}'
gh api repos/$R/rulesets --jq '.[] | "\(.name) \(.target) \(.enforcement)"'
gh api repos/$R/environments --jq '.environments[].name'
gh api repos/$R/environments/production/secrets --jq '[.secrets[].name]'
gh api repos/$R/actions/secrets --jq '[.secrets[].name]'
gh api repos/$R --jq '.security_and_analysis'
gh api "repos/$R/labels?per_page=100" --jq '[.[].name] | join(", ")'
```

Workflow runs that failed before any job started. Such a run gives no check
on its pull request, so look here from time to time, or in the Actions tab.
The API does not say why: open the run's page (the last column) and read the
annotation at its top.

```bash
gh api "repos/$R/actions/runs?status=startup_failure&per_page=100" --jq '.workflow_runs[] | [.created_at, .name, .event, .html_url] | @tsv'
```

SonarCloud's gate, with no token (the project is public): each condition, its
threshold and its value on `main`, and where the "new code" period starts.

```bash
curl -s 'https://sonarcloud.io/api/qualitygates/project_status?projectKey=TOP-PHE_UIC_OSCAR_Temporary&branch=main' | jq '.projectStatus | {status, conditions: [.conditions[] | {metricKey, comparator, errorThreshold, actualValue}], period}'
```

## 11. Setting it up again from nothing

In this order:

1. **Repository:** squash merge, delete branches on merge, `CODEOWNERS`.
2. **SonarCloud:** import the repository into organization `top-phe`. Make the
   gate *OSCAR Gate* (§ 7) and assign it. Put the token in the repository
   secret `SONAR_TOKEN`, and install the SonarQube Cloud GitHub App.
3. **The release app (OSCAR Release Bot):** create it with repository contents read and write, so it can push tags. Put its id and key in
   the `release` environment, and add it as the tag ruleset's bypass (§ 3).
4. **Environments:** `production` (reviewer, `main` + tags `release-*`),
   `simulator`, `oscar-smoke`, with their secrets (*auto-deploy-setup.md*,
   *OSCAR - OSDM Simulator*, *OSCAR - Production smoke test*).
5. **Protection of `main`:** the eight required checks, up to date, linear
   history, conversations resolved. The workflows must have run once for
   GitHub to offer their checks.
6. **Security:** secret scanning, push protection, Dependabot security
   updates.
7. Check everything with § 10, and update this page.
