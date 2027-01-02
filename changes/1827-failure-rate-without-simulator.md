### Changed

- **The alert on failed runs leaves out the runs of the registered simulator** (#1827; server 1.11.719, listed as 2027.005 without moving `current_release`; collection unchanged).
  - **Before:** `OscarRunFailureRateHigh` fired when more than half of the runs that ended in a quarter of an hour ended FAILED, for ten minutes, whatever the run. A batch of the simulator's error simulations (scenarios made to fail, which show that OSCAR finds what the simulator injects) ends FAILED by design: run alone on a server, it fired the alert, which resolved by itself when the runs left the window. Seen on 2 January 2027: 50 such runs, 39 FAILED as expected, and the e-mail ten minutes later. Nothing was wrong.
  - **Now** the server counts each run that ends a second time, by where it went: `oscar_runs_by_endpoint_total{endpoint, status}`, with `endpoint="simulator"` when the run's company or provider has an OSDM endpoint that is an address of the simulator registered on the server (*Admin → Simulator*: the same host and port, under the simulator's own path, its administration path left out), and `endpoint="other"` for every other run. The alert reads `endpoint="other"`, on a Docker host (`oscar-alerts.yml`) and on a cluster (`prometheus-rules.yaml`). Its threshold, its window and its ten minutes are unchanged, and its e-mail now carries `endpoint = other`.
  - **The simulator's runs that pass do not hide a provider's failures either:** they are out of both sides of the division.
  - **What is read, and when:** the company's endpoint and the registered address, when the run ends. Nothing is kept: a company moved from the simulator to its own system counts as `other` from its next run. A run that cannot be placed (a company that is not found, a read that fails) is `other`, and so is every run of a server with no registered simulator, which behaves as before.
  - **`oscar_runs_total` is unchanged**, and so are the rule `OscarQueueStuck` and the dashboard's panel, which read it: a simulator's run ending is a run ending. The new counter is one of its own because a second label on `oscar_runs_total` would be left in the sum `OscarQueueStuck` sets against a metric without labels, and match nothing.
  - **What it gives up:** an outage of the simulator itself no longer fires this alert. The workflow *Production smoke · OSCAR API* runs simulator scenarios through production every morning and after each promotion, and fails by itself. No rule of its own for the simulator's runs is added.
  - **On a Docker host, after the promotion:** `docker exec oscar-prometheus kill -HUP 1`, so that Prometheus reads the rule of the release. Until then the rule of before applies. The rule reads a metric the server writes since 1.11.719: on a cluster, apply the rules with the server, not before it (beside an older server the rule has no series and never fires).
  - **Tests:** `run-endpoint-counter.test.js` (34): which addresses are the simulator's (sixteen cases, then as registered), where a finished run went, the server loaded and sent the queue's two events (a company on the simulator, on its own system, without endpoint, not found; a company moved; no simulator registered; the two counters say the same total), and the rule on both hosts with its unit tests for `promtool`, whose annotations are held to the rule's. Ten changes that each take a part away fail it. `prometheus/tests/run-failure-rate.test.yml` (6 cases): the alert after ten minutes of providers' failures; none for the simulator's error simulations, alone or beside providers' runs that pass; a provider's failures not hidden by many simulator runs that pass; exactly half; the alert gone once the runs have left the window.
  - **The tests' helper that loads the server waits for the start's check of the audit trail** (`tests/helpers/loaded-server.js`). The new test file is short: run alone, it passed its 34 tests and ended with code 1, because that check, made in turns, ended after the file had. `closeLoadedServers()` now waits for the check being made. Nothing of the server changes.
  - **Not verified here:** the rule's own tests need `promtool`, which this machine does not have: the CI's job runs them with the pinned Prometheus. The alert on a real server, with real runs, is seen after the release.
  - **Documentation:** *metrics-and-monitoring* (the counter and what the alert reads), the Admin Guide's row of the alert, and the developer notes (`deployment.md`).

```json compatibility
{
  "release": "2027.005",
  "date": "2027-01-02",
  "server": "1.11.719",
  "collection": "OTST_V2.0.303",
  "min_collection": "OTST_V2.0.103",
  "max_collection": "OTST_V2.0.x",
  "notes": [
    "Server 1.11.719 (#1827): the alert on failed runs (OscarRunFailureRateHigh) leaves out the runs of the simulator registered on the server. The server counts each ended run by where it went (oscar_runs_by_endpoint_total, endpoint simulator or other), and the rule reads the others, on a Docker host and on a cluster. A batch of the simulator's error simulations, which end FAILED by design, no longer fires it; an outage of the simulator is the production smoke test's to say. oscar_runs_total and the other rules are unchanged.",
    "On a Docker host after the promotion: docker exec oscar-prometheus kill -HUP 1, so that Prometheus reads the rule of the release."
  ]
}
```
