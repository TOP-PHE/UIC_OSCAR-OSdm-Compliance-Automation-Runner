/* global OscarTripApply, OscarJourneyPlanner, logout, oscarToast */  // defined in other public/ files
/* global ENUMS, datafileSaveHeaders, directBookingPanelHtml, distributionPanelHtml, esc, fwFilter, fwIropsCodesFor,
   isReadOnlyForMe, isTestManager, isTester, loadForEdit, loadedVersion, markDirty, offerRequestPanelHtml,
   offerSearchOptionsPanelHtml, partialScopePanelHtml, placeSelectionFlowsPanelHtml, refreshAllSections,
   returnModelVersionNote, state, throughTicketsPanelHtml, tripSearchParametersHtml, user */  // scenarios.js, loaded before this file by the page
/* global deleteTrainResource, renderTestDataSection, renderWizardStep1InSection, renderWizardStep2InSection,
   renderWizardStep3InSection, saveFrameworkDebounced */  // scenarios-sections.js, loaded before this file by the page
/* global FW_RETURN_MODELS, PLACE_SELECTION_MODES, defaultSalesFlowActions, reRenderScenarioDetail, scenarioTripIds */  // scenarios-detail.js, loaded before this file by the page
/* global fwGroupProductsHtml, fwOfferOptionsHtml, fwProductsHtml, fwReductionCardsHtml, showMsg,
   traceContextPanelHtml */  // scenarios-state.js, loaded before this file by the page
/* global fwTimeZoneHtml */  // scenarios-events.js, a later part of this page's script
// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

// ── Test Config: the creation wizard (#1728) ─────────────────────────────────
// A part of the script of scenarios.html: the three steps of the wizard.
// Step 1 is the Test Framework (its panels, the offer criteria, the
// ancillaries, the passenger types), step 2 the Test Data (the trains and
// their timetable, the timetable discovery, the stop-place lookup, the
// journeys and Find journeys), step 3 the creation of a scenario. It was a
// part of scenarios.js and moved as it was.
//
// The comments above say which names it takes from which other file of the
// script. As it loads it reads only names of the files the page loads before
// it; a name of a later file is read inside a function.

// ─────────────────────────────────────────────────────────────────────────────
// ── Scenario Creation Wizard ──────────────────────────────────────────────────
// ─────────────────────────────────────────────────────────────────────────────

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
${throughTicketsPanelHtml(fw)}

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
