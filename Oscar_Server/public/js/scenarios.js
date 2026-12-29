/* global OscarScenarioAccess, OscarFrameworkRules, logout */  // defined in other public/ files (S11b: public/ is now linted)
/* global refreshPreviousButton, renderFrameworkSection, renderScenariosSection, renderTestDataSection,
   renderWizardStep1InSection, renderWizardStep2InSection, saveFrameworkDebounced */  // scenarios-sections.js, a later part of this page's script (#1728)
/* global migrateLegacySalesFlowActions, migrateMissingOfferSearchCriteria */  // scenarios-detail.js, a later part of this page's script (#1728)
/* global hidePanels */  // scenarios-state.js, a later part of this page's script (#1728)
/* global WIZ_IROPS_MANDATORY, WIZ_IROPS_OPTIONAL, emptyFramework, wizData, wizProfile */  // scenarios-wizard.js, a later part of this page's script (#1728)
// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

// ── Auth guard ────────────────────────────────────────────────────────────────
// The session is the httpOnly cookie the server sets at sign-in, which the
// browser sends by itself (#1466). The page keeps no token, so there is no
// Authorization header to add; `authHeaders` stays for the requests that
// spread it.
const user = JSON.parse(localStorage.getItem('oscar_user') || '{}');
if (!user?.email) { window.location.href = '/'; }
const authHeaders = {};
const isTestManager = user.role === 'test_manager';
const isTester = user.role === 'company_user';
// v1.11.197 — the server keeps a tester's changes to their OWN, non-shared
// scenarios only; shared scenarios, and company scenarios with no owner, are
// read-only for testers and other testers' private ones are not sent at all.
// The rule lives in js/scenario-access.js, pinned by a test to isOwnedBy() in
// src/utils/datafileOwnership.js. #515: a read-only card is rendered locked
// (renderScenarioDetail) and its controls are refused (isLockedControl).
function isMine(sc) { return OscarScenarioAccess.isOwnedBy(sc, user.email); }
function isReadOnlyForMe(sc) { return OscarScenarioAccess.isReadOnlyFor(sc, user); }
// logout() provided by nav.js

// ── Version helper ──────────────────────────────────────────────────────────
function incrementVersion(v) { const [major, minor] = v.split('.').map(Number); return major + '.' + (minor + 1); }

// ── OSDM enum definitions ─────────────────────────────────────────────────────
const ENUMS = {
  scenarioType:       [null, 'SALE', 'REFUND', 'EXCHANGE'],
  scenarioAction:     [null, 'PATCH', 'DELETE'],
  requestedInformationProbe: [null, 'omit', 'invalid'],
  bookingPurchaserMode: ['inline', 'deferred', 'omit', 'invalid', 'invalid_at_booking'],
  expiredBookingTest:             ['off', 'on'],
  expiredOfferTest:               ['off', 'on'],
  expiredAddReservationOfferTest: ['off', 'on'],
  expiredAddAncillaryOfferTest:   ['off', 'on'],
  expiredRefundOfferTest:         ['off', 'on'],
  expiredExchangeOfferTest:       ['off', 'on'],
  // Partial refund (#218) — two orthogonal axes (legs / passengers) each with
  // its own scope picker. Outbound / inbound on the leg axis are only valid
  // for return-trips; the wizard hides them when the trip isn't a return.
  partialRefundByLeg:             ['off', 'on'],
  partialRefundByPax:             ['off', 'on'],
  partialRefundLegSelection:      ['first', 'last', 'outbound', 'inbound'],
  partialRefundPaxSelection:      ['first', 'last', 'third'],
  // #595: the refund of one whole fulfillment, for providers that refund per
  // fulfillment only. Outbound / inbound only for a return.
  partialRefundByFulfillment:        ['off', 'on'],
  partialRefundFulfillmentSelection: ['first', 'last', 'outbound', 'inbound'],
  // #596: negative probe, the provider must refuse the scenario's overrule code.
  overruleCodeExpectRejection:       ['off', 'on'],
  // #601: how the optional seat reservations are booked; mandatory ones always are.
  reservationBookingForm:            [null, 'RESERVATION_SELECTION', 'PLACE_SELECTION', 'ADD_LATER'],
  placeSelectionFlow:                [null, 'AUTOMATIC_PLACE_SELECTION', 'AUTOMATIC_PLACE_SELECTION_PREFERENCES', 'AUTOMATIC_PLACE_SELECTION_NEARBY', 'MANUAL_PLACE_SELECTION_WITHOUT_FEE', 'MANUAL_PLACE_SELECTION_WITH_FEE'],
  namedPlaceKind:                    [null, 'PLACE', 'COMPARTMENT'],
  // Which passengers step 03 updates.
  passengerUpdateScope:              [null, 'ALL', 'MAIN'],
  // #599: negative test, the expected product must not be offered.
  expectedProductAbsent:             ['off', 'on'],
  offerSearchProbe:                  ['off', 'on'],
  // #602: offers asked by trip id, after POST /trips-collection; and its negative test.
  offersByTripIds:                   ['off', 'on'],
  // #604: booking and confirmation sent again with the same Idempotency-Key.
  idempotencyCheck:                  ['off', 'on'],
  tripIdsExpectRejection:            ['off', 'on'],
  // #699: negative test, one passenger over the provider's maximum must be refused.
  passengerLimitExpectRejection:     ['off', 'on'],
  lostCardExpectRejection:           ['off', 'on'],
  // #1266: negative test, a NUTS code the provider does not know.
  nutsCodeExpectRejection:           ['off', 'on'],
  nonTripFaresExpectRejection:       ['off', 'on'],
  // #1524: negative test, a direct booking with a wrong price or catalogue version
  // (#1539: or product; #1636: or fulfilment option).
  directBookingExpectRejection:      [null, 'price', 'catalogueVersion', 'product', 'fulfillmentOption'],
  // #1636: a pre-booking's price given wrong on purpose, booked at the provider's.
  directBookingExpectPriceChange:    ['off', 'on'],
  // #703: negative test, an offer request with no passenger must be refused.
  emptyPassengersExpectRejection:    ['off', 'on'],
  // #704: negative test, a departure in the past or beyond the sales horizon must be refused.
  departureExpectRejection:          ['off', 'on'],
  // #700: after-sale requests that must be refused.
  refundAgainProbe:                  ['off', 'on'],
  exchangeRefundedProbe:             ['off', 'on'],
  confirmAgainProbe:                 ['off', 'on'],
  // #903: fare offers (fares phase 1a).
  isPartOfInternationalTrip:         [null, 'true', 'false'],
  desiredFareCluster:                [null, 'BUSINESS', 'FULL_FLEX', 'SEMI_FLEX', 'NON_FLEX', 'PROMO'],
  bookMode:                          [null, 'FARE', 'PRODUCT'],
  // #905: a negative fare scenario expects no fare (false); empty = the default.
  expectFares:                       [null, 'false'],
  loggingType:        ['INFO', 'DEBUG'],
  // #361: what a failed NON-critical step does — abandon the scenario
  // (historical) or record the failure and keep testing the remaining steps.
  stepFailurePolicy:  ['HARD_STOP', 'CONTINUE'],
  desiredFlexibility: ['FULL_FLEXIBLE', 'SEMI_FLEXIBLE', 'NON_FLEXIBLE'],
  overruleCode:       [null, 'PAYMENT_FAILURE', 'DISRUPTION'],
  tripType:           ['SEARCH', 'SPECIFICATION', 'NON_TRIP'],
  passengerType:      ['PERSON', 'DOG', 'PET', 'LUGGAGE', 'PRM', 'BICYCLE', 'PRAM',
                       'COMPANION_DOG', 'CAR', 'MOTORCYCLE', 'TRAILER', 'FAMILY_CHILD', 'WHEELCHAIR'],
  gender:             ['X', 'MALE', 'FEMALE'],
  serviceClass:       ['STANDARD', 'BEST', 'HIGH', 'BASIC', 'ANY_CLASS'],
  travelClass:        ['FIRST', 'SECOND', 'ANY_CLASS'],
  requestedOfferParts:['ADMISSION', 'RESERVATION', 'ANCILLARY',
                       'FARE_ADMISSION', 'FARE_RESERVATION', 'FARE_ANCILLARY', 'CONTINUOUS_SERVICE', 'ALL'],
  flexibilities:      ['FULL_FLEXIBLE', 'SEMI_FLEXIBLE', 'NON_FLEXIBLE'],
  offerMode:          ['INDIVIDUAL', 'COLLECTIVE'],
  fulfillmentType:    ['ETICKET', 'CIT_PAPER', 'PASS_CHIP', 'PASS_REFERENCE'],
  // #603: the OSDM 3.8 media too (RETAILER_APP replaces ALLOCATOR_APP).
  fulfillmentMedia:   ['PDF_A4', 'UIC_PDF', 'PKPASS', 'ALLOCATOR_APP', 'RCCST', 'RCT2', 'TICKETLESS',
                       'RETAILER_APP', 'DISTRIBUTOR_APP', 'WALLET', 'APPLICATION', 'CHIP_CARD', 'FULFILLMENT_PARTS'],
};

// Human-readable labels for enums
const LABELS = {
  NON_TRIP:        'NON_TRIP (no trip: stop places or zones)',
  FULL_FLEXIBLE:   'Full flexible',
  SEMI_FLEXIBLE:   'Semi flexible',
  NON_FLEXIBLE:    'Non flexible',
  PAYMENT_FAILURE: 'Payment failure',
  DISRUPTION:      'Disruption',
  INDIVIDUAL:      'Individual',
  COLLECTIVE:      'Collective',
  RESERVATION:     'Reservation',
  ADMISSION:       'Admission',
  ANCILLARY:       'Ancillary',
  FARE_ADMISSION:  'Fare admission',
  FARE_RESERVATION:'Fare reservation',
  FARE_ANCILLARY:  'Fare ancillary',
  ALL:             'All',
  ETICKET:         'E-ticket',
  CIT_PAPER:       'CIT paper',
  PASS_CHIP:       'Pass chip',
  PASS_REFERENCE:  'Pass reference',
  PDF_A4:          'PDF A4',
  UIC_PDF:         'UIC PDF',
  PKPASS:          'Apple Wallet (pkpass)',
  ALLOCATOR_APP:   'Allocator app',
  RCCST:           'RCCST',
  RCT2:            'RCT2',
  TICKETLESS:      'Ticketless',
  RETAILER_APP:    'Retailer app (mobile)',
  DISTRIBUTOR_APP: 'Distributor app',
  WALLET:          'Wallet',
  APPLICATION:     'Application',
  CHIP_CARD:       'Chip card',
  FULFILLMENT_PARTS: 'Fulfillment parts',
  COMPANION_DOG:   'Companion dog',
  FAMILY_CHILD:    'Family child',
  WHEELCHAIR:      'Wheelchair',
  PERSON:          'Person',
  BICYCLE:         'Bicycle',
  PRM:             'PRM (reduced mobility)',
  PRAM:            'Pram',
  LUGGAGE:         'Luggage',
  CAR:             'Car',
  MOTORCYCLE:      'Motorcycle',
  TRAILER:         'Trailer',
  DOG:             'Dog',
  PET:             'Pet',
};

function lbl(val) { return val == null ? '— none —' : (LABELS[val] || val); }
// #663: what each Action does, shown under the field.
const ACTION_HINT = {
  REFUND:   'PATCH confirms the refund offer, DELETE withdraws it; none stops after asking for the refund offer.',
  EXCHANGE: 'PATCH or none confirms the exchange (its fulfilment, step 14); DELETE withdraws the exchange offer.',
};
// S11: the one shared HTML escaper now lives in js/esc.js (loaded before
// scenarios.js on scenarios.html). It has the identical rule set this local
// copy used — the full & < > " ' encoder, built with chained .replace(/…/g)
// so CodeQL still recognises it as a sanitiser (replaceAll breaks that, #541).
const esc = window.esc;

// ── State ─────────────────────────────────────────────────────────────────────
/**
 * @type {object|null} state
 * Live working copy of the company's datafile JSON.
 * Shape mirrors the datafile schema:
 *   { scenarios: Scenario[], scenariosToRun: string[], ... }
 * Null until the page has loaded the datafile from the API. All mutation
 * helpers (addScenario, deleteScenario, saveDraft, …) operate on this object
 * and call persistState() to write changes back to the server.
 */
let state = null;  // live copy of the datafile JSON
let dirty = false;
// #540: the version of the data file `state` was loaded from (the server's
// ETag), null when there was none, undefined when unknown. Each save sends it
// back, so a save from a stale load is refused instead of overwriting.
let datafileLoadedVersion;

// Apply state to every .save-btn element so the top and bottom "Save & Apply"
// buttons stay in lockstep. Used for dirty flag, in-progress label, and
// final reset. Safe to call with buttons that aren't yet in the DOM.
function setSaveBtnState(disabled, text) {
  document.querySelectorAll('.save-btn').forEach(btn => {
    btn.disabled = !!disabled;
    if (text != null) btn.textContent = text;
  });
  // #549: "Download JSON" is the stored file; edits not yet saved have their
  // own download, offered while there are some.
  const edits = document.getElementById('btn-download-edits');
  if (edits) edits.style.display = (dirty && state) ? '' : 'none';
}

function markDirty() {
  dirty = true;
  setSaveBtnState(false, '💾 Save & Apply *');
}

// ── Framework gating helpers ─────────────────────────────────────────────────
// Scenario editors historically showed every OSDM-defined enum value for fields
// like flexibility, fulfillment media, passenger category, etc. That let users
// configure scenarios the Test Framework had marked as unsupported (e.g. pick
// an IROPS reason code even when IROPS is not enabled in salesFlows). These
// helpers filter hard-coded enum lists down to what the framework actually
// supports, falling back to the full list when the framework imposes no
// constraint on that particular field (so an under-configured framework
// doesn't leave the UI empty).
function fwFilter(fullList, allowed) {
  if (!Array.isArray(allowed) || allowed.length === 0) return fullList;
  return fullList.filter(v => allowed.includes(v));
}
// IROPS reason codes configured for a given scenario type (REFUND / EXCHANGE).
// Returns [] for SALE or when no codes are configured.
function fwIropsCodesFor(scenarioType) {
  if (!scenarioType || scenarioType === 'SALE') return [];
  const key = String(scenarioType).toLowerCase();
  const fw = wizData?.framework || {};
  const codes = fw.iropsCodes?.[key];
  return Array.isArray(codes) ? codes : [];
}
// The overrule codes a scenario may pick (#596). Normally those the framework
// declares; for the refusal probe every listed code, since the point is to
// send one the provider does not support.
function overruleCodeChoices(scenarioType, sc) {
  if (scenarioType !== 'REFUND' || sc?.overruleCodeExpectRejection !== 'on') return [null, ...fwIropsCodesFor(scenarioType)];
  return [null, ...new Set([...WIZ_IROPS_MANDATORY, ...WIZ_IROPS_OPTIONAL])];
}
// Is IROPS enabled for this scenario type in the framework's salesFlows?
// The gate the wizard uses for the sub-type card (REFUND_IROPS / EXCHANGE_IROPS).
function fwSupportsIrops(scenarioType) {
  if (!scenarioType || scenarioType === 'SALE') return false;
  const fw = wizData?.framework || {};
  const flows = Array.isArray(fw.salesFlows) ? fw.salesFlows : [];
  return flows.includes(String(scenarioType).toUpperCase() + '_IROPS');
}

// Does the framework declare partial refund/exchange support? (#218 v1.11.105)
// The "golden rule" check: a scenario must not arm partialRefundBy{Leg,Pax}
// or partialExchangeBy{Leg,Pax} unless the framework declares the matching
// flow in salesFlows[] (REFUND_PARTIAL / EXCHANGE_PARTIAL).
function fwDeclaresPartialRefund(scenarioType) {
  if (!scenarioType || scenarioType === 'SALE') return false;
  const fw = wizData?.framework || {};
  const flows = Array.isArray(fw.salesFlows) ? fw.salesFlows : [];
  return flows.includes(String(scenarioType).toUpperCase() + '_PARTIAL');
}

// #1728: what a Test Framework may declare is the server's, in
// js/framework-rules.js (OscarFrameworkRules), loaded before this file: the
// lists of values, in their order, and the functions that say whether a
// framework declares one. A list here is the server's with this page's own
// texts beside each value: [value, ...texts].
function fwListWithTexts(values, texts) {
  return values.map((value) => [value, ...[].concat(texts[value])]);
}

// #713: the partial refund scopes, as the Test Framework names them, with the
// scenario flag and the label of each. The flag of a scope is in the server's
// rule table too (gatingRules(), frameworkGating.js), pinned by a test.
const FW_PARTIAL_REFUND_SCOPES = fwListWithTexts(OscarFrameworkRules.PARTIAL_REFUND_SCOPES, {
  FULFILLMENT: ['partialRefundByFulfillment', 'Per fulfillment'],
  LEG: ['partialRefundByLeg', 'Per leg'],
  PASSENGER: ['partialRefundByPax', 'Per passenger'],
});

// #713: no list declared means every scope (frameworks from before 1.11.271).
function fwPartialScopeDeclared(fw, scope) {
  return OscarFrameworkRules.partialRefundScopeDeclared(fw, scope);
}

// #713: the labels of the scopes a refund scenario arms that the framework does not list.
function undeclaredPartialScopes(sc, fw) {
  if (String(sc?.scenarioType || 'SALE').toUpperCase() !== 'REFUND') return [];
  return FW_PARTIAL_REFUND_SCOPES
    .filter(([scope, field]) => isArmed(sc[field]) && !fwPartialScopeDeclared(fw, scope))
    .map(([, , label]) => label.toLowerCase());
}

// #713: the scenario editor's note when REFUND_PARTIAL is declared but not the scope armed.
function partialScopeWarningHtml(sc) {
  if (!fwDeclaresPartialRefund(sc.scenarioType)) return '';
  const missing = undeclaredPartialScopes(sc, wizData?.framework || {});
  if (missing.length === 0) return '';
  return `<div style="color:#e65100;font-size:12px;margin-top:4px;padding:6px 8px;border:1px solid #ffb74d;border-radius:4px;background:#fff8e1">
      ⚠ The Test Framework does not declare a partial refund ${esc(missing.join(' or '))}: the provider may refuse it.
      <span style="display:block;margin-top:3px;font-size:11px;color:#bf6f00">
        Fix: tick the scope in Test Framework → ✂️ Partial refund scopes, or choose a declared one here.
      </span>
    </div>`;
}

// #713: the framework editor's Partial refund scopes, shown under the Refund row
// while REFUND_PARTIAL is ticked.
function partialScopePanelHtml(fw) {
  const pills = FW_PARTIAL_REFUND_SCOPES.map(([scope, , label]) =>
    `<div class="pill${fwPartialScopeDeclared(fw, scope) ? ' selected' : ''}" data-action="fw-partial-scope" data-val="${esc(scope)}">${esc(label)}</div>`).join('');
  return `
    <div class="irops-panel${fw.salesFlows.includes('REFUND_PARTIAL') ? ' open' : ''}" id="partial-REFUND">
      <div class="irops-panel-title">✂️ Partial refund scopes</div>
      <div style="margin-bottom:6px;font-size:11px;color:#78909c">How the provider takes a partial refund. A scenario armed with another scope gets a warning, and the scenario catalogue does not copy it.</div>
      <div class="pill-group">${pills}</div>
    </div>`;
}

// #713: a scope pill. No list means every scope, so the first click starts from all three.
function fwTogglePartialScope(el, scope) {
  const fw = wizData.framework;
  const list = Array.isArray(fw.partialRefundScopes) ? fw.partialRefundScopes : FW_PARTIAL_REFUND_SCOPES.map(([s]) => s);
  const on = list.includes(scope);
  fw.partialRefundScopes = on ? list.filter(x => x !== scope) : [...list, scope];
  el.classList.toggle('selected', !on);
}

// #936: how a provider sells, product-based, fare-based or both. No list
// means product only, so a first click starts from it; the last mode cannot
// be unticked.
const FW_DISTRIBUTION_MODES = fwListWithTexts(OscarFrameworkRules.DISTRIBUTION_MODES, {
  PRODUCT: ['🎫 Product-based', 'The provider sells products and issues the tickets'],
  FARE: ['🧩 Fare-based', 'The provider sells fares for a requested section; the distributor builds the ticket'],
});

// #936: the modes a framework declares, product only when it names none.
function fwDistributionModes(fw) {
  return OscarFrameworkRules.declaredDistributionModes(fw);
}

// #936: the modes after a click on one, in order; null when none would be left.
function toggledDistributionModes(fw, mode) {
  const list = fwDistributionModes(fw);
  const next = list.includes(mode) ? list.filter(m => m !== mode) : [...list, mode];
  if (next.length === 0) return null;
  return FW_DISTRIBUTION_MODES.map(([m]) => m).filter(m => next.includes(m));
}

// #936: the framework editor's Distribution section.
function distributionPanelHtml(fw) {
  const modes = fwDistributionModes(fw);
  const options = FW_DISTRIBUTION_MODES.map(([mode, label, hint]) => `
        <div class="aftersales-opt${modes.includes(mode) ? ' selected' : ''}" data-action="fw-distribution-mode" data-val="${esc(mode)}">
          <div class="aftersales-opt-label">${esc(label)}</div>
          <div class="aftersales-opt-desc">${esc(hint)}</div>
        </div>`).join('');
  return `
  <div class="fw-section">
    <div class="fw-section-head open" data-action="fw-toggle">🧭 Distribution<span class="fw-toggle-icon">▶</span></div>
    <div class="fw-section-body open">
      <div style="font-size:12px;color:#546e7a;margin-bottom:8px">How the provider sells: one mode or both. The scenario catalogue offers the reference scenarios of the modes ticked; a scenario of another mode runs with a warning.</div>
      <div class="aftersales-options">${options}</div>
      <div id="fw-distribution-note" style="color:#e65100;font-size:12px;margin-top:6px"></div>${faresPanelHtml(fw)}
    </div>
  </div>`;
}

// #1524: a booking made without an offer asked first (OSDM proposal #1621, in
// no OSDM version yet), for a trip or without one. Declared only when ticked:
// none by default.
const FW_DIRECT_BOOKING_FORMS = fwListWithTexts(OscarFrameworkRules.DIRECT_BOOKING_FORMS, {
  TRIP: ['🚆 For a trip', 'A product for a trip specification, such as a regional ticket of fixed price'],
  NON_TRIP: ['🚇 Without a trip', 'A product sold without a trip, such as a metro ticket in a zone'],
  FARE: ['🎫 Fares for a trip', 'Fares of the provider\'s offline fare delivery, one per passenger, for a trip specification (#1528)'],
  SOLD: ['💳 Already paid (Flow 1)', 'A sale made and paid elsewhere, such as at an automat: booked, confirmed and issued in one call (#1528)'],
});

function fwDirectBookingForms(fw) {
  return OscarFrameworkRules.declaredDirectBookingForms(fw);
}

// #1524: the forms after a click on one, in order (none is allowed).
function toggledDirectBookingForms(fw, form) {
  const list = fwDirectBookingForms(fw);
  const next = list.includes(form) ? list.filter(f => f !== form) : [...list, form];
  return FW_DIRECT_BOOKING_FORMS.map(([f]) => f).filter(f => next.includes(f));
}

// #1524: the framework editor's Direct booking section.
function directBookingPanelHtml(fw) {
  const forms = fwDirectBookingForms(fw);
  const options = FW_DIRECT_BOOKING_FORMS.map(([form, label, hint]) => `
        <div class="aftersales-opt${forms.includes(form) ? ' selected' : ''}" data-action="fw-direct-booking" data-val="${esc(form)}">
          <div class="aftersales-opt-label">${esc(label)}</div>
          <div class="aftersales-opt-desc">${esc(hint)}</div>
        </div>`).join('');
  return `
  <div class="fw-section">
    <div class="fw-section-head" data-action="fw-toggle">📦 Direct booking<span class="fw-toggle-icon">▶</span></div>
    <div class="fw-section-body">
      <div style="font-size:12px;color:#546e7a;margin-bottom:8px">A booking made without an offer asked first: the OSDM proposal #1621, in no OSDM version yet. For a product of fixed price with no quota and no yield, the retailer computes the offer from the provider's catalogue and sends it with POST /bookings (product, trip or where, passengers, price, catalogue version); for fares, the fares of the provider's offline delivery instead of the product. A sale already paid also says how it was paid, and is booked and issued at once. Tick what the provider takes; nothing ticked, its scenarios run with a warning.</div>
      <div class="aftersales-options">${options}</div>
    </div>
  </div>`;
}

// #1524: a click on a form of direct booking, tried before the table of click
// actions like clickDistributionMode(). True when the click was this one.
function clickDirectBookingForm(action, el) {
  if (action !== 'fw-direct-booking') return false;
  const fw = wizData.framework;
  const next = toggledDirectBookingForms(fw, el.dataset.val);
  if (next.length > 0) fw.directBooking = next;
  else delete fw.directBooking;
  for (const opt of document.querySelectorAll('[data-action="fw-direct-booking"]')) {
    opt.classList.toggle('selected', next.includes(opt.dataset.val));
  }
  saveFrameworkDebounced();
  return true;
}

// #1643: one ticket sold over several carriers (a through ticket). A regime
// is declared only when ticked: none by default. Each text says what the
// regime is and the OSDM member an admission names it in.
const FW_THROUGH_TICKET_REGIMES = fwListWithTexts(OscarFrameworkRules.THROUGH_TICKET_REGIMES, {
  EU_PRR: ['⚖️ European passenger rights (EU_PRR)', 'The European regulation on rail passengers\' rights covers the whole journey as one contract: an admission names EU_PRR in regulatoryConditions'],
  CIT_AJC: ['🤝 Journey continuation (CIT_AJC)', 'The carriers\' Agreement on Journey Continuation (CIT): a passenger who misses a connection goes on with a later train. An admission names CIT_AJC in regulatoryConditions, from OSDM 3.8'],
  RESPLUS: ['🏷️ Resplus (RESPLUS)', 'The through ticket of the Swedish regulation: an admission names RESPLUS in throughTicketTags, the list of tags an offer holds'],
});

// #1643: the regimes a framework declares, none when it lists none.
function fwThroughTicketRegimes(fw) {
  return OscarFrameworkRules.declaredThroughTicketRegimes(fw);
}

// #1643: true when the tags offered are sent back at booking: the switch is on and a regime ticked is a tag.
function fwSendsThroughTicketTags(fw) {
  return OscarFrameworkRules.sendsThroughTicketTags(fw);
}

// #1643: true when a regime ticked is a through-ticket tag: only then is the switch read.
function fwDeclaresThroughTicketTag(fw) {
  return fwThroughTicketRegimes(fw).some(regime => OscarFrameworkRules.THROUGH_TICKET_TAGS.includes(regime));
}

// #1643: the regimes after a click on one, in order (none is allowed).
function toggledThroughTicketRegimes(fw, regime) {
  const list = fwThroughTicketRegimes(fw);
  const next = list.includes(regime) ? list.filter(r => r !== regime) : [...list, regime];
  return FW_THROUGH_TICKET_REGIMES.map(([r]) => r).filter(r => next.includes(r));
}

// #1643: the framework editor's Through tickets section.
function throughTicketsPanelHtml(fw) {
  const regimes = fwThroughTicketRegimes(fw);
  const options = FW_THROUGH_TICKET_REGIMES.map(([regime, label, hint]) => `
        <div class="aftersales-opt${regimes.includes(regime) ? ' selected' : ''}" data-action="fw-through-ticket-regime" data-val="${esc(regime)}">
          <div class="aftersales-opt-label">${esc(label)}</div>
          <div class="aftersales-opt-desc">${esc(hint)}</div>
        </div>`).join('');
  return `
  <div class="fw-section">
    <div class="fw-section-head" data-action="fw-toggle">🎟️ Through tickets<span class="fw-toggle-icon">▶</span></div>
    <div class="fw-section-body">
      <div style="font-size:12px;color:#546e7a;margin-bottom:8px">One ticket sold for a journey over several carriers. Tick the regimes the provider sells such tickets under. A scenario that expects a regulatory condition or a through-ticket tag of the offer it books runs with a warning when its regime is not ticked, and a reference scenario that needs it is not copied from the scenario catalogue. Nothing ticked: the provider sells no through ticket.</div>
      <div class="aftersales-options">${options}</div>
      <label class="fw-subsection-label" for="fw-through-ticket-tags" style="display:flex;gap:8px;align-items:center;text-transform:none;letter-spacing:0;margin-top:10px">
        <input type="checkbox" id="fw-through-ticket-tags" data-action="fw-through-ticket-tags"${fwSendsThroughTicketTags(fw) ? ' checked' : ''}${fwDeclaresThroughTicketTag(fw) ? '' : ' disabled'}>
        The through-ticket tags offered are sent back in the booking request
      </label>
      <div style="margin:4px 0 0 24px;font-size:11px;color:#78909c">Only with a regime that is a tag (RESPLUS): a regulatory condition is never sent back. Ticked: a scenario that expects a tag sends the tags of the offer it books in the booking request (throughTicketTags of the offer selected), unless the scenario says otherwise. Unticked: the booking request names no tag. Unticking the last tag regime unticks this too.</div>
    </div>
  </div>`;
}

// #1643: the section as the framework now is: the regimes ticked, and the
// switch, which can be set only while a regime ticked is a tag.
function refreshThroughTicketsPanel(fw) {
  const regimes = fwThroughTicketRegimes(fw);
  for (const opt of document.querySelectorAll('[data-action="fw-through-ticket-regime"]')) {
    opt.classList.toggle('selected', regimes.includes(opt.dataset.val));
  }
  const box = document.getElementById('fw-through-ticket-tags');
  if (!box) return;
  box.disabled = !fwDeclaresThroughTicketTag(fw);
  box.checked = fwSendsThroughTicketTags(fw);
}

// #1643: a click on a regime. The list is kept only while it names one; the
// switch is read only with a tag regime, so its key goes with the last one.
function fwToggleThroughTicketRegime(regime) {
  const fw = wizData.framework;
  const next = toggledThroughTicketRegimes(fw, regime);
  if (next.length > 0) fw.throughTicketRegimes = next;
  else delete fw.throughTicketRegimes;
  if (!fwDeclaresThroughTicketTag(fw)) delete fw.throughTicketTagsAtBooking;
  refreshThroughTicketsPanel(fw);
}

// #1643: the switch. Kept only when on, and only with a tag regime ticked.
function fwSetThroughTicketTagsAtBooking(on) {
  const fw = wizData.framework;
  if (on === true && fwDeclaresThroughTicketTag(fw)) fw.throughTicketTagsAtBooking = true;
  else delete fw.throughTicketTagsAtBooking;
  refreshThroughTicketsPanel(fw);
}

// #936: a click on a distribution mode, tried before the table of click
// actions like clickFwList(). True when the click was this one.
function clickDistributionMode(action, el) {
  if (action !== 'fw-distribution-mode') return false;
  const fw = wizData.framework;
  const next = toggledDistributionModes(fw, el.dataset.val);
  const note = document.getElementById('fw-distribution-note');
  if (!next) {
    if (note) note.textContent = 'A provider sells in at least one mode: tick the other one first.';
    return true;
  }
  fw.distributionModes = next;
  for (const opt of document.querySelectorAll('[data-action="fw-distribution-mode"]')) {
    opt.classList.toggle('selected', next.includes(opt.dataset.val));
  }
  // #937: what the provider sells in fares is asked only of a fare provider.
  const fares = document.getElementById('fw-fares-panel');
  if (fares) fares.hidden = !next.includes('FARE');
  if (note) note.textContent = '';
  saveFrameworkDebounced();
  return true;
}

// #937: what a fare provider declares under `fares`. A list absent means:
// every cluster, either model, no reservation, SALE only; the first click on
// a list starts from that meaning, which is this page's reading of the
// server's (utils/fareDeclarations.js), pinned by ui-scripts.test.js.
const FW_FARE_LISTS = {
  clusters: { values: [...OscarFrameworkRules.FARE_CLUSTERS], absent: 'all' },
  combinationModels: { values: [...OscarFrameworkRules.COMBINATION_MODELS], absent: 'all' },
  reservations: { values: [...OscarFrameworkRules.FARE_RESERVATIONS], absent: [] },
  salesFlows: { values: [...OscarFrameworkRules.FARE_SALES_FLOWS], absent: ['SALE'] },
};
const FW_FARE_LABELS = {
  clusters: 'Fare clusters', combinationModels: 'Combination models',
  reservations: 'Fare reservations (OSDM 3.8)', salesFlows: 'Sales flows on fares',
};
const FW_FARE_MAX_FREE_AGE = OscarFrameworkRules.MAX_FREE_UNDER_AGE;

// #937: a list of `fares` as declared, its absent meaning when not a list.
function fwFareList(fw, key) {
  const spec = FW_FARE_LISTS[key];
  const raw = fw?.fares?.[key];
  if (!Array.isArray(raw)) return spec.absent === 'all' ? [...spec.values] : [...spec.absent];
  return spec.values.filter(v => raw.includes(v));
}

// #937: the list after a click on one value; SALE stays (a fare is sold first).
function toggledFareList(fw, key, value) {
  if (key === 'salesFlows' && value === 'SALE') return fwFareList(fw, key);
  const list = fwFareList(fw, key);
  const next = list.includes(value) ? list.filter(v => v !== value) : [...list, value];
  return FW_FARE_LISTS[key].values.filter(v => next.includes(v));
}

// #937: the age typed, as stored: a whole number 1 to 30, else none.
function fareAgeOf(text) {
  const t = String(text ?? '').trim();
  if (!/^\d{1,2}$/.test(t)) return null;
  const n = Number.parseInt(t, 10);
  return n >= 1 && n <= FW_FARE_MAX_FREE_AGE ? n : null;
}

// #937: the Fares panel, under Distribution, hidden unless FARE is ticked.
function faresPanelHtml(fw) {
  const lists = Object.keys(FW_FARE_LISTS).map(key => {
    const on = fwFareList(fw, key);
    const pills = FW_FARE_LISTS[key].values.map(v => `<div class="pill${on.includes(v) ? ' selected' : ''}" data-action="fw-fare-pill" data-key="${esc(key)}" data-val="${esc(v)}">${esc(v.replaceAll('_', ' '))}</div>`).join('');
    return `<div class="fw-subsection-label">${esc(FW_FARE_LABELS[key])}</div><div class="pill-group">${pills}</div>`;
  }).join('');
  const fee = fw?.fares?.statedRefundFee === true;
  const nonTrip = fw?.fares?.nonTrip === true;
  const age = Number.isInteger(fw?.fares?.freeUnderAge) ? String(fw.fares.freeUnderAge) : '';
  return `
      <div id="fw-fares-panel" style="margin-top:10px;border-top:1px solid #e0e0e0;padding-top:8px"${fwDistributionModes(fw).includes('FARE') ? '' : ' hidden'}>
        <div style="font-size:13px;font-weight:600">🧩 Fares</div>
        <div style="font-size:12px;color:#546e7a;margin:4px 0 6px">What the provider sells in fares. The fare reference scenarios of the catalogue are offered for what is ticked here.</div>
        ${lists}
        <div class="pill-group"><div class="pill${fee ? ' selected' : ''}" data-action="fw-fare-fee">Takes a refund fee the distributor states (RefundSpecification.refundFee, OSDM 3.8)</div></div>
        <div class="pill-group"><div class="pill${nonTrip ? ' selected' : ''}" data-action="fw-fare-nontrip">Sells fares without a trip too (nonTripSearchCriteria with FARE_ADMISSION, in the forms without a trip ticked under Offer request forms)</div></div>
        <div style="font-size:12px;color:#546e7a;margin:-2px 0 6px">A theoretical case (#1449): OSDM describes online fares for a trip; the OSDM architect reads a sale without a trip as possible, by stop places, zones or NUTS regions.</div>
        <div style="margin:6px 0;font-size:12px"><label for="fw-fare-free-age">A fare is free under the age of</label>
          <input id="fw-fare-free-age" data-action="fw-fare-free-age" type="number" min="1" max="${FW_FARE_MAX_FREE_AGE}" step="1" value="${esc(age)}" style="width:60px"> years (empty: not declared)</div>
      </div>`;
}

// #937: a click in the Fares panel, tried before the table of click actions.
// True when it was one. #1449: the yes-or-no declarations, by action.
const FW_FARE_FLAGS = {
  'fw-fare-fee': 'statedRefundFee',
  'fw-fare-nontrip': 'nonTrip',
};
function clickFarePanel(action, el) {
  if (action !== 'fw-fare-pill' && !FW_FARE_FLAGS[action]) return false;
  const fw = wizData.framework;
  fw.fares = fw.fares && typeof fw.fares === 'object' ? fw.fares : {};
  const flag = FW_FARE_FLAGS[action];
  if (flag) {
    fw.fares[flag] = fw.fares[flag] !== true;
    el.classList.toggle('selected', fw.fares[flag]);
  } else {
    const key = el.dataset.key;
    if (!FW_FARE_LISTS[key]) return true;
    const next = toggledFareList(fw, key, el.dataset.val);
    fw.fares[key] = next;
    for (const opt of document.querySelectorAll(`[data-action="fw-fare-pill"][data-key="${key}"]`)) {
      opt.classList.toggle('selected', next.includes(opt.dataset.val));
    }
  }
  saveFrameworkDebounced();
  return true;
}

// #937: the free age typed, one of the handlers a change tries first
// (CHANGE_GROUPS). True when it was it.
function changeFareAge(action, el) {
  if (action !== 'fw-fare-free-age') return false;
  const fw = wizData.framework;
  fw.fares = fw.fares && typeof fw.fares === 'object' ? fw.fares : {};
  const age = fareAgeOf(el.value);
  if (age === null) delete fw.fares.freeUnderAge;
  else fw.fares.freeUnderAge = age;
  el.value = age === null ? '' : String(age);
  saveFrameworkDebounced();
  return true;
}

// #748: how a provider takes an offer request.
const FW_OFFER_REQUEST_FORMS = fwListWithTexts(OscarFrameworkRules.OFFER_REQUEST_FORMS, {
  SEARCH: 'By trip search (tripSearchCriteria)',
  SPECIFICATION: 'By trip specification (tripSpecifications)',
  TRIP_IDS: 'By trip id (tripIds, after POST /trips-collection)',
  // #1258: without a trip (nonTripSearchCriteria).
  NON_TRIP_PLACES: 'Without a trip, between stop places (nonTripSearchCriteria.places)',
  NON_TRIP_ZONES: 'Without a trip, in zones (nonTripSearchCriteria.zones, after GET /zones)',
  // #1266: regions named by NUTS codes.
  NON_TRIP_NUTS: 'Without a trip, in regions named by NUTS codes (nonTripSearchCriteria.nutsCodes)',
});

// #1258: the forms of an offer request without a trip.
const NON_TRIP_FORMS = [...OscarFrameworkRules.NON_TRIP_REQUEST_FORMS];

// #748: no list declared means every trip form (frameworks from before
// 1.11.289); #1258: a non-trip form only when listed.
function fwOfferRequestFormDeclared(fw, form) {
  return OscarFrameworkRules.offerRequestFormDeclared(fw, form);
}

// #748: the framework editor's Offer requests pills.
function offerRequestPanelHtml(fw) {
  const pills = FW_OFFER_REQUEST_FORMS.map(([form, label]) =>
    `<div class="pill${fwOfferRequestFormDeclared(fw, form) ? ' selected' : ''}" data-action="fw-offer-request-form" data-val="${esc(form)}">${esc(label)}</div>`).join('');
  return `
      <div class="fw-subsection" style="margin-top:12px">
        <div class="fw-subsection-label" style="margin-bottom:8px">📨 Offer requests — how the provider takes a request for offers</div>
        <div style="margin-bottom:6px;font-size:11px;color:#78909c">A scenario asking in another form gets a warning. The scenario catalogue sends a search as a trip specification when only that is ticked, and copies it both ways when both are.</div>
        <div class="pill-group">${pills}</div>
      </div>`;
}

// #748: a form pill. No list means the trip forms (#1258), so the first click
// starts from them: the non-trip forms are declared only when ticked.
function fwToggleOfferRequestForm(el, form) {
  const fw = wizData.framework;
  const list = Array.isArray(fw.offerRequestForms)
    ? fw.offerRequestForms
    : FW_OFFER_REQUEST_FORMS.map(([f]) => f).filter((f) => fwOfferRequestFormDeclared(fw, f));
  const on = list.includes(form);
  fw.offerRequestForms = on ? list.filter(x => x !== form) : [...list, form];
  el.classList.toggle('selected', !on);
}

// #780: the offer search options a provider takes, per OfferSearchCriteria
// member: [member, label, values].
const FW_OFFER_SEARCH_OPTION_LABELS = {
  offerModes: 'Offer mode (offerMode)',
  requestedOfferParts: 'Offer parts (requestedOfferParts)',
  travelClasses: 'Travel classes (travelClasses)',
  serviceClassTypes: 'Service classes (serviceClassTypes)',
  productTags: 'Product tags (productTags)',
  productSelections: 'Product selections by (productSelections)',
};
const FW_OFFER_SEARCH_OPTIONS = Object.entries(OscarFrameworkRules.OFFER_SEARCH_OPTIONS)
  .map(([key, option]) => [key, FW_OFFER_SEARCH_OPTION_LABELS[key], [...option.values]]);

// #780: no list declared for an option means every value.
function fwOfferSearchOptionDeclared(fw, key, value) {
  return OscarFrameworkRules.offerSearchOptionDeclared(fw, key, value);
}

// #780: the framework editor's Offer search options pills.
function offerSearchOptionsPanelHtml(fw) {
  const groups = FW_OFFER_SEARCH_OPTIONS.map(([key, label, values]) => {
    const pills = values.map((v) => `<div class="pill${fwOfferSearchOptionDeclared(fw, key, v) ? ' selected' : ''}" data-action="fw-offer-search-option" data-key="${esc(key)}" data-val="${esc(v)}">${esc(v.replaceAll('_', ' '))}</div>`).join('');
    return `<div style="margin:6px 0 2px;font-size:12px;color:#546e7a">${esc(label)}</div><div class="pill-group">${pills}</div>`;
  }).join('');
  return `
      <div class="fw-subsection" style="margin-top:12px">
        <div class="fw-subsection-label" style="margin-bottom:8px">🔎 Offer search options — the offerSearchCriteria values the provider takes</div>
        <div style="margin-bottom:6px;font-size:11px;color:#78909c">A scenario sending a value not ticked gets a warning. Every run checks that the offers keep to the options sent, as warnings: OSDM lets the classes returned differ from those asked.</div>
        ${groups}
        ${offerCombinationsHtml(fw)}
        ${currenciesHtml(fw)}
      </div>`;
}

// #781: the currencies the provider sells in, and the one it answers in when
// none is asked. Empty = not declared: every currency accepted, none tested.
function currenciesHtml(fw) {
  const c = fw?.currencies || {};
  const sold = Array.isArray(c.sold) ? c.sold.join(', ') : '';
  const def = typeof c.default === 'string' ? c.default : '';
  return `
        <div style="margin:10px 0 2px;font-size:12px;color:#546e7a">💱 Currencies — ISO 4217 codes the provider sells in (offerSearchCriteria.currency), and its default when none is asked; the catalogue offers a sale and an exchange per currency, a sale in the default and a probe with a currency not listed. Separate several codes with a comma, a semicolon or a space (EUR, CHF); lower case is accepted. The default is one code only, and it is added to those sold.</div>
        <label for="fw-currencies-sold" style="font-size:12px">Sold in</label>
        <input type="text" id="fw-currencies-sold" value="${esc(sold)}" placeholder="EUR, CHF" data-action="fw-currencies" data-field="sold" style="width:160px">
        <label for="fw-currencies-default" style="font-size:12px;margin-left:10px">Default</label>
        <input type="text" id="fw-currencies-default" value="${esc(def)}" placeholder="EUR" maxlength="3" data-action="fw-currencies" data-field="default" style="width:60px">`;
}

// #781: a typed list of currencies ("EUR, chf") or a default; empty removes
// it. The default is always one of those sold. Returns false, leaving the
// framework as it was, when a word is not a three-letter code.
function fwSetCurrencies(field, raw) {
  const words = String(raw ?? '').split(/[\s,;]+/).map((w) => w.trim().toUpperCase()).filter(Boolean);
  if (words.some((w) => !/^[A-Z]{3}$/.test(w)) || (field === 'default' && words.length > 1)) return false;
  const c = { ...wizData.framework.currencies };
  if (field === 'default') {
    if (words.length) c.default = words[0];
    else delete c.default;
  } else if (words.length) {
    c.sold = [...new Set(words)];
  } else {
    delete c.sold;
  }
  if (c.default && !(c.sold || []).includes(c.default)) c.sold = [c.default, ...(c.sold || [])];
  if (Object.keys(c).length) wizData.framework.currencies = c;
  else delete wizData.framework.currencies;
  return true;
}

// #781: one of the handlers a change tries first (CHANGE_GROUPS).
function changeCurrencies(action, el) {
  if (action !== 'fw-currencies') return false;
  if (fwSetCurrencies(el.dataset.field, el.value)) saveFrameworkDebounced();
  const c = wizData.framework?.currencies || {};
  const sold = document.getElementById('fw-currencies-sold');
  if (sold) sold.value = Array.isArray(c.sold) ? c.sold.join(', ') : '';
  const def = document.getElementById('fw-currencies-default');
  if (def) def.value = c.default || '';
  return true;
}

// #780 part 3: how many random combinations of the values ticked the
// catalogue offers, and the seed they are drawn from (empty = none).
function offerCombinationsHtml(fw) {
  const c = fw?.offerCombinations || {};
  const count = Number.isInteger(c.count) ? c.count : '';
  const seed = Number.isInteger(c.seed) ? c.seed : '';
  return `
        <div style="margin:10px 0 2px;font-size:12px;color:#546e7a">Random combinations — <b>Number</b> (1 to 20): how many extra reference scenarios the catalogue offers, OTST_OFFER_COMBO_1, _2… Each one is a single offer search mixing two or more of the options above, one value each, drawn from the values ticked (for example offer parts RESERVATION with travel class FIRST; travel and service class are never drawn together). <b>Seed</b>: the number the draw starts from; the same seed always gives the same combinations, so a batch can be run again identically, and New seed draws other ones. Leave Number empty for none.</div>
        <label for="fw-offer-combinations-count" style="font-size:12px">Number</label>
        <input type="number" id="fw-offer-combinations-count" min="1" max="20" value="${esc(count)}" data-action="fw-offer-combinations" data-field="count" style="width:70px">
        <label for="fw-offer-combinations-seed" style="font-size:12px;margin-left:10px">Seed</label>
        <input type="number" id="fw-offer-combinations-seed" min="0" max="4294967295" value="${esc(seed)}" data-action="fw-offer-combinations" data-field="seed" style="width:130px">
        <button type="button" class="btn-secondary" data-action="fw-offer-combinations-new-seed" style="margin-left:6px">New seed</button>`;
}

// #780 part 3: a typed count (1–20) or seed (0–4294967295); empty removes it.
// Returns false, with the stored value put back, for anything else.
function fwSetOfferCombination(field, raw) {
  const fw = wizData.framework;
  const text = String(raw ?? '').trim();
  const max = field === 'count' ? 20 : 4294967295;
  const min = field === 'count' ? 1 : 0;
  const n = /^\d{1,10}$/.test(text) ? Number.parseInt(text, 10) : Number.NaN;
  if (text !== '' && !(n >= min && n <= max)) return false;
  const c = { ...fw.offerCombinations };
  if (text === '') delete c[field];
  else c[field] = n;
  fw.offerCombinations = c;
  return true;
}

// #780 part 3: a new seed, from the browser's random source.
function fwNewOfferCombinationSeed() {
  const seed = crypto.getRandomValues(new Uint32Array(1))[0];
  wizData.framework.offerCombinations = { ...wizData.framework.offerCombinations, seed };
  return seed;
}

// #780: an option pill. No list means every value, so the first click starts from all of them.
function fwToggleOfferSearchOption(el, key, value) {
  const option = FW_OFFER_SEARCH_OPTIONS.find(([k]) => k === key);
  if (!option) return;
  const fw = wizData.framework;
  if (!fw.offerSearchOptions || typeof fw.offerSearchOptions !== 'object') fw.offerSearchOptions = {};
  const list = Array.isArray(fw.offerSearchOptions[key]) ? fw.offerSearchOptions[key] : [...option[2]];
  const on = list.includes(value);
  fw.offerSearchOptions[key] = on ? list.filter((x) => x !== value) : [...list, value];
  el.classList.toggle('selected', !on);
}

// #780 PR B: the trip search parameters the provider takes; no list declared
// means every one.
const FW_TRIP_SEARCH_PARAMETERS = fwListWithTexts(OscarFrameworkRules.TRIP_SEARCH_PARAMETERS, {
  ARRIVAL_TIME: 'Arrival-time search (arrivalTime)',
  VIAS: 'Vias (vias)',
  NOT_VIAS: 'Places to avoid (notVias)',
  TRANSFER_LIMIT: 'Transfer limit (parameters.transferLimit)',
  NUMBER_OF_RESULTS: 'Number of results (parameters.numberOfResults…)',
  IGNORE_REALTIME_DATA: 'Ignore real-time data (parameters.ignoreRealtimeData)',
  TRAIN_FILTER: 'Train and operator filter (parameters.dataFilter)',
});

function fwTripSearchParameterDeclared(fw, name) {
  return OscarFrameworkRules.tripSearchParameterDeclared(fw, name);
}

function tripSearchParametersHtml(fw) {
  const pills = FW_TRIP_SEARCH_PARAMETERS.map(([name, label]) => `<div class="pill${fwTripSearchParameterDeclared(fw, name) ? ' selected' : ''}" data-action="fw-trip-parameter" data-val="${esc(name)}">${esc(label)}</div>`).join('');
  return `
      <div class="fw-subsection" style="margin-top:12px">
        <div class="fw-subsection-label" style="margin-bottom:8px">🧭 Trip search parameters — the tripSearchCriteria members the provider takes</div>
        <div style="margin-bottom:6px;font-size:11px;color:#78909c">Set per trip in Test Config (Trip Search Criteria). A scenario sending one not ticked gets a warning, and a reference scenario needing it is not copied. Every run checks that the trips keep to the transfer limit, the vias, the places to avoid and the number of results sent, as warnings.</div>
        <div class="pill-group">${pills}</div>
      </div>`;
}

// #780 PR B: the first click starts from every parameter, as the options do.
function fwToggleTripSearchParameter(el, name) {
  if (!FW_TRIP_SEARCH_PARAMETERS.some(([n]) => n === name)) return;
  const fw = wizData.framework;
  const list = Array.isArray(fw.tripSearchParameters) ? fw.tripSearchParameters : FW_TRIP_SEARCH_PARAMETERS.map(([n]) => n);
  const on = list.includes(name);
  fw.tripSearchParameters = on ? list.filter((x) => x !== name) : [...list, name];
  el.classList.toggle('selected', !on);
}

// #766: how the provider lets a place be chosen, OSDM's PlaceSelectionFlow.
const FW_PLACE_SELECTION_FLOWS = fwListWithTexts(OscarFrameworkRules.PLACE_SELECTION_FLOWS, {
  AUTOMATIC_PLACE_SELECTION: 'Automatic, by accommodation and place properties (window, aisle…)',
  AUTOMATIC_PLACE_SELECTION_PREFERENCES: 'Automatic, after asking the available preferences',
  AUTOMATIC_PLACE_SELECTION_NEARBY: 'Automatic, next to a given place',
  MANUAL_PLACE_SELECTION_WITHOUT_FEE: 'A named place from the seat map, without fee',
  MANUAL_PLACE_SELECTION_WITH_FEE: 'A named place from the seat map, with a seat fee',
});

// #766: no list declared means every flow (frameworks from before 1.11.297).
function fwPlaceSelectionFlowDeclared(fw, flow) {
  return OscarFrameworkRules.placeSelectionFlowDeclared(fw, flow);
}

// #766: the framework editor's place selection flow pills.
function placeSelectionFlowsPanelHtml(fw) {
  const pills = FW_PLACE_SELECTION_FLOWS.map(([flow, label]) =>
    `<div class="pill${fwPlaceSelectionFlowDeclared(fw, flow) ? ' selected' : ''}" data-action="fw-place-selection-flow" data-val="${esc(flow)}" title="${esc(flow)}">${esc(label)}</div>`).join('');
  return `
          <div class="fw-subsection" style="margin-top:12px">
            <div class="fw-subsection-label" style="margin-bottom:8px">How a place can be chosen (OSDM place selection flows)</div>
            <div style="margin-bottom:6px;font-size:11px;color:#78909c">A scenario choosing a place another way gets a warning, and the scenario catalogue does not copy it. At the offer step, a flow the offer does not list is a warning.</div>
            <div class="pill-group">${pills}</div>
            ${mandatoryReservationFormHtml(fw)}
          </div>`;
}

// #793: how a mandatory reservation booked without a seat choice is sent.
// Providers differ (one requires a placeSelection, another refuses one that
// asks nothing) and OSDM settles neither. No value = a placeSelection.
const FW_MANDATORY_RESERVATION_FORMS = fwListWithTexts(OscarFrameworkRules.MANDATORY_FORMS, {
  PLACE_SELECTION: 'In placeSelections (trip and leg only)',
  NONE: 'Not named: the provider books it with the booking',
});
function mandatoryReservationFormHtml(fw) {
  const current = fw?.mandatoryReservationForm === 'NONE' ? 'NONE' : 'PLACE_SELECTION';
  const options = FW_MANDATORY_RESERVATION_FORMS.map(([v, label]) => `<option value="${esc(v)}"${v === current ? ' selected' : ''}>${esc(label)}</option>`).join('');
  return `
            <div style="margin-top:10px;font-size:12px">
              <label for="fw-mandatory-reservation-form">A mandatory reservation booked without a seat choice</label>
              <select id="fw-mandatory-reservation-form" data-action="fw-mandatory-reservation-form" style="margin-left:6px">${options}</select>
              <div style="margin-top:4px;font-size:11px;color:#78909c">For a reservation an admission makes mandatory, when the scenario chooses no seat. <b>In placeSelections</b> (default): the booking request names it in a placeSelection with only its trip and leg; some providers require it ("not covered by any placeSelection"). <b>Not named</b>: the booking request names it nowhere and the provider books it with the ticket and gives the seat; some providers refuse a placeSelection that asks nothing. Either way the booking is checked to hold the reservation, and a scenario that chooses a seat (preferences, a named place, a place next to another) always sends its placeSelection.</div>
            </div>`;
}

// #793: one of the handlers a change tries first (CHANGE_GROUPS).
function changeMandatoryReservationForm(action, el) {
  if (action !== 'fw-mandatory-reservation-form') return false;
  if (el.value === 'NONE') wizData.framework.mandatoryReservationForm = 'NONE';
  else delete wizData.framework.mandatoryReservationForm;
  saveFrameworkDebounced();
  return true;
}

// #766: a flow pill. No list means every flow, so the first click starts from all five.
function fwTogglePlaceSelectionFlow(el, flow) {
  const fw = wizData.framework;
  const list = Array.isArray(fw.placeSelectionFlows) ? fw.placeSelectionFlows : FW_PLACE_SELECTION_FLOWS.map(([f]) => f);
  const on = list.includes(flow);
  fw.placeSelectionFlows = on ? list.filter(x => x !== flow) : [...list, flow];
  el.classList.toggle('selected', !on);
}

// #748: the options of a trip's type picker, an undeclared form marked.
function tripTypeOptionText(tripType, fw) {
  // #1258: a NON_TRIP trip is either non-trip form.
  const declared = tripType === 'NON_TRIP'
    ? NON_TRIP_FORMS.some((form) => fwOfferRequestFormDeclared(fw, form))
    : fwOfferRequestFormDeclared(fw, tripType);
  return declared ? lbl(tripType) : `⚠ ${lbl(tripType)} — not declared in the Test Framework (Offer requests)`;
}

// A scenario flag counts as armed in any of the spellings datafiles use.
function isArmed(v) {
  return v === true || v === 'on' || v === 'true' || v === 'yes' || v === 1;
}

// #619: the return model a scenario asks for, or null when it has no return.
function scenarioReturnModel(sc) {
  return OscarFrameworkRules.scenarioReturnModel(sc);
}

// #619: the return models the Test Framework declares, or null for a framework
// from before the declaration existed (nothing is restricted then).
function fwReturnModels(fw) {
  return Array.isArray(fw?.returnModels) ? fw.returnModels : null;
}

// #619: true when the scenario asks for a return model the framework does not declare.
function returnModelUndeclared(sc, fw) {
  const model = scenarioReturnModel(sc);
  const declared = fwReturnModels(fw);
  return model !== null && declared !== null && !declared.includes(model);
}

// #619: the options of a scenario's Return model picker: the declared models,
// and the scenario's own model when it is not one of them, marked, so that
// drawing a card never changes what it asks for.
function returnModelChoices(options, declared, current) {
  if (!Array.isArray(declared)) return options;
  return options
    .filter(([value]) => declared.includes(value) || value === current)
    .map(([value, text]) => (declared.includes(value) ? [value, text] : [value, `⚠ ${text} — not declared in the Test Framework`]));
}

// #619: a scenario's return fields are locked when the framework declares no
// return model and the scenario has no return (one it has can still be removed).
function returnFieldsLocked(declared, criteria) {
  const hasReturn = criteria?.returnOffsetDays != null && criteria.returnOffsetDays !== '';
  return Array.isArray(declared) && declared.length === 0 && !hasReturn;
}

// #619: the framework editor's note when COMBINED is declared below OSDM 3.7,
// where returnSearchParameters.outboundTripIds does not exist.
function returnModelVersionNote(fw) {
  if (!Array.isArray(fw?.returnModels) || !fw.returnModels.includes('COMBINED')) return '';
  const [major, minor] = String(fw.osdmVersion || '').split('.').map(n => Number.parseInt(n, 10));
  if (!Number.isInteger(major) || !Number.isInteger(minor)) return '';
  if (major > 3 || (major === 3 && minor >= 7)) return '';
  return `⚠ Both directions in one offer needs OSDM 3.7 or later (returnSearchParameters.outboundTripIds); this framework declares ${fw.osdmVersion}.`;
}

// Count of scenarios in the current datafile whose armed feature is not
// declared in the framework — used by the top-of-scenarios banner.
// Kept in sync with Oscar_Server/src/utils/frameworkGating.js scenarioWarnings()
// (the server-side authority). Add new field/flow pairs as features land.
function fwUndeclaredArmedCount() {
  const scenarios = (state && state.scenarios) || [];
  const fw = wizData?.framework || {};
  const flows = new Set(Array.isArray(fw.salesFlows) ? fw.salesFlows : []);
  let n = 0;
  for (const sc of scenarios) {
    const t = String(sc?.scenarioType || 'SALE').toUpperCase();
    const partial = t === 'REFUND' && (isArmed(sc.partialRefundByLeg) || isArmed(sc.partialRefundByPax)
        || isArmed(sc.partialRefundByFulfillment))
        && !flows.has('REFUND_PARTIAL');
    if (partial || returnModelUndeclared(sc, fw) || undeclaredPartialScopes(sc, fw).length > 0) n++;
  }
  return n;
}

// ── Decode scenario code → human description ──────────────────────────────────
function decodeCode(code) {
  // Only decode codes that follow the OSDM test-suite naming convention
  // (either prefixed with `OTST_` or beginning with an explicit RFND/EXCH/
  // SALE type marker). Custom-renamed codes like `TUR_SALEOPT_RFND` — where
  // the first token is a vendor/project tag we don't recognise — are
  // returned as-is so the human-readable label doesn't silently mislabel
  // them as "Sale" by falling through the default branch. The scenarioType
  // badge displayed alongside the code already conveys the actual type.
  const hadOtstPrefix = code.startsWith('OTST_');
  const parts = code.replace(/^OTST_/, '').split('_');
  if (!hadOtstPrefix && !/^(RFND|EXCH|SALE)$/.test(parts[0])) {
    return code;
  }
  let i = 0;
  let type = '', action = '', tripMode = '', paxParts = [], legs = '', special = [];
  let unrecognized = 0;

  // Type
  if      (parts[i] === 'RFND') { type = 'Refund';   i++; }
  else if (parts[i] === 'EXCH') { type = 'Exchange'; i++; }
  else                          { type = 'Sale';      i++; }

  // Optional action
  if      (parts[i] === 'PATCH') { action = '(PATCH)';  i++; }
  else if (parts[i] === 'DEL')   { action = '(DELETE)'; i++; }

  // Trip mode
  if (parts[i] === 'SRCH' && parts[i+1] === 'CRIT')    { tripMode = 'Search criteria';    i += 2; }
  else if (parts[i] === 'TRIP' && parts[i+1] === 'SPEC'){ tripMode = 'Trip specification'; i += 2; }

  // Passengers and legs
  while (i < parts.length) {
    const p = parts[i];
    const n = Number.parseInt(p, 10);
    if (!Number.isNaN(n) && p.endsWith('ADT')) { paxParts.push(`${n} Adult${n>1?'s':''}`); }
    else if (!Number.isNaN(n) && p.endsWith('CHD')) { paxParts.push(`${n} Child${n>1?'ren':''}`); }
    else if (!Number.isNaN(n) && p.endsWith('LEG')) { legs = `${n} Leg${n>1?'s':''}`; }
    else if (p === 'SEAT')   { special.push('Seat selection'); }
    else if (p === 'CCHTTE' || p === 'COUCHETTE') { special.push('Couchette'); }
    else { unrecognized++; }
    i++;
  }

  // If nothing beyond the bare type marker was recognised yet some tokens
  // were unrecognised, the code does not follow the OSDM naming convention
  // (e.g. a custom rename like `SALE_SEARCH_IC_BAS_AMS_1PAX`). Return it
  // verbatim rather than collapsing it to a misleading bare "Sale" /
  // "Refund" / "Exchange" — same intent as the first-token guard above.
  const decodedSomething = action || tripMode || paxParts.length || legs || special.length;
  if (!decodedSomething && unrecognized > 0) return code;

  let desc = [type, action, tripMode, paxParts.join(' + '), legs].filter(Boolean).join(' — ');
  if (special.length) desc += ' — ' + special.join(', ');
  return desc;
}

// Display name for a scenario row. Show the scenario CODE exactly as the user
// entered it — NEVER rewrite a user-provided code into a decoded "friendly"
// name. (decodeCode used to partial-decode e.g. SALE_SEARCH_BAS_PAR_2ADT_2LEG
// into "Sale — 2 Adults — 2 Legs", silently dropping the origin/destination and
// making it look like the system had renamed the scenario.) A generated/decoded
// default applies ONLY when there is no code at all.
function scenarioTitle(sc) {
  const code = (sc?.code != null) ? String(sc.code).trim() : '';
  if (code) return code;
  return decodeCode(sc?.code || '') || 'Untitled scenario';
}

function scenarioTypeBadge(sc) {
  const t = (sc.scenarioType || 'SALE').toUpperCase();
  if (t === 'REFUND')   return `<span class="badge badge-refund">Refund</span>`;
  if (t === 'EXCHANGE') return `<span class="badge badge-exchange">Exchange</span>`;
  return `<span class="badge badge-sale">Sale</span>`;
}

// ── Lookup helpers (resolve IDs to objects) ───────────────────────────────────
function getTrip(id)        { return (state.tripRequirements          || []).find(x => x.id === id) || {}; }
function getPassengers(id)  { return (state.passengersList            || []).find(x => x.id === id) || {}; }
function getPurchaser(id)   { return (state.purchaserList             || []).find(x => x.id === id) || {}; }
// getOfferCriteria removed — offerSearchCriteria is now inline on each scenario
function getFulfillment(id) { return (state.requestedFulfillmentOptionsList || []).find(x => x.id === id) || {}; }

// ── Toggle section expand/collapse ───────────────────────────────────────────
function toggleSection(name) {
  const body = document.getElementById('body-' + name);
  const toggle = document.getElementById('toggle-' + name);
  const isOpen = body.style.display !== 'none';
  body.style.display = isOpen ? 'none' : 'block';
  toggle.classList.toggle('open', !isOpen);

  // Auto-render the edit form when opening (skip the extra "Edit" click)
  if (!isOpen) {
    if (name === 'framework' && wizData.framework) renderWizardStep1InSection();
    else if (name === 'data' && wizData.framework)  renderWizardStep2InSection();
  }
}

// ── Load datafile (page init) ────────────────────────────────────────────────
async function loadDatafile() {
  document.getElementById('loading').style.display = '';
  document.getElementById('sections-container').style.display = 'none';
  hidePanels();
  try {
    await refreshAllSections();
    document.getElementById('loading').style.display = 'none';
    document.getElementById('sections-container').style.display = '';
    await refreshPreviousButton();
  } catch(e) {
    document.getElementById('loading').innerHTML = '❌ Error: ' + esc(e.message);
  }
}

// ── Loading what a save could overwrite (#534) ───────────────────────────────
// A failed load must never look like "nothing there yet": whatever the page
// then lets the user save would replace what the server holds. Only a 404 means
// the company really has none; the datafile and the Test Framework answer that.
// Every other outcome (no network, 403, 429, 500, an unreadable body) is
// reported as failed, with a sentence the caller can show as it is.
async function loadForEdit(url, what) {
  let res;
  try {
    res = await fetch(url, {});
  } catch (e) {
    return { state: 'failed', reason: `${what} could not be loaded: the server could not be reached (${e.message}).` };
  }
  if (res.status === 404) return { state: 'none' };
  if (res.status === 401) return { state: 'signedOut' };
  if (!res.ok) return { state: 'failed', reason: `${what} could not be loaded: the server answered ${res.status}.` };
  let value;
  try {
    value = await res.json();
  } catch (e) {
    return { state: 'failed', reason: `${what} could not be loaded: the answer could not be read (${e.message}).` };
  }
  if (value === null || typeof value !== 'object') {
    return { state: 'failed', reason: `${what} could not be loaded: the answer was not what was expected.` };
  }
  return { state: 'loaded', value, version: res.headers?.get?.('ETag') || undefined };
}

// #540: the version a load gives a later save: the ETag of a loaded file, null
// for "there was none", undefined when the server sent no version.
function loadedVersion(load) {
  if (load.state === 'loaded') return load.version || undefined;
  return load.state === 'none' ? null : undefined;
}

// The headers of a data file save made from a load of `version`: the server
// refuses it (412) when the file is no longer that version.
function datafileSaveHeaders(version) {
  const headers = { 'Content-Type': 'application/json' };
  if (typeof version === 'string' && version) headers['If-Match'] = version;
  else if (version === null) headers['If-None-Match'] = '*';
  return headers;
}

// The message for a save the server refused because the file changed meanwhile.
function staleSaveMessage(detail) {
  return `${detail || 'The data file has changed since this page loaded it. Nothing was saved.'} `
    + 'Your edits are still in this page: use "Download unsaved edits" to keep a copy before you reload.';
}

// ── Refresh all three sections from server ───────────────────────────────────
async function refreshAllSections() {
  // Framework, resources and company profile in parallel, then the datafile.
  // #534: every load is checked before anything on the page is replaced.
  const [fwLoad, resLoad, companyRes] = await Promise.all([
    loadForEdit('/v1/company/test-framework', 'The Test Framework'),
    loadForEdit('/v1/company/test-resources', 'The test data'),
    fetch('/v1/company',                 {}).catch(()=>null)
  ]);

  // Check for auth failure
  if (fwLoad.state === 'signedOut' || resLoad.state === 'signedOut') { logout(); return; }

  const dfLoad = await loadForEdit('/v1/company/datafile', 'The test configuration');
  if (dfLoad.state === 'signedOut') { logout(); return; }

  const failedLoad = [fwLoad, resLoad, dfLoad].find(l => l.state === 'failed');
  if (failedLoad) {
    throw new Error(`${failedLoad.reason} The page was not refreshed, so that a save cannot overwrite what the server holds. Reload the page to try again.`);
  }

  // Framework
  let framework = null;
  if (fwLoad.state === 'loaded') {
    const fwBody = fwLoad.value;
    let cfg = fwBody?.config;
    if (cfg?.config && typeof cfg.config === 'object' && !Array.isArray(cfg.config)) {
      cfg = cfg.config;
    }
    framework = (cfg && typeof cfg === 'object') ? cfg : null;
  }
  wizData.framework = framework || emptyFramework();

  // Resources
  const resources = resLoad.state === 'loaded' ? resLoad.value : [];
  wizData.resources = resources;

  // Company profile
  if (companyRes?.ok) wizProfile = await companyRes.json();

  // Datafile
  const datafile = dfLoad.state === 'loaded' ? dfLoad.value : null;
  datafileLoadedVersion = loadedVersion(dfLoad);

  if (datafile) {
    state = datafile;
    // Normalise scenariosToRun
    const allCodes = (state.scenarios || []).map(s => s.code);
    if (!Array.isArray(state.scenariosToRun)) {
      state.scenariosToRun = allCodes.slice();
      dirty = true;
    } else {
      const cleaned = state.scenariosToRun.filter(c => allCodes.includes(c));
      if (cleaned.length !== state.scenariosToRun.length) {
        state.scenariosToRun = cleaned;
        dirty = true;
      }
    }
    // Legacy scenarios (no salesFlowActions field) predate the booking-flow
    // pills feature and were running every step. Backfill with all-enabled
    // so their UI representation matches their historic test behaviour —
    // without this, loading an old datafile would silently disable steps.
    migrateLegacySalesFlowActions();
    // Backfill an empty offerSearchCriteria object on legacy scenarios so the
    // Bruno parser's legacy fallback (which hard-codes EUR / INDIVIDUAL /
    // [ADMISSION,RESERVATION]) does not fire on scenarios authored in OSCAR.
    // The empty object signals "scenario authored — send only explicit fields".
    migrateMissingOfferSearchCriteria();
    setSaveBtnState(!dirty, dirty ? '💾 Save & Apply *' : '💾 Save & Apply');
  }

  renderFrameworkSection(framework);
  renderTestDataSection(framework, resources);
  renderScenariosSection(framework, resources, datafile);

  // Show/hide download button
  // #810: a Test Manager can download a full configuration without a data file.
  document.getElementById('btn-download').style.display = (datafile || user.role === 'test_manager') ? '' : 'none';

  // Tester restrictions: hide upload button and section delete buttons
  if (isTester) {
    // Hide upload datafile button (label wrapping the file input)
    const uploadLabel = document.getElementById('df-upload-input')?.closest('label');
    if (uploadLabel) uploadLabel.style.display = 'none';
    // Hide all section delete buttons
    document.querySelectorAll('#del-framework, #del-data, #del-scenarios').forEach(el => el.style.display = 'none');
  }
}

// ── The rest of the page's script (#1728) ────────────────────────────────────
// The page loads these after this file, in this order. Each was a part of
// this file and moved as it was:
//   js/scenarios-sections.js: the three sections of the page, the upload, the import and the search
//   js/scenarios-detail.js: the list of scenarios and the detail of one
//   js/scenarios-state.js: the changes of the working copy, Save & Apply and the downloads
//   js/scenarios-wizard.js: the creation wizard, in its three steps
//   js/scenarios-events.js: the three delegates, their tables and the page's first load
// The last line of the last one calls loadDatafile().
