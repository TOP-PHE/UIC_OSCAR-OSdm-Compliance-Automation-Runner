# Changes that wait for a release

A pull request writes here, in one file of its own, what it used to write at
the top of `CHANGELOG.md`, of `compatibility.json` and of the news index
(#1725). Two pull requests then change no line in common, and neither has
these files to resolve when the other is merged first.

## The file of a change

Its name is its issue's number and a few words, in lower case:
`1743-report-files-compressed.md`. It holds up to three things, each written
exactly as it stands in its file today:

~~~markdown
### Changed

- **Title of the change** (#1743; server 1.11.710, listed as 2026.764). What is
  now true, in plain words.
  - A detail.

```json compatibility
{
  "release": "2026.764",
  "date": "2026-12-29",
  "server": "1.11.710",
  "collection": "OTST_V2.0.303",
  "min_collection": "OTST_V2.0.103",
  "max_collection": "OTST_V2.0.x",
  "notes": [
    "Server 1.11.710 (#1743): what is now true."
  ]
}
```

```json news
{
  "id": "2026-12-29-a-few-words",
  "date": "December 29, 2026",
  "tag": "Feature",
  "title": "A title",
  "summary": "One sentence.",
  "content": "The text of the welcome page."
}
```
~~~

- **The change log text** goes under the heading it belongs to (`### Added`,
  `### Changed`, `### Fixed`, `### Security`: one that `## [Unreleased]` has)
  and opens with a list item. A change may write under several headings.
- **A section of its own**, the simulator's `## [simulator-X.Y.Z] — date`, is
  written after the headings' texts: everything from its `## [` line down to a
  block, or to the next `## [` line, is that section.
- **The entry of the compatibility table** is in a block that opens with
  ` ```json compatibility `, and **the news** in a block that opens with
  ` ```json news `. Each is one object, laid out as its file is: two spaces a
  level, its members in the order above. A change that takes no version has no
  entry, and most changes have no news.

## The numbers

A pull request takes the next server version and the next release number, as
before: `Oscar_Server/package.json`, its lockfile, and the file here. Nothing
conflicts any more when two pull requests take the same ones, so a test says
it (`change-fragments.test.js`, in `npm test`): no release number twice, no
server version with the same collection twice, and the newest entry names the
versions the repository is at. The pull request merged second takes the next
numbers, in those three places.

A release number is a year, a dot and the count of that year's releases:
`2027.001`, then `2027.002`. It opens with the year of its entry's `date`,
the first one dated in a new year is `001`, and a number keeps the zeros of
the first of its year (#1815, the maintainer's decision of 1 January 2027;
2026.770, dated that day, is the last of the series of 2026). The same test
refuses, by the file's name, a number of another year than its date, a new
year that starts elsewhere than at `001`, and a number written without its
zeros (`2027.2`).

```bash
node Oscar_Server/scripts/assemble-changes.js --check
```

says what waits and what is wrong with it, and writes nothing.

## At a release

```bash
node Oscar_Server/scripts/assemble-changes.js
```

places every text where a hand used to put it, and removes the files: the
change log text at the top of its heading under `## [Unreleased]`, a section
above the first released one, the entry in `releases[]` above the first release
of a lower number, the news at the top of the index. It places text and
rewrites none. The release's pull request runs it first, then moves
`current_release` and writes its own section and the collection's manifest, as
before.

Between two releases the three files hold released text, and the lines a pull
request wrote there before this folder existed. Two readers need the waiting
texts earlier, and read them here:

- the CI jobs that build the images and ask the server whether its version is
  a tested one (`ci-kubernetes.yml`, the kind and k3s jobs) run the command on
  their checkout before the build;
- the simulator is released at the merge of its own change:
  `OSDM_Simulator/scripts/release-notes.js` reads a section that waits here
  when the change log has none yet.

Nothing else does. A server started from a checkout between two releases reads
the table as it is: its banner and `/health` say *Untested combination*, since
its version's entry waits here. A release's commit holds every entry, and a
released server says *Tested*.
