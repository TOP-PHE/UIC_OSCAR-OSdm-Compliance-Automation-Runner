/* global esc, oscarToast, oscarToastAfterNav */  // esc.js, nav.js
// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * checklist-config.js — Test Config's "Provider checklist" box (#862).
 *
 * A Test Manager imports the provider's filled set-up checklist. Each import
 * is kept with its date. An import changes nothing: the box shows what
 * applying it would change, set against the checklist applied before (the
 * answers changed, the Test Framework values, the Test Data added or
 * removed), and the Test Manager applies it, after a confirmation, or
 * discards it. Testers see nothing. The *Html functions are pure (lifted by
 * the page test); the rest is wiring.
 *
 * #1778: what an applied checklist set up and this one gives otherwise is
 * replaced, and the trips that still hold its values corrected, unless the
 * Test Manager unticks it. #1779: every train is shown with the operator and
 * the number read, and once a checklist is applied the box offers to look for
 * the trains of the Test Data in the provider's answers.
 */

const CHECKLIST_BOX_STYLE = 'padding:12px 14px;border-radius:6px;font-size:13px;line-height:1.5;margin-bottom:14px;background:#eceff1;color:#37474f;border:1px solid #cfd8dc;';
const CHECKLIST_STATUS = { waiting: 'waiting for a decision', applied: 'applied', discarded: 'discarded' };

// A value of the framework as a short text.
function checklistValueText(value) {
  if (value === null || value === undefined) return '—';
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text.length > 120 ? `${text.slice(0, 120)}…` : text;
}

function checklistImportLine(item) {
  const by = item.importedBy ? `, by ${esc(item.importedBy)}` : '';
  const decided = item.decidedAt ? ` ${esc(item.decidedAt)}` : '';
  const status = esc(CHECKLIST_STATUS[item.status] || item.status || '');
  return `${esc(item.fileName || 'checklist')} — imported ${esc(item.importedAt || '')}${by} — ${status}${decided}`;
}

// A count read from an answer, as a number whatever the answer holds.
function checklistCount(list) {
  return Array.isArray(list) ? Number(list.length) : 0;
}

/** The box: the last checklist applied, the import control and the list of imports. */
function checklistBoxHtml(imports) {
  const list = Array.isArray(imports) ? imports : [];
  const applied = list.find(i => i.status === 'applied');
  const status = applied
    ? `Last applied: ${esc(applied.fileName || 'checklist')}, imported ${esc(applied.importedAt || '')}, applied ${esc(applied.decidedAt || '')}.`
    : 'No checklist applied yet.';
  let history = '';
  if (list.length) {
    const items = list.map(i => '<li>' + checklistImportLine(i) + '</li>').join('');
    history = `<details style="margin-top:8px"><summary style="cursor:pointer;font-size:12px">Imports kept (${checklistCount(list)})</summary>
        <ul style="margin:6px 0 0 18px;padding:0;font-size:12px">${items}</ul></details>`;
  }
  return `<div style="${CHECKLIST_BOX_STYLE}"><strong>📋 Provider checklist</strong> — ${status}
    <div style="margin-top:8px;display:flex;gap:8px;flex-wrap:wrap;align-items:center">
      <label for="checklist-file" style="font-size:12px">Import a filled checklist (.docx)</label>
      <input id="checklist-file" type="file" accept=".docx" data-checklist-action="import">
    </div>
    <div style="font-size:11px;color:#78909c;margin-top:6px">The checklist sets up the Test Framework and the Test Data. Importing it changes nothing: you see what would change, then apply or discard it. Its answers are kept with the date (never the API and contact answers); the file itself is not.</div>
    ${history}
    ${applied ? checklistTrainsBoxHtml() : ''}
    <div id="checklist-preview"></div></div>`;
}

const CHECKLIST_TH = 'text-align:left;border-bottom:1px solid #cfd8dc;padding:2px 6px';
const CHECKLIST_TD = 'vertical-align:top;border-bottom:1px solid #eceff1;padding:2px 6px;overflow-wrap:anywhere';

function checklistHeadCell(h, i) {
  const width = i === 0 ? 'width:26%;' : '';
  return '<th style="' + width + CHECKLIST_TH + '">' + esc(h) + '</th>';
}

function checklistRow(r) {
  return '<tr>' + r.map(c => '<td style="' + CHECKLIST_TD + '">' + esc(c) + '</td>').join('') + '</tr>';
}

// The first column names a question or a setting: wide enough to stay on one line.
function checklistTable(rows, head) {
  const heads = head.map(checklistHeadCell).join('');
  const body = rows.map(checklistRow).join('');
  return `<table style="width:100%;border-collapse:collapse;font-size:12px;margin-top:4px"><thead><tr>${heads}</tr></thead>
    <tbody>${body}</tbody></table>`;
}

function checklistList(items) {
  const lis = items.map(i => '<li>' + esc(i) + '</li>').join('');
  return `<ul style="margin:4px 0 0 18px;padding:0;font-size:12px">${lis}</ul>`;
}

function checklistHeadHtml(p) {
  const imp = p.import;
  let against = 'No checklist was applied before: everything below is new.';
  if (p.previous) {
    const kind = p.previous.kind === 'ai_analysis' ? 'the checklist imported for the AI analysis' : 'the checklist applied before';
    against = `Compared with ${kind}: ${esc(p.previous.fileName || 'checklist')}, imported ${esc(p.previous.importedAt || '')}.`;
  }
  return `<div><strong>${esc(imp.fileName || 'Checklist')}</strong>, imported ${esc(imp.importedAt || '')} — ${esc(CHECKLIST_STATUS[imp.status] || imp.status)}. ${against}</div>`;
}

function checklistAnswersHtml(changes) {
  if (!Array.isArray(changes)) return '';
  if (!changes.length) return '<div style="margin-top:8px"><strong>Answers changed:</strong> none.</div>';
  const table = checklistTable(changes.map(c => [c.question, c.before ?? '—', c.after ?? '—']), ['Question', 'Before', 'Now']);
  return `<details open style="margin-top:8px"><summary style="cursor:pointer"><strong>Answers changed (${checklistCount(changes)})</strong></summary>${table}</details>`;
}

function checklistFrameworkHtml(fw) {
  const changes = Array.isArray(fw.changes) ? fw.changes : [];
  const title = fw.created ? 'Test Framework (created)' : 'Test Framework';
  let html = `<div style="margin-top:8px"><strong>${title}:</strong> no change.</div>`;
  if (changes.length) {
    const open = changes.length <= 30 ? 'open ' : '';
    const table = checklistTable(changes.map(c => [c.path, checklistValueText(c.before), checklistValueText(c.after)]), ['Setting', 'Now', 'After']);
    html = `<details ${open}style="margin-top:8px"><summary style="cursor:pointer"><strong>${title}: ${checklistCount(changes)} value(s) change</strong></summary>${table}</details>`;
  }
  if (Array.isArray(fw.unplaced) && fw.unplaced.length) {
    html += `<div style="margin-top:4px;color:#7a4f01">Answers OSCAR cannot place in the framework (set them by hand if needed):${checklistList(fw.unplaced)}</div>`;
  }
  return html;
}

// #1779: a train set or journey with what was read of it.
function checklistResourceText(r) {
  if (r.type === 'JOURNEY') {
    const legs = Array.isArray(r.legs) && r.legs.length ? ' — ' + r.legs.join('; ') : '';
    return 'Journey: ' + r.label + legs;
  }
  const services = Array.isArray(r.services) && r.services.length ? r.services.join('; ') : 'no train';
  return 'Train set: ' + r.label + ' — ' + (r.operator ? 'operator ' + r.operator : 'no operator code') + ' — ' + services;
}

function checklistTick(id, action, ticked, label) {
  return `<input type="checkbox" id="${id}" data-checklist-action="${action}"${ticked ? ' checked' : ''}> <label for="${id}">${label}</label>`;
}

function checklistWhatLine(c) {
  return c.label + ' — ' + (Array.isArray(c.what) ? c.what.join('; ') : '');
}

// #1778: the train sets and journeys an earlier checklist made that this one
// gives otherwise, replaced unless the box is unticked.
function checklistCorrectionsHtml(corrections) {
  const sets = Array.isArray(corrections?.sets) ? corrections.sets : [];
  const left = Array.isArray(corrections?.left) ? corrections.left : [];
  let html = '';
  if (sets.length) {
    const tick = checklistTick('checklist-corrections', 'corrections', corrections.choice !== 'keep',
      `replace what an earlier checklist set up and this one gives otherwise (${checklistCount(sets)})`);
    html += `<div style="font-size:12px;margin-top:4px">${tick}${checklistList(sets.map(checklistWhatLine))}</div>`;
  }
  if (left.length) {
    html += `<div style="font-size:12px;margin-top:4px;color:#7a4f01">Given otherwise by this checklist, but left as they are:${checklistList(left.map(l => l.label + ': ' + l.reason))}</div>`;
  }
  return html;
}

// "2 scenarios: A, B"; one trip may be that of eighty: the first ones are named.
function checklistUsersText(scenarios) {
  const codes = Array.isArray(scenarios) ? scenarios : [];
  if (!codes.length) return 'a trip no scenario uses';
  const more = codes.length > 6 ? `, … and ${codes.length - 6} more` : '';
  return `${codes.length} scenario${codes.length > 1 ? 's' : ''}: ${codes.slice(0, 6).join(', ')}${more}`;
}

// #1778: the trips of the data file that still hold an earlier checklist's values.
function checklistTripsHtml(trips) {
  if (trips?.unavailable) return '<div style="font-size:12px;margin-top:4px;color:#7a4f01">Trips not looked at: ' + esc(trips.unavailable) + '</div>';
  const changes = Array.isArray(trips?.changes) ? trips.changes : [];
  if (!changes.length) return '';
  const tick = checklistTick('checklist-trips', 'trips', trips.choice !== 'keep',
    `correct the trips of your scenarios that still hold those values (${checklistCount(changes)})`);
  const lines = changes.map(c => (c.what || []).join('; ') + ' — ' + checklistUsersText(c.scenarios));
  return `<div style="font-size:12px;margin-top:4px">${tick}${checklistList(lines)}</div>`;
}

function checklistTestDataHtml(td, p) {
  const add = Array.isArray(td.add) ? td.add : [];
  const remove = Array.isArray(td.remove) ? td.remove : [];
  const replace = td.mode === 'replace';
  const html = [`<div style="margin-top:8px"><strong>Test Data</strong>
    <span style="margin-left:8px;font-size:12px">
      <input type="radio" id="checklist-td-add" name="checklist-td" value="add" data-checklist-action="mode"${replace ? '' : ' checked'}> <label for="checklist-td-add">add to the trains and journeys there</label>
      <input type="radio" id="checklist-td-replace" name="checklist-td" value="replace" data-checklist-action="mode"${replace ? ' checked' : ''} style="margin-left:8px"> <label for="checklist-td-replace">replace them</label>
    </span></div>`];
  const added = add.length
    ? `<div style="font-size:12px">Added (${checklistCount(add)}):${checklistList(add.map(checklistResourceText))}</div>`
    : '<div style="font-size:12px">Nothing to add.</div>';
  html.push(added);
  const kept = Array.isArray(td.kept) ? td.kept : [];
  if (kept.length) html.push(`<details style="font-size:12px"><summary style="cursor:pointer">Already there, left as they are: ${checklistCount(kept)}.</summary>${checklistList(kept.map(checklistResourceText))}</details>`);
  if (remove.length) html.push(`<div style="font-size:12px;color:#b71c1c">Removed (${checklistCount(remove)}):${checklistList(remove.map(checklistResourceText))}</div>`);
  html.push(checklistCorrectionsHtml(td.corrections), checklistTripsHtml(p.trips));
  if (Array.isArray(p.skipped) && p.skipped.length) html.push(`<div style="font-size:12px;margin-top:4px;color:#7a4f01">From the checklist, not built:${checklistList(p.skipped)}</div>`);
  if (Array.isArray(p.notes) && p.notes.length) html.push(`<div style="font-size:12px;margin-top:4px;color:#7a4f01">To check:${checklistList(p.notes)}</div>`);
  return html.join('');
}

function checklistScenarioLine(c) {
  const toComplete = Array.isArray(c.toComplete) && c.toComplete.length ? ' (to complete: ' + c.toComplete.join('; ') + ')' : '';
  const on = Array.isArray(c.on) && c.on.length ? ' [on ' + c.on.join(', then exchanged to ') + ']' : '';
  return c.code + ' — ' + (c.purpose || '') + on + toComplete;
}

function checklistScenarioChoiceHtml(copy) {
  return `<span style="margin-left:8px;font-size:12px">
      <input type="radio" id="checklist-sc-copy" name="checklist-sc" value="copy" data-checklist-action="scenarios"${copy ? ' checked' : ''}> <label for="checklist-sc-copy">copy them</label>
      <input type="radio" id="checklist-sc-none" name="checklist-sc" value="none" data-checklist-action="scenarios"${copy ? '' : ' checked'} style="margin-left:8px"> <label for="checklist-sc-none">do not copy</label>
    </span>`;
}

// #862 PR 2: the reference scenarios of the catalogue the new framework allows.
function checklistScenariosHtml(sc) {
  if (!sc) return '';
  const head = '<div style="margin-top:8px"><strong>Reference scenarios</strong>';
  if (sc.unavailable) return head + ': ' + esc(sc.unavailable) + '</div>';
  const copy = sc.choice !== 'none';
  const list = Array.isArray(sc.copy) ? sc.copy : [];
  const html = [head + checklistScenarioChoiceHtml(copy) + '</div>'];
  if (!list.length) {
    html.push('<div style="font-size:12px">None to copy.</div>');
  } else if (copy) {
    const items = checklistList(list.map(checklistScenarioLine));
    html.push(`<details style="font-size:12px"><summary style="cursor:pointer">Copied (${checklistCount(list)}): each trip on the first train set of this checklist, or a journey of as many legs, as named on each line. The copies are yours and in no run list.</summary>${items}</details>`);
  } else {
    html.push(`<div style="font-size:12px">${checklistCount(list)} could be copied; none will be.</div>`);
  }
  const there = Array.isArray(sc.alreadyThere) ? sc.alreadyThere : [];
  if (there.length) html.push(`<div style="font-size:12px">Already in the data file, left as they are: ${checklistCount(there)}.</div>`);
  const notDeclared = Array.isArray(sc.notDeclared) ? sc.notDeclared : [];
  if (notDeclared.length) {
    const items = checklistList(notDeclared.map(n => n.code + ' needs ' + (Array.isArray(n.missing) ? n.missing.join(', ') : '')));
    html.push(`<details style="font-size:12px;color:#7a4f01"><summary style="cursor:pointer">Not copied, the Test Framework does not declare what they need (${checklistCount(notDeclared)})</summary>${items}</details>`);
  }
  const noJourney = Array.isArray(sc.noJourney) ? sc.noJourney : [];
  if (noJourney.length) {
    const items = checklistList(noJourney.map(n => n.code + ': no journey of ' + (Array.isArray(n.legs) ? n.legs.join(' or ') : '') + ' legs'));
    html.push(`<details style="font-size:12px;color:#7a4f01"><summary style="cursor:pointer">Not copied, no journey of as many legs in the Test Data (${checklistCount(noJourney)})</summary>${items}</details>`);
  }
  const noTestData = Array.isArray(sc.noTestData) ? sc.noTestData : [];
  if (noTestData.length) html.push(`<div style="font-size:12px;color:#7a4f01">Not copied, no train set in the Test Data: ${checklistCount(noTestData)}.</div>`);
  // #1019: sent as a trip specification, which names the train's number and operator code.
  const noNamedTrain = Array.isArray(sc.noNamedTrain) ? sc.noNamedTrain : [];
  if (noNamedTrain.length) html.push(`<div style="font-size:12px;color:#7a4f01">Not copied, no train of the Test Data names its number and operator code, which a trip specification sends: ${checklistCount(noNamedTrain)}.</div>`);
  return html.join('');
}

/** What applying a checklist would change, with the buttons to decide. */
function checklistPreviewHtml(p) {
  if (!p?.import) return '';
  const parts = [
    checklistHeadHtml(p),
    checklistAnswersHtml(p.answerChanges),
    checklistFrameworkHtml(p.framework || {}),
    checklistTestDataHtml(p.testData || {}, p),
    checklistScenariosHtml(p.scenarios),
  ];
  if (p.import.status === 'waiting') {
    parts.push(`<div style="margin-top:10px;display:flex;gap:8px">
      <button class="btn btn-success btn-sm" data-checklist-action="apply">Apply these changes</button>
      <button class="btn btn-secondary btn-sm" data-checklist-action="discard">Discard this checklist</button></div>`);
  }
  return `<div style="margin-top:10px;padding:10px;border-radius:6px;background:#fff;border:1px solid #cfd8dc;color:#263238">${parts.join('')}</div>`;
}

// ── The trains of the Test Data, looked for at the provider (#1779) ─────────

function checklistTrainsBoxHtml() {
  return `<details id="checklist-trains" style="margin-top:8px"><summary style="cursor:pointer;font-size:12px">Trains of the Test Data: what was read, and whether the provider knows them</summary>
      <div style="margin:6px 0"><button class="btn btn-secondary btn-sm" data-checklist-action="check-trains">Check these trains with the provider</button>
        <span style="font-size:11px;color:#78909c;margin-left:6px">Asks its API for offers on each route: three days, then once more at the time of a train not seen. Changes no train and no scenario.</span></div>
      <div id="checklist-trains-list" style="font-size:12px"></div></details>`;
}

function checklistClock(time) {
  const m = /^\d{2}:\d{2}/.exec(typeof time === 'string' ? time : '');
  return m ? m[0] : '';
}

// A train set of the Test Data with what the last check found, or null.
function checklistTrainOf(resource) {
  if (resource?.resource_type !== 'TRAIN') return null;
  let data = resource.data;
  if (typeof data === 'string') { try { data = JSON.parse(data); } catch { data = null; } }
  if (!data || typeof data !== 'object') data = {};
  const services = (Array.isArray(data.services) ? data.services : []).map(s => (s?.vehicleNumber || 'no train number')
    + ' ' + [checklistClock(s?.departureTime), checklistClock(s?.arrivalTime)].filter(Boolean).join('–'));
  const probe = data.offerProbe && Array.isArray(data.offerProbe.findings) ? data.offerProbe : null;
  return { type: 'TRAIN', label: resource.label || '', operator: data.operatorCode || '', services, probe };
}

function checklistTrainHtml(t) {
  let found = '<div style="color:#78909c">Not checked with the provider.</div>';
  if (t.probe) {
    const on = esc(String(t.probe.probedAt || '').slice(0, 10));
    found = t.probe.findings.length
      ? `<div style="color:#7a4f01">Checked ${on}:${checklistList(t.probe.findings)}</div>`
      : `<div style="color:#2e7d32">Checked ${on}: no difference found.</div>`;
  }
  return '<li style="margin-bottom:4px">' + esc(checklistResourceText(t)) + found + '</li>';
}

/** The train sets of the Test Data (GET /v1/company/test-resources), each with its last check. */
function checklistTrainsHtml(resources) {
  const trains = (Array.isArray(resources) ? resources : []).map(checklistTrainOf).filter(Boolean);
  if (!trains.length) return '<div>No train set in the Test Data.</div>';
  return '<ul style="margin:4px 0 0 18px;padding:0">' + trains.map(checklistTrainHtml).join('') + '</ul>';
}

// ── Applying: what is asked, and what is said after ─────────────────────────

/** The confirmation asked before applying `preview` with `choices`. */
function checklistConfirmText(preview, choices) {
  const adding = choices.testData === 'add';
  const replaced = adding && choices.corrections === 'replace' ? checklistCount(preview.testData?.corrections?.sets) : 0;
  const trips = choices.trips === 'correct' ? checklistCount(preview.trips?.changes) : 0;
  const copying = choices.scenarios === 'copy' ? checklistCount(preview.scenarios?.copy) : 0;
  return [
    'Apply this checklist to the Test Framework and the Test Data, as shown?',
    adding ? '' : 'The trains and journeys now in the Test Data are removed first.',
    replaced ? `${replaced} train set(s) or journey(s) of an earlier checklist are replaced.` : '',
    trips ? `${trips} trip(s) of your scenarios are corrected.` : '',
    copying ? `${copying} reference scenario(s) are copied into the data file, in no run list.` : 'No scenario is copied.',
    'The endpoint and the credentials are not changed.',
  ].filter(Boolean).join('\n\n');
}

/** What is said once a checklist is applied: { text, kind }, from the server's answer. */
function checklistAppliedText(answer) {
  const start = 'The checklist is applied to the Test Framework and the Test Data.';
  const errors = [answer.trips?.error, answer.scenarios?.error].filter(Boolean);
  if (errors.length) return { text: [start, ...errors].join(' '), kind: 'error' };
  const corrected = Number(answer.trips?.corrected) || 0;
  const copied = checklistCount(answer.scenarios?.copied);
  const done = [corrected ? `${corrected} trip(s) corrected.` : '', copied ? `${copied} reference scenario(s) copied.` : ''];
  return { text: [start, ...done].filter(Boolean).join(' '), kind: 'success' };
}

// An import id from an answer: a UUID (the server makes them with
// crypto.randomUUID), else null. Only that goes into a request address.
const CHECKLIST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function checklistIdOf(value) {
  const text = typeof value === 'string' ? value : '';
  return CHECKLIST_ID.test(text) ? text.toLowerCase() : null;
}

(function () {
  if (typeof document === 'undefined') return;
  const box = document.getElementById('checklist-config');
  if (!box) return;
  let user = {};
  try { user = JSON.parse(localStorage.getItem('oscar_user') || '{}'); } catch { user = {}; }
  if (user.role !== 'test_manager') return;
  let current = null;   // the preview shown
  const TRAINS_SHOWN = 'oscar_checklist_trains';

  async function detailOf(res, fallback) {
    try { return (await res.json()).detail || fallback; } catch { return fallback; }
  }
  const previewBox = () => document.getElementById('checklist-preview');
  function showPreview(p) {
    current = p;
    const at = previewBox();
    if (at) at.innerHTML = checklistPreviewHtml(p);
  }

  async function refresh() {
    const res = await fetch('/v1/company/checklists');
    if (!res.ok) { box.innerHTML = ''; return; }
    const { imports } = await res.json();
    box.innerHTML = checklistBoxHtml(imports);
    // #1779: opened by itself once, after a checklist was applied.
    const trains = document.getElementById('checklist-trains');
    if (trains && sessionStorage.getItem(TRAINS_SHOWN)) {
      sessionStorage.removeItem(TRAINS_SHOWN);
      trains.open = true;
    }
    const waiting = (imports || []).find(i => i.status === 'waiting');
    if (waiting) await loadPreview(waiting.id, {});
  }

  // The choices of the preview shown, as the requests name them.
  function choicesShown() {
    return {
      testData: current?.testData?.mode === 'replace' ? 'replace' : 'add',
      corrections: current?.testData?.corrections?.choice === 'keep' ? 'keep' : 'replace',
      trips: current?.trips?.choice === 'keep' ? 'keep' : 'correct',
      scenarios: current?.scenarios?.choice === 'none' ? 'none' : 'copy',
    };
  }

  async function loadPreview(value, choices) {
    const id = checklistIdOf(value);
    if (id === null) return;
    const res = await fetch(`/v1/company/checklists/${id}/preview?${new URLSearchParams(choices)}`);
    if (!res.ok) { oscarToast(await detailOf(res, 'The preview could not be made.'), 'error'); return; }
    showPreview(await res.json());
  }

  async function importFile(file) {
    const form = new FormData();
    form.append('checklist', file, file.name);
    const res = await fetch('/v1/company/checklists', { method: 'POST', body: form });
    if (!res.ok) { oscarToast(await detailOf(res, 'The checklist could not be imported.'), 'error'); return; }
    const preview = await res.json();
    await refresh();
    showPreview(preview);
  }

  async function apply() {
    if (!current) return;
    const choices = choicesShown();
    if (!confirm(checklistConfirmText(current, choices))) return;
    const id = checklistIdOf(current.import.id);
    if (id === null) return;
    const res = await fetch(`/v1/company/checklists/${id}/apply`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ hash: current.hash, ...choices }),
    });
    if (res.status === 409) {
      const body = await res.json().catch(() => ({}));
      oscarToast(body.detail || 'Something changed since this preview.', 'error');
      if (body.preview) showPreview(body.preview);
      return;
    }
    if (!res.ok) { oscarToast(await detailOf(res, 'The checklist could not be applied.'), 'error'); return; }
    const said = checklistAppliedText(await res.json().catch(() => ({})));
    sessionStorage.setItem(TRAINS_SHOWN, '1');
    oscarToastAfterNav(said.text, said.kind);
    window.location.reload();
  }

  async function discard() {
    if (!current || !confirm('Discard this checklist? It stays in the list of imports.')) return;
    const id = checklistIdOf(current.import.id);
    if (id === null) return;
    const res = await fetch(`/v1/company/checklists/${id}/discard`, { method: 'POST' });
    if (!res.ok) { oscarToast(await detailOf(res, 'The checklist could not be discarded.'), 'error'); return; }
    current = null;
    await refresh();
  }

  // #1779: the train sets stored, each with its last check.
  async function loadTrains() {
    const at = document.getElementById('checklist-trains-list');
    if (!at) return;
    const res = await fetch('/v1/company/test-resources');
    if (!res.ok) { oscarToast(await detailOf(res, 'The Test Data could not be read.'), 'error'); return; }
    at.innerHTML = checklistTrainsHtml(await res.json());
  }

  async function checkTrains(button) {
    button.disabled = true;
    try {
      oscarToast('Looking for the trains in the provider\'s answers…', 'info');
      const res = await fetch('/v1/company/test-resources/reprobe-offers', { method: 'POST' });
      if (!res.ok) { oscarToast(await detailOf(res, 'The trains could not be checked.'), 'error'); return; }
      const routes = (await res.json()).routes || [];
      const silent = checklistCount(routes.filter(r => !r.probed));
      await loadTrains();
      if (silent) oscarToast(`The provider gave no usable answer for ${silent} of ${checklistCount(routes)} route(s): their trains are not checked.`, 'warn');
      else oscarToast('The trains are checked: the list says what the provider answered.', 'success');
    } finally {
      button.disabled = false;
    }
  }

  const report = err => oscarToast(err.message, 'error');
  // Each choice of the preview, and the value its control asks for.
  const CONTROLS = {
    mode: el => ({ testData: el.value }),
    corrections: el => ({ corrections: el.checked ? 'replace' : 'keep' }),
    trips: el => ({ trips: el.checked ? 'correct' : 'keep' }),
    scenarios: el => ({ scenarios: el.value }),
  };
  box.addEventListener('change', (e) => {
    const input = e.target.closest('[data-checklist-action="import"]');
    if (input?.files?.[0]) importFile(input.files[0]).catch(report);
    const action = e.target.dataset?.checklistAction;
    if (current && Object.hasOwn(CONTROLS, action)) loadPreview(current.import.id, { ...choicesShown(), ...CONTROLS[action](e.target) }).catch(report);
  });
  // "toggle" does not bubble: listened to on the way down.
  box.addEventListener('toggle', (e) => {
    if (e.target.id === 'checklist-trains' && e.target.open) loadTrains().catch(report);
  }, true);
  box.addEventListener('click', (e) => {
    const check = e.target.closest('[data-checklist-action="check-trains"]');
    if (check) checkTrains(check).catch(report);
    if (e.target.closest('[data-checklist-action="apply"]')) apply().catch(report);
    if (e.target.closest('[data-checklist-action="discard"]')) discard().catch(report);
  });
  refresh().catch(() => { box.innerHTML = ''; });
})();
