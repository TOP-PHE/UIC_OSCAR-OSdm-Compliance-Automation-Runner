# The Test Framework and the sale features it declares

What a company's Test Framework declares and how that reaches a run: the golden rule and its two mechanisms, then each declaration from the framework editor to the collection's checks, the simulator and the catalogue (return models, partial refund scopes, offer request forms, offers without a trip, a booking without an offer, through tickets, place selection, offer search and request options, currencies, mandatory reservations, coach layouts), and the OSDM version. Code: `Oscar_Server/src/utils/frameworkGating.js` and the declaration modules beside it, the framework editor in `Oscar_Server/public/js/scenarios.js`, their modules in `Bruno_Collection/library-bruno/`.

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
    to ETICKET/PDF_A4) — extending gating there is an open follow-up, see `CLAUDE.md` § 6.
  - **Return models** (#619, 1.11.236) use both: `returnModels` in the
    framework, `scenarioReturnModel()` (one function for the server and the
    page since #1728, in `framework-rules.js`), and a picker that keeps a scenario's own
    undeclared model, marked, rather than changing it on display. A framework
    without the key is migrated from its scenarios on first read
    (`needsFrameworkMigration`); absent = no warning, `[]` = none declared.
  - **Partial refund scopes** (#713, 1.11.271): `partialRefundScopes`
    (`FULFILLMENT` / `LEG` / `PASSENGER`) under REFUND_PARTIAL. Absent = every
    scope. A rule's `scope` in `frameworkGating.js` is checked by
    `partialRefundScopeDeclared()`, and the catalogue's `missingFor()` says
    "partial refund by …". The scenario flag of each scope in the page's `FW_PARTIAL_REFUND_SCOPES` is pinned to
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
    trip forms (`offerRequestFormDeclared()`, which the page calls too;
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
    **The OSDM architects' review** (#1636, 1.11.650 / OTST_V2.0.295,
    simulator 0.89.0; five remarks of 2026-12-17; Flow 1b, a ticket the
    retailer issued itself, is left open for the urban experts). A price is
    optional in a pre-booking: none = the provider's, another = booked at
    the provider's with `OFFER_PART_PRICE_CHANGE` (pointer at the price); a
    sale already paid (`usedPaymentMethods`) must give it, another is
    refused (`PRICE_NOT_APPLICABLE`), so the probe `price` is Flow 1's.
    `requestedFulfillmentOptions` (OSDM `FulfillmentOption`) in each
    specification, from the scenario's list; one the product does not have
    is refused (`FULFILLMENT_OPTION_NOT_AVAILABLE`, probe
    `fulfillmentOption`; `GET /products` names `fulfillmentOptions` for
    `osdmDevelopment` providers only). The fare form has no `section` (the
    fare and the trip fix it) and nothing of the specification's own:
    `catalogueVersion` is each `FareSpecification`'s
    (`directBooking.fares[].catalogueVersion`, else the scenario's),
    passengers and price per fare only. `directBookingExpectPriceChange`: a
    price wrong on purpose in a pre-booking, booked at the provider's and the
    change said (a refusal is one failed check). `priceChecks()` grades the
    three cases; `directBookingOf()` keeps its server twin.
  - **Through tickets over several carriers are declared only when listed**
    (#1643, the Test Framework's part of layer 1): `throughTicketRegimes`
    (`EU_PRR`, `CIT_AJC`, `RESPLUS`; absent or empty = none) and
    `throughTicketTagsAtBooking` (true when the provider wants the tags it
    offered sent back in the booking request; read only with a regime that is
    a tag: `sendsThroughTicketTags()`). OSDM names a regime in one of two
    members of an admission: `regulatoryConditions` (a closed list:
    `THROUGH_TICKET_CONDITIONS`, `CIT_AJC` from OSDM 3.8) or
    `throughTicketTags` (an extensible list: `THROUGH_TICKET_TAGS`). The
    lists and the two readers are in `framework-rules.js`;
    `utils/throughTickets.js` exports them and holds the rest. A scenario
    says what it expects of the offer it books in `regulatoryConditions` and
    `throughTicketTags` (each a list, or its text "a, b"), and may say
    itself whether the tags are sent back (`sendThroughTicketTags`). **The
    server reads the two lists as the collection does**
    (`library-bruno/throughTickets.js`: texts of 120 characters at most, the
    first eight), and a test compares the two readings on the same
    scenarios: a rule added to one is added to the other. **Each value
    expected that is no declared regime is a `throughTicket:<VALUE>`
    warning** (`undeclaredThroughTickets()`, asked at the end of
    `datafileScenarioWarnings()`), a value no framework can declare
    included. **The three framework writers refuse** a value that is no
    list, a value that is no regime, a regime twice and a switch that is no
    boolean (`throughTicketProblem(framework)`, before the time zone in
    their chain; a refusal names five values at most, forty characters of
    each). **The run's copy** gives `sendThroughTicketTags: true` to a
    scenario that expects a tag and says nothing itself
    (`withThroughTicketTags()`, in the sum of `withFrameworkWarnings()`: it
    can be the copy's only change). Coverage: a row
    `throughTicket:<REGIME>` (group *Through tickets*) in
    `declaredFunctions()` and `functionsOf()`, the family `throughTicket` in
    the matrix (what is not listed reads not declared), and the capability
    `sale.throughTicket`: its sale rule comes after the direct booking, the
    Idempotency-Key test and the two sale probes, before the reservations,
    and it is a trait of a refund or an exchange of such a sale. Catalogue:
    `requirements.throughTickets`, `missingFor()` "a through ticket …
    (Through tickets)", and the need key `throughTicket`. Test Config: the
    section *Through tickets* after *Direct booking*, and one line in each
    action table (`fw-through-ticket-regime`, `fw-through-ticket-tags`); the
    switch is stored as `true` or not at all, and unticking the last tag
    regime removes its key. A new framework declares none. **`CIT_AJC` is
    accepted whatever the framework's OSDM version**, and a scenario
    expecting it keeps its own version: the version a scenario's fields
    need is the simulator's rule (`requestVersionOf()`), left to the
    scenarios' part. Not in this part: no catalogue entry, no reference
    configuration, no checklist question, no field of the scenario editor.
    **A new test of the checklist routes goes in a file of its own**
    (`company-checklist-framework.test.js`): the routes allow 60 requests a
    minute from one address, `company-checklist.test.js` makes nearly as
    many, and six more made its last tests answer 429.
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
    `FW_OFFER_SEARCH_OPTIONS` is made from `OFFER_SEARCH_OPTIONS`.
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
    **Without a trip the framework's product is not given** (#1771,
    1.11.711): the products a framework names by code (#887) are sold for a
    trip, so `withOfferOptionDeclarations()` gives a scenario whose trip
    requirement is a NON_TRIP one the framework's values and declarations
    but for `offerSearchCriteria.productSelections` (`TRIP_PRODUCT_OPTIONS`).
    Given the first declared product, a provider left the selection aside
    and said so, and the run failed "declared … taken by the provider": the
    two discoveries without a trip of every simulator reference, and of any
    provider declaring products. A product sold without a trip is named by
    the scenario (`offerOptionValues`, `offerOptionDeclared`), which win.
    **A value the framework declares is given to a request only where it
    can apply**: a new declared value that is a trip's goes in that list.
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
  - **The run gets the annotation too** since 1.11.236: `/data/:filename`
    annotates on the run-secret branch only (`withFrameworkWarnings` in
    `runCalls.js`). Before, only the browser's `GET /datafile` had it, so the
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
- **The OSDM version is checked and follows the Test Framework** (#785,
  1.11.311). It goes in every request's `Content-Type`, and `3..0.5` once
  failed a whole batch. `utils/osdmVersion.js` (pure): digits and dots; the
  framework route answers 400, the runner refuses the run
  (`refusedOsdmVersion()`), the run's copy gives the framework's version to a
  scenario naming none (`withFrameworkVersion()`). Copies still name it (the
  schema requires it), so changing the framework's version offers the
  scenarios on the old one the new one (`offerScenarioVersionUpdate()` in
  `scenarios.js`, own scenarios only). The page's `OSDM_VERSION_PATTERN` is
  the server's `OSDM_VERSION` (`framework-rules.js`, #1728).
- **What a Test Framework may declare is one file,
  `public/js/framework-rules.js`, for the server and for Test Config: a new
  value is written there, once, and its texts beside the others** (#1728,
  1.11.700). The lists of values a framework can hold (return models, partial
  refund scopes, offer request forms, place selection flows, offer search
  options, distribution modes, forms of direct booking, the four fare lists
  and the highest free age, trip search parameters, the forms of a mandatory
  reservation, what an OSDM version is) and the functions that say whether a
  framework declares one (`partialRefundScopeDeclared()`,
  `offerRequestFormDeclared()`, `offerSearchOptionDeclared()`,
  `placeSelectionFlowDeclared()`, `tripSearchParameterDeclared()`,
  `declaredDistributionModes()`, `declaredDirectBookingForms()`,
  `scenarioReturnModel()`) were defined in seven server modules, and
  `scenarios.js` held a copy of each, 14 lists and 8 functions, kept like the
  server's by hand and by a test each. Now the seven modules
  (`frameworkGating.js`, `distributionModes.js`, `directBooking.js`,
  `fareDeclarations.js`, `tripSearchParameters.js`, `osdmVersion.js`,
  `mandatoryReservation.js`) require the file and export the same names, which
  are the file's own objects, and `scenarios.html` loads it before
  `scenarios.js` (`OscarFrameworkRules`), as `trip-apply.js` is loaded. The
  file is written as `journey-planner.js` is, in one wrapper called where it
  is written, and reads nothing but what it is given.
  **What stays where it was.** The page keeps its texts: a table of the page
  is `fwListWithTexts(OscarFrameworkRules.LIST, { VALUE: text, … })`, the
  file's values in the file's order, each with the page's label and
  description, and `framework-rules.test.js` holds "a text for each value, and
  for no other". It keeps what a fare list absent means (`FW_FARE_LISTS`), and
  its own copies of the lists it could change (`[...list]`). The server keeps
  its sentences about a value (`OFFER_REQUEST_TEXT`, `PLACE_SELECTION_TEXT`,
  `DISTRIBUTION_MODE_TEXT`): they are no rule. Two readings of the page are
  not the server's and were left alone: `fwUndeclaredArmedCount()`, which is a count of its own beside the server's
  `scenarioWarnings()`, and `isOsdmVersionText()`, which trims before it reads
  the shared pattern.
  **A switch of a scenario is on by one rule, `isArmedValue()` of that
  file** (#1775, 1.11.710): `true`, and the words true, on and yes in any
  letter case. It is the rule the run goes by (`flagOn()` of
  `library-bruno/scenarioParser.js`, lifted from its file by
  `framework-rules.test.js` and compared on drawn values), so the server and
  Test Config say a switch is on exactly when the run acts on it. Until then
  nine files of the server and the page read a switch in five ways (with or
  without `1`, with or without yes, in any letter case or as written). **A
  new reader of a scenario's switch calls `isArmedValue()`**: the same test
  refuses a line of `src/` or `public/js/` that lists the spellings. The
  train filter of a trip's search criteria is no switch of a scenario: the
  collection reads it with `trainFilterOn()` (true only) and
  `tripSearchParameters.js` keeps its own list, left as it is.
  **A test that needs a table of the page** reads it with
  `tests/helpers/page-constant.js`: `pageConstant(name)` runs the page's own
  statement with the real file, `pageTableTexts(name)` gives the values the
  page wrote a text for. The file is under `public/`, which Sonar's coverage
  does not read; its lines are run by the tests of the seven modules (every
  line but the one that sets the page's global, which
  `framework-rules.test.js` runs from the file's text).
  **How the move was checked**, as the other moves of #1728: the server's
  definitions were assembled from the old files' lines and their tokens
  compared (the 7,030 tokens of the seven modules, comments included, are all
  where they are now: 927 in the file, 6,103 left in the modules; 259 are new,
  the file's head and list of names and the line by which each module requires
  it); what the seven modules export was compared name by name, with values,
  frozen state and each function's text (77 names, the same); every function
  of the page that reads a changed name, directly or through one other
  function, was run in the old and the new page on the same cases (the 7
  reference frameworks with the simulator's scenarios and 84 seeded variants;
  45 functions, 57,960 calls of which 288 end in an error, and 14 tables: no
  difference); the old and the new page were driven in a browser on the same
  recorded answers (a Test Manager in the company and on a provider, and a
  tester: 975 captures of what the page shows, asks, sends and writes on the
  recorded answers, then 1,440 on 18 seeded variants of them: no difference,
  after two passes of the old page had given the same record); and one fault
  at a time was put in the new code (296, of which 82 written for the lines of
  the change and 214 drawn in the file and in the page's changed lines; the
  comparison sees 288 and the tests the 8 others; by the tests alone 252 are
  seen, 22 of them with four tests added that spell out what the functions
  answer, and of the 44 others 42 are a letter of a label of the page and 2
  change no answer).
