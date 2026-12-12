# OSCAR — project memory for Claude

Working notes for picking this project back up cold. See also `README.md`
(monorepo layout), `CONTRIBUTING.md`, and each user's persistent auto-memory
(PR workflow habits, cross-session project context) — this file is the
in-repo counterpart: technical state, not personal working style.

**Checkout warning (read this first).** If you were handed a working
directory that looks like a *flat* layout (`src/`, `public/`, `tests/` at
the repo root, no `Oscar_Server/`/`Bruno_Collection/` split), **stop** —
that's a stale, pre-migration checkout with git history **unrelated** to
this repo (`git merge-base HEAD origin/main` returns nothing). This
happened once already (2026-07-02): the fix was cloning a fresh copy of
`TOP-PHE/UIC_OSCAR-OSdm-Compliance-Automation-Runner` as a sibling
directory and working there instead. Check `ls` for the `Oscar_Server/` +
`Bruno_Collection/` split before doing anything else.

## 1. Purpose & scope

**OSCAR** (OSDM Conformance Automation Runner) is a multi-tenant platform that
runs [Bruno](https://www.usebruno.com/)-driven conformance test scenarios
against vendors' **OSDM** (Open Sale Distribution Model — the UIC rail-ticketing
interop API spec, versions 3.5.0–3.9.0 seen across vendors) implementations,
and turns the results into structured pass/fail reports a certifier can act on.

Each vendor/operator (SBB, CHAPS/ČD, Paxone, ÖBB, Bileto, Turnit, SNCF, Sqills…)
is a **company** (tenant): its own users, encrypted per-tester OSDM credentials,
a **Test Framework** (what OSDM capabilities it declares support for) and a
**datafile** (the actual test scenarios to run against it). A **Test Manager**
configures both; **testers** (`company_user`) run scenarios and read reports;
**certifiers** (`certification_user`) get a read-only view (unless the company
turns that off); an OSCAR **administrator** manages tenants, not test content.

## 2. Architecture decisions already made

- **Two halves in one repo.** `Oscar_Server/` is the Node.js control plane
  (auth, REST API, SQLite, run orchestration, the admin/tester web UI).
  `Bruno_Collection/` is the actual OSDM test content — `.bru` requests +
  `library-bruno/` (shared JS validators executed *inside* Bruno's sandbox).
  They version independently (see §4) but are released as tested-together
  pairs recorded in `compatibility.json`.
- **Stack:** Node 22+, built-in `node:sqlite` (no native compile step),
  **Express 5** (since 2026-09-05, #492 — see the migration bullet below),
  `@usebruno/cli` as the actual HTTP-execution engine (spawned as a child
  process by `worker/runner.js`). Vanilla JS + template-literal HTML on the
  frontend — no framework, event delegation keyed on `data-action`.
- **"Framework declares → scenario may exercise" golden rule (#218).** A Test
  Framework config declares supported capabilities (sales flows, transport
  modes, passenger types, seat-selection modes, ancillaries, offer criteria,
  fulfillment type/media — #448). Enforcement is **not unified** — two
  different mechanisms depending on the capability's shape:
  - boolean scenario flag vs. a `salesFlows` declaration → server-side
    `utils/frameworkGating.js` rule table → soft `[WARNING]`
    (`__featureNotDeclaredWarnings` annotated onto the served datafile, never
    a hard fail);
  - array-membership (e.g. fulfillment type/media) → client-side `fwFilter()`
    narrows the *available* picker options in the scenario editor to what's
    declared. One scenario-fulfillment editor (`buildFulfillmentSection`,
    shared `requestedFulfillmentOptionsList`) was deliberately left
    **unrestricted** since #436 (a stale filter was locking every new company
    to ETICKET/PDF_A4) — extending gating there is an open follow-up, see §6.
  - **Return models** (#619, 1.11.236) use both: `returnModels` in the
    framework, `scenarioReturnModel()` in `frameworkGating.js` and its twin in
    `scenarios.js` (keep them alike), and a picker that keeps a scenario's own
    undeclared model, marked, rather than changing it on display. A framework
    without the key is migrated from its scenarios on first read
    (`needsFrameworkMigration`); absent = no warning, `[]` = none declared.
  - **Partial refund scopes** (#713, 1.11.271): `partialRefundScopes`
    (`FULFILLMENT` / `LEG` / `PASSENGER`) under REFUND_PARTIAL. Absent = every
    scope. A rule's `scope` in `frameworkGating.js` is checked by
    `partialRefundScopeDeclared()`, and the catalogue's `missingFor()` says
    "partial refund by …". The page's `FW_PARTIAL_REFUND_SCOPES` is pinned to
    the rule table by `ui-scripts.test.js`.
  - **Offer request forms** (#748, 1.11.289): `offerRequestForms`
    (`SEARCH` / `SPECIFICATION` / `TRIP_IDS`). Absent = every trip form (the
    non-trip forms of #1258 only when listed). A
    scenario's form is `offerRequestFormOf()`: trip ids when it arms them, else
    its trip's type; it needs the datafile, so the warning
    (`offerRequestBy:<form>`) is added in `annotateDatafile()`, not in
    `scenarioWarnings()`. The catalogue gives a one-way search without the
    train filter one variant per declared form, in the order SEARCH,
    `<code>_SPEC`, `<code>_TRIPID` (#759, 1.11.294): the first declared form
    replaces the entry in place (`tripAs`), the others are twins
    (`variantOf`) right after it. `catalogueFor()` makes the entries,
    `withOfferRequestForms()` (`catalogueMatch.js`) the scenarios: a
    specification rides a one-leg trip of its own, a trip-id copy keeps the
    search trip and arms `offersByTripIds` (#602). All 29 convertible sources
    pass on the simulator by trip id. A
    specification names the train number and carrier (`DatedJourney` requires
    both), so a simulator search trip, which has neither, cannot be converted
    as it is: the copy fills the leg from the Test Data train. To run the
    converted scenarios on the simulator, give the legs a number (the check
    used `vehicleNumber: '1001'`). The exchange's offer request
    (`requestExchangeOffersBody()`) follows `TripType` since then; it sent a
    null `tripSearchCriteria` for a specification.
  - **Offers without a trip** (#1258, 1.11.522 / OTST_V2.0.258, simulator
    0.67.0). A trip requirement of `tripType: "NON_TRIP"` holds `nonTrip`
    { by PLACES | ZONES, places, placeLookup, zones [{ id, carrier }],
    validFrom }; the request sends `nonTripSearchCriteria` and no trip member.
    Places are **StopPlaceRef only** (maintainer: of all Place subclasses);
    no places + `placeLookup` = `POST /places` (type STOP) from 01's
    before-request, the first two StopPlaces; ZONES with none = the first
    zone of `GET /zones`, id and carrier as given (`getOsdm()` in
    `osdmPost.js`). `library-bruno/nonTrip.js`: checks at 01 (no trip, no
    tripCoverage, a regional validity per admission: `regionalValidities`
    from 3.7, the single `regionalValidity` in 3.6, deprecated-only a
    WARNING; summary and "names what was asked" WARNINGs) and of the booking
    inside `postCreateBookingResponse()` (02, 05, 07). `isNonTripSale()`
    skips `validateTripsAndLegs()` and the #251 tripCoverage warning; no other
    trip check fired on the simulator. Forms `NON_TRIP_PLACES` /
    `NON_TRIP_ZONES` (`offerRequestFormOf()` reads the trip first:
    `NON_TRIP_REQUEST_FORMS`), **declared only when listed**: no list = the
    trip forms (`offerRequestFormDeclared()`, the page's twin pinned to it;
    the first click on a pill starts from the trip forms); **the catalogue converts a search into trip
    forms only** (`TRIP_REQUEST_FORMS` in `catalogueFor()`). Capabilities
    `offers.nonTripPlaces` / `offers.nonTripZones`. A non-trip trip gets no
    Test Data train (`hasTrain`, page `trainsFromDatafile`), no train
    suggestion and is copied as it is (`tripSummary().nonTrip`,
    `mappedTrip()`). The checklist does not ask yet: the simulator references
    add both forms from the profile's `nonTrip` (`withNonTripForms()`).
    Simulator: every profile's `nonTrip` (stop places 0000040–42, zones
    SIM-CITY / SIM-NORTH, wrong variant from 0000042); `GET /zones` answering
    200 added 9 checks to every scenario, so every catalogue `checks` moved
    (with the 2 of #991's "sum of the pre-booked parts" at 02 and 05, never
    counted until then). **The replay runs in chunks** on a busy Windows PC:
    Claude Code stops background work when memory runs short, and `record`
    writes nothing until its end; code lists made by Python there end in
    `\r`, which matches no scenario (`Recorded 0`).
    **What is sold without a trip** (#1266 part 1, 1.11.526 / OTST_V2.0.259,
    simulator 0.68.0; maintainer: they replace the trip tariffs, and a tag
    asked is a probe). `nonTrip.products` in every profile: a single ride
    (`ADMISSION_POINT2POINT`), a day pass (`ADMISSION_PASS`, zones only), a
    ten-ride card (`ADMISSION_MULTI_RIDE`), type = tag, each with its
    flexibility and validity, also in `GET /products`. Without a trip
    `selectProducts(…, { nonTrip: true })` sells the tags the answer's offers
    hold; **a trip request keeps its three fixed tags** (a pass asked for a
    trip stays ignored: `SIM_WRONG_OFFER_PROBE_PRODUCT_TAG_PASS_38`). Wrong
    variants by first stop place (`nonTrip.variants`, `applyVariants()`):
    0000043 trip coverage (fails), 0000044 other stop places, `SIM-SOUTH`
    other carrier (both WARNING only, `WARNING_ONLY` by the check's words).
    Catalogue: a tag asked needs its declaration when the framework lists
    tags (`productTagsMissing()`), a product selection OSDM 3.7
    (`requestVersionOf()`), a code selected is provider value `productCode`
    (left out of a copy). The references add the profile's non-trip tags
    (`withNonTripForms()`).
    **Part 2, refund and exchange** (1.11.529 / OTST_V2.0.260; maintainer:
    after-sale first, then lost tickets/cards, NUTS, #227, fares last; other
    places stay out, as in #1258). The refund needed nothing. The exchange
    sends `nonTripSearchCriteria` (`exchangeTripAndCriteria()`: the sale's
    *sent* criteria from `OfferCollectionRequest`, so after its lookups, then
    `exchangeNonTrip` { validFrom, criteria } from `prepareNonTripExchange()`:
    `dateOffsetDays` moves validFrom, another NON_TRIP trip gives its own
    places or zones unless left to a lookup). A trip and a non-trip are never
    mixed (WARNING). 10 runs "Non-trip exchange offers: …", 13/15 "Exchanged
    parts (…): non-trip booking …"; no `__exchangeTripAsked` is set, so the
    #959 trip checks stay off.
    **Lost tickets and cards** (1.11.532 / OTST_V2.0.261, simulator 0.70.0;
    OSDM's after-sales page: a non-trip offer tagged TICKET_LOST /
    CARD_LOST, physical only, the provider asks for the lost item's data, a
    fee may come; maintainer: an admission replacing the item plus a fee, the
    card given at booking, known in the HF scenario, unknown in an NHF one;
    TICKET_LOST asks name + date of birth; an offer asking nothing is a
    WARNING; electronic / anonymous refusal later). Simulator
    `nonTrip.replacements` (every profile, `replacements.js`): asked such a
    tag, the replacement only (admission priced 0, `requestedInformation`,
    `Offer.fees`); the booking checks the holder or `cards[].number` (400
    `LOST_*_NOT_FOUND`); fees are not in `partsOf()` (FeeStatus has no
    RELEASED) but in `pricedPartsOf()`. A product built with `productTags`
    keeps its tag (`tagOf()`). Collection `lostItems.js`: 01 checks the
    chosen offer asks for the data, 02 puts scenario `lostCard` in the first
    passenger's cards (`withLostCard()`, also counted at 01's
    `requestedInformation`), `lostCardExpectRejection` graded at 02.
    `requestedInformation` reads `cards.number` as `lostCard` (never
    auto-fed; unmet = WARNING) through lists (`isSetAlong()`). Capability
    `sale.replacement`; provider values `lostCard` (left out of a copy, the
    probe's made-up card kept) and `lostTicketHolder`; references declare
    both tags.
    **NUTS codes** (1.11.535 / OTST_V2.0.262, simulator 0.71.0; maintainer:
    through the zones, made-up codes, a validity naming none asked a
    WARNING, an unknown code an NHF, named else from `GET /zones`). Form
    `NON_TRIP_NUTS` (`by: NUTS`, `nonTrip.nutsCodes`, 1–10 of
    `/^[A-Z]{2}[A-Z0-9]{0,3}$/`), capability `offers.nonTripNuts`. None
    named = the first zone of `GET /zones` listing `nutsCodes`
    (`lookUpNutsCodes()`); `namesWhere()` is "a requirement names where"
    for the exchange too. `Zone.nutsCode` of a validity is checked
    (WARNING). `nutsCodeExpectRejection` at 01, before the departure
    probe (`checkUnknownNutsRefused()`); provider value `nutsCodes` only
    when named and not a probe. Simulator: SIM-CITY `XS111`, SIM-NORTH
    `XS112` (its 0000042 is a wrong variant: use XS111), each admission a
    Zone naming the code, an unknown code 400 pointing at it. The
    reference adds the form only for a profile whose zones name codes.
    **Sold by product tag** (#1436, 1.11.586 / OTST_V2.0.271, simulator
    0.74.0; maintainer 2026-11-24). Every simulator provider answers
    `GET /product-tags` (`productTags.js`: groups WITHOUT_TRIP, REPLACEMENT,
    WITH_TRIP from the profile) and `GET /products` names each product's tag.
    **OSDM 3.6.0's `ProductTagsResponse` requires two members it does not
    declare** (`additionalProperties: false`): alpha answers as 3.7, and the
    simulator's conformance helper excuses that exact issue only
    (`KNOWN_SPEC_DEFECTS`, `tests/osdm-conformance.js`). A sale asking a
    product type by its tag (`productTagsAsked()`, `products.js`;
    `SEARCH_ONLY_TAGS` TICKET_LOST / CARD_LOST / SPLIT_RESERVATION left out,
    pinned to `capabilities.js`) chooses an offer of the tag
    (`offersOfTagAsked()` in `offers.js`), and 07 fails a booking holding no
    product of it (`checkBookingTag()`; a WARNING when the booked products
    name neither a type nor a tag). Capability `sale.products`. The system
    requests run in every scenario: every catalogue `checks` moved (+11).
    **Fares without a trip** (#1444, 1.11.588 / OTST_V2.0.273, simulator
    0.76.0): osdm.io says online fares are "always part of an offer for a
    specified trip"; the maintainer asked the OSDM architect. Until he
    answers: a probe, `nonTripFaresExpectRejection` (`checkNonTripFaresRefused()`,
    `nonTrip.js`, after the unknown NUTS probe at 01): a refusal is graded
    as a Problem, no fare passes, fares given are a WARNING (`holdsFares()`:
    `fares` or a FARE_MODE reservation). The simulator refuses any FARE_*
    part without a trip (400 `FARE_WITHOUT_TRIP_NOT_SUPPORTED`). Capability
    `fares.offers`, an expected refusal. The simulator scenario follows the
    fare naming rule (`SIM_NHF_FARE_NONTRIP_1ADT_38`, which
    `distribution-modes.test.js` reads as FARE), the catalogue entry the
    non-trip one (`NHF_NONTRIP_FARES_1ADT`, which the forms tests read).
    **Fares sold without a trip** (#1449, 1.11.589 / OTST_V2.0.274,
    simulator 0.77.0), after the OSDM architect's answer (2026-11-25:
    implicitly trip-related, theoretically sold by stop places, zones and
    NUTS regions, the distributor linking its trip to the provider's zones).
    Framework `fares.nonTrip` (`nonTripFaresDeclared()`; the catalogue's
    `fareRequirementsOf(…, { nonTrip })`: `nonTrip` needs it,
    #1444's probe `nonTripRefused` needs it absent); the checklist does not
    ask it: `withNonTripForms()` sets it from a profile's `nonTrip.fares`, and
    `runListFor(…, framework)` leaves the probe out of such a reference.
    `nonTrip.zoneOf` (ZONES / NUTS, zones or codes left empty): 01 asks the
    zone of `GET /zones` holding that stop place (`zoneOfCheck()`, none =
    FAIL + stop), provider value `zoneOf`. A non-trip fare offer gets O1–O20
    (no O8, no section warning) and `nonTripFares.js` O21 trips, O22 trip
    coverage (FAIL, so the sale's decision), O23 validity names what was
    asked (`validityMissing()`, shared with the admissions; WARNING); B7 at
    02/05/07. Capability `fares.nonTrip` (`traits.nonTripFare` proves it at
    the sale's step; declared by `fare:nonTrip`). Simulator
    (`nonTripFares.js`, every profile): `FARE_ZONE` / `FARE_POINT2POINT`,
    tags of its own in `GET /product-tags` (group `FARES_WITHOUT_TRIP`) and
    `GET /products` (not in the framework's product tags), `SEPARATE_TICKET`,
    dated by validFrom's own day; FARE_ADMISSION only (else
    `OFFER_NO_RESULTS`); a profile without `nonTrip.fares` still refuses.
    #1266 is done but for what the maintainer left for later (a lost
    electronic or anonymous ticket refused; other Place kinds).
    **To regenerate *Checks by scenario* from a partial change**, record the
    scenarios it names in chunks and merge the recordings (the
    simulator's `replay.js record` keeps only its last call).
  - **A booking without an offer asked first** (#1524, 1.11.607 /
    OTST_V2.0.277, simulator 0.79.0): the OSDM proposal OSDM#1621 ("Direct
    Booking"), **in no OSDM version yet** (no PR on `master` on 2026-12-01).
    Draft `POST /bookings` member `offerSpecifications` [{ productId,
    tripSpecification | nonTripSearchCriteria, passengerRefs, price,
    catalogueVersion }]; a scenario's `directBooking` { productId, price,
    catalogueVersion } (read when complete only: `directBookingOf()` on both
    sides, pinned), probe `directBookingExpectRejection` `price` /
    `catalogueVersion`. **01 loads the scenario, then skips itself**
    (`prepareDirectBooking()` takes the built request's trip specification
    or non-trip criteria); **Bruno still runs a skipped request's own
    before-request**, so the run filter skips 01b, 01c, 01d and the parameter
    check, and their scripts return at once (a stray return warning showed
    it). 02 holds the booking to the specification (FAIL), then the booked
    offer stands for the offer (`offerOfBooking()`). `osdmRequestSchema.js`
    `PROPOSALS`: the body is checked without the member, `offers` optional,
    the member's OSDM parts against OSDM's schemas. Framework `directBooking`
    [TRIP, NON_TRIP], declared only when listed; it replaces the offer
    request form in gating (`requestFormWarnings()`) and coverage
    (`directBooking:<FORM>`); capability `sale.direct`. Simulator: every
    profile holds `directBooking`, only `osdmDevelopment` (`zeta`) answers;
    the offer is made by `buildOfferCollection()` and booked as any. The
    five scenarios are `zeta`'s own (`isOwnScenario()`, no `_38`, no copy).
    In our code `#1524` is ours, `OSDM#1621` OSDM's: a bare `#1621` would
    read as one of ours.
    **Fares and a sale already paid** (#1528, 1.11.608 / OTST_V2.0.278,
    simulator 0.80.0). Fares are **OSCAR's reading** of the proposal (it names
    a product only), put to its authors: `directBooking.fares` [{ fareRef,
    price }] (one per passenger, the price their total when left out, the
    catalogue version the fare delivery's id) → `fareSpecifications` [{
    fareRef, section, passengerRefs (one), price }] with the trip
    specification (`fareSpecificationOf()`; the section the first requested
    one, else the trip's ends). 02 holds the booking to them
    (`fareSpecificationChecks()`: no link from a booked fare to its fareRef in
    OSDM, so price, passenger and section stand for it), sets `__fareSale`,
    and the sale goes the fare sale's way. **Flow 1** (a sale paid elsewhere):
    `directBooking.usedPaymentMethods` → `usedPaymentMethods` beside the
    specifications (`PROPOSALS[].besides` in the request check); 02 checks
    confirmed + issued (FAIL) + `Booking.paymentMethods` kept (WARNING),
    then `routeSoldBooking()` keeps the booking's fulfilments as the
    confirmation's and goes to 06b / 07: **no 06 is sent**;
    `checkDirectBooking()` answers `'routed'`. Framework forms `FARE` and
    `SOLD` (`SOLD` comes with any other: `directBookingFormsOf()`;
    `requirements.directBooking` is a list now). A direct sale of fares is
    `sale.direct`, not `fares.offers`. Simulator: `fareRef` =
    `<accountingId>-<travelClass>-<cluster>` (`fareRefOf()`), profile
    `directBooking.fareDeliveryId`; `zeta`'s fare on trip 58 is the same on
    any day (the data file test computes it, as for the products).
    **An urban network** (#1539, 1.11.612 / OTST_V2.0.280, simulator
    0.81.0): every profile holds the same `network`
    (`src/osdm/network.js`), five stop places of IDFM's stop register
    (Licence Ouverte v2.0: cite the source and date wherever its data is
    used), `urn:x_idfm:zdc:<id>` an interchange, `urn:x_idfm:zda:<id>` one
    mode's stop place, the 2026 tariff under the simulator's own codes
    (`SIM_IDF_*`, never IDFM's product names). The stop places asked choose
    the product (mode, airport); each product not sold has its reason
    (`notOffered`), which `productOffer()` gives in
    `DIRECT_BOOKING_NOT_OFFERED`. Probe `product`
    (`directBookingExpectRejection`): a product not sold there or then, the
    refusal saying why (`PRODUCT_REASON` words) or pointing at what was
    named. Ten `SIM_*_IDF_*_312` scenarios on trips 59–64; passenger types
    YOUNG_CHILD / CHILD / ADULT as gamma's age bands. A request naming the
    network's places with the provider's own is refused. It moved no other
    scenario's checks (the 243 of *Checks by scenario* replayed alike).
  - **Place selection flows** (#766, PR 1 = 1.11.297): `placeSelectionFlows`
    (OSDM `PlaceSelectionFlow`: `AUTOMATIC_PLACE_SELECTION`, `…_PREFERENCES`,
    `…_NEARBY`, `MANUAL_PLACE_SELECTION_WITHOUT_FEE`, `…_WITH_FEE`). Absent =
    every flow. A scenario's flow is its own `placeSelectionFlow`, else its
    place fields: `placeSelectionMode` = a named place, COUCHETTE/BERTH or
    `reservationBookingForm` PLACE_SELECTION = automatic, otherwise none.
    `placeSelectionFlowOf()` (server) and `flowOfScenario()`
    (`library-bruno/placeSelection.js`) must stay alike: a test runs both
    over every simulator scenario. Warning `placeSelectionBy:<flow>`;
    catalogue `missingFor()` "place selection …". Step 01 logs what the offer
    lists (`supportedPlaceSelectionFlows`, `availablePlacePreferences`), a
    WARNING only for another flow or no reservation part. PRs 3–5 send the
    other choices (named seat and compartment with or without fee, nearby,
    after the booking); the plan and grading are in #766.
    **PR 2 (1.11.298): seat preferences.** `placePreferences` (PlaceProperty
    codes, a list or "WINDOW, POWER") implies the AUTOMATIC flow and, with no
    form named, `reservationBookingForm` PLACE_SELECTION. Step 01 keeps those
    the offer lists (`choosePreferences()`; the others are a WARNING, none
    listed at all = all sent); in the PREFERENCES flow 02's before-request asks
    `GET /availabilities/preferences` once per offer (`askPlacePreferences()`,
    checks recorded by 02's after-response, as #602 does); the builder puts
    them in `placeSelections[].accommodations[].placeProperties`
    (`withSeatPreferences()` → `withPreferences()`); 07 warns when a booked
    place does not name one (`checkPreferencesGiven()`). **OSDM 3.8's
    `ReservationOfferPart.availablePlacePreferences` is a list** of
    AvailablePlacePreferences; PR 1 read it as one object, `preferenceSetsOf()`
    reads both. The simulator offers preferences on trips from `0000092` only
    (`placePreferences` in the profile, `TABLE` sold out; variant
    `ignores-place-preferences`), so no other scenario's answer changed. The
    OSDM code lists (osdm.io) were not reachable: the codes are the spec's
    examples. A catalogue entry with preferences needs `providerValues`
    `placePreferences`.
    **PR 3 (1.11.299): a named place or compartment.** A scenario whose own
    `placeSelectionFlow` is MANUAL_… (and no older `placeSelectionMode`) gets
    `namedPlaceKind` (PLACE / COMPARTMENT) from the parser; 02's before-request
    asks `POST /availabilities/vehicle-place-map` once per offer
    (`askNamedPlaces()`), `library-bruno/namedPlaces.js` (pure) chooses FREE
    seats (fee seats first in the fee flow) or a selectable compartment, the
    builder adds them (`withNamedPlaces()`), and 07 fails a place not given or
    a price that is not the offer's plus the fees (`checkNamedPlacesBooked()`).
    `validatePartPrices()` accepts offer price + fee for those reservations.
    `sendAvailabilityRequest()` takes a POST body (named `payload`: a local
    `body` shadowed it once, and every map request went out as HTTP 0).
    Simulator: `placeMap` from `0000091`, coach 7. In the same PR, from two
    real providers' runs: **`console.log` in a request file never reaches the
    HTML report** (only `validationLogger` does; a test refuses a tagged
    `console.log` now); an empty booked `appliedPassengerTypes` is a WARNING;
    a booking refused with seat preferences is sent once more without them
    (`bookingWithoutPreferences()`), to tell a refused preference (FAIL if the
    offer listed it, else WARNING) from a refused reservation.
    **PR 4 (1.11.300): near a given place.** Flow NEARBY plus
    `referencePlace` "coach/place" → env `nearbyReference`; 02 asks
    `GET /availabilities/nearby` per reservation (`askNearbyPlace()`, checks
    recorded with the others by `recordPlacePreferenceChecks()`), the builder
    adds `referencePlace` to every selection naming no place
    (`withReferencePlace()`), 07 runs `checkNearPlaceGiven()`: another coach a
    WARNING (`level: 'warn'`, logged), the reference itself a FAIL. "Near" =
    same coach, OSDM gives no distance. The catalogue's needs carry
    `providerValues` `referencePlace`, and the copy lists it to complete
    (the simulator's `7/15` means nothing elsewhere).
    **PR 5 (1.11.301): the same choices after the booking.** With
    `reservationBookingForm` ADD_LATER, 09's before-request calls
    `askPlacesAfterBooking()`: the three asks of 02 with
    `placeChoiceContext(true)` (contextType BOOKING, contextId the booking,
    ids = `reservationAddLaterSelections`, guard key `BOOKING:<id>`), then
    `laterPlaceSelections()` (`requestsBuilder.js`) applies preferences, named
    places and reference place; named choices are merged with the booking's.
    09's after-response records their checks first. `placeChoiceAfterBooking()`
    silences 02's "nothing placed" warnings when the choice comes later. The
    simulator resolves a BOOKING context to the offer that holds the
    reservation (`offerInContext()` in `app.js`); trips 17/18 are EuroCity
    (optional reservation) from the map and preference stop places.
    **The reference place from a first booking (#776, 1.11.304).** A coach
    and place belong to one train: `referencePlace` empty or `AUTO`
    (`isAutoReference()`, env `nearbyReferenceAuto`) makes
    `askNearbyPlace()` call `makeReferenceBooking()` first. It re-sends 01's
    offer request for the first passenger alone, books the offer standing
    for the chosen one (`referenceOffer()` = `matchingOffer()` among offers
    holding a reservation), and sets `nearbyReference` from the place given.
    It runs once per sale (`__referenceBookingTried`), before 02, or before
    09 with ADD_LATER. `releaseReferenceBooking()` sends `DELETE
    /bookings/{id}` at the top of 02's and 09's after-response, so A's place
    is taken while the provider places the others. Failures are WARNINGs and
    the sale goes on without a reference. The catalogue's needs leave out
    `referencePlace` for `AUTO`. Simulator 0.30.0: DELETE of an unconfirmed
    booking; on a map train, an automatic place is a free saloon seat of
    coach 7 (a reference place must be on the map there).
  - **Offer search options** (#780, PR 1 = 1.11.306): `offerSearchOptions`
    (`offerModes`, `requestedOfferParts`, `travelClasses`,
    `serviceClassTypes`), each absent = every value. Not the old
    `offerCriteria` members: no page ever showed them, so their stored
    defaults (SECOND, STANDARD…) are not declarations; only
    `offerCriteria.flexibilities` is. Warning `offerOption:<key>=<value>`
    from `annotateDatafile()`, the criteria read as the collection does
    (`scenarioOfferCriteria()`: own, else the list entry's first). After 01,
    `checkOfferSearchCriteria()` (`offerCriteria.js`) says whether the offers
    keep to each option sent: never a failure (OSDM: classes may differ),
    WARNING when no offer does, INFO when some do not; one more WARNING
    lists the parameters no offer or trip kept to that the answer does not
    name as not taken (`unsaidCheck()`, each check's `parameter` / `said`,
    #1035; a warning in a probe too). The page's
    `FW_OFFER_SEARCH_OPTIONS` is pinned to `OFFER_SEARCH_OPTIONS`.
    **PR 2 (1.11.307): probes.** `offerSearchProbe` on: those checks are tests
    (failed when no offer keeps to the option or it is ignored) and the
    scenario ends after 01. Catalogue entry `OTST_OFFER_OPTION_PROBE`
    (`probe: OFFER_OPTIONS`) becomes `OTST_OFFER_<OPTION>_<VALUE>` per value
    *explicitly* listed (`declaredOptionValues()`; "every value" probes
    nothing), copied by `withOfferOptions()`. Simulator 0.31.0: gamma keeps
    to `serviceClassTypes` (HIGH = first, STANDARD = second), flags offer
    parts without ADMISSION as ignored, and ignores the criteria from
    `0000090`.
    **PR 3 (1.11.308): random combinations.** `offerCombinations: { count,
    seed }` (1–20, 32-bit); entry `OTST_OFFER_OPTION_COMBINATIONS` becomes
    `OTST_OFFER_COMBO_<n>` (`optionsOf`), drawn when the catalogue is read
    by `drawCombinations()` (`utils/offerCombinations.js`, mulberry32): the
    same seed, the same combinations. Two or more options, one value each,
    never travel and service class together (`group`). A new seed comes from
    `crypto.getRandomValues`, never `Math.random`.
    **PR A of the rest (1.11.356): product tags and selections.**
    `offerSearchOptions.productTags` (OSDM's 13 ProductTag values) and
    `productSelections` (`PRODUCT_CODE` / `PRODUCT_TAG`: an option's
    `valuesOf` reads a scenario's entries as their forms). After 01, one
    check per selection (`selectionChecks()` in `offerCriteria.js`). Probes
    `OTST_OFFER_PRODUCT_TAG_<TAG>` for the tags a trip can hold; tags have
    `combine: false`, so a seed draws the same combinations as before.
    Simulator 0.39.0 (`productSelection.js`): tags by product type, written
    only in answers to such a request; nothing sold for what was asked =
    the usual offers + PARAMETER_NOT_SUPPORTED. `requiresPlaceSelection` is
    not OSDM (#766 covers it).
    **PR B (1.11.357): trip search parameters.** `tripSearchParameters` in
    the framework (`utils/tripSearchParameters.js`: ARRIVAL_TIME, VIAS,
    NOT_VIAS, TRANSFER_LIMIT, NUMBER_OF_RESULTS, IGNORE_REALTIME_DATA,
    TRAIN_FILTER), read from a SEARCH trip's `trip.searchCriteria`. Warning
    `tripParameter:<NAME>`; requirement `tripSearchParameters` and
    `missingFor()` "trip search by …". After 01 `checkTripParameters()`
    (`library-bruno/tripParameters.js`, from `offerTripSearchCriteria`)
    checks transfers, vias, not-vias and the number of trips, graded like the
    options. Probe `OTST_TRIP_TRANSFER_LIMIT_0`. Simulator 0.40.0: a via makes
    a two-leg trip. **An arrival-time search is checked too** (#1037,
    OTST_V2.0.236): the trips arrive at or before `arrivalTime`, the stop's
    local time read in the offset of the trip's own arrival (`arrivesBy()`;
    an arrival without offset is not counted against). Real-time data stays
    unchecked and without a scenario (maintainer: a simulator has none).
    **The simulator alpha checklist sits just under the AI
    context's 20k characters** (`contextOf()`, #827): a longer `fw.*`
    comment there cuts service sheets and fails `ai-checklist.test.js`
    (`cut`).
    **PR C (1.11.358): the undeclared option probe.** Catalogue entry
    `OTST_OFFER_OPTION_NOT_DECLARED` (`probe` `OFFER_OPTION_NOT_DECLARED`,
    `undeclaredOptionValue()`: the first value an explicit list leaves out,
    never the offer mode) becomes itself with `optionOf` + `notDeclared`;
    `withOfferOptions()` arms `offerOptionExpectRejection` instead of
    `offerSearchProbe`. Step 01 grades it before the status check
    (`checkUndeclaredOption()`, `library-bruno/optionNotDeclared.js`) as the
    currency probe: refusal / none / ignored pass, kept FAIL, silent WARNING.
    An armed scenario gets no `offerOption:` warning. #780 is done.
    **Offer request options (#227, PR 1 = 1.11.392 / OTST_V2.0.221,
    simulator 0.54.0):** `offerOptionDiscovery` on a scenario makes step 01
    a discovery (`library-bruno/offerOptions.js`). 01's before-request keeps
    the whole request in `__offerOptionFull` and sends the mandatory parameters
    only (`mandatoryRequest()`: passengers' externalRef + type, the trip):
    the one check, which fails on a refusal or no offer. The after-response
    (`runOptionDiscovery()`, before the other probes) sends from the script
    (`osdmPost.js`, shared with the per-fulfillment refund) each option
    alone, `drawCombinations()` of those found supported (mulberry32, seed
    `offerOptionSeed` else `seedOf(code)`) and all at once, within
    `offerOptionMaxRequests` (`budgetOf()`, 30, 3–200; `plan()` keeps 3 for
    combinations), logs `reportLines()`, keeps `__offerOptionReport` and
    ends the scenario. Options are `OPTIONS`, kept only when their member is
    in the version's generated request schema (`memberIn()`); trip-search
    ones only for a SEARCH trip; `conflicts` keeps age / date of birth and
    travel / service class apart. Values: `offerOptionValues` (by option
    key), else the scenario's, else an OSDM default, else for provider codes
    (cards, corporate / promotion codes, products) a made-up one (`invalid`,
    `offerOptionInvalidValues: skip` = not tested). `classify()`: status,
    then honoured / accepted (no check possible) / ignored said or silent /
    no offer said or silent / invalid said or silent; a single top-level
    Problem counts as the answer's problem. Simulator: from `0000078`
    (`requestOptions` in every profile, `src/osdm/requestOptions.js`) each
    class is shown; elsewhere those members change nothing.
    **PR 2 (1.11.393 / OTST_V2.0.222): the Test Framework's part.**
    `utils/offerOptionDiscovery.js` (pure): framework
    `offerOptionDiscovery: { maxRequests, invalidValues }` and the provider's
    `corporateCodes` [{ code, issuer }] / `promotionCodes` [{ code }]
    (`offerOptionDiscoveryProblem()`, a 400 at the three writers after the
    fare check; a code holding `{{` is refused: the run's copy carries it).
    `withOfferOptionDeclarations()` (last of `withFrameworkWarnings()`'s
    chain) gives each discovery scenario the ceiling and choice (its own
    win), `offerOptionValues` from `declarationsOf()` (first declared card,
    product, currency, flexibility, tag, class, codes) and
    `__offerOptionDeclared` { key: true|false }, explicit declarations only
    (an absent list is "every value" and names nothing). The parser's
    `offerOptionDeclared`; `compareWithDeclarations()` (`offerOptions.js`):
    a declared option refused, ignored or without offer is a failed check
    `🧭 Offer request option <key> — declared…` (so a #735 draft), a
    supported one declared unsupported an INFO line. **A scenario's own
    `offerOptionDeclared`** is laid over the framework's, key by key
    (`declaredOptionsOf()`, #991): `SIM_WRONG_OFFER_OPTION_DECLARED_IGNORED_*`
    declares four options the simulator does not take, and fails three:
    **a declared flexibility answered in another flexibility, said or not,
    is a WARNING only** (#1035, maintainer 2026-10-28: the provider offers
    what it has; `WARN_WHEN_IGNORED`, `warned` of `compareWithDeclarations()`).
    A refusal, an error or no offer for it still fails.
    Editor: under the
    tariff section (`fwOfferOptionsHtml()`, `changeOfferOptionDiscovery()`
    in the change's list, `CHANGE_GROUPS`; the code lists are `FW_LISTS` `corporate` /
    `promotion`).
    **PR 3 (1.11.394): checklist and Report Builder.** Template V01.07:
    A2.5 `fw.offerOptionDiscovery.maxRequests`, P1.19 / P1.20 the
    `data.corporateCode.<n>.code|issuer` / `data.promotionCode.<n>.code`
    tables, P1.21 `fw.offerOptionDiscovery.invalidValues` (random / skip);
    `withOfferOptionChecklist()` drops what the writers would refuse (a
    ceiling outside 3–200, a code over 60 characters or holding `{{`). The
    simulators declare promotion code `SIM-PROMO-10`, no corporate code. The
    scenario's requests are not in Bruno's results, so **the report reaches
    the server through its log**: the runner files a tagged line holding 🧭
    under `run_events.category = 'offer_options'`, and
    `utils/offerOptionReport.js` `reportOf()` reads `reportLines()`' text
    back (`offer-option-report.test.js` runs the collection's own
    `reportLines()` over 300 drawn reports: change both or neither).
    `POST /v1/reports/configured` answers `offer_options` (run, scenario,
    counts, report); the page's *Offer Request Options* card and the CSV's
    section show it. Runs from before 1.11.394 have no such lines.
    **In the coverage by capability** (#995, 1.11.416 / OTST_V2.0.230):
    `byCapability.offerOptions` (`utils/offerOptionCoverage.js`, pure) holds one
    entry per latest run of a scenario with `offerOptionDiscovery` on, in the
    reader's view of the data file, read with
    `api/helpers/offerOptionReports.js` (moved out of `reports.js`, shared).
    Each parameter's result is in words (`RESULT_TEXT`, pinned to the page's
    `OFFER_OPTION_RESULTS`). Each combination's `state` is answered / no-offer
    / refused / not-sent. A one-line summary goes on the
    `offers.requestOptions` row (`withOfferOptions()`). The page section, the
    Markdown and the workbook sheet *Offer request parameters* (only when an
    entry exists) state it all. **A refused combination is a point**
    (maintainer, 2026-10-27): the collection fails a check per combination
    (and for every option at once) answered 4xx/5xx (`refusedCombinations()`,
    `offerOptions.js`). No offer is only stated; a request not sent
    (status 0) is neither. Undeclared parameters stay information only.
    **Without a trip** (#1437, 1.11.587 / OTST_V2.0.272, simulator 0.75.0;
    maintainer 2026-11-24): `tripFormOf()` is `NON_TRIP` for a request with
    `nonTripSearchCriteria`; phase 1 keeps its "where" only (places, zones or
    NUTS codes, `nonTripWhere()`): **`validFrom` is an option**
    (`nonTripSearchCriteria.validFrom`, `where.nonTripOnly`: never offered
    for a trip), honoured when the admissions start then or later. The
    options of a trip (`tripOnly`: `inboundDate`, `requestedSections`,
    `tripResponseParameters`; and `searchOnly`) are "not tested: only for
    a trip". The header says `offers without a trip (<where>)`, read back as
    `withoutTrip` by `offerOptionReport.js` and shown by the coverage and
    the Report Builder. Simulator: `requestOptions.nonTripFrom` (0000046
    Optionville, first stop place) and `nonTripZone` (`SIM-OPTIONS`) apply
    the trip's behaviours (`appliesTo()`); `tripResponseParameters`' "no
    offer, nothing said" is not shown without a trip.
  - **Currencies** (#781, 1.11.310): `currencies: { sold, default }` in the
    framework (`utils/currencies.js`; the default is always among those sold;
    nothing declared = every currency, none tested). Warning `currency:<C>`
    from `annotateDatafile()`, not for the not-sold probe. The collection
    (`library-bruno/currencies.js`): after 01 the offers are in the currency
    asked, else the scenario's `expectedCurrency` (none in it = FAIL, some =
    WARNING); `__saleCurrency` is the chosen offer's, and refund offers (at 10)
    and exchange offers are held to it. The exchange request already sends the
    sale's `offerSearchCriteria`, currency included. `currencyExpectRejection`
    is the not-sold probe at 01 (refusal / no offer pass, offers in it FAIL,
    in another WARNING), ending the scenario. Catalogue probes `CURRENCIES`
    (`<code>_<C>` per currency, `currencyOf`), `DEFAULT_CURRENCY`
    (`expectedCurrencyOf`), `CURRENCY_NOT_SOLD` (first of
    `NOT_SOLD_CANDIDATES` not declared), copied by `withCurrencies()`.
    Simulator 0.32.0: gamma sells CZK and EUR (`otherCurrencies`, its own price
    factor), refuses others with `400 CURRENCY_NOT_SUPPORTED`; a booking,
    refund and exchange take the booking's currency (`currencyOf()`); an
    exchange asked without currency is offered in CZK, so a lost currency
    shows. No simulator scenario asked a currency before, so none moved.
  - **A mandatory reservation without a seat choice** (#793, 1.11.314):
    `mandatoryReservationForm` in the framework, `PLACE_SELECTION` (default,
    the #742 behaviour, which one provider requires) or `NONE` (named nowhere;
    another provider refuses a placeSelection that asks nothing). The run's
    copy gives it to scenarios naming none (`utils/mandatoryReservation.js`);
    the builder drops the bare mandatory selections after the choices are
    applied (`withoutBareMandatory()`, `seatReservations.js`), so a choice
    always keeps its selection. A named place also books the offer's optional
    seat-map ancillary (`seatMapAncillarySelections()`, `namedPlaces.js`, type
    containing `SEAT_MAP`). Simulator 0.33.0: variant
    `refuses-bare-place-selection`; its offers have no ancillary parts.
    The page's help under the choice (and under random combinations and
    currencies) was written out in #797 (1.11.315), pinned by
    `mandatory-reservation.test.js`: change the text there too.
  - **A reference scenario whose trip has several legs is greyed out in Copy
    scenarios** (#799, 1.11.316) when no Test Data journey has as many legs
    (`journeysMissing()`, `catalogueMatch.js`, the rule of `suggestTrip()`):
    preview field `journeyLegsMissing`, `isLocked()` in `scenario-copy.js`
    (row, "Tick all"). Catalogue only; a company-to-company copy still takes
    any journey. **The "Tick all" box sits in the scenario list**: anything
    reading the list's checkboxes must select `data-copy-action="toggle-code"`,
    or it reads the box's value `on` as a code (#802, 1.11.317).
  - **Distribution modes** (#936, part A of #935, 1.11.386 / OTST_V2.0.216):
    `distributionModes` in the framework (`PRODUCT`, `FARE`, one or both;
    absent = product only, decision E1; `[]` or an unknown mode is a 400 at
    the three framework writers, `distributionModesProblem()`). A scenario's
    modes are `distributionModesOf()` (`utils/distributionModes.js`, pure):
    FARE when it asks a `FARE_*` part or sets `expectFares: false`, PRODUCT
    when it asks no fare or books the product (`bookMode: PRODUCT`).
    `SIM_WRONG_FARE_UNREQUESTED_*` asks products only, so it is a product
    sale. Warning `distributionMode:<MODE>` from `annotateDatafile()`; the
    collection's text is `distributionModeWarning()` (`scenarioParser.js`):
    `featureNotDeclaredWarning()` is that `||` `capabilityWarning()` (the
    other entries), so each stays under Sonar's complexity limit of 15.
    The catalogue's `missingFor()` names the mode first. Editor: 🧭
    Distribution after the OSDM version (`FW_DISTRIBUTION_MODES`, pinned to
    the server's list; `clickDistributionMode()` before the click's table;
    the last mode cannot be unticked). The simulator references take both
    modes from the profile (`fares`) until the checklist asks (#938).
    **Fare declarations** (#937, part B, 1.11.388 / OTST_V2.0.218): `fares`
    in the framework (`utils/fareDeclarations.js`, pure): `clusters`,
    `combinationModels`, `statedRefundFee`, `reservations` (BICYCLE),
    `salesFlows` (SALE, REFUND_FULL), `freeUnderAge`; absent = every cluster,
    either model, no fee, none, SALE only, not declared. An unknown key is a
    400 at the three writers (`fareDeclarationsProblem()`, after
    `distributionModesProblem()` with `||`). The catalogue's 16 `…FARE…`
    entries need what `fareRequirementsOf()` reads (entry `combinationModel`,
    `limit` `FREE_CHILD`); `fareMissing()` speaks only once FARE is declared;
    `missingFor()` takes the highest `minOsdmVersion` (`minimumVersionOf()`).
    A fare entry is never convertible (its sections name its trip). The copy:
    `fareClusterFor()`, `freeChildPassengers()` (age − 1), and
    `mappedSections()` (`utils/fareSections.js`) in `copiedScenario()`: ends by
    position, an inner station becomes the last before the destination, a
    one-leg trip takes the whole trip, a station not on the trip is left as
    it is. Editor: `faresPanelHtml()` in the Distribution section, hidden
    without FARE; `clickFarePanel()` before the click's table, `changeFareAge()`
    in the change's list; `FW_FARE_LISTS` pinned by `ui-scripts.test.js`. References:
    `referenceFares(profile)`. No run-time warning for undeclared fare
    features yet.
    **The checklist asks them** (#938, part C, 1.11.389): template V01.06,
    a common Part A (A1.3 `fw.distributionModes`; A4 the offer request forms;
    A5 the limitations, the former A9), chapter P (the former A4.2–A8, P1–P5)
    and chapter F (F1–F6 `fw.fares.*`, F7–F9 `info.fares.*`); B<n>.9
    `svcN.sectionPoints`. Tags did not change. `frameworkFromChecklist()`
    reads them: `fares.statedRefundFee` is YES / NO (`YES_NO_PATHS`), the
    sale of fares always counts (`ALWAYS_IN`), no distribution tick says
    nothing (`NOTHING_WHEN_EMPTY`: an empty list would be a 400). A
    simulator reference takes A1.3 and chapter F from its checklist; the
    profile only checks them (`checkFaresAgainstProfile()`), and `fares` is
    moved last so the stored text, and its version, did not move.
    **File names are `OSCAR_Checklist_<NAME>_Vxx.yy.docx`** (`TEMPLATE`,
    `Simulator-<provider>`, a provider's short name): find one with
    `checklistFile(folder, name)` (`utils/checklistFiles.js`, highest
    version; a copy found twice throws), never by a fixed name. The template
    keeps three versions in `Documentation/User_Guides/`, every copy its
    latest only (`build-all.sh` removes the others); `checklist-files.test.js`
    fails on a fourth template and on a document linking a checklist file
    that is not there, so the links of the Tester User Guide and *OSCAR - OSDM
    Simulator* change with each version. The simulator alpha checklist sits
    just under the AI context's 20k again: chapter F's comments were kept to
    a few words, and four long comments shortened (`cut` 0).
    **A reference declares what its run list asks** (#949, 1.11.390):
    P1.11 ticks FARE_ADMISSION on every simulator and FARE_RESERVATION from
    3.8; `reference-configuration.test.js` fails when a scenario of a
    reference's run list gets any "not declared" warning from its framework.
  - **AI analysis of results** (#801; PR 1 = 1.11.318, access only; per
    provider since 1.11.320). Two locks, no switch: a Test Manager's
    `ai_access_request`, **one row per (company or provider, user)**, naming
    the commitment text accepted by version and sha256 (`utils/aiAccess.js`,
    which holds the text: change the text = bump `version`, and every approved
    Test Manager accepts again without a new approval), and the
    administrator's approve / refuse / revoke of each row (`admin.js`, reason
    required to refuse or withdraw). The Test Manager ticks the targets: the
    distributor (`topCompanyOf()`, from `req.companyId`, never
    `req.user.companyId`) and its providers that `canUseCompany()` admits
    (`targetsOf()`); a refusal for one provider leaves the others open, so
    never decide access for the distributor as a whole. A request naming one
    target already waiting or approved saves nothing (409). The 1.11.318
    administrator switch is gone; `companies.ai_analysis_enabled` (migration
    32) is dormant. PR 3 is the analysis; the plan is in #801.
    **PR 2 (1.11.325): the AI service**, per (company or provider, Test
    Manager) like the access, only where it is approved (`ai_config`,
    migration 33; the target is `req.companyId`, X-Provider-Id). Anthropic
    Messages or OpenAI-compatible Chat Completions, by plain `fetch` in
    `services/aiConnector.js` (the one place OSCAR calls an AI): address
    through `urlPolicy.js`, `redirect: 'manual'`, 256 KB answer cap, 30 s.
    A new service, address, model or key is tested before it is saved
    (`needsTest()`, 422 when it fails). A stored key goes only to the
    service and host it was typed for (`keyRefusal()`), is never returned or
    logged, and is masked in echoed errors (`maskKey()`). Tests use a local
    stub, never a real service.
    **PR 3 (1.11.326): the analysis** (`company-ai-analysis-results.js`,
    `utils/aiAnalysis.js` pure, `ai_analysis` migration 34). Preview then run:
    the run must carry the preview's `hash` (sha256 of instructions + input),
    so nothing is sent that was not shown. The input is the #735 grouping
    (`api/helpers/batchFailures.js`, shared): check and sample error through
    `checkText()`, problem *code* only (title and detail can hold names), the
    framework without `_` keys, findings' title/category/step. Two batches:
    OSCAR computes fixed / still / new by group key, the model only explains.
    Over ~50k tokens it is summarised by step. The call runs after a 202
    (`callModel()`, 5 min); one running per Test Manager; a stale `running`
    reads `interrupted`. The monthly cap is counted from `ai_analysis`
    tokens. History is read by any Test Manager `canUseCompany()` admits
    (`req.companyId`), approved or not; an answer not in the JSON asked is
    kept raw as `unreadable`.
    **#827 PR A (1.11.327): context.** The provider's filled set-up
    checklist (.docx, #795) is imported per company or provider
    (`company-ai-checklist.js`, `provider_checklist` migration 35, encrypted);
    `utils/checklistAnswers.js` (pure) reads the content controls by tag and
    **never keeps `api.*` or `meta.*`**; `contextOf()` is what the model gets
    (info/data/svc/jrn answers and `fw.*` comments, 20k chars, service
    sheets cut first). `utils/zip.js` `readZipEntry()` reads one entry with an
    inflation bound. The instructions name the declared OSDM version
    (`systemPrompt({ osdmVersion })`), and each scenario carries its
    catalogue `purpose` (`catalogueEntryOf()`: same code, else the longest
    code it extends with `_`). The tests read the simulator's alpha checklist
    in `Documentation/`: regenerating it changes their counts.
    **#827 PR B (1.11.328): OSDM references.** Each group names its
    `operation` (`utils/osdmReferences.js` `operationOf()`: the request's
    method and URL, the template whose path ends the URL's; the URL is never
    sent). `input.osdmReference` is the extract of the declared version
    (`versionFor()`: exact, else nearest, else latest; `exact` says which),
    request + 2xx responses + named schemas two levels down, level by level
    across operations, 30k chars, 12 operations. `osdm-references.json` is
    **generated** (`scripts/generate-osdm-references.js`, 3.4–3.8 from
    gh-pages, 3.8 copied from the repository first); a test pins its 3.8.
    **#827 PR C (1.11.329): questioning the test.** The 15 most failing
    groups carry `sample` { request, response } (`sampleOf` in
    `buildInput()`, read by the route from `run_requests` bodies of the
    company, never headers or URL), masked by `utils/aiMask.js`: personal
    keys (names, birth date, gender, contact, address, cards, identity
    documents…) and connection keys anywhere, URLs to `<url>`, a Problem's
    title/detail (its code kept), long text, lists of more than 3, 6k chars
    a sample. Maintainer's rule: everything else a run sends or receives is
    test data. Owners are provider / oscar / **configuration** / unclear,
    each group has an `action`; an OSCAR group can be copied as issue
    Markdown (`issueText()`, page only). The commitment text went to
    version 2 with it: what is sent changed, so every Test Manager accepts
    again (no new approval).
    **#831 (1.11.330): models, cost, spend.** `utils/aiModels.js` (pure)
    holds the Anthropic models and their list prices ($/M tokens; Haiku 5.5's
    second rate above 100K input), `costOf()`, `spendOf()` and the suggested
    limit and instruction. Change prices there only; a stored
    `ai_analysis.cost_usd` is never recomputed, older rows are priced at
    today's list. A model not listed takes the Test Manager's
    `ai_config.price_input`/`price_output`, else has no price. The analysis
    may name its `model` (`modelFor()`): the preview's `hash` includes it,
    `contentHash` (stored as `content_hash`) does not, which is how the
    history tells analyses sent the same input. `POST /config/models` asks
    the service's `GET /v1/models` through the same guarded `exchange()` as
    `callModel()` (`aiConnector.js`), the stored key under `keyRefusal()`.
    Migration 36.
    **#848 PR 1 (1.11.339): one service for all, or one per provider.**
    `ai_setup` (migration 39) holds a Test Manager's mode per distributor:
    `shared` (no row = shared, the default) uses the distributor's
    `ai_config` row for every company or provider; `per_provider` is the
    #801 behaviour. **`configOf()` is the row in use** (`serviceOwnerOf()`);
    the config routes write that row, `rowOf()` reads one company's own. A
    shared service has one monthly limit over the whole family
    (`usageScopeOf()`). Access stays per target in both modes. The migration
    gives `per_provider` to every Test Manager who already had a provider
    service, so no analysis changed service. `GET`/`PUT /ai-analysis/setup`
    (switching deletes nothing; unused services are listed `inUse: false`),
    `GET /ai-analysis/overview` (per target: access, service used, every Test
    Manager's analyses and cost via `M.totalOf()`; totals by `M.sumOf()`).
    **PR 2 (1.11.340): the page in three tabs**, Connection / Usage status /
    Analysis (`#connection`, `#status`, `#analysis`; opens on Analysis when a
    service is configured). The analysis is asked step by step, each step
    `hidden` until the one before is chosen (`step()`): target, batch,
    checklist (`checklistHtml()` asks keep or import; without one stored,
    import or go on without), send. After an import or removal the checklist
    step is drawn again from what is stored (`loadChecklist()`). The overview
    names no service where access is not approved. Checked in Chromium on a
    throwaway server: seed with `require('src/db/db')` under
    `OSCAR_DB_PATH`, sign a token with the `server_config` JWT secret, put it
    in `localStorage.oscar_token`.
    **#823 PR 1 (1.11.341): warnings and scenario versions.** The first real
    analysis (the whole simulator data file run on alpha, OSDM 3.6.0) blamed
    OSCAR for `_38` scenarios: it knew neither their version nor what the
    framework leaves undeclared. Now `warningsOfBatch()`
    (`batchFailures.js`: `run_events` level `warn`, lines holding
    `[WARNING]`, step = `request_name`, finished runs only) feeds
    `warningGroupsOf()` (`groupFailures()` over `warningText()`). A warning
    line is one whose *first* level tag is `[WARNING]` (`isWarningLine()`,
    1.11.342): the runner stores at level `warn` any line naming the tag, and
    a `[DEBUG] … skip with a [WARNING] too.` line was sent as "too.". Sent as
    `warnings` (or `warningComparison` gone / stillWarned / new), never mixed
    with the failures; too large → warnings by step first, then failures.
    `scenariosOf(id, framework)` annotates the data file, so
    `scenarios[]` carries `osdmVersion` and `notDeclaredInTestFramework`.
    That run also showed a simulator gap, closed by simulator 0.37.0 (#852):
    `…/booked-offers/{id}/reservations` (`addReservations()`, every version,
    the only form in 3.6) next to `…/offer-parts` (3.7 and later only; the
    collection picks by version).
    **#823 PR 2 (1.11.344): finding drafts.** `POST /ai-analysis/history/:id/
    groups/:index/draft` puts a group in `finding_suggestion` (#735) under
    key `ai:<analysis>:<index>` (`draftKeyOf()`; one per group, 409 after):
    `draftOfAnalysisGroup()` (pure) names analysis, model and batches, shows
    the AI's owner in `source.owner` and the evidence, and keeps `category`
    `open`, never the owner. `GET /history/:id` returns `drafts` by group
    index; Test Findings shows the origin (`draftOrigin()` in `findings.js`).
    **#867: the download.** `GET /ai-analysis/history/:id/download` (the
    history's readers, a done analysis, else 409) writes the groups and,
    for each, the failing requests of its batches at the steps and
    scenarios it names (`utils/aiAnalysisDownload.js`, pure): the first of
    each run and step, 3 a group, the later batch first, the rest counted.
    Bodies as stored, **not masked** (the company's test data; the page
    says so). Never in the file: headers (not even read), the endpoint's
    host (out of the URL, `<host>` in bodies), credentials in the query or
    in a body member named like one (`isConnectionName()`). The JSON walk
    is a loop. Fences are longer than any backtick run of the body. Body
    20 KB, file 4 MB. The page puts only a UUID (`analysisIdOf()`) in the
    button and the address.
  - **Coverage of what the framework declares** (#956, PR 1 = 1.11.395).
    `utils/frameworkCoverage.js` (pure): `declaredFunctions()` makes one row
    per *explicit* declaration (`id` like `salesFlow:SALE`,
    `offerOption:travelClasses:FIRST`, `card:<code>`, `limit:maxPassengers`;
    an absent list is "every value" and gives no row; distribution defaults
    to PRODUCT), `functionsOf(scenario, datafile)` the ids one scenario
    exercises, from the gating and catalogue helpers (`salesFlowsOf`,
    `offerRequestFormOf`, `placeSelectionFlowOf`…): **a new declaration
    adds its row in both**. A PERSON passenger is an ADULT unless it names
    `expectedPassengerType`; a refund or exchange with an overrule code is
    `salesFlow:<TYPE>_IROPS` + `overrule:<code>`; no currency asked = the
    default currency. `coverageOf()` joins the latest *finished* run per code
    (`latestRunsOf()`, COMPLETED or FAILED; checks from `run_assertions`),
    open findings by `scenario_code`, and lists `notDeclared` (the #218
    warnings, on a copy). Route `GET /v1/company/coverage?days=`
    (`company-coverage.js`; members only like the findings, a tester on
    `viewForTester`; `req.companyId`). Migration 42: `runs.server_version`,
    `collection_version` (`currentCollectionVersion()`, read at each run:
    the collection is refreshed without a restart) and `scenario_hash`
    (`scenarioHash()`, sha256 of `canonical()`), written by
    `recordRunVersions()` after the runner's refusals, never throwing; "to
    run again" is null for runs before it.
    **PR 2 (1.11.396): the page**, a card of the Report Builder not tied to
    the run selected (`coverageHtml()`, members only: `isPlatformUser` hides
    it), and its Markdown export (`coverageMarkdown()`; `mdCell()` escapes
    `\`, `|` and `<` and joins lines, so a text never breaks a table or reads
    as HTML). `ui-scripts.test.js` runs them on the server module's own answer:
    a field renamed in `coverageOf()` fails there.
    **PR 3 (1.11.397): by flow and element, and Excel.** `utils/coverageMatrix.js`
    (pure) `coverageMatrixOf()`: one row per (flow, element), the flow being
    `mainFlowOf()` (the after-sale, IROPS with a code, else SALE), the
    elements every `functionsOf()` id but the flows, listed whether declared
    or not. "Not supported (not declared)" only where #218 warns
    (`warnedElements()` maps the warning names to ids; a flow the framework
    leaves out counts too), so a probe of what is not declared keeps its run's
    result; "Not supported (declared)" rows come from `passengerUpdate` /
    `purchaserAfterBooking` false and `declarationsOf()` false. **The
    provider's "not supported" warnings (`providerRefusalsOf()`, read from
    `run_events` level `warn`) are a count beside the result, never the
    result**: they are about one request (often an optional read), and
    putting them in the result marked every element of the scenario. The page
    pins its `COVERAGE_STATES` / `COVERAGE_DECLARATIONS` to `RESULT_TEXT` /
    `DECLARATION_TEXT`. `GET /coverage/download` answers an .xlsx made by
    `utils/xlsxWorkbook.js` (hand-written OOXML over `zip.js`, inline strings
    only, so no cell is a formula; checked with openpyxl).
    **PR 4 (1.11.398): blocking or not.** `failureOf()` reads a run's failed
    checks (`run_assertions` + step): blocking = category `http_status` /
    `script_error` / `prerequisite` or severity critical, else the run is
    `defects` ("Passed with defects"); unread failures count as failed.
    **Blocking is read again from the check's text** (#982 category, #988
    severity: a UUID holding "500" made a check critical; no offer / no trip
    at 01 is a `prerequisite`), so a rule fix changes stored runs' coverage.
    Checked against a real provider's 301 Bruno result files: test such a
    change by replaying them through `failureOf()`.
    **The category is read again from the check's text** (`isBlockingCheck()`,
    #982, 1.11.408, shared with `byCapability`): the collection's main status
    check, "HTTP response status — expected 200, actual: N", was stored as
    `business_logic` until then, so a 400 never blocked.
    `stateOf()` (shared by both views): failed > defects > passed > never
    run. Rows carry `counts.withDefects` and `failedScenarios` (blocked first,
    run id, first failed step and check); the page links a run only for a
    UUID (`coverageRunIdOf()`). **Under an after-sale flow only
    `partialRefund:` and `overrule:` elements are rows** (`shownUnder()`): the
    trip, passengers and currency of a refund belong to the sale before it.
    **#972 PR 1 (1.11.401 / OTST_V2.0.225): by capability.** On a real
    provider the report above read "9 functions failed" for a campaign whose
    tests mostly passed, so `byCapability` (`utils/capabilityCoverage.js`,
    pure) reads it the way an assessment does. Each scenario has one main
    capability (`utils/capabilities.js`, 48 of them): the catalogue entry's
    `capability`, else `derivedCapability()`. A simulator scenario takes the
    entry it is the source of, in any version (`catalogueEntryForScenario()`).
    The rules (#972 R1–R7):
    - a failed check counts only against the main capability, except at an
      optional operation's step, which is that operation's own row;
    - the steps a run went through prove theirs: `STEP_ROLES` names every
      request of the collection, a test fails on a new one without a role;
    - a stage that went through proves the scenario's traits (`traitsOf()`);
    - a catalogue entry is one test whatever its forms and copies;
    - expected refusals (`isRefusalTest()`) are rows of their own;
    - a 501, or #488's "not implemented" on an optional read, is "not
      supported by the provider".
    The route now reads each latest run's steps (`run_requests`) too.
    `DATA_DRIVEN` in `capability-coverage.test.js` lists the seven entries
    whose capability their source's fields cannot tell; any other entry must
    equal `derivedCapability()` of its source. G1: an `expectedProduct` named
    by words is the declared product (`productIdsOf()`). G2: #937's fare
    declarations have rows once FARE is declared (`fareRows()`), and a
    bicycle under a fare reservation is that reservation. Parts 3–4: the
    page and exports, and published reports for the certifier (#972's two
    decision comments).
    **PR 2 (1.11.405): points to look at and "Passed with deviation".**
    `byCapability.points` (`utils/coveragePoints.js`, pure): the latest runs'
    failed checks grouped with the #735 key (`groupKeyOf()`, so the route now
    reads each failed check's HTTP status and an error answer's problem code),
    linked to a finding by `matchFinding()`'s sure match only. Kinds, in
    numbering order: provider, accepted, question (`spec_question`), oscar
    (`oscar_issue`, a #735 draft marked OSCAR's, an `[OSCAR request]` check;
    listed apart, not counted since PR 3). **Accepted = a `provider_deviation` finding
    that is resolved** (maintainer, 2026-10-26), or a known deviation the run
    applied, read from the collection's "[WARNING] Known deviation
    (documented): <step> returned HTTP <status>" line (`knownDeviationOf()`,
    pinned to `noteKnownDeviation()` by `coverage-points.test.js`: change
    both or neither). Its failures move to `step.accepted`; a run that went
    through reads `deviation` ("Passed with deviation"), a blocked one stays
    blocked. A deviation follows its point like a failure (R1): a capability
    proven on the way takes it only at an optional operation's own step
    (`sideResult()`; on the simulator a card scenario's accepted 01c failure
    first marked the offers by search). The route reads every finding for this (resolved included); a
    point shows only id, title, category, status.
    **PR 3 (1.11.406): the page and the exports**, and three choices of the
    maintainer (2026-10-26). (1) **OSCAR's points do not count against the
    provider**: their checks go to `step.oscar`. (2) **One problem = one
    point whatever the step** (`placeOf()`: capability, refusal, check text,
    problem code; a generic status check, `STATUS_CHECK` of
    `findingSuggestions.js`, keeps its step). A point lists `steps` and its
    #735 `keys` (for part 4), takes the first finding any key links to, and
    is OSCAR's when any key is. `pointsOf()` hands back the check objects of
    accepted and OSCAR's points (`accepted`, `oscar`), and `stepsOf()` sorts
    by object, not by key: the points are made from steps read once without
    them, then the results. (3) First and last seen stay on the latest runs.
    Page: view **By capability** first and by default (`capabilityHtml()`
    and its helpers, `CAPABILITY_RESULTS` / `POINT_KINDS` pinned to
    `RESULT_TEXT` / `KIND_ORDER`); a point number is linked only when whole,
    a run only for a UUID, a 2xx status is not printed. `ui-scripts.test.js`
    lifts every function of the section into one context (the names between
    the section's comment and `coverageTitle()`): a new helper needs no
    wiring. Markdown and the workbook (seven sheets: Summary, Capabilities,
    Expected refusals, Points to look at, then the detail) in the same order.
    G3: the function view folds its scenarios; G4: "By function declared" is
    level 2. The coverage lists wrap long codes (`overflow-wrap:anywhere`).
    **PR 4 (1.11.407): published reports for the certifier** (decision 4).
    `coverage_report` (migration 43): numbered per company or provider,
    `content` and `comparison` encrypted, `run_ids` and `summary` (counts)
    plain. `company-coverage-reports.js` (Test Managers only, testers never:
    a report holds testers' private scenarios): publish builds
    `buildCoverage()` (exported by `company-coverage.js`, the same report as
    the route) and stores it with `comparisonOf()` (`utils/coverageReports.js`,
    pure) against the last report **shared and not withdrawn**: points
    still / new / fixed (their tests ran again) / not run again, matched by
    any shared #735 key, and the capabilities whose result moved. Share sets
    `shared_at` and `runs.shared_with_certifier_at` of the report's runs, of
    that company, finished, not shared yet (whatever `run_ids` holds).
    **Withdraw** (maintainer, 2026-10-26) hides it from the certifier, keeps
    it listed and its runs shared; a withdrawn report is not shared again.
    `certifier-coverage-reports.js` (`/v1/certifier`, certifiers only):
    shared and not withdrawn, every company, names and dates, never an
    e-mail; 404 otherwise.
    **A certifier builds a live coverage too** (#1043, 1.11.437): `GET
    /v1/certifier/coverage` lists the companies or providers with a report
    shared and not withdrawn, `/coverage/:companyId` (and `/download`) is
    `buildCoverage()` for a `certification_user`: `latestRuns(…, true)`
    (runs with `shared_with_certifier_at` only) and a data file cut to the
    scenarios those runs ran (`sharedScenariosOnly()`, no `viewForTester`),
    then `forPublication()`. Any other company is a 404. The page's
    coverage card shows a company list to certifiers (`coverageUrl()`,
    `coverageCompaniesHtml()`); `isCertifier` is declared beside
    `isPlatformUser`, since the card's set-up reads it before the
    published card's. The workbook takes the comparison as its second
    sheet, *Since report N*. Page: *Publish this report* after Show coverage,
    the *Published Coverage Reports* card for Test Managers and certifiers
    (`publishedListHtml()`, `comparisonHtml()`, `publishedHtml()`; a report id
    reaches an address only through `coverageRunIdOf()`); a report shown
    clears the live coverage, so one set of point anchors is on the page.
    **A point number opens its point under the row** (#984, 1.11.411):
    hidden rows drawn with the table (`capabilityPointRows()`, no anchor id,
    so ids stay unique), `toggleCoveragePoint()` on `coverage-body` and
    `published-body`; the number keeps its link to the list at the end.
    **The provider takes a position on a point** (#994, 1.11.418):
    `POST /v1/company/coverage/positions` (`company-coverage-positions.js`,
    Test Managers and testers, members only) finds the point again by its
    `id` (sha256 of its `placeOf()` id, the same while the problem is) in
    `buildCoverage()` as the caller reads it (a tester's view), then puts
    the position on its finding, opened from the point when it has none
    (`utils/pointPositions.js`, pure: seven positions, each a category and a
    status; only "on purpose" resolves, since a resolved provider_deviation
    is an accepted one), links its #735 keys as accepted drafts and puts the
    comment in the thread. Migration 44: `finding.position`,
    `position_by`, `position_role`, `position_at`, `position_comment`.
    It counts at once (maintainer, 2026-10-27). A finding `not_supported`
    makes the point kind `unsupported` (`step.unsupported`, not counted;
    the capability reads not-supported when nothing else failed, even when
    the run stopped on it), **never under `ALWAYS_REQUIRED`**
    (`capabilities.js`: sale, offers.search) **nor for an expected
    refusal**: there it stays the provider's, and the route refuses it.
    `forPublication()` (`coverageReports.js`) freezes a report without the
    author's e-mail, the comment and the `positions` choices. The page's
    `capabilityPositionChoices()` is pinned to `positionRefusal()` by
    `ui-scripts.test.js`.
    **A point says what it expected and what was seen** (#990, 1.11.413 /
    OTST_V2.0.228): `observed` { text, at, code } is the failure text
    (`run_assertions.error_msg`, one line, 500 characters) of the latest run
    that met the point, the first met in that run; `check` loses a leading
    pictograph (`plainCheck()`) but the #735 keys keep the stored text, so
    comparisons of published reports do not move. The page draws
    **Expected:** / **Seen:** (`capabilityProblemLines()`), a known deviation
    stays one line, a report published before has no *Seen*. Rows of
    `failedChecksOf()` now hold `error_msg`: every reader picks named
    fields, never the whole row; keep it so. A declared option the provider
    does not take fails in words (`notTakenText()`, `NOT_TAKEN_WORDS`); the
    report lines keep the result codes, which `offerOptionReport.js` reads
    back. **"Parameters", not "members"** (maintainer, 2026-10-27; OSDM's own
    word, `PARAMETER_NOT_SUPPORTED`) for the fields of a request wherever a
    reader sees them; `reportOf()` still reads the phase 1 line of earlier
    logs. Response fields are not parameters: the passenger checks' "optional
    member" stays. The simulator data file's descriptions keep "members":
    changing them would move every simulator reference's version.
    **Export file names start with the company or provider** (#1002,
    1.11.419): `utils/fileNames.js` `fileNameFor()` (letters and digits,
    accents dropped, other runs one dash, 60 characters), used by both
    workbook routes (a certifier's file takes the report's provider, not the
    distributor). The page takes the workbook's name from Content-Disposition
    (`downloadFileName()`, plain names only) and builds the Markdown's with
    `coverageFilePrefix()`, pinned to the server's by `ui-scripts.test.js`
    over `tests/helpers/file-name-samples.js`.
    **An expected refusal's forms are folded** (#996, 1.11.415): counts in a
    fixed order, every form under *Forms* (`capabilityRefusalFormsHtml()`), as
    the function view folds its scenarios (G3). The forms not refused are one
    line per step (#999, 1.11.417; three at most): one line per form made a
    not-refused row dozens of lines tall, its copies failing the same way. A helper of the coverage section keeps its constants
    inside it: `ui-scripts.test.js` lifts the section's functions only.
    **"Blocked" needs a failed check, and names it** (#1008, 1.11.422). A
    simulator company read "28 blocked, 11 passed with points, 0 points to
    look at": `mainResult()` read any run that did not reach its capability's
    step as blocked, and looked for a reason only among the checks charged to
    that capability. Now `notReached()`: the charged failure, else a failed
    check of the *last* step the run went through, whatever it counts against
    (`stoppingCheck()`: a 401 at an optional read stops the run, its point is
    *Reference data*'s); the form carries that point's number (`point`, from
    `pointsOf()`'s `pointOf` map) and the row lists it (`rowPointsOf()`). **A
    run with no stored step made no request** (refused before Bruno, token not
    obtained, killed before its report): `not-run`, never blocked, never
    "refused as expected". A COMPLETED run that ended before its capability
    with nothing failed reads passed, at the step it ended (as written); a
    FAILED one, `not-run`. A refusal's failure at the steps of the capability
    it probes never gives that capability "points". A drawn-runs test in
    `capability-coverage.test.js` holds both promises.
    **Split by distribution mode** (#1053, 1.11.441): when the framework
    declares FARE or a fare scenario is read, `capabilityCoverageOf()` adds
    `byMode` [{ mode, label, scenarios, capabilities, expectedRefusals,
    summary }] (`modesSplit()`): each item's `modes` are
    `distributionModesOf()` (none = PRODUCT), a scenario of both counts in
    both, the *Fares* group is never a row of PRODUCT (`belongsTo()`), a
    declared row without evidence only in its own mode (`ownMode()`). The
    points stay one numbered list, each with `modes` (`withPointModes()`);
    a mode's points are those met in its scenarios. Without the split the
    answer is unchanged (no `byMode`, no point `modes`). `withOfferOptions()`
    writes its line on each mode's row; `comparisonOf()` compares
    `mode:id` when both reports are split; the workbook adds a
    *Distribution* column (`rowsByMode()`), the page and the Markdown one
    section per mode (`capabilityTablesHtml()`, `capabilityTablesMarkdown()`).
    **A refusal stopped before it asked is blocked** (#1027, 1.11.430): a
    form whose failed checks are all prerequisites (the classifier's
    category: no trip, no offer) reads `blocked` with its point
    (`refusalOutcome()`), not `not-refused`; `refusalResult()` takes the
    forms that asked, `blocked` only when every form run was. The summary's
    `expectedRefusals.blocked` is on the page, in the Markdown, the workbook
    and a published report's counts.
  - **The run gets the annotation too** since 1.11.236: `/data/:filename`
    annotates on the run-secret branch only (`withFrameworkWarnings` in
    `server.js`). Before, only the browser's `GET /datafile` had it, so the
    collection's `[WARNING]` never reached a run log.
  - **Coach layouts follow the seat map** (#1117, 1.11.497 /
    OTST_V2.0.255): the run's copy marks each scenario `__seatMapDeclared:
    false` unless the framework's `placeSelection.seatMap` is true
    (`withoutUndeclaredCoachLayouts()`, `undeclaredSteps.js`); the parser sets
    `__coachLayoutsSkip` (`coachLayoutsSkipped()`) and the run filter skips
    `01. GET Coach` / `02. GET Coach By Id`. Nothing else reads them. No
    framework or a standalone run: read. The simulator references declare a
    seat map (pinned by `coach-layouts-seat-map.test.js`, which also runs the
    filter block of `opencollection.yml` in a `vm`).
- **Known-deviation baseline (#398).** Per-company "Test Findings & Open
  Points" register (`finding`/`finding_comment`): a threaded conformance
  dialogue, not a bug tracker — OSCAR opens a finding (observation + spec
  reading), the vendor's team replies/classifies (`provider_deviation` /
  `oscar_issue` / `not_supported` / `spec_question`). A finding marked
  `baseline_in_run=1` with a `step` + numeric `expected_status` projects into
  the served datafile's `knownDeviations[]`, so that *exact* documented HTTP
  status reports as a passing "known deviation" (still logged as a
  `[WARNING]`) instead of a hard FAIL. Any *other* status still fails — this
  can't be used to hide a regression. Extended (#447) with `scenario_code`,
  linking a finding to the scenario that revealed it.
  - **Suggested from runs** (#735, 1.11.284): a batch's failed checks
    (`run_assertions` + the request's problem) grouped into drafts, rules
    only, no model. `utils/findingSuggestions.js` (pure): the key is step +
    check text with the run's values out (`checkText()`) + HTTP status + the
    problem code **of an error answer only** (a 200 may carry warning
    problems that have nothing to do with the failed check). Matching:
    `same` (a past draft's key, or same step and error status / problem
    code / check text) shows "still seen" and makes no draft; `maybe` (same
    step and scenario) still makes the draft, naming the finding, because one
    step of one scenario fails in several ways and a wrong "still seen" hides
    a new problem. A 2xx status never matches by itself. Drafts live in
    `finding_suggestion` (migration 31), **not** as a `finding` status, so no
    reader of `finding` has to leave them out; `draft` is encrypted. Test
    Manager only, testers and certifiers get 403. Rejected and OSCAR-issue
    keys are not suggested again; an OSCAR issue never becomes a finding.
    Accepting goes through `createFinding()` (`api/helpers/findings.js`),
    the same as "Open a finding". The route file is mounted **before**
    `company-findings.js`, whose `GET /findings/:id` would take
    "suggestions" for an id. Tuned on a real provider's batch (35 failures →
    18 groups); that data stays in the private repository. **Part 3
    (1.11.285): a draft's simulator hint** (`simulatorHint()`), from
    `src/utils/simulator-checks.json`, **generated** by
    `scripts/generate-simulator-checks.js` from `OSDM_Simulator/replay/after.json`
    (keys: `hintKey()` = `stepKey|checkText`, the grouping's own; `SIM_WRONG_*`
    left out). Regenerate it with each replay recording, as `describe` is; a
    stale table only loses hints, it never gives a wrong category. The step
    must match exactly after `stepKey()`: "GET Booking after Fulfillments" is
    not "GET Booking".
- **Auth-profile dispatcher** (`worker/auth-profiles.js`): pluggable
  token-fetch adapters per vendor quirk — `oauth2_basic`, `oauth2_post`,
  `paxone_json`, `sqills_extension`, `custom` (user JSON template,
  case-insensitive `{{client_id}}`-style placeholders, optional
  `body_format:"raw"` for vendors whose token endpoint chokes on
  form-urlencoding special characters like `%`, #442). All credential fields
  are `.trim()`-ed both on store and at use-time (#440) — untrimmed
  paste-whitespace was a real, hard-to-diagnose 401 (CHAPS incident). Every
  token request is logged with a **default-deny secret mask** (#437): only an
  explicit allowlist of structural fields shows its value, everything else
  renders `***` / `(empty)`.
- **W3C Trace Context on every OSDM request** (#1070, 1.11.449 /
  OTST_V2.0.244). OSDM declares `traceparent` / `tracestate` on every
  operation. **One trace per sale** (maintainer): each send of `01. POST Get
  Offer` starts one (`isFlowStart()`), every later request carries it with a
  parent-id of its own; a request with no sale open starts its own; token
  requests get none. `library-bruno/traceContext.js`: `applyTraceContext()`
  in the collection's before-request, after the dedicated headers, which it
  replaces (one warning a run); **every `bru.sendRequest` to the provider
  wraps its headers in `withTrace()`** (`trace-context.test.js` scans for
  it; it never throws and logs nothing, and a test pinning such a request's
  exact headers must expect its `traceparent`). The module logs through the
  global `validationLogger` when one is set: requiring `displays.js` replaces
  a test's own logger. The flow is `__traceUuid`, cleared in the /versions list only, **never
  in the parser's or the sub-run's reset**: those run inside 01's own script,
  after the collection-level script started the new trace. Test Framework
  `traceContext: { send, sampled, tracestate }` (absent = sampled, no
  tracestate); the tracestate template takes `{{traceId}}`, `{{uuid}}`,
  `{{parentId}}` only, checked against W3C's grammar by
  `traceContextProblem()` at the three framework writers
  (`public/js/trace-context.js`, shared by page, server and tests). The runner
  writes `runSettingsOf()` as `__traceContext`, the template already parsed:
  **no `{{` may reach Bruno**. The server's own calls add
  `withTraceHeaders(headers, traceSettingsFor(companyId))` at each fetch (a
  trace per request). The trace start line uses 🔗: 🧭 is the runner's
  offer-option report marker.
- **Access is asked, checked twice, then given; no company list is public**
  (1.11.465, maintainer decision 2026-11-05; replaces #449's dropdown).
  `utils/accessRequests.js`, table `access_request` (migration 49, one open
  request per e-mail): a visitor sends name, e-mail and the company *typed*
  (`POST /v1/auth/register/request`, the same answer whatever exists; an
  e-mail with an account gets nothing), confirms the e-mail by a click
  (`/register/confirm`, no account, no password), an administrator places it
  in a top-level company or refuses it (`/v1/admin/access-requests`), a Test
  Manager of that company confirms it as tester or Test Manager, or refuses it
  (`/v1/company/users/access-requests`). The account is made with an unusable
  password and a `password_reset_tokens` link (72 h, `reset-password.html?
  welcome=1`): nobody but its owner knows the password. **The administrator
  alone creates only the first Test Manager** of a company with none, and only
  with `first_test_manager: true`; it approves a user left `pending` by the
  old flow only there too. Notices go through `sendAccessNotice()`, never
  awaited: Manage Users' *Access Requests* card is the reliable signal.
  A refused request is deleted (the audit log keeps it).
  **The confirmation e-mail carries nothing typed** (1.11.480: it goes to an
  address nobody confirmed); a confirmed request is not replaced
  (`createRequest()` in `accessRequests.js`).
  **The two public forms count their e-mails per address** (#1497, 1.11.604,
  migration 68; maintainer 2026-11-30). A request that is not confirmed
  **gives way** to what is typed now (before, a first request typed by
  anyone held the address for a day): a new link, three e-mails a day per
  address (`access_request.mails`, `mails_since`); past that nothing is
  sent, but what is typed is kept and the last link stands for it, which is
  why `register/check-token` answers the name too and the page shows it.
  The reset form sends an address three e-mails an hour
  (`users.reset_mails`, `resetLinkFor()`), and deletes only reset links
  (`password_reset_tokens.welcome = 0`): **an invitation's link is never
  undone by the form**, and a password chosen with either link deletes every
  link of the account. **A new address is plain ASCII**
  (`utils/emailAddress.js` `isPlainAddress()`, in the four validator chains
  where an address comes in and in the administrator's e-mail change); the
  sign-in and the reset form take any address, so an account made before
  keeps working. A test of either form that sends more than five requests
  sets `trust proxy` and an `X-Forwarded-For` per request: the forms' own
  limit is per IP address.
  **The administrator sees unconfirmed requests too** (1.11.469): greyed,
  with their link's expiry (`link_expires_at`, never the token), refuse
  only, and no e-mail to an address nobody confirmed.
  **Invitations, not passwords** (1.11.466): `POST /v1/admin/users` and
  `POST /v1/company/users` refuse a password and call `invite()`; an
  administrator's invitation into a company with a Test Manager becomes an
  assigned request (`placeInCompany()`, 202). **A first Test Manager only
  into a new company** (`isNewCompany()`: no user, run, framework, Test
  Data, finding or data file, **and no provider**, #1460: a provider is a
  company of its own, with its own runs and files), for an invitation and
  an access request:
  otherwise the administrator could empty a company and bring in its own.
  On a company account the administrator changes no e-mail, moves no one
  into a company and names no Test Manager where one is
  (`companyAccountRefusal()`, 409), and neither sets nor receives a
  password (`reset-password` / `generate-reset-link` 403; `send-reset` mails
  the owner). **The password and the e-mail of every account are its
  owner's since 1.11.592** (#1460): `reset-password` answers 403 whatever
  the role, an e-mail change 409 for a certifier or an administrator too,
  and `generate-reset-link` only answers on a server with no mail server
  configured (`isSmtpConfigured()`), for a platform account. A company
  account is not made a certifier or an administrator (409: it would leave
  its company's rules; the person is invited as one), and the owner of a
  platform account is told when its role changes (`roleChangeNotice()`,
  never awaited). A new admin route that acts on someone else's account
  goes through `companyAccountRefusal()`, or says why it need not.
  **A Test Manager changes no account's e-mail either** (1.11.472,
  `PATCH /v1/company/users/:id` 409; the same e-mail passes). Certifiers, like administrators, belong to the platform
  company (migration 50), named UIC since 1.11.467 (migration 51; slug
  `platform-root` unchanged). **Two companies never share a name** (1.11.470,
  `nameTaken()` in `admin.js`, any case; providers excluded; keeping one's own
  name passes). `denyAdminAndCertifier`/`requireTestManager` live
  once in `api/helpers/shared.js`.
- **Stop-place lookup via a cached OSDM `GET /places` bulk download** (#450,
  2026-07-01). `places_cache` (one row/company, plaintext JSON — places are
  public reference data, not credentials) is populated on demand by
  `POST /v1/company/places/refresh` (test_manager only), which pages the
  vendor's `/places` endpoint via a new shared `utils/osdm-client.js`
  (`osdmGet` + `buildTesterHeaders`, factored out of the pre-existing
  discover-timetable vendor-call pattern in `company-test-resources.js`).
  `GET /v1/company/places?q=` does server-side ranked full-text filtering
  (name-prefix first). The scenario editor's `attachPlaceAutocomplete()`
  (lazily wired via a single delegated `focusin` listener on
  `[data-place-lookup]`) drives a typeahead on every origin/destination URN
  field — selecting fills the field with the place's URN; manual typing
  still always works, this is a pure assist. **Train Details takes any URN**
  as stations and operator (#1116, `isUrnRef()` in `scenarios.js`): OSDM's
  `StopPlaceRef` and `CompanyRef` are plain strings, and providers use
  schemes of their own (`urn:x_cze:cisjr:…`, `urn:x_bileto:code:…`).
- **An answer is looked at before anything reads it, and what is kept of a
  run names no secret** (#1467, 1.11.595 / OTST_V2.0.276).
  - **Bruno runs a request's own after-response script before the
    collection's** (its default "sandwich" order; `scripts.flow: sequential`
    would reverse it for everything, which the collection's script does not
    allow), and a script that throws ends them all. So **the first line of
    every request file's after-response script is**
    `if (require(bru.getEnvVar("library_base") + "answerThreats.js").answerRefused(res, req)) return;`
    (`bruno-request-files.test.js` fails without it; `bruno-answer-refused.test.js`
    runs each real script with a hostile answer). The collection's own look
    (`checkAnswerThreats`) stays first in its script, and does not repeat a
    refusal (`__answerRefusedAt`). A new request file starts with that line.
  - On a refused answer the step's own checks are not made: the three
    `SIM_FAULT_ATTACK_*` scenarios have fewer checks, one failed each.
  - **The look reads what a script reads** (#1560, OTST_V2.0.283;
    collection only, the server's three kinds unchanged).
    - `stringsOf()` is the text of a body or of headers: every key and
      string, as they are (nothing escaped), in the answer's order, each
      apart from the next as in JSON text, by a loop with a stack and a seen
      set. **Never `JSON.stringify` there**: the look reads the strings as a
      script reads them, whatever the depth of the value. Bytes are read as
      UTF-8 text.
    - `lookAtBody()` also reads what a text decodes to as JSON, four times
      at most: the engine decodes an answer once, and a script that sends a
      request decodes a text answer once more.
    - Template text is looked for in every header's name and value. **Markup
      is looked for in the body only**: a `Link` header holds angle
      brackets, and a false positive suspends a provider's endpoint.
    - **An answer that cannot be read, or a look that fails, is refused**
      (kind `template`, "the answer could not be read"). `threatOf()`
      throws when the look fails; the three callers go through
      `threatOrNotRead()`. No answer at all is not a refusal. So **the look
      must not throw on any form an engine gives**: a new form is a test
      first.
    - **The collection's after-response quotes nothing of a refused answer**
      (`_answerRefused`, true until a look found nothing): H1 says "not
      quoted", H2 is not made. A new check there that quotes the answer does
      the same.
    - The parameter check's probes get `stopOnScriptAnswer()` like every
      request sent from a script. That request is on no scenario's path: its
      script is run by `bruno-answer-refused.test.js`, as the collection's
      own after-response is (up to `// ── #736`).
    - **A change to the look is proved twice**: the replay (no difference on
      the 221 `_38` scenarios), and faults, one at a time in the new code,
      each in a copy of the tree and a Jest process of its own, unchanged
      copies as a control (the tests that name the module:
      `bruno-answer-threats`, `bruno-answer-refused`,
      `bruno-request-files`, `trace-context`).
  - **A token and a credential are text**: `resolveAccessToken()` refuses a
    token holding `{{`; `credentialsInput.js` refuses it in every field but
    the custom token request (the server fills that one in); the runner
    refuses a run on such a stored value (`refusedTesterValues()`).
  - **Lines and checks are kept masked**: `worker/runLineSecrets.js` holds a
    run's access token (renewed ones too), subscription key, extra credential
    and run secret while it goes on (`holdRunSecrets()` in `processEnvOf()`,
    forgotten in `executeRun()`'s `finally`); `logEvent()` and `storeCheck()`
    mask them. A new value handed to a run's processes is held there too.
  - **A company's dedicated headers are masked in what is kept**, by name and
    by value: `runDedicatedHeaders()` (`structureResults.js`), and in the
    reports `reportGenerator.js` (`_dedicatedHeaders()`, from `__extraHeaders`)
    which notes the names in its capture (`meta.maskedHeaders`) for
    `mergeReport.js`, a process without the run's variables.
  - To regenerate a few sections of *Checks by scenario* from a partial
    recording, take their head from `describeRecording()` and keep their
    distinctive checks (counted over every scenario).
  - **A heredoc in a Bash command halves doubled backslashes**, and a command
    over about 8 KB fails to parse: write regular expressions with care in
    test files made that way (or compare plain strings).
- **A browser's session is the httpOnly cookie alone** (#1466, 1.11.594).
  - **The cookie's name and attributes are `utils/sessionCookie.js`**:
    `__Host-oscar_session` in production (Secure, `Path=/`, no `Domain`: only
    OSCAR's own host can set it), `oscar_session` elsewhere (plain http, where
    a browser refuses the prefix). The earlier name is not read in
    production. Read the cookie through `sessionTokenOf(req)`
    (`middleware/auth.js`), set and clear it through `setSessionCookie()` /
    `clearSessionCookie()` (`helpers/sessions.js`): never by name.
  - **No page keeps or sends the session token.** `nav.js` removes a stored
    `oscar_token` on every page; `authHeaders` in `admin.js` and
    `scenarios.js` is empty. An answer that renews the session of a signed-in
    user sets the cookie and carries no `token` (`renewedSession()` in
    `me-mfa.js`); only the sign-in answers do, for tools. **A new route that
    issues a session to a signed-in user does the same.**
  - **A write names OSCAR's own origin, or none** (`middleware/sameOrigin.js`,
    ahead of the body parsers): the `Origin` of a POST, PUT, PATCH or DELETE
    must be the host asked (`Host`, `X-Forwarded-Host`), `APP_URL`'s, or one
    of `ALLOWED_ORIGINS`; hosts are compared, not schemes. No `Origin` passes
    (not a browser), unless `Sec-Fetch-Site: cross-site`. `SameSite=Strict`
    does not stop a page of another host of the same domain: this does.
  - **A form body is read by `POST /v1/api/oauth/token` only.** A new route
    that takes a form mounts its own `express.urlencoded`.
  - **A file a run wrote is served through `asRunDocument(res)`**
    (`utils/runDocument.js`): `sandbox` in its policy, so an origin of its
    own and no script. There `'self'` is no longer OSCAR: an HTML report must
    hold what it shows. `withInlineIcon()` puts the one image the collection's
    report loads (`/oscar-icon.svg`) in the document; a test fails when the
    report writes another `<img>`.
  - **To check pages in a browser** on a throwaway server: sign in through
    the form (seed users with a real bcrypt hash), or in development set
    `document.cookie = 'oscar_session=<a JWT signed with the stored secret>'`
    and `localStorage.oscar_user`. Production mode works on
    `http://localhost` (Chromium takes a `__Host-` cookie there). With
    `MSYS_NO_PATHCONV=1`, curl writes to `nul`, not `/dev/null`.
- **The session secret and the link tokens are not in the database in
  clear; the two public forms answer first** (#1477, 1.11.598).
  `utils/sessionSecret.js` keeps `JWT_SECRET` in `server_config` under
  `colEncrypt()`: `load()` at start (`made` / `converted` from a clear value /
  `replaced` when this `ENCRYPTION_KEY` cannot read it / `read`),
  `replace(by)` for the rotation route. **A test or a script that needs the
  secret reads `process.env.JWT_SECRET` in the server's process, never the
  table.** `utils/linkTokens.js` `keptToken()` is the SHA-256 every writer
  stores and every reader looks up for `password_reset_tokens.token` and
  `access_request.token` (migration 64 converts the rows of before, by
  length: a UUID has 36 characters, a hash 64). **A test reads a link where
  the server hands it to the mailer** (`tests/helpers/sent-links.js`
  `watchSentLinks()`: `AccessRequests.noticeActivated`,
  `mailer.sendPasswordResetEmail`), never from the table. `POST
  /v1/auth/register/request` and `/password-reset/request` call `res.json`
  with the generic answer, then do everything in `afterAnswer()`
  (`setImmediate`): the user lookup, the row, the mail. No 503 any more: a
  mail that fails is logged, and an access request that was not sent is
  dropped (`dropUnsent()`). Development with no mail server is the one
  exception (`linkIsAnswered()`: the link is the answer). Tests wait with
  `authRouter._afterAnswers()`. **The sign-in pause (#1421) is unchanged**:
  its rules are the maintainer's (a reset is the only way to lift it).
- **Small rules from the review's low findings** (#1482, 1.11.599):
  - **A link in an e-mail is `linkTo(req, '/page.html')`** (`helpers/shared.js`):
    `APP_URL`, never the request's host in production (no `APP_URL` there =
    no link). `link-to.test.js` counts the `req.get('host')` left.
  - **Every refusal of `GET /data/<name>` is 404**, a company's like a
    provider's, on both ports.
  - **A finding's `created_by` is the signed-in person**; a body's
    `createdBy` is a source label, stored as "label (entered by e-mail)".
  - **A shared run** (#901): a text field added to a route it reaches goes
    through `sharedTextOf()` (checks and requests: `shownTexts()`), and the
    distributor's name written into a file goes through `nameAs(name,
    'html' | 'json')`.
  - **A test request's answer reads what the account may still read**
    (`batchesOf(row, user)`): no deleted run, a provider it was taken off is
    `withdrawn` and makes the request `incomplete`.
  - **`cleanTokenError()` masks every form of a saved secret**
    (`secretForms()`: URL-encoded, base64, the Basic pair); any line that
    quotes a token failure goes through `tokenErrorText()`.
  - **A route that asks the account's password counts it in the sign-in
    pause** (`passwordRefusal()` in `me-mfa.js`: `LoginLock.beginAttempt()`,
    `finishAttempt()`, `tellOwner()`); never a bare `bcrypt.compare` there.
- **A session follows the stored user** (1.11.455). `sessionUser()`
  (`middleware/auth.js`) reads the user at each request: missing, not
  `active`, another role or company than the token's, or a token signed
  before `users.sessions_valid_after` (migration 46) is a 401. Any new code
  that changes a password, role or company sets `END_SESSIONS_SQL` in the
  same UPDATE. **A test token must stand for a stored user** with that role
  and company, or the route answers 401.
- **Two-factor authentication** (#1414; maintainer 2026-11-23: required for
  administrators, offered to every other account, TOTP, no recovery codes:
  another administrator resets it, a command on the server for the last
  one; a QR code without dependency). **PR 1 (1.11.577)**:
  `utils/totp.js` (RFC 6238, base32, `otpauth://`; `verifyCode()` takes one
  step either side and never a step at or before `lastStep`) and
  `utils/qrCode.js` (byte mode, level M, versions 1–40, SVG / `data:` URL),
  pure, unused until PR 2. `qr-code.test.js` compares all 40 versions and 8
  masks with segno through `tests/helpers/qr-reference.json`, made by
  `scripts/qr-reference.py` (not run by CI; segno on `PYTHONPATH`). **segno
  1.6.6 adds a 0x00 codeword when the stream ends on a byte boundary**
  (`8 - length % 8` without `% 8`); the script puts that right, so regenerate
  through it, never with plain segno. The auto-chosen mask is not compared:
  encoders read penalty rule N3 differently.
  **PR 2 (1.11.578): the flow.** `api/helpers/mfa.js`: after a right
  password `/v1/auth/login` answers `{ mfa: 'verify' | 'setup', mfa_token }`
  for an account with a factor or a role in `REQUIRED_ROLES`
  (administrator); `/v1/auth/mfa/verify`, `/mfa/setup`, `/mfa/setup/confirm`
  go on. **The challenge is signed with an HMAC of `JWT_SECRET`
  (`oscar-mfa-challenge-v1`) under audience `oscar-mfa`**: never a session,
  and a session never a challenge. Sessions are made by
  `api/helpers/sessions.js` `issueSession()` only (moved out of
  `routes/auth.js`); one that went through the factor carries `mfa: true`,
  and **`sessionUser()` refuses a session without it when
  `users.mfa_enabled_at` is set**. It is not checked by role on purpose: 34
  test files sign administrator tokens without it. Migration 62 ended the
  administrators' sessions instead, and the sign-in is the only path to one.
  `checkCode()` reads the row again and keeps `mfa_last_step` (no code
  twice). A malformed code does not count. **Wrong codes are paused under
  the rules of the sign-in's pause** (#1493, 1.11.603, migration 67;
  maintainer 2026-11-30): `checkAgainst()` reads and writes a state of
  `utils/loginLock.js` (the tenth wrong code answers 429 with `lockedNow`,
  doubling to 24 h, `Mfa.tellOwner()`). The count is the account's
  (`users.mfa_failures…mfa_lock_level`), or the browser's own
  (`known_browser.code_*`) **only when that browser signed in with a code**
  (`browser.codeProved`, set by `issueSession(…, { mfa: true })`): a browser
  known by a password or by a reset would otherwise give a fresh count of
  codes to whoever can reset the password. For the same reason **a password
  reset lifts no pause of the codes**, and the browser that carries a reset
  keeps its row (`forget(address, { except })`). Only time or
  `removeFactor()` lifts it (`forgetCodes()`; the CLI runs
  `FORGET_BROWSER_CODES_SQL`). `checkCode()` and `confirmSetup()` take
  `{ browser, nowMs }`. Pinned by `code-pause.test.js` (twelve mutations). `/v1/me/mfa` (+ `/setup` with the
  password, `/confirm`, `DELETE` with password and code). Turning the factor
  on or off ends the sessions and answers a new one. **A wrong password or
  code answers 403, never 401** (nav.js signs out on 401). Admin
  `POST /v1/admin/users/:id/mfa/reset` (audit `mfa_reset:<email>`, e-mail
  `sendAccountNotice()`). `src/cli/reset-mfa.js` for the last administrator
  opens the database alone (`utils/mfaReset.js` holds the SQL both use).
  Pages: `public/js/mfa-setup.js` (DOM only, a QR used only when it is an
  SVG `data:` URL of base64), the sign-in steps in `index.html`,
  `account.html` (the e-mail in the menu bar), the *2FA* badge and *Reset
  2FA* in `admin.html`. **Ending sessions works to the second**: a token
  signed in the second they end stays valid, as for a password change. The
  tests wait for the next second (`nextSecond()` in `two-factor.test.js`).
  CI: `OSCAR_Deploy/kubernetes/ci/totp.sh` (RFC 6238 in bash) lets
  `smoke.sh` set up the first administrator's factor (its secret goes in the
  account file) and `check-monitoring.sh` sign in with it.
  **The app's entry names the server** (#1418, 1.11.580): issuer
  `OSCAR (<host>)` from `APP_URL` (`issuerFor()`; `OSCAR` alone without it
  or for a host that is not a plain name, an IPv6 address holding colons).
  `otpauthUri()` writes every value with `encodeURIComponent` (a space
  `%20`, as the Key Uri Format's own example), never `URLSearchParams`'
  `+`. Nothing is stored: an entry made before keeps the name `OSCAR`.
- **The sign-in is locked per e-mail address** (#1421, 1.11.581; maintainer
  2026-11-24): ten wrong passwords in 15 minutes lock it 15 minutes,
  doubled within a 24-hour series, 24 hours at most; every password is
  refused meanwhile, before bcrypt runs. Rules `utils/loginLock.js` (pure),
  table `login_lock` (migration 63, SHA-256 of the address, `expires_at`)
  in `api/helpers/loginLock.js`. **An address without an account is counted
  the same way and must answer the same** (a test compares statuses, waits
  and bodies): never answer from whether the account exists. An attempt is
  counted at `beginAttempt()`, before the `await`, and taken back by
  `finishAttempt(ok)`, so attempts in flight cannot pass the limit. Only a
  password reset carried through lifts it (`clearLock()`).
  **A browser that has signed in to the account has a count of its own**
  (#1487, 1.11.600, migration 65; maintainer 2026-11-30, who keeps "no lift
  by an administrator"). Cookie `__Host-oscar_browser`
  (`utils/browserCookie.js`: one random token per account, five at most, 90
  days from the last sign-in; no access), table `known_browser` (SHA-256 of
  the token and of the address, and the count's own columns),
  `api/helpers/knownBrowsers.js`. `issueSession()` keeps the browser
  (`remember()`, which never throws), so a password alone never does when a
  code is asked. **Every `beginAttempt()`, `finishAttempt()` and
  `tellOwner()` takes `{ browser }`, what `KnownBrowsers.of(req, address)`
  answered**, looked up before any account is read and the same way for an
  address without one; a new route that asks the password does the same. A
  reset calls `clearLock()`, `forget()`, then `remember()` for the browser
  that carried it through. An account keeps twenty browsers, those that
  never came back with their cookie going first (`trim()`). Pinned by
  `known-browsers.test.js`: nine changes that each take a rule away fail it.
- **A run's secret works from the run only; an answer meant to attack OSCAR
  stops the run** (1.11.458 / OTST_V2.0.249, 1.11.460 / OTST_V2.0.250).
  `fromThisMachine()` (`server.js`): the two loopback routes take
  `X-OSCAR-Run-Secret` only from 127.0.0.1 / ::1 with no forwarding header.
  `library-bruno/answerThreats.js`, first in the collection's after-response,
  refuses an answer holding `{{` (Bruno would fill it in with its variables,
  the data file and `process.env` included, in the next request), markup
  meant to run in a browser, or a redirect to a loopback / private address:
  one failed check, one `[INTRUSION] tag=<tag> kind=<kind> step=<request>
  [ERROR] …` line, `stopExecution()`. **The tag is the run's own**
  (1.11.478): the runner writes a random `__intrusionTag` in the environment
  file, and `onIntrusionLine()` acts only on a line carrying it, so a
  scenario's name or an answer that prints the mark changes nothing. Checks use `.to.equal(true)`, never a getter
  (Sonar S905). The runner hands that line to `utils/intrusion.js`
  `onIntrusionLine()`: a `security_event` (migration 47, never the answer),
  the endpoint suspended (`companies.endpoint_suspended_at`; `POST /v1/runs`
  409, a queued run refused) until a Test Manager resumes it or saves another
  endpoint, the company's cached tokens dropped, an audit line, an e-mail to
  the administrators. Simulator faults `attack.*` and their `SIM_FAULT_ATTACK_*`
  scenarios prove it end to end.
  **A script-sent request's answer gets the same look** (1.11.475 /
  OTST_V2.0.253, `stopOnScriptAnswer()`): a new `bru.sendRequest` to the
  provider calls it on its answer and uses nothing when it answers a threat.
- **Credentials go to the endpoint they were saved for** (1.11.462).
  `tester_credentials.credentials_endpoint` (migration 48) is the endpoint's
  origin at the save; `credentialsEndpointProblem()`
  (`utils/credentialEndpoint.js`) makes `resolveAccessToken()` refuse when the
  company's endpoint now has another origin, so a changed endpoint never
  receives a tester's token or static credentials until the tester saves
  again. Any new path that sends a tester's credentials goes through
  `resolveAccessToken()`. Changing the endpoint drops the company's cached
  tokens. **Credentials saved while there was no endpoint are tied to
  none** (1.11.479): refused once an endpoint is set, until saved again
  (never tied at first use: whoever sets that endpoint would get them). Test
  fixtures that insert credentials call `tieToEndpoint()`
  (`tests/helpers/credentials.js`, also in `credentialsAsMigrated()`).
- **An administrator manages companies, not their tests** (1.11.463,
  maintainer decision). It creates, renames and deletes companies and users,
  and never starts a run on a company (`POST /v1/runs` and `/preview` 403,
  the runner refuses its queued runs, `credentialsFor()` has no fallback to
  its own set) nor reads or changes `GET` / `PATCH /v1/company`. Its company
  list names no endpoint. A new route that touches a company's test set-up
  refuses administrators (`denyAdminAndCertifier()`). **Deleting a company
  is `purgeCompany()`** (`utils/companyPurge.js`): every table with a
  `company_id` column, read from the schema, plus the rows of its runs and
  findings, provider links, pending registrations and data files; the
  audit line is written under no company (a line naming a deleted company
  is not kept). **A new slug renames the data files** (1.11.471,
  `utils/datafileRename.js`, under the data file lock; old names renamed at
  start by `alignDatafileNames()`).
  **Deleting an account is `deleteUserAccount()`** (`utils/userDeletion.js`,
  1.11.468), for the administrator and the Test Manager: its runs go by
  cascade, so every table that cascade reaches needs an index on its key
  (`run_assertions.suite_id` had none: the deletion held the server for
  minutes, a 504). `user-deletion.test.js` fails on a new unindexed one.
- **The mail server's settings are the server's environment's; no page
  writes them** (#1363, 1.11.565, maintainer decision 2026-11-22: the mail
  server is part of the deployment). `utils/mailSettings.js` (pure):
  `MAIL_KEYS` are the six `SMTP_*`; once the environment names a mail server
  (`SMTP_HOST`), `getConfig()` (`db.js`) answers each of them from the
  environment, a missing one being its default, never the stored value. With
  none in the environment, the values an earlier version saved from Server
  Config are read as before (`stored`), so an upgrade stops no e-mail.
  `PATCH /v1/admin/config` looks at a mail key before anything is stored or
  removed: sent as it is shown (a page from before sends every field) it
  asks for nothing, else it is refused and audited
  (`config_mail_change_refused`). `GET` marks them `read_only` and gives
  `server_info.mail_source` / `mail_replaced` / `mail_warnings`; the page
  draws them with ids `cfg-shown-<KEY>`, which `saveConfig()` does not
  collect. **A save answers `configView()`, the view a read gives**: never
  build that answer from `getConfig()` directly (a sensitive value is
  masked in one place, `shownValue()`). A first start copies no mail setting
  of the environment into the database. **An `.env` may still hold the mail
  server of a first installation**: `replacedByEnvironment()` names the saved
  settings it replaces (start line, page), names only. A new setting that
  decides where OSCAR sends something belongs to the environment the same
  way; `mail-settings.test.js` lists the files of `src/` that write
  `server_config`, and a new writer fails it.
- **The bootstrap route creates the first administrator only** (#1365,
  1.11.566). `POST /v1/auth/bootstrap/platform-user` is the one route that
  makes an account with a password sent, on the word of
  `PLATFORM_BOOTSTRAP_TOKEN`. Once an *active* administrator exists
  (`utils/bootstrapToken.js` `administratorExists()`, the status
  `sessionUser()` asks) it answers 409 and creates nobody, for a certifier
  too; with none it works, which is the way back in for an installation
  locked out. The order is fixed and tested: the token (401), then the
  administrator rule, then the body. A refusal is audited
  (`bootstrap_refused:administrator_exists`). A token still set is said at
  each start and on Server Config (`server_info.bootstrap_token_set`). The
  guides had promised this behaviour for months while the code answered for
  as long as the token was set: **a guide that states what a route refuses
  needs a test of that refusal**. Tests that need an administrator insert the
  row; only `auth-routes.test.js` and the kind CI's `smoke.sh` call the route.
- **An API account's assertion is timed on OSCAR's clock, and its token
  names its key** (#1367, 1.11.567). `lifetimeRefusal()`
  (`utils/clientAssertion.js`): `exp` at most `MAX_LIFETIME_S` +
  `CLOCK_TOLERANCE_S` after the check, an `iat` not later than the
  tolerance. **Never bound a lifetime by two values the caller writes**: `exp
  − iat` alone let an assertion with no `iat` live for years, and
  `jsonwebtoken` checks neither a future `iat` nor a maximum life unless
  asked. A token carries `key`, the id of the account's key that signed the
  assertion; `accountOf()` (`middleware/apiCaller.js`) refuses it once that
  key is revoked, so revoking a key ends its tokens and leaves the other
  key's. A token without `key` is one from before, good for its quarter of
  an hour. In a test, `jwt.sign()` writes its own `iat` unless
  `noTimestamp`, and with `noTimestamp` it removes one given: sign with
  `noTimestamp: claims.iat === undefined`. The token endpoint takes 30
  requests a minute from an address: a test file that asks many tokens is a
  file of its own.
- **An account has a ceiling of runs waiting** (#1369, 1.11.568).
  `waitingRoomRefusal(userId, wanted)` (`helpers/runLaunch.js`): the runs of
  one person or one Company API account that are QUEUED or RUNNING, all
  companies together, plus those asked, must not pass
  `MAX_WAITING_RUNS_PER_ACCOUNT` (Server Config, 5,000; the code's default
  and the schema's are pinned by `waiting-runs-ceiling.test.js`). Refused
  with 429 `{ waiting, wanted, limit }` **before anything is queued**: in
  `POST /v1/runs` after the codes are known, in `POST /v1/api/test-requests`
  on every provider's runs together and before the `test_request` row, so
  the Idempotency-Key is not used up. **A new route that queues runs calls
  it.** A rate limit on a route says how often it is called, not how much is
  waiting: the two are different limits. The count is `INDEXED BY
  idx_runs_active` with that index's exact `status IN ('QUEUED',
  'RUNNING')`: left to itself SQLite takes `idx_runs_user_id` and walks the
  account's whole history.
  **A company has a ceiling too** (#1489, 1.11.601): the third argument,
  `waitingRoomRefusal(userId, wanted, companyId)`, adds the runs waiting
  for the company's family (the distributor and its providers,
  `waitingRunsOfCompany()`), whoever launched them, under
  `MAX_WAITING_RUNS_PER_COMPANY` (10,000). The account's ceiling answers
  first; the 429 says which in `of` (`account` / `company`). A launch route
  that names no company is held to the account's ceiling only: name it.
- **A key of the API follows whoever deposited it** (#503, #1489,
  1.11.601). `depositorStands(userId, companyId)`
  (`api/helpers/keyDepositor.js`): an active Test Manager who
  `canUseCompany()` the key's company, read at each use. A read-only API key
  (`middleware/apiKey.js`) and a Company API account's public key use it: in
  `api-oauth.js` `keysOf()` (an assertion signed with such a key is an
  unknown key's, the same `invalid_client`) and in `apiCaller.js`
  `keyStillActive()` (a token already obtained stops too). Nothing is
  revoked: the keys list answers `state: 'not_usable'` with a note, and a
  Test Manager revokes the key and deposits it again. **A new kind of key
  or credential a Test Manager deposits for a machine goes through it.**
- **A JSON body is 1 MB at most; the data file save reads its 5 MB after its
  authorisation** (#1371, 1.11.569). `utils/bodyLimits.js`:
  `generalJsonParser()` is the public app's only JSON parser and skips one
  request, `PUT /v1/company/datafile/json` (`isDatafileSave()`), whose own
  `datafileJsonParser()` sits in the route after the limiter and
  `authorizeDatafileWrite()`. **A new route that needs a larger JSON body
  gets a parser of its own after its authorisation, and its path in
  `isDatafileSave()`'s place**; `body-limits.test.js` lists the users of
  `datafileJsonParser()`. A test app whose own `express.json()` already read
  the body makes the route's parser a no-op, so route tests are unchanged.
  **supertest resets a request still being sent when an early answer comes**
  (`read ECONNRESET` for a 20 MB body refused before it is read): a real
  client gets its answer; test such a case with `app.listen(0)` and `fetch`.
  `ALLOW_PRIVATE_TARGETS` is said at each start and on Server Config
  (`server_info.private_targets_allowed`), with the bootstrap token's and the
  mail settings' notes: **a setting that turns a protection off is shown
  while it is on.**
- **An answer whose size OSCAR does not choose is read through
  `utils/boundedBody.js`** (M5 of the #221 review, 1.11.619).
  `readBody(res, max)`: the whole answer, a longer one an error with code
  `ANSWER_TOO_LARGE`. `readStart(res, max)`: its first `max` bytes, never an
  error for its size (the test of saved credentials). What is past the size
  is not downloaded. A caller with words of its own for an answer too large
  reads the code (`simulatorAdmin.js`, `aiConnector.js`); none holds a
  reader. Until then three services each had one, and an answer of exactly
  the size was refused by one of them. `bounded-answers.test.js` fails on
  `getReader(` in another file of `src/`, and on a file that calls `fetch(`
  without the module (but `alertmanagerConfig.js`: OSCAR's own
  Alertmanager). **A new call to another system reads its answer through
  it.** `OSCAR_MCP` keeps a reader of its own: a package with no dependency
  on the server. **In a fault campaign, a Jest failure that quotes a whole
  answer (64 MB here) overflows `spawnSync`'s buffer, and the status `null`
  reads as a run that hung**: write Jest's report with `--outputFile`.
- **A credential header is masked alike in three places, and a test holds
  them together** (M5 of the #221 review, OTST_V2.0.286). The server's
  `reports/structureResults.js` (the Report Builder), the collection's
  `reportGenerator.js` (the report of the run, in Bruno's sandbox) and
  `mergeReport.js` (the merged report, a script of its own) cannot share a
  module. `credential-masking-parity.test.js` lifts the list of names, the
  marker and the function from each file's text and asks that they answer
  alike; it runs the real `mergeReport.js` in a folder of a moment, and
  fails on a fourth copy. **Change the three, or none.** Until then the
  merged report did not name `Requestor` and showed it another way.
  `mergeReport.js` masks by name only: its process holds none of the run's
  values. `worker/runLineSecrets.js` masks a run's log lines, another form
  on purpose. **A request Bruno skipped is in its report with the headers
  its file declares**, templates as written (`Requestor: {{requestor}}`):
  the raw runs of a replay hold 84 such headers, none of them sent.
- **A read route names its rate limit in its own chain; `/health` keeps its
  disk checks; the credential fingerprint is keyed** (#1377, 1.11.570). CodeQL
  reads a limit only where the route names it (`router.get(path, limiter, …)`),
  not one set with `router.use()` or in `server.js` for a whole router:
  `GET /health` (`healthLimiter`, 300 a minute), `GET /v1/auth/me`
  (`sessionReadLimiter`, 600, before `requireAuth`), `GET
  /v1/runs/:id/artifacts/:aid` (`artifactReadLimiter`, 300), `POST
  /v1/auth/logout` (`signOutLimiter`, 300, before `requireAuth`; 1.11.617).
  **The sign-out's limit is its own, never the sign-in's**: counted with
  `/login` it halved the sign-in budget of testers who switch accounts.
  `sign-out-limit.test.js` holds both ways, in a file of its own since it
  uses the limits up. `utils/healthChecks.js` `diskChecks()` keeps the data
  folder's write test and the free space for `KEEP_MS` (10 s, under the
  shortest probe period). **An answer anyone can read carries an error's code
  (`errorCode()`), never `err.message`**: the words can hold a path, and go to
  the log. `utils/credentialFingerprint.js`:
  `tester_credentials.cached_token_cred_fp` is `v2:` + scrypt salted with a key
  derived from `ENCRYPTION_KEY`, awaited (Node's thread pool, `COST` N 1024,
  2 ms). An HMAC there is still `js/insufficient-password-hash` for CodeQL,
  which reads a field named `oauth_*` as a password and any `createHash` /
  `createHmac` as a fast hash. A fingerprint of an earlier version never
  matches, so the token is asked again once (`isCurrentForm()` chooses the log
  line). **`access-token.js` held a raw NUL**: an editing tool had stored the
  typed escape as the character, git read the file as binary and showed no
  diff. Make such a character with `String.fromCodePoint()`;
  `credential-fingerprint.test.js` refuses a NUL in any source file, and a raw
  replacement character (U+FFFD, #1412): SonarCloud's scanner takes one for a
  wrongly decoded file and shows "problems with file encoding" on the project;
  its log names the file (`Invalid character encountered in file …`). **In Git
  Bash an argument that starts with `//` loses a slash** (MSYS path
  conversion): `export MSYS_NO_PATHCONV=1` before passing a comment line as an
  anchor. **On a pull request CodeQL reports on the changed lines only**
  ("Persisted N diff range(s)"); the whole reading is `main`'s next analysis.
- **A run's warning lines are read through `api/helpers/runWarnings.js`,
  never from `run_events` directly** (#1383, 1.11.571). The log's writer
  (`runLog.js` `writeLine()`) writes a line of level `warn` a second time in
  `run_warning_lines` (`event_id` = the id of its `run_events` row, same
  transaction, same stored text), and the runner sets `runs.warn_lines_kept`
  in the statement that starts the run (migration 61, default 0).
  `warningRowsOf(runIds, limit)` (500 runs a call at most) and
  `warningRowsOfBatch(companyId, batchId, statuses, limit)` read a marked run
  from that table, any other from its log, and merge by the log line's id:
  the same rows and order as `… WHERE level = 'warn' … ORDER BY id LIMIT ?`,
  which `run-warnings.test.js` holds against the old statements on drawn
  data. **A new reader of warnings goes through the helper**, or it walks
  whole logs again (1.9 s against 48 ms for 300 runs on the bench). **The
  runs of before are not copied and `run_events` gets no index**: it is the
  largest table (the #1295 rule). `FINISHED` in `batchFailures.js` is a
  `Set`: a helper that takes it spreads it (`statuses.length` was undefined,
  "column index out of range"; a scratch call with an array had passed).
  **A file of the collection is parsed once per version by
  `utils/keptJsonFile.js` `keptJson()`** (moved out of `catalogueSource.js`),
  frozen, and the same object comes back while the file is the same:
  `referenceStore.js` keeps a reference's version under its two objects, and
  the references share the catalogue's parsed data file.
- **`canUserSeeRun()` is the only run-visibility rule — route every new
  run-scoped read through it** (`src/api/helpers/run-access.js`, v1.10.0/#60,
  enforced everywhere as of v1.11.194). It returns the run row or `null`;
  `null` means answer **404**, never 403 — several run id spaces are guessable
  (`run_requests.id` is a plain `AUTOINCREMENT` integer), so a 403 confirms
  existence and makes enumeration worth doing. Policy: administrator → always
  `null` (operations role, no test-data read); `certification_user` → only runs
  with `shared_with_certifier_at` set (the company-wide
  `share_reports_with_certifier` toggle was removed in v1.11.15 and is dead
  schema); tester/test_manager → own company; unknown role → fail closed.
  **A tester's runs are theirs** (1.11.477, maintainer decision 2026-11-06):
  a tester reads their own runs and the Test Managers', never a colleague
  tester's (`testerReads()`); lists and aggregates that read runs by company
  add `runScopeSql(user, alias)` (trends, comparisons, coverage, the Run
  page's last-run facets); the queue gives a colleague's run its place only.
  A tester shares their own runs with certifiers (`sharesWithCertifiers()`),
  and only those: **reading is not sharing** (#1458, 1.11.591). A tester
  reads the Test Managers' and API accounts' runs, so the four certifier
  sharing routes also ask `sharesRun(user, runRow)` (a Test Manager, or the
  run's own tester): 403 for a run read but not theirs, and a batch is cut
  to their own runs. A new action on a run a tester may only read needs the
  same question.
  **A whole batch is shared with certifiers** (#1041, 1.11.436):
  `POST`/`DELETE /v1/runs/batch/:batchId/share` over `batchRunsOf()` (each
  run through `canUserSeeRun()`), finished runs only, an earlier share kept,
  one audit event per run (`shareWithCertifier()`, shared with the per-run
  route); the Dashboard's `batchCertifierAction()` asks first.
  **The failure mode to watch for is a second copy of the policy.** `reports.js`
  grew its own — five handlers branching on `isPlatformRole()` or on the literal
  string `'certification_user'` — and each one was a bypass: findings S1/S4 of
  the 2026-09-05 external assessment, fixed in v1.11.194 (PR-01). A literal role
  comparison in a data-read path is the smell; `isPlatformRole()` is for
  *routing* decisions (which query shape to run), never for *authorisation*.
  Note that `canUserSeeRun` returns `SELECT *`, so project the row before
  returning it or the response silently widens.
  **A run shared with another company is read through `canUserReadRun()`,
  never `canUserSeeRun()`** (#901, PR 1 = 1.11.370). A distributor's Test
  Manager links a provider to the company that operates it
  (`provider_operator`, migration 41; `PUT /v1/company/providers/:id/operator`),
  **naming it by its link code, never chosen in a list** (#1491, 1.11.602,
  migration 66, maintainer 2026-11-30): `companies.link_code`
  (`utils/linkCode.js`: twelve characters of a thirty-character alphabet,
  `XXXX-XXXX-XXXX`, made at its first read by `linkCodeOf()`), read by the
  company's own Test Managers at `GET /v1/company/providers/link-code`, and
  typed by the distributor's (`readLinkCode()`: case, spaces and dashes not
  looked at). **No route lists the companies of OSCAR**, as no page does
  since 1.11.465: a new feature that names another company asks for
  something that company gave. A company's answer is built field by field
  (`safeCompany()`, `providerView()`), so the code is in no other answer;
  that company's Test Manager accepts (`/v1/company/run-share-links`), then
  runs are shared one by one or by batch (`run_share`,
  `/v1/runs/:id/share-with-operator`). `canUserReadRun()` (`run-access.js`) is
  `canUserSeeRun()` or a share that counts (`helpers/run-shares.js`
  `sharedViewOf()`: not revoked, link to that company accepted, sharer still an
  active Test Manager of the distributor, reader an active Test Manager of that
  company). **Only read routes call it**: `canUserSeeRun()` also guards
  delete, cancel, certifier sharing and compare, so widening it would let the
  other company change the distributor's runs (a mutation test checks it). A
  run read through a share carries a non-enumerable `sharedView`; the route
  then shows `sharedRunRow()` and passes every text through
  `replaceEmails()` (`utils/sharedRunView.js`): the distributor's users are
  named by the distributor, never by e-mail. A new read route a shared run
  should reach does both; any other keeps `canUserSeeRun()`.
  **The pages (PR 2, 1.11.371):** Providers ("Operated by", and the
  acceptance card for the other side), Dashboard (`operatorShareFor()`,
  `batchOperatorAction()`, every action ending `-operator`; the "Shared with
  your company" list), run page (`showSharedNote()`, no certifier share on a
  shared run). The links and the shared list are read with `X-Provider-Id: ''`:
  they belong to the own company whatever is selected. Re-linking the same
  company keeps its acceptance. Pinned by `run-share-pages.test.js`.
- **Read-only API keys (#503, PR 1 = 1.11.337).** A Test Manager makes a key
  for the company or provider of the request (`company-api-keys.js`,
  `api_key` migration 38; `utils/apiKeys.js` pure). `oscar_<8 hex>_<43
  base64url>`: the prefix finds the row, only the sha256 of the secret is
  stored, the key is answered once by the POST. **A key works under `/v1/api`
  only**: `requireAuth` refuses any `oscar_` bearer with a pointer there, and
  `routes/api.js` ends in its own 404 so a key never reaches another router or
  the page fallback. `requireApiKey` (`middleware/apiKey.js`) reads the
  Authorization header only, answers one 401 for every refusal, and checks at
  each call: not revoked, not expired, creator an active `test_manager` who
  `canUseCompany()` the key's company. The principal is `{ role: 'api_key',
  keyCompanyId }`: `canUserSeeRun()` gives it that one company's runs, not its
  providers' (`keyCompanyId`, not `companyId`, which the provider-access guard
  counts). Two rate limits: by address before the key, then per key.
  **PR 2 (1.11.338): the read routes** `runs`, `runs/:id`,
  `runs/:id/assertions`, `batches/:batchId`, `queue` (OpenAPI tag *API*).
  Every run goes through `visibleRun()` = `canUserSeeRun()` and not
  deleted / asked to delete / flagged (all three a 404, like none). Answers
  are built field by field (`runView()`), never from a row: no body, header,
  URL, log, endpoint, `error_message` or person. A query parameter that is
  not one plain value of its list is a 400 (Express 5 gives an array for a
  repeated one). Bodies and logs wait for a `bodies:read` scope.
  **PR 3: `OSCAR_MCP/`, a read-only MCP server** over stdio (own version
  0.1.0, no dependency, linted and tested in the required job like the
  simulator; not in `compatibility.json`). One tool per GET of `/v1/api`
  (`src/tools.js`), arguments checked before any call; `src/client.js` sends
  GET only, to `OSCAR_URL` only (`https`, `http` for loopback), under
  `/v1/api/` only, `redirect: 'manual'`, 4 MB / 30 s; the key is never
  written (tests check stdout and stderr). JSON-RPC by hand in
  `src/protocol.js` (initialize, ping, tools/list, tools/call), no SDK.
  **A new `/v1/api` GET needs its tool**: `mcp-end-to-end.test.js` pins the
  tools to the OpenAPI paths and runs the server against the real router.
- **The API for test automation (#1342; decisions D1–D4 in the issue, all
  the maintainer's, 2026-11-20).** A company's own CI launches tests and
  reads their results through `/v1/api`, as a **Company API account**,
  authenticated by OAuth client credentials with `private_key_jwt`; polling
  only (no webhook); results only (where it failed and warned, never bodies
  or logs). Six PRs, each listed in `compatibility.json` without moving
  `current_release`; the last one releases the programme with the news and
  the guide. **PR 1 (1.11.556): the account.** A user of role `api_client`
  plus `api_account` (migration 57: name, created_by, suspended_at/by;
  suspended = `users.status 'suspended'`), its company the distributor, its
  providers in `provider_access` (`MEMBER_ROLES` includes it, so
  `canUseCompany()` treats it as a tester). **It never has a session**:
  `sessionUser()` returns null for its role whatever the token, which is
  what keeps it from the ~30 page routes guarded only by
  `denyAdminAndCertifier()` (a deny-list); its password is a random bcrypt
  nobody knows, its e-mail `<slug>.<8 hex>@api-account.invalid`, sign-in
  answers 401 and `sendPasswordReset()` / the reset request make no link.
  `company-users.js` filters it out of every lookup (`role != 'api_client'`),
  `admin.js` answers 409 to any change of one (`router.use('/users/:id')`).
  Runs: it reads its own (`mayRead()`, `runScopeSql()`), testers read its
  runs (`COMPANY_WIDE_RUNNERS`). `/v1/company/api-accounts` (Test Managers;
  the distributor of the request's company) manages it; its OSDM
  credentials go through `api/helpers/credentialsInput.js`, shared with
  `PATCH /v1/me/credentials`, for the company the request names, which the
  account must be given (409). Page `api-accounts.html`; API Config opened
  as `profile.html?api_account=<uuid>` (`API_ACCOUNT_ID`,
  `credentialsUrl()`) edits only that account's credentials. **A new route
  that reads users by company decides whether an API account belongs in its
  answer.** **PR 2 (1.11.557): signing in.** `api_account_key` (migration
  58; PEM public keys, ES256 P-256 or PS256 RSA 2048+, two active,
  `fingerprint` = SHA-256 of the SPKI, base64url) and `api_assertion_jti`.
  `POST /v1/api/oauth/token` (`api-oauth.js`, mounted **before**
  `/v1/api`, whose router asks a key or token on every route): form only,
  `utils/clientAssertion.js` `verifyAssertion()` (alg from the allow-list
  only, so HS256-with-the-public-key and `none` fail), `aud` = token URL or
  `oscarBase()` (`APP_URL`; production never reads the Host header), jti
  once. The token (`utils/apiAccessTokens.js`) is HS256 with a key derived
  from `JWT_SECRET` ("oscar-api-access-token/v1"), so it never verifies as a
  session nor a session as it. `/v1/api` uses `requireApiCaller`
  (`middleware/apiCaller.js`: an `oscar_` key goes to `requireApiKey`) and
  `needScope('runs:read')`; `callerScope()` in `api.js` reads an
  account's own runs. Suspension sets `sessions_valid_after`: tokens issued
  before it stay dead after a resume. **Every refusal on `/v1/api` keeps the
  key's text** ("Missing, invalid, expired or revoked API key."), pinned by
  `api-keys.test.js`. **PR 3 (1.11.558): test requests.**
  `POST /v1/api/test-requests` / `GET /v1/api/test-requests/:id`
  (`api-test-requests.js`'s handlers, **registered on `api.js`'s own
  router**: `openapi-coverage.test.js` walks one router's stack, so a nested
  router's routes count as missing). Each `/v1/api` route names its scope
  (`read` / `write` in `api.js`); a method-wide check turned unknown
  routes into 403 and broke `api-keys.test.js`'s 404s. Every provider is
  checked first (`launchReadiness()` in `api/helpers/runLaunch.js`, shared
  with `POST /v1/runs`), then one batch per provider (`enqueueBatch()`);
  the account sees `visibleCodes()` (shared and ownerless scenarios).
  `test_request` (migration 59) holds the request and `batches` JSON; the
  Idempotency-Key row is inserted before queueing (unique (user, key)).
  Verdicts are `utils/testRequests.js` (pure): `not_a_result` for the
  runner's sentinels or a run with no check. The runner refuses a suspended
  account's queued runs. **An `/v1/api` path with a GET has no other
  method** (`mcp-end-to-end.test.js`), hence POST on
  `/test-requests` and GET on `/test-requests/{id}`; each new GET needs its
  MCP tool, and `OSCAR_MCP/tests` count and list the tools.
  **PR 4 (1.11.559): named suites** (`test_suite`, migration 60; unique
  `(company_id, lower(name))`). `utils/testSuites.js`: `suiteOf()`
  (selection and/or codes) and `suiteCodes()` (the selection's codes, then
  the listed ones the provider has; the rest `not_found`).
  `/v1/company/test-suites` (Test Managers write, members read), the Run
  page's card (`public/js/test-suites.js` reads the page's own top-level
  `runSelection`, so it is loaded **after** the page's inline script),
  `GET /v1/api/suites` (+ MCP `oscar_list_suites`), and `suite` in a test
  request (resolved by name in the account's company before planning).
  **A suite or selection keeps its base** (#1353, 1.11.563): `base: 'list'`
  is each provider's own run list at the launch (`selectionBaseOf()` in
  `api-test-requests.js`: the data file's `scenariosToRun` among the shared
  scenarios; none or ALL = every one), never a tester's personal list.
  `suiteOf()` and `requestOf()` forced `all` until then.
  **PR 5 (1.11.560): results.** `GET /v1/api/test-requests/:id/results`
  (`?format=junit`, `utils/junitReport.js`): per run `failures` (problem
  code from an error answer's body, the code only), `warnings`
  (`isWarningLine()` lines of `run_events`) and `deviations`
  (`knownDeviationOf()`, never also a warning), from
  `api/helpers/runDetail.js`, which keeps a **finished** run's detail (the
  runner stores everything before the final status; a new writer of a
  finished run's checks or log lines must forget it). The status route reads
  the detail of passing runs only, to tell `passed_with_deviation`.
  **PR 6 (1.11.561, release 2026.600 of the whole):** `OSCAR_MCP` 0.2.0
  signs in as an account (`src/auth.js`: JWS by `crypto.sign`, ES256 with
  `dsaEncoding: 'ieee-p1363'`, PS256 with salt length 32, which
  jsonwebtoken verifies; `mcp-account.test.js` proves both against the real
  endpoint), scope `runs:read` only. Guide *OSCAR - Test Automation API
  Guide*. **Each part's server version was listed without moving
  `current_release`; this one moved it.**
  **The example client, `OSCAR_API_TestTool/`** (#1349, no version, like
  `OSCAR_MCP`: own `package.json`, no dependency, linted and tested in the
  required job, in Sonar; not in `compatibility.json`). `src/oscar.js` signs
  in as the MCP server does, `src/run.js` asks, waits and reports; guide
  § 10 checks a set-up with it step by step and quotes its messages and the
  server's refusals (`runLaunch.js`, `api-oauth.js`): change those texts,
  change § 10 too. **Everything it prints goes through `printable()`**
  (`src/output.js`, #1472, 0.2.1): results hold text a provider gave, and
  the CI that runs the tool reads its output for commands (`##vso[…]`,
  `::name::`). `oscar-test.js` writes through `say` / `sayError` only (a
  test counts its `write(` calls); a new place that prints does the same.
- **A page of runs is cut by runs, a batch must not be** (#986, 1.11.409).
  The dashboard groups `GET /v1/runs?limit=100` by batch, so a batch of 301
  read "100 scenarios". `whole_batches=1` adds the rest of each batch on the
  page with the page's own query (`listed.sql` + `listed.params`, so scope
  and hidden statuses cannot drift); rows may exceed `limit`. Any page that
  groups runs by batch asks for it.
  **Older pages go by cursor, not offset** (1.11.484): `before_at` +
  `before_id` (both or neither) read after the last run of the page before,
  in the order `queued_at DESC, id DESC` (a batch is queued in one second:
  the id breaks the tie); the answer's `next_before` is the base page's last
  row, taken before `whole_batches` adds rows. The Dashboard's *Show older
  batches* keeps the pages read in `olderRuns` and merges them under each
  refresh (`mergeRunPages()`).
  **The list reads `runs` alone; each run's counts are added for the rows
  read** (#1227, 1.11.509): `withRunCounts()` (reports, scenarios, the
  operator share date for a company's list only) by `run_id IN (…)` in
  chunks. Joined as `LEFT JOIN (SELECT … GROUP BY run_id)`, they aggregated
  the whole `run_suites` and `run_artifacts` at each call: on production's
  data the Dashboard, which asks every 3 s during a batch, held the
  server's thread 0.5 to 1 s each time (a CPU profile of the server found
  it). **Never join an aggregate over a whole table to a page of rows.**
  Migration 54: `runs(company_id, queued_at, id, status, user_id)` for the
  page (the total and a tester's page read from the index alone),
  `runs(company_id, batch_id)` for whole batches, which order by
  `+r.queued_at` (by the column, SQLite walked the company's runs in date
  order instead of using the batch index). `runs-list-counts.test.js`
  compares the answer with the old query's and reads every query's plan
  (no `SCAN`, no `MATERIALIZE`).
  **A finished run's counts are kept** (#1247, 1.11.527): `keptRunCounts`
  (`routes/runs.js`, 20,000 runs, least recently used first), for COMPLETED
  and FAILED only, served only while the row still reads so: the runner
  stores reports and suites before the final status, nothing writes them
  after. Never CANCELLED (an emergency stop writes it while the runner may
  still store), never the operator share date. **A new writer of
  `run_artifacts` or `run_suites` for a finished run must forget its kept
  counts.** A test that reads the count statements calls
  `forgetRunCounts()` first.
- **One caller does not hold the thread or the memory** (#1462, 1.11.593).
  Three places where a caller chose the size of the work:
  - **A test request's answer is built in turns** (`inTurns()` in
    `api-test-requests.js`: 15 ms of work, then `setImmediate`), so
    `requestAnswer()` is async and every caller awaits it. **Its detail
    comes by pages** (`TR.pageOf()`: `offset`, `limit` 100 by default, 200 at
    most; `page.next` in the answer); verdicts and counts are always the
    whole request's. JUnit lists every run and details the first
    `TR.MAX_JUNIT_DETAIL` (`page.everyRun`). `resultsLimiter`: 20 a minute an
    account. A new reader of results follows `page.next`
    (`allResults()` in `OSCAR_API_TestTool`, the MCP tool's `limit` /
    `offset`).
  - **What is kept in memory has a size, not only a count**
    (`utils/sizedCache.js`: entries and characters of JSON, a value over an
    eighth of the room not kept). `runDetail.js` uses it (5,000 runs,
    32 MB). A new cache of values of any size uses it too.
  - **The place lookup reads no JSON per keystroke** (`utils/placesCache.js`):
    `indexFor(companyId, cached_at, readJson)` parses once per version, keeps
    four companies; the refresh calls `forget()` (two refreshes within one
    second have the same `cached_at`). `createCollector()` bounds what a
    refresh keeps (id 200, name 200, type 40, 8 MB of JSON). The search is
    pinned to the former code on drawn lists: change both or neither.
  - **A run's call with a body: the secret first** (`runSecretFirst()` in
    `server.js`, ahead of `express.raw` / `express.json` on the internal
    port). body-parser answers 413 only once the body it reads off has come:
    a test cannot wait for it on a body that is announced and never sent.
    `withRunLock()` (`runResults.js`) stores one file of a run at a time.
  - Lowering a function under the complexity limit leaves an unused entry
    in `eslint-suppressions.json`, and the lint then exits 2: run it with
    `--prune-suppressions` and commit the file.
- **A coverage report reads a finished run once, in turns** (P4 of the #221
  review, 1.11.620). `api/helpers/coverageRuns.js` `runPartsOf(ids)` is how
  `buildCoverage()` reads what a run holds: its numbers of checks, its failed
  checks with the problem code of an error answer, its steps, the `[WARNING]`
  lines of its log.
  - **In turns**: ten runs a reading, the thread given back between two
    readings once 15 ms of work is done (`TURN_MS`), and between the report's
    three views. `latestRuns()` and `buildCoverage()` are async.
  - **Once**: what a finished run holds is kept as JSON text
    (`utils/sizedCache.js`, 20,000 runs, 32 MB) and each report gets objects
    of its own (`JSON.parse`): the views may change them. **The list of runs
    is asked at each report**, so a new run or a run taken away shows at once.
  - **A new writer of `run_assertions`, `run_requests`, `run_events` or
    `run_warning_lines` for a finished run calls `forgetRunParts()`**:
    `coverage-runs.test.js` lists the three files that write them, and the
    route names none of these tables.
  - Limits per reading (`PER_READ`) and per report (`IN_ALL`); a reading that
    reaches one is not kept. Each statement has one text whatever the number
    of runs (a short list is filled with its first id) and reads by an index.
  - **Measure before changing it**: on a campaign of 242 scenarios (1,936
    runs, 527,624 checks) a report took 60 ms with the data in memory before
    this change, 14 of them in the database: after #1384 (warning lines) and
    #1236 (the catalogue) the reads were no longer the cost, the one block
    was. What is left is the three views, some 30 ms. The bench is made from
    a replay's recording (`after.json`: each scenario's steps, checks and
    warnings become rows); evict the database file from the file cache
    (`posix_fadvise(DONTNEED)` after a `wal_checkpoint(TRUNCATE)`) to see a
    cold report, and read `/proc/self/io` for what it reads.
  - **To compare two versions of a report**, run each in a process of its own
    on the same database (`git archive` of `main` beside the branch) and
    compare the SHA-256 of `JSON.stringify(report)`, for the first call and
    the later ones.
- **A batch is chosen at launch** (#1029, PR 1 = 1.11.431). `POST /v1/runs`
  takes `selection: { base, categories, groups, forms, lastRun }`; without it
  the run list runs, as before (every other caller, the API key's included).
  `utils/runFilters.js` (pure) computes each scenario's facets, none tagged:
  category `intrusion` (#1519, 1.11.606: an `attack.` fault or
  `SIM_FAULT_ATTACK_`; it suspends the endpoint, so it is never ticked with
  the simulated errors), `simulated` (`SIM_WRONG_` / `SIM_FAULT_`, or
  `simulatorFaults`), `refusal` (`isRefusalTest()`), else `happy`;
  `SIMULATED_CATEGORIES` (both simulator ones) is what `splitSimulated()`
  keeps out of the coverage; the group of the main
  capability, read as `capabilityCoverage` reads it (a test compares them);
  `offerRequestFormOf()`; the latest finished run (`api/helpers/
  runCandidates.js`: failed = FAILED or a failed check; to run again = never,
  older, or not known). The base `all` is what the person sees
  (`visibleCodes()` for a tester), `list` the run list. `POST
  /v1/runs/preview` counts with the same functions (its own limiter, nothing
  written). The Run page draws what the preview answers (values and labels
  are the server's, `run-selection-page.test.js` reads the drawing back)
  and sends the selection; the button is ready once a data file exists,
  whatever the run list holds.
  **The simulated errors are kept apart from the coverage** (PR 2 =
  1.11.432): `splitSimulated()` (`utils/simulatedErrors.js`, pure, the
  `simulated` category of `runFilters`) takes them out of the data file
  before `buildCoverage()` builds any view, so no point, form, matrix row or
  set-apart entry comes from them; `byCapability.simulatedErrors` lists each
  one detected (a SIM_WRONG_ failed a check; a SIM_FAULT_ had every fault
  reported, `faultDetection.detect()`), missed or not run, on the page,
  in the Markdown and a workbook sheet. `forPublication()` drops it. The
  page's words are pinned to `RESULT_TEXT` / `KIND_TEXT`.
  **A batch says what it ran** (PR 3 = 1.11.433): `POST /v1/runs` with a
  selection stores it, defaults filled in, in `run_batch` (migration 45, one
  row per batch, no person); `GET /v1/runs` adds `batch_label` to each run
  (`withBatchLabels()`, `runFilters.selectionLabel()`, null without a row
  or for one not read) and the dashboard draws it under the batch date
  (`batchLabelHtml()`, escaped). A filter keeping every value is not named.
  **A wrong answer meant to warn only** (#1033, 1.11.434): five
  `SIM_WRONG_FARE_` scenarios expect a WARNING and no failed check
  (`WARNING_ONLY` in `simulatedErrors.js`, the tag of the check by code
  without its version suffix); each is detected when its run gave that
  warning. `simulated-errors.test.js` holds the table to the rows of *OSCAR -
  OSDM Simulator scenarios* that say "no failed check": a new such scenario
  goes in both.
  **A batch can be chosen by distribution mode** (#1039, 1.11.435): facet
  `modes` (`modesOf()`, the Test Framework's `distributionModesOf()`, none =
  PRODUCT), selection `modes` (`PRODUCT` / `FARE`, both by default), the
  page's *Distribution* fieldset (`SELECT_FILTERS`). A scenario of both
  modes is kept by either box (`facetModes()`); the label names one mode.
  **A fare refund is under Refund too** (#1045, 1.11.448): a facet's
  `groups` (`groupsOf()`) is its main group, then those of `ALSO_IN`
  (`fares.refund` → Refund); kept by any of its boxes, counted under each
  (`facetGroups()`). `group` stays the coverage report's one group, which
  `run-filters.test.js` compares with `capabilityCoverageOf()`.
- **The OpenAPI document (`/v1/docs`) describes every route** (1.11.453).
  `src/api/openapi.js` holds the older entries, `src/api/openapi/*.js` one
  module per area, merged by `mergePaths()` (a method described twice
  throws). `tests/unit/openapi-coverage.test.js` reads the routes from the
  routers mounted in `server.js` and the app's own handlers, and fails on a
  route without its entry or an entry without its route: **a new route needs
  its entry in the same PR.** Only the page fallback is left out.
- **Authorise before you parse — and testers keep the datafile save, on
  purpose** (S2/S3, v1.11.195). `company.js` `authorizeDatafileWrite(policy)`
  runs as middleware *ahead of* any body parser. For the multipart upload that
  ordering is the fix: multer used to run first with a `diskStorage` whose
  filename was the live `{slug}-datafile.json`, so a refused upload had already
  replaced the file (and a failed validation then deleted it). Uploads now use
  `memoryStorage`; nothing reaches disk until authorised and validated. Any
  future upload route: guard first, parse second, never let a parser's storage
  target be the live artifact. Two policies — `uploadPolicy` (POST, whole-file
  replace) is Test-Manager-only; `savePolicy` (`PUT /datafile/json`, the Test
  Config **Save & Apply**) refuses administrators and certifiers but **admits
  testers**, because Test Config is on the tester menu and it is how testers
  author scenarios and set `scenariosToRun`, which `POST /v1/runs` reads. The
  2026-09-05 audit and our own remediation tracker both said "make PUT
  Test-Manager-only"; that would have stopped every tester from running
  anything but the Test Manager's selection. Do not "fix" it that way. What
  testers may change *within* that save is the next bullet.
- **A tester's save only touches their own scenarios; run lists are personal**
  (v1.11.197; maintainer decision 2026-09-11). `utils/datafileOwnership.js`,
  pure functions: **owned** = not shared and `created_by` is the tester's email;
  **visible** = owned, shared, or no `created_by` (old company scenarios —
  hiding those would empty old datafiles for testers). `GET /datafile` gives a
  tester `viewForTester`: others' private scenarios and the resource entries
  only they use are removed, and `scenariosToRun` is replaced by the tester's
  personal list. `PUT` runs `mergeTesterSave`: owned scenarios are replaced,
  added or deleted; everything else, including every company-level key, is kept
  as stored. Edits to read-only scenarios come back as `read_only_ignored`.
  A new scenario whose code someone else's already uses gets the next free
  code (`renamed`), so it is never dropped and never a 409. A stale copy of a
  scenario the TM deleted or un-shared is discarded, never revived as the
  tester's. **An independent review (4 lenses, every finding reproduced)
  broke the first version 16 ways; the fixes are pinned as lettered tests in
  `tests/unit/datafile-ownership.test.js`.** Things that will bite if
  forgotten:
  - **A tester never writes a company-level key**, first save included; only
    `osdmVersion`/`collection` strings from the editor's skeleton get through.
    Bruno's `setSystemInfoParameters` turns *every* `systemInfoParameters` key
    into an env var for every run, and every request is `{{api_base}}/…`, so a
    planted key sends colleagues' runs, and their bearer tokens, anywhere.
  - **`/data/:filename` is Test-Manager-only for sessions.** It serves the raw
    file. Bruno takes the loopback branch; nothing in `public/` calls it.
  - **Bruno reads `purchaserList[0]` for every scenario** and ignores
    `purchaserListId`, so entry 0 is everyone's and a tester cannot change or
    remove it. The real fix is in the collection (honour `purchaserListId`).
  - **A new link from an own scenario to an entry only hidden scenarios use
    is cut**; otherwise pointing at an id would reveal the entry in the view.
    Links a tester's stored scenario already had are kept, because they come
    from old aliasing, from before anything was hidden.
  - **Read-only comparison tolerates exactly the editor's two backfills**
    (`salesFlowActions` all-true, `offerSearchCriteria` `{}`). Anything wider
    hides real edits; anything narrower makes every save report false edits.
  - **Resource ids are minted in the browser** as max+1 over what the tester
    *sees*, so they can clash with a hidden scenario's entry. The merge never
    lets a tester's entry replace one another scenario references: it
    copies it to a fresh id (copy-on-write). Don't "simplify" this to an id
    match.
  - **Compare scenarios with `canonical()`**, which sorts keys and drops `__`
    keys: `GET` annotates `__featureNotDeclaredWarnings`, so an untouched
    scenario echoed back is not byte-equal.
  - **Every datafile writer takes `withDatafileLock(companyId)`**
    (`utils/datafileLock.js`): save, upload, and `reprojectDatafile`. The merge
    is read-modify-write across `await`s; without the lock, two overlapping
    saves lose one. It is in-process — correct for the single container, not
    for more than one.
  - **Personal run lists live in `run_selections`** (migration 26), not in the
    file: a Test Manager upload must not wipe them, and Bruno's file must not
    carry per-user state. `POST /v1/runs` expands a tester's batch from it,
    limited to what they can see; Test Managers use the file's
    `scenariosToRun`, which is now only the company default. Bruno still gets
    one `scenario_override` per run, and `/data/:filename` stays unfiltered.
  - **The editor applies the same rule, from one file** (v1.11.203, #515).
    `public/js/scenario-access.js` (`OscarScenarioAccess`, loaded before
    `scenarios.js`) holds `isOwnedBy` / `isVisibleTo`, and
    `tests/unit/scenario-access.test.js` pins them to the server's, so change
    both or neither. `isMine` / `isReadOnlyForMe` in `scenarios.js` just
    delegate. A read-only card is locked by two default-deny layers:
    `renderScenarioDetail()` disables every control whose `data-action` is not
    on the view-only allowlist (`READ_ONLY_CARD_ACTIONS`), and
    `isLockedControl()` makes the click/change/input delegates refuse such a
    control. **Draw a card only through `renderScenarioDetail()`**: the pre-#515
    lock lived in `toggleDetail()` and vanished on the first in-place re-render.
    **Add to the allowlist only an action that changes neither the scenario nor
    its resource entries.** A resource-entry edit to a read-only scenario is
    dropped by the merge *without* a `read_only_ignored` line, so the editor
    lock is the only feedback a tester gets. **Drawing must not write to the
    model:** `buildPurchaserSection` used to create an entry for a dangling
    `purchaserListId`, which made the next save report an untouched scenario
    as not kept. That lookup now lives in `purchaserEntryForCard()`, which
    returns before any write for a read-only scenario.
  - **The scenario list's search is display only** (#1314, 1.11.545):
    `scenarioSearch` is a page variable, never `state`; `applyScenarioSearch()`
    sets `hidden` on rows and never redraws them, at the end of `renderAll()`
    and after each tick. One rule, `scenarioMatchesSearch()`, for the rows and
    for Select All / Deselect All, which act on the scenarios shown
    (`runListAfterSelectShown()`). A new control that changes the run list
    calls `applyScenarioSearch()` after it (count, badge, "Show only ticked").
- **The company's OSDM endpoint is the Test Manager's to change** (#544,
  v1.11.207). `companies.api_base` is company-wide: every run of every tester
  goes to it with that tester's token, and `PATCH /v1/company` used to take it
  from any member. The rule is `companyEndpointChange()` in
  `api/helpers/shared.js`, a pure function. It names `test_manager` and
  `administrator` itself: `isPlatformRole()` is also true for a certifier, who
  is only stopped earlier on that route by `resolveCompanyScope`. A tester who
  sends back exactly the stored value gets 200 with nothing written, because
  the page before 1.11.207 did that on every credential save and a page left
  open across an upgrade still does; keep that when touching the route. The
  audit event names the fields sent, not their values, and before this release
  every save by any role wrote one, so the log cannot show a past change.
  `tests/unit/profile-endpoint.test.js` runs an HTML page's own functions and
  `const` lines in a `vm`, the way `scenarios-load-guard.test.js` does for a
  script file.
- **API Config is one page for the company and all its providers; "Working on"
  is for the working pages only** (#580, v1.11.220, maintainer feedback from
  the first real set-up). Configuration is a list: one section per company or
  provider, each saved on its own. Before, the page followed the selector, and
  the company's own card did not say what its credentials were for, so a
  second provider's credentials were typed over the first. Page only, no route
  changed. What holds it together:
  - **Every request of a section names its company or provider**
    (`inTarget(card)` adds `X-Provider-Id`). `nav.js` adds the selected
    provider only to a request that names none, so a request that forgot the
    header would silently act on whatever "Working on" says.
  - **The own company is read with an empty `X-Provider-Id`.** The server
    reads `''` as "names none" (`requestedProviderId`), and an empty header
    still counts as "named" for `nav.js`. Both halves are pinned by a test;
    change either and the company's section shows the selected provider.
  - **A section's fields are found by `data-f` inside the section, never by
    id.** The section is a `<template>` copied once per target, and
    `getElementById` would return the first copy's field. The template does
    carry ids, but only to tie each label to its field: Sonar types an input
    without a static `id` and `<label for>` as a *bug*
    (`Web:InputWithoutLabelCheck`, 12 of them failed the gate on the first
    push), and tying them by script is invisible to it. `addTarget()` makes
    those ids unique in each copy *before* the copy enters the page. Tests pin
    it: every id in the template is a labelled field, the rewrite comes before
    the insertion, and the script never looks a field up by id.
  - **A save re-reads its own section only.** Text typed in another section
    stays, and stays unsaved; that section is marked "not saved" and the page
    asks before it is left.
  - **A provider's name is text, never markup**: `textContent` in the section,
    `esc()` in the summary table. Checked in a browser with a provider named
    `Alpha <b>&`.
  - **Test my credentials** (#872): `POST /v1/me/credentials/test`
    (`me-credentials.js`, members only, 10 a minute per user) tests what is
    *saved* for `req.companyId`: `resolveAccessToken(…, { forceRefresh: true
    })`, then one `GET {api_base}/versions` with the run's headers
    (`services/credentialTest.js`: `urlPolicy`, `redirect: 'manual'`, 15 s,
    64 KB). `utils/credentialTestOutcome.js` (pure) classifies the answer and
    cleans the resolver's message: cut at ` Body: ` (two adapters quote the
    token answer, which may hold a token under another name) and every saved
    secret masked. The token never leaves the service; it writes only the
    token cache, as a run does. Audit `credentials_tested:<outcome>`. The
    page saves unsaved edits first (asked), and draws the result with
    `textContent` only (`showTestResult()`).
- **Providers: one company, several OSDM systems** (#540, PR 1 = v1.11.216;
  PR 2 the UI, PR 3 scenario copy with trip re-mapping). A provider is a child
  company (`companies.parent_id`) and reuses every per-company table by its own
  id; users only ever belong to top-level companies. Rules that will bite:
  - **One access rule, `canUseCompany()`** (`api/helpers/provider-access.js`):
    own company for every member; a child of it for the distributor's Test
    Managers, and for testers in `provider_access`. `enforceTenant` sets
    `req.companyId` from it and `canUserSeeRun` calls it. **Routes read
    `req.companyId`, never `req.user.companyId`**: `tests/unit/provider-access.test.js`
    counts every direct read in `src/` and fails on a new one; extend its
    allow-list only with a reason (user directory, `/me`, provider management).
  - **The provider travels with each request** (`X-Provider-Id` or
    `?provider_id=`), never in the body; there is no session-level "active
    provider". Absent = own company. Unknown or refused = 404.
  - **Credentials are per (user, company)** in `tester_credentials`
    (`utils/testerCredentials.js`); the token cache is written back to the same
    row. The `users.*` credential columns are dormant since migration 29 and are
    to be dropped by a later migration. Test fixtures that insert users with
    credentials call `credentialsAsMigrated()` (`tests/helpers/credentials.js`).
  - **The runner re-checks** (`refusedRunScope`): job company = run company, and
    the user may still use it. The run secret stays bound to the run's company.
  - A provider's endpoint goes through `companyEndpointChange()` like any
    company's; a duplicate within the family needs `allow_duplicate_endpoint`
    (audited). Deleting a provider is not built; deleting a distributor that has
    providers is refused.
  - **The pages (PR 2, v1.11.217) choose the provider per browser tab.**
    `nav.js` keeps it in `sessionStorage` (`oscar_provider`) and its fetch
    wrapper adds `X-Provider-Id` to a member's same-origin `/v1/` calls, except
    `UNSCOPED_PREFIXES` (`/v1/auth/`, `/v1/admin`, `/v1/company/users`,
    `/v1/company/providers`); a header the caller set wins. A 404 whose detail
    is exactly `Provider not found.` clears the choice and reloads. A new page
    needs nothing: any `fetch` through `nav.js` follows the selector. A request
    that does not go through `fetch` (a plain link to `/v1/...`) does not, so
    download routes must stay company-agnostic (`canUserSeeRun`) or be fetched.
    Pinned by `tests/unit/nav-provider.test.js`. `providers.html` is the Test
    Manager's page; it names the provider explicitly on each call.
  - **Scenario copy (PR 3, v1.11.218)**: `utils/scenarioCopy.js` (pure) +
    `routes/company-scenario-copy.js`. The target is the request's company, the
    source a body parameter checked with `canUseCompany()`. Trips are mapped
    once per entry and rebuilt with **`public/js/trip-apply.js`, the one
    implementation of "Apply test data"**: `scenarios.js` and the server both
    use it, so change it there only. Copied entries always get fresh ids, never
    an existing target entry (it may belong to others' hidden scenarios), and
    from `idAllocator()` (`datafileOwnership.js`, rule J, shared with the
    merge): not max+1 per list, which lands on a dangling reference. The
    write goes through `utils/datafileWrite.js`, shared with the Test Config
    save.
  - **A save from a stale load is refused (v1.11.219)**: `GET /datafile` sends
    an `ETag`, `PUT /datafile/json` takes `If-Match` / `If-None-Match: *` and
    answers 412 (`utils/datafileVersion.js`, pure). The version is of what the
    person sees: a tester's view with their run list, so colleagues' private
    saves do not conflict; `knownDeviations` left out, since the server
    rewrites it. **No header = go ahead**, for pages loaded before 1.11.219;
    do not make it required without a reason. The page sends it from
    `datafileSaveHeaders(datafileLoadedVersion)` (or the wizard's own load);
    a new save site in `scenarios.js` must too, and
    `scenarios-load-guard.test.js` counts the PUT sites. Upload, delete and the
    scenario copy are not checked, on purpose.
- **A run's processes are started by kind, through `worker/launcher.js`**
  (run isolation, part 1, 1.11.481): `launch('bru' | 'merge', { args, cwd,
  env })`, never a path, so a runner agent in another container (part 2,
  `RUN_ISOLATION=isolated`) can start exactly these two and nothing else.
  `RUN_ISOLATION` (default `local`, the old child processes) refuses runs
  for a mode it does not know; `RUN_WORKSPACES_DIR` moves the working
  folders out of `data/`. A new process a run needs is a new kind there.
  **The runner agent** (part 2, 1.11.482): `src/runner-agent/agent.js`
  (`protocol.js` pure, `worker/remoteProcess.js` the server's side). One TCP
  connection per process, newline JSON, `RUN_AGENT_TOKEN`; the agent checks
  kind, arguments, that the folder is a run folder of `RUN_WORKSPACES_DIR`
  (realpath, no link), keeps only `RUN_ENV_KEYS` of the env sent, and
  **refuses to start while it sees a server secret or the database**
  (`startupProblem()`). It must not load anything that opens the database:
  `worker/childEnv.js` holds the env allowlist for both.
  **The runner container's network** (#1468): `oscar-runner` is on the
  compose network `runs` alone, `oscar` on `default` and `runs`; no other
  service joins `runs` (`runner-network.test.js`, and the docker-host CI job).
  A new service the runs must not reach stays off it.
  **On the VPS** (part 3, 1.11.483): compose service `oscar-runner`
  (profile `isolated`), same image, no env_file / data / collection, volume
  `run-workspaces` shared. Not `network_mode: service:oscar` (a recreated
  `oscar` would leave it without network): Bruno reaches the server at
  `RUN_SERVER_URL` (isolated only), and `fromThisMachine()` also takes the
  runner container's address (`utils/runAgentPeer.js`, looked up again every
  30 s), the run's secret still required. **Those calls are not redirected
  to https in production** (`fromRunAgentContainer()` in `server.js`, before
  the redirect, #1127, 1.11.486): their `Host` is `oscar`, not `localhost`,
  and until then every isolated run on the VPS failed to load its data file
  (the collection follows no redirect). A check of isolated mode is made
  with `NODE_ENV=production`. Switching: `OSCAR - Server
  Hardening` 4.1. In isolated mode `oscar_run_processes` counts nothing (the
  processes are the runner's).
  **A run's processes end with it, and the runner container asks only what
  a run asks** (#1474, 1.11.596). `launchLocal()` starts each process as the
  leader of a process group (`worker/processGroup.js`: `groupOptions()`,
  `leadsGroup()`, `signalGroup()`, `endGroup()`; POSIX only, `node:` modules
  only since the agent loads it). `killRun()` and the agent's `stop()` signal
  the group; what is left of it is killed at the process's 'exit' (a process
  it started may hold its output open, and 'close' would wait). A group is
  signalled only for a child started there with a pid above 1: a test's
  stand-in or a `RemoteProcess` goes through its own `kill()`. The agent
  removes what a run left outside its group (`runner-agent/leftovers.js`,
  from `/proc`: descends from the agent and from no run going; at each
  'exit' and every 30 s), **only where it is pid 1 on Linux**: neither
  compose nor the pod gives it an init, and a `docker exec` or a probe has
  parent 0, so it is left alone. A removed process stays a zombie until the
  container restarts (Node collects only its own children). **From the
  runner container's address the server answers a run's three calls and 404
  to the rest** (`api/middleware/runnerCalls.js`, mounted first, by
  `req.socket.remoteAddress`, never a forwarding header): a new call a run
  makes to the public port goes in its `RUN_CALLS`. Not with the runner in
  the server's pod (shared loopback). The POSIX tests of
  `runner-agent.test.js` are skipped on Windows; the kind job's compose step
  checks both on real Docker (a `setsid sleep` left behind, four addresses).
  **No address a run uses may name the loopback once `RUN_SERVER_URL` is
  set** (1.11.523): the deployment files set `JSON_SCHEMA_URL` to
  `127.0.0.1:3001`, and from the move to isolated runs every run logged
  `Error loading the schema: … ECONNREFUSED` and skipped the data file
  check, unseen for a week because that check is registered in a
  `bru.sendRequest` callback and never counted. `serverUrls()` replaces a
  loopback `JSON_SCHEMA_URL` there (`schemaUrlFor()`), and the line is gone
  from every deployment file. A new address handed to a run comes from
  `serverUrls()`, never from a setting read as it is.
  **Option 4, a Kubernetes Job per run** (#1130, tracking issue; decided
  2026-11-07: a separate dispatcher holds the only Kubernetes rights, the run
  pod sends its results, kind CI first). The option 4 PRs bump the server
  version and **list it in `compatibility.json` without moving
  `current_release`** (the kind smoke test refuses a server version that is
  not listed; only a `current_release` change mints a release tag): they are
  released together by a last PR the maintainer merges. **PR 1 (1.11.487): the
  internal port.** `INTERNAL_PORT` set = a second Express app (`internalApp`,
  exported beside `app`) serving only a run's calls: `/data/:filename`
  (run secret only, no session fallback: `runDatafileHandler({ runCaller,
  allowSession })`), the schema, the token refresh
  (`refreshAccessTokenHandler({ runCaller })`) and `PUT
  /v1/runs/:runId/results/:name` (`express.raw`, 100 MB), kept by
  `utils/runResults.js` in `data/artifacts/<runId>/incoming/`, encrypted, one
  file per name, 50 files / 200 MB a run, names of the results only
  (`resultNameProblem()`). No session, no HTTPS redirect, its own limiter
  and JSON 404. `internalRunCaller` is `fromThisMachine` until the pod mode
  binds a run's secret to its pod. Never publish that port outside the
  cluster network.
  **PR 2 (1.11.488): the run image.** `OSCAR_Deploy/kubernetes/Dockerfile.run`
  (+ `.dockerignore`, repository-root context, built third by
  `build-images.sh`): Bruno from `bruno-cli`'s lockfile, `/collection`,
  `/opt/run-pod`, uid 1000, `/work` group 0, entrypoint
  `src/run-pod/entrypoint.js` → `runPod()`. **`src/run-pod/` requires only
  `node:` modules and its own files** (a test scans it): the image copies that
  folder and nothing else of the server. `runLayout.js` is shared with the
  runner and `runResults.js` (collection items, `bruRunArgs()`,
  `bruResultsName()`, `resultNameProblem()`): change a run's layout there
  only. Inputs `OSCAR_RUN_ID`, `OSCAR_ENV_NAME`, `OSCAR_RUN_ENV_YML` (base64),
  `OSCAR_RESULTS_URL`, `OSCAR_RUN_SECRET` and the credentials
  (`RUN_CREDENTIALS`, pinned to `childEnv.RUN_ENV_KEYS`); exit 2 = wrong
  inputs, 127 = Bruno missing, else Bruno's code. `Dockerfile.run`'s `FROM`
  and Bruno install are pinned to the server Dockerfile's.
  **PR 3 (1.11.489): the dispatcher**, `src/run-dispatcher/`
  (`dispatcher.js` entry, `jobSpec.js` pure, `kube.js` node:https client,
  token re-read per call). Agent protocol, kind `run` (`checkRunRequest()`;
  the agent's `checkRequest()` still takes `bru`/`merge` only). Per run: Secret
  `oscar-run-<runId>` (inputs as `stringData`), then the Job of that name,
  Secret patched to be owned by it; messages `started`, `pod` {address},
  `out`, `err`, `exit` {code, reason}. Exit 125 = never started (waiting
  reasons in `FAILED_WAITING`, `RUN_POD_START_TIMEOUT_MS`), 124 = deadline
  (Job condition `DeadlineExceeded`), 143 = stopped. Settings `RUN_IMAGE`,
  `RUN_RESULTS_URL`, `RUN_NAMESPACE`, `RUN_SERVICE_ACCOUNT` (default
  `oscar-run`), resources, `RUN_RUNTIME_CLASS`, `RUN_DISPATCHER_MAX_RUNS`.
  Everything it makes carries `app.kubernetes.io/managed-by=oscar-dispatcher`
  and is removed at its start. Tests use a stand-in API server
  (`run-dispatcher.test.js` `fakeApi()`): extend it, never mock the client.
  **A run pod keeps its folders in memory; its CPU limit is 1** (#1307,
  1.11.542; #1310, 1.11.543). Measured on the test machine once the
  server's thread was no longer the limit: the run pods were the first
  writer on the node's disk (~11 MB a run: the collection copied into
  `/work`), and at `RUN_CPU_LIMIT` 1 every run pod was throttled in a
  quarter to half of its periods (Bruno starts on several threads). #1307
  moved the folders to memory (certain: no disk write from run pods, the
  machine's writes halved) and set 2 CPUs. **The 2 CPUs gave nothing**: on
  16 CPUs with 15 runs going, the same runs a minute at 1 and at 2, and
  pods 2 to 4 s slower to start at 2; host CPU pressure 50 to 60 % either
  way, so the limit only moved the wait. Back to 1 in #1310. **How it was
  found: three batches of one evening, one setting changed, each measured
  the same way. The first batch after a deployment is an outlier, and two
  batches of different selections, hours or cache states compare nothing**
  (the node's shared disk went from 7 to 16 ms a write in one day by
  itself). `kubectl -n oscar set env deployment/oscar-dispatcher
  RUN_CPU_LIMIT=2` tries a value between two batches (`RUN_CPU_LIMIT-`
  undoes it; the dispatcher's restart removes the runs going). `work` and
  `tmp` are `emptyDir` `medium: Memory` with a
  `sizeLimit` (`FOLDER_SIZES`, counted in the pod's memory limit);
  `RUN_WORK_FOLDERS=disk` keeps them on the node. The quota of `oscar-runs`
  is pinned to 50 pods at the dispatcher's default limits by
  `kubernetes-manifests.test.js`: a new default size changes `runs/
  quota.yaml` too, and an upgraded cluster applies `runs/` again. **The
  kernel adds an ended process's I/O counters to whoever reaps it**: the
  run pods' writes read as `systemd`'s.
  **A run's time is measured step by step** (#1312, 1.11.544; first step
  of #1309, a run pod kept for a session). `worker/runTimeline.js` (pure
  but for the clock) keeps, per run in progress, the moments the server
  sees itself (`MARKS`: slot, launched, job, pod, output, call, upload,
  uploaded, exit, linked, done) and `stepsOf()` gives the steps between
  them (`SPANS`; `STEP_NAMES`, pinned to `metrics.RUN_STEPS`). **Nothing
  is read from what the run prints**: `output` is the moment the pod's
  first line arrives (pod mode only), `call` / `upload` / `uploaded` are
  noted by the run's routes in `server.js` once the run's own secret is
  verified. The scenario's span is split with Bruno's own times of the
  requests (`SUM(run_suites.duration_ms)`: Bruno's `runDuration` covers a
  request's scripts and its answer), else given whole as `scenario`.
  `noteRunTimes()` observes `oscar_run_step_seconds{step}` and writes one
  line in the run's log, at the normal end only (a refused or cancelled
  run gives none); `executeRun()` drops the run's entry in its `finally`.
  The dispatcher looks at a pod once a second (`pollMs`): `pod` and `end`
  are known to the second. **A new moment is a name in `MARKS` and a span
  in `SPANS`; a new step is a label in `RUN_STEPS`, a word in
  `STEP_WORDS`, a row in *Metrics and monitoring* and in the panel's
  description** (`run-step-times.test.js` holds them together).
  **Kept run pods** (#1309, decided 2026-11-18 from that measure: about 8 s
  of a run's 30 are its pod's making and removal). Part 1 = #1316
  (1.11.546, listed, not released): a pod kept for the runs of one batch
  asks the internal port `POST /v1/run-pods/next` (header
  `X-OSCAR-Pod-Secret`, body nothing or `{ ended: { runId, code } }`) and is
  told *run* (the run's inputs) or *stop*. `worker/keptPods.js`, in memory
  like `runSecrets`: one batch, 20 runs, 30 s of waiting, another run only
  after Bruno's 0 or 1 and results received (`listRunResults()`), the run's
  secret bound to the pod's address at `handRun()`. **A call the pod's
  program never makes stops it and every pod of its company**, so the
  program never calls again after a call that got no answer (a retry would
  read as a call during a run). Stopped too by `recordIntrusion()` (first,
  whatever happens to the record), another endpoint (`PATCH /v1/company`)
  and new credentials (`PATCH /v1/me/credentials`: that user's pods). Parts
  2–5: the pod's program, the dispatcher, the queue and the setting (the
  present mode stays the default until the new one is measured), manifests.
  **Part 2 = #1318 (1.11.547, listed): the run image's loop.**
  `OSCAR_POD_SECRET` in the pod's environment makes `entrypoint.js` start
  `run-pod/keptPod.js`, else `runPod.js` as before. **A run's output goes
  to the internal port, sent by the pod itself** (the choice #1309 left
  open): `POST /v1/runs/:runId/output`, run secret, `{ seq, parts }`
  (`outputSender.js`), used once and in order by `worker/runOutput.js`,
  which part 4 opens for a run it hands. Each run: `/work/<runId>`, its own
  HOME, the run's credentials only, a process group of its own stopped at
  its end, `/tmp` emptied after. A process left behind (looked for only
  when the program is pid 1) makes the pod report `ended.clean: false`,
  and the server stops it (`not-clean`). Bruno's output no longer reaches
  the pod's log in that mode.
  **Part 3 = #1320 (1.11.548, listed): the dispatcher's `pod` request**
  (`checkPodRequest()`: podId, podSecret, deadlineSeconds) makes Secret
  `oscar-pod-<podId>` (pod secret + internal port only) and a Job with a
  run's pod spec (`jobOf()` shared); then as a run. The server side is
  `launcher.launchPod()` and `worker/keptPodStarter.js`
  `startKeptPod(batch, { deadlineSeconds })`: the dispatcher's address
  goes to `keptPods.bindAddress()` (mismatch: `keptPods.fault()`), its end
  to `keptPods.forget()` (`pod-ended` / `not-started`), and a pod the
  server gives up is removed: at once for `AT_ONCE` reasons, after
  `GRACE_MS` (30 s) otherwise. The pod's lines are logged as data, 64 KB.
  **Part 4 = #1322 (1.11.549, listed): `RUN_KEPT_PODS=on`** (pod mode
  only, off by default; another value refuses the runs) sends a run of a
  batch to `worker/keptRunPool.js` `launchKeptRun()`, an object that
  behaves as `launchRun()`'s, so nothing else of the runner changed. A
  waiting pod of the batch takes it, else one is started (unless enough
  are starting); a pod given up under a run ends it with 124/125/137/143
  (never 0 or 1, #1287). **The runner announces a kept run at once
  (`announce()`) and releases it in `executeRun()`'s `finally`**: a
  waiting pod is told stop when the queue holds nothing of its batch
  (`queue.queuedOf()`, wired by `queue.js`), nothing is announced and
  nothing waits. A run alone (no `batch_id`) keeps a pod of its own.
  **Part 5 = #1324 (1.11.550, release 2026.589: the whole released, still
  off by default).** `RUN_KEPT_PODS=off` in `base/settings.env` and the k3s
  overlay (a merge into `oscar-settings`, which the component leaves alone);
  the k3s guide's release block asks `KEPT_PODS` (else a new release goes
  back to off). `ci/kept-pods.sh` (kind pod mode and k3s, `kubectl set env`
  then a new port-forward) proves a batch of three in ONE kept pod.
  Metrics `oscar_kept_pods{state}` (collect from `keptPods.snapshot()`),
  `oscar_kept_pod_runs_total{pod}` (`first`/`again`, in the pool),
  `oscar_kept_pods_stopped_total{reason}` (in the starter's stop listener);
  row *Kept run pods*; alert `OscarKeptPodProtocolFault` in a group of its
  own, `oscar.kept-pods` (`run-pod-metrics.test.js` pins `oscar.run-pods`
  to its two alerts). `kept-pod-metrics.test.js` holds them together.
  **One exception to "never call again"** (found by this PR's first k3s
  run): a call whose connection was never made (`NOT_CONNECTED`: refused,
  name not found, unreachable, connect time-out) is made again for about
  30 s (`CONNECT_RETRY_DELAYS_MS`, `keptPod.js`). k3s puts a new pod's
  network policy in place a little after it starts, and the pod's first
  call, half a second in, was refused. Any other failure still ends the pod.
  **A run's end carries the value given for that run** (#1476, 1.11.597):
  `handRun()` makes an `endNonce` per run, sent beside `run` in the *run*
  answer; `keptPod.js` keeps it in the loop (never in `oneRun()`: no
  environment, folder or output holds it) and sends it back as
  `ended.nonce`; `afterRun()` takes an end only with it (`sameNonce()`),
  else it is a call the program never makes. `podCallOf()` reads `nonce` as
  text of at most 100 characters, so a wrong one reaches that rule. **The run
  image and the server go together**: an image older than 1.11.597 sends no
  value and its second run stops its company's pods; a server older than the
  image gives none and asks for none. In the run image **Node is
  execute-only** (`chmod 0711`, `Dockerfile.run`): a process started from a
  file its user cannot read is not dumpable, so another process of that user
  cannot read `/proc/1/environ` or `/proc/1/mem`; `ci/kept-pods.sh` asks a
  kept pod for both. Tests reach a run's value with `keptPods._endNonceOf()`.
  **A pod of one run meets it too** (#1326, 1.11.551 / OTST_V2.0.266):
  under a batch its data file read, 19 s after the run started, was refused
  for 2.5 s, while the provider was already reached (OSCAR's side of the
  policy names pods). `waitForServer()` (`runPod.js`, which now holds
  `NOT_CONNECTED` and the pauses) opens a TCP connection to the internal
  port before Bruno, no request, and starts Bruno anyway once the pauses are
  over. A data file not read at the scenario's start is a WARNING at step
  00 (`__scenarioLoadError`), no longer the failed "osdmVersion is
  available" check: the next step reads it again.
  **A pod's first line within 3 minutes** (#1336, 1.11.554): on etcd a
  kept pod took a run, then sat idle before Bruno (25 MB, no CPU) for an
  hour, the deadline of a database where `RUN_IDLE_TIMEOUT_MS` is 0
  (production's). `watchFirstLine()` (`runner.js`) arms at `'pod'`, is
  disarmed by the first stdout chunk (the dispatcher's words are stderr) or
  the end, and calls `killRun()`; `RUN_FIRST_LINE_TIMEOUT_MS` (180000, 0 =
  off, whatever the silence limit says). **A runner test of a stopped run
  uses `--forceExit` when the stop is taken out**: the run's own timers keep
  Jest from exiting, and a mutation check hung there. The k3s machine's
  inotify instances are 8192 (`k3s/sysctl-oscar.conf`, guide section 3 and
  9): at 128 a campaign cut run pods' logs ("failed to create fsnotify
  watcher").
  **An empty Server Config number field is the default, never 0** (#1338,
  1.11.555). The page sends every field, a setting never stored is `''`,
  and `Number('')` is 0: the first save after 2026.593 turned the new limit
  off, and very likely gave production `RUN_IDLE_TIMEOUT_MS = 0`. `PATCH
  /v1/admin/config` deletes the row for an empty number (`isEmptyField()`,
  `backToDefault()`, reported `KEY=default`); a typed 0 still stores 0.
  Every number setting of `CONFIG_SCHEMA` carries its `default`, pinned to
  the readers' own by `admin-routes.test.js`: **a new number setting needs
  its `default` there**. The page's empty field shows it
  (`configPlaceholder()`).
  **A run waits for the API** (#1272, 1.11.525): a 27 s k3s restart had
  failed 454 queued runs (any API error was final, and each freed slot took
  the next run at once). Every call of a run goes through `patiently()`
  (`clientOf(run)`): tried again while `isPassing()` (no answer = a system
  error code, the timeout's is `ETIMEDOUT`; 401/403/408/429/5xx) for up to
  `RUN_DISPATCHER_API_WAIT_MS` (2 min), the run keeping its slot. A cut log
  (closed without `end`) or a container still running is read again from
  `resumeFrom()` (2 s before the last output: a line may repeat, none is
  lost); a 409 on the Job is this run's own lost try (`getJob`). Refusals are
  logged with a status or code, **never the API's words** (they go to the
  server only). The runner marks a process error `RUN_PROCESS_ERROR` (banner
  on the run page). `fakeApi()` has `s.down`, `cut()`, `emitTo()`, `endRun()`.
  **Only Bruno's 0 and 1 are test results** (#1287, 1.11.531): any other exit
  (Bruno's 2–13 and 255, the pod's 124/125/137/143) is `RUN_NOT_FINISHED`,
  its meaning from `public/js/run-exit.js` (shared by the runner and the run
  page, `OscarRunExit`). A k3s restart made runs end with 255 partway, every
  check passed, and they read as the provider's failure. The coverage route
  leaves out every `NOT_A_RESULT` run (`NO_CHECKS`, `RUN_PROCESS_ERROR`,
  `RUN_NOT_FINISHED`): the finished run before it stands. A new "not a
  result" sentinel goes in that list. Local mode still resolves a signal as 1.
  **So do the two messages a server start writes** on the runs it finds
  RUNNING or QUEUED (#1291, 1.11.534: `RESTART_INTERRUPTED` /
  `RESTART_CANCELLED` in `run-exit.js`, taken by `reconcile.js`; the text
  is pinned, since earlier rows hold it). A restart mid-campaign fails the
  whole queue: those runs read "not run" in the coverage until then, and the
  run page showed them as an OAuth2 failure (`auth_mode_used` is written at
  queue time). **The run page's OAuth2 banner takes any `error_message` it
  does not know**: a new message a run can carry needs its own banner.
  **A 409 is read by its reason** (#1276, 1.11.528): `KubeError.reason` keeps
  `Status.reason` when it is one word. `Conflict` (two writes of the runs'
  quota met, nothing made: 15 runs starting at once on k3s) is passing;
  only `AlreadyExists` is "this run's Job" (`createRunJob()`), and a Job
  that then reads 404 is made again within the wait. A run was refused
  with `jobs.batch … not found` for it. Log lines: `<what> failed (HTTP 409
  Conflict); trying again …` / `<what> went through (after N s)`.
  **PR 4 (1.11.490): `RUN_ISOLATION=pod`.** `launchRun()` (launcher; `launch()`
  refuses kinds in pod mode) sends `{ kind: 'run', runId, envName, envYml
  (base64), deadlineSeconds, env }` to `RUN_AGENT_HOST:RUN_AGENT_PORT` (the
  dispatcher); `podProblem()` needs `RUN_SERVER_URL` and `INTERNAL_PORT`.
  `RemoteProcess` sends any request object and emits `pod` (address). In
  `executeRun`, `podMode` skips the workspace, the env file on disk, its
  deletion and `valDir`; step 10 is `linkUploadedResults()` (report names by
  `reportCodeOf()`, the date prefix the pod's). **The run's secret is bound
  to its pod's address** (`runSecrets.bindAddress()` from the `pod` message,
  `fromRunAddress()` on first use, both after the secret is verified:
  `verifiedRunCompany()`; `internalRunCaller()` adds the pod address in pod
  mode only). A mismatch withdraws the secret and stops the run
  (`onRunPodAddress()`).
  **PR 5: the manifests** (no version: deployment files, tests, CI).
  `OSCAR_Deploy/kubernetes/runs/` (applied alone, no `-n`: every object names
  `oscar-runs`; `kubectl apply -n oscar` would refuse them) and component
  `components/pod-runs/` (dispatcher, `oscar-internal`, server patch deleting
  the `runner` container, network policies, `oscar-dispatcher-settings`).
  **OSCAR's namespace `oscar` is written in four places** (RoleBinding
  subject, run pods' policy, `RUN_SERVER_URL`, `RUN_RESULTS_URL`). The kind
  CI deletes the isolated deployment's namespace and deploys pod mode in a
  fresh `oscar` (`smoke.sh` makes the first administrator), with
  `ci/pod-runs` opening 172.16.0.0/12:3002 to the simulator. A file of the
  K8s folder may hold several YAML documents: tests read with `loadAll`.
  **An overlay changes what a component sets with a patch, never a
  `configMapGenerator` merge**: kustomize (5.1+) runs an overlay's own
  generators before its components, so a merge into
  `oscar-dispatcher-settings` fails ("does not exist; cannot merge") and a
  merge of a key the component sets (`RUN_SERVER_URL`) is overwritten; the
  kind CI met the first. `kubernetes-manifests.test.js` refuses both, in
  every kustomization and in the guide's example (no kustomize runs locally).
  **PR 6 (1.11.491): metrics.** `oscar_run_pod_start_seconds` (from
  `launchRun()` to the pod's address) and `oscar_run_pods_ended_total
  {outcome}` (`podOutcomeOf()`: the dispatcher's 124 / 125 / 143, else
  `ran`; `refused` on an error), once per run (`watchRunPod()` in
  `runner.js`); row *Run pods* of *OSCAR · Overview*, group `oscar.run-pods`
  of `oscar-alerts.yml`, pinned by `run-pod-metrics.test.js`. A pod
  removed at its deadline before the dispatcher saw it running is read from
  the Job's conditions (`jobOutcome()`), else it read as never started.
  **A slow server must not lose a batch's results** (1.11.493, first
  restore of production data on the k3s test VPS, 2026-11-09). There, under
  144 runs, the server answered `/health` too slowly. Its readiness probe
  failed, and the `oscar-internal` Service refused every run pod's call,
  both the data file and the results. Every run read COMPLETED with 0
  checks. What changed:
  - `oscar-internal` has `publishNotReadyAddresses: true`; the public
    Service does not.
  - `sendResults()` (`runPod.js`) sends a file again on no connection or
    502/503/504, with `RETRY_DELAYS_MS` (about a minute) **shared by the
    whole run**. A 4xx is not sent again. `reasonOf()` logs the fetch
    cause.
  - The runner marks exit 0 with no stored check `FAILED` / `NO_CHECKS`.
    An extraction that throws leaves the status as Bruno's exit code gives
    it. `run-detail.html` has its own banner for it: any other
    `error_message` of an OAuth2 run reads as an OAuth2 failure, so a new
    sentinel needs the same.
  - `runner.test.js` stubs `extractStructuredResults` to one check by
    default.
  **The server touches a run's working folder only through
  `worker/runFolder.js`** (#1124, 1.11.485): the run's processes write that
  folder, so nothing there is followed as a link. Reads open with
  `O_NOFOLLOW | O_NONBLOCK` (Windows: lstat compared with the open file), a
  plain file of at most 100 MB, its folder's realpath equal to the expected
  one (`runFolderCheck()`, the workspace's real path + sub-folder; the
  collection's own folder, no workspace, is not checked) and, on Linux, the
  open fd's `/proc/self/fd` path equal to it. Writes unlink the name, then
  `O_EXCL`; folders are `mkdir` without `recursive`; the collection copy is
  `copyIntoRunFolder()`, never `fs.cp`. A refusal is `ERUNFILE`; the runner
  leaves the file out with an error line (`leftOutText()`). **A new file the
  server reads or writes in a run folder goes through that module**, never
  `fs.readFile` / `copyFile` / `stat` on a path there.
  `run-folder.test.js` uses real links (Windows: Developer Mode for file
  links, else skipped; CI runs them all).
- **Nothing reaches a run's child processes or its environment file
  unfiltered** (tracker PR-03 = NEW-01 + NEW-02, v1.11.208 / OTST_V2.0.102).
  `worker/runner.js` starts two children: the Bruno CLI, and the collection's
  `mergeReport.js`. A `spawn` with no `env` option inherits `process.env`,
  which is how `mergeReport.js` was handed `ENCRYPTION_KEY`. Values were pasted
  into the Bruno env yml between quotes; a scenario code is free text a tester
  stores, and one with a quote and a line break added a second `api_base`.
  Bruno uses the last one, so the run went there with the token of whoever ran
  it, and a Test Manager's "ALL" includes testers' private scenarios. Rules:
  - **Any child process gets `env: childBaseEnv()`** (`CHILD_ENV_ALLOWLIST`),
    plus what it must have. `runner.test.js` fails if a child receives a
    variable that is not on the list, so a new server secret is not passed on.
    This stops inheritance; it is not isolation. Collection code runs as the
    server's OS user and could read `/proc/<ppid>/environ` or the data
    directory. Do not describe the allowlist as protecting against a hostile
    collection.
  - **Write a variable with `envVar(name, value)`, a scalar with
    `yamlQuoted()`. Never interpolate into that file**, not even a number or a
    server-side value. `yamlQuoted` gives a one-line double-quoted scalar of
    printable ASCII: JSON escapes, plus `\uXXXX` from DEL upwards because some
    YAML parsers break lines on U+0085, U+2028 and U+2029.
  - **`tests/helpers/env-yml.js` is a strict reader** that accepts the four
    line shapes and nothing else. `runner.test.js` reads the file `executeRun`
    writes through it; a line pasted by hand fails there.
  - **The proof that Bruno reads back the same value** is `js-yaml` in the unit
    tests (the parser Bruno 4.2.1 uses), and a scratch run of Bruno's own
    loader, `parseEnvironment` in `@usebruno/filestore`, over generated files.
    Running the real `bru` on a three-file collection with two local listeners
    is what showed "the last `api_base` wins".
  - **`js-yaml` is a devDependency and the override is `"$js-yaml"`.** npm
    refuses a direct dependency whose range differs from its override
    (`EOVERRIDE`), so the override follows the dependency.
  - **Escaping is not the end of it: Bruno expands `{{...}}` in a value when a
    script reads it** (`bru.getEnvVar`), and `{{process.env.OSCAR_ACCESS_TOKEN}}`
    is the run's token. Checked with the real CLI. A scenario code holding
    `{{` is therefore refused in `executeRun` before the token is resolved (a
    FAILED run, nothing spawned). Bruno has no literal form for `{{`. The
    dedicated headers keep their templates on purpose (Test Manager only).
    The rule is `refusedScenarioCode()`; it also refuses a code that is not
    text. `POST /v1/runs` leaves non-text codes out of a batch: an object
    cannot be bound to the runs table, and one tester's scenario used to turn
    the Test Manager's "ALL" into a 500. **A run whose `executeRun` throws is
    never marked FAILED** (the queue only logs it), so refuse, do not throw.
    The rest of a scenario's text is the next bullet (NEW-10).
  - A base URL or requestor holding a `"` no longer fails the run with
    `TOKEN_FORMAT_ERROR`. The detection stays as a safety net.
  - The collection counts the datafile's codes instead of listing them when a
    `scenario_override` is missing: the run log belongs to whoever started the
    run, and the file holds everyone's scenarios.
- **Datafile text is never a template** (tracker NEW-10, v1.11.209). Bruno
  fills in `{{...}}` wherever a value is used, and `{{access_token}}` is
  the token of whoever runs. **The collection hands the whole datafile to
  Bruno before every run**: `getScenarioData` stores it as the variable
  `data_base_tmp` and reads it back with `bru.getEnvVar`, which stringifies an
  object, fills in every template and parses it again, and the schema check
  then prints the value of any field that is not in its enum. So a template a
  tester typed into one of their own scenarios showed the token of whoever ran
  *any* scenario, in the run log, readable by the whole company. Both steps
  were checked with the real CLI. Bruno has no literal form for `{{`.
  `utils/datafileTemplates.js`, pure, holds two rules:
  - **A save may not add it** (`templatesAddedBy`): the tester's merged save,
    the Test Manager's whole-file save and the upload answer 400 naming the
    place. A template counts as stored when the same text is at the same
    place, or failing that anywhere; one more copy is new. Nothing else about
    the file is compared, so the editor's backfilled fields, `__` keys and
    reordering never make old text look new.
  - **No run starts while the datafile holds it** (`templatesInDatafile`,
    called from `refusedDatafileText()` in the runner, before the token is
    resolved): every scenario, every entry of every root list, every other
    root key, except `systemInfoParameters` and `knownDeviations`.
  - **Whole file, not "the scenario being run".** The first version looked at
    the running scenario and the entries it points to. An independent review
    showed three holes in that (ids that are missing on both sides match in
    the collection, a save could re-point a clean scenario at an old entry,
    root `osdmVersion`), and reading `getScenarioData` showed it was the wrong
    shape altogether. Do not narrow it again.
  - **Nothing in that module recurses or compares every place with every
    other.** The same review stalled the first version for 17 s with a 195 KB
    save (a quadratic de-duplication) and crashed it with 3,000 levels of
    nesting (a recursive comparison). Sizes and depths are the client's choice.
  - **The runner fails closed:** a datafile that is there but cannot be read
    refuses the run. A missing one is left to the step that already reports it.
    Runner tests therefore seed a real datafile, not "any file that exists".
    The check sits inside the same `try`, so anything that goes wrong in it is
    a refusal too: a thrown `executeRun` leaves the run unmarked.
  - **`viewForTester` threw on a `null` scenario**, which a Test Manager's save
    can store: `GET /datafile` answered 500 to every tester, and the new check
    would have thrown with it. Found by running the first committed rule and
    the final one side by side on 150,000 random files (same places, counts
    and refusals), which is also how the rework was shown to change nothing.
    A fixture with odd scenarios needs a resource list as well, or the line
    that throws is never reached.
  - **What the person running is told** (`templatesForRunner`): a Test
    Manager, every place. A tester, the places in their `viewForTester` view,
    and for the rest one sentence, "in a part of the data file that you cannot
    see": no code, no field, no entry position, no count. A first attempt that
    only masked scenario codes still gave all of those away.
  - **The walk is a generator that reads one child at a time, and the looking
    stops at 1,000** (`STOP_AFTER`; the message then ends "and many more").
    A million templates in a 5 MB body are refused in a few milliseconds. An
    earlier version pushed every child of a list before reading the first and
    took 2.4 s for the same file; one before that built a text for every place
    and used 480 MB. A caller that stops early must not have paid for the
    whole value: keep `lookAtNext()` lazy. What still costs about a second is
    a save over a file that already *stores* several hundred thousand, which
    no save or upload can create any more.
  - **The Test Framework is held to the same rule** (1.11.476): the run's
    copy takes its values, so its three writers refuse `{{` anywhere but
    `traceContext.tracestate` (`frameworkTemplateProblem()`), the runner
    refuses a run whose framework holds one (`frameworkRunRefusal()`), and
    `/data` answers 409 when the run's copy holds one.
  - **Left alone on purpose:** dedicated headers (templates are their
    documented use) and `knownDeviations`, which the server writes itself.
    `systemInfoParameters` is held to the rule since 1.11.591 (next bullet).
  - **Every writer of a data file calls `saveChecksRefusal(stored, next)`**
    (`utils/datafileSaveChecks.js`, #1458, 1.11.591 / OTST_V2.0.275), never
    one check alone (a test scans the routes): the `{{` rule, then
    `datafileIdentifiers.js` (a scenario code is plain text, no
    `< > " ' \` &` or control character; a list id a whole number or a word
    of `[A-Za-z0-9_.:-]`), then `systemInfoParameters.js`. Each looks at what
    the save **adds**: a value the stored file holds stays saveable, so do
    not turn one into a whole-file rule. Refusals name a position
    (`scenario 4, its code`), never the value.
  - **`systemInfoParameters` holds `SYSTEM_INFO_KEYS` (`coachId`,
    `productId`) and nothing else**: each key becomes a variable of every
    run, so any other name could replace one of the run's own (its endpoint,
    its token, the loopback address). Three places: the save (an added key
    or value is a 400), the run's copy (`withListedSystemInfo()` in
    `server.js`, first of the chain, with or without a framework; the
    stored file is not changed) and the collection
    (`setSystemInfoParameters()`, a WARNING for what it leaves out). The
    collection's list is pinned to the server's, and both to the variables
    the URLs of `01-System Infos Requests` read: **a new by-id request adds
    its key to both lists**. In `scenarioParser.js` the list is declared
    above `module.exports`, which names it (a `const` below it is a
    ReferenceError at load).
  - **The pages' escaper covers codes shown in words too**
    (`${esc(x.replaceAll('_',' '))}`): a list drawn from constants may also
    hold a value of the data file or the framework (a passenger's own
    category, the framework's overrule codes). `datafile-save-checks.test.js`
    refuses the unescaped form in `scenarios.js`. `frameworkCodesProblem()`
    holds the framework's overrule codes to words at its three writers;
    `companyEndpointChange()` and `refusedApiBase()` refuse `{{` in the OSDM
    endpoint.
  - Two test files cover the routes because `datafileMutationLimiter` allows
    a set number of writes per app instance: a test file that makes more gets
    429. **Since #1025 (1.11.429) it counts per user and company or provider**,
    60 per 15 minutes (`utils/datafileWriteLimit.js`, the address only without
    a user): a Test Manager setting up six providers ran out of the old 20 per
    address. Every data file writer shares it (save, upload, restore, delete,
    `PUT /reference`, `/reference/apply`, configuration import). Note that
    `ipKeyGenerator()` takes the IP string, not `(req, res)`.
- **An upload replaces the data file and nothing else; Download JSON is the
  stored file** (#549, v1.11.221). Rules that will bite:
  - **The upload's schema check is the collection's, not JSON Schema.**
    `utils/datafileSchema.js` re-states `validateDataFileJsonWithTemplate`
    (`library-bruno/validators.js`): type, enum, min/maxLength, required,
    `properties` only when `type` is the word `"object"`, `items` only when it
    is `"array"`, and its list of field names whose null passes. No AJV, no
    `minimum`: a stricter check would refuse files every run accepts.
    `tests/unit/datafile-schema.test.js` runs both over 3,000 broken variants
    of the sample files and fails on any disagreement, so change both or
    neither. It reads the schema from `COLLECTION_PATH` at each upload (the
    collection is refreshed without a restart), the repository copy as
    fallback; a test that needs the real schema sets `COLLECTION_PATH` to the
    repository's `Bruno_Collection`, because another test file briefly writes
    a stub schema into the shared dummy one.
  - **Uploaded bytes are stored as they are**, `knownDeviations` included, so
    a Test Manager's download uploaded again leaves the hash unchanged. Do not
    re-project or re-indent on upload.
  - **A download that is not the stored file carries a root marker**
    (`__oscarPersonalView` for a tester's view, `__oscarUnsavedEdits` for the
    page's working copy) and the upload refuses it (`NOT_THE_COMPANY_FILE` in
    `company.js`). A new export of a view or of unsaved state needs one too.
  - **One previous file per company**, `{slug}-datafile.previous.json`,
    encrypted, written only by an upload and a restore (never by Save &
    Apply: the next auto-save would replace it), before the live file. Restore
    swaps the two; delete removes both.
  - **The page never writes the framework or test data on upload.** Creating
    them from a file is `offerBuildFromUpload()`, asked, and only after a 404
    framework or a Test Data list with no train (`loadForEdit`, #534). Every
    upload test sends a schema-valid file: `tests/helpers/valid-datafile.js`.
  - A parser refusal is answered by `parseUpload` (400, or 413 for size); the
    global error handler only ever sees real errors.
  - **The JSON body parser's refusals are the client's too** (#725): the
    global handler answers `entity.parse.failed` 400 and `entity.too.large`
    413, each with its reason. Before, Test Config's Save & Apply with no data
    file loaded sent `null` and saw only "500: Internal Server Error";
    `saveDatafile()` now sends nothing when `state` is not an object.
  - **Copy scenarios shows its message where it is seen** (#727): `showMsg()`
    in `scenario-copy.js` scrolls the panel's note into view, and
    `hasUnsavedEdits()` only blocks a copy when a data file is loaded. Before,
    an edited page with no file could neither save nor copy, and the refusal
    sat screens above the Copy button. `scenario-copy-page.test.js` lifts both
    helpers out of the IIFE by text.
- **A full configuration is the data file, the Test Framework and the Test
  Data in one file** (#810, 1.11.322). `utils/configurationBundle.js` (pure)
  builds and reads it (root `__oscarConfiguration: { format: 1 }`, which the
  data-file upload refuses through `NOT_THE_COMPANY_FILE`) and plans the Test
  Data (`planTestData()`: `add` skips an entry whose data the target holds,
  compared with `canonical()`; `replace` removes TRAIN and JOURNEY first).
  Routes in `company.js`: `GET /configuration/download`, `POST
  /configuration/import` (Test Manager, `uploadPolicy`, field
  `configuration`, choices as form fields, none guessed). **Only journeys name
  other resources** (`legs[].trainResourceId`): the data file holds copies of
  train values, so new ids are remapped in journeys and nowhere else; a new
  field that stores a resource id must be added to the remap. The data file
  goes through the upload's checks and `storeUpload()` with `undoable` (a
  snapshot of the two files and the company row), then the framework and Test
  Data in one `db.transaction`; a failed transaction calls the undo. The route
  calls `db.transaction` through the module so a test can make it fail. Values
  deeper than `MAX_DEPTH` are refused before anything recursive runs. The
  datafile part is stored re-indented (4 spaces), not as the source's bytes.
- **A provider's filled checklist sets up its Test Framework and Test Data**
  (#862, PR 1 = 1.11.346). `checklist_import` (migration 40) keeps every
  import: answers encrypted (never `api.*` / `meta.*`, as #827), file name,
  sha256, date, status waiting / applied / discarded; the file is not kept.
  Routes `company-checklist.js` (`/v1/company/checklists`, Test Manager,
  X-Provider-Id). **An import changes nothing**: the preview
  (`utils/checklistConfiguration.js`, pure) is set against the last applied
  import (else the AI analysis's `provider_checklist`), and the apply must
  carry its `hash` (`previewHash()`: import id, proposed framework, Test Data
  plan and rows), 409 with the new preview when anything moved. Framework =
  the current one with each answered question over it
  (`frameworkFromChecklist(answers, { base, unplaced })`, the #838 rules;
  unknown questions go to `unplaced` instead of throwing, which the
  simulator's generator still does). Test Data: a train per route of each
  `svc<n>` sheet, a journey per `jrn.<combo>` sold, planned by
  `planTestData` (add / replace). Station codes of 7 or 8 digits; times get
  the offset of the station's zone (`utils/stationZones.js`, the
  collection's table pinned by `checklist-configuration.test.js`), only for
  7-digit codes as the collection does. `storeFramework` / `storeTestData`
  live in `api/helpers/configurationStore.js` now (shared with #810/#838).
  The apply also writes `provider_checklist`. **PR 2 (1.11.349): the
  catalogue's scenarios.** `utils/checklistScenarios.js` (pure)
  `scenarioPlan()`: the entries the new framework declares everything for
  (`catalogueFor`, `missing` empty), not already in the data file by code,
  adapted (`adaptCatalogueDatafile`) and placed by `suggestTrip()`; a trip
  of several legs with no journey of as many legs, or no train at all, leaves
  its scenario out (`noJourney`, `noTestData`). The preview plans on the Test
  Data *after* the apply (`testDataAfter()`, ids `new-N`), and its hash covers
  the plan and the choice (`scenarios=copy|none`, default copy). The apply
  plans again on the stored rows and copies with `applyCopy()` under
  `withDatafileLock`, after the framework/Test Data transaction: a failed
  copy leaves them applied and answers `scenarios.error`. The reading half of
  Copy scenarios (catalogue, data file, `testDataChoices`) is
  `api/helpers/catalogueSource.js`, shared by both routes. **Ids in OSCAR are UUIDs** (`crypto.randomUUID()`): a page that
  validates an id read from an answer before putting it in a request address
  (Sonar's taint rules S8476/S5696) checks for a UUID (`checklistIdOf()`,
  `resourceIdOf()`), never `Number()`. #864 and #866 shipped a number check
  and their buttons sent nothing (#868); test such a function with a real id.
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
    bullet above).
  - **Page functions can be tested without a browser.**
    `tests/unit/scenarios-load-guard.test.js` lifts the real functions out of
    `scenarios.js` and runs them in a `vm` context with a fake `fetch` and
    `document`. It only works for top-level functions laid out with `}` at
    column 0, which is how the file is written.
- **The OSDM version is checked and follows the Test Framework** (#785,
  1.11.311). It goes in every request's `Content-Type`, and `3..0.5` once
  failed a whole batch. `utils/osdmVersion.js` (pure): digits and dots; the
  framework route answers 400, the runner refuses the run
  (`refusedOsdmVersion()`), the run's copy gives the framework's version to a
  scenario naming none (`withFrameworkVersion()`). Copies still name it (the
  schema requires it), so changing the framework's version offers the
  scenarios on the old one the new one (`offerScenarioVersionUpdate()` in
  `scenarios.js`, own scenarios only). The page's `OSDM_VERSION_PATTERN` is
  pinned to the server's by `osdm-version.test.js`.
- **Versioned SQLite migrations** (`db/db.js`): each migration is
  `{version, name, up()}`, applied once, tracked in `schema_version`. **Never
  edit an already-applied migration** — a column added inside one that already
  ran silently never executes on deployed DBs (the #208 outage class; guarded
  by `tests/unit/db-migrations.test.js`, which boots the real migration path
  against throwaway DBs, including an "already-versioned DB missing a column"
  regression scenario). Always add a *new* migration instead.
- **ESLint reads everything; SonarCloud's version follows `package.json`**
  (#1381). `npm run lint` = `eslint src/ public/ tests/ scripts/`, then
  `npm run lint:library`, then the pages' inline scripts. The tests, the
  scripts and `Bruno_Collection/library-bruno` are read with
  `eslint.bug-rules.js` only: every rule an error, none about layout. The
  library's configuration is `Oscar_Server/eslint.library.config.js`, started
  from the repository root (with `-c`, ESLint's base folder is the one it is
  started from; a lint file inside `Bruno_Collection/` would be a collection
  change). `SHARED_THROUGH_GLOBAL` there lists the 1 name library modules
  use without requiring it (each ends with `Object.assign(globalThis,
  module.exports)`): **it may only get shorter** (34 until OTST_V2.0.285,
  32 until OTST_V2.0.287, 3 until OTST_V2.0.288, 2 until OTST_V2.0.289; the
  bullet on the name left is below, after the M2 ones). `lint-config.test.js` reads
  the library without the list and asks that the undefined names be the list,
  name for name; it starts ESLint's CLI with a configuration of a moment,
  because **ESLint's API cannot be loaded under Jest** ("A dynamic import
  callback was invoked without --experimental-vm-modules"). `sonar.yml`
  passes `-Dsonar.projectVersion` from `Oscar_Server/package.json` (digits and
  dots only): kept by hand in `sonar-project.properties`, it stayed at
  1.11.178 from July to November 2026 and the gate counted all that time as
  new code. **SonarCloud's gate had a 35 % coverage floor until 2026-11-22, when the
  maintainer set it to the 83 % the properties file documents; a changed gate
  shows in `project_status` only after the next analysis**; its conditions are read without a token from
  `api/qualitygates/project_status` (*OSCAR - GitHub and CI set-up*, § 7, 10).
- **A new function is held to two limits by `npm run lint`** (#1385):
  `Oscar_Server/eslint.size-rules.js`, `complexity` 15 (variant `modified`: a
  `switch` counts once) and `max-lines-per-function` 100 (blank lines and
  comments out; the function's own first and last lines count), in the `src`,
  `public` and library blocks, not the tests. What was over them is ESLint's
  own baseline (bulk suppressions, ESLint 9.24+): `eslint-suppressions.json`
  (found by itself in the folder ESLint starts in: 101 + 16 since #1408) and
  `eslint-library-suppressions.json` (`--suppressions-location`, 78 + 20
  since #1407),
  paths with forward slashes from that folder. **One more function over a
  limit in a file fails (exit 1, every one of the file listed); one less
  fails too (exit 2, "suppressions left that do not occur anymore") until
  `npm run lint:baseline` prunes.** No script passes `--suppress-all` or
  `--suppress-rule` (a test): they would set any rule aside. The records
  were made once with `--suppress-rule complexity --suppress-rule
  max-lines-per-function`. Raising a count is a hand edit of the JSON and of
  the totals in `lint-config.test.js`. It is cyclomatic complexity, not
  Sonar's cognitive one (S3776): the two numbers differ for one function.
- **`parseScenarioData()` is split by stage** (#1388, OTST_V2.0.269; M2 of
  the #221 review, one function a PR). `scenarioToRun()` chooses the
  scenario, `loadScenario()` calls one function per stage **in the order of
  the old function**: a stage reads what an earlier one set (the expired-flow
  queue reads the switches and the booking-flow actions; the exchange trip and
  the passengers read `__travelDay`). A new scenario field goes in its
  stage's function: a switch is `flagText(scenario.x)`, an optional value
  `filledOrNull()`, a word with a default `wordOr()`, so it adds no path.
  **How a split of a library function is proved** (scratch scripts, not in
  the repository):
  - the new file is assembled by a script from the old file's line ranges, so
    moved code is never typed again, and the tokens of each moved range are
    compared (espree, comments included);
  - a harness runs the old and the new function in a process each, with a
    recording `bru`, a fixed `Date` and `crypto.randomUUID`, on every
    scenario of every data file, the ways of choosing a scenario and seeded
    variants, and compares the SHA-256 of all it does (reads, sets, removals,
    log lines, checks, return or throw, the data file after);
  - `NODE_V8_COVERAGE` says which new lines the cases never ran (cases were
    added until none), and one fault at a time in the new code says what the
    comparison does not see;
  - then the replay, which compares checks and warnings only.
  The harness' own generator must tolerate what its earlier changes left (a
  list made a string): pass a change over, never crash. **Jest, a replay and
  such a run together overload this PC**: a replay scenario went from 9 to
  49 s; run them one after the other.
- **`runSteps()` is split by stage** (#1390, 1.11.572; M2, second function).
  `runSteps()` reads as the run does: `loadRun`, `markRunning`, the refusals
  (`refusalBeforeStart`), `prepareRun` (token, tester's values, data file,
  working folder, environment file), `runProcess` (one function per watcher:
  `armRunTimeout`, `watchSilence`, `armTokenWatchdog`, `followOutput`), then
  `finishRun`. **The stages share one object, `run`**: a stage takes what it
  needs by name and adds what the next ones need (`Object.assign(run, …)`);
  what the output showed is `run.seen`. A run that cannot go on before its
  process ends in `failRun(runId, reason)`, never in a status written by
  hand (`run-log-batches.test.js` counts the three writers). **How a split
  of a server function was proved** (scratch files, not in the repository):
  - a Jest set-up file (`--setupFilesAfterEnv`) records after each test what
    the runs left (log lines decrypted and in order, the runs' rows, the
    artifacts, the mocked `spawn` / `RemoteProcess` calls), old and new code
    on the same tests, the two records compared. A test's own `afterEach`
    clears the mocks before the set-up's reads them: keep the reference to
    `mock.calls` taken in `beforeEach`, which a clear leaves as it is;
  - one fault at a time in the new code, a copy of the module and of each
    test file per fault, Jest in a process of its own for each, ended at the
    first failed test by a test environment whose `handleTestEvent` exits.
  **Two unchanged copies go with every such run as a control**: twice they
  did not pass and the count was void. Several Jest processes share
  `os.tmpdir()/oscar-test-collection` (give each its own `TEMP`), and a
  record that holds the machine's `PATH` differs between `npx jest` and
  `node jest.js` (record the machine's variables by name only).
  `runner.test.js` gained 34 tests for what the faults showed no test held.
- **A click in Test Config is looked up in a table** (#1396, 1.11.573; M2,
  third function). `CLICK_ACTIONS` in `scenarios.js` replaces the click
  delegate's switch of 95 actions: an entry is one line that calls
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
  `INPUT_ACTIONS` (29 actions), 17 functions `input<Action>`, and
  `INPUT_GROUPS`, the 7 handlers tried first, two of them the change's own
  (`changeExchange`, `changeNonTrip`). **Four actions share one function**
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
- **`postCreateBookingResponse()` is split by stage** (#1407,
  OTST_V2.0.270; M2, sixth function). It reads as the list of its stages,
  **in the order of before**: the booking itself, the passengers' ids, the
  confirmation deadline, the information asked for, the first booked offer,
  the price members, the price change and the provisional price, the booked
  parts, the fulfilments, the number of passengers. A new check of a booking
  goes in its stage's function, or in a new stage called from the list.
  `listFromEnv()` / `objectFromEnv()` read a variable of the run as a list
  or an object (`[]` / `{}` when it is not set or does not read): use them,
  not a bare `JSON.parse`. **How it was proved** (the #1388 method, scratch
  scripts): `trace-bookings.js` runs the old and the new function with a
  recording `bru`, a fixed clock and chai's own `expect`, on **the bookings a
  simulator replay recorded** (the raw runs hold every answer: the offer
  chosen is the one the booking request names) and on seeded variants of
  them. **A variable the function does not set is answered from a pool by the
  case and the variable's name alone**, so both versions get the same value
  whatever the order of their reads; a pool of odd values for a variable a
  called function reads (`"1"` for a list) cut half the cases short at the
  first stage, so each variable read was given a pool of plausible values.
  **The runs kept from an earlier replay were a fares replay** (no booked
  part in 84 of 94): the comparison passed and proved little; look at what
  the base cases hold (`look-parts.js`) before trusting them.
  `replay-chunks.js` keeps each chunk's raw runs with
  `REPLAY_KEEP_RUNS=<folder>` (`record` clears its own at each call). The
  two replays (before on a tree of `main`, after on the branch) can run at
  the same time on one simulator: 6 minutes a chunk of 30 each; Jest or a
  fault campaign beside them doubles a scenario's time. **The library reads
  and writes its two report variables whole at each log line**: a recording
  `bru` that keeps them made a 289-fault campaign three hours; answered
  empty there (`TRACE_LIGHT=1`), 13 s a run. **A test may read the order of
  two lines of a module's text** (`bruno-booking-trip.test.js`' wiring test
  did, and failed on the split): run every test file that names the module,
  not only its own. `mutate-jest-file.js` tries the trace campaign's faults
  against a Jest file (a copy of module and test per fault, one Jest run).
- **`mergeTesterSave()` is split by stage** (#1408, 1.11.576; M2, seventh
  and last function). `storedByOwner()`, `sortSentScenarios()` (the tester's
  own scenarios as they will be stored, the codes renamed, the read-only ones
  sent changed), `placedScenarios()`, then one `mergedList()` per resource
  list, with `ownEntries()` for the links of the tester's scenarios and
  `shareOrFork()` for a link to an entry that is not theirs (rules J and L,
  the copy-on-write). **A new rule of the merge goes in its stage**; the
  lettered tests of `datafile-ownership.test.js` still name the rules.
  **How it was proved**: a pure function needs no recorder. `trace-merge.js`
  loads the old and the new module (they require nothing), draws a stored
  file and a save from a case number (the tester's view echoed back and
  edited, as the editor does it), and compares what each answers or throws
  and the two inputs after the call: 200,000 cases, then one fault at a time
  in the new functions. **A fault that makes a loop endless hangs a Jest
  run** (Jest cannot stop a test that never gives the hand back, and four
  such faults held its four workers): the trace campaign runs each fault in
  a process it can stop and writes which did not end, and
  `mutate-jest-file.js` leaves those out. The faults showed five places the
  62 tests let through (a first save's resource lists among them): five
  tests were added. **The seven functions of M2 are split**; what the
  lint's records still hold are functions M2 did not name.
- **A library module takes what it uses from the module that defines it;
  one name is still read from the global object** (M6 of the #221
  review, OTST_V2.0.287: 3 names, from 32; OTST_V2.0.288: 2;
  OTST_V2.0.289: 1).
  - **A step's script has a global object of its own.** A name a module
    wrote there (`Object.assign(globalThis, module.exports)`) is present
    only where that script, or a module it loads, loaded the module. Read on the
    real engine (OTST_V2.0.287): `checkWarningsAndProblems` was there at 02,
    whose script loads `offers.js`, and not at 05, a few requests later in
    the same run.
  - **So a call behind `typeof name === 'function'` is a call that is not
    made, without a word, wherever the module is not loaded.** Never write
    one: require the module. From a module that requires nothing (`model.js`,
    `displays.js`), at the top, by destructuring. From any other, at the
    call (`require('./x.js').fn()`), the library's own form: two modules
    that require each other hand each other an unfinished `exports` at load,
    since each sets `module.exports = {…}` after its first requires.
  - **The one left**, with its reason in `eslint.library.config.js`:
    `validationLogger` (the unit tests put their own on the global object).
  - **The look at an answer's `warnings` and `problems` is asked from
    `offers.js`** since OTST_V2.0.288, in `postCreateBookingResponse()`,
    `postPatchRefundOfferResponse()` and
    `postPatchExchangeOperationsResponse()`: at every booking read (02, 05,
    07, 12 to 17), at the refund offer steps (10, 11, 13) and at the
    exchange operation steps (11, 12); since OTST_V2.0.289 where the
    exchange offers are asked too (10, `postPatchExchangeOffersResponse()`).
    Until then it was made at the offer steps and at 02 only. One check per list that is not empty, and per
    step; none for an answer that carries neither, so no number of checks
    moved on the simulator. It logs through the global object's logger: a
    unit test that loads one of those three modules with `displays.js`
    mocked sets `global.validationLogger` itself.
  - **The fulfilments a refund offer or an exchange offer lists are looked
    at by `offerFulfillments.js`** (OTST_V2.0.289, server 1.11.621; the
    maintainer's decision of 2026-12-12: made after sorting, each line
    saying what it rests on, for a person to judge). At the refund's 10, 11,
    13 and the exchange's 10, 11, 12. Until then `refunds.js` and
    `exchanges.js` called `validateFulfillments` behind `typeof`, a call
    that was never made there.
    - **A failed check** for what OSDM requires of every Fulfillment (`id`,
      `status`, `bookingRef`, `createdOn`: the same from OSDM 3.5 to 3.12),
      for a status outside OSDM's closed list (`OSDM_FULFILLMENT_STATUSES`
      in `osdmEnums.js`, the one copy: `bookings.js` reads it too) and for
      a booking part named that the booking does not hold.
    - **A WARNING line** for what OSDM leaves open: a fulfilment of another
      booking (its parts are then not compared), a status other than the
      step's, no booking part named (not said of a fare sale, OSDM#1699), a
      `createdOn` that does not read as a date or lies after OSCAR's clock.
      **Each line ends with what it rests on** (`WHY` in the module): a new
      finding there gets its words, and a failure says "a failure", a
      warning "a warning, for a person to read".
    - One check per rule and offer, never one per fulfilment (the fulfilments
      are named in the message: five, then a count); a defect is said once
      (a status that is not text is the required members' finding).
    - **The parts of the booking it compares with** are those of the booking
      as it was read (`admissionReservationAncillaryBookingPartsIds`), those
      the confirmation's fulfilments named (`__confirmedFulfillments`:
      OSCAR keeps no fee id, and a BookingPartReference may name a fee) and,
      for an exchange, those the offer itself brings (`partIdsOfOffer()`).
      None known: nothing is compared, and a DEBUG line says so.
    - **It writes nothing.** `validateFulfillments` is for a booking's own
      fulfilments: it rewrites `fulfillmentIds`, from which the next refund
      or exchange request is built, and it reads documents neither offer
      has in OSDM. Do not call it on an offer's fulfilments.
    - On the simulator: 642 more checks over 50 of the 242 replayed
      scenarios (three per offer and step), all passed, no warning and no
      failed check moved; 31 of the catalogue's `checks` moved. The WARNING
      and FAIL paths were read on the real engine with a scratch copy whose
      simulator gives defective fulfilments in its refund offers (the probe
      method below, on the simulator's side: `held` in its `refunds.js`).
      **It has never read a real provider's refund or exchange offer**: its
      first runs there are to be read with that in mind.
    - **A change of check names regenerates three things** from one
      recording: the catalogue's `checks` (`replay.js catalogue` says which),
      *Checks by scenario* (`describe`) and the server's
      `simulator-checks.json` (a server version). The two last are made from
      253 scenarios: the 242 of the replay and the 11 `_36` / `_37` ones of
      alpha and beta. **Put the recording in the committed page's order of
      scenarios before `describe`**, or every section of the page moves.
  - **A name taken from a module is one it exports**:
    `bruno-shared-names.test.js` reads every `const { a, b } = require(…)`
    of the library and of the request files against the module's exports.
    A name it does not export is `undefined` until the step that calls it.
  - **To know whether a name is there at a step**, ask the engine: a copy of
    the tree with `test('PROBE <site>:' + typeof name, () => {})` before the
    call, a handful of scenarios through the replay, and the recording lists
    each probe under its step. Do not infer it from reading: a module loads
    others, at its top or at a call.
- **CI required checks**, eight, as the protection of `main` answered on
  2026-12-10 (the record is *OSCAR - GitHub and CI set-up*, § 2, with the
  command to read them again in its § 10): `Lint, audit, test`, `Docker image
  build`, `Container image scan (Trivy)`, `Validate Bruno collection`,
  `Analyze (javascript-typescript)`, `Analyze (actions)` (required since a
  day between 2026-11-22 and 2026-12-10), `Scan repo for secrets`,
  `SonarCloud Code Analysis`; and the branch must be up to date. **GitHub
  requires jobs of the workflows, by their names.** *SonarQube Quality Gate
  check* is a step of the job `SonarCloud Code Analysis` (`sonar.yml`), not
  a check: a red gate fails that step, so the job, and that is how the gate
  holds a pull request (#460, 2026-07-02, cleared the accessibility and
  duplication backlog that kept `main`'s gate red). Run and **not**
  required: `label` (PR labeler), `CodeQL` (the results check), the
  SonarQube Cloud App's own `SonarCloud Code Analysis`, and the Kubernetes
  CI. Dependabot-triggered runs skip steps needing secrets (GitHub withholds
  secrets from bot PRs) but still report the job green.
- **No workflow is started by `pull_request_target`; a run that fails at
  start-up shows nowhere on its pull request** (#1565, 2026-12-10). Since 2 December
  2026 GitHub blocks that event by default in a public repository with no
  Actions event policy of its own (brownouts on 9 and 16 November, 16:00 to
  18:00 UTC). The path labeler was on it: thirty runs ended *Startup
  failure*, with no job, so no check, red or green, on any pull request;
  they only went unlabelled, for a week.
  - **The API gives `startup_failure` and no reason.** The reason is an
    annotation on the run's page, which is public: a fetch of
    `…/actions/runs/<id>` reads it without signing in. Read it before
    looking for a changed setting: here nothing had changed in the
    repository, and the same runs had failed for ninety minutes on 9
    November with another text ("a scheduled brownout").
  - `labeler.yml` runs on `pull_request` now: no policy was made, GitHub's
    protection stays whole. A pull request from a fork gets a read-only
    token there, so its job is skipped (`if:`); Dependabot's pull requests
    are labelled because the workflow asks for `pull-requests: write`
    itself. On `pull_request` the workflow file and `.github/labeler.yml`
    are the pull request's own, so a change to either is tried by its PR.
  - **A workflow that needs the event needs a policy first** (*Settings →
    Actions → Policies*, the maintainer's click, recorded in the set-up
    page, § 6). `workflow-events.test.js` fails on a workflow started by it.
  - **A label named in a configuration file must exist**: Dependabot does
    not create one, it comments on each pull request (it did for `docker`).
    `dependabot.yml` names `dependencies` and the path labeler's label for
    the directory; the same test holds it. The labels are listed in the
    set-up page, § 1: GitHub's settings are in no file.
  - List such runs: `gh api "repos/<owner>/<repo>/actions/runs?status=startup_failure"`.
- **An exact-version `overrides` entry is a ceiling, and will silently block
  Dependabot** (2026-09-05, #492 follow-up). `Oscar_Server/package.json`
  pinned `overrides: { "js-yaml": "4.2.0" }`; overrides outrank every
  dependency's own range, so two high-severity js-yaml advisories (#7 merge-key
  quadratic CPU, #18 `!!omap` quadratic CPU — patched in 4.3.0/4.3.1) could
  not be cleared no matter what Dependabot opened. Now `^4.3.1`, which keeps
  the original intent (one deduped js-yaml, floored at a patched version)
  without re-freezing it. If an override must pin an exact version, comment
  why, and revisit it whenever an advisory names that package. Symptom to
  recognise: a Dependabot alert that stays open with no PR, or a PR that
  changes nothing in the lockfile.
- **The Bruno CLI and the base image are pinned** (#545, v1.11.222). The
  CLI comes from `Oscar_Server/bruno-cli/package.json` + `package-lock.json`
  (exact `@usebruno/cli`, 4.2.1 at that release), installed with `npm ci`
  into `/opt/bruno-cli` by the Dockerfile and by `ci-collection.yml`, so CI
  validates the collection against the engine production runs. Production
  had moved from Bruno 3 to 4 at an unremarked rebuild; that is what this
  stops. Things that will bite:
  - **`/usr/local/bin/bru` is a symlink to `node_modules/.bin/bru`**, which
    is itself one. Node resolves the chain to `bin/bru.js`, so its relative
    requires work; `BRU_CMD` in `OSCAR_Deploy` names that path. Never `COPY`
    the link out of a stage: `COPY` resolves it and copies only the shim.
  - **The hand patches of #428/#532 are `overrides` now.** They failed with
    `EOVERRIDE` before only because a global install has no root package and
    axios was a *direct* dependency of the thing installed. Here the root's
    one dependency is `@usebruno/cli`, so overriding its dependencies is
    allowed. Keep them `^` floors. nanoid has none: 4.2.1 ships 3.3.18.
  - **`rimraf` ^6.1.4 there, and `glob` ^14 in the server, are for
    `minimatch` 11** (#1501, 1.11.605). The advisory on minimatch 7 to 10 is
    fixed in 11 only, and **minimatch 11 does not work under a glob below
    14** (the parts of a pattern are no longer regular expressions): override
    the package that asks for glob, or glob, never minimatch alone. In
    Bruno's tree `rimraf` is declared by two Google libraries and required by
    no file. **To prove that a change in Bruno's tree touches no run:**
    compare the two installed trees by file hash, delete from a copy of the
    new one the packages that differ, and replay with that copy. In the
    server both overrides are development only (Jest 30.5.2 asks glob `^13`,
    test-exclude 7 `^10`): remove them when those packages follow.
    `dependency-overrides.test.js` holds the floors, the range and "every
    glob gets the minimatch it asks for". `npm install --package-lock-only
    --before=<a week ago>` resolves a lockfile without the versions of the
    last days. **A recording made in chunks no longer reads a stale
    report** (#1507): a report is `replay/runs/<n>.json`, `<n>` the
    scenario's place in that call of `record`, and `runOne()` removes it
    before the run. A run of `bru` that writes no report is recorded as
    `bru wrote no report` (run that scenario again); before, it was read as
    the scenario an earlier chunk had recorded under the same number, and
    showed as a difference. **`replay.js` is tested**
    (`OSDM_Simulator/tests/replay.test.js`): its functions take their places
    as a value (`placesOf(root)`; the command's own are `PLACES`), and the
    test builds a small repository under the temporary folder, with a
    stand-in for the Bruno CLI named by `REPLAY_BRU_JS`
    (`tests/fixtures/replay-bru.js`: a report for the scenario asked, or
    none). **A new path the script reads or writes goes in `placesOf()`**,
    never from an argument or a variable of the environment, and a new line
    of the script needs a test that runs it: SonarCloud counts it as new
    code (one line no test ran failed the gate of #1504). **The two gaps
    seen then are closed** (#1515). `compare` threw on a scenario recorded
    as `{ error }` (no list of checks): it is now a difference of its own,
    `did not run in the first|second recording: …`; in both recordings for
    another reason, one difference; for the same reason none, but `compare`
    then ends with a `Not compared:` line naming them (`ranInNeither()`),
    after "the same" too: nothing was compared for them. `coverage`
    recognised no file on Windows: **a file's address in V8's coverage is a
    URL, with forward slashes on every system**, so the folder is looked for
    as `/library-bruno/`, never with `path.sep`, and `lineCoverage()` hands
    `read` the address, which the script opens through `fileURLToPath()`
    (the address's own path starts with `/C:/` there). Not inside
    `lineCoverage()`: on Windows `fileURLToPath()` refuses the made-up
    addresses of `replay-lib.test.js`. No test of `replay.test.js` is
    skipped on Windows.
  - **`--ignore-scripts`**: the one install script in the tree today is
    protobufjs's postinstall, a warning printer. When a Bruno upgrade adds a
    `hasInstallScript` to the lockfile, read that script before deciding;
    a missing native build fails at `bru --version` in the image build.
  - **Both `FROM` lines carry a digest.** Docker Hub rate-limits shared IPs
    (429); `mirror.gcr.io/v2/library/node/manifests/22-slim` and
    `public.ecr.aws` give the same index digest without an account. Read the
    index digest, not one platform's. **The simulator's
    `deploy/docker-compose.yml` names the same digest** (pinned by
    `OSDM_Simulator/tests/deploy.test.js`), and Dependabot's docker bump
    changes the Dockerfile only: add the compose line in the same PR
    (#969, 1.11.403).
  - A new Bruno version is a server release (bump + `compatibility.json`),
    even though no server code changes: it is the engine of every run.
    **Prove it with the replay first**: record the `_38` scenarios with the
    old and the new `bru.js` (`REPLAY_BRU_JS`), then `compare`. 4.4.0
    (#1483, 1.11.611) gave the same recordings of the 221 `_38` scenarios as
    4.3.0, and the same exit codes (`run-exit.test.js` reads them). 4.3.0
    (#971, 1.11.404) gave the same 165 recordings as 4.2.1; nanoid is still
    3.3.18 and js-yaml 4.3.2 in its tree.
- **Several Dependabot npm PRs open at once: combine them** (2026-10-06, #547).
  `main` requires a branch to be up to date before merging, and every npm
  update touches `package-lock.json`, so five PRs mean five rounds of rebase
  and CI. Dependabot rebases its npm PRs about three minutes after the
  lockfile changes on `main`, and sometimes fails to ("tried to update this
  pull request, but something went wrong"). Instead: cherry-pick Dependabot's
  commits, unchanged, onto one branch from `main`, check `npm ci --dry-run`,
  and open one PR. It runs the full CI, which Dependabot's own runs do not
  (they skip the steps that need secrets), and Dependabot closes its PRs by
  itself once the combined one is on `main`. A dependency-only merge does not deploy: it needs
  a release entry of its own if it should ship (1.11.205 / 2026.230).
- **SonarQube Cloud GitHub App is installed** (2026-07-02) — the repo was
  previously wired via the CI-token upload path only (`SONAR_TOKEN` +
  `sonarcloud-github-action`), which posts a plain pass/fail check but no PR
  decoration. Installing the App at github.com/apps/sonarqubecloud (SonarCloud
  rebranded from "SonarCloud" — the old `github.com/apps/sonarcloud` URL
  404s) added a second, distinct `sonarqubecloud`-app check plus an actual
  bot PR comment (Quality Gate verdict + issue/coverage summary). Both
  integration paths now coexist and both need to stay green.
- **SonarCloud type-checks our JavaScript, and one type can cost 20 minutes**
  (#1064). With no tsconfig, SonarJS 14.3 builds a TypeScript 6 program over
  the sources ("using default options") for its type-aware rules; without it
  the JS sensor takes under a minute. TypeScript types an object literal of
  spreads whose values are each `{}` or `{ key }` as every combination of
  them: `checkProvider()` (simulator `config.js`) reached 21 such spreads and
  the analysis of `main` went from 8 to 37 minutes, all of it charged to the
  first file needing the type (`server.test.js`). Merge many optional parts
  with `Object.assign(target, ...parts)`, not one spread literal. To find the
  file that costs: run the scan with `-Dsonar.verbose=true` and take the time
  between consecutive "Cache entry created … js:ast:" lines (the analyzer's
  own "Analyzing file" lines arrive buffered, all at the end). On a PR only
  the changed files are analysed, so the PR touching the first file to need
  such a type pays for it. The scan step uses `sonarqube-scan-action`
  (v8; the old `sonarcloud-github-action` was a deprecated wrapper around
  it) and gets no `GITHUB_TOKEN`: the GitHub App decorates PRs.
  **Four browser scripts are never analysed** (`public/nav.js`,
  `public/js/banner.js`, `esc.js`, `findings.js`): SonarJS takes a file whose
  first 2 KB hold a `/* … */` comment followed by `(function (` for a bundle.
  `sonar.javascript.detectBundles=false` would analyse them (the minified
  check that skips `osdmRequestSchemas.js` is separate), but it brings 16
  `S9383` bugs (unhandled promises in `findings.js` and `nav.js`) into new
  code, so they must be fixed first.
- **Test coverage was a deliberate, ratcheted push** (2026-07-02, 6 PRs:
  #461–#466) from ~50% to ~88% line coverage on `Oscar_Server/src`, biggest
  gaps first: the 3 previously-untested route files → `runs.js`/`admin.js`/
  `company.js` → `mailer.js`/`middleware/auth.js`/`worker/auth-profiles.js`
  → `worker/runner.js` (the Bruno orchestrator, hardest — `child_process`
  fully mocked, never a real subprocess) → `src/server.js` (the app entry
  point — real side effects at require-time: `process.exit(1)` on missing
  env, a real `app.listen()`). `sonar-project.properties` documents the
  `new_coverage` gate-floor ratchet history (35%→83%) — bump it again next
  time a batch meaningfully raises the overall number. **Hard-won lessons
  for writing more tests here, all learned the expensive way:**
  - Never emit synthetic events on a mocked `child_process` after a fixed
    `setImmediate`/sleep tick — the code under test may do several real
    `await`s before it actually calls `spawn()`; poll `spawn.mock.calls.length`
    instead, or the event fires before the listener is attached and the test
    hangs forever.
  - Never pick a "distinctive" fixed port for a test that calls a real
    `app.listen()` — it *will* eventually collide with something already
    bound on some CI runner. Use `PORT=0` (OS picks a free ephemeral port)
    instead; supertest wraps the exported Express `app` directly and never
    dials the real port anyway.
  - `runs.company_id` cascades on delete; `runs.user_id` does **not** — a
    test's own cleanup must delete `companies` before `users`, or a still-
    referencing `runs` row throws a foreign-key error.
  - Any new `os.tmpdir()` usage in a NEW test file must go through
    `fs.mkdtempSync(...)`, never a bare/predictable path — CodeQL
    (`js/insecure-temporary-file`) flags it as high severity, scoped to the
    PR's diff only (pre-existing code with the same shape isn't re-flagged).
  - Never build `new RegExp(someDynamicString)` to check if a string
    contains/matches something (even with manual `.replace()` escaping) —
    CodeQL (`js/incomplete-url-substring-sanitization`) flags it regardless
    of context. Use plain `.includes()`/`.toContain()` instead.
  - CodeQL notes (not just failures) on a PR's own diff block merging too,
    separately from the check-run status, if branch protection has "all
    conversations must be resolved" — an unused-import note is exactly the
    kind of thing that silently blocks merge behind a green checklist.
  - **`at-rest.js` retries its rename, and a test that writes files should not
    need to** (v1.11.196). On Windows, OneDrive, Defender and the indexer
    briefly lock a freshly written file. The atomic temp+rename in
    `encryptToFile` / `encryptToFileAsync` then failed with `EPERM` and left a
    `*.tmp.<hex>` behind: 14 of 400 back-to-back rewrites on this
    OneDrive-hosted checkout, which is why the local full suite used to flake.
    Both writers now retry the rename, and the cleanup `unlink`, on
    `EPERM`/`EBUSY`/`EACCES`: 10 attempts, 940 ms total. They remove the temp on
    final failure. This is on every platform, so Linux CI exercises the path.
    If a local full-suite failure still shows `EPERM`, the lock lasted over a
    second — that is new information, not the old flake. Tests that need to
    inject it mock `fs.renameSync` / `fs.promises.rename` (see
    `tests/unit/at-rest-rename-retry.test.js`), and read the schedule from the
    exported `RENAME_RETRY_DELAYS_MS` rather than restating it.
  - **A test that opens a file must close it before removing it, and the test
    databases are removed by Jest's global teardown** (#583). Windows does not
    let an open file be removed; Linux does, so CI never showed it. Three
    places had it wrong, and on the maintainer's PC four days of work had left
    2 GB in the temporary folder. `db-migration29.test.js` and
    `db-migrations.test.js` boot the real `db.js`, which opens its database and
    never closes it: they now call `.db.close()` on what they required (the
    migrations have run by then). The first of the two used to fail as "Test
    suite failed to run" on Windows, on every branch. `tests/setup.js` removes
    the per-file database in `process.on('exit')`, while it is still open:
    that works on Linux only. So `tests/global-setup.js` names the run
    (`OSCAR_TEST_RUN`, in the database's file name) and sweeps leftovers older
    than six hours, and `tests/global-teardown.js` removes the run's databases
    after the workers have ended. `tests/helpers/temp-files.js` holds the rule
    for "this entry is ours"; `oscar-test-collection` is not, and the test says
    so. With `--runInBand`, and when a single test file is run (Jest then runs
    it in its own process), the database is still open at teardown on Windows
    and waits for the next sweep: checked, one file left per such run. The
    simulator's tests keep their temporary folders under one root per process,
    removed at exit.
  - **Mutation-check any test written as a regression guard** — assert it
    actually fails against the bug it claims to catch, before trusting it.
    Live example (#492): a `GET /` test written to catch the wrong SPA
    wildcard passed under *both* spellings, because `express.static` is
    mounted first and answers `/` out of `index.html` before the fallback
    route is ever consulted. The guard looked right, ran green, and proved
    nothing. The real discriminator was the route pattern itself
    (`app.router.stack` → `layer.route.path` / `layer.match('/')`) — a
    deliberate, documented coupling to an Express internal, because it is
    the only place the difference is observable.
  - **A wait measured across two threads starts from one event, never from
    the two ends of a message** (`db-statistics.test.js`, the busy timeout's
    test; seen on #1562's check, 2026-12-10). A worker held SQLite's write
    lock 300 ms from when it *posted* `'locked'`; the main thread's clock
    started when it *received* it and asked for 200 ms. A message 117 ms late
    on a runner failed the required check (183 ms). Now the two share memory
    (`SharedArrayBuffer` in `workerData`): the main thread sets a flag just
    before its synchronous write (it can send no message while it waits), the
    worker sleeps on it with `Atomics.wait()` (a bound of 30 s, then it gives
    the lock back unasked), holds the lock a fixed time from there, closes its
    connection in a `finally` and ends by itself; the test awaits its `exit`,
    never `terminate()`. A message posted just before a blocking
    `Atomics.wait()` does reach the other thread. **CPU load did not
    reproduce it** (the old test passed 30 times under 24 busy processes): a
    busy loop of 150 ms on the main thread as the message arrives did, every
    time, and is the check that the new test no longer depends on it.
- **Sonar code-smell backlog: five behaviour-neutral PRs, tracked in #523**
  (started 2026-10-05; 1,333 smells on `main`, 0 bugs, gate green). PR 1,
  server code, is #524 (v1.11.199, merged). PR 2, the "possible defect"
  findings in the UI and the Bruno library, is #525 (v1.11.202 /
  OTST_V2.0.101). PR 3, `public/js/scenarios.js`, is #526 (v1.11.204): 340 of
  that file's 373 findings. PR 4, the HTML pages, is #527 (v1.11.206). PR 5,
  the Bruno library, is #528 (1.11.345 / OTST_V2.0.188): 377 of 426. The
  gate only judges new code, so none of this blocks a release. What they
  established:
  - **#528's method, for a library rewrite:** plan rewrites from the AST
    (espree, in `Oscar_Server/node_modules`), not from text. Offsets in
    Sonar's `textRange` count UTF-16 units: a line with an emoji shifts a
    Python index. Read every `a && a.b` → `a?.b` whose value is kept or
    passed on: `null` becomes `undefined`, and `a?.b()` throws where `a` is
    `''`. Bruno's sandbox has no `structuredClone` (its globals are listed in
    `@usebruno/js/src/sandbox/node-vm/constants.js`), so S7784 stays. The
    simulator replay (`record before` from a `git archive` copy of `main`,
    so the branch can be edited while it runs) is the check for the
    library. The two HTML report writers have no tests: run old and new
    on the replay's `runs/*.json` and on random variants of a
    `.report_tmp.json`, strip the footer's clock, then break each rewritten
    line to prove the comparison sees it. In `sed`, `&` in the replacement
    is the match: that garbled the first harness.
  - **The findings are public.** No token is needed:
    `https://sonarcloud.io/api/issues/search?componentKeys=TOP-PHE_UIC_OSCAR_Temporary&branch=main&resolved=false&ps=500`
    (add `&pullRequest=N` instead of `branch` for a PR). Each issue carries an
    exact `textRange`, so a rename-type rule can be applied by range and
    asserted against the text it expects.
  - **`isNaN(x)` → `Number.isNaN(x)` is not a rename.** `Number.isNaN` does
    not convert its argument: on a `Date` it is always false. Test
    `date.getTime()`. `parseInt` and `NaN`, by contrast, are the same objects
    under `Number`.
  - **`a && a.b` → `a?.b` only differs when `a` is `0`, `''` or `false`**, and
    then only if the value is stored or passed on. Read those sites; the ones
    in a condition, a `||` fallback or a `!!` need no thought.
  - **What Sonar accepts for an ignored exception (S2486)**, worked out from
    which catches it flags: it only looks at a `try` with two or more
    statements whose catch parameter is unused. `catch { … }` with no binding
    passes; so does an empty block that holds a comment. A comment next to a
    statement, with an unused `(_)`, does not.
  - **A super-linear regex (S8786) is fixed by leaving one way to match**, not
    by tuning quantifiers, and proved by running old and new over every string
    on a small alphabet (7–10 characters, a few million inputs, seconds in
    Node). Trailing-run trims (`/x+$/`) become a loop.
  - **Not everything Sonar asks for is taken.** `for…of` over a `Buffer`
    measured 5× slower than the indexed loop (`zip.js`, S4138), so it stays.
    Code inside an already-applied migration is not restyled either. A finding
    left open on purpose is named in the CHANGELOG entry with its reason.
  - **The pages have a compile check now** (`tests/unit/ui-scripts.test.js`,
    #525). ESLint ignores `public/` and the inline-script lint only looks for
    a stray closing script tag, so a syntax error in a page used to reach
    `main` unnoticed. The same file runs page helpers in a bare `vm` context:
    `loadFunction(file, name)` lifts a top-level function out of a page by its
    `function name(` line and the next `}` at column 0. Use it for any pure
    helper touched in PRs 3 and 4.
  - **A trim after a collapse needs no quantifier.** `/^_+|_+$/g` right after
    `.replace(/_+/g, '_')` only ever meets one character at each end, so
    `/^_|_$/g` is the same thing and cannot backtrack. It is not the same
    where underscores the user typed survive (the ancillary code in
    `scenarios.js`): that one needs a real trim.
  - **Check the lines you touch for other findings first.** A pre-existing
    smell on a line you rewrite is reported on the PR as new. Sonar's
    newer rules also matter here: 20 un-awaited promises in `scenarios.js`
    (S9383) were typed as *bugs*, and a PR that rewrites such a line fails
    the gate. #526 fixed them first, before any restyling. Check for a new
    bug-typed rule the same way before PRs 4 and 5.
  - **Reading "ignored exception" findings found a real defect, #534:** Test
    Config treated any failed datafile load as "no datafile yet", and the
    scenario wizard then saved a fresh file over the stored one. It was fixed
    on its own (v1.11.201, the `loadForEdit` bullet above), not inside the
    clean-up PR. Reading a finding is worth more than clearing it.
  - **A linear-time test should fail in seconds, not minutes.** Size the input
    so the old pattern takes a few seconds (60,000 digits for `parseVersion`).
    At 100,000 a regression would have held CI for minutes before failing.
  - **An action nothing awaits ends in `.catch(reportActionError)`** (#526).
    The click, change and timer handlers of `scenarios.js` are not async, so
    a bare `saveDatafile();` loses any rejection. `reportActionError` logs it
    and shows the reason as a toast. `ui-scripts.test.js` reads the source
    for a top-level async function called as a bare statement; a new one
    fails it.
  - **Flatten a nested conditional without touching the template.** Either
    `let x = ''; if (cond) { x = <the same template>; }`, or work the inner
    piece out in a variable before the template. The text of the template
    does not change, so neither does the HTML. Sonar does not look across a
    function boundary: a condition inside an arrow function inside a template
    is not "nested".
  - **Compare the old and the new page in a browser, by hash.** With no DOM
    harness for `public/`, this is the check that a restyling of a render
    function changed nothing: on a throwaway server, capture what the page
    builds and draws (every card, the framework editor, the wizard, the file
    the wizard would save with `Math.random` fixed), put
    `git show main:…/scenarios.js` over the file, reload, capture again,
    compare. #526 compared 86 captures. Restore the file with
    `git checkout --` and check `git status` straight after.
  - **A commit that only renames can be proved.** Undo the rename in both the
    old and the new text with the same regex and compare: any other change
    shows. Used for `Number.parseInt` and `replaceAll`.
  - **`esc()` keeps `replace()` with a global regex, in every page.** Sonar
    (S7781) asks for `replaceAll('<', ...)`. #526 did that in `scenarios.js`
    and CodeQL stopped recognising the encoder: it reported three escaped
    values reaching `innerHTML` as XSS. The data-flow paths in the SARIF
    (`gh api repos/.../code-scanning/analyses/<id>` with
    `Accept: application/sarif+json`) run straight through the `replaceAll`
    chain. The security scanner wins; the five findings stay open. PR 4 will
    meet the same encoder copied into the HTML pages: leave it alone there
    too.
  - **A large diff in a file makes CodeQL report that file's old alerts as
    new.** #541's check failed with 16 alerts, 13 of them open on `main`
    since May. `gh api .../code-scanning/alerts?ref=refs/heads/main` tells
    old from new. The 12 high ones (`Math.random()` feeding fields CodeQL
    reads as personal data) were fixed for real with `randomInt()` on
    `crypto.getRandomValues()` (#542). The `CodeQL` results check is not in
    the required list (`Analyze (javascript-typescript)` is), so GitHub would
    have merged with it red: read the checks, not only the merge state.
  - **Left open in `scenarios.js` on purpose (33):** the 5 in `esc()`; 20 functions over the
    complexity limit (S3776) and the 72-case switch (S1479), not planned; 4
    sequential `await`s in a loop (S9382); 2 TODO comments (S1135);
    `e.returnValue` in the unsaved-changes prompt (S1874), which older
    browsers need.
  - **PR 4, the pages, is #527 (v1.11.206): 90 of 113.** Five HTML pages changed.
    What it added to the method:
    - **A page can be compared with itself without a browser.** Run the
      page's inline script from `main` and from the branch inside
      `with (proxy) { … }`, where the proxy answers every unknown name with a
      stub and a fake `document` records each write (`innerHTML`, text,
      `checked`, Blob content, fetch calls, dialogs). A closing
      `proxy.__hook = c => eval(c)` inside the block lets the test set the
      page's `let` state and call its functions. Same scenarios against both,
      and the two recordings must be equal. Scratch work, not in the repo.
    - **Then prove the comparison reaches the changed lines:** break each
      changed expression in turn and check that it reports a difference. The
      first run missed nine sites (a function never called, a `fetch` that
      never answered, a fake element without the attribute it was selected
      by). A comparison that says "identical" has shown nothing until this is
      done.
    - **`getAttribute('data-x')` and `dataset.x` differ for a missing
      attribute:** `null` against `undefined`. Harmless when the page writes
      the attribute itself, but read each site.
    - **Do not rewrite a read that feeds an open code-scanning alert.**
      `switchHttpTab()` in `report-builder.html` keeps `getAttribute`: the
      value is the source of alert 37, and `dataset` might hide the flow from
      CodeQL without fixing it. `gh api …/code-scanning/alerts?state=open`
      lists the lines to stay off.
    - **`word-break:break-word` → `overflow-wrap:anywhere`** is the same
      rendering by definition (CSS Text 3). Checked by measuring 1,600 layouts
      in Chromium, with a control showing the measurement tells other wrapping
      rules apart. `overflow-wrap:break-word` is *not* the same in table cells
      and min-content boxes.
    - **`<\/script>` inside an inline script is not a needless escape**
      (S6535), whatever Sonar says: the HTML parser needs it.
    - **Take a nested conditional out as a top-level function** when it
      depends only on its inputs. `loadFunction()` can then test it, and the
      host function's complexity does not go up.
    - **Left open on purpose (23):** 21 `replace(/x/g)` in the pages' encoders,
      the one `getAttribute` above, the one `<\/script>`. Three tests in
      `ui-scripts.test.js` pin them. Out of scope: 97 contrast and 8 other
      accessibility findings (decision pending), 15 functions over the
      complexity limit.
- **Express 5 since 2026-09-05 (#492).** Arrived as a Dependabot bump —
  express 4.22.2 → 5.2.1 — because express 4 pins `qs: ~6.15.1`, so qs
  could not move to 6.16.0 without it. The whole migration was **one line**:
  the SPA fallback in `src/server.js`. Express 5 ships path-to-regexp v8,
  where a bare `'*'` route is a hard **parse error at require-time**
  (`TypeError: Missing parameter name at index 1: *`) — it does not fail a
  request, it fails `require('src/server.js')`, so `tests/unit/server.test.js`
  died as "Test suite failed to run" with **0 failed tests**, and CI reported
  `1343 passed` while silently never running that file's 30 tests. A suite
  count that drops while the test count stays green is the signature.
  - **Use `/{*splat}`, not `/*splat`.** The Express 5 migration guide's
    headline suggestion, `/*splat`, is *not* equivalent to Express 4's
    `'*'`: it matches every path **except** the root `/`. Only the braced
    `/{*splat}` matches the root too. Both load without error.
  - Nothing else needed changing — swept and verified: no other wildcard or
    regex route paths, no `:param?` optionals, no `req.query` assignment, no
    `req.param()`, no `res.send(<status>)`, no `res.redirect('back')`, no
    `app.del()`, no `req.host`. All 21 `req.body` destructuring sites already
    used `req.body || {}`, which matters because **Express 5 leaves
    `req.body` `undefined`** (not `{}`) when there is no body or the
    Content-Type doesn't match — verified empirically. The two unguarded
    `req.body.<prop>` reads (`admin.js:756`, `auth.js:357`) sit behind
    `express-validator` `validate([...])`, which 400s before the handler.
  - Peer deps were already Express-5-ready at their existing pins:
    express-rate-limit 8, express-validator 7, helmet 8, multer 2.3,
    swagger-ui-express 5.
  - **Touching the fallback line re-opened a dormant CodeQL alert.** The
    handler's `fs.existsSync`/`res.sendFile` had always been there, but
    CodeQL scopes to the PR's diff — editing line 573 made the whole handler
    "changed code" and `js/missing-rate-limiting` fired high-severity. Same
    trap as the §2 coverage-push notes: a one-line edit can inherit an alert
    for code you didn't write. Fixed per this repo's standing convention (a
    real limiter, never a suppression) with a dedicated `spaShellLimiter` —
    its own bucket, not `fileDownloadLimiter`'s, because the SPA shell is the
    unauthenticated entry point for every navigation and must not consume the
    report-download budget.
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
  logged, not asserted (open OTST point, see §6). At those two stages an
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
  passengers, `expectedProductAbsent`), `applyGroupLimit()`. Step 01 grades a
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
- **Fare offers for a requested section** (#903, fares 1a, 1.11.372 /
  OTST_V2.0.205, simulator 0.43.0). A scenario's `requestedSections`
  [{ startPlace, endPlace }] (station codes or URNs) goes in the offer request
  (`buildOfferCollectionRequest`), `isPartOfInternationalTrip` on the trip
  specification; `FARE_ADMISSION` in the requested offer parts asks the fares.
  `library-bruno/fares.js` (pure but `checkFareOffers()`) grades `offers[].fares`
  in step 01 after the status check, one aggregated check per rule (O1–O15):
  OSDM's `Fare.required` + `passengerRefs` (not required in 3.8, kept on
  purpose), type asked, regional validities, after-sales conditions,
  validity range, a fare per passenger in each fare offer (a free child
  priced 0), coverage of the first section (gap FAIL, overlap WARNING),
  CLUSTERING clusters (outside OSDM's five, or allowing a more flexible one:
  WARNING), TCOs (WARNING), negative price, fares not asked (O14 FAIL; fare-only
  offers are then removed so the product checks see products only).
  `desiredFareCluster` chooses the fare offer (`fareOfferId`); `bookMode`
  is read but booking fares is #906, so a fare scenario ends after 01. The
  five variables are in both reset lists. Simulator: `fares` in every
  profile (#824 rule), offers per cluster next to the product offers (alone
  when only `FARE_*` parts are asked; none to give: no offer and an
  `OFFER_NO_RESULTS` warning; #1046, simulator 0.58.0), wrong
  variants by the section's start station (`0000080`–`0000085`); the
  data-file scenarios are gamma's only (`SIM_FARE_`, `SIM_WRONG_FARE_`).
  `routeSummary` (3.7) and `isProviderFee` (3.8) are in `ABSENT_BELOW`. Test
  Config: `buildFareFields()`; the section input is handled by
  `inputRequestedSection()`, in the input's list (`INPUT_GROUPS`), and
  `buildSelect` compares as text so a
  boolean stored flag shows.
  **Search criteria and trip ids** (#904, fares 1b, 1.11.373 / OTST_V2.0.206):
  the same request member goes with a SEARCH trip and with `offersByTripIds`
  (`offerRequestByTripIds()` keeps it); `isPartOfInternationalTrip` stays a
  trip specification's (OSDM up to 3.11; OSDM#1608), so the editor offers it
  for those only (`fareInternationalField()`). **A section outside the trip
  is the scenario's fault**: 01's before-request keeps
  `sectionsOutsideTrip()` (against every station of a specification or of the
  trip chosen by id, `__chosenTripLegs`; against a search's origin, vias and
  destination only a reversed section) in `__fareSectionsOutside`, and the
  after-response fails one check naming the scenario's data before reading the
  answer. The request still goes out: a step cannot skip itself and route
  (#652). The trip search path is `tripsCollectionPath()` (`tripIds.js`):
  `trips-collections` from OSDM 3.10 (OSDM#1487). The wrong fare scenarios
  ride one-leg trips from their variant stations (trips 25–30), or the check
  would stop them.
  **Negative fare requests** (#905, fares 1c, 1.11.376 / OTST_V2.0.209,
  simulator 0.45.0): `expectFares: false` makes `checkFareOffers()` take
  `checkNoFares()` first, before the "asks fares?" branch: check N (no fare,
  FAIL) or, when the request named its parts without `FARE_*`, O14; O1–O13 do
  not run. It ends the scenario (true) unless `bookMode` is PRODUCT, which
  goes on with `productOffersOf()` (#207). "Domestic → no fare" is in no OSDM
  version up to 3.11 (OSDM uses `isPartOfInternationalTrip` for VAT), so it is
  only ever this expectation, never a rule OSCAR applies by itself (#242 D4).
  An empty `requestedSections` list is sent as it is only by a fare request
  (`sectionsToSend()`; `fareFieldsOf().emptySectionList`); the editor never
  stores one. The simulator's `faresWithoutSection` variant is chosen by the
  trip's origin (`0000086`, trip 31), the only variant without a section
  start. #244 case 2 (section = whole trip) waits for OTST (#242 D5).
  #941 (1.11.387, data only) adds N2/N4 by the other forms: an empty list by
  search, no section and an empty list by trip id (`SIM_NHF_FARE_*_SRCH_38` /
  `_TRIPIDS_38`); `datafile.test.js` ties `offersByTripIds` to `_TRIPIDS_` in
  the code.
  **The fare sale** (#906, fares 2, 1.11.377 / OTST_V2.0.210, simulator
  0.46.0): step 01 books the fare offer chosen when no FAIL-level check
  of it failed (`fareSaleDecision()`, `__fareSale`) and routes to 02;
  `bookMode` PRODUCT goes on with the product offers instead. 02, 05,
  06, 07 call `library-bruno/fareBooking.js` right after their status
  and JSON checks, and 06b's `checkFulfillmentReadStep()` does, so no
  product validator sees a booking of fares; 02 goes straight to 05
  (no passenger update), 07 keeps the fare ids in
  `admissionReservationAncillaryBookingPartsIds` and ends the scenario,
  or goes on to the refund (next note).
  Offered and booked fares are paired by content (`pairFares()`: id, else
  passengers through the booking's ids, then section and price, ties by
  text). A fulfilment naming a fare, or naming no part, is a fare
  fulfilment. Simulator: fare offers are remembered for booking,
  `BookedOffer.fares`, one fulfilment of fares only (no document,
  control number or issuer; `FARE_FULFILLMENT`), variants
  `fare-not-in-fulfillment` / `fare-fulfillment-document` by last name.
  A `Fare` is a closed schema: a booked one gets a status and nothing of
  an admission's confirmation (`confirmedOn` would break conformance).
  **The fare refund** (#907, fares 3, 1.11.379 / OTST_V2.0.212, simulator
  0.48.0): a fare REFUND scenario goes from 07 to 10
  (`prepareFareRefund()` in `library-bruno/fareRefund.js` sets
  `fulfillmentIds`, `__bookingFulfillmentIds`, `confirmedPriceAmount` and
  `__fareRefundFulfillments`, which a product sale gets from
  `postCreateBookingResponse()`). 10's before-request returns early on
  `prepareFareRefundRequest()`: the fare fulfilments in full, no partial
  refund of fares (a partial flag is warned and degraded). The refund
  steps keep their own checks; R1–R4 are added at 10
  (`refundOfferChecks()`), 12/14/16 run `checkFareBookingInRefund()`
  instead of `postCreateBookingResponse()`, and R5 is
  `checkRefundScopeOnBooking()` (`refunds.js`), which reads `fares` among
  the booking parts. The fee rule of a fulfilment (`feeRuleOf()`) is
  COMBINING or CLUSTERING when all its fares are and none the other way,
  else OTHER (nothing checked). `fareRefundFee` (cents) is sent only for
  CLUSTERING fares whose fee is the provider's (`isProviderFee`, default
  true), from OSDM 3.8 (`RefundSpecification.refundFee`), as one
  specification per fare fulfilment holding `fulfillmentId` and
  `refundFee`: the provisional form of #242 D6, to change when OTST
  answers. R3 reads the fares' REFUND windows through
  `afterSalesRules.js` at the refund offer's `createdOn`. Simulator: a
  fare's own fee is its REFUND window valid at the time (none: nothing
  back), a stated fee is shared over the fares, COMBINING fares come from
  a section starting at `0000087` (`fares.variants.combiningFares`, not a
  wrong variant), wrong variants `fare-wrong-combining-fee` and
  `fare-ignores-refund-fee`. `version-copies-lib.js` gives a scenario
  with `fareRefundFee` no copy below 3.8. **The simulator of the tests
  runs on a fixed clock** (`tests/helpers.js`, 2026-11-02T09:00Z): a test
  date must be fixed too, never "now plus N days".
  **Fare reservations** (#255, fares 4, 1.11.382 / OTST_V2.0.215,
  simulator 0.50.0): `FARE_RESERVATION` for a passenger of type BICYCLE;
  from OSDM 3.8 a reservation part in `FARE_MODE` (osdm.io, handling
  reservations), checked by `library-bruno/fareReservations.js` (V1–V12).
  Step 01 selects the chosen offer's fare reservations
  (`optionalReservationSelections`: OSDM books only the mandatory ones
  unasked); `fareBooking.js` counts them as fare parts
  (`farePartIdsOf()`, `__fareReservationIds`), never as products
  (`productPartIdsOf(booking, offer)` leaves out FARE_MODE ones and those
  that pair with the offer's, so a provider booking one in product mode
  fails V1, not F4). An offer holding only fare reservations is a fare
  offer (`hasFareParts()`), and O7 lets a bicycle held by a reservation go
  without a fare. One defect, one check: a bicycle with a reservation in
  product mode fails V1 only (V3 asks for a reservation, any mode). At 06b,
  an error or an empty fulfilment is allowed (V12, osdm.io). Below 3.8:
  one WARNING, nothing checked; `version-copies-lib.js` gives such a
  scenario no 3.6 or 3.7 copy. Simulator: a bicycle has no fare, its place
  is its fare (`bicyclePlacesOf()` in `fares.js`, one per bicycle and leg
  of the section, marked by the hidden `FARE_PLACE` of `reservations.js`);
  booked only when selected, fulfilled with the fares; variants
  `bicycleReservationProductMode` (station `0000088`) and
  `fare-reservation-product-mode` (last name). `displays.js` puts its own
  `validationLogger` on the global object when loaded: a unit test that
  watches the global logger sets it again after requiring a module that
  loads `displays.js`.
  **Fare templates from DB's real fares** (#1047, part B of #1045,
  released with #1048). `OSDM_Simulator/fares/
  templates.json` is **generated** by `scripts/fare-templates.js` from DB's
  offline delivery (`OSCAR_Test_Infos/FARE Examples/1080_2024.02.gtm.json`,
  private repository; public CEN data of 2024). The delivery is read from
  stdin: a path from the command line is Sonar's S8707. It holds 26 regions
  (`REGIONS` in `fare-templates-lib.js`), each a shape (ends, route tree,
  distance, `pair` / `direction`) and its 27 fares. No station, company or
  card of DB's is written outside `about`: `leaksIn()` checks it, and a
  test refuses four-digit strings. `gtm-reader-lib.js` scans the delivery
  in pieces, since one string cannot hold 1.3 GB. DB labels a child's
  second-class 25 % card fare as the adult's in every region;
  `correctDuplicates()` gives it back (DB rounds to 10 cents).
  `src/osdm/fareTemplates.js` `onlineFare()` lays a template fare on
  `placeOf(role, n)` (entry, then route in reading order, then exit) as an
  online Fare, valid in every version from 3.6 to 3.12.
  **The generator uses them** (#1048, 1.11.439 / OTST_V2.0.237, simulator
  0.59.0). `templatesFor()` (`fares.js`) chooses a border template where
  the section starts or ends at a `fares.borderPoints` station (0000004,
  0000070, 0000089 in every profile), else one from station to station,
  by a hash of the section. `placesFor()` lays it: the section's ends,
  the trip's stops opening the next route items, else `99…` stations of
  the simulator's own. `clusterPrices()` keeps NON_FLEX < SEMI_FLEX <
  FULL_FLEX (80 %, 60 %; F9). `fareChoiceOf()` picks each passenger's
  template fare: the constraint of its age, a child's fare at 0 under
  `freeUnderAge`, the card slot of the card's reduction, the GROUP family
  from six weighted passengers, a bicycle fare without fare-mode places.
  Variant `alternativeRoutes` (0000089) gives every route of a pair. The
  29 `_38` fare scenarios gave the same checks before and after; the eight
  new `SIM_FARE_*` scenarios give the plain sale's 116 checks: OSCAR has
  no check of their particulars yet (#1045's next part).
  **What a fare says, checked** (#1045 review, 1.11.440 / OTST_V2.0.238,
  simulator 0.60.0). `library-bruno/fareDetails.js` (pure), turned into
  checks by `detailChecks()` in `fares.js`, all WARNING (OSDM leaves the
  reading open): O16 a `requiredCards` card no passenger of the fare holds
  (code and issuer), or an empty list; O17 an age on `__travelDay` outside
  the fare's `passengerConstraints`; O18 a class asked with no fare offer
  (a bicycle's fare ignored); O19 `utcOffset` ≠ − the dates' offset
  (OSDM: minutes *added* to get UTC; a real provider wrote 0 at +01:00);
  O20 an offer's `coveredSections` naming a leg not a `timedLeg` of its
  trip (a real provider named its transfer leg). **O8 reads a fare's
  coverage from four places** (`coveredOf()`): `coveredSection`, the
  connection points, the route's ends (`routeEndsOf()`: the top
  `routeItem`'s indices, else the bare `routeItemList`, as a real provider
  sends it), the offer's covered sections; a real fare answer had only the
  last two, so O8 warned "cannot be checked" on every fare. Simulator
  variants by the section's start: `realAnswerForm` 0000060 (not wrong:
  that form, `SIM_FARE_REAL_FORM_1ADT_38` in the run list), `cardNotHeld`
  61, `agesOutside` 62, `otherClass` 63, `datesOffset` 64,
  `coveredLegUnknown` 65 (`applyDetailVariant()`, `offerCoverageOf()`);
  their `SIM_WRONG_FARE_*` scenarios warn only (`WARNING_ONLY`). A
  WARNING-level fare check is a log line, not a test (`record()`), so no
  scenario's number of checks moved, nor the catalogue's `checks`.
  **Overlapping fares (O8) and a wrong COMBINING refund fee (R3) fail**
  (#1055, 1.11.442 / OTST_V2.0.239, maintainer 2026-10-29: both are
  money). As tests they add one check to every fare offer with a section and
  one to a COMBINING refund: the catalogue's `checks` and *What is tested*
  moved with them (`replay.js catalogue` on the fare `_38` scenarios). An
  overlapping offer is no longer booked (`fareSaleDecision()`).
  `SIM_WRONG_FARE_OVERLAP_*` and `SIM_WRONG_FARE_COMBINING_FEE_*` left
  `WARNING_ONLY`; their descriptions said "a WARNING" until 1.11.445, and an
  AI analysis read the failure as OSCAR's mistake: **a scenario's
  description is what an analysis takes as its expected result**, so a
  change of severity changes it too (copies: `copyOf()`'s description).
  **A step's checks work on a copy of its answer** (#1045, 1.11.445 /
  OTST_V2.0.241). Bruno stores the response object after the scripts ran,
  and the report and `run_requests` keep that object: `body.offers = …` in
  `fares.js` left a stored answer without the fare offers the provider sent
  (an analysis read `"offers": []` next to a failed "no fare" check). Steps
  01 and 10 read `workingCopy(res.getBody())` (`envUtils.js`, a shallow
  copy: the checks only set top-level members), and
  `postPatchRefundOfferResponse()` reads a single `refundOffer` as a local
  list. A step whose checks set a member on their answer does the same.
  **A transportable is not a person** (#1045, a fare expert's review,
  1.11.444 / OTST_V2.0.240, simulator 0.61.0). `library-bruno/transportables.js`
  (OSDM's TransportableType, with 3.5's spellings): reference, type and
  cards only, in the offer, booking and exchange requests
  (`passengerSpecsOf()` in `scenarioParser.js`), and 03/04 leave it out
  (`choosePassenger()`). The data file's schema asks every passenger for a
  date of birth, name and contact, so the data keeps placeholders and the
  requests drop them. A fare-only offer request asks no
  `requestedFulfillmentOptions` (`asksFaresOnly()`). **In DB's fares a
  bicycle is a passenger type with an admission fare, not an ancillary**
  (maintainer, 2026-11-02): the simulator answers so;
  `SIM_FARE_BICYCLE_ADMISSION_*` asks `FARE_ADMISSION` + `FARE_ANCILLARY` so
  a provider may answer either way, and the simulator checklists tick P1.11
  `FARE_ANCILLARY` (maintainer: declared, the simulator takes it), so the
  references do. **The checklist generator can run here**: `docx` in a
  scratch folder (`NODE_PATH`), `py -X utf8 post.py` (without UTF-8 mode
  Windows reads the answers in its code page and garbles "…"); compare the
  old and new answers with `answersOfDocx()`. Simulator fares carry
  `accountingRef` (the carrier, `SIM-<template>-<serial>-<tariff>`), kept
  when booked.
  **Five fare reference scenarios from #1048's** (1.11.446 /
  OTST_V2.0.242): `OTST_FARE_FIRST_1ADT`, `_REDUCTION_CARD_1ADT` (limit
  `REDUCTION_CARDS`: the test admits `SIM_FARE_CARD_` sources),
  `_FAMILY` (limit `FREE_CHILD`; `freeChildPassengers()` now changes the
  youngest passenger with an age only), `_BICYCLE_ADMISSION` (passenger
  type BICYCLE, nothing under Fares) and `_GROUP_6ADT`, 117 checks each.
  Left out on purpose: TRANSIT and ROUTES (the simulator's border and route
  stations), REAL_FORM (a variant), and REFUND_NON_FLEX (it expects a refund
  offer of 0, where a provider may refuse to refund a non-refundable fare;
  needs OTST's reading first).
  **A refund names the fulfilments the confirmation gave** (1.11.447 /
  OTST_V2.0.243, from a real provider's fare run: its booking at 07 had
  `"fulfillments": []` after 06 gave two, and the fare refund sent
  `{"fulfillmentIds": []}`). Step 06 keeps them
  (`library-bruno/confirmedFulfillments.js`, `__confirmedFulfillments`, in
  both reset lists and `SUBRUN_SALE_STATE`); at 07 a booking not listing
  them is a WARNING (OSDM does not require `Booking.fulfillments`) and the
  refund or exchange names them; with none from either, 07 fails one check
  and ends the scenario (`stopWithoutFulfillment()`: a step cannot skip
  itself, #652). F5 is "Every booked fare is in a fulfilment"; the product
  path's #250 failure applies only when the confirmation gave none.
  **A refund of fares in every form of offer request** (1.11.450 /
  OTST_V2.0.245): `SIM_FARE_REFUND_SRCH_1ADT_*` and `_TRIPIDS_1ADT_*` (trip
  1, the section the whole trip), catalogue `OTST_FARE_REFUND_SRCH_1ADT`
  (181) and `_TRIPIDS_1ADT` (188). A fare entry is never converted to another
  form (its section names its trip), so **a fare capability needs one
  simulator scenario per form**, or a provider declaring one form gets none.
  **A booking read that lists no fulfilment, end to end** (1.11.451 /
  OTST_V2.0.246, simulator 0.62.0): variant `booking-without-fulfillments`
  (`bookingAsRead()`, `GET /bookings/{id}` only), passenger list 40,
  `SIM_VARIANT_BOOKING_WITHOUT_FULFILLMENTS_REFUND_1ADT_*` and
  `_FARE_REFUND_1ADT_*`: no failed check, a WARNING at 07 and at 14. At 14
  `_fulfillmentsKnown()` (`refunds.js`) reads the confirmation's fulfilments
  when the booking lists none: parts checked, their state not. **A replay's
  simulator must be the one just started**: an old one still on the port
  (`EADDRINUSE` in its log) answered the first recording of this change.
  **Every booking read after 07 is held to the fulfilments seen before**
  (#1298, OTST_V2.0.263): refund 12/14/16 and exchange 13/15/17 (which ask
  `embed=ALL`) call `checkBookingStillLists()` (`confirmedFulfillments.js`)
  against `__fulfillmentIdsSeen` (06's, then 07's and exchange 14's added;
  06 starts it again; in both reset lists and `SUBRUN_SALE_STATE`): one
  WARNING per read, never a test. The refund scope's own line is INFO now,
  and a refunded fulfilment the booking dropped keeps its parts from the
  confirmation (they read "left out of the refund" before).
  `SIM_VARIANT_BOOKING_WITHOUT_FULFILLMENTS_EXCHANGE_1ADT_*` shows it on
  the exchange. A FAIL there is the maintainer's call (#1297).
  **A searched trip may start at another stop place** (1.11.461 /
  OTST_V2.0.251, from a real provider's search: one trip started by tram
  from the tram stop by the station asked, then a walk and a train, and O8
  read its fares as a gap). `tripOfOffer()` (`fares.js`) finds an offer's
  trip by `coveredTripId`: its transfer legs are walks, which need no fare
  (`coverageOfPassenger()` takes one where no fare starts); for a request by
  search criteria only, its trains' first (or last) stop stands for the
  section's start (or end) when they do not call there, and one O8 WARNING
  names those offers (a log line, so no check count moved). A trip
  specification or trip id is the scenario's own (#904 stops it first).
  **The sale is decided on the chosen offer alone** (`chosenOfferChecks()`:
  the step's checks re-run on `{ ...body, offers: [chosen] }`): a failure of
  another offer stays a failed check of 01 and no longer stops the sale;
  `fareSaleDecision(checks, chosen, all)` names it in its INFO line.
  **The simulator answers so** (1.11.464 / OTST_V2.0.252, simulator
  0.64.0): fares variant `nearbyStopTrip` (0000066, every profile), for a
  search only, adds a second trip (`nearbyStopTrip()`, `offers.js`: tram
  0000067 → 0000068, a transfer leg walking to 0000069, a train to the end)
  and its fare offers after the direct trip's (`nearbyTripOffers()`,
  `fares.js`: fares bound to the two rides by train links, the offer's
  covered sections naming them, then one offer with a fare per ride), each
  remembered with its own trip. `SIM_FARE_NEARBY_STOP_SRCH_1ADT_*` (trip
  44): no failed check, one O8 WARNING; on the collection before 1.11.461
  it failed O8 and stopped at 01. OSDM 3.6 requires `serviceBrandCode` in a
  train link: the simulator's own codes (901, 902).
  **A fulfilment links to a fare through `bookingParts`, and need not**
  (#1208 / #1209, 1.11.504; #1215, 1.11.512 / OTST_V2.0.257, simulator
  0.66.0). OSDM 3.x describes `BookingPartReference` as a reservation,
  admission, ancillary or fee, yet a fulfilment "refers to … offer parts or a
  fare"; one provider named no fare, another named its fares. The OSDM
  experts settled it in UnionInternationalCheminsdeFer/OSDM#1699
  (2026-11-13): `Fulfillment.bookingParts[].id` may name a fare (the
  description says so from a new version, no backport), and the link is
  usually not needed, a fare fulfilment being usually empty; the fare is
  confirmed on the booking id. **Which fares a fulfilment holds is
  `fareFulfillments.js` `fareHoldings()`**, the one reading for F3/F5, the
  fare refund (`fareFulfillmentsOf()`) and R5: the fares it names (a real
  provider gives one fulfilment per fare naming it), from 3.11
  `billingReferences` (accounting company + an accounting id in common),
  else the fare fulfilment naming none (several such: `shared`, compared
  together or not at all). F3 fails only an id that is no part of the
  booking; F5 fails a fare no fulfilment holds (a list naming some fares and
  leaving one out). Naming a fare is neither graded nor told: the INFO lines
  F7 / R6 of 1.11.504, kept "until OSDM answers", went in 1.11.512. **A
  billing reference names one fare**: two fares of one tariff share an
  accounting id, so a reference counts first for a fare its own fulfilment
  names, else takes one not yet held, of its own price first (the first
  recording hid the fare left out on zeta). The simulator named fare
  reservations only in 0.65.0 and names its fares again in 0.66.0, with
  `billingReferences` from 3.11 (`rankOf(provider.osdmVersion)`, since
  `shapeAnswer()` must return the same object from 3.8), and its fare refund
  breakdown names them too (the catalogue's fare refund `checks` went 3 down
  in 0.65.0 and back up in 0.66.0). What a fulfilment or refund offer holds
  stays a hidden property (`heldIdsOf()`, `REFUNDED_PARTS`): variant
  `fare-not-in-fulfillment` leaves the last fare out of `bookingParts` (F5),
  and refunds and exchanges must still find it, so never read a fulfilment's
  parts from `bookingParts` there.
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
    Framework since #748 (the bullet on offer request forms above).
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
- **The scenario catalogue is the simulator's scenarios under generic codes**
  (#612, 1.11.237). `scenario_catalogue.json` holds no scenario data: each
  entry names a `SIM_…` scenario of `simulator_datafile.json` (`source`), says
  what it tests (`purpose`), how many checks it gave in the replay (`checks`)
  and may change only `…MaxWaitMinutes` fields (`set`).
  `utils/scenarioCatalogue.js` (pure) builds the data file from both and the
  requirements of each entry; the copy is the #540 one with `source_id:
  "catalogue"`, and an entry needing what the framework does not declare is
  refused (golden rule). `tests/unit/scenario-catalogue.test.js` keeps the file
  sound and schema-valid; `node scripts/replay.js catalogue` (simulator) checks
  the numbers against a recording. A scenario of the simulator that a
  catalogue entry names cannot be renamed or removed without the catalogue.
  **Each entry carries `needs`** (#681, OTST_V2.0.141): what it needs from
  the provider's data, equal to `dataNeedsOf()` of its source with
  `simulatorFacts(gamma.json)` (a test pins it; regenerate, never hand-edit).
  A reservation counts only if the scenario exercises it; an overrule code is
  a provider value, not a tariff need. Parts 2–3 of #681 use it to choose the
  train and tariff at copy time and to report what is left to complete.
  **Part 2 (1.11.255): `utils/catalogueMatch.js`, pure.** `adaptCatalogueDatafile()`
  runs in `copyContext()` on the catalogue only, so preview and copy see the
  same adapted scenarios: overrule code from `iropsCodes.refund` (a listed
  code it does *not* declare for the refusal probe), product removed,
  after-sale tariff from `offerCriteria.flexibilities` (#687,
  `afterSaleFlexibility()`: own if declared and not NON_FLEXIBLE, else the
  most flexible declared, FULL_FLEXIBLE if none). A provider may sell only
  non-flexible tariffs and refund them; never ask it for one it does not sell.
  Any other scenario with a flexibility (#691, `saleFlexibility()`): own if
  declared, else the most flexible declared, unchanged if none declared.
  The list is set in the Test Framework's 💶 Tariff Flexibility section
  (`fw-offer-pill`): before #691 no page showed it, so it was always the
  default three. `suggestTrip()` preselects a journey
  of as many legs, else the first train; Test Data carries no reservation or
  class, so those needs come back as `toCheck`, never guessed.
  **Where a copy goes (#1019, 1.11.427 / OTST_V2.0.231).** `suggestTrip()`
  and `otherRouteFor()` go through `trainServicesFor()`: a one-leg trip
  takes a train of its source's own route first (`sameRoute()`, stop places
  by `stopKey()`): on the simulator the stop places choose what is tested
  (`0000094` horizon, `0000095`/`96` ticketing, `0000099` expiry…), and
  placing every copy on the first train broke them. A trip specification
  goes only on a service naming its number and operator code
  (`namesBoth()`; `testDataChoices()` carries `operatorCode`), else gets
  none: the copy preview marks it to complete, the checklist apply leaves it
  out as `noNamedTrain`. The simulator references' trains all name both
  (`namedTrains()` in `buildReference()`: the provider's own carrier on
  every train, #1021; a search trip's train the number the simulator runs on
  its route, `simulatorTrainNumber()`, pinned to its `tripFromSearch()`,
  #1027: a number of OSCAR's own was in no answer, and every trip-id copy
  failed at 01; `testResourcesFromDatafile()`
  stays the data file's image, pinned to the page's `trainFromTrip`). A trip
  of several legs goes on a journey of as many legs, its own route first
  (`journeysFor()`, #1027: the partial refund by leg needs 0000095's ticket
  per leg); `testDataChoices()` gives journeys their `origin` and
  `destination`. A scenario naming a compartment needs OSDM 3.8 in the
  catalogue (`requestVersionOf()` in `scenarioCatalogue.js`, as the
  simulator's `reasonNotPossible()`).
  **Part 3 (1.11.256): the copy report, `public/js/copy-report.js`** (browser
  global and CommonJS, like `trip-apply.js`): ready / to complete / not
  allowed, shown live in Copy scenarios and returned by the copy. A copy never
  adds to a run list; when the copier's list is "ALL" (`runsAllAfterCopy()`,
  the same reading as `POST /v1/runs`) the report warns that scenarios to
  complete would run. It does not rewrite "ALL" into a list, on purpose.
- **Find journeys is a planner over Test Data, never the provider** (#711,
  1.11.270). `public/js/journey-planner.js` (pure; browser global and
  CommonJS, needs `trip-apply.js` first) chains TRAIN services into 2- or
  3-leg JOURNEY resources. Stop places compare with `stopKey()` (leading
  zeros dropped), times in UTC from their offset. Every leg of a journey runs
  on the trip date (`trip-apply.js` gives them all `%TRIP_DATE%`), so a
  service arriving after midnight counts its arrival on the next day and
  nothing can follow it: the wait check does that, with no separate rule. The
  search has a budget (`SEARCH_BUDGET`) and reports `truncated`. A result is
  pushed as an unsaved journey; the Journeys section is drawn closed, so the
  page opens it before showing the new journey. Unsaved train sets (no id)
  are left out. Each search answers with its time and values first, and an
  empty result with its reason, from `planJourneys().stats` (#730): without
  that, a search giving the same answer as the last one looked like no click.
  **The place lookup offers Test Data's stop places first** (#733,
  `findStopPlaces()` in the same file, merged with the cache by
  `mergePlaceLookups()` in `scenarios.js`): a real provider answers
  `GET /places` with 501, so its cache stays empty. Discover timetable stores
  `originName` / `destinationName` on a new set (on an existing one only with
  another change, like every descriptive field). The refresh route's 502
  carries `vendor_status`; 501/404/405 is told as "no list", not an error.
- **Discover timetable keeps the provider's connections** (#715, 1.11.272).
  Trips of 2 or 3 timed legs become JOURNEY resources over the services
  `groupAndMerge` stored (`harvestConnections()` / `journeysFromConnections()`,
  pure, in `services/timetable-discovery.js`; the route writes them after the
  trains). A leg is found by route, product category, service key and day;
  identical legs are never stored twice. `searchWith: 'trips-collection'`
  asks the trip search first, `/offers` on a failed or empty day. The
  simulator's search gives direct trips only, so only the tests show a
  connection.
  **The offer re-probe checks each service** (#787 PR 1, 1.11.312): it
  keeps the direct trains each `/offers` answer shows (`harvestTrips`) and
  the days answered, searches once more at the time of a service no answer
  showed (`askUnseenServices()`, at most 6 per route), then adds per set
  `serviceFindings()` (pure, `timetable-discovery.js`): a number the
  provider writes otherwise (`OSDM-104` / `OSDM_104`, compared without
  punctuation or case), another train at that time, a time, day, product
  category or operator that differs; at most 8, then "… and N more".
  `classifyOfferProbe` reads OSDM's WarningCollection `{ warnings: [...] }`.
  **Trips follow a corrected set** (#787 PR 2, 1.11.313): a trip keeps no
  link to its set ("Apply test data" copies values), so saving an edited set
  (`wizSaveTrain`) calls `offerTripUpdateFromTrain()`: blocks with the set's
  route and a service's number *as before the edit* (`blocksBuiltFrom()`,
  `trip-apply.js`) that the edit would change (`tripUpdatesFromTrain()`) are
  refilled after a confirmation, except trips of a read-only scenario.
  **A journey can be probed** (#813, 1.11.323): `POST
  /test-resources/:id/probe-journey` searches first stop place → last, at the
  first departure, on the next 3 days all its trains run (`probeDates()`,
  within 14), trips-collection then `/offers` (kept once one answers), in
  sequence. `services/journeyProbe.js` (pure) compares with the legs
  (`stopKey()`, train number without punctuation, `HH:MM`): found, the
  closest trip of as many legs and what differs, or not found with what is
  offered. Writes nothing; the page shows it under the row
  (`journeyProbeHtml()`, escaped). A journey whose train set is gone is a 400.
  **A trip it finds can be kept** (#815, 1.11.324): the answer's
  `offeredTrips` (`collectOfferedTrips()`: each trip once, weekdays seen),
  and `POST /test-resources/journey-from-trip` stores the legs with
  Discover's `groupAndMerge` then `journeysFromConnections`; the trip date
  check (`fitsOneTripDate`) runs before any write. `POST
  /test-resources/probe-journey` probes legs not saved as a journey (Find
  journeys). The page keeps answers in `probeResults` by key (`j<n>` /
  `f<n>`).
  **A saved journey not offered is replaced, not patched** (#865): under a
  saved journey (`j<n>`) the page shows no per-trip button but one "Replace
  this journey with the N trip(s) offered" (`probeOffersAsDefined()` says
  when there is nothing to change). `POST /test-resources/:id/replace-journey`
  checks every trip first (`checkedTrip()`), then in one `transaction()` keeps
  each (`keepTrip()`, the #815 path) and deletes the old journey unless a
  kept one is it; train sets stay. Find journeys results keep "Use this
  trip". Train numbers compare number by number (`numbersOf()`): `382/382`
  is `382`.
- **A run goes on a day its trip's trains run** (#717, 1.11.273 /
  OTST_V2.0.153). Trips keep no calendar, so the server matches each trip
  requirement against the TRAIN resources when it serves the run's copy
  (`withTripCalendars()` in `server.js`, `utils/tripCalendar.js`): stop
  places and train number, else departure time. It writes `__operatingDays`
  and `__calendarNotes` there, never into the stored file. Test Data text in
  a note has `{{` broken up, because the run reads the file as a template.
  The collection's `tripDateFor()` (`library-bruno/tripCalendar.js`) moves an
  unnamed date forward to the first such day; a day the scenario names
  (`departureDay`, `departureDaysFromToday`) is kept and warned about.
  **A return goes on a day a train goes back** (#778, 1.11.305): the server
  also writes `__returnServices` (Test Data services from the trip's last stop
  place to its first: departure, number, days), and `dateForTrip()` takes the
  first day the outbound runs with one of those, leaving at or after the
  return time (`returnTime`, else the outbound time), `returnOffsetDays`
  later. None after that time is a WARNING with their times; no direct train
  back, or one without calendar, checks nothing.
  `POST /test-resources/fill-calendars` fills sets without days from 7 days
  of `/offers`, only when every service was seen (`calendarFromHarvest()`);
  Discovery's merge fills a calendarless twin instead of adding a set
  (`_uncalendaredTwin()`). `_vendorSession()` is the one place a route gets
  the provider's endpoint, token and headers.
- **`OSDM_Simulator/` is a stub OSDM provider for testing OSCAR, not a third
  half of the product** (#575, 2026-10-08, written for the external security
  test). It issues its own tokens and answers a basic sale; everything else is
  501. No dependency, own `package.json`, not in `compatibility.json`, not
  deployed with the server: it runs on a host of its own behind nginx, because
  `urlPolicy.js` (S5) only lets a run go to https on a public address and that
  rule must not be loosened for it. Three providers, `alpha` / `beta` /
  `gamma`, named by the first path segment, so OSCAR needs no change (one
  endpoint per company, one per provider under #540). What to keep in mind:
  - **The provider check and the client check are two guards, and only a
    client id that exists on two providers tells them apart.** The first tests
    passed with `claims.provider === provider.key` removed, because no id was
    shared. `tests/helpers.js` has `same-id` on alpha and beta for that.
  - **The collection sends a search's `departureTime` without an offset**
    (`2026-10-18T08:00:00`). It is read in the provider's `utcOffset`, and the
    answer always carries an offset.
  - **Which passengers step 03 updates is `passengerUpdateScope`** (#642,
    1.11.238): `ALL`, or `MAIN` (the first only; some providers refuse the others with
    400 `BOOKING_PASSENGER_PROPERTY_NOT_MODIFIABLE`). The parser builds
    `passengerAdditionalData` from it and `patchPassengers`: an updated
    passenger is expected with the `update*` values, any other with the
    booked ones (before 1.11.238 a scenario with `patchPassengers: false`
    failed five checks). In 03/04 a detail sent but not returned is a
    WARNING, a different one a FAIL. The simulator's `Main-Passenger-Only` /
    `Main-Names-Only` variants are what proves both.
  - **To run the real collection against it locally:** a throw-away OSCAR
    server with `ALLOW_PRIVATE_TARGETS=1` and `BRU_CMD=bru.cmd` set before
    `require('src/server.js')`. The local `Oscar_Server/.env` has
    `BRU_CMD=echo`, and dotenv does not replace a variable already set: without
    that line a run "completes" with no request made. Seed the company and a
    Test Manager, then `PATCH /v1/company`, `PATCH /v1/me/credentials`,
    `PUT /v1/company/datafile/json`, `POST /v1/runs`.
  - **One OSDM version per provider** (#614): `alpha` 3.6.0, `beta` 3.7.0,
    `gamma` 3.8.0, `delta` 3.9.0 (#858, 1.11.355 / simulator 0.38.0: PLN,
    30-minute tokens, beta's six sale scenarios as `_39`, reference
    `simulator-delta`; the checklist's A1.2 offers 3.9, from the generator in
    the private repository: a new version there regenerates the public
    checklist and the four simulator ones, then
    `generate-reference-configurations.js`). **OSCAR knows OSDM 3.9.0** (#858, 1.11.354): the repository's
    3.9 file is gh-pages' `…v3.9.0.bundled.yml` renamed, and the three
    generators (request, response, references) produce 3.9 from it. 3.9
    changed no schema OSCAR sends or reads (the generated 3.9 sets equal
    3.8's, a test pins it); its one change is `format: date-time` on the
    search date-times, which OSCAR still sends without an offset until the
    OSDM working group answers. **OSCAR knows OSDM 3.10.0 in development** (#920 PR 1,
    1.11.378): `OSDM-online-api-v3.10.0.yml` is the branch
    `patches-osdm-v3.10` bundled with `redocly bundle` at a **pinned
    commit**, written in its header and in `osdm-dev.json` (same folder);
    move the pin only in a PR that regenerates the three files. 3.10 adds
    `POST /trips-collections` (in the request operations too) and changes
    `AccountingRef`, `BookedOffer`, `CoachDeckLayout`, `PaymentMethod`,
    `Problem`. `versionFor()` quotes it only when it is the nearest; none
    declared still takes the latest *released* version, and an extract of it
    names the branch and commit (`development`). **Never compare OSDM
    versions as decimals**: `parseFloat('3.10')` is 3.1, which read 3.10 as
    older than 3.4 (`personContact.js`, `scenarioParser.js`, fixed); use
    `atLeast()` (`osdmVersion.js`), and a test refuses `parseFloat(…version`
    in the library. Checklist template V1.04 offers 3.10 in A1.2. **`epsilon` answers in 3.10** (#920 step 2, simulator 0.47.0): SEK +
    EUR, `osdmDevelopment` { branch, commit } in its profile, equal to
    `osdm-dev.json` (a test), shown by `/healthz` under `development`; its
    answers are gamma's (3.10 only adds optional members so far) plus `POST
    /trips-collections` (`501` below 3.10). **Its scenarios (#920 step 3,
    1.11.380):** every `_38` scenario has a `_310` copy (`version-copies-lib.js`,
    SEK / EUR; `baseOf()` strips two or three digits), checklist
    `…_Simulator_epsilon.docx` (private generator `epsilon.js`), reference
    `simulator-epsilon`. The reference check of the checklist's version takes
    `3.10` as 3.10.x only, never 3.1 (`buildReference()`). A scenario suffix is
    `suffixOfVersion()` (`310`), never `slice(0, 3)`. **3.10 and 3.11 are released, `zeta`
    follows 3.12 in development** (#925, 1.11.381 / OTST_V2.0.214, simulator 0.49.0): OSDM
    tagged and published 3.10 and 3.11 on 21/10/2026, and `master` prepares
    3.12. `osdm-dev.json` now pins `master` (3.12.0); the 3.10 file is the
    released one (identical, parsed, to the gh-pages bundle); 3.11 is the
    gh-pages bundle renamed. The generators produce 3.4–3.12 (3.11 = 3.10 plus
    optional members and the deprecated booking `requestedFulfillmentType` /
    `preferredFulfillmentMedia`, which OSCAR does not send; 3.12 = 3.11 so
    far). `zeta` (NOK + EUR, 5-minute tokens) carries `osdmDevelopment`, which
    epsilon dropped; `_312` copies, checklist (template V1.05: A1.2 offers 3.11
    and 3.12) and reference `simulator-zeta`. **`eta` answers in the released
    3.11** (#1556, simulator 0.82.0: DKK + EUR, 20-minute tokens, `_311`
    copies, trips `311xx`; reference `simulator-eta` and its checklist in part 2,
    server 1.11.615; then the checks of what 3.11 adds). Unknown-provider tests use `agnostos` (the
    Greek "unknown god"), never a Greek letter: the next provider takes it.
    A weekly scheduled task (Monday 8:35 Paris) reports OSDM's new commits,
    tags and issues (milestones 3.10–4.0) in French; it never acts on its own. **Since #824 (0.34.0) the three have the same
    functions**: alpha and beta hold every optional key of gamma's profile
    with the same values, and a second currency each (alpha EUR + CHF, beta
    CHF + EUR); `tests/config.test.js` pins it, so a new function goes in all
    three files. Tests of a provider without a function use `plain`
    (`tests/fixtures/providers/`, loaded by `tests/helpers.js` only, never
    shipped). Only a COMBINED return is not run on alpha: OSDM 3.6 has no
    `outboundTripIds`. **Since #833 (0.35.0) each answers in its own
    version's shapes** (`src/osdm/versionShapes.js`, applied at send time:
    the routes still build 3.8; below 3.8 documents are held by each
    fulfilment, below 3.7 `inboundTripCoverage` & co. go). **Every answer a
    simulator test receives is checked against the OSDM response schema of
    the provider's version** (`tests/osdm-conformance.js`, from `call()`):
    a new member or answer that OSDM does not have fails a test. The schemas
    are generated (`Oscar_Server/scripts/generate-osdm-response-schemas.js`
    → `tests/fixtures/osdm-response-schemas.json`, 3.8 pinned); remove a member
    by name in `versionShapes.js` only when the earlier version has it in no
    schema. `Problem.pointers` are ProblemPointer objects; the collection
    reads both forms (`pointerText()`). Restarting a local simulator: check
    the new process did start (EADDRINUSE) before recording a replay.
    **Faults on demand (#833 PR B, 0.36.0)**: `src/osdm/faults.js`, asked by
    the header `X-Simulator-Faults` or a token scope `sim-faults:…` (claim
    `f`); unknown codes are refused. A fault changes a copy of one answer
    (after `shapeAnswer`), never the stored state; error faults change the
    Problem in `handle()`'s catch. Each entry's `expect` (step, check text,
    level) is what OSCAR must report; the detection report (PR D) reads it,
    so a fault without a reliable expectation does not belong there.
    **PR C (1.11.332 / OTST_V2.0.185): one `SIM_FAULT_<CODE>_38` scenario per
    fault** (gamma, out of the run list), field `simulatorFaults` → env var →
    header on every request (`applySimulatorFaults()`, `requestHeaders.js`,
    in the collection's before-request and 01's loop-back branch); any safe
    word goes out, so a typo is the simulator's 400, never a silent drop.
    `datafile.test.js` pins one scenario per catalogue code. The first run
    showed two OSCAR gaps: a refusal without `Problem.code` passed silently
    (now a WARNING in `validateProblemResponse()`), and an HTML answer to a
    booking read crashed the step's script ("Post-Response Script Error"):
    every GET Booking step now starts with `jsonObjectOrStop()`
    (`loopback.js`), one failed check and the scenario stops.
    **#881 (1.11.359)**: a booking lacking a passenger leaves no id at its
    index; 03 and 04 now go through `choosePassenger()`
    (`passengerSteps.js`), one WARNING per passenger left out, the step
    skipped when none is left. They used to send `…/passengers/undefined`.
    **PR D (1.11.333): the detection report.** `utils/faultDetection.js`
    (pure): `detect()` matches each (run, fault) of a batch with the
    catalogue's `expect` (FAIL = a failed check of that step whose text holds
    the check; WARNING = a `[WARNING]` line of the run's log, decrypted from
    `run_events`, or a failure), `scoreAnalysis()` reads an AI analysis on the
    faults OSCAR *failed* only (warnings are never sent to it): explained =
    a provider group naming an expected step and the scenario (or none),
    misattributed = another owner, missed = no group. Owner, step and
    scenario only, never the cause's wording. `simulator-faults.json` is
    **generated** (`scripts/generate-simulator-faults.js`) from the
    simulator's `faults.js`, which is not deployed; a test fails until the
    two agree. Route `GET /ai-analysis/fault-detection?batch=&analysis=`
    (Test Manager, no model called); page buttons in the AI analysis card.
    `tests/helpers/fault-replay.json` is the replay's failures and warnings of
    the 12 SIM_FAULT scenarios: re-extract it when a fault's checks move.
    **Reference configurations (#838, PR 1 = 1.11.334 / OTST_V2.0.186):**
    `Bruno_Collection/data_base/reference/simulator-<provider>.json`, what a
    company testing that provider must hold: framework (the editor's
    `emptyFramework()`, restated as `defaultFramework()` and pinned by a test,
    with every `fw.*` answer of the provider's checklist over it; IRREGULAR
    codes always get the mandatory four; a list asked with nothing ticked is
    `[]`), Test Data (`testResourcesFromDatafile()`: a train per distinct leg,
    a journey per trip of several legs) and run list (the provider's OSDM
    version, no `SIM_WRONG_`/`SIM_FAULT_`). The scenarios are named, not
    copied: `configurationOf()` joins reference and data file in the #810
    format. **Generated** (`scripts/generate-reference-configurations.js`)
    from the checklist, the profile and the data file: a test fails until it
    is rerun after any of them changes, and a checklist question the module
    does not place stops the generator. The OSDM version is the profile's
    (`3.6.0`), checked against the checklist's (`3.6`).
    **PR 2 (1.11.335): following a reference.** `companies.reference_name`
    / `reference_version` / `reference_applied_at` (migration 37); routes
    `GET`/`PUT /v1/company/reference` and `POST /reference/apply` in
    `company.js`. The update is the #810 import with every part `replace`
    (`applyConfiguration()`, under the datafile lock), never the endpoint
    or credentials. `utils/referenceStore.js` reads a name of the fixed
    list only, from `COLLECTION_PATH/data_base` (pulled on every push to
    main: no call to GitHub), the repository copy as fallback; its
    version is sha256 of the reference + data file text, so either moving
    reads as "not up to date": in Test Config's box
    (`public/js/reference-config.js`) and on the run page
    (`referenceNoticeText()` in `run.html`), both pinned by
    `reference-config-page.test.js`. The data file
    holds each sale scenario once per version (`_36`, `_37`, `_38`), and
    `tests/datafile.test.js` keeps one pair per provider version. Below 3.8
    the collection asks `/coach-layouts` instead of `/coach-deck-layouts`;
    nothing else it sends in a sale changes.
    **A version per provider (#912, 1.11.374 / OTST_V2.0.207):** a
    reference's Test Data and version come from its provider's part of the
    data file only (`providerPartOf()`: the scenarios of its OSDM version,
    `SIM_WRONG_`/`SIM_FAULT_` included, the list entries they name,
    `purchaserList[0]`, the other root keys but `scenariosToRun`). Before,
    `versionOf()` hashed the whole file, so fare scenarios added for gamma
    flagged every delta company "not up to date". The update still stores the
    whole data file. A new resource list or a field naming an entry must be
    added to `RESOURCE_LISTS` there, or a change to it goes unseen.
    **Every version runs every scenario it can express (#914, 1.11.375 /
    OTST_V2.0.208, simulator 0.44.0):** each `_38` scenario has `_36`,
    `_37` and `_39` copies, appended by `OSDM_Simulator/scripts/
    version-copies.js` (rules in `version-copies-lib.js`: a copy differs in
    code, `osdmVersion`, description and currencies: gamma's CZK / EUR become
    the provider's own / second one; `reasonNotPossible()` leaves out, by
    rule, a COMBINED return and `productSelections` on 3.6 and a named
    compartment below 3.8). Every copy was replayed on its provider: the
    WRONG / FAULT ones fail as their `_38` twins. `datafile.test.js` fails until a new `_38`
    scenario has its copies; its other tests read the file without the
    generated copies (`isGeneratedCopy`), and the scenarios document gives
    them no row. **A copy asks its own provider's carrier** (#1022,
    OTST_V2.0.233): a trip naming gamma's carrier has one copy per provider
    (`tripCopyOf()`, id = version suffix + the trip's two digits: trip 4 is
    3604 … 31204, so gamma's trips stay under 100), and a scenario copy, its
    exchange's trip included, goes on it. The script now *syncs*
    (`syncedText()`): adds, rewrites or removes a copy's block of text, so a
    change to a gamma trip reaches its copies. `isGeneratedTrip` keeps the
    other tests on gamma's trips. `trainKey()` of `testResourcesFromDatafile()`
    ignores the operator, so the whole file's Test Data has one train for a
    trip and its copies: build Test Data per provider (`providerPartOf()`), as
    the references do. An update from a reference now stores the provider's part
    only (`configurationOf()`), so a delta company holds delta's scenarios.
    Found on the way: below 3.8 the simulator lost the refund receipt (the
    booking's list went, no fulfilment names it); it is a `Document` of
    `Booking.documents` now. A standalone run renews its token when it names
    `standalone_token_url` (`renewStandaloneToken()`, `auth.js`; the replay
    does), since beta's two-minute tokens died in long waits.
  - **Its data file is `Bruno_Collection/data_base/simulator_datafile.json`,
    the one copy** for OSCAR and for a standalone run (#593), with
    `environments/OTST_Simulator_Env.yml` and `00-Access Token/Simulator Access
    Token.yml`; steps in `Bruno_Collection/README.md`. Two traps found running
    it with `bru` 4.2.1: a `bru run` of the whole collection leaves out
    `00-Access Token` (that folder carries its own `opencollection.yml`), so
    name the folders; and `scenarioTarget` in a collection run repeats the
    same scenario without end; one scenario is `scenario_override`, as OSCAR
    does. Standalone and through OSCAR give the same checks (171 and 230
    through OSCAR since #613), plus the two of the token request standalone. **`bru run` writes the
    run's variables back into the environment file** (secret variables
    excepted): check its size before committing it; #593's first push carried
    918 lines of run state.
  - **Accounts in a data folder, and an administration API** (#930, PR 1 =
    simulator 0.51.0). With `SIM_DATA_DIR` (`deploy/data` in the compose
    file) the accounts are `accounts.json` (SHA-256 of each secret, made from
    `clients.json` on the first start only) and `src/accounts.js` changes the
    `clients` Map *in place*, so `app.js` reads it as before. A token carries
    `s`, 16 hex of its secret's digest (`secretTag()`): a reset or a
    delete-and-re-add refuses the old tokens without a clock. `/admin/api/`
    (`src/admin.js`) has **one caller, the OSCAR server** (maintainer
    decision: OSCAR's administrators manage the simulator, no login of its
    own): `Authorization: Bearer <key>`, the simulator holding only
    `SIM_ADMIN_KEY_SHA256` (`deploy/.env`), `X-Admin-Actor` = the OSCAR
    administrator, kept in `audit.log` (never a secret). A first version with
    its own sign-in, sessions, CSRF and `make-admin.js` was dropped before
    merge. Without the key there is no `/admin` (404). The automatic update
    only restarts the container, so an installed simulator gets the data
    folder and the key at its next `up -d`, which needs `deploy/data` made
    first (owner 1000): Docker would make it as root and the start would
    stop. PR 3–4 are the statistics.
    **PR 2 (1.11.383): OSCAR's page**, *Admin → OSDM Simulator*
    (`admin-simulator.html`, routes `/v1/admin/simulator/…`, administrators
    only). `services/simulatorAdmin.js` is the one place OSCAR calls the
    simulator: address in `server_config` (`SIMULATOR_ADMIN_URL`), key
    encrypted (`SIMULATOR_ADMIN_KEY_ENC`) and sent only to the address it was
    saved with (`SIMULATOR_ADMIN_KEY_URL`, `keyRefusal()`), tried before it is
    saved (accounts list, else 422): what is tried is written as `…_PENDING_…`
    and read back from the database, never passed from the request to
    `fetch` (CodeQL's SSRF rule stopped the first version), then removed; urlPolicy, `redirect: 'manual'`, 15 s,
    256 KB, key masked. The route file is mounted before `/v1/admin`. Its
    integration test runs the real simulator code from `OSDM_Simulator/src`
    on a loopback port, so a change to the simulator's API fails there.
    **PR 3 (1.11.384 / simulator 0.52.0): statistics.** `src/stats.js`
    counts each request per UTC day, provider and account from method, path
    and status only (`countersOf()`), in `<data>/stats.json` (flushed each
    minute and on close, `SIM_STATS_RETENTION_DAYS`); a wrong secret or token
    names no known account and counts as the provider's `unidentified`.
    `GET /admin/api/stats?from&to`, OSCAR `GET /v1/admin/simulator/stats?days=`
    (1/7/30/90/365, `statsView()` counter by counter) and the page's
    Statistics tab. **A secret is never shown again** (only its SHA-256 is
    kept, on purpose): to hand one over, give a new one.
    **PR 4 (1.11.385): the test sets, from OSCAR's own runs.** `GET
    /v1/admin/simulator/runs?days=` reads `runs` (+ failed `run_assertions`)
    whose `api_base_used` is under the saved simulator address
    (`utils/simulatorRuns.js` `providerOfBase()`: same origin, the next
    segment is the provider); sets = distinct `batch_id`. Nothing is added to
    a run's requests, so no provider gets a header it does not know. Counts
    only, per provider and user e-mail (the admin dashboard already lists
    submitters by e-mail).
    **The simulator's version (#1010, 1.11.423):** `GET
    /v1/admin/simulator/version` reads the public `/healthz` at the saved
    address through `S.health()`, which sends no key (`send()` adds
    `Authorization` and `X-Admin-Actor` only with a secret). `versionView()`
    keeps `N.N.N` only and says which of `NEEDS` (trusted address 0.56.0,
    Grafana 0.57.0) it has; the page's `VERSION_NEEDS` is pinned to it. A
    new OSCAR feature that needs a newer simulator adds its line to both.
  - **`node --test` takes a glob, not a directory**, on Node 22 and later
    (`node --test "tests/*.test.js"`), and its lcov reporter does not create the
    destination directory. Sonar's coverage run starts from the repository root
    so that the report's paths are `OSDM_Simulator/src/...`.
  - **A body over the limit is read to its end before the 413**, without being
    kept, up to a second limit. Answering while the caller is still sending
    closes the connection under its feet and it never sees the status.
  - **`gamma` exchanges, and has a short-deadline stop place** (#611, 0.16.0).
    Exchange state is a hidden `Symbol` on the booking (never serialised);
    with an exchange pre-booked, `POST …/fulfillments` confirms the exchange,
    not the booking. A trip from `urn:uic:stn:0000099` makes everything that
    comes from it expire after 60 s: only the `SIM_NHF_EXPIRED_*` scenarios use
    that trip, and the data-file test keeps it so. A pre-booked booking past its
    limit is read with its parts `RELEASED` (the collection checks that).
    Scenario data is appended to `simulator_datafile.json` as text, never by
    re-dumping the file (its formatting is hand-kept).
  - **Variants are chosen by a passenger's last name at booking**
    (`Simvariant-<name>`, #611, 0.17.0), because offers are anonymous; a
    variant holds for the booking's life (hidden `Symbol`). The
    `SIM_WRONG_*` scenarios fail on purpose and stay out of the run list;
    `SIM_WRONG_BOOKING_PRICE_38` fails "provisionalPrice is the sum of the
    pre-booked parts" at 02 and 05 since #991 (1.11.414): `prebookedSum()`
    (`bookings.js`) adds every PREBOOKED admission, reservation, ancillary,
    fee and fare, and compares nothing when a part is unpriced or in another
    currency. Until then it was a WARNING that never showed, and the
    scenario passed: a WRONG scenario with no failed check is a gap to close.
  - **The replay is the before/after check for `library-bruno/`** (#611,
    0.19.0): `node scripts/replay.js record before|after`, `compare`,
    `coverage`, in `OSDM_Simulator/`. Two recordings of one commit compare
    equal; anything that differs between runs on its own must be added to
    `VOLATILE` in `replay-lib.js`, never compared loosely. A full recording
    takes about 13 minutes, most of it in the expiry probes. Coverage from a
    full recording was 70.7 % of the loaded `library-bruno/` lines (#528 can
    restyle the covered lines and compare old/new functions for the rest).
    `describe` (#640, 0.21.0) writes `Documentation/Test_Coverage/OSCAR -
    Checks by scenario.md` from `replay/after.json`: every check of every
    step, values a run met shown as `N`/`…` (`checkText()`), and per scenario
    its steps and the checks at most four scenarios make. It is generated:
    record and regenerate after a collection release, never edit it. The
    reference-scenario tables of `OSCAR - What is tested.md` are pinned to
    `scenario_catalogue.json` by `tests/what-is-tested.test.js`. The failure
    counts of the `SIM_WRONG_*` rows in `OSCAR - OSDM Simulator scenarios.md`
    are not pinned: they had drifted to twice the real number (#678). Check
    them against the regenerated page when a collection change moves a check.
  - **A load test of OSCAR needs the simulator's limits raised** (#676): every
    run comes from the OSCAR server's address, about 4 requests a second
    each, against 50/s in nginx and 3,000/min in the simulator. The page's
    section 7 raises them through `deploy/docker-compose.override.yml`
    (git-ignored, so the update's `pull --ff-only` still works; applied by
    `up -d`, never by `restart`) and puts them back. OSCAR caps first: 10 per
    company (Test Framework), 20 per server (`MAX_CONCURRENT_RUNS`).
    **Since #1004 (1.11.420 / simulator 0.56.0) the server's ceiling is 50
    and the OSCAR server is trusted once**: `SIM_TRUSTED_ADDRESSES` (IP
    addresses only, `::ffff:` read as IPv4, `plainAddress()`) get
    `SIM_TRUSTED_REQUESTS_PER_MINUTE` (30,000) in `createRateLimiter()`, and
    the nginx example's `geo $osdm_trusted` sends them to a zone of their own
    (300/s): an empty `limit_req_zone` key is not counted, so each address is
    in one zone only. Checked with a real nginx on a local stub, never with
    `nginx -t` alone. **The simulator in Grafana (#1005, 1.11.421 /
    simulator 0.57.0)**: `src/metrics.js` counts requests (provider, method,
    status, duration; the administration API left out) and 429s, and reads
    the process and the host's `/proc` at each `GET /admin/api/metrics`.
    OSCAR relays it at `/metrics?source=simulator` (`services/simulatorMetrics.js`,
    10 s cache; `utils/simulatorMetricsText.js` writes `osdm_sim_*`, labels a
    plain word or `other`), so Prometheus (job `osdm-simulator`) holds no key
    and the simulator opens nothing. Dashboard `osdm-simulator.json`, rules
    `osdm-simulator-alerts.yml`; `simulator-monitoring-config.test.js` pins
    their metric names to the relay's: rename on both sides or neither.
    Checked with promtool and a local Prometheus: a stub serving text needs
    `fallback_scrape_protocol`, OSCAR's route sends the content type.
    **The simulator's VPS is an LXC container** (#1283, simulator 0.69.0):
    LXC rewrites `/proc/meminfo`, `stat` and `loadavg` for the VPS, not for a
    Docker container in it, whose `/proc` is the provider's whole machine
    (189 GiB, 43 GiB of swap in use: a false `SimulatorSwapInUse`). The
    compose file mounts the VPS's three files read-only at
    `/run/osdm-simulator/host` and `SIM_HOST_PROC` names it; `hostOf()`
    never falls back to `/proc`, and counts the CPUs from that `stat`. A
    figure read in a container is checked against `head /proc/meminfo` on
    the host before it is trusted.
    **The OSCAR server's machine (#1013, 1.11.424)**: a run is a Bruno child
    process, invisible to `oscar_node_process_*`. `utils/hostMetrics.js`
    (parsers pure, `snapshot()` takes the reader) appends to `/metrics` the
    machine (`oscar_host_*` from `/proc`), the container's memory (cgroup)
    and `oscar_run_processes` (the server's direct children, counted, their
    VmRSS added; never a name or argument). It is plain text after the
    registry's, not prom-client gauges: an unreadable file gives no line,
    where a reset gauge would read 0 and fire an alert. Row *OSCAR host* and
    four `oscar.host` alerts; `host-metrics.test.js` pins their names to the
    text. **The load has a `period` label the CPU count has not: divide with
    `ignoring(period)`** (found on a local Prometheus, pinned by the test).
    **A server metric with labels is summed before it meets another series**
    (#1286): `oscar_runs_total{status="FAILED"} / oscar_runs_total` divided
    FAILED by FAILED (`OscarRunFailureRateHigh` read 100 % from one
    failure), and `oscar_queue_depth > 0 and rate(oscar_runs_total…)`
    matched nothing (`OscarQueueStuck` never fired). Use `sum without
    (status) (…)`. `alert-label-matching.test.js` reads the labelled
    metrics from the registry and checks every VPS and cluster rule.
    One run ≈ 0.2 CPU and 250 MB: *Max Concurrent Runs* ≈ 4 per CPU.
    **A free run slot is shared fairly** (#1015, 1.11.425): `nextJobIndex()`
    (`worker/queue.js`, pure) gives it to the company or provider with the
    fewest runs going (under its limit; a tie to the oldest queued), then to
    its batch with the fewest (`batchKeyOf()`: a run alone is its own batch).
    Before, the first queued eligible run won, so a provider launched first
    kept every slot its runs freed. `PARALLEL_STAGGER_MS` is read, never
    applied. `queue-fairness.test.js` replays a three-provider campaign.
    **Runs by company or provider in Grafana** (#1017, 1.11.426):
    `oscar_company_*` (`utils/companyRunMetrics.js`, labels `company` +
    `distributor`, never a user), the gauges set from `queue.companyCounts()`
    in `server.js`'s 5 s interval, requests counted from `run_requests` when a
    run ends. Who runs what is Admin → Server Activity (`runs_in_progress`).
    `company-run-metrics.test.js` pins the dashboard's names to the server's.
  - **Tickets per passenger or per leg are chosen by the trip's stop place**
    (#697, 0.23.0, profile `ticketing`): on `gamma` a trip from
    `urn:uic:stn:0000096` gets one ticket per passenger, one from `0000095`
    one admission per passenger and leg and one ticket per leg; only those
    bookings (and the `per-passenger` variant) accept a refund scoped by
    passenger or booking part. They are the sources of the catalogue's
    `OTST_REFUND_PARTIAL_PASSENGER_2ADT` / `_LEG_1ADT`. A variant (last name)
    cannot be a reference scenario's source: the copy would send that name
    to the provider.
  - **A semi-flexible part states its conditions** (#950, 0.53.0):
    `src/osdm/afterSales.js` gives WITH_CONDITION parts one REFUND and one
    EXCHANGE condition (a quarter of the price, no window), on offer parts
    (`afterSalesConditions`) and booked parts (`afterSaleConditions`); the
    refund and the exchange take their fee from it. That showed a collection
    defect: **an exchange fee is held to the schedule of the parts given up**
    (the selected offer's, `exchangedOfferParts()` in `exchanges.js`), never
    the new offer's, and not at all for a partial exchange. **A full replay
    no longer fits in a 2-hour background task** (all versions, ~900
    scenarios): record the `_38` ones and those *Checks by scenario* names,
    before and after, with the codes on the command line.
  - **What one caller may take of it is bounded** (#1464, 0.78.0), since
    every company's runs share the one process. Rules for new code there:
    - **What the store keeps has a size** (`store.js`, JSON text): 8 MB an
      account (`SIM_MAX_STORE_MB_PER_CLIENT`), 32 MB in all
      (`SIM_MAX_STORE_MB`), oldest first; `sweep()` each minute removes what
      is past its time to live. A booking is counted again after each request
      that names it (`bookingChars()` in `app.js`). **Hidden state on a
      booking (a `Symbol`) is not in its JSON text**: count it there
      (`exchanges.keptChars()`) and bound it by number (64 exchange offers,
      100 refund offers).
    - An idempotent answer is kept as text (`{ fingerprint, text }`).
    - **A request's work is bounded where it is built**: an offer request by
      240 passenger legs (`checkPassengerLegs()`); a new list read from a
      request gets its maximum, and a new pattern applied to a request's text
      is linear with a maximum length (`isEmail()`).
    - A caller that is not in `SIM_TRUSTED_ADDRESSES` has 20 s of working
      time a minute, by address and account (`createWorkBudget()`); the
      wait for a body is not counted. Tests give `workClock` (the test
      simulator's `appOptions`), since their own clock stands still.
    - **The path is taken as written** (`pathAsWritten()`): never read
      `req.url` through `new URL()` for routing without it. Callers are
      counted by `callerKey()` (`addresses.js`: IPv6 by /64); a full table
      drops its first entry, it never refuses a new caller.
    - `SIM_ADMIN_ADDRESSES` (optional) keeps `/admin` to the OSCAR servers.
    - A name given by a caller or an administrator never indexes a plain
      object: `Object.create(null)` or a `Map` (`stats.js`).
    - Measured: the objects kept take up to twice their JSON text, and the
      container has 256 MB: do not raise the two store defaults together
      without measuring (`node --max-old-space-size=128`).
  - **Its version is visible and released on its own** (#617, 0.15.0):
    `/healthz` returns `{status, version}`; a version change on `main` tags
    `simulator-<version>` with a GitHub release whose notes
    `scripts/release-notes.js` reads from the CHANGELOG (the section whose
    first line says `Simulator <version>.`; a version it does not find stops
    the workflow, and `tests/release-notes.test.js` fails first). The same
    change updates the installed simulator (`simulator-deploy.yml`, forced SSH
    command = a copy of `deploy/update.sh` outside the checkout). Only on a
    version change: a restart clears every booking and token.
  - It is linted and tested in the required `Lint, audit, test` job (a new
    workflow would not be a required check), with the ESLint that
    `Oscar_Server` installs.
  - **Three scanners stopped its first push, each on something the tests could
    not see.** Gitleaks (`curl-auth-user`) fires on a `curl` example that
    passes a quoted name and secret with its user option, in a document and
    even when the secret is a placeholder, and it scans every commit of the
    PR, so a later commit does not clear it: write the example with the
    credentials in the body and shell variables, and amend. CodeQL
    (`js/user-controlled-bypass`) fires on `match && tokens.verify(match[1])`:
    a call named *verify* that the caller's input can skip; call it always and
    let it refuse what is not a token. Sonar (S8707) counts a command-line
    argument that reaches a file path as a vulnerability, and one
    vulnerability fails the gate like one bug does: `make-clients.js` now
    writes to one of two fixed places.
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
- **A secret may come from a file** (#1430, 1.11.584): `NAME_FILE` for
  every secret of the `.env` (`SECRET_NAMES` in `utils/secretFiles.js`),
  read by `loadSecretFiles()` in `server.js` right after dotenv, before the
  required variables are checked; both `NAME` and `NAME_FILE` is refused.
  **A new secret read from the environment goes in `SECRET_NAMES`**, and in
  the runner agent's `SERVER_SECRETS` (with its `_FILE` name) if the
  agent must not see it. `docker-compose.secrets.yml` (optional) mounts
  files from `OSCAR_Deploy/secrets/` (git-ignored); backup and restore carry
  that folder.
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
- **The disaster-recovery status is read only** (#572, 1.11.353). The host
  scripts write `data/backup-status.json` through
  `OSCAR_Deploy/scripts/oscar-backup-status.sh` (`backup-ok`, `backup-failed`
  from `oscar-backup.sh`'s exit trap, `schedule` from
  `oscar-backup-schedule.sh`, `drill` by hand): dates, a size, counts and the
  frequency, never a path, name or secret. `GET /v1/admin/backup-status`
  (`utils/backupStatus.js`) answers only the members it knows, each checked;
  the Admin Dashboard draws it with text only. **Never add a route that
  creates, schedules or downloads a backup**: the archive holds
  `ENCRYPTION_KEY` and every tenant's data (#572), and
  `admin-backup-status.test.js` fails on any other backup path or method.
  `backup-status.test.js` runs `oscar-backup.sh` with stub `sqlite3`, `gpg`
  and `docker` in `PATH` (the stub gpg writes what tar sends, so the test
  lists the archive's members). **A backup copies only the database first**
  (2026-11-08): the data files and reports are read in place and streamed
  through tar and gpg into a hidden `.part`, renamed when whole. The old
  copy-then-compress-then-encrypt needed three times `data/`'s size (close to
  60 GB free for 19 GB of data).
  The script refuses before writing when the snapshot and archive would leave
  less than `OSCAR_BACKUP_MIN_FREE_MB` free; tar's exit 1 (a file changed
  while read) is accepted.
- **Text answers are compressed by the proxy, never by OSCAR** (#1379). The
  server's one thread serves every page and every run, so it has no
  compression (`kubernetes-manifests.test.js` refuses the dependency). nginx:
  `gzip_types` in `OSCAR_Deploy/nginx/oscar.conf.example`. **Ubuntu's
  `nginx.conf` has `gzip on;` alone, which compresses `text/html` only**:
  production sent the 556 KB of `scenarios.js` and every JSON answer as they
  were until then. k3s: a Traefik `compress` Middleware
  (`overlays/k3s/compression.yaml`, nginx's types plus `text/html`; the Ingress
  names its middlewares in one annotation, comma-separated). ingress-nginx and
  OpenShift compress per controller, not per Ingress or Route: the guide says
  so, the files set nothing. The job `nginx` of `ci-kubernetes.yml` runs
  Ubuntu's nginx with the example in front of a stand-in, and the k3s job asks
  Traefik for a compressed answer: neither Docker nor nginx is on the
  maintainer's PC. **An installed nginx is changed by hand**: the example is
  copied once, at installation. On production it was done with a file of its
  own, `/etc/nginx/conf.d/oscar-compression.conf`, holding the `gzip_*` lines
  without `gzip on;` (Ubuntu's `nginx.conf` has it at the http level, and a
  second one there is a duplicate): the guide gives that command. A `grep -r`
  over `sites-enabled` reads nothing: it does not follow the links there.
  **Production's `oscar` container is made from two compose files** (the base
  one and the metrics overlay, which gives it the volume it shares with
  Alertmanager): create it again with both, never a bare `docker compose up -d
  oscar`. The container's label `com.docker.compose.project.config_files`
  names them; the installation guide's two lines read it (#1397).
- **No container mounts the Docker socket** (#1434): restarts of unhealthy
  containers are a host timer (`scripts/oscar-autoheal.sh`, installed to
  `/usr/local/sbin` by `oscar-autoheal-schedule.sh`), and Promtail reads the
  containers' json-file logs, whose lines name their container through the
  compose files' shared `logging` block (`x-logging`, one per file: **a new
  service names `logging: *logging`**). `docker-socket.test.js` and the CI
  job *Docker host* hold it.
- **The VPS's `oscar` and `oscar-runner` containers are read-only** (#1446,
  as on Kubernetes since #1441): `read_only: true`, a `tmpfs` on `/tmp`,
  `HOME=/tmp`. **A new place they write is a volume first**, or it fails with
  `EROFS`. The kind job runs the real compose file (isolated mode, the job's
  image, `smoke.sh` with `OSCAR_CONTAINER=oscar`) and checks it.
- **The Kubernetes set-up is scanned in CI** (#1438, 1.11.585): Kubescape
  (job `kubescape`) on `scans/render.sh`'s render of the overlays, `runs/`,
  monitoring and the dispatcher's Jobs (`scans/run-pods.js`), kube-bench
  (CIS k3s) at the end of the k3s job. **A finding fails unless
  `OSCAR_Deploy/kubernetes/scans/accepted.json` accepts it with its reason**,
  and an entry that no longer matches fails too (`scans/check-scans.js`, no
  dependency). A new manifest, overlay or pod field is scanned with it: fix
  the finding, or add an entry the maintainer agrees to. The dispatcher's
  `RUN_POD_USER` names the run pods' uid:group (k3s: 1000:1000; empty on
  OpenShift), and it removes Secrets by label, never lists them.
- **Trivy scans every image we publish and every image we pin** (#1453,
  1.11.590).
  The required job *Container image scan (Trivy)* builds the three images
  with `build-images.sh` (server, run, cluster) and scans each. The
  Kubernetes CI's `kubescape` job runs `trivy config` on the same render and
  on the three Dockerfiles (each in a folder `dockerfile-<name>`), through
  `accepted.json`'s `trivy` list (check + `file`, `file:Kind/name`,
  `Kind/name`). `scan-images.yml` scans weekly, one job per image, the
  release's images on GHCR and every third-party image a deployment pins
  (`OSCAR_Deploy/scans/images.js`: compose and Kubernetes `image:` lines,
  Dockerfile FROMs, the kube-prometheus-stack chart rendered with helm),
  with no credential, and on a PR changing the scan or a pinned image (not
  `compatibility.json`: a release PR names images not yet published): **a new pinned image is scanned by itself, and must
  name its digest** (`image-scans.test.js`). The weekly rule (maintainer,
  2026-11-25): OSCAR's images fail on HIGH and CRITICAL, a third-party image
  on CRITICAL only, its HIGH listed (upstream fixes them, we only move pins). **The promotion builds without
  the cache**: from it, the `apt-get upgrade` layer was weeks old.
- **Deploy:** VPS Docker image; `Bruno_Collection/` + `compatibility.json` are
  **bind-mounted, not baked into the image**. **The VPS checkout moves to the
  release the promotion names, and to no other** (#1510; until then, the
  newest `release-*` tag on `main`, so a promotion of 645 with tag 646
  already pushed took 646's collection): `refresh-collection.sh` (its
  installed copy) takes `release-YYYY.NNN`, then a digest or nothing, and
  refuses a request without a release, a tag `main` does not hold, and a tag
  behind the checkout; a later tag on `main` is a NOTE in its log.
  `promote-release.yml` sends its tag and digest; `refresh-collection.yml`
  (manual) asks for the tag. **A copy installed before refuses the new
  request** ("not an image digest"): the workflow says to install the new
  one (`auto-deploy-setup.md`, *Updating the installed script*). **The
  backup timer runs root's copy too**, `/usr/local/lib/oscar-backup/`,
  installed by `oscar-backup-schedule.sh`, whose `status` says when the
  checkout's file differs. `OSCAR_TEST_BASH=1` runs the shell tests of
  `deploy-by-digest.test.js` and `backup-schedule.test.js` on Windows under
  Git Bash. Deploy jobs name a GitHub environment (`production`: promote and
  refresh, `release`: auto-tag, `simulator`): **a new job that needs a deploy
  secret names its environment**, never a repository secret.
  `promote-release.yml` takes `release-YYYY.NNN` tags on `main` only, and
  event values reach scripts through `env:` only. **No `run:` script of any
  workflow holds a `${{ … }}`** (#1495, `workflow-scripts.test.js`): a step
  output, an input or the workflow's own `env` is read as an environment
  value. `auto-tag-on-release.yml` takes the server version and
  `current_release` only when written as `N.N.N` and `YYYY.N`, else it stops
  before tagging. **A workflow file is merged only while no auto-tag run
  waits** (a waiting run approved afterwards fails with GH013: releases
  2026.637 and 2026.638 were lost that way on 2026-11-29). Every `OSCAR_Deploy` image
  is pinned by digest (Dependabot `docker-compose`); the metrics overlay puts
  Grafana, Loki and Promtail on a `monitoring` network the `oscar` container
  is not on.
  **Production runs the digest the promotion built** (#1428): the deploy
  step sends `steps.build.outputs.digest` to the forced command, which reads
  it as data (nothing, or `sha256:` + 64 hex; anything else exit 2 before
  anything moves), pulls it, writes `OSCAR_IMAGE_DIGEST` in `.env`
  (`docker-compose.yml` requires it, `:?`), recreates `oscar` (and
  `oscar-runner`) from the running container's `com.docker.compose.*` labels
  and waits for healthy on that image. No Watchtower: nothing on the VPS
  follows a tag. The step greps the script's `deployed <image>@<digest>`
  line (`deploy-by-digest.test.js` pins both, and runs the script on a real
  git checkout with a stub docker; Linux only, `OSCAR_TEST_BASH=1` under Git
  Bash). A changed script reaches the VPS only when copied by hand.
- **Kubernetes and OpenShift: one pod** (#1059, 1.11.443). `OSCAR_Deploy/kubernetes/`
  and *OSCAR - Kubernetes and OpenShift Deployment Guide*. On a cluster the
  collection is **in the image**: `build-images.sh` builds the server image
  and a bundle (`Dockerfile.bundle`: + `Bruno_Collection/` + `compatibility.json`
  of the same checkout; the context is the repository root, and
  `Dockerfile.bundle.dockerignore` keeps the local `Validation_Reports/` out).
  Kustomize `base/` + `overlays/kubernetes` (Ingress, `fsGroup: 1000`) and
  `overlays/openshift` (Route; no uid or fsGroup: the SCC chooses). Rules
  that will bite:
  - **`replicas: 1` and `Recreate`, never more**: SQLite, the in-memory queue
    and `withDatafileLock` are one process's.
  - **The image's program is root's** (#1489, 1.11.601): no `chown` of
    `/app`, `chmod -R go-w /app`, and only `/app/data` and
    `/app/run-workspaces` belong to the server's user. `ci/smoke.sh` reads
    owner and mode in the running container.
  - **The image is `USER 1000` by number and `/app/data` is group 0's too**
    (OpenShift: any uid in group 0; Kubernetes checks `runAsNonRoot` only
    against a numeric user). `HOME=/tmp` (an emptyDir) in the settings.
  - **Both containers' roots are read-only** (#1441): the server and Bruno
    write on `/app/data`, `/app/run-workspaces` and `/tmp` only. **A new
    place a server or a run writes is a volume first**, or it fails with
    `EROFS`; the CI looks for that in the logs (kind and k3s), and Kubescape's
    C-0017 is no longer accepted.
  - **The probes send `Host: localhost`**: in production every other host is
    redirected to https (400 once `ALLOWED_REDIRECT_HOSTS` is set).
  - **`METRICS_TOKEN`** (`utils/clusterSettings.js` `metricsAllowed()`): set,
    `/metrics` answers only that bearer token, else 404; unset, as before
    (nginx guards it on the VPS). **`TRUST_PROXY_HOPS`** (default 1; not 0–5
    stops the start).
  - `.github/workflows/ci-kubernetes.yml` (not required; on its paths and
    weekly, `ubuntu-24.04` for kind/kubectl/jq): the server image under uid
    1000740000 / gid 0 with no volume, then kind with "restricted" pod
    security: `ci/openshift-like` driven by `ci/smoke.sh` (bash + curl + jq,
    not Node: a script reading the data file and sending it is CodeQL's
    `js/file-access-to-http`) until `SIM_SALE_SEARCH_1ADT_38` passes on the
    simulator started on the runner (pods reach it at the kind network's
    gateway), then `ci/kubernetes`. The Route is only rendered.
    `kubernetes-manifests.test.js` pins paths, port, hosts, limits (to
    `nginx/oscar.conf.example`) and the settings to what the server reads.
  - **Runs go to a `runner` container of the pod** (run isolation 4/4):
    same image, `node src/runner-agent/agent.js`, env from its own Secret
    `oscar-runner` (`RUN_AGENT_TOKEN`) and literals only, volumes the shared
    `run-workspaces` emptyDir and its own `/tmp`; `RUN_ISOLATION=isolated` in
    `settings.env`. The pod's loopback is shared (no `RUN_SERVER_URL`), its
    processes are not (no `shareProcessNamespace`). Probes are `exec`: the
    agent listens on 127.0.0.1 only. The kind CI checks the runner holds no
    server secret, no database and sees no server process.
  - **Each release's cluster images are on GHCR** (`publish-cluster-images.yml`,
    on the `release-*` tag; `workflow_dispatch` for an earlier one):
    `ghcr.io/top-phe/oscar` and `oscar-run`, tagged with the release only,
    built by `build-images.sh`. The overlays name them with a release
    `compatibility.json` lists (a test), not necessarily the current one.
  - **Moving data in or out of the volume is `oscar-data.sh`** (`load` a VPS
    backup's `data/`, `save` a cold copy): OSCAR's Deployment to 0, a pod
    made from that Deployment's own image, security context and claim (jq),
    the database checked. **The database's `server_config` wins over
    `settings.env`** (`MAX_CONCURRENT_RUNS` is read once, at the first
    start), so a moved database keeps the VPS's values; the mail server is
    the exception since #1363 (the settings and the Secret win once they
    name one, a moved database's saved one is used until then). The kind CI
    moves the first deployment's data into the second and reads it back.
  - **One machine with k3s** (guide *OSCAR - k3s on one VPS*): `k3s/`
    (k3s's `config.yaml`, a `HelmChartConfig` of its Traefik, both put in
    place *before* the install) and `overlays/k3s` (pod mode, Traefik
    Ingress + `buffering` Middleware for the 50 MB limit, named
    `oscar-<name>@kubernetescrd`). **The Traefik chart turns values into
    arguments, and an empty map gives none**: `tlsChallenge: true`, never
    `{}`. **ingress-nginx is retired upstream since March 2026**:
    `overlays/kubernetes` still names it. The CI job `k3s` installs the
    pinned `K3S_VERSION` (equal to the guide's, a test) on the runner and
    checks the redirect, the 413, the client address in `auth_events.ip`
    and the run pods' network.
    **k3s keeps its state in embedded etcd** (#1271, `cluster-init: true`
    in `k3s/config.yaml`): on kine over SQLite, k3s's default, a compaction
    under a batch ended "Transaction commit failed" and k3s exited, runs
    frozen 2 min, new ones failed. k3s converts a machine on SQLite at the
    first start reading the key (`migrateFromSQLite()` in its etcd.go:
    every /registry/ key copied, `state.db` renamed `state.db.migrated`);
    the CI job starts k3s without the key and converts it with the guide's
    own line (section 9, *k3s on etcd*), a test pinning both. A machine is
    converted only with no run going.
  - **Each of the pods' resolvers must answer the machine** (#1545, 1.11.614).
    CoreDNS sends each query to one of its upstreams at random and logs
    nothing of what they answer: on the k3s test machine `9.9.9.9` (the
    guide's second resolver until then) refused every query, and a lookup of
    a provider's name failed about one time in four from OSCAR's pod, never
    from the machine (systemd-resolved keeps to a server that answers). Runs
    were refused "resolves to a private … address" (`urlPolicy.js` read any
    failed lookup so) or ended exit 1 with every check passed (Bruno counts a
    request in error). Now the guide gives `1.1.1.1 8.8.8.8` after a check of
    each (section 3), section 9 *The pods' resolvers* mends a machine set up
    before; `usableUrlRefusal()` says *could not be resolved (<code>, 3
    tries)* after two more tries (`DNS_RETRY_DELAYS_MS`; a time-out is not
    tried again); the run page has a banner for any *This run was not
    started* message (it read as an OAuth2 failure). **A failed lookup is
    still a refusal**: never let it through. To measure such a failure:
    lookups from OSCAR's pod (`node -e` with `dns.lookup`), CoreDNS's
    `coredns_dns_responses_total` by `rcode` through promtool, and a raw
    DNS query to each upstream from the machine.
  - **On one machine k3s elects no leader** (#1548). On etcd (#1271) k3s
    keeps leader election on, as for several servers (on SQLite it turns it
    off itself: `NoLeaderElect = !etcdConfig.LeaderElect`), and a controller
    that cannot renew its lease ends the whole process. On the test machine a
    disk stall of minutes made k3s exit (`leaderelection lost` after `apply
    request took too long`), and its restart left Traefik's container
    "Unknown": pod `Pending`, no web until the pod was deleted.
    `k3s/config.yaml` passes `leader-elect=false` to the controller manager,
    the scheduler and the cloud controller manager. k3s's own controllers
    (wrangler, leases `k3s` and `k3s-etcd`) have no switch: the drop-in
    `k3s/leader-election.conf` sets `CATTLE_ELECTION_LEASE_DURATION` 10m and
    `CATTLE_ELECTION_RENEW_DEADLINE` 9m (wrangler names the holder by the host
    name, so a restart takes the lease back at once). Guide section 9 *No
    leader election on one machine*, two rows of section 11; the k3s CI job
    finds no lease of the three and `k3s` at 600 s. **For one machine only**:
    the three lines go before a second server joins. A stall is read in
    `journalctl -u k3s`: `systemd[1]` lines give the exit, and a start where
    etcd takes minutes between `restore consistentIndex` and `recovered v2
    store from snapshot` is the disk.
  - **The nodes' own addresses are closed to the run pods by
    `apply-runs.sh`, not by `runs/` alone** (#1502). A node's public address
    is a "public address" for the policy, and NetworkPolicy cannot select
    nodes: the script reads each node's InternalIP and ExternalIP
    (`NODE_ADDRESSES` adds others), writes `overlays/site-runs/` (git
    leaves it alone) with one JSON-patch `add` per address at
    `/spec/egress/2/to/0|1/ipBlock/except/-`, and applies it. **The third
    egress rule of `runs/network-policy.yaml` and its two blocks keep their
    place** (`run-pods-node-addresses.test.js`). The guides run the script
    wherever they applied `runs`; `kubectl apply -k runs` afterwards takes
    the exceptions out. `ci/node-addresses.sh` gives the runner a public
    address (203.0.113.10 on `lo`) and probes before (open) and after
    (closed). `probe-run-network.sh` fails when its pod did not run: it
    read `closed` before, which a check for "closed" took as a pass.
    **A first apply of a new runs' namespace can end `serviceaccounts
    "default" already exists`** (#1505): Kubernetes makes that account a
    moment after the namespace, between kubectl's read and its create. It
    failed the k3s job twice in two days. `apply-runs.sh` and the CI's two
    steps apply a second time; the Kubernetes guide says to.
  - **Pod mode holds about one run per vCPU** (#1150, measured on the 6
    vCPU k3s test machine with production's data): Bruno's start takes 0.4
    to 0.7 CPU, then about 0.25, plus the pod's making and removal. 10 and
    20 at once filled the CPUs; the server, never throttled, waited for a
    CPU and answered `/health` late, so its probes took it out of service
    and nearly restarted it. Since then the base Deployment's probes wait
    minutes (readiness 15 s × 10, liveness 30 s × 10) and the server
    requests a whole CPU (limit 2); `kubernetes-manifests.test.js` pins
    both. A database moved from the VPS keeps the VPS's *Max Concurrent
    Runs*: lower it on a cluster. **The k3s overlay gives the server 3 GiB**
    (#1254, `overlays/k3s/server-memory.yaml`; the base keeps 1Gi): SQLite
    reads the database through the kernel's page cache, counted in the
    container's memory, and at 1 GiB a 10 GB database stayed on disk
    (results stored 2 to 3 times slower at a batch's start). A limit raised
    with `kubectl set resources` is undone by the next `apply -k`: change
    the overlay instead.
  - **What a run costs the server's one thread is measured** (#1205,
    1.11.502): `oscar_run_work_seconds{work}`, `oscar_run_log_*`, the HTTP
    metric's `listener` (`internal` = the run pods' calls), row *OSCAR's
    thread* of *OSCAR · Overview*. A new piece of synchronous work done per
    run gets its `timeRunWork()` kind. The first reading (15 runs, k3s):
    log lines took half the thread and up to 85 %, requests waited up to
    6.8 s. **Run log lines are written together since #1210 (1.11.503)**:
    `logEvent()` queues them (`worker/runLog.js`, the only writer of
    `run_events`, a test), one transaction every 200 ms; one INSERT a line
    was one commit waiting for the disk, 1.8 ms against 0.07 measured. The
    runner writes every status through `writeRunStatus()` (lines first),
    `executeRun()` writes them in a `finally`, and the live log route calls
    `flushRunLogs()` before it reads: **a new reader of a running run's
    log does the same**. A batch that fails falls back to one line at a
    time; inside a caller's transaction the lines join it (BEGIN stays
    outside the `try`, so a ROLLBACK never undoes the caller's work).
    **A run's results are stored in slices since #1214 (1.11.505)**: with
    six providers at once they took 34 % of the thread, 2.2–3 s a run in one
    block. `extractStructuredResults()` is `async`: the file is read off the
    thread, `planOf()` decrypts, parses and plans in one block, then
    `storeSlice()` stores requests for about `SLICE_MS` (20) per
    transaction, `setImmediate` between slices; statements are prepared once
    a run, and a failed slice calls `removeStored()` (all or nothing). Work
    done in slices is timed with `metrics.runWorkClock(kind)` (each slice
    added, the sum observed once), never `timeRunWork()` around an `await`,
    which would count the waits. Proved identical to `main`'s rows on
    synthetic results; tests pass `sliceMs: 0` for one request a slice.
    With it the waits fell from 7.3 to 3.1 s at most, not below 1.6 s, so
    `planOf()`'s block is timed apart since #1218 (1.11.506): kind
    `results_read` (`timeRead`, observed only when `onFileRead` saw a file)
    and `oscar_run_results_bytes`. If it is the block left, the next step
    is a worker thread for the read and the rows, the inserts staying on
    the main thread. It was not (2026.545: 16–21 ms a run), but storing
    still took 1.8 s a run and requests waited 0.3–1 s: **each COMMIT of
    `transaction()` is timed since #1221 (1.11.507)**,
    `oscar_db_commit_seconds` (`timedCommit()`, the histogram required at
    the first commit). Commit through `transaction()`: a test refuses a
    COMMIT in any file but `db.js`. SQLite's default, FULL, made each
    COMMIT wait for the disk: 7 ms each, 10–24 % of the thread during a
    batch. **Since #1224 (1.11.508) the server's connection uses
    `synchronous = NORMAL`** in WAL mode only (maintainer's decision: a
    power loss can roll back the last transactions, never corrupt the
    file); `OSCAR_DB_SYNCHRONOUS=FULL` keeps the old way, read before the
    database is opened (a wrong value stops the start). The mode in use is
    `oscar_db_synchronous`, set by `server.js`: a `PRAGMA synchronous` on a
    connection of its own reads that connection's, not the server's.
    With it (2026.547) a COMMIT's median fell from 7 to 0.7 ms, but requests
    still waited 0.5–1 s and the GC explained a few of those only. A CPU
    profile of the server during a batch (its inspector opened through
    `kubectl exec`, on the test machine only) named the Dashboard's
    `GET /v1/runs`: 14 s of 120, fixed by #1227 (1.11.509, the bullet on
    pages of runs). **When the metrics stop explaining a wait, profile the
    thread** before adding another metric.
    The next profile (2026.548) showed COMMITs that checkpoint, 90–261 ms
    each. **Since #1230 (1.11.510) a thread of its own checkpoints**:
    `startCheckpointThread()` (`db.js`, called by `server.js` only, so
    scripts and tests that load `db.js` keep SQLite's own checkpoints)
    starts `checkpointWorker.js` (only `node:` modules), whose connection
    runs `PRAGMA wal_checkpoint(PASSIVE)` every second. Only once it is
    ready does the server's connection set `wal_autocheckpoint = 0`. A
    thread that fails, ends or is silent for 60 s is given up for good
    (`checkpointsInline()`): `wal_autocheckpoint = 1000` again, gauge
    `oscar_db_checkpoint_thread` 0, and the log never grows without bound.
    `OSCAR_DB_CHECKPOINTS=inline` keeps the old way. A wrong value stops
    the start before the database opens. `stopCheckpointThread()` (tests)
    lets the thread close its connection: Windows cannot remove a file
    still open.
    **The thread copies the log past a size or an age, not every second**
    (#1294, 1.11.536, step 1 of the performance audit of 2026-11-17). With
    `synchronous = NORMAL` SQLite still syncs the log to the disk at the
    first write after a *complete* checkpoint (the log starts again), and
    that write is the server's: a checkpoint a second was one disk sync a
    second on the server's thread (about 200 COMMITs over 0.1 s per 5 min on
    the test machine; reproduced: 1.32 ms against 0.026 ms). The worker
    looks every second (`isDue()`): the log file larger than
    `OSCAR_DB_CHECKPOINT_MB` (16) and written since the last checkpoint, a
    last checkpoint older than `OSCAR_DB_CHECKPOINT_SECONDS` (30), or frames
    the last one could not copy. The server's connection sets
    `journal_size_limit` to that size (the file is cut back when the log
    starts again, so its size says what it holds). Each look posts
    `waiting` or `checkpoint`, which is also what the watchdog listens for;
    gauge `oscar_db_wal_bytes`. **A test that counts checkpoints passes
    `{ limitBytes: 0, maxWaitMs: 0 }`** (one at every look, as before).
    **The checks are indexed by company, not by company and text** (#1295,
    1.11.537, step 2 of that audit). `idx_run_assertions_key (company_id,
    assertion_key)` gave each check of a run a page of its own: 860 pages of
    log a run on 7.7 million checks, 94 with `idx_run_assertions_company
    (company_id)`, which a deleted company's cascade needs (with none, the
    whole table is read). The trend routes read by run
    (`api/helpers/checkTrends.js`: the latest 500 finished runs, 10 a slice,
    `runs_read` / `more_runs`); `purgeCompany()` deletes checks, requests
    and suites through the runs (`THROUGH_RUNS`). **The swap is
    `db/checkIndexes.js`**: migration 56 makes it only up to
    `AT_START_MAX_CHECKS` (500,000, read as `MAX(id)`); a larger database
    keeps the old index, warns at each start (`pendingText()`), and an
    operator runs `node src/db/checkIndexes.js --apply` in the server's
    container (one transaction, the old index first so the file does not
    grow, sort files beside the database, refused with a run queued or
    running). **Neither index is in `schema.sql`**: it runs at every start,
    and making an index on a large table takes minutes (151 s for the old
    one on the bench). So the server works with either index, and a test of
    a statement on `run_assertions` must not assume which. An index to make
    on a large table goes the same way: a guarded migration and a command,
    never `schema.sql`. Still without an index by company: `run_requests`
    (a deleted company's cascade reads it whole, as before).
    **The command reads before it changes** (#1305, 1.11.538). Its first
    run on a server (the test machine, 8.5 million checks) removed the old
    index in 442 s and took a quarter of an hour in all, every write
    failing meanwhile, silent until a part ended: a `DROP INDEX` reads every
    page of the index in key order (about 700 pages a second on that disk),
    under the write lock. Now two parts (`PARTS`), each its own change:
    `readOldIndex()` / `readChecks()` read first as a reader, `doPart()`
    looks for runs again, then changes. It says each step before it starts,
    progress every 10 s, and writes to `check-indexes.log` beside the
    database (Ctrl-C ends `kubectl exec`, not the command). **A duration
    measured on the bench says nothing of a server's disk**: give none for
    a server before one has run it. A long statement run by hand says what
    it does before it starts, and reads outside the write lock what it can.
    **The review of #1233** (2026-11-13) read the database access instead
    of measuring one more round; its plan is #1234–#1243, in order.
    **#1234 (1.11.511): slow statements are logged.** `all`/`get`/`run`
    go through `timed()` once `server.js` calls `observeStatements({
    seconds, slow, log })` (scripts and tests time nothing): histogram
    `oscar_db_statement_seconds`, counter `oscar_db_slow_statements_total`,
    and from `OSCAR_DB_SLOW_MS` (50) a warning `slow database statement`
    with `ms`, `sql` (`sqlShape()`: one line, `?` lists shortened) and
    `from` (`callerOf()`: the first frame outside `db.js`). **Never the
    values**: a test passes a secret and looks for it. A metric or a log
    line never stops a statement. *OSCAR · Logs* lists them.
    **#1235 (1.11.513): the data file is read once per version.** The
    runner's four checks share `runDatafile.forChecks(path)`: parsed once
    per version of the file (`fileVersion()`: size, mtime and ctime in ns,
    inode), **frozen** (a check that writes into it throws, so the checks
    stay readers), and shared by the runs starting together (the promise is
    kept). `GET /data` with a run's secret serves `runDatafile.runCopy()`,
    keyed by company and `runCopyVersion()` (the file's version, the stored
    framework and the TRAIN rows, hashed: a save re-encrypts, so any save
    makes a new copy). 32 entries of each, least recent dropped. A new input
    of the run's copy must go into `runCopyVersion()`. Metric
    `oscar_run_datafile_reads_total{use, from}`. **A Grafana series put on
    the right axis is matched by its legend's exact name, and a legend
    never says "(right y-axis)"**: Grafana adds it, and a `byRegexp` matcher
    was not applied (`run-work-metrics.test.js`).
    **#1236 (1.11.514): the catalogue is read once per version.**
    `collectionJson()` (`catalogueSource.js`) keeps each file of the
    collection parsed and **frozen** while its `fileVersion()` is the same
    (the collection is refreshed without a restart, so it is looked at each
    call). The Run page's facets (`facetsFor()`), the coverage report and
    the AI analysis read `catalogueEntries()`, never the simulator's data
    file (1.7 MB, about 15 ms a call before). Every reader works on copies
    (`catalogueDatafile()` clones): a new one that writes into what it is
    given throws (`catalogue-source-kept.test.js`).
    **#1246 (1.11.515): the latest run of each scenario asked.**
    `latestRunStates(companyId, user, codes)` (`runCandidates.js`) is one
    statement: the codes as one `json_each(?)` list, a correlated
    `LIMIT 1` per code **`INDEXED BY idx_runs_company_scenario`**. Left to
    itself the planner took `idx_runs_company_queued` (it gives the order),
    which walks every run of the company for a code never run: when an
    index gives the ORDER BY but not the equality, check the plan. The
    failed checks of a finished run are counted once and kept (50,000 runs):
    the runner stores them before the final status, and nothing else writes
    `run_assertions`; a new writer of a finished run's checks must drop
    that cache. `run-candidates-latest.test.js` compares with the old
    reading on 400 drawn runs. **#1256 (1.11.516): read in slices.** After
    a restart, the first count of a company (up to 500 runs, cold disk)
    held the thread 1.1 to 1.6 s: both reads now go 50 runs / 100 codes a
    slice (`inSlices()`) with `setImmediate` between, so `latestRunStates()`,
    `facetsFor()`, the preview and the launch's `queueBatch()` are async. A call keeps its
    own counts (another request may evict the cache between its slices).
    **#1237 (1.11.517): SQLite's memory.** The server's connection sets
    `cache_size` 64 MB, `mmap_size` 256 MB and `temp_store = MEMORY` before
    the schema (SQLite's defaults: 2 MB, no map, files);
    `OSCAR_DB_CACHE_MB` (2–1024), `OSCAR_DB_MMAP_MB` (0–2047: Node's SQLite
    caps the map at `0x7fff0000`) and `OSCAR_DB_TEMP_STORE` (MEMORY/FILE),
    read before the database opens. A PRAGMA takes no bound value: its text
    holds a checked `Number`, never the setting's text (`db-memory.test.js`
    counts two such PRAGMAs). `memorySettings()` reads what the connection
    uses (a `:memory:` database has no `mmap_size` row) for the start-up
    line and the gauges `oscar_db_memory_bytes{use}` / `oscar_db_temp_store`.
    The checkpoint thread's connection keeps the defaults. To be measured on
    the test machine (one batch with the three set to SQLite's defaults).
    **#1238 (1.11.518): statistics.** The checkpoint thread runs
    `PRAGMA optimize(0x10003)` (lists only), then each `ANALYZE "main"."t"`
    alone (`analysis_limit` 1000, 250 ms pause), a minute after the start and
    daily; `OSCAR_DB_OPTIMIZE=off` stops it. **The server's connection has a
    busy timeout of 5 s** (`new DatabaseSync(…, { timeout })`; Node's
    default 0 failed a write at once while another connection held the
    lock). **Another connection's ANALYZE is not seen** once
    `sqlite_stat1` exists (rows change, the schema does not), so
    `onStatistics()` runs `ANALYZE sqlite_schema`; `EXPLAIN QUERY PLAN`
    alone never looks at the schema version, so a plan test runs a real
    query first. An error of the statistics never ends the thread.
    **Off by default since #1269 (1.11.524)**: `analysis_limit` bounds the
    sample only, each index is still read in full to count it (measured:
    a limited ANALYZE as long as a walk of the index), under the write lock.
    On the k3s test machine a minute after a restart (10 GB, cold), one
    table took over 60 s: two sign-ins failed "database is locked" after
    the 5 s busy timeout, and the watchdog gave the silent thread up. The
    worker now posts `analyzing` before each ANALYZE and `watch()` does not
    count that time (one error line past `staleMs`); `daily` stays a choice.
    **Never run ANALYZE while the server serves writes on a large database.**
    **#1239 (1.11.519): indexes.** `idx_runs_active` (partial, `status IN
    ('QUEUED', 'RUNNING')`, in schema.sql and migration 55) serves the queue
    panel; the query must keep that exact `IN` for SQLite to use it.
    Migration 55 drops `idx_runs_company_id` and `idx_run_assertions_company
    | _category | _domain`, **removed from schema.sql too** (schema.sql runs at
    every start and would make them again). A new index is a cost on every
    stored check: read the queries first (`db-indexes.test.js`).
    `inferParentRequestId(plan, url, scenario)` looks in `plan.stored` (the
    run's stored requests by scenario, last 30), no query.
    **#1240 (1.11.520): a slice checks its time after each check.** A
    request is stored in steps, `storeStep()`: `startRequest()` (its row,
    its suite's when first), `storeNextCheck()`, then `finishRequest()`
    with the last check (totals, suite totals when last); `plan.next` is the
    request being stored. With `sliceMs` 0 a slice is one step. A reader may
    see a request whose totals are not written yet while the run stores (its
    status is still RUNNING). Histogram `oscar_results_slice_seconds`.
    **#1241 (1.11.521): statements kept.** `all`/`get`/`run` go through
    `statementFor(sql)` (a Map of 200, least recently used goes). **A test
    that reads the statements a route runs through `jest.spyOn(db,
    'prepare')` calls `keepStatements(false)`** in `beforeAll` (and `true`
    after), or a repeated query never reaches `prepare`. `_key()` keeps the
    key while `ENCRYPTION_KEY` is the same text.
  - **Monitoring on a cluster** (#1147, guide k3s section 8a).
    `monitoring/stack` (k3s): kube-prometheus-stack as a k3s `HelmChart`
    (pinned `version`; release name `kube-prometheus-stack`, so the
    Services are `kube-prometheus-stack-grafana`, `…-prometheus`), Loki
    (the VPS's image and `loki-config.yaml`, via `OSCAR_Deploy/loki/
    kustomization.yaml`), Alloy (`config.alloy`, a Role in `oscar` only:
    **never the run pods' logs**, a run's output is test data), Grafana at
    `/grafana` behind a Traefik **ForwardAuth on `/v1/auth/sso-check`**:
    Grafana's `auth.proxy.header_name` must be in the Middleware's
    `authResponseHeaders` (Traefik then removes a visitor's own copy).
    Network policies: only Traefik reaches Grafana, so its ServiceMonitor is
    off. `monitoring/oscar` (any Prometheus Operator, applied once the CRDs
    and the operator are up): ServiceMonitor relabelled to the VPS's jobs
    `oscar-server` / `osdm-simulator`, **`prometheus-rules.yaml` generated
    from `OSCAR_Deploy/prometheus/alerts/` by `monitoring/generate-rules.js`**
    (a VPS alert change regenerates it, or the test fails), cluster rules on
    `namespace="oscar-runs", container="run"` (pinned to `jobSpec.js`), and
    dashboards as ConfigMaps without hash (`OSCAR_Deploy/grafana/
    kustomization.yaml` lists every VPS dashboard; a new one goes there).
    The k3s CI applies both and runs `ci/check-monitoring.sh`; a run of the
    smoke scenario lasts less than the 15 s scrape, so it checks the run
    memory figures on a run-shaped pod of its own. OSCAR's namespace `oscar`
    is now also written in the Alloy Role, `config.alloy`, the ServiceMonitor
    and the ForwardAuth address. Pinned by `kubernetes-monitoring.test.js`.
    **To ask Prometheus something from the machine, `promtool` inside its
    container** (#1517): `kubectl -n monitoring exec
    prometheus-kube-prometheus-stack-prometheus-0 -c prometheus -- promtool
    query instant http://localhost:9090 'up{job="oscar-server"}'`. The image
    holds neither `curl` nor `wget`. The guide gives that line after the
    monitoring is installed or updated, and `ci/check-monitoring.sh` runs it:
    change both or neither. **A `/health` asked the second a rollout ends can
    answer `no available server`, 503** (Traefik takes the new pod a moment
    later): the guide's four such lines use `curl --retry 5 --retry-delay 3`,
    which asks again on a 503 without `-f`.
    **The ServiceMonitor reads `METRICS_TOKEN` from `oscar-metrics`** (#1479),
    a Secret holding that one key, made by the guides from the server's
    token in `oscar-secrets` (the two change together). kube-state-metrics
    has every collector of its chart but `secrets` (a collector is a right
    to list, cluster-wide: on a new chart version compare with its list),
    and `grafana.rbac.namespaced` is true. `check-monitoring.sh` asks the
    cluster with `kubectl auth can-i … --as` for every service account of
    `monitoring`: only the operator may read OSCAR's Secrets (it builds
    Prometheus's configuration, and its chart has no namespaced role).
    **Alertmanager's Secret is never written by the server** (maintainer,
    2026-11-09: a Kubernetes right for the internet-facing server was
    refused). Admin → *Alerting* → *Apply* writes the VPS's file only. On a
    cluster the administrator makes the Secret from Server Config with
    `kubectl exec … node -e "console.log = console.error; …renderConfig()"`
    (k3s guide 8a step 1; `db.js` prints to stdout on load, hence the
    redirect). Since 1.11.494 `renderConfig()` routes the chart's Watchdog
    and `info` alerts to a `null` receiver, as the example file does.
  - **OSCAR on k3s from a backup** (1.11.494, k3s guide section 6a): the
    recovery and the move from the VPS. The k3s overlay in the repository
    names an older release than production: a restore sets `newTag` and
    `RUN_IMAGE` to the backup's `release_tag` (`manifest.json`) or later, and
    checks out the same tag, never an earlier one.
  - Not tested on a real OpenShift yet.

## 3. OSCAR/OSDM conventions & terminology

| Term | Meaning |
|---|---|
| **OSDM** | Open Sale Distribution Model — the API spec under test |
| **Scenario** | one Bruno-driven test case, keyed by a `code` (e.g. `OTST_SALE_PATCH_SRCH_CRIT_1ADT_1LEG`) |
| **`OTST_` / `NHF_` prefix** | standard happy-path test / "**N**ot **H**appy **F**low" negative probe (should be rejected) |
| **Datafile** | per-company JSON: `scenarios[]` + shared resource lists (trips, passengers, purchasers, fulfillment options); AES-256-GCM encrypted at rest |
| **Test Framework** | per-company *declared-capability* config — separate from the datafile |
| **Finding** | one entry in Test Findings & Open Points; category ∈ `{open, provider_deviation, oscar_issue, not_supported, spec_question}`, severity ∈ `{major, minor, not_supported}`, status ∈ `{open→discussing→resolved}` |
| **Known deviation / baseline** | a finding promoted into the run engine's `knownDeviations[]` |
| **golden rule** | "what's not declared in the framework can't be tested" (#218) |
| **`wizData`** | the frontend's in-browser working copy of `{framework, resources, datafile}`, edited by `scenarios.js`, persisted via debounced auto-save |
| **`fw-*` actions** | the generic `data-action="fw-*"` convention for Test-Framework pill/toggle clicks (e.g. `fw-pill` → `fwTogglePill(el, modeKey, subKey, value)`) |
| **Bruno collection / OSCAR server** | `Bruno_Collection/` (requests + `library-bruno/` validators, versioned by `Bruno_Collection/VERSION`) / `Oscar_Server/` (API, Test Config, Test Framework, versioned by its `package.json`) |
| **Reference scenario** | a generic scenario of the scenario catalogue, offered to every company and copied into a company's data file as an ordinary scenario (#612) |
| **Scenario catalogue** | `Bruno_Collection/data_base/scenario_catalogue.json`: the reference scenarios, each naming the simulator scenario that supplies its data, what it tests and its number of checks on the simulator (#612) |
| **run / batch** | one Bruno CLI execution of one scenario is a *run*; a set submitted together is a *batch* |

## 4. Build / test / run

From `Oscar_Server/`:
```bash
npm install
npm start          # node src/server.js
npm run dev        # node --watch src/server.js (auto-reload)
npm run lint       # eslint on src/, public/, tests/, scripts/ and the Bruno library, then the pages' inline scripts
npm test           # jest (tests/unit + tests/integration)
npm run check      # what the required CI job "Lint, audit, test" runs (-- --list, --only lint, --skip audit)
```
Node 22+ required (built-in `node:sqlite`).

**The developer's tools** (#221 review; tooling, no version):
- **`npm run check` reads its steps from `ci-server.yml`** (job `lint-and-test`;
  `scripts/check.js`), so it runs what CI runs, but the installation. No step
  goes through a shell: a line is cut into words by the script and started as
  Node with npm's, Jest's or the step's own script. **A new step of that job
  is one command of `npm`, `npx jest` or `node`**, with nothing only a shell
  reads (a pipe, a variable, `&&`): `dev-tooling.test.js` fails otherwise.
- **A test that starts a command whose steps include the tests can start
  itself without end.** A fault in `--list` made the test run every step,
  Jest among them: the fault campaign left a chain of Jest runs behind. Each
  step is now told the command is running (`OSCAR_CHECK_RUNNING`), and the
  command then lists but refuses to run; the test starts it with that
  variable set, and the tests of `run()` pass `env: {}` so that they pass
  under `npm run check` too. After a fault campaign, look for the processes
  it left (`ps`), whatever its summary says.
- **`.nvmrc` is the Node version**, held by the same test to every
  workflow's `node-version`, the images' `FROM` lines and the four packages'
  `engines`: a Node upgrade changes them in one PR.
- **`.editorconfig` says what the files are**; the test reads the source
  folders for a tab at a line's start, a carriage return or a missing final
  newline. A file a tool writes without a final newline is set apart there.
- **`.githooks/pre-push`** runs the lints (opt-in: `git config core.hooksPath
  .githooks`). Nothing installs it; a hook has no extension, so
  `.gitattributes` names `.githooks/*` to keep its LF.
- **An npm of another version rewrites the whole lockfile** (`npm install
  --package-lock-only` dropped every `libc` field here): for a change of the
  root entry alone (`engines`), edit `packages[""]` by hand and prove it with
  `npm ci --dry-run`.

**Local checkout path (since 2026-08):**
`…\TrackOnPath\Contract\UIC\projets\OSDM\OTST\UIC-OSCAR\oscar-monorepo` — no
space in it, so plain `npm test` / `npx jest` work locally exactly as in CI.
(The previous checkout lived under `…/UIC_New_Revenue_Management project/…`;
the space broke `npx jest`'s default glob resolution — "0 tests found". If a
checkout ever lands in a path with a space again, the workaround is
`npx jest --rootDir="$(cd .. && pwd)" --testMatch="**/tests/**/*.test.js"`.
Since #754 Jest's `rootDir` is the repository root, not `Oscar_Server/`.)

**Claude Code worktrees (`…/oscar-monorepo/.claude/worktrees/<name>/`)** trip
over the `.claude` dot-directory twice. First, `npx jest` finds 0 tests, and so
does a positional path filter: use
`npx jest --rootDir="$(cd .. && pwd)" --testMatch="**/tests/**/*.test.js"`
(from `Oscar_Server/`; `rootDir` is the repository root since #754), and
`--testPathPatterns=<name>` to narrow. Second, `server.test.js` › *SPA fallback
› an unmatched deep GET…* fails with 500. Express's `send` refuses any absolute
path containing a dot-segment, so `res.sendFile(public/index.html)` 404s
internally. That one failure is the path, not the code: it passes in CI and in
the main checkout. Run the full suite from a dot-free path before calling a PR
green. What works:
`git archive <commit> | tar -x -C <short dir>`, then `npm ci && npx jest` in its
`Oscar_Server/`. Don't `git worktree add` into the session scratchpad: its path
is too long for git on Windows (`'$GIT_DIR' too big`), and too long for
`node_modules` too.

From `OSDM_Simulator/` (no install step, it has no dependency):
```bash
npm test           # node --test "tests/*.test.js"
node ../Oscar_Server/node_modules/eslint/bin/eslint.js . --max-warnings 0
```

**Version bookkeeping — bump per functional PR:**
- `Oscar_Server/package.json` (`version`) — server semver, bump on any
  `Oscar_Server/` change.
- `Bruno_Collection/VERSION` — bump **only** when `Bruno_Collection/` files
  change.
- `compatibility.json` — add a `releases[]` entry (server + collection pair,
  `min_collection`/`max_collection`, human `notes[]`) and update
  `current_release`.
- Pure CI/workflow-only changes (`.github/workflows/*.yml`) do **not** bump
  any of the three (established precedent, e.g. `695117a`, `a96aeb8`).
- `OSDM_Simulator/` has its own `package.json` version and bumps none of the
  three either: it is not part of a server/collection release (#575).

## 5. Key files

| File | Role |
|---|---|
| `Oscar_Server/src/db/schema.sql` + `db/db.js` | schema + versioned migration runner |
| `Oscar_Server/src/api/routes/company.js` | datafile CRUD; `GET /datafile` serves the decrypted, gating-annotated datafile to Bruno |
| `Oscar_Server/src/api/routes/company-findings.js` | Test Findings CRUD + comments + baseline projection trigger |
| `Oscar_Server/src/api/routes/company-test-framework.js` | Test Framework CRUD + legacy migration |
| `Oscar_Server/src/api/routes/me-credentials.js` | per-tester OAuth/bearer credential storage (trims on store) |
| `Oscar_Server/src/worker/auth-profiles.js` | pluggable OAuth adapters + masked request-log helper |
| `Oscar_Server/src/worker/access-token.js` | resolves/caches a usable access token per tester |
| `Oscar_Server/src/worker/runner.js` | Bruno CLI run orchestrator |
| `Oscar_Server/src/utils/frameworkGating.js` | golden-rule rule engine + datafile annotator |
| `Oscar_Server/src/utils/knownDeviationProjection.js` | projects baselined findings into `knownDeviations[]` |
| `Oscar_Server/src/utils/osdm-client.js` | shared vendor-call helper (`osdmGet` + `buildTesterHeaders`), #450 |
| `Oscar_Server/src/utils/datafileOwnership.js` | what a tester sees (`viewForTester`) and may change (`mergeTesterSave`) in the company datafile — pure, v1.11.197 |
| `Oscar_Server/src/api/helpers/provider-access.js` | `canUseCompany()`, the one rule for which company (own or provider) a member may act in, #540 |
| `Oscar_Server/src/api/routes/company-providers.js` | provider list/create/rename and tester access list, #540 |
| `Oscar_Server/public/providers.html` | Providers page (Test Managers): add/rename, endpoint, tester access, #540 |
| `Oscar_Server/src/utils/scenarioCopy.js` | rules of copying scenarios between providers, #540 |
| `Oscar_Server/public/js/trip-apply.js` | the one "Apply test data" implementation (browser + server), #540 |
| `Oscar_Server/public/js/journey-planner.js` | Find journeys: chains Test Data's train sets into 2- or 3-leg journeys, no provider call, #711 |
| `Oscar_Server/src/utils/datafileVersion.js` | the data file version (ETag) a Test Config save is checked against, #540 |
| `Oscar_Server/src/utils/datafileSchema.js` | the upload's data file check: the collection's run-time schema rules, re-stated and pinned to `validators.js` by a test, #549 |
| `Oscar_Server/src/utils/testerCredentials.js` | a tester's OSDM credentials per (user, company), #540 |
| `Oscar_Server/src/utils/runSelections.js` | a tester's personal run list (`run_selections` table), v1.11.197 |
| `Oscar_Server/src/utils/datafileLock.js` | per-company lock every datafile writer takes, v1.11.197 |
| `Oscar_Server/src/api/routes/company-places.js` | Places API cache: `POST /places/refresh` (paginated download) + `GET /places?q=` (ranked search), #450 |
| `Oscar_Server/public/js/scenarios.js` | **the big one** (7000+ lines) — Test Config + Test Framework wizard SPA, incl. `attachPlaceAutocomplete()` |
| `Oscar_Server/public/js/scenario-access.js` | the editor's read-only rule (`OscarScenarioAccess`): ownership pinned to `datafileOwnership.js`, plus the view-only allowlist for read-only cards — browser global and CommonJS, v1.11.203 (#515) |
| `tests/unit/scenario-access.test.js` | client/server ownership parity + default-deny lock + `scenarios.js` wiring checks (no DOM harness exists for `public/`) |
| `Oscar_Server/public/js/findings.js` | Test Findings & Open Points page |
| `Bruno_Collection/library-bruno/*.js` | shared validators run inside Bruno: `scenarioParser`, `requestsBuilder`, `offers`, `bookings`, `refunds`, `exchanges`, `testCapture` (`bruTest()` assertion capture), `displays` (masked logging), `reportGenerator`/`mergeReport`, `loopback`, `osdmEnums` |
| `Bruno_Collection/json_validator/datafile.schema.json` | datafile JSON-schema contract |
| `compatibility.json`, `CHANGELOG.md` | version-pairing ledger + full release history |
| `sonar-project.properties` | SonarCloud scope/exclusions + the custom "OSCAR Gate" thresholds (ratcheted 35%→83% new-coverage / <4% duplication as the coverage push landed — see §2) |
| `tests/unit/db-migrations.test.js` | runs the **real** migration path against throwaway DBs — the #208 regression-class guard |
| `tests/unit/runner.test.js` | `worker/runner.js` coverage — `child_process.spawn` fully mocked via a `makeFakeProc()` EventEmitter + `waitForSpawnCalls()` polling helper (never a fixed sleep) |
| `tests/unit/server.test.js` | `src/server.js` coverage — supertest against the real exported `app`; one isolated `NODE_ENV=production` re-require covers the HTTPS-redirect middleware; the `SPA fallback` block guards the Express 5 `/{*splat}` route pattern (#492) |
| `tests/integration/company-places.test.js` | Places API: refresh pagination/dedupe (stubbed `fetch`), ranked `?q=` search, role gating |
| `OSDM_Simulator/src/app.js` | the simulator's routing: provider from the path, token endpoint, Bearer check, per-client scope, 501 for what it does not provide (#575) |
| `OSDM_Simulator/src/osdm/offers.js`, `bookings.js` | the simulated answers: a trip built from the request, three offers, PREBOOKED → FULFILLED |
| `Bruno_Collection/data_base/simulator_datafile.json` | the simulator's data file, two sale scenarios per OSDM version (#614), the one copy for OSCAR and for a standalone run (#593); `OSDM_Simulator/tests/datafile.test.js` keeps it valid and answerable |
| `Bruno_Collection/README.md` | running the collection standalone (Bruno desktop and `bru run`), against the simulator's `gamma` (#593) |
| `Documentation/Server_Operations/OSCAR - OSDM Simulator.md` | installing the simulator on its own host and pointing a company at it |
| `Documentation/Server_Operations/OSCAR - GitHub and CI set-up.md` | the record of the GitHub settings (protection of `main`, required checks, environments and secret names, apps, workflows), SonarCloud and the test environments; GitHub keeps no history of its settings, so a change there is written here |
| `OSCAR_Deploy/kubernetes/` | OSCAR as one pod on Kubernetes or OpenShift: bundle image, Kustomize base and overlays, CI deployment on kind (#1059); guide in `Documentation/Server_Operations/OSCAR - Kubernetes and OpenShift Deployment Guide.md` |
| `OSCAR_Deploy/kubernetes/measure/` + `Documentation/Server_Operations/OSCAR - Kubernetes run campaigns.md` | the read-only scripts that read a campaign (runs a minute, time per step, failures, one run), run in OSCAR's pod with the script on stdin, and every k3s campaign of November 2026 with what it found (#1340). **Add a campaign's line to that table when a setting is measured**, and compare settings back to back: two identical campaigns differed by a third on the shared VPS. Architecture as built: section 14.12 of the Solution Architecture |
| `Documentation/User_Guides/OSCAR_Checklist_TEMPLATE_Vxx.yy.docx` | questions to a provider before its first run (Part A every provider, chapter P product-based, chapter F fare-based since V01.06 / #938, Part B one sheet per service, Part C journeys with changes; found by `checklistFile()`) and an annex giving where each answer goes in OSCAR (#746). Since v2 (#795) every answer is a Word content control tagged with its answer name (`fw.…`, `api.…`, `data.…`, `info.…`), so a filled-in copy can be read back; it is generated from the sources kept in the private repository (`analysis/checklist-generator`), never edited by hand. Add the question and its annex row when a setting is added or moves. **Versioned since V1.03 (20/10/2026)**: `version.js` there holds the version and its history (title page, page header, a "Template versions" table after the Annex, custom property `OSCAR checklist template`); bump it with every change to a question, option, tag or the Annex, then `build-all.sh` rebuilds this file, the four simulator copies and the providers' copies with their answers |
| `Documentation/Test_Coverage/OSCAR - What is tested.md` | what a run tests: the simulator per provider, what each Bruno step checks, the reference scenarios with scope, needs and checks (#640) |
| `Documentation/Test_Coverage/OSCAR - Checks by scenario.md` | generated by `replay.js describe`: every check of every step, and each scenario's distinctive checks (#640) |
| `Documentation/Server_Operations/OSCAR - OSDM Simulator scenarios.md` | every scenario of the simulator's data file: what it tests, what the simulator answers, the expected result and warnings (#603); pinned to the data file by `OSDM_Simulator/tests/datafile.test.js` |

## 6. Next steps

- **Open OTST point (#496, 2026-09-03):** OSDM defines `confirmedPrice` as
  net of confirmed refund amounts, but SBB INT still showed the pre-refund
  amount after REFUNDED. OSCAR only logs before/after at INFO; turning it
  into an assertion (or a per-company Known Deviation) waits for OTST/SBB to
  say whether that run was a partial refund or a deviation.
- **Left open by the v1.11.197 review (known, 2026-09-11):**
  - *Personal run lists are keyed by scenario code.* A Test Manager renaming a
    shared scenario drops it from every tester's personal list, and they must
    tick it again. There is no stable scenario id to key on; adding one is the
    real fix.
  - *Bruno ignores `purchaserListId`* and uses `purchaserList[0]` for every
    scenario (`library-bruno/scenarioParser.js`). The merge protects entry 0,
    but the collection should resolve the purchaser by id like the other lists.
  - (*Scenario codes reaching the Bruno env YAML unescaped*, and the run log
    listing codes, were fixed by tracker PR-03 in v1.11.208 / OTST_V2.0.102;
    see the §2 bullet on a run's child processes and environment file.)
- **#447–#450 (the prior batch) are all done.** #447/#448 merged earlier;
  **#449** (Test-Manager-gated registration) and **#450** (Places API lookup)
  both shipped 2026-07-01/02 — see the §2 bullets above. Nothing left open
  from that batch.
- **Coverage initiative (2026-07-02, PRs #461–#466) is substantially
  complete**: ~50% → ~88% line coverage on `Oscar_Server/src`, SonarQube
  Quality Gate is required + green (§2). `public/**` stays excluded from the
  coverage metric. **`library-bruno/**` is measured since #754** and is raised
  PR after PR (maintainer decision 2026-10-15). Three things made it work, all
  in `Oscar_Server/package.json`:
  - Jest's `rootDir` is the repository root, with `roots` = `Oscar_Server` +
    `Bruno_Collection/library-bruno`.
  - The provider is `v8`. The babel provider does not instrument a file
    outside `Oscar_Server/`, and v8 keeps only files under `rootDir`; with
    either missing, the report silently has no `library-bruno` line.
  - lcov paths are written from the repository root (`projectRoot: '..'`),
    as Sonar's base directory expects.

  At #754: 44 of its 48 modules reached, ~81% of their lines (v8 counts);
  `Oscar_Server/src` ~95% under v8 (it read ~93% under babel: the two count
  differently). The weakest: `displays` 19%, `afterSalesRules` 42%,
  `placeProbes` 45%, `validators` 46%, `offers` 55%, `auth` 58%.
  `exchanges` went from 55% to 99% in #756 (`bruno-exchanges.test.js`),
  which also taught `tests/helpers/bruno-chai.js` `lengthOf.at.least(n)` and
  `eql(v, message)`: a chain the stub lacks throws inside the check and is
  recorded as a failure, so a validator's check can look failed in every
  unit test for that reason alone. No test loads `loopback`, `mergeReport`, `reportGenerator` or
  `schema`; Sonar counts them as uncovered. A PR touching `library-bruno` is
  now held to the 83% new-code bar.
- **Issue backlog was swept and cross-checked against the code 2026-07-02**
  (the list below is freshly verified, not inherited guesswork — re-check
  with `gh issue list --state open` if much time has passed):
  - **Closed as already-implemented**, each updated with the exact PR/commit
    that did it: **#325** (PR #326, `dea4fcf`) and **#335** (duplicate of
    #336, itself closed via PR #337, `21d502b`) — both were implemented but
    never auto-linked, so they sat open; **#349** (logging-doctrine tracking
    issue — its own "remaining cleanup" checklist is now 100% resolved,
    verified item-by-item against current `Bruno_Collection/`, no single PR).
  - **Confirmed still genuinely open, real remaining work:**
    - (**#306**, the OAuth token in plaintext in the ephemeral Bruno env-yml,
      was listed here as unfixed. It was fixed the next day by PR #468 and
      closed on 2026-07-03; checked 2026-10-06.)
    - **#198/#199** — SNCF-specific scenarios (PRM/IRT, claims). #239,
      #222, #211 and #200 were closed in October 2026, each with what is
      built and an issue of its own for what is left.
    - **The fare programme (#242)** is built: offers #903–#905, booking and
      fulfilment #906, refund #907, fare reservations #255. Open with OTST:
      D5 (#244 case 2), D6 (the refund fee request form, provisional in
      #907), D7 (a real provider with fare mode). The old OTST issues
      #205–#207 and #243–#248 are closed on the maintainer's word only (D8).
  - **Explicitly reserved for the user's own review — do NOT close these:**
    **#226** (exchange → new offer request), **#221**
    (post-refactor code/comment review before merging to master). The user
    is handling these personally; leave them alone unless asked.
- **Flagged, not built:** extend gating (or a parallel mechanism) so the
  unrestricted `buildFulfillmentSection` scenario editor also warns when a
  selected type/media isn't declared in the Test Framework — needs a
  different shape than `frameworkGating.js`'s current boolean-flag engine
  (fulfillment options are a list of `{type, media}` objects).
- **CHAPS**: 8 conformance findings imported, awaiting the vendor's reply.
- **Paxone**: 10 existing findings had `scenarioCode` back-filled (one-off
  console script) — confirmed complete.
- Background/non-code workstreams tracked in the user's cross-session memory,
  not here: OBB dossier for Marcel Koseler, NeTEx↔OSDM / EUDIT-OPI /
  InterMoD-GT6 convergence analyses.
