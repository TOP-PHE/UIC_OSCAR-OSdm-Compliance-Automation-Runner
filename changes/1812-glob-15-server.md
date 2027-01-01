### Security

- **The server's own lockfile takes `glob` 15.0.20, and `npm audit` of it reports nothing, development packages included** (#1812; server 1.11.716, listed as 2026.770 without moving `current_release`; collection unchanged).
  - **Before:** `Oscar_Server/package-lock.json` held `glob` 14.0.6, on which GitHub lists four advisories (three MODERATE, one LOW), all fixed by glob 15.0.14. It is a development package there: Jest asks for it, no file of `src/` loads it, and the images are built without development packages (`npm ci --omit=dev`), so no installed server held it. `npm audit` of the lockfile reported 17 findings of MODERATE severity, glob and every package of Jest above it, and none without the development packages.
  - **Now** the override `glob` of `Oscar_Server/package.json` is `^15.0.14`, the first version with every fix, and the lockfile holds `glob` 15.0.20 and `path-scurry` 4.1.8, the tarballs the Bruno CLI's tree took in #1810. glob 15 asks for no `minipass` and its `path-scurry` for no `lru-cache`: both leave the lockfile. Four entries change and no other.
  - **Why an override:** Jest 30.5.2 asks for glob `^13` and test-exclude 7 for `^10`, so no update of theirs brings glob 15, and Dependabot answers that it cannot propose one. The override was `^14` since #1501, for minimatch 11.
  - **Resolved without the versions of the last two days** (`npm install --package-lock-only --before=2026-12-31T00:00:00Z`): a plain resolution took a glob published nine hours earlier.
  - **`dependency-overrides.test.js`** holds the new floor and that the server's lockfile holds no `glob` below 15.0.14; `Documentation/Developer_Notes/ci-and-dependencies.md` says what the change taught.
  - **Proof, the calls Jest makes:** Jest calls glob in three places, each as `glob.sync(pattern, { windowsPathsNoEscape: true })`: a coverage threshold keyed by a pattern, `projects` given as a pattern, and the files named beside a module that is not found. That call, with glob 14.0.6 and with 15.0.20 on fourteen patterns over this repository, gives the same 1,256 paths; glob 15 gives them in another order. A project of three test files that goes through the three places, run by the two Jest installs, gives the same tests found, the same coverage report and the same answer with a threshold met and with one missed. The one difference is the order in which Jest's message for a module that is not found names the files beside it.
  - **Proof, the whole suite with its coverage**, as the CI runs it, with the lockfile of `main` and with the new one on the same commit (a developer's Windows machine): 517 test files and 12,725 tests with either, and a coverage report that names the same 447 files with the same 112,416 lines. The tests that fail on that machine and pass in CI fail with either (13, in four files); four more failed in one of the two whole runs only and pass alone with either. The CI's job *Lint, audit, test* is the run on Linux.
  - **Not changed:** the override `test-exclude` → `minimatch`, and the Bruno CLI's tree. Both overrides go when Jest asks for these versions itself.
  - **What to do:** nothing. No image and no installed server changes; a developer's checkout takes the new packages at its next `npm ci`.

```json compatibility
{
  "release": "2026.770",
  "date": "2027-01-01",
  "server": "1.11.716",
  "collection": "OTST_V2.0.303",
  "min_collection": "OTST_V2.0.103",
  "max_collection": "OTST_V2.0.x",
  "notes": [
    "Server 1.11.716 (#1812): the server's own lockfile takes glob 15.0.20 and path-scurry 4.1.8 (override glob ^15.0.14); minipass and the lru-cache under path-scurry leave it, and npm audit reports nothing with the development packages. glob is a development package there, in no image. No server code changes. Collection unchanged."
  ]
}
```
