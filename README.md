# OSCAR — OSDM Conformance Automation Runner

[![License: Apache 2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)
[![Image: GHCR](https://img.shields.io/badge/image-ghcr.io%2Ftop--phe%2Foscar--server%3Astable-0090D4)](https://github.com/TOP-PHE/UIC_OSCAR-OSdm-Compliance-Automation-Runner/pkgs/container/oscar-server)
[![Release](https://img.shields.io/github/v/tag/TOP-PHE/UIC_OSCAR-OSdm-Compliance-Automation-Runner?label=release&sort=semver)](CHANGELOG.md)

**OSCAR** is the UIC platform for automated conformance testing of OSDM API
implementations. It runs a curated catalogue of [Bruno](https://www.usebruno.com/)
scenarios against a candidate API and produces structured certification
reports — without requiring testers to install a local toolchain.

> 🚀 **Just want to run OSCAR on your own VPS?**
> Follow [**OSCAR — Self-Hosted Quick Start**](Documentation/Server_Operations/OSCAR%20-%20Self-Hosted%20Quick%20Start.md)
> ([PDF](Documentation/Server_Operations/OSCAR%20-%20Self-Hosted%20Quick%20Start.pdf)).
> Takes about 15 minutes; uses the prebuilt public Docker image; no source
> compilation needed.
> On **Kubernetes or OpenShift**: follow the
> [**Kubernetes and OpenShift Deployment Guide**](Documentation/Server_Operations/OSCAR%20-%20Kubernetes%20and%20OpenShift%20Deployment%20Guide.md).

---

## What's in this monorepo

| Folder | Owns |
|---|---|
| [`Oscar_Server/`](Oscar_Server/) | Node.js + Express server, REST API, admin web UI, Bruno CLI integration |
| [`Bruno_Collection/`](Bruno_Collection/) | The OSDM conformance tests: the requests of a scenario (YAML files of an OpenCollection, `opencollection.yml`) and the library of checks they run (`library-bruno/`) |
| [`OSCAR_Deploy/`](OSCAR_Deploy/) | Docker Compose stack, nginx snippets, alerting + observability overlay; [`kubernetes/`](OSCAR_Deploy/kubernetes/) for Kubernetes and OpenShift |
| [`OSDM_Simulator/`](OSDM_Simulator/) | A stub OSDM provider for testing OSCAR itself: issues the token, answers a basic sale flow, simulates several providers |
| [`OSCAR_MCP/`](OSCAR_MCP/) | A read-only MCP server: lets an AI assistant read a company's run results through OSCAR's API, with an API key |
| [`OSCAR_API_TestTool/`](OSCAR_API_TestTool/) | `oscar-test`, an example client of the API for test automation: asks OSCAR for tests as a Company API account, waits for the verdict, writes JUnit XML |
| [`Documentation/`](Documentation/) | Architecture, specification, admin and operations guides |
| [`compatibility.json`](compatibility.json) | Tested-together server ↔ collection version matrix |
| [`CHANGELOG.md`](CHANGELOG.md) | Combined release history |

On a Docker host the deployed runtime is one image
(`ghcr.io/top-phe/oscar-server`, named by the digest each approved promotion
built and started), run as `oscar`, the server, and, when the runs are
isolated (`RUN_ISOLATION=isolated`), as a second container, `oscar-runner`,
where the scenarios' processes run. A timer of the host
restarts a container whose health check fails, and an opt-in metrics overlay
(Prometheus, Grafana, Loki, Alloy, Alertmanager) gives the dashboards, the
logs and the alerts. On Kubernetes or OpenShift it is one pod.

---

## Documentation map

### For operators deploying their own OSCAR

- 🆕 **[Self-Hosted Quick Start](Documentation/Server_Operations/OSCAR%20-%20Self-Hosted%20Quick%20Start.md)** — recommended path, ~15 min, Docker-based
- [Kubernetes and OpenShift Deployment Guide](Documentation/Server_Operations/OSCAR%20-%20Kubernetes%20and%20OpenShift%20Deployment%20Guide.md) — OSCAR as one pod on a cluster, behind an Ingress or a Route
- [Installation Guide](Documentation/Server_Operations/installation-guide.md) — the Docker Compose install step by step; section 10 compares it with Kubernetes and OpenShift
- [Server Admin Guide](Documentation/Server_Operations/OSCAR%20-%20Server%20Admin%20Guide.md) — day-2 operations, Server Config UI, observability + alerting
- [Metrics & Monitoring](Documentation/Server_Operations/metrics-and-monitoring.md) — Prometheus / Grafana / Loki stack
- [OSDM Simulator](Documentation/Server_Operations/OSCAR%20-%20OSDM%20Simulator.md) — a stub provider on a host of its own, and how to point a company at it
- [Auto-Deploy Setup](Documentation/Server_Operations/auto-deploy-setup.md) — CI image promotion, started on the VPS by digest
- [VPS Deployment Guide](Documentation/Server_Operations/OSCAR%20-%20VPS%20Deployment%20Guide.md) — legacy non-Docker manual install

### For understanding the platform

- [Solution Architecture](Documentation/Oscar_Server/OSCAR%20-%20OSDM%20Conformance%20Automation%20Runner%20Solution%20Architecture.md)
- [Specification](Documentation/Oscar_Server/OSCAR%20-%20OSDM%20Conformance%20Automation%20Runner%20Specification.md)
- [Security model + audits](Documentation/Server_Operations/SECURITY_FIXES.md)

### For maintainers and contributors

- [CONTRIBUTING.md](CONTRIBUTING.md) — how to file issues, propose changes, run the test suite
- [Developer notes](Documentation/Developer_Notes/README.md) — the decisions made and the rules to follow, one note per area of the code
- [SECURITY.md](SECURITY.md) — how to report a vulnerability privately

---

## Versioning

The server, the collection and the simulator each have a version of their
own; [`compatibility.json`](compatibility.json) lists the server and
collection pairs tested together. Three kinds of Git tag, made by a workflow
when a version moves on `main`:

| Tag | Made when | What it starts |
|---|---|---|
| `server-vX.Y.Z` | The server's version changes (`Oscar_Server/package.json`) | An image tagged with that server version. Production does not change |
| `release-YYYY.NNN` (for example `release-2026.722`) | `current_release` moves in `compatibility.json`: a release pull request is merged | The release: a server and a collection tested together. Its image is built and, once the maintainer approves, started in production by its digest, with the collection of that tag |
| `simulator-X.Y.Z` | The simulator's version changes (`OSDM_Simulator/package.json`) | The simulator's release, deployed to its own host once the maintainer approves |

A change of the collection alone has no tag of its own: it reaches production
with the next release.

At startup, OSCAR logs a warning if the running combination isn't listed in
[`compatibility.json`](compatibility.json). It never blocks — operators can
always run unsupported combinations at their own risk.

---

## Reporting issues and contributing

The repository accepts community input. Anyone with a free GitHub account
can file an issue or open a pull request:

- 🐛 **[Open an issue](../../issues/new/choose)** — bug, feature request, or operational question
- 🔒 **Security concerns** — see [SECURITY.md](SECURITY.md); please don't file public issues for vulnerabilities
- 🛠️ **Contributing code** — see [CONTRIBUTING.md](CONTRIBUTING.md)

---

## License

Apache License 2.0 — see [LICENSE](LICENSE). The names *OSCAR* and *OSDM*
remain with their respective owners (UIC, the OSDM working group); use them
in good faith and only to refer to this project.
