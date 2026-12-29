### Changed

- **A pull request writes its change log text, its entry of the compatibility table and its news in one file of its own, in `changes/`** (#1725, first piece; server 1.11.712, listed as 2026.766 without moving `current_release`; collection unchanged). This entry is the first written that way.
  - **Before:** every pull request wrote at the top of `CHANGELOG.md`, of `compatibility.json` and, for some, of `Oscar_Server/public/news/index.json`. Two pull requests open together changed the same lines, and the one merged second had those files to resolve by hand.
  - **Now** a pull request adds one Markdown file to `changes/`, named after its issue: its change log text under the `###` heading it belongs to, its entry of the table in a block that opens with `json compatibility`, its news in a block that opens with `json news`, each written exactly as it stands in its file today. `changes/README.md` shows one.
  - **At a release**, `node Oscar_Server/scripts/assemble-changes.js` places every waiting text where a hand used to put it and removes the files: the change log text at the top of its heading under `## [Unreleased]`, a section of its own (the simulator's) above the first released one, the entry in `releases[]` above the first release of a lower number, the news at the top of the index. It places text and rewrites none. The release's pull request runs it first, then moves `current_release` and writes its section and the collection's manifest, as before.
  - **The numbers are taken as before:** a pull request takes the next server version and the next release number. Since nothing conflicts any more when two take the same ones, `change-fragments.test.js` refuses it, by the names of the two files: no release number twice, no server version with the same collection twice (a change of the collection alone keeps the server's version, under a number of its own), none that the table already holds, and the newest entry names the versions the repository is at. The same test places the waiting changes in a copy at every pull request, so a change that cannot be placed fails its own pull request, not the release.
  - **Two readers need a waiting text before the release, and read it in `changes/`.** The kind and k3s jobs of `ci-kubernetes.yml` run the command on their checkout before they build the images, so that the server they start finds its own version in the table (`ci/smoke.sh` asks for `tested`); a change of the script starts that workflow. `OSDM_Simulator/scripts/release-notes.js`, run at the merge that changes the simulator's version, reads the section of a waiting change when the change log has none yet.
  - **Not changed:** the three files as they are read (their layout, the order of the table, `current_release`), the lines already under `## [Unreleased]`, the tags and the images a merge and a release make, and `build-images.sh`. A pull request that still writes in the three files by hand is placed around: an entry of the table goes by its release number, not above everything.
  - **What to do:** in an open pull request, move what it wrote at the top of the three files to a file of `changes/` when it next takes `main`; `node Oscar_Server/scripts/assemble-changes.js --check` says whether the file can be placed. Between two releases, a server started from a checkout of `main` or of a branch says *Untested combination* in its banner and in `/health`, where it named its entry's release: the entry waits in `changes/`. A released server says *Tested* as before. Its welcome page shows a news once the release is made, where it showed it from the merge.

```json compatibility
{
  "release": "2026.766",
  "date": "2026-12-29",
  "server": "1.11.712",
  "collection": "OTST_V2.0.303",
  "min_collection": "OTST_V2.0.103",
  "max_collection": "OTST_V2.0.x",
  "notes": [
    "Server 1.11.712 (#1725, first piece): a pull request writes its change log text, its entry of this table and its news in one file of changes/, where it used to write at the top of CHANGELOG.md, of this file and of the news index. node Oscar_Server/scripts/assemble-changes.js places every waiting text where a hand used to put it and removes the files; the pull request of a release runs it first. Collection unchanged.",
    "The numbers are taken as before, and a test refuses two waiting changes that take the same release number, or the same server version with the same collection. The kind and k3s CI jobs place the waiting entries before they build the images, and the simulator's release notes are read from a waiting change when the change log has no section yet. The three files are read as before."
  ]
}
```
