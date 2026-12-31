### Security

- **The Bruno CLI's tree takes the fixed versions of `js-yaml` and `ws`, and the image scan passes again** (#1806; server 1.11.714, listed as 2026.768 without moving `current_release`; collection unchanged).
  - **Before:** from 31 December 2026 the required check *Container image scan (Trivy)* failed on every pull request. Advisories of HIGH severity had been published for two packages the three images hold in `/opt/bruno-cli`: `js-yaml` 4.3.2 (CVE-2026-162278) and `ws` 8.23.1 (CVE-2026-162252, CVE-2026-162253). The tree was the one of the day before, when the scan passed: the advisories were new, not the tree.
  - **Now** `Oscar_Server/bruno-cli/package.json` floors `js-yaml` at `^4.3.3` and `ws` at `^8.23.2`, the first versions without them, and the lockfile holds `js-yaml` 4.3.3 and `ws` 8.23.4. `@usebruno/cli` 4.4.0 and `@usebruno/converters` ask for `js-yaml` 4.3.2 and `@usebruno/requests` for `ws` 8.21.3: the floors stand over them, as the other floors of that file do.
  - **`minimatch` 11.0.31**, in the Bruno CLI's tree (with `brace-expansion` 5.1.6 and `@isaacs/nonrecursive-glob-match` 1.1.14) and among the server's development packages: Dependabot's two commits (#1800, #1801), taken unchanged.
  - **`dependency-overrides.test.js`** holds the two new floors beside the one of `axios`; `Documentation/Developer_Notes/ci-and-dependencies.md` says what the day taught.
  - **Proof, the two trees by file hash:** installed from the lockfile of before and from the new one (`npm ci --ignore-scripts`), they differ in five packages and nowhere else: `js-yaml`, `ws`, `minimatch`, `brace-expansion` and `@isaacs/nonrecursive-glob-match` (25,276 files against 25,284).
  - **Proof, the replay:** a run loads `js-yaml` and `ws` (V8 compiled 25 files of the first and 14 of the second, and none of `minimatch`, `brace-expansion`, `glob` or `rimraf`), so the 230 scenarios of OSDM 3.8 were replayed on the simulator with each tree, one after the other. The two recordings are the same, byte for byte: 67,027 checks, 74 failed in the 42 scenarios whose answers are wrong on purpose, none that did not run; and V8 compiled the same 1,238 files of the tree with either.
  - **Not changed:** `glob`. An advisory of MODERATE severity names its versions 9.2.0 to 15.0.13, and both trees hold 14.0.6: under `rimraf` in the Bruno CLI's tree, where no run loads it, and under Jest among the server's development packages. The scan fails on HIGH and CRITICAL; the fix is in glob 15, which `rimraf` 6 and Jest do not ask for yet: a change of its own.
  - **What to do:** nothing. An installed server takes the new tree with its release's image.

```json compatibility
{
  "release": "2026.768",
  "date": "2026-12-31",
  "server": "1.11.714",
  "collection": "OTST_V2.0.303",
  "min_collection": "OTST_V2.0.103",
  "max_collection": "OTST_V2.0.x",
  "notes": [
    "Server 1.11.714 (#1806): the Bruno CLI's tree takes js-yaml 4.3.3 and ws 8.23.4 (floors ^4.3.3 and ^8.23.2), the first versions without the advisories the image scan reported on 31 December 2026, and minimatch 11.0.31; the server's development packages take minimatch 11.0.31. No server code changes. Collection unchanged."
  ]
}
```
