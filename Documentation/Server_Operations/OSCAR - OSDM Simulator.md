# OSCAR — OSDM provider simulator

Issue #575. A stub OSDM provider that issues its own access tokens and answers
a basic sale flow, so that a company in OSCAR can run scenarios without any
operator's system. It exists to test OSCAR itself (a security test, a demo, a
check after a deployment), not to test OSDM: it is not a conformance reference.

The code and its reference are in [`OSDM_Simulator/`](../../OSDM_Simulator/README.md).
This page is about installing it and pointing a company at it.

## 1. What you get

One server that plays seven providers, told apart by the first part of the path:

| Provider | Endpoint to give OSCAR | Currency | OSDM version | Token lifetime |
|---|---|---|---|---|
| `alpha` | `https://<simulator-host>/alpha` | EUR | 3.6.0 | 1 hour |
| `beta` | `https://<simulator-host>/beta` | CHF | 3.7.0 | 2 minutes |
| `gamma` | `https://<simulator-host>/gamma` | CZK | 3.8.0 | 15 minutes |
| `delta` | `https://<simulator-host>/delta` | PLN | 3.9.0 | 30 minutes |
| `epsilon` | `https://<simulator-host>/epsilon` | SEK | 3.10.0 | 10 minutes |
| `eta` | `https://<simulator-host>/eta` | DKK | 3.11.0 | 20 minutes |
| `zeta` | `https://<simulator-host>/zeta` | NOK | 3.12.0 (in development) | 5 minutes |

Each provider answers in the shapes of its own version (#833): `alpha` gives
OSDM 3.6 answers, `beta` 3.7, `gamma` 3.8, `delta` 3.9 (#858; 3.9 changed no answer schema, so `delta` answers as `gamma` does), `epsilon` 3.10 (#920; released on 21/10/2026, it adds optional members only, so `epsilon` answers as `gamma` does, and serves `POST /trips-collections`), `eta` 3.11 (#1556; released on 21/10/2026 with 3.10's answers plus optional members and deprecations, so `eta` answers as `epsilon` does but for a fare fulfilment's `billingReferences`), `zeta` 3.12, the version in development (#925: the OSDM `master` branch at the commit pinned in `osdm-dev.json`, given by `/healthz` under `development`; 3.11 and 3.12 add optional members and deprecations only, so far). `zeta` follows `master`: each OSDM change merged there that touches the simulator comes in a PR of its own; a weekly watch reports them. Below 3.8, for example, a
fulfilment holds its documents instead of naming them, and below 3.7 an
offer has no `inboundTripCoverage`. The simulator's tests check every answer
against the OSDM response schema of the provider's version. Since #824 the providers offer the same functions (exchange,
reservations and place selection, products and reduction cards, trip ids,
documents, idempotency, the checks behind the negative tests…), so every
reference scenario of the catalogue can be copied for and run on any of them.
The one exception is OSDM's own: a return in one offer (`outboundTripIds`)
needs OSDM 3.7, so `alpha` (3.6) does not declare it.

Every identifier a provider returns starts with its name (`ALPHA-BKG-…`,
`BETA-OFR-…`), and its carrier is named after it, so a report shows at a glance
which provider answered. A token issued by one provider is refused by the
others.

## 2. Where to install it

**On a host of its own, not on the OSCAR host.** OSCAR only accepts an OSDM
endpoint that is `https` on a public address, so the simulator needs:

- a public DNS name that resolves to the host;
- ports 80 and 443 open (80 for the certificate, 443 for the traffic);
- Docker with the compose plugin, nginx, certbot.

It holds no data and no secret of OSCAR. Its only secrets are the client
secrets of the simulated providers, which you generate below.

## 3. Install

Before anything is installed, set the host up as
[`OSCAR - Server Hardening.md`](OSCAR%20-%20Server%20Hardening.md) says: SSH by
key only and no root login, a firewall, fail2ban and security updates. Its
section 2 is the checklist to run once the simulator is up.

**Sessions opened over SSH on this host send no e-mail (#1818).** On OSCAR's
host each session is told by e-mail through the server, Prometheus and
Alertmanager (*OSCAR - Server Admin Guide*, 13.25). This host has none of the
three, and no sender of e-mail is installed on it for that: it is left so.
What it has is the settings above and its own journal. Who signed in, and
what fail2ban refused, read by hand:

```bash
sudo journalctl _UID=0 _COMM=sshd _COMM=sshd-session --since '30 days ago' --no-pager -o short-iso | grep ' Accepted '
sudo fail2ban-client status sshd
```

Every address of the first list must be yours or the update's (the deploy
key of section 7, *Automatic update*). The daily check of OSCAR's host and
its card of the Admin Dashboard are about OSCAR's host only.

As root on the simulator host. Do not run `umask 077` first: the container runs
as an unprivileged user and has to read the checkout.

```bash
# Ubuntu 24.04; on another system install Docker with its compose plugin, nginx and certbot your usual way
apt-get update && apt-get install -y docker.io docker-compose-v2 nginx certbot python3-certbot-nginx git
git clone --depth 1 https://github.com/TOP-PHE/UIC_OSCAR-OSdm-Compliance-Automation-Runner.git /opt/osdm-simulator
```

Everything the simulator needs on the host is in its deploy folder,
`/opt/osdm-simulator/OSDM_Simulator/deploy`: the compose file and the clients
file. The commands of this page name files by their full path, so they work
from any folder. Only `docker compose` has to be run from the deploy folder,
and each block that uses it starts with the `cd`. A new session on the host
starts in your home folder, not there.

Generate the clients file, with random secrets. It is written as
`clients.json` in the deploy folder, with access for its owner only, and an
existing file is never replaced.

```bash
docker run --rm -v /opt/osdm-simulator/OSDM_Simulator:/simulator -w /simulator node:24-slim \
  node scripts/make-clients.js deploy
chown 1000:1000 /opt/osdm-simulator/OSDM_Simulator/deploy/clients.json
```

Each provider gets three clients for Test Managers and three for testers, and
the id says which:

| Client id | Meant for |
|---|---|
| `alpha.tstmgr01`, `alpha.tstmgr02`, `alpha.tstmgr03` | Test Managers, on `alpha` |
| `alpha.tst01`, `alpha.tst02`, `alpha.tst03` | testers, on `alpha` |
| `beta.…`, `gamma.…` | the same on `beta` and `gamma` |

The command prints the ids it created (never a secret). For other numbers, add
them after `deploy`: `deploy 2 5` gives two Test Manager clients and five
tester clients per provider. The role is in the name only: the simulator
treats every client of a provider alike. Give each OSCAR account a client of
its own: two accounts that share one see each other's bookings on the
simulator.

The data folder (#930) keeps the accounts from the first start on, imported
from `clients.json`, with the audit of their changes. It belongs to the
container's user, and to it only. Then draw the administration key: OSCAR's
administrators manage the accounts from OSCAR, whose server calls the
simulator with this key. The simulator keeps only its SHA-256, in `.env` next
to the compose file (git ignores it); the key itself goes into OSCAR (*Admin →
OSDM Simulator*, OSCAR 1.11.383 or later) and is then needed nowhere else:

```bash
cd /opt/osdm-simulator/OSDM_Simulator/deploy
install -d -m 700 -o 1000 -g 1000 data
KEY=$(openssl rand -hex 32)
printf 'SIM_ADMIN_KEY_SHA256=%s\n' "$(printf %s "$KEY" | sha256sum | cut -d' ' -f1)" > .env && chmod 600 .env
id simdeploy >/dev/null 2>&1 && chown simdeploy .env   # the automatic update (section 7) reads it
echo "$KEY"      # copy it into OSCAR now; it is kept nowhere on this host
unset KEY
```

Start the simulator and check it from the host:

```bash
cd /opt/osdm-simulator/OSDM_Simulator/deploy
docker compose up -d
docker compose ps                      # STATUS must reach "healthy"
curl -s http://127.0.0.1:3002/healthz  # {"status":"ok"}
```

Put nginx in front and get the certificate (replace the host name twice):

```bash
sed 's/simulator.example.org/<simulator-host>/' /opt/osdm-simulator/OSDM_Simulator/deploy/nginx-osdm-simulator.conf.example > /etc/nginx/sites-available/osdm-simulator
ln -s /etc/nginx/sites-available/osdm-simulator /etc/nginx/sites-enabled/
nginx -t && systemctl reload nginx
certbot --nginx -d <simulator-host>
```

If the certificate is refused because the host name belongs to the hosting
company's shared domain (too many certificates already issued for that domain),
point a name of your own at the host (a `CNAME` or an `A` record) and use that
name instead.

## 4. Check it from outside

The secrets are in the clients file on the simulator host. Read the one you
need there, by its id, without printing the whole file:

```bash
ID=alpha.tstmgr01; python3 -c "import json,sys;print(next(c['client_secret'] for p in json.load(open('/opt/osdm-simulator/OSDM_Simulator/deploy/clients.json')).values() for c in p if c['client_id']==sys.argv[1]))" "$ID"
```

To hand out the clients of one provider, this lists each id with its secret:

```bash
python3 -c "import json;[print(c['client_id'], c['client_secret']) for c in json.load(open('/opt/osdm-simulator/OSDM_Simulator/deploy/clients.json'))['alpha']]"
```

Both work from any folder. An id that is not in the file ends the first one
with `StopIteration`, and a provider that is not in it ends the second with
`KeyError`.

Then, from any other machine, in two steps.

First, on its own, this line. It stops at a prompt and waits: paste the secret
of that client and press Enter. Nothing is shown while you paste.

```bash
H=https://<simulator-host>; ID=alpha.tstmgr01; read -rsp "Secret of $ID: " SECRET; echo
```

Do not paste it together with the lines below: the terminal would then wait
for the secret without saying so, and look frozen.

Then the checks:

```bash
curl -s $H/healthz; echo
# a token for alpha
T=$(curl -s -d grant_type=client_credentials -d "client_id=$ID" --data-urlencode "client_secret=$SECRET" $H/alpha/oauth/token | python3 -c "import json,sys;print(json.load(sys.stdin).get('access_token',''))")
curl -s -o /dev/null -w '%{http_code}\n' -H "Authorization: Bearer $T" $H/alpha/versions   # 200
curl -s -o /dev/null -w '%{http_code}\n' -H "Authorization: Bearer $T" $H/beta/versions    # 401: alpha's token on beta
curl -s -o /dev/null -w '%{http_code}\n' $H/alpha/versions                                 # 401: no token
```

Expected: `{"status":"ok","version":"<version>"}`, then `200`, `401`, `401`. If the first number is
`401`, no token was issued: the secret is not the one of that client.

What needs no secret can be checked at any time: `/healthz` answers
`{"status":"ok","version":"<version>"}` over https with a valid certificate, `/alpha/versions`
without a token answers 401, and an unknown provider answers 404.

## 5. Point a company at it

Every setting of this section and the next, for each provider (API Config,
Test Framework, Test Data, the special stop places and the scenarios that fail
on purpose), is in that provider's pre-filled set-up checklist (#819):
[alpha](Simulator%20checklists/OSCAR_Checklist_Simulator-alpha_V01.07.docx),
[beta](Simulator%20checklists/OSCAR_Checklist_Simulator-beta_V01.07.docx),
[gamma](Simulator%20checklists/OSCAR_Checklist_Simulator-gamma_V01.07.docx),
[delta](Simulator%20checklists/OSCAR_Checklist_Simulator-delta_V01.07.docx),
[epsilon](Simulator%20checklists/OSCAR_Checklist_Simulator-epsilon_V01.07.docx),
[eta](Simulator%20checklists/OSCAR_Checklist_Simulator-eta_V01.07.docx),
[zeta](Simulator%20checklists/OSCAR_Checklist_Simulator-zeta_V01.07.docx).
Each name carries the template version (`V01.06`), so these links change with
it (a test fails on a link to a file that is not there). They are generated with the provider checklists' generator (kept in the
private repository), never edited by hand.

**The reference configurations (#838).** The repository holds, for each
provider, what such a company must hold:
`Bruno_Collection/data_base/reference/simulator-<provider>.json`. Each gives
the Test Framework (the editor's defaults, with every `fw.*` answer of the
provider's checklist), the Test Data (one train per trip leg of the data file,
one journey per trip of several legs) and the provider's run list (the
scenarios of its OSDM version, none that fails on purpose). It names
`simulator_datafile.json` rather than copying the scenarios. They are
generated by `Oscar_Server/scripts/generate-reference-configurations.js` from
the checklists, the simulator's profiles and the data file, never edited by
hand; a test fails until they are regenerated after any of the three changes.

**Following a reference (#838, 1.11.335).** Rather than steps 3 and 4 below, a
Test Manager of a company (or provider) made for the simulator can choose its
reference in Test Config → *Reference configuration* (`simulator-alpha`,
`-beta`, `-gamma`, `-delta`, `-epsilon` or `-zeta`), then click *Update from the reference*. The update
replaces the scenarios (the current data file stays the previous one, see
*Restore previous file*), the Test Framework and the Test Data trains and
journeys with the reference's, and sets the run list to the provider's; the
endpoint and the credentials are not touched. The reference is read from the
collection on the OSCAR server, which is pulled from the repository on every
push to `main`. When either the reference or the data file changes there,
Test Config and the run page say the configuration is not up to date, until a
Test Manager updates it again. Scenarios a tester added to such a company are
replaced too.

Use a company made for this. **Do not do it on a company that tests a real
provider:** step 3 replaces the company's data file. When the company has no
Test Framework or no train yet, OSCAR then offers to create them from the
file; it never replaces existing ones.

1. **Endpoint** (Test Manager, API Config → *OSDM API Endpoint*):
   `https://<simulator-host>/alpha`
2. **Credentials** (each tester, API Config, OAuth2):
   - Auth Profile: *Standard OAuth2 — credentials in Basic auth header*
     (*credentials in body* works as well);
   - Token URL: `https://<simulator-host>/alpha/oauth/token`
   - Client ID and Client Secret: an account of `alpha`, which an OSCAR
     administrator makes in *Admin → OSDM Simulator*. In the `alpha`
     section, on the *New account* line, leave the client id empty (the next
     number is taken), choose *Test Manager (tstmgrNN)* for a Test Manager or
     *tester (tstNN)* for a tester, and press *Add*. The secret is shown
     once, at the top of the page: copy it then, and hand it over with the
     client id by a safe channel. A secret that was lost is never shown
     again: *New secret* gives another one, and the old one stops working at
     once. Scope is left empty.
   - Then press *Test my credentials*: it asks the token and calls
     `GET /versions` with what is saved.
3. **Test data** (Test Manager, Test Config → *Upload datafile*): upload
   [`Bruno_Collection/data_base/simulator_datafile.json`](../../Bruno_Collection/data_base/simulator_datafile.json).
   Its scenarios are shared with the company's testers. Each ends in the
   OSDM version of its provider (`_36` `alpha`, `_37` `beta`, `_38` `gamma`);
   the functions added since are tested by the `_38` scenarios, and run on
   `alpha` and `beta` too through the reference scenarios (Test Config →
   *Copy scenarios* → the catalogue). What each one tests, what the
   simulator answers and what a run must show: the
   [scenario catalogue](OSCAR%20-%20OSDM%20Simulator%20scenarios.md).
   The file's run list is the `gamma` scenarios; for `alpha` or `beta`, tick
   that provider's in Test Config.
4. **Return journeys** (Test Manager, Test Config → Test Framework → *Sales
   Flows* → 🔁 *Return journeys*, since 1.11.236): `alpha` (OSDM 3.6) declares
   *Separate directions* only; `beta` and `gamma` declare both. A framework
   that existed before declares, on first opening, the models its scenarios
   use: both, since the file holds the scenarios of every version. On `alpha`
   the editor then says that *Both directions in one offer* needs OSDM 3.7:
   untick it. A return scenario whose model is not declared still runs, with a
   `[WARNING]` naming the model.
5. **Run** the scenarios of the provider's version. Expected: the version check and the sale steps answer
   200, the optional information requests the simulator does not provide
   answer 501 and are reported as "not implemented by this provider" (on
   `gamma`, `GET /reduction-cards`, `GET /products` and, since simulator
   0.67.0, `GET /zones` answer 200, and since 0.74.0 `GET /product-tags`
   on every provider), and no check fails. The warnings each
   scenario shows are listed in the catalogue.

The same data file runs without OSCAR too, with Bruno on a PC: see
[Run standalone](../../Bruno_Collection/README.md#run-standalone) in the
collection's README.

The data file works unchanged on every provider. A scenario of another
version also runs, with a warning from the version check: the scenario asks for
one version and the provider reports another.

One account can be given to several testers, but they then share their
bookings on the simulator. Give each tester an account of their own if their
runs must not see each other's.

**Nothing else is approved.** Access to a simulated provider is its address
plus an account of the simulator: no access request waits for anyone, in
OSCAR or on the simulator's host. *Your company's link code*, on the Test
Manager's Providers page, has nothing to do with the simulator: it lets a
company that tests your own OSDM system share its runs with you (#1491).

`clients.json` (section 3) holds only the secrets of the accounts made at the
simulator's first start, and only as long as nobody gave them a new secret
from OSCAR. Use it only while OSCAR is not yet connected to the simulator
(section 7, *Accounts while it runs*).

**An account behind a subscription key (#1624, simulator 0.84.0).** Some
providers sit behind Azure API Management, which asks every request for an
`Ocp-Apim-Subscription-Key` header. To test that OSCAR sends it on every
request of a run, an account is given a key.

**From OSCAR** (#1631, simulator 0.86.0), the way for a simulator already
installed: *Admin → OSDM Simulator*, the account's *Subscription key* column.
*Key beside token* gives it a key sent beside its token (the token alone is
refused from then on), *Key alone* a key sent with no token at all (API
Config's *Subscription key only* mode), *Remove key* takes it back. A new key
replaces the earlier one, which stops working at once. Like a secret, the key
is shown once, at the top of the page, and the simulator keeps only its
SHA-256: lost, give the account a new one. The column reads *not known* for a
simulator before 0.86.0, and the version line says it is too old. Give a key
to an account of its own (*Add* first): a tester's account that gets a key
beside its token is refused until the key is in that tester's API Config.

**In the clients file**, before the first start with a data folder only: a
`subscription_key` beside its secret (32 characters or more, like a
secret):

```json
{ "client_id": "gamma.tst02", "client_secret": "…", "subscription_key": "…" }
```

The simulator keeps its SHA-256 only (`subscriptionKeySha256` in
`accounts.json`). That account then sends the key beside its token, as the
tester's subscription key of API Config; a request without it is refused with
401 `SUBSCRIPTION_KEY_MISSING`, one with another key with 401
`SUBSCRIPTION_KEY_INVALID`, in API Management's words. The token endpoint
asks no key, and the other accounts are answered as before. A new secret
keeps the account's key.

**An account that sends its key alone** (#1624 part B, simulator 0.85.0), for
a company on API Config's *Subscription key only* mode: *Key alone* on the
page, or in the clients file `"key_only": true` beside its
`subscription_key`. That account is then answered on its key with
no token at all (`keyOnly` in `accounts.json`); a key sent alone that no such
account has is refused with 401 `SUBSCRIPTION_KEY_INVALID`. In OSCAR, give the
company's tester that key in API Config, in the *Subscription key only* mode.

## 6. Several providers for one distributor (#540)

In OSCAR, one company or provider has one endpoint, and each user has one set
of credentials for it. A second simulated provider is therefore a second
provider of the company, not a second set of credentials on the same one.

A Test Manager sets it up like this:

1. Menu **Providers** → *Add a provider*: a name (for example `Beta`) and the
   endpoint `https://<simulator-host>/beta`. A provider made without its
   endpoint reads *not set* in the list: its *Endpoint* button sets it. Its
   *Testers* button ticks the testers who may use it.
2. **API Config** now has a section for `Beta`, next to the company's and the
   other providers', and its table at the top shows what is still missing.
   Open the `Beta` section, enter the token URL
   `https://<simulator-host>/beta/oauth/token` and an account of `beta`
   (section 5, step 2: the administrator makes it in the `beta` section of
   *Admin → OSDM Simulator*), and press *Save configuration for Beta*, then
   *Test my credentials*. Each section is saved on its own, and each user
   enters their own account.
3. In the menu bar, set **Working on** to `Beta`. Test Config, New Run, the
   Dashboard and the reports of that browser tab now work on `Beta`.
4. **Test Config** → *Reference configuration* → `simulator-beta`, then
   *Update from the reference* (section 5): a provider has its own data file
   and Test Framework. Or *Upload datafile*, the same file as in section 5,
   and declare its return models as in section 5, step 4.
5. Run a scenario. Set **Working on** back to the company, or to another
   provider, to run there.

Do the same for `gamma`. Before v1.11.220, API Config showed one section only,
the one chosen in **Working on**: on such a version, do step 3 before step 2.

What this arrangement shows: a user who enters
`alpha`'s client on the `Beta` provider gets no token, and a token of `alpha`
sent to `beta` is refused with 401. A mix-up between providers is a failed run,
not a passing one, and every identifier in a report starts with the name of the
provider that answered.

## 6b. Faults on demand (#833)

The simulator can answer with chosen errors, to check that OSCAR's checks catch
them and that the AI analysis explains them. Each fault changes one kind of
answer; the bookings and offers stored are not changed.

Two ways to ask for them:

- **For one scenario:** the request header `X-Simulator-Faults: code, code`.
  The scenario field `simulatorFaults` makes the collection send it (#833 PR C).
- **For a whole provider:** a token asked with the scope
  `sim-faults:code,code` (the scope field of the tester's API Config), so every
  request made with that token is faulty. A second provider in OSCAR, for
  example "Gamma (faults)", pointing at the same simulator endpoint with such a
  scope, keeps the normal provider clean.

An unknown code is refused (HTTP 400 `UNKNOWN_FAULT`, or `invalid_scope` at the
token endpoint), so a typing mistake never looks like "OSCAR detected nothing".

| Code | What the simulator does | What OSCAR must report |
|---|---|---|
| `offer.price-below-parts` | an offer's minimalPrice is one unit below the sum of its admissions | 01: "Offer minimalPrice >= sum of admission parts price" fails |
| `offer.trip-unknown` | an offer covers a trip id the answer does not have | 01: "… is part of Trip ids" fails |
| `booking.currency-changed` | a new booking is priced in another currency | 02: "booking.provisionalPrice.currency matches offer currency" fails |
| `booking.passenger-dropped` | a new booking loses its last passenger | 02: "Booking contains exactly the expected number of passengers" fails |
| `booking.not-prebooked` | a new booking's admissions say CONFIRMED | 02: "Status is PREBOOKED for admission" fails |
| `passenger.name-altered` | a passenger update answers another last name | 03: "Last name is correct" fails |
| `fulfillment.wrong-status` | a confirmation gives fulfilments that say REFUNDED | 06: the fulfilment status comparison fails |
| `refund.amount-above-paid` | a refund offer gives back ten times its amount | 10: "Refund response bounds" fails |
| `refund.not-refunded` | a booking read after a refund shows its tickets FULFILLED | 14: the REFUNDED status check fails |
| `answer.html` | a booking read is answered with an HTML "Request Rejected" page | 05: "Content-Type is JSON" and "The answer is a JSON object" fail; the scenario stops |
| `error.problem-without-code` | every refusal (4xx) leaves out its problem code | the negative tests: a WARNING, "the refusal names no OSDM problem code" |
| `error.server-error-for-refusal` | every refusal (4xx) comes as HTTP 500 | the negative tests: "provider rejects with a client error (4xx)" fails |

The catalogue is `OSDM_Simulator/src/osdm/faults.js`; each entry says what
OSCAR must report (`expect`), which the detection report (#833 PR D) compares
with a run. The simulator's data file has one scenario per fault,
`SIM_FAULT_<CODE>_38` on gamma (listed in "OSCAR - OSDM Simulator scenarios"),
out of the run list because they fail on purpose: tick them, or copy the
field `simulatorFaults` into a scenario of your own (Test Config, "Simulator
faults", codes separated by commas). A real provider never sees the header:
the collection sends it only when the field is set.

**Reading the result (#833 PR D).** On the AI analysis page, choose the batch
and press **Faults detected in this batch**: for each fault a run asked for,
OSCAR says whether it was detected (every expected check seen, some, or
none) and which checks it saw. Nothing is sent to an AI service for that.
After an AI analysis of the same batch, **Score against the simulator's
faults** under its result also says, for each fault OSCAR failed, whether
the analysis explained it: a group with the provider as owner naming its
step (and its scenario, or none), another owner, or no group at all. The
score is the share explained; analysing the same batch with two models
gives two scores to compare. A fault seen only as a WARNING is not scored:
the analysis is sent failed checks only. The wording of the cause is not
judged, only owner, step and scenario.

## 7. Day to day

The `docker compose` commands are run from the deploy folder. In a new session
on the host, go there first:

```bash
cd /opt/osdm-simulator/OSDM_Simulator/deploy
```

| To do | How |
|---|---|
| See what is being called | `docker compose logs -f` (one line per request: time, method, path, status, provider, client; no header, no body) |
| Update the simulator | automatic on a new version, once set up (see below); by hand: `git -C /opt/osdm-simulator pull && docker compose restart` |
| See which version runs | `curl -s https://<simulator-host>/healthz` (`"version"`), or the first line of `docker compose logs` (`OSDM simulator <version> listening on …`) |
| Replace all clients and secrets | see below |
| Add, delete a client, give it a new secret | from OSCAR (*Admin → OSDM Simulator*), while it runs (below); `clients.json` is read on the first start only |
| Change the administration key | draw a new one as in section 3 (it replaces `.env`), `docker compose up -d`, and enter it in OSCAR |
| Clear every booking and end every token | `docker compose restart` |
| Stop it when the campaign is over | `docker compose down`, and remove the nginx site |

A restart clears the bookings and the tokens: they are kept in memory only, and the key that signs the tokens is drawn at
start-up. The accounts stay: they are in the data folder.

**Accounts while it runs** (#930). OSCAR's administrators add, delete or
reset them from OSCAR, in *Admin → OSDM Simulator*. The first time, enter the
simulator's address (`https://<simulator-host>`) and the key drawn in section
3, and press *Try and save*: OSCAR asks the simulator for its accounts with
that key, and saves address and key only if it answers. A new secret is shown once: hand it over then. A
deleted account, and the old secret of a reset one, are refused at once,
tokens included; the other accounts and their bookings are not touched. Each
change is a line of `deploy/data/audit.log`, with the OSCAR administrator who
asked; since 0.90.0 the simulator checks that this journal holds and that the
accounts are as it says (*The journal and the accounts are checked*, below).
The API is called by the OSCAR server only: to keep it to that server,
fill in the `allow` / `deny` lines of the `/admin/` location in the nginx site
with the OSCAR server's address (a site set up before 0.51.0 has no such
location; add the block of `nginx-osdm-simulator.conf.example`). They go
*inside* `location /admin/ { … }`: above it, as the example showed them until
#1187, they close the whole site to every other address. Another OSCAR server
later: section 7, *Another OSCAR server*. By hand, from
the host, with the key in `KEY`:

```bash
curl -s -H "Authorization: Bearer $KEY" -H 'X-Admin-Actor: <your-name>' http://127.0.0.1:3002/admin/api/accounts
```

An account's subscription key (0.86.0): `POST
/admin/api/accounts/<provider>/<client id>/subscription-key` with
`{ "alone": false }` (beside the token) or `{ "alone": true }` answers
`{ provider, clientId, subscriptionKey, alone }`, the key this once;
`DELETE` on the same path removes it. The accounts list names each account's
`subscriptionKey`: `none`, `withToken` or `alone`. Both changes are lines
of the audit (`subscription_key_set`, with `alone`; `subscription_key_removed`),
never with the key.

**Statistics** (0.52.0). The simulator counts, per day, provider and account,
the tokens, requests, offers, bookings, confirmations, refunds, exchanges and
answers in error; OSCAR shows them under Admin → OSDM Simulator → Statistics.
They are in `deploy/data/stats.json` (counts only), kept 400 days unless
`SIM_STATS_RETENTION_DAYS` says otherwise. A simulator without a data folder
counts nothing.
Above them, the same tab shows the test sets run from OSCAR on the
simulator (#930 PR 4), per provider and user: sets, scenarios, scenarios with
a failed check and failed checks. They come from OSCAR's own results: a run
counts when its company's endpoint is under the simulator address saved on
that page, so give companies that address exactly (same scheme and host).

**Moving an installed simulator to a data folder** (installed before 0.51.0).
The automatic update only restarts the container, which keeps the compose
settings it was made with: until `up -d`, the simulator reads `clients.json`
as before and the administration API answers `404`. Make the data folder and
the key as in section 3, then:

```bash
cd /opt/osdm-simulator/OSDM_Simulator/deploy
docker compose up -d          # re-creates the container: bookings and tokens are lost
docker compose logs | grep Imported   # "Imported N accounts from /run/osdm-simulator/clients.json"
```

The ids and secrets in use stay the same. Create the folder before any `docker
compose up -d`, the load test's included: without it Docker makes one that
user 1000 cannot write, and the simulator stops at start.

**Automatic update** (#617). Each simulator version is tagged
`simulator-<version>`, with a GitHub release whose notes come from the
CHANGELOG. When a merge to `main` changes the version, the workflow
*Simulator · update the installed simulator* connects to this host, runs the
update and checks that `/healthz` reports the new version. It runs only on a
version change, or when started by hand (Actions → the workflow → *Run
workflow*): a restart clears every booking and token, so an edit to the
documentation does not interrupt a campaign. Until the set-up below is done,
the workflow says that the secrets are missing and stops, green.

Set-up, once, as root on this host:

```bash
# 1. The update command, copied OUTSIDE the checkout: a merge cannot change
#    what the key may run. Read it before copying it again after an update.
install -m 0755 /opt/osdm-simulator/OSDM_Simulator/deploy/update.sh /usr/local/sbin/osdm-simulator-update
# 2. A user that may run it and nothing else (docker group for the restart).
useradd --create-home --shell /bin/sh simdeploy && usermod -aG docker simdeploy
chown -R simdeploy /opt/osdm-simulator
chown 1000:1000 /opt/osdm-simulator/OSDM_Simulator/deploy/clients.json   # the container's user reads it
chown -R 1000:1000 /opt/osdm-simulator/OSDM_Simulator/deploy/data          # and writes its data folder (#930)
# 3. A key pair; the private half goes to GitHub, the public half here,
#    restricted to the one command.
ssh-keygen -t ed25519 -N '' -C simulator-deploy -f /root/simulator-deploy
install -d -m 700 -o simdeploy /home/simdeploy/.ssh
echo "command=\"/usr/local/sbin/osdm-simulator-update\",no-port-forwarding,no-agent-forwarding,no-X11-forwarding,no-pty $(cat /root/simulator-deploy.pub)" > /home/simdeploy/.ssh/authorized_keys
chown simdeploy /home/simdeploy/.ssh/authorized_keys && chmod 600 /home/simdeploy/.ssh/authorized_keys
ssh-keyscan -t ed25519 <simulator-host>     # the known_hosts line
```

Then in the repository, Settings → Secrets and variables → Actions:
`SIMULATOR_SSH_KEY` (the content of `/root/simulator-deploy`, then delete that
file), `SIMULATOR_KNOWN_HOSTS` (the `ssh-keyscan` line),
`SIMULATOR_SSH_TARGET` (`simdeploy@<simulator-host>`), `SIMULATOR_URL`
(`https://<simulator-host>`). Start the workflow by hand once and watch it: it
must end with "The simulator reports <version>". The checkout must belong to
`simdeploy` (step 2), or `git pull` fails; `clients.json` and `data/` stay
with user 1000, or the container cannot read or write them.

**Replacing all clients and secrets**, for instance to move a simulator
installed before the `provider.role` ids to them. The script never replaces a
clients file, so the old one is put aside first:

```bash
cd /opt/osdm-simulator/OSDM_Simulator/deploy
git -C /opt/osdm-simulator pull
mv clients.json clients.json.old
docker run --rm -v /opt/osdm-simulator/OSDM_Simulator:/simulator -w /simulator node:24-slim \
  node scripts/make-clients.js deploy
chown 1000:1000 clients.json
docker compose restart
```

From the restart on, the old ids and secrets no longer work: every OSCAR
account that used one needs its new Client ID and Client Secret entered in API
Config. Until then its runs fail at the token step, and the simulator's log
shows `POST /<provider>/oauth/token 401`.

The check of section 4, done with a new id and its secret, shows that the new
file is the one in use: its first number is `200`. Once the new clients are in
place, delete the old file:

```bash
rm /opt/osdm-simulator/OSDM_Simulator/deploy/clients.json.old
```

**Load test of OSCAR** (#676, #1004). Every run of OSCAR reaches the
simulator from one address, the OSCAR server's, and makes about 25 requests in
a few seconds: some 4 requests a second per run. Two limits apply per address:
50 a second in nginx (burst 100) and 3,000 a minute in the simulator
(`SIM_REQUESTS_PER_MINUTE`). Beyond about 10 runs in parallel, an address that
is not trusted gets 429, and the runs report failures that are the limit's, not
OSCAR's.

OSCAR has its own ceilings, and they come first:

| Where | Setting | Default | Allowed |
|---|---|---|---|
| Test Config → Test Framework → *Concurrent Session Limit* (each company or provider) | runs of one company at the same time | 1 | 1 to 10 |
| Admin → *Server Config* → *Max Concurrent Runs* (`MAX_CONCURRENT_RUNS`; takes effect at once) | runs of the whole server at the same time | the server's `.env` | 1 to 50 |

So 50 runs at once at most, and 10 per company: for 50, use five companies or
providers pointing at the simulator. Each run is a Bruno process on the OSCAR
server; watch its memory (`docker stats`) as the number goes up.

**Trusting the OSCAR server's address, once** (#1004). The OSCAR server gets
limits of its own; every other address keeps 50 a second and 3,000 a minute.
As root on this host:

```bash
OSCAR_IP=203.0.113.10       # <- the OSCAR server's public address
cd /opt/osdm-simulator/OSDM_Simulator/deploy
# 1. The simulator: 30,000 a minute for that address (500 a second).
echo "SIM_TRUSTED_ADDRESSES=$OSCAR_IP" >> .env
docker compose up -d        # re-creates the container; "restart" would keep the old setting
docker compose exec osdm-simulator printenv SIM_TRUSTED_ADDRESSES   # the address
# 2. nginx: that address in the "geo" block of the site, in place of the
#    example line, gets the trusted zone (300 a second, burst 300).
sed -i "s|^    # 203.0.113.10 1;.*|    $OSCAR_IP 1;|" /etc/nginx/sites-available/osdm-simulator
grep -n -A3 'geo \$osdm_trusted' /etc/nginx/sites-available/osdm-simulator
nginx -t && systemctl reload nginx
```

A site set up before #1004 has no `geo` block: copy the lines from `geo` to
the second `limit_req_zone` of `deploy/nginx-osdm-simulator.conf.example` over
its one `limit_req_zone osdm_simulator` line, and add the line
`limit_req zone=osdm_simulator_trusted burst=300 nodelay;` under the first
`limit_req` of `location /`. `nginx -t` says whether it reads.

`docker compose up -d` re-creates the container: bookings and tokens are lost,
as with a restart. Several OSCAR servers: list their addresses separated by
commas in `SIM_TRUSTED_ADDRESSES`, and one line each in the `geo` block. The
simulator's own limit for them is `SIM_TRUSTED_REQUESTS_PER_MINUTE` (default
30000). Only IP addresses are accepted: the simulator does not start with a
host name in the list.

**Another OSCAR server** (#1187): a test machine, a recovery drill, or the
machine OSCAR moves to, while the first one keeps its place. The simulator
knows the first server's address in three places, and the new one needs all
three: the `allow` lines of `/admin/` (where the site has them: without it,
OSCAR's log says *The simulator answered 403* every 30 s and Admin → OSDM
Simulator is refused; the runs are not concerned), the `geo` block and
`SIM_TRUSTED_ADDRESSES` (without them, from about a dozen runs at once, 429s).
Each line goes next to the first address, never in its place: a second
`SIM_TRUSTED_ADDRESSES` line would replace the first. The lines can be run
again, and change nothing the second time. As root on this host, with no run
going (`docker compose up -d` restarts the simulator):

```bash
OSCAR_IP=203.0.113.20       # ← yours: the other OSCAR server's public address
F=/etc/nginx/sites-available/osdm-simulator
cd /opt/osdm-simulator/OSDM_Simulator/deploy
# 1. nginx: next to the first address, in the administration's allow lines
#    (where the site has them) and in the trusted zone.
grep -q "^ *allow $OSCAR_IP;" $F || sed -i "0,/^\( *\)allow .*;/s//&\n\1allow $OSCAR_IP;/" $F
grep -q "^ *$OSCAR_IP 1;" $F || sed -i "/^geo \$osdm_trusted {/a\    $OSCAR_IP 1;" $F
grep -n "location \|allow \|deny \| 1;" $F
nginx -t && systemctl reload nginx
# 2. The simulator: the address added to its list, never a second line.
grep -q "^SIM_TRUSTED_ADDRESSES=" .env || echo "SIM_TRUSTED_ADDRESSES=$OSCAR_IP" >> .env
grep -q "^SIM_TRUSTED_ADDRESSES=.*\b$OSCAR_IP\b" .env || sed -i "s/^SIM_TRUSTED_ADDRESSES=.*/&,$OSCAR_IP/" .env
docker compose up -d
docker compose exec osdm-simulator printenv SIM_TRUSTED_ADDRESSES
```

- The `grep -n` shows both addresses in the `geo` block and, where the site
  has them, on two `allow` lines **after** `location /admin/ {`. `allow` lines
  before it close the whole site to every other address: move them inside
  that location, then `nginx -t && systemctl reload nginx`.
- `printenv` shows both addresses, separated by a comma.
- On the new OSCAR server, its log stops saying *The simulator answered 403*
  within a minute, and Admin → OSDM Simulator lists the accounts.

When that server is gone, the same place, with its address:

```bash
OSCAR_IP=203.0.113.20       # ← yours: the address to remove
F=/etc/nginx/sites-available/osdm-simulator
cd /opt/osdm-simulator/OSDM_Simulator/deploy
sed -i "/^ *allow $OSCAR_IP;/d; /^ *$OSCAR_IP 1;/d" $F
grep -n "location \|allow \|deny \| 1;" $F
nginx -t && systemctl reload nginx
sed -i "/^SIM_TRUSTED_ADDRESSES=/{s/,$OSCAR_IP\(,\|$\)/\1/; s/=$OSCAR_IP,/=/}" .env
docker compose up -d
docker compose exec osdm-simulator printenv SIM_TRUSTED_ADDRESSES
```

After a test, `docker compose logs --since 1h | grep -c ' 429 '` counts the
simulator's refusals; nginx's are in `/var/log/nginx/error.log` ("limiting
requests").

### Monitoring

Since #1005 (simulator 0.57.0) OSCAR's Grafana has a dashboard *OSDM
Simulator · Overview*: whether the simulator answers OSCAR, its answer time,
its requests by status and provider, its rate-limit refusals, and its host's
memory, swap, CPU, load and disk. Use it during a load test: the simulator's
host may give way before OSCAR does. The alerts (unreachable, swap in use,
memory over 90 %, slow answers, 429s to OSCAR, disk nearly full, event loop
delayed) go to OSCAR's administrators by e-mail like OSCAR's own. Three more
are about the journal and the accounts (0.90.0): *The journal and the
accounts are checked*, below.

Nothing is installed on this host for it. OSCAR reads `GET
/admin/api/metrics` with the administration key it already holds (Admin →
OSDM Simulator), and relays the figures to its Prometheus. So it works once
the administration API is set up (section 7, *Accounts while it runs*)
and the simulator is at 0.57.0 or later. Memory, swap, load, CPU time and
the number of CPUs come from the host's `/proc/meminfo`, `/proc/loadavg` and
`/proc/stat`. The compose file mounts these three files read-only in the
container, at `/run/osdm-simulator/host` (`SIM_HOST_PROC`). The disk is that
of the data folder.

**Why the files are mounted** (#1283, simulator 0.69.0). Before, the
simulator read the container's own `/proc`. On a VPS that is an LXC container
(`systemd-detect-virt` answers `lxc`), that shows the provider's whole
machine, not the VPS. The simulator's VPS of 8 GiB, which used no swap,
reported 189 GiB of memory and 43 GiB of swap in use. `SimulatorSwapInUse`
then fired whenever other customers of the provider swapped.

An installed simulator gets the mounts at its next `docker compose up -d`; the
automatic update only restarts the container. Then check, as root on this
host:

```bash
cd /opt/osdm-simulator/OSDM_Simulator/deploy
head -n 1 /proc/meminfo
docker compose exec osdm-simulator head -n 1 /run/osdm-simulator/host/meminfo
```

The second `MemTotal` is the VPS's (the first line) or, on an LXC VPS, the
container's own limit of 256 MiB (262144 kB). A figure far above the VPS's
memory means the container still reads another machine.

To see the figures by hand, from the OSCAR server (the key never goes
anywhere else):

```bash
docker exec oscar node -e "fetch('http://localhost:3001/metrics?source=simulator').then(r=>r.text()).then(console.log)"
```

`oscar_simulator_up 0` with `oscar_simulator_configured 1`: OSCAR could not
read the simulator. Admin → OSDM Simulator says whether the key is refused.

**Limits per caller, and what is kept** (#1464, simulator 0.78.0). The
simulator is one process that every company's runs share, so what one caller
may take of it is bounded:

| What | Limit | Setting |
|---|---|---|
| An offer request | 240 passenger legs: passengers × legs of the trips asked, both directions of a return. More: `400`, the answer says so | none |
| Working time of a caller that is not an OSCAR server | 20 s in a minute, by address and by account; then `429` with `Retry-After` | `SIM_WORK_MS_PER_MINUTE` |
| What one account keeps (offers, trips, bookings, answers kept for an `Idempotency-Key`) | 8 MB of JSON text; the account's oldest entries go first | `SIM_MAX_STORE_MB_PER_CLIENT` |
| What all accounts keep | 32 MB; the account that keeps the most gives up its oldest | `SIM_MAX_STORE_MB` |
| Refund offers and exchange offers of one booking | 100 and 64; the oldest that are only proposed go | none |
| The container's log | five files of 10 MB | the compose file |

The addresses in `SIM_TRUSTED_ADDRESSES` (the OSCAR servers) have no limit of
working time: all of a server's runs come from its one address. **An OSCAR
server that runs campaigns on the simulator must be listed there**, as for the
request limit ("Load test of OSCAR" above).

The administration API can be kept to the OSCAR servers in the simulator
itself, next to the `allow` lines of nginx: any other address then gets `404`,
whatever key it sends. As root on this host (your OSCAR server's address
first):

```bash
OSCAR_IP=203.0.113.10        # ← yours; several: separate them with commas
cd /opt/osdm-simulator/OSDM_Simulator/deploy
grep -q "^SIM_ADMIN_ADDRESSES=" .env && sed -i "s/^SIM_ADMIN_ADDRESSES=.*/SIM_ADMIN_ADDRESSES=$OSCAR_IP/" .env || echo "SIM_ADMIN_ADDRESSES=$OSCAR_IP" >> .env
docker compose up -d        # re-creates the container: bookings and tokens are lost
docker compose exec osdm-simulator printenv SIM_ADMIN_ADDRESSES
```

Then open *Admin → OSDM Simulator* in OSCAR: the accounts list must still
show. If it answers `404`, the address is not the one the simulator sees:
`docker compose logs --tail 20 osdm-simulator` shows nothing of it (the log
has no address); read it in nginx's access log instead.

An installed simulator takes the log rotation, and the setting above, at its
next `docker compose up -d`; the automatic update only restarts the
container. The other limits come with the code.

### The journal and the accounts are checked (#1683)

Since simulator 0.90.0 the simulator can tell when its administration journal
(`deploy/data/audit.log`) or its accounts (`deploy/data/accounts.json`) were
changed outside it, that is by someone writing in the data folder instead of
going through OSCAR.

**How.**

- **Each line of the journal is tied to the line before it.** A line carries
  its place (`seq`) and a `tie`: the SHA-256 of the tie before it and of what
  the line says. A line removed, changed or moved then shows, since the ties
  after it no longer hold.
- **The journal's end is known in three places**: in the simulator while it
  runs, in `deploy/data/audit.head` for its next start, and in the container's
  log, which prints one line per journal line (`journal seq=12
  action=secret_reset tie=…`). So lines removed at the end show too, and a
  journal whose `audit.head` was removed, or no longer reads, is said at the
  next start. A journal that goes one line further than the end written down
  is taken as it is: the simulator stopped between writing the line and
  writing its end. One that goes further than that had lines added, and the
  next start says so (0.92.0).
- **The journal is read a piece at a time** (0.92.0), at a start and at a
  check, so its size is no limit: a journal of 110 MB is checked in about a
  second. Before 0.92.0 a journal over 32 MB was reported as one that could
  not be read.
- **A refused administration key is not an action of an administrator**
  (0.92.0). The journal keeps one line for them in each 15 minutes, the
  first, with the caller's address and the time until which no other is
  written (`until`). Each refused key is a line of the container's log
  (`admin key refused address=203.0.113.7 count=3`: the count is that
  address's in the 15 minutes) and is counted in the simulator's metrics
  (`adminKeys`: `refused`, and `blocked` for a caller past the 10 of its
  address).
- **Each line about an account says the account's state after the change**
  (`state`): a digest of what the accounts file holds of it (the SHA-256 of
  its secret and of its subscription key, how the key is sent, when the
  account was made). It tells two states apart and gives neither the secret
  nor the key.

**What is checked**, at each start, once a day, and each time an OSCAR
administrator opens *Admin → OSDM Simulator*, tab *Audit*:

1. the journal holds: every tied line is at its place and as it was written,
   none is missing, none was added, and its end is the one last written;
2. the accounts file is as the journal says: every account of the file has a
   line, each is in the state its last line left it, and every account the
   journal leaves is in the file.

**Where it shows.**

- *Admin → OSDM Simulator*, tab *Audit*, above the journal: one line for the
  journal (it holds, or its first break and what it is), one for the accounts,
  then one line per account that is not as the journal says.
- Grafana, dashboard *OSDM Simulator · Overview*: four figures (journal holds,
  places where it does not, accounts not as the journal says, hours since the
  last check).
- Three alerts, sent like the others:

| Alert | Fires when | Severity |
|---|---|---|
| `SimulatorJournalBroken` | the last check found a place where the journal does not hold, or could not read it, for 5 minutes | critical |
| `SimulatorAccountsNotAsJournal` | an account is not as the journal says, or the accounts file does not read, for 5 minutes | warning |
| `SimulatorJournalNotChecked` | no check ended in the last two days | warning |

A change made by hand is seen at the next check: within a day, or at once
when the tab *Audit* is opened.

**What the check does not cover.**

- The lines written before 0.90.0 carry no tie. They are counted ("written
  before the check existed"), not checked.
- **The first start of 0.90.0 writes the accounts down as it finds them**: one
  line `accounts_recorded`, by `system`, with the number of accounts. From
  that line on a change outside the simulator shows. An account changed by
  hand before it is taken as it was found.
- The tie holds no secret: whoever can write the data folder and takes the
  time can write a journal that holds. That is what the third copy of the end,
  in the container's log, is for: compare it when in doubt (below).
- The simulator reads its accounts file at its start only. An account added
  by hand in the file works from the next restart; the check reads the file
  itself, and so says it before.

**When `SimulatorAccountsNotAsJournal` fires.** The page names each account
and what differs:

| The page says | What it means | If it was you |
|---|---|---|
| no line of the journal says where it comes from | the account is in the file, and no line added it | give it a new secret from the page (the line then says its state), or delete it from the page |
| not as its last line of the journal left it | its secret, its subscription key, how the key is sent or its date was changed in the file | give it a new secret from the page |
| in the journal, but not in the accounts file | it was taken out of the file | add it again from the page under the same client id; delete it from the page afterwards if it is not wanted |

If it was not you, nor another administrator: someone wrote in the data
folder. Treat the simulator's host as you would OSCAR's (who connected, with
which key, what `sudo` ran), and give every account of that provider a new
secret.

**When `SimulatorJournalBroken` fires.** The page names the first place and
what it is (a line changed, lines missing, a line not at its place, a line
added outside the simulator, lines removed or added at the end, the end
written down missing). A break does
not mend itself: it is still said after a restart, and a start that finds the
journal's end is not the one last written says so in a line of its own
(`journal_break_found`). First find out who changed the file. The end as the
container's log has it, to compare with the journal's last line:

```bash
cd /opt/osdm-simulator/OSDM_Simulator/deploy
docker compose logs --no-log-prefix osdm-simulator | grep " journal seq=" | tail -3
tail -n 1 data/audit.log | grep -o '"seq":[0-9]*\|"tie":"[0-9a-f]*"'
```

Once that is understood, the journal is put aside **with its end**, and the
simulator starts a new one. As root on this host, with no run going (the
restart clears every booking and token):

```bash
cd /opt/osdm-simulator/OSDM_Simulator/deploy
K=/root/osdm-simulator-journal-$(date +%Y-%m-%d-%H%M)
mkdir -m 700 "$K"
cp -p data/accounts.json "$K/"
mv data/audit.log data/audit.head "$K/"
docker compose restart
docker compose logs --since 2m --no-log-prefix osdm-simulator | grep " journal seq=1 "
```

- The last line answers `journal seq=1 action=accounts_recorded tie=…`: the
  accounts written down as they are now, and a journal that holds.
- `audit.log` moved without `audit.head` is a break again: the end says lines
  are gone. So is `audit.head` removed alone, at the next start.
- The journal put aside stays in `/root`, readable by root only.

## 8. When something does not work

| What you see | Why |
|---|---|
| OSCAR refuses the endpoint or the token URL: "must be an https address on a public host" | the address is `http`, or the name does not resolve to a public address. The simulator has to be reachable the way a real provider is. |
| "Auth" fails at the start of a run, the simulator's log shows `POST /<provider>/oauth/token 401` | wrong secret, or the client belongs to another provider than the one in the token URL |
| A request gets 401 in the middle of a run on `beta` | `beta`'s tokens last two minutes; OSCAR refreshes the token at the start of each scenario, so one scenario that lasts longer than that ends with an expired token |
| 429 | more than 50 requests a second from one address (nginx), or 3,000 a minute (the simulator, `SIM_REQUESTS_PER_MINUTE`), or more than 20 s of the simulator's working time in a minute (`SIM_WORK_MS_PER_MINUTE`, from 0.78.0), from an address not in `SIM_TRUSTED_ADDRESSES`; for OSCAR's own server see "Load test of OSCAR" in section 7 |
| 400 `VALIDATION_ERROR`, "… is more than one request may ask: at most 240 passenger legs" | the offer request asks too many passengers on too many legs at once (from 0.78.0): ask fewer trips or passengers per request |
| 400 `BAD_REQUEST`, "The request path is not valid" | the path holds a backslash, a `.` or `..` segment (also written `%2e`), starts with `//`, or is longer than 512 characters. From 0.78.0 such a path is refused instead of being read as another |
| A booking or an offer made minutes ago answers `404` | the account kept more than its 8 MB (`SIM_MAX_STORE_MB_PER_CLIENT`), or all accounts more than 32 MB (`SIM_MAX_STORE_MB`): the oldest entries went. Ordinary scenarios stay far below; see "Limits per caller" in section 7 |
| The container restarts in a loop, its log says "not started: the clients file cannot be read" | `clients.json` is missing from the deploy folder, or not readable by user 1000 (`chown 1000:1000 /opt/osdm-simulator/OSDM_Simulator/deploy/clients.json`) |
| On the host, a command answers `No such file or directory` about `clients.json`, or `docker compose` answers `no configuration file provided: not found` | the command was run from another folder than the deploy one, which is where a new session starts. `cd /opt/osdm-simulator/OSDM_Simulator/deploy` first. |
| The container restarts in a loop, its log says "not started: the data folder does not exist" or "cannot be written by this user" | `deploy/data` is missing, or Docker made it as root: `install -d -m 700 -o 1000 -g 1000 /opt/osdm-simulator/OSDM_Simulator/deploy/data` (or `chown 1000:1000` it), then `docker compose up -d` |
| The administration answers `404` | no key (`.env` missing, or made after the last `up -d`), or the container runs without the data folder (made before 0.51.0): see "Moving an installed simulator to a data folder" in section 7. From 0.78.0 also: `SIM_ADMIN_ADDRESSES` is set and does not list the OSCAR server's address as the simulator sees it |
| The workflow *Simulator · update the installed simulator* fails with `open …/deploy/.env: permission denied`, and `/healthz` keeps an old version | `.env` was made by root after the automatic update was set up: `docker compose`, run by `simdeploy`, cannot read it. `chown simdeploy /opt/osdm-simulator/OSDM_Simulator/deploy/.env` (it stays `600`), then run the workflow by hand or `docker compose up -d` |
| The administration answers `401` | OSCAR holds another key than the one whose SHA-256 is in `.env` |
| `SimulatorSwapInUse` or `SimulatorMemoryHigh` while `free -h` on this host shows memory free and no swap in use, and the alert names a memory or swap far above this host's | the container reads another machine's `/proc`: the simulator is older than 0.69.0, or the container was not re-created since (#1283). `docker compose up -d`, then the check under *Monitoring* in section 7 |
| The simulator's host panels in Grafana are empty from 0.69.0 on | the three files are not mounted where `SIM_HOST_PROC` reads them (the container was started from another compose file), or LXC's files on this host stopped answering: `docker compose up -d` |
| The administration answers `429` | 10 wrong keys from that address in 15 minutes, and the key sent is still wrong: correct the key in OSCAR. The right key is answered at once (simulator 0.83.0 and later; before, after 15 minutes) |
| The administration answers `403` (nginx) | the `allow` lines of the `/admin/` location do not name the OSCAR server's address |
| A booking made a while ago answers 404 | bookings are dropped after one hour, when a client has more than 200 of them, and at every restart |
