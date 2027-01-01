### Changed

- **A release number opens with the year of its date, and a year's first release is 001: the release after 2026.770 is 2027.001** (#1815; server 1.11.717, listed as 2027.001 without moving `current_release`; collection unchanged).
  - **Before:** every release number was of the series of 2026, and nothing in the repository said what a new year does to it. A pull request that took 2026.771 in 2027 passed every check.
  - **Now** (the maintainer's decision of 1 January 2027) a release number is a year, a dot and the count of that year's releases. `node Oscar_Server/scripts/assemble-changes.js --check`, which `change-fragments.test.js` runs at every pull request, refuses three things of a change that waits in `changes/`, by the file's name: a number of another year than its entry's `date`, a new year whose lowest number is not `001`, and a number written without the zeros of the first of its year (`2027.2`).
  - **Not read again:** the entries the table holds. 2026.770, dated 1 January 2027, is the last of the series of 2026.
  - **Nothing else changes.** The workflows and the deployment's scripts read a release as four digits, a dot and one to six digits. On a copy of `main`, a change that took 2027.001 passed the check and was placed above 2026.770; the rules of the tag, of the promotion, of the cluster's images and of the daily host check took `release-2027.001`; the nine test files that read the table passed.
  - **Tests:** seven in `change-fragments.test.js`. Five faults put in the check, one at a time, each failed at least one of them.
  - **Written down** in `changes/README.md`, `CONTRIBUTING.md` and `Documentation/Developer_Notes/ci-and-dependencies.md`.
  - **What to do:** nothing on an installed server. The next pull request that takes a release number takes 2027.002.

```json compatibility
{
  "release": "2027.001",
  "date": "2027-01-01",
  "server": "1.11.717",
  "collection": "OTST_V2.0.303",
  "min_collection": "OTST_V2.0.103",
  "max_collection": "OTST_V2.0.x",
  "notes": [
    "Server 1.11.717 (#1815): tooling only. A release number opens with the year of its entry's date, and a year's first release is 001: assemble-changes.js --check refuses a waiting change whose number is of another year than its date, that starts a new year elsewhere than at 001, or that is written without its zeros. This entry is the first of 2027. No server code changes. Collection unchanged."
  ]
}
```
