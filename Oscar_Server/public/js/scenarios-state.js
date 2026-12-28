/* global OscarFrameworkRules, OscarTraceContext, logout, oscarToast, parseServerTs */  // defined in other public/ files
/* global datafileLoadedVersion, datafileSaveHeaders, dirty, esc, fwSetOfferCombination, incrementVersion,
   isReadOnlyForMe, isTestManager, isTester, markDirty, refreshAllSections, setSaveBtnState, staleSaveMessage, state,
   user */  // scenarios.js, loaded before this file by the page
/* global renderWizardStep1InSection, saveFrameworkDebounced */  // scenarios-sections.js, loaded before this file by the page
/* global NON_TRIP_VALID_FROM, syncPurchaserFromPassenger */  // scenarios-detail.js, loaded before this file by the page
/* global wizData, wizProfile */  // scenarios-wizard.js, a later part of this page's script
// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

// ── Test Config: changing the working copy, saving and downloading (#1728) ───
// A part of the script of scenarios.html: the functions that change a
// scenario, a trip, a passenger, the purchaser, an offer or a fulfilment in
// the page's working copy, the page's messages, Save & Apply, the downloads
// and the warning on unsaved changes. It was a part of scenarios.js and
// moved as it was.
//
// The comments above say which names it takes from which other file of the
// script. As it loads it reads only names of the files the page loads before
// it; a name of a later file is read inside a function.

// ── State mutation helpers ────────────────────────────────────────────────────

// #785: an OSDM version is digits and dots: "3.8" or "3.0.5".
const OSDM_VERSION_PATTERN = OscarFrameworkRules.OSDM_VERSION;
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
