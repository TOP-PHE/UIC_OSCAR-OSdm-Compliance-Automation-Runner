/* global OscarScenarioAccess, OscarFrameworkRules */  // defined in other public/ files
/* global ACTION_HINT, ENUMS, esc, fwDeclaresPartialRefund, fwFilter, fwListWithTexts, fwReturnModels,
   fwSupportsIrops, getFulfillment, getPassengers, getPurchaser, getTrip, isArmed, isMine, isReadOnlyForMe,
   isTestManager, isTester, lbl, markDirty, overruleCodeChoices, partialScopeWarningHtml, returnFieldsLocked,
   returnModelChoices, returnModelUndeclared, scenarioTitle, scenarioTypeBadge, state, tripTypeOptionText, user */  // scenarios.js, loaded before this file by the page
/* global applyScenarioSearch, runListAfterSelectShown, shownScenarioCodes */  // scenarios-sections.js, loaded before this file by the page
/* global PAX_EXPECTED_TYPES, setScenarioField */  // scenarios-state.js, a later part of this page's script
/* global WIZ_FIRST_NAMES_ANY, WIZ_HUMAN_PAX_TYPES, WIZ_PAX_DEFAULT_AGES, WIZ_RANDOM_LAST_NAMES, genPhone,
   journeySummary, normalizeTrainData, randomPick, wizData, wizProfile */  // scenarios-wizard.js, a later part of this page's script
// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

// ── Test Config: the list of scenarios and the detail of one (#1728) ─────────
// A part of the script of scenarios.html: renderAll(), the read-only cards
// (#515), the detail of one scenario and the builders of its fields: the non
// happy flow, the partial refund, the badges, the trip and its search
// criteria, the passengers, the purchaser, what an exchange is for, the offer
// search criteria and the fulfilment. It was a part of scenarios.js and moved
// as it was.
//
// The comments above say which names it takes from which other file of the
// script. As it loads it reads only names of the files the page loads before
// it; a name of a later file is read inside a function.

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
const RETURN_MODEL_OPTIONS = fwListWithTexts(OscarFrameworkRules.RETURN_MODELS, {
  SEPARATE: 'Separate directions (outwardOfferIds) — default',
  COMBINED: 'Both directions in one offer (outboundTripIds, OSDM 3.7+)',
});
// #619: the same models as the Test Framework declares them.
const FW_RETURN_MODELS = fwListWithTexts(OscarFrameworkRules.RETURN_MODELS, {
  SEPARATE: 'Separate directions (one offer each)',
  COMBINED: 'Both directions in one offer (OSDM 3.7+)',
});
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
