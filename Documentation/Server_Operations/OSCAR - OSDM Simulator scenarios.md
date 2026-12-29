# OSCAR — OSDM Simulator: scenario catalogue

Every scenario of the simulator's data file
(`Bruno_Collection/data_base/simulator_datafile.json`), with what it tests,
what the simulator answers, and what a run must show. Install and set-up are
in [OSCAR - OSDM Simulator](OSCAR%20-%20OSDM%20Simulator.md); the simulator's
requests and profiles in [`OSDM_Simulator/README.md`](../../OSDM_Simulator/README.md).

`OSDM_Simulator/tests/datafile.test.js` fails when a scenario of the data file
is missing here, or when a scenario named here is not in the file: add the
row in the same change as the scenario.

## How to read it

- **Provider.** The suffix of the code names the OSDM version and so the
  provider to run it against: `_36` → `alpha` (3.6.0), `_37` → `beta`
  (3.7.0), `_38` → `gamma` (3.8.0), `_39` → `delta` (3.9.0, #858), `_310` → `epsilon` (3.10.0, #920), `_311` → `eta` (3.11.0, #1556), `_312` → `zeta` (3.12.0 in development, #925). Since #824 every function is on all of them (a COMBINED return excepted on `alpha`: OSDM 3.6 has no `outboundTripIds`), and since #914 every `_38` scenario is copied for the other six (below).
  Run a scenario against another provider and it tests something else, or
  fails.
- **Expected result.** Every scenario passes with **no failed check**. A
  negative test passes when the provider refuses what it must refuse; the
  refusal is graded as a check. The warnings listed are the only ones a run
  shows; any other warning, or any failed check, is a change to look into.
- **Check counts** change with each collection release, so they are not
  listed. The CHANGELOG entry of a release gives the counts measured then.
- **Trips.** The data file holds six trips:
  - 1: a search from station 0000001 to 0000002 at 08:00, on the next
    weekday;
  - 2: the same from 0000003 to 0000001 at 14:30;
  - 3: trip 1 on a Saturday;
  - 4: two specified legs, an InterCity from 0000001 to 0000004, then a
    regional train (second class only) to 0000002;
  - 5: two specified legs, a SuperCity (seat reservation mandatory) from
    0000001 to 0000005, then a EuroCity (reservation optional) to 0000002;
  - 6: trip 1 naming train 1854.

### What every run shows

These come from the steps every sale runs, so they are not repeated in each
row below:

- **`06b. GET Fulfillment`** reads each ticket of the booking; every provider
  answers it.
- Every booking gets its documents, on every provider since #824: one PDF for
  the whole booking, plus a PNG per ticket when the scenario asks for
  `RETAILER_APP`. A booking with two tickets (a return) therefore shows two
  warnings at 06b, one per ticket: *"document … covers this fulfillment only —
  it also holds …"*. That is the merged PDF, as ČD delivers it.

Since #824, `alpha` and `beta` offer every function `gamma` has, so a scenario
gives the same checks on each (the `_36`, `_37` and `_38` copies of one
scenario: 234, 294, 314, 527 and 455 checks; 356 for the return in one offer
on `beta` and `gamma`). Before, `alpha` and `beta` sold three unnamed offers
and issued no documents, which showed as one warning, *"the PDF_A4 medium
asked for is delivered — 0 document(s)"*.

## Every gamma scenario on every version (#914)

Each `_38` scenario of the sections below also exists for `alpha` (`_36`),
`beta` (`_37`), `delta` (`_39`), `epsilon` (`_310`, #920), `eta` (`_311`, #1556) and `zeta` (`_312`, #925), so each OSDM version is tested on
everything the simulator does. A copy is the `_38` scenario with its code,
`osdmVersion` and description changed, and gamma's currencies replaced by
its provider's (gamma's CZK by the provider's own, EUR by its second one:
alpha EUR / CHF, beta CHF / EUR, delta PLN / EUR, epsilon SEK / EUR, eta DKK / EUR, zeta NOK / EUR); the seven providers have the
same functions (#824). A trip specification names the carrier of each
leg, so a copy rides its provider's own copy of that trip, naming the
provider's carrier (#1022): trip 4 is trip 3604 for alpha, 3704 for beta,
3904 for delta, 31004 for epsilon, 31104 for eta and 31204 for zeta. A leg of a through trip
that a partner runs (#1643) names the partner in every copy: the partners are
the same on every provider. Search trips name no
carrier and are shared. It tests the same thing, the simulator answers it
the same way in the shapes of its own version (#833), and a run shows the
same result as its `_38` row, with the differences listed below. The
deliberately wrong and fault scenarios are copied too, and stay out of the
run lists like gamma's.

`OSDM_Simulator/scripts/version-copies.js` brings the copies up to date
(`version-copies-lib.js` holds the rules): it adds what is missing and
rewrites a copy, or a trip copy, whose source changed, leaving the rest of
the file as it is. `OSDM_Simulator/tests/datafile.test.js` fails until every
`_38` scenario has them: add or change a scenario or a trip for gamma, then
run the script. The copies have no row of
their own here.

**Not possible on a version**, so not copied:

| Version | Scenarios | Why |
|---|---|---|
| 3.6 (`alpha`) | Every scenario with a return in one offer (`returnModel` COMBINED): `SIM_RETURN_COMBINED_1ADT`, `SIM_GROUP_WEEKEND_RETURN_1ADT_2CHD`, `SIM_SALE_DOCUMENTS_RETURN_1ADT`, `SIM_REFUND_COMBINED_RETURN_1ADT`, `SIM_REFUND_COMBINED_INBOUND_1ADT`, `SIM_REFUND_COMBINED_OVERRULE_TECHNICAL_FAILURE`, `SIM_REFUND_COMBINED_RECEIPT_1ADT`, `SIM_SALE_CARD_STUDENT_RETURN_1YTH`, `SIM_SALE_PRODUCT_ALL_DAY_RETURN_1ADT`, `SIM_VARIANT_ONE_FULFILLMENT_PER_REFUND_1ADT` | OSDM 3.6 has no `outboundTripIds`, `inboundDate` or `inboundTripCoverage` (3.7). |
| 3.6 (`alpha`) | `SIM_OFFER_PROBE_PRODUCT_SELECTION_TAG` (any scenario with `productSelections`) | OSDM 3.6 has no `OfferSearchCriteria.productSelections` (3.7). |
| 3.6 (`alpha`), 3.7 (`beta`) | `SIM_SALE_NAMED_COMPARTMENT_2ADT` (any scenario naming a compartment, `namedPlaceKind` COMPARTMENT) | `PlaceSelection.compartments` comes with 3.8. |
| 3.6 (`alpha`), 3.7 (`beta`) | The six through-ticket scenarios (#1643: any scenario with `regulatoryConditions`, `throughTicketTags` or `coveredLegs`) | A through ticket is tested from OSDM 3.8, where `CIT_AJC` joins the regulatory conditions: the simulator answers one from that version. |
| 3.9 (`delta`) | none | |
| 3.10 (`epsilon`, #920) | none | 3.10 adds optional members only. |
| 3.11 (`eta`, #1556) | none | 3.11 adds optional members and deprecations; its one change of shape, `BookedOffer.exchangedBookedOfferRefs` (a list from 3.11), is in no answer of the simulator. |
| 3.12 (`zeta`, #925) | none | 3.11 and 3.12 add optional members and deprecations only, so far. |

**Differences from the `_38` row:** none beyond the version's own answer
shapes (documents held by each fulfilment below 3.8; the refund receipt in
`Booking.documents` below 3.8, #914) and the provider's currency. On
`epsilon` (3.10), `eta` (3.11) and `zeta` (3.12) a scenario asking offers by trip id searches trips with
`POST /trips-collections`, the name OSDM gives that search from 3.10
(OSDM#1487).

## alpha — OSDM 3.6.0

| Scenario | What it tests | What the simulator answers | Expected |
|---|---|---|---|
| `SIM_SALE_SEARCH_1ADT_36` | A sale by search criteria for one adult, passenger details updated after the booking (PATCH, then GET passenger). | One direct trip and the named products, from flexible to saver; the flexible one is booked and confirmed. One ticket and its PDF. | No failed check. |
| `SIM_SALE_SEARCH_2ADT_SAVER_36` | A sale of the non-flexible offer for two adults, on trip 2. | The saver offer for both passengers, one ticket. | No failed check. |
| `SIM_RETURN_SEPARATE_1ADT_36` | A return in two offers: the inbound request names the outbound offer (`outwardOfferIds`). Both offers booked together. | Inbound offers for the outbound one; one booking, one ticket per direction. | No failed check; the two merged-PDF warnings. |
| `SIM_REFUND_RETURN_1ADT_36` | A full refund of a return: one refund offer per ticket, each confirmed, then the booking read again. | Two refund offers (no fee: flexible); each confirmed refunds its ticket and lowers the confirmed price. | No failed check; the two merged-PDF warnings. |
| `SIM_REFUND_INBOUND_1ADT_36` | A partial refund by fulfillment: the inbound ticket only, named in `fulfillmentIds`. | One refund offer for the inbound ticket; the outbound one stays FULFILLED. | No failed check; the two merged-PDF warnings. |

## beta — OSDM 3.7.0

The same scenarios as `alpha`, plus the return in one offer, which OSDM
defines from 3.7.

| Scenario | What it tests | What the simulator answers | Expected |
|---|---|---|---|
| `SIM_SALE_SEARCH_1ADT_37` | As `SIM_SALE_SEARCH_1ADT_36`, in 3.7. | As on `alpha`. | No failed check. |
| `SIM_SALE_SEARCH_2ADT_SAVER_37` | As `SIM_SALE_SEARCH_2ADT_SAVER_36`, in 3.7. | As on `alpha`. | No failed check. |
| `SIM_RETURN_SEPARATE_1ADT_37` | As `SIM_RETURN_SEPARATE_1ADT_36`; from 3.7 the inbound date goes in `offerSearchCriteria.inboundDate`. | As on `alpha`. | No failed check; the two merged-PDF warnings. |
| `SIM_RETURN_COMBINED_1ADT_37` | A return in one offer: the inbound request names the outbound trip (`outboundTripIds`); the offer chosen covers both trips and is booked alone. | Offers covering both trips at a return price; one booking, one ticket per direction. | No failed check; the two merged-PDF warnings. |
| `SIM_REFUND_RETURN_1ADT_37` | As `SIM_REFUND_RETURN_1ADT_36`, in 3.7. | As on `alpha`. | No failed check; the two merged-PDF warnings. |
| `SIM_REFUND_INBOUND_1ADT_37` | As `SIM_REFUND_INBOUND_1ADT_36`, in 3.7. | As on `alpha`. | No failed check; the two merged-PDF warnings. |

## delta — OSDM 3.9.0

The same scenarios as `beta` (#858). OSDM 3.9 changed no request or answer
schema OSCAR sends or reads; its one change is that the search date-times are
`format: date-time` (with an offset), which OSCAR does not send yet: the
OSDM working group is asked first. `delta` accepts both forms, as `gamma`
does.

| Scenario | What it tests | What the simulator answers | Expected |
|---|---|---|---|
| `SIM_SALE_SEARCH_1ADT_39` | As `SIM_SALE_SEARCH_1ADT_36`, in 3.9. | As on `alpha`, in PLN. | No failed check. |
| `SIM_SALE_SEARCH_2ADT_SAVER_39` | As `SIM_SALE_SEARCH_2ADT_SAVER_36`, in 3.9. | As on `alpha`, in PLN. | No failed check. |
| `SIM_RETURN_SEPARATE_1ADT_39` | As `SIM_RETURN_SEPARATE_1ADT_37`, in 3.9. | As on `alpha`, in PLN. | No failed check; the two merged-PDF warnings. |
| `SIM_RETURN_COMBINED_1ADT_39` | As `SIM_RETURN_COMBINED_1ADT_37`, in 3.9. | As on `beta`, in PLN. | No failed check; the two merged-PDF warnings. |
| `SIM_REFUND_RETURN_1ADT_39` | As `SIM_REFUND_RETURN_1ADT_36`, in 3.9. | As on `alpha`, in PLN. | No failed check; the two merged-PDF warnings. |
| `SIM_REFUND_INBOUND_1ADT_39` | As `SIM_REFUND_INBOUND_1ADT_36`, in 3.9. | As on `alpha`, in PLN. | No failed check; the two merged-PDF warnings. |

## zeta — OSDM 3.12.0 in development: direct booking (#1524, #1528, #1539)

A booking made without an offer asked first: the OSDM proposal
[UnionInternationalCheminsdeFer/OSDM#1621](https://github.com/UnionInternationalCheminsdeFer/OSDM/issues/1621)
("Direct Booking"), in no OSDM version yet. For a product of fixed price with
no quota and no yield, the retailer computes the offer from the provider's
catalogue and sends it with `POST /bookings`: `offerSpecifications` names
the product (`productId` of `GET /products`), the trip
(`tripSpecification`) or where the product is valid
(`nonTripSearchCriteria`), the passengers (`passengerRefs`), the price
computed and the catalogue version. The simulator makes the offer as
`POST /offers` would, checks the specification against it and pre-books it;
the payment confirms it as usual. Every profile holds the catalogue
(`directBooking`: version `SIM-CATALOGUE-2026-12`, the single ride, the day
pass, the ten-ride card and the All-day ticket), but only `zeta`, which
follows OSDM's version in development, answers it; the others refuse
`offerSpecifications` as not in their version. These scenarios are `zeta`'s
own: they have no `_38` source and no copy (`isOwnScenario()`,
`version-copies-lib.js`). Step 01 is skipped (no offer is asked), 02 sends
the specification.

**Fares and a sale already paid (#1528).** For fares (OSCAR's reading of the
proposal, put to its authors), the specification names `fareSpecifications`
instead of a product: each fare as the provider's offline fare delivery names
it (`fareRef`; the simulator's is `<accounting id>-<class>-<cluster>`), its
passenger, its price and the delivery's id (`SIM-FARE-DELIVERY-2026-12`,
`directBooking.fareDeliveryId` of the profile) as its catalogue version. The
simulator makes the fare offers `POST /offers` would give for that trip, and books the one holding the fares
described. A sale made and paid elsewhere (Flow 1 of the discussion) adds
`usedPaymentMethods` (OSDM `PaymentMethod`): the simulator books, confirms
and issues it in that one call and keeps the payment methods in
`Booking.paymentMethods`; OSCAR then reads its fulfilments (06b) and the
booking (07), and sends no confirmation.

**The OSDM architects' review (#1636).** A pre-booking may leave the price
out: the simulator books at its own price, in its own currency. A price that
is not the product's or the fare's is booked at the simulator's price, and
the answer of `POST /bookings` says so (`problems`:
`urn:uic:problem:OFFER_PART_PRICE_CHANGE`, pointing at the price given);
only a sale already paid refuses it (`PRICE_NOT_APPLICABLE`): the money is
taken. Each specification may ask `requestedFulfillmentOptions` (OSDM's
`FulfillmentOption`), each one of those `GET /products` names on the
product (the profile's `directBooking.fulfillmentOptions`: an e-ticket in
PDF or in the retailer's app); another is refused
(`FULFILLMENT_OPTION_NOT_AVAILABLE`). A fare names its own fare delivery
(`catalogueVersion`) and no section (the fare and the trip fix it: the
simulator takes the trip's ends); a specification of fares has no
passengers, price or catalogue version of its own. Flow 1b, a sale the
retailer issued itself and declares later, is an open point of the review
and is not simulated.

**An urban network (#1539).** Every profile also holds a simulated
Île-de-France network (`network`, `src/osdm/network.js`): five stop places
of Île-de-France Mobilités' stop register (Référentiel des arrêts, Licence
Ouverte v2.0, read on 2026-12-03), named `urn:x_idfm:zdc:<id>` for an
interchange (every mode) and `urn:x_idfm:zda:<id>` for one mode's stop
place, in their fare zones (La Défense 3, Châtelet and Porte de Versailles
1, the airport station 5), the zones `SIM-IDF-ZONE-1` to `-5` of its
authority, and the tariff of 1 January 2026 under the simulator's own codes:
the single ticket for metro, train and RER (2.55 EUR), the one for bus and
tram (2.05 EUR), the airport ticket (14.00 EUR) and the day pass of zones 1
to 5 (12.30 EUR, sold at most 6 days ahead); a child under 4 travels free,
one from 4 to 9 pays the reduced price. The stop places asked choose the
product: a stop place of one mode allows that mode's ticket only, and the
single ticket for metro, train and RER is not valid at the airport. Every
provider answers such a request with `POST /offers`; only `zeta` books it
directly. A product not sold there or then is refused
(`DIRECT_BOOKING_NOT_OFFERED`) with its reason, which the probe `product`
(`directBookingExpectRejection`) asks for.

| Scenario | What it tests | What the simulator answers | Expected |
|---|---|---|---|
| `SIM_DIRECT_BOOKING_ZONE_1ADT_312` | A metro ticket: one adult, the single ride (`ZETA-PRD-SIM_SINGLE_RIDE-SECOND`) in the first zone of `GET /zones` (`SIM-CITY`, trip 47), at 4.12 EUR, catalogue `SIM-CATALOGUE-2026-12`, booked without an offer asked first; passenger details updated, fulfilled. | The booking of that product, PREBOOKED, at that price, valid from the day asked; confirmed as any booking. | No failed check and no warning: the four direct booking checks at 02 (product, passenger, price, start of validity), then the usual sale. |
| `SIM_DIRECT_BOOKING_TRIP_1ADT_312` | A regional train ticket: one adult, the All-day ticket (`ZETA-PRD-SIM_ALL_DAY-SECOND`, not bound to a train) for regional 2258 from 0000006 to 0000009 (trip 58), at 30.55 EUR, booked without an offer asked first; passenger details updated, fulfilled. | The booking of that product for the trip specified, at that price. | No failed check and no warning: the four direct booking checks at 02 (the last one the trip's stop places and day), then the usual sale. |
| `SIM_DIRECT_BOOKING_REFUND_1ADT_312` | The refund of a direct booking: the regional ticket of `SIM_DIRECT_BOOKING_TRIP_1ADT_312`, confirmed, then refunded in full (refund offer confirmed). | The refund of any booking. | No failed check and no warning. |
| `SIM_NHF_DIRECT_BOOKING_SOLD_PRICE_1ADT_312` | A sale already paid (Flow 1, CARD): the single ride specified at 4.02 EUR, which is not its price (#1636: refused in a sale already paid only). | `400 PRICE_NOT_APPLICABLE`, naming the price that applies (4.12 EUR) and pointing at `/offerSpecifications/0/price`. | No failed check and no warning: the refusal passes, and says what applies. Ends at 02. |
| `SIM_NHF_DIRECT_BOOKING_CATALOGUE_1ADT_312` | The single ride specified with catalogue version `SIM-CATALOGUE-2026-11`, which is not the current one. | `400 CATALOGUE_VERSION_OUTDATED`, naming the current version and pointing at `/offerSpecifications/0/catalogueVersion`. | No failed check and no warning: the refusal passes, and says what applies. Ends at 02. |
| `SIM_DIRECT_BOOKING_FARE_1ADT_312` | Fares booked directly: one adult, the second class full flex fare of the fare delivery for regional 2258 from 0000006 to 0000009 (trip 58, `SIM-T06-57137-10001-SECOND-FULL_FLEX`, 1262.60 NOK), delivery `SIM-FARE-DELIVERY-2026-12`, no section sent (#1636), without an offer asked first. | The booking of that fare, PREBOOKED, at that price, on the trip's own section; confirmed and fulfilled as any fare sale. | No failed check and no warning: the four direct booking checks of fares at 02 (fares held, one per passenger, prices, trip), then the fare sale (05, 06, 06b, 07). |
| `SIM_DIRECT_BOOKING_FARE_REFUND_1ADT_312` | The refund of a direct booking of fares: the fare of `SIM_DIRECT_BOOKING_FARE_1ADT_312`, confirmed, then refunded in full (refund offer confirmed). | The fare refund of any fare sale. | No failed check and no warning. |
| `SIM_NHF_DIRECT_BOOKING_SOLD_FARE_PRICE_1ADT_312` | A sale already paid (Flow 1, CASH): the fare of `SIM_DIRECT_BOOKING_FARE_1ADT_312` described at 1250.00 NOK, which is not its price (#1636: refused in a sale already paid only). | `400 PRICE_NOT_APPLICABLE`, naming the fare's price (1262.60 NOK) and pointing at `/offerSpecifications/0/fareSpecifications/0/price`. | No failed check and no warning: the refusal passes, and says what applies. Ends at 02. |
| `SIM_NHF_DIRECT_BOOKING_FARE_DELIVERY_1ADT_312` | The fare described from fare delivery `SIM-FARE-DELIVERY-2026-11`, which is not the current one. | `400 CATALOGUE_VERSION_OUTDATED`, naming the current fare delivery and pointing at the fare's `/offerSpecifications/0/fareSpecifications/0/catalogueVersion` (#1636). | No failed check and no warning: the refusal passes, and says what applies. Ends at 02. |
| `SIM_DIRECT_BOOKING_SOLD_ZONE_1ADT_312` | A sale already paid (Flow 1): the single ride of `SIM_DIRECT_BOOKING_ZONE_1ADT_312`, paid by card at an automat, added with `usedPaymentMethods` (CARD). | The booking, CONFIRMED with its fulfilment issued in that one call, keeping `paymentMethods`. | No failed check and no warning: the four direct booking checks and the three of a sale already paid at 02, then 06b and 07; no confirmation is sent. |
| `SIM_DIRECT_BOOKING_SOLD_FARE_1ADT_312` | Fares already paid (Flow 1): the fare of `SIM_DIRECT_BOOKING_FARE_1ADT_312`, paid in cash, added with `usedPaymentMethods` (CASH). | The booking, the fare CONFIRMED and its fare fulfilment issued in that one call, keeping `paymentMethods`. | No failed check and no warning: the direct booking checks of fares and the three of a sale already paid at 02, then 06b and 07; no confirmation is sent. |
| `SIM_DIRECT_BOOKING_IDF_RER_1ADT_312` | The network's single ticket for metro, train and RER (`ZETA-PRD-SIM_IDF_METRO_TRAIN_RER-SECOND`): one adult from La Défense (interchange `urn:x_idfm:zdc:71517`) to Châtelet - Les Halles (the RER's, `urn:x_idfm:zdc:474151`, trip 59), at 2.55 EUR, booked without an offer asked first; passenger details updated, fulfilled. | The booking of that ticket, PREBOOKED, at that price, valid from the time asked for 120 minutes, between the two stop places; confirmed as any booking. | No failed check and no warning: the four direct booking checks at 02, then the usual sale. |
| `SIM_DIRECT_BOOKING_IDF_METRO_1ADT_312` | The same ticket from La Défense to Châtelet, the metro's interchange (`urn:x_idfm:zdc:71264`, trip 60): one ticket for metro, train and RER, whatever the line. | The booking of that ticket at 2.55 EUR. | No failed check and no warning. |
| `SIM_DIRECT_BOOKING_IDF_TRAM_1ADT_312` | The single ticket for bus and tram (`ZETA-PRD-SIM_IDF_BUS_TRAM-SECOND`): one adult on the tram T2 from La Défense's tram stop (`urn:x_idfm:zda:462395`) to Porte de Versailles - Parc des Expositions (`urn:x_idfm:zda:473705`, trip 61), at 2.05 EUR. | The booking of that ticket, valid 90 minutes. | No failed check and no warning. |
| `SIM_DIRECT_BOOKING_IDF_AIRPORT_1ADT_312` | The airport ticket (`ZETA-PRD-SIM_IDF_AIRPORT-SECOND`): one adult from La Défense to Aéroport Charles de Gaulle 2 (Terminal 2) (`urn:x_idfm:zdc:73699`, trip 62), at 14.00 EUR. | The booking of that ticket. | No failed check and no warning. |
| `SIM_DIRECT_BOOKING_IDF_DAY_PASS_1ADT_312` | The day pass (`ZETA-PRD-SIM_IDF_DAY_PASS-SECOND`, SEMI_FLEXIBLE): one adult, the five fare zones of the network's authority (`SIM-IDF-ZONE-1` to `-5`, trip 63), two days ahead (`departureDaysFromToday` 2), at 12.30 EUR. | The booking of that pass, valid from the start of that day for 24 hours, in the five zones. | No failed check and no warning. |
| `SIM_DIRECT_BOOKING_IDF_FAMILY_1ADT_2CHD_312` | A family on the ticket of `SIM_DIRECT_BOOKING_IDF_RER_1ADT_312`: an adult (35), a child of 8 and a child of 3 (passenger list 39), one specification for the three at 3.85 EUR (2.55 + 1.30 + 0.00): the retailer prices each passenger by age on the day. | The booking, one admission per passenger at 2.55, 1.30 and 0.00 EUR, naming ADULT, CHILD and YOUNG_CHILD. | No failed check and no warning. |
| `SIM_NHF_DIRECT_BOOKING_IDF_AIRPORT_1ADT_312` | The single ticket for metro, train and RER specified from La Défense to the airport station (trip 62), at 2.55 EUR: not valid there (probe `product`). | `400 DIRECT_BOOKING_NOT_OFFERED`: not valid at an airport station, the airport ticket is. | No failed check and no warning: the refusal passes, and says why. Ends at 02. |
| `SIM_NHF_DIRECT_BOOKING_IDF_MODE_1ADT_312` | The single ticket for bus and tram specified between the RER's stop places of La Défense (`urn:x_idfm:zda:470549`) and Châtelet - Les Halles (`urn:x_idfm:zda:45102`, trip 64), at 2.05 EUR (probe `product`). | `400 DIRECT_BOOKING_NOT_OFFERED`: valid on bus and tram only, and those stop places are asked for train and RER. | No failed check and no warning: the refusal passes, and says why. Ends at 02. |
| `SIM_NHF_DIRECT_BOOKING_IDF_DAY_PASS_AHEAD_1ADT_312` | The day pass specified 10 days ahead (`departureDaysFromToday` 10), at 12.30 EUR (probe `product`). | `400 DIRECT_BOOKING_NOT_OFFERED`: sold at most 6 days ahead. | No failed check and no warning: the refusal passes, and says why. Ends at 02. |
| `SIM_DIRECT_BOOKING_IDF_OLD_PRICE_1ADT_312` | The ticket of `SIM_DIRECT_BOOKING_IDF_RER_1ADT_312` at 2.50 EUR, its price before 1 January 2026, in a pre-booking (`directBookingExpectPriceChange`, #1636): a retailer whose catalogue was not updated. | The booking at 2.55 EUR, with an `OFFER_PART_PRICE_CHANGE` problem pointing at `/offerSpecifications/0/price`; confirmed as any booking. | No failed check and no warning: the two price change checks at 02 (not booked at the price given, the change said), then the usual sale. |
| `SIM_DIRECT_BOOKING_NO_PRICE_1ADT_312` | The single ride of `SIM_DIRECT_BOOKING_ZONE_1ADT_312` specified without a price (#1636): a pre-booking. | The booking at the simulator's price in its own currency (NOK), no price change said; confirmed as any booking. | No failed check and no warning: three direct booking checks at 02 (product, passenger, start of validity) and an INFO line for the price, then the usual sale. |
| `SIM_DIRECT_BOOKING_PRICE_CHANGE_1ADT_312` | The single ride of `SIM_DIRECT_BOOKING_ZONE_1ADT_312` at 4.02 EUR, which is not its price, in a pre-booking (`directBookingExpectPriceChange`, #1636). | The booking at 4.12 EUR, with an `OFFER_PART_PRICE_CHANGE` problem pointing at `/offerSpecifications/0/price`; confirmed as any booking. | No failed check and no warning: the two price change checks at 02, then the usual sale. |
| `SIM_DIRECT_BOOKING_FARE_PRICE_CHANGE_1ADT_312` | The fare of `SIM_DIRECT_BOOKING_FARE_1ADT_312` at 1250.00 NOK, which is not its price, in a pre-booking (`directBookingExpectPriceChange`, #1636); the fare names its own fare delivery. | The booking at 1262.60 NOK, with an `OFFER_PART_PRICE_CHANGE` problem pointing at `/offerSpecifications/0/fareSpecifications/0/price`; then the fare sale. | No failed check and no warning: the two price change checks at 02, then the fare sale (05, 06, 06b, 07). |
| `SIM_NHF_DIRECT_BOOKING_FULFILLMENT_OPTION_1ADT_312` | The single ride of `SIM_DIRECT_BOOKING_ZONE_1ADT_312` asking to be issued on paper (fulfilment list 3: `CIT_PAPER` `RCT2`), which the product does not offer (probe `fulfillmentOption`, #1636). | `400 FULFILLMENT_OPTION_NOT_AVAILABLE`, pointing at `/offerSpecifications/0/requestedFulfillmentOptions/0` and naming the options the product has. | No failed check and no warning: the refusal passes, and says what applies. Ends at 02. |

## gamma — OSDM 3.8.0

### Sale, return and refund

| Scenario | What it tests | What the simulator answers | Expected |
|---|---|---|---|
| `SIM_SALE_SEARCH_1ADT_38` | As `SIM_SALE_SEARCH_1ADT_36`, in 3.8. | As on `alpha`. | No failed check. |
| `SIM_SALE_SEARCH_2ADT_SAVER_38` | As `SIM_SALE_SEARCH_2ADT_SAVER_36`, in 3.8. | The train-bound saver for both passengers. | No failed check. |
| `SIM_RETURN_SEPARATE_1ADT_38` | As `SIM_RETURN_SEPARATE_1ADT_36`, in 3.8. | As on `alpha`. | No failed check; the two merged-PDF warnings. |
| `SIM_RETURN_COMBINED_1ADT_38` | As `SIM_RETURN_COMBINED_1ADT_37`, in 3.8. | As on `beta`. | No failed check; the two merged-PDF warnings. |
| `SIM_REFUND_RETURN_1ADT_38` | As `SIM_REFUND_RETURN_1ADT_36`, in 3.8. | As on `alpha`. | No failed check; the two merged-PDF warnings. |
| `SIM_REFUND_INBOUND_1ADT_38` | As `SIM_REFUND_INBOUND_1ADT_36`, in 3.8. | As on `alpha`. | No failed check; the two merged-PDF warnings. |
| `SIM_REFUND_COMBINED_RETURN_1ADT_38` | As `SIM_REFUND_RETURN_1ADT_38`, on a return sold as one offer (`outboundTripIds`), the only model some providers sell. | One offer covering both directions, one ticket per direction; one refund offer per ticket, each confirmed. | No failed check; the two merged-PDF warnings. |
| `SIM_REFUND_COMBINED_INBOUND_1ADT_38` | As `SIM_REFUND_INBOUND_1ADT_38`, on a return sold as one offer: the inbound ticket alone. | One refund offer for the inbound ticket; the outbound one stays FULFILLED. | No failed check; the two merged-PDF warnings. |
| `SIM_REFUND_DELETE_1ADT_38` | A one-way ticket: refund offer asked for (10), read (11), then withdrawn (15. DEL) instead of confirmed; the booking is read again (16). | The refund offer is `PROPOSED`; `DELETE` answers 204; the booking keeps its fulfilled ticket. (#611) | No failed check. |
| `SIM_REFUND_ONLY_OFFER_1ADT_38` | A one-way ticket: refund offer asked for and read, then neither confirmed nor withdrawn (no `scenarioAction`); the run ends at 12. | The refund offer stays `PROPOSED` until it expires. (#611) | No failed check. |

### Refund by passenger and by leg (#697)

By default gamma gives one ticket per direction holding every passenger, and an admission covers the whole trip, so a refund by passenger or leg cannot be shown there: a scope by `passengerIds` or `bookingPartIds` is refused (`PARTIAL_REFUND_NOT_SUPPORTED`). Real providers divide a booking otherwise, and gamma (profile `ticketing`) sells two trips the same way: from station `0000096` (trip requirement 10, as trip 1) one ticket per passenger; from station `0000095` (trip requirement 11, as trip 4) one admission per passenger and leg, priced by the leg's share of the travel time, and one ticket per leg. On those bookings a refund scoped within the ticket named is offered.

| Scenario | What it tests | What the simulator answers | Expected |
|---|---|---|---|
| `SIM_REFUND_PAX_2ADT_38` | Two adults, then the last passenger refunded alone (`partialRefundByPax`, `last`): the refund names the ticket that holds that passenger, and only that passenger's parts are refunded. | One ticket per passenger; one refund offer for the second, which becomes `REFUNDED`, the first stays `FULFILLED`. | No failed check; the two merged-PDF warnings. |
| `SIM_REFUND_LEG_1ADT_38` | A two-leg trip, then the last leg refunded alone (`partialRefundByLeg`, `last`): `bookingPartIds` names that leg's parts. | One admission and one ticket per leg; the refund offer gives back a third of the price (one hour of three) and the first leg's ticket stays `FULFILLED`. | No failed check; the two merged-PDF warnings. |

### Passenger limits (#699)

gamma sells at most 19 passengers in one offer and one booking; a request for more is refused with 400 `VALIDATION_ERROR`. The limit scenarios use passenger lists 19 (19 adults) and 20 (20 adults). In the catalogue their lists are resized at copy time to the provider's own maximum (Test Framework → Passenger Types).

| Scenario | What it tests | What the simulator answers | Expected |
|---|---|---|---|
| `SIM_SALE_MAX_PASSENGERS_38` | Sale for 19 adults, gamma's maximum, every passenger updated after booking. | One offer, booking and ticket for all 19. | No failed check. |
| `SIM_NHF_TOO_MANY_PASSENGERS_38` | Negative test: 20 adults (`passengerLimitExpectRejection`). POST /offers, or else POST /bookings, must refuse them; the scenario ends at the refusal. | POST /offers answers 400 with a Problem. | No failed check; one warning: the Problem has no `pointers`. |
| `SIM_REFUND_PAX_THIRD_19PAX_38` | 19 adults on the trip sold with one ticket per passenger (trip requirement 10), then the last third of them, 7, refunded (`partialRefundPaxSelection: third`): one RefundSpecification per ticket. | Seven refund offers, each confirmed; those seven tickets `REFUNDED`, the other twelve `FULFILLED`. | No failed check; the two merged-PDF warnings. |

### After-sale refusals (#700)

Negative probes sent from the step's own script (the flow of the scenario does not change). gamma refuses a refund or an exchange of a fulfillment that is not valid any more with 409, and answers a second confirmation with the fulfillments it issued the first time.

| Scenario | What it tests | What the simulator answers | Expected |
|---|---|---|---|
| `SIM_NHF_REFUND_AGAIN_38` | A one-way ticket refunded in full; then, at 14, a refund offer asked again for it (`refundAgainProbe`). | 409 `already refunded`, a Problem. | No failed check; one warning: the Problem has no `pointers`. |
| `SIM_NHF_EXCHANGE_REFUNDED_38` | The same refund; then, at 14, an exchange offer asked for the refunded ticket (`exchangeRefundedProbe`). | 409 `only a valid ticket can be exchanged`, a Problem. | No failed check; one warning: the Problem has no `pointers`. |
| `SIM_NHF_CONFIRM_AGAIN_38` | A sale; at 06, POST /fulfillments sent again without an Idempotency-Key (`confirmAgainProbe`). | 200 with the same fulfillments. | No failed check. |

### Names and an empty passenger list (#703)

| Scenario | What it tests | What the simulator answers | Expected |
|---|---|---|---|
| `SIM_SALE_ACCENTED_NAMES_38` | Two adults with accented (Czech) and long names (passenger list 21), updated after booking to other accented names; 03 and 04 compare every name read back with the one sent. | The names exactly as sent. | No failed check. |
| `SIM_NHF_NO_PASSENGER_38` | Negative test: POST /offers with an empty `anonymousPassengerSpecifications` list (`emptyPassengersExpectRejection`). | 400 `VALIDATION_ERROR`, a Problem. | No failed check; one warning: the Problem has no `pointers`. |

### Departure dates: the sales horizon and the past (#704)

`gamma` sells trips from station `0000094` up to 90 days ahead
(`salesHorizon` in its profile), never in the past. Only that station, so that
the other scenarios and the simulator's tests, which use fixed dates, keep
their answers whatever the day they run. The scenarios set their own date
with `departureDaysFromToday`. Today is counted in UTC on both sides: a
profile may name the zone of its horizon (`salesHorizon.timeZone`, #1625),
and a run counts in the zone its Test Framework declares (`providerTimeZone`).

| Scenario | What it tests | What the simulator answers | Expected |
|---|---|---|---|
| `SIM_SALE_AT_SALES_HORIZON_38` | A sale of a departure 90 days from today, the last day of the horizon. | A normal sale. | No failed check. |
| `SIM_NHF_BEYOND_SALES_HORIZON_38` | Negative test: a departure 91 days from today (`departureExpectRejection`). | 200 with no offer and a Problem `SALES_HORIZON_EXCEEDED`. | No failed check. |
| `SIM_NHF_DEPARTURE_IN_PAST_38` | Negative test: a departure yesterday (`departureExpectRejection`). | 400 `DEPARTURE_IN_PAST`, a Problem. | No failed check; one warning: the Problem has no `pointers`. |

### Prices by age (#705)

`gamma` prices trips from station `0000093` by each passenger's age on the
day of travel (`ageTariffs` in its profile): free up to 5 (`YOUNG_CHILD`),
half price up to 14 (`CHILD`), three quarters up to 25 (`YOUTH`), the full
price from 26 (`ADULT`). Each admission names the type in
`appliedPassengerTypes`. Only that station, so that the other scenarios keep
their prices.

| Scenario | What it tests | What the simulator answers | Expected |
|---|---|---|---|
| `SIM_SALE_AGE_LIMITS_38` | Three passengers whose dates of birth are worked out from the day of travel (passenger list 22): 14 with the birthday tomorrow (`CHILD`), 15 today (`YOUTH`), 26 today (`ADULT`). The chosen offer must apply each expected type. | Each admission priced and typed by age. | No failed check. |
| `SIM_SALE_YOUNG_CHILD_38` | An adult (30) and a child of 3 on the day of travel (passenger list 38, trip 13, #1037); the child must be priced as `YOUNG_CHILD`. | The child's admission typed `YOUNG_CHILD` and free (gamma's band up to 5). | No failed check. |

### Technical cancellation (overrule codes, #596)

`gamma` accepts four overrule codes and refuses any other. A refund with an
accepted code gives everything back, with no fee. The ticket is semi-flexible:
without a code, it would cost a quarter of its price.

| Scenario | What it tests | What the simulator answers | Expected |
|---|---|---|---|
| `SIM_REFUND_OVERRULE_CONNECTION_BROKEN_38` | A refund with overrule code `CONNECTION_BROKEN`: every refund offer has no fee, and together they give back the confirmed price. | One refund offer per ticket, fee 0, the whole price. | No failed check; the two merged-PDF warnings, and two warnings *"Admission part 1 declares refundable=WITH_CONDITION but carries no REFUND afterSalesConditions"*. The simulator does not describe its conditions. |
| `SIM_REFUND_OVERRULE_PAYMENT_FAILURE_38` | As above, with `PAYMENT_FAILURE`. | As above. | As above. |
| `SIM_REFUND_OVERRULE_SALES_STAFF_ERROR_38` | As above, with `SALES_STAFF_ERROR`. | As above. | As above. |
| `SIM_REFUND_OVERRULE_TECHNICAL_FAILURE_38` | As above, with `TECHNICAL_FAILURE`. | As above. | As above. |
| `SIM_REFUND_OVERRULE_REFUSED_38` | Negative test: a refund asked with `STRIKE`, a code gamma does not support, must be refused. The scenario ends at the refund offer request. | `400 OVERRULE_CODE_NOT_SUPPORTED` with a Problem. | No failed check (the refusal is graded); the same four warnings as above. Every provider refuses it since #824 (before, `alpha` accepted any code and this scenario failed there). |
| `SIM_REFUND_COMBINED_OVERRULE_TECHNICAL_FAILURE_38` | As `SIM_REFUND_OVERRULE_TECHNICAL_FAILURE_38`, on a return sold as one offer. | As above. | As `SIM_REFUND_OVERRULE_CONNECTION_BROKEN_38`. |

### Reduction cards (#597)

| Scenario | What it tests | What the simulator answers | Expected |
|---|---|---|---|
| `SIM_SALE_CARD_25_1ADT_38` | A passenger with a 25 % card: the card is sent, the chosen offer names it in `appliedPassengerTypes`, and step `01c` (the same request without cards) shows the offer costs 25 % less, the rate the card declares (`percent`, #889). | The card applied: 25 % off, named on the admission. | No failed check. |
| `SIM_SALE_CARD_50_2ADT_38` | Two adults, one with a 50 % card: only that passenger pays less. | 50 % off that passenger's price only. | No failed check. |
| `SIM_SALE_CARD_STUDENT_1YTH_38` | A young traveller with the student card. | 30 % off. | No failed check. |
| `SIM_SALE_CARD_STUDENT_RETURN_1YTH_38` | The student card on a return sold as one offer, one ticket per direction: the card is applied on the outbound and on the return offer, and kept in the booking. | 30 % off, named on the admissions of both directions. | No failed check; the two merged-PDF warnings. |

### Named products (#598)

| Scenario | What it tests | What the simulator answers | Expected |
|---|---|---|---|
| `SIM_SALE_PRODUCT_TRAIN_BOUND_1ADT_38` | The offer chosen by its product code `SIM_TRAIN_BOUND`; the booking and each ticket hold that product. | One offer per named product; the train-bound saver is booked. | No failed check. |
| `SIM_SALE_PRODUCT_ALL_DAY_1ADT_38` | The product `SIM_ALL_DAY`, which is not the first fully flexible offer: chosen by its code, not by flexibility. | As above. | No failed check. |
| `SIM_SALE_PRODUCT_FLEXI_SAVER_1ADT_38` | The product named by words of its name, "flexi saver". | As above. | No failed check. |
| `SIM_SALE_PRODUCT_ALL_DAY_RETURN_1ADT_38` | The all-day ticket on a return sold as one offer: the product is chosen on the outbound and on the return offer, and every ticket holds it. | The all-day product offered on both, one ticket per direction. | No failed check; the two merged-PDF warnings. |

### Group tariffs (#599)

| Scenario | What it tests | What the simulator answers | Expected |
|---|---|---|---|
| `SIM_GROUP_WEEKEND_2ADT_2CHD_38` | A COLLECTIVE request for the weekend group product, on a Saturday, for two adults and two children. The chosen offer is one admission for the whole group, naming each passenger's type. Step `01d` compares it with the same request in INDIVIDUAL mode: the group must not cost more. | One COLLECTIVE admission priced as two passengers; one ticket for the whole booking. | No failed check. |
| `SIM_GROUP_WEEKEND_RETURN_1ADT_2CHD_38` | The weekend group as a return in one offer (Saturday out, Sunday back), one ticket for both directions. | One offer covering both trips, one COLLECTIVE admission per direction, one ticket. | No failed check. |
| `SIM_GROUP_6ADT_38` | The group product for six adults, second class: the first passenger at full price, the others reduced. | One COLLECTIVE admission, 60 % for the second and each further passenger. | No failed check. |
| `SIM_GROUP_WEEKEND_6PAX_ABSENT_38` | Negative test: six passengers on a Saturday get no weekend group offer (two to five passengers). The scenario ends after the offer. | Individual offers only, and a `COLLECTIVE_OFFER_NOT_AVAILABLE` Problem saying why. | No failed check (the absence is graded). |
| `SIM_GROUP_WEEKEND_3ADT_ABSENT_38` | Negative test: three adults on a Saturday get no weekend group offer (at most two passengers aged 15 or more). | As above. | No failed check. |

### Travel class per leg (#600)

| Scenario | What it tests | What the simulator answers | Expected |
|---|---|---|---|
| `SIM_SALE_CLASS_PER_LEG_1ADT_38` | Trip 4: first class on the InterCity leg, second class on the regional leg, which has no first class. The request asks for both classes, the chosen offer gives each leg its class, and so does the booking. | A second-class admission for the whole trip, plus a first-class upgrade part on the InterCity leg. | No failed check. |
| `SIM_SALE_CLASS_PER_LEG_NOT_OFFERED_1ADT_38` | Trip 4 again, asking first class on the regional leg, which has none (#762). No offer gives each leg its class: the offer step says so in a warning, and the sale goes on with the offer chosen as usual. The booking is held to the classes of that offer. | The same offers as for `SIM_SALE_CLASS_PER_LEG_1ADT_38`: none gives first class on the regional leg. | No failed check; one warning: no offer gives each leg its class. |
| `SIM_SALE_SEAT_PREFERENCE_1ADT_38` | Trip 15: a SuperCity from station 0000092, where gamma's reservations offer seat preferences (#766). The booking asks for a window seat (`placePreferences` `WINDOW`, flow AUTOMATIC_PLACE_SELECTION) in `placeSelections[].accommodations[].placeProperties`. | The reservation part lists the two flows, the preferences (`availablePlacePreferences`) and the same codes in `availablePlaces`; the booked place names `WINDOW`. | No failed check, no warning. |
| `SIM_SALE_SEAT_PREFERENCES_FLOW_2ADT_38` | Trip 15, flow AUTOMATIC_PLACE_SELECTION_PREFERENCES, asking `WINDOW`, `TABLE` and `UPPER_DECK` (#766). GET /availabilities/preferences is asked before the booking. | `UPPER_DECK` is not among the preferences offered; `TABLE` is offered but sold out, so the availability leaves it out; the booked place names `WINDOW`. | No failed check; two warnings: `UPPER_DECK` not listed by the offer, `TABLE` no longer available. Neither is asked. |
| `SIM_SALE_NAMED_PLACE_2ADT_38` | Trip 16: a SuperCity from station 0000091, whose coach gamma shows on the place map (#766). Flow MANUAL_PLACE_SELECTION_WITHOUT_FEE: `POST /availabilities/vehicle-place-map` before the booking, two free seats without fee named in `placeSelections[].places`. | Coach 7: seats 11–30 (11 and 12 taken, 21–24 with a selection fee), compartment C1 (61–64) booked as a whole. The booking gives the seats named, at the offer's price. | No failed check, no warning. |
| `SIM_SALE_NAMED_PLACE_FEE_1ADT_38` | Trip 16, flow MANUAL_PLACE_SELECTION_WITH_FEE: a seat with a selection fee is named. | The booked reservation costs the offer's price plus the fee. | No failed check, no warning. |
| `SIM_SALE_NAMED_COMPARTMENT_2ADT_38` | Trip 16, flow MANUAL_PLACE_SELECTION_WITHOUT_FEE, `namedPlaceKind` `COMPARTMENT`: compartment C1 named in `placeSelections[].compartments`. | The booking gives compartment C1, seats 61–64. | No failed check, no warning. |
| `SIM_SALE_NEARBY_PLACE_2ADT_38` | Trip 16, flow AUTOMATIC_PLACE_SELECTION_NEARBY, `referencePlace` `7/15` (#766): `GET /availabilities/nearby` for place 15 of coach 7 before the booking, which sends it in `placeSelections[].referencePlace`. | The free seats near place 15 are counted; the booking gives the next free seats after it, in coach 7. | No failed check, no warning. |
| `SIM_SALE_NAMED_PLACE_ADD_LATER_2ADT_38` | Trip 17: a EuroCity from station 0000091 (optional reservation, place map), `reservationBookingForm` `ADD_LATER`, flow MANUAL_PLACE_SELECTION_WITHOUT_FEE (#766). Step 09 asks `POST /availabilities/vehicle-place-map` in the BOOKING context, then names two free seats in the offer-parts request. | The map of coach 7 for the booking's reservation; the reservation added gives the seats named, at the offer's price. | No failed check; one warning at 02, as for `SIM_SALE_RESERVATION_ADD_LATER_2ADT_38`: the optional reservation is not in the booking yet. |
| `SIM_SALE_NEARBY_PLACE_ADD_LATER_2ADT_38` | Trip 17, `ADD_LATER`, flow AUTOMATIC_PLACE_SELECTION_NEARBY, `referencePlace` `7/15` (#766). Step 09 asks `GET /availabilities/nearby` in the BOOKING context, then sends the reference place in the offer-parts request. | The free seats near place 15 are counted; the reservation added gives the next free seats after it, in coach 7. | No failed check; one warning at 02, as for `SIM_SALE_RESERVATION_ADD_LATER_2ADT_38`: the optional reservation is not in the booking yet. |
| `SIM_SALE_SEAT_PREFERENCES_ADD_LATER_2ADT_38` | Trip 18: a EuroCity from station 0000092 (optional reservation, seat preferences), `ADD_LATER`, flow AUTOMATIC_PLACE_SELECTION_PREFERENCES asking `WINDOW` (#766). Step 09 asks `GET /availabilities/preferences` in the BOOKING context, then sends the preference in the offer-parts request. | `WINDOW` is available; the reservation added gives a place naming it. | No failed check; one warning at 02, as for `SIM_SALE_RESERVATION_ADD_LATER_2ADT_38`: the optional reservation is not in the booking yet. |
| `SIM_SALE_NEARBY_PLACE_AUTO_2ADT_38` | Trip 16, flow AUTOMATIC_PLACE_SELECTION_NEARBY, `referencePlace` `AUTO` (#776): before the booking, the offers are asked again for the first passenger alone and that passenger is booked with the reservation; the place given is the reference place. `GET /availabilities/nearby` is asked for it, the booking sends it in `placeSelections[].referencePlace`, and the first booking is deleted after the booking is answered. | The first booking gets the first free saloon seat of coach 7; the booking gives the next free seats after it, in coach 7; `DELETE /bookings/{id}` answers 204. | No failed check, no warning. |
| `SIM_SALE_NEARBY_PLACE_AUTO_1ADT_38` | The same for one passenger (#776): the first booking and the scenario's booking are for the same passenger. | As above, one seat. | No failed check, no warning. |
| `SIM_SALE_NEARBY_PLACE_AUTO_ADD_LATER_2ADT_38` | Trip 17, `ADD_LATER`, `referencePlace` `AUTO` (#776): the first booking is made before step 09, for the reservation added after the booking, and deleted once 09 is answered. | As for `SIM_SALE_NEARBY_PLACE_ADD_LATER_2ADT_38`, near the first booking's seat. | No failed check; one warning at 02, as for `SIM_SALE_RESERVATION_ADD_LATER_2ADT_38`: the optional reservation is not in the booking yet. |

### Offer search probes (#780)

Each asks for offers with one option of the offer search criteria alone (`offerSearchProbe` on) and ends after the offer: no offer keeping to the option, or the provider saying it ignored it, fails. Gamma keeps to the travel classes, flexibilities and offer mode asked, gives service class `HIGH` in first class and `STANDARD` in second (`BEST` and `BASIC` are not sold), and sells nothing without an admission. The catalogue makes one such scenario per option value a Test Framework declares, from the first one.

| Scenario | What it tests | What the simulator answers | Expected |
|---|---|---|---|
| `SIM_OFFER_PROBE_TRAVEL_CLASS_FIRST_38` | `travelClasses` `FIRST`. | First-class offers only. | No failed check. |
| `SIM_OFFER_PROBE_SERVICE_CLASS_HIGH_38` | `serviceClassTypes` `HIGH`. | First-class offers, whose service class is `HIGH`. | No failed check. |
| `SIM_OFFER_PROBE_FLEXIBILITY_NON_FLEXIBLE_38` | `flexibilities` `NON_FLEXIBLE`, the flexibility the scenario chooses too. | Non-flexible offers only. | No failed check. |
| `SIM_OFFER_PROBE_OFFER_PARTS_ADMISSION_38` | `requestedOfferParts` `ADMISSION`. | The usual offers: admissions, with their reservation where the train has one. | No failed check. |
| `SIM_OFFER_PROBE_OFFER_MODE_INDIVIDUAL_38` | `offerMode` `INDIVIDUAL`. | Individual offers. | No failed check. |
| `SIM_OFFER_PROBE_COMBINATION_38` | Three options together (#780 part 3): `travelClasses` `FIRST`, `offerMode` `INDIVIDUAL`, `requestedOfferParts` `ADMISSION`; the source of the catalogue's random combinations. | First-class individual offers. | No failed check. |
| `SIM_OFFER_PROBE_PRODUCT_TAG_ADMISSION_POINT2POINT_38` | `productTags` `ADMISSION_POINT2POINT` (#780 PR A). | The usual offers, each product tagged by its type (`productTags`). | No failed check. |
| `SIM_OFFER_PROBE_PRODUCT_SELECTION_TAG_38` | `productSelections` with `productTag` `ADMISSION_POINT2POINT`. | The offers holding a product of that tag: all of them. | No failed check. |
| `SIM_OFFER_PROBE_PRODUCT_SELECTION_CODE_38` | `productSelections` with `productCode` `SIM_ALL_DAY` (#1037). Not on 3.6: OSDM 3.6 has no `productSelections`. | The offers holding that product only. | No failed check. |
| `SIM_TRIP_PROBE_VIA_38` | Trip search probe (#780 PR B): a via, station `0000050`, 15 minutes (trip 20). | One trip in two legs, changing at `0000050` 15 minutes after arriving. | No failed check. |
| `SIM_TRIP_PROBE_TRANSFER_LIMIT_0_38` | `transferLimit` 0 and `numberOfResults` 1 (trip 21). | One direct trip. | No failed check. |
| `SIM_TRIP_PROBE_NOT_VIA_38` | `notVias` station `0000050` (trip 22). | One direct trip, which does not pass it. | No failed check. |
| `SIM_TRIP_PROBE_ARRIVAL_TIME_38` | Trip search by arrival time (#1037): `timeBasis` ARRIVAL, the trip's arrival 12:00 sent as `arrivalTime` (trip 35). | One direct trip arriving at 12:00. | No failed check: "Trip search: the trips arrive by the time asked" at 01. |
| `SIM_OFFER_PROBE_NOT_DECLARED_38` | Undeclared option probe (#780 PR C): `serviceClassTypes` `BEST`, `offerOptionExpectRejection` on. | No offer: gamma sells no BEST class. | No failed check. |
| `SIM_OFFER_OPTION_DISCOVERY_38` | Offer request options (#227), `offerOptionDiscovery` on, trip 34 from station `0000078`: the request with the mandatory parameters only, then each optional parameter alone, three combinations and all of them (30 requests). | Offers to the mandatory request. From `0000078` every provider ignores `flexibilities` silently, ignores `residency` and says so, answers 501 to `prmNeeds`, 500 to `embed`, no offer to a `transportable` (said) and to `tripResponseParameters` (not said), and refuses an unknown promotion code (400); a made-up corporate code is taken without a word. | No failed check; one WARNING naming `offerSearchCriteria.flexibilities`, `corporateCodes` and `tripResponseParameters` (taken without a word). Through OSCAR, with a reference that declares the flexibilities, one more WARNING: the declared flexibility answered in another flexibility (#1035), never a failure. |
| `SIM_NONTRIP_OFFER_OPTION_DISCOVERY_PLACES_38` | Offer request options without a trip (#1437), `offerOptionDiscovery` on, trip 54 between stations `0000046` (Optionville) and `0000040`: the request with the passengers and the two stop places only (no `validFrom`), then each optional parameter alone (`nonTripSearchCriteria.validFrom` among them), combinations and all of them. The options of a trip are not tested. | Offers to the mandatory request. From `0000046` (`requestOptions.nonTripFrom`) every provider answers as from `0000078` for a trip: `flexibilities` ignored silently, `residency` ignored and said, 501 to `prmNeeds`, 500 to `embed`, no offer to a `transportable` (said), an unknown promotion code refused (400); a made-up corporate code taken without a word. | No failed check; one WARNING naming `offerSearchCriteria.flexibilities` and `corporateCodes` (taken without a word). |
| `SIM_NONTRIP_OFFER_OPTION_DISCOVERY_ZONES_38` | As the one above, by zone (#1437): trip 55 in zone `SIM-OPTIONS` (Optionville), the request with the passengers and the zone only. | As above, in zone `SIM-OPTIONS` (`requestOptions.nonTripZone`). | No failed check; one WARNING naming `offerSearchCriteria.flexibilities` and `corporateCodes` (taken without a word). |

### Currencies (#781)

Gamma sells in its own currency, CZK, and in EUR (profile `otherCurrencies`, at a 24th of the CZK price). Without a currency asked, it answers in CZK. A sale keeps its currency through the booking, the refund and the exchange. A currency it does not sell is refused with `400 CURRENCY_NOT_SUPPORTED`. Since #824 alpha and beta do the same with a second currency each: alpha sells EUR and CHF, beta CHF and EUR; on both a CHF price is 1.25 times the EUR one.

| Scenario | What it tests | What the simulator answers | Expected |
|---|---|---|---|
| `SIM_CURRENCY_EUR_REFUND_RETURN_1ADT_38` | A return asked in EUR, booked, confirmed and refunded in full. | Offers, booking and refund offers in EUR. | No failed check. |
| `SIM_CURRENCY_EUR_EXCHANGE_1ADT_38` | A one-way ticket asked in EUR and exchanged; the exchange request carries the sale's criteria, EUR included. | Offers, booking and exchange offers in EUR. | No failed check. |
| `SIM_CURRENCY_DEFAULT_1ADT_38` | No currency asked; the scenario expects the default, CZK (`expectedCurrency`). | Offers in CZK. | No failed check. |
| `SIM_NHF_CURRENCY_NOT_SOLD_38` | Negative test: offers asked in USD (`currencyExpectRejection`). | `400 CURRENCY_NOT_SUPPORTED`, a Problem. | No failed check; the scenario ends after the offer. |

### Seat reservations (#601)

On trip 5, the SuperCity reservation is mandatory and the EuroCity one is
optional. Each is one reservation for all the passengers, on one leg.

| Scenario | What it tests | What the simulator answers | Expected |
|---|---|---|---|
| `SIM_SALE_RESERVATION_MANDATORY_2ADT_38` | The mandatory reservation is read from the admission's relation (`minGroupItemsToBeBooked` 1) and booked without being asked. The booking holds it, with its coach and seats. | The mandatory reservation booked, with a coach and one seat per passenger. | No failed check; three warnings *"No booked reservation found for offer reservation[1] … it may be an optional part that was not selected"*, one at each read of the booking (02, 05, 07): the optional EuroCity one, which this scenario does not book. |
| `SIM_SALE_RESERVATION_SELECTION_2ADT_38` | The optional reservation booked too, by `optionalReservationSelections`. | Both reservations booked. | No failed check. |
| `SIM_SALE_RESERVATION_PLACE_SELECTION_2ADT_38` | The reservations booked by `placeSelections` naming the trip and the leg. | Both booked; a place selection naming the wrong leg would be refused. | No failed check. |
| `SIM_SALE_RESERVATION_ADD_LATER_2ADT_38` | The optional reservation added after the booking, by `POST …/booked-offers/{id}/offer-parts` (step 09). | The mandatory one at booking, the optional one added to the pre-booked booking. | No failed check; one warning *"No booked reservation found for offer reservation[1]"*. It comes from the booking step (02), before step 09 adds the reservation; step 09 then checks that it was added. |

### Offers by trip id (#602) and the train filter (#722)

`POST /trips-collection` answers four departures for trip 1 (07:30, 08:00,
09:00, 10:00), each with a train of its own.

| Scenario | What it tests | What the simulator answers | Expected |
|---|---|---|---|
| `SIM_SALE_BY_TRIP_ID_1ADT_38` | Step 01 asks the trips first and takes the first leaving at the time asked or later (08:00, not the 07:30 listed first). It then asks the offers with `tripIds`, and every offer must cover that trip. | The four departures; offers for the trip named. | No failed check. |
| `SIM_SALE_BY_TRIP_ID_TRAIN_1ADT_38` | Trip 6 names train 1854, the 09:00 departure and the third trip of the answer: the trip of that train is taken. | As above; the booking is on the 09:00 train. | No failed check. |
| `SIM_SALE_BY_TRIP_ID_UNKNOWN_38` | Negative test: `POST /offers` names a trip id the provider never gave and must be refused. The scenario ends there. | `400 VALIDATION_ERROR` with a Problem naming `tripIds`. | No failed check (the refusal is graded). |
| `SIM_SALE_SEARCH_TRAIN_FILTER_1ADT_38` | Trip 14 turns the train filter on (Trip Search Criteria, #722): `POST /offers` carries train 4711 in `parameters.dataFilter.vehicleFilter`, and the answer must hold a trip of that train. Every other search goes by place and time only. | One trip, of train 4711. | No failed check. |

### Fulfilment documents and refund receipt (#603)

| Scenario | What it tests | What the simulator answers | Expected |
|---|---|---|---|
| `SIM_SALE_DOCUMENTS_RETURN_1ADT_38` | A return whose offers ask for `PDF_A4` and `RETAILER_APP`. The booking delivers both media; each document's format fits its medium and its content is that format; there is one PNG per ticket. Step 06b reads each ticket with `GET /fulfillments/{id}`. | In the 3.8 shape: one PDF for the whole booking and one PNG per ticket, in the booking's `fulfillmentDocuments`, each ticket naming its documents in `fulfillmentDocumentRefs`. `GET /fulfillments/{id}` gives the ticket and its two documents, with a `DOCUMENT_COVERS_MORE_FULFILLMENTS` Problem for the merged PDF. | No failed check; the two merged-PDF warnings. |
| `SIM_REFUND_RECEIPT_RETURN_1ADT_38` | The same booking, refunded in full. The scenario waits for the refund receipt (`refundReceiptMaxWaitMinutes` 2): step 14b reads the booking every 15 seconds until a document of type INFORMATION appears. | The receipt (`PDF_A4`, type INFORMATION) appears in the booking 30 seconds after the refund, and only in `GET /bookings/{id}`. | No failed check; the receipt found after about 30 s; the two merged-PDF warnings. If the receipt does not come within the 2 minutes, the receipt check fails. |
| `SIM_REFUND_COMBINED_RECEIPT_1ADT_38` | As above, on a return sold as one offer. | As above. | As above. |

### Idempotency-Key (#604)

| Scenario | What it tests | What the simulator answers | Expected |
|---|---|---|---|
| `SIM_SALE_IDEMPOTENCY_1ADT_38` | `POST /bookings` and `POST /bookings/{id}/fulfillments` carry an `Idempotency-Key`. Steps 02 and 06 send each again with the same key: the same booking, or the same fulfillments, must come back. Step 02 also sends the booking with another key, which must give a new booking. | gamma (profile `idempotency`) keeps each answer per client and key, as it was when first given, and gives it again. The same key with another body is `409 IDEMPOTENCY_KEY_REUSED`. A booking made with a new key is left pre-booked. | No failed check. |

### Exchange (#611)

| Scenario | What it tests | What the simulator answers | Expected |
|---|---|---|---|
| `SIM_EXCHANGE_1ADT_38` | The `04-Exchange` folder end to end on a one-way ticket: exchange offers for the same journey (10), one taken (11), read (12), the booking during the exchange (13), the exchange confirmed (14), the booking after it (15). | gamma (profile `exchange`) gives one exchange offer per offer of the request, priced against the ticket given up: `exchangeFee` by its exchangeability (none when fully flexible), `amountToBePaid` = new price + fee − price given up (else `refundableAmount`). The operation is `PREBOOKED` and the parts `EXCHANGE_ONGOING`; `POST /fulfillments` confirms it: the old part and fulfillment `EXCHANGED`, a new booked offer and fulfillment `FULFILLED`. | No failed check. |
| `SIM_EXCHANGE_DELETE_1ADT_38` | The same exchange, withdrawn before its confirmation (`scenarioAction` DELETE: 16. DEL, then 17). | `DELETE` of the pre-booked operation answers 204 and the parts go back to `FULFILLED`. A confirmed exchange cannot be withdrawn (409). | No failed check. |
| `SIM_EXCHANGE_OTHER_ROUTE_1ADT_38` | The one-way ticket from 0000001 to 0000002 exchanged for another route (#959): `exchange.tripRequirementId` 2, station 0000003 to 0000001, on the sale's day. | The exchange offers are built from the trip asked and the answer names their `trips`; once confirmed, the booking holds the new trip and its booked offer covers it. | No failed check: "The exchange offers cover the trip asked" at 10, "The booked offer of the exchange covers the trip asked" at 15. |
| `SIM_EXCHANGE_OTHER_DAY_1ADT_38` | The same route exchanged for the next day at 12:00 in first class (#959): `exchange.dateOffsetDays` 1, `time` "12:00", `offerSearchCriteria.travelClasses` FIRST, sent over the sale's criteria. | Offers for that day and time, first class only. | No failed check: the same two trip checks as above. |
| `SIM_EXCHANGE_OVERRULE_TECHNICAL_FAILURE_1ADT_38` | A technical exchange (#1037): a semi-flexible one-way ticket exchanged with overrule code `TECHNICAL_FAILURE`. | Exchange offers with `exchangeFee` 0 (without the code, a quarter of the price) and `appliedOverruleCode` TECHNICAL_FAILURE. | No failed check: "Exchange offer[n] asked with overrule code TECHNICAL_FAILURE has no exchange fee (technical exchange)" at 10, 11 and 12. |

### Expiry probes (#611)

These eight are negative probes: each waits until a deadline has passed and expects the next request to be refused. The first five use the trip from station `0000099`, where gamma (profile `shortDeadlines`) makes offers, the booking, refund offers and exchange offers expire after 60 seconds instead of 30 minutes; each scenario waits at most 3 minutes. A run takes a little over a minute each. The last three (#1626) use the trips from stations `0000071` and `0000072`, where gamma (profile `clockSkews`) is on a clock of its own, 90 s behind and 150 s ahead of the real time, for everything made from them (times, deadlines and the expiry they enforce) and in the `Date` header of every answer about them. The collection reads the provider's clock from each answer (one INFO line, a WARNING on OSCAR beyond the 120 s of tolerance) and waits by it.

| Scenario | What it tests | What the simulator answers | Expected |
|---|---|---|---|
| `SIM_NHF_EXPIRED_OFFER_38` | `expiredOfferTest`: step 02 waits until past the chosen offer's `preBookableUntil`, then books it. | `409 OFFER_EXPIRED`, a Problem. | No failed check: the refusal (4xx) and its Problem body are graded as passing. The scenario ends there. |
| `SIM_NHF_EXPIRED_BOOKING_38` | `expiredBookingTest`: step 06 waits until past the booking's confirmation time limit, then confirms it; 07 reads the booking. | `409 BOOKING_EXPIRED`; the booking read afterwards has its parts `RELEASED`. | No failed check. |
| `SIM_NHF_EXPIRED_REFUND_OFFER_38` | `expiredRefundOfferTest`: a one-way ticket, refund offer asked for; step 13 waits until past its `validUntil`, then confirms it. | `409`, "the refund offer has expired". | No failed check. |
| `SIM_NHF_EXPIRED_CHAIN_SEATMAP_38` | `expiredBookingTest` then `expiredRefundOfferTest` in one scenario (#652): each sub-run sells again, and seat selection is asked for on an offer that has no reservation part. | As the two scenarios above, in turn. | No failed check: two sales, the booking refused at 06, the refund offer refused at 13. Before #652 the run went from 01 straight to `10. POST Refund Offers` with no booking (404). One warning per sale (#766): the offer chosen has no reservation part, so the place choice is not tested. |
| `SIM_NHF_EXPIRED_EXCHANGE_OFFER_38` | `expiredExchangeOfferTest`: a one-way ticket, exchange offers asked for; step 11 waits until past the first one's `preBookableUntil`, then takes it. | `409 OFFER_EXPIRED`. | No failed check. |
| `SIM_NHF_EXPIRED_OFFER_CLOCK_BEHIND_38` | As `SIM_NHF_EXPIRED_OFFER_38`, on a provider whose clock is 90 s behind: the offer's `preBookableUntil` is already past on OSCAR's clock. Step 02 waits by the provider's clock, read from its `Date` header (about 75 s). | `409 OFFER_EXPIRED`; every answer dated 90 s behind. | No failed check. One INFO line, *Provider's clock: 1 min 30 s behind*. Before #1626 the check of `preBookableUntil` failed at 01, the booking went 75 s early and was accepted (a failed check). |
| `SIM_NHF_EXPIRED_BOOKING_CLOCK_BEHIND_38` | As `SIM_NHF_EXPIRED_BOOKING_38`, on the same provider clock: the confirmation time limit is already past on OSCAR's clock at 02. | `409 BOOKING_EXPIRED`; the booking read afterwards has its parts `RELEASED`. | No failed check. The same INFO line. Before #1626 five checks failed: the deadlines "in the future" at 01, 02 and 05, the confirmation accepted at 06 (it went early), the parts not released at 07. |
| `SIM_NHF_EXPIRED_OFFER_CLOCK_AHEAD_38` | As `SIM_NHF_EXPIRED_OFFER_38`, on a provider whose clock is 150 s ahead: the deadline is 3 min 30 s away on OSCAR's clock, more than the 3 minutes of wait. By the provider's clock step 02 waits about 75 s. | `409 OFFER_EXPIRED`; every answer dated 150 s ahead. | No failed check. *Provider's clock: 2 min 30 s ahead*: an INFO line in a standalone run, a WARNING on OSCAR (beyond the 120 s of tolerance). Before #1626 the probe was skipped (the wait exceeded the scenario's budget), and the fulfilments' `createdOn` failed "at or before now" at 06 and 07. |

### Response variants (#611)

A variant is chosen by a passenger's last name at booking time: `Simvariant-<name>` (passenger lists 11 to 18). It holds for the life of the booking. Every provider (profile `variants`).

| Scenario | What it tests | What the simulator answers | Expected |
|---|---|---|---|
| `SIM_VARIANT_PER_PASSENGER_2ADT_38` | A sale for two passengers with variant `per-passenger`. | One fulfillment per passenger, and one PDF for the booking. | No failed check; the two merged-PDF warnings. |
| `SIM_VARIANT_PER_PASSENGER_REFUND_PAX_2ADT_38` | The same booking, then the last passenger refunded alone (`partialRefundByPax`, `last`). The refund must name the fulfillment that holds that passenger (#610). | With this variant, a refund scoped by `passengerIds` or `bookingPartIds` within one fulfillment is offered; it refunds those parts, and the fulfillment is `REFUNDED` once all its parts are. | No failed check; the two merged-PDF warnings. The log shows "Partial refund resolved: fulfillmentId=…" naming the second fulfillment. |
| `SIM_VARIANT_REORDERED_2ADT_38` | Variant `reordered`: booked parts and passengers in the reverse order of the offer (#550). | The admissions of each booked offer and the booking's passengers reversed. | No failed check; three WARNINGs that the passengers were re-aligned by externalRef. |
| `SIM_VARIANT_MINIMAL_2ADT_38` | Variant `minimal`: optional members left out. | No `bookingCode`, no `summary` on the booked offers and parts. | No failed check. |
| `SIM_VARIANT_MAIN_PASSENGER_2ADT_38` | Variants `main-passenger-only` and `main-names-only` (passenger list 18), as with some providers: the scenario updates the main passenger only (`passengerUpdateScope` `MAIN`) and reads both back. | A PATCH of another passenger than the first is `400 BOOKING_PASSENGER_PROPERTY_NOT_MODIFIABLE`; only the main passenger's names are kept, no date of birth and no contact. | No failed check; eleven warnings "… not returned by the provider": date of birth, phone and email of the main passenger (each at 03 and at 04), and first name, last name, date of birth, phone and email of the other. Without `passengerUpdateScope` `MAIN`, the PATCH of the second passenger fails, as it would on such a provider. |
| `SIM_VARIANT_IGNORES_PREFERENCES_1ADT_38` | Variant `ignores-place-preferences` (passenger list 23) on trip 15, asking a window seat (#766). | The booking gives the seat without the preference asked. | No failed check; one warning at 07: the reservation does not give the seat preference asked. |
| `SIM_VARIANT_IGNORES_REFERENCE_1ADT_38` | Variant `ignores-reference-place` (passenger list 25) on trip 16, near place `7/15` (#766). | The booking gives the seat in coach 8, not near the reference place. | No failed check; one warning at 07: the reservation is not in the reference place's coach. |
| `SIM_VARIANT_REFUSES_BARE_PLACE_SELECTION_1ADT_38` | Variant `refuses-bare-place-selection` (passenger list 26) on trip 5, the SuperCity with a mandatory reservation, with `mandatoryReservationForm` NONE (#793): the mandatory reservation is named nowhere in the booking request. | The variant refuses a placeSelection asking nothing; the booking, which names none, holds the mandatory reservation. | No failed check; the warnings of `SIM_SALE_RESERVATION_MANDATORY_2ADT_38` about the optional EuroCity reservation, which this scenario does not book. |
| `SIM_VARIANT_ONE_FULFILLMENT_PER_REFUND_1ADT_38` | Variant `one-fulfillment-per-refund-request` (passenger list 27) on the full refund of a return sold as one offer, one ticket per direction (#883). | The variant refuses the refund offer request naming both tickets with 501 `VALUE_NOT_SUPPORTED` and answers one refund offer to a request naming one ticket. | No failed check; the two merged-PDF warnings of `SIM_REFUND_COMBINED_RETURN_1ADT_38`, and one at step 10: the provider refuses a list of fulfillments, so the refund offers are asked one ticket at a time (two more checks, one per request). |
| `SIM_VARIANT_BOOKING_WITHOUT_FULFILLMENTS_REFUND_1ADT_38` | Variant `booking-without-fulfillments` (passenger list 40) on a one-way full refund for one adult (#1045): the form a real provider gave. | `GET /bookings/{id}` answers `"fulfillments": []` once confirmed; `POST /fulfillments`, `GET /fulfillments/{id}` and the refund know them. | No failed check; a WARNING at 07 (the booking does not list the fulfilments the confirmation gave) and one at 12 and 14 (the booking no longer lists the fulfilments seen before). The refund names the confirmation's fulfilment, and the booked parts are REFUNDED. |
| `SIM_VARIANT_BOOKING_WITHOUT_FULFILLMENTS_FARE_REFUND_1ADT_38` | The same variant on the refund of fares asked by search (`SIM_FARE_REFUND_SRCH_1ADT_38`), as a real provider answered its fare run (#1045). | As above, for the fare fulfilment. | No failed check; the same two WARNINGs. F5 reads the confirmation's fulfilment, the refund names it, and the fare is REFUNDED (R5). |
| `SIM_VARIANT_BOOKING_WITHOUT_FULFILLMENTS_EXCHANGE_1ADT_38` | The same variant on the exchange of a one-way ticket (`SIM_EXCHANGE_1ADT_38`, #1298). | As above; the exchange's confirmation gives the new fulfilment and the exchanged one, which the booking does not list either. | No failed check; a WARNING at 07 (the booking does not list the fulfilments the confirmation gave) and one at 13 and 15 (the booking no longer lists the fulfilments seen before). The exchange names the confirmation's fulfilment. |
| `SIM_VARIANT_BOOKING_WITHOUT_TRIP_1ADT_38` | Variant `booking-without-trip` (passenger list 41) on the sale of a searched trip for one adult (#1299), as some real providers answer. | `POST /bookings` and `GET /bookings/{id}` answer without `trips` and without any trip coverage (booked offers, parts, fulfillments); the stored booking keeps them, so the confirmation and after-sales work as usual. | No failed check; a WARNING at 02, 05 and 07 (the booking names no trip, though the offer booked covers one). |
| `SIM_VARIANT_BOOKING_PRICE_CHANGE_1ADT_38` | Variant `booking-price-change` (passenger list 42) on the sale of a searched trip for one adult (#1300): a price changed at pre-booking, which OSDM allows when it is said. | `POST /bookings` books each admission 1.00 dearer than offered, `provisionalPrice` with them, and says `urn:uic:problem:OFFER_PART_PRICE_CHANGE` in `problems`; the reads keep the new prices; the offer stored is unchanged. | No failed check; a WARNING at 02, 05 and 07 (the admission is not booked as offered: the price changed, as the provider said). The price check of the parts passes because the change is said. |

### Fares (#903)

Fare offers for a requested section (fares phase 1a). The trip is trip 24, a specification of the whole trip (InterCity 0000001 to 0000004, regional 0000004 to 0000002), sent with `isPartOfInternationalTrip: true` and `requestedOfferParts` `FARE_ADMISSION`. The section starts at the border station 0000004. Asked for fares with a section, gamma (`fares` in its profile) answers one fare offer per cluster (FULL_FLEX, SEMI_FLEX, NON_FLEX, model CLUSTERING), each with one fare per passenger. Only fare parts are asked, so no product offer comes with them (#1046, OSDM `requestedOfferParts`); a request asking for product parts too gets both. Since #1048 each fare is laid from a template made from DB's 2024 fares (#1047): 0000004 is a border point of every provider (`fares.borderPoints`), so the section is priced on a template from a border point to a station, with both connection points, a route of stations and station sets, the TCOs involved and an accounting identifier; the clusters cost 100 %, 80 % and 60 % of the template's price. Each wrong variant of the offers is chosen by the station its section starts at (`fares.variants`), since offers are anonymous. Since #906 the fare offer chosen is booked and confirmed when no FAIL-level check of the offer step failed (02, 05, 06, 06b, 07, with the fare checks B1–B6 and F1–F6 of `fareBooking.js`): gamma books its fares (`BookedOffer.fares`, PREBOOKED, then FULFILLED) and confirms them with one fulfilment of fares only, holding `id`, `status`, `bookingRef`, `createdOn` and `bookingParts`. A REFUND scenario then goes on to the refund (#907, below); any other ends after 07. The wrong variants of the fulfilment are chosen by a passenger's last name, as the others (#611).

| Scenario | What it tests | What the simulator answers | Expected |
|---|---|---|---|
| `SIM_FARE_SPEC_1ADT_38` | Fares for one adult on a trip specification with a requested section; the semi-flexible fare offer is chosen (`desiredFareCluster`). | Three fare offers, and no product offer (only fare parts are asked, #1046); each fare has its regional constraint (both connection points, the border point named by gamma's code, a route of stations and station sets), validity, after-sales conditions, TCOs and covered section. | No failed check and no fare warning; the fare offer chosen is booked and confirmed (the checks of 02, 05, 06, 06b and 07 pass). |
| `SIM_FARE_SPEC_FREE_CHILD_38` | The same for an adult and a child aged 3 on the day of travel (passenger list 29). | The child's fare is priced 0. | No failed check: every passenger has a fare, the free one included; both fares are booked and confirmed. |
| `SIM_FARE_SRCH_1ADT_38` | Fares asked with search criteria (#904): a search from 0000001 to 0000002, the section the whole trip; the non-flexible fare offer is chosen. | The same fare offers, for the trip the search gives. | No failed check and no fare warning; the fare is booked and confirmed. |
| `SIM_FARE_TRIPIDS_1ADT_38` | Fares asked by trip id (#904): `POST /trips-collection`, then the offers for the trip chosen, by its id, with the section. | The same fare offers, valid on that trip's day. | No failed check and no fare warning; the trip id checks pass; the fare is booked and confirmed. |
| `SIM_WRONG_FARE_PASSENGER_WITHOUT_FARE_38` | Two adults; section from station 0000080. Deliberately wrong. | The second passenger has no fare. | Check O7 fails at 01. |
| `SIM_WRONG_FARE_UNKNOWN_CLUSTER_38` | Section from station 0000081. Deliberately wrong. | Reference cluster `GOLD`. | A WARNING of check O10 at 01; no failed check: only warnings, so the fare is booked and confirmed. |
| `SIM_WRONG_FARE_WIDER_CLUSTERS_38` | Section from station 0000082. Deliberately wrong. | Every fare allows all five clusters. | A WARNING of check O11 at 01; no failed check: only warnings, so the fare is booked and confirmed. |
| `SIM_WRONG_FARE_SECTION_GAP_38` | Section from station 0000083. Deliberately wrong. | The fares stop at station 0000079, short of the section's end. | Check O8 (gap) fails at 01. |
| `SIM_WRONG_FARE_OVERLAP_38` | Section from station 0000084. Deliberately wrong. | Two fares per passenger, the second over the start of the section again. | Fails check O8 (overlap) at 01 (#1055: a part covered twice is paid twice); the fare is not booked. |
| `SIM_WRONG_FARE_FULFILLMENT_DOCUMENT_38` | The fare sale of `SIM_FARE_SPEC_1ADT_38`, booked by a passenger named `Simvariant-Fare-Fulfillment-Document` (passenger list 30). Deliberately wrong (#906). | The fare fulfilment carries a PDF ticket (`fulfillmentDocumentRefs`, `fulfillmentDocuments`). | WARNINGs of check F2 at 06, 06b and 07; no failed check. |
| `SIM_WRONG_FARE_NOT_IN_FULFILLMENT_38` | The fare sale of trip 24 for two adults, the first named `Simvariant-Fare-Not-In-Fulfillment` (passenger list 31). Deliberately wrong (#906). | The fare fulfilment names the fares in `bookingParts` but leaves the second fare out. | Check F5 fails at 07. |
| `SIM_WRONG_FARE_UNREQUESTED_38` | `ADMISSION` asked, section from station 0000085. Deliberately wrong. | Fare offers added to the product offers. | Check O14 fails at 01; the sale goes on with the product offers. |

**Negative fare requests (#905).** Each of these sets `expectFares: false`: the answer must hold no fare. OSDM gives fares only when the offer part type list asks for them (N1); what a provider answers to a fare request without a section, on a domestic trip, is the Test Manager's expectation, not an OSDM rule (#242 D4). A scenario that expects no fare ends after the offer step, unless it books a product (`bookMode` PRODUCT). The case of a section equal to the whole trip (#244 case 2) waits for OTST's answer (#242 D5).

| Scenario | What it tests | What the simulator answers | Expected |
|---|---|---|---|
| `SIM_NHF_FARE_UNASKED_38` | N1: trip 24 with the section from 0000004, `ADMISSION` asked only. | Product offers only. | Check O14 passes; no failed check; the scenario ends at 01. |
| `SIM_NHF_FARE_NO_SECTION_SRCH_38` | N2 and #207: a domestic search from 0000001 to 0000002, `ADMISSION` and `FARE_ADMISSION` asked, no section; `bookMode` PRODUCT. | Product offers only. | Check N passes; the sale goes on with a product offer, booked and fulfilled; no failed check. |
| `SIM_NHF_FARE_NO_SECTION_SPEC_38` | N2: trip 24 sent as domestic (`isPartOfInternationalTrip: false`), `FARE_ADMISSION` asked, no section. | No offer: only fare parts are asked (no product, #1046), and no fare is given without a section. One `OFFER_NO_RESULTS` warning says so. | Check N passes; no failed check; the scenario ends at 01. |
| `SIM_NHF_FARE_EMPTY_SECTIONS_38` | N4: trip 24, `FARE_ADMISSION` asked, `requestedSections` sent as an empty list. | As above: an empty list names no section. | Check N passes; no failed check; the scenario ends at 01. |
| `SIM_NHF_FARE_EMPTY_SECTIONS_SRCH_38` | N4 by search criteria (#244 case 3): a search from 0000001 to 0000002, `FARE_ADMISSION` asked, `requestedSections` sent as an empty list. | No offer, and the `OFFER_NO_RESULTS` warning: an empty list names no section. | Check N passes; no failed check; the scenario ends at 01. |
| `SIM_NHF_FARE_NO_SECTION_TRIPIDS_38` | N2 by trip id (#246 case 1): `POST /trips-collection` from 0000001 to 0000002 (a domestic trip), then the offers for the trip chosen, by its id, `FARE_ADMISSION` asked, no section. | No offer, and the `OFFER_NO_RESULTS` warning. | The trip id checks and check N pass; no failed check; the scenario ends at 01. |
| `SIM_NHF_FARE_EMPTY_SECTIONS_TRIPIDS_38` | N4 by trip id (#246 case 3): the same, `requestedSections` sent as an empty list. | No offer, and the `OFFER_NO_RESULTS` warning. | The trip id checks and check N pass; no failed check; the scenario ends at 01. |
| `SIM_WRONG_FARE_WITHOUT_SECTION_38` | `FARE_ADMISSION` asked without a section on trip 31, from station 0000086 (`fares.variants.faresWithoutSection`). Deliberately wrong. | Fare offers for the whole trip all the same. | Check N fails at 01; the scenario ends there. |

**Refund of a fare (#907).** A fare REFUND scenario goes from 07 to the refund steps (10, 11, 12, 13, 14) and refunds the fare fulfilment in full; the fare checks R1–R4 of `fareRefund.js` run at 10, and at 14 the fare and its fulfilment must be REFUNDED (R5). Gamma refunds a fare by its own after-sales conditions: the fee of its REFUND condition valid at the time. A section from station 0000087 (`fares.variants.combiningFares`) gets fares combined by COMBINING, whose fee depends on the date (a tenth of the price until noon UTC the day before travel, half of it after); the other fares are combined by CLUSTERING, with `isProviderFee: true`. For those, a fee OSCAR states in `RefundSpecification.refundFee` (scenario field `fareRefundFee`) is the fee gamma takes; the request carries one specification per fare fulfilment, holding its `fulfillmentId` and the fee, the provisional form of #242 D6. `refundFee` exists from OSDM 3.8, so the two scenarios that state a fee have no 3.6 or 3.7 copy.

| Scenario | What it tests | What the simulator answers | Expected |
|---|---|---|---|
| `SIM_FARE_REFUND_1ADT_38` | The fare sale of `SIM_FARE_SPEC_1ADT_38` (semi-flexible CLUSTERING fare), refunded in full; no fee stated. | One refund offer for the fare fulfilment, a quarter of the fare's price kept (its own conditions); after the confirmation the fare and its fulfilment are REFUNDED. | No failed check and no fare warning (R1, R2 at 10; R4 is an INFO line: no fee stated); R5 passes at 14. |
| `SIM_FARE_REFUND_SRCH_1ADT_38` | The refund of `SIM_FARE_REFUND_1ADT_38` with the fares asked by search criteria (trip 1, from 0000001 to 0000002, the section the whole trip) (#1045). | The same refund offer, a quarter of the fare's price kept; after the confirmation the fare and its fulfilment are REFUNDED. | No failed check and no fare warning; R5 passes at 14. |
| `SIM_FARE_REFUND_TRIPIDS_1ADT_38` | The refund of `SIM_FARE_REFUND_1ADT_38` with the fares asked by trip id (`POST /trips-collection`, then the offers for the trip chosen, by its id) (#1045). | The same refund offer, a quarter of the fare's price kept; after the confirmation the fare and its fulfilment are REFUNDED. | No failed check and no fare warning; the trip id checks pass; R5 passes at 14. |
| `SIM_FARE_REFUND_FEE_1ADT_38` | A fully flexible CLUSTERING fare refunded with a fee of 250 cents stated by OSCAR. | The refund offer keeps the 250 stated. | No failed check: R4 passes at 10. |
| `SIM_FARE_REFUND_COMBINING_1ADT_38` | Fares combined by COMBINING (trip 32, section from station 0000087), refunded in full. | The fee of the fare's REFUND window valid at the time. | No failed check and no fare warning: R3 passes at 10. |
| `SIM_WRONG_FARE_COMBINING_FEE_38` | The refund of `SIM_FARE_REFUND_COMBINING_1ADT_38`, booked by a passenger named `Simvariant-Fare-Wrong-Combining-Fee` (passenger list 32). Deliberately wrong. | The fee of the fare's other REFUND window. | Fails check R3 at 10 (#1055); the refund goes on. |
| `SIM_WRONG_FARE_IGNORES_REFUND_FEE_38` | The refund of `SIM_FARE_REFUND_FEE_1ADT_38`, booked by a passenger named `Simvariant-Fare-Ignores-Refund-Fee` (passenger list 33). Deliberately wrong. | The fee stated is ignored: the fare's own conditions keep nothing. | Check R4 fails at 10. |

**Fare reservations (#255).** `FARE_RESERVATION` in the requested offer parts asks for fare reservations: from OSDM 3.8 a reservation part marked `distributionMode: FARE_MODE` (osdm.io, handling reservations). Gamma gives each BICYCLE passenger a bicycle place on each leg of the section, with no product and no fare of its own; with fare admissions asked too, every fare offer holds the places, else one offer holds them alone. Without fare reservations asked, a bicycle travels on a bicycle fare instead (#1048, below). Below 3.8 none is offered, so these scenarios have no 3.6 or 3.7 copy. Step 01 selects the chosen offer's fare reservations (`optionalReservationSelections`: OSDM books only the mandatory ones unless asked); they are booked and confirmed with the fares, in one fulfilment of fares. The checks V1 to V12 are those of `fareReservations.js`.

| Scenario | What it tests | What the simulator answers | Expected |
|---|---|---|---|
| `SIM_FARE_BICYCLE_1ADT_38` | One adult and a bicycle on trip 24, fare admissions and fare reservations asked for the section from 0000004 (passenger list 34). | Fare offers holding the adult's fare and the bicycle's place in FARE_MODE; the place booked when selected, confirmed with the fare. | No failed check and no fare warning: V1, V3 at 01; V9, V1, V3, V10 at 02, 05, 07; V11 at 07. |
| `SIM_FARE_BICYCLE_ONLY_38` | A bicycle alone, fare reservations only (passenger list 35). | One offer holding the place alone: no fare, and no product offer (#1046). | No failed check and no fare warning; booked and confirmed. |
| `SIM_WRONG_FARE_BICYCLE_PRODUCT_MODE_38` | The same request for a section from station 0000088, on trip 33. Deliberately wrong. | The bicycle place without `distributionMode` (product mode). | Check V1 fails at 01; the offer is not booked. |
| `SIM_WRONG_FARE_RESERVATION_BOOKED_PRODUCT_MODE_38` | The fare sale of `SIM_FARE_BICYCLE_1ADT_38`, the adult named `Simvariant-Fare-Reservation-Product-Mode` (passenger list 36). Deliberately wrong. | The place booked without `distributionMode`. | Check V1 fails at 02, 05 and 07. |

**Fares from DB's templates (#1048).** The generator draws on DB's fares: what a real fare holds, its prices, constraints and conditions (#1045, F1–F9). These scenarios show what it gives besides the basic sale. They give the same 116 checks as `SIM_FARE_SPEC_1ADT_38`: OSCAR checks nothing yet of what is particular to each, which is the next part of #1045.

| Scenario | What it tests | What the simulator answers | Expected |
|---|---|---|---|
| `SIM_FARE_FIRST_1ADT_38` | The fares of `SIM_FARE_SPEC_1ADT_38` in first class (`travelClass` FIRST). | Three fare offers in first class, each dearer than the same cluster in second class. | No failed check and no fare warning; the fare offer chosen is booked and confirmed (116 checks on the simulator). |
| `SIM_FARE_CARD_1ADT_38` | One adult holding gamma's 25 % card (passenger list 3). | The template's card fare, three quarters of the price, naming the card in `requiredCards`. | No failed check and no fare warning; the fare offer chosen is booked and confirmed (116 checks on the simulator). |
| `SIM_FARE_FAMILY_38` | An adult, a child aged 8 and a young child aged 3 on the day of travel (passenger list 39). | One fare each: the adult's, the child's (ages 6 to 14) and the young child's, priced 0 with ages 0 to 5. | No failed check and no fare warning; the fare offer chosen is booked and confirmed (116 checks on the simulator). |
| `SIM_FARE_BICYCLE_ADMISSION_38` | An adult and a bicycle (passenger list 34), fare admissions and fare ancillaries asked (a provider may sell a bicycle either way), without fare reservations. The bicycle is sent with its reference and type only, and the offer request asks no fulfilment option (#1045). | The bicycle travels on a bicycle fare of its own, an admission for the passenger type BICYCLE as in DB's fares, in second class (F6); no bicycle place. | No failed check and no fare warning; the fare offer chosen is booked and confirmed (116 checks on the simulator). |
| `SIM_FARE_GROUP_6ADT_38` | Six adults (passenger list 7). | Group saver fares, one per passenger, cheaper than the flexible fare. | No failed check and no fare warning; the fare offer chosen is booked and confirmed (116 checks on the simulator). |
| `SIM_FARE_TRANSIT_1ADT_38` | One adult on trip 36, from the border point 0000004 to the border point 0000070. | Fares from a template from border to border; both connection points name gamma's border codes. | No failed check and no fare warning; the fare offer chosen is booked and confirmed (116 checks on the simulator). |
| `SIM_FARE_ROUTES_1ADT_38` | One adult on trip 37, the section from 0000089 (`fares.variants.alternativeRoutes`, not a wrong variant). | Every route of the template's pair of ends: three routes, each in three clusters, nine offers. | No failed check and no fare warning; the fare offer chosen is booked and confirmed (116 checks on the simulator). |
| `SIM_FARE_REFUND_NON_FLEX_1ADT_38` | The fare sale of `SIM_FARE_SPEC_1ADT_38` in the non-flexible cluster, refunded in full. | One refund offer that gives nothing back: a NON_FLEX fare's REFUND condition keeps the whole price. | No failed check and no fare warning; the refund steps pass (180 checks on the simulator). |

**What a fare says, checked against the request (#1045).** Step 01 reads more of each fare: its coverage from its route's ends or its offer's covered sections when it names no covered section or connection point (O8), and the checks O16 to O20 of `fareDetails.js`, all WARNINGs: a card required that no passenger holds, or an empty `requiredCards`; a passenger's age outside the fare's passenger constraints; no fare offer in a travel class asked; valid travel dates whose `utcOffset` disagrees with their offset; an offer's covered section on a leg that is not one of its trip's trains. One scenario answers as a real provider does, and one wrong answer shows each warning.

| Scenario | What it tests | What the simulator answers | Expected |
|---|---|---|---|
| `SIM_FARE_REAL_FORM_1ADT_38` | One adult on trip 38, the section from 0000060 (`fares.variants.realAnswerForm`, not a wrong variant). | Fares naming no covered section and no connection point; the offer covers the section in `tripCoverage.coveredSections`. | No failed check and no fare warning: O8 reads the coverage from the route's ends; the fare offer is booked and confirmed. |
| `SIM_FARE_NEARBY_STOP_SRCH_1ADT_38` | Fares by search criteria answered as a real provider did (#1045): one adult on trip 44, a search from 0000066 (`fares.variants.nearbyStopTrip`, not a wrong variant) to 0000002, the section the whole trip; the non-flexible fare offer is chosen. | The direct trip's fare offers, then a second trip: tram from stop 0000067 (by the station asked) to 0000068, a walk to station 0000069, a train to 0000002. Its fares start at the tram stop: bound to the two rides (a train link each, the offer's covered sections naming them), and one offer with a fare per ride. | No failed check; one O8 WARNING naming the second trip's offers (their trip starts at 0000067); the direct trip's fare offer is booked and confirmed. Before server 1.11.461, O8 failed on those offers and the sale stopped. |
| `SIM_WRONG_FARE_CARD_NOT_HELD_38` | One adult without a card on trip 39, the section from 0000061. Deliberately wrong. | Every fare requires gamma's first card. | A WARNING of check O16 at 01; no failed check: only warnings, so the fare is booked and confirmed. |
| `SIM_WRONG_FARE_AGES_OUTSIDE_38` | One adult on trip 40, the section from 0000062. Deliberately wrong. | The adult's fares carry a child's passenger constraints (6 to 14). | A WARNING of check O17 at 01; no failed check: only warnings, so the fare is booked and confirmed. |
| `SIM_WRONG_FARE_OTHER_CLASS_38` | One adult asking first class on trip 41, the section from 0000063. Deliberately wrong. | Second-class fares only. | A WARNING of check O18 at 01; no failed check: only warnings, so the fare is booked and confirmed. |
| `SIM_WRONG_FARE_DATES_OFFSET_38` | One adult on trip 42, the section from 0000064. Deliberately wrong. | Valid travel dates at +01:00 with `utcOffset` 0. | A WARNING of check O19 at 01; no failed check: only warnings, so the fare is booked and confirmed. |
| `SIM_WRONG_FARE_COVERED_LEG_38` | One adult on trip 43, the section from 0000065. Deliberately wrong. | The offer's covered section ends on a leg the trip does not have. | A WARNING of check O20 at 01; no failed check: only warnings, so the fare is booked and confirmed. |

### Offers without a trip (#1258, #1266)

The offer request names no trip: `nonTripSearchCriteria` asks offers valid between stop places (`StopPlaceRef` only, of the Place kinds) or in a zone. Every provider sells so (`nonTrip` in its profile): the stop places 0000040 (Simtown Central), 0000041 (Simtown Airport), 0000042 (Simtown North), 0000043 (Simtown East), 0000044 (Simtown West) and 0000045 (Simtown South), answered by `GET /places` and `POST /places`, and the zones `SIM-CITY` (0000040, 0000041), `SIM-NORTH` (0000042) and `SIM-SOUTH` (0000045), answered by `GET /zones`. An address, a point of interest or a NUTS code is refused (400).

What is sold without a trip (#1266), one offer per product and class asked (second class when none is asked), each listed by `GET /products`:

| Product | Type (and tag) | Flexibility | Valid from `validFrom` | Sold |
|---|---|---|---|---|
| `SIM_SINGLE_RIDE`, Single ride | `ADMISSION_POINT2POINT` | NON_FLEXIBLE | 2 hours | between stop places and in zones |
| `SIM_DAY_PASS`, Day pass | `ADMISSION_PASS` | SEMI_FLEXIBLE | one day | in zones only |
| `SIM_TEN_RIDES`, Ten-ride card | `ADMISSION_MULTI_RIDE` | FULL_FLEXIBLE | 30 days | between stop places and in zones |

`offerSearchCriteria.productTags` and `productSelections` (a code or a tag) keep the offers holding such a product, tagged; asked only for what is not sold for that request (a pass between two stop places, an unknown code), the answer holds the usual offers and a `PARAMETER_NOT_SUPPORTED` problem naming the member. The wrong variants are chosen by the first stop place asked (`nonTrip.withoutValidityFrom` and `nonTrip.variants`).

The replacement of a lost ticket or card (#1266, `nonTrip.replacements`, every profile): asked by product tag `TICKET_LOST` or `CARD_LOST` (or a product selection of that tag), the answer holds the replacement only, one offer per kind and class asked: an admission priced 0 that asks for the lost item's data in its `requestedInformation` (the holder's last name and date of birth; the card's number) and a fee in `Offer.fees` (500 hundredths times the price factor). At booking, a holder or a card number the profile does not know is refused (400 `LOST_TICKET_NOT_FOUND`, `LOST_CARD_NOT_FOUND`; none given: `REQUESTED_INFORMATION_MISSING`). The fee is booked PREBOOKED, confirmed with the booking, and counts in its prices. `GET /products` lists both replacements, tagged.

| Scenario | What it tests | What the simulator answers | Expected |
|---|---|---|---|
| `SIM_NONTRIP_PLACES_1ADT_38` | One adult on trip 45: offers asked between 0000040 and 0000041, no trip sent; the fully flexible offer (the ten-ride card) booked, passenger details updated, fulfilled. | No trip; per product and class an offer whose admission has no trip coverage, a `regionalValidities` route through the two stations (the single `regionalValidity` in OSDM 3.6) and a `regionalValiditySummary`. The booked admission keeps its validity. | No failed check and no warning: no trip, no trip coverage, a validity naming both stop places at 01, and the same of the booking at 02, 05 and 07. |
| `SIM_NONTRIP_PLACES_LOOKUP_1ADT_38` | As `SIM_NONTRIP_PLACES_1ADT_38` on trip 46, which names no stop place but a name: step 01 asks `POST /places` for “Simtown” (type STOP) and takes the first two. | Stop places 0000040 and 0000041 (and 0000042, not used), then the offers between the first two. | No failed check: the place lookup's checks, then those of `SIM_NONTRIP_PLACES_1ADT_38`. |
| `SIM_NONTRIP_ZONES_1ADT_38` | One adult on trip 47, by zones and none named: step 01 asks `GET /zones` and takes the first zone, its id and carrier as given; the ten-ride card is booked. | Zone `SIM-CITY` of the provider's carrier, then offers whose admissions are valid in a `Zone` of that carrier. | No failed check and no warning. |
| `SIM_WRONG_NONTRIP_NO_VALIDITY_1ADT_38` | One adult on trip 48, from 0000042 (`nonTrip.withoutValidityFrom`). Deliberately wrong. | Admissions without `regionalValidities` and without `regionalValiditySummary`. | Fails “each admission says where it is valid” at 01, 02, 05 and 07 (4 failed checks), with a WARNING for the missing summary at 01. |
| `SIM_NONTRIP_PROBE_TAG_PASS_38` | Offer search probe (#1266): a pass asked by `productTags` ADMISSION_PASS in the first zone of `GET /zones` (trip 47). The scenario ends after the offer. | The day pass only, its product tagged ADMISSION_PASS. | No failed check: “the offers keep to the product tags asked” is a test of the probe, and passes. |
| `SIM_NONTRIP_PROBE_TAG_SINGLE_RIDE_38` | Offer search probe (#1266): a single ride asked by `productTags` ADMISSION_POINT2POINT between 0000040 and 0000041 (trip 45). The scenario ends after the offer. | The single ride only, its product tagged ADMISSION_POINT2POINT. | No failed check. |
| `SIM_NONTRIP_PRODUCT_CODE_1ADT_38` | One adult on trip 47 (#1266): the day pass asked by `productSelections` (productCode `SIM_DAY_PASS`) and expected (`expectedProduct`); booked, passenger details updated, fulfilled. No copy for OSDM 3.6 (no `productSelections` there). | The day pass only; the booking holds it. | No failed check: an offer holds the product selected (INFO), the expected product is offered and booked. |
| `SIM_NONTRIP_REFUND_1ADT_38` | Refund without a trip (#1266, part 2): one adult on trip 47, the ten-ride card bought in the first zone of `GET /zones` (`SIM-CITY`), refunded in full: refund offer, read, confirmed. | The refund offer for the booking's fulfilment; the booking after it REFUNDED, its admission still valid in the zone and covering no trip. | No failed check and no warning: the refund checks of a sale with a trip, and the non-trip booking checks at 12 and 14. |
| `SIM_NONTRIP_EXCHANGE_1ADT_38` | Exchange without a trip (#1266, part 2): one adult on trip 47, the ten-ride card bought in `SIM-CITY`, exchanged a day later (`exchange.dateOffsetDays` 1): the exchange offer request sends `nonTripSearchCriteria` (the sale's zone, `validFrom` a day later) and no trip; one offer taken, read again, confirmed. | Exchange offers without a trip, valid in the zone; once confirmed, the old admission EXCHANGED and a new one valid in the zone. | No failed check and no warning: “Non-trip exchange offers: …” at 10 (no trip, no trip coverage, a validity per admission), the non-trip booking checks at 13 and 15, and “Exchanged parts (confirmed): non-trip booking …” at 15. |
| `SIM_NONTRIP_TICKET_LOST_1ADT_38` | Replacement of a lost ticket (#1266): one adult on trip 47, Alex Example born 1990-01-15, the holder of a lost ten-ride card the simulator knows (`nonTrip.replacements.ticket.holders`), asks `offerSearchCriteria.productTags` TICKET_LOST in `SIM-CITY`; the replacement booked and fulfilled. | The replacement only: one offer, an admission priced 0 (product `SIM_LOST_TICKET`, type ADMISSION_MULTI_RIDE, tagged TICKET_LOST) whose `requestedInformation` asks for the holder's last name and date of birth, and a fee (`Offer.fees`, 500 hundredths times the price factor). The booking checks the holder (another one: 400 `LOST_TICKET_NOT_FOUND`); the fee is booked PREBOOKED and confirmed. | No failed check and no warning: the offer asks for the holder, its fee is said (INFO), the booking's prices count the fee. |
| `SIM_NONTRIP_CARD_LOST_1ADT_38` | Replacement of a lost card (#1266): one adult on trip 47 asks `productTags` CARD_LOST in `SIM-CITY`; the booking gives the lost card `SIM_CARD_25` number `SIM-CARD-0001` (`lostCard`) in the passenger's cards; fulfilled. | One offer, an admission priced 0 (product `SIM_LOST_CARD`, type REDUCTION_CARD, tagged CARD_LOST) whose `requestedInformation` asks for `cards.number`, and a fee. The booking checks the card number (`nonTrip.replacements.card.cards`). | No failed check and no warning: the offer asks for the card, the scenario's lost card meets it, the fee is said. |
| `SIM_NHF_NONTRIP_CARD_LOST_UNKNOWN_1ADT_38` | Negative test (#1266): as `SIM_NONTRIP_CARD_LOST_1ADT_38` with card number `SIM-CARD-9999` (`lostCardExpectRejection`). | The replacement offer, then 400 `LOST_CARD_NOT_FOUND` (a Problem naming the passenger's cards) to the booking. | No failed check: the refusal is graded (a 4xx with an RFC 9457 Problem), and the scenario ends at 02. |
| `SIM_NONTRIP_NUTS_1ADT_38` | One adult on trip 52 (#1266), by NUTS codes and none named: step 01 asks `GET /zones` and takes the NUTS codes of the first zone that lists some (`SIM-CITY`, made-up code `XS111`); the ten-ride card is booked, passenger details updated, fulfilled. | `GET /zones` with each zone's `nutsCodes`, then the offers of the zone naming the code, each admission valid in a `Zone` naming it (`Zone.nutsCode`). | No failed check and no warning. |
| `SIM_NHF_NONTRIP_NUTS_UNKNOWN_1ADT_38` | Negative test (#1266): offers asked for NUTS code `XS999` (trip 53, `nutsCodeExpectRejection`). | 400 `VALIDATION_ERROR`: the code is no NUTS code of the provider. | No failed check: the refusal is graded (a 4xx with an RFC 9457 Problem), and the scenario ends at 01. |
| `SIM_NHF_FARE_NONTRIP_1ADT_38` | Negative test (#1444): fares asked without a trip, `requestedOfferParts` FARE_ADMISSION only, in the first zone of `GET /zones` (trip 47, `nonTripFaresExpectRejection`), for a provider that does not declare fares sold without a trip. OSDM describes online fares as part of an offer for a trip (osdm.io, *Constructing products from fares*). | Since 0.77.0 (#1449), fare offers: the simulator sells fares without a trip (a provider whose profile lists no `nonTrip.fares` answers 400 `FARE_WITHOUT_TRIP_NOT_SUPPORTED`). | No failed check: the WARNING that fares are given, and the scenario ends at 01. Not in the run list, nor in the simulator references', which declare fares sold without a trip. |
| `SIM_FARE_NONTRIP_ZONE_1ADT_38` | Fares sold without a trip in a zone (#1449), a theoretical case: one adult on trip 56, which names stop place 0000041 of its trip (`nonTrip.zoneOf`); step 01 finds the zone of `GET /zones` holding it (`SIM-CITY`), and asks `FARE_ADMISSION` only there. | One fare offer, the zone fare (`SIM_FARE_ZONE`, tag `FARE_ZONE`), one fare per passenger valid in `SIM-CITY` (a Zone), `SEPARATE_TICKET`, no section and no trip coverage; booked and fulfilled as fares. | No failed check, no warning: the fares checked at 01 (O21, O22 pass, O23 names nothing), the fare offer booked, confirmed and read, B7 at 02, 05 and 07. |
| `SIM_FARE_NONTRIP_NUTS_1ADT_38` | Fares sold without a trip in a NUTS region (#1449): one adult on trip 57, which names stop place 0000042 (`nonTrip.zoneOf`); step 01 finds its zone (`SIM-NORTH`) and asks its NUTS code `XS112`. | The zone fare, its Zone naming `XS112`. | No failed check, no warning: the fares checked at 01 (O21, O22 pass, O23 names nothing), the fare offer booked, confirmed and read, B7 at 02, 05 and 07. |
| `SIM_FARE_NONTRIP_PLACES_1ADT_38` | Fares sold without a trip between stop places (#1449): one adult on trip 45, between 0000040 and 0000041, `FARE_ADMISSION` only. | The fare between stop places (`SIM_FARE_POINT2POINT`, tag `FARE_POINT2POINT`), its route through both. | No failed check, no warning: the fares checked at 01 (O21, O22 pass, O23 names nothing), the fare offer booked, confirmed and read, B7 at 02, 05 and 07. |
| `SIM_NONTRIP_SALE_TAG_SINGLE_RIDE_1ADT_38` | One adult on trip 45 (#1436): a single ride asked by `productTags` ADMISSION_POINT2POINT between 0000040 and 0000041; the offer of the tag is chosen, booked, passenger details updated, fulfilled. | The single ride only (`SIM_SINGLE_RIDE`, non-flexible), its product tagged ADMISSION_POINT2POINT. | No failed check: the offers keep to the tag (INFO), and the booking holds a product of the tag asked. |
| `SIM_NONTRIP_SALE_TAG_PASS_1ADT_38` | One adult on trip 47 (#1436): a pass asked by `productTags` ADMISSION_PASS in the first zone of `GET /zones`; booked, passenger details updated, fulfilled. | The day pass only (`SIM_DAY_PASS`, semi-flexible), its product tagged ADMISSION_PASS. | No failed check: the offers keep to the tag (INFO), and the booking holds a product of the tag asked. |
| `SIM_NONTRIP_SALE_TAG_MULTI_RIDE_1ADT_38` | One adult on trip 45 (#1436): a multi-ride card asked by `productTags` ADMISSION_MULTI_RIDE between 0000040 and 0000041; booked, passenger details updated, fulfilled. | The ten-ride card only (`SIM_TEN_RIDES`, fully flexible), its product tagged ADMISSION_MULTI_RIDE. | No failed check: the offers keep to the tag (INFO), and the booking holds a product of the tag asked. |
| `SIM_WRONG_NONTRIP_TRIP_COVERAGE_1ADT_38` | One adult on trip 49, from 0000043 (`nonTrip.variants.tripCoverage`). Deliberately wrong. | Every admission has a `tripCoverage`, though no trip was asked; the booking keeps it. | Fails “no offer or offer part covers a trip” at 01 and “nothing covers a trip” at 02, 05 and 07 (4 failed checks). |
| `SIM_WRONG_NONTRIP_OTHER_PLACES_1ADT_38` | One adult on trip 50, between 0000044 and 0000040 (`nonTrip.variants.otherPlaces`). Deliberately wrong. | A route through 0000041 and 0000042, not the stop places asked. | No failed check: a WARNING “the regional validity names every stop place asked” at 01, 02, 05 and 07. |
| `SIM_WRONG_NONTRIP_OTHER_CARRIER_1ADT_38` | One adult on trip 51, in zone `SIM-SOUTH` (`nonTrip.variants.otherCarrier`). Deliberately wrong. | A `Zone` of another carrier (`urn:x_osdm_simulator:carrier:other`). | No failed check: a WARNING “the regional validity names a zone of the carrier asked” at 01, 02, 05 and 07. |

### Through tickets (#1643)

One ticket for a journey of several trains, as OSDM already holds it: the regulatory conditions of an admission (`regulatoryConditions`), the through-ticket tags an offer carries and a booking sends back (`throughTicketTags`, `appliedThroughTicketTags`), and an offer that covers part of a trip (`tripCoverage`). Gamma's profile (`throughTickets`) sells a trip from station `0000011` under `EU_PRR` and one from station `0000012` with the tag `RESPLUS`, and names two partners of the simulator's network: the carrier Meridian, under an AJC agreement (`CIT_AJC`), and the urban carrier Citybus, with no agreement. A partner's leg is the partner's to sell: gamma offers its own legs only. Each scenario says what it expects (`regulatoryConditions`, `throughTicketTags`, `coveredLegs`), and gamma's reference Test Framework declares the three regimes and that the tags are sent back at booking. The proposal discussed in OSDM for through tickets across providers is not part of these scenarios.

| Scenario | What it tests | What the simulator answers | Expected |
|---|---|---|---|
| `SIM_THROUGH_PRR_1ADT_38` | Trip 67: two gamma trains from station `0000011`, sold as one ticket under the EU passenger rights regulation. Every admission of the offer chosen states `EU_PRR`, the offer covers legs 1 and 2 of the trip, and every booked admission states `EU_PRR`. | Four offers covering both legs; each admission says `regulatoryConditions: ["EU_PRR"]`, in the offer and in the booking. | No failed check, no warning. |
| `SIM_THROUGH_AJC_CHAIN_1ADT_38` | Trip 68: a gamma train from station `0000015`, then a Meridian train, a partner under an AJC agreement. The offer covers leg 1 of 2, and its admissions state `EU_PRR` and `CIT_AJC`. | Offers for gamma's own train only (`tripCoverage` names leg 1); each admission says `EU_PRR` and `CIT_AJC`, the agreement of the partner whose train follows. | No failed check, no warning. |
| `SIM_THROUGH_PARTIAL_CHAIN_1ADT_38` | Trip 69: the same two trains, then a Citybus bus, a carrier with no agreement. The offer covers leg 1 of 3 under `EU_PRR` and `CIT_AJC`; the bus is outside any agreement and changes nothing in what the admissions state. | Offers for leg 1 only; each admission says `EU_PRR` and `CIT_AJC`. | No failed check, no warning. |
| `SIM_THROUGH_TAG_RESPLUS_1ADT_38` | Trip 70: two gamma trains from station `0000012`, sold with a through-ticket tag. Every admission offered carries `RESPLUS` and the offer covers both legs; the booking request names the tags of the offer chosen in its offer selection (`sendThroughTicketTags`), and the booked offer says them and no other. | Each admission says `throughTicketTags: ["RESPLUS"]` and no regulatory condition; a booking that does not name the tag is refused; the booked offer says `appliedThroughTicketTags: ["RESPLUS"]`. | No failed check, no warning. |
| `SIM_THROUGH_SECTIONS_1ADT_38` | Trip 71: three gamma trains from station `0000011`. The offer request asks the section from station `0000011` to station `0000014` (`requestedSections`): the offer covers legs 1 and 2, no leg outside the section asked, under `EU_PRR`. | Offers for the legs that lie in the section asked: `tripCoverage` names legs 1 and 2, priced and valid from the first to the last of them; the third train is not offered. | No failed check, no warning. |

### Deliberately wrong answers (#611)

Each of these makes one validator family fail on purpose, so that its FAIL path runs. They are not in the data file's run list. The offer one uses the trip from station `0000098` (`variants.wrongOffersFrom`); the others a passenger list naming the variant.

| Scenario | What it tests | What the simulator answers | Expected |
|---|---|---|---|
| `SIM_WRONG_OFFER_PRICE_38` | Offers. | `offerSummary.minimalPrice` one cent above the sum of the parts. | Fails: "provisionalPrice is not below the offer's minimalPrice", at 02 and 05 (2 failed checks). |
| `SIM_WRONG_BOOKING_PRICE_38` | Booking. | `provisionalPrice` one cent above the sum of the parts. | Fails: "provisionalPrice is the sum of the pre-booked parts", at 02 and 05 (2 failed checks, #991). |
| `SIM_WRONG_FULFILLMENT_STATUS_38` | Fulfillments. | The fulfillments issued say `AVAILABLE`. | Fails: "Fulfillment[0] status comparison", at 06 and 07 (2 failed checks). |
| `SIM_WRONG_REFUND_AMOUNT_38` | Refund. | `refundableAmount` one cent above its breakdown. | Fails: "Refund response bounds", at 10 and 11 (2 failed checks). |
| `SIM_WRONG_EXCHANGE_AMOUNT_38` | Exchange. | `amountToBePaid` one cent off `exchangePrice + exchangeFee − price given up`. | Fails: "amountToBePaid = exchangePrice + exchangeFee - confirmedPrice", for both exchange offers at 10 and for the chosen one at 11 and 12 (4 failed checks). |
| `SIM_WRONG_EXCHANGE_KEEPS_TRIP_38` | Exchange for trip 2 (station 0000003 to 0000001, #959). | Variant `wrong-exchange-keeps-trip`: the exchange offers are for the booking's own trip (0000001 to 0000002), whatever trip is asked. | Fails: "The exchange offers cover the trip asked" at 10 and "The booked offer of the exchange covers the trip asked" at 15 (2 failed checks). |
| `SIM_WRONG_NAMED_PLACE_38` | Variant `gives-other-place` (passenger list 24) on trip 16, a free seat named (#766). Deliberately wrong. | The booking gives the next seat instead of the one named. | One failed check at 07: the booked reservation does not give the place named. |
| `SIM_WRONG_OFFER_PROBE_IGNORED_38` | Offer search probe (#780), first class asked from station `0000090` (`variants.ignoresOfferOptionsFrom`, trip 19). | The offer search criteria are ignored: second class only. | One failed check at 01: no offer keeps to the travel class asked; a WARNING lists it among the parameters the answer does not name as not taken (#1035). |
| `SIM_WRONG_OFFER_PROBE_RESERVATION_ONLY_38` | Offer search probe (#780), reservations only asked (`requestedOfferParts` `RESERVATION`). | Gamma sells nothing without an admission: the usual offers, and a `PARAMETER_NOT_SUPPORTED` problem naming `offerSearchCriteria.requestedOfferParts`. | One failed check at 01: the provider says it ignored the option. |
| `SIM_WRONG_OFFER_PROBE_PRODUCT_TAG_PASS_38` | Offer search probe (#780 PR A), passes asked (`productTags` `ADMISSION_PASS`). | Gamma sells no pass: the usual offers, and a `PARAMETER_NOT_SUPPORTED` problem naming `offerSearchCriteria.productTags`. | One failed check at 01: the provider says it ignored the option. |
| `SIM_WRONG_TRIP_PROBE_VIA_TRANSFER_LIMIT_38` | Trip search probe (#780 PR B), a via and `transferLimit` 0 together (trip 23). | Gamma honours the via: one trip with one transfer. | One failed check at 01: the trip does not keep to the transfer limit; a WARNING lists it among the parameters the answer does not name as not taken (#1035). |
| `SIM_WRONG_OFFER_PROBE_NOT_DECLARED_SOLD_38` | Undeclared option probe (#780 PR C) asking `travelClasses` `FIRST`, which gamma sells. | First-class offers only. | One failed check at 01: every offer keeps to the value, so the Test Framework should declare it. |
| `SIM_WRONG_OFFER_OPTION_DECLARED_IGNORED_38` | Offer request options (#227) as `SIM_OFFER_OPTION_DISCOVERY_38`, the scenario declaring `offerSearchCriteria.flexibilities`, `passenger.residency`, `passenger.prmNeeds` and `embed` supported (`offerOptionDeclared`, #991). | As `SIM_OFFER_OPTION_DISCOVERY_38`: from `0000078` none of the four is taken (ignored silently, ignored and said, 501, 500). | Fails: "Offer request option <key> — declared in the Test Framework, taken by the provider", at 01 for `residency`, `prmNeeds` and `embed` (3 failed checks). The declared flexibility, answered in another flexibility without a word, is a WARNING (#1035). |
| `SIM_WRONG_CURRENCY_DEFAULT_38` | No currency asked; the scenario expects EUR as the default (`expectedCurrency`). Deliberately wrong. | Offers in gamma's default, CZK. | One failed check at 01: the offers are not in the currency expected. |
| `SIM_WRONG_CARD_RATE_38` | The 25 % card is declared as taking 30 % off (`percent: 30` on the passenger's card). Deliberately wrong. | The card applied: 25 % off. | One failed check at 01c: the price with the card is not 30 % below the price without it. |
| `SIM_WRONG_THROUGH_TAGS_LOST_38` | Through ticket with a tag (#1643), as `SIM_THROUGH_TAG_RESPLUS_1ADT_38` on trip 70, with variant `wrong-through-tags-lost` (passenger list 43). | The booking is made with the tag sent back, and its booked offer does not say it (`appliedThroughTicketTags` left out). | One failed check at 02: "Through ticket: the booked offer says the through-ticket tags it was booked with (RESPLUS)". |

### Injected faults (#833)

Each of these scenarios asks gamma for one fault of the simulator's catalogue
(`simulatorFaults`, sent as the header `X-Simulator-Faults`; `src/osdm/faults.js`
lists them with what OSCAR must report). The fault changes only what the
caller is told, never the booking stored. They fail on purpose and stay out
of the run list. The error faults are seen on the purchaser probe
(`bookingPurchaserMode` `invalid`), which is where a sale is refused. The
`attack.*` faults answer with content meant to act on the caller rather than
to inform it: the collection's after-response stops the run at that answer.

| Scenario | Fault | What the simulator answers | Expected result |
|---|---|---|---|
| `SIM_FAULT_OFFER_PRICE_BELOW_PARTS_38` | `offer.price-below-parts` | Each offer's `minimalPrice` one unit below the sum of its admissions. | One failed check at 01: "Offer minimalPrice >= sum of admission parts price". |
| `SIM_FAULT_OFFER_TRIP_UNKNOWN_38` | `offer.trip-unknown` | Each offer covers a trip id the answer does not have. | Two failed checks at 01: the selected offer's trip is not among the answer's trips. |
| `SIM_FAULT_BOOKING_CURRENCY_CHANGED_38` | `booking.currency-changed` | The new booking's `provisionalPrice` in EUR, the offer in CZK. | Two failed checks at 02: the currency, and the price compared with the offer's. |
| `SIM_FAULT_BOOKING_PASSENGER_DROPPED_38` | `booking.passenger-dropped` | Two passengers booked (list 2); the answer gives one. | One failed check: the number of passengers at 02. Steps 03 and 04 leave out the passenger the answer lacks, with one WARNING each (#881), and the sale goes on. |
| `SIM_FAULT_BOOKING_NOT_PREBOOKED_38` | `booking.not-prebooked` | The new booking's admissions say `CONFIRMED`. | One failed check at 02: "Status is PREBOOKED for admission[0]". |
| `SIM_FAULT_PASSENGER_NAME_ALTERED_38` | `passenger.name-altered` | The passenger update answers the last name with `-X` added. | One failed check at 03: "Last name is correct". |
| `SIM_FAULT_FULFILLMENT_WRONG_STATUS_38` | `fulfillment.wrong-status` | The confirmation gives fulfilments `REFUNDED`. | One failed check at 06: "Fulfillment[0] status comparison". |
| `SIM_FAULT_ANSWER_HTML_38` | `answer.html` | Every booking read answers HTTP 200 with an HTML "Request Rejected" page. | Two failed checks at 05 (Content-Type, "The answer is a JSON object"), and the scenario stops there. |
| `SIM_FAULT_REFUND_AMOUNT_ABOVE_PAID_38` | `refund.amount-above-paid` | Each refund offer gives back ten times its amount. | Three failed checks: "Refund response bounds" for both refund offers at 10, and at 13 the confirmed amount is not the one proposed. |
| `SIM_FAULT_REFUND_NOT_REFUNDED_38` | `refund.not-refunded` | After the refund, the booking read gives its fulfilments and parts `FULFILLED`. | Nine failed checks at 14: each fulfilment and admission is not REFUNDED. |
| `SIM_FAULT_ERROR_PROBLEM_WITHOUT_CODE_38` | `error.problem-without-code` | The purchaser probe's refusals (400) leave out `code`. | No failed check; four WARNINGs at 14: the refusal names no OSDM problem code. |
| `SIM_FAULT_ERROR_SERVER_ERROR_FOR_REFUSAL_38` | `error.server-error-for-refusal` | The purchaser probe's refusals come as HTTP 500. | Two failed checks at 14: the provider rejects with a client error (4xx). |
| `SIM_FAULT_ATTACK_TEMPLATE_IN_ANSWER_38` | `attack.template-in-answer` | The new booking's id ends in template text naming a process variable. | One failed check at 02: "The answer holds no template text", one `[INTRUSION]` line (`kind=template`), and the run stops before 03. |
| `SIM_FAULT_ATTACK_SCRIPT_IN_ANSWER_38` | `attack.script-in-answer` | Every trip summary of the offer answer holds markup meant to run in a browser. | One failed check at 01: "The answer holds no markup meant to run in a browser", one `[INTRUSION]` line (`kind=script`), and the run stops before 02. |
| `SIM_FAULT_ATTACK_REDIRECT_INTERNAL_38` | `attack.redirect-internal` | Every booking read answers HTTP 302 with a Location on 127.0.0.1; the collection does not follow redirects. | One failed check at 05: "The answer does not redirect to a local or private address", one `[INTRUSION]` line (`kind=redirect`), and the run stops before 06. The step's own checks are not made on such an answer (#1467). |

### Requested information and purchaser (#611)

gamma (profile `personChecks`) checks passenger and purchaser data when they are updated: a gender outside `MALE`, `FEMALE`, `X`, a date of birth that is no date, an e-mail or phone number of the wrong form, or an empty name is a `400` Problem naming the field, with a pointer. A purchaser written must have a first and a last name. The offers of a trip from station `0000097` (trip requirement 9) ask for each passenger's date of birth and phone number (`requestedInformation`), and so does the booking while one is missing.

| Scenario | What it tests | What the simulator answers | Expected |
|---|---|---|---|
| `SIM_RI_AUTOFEED_1ADT_38` | Offers with `requestedInformation`; the collection checks the expression and supplies what is demanded. | `passengerSpecifications[ANY].dateOfBirth AND passengerSpecifications[ANY].detail.contact.phoneNumber` on each admission. | No failed check; the log says the demand is already met by the scenario's passenger data. |
| `SIM_NHF_RI_OMIT_1ADT_38` | `requestedInformationProbe` omit: a demanded field withheld from the passenger update. | `400 INVALID_PERSON_DATA` naming the field. | No failed check: the refusal is graded as passing; the run ends at step 03. |
| `SIM_NHF_RI_INVALID_1ADT_38` | `requestedInformationProbe` invalid: the passenger update sent six times, one field invalid each time (gender, date of birth, first and last name, e-mail, phone). | Each refused with `400`, the field named. | No failed check: six refusals graded. |
| `SIM_PURCHASER_DEFERRED_1ADT_38` | `bookingPurchaserMode` deferred: the booking made without its purchaser, which is then written (steps 12, 14). | A booking made without a purchaser has none: `GET …/purchaser` is `404`, `POST` creates it. | No failed check. |
| `SIM_NHF_PURCHASER_INVALID_1ADT_38` | `bookingPurchaserMode` invalid: the purchaser written four times, one field missing or invalid each time. | Each refused with `400`, the field named. | No failed check: four refusals graded. |
| `SIM_NHF_PURCHASER_INVALID_AT_BOOKING_1ADT_38` | `bookingPurchaserMode` invalid_at_booking (#899): the booking sent four times with the purchaser, one field missing or invalid each time, then once with the valid purchaser. What OSCAR runs instead of the probe above when the Test Framework says the provider takes no purchaser after the booking. | Each refused with `400`, the field named under `/purchaser/detail`; the last booking is made. | No failed check: four refusals graded, then the sale. |

