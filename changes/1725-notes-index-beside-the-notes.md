### Changed

- **The list of the developer notes' entries is a file of its own, `Documentation/Developer_Notes/INDEX.md`, and `CLAUDE.md` names it on a line that starts with `@`** (#1725, second piece; server 1.11.713, listed as 2026.767 without moving `current_release`; collection unchanged).
  - **Before:** the list stood in `CLAUDE.md`, between two marker lines: 683 of its 999 lines. A pull request that added a rule to a note changed `CLAUDE.md` too, and the file was held to 1,000 lines that the list alone came to fill.
  - **Now** `node Oscar_Server/scripts/developer-notes-index.js` writes `Documentation/Developer_Notes/INDEX.md` whole, from the notes: the same list, a part per note. `CLAUDE.md` is 319 lines and names the file on the last line of its section 2, `@Documentation/Developer_Notes/INDEX.md`: a session loads the file such a line names together with `CLAUDE.md`.
  - **`developer-notes.test.js`** reads the new file: the list is what the notes give; `CLAUDE.md` names it once, on a line of its own, outside a block of code, and holds no part of it; no other `@` of `CLAUDE.md` or of the list stands outside a code span, where it would name a file to load. `CLAUDE.md` is held to 400 lines, where it was held to 1,000 with its list.
  - **Not changed:** the notes, how an entry is written, and the command to run after adding one.
  - **What to do:** nothing. A branch that added a rule to a note runs the command again when it takes `main`; a conflict in `INDEX.md` is answered the same way.

```json compatibility
{
  "release": "2026.767",
  "date": "2026-12-29",
  "server": "1.11.713",
  "collection": "OTST_V2.0.303",
  "min_collection": "OTST_V2.0.103",
  "max_collection": "OTST_V2.0.x",
  "notes": [
    "Server 1.11.713 (#1725, second piece): the list of the developer notes' entries is a file of its own, Documentation/Developer_Notes/INDEX.md, written by node Oscar_Server/scripts/developer-notes-index.js; CLAUDE.md names it on a line that starts with @ and no longer holds it. Nothing the server runs changes. Collection unchanged."
  ]
}
```
