/**
 * requestsBuilder.js — assemble every OSDM REQUEST body from the scenario data.
 *
 * The write-side counterpart to the response validators: turns the env vars
 * scenarioParser set (trip, passengers, purchaser, fulfillment options, place
 * selection, refund/exchange) into the JSON bodies for the offer, booking,
 * purchaser and after-sales requests. Pure assembly — no assertions.
 */
const { parseEnvJson } = require('./envUtils.js');
const { getComplianceVersion } = require('./osdmVersion.js');
const { normaliseReturnModel, returnUsesInboundDate, inboundDateLike, buildInboundOfferRequest } = require('./returnJourney.js');
const { withIssuers } = require('./reductionCards.js');
const { sectionsToSend, asksFaresOnly } = require('./fares.js');
const { isTransportable, transportableSpec } = require('./transportables.js');

// The requested fulfilment options of an offer request. #1045: a request for
// fare parts only asks none: a fare fulfilment holds no document (#906).
// PAXONE: only when there are some.
function fulfillmentOptionsFor(body, isPaxone) {
  if (asksFaresOnly(body.offerSearchCriteria)) {
    validationLogger("[INFO] [fares] Fare parts only asked: no requestedFulfillmentOptions (a fare fulfilment holds no document).");
    return;
  }
  const fulfillmentOptions = bru.getEnvVar("offerFulfillmentOptions");
  const parsed = (fulfillmentOptions != null && fulfillmentOptions !== '') ? JSON.parse(fulfillmentOptions) : [];
  if (!isPaxone || parsed.length > 0) body.requestedFulfillmentOptions = parsed;
}

// #597: the passengers of a request, each reduction card with the issuer the
// provider's list (step 06, __reductionCardTypes) gives its code.
function passengersWithCardIssuers(envName) {
  const known = parseEnvJson("__reductionCardTypes", null);
  return withIssuers(parseEnvJson(envName), Array.isArray(known) ? known : null).specs;
}

module.exports = {
  buildOfferCollectionRequest,
  buildReturnOfferCollectionRequest,
  buildBookingRequest,
  buildBookingPurchaserBody,
  accommodationAndPlaceSelection,
  collectAvailablePlaces,
  placesForPassengers,
  requestRefundOffersBody,
  requestExchangeOffersBody,
  requestExchangeOperationsBody,
  withPaxoneOfferSearchCriteriaDefaults,
  laterPlaceSelections
};

// PAXONE mandates offerSearchCriteria.currency + .offerMode on the offer request:
// both are OPTIONAL in OSDM, but PAXONE rejects their absence with a 422
// VALIDATION_ERROR ("Field body.offerSearchCriteria.offerMode/currency is
// missing"), which blocks the whole discovery flow. When the scenario doesn't
// declare them, default them so the offer requests go through — currency from
// the scenario's offerSearchCriteriaCurrency (else EUR), offerMode INDIVIDUAL.
// Returns a NEW object and never mutates the input; only the two PAXONE-required
// keys are filled — any criteria the scenario DID set are preserved untouched.
function withPaxoneOfferSearchCriteriaDefaults(osc) {
  const out = (osc && typeof osc === 'object' && !Array.isArray(osc)) ? { ...osc } : {};
  if (out.currency == null || out.currency === '') {
    out.currency = bru.getEnvVar('offerSearchCriteriaCurrency') || 'EUR';
  }
  if (out.offerMode == null || out.offerMode === '') {
    out.offerMode = 'INDIVIDUAL';
  }
  return out;
}

// Two-step return (#178, #594), leg 2 — the INWARD (return) offer request.
// Same passengers, offer criteria and fulfillment options as the outbound; the
// trip is the outbound search turned round, leaving at the inbound date, and
// returnSearchParameters names what was chosen on the outbound call:
//   SEPARATE  outwardOfferIds = the outbound offer (+ outwardOfferTag before 3.7)
//   COMBINED  outboundTripIds = the outbound offer's trip (OSDM 3.7 and later)
// Returns true when a body was built, false otherwise.
function buildReturnOfferCollectionRequest() {
  validationLogger("[DEBUG] ➤ buildReturnOfferCollectionRequest");
  const model = normaliseReturnModel(bru.getEnvVar("returnModel"));
  const { body: tripPart, reason } = buildInboundOfferRequest({
    model,
    outboundCriteria: parseEnvJson("offerTripSearchCriteria", {}),
    inboundDateTime: bru.getEnvVar("returnInboundDate"),
    outboundOfferId: bru.getEnvVar("outboundOfferId"),
    outboundOfferTag: bru.getEnvVar("outboundOfferTag"),
    outboundTripId: bru.getEnvVar("outboundTripId"),
    version: getComplianceVersion(),
  });
  if (!tripPart) {
    validationLogger(`[WARNING] buildReturnOfferCollectionRequest — ${reason}; the inbound offer request is not built.`);
    return false;
  }

  const sandbox = bru.getEnvVar("api_base") || "";
  const isPaxone = sandbox.includes("paxone");
  const body = {
    tripSearchCriteria: tripPart.tripSearchCriteria,
    anonymousPassengerSpecifications: passengersWithCardIssuers("offerPassengerSpecifications"),
    offerSearchCriteria: parseEnvJson("offerSearchCriteria")
  };
  // PAXONE requires offerSearchCriteria.currency + .offerMode (422 if absent).
  if (isPaxone) {
    body.offerSearchCriteria = withPaxoneOfferSearchCriteriaDefaults(body.offerSearchCriteria);
  }
  fulfillmentOptionsFor(body, isPaxone);

  bru.setEnvVar("ReturnOfferCollectionRequest", JSON.stringify(body));
  const tsc = body.tripSearchCriteria;
  validationLogger(`[INFO] 🔁 Return (inward) offer request built — ${model}: ${tsc.origin?.stopPlaceRef} → ${tsc.destination?.stopPlaceRef} on ${tsc.departureTime}, returnSearchParameters ${JSON.stringify(tsc.returnSearchParameters)}`);
  return true;
}

// Function to build the offer collection request
function buildOfferCollectionRequest() {
  validationLogger("[DEBUG] ➤ buildOfferCollectionRequest");
  const tripType = bru.getEnvVar("TripType");
  const sandbox = bru.getEnvVar("api_base") || "";
  const isPaxone = sandbox.includes("paxone");
  validationLogger("[DEBUG] Build using TripType: " + tripType);

  const body = {};

  // objectType is NOT a property of OfferCollectionRequest in the OSDM spec
  // (additionalProperties: false) — sending it causes VALIDATION_ERROR on strict implementations.

  if (tripType === "SPECIFICATION") {
    body.tripSpecifications = parseEnvJson("offerTripSpecifications");
  } else if (tripType === "SEARCH") {
    body.tripSearchCriteria = parseEnvJson("offerTripSearchCriteria");
  }
  // #1258: a NON_TRIP request gets its nonTripSearchCriteria in 01's
  // before-request (prepareNonTripRequest), after any lookup; no trip member.

  // #903: the section of the trip a fare provider prices. #905: an empty list
  // goes out only with a request for fares. None without a trip (#1258).
  const requestedSections = tripType === "NON_TRIP" ? null : sectionsToSend(parseEnvJson("requestedSections", null), parseEnvJson("offerSearchCriteria", null));
  if (requestedSections) body.requestedSections = requestedSections;

  body.anonymousPassengerSpecifications = passengersWithCardIssuers("offerPassengerSpecifications");
  body.offerSearchCriteria = parseEnvJson("offerSearchCriteria");
  // PAXONE requires offerSearchCriteria.currency + .offerMode (422 if absent).
  if (isPaxone) {
    body.offerSearchCriteria = withPaxoneOfferSearchCriteriaDefaults(body.offerSearchCriteria);
  }
  // #594: from OSDM 3.7 the date of the inbound journey of a return goes here
  // (before, in the trip's returnSearchParameters.inwardReturnDate).
  const inboundDate = bru.getEnvVar("returnInboundDate");
  if (inboundDate && returnUsesInboundDate(getComplianceVersion())) {
    const departure = body.tripSearchCriteria?.departureTime || body.tripSearchCriteria?.arrivalTime
      || body.tripSpecifications?.[0]?.legs?.[0]?.timedLeg?.start?.serviceDeparture?.timetabledTime;
    body.offerSearchCriteria = { ...body.offerSearchCriteria, inboundDate: inboundDateLike(inboundDate, departure) };
  }

  fulfillmentOptionsFor(body, isPaxone);

  bru.setEnvVar("OfferCollectionRequest", JSON.stringify(body));
}

// Function to build the booking request
function buildBookingRequest() {
  validationLogger("[DEBUG] ➤ buildBookingRequest");
  // #1524 (OSDM proposal): a direct booking names no offer: its specification.
  if (require("./directBooking.js").isDirectBooking()) {
    buildDirectBookingRequest();
    return;
  }
  accommodationAndPlaceSelection();
  // #378: during a place-selection probe pass the request is corrupted on
  // purpose — the pre-flight self-check would (rightly) scream. Skip it for
  // that pass; the 🧪 probe banner takes over the narration. The final CLEAN
  // pass of the sweep runs the check as usual.
  const { placeProbeCurrent, applyPlaceProbeCorruption } = require("./placeProbes.js");
  const _placeProbe = placeProbeCurrent();
  if (!_placeProbe) {
    assertPlaceSelectionConsistency();
  } else {
    validationLogger(`[DEBUG] Pre-flight self-check skipped — place-selection probe pass ${_placeProbe.index + 1}/${_placeProbe.total} corrupts the request deliberately.`);
  }

  const bookingPassengerSpecifications = passengersWithCardIssuers("bookingPassengerSpecifications");
  const firstPassenger = bookingPassengerSpecifications[0];
  // #1266: the lost card a CARD_LOST replacement asks for goes in the first
  // passenger's cards.
  const _lost = require("./lostItems.js");
  const passengerSpecifications = _lost.withLostCard((firstPassenger?.detail?.firstName && firstPassenger?.detail?.lastName)
    ? bookingPassengerSpecifications
    : passengersWithCardIssuers("offerPassengerSpecifications"), _lost.scenarioLostCard());

  // #601: reservations booked by placeSelections (reservationBookingForm
  // PLACE_SELECTION) go with the seat map's own selections.
  // #669: a reservation the seat map's selections already book is not named
  // again by the #601 list.
  const seatMapSelections = parseEnvJson("placeSelections", []);
  const seatMapIds = new Set(seatMapSelections.map((p) => p?.reservationId).filter(Boolean));
  // #766 PR 2: the seat preferences go in the accommodations of every
  // selection naming a reservation part of the offer.
  // #766 PR 3: and the places named on the place map, in a manual flow.
  // #766 PR 4: and the reference place, in the NEARBY flow.
  const _np = require("./namedPlaces.js");
  const _nearby = bru.getEnvVar("placeSelectionFlow") === "AUTOMATIC_PLACE_SELECTION_NEARBY" ? parseEnvJson("nearbyReference", null) : null;
  const _allPlaceSelections = _np.withReferencePlace(_np.withNamedPlaces(withSeatPreferences([...seatMapSelections,
    ...parseEnvJson("reservationPlaceSelections", []).filter((p) => !seatMapIds.has(p?.reservationId))]), parseEnvJson("__namedPlaceChoices", null)), _nearby);
  // #793: under the NONE form, a mandatory reservation asking nothing is not named.
  const _sr = require("./seatReservations.js");
  const placeSelections = _sr.withoutBareMandatory(_allPlaceSelections, parseEnvJson("__mandatoryReservationIds", []), bru.getEnvVar("mandatoryReservationForm"));
  // #239: OSDM's mechanism for booking a mandatory reservation without
  // stating a specific place/compartment — independent of placeSelections.
  // #652: a reservation the placeSelections already book is not named again
  // (one booking request sent the same reservationId in both lists).
  const placedIds = new Set(placeSelections.map((p) => p?.reservationId).filter(Boolean));
  const optionalReservationSelections = parseEnvJson("optionalReservationSelections", [])
    .filter((s) => !placedIds.has(s?.reservationId));
  const passengerRefs = parseEnvJson("bookingPassengerReferences");
  // #793: a named place takes the offer's optional seat-map ancillary along.
  const ancillarySelections = _np.seatMapAncillarySelections(parseEnvJson("offer", null), placeSelections);
  if (ancillarySelections.length > 0) {
    validationLogger(`[INFO] Seat-map ancillary ${ancillarySelections.map((a) => a.ancillaryId).join(", ")} booked with the named place(s), in optionalAncillarySelections.`);
  }

  // Two-step return (#178/#180): when an inbound offer was fetched, book the
  // return. The FIRST attempt books BOTH offers in one booking (OSDM-valid).
  // If the vendor rejects multi-offer booking (e.g. Bileto "Only one offer can
  // be booked at a time"), 02's after-response sets __returnBookMode and re-runs
  // this builder to book them separately: 'sep-out' (outbound only) then
  // 'sep-in' (inbound only). One-way scenarios book the single selected offer
  // (unchanged). Manual place selections apply to the outbound offer only.
  const inboundOfferId  = bru.getEnvVar("inboundOfferId");
  const outboundOfferId = bru.getEnvVar("outboundOfferId");
  const returnMode      = bru.getEnvVar("__returnBookMode") || "";
  const offers = [];
  if (inboundOfferId && outboundOfferId) {
    const outboundOffer = { offerId: outboundOfferId, passengerRefs };
    if (placeSelections.length > 0) outboundOffer.placeSelections = placeSelections;
    // #239: manual place/reservation selections apply to the outbound offer
    // only, same simplification already established for placeSelections above.
    if (optionalReservationSelections.length > 0) outboundOffer.optionalReservationSelections = optionalReservationSelections;
    if (ancillarySelections.length > 0) outboundOffer.optionalAncillarySelections = ancillarySelections;
    if (returnMode === "sep-out") {
      offers.push(outboundOffer);
      validationLogger(`[INFO] 🔁 Return booking (separate) — outbound only (${outboundOfferId}).`);
    } else if (returnMode === "sep-in") {
      offers.push({ offerId: inboundOfferId, passengerRefs });
      validationLogger(`[INFO] 🔁 Return booking (separate) — inbound only (${inboundOfferId}).`);
    } else {
      offers.push(outboundOffer, { offerId: inboundOfferId, passengerRefs });
      validationLogger(`[INFO] 🔁 Return booking (combined) — outbound (${outboundOfferId}) + inbound (${inboundOfferId}).`);
    }
  } else {
    const offer = { offerId: bru.getEnvVar("offerId"), passengerRefs };
    if (placeSelections.length > 0) offer.placeSelections = placeSelections;
    if (optionalReservationSelections.length > 0) offer.optionalReservationSelections = optionalReservationSelections;
    if (ancillarySelections.length > 0) offer.optionalAncillarySelections = ancillarySelections;
    offers.push(offer);
  }
  // #1643: a selection of an offer whose through-ticket tags are kept names
  // them, when the scenario sends them back.
  require('./throughTickets.js').addTagsToSelections(offers);

  // #258: purchaser is OPTIONAL in BookingRequest (OSDM required = [offers,
  // passengerSpecifications]). `bookingPurchaserMode` decides whether we send it
  // inline at booking time. 'inline' (default) keeps the historic behaviour. For
  // 'deferred'/'omit'/'invalid' the purchaser is OMITTED here so the provider's
  // purchaser requestedInformation (or a confirmation rejection) is exercised;
  // the Booking Purchaser step then supplies it (deferred) or probes it
  // (invalid). 'omit' withholds it entirely (no later step).
  const _purMode = String(bru.getEnvVar("bookingPurchaserMode") || "inline").toLowerCase();
  const body = { offers, passengerSpecifications };
  if (_purMode === "inline") {
    body.purchaser = parseEnvJson("bookingPurchaserSpecifications");
  } else if (_purMode === "invalid_at_booking") {
    // #899: the purchaser goes in the booking, one field wrong per pass;
    // after the last pass, the valid one (02's after-response loops).
    const atBooking = require("./purchaserAtBooking.js");
    const valid = parseEnvJson("bookingPurchaserSpecifications");
    const pass = atBooking.passOf(bru.getEnvVar("__purchaserAtBookingPass"));
    if (pass === null) {
      body.purchaser = valid;
      bru.setEnvVar("__purchaserAtBookingProbe", "false");
      validationLogger(`[INFO] Purchaser negative sweep in the booking: done — the booking is sent with the valid purchaser.`);
    } else {
      const { purchaser, target } = atBooking.corruptedPurchaser(valid, pass);
      body.purchaser = purchaser;
      bru.setEnvVar("__purchaserAtBookingProbe", "true");
      bru.setEnvVar("__purchaserAtBookingTarget", JSON.stringify(target));
      validationLogger(`[WARNING] Purchaser negative sweep in the booking ${pass + 1}/${atBooking.SWEEP.length}: `
        + (target.value === undefined ? `OMIT required '${target.scenarioField}'` : `INVALID '${target.scenarioField}' = '${target.value}'`)
        + ` — expecting the provider to refuse the booking.`);
    }
  } else {
    validationLogger(`[DEBUG] bookingPurchaserMode='${_purMode}' → purchaser omitted from the booking request (OSDM allows this; will be set/probed via the Booking Purchaser step where applicable).`);
  }

  const sandbox = bru.getEnvVar("api_base") || "";
  if (!sandbox.includes("paxone")) {
    body.externalRef = "00001";
  }

  // #378: when a probe pass is armed, corrupt the otherwise-CLEAN body now
  // (exactly one corruption per pass; 02's after-response grades and loops).
  if (_placeProbe) applyPlaceProbeCorruption(body);

  bru.setEnvVar("BookingRequest", JSON.stringify(body));
}

// #1524 (OSDM proposal): the body of a direct booking — the offer
// specification 01 prepared instead of offers, with the passengers and the
// purchaser as any booking sends them.
function buildDirectBookingRequest() {
  const bookingPassengerSpecifications = passengersWithCardIssuers("bookingPassengerSpecifications");
  const firstPassenger = bookingPassengerSpecifications[0];
  const passengerSpecifications = (firstPassenger?.detail?.firstName && firstPassenger?.detail?.lastName)
    ? bookingPassengerSpecifications
    : passengersWithCardIssuers("offerPassengerSpecifications");
  const direct = require("./directBooking.js");
  const body = { offerSpecifications: direct.specificationsToSend(), passengerSpecifications };
  // #1528, Flow 1: a sale already paid names how (OSDM PaymentMethod, as in BookingPatchRequest).
  const paid = direct.paymentMethodsToSend();
  if (paid) body.usedPaymentMethods = paid;
  if (String(bru.getEnvVar("bookingPurchaserMode") || "inline").toLowerCase() === "inline") {
    body.purchaser = parseEnvJson("bookingPurchaserSpecifications");
  }
  if (!(bru.getEnvVar("api_base") || "").includes("paxone")) body.externalRef = "00001";
  bru.setEnvVar("BookingRequest", JSON.stringify(body));
}

// #258/#203: assemble the body for the deferred-purchaser step (GET→PATCH/POST
// upsert). Shared by both the PATCH (update) and POST (create) write steps so the
// body is identical regardless of which one the GET-probe selected. Base is the
// scenario purchaser (bookingPurchaserSpecifications); update* overrides from the
// booking-level requestedInformation handler (purchaserAdditionalData) are
// overlaid — a present value replaces the field, an empty string ("" — a probe
// "withhold") removes it. In 'invalid' mode, force a clearly-invalid email when
// nothing else makes the body invalid, so the provider must reject.
function buildBookingPurchaserBody() {
  validationLogger("[DEBUG] ➤ buildBookingPurchaserBody");
  const mode = String(bru.getEnvVar("bookingPurchaserMode") || "inline").toLowerCase();

  let base = {};
  try { base = JSON.parse(bru.getEnvVar("bookingPurchaserSpecifications") || "{}") || {}; } catch (_e) { base = {}; }
  let add = {};
  try { add = JSON.parse(bru.getEnvVar("purchaserAdditionalData") || "{}") || {}; } catch (_e) { add = {}; }

  const body = JSON.parse(JSON.stringify(base || {}));
  body.detail = (body.detail && typeof body.detail === "object") ? body.detail : {};
  body.detail.contact = (body.detail.contact && typeof body.detail.contact === "object") ? body.detail.contact : {};

  const setOrClear = (obj, key, val) => {
    if (val === undefined) return;
    if (val === "") { delete obj[key]; } else { obj[key] = val; }
  };
  if ("updateFirstName"   in add) setOrClear(body.detail,         "firstName",   add.updateFirstName);
  if ("updateLastName"    in add) setOrClear(body.detail,         "lastName",    add.updateLastName);
  if ("updateEmail"       in add) setOrClear(body.detail.contact, "email",       add.updateEmail);
  if ("updatePhoneNumber" in add) setOrClear(body.detail.contact, "phoneNumber", add.updatePhoneNumber);
  if ("updateGender"      in add) setOrClear(body.detail,         "gender",      add.updateGender);
  if ("updateDateOfBirth" in add) setOrClear(body.detail,         "dateOfBirth", add.updateDateOfBirth);

  if (mode === "invalid") {
    // Negative sweep (#258): test EACH purchaser parameter one at a time within a
    // SINGLE run. Each pass corrupts exactly ONE field (the rest stay valid); the
    // write step grades it, then the flow loops back to 12. GET Booking Purchaser
    // for the next field. The purchaser PersonDetail has no enum/format-constrained
    // field (no gender/dateOfBirth), so:
    //   email / phoneNumber → an invalid value (unconstrained string → WARN if accepted)
    //   firstName / lastName → OMITTED (required in PersonDetail → must reject → FAIL)
    const SWEEP = ["firstName", "lastName", "email", "phoneNumber"];
    bru.setEnvVar("__purchaserSweepTotal", String(SWEEP.length));
    let idx = Number.parseInt(bru.getEnvVar("__purchaserSweepIndex") || "0", 10);
    if (Number.isNaN(idx) || idx < 0) idx = 0;
    if (idx > SWEEP.length - 1) idx = SWEEP.length - 1;
    const field = SWEEP[idx];

    let target;
    if (field === "email") {
      body.detail.contact.email = "not-an-email";
      target = { scenarioField: "email", value: "not-an-email" };
    } else if (field === "phoneNumber") {
      body.detail.contact.phoneNumber = "not-a-phone";
      target = { scenarioField: "phoneNumber", value: "not-a-phone" };
    } else {
      // firstName / lastName — no invalid form; OMIT the required field instead.
      delete body.detail[field];
      target = { scenarioField: field };
    }
    bru.setEnvVar("bookingPurchaserSweepTarget", JSON.stringify(target));
    validationLogger(`[WARNING] Purchaser negative sweep ${idx + 1}/${SWEEP.length}: `
      + (target.value !== undefined ? `INVALID '${field}' = '${target.value}'` : `OMIT required '${field}'`)
      + ` — expecting the provider to reject.`);
  }

  // #772: below OSDM 3.4 email and phone go flat in detail, as in the booking.
  body.detail = require("./personContact.js").withContactShape(body.detail, bru.getEnvVar("osdmVersion"));
  bru.setVar("bookingPurchaserBody", JSON.stringify(body));
  return body;
}

// Walk a PlaceAvailability "vehicle" (08. GET Place Maps response) and return up
// to `count` AVAILABLE places as { coachNumber, placeNumber, layoutId }.
//
// The OSDM seat-map response returns the WHOLE vehicle in one payload (all
// coaches, each with its places), so an automated runner has full visibility at
// once — there is no "show coach, then drill into seats" round-trip. We flatten
// the coaches, keep only available places, and pick the first `count`.
//
// No sandbox has served an OFFER-context seat map yet (issue #182 — the vendors
// we test hold seats against a BOOKING and expose no offer-time map), so this is
// built to the OSDM spec and is deliberately DEFENSIVE about the exact shape:
//   - a coach's places may sit at coach.places, coach.compartments[].places,
//     coach.decks[].places, or a compartment object may itself carry .place
//     (the shape the original stub assumed);
//   - availability may be a boolean (available/bookable) or an enum
//     (availability/state/status). A place with NO availability info is treated
//     as available so minimal vendors are not excluded by accident.
// Availability-only (no "seat passengers together" optimisation — issue #182
// follow-up, scope confirmed with the user).
function collectAvailablePlaces(vehicle, count) {
  const out = [];
  if (!vehicle || typeof vehicle !== "object" || !Array.isArray(vehicle.coaches)) return out;
  const want = Math.max(1, Number.parseInt(count, 10) || 1);

  const isAvailable = (p) => {
    if (!p || typeof p !== "object") return false;
    if (p.available === false || p.bookable === false || p.reserved === true || p.occupied === true) return false;
    if (p.available === true || p.bookable === true) return true;
    const s = String(p.availability || p.state || p.status || "").toUpperCase();
    if (s) return s === "AVAILABLE" || s === "FREE" || s === "BOOKABLE" || s === "OPEN";
    return true; // no availability info → assume available
  };

  const placeId = (p) => {
    if (!p || typeof p !== "object") return null;
    if (p.place != null) return p.place;
    if (p.placeNumber != null) return p.placeNumber;
    if (p.number != null) return p.number;
    return null;
  };

  const placesOf = (coach) => {
    if (Array.isArray(coach.places)) return coach.places;
    const acc = [];
    if (Array.isArray(coach.compartments)) {
      coach.compartments.forEach((c) => {
        if (Array.isArray(c?.places)) acc.push(...c.places);
        else if (c?.place != null) acc.push(c); // compartment IS a place (legacy stub shape)
      });
    }
    if (Array.isArray(coach.decks)) {
      coach.decks.forEach((d) => { if (Array.isArray(d?.places)) acc.push(...d.places); });
    }
    return acc;
  };

  for (let ci = 0; ci < vehicle.coaches.length && out.length < want; ci++) {
    const coach = vehicle.coaches[ci];
    if (!coach || typeof coach !== "object") continue;
    // OSDM Coach uses `number` for the coach number (required); `coachNumber`
    // is kept only as a fallback for non-spec vendors. Reading the wrong field
    // produced an undefined coachNumber → the booking's SelectedPlace was missing
    // its required coachNumber and the vendor rejected it (#188).
    const cn = coach.number ?? coach.coachNumber ?? null;
    const places = placesOf(coach);
    for (let pi = 0; pi < places.length && out.length < want; pi++) {
      const p = places[pi];
      if (!isAvailable(p)) continue;
      const pid = placeId(p);
      if (pid == null) continue;
      out.push({ coachNumber: cn, placeNumber: pid, layoutId: coach.layoutId });
    }
  }
  return out;
}

// Map availability-picked places onto passengers — one places[] entry per
// passenger (issue #184). Pairs passengerRefs[i] with the i-th picked place; if
// fewer places were available than passengers, the surplus reuse the last place
// (best-effort). Shared by accommodationAndPlaceSelection (pre-booking, into the
// booking request) and 09. POST Add Reservation (post-booking, BOOKING-context
// seat map). Returns [] when there is nothing to assign.
function placesForPassengers(picked, passengerRefs) {
  const refs = Array.isArray(passengerRefs) ? passengerRefs : [];
  if (!Array.isArray(picked) || picked.length === 0 || refs.length === 0) return [];
  // OSDM SelectedPlace is additionalProperties:false and requires exactly
  // { coachNumber, placeNumber, passengerRef } — all STRINGS, passengerRef
  // SINGULAR. Emitting "passengerRefs" (plural array) — or numeric coach/place —
  // makes the vendor reject the booking with 400 "Invalid request content".
  return refs.map((ref, i) => {
    const pk = picked[i] || picked.at(-1);
    return {
      coachNumber: String(pk.coachNumber),
      placeNumber: String(pk.placeNumber),
      passengerRef: ref
    };
  });
}

// #377: pre-flight self-check — the placeSelections WE built must be
// consistent with the SELECTED offer before the booking request is sent.
// Catches OSCAR regressions and incoherent offers at zero provider cost.
// Registers an assertion ONLY on failure (logging rule R8); one DEBUG line
// when clean.
function assertPlaceSelectionConsistency() {
  const ps = parseEnvJson("placeSelections", []);
  if (!Array.isArray(ps) || ps.length === 0) return;
  let offer = bru.getEnvVar("offer");
  if (typeof offer === 'string') { try { offer = JSON.parse(offer); } catch (_e) { offer = null; } }
  if (!offer || typeof offer !== 'object') return;

  const parts = offer.reservationOfferParts || [];
  const partIds = parts.map(pt => pt?.id).filter(Boolean);
  const advertised = parts.flatMap(pt => (pt?.availablePlaces) || []).filter(Boolean);
  // Offer coverage pairs — accepts both the flat {tripId, legId} form and the
  // spec's TripCoverage {coveredTripId, coveredLegIds} form (mirror of
  // offers.js offerTripCoverage, kept local to avoid a module dependency).
  const covRaw = offer.tripCoverage;
  let covArr = [];
  if (Array.isArray(covRaw)) covArr = covRaw;
  else if (covRaw) covArr = [covRaw];
  const coverage = [];
  covArr.forEach(c => {
    if (!c) return;
    if (c.tripId && c.legId) coverage.push({ tripId: c.tripId, legId: c.legId });
    else if (c.coveredTripId && Array.isArray(c.coveredLegIds)) c.coveredLegIds.filter(Boolean).forEach(l => coverage.push({ tripId: c.coveredTripId, legId: l }));
  });

  const issues = [];
  ps.forEach((sel, i) => {
    if (sel?.reservationId && partIds.length > 0 && !partIds.includes(sel.reservationId)) {
      issues.push(`placeSelections[${i}].reservationId '${sel.reservationId}' is not a reservationOfferPart of the selected offer (parts: ${partIds.join(', ')})`);
    }
    ((sel?.accommodations) || []).forEach((acc, j) => {
      if (acc?.accommodationType && advertised.length > 0
          && !advertised.some(ap => ap.accommodationType === acc.accommodationType)) {
        issues.push(`placeSelections[${i}].accommodations[${j}].accommodationType '${acc.accommodationType}' is not advertised in the offer's availablePlaces`);
      }
      if (acc?.accommodationSubType
          && advertised.some(ap => ap.accommodationSubType)
          && !advertised.some(ap => ap.accommodationSubType === acc.accommodationSubType)) {
        issues.push(`placeSelections[${i}].accommodations[${j}].accommodationSubType '${acc.accommodationSubType}' is not advertised in the offer's availablePlaces`);
      }
    });
    if (sel?.tripLegCoverage && coverage.length > 0
        && !coverage.some(c => c.tripId === sel.tripLegCoverage.tripId && c.legId === sel.tripLegCoverage.legId)) {
      issues.push(`placeSelections[${i}].tripLegCoverage ${sel.tripLegCoverage.tripId}/${sel.tripLegCoverage.legId} is not within the offer's tripCoverage (${coverage.map(c => c.tripId + '/' + c.legId).join(', ')})`);
    }
  });

  if (issues.length > 0 && typeof test === 'function') {
    test(`Booking request placeSelections are consistent with the selected offer`, () => {
      throw new Error(`Pre-flight inconsistency — the booking request would not match the selected offer: ${issues.join('; ')}`);
    });
  } else if (issues.length === 0) {
    validationLogger(`[DEBUG] placeSelections pre-flight consistent with the selected offer (${ps.length} selection(s)).`);
  }
}

// #14/#15 fix — the `reservationId` env var (set by first-match in offers.js and
// KEPT across offers via its "already set → keep it" guard, offers.js:1642) goes
// stale in multi-offer flows (…_RETURN, ADD_TO_BOOKING): it can point to a
// reservationOfferPart of a DIFFERENT offer than the one being booked, which the
// #377 pre-flight then (correctly) rejects — and which drove the Bileto
// add-reservation 400 (cf. offers.js:1630). Re-derive it from the SELECTED offer
// at build time: honour the env var only when it IS a part of the selected
// offer; otherwise pick the part matching the chosen accommodation, else the
// first reservation part. No offer context → keep the env var (legacy behaviour).
function resolvePlaceSelectionReservationId(selectedAccommodation) {
  const envId = bru.getEnvVar("reservationId");
  const offer = parseEnvJson("offer", null);
  const parts = (offer && Array.isArray(offer.reservationOfferParts)) ? offer.reservationOfferParts : [];
  const partIds = parts.map(p => p?.id).filter(Boolean);
  if (partIds.length === 0) return envId;                  // no selected-offer context — leave as-is
  if (envId && partIds.includes(envId)) return envId;       // already a part of the booked offer — trust it

  const accType = selectedAccommodation?.accommodationType;
  let pick = null;
  if (accType) {
    pick = parts.find(p => Array.isArray(p.availablePlaces)
      && p.availablePlaces.some(pl => pl && pl.accommodationType === accType)) || null;
  }
  if (!pick) pick = parts.find(p => p?.id) || null;
  const newId = pick?.id;
  if (newId && newId !== envId) {
    validationLogger(`[DEBUG] placeSelection reservationId re-derived from the selected offer: '${envId || "(unset)"}' → '${newId}' (the env value was not a reservationOfferPart of the booked offer).`);
  }
  return newId || envId;
}

// #766 PR 2: the placeSelections with the seat preferences chosen at the
// offer step (and narrowed by GET /availabilities/preferences). Keeps the
// reservations they were asked for in __placePreferencesFor, for step 07.
function withSeatPreferences(selections, { keep = [], afterBooking = false } = {}) {
  const send = parseEnvJson("__placePreferencesSent", []);
  if (!Array.isArray(send) || send.length === 0) return selections;
  const { withPreferences } = require("./placeSelection.js");
  const out = withPreferences(selections, parseEnvJson("offer", null), send, parseEnvJson("bookingPassengerReferences", []) || []);
  const ids = out.filter((sel) => (sel?.accommodations || []).some((a) => (a?.placeProperties || []).some((p) => send.includes(p)))).map((sel) => sel.reservationId);
  bru.setEnvVar("__placePreferencesFor", JSON.stringify([...new Set([...keep, ...ids])]));
  if (ids.length === 0) {
    // #766 PR 5: with reservations added after the booking, they are asked then.
    if (afterBooking || !require("./offers.js").placeChoiceAfterBooking()) {
      validationLogger(`[WARNING] Seat preferences ${send.join(", ")}: no reservation of the offer is placed in the booking, so none is asked.`);
    }
  } else {
    validationLogger(`[INFO] Seat preferences ${send.join(", ")} asked for reservation(s) ${ids.join(", ")}.`);
  }
  return out;
}

/**
 * The placeSelections of the reservations 09 adds after the booking
 * (ADD_LATER, #766 PR 5): with the seat preferences, the places named on the
 * BOOKING place map and the reference place, as the booking's own get them.
 * The reservations already asked with preferences stay asked.
 */
function laterPlaceSelections(selections) {
  const np = require("./namedPlaces.js");
  const keep = parseEnvJson("__placePreferencesFor", []) || [];
  const nearby = bru.getEnvVar("placeSelectionFlow") === "AUTOMATIC_PLACE_SELECTION_NEARBY" ? parseEnvJson("nearbyReference", null) : null;
  return np.withReferencePlace(np.withNamedPlaces(withSeatPreferences(selections, { keep, afterBooking: true }), parseEnvJson("__namedPlaceChoices", null)), nearby);
}

// Function to handle place selections
function accommodationAndPlaceSelection() {
  validationLogger("[DEBUG] ➤ accommodationAndPlaceSelection");

  const requiresPlaceSelection = bru.getEnvVar("requiresPlaceSelection");
  const accommodationSelection = bru.getEnvVar("accommodationSelection");

  // Availability-aware picks produced by 08. GET Place Maps (one AVAILABLE place
  // per passenger). Their presence ALSO enables place selection, so a
  // SEATMAP_AT_OFFER scenario that did not set the legacy requiresPlaceSelection
  // flag still carries its chosen seats into the booking.
  const preselectedPlaces = parseEnvJson("preselectedPlaces", []);
  const hasPicks = Array.isArray(preselectedPlaces) && preselectedPlaces.length > 0;
  // #371: real accommodation captured from the selected offer's
  // availablePlaces (offers.js) - enables placeSelections for IRT/NJ
  // mandatory-reservation offers (BERTH included), not just the legacy
  // COUCHETTE hardcode.
  const selectedAccommodation = parseEnvJson("selectedAccommodation", null);
  const hasSelAcc = !!(selectedAccommodation?.accommodationType);

  if (requiresPlaceSelection !== true && requiresPlaceSelection !== "true"
      && accommodationSelection !== "COUCHETTE" && !hasPicks && !hasSelAcc) {
    bru.setEnvVar("placeSelections", JSON.stringify([]));
    return;
  }

  const tripLegCoverageArr = parseEnvJson("tripLegCoverage", []);
  const tripId = tripLegCoverageArr.length > 0 ? tripLegCoverageArr[0].tripId : "";
  const legId = tripLegCoverageArr.length > 0 ? tripLegCoverageArr[0].legId : "";
  const passengerRefsRaw = parseEnvJson("bookingPassengerReferences", []);
  const passengerRefs = Array.isArray(passengerRefsRaw) ? passengerRefsRaw : [];

  const placeSelection = {
    reservationId: resolvePlaceSelectionReservationId(selectedAccommodation),
    tripLegCoverage: { tripId, legId }
  };

  if (hasSelAcc) {
    // #371: the offer told us exactly which compartment is bookable - send
    // its real type/subType (e.g. COUCHETTE / COUCHETTE_COMFORT_4). #211:
    // selectedAccommodation may also carry a real placeProperties value
    // (e.g. gender-segregation MEN/LADIES/MIXED) harvested from the offer's
    // availablePlaces in offers.js — the spread below carries it through
    // as-is; nothing here is fabricated.
    placeSelection.accommodations = [{ passengerRefs, ...selectedAccommodation }];
  } else if (accommodationSelection === "COUCHETTE") {
    // Legacy fallback for providers whose offers carry no availablePlaces
    // accommodation detail (historical vendor-specific shape).
    placeSelection.accommodations = [{
      passengerRefs,
      accommodationType: accommodationSelection,
      accommodationSubType: "ANY_SEAT",
      placeProperties: ["MEN"]
    }];
  }

  if (hasPicks) {
    // One AVAILABLE place per passenger (shared with the post-booking path).
    placeSelection.places = placesForPassengers(preselectedPlaces, passengerRefs);
  } else if (requiresPlaceSelection === true || requiresPlaceSelection === "true") {
    // Back-compat: a single preselected coach/place → one SelectedPlace per
    // passenger (via the shared, schema-correct builder).
    placeSelection.places = placesForPassengers(
      [{ coachNumber: bru.getEnvVar("preselectedCoach"), placeNumber: bru.getEnvVar("preselectedPlace") }],
      passengerRefs
    );
  }

  // #669: one selection per reservation part when the offer gives one per
  // passenger; unchanged when one part holds everyone.
  const selections = require('./seatReservations.js').splitByReservation(placeSelection, parseEnvJson("offer", null));
  if (selections.length > 1) {
    validationLogger(`[INFO] Seats sent per reservation part: the offer has one reservation part per passenger, so ${selections.length} placeSelections (${selections.map((s) => s.reservationId).join(', ')}).`);
  }
  bru.setEnvVar("placeSelections", JSON.stringify(selections));
}

// Parse fulfillmentIds from env var (handles both array and JSON string)
function parseFulfillmentIds() {
  const raw = bru.getEnvVar('fulfillmentIds');
  try {
    return typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch (e) {
    return raw;
  }
}

// Function to create request body for refund offers
//
// Optional third arg `refundSpecifications` carries the OSDM v3.8
// RefundSpecification[] for partial refunds (issue #218). When passed as a
// non-empty array, OSCAR is scoping the refund to a subset of booking parts
// and/or passengers within a single fulfillment. Otherwise the body is the
// historical full-refund shape.
//
// When partial is armed we also TRIM `fulfillmentIds[]` down to the scoped
// fulfillment. Otherwise the provider sees:
//   fulfillmentIds      = every fulfillment in the booking
//   refundSpecifications = partial scope for ONE fulfillment
// and (correctly per OSDM) interprets the fulfillmentIds list as "refund all
// these in full". Paxone in particular ignores refundSpecifications as an
// unknown field on its current spec version, so the partial scope is then
// silently lost — see #218 follow-up.
function requestRefundOffersBody(overruleCode, refundDate = null, refundSpecifications = null) {
  validationLogger("[DEBUG] ➤ requestRefundOffersBody");

  let fulfillmentIds = parseFulfillmentIds();
  // Side-channel: when partial scope is resolved but the OSDM version doesn't
  // yet support refundSpecifications[] (Paxone on v3.5 today), 10.yml stashes
  // the target fulfillmentId here so we still trim fulfillmentIds[].
  const _scopeOnly = bru.getEnvVar("__partialRefundScopeFulfillmentId");
  const _hasSpec   = Array.isArray(refundSpecifications) && refundSpecifications.length > 0;
  if (_hasSpec || (_scopeOnly && String(_scopeOnly).length > 0)) {
    // Trim to the scoped fulfillment(s) only; preserve order.
    const wanted = new Set(
      _hasSpec
        ? refundSpecifications.map(s => s?.fulfillmentId).filter(Boolean).map(String)
        : String(_scopeOnly).split(",").filter(Boolean)
    );
    const trimmed = Array.isArray(fulfillmentIds)
      ? fulfillmentIds.filter(id => wanted.has(String(id)))
      : [];
    if (trimmed.length === 0) {
      // Fail safe: if the trim leaves nothing (env var was empty / mismatched)
      // fall back to just listing the scoped fulfillment(s) so the request is
      // at least internally consistent.
      fulfillmentIds = [...wanted];
    } else {
      // De-dupe while keeping the first occurrence — guards against legacy
      // duplicates from older bookings.js that pushed every fulfillment twice.
      const seen = new Set();
      fulfillmentIds = trimmed.filter(id => {
        const k = String(id);
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
    }
  }

  // #652: RefundOfferRequest requires fulfillmentIds. A request without them
  // (a booking that was not fulfilled in this run) used to go out as "{}" and
  // came back 400 with nothing to say why.
  if (!Array.isArray(fulfillmentIds) || fulfillmentIds.length === 0) {
    validationLogger("[ERROR] No fulfillment to refund: this run has not fulfilled the booking it refunds (fulfillmentIds is empty). The refund offer request is sent with an empty list and the provider is expected to refuse it.");
    fulfillmentIds = [];
  }
  const body = { fulfillmentIds };
  if (overruleCode != null) body.overruleCode = overruleCode;
  if (refundDate != null)   body.refundDate   = refundDate;
  if (Array.isArray(refundSpecifications) && refundSpecifications.length > 0) {
    body.refundSpecifications = refundSpecifications;
    // Log-audit round 2: the "armed" signal is flow-shaping (the tester
    // should see the request is a PARTIAL refund and what it scopes) →
    // compact [INFO]; the raw refundSpecifications JSON is structure
    // detail → [DEBUG]. The full body is also visible in the HTTP-traffic
    // viewer on the run page.
    const _scopeSummary = refundSpecifications.map(rs =>
      `fulfillment ${rs.fulfillmentId}` +
      (Array.isArray(rs.bookingPartIds) && rs.bookingPartIds.length ? `, ${rs.bookingPartIds.length} bookingPart(s)` : '') +
      (Array.isArray(rs.passengerIds)   && rs.passengerIds.length   ? `, ${rs.passengerIds.length} passenger(s)`   : '')
    ).join(' | ');
    validationLogger(`[INFO] Partial refund armed — fulfillmentIds scoped to [${fulfillmentIds.join(", ")}]; scope: ${_scopeSummary}`);
    validationLogger(`[DEBUG] refundSpecifications: ${JSON.stringify(refundSpecifications)}`);
  }

  bru.setEnvVar("requestRefundOffersBodyData", JSON.stringify(body));
}

// #959: the trip and criteria of the exchange offer request: the scenario's
// exchange trip when the parser built one (exchangeTripType), else the sale's;
// the exchange's criteria over the sale's.
function exchangeTripAndCriteria() {
  const own = bru.getEnvVar("exchangeTripType");
  let trip;
  // #1266: a sale without a trip is exchanged for offers without a trip.
  if (own === "NON_TRIP" || (own !== "SPECIFICATION" && own !== "SEARCH" && bru.getEnvVar("TripType") === "NON_TRIP")) {
    const sale = parseEnvJson('OfferCollectionRequest', null);
    const criteria = require('./nonTrip.js').exchangeNonTripCriteria(sale?.nonTripSearchCriteria, parseEnvJson('exchangeNonTrip', null));
    trip = { nonTripSearchCriteria: criteria };
  } else if (own === "SPECIFICATION") trip = { tripSpecifications: parseEnvJson('exchangeTripSpecifications') };
  else if (own === "SEARCH") trip = { tripSearchCriteria: parseEnvJson('exchangeTripSearchCriteria') };
  else if (bru.getEnvVar("TripType") === "SPECIFICATION") trip = { tripSpecifications: parseEnvJson('offerTripSpecifications') };
  else trip = { tripSearchCriteria: parseEnvJson('offerTripSearchCriteria') };
  let criteria = parseEnvJson('offerSearchCriteria');
  const asked = parseEnvJson('exchangeOfferSearchCriteria', null);
  if (asked && typeof asked === 'object') {
    criteria = { ...(criteria && typeof criteria === 'object' ? criteria : {}), ...asked };
    validationLogger("[INFO] 🔁 Exchange offer criteria: " + JSON.stringify(asked) + " over the sale's.");
  }
  return { trip, criteria };
}

// Function to create request body for exchange offers
function requestExchangeOffersBody(overruleCode) {
  validationLogger("[DEBUG] ➤ requestExchangeOffersBody");

  // Build anonymousPassengerSpecifications dynamically from offerPassengerSpecifications
  // so multi-passenger exchange scenarios send one entry per passenger.
  // Previously hardcoded to index 0 only — any additional passengers were silently dropped.
  let anonymousPassengerSpecifications;
  try {
    const passengerSpecs = passengersWithCardIssuers('offerPassengerSpecifications');
    if (!Array.isArray(passengerSpecs) || passengerSpecs.length === 0) {
      throw new Error('offerPassengerSpecifications is empty or not an array');
    }
    anonymousPassengerSpecifications = passengerSpecs.map(function(spec, i) {
      // #1045: a transportable goes as the offer request sent it, without a person's data.
      if (isTransportable(spec.type)) return transportableSpec(spec.externalRef || String(i + 1).padStart(5, '0'), spec.type, spec.cards);
      const updateGender = bru.getEnvVar('updateGender_' + i);
      const entry = {
        externalRef: spec.externalRef || String(i + 1).padStart(5, '0'),
        dateOfBirth: bru.getEnvVar('updateDateOfBirth_' + i) || spec.dateOfBirth || null,
        type: spec.type || "PERSON"
      };
      // #649: an age only when the scenario gives one. `age: 0` next to the
      // date of birth made a provider price every passenger as a child.
      if (spec.age != null) entry.age = spec.age;
      if (updateGender != null) entry.gender = updateGender;
      // #597: the passenger's reduction cards go with the exchange too.
      if (Array.isArray(spec.cards) && spec.cards.length > 0) entry.cards = spec.cards;
      return entry;
    });
    validationLogger("[DEBUG] Built anonymousPassengerSpecifications for " + passengerSpecs.length + " passenger(s)");
  } catch (_e) {
    validationLogger('[WARNING] requestExchangeOffersBody: could not build passenger specs from offerPassengerSpecifications (' + _e.message + ') — falling back to single-passenger');
    const updateGender_0 = bru.getEnvVar('updateGender_0');
    anonymousPassengerSpecifications = [{
      externalRef: "00001",
      dateOfBirth: bru.getEnvVar('updateDateOfBirth_0'),
      type: "PERSON",
      ...(updateGender_0 != null && { gender: updateGender_0 })
    }];
  }

  // #748: the trip goes as the sale asked it. A trip specification used to go
  // as a null tripSearchCriteria, which a provider can only refuse.
  // #959: a scenario's exchange block names another trip, day or criteria.
  const { trip, criteria } = exchangeTripAndCriteria();
  const body = {
    fulfillmentIds: parseFulfillmentIds(),
    ...trip,
    offerSearchCriteria: criteria,
    anonymousPassengerSpecifications,
    ...(overruleCode != null && { overruleCode })
  };

  validationLogger("[DEBUG] Request Exchange Offers Body: " + JSON.stringify(body));
  bru.setEnvVar("requestExchangeOffersBodyData", JSON.stringify(body));
}

// Function to create request body for exchange operations
function requestExchangeOperationsBody() {
  validationLogger("[DEBUG] ➤ requestExchangeOperationsBody");

  const body = {
    exchangeOffers: [{
      offerId: bru.getEnvVar('exchangeOffersOfferId'),
      passengerRefs: parseEnvJson('bookingPassengerReferences')
    }]
  };

  validationLogger("[DEBUG] Request Exchange Operations Body: " + JSON.stringify(body));
  bru.setEnvVar("requestExchangeOperationsBodyData", JSON.stringify(body));
}

// Expose to global for convenience in eval/require loader flows
try {
  Object.assign(globalThis, module.exports);
} catch (e) {
  // no-op
}