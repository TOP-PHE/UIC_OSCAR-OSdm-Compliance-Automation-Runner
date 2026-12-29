# OSDM provider simulator

A stub OSDM provider for testing OSCAR itself. It issues the access token and
answers a basic sale flow (offer, booking, tickets), so a company in OSCAR can
run a scenario end to end without any operator's system being involved.

It simulates several providers at once. The provider is the first part of the
path, and each one answers with its own carrier, currency, prices, OSDM version
and identifiers:

```
https://<simulator-host>/alpha/offers
https://<simulator-host>/beta/oauth/token
```

**It is not a conformance reference.** It answers what the OSCAR collection
asks in a basic sale, nothing more. The aim is to exercise OSCAR, not OSDM.

Installing it on a host and pointing a company at it:
[Documentation/Server_Operations/OSCAR - OSDM Simulator.md](../Documentation/Server_Operations/OSCAR%20-%20OSDM%20Simulator.md).

## Run it locally

Node 24 or later. There is nothing to install: the simulator has no dependency.

```bash
node scripts/make-clients.js     # writes clients.json with random secrets (git-ignored)
node server.js                   # listens on 127.0.0.1:3002
npm test
```

To run the OSCAR collection against a local simulator, start OSCAR with
`ALLOW_PRIVATE_TARGETS=1` (development only: it lets an endpoint be
`http://127.0.0.1:3002/alpha`), set the company's OSDM endpoint and a tester's
OAuth2 credentials as described in the operations page, and load
[`Bruno_Collection/data_base/simulator_datafile.json`](../Bruno_Collection/data_base/simulator_datafile.json)
as the company's data file.

To run the collection against it without OSCAR (Bruno on your PC), see
[Run standalone](../Bruno_Collection/README.md#run-standalone) in the
collection's README: same data file, same checks.

Every scenario of that data file, what it tests, what the simulator answers
and what a run must show:
[scenario catalogue](../Documentation/Server_Operations/OSCAR%20-%20OSDM%20Simulator%20scenarios.md).

## Faults on demand

The simulator can break one kind of answer on request, to check that OSCAR's
checks catch it: the header `X-Simulator-Faults: code, code` on a request, or
a token asked with the scope `sim-faults:code,code` for every request made
with it. Unknown codes are refused. The catalogue, with what OSCAR must report
for each fault, is `src/osdm/faults.js`; how to use it from OSCAR is in the
[operations page § 6b](../Documentation/Server_Operations/OSCAR%20-%20OSDM%20Simulator.md#6b-faults-on-demand-833)
and the [user guide § 9](../Documentation/User_Guides/OSCAR%20-%20Tester%20User%20Guide.md#9-testing-oscar-with-the-osdm-simulator).

## What it answers

| Request | Answer |
|---|---|
| `POST /<provider>/oauth/token` | an access token (`client_credentials`; client id and secret in a Basic header or in the body) |
| `GET /<provider>/versions` | the provider's OSDM version (`alpha` 3.6.0, `beta` 3.7.0, `gamma` 3.8.0, `delta` 3.9.0, `epsilon` 3.10.0, #920, `eta` 3.11.0, #1556, `zeta` 3.12.0, the version in development, #925) |
| `POST /<provider>/offers` | one direct trip and three offers (flexible, semi-flexible, saver), for a search or a specified trip, for 1 to 19 passengers. A return (#594): with `returnSearchParameters.outwardOfferIds`, inbound offers; with `returnSearchParameters.outboundTripIds`, offers covering the outbound and the inbound trip at a return price. An id the client was not given is refused. With `offerSearchCriteria.offerMode` `COLLECTIVE` (#599), also the group products whose rules the group meets; when there is none, a `COLLECTIVE_OFFER_NOT_AVAILABLE` Problem says why. The classes asked are read from `offerSearchCriteria.travelClasses` (second class when none is). A specified leg keeps the train category it names. First class on a trip with a leg in second class only (#600) is, per passenger, a second-class admission for the whole trip and an upgrade part (product type `UPGRADE_POINT2POINT`) on the other legs, priced as the difference on those legs; the offer then has no `overallTravelClass`. No first-class offer when no leg has a first class. Offers for trips named by id (`tripIds`, #602): trips this client was given, by `POST /trips-collection` or in an earlier answer; an unknown id is `400`, as is `inboundTripIds` (a return by ids is not simulated) |
| `POST /<provider>/trips-collection` | a provider with `tripsCollection` (all three, #602): four direct departures for the search, half an hour before the time asked, at that time, one and two hours after, each with a train number of its own; the departure at the time asked is the trip a search for offers gets. A return is `400`. A provider without it answers `501` |
| `POST /<provider>/trips-collections` | OSDM 3.10 and later (`epsilon`, `eta`, `zeta`, #920; OSDM#1487): the same answer as `trips-collection`, which 3.10 deprecates and both still serve. `501` below 3.10 |
| `POST /<provider>/bookings` | a `PREBOOKED` booking of offers this client received. An offer that carries through-ticket tags is booked with them sent back (`throughTickets`, #1643) |
| `GET /<provider>/bookings/{id}` | the booking. On a provider with `documents` (all three), `refundReceiptDelaySeconds` (30) after a refund is confirmed, a receipt (type `INFORMATION`, `PDF_A4`) appears in its `fulfillmentDocuments` (#603) |
| `GET`, `PATCH /<provider>/bookings/{id}/passengers/{id}` | a passenger |
| `GET`, `PATCH`, `POST /<provider>/bookings/{id}/purchaser` | the purchaser |
| `POST /<provider>/bookings/{id}/booked-offers/{bookedOfferId}/offer-parts` | OSDM 3.7 and later (`501` on alpha): adds to a pre-booked booking the reservations its `placeSelections` name (#601); twice is `409`, after confirmation `409`; ancillaries `501`. Any other booked-offer resource is `501` |
| `POST /<provider>/bookings/{id}/booked-offers/{bookedOfferId}/reservations` | every version (the only form in 3.6, #852): the same, from a `BookedOfferReservationRequest`; `reservationOfferId` and `passengerRefs` required, and the reservation named must be among the `placeSelections` |
| `POST /<provider>/bookings/{id}/fulfillments` | confirms the booking: its parts and its tickets become `FULFILLED`, one ticket per trip (two for a return), or one for the whole booking for a product sold so (the weekend group, #599). On a provider with `documents` (all three, #603), the documents of the media the offers asked for, in the OSDM 3.8 shape (the booking's `fulfillmentDocuments`, each ticket naming its own in `fulfillmentDocumentRefs`), also in the answer: `PDF_A4` one PDF for the whole booking, `RETAILER_APP` one PNG per ticket |
| `GET /<provider>/fulfillments/{id}` | a provider with `documents` (all three, #603): the ticket and its documents; the merged PDF comes with a `DOCUMENT_COVERS_MORE_FULFILLMENTS` Problem. An unknown id, or another client's, is `404`. A provider without it answers `501` |
| `POST`, `GET /<provider>/bookings/{id}/refund-offers` | one refund offer per fulfillment named in `fulfillmentIds` (#595), each holding all its parts. A refund scoped by booking part or passenger (`refundSpecifications` with `bookingPartIds` or `passengerIds`) is refused with `PARTIAL_REFUND_NOT_SUPPORTED`, except on a booking sold per passenger or per leg (`ticketing`, #697) or with the `per-passenger` variant, where it refunds the parts named within the ticket named. Fee by flexibility: none (flexible), a quarter (semi-flexible), the whole price (saver); an `overruleCode` waives it. each provider accepts four codes (`CONNECTION_BROKEN`, `PAYMENT_FAILURE`, `SALES_STAFF_ERROR`, `TECHNICAL_FAILURE`, its profile's `overruleCodes`, #596) and refuses any other with `OVERRULE_CODE_NOT_SUPPORTED`; a provider without `overruleCodes` accepts any |
| `GET`, `PATCH`, `DELETE /<provider>/bookings/{id}/refund-offers/{id}` | the refund offer; `PATCH {status: CONFIRMED}` refunds its fulfillment and parts and lowers the confirmed price; `DELETE` withdraws a proposed offer (204), not a confirmed one (409) |
| `GET /<provider>/products`, `GET /<provider>/products/{id}` | its six named products (#598, #599), in both classes except the group ticket (second class only); an unknown id is `404`; a provider without `products` answers `501`. Each product names its search tag in `productTags` (#1436). #1449: then the fares sold without a trip (`nonTrip.fares`), in both classes, each with its tag (`FARE_ZONE`, `FARE_POINT2POINT`) and, in its description, the zones of `GET /zones` it is valid in |
| `POST /<provider>/offers` without a trip asking fares | #1449: fares are sold without a trip, a theoretical case, on every provider whose profile lists `nonTrip.fares` (all six): with `FARE_ADMISSION` asked, a zone fare (`FARE_ZONE`) in a zone of `GET /zones` or a NUTS region one names, a fare between two stop places (`FARE_POINT2POINT`), one offer per fare and travel class asked, one fare per passenger valid where asked, `SEPARATE_TICKET`, no section and no trip coverage; the fare tags asked choose the fares. Booked and fulfilled as fare offers. Only fare reservations or ancillaries asked: no offer, `OFFER_NO_RESULTS`. #1444: a profile without `nonTrip.fares` refuses any `FARE_*` part, 400 `FARE_WITHOUT_TRIP_NOT_SUPPORTED` pointing at `/offerSearchCriteria/requestedOfferParts` |
| `GET /<provider>/product-tags` | every provider (#1436): `productTagNames` and `productTagGroups`, the tags of what it sells in four groups, `WITHOUT_TRIP` (the types of its `nonTrip.products`), `FARES_WITHOUT_TRIP` (#1449: the tags of its `nonTrip.fares`, the simulator's own), `REPLACEMENT` (`TICKET_LOST`, `CARD_LOST`) and `WITH_TRIP` (`ADMISSION_POINT2POINT`, then `UPGRADE_POINT2POINT` with `secondClassOnlyCategories` and `RESERVATION` with `reservations`); each description a Text with a short text. OSDM 3.6.0's `ProductTagsResponse` requires two members it does not declare: `alpha` answers as 3.7 does |
| `GET /<provider>/reduction-cards` | its three cards (`SIM_CARD_25`, `SIM_CARD_50`, `SIM_STUDENT`, its profile's `reductionCards`, #597); a provider without `reductionCards` answers `501` |
| `POST /<provider>/bookings/{id}/exchange-offers` | on a provider with `exchange` (all three, #611): an offer request plus the `fulfillmentIds` given up; one exchange offer per offer, with `exchangePrice`, `exchangeFee` (by the exchangeability of what is given up: none, a quarter, the whole price; an accepted `overruleCode` waives it) and `amountToBePaid` = new price + fee − price given up, or `refundableAmount` when negative. Else 501 |
| `POST /<provider>/bookings/{id}/exchange-operations`; `GET`, `DELETE …/{id}` | one exchange offer taken: the operation `PREBOOKED`, the parts given up `EXCHANGE_ONGOING`; `POST …/fulfillments` then confirms it (old parts and fulfillments `EXCHANGED`, a new booked offer and fulfillment `FULFILLED`, the confirmed price updated). `DELETE` withdraws a pre-booked one (204), not a confirmed one (409). Else 501 |
| any other OSDM resource (places, products, seat maps, …) | `501`, which the collection reports as "not implemented by this provider" |
| `GET /healthz` | `{"status":"ok","version":"<package.json version>"}`, for the container health check and to see which version runs (#617) |

There is no timetable. A trip is built from the request: the same origin,
destination and time give the same trip and the same prices every time.


## Direct booking (OSDM proposal #1621, `zeta` only)

A booking made without an offer asked first: the OSDM proposal
[UnionInternationalCheminsdeFer/OSDM#1621](https://github.com/UnionInternationalCheminsdeFer/OSDM/issues/1621),
in no OSDM version yet (#1524). `POST /bookings` may hold
`offerSpecifications` (1 to 4, instead of or next to `offers`), each naming
`productId` (a product of `GET /products`), `tripSpecification` or
`nonTripSearchCriteria`, `passengerRefs`, `price` and `catalogueVersion`.
The simulator makes the offer as `POST /offers` would, checks the
specification against it and books it (`src/osdm/directBooking.js`); it is
then any booking. Every profile holds the catalogue (`directBooking`), but
only a provider on OSDM's version in development (`osdmDevelopment`: `zeta`)
answers it. Refusals (400, with a pointer at the member): `CATALOGUE_VERSION_OUTDATED`
(naming the current version), `PRODUCT_NOT_FOUND`, `DIRECT_BOOKING_NOT_ALLOWED`
(a product not sold directly: ask `POST /offers`), `DIRECT_BOOKING_NOT_OFFERED`,
`PRICE_NOT_APPLICABLE` (naming the price that applies).

**Fares** (#1528, OSCAR's reading of the proposal for fares): a specification
may name `fareSpecifications` instead of `productId`, each `{ fareRef,
section, passengerRefs, price }` (one passenger each), with a
`tripSpecification`, the price the fares' total and the profile's
`directBooking.fareDeliveryId` as `catalogueVersion`. `fareRef` is
`<accountingRef.accountingId>-<travelClass>-<cluster>` of a fare
`POST /offers` gives for that trip and section (`fareRefOf()`). Refusals:
`FARE_NOT_FOUND` (naming the fares there are), `PRICE_NOT_APPLICABLE` (at
the fare or the total), `DIRECT_BOOKING_NOT_OFFERED` (fares of different
offers), `CATALOGUE_VERSION_OUTDATED` (naming the current delivery).

**A sale already paid** (#1528, Flow 1 of the proposal's discussion):
`usedPaymentMethods` (OSDM `PaymentMethod`, 1 to 4) beside the
specifications: the booking is confirmed and its fulfilments issued in the same
call, and `Booking.paymentMethods` keeps them.

**An urban network** (#1539, `src/osdm/network.js`): every profile holds the
same simulated Île-de-France network (`network`), which `POST /offers`
answers without a trip on every provider, and `zeta` books directly. Its
stop places are five of Île-de-France Mobilités' stop register
(Référentiel des arrêts, Licence Ouverte v2.0, read on 2026-12-03):
`urn:x_idfm:zdc:<id>` an interchange (every mode stopping there),
`urn:x_idfm:zda:<id>` the stop place of one mode, each in its fare zone; its
zones `SIM-IDF-ZONE-1` to `-5` are its authority's
(`urn:x_osdm_simulator:authority:sim-idf`). Its products are the tariff of
1 January 2026 under the simulator's own codes, in EUR: the single ticket
for metro, train and RER (2.55, not valid at an airport station), the one for
bus and tram (2.05), the airport ticket (14.00, to or from an airport
station only), all between exactly two stop places of different
interchanges, and the day pass of zones 1 to 5 (12.30, by zones, sold for
today up to 6 days ahead). A child under 4 travels free, one from 4 to 9
pays the reduced price (none for the day pass). The stop places asked choose
the products: a stop place of one mode allows that mode's ticket only. The
answer offers what is sold there and then, and each product that is not
has its reason, which a direct booking of it gives
(`DIRECT_BOOKING_NOT_OFFERED`); nothing sold is `OFFER_NO_RESULTS` with
those reasons. `GET /places`, `/places/{id}`, `POST /places` and `GET
/zones` name the network's stop places and zones after the provider's own.
A request mixing them with the provider's own is refused.

## Providers

One file per provider in [`providers/`](providers/). The file name is the key
used in the path.

| Field | Effect |
|---|---|
| `name`, `carrier` | appear in trips, offers and tickets |
| `currency`, `priceFactor` | the same journey has another price on another provider |
| `osdmVersion` | what the version check reports |
| `idPrefix` | every trip, offer, booking, passenger and ticket id starts with it |
| `utcOffset` | the offset a time without one is read in |
| `tokenLifetimeSeconds` | how long a token lasts |
| `overruleCodes` | optional: the only overrule codes a refund request may carry (#596); absent, any code |
| `products` | optional: the named products it sells, `{ code, name, flexibility, factor, isTrainBound }` (#598), one offer each (in each class asked). The refund and exchange conditions follow the flexibility. `gamma`: `SIM_FLEXI_BASIC`, `SIM_ALL_DAY`, `SIM_FLEXI_SAVER`, `SIM_TRAIN_BOUND`, and the group products below. Absent: one product per flexibility. A group product (#599) adds `group`: `minPassengers`, `maxPassengers`, optional `maxOver15` (passengers aged 15 or more on the day of travel; no date of birth counts as 15 or more), `weekendOnly` (every trip on a Saturday or a Sunday, local date), `secondClassOnly`, `oneFulfillment` (one ticket for the whole booking), and its price: `pricedPassengers` (the full fare of that many passengers) or `followerPercent` (the full fare for the first, that percentage of it for each other one). It is offered only to a `COLLECTIVE` request, as one `COLLECTIVE` admission per direction for the whole group, naming each passenger as `ADULT` or `CHILD` (under 15), with no card reduction. `gamma`: `SIM_WEEKEND_GROUP` (2 to 5 passengers, at most 2 aged 15 or more, weekend only, one ticket, the price of two) and `SIM_GROUP` (2 to 19, second class only, 60 % for the second and each further passenger). Public holidays are not simulated |
| `reservations` | optional: the seat reservation of each train category, by short name, `MANDATORY` or `OPTIONAL` (#601). `gamma`: `SC` mandatory, `EC` optional. On such a leg an offer holds one reservation offer part for all its passengers (`COLLECTIVE`, one leg), and each admission of the trip a relation to it (`minGroupItemsToBeBooked` 1 or 0, `isReservationRequired` when mandatory); a mandatory one is in `minimalPrice`. A booking takes every mandatory reservation and those named in `optionalReservationSelections` or `placeSelections` (whose trip and leg must be the reservation's); a booked reservation carries `placeAllocation` with a coach and one seat per passenger, and the admissions point to it in `reservationRefs`. Reservations are on the ticket and refunded with it. Absent: no reservation |
| `documents` | optional: the media of the documents issued on confirmation, `PDF_A4` (one PDF merged for the booking) and `RETAILER_APP` (one PNG per ticket), when the offers asked for them (#603); requires `refundReceiptDelaySeconds` (0 to 3600), after which a refund's receipt appears in the booking. `gamma`: both, 30 s. Absent: no document, and `GET /fulfillments/{id}` is `501` |
| `idempotency` | optional: `true` keeps the answers of `POST /bookings` and `POST …/fulfillments` per client and `Idempotency-Key`, as first given, and gives them again for the same key (#604); the same key for another body or request is `409 IDEMPOTENCY_KEY_REUSED`. Absent: the header is ignored |
| `exchange` | optional: `true` exchanges a confirmed booking (`exchange-offers`, `exchange-operations`, #611). Absent: those routes answer 501 |
| `personChecks` | optional: `{ requestedInformationFrom }`. Passenger updates and purchaser writes are checked (gender in `MALE`, `FEMALE`, `X`; a real date of birth; e-mail and phone forms; names not empty; a purchaser's names required); a refusal is a `400` Problem naming the field, with `pointers`. Offers of a trip from `requestedInformationFrom` carry `requestedInformation` (date of birth and phone number of every passenger), the booking too while one is missing, and an update that leaves one empty is refused (#611). `gamma`: `urn:uic:stn:0000097`. A booking made without a purchaser has none (`GET …/purchaser` is 404) on every provider |
| `variants` | optional: `{ wrongOffersFrom }`. A booking takes the variants its passengers' last names name (`Simvariant-<name>`): `per-passenger` (one fulfillment per passenger; a refund scoped by passenger or part is offered), `reordered`, `minimal`, and four deliberately wrong ones (`wrong-booking-price`, `wrong-fulfillment-status`, `wrong-refund-amount`, `wrong-exchange-amount`), and `wrong-through-tags-lost` (#1643: the booked offer of a trip sold with a through-ticket tag does not say the tag it was booked with). Offers of a trip from `wrongOffersFrom` have `minimalPrice` one cent off (#611). `gamma`: `urn:uic:stn:0000098` |
| `ticketing` | optional: `{ perPassengerFrom, perLegFrom }`, either or both (#697). A trip leaving from `perPassengerFrom` is sold with one ticket per passenger; one leaving from `perLegFrom` with one admission per passenger and leg (each priced by its leg's share of the travel time) and one ticket per leg. On those bookings a refund scoped by passenger or booking part is offered. `gamma`: `urn:uic:stn:0000096` and `urn:uic:stn:0000095`. Absent: one ticket per direction, and an admission covers the whole trip |
| `throughTickets` | optional: `{ regulatedFrom, taggedFrom, tag, partners }`, any of them (#1643), read from OSDM 3.8 (`gamma` to `zeta`). `partners` (1 to 4): carriers of the simulator's network that are not this provider, each `{ ref, name }` with, if any, the regulatory condition of its agreement with it (`agreement`: `CIV`, `MD`, `EU_PRR`, `CIT_AJC`) and its mode (`mode`: `TRAIN`, `BUS`). A specified leg whose carrier is a partner is run by it, and this provider sells no admission for it. A trip with a partner's leg, or from `regulatedFrom` or `taggedFrom`, is a through trip: this provider offers its own legs of it and, when the request names `requestedSections`, those of them that lie in a section asked; the offer, its admissions and its reservations cover these legs (`tripCoverage.coveredLegIds`) and are priced and valid from the first to the last of them. No leg sold: no offer, the trip still answered. The admissions carry `regulatoryConditions`: `EU_PRR` on a trip from `regulatedFrom` or with a partner's leg, then the agreement of each partner whose leg is next to a leg sold; and `throughTicketTags`, the `tag`, on a trip from `taggedFrom`. A booking of an offer that carries a tag names it in its selection (`offers[].throughTicketTags`), or is refused with `400` `THROUGH_TICKET_TAGS_MISSING`; a tag the offer does not carry is `400` `THROUGH_TICKET_TAG_NOT_OFFERED`; the booked offer says the tag (`appliedThroughTicketTags`) and its admissions keep their conditions. Every profile: `urn:uic:stn:0000011`, `urn:uic:stn:0000012` with `RESPLUS`, and two partners, `urn:x_osdm_simulator:carrier:meridian` (agreement `CIT_AJC`) and `urn:x_osdm_simulator:carrier:citybus` (a bus, no agreement). Any other trip is answered as before, whatever sections it names; after-sales of a through trip is any other's. Absent, or below 3.8: every leg is this provider's, and no admission carries a condition or a tag |
| `salesHorizon` | optional: `{ from, days }` (#704). A trip leaving from the stop place `from` is sold up to `days` days ahead (1 to 1000, counted on the UTC calendar): one departing later gets no offer and a Problem `SALES_HORIZON_EXCEEDED`; one departing before today is refused with 400 `DEPARTURE_IN_PAST`. Only that stop place, so that tests and scenarios with fixed dates keep their answers. `gamma`: `0000094`, 90 days. |
| `ageTariffs` | optional: `{ from, bands }` (#705). A trip leaving from the stop place `from` prices each passenger with a date of birth by its age on the day of travel: the first band (`{ type, maxAge, percent }`, in increasing `maxAge`) it does not pass gives the passenger type, named in `appliedPassengerTypes`, and the share of the full price; older passengers are `ADULT` at the full price. Only that stop place. `gamma`: `0000093`, free to 5, half price to 14, three quarters to 25. |
| `shortDeadlines` | optional: `{ stopPlaceRef, seconds }` (10 to 600). A trip leaving from that stop place gives offers, and then the booking, refund offers and exchange offers made from them, that expire after `seconds` instead of 30 minutes, for the collection's `expired…Test` probes (#611). `gamma`: `urn:uic:stn:0000099`, 60 s. A pre-booked booking past its time limit is read with its parts `RELEASED` (any provider) |
| `tripsCollection` | optional: `true` answers `POST /trips-collection` (#602). Absent: `501` |
| `requestOptions` | optional (#227): `from` (a stop place), `members` (a request member, as the collection names it, to a behaviour: `ignore-silent`, `ignore-said`, `not-implemented`, `error`, `no-offer-said`, `no-offer-silent`, `refuse-unknown`) and `promotionCodes` (the codes it knows): the behaviours apply to a trip from `from`. #1437: `nonTripFrom` (the first stop place) and `nonTripZone` (a zone asked) apply them to a request without a trip. Every provider: `0000078`, `0000046` (Optionville), `SIM-OPTIONS` |
| `secondClassOnlyCategories` | optional: the train categories (short names) that run in second class only (#600). `gamma`: `R`, `Os`. Each non-group product then has an upgrade product `<prefix>-PRD-UPG-<code>` in `GET /products`. Absent: every train has a first class |
| `reductionCards` | optional: the cards it knows, `{ code, name, percent }` (#597). A passenger's known card takes `percent` off its price and is named in the admission's `appliedPassengerTypes`; of several, the largest. An unknown card is ignored with a `REDUCTION_CARD_NOT_APPLIED` Problem in `problems`. Absent: `GET /reduction-cards` is `501` and every card is unknown |
| `fares` | optional: fare offers for a requested section (#903): `clusters` (OSDM's spelling), `freeUnderAge`, `variants` (a station per variant, the deliberately wrong ones and `combiningFares`, `alternativeRoutes`) and `borderPoints` (station → the provider's code for that border point, #1048). Each fare is laid from a template of `fares/templates.json` (#1047): a border template where a section starts or ends at a border point, else one from station to station, always the same one for a section. Its places are the section's ends, the trip's stops between them, and stations of the simulator's own (`99…`). FULL_FLEX takes the template's price; SEMI_FLEX and NON_FLEX are 80 % and 60 % of it, always strictly cheaper. One fare per passenger: the passenger constraint of its age (under `freeUnderAge`, a child's fare priced 0 with ages 0 to `freeUnderAge - 1`), the template's card fare for a card of the same reduction (`requiredCards`), group fares from six weighted passengers, a bicycle fare when no bicycle place is asked, in each class asked |
| `network` | optional: the simulated urban network (#1539), the same in every profile: `code`, `name`, `source` (the data's origin and licence), `authority` (the zones' carrier), `currency`, `utcOffset`, `places` (interchanges `{ id, name, fareZone, airport?, stops: [{ id, name, mode }] }`, mode METRO, RAIL, TRAM or BUS), `zones` (`{ id, name, fareZone, zoneId }`), `ages` (`{ freeUnder, reducedUnder }`) and `products` (`{ code, name, type, flexibility, by: PLACES \| ZONES, modes, airports: EXCLUDED \| REQUIRED, price, reducedPrice?, validityMinutes, daysAhead? }`, prices in hundredths). Checked at start (`checkNetwork()`). |

Shipped: `alpha` (EUR and CHF, OSDM 3.6.0, one-hour tokens), `beta` (CHF and
EUR, 3.7.0, two-minute tokens, so a long run goes through OSCAR's token
refresh), `gamma` (CZK and EUR, 3.8.0, 15-minute tokens). Not every provider is
on 3.8, and the collection sends and checks according to the version, so each
provider reports another one (#614). **Since #824 the three have the same
functions**: every optional field above is in all three files with the values
named for `gamma` (`tests/config.test.js` pins it), so every scenario of the
catalogue can be run on each. The one exception is the collection's: a
COMBINED return names `outboundTripIds`, which OSDM 3.6 does not have, so
`alpha` does not declare it. A new function goes in all three files.

**The answers are 3.8 answers on every provider.** Only the version check
differs. The collection's sale requests and checks are the same at 3.6, 3.7
and 3.8, so the ready-made scenarios pass on all three; answers in each
version's own shapes are left for when a scenario needs them.

## Clients

The client ids and secrets are **not in the repository**. They are read from a
clients file (see [`clients.example.json`](clients.example.json)), and without
that file the simulator does not start: there is no default credential. A
secret shorter than 32 characters, or the placeholder of the example file, is
refused. `scripts/make-clients.js` writes a file with random secrets, either
next to `server.js` (`local`, the default) or in `deploy/` (`deploy`): two
places git ignores. It takes no other path.

The ids it creates say who each client is for:

```
<provider>.tstmgr01  <provider>.tstmgr02  <provider>.tstmgr03    Test Managers
<provider>.tst01     <provider>.tst02     <provider>.tst03       testers
```

Three of each per provider by default; `node scripts/make-clients.js local 2 5`
gives two and five. The role is in the name only: the simulator treats every
client of a provider alike. One client per OSCAR account keeps their bookings
apart. Any other id is accepted in a clients file written by hand, as long as
it has no colon.

Only a SHA-256 digest of each secret is kept in memory.

## Accounts kept in a data folder, and the administration API (#930)

With `SIM_DATA_DIR` set, the accounts are kept in `<data>/accounts.json`,
digests only, and can be changed while the simulator runs. On the first start
that file does not exist yet: it is made from the clients file, which is never
read again (one `imported_clients_file` line in the audit). A deleted account
loses its tokens at once, and a reset secret ends the old secret and every
token asked with it: each token carries 16 hex characters of the digest of its
secret, so the bookings and tokens of the other accounts stay. Without
`SIM_DATA_DIR` nothing changes: the clients file is read once.

The administration API has one caller, the OSCAR server: OSCAR's
administrators manage the accounts from OSCAR's pages, and OSCAR calls these
routes with a key. The simulator holds only the key's SHA-256
(`SIM_ADMIN_KEY_SHA256`); without it the API answers `404`. There is no
sign-in, session or cookie on the simulator.

| Request | What it does |
|---|---|
| `GET /admin/api/accounts` | every provider with its accounts: client id, created, last token since the start; never a secret or digest |
| `POST /admin/api/accounts/<provider>` `{ clientId }` or `{ kind: "tst" \| "tstmgr" }` | a new account, named `<provider>.<kind>NN` when no id is given; answers its `clientSecret`, once |
| `DELETE /admin/api/accounts/<provider>/<clientId>` | deletes it |
| `POST /admin/api/accounts/<provider>/<clientId>/reset-secret` | a new secret, answered once |
| `GET /admin/api/audit` | the last 200 lines of `<data>/audit.log`, newest first: time, who, what, provider, client id; never a secret. With them `check` (0.90.0): whether the journal holds (`journal`: state, lines, tied, breaks, the first break) and whether the accounts file is as the journal says (`accounts`: compared, counts by kind, each account that differs) |
| `GET /admin/api/stats?from=YYYY-MM-DD&to=YYYY-MM-DD` | what each account did, per provider (accounts, requests of no known account, totals) and per day: tokens, requests, offers, bookings, confirmations, refunds, exchanges, 4xx and 5xx answers; the last 30 days by default, at most 400 (0.52.0) |

**Statistics** (0.52.0, `src/stats.js`). With a data folder, each request is
counted per UTC day, provider and account, from its method, path and status
alone: no path, body, header, address or time of day is kept. A refused token
or a wrong secret names no known account and is counted for the provider only;
the administration is not counted. They are kept in `<data>/stats.json`,
written at most once a minute and when the simulator stops, for
`SIM_STATS_RETENTION_DAYS` days.

Every request carries `Authorization: Bearer <key>` and `X-Admin-Actor`, the
OSCAR administrator who asked (printable text, at most 120 characters), which
the audit keeps. A body is JSON. After 10 wrong keys from one address in 15
minutes, a wrong key from that address gets `429`; the right key is answered
whatever was refused before it. A refused key is a line of the process's log
with its address and is counted in the metrics (`adminKeys`); the journal
keeps one line for them in each 15 minutes, the first (0.92.0). An OSDM token does not open these routes,
the key does not open the OSDM ones, and `admin` cannot be a provider key.

## Rules it keeps

- **A token belongs to one provider and one client.** Used on another provider
  it gets `401`. If the caller ever mixed two providers up, the run fails
  instead of passing.
- **What a client created, only that client reads.** Another client of the same
  provider, or the same client id on another provider, gets `404`, the same
  answer as for a booking that never existed.
- **Nothing is requested from outside, and only the accounts are written to
  disk** (with a data folder, #930). Offers and bookings are in memory; a
  restart clears them and ends every token (the signing key is drawn at
  start-up).
- **Memory is bounded.** Each client keeps at most a fixed number of offers and
  bookings, the oldest is dropped first, and everything expires after the time
  to live. The clients are a fixed list, so the total is bounded too.
- **Answers are JSON, never HTML.** Text received in a request (names, e-mail,
  phone) is kept within a length limit and only ever sent back inside JSON.
- **The log has no secret.** One line per request: time, method, path without
  its query string, status, duration, provider, client id.

## Settings

All optional, read from the environment.

| Variable | Default | Meaning |
|---|---|---|
| `SIM_HOST` | `127.0.0.1` | address to listen on |
| `SIM_PORT` | `3002` | port |
| `SIM_CLIENTS_FILE` | `./clients.json` | the clients file |
| `SIM_DATA_DIR` | none | the data folder of the accounts and their audit (#930); without it, the clients file only |
| `SIM_STATS_RETENTION_DAYS` | `400` | days of statistics kept in the data folder (7 to 3660) |
| `SIM_ADMIN_KEY_SHA256` | none | the SHA-256 (hex) of the key the OSCAR server calls the administration API with (#930); needs `SIM_DATA_DIR`; without it, `/admin` is `404` |
| `SIM_PROVIDERS_DIR` | `./providers` | the provider profiles |
| `SIM_TRUST_PROXY` | off | `1` behind a reverse proxy: the caller's address is the last one in `X-Forwarded-For` |
| `SIM_MAX_BODY_BYTES` | `262144` | largest request body |
| `SIM_MAX_OFFERS_PER_CLIENT` | `600` | offers kept per client |
| `SIM_MAX_BOOKINGS_PER_CLIENT` | `200` | bookings kept per client |
| `SIM_TTL_SECONDS` | `3600` | how long an offer or a booking is kept |
| `SIM_REQUESTS_PER_MINUTE` | `3000` | requests accepted per caller address and minute (an IPv6 caller is counted by its /64) |
| `SIM_TRUSTED_ADDRESSES` | none | the OSCAR servers' addresses (#1004): their own request limit, and no limit of working time |
| `SIM_TRUSTED_REQUESTS_PER_MINUTE` | `30000` | requests accepted per trusted address and minute |
| `SIM_WORK_MS_PER_MINUTE` | `20000` | the simulator's working time, in milliseconds, that a caller not in `SIM_TRUSTED_ADDRESSES` may take in a minute, by address and by account (#1464); past it, `429` until the minute turns |
| `SIM_MAX_STORE_MB_PER_CLIENT` | `8` | what one account's offers, trips, bookings and kept answers may take, in megabytes of JSON text (#1464); past it the account's oldest entries go |
| `SIM_MAX_STORE_MB` | `32` | the same for every account together; past it the account that keeps the most gives up its oldest entries |
| `SIM_ADMIN_ADDRESSES` | none | the addresses the administration API answers (#1464); any other gets `404`. None listed: every address, the key required from each |

An offer request may ask 240 passenger legs at most: its passengers times the
legs of the trips it asks, both directions of each pair for a return (#1464).
The largest request of the simulator data file asks 20. A request path is
taken as it is written: one that reads as another path once parsed (a
backslash, `.` or `..`, an encoded dot, another host) gets `400`.

## Layout

| Path | Role |
|---|---|
| `server.js` | start-up: settings, profiles, clients file, HTTP server |
| `src/app.js` | routing, authentication, request limit, working time, log line |
| `src/addresses.js` | a caller's address as the limits count it (#1464) |
| `src/config.js` | reading and checking the profiles, the clients file and the settings |
| `src/tokens.js` | issuing and checking tokens |
| `src/accounts.js` | the accounts of a data folder, their changes and the audit (#930); the accounts compared with the journal (#1683) |
| `src/journal.js` | the journal's lines tied to one another, its end written down, its check (#1683) |
| `src/stats.js` | the usage counted per day, provider and account (#930) |
| `src/admin.js` | the administration API: the key, the actor, the account routes (#930) |
| `src/store.js` | the per-client memory, bounded by number, size and age |
| `src/osdm/offers.js` | the answer to `POST /offers` |
| `src/osdm/bookings.js` | bookings, passengers, purchaser, tickets |
| `src/osdm/fareTemplates.js` | lays a fare template on given places, as OSDM's online `Fare` (#1047); the fare generator uses it from #1048 |
| `fares/templates.json` | 26 fare templates made from DB's 2024 offline fare delivery (shared publicly by a CEN project, no longer commercially valid): each a region's shape and its 27 fares, without any station, company or card of DB's. Generated: never edit it by hand |
| `providers/` | the provider profiles |
| `deploy/` | compose file and reverse-proxy example |
| `scripts/version-copies.js` | brings the data file's `_36`, `_37`, `_39`, `_310` and `_312` copies of its `_38` scenarios up to date, each on its provider's copy of a trip naming a carrier (#914, #920, #925, #1022): run it after adding or changing a scenario or a trip for gamma |
| `scripts/replay.js` | runs the data file's scenarios with `bru` on the provider of their version and records the checks (#611) |
| `scripts/fare-templates.js` | writes `fares/templates.json` from DB's delivery, read from standard input as a stream (`node scripts/fare-templates.js < 1080_2024.02.gtm.json`, about 35 s for 1.3 GB); it stops, writing nothing, when the templates would name a place, company or card of DB's (#1047) |
| `tests/` | `node --test` |
