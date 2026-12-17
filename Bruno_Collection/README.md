# OSDM conformance test collection (Bruno)

The Bruno requests and the shared validators that OSCAR runs against an OSDM
provider. OSCAR is one way to run them; the other is Bruno on your own PC,
straight from this folder. Every scenario must pass both ways.

| Path | Role |
|---|---|
| `00-Access Token/` | one token request per provider; only the one that matches the environment runs |
| `01-System Infos Requests/` … `04-Exchange/` | the OSDM requests, in the order a scenario calls them |
| `environments/` | one environment per provider (`OTST_<Provider>_Env.yml`) |
| `data_base/` | the data files: the scenarios and their test data ([README](data_base/README.md)) |
| `json_validator/` | the data file schema |
| `library-bruno/` | the validators, run inside Bruno |

## Run standalone

What follows uses the OSDM simulator's `gamma` provider, which needs no
account anywhere. For a real provider, take its environment and data file
instead and enter the credentials it gave you.

### 1. What you need

- Bruno: the desktop app, or the command line, `npm install -g @usebruno/cli`
  at the version OSCAR runs, the one in `Oscar_Server/bruno-cli/package.json`
  (4.2.1 when this was written).
- Python 3 or any other static file server: the collection reads its data file
  and schema over HTTP.
- The simulator, either the one installed for your team
  (`https://<simulator-host>/gamma`) or one on your PC:

  ```bash
  cd OSDM_Simulator
  node scripts/make-clients.js     # writes clients.json, with the client ids and secrets
  node server.js                   # http://127.0.0.1:3002
  ```

  A client of `gamma` is an entry of `gamma` in `clients.json`, for example
  `gamma.tst01`, with its secret.

### 2. Serve the data file

From the root of the repository, the folder that holds `Bruno_Collection/`:

```bash
python3 -m http.server 8080 --bind 127.0.0.1
```

The environment reads
`http://localhost:8080/Bruno_Collection/data_base/simulator_datafile.json`
and the schema next to it. Leave this running.

### 3. The environment

`environments/OTST_Simulator_Env.yml`:

| Variable | Value |
|---|---|
| `api_base` | `http://127.0.0.1:3002/gamma` as committed; `https://<simulator-host>/gamma` for the installed one |
| `client_id`, `client_secret` | a client of `gamma`. Secret variables: they have no value in the file and Bruno keeps what you enter on your PC only. Never commit one. |
| `data_base`, `json_schema` | the data file and the schema, served in step 2 |
| `Ocp-Apim-Subscription-Key` | only for a provider that asks a subscription key on every request (Azure API Management; on the simulator, an account given a `subscription_key` in its clients file). Not in the file: add it in Bruno desktop as a secret variable, or give it like the client (`--env-var "Ocp-Apim-Subscription-Key=$KEY"`). Every request carries it, those a step sends from its own script too (#1624). |

The token request, `00-Access Token/Simulator Access Token`, posts the client
to `{{api_base}}/oauth/token`.

### 4a. Bruno desktop

1. *Open Collection* → this folder. Select the environment
   **OTST_Simulator_Env**, and enter `client_id` and `client_secret` in it.
2. Run **00-Access Token → Simulator Access Token** on its own first. The
   token it stores lasts an hour on `gamma`; send it again after that.
3. Run the collection. Every scenario of the data file's `scenariosToRun`
   runs, one after the other, and each one writes an HTML report to
   `Validation_Reports/` (git-ignored).

For one scenario only, set the environment variable `scenario_override` to its
code and run the collection again; this is what OSCAR does for each run. Empty
it to go back to the list. (`scenarioTarget` is for sending one request at a
time: in a collection run it repeats the same scenario without end.)

### 4b. Command line

From this folder, with the client in two shell variables:

```bash
export SIM_CLIENT_ID=gamma.tst01
export SIM_CLIENT_SECRET=...        # from clients.json

# The whole list (scenariosToRun)
bru run "00-Access Token" "01-System Infos Requests" "02-Common Requests" "03-Refund" "04-Exchange" \
  --sandbox=developer --env OTST_Simulator_Env \
  --env-var "client_id=$SIM_CLIENT_ID" --env-var "client_secret=$SIM_CLIENT_SECRET"

# One scenario: the same command, plus
  --env-var scenario_override=SIM_SALE_SEARCH_2ADT_SAVER_38
```

**A provider that asks a subscription key and no token** (#1624; OSCAR's
*Subscription key only* mode): leave out `00-Access Token`, set no
`client_id` or `client_secret`, and give the key alone. No request carries an
`Authorization` header then (the run says so once, at INFO). On the simulator
this is an account with `"key_only": true` beside its `subscription_key`
(*OSCAR - OSDM Simulator* §5). In Bruno desktop, add the key to the
environment as a secret variable and leave out step 2 of 4a. On the command
line:

```bash
export SUBSCRIPTION_KEY=...         # the key the provider gave you

bru run "01-System Infos Requests" "02-Common Requests" "03-Refund" "04-Exchange" \
  --sandbox=developer --env OTST_Simulator_Env \
  --env-var "Ocp-Apim-Subscription-Key=$SUBSCRIPTION_KEY"
```

Name the folders: `bru run` on the whole collection leaves out
`00-Access Token`, and every request then gets 401. Add
`--env-var api_base=https://<simulator-host>/gamma` for the installed
simulator, and `--reporter-json <file>` for Bruno's own results.

**The provider's time zone** (#1625). A provider counts "today", its sales
horizon and the past, on its own calendar. The date scenarios
(`departureDaysFromToday`) and the default trip date count from today in
the zone named by the environment variable `providerTimeZone`, an IANA name
such as `Europe/Prague` or `America/New_York`; without it, in UTC. Through
OSCAR it is the Test Framework's *Time zone of the provider's days*. On the
command line add `--env-var providerTimeZone=Europe/Prague`; in Bruno
desktop, add the variable to the environment. A name that is not a zone is
said once a run, at WARNING, and UTC is used.

**`bru run` writes the run's variables back into the environment file**
(about 800 lines: the data file, the booking, the passengers; never the
secret variables nor the token). Do not commit that; put the file back with
`git checkout -- environments/OTST_Simulator_Env.yml` after a run.

### 5. What to expect

The scenarios end in the OSDM version of the provider they are for: `_36`
for `alpha`, `_37` for `beta`, `_38` for `gamma` (the file's run list). On
another provider, set `api_base` to it and name its scenario with
`scenario_override`. A scenario run on a provider of another version gets a
warning from the version check.

Every scenario, what it tests, what the simulator answers and what a run must
show (no failed check, and the warnings listed) is in the
[scenario catalogue](../Documentation/Server_Operations/OSCAR%20-%20OSDM%20Simulator%20scenarios.md).

Through OSCAR, the same data file gives the same checks: OSCAR obtains the
token itself, so its run has two checks fewer, those of the token request.
Pointing a company at the simulator: `Documentation/Server_Operations/OSCAR -
OSDM Simulator.md`, section 5.

## One data file for both

`data_base/simulator_datafile.json` is the only copy. It is the data file of
the standalone run above, and the file a Test Manager uploads in OSCAR.
`OSDM_Simulator/tests/datafile.test.js` keeps it valid against the schema and
answerable by every simulated provider.

## Replay: before and after a change

A change to `library-bruno/` must leave every verdict where it was, unless it
is meant to change one. The replay (#611) runs every scenario of the
simulator's data file, standalone, and records for each the ordered list of
its checks (request, name, pass or fail) and its `[WARNING]` lines; a second
recording is compared with the first.

With the simulator listening on `http://127.0.0.1:3002`, the repository root
served on port 8080 (sections 1 and 2 above) and `bru` at the pinned version:

```bash
cd OSDM_Simulator
git switch main                     # or the commit to compare against
node scripts/replay.js record before
git switch my-branch
node scripts/replay.js record after
node scripts/replay.js compare      # no output but "the same": nothing changed
node scripts/replay.js coverage     # which lines of library-bruno/ the recording ran
node scripts/replay.js catalogue    # the scenario catalogue against replay/after.json
```

Each scenario runs on the provider of its version (`_36` alpha, `_37` beta,
`_38` gamma), with the first tester client of that provider in
`OSDM_Simulator/clients.json`. Give scenario codes after `before` / `after`
to record only those. The recordings and the coverage data go to
`OSDM_Simulator/replay/` (not in git). `REPLAY_SIM_BASE` and
`REPLAY_DATA_URL` point elsewhere when needed. The Bruno CLI is run with the
same Node: from `REPLAY_BRU_JS` when set, else from `Oscar_Server/bruno-cli`
(after `npm ci` there, the version OSCAR pins), else from the global install.

`catalogue` checks `data_base/scenario_catalogue.json` against the last
`after` recording: every reference scenario's source ran, failed nothing, and
gave the number of checks the catalogue states. Run it after a full
recording whenever the collection or the simulator changes, and update the
`checks` of an entry only for a change you meant.

What changes on its own between two runs (ids, booking codes, instants,
durations, client ids) is replaced by a placeholder before the comparison,
so two recordings of the same commit are the same. A full recording takes
about a quarter of an hour, most of it in the expiry probes, which wait for
their deadline, and the refund receipt.

The deliberately wrong scenarios (`SIM_WRONG_*`) fail in every recording: a
comparison shows a difference only when their failures change.

