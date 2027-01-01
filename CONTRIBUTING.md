# Contributing to OSCAR

Thanks for your interest in OSCAR. Everything below assumes you have a
free GitHub account and want to file an issue, propose a fix, or
contribute a feature.

## Filing an issue

Any GitHub user can file an issue. Pick the template that matches:

- 🐛 **Bug report** — something that worked before / should work, doesn't
- 💡 **Feature request** — a new capability or improvement
- 🧪 **Conformance scenario** — a new OSDM check or a fix to an existing
  Bruno scenario
- ❓ **Question** — for anything that isn't quite a bug or feature

Apply at least one label so the right person picks it up:

| Concern | Label |
|---|---|
| Server runtime, REST API, admin UI | `server` |
| Bruno collection (`.bru` files, new scenarios) | `collection` |
| Docker, CI, deploy automation | `deploy` |
| Documentation only | `docs` |

For **security vulnerabilities**, please don't open a public issue —
follow [SECURITY.md](SECURITY.md).

## Proposing a change

1. **Fork** the repository under your own GitHub account
2. **Branch** from `main`: `git checkout -b feat/short-description`
3. **Commit** small, focused changes with messages that explain *why*
   (the *what* is in the diff)
4. **Push** and open a pull request against `main`

The CI pipeline runs automatically on every PR:

- ESLint + Jest unit + integration tests
- CodeQL static analysis
- SonarCloud quality gate
- Gitleaks secret-scanning
- Bruno collection validation
- Docker image build, and a Trivy scan of the three images a release publishes (server, run, cluster)
- Coverage threshold (lines ≥ 50 %, branches ≥ 42 %)

All seven must be green before merge. A maintainer will review once CI
passes. Auto-merge is available — set it once and the merge fires the
moment requirements are met.

## Running the server locally

```bash
git clone https://github.com/TOP-PHE/UIC_OSCAR-OSdm-Compliance-Automation-Runner.git OSCAR
cd OSCAR/Oscar_Server
npm ci
cp .env.example .env   # then fill in the placeholders
npm run dev            # node --watch src/server.js
```

The dev server listens on `http://localhost:3001`. Open the same URL in a
browser to reach the admin UI.

Node 24 or later. The repository says so once, in `.nvmrc`: `nvm use` (or
`fnm use`) in the checkout takes that version. The workflows, the images and
each package's `engines` name the same one, and a test holds them together.

## Running the tests

```bash
cd Oscar_Server
npm test                          # full suite
npm test -- --coverage            # with coverage report
npm test -- tests/unit/foo.test.js  # one file
```

### What CI runs, in one command

```bash
cd Oscar_Server
npm run check                    # every step of the required job "Lint, audit, test"
npm run check -- --list          # the steps, nothing run
npm run check -- --only lint     # one kind of step: lint, audit or test
npm run check -- --skip audit    # all but one kind (the audit asks the npm registry)
npm run check -- --keep-going    # do not stop at the first step that fails
```

The steps are read from the workflow itself (`.github/workflows/ci-server.yml`),
so the command runs what CI runs: the server's lint, audit and tests, then the
lint and tests of the simulator, the MCP server and the API test tool. It
leaves out the installation (`npm ci`, yours to run once) and the jobs that
build and scan the image. Count a quarter of an hour for all of it; the lints
alone take seconds.

### A pre-push hook, if you want one

```bash
git config core.hooksPath .githooks
```

From then on `git push` runs the lints first (`npm run check -- --only lint`)
and stops on a finding. Nothing sets this up for you, and `git push
--no-verify` pushes without it. The tests are not run by the hook.

## Coding conventions

- **Language**: JavaScript (Node 24+). Files use CommonJS `require`.
- **Style**: enforced by ESLint (`npm run lint`). LF line endings (see
  `.gitattributes`); spaces, two a level, and a newline at the end of a
  file: `.editorconfig` says so to an editor that reads it. `npm run lint` reads the server and the pages with the
  server's rules, and the tests, the scripts and the Bruno collection's
  library with rules that name bugs only (`Oscar_Server/eslint.bug-rules.js`).
  A library module that needs another one requires it: the list of names
  shared through the global object (`eslint.library.config.js`) may only get
  shorter.
- **Size of a function**: `npm run lint` holds a new function to 15 paths
  (ESLint's `complexity`) and 100 lines of code, in the server, the pages'
  scripts and the library (`Oscar_Server/eslint.size-rules.js`). The functions
  that were over a limit when it was set are recorded, file by file, in
  `eslint-suppressions.json` and `eslint-library-suppressions.json`. When you
  bring one under a limit, the lint asks you to lower the record:
  `npm run lint:baseline`. The record is never raised by a command: letting a
  function over a limit in is a line changed by hand in the JSON file and in
  `tests/unit/lint-config.test.js`, where a reviewer sees it.
- **Comments**: prose-style, explain *why* (the code shows *what*).
  Architecture decisions worth preserving go into the file's top comment.
- **Rules of an area**: before changing a part of OSCAR, read its note in
  [`Documentation/Developer_Notes/`](Documentation/Developer_Notes/README.md):
  the decisions already made there and the rules that came out of them. A
  rule or lesson your change brings is a new entry of that note; then
  `node Oscar_Server/scripts/developer-notes-index.js` (a test asks for it).
- **Tests**: unit tests under `tests/unit/`, integration under
  `tests/integration/`. New modules need at least the happy path covered.

## Pinned versions

What the image build and CI install is fixed in the repository, so two builds
of the same commit get the same thing (#545). Dependabot proposes each update
as a pull request; the steps below are for doing it by hand.

### Bruno CLI

The version, and its whole dependency tree, are in
`Oscar_Server/bruno-cli/package.json` and `package-lock.json`. The Dockerfile
and `.github/workflows/ci-collection.yml` both install them with `npm ci`.

```bash
cd Oscar_Server/bruno-cli
npm install --ignore-scripts @usebruno/cli@<version> --save-exact
npm ls axios form-data nanoid @faker-js/faker js-yaml rimraf minimatch --all   # check the overrides still apply
```

- Keep the version exact (`--save-exact`): it is the engine of every run.
- The `overrides` in that file replace vulnerable copies Bruno bundles. Keep
  them as `^` floors, never exact versions (an exact override is a ceiling
  that silently blocks Dependabot). Remove one when Bruno ships the fixed
  version itself, and keep the Dockerfile comment that lists them in step.
- A new Bruno version changes the engine of every run: it is a server release
  (bump `Oscar_Server/package.json`, with its `compatibility.json` entry in
  its file of `changes/`), and the collection should be run against it before
  it merges.
- Run the same version on your own machine:
  `npm install -g @usebruno/cli@<version>`, or `npm ci` in
  `Oscar_Server/bruno-cli` and point `BRU_CMD` at
  `Oscar_Server/bruno-cli/node_modules/.bin/bru` (`bru.cmd` on Windows).
  Check with `bru --version`.

### Base image

Both `FROM` lines of `Oscar_Server/Dockerfile` carry the tag and the digest
(`node:24-slim@sha256:…`). Docker uses the digest; the tag is there for people
and for Dependabot. To move to the image the tag points at today:

```bash
docker buildx imagetools inspect node:24-slim   # "Digest:" of the index, not of one platform
```

Put that digest on both lines and say in the pull request where it was read.
A new Node major (`node:26-slim`) is a deliberate migration, not an update:
`.nvmrc`, the workflows, each package's `engines`, the image lines and the
guides move in one pull request (developer note *CI, GitHub settings and
dependencies*, on the pinned base image).

## Release process

OSCAR ships independently versioned subsystems with a central compatibility
matrix. Maintainers tag releases:

- `server-vX.Y.Z` — the server's version (an image tagged with that
  version; production changes only with a release tag)
- `release-YYYY.NNN` — a server and a collection tested together, named by
  `current_release` in `compatibility.json`; `NNN` counts the releases of
  the year `YYYY`, from `001`
- `simulator-X.Y.Z` — the simulator's version

A workflow sees a version move on `main` (`Oscar_Server/package.json`,
`current_release` in `compatibility.json`, `OSDM_Simulator/package.json`) and
creates the matching Git tag. A change of the collection alone has no tag of
its own: it is released with the next release. Contributors don't need to
tag anything manually.

### What a pull request writes for its release

One file in `changes/`, named after its issue (`changes/README.md` shows
one): its change log text under the heading it belongs to, its entry of
`compatibility.json` when it takes a version, its news when it has one. A
pull request does not write in `CHANGELOG.md`, in `compatibility.json` or in
`Oscar_Server/public/news/index.json`: two pull requests open together would
change the same lines there.

It takes the next server version and the next release number as before
(`Oscar_Server/package.json`, its lockfile, its file of `changes/`). When
another pull request took the same ones and was merged first, `npm test`
says so by the names of the two files, and the second takes the next.

A release number opens with the year of its entry's `date`, and the first
release dated in a new year is `001` of that year: after `2026.770` comes
`2027.001`, then `2027.002`. `npm test` refuses a number of another year
than its date, a new year that starts elsewhere, and a number written
without its zeros (`2027.2`).

```bash
node Oscar_Server/scripts/assemble-changes.js --check
```

says what waits and whether it can be placed.

### What a release's pull request does

1. `node Oscar_Server/scripts/assemble-changes.js` places every waiting text
   in the three files and removes the files of `changes/` (its `README.md`
   stays).
2. It moves `current_release` in `compatibility.json` to the newest entry.
3. It writes the release's own section in `CHANGELOG.md`, and the
   collection's manifest
   (`node Oscar_Server/scripts/generate-collection-manifest.js`).

The merge of that pull request is what the tag `release-YYYY.NNN` is made
from.

## Pinned GitHub Actions

Every `uses:` in `.github/workflows/` names a full commit SHA, with the
release it is in a trailing comment (#545):

```yaml
uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
```

A tag can be moved by whoever controls the action's repository; a commit
cannot. Dependabot (`github-actions` ecosystem, monthly) proposes new
releases and updates the SHA and the comment together. To pin or update one
by hand, take the commit the tag points to, not the tag object:

```bash
git ls-remote --tags https://github.com/actions/checkout 'v7.0.1*'
# an annotated tag lists two lines: use the one ending in ^{} (the commit)
```

Name the most precise release that points at that commit in the comment
(`# v7.0.1`, not `# v7`), so Dependabot and a reader see the same version.
A new action is added pinned the same way.

## The repository's GitHub and CI set-up

Branch protection, required checks, environments and their secrets, GitHub
Apps, SonarCloud and the test environments are recorded in
[OSCAR - GitHub and CI set-up](Documentation/Server_Operations/OSCAR%20-%20GitHub%20and%20CI%20set-up.md).
A change to them in GitHub or SonarCloud is written there too.

## Questions

Open a `question`-labelled issue or ping the maintainers in the discussion
that triggered your contribution. We try to respond within a few business
days.
