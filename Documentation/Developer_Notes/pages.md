# The pages

`Oscar_Server/public/`: a page's script is a file, every image is served by OSCAR, a failed load is not "nothing there yet", and the action tables of Test Config (`Oscar_Server/public/js/scenarios-events.js`, a part of the page's script, which is `scenarios.js` and the files cut from it).

- **In the browser, only a 404 means "nothing there yet"** (#534, v1.11.201).
  Test Config read the datafile, the Test Framework and the test data with
  `if (res.ok) use it`, and treated every other outcome as "none". A network
  fault, a 429 from the read limiter or a 500 then looked like a new company,
  and the scenario wizard saved a fresh file over the stored one: reproduced
  on a throwaway server, 16 scenarios → 1 after a single injected 429. Rules
  that came out of it:
  - **Load through `loadForEdit(url, what)`** in `scenarios.js`. It returns
    `loaded`, `none` (404), `signedOut` (401) or `failed` with a sentence the
    page can show. Never write `if (res.ok) x = await res.json()` in front of
    code that can save.
  - **Check every load before replacing anything.** `refreshAllSections()`
    throws on a failed load, before it touches `state` or `wizData`; all its
    callers already show `e.message`. Keep that order when adding a read.
  - **Anything that reads-then-writes must stop on `failed`**, as
    `wizGenerateScenario()` now does. Since v1.11.219 the server also refuses
    a save whose `If-Match` is not the current version (#540, the provider
    entry of `providers-and-credentials.md`).
  - **Page functions can be tested without a browser.**
    `tests/unit/scenarios-load-guard.test.js` lifts the real functions out of
    the page's script (`pageScript('scenarios')`: `scenarios.js` and the files
    cut from it, one after another, #1728) and runs them in a `vm` context
    with a fake `fetch` and `document`. It only works for top-level functions laid out with `}` at
    column 0, which is how the file is written.
- **A click in Test Config is looked up in a table** (#1396, 1.11.573; M2,
  third function). `CLICK_ACTIONS` (in `scenarios-events.js` with the two
  other tables and the three delegates since #1728; in `scenarios.js` before)
  replaces the click delegate's switch of 95 actions: an entry is one line that calls
  (`'x': (el) => { … },`) or the name of a top-level `click<Action>(el, e)`
  function, laid out as the others (`}` at column 0), so `loadFunction()` runs
  one action alone. **A new click action is a line in the table**; the four
  handlers tried first (`clickFwList` …) were written when the switch was at
  Sonar's limit of cases and stay as they are. The delegate asks
  `Object.hasOwn(CLICK_ACTIONS, action)`, **never `CLICK_ACTIONS[action]`
  alone**: every object answers to `constructor` and `__proto__`. The change
  (#1403) and input (#1405) delegates followed, next bullets. Tests that
  pinned `case 'x':` of a
  click pin the table's line; `ui-scripts.test.js` runs the real delegate
  (its text inside `with (scope)`, every name it does not declare a
  recorder). `refresh-sections` is in the table and drawn nowhere, as before.
  **How a split of a page function was proved** (scratch files, kept in the
  sessions' shared notes folder, not in the repository):
  - `build-delegate.js` moves each case's code from the syntax tree (a
    `break` that left the switch becomes `return`) and stops on what it
    cannot move safely: a case that falls through, a name shared between two
    cases; `tokens-delegate.js` then compares the tokens from the two files
    alone, without the builder's manifest;
  - `trace-delegate.js` runs the old and the new text of the delegate as
    they are, in a scope where the page's functions and elements are
    recorders and every answer (an element found or not, a confirmation, the
    data) is drawn by a seeded generator: the same action and seed get the
    same answers, so two versions that do the same leave the same lines.
    The inspector's precise coverage says which new lines no click ran: **a
    line reached in 2 cases of 50,000 was not checked**, so the draw was
    tuned until every line ran often;
  - one fault at a time, each in a process of its own (a fault can loop for
    ever), with two unchanged copies as a control.
- **A change in Test Config is looked up in a table too** (#1403, 1.11.574;
  M2, fourth function). `CHANGE_ACTIONS` replaces the change delegate's switch
  of 30 actions, with 15 top-level `change<Action>(el, e)` functions, as the
  click's. **The handlers tried first are a list, `CHANGE_GROUPS`**: 13
  functions `(action, el)` that answer `true` when the action was theirs,
  tried in the list's order by `CHANGE_GROUPS.some((group) => group(action,
  el))`; the first that takes the action ends the change, so **the order is
  behaviour** (a test pins it) and **a handler of the list answers `true` or
  `false`, nothing else**. Left as one line of `||` they alone put the
  delegate over the limit of paths. **A new change action is a line in the
  table; a new group with a handler of its own is a line in the list.** The
  two families share the prefix `change`: a group is `(action, el)` and
  returns a boolean, an action's function is `(el, e)`. The list is read when
  the script loads: a harness that runs the page's text in a scope of
  recorders must answer those 13 names at that moment (the test's recorder
  does; `trace-delegate.js` answers with a function that asks the case's
  world when called). What is drawn for another event than the click is in
  `world-<event>.js` beside `trace-delegate.js` (the value of the element by
  action, the passengers' families, the purchaser, the Test Framework).
  **A `change` event sent by hand shows nothing in the page's HTML when the
  handler only puts a value back in its field**: the browser pass hashes the
  live `value` / `checked` of every field beside the HTML.
- **An input in Test Config is looked up in a table too: no delegate of the
  page is a switch any more** (#1405, 1.11.575; M2, fifth function).
  `INPUT_ACTIONS`, the functions `input<Action>`, and `INPUT_GROUPS`, the
  handlers tried first, two of them the change's own (`changeExchange`,
  `changeNonTrip`). How many there are is read in the tables: a number
  written here is behind at the next action. **Four actions share one function**
  (`inputSetScenarioExpiryMaxWait`, the maximum waits of four expiry tests),
  which reads which action it is run for: **the input delegate calls
  `act(el, e, action)`**, the two others `act(el, e)`. `set-pax-input` is in
  the table and drawn nowhere, as before. The maximum-wait fields are drawn by
  `timerRow()` from an action's name given as a string, not a literal
  `data-action="…"`: a test that asks whether an action is drawn looks for
  the quoted name in the drawing code too. What the builder learnt: cases
  that share their code need a name given to it; a case on several lines
  whose last statement shares its line with `break;` (`doIt(); break;`)
  is moved up to the statement (the first build kept the `break`, which the
  syntax check caught at once). **SonarCloud types `expect(field.value)
  .toBe(6)` as a bug (S5845) when the field was made with a text value**:
  one such assertion failed the gate of #1404; compare as text. **Sonar's
  cognitive complexity (S3776, 15) is not the lint's count of paths**:
  `changeSetPax()` is 14 for the lint and 19 for Sonar, a code smell on
  #1404 (the delegate it came out of was 172).
- **A page carries no script of its own** (#1423, PR 1 = 1.11.582). The
  code of a page is `public/js/<page>.js`, loaded by a `<script src>` where
  its inline block stood (same moment, same globals); the menu is
  `<div … id="oscar-nav" data-page="<page>">`, drawn by the last part of
  `nav.js` (the admin page: `data-page="admin-" data-page-tab="users"`).
  `page-scripts.test.js` refuses an inline script, an inline event handler
  or a `javascript:` address in any page: **a new page script is a file**.
  Tests that lift a page's functions read it through `pageSource()`
  (`tests/helpers/page-source.js`), which puts the page's own file back in
  place; a moved file's header says "moved out of the page unchanged
  (#1423)", which is how the helper knows it. A moved file declares the
  names it takes from `nav.js` / `esc.js` / `run-exit.js` in a
  `/* global */` line. **PR 2 (1.11.583): `script-src 'self'`** (no
  `'unsafe-inline'`), pinned by `server.test.js`; `style-src` keeps it (style
  attributes). **Moving inline code into `.js` files wakes SonarCloud's typed
  and taint rules** (it skipped them inside HTML): 109 findings in #1424, all
  fixed there. A page's `const esc = window.esc` must come before any code
  run at load that uses it (TDZ; only a browser shows it).
- **A page's script may be several files, loaded in the order their code
  needs; the Report Builder's is two, Test Config's is cut along its
  banners** (#1728, 1.11.699 and 1.11.702 to 1.11.706).
  `public/js/report-builder.js` is the report of a run;
  `public/js/report-builder-coverage.js` is the coverage report, which was
  its end and moved as it was. The page loads them in that order, the
  coverage file last: it reads `company`, `userRole`, `isPlatformUser`,
  `isCertifier`, `escHtml` and `loadRuns` as it loads, and the first file
  reads none of its names. **The page's last line stays the last line of its
  last script**: `loadRuns().catch(oscarReportError)` moved with the coverage
  report, so the runs are asked once every card is wired, after the coverage
  report's own requests, as before. A part of a page's script is named
  `<page>-<part>.js`, keeps "moved out of the page" in its header, and names
  what it takes from the first file in a `/* global */` line of its own;
  `pageSource()` puts back `/js/<page>.js` and every `/js/<page>-<part>.js`
  where their tags are, so a test that lifts a function by text reads all of
  them. `report-builder-files.test.js` holds the order of the two files, the
  names of each, and what the page asks and wires as it loads for each kind
  of account. **To compare a page before and after such a cut**, record what
  a real server answers to the page for each kind of account, then give the
  old and the new page the same recorded answers, with no server, and
  compare what each draws, asks and saves at each click; a seed changes the
  recorded answers for the variants. Two things are not the page script's
  and are left out of the order compared: the menu's own two requests
  (`/health`, the list of providers), sent when the document is ready, and
  the page's own text, which names one script more. **Where the page has
  timers of its own** (Test Config hides its message 5 seconds after a
  save), the page is given a clock that moves by the script's steps only:
  Playwright's `page.clock.install()` then `pauseAt()`, since an installed
  clock still follows the machine's time until it is paused; and an answer
  is let in only while that clock stands still. Before a comparison is
  believed, two passes of the same page must give the same record: without
  the pause, 67 of 325 captures of one page differed between two passes
  (#1728, the rules file). Test Config also loads
  `public/js/framework-rules.js`, a file the server requires too: see
  `framework-and-sale-features.md`.
  **Test Config's script is `scenarios.js`, then the files cut from it along
  its own banners, each moved as it was** (1.11.702 to 1.11.706), in the order
  the page loads them: `scenarios-sections.js` (the three sections, the
  upload, the import and the search of the scenario list),
  `scenarios-detail.js` (the list of scenarios and the detail of one),
  `scenarios-state.js` (the changes of the working copy, Save & Apply and the
  downloads), `scenarios-wizard.js` (the creation wizard in its three steps)
  and `scenarios-events.js` (the three delegates with the tables they read and
  the page's first load). `scenarios.js` keeps the page's state, the lists and
  the panels of what a Test Framework declares, and the loads
  (`loadDatafile()`, `loadForEdit()`).
  They are classic scripts of one page and share their top-level names. So
  **a `const` declared in two of them stops the second from loading at all,
  and a name read while a file loads must be in a file loaded before it**; a
  name read inside a function may be in a later file (`fwTimeZoneHtml()` of
  the last file is read so). Each file's head names what it takes from each
  other file, one `/* global */` comment per file: the lint holds that a
  file reads nothing else, and
  `scenarios-files.test.js` that each name is declared where the head says
  and read in the file, that no name is declared twice, the order of the
  page's tags, and what each file wires and asks as it loads: end to end,
  what the one file did, and only the last file asks the server anything.
  **A collection declared empty at the top level is declared in the file
  that fills it.** SonarCloud reads each file by itself: a file that declares
  a set and reads it, while another file fills it, is reported as a new bug
  (S4158, "can only be empty here"), and one new bug fails its gate. So
  `_paxEditOpen`, which the click handlers fill, is declared at the head of
  `scenarios-events.js`: the one declaration that is not under its banner.
  Sonar's rules can be run on the files before a push
  (`eslint-plugin-sonarjs`, each file as a module, as Sonar reads it).
  **A test reads the page's script through `pageScript('scenarios')`**
  (`tests/helpers/page-source.js`): the files one after another in the
  page's order, each as it is, so a function lifted by its text is found
  whichever file holds it. A cut adds its file to the table at the head of
  `scenarios-files.test.js` and changes no other test. **A note written
  before #1728 that says `scenarios.js` means the page's script**: what it
  names is in whichever file holds it now
  (`grep -n "^function name" public/js/scenarios*.js`). In the comparison of
  the page before and after, the page's chance is the pilot's, as its clock
  is: `Math.random` and `crypto.getRandomValues` give the same numbers in
  every pass, or two passes of one page differ where the page draws a seed
  or a name (2 of 369 captures did).
- **A value a page did not write itself is drawn through the page's escaper,
  also when OSCAR made it** (#1722, 1.11.679). A file's name, an id, a
  request's method or status: `esc()` (`escHtml` in the Report Builder) where
  it becomes markup or an attribute, and `encodeURIComponent()` first where
  it becomes a part of an address. `esc()` itself is not changed.
  `page-escaping.test.js` draws the real functions with a small fake page
  (`loadFunction()` lifts a top-level function, `async` ones too) and looks
  at the markup made: add the function there when a list is drawn from what
  the server answers.
- **Every image a page shows is served by OSCAR** (#805, 1.11.319). The
  banner's UIC and OSDM logos were loaded from uic.org and broke on every page
  when uic.org stopped serving them. They are `public/uic-logo.png` and
  `public/osdm-logo.png` (the maintainer's files; the originals are in the
  private repository), the content security policy's `imgSrc` is `'self'` and
  `data:` only, and `page-images.test.js` fails on a page loading an image
  from another site. **Since #807 (1.11.352) the banner is one script and one
  stylesheet**: a page's `<header class="uic-banner">` starts with
  `<script src="/js/banner.js"></script>` (it puts the logos in front of
  itself, element by element; `nav.js` still draws the menu bar after it),
  and `css/oscar-banner.css` is the page's first stylesheet. No page or other
  stylesheet repeats a banner rule or a logo: `shared-banner.test.js`. A new
  page copies that header, not the logos. The pages are measured by Sonar's
  copy-paste detection again.
- **A download the page receives itself says how far it is, gives up when
  nothing arrives, and saves nothing that is not whole** (#221, 1.11.631;
  `public/js/batch-download.js`, for the Dashboard's download of a batch's
  reports). That file comes without a `Content-Length` and can take minutes
  on a slow or mobile link; `fetchArchive(url, { onProgress })` receives it.
  - **A proxy closes a download its client stopped reading, and the browser
    does not always see it** (nginx: `send_timeout`, 60 s by default). A
    page that only awaits the answer then waits without end. `fetchArchive()`
    counts the wait itself and gives up (`AbortController`) when nothing has
    arrived for `STALL_MS`, counted from the request, then from the answer,
    then from each part that is not empty.
  - **`fetch()` gives a file cut short as a file**: a stream that ends is an
    end, whoever ended it. What is saved must end with the ZIP's last
    record, whose directory ends where the record starts (`zipIsWhole()`); a
    file cut anywhere fails it.
  - **What a button says while it works is kept beside the list, not on the
    button** (`batchDownloads`, by batch id, in `dashboard.js`).
    `renderRuns()` writes the list again every 3 seconds while a run is
    active: a label set on the element is lost then, and a second click
    starts a second download. `paintBatchDownloads()` runs after the list
    is written.
  - **`oscarToast(message, kind, { stay: true })` stays until it is closed**
    and answers its element, for what a person waited minutes for and may
    not be looking at. Without it an error goes by itself after 12 seconds.
  - **The label counts the archive's files as they arrive, out of the
    server's `X-Archive-Entries`** (#1596): "120 of 478 files, 12 MB". The
    reports are compressed in the archive, so its size is not known before
    it is made and no size is announced. `entryCounter()` walks the entries'
    headers in the bytes received (30 bytes, the name, the data, whose
    length the header gives) and stops at the directory; an archive it
    cannot walk is not counted, and the label is then the size received
    alone. It is for the label; nothing is decided on it, the answer keeps
    no `Content-Length`, and what is saved is still judged by
    `zipIsWhole()`. `batch-download.test.js` holds the page's header name to
    the server's.
  - **A page module in one wrapper is written as `journey-planner.js` is**,
    `(function (root) { … }(globalThis))`: the lint's 100-line limit does
    not count a function called where it is written, and counts a factory
    handed to one.
  - **To try a link that goes silent or is cut**, put a TCP relay between
    the browser and the proxy that stops forwarding after N bytes and keeps
    the connection open (silent), or closes it (cut). Playwright's
    `download` event gives the saved file to compare with curl's.
