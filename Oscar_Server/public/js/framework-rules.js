// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

// ── What a Test Framework may declare (#1728) ────────────────────────────────
// The lists of values a company's Test Framework can hold, and the functions
// that say whether a framework declares one. One file for the two that read
// them: the server requires it (src/utils/frameworkGating.js,
// distributionModes.js, directBooking.js, fareDeclarations.js,
// tripSearchParameters.js, osdmVersion.js, mandatoryReservation.js and
// throughTickets.js take these names from here and export them), and
// scenarios.html loads it before scenarios.js (browser global
// OscarFrameworkRules), as trip-apply.js is.
//
// A new value goes here, once. Its text for the editor goes beside the
// others in scenarios.js, and the server's sentence about it in its module:
// neither is a rule. Until #1728 the page kept its own copy of each list and
// function, held to the server's by a test.
//
// Pure: nothing here reads the page, the database or the clock.
(function (root) {
  'use strict';

  // ── Sale features (src/utils/frameworkGating.js) ───────────────────────────

  // #619: the return models a Test Framework may declare (framework.returnModels),
  // as the collection names them (library-bruno/returnJourney.js).
  const RETURN_MODELS = ['SEPARATE', 'COMBINED'];

  // #713: how a provider takes a partial refund (framework.partialRefundScopes).
  // Absent = every scope (frameworks from before 1.11.271); [] = none.
  const PARTIAL_REFUND_SCOPES = ['FULFILLMENT', 'LEG', 'PASSENGER'];

  // #748: how a provider takes an offer request (framework.offerRequestForms):
  // by trip search (tripSearchCriteria), by trip specification
  // (tripSpecifications), by trip id (tripIds). Absent = every trip form
  // (frameworks from before 1.11.289); [] = none. #1258: without a trip
  // (nonTripSearchCriteria), between stop places or in zones; declared only
  // when listed, since most rail providers sell none.
  const TRIP_REQUEST_FORMS = Object.freeze(['SEARCH', 'SPECIFICATION', 'TRIP_IDS']);
  const NON_TRIP_REQUEST_FORMS = Object.freeze(['NON_TRIP_PLACES', 'NON_TRIP_ZONES', 'NON_TRIP_NUTS']);
  const OFFER_REQUEST_FORMS = [...TRIP_REQUEST_FORMS, ...NON_TRIP_REQUEST_FORMS];

  // #766: how a provider lets a place be chosen (framework.placeSelectionFlows),
  // OSDM's PlaceSelectionFlow. Absent = every flow (frameworks from before
  // 1.11.297); [] = none.
  const PLACE_SELECTION_FLOWS = [
    'AUTOMATIC_PLACE_SELECTION',
    'AUTOMATIC_PLACE_SELECTION_PREFERENCES',
    'AUTOMATIC_PLACE_SELECTION_NEARBY',
    'MANUAL_PLACE_SELECTION_WITHOUT_FEE',
    'MANUAL_PLACE_SELECTION_WITH_FEE',
  ];

  // #780: the offer search options a provider takes (framework.offerSearchOptions):
  // per OSDM OfferSearchCriteria member, the values it supports. A key absent =
  // every value (frameworks from before 1.11.306); [] = none. `field` is the
  // member of a scenario's offerSearchCriteria that holds it.
  const PRODUCT_TAGS = Object.freeze(['ADMISSION_POINT2POINT', 'ADMISSION_MULTI_RIDE', 'ADMISSION_PASS', 'UPGRADE_POINT2POINT',
    'UPGRADE_MULTI_RIDE', 'UPGRADE_PASS', 'RESERVATION', 'SPLIT_RESERVATION', 'ANCILLARY_SERVICE', 'ANCILLARY_ITEM',
    'REDUCTION_CARD', 'CARD_LOST', 'TICKET_LOST']);

  // #780 PR A: the forms of a scenario's productSelections entries.
  function selectionForms(raw) {
    const list = Array.isArray(raw) ? raw : [];
    const forms = [];
    for (const s of list) {
      if (typeof s?.productCode === 'string' && s.productCode.trim() !== '') forms.push('PRODUCT_CODE');
      else if (typeof s?.productTag === 'string' && s.productTag.trim() !== '') forms.push('PRODUCT_TAG');
    }
    return forms;
  }

  const OFFER_SEARCH_OPTIONS = Object.freeze({
    offerModes: { member: 'offerMode', field: 'offerMode', values: ['INDIVIDUAL', 'COLLECTIVE'] },
    requestedOfferParts: { member: 'requestedOfferParts', field: 'requestedOfferParts', values: ['ADMISSION', 'RESERVATION', 'ANCILLARY', 'FARE_ADMISSION', 'FARE_RESERVATION', 'FARE_ANCILLARY', 'CONTINUOUS_SERVICE', 'ALL'] },
    travelClasses: { member: 'travelClasses', field: 'travelClass', values: ['FIRST', 'SECOND', 'ANY_CLASS'] },
    serviceClassTypes: { member: 'serviceClassTypes', field: 'serviceClass', values: ['BEST', 'HIGH', 'STANDARD', 'BASIC', 'ANY_CLASS'] },
    // #780 PR A: the OSDM ProductTag list (extensible: a tag outside it is not
    // declarable, and warns as not declared only when a list is declared).
    productTags: { member: 'productTags', field: 'productTags', values: PRODUCT_TAGS },
    // How products are selected: an entry naming a productCode, or a productTag.
    productSelections: { member: 'productSelections', field: 'productSelections', values: ['PRODUCT_CODE', 'PRODUCT_TAG'], valuesOf: selectionForms },
  });

  /**
   * #713: true when the framework lets a partial refund take `scope`: no scope
   * asked, or no list declared (every scope), or the scope is in the list.
   */
  function partialRefundScopeDeclared(framework, scope) {
    if (!scope) return true;
    const declared = framework?.partialRefundScopes;
    return !Array.isArray(declared) || declared.includes(scope);
  }

  /**
   * #748: true when the framework takes this form: listed, or no list declared
   * and a trip form. #1258: a non-trip form only when listed.
   */
  function offerRequestFormDeclared(framework, form) {
    const declared = framework?.offerRequestForms;
    return Array.isArray(declared) ? declared.includes(form) : TRIP_REQUEST_FORMS.includes(form);
  }

  /** #780: true when the framework takes this value of the option: no list, or listed. */
  function offerSearchOptionDeclared(framework, key, value) {
    const declared = framework?.offerSearchOptions?.[key];
    return !Array.isArray(declared) || declared.includes(value);
  }

  /** #766: true when the framework lets a place be chosen this way: no flow, no list, or listed. */
  function placeSelectionFlowDeclared(framework, flow) {
    if (!flow) return true;
    const declared = framework?.placeSelectionFlows;
    return !Array.isArray(declared) || declared.includes(flow);
  }

  /**
   * #619: the return model a scenario asks for, or null when it has no return.
   * A return is a non-negative whole offerSearchCriteria.returnOffsetDays, as
   * the collection reads it (scenarioParser buildReturnSearchParameters); the
   * model defaults to SEPARATE, as normaliseReturnModel does.
   */
  function scenarioReturnModel(scenario) {
    const c = scenario && typeof scenario === 'object' ? scenario.offerSearchCriteria : null;
    if (!c || typeof c !== 'object' || c.returnOffsetDays == null || c.returnOffsetDays === '') return null;
    const offset = Number.parseInt(c.returnOffsetDays, 10);
    if (!Number.isInteger(offset) || offset < 0) return null;
    return RETURN_MODELS.includes(c.returnModel) ? c.returnModel : 'SEPARATE';
  }

  // ── How a provider distributes (src/utils/distributionModes.js) ──────────────

  // #936: framework.distributionModes, product-based, fare-based or both.
  const DISTRIBUTION_MODES = Object.freeze(['PRODUCT', 'FARE']);
  const DEFAULT_MODES = Object.freeze(['PRODUCT']);

  /** The modes a framework declares, in DISTRIBUTION_MODES order: product only when it says nothing. */
  function declaredDistributionModes(framework) {
    const raw = framework?.distributionModes;
    if (!Array.isArray(raw)) return [...DEFAULT_MODES];
    const known = DISTRIBUTION_MODES.filter((m) => raw.includes(m));
    return known.length > 0 ? known : [...DEFAULT_MODES];
  }

  // ── A booking without an offer asked first (src/utils/directBooking.js) ──────

  // #1524: framework.directBooking, the forms the provider takes.
  const DIRECT_BOOKING_FORMS = Object.freeze(['TRIP', 'NON_TRIP', 'FARE', 'SOLD']);

  /** The forms a framework declares, in DIRECT_BOOKING_FORMS order: none when it lists none. */
  function declaredDirectBookingForms(framework) {
    const raw = framework?.directBooking;
    return Array.isArray(raw) ? DIRECT_BOOKING_FORMS.filter((f) => raw.includes(f)) : [];
  }

  // ── What a fare provider declares (src/utils/fareDeclarations.js) ────────────

  // #937: the lists of framework.fares, and the highest freeUnderAge it may name.
  const FARE_CLUSTERS = Object.freeze(['BUSINESS', 'FULL_FLEX', 'SEMI_FLEX', 'NON_FLEX', 'PROMO']);
  const COMBINATION_MODELS = Object.freeze(['CLUSTERING', 'COMBINING']);
  const FARE_RESERVATIONS = Object.freeze(['BICYCLE']);
  const FARE_SALES_FLOWS = Object.freeze(['SALE', 'REFUND_FULL']);
  const MAX_FREE_UNDER_AGE = 30;

  // ── Trip search parameters (src/utils/tripSearchParameters.js) ───────────────

  // #780: framework.tripSearchParameters, the tripSearchCriteria members the
  // provider takes. Absent = every one; [] = none.
  const TRIP_SEARCH_PARAMETERS = Object.freeze(['ARRIVAL_TIME', 'VIAS', 'NOT_VIAS', 'TRANSFER_LIMIT', 'NUMBER_OF_RESULTS', 'IGNORE_REALTIME_DATA', 'TRAIN_FILTER']);

  /** True when the framework takes this parameter: no list declared, or listed. */
  function tripSearchParameterDeclared(framework, name) {
    const declared = framework?.tripSearchParameters;
    return !Array.isArray(declared) || declared.includes(name);
  }

  // ── The OSDM version (src/utils/osdmVersion.js) ──────────────────────────────

  // #785: digits, a dot, digits, and optionally a dot and digits.
  const OSDM_VERSION = /^\d{1,2}\.\d{1,2}(?:\.\d{1,3})?$/;

  // ── A mandatory reservation without a seat choice (src/utils/mandatoryReservation.js) ───

  // #793: framework.mandatoryReservationForm.
  const MANDATORY_FORMS = Object.freeze(['PLACE_SELECTION', 'NONE']);

  // ── Through tickets across carriers (src/utils/throughTickets.js) ────────────

  // #1643: framework.throughTicketRegimes, the regimes under which the provider
  // sells one ticket over several carriers. Declared only when listed: absent
  // or empty is none. OSDM names a regime in one of two members of an
  // admission: `regulatoryConditions` (a closed list: the conditions below)
  // or `throughTicketTags` (an extensible list: the tags below).
  const THROUGH_TICKET_REGIMES = Object.freeze(['EU_PRR', 'CIT_AJC', 'RESPLUS']);
  const THROUGH_TICKET_CONDITIONS = Object.freeze(['EU_PRR', 'CIT_AJC']);
  const THROUGH_TICKET_TAGS = Object.freeze(['RESPLUS']);

  /** The regimes a framework declares, in THROUGH_TICKET_REGIMES order: none when it lists none. */
  function declaredThroughTicketRegimes(framework) {
    const raw = framework?.throughTicketRegimes;
    return Array.isArray(raw) ? THROUGH_TICKET_REGIMES.filter((r) => raw.includes(r)) : [];
  }

  /**
   * #1643: true when the provider wants the through-ticket tags it offered
   * sent back in the booking request (framework.throughTicketTagsAtBooking).
   * Read only when a declared regime is a tag: conditions are never sent back.
   */
  function sendsThroughTicketTags(framework) {
    return framework?.throughTicketTagsAtBooking === true
      && declaredThroughTicketRegimes(framework).some((r) => THROUGH_TICKET_TAGS.includes(r));
  }

  // ── A switch of a scenario (#1775) ────────────────────────────────────────────

  // A switch of a scenario (`partialRefundByLeg`, `offersByTripIds`, a probe
  // that expects a refusal…) is on when it is `true`, or the word true, on or
  // yes in any letter case. This is the rule the run goes by (`flagOn()` of
  // library-bruno/scenarioParser.js, held to this function by a test): the
  // server and Test Config say a switch is on exactly when the run acts on it.
  const ARMED_WORDS = Object.freeze(['true', 'on', 'yes']);
  function isArmedValue(value) {
    return value === true || ARMED_WORDS.includes(String(value).toLowerCase());
  }

  const api = Object.freeze({
    RETURN_MODELS,
    PARTIAL_REFUND_SCOPES,
    TRIP_REQUEST_FORMS,
    NON_TRIP_REQUEST_FORMS,
    OFFER_REQUEST_FORMS,
    PLACE_SELECTION_FLOWS,
    OFFER_SEARCH_OPTIONS,
    partialRefundScopeDeclared,
    offerRequestFormDeclared,
    offerSearchOptionDeclared,
    placeSelectionFlowDeclared,
    scenarioReturnModel,
    DISTRIBUTION_MODES,
    declaredDistributionModes,
    DIRECT_BOOKING_FORMS,
    declaredDirectBookingForms,
    FARE_CLUSTERS,
    COMBINATION_MODELS,
    FARE_RESERVATIONS,
    FARE_SALES_FLOWS,
    MAX_FREE_UNDER_AGE,
    TRIP_SEARCH_PARAMETERS,
    tripSearchParameterDeclared,
    OSDM_VERSION,
    MANDATORY_FORMS,
    THROUGH_TICKET_REGIMES,
    THROUGH_TICKET_CONDITIONS,
    THROUGH_TICKET_TAGS,
    declaredThroughTicketRegimes,
    sendsThroughTicketTags,
    ARMED_WORDS,
    isArmedValue,
  });
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.OscarFrameworkRules = api;
}(globalThis));
