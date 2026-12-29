# Developer notes

What a developer needs to know before changing a part of OSCAR: the decisions
already made and the rules that came out of them, one note per area. Until
December 2026 they were one section of `CLAUDE.md`, which had grown past what
a person reads (#221 review); each entry was moved to its note as it was.

**Read the note of the area you are about to change, in full.** An entry opens
with its rule in bold, then says why it holds and, often, how it was found.

| Note | What it holds |
|---|---|
| [access-and-sessions.md](access-and-sessions.md) | Accounts, the sign-in and its pauses, two-factor authentication, sessions, the administrator's area, and the one rule for reading a run |
| [catalogue-and-test-data.md](catalogue-and-test-data.md) | Reference scenarios and their copies, configurations, the checklist import, stop places, journeys, timetables and calendars |
| [ci-and-dependencies.md](ci-and-dependencies.md) | Required checks, workflow events, Dependabot and overrides, the pinned Bruno CLI and base image, SonarCloud, image and manifest scans, a change written in `changes/` for its release |
| [collection-checks.md](collection-checks.md) | What the collection checks in a sale, a refund and an exchange, and what real providers' first runs taught |
| [collection-library.md](collection-library.md) | What holds for every module of the collection's library: the look at an answer, trace context, masking, how modules reach each other |
| [coverage-findings-and-ai.md](coverage-findings-and-ai.md) | Known deviations and findings, the AI analysis of results, the coverage report |
| [data-file.md](data-file.md) | A company's data file: who may change what, and the checks every writer runs |
| [database-and-performance.md](database-and-performance.md) | Migrations, and what was measured of the server's one thread and its database |
| [deployment.md](deployment.md) | The VPS and Kubernetes or OpenShift: images, promotion, backups, k3s, monitoring |
| [fares.md](fares.md) | Fare-based distribution, from the Test Framework to the refund of a fare |
| [framework-and-sale-features.md](framework-and-sale-features.md) | What a Test Framework declares and how each declaration reaches a run |
| [pages.md](pages.md) | The pages: scripts, images, loads, and the action tables of Test Config |
| [providers-and-credentials.md](providers-and-credentials.md) | Providers, the OSDM endpoint, token adapters and a tester's credentials |
| [runs-and-isolation.md](runs-and-isolation.md) | A run from its launch to its stored results, and how its processes are kept apart |
| [server-routes.md](server-routes.md) | What any server route follows: body sizes, bounded answers, rate limits, its OpenAPI entry |
| [simulator.md](simulator.md) | The OSDM simulator, its scenarios, and the replay that checks a change of the library |
| [test-automation-api.md](test-automation-api.md) | `/v1/api`: keys, API accounts, test requests, the MCP server and the example client |
| [tests-and-code-quality.md](tests-and-code-quality.md) | The lint and its limits, lessons for writing tests, the method of the code-smell clean-ups |

The rules that hold whatever the area (versions and releases, running the
tests, the key files) are in [`CLAUDE.md`](../../CLAUDE.md) at the root.
[`INDEX.md`](INDEX.md) lists the opening of every entry of every note; it is
written from the notes, never by hand, and `CLAUDE.md` names it on a line
that starts with `@`, so a Claude Code session reads it with `CLAUDE.md`.

## Adding to a note

- A new rule, decision or lesson is an entry of its own in its area's note: a
  list item at the start of a line, which opens with the rule in bold.
- Then run `node Oscar_Server/scripts/developer-notes-index.js`. It writes the
  list of entries in `INDEX.md`, which a Claude Code session reads when it
  starts; `Oscar_Server/tests/unit/developer-notes.test.js` fails until the
  list is what the notes give.
- A new note is a file of this folder: a `# title`, an empty line, one line
  saying what the note covers, an empty line, then its entries. It gets its
  row in the table above.
