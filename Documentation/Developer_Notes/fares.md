# Fares

Fare-based distribution from end to end: the distribution modes and fare declarations of the Test Framework, the checklist's chapter F, fare offers, the fare sale, its refund and fare reservations, the simulator's fare templates. Fares sold without a trip are in `framework-and-sale-features.md`. Code: `Bruno_Collection/library-bruno/fares.js`, `fareBooking.js`, `fareRefund.js` and `fareReservations.js`, `Oscar_Server/src/utils/distributionModes.js` and `fareDeclarations.js`, `OSDM_Simulator/src/osdm/fares.js`.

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
  Distribution after the OSDM version (`FW_DISTRIBUTION_MODES`, made from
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
  in the change's list; `FW_FARE_LISTS` holds the server's lists (`framework-rules.js`, #1728), and what a list absent means is pinned by `ui-scripts.test.js`. References:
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
