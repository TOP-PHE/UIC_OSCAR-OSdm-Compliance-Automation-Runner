/* global OscarScenarioAccess, OscarTripApply, OscarJourneyPlanner, OscarTraceContext, OscarProviderTimeZone, logout, oscarToast, parseServerTs */  // defined in other public/ files (S11b: public/ is now linted)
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

// #713: the partial refund scopes, as the Test Framework names them, with the
// scenario flag of each. Kept in sync with frameworkGating.js
// (PARTIAL_REFUND_SCOPES, the rule table and partialRefundScopeDeclared()).
const FW_PARTIAL_REFUND_SCOPES = [
  ['FULFILLMENT', 'partialRefundByFulfillment', 'Per fulfillment'],
  ['LEG', 'partialRefundByLeg', 'Per leg'],
  ['PASSENGER', 'partialRefundByPax', 'Per passenger'],
];

// #713: no list declared means every scope (frameworks from before 1.11.271).
function fwPartialScopeDeclared(fw, scope) {
  const declared = fw?.partialRefundScopes;
  return !Array.isArray(declared) || declared.includes(scope);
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

// #936: how a provider sells, product-based, fare-based or both. Kept in sync
// with utils/distributionModes.js (DISTRIBUTION_MODES), pinned by
// ui-scripts.test.js. No list means product only, so a first click starts
// from it; the last mode cannot be unticked.
const FW_DISTRIBUTION_MODES = [
  ['PRODUCT', '🎫 Product-based', 'The provider sells products and issues the tickets'],
  ['FARE', '🧩 Fare-based', 'The provider sells fares for a requested section; the distributor builds the ticket'],
];

// #936: the modes a framework declares, product only when it names none.
function fwDistributionModes(fw) {
  const raw = Array.isArray(fw?.distributionModes) ? fw.distributionModes : [];
  const declared = FW_DISTRIBUTION_MODES.map(([m]) => m).filter(m => raw.includes(m));
  return declared.length > 0 ? declared : ['PRODUCT'];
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
// no OSDM version yet), for a trip or without one. Kept in sync with
// utils/directBooking.js (DIRECT_BOOKING_FORMS), pinned by ui-scripts.test.js.
// Declared only when ticked: none by default.
const FW_DIRECT_BOOKING_FORMS = [
  ['TRIP', '🚆 For a trip', 'A product for a trip specification, such as a regional ticket of fixed price'],
  ['NON_TRIP', '🚇 Without a trip', 'A product sold without a trip, such as a metro ticket in a zone'],
  ['FARE', '🎫 Fares for a trip', 'Fares of the provider\'s offline fare delivery, one per passenger, for a trip specification (#1528)'],
  ['SOLD', '💳 Already paid (Flow 1)', 'A sale made and paid elsewhere, such as at an automat: booked, confirmed and issued in one call (#1528)'],
];

function fwDirectBookingForms(fw) {
  const raw = Array.isArray(fw?.directBooking) ? fw.directBooking : [];
  return FW_DIRECT_BOOKING_FORMS.map(([f]) => f).filter(f => raw.includes(f));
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

// #937: what a fare provider declares under `fares`. Kept in sync with
// utils/fareDeclarations.js, pinned by ui-scripts.test.js. A list absent
// means: every cluster, either model, no reservation, SALE only; the first
// click on a list starts from that meaning.
const FW_FARE_LISTS = {
  clusters: { values: ['BUSINESS', 'FULL_FLEX', 'SEMI_FLEX', 'NON_FLEX', 'PROMO'], absent: 'all' },
  combinationModels: { values: ['CLUSTERING', 'COMBINING'], absent: 'all' },
  reservations: { values: ['BICYCLE'], absent: [] },
  salesFlows: { values: ['SALE', 'REFUND_FULL'], absent: ['SALE'] },
};
const FW_FARE_LABELS = {
  clusters: 'Fare clusters', combinationModels: 'Combination models',
  reservations: 'Fare reservations (OSDM 3.8)', salesFlows: 'Sales flows on fares',
};
const FW_FARE_MAX_FREE_AGE = 30;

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

// #748: how a provider takes an offer request. Kept in sync with
// frameworkGating.js (OFFER_REQUEST_FORMS, offerRequestFormDeclared()).
const FW_OFFER_REQUEST_FORMS = [
  ['SEARCH', 'By trip search (tripSearchCriteria)'],
  ['SPECIFICATION', 'By trip specification (tripSpecifications)'],
  ['TRIP_IDS', 'By trip id (tripIds, after POST /trips-collection)'],
  // #1258: without a trip (nonTripSearchCriteria).
  ['NON_TRIP_PLACES', 'Without a trip, between stop places (nonTripSearchCriteria.places)'],
  ['NON_TRIP_ZONES', 'Without a trip, in zones (nonTripSearchCriteria.zones, after GET /zones)'],
  // #1266: regions named by NUTS codes.
  ['NON_TRIP_NUTS', 'Without a trip, in regions named by NUTS codes (nonTripSearchCriteria.nutsCodes)'],
];

// #1258: the forms of an offer request without a trip.
const NON_TRIP_FORMS = ['NON_TRIP_PLACES', 'NON_TRIP_ZONES', 'NON_TRIP_NUTS'];

// #748: no list declared means every trip form (frameworks from before
// 1.11.289); #1258: a non-trip form only when listed. The server's
// offerRequestFormDeclared() (frameworkGating.js), pinned by a test.
function fwOfferRequestFormDeclared(fw, form) {
  const declared = fw?.offerRequestForms;
  return Array.isArray(declared) ? declared.includes(form) : ['SEARCH', 'SPECIFICATION', 'TRIP_IDS'].includes(form);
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
// member. Kept in sync with frameworkGating.js (OFFER_SEARCH_OPTIONS).
const FW_OFFER_SEARCH_OPTIONS = [
  ['offerModes', 'Offer mode (offerMode)', ['INDIVIDUAL', 'COLLECTIVE']],
  ['requestedOfferParts', 'Offer parts (requestedOfferParts)', ['ADMISSION', 'RESERVATION', 'ANCILLARY', 'FARE_ADMISSION', 'FARE_RESERVATION', 'FARE_ANCILLARY', 'CONTINUOUS_SERVICE', 'ALL']],
  ['travelClasses', 'Travel classes (travelClasses)', ['FIRST', 'SECOND', 'ANY_CLASS']],
  ['serviceClassTypes', 'Service classes (serviceClassTypes)', ['BEST', 'HIGH', 'STANDARD', 'BASIC', 'ANY_CLASS']],
  ['productTags', 'Product tags (productTags)', ['ADMISSION_POINT2POINT', 'ADMISSION_MULTI_RIDE', 'ADMISSION_PASS', 'UPGRADE_POINT2POINT', 'UPGRADE_MULTI_RIDE', 'UPGRADE_PASS', 'RESERVATION', 'SPLIT_RESERVATION', 'ANCILLARY_SERVICE', 'ANCILLARY_ITEM', 'REDUCTION_CARD', 'CARD_LOST', 'TICKET_LOST']],
  ['productSelections', 'Product selections by (productSelections)', ['PRODUCT_CODE', 'PRODUCT_TAG']],
];

// #780: no list declared for an option means every value.
function fwOfferSearchOptionDeclared(fw, key, value) {
  const declared = fw?.offerSearchOptions?.[key];
  return !Array.isArray(declared) || declared.includes(value);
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

// #780 PR B: the trip search parameters the provider takes. Kept in sync
// with utils/tripSearchParameters.js (TRIP_SEARCH_PARAMETERS); no list
// declared means every one.
const FW_TRIP_SEARCH_PARAMETERS = [
  ['ARRIVAL_TIME', 'Arrival-time search (arrivalTime)'],
  ['VIAS', 'Vias (vias)'],
  ['NOT_VIAS', 'Places to avoid (notVias)'],
  ['TRANSFER_LIMIT', 'Transfer limit (parameters.transferLimit)'],
  ['NUMBER_OF_RESULTS', 'Number of results (parameters.numberOfResults…)'],
  ['IGNORE_REALTIME_DATA', 'Ignore real-time data (parameters.ignoreRealtimeData)'],
  ['TRAIN_FILTER', 'Train and operator filter (parameters.dataFilter)'],
];

function fwTripSearchParameterDeclared(fw, name) {
  const declared = fw?.tripSearchParameters;
  return !Array.isArray(declared) || declared.includes(name);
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
// Kept in sync with frameworkGating.js (PLACE_SELECTION_FLOWS,
// placeSelectionFlowDeclared()).
const FW_PLACE_SELECTION_FLOWS = [
  ['AUTOMATIC_PLACE_SELECTION', 'Automatic, by accommodation and place properties (window, aisle…)'],
  ['AUTOMATIC_PLACE_SELECTION_PREFERENCES', 'Automatic, after asking the available preferences'],
  ['AUTOMATIC_PLACE_SELECTION_NEARBY', 'Automatic, next to a given place'],
  ['MANUAL_PLACE_SELECTION_WITHOUT_FEE', 'A named place from the seat map, without fee'],
  ['MANUAL_PLACE_SELECTION_WITH_FEE', 'A named place from the seat map, with a seat fee'],
];

// #766: no list declared means every flow (frameworks from before 1.11.297).
function fwPlaceSelectionFlowDeclared(fw, flow) {
  const declared = fw?.placeSelectionFlows;
  return !Array.isArray(declared) || declared.includes(flow);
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
const FW_MANDATORY_RESERVATION_FORMS = [
  ['PLACE_SELECTION', 'In placeSelections (trip and leg only)'],
  ['NONE', 'Not named: the provider books it with the booking'],
];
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
// Kept in sync with Oscar_Server/src/utils/frameworkGating.js scenarioReturnModel().
function scenarioReturnModel(sc) {
  const c = sc?.offerSearchCriteria;
  if (!c || typeof c !== 'object' || c.returnOffsetDays == null || c.returnOffsetDays === '') return null;
  const offset = Number.parseInt(c.returnOffsetDays, 10);
  if (!Number.isInteger(offset) || offset < 0) return null;
  return c.returnModel === 'COMBINED' ? 'COMBINED' : 'SEPARATE';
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

// ── Section 1: Test Framework ────────────────────────────────────────────────
function renderFrameworkSection(framework) {
  const badge   = document.getElementById('badge-framework');
  const summary = document.getElementById('summary-framework');
  const body    = document.getElementById('body-framework');
  const toggleEl = document.getElementById('toggle-framework');

  // Capture the sub-section open state AND the currently focused input (with
  // caret position) BEFORE the body is wiped. This covers the save flow: user
  // is editing inside the framework card → auto-save fires → refreshAllSections
  // → renderFrameworkSection wipes body. Without capture here, every form
  // re-render resets the sub-section expand state and steals focus from the
  // input the user is typing into.
  const wasOpen = !!toggleEl?.classList.contains('open');
  const _fwOpenBefore  = wasOpen ? captureFwOpenState() : null;
  const _fwFocusBefore = wasOpen ? captureFwFocus()     : null;

  document.getElementById('del-framework').style.display = (framework && !isTester) ? '' : 'none';

  if (!framework) {
    badge.className = 'config-section-badge warn';
    badge.textContent = '⚠️ Not configured';
    summary.innerHTML = 'No test framework defined. Click to configure your OSDM certification scope.';
    body.innerHTML = `
      <div style="text-align:center;padding:20px">
        <p style="color:#546e7a;font-size:13px;margin-bottom:16px">
          Define the functional scope of your OSDM certification to generate relevant test scenarios.
        </p>
        <button class="btn btn-primary" data-action="create-framework">
          🏗️ Create Test Framework
        </button>
      </div>`;
  } else {
    badge.className = 'config-section-badge ok';
    badge.textContent = '✅ Configured';
    const fw = framework;
    const flows = (fw.salesFlows||[]).join(', ') || 'None';
    const modes = [fw.rail?.enabled?'Rail':'',fw.pt?.enabled?'Urban':'',fw.shared?.enabled?'Shared':''].filter(Boolean).join(', ')||'None';
    const paxTypes = (fw.passengerTypes||[]).length;
    summary.innerHTML = `OSDM v${esc(fw.osdmVersion||'?')} · Flows: ${esc(flows)} · Modes: ${esc(modes)} · ${esc(paxTypes)} passenger type(s)`;
    body.innerHTML = `<div id="framework-form-area"></div>`;
    // If the user was inside the framework form when this refresh fired
    // (auto-save), re-populate the form immediately and restore which
    // sub-sections were expanded. Without this the form would vanish,
    // leaving the user with an empty card until they manually re-toggle.
    if (wasOpen) {
      renderWizardStep1InSection();
      restoreFwOpenState(_fwOpenBefore);
      restoreFwFocus(_fwFocusBefore);
    }
  }
}

// ── Framework sub-section open/collapse preservation ─────────────────────────
// The framework body is entirely re-rendered after each auto-save (e.g. when
// the user changes the Concurrent Session Limit value, or toggles a pill).
// Without help, every sub-section reverts to the open/closed default baked
// into the HTML template, so a sub-section the user had just expanded
// collapses mid-interaction. We identify sub-sections by their header text
// (stable, unique within the framework card) and restore the user's state
// after each re-render. Focus + caret position are preserved the same way
// so typing in an input doesn't jump out after each debounced save.
function captureFwOpenState() {
  const open = new Set();
  document.querySelectorAll('#body-framework .fw-section-head.open').forEach(h => {
    open.add((h.textContent || '').replace(/[▶▼]/g, '').trim());
  });
  return open;
}
function restoreFwOpenState(openSet) {
  if (!openSet || openSet.size === 0) return;
  document.querySelectorAll('#body-framework .fw-section').forEach(sec => {
    const head = sec.querySelector(':scope > .fw-section-head');
    const body = sec.querySelector(':scope > .fw-section-body');
    if (!head || !body) return;
    const label = (head.textContent || '').replace(/[▶▼]/g, '').trim();
    if (openSet.has(label)) {
      head.classList.add('open');
      body.classList.add('open');
    } else {
      head.classList.remove('open');
      body.classList.remove('open');
    }
  });
}
function captureFwFocus() {
  const a = document.activeElement;
  if (!a || !document.getElementById('body-framework')?.contains(a)) return null;
  const action = a.dataset?.action;
  if (!action) return null;
  const state = { action, tag: a.tagName };
  if (typeof a.selectionStart === 'number') {
    state.selectionStart = a.selectionStart;
    state.selectionEnd   = a.selectionEnd;
  }
  return state;
}
function restoreFwFocus(state) {
  if (!state) return;
  const el = document.querySelector('#body-framework [data-action="' + state.action + '"]');
  if (!el) return;
  try { el.focus({ preventScroll: true }); } catch (_) { el.focus(); }
  if (state.selectionStart != null && typeof el.setSelectionRange === 'function') {
    try { el.setSelectionRange(state.selectionStart, state.selectionEnd); } catch (_) {}
  }
}

// Debounced wrapper around saveFrameworkFromSection. On a rapid sequence of
// input events (e.g. typing a multi-digit number) only one PUT fires, 500ms
// after the last keystroke. Prevents a cascade of save-then-rerender cycles
// that would otherwise flicker the form on every character.
let _saveFrameworkDebounce = null;
function saveFrameworkDebounced() {
  if (_saveFrameworkDebounce) clearTimeout(_saveFrameworkDebounce);
  _saveFrameworkDebounce = setTimeout(() => {
    _saveFrameworkDebounce = null;
    saveFrameworkFromSection().catch(reportActionError);
  }, 500);
}

function renderWizardStep1InSection() {
  // Re-use the existing renderWizardStep1 logic but target body-framework
  const targetEl = document.getElementById('body-framework');
  // Preserve sub-section open state across the re-render below.
  const _fwOpenBefore = captureFwOpenState();
  // Ensure section is open
  targetEl.style.display = 'block';
  document.getElementById('toggle-framework').classList.add('open');

  // Render the framework form
  const fw = wizData.framework || emptyFramework();
  // Normalise framework (same as renderWizardStep1)
  const def = emptyFramework();
  if (!fw.osdmVersion) fw.osdmVersion = def.osdmVersion;
  if (typeof fw.concurrentSessionLimit !== 'number') fw.concurrentSessionLimit = 1;
  if (!Array.isArray(fw.salesFlows))    fw.salesFlows    = def.salesFlows;
  if (!fw.iropsCodes)                   fw.iropsCodes    = def.iropsCodes;
  if (!fw.iropsCodes.refund)            fw.iropsCodes.refund   = [...WIZ_IROPS_MANDATORY];
  if (!fw.iropsCodes.exchange)          fw.iropsCodes.exchange = [...WIZ_IROPS_MANDATORY];
  if (!fw.rail   || typeof fw.rail   !== 'object') fw.rail   = def.rail;
  if (!fw.pt     || typeof fw.pt     !== 'object') fw.pt     = def.pt;
  if (!fw.shared || typeof fw.shared !== 'object') fw.shared = def.shared;
  if (!Array.isArray(fw.rail.subModes))    fw.rail.subModes    = def.rail.subModes;
  if (!Array.isArray(fw.rail.ticketTypes)) fw.rail.ticketTypes = def.rail.ticketTypes;
  if (!Array.isArray(fw.pt.subModes))      fw.pt.subModes      = [];
  if (!Array.isArray(fw.shared.subModes))  fw.shared.subModes  = [];
  if (!Array.isArray(fw.serviceClasses))  fw.serviceClasses  = def.serviceClasses;
  if (!Array.isArray(fw.accommodations))  fw.accommodations  = def.accommodations;
  if (!Array.isArray(fw.ancillaries))     fw.ancillaries     = def.ancillaries;
  if (!Array.isArray(fw.passengerTypes))  fw.passengerTypes  = def.passengerTypes;
  if (!fw.passengerAgeRanges || typeof fw.passengerAgeRanges !== 'object') fw.passengerAgeRanges = {};
  if (!fw.offerCriteria || typeof fw.offerCriteria !== 'object') fw.offerCriteria = def.offerCriteria;
  if (!Array.isArray(fw.offerCriteria.serviceClasses))      fw.offerCriteria.serviceClasses      = def.offerCriteria.serviceClasses;
  if (!Array.isArray(fw.offerCriteria.requestedOfferParts)) fw.offerCriteria.requestedOfferParts = def.offerCriteria.requestedOfferParts;
  if (!Array.isArray(fw.offerCriteria.travelClasses))       fw.offerCriteria.travelClasses       = def.offerCriteria.travelClasses;
  if (!Array.isArray(fw.offerCriteria.flexibilities))       fw.offerCriteria.flexibilities       = def.offerCriteria.flexibilities;
  if (!fw.offerCriteria.offerMode)   fw.offerCriteria.offerMode  = def.offerCriteria.offerMode;
  if (!fw.offerCriteria.currency)    fw.offerCriteria.currency   = def.offerCriteria.currency;
  if (fw.offerCriteria.requiresPlaceSelection == null) fw.offerCriteria.requiresPlaceSelection = false;
  if (!fw.placeSelection || typeof fw.placeSelection !== 'object') fw.placeSelection = { seatMap: false, supportedModes: [] };
  if (typeof fw.placeSelection.seatMap !== 'boolean') fw.placeSelection.seatMap = false;
  if (!Array.isArray(fw.placeSelection.supportedModes)) fw.placeSelection.supportedModes = [];
  if (!fw.fulfillment || typeof fw.fulfillment !== 'object') fw.fulfillment = def.fulfillment;
  if (!Array.isArray(fw.fulfillment.media)) fw.fulfillment.media = def.fulfillment.media;
  if (!Array.isArray(fw.fulfillment.types)) fw.fulfillment.types = def.fulfillment.types;
  wizData.framework = fw;

  // We temporarily set wizard-body to target the section, render, then restore
  // Actually, let's just directly build the HTML into the section body
  // Save old wizard-body reference trick: create a temporary div
  const tempDiv = document.createElement('div');
  tempDiv.id = 'wizard-body';
  tempDiv.className = 'wiz-body';
  tempDiv.style.display = 'none';
  document.body.appendChild(tempDiv);

  // Call renderWizardStep1 which writes to wizard-body
  renderWizardStep1();

  // Move the content to section body
  targetEl.innerHTML = tempDiv.innerHTML + `
    <div style="margin-top:20px;padding-top:16px;border-top:1px solid #eceff1;display:flex;gap:8px;justify-content:flex-end">
      <button class="btn btn-primary" data-action="save-framework">💾 Save Framework</button>
    </div>`;

  // Clean up temp div
  tempDiv.remove();

  // Restore the open/collapse state captured at the top of this function.
  // Keeps the sub-section the user is currently editing expanded across the
  // re-renders triggered by auto-save, so the UI doesn't "close the window"
  // mid-interaction.
  restoreFwOpenState(_fwOpenBefore);

  // Read-only mode for testers
  if (isTester) {
    const body = document.getElementById('body-framework');
    const banner = document.createElement('div');
    banner.innerHTML = '<div style="background:#fff3e0;border:1px solid #ffcc80;border-radius:6px;padding:10px 14px;margin-bottom:12px;font-size:13px;color:#e65100">🔒 Test Framework is managed by your Test Manager — read-only for testers.</div>';
    body.prepend(banner.firstChild);
    body.querySelectorAll('input, select, textarea').forEach(el => el.disabled = true);
    body.querySelectorAll('[data-action="save-framework"], [data-action="delete-framework"]').forEach(el => el.style.display = 'none');
    body.querySelectorAll('.pill').forEach(el => el.style.pointerEvents = 'none');
  }
}

async function saveFrameworkFromSection() {
  try {
    const res = await fetch('/v1/company/test-framework', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ config: wizData.framework })
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      oscarToast(`Failed to save framework: ${err.detail || err.title || res.status}`, 'error');
      return;
    }
    showMsg('✅ Test Framework saved successfully.', true);
    await refreshAllSections();
  } catch(e) { oscarToast(`Network error: ${e.message}`, 'error'); }
}

// ── Delete functions ─────────────────────────────────────────────────────────

// 3) Delete Framework → deletes EVERYTHING (framework + all resources + datafile)
async function deleteFramework() {
  const resources = wizData.resources || [];
  const trains = resources.filter(r => r.resource_type === 'TRAIN');
  const scenCount = state ? (state.scenarios || []).length : 0;

  let msg = '⚠️ Deleting the Test Framework will also delete:\n';
  if (trains.length > 0) msg += `  • ${trains.length} train resource(s)\n`;
  if (scenCount > 0)     msg += `  • ${scenCount} scenario(s) and the data file\n`;
  msg += '\nThis action cannot be undone. Continue?';

  if (!confirm(msg)) return;

  try {
    // Delete datafile if exists
    await fetch('/v1/company/datafile', { method: 'DELETE', }).catch(()=>{});
    // Delete all resources
    for (const r of resources) {
      await fetch(`/v1/company/test-resources/${r.id}`, { method: 'DELETE', }).catch(()=>{});
    }
    // Delete framework
    await fetch('/v1/company/test-framework', { method: 'DELETE', }).catch(()=>{});
    state = null;
    showMsg('✅ Test Framework and all associated data deleted.', true);
    await refreshAllSections();
  } catch(e) { oscarToast(`Error: ${e.message}`, 'error'); }
}

// 2b) Delete ALL test data → deletes all resources + all scenarios/datafile
async function deleteAllTestData() {
  const resources = wizData.resources || [];
  const trains = resources.filter(r => r.resource_type === 'TRAIN');
  const scenCount = state ? (state.scenarios || []).length : 0;

  let msg = '⚠️ Deleting all test data will delete:\n';
  msg += `  • ${trains.length} train resource(s)\n`;
  if (scenCount > 0) msg += `  • All ${scenCount} scenario(s) and the data file\n`;
  msg += '\nThis action cannot be undone. Continue?';

  if (!confirm(msg)) return;

  try {
    // Delete datafile
    await fetch('/v1/company/datafile', { method: 'DELETE', }).catch(()=>{});
    // Delete all resources
    for (const r of resources) {
      await fetch(`/v1/company/test-resources/${r.id}`, { method: 'DELETE', }).catch(()=>{});
    }
    state = null;
    showMsg('✅ All test data and scenarios deleted.', true);
    await refreshAllSections();
  } catch(e) { oscarToast(`Error: ${e.message}`, 'error'); }
}

// 2a) Delete a single train resource → warn about impacted scenarios
async function deleteTrainResource(resourceId) {
  const trains = (wizData.resources || []).filter(r => r.resource_type === 'TRAIN');
  const targetTrain = trains.find(t => t.id === resourceId);
  if (!targetTrain) return;

  const td = normalizeTrainData(typeof targetTrain.data === 'string' ? JSON.parse(targetTrain.data) : (targetTrain.data || {}));
  const vehicleNumbers = td.services.map(s => s.vehicleNumber).filter(Boolean);
  const trainLabel = targetTrain.label || vehicleNumbers[0] || resourceId;

  // Find scenarios that reference this train (by matching any of its services'
  // vehicle numbers against a trip/leg).
  let impacted = [];
  if (state && state.scenarios && state.tripRequirements) {
    // Find tripRequirement IDs that match this train's data
    const matchingTripIds = new Set((state.tripRequirements || [])
      .filter(tr => {
        if (tr.tripType === 'SEARCH' && tr.trip) {
          return vehicleNumbers.includes(tr.trip.vehicleNumber);
        }
        if (tr.tripType === 'SPECIFICATION' && tr.legs) {
          return tr.legs.some(l => vehicleNumbers.includes(l.vehicleNumber));
        }
        return false;
      })
      .map(tr => tr.id));

    impacted = (state.scenarios || []).filter(sc =>
      scenarioTripIds(sc).some(id => matchingTripIds.has(id))
    );
  }

  let msg = `Delete train "${trainLabel}"?\n`;
  if (impacted.length > 0) {
    msg += `\n⚠️ The following ${impacted.length} scenario(s) use this train and will also be deleted:\n`;
    impacted.forEach(sc => { msg += `  • ${sc.code}\n`; });
  }
  msg += '\nContinue?';

  if (!confirm(msg)) return;

  try {
    // Delete the resource
    await fetch(`/v1/company/test-resources/${resourceId}`, { method: 'DELETE',
      });
    wizData.resources = (wizData.resources || []).filter(r => r.id !== resourceId);

    // Remove impacted scenarios from datafile
    if (impacted.length > 0 && state) {
      const impactedCodes = new Set(impacted.map(s => s.code));
      state.scenarios = (state.scenarios || []).filter(s => !impactedCodes.has(s.code));
      state.scenariosToRun = (state.scenariosToRun || []).filter(c => !impactedCodes.has(c));
      // Save updated datafile
      const saveRes = await fetch('/v1/company/datafile/json', {
        method: 'PUT',
        headers: datafileSaveHeaders(datafileLoadedVersion),
        body: JSON.stringify(state)
      });
      if (!saveRes.ok) {
        const err = await saveRes.json().catch(() => ({}));
        const detail = err.detail || err.title || `HTTP ${saveRes.status}`;
        throw new Error(`The train was deleted, but its scenarios were not removed: ${detail}`);
      }
    }

    showMsg(`✅ Train "${trainLabel}" deleted` + (impacted.length > 0 ? ` along with ${impacted.length} scenario(s).` : '.'), true);
    // Re-render sections but keep Test Data open with the train list visible
    await refreshAllSections();
    // Re-open the data section and render the train form inline
    const bodyData = document.getElementById('body-data');
    const toggleData = document.getElementById('toggle-data');
    if (bodyData) { bodyData.style.display = 'block'; toggleData.classList.add('open'); renderWizardStep2InSection(); }
  } catch(e) { oscarToast(`Error: ${e.message}`, 'error'); }
}

// 1) Delete a single scenario
function deleteScenario(idx) {
  if (!state || !state.scenarios?.[idx]) return;
  const sc = state.scenarios[idx];
  if (!confirm(`Delete scenario "${sc.code}"?`)) return;

  state.scenarios.splice(idx, 1);
  state.scenariosToRun = (state.scenariosToRun || []).filter(c => c !== sc.code);
  markDirty();
  renderAll();
  // Update badge
  const toRun = state.scenariosToRun || [];
  const badge = document.getElementById('badge-scenarios');
  const summary = document.getElementById('summary-scenarios');
  if (state.scenarios.length === 0) {
    badge.className = 'config-section-badge warn';
    badge.textContent = '⚠️ No scenarios';
    summary.innerHTML = 'No scenarios defined. Click to create your first scenario.';
    document.getElementById('del-scenarios').style.display = 'none';
  } else {
    badge.textContent = `✅ ${state.scenarios.length} scenario(s) · ${toRun.length} in run`;
    summary.innerHTML = `${esc(state.scenarios.length)} scenario(s) defined, ${esc(toRun.length)} selected for next run`;
  }
}

// Delete all scenarios (Section 3 header button)
async function deleteAllScenarios() {
  if (!state) return;
  const count = (state.scenarios || []).length;
  if (!confirm(`⚠️ Delete all ${count} scenario(s) and the data file?\n\nThis action cannot be undone.`)) return;

  try {
    await fetch('/v1/company/datafile', { method: 'DELETE', }).catch(()=>{});
    state = null;
    showMsg(`✅ All ${count} scenario(s) deleted.`, true);
    await refreshAllSections();
  } catch(e) { oscarToast(`Error: ${e.message}`, 'error'); }
}

// ── Section 2: Test Data (Resources) ─────────────────────────────────────────
function renderTestDataSection(framework, resources) {
  const badge   = document.getElementById('badge-data');
  const summary = document.getElementById('summary-data');
  const body    = document.getElementById('body-data');

  const trains = (resources || []).filter(r => r.resource_type === 'TRAIN');
  document.getElementById('del-data').style.display = (trains.length > 0 && !isTester) ? '' : 'none';

  if (!framework) {
    badge.className = 'config-section-badge warn';
    badge.textContent = '⚠️ Not configured';
    summary.innerHTML = 'Configure Test Framework first (Section 1).';
    body.innerHTML = '<div class="prereq-msg">⚠️ Please configure the Test Framework (Section 1) before adding test data.</div>';
    return;
  }

  if (trains.length === 0) {
    badge.className = 'config-section-badge warn';
    badge.textContent = '⚠️ No test data';
    summary.innerHTML = 'No train resources defined. Click to add your first train.';
    body.innerHTML = isTester
      ? `<div style="text-align:center;padding:16px;color:#90a4ae;font-size:13px">No train resources defined yet. Your Test Manager will add them.</div>`
      : `<div style="text-align:center;padding:16px">
        <p style="color:#546e7a;font-size:13px;margin-bottom:16px">
          Register the test trains available in your system under test.
        </p>
        <button class="btn btn-primary" data-action="add-train-section">
          ➕ Add Train
        </button>
      </div>`;
  } else {
    badge.className = 'config-section-badge ok';
    badge.textContent = `✅ ${trains.length} train(s)`;
    summary.innerHTML = `${esc(trains.length)} train resource(s) configured`;
    body.innerHTML = `<div id="resources-form-area"></div>`;
  }
}

function renderWizardStep2InSection() {
  const targetEl = document.getElementById('body-data');
  targetEl.style.display = 'block';
  document.getElementById('toggle-data').classList.add('open');

  const tempDiv = document.createElement('div');
  tempDiv.id = 'wizard-body';
  tempDiv.className = 'wiz-body';
  tempDiv.style.display = 'none';
  document.body.appendChild(tempDiv);

  renderWizardStep2();

  targetEl.innerHTML = tempDiv.innerHTML;
  tempDiv.remove();

  // Read-only mode for testers
  if (isTester) {
    const body = document.getElementById('body-data');
    const banner = document.createElement('div');
    banner.innerHTML = '<div style="background:#fff3e0;border:1px solid #ffcc80;border-radius:6px;padding:10px 14px;margin-bottom:12px;font-size:13px;color:#e65100">🔒 Test Data is managed by your Test Manager — read-only for testers.</div>';
    body.prepend(banner.firstChild);
    body.querySelectorAll('[data-action="wiz-add-train"], [data-action="wiz-duplicate-train"], [data-action="wiz-save-all-trains"], [data-action="wiz-discover-timetable"], [data-action="wiz-fill-calendars"], [data-action="wiz-download-places"], [data-action="wiz-delete-resource"], [data-action="wiz-edit-train"], [data-action="wiz-add-journey"], [data-action="wiz-find-journeys"], [data-action="wiz-duplicate-journey"], [data-action="wiz-delete-journey"], [data-action="wiz-probe-journey"]').forEach(el => el.style.display = 'none');
  }

  // #450 — show how many stop places are cached (drives the origin/destination
  // typeahead). Testers see the status too (read-only), just not the button.
  refreshPlacesStatus().catch(reportActionError);
}

// ── Section 3: Test Scenarios ────────────────────────────────────────────────
function renderScenariosSection(framework, resources, datafile) {
  const badge   = document.getElementById('badge-scenarios');
  const summary = document.getElementById('summary-scenarios');
  const body    = document.getElementById('body-scenarios');
  const trains  = (resources || []).filter(r => r.resource_type === 'TRAIN');

  const scenarios = datafile ? (datafile.scenarios || []) : [];
  const toRun = datafile ? (datafile.scenariosToRun || []) : [];
  document.getElementById('del-scenarios').style.display = scenarios.length > 0 ? '' : 'none';

  if (!framework || trains.length === 0) {
    badge.className = 'config-section-badge warn';
    badge.textContent = '⚠️ Not configured';
    const missing = !framework ? 'Test Framework (Section 1)' : 'Test Data (Section 2)';
    summary.innerHTML = `Configure ${esc(missing)} first.`;
    body.innerHTML = `<div class="prereq-msg">⚠️ Please configure ${esc(missing)} before creating scenarios.</div>`;
    return;
  }

  if (scenarios.length === 0) {
    badge.className = 'config-section-badge warn';
    badge.textContent = '⚠️ No scenarios';
    summary.innerHTML = 'No scenarios defined. Click to create your first scenario.';
    body.innerHTML = `
      <div style="text-align:center;padding:16px">
        <p style="color:#546e7a;font-size:13px;margin-bottom:16px">
          Generate test scenarios from your framework and resources.
        </p>
        <button class="btn btn-primary" data-action="open-scenario-creator">
          ⚡ Create Scenario
        </button>
      </div>`;
  } else {
    badge.className = 'config-section-badge ok';
    badge.textContent = `✅ ${scenarios.length} scenario(s) · ${toRun.length} in run`;
    summary.innerHTML = `${esc(scenarios.length)} scenario(s) defined, ${esc(toRun.length)} selected for next run`;

    // Framework-gating soft-validation banner (#218 follow-up — golden rule).
    // Surfaces the count of scenarios in this datafile whose armed feature
    // isn't declared in the Test Framework. The banner only renders when
    // there's at least one such scenario; otherwise it stays out of the way.
    const _undeclaredCount = fwUndeclaredArmedCount();
    const _gatingBanner = _undeclaredCount > 0 ? `
      <div style="margin:0 0 12px;padding:10px 14px;border:1px solid #ffb74d;border-radius:6px;background:#fff8e1;color:#bf6f00;font-size:13px;line-height:1.5">
        ⚠ ${_undeclaredCount} scenario(s) arm a feature the Test Framework does not declare
        (<strong>REFUND_PARTIAL</strong> on REFUND scenarios with partial-refund flags armed,
        or a return in a model not ticked under 🔁 Return journeys).
        The run is not blocked — the runtime will emit a <code>[WARNING]</code> and degrade
        where the wire can't carry the requested scope. Tick the matching Partial card in
        Test Framework → ✂️ Refund/Exchange row, or the return model under Sales Flows →
        🔁 Return journeys, to silence both this banner and the runtime warning.
      </div>` : '';

    // Build merged scenario list with checkbox + expandable details
    body.innerHTML = `
      ${_gatingBanner}
      <div class="card" style="margin-bottom:14px">
        <div class="card-head">
          <span class="card-head-title">📋 Scenarios
            <span style="font-size:11px;font-weight:400;text-transform:none;color:#90a4ae;letter-spacing:0">
              — tick to include in next run · click to view/edit parameters
            </span>
          </span>
          <div style="display:flex;gap:8px">
            <button class="btn btn-sm btn-secondary" data-action="select-all" data-checked="true">Select All</button>
            <button class="btn btn-sm btn-secondary" data-action="select-all" data-checked="false">Deselect All</button>
          </div>
        </div>
        ${scenarioSearchHtml()}
        <div id="scenario-list"></div>
      </div>

      <div style="text-align:center;padding:8px;display:flex;gap:12px;justify-content:center;align-items:center;flex-wrap:wrap">
        <button class="btn btn-primary" data-action="open-scenario-creator">
          ⚡ Create Scenario
        </button>
        <button class="btn btn-success save-btn" data-action="save-datafile" disabled>💾 Save &amp; Apply</button>
        <button class="btn btn-sm btn-danger" data-action="delete-datafile">🗑 Delete data file</button>
      </div>

      <!-- Scenario creator area (hidden until needed) -->
      <div id="scenario-creator-area"></div>`;

    renderAll();
  }
}

function openScenarioCreator() {
  const area = document.getElementById('scenario-creator-area');
  if (!area) {
    // If no area exists (e.g. 0 scenarios), render into body-scenarios
    const targetEl = document.getElementById('body-scenarios');
    targetEl.style.display = 'block';
    document.getElementById('toggle-scenarios').classList.add('open');
    wizInitScenario();
    renderWizardStep3InSection(targetEl);
    return;
  }
  wizInitScenario();
  renderWizardStep3InSection(area);
  area.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function renderWizardStep3InSection(targetEl) {
  const tempDiv = document.createElement('div');
  tempDiv.id = 'wizard-body';
  tempDiv.className = 'wiz-body';
  tempDiv.style.display = 'none';
  document.body.appendChild(tempDiv);

  renderWizardStep3();

  targetEl.innerHTML = '<div style="margin-top:14px;padding-top:14px;border-top:2px solid #e3eaf5">' +
    '<div style="font-size:14px;font-weight:800;color:#0090D4;margin-bottom:14px">⚡ Create New Scenario</div>' +
    tempDiv.innerHTML + '</div>';
  tempDiv.remove();
}

// ── Upload a data file (#549) ────────────────────────────────────────────────
// An upload replaces the data file and nothing else. Before 1.11.221 it first
// rebuilt the Test Framework from the file (replacing the stored one, before
// the upload was even sent) and added trains to Test Data. The server now
// checks the file (the runs' schema, a tester's personal view, templates) and
// keeps the file it replaces, which "Restore previous file" puts back.
// Building a framework or trains from the file is offered afterwards, and only
// to a company that has none (offerBuildFromUpload).
function countScenarios(df) {
  return Array.isArray(df?.scenarios) ? df.scenarios.length : null;
}

function uploadConfirmText(fileName, storedCount, fileCount, unsavedEdits) {
  const lines = [`Replace the company data file with "${fileName}"?`, ''];
  lines.push(
    storedCount === null ? 'Now: no data file.' : `Now: ${storedCount} scenario(s).`,
    fileCount === null ? 'After: the file has no "scenarios" list; the server will check it.' : `After: ${fileCount} scenario(s).`,
    '', 'The Test Framework and Test Data are not changed.');
  if (storedCount !== null) lines.push('The current file is kept: "Restore previous file" puts it back.');
  if (unsavedEdits) lines.push('', 'This page has edits that are not saved: they will be lost.');
  return lines.join('\n');
}

function uploadRefusalText(status, data) {
  const detail = data?.detail || `The server answered ${status}.`;
  const problems = Array.isArray(data?.problems) ? data.problems : [];
  if (!problems.length) return detail;
  const more = data.problems_truncated ? '\n• … and more' : '';
  const list = problems.map(p => '• ' + p).join('\n');
  return `${detail}\n\n${list}${more}`;
}

function showUploadError(text, title = '⚠️ Not done — the data file was not changed') {
  document.querySelector('#upload-error .save-error-title').textContent = title;
  document.getElementById('ue-detail').textContent = text;
  document.getElementById('upload-error').style.display = 'block';
}

async function handleFileUpload(input) {
  const file = input.files?.[0];
  if (!file) return;
  try {
    let parsed = null;
    try { parsed = JSON.parse(await file.text()); } catch { parsed = null; }
    // #810: a full configuration asks which parts to take.
    if (isConfigurationFile(parsed)) { openConfigurationImport(file, parsed); return; }
    // A file that is not JSON goes to the server unconfirmed: it is refused
    // there with the reason, and nothing is replaced.
    if (parsed !== null) {
      const storedCount = state ? countScenarios(state) : null;
      if (!confirm(uploadConfirmText(file.name, storedCount, countScenarios(parsed), dirty))) return;
    }
    hidePanels();
    const fd = new FormData();
    fd.append('datafile', file);
    const res = await fetch('/v1/company/datafile', { method: 'POST', body: fd });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) { logout(); return; }
    if (!res.ok) {
      showUploadError(uploadRefusalText(res.status, data));
      return;
    }
    dirty = false;
    await loadDatafile();
    const kept = data.previous
      ? ` The file it replaced (${data.previous.scenarios_count} scenario(s)) is kept: "Restore previous file" puts it back.`
      : '';
    showMsg(`✅ Data file uploaded: ${data.scenarios_count} scenario(s).${kept}`, true);
    await offerBuildFromUpload(parsed);
  } finally {
    input.value = '';
  }
}

// ── Importing a full configuration (#810) ────────────────────────────────────
// The file Download → "Full configuration" gives, from this company or another
// one. The server takes the parts chosen here, all or nothing.
let pendingConfiguration = null;

function isConfigurationFile(parsed) {
  return !!parsed && typeof parsed === 'object' && !Array.isArray(parsed) && Object.hasOwn(parsed, '__oscarConfiguration');
}

// What the file holds, in one sentence.
function configurationSummary(cfg) {
  const meta = cfg.__oscarConfiguration && typeof cfg.__oscarConfiguration === 'object' ? cfg.__oscarConfiguration : {};
  const resources = Array.isArray(cfg.testResources) ? cfg.testResources : [];
  const count = type => resources.filter(r => r?.resource_type === type).length;
  const df = cfg.datafile && typeof cfg.datafile === 'object' ? cfg.datafile : null;
  const fw = cfg.framework && typeof cfg.framework === 'object' ? cfg.framework : null;
  let framework = 'no Test Framework';
  if (fw) framework = fw.osdmVersion ? 'a Test Framework (OSDM ' + fw.osdmVersion + ')' : 'a Test Framework';
  const parts = [
    df ? `${countScenarios(df) ?? 0} scenario(s)` : 'no data file',
    framework,
    `${count('TRAIN')} train(s) and ${count('JOURNEY')} journey(s)`,
  ];
  const from = [meta.company, typeof meta.exported_at === 'string' ? meta.exported_at.slice(0, 10) : ''].filter(Boolean).join(', ');
  const prefix = from ? 'From ' + from + ': ' : '';
  return `${prefix}${parts.join(', ')}.`;
}

// The server's answer to an import, for the message.
function importResultText(data) {
  const lines = [];
  if (data.scenarios?.replaced) {
    lines.push(`data file replaced (${data.scenarios.scenarios_count} scenario(s)${data.scenarios.previous ? '; the previous one is kept' : ''})`);
  }
  if (data.framework?.replaced) lines.push('Test Framework replaced');
  const td = data.testData;
  if (td && td.mode !== 'keep') {
    const removed = td.removed ? `${td.removed} removed, ` : '';
    const there = td.already_there ? `, ${td.already_there} already there` : '';
    lines.push(`Test Data: ${removed}${td.trains_added} train(s) and ${td.journeys_added} journey(s) added${there}`);
    if (td.unresolved_legs) lines.push(`${td.unresolved_legs} journey leg(s) name a train that is not in the file: check them in Test Data`);
  }
  return `✅ Configuration imported: ${lines.join('; ')}.`;
}

function setChoice(id, value, canReplace) {
  const select = document.getElementById(id);
  const replace = select.querySelector('option[value="replace"]');
  if (replace) replace.disabled = !canReplace;
  select.value = canReplace ? value : 'keep';
}

function openConfigurationImport(file, parsed) {
  hidePanels();
  pendingConfiguration = { file, parsed };
  document.getElementById('ci-summary').textContent = `"${file.name}". ${configurationSummary(parsed)}`;
  setChoice('ci-scenarios', 'replace', !!parsed.datafile);
  setChoice('ci-framework', 'replace', !!parsed.framework);
  document.getElementById('ci-test-data').value = 'add';
  const panel = document.getElementById('config-import');
  panel.style.display = 'block';
  panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

async function runConfigurationImport() {
  if (!pendingConfiguration) return;
  const choices = {
    scenarios: document.getElementById('ci-scenarios').value,
    framework: document.getElementById('ci-framework').value,
    testData:  document.getElementById('ci-test-data').value,
  };
  if (dirty && !confirm('This page has edits that are not saved: they will be lost. Import anyway?')) return;
  const fd = new FormData();
  for (const [k, v] of Object.entries(choices)) fd.append(k, v);
  fd.append('configuration', pendingConfiguration.file);
  hidePanels();
  const res = await fetch('/v1/company/configuration/import', { method: 'POST', body: fd });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) { logout(); return; }
  if (!res.ok) {
    showUploadError(uploadRefusalText(res.status, data), '⚠️ Not done — nothing was changed');
    return;
  }
  pendingConfiguration = null;
  dirty = false;
  await loadDatafile();
  showMsg(importResultText(data), true);
}

function closeConfigPanels() {
  pendingConfiguration = null;
  document.getElementById('download-choice').style.display = 'none';
  document.getElementById('config-import').style.display = 'none';
}

// ── A Test Framework and trains from an uploaded file, for a company with none ─
// What the upload used to do on every upload, now asked for and only where it
// cannot replace anything: a framework when the company has none (404), trains
// when Test Data holds no train. A load that fails offers nothing (#534).
function frameworkFromDatafile(datafile) {
  const osdmVersion = datafile.osdmVersion || datafile.scenarios?.[0]?.osdmVersion || '3.4';
  const scenarioTypes = new Set((datafile.scenarios || []).map(s => s?.scenarioType).filter(Boolean));
  const salesFlows = [];
  if (scenarioTypes.has('SALE')) salesFlows.push('SALE');
  if (scenarioTypes.has('REFUND')) salesFlows.push('REFUND_FULL');
  if (scenarioTypes.has('EXCHANGE')) salesFlows.push('EXCHANGE_FULL');
  // Every passenger type of the file; a PERSON counts as an adult.
  const passengerTypes = [...new Set(
    (datafile.passengersList || []).flatMap(pl =>
      (pl?.passengers || []).map(p => (p?.type && p.type !== 'PERSON') ? p.type : 'ADULT'))
  )];
  return {
    ...emptyFramework(),
    osdmVersion,
    salesFlows: salesFlows.length ? salesFlows : ['SALE'],
    passengerTypes: passengerTypes.length ? passengerTypes : ['ADULT']
  };
}

function trainFromTrip(trip, idx) {
  const legs = Array.isArray(trip?.legs) ? trip.legs : [];
  const src = (trip?.tripType === 'SPECIFICATION' && legs.length > 0) ? legs[0] : (trip?.trip || {});
  const vehicleNumber = src.vehicleNumber || '';
  const departureTime = (src.startDatetime || '').replace(/%TRIP_DATE%T/, '');
  const arrivalTime = (src.endDatetime || '').replace(/%TRIP_DATE%T/, '');
  return {
    label: `Train ${vehicleNumber || ('Trip-' + (idx + 1))}`,
    resource_type: 'TRAIN',
    data: {
      originURN: src.origin || '',
      destinationURN: src.destination || '',
      operatorCode: src.operatorCode || '',
      productCategoryRef: src.productCategoryRef || '',
      productCategoryName: src.productCategoryName || '',
      productCategoryShortName: src.productCategoryShortName || '',
      daysOfWeek: [],
      services: (vehicleNumber || departureTime || arrivalTime) ? [{ vehicleNumber, departureTime, arrivalTime }] : [],
      ticketTypes: [],
      travelClasses: [],
      serviceClasses: [],
      accommodations: [],
      ancillaries: []
    }
  };
}

// One train per trip, the same route, vehicle and times counted once (#136).
function trainsFromDatafile(datafile) {
  const seen = new Set();
  const trains = [];
  (Array.isArray(datafile.tripRequirements) ? datafile.tripRequirements : []).forEach((trip, idx) => {
    // #1258: a request without a trip names no train.
    if (trip?.tripType === 'NON_TRIP') return;
    const train = trainFromTrip(trip, idx);
    const s = train.data.services[0] || {};
    const key = `${s.vehicleNumber || ''}|${train.data.originURN}|${train.data.destinationURN}|${s.departureTime || ''}|${s.arrivalTime || ''}`;
    if (seen.has(key)) return;
    seen.add(key);
    trains.push(train);
  });
  return trains;
}

function buildOfferText(buildFramework, trainCount) {
  const what = [];
  const missing = [];
  if (buildFramework) {
    what.push('a Test Framework: the OSDM version, sales flows and passenger types found in the file, everything else at its default');
    missing.push('Test Framework');
  }
  if (trainCount) {
    what.push(`${trainCount} train(s) in Test Data, one per trip of the file`);
    missing.push('trains in Test Data');
  }
  return `This company has no ${missing.join(' and no ')} yet. Create from the uploaded file:\n\n• ${what.join('\n• ')}\n\nYou can change them afterwards. Cancel creates nothing.`;
}

async function offerBuildFromUpload(datafile) {
  if (!datafile || typeof datafile !== 'object' || Array.isArray(datafile)) return;
  const [fwLoad, resLoad] = await Promise.all([
    loadForEdit('/v1/company/test-framework', 'The Test Framework'),
    loadForEdit('/v1/company/test-resources', 'The test data'),
  ]);
  const buildFramework = fwLoad.state === 'none';
  const noTrains = resLoad.state === 'loaded' && Array.isArray(resLoad.value)
    && !resLoad.value.some(r => r?.resource_type === 'TRAIN');
  const trains = noTrains ? trainsFromDatafile(datafile) : [];
  if (!buildFramework && !trains.length) return;

  if (!confirm(buildOfferText(buildFramework, trains.length))) return;

  const failed = [];
  if (buildFramework) {
    const r = await fetch('/v1/company/test-framework', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ config: frameworkFromDatafile(datafile) })
    }).catch(() => null);
    if (!r?.ok) failed.push('the Test Framework');
  }
  const added = (await Promise.all(trains.map(train => fetch('/v1/company/test-resources', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(train)
  }).then(r => r.ok, () => false)))).filter(Boolean).length;
  if (added < trains.length) failed.push(`${trains.length - added} of ${trains.length} train(s)`);

  if (failed.length) oscarToast(`Not created: ${failed.join(', ')}. The data file itself was uploaded.`, 'warning');
  else oscarToast('Created from the uploaded file. Check them in Test Framework and Test Data.', 'success');
  await loadDatafile();
}

// ── The file the last upload replaced (#549) ─────────────────────────────────
// Test Managers only, as on the server. "Restore previous file" swaps the two
// files, so a restore can itself be undone the same way.
let previousDatafile = null;

async function refreshPreviousButton() {
  const btn = document.getElementById('btn-restore-previous');
  if (!btn) return;
  previousDatafile = null;
  btn.style.display = 'none';
  if (user.role !== 'test_manager') return;
  try {
    const res = await fetch('/v1/company/datafile/previous');
    const info = res.ok ? await res.json() : null;
    if (!info?.exists) return;
    previousDatafile = info;
    btn.title = `The file the last upload replaced (${info.scenarios_count} scenario(s), replaced ${new Date(info.replaced_at).toLocaleString()}).`;
    btn.style.display = '';
  } catch {
    // No button: the restore stays possible after a reload.
  }
}

function restoreConfirmText(previous, storedCount, unsavedEdits) {
  const lines = ['Restore the previous data file?', ''];
  lines.push(
    storedCount === null ? 'Now: no data file.' : `Now: ${storedCount} scenario(s).`,
    `After: ${previous.scenarios_count} scenario(s), the file replaced on ${new Date(previous.replaced_at).toLocaleString()}.`,
    '', 'The current file becomes the previous one, so this can be undone the same way.');
  if (unsavedEdits) lines.push('', 'This page has edits that are not saved: they will be lost.');
  return lines.join('\n');
}

async function restorePreviousDatafile() {
  if (!previousDatafile) return;
  if (!confirm(restoreConfirmText(previousDatafile, state ? countScenarios(state) : null, dirty))) return;
  hidePanels();
  const res = await fetch('/v1/company/datafile/previous/restore', { method: 'POST' });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) { logout(); return; }
  if (!res.ok) {
    showUploadError(data.detail || `The server answered ${res.status}.`);
    return;
  }
  dirty = false;
  await loadDatafile();
  showMsg(`✅ Previous data file restored: ${data.scenarios_count} scenario(s).`, true);
}

// ── Delete data file ──────────────────────────────────────────────────────────
async function deleteDatafile() {
  if (!confirm('Delete the current test configuration?\n\nThis will remove the data file from the server, and the previous file kept by the last upload. This cannot be undone.')) return;
  try {
    const res = await fetch('/v1/company/datafile', { method: 'DELETE',
      });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { showMsg(data.detail || 'Delete failed.', false); return; }
    state = null;
    dirty = false;
    hidePanels();
    showMsg('✅ Test configuration deleted.', true);
    await refreshAllSections();
  } catch(e) {
    showMsg(`Error: ${e.message}`, false);
  }
}

// ── Scenario search (#1314) ──────────────────────────────────────────────────
// A data file may hold 200+ scenarios: the search narrows the list to find and
// tick a few. Display only: it lives in this variable, never in `state`, and
// changes neither the run list nor the unsaved state. A hidden scenario keeps
// its tick. Select All / Deselect All act on the scenarios shown.
const scenarioSearch = { text: '', onlyTicked: false };

// The words of a search, lower-cased.
function scenarioSearchWords(text) {
  return String(text ?? '').toLowerCase().split(/\s+/).filter(Boolean);
}

// True when the search shows this scenario: every word is in its code or its
// description, and it is ticked when only the ticked ones are shown.
function scenarioMatchesSearch(sc, words, onlyTicked, toRun) {
  if (onlyTicked && !toRun.has(sc?.code)) return false;
  const text = `${sc?.code ?? ''}\n${sc?.description ?? ''}`.toLowerCase();
  return words.every(w => text.includes(w));
}

// The run list after Select All (checked) or Deselect All on the codes shown:
// the codes not shown keep their ticks.
function runListAfterSelectShown(toRun, shownCodes, checked) {
  const shown = new Set(shownCodes);
  const kept = toRun.filter(c => !shown.has(c));
  return checked ? [...kept, ...shownCodes] : kept;
}

// "12 of 245 scenarios · 11 in run", or "245 scenarios · 11 in run" unfiltered.
function scenarioSearchCountText(shown, total, inRun, filtered) {
  const all = `${total} scenario${total === 1 ? '' : 's'}`;
  const head = filtered ? `${shown} of ${all}` : all;
  return `${head} · ${inRun} in run`;
}

function selectAllLabel(checked, filtered, shown) {
  if (!filtered) return checked ? 'Select All' : 'Deselect All';
  return `${checked ? 'Select' : 'Deselect'} the ${shown} shown`;
}

function scenarioSearchHtml() {
  return `
        <div class="scenario-search">
          <input type="search" id="scenario-search-input" data-action="search-scenarios" value="${esc(scenarioSearch.text)}"
            placeholder="🔍 Search by code or description (every word must match)"
            aria-label="Search the scenarios by code or description" autocomplete="off" spellcheck="false">
          <button type="button" class="btn btn-sm btn-secondary" data-action="clear-scenario-search" title="Show every scenario again">✕ Clear</button>
          <label class="scenario-search-ticked"><input type="checkbox" data-action="search-only-ticked"${scenarioSearch.onlyTicked ? ' checked' : ''}> Show only ticked</label>
          <span id="scenario-search-count" class="scenario-search-count" aria-live="polite"></span>
        </div>
        <div id="scenario-search-none" class="scenario-search-none" hidden>No scenario matches the search. A hidden scenario keeps its tick.</div>`;
}

// The codes of the scenarios the search shows, in the list's order.
function shownScenarioCodes() {
  const toRun = new Set(state.scenariosToRun || []);
  const words = scenarioSearchWords(scenarioSearch.text);
  return (state.scenarios || [])
    .filter(sc => scenarioMatchesSearch(sc, words, scenarioSearch.onlyTicked, toRun))
    .map(sc => sc.code);
}

// Shows the rows the search keeps and says how many. It hides rows, never
// redraws them: an open card stays open, with what is typed in it.
function applyScenarioSearch() {
  const listEl = document.getElementById('scenario-list');
  if (!listEl || !state) return;
  const all = state.scenarios || [];
  const inRun = state.scenariosToRun || [];
  const toRun = new Set(inRun);
  const words = scenarioSearchWords(scenarioSearch.text);
  const filtered = words.length > 0 || scenarioSearch.onlyTicked;
  let shown = 0;
  listEl.querySelectorAll('.scenario-item[data-sc-card]').forEach(row => {
    const keep = scenarioMatchesSearch(all[Number.parseInt(row.dataset.scCard, 10)], words, scenarioSearch.onlyTicked, toRun);
    row.hidden = !keep;
    if (keep) shown += 1;
  });
  const count = document.getElementById('scenario-search-count');
  if (count) count.textContent = scenarioSearchCountText(shown, all.length, inRun.length, filtered);
  const none = document.getElementById('scenario-search-none');
  if (none) none.hidden = !(filtered && shown === 0 && all.length > 0);
  document.querySelectorAll('[data-action="select-all"]').forEach(btn => {
    btn.textContent = selectAllLabel(btn.dataset.checked === 'true', filtered, shown);
  });
  showRunListCounts(all.length, inRun.length);
}

// The section's badge and summary follow the ticks (they were drawn once, at
// load, and kept the loaded count until the next save).
function showRunListCounts(total, inRun) {
  if (!total) return;
  const badge = document.getElementById('badge-scenarios');
  if (badge) badge.textContent = `✅ ${total} scenario(s) · ${inRun} in run`;
  const summary = document.getElementById('summary-scenarios');
  if (summary) summary.textContent = `${total} scenario(s) defined, ${inRun} selected for next run`;
}

// The search's own controls. None of them marks the page as changed.
function inputScenarioSearch(action, el) {
  if (action !== 'search-scenarios') return false;
  scenarioSearch.text = el.value;
  applyScenarioSearch();
  return true;
}

function changeScenarioSearch(action, el) {
  if (action !== 'search-only-ticked') return false;
  scenarioSearch.onlyTicked = el.checked;
  applyScenarioSearch();
  return true;
}

function clickScenarioSearch(action) {
  if (action !== 'clear-scenario-search') return false;
  scenarioSearch.text = '';
  scenarioSearch.onlyTicked = false;
  const input = document.getElementById('scenario-search-input');
  if (input) { input.value = ''; input.focus(); }
  const ticked = document.querySelector('[data-action="search-only-ticked"]');
  if (ticked) ticked.checked = false;
  applyScenarioSearch();
  return true;
}

// ── Render everything ─────────────────────────────────────────────────────────
function renderAll() {
  const all   = state.scenarios || [];
  const toRun = new Set(state.scenariosToRun || []);
  const listEl = document.getElementById('scenario-list');
  if (!listEl) return;

  if (!all.length) {
    listEl.innerHTML = '<div class="placeholder">No scenarios defined in the data file.</div>';
    applyScenarioSearch();
    return;
  }

  listEl.innerHTML = all.map((sc, idx) => {
    const inRun = toRun.has(sc.code);
    // Ownership / shared badges
    let ownerBadge = '';
    if (sc.shared) {
      ownerBadge = `<span class="badge" style="background:#f3e5f5;color:#6a1b9a;border:1px solid #ce93d8">🔒 Shared</span>`;
      if (sc.created_by) ownerBadge += `<span style="font-size:10px;color:#90a4ae;margin-left:4px">by: ${esc(sc.created_by)}</span>`;
    } else if (isMine(sc)) {
      ownerBadge = `<span class="badge" style="background:#e8f5e9;color:#2e7d32;border:1px solid #a5d6a7">✏️ Yours</span>`;
    } else if (sc.created_by) {
      ownerBadge = `<span style="font-size:10px;color:#90a4ae">by: ${esc(sc.created_by)}</span>`;
    } else if (isTester) {
      ownerBadge = `<span class="badge" style="background:#eceff1;color:#546e7a;border:1px solid #cfd8dc" title="A company scenario with no owner — read-only for testers. Duplicate it to get an editable copy.">🔒 Company</span>`;
    }
    const versionBadge = sc.version ? `<span style="font-size:10px;color:#78909c;margin-left:4px">v${esc(sc.version)}</span>` : '';
    // Delete button: hidden on a scenario that is read-only for this tester
    const canDelete = !isReadOnlyForMe(sc);
    // Duplicate button: visible on every scenario the user can meaningfully
    // act on — previously this was gated to "tester + shared scenario" only,
    // which hid the feature from test-managers and owners duplicating their
    // own scenarios. Show it everywhere except when the scenario is shared
    // AND the viewer is a tester — in that case a 📋 pill is shown in its
    // own spot (template-duplicate usage was the original use-case).
    const showDuplicate = true;
    let shareButton = '';
    if (isTestManager) {
      const shareTitle = sc.shared ? 'Make private (your use only)' : 'Share with all testers';
      const shareColours = sc.shared ? 'background:#f3e5f5;color:#6a1b9a;border:1px solid #ce93d8' : 'background:#eceff1;color:#78909c;border:1px solid #cfd8dc';
      shareButton = `<button class="btn btn-sm" data-action="toggle-shared" data-idx="${esc(idx)}" title="${shareTitle}" style="font-size:11px;padding:3px 8px;position:relative;z-index:2;${shareColours}">${sc.shared ? '🔒 Shared' : '🔓 Private'}</button>`;
    }
    // data-sc-card ties every control on the card to its scenario (isLockedControl).
    return `
    <div class="scenario-item" data-sc-card="${esc(idx)}">
      <div class="scenario-toggle" style="display:flex;align-items:center;gap:10px">
        <input type="checkbox" ${inRun ? 'checked' : ''}
          data-action="toggle-scenario" data-code="${esc(sc.code)}"
          title="${inRun ? 'Remove from run' : 'Add to run'}"
          style="accent-color:#0090D4;width:18px;height:18px;flex-shrink:0;cursor:pointer">
        <div style="flex:1;min-width:0;cursor:pointer" data-action="toggle-detail" data-idx="${esc(idx)}" title="${esc(sc.description)}">
          <div style="font-weight:700;color:#1a2e40;font-size:13px">${esc(scenarioTitle(sc))} ${ownerBadge} ${versionBadge}</div>
          <div style="font-size:11px;color:#90a4ae;font-family:'Courier New',monospace">${esc(sc.code)}</div>
        </div>
        <div style="display:flex;gap:5px;flex-shrink:0;align-items:center">
          ${scenarioTypeBadge(sc)}
          ${sc.scenarioAction ? `<span class="badge badge-info">${esc(sc.scenarioAction)}</span>` : ''}
          <span class="badge ${inRun ? 'badge-in-run' : 'badge-not-in-run'}" id="inrun-${esc(sc.code)}"
            style="min-width:62px;text-align:center">
            ${inRun ? '✓ In run' : 'Not in run'}
          </span>
          <span class="toggle-arrow" id="arrow-${esc(idx)}" data-action="toggle-detail" data-idx="${esc(idx)}" style="cursor:pointer;padding:4px">▶</span>
          ${shareButton}
          ${showDuplicate ? `<button class="btn btn-sm btn-secondary" data-action="duplicate-scenario" data-idx="${esc(idx)}" title="Duplicate this shared scenario as your own">📋 Duplicate</button>` : ''}
          ${canDelete ? `<button class="row-delete-btn" data-action="delete-scenario" data-idx="${esc(idx)}" title="Delete this scenario">🗑</button>` : ''}
        </div>
      </div>
      <div class="scenario-detail" id="detail-${esc(idx)}"></div>
    </div>`;
  }).join('');
  applyScenarioSearch();
}

function toggleScenario(code, checked) {
  if (!state) return;
  const toRun = state.scenariosToRun || [];
  if (checked && !toRun.includes(code)) {
    state.scenariosToRun = [...toRun, code];
  } else if (!checked) {
    state.scenariosToRun = toRun.filter(c => c !== code);
  }
  // Update the in-run badge without full re-render
  const badge = document.getElementById('inrun-' + code);
  if (badge) {
    badge.className = `badge ${checked ? 'badge-in-run' : 'badge-not-in-run'}`;
    badge.textContent = checked ? '✓ In run' : 'Not in run';
  }
  markDirty();
  applyScenarioSearch();   // #1314: the count, and "Show only ticked"
}

// #1314: on the scenarios the search shows (all of them without a search); a
// hidden scenario keeps its tick.
function selectAll(checked) {
  if (!state) return;
  state.scenariosToRun = runListAfterSelectShown(state.scenariosToRun || [], shownScenarioCodes(), checked);
  renderAll();
  markDirty();
}

function toggleDetail(idx) {
  const detail = document.getElementById(`detail-${esc(idx)}`);
  const arrow  = document.getElementById(`arrow-${esc(idx)}`);
  const isOpen = detail.classList.contains('open');
  if (!isOpen) {
    // Lazy-render detail content
    if (!detail.dataset.rendered) {
      renderScenarioDetail(detail, idx);
      detail.dataset.rendered = '1';
    }
    detail.classList.add('open');
    arrow.classList.add('open');
  } else {
    detail.classList.remove('open');
    arrow.classList.remove('open');
  }
}

// ── Read-only scenario cards (#515) ──────────────────────────────────────────
// A tester may change only their own scenarios; the server discards the rest
// (mergeTesterSave). Two layers keep the editor honest about that:
//   1. renderScenarioDetail() — the ONLY way a card's detail is drawn. On a
//      read-only card it disables every control whose data-action is not on
//      the view-only allowlist (OscarScenarioAccess.READ_ONLY_CARD_ACTIONS).
//   2. isLockedControl() — the click / change / input delegates refuse such a
//      control before dispatching, whatever the rendering says.
// Both are default-deny: a control added to the card later is locked on
// read-only cards without anyone having to remember to gate it.

// The index of the scenario whose card `el` is on, or -1 (renderAll stamps
// data-sc-card on each .scenario-item).
function cardScenarioIndex(el) {
  const card = el?.closest('[data-sc-card]');
  return card ? Number.parseInt(card.dataset.scCard, 10) : -1;
}

// The element with this id on the same card as `el`. Ids inside a card repeat
// when two open cards show the same passenger list (older datafiles share
// entries), and document.getElementById would pick the first — possibly a
// read-only card.
function cardElementById(el, id) {
  const detail = el.closest('.scenario-detail');
  return detail ? detail.querySelector(`[id="${id}"]`) : document.getElementById(id);
}

// True when `el` is a control, on a scenario card, that this user may not use.
function isLockedControl(el) {
  const idx = cardScenarioIndex(el);
  if (idx < 0 || !state) return false;
  return OscarScenarioAccess.isCardActionLocked(el.dataset.action, (state.scenarios || [])[idx], user);
}

function readOnlyBannerHTML(sc) {
  let whose = 'A company scenario with no owner';
  if (sc?.shared) whose = 'Shared by your Test Manager';
  else if (sc?.created_by) whose = `Created by ${esc(sc.created_by)}`;
  return `<div class="ro-banner" role="note">🔒 ${whose} — read-only for testers. Use <strong>📋 Duplicate</strong> to get an editable copy of your own.</div>`;
}

function renderScenarioDetail(detail, idx) {
  detail.innerHTML = buildDetailHTML(idx);
  const sc = state.scenarios[idx];
  if (!isReadOnlyForMe(sc)) return;
  detail.insertAdjacentHTML('afterbegin', readOnlyBannerHTML(sc));
  detail.querySelectorAll('[data-action]').forEach(c => {
    if (OscarScenarioAccess.isAllowedOnReadOnlyCard(c.dataset.action)) return;
    if ('disabled' in c) c.disabled = true;   // input, select, textarea, button
    else c.classList.add('ro-locked');       // pills and other clickable elements
    c.setAttribute('aria-disabled', 'true');
  });
}

// ── Build the detail HTML for one scenario ────────────────────────────────────
// Draw it with renderScenarioDetail(), never by assigning this to innerHTML.
function buildDetailHTML(idx) {
  const sc = state.scenarios[idx];
  const trip = getTrip(sc.tripRequirementId);
  const paxGroup = getPassengers(sc.passengersListId);
  const fulfGroup = getFulfillment(sc.requestedFulfillmentOptionsListId);
  const purchGroup = getPurchaser(sc.purchaserListId);

  const codeReadOnly = isReadOnlyForMe(sc);
  return `
  <!-- Scenario params -->
  <div class="param-section">
    <div class="param-section-head" data-action="toggle-param-section">⚙️ Scenario Parameters<span class="ps-arrow open">▶</span></div>
    <div class="param-section-body open">
      <div class="param-grid">
        <div class="param-field" style="grid-column:1/-1">
          <span class="param-label">Scenario code <span class="param-hint">rename — normalised to A-Z 0-9 _ ; must stay unique</span></span>
          <input class="param-input" type="text" value="${esc(sc.code || '')}"
            style="font-family:'Consolas','Monaco','Courier New',monospace;letter-spacing:.5px"
            data-action="set-scenario-code" data-idx="${esc(idx)}" data-orig="${esc(sc.code || '')}"
            ${codeReadOnly ? 'disabled' : ''}>
        </div>
        ${buildSelect(idx, 'scenarioType',       'Scenario Type',        ENUMS.scenarioType)}
        ${(() => {
          // HTTP action (PATCH / DELETE) is only meaningful for after-sales
          // flows. SALE / Offer / Booking / Fulfillment don't have an Action;
          // showing the dropdown there is confusing and lets users save
          // garbage values. Mirrors the wizard which gates wiz-action the
          // same way (see renderWizardStep3, 's3-action-row' section).
          const scType = state.scenarios[idx]?.scenarioType;
          if (scType !== 'REFUND' && scType !== 'EXCHANGE') return '';
          // #663: "none" stops after the offer; it read as a blank to fill.
          return buildSelect(idx, 'scenarioAction', 'Action', ENUMS.scenarioAction, ACTION_HINT[scType]);
        })()}
        ${/* requestedInformationProbe moved to the Non Happy Flow customisation
            section in v1.11.100 — sits alongside passengerExternalRefFormat in
            the new "Field-shape & payload probes" sub-group. The Tester Guide
            §4.8 always classified it as NHF; the wizard now matches. */ ''}
        ${buildSelect(idx, 'bookingPurchaserMode', 'Purchaser at Booking', ENUMS.bookingPurchaserMode,
          'Where the purchaser is supplied. Inline (default): sent in the booking request. Deferred: omitted at booking, then POSTed to /bookings/{id}/purchaser (happy — also triggers any purchaser requestedInformation). Omit: never supplied. Invalid: POST a bad purchaser, expect an RFC-9457 Problem. Invalid at booking: the bad purchaser in the booking itself, one field per pass; a run uses it for Invalid when the Test Framework says the provider takes no purchaser after the booking.')}
        ${buildSelect(idx, 'loggingType',        'Logging Level',        ENUMS.loggingType)}
        ${buildSelect(idx, 'stepFailurePolicy',  'Step Failure Policy',  ENUMS.stepFailurePolicy,
          'What a failed non-critical step (passenger PATCH/GET) does. Hard stop (default): abandon the scenario, loop to the next one. Continue: record the failure, warn, and keep testing the remaining steps (fulfillment & co) — the scenario verdict stays FAILED. Offer/booking failures always hard-stop.')}
        ${buildSelect(idx, 'desiredFlexibility', 'Desired Flexibility',
          [null, ...fwFilter(ENUMS.desiredFlexibility.filter(v => v != null), wizData.framework?.offerCriteria?.flexibilities)],
          'Flexibility tier that will be selected from the offer')}
        ${buildText(idx, 'expectedProduct', 'Expected product', 'code or name, e.g. a code from GET /products',
          'The product (tariff) the offer must hold (#598): its code, or words of its name. No offer holding it fails the scenario and stops it; the fulfilled booking must hold it. Empty: chosen on the flexibility only. A group tariff (#599) also needs the COLLECTIVE offer mode in the offer search criteria.')}
        ${buildText(idx, 'legTravelClasses', 'Travel class per leg', 'e.g. FIRST, SECOND',
          'The class expected on each leg, in the order of the legs (#600): for a train with a first class and one without. The request asks for every class named; the offer chosen must give each leg its class, by an admission of its own or by a supplement on that leg, and so must the booking. Empty: the travel class criterion applies.')}
        ${buildText(idx, 'simulatorFaults', 'Simulator faults', 'e.g. offer.price-below-parts, booking.passenger-dropped',
          'For the OSDM simulator only (#833): the faults it answers this scenario with, to check that OSCAR reports them. Codes of the simulator documentation, separated by commas. Sent in the X-Simulator-Faults header, which a real provider ignores. Empty: no fault.')}
        ${buildFareFields(idx)}
        ${buildSelect(idx, 'expectedProductAbsent', 'Expected product absent', ENUMS.expectedProductAbsent,
          'Negative test (#599). On: no offer may hold the expected product above, for example a group its rules exclude (too many passengers, too many adults, a weekday). Passes when none does, fails when one does; the scenario ends after the offer either way.')}
        ${buildSelect(idx, 'offerSearchProbe', 'Offer search probe', ENUMS.offerSearchProbe,
          'Offer search probe (#780). On: the scenario tests the options of its offer search criteria. After the offer step, an option no offer keeps to, or that the provider says it ignored, fails; the scenario ends after the offer either way. The catalogue makes one per option value the Test Framework declares.')}
        ${String(state.scenarios[idx]?.scenarioType || '').includes('REFUND') ? `
        <div class="param-field">
          <span class="param-label">Refund receipt wait (min) <span class="param-hint">${esc('Refund receipt (#603). After the refund, the booking is read again every 15 seconds until a receipt (a document of type INFORMATION) appears, for up to this many minutes (1 to 60); none by then fails the scenario. Some providers add it some minutes after the refund. Empty: not awaited.')}</span></span>
          <input class="param-input" type="number" min="1" max="60"
            value="${esc(state.scenarios[idx]?.refundReceiptMaxWaitMinutes ?? '')}"
            placeholder="leave empty = not awaited"
            data-action="set-scenario-receipt-wait-minutes" data-idx="${esc(idx)}">
        </div>` : ''}
        ${buildSelect(idx, 'idempotencyCheck', 'Idempotency-Key test', ENUMS.idempotencyCheck,
          'Idempotency-Key (#604). On: POST /bookings and POST /bookings/{id}/fulfillments carry an Idempotency-Key and are each sent again with the same key; the same booking, or the same fulfillments, must come back, and no second booking. The booking is also sent with another key, which must give a new booking (it is left pre-booked and expires).')}
        ${buildSelect(idx, 'offersByTripIds', 'Offers by trip id', ENUMS.offersByTripIds,
          'Offers asked by trip id (#602). On: POST /trips-collection is asked with the origin, destination and time of the SEARCH trip; the trip of its train number, or else the first leaving at that time or later, is taken, and POST /offers names it in tripIds. One-way only: a return or a SPECIFICATION trip is asked as before.')}
        ${buildSelect(idx, 'tripIdsExpectRejection', 'Unknown trip id refused', ENUMS.tripIdsExpectRejection,
          'Negative test (#602). On: POST /offers names a trip id the provider never gave, and must be refused (4xx + RFC-9457 Problem); the scenario ends there.')}
        ${buildSelect(idx, 'confirmAgainProbe', 'Booking confirmed twice', ENUMS.confirmAgainProbe,
          'Negative test (#700). On: once the booking is confirmed, POST /bookings/{id}/fulfillments is sent again without an Idempotency-Key. The same fulfillments, or a 4xx refusal, are expected; new tickets fail.')}
        ${state.scenarios[idx]?.scenarioType === 'REFUND' ? `${buildSelect(idx, 'refundAgainProbe', 'Refunded ticket refunded again', ENUMS.refundAgainProbe,
          'Negative test (#700). On: once the refund is confirmed, a refund offer is asked again for the refunded tickets and must be refused (4xx + RFC-9457 Problem).')}
        ${buildSelect(idx, 'exchangeRefundedProbe', 'Refunded ticket exchanged', ENUMS.exchangeRefundedProbe,
          'Negative test (#700). On: once the refund is confirmed, an exchange offer is asked for the refunded tickets and must be refused (4xx + RFC-9457 Problem).')}` : ''}
        <div class="param-field">
          <span class="param-label">Departure in days from today <span class="param-hint">${esc('The scenario\'s own departure date (#704), in days from the day of the run: 0 today, -1 yesterday, 90 in ninety days (between -366 and 1000). It replaces the lead time and the trip\'s weekday. For the sales-horizon and past-departure tests. Empty: the run\'s usual date.')}</span></span>
          <input class="param-input" type="number" min="-366" max="1000"
            value="${esc(state.scenarios[idx]?.departureDaysFromToday ?? '')}"
            placeholder="leave empty = usual date"
            data-action="set-scenario-departure-days" data-idx="${esc(idx)}">
        </div>
        ${buildSelect(idx, 'departureExpectRejection', 'Departure date refused', ENUMS.departureExpectRejection,
          'Negative test (#704). On: the departure date above is one the provider must not sell, in the past or beyond its sales horizon (Test Framework → Offer Criteria). POST /offers must refuse it (4xx + RFC-9457 Problem) or give no offer; offers given fail. The scenario ends there.')}
        ${buildSelect(idx, 'emptyPassengersExpectRejection', 'No passenger refused', ENUMS.emptyPassengersExpectRejection,
          'Negative test (#703). On: POST /offers is sent with no passenger (OSDM requires at least one) and must be refused (4xx + RFC-9457 Problem); the scenario ends there.')}
        ${buildSelect(idx, 'passengerLimitExpectRejection', 'Over the passenger limit', ENUMS.passengerLimitExpectRejection,
          'Negative test (#699). On: the scenario\'s passengers are one more than the provider\'s maximum (Test Framework → Passenger Types). POST /offers must refuse them (4xx + RFC-9457 Problem, or no offer), or else POST /bookings must; the scenario ends at the refusal, and a booking made over the limit fails.')}
        ${buildLostCardFields(idx)}
        ${buildDirectBookingFields(idx)}
        ${buildSelect(idx, 'nutsCodeExpectRejection', 'Unknown NUTS code refused', ENUMS.nutsCodeExpectRejection,
          'Negative test (#1266), for a trip without a trip by NUTS codes. On: the NUTS codes of the trip are ones the provider does not know; POST /offers must refuse them (4xx + RFC-9457 Problem) or give no offer; offers given fail. The scenario ends there.')}
        ${buildSelect(idx, 'nonTripFaresExpectRejection', 'Fares without a trip refused', ENUMS.nonTripFaresExpectRejection,
          'Negative test (#1444), for a trip without a trip that asks fare parts (Offer search → Offer parts, FARE_ADMISSION). OSDM describes online fares for a trip only. On: POST /offers must refuse it (4xx + RFC-9457 Problem) or give no fare; fares given are a warning. The scenario ends there.')}
        ${(() => {
          // Hide the Overrule Code selector when the framework does not enable
          // IROPS for this scenario type. Shown only for REFUND / EXCHANGE
          // scenarios whose _IROPS flow is in salesFlows, and the codes
          // offered are intersected with fw.iropsCodes.<type>.
          const scType = state.scenarios[idx]?.scenarioType;
          if (!fwSupportsIrops(scType)) return '';
          const codes = overruleCodeChoices(scType, state.scenarios[idx]);
          // The refusal probe (#596) is graded at 10. POST Refund Offers: refunds only.
          const probe = scType === 'REFUND'
            ? buildSelect(idx, 'overruleCodeExpectRejection', 'Overrule code refused', ENUMS.overruleCodeExpectRejection,
              'Negative test (#596). On: the provider is expected to refuse the overrule code above (4xx + RFC-9457 Problem) at 10. POST Refund Offers, and the scenario ends there. Pick a code it does not support; every listed code is offered while this is on.')
            : '';
          return buildSelect(idx, 'overruleCode', 'Overrule Code', codes,
            'Reason code used when overruling the refund/exchange policy') + probe;
        })()}
        ${buildPartialRefundFields(idx, sc)}
        ${buildText(idx,   'osdmVersion',        'OSDM Version',         'e.g. 3.4')}
      </div>
    </div>
  </div>

  <!-- Non Happy Flow customisation — all expired-X negative tests grouped -->
  ${buildNonHappyFlowSection(idx, sc)}

  <!-- Sales flow actions (SALE scenarios only) -->
  ${buildSalesFlowActionsSection(idx, sc)}

  <!-- Trip requirement -->
  ${buildTripSection(idx, sc, trip)}

  <!-- #959: what an exchange is for -->
  ${buildExchangeSection(idx, sc)}

  <!-- Offer search criteria -->
  ${buildOfferSection(idx, sc)}

  <!-- Fulfillment options -->
  ${buildFulfillmentSection(idx, sc, fulfGroup)}

  <!-- Passengers -->
  ${buildPassengersSection(idx, sc, paxGroup)}

  <!-- Purchaser -->
  ${buildPurchaserSection(idx, sc, purchGroup)}
  `;
}

// ── Scenario field builders ───────────────────────────────────────────────────

// Catalog of optional intermediate SALE-flow actions a user may opt in to.
// Each pill maps 1:1 to a step the Bruno test collection may execute between
// POST /bookings and POST /fulfillments. The library-bruno side reads these
// flags from the generated data file (via scenarioParser) and decides whether
// to run each step. Scope labels feed the Vendor Capability Matrix.
const SALES_FLOW_ACTIONS = [
  { key: 'patchPassengers', label: 'PATCH passengers', icon: '👤',
    description: 'Change passenger info between booking and fulfillment' },
  { key: 'placeSelection',  label: 'Place selection',  icon: '🪑',
    description: 'Pick specific seats when the offer has reservable parts' },
  { key: 'addAncillary',    label: 'Add ancillary',    icon: '🧳',
    description: 'Add an ancillary item when the offer has ancillaryOfferParts' },
  { key: 'getBooking',      label: 'GET booking',      icon: '🔄',
    description: 'Read the booking back after creation for consistency checks' },
  { key: 'deleteAncillary', label: 'Delete ancillary', icon: '✕',
    description: 'Remove a previously added ancillary (tests the reverse path)' },
];

// Place-selection modes (issue #107). Two genuinely different OSDM mechanisms,
// not "the same call at two times" — so the labels avoid the misleading
// pre/post-booking framing. The Test Framework declares which it supports
// (placeSelection.supportedModes); each scenario picks one from that menu.
const PLACE_SELECTION_MODES = [
  { key: 'SEATMAP_AT_OFFER', label: 'Seat map at offer', icon: '🪑',
    description: 'Traveller picks a seat before the booking is created (the seat may affect the price). Seat map → BookingRequest.placeSelections.' },
  { key: 'ADD_TO_BOOKING',   label: 'Add reservation to a booking', icon: '➕',
    description: 'A seat reservation is added after the booking already exists (e.g. SNCF first-class TGV). Adds an offer part to the booking.' },
];

// Defaults for newly-created scenarios: all actions OFF. The user opts in
// explicitly to each step they want to exercise. Legacy scenarios loaded
// from a data file that pre-dates this feature (no salesFlowActions field)
// are migrated separately by migrateLegacySalesFlowActions() to all-on,
// so their pre-existing behaviour is preserved — only *new* scenarios
// created through the OSCAR UI inherit the all-off default.
function defaultSalesFlowActions() {
  const o = {};
  SALES_FLOW_ACTIONS.forEach(a => { o[a.key] = false; });
  return o;
}

// On data-file load, any scenario missing salesFlowActions is treated as
// legacy: it predates this feature and was exercising every step in the
// library-bruno pipeline. Backfill with all-enabled so the UI displays
// the historic behaviour and nothing silently changes. Called from
// refreshAllSections once the datafile is loaded into state.
function migrateLegacySalesFlowActions() {
  (state && state.scenarios || []).forEach(sc => {
    if (!sc || sc.salesFlowActions && typeof sc.salesFlowActions === 'object') return;
    sc.salesFlowActions = {};
    SALES_FLOW_ACTIONS.forEach(a => { sc.salesFlowActions[a.key] = true; });
  });
}

/**
 * Ensure every scenario has at least an empty `offerSearchCriteria` object.
 *
 * The Bruno test collection (library-bruno/scenarioParser.js) treats a missing
 * `offerSearchCriteria` as "legacy datafile" and injects hard-coded fallback
 * values (currency=EUR, offerMode=INDIVIDUAL, requestedOfferParts=[ADMISSION,
 * RESERVATION]) — which is exactly the behaviour OSDM users do NOT want when
 * they leave criteria blank in the wizard.
 *
 * Per OSDM spec, every offer-search criterion is optional. By guaranteeing the
 * object exists (empty by default), we tell Bruno "this scenario was authored
 * — send only what is explicitly present", which yields a request body with
 * none of those fields. The user's choices in the edit panel populate this
 * object incrementally via setOfferField / toggleOfferArray.
 *
 * Bruno standalone behaviour is unchanged: very old datafiles that genuinely
 * lack the field still hit the legacy fallback.
 */
function migrateMissingOfferSearchCriteria() {
  (state && state.scenarios || []).forEach(sc => {
    if (!sc) return;
    if (!sc.offerSearchCriteria || typeof sc.offerSearchCriteria !== 'object') {
      sc.offerSearchCriteria = {};
    }
  });
}

// Render a "Booking Flow Actions" param-section. Applies to every scenario
// that goes through the common booking flow — SALE exercises it end-to-end,
// REFUND and EXCHANGE run the same booking → fulfilment prelude before
// their dedicated aftersales steps. Hidden only when the scenario type is
// unset (null).
// ── Tiny printf-style preview helper for the externalRef format probe ─────
// Same parser as library-bruno/scenarioParser.js applyExternalRefFormat() —
// duplicated here only because the wizard renders a live preview and we
// don't want a server round-trip per keystroke. Keep the two in sync (a
// unit test in bruno-externalrefformat.test.js anchors the canonical
// behaviour; if the regex changes there, change it here too).
function previewExternalRef(pattern, n) {
  if (!pattern) return '';
  return String(pattern).replace(/%0?(\d*)d/, function (_, width) {
    const w = Number.parseInt(width || '0', 10);
    return String(n).padStart(w, '0');
  });
}

// ── Non Happy Flow customisation section ─────────────────────────────────
//
// All "expired-X" negative tests live here, grouped by the OSDM resource that
// expires (Offer / Booking / AddReservation / AddAncillary / RefundOffer /
// ExchangeOffer). Each row is one timer pair: an on/off dropdown + an
// optional per-scenario Max wait (min) input. The runner auto-extends the
// worker SIGTERM to cover the largest Max wait among the enabled timers
// (see EXPIRED_FLOW_TIMERS in src/worker/runner.js); clamped at
// RUN_HARD_MAX_TIMEOUT_MS.
//
// In addition to the expired-X timers, this section hosts the
// `passengerExternalRefFormat` probe — a text input that overrides the
// default 00001-style passenger reference used everywhere in the offer and
// booking requests. Lets the tester probe how providers handle non-standard
// shapes (e.g. Paxone rejects "PAX1" with a catch-all Schema validation
// error; v1.11.98 made the wizard default to "00001" — this probe lets you
// deliberately go back to the rejected shape, or try ABC-001, etc., and
// document what each provider accepts).
//
// Refund/Exchange rows are conditionally shown — they only make sense for
// REFUND / EXCHANGE scenarios respectively (the underlying request flows
// don't even fire on a SALE scenario). When hidden, the underlying enum
// stays 'off' so an existing tester-saved value doesn't accidentally arm
// a test that can never reach its request.
// ── Partial refund fields (#218) ────────────────────────────────────────────
// Inline block inside the SCENARIO PARAMETERS section, only shown when the
// scenario type is REFUND. Two orthogonal axes (legs / passengers) each with
// their own scope picker. Inline validation hints when the configured scope
// can't be satisfied:
//   - per-pax requires ≥2 passengers in the resolved passengersList
//   - per-leg with a SPECIFICATION trip requires the trip to have ≥2 legs
//     (a multi-leg one-way OR a return-trip)
//   - outbound / inbound scope require a return-trip; hidden otherwise
// SEARCH-mode trips can't be statically checked for leg-count — the runtime
// degradation in 10.yml handles that case with a WARNING.
function buildPartialRefundFields(idx, sc) {
  if (sc?.scenarioType !== 'REFUND') return '';

  // Resolve passengersList + tripRequirement via the canonical state.* helpers
  // already defined at the top of this file (getPassengers / getTrip). The
  // earlier wizData.* lookups never matched anything because wizData is the
  // collection-export shape and uses singular `passengersList` / plural
  // `tripRequirements` under `state`, not `wizData`. Reported via screenshot:
  // the per-pax warning fired even on a 5-passenger scenario.
  const paxGroup = getPassengers(sc.passengersListId);
  const resolvedPassengerCount = Array.isArray(paxGroup.passengers) ? paxGroup.passengers.length : 0;
  const tripRequirement = getTrip(sc.tripRequirementId);
  const isSpec  = tripRequirement?.tripType === 'SPECIFICATION';
  const specLegCount = isSpec && Array.isArray(tripRequirement.legs) ? tripRequirement.legs.length : 0;
  const isReturn = !!(tripRequirement && (tripRequirement.returnSearchParameters || tripRequirement.tripType === 'RETURN'));

  // Build leg-selection options: drop outbound/inbound when not a return-trip.
  const legOptions = isReturn
    ? ENUMS.partialRefundLegSelection
    : ENUMS.partialRefundLegSelection.filter(v => v !== 'outbound' && v !== 'inbound');

  const byLegOn = sc.partialRefundByLeg === 'on' || sc.partialRefundByLeg === true;
  const byPaxOn = sc.partialRefundByPax === 'on' || sc.partialRefundByPax === true;

  // Inline warnings — emit only when the user has TURNED THE OPTION ON and it
  // can't be satisfied, so the editor isn't noisy.
  let warnings = '';
  if (byPaxOn && resolvedPassengerCount < 2) {
    warnings += `<div style="color:#c81010;font-size:12px;margin-top:4px">⚠ Per-passenger partial refund requires ≥2 passengers. The selected passengersList has ${resolvedPassengerCount}.</div>`;
  }
  if (byLegOn && isSpec && specLegCount < 2) {
    warnings += `<div style="color:#c81010;font-size:12px;margin-top:4px">⚠ Per-leg partial refund requires a multi-leg trip. The SPECIFICATION trip has ${specLegCount} leg(s).</div>`;
  }
  if (byLegOn && isSpec && !isReturn &&
      (sc.partialRefundLegSelection === 'outbound' || sc.partialRefundLegSelection === 'inbound')) {
    warnings += `<div style="color:#c81010;font-size:12px;margin-top:4px">⚠ 'outbound' / 'inbound' selection requires a return-trip; this scenario's trip is one-way. OSCAR will fall back to 'first'.</div>`;
  }
  if (byLegOn && !isSpec) {
    warnings += `<div style="color:#90a4ae;font-size:11px;margin-top:4px">ℹ SEARCH-mode trip: leg count is unknown at authoring time. If the returned offer has only one leg, the test degrades to full refund with a [WARNING].</div>`;
  }
  // Framework-gating soft validation (#218 follow-up — "golden rule" v1.11.105).
  // The Test Framework wizard's REFUND_PARTIAL after-sales card declares
  // whether the provider supports partial-refund scope. When the scenario
  // arms partial without the framework declaring it, surface an amber
  // banner with a deep-link to Step 1 so the Test Manager can either
  // tick the declaration or unset the scenario flag. Soft: save is not
  // blocked; the runtime emits an equivalent [WARNING].
  const byFulfillmentOn = isArmed(sc.partialRefundByFulfillment);
  if ((byLegOn || byPaxOn || byFulfillmentOn) && !fwDeclaresPartialRefund(sc.scenarioType)) {
    warnings += `<div style="color:#e65100;font-size:12px;margin-top:4px;padding:6px 8px;border:1px solid #ffb74d;border-radius:4px;background:#fff8e1">
      ⚠ Test Framework does not declare <strong>REFUND_PARTIAL</strong> for ${esc(sc.scenarioType || 'REFUND')} scenarios.
      The scenario will still run; runtime will degrade where the wire can't carry the scope.
      <span style="display:block;margin-top:3px;font-size:11px;color:#bf6f00">
        Fix: tick the Partial card in Test Framework → ✂️ Refund row, or unset the per-leg/per-pax flags here.
      </span>
    </div>`;
  }

  warnings += partialScopeWarningHtml(sc);

  return `
    <div class="param-field" style="grid-column: span 2; padding:8px;border:1px dashed #b0bec5;border-radius:6px;margin-top:6px">
      <div style="font-size:11px;text-transform:uppercase;letter-spacing:0.8px;color:#90a4ae;margin-bottom:6px">Partial refund (#218)</div>
      ${buildSelect(idx, 'partialRefundByLeg', 'Per-leg', ENUMS.partialRefundByLeg,
        'When on, scope the refund to one leg of a multi-leg trip via OSDM RefundSpecification.bookingPartIds. Requires the booking to have ≥2 admissions (= legs).')}
      ${byLegOn ? buildSelect(idx, 'partialRefundLegSelection', 'Leg target', legOptions,
        'Which leg to refund. outbound / inbound require a return-trip.') : ''}
      ${buildSelect(idx, 'partialRefundByPax', 'Per-passenger', ENUMS.partialRefundByPax,
        'When on, scope the refund to one passenger via OSDM RefundSpecification.passengerIds. Requires ≥2 passengers in the booking.')}
      ${byPaxOn ? buildSelect(idx, 'partialRefundPaxSelection', 'Passenger target', ENUMS.partialRefundPaxSelection,
        'Which passengers to refund: the first, the last, or the last third (rounded up) in the booking order.') : ''}
      ${buildRefundByFulfillmentFields(idx, sc, isReturn)}
      ${warnings}
      <div style="font-size:11px;color:#90a4ae;margin-top:6px;line-height:1.4">
        Both axes can be combined (per-leg AND per-pax) → refund one passenger on one leg.
        When the booking can't satisfy the requested scope at runtime (single-leg trip / single passenger),
        OSCAR logs a <code>[WARNING]</code> and degrades to full refund.
      </div>
    </div>`;
}

// #595: the refund of one whole fulfillment, for providers that refund per
// fulfillment only (a scope by leg or passenger is refused there). The target
// is by position or by direction: what a fulfillment holds depends on how the
// provider divides the booking.
function buildRefundByFulfillmentFields(idx, sc, isReturnTrip) {
  const on = isArmed(sc.partialRefundByFulfillment);
  const hasReturn = isReturnTrip || sc.offerSearchCriteria?.returnOffsetDays != null;
  const options = hasReturn
    ? ENUMS.partialRefundFulfillmentSelection
    : ENUMS.partialRefundFulfillmentSelection.filter(v => v !== 'outbound' && v !== 'inbound');
  let note = '';
  if (on && (isArmed(sc.partialRefundByLeg) || isArmed(sc.partialRefundByPax))) {
    note = `<div style="color:#e65100;font-size:12px;margin-top:4px">⚠ Per-fulfillment is on: the per-leg and per-passenger settings are not used.</div>`;
  }
  return `${buildSelect(idx, 'partialRefundByFulfillment', 'Per-fulfillment', ENUMS.partialRefundByFulfillment,
      'When on, refund one whole fulfillment (only fulfillmentIds is sent, no refundSpecifications). For providers that refund per fulfillment. Requires ≥2 fulfillments in the booking.')}
      ${on ? buildSelect(idx, 'partialRefundFulfillmentSelection', 'Fulfillment target', options,
        'Which fulfillment: first or last of the booking, or the one holding the outbound or inbound trip of a return.') : ''}
      ${note}`;
}

// ── Badge renderer ────────────────────────────────────────────────────────
// One small inline-block pill; amber when anything is armed, neutral grey
// when not. Same shape as the rest of the wizard's count badges so we don't
// introduce a new visual vocabulary.
function armedCountBadge(n, total, suffix) {
  const armed = n > 0;
  const bg    = armed ? '#FCC44D' : '#eceff1';
  const fg    = armed ? '#005A8A' : '#90a4ae';
  return `<span style="display:inline-block;padding:1px 8px;border-radius:10px;font-size:10px;font-weight:700;background:${bg};color:${fg};margin-left:8px;vertical-align:middle">${n} of ${total}${suffix ? ' ' + suffix : ''}</span>`;
}

function buildNonHappyFlowSection(idx, sc) {
  const scType = sc?.scenarioType || '';
  const showRefund   = (scType === 'REFUND');
  const showExchange = (scType === 'EXCHANGE');

  // One timer row = the test-on/off select + the Max wait number input.
  // `action` is the dataset.action of the Max-wait input (must be an entry of
  // INPUT_ACTIONS, the table of what an input does, below).
  function timerRow(testField, testLabel, testHint, waitField, waitHint, action) {
    const val = state.scenarios[idx]?.[waitField];
    return `
      ${buildSelect(idx, testField, testLabel, ENUMS[testField], testHint)}
      <div class="param-field">
        <span class="param-label">Max wait (min) <span class="param-hint">${esc(waitHint)}</span></span>
        <input class="param-input" type="number" min="1" max="60"
          value="${esc(val != null ? val : '')}"
          placeholder="leave empty = server default"
          data-action="${esc(action)}" data-idx="${esc(idx)}">
      </div>`;
  }

  // Refund / Exchange rows hidden when the scenarioType doesn't enable that
  // flow at all — keeps the section honest.
  const refundRow = showRefund ? timerRow(
    'expiredRefundOfferTest',         'Expired refund-offer test',
    'Negative test. On: after refund offers are returned (10. POST Refund Offers), OSCAR waits until just past refundOffers[0].validUntil, then attempts 13. PATCH Refund Offer (CONFIRMED) and asserts the provider rejects it. Skips with a WARNING if the wait would exceed the run budget. REFUND scenarios only.',
    'expiredRefundOfferMaxWaitMinutes',
    'Optional. Per-scenario wait budget for the expired-refund-offer test. Same auto-extend semantics as the other expired-X tests.',
    'set-scenario-max-wait-refund-offer-minutes',
  ) : '';

  const exchangeRow = showExchange ? timerRow(
    'expiredExchangeOfferTest',       'Expired exchange-offer test',
    'Negative test. On: after exchange offers are returned (10. POST Exchange Offers), OSCAR waits until just past exchangeOffers[0].preBookableUntil (note the spec uses preBookableUntil here, NOT validUntil — see OSDM Spec Deviations #25), then attempts 11. POST Exchange Operations and asserts the provider rejects it. EXCHANGE scenarios only.',
    'expiredExchangeOfferMaxWaitMinutes',
    'Optional. Per-scenario wait budget for the expired-exchange-offer test.',
    'set-scenario-max-wait-exchange-offer-minutes',
  ) : '';

  // ── Counters for the badge UI ─────────────────────────────────────────────
  // Counted on the wizard side rather than computed in a derived state — kept
  // tiny so the badge updates correctly on every keystroke / dropdown change.
  const TIMER_FIELDS = [
    'expiredOfferTest',
    'expiredBookingTest',
    'expiredAddReservationOfferTest',
    'expiredAddAncillaryOfferTest',
    'expiredRefundOfferTest',
    'expiredExchangeOfferTest',
  ];
  const sc0 = state.scenarios[idx] || {};
  const totalTimers = 4 + (showRefund ? 1 : 0) + (showExchange ? 1 : 0);
  const armedTimers = TIMER_FIELDS.filter(f => sc0[f] === 'on').length;

  // Shape-probe armed when:
  //   - requestedInformationProbe is set to a non-null value other than 'off'
  //     (the null sentinel renders as "— none —" in the wizard);
  //   - passengerExternalRefFormat contains a %d / %0Nd placeholder.
  // Both armed conditions match what the runtime actually does — a malformed
  // ref-format value still arms the probe in spirit, but the runtime logs a
  // [WARNING] and degrades to default; counting it as armed would mislead.
  const SHAPE_PROBES_TOTAL = 2;
  let armedShapes = 0;
  if (sc0.requestedInformationProbe != null && sc0.requestedInformationProbe !== 'off') armedShapes++;
  if (sc0.passengerExternalRefFormat && /%0?\d*d/.test(sc0.passengerExternalRefFormat)) armedShapes++;

  // ── Place-selection probes (#378) — corrupt the booking's placeSelections,
  // one probe per pass, inside the booking step (one-scenario sweep).
  const PLACE_PROBE_ITEMS = [
    { key: 'omitPlaceSelections', label: 'Omit placeSelections', icon: '🚫',
      desc: 'Send the booking WITHOUT placeSelections although the offer demands a compartment choice (IRT/NJ). Expected: 4xx + RFC-9457 Problem. Accepted with a provider-chosen placeAllocation → WARNING (auto-allocation is OSDM-tolerated). Accepted with no allocation → FAIL (nobody knows which compartment was sold).' },
    { key: 'unknownAccommodationType', label: 'Unknown accommodation type', icon: '👻',
      desc: 'Ask for accommodationType HAMMOCK — a value unknown to the AccommodationType code list (x-extensible-enum). Expected: 400 + Problem (recommended). Accepted → WARNING (tolerant reader). 5xx crash → FAIL.' },
    { key: 'wrongReservationId', label: 'Wrong reservationId', icon: '🎭',
      desc: 'Reference a reservationId that exists in NO reservation offer part of the selected offer. Expected: 4xx Problem. Accepted → FAIL (referential-integrity violation).' },
  ];
  const PLACE_PROBES_TOTAL = PLACE_PROBE_ITEMS.length;
  const ppSel = (sc0.placeSelectionProbes && typeof sc0.placeSelectionProbes === 'object') ? sc0.placeSelectionProbes : {};
  const armedPlaceProbes = PLACE_PROBE_ITEMS.filter(p => ppSel[p.key] === true).length;

  const totalArmed = armedTimers + armedShapes + armedPlaceProbes;

  // Auto-expand a sub-group when anything inside it is armed; otherwise stay
  // collapsed. The user can still toggle manually via the standard
  // toggle-param-section handler — re-renders preserve the manual state by
  // matching on header text (see reRenderScenarioDetail).
  const timersOpenClass = armedTimers > 0 ? ' open' : '';
  const shapesOpenClass = armedShapes > 0 ? ' open' : '';
  const placeProbesOpenClass = armedPlaceProbes > 0 ? ' open' : '';
  const topOpenClass    = totalArmed > 0 ? ' open' : '';

  // ── Field-shape probes sub-section (requestedInfoProbe + format probe) ────
  // requestedInformationProbe MOVED here from SCENARIO PARAMETERS in v1.11.100.
  // The Tester Guide §4.8 always classified it as NHF; the wizard now matches.
  const shapeProbesSubsection = `
        <div class="param-section" style="margin-top:14px;border:1px solid #cfd8dc;border-radius:6px;background:#f7f9fa">
          <div class="param-section-head" style="font-size:13px;padding:8px 12px;cursor:pointer" data-action="toggle-param-section">
            🪪 Field-shape &amp; payload probes
            <span class="param-hint" style="text-transform:none;letter-spacing:0;font-weight:400;color:#90a4ae;margin-left:6px">alter the request, document provider strictness</span>
            ${armedCountBadge(armedShapes, SHAPE_PROBES_TOTAL, 'armed')}
            <span class="ps-arrow${shapesOpenClass}" style="float:right">▶</span>
          </div>
          <div class="param-section-body${shapesOpenClass}" style="padding:10px 14px">
            <!-- RequestedInfo probe — matched to the format-probe presentation:
                 dashed-border box with an uppercase mini-header, the dropdown
                 sized to its longest enum value, and the explanation as a
                 full-width hint underneath. Drops the cramped param-grid
                 label-column buildSelect produces so the long hint stops
                 squeezing into a narrow vertical strip. Same data-action
                 ('set-scenario') and data-field ('requestedInformationProbe')
                 as before — runtime / save semantics unchanged. -->
            ${(function buildRequestedInfoProbe() {
              const sc = state.scenarios[idx] || {};
              const current = sc.requestedInformationProbe;
              const opts = ENUMS.requestedInformationProbe.map(o =>
                `<option value="${esc(optionValue(o))}" ${optionValue(current) === optionValue(o) ? 'selected' : ''}>${esc(lbl(o))}</option>`
              ).join('');
              return `
              <div style="padding:10px;border:1px dashed #b0bec5;border-radius:6px">
                <div style="font-size:11px;text-transform:uppercase;letter-spacing:0.8px;color:#90a4ae;margin-bottom:6px">RequestedInfo probe</div>
                <select class="param-input param-select" style="max-width:340px"
                  data-action="set-scenario" data-idx="${esc(idx)}" data-field="requestedInformationProbe" data-nullable="true">
                  ${opts}
                </select>
                <div style="font-size:11px;color:#90a4ae;margin-top:6px;line-height:1.5">
                  Negative test for OSDM <code>requestedInformation</code>.
                  <strong>Off</strong>: auto-provide demanded fields (happy path).
                  <strong>Omit</strong> / <strong>Invalid</strong>: deliberately withhold or send bad values,
                  then assert the provider rejects with a conformant RFC-9457 <code>Problem</code>.
                </div>
              </div>`;
            })()}
            <!-- Passenger external-ref format probe — non-timer NHF parameter.
                 Runtime applies the printf-style pattern to every passenger
                 reference sent to the provider; empty = default 00001-style. -->
            ${(function buildExternalRefFormatProbe() {
              const sc = state.scenarios[idx] || {};
              const current = sc.passengerExternalRefFormat || '';
              const hasPlaceholder = /%0?\d*d/.test(current);
              const isError = current && !hasPlaceholder;
              const previewLine = (current && hasPlaceholder)
                ? `<div style="font-size:11px;color:#37474f;margin-top:6px">Preview · ${esc(previewExternalRef(current, 1))}, ${esc(previewExternalRef(current, 2))}, ${esc(previewExternalRef(current, 3))}, …</div>`
                : '';
              const errorLine = isError
                ? `<div style="color:#c81010;font-size:12px;margin-top:6px">⚠ Pattern must contain <code>%d</code> or <code>%0Nd</code> (e.g. <code>%04d</code>). Without a placeholder, the runtime can't substitute the passenger index.</div>`
                : '';
              const hintLine = !current
                ? `<div style="font-size:11px;color:#90a4ae;margin-top:6px;line-height:1.5">Empty (default): wizard generates <code>00001</code>, <code>00002</code>, … — accepted by every production provider. Set to e.g. <code>PAX%04d</code> to probe how a provider handles a non-standard shape. The same pattern is applied across the entire run (offer → booking → refund/exchange).</div>`
                : '';
              return `
              <div style="margin-top:10px;padding:10px;border:1px dashed #b0bec5;border-radius:6px">
                <div style="font-size:11px;text-transform:uppercase;letter-spacing:0.8px;color:#90a4ae;margin-bottom:6px">Passenger external-ref format probe</div>
                <input class="param-input" type="text" style="font-family:Consolas,monospace;font-size:13px;width:100%;max-width:340px"
                  value="${esc(current)}"
                  placeholder="off — leave empty for default 00001-style"
                  data-action="set-scenario-text" data-field="passengerExternalRefFormat" data-idx="${esc(idx)}">
                ${previewLine}
                ${errorLine}
                ${hintLine}
              </div>`;
            })()}
          </div>
        </div>`;

  // ── Place-selection probes sub-section (#378) ─────────────────────────────
  // Same visual vocabulary as the field-shape probes: dashed-border box per
  // probe, pill toggle + explanation. Probes run INSIDE the booking step as a
  // one-scenario sweep (see the footer note); runtime auto-skips keep them
  // harmless on scenarios without placeSelections.
  const placeProbesSubsection = `
        <div class="param-section" style="border:1px solid #cfd8dc;border-radius:6px;background:#f7f9fa">
          <div class="param-section-head" style="font-size:13px;padding:8px 12px;cursor:pointer" data-action="toggle-param-section">
            🪑 Place-selection probes
            <span class="param-hint" style="text-transform:none;letter-spacing:0;font-weight:400;color:#90a4ae;margin-left:6px">corrupt the booking&#39;s placeSelections, document how the provider reacts</span>
            ${armedCountBadge(armedPlaceProbes, PLACE_PROBES_TOTAL, 'armed')}
            <span class="ps-arrow${placeProbesOpenClass}" style="float:right">▶</span>
          </div>
          <div class="param-section-body${placeProbesOpenClass}" style="padding:10px 14px">
            ${PLACE_PROBE_ITEMS.map((p, i) => {
              const on = ppSel[p.key] === true;
              const style = isReadOnlyForMe(sc0) ? ' style="pointer-events:none;opacity:.6"' : '';
              return `
            <div style="${i === 0 ? '' : 'margin-top:10px;'}padding:10px;border:1px dashed #b0bec5;border-radius:6px">
              <div class="pill${on ? ' selected' : ''}" data-action="toggle-place-probe" data-idx="${esc(idx)}" data-key="${esc(p.key)}" title="${esc(p.label)}"${style}>${p.icon} ${esc(p.label)}</div>
              <div style="font-size:11px;color:#90a4ae;margin-top:6px;line-height:1.5">${p.desc}</div>
            </div>`;
            }).join('')}
            <div style="font-size:11px;color:#90a4ae;margin-top:10px;line-height:1.5">
              <strong>One scenario, one sweep:</strong> the enabled probes run <strong>inside the booking step</strong> —
              one deliberately-corrupted <code>POST /bookings</code> per probe (each shows a 🧪 banner and a per-probe
              verdict row in the report), then the step re-runs <strong>clean</strong> and the flow continues normally.
              A rejected probe consumes nothing on the provider side; a wrongly-<em>accepted</em> probe stops the sweep
              and the run continues with that booking. Probes auto-skip (with a <code>[WARNING]</code>) when the scenario
              sends no <code>placeSelections</code>, on return trips, and when the Expired-offer timer owns the booking step.
            </div>
          </div>
        </div>`;

  // ── Expiry timers sub-section ─────────────────────────────────────────────
  const expiryTimersSubsection = `
        <div class="param-section" style="border:1px solid #cfd8dc;border-radius:6px;background:#f7f9fa">
          <div class="param-section-head" style="font-size:13px;padding:8px 12px;cursor:pointer" data-action="toggle-param-section">
            ⏰ Expiry timers
            <span class="param-hint" style="text-transform:none;letter-spacing:0;font-weight:400;color:#90a4ae;margin-left:6px">wait past a deadline, assert next request is rejected</span>
            ${armedCountBadge(armedTimers, totalTimers, 'armed')}
            <span class="ps-arrow${timersOpenClass}" style="float:right">▶</span>
          </div>
          <div class="param-section-body${timersOpenClass}" style="padding:10px 14px">
            <div class="param-row">
              ${timerRow(
                'expiredOfferTest', 'Expired-offer test',
                'Negative test. On: after the offer is selected (01. POST Get Offer), OSCAR waits until just past the earliest OfferPart.validUntil, then attempts POST /bookings and asserts the provider rejects it (4xx + Problem). Pairs naturally with the expired-booking test only on long happy-path scenarios — when on, the booking step is what fails by design.',
                'expiredOfferMaxWaitMinutes',
                'Optional. Per-scenario wait budget for the expired-offer test. Typical: 15 (covers most provider offer validity windows).',
                'set-scenario-max-wait-offer-minutes',
              )}
              ${timerRow(
                'expiredBookingTest', 'Expired-booking test',
                'Negative test (#204). On: after the booking is created (02. POST Create Booking), OSCAR waits until just past booking.confirmationTimeLimit, then attempts fulfillment (06) and asserts the provider rejects it and the booking parts are EXPIRED/RELEASED/CANCELLED.',
                'expiredBookingMaxWaitMinutes',
                'Optional. Per-scenario wait budget for the expired-booking test. Typical: 20 (covers Bileto/Paxone ~15 min deadlines).',
                'set-scenario-max-wait-minutes',
              )}
              ${timerRow(
                'expiredAddReservationOfferTest', 'Expired add-reservation-offer test',
                'Negative test. On: just before 09. POST Add Reservation to Booking fires, OSCAR waits until just past the validUntil of the reservationOfferPart that 09 will send, then attempts the add and asserts the provider rejects it. Only meaningful when the scenario uses Place selection in ADD_TO_BOOKING mode (Booking Flow Actions below).',
                'expiredAddReservationOfferMaxWaitMinutes',
                'Optional. Per-scenario wait budget.',
                'set-scenario-max-wait-addres-minutes',
              )}
              ${timerRow(
                'expiredAddAncillaryOfferTest', 'Expired add-ancillary-offer test',
                'Negative test. On: just before 10. POST Add Ancillary to Booking fires, OSCAR waits until just past the earliest validUntil of the ancillary offer-parts that 10 will send (sourced from 11. additional-offers or the original offer), then attempts the add and asserts the provider rejects it. Only meaningful when "Add ancillary" is enabled in Booking Flow Actions below.',
                'expiredAddAncillaryOfferMaxWaitMinutes',
                'Optional. Per-scenario wait budget.',
                'set-scenario-max-wait-addanc-minutes',
              )}
              ${refundRow}
              ${exchangeRow}
            </div>
            <div style="font-size:11px;color:#90a4ae;margin-top:10px;line-height:1.5">
              Each enabled test waits past its resource's deadline, then asserts the next request is rejected
              with a <strong>4xx + RFC-9457 Problem</strong> body. If the wait would exceed the run budget
              (server's <code>RUN_TIMEOUT_MS</code> or the per-scenario Max wait above), the test
              <strong>skips with a <code>[WARNING]</code></strong> instead of being killed mid-wait.
              OAuth tokens are refreshed automatically across the wait — a 401/403 is flagged as an auth
              failure (not a test pass) so you can tell the two apart.
              <br><br>
              <strong>Multi-timer scenarios auto-expand into sub-runs.</strong> Enabling N timers on the
              same scenario makes OSCAR run that scenario <strong>N times</strong>, one pass per timer
              (in flow order: Offer → Booking → AddReservation → AddAncillary → RefundOffer →
              ExchangeOffer). Each sub-run's assertions are tagged
              <code>[NHF_<em>XXX</em>_<em>scenario_code</em>]</code> in the report
              (<code>OTO</code>/<code>BTO</code>/<code>ARO</code>/<code>ATO</code>/<code>RTO</code>/<code>ETO</code>);
              a leading <code>NHF_</code> on the scenario code is stripped so you don't get double prefixes.
              The total wait budget is the <strong>sum</strong> of the enabled Max waits — when ticking
              multiple timers, raise the per-timer Max wait values so their sum stays under
              <code>RUN_HARD_MAX_TIMEOUT_MS</code> (30 min by default; the runner auto-extends and
              clamps with a clear warning).
            </div>
          </div>
        </div>`;

  return `
  <div class="param-section">
    <div class="param-section-head" data-action="toggle-param-section">⏰ Non Happy Flow customisation <span class="param-hint" style="text-transform:none;letter-spacing:0;font-weight:400;color:#90a4ae">negative tests and conformance probes</span>${armedCountBadge(totalArmed, totalTimers + SHAPE_PROBES_TOTAL + PLACE_PROBES_TOTAL, 'armed')}<span class="ps-arrow${topOpenClass}">▶</span></div>
    <div class="param-section-body${topOpenClass}">
      <div style="padding:12px 14px;display:flex;flex-direction:column;gap:12px">
        ${expiryTimersSubsection}
        ${placeProbesSubsection}
        ${shapeProbesSubsection}
      </div>
    </div>
  </div>`;
}

function buildSalesFlowActionsSection(idx, sc) {
  if (!sc.scenarioType) return '';
  const readOnly = isReadOnlyForMe(sc);
  const current = (sc && typeof sc.salesFlowActions === 'object' && sc.salesFlowActions)
    ? sc.salesFlowActions : defaultSalesFlowActions();

  // Gate 0 — the Test Framework authorises which optional actions a scenario may
  // select (issue #107). An unsupported action is shown disabled with the reason;
  // it cannot be turned on here.
  const fw = wizData?.framework || {};
  const ticketTypes  = (fw.rail && Array.isArray(fw.rail.ticketTypes)) ? fw.rail.ticketTypes : [];
  const hasReservations = ticketTypes.includes('IRT') || ticketTypes.includes('NRT_OPTIONAL_RESERVATION');
  const hasSeatMap      = !!fw.placeSelection?.seatMap;
  const hasAncillaries  = Array.isArray(fw.ancillaries) && fw.ancillaries.length > 0;
  const blockedReasonFor = {
    placeSelection: (hasReservations && hasSeatMap) ? null
      : 'Enable a reservation ticket type + "seat map" in your Test Framework first',
    addAncillary:    hasAncillaries ? null : 'Declare at least one ancillary in your Test Framework first',
    deleteAncillary: hasAncillaries ? null : 'Declare at least one ancillary in your Test Framework first',
  };

  const pills = SALES_FLOW_ACTIONS.map(a => {
    const blocked = blockedReasonFor[a.key] || null;     // null → authorised
    const on = current[a.key] === true && !blocked;       // a disabled action never shows selected
    const disabled = readOnly || !!blocked;
    const style = disabled ? ' style="pointer-events:none;opacity:.45"' : '';
    const title = blocked || a.description;
    return `<div class="pill${on?' selected':''}" data-action="toggle-sales-action" data-idx="${esc(idx)}" data-key="${esc(a.key)}" title="${esc(title)}"${style}>${a.icon} ${esc(a.label)}</div>`;
  }).join('');

  // Seat-selection mode picker — shown when the framework authorises place
  // selection. Limited to the framework's supported modes; single-select.
  let modePickerHtml = '';
  if (!blockedReasonFor.placeSelection) {
    const supported = (fw.placeSelection && Array.isArray(fw.placeSelection.supportedModes)) ? fw.placeSelection.supportedModes : [];
    const offered = PLACE_SELECTION_MODES.filter(m => supported.includes(m.key));
    if (offered.length > 0) {
      const sel = sc.placeSelectionMode || (offered.length === 1 ? offered[0].key : null);
      const modePills = offered.map(m => {
        const style = readOnly ? ' style="pointer-events:none;opacity:.6"' : '';
        return `<div class="pill${sel === m.key ? ' selected' : ''}" data-action="set-place-mode" data-idx="${esc(idx)}" data-val="${esc(m.key)}" title="${esc(m.description)}"${style}>${m.icon} ${esc(m.label)}</div>`;
      }).join('');
      modePickerHtml = `
        <div class="fw-subsection" style="margin-top:12px">
          <div class="fw-subsection-label" style="margin-bottom:6px">Seat-selection mode <span style="font-weight:400;color:#b0bec5;text-transform:none;letter-spacing:0">— applies when "Place selection" is enabled above</span></div>
          <div class="pill-group">${modePills}</div>
        </div>`;
    }
  }

  // #373: accommodation family picker (Seat / Couchette / Berth). NOT gated
  // behind the framework's place-selection authorisation — for IRT/NJ
  // mandatory-reservation trains the accommodation drives OFFER selection and
  // the booking request's placeSelections (#371) even without the graphical
  // seat map. scenarioParser already maps scenario.accommodationSelection to
  // the Bruno env; this is the missing wizard field.
  const _accSel = sc.accommodationSelection || '';
  const _accStyle = readOnly ? ' style="pointer-events:none;opacity:.6"' : '';
  const accommodationPickerHtml = `
        <div class="fw-subsection" style="margin-top:12px">
          <div class="fw-subsection-label" style="margin-bottom:6px">Accommodation type <span style="font-weight:400;color:#b0bec5;text-transform:none;letter-spacing:0">— filters the offers to this place family and states the booked compartment in the booking request (placeSelections); required by IRT/NJ mandatory-reservation trains</span></div>
          <div class="pill-group">
            ${[['', '— any —', 'No accommodation constraint (default — current behaviour)'],
               ['SEAT', '🪑 Seat', 'Only offers where every available place is a SEAT'],
               ['COUCHETTE', '🛏 Couchette', 'Offers with at least one COUCHETTE place — the selected compartment subtype (e.g. COUCHETTE_COMFORT_4) is sent in the booking'],
               ['BERTH', '🛌 Berth', 'Offers with at least one BERTH place — the selected compartment subtype is sent in the booking']]
              .map(([v, l, d]) => `<div class="pill${_accSel === v ? ' selected' : ''}" data-action="set-accommodation-selection" data-idx="${esc(idx)}" data-val="${esc(v)}" title="${esc(d)}"${_accStyle}>${l}</div>`).join('')}
          </div>
        </div>`;

  // #211: gender-segregation preference (MEN/LADIES/MIXED), only meaningful
  // for night-train COUCHETTE/BERTH compartments — asserts the offer's
  // availablePlaces.placeProperties, states the preference in the booking
  // request, and checks the booked response echoes it. Not a passenger-level
  // field (see #227, out of scope here).
  const _accGender = sc.accommodationGenderPreference || '';
  const genderPickerHtml = `
        <div class="fw-subsection" style="margin-top:12px">
          <div class="fw-subsection-label" style="margin-bottom:6px">Preferred place gender <span style="font-weight:400;color:#b0bec5;text-transform:none;letter-spacing:0">— for gender-segregated night-train Couchette/Berth compartments; states the desired placeProperties in the booking request and checks it's echoed back</span></div>
          <div class="pill-group">
            ${[['', '— any —', 'No gender preference (default — current behaviour)'],
               ['MEN', '♂ Men', 'Select a MEN-designated compartment place'],
               ['LADIES', '♀ Ladies', 'Select a LADIES-designated compartment place'],
               ['MIXED', '⚥ Mixed', 'Select a MIXED-designated compartment place']]
              .map(([v, l, d]) => `<div class="pill${_accGender === v ? ' selected' : ''}" data-action="set-accommodation-gender" data-idx="${esc(idx)}" data-val="${esc(v)}" title="${esc(d)}"${_accStyle}>${l}</div>`).join('')}
          </div>
        </div>`;

  // #239: book the offer's reservationOfferParts via optionalReservationSelections
  // — the OSDM mechanism for a mandatory reservation that doesn't state a
  // specific place/compartment. Independent of the accommodation/place
  // pickers above (those additionally state WHICH place is wanted).
  const _bookMandatoryRes = sc.bookMandatoryReservations === true;
  const mandatoryReservationHtml = `
        <div class="fw-subsection" style="margin-top:12px">
          <div class="fw-subsection-label" style="margin-bottom:6px">Book the optional reservations too <span style="font-weight:400;color:#b0bec5;text-transform:none;letter-spacing:0">— a mandatory reservation (minGroupItemsToBeBooked above 0) is always booked (#601); this older switch also books the optional ones, via optionalReservationSelections. The form below says how instead</span></div>
          <div class="pill-group">
            <div class="pill${_bookMandatoryRes ? ' selected' : ''}" data-action="toggle-book-mandatory-reservations" data-idx="${esc(idx)}" title="${esc(_bookMandatoryRes ? 'Enabled — click to disable' : 'Disabled (default) — click to enable')}"${_accStyle}>🎫 Book via optionalReservationSelections</div>
          </div>
        </div>`;

  return `
  <div class="param-section">
    <div class="param-section-head" data-action="toggle-param-section">🛒 Booking Flow Actions <span class="param-hint" style="text-transform:none;letter-spacing:0;font-weight:400;color:#90a4ae">optional steps during the booking → fulfillment phase (applies to SALE, REFUND and EXCHANGE scenarios, which all start with a booking)</span><span class="ps-arrow">▶</span></div>
    <div class="param-section-body">
      <div style="padding:12px 14px">
        <div class="pill-group">${pills}</div>
        ${modePickerHtml}
        ${accommodationPickerHtml}
        ${genderPickerHtml}
        ${mandatoryReservationHtml}
        ${buildSelect(idx, 'passengerUpdateScope', 'Passengers updated', ENUMS.passengerUpdateScope,
          'Which passengers PATCH passengers updates after the booking. ALL (or empty): every passenger. MAIN: the first passenger only, for providers that let only the main passenger be changed. The others are read back against what the booking sent.')}
        ${buildSelect(idx, 'reservationBookingForm', 'Optional reservations', ENUMS.reservationBookingForm,
          'How the optional seat reservations are booked (#601); mandatory ones always go with the booking. RESERVATION_SELECTION: optionalReservationSelections. PLACE_SELECTION: placeSelections naming the trip and leg. ADD_LATER: added after the booking (09, /offer-parts), with the place choice below asked for the booking (#766). Empty: optional reservations are not booked.')}
        ${buildSelect(idx, 'placeSelectionFlow', 'Place selection flow', ENUMS.placeSelectionFlow,
          'How the place is chosen (#766), as OSDM names it. Empty: from the fields above and below. MANUAL_… asks the place map (POST /availabilities/vehicle-place-map) before the booking and names free places; WITHOUT_FEE takes seats without a selection fee, WITH_FEE a seat with one, whose fee the booking must add. …_PREFERENCES asks GET /availabilities/preferences first.')}
        ${buildSelect(idx, 'namedPlaceKind', 'Named place', ENUMS.namedPlaceKind,
          'In a MANUAL_… flow: PLACE (default), one free seat per passenger; COMPARTMENT, a free compartment booked as a whole. The booking must give the places named.')}
        ${buildText(idx, 'referencePlace', 'Near the place', 'AUTO, or e.g. 7/15',
          'In the AUTOMATIC_PLACE_SELECTION_NEARBY flow (#766): the place to sit near, as coach / place. Empty or AUTO (#776): the run first books the trip for the first passenger alone and takes the place given as the reference (that booking is deleted afterwards). GET /availabilities/nearby is asked for it, and the booking sends it as placeSelections[].referencePlace. A place outside its coach is a warning; the reference place itself given is a failure.')}
        ${buildText(idx, 'placePreferences', 'Seat preferences', 'e.g. WINDOW, POWER',
          'OSDM place property codes asked in the booking (#766), in placeSelections[].accommodations[].placeProperties. Only those the offer lists are asked; one it does not list is a warning, and so is a booked place without one asked. With the PREFERENCES flow declared, GET /availabilities/preferences is asked first. With preferences and no form above, the optional reservations are booked by PLACE_SELECTION. Empty: no preference.')}
        <div style="font-size:11px;color:#90a4ae;margin-top:10px;line-height:1.5">
          Enabled steps are attempted in order after the booking is created. If the offer
          doesn't support a step (e.g. no ancillaries in the offer, non-reservable train),
          the test runner logs it as <strong>NOT_APPLICABLE</strong> and continues —
          each attempted action becomes one row in the Vendor Capability Matrix of the
          generated report, so a certifier can see at a glance which sub-flows the vendor
          implements. Greyed-out actions are not enabled in your Test Framework.
        </div>
      </div>
    </div>
  </div>`;
}

// #594: how a return is asked for, and how many fulfillments it should give.
// Only read when the scenario has a return (Return trip filled in).
const RETURN_MODEL_OPTIONS = [
  ['SEPARATE', 'Separate directions (outwardOfferIds) — default'],
  ['COMBINED', 'Both directions in one offer (outboundTripIds, OSDM 3.7+)'],
];
// #619: the same models as the Test Framework declares them.
const FW_RETURN_MODELS = [
  ['SEPARATE', 'Separate directions (one offer each)'],
  ['COMBINED', 'Both directions in one offer (OSDM 3.7+)'],
];
const RETURN_FULFILLMENT_OPTIONS = [
  ['', 'Not checked'],
  ['ONE', 'One for the whole return'],
  ['PER_DIRECTION', 'One per direction'],
  ['PER_PASSENGER', 'One per passenger'],
];

function buildReturnModelFields(idx, criteria) {
  const optionsOf = (current, options) => options.map(([value, text]) =>
    `<option value="${esc(value)}" ${optionValue(current) === value ? 'selected' : ''}>${esc(text)}</option>`).join('');
  // #619: only the models the Test Framework declares.
  const declared = fwReturnModels(wizData?.framework);
  const model = criteria.returnModel || 'SEPARATE';
  const off = returnFieldsLocked(declared, criteria) ? ' disabled' : '';
  let undeclared = '';
  if (returnModelUndeclared({ offerSearchCriteria: criteria }, wizData?.framework)) {
    undeclared = `<div style="color:#e65100;font-size:12px;margin-top:4px">⚠ This return model is not declared in the Test Framework (Sales Flows → 🔁 Return journeys). The run will log a warning.</div>`;
  }
  return `
      <div class="param-field">
        <span class="param-label">Return model <span class="param-hint">(return trips only) — what the inbound offer call names</span></span>
        <select class="param-input param-select" data-action="set-offer-return-model" data-idx="${esc(idx)}"${off}>
          ${optionsOf(model, returnModelChoices(RETURN_MODEL_OPTIONS, declared, model))}
        </select>
        ${undeclared}
      </div>
      <div class="param-field">
        <span class="param-label">Return fulfillments <span class="param-hint">(return trips only) — expected after confirmation</span></span>
        <select class="param-input param-select" data-action="set-offer-return-fulfillments" data-idx="${esc(idx)}"${off}>
          ${optionsOf(criteria.returnFulfillments, RETURN_FULFILLMENT_OPTIONS)}
        </select>
      </div>`;
}

// #619: the Return trip hint, which says why the field is locked when it is.
function returnTripHint(criteria) {
  if (returnFieldsLocked(fwReturnModels(wizData?.framework), criteria)) {
    return '— the Test Framework declares no return model (Sales Flows → 🔁 Return journeys)';
  }
  return '(optional) — days after the outbound. Empty = one-way · 0 = same day · e.g. 2';
}

// The value of a <select> option: null and undefined stand for the empty option.
function optionValue(v) {
  return v == null ? '' : v;
}

function buildSelect(idx, field, label, options, hint) {
  const val = state.scenarios[idx]?.[field];
  const hintHtml = hint ? `<span class="param-hint">${esc(hint)}</span>` : '';
  const opts = options.map(o =>
    `<option value="${esc(optionValue(o))}" ${String(optionValue(val)) === String(optionValue(o)) ? 'selected' : ''}>${esc(lbl(o))}</option>`
  ).join('');
  return `
  <div class="param-field">
    <span class="param-label">${esc(label)}${hintHtml}</span>
    <select class="param-input param-select"
      data-action="set-scenario" data-idx="${esc(idx)}" data-field="${esc(field)}" data-nullable="true">
      ${opts}
    </select>
  </div>`;
}

// #903: the fare request of a scenario: the section asked (start and end stop
// place), whether the trip is part of an international trip, the fare cluster
// to choose and the booking mode. Only the first section is edited here.
function buildFareFields(idx) {
  const section = requestedSectionOf(state.scenarios[idx]);
  const place = (end, label, hint) => `
  <div class="param-field">
    <span class="param-label">${esc(label)}<span class="param-hint">${esc(hint)}</span></span>
    <input class="param-input" type="text" value="${esc(section[end])}" placeholder="urn:uic:stn:8500010 (or just 8500010)"
      data-action="set-scenario-section" data-end="${esc(end)}" data-idx="${esc(idx)}" data-place-lookup autocomplete="off">
  </div>`;
  return `
        ${place('startPlace', 'Fare section start', 'Fares (#903, #904): the stop place where the section to price starts, a station of the trip. With its end, the offer request asks fares for that section (requestedSections), whether the trip is a search, a specification or a trip id; FARE_ADMISSION in the requested offer parts asks the fares themselves. A section outside the trip stops the scenario before its answer is checked. Both empty: no section.')}
        ${place('endPlace', 'Fare section end', 'Fares (#903): the stop place where the section to price ends.')}
        ${fareInternationalField(idx)}
        ${buildSelect(idx, 'desiredFareCluster', 'Fare cluster', ENUMS.desiredFareCluster,
          'Fares (#903): the cluster of the fare offer to choose (BUSINESS, FULL_FLEX, SEMI_FLEX, NON_FLEX, PROMO). None offered fails the scenario. Empty: the first fare offer.')}
        ${buildSelect(idx, 'bookMode', 'Book mode', ENUMS.bookMode,
          'Fares (#903, #906): what the scenario books, fares or products. FARE (or empty): the fare offer chosen is booked and confirmed; a REFUND scenario then refunds its fare fulfilments in full (#907), any other ends there. It is not booked when a check of the offer step failed. PRODUCT: the sale goes on with a product offer, also when Fares expected is false (#905).')}
        ${buildSelect(idx, 'expectFares', 'Fares expected', ENUMS.expectFares,
          'Fares (#905): false for a negative test, where the answer must hold no fare: a domestic trip, a request without a section, or fares not asked. OSDM sets no such rule, so this is your expectation for this provider. The scenario then ends after the offer step, unless Book mode is PRODUCT. Empty: fares are expected when asked with a section.')}
        ${fareRefundFeeField(idx)}`;
}

// #907: the refund fee OSCAR states for a CLUSTERING fare, on a REFUND scenario.
function fareRefundFeeField(idx) {
  const sc = state.scenarios[idx];
  if (!String(sc?.scenarioType || '').includes('REFUND')) return '';
  const hint = "Fares (#907): the fee you set for the refund of a CLUSTERING fare whose fee is the provider's (isProviderFee), in cents of the offer's currency (250 = 2.50). It is sent as RefundSpecification.refundFee (OSDM 3.8 and later), and the refund offer's fee must be it. Empty: no fee is sent; the provider applies its own conditions and its fee is not checked.";
  return `
        <div class="param-field">
          <span class="param-label">Fare refund fee (cents) <span class="param-hint">${esc(hint)}</span></span>
          <input class="param-input" type="number" min="0" max="10000000" step="1"
            value="${esc(sc?.fareRefundFee ?? '')}"
            placeholder="leave empty = no fee sent"
            data-action="set-scenario-fare-refund-fee" data-idx="${esc(idx)}">
        </div>`;
}

// #904: OSDM has isPartOfInternationalTrip on a trip specification only (up
// to 3.11; OSDM#1608 asks it for search criteria), so the field is offered
// for a scenario whose trip is a specification.
function fareInternationalField(idx) {
  const sc = state.scenarios[idx];
  if (getTrip(sc?.tripRequirementId)?.tripType !== 'SPECIFICATION') return '';
  return buildSelect(idx, 'isPartOfInternationalTrip', 'Part of an international trip', ENUMS.isPartOfInternationalTrip,
    'Fares (#903): sent as isPartOfInternationalTrip of the trip specification. Yes when the section is one part of a trip across borders, priced by several providers. Empty: not sent.');
}

// #903: the first requested section of a scenario, as two texts.
function requestedSectionOf(sc) {
  const first = Array.isArray(sc?.requestedSections) ? sc.requestedSections[0] : null;
  return { startPlace: String(first?.startPlace ?? ''), endPlace: String(first?.endPlace ?? '') };
}

// #903: the scenario's requested sections with one end of the first changed.
// Both ends empty = no section (null); other sections are kept.
function withRequestedSection(sc, end, value) {
  const list = Array.isArray(sc?.requestedSections) ? sc.requestedSections.slice() : [];
  const first = { ...requestedSectionOf(sc), [end]: String(value ?? '').trim() };
  if (!first.startPlace && !first.endPlace) list.splice(0, 1);
  else list[0] = first;
  return list.length > 0 ? list : null;
}

// #907: the fare refund fee, a whole number of cents; empty clears it,
// anything else is ignored mid-edit. One of the handlers an input tries
// first (INPUT_GROUPS), like the next one.
function inputFareRefundFee(action, el) {
  if (action !== 'set-scenario-fare-refund-fee') return false;
  const v = el.value.trim();
  const n = Number(v);
  const idx = Number.parseInt(el.dataset.idx);
  if (v === '') setScenarioField(idx, 'fareRefundFee', null);
  else if (Number.isInteger(n) && n >= 0 && n <= 10000000) setScenarioField(idx, 'fareRefundFee', n);
  return true;
}

// #903: typing in a fare section field. One of the handlers an input tries first (INPUT_GROUPS).
function inputRequestedSection(action, el) {
  if (action !== 'set-scenario-section') return false;
  const end = el.dataset.end === 'endPlace' ? 'endPlace' : 'startPlace';
  const idx = Number.parseInt(el.dataset.idx);
  const sc = state.scenarios[idx];
  if (!sc) return true;
  sc.requestedSections = withRequestedSection(sc, end, el.value);
  markDirty();
  return true;
}

// #1266: the lost card a CARD_LOST replacement gives at booking (lostCard),
// and the probe that expects an unknown one refused.
function buildLostCardFields(idx) {
  const card = state.scenarios[idx]?.lostCard || {};
  const hint = 'Replacement of a lost card (#1266): with Offer search → Product tags CARD_LOST, the booking gives this card in the first passenger\'s cards (its number, and its code), as the provider asks in requestedInformation. TICKET_LOST needs no card: the passenger\'s last name and date of birth are the holder\'s. Empty: no lost card.';
  const input = (part, label, placeholder, hintText) => {
    const hintHtml = hintText ? '<span class="param-hint">' + esc(hintText) + '</span>' : '';
    return `
  <div class="param-field">
    <span class="param-label">${esc(label)}${hintHtml}</span>
    <input class="param-input" type="text" value="${esc(card[part] || '')}" placeholder="${esc(placeholder)}"
      data-action="set-scenario-lost-card" data-idx="${esc(idx)}" data-part="${esc(part)}">
  </div>`;
  };
  return `${input('number', 'Lost card number', 'the number of a lost card the provider knows', hint)}
  ${input('code', 'Lost card code', 'its card type, e.g. a code from GET /reduction-cards', '')}
  ${buildSelect(idx, 'lostCardExpectRejection', 'Unknown lost card refused', ENUMS.lostCardExpectRejection,
    'Negative test (#1266). On: the lost card above is one the provider does not know; POST /bookings of the replacement must be refused (4xx + RFC-9457 Problem). The scenario ends there.')}`;
}

// #1524: a booking made without an offer asked first (OSDM proposal #1621):
// the product, the price the retailer computed for the scenario's passengers
// and the catalogue version, and the probe that makes one of them wrong.
// #1528: or the fares, one per passenger, and how a sale already paid was paid.
function buildDirectBookingFields(idx) {
  const direct = state.scenarios[idx]?.directBooking || {};
  const price = direct.price && typeof direct.price === 'object' ? direct.price : {};
  const scale = Number.isInteger(price.scale) ? price.scale : 2;
  const amount = Number.isInteger(price.amount) ? (price.amount / 10 ** scale).toFixed(scale) : '';
  const paid = Array.isArray(direct.usedPaymentMethods) ? (direct.usedPaymentMethods[0]?.type || '') : '';
  const hint = 'Direct booking (#1524, the OSDM proposal UnionInternationalCheminsdeFer/OSDM#1621, in no OSDM version yet): no offer is asked; POST /bookings sends offerSpecifications with this product, the scenario\'s trip (a trip specification) or where its product is valid (a trip without a trip), its passengers, the price if given, the catalogue version and the fulfilment options of the scenario\'s list. The booking is held to them. Empty: offers are asked as usual.';
  const input = (part, label, value, placeholder, hintText) => {
    const hintHtml = hintText ? '<span class="param-hint">' + esc(hintText) + '</span>' : '';
    return `
  <div class="param-field">
    <span class="param-label">${esc(label)}${hintHtml}</span>
    <input class="param-input" type="text" value="${esc(value)}" placeholder="${esc(placeholder)}"
      data-action="set-scenario-direct-booking" data-idx="${esc(idx)}" data-part="${esc(part)}">
  </div>`;
  };
  return `${input('productId', 'Direct booking: product', direct.productId || '', 'a product id of GET /products', hint)}
  ${input('fares', 'Direct booking: fares', directBookingFaresText(direct.fares), 'e.g. FARE-ID 12.60 EUR; one per passenger', 'Instead of a product (#1528): the fares of the provider\'s offline fare delivery, one per passenger in their order, each "fare id", then its price ("12.60 EUR", optional but for a sale already paid) and its fare delivery ("@DELIVERY-ID", else the catalogue version below), separated by ";". The price below stays empty: a booking of fares has none of its own (#1636).')}
  ${input('amount', 'Direct booking: price', amount, 'e.g. 4.60, for all the passengers; empty: the provider\'s', 'The price of the product the retailer computed from the provider\'s catalogue, with two decimals. Optional (#1636): left empty, the provider books at its own price; one that differs is booked at the provider\'s, the answer saying so (OFFER_PART_PRICE_CHANGE). A sale already paid must give it.')}
  ${input('currency', 'Direct booking: currency', price.currency || '', 'e.g. EUR', '')}
  ${input('catalogueVersion', 'Direct booking: catalogue version', direct.catalogueVersion || '', 'the version of the provider\'s catalogue', 'The version of the catalogue the price comes from: the provider refuses an outdated one. For fares, the fare delivery of the fares that name none.')}
  ${input('paid', 'Direct booking: already paid with', paid, 'e.g. CARD; empty: paid at the confirmation', 'A sale made and paid elsewhere (#1528, Flow 1), such as at an automat: OSDM\'s PaymentType (CARD, CASH, VOUCHER…). POST /bookings then also sends usedPaymentMethods, and the booking must come back confirmed and issued; a price that differs must be refused.')}
  ${buildSelect(idx, 'directBookingExpectRejection', 'Direct booking refused', ENUMS.directBookingExpectRejection,
    'Negative test (#1524). What the direct booking above makes wrong on purpose: the price (not the product\'s; refused in a sale already paid only, #1636), the catalogue version (outdated), the product (#1539: one the provider does not sell for the places, zones or day named, such as a metro ticket to an airport station) or a fulfilment option (#1636: one the product does not have, from the scenario\'s fulfilment list). POST /bookings must refuse it (4xx + RFC-9457 Problem) and say what applies, or why (a warning when it does not); a booking made fails. The scenario ends there.')}
  ${buildSelect(idx, 'directBookingExpectPriceChange', 'Direct booking price changed', ENUMS.directBookingExpectPriceChange,
    'When on (#1636), the price above is wrong on purpose in a pre-booking: the provider must book at its own price and say so (OFFER_PART_PRICE_CHANGE), not refuse; the sale then goes on. Needs a price, and no "already paid".')}`;
}

// #1524: a scenario's direct booking with one part set or emptied; null when
// nothing is left. The price is typed with its decimals and kept in cents
// (scale 2); a price or currency that does not read leaves the stored one.
function withDirectBookingPart(direct, part, value) {
  const out = { ...directBookingObjectOf(direct) };
  const text = String(value ?? '').trim();
  if (part === 'amount' || part === 'currency') {
    const price = directBookingPrice(directBookingObjectOf(out.price), part, text);
    if (price) out.price = price;
    if (Object.keys(directBookingObjectOf(out.price)).length === 0) delete out.price;
  } else if (part === 'productId' || part === 'catalogueVersion') {
    if (text) out[part] = text;
    else delete out[part];
  } else {
    setDirectBookingSale(out, part, text);
  }
  return Object.keys(out).length ? out : null;
}

// #1528: the fares typed, or how a sale already paid was paid; a text that
// does not read leaves what is stored, an empty one removes it.
function setDirectBookingSale(out, part, text) {
  if (part === 'fares') {
    const fares = directBookingFaresOf(text);
    if (fares) out.fares = fares;
    else if (!text) delete out.fares;
  } else if (part === 'paid') {
    if (/^[A-Za-z_]{1,30}$/.test(text)) out.usedPaymentMethods = [{ type: text.toUpperCase() }];
    else if (!text) delete out.usedPaymentMethods;
  }
}

// #1528: the fares typed, "fare id", then optionally "price currency" and
// (#1636) "@fare delivery", separated by ";", as [{ fareRef, price?,
// catalogueVersion? }]; null when the text is empty or does not read.
function directBookingFaresOf(text) {
  const items = String(text || '').split(';').map(s => s.trim()).filter(Boolean);
  if (items.length === 0 || items.length > 9) return null;
  const fares = items.map(item => directBookingFareOf(item));
  return fares.includes(null) ? null : fares;
}

// #1636: one fare typed, "fare id [price currency] [@fare delivery]", read
// word by word (one pattern for all was over Sonar's regex complexity); null
// when it does not read.
function directBookingFareOf(item) {
  const words = item.split(/\s+/);
  const delivery = words.length > 1 && words.at(-1).startsWith('@') ? words.pop().slice(1) : undefined;
  if (delivery !== undefined && !/^\S{1,40}$/.test(delivery)) return null;
  if (!/^[^\s@]\S{0,119}$/.test(words[0]) || (words.length !== 1 && words.length !== 3)) return null;
  const fare = { fareRef: words[0] };
  if (words.length === 3) {
    const amount = /^(\d{1,7})(?:[.,](\d{1,2}))?$/.exec(words[1]);
    if (!amount || !/^[A-Za-z]{3}$/.test(words[2])) return null;
    fare.price = { amount: Number.parseInt(amount[1], 10) * 100 + Number.parseInt((amount[2] || '0').padEnd(2, '0'), 10), currency: words[2].toUpperCase(), scale: 2 };
  }
  if (delivery !== undefined) fare.catalogueVersion = delivery;
  return fare;
}

// #1528: the fares of a direct booking as they are typed.
function directBookingFaresText(fares) {
  if (!Array.isArray(fares)) return '';
  return fares.map(f => {
    const p = f?.price || {};
    const scale = Number.isInteger(p.scale) ? p.scale : 2;
    const amount = Number.isInteger(p.amount) ? (p.amount / 10 ** scale).toFixed(scale) : '';
    const delivery = typeof f?.catalogueVersion === 'string' && f.catalogueVersion ? '@' + f.catalogueVersion : '';
    return [f?.fareRef, amount, p.currency, delivery].filter(Boolean).join(' ');
  }).join('; ');
}

// #1524: an object as it is, anything else as an empty one.
function directBookingObjectOf(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

// #1524: a direct booking's price with its amount or currency typed, emptied
// when the text is empty; undefined when the text does not read.
function directBookingPrice(price, part, text) {
  const out = { ...price };
  if (part === 'amount') {
    const m = /^(\d{1,7})(?:[.,](\d{1,2}))?$/.exec(text);
    if (m) return { ...out, amount: Number.parseInt(m[1], 10) * 100 + Number.parseInt((m[2] || '0').padEnd(2, '0'), 10), scale: 2 };
    if (text) return undefined;
    delete out.amount;
    delete out.scale;
    return out;
  }
  if (/^[A-Za-z]{3}$/.test(text)) return { ...out, currency: text.toUpperCase() };
  if (text) return undefined;
  delete out.currency;
  return out;
}

function inputDirectBooking(action, el) {
  if (action !== 'set-scenario-direct-booking') return false;
  const sc = state.scenarios[Number.parseInt(el.dataset.idx)];
  if (!sc) return true;
  const next = withDirectBookingPart(sc.directBooking, el.dataset.part, el.value);
  if (next) sc.directBooking = next;
  else delete sc.directBooking;
  markDirty();
  return true;
}

// A scenario's lost card with one part (number, code, issuer) set or
// emptied; null when nothing is left.
function withLostCardPart(card, part, value) {
  const out = card && typeof card === 'object' && !Array.isArray(card) ? { ...card } : {};
  if (!['number', 'code', 'issuer'].includes(part)) return Object.keys(out).length ? out : null;
  const text = String(value ?? '').trim();
  if (text) out[part] = text;
  else delete out[part];
  return Object.keys(out).length ? out : null;
}

function inputLostCard(action, el) {
  if (action !== 'set-scenario-lost-card') return false;
  const sc = state.scenarios[Number.parseInt(el.dataset.idx)];
  if (!sc) return true;
  const next = withLostCardPart(sc.lostCard, el.dataset.part, el.value);
  if (next) sc.lostCard = next;
  else delete sc.lostCard;
  markDirty();
  return true;
}

function buildText(idx, field, label, placeholder, hint) {
  const val = state.scenarios[idx]?.[field] || '';
  const hintHtml = hint ? `<span class="param-hint">${esc(hint)}</span>` : '';
  return `
  <div class="param-field">
    <span class="param-label">${esc(label)}${hintHtml}</span>
    <input class="param-input" type="text" value="${esc(val)}" placeholder="${esc(placeholder||'')}"
      data-action="set-scenario-text" data-idx="${esc(idx)}" data-field="${esc(field)}">
  </div>`;
}

// ── Trip section ──────────────────────────────────────────────────────────────
// Renders a compact "apply test data" dropdown — user picks one of the
// Section-2 train resources, we copy its origin/destination/times/vehicle/
// operator into the scenario's trip (or selected leg). Trip fields stay
// editable afterwards, so the user can tweak any single parameter without
// re-typing the whole set. Returns empty string when no trains are defined.
function buildTripTrainPicker(idx, tIdx, target, trains) {
  if (!trains.length) return '';
  const label = target === 'trip'
    ? 'Apply test data (single trip)'
    : 'Apply to Leg ' + (Number.parseInt(target.slice(5)) + 1);
  return `
  <div style="display:flex;align-items:center;gap:8px;font-size:12px;color:#546e7a;margin-bottom:10px">
    <span style="font-weight:600">🚄 ${label}:</span>
    <select class="param-input param-select" style="max-width:280px;font-size:12px"
      data-action="apply-trip-train" data-idx="${esc(idx)}" data-tidx="${esc(tIdx)}" data-target="${esc(target)}">
      <option value="">— pick a service to copy its parameters —</option>
      ${trains.flatMap(t => {
        const d = normalizeTrainData(typeof t.data === 'string' ? JSON.parse(t.data) : (t.data || {}));
        const route = [d.originURN, d.destinationURN].filter(Boolean).join(' → ');
        const svcs = d.services.length ? d.services : [{}];
        return svcs.map((s, si) => {
          const svcLabel = [s.vehicleNumber, s.departureTime].filter(Boolean).join(' ');
          const bits = [t.label || '?', route, svcLabel].filter(Boolean).join(' — ');
          return '<option value="' + esc(t.id) + '::' + si + '">' + esc(bits) + '</option>';
        });
      }).join('')}
    </select>
    <span style="color:#90a4ae;font-size:11px">values fill the fields below; edit any of them afterwards</span>
  </div>`;
}

// ── Trip Search Criteria sub-panel (#359, OSDM 3.4 set) ──────────────────────
// Collapsed by default; only filled fields are sent in the request. Covers
// the spec's TripSearchCriteria members beyond origin/destination/time:
// arrival-time basis, vias (+dwell), notVias, and the simple TripParameters
// (transferLimit, result counts, ignoreRealtimeData). Stored flat under
// tripRequirement.trip.searchCriteria.* — scenarioParser builds the OSDM
// objects from it.
function buildTripSearchCriteriaPanel(tIdx, trip) {
  const sc = trip.trip?.searchCriteria || {};
  const isSet = v => v != null && String(v).trim() !== '';
  const setCount =
    ['via1Place', 'via2Place', 'notVias', 'transferLimit', 'numberOfResults',
     'numberOfResultsBefore', 'numberOfResultsAfter', 'ignoreRealtimeData', 'trainFilter']
      .filter(k => isSet(sc[k])).length
    + (sc.timeBasis === 'ARRIVAL' ? 1 : 0);
  const p = f => `trip.searchCriteria.${f}`;

  const selField = (f, label, hint, options) => `
  <div class="param-field">
    <span class="param-label">${label} <span class="param-hint">${hint}</span></span>
    <select class="param-input param-select" data-action="set-trip-path" data-tidx="${esc(tIdx)}" data-path="${p(f)}">
      ${options.map(o => `<option value="${esc(o.v)}" ${String(sc[f] || '') === o.v ? 'selected' : ''}>${esc(o.l)}</option>`).join('')}
    </select>
  </div>`;

  return `
  <div class="param-section" style="margin-top:10px">
    <div class="param-section-head" data-action="toggle-param-section">🔎 Trip Search Criteria
      <span class="param-hint" style="margin-left:8px">optional OSDM search options — ${setCount} set; only filled fields are sent</span>
      <span class="ps-arrow">▶</span></div>
    <div class="param-section-body">
      <div style="padding:10px 14px 12px">
        <div class="param-grid">
          ${selField('timeBasis', 'Search time basis',
            'ARRIVAL searches by the Arrival time above (OSDM: exactly one of departureTime/arrivalTime)',
            [{ v: '', l: 'Departure (default)' }, { v: 'ARRIVAL', l: 'Arrival' }])}
          ${buildTripTextField(tIdx, p('transferLimit'), 'Transfer limit <span class="param-hint">max interchanges accepted (0 = direct only)</span>', sc.transferLimit, 'e.g. 0')}
          ${buildTripTextField(tIdx, p('via1Place'), 'Via 1 UIC <span class="param-hint">journey must pass through</span>', sc.via1Place, 'urn:uic:stn:...')}
          ${buildTripTextField(tIdx, p('via1Dwell'), 'Via 1 dwell <span class="param-hint">ISO-8601 duration, optional</span>', sc.via1Dwell, 'PT30M')}
          ${buildTripTextField(tIdx, p('via2Place'), 'Via 2 UIC', sc.via2Place, 'urn:uic:stn:...')}
          ${buildTripTextField(tIdx, p('via2Dwell'), 'Via 2 dwell', sc.via2Dwell, 'PT30M')}
          ${buildTripTextField(tIdx, p('notVias'), 'Not via <span class="param-hint">comma-separated UIC refs the trip must avoid</span>', sc.notVias, 'urn:uic:stn:..., urn:uic:stn:...')}
          ${buildTripTextField(tIdx, p('numberOfResults'), 'Number of results', sc.numberOfResults, 'e.g. 5')}
          ${buildTripTextField(tIdx, p('numberOfResultsBefore'), 'Results before <span class="param-hint">around the requested time</span>', sc.numberOfResultsBefore, 'e.g. 0')}
          ${buildTripTextField(tIdx, p('numberOfResultsAfter'), 'Results after', sc.numberOfResultsAfter, 'e.g. 5')}
          ${selField('ignoreRealtimeData', 'Ignore realtime data', 'plan on timetable only',
            [{ v: '', l: '— not set —' }, { v: 'true', l: 'true' }, { v: 'false', l: 'false' }])}
          ${selField('trainFilter', 'Train filter',
            'off: search by place and time, the train is chosen in the answer; on: send the train number and operator as a filter and check the answer (#722)',
            [{ v: '', l: 'Off (default)' }, { v: 'true', l: 'Send the train as a filter' }])}
        </div>
      </div>
    </div>
  </div>`;
}

function buildTripSection(idx, sc, trip) {
  const tIdx = (state.tripRequirements || []).findIndex(t => t.id === sc.tripRequirementId);
  const trains = (wizData.resources || []).filter(r => r.resource_type === 'TRAIN');

  const tripTypeSelect = `
  <div class="param-field">
    <span class="param-label">Trip Type <span class="param-hint">How the origin/destination is specified</span></span>
    <select class="param-input param-select"
      data-action="set-trip-field" data-tidx="${esc(tIdx)}" data-field="tripType">
      ${ENUMS.tripType.map(t => `<option value="${t}" ${trip.tripType===t?'selected':''}>${esc(tripTypeOptionText(t, wizData?.framework || {}))}</option>`).join('')}
    </select>
  </div>`;

  // #363/#366: per-trip departure DAY for trains that only run certain days.
  // Auto (default) keeps today's rule (today + lead time); a weekday keeps
  // the lead time and advances to the next matching date at run time.
  // #366: rendered NEXT TO the Departure time field (where testers look for
  // it) on SEARCH trips; trip-level above the legs on SPECIFICATION.
  const depDayField = (() => {
    const days = ['', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'];
    return `
  <div class="param-field">
    <span class="param-label">Departure day <span class="param-hint">Auto: today + lead time. Pick a weekday for trains that only run some days — lead time kept, date advances to the next matching day</span></span>
    <select class="param-input param-select"
      data-action="set-trip-field" data-tidx="${esc(tIdx)}" data-field="departureDay">
      ${days.map(d => `<option value="${d}" ${String(trip.departureDay || '') === d ? 'selected' : ''}>${d ? d.charAt(0) + d.slice(1).toLowerCase() : 'Auto (default)'}</option>`).join('')}
    </select>
  </div>`;
  })();

  // Apply-a-Journey picker (#137) — fills all legs from a saved journey.
  const journeys = (wizData.resources || []).filter(r => r.resource_type === 'JOURNEY');
  const journeyPicker = journeys.length ? `
  <div style="display:flex;align-items:center;gap:8px;font-size:12px;color:#546e7a;margin:8px 0 4px">
    <span style="font-weight:600">🧭 Apply a Journey:</span>
    <select class="param-input param-select" style="max-width:340px;font-size:12px"
      data-action="apply-trip-journey" data-idx="${esc(idx)}" data-tidx="${esc(tIdx)}">
      <option value="">— pick a saved journey to fill all legs —</option>
      ${journeys.map(j => `<option value="${esc(j.id)}">${esc(j.label || j.id)} — ${esc(journeySummary(j))}</option>`).join('')}
    </select>
    <span style="color:#90a4ae;font-size:11px">sets SPECIFICATION + fills the legs below</span>
  </div>` : '';

  let inner = '';
  if (trip.tripType === 'NON_TRIP') {
    return `
  <div class="param-section">
    <div class="param-section-head" data-action="toggle-param-section">🚂 Trip (requirement #${esc(sc.tripRequirementId)})<span class="ps-arrow">▶</span></div>
    <div class="param-section-body">
      <div style="padding:12px 14px 4px">${tripTypeSelect}</div>
      <div style="padding:0 14px 12px">${buildNonTripFields(tIdx, trip, depDayField)}</div>
    </div>
  </div>`;
  }
  if (trip.tripType === 'SPECIFICATION') {
    // #749: a SPECIFICATION trip without legs shows one empty leg, never the
    // SEARCH fields; drawing writes nothing, the first edit creates the leg.
    const legs = Array.isArray(trip.legs) && trip.legs.length > 0 ? trip.legs : [{}];
    // #366: one departure date covers all legs → trip-level, above the legs.
    inner = `<div class="param-grid" style="margin-bottom:8px">${depDayField}</div>`;
    inner += legs.map((leg, li) => `
    <div class="sub-card">
      <div class="sub-card-title">Leg ${li+1}</div>
      <div style="padding:0 14px 0">${buildTripTrainPicker(idx, tIdx, 'legs.' + li, trains)}</div>
      <div class="param-grid">
        ${buildTripTextField(tIdx, `legs.${li}.origin`,      'Origin UIC',          leg.origin,      'urn:uic:stn:...')}
        ${buildTripTextField(tIdx, `legs.${li}.destination`, 'Destination UIC',     leg.destination, 'urn:uic:stn:...')}
        ${buildTripTimeField(tIdx, `legs.${li}.startDatetime`, 'Departure <span class="param-hint">HH:MM:SS±HH:MM</span>', leg.startDatetime, '07:00:00+02:00')}
        ${buildTripTimeField(tIdx, `legs.${li}.endDatetime`,   'Arrival <span class="param-hint">HH:MM:SS±HH:MM</span>',   leg.endDatetime,   '09:00:00+02:00')}
        ${buildTripTextField(tIdx, `legs.${li}.vehicleNumber`, 'Vehicle #',         leg.vehicleNumber, '')}
        ${buildTripTextField(tIdx, `legs.${li}.operatorCode`,  'Operator Code',     leg.operatorCode, 'urn:uic:rics:...')}
      </div>
    </div>`).join('');
  } else {
    const t = trip.trip || {};
    inner = `${buildTripTrainPicker(idx, tIdx, 'trip', trains)}
    <div class="param-grid">
      ${buildTripTextField(tIdx, 'trip.origin',      'Origin UIC <span class="param-hint">urn:uic:stn:NNNNNNN</span>',      t.origin,      'urn:uic:stn:...')}
      ${buildTripTextField(tIdx, 'trip.destination', 'Destination UIC <span class="param-hint">urn:uic:stn:NNNNNNN</span>', t.destination, 'urn:uic:stn:...')}
      ${depDayField}
      ${buildTripTimeField(tIdx, 'trip.startDatetime', 'Departure <span class="param-hint">HH:MM:SS±HH:MM — date added automatically</span>', t.startDatetime, '07:00:00+02:00')}
      ${buildTripTimeField(tIdx, 'trip.endDatetime',   'Arrival <span class="param-hint">HH:MM:SS±HH:MM</span>',   t.endDatetime,   '09:00:00+02:00')}
      ${buildTripTextField(tIdx, 'trip.vehicleNumber', 'Vehicle # <span class="param-hint">Train number</span>', t.vehicleNumber, '')}
      ${buildTripTextField(tIdx, 'trip.operatorCode',  'Operator Code <span class="param-hint">a URN, e.g. urn:uic:rics:NNNN</span>', t.operatorCode,  'urn:uic:rics:...')}
    </div>
    ${buildTripSearchCriteriaPanel(tIdx, trip)}`;
  }

  return `
  <div class="param-section">
    <div class="param-section-head" data-action="toggle-param-section">🚂 Trip (requirement #${esc(sc.tripRequirementId)})<span class="ps-arrow">▶</span></div>
    <div class="param-section-body">
      <div style="padding:12px 14px 4px">${tripTypeSelect}${journeyPicker}</div>
      <div style="padding:0 14px 12px">${inner}</div>
    </div>
  </div>`;
}

// #1258: what a NON_TRIP trip asks: stop places (StopPlaceRef only, two or
// more, or none and a name for POST /places) or zones (one, or none to take
// the first of GET /zones), and the start of the validity. #1266: or NUTS
// codes (none: those of the first zone of GET /zones that lists some).
const NON_TRIP_VALID_FROM = '%TRIP_DATE%T00:00:00+01:00';
function buildNonTripFields(tIdx, trip, depDayField) {
  const nt = trip.nonTrip && typeof trip.nonTrip === 'object' ? trip.nonTrip : {};
  const by = nonTripByOf(nt);
  const field = (name, label, value, placeholder) => `
  <div class="param-field">
    <span class="param-label">${label}</span>
    <input class="param-input" type="text" value="${esc(value || '')}" placeholder="${esc(egPlaceholder(placeholder))}"
      data-action="set-nontrip-field" data-tidx="${esc(tIdx)}" data-field="${name}">
  </div>`;
  const zone = Array.isArray(nt.zones) && nt.zones[0] && typeof nt.zones[0] === 'object' ? nt.zones[0] : {};
  // #1449: the stop place of the trip whose zone of GET /zones is asked.
  const zoneOf = field('zoneOf', 'Zone of a stop place of the trip <span class="param-hint">a URN or UIC code; the zone of GET /zones holding it is asked (its NUTS codes for NUTS). Leave the zone or codes empty</span>', nt.zoneOf, 'urn:uic:stn:...');
  const what = {
    ZONES: `${field('zoneId', 'Zone id <span class="param-hint">empty: the first zone of GET /zones</span>', zone.id, 'SIM-CITY')}
      ${field('zoneCarrier', 'Zone carrier <span class="param-hint">the carrier GET /zones names for it</span>', zone.carrier, 'urn:uic:rics:NNNN')}
      ${zoneOf}`,
    NUTS: `${field('nutsCodes', 'NUTS codes <span class="param-hint">1 to 10, comma-separated (two capital letters, then up to three letters or digits); empty: those of the first zone of GET /zones that lists some</span>', (Array.isArray(nt.nutsCodes) ? nt.nutsCodes : []).join(', '), 'CZ010, CZ020')}
      ${zoneOf}`,
    PLACES: `${field('places', 'Stop places <span class="param-hint">two or more, comma-separated URNs or UIC codes; empty: looked up by name</span>', (Array.isArray(nt.places) ? nt.places : []).join(', '), 'urn:uic:stn:..., urn:uic:stn:...')}
      ${field('placeLookup', 'Look up by name <span class="param-hint">POST /places (stop places only), the first two found</span>', nt.placeLookup, 'Praha')}`,
  }[by];
  const option = (value, text) => `<option value="${value}" ${by === value ? 'selected' : ''}>${text}</option>`;
  return `
    <div class="param-grid">
      <div class="param-field">
        <span class="param-label">Valid where <span class="param-hint">nonTripSearchCriteria: stop places (StopPlaceRef), zones or NUTS codes</span></span>
        <select class="param-input param-select" data-action="set-nontrip-field" data-tidx="${esc(tIdx)}" data-field="by">
          ${option('PLACES', 'Between stop places')}
          ${option('ZONES', 'In zones')}
          ${option('NUTS', 'In regions named by NUTS codes')}
        </select>
      </div>
      ${depDayField}
      ${what}
      ${buildTripTimeField(tIdx, 'nonTrip.validFrom', 'Valid from <span class="param-hint">HH:MM:SS±HH:MM on the trip date; empty: midnight</span>', nt.validFrom, '00:00:00+01:00')}
    </div>
    <div style="font-size:11px;color:#90a4ae;margin-top:6px;line-height:1.4">
      No trip is sent: the offers are checked for no trip and no trip coverage, and each admission for where it is valid (regionalValidities, or regionalValidity in OSDM 3.6) (#1258).
      To ask a kind of product (a single ride, a pass, a multi-ride card), name its tag in the scenario's Offer search criteria (productTags: ADMISSION_POINT2POINT, ADMISSION_PASS, ADMISSION_MULTI_RIDE), or select one of the provider's products by its code (productSelections, OSDM 3.7 or later) and expect it (Expected product) (#1266).
      To buy fares without a trip, a theoretical case, ask FARE_ADMISSION only (Offer search criteria → Offer parts), of a provider that declares them sold so (Test Framework → Fares) (#1449).
    </div>`;
}

// #1258: how a NON_TRIP trip is asked: PLACES (the default), ZONES or (#1266) NUTS.
function nonTripByOf(nt) {
  const by = String(nt?.by || '').toUpperCase();
  return by === 'ZONES' || by === 'NUTS' ? by : 'PLACES';
}

// #1258: the nonTrip block with one field changed, from what the editor
// holds. Pure: places from a comma-separated list, one zone from its id and
// carrier (both empty: none, taken from GET /zones at run time), (#1266)
// NUTS codes from a comma-separated list, in capitals.
function withNonTripValue(nonTrip, field, raw) {
  const nt = { ...(nonTrip && typeof nonTrip === 'object' ? nonTrip : {}) };
  const value = String(raw == null ? '' : raw).trim();
  if (field === 'by') {
    nt.by = nonTripByOf({ by: value });
  } else if (field === 'nutsCodes') {
    nt.nutsCodes = value ? value.split(',').map((c) => c.trim().toUpperCase()).filter(Boolean) : [];
  } else if (field === 'places') {
    nt.places = value ? value.split(',').map((p) => p.trim()).filter(Boolean) : [];
  } else if (field === 'placeLookup' || field === 'zoneOf') {
    // #1449: zoneOf, the stop place of the trip whose zone is asked.
    if (value) nt[field] = value;
    else delete nt[field];
  } else if (field === 'zoneId' || field === 'zoneCarrier') {
    const first = Array.isArray(nt.zones) && nt.zones[0] && typeof nt.zones[0] === 'object' ? nt.zones[0] : {};
    const zone = { ...first, [field === 'zoneId' ? 'id' : 'carrier']: value };
    nt.zones = zone.id || zone.carrier ? [{ id: zone.id || '', carrier: zone.carrier || '' }] : [];
  }
  return nt;
}

// #1258: an edit of a NON_TRIP trip's fields; a change of "Valid where"
// draws the cards using the trip again.
function changeNonTrip(action, el) {
  if (action !== 'set-nontrip-field') return false;
  const tIdx = Number.parseInt(el.dataset.tidx);
  const trip = state.tripRequirements?.[tIdx];
  if (!trip) return true;
  trip.nonTrip = withNonTripValue(trip.nonTrip, el.dataset.field, el.value);
  markDirty();
  if (el.dataset.field === 'by') {
    (state.scenarios || []).forEach((sc, i) => { if (scenarioTripIds(sc).includes(trip.id)) reRenderScenarioDetail(i); });
  }
  return true;
}

// Time field: strips %TRIP_DATE%T for display, re-adds on save
// #363: placeholders are PROPOSALS — prefix them so they can never be read
// as filled values (the CSS also renders them lighter + italic).
function egPlaceholder(placeholder) {
  const p = String(placeholder || '');
  return p && !p.startsWith('e.g. ') ? 'e.g. ' + p : p;
}

function buildTripTimeField(tIdx, path, label, val, placeholder) {
  const displayVal = (val || '').replaceAll('%TRIP_DATE%T', '');
  return `
  <div class="param-field">
    <span class="param-label">${label}</span>
    <input class="param-input" type="text" value="${esc(displayVal)}" placeholder="${esc(egPlaceholder(placeholder))}"
      data-action="set-trip-time" data-tidx="${esc(tIdx)}" data-path="${path}">
  </div>`;
}

function buildTripTextField(tIdx, path, label, val, placeholder) {
  return `
  <div class="param-field">
    <span class="param-label">${label}</span>
    <input class="param-input" type="text" value="${esc(val||'')}" placeholder="${esc(egPlaceholder(placeholder))}"
      data-action="set-trip-path" data-tidx="${esc(tIdx)}" data-path="${path}">
  </div>`;
}

// Re-render one scenario detail panel in place, preserving which
// param-sections were expanded AND the window scroll position. Used by
// handlers that change fields whose edits reshape the markup (scenarioType,
// tripType, purchaser link toggle, passenger category, …). Quietly returns
// if the detail isn't rendered.
//
// Scroll preservation (v1.11.102) was added after a tester reported that
// changing a passenger's type (e.g. ADULT → CHILD) snapped the viewport
// back to the top of the panel, forcing them to scroll all the way down
// to the Passengers section again just to keep editing. We capture
// window.scrollY at function entry, do the re-render, then restore. The
// browser preserves scroll across innerHTML replacement only when the
// document height doesn't change between the two snapshots — for safety
// we restore explicitly so it's not subject to that condition.
function reRenderScenarioDetail(scIdx) {
  const detail = document.getElementById('detail-' + scIdx);
  if (!detail?.dataset.rendered) return;
  const openSections = new Set();
  detail.querySelectorAll('.param-section-head').forEach(h => {
    if (h.nextElementSibling?.classList.contains('open')) {
      openSections.add((h.textContent || '').trim());
    }
  });
  const _savedScrollY = window.scrollY;
  renderScenarioDetail(detail, scIdx);
  detail.querySelectorAll('.param-section-head').forEach(h => {
    const label = (h.textContent || '').trim();
    const isOpen = openSections.has(label);
    if (h.nextElementSibling) h.nextElementSibling.classList.toggle('open', isOpen);
    const arrow = h.querySelector('.ps-arrow');
    if (arrow) arrow.classList.toggle('open', isOpen);
  });
  // Restore in the same microtask so the viewport doesn't visibly flicker.
  // (Using requestAnimationFrame would defer to the next paint and the user
  // would see a brief jump to the top.)
  if (window.scrollY !== _savedScrollY) window.scrollTo(0, _savedScrollY);
}

// ── Passengers section ────────────────────────────────────────────────────────
// Per-passenger "Edit ▾" expand state is kept here (keys "pIdx:pi") so a
// re-render of the scenario detail (e.g. after changing scenario type or
// tripType) doesn't snap open editors closed. Set survives the lifetime of
// the page session; cleared when the user navigates away.
const _paxEditOpen = new Set();

// Renders one free-text row in the Reduction Cards list. Vendor-specific
// codes — no enum lookup; users type whatever their platform accepts.
function buildReductionCardRow(pIdx, pi, ci, code, readOnly) {
  return `
  <div style="display:flex;align-items:center;gap:8px;margin-bottom:6px" data-pax-reduction-row="${esc(pIdx)}-${esc(pi)}-${esc(ci)}">
    <input class="param-input" type="text" value="${esc(code||'')}" placeholder="e.g. BC_50"
      style="font-family:'Consolas','Monaco','Courier New',monospace;font-size:12px;max-width:260px"
      data-action="set-pax-reduction" data-pidx="${esc(pIdx)}" data-pi="${esc(pi)}" data-cidx="${esc(ci)}" ${readOnly?'disabled':''}>
    ${!readOnly ? `<button class="btn btn-sm" data-action="remove-pax-reduction" data-pidx="${esc(pIdx)}" data-pi="${esc(pi)}" data-cidx="${esc(ci)}" style="font-size:11px;padding:2px 6px;color:#c62828;background:#ffebee;border:1px solid #ef9a9a" title="Remove">✕</button>` : ''}
  </div>`;
}

// Renders one loyalty-card row: carrier code + card reference. Both are
// free text — vendor-specific formats (e.g. carrier 'FR_SNCF', reference
// '9988-7766-5544'). No validation beyond non-empty.
function buildLoyaltyCardRow(pIdx, pi, ci, card, readOnly) {
  const c = card || {};
  return `
  <div style="display:flex;align-items:center;gap:8px;margin-bottom:6px;flex-wrap:wrap" data-pax-loyalty-row="${esc(pIdx)}-${esc(pi)}-${esc(ci)}">
    <label style="display:flex;flex-direction:column;gap:2px;font-size:10px;color:#90a4ae">Carrier code
      <input class="param-input" type="text" value="${esc(c.carrierCode||'')}" placeholder="e.g. FR_SNCF"
        style="font-family:'Consolas','Monaco','Courier New',monospace;font-size:12px;max-width:160px"
        data-action="set-pax-loyalty" data-pidx="${esc(pIdx)}" data-pi="${esc(pi)}" data-cidx="${esc(ci)}" data-field="carrierCode" ${readOnly?'disabled':''}>
    </label>
    <label style="display:flex;flex-direction:column;gap:2px;font-size:10px;color:#90a4ae">Card reference
      <input class="param-input" type="text" value="${esc(c.cardReference||'')}" placeholder="e.g. 9988-7766-5544"
        style="font-family:'Consolas','Monaco','Courier New',monospace;font-size:12px;max-width:240px"
        data-action="set-pax-loyalty" data-pidx="${esc(pIdx)}" data-pi="${esc(pi)}" data-cidx="${esc(ci)}" data-field="cardReference" ${readOnly?'disabled':''}>
    </label>
    ${!readOnly ? `<button class="btn btn-sm" data-action="remove-pax-loyalty" data-pidx="${esc(pIdx)}" data-pi="${esc(pi)}" data-cidx="${esc(ci)}" style="font-size:11px;padding:2px 6px;color:#c62828;background:#ffebee;border:1px solid #ef9a9a;align-self:flex-end" title="Remove">✕</button>` : ''}
  </div>`;
}

// Infer category from firstName prefix (e.g. "ADULT_Marie") or from stored category field
function inferCategory(p) {
  if (p.category) return p.category;
  if (p.firstName) {
    const match = p.firstName.match(/^(ADULT|CHILD|YOUTH|SENIOR|YOUNG_CHILD|FAMILY_CHILD|PRM|ACCOMP_PRM)_/i);
    if (match) return match[1].toUpperCase();
  }
  return 'ADULT';
}

function buildPassengersSection(idx, sc, paxGroup) {
  const pIdx = (state.passengersList || []).findIndex(p => p.id === sc.passengersListId);
  const passengers = paxGroup.passengers || [];

  const readOnly = isReadOnlyForMe(sc);
  // A read-only passenger can still be opened, to read its details.
  const paxVerb = readOnly ? 'View' : 'Edit';
  // Passenger category dropdown is filtered by the framework's passengerTypes.
  // The current category is always preserved in the list even if the framework
  // later restricted it — editing must not silently coerce existing data.
  const FULL_PAX_CATS = ['ADULT','CHILD','YOUTH','SENIOR','YOUNG_CHILD','FAMILY_CHILD','PRM','ACCOMP_PRM',
    'DOG','PET','BICYCLE','LUGGAGE','PRAM','CAR','MOTORCYCLE','TRAILER','WHEELCHAIR'];
  const fwPaxTypes = wizData?.framework?.passengerTypes;
  const allowedPaxCats = fwFilter(FULL_PAX_CATS, fwPaxTypes);
  // Collect the current set of family groups in this passenger list, and
  // the canonical lastName for each — that's the lastName any member can
  // be taken to share. The set is computed up-front so every pax's family
  // dropdown sees the same option set.
  const familyGroups = [];   // [{ n: 1, lastName: 'Durand', count: 2 }, …]
  passengers.forEach(p => {
    if (!p || !Number.isInteger(p.familyGroup)) return;
    const existing = familyGroups.find(g => g.n === p.familyGroup);
    if (existing) {
      existing.count++;
      if (!existing.lastName && p.lastName) existing.lastName = p.lastName;
    } else {
      familyGroups.push({ n: p.familyGroup, lastName: p.lastName || '', count: 1 });
    }
  });
  familyGroups.sort((a, b) => a.n - b.n);
  const nextFamilyNum = (familyGroups.length > 0 ? Math.max(...familyGroups.map(g => g.n)) : 0) + 1;

  const rows = passengers.map((p, pi) => {
    const cat = inferCategory(p);
    const isHuman = WIZ_HUMAN_PAX_TYPES.includes(cat);
    const ageRange = isHuman ? (WIZ_PAX_DEFAULT_AGES[cat] || {min:18, max:99}) : null;
    // null / undefined gender = "None" (field omitted from offer request).
    // Only MALE / FEMALE / X are actually observed in vendor responses across
    // the test corpus; OTHER and UNSPECIFIED were removed as speculative.
    const gender  = p.gender || '';
    const famN    = Number.isInteger(p.familyGroup) ? p.familyGroup : null;
    // Always include the current category in the list so existing passenger
    // data remains editable after the framework narrows its pax types.
    const catOptions = allowedPaxCats.includes(cat) ? allowedPaxCats : [cat, ...allowedPaxCats];
    // Gender selector for human pax — values match what vendors actually
    // accept across the test corpus. "None" (empty value) means the gender
    // field is omitted from the offer / booking / PATCH requests entirely,
    // for vendors that treat gender as optional and reject synthetic values.
    let genderSelect = '';
    if (isHuman) {
      genderSelect = `
    <select class="param-input param-select" style="max-width:130px;font-size:12px"
      data-action="set-pax" data-pidx="${esc(pIdx)}" data-pi="${esc(pi)}" data-field="gender" ${readOnly ? 'disabled' : ''}>
      <option value=""       ${!gender           ?'selected':''}>— None (omit) —</option>
      <option value="MALE"   ${gender==='MALE'   ?'selected':''}>Male</option>
      <option value="FEMALE" ${gender==='FEMALE' ?'selected':''}>Female</option>
      <option value="X"      ${gender==='X'      ?'selected':''}>X (legacy)</option>
    </select>`;
    }
    const editKey = pIdx + ':' + pi;
    const isEditOpen = _paxEditOpen.has(editKey);
    // Expandable editor — personal details + free-entry reduction cards +
    // free-entry loyalty cards. Vendor-specific codes, so no enum; users add
    // as many rows as they need. Auto-marks dirty via setPaxField.
    const reductionCards = Array.isArray(p.reductionCards) ? p.reductionCards : [];
    const loyaltyCards   = Array.isArray(p.loyaltyCards)   ? p.loyaltyCards   : [];
    const editPanel = `
    <div class="pax-edit-panel" id="pax-edit-${esc(pIdx)}-${esc(pi)}" style="display:${isEditOpen?'block':'none'};padding:12px 16px 16px 40px;background:#fafbfc;border-bottom:1px solid #f0f0f0">
      <!-- Personal details -->
      <div class="param-section" style="margin-bottom:10px">
        <div class="param-section-head" style="font-size:11px">👤 Personal details</div>
        <div style="padding:10px 14px;display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px 16px">
          <label style="display:flex;flex-direction:column;gap:3px;font-size:11px;color:#546e7a;font-weight:600">First name
            <input class="param-input" type="text" value="${esc(p.firstName||'')}"
              data-action="set-pax-text" data-pidx="${esc(pIdx)}" data-pi="${esc(pi)}" data-field="firstName" ${readOnly?'disabled':''}>
          </label>
          <label style="display:flex;flex-direction:column;gap:3px;font-size:11px;color:#546e7a;font-weight:600">Last name
            <input class="param-input" type="text" value="${esc(p.lastName||'')}"
              data-action="set-pax-text" data-pidx="${esc(pIdx)}" data-pi="${esc(pi)}" data-field="lastName" ${readOnly?'disabled':''}>
          </label>
          <label style="display:flex;flex-direction:column;gap:3px;font-size:11px;color:#546e7a;font-weight:600">Date of birth
            <input class="param-input" type="text" value="${esc(p.dateOfBirth||'')}" placeholder="YYYY-MM-DD"
              data-action="set-pax-text" data-pidx="${esc(pIdx)}" data-pi="${esc(pi)}" data-field="dateOfBirth" ${readOnly?'disabled':''}>
          </label>
          <label style="display:flex;flex-direction:column;gap:3px;font-size:11px;color:#546e7a;font-weight:600">Email
            <input class="param-input" type="email" value="${esc(p.email||'')}"
              data-action="set-pax-text" data-pidx="${esc(pIdx)}" data-pi="${esc(pi)}" data-field="email" ${readOnly?'disabled':''}>
          </label>
          <label style="display:flex;flex-direction:column;gap:3px;font-size:11px;color:#546e7a;font-weight:600">Phone
            <input class="param-input" type="text" value="${esc(p.phoneNumber||'')}"
              data-action="set-pax-text" data-pidx="${esc(pIdx)}" data-pi="${esc(pi)}" data-field="phoneNumber" ${readOnly?'disabled':''}>
          </label>
          <label style="display:flex;flex-direction:column;gap:3px;font-size:11px;color:#546e7a;font-weight:600">Age on the day of travel (years)
            <input class="param-input" type="number" min="0" max="120" value="${esc(p.bornYearsBeforeTravel ?? '')}" placeholder="empty = date of birth above"
              data-action="set-pax-age" data-pidx="${esc(pIdx)}" data-pi="${esc(pi)}" data-field="bornYearsBeforeTravel" ${readOnly?'disabled':''}>
            <span style="font-size:10px;color:#90a4ae;font-weight:400">#705: the date of birth is worked out from the departure day at each run, and replaces the one above.</span>
          </label>
          <label style="display:flex;flex-direction:column;gap:3px;font-size:11px;color:#546e7a;font-weight:600">Birthday in (days)
            <input class="param-input" type="number" min="-366" max="366" value="${esc(p.bornDaysAfter ?? '')}" placeholder="empty = on the day of travel"
              data-action="set-pax-age" data-pidx="${esc(pIdx)}" data-pi="${esc(pi)}" data-field="bornDaysAfter" ${readOnly?'disabled':''}>
            <span style="font-size:10px;color:#90a4ae;font-weight:400">1 = the birthday is the day after travel: one year younger on the day.</span>
          </label>
          <label style="display:flex;flex-direction:column;gap:3px;font-size:11px;color:#546e7a;font-weight:600">Expected passenger type
            <select class="param-input param-select" data-action="set-pax-expected-type" data-pidx="${esc(pIdx)}" data-pi="${esc(pi)}" ${readOnly?'disabled':''}>
              ${['', ...PAX_EXPECTED_TYPES].map(t => `<option value="${esc(t)}" ${(p.expectedPassengerType || '') === t ? 'selected' : ''}>${t ? esc(t) : '— not checked —'}</option>`).join('')}
            </select>
            <span style="font-size:10px;color:#90a4ae;font-weight:400">The chosen offer must price the passenger as this type (appliedPassengerTypes).</span>
          </label>
          <label style="display:flex;flex-direction:column;gap:3px;font-size:11px;color:#546e7a;font-weight:600">Family group
            <select class="param-input param-select" data-action="set-pax-family" data-pidx="${esc(pIdx)}" data-pi="${esc(pi)}" ${readOnly?'disabled':''}>
              <option value="" ${famN==null?'selected':''}>— no family —</option>
              ${familyGroups.map(g => `<option value="${esc(g.n)}" ${famN===g.n?'selected':''}>Family ${esc(g.n)}${g.lastName ? ' — ' + esc(g.lastName) : ''} (${g.count} member${g.count===1?'':'s'})</option>`).join('')}
              <option value="__new__" ${famN!=null && !familyGroups.some(g => g.n===famN) ? 'selected' : ''}>+ New family (Family ${nextFamilyNum})</option>
            </select>
            <span style="font-size:10px;color:#90a4ae;font-weight:400">Members share the same last name. Edit one member's last name — the others update automatically.</span>
          </label>
        </div>
      </div>
      <!-- Reduction cards — free text, vendor-specific codes -->
      <div class="param-section" style="margin-bottom:10px">
        <div class="param-section-head" style="font-size:11px">🏷️ Reduction cards <span style="font-weight:400;color:#b0bec5;text-transform:none;letter-spacing:0;margin-left:6px">the provider's codes (GET /reduction-cards) — sent with the offer and booking requests</span></div>
        <div style="padding:10px 14px" id="pax-reductions-${esc(pIdx)}-${esc(pi)}">
          ${reductionCards.map((code, ci) => buildReductionCardRow(pIdx, pi, ci, code, readOnly)).join('')}
          ${!readOnly ? `<button class="btn btn-sm btn-secondary" data-action="add-pax-reduction" data-pidx="${esc(pIdx)}" data-pi="${esc(pi)}" style="font-size:11px;margin-top:6px">➕ Add reduction card</button>` : ''}
        </div>
      </div>
      <!-- Loyalty cards — free-entry carrier code + card reference -->
      <div class="param-section">
        <div class="param-section-head" style="font-size:11px">⭐ Loyalty cards <span style="font-weight:400;color:#b0bec5;text-transform:none;letter-spacing:0;margin-left:6px">carrier code + card reference — vendor-specific format</span></div>
        <div style="padding:10px 14px" id="pax-loyalties-${esc(pIdx)}-${esc(pi)}">
          ${loyaltyCards.map((card, ci) => buildLoyaltyCardRow(pIdx, pi, ci, card, readOnly)).join('')}
          ${!readOnly ? `<button class="btn btn-sm btn-secondary" data-action="add-pax-loyalty" data-pidx="${esc(pIdx)}" data-pi="${esc(pi)}" style="font-size:11px;margin-top:6px">➕ Add loyalty card</button>` : ''}
        </div>
      </div>
    </div>`;
    return `
  <div style="display:flex;align-items:center;gap:12px;padding:8px 0;border-bottom:${isEditOpen?'none':'1px solid #f0f0f0'}">
    <span style="font-weight:700;color:#546e7a;font-size:12px;min-width:24px">#${pi+1}</span>
    <select class="param-input param-select" style="max-width:180px;font-size:12px"
      data-action="change-pax-category" data-pidx="${esc(pIdx)}" data-pi="${esc(pi)}" data-scenidx="${esc(idx)}" ${readOnly ? 'disabled' : ''}>
      ${catOptions.map(c =>
        `<option value="${esc(c)}" ${c===cat?'selected':''}>${esc(c.replaceAll('_',' '))}${allowedPaxCats.includes(c) ? '' : ' (not in framework)'}</option>`
      ).join('')}
    </select>
    ${genderSelect}
    <span style="font-size:12px;color:#78909c" data-pax-display="${esc(pIdx)}-${esc(pi)}">${esc(p.firstName||'')} ${esc(p.lastName||'')}</span>
    ${famN != null ? `<span data-pax-family-badge="${esc(pIdx)}-${esc(pi)}" title="Part of Family ${famN} — shares last name with other family members" style="display:inline-flex;align-items:center;gap:3px;font-size:10px;font-weight:700;padding:1px 7px;border-radius:10px;background:#f3e5f5;color:#6a1b9a;border:1px solid #ce93d8">👪 F${famN}</span>` : `<span data-pax-family-badge="${esc(pIdx)}-${esc(pi)}"></span>`}
    ${ageRange ? `<span style="font-size:11px;color:#90a4ae">age ${esc(ageRange.min)}-${esc(ageRange.max)}</span>` : ''}
    <button class="btn btn-sm btn-secondary" data-action="toggle-pax-edit" data-pidx="${esc(pIdx)}" data-pi="${esc(pi)}" data-verb="${paxVerb}" style="font-size:11px;padding:2px 8px;margin-left:auto" title="${paxVerb} full details, reduction cards, loyalty cards">${paxVerb} ${isEditOpen ? '▴' : '▾'}</button>
    ${!readOnly && passengers.length > 1 ? `<button class="btn btn-sm" data-action="remove-pax" data-pidx="${esc(pIdx)}" data-pi="${esc(pi)}" style="font-size:11px;padding:2px 6px;color:#c62828;background:#ffebee;border:1px solid #ef9a9a" title="Remove">✕</button>` : ''}
  </div>
  ${editPanel}`;
  }).join('');

  let addPassengerRow = '';
  if (!readOnly) {
    addPassengerRow = `
        <div style="margin-top:12px;padding-top:12px;border-top:1px solid #eceff1;display:flex;gap:8px;align-items:center">
          <select id="add-pax-type-${esc(pIdx)}" class="param-input param-select" style="max-width:180px;font-size:12px">
            ${allowedPaxCats.map(c => `<option value="${esc(c)}">${esc(c.replaceAll('_',' '))}</option>`).join('')}
          </select>
          <button class="btn btn-sm btn-primary" data-action="add-pax" data-pidx="${esc(pIdx)}" data-scenidx="${esc(idx)}" style="font-size:12px" ${allowedPaxCats.length===0?'disabled':''}>➕ Add Passenger</button>
          ${allowedPaxCats.length===0 ? '<span style="font-size:11px;color:#e65100">⚠ No passenger types in framework — configure Step 1 first.</span>' : ''}
        </div>`;
  }

  return `
  <div class="param-section">
    <div class="param-section-head" data-action="toggle-param-section">👥 Passengers (list #${esc(sc.passengersListId)} — ${passengers.length} passenger${passengers.length!==1?'s':''})<span class="ps-arrow">▶</span></div>
    <div class="param-section-body">
      <div style="padding:12px 14px">
        ${rows || '<div style="color:#90a4ae;font-size:13px">No passengers defined.</div>'}
        ${addPassengerRow}
      </div>
    </div>
  </div>`;
}

// ── Purchaser section ─────────────────────────────────────────────────────────
// Default purchaser values are prefixed so the user can tell at a glance
// the field is purchaser-specific (and so the code can tell later whether
// to overwrite on link/relink). Starts-with check — if the user typed
// something custom, we leave it alone.
const PURCHASER_DEFAULT_PREFIX = 'Purchaser_';
function isDefaultPurchaserValue(s) {
  return typeof s === 'string' && s.startsWith(PURCHASER_DEFAULT_PREFIX);
}

// The purchaser a scenario's card shows, and the index of its entry in
// state.purchaserList (-1 when there is none). For an editable scenario the
// entry is created when missing: legacy data files, imports, or in-place edits
// can leave sc.purchaserListId pointing at nothing; the previous render just
// showed empty inputs and the link-checkbox handler silently bailed out
// because state.purchaserList[-1] was undefined. #515: never for a read-only
// scenario — drawing it must not change the model (the edit could not be
// saved, and it marked the page dirty).
function purchaserEntryForCard(sc, purchGroup, readOnly) {
  let prIdx = (state.purchaserList || []).findIndex(p => p.id === sc.purchaserListId);
  if (readOnly) return { prIdx, purch: purchGroup.purchaser?.[0] || {} };
  let entry = purchGroup;
  if (prIdx === -1) {
    state.purchaserList = state.purchaserList || [];
    const newPurchId = sc.purchaserListId || (Math.max(0, ...state.purchaserList.map(p => p.id || 0)) + 1);
    sc.purchaserListId = newPurchId;
    entry = { id: newPurchId, purchaser: [{}] };
    state.purchaserList.push(entry);
    prIdx = state.purchaserList.length - 1;
    markDirty();
  }
  entry.purchaser = entry.purchaser || [{}];
  if (!entry.purchaser[0]) entry.purchaser[0] = {};
  return { prIdx, purch: entry.purchaser[0] };
}

function buildPurchaserSection(idx, sc, purchGroup) {
  const readOnly = isReadOnlyForMe(sc);
  const { prIdx, purch } = purchaserEntryForCard(sc, purchGroup, readOnly);

  // Seed default purchaser values if the record is completely empty. The
  // "Purchaser_" prefix makes it obvious the field is purchaser-specific,
  // and any later link-to-passenger / manual edit overwrites it.
  if (!readOnly && !purch.purchaserFirstName && !purch.purchaserLastName
      && !purch.purchaserEmail && !purch.purchaserPhoneNumber) {
    const fn   = PURCHASER_DEFAULT_PREFIX + randomPick(WIZ_FIRST_NAMES_ANY);
    const ln   = PURCHASER_DEFAULT_PREFIX + randomPick(WIZ_RANDOM_LAST_NAMES);
    const slug = ((wizProfile && (wizProfile.slug || wizProfile.company_name)) || 'company')
                   .toLowerCase().replace(/[^a-z0-9]/g, '');
    purch.purchaserFirstName   = fn;
    purch.purchaserLastName    = ln;
    purch.purchaserEmail       = fn.toLowerCase() + '.' + ln.toLowerCase() + '@' + slug + '.com';
    purch.purchaserPhoneNumber = genPhone();
    markDirty();
  }

  // "Purchaser is one of the passengers" — when enabled, fields mirror the
  // selected passenger's firstName/lastName/email/phone. The stored purchaser
  // values are kept in sync whenever the passenger is edited (see
  // syncPurchaserFromPassenger). At data-file save time the purchaser block
  // carries the materialised values, so downstream consumers don't need to
  // resolve the link.
  const paxList = (state.passengersList || []).find(p => p.id === sc.passengersListId);
  const passengers = paxList?.passengers || [];
  const isLinked   = !!purch.isPassenger;
  const linkedRef  = purch.passengerRef || passengers[0]?.reference || '';

  const linkToggle = `
  <label style="display:flex;align-items:center;gap:8px;font-size:13px;padding:4px 0;cursor:pointer">
    <input type="checkbox" ${isLinked?'checked':''} ${readOnly?'disabled':''}
      style="accent-color:#0090D4;width:16px;height:16px"
      data-action="toggle-purchaser-is-pax" data-idx="${esc(idx)}" data-purch-idx="${esc(prIdx)}">
    <span>Purchaser is one of the passengers</span>
  </label>`;

  let passengerPicker = '';
  if (isLinked) {
    passengerPicker = `
  <div class="param-field" style="max-width:320px;margin-top:8px">
    <span class="param-label">Which passenger?</span>
    <select class="param-input param-select"
      data-action="set-purchaser-passenger" data-idx="${esc(idx)}" data-purch-idx="${esc(prIdx)}" ${readOnly?'disabled':''}>
      ${passengers.map(p => {
        const display = (p.firstName || p.reference || '?') + ' ' + (p.lastName || '') + ' — ' + (p.reference || '');
        return '<option value="' + esc(p.reference||'') + '"' + (p.reference===linkedRef?' selected':'') + '>' + esc(display) + '</option>';
      }).join('') || '<option disabled>No passengers defined</option>'}
    </select>
  </div>`;
  }

  // When linked, show the resolved values in disabled fields so the user sees
  // what the data file will contain. Edits are disabled — change the linked
  // passenger's fields instead (edits propagate automatically).
  const disabledAttr = (isLinked || readOnly) ? 'disabled' : '';
  const fieldsGrid = `
  <div class="param-grid" style="padding:12px 14px">
    <div class="param-field">
      <span class="param-label">First Name</span>
      <input class="param-input" type="text" value="${esc(purch.purchaserFirstName||'')}" placeholder="First name"
        data-action="set-purchaser" data-purch-idx="${esc(prIdx)}" data-field="purchaserFirstName" ${disabledAttr}>
    </div>
    <div class="param-field">
      <span class="param-label">Last Name</span>
      <input class="param-input" type="text" value="${esc(purch.purchaserLastName||'')}" placeholder="Last name"
        data-action="set-purchaser" data-purch-idx="${esc(prIdx)}" data-field="purchaserLastName" ${disabledAttr}>
    </div>
    <div class="param-field">
      <span class="param-label">Email</span>
      <input class="param-input" type="email" value="${esc(purch.purchaserEmail||'')}" placeholder="purchaser@company.com"
        data-action="set-purchaser" data-purch-idx="${esc(prIdx)}" data-field="purchaserEmail" ${disabledAttr}>
    </div>
    <div class="param-field">
      <span class="param-label">Phone Number</span>
      <input class="param-input" type="text" value="${esc(purch.purchaserPhoneNumber||'')}" placeholder="+33600000000"
        data-action="set-purchaser" data-purch-idx="${esc(prIdx)}" data-field="purchaserPhoneNumber" ${disabledAttr}>
    </div>
  </div>
  ${isLinked ? '<div style="padding:0 14px 12px;font-size:11px;color:#78909c">These fields mirror the selected passenger. Edit the passenger to change them.</div>' : ''}`;

  return `
  <div class="param-section">
    <div class="param-section-head" data-action="toggle-param-section">💳 Purchaser Information<span class="ps-arrow">▶</span></div>
    <div class="param-section-body">
      <div style="padding:12px 14px 0">${linkToggle}${passengerPicker}</div>
      ${fieldsGrid}
    </div>
  </div>`;
}

// Copy a passenger's core fields into the linked purchaser. Called at link
// time (toggle on or passenger picker change) and from setPaxField whenever
// a passenger bound to a purchaser has its name/email/phone edited.
function syncPurchaserFromPassenger(paxList, pax) {
  if (!paxList || !pax) return;
  (state.scenarios || []).forEach(sc => {
    if (sc.passengersListId !== paxList.id) return;
    const purchList = (state.purchaserList || []).find(p => p.id === sc.purchaserListId);
    if (!purchList) return;
    if (!purchList.purchaser) purchList.purchaser = [{}];
    const p0 = purchList.purchaser[0];
    if (!p0?.isPassenger || p0.passengerRef !== pax.reference) return;
    p0.purchaserFirstName    = pax.firstName    || '';
    p0.purchaserLastName     = pax.lastName     || '';
    p0.purchaserEmail        = pax.email        || '';
    p0.purchaserPhoneNumber  = pax.phoneNumber  || '';
  });
}

// ── #959: what an exchange is for ────────────────────────────────────────────
// An EXCHANGE scenario's `exchange` block: another trip of the data file, a
// day offset from the sale's day, a departure time (SEARCH trip), and offer
// criteria sent over the sale's. Read by the collection's exchangeTrip.js;
// EXCHANGE_CRITERIA_KEYS is pinned to its CRITERIA_KEYS by a test.
const EXCHANGE_CRITERIA_KEYS = ['travelClasses', 'serviceClassTypes', 'flexibilities'];
const EXCHANGE_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

// The trips a scenario names: its own, and its exchange's (#959).
function scenarioTripIds(sc) {
  const own = sc?.tripRequirementId;
  const exchange = exchangeBlockOf(sc).tripRequirementId;
  return exchange == null ? [own] : [own, exchange];
}

// The block of a scenario, or {} when it has none.
function exchangeBlockOf(sc) {
  const ex = sc?.exchange;
  return ex && typeof ex === 'object' && !Array.isArray(ex) ? ex : {};
}

// The block with `key` set to `value` (null or '' removes it); null when
// nothing is left, so a scenario without one stores no key at all.
function withExchangeValue(sc, key, value) {
  const ex = { ...exchangeBlockOf(sc) };
  if (value === null || value === undefined || value === '') delete ex[key];
  else ex[key] = value;
  return Object.keys(ex).length > 0 ? ex : null;
}

// The block with `value` ticked or unticked in criterion `key`; an empty
// list, then an empty criteria object, is removed.
function withExchangeCriterion(sc, key, value, on) {
  const criteria = { ...exchangeBlockOf(sc).offerSearchCriteria };
  const list = (Array.isArray(criteria[key]) ? criteria[key] : []).filter(v => v !== value);
  if (on) list.push(value);
  if (list.length > 0) criteria[key] = list;
  else delete criteria[key];
  return withExchangeValue(sc, 'offerSearchCriteria', Object.keys(criteria).length > 0 ? criteria : null);
}

// A trip of the data file in words: "#2 0000003 → 0000001 (SEARCH)".
function exchangeTripLabel(t) {
  const legs = Array.isArray(t?.legs) ? t.legs : [];
  const from = t?.tripType === 'SPECIFICATION' ? legs[0]?.origin : t?.trip?.origin;
  const to = t?.tripType === 'SPECIFICATION' ? legs.at(-1)?.destination : t?.trip?.destination;
  const stop = (ref) => String(ref || '?').replace(/^urn:uic:stn:/, '');
  return `#${t?.id} ${stop(from)} → ${stop(to)} (${t?.tripType || '?'})`;
}

// The value typed in a field of the section: { valid, value }, value null
// for an empty field. Not valid while it is not one the collection takes
// (ignored mid-edit, as the other number fields).
function exchangeInputValue(field, raw) {
  const v = String(raw ?? '').trim();
  if (v === '') return { valid: true, value: null };
  if (field === 'time') return { valid: EXCHANGE_TIME.test(v), value: v };
  const n = Number(v);
  if (field === 'dateOffsetDays') return { valid: Number.isInteger(n) && Math.abs(n) <= 60, value: n };
  if (field === 'tripRequirementId') return { valid: Number.isSafeInteger(n), value: n };
  return { valid: false, value: v };
}

function exchangeCriterionHtml(idx, key, label, values, ex) {
  const chosen = Array.isArray(ex.offerSearchCriteria?.[key]) ? ex.offerSearchCriteria[key] : [];
  const list = [...new Set([...values, ...chosen])];
  return `
    <div style="padding:4px 14px 2px;font-size:10px;font-weight:800;color:#90a4ae;text-transform:uppercase;letter-spacing:.4px">
      ${esc(label)} <span style="font-weight:400;text-transform:none">(optional) — over the sale's</span>
    </div>
    <div class="multi-check">
      ${list.map(v => {
        const checked = chosen.includes(v);
        return `<label class="${checked ? 'checked' : ''}">
          <input type="checkbox" ${checked ? 'checked' : ''} data-action="toggle-exchange-criterion" data-idx="${esc(idx)}" data-field="${esc(key)}" data-val="${esc(v)}">
          ${esc(lbl(v))}
        </label>`;
      }).join('')}
    </div>`;
}

function buildExchangeSection(idx, sc) {
  if (sc?.scenarioType !== 'EXCHANGE') return '';
  const ex = exchangeBlockOf(sc);
  const trips = (state.tripRequirements || []).filter(t => t?.id != null);
  const chosen = ex.tripRequirementId;
  const known = chosen == null || trips.some(t => t.id === chosen);
  const options = [
    `<option value="" ${chosen == null ? 'selected' : ''}>The sale's trip</option>`,
    ...trips.map(t => `<option value="${esc(t.id)}" ${t.id === chosen ? 'selected' : ''}>${esc(exchangeTripLabel(t))}</option>`),
    ...(known ? [] : [`<option value="${esc(chosen)}" selected>#${esc(chosen)} (not in the data file)</option>`]),
  ].join('');
  const chosenTrip = trips.find(t => t.id === chosen);
  const search = (chosenTrip || getTrip(sc.tripRequirementId))?.tripType !== 'SPECIFICATION';
  const set = Object.keys(ex).length > 0;
  return `
  <div class="param-section">
    <div class="param-section-head" data-action="toggle-param-section">🔁 Exchange to${set ? '' : ' <span style="font-weight:400;color:#90a4ae">(the sale\'s trip)</span>'}<span class="ps-arrow">▶</span></div>
    <div class="param-section-body">
    <div class="param-grid" style="padding:12px 14px 4px">
      <div class="param-field">
        <span class="param-label">Trip <span class="param-hint">${esc('What the booking is exchanged for (#959): another trip of the data file (another route), or the sale\'s own. It goes on the sale\'s day, moved to the first day its Test Data trains run. The exchange offers and, once confirmed, the booked offer of the exchange must cover it. A sale without a trip (#1266) is exchanged for offers without a trip: its own stop places or zone, valid from the day below, or another NON_TRIP trip\'s own; a trip and an offer without a trip are not mixed.')}</span></span>
        <select class="param-input param-select" data-action="set-exchange-field" data-idx="${esc(idx)}" data-field="tripRequirementId">
          ${options}
        </select>
      </div>
      <div class="param-field">
        <span class="param-label">Days after the sale's day <span class="param-hint">${esc('The day of the exchange trip, counted from the sale\'s (-60 to 60): 1 the next day. A day with no train of the trip running is kept, and warned about in the run. Empty: the sale\'s day.')}</span></span>
        <input class="param-input" type="number" min="-60" max="60" value="${esc(ex.dateOffsetDays ?? '')}"
          placeholder="leave empty = the sale's day"
          data-action="set-exchange-field" data-idx="${esc(idx)}" data-field="dateOffsetDays">
      </div>
      <div class="param-field">
        <span class="param-label">Departure time <span class="param-hint">${esc(search ? 'The departure asked, HH:MM, instead of the trip\'s own. Empty: the trip\'s time.' : 'A trip specification takes the times of its legs: a time is not used.')}</span></span>
        <input class="param-input" type="text" maxlength="5" value="${esc(ex.time ?? '')}" placeholder="e.g. 12:00"
          data-action="set-exchange-field" data-idx="${esc(idx)}" data-field="time">
      </div>
    </div>
    ${exchangeCriterionHtml(idx, 'travelClasses', 'Travel class', ENUMS.travelClass, ex)}
    ${exchangeCriterionHtml(idx, 'serviceClassTypes', 'Service class', ENUMS.serviceClass, ex)}
    ${exchangeCriterionHtml(idx, 'flexibilities', 'Flexibility', ENUMS.flexibilities, ex)}
    </div>
  </div>`;
}

// A field or tick of the "Exchange to" section: tried first by a change
// (CHANGE_GROUPS) and by an input (INPUT_GROUPS).
function changeExchange(action, el) {
  if (action !== 'set-exchange-field' && action !== 'toggle-exchange-criterion') return false;
  const idx = Number.parseInt(el.dataset.idx);
  const sc = state.scenarios[idx];
  if (!sc) return true;
  let next;
  if (action === 'toggle-exchange-criterion') {
    next = withExchangeCriterion(sc, el.dataset.field, el.dataset.val, el.checked);
  } else {
    const typed = exchangeInputValue(el.dataset.field, el.value);
    if (!typed.valid) return true;
    next = withExchangeValue(sc, el.dataset.field, typed.value);
  }
  if (next) sc.exchange = next;
  else delete sc.exchange;
  markDirty();
  if (action === 'toggle-exchange-criterion' || el.dataset.field === 'tripRequirementId') reRenderScenarioDetail(idx);
  return true;
}

// ── Offer search criteria section (inline on scenario) ───────────────────────
function buildOfferSection(idx, sc) {
  const criteria = sc.offerSearchCriteria || {};

  // Offer search criteria are free request filters: a scenario must be able to
  // request ANY value from the OSDM master list — including travel/service
  // classes or offer parts the train or system-under-test doesn't support — so
  // that non-happy-flow scenarios can be authored (#155). Travel class is test
  // data (per train), not a framework setting; the framework must NOT restrict
  // these options. So each list is the full OSDM enum, unioned with whatever is
  // already selected (a safety net for any custom/out-of-enum value).
  const withSelected = (allowed, selected) =>
    [...new Set([...(allowed || []), ...(Array.isArray(selected) ? selected : [])])];
  const modeList         = withSelected(ENUMS.offerMode,           criteria.offerMode ? [criteria.offerMode] : []);
  const offerPartsList   = withSelected(ENUMS.requestedOfferParts, criteria.requestedOfferParts);
  const serviceClassList = withSelected(ENUMS.serviceClass,        criteria.serviceClass);
  const travelClassList  = withSelected(ENUMS.travelClass,         criteria.travelClass);
  const flexibilityList  = withSelected(ENUMS.flexibilities,       criteria.flexibilities);

  const modeOpts = `<option value="" ${!criteria.offerMode?'selected':''} style="color:#90a4ae">— none —</option>`
    + modeList.map(m =>
    `<option value="${m}" ${criteria.offerMode===m?'selected':''}>${esc(lbl(m))}</option>`).join('');

  return `
  <div class="param-section">
    <div class="param-section-head" data-action="toggle-param-section">🔍 Offer Search Criteria<span class="ps-arrow">▶</span></div>
    <div class="param-section-body">
    <div class="param-grid" style="padding:12px 14px 4px">
      <div class="param-field">
        <span class="param-label">Offer Mode <span class="param-hint">(optional) — INDIVIDUAL gives per-passenger admissions (refundable individually); COLLECTIVE shares one admission across the group (atomic, can't refund per pax). With only one passenger, COLLECTIVE is degenerate — the provider may accept, fall back to INDIVIDUAL with a warning, or reject. See Tester Guide §4.3.</span></span>
        <select class="param-input param-select"
          data-action="set-offer" data-idx="${esc(idx)}" data-field="offerMode">
          ${modeOpts}
        </select>
      </div>
      <div class="param-field">
        <span class="param-label">Currency <span class="param-hint">(optional) — ISO 4217 code</span></span>
        <input class="param-input" type="text" maxlength="3" value="${esc(criteria.currency||'')}" placeholder="e.g. EUR, CZK, CHF"
          data-action="set-offer-currency" data-idx="${esc(idx)}">
      </div>
    </div>

    <div style="padding:4px 14px 2px;font-size:10px;font-weight:800;color:#90a4ae;text-transform:uppercase;letter-spacing:.4px">
      Requested Offer Parts <span style="font-weight:400;text-transform:none">(optional) — what components to return</span>
    </div>
    <div class="multi-check" id="offer-parts-${esc(idx)}">
      ${offerPartsList.map(p => {
        const checked = (criteria.requestedOfferParts || []).includes(p);
        return `<label class="${checked?'checked':''}">
          <input type="checkbox" ${checked?'checked':''} data-action="toggle-offer-array" data-idx="${esc(idx)}" data-field="requestedOfferParts" data-val="${esc(p)}">
          ${esc(lbl(p))}
        </label>`;
      }).join('')}
    </div>

    <div style="padding:4px 14px 2px;font-size:10px;font-weight:800;color:#90a4ae;text-transform:uppercase;letter-spacing:.4px">
      Service Class <span style="font-weight:400;text-transform:none">(optional)</span>
    </div>
    <div class="multi-check">
      ${serviceClassList.map(c => {
        const checked = (criteria.serviceClass || []).includes(c);
        return `<label class="${checked?'checked':''}">
          <input type="checkbox" ${checked?'checked':''} data-action="toggle-offer-array" data-idx="${esc(idx)}" data-field="serviceClass" data-val="${esc(c)}">
          ${esc(c)}
        </label>`;
      }).join('')}
    </div>

    <div style="padding:4px 14px 2px;font-size:10px;font-weight:800;color:#90a4ae;text-transform:uppercase;letter-spacing:.4px">
      Travel Class <span style="font-weight:400;text-transform:none">(optional)</span>
    </div>
    <div class="multi-check">
      ${travelClassList.map(c => {
        const checked = (criteria.travelClass || []).includes(c);
        return `<label class="${checked?'checked':''}">
          <input type="checkbox" ${checked?'checked':''} data-action="toggle-offer-array" data-idx="${esc(idx)}" data-field="travelClass" data-val="${esc(c)}">
          ${esc(c)}
        </label>`;
      }).join('')}
    </div>

    <div style="padding:4px 14px 2px;font-size:10px;font-weight:800;color:#90a4ae;text-transform:uppercase;letter-spacing:.4px">
      Flexibilities <span style="font-weight:400;text-transform:none">(optional) — accepted flexibility tiers</span>
    </div>
    <div class="multi-check" style="padding-bottom:12px">
      ${flexibilityList.map(f => {
        const checked = (criteria.flexibilities || []).includes(f);
        return `<label class="${checked?'checked':''}">
          <input type="checkbox" ${checked?'checked':''} data-action="toggle-offer-array" data-idx="${esc(idx)}" data-field="flexibilities" data-val="${esc(f)}">
          ${esc(lbl(f))}
        </label>`;
      }).join('')}
    </div>

    <div class="param-grid" style="padding:8px 14px 4px">
      <div class="param-field">
        <span class="param-label">Product Tags <span class="param-hint">(optional) — comma-separated tag list</span></span>
        <input class="param-input" type="text" value="${esc((criteria.productTags||[]).join(', '))}" placeholder="e.g. RESERVATION, ADMISSION_POINT2POINT"
          data-action="set-offer-tags" data-idx="${esc(idx)}">
      </div>
      <div class="param-field">
        <span class="param-label">Return trip <span class="param-hint">${esc(returnTripHint(criteria))}</span></span>
        <input class="param-input" type="number" min="0" max="30" value="${esc(criteria.returnOffsetDays != null ? criteria.returnOffsetDays : '')}" placeholder="e.g. 2 (leave empty for one-way)"
          data-action="set-offer-return-offset" data-idx="${esc(idx)}"${returnFieldsLocked(fwReturnModels(wizData?.framework), criteria) ? ' disabled' : ''}>
      </div>
      <div class="param-field">
        <span class="param-label">Return time <span class="param-hint">(optional) — HH:MM; defaults to the outbound departure time</span></span>
        <input class="param-input" type="time" value="${esc(criteria.returnTime||'')}"
          data-action="set-offer-return-time" data-idx="${esc(idx)}"${returnFieldsLocked(fwReturnModels(wizData?.framework), criteria) ? ' disabled' : ''}>
      </div>
      ${buildReturnModelFields(idx, criteria)}
    </div>

    <div style="padding:4px 14px 2px;font-size:10px;font-weight:800;color:#90a4ae;text-transform:uppercase;letter-spacing:.4px">
      Product Selections <span style="font-weight:400;text-transform:none">(optional, advanced) — JSON array of product request selections</span>
    </div>
    <div style="padding:4px 14px 12px">
      <textarea class="param-input" rows="2" placeholder='[{"productId":"...","flexibilities":["NON_FLEXIBLE"]}]' style="font-family:monospace;font-size:11px;resize:vertical"
        data-action="set-offer-selections" data-idx="${esc(idx)}">${esc(criteria.productSelections ? JSON.stringify(criteria.productSelections) : '')}</textarea>
    </div>

    </div>
  </div>`;
}

// ── Fulfillment section ───────────────────────────────────────────────────────
function buildFulfillmentSection(idx, sc, fulfGroup) {
  const fIdx = (state.requestedFulfillmentOptionsList || []).findIndex(f => f.id === sc.requestedFulfillmentOptionsListId);
  const opts  = (fulfGroup.requestedFulfillmentOptions || [])[0] || {};
  // The scenario "Fulfillment Options" editor is where the tester EXPLICITLY
  // chooses which fulfillment to request, so it offers the full OSDM set. It used
  // to filter by the company's framework.fulfillment, but that defaults to
  // ['ETICKET']/['PDF_A4'] and has no wired UI to broaden it — so a new provider
  // (e.g. SBB) was locked to "E-ticket" and could never request TICKETLESS. The
  // datafile schema (#433/#434) already accepts the full OSDM set; the server-side
  // framework gating still flags anything the provider hasn't declared.
  const typeList   = ENUMS.fulfillmentType;
  const mediaList  = ENUMS.fulfillmentMedia;

  return `
  <div class="param-section">
    <div class="param-section-head" data-action="toggle-param-section">🎫 Fulfillment Options (list #${esc(sc.requestedFulfillmentOptionsListId)})<span class="ps-arrow">▶</span></div>
    <div class="param-section-body">
      <div class="param-grid" style="padding:12px 14px">
        <div class="param-field">
          <span class="param-label">Fulfillment Type <span class="param-hint">Ticket delivery mechanism</span></span>
          <select class="param-input param-select"
            data-action="set-fulfill" data-fidx="${fIdx}" data-field="fulfillmentType">
            ${typeList.map(t =>
              `<option value="${t}" ${opts.fulfillmentType===t?'selected':''}>${esc(lbl(t))}</option>`
            ).join('')}
          </select>
        </div>
        <div class="param-field">
          <span class="param-label">Fulfillment Media <span class="param-hint">Output format</span></span>
          <select class="param-input param-select"
            data-action="set-fulfill" data-fidx="${fIdx}" data-field="fulfillmentMedia">
            ${mediaList.map(m =>
              `<option value="${m}" ${opts.fulfillmentMedia===m?'selected':''}>${esc(lbl(m))}</option>`
            ).join('')}
          </select>
        </div>
      </div>
    </div>
  </div>`;
}

// ── State mutation helpers ────────────────────────────────────────────────────

// #785: an OSDM version is digits and dots: "3.8" or "3.0.5". Pinned to the
// server's (utils/osdmVersion.js) by osdm-version.test.js.
const OSDM_VERSION_PATTERN = /^\d{1,2}\.\d{1,2}(?:\.\d{1,3})?$/;
function isOsdmVersionText(v) {
  return OSDM_VERSION_PATTERN.test(String(v ?? '').trim());
}

// #785: the scenarios this person may change that name `version`, by index.
function scenariosOnVersion(scenarios, version) {
  const out = [];
  (Array.isArray(scenarios) ? scenarios : []).forEach((sc, idx) => {
    if (sc && String(sc.osdmVersion ?? '').trim() === version && !isReadOnlyForMe(sc)) out.push(idx);
  });
  return out;
}

// #785: once the framework's version is changed, the scenarios still naming
// the old one are offered the new one, after a confirmation. They keep their
// own version otherwise; a scenario naming none follows the framework anyway.
function offerScenarioVersionUpdate(before, after) {
  if (!before || before === after || !state || typeof state !== 'object') return;
  const idxs = scenariosOnVersion(state.scenarios, before);
  if (!idxs.length) return;
  if (!confirm(`${idxs.length} scenario(s) of this data file have OSDM version ${before}. Change them to ${after}? Save & Apply keeps the change.`)) return;
  for (const idx of idxs) setScenarioField(idx, 'osdmVersion', after);
  oscarToast(`${idxs.length} scenario(s) now on OSDM version ${after}: Save & Apply to keep it.`, 'info');
}

// #785: the version fields, once left. One that is not a version is put back
// and said; a new framework version offers the scenarios on the old one the
// new one. One of the handlers a change tries first (CHANGE_GROUPS).
function changeOsdmVersion(action, el) {
  const scenarioField = action === 'set-scenario-text' && el.dataset.field === 'osdmVersion';
  if (action !== 'wiz-osdm-version' && !scenarioField) return false;
  const v = el.value.trim();
  if (scenarioField) {
    if (v && !isOsdmVersionText(v)) {
      oscarToast(`"${v}" is not an OSDM version (digits and dots, such as 3.8 or 3.0.5).`, 'error');
      el.value = state?.scenarios?.[Number.parseInt(el.dataset.idx)]?.osdmVersion || '';
    }
    return true;
  }
  if (!isOsdmVersionText(v)) {
    oscarToast(`"${v}" is not an OSDM version (digits and dots, such as 3.8 or 3.0.5).`, 'error');
    el.value = wizData.framework?.osdmVersion || '';
    return true;
  }
  offerScenarioVersionUpdate(String(el.defaultValue || '').trim(), v);
  el.defaultValue = v;
  return true;
}

function setScenarioField(idx, field, value) {
  state.scenarios[idx][field] = value === '' ? null : value;
  markDirty();
}

function setTripField(tIdx, field, value) {
  if (tIdx < 0) return;
  state.tripRequirements[tIdx][field] = value;
  markDirty();
}

// #749: what a trip leg and a SEARCH trip have in common.
const TRIP_LEG_FIELDS = ['origin', 'destination', 'startDatetime', 'endDatetime', 'vehicleNumber', 'operatorCode',
  'productCategoryRef', 'productCategoryName', 'productCategoryShortName'];

// #749: a trip switched to another type keeps what the user typed. The run
// reads legs[] for SPECIFICATION and trip{} for SEARCH; switching only the
// type used to leave a SPECIFICATION trip without legs, and the run stopped.
function convertTripType(trip, tripType) {
  const filled = (v) => v != null && v !== '';
  trip.tripType = tripType;
  // #1258: a trip becoming NON_TRIP starts by stop places, none named yet;
  // its search or legs are kept, unused, for a switch back.
  if (tripType === 'NON_TRIP') {
    if (!trip.nonTrip || typeof trip.nonTrip !== 'object') trip.nonTrip = { by: 'PLACES', places: [], validFrom: NON_TRIP_VALID_FROM };
    return trip;
  }
  if (tripType === 'SPECIFICATION' && !(Array.isArray(trip.legs) && trip.legs.length > 0)) {
    const src = trip.trip || {};
    const leg = {};
    TRIP_LEG_FIELDS.forEach((f) => { if (filled(src[f])) leg[f] = src[f]; });
    trip.legs = [leg];
  } else if (tripType === 'SEARCH' && Array.isArray(trip.legs) && trip.legs.length > 0) {
    const t = trip.trip || {};
    if (!filled(t.origin) && !filled(t.destination) && !filled(t.startDatetime)) {
      const first = trip.legs[0] || {};
      const last = trip.legs[trip.legs.length - 1] || {};
      const out = { ...t };
      TRIP_LEG_FIELDS.forEach((f) => { if (filled(first[f])) out[f] = first[f]; });
      if (filled(last.destination)) out.destination = last.destination;
      if (filled(last.endDatetime)) out.endDatetime = last.endDatetime;
      trip.trip = out;
    }
  }
  return trip;
}

// Save time field: prepends %TRIP_DATE%T to the time-only value
function setTripTimeFieldByPath(tIdx, path, value) {
  const stored = value ? '%TRIP_DATE%T' + value.replaceAll('%TRIP_DATE%T', '') : '';
  setTripFieldByPath(tIdx, path, stored);
}

function setTripFieldByPath(tIdx, path, value) {
  if (tIdx < 0) return;
  const parts = path.split('.');
  let obj = state.tripRequirements[tIdx];
  for (let i = 0; i < parts.length - 1; i++) {
    const key = Number.isNaN(Number(parts[i])) ? parts[i] : Number.parseInt(parts[i]);
    // A path names a trip's own members: never one every object inherits.
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') return;
    // #359: autovivify missing intermediates so new optional sub-objects
    // (trip.searchCriteria.*) can be written into older datafiles that
    // don't have them yet. Next segment numeric → array, else object.
    if (obj[key] == null) obj[key] = Number.isNaN(Number(parts[i + 1])) ? {} : [];
    obj = obj[key];
  }
  const lastKey = Number.isNaN(Number(parts[parts.length-1])) ? parts[parts.length-1] : Number.parseInt(parts[parts.length-1]);
  if (lastKey === '__proto__' || lastKey === 'constructor' || lastKey === 'prototype') return;
  obj[lastKey] = value;
  markDirty();
}

// #705: the passenger types an offer may be expected to apply.
const PAX_EXPECTED_TYPES = new Set(['YOUNG_CHILD', 'CHILD', 'YOUTH', 'ADULT', 'SENIOR', 'FAMILY_CHILD', 'PRM', 'PRM_CHILD', 'ACCOMP_PRM']);

// #705: what an age field holds: a whole number in its range, null when
// emptied, undefined when it is not valid.
function paxAgeValue(field, raw) {
  const text = String(raw ?? '').trim();
  if (text === '') return null;
  if (!/^-?\d{1,3}$/.test(text)) return undefined;
  const n = Number.parseInt(text, 10);
  const [min, max] = field === 'bornDaysAfter' ? [-366, 366] : [0, 120];
  return n >= min && n <= max ? n : undefined;
}

// #705: the passenger editor's age fields, tried first by a change
// (CHANGE_GROUPS). True when the action was one of them.
function changePaxAge(action, el) {
  const pIdx = Number.parseInt(el.dataset.pidx);
  const pi = Number.parseInt(el.dataset.pi);
  if (action === 'set-pax-expected-type') {
    setPaxField(pIdx, pi, 'expectedPassengerType', PAX_EXPECTED_TYPES.has(el.value) ? el.value : null);
    return true;
  }
  if (action !== 'set-pax-age') return false;
  // An age on the day of travel; empty clears it, anything not valid puts
  // the stored value back.
  const field = el.dataset.field === 'bornDaysAfter' ? 'bornDaysAfter' : 'bornYearsBeforeTravel';
  const value = paxAgeValue(field, el.value);
  if (value === undefined) el.value = state.passengersList[pIdx]?.passengers?.[pi]?.[field] ?? '';
  else setPaxField(pIdx, pi, field, value);
  return true;
}

// #709: whether the provider lets a booked passenger be updated, tried first
// by a change (CHANGE_GROUPS). Absent means yes, as before. True when the
// action was it.
// #780 part 3: the count or seed of the random combinations. One of the
// handlers a change tries first (CHANGE_GROUPS).
function changeOfferCombination(action, el) {
  if (action !== 'fw-offer-combinations') return false;
  if (fwSetOfferCombination(el.dataset.field, el.value)) saveFrameworkDebounced();
  else el.value = wizData.framework?.offerCombinations?.[el.dataset.field] ?? '';
  return true;
}

// #709, #809: steps the provider offers unless the framework says false.
const FW_STEP_FLAGS = { 'fw-passenger-update': 'passengerUpdate', 'fw-purchaser-after-booking': 'purchaserAfterBooking' };

function changePassengerUpdate(action, el) {
  // #885: only the main passenger can be updated (absent = every passenger).
  if (action === 'fw-passenger-update-main') {
    if (el.checked) wizData.framework.passengerUpdateScope = 'MAIN';
    else delete wizData.framework.passengerUpdateScope;
    saveFrameworkDebounced();
    return true;
  }
  const key = Object.hasOwn(FW_STEP_FLAGS, action) ? FW_STEP_FLAGS[action] : null;
  if (!key) return false;
  if (el.checked) delete wizData.framework[key];
  else wizData.framework[key] = false;
  saveFrameworkDebounced();
  return true;
}

// #887: the reduction cards the provider accepts: code (as sent in an offer
// request), issuer (a URN) and name. The catalogue's card scenarios use the first.
// #887: the Test Framework's lists of the provider's own codes, each row a
// few text fields: reduction cards (Passenger Types) and products (Tariff
// Flexibility, PR 2). One editor for both: `fw-<list>-add`,
// `fw-<list>-remove` and `fw-<list>-field`, the fields by `data-field`.
const FW_CARD_FIELDS = [['code', 'Code', 60, 110], ['issuer', 'Issuer', 200, 220], ['name', 'Name', 120, 220], ['percent', 'Reduction %', 6, 70]];
const FW_PRODUCT_FIELDS = [['code', 'Code', 60, 140], ['name', 'Name', 120, 220], ['flexibility', 'Flexibility', 20, 150]];
const FW_GROUP_FIELDS = [...FW_PRODUCT_FIELDS, ['minPassengers', 'Min', 2, 60], ['maxPassengers', 'Max', 2, 60]];
const FW_LISTS = {
  card: { key: 'reductionCards', fields: FW_CARD_FIELDS, noun: 'card' },
  product: { key: 'products', fields: FW_PRODUCT_FIELDS, noun: 'product' },
  group: { key: 'groupProducts', fields: FW_GROUP_FIELDS, noun: 'group product' },
  // #227 part 2: codes only the provider can give, for the offer request options scenario.
  corporate: { key: 'corporateCodes', fields: [['code', 'Code', 60, 140], ['issuer', 'Issuer', 200, 220]], noun: 'corporate code' },
  promotion: { key: 'promotionCodes', fields: [['code', 'Code', 60, 140]], noun: 'promotion code' },
};

function fwListFieldHtml(list, item, i, [field, label, max, width]) {
  return `<label for="fw-${list}-${i}-${field}" style="font-size:11px;color:#78909c">${label}</label><input class="param-input" id="fw-${list}-${i}-${field}" data-action="fw-${list}-field" data-index="${i}" data-field="${field}" maxlength="${max}" value="${esc(item?.[field] || '')}" style="max-width:${width}px">`;
}

function fwListRowHtml(list, item, i) {
  const fields = FW_LISTS[list].fields.map((f) => fwListFieldHtml(list, item, i, f)).join('');
  return `<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:6px">${fields}<button class="btn btn-small btn-secondary" data-action="fw-${list}-remove" data-index="${i}" aria-label="Remove ${FW_LISTS[list].noun} ${i + 1}">✕</button></div>`;
}

function fwListHtml(list, fw, { label, hint, none, add, help }) {
  const items = Array.isArray(fw[FW_LISTS[list].key]) ? fw[FW_LISTS[list].key] : [];
  const rows = items.map((item, i) => fwListRowHtml(list, item, i)).join('');
  return `<div class="fw-subsection">
        <div class="fw-subsection-label" style="margin-bottom:8px">${label}<span style="font-weight:400;color:#b0bec5;text-transform:none;letter-spacing:0"> — ${hint}</span></div>
        ${rows || `<div style="color:#90a4ae;font-size:12px;padding:4px 0 8px">${none}</div>`}
        <button class="btn btn-small btn-secondary" data-action="fw-${list}-add">${add}</button>
        <div style="font-size:11px;color:#90a4ae;margin-top:6px;line-height:1.5">${help}</div>
      </div>`;
}

function fwReductionCardsHtml(fw) {
  return fwListHtml('card', fw, {
    label: 'Reduction cards the provider accepts',
    hint: 'the code as sent in an offer request, the issuer (a URN), a name and, when the provider says it, the share of the price the card takes off',
    none: 'None declared: the catalogue\'s reduction card scenarios cannot be copied.',
    add: '+ Add a card',
    help: 'The copies of the catalogue\'s card scenarios give the passenger holding a card the first one listed here. With a reduction %, a run checks the price with the card against it (within one currency unit or 1 %); without, only that the card makes it cheaper. A provider\'s checklist (question A3.7) fills this list on import.',
  });
}

function fwProductsHtml(fw) {
  return fwListHtml('product', fw, {
    label: 'Products the provider sells',
    hint: 'the product code as the offers give it, a name, and its flexibility (FULL_FLEXIBLE, SEMI_FLEXIBLE or NON_FLEXIBLE)',
    none: 'None declared: the catalogue\'s named-product scenario cannot be copied.',
    add: '+ Add a product',
    help: 'The copy of the catalogue\'s named-product scenario sells the first one listed here, by its code and in its flexibility. A provider\'s checklist (question P1.17) fills this list on import.',
  });
}

function fwGroupProductsHtml(fw) {
  return fwListHtml('group', fw, {
    label: 'Group products the provider sells',
    hint: 'the code as the offers give it, a name, its flexibility, and the group sizes it takes (min and max passengers)',
    none: 'None declared: the catalogue\'s group tariff scenarios cannot be copied.',
    add: '+ Add a group product',
    help: 'The copies of the catalogue\'s group scenarios ask, in the COLLECTIVE mode, for the first group product listed here for a group of its sizes, and for one passenger more than the first maximum given (refused, or offered without that product). A provider\'s checklist (question P1.18) fills this list on import.',
  });
}

// The list an action names ("fw-card-add" → card), or null.
function fwListOf(action, kind) {
  const m = /^fw-(card|product|group|corporate|promotion)-(add|remove|field)$/.exec(action);
  return m && m[2] === kind ? m[1] : null;
}

// #227 part 2: the offer request options scenario's settings and the provider's codes.
function fwOfferOptionsHtml(fw) {
  const settings = fw.offerOptionDiscovery || {};
  const invalid = settings.invalidValues === 'skip' ? 'skip' : 'random';
  const corporate = fwListHtml('corporate', fw, {
    label: 'Corporate codes', hint: 'a code and its issuer (a URN), as the provider gives them to a corporate customer',
    none: 'None declared.', add: '+ Add a corporate code',
    help: 'The offer request options scenario sends the first one; without one it sends a code it makes up, which the provider should refuse.',
  });
  const promotion = fwListHtml('promotion', fw, {
    label: 'Promotion codes', hint: 'a code the provider accepts in an offer request',
    none: 'None declared.', add: '+ Add a promotion code',
    help: 'As for the corporate codes. An empty list says the provider takes none: a provider that does is then named in the run log.',
  });
  return `<div class="fw-subsection">
        <label class="fw-subsection-label" for="fw-option-max-requests" style="display:block;margin:0 0 8px">
          Offer request options: most requests
          <span style="font-weight:400;color:#b0bec5;text-transform:none;letter-spacing:0"> — what the scenario finding which optional parameters of the offer request the provider supports may send (3 to 200; empty = 30)</span>
        </label>
        <input type="number" id="fw-option-max-requests" min="3" max="200" value="${Number.isInteger(settings.maxRequests) ? settings.maxRequests : ''}" data-action="fw-option-max-requests" style="width:90px">
        <label class="fw-subsection-label" for="fw-option-invalid-values" style="display:block;margin:12px 0 8px">Options only the provider can give a value for, when none is declared</label>
        <select id="fw-option-invalid-values" data-action="fw-option-invalid-values">
          <option value="random"${invalid === 'random' ? ' selected' : ''}>Send a made-up value (it should be refused or said)</option>
          <option value="skip"${invalid === 'skip' ? ' selected' : ''}>Do not test them</option>
        </select>
        <div style="font-size:11px;color:#90a4ae;margin-top:6px;line-height:1.5">The scenario also sends what this framework declares (cards, products, currencies, classes…), and a declared option the provider refuses or ignores fails, so it can become a finding.</div>
      </div>
      <div style="margin-top:14px">${corporate}</div>
      <div style="margin-top:14px">${promotion}</div>`;
}

// The ceiling typed into `settings` (changed in place): a number from 3 to
// 200 is kept, an empty field clears it. False when the text is refused,
// and the field then shows the stored value again.
function applyOfferOptionCeiling(settings, el) {
  const raw = el.value.trim();
  const n = Number(raw);
  if (raw === '') {
    delete settings.maxRequests;
  } else if (Number.isInteger(n) && n >= 3 && n <= 200) {
    settings.maxRequests = n;
  } else {
    el.value = Number.isInteger(settings.maxRequests) ? settings.maxRequests : '';
    return false;
  }
  return true;
}

// The two settings of the offer request options scenario; true when handled.
function changeOfferOptionDiscovery(action, el) {
  if (action !== 'fw-option-max-requests' && action !== 'fw-option-invalid-values') return false;
  const fw = wizData.framework;
  const settings = { ...fw.offerOptionDiscovery };
  if (action === 'fw-option-max-requests') {
    if (!applyOfferOptionCeiling(settings, el)) return true;
  } else if (el.value === 'skip') {
    settings.invalidValues = 'skip';
  } else {
    delete settings.invalidValues;
  }
  if (Object.keys(settings).length > 0) fw.offerOptionDiscovery = settings;
  else delete fw.offerOptionDiscovery;
  saveFrameworkDebounced();
  return true;
}

// #1070: the W3C Trace Context OSDM declares on every operation. OSCAR draws
// the ids (one trace per sale flow, a parent-id per request); the framework
// says whether to send them, the sampled flag and a tracestate template
// (OscarTraceContext, public/js/trace-context.js, shared with the server).
function traceContextPanelHtml(fw) {
  const s = OscarTraceContext.settingsOf(fw);
  const off = s.send ? '' : ' disabled';
  return `
  <div class="fw-section">
    <div class="fw-section-head" data-action="fw-toggle">🔗 Trace Context (W3C)<span class="fw-toggle-icon">▶</span></div>
    <div class="fw-section-body">
      <div style="padding:12px 14px;font-size:12px;line-height:1.5">
        <label class="fw-subsection-label" for="fw-trace-send" style="display:flex;gap:8px;align-items:center;text-transform:none;letter-spacing:0">
          <input type="checkbox" id="fw-trace-send" data-action="fw-trace-send"${s.send ? ' checked' : ''}>
          Send the W3C trace headers (traceparent, tracestate) on every OSDM request
        </label>
        <div style="margin:4px 0 0 24px;font-size:11px;color:#78909c">OSDM declares both headers on every operation. OSCAR starts one trace per sale: each offer search starts a new trace id, which every request of that sale carries, up to its refund or exchange, each request with an id of its own. The run log gives each trace id, to find the requests in the provider's logs. OSCAR's own calls (Discover timetable, Places, Test my credentials) send them too, each request a trace. Unticked: none is sent, and a dedicated header of the same name in API Config goes as it is.</div>
        <label class="fw-subsection-label" for="fw-trace-sampled" style="display:flex;gap:8px;align-items:center;text-transform:none;letter-spacing:0;margin-top:10px">
          <input type="checkbox" id="fw-trace-sampled" data-action="fw-trace-sampled"${s.sampled ? ' checked' : ''}${off}>
          Sampled (flag 01): OSCAR records the trace
        </label>
        <div style="margin:4px 0 0 24px;font-size:11px;color:#78909c">OSCAR keeps every request of a run, which W3C's sampled flag says. Unticked: flag 00, and the provider decides whether to record.</div>
        <label class="fw-subsection-label" for="fw-trace-state" style="display:block;text-transform:none;letter-spacing:0;margin-top:10px">tracestate <span style="font-weight:400;color:#90a4ae">(optional) — key=value pairs, comma-separated, no space around "=". OSCAR fills in {{traceId}}, {{uuid}} (the same trace id written as a UUID) and {{parentId}} (one per request)</span></label>
        <input class="param-input" type="text" id="fw-trace-state" data-action="fw-trace-state" value="${esc(s.tracestate)}" placeholder="processid={{uuid}}" maxlength="512" style="max-width:460px"${off}>
        <div id="fw-trace-preview" style="margin-top:8px;font-size:11px">${traceContextPreviewHtml(fw)}</div>
      </div>
    </div>
  </div>`;
}

// The headers a framework gives, with W3C's example ids, and why a
// tracestate typed is refused.
function traceContextPreviewHtml(fw) {
  const p = OscarTraceContext.preview(fw);
  if (!p.traceparent) return '<span style="color:#78909c">No trace header is sent.</span>';
  const lines = [`traceparent: ${p.traceparent}`];
  if (p.tracestate) lines.push(`tracestate: ${p.tracestate}`);
  const problem = p.problem ? `<div style="color:#c62828;margin-top:4px">${esc(p.problem)} This tracestate is not saved.</div>` : '';
  return `<div style="color:#78909c">For example, with W3C's example ids:</div><code style="display:block;overflow-wrap:anywhere">${lines.map((line) => esc(line)).join('<br>')}</code>${problem}`;
}

function refreshTraceContextPanel(fw) {
  const send = OscarTraceContext.settingsOf(fw).send;
  for (const id of ['fw-trace-sampled', 'fw-trace-state']) {
    const control = document.getElementById(id);
    if (control) control.disabled = !send;
  }
  const preview = document.getElementById('fw-trace-preview');
  if (preview) preview.innerHTML = traceContextPreviewHtml(fw);
}

// The trace context's settings; true when handled. Only what differs from the
// default is kept, so a framework left alone has no traceContext. A tracestate
// the server would refuse is not stored.
function changeTraceContext(action, el) {
  if (!['fw-trace-send', 'fw-trace-sampled', 'fw-trace-state'].includes(action)) return false;
  const fw = wizData.framework;
  const settings = { ...fw.traceContext };
  if (action === 'fw-trace-state') {
    const typed = el.value.trim();
    const problem = OscarTraceContext.tracestateTemplateProblem(typed);
    if (problem) {
      oscarToast(`The tracestate is not saved: ${problem}`, 'error');
      refreshTraceContextPanel({ ...fw, traceContext: { ...settings, tracestate: typed } });
      return true;
    }
    if (typed) settings.tracestate = typed;
    else delete settings.tracestate;
  } else {
    const key = action === 'fw-trace-send' ? 'send' : 'sampled';
    if (el.checked) delete settings[key];
    else settings[key] = false;
  }
  if (Object.keys(settings).length > 0) fw.traceContext = settings;
  else delete fw.traceContext;
  refreshTraceContextPanel(fw);
  saveFrameworkDebounced();
  return true;
}

// The preview follows the tracestate as it is typed; nothing is stored.
function inputTraceState(action, el) {
  if (action !== 'fw-trace-state') return false;
  const fw = wizData.framework;
  refreshTraceContextPanel({ ...fw, traceContext: { ...fw.traceContext, tracestate: el.value } });
  return true;
}

function clickFwList(action, el) {
  const list = fwListOf(action, 'add') || fwListOf(action, 'remove');
  if (!list) return false;
  const { key, fields } = FW_LISTS[list];
  const fw = wizData.framework;
  const items = Array.isArray(fw[key]) ? fw[key] : [];
  if (action.endsWith('-add')) {
    items.push(Object.fromEntries(fields.map(([f]) => [f, ''])));
  } else {
    const i = Number.parseInt(el.dataset.index, 10);
    if (!Number.isInteger(i) || i < 0 || i >= items.length) return true;
    items.splice(i, 1);
  }
  fw[key] = items;
  saveFrameworkDebounced();
  renderWizardStep1InSection();
  return true;
}

function changeFwList(action, el) {
  const list = fwListOf(action, 'field');
  if (!list) return false;
  const { key, fields } = FW_LISTS[list];
  const items = wizData.framework[key];
  const i = Number.parseInt(el.dataset.index, 10);
  const field = el.dataset.field;
  if (!Array.isArray(items) || !Number.isInteger(i) || !items[i] || !fields.some(([f]) => f === field)) return true;
  items[i][field] = el.value.trim();
  saveFrameworkDebounced();
  return true;
}

function setPaxField(pIdx, paxIdx, field, value) {
  if (pIdx < 0) return;
  const paxList = state.passengersList[pIdx];
  if (!paxList?.passengers?.[paxIdx]) return;
  // null (from e.g. gender 'None') → delete the property so the data file
  // JSON omits the field entirely rather than carrying an explicit `null`.
  // Matches library-bruno's `!= null` request-builder guards.
  if (value === null) {
    delete paxList.passengers[paxIdx][field];
  } else {
    paxList.passengers[paxIdx][field] = value;
  }
  markDirty();
  // Family sync: editing a family member's lastName propagates to siblings
  // in the same group. "Family" in this model is just a number stamped on
  // each passenger; members with equal familyGroup share one last name.
  if (field === 'lastName') {
    const src = paxList.passengers[paxIdx];
    if (Number.isInteger(src.familyGroup)) {
      paxList.passengers.forEach((sib, si) => {
        if (si === paxIdx || !sib) return;
        if (sib.familyGroup === src.familyGroup && sib.lastName !== value) {
          sib.lastName = value;
          // Live-update the sibling's visible display and any open edit panel input
          const disp = document.querySelector('[data-pax-display="' + pIdx + '-' + si + '"]');
          if (disp) disp.textContent = (sib.firstName || '') + ' ' + (sib.lastName || '');
          const lnInput = document.querySelector(
            'input[data-action="set-pax-text"][data-pidx="' + pIdx + '"][data-pi="' + si + '"][data-field="lastName"]'
          );
          if (lnInput) lnInput.value = value;
        }
      });
    }
  }
  // If any scenario's purchaser is linked to this passenger and the edited
  // field is one of the four mirrored ones, propagate immediately so the
  // stored purchaser never drifts out of sync with the source passenger.
  if (field === 'firstName' || field === 'lastName' || field === 'email' || field === 'phoneNumber') {
    syncPurchaserFromPassenger(paxList, paxList.passengers[paxIdx]);
  }
}

function setPurchaserField(prIdx, field, value) {
  if (prIdx < 0 || !state.purchaserList[prIdx]) return;
  if (!state.purchaserList[prIdx].purchaser) state.purchaserList[prIdx].purchaser = [{}];
  if (!state.purchaserList[prIdx].purchaser[0]) state.purchaserList[prIdx].purchaser[0] = {};
  state.purchaserList[prIdx].purchaser[0][field] = value;
  markDirty();
}

function setOfferField(scIdx, field, value) {
  if (scIdx < 0 || !state.scenarios[scIdx]) return;
  if (!state.scenarios[scIdx].offerSearchCriteria)
    state.scenarios[scIdx].offerSearchCriteria = {};
  // Store null instead of empty string — empty means "don't send this field"
  if (value === '' || value === undefined) {
    delete state.scenarios[scIdx].offerSearchCriteria[field];
  } else {
    state.scenarios[scIdx].offerSearchCriteria[field] = value;
  }
  markDirty();
}

function toggleOfferArray(scIdx, field, value, checked, labelEl) {
  if (scIdx < 0 || !state.scenarios[scIdx]) return;
  if (!state.scenarios[scIdx].offerSearchCriteria)
    state.scenarios[scIdx].offerSearchCriteria = {};
  const crit = state.scenarios[scIdx].offerSearchCriteria;
  if (!crit[field]) crit[field] = [];
  if (checked && !crit[field].includes(value)) crit[field].push(value);
  else if (!checked) crit[field] = crit[field].filter(v => v !== value);
  labelEl.parentElement.classList.toggle('checked', checked);
  markDirty();
}

function setFulfillField(fIdx, field, value) {
  if (fIdx < 0) return;
  if (!state.requestedFulfillmentOptionsList[fIdx].requestedFulfillmentOptions[0])
    state.requestedFulfillmentOptionsList[fIdx].requestedFulfillmentOptions[0] = {};
  state.requestedFulfillmentOptionsList[fIdx].requestedFulfillmentOptions[0][field] = value;
  markDirty();
}

// ── Messages ─────────────────────────────────────────────────────────────────
// Actions started from a click, a change or a timer are not awaited by anything.
// Most of them report their own failures; this is the net under the ones that do
// not, so that an error is shown instead of being lost as an unhandled rejection.
function reportActionError(e) {
  console.error('Test Config: an action failed', e);
  oscarToast(String(e?.message || e), 'error');   // the toast adds its own icon
}

function showMsg(text, isOk) {
  const el = document.getElementById('msg');
  el.textContent = text;
  el.className = 'msg ' + (isOk ? 'msg-ok' : 'msg-err');
  el.style.display = 'block';
  setTimeout(() => { el.style.display = 'none'; }, 5000);
}

// ── Save & Apply ──────────────────────────────────────────────────────────────
function hidePanels() {
  document.getElementById('download-choice').style.display = 'none';
  document.getElementById('config-import').style.display = 'none';
  document.getElementById('save-confirm').style.display = 'none';
  document.getElementById('save-error').style.display = 'none';
  document.getElementById('upload-error').style.display = 'none';
}

function showSaveError(detail) {
  hidePanels();
  document.getElementById('se-detail').textContent = detail;
  document.getElementById('save-error').style.display = 'block';
  document.getElementById('save-error').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function showSaveConfirm(data) {
  hidePanels();
  document.getElementById('sc-torun-count').textContent = data.to_run_count;
  document.getElementById('sc-torun-list').innerHTML = (data.to_run || [])
    .map(code => `<li>${esc(code)}</li>`).join('');
  // v1.11.7 — parseServerTs (nav.js) normalises SQLite's TZ-less UTC strings.
  document.getElementById('sc-saved-at').textContent = parseServerTs(data.saved_at).toLocaleString();
  document.getElementById('sc-hash').textContent = (data.hash || '').slice(0, 16) + '…';
  // v1.11.197 — edits a tester made to read-only (shared or company) scenarios
  // are not kept by the server; say so rather than let them silently revert.
  const box = document.getElementById('save-confirm');
  let note = document.getElementById('sc-readonly-note');
  if (!note) {
    note = document.createElement('p');
    note.id = 'sc-readonly-note';
    note.style.cssText = 'margin:8px 0 0;padding:8px 10px;border-radius:6px;background:#fff3e0;border:1px solid #ffcc80;color:#e65100;font-size:12px';
    box.appendChild(note);
  }
  const ignored = Array.isArray(data.read_only_ignored) ? data.read_only_ignored : [];
  const renamed = Array.isArray(data.renamed) ? data.renamed : [];
  const lines = [];
  if (ignored.length) lines.push(`Not changed — read-only for testers: ${ignored.join(', ')}. Duplicate a scenario to get your own editable copy.`);
  if (renamed.length) {
    const pairs = renamed.map(r => `${r.from} → ${r.to}`).join(', ');
    lines.push(`Saved under a new code, because the code was already used by another scenario: ${pairs}.`);
  }
  if (data.run_list_saved === false) lines.push('Your scenarios were saved, but your run list could not be — tick your scenarios again and save.');
  note.textContent = lines.join(' ');
  note.style.display = lines.length ? '' : 'none';
  box.style.display = 'block';
  box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

async function saveDatafile() {
  // #725: with no data file loaded there is nothing to save. The page used to
  // send "null", which the server refused with a bare 500.
  if (!state || typeof state !== 'object') {
    showSaveError('Nothing to save: no data file is loaded yet. Add or copy a scenario first.');
    return;
  }
  setSaveBtnState(true, '💾 Saving…');
  hidePanels();
  try {
    // Auto-increment version on shared scenarios when test_manager saves
    if (isTestManager && state && state.scenarios) {
      state.scenarios.forEach(sc => {
        if (sc.shared) {
          sc.version = incrementVersion(sc.version || '1.0');
        }
      });
    }

    // 1. Send the updated datafile to the server
    const res = await fetch('/v1/company/datafile/json', {
      method: 'PUT',
      headers: datafileSaveHeaders(datafileLoadedVersion),
      body: JSON.stringify(state)
    });
    if (res.status === 401) { logout(); return; }

    let data;
    try { data = await res.json(); } catch(_) { data = {}; }

    if (res.status === 412) {
      showSaveError(staleSaveMessage(data.detail));
      return;
    }
    if (!res.ok) {
      showSaveError(`Server responded with ${res.status}: ${data.detail || data.title || 'Unknown error'}. Your changes were NOT saved.`);
      return;
    }

    // 2. Verify: re-read the file from the server to confirm it matches
    const verifyRes = await fetch('/v1/company/datafile', {});
    if (!verifyRes.ok) {
      showSaveError(`Save appeared to succeed but verification read failed (${verifyRes.status}). Please reload the page to check.`);
      return;
    }
    const verified = await verifyRes.json();

    // Check the stored run list matches what the server says it stored
    // (data.to_run). v1.11.197: compare with the server's answer, not with what
    // the editor sent — a tester's save is merged, so the server may normalise
    // the list (duplicate codes from Select All, a new scenario renamed because
    // its code was taken), and comparing with what was sent raised a false
    // "Mismatch" on a save that had in fact succeeded.
    // Explicit string compare silences Sonar S2871 (missing compare fn);
    // semantically identical to the default sort for this string-array equality check.
    const byCode = (a, b) => String(a).localeCompare(String(b));
    const storedCodes   = JSON.stringify([...(data.to_run || [])].sort(byCode));
    const receivedCodes = JSON.stringify([...(verified.scenariosToRun || [])].sort(byCode));
    if (storedCodes !== receivedCodes) {
      showSaveError(
        `Mismatch after save! The server stored ${(data.to_run || []).length} scenario(s) to run, ` +
        `but reads back ${(verified.scenariosToRun || []).length}. ` +
        `Please reload and try again.`
      );
      return;
    }

    // 3. All good — update in-memory state from server response and show confirmation
    state = verified;
    dirty = false;
    setSaveBtnState(true, '💾 Save & Apply');

    showSaveConfirm(data);

    // Refresh sections to reflect saved state
    await refreshAllSections();

  } catch(e) {
    showSaveError(`Network error: ${e.message}. Check that the OSCAR server is running.`);
  } finally {
    // Re-enable both save buttons; dirty-flag-derived text is set separately
    // by setSaveBtnState(true, '💾 Save & Apply') in the success path, or
    // left as '💾 Save & Apply *' on error (dirty still true).
    setSaveBtnState(!dirty, dirty ? '💾 Save & Apply *' : '💾 Save & Apply');
  }
}

// ── Download JSON (#549) ──────────────────────────────────────────────────────
// The server's file, not this page's working copy: for a Test Manager the
// stored file byte for byte, which uploads back unchanged; for a tester their
// personal view, marked so that the upload refuses it. The server names it
// (company, date, and "personal-view" for a tester). Fetched rather than
// linked, so that it follows the provider selected in this tab (#540).
function downloadFileName(contentDisposition, fallback) {
  const m = /filename="([\w.-]+)"/.exec(contentDisposition || '');
  return m ? m[1] : fallback;
}

function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a   = document.createElement('a');
  a.href     = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

// #810: a Test Manager chooses between the data file and a full
// configuration (data file, Test Framework and Test Data). A tester gets the
// data file view as before.
async function downloadJson() {
  if (isTester) { await downloadScenarios(); return; }
  hidePanels();
  document.getElementById('btn-download-scenarios').disabled = !state;
  const panel = document.getElementById('download-choice');
  panel.style.display = 'block';
  panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

// Fetches a download and saves it; false when it failed (the reason shown).
async function fetchDownload(url, fallbackName) {
  let res;
  try {
    res = await fetch(url);
  } catch (e) {
    showMsg(`Download failed: the server could not be reached (${e.message}).`, false);
    return false;
  }
  if (res.status === 401) { logout(); return false; }
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    const why = data.detail || `the server answered ${res.status}`;
    showMsg(`Download failed: ${why}`, false);
    return false;
  }
  saveBlob(await res.blob(), downloadFileName(res.headers.get('Content-Disposition'), fallbackName));
  return true;
}

async function downloadConfiguration() {
  hidePanels();
  if (!await fetchDownload('/v1/company/configuration/download', 'configuration.json')) return;
  showMsg(dirty
    ? '⬇ Downloaded the full configuration as stored on the server. The edits not yet saved on this page are not in it.'
    : '⬇ Downloaded the full configuration: scenarios, Test Framework and Test Data. Upload it in another company or provider to choose what to take.', true);
}

async function downloadScenarios() {
  hidePanels();
  if (!await fetchDownload('/v1/company/datafile/download', 'datafile.json')) return;
  if (isTester) {
    showMsg('⬇ Downloaded your personal view of the data file: your scenarios, the shared ones and your run list. It cannot be uploaded as the company data file.', true);
  } else if (dirty) {
    showMsg('⬇ Downloaded the data file as stored on the server. The edits not yet saved on this page are not in it.', true);
  }
}

// This page's working copy, edits not yet saved included: a copy to keep when a
// save was refused (staleSaveMessage). It is not the stored file and carries
// what the page adds, so it is marked and the upload refuses it.
function downloadUnsavedEdits() {
  if (!state) return;
  const marked = {
    __oscarUnsavedEdits: {
      note: 'A copy of the Test Config page with edits that were not saved. It is not the stored data file and cannot be uploaded as it.',
      exported_by: user.email,
      exported_at: new Date().toISOString(),
    },
    ...state,
  };
  const slug = wizProfile?.slug || 'company';
  const blob = new Blob([JSON.stringify(marked, null, 4)], { type: 'application/json' });
  saveBlob(blob, `${slug}-datafile-unsaved-edits-${new Date().toISOString().slice(0, 10)}.json`);
}

// ── Warn on unsaved changes ───────────────────────────────────────────────────
window.addEventListener('beforeunload', e => {
  if (dirty) { e.preventDefault(); e.returnValue = ''; }
});

// ─────────────────────────────────────────────────────────────────────────────
// ── Scenario Creation Wizard ──────────────────────────────────────────────────
// ─────────────────────────────────────────────────────────────────────────────

let wizStep = 1;

/**
 * @type {{ framework: object|null, resources: object[] }} wizData
 * Aggregated data loaded at wizard start (step 1).
 *   framework – the company's test-framework configuration row (null if unset).
 *   resources – array of test-resource rows (vendor tags, connection params, …).
 * Populated by loadWizardData() and treated as read-only during subsequent steps.
 */
let wizData = { framework: null, resources: [] };
let wizOrigin = 'nofile'; // 'nofile' | 'mainContent'

/**
 * @type {{ slug: string, company_name: string, email: string, [key: string]: any }} wizProfile
 * Company profile fetched from GET /v1/company at wizard start.
 * Used to pre-fill scenario defaults and validate vendor/project tags.
 */
let wizProfile = {};

/**
 * @type {object} wizScenario
 * Mutable working copy of the scenario being assembled in wizard step 3.
 * Mirrors the Scenario shape in the datafile schema. Fields are populated
 * incrementally as the user completes each wizard sub-step. Committed to
 * state.scenarios[] when the user confirms in the final step.
 */
let wizScenario = {};

const WIZ_IROPS_MANDATORY = [
  'CONNECTION_BROKEN','SALES_STAFF_ERROR','STRIKE','TECHNICAL_FAILURE'
];
const WIZ_IROPS_OPTIONAL = [
  'DISRUPTION','PAYMENT_FAILURE','DELAY_COMPENSATION','DEATH',
  'INABILITY_TO_TRAVEL','JOURNEY_OBSOLETE','CERTIFIED_MEDICAL_CONDITION',
  'EQUIPMENT_FAILURE','PRM_SUPPORT_UNAVAILABLE','STOP_NOT_SERVED',
  'TICKET_NOT_USED','EXTERNAL_COMPENSATION'
];
const WIZ_RAIL_SUBMODES   = ['HIGH_SPEED_TRAIN','INTERCITY','REGIONAL','INTERREGIONAL','NIGHT_TRAIN','URBAN','MOTOR_RAIL'];
const WIZ_PT_SUBMODES     = ['TRAM','UNDERGROUND','BUS'];
const WIZ_SHARED_SUBMODES = ['SHARED_TAXI','TAXI','ON_DEMAND_SERVICE'];
const WIZ_TICKET_TYPES    = [
  {value:'IRT',                      label:'IRT (Integrated Reservation)'},
  {value:'NRT_NO_RESERVATION',       label:'NRT (No Reservation)'},
  {value:'NRT_OPTIONAL_RESERVATION', label:'NRT (Optional Reservation)'},
  {value:'NIGHT_TRAIN',              label:'Night Train'},
  {value:'TOURISTIC',                label:'Touristic Train'}
];
const WIZ_SERVICE_CLASSES = ['BEST','HIGH','STANDARD','BASIC','ANY_CLASS'];
const WIZ_ACCOMMODATIONS  = ['SEAT','COUCHETTE','BERTH','VEHICLE'];
// OSDM AncillaryType example values. AncillaryType is an x-extensible-enum —
// the spec states the listed values are examples, so custom values (e.g. BIKE)
// are valid. These seed the editable ancillary catalog at the Test Framework
// level (issue #130); train resources then pick from framework.ancillaries
// (standard + custom), not from a fixed constant.
const OSDM_ANCILLARY_TYPES = ['PAYMENT_VOUCHER','PRODUCT_ACCESS','MERCHANDISE_PRODUCT','LUGGAGE','LUGGAGE_TRANSFER','ON_BOARD_SERVICE','STATION_SERVICE','FOOD_ON_BOARD','DRINKS_ON_BOARD','WIFI','PARKING'];
const WIZ_PAX_TYPES       = [
  'ADULT','CHILD','YOUTH','SENIOR','YOUNG_CHILD','FAMILY_CHILD',
  'PRM','ACCOMP_PRM','WHEELCHAIR','DOG','PET','BICYCLE',
  'LUGGAGE','PRAM','CAR','MOTORCYCLE','TRAILER'
];
// Human PAX types — the ones that need an age range for dynamic birth-date generation
const WIZ_HUMAN_PAX_TYPES = ['ADULT','CHILD','YOUTH','SENIOR','YOUNG_CHILD','FAMILY_CHILD','PRM','ACCOMP_PRM'];
const WIZ_PAX_DEFAULT_AGES = {
  ADULT:        { min: 26, max: 99 },
  CHILD:        { min: 4,  max: 15 },
  YOUTH:        { min: 12, max: 25 },
  SENIOR:       { min: 60, max: 99 },
  YOUNG_CHILD:  { min: 0,  max: 3  },
  FAMILY_CHILD: { min: 4,  max: 15 },
  PRM:          { min: 18, max: 99 },
  ACCOMP_PRM:   { min: 18, max: 99 }
};
// Offer search criteria. #433: source the OSDM-spec lists from the canonical
// ENUMS block (single source of truth) instead of separate copies that had
// drifted to non-OSDM values — WIZ_TRAVEL_CLASSES had THIRD/BUSINESS (OSDM is
// FIRST/SECOND/ANY_CLASS) and WIZ_OFFER_MODES had COMBINATION (OSDM is
// INDIVIDUAL/COLLECTIVE), so the framework editor offered invalid values and
// hid valid ones.
const WIZ_OFFER_PARTS    = ['RESERVATION','ADMISSION','ANCILLARY'];
const WIZ_TRAVEL_CLASSES = ENUMS.travelClass;
const WIZ_FLEXIBILITIES  = ['FULL_FLEXIBLE','SEMI_FLEXIBLE','NON_FLEXIBLE'];
const WIZ_OFFER_MODES    = ENUMS.offerMode;
// Fulfillment — likewise sourced from ENUMS. The old lists were stale: media
// had bogus AZTEC_CODE/QR_CODE/NFC and was missing UIC_PDF/ALLOCATOR_APP/RCCST/
// RCT2/TICKETLESS; types had bogus PAPER_TICKET and was missing CIT_PAPER/
// PASS_CHIP/PASS_REFERENCE — so e.g. SBB's TICKETLESS could not be declared.
const WIZ_FULFIL_MEDIA   = ENUMS.fulfillmentMedia;
const WIZ_FULFIL_TYPES   = ENUMS.fulfillmentType;
// Days of week for a train set's timetable services (#136). Stored per service;
// empty = runs every day. Informational today (the offer request still targets a
// specific %TRIP_DATE%), but documents the route's weekly pattern.
const WIZ_DAYS = [
  { value: 'MON', label: 'Mon' }, { value: 'TUE', label: 'Tue' }, { value: 'WED', label: 'Wed' },
  { value: 'THU', label: 'Thu' }, { value: 'FRI', label: 'Fri' }, { value: 'SAT', label: 'Sat' },
  { value: 'SUN', label: 'Sun' }
];
const WIZ_PAX_ABBREV = {
  ADULT:'ADT', CHILD:'CHD', YOUTH:'YTH', SENIOR:'SEN',
  YOUNG_CHILD:'YCH', FAMILY_CHILD:'FCH', PRM:'PRM',
  ACCOMP_PRM:'APR', WHEELCHAIR:'WCH', DOG:'DOG',
  PET:'PET', BICYCLE:'BIC', LUGGAGE:'LUG', PRAM:'PRD',
  CAR:'CAR', MOTORCYCLE:'MOT', TRAILER:'TRL'
};
// Gendered first-name pools. Used (a) to auto-rename when the user flips a
// passenger's gender, (b) to generate sensible names during scenario creation.
// Neutral pool covers OTHER / UNSPECIFIED / X.
const WIZ_FIRST_NAMES_MALE = [
  'Jean','Thomas','Nicolas','Pierre','Paul','Marc','Robert','Hans','Carlos',
  'Luca','Diego','Felix','Liam','Noah','Max','Oliver','Marco','Peter','Stefan','Jan'
];
const WIZ_FIRST_NAMES_FEMALE = [
  'Marie','Sophie','Emma','Laura','Anna','Clara','Julie','Alice','Ingrid',
  'Maria','Lucia','Nora','Ines','Lara','Eva','Chloe','Greta','Elena','Sara','Petra'
];
const WIZ_FIRST_NAMES_ANY = [
  'Alex','Sam','Jordan','Morgan','Noa','Robin','Casey','Taylor','Charlie',
  'Sacha','Dana','Eli','Jamie','Kim','Kai','River','Sidney','Quinn','Reese','Rowan'
];
// Union kept for backward compatibility AND for detecting auto-generated names
// in the rename-on-gender-change hook. If the current firstName is in this
// union we treat it as auto-generated and may replace it; otherwise we assume
// the user typed something intentional and leave it alone.
const WIZ_RANDOM_FIRST_NAMES = [
  ...WIZ_FIRST_NAMES_MALE, ...WIZ_FIRST_NAMES_FEMALE, ...WIZ_FIRST_NAMES_ANY
];
const WIZ_RANDOM_LAST_NAMES = ['Dupont','Martin','Bernard','Dubois','Moreau','Laurent','Simon','Michel',
  'Garcia','Muller','Schmidt','Fischer','Wagner','Klein','Rossi','Bianchi','Novak','Szabo','Jensen','Lund'];
const WIZ_RANDOM_NAMES = WIZ_RANDOM_FIRST_NAMES; // backward compat

function pickFirstNameForGender(gender) {
  if (gender === 'MALE')   return randomPick(WIZ_FIRST_NAMES_MALE);
  if (gender === 'FEMALE') return randomPick(WIZ_FIRST_NAMES_FEMALE);
  // OTHER / UNSPECIFIED / X / anything else → neutral pool
  return randomPick(WIZ_FIRST_NAMES_ANY);
}
function isAutoGeneratedFirstName(name) {
  return !!name && WIZ_RANDOM_FIRST_NAMES.includes(name);
}
// Map framework pax category → OSDM API passenger type
// Human categories all map to PERSON; age is inferred from dateOfBirth by the API
const WIZ_PAX_TO_OSDM_TYPE = {
  ADULT:'PERSON', CHILD:'PERSON', YOUTH:'PERSON', SENIOR:'PERSON',
  YOUNG_CHILD:'PERSON', FAMILY_CHILD:'FAMILY_CHILD', PRM:'PRM',
  ACCOMP_PRM:'PERSON', WHEELCHAIR:'WHEELCHAIR',
  DOG:'DOG', PET:'PET', BICYCLE:'BICYCLE', LUGGAGE:'LUGGAGE',
  PRAM:'PRAM', CAR:'CAR', MOTORCYCLE:'MOTORCYCLE', TRAILER:'TRAILER'
};

function emptyFramework() {
  return {
    osdmVersion:   '3.4',
    distributionModes: ['PRODUCT'],   // #936
    concurrentSessionLimit: 1,
    salesFlows:    ['SALE'],
    iropsCodes:    { refund: [...WIZ_IROPS_MANDATORY], exchange: [...WIZ_IROPS_MANDATORY] },
    rail:          { enabled: true,  subModes: ['HIGH_SPEED_TRAIN','INTERCITY'], ticketTypes: ['IRT','NRT_NO_RESERVATION'] },
    pt:            { enabled: false, subModes: [] },
    shared:        { enabled: false, subModes: [] },
    offerCriteria: {
      serviceClasses:      ['STANDARD'],
      requestedOfferParts: ['RESERVATION','ADMISSION'],
      travelClasses:       ['SECOND'],
      flexibilities:       ['FULL_FLEXIBLE','SEMI_FLEXIBLE','NON_FLEXIBLE'],
      offerMode:           'INDIVIDUAL',
      currency:            'EUR',
      requiresPlaceSelection: false
    },
    // Optional-feature capability (issue #107): does the system offer a graphical
    // seat map, and via which mode(s)? seatMap=false / supportedModes=[] means
    // place selection is not exercised. Authorises the per-scenario opt-in.
    placeSelection: { seatMap: false, supportedModes: [] },
    fulfillment:    { media: ['PDF_A4'], types: ['ETICKET'] },
    serviceClasses:['STANDARD','HIGH'],
    accommodations:['SEAT'],
    ancillaries:   [...OSDM_ANCILLARY_TYPES],
    passengerTypes:['ADULT','CHILD'],
    passengerAgeRanges: {
      ADULT: { min: 26, max: 99 },
      CHILD: { min: 4,  max: 15 }
    }
  };
}

// launchWizard is no longer used — replaced by section-based navigation
// Kept as stub for any residual references
async function launchWizard(startStep) {
  if (startStep === 1) { renderWizardStep1InSection(); toggleSection('framework'); }
  else if (startStep === 2) { renderWizardStep2InSection(); toggleSection('data'); }
  else if (startStep === 3) { openScenarioCreator(); }
}

// renderWizardStep is no longer used — each section renders independently
function renderWizardStep() {
  if (wizStep === 1)      renderWizardStep1();
  else if (wizStep === 2) renderWizardStep2();
  else                    renderWizardStep3();
}

// ── Step 1: Test Framework ────────────────────────────────────────────────────
function renderWizardStep1() {
  // Ensure every expected property exists — guards against partially-saved or
  // legacy double-nested framework objects that survived with missing keys.
  const def = emptyFramework();
  const fw  = wizData.framework || def;
  if (!fw.osdmVersion) fw.osdmVersion = def.osdmVersion;
  if (typeof fw.concurrentSessionLimit !== 'number') fw.concurrentSessionLimit = 1;
  if (!Array.isArray(fw.salesFlows))    fw.salesFlows    = def.salesFlows;
  if (!fw.iropsCodes)                   fw.iropsCodes    = def.iropsCodes;
  if (!fw.iropsCodes.refund)            fw.iropsCodes.refund   = [...WIZ_IROPS_MANDATORY];
  if (!fw.iropsCodes.exchange)          fw.iropsCodes.exchange = [...WIZ_IROPS_MANDATORY];
  if (!fw.rail   || typeof fw.rail   !== 'object') fw.rail   = def.rail;
  if (!fw.pt     || typeof fw.pt     !== 'object') fw.pt     = def.pt;
  if (!fw.shared || typeof fw.shared !== 'object') fw.shared = def.shared;
  if (!Array.isArray(fw.rail.subModes))    fw.rail.subModes    = def.rail.subModes;
  if (!Array.isArray(fw.rail.ticketTypes)) fw.rail.ticketTypes = def.rail.ticketTypes;
  if (!Array.isArray(fw.pt.subModes))      fw.pt.subModes      = [];
  if (!Array.isArray(fw.shared.subModes))  fw.shared.subModes  = [];
  if (!Array.isArray(fw.serviceClasses))  fw.serviceClasses  = def.serviceClasses;
  if (!Array.isArray(fw.accommodations))  fw.accommodations  = def.accommodations;
  if (!Array.isArray(fw.ancillaries))     fw.ancillaries     = def.ancillaries;
  if (!Array.isArray(fw.passengerTypes))  fw.passengerTypes  = def.passengerTypes;
  if (!fw.passengerAgeRanges || typeof fw.passengerAgeRanges !== 'object') fw.passengerAgeRanges = {};
  // Offer criteria
  if (!fw.offerCriteria || typeof fw.offerCriteria !== 'object') fw.offerCriteria = def.offerCriteria;
  if (!Array.isArray(fw.offerCriteria.serviceClasses))      fw.offerCriteria.serviceClasses      = def.offerCriteria.serviceClasses;
  if (!Array.isArray(fw.offerCriteria.requestedOfferParts)) fw.offerCriteria.requestedOfferParts = def.offerCriteria.requestedOfferParts;
  if (!Array.isArray(fw.offerCriteria.travelClasses))       fw.offerCriteria.travelClasses       = def.offerCriteria.travelClasses;
  if (!Array.isArray(fw.offerCriteria.flexibilities))       fw.offerCriteria.flexibilities       = def.offerCriteria.flexibilities;
  if (!fw.offerCriteria.offerMode)   fw.offerCriteria.offerMode  = def.offerCriteria.offerMode;
  if (!fw.offerCriteria.currency)    fw.offerCriteria.currency   = def.offerCriteria.currency;
  if (fw.offerCriteria.requiresPlaceSelection == null) fw.offerCriteria.requiresPlaceSelection = false;
  // Place-selection capability (issue #107)
  if (!fw.placeSelection || typeof fw.placeSelection !== 'object') fw.placeSelection = { seatMap: false, supportedModes: [] };
  if (typeof fw.placeSelection.seatMap !== 'boolean') fw.placeSelection.seatMap = false;
  if (!Array.isArray(fw.placeSelection.supportedModes)) fw.placeSelection.supportedModes = [];
  // Fulfillment
  if (!fw.fulfillment || typeof fw.fulfillment !== 'object') fw.fulfillment = def.fulfillment;
  if (!Array.isArray(fw.fulfillment.media)) fw.fulfillment.media = def.fulfillment.media;
  if (!Array.isArray(fw.fulfillment.types)) fw.fulfillment.types = def.fulfillment.types;
  wizData.framework = fw; // write back the normalised object

  try {

  // Build IROPS panel HTML for one flow type
  function iropsPanelHtml(type) {
    const key   = type.toLowerCase(); // 'refund' | 'exchange'
    const codes = fw.iropsCodes?.[key] ? fw.iropsCodes[key] : [...WIZ_IROPS_MANDATORY];
    return `
    <div class="irops-panel${fw.salesFlows.includes(type+'_IROPS')?' open':''}" id="irops-${type}">
      <div class="irops-panel-title">⚡ IROPS Reason Codes — ${type[0]+type.slice(1).toLowerCase()}</div>
      <div style="margin-bottom:6px;font-size:11px;color:#f57f17">Mandatory (always included):</div>
      <div class="pill-group">
        ${WIZ_IROPS_MANDATORY.map(c=>`<div class="pill mandatory">✓ ${esc(c.replaceAll('_',' '))}</div>`).join('')}
      </div>
      <div style="margin:10px 0 6px;font-size:11px;color:#78909c">Optional (tick if your system supports it):</div>
      <div class="pill-group">
        ${WIZ_IROPS_OPTIONAL.map(c=>`
          <div class="pill${codes.includes(c)?' selected':''}" data-action="fw-toggle-irops" data-type="${key}" data-code="${esc(c)}">
            ${esc(c.replaceAll('_',' '))}
          </div>`).join('')}
      </div>
    </div>`;
  }

  // Build after-sales options row (Full / Partial / IROPS)
  function afterSalesRow(prefix, emoji, label) {
    const opts = [
      {v:`${prefix}_FULL`,    icon:'💯', lbl:'Full',    desc: prefix==='REFUND'?'100% reimbursement':'Full rebooking'},
      {v:`${prefix}_PARTIAL`, icon:'✂️', lbl:'Partial', desc: prefix==='REFUND'?'Partial amount':'Partial change'},
      {v:`${prefix}_IROPS`,   icon:'⚡', lbl:'IROPS',   desc:'Irregular operations'}
    ];
    return `
    <div class="aftersales-row">
      <div class="aftersales-row-title">${emoji} ${label}</div>
      <div class="aftersales-options">
        ${opts.map(o=>`
        <div class="aftersales-opt${fw.salesFlows.includes(o.v)?' selected':''}" id="aopt-${o.v}" data-action="fw-toggle-aftersales" data-val="${o.v}">
          <div class="aftersales-opt-icon">${o.icon}</div>
          <div class="aftersales-opt-label">${o.lbl}</div>
          <div class="aftersales-opt-desc">${o.desc}</div>
        </div>`).join('')}
      </div>
      ${iropsPanelHtml(prefix)}
      ${prefix === 'REFUND' ? partialScopePanelHtml(fw) : ''}
    </div>`;
  }

  const customAncillaryPills = (fw.ancillaries||[]).filter(a => !OSDM_ANCILLARY_TYPES.includes(a))
    .map(a => `<div class="pill selected" data-action="fw-remove-ancillary" data-val="${esc(a)}" title="Click to remove">${esc(a)} ✕</div>`).join('');
  document.getElementById('wizard-body').innerHTML = `
  <p style="color:#546e7a;font-size:13px;line-height:1.6;margin-bottom:4px">
    Define the functional scope of your OSDM certification. These settings describe what
    your system under test supports and will be used to generate relevant test scenarios.
  </p>

  <!-- ⓪ OSDM Version -->
  <div class="fw-section">
    <div class="fw-section-head open" data-action="fw-toggle">📌 OSDM Version<span class="fw-toggle-icon">▶</span></div>
    <div class="fw-section-body open">
      <div class="param-field" style="max-width:220px">
        <label class="param-label">OSDM Specification version <span class="param-hint">e.g. 3.4</span></label>
        <input class="param-input" value="${esc(fw.osdmVersion||'3.4')}" placeholder="3.4"
          data-action="wiz-osdm-version" style="max-width:120px">
      </div>
    </div>
  </div>
${distributionPanelHtml(fw)}
${directBookingPanelHtml(fw)}

  <!-- Concurrent Session Limit -->
  <div class="fw-section">
    <div class="fw-section-head" data-action="fw-toggle">⚡ Concurrent Session Limit<span class="fw-toggle-icon">▶</span></div>
    <div class="fw-section-body">
      <div style="padding:12px 14px">
        <div class="param-field" style="max-width:280px">
          <label class="param-label">Max concurrent scenarios per company <span class="param-hint">(optional) — applies across all users</span></label>
          <input class="param-input" type="number" min="1" max="10" value="${esc(fw.concurrentSessionLimit || 1)}"
            data-action="fw-concurrent-limit" style="width:80px">
          <div style="font-size:11px;color:#90a4ae;margin-top:4px">How many scenarios run simultaneously. Default: 1. Set higher to run multiple scenarios in parallel.</div>
        </div>
      </div>
    </div>
  </div>
${traceContextPanelHtml(fw)}

  <!-- ① Sales Flows -->
  <div class="fw-section">
    <div class="fw-section-head open" data-action="fw-toggle">🛒 Sales Flows &amp; After-Sales Operations<span class="fw-toggle-icon">▶</span></div>
    <div class="fw-section-body open">
      <div style="margin-bottom:16px">
        <label style="display:flex;align-items:center;gap:8px;font-size:13px;font-weight:700;cursor:pointer">
          <input type="checkbox" ${fw.salesFlows.includes('SALE')?'checked':''} data-action="fw-toggle-flow" data-key="SALE" style="accent-color:#0090D4;width:16px;height:16px">
          🎫 Sale — search offer, book, fulfil
        </label>
      </div>
      ${afterSalesRow('REFUND',   '↩️', 'Refund — After-sales')}
      ${afterSalesRow('EXCHANGE', '🔄', 'Exchange — After-sales')}
      <div class="fw-subsection" style="margin-top:12px">
        <div class="fw-subsection-label" style="margin-bottom:8px">🔁 Return journeys — the models a return may be asked in (none ticked: no return scenario)</div>
        <div class="pill-group">
          ${FW_RETURN_MODELS.map(([v, t]) => `<div class="pill${(fw.returnModels||[]).includes(v)?' selected':''}" data-action="fw-return-model" data-val="${esc(v)}">${esc(t)}</div>`).join('')}
        </div>
        <div id="fw-return-version-note" style="color:#e65100;font-size:12px;margin-top:6px">${esc(returnModelVersionNote(fw))}</div>
      </div>
      ${offerRequestPanelHtml(fw)}
      ${offerSearchOptionsPanelHtml(fw)}
      ${tripSearchParametersHtml(fw)}
    </div>
  </div>

  <!-- ② Transport Modes -->
  <div class="fw-section">
    <div class="fw-section-head open" data-action="fw-toggle">🚆 Transport Modes &amp; Train Types<span class="fw-toggle-icon">▶</span></div>
    <div class="fw-section-body open">
      <!-- Rail -->
      <div style="margin-bottom:16px">
        <label style="display:flex;align-items:center;gap:8px;font-size:13px;font-weight:700;cursor:pointer;margin-bottom:8px">
          <input type="checkbox" id="mode-rail" ${fw.rail.enabled?'checked':''} data-action="fw-toggle-mode" data-mode="rail" style="accent-color:#0090D4;width:16px;height:16px">
          🚆 Rail
        </label>
        <div id="rail-detail" style="${fw.rail.enabled?'':'display:none'}">
          <div class="fw-subsection">
            <div class="fw-subsection-label">Sub-modes</div>
            <div class="pill-group">
              ${WIZ_RAIL_SUBMODES.map(m=>`<div class="pill${(fw.rail.subModes||[]).includes(m)?' selected':''}" data-action="fw-pill" data-mode="rail" data-group="subModes" data-val="${m}">${esc(m.replaceAll('_',' '))}</div>`).join('')}
            </div>
          </div>
          <div class="fw-subsection">
            <div class="fw-subsection-label">Ticket types</div>
            <div class="pill-group">
              ${WIZ_TICKET_TYPES.map(t=>`<div class="pill${(fw.rail.ticketTypes||[]).includes(t.value)?' selected':''}" data-action="fw-pill" data-mode="rail" data-group="ticketTypes" data-val="${t.value}" title="${t.label}">${t.label.split('—')[0].trim()}</div>`).join('')}
            </div>
          </div>
        </div>
      </div>
      <!-- Urban Transport -->
      <div style="margin-bottom:16px">
        <label style="display:flex;align-items:center;gap:8px;font-size:13px;font-weight:700;cursor:pointer;margin-bottom:8px">
          <input type="checkbox" id="mode-pt" ${fw.pt.enabled?'checked':''} data-action="fw-toggle-mode" data-mode="pt" style="accent-color:#0090D4;width:16px;height:16px">
          🚌 Urban Transport (Bus, Tram, Metro)
        </label>
        <div id="pt-detail" style="${fw.pt.enabled?'':'display:none'}">
          <div class="fw-subsection">
            <div class="fw-subsection-label">Sub-modes</div>
            <div class="pill-group">
              ${WIZ_PT_SUBMODES.map(m=>`<div class="pill${(fw.pt.subModes||[]).includes(m)?' selected':''}" data-action="fw-pill" data-mode="pt" data-group="subModes" data-val="${m}">${esc(m.replaceAll('_',' '))}</div>`).join('')}
            </div>
          </div>
        </div>
      </div>
      <!-- Shared Mobility -->
      <div>
        <label style="display:flex;align-items:center;gap:8px;font-size:13px;font-weight:700;cursor:pointer;margin-bottom:8px">
          <input type="checkbox" id="mode-shared" ${fw.shared.enabled?'checked':''} data-action="fw-toggle-mode" data-mode="shared" style="accent-color:#0090D4;width:16px;height:16px">
          🚖 Shared Mobility (Taxi, On-demand)
        </label>
        <div id="shared-detail" style="${fw.shared.enabled?'':'display:none'}">
          <div class="fw-subsection">
            <div class="fw-subsection-label">Sub-modes</div>
            <div class="pill-group">
              ${WIZ_SHARED_SUBMODES.map(m=>`<div class="pill${(fw.shared.subModes||[]).includes(m)?' selected':''}" data-action="fw-pill" data-mode="shared" data-group="subModes" data-val="${m}">${esc(m.replaceAll('_',' '))}</div>`).join('')}
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>

  <!-- ②-bis Seat selection capability (issue #107) -->
  <div class="fw-section">
    <div class="fw-section-head" data-action="fw-toggle">🪑 Seat Selection<span class="fw-toggle-icon">▶</span></div>
    <div class="fw-section-body">
      <div style="padding:12px 14px">
        <label style="display:flex;align-items:center;gap:8px;font-size:13px;font-weight:700;cursor:pointer;margin-bottom:6px">
          <input type="checkbox" id="ps-seatmap" ${fw.placeSelection.seatMap?'checked':''} data-action="fw-toggle-seatmap" style="accent-color:#0090D4;width:16px;height:16px">
          Does the system offer a graphical seat map?
        </label>
        <div style="font-size:11px;color:#90a4ae;margin-bottom:10px;line-height:1.5">
          Tick this if travellers can pick a specific seat. Then choose <strong>when</strong> it happens — a scenario can only use a mode you enable here.
        </div>
        <div id="place-selection-detail" style="${fw.placeSelection.seatMap?'':'display:none'}">
          <div class="fw-subsection">
            <div class="fw-subsection-label">Supported seat-selection modes</div>
            <div class="pill-group">
              ${PLACE_SELECTION_MODES.map(m=>`<div class="pill${(fw.placeSelection.supportedModes||[]).includes(m.key)?' selected':''}" data-action="fw-pill" data-mode="placeSelection" data-group="supportedModes" data-val="${esc(m.key)}" title="${esc(m.description)}">${m.icon} ${esc(m.label)}</div>`).join('')}
            </div>
            <div style="font-size:11px;color:#90a4ae;margin-top:8px;line-height:1.5">
              🪑 <strong>Seat map at offer</strong> — traveller picks a seat before booking (e.g. a seat that affects the price).<br>
              ➕ <strong>Add reservation to a booking</strong> — seat reservation added after the booking exists (e.g. SNCF first-class TGV).
            </div>
          </div>
        </div>
        ${placeSelectionFlowsPanelHtml(fw)}
      </div>
    </div>
  </div>

  <!-- ②-ter Flexibilities the provider sells (#691) -->
  <div class="fw-section">
    <div class="fw-section-head" data-action="fw-toggle">💶 Tariff Flexibility<span class="fw-toggle-icon">▶</span></div>
    <div class="fw-section-body">
      <div style="padding:12px 14px">
        <div class="fw-subsection-label" style="margin-bottom:8px">Flexibilities the provider sells</div>
        <div class="pill-group">
          ${WIZ_FLEXIBILITIES.map(f=>`<div class="pill${(fw.offerCriteria.flexibilities||[]).includes(f)?' selected':''}" data-action="fw-offer-pill" data-group="flexibilities" data-val="${esc(f)}">${esc(f.replaceAll('_',' '))}</div>`).join('')}
        </div>
        <div style="font-size:11px;color:#90a4ae;margin-top:8px;line-height:1.5">
          Tick only what the provider sells. Scenarios copied from the catalogue ask for one of these, and the scenario editor offers only these.
        </div>
        <label class="fw-subsection-label" for="fw-sales-horizon" style="display:block;margin:14px 0 8px">
          Sales horizon, in days
          <span style="font-weight:400;color:#b0bec5;text-transform:none;letter-spacing:0"> — how far ahead the provider sells; the date scenarios of the catalogue ask for its last day and the day after (empty = not declared)</span>
        </label>
        <input type="number" id="fw-sales-horizon" min="1" max="1000" value="${Number.isInteger(fw.salesHorizonDays) ? fw.salesHorizonDays : ''}" data-action="fw-sales-horizon" style="width:90px">
        <label class="fw-subsection-label" for="fw-time-zone" style="display:block;margin:14px 0 8px">
          Time zone of the provider's days
          <span style="font-weight:400;color:#b0bec5;text-transform:none;letter-spacing:0"> — the zone in which the provider counts "today", named by a city in it (Europe › Prague for Czechia, America › New York for the US East Coast). The offset shown is today's; summer time follows by itself. Not declared = UTC. The date scenarios ask for their days in it</span>
        </label>
        ${fwTimeZoneHtml(fw)}
        <div style="margin-top:14px">${fwProductsHtml(fw)}</div>
        <div style="margin-top:14px">${fwGroupProductsHtml(fw)}</div>
        <div style="margin-top:14px">${fwOfferOptionsHtml(fw)}</div>
      </div>
    </div>
  </div>

  <!-- ③ Passenger Types + age limits -->
  <div class="fw-section">
    <div class="fw-section-head open" data-action="fw-toggle">👥 Passenger Types<span class="fw-toggle-icon">▶</span></div>
    <div class="fw-section-body open">
      <div class="fw-subsection-label" style="margin-bottom:8px">Select supported passenger types</div>
      <div class="pill-group" style="margin-bottom:16px">
        ${WIZ_PAX_TYPES.map(p=>`<div class="pill${(fw.passengerTypes||[]).includes(p)?' selected':''}" data-action="fw-pax-type" data-val="${esc(p)}">${esc(p.replaceAll('_',' '))}</div>`).join('')}
      </div>
      <div class="fw-subsection">
        <div class="fw-subsection-label" style="margin-bottom:8px">
          Age limits per passenger type
          <span style="font-weight:400;color:#b0bec5;text-transform:none;letter-spacing:0"> — used to generate valid birth dates in test data for each passenger type</span>
        </div>
        <div class="pax-age-table">
          ${WIZ_HUMAN_PAX_TYPES.map(p => {
            const sel   = (fw.passengerTypes||[]).includes(p);
            const dflt  = WIZ_PAX_DEFAULT_AGES[p] || { min: 0, max: 99 };
            const range = fw.passengerAgeRanges?.[p] ? fw.passengerAgeRanges[p] : dflt;
            return `<div class="pax-age-row" id="pax-age-${esc(p)}" style="${sel?'':'display:none'}">
              <span class="pax-age-label">${esc(p.replaceAll('_',' '))}</span>
              <label class="pax-age-pair">Min age
                <input type="number" min="0" max="120" value="${range.min}" data-action="fw-pax-age" data-paxtype="${esc(p)}" data-bound="min">
              </label>
              <label class="pax-age-pair">Max age
                <input type="number" min="0" max="120" value="${range.max}" data-action="fw-pax-age" data-paxtype="${esc(p)}" data-bound="max">
              </label>
            </div>`;
          }).join('')}
        </div>
        ${WIZ_HUMAN_PAX_TYPES.every(p=>!(fw.passengerTypes||[]).includes(p))
          ? '<div style="color:#90a4ae;font-size:12px;padding:6px 0">Select a human passenger type above to configure its age range.</div>'
          : ''}
      </div>
      <div class="fw-subsection">
        <label class="fw-subsection-label" for="fw-max-passengers" style="display:block;margin-bottom:8px">
          Maximum passengers per offer and booking
          <span style="font-weight:400;color:#b0bec5;text-transform:none;letter-spacing:0"> — the provider's limit; the limit scenarios of the catalogue test it and one more (empty = not declared)</span>
        </label>
        <input type="number" id="fw-max-passengers" min="1" max="999" value="${Number.isInteger(fw.maxPassengers) ? fw.maxPassengers : ''}" data-action="fw-max-pax" style="width:90px">
      </div>
      <div class="fw-subsection">
        <label class="fw-subsection-label" for="fw-passenger-update" style="display:flex;gap:8px;align-items:center;text-transform:none;letter-spacing:0">
          <input type="checkbox" id="fw-passenger-update" data-action="fw-passenger-update" ${fw.passengerUpdate === false ? '' : 'checked'}>
          The provider lets a booked passenger be updated (PATCH /bookings/{id}/passengers/{id})
        </label>
        <div style="font-size:11px;color:#90a4ae;margin-top:4px;line-height:1.5">Off: no scenario updates its passengers when it runs (step 03 is skipped, with a warning), and the copies of the catalogue do not either.</div>
        <label class="fw-subsection-label" for="fw-passenger-update-main" style="display:flex;gap:8px;align-items:center;text-transform:none;letter-spacing:0;margin-top:8px">
          <input type="checkbox" id="fw-passenger-update-main" data-action="fw-passenger-update-main" ${fw.passengerUpdateScope === 'MAIN' ? 'checked' : ''}>
          Only the first (main) passenger can be updated
        </label>
        <div style="font-size:11px;color:#90a4ae;margin-top:4px;line-height:1.5">On: every scenario updates the main passenger only when it runs (one that asks for every passenger is warned), and the copies of the catalogue do the same. Some providers refuse the others with 400 BOOKING_PASSENGER_PROPERTY_NOT_MODIFIABLE.</div>
      </div>
      <div class="fw-subsection">
        <label class="fw-subsection-label" for="fw-purchaser-after-booking" style="display:flex;gap:8px;align-items:center;text-transform:none;letter-spacing:0">
          <input type="checkbox" id="fw-purchaser-after-booking" data-action="fw-purchaser-after-booking" ${fw.purchaserAfterBooking === false ? '' : 'checked'}>
          The provider takes the purchaser after the booking (POST /bookings/{id}/purchaser)
        </label>
        <div style="font-size:11px;color:#90a4ae;margin-top:4px;line-height:1.5">Off: the catalogue's scenario with a purchaser written after the booking cannot be copied, and a scenario of yours doing it runs with a warning.</div>
      </div>
      ${fwReductionCardsHtml(fw)}
    </div>
  </div>

  <!-- ④ Ancillaries catalog (issue #130) -->
  <div class="fw-section">
    <div class="fw-section-head" data-action="fw-toggle">🧳 Ancillaries<span class="fw-toggle-icon">▶</span></div>
    <div class="fw-section-body">
      <div style="padding:12px 14px">
        <div class="fw-subsection-label" style="margin-bottom:8px">Ancillaries the platform supports — standard (OSDM) plus any custom ones. Train resources pick from this catalog.</div>
        <div class="pill-group">
          ${OSDM_ANCILLARY_TYPES.map(a=>`<div class="pill${(fw.ancillaries||[]).includes(a)?' selected':''}" data-action="fw-ancillary" data-val="${esc(a)}">${esc(a.replaceAll('_',' '))}</div>`).join('')}
        </div>
        ${customAncillaryPills
          ? `<div class="fw-subsection" style="margin-top:10px"><div class="fw-subsection-label">Custom</div><div class="pill-group">${customAncillaryPills}</div></div>`
          : ''}
        <div style="display:flex;gap:8px;margin-top:10px;align-items:center">
          <input class="param-input" id="fw-custom-ancillary" placeholder="Add custom — e.g. BIKE" style="max-width:240px" maxlength="40">
          <button class="btn btn-small btn-secondary" data-action="fw-add-ancillary">+ Add</button>
        </div>
        <div style="font-size:11px;color:#90a4ae;margin-top:6px;line-height:1.5">OSDM <code>AncillaryType</code> is an extensible code list — custom values are spec-valid.</div>
      </div>
    </div>
  </div>

  <!-- ⑤ Fulfillment capabilities (issue #448) -->
  <div class="fw-section">
    <div class="fw-section-head" data-action="fw-toggle">🎟 Fulfillment<span class="fw-toggle-icon">▶</span></div>
    <div class="fw-section-body">
      <div style="padding:12px 14px">
        <div class="fw-subsection">
          <div class="fw-subsection-label">Fulfillment type — which delivery mechanisms does the system support?</div>
          <div class="pill-group">
            ${WIZ_FULFIL_TYPES.map(t=>`<div class="pill${(fw.fulfillment.types||[]).includes(t)?' selected':''}" data-action="fw-pill" data-mode="fulfillment" data-group="types" data-val="${esc(t)}">${esc(t.replaceAll('_',' '))}</div>`).join('')}
          </div>
        </div>
        <div class="fw-subsection" style="margin-top:10px">
          <div class="fw-subsection-label">Fulfillment media — how is the document delivered?</div>
          <div class="pill-group">
            ${WIZ_FULFIL_MEDIA.map(m=>`<div class="pill${(fw.fulfillment.media||[]).includes(m)?' selected':''}" data-action="fw-pill" data-mode="fulfillment" data-group="media" data-val="${esc(m)}">${esc(m.replaceAll('_',' '))}</div>`).join('')}
          </div>
        </div>
        <div style="font-size:11px;color:#90a4ae;margin-top:10px;line-height:1.5">Scenarios can only request the fulfillment type/media declared here — leave a category empty to allow the full OSDM set.</div>
      </div>
    </div>
  </div>
  `;

  } catch(e) {
    document.getElementById('wizard-body').innerHTML = `
      <div class="msg msg-err" style="display:block;margin:0">
        ⚠️ Error rendering Test Framework form: <code>${esc(e.message)}</code><br>
        <small>Please reload the page (Ctrl+Shift+R) and try again.</small>
      </div>`;
    console.error('[wizard] renderWizardStep1 error:', e);
  }
}

// ── Step 1 helpers ────────────────────────────────────────────────────────────
function fwToggle(headEl) {
  headEl.classList.toggle('open');
  headEl.nextElementSibling.classList.toggle('open');
}

function fwToggleFlow(key, checked) {
  const fw = wizData.framework;
  if (checked && !fw.salesFlows.includes(key)) fw.salesFlows.push(key);
  else if (!checked) fw.salesFlows = fw.salesFlows.filter(f => f !== key);
}

function fwToggleAfterSales(key) {
  const fw  = wizData.framework;
  const el  = document.getElementById(`aopt-${key}`);
  const was = el.classList.contains('selected');
  el.classList.toggle('selected', !was);
  if (!was) { if (!fw.salesFlows.includes(key)) fw.salesFlows.push(key); }
  else      { fw.salesFlows = fw.salesFlows.filter(f => f !== key); }
  if (key === 'REFUND_PARTIAL') document.getElementById('partial-REFUND')?.classList.toggle('open', !was);
  if (key.endsWith('_IROPS')) {
    const prefix = key.split('_')[0];
    const panel  = document.getElementById(`irops-${prefix}`);
    if (panel) panel.classList.toggle('open', !was);
  }
}

function fwToggleIrops(type, code, el) {
  const fw = wizData.framework;
  if (!fw.iropsCodes) fw.iropsCodes = { refund: [...WIZ_IROPS_MANDATORY], exchange: [...WIZ_IROPS_MANDATORY] };
  if (!fw.iropsCodes[type]) fw.iropsCodes[type] = [...WIZ_IROPS_MANDATORY];
  const was = el.classList.contains('selected');
  el.classList.toggle('selected', !was);
  if (!was) { if (!fw.iropsCodes[type].includes(code)) fw.iropsCodes[type].push(code); }
  else      { fw.iropsCodes[type] = fw.iropsCodes[type].filter(c => c !== code); }
}

function fwToggleMode(mode, enabled) {
  wizData.framework[mode].enabled = enabled;
  const d = document.getElementById(`${mode}-detail`);
  if (d) d.style.display = enabled ? '' : 'none';
}

// Seat-selection capability toggle (issue #107). seatMap=true reveals the
// supported-modes picker; the modes themselves use the generic fw-pill handler
// (placeSelection.supportedModes). When off, the modes are kept but hidden —
// consumers always check seatMap first.
function fwToggleSeatMap(enabled) {
  const fw = wizData.framework;
  if (!fw.placeSelection || typeof fw.placeSelection !== 'object') fw.placeSelection = { seatMap: false, supportedModes: [] };
  fw.placeSelection.seatMap = enabled;
  const d = document.getElementById('place-selection-detail');
  if (d) d.style.display = enabled ? '' : 'none';
}

function fwTogglePill(el, modeKey, subKey, value) {
  const arr = wizData.framework[modeKey][subKey] || [];
  const idx = arr.indexOf(value);
  if (idx === -1) { arr.push(value); el.classList.add('selected'); }
  else            { arr.splice(idx,1); el.classList.remove('selected'); }
  wizData.framework[modeKey][subKey] = arr;
}

// #619: the note under Return journeys follows the models and the OSDM version.
function refreshReturnVersionNote() {
  const note = document.getElementById('fw-return-version-note');
  if (note) note.textContent = returnModelVersionNote(wizData.framework);
}

function fwToggleSimplePill(el, key, value) {
  const arr = wizData.framework[key] || [];
  const idx = arr.indexOf(value);
  if (idx === -1) { arr.push(value); el.classList.add('selected'); }
  else            { arr.splice(idx,1); el.classList.remove('selected'); }
  wizData.framework[key] = arr;
}

// ── Offer criteria helpers ────────────────────────────────────────────────────
// #699: what the maximum-passengers field holds: a whole number from 1 to
// 999, null when emptied (not declared), undefined when it is not valid.
function fwMaxPassengers(raw) {
  const text = String(raw ?? '').trim();
  if (text === '') return null;
  if (!/^\d{1,3}$/.test(text)) return undefined;
  const n = Number.parseInt(text, 10);
  return n >= 1 ? n : undefined;
}

// #704: what the sales-horizon field holds: a whole number of days from 1 to
// 1000, null when emptied (not declared), undefined when it is not valid.
function fwSalesHorizonDays(raw) {
  const text = String(raw ?? '').trim();
  if (text === '') return null;
  if (!/^\d{1,4}$/.test(text)) return undefined;
  const n = Number.parseInt(text, 10);
  return n >= 1 && n <= 1000 ? n : undefined;
}

function fwToggleOfferPill(el, subKey, value) {
  const oc  = wizData.framework.offerCriteria;
  if (!oc[subKey]) oc[subKey] = [];
  const arr = oc[subKey];
  const idx = arr.indexOf(value);
  if (idx === -1) { arr.push(value); el.classList.add('selected'); }
  else            { arr.splice(idx,1); el.classList.remove('selected'); }
}

function fwSetOfferMode(value) {
  wizData.framework.offerCriteria.offerMode = value;
  document.querySelectorAll('.offer-mode-pill').forEach(p =>
    p.classList.toggle('selected', p.dataset.val === value));
}

// ── Ancillary catalog helpers (issue #130) ───────────────────────────────────
// framework.ancillaries is the editable catalog the platform supports (OSDM
// standard + custom). Train resources pick from it. Custom add/remove re-render
// the framework section so the new/removed pill shows immediately.
function fwAddCustomAncillary() {
  const input = document.getElementById('fw-custom-ancillary');
  if (!input) return;
  // Normalise to an UPPER_SNAKE code (OSDM AncillaryType is a string code list).
  const code = trimUnderscores((input.value || '').trim().toUpperCase().replace(/[^A-Z0-9_]+/g, '_'));
  if (!code) return;
  const fw = wizData.framework;
  if (!Array.isArray(fw.ancillaries)) fw.ancillaries = [];
  if (!fw.ancillaries.includes(code)) fw.ancillaries.push(code);
  input.value = '';
  saveFrameworkDebounced();
  renderWizardStep1InSection();
}
function fwRemoveAncillary(value) {
  const fw = wizData.framework;
  if (!Array.isArray(fw.ancillaries)) return;
  fw.ancillaries = fw.ancillaries.filter(a => a !== value);
  saveFrameworkDebounced();
  renderWizardStep1InSection();
}

// ── Passenger type + age-range helpers ───────────────────────────────────────
function fwTogglePaxType(el, value) {
  fwToggleSimplePill(el, 'passengerTypes', value);
  const isNowSelected = el.classList.contains('selected');
  const ageRow = document.getElementById(`pax-age-${value}`);
  if (ageRow) {
    ageRow.style.display = isNowSelected ? '' : 'none';
    if (isNowSelected && WIZ_PAX_DEFAULT_AGES[value]) {
      const fw = wizData.framework;
      if (!fw.passengerAgeRanges) fw.passengerAgeRanges = {};
      if (!fw.passengerAgeRanges[value])
        fw.passengerAgeRanges[value] = { ...WIZ_PAX_DEFAULT_AGES[value] };
    }
  }
}

function fwSetPaxAge(type, bound, value) {
  const fw = wizData.framework;
  if (!fw.passengerAgeRanges) fw.passengerAgeRanges = {};
  if (!fw.passengerAgeRanges[type]) fw.passengerAgeRanges[type] = { ...WIZ_PAX_DEFAULT_AGES[type] };
  fw.passengerAgeRanges[type][bound] = Number.parseInt(value, 10) || 0;
}

// ── Step 2: Test Resources ────────────────────────────────────────────────────
// One route's offer-availability findings, for the warning box above the train list.
function probeWarningHTML(w) {
  const probed = w.probedAt ? ` <span style="color:#a1887f">(probed ${esc(String(w.probedAt).slice(0, 10))})</span>` : '';
  const findings = w.findings.map(f => `&nbsp;&nbsp;&bull; ${esc(f)}`).join('<br>');
  return `<div style="margin-bottom:6px"><strong>${esc(w.label)}</strong>${probed}<br>${findings}</div>`;
}

function renderWizardStep2() {
  const trains = (wizData.resources || []).filter(r => r.resource_type === 'TRAIN');

  // #365: per-route offer-availability findings persisted by the discovery
  // probe (read from RAW data - normalizeTrainData strips unknown members).
  const probeOf = (t) => {
    try {
      const raw = typeof t.data === 'string' ? JSON.parse(t.data) : (t.data || {});
      return (raw.offerProbe && Array.isArray(raw.offerProbe.findings)) ? raw.offerProbe : null;
    } catch { return null; }
  };
  const probeWarnings = [];
  trains.forEach(t => {
    const p = probeOf(t);
    if (p?.findings.length) probeWarnings.push({ label: t.label || '-', findings: p.findings, probedAt: p.probedAt });
  });

  const trainItems = trains.map((t, tidx) => {
    const d = normalizeTrainData(typeof t.data === 'string' ? JSON.parse(t.data) : (t.data || {}));
    const probe = probeOf(t);
    const probeChip = probe?.findings.length
      ? `<span title="${esc(probe.findings.join('\n'))}" style="color:#ef6c00;font-size:12px;font-weight:700;flex-shrink:0;cursor:help">&#9888; ${probe.findings.length}</span>`
      : '';
    const route = [d.originURN, d.destinationURN].filter(Boolean).join(' → ') || '';
    const svc = d.services || [];
    let svcSummary = `${svc.length} services`;
    if (svc.length === 0) svcSummary = 'no services';
    else if (svc.length === 1) svcSummary = svc[0].vehicleNumber || '1 service';
    const classes = (d.travelClasses || []).join(', ') || '';
    const sub = [route, svcSummary, classes].filter(Boolean).join('  ·  ');
    return `
    <div class="train-item">
      <div class="train-row" data-action="toggle-train-detail" data-tidx="${esc(tidx)}">
        <div style="flex:1;min-width:0">
          <div class="train-row-label">${esc(t.label || '—')} ${probeChip}</div>
          <div class="train-row-sub">${esc(sub)}</div>
        </div>
        <div style="display:flex;gap:5px;flex-shrink:0;align-items:center">
          <span class="toggle-arrow" id="train-arrow-${esc(tidx)}">▶</span>
          <button class="btn btn-sm btn-secondary" data-action="wiz-duplicate-train" data-tidx="${esc(tidx)}" title="Duplicate this train (copy then edit the vehicle # / times)" style="font-size:11px;padding:3px 8px">🗐 Duplicate</button>
          <button class="row-delete-btn" data-action="wiz-delete-resource" data-id="${esc(t.id)}" title="Delete this train">🗑</button>
        </div>
      </div>
      <div class="train-detail" id="train-detail-${esc(tidx)}"></div>
    </div>`;
  }).join('');

  // Journeys (#137) — reusable multi-leg itineraries chaining train sets.
  const journeys = (wizData.resources || []).filter(r => r.resource_type === 'JOURNEY');
  const journeyItems = journeys.map((j, jidx) => `
    <div class="train-item">
      <div class="train-row" data-action="toggle-journey-detail" data-jidx="${esc(jidx)}">
        <div style="flex:1;min-width:0">
          <div class="train-row-label">${esc(j.label || '—')}</div>
          <div class="train-row-sub">${esc(journeySummary(j))}</div>
        </div>
        <div style="display:flex;gap:5px;flex-shrink:0;align-items:center">
          <span class="toggle-arrow" id="journey-arrow-${esc(jidx)}">▶</span>
          ${j.id && !j._unsaved ? `<button class="btn btn-sm btn-secondary" data-action="wiz-probe-journey" data-jidx="${esc(jidx)}" data-id="${esc(j.id)}" title="Ask the provider whether it offers this journey (trip search, next 3 operating days). Nothing is changed." style="font-size:11px;padding:3px 8px">🔎 Probe</button>` : ''}
          <button class="btn btn-sm btn-secondary" data-action="wiz-duplicate-journey" data-jidx="${esc(jidx)}" title="Duplicate this journey" style="font-size:11px;padding:3px 8px">🗐 Duplicate</button>
          <button class="row-delete-btn" data-action="wiz-delete-journey" data-id="${esc(j.id)}" title="Delete this journey">🗑</button>
        </div>
      </div>
      <div id="journey-probe-${esc(jidx)}"></div>
      <div class="train-detail" id="journey-detail-${esc(jidx)}"></div>
    </div>`).join('');

  document.getElementById('wizard-body').innerHTML = `
  <p style="color:#546e7a;font-size:13px;line-height:1.6;margin-bottom:4px">
    Register the test trains available in your system under test.
    These resources will be referenced when generating test scenarios.
  </p>

  ${probeWarnings.length ? `
  <details style="margin:0 0 10px;background:#fff8f0;border:1px solid #ffcc80;border-radius:6px;padding:8px 12px">
    <summary style="cursor:pointer;font-size:13px;font-weight:700;color:#ef6c00;user-select:none">&#9888; ${probeWarnings.reduce((n2, w) => n2 + w.findings.length, 0)} offer-availability warning(s) on discovered routes - a route in the timetable does not guarantee offers</summary>
    <div style="margin-top:8px;font-size:12.5px;color:#5d4037;line-height:1.6">
      ${probeWarnings.map(w => probeWarningHTML(w)).join('')}
      <div style="color:#a1887f">Findings refresh on the next Discover timetable for the route (anonymous 1-adult offer request).</div>
    </div>
  </details>` : ''}
  <!-- Train Resources -->
  <div class="fw-section">
    <div class="fw-section-head open" data-action="fw-toggle">🚆 Train Resources<span class="fw-toggle-icon">▶</span></div>
    <div class="fw-section-body open">
      ${trains.length === 0
        ? '<div style="color:#90a4ae;font-size:13px;padding:8px 0 12px">No trains configured yet — click Add Train to get started.</div>'
        : `<div id="train-list">${trainItems}</div>`}
      <div style="margin-top:12px;display:flex;gap:8px;flex-wrap:wrap">
        <button class="btn btn-secondary btn-sm" data-action="wiz-add-train">➕ Add Train</button>
        ${trains.length > 0 ? '<button class="btn btn-secondary btn-sm" data-action="wiz-save-all-trains" title="Save every train you have open/edited in one go">💾 Save all trains</button>' : ''}
        <button class="btn btn-secondary btn-sm" data-action="wiz-reprobe-offers" title="Re-run the anonymous-adult offer probe for every route of the train list and refresh the availability warnings (#369)">&#128260; Re-probe offers</button>
        <button class="btn btn-secondary btn-sm" data-action="wiz-discover-timetable" title="Scan the sandbox timetable for an origin/destination and auto-create the train sets it actually runs">🔍 Discover timetable</button>
        <button class="btn btn-secondary btn-sm" data-action="wiz-fill-calendars" title="Ask the provider on which days the train sets without operating days run, over the next 7 days (#717)">📅 Fill missing calendars</button>
        <button class="btn btn-secondary btn-sm" data-action="wiz-download-places" title="Bulk-download the vendor's stop places (OSDM GET /places) and cache them for the origin/destination lookups below (#450)">⬇ Download places</button>
        <span id="wiz-places-status" style="font-size:11px;color:#90a4ae;align-self:center"></span>
      </div>
    </div>
  </div>

  <!-- Journeys (multi-leg) -->
  <div class="fw-section">
    <div class="fw-section-head" data-action="fw-toggle">🧭 Journeys <span style="font-size:10px;font-weight:400;color:#90a4ae;margin-left:8px">— reusable multi-leg itineraries</span><span class="fw-toggle-icon">▶</span></div>
    <div class="fw-section-body">
      <p style="color:#90a4ae;font-size:12px;margin:0 0 8px">Chain train sets into a multi-leg journey (e.g. Basel → Amsterdam → Paris). A scenario can then apply the whole journey at once instead of typing each leg.</p>
      ${journeys.length === 0
        ? '<div style="color:#90a4ae;font-size:13px;padding:4px 0 12px">No journeys yet — click Add Journey to chain train sets together.</div>'
        : `<div id="journey-list">${journeyItems}</div>`}
      <div style="margin-top:12px">
        <button class="btn btn-secondary btn-sm" data-action="wiz-add-journey">➕ Add Journey</button>
        <button class="btn btn-secondary btn-sm" data-action="wiz-find-journeys" title="Chain the train sets defined above into journeys of 2 or 3 legs between two stop places — the provider is not asked (#711)">🔎 Find journeys</button>
      </div>
    </div>
  </div>
  `;
}

// ── Train timetable (#136) ────────────────────────────────────────────────
// A train set is a route (origin/destination/operator/product/classes/...)
// plus a list of *services* — the individual trains that run that route at
// different hours/days (e.g. Sqills IC BAS→AMS = OSDM_200/202/204/206). Legacy
// train sets stored a single service as top-level vehicleNumber/departureTime/
// arrivalTime; normalizeTrainData() migrates those into services[0] on read so
// the rest of the UI can assume the array. Idempotent.
function normalizeTrainData(d) {
  // One implementation, shared with the scenario copy (#540): js/trip-apply.js.
  return OscarTripApply.normalizeTrainData(d);
}

// Parse a vendor service token, e.g. the Sqills form
// "OSDM_202|OSDM_IC|2026-06-01T09:10:00+02:00|2026-06-01T16:35:00+02:00|8500010|8400058".
// Returns a service (+ route hints) or null if it doesn't have enough parts.
function parseServiceToken(tok) {
  const p = String(tok || '').trim().split('|');
  if (p.length < 4 || !p[0].trim()) return null;
  const timeOf = (iso) => { const i = String(iso).indexOf('T'); return (i >= 0 ? iso.slice(i + 1) : iso).trim(); };
  const stnUrn = (s) => {
    s = String(s || '').trim();
    if (!s) return '';
    return /^urn:/i.test(s) ? s : `urn:uic:stn:${s}`;
  };
  return {
    vehicleNumber: p[0].trim(),
    productCategory: (p[1] || '').trim(),
    departureTime: timeOf(p[2]),
    arrivalTime: timeOf(p[3]),
    originURN: stnUrn(p[4]),
    destinationURN: stnUrn(p[5])
  };
}

// One <tr> for a service row in the timetable table. Operating days are set
// once for the whole set (#141), so a service row is just vehicle + times.
function trainServiceRowHtml(s) {
  s = s || {};
  return `<tr class="svc-row">
    <td style="padding:3px 6px"><input class="param-input" data-svc-field="vehicleNumber" value="${esc(s.vehicleNumber || '')}" placeholder="OSDM_202" style="min-width:90px"></td>
    <td style="padding:3px 6px"><input class="param-input" data-svc-field="departureTime" value="${esc(s.departureTime || '')}" placeholder="09:10:00+02:00" style="min-width:130px"></td>
    <td style="padding:3px 6px"><input class="param-input" data-svc-field="arrivalTime" value="${esc(s.arrivalTime || '')}" placeholder="16:35:00+02:00" style="min-width:130px"></td>
    <td style="padding:3px 6px"><button class="row-delete-btn" data-action="train-remove-service" title="Remove this service">🗑</button></td>
  </tr>`;
}

// Read the current service rows out of an expanded train detail panel's
// timetable table (DOM is the source of truth until Save, like the other
// train fields). Returns [] when the panel/table isn't present.
function readTrainServiceRows(tidx) {
  const tbody = document.getElementById(`tf-${tidx}-services`);
  if (!tbody) return [];
  return [...tbody.querySelectorAll('tr.svc-row')].map(row => {
    const val = (f) => { const el = row.querySelector(`[data-svc-field="${f}"]`); return el ? el.value.trim() : ''; };
    return {
      vehicleNumber: val('vehicleNumber'),
      departureTime: val('departureTime'),
      arrivalTime:   val('arrivalTime')
    };
  });
}

// Re-render only the timetable <tbody> from a services array — preserves the
// route fields above (which are untouched DOM-only inputs).
function reRenderTrainServices(tidx, services) {
  const tbody = document.getElementById(`tf-${tidx}-services`);
  if (tbody) tbody.innerHTML = (services || []).map(trainServiceRowHtml).join('');
}

function trainAddService(tidx) {
  const rows = readTrainServiceRows(tidx);
  rows.push({ vehicleNumber: '', departureTime: '', arrivalTime: '' });
  reRenderTrainServices(tidx, rows);
}

function trainRemoveService(tidx, rowEl) {
  const rows = readTrainServiceRows(tidx);
  const tr = rowEl?.closest('tr.svc-row');
  const tbody = document.getElementById(`tf-${tidx}-services`);
  if (tr && tbody) {
    const i = [...tbody.querySelectorAll('tr.svc-row')].indexOf(tr);
    if (i >= 0) rows.splice(i, 1);
  }
  reRenderTrainServices(tidx, rows);
}

// Parse the paste box (one token per line or comma-separated) and append the
// resulting services; fill empty route fields (origin/destination) from the
// first token as a convenience.
function trainPasteServices(tidx) {
  const box = document.getElementById(`tf-${tidx}-paste`);
  if (!box) return;
  const tokens = String(box.value || '').split(/[\n,]+/).map(s => s.trim()).filter(Boolean);
  const parsed = tokens.map(parseServiceToken).filter(Boolean);
  if (parsed.length === 0) return;
  const rows = readTrainServiceRows(tidx);
  parsed.forEach(p => rows.push({ vehicleNumber: p.vehicleNumber, departureTime: p.departureTime, arrivalTime: p.arrivalTime }));
  reRenderTrainServices(tidx, rows);
  // Fill empty route inputs from the first token.
  const first = parsed[0];
  const setIfEmpty = (field, v) => {
    if (!v) return;
    const el = document.querySelector(`#train-detail-${tidx} [data-tfield="${field}"]`);
    if (el && !el.value.trim()) el.value = v;
  };
  setIfEmpty('originURN', first.originURN);
  setIfEmpty('destinationURN', first.destinationURN);
  box.value = '';
}

// ── Build the detail HTML for one train resource ─────────────────────────────
function buildTrainDetailHTML(tidx) {
  const trains = (wizData.resources || []).filter(r => r.resource_type === 'TRAIN');
  const t = trains[tidx];
  if (!t) return '';
  const d = normalizeTrainData(typeof t.data === 'string' ? JSON.parse(t.data) : (t.data || {}));
  const fw = wizData.framework;

  // Build pill HTML with pre-selected state
  function pills(items, field) {
    const vals = d[field] || [];
    return items.map(v => {
      const label = typeof v === 'object' ? (v.label || v.value) : String(v).replaceAll('_', ' ');
      const value = typeof v === 'object' ? v.value : v;
      const sel = vals.includes(value) ? ' selected' : '';
      return `<div class="pill${sel}" data-val="${esc(value)}" data-action="pill-toggle">${esc(label)}</div>`;
    }).join('');
  }

  const ttItems = (fw.rail.ticketTypes || []).map(v => ({
    value: v,
    label: (WIZ_TICKET_TYPES.find(x => x.value === v)?.label.split('—')[0].trim()) || v
  }));

  return `
  <div class="param-section" style="margin-top:8px">
    <div class="param-section-head" data-action="toggle-param-section">⚙️ Train Details<span class="ps-arrow open">▶</span></div>
    <div class="param-section-body open">
    <div style="padding:12px 14px">
      <p style="color:#90a4ae;font-size:11px;margin:0 0 10px">A train set is a <b>route</b> (below) plus a <b>timetable</b> of services (the trains that run it at different hours). Add the individual departures in the Services section.</p>
      <div class="train-form-grid">
        <!-- Row 1: Label | Operator Code -->
        <div class="param-field">
          <label class="param-label">Label <span class="param-hint">(short display name)</span></label>
          <input class="param-input" data-action="train-field" data-tidx="${esc(tidx)}" data-tfield="label" value="${esc(t.label || '')}" placeholder="e.g. Sqills IC BAS/AMS">
          <span class="field-error" id="tf-${esc(tidx)}-label-err"></span>
        </div>
        <div class="param-field">
          <label class="param-label">Operator Code <span class="param-hint">(a URN, e.g. urn:uic:rics:NNNN)</span></label>
          <input class="param-input" data-action="train-field" data-tidx="${esc(tidx)}" data-tfield="operatorCode" value="${esc(d.operatorCode || '')}" placeholder="urn:uic:rics:1184">
          <span class="field-error" id="tf-${esc(tidx)}-operatorCode-err"></span>
        </div>
        <!-- Row 2: Origin URN | Destination URN -->
        <div class="param-field">
          <label class="param-label">Origin station URN</label>
          <input class="param-input" data-action="train-field" data-place-lookup data-tidx="${esc(tidx)}" data-tfield="originURN" value="${esc(d.originURN || '')}" placeholder="urn:uic:stn:8500010" autocomplete="off">
          <span class="field-error" id="tf-${esc(tidx)}-originURN-err"></span>
        </div>
        <div class="param-field">
          <label class="param-label">Destination station URN</label>
          <input class="param-input" data-action="train-field" data-place-lookup data-tidx="${esc(tidx)}" data-tfield="destinationURN" value="${esc(d.destinationURN || '')}" placeholder="urn:uic:stn:8400058" autocomplete="off">
          <span class="field-error" id="tf-${esc(tidx)}-destinationURN-err"></span>
        </div>
        <!-- Row 3: Product category ref | short name -->
        <div class="param-field">
          <label class="param-label">Product category ref <span class="param-hint">(urn:uic:sbc:… — sent in the request)</span></label>
          <input class="param-input" data-action="train-field" data-tidx="${esc(tidx)}" data-tfield="productCategoryRef" value="${esc(d.productCategoryRef || '')}" placeholder="urn:uic:sbc:SQILLS_HS">
          <span class="field-error" id="tf-${esc(tidx)}-productCategoryRef-err"></span>
        </div>
        <div class="param-field">
          <label class="param-label">Product category short name <span class="param-hint">(optional)</span></label>
          <input class="param-input" data-action="train-field" data-tidx="${esc(tidx)}" data-tfield="productCategoryShortName" value="${esc(d.productCategoryShortName || '')}" placeholder="Sqills High Speed train">
          <span class="field-error" id="tf-${esc(tidx)}-productCategoryShortName-err"></span>
        </div>
        <!-- Row 4: Product category name (full width, optional) -->
        <div class="param-field" style="grid-column:1/-1">
          <label class="param-label">Product category name <span class="param-hint">(optional)</span></label>
          <input class="param-input" data-action="train-field" data-tidx="${esc(tidx)}" data-tfield="productCategoryName" value="${esc(d.productCategoryName || '')}" placeholder="Sqills High Speed train" style="max-width:360px">
          <span class="field-error" id="tf-${esc(tidx)}-productCategoryName-err"></span>
        </div>
      </div>
    </div>
    </div>
  </div>
  <div class="param-section" style="margin-top:8px">
    <div class="param-section-head" data-action="toggle-param-section">🕑 Services (timetable)<span class="ps-arrow open">▶</span></div>
    <div class="param-section-body open">
    <div style="padding:12px 14px">
      <div class="fw-subsection" style="margin-bottom:12px">
        <div class="fw-subsection-label">Operating days <span class="param-hint">(empty = daily — applies to every service in this set)</span></div>
        <div class="pill-group" id="tf-${esc(tidx)}-days">${WIZ_DAYS.map(dy => `<div class="pill${(d.daysOfWeek || []).includes(dy.value) ? ' selected' : ''}" data-action="pill-toggle" data-val="${esc(dy.value)}">${esc(dy.label)}</div>`).join('')}</div>
      </div>
      <div style="display:flex;gap:8px;align-items:flex-start;margin-bottom:10px;flex-wrap:wrap">
        <input class="param-input" id="tf-${esc(tidx)}-paste" placeholder="Paste service tokens, one per line — OSDM_202|OSDM_IC|2026-06-01T09:10:00+02:00|2026-06-01T16:35:00+02:00|8500010|8400058" style="flex:1;min-width:260px;font-size:11px;font-family:'Consolas','Monaco','Courier New',monospace">
        <button class="btn btn-secondary btn-sm" data-action="train-paste-service" data-tidx="${esc(tidx)}" title="Parse the pasted tokens into service rows">📥 Add from tokens</button>
      </div>
      <table style="width:100%;border-collapse:collapse;font-size:12px">
        <thead><tr style="text-align:left;color:#90a4ae;font-size:11px">
          <th style="padding:3px 6px">Vehicle #</th><th style="padding:3px 6px">Departure (HH:MM:SS±HH:MM)</th><th style="padding:3px 6px">Arrival</th><th></th>
        </tr></thead>
        <tbody id="tf-${esc(tidx)}-services">${(d.services.length ? d.services : [{}]).map(trainServiceRowHtml).join('')}</tbody>
      </table>
      <div style="margin-top:10px">
        <button class="btn btn-secondary btn-sm" data-action="train-add-service" data-tidx="${esc(tidx)}">➕ Add service</button>
      </div>
      <span class="field-error" id="tf-${esc(tidx)}-services-err"></span>
    </div>
    </div>
  </div>
  <div class="param-section" style="margin-top:8px">
    <div class="param-section-head" data-action="toggle-param-section">🚃 Service Configuration<span class="ps-arrow">▶</span></div>
    <div class="param-section-body">
    <div style="padding:12px 14px">
      <div class="fw-subsection">
        <div class="fw-subsection-label">Applicable ticket types</div>
        <div class="pill-group" id="tf-${esc(tidx)}-ticketTypes">${pills(ttItems, 'ticketTypes')}</div>
      </div>
      <div class="fw-subsection" style="margin-top:10px">
        <div class="fw-subsection-label">Travel classes on this train</div>
        <div class="pill-group" id="tf-${esc(tidx)}-travelClasses">${pills(WIZ_TRAVEL_CLASSES, 'travelClasses')}</div>
      </div>
      <div class="fw-subsection" style="margin-top:10px">
        <div class="fw-subsection-label">Service classes on this train</div>
        <div class="pill-group" id="tf-${esc(tidx)}-serviceClasses">${pills(WIZ_SERVICE_CLASSES, 'serviceClasses')}</div>
      </div>
      <div class="fw-subsection" style="margin-top:10px">
        <div class="fw-subsection-label">Accommodation types</div>
        <div class="pill-group" id="tf-${esc(tidx)}-accommodations">${pills(WIZ_ACCOMMODATIONS, 'accommodations')}</div>
      </div>
      <div class="fw-subsection" style="margin-top:10px">
        <div class="fw-subsection-label">Ancillaries available</div>
        <div class="pill-group" id="tf-${esc(tidx)}-ancillaries">${pills([...new Set([...(fw.ancillaries || []), ...(d.ancillaries || [])])], 'ancillaries')}</div>
      </div>
    </div>
    </div>
  </div>
  <div class="param-section" style="margin-top:8px">
    <div class="param-section-head" data-action="toggle-param-section">🎟 Fulfillment<span class="ps-arrow">▶</span></div>
    <div class="param-section-body">
    <div style="padding:12px 14px">
      <div class="fw-subsection">
        <div class="fw-subsection-label">Fulfillment type</div>
        <div class="pill-group" id="tf-${esc(tidx)}-fulfillmentTypes">${pills(WIZ_FULFIL_TYPES, 'fulfillmentTypes')}</div>
      </div>
      <div class="fw-subsection" style="margin-top:10px">
        <div class="fw-subsection-label">Fulfillment media</div>
        <div class="pill-group" id="tf-${esc(tidx)}-fulfillmentMedia">${pills(WIZ_FULFIL_MEDIA, 'fulfillmentMedia')}</div>
      </div>
    </div>
    </div>
  </div>
  <div style="padding:0 14px">
      <div style="display:flex;gap:8px;margin-top:16px">
        <button class="btn btn-primary btn-sm" data-action="wiz-save-train" data-tidx="${esc(tidx)}">💾 Save Train</button>
      </div>
    </div>
  </div>`;
}

// ── Toggle train detail (expand/collapse, mirrors toggleDetail) ──────────────
function toggleTrainDetail(tidx) {
  const detail = document.getElementById('train-detail-' + tidx);
  const arrow  = document.getElementById('train-arrow-' + tidx);
  if (!detail) return;
  const isOpen = detail.classList.contains('open');
  if (!isOpen) {
    if (!detail.dataset.rendered) {
      detail.innerHTML = buildTrainDetailHTML(tidx);
      detail.dataset.rendered = '1';
    }
    detail.classList.add('open');
    if (arrow) arrow.classList.add('open');
  } else {
    detail.classList.remove('open');
    if (arrow) arrow.classList.remove('open');
  }
}

function getSelectedPills(containerId) {
  return [...document.querySelectorAll(`#${containerId} .pill.selected`)].map(p => p.dataset.val).filter(Boolean);
}

// ── Read form values from an expanded train detail panel ─────────────────────
function readTrainDetailFields(tidx) {
  const detail = document.getElementById('train-detail-' + tidx);
  if (!detail) return null;
  const field = (f) => {
    const el = detail.querySelector(`[data-tfield="${esc(f)}"]`);
    return el ? el.value.trim() : '';
  };
  return {
    label:         field('label'),
    originURN:     field('originURN'),
    destinationURN:field('destinationURN'),
    operatorCode:  field('operatorCode'),
    productCategoryRef:       field('productCategoryRef'),
    productCategoryName:      field('productCategoryName'),
    productCategoryShortName: field('productCategoryShortName'),
    daysOfWeek:    getSelectedPills(`tf-${esc(tidx)}-days`),
    services:      readTrainServiceRows(tidx),
    ticketTypes:       getSelectedPills(`tf-${esc(tidx)}-ticketTypes`),
    travelClasses:     getSelectedPills(`tf-${esc(tidx)}-travelClasses`),
    serviceClasses:    getSelectedPills(`tf-${esc(tidx)}-serviceClasses`),
    accommodations:    getSelectedPills(`tf-${esc(tidx)}-accommodations`),
    ancillaries:       getSelectedPills(`tf-${esc(tidx)}-ancillaries`),
    fulfillmentTypes:  getSelectedPills(`tf-${esc(tidx)}-fulfillmentTypes`),
    fulfillmentMedia:  getSelectedPills(`tf-${esc(tidx)}-fulfillmentMedia`)
  };
}

// #1116: a stop place or operator of Test Data is any URN. OSDM's
// StopPlaceRef and CompanyRef are plain strings: UIC's urn:uic:stn and
// urn:uic:rics (OSDM's own example is urn:uic:rics:1185:000011), or a
// provider's scheme (urn:x_bileto:stn:<uuid>, urn:x_cze:cisjr:<id>,
// urn:x_bileto:code:<id>). Only stn and rics were accepted before.
function isUrnRef(v) {
  return /^urn:[a-z0-9][\w-]*:\S+$/i.test(String(v));
}

function wizValidateTrain(tidx) {
  const TIME_RE = /^\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/;
  const detail = document.getElementById('train-detail-' + tidx);
  if (!detail) return false;
  const urnMsg = 'Must be a URN: urn:uic:stn:8400058, or the provider scheme urn:<scheme>:<type>:<id> (e.g. urn:x_bileto:stn:…).';
  const checks = [
    { tfield: 'label',          test: v => v.length > 0,            msg: 'Label is required.' },
    { tfield: 'originURN',      test: v => !v || isUrnRef(v),      msg: urnMsg },
    { tfield: 'destinationURN', test: v => !v || isUrnRef(v),      msg: urnMsg },
    { tfield: 'operatorCode',   test: v => !v || isUrnRef(v),      msg: 'Must be a URN: urn:uic:rics:1184, or the provider scheme urn:<scheme>:<type>:<id> (e.g. urn:x_bileto:code:…), or leave empty.' }
  ];
  // Clear previous state (route fields + services)
  checks.forEach(c => {
    const el  = detail.querySelector(`[data-tfield="${c.tfield}"]`);
    const err = document.getElementById(`tf-${esc(tidx)}-${c.tfield}-err`);
    if (el)  el.classList.remove('invalid');
    if (err) { err.textContent = ''; err.classList.remove('show'); }
  });
  const svcErr = document.getElementById(`tf-${esc(tidx)}-services-err`);
  if (svcErr) { svcErr.textContent = ''; svcErr.classList.remove('show'); }
  let ok = true;
  checks.forEach(c => {
    const el  = detail.querySelector(`[data-tfield="${c.tfield}"]`);
    const err = document.getElementById(`tf-${esc(tidx)}-${c.tfield}-err`);
    if (!el) return;
    const val = el.value.trim();
    if (!c.test(val)) {
      el.classList.add('invalid');
      if (err) { err.textContent = c.msg; err.classList.add('show'); }
      ok = false;
    }
  });

  // Services (timetable): at least one, each with a vehicle # and valid times.
  const services = readTrainServiceRows(tidx);
  let svcMsg = '';
  if (services.length === 0) {
    svcMsg = 'Add at least one service (the train that runs this route).';
  } else {
    for (let i = 0; i < services.length; i++) {
      const s = services[i];
      if (!s.vehicleNumber) { svcMsg = `Service ${i + 1}: vehicle number is required.`; break; }
      if (s.departureTime && !TIME_RE.test(s.departureTime)) { svcMsg = `Service ${i + 1}: departure must be HH:MM:SS±HH:MM (e.g. 09:10:00+02:00).`; break; }
      if (s.arrivalTime && !TIME_RE.test(s.arrivalTime)) { svcMsg = `Service ${i + 1}: arrival must be HH:MM:SS±HH:MM (e.g. 16:35:00+02:00).`; break; }
    }
  }
  if (svcMsg) {
    if (svcErr) { svcErr.textContent = svcMsg; svcErr.classList.add('show'); }
    ok = false;
  }
  return ok;
}

async function wizSaveTrain(tidx, opts = {}) {
  if (!wizValidateTrain(tidx)) return null;
  const trains = (wizData.resources || []).filter(r => r.resource_type === 'TRAIN');
  const t = trains[tidx];
  if (!t) return;
  const fields = readTrainDetailFields(tidx);
  if (!fields) return;
  const label = fields.label;
  const data = {
    originURN:        fields.originURN,
    destinationURN:   fields.destinationURN,
    operatorCode:     fields.operatorCode,
    productCategoryRef:       fields.productCategoryRef,
    productCategoryName:      fields.productCategoryName,
    productCategoryShortName: fields.productCategoryShortName,
    daysOfWeek:       fields.daysOfWeek,
    services:         fields.services,
    ticketTypes:      fields.ticketTypes,
    travelClasses:    fields.travelClasses,
    serviceClasses:   fields.serviceClasses,
    accommodations:   fields.accommodations,
    ancillaries:      fields.ancillaries,
    fulfillmentTypes: fields.fulfillmentTypes,
    fulfillmentMedia: fields.fulfillmentMedia
  };
  const isNew = !t.id || t._unsaved;
  // #787: the set as it was, to find the trips built from it.
  const before = isNew ? null : structuredClone(OscarTripApply.resourceData(t));
  try {
    const url    = isNew ? '/v1/company/test-resources' : `/v1/company/test-resources/${t.id}`;
    const method = isNew ? 'POST' : 'PUT';
    const res = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label, resource_type: 'TRAIN', data })
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      oscarToast(`Failed to save train: ${err.detail || err.title || res.status}`, 'error');
      return;
    }
    const saved = await res.json();
    // Replace the local entry with the server's authoritative version. Both
    // new (unsaved) and existing trains are already in wizData.resources —
    // wizAddTrain pushes the placeholder before opening the editor, and
    // existing trains are loaded into the array by refreshAllSections. So
    // for both paths we locate the row by reference and swap it. (Previous
    // logic referenced an undeclared `wizEditingId` variable, which caused
    // a ReferenceError on every save — "Network error: wizEditingId is not
    // defined" — even though the actual HTTP call had succeeded.)
    const targetIdx = wizData.resources.indexOf(t);
    if (targetIdx !== -1) wizData.resources[targetIdx] = saved;
    else wizData.resources.push(saved);
    if (before) offerTripUpdateFromTrain(before, saved);
    // Save-all reads + persists several panels, then re-renders once itself.
    if (opts.rerender === false) return saved;
    showMsg(`✅ Train "${label}" saved.`, true);
    // Re-render the Test Data section locally (no server round-trip) and re-open
    // the saved panel — so saving a train no longer collapses it / wipes the
    // list (#141). refreshAllSections() is unnecessary here: a resource save
    // doesn't touch the framework, scenarios or datafile.
    renderTestDataSection(wizData.framework, wizData.resources);
    renderWizardStep2InSection();
    reopenTrainById(saved.id);
    return saved;
  } catch(e) { oscarToast(`Network error: ${e.message}`, 'error'); return null; }
}

// #787: a trip this person may change: no scenario using it is read-only for them.
function tripEditableByMe(trip) {
  return !(state?.scenarios || []).some(sc => sc && trip && scenarioTripIds(sc).includes(trip.id) && isReadOnlyForMe(sc));
}

// #787: a trip copies its train set's values ("Apply test data"), so an edited
// set leaves the trips built from it as they were. Once the set is saved, the
// trips built from it as it was (same route and train number) are offered the
// set as saved, after a confirmation; Save & Apply keeps the change.
function offerTripUpdateFromTrain(before, saved) {
  if (!state || !Array.isArray(state.tripRequirements)) return;
  const after = OscarTripApply.resourceData(saved);
  const updates = OscarTripApply.tripUpdatesFromTrain(state.tripRequirements, before, after)
    .filter(u => tripEditableByMe(state.tripRequirements[u.tripIndex]));
  if (!updates.length) return;
  const tripIdxs = [...new Set(updates.map(u => u.tripIndex))];
  if (!confirm(`${tripIdxs.length} trip(s) of this data file were filled from train set "${saved.label}" as it was. Update them to the set as saved now? Save & Apply keeps the change.`)) return;
  for (const u of updates) OscarTripApply.applyTripUpdate(state.tripRequirements[u.tripIndex], u, after);
  markDirty();
  const tripIds = new Set(tripIdxs.map(i => state.tripRequirements[i].id));
  document.querySelectorAll('.scenario-detail').forEach(det => {
    if (!det.dataset.rendered) return;
    const scIdx = Number.parseInt(det.id.replace('detail-', ''), 10);
    if (scenarioTripIds(state.scenarios[scIdx]).some(id => tripIds.has(id))) reRenderScenarioDetail(scIdx);
  });
  oscarToast(`${tripIdxs.length} trip(s) updated from "${saved.label}": Save & Apply to keep it.`, 'info');
}

// Re-open a train's detail panel by resource id after a list re-render.
function reopenTrainById(id) {
  if (id == null) return;
  const trains = (wizData.resources || []).filter(r => r.resource_type === 'TRAIN');
  const tidx = trains.findIndex(r => String(r.id) === String(id));
  if (tidx < 0) return;
  const detail = document.getElementById('train-detail-' + tidx);
  if (detail && !detail.classList.contains('open')) toggleTrainDetail(tidx);
}

// Save every train whose detail panel is open/edited (rendered), in one go.
// Validates all first so a bad field blocks the batch before anything is sent.
async function wizSaveAllTrains() {
  const trains = (wizData.resources || []).filter(r => r.resource_type === 'TRAIN');
  const targets = [];
  trains.forEach((t, tidx) => {
    const detail = document.getElementById('train-detail-' + tidx);
    if (detail?.dataset.rendered) targets.push(tidx);
  });
  if (targets.length === 0) { showMsg('Open the train(s) you want to save first (click a row to expand).', false); return; }
  for (const tidx of targets) {
    if (!wizValidateTrain(tidx)) { showMsg('Fix the highlighted train fields, then Save all.', false); return; }
  }
  const savedIds = [];
  for (const tidx of targets) {
    const r = await wizSaveTrain(tidx, { rerender: false });
    if (r) savedIds.push(r.id);
  }
  renderTestDataSection(wizData.framework, wizData.resources);
  renderWizardStep2InSection();
  savedIds.forEach(reopenTrainById);
  showMsg(`✅ Saved ${savedIds.length} train${savedIds.length !== 1 ? 's' : ''}.`, true);
}

// ── Timetable Discovery (#157) ───────────────────────────────────────────────
// Reverse-engineer the train sets a sandbox actually runs: enter an O&D, OSCAR
// fires POST /trips-collection across the next N days server-side, harvests
// every leg as a service, and merges the result into the Train Resources list
// (creating new sets, appending services to existing ones — never clobbering
// manual edits). All the network + merge work happens on the server; the
// client just collects the O&D, shows a spinner, then renders the summary.

// Seed the O&D from the first existing train set, as a convenience.
function _ttSeedOD() {
  const t = (wizData.resources || []).find(r => r.resource_type === 'TRAIN');
  if (!t) return { origin: '', destination: '' };
  const d = normalizeTrainData(typeof t.data === 'string' ? JSON.parse(t.data) : (t.data || {}));
  return { origin: d.originURN || '', destination: d.destinationURN || '' };
}

function openTimetableDiscovery() {
  if (isTester) return;
  closeTimetableDiscovery();
  const seed = _ttSeedOD();
  const overlay = document.createElement('div');
  overlay.id = 'tt-discover-overlay';
  overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:9999;display:flex;align-items:flex-start;justify-content:center;padding:48px 16px;overflow:auto';
  overlay.innerHTML = `
    <div style="background:#fff;border-radius:10px;max-width:560px;width:100%;box-shadow:0 12px 40px rgba(0,0,0,.3);padding:22px 24px">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px">
        <h3 style="margin:0;font-size:17px;color:#263238">🔍 Discover timetable</h3>
        <button class="row-delete-btn" data-action="tt-discover-close" title="Close">✕</button>
      </div>
      <p style="color:#607d8b;font-size:12.5px;line-height:1.6;margin:0 0 16px">
        Enter an origin and destination. OSCAR queries the sandbox
        (<code>POST /offers</code>) across the next few days and creates/updates
        the train sets it actually runs — including the offered travel/service
        classes and ancillaries. Existing manual edits are preserved.
      </p>
      <div style="display:flex;flex-direction:column;gap:10px">
        <label style="font-size:12px;color:#455a64;font-weight:600">Origin
          <input id="tt-origin" class="param-input" data-place-lookup value="${esc(seed.origin)}" placeholder="urn:uic:stn:8500010 (or just 8500010)" style="margin-top:3px" autocomplete="off">
        </label>
        <label style="font-size:12px;color:#455a64;font-weight:600">Destination
          <input id="tt-dest" class="param-input" data-place-lookup value="${esc(seed.destination)}" placeholder="urn:uic:stn:8400058 (or just 8400058)" style="margin-top:3px" autocomplete="off">
        </label>
        <label style="font-size:12px;color:#455a64;font-weight:600">Days to scan (1–14)
          <input id="tt-days" class="param-input" type="number" min="1" max="14" value="7" style="margin-top:3px;width:90px">
        </label>
        <label style="font-size:12px;color:#455a64;font-weight:600">Search with
          <select id="tt-search-with" class="param-input param-select" style="margin-top:3px;max-width:340px">
            <option value="offers" selected>Offers (POST /offers) — default</option>
            <option value="trips-collection">Trip search (POST /trips-collection), then offers if it fails</option>
          </select>
        </label>
        <div style="font-size:11.5px;color:#78909c;line-height:1.5">Trips with 2 or 3 legs are also kept as journeys, so a pair of stations without a direct train gives you its connections.</div>
      </div>
      <div id="tt-discover-status" style="margin-top:14px;font-size:12.5px;color:#546e7a"></div>
      <div id="tt-discover-result" style="margin-top:12px"></div>
      <div style="margin-top:18px;display:flex;gap:8px;justify-content:flex-end">
        <button class="btn btn-secondary btn-sm" data-action="tt-discover-close">Cancel</button>
        <button class="btn btn-primary btn-sm" id="tt-discover-run-btn" data-action="tt-discover-run">Discover</button>
      </div>
    </div>`;
  document.body.appendChild(overlay);
  // Click outside the dialog closes it.
  overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) closeTimetableDiscovery(); });
  const o = document.getElementById('tt-origin');
  if (o) o.focus();
}

function closeTimetableDiscovery() {
  const el = document.getElementById('tt-discover-overlay');
  if (el) el.remove();
}

async function runTimetableDiscovery() {
  const originEl = document.getElementById('tt-origin');
  const destEl   = document.getElementById('tt-dest');
  const daysEl   = document.getElementById('tt-days');
  const statusEl = document.getElementById('tt-discover-status');
  const resultEl = document.getElementById('tt-discover-result');
  const runBtn   = document.getElementById('tt-discover-run-btn');
  if (!originEl || !destEl) return;

  const originURN = originEl.value.trim();
  const destinationURN = destEl.value.trim();
  const searchWith = document.getElementById('tt-search-with')?.value || 'offers';
  let days = Number.parseInt(daysEl?.value, 10);
  if (!Number.isInteger(days) || days < 1) days = 7;
  if (days > 14) days = 14;

  if (!originURN || !destinationURN) {
    statusEl.textContent = '⚠️ Enter both an origin and a destination.';
    statusEl.style.color = '#c62828';
    return;
  }

  if (resultEl) resultEl.innerHTML = '';
  statusEl.style.color = '#546e7a';
  statusEl.textContent = `⏳ Scanning the next ${days} day(s) of timetable… this can take up to ~${Math.min(days * 20, 60)}s.`;
  if (runBtn) { runBtn.disabled = true; runBtn.textContent = 'Scanning…'; }

  try {
    const res = await fetch('/v1/company/test-resources/discover-timetable', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ originURN, destinationURN, days, searchWith })
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      statusEl.style.color = '#c62828';
      statusEl.textContent = `❌ ${body.detail || body.title || ('HTTP ' + res.status)}`;
      if (Array.isArray(body.dayResults)) renderDiscoveryDays(resultEl, body.dayResults);
      return;
    }
    const s = body.summary || {};
    statusEl.style.color = '#2e7d32';
    statusEl.textContent = `✅ Found ${s.routesDiscovered || 0} route(s), ${s.servicesDiscovered || 0} service(s). Created ${s.created || 0}, updated ${s.updated || 0} train set(s)${discoveryJourneysText(body.journeys)}.`;
    renderDiscoveryResult(resultEl, body);

    // Reload + re-render ALL sections from the server so the new/updated train
    // sets appear AND the Scenarios section unlocks (it gates on train count;
    // a partial Test-Data-only refresh left it stale → "configure Test Data
    // first" even though a train now exists). #165 follow-up.
    await refreshAllSections();
  } catch (e) {
    statusEl.style.color = '#c62828';
    statusEl.textContent = `❌ Network error: ${e.message}`;
  } finally {
    if (runBtn) { runBtn.disabled = false; runBtn.textContent = 'Discover again'; }
  }
}

// #717: the train sets without operating days learn them from the provider.
async function fillMissingCalendars(el) {
  el.disabled = true;
  const label = el.textContent;
  el.textContent = 'Asking the provider…';
  try {
    const res = await fetch('/v1/company/test-resources/fill-calendars', { method: 'POST' });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) { oscarToast(`Fill missing calendars failed: ${body.detail || body.title || ('HTTP ' + res.status)}`, 'error'); return; }
    oscarToast(fillCalendarsSummary(body), (body.unresolved || []).length ? 'warn' : 'success');
    if ((body.updated || []).length) await refreshAllSections();
  } finally {
    el.disabled = false;
    el.textContent = label;
  }
}

// #717: the sentence that sums up a calendar fill.
function fillCalendarsSummary(body) {
  const updated = Array.isArray(body?.updated) ? body.updated : [];
  const unresolved = Array.isArray(body?.unresolved) ? body.unresolved : [];
  if (updated.length === 0 && unresolved.length === 0) return 'Every train set already has its operating days.';
  const done = updated.map(u => `${u.label}: ${(u.daysOfWeek || []).join(' ')}`);
  const left = unresolved.map(u => `${u.label}: ${u.reason}`);
  return [
    `${updated.length} train set(s) given their days${done.length ? ' (' + done.join('; ') + ')' : ''}.`,
    left.length ? `${unresolved.length} left as they were (${left.join('; ')}).` : '',
  ].filter(Boolean).join(' ');
}

// #715: ", 2 journey(s)" for the status line, '' when Discovery made none.
function discoveryJourneysText(journeys) {
  const n = Array.isArray(journeys?.created) ? journeys.created.length : 0;
  return n > 0 ? `, ${n} journey(s)` : '';
}

// Render the created/updated lists + per-day breakdown into the modal.
function renderDiscoveryResult(el, body) {
  if (!el) return;
  const created = body.created || [];
  const updated = body.updated || [];
  const list = (title, arr) => {
    if (!arr.length) return '';
    const items = arr.map(x => `<li>${esc(x.label || x.id)}</li>`).join('');
    return `<div style="margin-top:8px"><div style="font-size:12px;font-weight:600;color:#455a64">${esc(title)} (${arr.length})</div>
        <ul style="margin:4px 0 0;padding-left:18px;font-size:12px;color:#546e7a">${items}</ul></div>`;
  };
  el.innerHTML = list('Created train sets', created) + list('Updated train sets', updated)
    + list('Created journeys (the provider\'s connections)', body.journeys?.created || []);
  renderDiscoveryDays(el, body.dayResults || []);
}

function renderDiscoveryDays(el, dayResults) {
  if (!el || !Array.isArray(dayResults) || dayResults.length === 0) return;
  const rows = dayResults.map(d => {
    const ok = d.status >= 200 && d.status < 300;
    const icon = ok ? '✅' : '⚠️';
    const via = d.via ? ` via ${esc(d.via)}` : '';
    const errorText = d.error ? ' — ' + esc(String(d.error).slice(0, 200)) : '';
    const detail = ok ? `${d.trips || 0} trip(s), ${d.legs || 0} leg(s)${via}` : `HTTP ${esc(d.status)}${errorText}`;
    return `<tr><td style="padding:2px 8px;font-size:11.5px;color:#607d8b">${icon} ${esc(d.date)}</td><td style="padding:2px 8px;font-size:11.5px;color:#607d8b">${detail}</td></tr>`;
  }).join('');
  el.innerHTML += `<details style="margin-top:10px"><summary style="font-size:12px;color:#78909c;cursor:pointer">Per-day detail</summary>
    <table style="margin-top:6px;border-collapse:collapse">${rows}</table></details>`;
}

// ── Places cache + stop-place lookup (issue #450) ────────────────────────────
// A per-company cache of the vendor's OSDM GET /places list backs a typeahead
// on every origin/destination URN field (Timetable Discovery + Train editor).
// Manual entry still works — the lookup is purely an assist.

// Refresh the "N places cached" status line in the Test Data toolbar.
async function refreshPlacesStatus() {
  const el = document.getElementById('wiz-places-status');
  if (!el) return;
  try {
    const res = await fetch('/v1/company/places');
    if (!res.ok) { el.textContent = ''; return; }
    const b = await res.json();
    if (!b.place_count) {
      el.textContent = 'No provider places cached: the origin/destination lookup offers the stop places of your Test Data. Download places adds the provider\'s list, when it has one.';
      el.style.color = '#b0885a';
    } else {
      el.textContent = `${b.place_count} place(s) cached${b.cached_at ? ' · ' + placesAgo(b.cached_at) : ''}`;
      el.style.color = '#90a4ae';
    }
  } catch { el.textContent = ''; }
}

// Compact "x ago" for the cache timestamp. Server stores UTC "YYYY-MM-DD HH:MM:SS".
function placesAgo(ts) {
  const t = Date.parse(String(ts).replace(' ', 'T') + 'Z');
  if (Number.isNaN(t)) return String(ts);
  const secs = Math.max(0, Math.floor((Date.now() - t) / 1000));
  if (secs < 60) return 'just now';
  if (secs < 3600) return Math.floor(secs / 60) + 'm ago';
  if (secs < 86400) return Math.floor(secs / 3600) + 'h ago';
  return Math.floor(secs / 86400) + 'd ago';
}

// What a failed Download places says (#733). A provider without GET /places
// (501, 404, 405) is not an error of OSCAR's: the lookup then offers the stop
// places of Test Data.
function placesDownloadFailure(body, status) {
  const vs = body?.vendor_status;
  if ([404, 405, 501].includes(vs)) {
    return `The provider does not offer the list of stop places (GET /places answered HTTP ${vs}). The origin/destination lookup offers the stop places of your Test Data instead.`;
  }
  return `Places download failed: ${body?.detail || body?.title || ('HTTP ' + status)}`;
}

// POST /places/refresh — bulk-download from the vendor and re-render the status.
async function downloadPlaces(btn) {
  const original = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = 'Downloading…'; }
  try {
    const res = await fetch('/v1/company/places/refresh', { method: 'POST' });
    const b = await res.json().catch(() => ({}));
    if (!res.ok) {
      oscarToast(placesDownloadFailure(b, res.status), [404, 405, 501].includes(b.vendor_status) ? 'warn' : 'error');
      return;
    }
    oscarToast(`Cached ${b.place_count} stop place(s)${b.truncated ? ' (list truncated — see server log)' : ''}.`, b.place_count ? 'success' : 'warn');
    await refreshPlacesStatus();
  } catch (e) {
    oscarToast('Places download network error: ' + e.message, 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = original; }
  }
}

// Lazily attach the typeahead to a place-lookup input the first time it is
// focused. A single delegated focusin listener means we don't have to hook
// every render path that produces these inputs.
document.body.addEventListener('focusin', function(e) {
  const input = e.target;
  if (input?.matches?.('input[data-place-lookup]')) {
    attachPlaceAutocomplete(input);
  }
});

// Test Data's stop places, then the cached ones not already among them (#733),
// at most `limit` in all.
function mergePlaceLookups(local, cached, limit = 20) {
  const key = (id) => OscarJourneyPlanner.stopKey(id);
  const seen = new Set(local.map((p) => key(p.id)));
  return [...local, ...cached.filter((p) => p && !seen.has(key(p.id)))].slice(0, limit);
}

// One row of the place lookup. A Test Data place shows the train sets that use
// it, since it may have no name.
function placeLookupItemHtml(p, i, isActive) {
  const sets = p.trainSets || [];
  const more = sets.length > 2 ? ` +${sets.length - 2}` : '';
  const hint = p.fromTestData
    ? `<div style="color:#2e7d32;font-size:11px">Test Data · ${esc(sets.slice(0, 2).join(', '))}${esc(more)}</div>`
    : '';
  return `
      <div class="place-lookup-item" data-i="${esc(i)}" style="padding:6px 10px;cursor:pointer;border-bottom:1px solid #f0f3f5;${isActive ? 'background:#e8f4fb' : ''}">
        <div style="color:#263238">${esc(p.name || p.id)}</div>
        <div class="mono" style="color:#90a4ae;font-size:11px">${esc(p.id)}</div>${hint}
      </div>`;
}

function attachPlaceAutocomplete(input) {
  if (!input || input._placeAutocomplete) return;
  input._placeAutocomplete = true;

  let box = null;         // dropdown element
  let items = [];         // current result rows
  let active = -1;        // keyboard-highlighted index
  let debounceTimer = null;
  let seq = 0;            // guards against out-of-order fetch responses

  function removeBox() {
    if (box) { box.remove(); box = null; }
    items = []; active = -1;
  }

  function positionBox() {
    if (!box) return;
    const r = input.getBoundingClientRect();
    box.style.left = (window.scrollX + r.left) + 'px';
    box.style.top = (window.scrollY + r.bottom + 2) + 'px';
    box.style.width = r.width + 'px';
  }

  function render() {
    if (!items.length) { removeBox(); return; }
    if (!box) {
      box = document.createElement('div');
      box.className = 'place-lookup-box';
      box.style.cssText = 'position:absolute;z-index:10000;background:#fff;border:1px solid #cfd8dc;border-radius:6px;box-shadow:0 6px 20px rgba(0,0,0,.15);max-height:240px;overflow-y:auto;font-size:12.5px';
      document.body.appendChild(box);
    }
    box.innerHTML = items.map((p, i) => placeLookupItemHtml(p, i, i === active)).join('');
    positionBox();
    // mousedown (not click) so it fires before the input's blur closes the box.
    box.querySelectorAll('.place-lookup-item').forEach(it => {
      it.addEventListener('mousedown', (ev) => {
        ev.preventDefault();
        choose(Number.parseInt(it.dataset.i, 10));
      });
    });
  }

  function choose(i) {
    const p = items[i];
    if (!p) return;
    input.value = p.id;                 // the URN is what every consumer reads
    removeBox();
    // Fire input+change so any field with a delegated handler persists the
    // value. Guarded so our own input listener doesn't re-query for it.
    input._placeSuppress = true;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    input._placeSuppress = false;
  }

  // Test Data's own stop places come first (#733); the provider's cached
  // places follow, without the ones already listed. A failed or empty cache
  // (a provider with no GET /places) still leaves Test Data's.
  async function query(q) {
    const mySeq = ++seq;
    const local = OscarJourneyPlanner.findStopPlaces(wizData?.resources, q)
      .map((p) => ({ ...p, fromTestData: true }));
    let cached = [];
    try {
      const res = await fetch(`/v1/company/places?q=${encodeURIComponent(q)}&limit=20`);
      if (res.ok) {
        const b = await res.json();
        cached = Array.isArray(b.places) ? b.places : [];
      }
    } catch { cached = []; }
    if (mySeq !== seq) return;           // a newer keystroke superseded this one
    items = mergePlaceLookups(local, cached);
    active = -1;
    render();
  }

  input.addEventListener('input', () => {
    if (input._placeSuppress) return;
    const q = input.value.trim();
    clearTimeout(debounceTimer);
    if (q.length < 2) { removeBox(); return; }
    debounceTimer = setTimeout(() => query(q), 200);
  });

  input.addEventListener('keydown', (ev) => {
    if (!box || !items.length) return;
    if (ev.key === 'ArrowDown') { ev.preventDefault(); active = Math.min(items.length - 1, active + 1); render(); }
    else if (ev.key === 'ArrowUp') { ev.preventDefault(); active = Math.max(0, active - 1); render(); }
    else if (ev.key === 'Enter') { if (active >= 0) { ev.preventDefault(); choose(active); } }
    else if (ev.key === 'Escape') { removeBox(); }
  });

  input.addEventListener('blur', () => { setTimeout(removeBox, 150); });
  window.addEventListener('scroll', () => { if (box) positionBox(); }, true);
}

// ── Add a new unsaved train and expand it ────────────────────────────────────
function wizAddTrain() {
  const newTrain = { id: null, _unsaved: true, label: '', resource_type: 'TRAIN', data: {} };
  wizData.resources.push(newTrain);
  // Re-render, then expand the new (last) train
  renderWizardStep2InSection();
  // Re-open the data section
  const bodyData = document.getElementById('body-data');
  const toggleData = document.getElementById('toggle-data');
  if (bodyData) { bodyData.style.display = 'block'; toggleData.classList.add('open'); }
  const trains = (wizData.resources || []).filter(r => r.resource_type === 'TRAIN');
  const newIdx = trains.length - 1;
  toggleTrainDetail(newIdx);
  const detail = document.getElementById('train-detail-' + newIdx);
  if (detail) detail.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

// ── Duplicate an existing train into a new unsaved copy and expand it ─────────
// Deep-clones the source train's data + label into a fresh unsaved placeholder
// (mirrors wizAddTrain) so the user can tweak the vehicle # / times before
// saving — the common "same route, different hour" case. The copy gets a
// unique "(copy)" label and is persisted as a brand-new resource on Save Train.
function wizDuplicateTrain(tidx) {
  const trains = (wizData.resources || []).filter(r => r.resource_type === 'TRAIN');
  const src = trains[tidx];
  if (!src) return;
  const srcData = typeof src.data === 'string' ? JSON.parse(src.data) : (src.data || {});

  // Unique "(copy)" label so the list stays readable and Save doesn't collide.
  const existing = new Set(trains.map(t => t.label).filter(Boolean));
  const base = `${src.label || 'Train'} (copy)`;
  let newLabel = base;
  let suffix = 2;
  while (existing.has(newLabel)) newLabel = `${base} ${suffix++}`;

  const copy = {
    id: null,
    _unsaved: true,
    label: newLabel,
    resource_type: 'TRAIN',
    data: structuredClone(srcData)
  };
  wizData.resources.push(copy);

  // Re-render and expand the new (last) train — same flow as wizAddTrain.
  renderWizardStep2InSection();
  const bodyData = document.getElementById('body-data');
  const toggleData = document.getElementById('toggle-data');
  if (bodyData) { bodyData.style.display = 'block'; toggleData.classList.add('open'); }
  const newTrains = (wizData.resources || []).filter(r => r.resource_type === 'TRAIN');
  const newIdx = newTrains.length - 1;
  toggleTrainDetail(newIdx);
  const detail = document.getElementById('train-detail-' + newIdx);
  if (detail) detail.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

async function wizDeleteResource(id) {
  // Handle unsaved trains (no id yet) — just remove from local array
  if (!id || id === 'null') {
    const unsaved = wizData.resources.find(r => r._unsaved && !r.id);
    if (unsaved) {
      wizData.resources = wizData.resources.filter(r => r !== unsaved);
      renderWizardStep2InSection();
      const bodyData = document.getElementById('body-data');
      const toggleData = document.getElementById('toggle-data');
      if (bodyData) { bodyData.style.display = 'block'; toggleData.classList.add('open'); }
    }
    return;
  }
  // Delegate to deleteTrainResource which checks for impacted scenarios
  await deleteTrainResource(id);
}

// ── Journeys (#137) ───────────────────────────────────────────────────────
// A Journey is a reusable multi-leg itinerary: an ordered list of legs, each
// referencing a train set (#136) + a chosen service from its timetable. A
// scenario can apply a journey to fill its trip legs once, instead of typing
// every leg by hand. Stored as a JOURNEY test-resource: data = { legs: [
// { trainResourceId, serviceIndex } ] }.
function stnShort(urn) { return String(urn || '').split(':').pop() || ''; }

// Resolve one journey leg → { train, d (normalized data), svc (chosen service) }.
function journeyResolveLeg(leg) {
  if (!leg) return null;
  const train = (wizData.resources || []).find(r => String(r.id) === String(leg.trainResourceId) && r.resource_type === 'TRAIN');
  if (!train) return null;
  const d = normalizeTrainData(typeof train.data === 'string' ? JSON.parse(train.data) : (train.data || {}));
  const svc = d.services[leg.serviceIndex] || d.services[0] || {};
  return { train, d, svc };
}

function journeyData(j) {
  if (!j) return { legs: [] };
  const data = typeof j.data === 'string' ? (() => { try { return JSON.parse(j.data || '{}'); } catch (_) { return {}; } })() : (j.data || {});
  if (!Array.isArray(data.legs)) data.legs = [];
  return data;
}

// Human summary of a journey: "BAS → AMS → PAR · 2 legs · 1 transfer".
function journeySummary(j) {
  const legs = journeyData(j).legs;
  if (!legs.length) return 'no legs yet';
  const stops = [];
  legs.forEach((leg, i) => {
    const r = journeyResolveLeg(leg);
    const o = r ? stnShort(r.d.originURN) : '?';
    const dst = r ? stnShort(r.d.destinationURN) : '?';
    if (i === 0) stops.push(o || '?');
    stops.push(dst || '?');
  });
  const transfers = Math.max(0, legs.length - 1);
  return `${stops.join(' → ')}  ·  ${legs.length} leg${legs.length > 1 ? 's' : ''}  ·  ${transfers} transfer${transfers !== 1 ? 's' : ''}`;
}

// Resolve a journey into scenario trip legs (origin/destination/times/vehicle).
function journeyToTripLegs(j) {
  // One implementation, shared with the scenario copy (#540): js/trip-apply.js.
  return OscarTripApply.journeyToTripLegs(j, wizData.resources);
}

// Continuity check (#145): a journey's legs must chain — each leg should start
// where the previous ended, and depart after the previous arrives. Returns a
// list of human warnings (soft — overnight connections are legitimately
// possible, so this guides rather than blocks). Times are "HH:MM:SS±HH:MM" on a
// shared trip date, so a fixed-date parse compares them correctly.
function journeyContinuityWarnings(j) {
  const legs = journeyData(j).legs;
  const ms = (t) => {
    if (!t) return Number.NaN;
    return new Date('2000-01-01T' + t).getTime();
  };
  const warns = [];
  for (let i = 1; i < legs.length; i++) {
    const prev = journeyResolveLeg(legs[i - 1]);
    const cur  = journeyResolveLeg(legs[i]);
    if (!prev || !cur) continue;
    if (prev.d.destinationURN && cur.d.originURN && prev.d.destinationURN !== cur.d.originURN) {
      warns.push(`Leg ${i + 1} starts at ${stnShort(cur.d.originURN)} but leg ${i} ends at ${stnShort(prev.d.destinationURN)} — the legs don't connect.`);
    }
    const arr = ms(prev.svc.arrivalTime), dep = ms(cur.svc.departureTime);
    if (!Number.isNaN(arr) && !Number.isNaN(dep) && dep < arr) {
      warns.push(`Leg ${i + 1} departs ${cur.svc.departureTime} before leg ${i} arrives ${prev.svc.arrivalTime} — pick a later service (or ignore if it's an overnight connection).`);
    }
  }
  return warns;
}

// <select> of every train set × service for one journey leg.
function journeyLegPickerHtml(jidx, li, leg) {
  const trains = (wizData.resources || []).filter(r => r.resource_type === 'TRAIN');
  const sel = leg && leg.trainResourceId !== '' && leg.trainResourceId != null
    ? `${leg.trainResourceId}::${leg.serviceIndex || 0}` : '';
  const opts = ['<option value="">— pick a service for this leg —</option>'];
  trains.forEach(t => {
    const d = normalizeTrainData(typeof t.data === 'string' ? JSON.parse(t.data) : (t.data || {}));
    const route = [d.originURN, d.destinationURN].filter(Boolean).map(stnShort).join('→');
    (d.services.length ? d.services : [{}]).forEach((s, si) => {
      const v = `${t.id}::${si}`;
      // Identify the leg by its *service* (route · vehicle · departure→arrival),
      // not the train-set label — a set holds several services, so leading with
      // the set name was misleading (#141). The set name trails as context.
      const times = [s.departureTime, s.arrivalTime].filter(Boolean).join('→');
      const svc = [route, s.vehicleNumber, times].filter(Boolean).join(' · ');
      const lbl = svc ? `${svc}  ·  ${t.label || '?'}` : (t.label || '?');
      opts.push(`<option value="${esc(v)}" ${sel === v ? 'selected' : ''}>${esc(lbl)}</option>`);
    });
  });
  return `<select class="param-input param-select" data-action="journey-leg-pick" data-jidx="${esc(jidx)}" data-li="${esc(li)}" style="min-width:300px;font-size:12px">${opts.join('')}</select>`;
}

// The legs + summary body of a journey detail (re-rendered on leg edits; the
// label input lives outside this container so unsaved edits survive).
function journeyBodyHtml(jidx) {
  const journeys = (wizData.resources || []).filter(r => r.resource_type === 'JOURNEY');
  const j = journeys[jidx];
  if (!j) return '';
  const trains = (wizData.resources || []).filter(r => r.resource_type === 'TRAIN');
  const legs = journeyData(j).legs;
  const legsHtml = legs.length ? legs.map((leg, li) => `
    <div class="sub-card" style="display:flex;gap:8px;align-items:center;padding:8px 12px;margin-bottom:6px">
      <span style="font-weight:700;color:#455a64;min-width:46px">Leg ${li + 1}</span>
      ${journeyLegPickerHtml(jidx, li, leg)}
      <div style="display:flex;gap:3px;margin-left:auto">
        <button class="btn btn-sm btn-secondary" data-action="journey-move-leg" data-jidx="${esc(jidx)}" data-li="${esc(li)}" data-dir="-1" title="Move up"${li === 0 ? ' disabled' : ''}>▲</button>
        <button class="btn btn-sm btn-secondary" data-action="journey-move-leg" data-jidx="${esc(jidx)}" data-li="${esc(li)}" data-dir="1" title="Move down"${li === legs.length - 1 ? ' disabled' : ''}>▼</button>
        <button class="row-delete-btn" data-action="journey-remove-leg" data-jidx="${esc(jidx)}" data-li="${esc(li)}" title="Remove this leg">🗑</button>
      </div>
    </div>`).join('') : '<div style="color:#90a4ae;font-size:12px;padding:6px 0">No legs yet — chain the train sets this journey runs over.</div>';
  const warns = journeyContinuityWarnings(j);
  const warnHtml = warns.length
    ? `<div style="background:#fff3e0;border:1px solid #ffcc80;border-radius:6px;padding:8px 12px;margin-bottom:8px;font-size:11px;color:#e65100">⚠ ${warns.map((w) => esc(w)).join('<br>')}</div>`
    : '';
  return `
    <div style="font-size:11px;color:#78909c;margin-bottom:8px">🧭 ${esc(journeySummary(j))}</div>
    ${warnHtml}
    ${trains.length === 0
      ? '<div style="color:#e65100;font-size:12px">⚠️ Define train sets first — a journey chains existing train sets.</div>'
      : legsHtml}
    <div style="margin-top:10px">
      <button class="btn btn-secondary btn-sm" data-action="journey-add-leg" data-jidx="${esc(jidx)}"${trains.length === 0 ? ' disabled' : ''}>➕ Add leg</button>
    </div>
    <span class="field-error" id="jf-${esc(jidx)}-legs-err"></span>`;
}

function buildJourneyDetailHTML(jidx) {
  const journeys = (wizData.resources || []).filter(r => r.resource_type === 'JOURNEY');
  const j = journeys[jidx];
  if (!j) return '';
  return `
  <div class="param-section" style="margin-top:8px">
    <div class="param-section-head" data-action="toggle-param-section">🧭 Journey<span class="ps-arrow open">▶</span></div>
    <div class="param-section-body open">
    <div style="padding:12px 14px">
      <div class="param-field" style="margin-bottom:12px">
        <label class="param-label">Label <span class="param-hint">(short display name)</span></label>
        <input class="param-input" data-action="journey-label" data-jidx="${esc(jidx)}" value="${esc(j.label || '')}" placeholder="e.g. Basel → Paris via Amsterdam">
        <span class="field-error" id="jf-${esc(jidx)}-label-err"></span>
      </div>
      <div id="journey-body-${esc(jidx)}">${journeyBodyHtml(jidx)}</div>
      <div style="margin-top:14px">
        <button class="btn btn-primary btn-sm" data-action="wiz-save-journey" data-jidx="${esc(jidx)}">💾 Save Journey</button>
      </div>
    </div>
    </div>
  </div>`;
}

function reRenderJourneyBody(jidx) {
  const body = document.getElementById('journey-body-' + jidx);
  if (body) body.innerHTML = journeyBodyHtml(jidx);
}

function toggleJourneyDetail(jidx) {
  const detail = document.getElementById('journey-detail-' + jidx);
  const arrow  = document.getElementById('journey-arrow-' + jidx);
  if (!detail) return;
  if (!detail.classList.contains('open')) {
    if (!detail.dataset.rendered) {
      detail.innerHTML = buildJourneyDetailHTML(jidx);
      detail.dataset.rendered = '1';
    }
    detail.classList.add('open');
    if (arrow) arrow.classList.add('open');
  } else {
    detail.classList.remove('open');
    if (arrow) arrow.classList.remove('open');
  }
}

function wizAddJourney() {
  wizData.resources.push({ id: null, _unsaved: true, label: '', resource_type: 'JOURNEY', data: { legs: [] } });
  renderWizardStep2InSection();
  const bodyData = document.getElementById('body-data');
  const toggleData = document.getElementById('toggle-data');
  if (bodyData) { bodyData.style.display = 'block'; toggleData.classList.add('open'); }
  const journeys = (wizData.resources || []).filter(r => r.resource_type === 'JOURNEY');
  const newIdx = journeys.length - 1;
  toggleJourneyDetail(newIdx);
  const detail = document.getElementById('journey-detail-' + newIdx);
  if (detail) detail.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function wizDuplicateJourney(jidx) {
  const journeys = (wizData.resources || []).filter(r => r.resource_type === 'JOURNEY');
  const src = journeys[jidx];
  if (!src) return;
  const existing = new Set(journeys.map(x => x.label).filter(Boolean));
  const base = `${src.label || 'Journey'} (copy)`;
  let newLabel = base;
  let suffix = 2;
  while (existing.has(newLabel)) newLabel = `${base} ${suffix++}`;
  wizData.resources.push({
    id: null, _unsaved: true, label: newLabel, resource_type: 'JOURNEY',
    data: structuredClone(journeyData(src))
  });
  renderWizardStep2InSection();
  const bodyData = document.getElementById('body-data');
  const toggleData = document.getElementById('toggle-data');
  if (bodyData) { bodyData.style.display = 'block'; toggleData.classList.add('open'); }
  const after = (wizData.resources || []).filter(r => r.resource_type === 'JOURNEY');
  toggleJourneyDetail(after.length - 1);
}

function journeyAddLeg(jidx) {
  const journeys = (wizData.resources || []).filter(r => r.resource_type === 'JOURNEY');
  const j = journeys[jidx];
  if (!j) return;
  j.data = journeyData(j);
  const trains = (wizData.resources || []).filter(r => r.resource_type === 'TRAIN');
  if (trains.length === 0) return;
  // Default the new leg to the first train's first service so it is valid.
  j.data.legs.push({ trainResourceId: trains[0].id, serviceIndex: 0 });
  reRenderJourneyBody(jidx);
}

function journeyRemoveLeg(jidx, li) {
  const journeys = (wizData.resources || []).filter(r => r.resource_type === 'JOURNEY');
  const j = journeys[jidx];
  if (!j) return;
  j.data = journeyData(j);
  if (li >= 0 && li < j.data.legs.length) j.data.legs.splice(li, 1);
  reRenderJourneyBody(jidx);
}

function journeyMoveLeg(jidx, li, dir) {
  const journeys = (wizData.resources || []).filter(r => r.resource_type === 'JOURNEY');
  const j = journeys[jidx];
  if (!j) return;
  j.data = journeyData(j);
  const to = li + dir;
  if (to < 0 || to >= j.data.legs.length) return;
  const tmp = j.data.legs[li];
  j.data.legs[li] = j.data.legs[to];
  j.data.legs[to] = tmp;
  reRenderJourneyBody(jidx);
}

function journeySetLeg(jidx, li, value) {
  const journeys = (wizData.resources || []).filter(r => r.resource_type === 'JOURNEY');
  const j = journeys[jidx];
  if (!j) return;
  j.data = journeyData(j);
  const [trainResourceId, svcIdxStr] = String(value || '').split('::');
  if (!trainResourceId) { j.data.legs[li] = { trainResourceId: '', serviceIndex: 0 }; }
  else {
    const parsedId = /^\d+$/.test(trainResourceId) ? Number.parseInt(trainResourceId, 10) : trainResourceId;
    j.data.legs[li] = { trainResourceId: parsedId, serviceIndex: Number.parseInt(svcIdxStr, 10) || 0 };
  }
  reRenderJourneyBody(jidx);
}

// #813: how each outcome of a probed day is shown.
const PROBE_OUTCOMES = {
  found: { icon: '✅', text: 'offered as defined', color: '#2e7d32' },
  differences: { icon: '⚠️', text: 'a close trip differs', color: '#ef6c00' },
  notFound: { icon: '❌', text: 'not offered', color: '#c62828' },
};

// One day of a probe: its outcome and what differs.
function journeyProbeDayHtml(d) {
  const o = PROBE_OUTCOMES[d.outcome];
  const head = o
    ? `<span style="color:${o.color};font-weight:600">${o.icon} ${esc(d.date)}: ${esc(o.text)}</span> <span style="color:#78909c">(${esc(d.via)}, ${esc(d.trips)} trip(s))</span>`
    : `<span style="color:#c62828;font-weight:600">⛔ ${esc(d.date)}: no answer</span> <span style="color:#78909c">(${esc([d.via, d.error].filter(Boolean).join(', '))})</span>`;
  const diffs = (d.differences || []).map((x) => `<li>${esc(x)}</li>`).join('');
  const extra = diffs ? `<ul style="margin:2px 0 2px 18px">${diffs}</ul>` : '';
  return `<div style="margin-top:4px">${head}${extra}</div>`;
}

// #815: a trip the provider offers, with the button that keeps it when
// `keepable` (a result of Find journeys, not saved yet).
function offeredTripHtml(t, key, i, keepable) {
  const mark = t.asDefined ? ' <span style="color:#2e7d32">(as defined)</span>' : '';
  const keep = keepable
    ? `<button class="btn btn-sm btn-secondary" data-action="probe-keep-trip" data-key="${esc(key)}" data-idx="${esc(i)}" title="Store its legs as train services and make a journey of them" style="font-size:11px;padding:1px 7px;margin-left:6px">➕ Use this trip</button>`
    : '';
  return `<li style="margin:3px 0"><code>${esc(t.text)}</code>${mark}
    <span style="color:#78909c">· ${esc((t.days || []).join(' '))}</span>${keep}</li>`;
}

// #865: whether a probe found the journey offered as defined, on one day at least.
function probeOffersAsDefined(result) {
  const days = Array.isArray(result?.days) ? result.days : [];
  const trips = Array.isArray(result?.offeredTrips) ? result.offeredTrips : [];
  return days.some((d) => d.outcome === 'found') || trips.some((t) => t.asDefined);
}

// #813: the answer of a journey probe, as HTML. Every text comes from the
// provider or Test Data: always through esc(). `key` names the stored answer
// (probeResults) the "Use this trip" buttons read.
// #865: on a saved journey the provider does not offer as defined, one
// button replaces it with every trip offered; trips are not kept one by one.
function journeyProbeHtml(result, key) {
  const days = Array.isArray(result?.days) ? result.days : [];
  const trips = Array.isArray(result?.offeredTrips) ? result.offeredTrips : [];
  const saved = String(key).startsWith('j');
  const offered = trips.length
    ? `<div style="color:#546e7a;margin-top:6px">Trips the provider offers (days seen):</div><ul style="margin:2px 0 2px 18px">${trips.map((t, i) => offeredTripHtml(t, key, i, !saved)).join('')}</ul>`
    : '';
  let footer = 'Nothing is changed in Test Data until you use a trip.';
  if (saved && probeOffersAsDefined(result)) {
    footer = 'The journey is offered as defined: nothing to change.';
  } else if (saved && trips.length) {
    const count = Number(trips.length);
    footer = `<button class="btn btn-sm btn-primary" data-action="probe-replace-journey" data-key="${esc(key)}" style="font-size:12px;padding:2px 10px">🔁 Replace this journey with the ${count} trip(s) offered</button>
      <span style="margin-left:6px">Each trip becomes a journey that works; this one is removed. Nothing is changed until you confirm.</span>`;
  } else if (saved) {
    footer = 'The provider offers no trip to replace it with.';
  }
  return `<div style="margin:4px 0 8px;padding:8px 12px;background:#f5f9fc;border:1px solid #cfd8dc;border-radius:6px;font-size:12.5px;line-height:1.5">
    <div style="font-weight:700">🔎 ${esc(result?.summary || '')}</div>${days.map(journeyProbeDayHtml).join('')}${offered}
    <div style="color:#78909c;margin-top:6px">${footer}</div>
  </div>`;
}

// #815: probe answers by key ('j<index>' for a journey, 'f<index>' for a
// result of Find journeys), for the "Use this trip" buttons.
const probeResults = {};

// #813/#815: ask for a probe and draw its answer in `box`.
async function runJourneyProbe(box, key, url, body) {
  box.innerHTML = '<div style="margin:4px 0 8px;font-size:12.5px;color:#546e7a">🔎 Asking the provider… (up to 3 searches, one after the other)</div>';
  const init = body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { method: 'POST' };
  const res = await fetch(url, init);
  const answer = await res.json().catch(() => ({}));
  if (!res.ok) {
    box.innerHTML = `<div style="margin:4px 0 8px;font-size:12.5px;color:#c62828">⛔ ${esc(answer.detail || answer.title || ('HTTP ' + res.status))}</div>`;
    return;
  }
  probeResults[key] = answer;
  box.innerHTML = journeyProbeHtml(answer, key);
}

async function wizProbeJourney(jidx, id) {
  const box = document.getElementById('journey-probe-' + jidx);
  if (!box || !id) return;
  await runJourneyProbe(box, 'j' + jidx, `/v1/company/test-resources/${encodeURIComponent(id)}/probe-journey`);
}

// #815: probe a result of Find journeys, before it is made a journey.
async function journeyFinderProbe(idx) {
  const j = journeyFinderResults[idx];
  const box = document.getElementById('jf-probe-' + idx);
  if (!j || !box) return;
  await runJourneyProbe(box, 'f' + idx, '/v1/company/test-resources/probe-journey', { legs: j.legs });
}

// #815: keep a trip a probe listed: its legs become train services and a
// journey is made of them, then Test Data is read again.
async function keepProbedTrip(key, idx) {
  const trip = probeResults[key]?.offeredTrips?.[idx];
  if (!trip) return;
  const res = await fetch('/v1/company/test-resources/journey-from-trip', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ legs: trip.legs, days: trip.days }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    oscarToast(`Could not use this trip: ${body.detail || body.title || res.status}`, 'error');
    return;
  }
  const trains = (body.trainsCreated || []).length;
  const withTrains = trains ? ', with ' + trains + ' new train set(s)' : '';
  oscarToast(body.created
    ? `Journey "${body.journey.label}" made${withTrains}.`
    : `This trip is already the journey "${body.journey.label}".`, 'success');
  if (key.startsWith('f')) closeJourneyFinder();
  await refreshAllSections();
  showJourneyInTestData(body.journey.id);
}

// #868: a Test Data id from an answer: a UUID (the server makes them with
// crypto.randomUUID), else null. Only that goes into a request address.
const RESOURCE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function resourceIdOf(value) {
  const text = typeof value === 'string' ? value : '';
  return RESOURCE_ID.test(text) ? text.toLowerCase() : null;
}

// #865: replace the journey probed by every trip the provider offered, after
// a confirmation; then Test Data is read again on the first new journey.
async function replaceProbedJourney(key) {
  const result = probeResults[key];
  const id = resourceIdOf(result?.journey?.id);
  const trips = Array.isArray(result?.offeredTrips) ? result.offeredTrips : [];
  if (id === null || trips.length === 0) return;
  const name = result.journey.label || 'this journey';
  if (!confirm(`Replace "${name}" with the ${trips.length} trip(s) the provider offers?\n\nEach trip becomes a journey (its legs stored as train services); "${name}" is removed. Its train sets stay.`)) return;
  const res = await fetch(`/v1/company/test-resources/${id}/replace-journey`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ trips: trips.map((t) => ({ legs: t.legs, days: t.days })) }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    oscarToast(`Could not replace the journey: ${body.detail || body.title || res.status}`, 'error');
    return;
  }
  const made = (body.journeys || []).filter((j) => j.created).length;
  oscarToast(`"${name}" replaced: ${made} journey(s) made, ${(body.journeys || []).length - made} already there.`, 'success');
  delete probeResults[key];
  await refreshAllSections();
  const first = (body.journeys || [])[0];
  if (first) showJourneyInTestData(first.id);
}

// Open Test Data on the journey `id`: the section is drawn closed.
function showJourneyInTestData(id) {
  const journeys = (wizData.resources || []).filter(r => r.resource_type === 'JOURNEY');
  const jidx = journeys.findIndex(j => j.id === id);
  renderWizardStep2InSection();
  const row = document.querySelector(`[data-action="toggle-journey-detail"][data-jidx="${jidx}"]`);
  const section = row?.closest('.fw-section-body');
  if (section) {
    section.classList.add('open');
    section.previousElementSibling?.classList.add('open');
  }
  if (row) row.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

async function wizSaveJourney(jidx) {
  const journeys = (wizData.resources || []).filter(r => r.resource_type === 'JOURNEY');
  const j = journeys[jidx];
  if (!j) return;
  const detail = document.getElementById('journey-detail-' + jidx);
  const labelEl = detail?.querySelector('[data-action="journey-label"]');
  const label = labelEl ? labelEl.value.trim() : (j.label || '');
  const legs = journeyData(j).legs.filter(l => l && l.trainResourceId !== '' && l.trainResourceId != null);

  const labelErr = document.getElementById(`jf-${jidx}-label-err`);
  const legsErr  = document.getElementById(`jf-${jidx}-legs-err`);
  if (labelErr) { labelErr.textContent = ''; labelErr.classList.remove('show'); }
  if (legsErr)  { legsErr.textContent = '';  legsErr.classList.remove('show'); }
  let ok = true;
  if (!label) { if (labelErr) { labelErr.textContent = 'Label is required.'; labelErr.classList.add('show'); } ok = false; }
  if (legs.length === 0) { if (legsErr) { legsErr.textContent = 'Add at least one leg (a train set + service).'; legsErr.classList.add('show'); } ok = false; }
  if (!ok) return;

  const data = { legs };
  const isNew = !j.id || j._unsaved;
  try {
    const url    = isNew ? '/v1/company/test-resources' : `/v1/company/test-resources/${j.id}`;
    const method = isNew ? 'POST' : 'PUT';
    const res = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label, resource_type: 'JOURNEY', data })
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      oscarToast(`Failed to save journey: ${err.detail || err.title || res.status}`, 'error');
      return;
    }
    const saved = await res.json();
    const idx = wizData.resources.indexOf(j);
    if (idx !== -1) wizData.resources[idx] = saved; else wizData.resources.push(saved);
    showMsg(`✅ Journey "${label}" saved.`, true);
    // Local re-render + re-open (keep the panel expanded after save, #141).
    renderTestDataSection(wizData.framework, wizData.resources);
    renderWizardStep2InSection();
    reopenJourneyById(saved.id);
  } catch (e) { oscarToast(`Network error: ${e.message}`, 'error'); }
}

// Re-open a journey's detail panel by resource id after a list re-render.
function reopenJourneyById(id) {
  if (id == null) return;
  const journeys = (wizData.resources || []).filter(r => r.resource_type === 'JOURNEY');
  const jidx = journeys.findIndex(r => String(r.id) === String(id));
  if (jidx < 0) return;
  const detail = document.getElementById('journey-detail-' + jidx);
  if (detail && !detail.classList.contains('open')) toggleJourneyDetail(jidx);
}

async function wizDeleteJourney(id) {
  // Unsaved journey (no id) — drop locally.
  if (!id || id === 'null') {
    const unsaved = wizData.resources.find(r => r._unsaved && !r.id && r.resource_type === 'JOURNEY');
    if (unsaved) {
      wizData.resources = wizData.resources.filter(r => r !== unsaved);
      renderWizardStep2InSection();
      const bodyData = document.getElementById('body-data');
      const toggleData = document.getElementById('toggle-data');
      if (bodyData) { bodyData.style.display = 'block'; toggleData.classList.add('open'); }
    }
    return;
  }
  const j = (wizData.resources || []).find(r => String(r.id) === String(id) && r.resource_type === 'JOURNEY');
  if (!j) return;
  // Journeys are copied into a scenario's legs at apply-time (not referenced),
  // so deleting one cannot orphan a scenario — a plain confirm is enough.
  if (!confirm(`Delete journey "${j.label || id}"?`)) return;
  try {
    const res = await fetch(`/v1/company/test-resources/${id}`, { method: 'DELETE' });
    if (!res.ok) { oscarToast(`Failed to delete journey: ${res.status}`, 'error'); return; }
    wizData.resources = wizData.resources.filter(r => r !== j);
    await refreshAllSections();
  } catch (e) { oscarToast(`Network error: ${e.message}`, 'error'); }
}

// ── Find journeys among the defined trains (#711) ─────────────────────────────
// A small journey planner: chains the train sets already in Test Data into
// journeys of 2 or 3 legs (js/journey-planner.js). Nothing is asked of the
// provider. A result becomes an unsaved journey, opened for review.
let journeyFinderResults = [];

function openJourneyFinder() {
  if (isTester) return;
  closeJourneyFinder();
  journeyFinderResults = [];
  const d = OscarJourneyPlanner.DEFAULTS;
  const overlay = document.createElement('div');
  overlay.id = 'jf-overlay';
  overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:9999;display:flex;align-items:flex-start;justify-content:center;padding:48px 16px;overflow:auto';
  overlay.innerHTML = `
    <div style="background:#fff;border-radius:10px;max-width:680px;width:100%;box-shadow:0 12px 40px rgba(0,0,0,.3);padding:22px 24px">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px">
        <h3 style="margin:0;font-size:17px;color:#263238">🔎 Find journeys</h3>
        <button class="row-delete-btn" data-action="jf-close" title="Close">✕</button>
      </div>
      <p style="color:#607d8b;font-size:12.5px;line-height:1.6;margin:0 0 16px">
        Chains the train sets of Test Data into journeys with transfers.
        Only the trains defined here are used; the provider is not asked.
        Add trains by hand or with <b>Discover timetable</b> first.
      </p>
      <div style="display:flex;flex-direction:column;gap:10px">
        <label style="font-size:12px;color:#455a64;font-weight:600">Origin
          <input id="jf-origin" class="param-input" data-place-lookup placeholder="a stop place name, or urn:uic:stn:5457076" style="margin-top:3px" autocomplete="off">
        </label>
        <label style="font-size:12px;color:#455a64;font-weight:600">Destination
          <input id="jf-dest" class="param-input" data-place-lookup placeholder="a stop place name, or urn:uic:stn:5433295" style="margin-top:3px" autocomplete="off">
        </label>
        <div style="display:flex;gap:14px;flex-wrap:wrap">
          <label style="font-size:12px;color:#455a64;font-weight:600">Legs
            <select id="jf-legs" class="param-input param-select" style="margin-top:3px;width:120px">
              <option value="2">2 only</option>
              <option value="3" selected>2 or 3</option>
            </select>
          </label>
          <label style="font-size:12px;color:#455a64;font-weight:600">Minimum transfer (min)
            <input id="jf-min" class="param-input" type="number" min="0" max="1440" value="${esc(d.minTransferMinutes)}" style="margin-top:3px;width:90px">
          </label>
          <label style="font-size:12px;color:#455a64;font-weight:600">Maximum wait (min)
            <input id="jf-max" class="param-input" type="number" min="0" max="1440" value="${esc(d.maxWaitMinutes)}" style="margin-top:3px;width:90px">
          </label>
        </div>
      </div>
      <div id="jf-status" style="margin-top:14px;font-size:12.5px;color:#546e7a"></div>
      <div id="jf-result" style="margin-top:12px"></div>
      <div style="margin-top:18px;display:flex;gap:8px;justify-content:flex-end">
        <button class="btn btn-secondary btn-sm" data-action="jf-close">Close</button>
        <button class="btn btn-primary btn-sm" data-action="jf-run">Search</button>
      </div>
    </div>`;
  document.body.appendChild(overlay);
  overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) closeJourneyFinder(); });
  const o = document.getElementById('jf-origin');
  if (o) o.focus();
}

function closeJourneyFinder() {
  const el = document.getElementById('jf-overlay');
  if (el) el.remove();
}

// "09:10:00+02:00" → "09:10": the offset is the same on every leg in practice.
function journeyFinderClock(t) { return String(t || '').slice(0, 5); }

function journeyFinderStepHtml(s) {
  return `<div style="font-size:12px;color:#37474f;padding:2px 0">
    🚆 ${esc(journeyFinderClock(s.departureTime))} ${esc(stnShort(s.originURN))} → ${esc(journeyFinderClock(s.arrivalTime))} ${esc(stnShort(s.destinationURN))}
    <span style="color:#78909c">· ${esc(s.vehicleNumber || '?')} · ${esc(s.label || '')}</span>
  </div>`;
}

function journeyFinderResultHtml(j, i) {
  const waits = j.waits.map((w, k) => `${stnShort(j.via[k])} ${w} min`).join(', ');
  const days = j.days === null ? 'every day' : j.days.join(' ');
  return `<div class="sub-card" style="padding:8px 12px;margin-bottom:6px">
    <div style="display:flex;align-items:center;gap:8px;margin-bottom:4px">
      <b style="font-size:12.5px;color:#263238">${esc(journeyFinderClock(j.departureTime))} → ${esc(journeyFinderClock(j.arrivalTime))}</b>
      <span style="font-size:11px;color:#78909c">${esc(j.durationMinutes)} min · ${esc(j.legs.length)} legs · transfer ${esc(waits)} · ${esc(days)}</span>
      <button class="btn btn-secondary btn-sm" data-action="jf-probe" data-idx="${esc(i)}" title="Ask the provider whether it offers this journey (trip search, next 3 operating days)" style="margin-left:auto">🔎 Probe</button>
      <button class="btn btn-secondary btn-sm" data-action="jf-create" data-idx="${esc(i)}">➕ Create journey</button>
    </div>
    ${j.steps.map(journeyFinderStepHtml).join('')}
    <div id="jf-probe-${esc(i)}"></div>
  </div>`;
}

// What a search of Find journeys says (#730): when it ran and with what, what
// it found, and, when it found nothing, why. One line per entry.
function journeyFinderSummary(plan, q) {
  const legs = q.maxLegs === 2 ? '2 legs' : '2 or 3 legs';
  const lines = [`Searched at ${q.at}: ${q.origin || '?'} → ${q.destination || '?'}, ${legs}, transfer ${q.minTransfer}–${q.maxWait} min.`];
  if (plan.error) {
    lines.push(plan.error);
    return lines;
  }
  const st = plan.stats || {};
  if (plan.journeys.length > 0) {
    const shown = plan.total > plan.journeys.length ? ` (the ${plan.journeys.length} shortest of ${plan.total})` : '';
    lines.push(`${plan.total} journey(s) found${shown}.`);
  } else {
    lines.push(...journeyFinderEmptyReasons(st, q));
  }
  if (st.unsavedTrainSets) lines.push(`${st.unsavedTrainSets} train set(s) not saved yet were not used: click Save Train first.`);
  if (plan.truncated) lines.push('The search stopped early: some journeys may be missing.');
  return lines;
}

// Why a search found no journey (#730), from planJourneys().stats.
function journeyFinderEmptyReasons(st, q) {
  if (!st.services) return ['No journey found: Test Data has no saved train set with timed services.'];
  const among = `among the ${st.services} services of ${st.trainSets} saved train set(s)`;
  const reasons = [];
  if (!st.fromOrigin) reasons.push(`No journey found: no train service leaves ${q.origin} ${among}. A train set from a nearby station has another stop place code.`);
  if (!st.toDestination) reasons.push(`No journey found: no train service reaches ${q.destination} ${among}.`);
  if (st.fromOrigin && st.toDestination) {
    reasons.push(`No journey found: ${st.fromOrigin} service(s) leave the origin and ${st.toDestination} reach the destination, but none connect within the transfer limits. Add the trains in between, or allow a longer wait.`);
  }
  return reasons;
}

function runJourneyFinder() {
  const val = (id) => document.getElementById(id)?.value ?? '';
  const status = document.getElementById('jf-status');
  const result = document.getElementById('jf-result');
  if (!status || !result) return;
  const query = {
    origin: val('jf-origin').trim(),
    destination: val('jf-dest').trim(),
    maxLegs: Number(val('jf-legs')),
    minTransfer: Number(val('jf-min')),
    maxWait: Number(val('jf-max')),
    at: new Date().toLocaleTimeString(),
  };
  const plan = OscarJourneyPlanner.planJourneys(wizData.resources, query.origin, query.destination, {
    maxLegs: query.maxLegs,
    minTransferMinutes: query.minTransfer,
    maxWaitMinutes: query.maxWait,
  });
  journeyFinderResults = plan.journeys;
  result.innerHTML = plan.journeys.map(journeyFinderResultHtml).join('');
  status.style.whiteSpace = 'pre-line';
  status.textContent = journeyFinderSummary(plan, query).join('\n');
  // A short highlight, so that a search giving the same answer as the last
  // one still shows it ran.
  status.style.transition = 'none';
  status.style.background = '#fff8e1';
  requestAnimationFrame(() => {
    status.style.transition = 'background 1.2s';
    status.style.background = 'transparent';
  });
}

function journeyFinderCreate(idx) {
  const j = journeyFinderResults[idx];
  if (!j) return;
  const first = j.steps[0];
  const last = j.steps.at(-1);
  const label = `${stnShort(first.originURN)} → ${stnShort(last.destinationURN)} via ${j.via.map(stnShort).join(', ')} (${journeyFinderClock(j.departureTime)})`;
  closeJourneyFinder();
  wizData.resources.push({ id: null, _unsaved: true, label, resource_type: 'JOURNEY', data: { legs: structuredClone(j.legs) } });
  renderWizardStep2InSection();
  const bodyData = document.getElementById('body-data');
  const toggleData = document.getElementById('toggle-data');
  if (bodyData) { bodyData.style.display = 'block'; toggleData.classList.add('open'); }
  const journeys = (wizData.resources || []).filter(r => r.resource_type === 'JOURNEY');
  toggleJourneyDetail(journeys.length - 1);
  const detail = document.getElementById('journey-detail-' + (journeys.length - 1));
  // The Journeys section is drawn closed: open it, or the new journey is hidden.
  const section = detail?.closest('.fw-section-body');
  if (section) {
    section.classList.add('open');
    section.previousElementSibling?.classList.add('open');
  }
  if (detail) detail.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  oscarToast('Journey created — check it and click Save Journey.', 'success');
}

// ── Wizard navigation (now section-local) ─────────────────────────────────────
async function wizNext() {
  // No longer used for modal navigation — kept for compatibility
  if (wizStep === 1) {
    await saveFrameworkFromSection();
  }
}

function wizBack() {
  // No longer used — navigation is per-section
}

function wizClose() {
  // No longer used — sections are always visible
}

function wizShowDone() {
  // No longer used — scenario creation feedback is inline
}

// ── Step 3: Scenario Creation ─────────────────────────────────────────────────

function wizInitScenario() {
  const fw = wizData.framework || emptyFramework();
  const sf = fw.salesFlows || ['SALE'];

  // First available type
  let firstType = 'SALE';
  if (!sf.includes('SALE')) {
    if (sf.some(f => f.startsWith('REFUND'))) firstType = 'REFUND';
    else if (sf.some(f => f.startsWith('EXCHANGE'))) firstType = 'EXCHANGE';
  }

  // Initial pax counts
  const passengers = {};
  (fw.passengerTypes || ['ADULT']).forEach(t => { passengers[t] = 0; });
  if (passengers.ADULT !== undefined) passengers.ADULT = 1;

  wizScenario = {
    type:               firstType,
    subType:            null,
    action:             'PATCH',
    desiredFlexibility: fw.offerCriteria?.flexibilities?.[0] || 'FULL_FLEXIBLE',
    customCode:         '',    // optional user-typed name that overrides the auto-generated scenario code
    passengerGender:    {},    // per-type default gender applied at generation: { ADULT: 'X'|'MALE'|'FEMALE', ... }
    overruleCode:       null,
    trainResourceId:    null,
    journeyResourceId:  null,   // #143 — when set, the scenario is a multi-leg journey
    tripType:           'SPECIFICATION',
    originURN:          '',
    destinationURN:     '',
    passengers,
    // Per OSDM spec, every offer-search criterion is OPTIONAL. By default a new
    // scenario sends ONLY the trip (origin + destination + departure date) and
    // NO offer criteria — an empty offerSearchCriteria, so the vendor returns
    // its full default offer. The tester ticks any criterion in the wizard to
    // constrain the search. (#172 — framework offer-criteria defaults are no
    // longer auto-applied; they remain selectable in the wizard.)
    requestedOfferParts: [],
    serviceClasses:      [],
    travelClasses:       [],
    flexibilities:       [],
    offerMode:           '',
    currency:            '',
    fulfillmentTypes:    fw.fulfillment?.types ? [...fw.fulfillment.types] : ['ETICKET'],
    fulfillmentMedia:    fw.fulfillment?.media ? [...fw.fulfillment.media] : ['PDF_A4']
  };
}

function renderWizardStep3() {
  const fw = wizData.framework || emptyFramework();
  const sf = fw.salesFlows || ['SALE'];
  const sc = wizScenario;

  const hasType = {
    SALE:     true,    // SALE is always available — it's the basic booking flow
    REFUND:   sf.some(f => f.startsWith('REFUND')),
    EXCHANGE: sf.some(f => f.startsWith('EXCHANGE'))
  };

  const trains = (wizData.resources || []).filter(r => r.resource_type === 'TRAIN');

  // Sub-type options (Full/Partial/IROPS) for REFUND/EXCHANGE
  const subTypeOpts = sc.type !== 'SALE' ? `
  <div class="fw-subsection-label" style="margin-bottom:8px">Operation type</div>
  <div class="sub-type-row">
    ${[
      {v:'FULL',    icon:'💯', lbl:'Full',    desc: sc.type==='REFUND'?'Full reimbursement':'Full rebooking'},
      {v:'PARTIAL', icon:'✂️', lbl:'Partial', desc: sc.type==='REFUND'?'Partial amount':'Partial change'},
      {v:'IROPS',   icon:'⚡', lbl:'IROPS',   desc:'Irregular operations'}
    ].filter(o => sf.includes(`${sc.type}_${o.v}`))
     .map(o => `<div class="sub-type-opt${sc.subType===o.v?' selected':''}" data-action="wiz-sub-type" data-val="${o.v}">
        <div>${o.icon}</div>
        <div style="font-size:12px;font-weight:700;color:#1a2e40;margin-top:4px">${o.lbl}</div>
        <div style="font-size:10px;color:#90a4ae;margin-top:2px">${o.desc}</div>
      </div>`).join('')}
  </div>` : '';

  // Action selector (only for REFUND/EXCHANGE)
  const actionRow = sc.type !== 'SALE' ? `
  <div class="s3-action-row">
    <span style="font-size:12px;font-weight:700;color:#455a64;text-transform:uppercase;letter-spacing:.3px">HTTP Action:</span>
    ${['PATCH','DELETE'].map(a =>
      `<div class="pill${sc.action===a?' selected':''}" data-action="wiz-action" data-val="${a}">${a}</div>`).join('')}
  </div>` : '';

  // Train dropdown
  const trainOpts = trains.length === 0
    ? '<option value="">— No trains defined — go to Step 2 first —</option>'
    : ['<option value="">— Select a train —</option>',
        ...trains.map(t => {
          const d = normalizeTrainData(typeof t.data === 'string' ? JSON.parse(t.data) : (t.data || {}));
          const route = [d.originURN, d.destinationURN].filter(Boolean).join('→');
          const hint = route || `${d.services.length} svc`;
          return `<option value="${esc(t.id)}" ${sc.trainResourceId===t.id?'selected':''}>${esc(t.label||t.id)}${hint?' ('+esc(hint)+')':''}</option>`;
        })].join('');

  // Selected train detail card
  let trainDetail = '';
  if (sc.trainResourceId) {
    const tr = trains.find(t => t.id === sc.trainResourceId);
    if (tr) {
      const d = normalizeTrainData(typeof tr.data === 'string' ? JSON.parse(tr.data) : (tr.data || {}));
      const svcList = d.services.length
        ? d.services.map(s => `${esc(s.vehicleNumber||'?')} ${esc(s.departureTime||'')}→${esc(s.arrivalTime||'')}`).join('<br>')
        : '—';
      trainDetail = `<div class="train-sel-detail open" style="margin-top:10px">
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;font-size:12px">
          <div><span class="param-label">Route</span><br><code style="font-size:11px">${esc(d.originURN||'?')} → ${esc(d.destinationURN||'?')}</code></div>
          <div><span class="param-label">Services (${d.services.length})</span><br><code style="font-size:11px">${svcList}</code></div>
        </div>
        <div style="margin-top:8px;font-size:11px;color:#78909c">
          Travel classes: ${esc((d.travelClasses||[]).join(', '))||'—'} &nbsp;·&nbsp;
          Service classes: ${esc((d.serviceClasses||[]).join(', '))||'—'}
        </div>
      </div>`;
    }
  }

  // Journey selector (#143) — pick a saved multi-leg journey instead of a single
  // train. When set, the scenario is generated as a SPECIFICATION from the
  // journey's legs, and the single-train controls below are hidden.
  const journeys = (wizData.resources || []).filter(r => r.resource_type === 'JOURNEY');
  const journeyOpts = ['<option value="">— none (use a single train below) —</option>',
    ...journeys.map(j => `<option value="${esc(j.id)}" ${String(sc.journeyResourceId) === String(j.id) ? 'selected' : ''}>${esc(j.label || j.id)} — ${esc(journeySummary(j))}</option>`)
  ].join('');
  const selJourney = sc.journeyResourceId ? journeys.find(j => String(j.id) === String(sc.journeyResourceId)) : null;
  const journeyLegList = selJourney ? journeyData(selJourney).legs.map((leg, i) => {
    const r = journeyResolveLeg(leg);
    return r ? `${i + 1}. ${esc(stnShort(r.d.originURN))}→${esc(stnShort(r.d.destinationURN))} ${esc(r.svc.vehicleNumber || '')}` : `${i + 1}. ?`;
  }).join(' &nbsp; ') : '';
  const journeyDetail = selJourney ? `<div class="train-sel-detail open" style="margin-top:10px">
      <div style="font-size:12px"><span class="param-label">Journey (multi-leg → SPECIFICATION)</span><br><code style="font-size:11px">🧭 ${esc(journeySummary(selJourney))}</code></div>
      <div style="margin-top:6px;font-size:11px;color:#78909c">Legs: ${journeyLegList}</div>
    </div>` : '';

  // Passenger counters — each human type also gets a default-gender picker.
  // The chosen gender is applied to every passenger of that type when the
  // scenario is generated. Per-passenger gender can still be refined later
  // in the scenario detail row.
  const paxRows = Object.entries(sc.passengers).map(([type, count]) => {
    const isHuman = WIZ_HUMAN_PAX_TYPES.includes(type);
    const range = isHuman
      ? (fw.passengerAgeRanges?.[type] || WIZ_PAX_DEFAULT_AGES[type] || {min:18,max:99})
      : null;
    const ageHint = range ? `Age ${range.min}–${range.max}` : '&nbsp;';
    const abbr = WIZ_PAX_ABBREV[type] || type.slice(0,3);
    // Default to an empty string ("None") when the user hasn't picked a
    // value — the gender field is then omitted entirely from requests,
    // rather than sending an unvalidated default. Existing stored values
    // (MALE, FEMALE, X) still match their corresponding option.
    const g = sc.passengerGender?.[type] || '';
    let genderSelect = '';
    if (isHuman) {
      genderSelect = `
      <select class="param-input param-select" style="max-width:130px;font-size:12px;margin-right:6px"
        data-action="wiz-pax-gender" data-type="${type}" title="Default gender applied to every ${esc(type.replaceAll('_',' '))} generated — 'None' omits the field from offer requests">
        <option value=""       ${!g                ?'selected':''}>— None (omit) —</option>
        <option value="MALE"   ${g==='MALE'        ?'selected':''}>Male</option>
        <option value="FEMALE" ${g==='FEMALE'      ?'selected':''}>Female</option>
        <option value="X"      ${g==='X'           ?'selected':''}>X (legacy)</option>
      </select>`;
    }
    return `<div class="pax-counter-row">
      <span class="pax-counter-label">${esc(type.replaceAll('_',' '))} <small style="font-weight:400;color:#90a4ae;letter-spacing:0">(${abbr})</small></span>
      <span class="pax-counter-age">${ageHint}</span>
      <div class="pax-counter-ctrl">
        ${genderSelect}
        <button class="pax-counter-btn" data-action="wiz-pax" data-type="${type}" data-delta="-1">−</button>
        <span class="pax-counter-val" id="pax-val-${type}">${count}</span>
        <button class="pax-counter-btn" data-action="wiz-pax" data-type="${type}" data-delta="1">+</button>
      </div>
    </div>`;
  }).join('');

  // Offer search criteria are free request filters — a scenario must be able to
  // request ANY OSDM master-list value (incl. travel/service classes the train
  // or system-under-test doesn't support), so non-happy-flow scenarios can be
  // authored (#155). Options are the full enum; the train/framework values are
  // only defaults (seeded into sc.* elsewhere), never a restriction. Union with
  // whatever's already selected as a safety net.
  const availSC = [...new Set([...WIZ_SERVICE_CLASSES, ...(sc.serviceClasses || [])])];
  const availTC = [...new Set([...WIZ_TRAVEL_CLASSES,  ...(sc.travelClasses  || [])])];

  // Pieces of the trip block below, worked out here so that the template has no condition inside a condition.
  const specPill   = sc.tripType === 'SPECIFICATION' ? ' selected' : '';
  const searchPill = sc.tripType === 'SEARCH' ? ' selected' : '';
  const tripModeHint = sc.tripType === 'SPECIFICATION'
    ? '📋 <b>SPECIFICATION</b>: exact trip (vehicle, route, times) sent to the API'
    : '🔍 <b>SEARCH</b>: origin/destination/date criteria sent — API finds matching trips';
  const noTrainsWarning = trains.length === 0
    ? `<div style="margin-top:10px;font-size:12px;color:#e65100">⚠️ No trains defined. <a href="#" data-action="goto-section2" style="color:#0090D4">Go to Section 2</a> to add trains first.</div>`
    : '';

  document.getElementById('wizard-body').innerHTML = `
  <p style="color:#546e7a;font-size:13px;line-height:1.6;margin-bottom:4px">
    Configure the scenario parameters. The full data file entry will be generated automatically and added to your test configuration.
  </p>

  <!-- A. Scenario Definition -->
  <div class="fw-section">
    <div class="fw-section-head open" data-action="fw-toggle">🎯 Scenario Definition<span class="fw-toggle-icon">▶</span></div>
    <div class="fw-section-body open">
      <div class="fw-subsection-label" style="margin-bottom:10px">Scenario type</div>
      <div class="scen-type-cards">
        <div class="scen-type-card${sc.type==='SALE'?' selected':''}${!hasType.SALE?' disabled':''}" data-action="wiz-scen-type" data-val="SALE">
          <div class="scen-type-card-icon">🎫</div>
          <div class="scen-type-card-label">Sale</div>
          <div class="scen-type-card-desc">Search, book &amp; fulfil</div>
        </div>
        <div class="scen-type-card${sc.type==='REFUND'?' selected':''}${!hasType.REFUND?' disabled':''}" data-action="wiz-scen-type" data-val="REFUND">
          <div class="scen-type-card-icon">↩️</div>
          <div class="scen-type-card-label">Refund</div>
          <div class="scen-type-card-desc">After-sales reimbursement</div>
        </div>
        <div class="scen-type-card${sc.type==='EXCHANGE'?' selected':''}${!hasType.EXCHANGE?' disabled':''}" data-action="wiz-scen-type" data-val="EXCHANGE">
          <div class="scen-type-card-icon">🔄</div>
          <div class="scen-type-card-label">Exchange</div>
          <div class="scen-type-card-desc">After-sales rebooking</div>
        </div>
      </div>
      ${subTypeOpts}
      ${actionRow}
      <div style="display:flex;gap:16px;flex-wrap:wrap;margin-bottom:12px">
        <div class="param-field" style="min-width:180px">
          <label class="param-label">Desired flexibility</label>
          <select class="param-input param-select" data-action="wiz-flexibility">
            ${fwFilter(WIZ_FLEXIBILITIES, fw.offerCriteria?.flexibilities).map(f=>`<option value="${esc(f)}" ${sc.desiredFlexibility===f?'selected':''}>${esc(f.replaceAll('_',' '))}</option>`).join('')}
          </select>
        </div>
        ${(() => {
          // Overrule code: only meaningful when the scenario is IROPS. Shown
          // only when the user has picked the IROPS sub-type (which itself is
          // gated by fw.salesFlows including REFUND_IROPS / EXCHANGE_IROPS).
          // Options come from fw.iropsCodes.<type> — not the former hard-coded
          // pair of PAYMENT_FAILURE / DISRUPTION.
          if (sc.subType !== 'IROPS') return '';
          const codes = fwIropsCodesFor(sc.type);
          return `
        <div class="param-field" style="min-width:180px">
          <label class="param-label">Overrule code <span class="param-hint">(IROPS reason)</span></label>
          <select class="param-input param-select" data-action="wiz-overrule">
            <option value="">— none —</option>
            ${codes.map(c => `<option value="${esc(c)}" ${sc.overruleCode===c?'selected':''}>${esc(c.replaceAll('_',' '))}</option>`).join('')}
          </select>
          ${codes.length === 0 ? '<div style="font-size:11px;color:#e65100;margin-top:4px">⚠ No IROPS codes configured in Framework Step 1.</div>' : ''}
        </div>`;
        })()}
      </div>
      <div class="code-preview">
        <span class="code-preview-label">Scenario code:</span>
        <span id="s3-code-preview" style="letter-spacing:.5px">${esc(wizGenCode())}</span>
      </div>
      <div style="margin-top:10px;display:flex;align-items:center;gap:10px;flex-wrap:wrap">
        <label class="param-label" style="margin:0;min-width:120px">Custom name <span class="param-hint">(optional)</span></label>
        <input class="param-input" type="text" id="wiz-custom-code-input"
          style="flex:1;min-width:240px;font-family:'Consolas','Monaco','Courier New',monospace;letter-spacing:.5px"
          placeholder="Leave empty to use the auto-generated code above"
          value="${esc(sc.customCode || '')}"
          data-action="wiz-custom-code">
      </div>
      <div style="font-size:11px;color:#90a4ae;margin-top:4px;padding-left:130px">
        When filled, this overrides the auto-generated code. Input is normalised to uppercase and underscores.
      </div>
    </div>
  </div>

  <!-- B. Train / Trip -->
  <div class="fw-section">
    <div class="fw-section-head open" data-action="fw-toggle">🚆 Train / Trip Selection<span class="fw-toggle-icon">▶</span></div>
    <div class="fw-section-body open">
      ${journeys.length ? `
      <div class="param-field" style="margin-bottom:12px">
        <label class="param-label">Select a Journey <span class="param-hint">(multi-leg — overrides the single train below)</span></label>
        <select class="param-input param-select" data-action="wiz-select-journey">${journeyOpts}</select>
        ${journeyDetail}
      </div>` : ''}
      ${sc.journeyResourceId ? '' : `
      <div style="display:flex;align-items:center;gap:16px;margin-bottom:12px;flex-wrap:wrap">
        <div>
          <div class="param-label" style="margin-bottom:4px">Trip search mode</div>
          <div style="display:flex;gap:6px">
            <div class="pill${specPill}" data-action="wiz-trip-type" data-val="SPECIFICATION" title="Use exact train details (vehicle number, times, route)">📋 SPECIFICATION</div>
            <div class="pill${searchPill}" data-action="wiz-trip-type" data-val="SEARCH" title="Search by origin/destination/date — train used for route data only">🔍 SEARCH</div>
          </div>
        </div>
        <div style="font-size:11px;color:#90a4ae;max-width:340px;line-height:1.5;align-self:flex-end;padding-bottom:2px">
          ${tripModeHint}
        </div>
      </div>
      <div class="param-field">
        <label class="param-label">Select train resource <span class="param-hint">(provides route &amp; time data)</span></label>
        <select class="param-input param-select" id="s3-train-sel" data-action="wiz-select-train">
          ${trainOpts}
        </select>
      </div>
      ${trainDetail}
      ${noTrainsWarning}

      ${(() => {
        // Determine if the selected train already provides both URNs
        const selTrain = sc.trainResourceId ? trains.find(t => t.id === sc.trainResourceId) : null;
        let td = {};
        if (selTrain) td = typeof selTrain.data === 'string' ? JSON.parse(selTrain.data) : (selTrain.data || {});
        const trainHasOrigin      = !!(td.originURN);
        const trainHasDestination = !!(td.destinationURN);
        const trainHasRoute       = trainHasOrigin && trainHasDestination;

        if (trainHasRoute) {
          // Route is already shown in the train detail card above — no need for extra inputs
          return '';
        }

        // No train selected, or train is missing URN(s): show editable fields
        const needsOrigin      = !trainHasOrigin;
        const needsDestination = !trainHasDestination;
        const isSearch         = sc.tripType === 'SEARCH';
        const requiredMark     = isSearch ? ' <span style="color:#c62828">*</span>' : '';
        const requiredNote     = '<span style="font-size:10px;color:#e65100">Required for SEARCH</span>';
        const originNote       = isSearch && !sc.originURN ? requiredNote : '';
        const destinationNote  = isSearch && !sc.destinationURN ? requiredNote : '';

        return `<div style="margin-top:12px;background:#fff8e1;border:1px solid #ffe082;border-radius:6px;padding:10px 12px">
          <div style="font-size:11px;color:#e65100;font-weight:700;margin-bottom:8px">
            ⚠ ${selTrain ? 'Selected train has incomplete route data — enter the missing station URN(s)' : 'No train selected — enter station URNs manually'}
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
            ${needsOrigin ? `<div class="param-field">
              <label class="param-label">Origin station URN${requiredMark}</label>
              <input class="param-input" id="s3-originURN"
                placeholder="urn:uic:stn:8500010"
                value="${esc(sc.originURN||'')}"
                data-action="wiz-origin-urn">
              ${originNote}
            </div>` : `<div></div>`}
            ${needsDestination ? `<div class="param-field">
              <label class="param-label">Destination station URN${requiredMark}</label>
              <input class="param-input" id="s3-destinationURN"
                placeholder="urn:uic:stn:8400058"
                value="${esc(sc.destinationURN||'')}"
                data-action="wiz-dest-urn">
              ${destinationNote}
            </div>` : `<div></div>`}
          </div>
        </div>`;
      })()}
      `}
    </div>
  </div>

  <!-- C. Passengers -->
  <div class="fw-section">
    <div class="fw-section-head open" data-action="fw-toggle">👥 Passengers<span class="fw-toggle-icon">▶</span></div>
    <div class="fw-section-body open">
      <div style="font-size:12px;color:#78909c;margin-bottom:10px">
        Each passenger keeps its type (Adult, Child, …) and gets a realistic name;
        the date of birth is generated from the configured age ranges for that type.
      </div>
      <div class="pax-counter-rows">
        ${paxRows || '<div style="color:#90a4ae;font-size:13px">No passenger types configured in the Test Framework.</div>'}
      </div>
      <div style="margin-top:14px;padding-top:12px;border-top:1px solid #f0f0f0">
        <div class="fw-subsection-label" style="margin-bottom:8px">👤 Purchaser (auto-generated)</div>
        <div style="font-size:12px;color:#546e7a;background:#f5f8ff;border:1px solid #e3eaf5;border-radius:6px;padding:10px 12px">
          <strong>First name:</strong> Purchaser &nbsp;·&nbsp;
          <strong>Last name:</strong> ${esc(wizProfile.company_name||wizProfile.slug||'Company')} &nbsp;·&nbsp;
          <strong>Email:</strong> ${esc(wizProfile.email||user?.email||'tester@example.com')}
        </div>
      </div>
    </div>
  </div>

  <!-- D. Offer Search Criteria -->
  <div class="fw-section">
    <div class="fw-section-head open" data-action="fw-toggle">🔍 Offer Search Criteria<span class="fw-toggle-icon">▶</span></div>
    <div class="fw-section-body open">
      <div style="display:flex;gap:16px;align-items:flex-start;flex-wrap:wrap;margin-bottom:12px">
        <div class="param-field" style="min-width:110px">
          <label class="param-label">Currency</label>
          <input class="param-input" value="${esc(sc.currency||'EUR')}" placeholder="EUR" maxlength="3" style="width:80px;text-transform:uppercase"
            data-action="wiz-currency">
        </div>
        <div class="param-field" style="min-width:160px">
          <label class="param-label">Offer mode <span class="param-hint">(optional)</span></label>
          <select class="param-input param-select" data-action="wiz-offer-mode">
            <option value="" ${!sc.offerMode?'selected':''} style="color:#90a4ae">— none —</option>
            ${WIZ_OFFER_MODES.map(m=>`<option value="${m}" ${sc.offerMode===m?'selected':''}>${m}</option>`).join('')}
          </select>
        </div>
      </div>
      <div class="fw-subsection-label" style="margin-bottom:8px">Requested offer parts</div>
      <div class="pill-group" style="margin-bottom:14px">
        ${[...new Set([...WIZ_OFFER_PARTS, ...(sc.requestedOfferParts||[])])].map(p=>`<div class="pill${(sc.requestedOfferParts||[]).includes(p)?' selected':''}" data-action="wiz-scen-array" data-field="requestedOfferParts" data-val="${esc(p)}">${esc(p)}</div>`).join('')}
      </div>
      <div class="fw-subsection-label" style="margin-bottom:8px">Service class</div>
      <div class="pill-group" style="margin-bottom:14px">
        ${availSC.length
          ? availSC.map(c=>`<div class="pill${(sc.serviceClasses||[]).includes(c)?' selected':''}" data-action="wiz-scen-array" data-field="serviceClasses" data-val="${esc(c)}">${esc(c.replaceAll('_',' '))}</div>`).join('')
          : '<span style="font-size:12px;color:#b0bec5">No service classes available — define them in Step 1 or select a train.</span>'}
      </div>
      <div class="fw-subsection-label" style="margin-bottom:8px">Travel class</div>
      <div class="pill-group" style="margin-bottom:14px">
        ${availTC.map(c=>`<div class="pill${(sc.travelClasses||[]).includes(c)?' selected':''}" data-action="wiz-scen-array" data-field="travelClasses" data-val="${esc(c)}">${esc(c)}</div>`).join('')}
      </div>
      <div class="fw-subsection-label" style="margin-bottom:8px">Flexibilities</div>
      <div class="pill-group">
        ${[...new Set([...WIZ_FLEXIBILITIES, ...(sc.flexibilities||[])])].map(f=>`<div class="pill${(sc.flexibilities||[]).includes(f)?' selected':''}" data-action="wiz-scen-array" data-field="flexibilities" data-val="${esc(f)}">${esc(f.replaceAll('_',' '))}</div>`).join('')}
      </div>
    </div>
  </div>

  <!-- E. Fulfillment -->
  <div class="fw-section">
    <div class="fw-section-head open" data-action="fw-toggle">🎟 Fulfillment<span class="fw-toggle-icon">▶</span></div>
    <div class="fw-section-body open">
      <div class="fw-subsection-label" style="margin-bottom:8px">Fulfillment type</div>
      <div class="pill-group" style="margin-bottom:14px">
        ${fwFilter(WIZ_FULFIL_TYPES, fw.fulfillment?.types).map(t=>`<div class="pill${(sc.fulfillmentTypes||[]).includes(t)?' selected':''}" data-action="wiz-scen-array" data-field="fulfillmentTypes" data-val="${t}">${esc(t.replaceAll('_',' '))}</div>`).join('')}
      </div>
      <div class="fw-subsection-label" style="margin-bottom:8px">Fulfillment media</div>
      <div class="pill-group">
        ${fwFilter(WIZ_FULFIL_MEDIA, fw.fulfillment?.media).map(m=>`<div class="pill${(sc.fulfillmentMedia||[]).includes(m)?' selected':''}" data-action="wiz-scen-array" data-field="fulfillmentMedia" data-val="${m}">${esc(m.replaceAll('_',' '))}</div>`).join('')}
      </div>
    </div>
  </div>

  <!-- Generate -->
  <div style="background:#f5f8ff;border:1px solid #e3eaf5;border-radius:8px;padding:20px;text-align:center">
    <div style="font-size:13px;color:#546e7a;margin-bottom:14px">
      Ready? Click below to generate the scenario and add it to your data file.
    </div>
    ${isTestManager ? `
    <label style="display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer;margin-bottom:12px;justify-content:center">
      <input type="checkbox" id="wiz-shared-checkbox" style="accent-color:#6a1b9a;width:16px;height:16px">
      🔒 Share this scenario with all testers (they can use it but cannot modify it)
    </label>
    ` : ''}
    <button class="btn btn-success" data-action="wiz-generate" id="s3-gen-btn">
      ⚡ Generate &amp; Add Scenario
    </button>
    <div id="s3-gen-status" style="margin-top:12px;font-size:12px"></div>
  </div>
  `;
}

// ── Step 3 interaction helpers ────────────────────────────────────────────────

function reRenderStep3InSection() {
  // Re-render step 3 form into whichever section container it lives in
  const area = document.getElementById('scenario-creator-area');
  if (area?.innerHTML) {
    renderWizardStep3InSection(area);
  } else {
    const bodyEl = document.getElementById('body-scenarios');
    if (bodyEl) renderWizardStep3InSection(bodyEl);
  }
}

function wizSetScenType(type) {
  wizScenario.type    = type;
  wizScenario.subType = null;
  // Changing the top-level type resets the sub-type, so any stale overrule
  // code carried over from a previous IROPS selection must go too (it would
  // otherwise persist invisibly into a SALE or non-IROPS scenario).
  wizScenario.overruleCode = null;
  if (type === 'SALE') { wizScenario.action = null; }
  else if (!wizScenario.action) { wizScenario.action = 'PATCH'; }
  reRenderStep3InSection();
}

function wizSetSubType(subType) {
  wizScenario.subType = wizScenario.subType === subType ? null : subType;
  // When the user leaves IROPS, any previously selected overrule code is no
  // longer applicable — clear it so we don't persist stale reason codes on
  // a FULL/PARTIAL scenario.
  if (wizScenario.subType !== 'IROPS') {
    wizScenario.overruleCode = null;
  }
  // The overrule-code dropdown is conditionally rendered (subType === 'IROPS'),
  // so a full re-render is required to show/hide it. Pill-only class updates
  // worked before the gating was introduced; they no longer do.
  reRenderStep3InSection();
}

function wizSetAction(action) {
  wizScenario.action = action;
  document.querySelectorAll('.s3-action-row .pill').forEach(p => {
    p.classList.toggle('selected', p.textContent.trim() === action);
  });
  wizUpdateCodePreview();
}

function wizSetTripType(tripType) {
  wizScenario.tripType = tripType;
  reRenderStep3InSection();
}

function wizSelectTrain(id) {
  // HTML select values are always strings; parse to number for integer IDs so that
  // r.id === sc.trainResourceId strict equality works (SQLite IDs are numbers).
  const parsed = id && /^\d+$/.test(id) ? Number.parseInt(id, 10) : (id || null);
  wizScenario.trainResourceId = parsed;
  // Update offer criteria arrays from train data if available
  if (parsed) {
    const tr = (wizData.resources||[]).find(r => r.id === parsed);
    if (tr) {
      const d = typeof tr.data==='string' ? JSON.parse(tr.data) : (tr.data||{});
      if (d.serviceClasses?.length) wizScenario.serviceClasses = [...d.serviceClasses];
      if (d.travelClasses?.length)  wizScenario.travelClasses  = [...d.travelClasses];
      // Pre-fill origin/destination URNs from train resource (user can still override)
      if (d.originURN)      wizScenario.originURN      = d.originURN;
      if (d.destinationURN) wizScenario.destinationURN = d.destinationURN;
    }
  }
  reRenderStep3InSection();
}

// #143 — pick a saved multi-leg Journey for a new scenario. A journey is always
// a SPECIFICATION; selecting one supersedes the single-train selection.
function wizSelectJourney(id) {
  const parsed = id && /^\d+$/.test(id) ? Number.parseInt(id, 10) : (id || null);
  wizScenario.journeyResourceId = parsed;
  if (parsed) {
    wizScenario.tripType = 'SPECIFICATION';
    wizScenario.trainResourceId = null;
  }
  reRenderStep3InSection();
}

function wizAdjustPax(type, delta) {
  const cur = wizScenario.passengers[type] || 0;
  wizScenario.passengers[type] = Math.max(0, cur + delta);
  const el = document.getElementById(`pax-val-${type}`);
  if (el) el.textContent = wizScenario.passengers[type];
  wizUpdateCodePreview();
}

function wizToggleScenArray(field, value, el) {
  if (!wizScenario[field]) wizScenario[field] = [];
  const arr = wizScenario[field];
  const idx = arr.indexOf(value);
  if (idx === -1) { arr.push(value); el.classList.add('selected'); }
  else            { arr.splice(idx, 1); el.classList.remove('selected'); }
}

function wizUpdateCodePreview() {
  const el = document.getElementById('s3-code-preview');
  if (el) el.textContent = wizGenCode();
}

// Normalise a user-typed scenario name into a safe code: uppercase, strip
// anything outside [A-Z0-9_], collapse consecutive underscores, trim leading /
// trailing underscores. Keeps the scenario code usable as a folder / filename
// component without forcing the user to type in that format.
function wizNormaliseCustomCode(raw) {
  return String(raw || '')
    .toUpperCase()
    .replace(/[^A-Z0-9_]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '');   // one at most after the collapse above
}

// Strip leading and trailing underscores in one pass each.
function trimUnderscores(s) {
  let start = 0;
  let end = s.length;
  while (start < end && s[start] === '_') start++;
  while (end > start && s[end - 1] === '_') end--;
  return s.slice(start, end);
}

function wizGenCode() {
  const sc = wizScenario;
  if (!sc || !sc.type) return '— configure above —';

  // Custom name takes precedence when the user has typed one. Normalised to
  // the same A-Z0-9_ shape the auto-generator produces, so nothing downstream
  // has to special-case it.
  if (sc.customCode) {
    const normalised = wizNormaliseCustomCode(sc.customCode);
    if (normalised) return normalised;
  }

  const slug    = ((wizProfile.slug||'XXX').toUpperCase().replace(/[^A-Z0-9]/g,'').slice(0,3)).padEnd(3,'X');
  const typeMap = { SALE:'SALE', REFUND:'RFND', EXCHANGE:'XCH' };
  const typePart = typeMap[sc.type] || sc.type;
  const actionPart = sc.type !== 'SALE' && sc.action ? sc.action : null;

  // Passenger counts per type
  const paxParts = [];
  Object.entries(sc.passengers || {}).forEach(([type, count]) => {
    if (count > 0) {
      paxParts.push(`${count}${WIZ_PAX_ABBREV[type] || type.slice(0,3)}`);
    }
  });
  const paxStr = paxParts.length > 0 ? paxParts.join('_') : '1PAX';
  // TODO: encode actual leg count once multi-leg scenarios are supported.
  // Currently always 1 — Sonar S3923 simplified.
  const legStr = '1LEG';

  return [slug, typePart, actionPart, paxStr, legStr].filter(Boolean).join('_');
}

// A whole number from 0 to n - 1, from the browser's cryptographic generator
// (0 when n is not positive). The values built from it are test data: a
// first name, a phone number, a date of birth. The plain generator would do
// for that, but CodeQL reads those field names as personal data and reports
// a weak generator feeding them (js/insecure-randomness, #542).
function randomInt(n) {
  if (n > 0) {
    const one = new Uint32Array(1);
    crypto.getRandomValues(one);
    return one[0] % n;
  }
  return 0;   // also when n is undefined or NaN
}
function randomPick(arr) {
  return arr[randomInt(arr.length)];
}
function genPhone() {
  return '+' + Array.from({length:10}, () => randomInt(10)).join('');
}

function genDateOfBirth(minAge, maxAge) {
  const today   = new Date();
  const minYear = today.getFullYear() - maxAge;
  const maxYear = today.getFullYear() - minAge;
  const year  = minYear + randomInt(maxYear - minYear + 1);
  const month = 1 + randomInt(12);
  const day   = 1 + randomInt(28); // safe for all months
  return `${year}-${String(month).padStart(2,'0')}-${String(day).padStart(2,'0')}`;
}

function wizGenPassengers() {
  const fw    = wizData.framework || emptyFramework();
  const sc    = wizScenario;
  const passengers = [];
  let refNum = 1;

  Object.entries(sc.passengers || {}).forEach(([category, count]) => {
    for (let i = 0; i < count; i++) {
      // OSDM type: ADULT/CHILD/YOUTH/etc. → PERSON (age differentiated by dateOfBirth)
      const osdmType   = WIZ_PAX_TO_OSDM_TYPE[category] || 'PERSON';
      const isHuman    = WIZ_HUMAN_PAX_TYPES.includes(category);
      const firstName  = randomPick(WIZ_RANDOM_FIRST_NAMES);
      const lastName   = randomPick(WIZ_RANDOM_LAST_NAMES);
      const companySlug = (wizProfile.slug || wizProfile.company_name || 'company').toLowerCase().replace(/[^a-z0-9]/g, '');
      const paxEmail   = `${firstName.toLowerCase()}.${lastName.toLowerCase()}@${companySlug}.com`;
      const paxPhone   = genPhone();

      const pax = {
        // Reference is sent verbatim as externalRef on the OSDM
        // anonymousPassengerSpecifications[] entry. OSDM v3.8 itself accepts any
        // non-null string, but at least one provider (Paxone) enforces a stricter
        // numeric / zero-padded shape and rejects "PAX1", "PAX2", … with a
        // catch-all 422 "Schema validation error" per non-conformant passenger.
        // Use the 5-digit zero-padded shape already used by requestsBuilder.js
        // (lines 178 / 455 / 468) so wizard-generated scenarios run on every
        // production provider.
        reference:   String(refNum++).padStart(5, '0'),
        type:        osdmType,
        // OSCAR-side passenger category (ADULT / CHILD / YOUTH / SENIOR / …).
        // The OSDM `type` is PERSON for all humans (age differentiated by
        // dateOfBirth), so without this the scenario view could not tell an
        // ADULT from a CHILD and defaulted everything to ADULT — a 3-adult /
        // 2-child request rendered as 5 adults. inferCategory() reads this first.
        category:    category,
        phoneNumber: paxPhone,
        email:       paxEmail
      };

      if (isHuman) {
        // Apply the per-type default gender chosen in the wizard. Empty
        // string or null means "None" — omit the gender field entirely so
        // library-bruno's passenger-spec builders don't include it in the
        // offer / booking / PATCH requests (they already skip null fields
        // via their existing `!= null` guards). Otherwise use the chosen
        // value for both gender and updateGender so aftersales PATCH flows
        // stay consistent.
        const rawDefault = sc.passengerGender?.[category];
        const defaultGender = rawDefault || null;
        pax.firstName   = firstName;
        pax.lastName    = lastName;
        if (defaultGender) pax.gender = defaultGender;   // omitted when null
        const range = fw.passengerAgeRanges?.[category]
          || WIZ_PAX_DEFAULT_AGES[category] || { min: 18, max: 99 };
        pax.dateOfBirth       = genDateOfBirth(range.min, range.max);
        // Update fields — needed for PATCH passenger requests in aftersales scenarios
        const updFirstName    = randomPick(WIZ_RANDOM_FIRST_NAMES);
        const updLastName     = randomPick(WIZ_RANDOM_LAST_NAMES);
        pax.updateFirstName   = updFirstName;
        pax.updateLastName    = updLastName;
        pax.updateDateOfBirth = genDateOfBirth(range.min, range.max);
        pax.updatePhoneNumber = genPhone();
        pax.updateEmail       = `${updFirstName.toLowerCase()}.${updLastName.toLowerCase()}@${companySlug}.com`;
        if (defaultGender) pax.updateGender = defaultGender;  // omitted when null
      }
      passengers.push(pax);
    }
  });

  const purchFirstName = randomPick(WIZ_RANDOM_FIRST_NAMES);
  const purchLastName  = randomPick(WIZ_RANDOM_LAST_NAMES);
  const purchSlug      = (wizProfile.slug || wizProfile.company_name || 'company').toLowerCase().replace(/[^a-z0-9]/g, '');
  const purchaser = {
    firstName: purchFirstName,
    lastName:  purchLastName,
    email:     `${purchFirstName.toLowerCase()}.${purchLastName.toLowerCase()}@${purchSlug}.com`,
    phone:     genPhone()
  };

  return { passengers, purchaser };
}

async function wizGenerateScenario() {
  const sc = wizScenario;
  const fw = wizData.framework || emptyFramework();

  if (!sc.type) { oscarToast('Please select a scenario type.', 'warning'); return; }
  const totalPax = Object.values(sc.passengers || {}).reduce((s, n) => s + n, 0);
  if (totalPax === 0) { oscarToast('Please add at least one passenger.', 'warning'); return; }

  const btn      = document.getElementById('s3-gen-btn');
  const statusEl = document.getElementById('s3-gen-status');
  if (btn)      { btn.disabled = true; btn.textContent = '⏳ Generating…'; }
  if (statusEl) statusEl.innerHTML = '';

  try {
    const code = wizGenCode();

    // ── 1. Load existing data file first (needed to compute sequential integer IDs) ──
    // #534: a fresh file is started only when the server says there is none (404).
    // After any other failure the scenario is not generated: saving it would
    // replace the stored file with one that holds this scenario alone.
    const dfLoad = await loadForEdit('/v1/company/datafile', 'The test configuration');
    if (dfLoad.state === 'signedOut') { logout(); return; }
    if (dfLoad.state === 'failed') {
      throw new Error(`${dfLoad.reason} The scenario was not generated, so that the stored configuration is not overwritten. Reload the page and try again.`);
    }
    let dataFile = dfLoad.state === 'loaded' ? dfLoad.value : null;

    if (!dataFile) {
      dataFile = {
        osdmVersion:    fw.osdmVersion || '3.4',
        collection:     'OTST_V2.0.1_RFND_EXCH_ALL',
        scenariosToRun: [],
        scenarios:      [],
        tripRequirements: [],
        passengersList:   [],
        purchaserList:    [],
        requestedFulfillmentOptionsList: []
      };
    }

    // ── 2. Sequential INTEGER IDs — required by OSDM data file schema ────────────
    let nextId = (() => {
      const ids = [
        ...(dataFile.scenarios||[]).flatMap(s => [
          ...scenarioTripIds(s), s.passengersListId, s.purchaserListId,
          s.requestedFulfillmentOptionsListId]),
        ...(dataFile.tripRequirements||[]).map(t => t.id),
        ...(dataFile.passengersList||[]).map(p => p.id),
        ...(dataFile.purchaserList||[]).map(p => p.id),
        ...(dataFile.requestedFulfillmentOptionsList||[]).map(f => f.id),
      ].filter(id => typeof id === 'number' && !Number.isNaN(id));
      return (ids.length > 0 ? Math.max(...ids) : 0) + 1;
    })();
    const tripId      = nextId++;
    const paxListId   = nextId++;
    const purchListId = nextId++;
    const fulfListId  = nextId++;

    // ── 3. Generate passengers (with OSDM types + required fields) ───────────────
    const { passengers, purchaser } = wizGenPassengers();

    // ── 4. Trip requirement ───────────────────────────────────────────────────────
    // Each leg/trip needs productCategoryRef/Name/ShortName (Bruno library reads .length on these)
    // Trip data comes from the selected train resource (if any); tripType is user-chosen.
    let tripReq;
    const trainRes = sc.trainResourceId
      ? (wizData.resources||[]).find(r => r.id === sc.trainResourceId)
      : null;
    let d = {};
    if (trainRes) d = normalizeTrainData(typeof trainRes.data === 'string' ? JSON.parse(trainRes.data) : (trainRes.data || {}));
    // A train set may carry several services (timetable, #136); the wizard uses
    // the first one. Per-service selection is available in the trip editor's
    // "Apply test data" picker.
    const svc0 = d.services?.[0] || {};

    // #143 — a selected Journey supersedes the single train: build a multi-leg
    // SPECIFICATION from its legs (origin/dest/times/vehicle/operator + product
    // category resolved per leg from each train set).
    const journey = sc.journeyResourceId
      ? (wizData.resources||[]).find(r => String(r.id) === String(sc.journeyResourceId) && r.resource_type === 'JOURNEY')
      : null;

    // Resolve origin/destination: wizard override → train resource → framework → empty
    const resolvedOrigin      = sc.originURN      || d.originURN      || fw.originURN      || '';
    const resolvedDestination = sc.destinationURN || d.destinationURN || fw.destinationURN || '';

    // Validate: SEARCH requires non-empty origin and destination (a journey carries its own legs)
    if (!journey && sc.tripType === 'SEARCH' && (!resolvedOrigin || !resolvedDestination)) {
      const missing = [!resolvedOrigin && 'Origin', !resolvedDestination && 'Destination'].filter(Boolean).join(' and ');
      if (statusEl) statusEl.innerHTML = `<span style="color:#c62828">⚠ SEARCH mode requires ${esc(missing)} station URN(s). Please fill them in the Train/Trip section above.</span>`;
      if (btn) { btn.disabled = false; btn.textContent = '⚡ Generate & Add Scenario'; }
      return;
    }

    if (journey) {
      const journeyLegs = journeyToTripLegs(journey);
      if (journeyLegs.length === 0) {
        if (statusEl) statusEl.innerHTML = `<span style="color:#c62828">⚠ The selected journey has no legs. Add legs to it under Test Data → Journeys.</span>`;
        if (btn) { btn.disabled = false; btn.textContent = '⚡ Generate & Add Scenario'; }
        return;
      }
      tripReq = { id: tripId, tripType: 'SPECIFICATION', legs: journeyLegs };
    } else if (sc.tripType === 'SPECIFICATION') {
      tripReq = {
        id: tripId,
        tripType: 'SPECIFICATION',
        legs: [{
          origin:                   resolvedOrigin,
          destination:              resolvedDestination,
          startDatetime:            `%TRIP_DATE%T${svc0.departureTime || '07:00:00+01:00'}`,
          endDatetime:              `%TRIP_DATE%T${svc0.arrivalTime   || '09:00:00+01:00'}`,
          productCategoryRef:       d.productCategoryRef       || '',
          productCategoryName:      d.productCategoryName      || '',
          productCategoryShortName: d.productCategoryShortName || '',
          vehicleNumber:            svc0.vehicleNumber || '',
          operatorCode:             d.operatorCode  || ''
        }]
      };
    } else {
      // SEARCH — use resolved origin/destination/times
      tripReq = {
        id: tripId,
        tripType: 'SEARCH',
        trip: {
          origin:                   resolvedOrigin,
          destination:              resolvedDestination,
          startDatetime:            svc0.departureTime  ? `%TRIP_DATE%T${svc0.departureTime}` : '%TRIP_DATE%T07:00:00+01:00',
          endDatetime:              svc0.arrivalTime    ? `%TRIP_DATE%T${svc0.arrivalTime}`   : '%TRIP_DATE%T09:00:00+01:00',
          productCategoryRef:       d.productCategoryRef       || '',
          productCategoryName:      d.productCategoryName      || '',
          productCategoryShortName: d.productCategoryShortName || '',
          vehicleNumber:            svc0.vehicleNumber || '',
          operatorCode:             d.operatorCode  || ''
        }
      };
    }

    // ── 5. Scenario object — keep null fields present (required by schema) ───────
    const scenario = {
      collection:          'OTST_V2.0.1_RFND_EXCH_ALL',
      loggingType:         'INFO',
      stepFailurePolicy:   'HARD_STOP',
      code,
      scenarioType:        sc.type,
      scenarioAction:      sc.type !== 'SALE' ? (sc.action || 'PATCH') : null,
      osdmVersion:         fw.osdmVersion || '3.4',
      desiredFlexibility:  sc.desiredFlexibility || 'FULL_FLEXIBLE',
      overruleCode:        sc.overruleCode || null,
      // Booking-flow action map for every scenario that has a booking phase
      // (SALE runs it stand-alone; REFUND and EXCHANGE run it as a prelude to
      // their aftersales operations). library-bruno reads the flags in
      // scenarioParser and decides which steps to execute between POST
      // /bookings and POST /fulfillments. All-enabled by default; users
      // narrow via the pills in the detail panel.
      salesFlowActions: defaultSalesFlowActions(),
      // Seat-selection mode (issue #107) — null until the author enables Place
      // selection and picks a framework-supported mode in the detail panel.
      placeSelectionMode: null,
      // RequestedInformation negative probe (issue #258 Phase 3c) — null/off by
      // default (auto-provide demanded fields); set to omit/invalid in the detail
      // panel to negative-test the provider's error handling.
      requestedInformationProbe: null,
      // Purchaser at booking (issue #258 / #203) — 'inline' by default (purchaser
      // sent in the booking request); deferred/omit/invalid in the detail panel
      // to omit it at booking and set/probe it via POST /bookings/{id}/purchaser.
      bookingPurchaserMode: 'inline',
      // Expired-booking negative test (issue #204) — 'off' by default; 'on' makes
      // OSCAR wait past confirmationTimeLimit then assert fulfillment is rejected.
      expiredBookingTest: 'off',
      // Per-scenario max wait budget for the expired-booking test (#204), in
      // minutes. null = use server's RUN_TIMEOUT_MS (default 10 min). When set
      // and expiredBookingTest is 'on', the runner auto-extends the worker
      // SIGTERM to cover this wait (clamped to RUN_HARD_MAX_TIMEOUT_MS).
      expiredBookingMaxWaitMinutes: null,
      // Expired-offer negative test (Phase 2 of the expired-flow generalization)
      // — 'off' by default; 'on' makes OSCAR wait past the earliest
      // OfferPart.validUntil then assert POST /bookings is rejected.
      expiredOfferTest: 'off',
      // Per-scenario max wait budget for the expired-offer test, in minutes.
      // null = use server's RUN_TIMEOUT_MS. Same auto-extend semantics as
      // expiredBookingMaxWaitMinutes (clamped to RUN_HARD_MAX_TIMEOUT_MS).
      expiredOfferMaxWaitMinutes: null,
      // Phase 5a — expired post-booking add-reservation offer-part test.
      // 'off' by default; 'on' makes OSCAR wait past the validUntil of the
      // reservationOfferPart 09 will send, then assert the POST is rejected.
      expiredAddReservationOfferTest: 'off',
      expiredAddReservationOfferMaxWaitMinutes: null,
      // Phase 5b — expired post-booking add-ancillary offer-part test.
      // 'off' by default; 'on' makes OSCAR wait past the earliest validUntil
      // across the ancillary parts 10 will send, then assert rejection.
      expiredAddAncillaryOfferTest: 'off',
      expiredAddAncillaryOfferMaxWaitMinutes: null,
      // Phase 3 — expired refund-offer test. REFUND scenarios only.
      // 'on' → wait past refundOffers[0].validUntil, assert PATCH rejection.
      expiredRefundOfferTest: 'off',
      expiredRefundOfferMaxWaitMinutes: null,
      // Phase 4 — expired exchange-offer test. EXCHANGE scenarios only.
      // 'on' → wait past exchangeOffers[0].preBookableUntil, assert POST
      // /exchange-operations rejection. NOTE: the spec field is
      // `preBookableUntil`, NOT `validUntil` (Deviations doc #25).
      expiredExchangeOfferTest: 'off',
      expiredExchangeOfferMaxWaitMinutes: null,
      // Passenger external-ref format probe. Default empty → wizard generates
      // 5-digit zero-padded refs ("00001", "00002", …) which every production
      // provider accepts. When set to a printf-style pattern, the runtime
      // overrides those refs at scenario-parse time, propagating the new
      // values through the offer + booking + refund/exchange flows
      // consistently. Lets the tester probe how providers handle non-standard
      // externalRef shapes (e.g. "PAX%04d" → "PAX0001", "ABC-%03d" → "ABC-001",
      // "%d" → "1" no-padding). The pattern is parsed by a small helper in
      // library-bruno/scenarioParser.js — see applyExternalRefFormat().
      passengerExternalRefFormat: '',
      // Partial refund (#218) — both axes off by default for backwards-compat.
      // When turned on, OSCAR scopes the refund-offer request via OSDM's
      // RefundSpecification[].bookingPartIds / passengerIds. Wizard validates
      // consistency (≥2 pax, ≥2 legs for SPECIFICATION trips); SEARCH-mode
      // leg checks happen at offer-runtime and degrade to full refund with
      // a [WARNING] when the offer returns only one leg.
      partialRefundByLeg: 'off',
      partialRefundLegSelection: 'first',
      partialRefundByPax: 'off',
      partialRefundPaxSelection: 'first',
      partialRefundByFulfillment: 'off',
      partialRefundFulfillmentSelection: 'first',
      ...(sc.type === 'REFUND' ? { refundDate: null } : {}),
      tripRequirementId:                tripId,
      passengersListId:                 paxListId,
      purchaserListId:                  purchListId,
      requestedFulfillmentOptionsListId:fulfListId,
      shared: isTestManager ? (document.getElementById('wiz-shared-checkbox')?.checked || false) : false,
      created_by: user.email || '',
      version: '1.0',
      // Offer search criteria — inline on scenario.
      //
      // Per OSDM spec, every offer-search criterion is OPTIONAL. The Bruno
      // collection respects this: when offerSearchCriteria is present (even
      // empty), each field is only sent if explicitly set. We therefore
      // include ONLY fields the user actually picked in the wizard. An empty
      // object is intentional — it tells Bruno "scenario was authored, send
      // nothing in offer criteria". (Without the object, Bruno hits its
      // legacy fallback and injects EUR / INDIVIDUAL / [ADMISSION,RESERVATION]
      // for backward compat with very old datafiles.)
      offerSearchCriteria: (function buildCriteria() {
        const c = {};
        if (Array.isArray(sc.requestedOfferParts) && sc.requestedOfferParts.length) c.requestedOfferParts = sc.requestedOfferParts;
        if (sc.currency)                                                              c.currency            = sc.currency;
        if (Array.isArray(sc.serviceClasses) && sc.serviceClasses.length)             c.serviceClass        = sc.serviceClasses;
        if (Array.isArray(sc.travelClasses)  && sc.travelClasses.length)              c.travelClass         = sc.travelClasses;
        if (Array.isArray(sc.flexibilities)  && sc.flexibilities.length)              c.flexibilities       = sc.flexibilities;
        if (sc.offerMode)                                                             c.offerMode           = sc.offerMode;
        return c;
      })()
      // Note: purchaserListId is NOT in scenario (purchaserList is referenced separately)
    };

    // ── 6. Ancillary list objects ─────────────────────────────────────────────────
    const passengersList = { id: paxListId, passengers };
    // purchaserList uses Bruno-expected field names
    const purchaserList  = {
      id: purchListId,
      purchaser: [{
        purchaserFirstName:   purchaser.firstName,
        purchaserLastName:    purchaser.lastName,
        purchaserPhoneNumber: purchaser.phone,
        purchaserEmail:       purchaser.email
      }]
    };
    const requestedFulfillmentOptionsList = {
      id: fulfListId,
      requestedFulfillmentOptions: (sc.fulfillmentTypes||['ETICKET']).map(type => ({
        fulfillmentType:  type,
        fulfillmentMedia: (sc.fulfillmentMedia||['PDF_A4'])[0] || 'PDF_A4'
      }))
    };

    // ── 7. Duplicate-code guard ───────────────────────────────────────────────────
    if ((dataFile.scenarios||[]).some(s => s.code === code)) {
      if (!confirm(`Scenario code "${code}" already exists in the data file. Add a duplicate anyway?`)) {
        if (btn) { btn.disabled = false; btn.textContent = '⚡ Generate & Add Scenario'; }
        return;
      }
    }

    // ── 8. Append ─────────────────────────────────────────────────────────────────
    // Same order as before: a list that is missing is created in this order, and that is the key order of the saved file.
    const appended = [
      ['scenarios', scenario],
      ['scenariosToRun', code],
      ['tripRequirements', tripReq],
      ['passengersList', passengersList],
      ['purchaserList', purchaserList],
      ['requestedFulfillmentOptionsList', requestedFulfillmentOptionsList],
    ];
    for (const [listName, entry] of appended) {
      if (!dataFile[listName]) dataFile[listName] = [];
      dataFile[listName].push(entry);
    }

    // ── 9. Save ───────────────────────────────────────────────────────────────────
    const saveRes = await fetch('/v1/company/datafile/json', {
      method: 'PUT',
      headers: datafileSaveHeaders(loadedVersion(dfLoad)),
      body: JSON.stringify(dataFile)
    });

    if (!saveRes.ok) {
      const err = await saveRes.json().catch(() => ({}));
      throw new Error(err.detail || err.title || `HTTP ${saveRes.status}`);
    }
    // v1.11.197 — a tester's new scenario whose code is already used by someone
    // else's is stored under a free code; report the code it actually has.
    const saved = await saveRes.json().catch(() => ({}));
    const rename = (Array.isArray(saved.renamed) ? saved.renamed : []).find(r => r.from === code);
    const storedCode = rename ? rename.to : code;

    // ── 10. Success — auto-refresh so the new scenario appears immediately ─────
    await refreshAllSections();

    if (statusEl) {
      const renameNote = rename ? ` (<code>${esc(code)}</code> was already used)` : '';
      statusEl.innerHTML =
        `<span style="color:#2e7d32;font-weight:700">✅ Scenario <code>${esc(storedCode)}</code> added and saved!${renameNote}</span>
        &nbsp;·&nbsp;
        <a href="#" data-action="create-another" style="color:#0090D4;font-size:12px">
          ➕ Create another</a>`;
    }
    if (btn) { btn.disabled = false; btn.textContent = '⚡ Generate & Add Scenario'; }

  } catch(e) {
    if (statusEl) statusEl.innerHTML = `<span style="color:#c62828">⚠️ Error: ${esc(e.message)}</span>`;
    if (btn) { btn.disabled = false; btn.textContent = '⚡ Generate & Add Scenario'; }
  }
}

// ── Event Delegation ─────────────────────────────────────────────────────────
// Single delegation block for all data-action handlers (replaces inline handlers)

function findAction(target) {
  let el = target;
  while (el && el !== document.body) {
    if (el.dataset?.action) return el;
    el = el.parentElement;
  }
  return null;
}

// What a click on an element does, by the element's data-action (#1396).
// One function per action that does more than call another; the others are
// written in the table below, CLICK_ACTIONS. Each takes the element that
// carries the action, and the event when it uses it.
function clickToggleParamSection(el) {
  const body  = el.nextElementSibling;
  const arrow = el.querySelector('.ps-arrow');
  if (body) body.classList.toggle('open');
  if (arrow) arrow.classList.toggle('open');
}

function clickAddPax(el, e) {
  e.stopPropagation();
  const pIdx = Number.parseInt(el.dataset.pidx);
  const scIdx = Number.parseInt(el.dataset.scenidx);
  const typeSelect = document.getElementById(`add-pax-type-${esc(pIdx)}`);
  const category = typeSelect ? typeSelect.value : 'ADULT';
  const osdmType = WIZ_PAX_TO_OSDM_TYPE[category] || 'PERSON';
  const isHuman = WIZ_HUMAN_PAX_TYPES.includes(category);
  const paxList = state.passengersList[pIdx];
  if (!paxList?.passengers) return;
  const companySlug = (wizProfile.slug || wizProfile.company_name || 'company').toLowerCase().replace(/[^a-z0-9]/g, '');
  const fn = randomPick(WIZ_RANDOM_FIRST_NAMES);
  const ln = randomPick(WIZ_RANDOM_LAST_NAMES);
  const ageRange = WIZ_PAX_DEFAULT_AGES[category] || { min: 18, max: 99 };
  // Newly-added passenger has no gender by default ("None"). The user
  // explicitly picks one via the dropdown in the row — at which point
  // set-pax sets the field. Omitting from the initial object means the
  // data file JSON does not carry `gender: "X"` until the user asks for it.
  const newPax = {
    // 5-digit zero-padded — see comment at wizGenPassengers() for rationale.
    reference: String(paxList.passengers.length + 1).padStart(5, '0'),
    type: osdmType,
    category: category,
    firstName: fn,
    lastName: ln,
    dateOfBirth: isHuman ? genDateOfBirth(ageRange.min, ageRange.max) : '',
    email: `${fn.toLowerCase()}.${ln.toLowerCase()}@${companySlug}.com`,
    phoneNumber: genPhone(),
    updateFirstName: randomPick(WIZ_RANDOM_FIRST_NAMES),
    updateLastName: randomPick(WIZ_RANDOM_LAST_NAMES),
    updateDateOfBirth: isHuman ? genDateOfBirth(ageRange.min, ageRange.max) : '',
    updatePhoneNumber: genPhone(),
    updateEmail: `updated@${companySlug}.com`
  };
  paxList.passengers.push(newPax);
  markDirty();
  // Re-render the detail for this scenario
  const detail = document.getElementById(`detail-${esc(scIdx)}`);
  if (detail?.innerHTML) {
    renderScenarioDetail(detail, scIdx);
    // Re-open the passengers section
    detail.querySelectorAll('.param-section-body').forEach(b => b.classList.remove('open'));
    detail.querySelectorAll('.ps-arrow').forEach(a => a.classList.remove('open'));
    const sections = detail.querySelectorAll('.param-section-head');
    sections.forEach(h => {
      if (h.textContent.includes('Passengers')) {
        h.nextElementSibling?.classList.add('open');
        h.querySelector('.ps-arrow')?.classList.add('open');
      }
    });
  }
}

function clickTogglePaxEdit(el, e) {
  e.stopPropagation();
  const tpIdx = Number.parseInt(el.dataset.pidx);
  const tpPi  = Number.parseInt(el.dataset.pi);
  const key   = tpIdx + ':' + tpPi;
  const panel = cardElementById(el, 'pax-edit-' + tpIdx + '-' + tpPi);
  const row   = panel?.previousElementSibling;
  const nowOpen = !_paxEditOpen.has(key);
  if (nowOpen) _paxEditOpen.add(key); else _paxEditOpen.delete(key);
  if (panel) panel.style.display = nowOpen ? 'block' : 'none';
  if (el)    el.textContent = (el.dataset.verb || 'Edit') + (nowOpen ? ' ▴' : ' ▾');
  if (row)   row.style.borderBottom = nowOpen ? 'none' : '1px solid #f0f0f0';
}

function clickAddPaxReduction(el, e) {
  e.stopPropagation();
  const arIdx = Number.parseInt(el.dataset.pidx);
  const arPi  = Number.parseInt(el.dataset.pi);
  const arList = state.passengersList[arIdx];
  const arPax  = arList?.passengers?.[arPi];
  if (!arPax) return;
  if (!Array.isArray(arPax.reductionCards)) arPax.reductionCards = [];
  arPax.reductionCards.push('');
  markDirty();
  // Append the new row just before the "+ Add" button so indexes stay contiguous.
  // The rows below are editable (readOnly false): isLockedControl has
  // already refused this action on a read-only card.
  const container = cardElementById(el, 'pax-reductions-' + arIdx + '-' + arPi);
  if (container) {
    const tmp = document.createElement('div');
    tmp.innerHTML = buildReductionCardRow(arIdx, arPi, arPax.reductionCards.length - 1, '', false);
    const newRow = tmp.firstElementChild;
    const addBtn = container.querySelector('[data-action="add-pax-reduction"]');
    if (addBtn) addBtn.before(newRow); else container.append(newRow);
    // Focus the new input so the user can start typing immediately.
    const input = newRow.querySelector('input[data-action="set-pax-reduction"]');
    if (input) input.focus();
  }
}

function clickRemovePaxReduction(el, e) {
  e.stopPropagation();
  const rrIdx = Number.parseInt(el.dataset.pidx);
  const rrPi  = Number.parseInt(el.dataset.pi);
  const rrCi  = Number.parseInt(el.dataset.cidx);
  const rrList = state.passengersList[rrIdx];
  const rrPax  = rrList?.passengers?.[rrPi];
  if (!rrPax || !Array.isArray(rrPax.reductionCards)) return;
  rrPax.reductionCards.splice(rrCi, 1);
  markDirty();
  // Rebuild the card list for this passenger to keep data-cidx values
  // contiguous with the underlying array indices.
  const container = cardElementById(el, 'pax-reductions-' + rrIdx + '-' + rrPi);
  if (container) {
    container.innerHTML = rrPax.reductionCards.map((code, ci) =>
      buildReductionCardRow(rrIdx, rrPi, ci, code, false)
    ).join('') + `<button class="btn btn-sm btn-secondary" data-action="add-pax-reduction" data-pidx="${rrIdx}" data-pi="${rrPi}" style="font-size:11px;margin-top:6px">➕ Add reduction card</button>`;
  }
}

function clickAddPaxLoyalty(el, e) {
  e.stopPropagation();
  const alIdx = Number.parseInt(el.dataset.pidx);
  const alPi  = Number.parseInt(el.dataset.pi);
  const alList = state.passengersList[alIdx];
  const alPax  = alList?.passengers?.[alPi];
  if (!alPax) return;
  if (!Array.isArray(alPax.loyaltyCards)) alPax.loyaltyCards = [];
  alPax.loyaltyCards.push({ carrierCode: '', cardReference: '' });
  markDirty();
  const container = cardElementById(el, 'pax-loyalties-' + alIdx + '-' + alPi);
  if (container) {
    const tmp = document.createElement('div');
    tmp.innerHTML = buildLoyaltyCardRow(alIdx, alPi, alPax.loyaltyCards.length - 1, {}, false);
    const newRow = tmp.firstElementChild;
    const addBtn = container.querySelector('[data-action="add-pax-loyalty"]');
    if (addBtn) addBtn.before(newRow); else container.append(newRow);
    const input = newRow.querySelector('input[data-field="carrierCode"]');
    if (input) input.focus();
  }
}

function clickRemovePaxLoyalty(el, e) {
  e.stopPropagation();
  const rlIdx = Number.parseInt(el.dataset.pidx);
  const rlPi  = Number.parseInt(el.dataset.pi);
  const rlCi  = Number.parseInt(el.dataset.cidx);
  const rlList = state.passengersList[rlIdx];
  const rlPax  = rlList?.passengers?.[rlPi];
  if (!rlPax || !Array.isArray(rlPax.loyaltyCards)) return;
  rlPax.loyaltyCards.splice(rlCi, 1);
  markDirty();
  const container = cardElementById(el, 'pax-loyalties-' + rlIdx + '-' + rlPi);
  if (container) {
    container.innerHTML = rlPax.loyaltyCards.map((card, ci) =>
      buildLoyaltyCardRow(rlIdx, rlPi, ci, card, false)
    ).join('') + `<button class="btn btn-sm btn-secondary" data-action="add-pax-loyalty" data-pidx="${rlIdx}" data-pi="${rlPi}" style="font-size:11px;margin-top:6px">➕ Add loyalty card</button>`;
  }
}

function clickRemovePax(el, e) {
  e.stopPropagation();
  const rpIdx = Number.parseInt(el.dataset.pidx);
  const rpPi = Number.parseInt(el.dataset.pi);
  const rpList = state.passengersList[rpIdx];
  if (!rpList?.passengers || rpList.passengers.length <= 1) return;
  if (!confirm(`Remove passenger ${rpPi + 1}?`)) return;
  rpList.passengers.splice(rpPi, 1);
  // When a passenger is removed, drop its stale Edit-open entry so the
  // remaining passengers don't inherit an expanded state at their index.
  _paxEditOpen.delete(rpIdx + ':' + rpPi);
  // Re-number references — 5-digit zero-padded; see comment at wizGenPassengers().
  rpList.passengers.forEach((p, i) => p.reference = String(i + 1).padStart(5, '0'));
  markDirty();
  // Find which scenario detail is open and re-render
  document.querySelectorAll('.scenario-detail').forEach(det => {
    if (det.innerHTML && det.id.startsWith('detail-')) {
      const sIdx = Number.parseInt(det.id.replace('detail-', ''));
      const sc = state.scenarios[sIdx];
      if (sc && sc.passengersListId === rpList.id) {
        renderScenarioDetail(det, sIdx);
        det.querySelectorAll('.param-section-body').forEach(b => b.classList.remove('open'));
        det.querySelectorAll('.ps-arrow').forEach(a => a.classList.remove('open'));
        det.querySelectorAll('.param-section-head').forEach(h => {
          if (h.textContent.includes('Passengers')) {
            h.nextElementSibling?.classList.add('open');
            h.querySelector('.ps-arrow')?.classList.add('open');
          }
        });
      }
    }
  });
}

function clickToggleShared(el, e) {
  e.stopPropagation();
  const sIdx = Number.parseInt(el.dataset.idx);
  const sc = state.scenarios[sIdx];
  if (sc) {
    sc.shared = !sc.shared;
    if (sc.shared && !sc.created_by) sc.created_by = user.email || '';
    if (sc.shared && !sc.version) sc.version = '1.0';
    markDirty();
    renderAll();
  }
}

function clickToggleSalesAction(el, e) {
  e.stopPropagation();
  const tsaIdx = Number.parseInt(el.dataset.idx);
  const key = el.dataset.key;
  const sc = state.scenarios[tsaIdx];
  if (!sc || !key) return;
  if (!sc.salesFlowActions || typeof sc.salesFlowActions !== 'object') {
    sc.salesFlowActions = defaultSalesFlowActions();
  }
  // Explicit flip: true ↔ false. Anything else (undefined, null) is
  // treated as false for the toggle purpose and becomes true.
  sc.salesFlowActions[key] = sc.salesFlowActions[key] !== true;
  el.classList.toggle('selected', sc.salesFlowActions[key]);
  markDirty();
}

function clickTogglePlaceProbe(el, e) {
  e.stopPropagation();
  const ppIdx = Number.parseInt(el.dataset.idx);
  const ppKey = el.dataset.key;
  const ppSc = state.scenarios[ppIdx];
  if (!ppSc || !ppKey) return;
  if (!ppSc.placeSelectionProbes || typeof ppSc.placeSelectionProbes !== 'object') {
    ppSc.placeSelectionProbes = {};
  }
  ppSc.placeSelectionProbes[ppKey] = ppSc.placeSelectionProbes[ppKey] !== true;
  markDirty();
  // Re-render so the sub-group + top NHF badges follow the toggle (the
  // re-render preserves open/closed sub-sections by header text).
  reRenderScenarioDetail(ppIdx);
}

function clickSetAccommodationSelection(el, e) {
  // #373: single-select accommodation family (Seat/Couchette/Berth);
  // '' (— any —) clears the field → current default behaviour.
  e.stopPropagation();
  const accIdx = Number.parseInt(el.dataset.idx);
  const accSc = state.scenarios[accIdx];
  if (!accSc) return;
  accSc.accommodationSelection = el.dataset.val || null;
  const accGrp = el.parentElement;
  if (accGrp) accGrp.querySelectorAll('.pill').forEach(p => p.classList.toggle('selected', p === el));
  markDirty();
}

function clickSetAccommodationGender(el, e) {
  // #211: single-select gender-segregation preference (MEN/LADIES/MIXED)
  // for night-train COUCHETTE/BERTH compartments; '' (— any —) clears it.
  e.stopPropagation();
  const genIdx = Number.parseInt(el.dataset.idx);
  const genSc = state.scenarios[genIdx];
  if (!genSc) return;
  genSc.accommodationGenderPreference = el.dataset.val || null;
  const genGrp = el.parentElement;
  if (genGrp) genGrp.querySelectorAll('.pill').forEach(p => p.classList.toggle('selected', p === el));
  markDirty();
}

function clickToggleBookMandatoryReservations(el, e) {
  // #239: single boolean toggle — book via optionalReservationSelections.
  e.stopPropagation();
  const mrIdx = Number.parseInt(el.dataset.idx);
  const mrSc = state.scenarios[mrIdx];
  if (!mrSc) return;
  mrSc.bookMandatoryReservations = mrSc.bookMandatoryReservations !== true;
  el.classList.toggle('selected', mrSc.bookMandatoryReservations === true);
  el.title = mrSc.bookMandatoryReservations ? 'Enabled — click to disable' : 'Disabled (default) — click to enable';
  markDirty();
}

function clickSetPlaceMode(el, e) {
  // Single-select seat-selection mode (issue #107). Constrained at render
  // time to the framework's supported modes.
  e.stopPropagation();
  const spmIdx = Number.parseInt(el.dataset.idx);
  const spmSc = state.scenarios[spmIdx];
  if (!spmSc) return;
  spmSc.placeSelectionMode = el.dataset.val;
  const grp = el.parentElement;
  if (grp) grp.querySelectorAll('.pill').forEach(p => p.classList.toggle('selected', p === el));
  markDirty();
}

function clickDuplicateScenario(el, e) {
  e.stopPropagation();
  const dupIdx = Number.parseInt(el.dataset.idx);
  const original = state.scenarios[dupIdx];
  if (!original) return;

  const copy = structuredClone(original);
  // Unique scenario code — keep appending _COPY / _COPY_COPY until we
  // find one not already used. Prevents silent duplicate collisions
  // that would then break scenariosToRun indexing.
  let newCode = original.code + '_COPY';
  while (state.scenarios.some(s => s.code === newCode)) newCode += '_COPY';
  copy.code = newCode;
  copy.shared = false;
  copy.created_by = user.email || '';
  copy.version = '1.0';

  // Allocate a fresh numeric id for each referenced list and deep-clone
  // the source list record. Without this the copy would point at the
  // same trip / passengers / purchaser / fulfillment records as the
  // original, so editing one would silently mutate the other — a
  // classic aliasing bug in the earlier duplicate implementation.
  const maxId = (arr) => arr?.length
    ? Math.max(...arr.map(x => x && typeof x.id === 'number' ? x.id : 0))
    : 0;
  let nextId = Math.max(
    maxId(state.tripRequirements),
    maxId(state.passengersList),
    maxId(state.purchaserList),
    maxId(state.requestedFulfillmentOptionsList)
  ) + 1;

  function cloneListEntry(arrName, sourceId) {
    const arr = state[arrName] = state[arrName] || [];
    const src = arr.find(x => x && x.id === sourceId);
    if (!src) return null;
    const clone = structuredClone(src);
    clone.id = nextId++;
    arr.push(clone);
    return clone.id;
  }

  const newTripId  = cloneListEntry('tripRequirements',  original.tripRequirementId);
  const newPaxId   = cloneListEntry('passengersList',    original.passengersListId);
  const newPurchId = cloneListEntry('purchaserList',     original.purchaserListId);
  const newFulfId  = cloneListEntry('requestedFulfillmentOptionsList', original.requestedFulfillmentOptionsListId);
  if (newTripId  != null) copy.tripRequirementId                 = newTripId;
  if (newPaxId   != null) copy.passengersListId                  = newPaxId;
  if (newPurchId != null) copy.purchaserListId                   = newPurchId;
  if (newFulfId  != null) copy.requestedFulfillmentOptionsListId = newFulfId;

  state.scenarios.push(copy);
  markDirty();
  renderAll();
}

function clickFwOfferCombinationsNewSeed() {
  const input = document.getElementById('fw-offer-combinations-seed');
  const seed = fwNewOfferCombinationSeed();
  if (input) input.value = seed;
  saveFrameworkDebounced();
}

function clickWizReprobeOffers(el) {
  // #369: manual refresh of the per-route offer-availability findings.
  el.disabled = true; const _oldTxt = el.textContent; el.textContent = 'Re-probing…';
  (async () => {
    try {
      const r = await fetch('/v1/company/test-resources/reprobe-offers', { method: 'POST' });
      const b = await r.json().catch(() => ({}));
      if (!r.ok) { oscarToast(`Re-probe failed: ${b.detail || b.title || ('HTTP ' + r.status)}`, 'error'); return; }
      const warn = (b.routes || []).reduce((n2, x) => n2 + ((x.findings || []).length), 0);
      oscarToast(`Re-probed ${ (b.routes || []).length } route(s), updated ${b.updated} train set(s) — ${warn} finding(s).`, warn ? 'warn' : 'success');
      await refreshAllSections();
    } catch (error_) {
      oscarToast('Re-probe network error: ' + error_.message, 'error');
    } finally { el.disabled = false; el.textContent = _oldTxt; }
  })().catch(reportActionError);
}

function clickTrainRemoveService(el) {
  const _tb = el.closest('tbody');
  const _m = _tb && /^tf-(\d+)-services$/.exec(_tb.id || '');
  if (_m) trainRemoveService(Number.parseInt(_m[1], 10), el);
}

// Each action of a click and what it does: one line that calls, or the name
// of a function above. A new action is a line here. An action that is not
// here does nothing.
const CLICK_ACTIONS = {
  // ── Static / section actions ──────────────────────────────────────────────
  'download-json': () => { downloadJson().catch(reportActionError); },
  'download-edits': () => { downloadUnsavedEdits(); },
  'download-scenarios': () => { downloadScenarios().catch(reportActionError); },
  'download-configuration': () => { downloadConfiguration().catch(reportActionError); },
  'config-import-run': () => { runConfigurationImport().catch(reportActionError); },
  'close-config-panel': () => { closeConfigPanels(); },
  'restore-previous': () => { restorePreviousDatafile().catch(reportActionError); },
  'save-datafile': () => { saveDatafile().catch(reportActionError); },
  'toggle-section': (el) => { toggleSection(el.dataset.section); },
  'toggle-param-section': clickToggleParamSection,
  'delete-framework': (el, e) => { e.stopPropagation(); deleteFramework().catch(reportActionError); },
  'delete-all-test-data': (el, e) => { e.stopPropagation(); deleteAllTestData().catch(reportActionError); },
  'delete-all-scenarios': (el, e) => { e.stopPropagation(); deleteAllScenarios().catch(reportActionError); },
  'create-framework': () => { wizData.framework = emptyFramework(); renderWizardStep1InSection(); toggleSection('framework'); },
  'save-framework': () => { saveFrameworkFromSection().catch(reportActionError); },
  'add-train-section': () => { renderWizardStep2InSection(); toggleSection('data'); },
  'open-scenario-creator': () => { openScenarioCreator(); },
  'select-all': (el) => { selectAll(el.dataset.checked === 'true'); },
  'delete-datafile': () => { deleteDatafile().catch(reportActionError); },
  // ── Scenario list actions ─────────────────────────────────────────────────
  'toggle-detail': (el) => { toggleDetail(Number.parseInt(el.dataset.idx)); },
  'delete-scenario': (el, e) => { e.stopPropagation(); deleteScenario(Number.parseInt(el.dataset.idx)); },
  'add-pax': clickAddPax,
  // 'change-pax-category' does nothing here. Handled in change delegation below.
  'toggle-pax-edit': clickTogglePaxEdit,
  'add-pax-reduction': clickAddPaxReduction,
  'remove-pax-reduction': clickRemovePaxReduction,
  'add-pax-loyalty': clickAddPaxLoyalty,
  'remove-pax-loyalty': clickRemovePaxLoyalty,
  'remove-pax': clickRemovePax,
  'toggle-shared': clickToggleShared,
  'toggle-sales-action': clickToggleSalesAction,
  'toggle-place-probe': clickTogglePlaceProbe,
  'set-accommodation-selection': clickSetAccommodationSelection,
  'set-accommodation-gender': clickSetAccommodationGender,
  'toggle-book-mandatory-reservations': clickToggleBookMandatoryReservations,
  'set-place-mode': clickSetPlaceMode,
  'duplicate-scenario': clickDuplicateScenario,
  // ── Framework wizard (Step 1) ─────────────────────────────────────────────
  // All fw-* actions that mutate wizData.framework trigger saveFrameworkDebounced()
  // so the state is persisted without the user needing to click "💾 Save Framework".
  // The fw-toggle action (expand/collapse header) is the only exception — it's
  // purely visual and never touches the model.
  'fw-toggle': (el) => { fwToggle(el); },
  'fw-toggle-irops': (el) => { fwToggleIrops(el.dataset.type, el.dataset.code, el); saveFrameworkDebounced(); },
  'fw-toggle-aftersales': (el) => { fwToggleAfterSales(el.dataset.val); saveFrameworkDebounced(); },
  'fw-partial-scope': (el) => { fwTogglePartialScope(el, el.dataset.val); saveFrameworkDebounced(); },
  'fw-pill': (el) => { fwTogglePill(el, el.dataset.mode, el.dataset.group, el.dataset.val); saveFrameworkDebounced(); },
  'fw-offer-pill': (el) => { fwToggleOfferPill(el, el.dataset.group, el.dataset.val); saveFrameworkDebounced(); },
  'fw-pax-type': (el) => { fwTogglePaxType(el, el.dataset.val); saveFrameworkDebounced(); },
  'fw-ancillary': (el) => { fwToggleSimplePill(el, 'ancillaries', el.dataset.val); saveFrameworkDebounced(); },
  'fw-offer-request-form': (el) => { fwToggleOfferRequestForm(el, el.dataset.val); saveFrameworkDebounced(); },
  'fw-offer-search-option': (el) => { fwToggleOfferSearchOption(el, el.dataset.key, el.dataset.val); saveFrameworkDebounced(); },
  'fw-trip-parameter': (el) => { fwToggleTripSearchParameter(el, el.dataset.val); saveFrameworkDebounced(); },
  'fw-offer-combinations-new-seed': clickFwOfferCombinationsNewSeed,
  'fw-place-selection-flow': (el) => { fwTogglePlaceSelectionFlow(el, el.dataset.val); saveFrameworkDebounced(); },
  'fw-return-model': (el) => { fwToggleSimplePill(el, 'returnModels', el.dataset.val); refreshReturnVersionNote(); saveFrameworkDebounced(); },
  'fw-remove-ancillary': (el) => { fwRemoveAncillary(el.dataset.val); },
  'fw-add-ancillary': () => { fwAddCustomAncillary(); },
  // ── Pill toggle (simple self-toggle) ──────────────────────────────────────
  'pill-toggle': (el) => { el.classList.toggle('selected'); },
  // ── Train resource actions (Step 2) ───────────────────────────────────────
  'toggle-train-detail': (el) => { toggleTrainDetail(Number.parseInt(el.dataset.tidx)); },
  'wiz-delete-resource': (el, e) => { e.stopPropagation(); wizDeleteResource(el.dataset.id).catch(reportActionError); },
  'wiz-add-train': () => { wizAddTrain(); },
  'wiz-duplicate-train': (el, e) => { e.stopPropagation(); wizDuplicateTrain(Number.parseInt(el.dataset.tidx)); },
  'wiz-save-train': (el) => { wizSaveTrain(Number.parseInt(el.dataset.tidx)).catch(reportActionError); },
  'wiz-save-all-trains': () => { wizSaveAllTrains().catch(reportActionError); },
  'wiz-discover-timetable': () => { openTimetableDiscovery(); },
  'wiz-download-places': (el) => { downloadPlaces(el).catch(reportActionError); },
  'wiz-fill-calendars': (el) => { fillMissingCalendars(el).catch(reportActionError); },
  'wiz-reprobe-offers': clickWizReprobeOffers,
  'tt-discover-run': () => { runTimetableDiscovery().catch(reportActionError); },
  'tt-discover-close': () => { closeTimetableDiscovery(); },
  'train-add-service': (el) => { trainAddService(Number.parseInt(el.dataset.tidx)); },
  'train-remove-service': clickTrainRemoveService,
  'train-paste-service': (el) => { trainPasteServices(Number.parseInt(el.dataset.tidx)); },
  // ── Journey actions (Step 2, #137) ────────────────────────────────────────
  'toggle-journey-detail': (el) => { toggleJourneyDetail(Number.parseInt(el.dataset.jidx)); },
  'wiz-add-journey': () => { wizAddJourney(); },
  'wiz-find-journeys': () => { openJourneyFinder(); },
  'jf-run': () => { runJourneyFinder(); },
  'jf-close': () => { closeJourneyFinder(); },
  'jf-probe': (el) => { journeyFinderProbe(Number.parseInt(el.dataset.idx, 10)).catch(reportActionError); },
  'probe-keep-trip': (el, e) => { e.stopPropagation(); keepProbedTrip(el.dataset.key, Number.parseInt(el.dataset.idx, 10)).catch(reportActionError); },
  'probe-replace-journey': (el, e) => { e.stopPropagation(); replaceProbedJourney(el.dataset.key).catch(reportActionError); },
  'jf-create': (el) => { journeyFinderCreate(Number.parseInt(el.dataset.idx, 10)); },
  'wiz-duplicate-journey': (el, e) => { e.stopPropagation(); wizDuplicateJourney(Number.parseInt(el.dataset.jidx)); },
  'wiz-delete-journey': (el, e) => { e.stopPropagation(); wizDeleteJourney(el.dataset.id).catch(reportActionError); },
  'wiz-probe-journey': (el, e) => { e.stopPropagation(); wizProbeJourney(Number.parseInt(el.dataset.jidx, 10), el.dataset.id).catch(reportActionError); },
  'wiz-save-journey': (el) => { wizSaveJourney(Number.parseInt(el.dataset.jidx)).catch(reportActionError); },
  'journey-add-leg': (el) => { journeyAddLeg(Number.parseInt(el.dataset.jidx)); },
  'journey-remove-leg': (el) => { journeyRemoveLeg(Number.parseInt(el.dataset.jidx), Number.parseInt(el.dataset.li)); },
  'journey-move-leg': (el) => { journeyMoveLeg(Number.parseInt(el.dataset.jidx), Number.parseInt(el.dataset.li), Number.parseInt(el.dataset.dir)); },
  // ── Scenario creation (Step 3) ────────────────────────────────────────────
  'wiz-scen-type': (el) => { wizSetScenType(el.dataset.val); },
  'wiz-sub-type': (el) => { wizSetSubType(el.dataset.val); },
  'wiz-action': (el) => { wizSetAction(el.dataset.val); },
  'wiz-trip-type': (el) => { wizSetTripType(el.dataset.val); },
  'wiz-pax': (el) => { wizAdjustPax(el.dataset.type, Number.parseInt(el.dataset.delta)); },
  'wiz-scen-array': (el) => { wizToggleScenArray(el.dataset.field, el.dataset.val, el); },
  'wiz-generate': () => { wizGenerateScenario().catch(reportActionError); },
  'goto-section2': (el, e) => { e.preventDefault(); renderWizardStep2InSection(); toggleSection('data'); },
  'refresh-sections': (el, e) => { e.preventDefault(); refreshAllSections().catch(reportActionError); },
  'create-another': (el, e) => { e.preventDefault(); wizInitScenario(); reRenderStep3InSection(); },
};

document.body.addEventListener('click', function(e) {
  const el = findAction(e.target);
  if (!el) return;
  // #515: a control on a read-only scenario card does nothing. It is drawn
  // disabled too; this catches anything that still gets a click through
  // (preventDefault also undoes a checkbox tick before its change event).
  if (isLockedControl(el)) { e.preventDefault(); return; }
  const action = el.dataset.action;
  // Some groups of actions have a handler of their own, tried first: each
  // says whether the action was one of its own.
  if (clickFwList(action, el)) return;   // #887
  if (clickDistributionMode(action, el)) return;   // #936
  if (clickDirectBookingForm(action, el)) return;   // #1524
  if (clickFarePanel(action, el)) return;   // #937
  if (clickScenarioSearch(action)) return;   // #1314
  // Only what the table itself holds: every object also answers to names
  // such as `constructor`, which are no action.
  const act = Object.hasOwn(CLICK_ACTIONS, action) ? CLICK_ACTIONS[action] : null;
  if (act) act(el, e);
});

// ── Change event delegation (selects and checkboxes) ─────────────────────────
// What a change on an element does, by the element's data-action (#1403).
// One function per action that does more than call another; the others are
// written in the table below, CHANGE_ACTIONS. Each takes the element that
// carries the action, and the event when it uses it.
function changeFwConcurrentLimit(el) {
  // Fires on blur / Enter / spinner click. If the user left the input
  // empty or out-of-range (allowed transiently by the input handler),
  // snap the visible value back to the stored model value so no phantom
  // empty / invalid state lingers. A valid value is left alone — it was
  // already saved (or will be by the debounced auto-save below).
  const raw = (el.value || '').trim();
  const n = Number.parseInt(raw, 10);
  if (raw === '' || !Number.isFinite(n) || n < 1 || n > 10) {
    el.value = wizData.framework.concurrentSessionLimit || 1;
  }
}

function changeSetScenarioCode(el) {
  // Rename an existing scenario. Fires on blur / Enter to avoid renaming
  // mid-keystroke (which would flash the list header and race with typing).
  const sci = Number.parseInt(el.dataset.idx);
  const scToRename = state.scenarios[sci];
  if (!scToRename) return;
  const origCode = el.dataset.orig || scToRename.code;
  const normalised = wizNormaliseCustomCode(el.value);
  // Empty → revert to original (can't have a scenario without a code).
  if (!normalised) {
    el.value = origCode;
    return;
  }
  if (normalised === origCode) {
    el.value = normalised;
    return;
  }
  // Reject duplicates — two scenarios with the same code would collide
  // in scenariosToRun and in the data file's code index.
  const dup = state.scenarios.some((x, i) => i !== sci && x.code === normalised);
  if (dup) {
    oscarToast('Another scenario already uses the code "' + normalised + '". Pick a different one.', 'warning');
    el.value = origCode;
    return;
  }
  scToRename.code = normalised;
  // scenariosToRun references the old code string — keep the run-list in
  // sync so the checkbox state survives the rename.
  if (Array.isArray(state.scenariosToRun)) {
    const ri = state.scenariosToRun.indexOf(origCode);
    if (ri !== -1) state.scenariosToRun[ri] = normalised;
  }
  el.value = normalised;
  el.dataset.orig = normalised;
  markDirty();
  // Update just the header row's displayed code (human + raw) without
  // a full renderAll() that would collapse the detail panel.
  const detailWrap = document.getElementById('detail-' + sci);
  const rowHeader = detailWrap?.previousElementSibling;
  if (rowHeader) {
    const human = rowHeader.querySelector('div[data-action="toggle-detail"] > div:first-child');
    const raw   = rowHeader.querySelector('div[data-action="toggle-detail"] > div:nth-child(2)');
    if (raw)   raw.textContent   = normalised;
    if (human) {
      // Preserve trailing ownership/version badges by only rewriting the
      // leading text node. Show the (normalised) code verbatim — never the
      // decoded "friendly" rename.
      const badgeHtml = human.innerHTML.replace(/^[^<]*/, '');
      human.innerHTML = esc(scenarioTitle({ code: normalised })) + ' ' + badgeHtml;
    }
  }
  // Toggle-scenario checkbox uses the code as identifier — refresh its
  // data-code so toggling the run flag after a rename still works.
  const checkbox = rowHeader?.querySelector('input[data-action="toggle-scenario"]');
  if (checkbox) checkbox.dataset.code = normalised;
  // in-run badge element id includes the code — rename its id as well.
  const inrun = document.getElementById('inrun-' + origCode);
  if (inrun) inrun.id = 'inrun-' + normalised;
}

function changeSetScenario(el) {
  const scIdx = Number.parseInt(el.dataset.idx);
  const field = el.dataset.field;
  const newVal = (el.dataset.nullable === 'true' && el.value === '') ? null : el.value;
  setScenarioField(scIdx, field, newVal);
  // scenarioType drives visibility of the Overrule Code field (IROPS),
  // and its allowed values. If the user flips REFUND → EXCHANGE (or the
  // other way) and the new type doesn't support IROPS or doesn't allow
  // the previously selected code, clear the stale overruleCode and
  // re-render the detail so the UI matches the model.
  if (field === 'scenarioType' || field === 'overruleCodeExpectRejection') {
    const sc = state.scenarios[scIdx];
    if (sc) {
      const codesForNew = overruleCodeChoices(sc.scenarioType, sc);
      const typeSupports = fwSupportsIrops(sc.scenarioType);
      if (!typeSupports || !codesForNew.includes(sc.overruleCode)) {
        sc.overruleCode = null;
      }
      // OSDM: SALE scenarios have no after-sales action. A stale PATCH
      // or DELETE carried over from a REFUND/EXCHAGE flow would otherwise
      // persist into the saved datafile.
      if (newVal === 'SALE' || newVal == null) {
        sc.scenarioAction = null;
      }
    }
    const detail = document.getElementById('detail-' + scIdx);
    if (detail?.dataset.rendered) {
      // Preserve which param-section headers were open so the user isn't
      // bounced back to the default section layout.
      const openSections = new Set();
      detail.querySelectorAll('.param-section-head').forEach(h => {
        if (h.nextElementSibling?.classList.contains('open')) {
          openSections.add((h.textContent || '').trim());
        }
      });
      renderScenarioDetail(detail, scIdx);
      detail.querySelectorAll('.param-section-head').forEach(h => {
        const label = (h.textContent || '').trim();
        if (openSections.has(label)) {
          h.nextElementSibling?.classList.add('open');
          const arrow = h.querySelector('.ps-arrow');
          if (arrow) arrow.classList.add('open');
        } else {
          h.nextElementSibling?.classList.remove('open');
          const arrow = h.querySelector('.ps-arrow');
          if (arrow) arrow.classList.remove('open');
        }
      });
    }
  }
}

function changeSetTripField(el) {
  const tIdxF = Number.parseInt(el.dataset.tidx);
  if (el.dataset.field === 'tripType' && tIdxF >= 0) {
    convertTripType(state.tripRequirements[tIdxF], el.value);
    markDirty();
  } else {
    setTripField(tIdxF, el.dataset.field, el.value);
  }
  // tripType drives whether we render legs[] (SPECIFICATION) or a single
  // trip{} block (SEARCH). Switching between them leaves a stale UI
  // unless we re-render the scenario details that reference this trip.
  if (el.dataset.field === 'tripType') {
    const trip = state.tripRequirements[tIdxF];
    document.querySelectorAll('.scenario-detail').forEach(det => {
      if (!det.dataset.rendered) return;
      const sIdx = Number.parseInt(det.id.replace('detail-', ''));
      const sc = state.scenarios[sIdx];
      if (!sc || !scenarioTripIds(sc).includes(trip.id)) return;
      // Preserve which param sections were open
      const openSections = new Set();
      det.querySelectorAll('.param-section-head').forEach(h => {
        if (h.nextElementSibling?.classList.contains('open')) {
          openSections.add((h.textContent || '').trim());
        }
      });
      renderScenarioDetail(det, sIdx);
      det.querySelectorAll('.param-section-head').forEach(h => {
        const label = (h.textContent || '').trim();
        const isOpen = openSections.has(label);
        h.nextElementSibling?.classList.toggle('open', isOpen);
        const arrow = h.querySelector('.ps-arrow');
        if (arrow) arrow.classList.toggle('open', isOpen);
      });
    });
  }
}

function changeSetPaxFamily(el) {
  const sfpIdx = Number.parseInt(el.dataset.pidx);
  const sfpPi  = Number.parseInt(el.dataset.pi);
  const sfpList = state.passengersList[sfpIdx];
  const sfpPax  = sfpList?.passengers?.[sfpPi];
  if (!sfpPax) return;
  const raw = el.value;
  let nextGroup;
  if (raw === '' || raw == null) {
    nextGroup = null;
  } else if (raw === '__new__') {
    const usedNumbers = sfpList.passengers
      .map(p => p && Number.isInteger(p.familyGroup) ? p.familyGroup : null)
      .filter(n => n != null);
    nextGroup = usedNumbers.length > 0 ? Math.max(...usedNumbers) + 1 : 1;
  } else {
    const n = Number.parseInt(raw, 10);
    nextGroup = Number.isInteger(n) ? n : null;
  }
  sfpPax.familyGroup = nextGroup;
  // Joining a family: adopt the family's current lastName (taken from
  // any existing member — first one found wins). This makes the very
  // name-sharing semantics visible immediately.
  if (nextGroup != null) {
    const sibling = sfpList.passengers.find((q, qi) =>
      qi !== sfpPi && q?.familyGroup === nextGroup && q.lastName);
    if (sibling && sibling.lastName !== sfpPax.lastName) {
      sfpPax.lastName = sibling.lastName;
    }
  }
  markDirty();
  // Sync any linked purchaser if the lastName changed above
  syncPurchaserFromPassenger(sfpList, sfpPax);
  // Re-render the whole detail panel so the Family dropdown options,
  // member counts, and compact-row badges all reflect the new state.
  document.querySelectorAll('.scenario-detail').forEach(det => {
    if (!det.dataset.rendered) return;
    const scIdx = Number.parseInt(det.id.replace('detail-', ''));
    const sc = state.scenarios[scIdx];
    if (sc && sc.passengersListId === sfpList.id) {
      reRenderScenarioDetail(scIdx);
    }
  });
}

function changeApplyTripTrain(el) {
  const atScIdx = Number.parseInt(el.dataset.idx);
  const atTIdx  = Number.parseInt(el.dataset.tidx);
  const target  = el.dataset.target; // "trip" or "legs.<n>"
  const raw = el.value; // "<trainId>::<serviceIndex>"
  if (!raw) return;
  const [trainId, svcIdxStr] = String(raw).split('::');
  const svcIdx = Number.parseInt(svcIdxStr, 10) || 0;
  const picked = OscarTripApply.trainService(wizData.resources, trainId, svcIdx);
  if (!picked) return;
  const tripReq = state.tripRequirements[atTIdx];
  if (!tripReq) return;
  // Resolve the target sub-object (trip block or leg N) and populate its
  // scalar fields from the train set's route + the chosen service.
  // Preserve any field neither defines — the user may have typed into it.
  let t;
  if (target === 'trip') {
    tripReq.trip = tripReq.trip || {};
    t = tripReq.trip;
  } else {
    const legIdx = Number.parseInt(target.slice(5), 10); // "legs.3" → 3
    tripReq.legs = tripReq.legs || [];
    tripReq.legs[legIdx] = tripReq.legs[legIdx] || {};
    t = tripReq.legs[legIdx];
  }
  // Same filling as the scenario copy between providers (js/trip-apply.js).
  OscarTripApply.applyTrainService(t, picked.d, picked.svc);
  markDirty();
  // Reset the dropdown to its placeholder so it reads as "apply again"
  // next time (avoids users wondering whether the select remembered
  // their last pick).
  el.value = '';
  reRenderScenarioDetail(atScIdx);
}

function changeApplyTripJourney(el) {
  const ajScIdx = Number.parseInt(el.dataset.idx);
  const ajTIdx  = Number.parseInt(el.dataset.tidx);
  const jid = el.value;
  if (!jid) return;
  const journey = (wizData.resources || []).find(r => String(r.id) === String(jid) && r.resource_type === 'JOURNEY');
  if (!journey) return;
  const tripReq = state.tripRequirements[ajTIdx];
  if (!tripReq) return;
  const legs = journeyToTripLegs(journey);
  if (legs.length === 0) return;
  // A journey is an explicit multi-leg itinerary → SPECIFICATION.
  tripReq.tripType = 'SPECIFICATION';
  tripReq.legs = legs;
  markDirty();
  el.value = '';
  reRenderScenarioDetail(ajScIdx);
}

function changeTogglePurchaserIsPax(el) {
  const tpScIdx = Number.parseInt(el.dataset.idx);
  const tpPrIdx = Number.parseInt(el.dataset.purchIdx);
  const tpPurchList = state.purchaserList[tpPrIdx];
  if (!tpPurchList) return;
  if (!tpPurchList.purchaser) tpPurchList.purchaser = [{}];
  const p0 = tpPurchList.purchaser[0];
  p0.isPassenger = !!el.checked;
  if (p0.isPassenger) {
    // When turning the link ON, default the passengerRef to the first
    // passenger if not already set, then copy its values into the
    // purchaser fields so the UI shows the resolved values immediately.
    const sc = state.scenarios[tpScIdx];
    const paxList = sc && (state.passengersList || []).find(p => p.id === sc.passengersListId);
    const passengers = paxList?.passengers || [];
    if (!p0.passengerRef || !passengers.some(p => p.reference === p0.passengerRef)) {
      p0.passengerRef = passengers[0]?.reference || '';
    }
    const linked = passengers.find(p => p.reference === p0.passengerRef);
    if (linked) syncPurchaserFromPassenger(paxList, linked);
  }
  markDirty();
  reRenderScenarioDetail(tpScIdx);
}

function changeSetPurchaserPassenger(el) {
  const ppScIdx = Number.parseInt(el.dataset.idx);
  const ppPrIdx = Number.parseInt(el.dataset.purchIdx);
  const ppPurchList = state.purchaserList[ppPrIdx];
  if (!ppPurchList) return;
  if (!ppPurchList.purchaser) ppPurchList.purchaser = [{}];
  const pp0 = ppPurchList.purchaser[0];
  pp0.passengerRef = el.value;
  const sc = state.scenarios[ppScIdx];
  const paxList = sc && (state.passengersList || []).find(p => p.id === sc.passengersListId);
  const passengers = paxList?.passengers || [];
  const linked = passengers.find(p => p.reference === el.value);
  if (linked) syncPurchaserFromPassenger(paxList, linked);
  markDirty();
  reRenderScenarioDetail(ppScIdx);
}

function changeSetPax(el) {
  const spxIdx = Number.parseInt(el.dataset.pidx);
  const spxPi  = Number.parseInt(el.dataset.pi);
  const spxField = el.dataset.field;
  // Gender 'None' (empty value) means the field is omitted from the
  // generated request — store null rather than "" so the data file
  // doesn't carry an empty string, and library-bruno's `!= null`
  // guards skip the field cleanly.
  const rawValue = (spxField === 'gender' && el.value === '') ? null : el.value;
  setPaxField(spxIdx, spxPi, spxField, rawValue);
  // When the user flips gender (and it's now a real value, not None),
  // auto-swap the first name to one that matches — but ONLY if the
  // current name looks like one we generated (leave user-typed names
  // alone). 'None' keeps the current name as-is (no gendered pool to
  // pick from).
  if (spxField === 'gender' && rawValue) {
    const pxList = state.passengersList[spxIdx];
    const pxPax  = pxList?.passengers?.[spxPi];
    if (pxPax) {
      if (isAutoGeneratedFirstName(pxPax.firstName)) {
        pxPax.firstName = pickFirstNameForGender(rawValue);
        // Sync the edit-panel firstName input if it's currently rendered.
        const fnInput = document.querySelector(
          'input[data-action="set-pax-text"][data-pidx="' + spxIdx + '"][data-pi="' + spxPi + '"][data-field="firstName"]'
        );
        if (fnInput) fnInput.value = pxPax.firstName;
      }
      if (isAutoGeneratedFirstName(pxPax.updateFirstName)) {
        pxPax.updateFirstName = pickFirstNameForGender(rawValue);
      }
      // Update the compact "firstName lastName" span on the row header.
      const disp = document.querySelector('[data-pax-display="' + spxIdx + '-' + spxPi + '"]');
      if (disp) disp.textContent = (pxPax.firstName || '') + ' ' + (pxPax.lastName || '');
    }
  }
}

function changeChangePaxCategory(el) {
  const cpIdx = Number.parseInt(el.dataset.pidx);
  const cpPi = Number.parseInt(el.dataset.pi);
  const cpScIdx = Number.parseInt(el.dataset.scenidx);
  const newCat = el.value;
  const cpList = state.passengersList[cpIdx];
  if (!cpList?.passengers[cpPi]) return;
  const pax = cpList.passengers[cpPi];
  pax.category = newCat;
  pax.type = WIZ_PAX_TO_OSDM_TYPE[newCat] || 'PERSON';
  const isH = WIZ_HUMAN_PAX_TYPES.includes(newCat);
  if (isH) {
    const ar = WIZ_PAX_DEFAULT_AGES[newCat] || {min:18, max:99};
    pax.dateOfBirth = genDateOfBirth(ar.min, ar.max);
    if (pax.updateDateOfBirth) pax.updateDateOfBirth = genDateOfBirth(ar.min, ar.max);
  }
  markDirty();
  // Re-render through the canonical reRenderScenarioDetail helper —
  // this preserves every param-section's open/closed state AND the
  // window scroll position. The previous inline `det.innerHTML = …`
  // collapsed every section except Passengers and snapped the viewport
  // back to the top, forcing the tester to scroll all the way down and
  // re-open whatever they had open just to keep editing. (v1.11.102)
  reRenderScenarioDetail(cpScIdx);
  // Re-focus the category dropdown so the keyboard / pointer can
  // continue editing without an extra click. The DOM nodes are fresh
  // after the re-render, so we re-query by the same data-attrs.
  const _restored = document.querySelector(
    `select[data-action="change-pax-category"][data-pidx="${cpIdx}"][data-pi="${cpPi}"]`
  );
  if (_restored) _restored.focus();
}

function changeFwSalesHorizon(el) {
  // #704: how many days ahead the provider sells; empty = not declared.
  const value = fwSalesHorizonDays(el.value);
  if (value === undefined) {
    const stored = wizData.framework?.salesHorizonDays;
    el.value = Number.isInteger(stored) ? stored : '';
    return;
  }
  if (value === null) delete wizData.framework.salesHorizonDays;
  else wizData.framework.salesHorizonDays = value;
  saveFrameworkDebounced();
}

// #1625: the zones of the time zone list, made once per page (some 420, each
// with its offset today: a fifth of a second).
let fwZoneChoicesMade = null;
function fwZoneChoices() {
  if (fwZoneChoicesMade === null) fwZoneChoicesMade = OscarProviderTimeZone.zoneChoices();
  return fwZoneChoicesMade;
}

function fwZoneOption(zone, stored) {
  const selected = zone.name === stored ? ' selected' : '';
  const label = zone.offset ? `${zone.city} — ${zone.offset}` : zone.city;
  return `<option value="${esc(zone.name)}"${selected}>${esc(label)}</option>`;
}

function fwZoneGroup(group, stored) {
  const options = group.zones.map((zone) => fwZoneOption(zone, stored)).join('');
  return `<optgroup label="${esc(group.area)}">${options}</optgroup>`;
}

function fwTimeZoneHtml(fw) {
  // #1625: a list of the zones the browser knows, grouped by area, each with
  // its offset today; a zone saved that the list does not hold is kept, as
  // saved. A text field where the browser cannot list its zones.
  const stored = typeof fw.timeZone === 'string' ? fw.timeZone : '';
  const groups = fwZoneChoices();
  if (groups.length === 0) {
    return `<input type="text" id="fw-time-zone" maxlength="64" placeholder="UTC" value="${esc(stored)}" data-action="fw-time-zone" style="width:220px">`;
  }
  const listed = groups.some((group) => group.zones.some((zone) => zone.name === stored));
  const kept = stored !== '' && !listed ? `<option value="${esc(stored)}" selected>${esc(stored)} (as saved)</option>` : '';
  const none = `<option value=""${stored === '' ? ' selected' : ''}>Not declared (UTC)</option>`;
  const options = groups.map((group) => fwZoneGroup(group, stored)).join('');
  return `<select id="fw-time-zone" data-action="fw-time-zone" style="min-width:280px">${none}${kept}${options}</select>`;
}

function changeFwTimeZone(el) {
  // #1625: the zone in which the provider counts its days; empty = UTC.
  const value = String(el.value ?? '').trim();
  const problem = value === '' ? null : OscarProviderTimeZone.timeZoneProblem(value);
  if (problem) {
    const stored = wizData.framework?.timeZone;
    el.value = typeof stored === 'string' ? stored : '';
    oscarToast(problem, 'error');
    return;
  }
  if (value === '') delete wizData.framework.timeZone;
  else wizData.framework.timeZone = value;
  el.value = value;
  saveFrameworkDebounced();
}

function changeFwMaxPax(el) {
  // #699: the provider's maximum number of passengers; empty = not declared.
  const value = fwMaxPassengers(el.value);
  if (value === undefined) {
    const stored = wizData.framework?.maxPassengers;
    el.value = Number.isInteger(stored) ? stored : '';
    return;
  }
  if (value === null) delete wizData.framework.maxPassengers;
  else wizData.framework.maxPassengers = value;
  saveFrameworkDebounced();
}

function changeFwPaxAge(el) {
  const raw = (el.value || '').trim();
  const n = Number.parseInt(raw, 10);
  if (raw === '' || !Number.isFinite(n) || n < 0 || n > 120) {
    const ranges = wizData.framework && wizData.framework.passengerAgeRanges;
    const stored = ranges?.[el.dataset.paxtype]?.[el.dataset.bound];
    if (typeof stored === 'number') el.value = stored;
    return;
  }
  fwSetPaxAge(el.dataset.paxtype, el.dataset.bound, n);
  saveFrameworkDebounced();
}

function changeWizPaxGender(el) {
  // Default gender applied to every passenger of this type when the
  // scenario is generated. Per-passenger refinement is still possible
  // afterwards via the detail row's gender selector.
  if (!wizScenario.passengerGender) wizScenario.passengerGender = {};
  wizScenario.passengerGender[el.dataset.type] = el.value;
}

// Each action of a change and what it does: one line that calls, or the name
// of a function above. A new action is a line here. An action that is not
// here does nothing.
const CHANGE_ACTIONS = {
  'file-upload': (el) => { handleFileUpload(el).catch(reportActionError); },
  'fw-concurrent-limit': changeFwConcurrentLimit,
  'set-scenario-code': changeSetScenarioCode,
  'toggle-scenario': (el, e) => { e.stopPropagation(); toggleScenario(el.dataset.code, el.checked); },
  'set-scenario': changeSetScenario,
  // #359: selects in the Trip Search Criteria sub-panel write via dot-path
  // like the text inputs do, but selects fire 'change', not 'input'.
  'set-trip-path': (el) => { setTripFieldByPath(Number.parseInt(el.dataset.tidx), el.dataset.path, el.value); },
  'set-trip-field': changeSetTripField,
  'set-pax-family': changeSetPaxFamily,
  'journey-leg-pick': (el) => { journeySetLeg(Number.parseInt(el.dataset.jidx), Number.parseInt(el.dataset.li), el.value); },
  'apply-trip-train': changeApplyTripTrain,
  'apply-trip-journey': changeApplyTripJourney,
  'toggle-purchaser-is-pax': changeTogglePurchaserIsPax,
  'set-purchaser-passenger': changeSetPurchaserPassenger,
  'set-pax': changeSetPax,
  'change-pax-category': changeChangePaxCategory,
  'set-offer': (el) => { setOfferField(Number.parseInt(el.dataset.idx), el.dataset.field, el.value || null); },
  'toggle-offer-array': (el) => { toggleOfferArray(Number.parseInt(el.dataset.idx), el.dataset.field, el.dataset.val, el.checked, el); },
  'set-fulfill': (el) => { setFulfillField(Number.parseInt(el.dataset.fidx), el.dataset.field, el.value); },
  // ── Framework wizard change handlers ──────────────────────────────────────
  // Checkbox toggles save immediately (binary state, no mid-edit concern).
  // The number input (fw-pax-age) uses the same empty/out-of-range guard
  // as fw-concurrent-limit: snap the visible value back to the stored one
  // so the user can't leave the field in a broken state.
  'fw-toggle-flow': (el) => { fwToggleFlow(el.dataset.key, el.checked); saveFrameworkDebounced(); },
  'fw-toggle-mode': (el) => { fwToggleMode(el.dataset.mode, el.checked); saveFrameworkDebounced(); },
  'fw-toggle-seatmap': (el) => { fwToggleSeatMap(el.checked); saveFrameworkDebounced(); },
  'fw-sales-horizon': changeFwSalesHorizon,
  'fw-time-zone': changeFwTimeZone,
  'fw-max-pax': changeFwMaxPax,
  'fw-pax-age': changeFwPaxAge,
  // ── Step 3 change handlers ────────────────────────────────────────────────
  'wiz-select-train': (el) => { wizSelectTrain(el.value); },
  'wiz-select-journey': (el) => { wizSelectJourney(el.value); },
  'wiz-flexibility': (el) => { wizScenario.desiredFlexibility = el.value; wizUpdateCodePreview(); },
  'wiz-overrule': (el) => { wizScenario.overruleCode = el.value || null; },
  'wiz-offer-mode': (el) => { wizScenario.offerMode = el.value; },
  'wiz-pax-gender': changeWizPaxGender,
};

// The groups of actions that have a handler of their own. They are tried
// first and in this order, and each says whether the action was one of its
// own. A new group is a line here.
const CHANGE_GROUPS = [
  changePaxAge,
  changePassengerUpdate,
  changeFwList,
  changeOfferOptionDiscovery,
  changeFareAge,
  changeOfferCombination,
  changeCurrencies,
  changeMandatoryReservationForm,
  changeOsdmVersion,
  changeExchange,
  changeTraceContext,
  // #1258: a NON_TRIP trip's fields.
  changeNonTrip,
  changeScenarioSearch,   // #1314
];

document.body.addEventListener('change', function(e) {
  const el = findAction(e.target);
  if (!el) return;
  // #515: refuse, and redraw the card from the unchanged model so the screen
  // shows nothing the save would not keep.
  if (isLockedControl(el)) { reRenderScenarioDetail(cardScenarioIndex(el)); return; }
  const action = el.dataset.action;
  if (CHANGE_GROUPS.some((group) => group(action, el))) return;
  // Only what the table itself holds: every object also answers to names
  // such as `constructor`, which are no action.
  const act = Object.hasOwn(CHANGE_ACTIONS, action) ? CHANGE_ACTIONS[action] : null;
  if (act) act(el, e);
});

// ── Input event delegation (text inputs) ─────────────────────────────────────
// What an input on an element does, by the element's data-action (#1405).
// One function per action that does more than call another; the others are
// written in the table below, INPUT_ACTIONS. Each takes the element that
// carries the action, and the event when it uses it.
// One that serves several actions takes the action as well.
function inputSetScenarioText(el) {
  // #785: a version mid-typing ("3.") is not stored; the field is checked when left.
  if (el.dataset.field === 'osdmVersion' && el.value.trim() && !isOsdmVersionText(el.value)) return;
  setScenarioField(Number.parseInt(el.dataset.idx), el.dataset.field, el.value);
}

function inputSetScenarioMaxWaitMinutes(el) {
  // Per-scenario max wait budget for #204 expiredBookingTest, in minutes.
  // Empty input clears (null = use server default RUN_TIMEOUT_MS).
  // Non-empty must be an integer in [1, 60] — anything else is ignored
  // until the user types a valid value (no spurious saves mid-edit).
  const v = el.value.trim();
  if (v === '') {
    setScenarioField(Number.parseInt(el.dataset.idx), 'expiredBookingMaxWaitMinutes', null);
  } else {
    const n = Number.parseInt(v, 10);
    if (Number.isInteger(n) && n >= 1 && n <= 60) {
      setScenarioField(Number.parseInt(el.dataset.idx), 'expiredBookingMaxWaitMinutes', n);
    }
  }
}

function inputSetScenarioDepartureDays(el) {
  // #704: the scenario's own departure date, in days from the run. Empty
  // clears it; otherwise an integer in [-366, 1000], anything else
  // ignored mid-edit.
  const v = el.value.trim();
  const n = Number(v);
  if (v === '') setScenarioField(Number.parseInt(el.dataset.idx), 'departureDaysFromToday', null);
  else if (Number.isInteger(n) && n >= -366 && n <= 1000) setScenarioField(Number.parseInt(el.dataset.idx), 'departureDaysFromToday', n);
}

function inputSetScenarioReceiptWaitMinutes(el) {
  // #603: how long to wait for the refund receipt, in minutes. Empty
  // clears it (not awaited); otherwise an integer in [1, 60], anything
  // else ignored mid-edit.
  const v = el.value.trim();
  const n = Number.parseInt(v, 10);
  if (v === '') setScenarioField(Number.parseInt(el.dataset.idx), 'refundReceiptMaxWaitMinutes', null);
  else if (Number.isInteger(n) && n >= 1 && n <= 60) setScenarioField(Number.parseInt(el.dataset.idx), 'refundReceiptMaxWaitMinutes', n);
}

function inputSetScenarioMaxWaitOfferMinutes(el) {
  // Per-scenario max wait budget for the expiredOfferTest, in minutes.
  // Same semantics as set-scenario-max-wait-minutes above: empty = null
  // (use server default RUN_TIMEOUT_MS); non-empty must be an integer in
  // [1, 60] — anything else is ignored mid-edit.
  const v = el.value.trim();
  if (v === '') {
    setScenarioField(Number.parseInt(el.dataset.idx), 'expiredOfferMaxWaitMinutes', null);
  } else {
    const n = Number.parseInt(v, 10);
    if (Number.isInteger(n) && n >= 1 && n <= 60) {
      setScenarioField(Number.parseInt(el.dataset.idx), 'expiredOfferMaxWaitMinutes', n);
    }
  }
}

function inputSetScenarioExpiryMaxWait(el, e, action) {
  // Per-scenario Max wait inputs for Phase 3/4/5 expired-X tests. All
  // share the empty=null / [1,60] integer semantics of the booking/offer
  // timers above. Action → field-name map kept local so renaming a field
  // is a one-place edit.
  const _maxWaitFieldByAction = {
    'set-scenario-max-wait-addres-minutes':         'expiredAddReservationOfferMaxWaitMinutes',
    'set-scenario-max-wait-addanc-minutes':         'expiredAddAncillaryOfferMaxWaitMinutes',
    'set-scenario-max-wait-refund-offer-minutes':   'expiredRefundOfferMaxWaitMinutes',
    'set-scenario-max-wait-exchange-offer-minutes': 'expiredExchangeOfferMaxWaitMinutes',
  };
  const _field = _maxWaitFieldByAction[action];
  const v = el.value.trim();
  if (v === '') {
    setScenarioField(Number.parseInt(el.dataset.idx), _field, null);
  } else {
    const n = Number.parseInt(v, 10);
    if (Number.isInteger(n) && n >= 1 && n <= 60) {
      setScenarioField(Number.parseInt(el.dataset.idx), _field, n);
    }
  }
}

function inputSetPaxText(el) {
  // Free-text fields in the per-passenger editor (firstName, lastName,
  // dateOfBirth, email, phoneNumber). Updates the model on every
  // keystroke — no re-render, so focus/caret stay put while typing.
  const sptIdx = Number.parseInt(el.dataset.pidx);
  const sptPi  = Number.parseInt(el.dataset.pi);
  const sptField = el.dataset.field;
  setPaxField(sptIdx, sptPi, sptField, el.value);
  // Keep the compact row-header display in sync when the user edits
  // firstName or lastName from inside the Edit panel — no waiting for
  // a re-render, so the change is immediately visible in the row above.
  if (sptField === 'firstName' || sptField === 'lastName') {
    const pxList = state.passengersList[sptIdx];
    const pxPax  = pxList?.passengers?.[sptPi];
    const disp = document.querySelector('[data-pax-display="' + sptIdx + '-' + sptPi + '"]');
    if (pxPax && disp) disp.textContent = (pxPax.firstName || '') + ' ' + (pxPax.lastName || '');
  }
}

function inputSetPaxReduction(el) {
  const spIdx = Number.parseInt(el.dataset.pidx);
  const spPi  = Number.parseInt(el.dataset.pi);
  const spCi  = Number.parseInt(el.dataset.cidx);
  const spList = state.passengersList[spIdx];
  const spPax  = spList?.passengers?.[spPi];
  if (!spPax) return;
  if (!Array.isArray(spPax.reductionCards)) spPax.reductionCards = [];
  spPax.reductionCards[spCi] = el.value;
  markDirty();
}

function inputSetPaxLoyalty(el) {
  const slIdx = Number.parseInt(el.dataset.pidx);
  const slPi  = Number.parseInt(el.dataset.pi);
  const slCi  = Number.parseInt(el.dataset.cidx);
  const field = el.dataset.field;
  const slList = state.passengersList[slIdx];
  const slPax  = slList?.passengers?.[slPi];
  if (!slPax) return;
  if (!Array.isArray(slPax.loyaltyCards)) slPax.loyaltyCards = [];
  if (!slPax.loyaltyCards[slCi] || typeof slPax.loyaltyCards[slCi] !== 'object') {
    slPax.loyaltyCards[slCi] = { carrierCode: '', cardReference: '' };
  }
  slPax.loyaltyCards[slCi][field] = el.value;
  markDirty();
}

function inputSetOfferCurrency(el) {
  el.value = el.value.toUpperCase();
  setOfferField(Number.parseInt(el.dataset.idx), 'currency', el.value);
}

function inputSetOfferTags(el) {
  const tags = el.value.split(',').map(t => t.trim()).filter(Boolean);
  setOfferField(Number.parseInt(el.dataset.idx), 'productTags', tags.length > 0 ? tags : null);
}

function inputSetOfferReturnOffset(el) {
  const v = el.value.trim();
  const n = Number.parseInt(v, 10);
  // Empty = one-way (clear). Otherwise store a non-negative integer day offset.
  setOfferField(Number.parseInt(el.dataset.idx), 'returnOffsetDays', (v !== '' && Number.isInteger(n) && n >= 0) ? n : null);
}

function inputSetOfferSelections(el) {
  try {
    const parsed = el.value.trim() ? JSON.parse(el.value.trim()) : null;
    setOfferField(Number.parseInt(el.dataset.idx), 'productSelections', parsed);
  } catch (_) { /* invalid JSON — don't save until valid */ }
}

function inputWizOsdmVersion(el) {
  const v = el.value.trim();
  // Skip empty (mid-edit): saving an empty string would then be read back
  // as a falsy osdmVersion and replaced with the default, losing the user
  // previous value without intent. The next re-render (any other action)
  // will snap the displayed value back to the stored one.
  if (!v || !isOsdmVersionText(v)) return;
  wizData.framework.osdmVersion = v;
  refreshReturnVersionNote();
  saveFrameworkDebounced();
}

function inputFwConcurrentLimit(el) {
  // Treat empty / out-of-range input as a mid-edit transient state: don't
  // touch the model and don't trigger a save. Otherwise the user deleting
  // "1" to type "10" would see an immediate save of 1 (clamped default),
  // followed by a re-render that overwrites the input they were about to
  // finish typing — an endless loop from their perspective.
  const raw = (el.value || '').trim();
  if (raw === '' || !/^\d+$/.test(raw)) return;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 1 || n > 10) return;
  wizData.framework.concurrentSessionLimit = n;
  // Debounced auto-save: one PUT 500ms after the last keystroke rather
  // than one per character. renderFrameworkSection preserves the open
  // sub-section state AND the caret position in the focused input so
  // the re-render is invisible to the user.
  saveFrameworkDebounced();
}

function inputWizCurrency(el) {
  el.value = el.value.toUpperCase();
  wizScenario.currency = el.value;
}

function inputWizCustomCode(el) {
  // Store the raw text so the input isn't fighting the user while they
  // type (otherwise lowercase letters would vanish mid-stroke). The
  // normalised form is computed in wizGenCode at render time.
  wizScenario.customCode = el.value;
  wizUpdateCodePreview();
}

// Each action of an input and what it does: one line that calls, or the name
// of a function above. A new action is a line here. An action that is not
// here does nothing.
const INPUT_ACTIONS = {
  'set-scenario-text': inputSetScenarioText,
  'set-scenario-max-wait-minutes': inputSetScenarioMaxWaitMinutes,
  'set-scenario-departure-days': inputSetScenarioDepartureDays,
  'set-scenario-receipt-wait-minutes': inputSetScenarioReceiptWaitMinutes,
  'set-scenario-max-wait-offer-minutes': inputSetScenarioMaxWaitOfferMinutes,
  'set-scenario-max-wait-addres-minutes': inputSetScenarioExpiryMaxWait,
  'set-scenario-max-wait-addanc-minutes': inputSetScenarioExpiryMaxWait,
  'set-scenario-max-wait-refund-offer-minutes': inputSetScenarioExpiryMaxWait,
  'set-scenario-max-wait-exchange-offer-minutes': inputSetScenarioExpiryMaxWait,
  'set-trip-time': (el) => { setTripTimeFieldByPath(Number.parseInt(el.dataset.tidx), el.dataset.path, el.value); },
  'set-trip-path': (el) => { setTripFieldByPath(Number.parseInt(el.dataset.tidx), el.dataset.path, el.value); },
  'set-pax-input': (el) => { setPaxField(Number.parseInt(el.dataset.pidx), Number.parseInt(el.dataset.pi), el.dataset.field, el.value); },
  'set-pax-text': inputSetPaxText,
  'set-pax-reduction': inputSetPaxReduction,
  'set-pax-loyalty': inputSetPaxLoyalty,
  'set-offer-currency': inputSetOfferCurrency,
  'set-offer-tags': inputSetOfferTags,
  'set-offer-return-offset': inputSetOfferReturnOffset,
  'set-offer-return-time': (el) => { setOfferField(Number.parseInt(el.dataset.idx), 'returnTime', el.value || null); },
  'set-offer-return-model': (el) => { setOfferField(Number.parseInt(el.dataset.idx), 'returnModel', el.value || null); },
  'set-offer-return-fulfillments': (el) => { setOfferField(Number.parseInt(el.dataset.idx), 'returnFulfillments', el.value || null); },
  'set-offer-selections': inputSetOfferSelections,
  'set-purchaser': (el) => { setPurchaserField(Number.parseInt(el.dataset.purchIdx), el.dataset.field, el.value); },
  // ── Framework wizard input handlers ───────────────────────────────────────
  'wiz-osdm-version': inputWizOsdmVersion,
  'fw-concurrent-limit': inputFwConcurrentLimit,
  // ── Step 3 input handlers ─────────────────────────────────────────────────
  'wiz-currency': inputWizCurrency,
  'wiz-origin-urn': (el) => { wizScenario.originURN = el.value.trim(); },
  'wiz-dest-urn': (el) => { wizScenario.destinationURN = el.value.trim(); },
  'wiz-custom-code': inputWizCustomCode,
};

// The groups of actions that have a handler of their own. They are tried
// first and in this order, and each says whether the action was one of its
// own. A new group is a line here.
const INPUT_GROUPS = [
  changeExchange,
  changeNonTrip,
  inputTraceState,
  inputLostCard,
  inputDirectBooking,   // #1524
  inputScenarioSearch,   // #1314
  inputRequestedSection,
  inputFareRefundFee,
];

document.body.addEventListener('input', function(e) {
  const el = findAction(e.target);
  if (!el) return;
  if (isLockedControl(el)) { reRenderScenarioDetail(cardScenarioIndex(el)); return; }   // #515, as above
  const action = el.dataset.action;
  if (INPUT_GROUPS.some((group) => group(action, el))) return;
  // Only what the table itself holds: every object also answers to names
  // such as `constructor`, which are no action.
  const act = Object.hasOwn(INPUT_ACTIONS, action) ? INPUT_ACTIONS[action] : null;
  if (act) act(el, e, action);
});

// ── Init ──────────────────────────────────────────────────────────────────────
loadDatafile().catch(reportActionError);
