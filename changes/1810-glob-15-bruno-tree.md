### Security

- **The Bruno CLI's tree takes `rimraf` 6.1.7 and with it `glob` 15.0.20, and `npm audit` of the tree reports nothing** (#1810; server 1.11.715, listed as 2026.769 without moving `current_release`; collection unchanged).
  - **Before:** the tree held `glob` 14.0.6, asked for by `rimraf` 6.1.4 alone, a floor of `Oscar_Server/bruno-cli/package.json` since #1501. `npm audit` of the tree reported two findings of MODERATE severity, on `glob` and on the `rimraf` above it. The required image scan fails on HIGH and CRITICAL: it passed, and nothing was blocked.
  - **Now** the floor of `rimraf` is `^6.1.7`, the first version that asks for a glob with every fix (`glob` `^15.0.19`), and the lockfile holds `rimraf` 6.1.7, `glob` 15.0.20 and `path-scurry` 4.1.8. glob 15 asks for no `minipass` and its `path-scurry` for no `lru-cache`: both leave the tree, which goes from 505 packages to 503. The floor is on the package that asks for glob, as #1501 found.
  - **In the place of Dependabot's #1808.** Its title names glob 15.0.20, but `rimraf` 6.1.4 asks for `glob` `^14.0.3`: its lockfile takes 14.0.9, which leaves the advisories whose fix is in glob 15 alone, and `npm audit` at the same two findings.
  - **`dependency-overrides.test.js`** holds the new floor beside those of `axios`, `js-yaml` and `ws`, and that the tree holds no `glob` below 15.0.14; `Documentation/Developer_Notes/ci-and-dependencies.md` says what the change taught.
  - **Proof, the two trees by file hash:** installed from the lockfile of `main` and from the new one (`npm ci --ignore-scripts`), they differ in `glob`, `rimraf` and `path-scurry` and in the two packages that leave (`minipass`, and the `lru-cache` under `path-scurry`), and nowhere else (25,284 files against 25,185). `bru --version` answers 4.4.0 with either.
  - **Proof, the replay:** no run loads `glob` or `rimraf` (V8 compiled none of their files in the replay of #1806), so the 230 scenarios of OSDM 3.8 were replayed on the simulator with a copy of the new tree from which `glob`, `rimraf` and `path-scurry` are removed. The recording is the same, byte for byte, as the one of the tree of `main` made the same day with the same collection and simulator: 67,027 checks, 74 failed in the 42 scenarios whose answers are wrong on purpose, none that did not run; and V8 compiled the same 1,238 files of the tree, in 181 packages.
  - **Not changed:** the server's own lockfile, where `glob` 14 is a development package under Jest (the `overrides` of #1501). Jest does not ask for glob 15 yet, and that change needs the whole suite as its proof: a change of its own.
  - **What to do:** nothing. An installed server takes the new tree with its release's image.

```json compatibility
{
  "release": "2026.769",
  "date": "2026-12-31",
  "server": "1.11.715",
  "collection": "OTST_V2.0.303",
  "min_collection": "OTST_V2.0.103",
  "max_collection": "OTST_V2.0.x",
  "notes": [
    "Server 1.11.715 (#1810): the Bruno CLI's tree takes rimraf 6.1.7 (floor ^6.1.7) and with it glob 15.0.20 and path-scurry 4.1.8; minipass and the lru-cache under path-scurry leave the tree, and npm audit of the tree reports nothing. No run loads these packages. No server code changes. Collection unchanged."
  ]
}
```
