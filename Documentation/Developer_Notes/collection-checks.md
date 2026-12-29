# What the collection checks in a sale, a refund and an exchange

The rules of the checks in `Bruno_Collection/library-bruno/`, feature by feature: optional reads, booking prices, offer parts and booked parts, the trip sold, refunds and overrule codes, reduction cards, named and group products, classes per leg, reservations, offers by trip id, fulfilment documents, the Idempotency-Key test, exchanges, returns, limits and probes, and what the first runs on real providers taught. Fares have a note of their own (`fares.md`).

- **"Not implemented" is a skip, not a failure — but only on the optional,
  read-only GETs** (#488/#489, 2026-09-03). `osdmCompliance.js`
  `classifySystemInfoStatus()` (all 10 `01-System Infos Requests` files via
  `handleSystemInfoStatus()`, plus `04. GET Passenger`, `11. GET Refund
  Offer`, `12. GET Exchange Offer`) treats HTTP 501, an OSDM Problem body
  with `OPERATION_NOT_PERMITTED`, or a bare 404 as "not implemented by this
  provider" (INFO, passing row), and a bare 403/405/500 the same way at
  WARNING level; 401 always fails; 406 and anything else fail unless
  baselined as a Known Deviation. Standards basis (verified 2026-09-03
  against osdm.io/spec/errors-problems + RFC 9110): OSDM defines no
  endpoint-level not-implemented signal of its own — only 501/404/405 mean
  it per HTTP; 403/500 are accepted on SBB field evidence only, which is why
  they are WARNING-tier and the provider-facing text cites RFC 9110, never
  "OSDM expects". The Report Builder's Vendor Capability Matrix
  (`reports/structureResults.js` `classifyVendorCapability`) mirrors this
  through an **exact-request-name allowlist** (`CAPABILITY_PROBE_ENDPOINTS`)
  — never a blanket status-code rule, which would relabel NHF probes that
  deliberately expect those codes. Mutation endpoints (POST/PATCH/DELETE)
  keep their strict checks.
- **Booking price members are lifecycle-scoped** (#375, #496).
  `bookings.js` `isPostConfirmationStage()` decides which member a
  GET-Booking step asserts: PREBOOKED/ON_HOLD → `provisionalPrice`
  ("unconfirmed pre-booked parts"); CONFIRMED/FULFILLED/REFUNDED/EXCHANGED →
  `confirmedPrice` ("confirmed parts minus confirmed refund amounts");
  EXCHANGE_ONGOING deliberately stays provisional (the exchange creates new
  pre-booked parts). The other member is optional at every stage. At
  REFUNDED/EXCHANGED an `[INFO]` line shows confirmedPrice before/after —
  logged, not asserted (open OTST point, see `CLAUDE.md` § 6). At those two stages an
  absent `confirmedPrice` is a WARNING (#661): OSDM requires neither member,
  and a real provider leaves it out after a full refund.
- **Offer parts and booked parts are paired by content, never by position**
  (#550, OTST_V2.0.105). OSDM gives a booked part no reference to its offer
  part and does not fix their order. `bookings.js` `pairOfferParts()` (pure)
  scores each pair on ranked criteria (id > passenger refs > passenger types >
  products / trip coverage > validity instant > price > the rest) and breaks
  ties by the parts' own text, so any order of the booking gives the same
  assertions. A missing *admission* is one failure naming it (once across
  re-reads, `recordFindingOnce`); a missing reservation or ancillary stays a
  WARNING because those parts can be optional. Any new offer↔booking
  comparison goes through the pairs, never `bookedParts[i]`.
  `tests/unit/bruno-bookings-part-pairing.test.js` runs the real validator and
  records every assertion, with `tests/helpers/bruno-chai.js` standing in for
  Bruno's chai `expect` (it covers only the chain `validateOfferParts` uses;
  extend it as needed). Exported as `validateBookedOfferParts`, because
  `offers.js` already puts a different `validateOfferParts` on `globalThis`.
  `refunds.js` `getBookingRefundResponse` is called by no request (its
  `bookedOffers[0]` / `refundOffers[0]` lookups would need the same treatment
  if it is wired in).
- **The booking names the trip sold** (#1299, OTST_V2.0.264, simulator
  0.72.0; tracking #1297). `library-bruno/bookingTrip.js`: 01 keeps the
  chosen offer's covered trip ids and what those trips are (`__offerTrips`,
  `keepOfferTrips()` in `selectAndSetOffer()`), every
  `postCreateBookingResponse()` calls `checkBookingTrip()`: a booking naming
  no trip (no `Booking.trips`, no trip coverage anywhere), none of its trips
  the one sold (by content: stop places through `sameStopPlace()`, start and
  end as instants, number of legs; booked ids may differ, osdm.io
  *Processes*), or a coverage naming a trip it does not hold: one WARNING
  line each, never a test. A sale without a trip is exempt; fare bookings
  (`fareBooking.js`) are not checked. Simulator variant `booking-without-trip`
  (`bookingAsAnswered()`, also used by `bookingAsRead()`: the answers lose
  trips and coverage, the stored booking keeps them),
  `SIM_VARIANT_BOOKING_WITHOUT_TRIP_1ADT_*`, passenger list 41.
- **A booked part is compared with its offer part member by member** (#1300,
  OTST_V2.0.265, simulator 0.73.0; tracking #1297).
  `library-bruno/bookedAsOffered.js` (pure) `pairFindings()`, called per
  pair by `validateBookedOfferParts()` when `postCreateBookingResponse()`
  passes its `contextOf()` (a 5th argument; without it nothing changes):
  price (as a value at its scale; offer + named place fee passes), validity
  instants, product by code through the offer's and the booked offer's
  `products` (ids may differ: another id with no product to read is INFO),
  flexibility, travel class, service class type, trip coverage (one side,
  or other legs of the same trip id; not said when the booking names no
  trip at all, `namesTrip`: #1299 says it once), passengers by
  `externalRef`. WARNING lines only. **`OFFER_PART_PRICE_CHANGE`** (osdm.io *Processes*, "Price
  changes when creating a booking") is read at 02 (`priceChangeSaid()`,
  problems or deprecated warnings) and kept in `__bookingPriceChangeSaid`
  (reset lists, `SUBRUN_SALE_STATE`): then the amount of "prices have at
  least one member in common" is not required and a `provisionalPrice`
  below `minimalPrice` is a WARNING; currency and scale still fail.
  Simulator variant `booking-price-change` (+1.00 per admission, the price
  object replaced: it is the offer's own), `bookingProblems()` in the
  answer of `POST /bookings` (`urn:uic:problem:OFFER_PART_PRICE_CHANGE`, the
  form of OSDM's examples; the bare form makes the collection's "not a
  urn:uic:* catalogue code" WARNING fire), `SIM_VARIANT_BOOKING_PRICE_CHANGE_1ADT_*`,
  passenger list 42.
- **A refund can come as one refund offer per fulfillment, and every offer is
  confirmed** (#595, 1.11.225 / OTST_V2.0.110). Step 10 keeps the ids
  (`__refundOfferIds`, `__refundOfferIndex`); step 14, after checking the
  booking, makes the next one `refundOffersOfferId` and goes back to `13.
  PATCH`; when none is left, `checkFullRefundDone()` asks every fulfillment to
  be refunded (not for a partial refund that did not degrade). Providers divide
  a booking into fulfillments differently (one per booking, per direction, per
  passenger, per passenger and leg), so a partial refund *by fulfillment*
  targets first, last, outbound or inbound, never an id, and sends
  `fulfillmentIds` only: providers that refund per fulfillment refuse
  `refundSpecifications` with `bookingPartIds` / `passengerIds`. A partial
  refund is armed by any of `partialRefundArmed()`'s three flags; use it
  instead of reading the leg and passenger flags. A booking priced 0 (a
  provider's test system) skips "partial < confirmed" at INFO (#662). A
  refund by leg or by passenger names the fulfillment that holds its parts
  (`fulfillmentForScope()`, #610, OTST_V2.0.120): the only one, else the one
  whose `bookingParts` list them, else the passenger's. Parts in several
  fulfillments, or none shown, degrade to a full refund: never fall back to
  `fulfillments[0]`. **A provider may take one fulfillment per refund offer
  request** (#883, 1.11.360): a refusal (4xx or 501) of several whose Problem
  names `fulfillmentIds` makes step 10 warn once and ask one per fulfillment
  from its script (`askOnePerFulfillment()`, `refundPerFulfillment.js`), the
  answers graded as one; `requestRefundOffersBodyData` keeps the whole list,
  which `_proposedScope()` reads as what was asked. Simulator variant
  `one-fulfillment-per-refund-request`. **The answers may repeat earlier offers** (#893,
  1.11.366): a real provider answers each request with every refund offer of
  the booking still proposed, so `combineAnswers()` keeps each offer once by
  id (latest copy, first-seen order, one INFO line); counting them twice
  failed the scenario with a 404 on the second confirmation of one offer. The release script replaces
  `{COLL}`, not `COLL` (it once turned "COLLECTIVE" into a version).
- **An overrule code is a technical cancellation: everything back, no fee**
  (#596, 1.11.227 / OTST_V2.0.111). One refund offer is compared with
  `confirmedPrice` in `validateRefundableAmount`; several (one per
  fulfillment) are added up by `checkOverruleTotal()` at step 10, each also
  checked for a zero fee. `CODE_DOES_NOT_EXIST` and `"null"` count as no code
  (`_overruleCodeSent()`). `overruleCodeExpectRejection` is the negative test:
  step 10 grades the refusal with `validateProblemResponse` and ends the
  scenario before any status check; while it is on, Test Config offers every
  listed code (`overruleCodeChoices()`), since the point is a code the
  framework does not declare. The simulator restricts codes per provider
  (`overruleCodes` in the profile, on all three since #824, so the refusal
  test passes on each). **An exchange with an overrule code carries no fee** (#1037,
  `checkOverruledExchangeFee()` in `exchanges.js`, at 10/11/12; no
  `appliedOverruleCode` is a WARNING). The four scenarios of #1037
  (`SIM_EXCHANGE_OVERRULE_…`, `SIM_SALE_YOUNG_CHILD_38`,
  `SIM_OFFER_PROBE_PRODUCT_SELECTION_CODE_38`, `SIM_TRIP_PROBE_ARRIVAL_TIME_38`)
  were added because the coverage report listed their functions as declared
  without a run: a function the gamma reference declares should have a
  simulator scenario.
- **A reduction card is sent, and proved applied twice** (#597, 1.11.228 /
  OTST_V2.0.112). `library-bruno/reductionCards.js` (pure) turns a
  passenger's `reductionCards` into `{ type: REDUCTION_CARD, code, issuer }`;
  the issuer is filled at request time from `__reductionCardTypes`, which step
  06 sets per run (so a request built before 06 has none). The proofs: the
  chosen offer names the card in `appliedPassengerTypes`, and step `01c`
  (only when a passenger holds a card) asks the same offers without cards and
  compares the offer of the same flexibility and travel class. 01 and 01c
  route with `routeAfterOfferStep()`; a new step after the offer must go
  through it, not copy it. `__cardPriceCompareDone` keeps 01c to once per
  scenario and is in both reset lists. A ReductionCardType is an object:
  compare code and issuer, never identity. **The provider's own cards are
  declared** (#887 PR 1, 1.11.362): `reductionCards` [{ code, issuer, name }]
  in the framework (`utils/reductionCards.js`: `declaredCards()`,
  `cardsFromChecklist()` for A3.7's `data.card.<n>.*` table, read by
  `frameworkFromChecklist()`). Catalogue `limit` `REDUCTION_CARDS`: the copy
  gives the card holder the first declared card (code + issuer, an object
  entry) in a list of its own (`passengersWithCard()`), not copiable without
  one. The page's list is drawn by `fwReductionCardsHtml()`, its click handled
  before the click's table (`clickReductionCard()`), like the change's list.
  Named products and groups are PRs 2-3 of #887.
  **A card's rate is checked when declared** (#889, 1.11.363 / OTST_V2.0.198):
  `percent` on a framework card (`percentOf()`: "25", "25 %", "12,5"; A3.7's
  "Reduction %" column, `data.card.<n>.percent`). The run's copy writes it on
  the passengers' cards of that code (`withCardRates()`, issuer compared when
  both name one, a card's own rate kept); the parser keeps them in
  `__cardRates` (never in the request: `cardOfEntry()` drops it), and 01c
  checks the price at the rate within one currency unit per holder or 1 %
  (`comparePrices()`), a FAIL otherwise; one price for all is compared as a
  total when the passengers are of one type; a COLLECTIVE request (group
  tariff) is told, not checked. No rate = the old "cheaper" check.
  `SIM_WRONG_CARD_RATE_38` declares 30 % on gamma's 25 % card.
  **Never against another way of pricing** (#895, 1.11.367): the counterpart
  without cards also has the chosen offer's service class (a real provider
  gives no `overallTravelClass`) and preferably the same split of passengers
  (`counterpartOf()`, `sameSplit()`: each alone or together); a split that
  differs (a group tariff for all, without cards) compares each holder with
  a same-type passenger without a card in the chosen offer
  (`inOfferChecks()`), else one INFO line. **Same tariff = the plain passengers pay
  the same** (#897, 1.11.368): a counterpart counts only when every passenger
  without a card, priced alone in the chosen offer, pays there what they pay
  in it (`counterpartOf()` → `{ offer, keeps }`); else the in-offer
  comparison. #895's "same split" alone took the All-Day ticket.
  **The provider's own products are declared** (#887 PR 2, 1.11.364 /
  OTST_V2.0.199): `products` [{ code, name, flexibility }] in the framework
  (`utils/namedProducts.js`: `declaredProducts()`, `flexibilityOf()`,
  `productsFromChecklist()` for A4.18's `data.products` / `data.product.<n>.*`),
  drawn in Tariff Flexibility. Catalogue `limit` `NAMED_PRODUCTS`
  (`OTST_SALE_NAMED_PRODUCT_1ADT`, source `SIM_SALE_PRODUCT_TRAIN_BOUND_1ADT_38`):
  the copy sets `expectedProduct` to the first product's code and
  `desiredFlexibility` to its flexibility (`applyProductLimit()`), and nothing
  is left to complete about the product. The page's card and product lists are
  one editor (`FW_LISTS`, `fwListHtml()`, `clickFwList()`, `changeFwList()`;
  actions `fw-card-*` / `fw-product-*`). Adding the products to the simulator
  checklists took the alpha one over the AI context's 20k: three simulator
  comments were shortened to fit (`cut` 0).
  **Group products** (#887 PR 3, 1.11.365 / OTST_V2.0.200): `groupProducts`
  [{ code, name, flexibility, minPassengers, maxPassengers }]
  (`declaredGroupProducts()`, `groupProductsFromChecklist()` for A4.19's
  `data.groupProducts` / `data.groupProduct.<n>.code|name|flexibility|min|max`).
  Limits `GROUP_TARIFF` (`OTST_SALE_GROUP_TARIFF`, source `SIM_GROUP_6ADT_38`:
  the first group product, the source's size brought within its min and max)
  and `OVER_GROUP_SIZE` (`NHF_SALE_GROUP_TOO_LARGE`, source
  `SIM_GROUP_WEEKEND_6PAX_ABSENT_38`: the first product with a max, max + 1
  passengers, `expectedProductAbsent`), `applyGroupLimit()`. **That party is
  adults only** (`adultsOf()`, #1780, 1.11.701 / OTST_V2.0.301): resized from
  the source's list it held children, and a tariff that counts a child as half
  a person, or not at all, rightly offered the product. Step 01 grades a
  4xx to such a COLLECTIVE request as a refusal before the status check
  (`checkGroupRefused()`, `groupOffers.js`), and ends; a 2xx goes on to "no
  offer holds the product". Each list added to the simulator checklists costs
  AI context: three more comments were shortened (`cut` 0).
- **A scenario can name the product it sells** (#598, 1.11.229 /
  OTST_V2.0.113). `expectedProduct` is a code (exact) or words of the name;
  `library-bruno/products.js` (pure) lets a code match anywhere win over a
  name match. `selectAndSetOffer()` filters on it before the flexibility; no
  holder sets `__productNotOffered`, and 01 / 01b stop on it after their
  failed check (do not let a step go on to book another tariff). 07 checks
  the booking and each fulfillment through `summaryProductId` /
  `products[].productId`. The simulator's `gamma` sells named products, the
  first of which keeps the old fully flexible price so older scenarios do not
  move.
- **A group tariff is a COLLECTIVE request naming a group product** (#599,
  1.11.230 / OTST_V2.0.114). `library-bruno/groupOffers.js` (pure) checks the
  chosen offer (one COLLECTIVE admission per trip for the whole group, every
  passenger in `appliedPassengerTypes`; none given is a warning, OSDM does not
  require it) and compares its price with the same request in the INDIVIDUAL
  mode, sent by `01d`. `routeAfterOfferStep()` goes to `01d` once
  (`__groupPriceCompareDone`), so 01, 01c and 01d all end in it; a new step
  between the offer and the booking goes through it too. `expectedProductAbsent`
  is the negative test and always ends the scenario after the offer. The
  simulator's group rules live on the product (`group` in the profile); a
  group product is never offered to an INDIVIDUAL request, so the earlier
  gamma scenarios see the same offers. Offers and bookings take 19 passengers.
- **A travel class per leg is read from the products covering each leg**
  (#600, 1.11.231 / OTST_V2.0.115). `library-bruno/legClasses.js` (pure): a
  leg's class is the highest `travelClass` of the products that cover it,
  through `products[].legIds` (else the part's `coveredLegIds`), so a
  second-class admission plus an `UPGRADE_*` supplement on one leg and a
  first-class admission of its own on that leg both read as FIRST; the check
  names the form. `legTravelClasses` replaces the travel class in the request
  (`travelClasses`, every class named). The simulator read `travelClass` until
  0.10.0, so it answered every request in second class only: a simulator
  field read from a request must be the OSDM name the collection sends.
  **A part naming no legs covers the whole trip** (#762, OSDM TripCoverage;
  `legsOfPart()`): a real provider gives `coveredTripId` only, and OSCAR read
  such legs as "none". **No offer with the classes asked is a WARNING, not a
  stop** (maintainer decision: the provider sells what it has, the retailer
  decides): the sale goes on with the offer chosen as usual, and 07 holds the
  booking to the classes of that offer (`__legClassesSold`,
  `bookingClassesExpected()`). `SIM_SALE_CLASS_PER_LEG_NOT_OFFERED_1ADT_38`
  shows it.
- **A mandatory reservation is read from the admission's relations and booked
  by itself** (#601, 1.11.232 / OTST_V2.0.116). `library-bruno/seatReservations.js`
  (pure): `minGroupItemsToBeBooked` lives in `admission.reservations[]`
  (ReservationRelation), never on the admission. A mandatory one whose leg
  is known always goes in `placeSelections` (#742, `bookingSelections()`): a
  provider refused it named in `optionalReservationSelections`, though OSDM
  says a mandatory one is booked with the booking. `reservationBookingForm`
  books the optional ones (RESERVATION_SELECTION, PLACE_SELECTION, ADD_LATER);
  ADD_LATER goes through 09, and its run-filter gate is in `opencollection.yml`
  (`_addLaterForm`) as well as in 02's routing: a step a script routes to is
  still skipped when the filter says so. Bruno may give a JSON variable back
  as an object (`offer` does): read it with `fromEnv()`, never a bare
  `JSON.parse`, or a check silently sees nothing.
- **Offers by trip id are asked from 01's own script** (#602, 1.11.233 /
  OTST_V2.0.117). `library-bruno/tripIds.js` (pure) chooses the trip of
  `POST /trips-collection` (the trip's train, else the first at the time asked
  or later). The call is `bru.sendRequest` in `prepareOfferRequestByTripIds()`,
  not a request file, on purpose: nine places route straight to `01. POST Get
  Offer` (retry, loop-back, expired-flow reruns, exchange ends), and the
  next scenario is loaded in 01's before-request, so a step before 01 would
  be skipped or would see the previous scenario. Its checks are kept in
  `__tripIdsOutcome` and recorded by 01's after-response, ahead of the status
  check, because the negative test (`tripIdsExpectRejection`) expects a 4xx
  there. One-way SEARCH trips only. Its request leaves `Requestor` out when
  unset (#764, `requestorHeader()`: it sent `""`, and a real provider answered
  200 with a body that was not JSON), and a non-JSON answer is described in
  the log (`describeRawAnswer()`: type, length, first 200 characters).
- **Fulfilment documents are warnings; the refund receipt is awaited, and
  every simulator scenario is catalogued** (#603, 1.11.234 / OTST_V2.0.118).
  `library-bruno/fulfillmentDocuments.js` (pure) reads documents where the
  version puts them (nested up to 3.7; the booking's `fulfillmentDocuments` +
  `fulfillmentDocumentRefs` in 3.8). `fulfillmentSteps.js` is the glue: 06
  arms `06b. GET Fulfillment` (one read per fulfillment, an optional read under
  #488), 07 checks the documents and keeps the INFORMATION documents already
  there, 14 arms `14b. GET Booking Refund Receipt` when
  `refundReceiptMaxWaitMinutes` is set. 06b and 14b are only ever reached by a
  script, and the run filter skips them otherwise. The wait has no on/off flag:
  its `EXPIRED_FLOW_TIMERS` entry has `flag: null`. The scripts decode base64 by
  hand, because Bruno's sandbox need not give them a `Buffer`. **14b renews
  the access token before each read** (#854, OTST_V2.0.187:
  `refreshAccessTokenIfNeeded()`, not forced): beta's tokens last 120 s and
  the wait outlived them (401). A new wait in the collection needs the same.
  `Documentation/Server_Operations/OSCAR - OSDM Simulator scenarios.md` lists
  every scenario of the simulator's data file with its expected warnings.
  `datafile.test.js` fails when the two disagree, so a new scenario needs its
  row in the same change.
- **The Idempotency-Key test sends requests again from the step's script**
  (#604). `idempotencySteps.js` puts the key on 02 and 06 with `req.setHeader`
  and replays them with `bru.sendRequest`, so the flow of the scenario does not
  change. Its key comes from `require('crypto')`, which the developer sandbox
  gives. The simulator keeps a *copy* of the first answer: the booking changes
  afterwards, and a replay must not show its later state. A provider may book
  an offer only once (#693): a 4xx without a booking on the "another key"
  request is a WARNING, then the offers are asked again
  (`OfferCollectionRequest`, no key), `matchingOffer()` picks the chosen
  offer's twin and `bookingOnOffer()` drops the old offer's seat choices.
  The simulator books an offer twice, so only the unit tests reach it.
- **An exchange can name what it is for** (#959, PR 1 = 1.11.399 /
  OTST_V2.0.224, simulator 0.55.0). An EXCHANGE scenario's `exchange` block:
  `tripRequirementId` (another trip), `dateOffsetDays` (from the sale's day,
  -60 to 60), `time` ("HH:MM", SEARCH only), `offerSearchCriteria`
  (`travelClasses`, `serviceClassTypes`, `flexibilities`, over the sale's).
  Absent = the sale's trip and criteria, as before. `prepareExchangeTrip()`
  (`scenarioParser.js`) builds it with the sale's own builders
  (`specificationTrip()` / `searchTrip()`) **through `envOf(store)`, never the
  run's environment**: the sale's `leg*`, `trip*` and `offerTrip*` must not
  move. `exchangeTripAndCriteria()` (`requestsBuilder.js`) sends it;
  `library-bruno/exchangeTrip.js` (pure) checks the offers at 10 (the one
  covering the trip asked is taken) and the booked offer added at 15.
  **`exchange.tripRequirementId` is a second reference to `tripRequirements`**:
  `refSlots()` / `refsIn()` in `datafileOwnership.js` give every rule there
  both, `scenarioCopy.js` maps it ("CODE (exchange)"), `providerPartOf()`
  keeps it. A new field naming a resource entry goes in `refSlots()`.
  Simulator: the exchange answer names its `trips`; variant
  `wrong-exchange-keeps-trip`. PR 3 is the catalogue entry.
  **PR 2 (1.11.400): "Exchange to" in Test Config** (`buildExchangeSection()`,
  EXCHANGE scenarios only; `changeExchange()` in the change's and the input's
  lists). An emptied field leaves the block, an empty block leaves the
  scenario; an invalid value keeps the stored one. **The editor's "trips a
  scenario uses" is `scenarioTripIds()`** (own + exchange): a new place that
  asks which scenarios use a trip goes through it. The criteria are pinned
  to the collection's `CRITERIA_KEYS` by `ui-scripts.test.js`.
  **PR 3 (1.11.402 / OTST_V2.0.226): `OTST_EXCHANGE_OTHER_ROUTE_1ADT`.**
  `catalogueDatafile()` brings the exchange's trip with its scenario, need
  `exchangeRoute`. **Trips of a copy plan are proposed by `suggestTrips()`**
  (`catalogueMatch.js`, both the copy route and the checklist's apply): a
  trip an exchange names goes on another *route* than the exchanging
  scenario's sale trip (another train id on the same route does not count);
  none when the Test Data has no other route, unless the trip is also a
  sale trip (then `suggestTrip()`'s). The catalogue's trip 2 is also
  `OTST_SALE_ONE_WAY_2ADT_SAVER`'s sale trip: a test of the exchange's trip
  must build the catalogue from that entry alone.
- **A return is two offer calls, in one of two models** (#594, 1.11.224 /
  OTST_V2.0.109). `library-bruno/returnJourney.js` (pure) holds the rules:
  - **SEPARATE** names the outbound offer (`outwardOfferIds`), books two
    offers; **COMBINED** names the outbound trip (`outboundTripIds`, OSDM 3.7+),
    and the chosen offer covers both trips and is booked alone, so
    `inboundOfferId` stays unset and the booking takes the one-way path.
  - **A return scenario is one with `returnInboundDate`**, set by the parser
    from `returnOffsetDays`. From 3.7 the date goes in
    `offerSearchCriteria.inboundDate`, so do not look for
    `returnSearchParameters.inwardReturnDate` on the trip to detect a return.
  - The outbound trip is taken at step 01 from the chosen offer's
    `tripCoverage` (else its first part's) into `outboundTripId`.
  - Model and version come from the OSDM 3.6/3.7/3.8 files: 3.6 has neither
    `outboundTripIds`, `inboundDate` nor `inboundTripCoverage`.
  - `admissionReservationAncillaryBookingPartsIds` holds every part of the
    booking, including those no part of the selected offer pairs with (the
    other direction of a two-offer return), each once.
- **What a real provider's first runs taught** (#644, OTST_V2.0.128). The
  simulator answers the way the collection expects, so some false failures
  only show on a real system. Rules that came out of those first runs:
  - **A deadline is checked only in the state where OSDM requires it.**
    `confirmableUntil` is ignored after PREBOOKED; step 07 logs it at INFO.
  - **"At or before now" allows `CLOCK_TOLERANCE_MS`** (2 min,
    `library-bruno/clockTolerance.js`): the provider's clock is not OSCAR's.
    Use it for any new such check. The refund offer's `createdOn` had none
    until #1334 (1.11.553 / OTST_V2.0.268): a simulator a few milliseconds
    ahead failed 18 refunds of one campaign. Its title was kept (#735 keys).
  - **"Now" is the provider's clock, measured on its answers** (#1626,
    OTST_V2.0.294). `library-bruno/providerClock.js`: `answerRefused()` and
    `stopOnScriptAnswer()` (`answerThreats.js`) hand every answer to it
    first; it keeps the offset of the `Date` header and of the newest
    `createdOn` a 2xx `POST` made (`__providerClockOffsetMs`,
    `__providerCreatedOnOffsetMs`), says it once (one line, again when it
    moves by more than 5 s; a WARNING on OSCAR beyond `CLOCK_TOLERANCE_MS`,
    INFO standalone) and never throws. `providerNowMs()` is "now" for any
    comparison of a time the provider wrote with now: **a new such check uses
    it, with `CLOCK_TOLERANCE_MS` on top**, never `Date.now()`. The smaller
    of the two readings is used: a `Date` header is whole seconds and both
    are written before the answer travels, so the error is on the side of
    waiting longer. `expiredFlow.js` plans the wait by it (`clock` in the
    plan, `__expiredFlowDeadline` for the grade); an answer 2xx dated before
    the deadline the provider wrote is `inconclusive` (a WARNING, the six
    request files skip their 4xx check, and 07 does not hold the parts of a
    late confirmation to an expiry: `__expiredFlowInconclusive`). Simulator 0.88.0 shows it end to
    end: `clockSkews` stop places 0000071 (90 s behind) and 0000072 (150 s
    ahead), `SIM_NHF_EXPIRED_*_CLOCK_*`.
  - **A by-id system-information request without an id is skipped**
    (`bru.runner.skipRequest()`, the last bru call), never sent as `/null`.
  - **`purchaser` may go without an index in `requestedInformation`**; every
    other root keeps `[index]`.
  - **Compare stop places with `sameStopPlace()`** (`stopPlaces.js`): a
    provider may write a UIC code without its leading zeros. It is the
    library's one rule since OTST_V2.0.284 (M5 of the #221 review):
    - the spaces around a reference and its case do not count; of a UIC code
      (`urn:uic:stn:<digits>`) the leading zeros do not count, of any other
      reference every character does; no reference is the same place as
      nothing, another missing reference included.
    - Until then it was written twice (`returnJourney.js`, `nonTrip.js`) and
      the two did not answer alike for capitals, spaces and two missing
      references. `bruno-stop-places.test.js` fails on a second rule of that
      name, on a module that takes it from elsewhere than `stopPlaces.js`, and
      on a time that grows faster than the reference's length.
    - **Not the server's rule**: the server matches Test Data, where a bare
      code is a UIC code, with `stopKey()` of `public/js/journey-planner.js`
      (1.11.618: its one rule; `catalogueMatch.js`, `fareSections.js`,
      `tripCalendar.js` and `journeyProbe.js` take it from there). The
      leading zeros of a numeric code do not count in any scheme, the case of
      what comes before the code does not, a value that is neither text nor
      a number gives no key. `stop-key.test.js` fails on a second such rule
      in `src/` or `public/`, and on a module of `src/` that takes the UIC
      prefix off a reference by itself.
    - **Where two copies of a rule exist, list where they differ before
      choosing**: every pair of a pool of values through the old copies and
      the new one, the differences sorted by kind (case, spaces, absent, not
      text), and a kind named `OTHER` that must stay empty.
  - A provider's gateway may answer HTTP 200 with an HTML "Request Rejected"
    page: that is the provider's finding, and it stays a FAIL.
  - **A provider that stops answering must not hang a run** (#646, 1.11.240).
    A gateway blocked the server's address after repeated rejected calls;
    Bruno has no request timeout, so runs waited for ever. The runner stops a
    run whose Bruno is silent for `RUN_IDLE_TIMEOUT_MS` (5 min; off when a
    scenario arms a timer, by its flag alone since #656: without a max wait
    the collection still waits, on `RUN_TIMEOUT_MS`, silently), its timeout escalates to SIGKILL through
    `killRun()`, and `urlPolicy.js` gives the start-up DNS lookup 10 s. The
    `[runner]` lines go to the run's log in the database, not to
    `docker logs`: ask for the run's log in OSCAR when diagnosing a run.
  - **A run that gets 401 drops its token from the cache** (#680, 1.11.257).
    `dropCachedToken()` (`access-token.js`) clears the (user, company) cache
    only while it still holds the token the run sent, so a token the watchdog
    put there meanwhile stays. No retry: the run stays `TOKEN_AUTH_ERROR`.
    The simulator draws a new signing key at each restart; before this, every
    run reused the refused token until it expired (15 min on gamma).
  - **A run renews its token before it expires** (#1327, 1.11.552 /
    OTST_V2.0.267). The refresh route answers `expires_in` when OSCAR knows
    the expiry (`resolveAccessToken()`'s `opts.onExpiry`: cached, or fetched
    with the provider's `expires_in`; never a static token); `auth.js` keeps
    `__tokenRenewAfter` (expires_in − 55 s, at least 10 s) and the
    collection's before-request calls `renewTokenWhenDue()`: no call before
    that time. The margin must stay under the cache's 60 s, or OSCAR hands
    back the same token. A step's own `bru.sendRequest` calls keep the
    token of the step's start. Beta's 2-minute tokens had failed a long
    refund 74 s after 01 (7 of 35 runs). The first token too: the runner writes
    `__tokenExpiresAt` (ms since the epoch) when known, read until a first
    renewal replaces it (`renewalDue()`): a k3s restart froze runs 2 min
    before 01.
  - **Query parameters go in the URL** (#648, OTST_V2.0.129). Bruno 4.2.1
    ignores a request file's `http.params` list; the seat map went without
    its four required parameters for months. `bruno-request-files.test.js`
    refuses a `params` list. The simulator answers 501 to `/availabilities`,
    so it cannot show such a gap: read a real provider's request URLs.
  - **After an exchange, the booking holds two sets of parts** (#649,
    OTST_V2.0.130). Step 07 keeps the part ids held before the exchange
    (`__partIdsBeforeExchange`, `exchangeParts.js`); 13/15/17 check those
    against the original offer and the others for their status
    (`checkBookingAroundExchange`). A provider may show the pre-booked
    exchange before its confirmation (the simulator does not); the pairing by
    content would otherwise take the new parts, whose passenger references
    match the offer's. Never send `age: 0` for an unknown age: it reads as a
    baby. The parts an exchange made go into
    `admissionReservationAncillaryBookingPartsIds` at 13/15, and step 14 says
    an unknown part at INFO (`deferUnknownParts`, #671): one provider gives
    them new ids on confirmation.
  - **Optional is optional** (#650, OTST_V2.0.131): a booked part's
    `afterSaleConditions` (no "s"; not required) absent is a WARNING;
    `Price.scale` absent reads as 2 (`expectScale()` in `testCapture.js`,
    which every `testCapture` mock in the tests must also provide); an
    `overallFlexibility` that one of the offer's products has passes (OSDM:
    "best represent this offer"). Read `required` in the 3.8 file before
    writing an "exists" check. An optional member compared between offer and
    booking warns only when one side has it (#744,
    `validatePartEqualityFields()`); `isReservationRequired` is on admissions
    only.
  - **A step a script routes to must not be one the run filter skips**
    (#652, OTST_V2.0.132). A skipped request runs no script, so its routing
    never happens and Bruno goes on down the folder (a skipped 08 reached
    `10. POST Refund Offers` with no booking). `setNextRequest` before
    `skipRequest()` in the filter did not help (checked with the real CLI):
    decide in the routing step, with the filter's own conditions
    (`routeAfterOfferStep()` for the seat map). The simulator scenario
    `SIM_NHF_EXPIRED_CHAIN_SEATMAP_38` holds it.
  - **One placeSelection per reservation part** (#669, OTST_V2.0.138): a
    provider may give one ReservationOfferPart per passenger on a leg; each
    passenger's seat goes under their own part (`splitByReservation()` in
    `seatReservations.js`). The simulator gives one part for everyone, so it
    cannot show this.
  - **A body template sends every `{{name}}` it holds** (#660): a branch that
    returns early must set them all, or the literal text goes out. The
    passenger sweep of step 03 sent `"type": "{{patchType}}"` for months.
  - **Action PATCH confirms an exchange** (#663, OTST_V2.0.137): an exchange
    is confirmed by its fulfilment (14); step 13 used to stop on PATCH, the
    wizard's default, so wizard-made exchanges never confirmed while every
    check passed. A REFUND without an Action asks for the refund offer only,
    on purpose (`SIM_REFUND_ONLY_OFFER_1ADT_38`).
  - **A confirmed refund offer may name other fulfillments** (#674,
    OTST_V2.0.140): one provider's PATCH answer lists new ids, CANCELLED, with
    another booking's `bookingRef`, while the booking's own are refunded.
    `recordRefundOfferStates()` fails that once at 13 and takes the refunded
    set from the offer as PROPOSED (`__refundProposed[id].fulfillmentIds`).
  - **A refund offer is held to what was asked** (#688, OTST_V2.0.142): one
    provider was asked for one passenger's fulfillment, offered all five and
    refunded another passenger's. `_proposedScope()` fails once at 10 when a
    PROPOSED offer names fulfillments the request (`requestRefundOffersBodyData`)
    did not, and keeps the asked ones as the refunded set (`widerThanAsked`),
    which the CONFIRMED branch then uses. A full refund asks for all, so it
    is never narrowed.
  - **A request object writes only the members it has** (#719,
    OTST_V2.0.154): the trip search filter sent `"lineNumbers": null` and a
    null `carrierFilter` / `vehicleFilter`, none nullable in OSDM 3.8, and a
    provider refused every such search as malformed. A new `model.js` class
    for a request must not assign unset members.
  - **A request member OSDM requires in full is sent in full or not at all**
    (#729): `productCategory` goes out only with its reference, name and short
    name (`productCategoryOf()` in `scenarioParser.js`); `{}` was refused as
    malformed. And **a member the provider says it ignored is a WARNING**:
    a PATCH answer's `PARAMETER_NOT_SUPPORTED` problems name it (`pointers`,
    else the quoted name in the title, else in the `detail`, #1531: a real
    provider writes it there with no title; `ignoredParameters()` in
    `passengers.js`), kept in `__passengerIgnoredFields` so that 04 grades
    alike. An empty `/trips-collection` answer is described in the log
    (`describeTripsAnswer()`), since its body is not in the report.
  - **OSCAR's own request is checked against OSDM** (#736). Two of OSCAR's
    defects read as a provider's findings until the requests were opened by
    hand. The global after-response checks each body sent to an OSDM endpoint
    (`osdmRequestSchema.js`, pure but for `recordRequestConformance()`): one
    `[OSCAR request] …` check; a failure is OSCAR's, lists paths, never values.
    The schemas (`osdmRequestSchemas.js`) are **generated**, never hand-edited:
    `Oscar_Server/scripts/generate-osdm-request-schemas.js` with
    `OSDM_SPEC_DIR` holding the 3.4–3.8 files (only 3.8 is in the repo; the
    others are on the OSDM gh-pages branch); a test pins 3.8 to the repo file.
    A new endpoint OSCAR sends a body to goes in its `OPERATIONS`. Read what
    the spec says before calling a body wrong: OSDM closes most objects
    (`additionalProperties: false`, so a member of a later version fails on an
    earlier one) and `PlaceRef` is a discriminator base, read as the subtype
    `objectType` names. A negative test that sends a wrong body on purpose
    goes in `NEGATIVE_TESTS` (method, path, the variable that arms it), or its
    check fails as OSCAR's. Script-sent requests (`bru.sendRequest`) are not
    checked yet. The raw runs of a replay (`replay/runs/*.json`) hold every
    body sent: scanning them with `checkRequestBody()` is the quick check.
  - **A reservation's leg is never sent empty, and a booking may rename
    legs** (#737). `legOfReservation()` (`seatReservations.js`): the part's
    own coverage, else the one leg of the offer's trip no other reservation
    part covers, else none. None means no `placeSelections` entry
    (PLACE_SELECTION books it through `optionalReservationSelections`,
    ADD_LATER leaves it out: 3.8's `BookedOfferPartRequest` has no other
    way). `checkBookedReservations()` matches a renamed leg by its place in
    the trip of the same id, from `__offerTripLegs` (the offer response's
    trips, kept at step 01).
  - **A search goes by place and time; the train is chosen in the answer**
    (#722). The train and operator filters (`parameters.dataFilter`) are
    optional in OSDM, and a provider that refused an operator code stopped
    every scenario at 01. They are sent only when the trip's Trip Search
    Criteria turn `trainFilter` on, and the answer is then checked
    (`checkTrainFilter()`, `library-bruno/searchTrain.js`). Otherwise
    `searchTripOffers()` (`offers.js`) keeps the offers covering the trip of
    the Test Data train, else the first at the time asked, for a one-way
    SEARCH only (not trip ids, not a return); 01c and 01d compare within the
    same trip. One trip in the answer, or offers naming no trip, are left as
    they are, so the simulator (one trip per search) gives the same checks.
  - **A SPECIFICATION trip reads `legs[]` only, a SEARCH trip `trip{}` only**
    (#749). Switching the type in Test Config goes through
    `convertTripType()` (`scenarios.js`), which copies one into the other;
    the editor draws an empty leg, never the SEARCH fields, for a
    SPECIFICATION trip without legs. The parser moves a leg's arrival to the
    next day when it is not after the departure (`arrivalAfterDeparture()`):
    both get the trip date, and a night train arrived before it left. A
    provider may support only one form of offer request: declared in the Test
    Framework since #748 (the entry on offer request forms of `framework-and-sale-features.md`).
  - **A negative probe answered 501 is "not supported"** (#751): one
    WARNING from `validateProblemResponse()` (`requestedInformation.js`), no
    FAIL and no error-body checks. Every probe that grades a refusal goes
    through it (requested information, place selection, after-sale
    refusals, limits). A real provider has no `POST …/purchaser`, and the
    four purchaser probes used to fail one after the other.
  - **No downloaded code runs, and no id comes from `Math.random`** (#758):
    `validators.js` loads AJV only as an installed module (it used to run the
    `ajvMinified` download with `new Function`, Sonar S1523); `randomUUID()`
    in `scenarioParser.js` uses `node:crypto`, else a time-and-counter value
    (S2245). `bruno-library-security.test.js` fails on `new Function(`,
    `Math.random(` or `eval(` anywhere in the library's code.
    The pages follow the same rule since #841 (1.11.336): `ui-scripts.test.js`
    refuses `Math.random(` in any `public/` page or script. Sonar's S5332 on
    the Alertmanager reload address (internal Docker network) is *Accepted*
    in Sonar with its reason, by the maintainer's decision.
  - **An unset variable in a header template goes out as text** (#692,
    OTST_V2.0.143): 47 request files carry `Requestor: {{requestor}}`, and a
    provider without a requestor got that text on every request. The
    collection's before-request removes the header then
    (`requestHeaders.js`); a request a script sends uses `requestorHeader()`.
    A new optional header template needs the same treatment.
  - **A timetable time takes the offset of the trip date** (#772,
    1.11.302): Test Data keeps the offset of the day a service was seen, so
    a run after a clock change asked for a train an hour off
    (`OFFER_TRIP_NOT_FOUND`). The parser passes each SPECIFICATION leg time
    through `onTheDay()` (`stationTimeZones.js`): the zone from the UIC
    country (first two digits of a 7-digit station code), changed only when
    the stored offset is one of the zone's two. A SEARCH sends no offset, so
    it never had the problem. **Email and phone follow the booking's version
    rule** (`personContact.js` `withContactShape()`: flat below 3.4,
    `detail.contact` from 3.4) in the passenger PATCH and the purchaser body;
    a 3.0.5 provider ignored `contact`.
  - **A reservation the provider says it ignored is "not supported"**
    (#774, 1.11.303): `reservationsIgnored()` (`seatReservations.js`) reads
    the booking's (or 09's) PARAMETER_NOT_SUPPORTED problems for
    `placeSelections` / `optionalReservationSelections`, kept per sale in
    `__reservationsIgnored`, and `checkBookedReservations()` makes that
    reservation missing a WARNING at 02, 07 and 09. Ignored members are
    parsed in one place, `ignoredParameters.js` (last segment, so
    `…placeSelections.accommodations` is not the reservation). The version
    check compares with `sameOsdmVersion()`: data file `3.8` = API `3.8.0`.
  - **Times to the second, deadlines by state, flags of refunded parts**
    (#786, 1.11.309, a 3.0.5 provider). A booking may be created in the same
    second as its offer (`checkBookingAfterOffer()`: at or after). A refund
    offer's `validUntil` is checked while PROPOSED only, like
    `confirmableUntil`. `refundable` / `exchangeable` of a REFUNDED or
    EXCHANGED part are not compared with the offer (`AFTER_SALE_DONE`). An
    answer without `offers` fails as "no offer" and quotes the provider
    (`providerReasons()`); the WarningCollection `{ warnings: [...] }` is
    OSDM's own shape, read by `envelopeWarnings()`.
  - **Each expiry sub-run sells again from a clean sale** (#658,
    OTST_V2.0.133). The queue sends the next sub-run to 01, which does not
    re-read the scenario (only `__loopback` does), so the previous booking id
    and seats stayed: the seat map was skipped and the booked seat resent.
    `clearSubRunSaleState()` (`SUBRUN_SALE_STATE` in `expiredFlow.js`) runs in
    both queue advances; a new per-sale variable goes in that list too. The
    continuation branch of `getScenarioData` is not where to do it: it never
    runs on that path. Not shown on the simulator: it has no seat map (501).
- **A check follows the specification of the version it reads, and an
  extensible list is never a FAIL** (#613, OTST_V2.0.107). A review of the
  collection against OSDM 3.8 found checks that failed conformant answers,
  checks that never ran, and two that could not fail. What it established:
  - **Most OSDM code lists are `x-extensible-enum` ("listed values are
    examples")**: PassengerType, FulfillmentSummaryStatus, service classes,
    and others. Grade them with `checkExtensibleCode()` (`osdmEnums.js`):
    FAIL only when the value is not text, WARNING when it is outside the list.
    A closed `enum` (FulfillmentStatus) is checked exactly. Read which one it
    is in the spec before writing the check.
  - **Spellings change between versions.** 3.5 (`json_validator/openapi3_0.json`)
    has `COMPANION_DOG`/`MOTORCYCLE`, 3.8 `ACCOMP_DOG`/`MOTOCYCLE`. An older
    "fix" renamed one into the other; both are listed now. Check both spec
    files before calling a value wrong.
  - **A script in the wrong place in a request file is silently dropped.**
    `11. GET Refund Offer.yml` had its after-response script under
    `http.headers` for months. `tests/unit/bruno-request-files.test.js` reads
    every request file with js-yaml and fails on that layout.
  - **The optional read-only requests are an exact-name set**,
    `OPTIONAL_READ_PROBES` in `auth.js`, as `CAPABILITY_PROBE_ENDPOINTS` is in
    the report. A 403 there does not stop the run (the #488 rule), and a 401
    still does. Add a new optional GET to that set and to the #488 classifier
    together.
  - **A refund is checked against what it covered.** `refunds.js` records the
    PROPOSED amounts per refund offer (`__refundProposed`), and the
    fulfillments a CONFIRMED offer held (`__refundedFulfillmentIds`). Step 14
    expects those REFUNDED and every other one unchanged.
    `__bookingFulfillmentIds` keeps the booking's own list:
    `validateFulfillments` rewrites `fulfillmentIds` each time it reads a
    booking's fulfilments. New env vars go in both reset lists
    (`opencollection.yml` and `scenarioParser.js`).
  - **Never read a member outside `test()`** in a title or a `const` before
    it: a missing optional member then throws and aborts the step before its
    routing. Read it inside the check, or guard it.
  - **`tests/unit/bruno-osdm38-checks.test.js` runs the real validators** with
    `tests/helpers/bruno-chai.js`, now extended with `equal`, `oneOf`,
    `property`, `at.least`/`at.most`, `true`/`false`. A chain it lacks throws
    inside the check and is recorded as a failure, so assert on the check
    you mean by name.
- **Limits are declared, then tested at the limit and one past it** (#699,
  1.11.264 / OTST_V2.0.146). `maxPassengers` in the Test Framework (Passenger
  Types); a catalogue entry with `limit` (`MAX_PASSENGERS`,
  `OVER_MAX_PASSENGERS`) cannot be copied without it, and its passenger list
  is resized at copy time (`resizedPassengers()` in `catalogueMatch.js`, a
  list of its own, never the shared one). `passengerLimitExpectRejection`
  (`library-bruno/passengerLimit.js`) accepts the refusal at 01 or 02: a
  provider may price any number and enforce its limit at the booking.
  `partialRefundPaxSelection: third` refunds the last third, rounded up; a
  refund of several passengers sends one RefundSpecification per fulfillment
  (`severalPassengersScope()`), and step 10 adds up every refund offer's
  amount and fee: it read the first offer only, which a provider answering
  one offer per fulfillment always failed.
- **After-sale refusals are probes sent from the step's own script** (#700,
  1.11.265 / OTST_V2.0.147, `library-bruno/afterSaleRefusals.js`), like the
  Idempotency-Key test: `refundAgainProbe` and `exchangeRefundedProbe` at 14
  once the refund is done (the REFUNDED fulfillments only), `confirmAgainProbe`
  at 06 (no Idempotency-Key; the same fulfillments or a 4xx pass, new ones or a
  5xx fail). A probe needs no request file and no routing, so the run filter
  cannot skip it (#652). A catalogue entry with `exchangeRefundedProbe` needs
  EXCHANGE_FULL declared (`salesFlowsOf`).
- **Names are compared after the update, and an empty passenger list is a
  probe** (#703, 1.11.266 / OTST_V2.0.148). `OTST_SALE_ACCENTED_LONG_NAMES`
  relies on 03/04's `sameOrAbsent` (a different name is a FAIL); the names the
  booking itself returns are not compared, on purpose (one more check in
  every scenario). `emptyPassengersExpectRejection` empties
  `anonymousPassengerSpecifications` in 01's before-request
  (`passengerLimit.js`). OSDM gives names no maximum length.
- **A scenario can name its own departure day, and the sales horizon is
  declared** (#704, 1.11.267 / OTST_V2.0.149). `departureDaysFromToday` goes
  through `scenarioTripDate()` (`scenarioParser.js`), on the UTC calendar,
  and replaces the lead time and the weekday. `departureExpectRejection`
  (`departureLimit.js`) ends the scenario at 01 whatever the answer; a 4xx and
  "no offer" both pass. `salesHorizonDays` in the Test Framework; catalogue
  `limit` `SALES_HORIZON` / `OVER_SALES_HORIZON` sets the day at copy time.
  A 4xx counts only when its reason is about the date (#721,
  `refusalReason()`): a refusal for another reason (an unknown filter, a
  malformed request) fails "the refusal is for the departure date".
  The simulator's horizon (`salesHorizon`, station `0000094` on `gamma`)
  covers that one stop place on purpose: its tests use fixed dates, and a
  horizon or past check everywhere would make them fail once those dates
  pass. Do the same for any new date rule there.
  **Today is the provider's** (#1625, 1.11.648 / OTST_V2.0.293, simulator
  0.87.0; maintainer 2026-12-17: absent = UTC). The Test Framework's
  `timeZone` (an IANA name; `public/js/provider-time-zone.js`, one rule for
  the editor, the three framework writers and the runner) reaches the run as
  `providerTimeZone`; `scenarioTripDate()` and `defaultTripDay()` count from
  `providerDayNow()` (`library-bruno/providerDay.js`, its rule pinned to the
  server's by `provider-time-zone.test.js`). The default trip date counted in
  the zone of the machine running Bruno until then. A zone that is not one is
  a WARNING once a run (`__providerZoneWarned`, in no reset list), and UTC.
  The simulator counts its horizon in `salesHorizon.timeZone` (absent = UTC;
  no shipped profile names one yet, so no answer moved); a reference takes it
  from the profile (`withProviderTimeZone()`). The checklist does not ask it
  yet. Every other date of a run is counted from one already chosen.
- **A passenger can be given an age on the day of travel** (#705, 1.11.268 /
  OTST_V2.0.150). `bornYearsBeforeTravel` (+ `bornDaysAfter`) becomes the date
  of birth in the parser (`passengerAges.js` `birthDateFor()`), counted from
  `__travelDay`, which both trip branches set. `expectedPassengerType` is
  checked on the chosen offer's `appliedPassengerTypes` at 01: none given is a
  WARNING (OSDM does not require it), another type a FAIL; a younger
  passenger not cheaper than the adult is a WARNING. The catalogue's
  `AGE_RANGES` entry takes CHILD and ADULT from `passengerAgeRanges` at copy
  time (`agedPassengers()` in `catalogueMatch.js`). Do not give such a
  passenger an `updateDateOfBirth`: step 03 would change the age it was
  priced at. The simulator's age bands (`ageTariffs`) cover station `0000093`
  only, like its sales horizon.
- **A through ticket is checked where the scenario says what it expects, on
  the members OSDM already has; its tags go back in the booking only when the
  scenario says so** (#1643 layer 1, OTST_V2.0.302). `throughTickets.js`, a
  module of its own. Three scenario fields say what is expected, each a list
  or its text ("a, b"); a sale that names none has the checks it had.
  `regulatoryConditions`: every admission of the offer chosen at 01, and
  every booked admission at 02, states each value; a value outside
  `RegulatoryCondition` of the run's version is a FAIL, the list being closed
  (`CIV`, `MD`, `EU_PRR`, and `CIT_AJC` from 3.8: `regulatoryConditionsOf()`
  in `osdmEnums.js`). `throughTicketTags`: every admission offered carries
  each; a tag that is not a non-empty text is a FAIL, one outside OSDM's
  listed values (`RESPLUS`) a WARNING, `ThroughTicketTag` being extensible.
  `coveredLegs`: the timed legs of the trip the offer covers, counted from 1,
  read from `tripCoverage.coveredLegIds` of the offer and of its admissions
  against the trip of the answer; with `requestedSections`, no leg covered
  lies outside the sections asked. A fourth, `sendThroughTicketTags`, sends
  the tags back: the tags of the offer chosen are kept under its offer id
  (`__throughTicketTags`, written by `keepOfferedTags()` alone; 01b keeps the
  inbound offer's), `requestsBuilder.js` adds them to that offer's selection
  (`OfferSelection.throughTicketTags`), and 02 holds
  `BookedOffer.appliedThroughTicketTags` to the tags sent, both ways. The
  run's copy of the data file takes that switch from the Test Framework; a
  scenario run without the server says it itself. A value the framework does
  not declare is the annotation `throughTicket:<VALUE>`, whose sentence is
  `notDeclaredWarning()`. A stop place of a leg is a `StopPlaceRef` object
  and a section's place may be its text: both are read through `refOf()`
  before `sameStopPlace()`. Checked at 01 and 02 only. Left out until OSDM
  decides: the stored booking and after-sales, the registration of a booking
  made elsewhere, and the tags per passenger of OSDM#1354.
- **What a real provider's catalogue run taught** (#709, 1.11.269 /
  OTST_V2.0.151). `passengerUpdate: false` in the Test Framework (Passenger
  Types; absent = yes) turns `patchPassengers` off in every catalogue copy:
  a provider without `PATCH …/passengers/{id}` stopped every copy at 03. It
  is handled by `changePassengerUpdate()`, one of the handlers a change tries
  first (`CHANGE_GROUPS`), like the age fields. A transfer or
  continuous leg is checked for its start and end, not a train
  (`otherLegOf()`). `PERSON` alone in `appliedPassengerTypes` is "no band
  stated" (WARNING) in `passengerAges.js`.
  **Since #809 (1.11.321) it holds in every run**: the run's copy turns
  `patchPassengers` off (`withoutUndeclaredPassengerUpdate()`,
  `utils/undeclaredSteps.js`, after the annotation that warns
  `passengerUpdate`); a provider without the route stopped every booking
  scenario at 03 and nothing after the booking was tested. Its twin
  `purchaserAfterBooking: false` (same section) refuses the catalogue's
  late-purchaser entry (`missingFor()`) and warns `bookingPurchaserMode:
  deferred`. **The invalid purchaser probe then goes in the booking**
  (#899, 1.11.369): the run's copy turns `invalid` into `invalid_at_booking`
  (`withPurchaserProbeAtBooking()`); step 02 sends the purchaser with one
  field wrong per pass, grades it, then books with the valid one
  (`library-bruno/purchaserAtBooking.js`). Its `__purchaserAtBookingProbe`
  stays set after 02's script: the `[OSCAR request]` check runs after it and
  reads it (resetting it there failed two checks on the simulator). Checklist
  A5.1 (`data.purchaser`) sets `purchaserAfterBooking` on import
  (`withPurchaserTiming()`); before, no one read it. **Only the main passenger** (#885, 1.11.361):
  `passengerUpdateScope: 'MAIN'` (absent = every one; ignored when
  `passengerUpdate` is false, `mainPassengerOnly()`) makes the run's copy and
  the catalogue copies set the scenario's `passengerUpdateScope` MAIN; a
  scenario naming ALL itself is warned `passengerUpdateScope`. Checklist A3.5
  stays a `data.*` tag: `frameworkFromChecklist()` reads it apart
  (`withPassengerUpdateScope()`), MAIN / NONE / ALL, no tick = unchanged.
  **A trip specification leg without an operator code is sent
  without `carriers`** (OSDM requires a `ref`; `[{}]` was refused as a whole
  request), with a failed check and an `[ERROR]` only then, so other runs
  keep their check counts; the simulator's specification trips name their
  provider's carrier (#1022). **One defect, one check** (#1019): the `[OSCAR request]`
  conformance check leaves that missing carrier out (`isDataGap()` in
  `osdmRequestSchema.js`) and passes, named "but for what the scenario's
  data lacks", when nothing else is wrong: it was counted a second time, as
  OSCAR's. A leg without train number gets its own data check ("names its
  train number"); OSDM's VehicleNumber is nullable, so the conformance check
  never saw `[null]`. **A provider answering another carrier is warned**
  (#1021, `library-bruno/specifiedCarriers.js`, from `validateTripsAndLegs()`):
  leg by leg against the trip the chosen offer covers, without case, only
  when both sides name carriers. The simulator answers its own carrier
  whatever is asked, so a scenario asking another's warns there.
