/* global logout, oscarToast */  // defined in other public/ files
/* global datafileLoadedVersion, datafileSaveHeaders, dirty, esc, fwUndeclaredArmedCount, isTester, loadDatafile,
   loadForEdit, markDirty, refreshAllSections, state, user */  // scenarios.js, loaded before this file by the page
/* global renderAll, scenarioTripIds */  // scenarios-detail.js, a later part of this page's script
/* global hidePanels, reportActionError, showMsg */  // scenarios-state.js, a later part of this page's script
/* global WIZ_IROPS_MANDATORY, emptyFramework, normalizeTrainData, refreshPlacesStatus, renderWizardStep1,
   renderWizardStep2, renderWizardStep3, wizData, wizInitScenario */  // scenarios-wizard.js, a later part of this page's script
// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

// ── Test Config: the three sections of the page, and the file (#1728) ────────
// A part of the script of scenarios.html: the sections Test Framework, Test
// Data and Test Scenarios as the page draws them, the deletions, the upload
// of a data file, the import of a full configuration, the file the last
// upload replaced, and the search of the scenarios. It was a part of
// scenarios.js and moved as it was.
//
// The comments above say which names it takes from which other file of the
// script. As it loads it reads only names of the files the page loads before
// it; a name of a later file is read inside a function.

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
