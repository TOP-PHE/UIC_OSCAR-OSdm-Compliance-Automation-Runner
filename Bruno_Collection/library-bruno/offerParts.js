/*
Copyright UIC, Union Internationale des Chemins de fer
Licensed under the Apache License, Version 2.0 (the "License");
http://www.apache.org/licenses/LICENSE-2.0
*/

/**
 * offerParts.js — the checks of the parts of the offer a sale goes on with.
 *
 * `01. POST Get Offer` chooses an offer (postOfferResponse() in offers.js) and
 * then looks at what it is made of:
 *
 *   validateOfferParts    the prices of the parts against the summary's
 *                         minimal price, the summary's flexibility against
 *                         the products', the trip the offer covers, one
 *                         currency, and what the parts ask of the passengers
 *                         (requestedInformation);
 *   validateAdmissions    each admission: dates, price, passengers, the
 *                         reservations and ancillaries it names;
 *   validateReservations  each reservation: price, places, availability;
 *   validateAncillaries   each ancillary;
 *
 * and, for the three kinds of part, their after-sales conditions.
 *
 * The functions were part of offers.js until #1728 and were moved as they
 * were. offers.js calls them and still exports the four above. They keep for
 * the next steps what they kept there: the prices by kind of part, the ids of
 * the parts and the sum of the after-sales fees of the scenario's own kind.
 *
 * Not in strict mode: offers.js is not, and the code is as it was there.
 */
require('./displays.js');
const { bruTest: test, expectTypeOrNull, expectScale } = require('./testCapture.js');
const { OSDM_PASSENGER_TYPES, checkExtensibleCode } = require('./osdmEnums.js');
const { parseEnvJson } = require('./envUtils.js');
const { processRequestedInformation } = require('./requestedInformation.js');
const { deriveOfferFlexibilityFromProducts } = require('./offerFlexibility.js');

module.exports = {
  validateOfferParts,
  validateAdmissions,
  validateReservations,
  validateAncillaries,
};

// Offer Parts validation
function logMinimalBelowAllParts(minimalPrice, sumPartsPrice) {
  if (minimalPrice < sumPartsPrice) {
    validationLogger(`[INFO] Offer minimalPrice (${minimalPrice}) is below the sum of all listed parts (${sumPartsPrice}): expected when some reservations or ancillaries are optional.`);
  }
}

function checkOverallFlexibility(selectedOffer) {
  // Flexibility of the summary (#223, #650). OSDM 3.8 OfferSummary: the
  // overall values "best represent this offer … this does not imply that these
  // values exactly apply to all parts of the offer". So the summary need not be
  // the most restrictive product (a FULL_FLEXIBLE admission with a
  // NON_FLEXIBLE reservation may be summed up FULL_FLEXIBLE). It should be the
  // flexibility of one of the products: that passes as a check; one no product
  // has is a warning line; a difference from the most restrictive one is
  // information. When offerSummary is absent (optional) the derived value is
  // logged.
  const productFlex = Array.from(new Set((selectedOffer?.products || []).map(p => p.flexibility).filter(Boolean)));
  const derivedFlex = deriveOfferFlexibilityFromProducts(selectedOffer);
  const overallFlex = selectedOffer.offerSummary?.overallFlexibility;

  if (overallFlex) {
    validationLogger(`[DEBUG] productFlex: ${productFlex.join(", ")}, derived (most restrictive): ${derivedFlex}`);
    if (productFlex.length === 0 || productFlex.includes(overallFlex)) {
      test(`Offer overallFlexibility consistency - overallFlex: ${overallFlex}, derived (most restrictive): ${derivedFlex}`, () => {
        validationLogger(`[DEBUG] overallFlexibility ${overallFlex} is the flexibility of a product of the offer`);
      });
      if (derivedFlex && overallFlex !== derivedFlex) {
        validationLogger(`[INFO] offerSummary.overallFlexibility is "${overallFlex}", the most restrictive product is "${derivedFlex}" (product flexibilities: ${productFlex.join(", ")}). OSDM lets the summary give the value that best represents the offer.`);
      }
    } else {
      validationLogger(`[WARNING] Offer overallFlexibility consistency - offerSummary.overallFlexibility says "${overallFlex}", which none of the offer's products has (product flexibilities: ${productFlex.join(", ")}).`);
    }
  } else {
    validationLogger(`[INFO] offerSummary absent — overall flexibility derived from products [${productFlex.join(", ")}] → most restrictive = ${derivedFlex}`);
  }
}

function validateOfferParts(selectedOffer) {
  validationLogger("[DEBUG] ➤ validateOfferParts");

  const admissionParts = selectedOffer.admissionOfferParts || [];
  const reservationParts = selectedOffer.reservationOfferParts || [];
  const ancillaryParts = selectedOffer.ancillaryOfferParts || [];

  const sumPrice = parts => parts.reduce((sum, p) => sum + (p.price?.amount || 0), 0);

  // Collect all referenced ancillary IDs from admissionOfferParts
  const referencedAncillaryIds = new Set();
  admissionParts.forEach(admissionPart => {
    const ancillaries = admissionPart.ancillaries || [];
    ancillaries.forEach(ancillary => {
      const ancillaryRefs = ancillary.ancillaryGroup?.ancillaryRefs || [];
      ancillaryRefs.forEach(ref => {
        if (ref.id) {
          referencedAncillaryIds.add(ref.id);
        }
      });
    });
  });

  // Filter ancillaryParts to only those that are referenced
  const referencedAncillaryParts = ancillaryParts.filter(part => referencedAncillaryIds.has(part.id));

  // Stock referenced ancillary IDs in environment
  bru.setEnvVar("referencedAncillaryIds", JSON.stringify([...referencedAncillaryIds]));

  const admissionPrice = sumPrice(admissionParts);
  const reservationPrice = sumPrice(reservationParts);
  const ancillaryPrice = sumPrice(referencedAncillaryParts);

  validationLogger(`[DEBUG] Admission parts price: ${admissionPrice}`);
  validationLogger(`[DEBUG] Reservation parts price: ${reservationPrice}`);
  validationLogger(`[DEBUG] Ancillary parts price: ${ancillaryPrice}`);

  const offerParts = [...admissionParts, ...reservationParts, ...referencedAncillaryParts];

  const minimalPrice = selectedOffer.offerSummary?.minimalPrice?.amount || 0;
  bru.setEnvVar("minimalPrice", minimalPrice);
  bru.setEnvVar("admissionPartsPrice", admissionPrice);
  bru.setEnvVar("reservationPartsPrice", reservationPrice);
  bru.setEnvVar("ancillaryPartsPrice", ancillaryPrice);

  const sumPartsPrice = sumPrice(offerParts);

  // #613 F11: the minimal price is what the offer costs at least, so it covers
  // the admissions. It used to be compared with the sum of every part, which
  // adds optional reservations and ancillaries and failed conformant offers.
  // OSDM gives no formula beyond that, so the full sum is only logged.
  test(`Offer minimalPrice >= sum of admission parts price - minimalPrice: ${minimalPrice}, admissions: ${admissionPrice}`, function () {
    validationLogger(`[DEBUG] Offer minimalPrice ${minimalPrice}; admissions ${admissionPrice}; all listed parts ${sumPartsPrice}`);
    expect(minimalPrice).to.be.at.least(admissionPrice);
  });
  logMinimalBelowAllParts(minimalPrice, sumPartsPrice);

  checkOverallFlexibility(selectedOffer);

  // capture coveredTripId if value exists
  const coveredTripId = selectedOffer.tripCoverage?.coveredTripId;
  if (coveredTripId !== undefined && coveredTripId !== null) {
    validationLogger(`[DEBUG] Covered Trip ID: ${coveredTripId}`);
    bru.setEnvVar("coveredTripId", coveredTripId);
  }

  // #251: the offer→trip link. `tripCoverage` is OPTIONAL on an offer part, but
  // when present OSDM requires `coveredTripId` (TripCoverage.required=[coveredTripId]).
  // Assert it when tripCoverage exists; WARN (not fail) when the offer carries no
  // tripCoverage at all, since clients then have to derive the link from offerParts
  // (the spec recommends returning coveredTripId at offer level for a single, optimal link).
  if (selectedOffer.tripCoverage) {
    test(`Offer tripCoverage.coveredTripId is present (OSDM: TripCoverage.coveredTripId required)`, () => {
      expect(selectedOffer.tripCoverage.coveredTripId, "tripCoverage present but coveredTripId missing/empty")
        .to.be.a("string").and.not.be.empty;
    });
  } else if (!require("./nonTrip.js").isNonTripSale()) {
    // #1258: a non-trip offer covers no trip, on purpose.
    validationLogger(`[WARNING] Offer has no tripCoverage — no offer-level coveredTripId; clients must derive the offer↔trip link from offerParts (recommended: return tripCoverage.coveredTripId). (#251)`);
  }

  // Validate tripCoverage.coveredLegIds are non-empty strings (if present)
  const coveredLegIds = selectedOffer.tripCoverage?.coveredLegIds || [];
  if (coveredLegIds.length > 0) {
    test(`Offer tripCoverage.coveredLegIds are non-empty strings - count: ${coveredLegIds.length}`, function () {
      validationLogger(`[DEBUG] tripCoverage.coveredLegIds: ${JSON.stringify(coveredLegIds)}`);
      coveredLegIds.forEach((legId, idx) => {
        expect(legId, `coveredLegIds[${idx}] should be a string`).to.be.a("string");
      });
    });
  }

  // A8: Currency consistency — all offer part prices must use the same currency as offerSummary
  const _summaryCurrency = selectedOffer.offerSummary?.minimalPrice?.currency;
  if (_summaryCurrency) {
    ['admissionOfferParts', 'reservationOfferParts', 'ancillaryOfferParts'].forEach(partType => {
      (selectedOffer[partType] || []).forEach((part, pi) => {
        if (part.price?.currency) {
          test(`${partType}[${pi}].price.currency matches offerSummary currency (expected: ${_summaryCurrency}, actual: ${part.price.currency})`, () => {
            expect(part.price.currency).to.eql(_summaryCurrency,
              `Currency mismatch in ${partType}[${pi}]: expected ${_summaryCurrency}, got ${part.price.currency}`);
          });
        }
      });
    });
    validationLogger(`[DEBUG] A8 currency consistency checked for all offer parts against summaryCurrency=${_summaryCurrency}`);
  }

  // RI (#258): for each offer part carrying requestedInformation — assert it is
  // statically conformant (Phase 1/3b: type, grammar, index range), evaluate it
  // against the passenger data OSCAR will send, and AUTO-PROVIDE any missing
  // demanded fields so the happy flow completes (Phase 3a, default on). A
  // negative probe (Phase 3c) disables auto-feed to test the provider's error.
  const _riReadJson = (name) => {
    const raw = bru.getEnvVar(name);
    if (raw === null || raw === undefined || raw === '') return [];
    try { return typeof raw === 'string' ? JSON.parse(raw) : raw; } catch (_e) { return []; }
  };
  // #1266: the lost card the booking will give counts as given.
  const _lostItems = require('./lostItems.js');
  const _riSpecs = _lostItems.withLostCard(_riReadJson('offerPassengerSpecifications'), _lostItems.scenarioLostCard());
  let _riAdditional = _riReadJson('passengerAdditionalData');
  const _riCount = Number(bru.getEnvVar('offerPassengerNumber')) || _riAdditional.length || 0;
  const _riProbe = String(bru.getEnvVar('requestedInformationProbe') || 'off').toLowerCase();
  const _riMode = (_riProbe === 'omit' || _riProbe === 'invalid') ? _riProbe : 'autofeed';
  const _riAssert = (name, ok, msg) => test(name, () => { expect(ok, msg).to.be.true; });
  const _riLog = (lvl, msg) => validationLogger(`[${lvl}] ${msg}`);
  const _riAutoFed = [];
  const _riProbeTargets = [];
  let _riChanged = false;

  ['admissionOfferParts', 'reservationOfferParts', 'ancillaryOfferParts'].forEach(partType => {
    (selectedOffer[partType] || []).forEach((part, pi) => {
      const ri = part?.requestedInformation;
      if (ri === undefined || ri === null || ri === '') return;
      const out = processRequestedInformation({
        expr: ri,
        tag: `${partType}[${pi}]`,
        additional: _riAdditional,
        specs: _riSpecs,
        passengerCount: _riCount,
        mode: _riMode,
        assert: _riAssert,
        log: _riLog,
      });
      // autofeed (provided) and negative probe (probeTargets) both mutate the data.
      if (out.provided.length || (out.probeTargets?.length)) {
        _riAdditional = out.additional;
        _riChanged = true;
      }
      out.provided.forEach(p => _riAutoFed.push({ index: p.index, scenarioField: p.scenarioField }));
      (out.probeTargets || []).forEach(t => _riProbeTargets.push(t));
    });
  });

  if (_riChanged) {
    bru.setEnvVar('passengerAdditionalData', JSON.stringify(_riAdditional));
    // The PATCH step is skipped when no passenger update was configured; auto-fed
    // (or deliberately probed) values must actually be sent, so re-enable it.
    if (String(bru.getEnvVar('skipPatchPassengerRequest')) === 'true') {
      bru.setEnvVar('skipPatchPassengerRequest', 'false');
    }
  }
  if (_riAutoFed.length) bru.setEnvVar('requestedInfoAutoFed', JSON.stringify(_riAutoFed));
  if (_riProbeTargets.length) bru.setEnvVar('requestedInfoProbeTargets', JSON.stringify(_riProbeTargets));
}

/**
 * The checks of one after-sales condition of an offer part: the same for an
 * admission, a reservation and an ancillary. One function since #1728; the
 * three validators below each held these lines. It is called inside the
 * part's own check, so an expectation that fails here fails that check, and
 * the conditions after it are not read.
 *
 * The third argument is the sum of the fees counted so far for the sale. The
 * fee of this condition is added to it when the condition is of the
 * scenario's own after-sales kind; the sum is then kept in the environment.
 * The sum is returned in either case.
 */
function checkAfterSalesCondition(condition, condIndex, admissionReservationAncillaryOfferPartsAftersalesConditions) {
  // Validate condition type
  expect(condition.condition, `afterSalesCondition[${condIndex}].condition should exist`).to.exist;
  expect(condition.condition, `afterSalesCondition[${condIndex}].condition should be REFUND, EXCHANGE or PLACE_CHANGE (OSDM: AfterSaleConditionType)`).to.be.oneOf(['REFUND', 'EXCHANGE', 'PLACE_CHANGE']);
  validationLogger(`[DEBUG] afterSalesCondition[${condIndex}].condition: ${condition.condition}`);

  // Validate validFrom
  if (condition.validFrom) {
    const validFromDate = new Date(condition.validFrom);
    if (!Number.isNaN(validFromDate.getTime())) {
      expect(condition.validFrom, `afterSalesCondition[${condIndex}].validFrom should be a valid date`).to.be.a('string');
      validationLogger(`[DEBUG] afterSalesCondition[${condIndex}].validFrom: ${condition.validFrom}`);
    } else {
      validationLogger(`[WARNING] afterSalesCondition[${condIndex}].validFrom has invalid date format: ${condition.validFrom}`);
    }
  }

  // Validate validUntil
  if (condition.validUntil) {
    const validUntilDate = new Date(condition.validUntil);
    if (!Number.isNaN(validUntilDate.getTime())) {
      expect(condition.validUntil, `afterSalesCondition[${condIndex}].validUntil should be a valid date`).to.be.a('string');
      validationLogger(`[DEBUG] afterSalesCondition[${condIndex}].validUntil: ${condition.validUntil}`);
    } else {
      validationLogger(`[WARNING] afterSalesCondition[${condIndex}].validUntil has invalid date format: ${condition.validUntil}`);
    }
  }

  // Validate afterSaleFee structure
  if (condition.afterSaleFee) {
    expect(condition.afterSaleFee, `afterSalesCondition[${condIndex}].afterSaleFee should exist`).to.be.an('object');
    expect(condition.afterSaleFee.currency, `afterSalesCondition[${condIndex}].afterSaleFee.currency should exist`).to.exist;
    expect(condition.afterSaleFee.amount, `afterSalesCondition[${condIndex}].afterSaleFee.amount should be a number`).to.be.a('number');
    expectScale(condition.afterSaleFee.scale, `afterSalesCondition[${condIndex}].afterSaleFee.scale should be a number, null or absent (nullable per OSDM)`);
    validationLogger(`[DEBUG] afterSalesCondition[${condIndex}].afterSaleFee: ${condition.afterSaleFee.amount} ${condition.afterSaleFee.currency}`);

    const scenarioType = bru.getEnvVar("scenarioType") || "";
    // The fee counts when the condition is for the scenario's own after-sales kind.
    if ((scenarioType.includes("REFUND") && condition.condition === "REFUND") ||
        (scenarioType.includes("EXCHANGE") && condition.condition === "EXCHANGE")) {
      admissionReservationAncillaryOfferPartsAftersalesConditions += condition.afterSaleFee.amount;
      bru.setEnvVar("admissionReservationAncillaryOfferPartsAftersalesConditions", admissionReservationAncillaryOfferPartsAftersalesConditions);
    }
  } else {
    validationLogger(`[WARNING] afterSalesCondition[${condIndex}].afterSaleFee is missing`);
  }
  return admissionReservationAncillaryOfferPartsAftersalesConditions;
}

// Admission validation
function validateAdmissions(selectedOffer) {
  validationLogger("[DEBUG] ➤ validateAdmissions");

  const overallFlex = selectedOffer.offerSummary?.overallFlexibility;
  const admissionParts = selectedOffer.admissionOfferParts || [];
  const reservationParts = selectedOffer.reservationOfferParts || [];
  const ancillaryParts = selectedOffer.ancillaryOfferParts || [];
  const _idsRaw1 = bru.getEnvVar("admissionReservationAncillaryOfferPartsIds");
  const admissionReservationAncillaryOfferPartsIds = Array.isArray(_idsRaw1) ? _idsRaw1 : JSON.parse(_idsRaw1 || "[]");
  let admissionReservationAncillaryOfferPartsAftersalesConditions = Number(bru.getEnvVar("admissionReservationAncillaryOfferPartsAftersalesConditions") || 0);

  if (admissionParts.length > 0) {
    admissionParts.forEach((admission, i) => {
      validationLogger(`[DEBUG] Validating admissionOfferParts ${i + 1} id=${admission.id}`);
      admissionReservationAncillaryOfferPartsIds.push(admission.id);
      bru.setEnvVar("admissionReservationAncillaryOfferPartsIds", admissionReservationAncillaryOfferPartsIds);

      // Determine business type of admission (NRT / IRT)
      let type = "NRT"; // Default: Non Reserved Ticket
      if (admission.isReservationRequired && Array.isArray(admission.reservations) && admission.reservations.length > 0) type = "IRT";

      // #613 F15: logged, not a check — the value is computed here, so a check
      // on it could never fail.
      validationLogger(`[DEBUG] AdmissionOfferPart ${i + 1} business type: ${type}`);

      // validFrom is a valid date
      if (admission.validFrom) {
        const validFrom = new Date(admission.validFrom);
        test(`AdmissionOfferPart ${i + 1} validFrom is a valid date - validFrom: ${admission.validFrom}`, function () {
          validationLogger(`[DEBUG] AdmissionOfferPart ${i + 1} validFrom: ${admission.validFrom}`);
          expect(!Number.isNaN(validFrom.getTime()), "validFrom should be a valid ISO date").to.be.true;
        });
      }

      // validUntil is optional in OSDM; when present it is in the future (#613 F11).
      if (admission.validUntil != null) {
        const validUntil = new Date(admission.validUntil);
        test(`AdmissionOfferPart ${i + 1} validUntil is in the future - validUntil: ${admission.validUntil}`, function () {
          validationLogger(`[DEBUG] AdmissionOfferPart ${i + 1} validUntil is in the future - validUntil: ${admission.validUntil}`);
          expect(validUntil.getTime()).to.be.above(require('./providerClock.js').providerNowMs());
        });
      } else {
        validationLogger(`[DEBUG] AdmissionOfferPart ${i + 1} validUntil absent (optional in OSDM) → check skipped`);
      }

      // price structure is valid
      test(`AdmissionOfferPart ${i + 1} price structure is valid - amount: ${admission.price?.amount}, currency: ${admission.price?.currency}`, function () {
        validationLogger(`[DEBUG] AdmissionOfferPart ${i + 1} price: ${admission.price?.amount} ${admission.price?.currency}`);
        expect(admission.price, "price should exist").to.be.an("object");
        expect(admission.price.amount, "price.amount should be a number >= 0").to.be.a("number").and.at.least(0);
        expect(admission.price.currency, "price.currency should exist").to.exist.and.be.a("string");
        expectScale(admission.price.scale, "price.scale should be a number, null or absent (nullable per OSDM)");
      });

      // offerMode is defined
      if (admission.offerMode) {
        test(`AdmissionOfferPart ${i + 1} offerMode is a known value - offerMode: ${admission.offerMode}`, function () {
          validationLogger(`[DEBUG] AdmissionOfferPart ${i + 1} offerMode: ${admission.offerMode}`);
          expect(admission.offerMode).to.be.oneOf(["INDIVIDUAL", "COLLECTIVE"]);
        });
      }

      // #601: minGroupItemsToBeBooked / maxGroupItemsToBeBooked belong to the
      // admission's reservation relations (admission.reservations[]), not to
      // the admission: they were read here, where OSDM never puts them, so the
      // checks never ran. The relations are checked when the reservations are
      // chosen (handleOptionalReservationSelections, seatReservations.js).

      // appliedPassengerTypes each has a type and passengerRef
      const appliedPassengerTypes = admission.appliedPassengerTypes || [];
      if (appliedPassengerTypes.length > 0) {
        test(`AdmissionOfferPart ${i + 1} appliedPassengerTypes are valid - count: ${appliedPassengerTypes.length}`, function () {
          validationLogger(`[DEBUG] AdmissionOfferPart ${i + 1} appliedPassengerTypes count: ${appliedPassengerTypes.length}`);
          appliedPassengerTypes.forEach((apt, aptIdx) => {
            expect(apt.passengerRef, `appliedPassengerTypes[${aptIdx}].passengerRef should exist`).to.be.a("string");
          });
        });
        // type: ActualPassengerType is an extensible OSDM code list (#613 F4).
        // FAIL only when missing or not text; a value outside the listed ones
        // (a provider's own code such as 'A') is a WARNING.
        appliedPassengerTypes.forEach((apt, aptIdx) => {
          checkExtensibleCode({ test, expect, log: validationLogger },
            `AdmissionOfferPart ${i + 1} appliedPassengerTypes[${aptIdx}].type`, apt.type, OSDM_PASSENGER_TYPES, 'PassengerType');
        });
      }

      // isReusable is a boolean (if present)
      if (admission.isReusable !== undefined) {
        test(`AdmissionOfferPart ${i + 1} isReusable is a boolean or null - isReusable: ${admission.isReusable}`, function () {
          validationLogger(`[DEBUG] AdmissionOfferPart ${i + 1} isReusable: ${admission.isReusable}`);
          expectTypeOrNull(admission.isReusable, "boolean", "isReusable should be a boolean or null (nullable per OSDM)");
        });
      }

      // passengerRefs: at least one
      const passengerRefs = admission.passengerRefs || [];
      test(`AdmissionOfferPart ${i + 1} passengerRefs has at least one entry`, function () {
        validationLogger(`[DEBUG] AdmissionOfferPart ${i + 1} passengerRefs: ${JSON.stringify(passengerRefs)}`);
        expect(passengerRefs.length).to.be.above(0);
      });

      // Validate linkage to reservationOfferParts (handles both Paxone: reservationsGroup.reservationsRefs and Turnit: reservationGroup.reservationRefs)
      const reservationsRefs = admission?.reservations?.flatMap(r =>
        r.reservationGroup?.reservationRefs || r.reservationsGroup?.reservationsRefs || []
      ) || [];
      if (reservationsRefs.length > 0) {
        test(`Reservation linkage in admission with id ${admission.id}, reservationsRef ids should match reservationOfferParts ids`, () => {
          reservationsRefs.forEach(ref => {
            const found = reservationParts.some(r => r.id === ref.id);
            validationLogger(`[DEBUG] reservationsRef.id : ${ref.id} → match in reservationOfferParts : ${found}`);
            expect(found, `reservationOfferParts should contain id ${ref.id}`).to.eql(true);
          });
        });
      } else {
        validationLogger(`[DEBUG] No reservationsRefs found for admission id=${admission.id} → test skipped`);
      }

      // Validate linkage to ancillaryOfferParts
      const ancillaryRefs = admission?.ancillaries?.flatMap(r => r.ancillaryGroup?.ancillaryRefs || []) || [];
      if (ancillaryRefs.length > 0) {
        test(`Ancillary linkage in admission with id ${admission.id}, ancillaryRef ids should match ancillaryOfferParts ids`, () => {
          ancillaryRefs.forEach(ref => {
            const found = ancillaryParts.some(a => a.id === ref.id);
            validationLogger(`[DEBUG] ancillaryRef.id : ${ref.id} → match in ancillaryOfferParts : ${found}`);
            expect(found, `ancillaryOfferParts should contain id ${ref.id}`).to.eql(true);
          });
        });
      } else {
        validationLogger(`[DEBUG] No ancillaryRefs found for admission id=${admission.id} → test skipped`);
      }

      // Validate afterSalesConditions structure
      if (Array.isArray(admission.afterSalesConditions) && admission.afterSalesConditions.length > 0) {
        test(`Admission part ${i + 1} afterSalesConditions validity`, () => {
          validationLogger(`[DEBUG] AdmissionOfferPart ${i + 1} has ${admission.afterSalesConditions.length} afterSalesCondition(s)`);

          admission.afterSalesConditions.forEach((condition, condIndex) => {
            validationLogger(`[DEBUG] Validating afterSalesCondition[${condIndex}] for admission ${admission.id}`);

            admissionReservationAncillaryOfferPartsAftersalesConditions = checkAfterSalesCondition(condition, condIndex, admissionReservationAncillaryOfferPartsAftersalesConditions);
          });
        });
      } else {
        validationLogger(`[DEBUG] No afterSalesConditions found for admission id=${admission.id} → test skipped`);
      }

      // #387: context only — was the SECOND of three rows for one root cause;
      // the verdict row is owned by ensureYesWhenRefundOrExchangeSelected.
      if (overallFlex === "FULL_FLEXIBLE" || overallFlex === "SEMI_FLEXIBLE") {
        const scenarioType = bru.getEnvVar("scenarioType") || "";
        if (scenarioType.includes("REFUND")) {
          validationLogger(`[DEBUG] Admission part ${i + 1} refundable : ${admission.refundable} (verdict: scenario-vs-offer row)`);
        } else if (scenarioType.includes("EXCHANGE")) {
          validationLogger(`[DEBUG] Admission part ${i + 1} exchangeable : ${admission.exchangeable} (verdict: scenario-vs-offer row)`);
        }
      }
    });
  } else {
    validationLogger(`[DEBUG] No admissionOfferParts found for offer.id : ${selectedOffer.offerId} → test skipped`);
  }
}

// Reservation validation
function validateReservations(selectedOffer) {
  validationLogger("[DEBUG] ➤ validateReservations");

  const reservationParts = selectedOffer.reservationOfferParts || [];
  const ancillaryParts = selectedOffer.ancillaryOfferParts || [];
  const _idsRaw2 = bru.getEnvVar("admissionReservationAncillaryOfferPartsIds");
  const admissionReservationAncillaryOfferPartsIds = Array.isArray(_idsRaw2) ? _idsRaw2 : JSON.parse(_idsRaw2 || "[]");
  let admissionReservationAncillaryOfferPartsAftersalesConditions = Number(bru.getEnvVar("admissionReservationAncillaryOfferPartsAftersalesConditions") || 0);

  if (reservationParts.length > 0) {
    reservationParts.forEach((reservation, i) => {
      validationLogger(`[DEBUG] Validating reservationOfferParts ${i + 1} id : ${reservation.id}`);
      admissionReservationAncillaryOfferPartsIds.push(reservation.id);
      bru.setEnvVar("admissionReservationAncillaryOfferPartsIds", admissionReservationAncillaryOfferPartsIds);

      // price structure is valid
      test(`ReservationOfferPart ${i + 1} price structure is valid - amount: ${reservation.price?.amount}, currency: ${reservation.price?.currency}`, function () {
        validationLogger(`[DEBUG] ReservationOfferPart ${i + 1} price: ${reservation.price?.amount} ${reservation.price?.currency}`);
        expect(reservation.price, "price should exist").to.be.an("object");
        expect(reservation.price.amount, "price.amount should be a number >= 0").to.be.a("number").and.at.least(0);
        expect(reservation.price.currency, "price.currency should exist").to.exist.and.be.a("string");
        expectScale(reservation.price.scale, "price.scale should be a number, null or absent (nullable per OSDM)");
      });

      // refundable and exchangeable are valid OSDM values
      test(`ReservationOfferPart ${i + 1} refundable is a valid value - refundable: ${reservation.refundable}`, function () {
        validationLogger(`[DEBUG] ReservationOfferPart ${i + 1} refundable: ${reservation.refundable}`);
        expect(reservation.refundable).to.be.oneOf(["YES", "NO", "WITH_CONDITION"]);
      });
      test(`ReservationOfferPart ${i + 1} exchangeable is a valid value - exchangeable: ${reservation.exchangeable}`, function () {
        validationLogger(`[DEBUG] ReservationOfferPart ${i + 1} exchangeable: ${reservation.exchangeable}`);
        expect(reservation.exchangeable).to.be.oneOf(["YES", "NO", "WITH_CONDITION"]);
      });

      // offerMode is a known OSDM value (if present)
      if (reservation.offerMode) {
        test(`ReservationOfferPart ${i + 1} offerMode is a known value - offerMode: ${reservation.offerMode}`, function () {
          validationLogger(`[DEBUG] ReservationOfferPart ${i + 1} offerMode: ${reservation.offerMode}`);
          expect(reservation.offerMode).to.be.oneOf(["INDIVIDUAL", "COLLECTIVE"]);
        });
      }

      // passengerRefs: at least one
      const reservationPassengerRefs = reservation.passengerRefs || [];
      test(`ReservationOfferPart ${i + 1} passengerRefs has at least one entry`, function () {
        validationLogger(`[DEBUG] ReservationOfferPart ${i + 1} passengerRefs: ${JSON.stringify(reservationPassengerRefs)}`);
        expect(reservationPassengerRefs.length).to.be.above(0);
      });

      // Available Places: structure + tripLegCoverage shape. #379: the former
      // hard `oneOf` on accommodationType was provider-UNFAIR — AccommodationType
      // is an x-extensible-enum, so a value outside the base list is LEGAL
      // (custom code) and must not fail the run. The membership check moved to
      // an R9 conformance-nuance WARNING below; accommodationSubType is an OPEN
      // code list (no base enum), so it gets no membership check at all.
      const availablePlaces = reservation.availablePlaces || [];
      if (availablePlaces.length > 0) {
        test(`Reservation part ${i + 1} availablePlaces is an array and contains accommodationType and numericAvailability`, () => {
          validationLogger(`[DEBUG] availablePlaces count : ${availablePlaces.length}`);
          expect(Array.isArray(availablePlaces)).to.eql(true);
          availablePlaces.forEach((place, pIndex) => {
            validationLogger(`[DEBUG] availablePlaces[${pIndex}] accommodationType : ${place.accommodationType}, numericAvailability : ${place.numericAvailability}`);
            expect(typeof place.accommodationType).to.eql("string");
            expectTypeOrNull(place.numericAvailability, "number", `availablePlaces[${pIndex}].numericAvailability should be a number or null (nullable per OSDM)`);
            // tripLegCoverage structure (if present)
            if (place.tripLegCoverage) {
              expect(place.tripLegCoverage.tripId, `availablePlaces[${pIndex}].tripLegCoverage.tripId should be a string`).to.be.a("string");
              expect(place.tripLegCoverage.legId, `availablePlaces[${pIndex}].tripLegCoverage.legId should be a string`).to.be.a("string");
            }
          });
        });
        const KNOWN_ACCOMMODATION_TYPES = ["SEAT", "COUCHETTE", "BERTH", "VEHICLE", "STORAGE"];
        availablePlaces.forEach((place, pIndex) => {
          const _t = String((place?.accommodationType) || "");
          if (_t && !KNOWN_ACCOMMODATION_TYPES.includes(_t.toUpperCase())) {
            validationLogger(`[WARNING] Reservation part ${i + 1} availablePlaces[${pIndex}].accommodationType '${_t}' is outside the OSDM base AccommodationType list [${KNOWN_ACCOMMODATION_TYPES.join(", ")}] — legal for an x-extensible-enum (custom code), but cross-vendor tooling may not understand it.`);
          }
        });
        // #211 (SFR night-train spec): gender-segregated COUCHETTE/BERTH
        // compartments are expected to carry a MEN/LADIES/MIXED placeProperties
        // entry. Soft WARNING, not a FAIL — placeProperties is not a
        // mandatory OSDM field and some vendors may not run gender-segregated
        // night trains at all.
        const GENDER_PLACE_PROPERTIES = ["MEN", "LADIES", "MIXED"];
        const _nightAccPlaces = availablePlaces.filter(pl => pl && ["COUCHETTE", "BERTH"].includes(String(pl.accommodationType || "").toUpperCase()));
        if (_nightAccPlaces.length > 0) {
          const _hasGenderProp = _nightAccPlaces.some(pl => Array.isArray(pl.placeProperties) && pl.placeProperties.some(p => GENDER_PLACE_PROPERTIES.includes(p)));
          if (!_hasGenderProp) {
            validationLogger(`[WARNING] Reservation part ${i + 1} has COUCHETTE/BERTH availablePlaces but none declare a gender-segregation placeProperties value (${GENDER_PLACE_PROPERTIES.join("/")}) — legal (placeProperties is optional per OSDM), but night-train gender-dependent scenarios (#211) cannot be exercised against this offer.`);
          }
        }
      } else {
        validationLogger(`[DEBUG] No availablePlaces for reservation id=${reservation.id} → test skipped`);
      }

      // Numeric Availability
      if ("numericAvailability" in reservation) {
        test(`Reservation part ${i + 1} numericAvailability is a number or null - total: ${reservation.numericAvailability}`, () => {
          validationLogger(`[DEBUG] numericAvailability : ${reservation.numericAvailability}`);
          expectTypeOrNull(reservation.numericAvailability, "number", "numericAvailability should be a number or null (nullable per OSDM)");
        });
      } else {
        validationLogger(`[DEBUG] No numericAvailability for reservation id : ${reservation.id} → test skipped`);
      }

      // #379: capacity vs the requested party (R9 nuance — the spec does not
      // mandate numericAvailability >= party size, but this offer was generated
      // FOR this party; one that cannot host it is worth a flag before booking).
      const _paxCount = (parseEnvJson("offerPassengerSpecifications", []) || []).length;
      if (_paxCount > 0) {
        const _short = [];
        if (typeof reservation.numericAvailability === "number" && reservation.numericAvailability < _paxCount) {
          _short.push(`part-level numericAvailability ${reservation.numericAvailability}`);
        }
        availablePlaces.forEach((place, pIndex) => {
          if (place && typeof place.numericAvailability === "number" && place.numericAvailability < _paxCount) {
            _short.push(`availablePlaces[${pIndex}] (${place.accommodationType || "?"}${place.accommodationSubType ? "/" + place.accommodationSubType : ""}) ${place.numericAvailability}`);
          }
        });
        if (_short.length > 0) {
          validationLogger(`[WARNING] Reservation part ${i + 1}: availability below the requested party of ${_paxCount} — ${_short.join("; ")}. Booking this part for the whole party may be refused.`);
        }
      }

      // Number of Private Compartments
      if ("numberOfPrivateCompartments" in reservation) {
        test(`Reservation part ${i + 1} numberOfPrivateCompartments is a number or null - total: ${reservation.numberOfPrivateCompartments}`, () => {
          validationLogger(`[DEBUG] numberOfPrivateCompartments : ${reservation.numberOfPrivateCompartments}`);
          expectTypeOrNull(reservation.numberOfPrivateCompartments, "number", "numberOfPrivateCompartments should be a number or null (nullable per OSDM)");
        });
      } else {
        validationLogger(`[DEBUG] No numberOfPrivateCompartments for reservation id=${reservation.id} → test skipped`);
      }

      // Available Place Preferences
      const placePrefs = reservation.availablePlacePreferences || [];
      if (placePrefs.length > 0) {
        test(`Reservation part ${i + 1} availablePlacePreferences present`, () => {
          validationLogger(`[DEBUG] availablePlacePreferences : ${JSON.stringify(placePrefs)}`);
          expect(Array.isArray(placePrefs)).to.eql(true);
          expect(placePrefs.length).to.be.above(0);
        });
      } else {
        validationLogger(`[DEBUG] No availablePlacePreferences for reservation id=${reservation.id} → test skipped`);
      }

      // Validate linkage to ancillaryOfferParts
      const ancillaryRefs = reservation?.ancillaries?.flatMap(r => r.ancillaryGroup?.ancillaryRefs || []) || [];
      if (ancillaryRefs.length > 0) {
        test(`Ancillary linkage — reservation id ${reservation.id}`, () => {
          ancillaryRefs.forEach(ref => {
            const found = ancillaryParts.some(a => a.id === ref.id);
            validationLogger(`[DEBUG] ancillaryRef.id : ${ref.id} → match in ancillaryOfferParts : ${found}`);
            expect(found, `ancillaryOfferParts should contain id ${ref.id}`).to.eql(true);
          });
        });
      } else {
        validationLogger(`[DEBUG] No ancillaryRefs found for reservation id : ${reservation.id} → test skipped`);
      }

      // Validate afterSalesConditions structure
      if (Array.isArray(reservation.afterSalesConditions) && reservation.afterSalesConditions.length > 0) {
        test(`Reservation part ${i + 1} afterSalesConditions validity`, () => {
          validationLogger(`[DEBUG] Reservation part ${i + 1} has ${reservation.afterSalesConditions.length} afterSalesCondition(s)`);

          reservation.afterSalesConditions.forEach((condition, condIndex) => {
            validationLogger(`[DEBUG] Validating afterSalesCondition[${condIndex}] for reservation ${reservation.id}`);
            admissionReservationAncillaryOfferPartsAftersalesConditions = checkAfterSalesCondition(condition, condIndex, admissionReservationAncillaryOfferPartsAftersalesConditions);
          });
        });
      } else {
        validationLogger(`[DEBUG] No afterSalesConditions found for reservation id : ${reservation.id} → test skipped`);
      }
    });
  } else {
    validationLogger(`[DEBUG] No reservationOfferParts found for offer.id : ${selectedOffer.offerId} → test skipped`);
  }
}

function validateAncillaries(selectedOffer) {
  validationLogger("[DEBUG] ➤ validateAncillaries");
  const ancillaryParts = selectedOffer.ancillaryOfferParts || [];
  const _idsRaw3 = bru.getEnvVar("admissionReservationAncillaryOfferPartsIds");
  const admissionReservationAncillaryOfferPartsIds = Array.isArray(_idsRaw3) ? _idsRaw3 : JSON.parse(_idsRaw3 || "[]");
  let admissionReservationAncillaryOfferPartsAftersalesConditions = Number(bru.getEnvVar("admissionReservationAncillaryOfferPartsAftersalesConditions") || 0);

  // Capture referenced ancillary IDs from environment
  const referencedAncillaryIdsArray = parseEnvJson("referencedAncillaryIds", []);
  const referencedAncillaryIds = new Set(referencedAncillaryIdsArray);

  if (ancillaryParts.length > 0) {
    ancillaryParts.forEach((ancillary, i) => {
      validationLogger(`[DEBUG] Validating ancillaryOfferParts ${i + 1} id=${ancillary.id}`);

      // Add ids only if referenced in admissionOfferParts
      if (referencedAncillaryIds.has(ancillary.id)) {
        admissionReservationAncillaryOfferPartsIds.push(ancillary.id);
        bru.setEnvVar("admissionReservationAncillaryOfferPartsIds", admissionReservationAncillaryOfferPartsIds);
      }

      test(`Ancillary type is defined - type: ${ancillary.type}`, function () {
        validationLogger(`[DEBUG] ancillaryOfferParts ${i + 1} type: ${ancillary.type}`);
        expect(ancillary.type).to.be.a("string");
      });

      // Validate afterSalesConditions structure
      if (Array.isArray(ancillary.afterSalesConditions) && ancillary.afterSalesConditions.length > 0) {
        test(`Ancillary part ${i + 1} afterSalesConditions validity`, () => {
          validationLogger(`[DEBUG] Ancillary part ${i + 1} has ${ancillary.afterSalesConditions.length} afterSalesCondition(s)`);

          ancillary.afterSalesConditions.forEach((condition, condIndex) => {
            validationLogger(`[DEBUG] Validating afterSalesCondition[${condIndex}] for ancillary ${ancillary.id}`);
            admissionReservationAncillaryOfferPartsAftersalesConditions = checkAfterSalesCondition(condition, condIndex, admissionReservationAncillaryOfferPartsAftersalesConditions);
          });
        });
      } else {
        validationLogger(`[DEBUG] No afterSalesConditions found for ancillary id : ${ancillary.id} → test skipped`);
      }
    });
  } else {
    validationLogger(`[DEBUG] No ancillaryOfferParts found for offer.id : ${selectedOffer.offerId} → test skipped`);
  }
}
