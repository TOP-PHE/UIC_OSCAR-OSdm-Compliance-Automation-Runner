/* global oscarReportError */  // nav.js, loaded before it by the page
/* global company, userRole, isPlatformUser, isCertifier, escHtml, loadRuns */  // report-builder.js, loaded before it by the page
// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0
//
// The coverage report of report-builder.html: how far what the Test Framework
// declares is tested, by function and by capability, the positions taken on
// its points, and the published coverage reports. It is the second part of
// the page's script, moved out of the page (#1423) with the first, and a file
// of its own since #1728: it was the end of report-builder.js and moved as it
// was.
//
// The page loads it after report-builder.js, whose names it reads (the
// second line above); report-builder.js reads none of this file's names. It
// is the last script of the page, so its last line is the page's: the first
// reading of the runs is asked once every card is wired, as before.

/* ── Test Framework coverage (#956) ─────────────────────────────────────────
 * GET /v1/company/coverage: how far what the Test Framework declares is
 * tested, for the company or provider selected. Not tied to a run. The
 * company's members only: the card is not drawn for administrators and
 * certifiers, whom the route refuses.
 */
const COVERAGE_STATES = {
  passed: 'Passed', defects: 'Passed with defects', failed: 'Failed', 'never-run': 'Never run', 'not-covered': 'No scenario',
  'not-declared': 'Not supported (not declared)', 'declared-not-supported': 'Not supported (declared)'
};
const COVERAGE_DECLARATIONS = {
  declared: 'Declared', 'not-declared': 'Not declared', 'every-value': 'Every value declared',
  'declared-not-supported': 'Declared not supported'
};
// #972: the results of the coverage by capability, and the kinds of points.
const CAPABILITY_RESULTS = {
  passed: 'Passed', deviation: 'Passed with deviation', points: 'Passed with points', blocked: 'Blocked',
  'not-supported': 'Not supported by the provider', 'not-tested': 'Not tested', 'out-of-scope': 'Out of scope',
  refused: 'Refused as expected', 'not-refused': 'Not refused', 'not-run': 'Not run'
};
// #972 part 4: what changed since the previous shared report, as the workbook names it.
const CHANGE_LABELS = {
  fixed: 'Fixed', still: 'Still open', new: 'New', notRetested: 'Not run again'
};
const POINT_KINDS = {
  provider: 'For the provider', accepted: 'Accepted deviations', unsupported: 'Not supported by the provider (not counted against it)',
  question: 'Questions on the specification', oscar: 'OSCAR\'s own points (not counted against the provider)'
};
let coverageData = null;

function coverageStateLabel(state) {
  return Object.hasOwn(COVERAGE_STATES, state) ? COVERAGE_STATES[state] : String(state || '');
}

function coverageDeclarationLabel(declaration) {
  return Object.hasOwn(COVERAGE_DECLARATIONS, declaration) ? COVERAGE_DECLARATIONS[declaration] : String(declaration || '');
}

function coverageRunAgainLabel(value) {
  if (value === true) return 'to run again';
  if (value === false) return 'up to date';
  return '';
}

function coverageSummaryText(summary, days) {
  var s = summary || {};
  var parts = [
    s.declared + ' function(s) declared', s.covered + ' with a scenario', s.passed + ' passed',
    (s.withDefects || 0) + ' passed with defects', s.failed + ' failed', s.neverRun + ' never run', s.notCovered + ' without a scenario',
    s.toRunAgain + ' to run again'
  ];
  var latest = s.latestRunAt ? 'latest run ' + s.latestRunAt : 'no run';
  return parts.join(' · ') + ' — runs of the last ' + days + ' day(s), ' + latest + '.';
}

function coverageScenarioText(s) {
  var text = s.code + ': ' + coverageStateLabel(s.result);
  if (s.run) text += ' (' + s.run.passed + ' passed, ' + s.run.failed + ' failed, ' + (s.run.at || '?') + ')';
  var again = coverageRunAgainLabel(s.toRunAgain);
  if (again) text += ', ' + again;
  return text;
}

function coverageFindingText(f) {
  return f.title + ' (' + f.category + ', ' + f.status + (f.scenarioCode ? ', ' + f.scenarioCode : '') + ')';
}

function coverageRowsHtml(functions) {
  var group = null;
  return (functions || []).map(function(f) {
    var head = '';
    if (f.group !== group) {
      group = f.group;
      head = '<tr><th colspan="4">' + escHtml(group) + '</th></tr>';
    }
    var findings = (f.findings || []).map(function(x) { return '<li>' + escHtml(coverageFindingText(x)) + '</li>'; }).join('');
    return head + '<tr><td>' + escHtml(f.label) + '</td>'
      + '<td><span class="cov-state cov-' + escHtml(f.state) + '">' + escHtml(coverageStateLabel(f.state)) + '</span>'
      + (f.toRunAgain ? '<br><small>to run again</small>' : '') + '</td>'
      + '<td>' + coverageFunctionScenariosHtml(f.scenarios) + '</td>'
      + '<td>' + (findings ? '<ul class="cov-list">' + findings + '</ul>' : '-') + '</td></tr>';
  }).join('');
}

// #972 G3: a function's scenarios as the flow view shows them: the counts,
// those not passed (ten at most), and the whole list folded.
function coverageFunctionScenariosHtml(list) {
  var all = Array.isArray(list) ? list : [];
  if (all.length === 0) return '-';
  var count = function(r) { return all.filter(function(s) { return s.result === r; }).length; };
  var counts = { scenarios: all.length, passed: count('passed'), withDefects: count('defects'), failed: count('failed'), neverRun: count('never-run') };
  var notPassed = all.filter(function(s) { return s.result !== 'passed'; });
  var shown = notPassed.slice(0, 10).map(function(s) { return '<li>' + escHtml(coverageScenarioText(s)) + '</li>'; }).join('');
  if (notPassed.length > 10) shown += '<li>' + escHtml('… and ' + (notPassed.length - 10) + ' more') + '</li>';
  return escHtml(coverageCountsText(counts))
    + (shown ? '<ul class="cov-list cov-failed-list">' + shown + '</ul>' : '')
    + '<details><summary>Scenarios</summary><ul class="cov-list">'
    + all.map(function(s) { return '<li>' + escHtml(coverageScenarioText(s)) + '</li>'; }).join('') + '</ul></details>';
}

function coverageNotDeclaredHtml(list) {
  if (!Array.isArray(list) || list.length === 0) return '';
  return '<div class="cov-note"><strong>Scenarios testing what the Test Framework does not declare</strong><ul class="cov-list">'
    + list.map(function(n) { return '<li>' + escHtml(n.code) + ': ' + escHtml((n.warnings || []).join(', ')) + '</li>'; }).join('')
    + '</ul></div>';
}

function coverageCountsText(c) {
  var n = c || {};
  return (n.passed || 0) + ' of ' + (n.scenarios || 0) + ' scenario(s) passed (' + (n.withDefects || 0) + ' with defects, '
    + (n.failed || 0) + ' failed, ' + (n.neverRun || 0) + ' never run)';
}

// A run id read from the answer, put in a link only when it is a UUID.
function coverageRunIdOf(id) {
  return typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ? id : '';
}

// The scenarios of a row that did not pass, blocked first, each linked to its run.
function coverageFailedHtml(list) {
  if (!Array.isArray(list) || list.length === 0) return '';
  return '<ul class="cov-list cov-failed-list">' + list.map(function(f) {
    var id = coverageRunIdOf(f.runId);
    var name = id ? '<a href="/run-detail.html?id=' + encodeURIComponent(id) + '">' + escHtml(f.code) + '</a>' : escHtml(f.code);
    var where = f.step ? ' at ' + f.step : '';
    var check = f.check ? ' — ' + f.check : '';
    return '<li>' + name + ': <strong>' + escHtml(coverageStateLabel(f.result)) + '</strong>' + escHtml(where + check) + '</li>';
  }).join('') + '</ul>';
}

function coverageProviderText(n) {
  return 'the provider says "not supported" in ' + n + ' scenario(s)';
}

function coverageMatrixRowHtml(r, flowCell) {
  var codes = (r.scenarios || []).map(function(code) { return '<li>' + escHtml(code) + '</li>'; }).join('');
  var findings = (r.findings || []).map(function(x) { return '<li>' + escHtml(coverageFindingText(x)) + '</li>'; }).join('');
  return '<tr><td><strong>' + escHtml(flowCell) + '</strong></td>'
    + '<td><small class="cov-group">' + escHtml(r.group) + '</small><br>' + escHtml(r.label) + '</td>'
    + '<td><span class="cov-state cov-' + escHtml(r.result) + '">' + escHtml(coverageStateLabel(r.result)) + '</span>'
    + (r.toRunAgain ? '<br><small>to run again</small>' : '')
    + (r.providerNotSupported ? '<br><small class="cov-provider">' + escHtml(coverageProviderText(r.providerNotSupported)) + '</small>' : '') + '</td>'
    + '<td>' + escHtml(coverageDeclarationLabel(r.declaration)) + '</td>'
    + '<td>' + escHtml(coverageCountsText(r.counts)) + coverageFailedHtml(r.failedScenarios)
    + (codes ? '<details><summary>Scenarios</summary><ul class="cov-list">' + codes + '</ul></details>' : '') + '</td>'
    + '<td>' + (findings ? '<ul class="cov-list">' + findings + '</ul>' : '-') + '</td></tr>';
}

function coverageMatrixHtml(rows) {
  var flow = null;
  return '<table class="cap-table"><thead><tr><th>Flow</th><th>Element tested</th><th>Result</th><th>Test Framework</th><th>Scenarios (latest finished run)</th><th>Open findings</th></tr></thead><tbody>'
    + (rows || []).map(function(r) {
      var flowCell = r.flow === flow ? '' : r.flowLabel;
      flow = r.flow;
      return coverageMatrixRowHtml(r, flowCell);
    }).join('')
    + '</tbody></table>';
}

/* ── Coverage by capability (#972) ─────────────────────────────────────────
 * The answer's byCapability: one row per capability, the expected refusals,
 * the numbered points to look at. Every text goes through escHtml(); a run id
 * is linked only when it is a UUID, a point number only when it is a whole
 * number.
 */
function capabilityResultLabel(result) {
  return Object.hasOwn(CAPABILITY_RESULTS, result) ? CAPABILITY_RESULTS[result] : String(result || '');
}

function capabilitySummaryText(summary, days) {
  var s = summary || {};
  var r = s.expectedRefusals || {};
  var p = s.pointsToLookAt || {};
  var parts = [
    (s.tested || 0) + ' capability(ies) tested: ' + (s.passed || 0) + ' passed, ' + (s.deviation || 0) + ' passed with deviation, '
      + (s.points || 0) + ' passed with points, ' + (s.blocked || 0) + ' blocked, ' + (s.notSupported || 0) + ' not supported by the provider',
    (s.notTested || 0) + ' declared and not tested', (s.outOfScope || 0) + ' out of scope',
    'expected refusals: ' + (r.refused || 0) + ' of ' + (r.total || 0) + ' refused (' + (r.deviation || 0) + ' accepted deviation, '
      + (r.notRefused || 0) + ' not refused, ' + (r.blocked || 0) + ' blocked, ' + (r.notRun || 0) + ' not run)',
    (p.total || 0) + ' point(s) to look at: ' + (p.provider || 0) + ' for the provider, ' + (p.accepted || 0) + ' accepted deviation(s), '
      + (p.unsupported || 0) + ' not supported, ' + (p.questions || 0) + ' question(s), ' + (p.oscar || 0) + ' of OSCAR' + (p.truncated ? ' (the first 500 only)' : ''),
    (s.declaredWithoutScenario || 0) + ' declared function(s) without a scenario run', (s.apart || 0) + ' scenario(s) set apart'
  ];
  return parts.join(' · ') + ' — runs of the last ' + days + ' day(s).';
}

function capabilityPointLinks(numbers) {
  var list = (Array.isArray(numbers) ? numbers : []).filter(function(n) { return Number.isInteger(n) && n > 0; });
  if (list.length === 0) return '-';
  return list.map(function(n) { return '<a href="#cov-point-' + n + '" data-cov-point="' + n + '" aria-expanded="false">#' + n + '</a>'; }).join(', ');
}

// The points a row names, each in a row of its own under it, hidden until
// its number is clicked (#984).
function capabilityPointRows(numbers, points, columns, positions) {
  var byNumber = {};
  (Array.isArray(points) ? points : []).forEach(function(p) { if (Number.isInteger(p.number)) byNumber[p.number] = p; });
  return (Array.isArray(numbers) ? numbers : []).filter(function(n) { return Number.isInteger(n) && byNumber[n]; }).map(function(n) {
    return '<tr class="cov-point-detail" data-cov-detail="' + n + '" hidden><td colspan="' + columns + '"><ul class="cov-points-list">'
      + capabilityPointHtml(byNumber[n], false, positions) + '</ul></td></tr>';
  }).join('');
}

// A click on a point number opens that point under its row, a second click
// closes it. Anything else, or a row drawn without it, is left to the link.
function toggleCoveragePoint(e) {
  var link = e.target && typeof e.target.closest === 'function' ? e.target.closest('a[data-cov-point]') : null;
  if (!link) return;
  var row = link.closest('tr');
  var detail = row ? row.nextElementSibling : null;
  while (detail && detail.classList.contains('cov-point-detail') && detail.dataset.covDetail !== link.dataset.covPoint) {
    detail = detail.nextElementSibling;
  }
  if (!detail || !detail.classList.contains('cov-point-detail')) return;
  e.preventDefault();
  detail.hidden = !detail.hidden;
  link.setAttribute('aria-expanded', String(!detail.hidden));
}

function capabilityPointNumbers(numbers) {
  var list = (Array.isArray(numbers) ? numbers : []).filter(function(n) { return Number.isInteger(n) && n > 0; });
  return list.length ? list.map(function(n) { return '#' + n; }).join(', ') : '-';
}

function capabilityRunLink(code, runId) {
  var id = coverageRunIdOf(runId);
  return id ? '<a href="/run-detail.html?id=' + encodeURIComponent(id) + '">' + escHtml(code) + '</a>' : escHtml(code);
}

function capabilityFormText(f) {
  var text = (f.form ? ' (' + f.form + ')' : '') + ': ' + capabilityResultLabel(f.result);
  if (f.step) text += ' at ' + f.step + (f.check ? ' — ' + f.check : '');
  else if (f.check) text += ' — ' + f.check;
  // #1008: the point of the check that blocked it, listed with the row's.
  if (Number.isInteger(f.point) && f.point > 0) text += ' (point #' + f.point + ')';
  var again = coverageRunAgainLabel(f.toRunAgain);
  if (again) text += ', ' + again;
  return text;
}

function capabilityFormHtml(f) {
  return '<li>' + capabilityRunLink(f.code, f.runId) + escHtml(capabilityFormText(f)) + '</li>';
}

function capabilityTestHtml(t) {
  return '<li><strong>' + escHtml(t.entry || t.key) + '</strong>: ' + escHtml(capabilityResultLabel(t.result))
    + (t.purpose ? '<br><small>' + escHtml(t.purpose) + '</small>' : '')
    + '<ul class="cov-list">' + (t.forms || []).map(capabilityFormHtml).join('') + '</ul></li>';
}

function capabilityTestedText(row) {
  var tests = row.tests || [];
  var forms = tests.reduce(function(n, t) { return n + (t.forms || []).filter(function(f) { return f.result !== 'not-run'; }).length; }, 0);
  var proven = (row.provenBy && row.provenBy.count) || 0;
  var parts = [];
  if (tests.length) parts.push(tests.length + ' test(s), ' + forms + ' form(s) run');
  if (proven) parts.push('proven on the way by ' + proven + ' run(s)');
  return parts.length ? parts.join(' · ') : 'No test';
}

function capabilityTestedHtml(row) {
  var tests = (row.tests || []).map(capabilityTestHtml).join('');
  var side = (row.sideProblems || []).map(function(s) { return '<li>' + escHtml(s.code + ': ' + capabilityResultLabel(s.result)) + '</li>'; }).join('');
  var out = escHtml(capabilityTestedText(row));
  // #995: the latest run's offer request options, in one line.
  if (row.parameters) out += '<br><small>' + escHtml(row.parameters) + '</small>';
  if (tests) out += '<details><summary>Tests</summary><ul class="cov-list">' + tests + '</ul></details>';
  if (side) out += '<details><summary>Problems on the way</summary><ul class="cov-list">' + side + '</ul></details>';
  return out;
}

function capabilityLabelText(row) {
  return row.label + (row.optional ? ' (optional)' : '') + (row.declaration ? ' — ' + coverageDeclarationLabel(row.declaration) : '');
}

function capabilityRowsHtml(rows, points, positions) {
  var group = null;
  return (rows || []).map(function(c) {
    var head = '';
    if (c.group !== group) {
      group = c.group;
      head = '<tr><th colspan="4">' + escHtml(group) + '</th></tr>';
    }
    return head + '<tr><td>' + escHtml(capabilityLabelText(c)) + '</td>'
      + '<td>' + capabilityTestedHtml(c) + '</td>'
      + '<td><span class="cov-state cov-' + escHtml(c.result) + '">' + escHtml(capabilityResultLabel(c.result)) + '</span></td>'
      + '<td>' + capabilityPointLinks(c.points) + '</td></tr>' + capabilityPointRows(c.points, points, 4, positions);
  }).join('');
}

// #996: an expected refusal's forms as the rest of the report shows them: the
// counts, the forms not refused grouped by the step they went through (three
// lines at most: the copies of a test fail the same way, and listing each
// made a row dozens of lines tall), and every form folded. What failed is in
// the folded forms and in the row's point.
function capabilityRefusalFormsHtml(forms) {
  var REFUSAL_GROUPS_OPEN = 3;
  var all = Array.isArray(forms) ? forms : [];
  if (all.length === 0) return '-';
  var counts = {};
  all.forEach(function(f) { counts[f.result] = (counts[f.result] || 0) + 1; });
  // Always in one order, whatever order the forms come in.
  var order = ['refused', 'deviation', 'not-refused', 'blocked', 'not-run'];
  var rank = function(k) { var i = order.indexOf(k); return i < 0 ? order.length : i; };
  var text = all.length + ' form(s): ' + Object.keys(counts).sort(function(a, b) { return rank(a) - rank(b); }).map(function(k) {
    return counts[k] + ' ' + capabilityResultLabel(k).toLowerCase();
  }).join(', ');
  var groups = [];
  all.filter(function(f) { return f.result === 'not-refused'; }).forEach(function(f) {
    var step = f.step || '';
    var group = groups.find(function(g) { return g.step === step; });
    if (group) group.count += 1;
    else groups.push({ step: step, count: 1 });
  });
  var shown = groups.slice(0, REFUSAL_GROUPS_OPEN).map(function(g) {
    return '<li>' + escHtml('Not refused' + (g.step ? ' at ' + g.step : '') + ' (' + g.count + ' form(s))') + '</li>';
  }).join('');
  if (groups.length > REFUSAL_GROUPS_OPEN) shown += '<li>' + escHtml('… and ' + (groups.length - REFUSAL_GROUPS_OPEN) + ' more step(s)') + '</li>';
  return escHtml(text)
    + (shown ? '<ul class="cov-list cov-failed-list">' + shown + '</ul>' : '')
    + '<details><summary>Forms</summary><ul class="cov-list">' + all.map(capabilityFormHtml).join('') + '</ul></details>';
}

function capabilityRefusalsHtml(list, points, positions) {
  if (!Array.isArray(list) || list.length === 0) return '';
  return '<h4 class="cov-heading">Expected refusals (' + list.length + ')</h4><table class="cap-table"><thead><tr><th>Expected refusal</th>'
    + '<th>Capability probed</th><th>Result</th><th>Forms</th><th>Points</th></tr></thead><tbody>'
    + list.map(function(r) {
      return '<tr><td><strong>' + escHtml(r.entry || r.key) + '</strong>' + (r.purpose ? '<br><small>' + escHtml(r.purpose) + '</small>' : '') + '</td>'
        + '<td>' + escHtml(r.capabilityLabel) + '</td>'
        + '<td><span class="cov-state cov-' + escHtml(r.result) + '">' + escHtml(capabilityResultLabel(r.result)) + '</span></td>'
        + '<td>' + capabilityRefusalFormsHtml(r.forms) + '</td>'
        + '<td>' + capabilityPointLinks(r.points) + '</td></tr>' + capabilityPointRows(r.points, points, 5, positions);
    }).join('') + '</tbody></table>';
}

// #995: the offer request options' results, each stated in words. A point is
// raised only for the mandatory request not answered, a declared parameter not
// taken or a refused combination; everything else is stated here.
function capabilityDeclaredText(declared) {
  if (declared === true) return 'Declared';
  if (declared === false) return 'Declared not supported';
  return 'Not declared';
}

function capabilityCombinationText(c) {
  var words = { answered: 'Answered', 'no-offer': 'No offer', refused: 'Refused (a point)', 'not-sent': 'Not sent' };
  var head = Object.hasOwn(words, c.state) ? words[c.state] : String(c.state || '');
  return head + (c.status ? ' (HTTP ' + c.status + ')' : '') + (c.message ? ' — ' + c.message : '');
}

// The combinations and every parameter at once, one text each.
function capabilityCombinationLines(e) {
  var lines = (e.combinations || []).map(function(c) { return (c.options || []).join(' + ') + ': ' + capabilityCombinationText(c); });
  if (e.all) lines.push('Every supported parameter at once' + (Number.isInteger(e.all.count) ? ' (' + e.all.count + ')' : '') + ': ' + capabilityCombinationText(e.all));
  return lines;
}

function capabilityMandatoryText(e) {
  // #1437: a request without a trip says how it named where.
  var form = e.withoutTrip ? 'Offers without a trip (' + e.withoutTrip + '). ' : '';
  if (!e.mandatory) return form + 'Mandatory parameters only: not in the report';
  return form + 'Mandatory parameters only: ' + (e.mandatory.ok ? 'answered' : 'NOT answered') + (e.mandatory.message ? ' — ' + e.mandatory.message : '');
}

function capabilityParameterCells(p) {
  var value = '';
  if (p.value !== undefined && p.value !== null) value = String(p.value) + (p.source ? ' (' + p.source + ')' : '');
  return [p.option, value, Number.isInteger(p.status) ? String(p.status) : '-', p.resultText || p.result || '', capabilityDeclaredText(p.declared), p.message || ''];
}

function capabilityOptionsRunHtml(e) {
  var rows = (e.parameters || []).map(function(p) {
    return '<tr>' + capabilityParameterCells(p).map(function(c) { return '<td>' + escHtml(c) + '</td>'; }).join('') + '</tr>';
  }).join('');
  var lines = capabilityCombinationLines(e);
  return '<details class="cov-options"><summary>' + capabilityRunLink(e.code, e.runId) + escHtml(e.at ? ', ' + e.at : '')
    + (e.text ? '<br><small>' + escHtml(e.text) + '</small>' : '') + '</summary>'
    + '<div class="cov-note">' + escHtml(capabilityMandatoryText(e)) + '</div>'
    + (rows ? '<table class="cap-table"><thead><tr><th>Parameter</th><th>Value sent</th><th>HTTP</th><th>Result</th><th>Test Framework</th><th>Detail</th></tr></thead><tbody>' + rows + '</tbody></table>' : '')
    + (lines.length ? '<div class="cov-note">Combinations of the parameters found supported:</div><ul class="cov-list">'
      + lines.map(function(l) { return '<li>' + escHtml(l) + '</li>'; }).join('') + '</ul>' : '')
    + '</details>';
}

function capabilityOptionsHtml(list) {
  if (!Array.isArray(list) || list.length === 0) return '';
  return '<h4 class="cov-heading">Optional parameters of the offer request (' + list.length + ' run(s))</h4>'
    + '<div class="cov-note">' + escHtml('The latest run of each test form: the request with the mandatory parameters only, each optional parameter alone, '
      + 'combinations of those found supported, and all of them at once. A point is raised only when the mandatory request is not answered, '
      + 'a declared parameter is not taken, or a combination is refused; everything else is stated here.') + '</div>'
    + list.map(capabilityOptionsRunHtml).join('');
}

function capabilityOptionsMarkdown(list) {
  if (!Array.isArray(list) || list.length === 0) return [];
  var lines = ['', '## Optional parameters of the offer request'];
  for (const e of list) {
    lines.push('', '### ' + mdCell(e.code + (e.at ? ', ' + e.at : '')), '', mdCell(e.text || ''), '', mdCell(capabilityMandatoryText(e)));
    if ((e.parameters || []).length) {
      lines.push('', '| Parameter | Value sent | HTTP | Result | Test Framework | Detail |', '|---|---|---|---|---|---|');
      for (const p of e.parameters) lines.push('| ' + capabilityParameterCells(p).map(mdCell).join(' | ') + ' |');
    }
    var combos = capabilityCombinationLines(e);
    if (combos.length) lines.push('');
    for (const l of combos) lines.push('- ' + mdCell(l));
  }
  return lines;
}

function capabilityFindingText(f, possible) {
  if (!f) return '';
  return (possible ? 'Possibly finding: ' : 'Finding: ') + f.title + ' (' + f.category + ', ' + f.status + ')';
}

function capabilitySeenText(p) {
  if (!p.firstSeen) return 'no date';
  return p.firstSeen === p.lastSeen ? 'on ' + p.firstSeen : 'from ' + p.firstSeen + ' to ' + p.lastSeen;
}

// Where a point was met, and the answer when it was not a success.
function capabilityStepText(p) {
  var steps = (Array.isArray(p.steps) && p.steps.length ? p.steps : [p.step]).join(', ');
  // A status says something only when the answer was not a success.
  var answer = [p.status >= 300 ? 'HTTP ' + p.status : '', p.problemCode || ''].filter(Boolean).join(', ');
  return steps + (answer ? ' (' + answer + ')' : '');
}

// What a point is (#990): a failed check says what it expected and what the
// latest run saw; a known deviation is one line. A report published before
// #990 has no "Seen".
function capabilityProblemLines(p) {
  if (p.source === 'known-deviation') return [capabilityStepText(p) + ': ' + p.check];
  var lines = [capabilityStepText(p), 'Expected: ' + p.check];
  if (p.observed && p.observed.text) lines.push('Seen: ' + p.observed.text);
  return lines;
}

// A line of a point, its "Expected:" or "Seen:" label in bold.
function capabilityLineHtml(line) {
  var label = /^(Expected|Seen): /.exec(line);
  return label ? '<strong>' + label[1] + ':</strong> ' + escHtml(line.slice(label[0].length)) : escHtml(line);
}

// A text ending as a sentence, for the Markdown's one line per point.
function capabilitySentence(text) {
  var t = String(text);
  return /[.!?…]$/.test(t) ? t : t + '.';
}

// A test and the codes that showed it, a code that is the test's own name left out.
function capabilityTestCodes(t) {
  var name = t.entry || t.key;
  var others = (t.codes || []).filter(function(c) { return c !== name; });
  return others.length ? name + ' (' + others.join(', ') + ')' : name;
}

function capabilityWhereText(p) {
  var tests = (p.tests || []).map(capabilityTestCodes).join('; ');
  var modes = (p.modes || []).map(capabilityModeText).join(' and ');
  return 'Found in ' + (tests || 'no test') + ', ' + capabilitySeenText(p) + (p.occurrences > 1 ? ', ' + p.occurrences + ' times' : '')
    + (modes ? ' (' + modes.toLowerCase() + ')' : '');
}

// #1053: the name of a distribution mode.
function capabilityModeText(mode) {
  var MODE_TEXT = { PRODUCT: 'Product-based distribution', FARE: 'Fare-based distribution' };
  return Object.hasOwn(MODE_TEXT, mode) ? MODE_TEXT[mode] : String(mode || '');
}

// #1053: one mode's summary: its capabilities, refusals and points.
function capabilityModeSummaryText(m) {
  var s = (m && m.summary) || {};
  var r = s.expectedRefusals || {};
  var p = s.pointsToLookAt || {};
  return (m && m.scenarios || 0) + ' scenario(s) · ' + (s.tested || 0) + ' capability(ies) tested: ' + (s.passed || 0) + ' passed, '
    + (s.deviation || 0) + ' passed with deviation, ' + (s.points || 0) + ' passed with points, ' + (s.blocked || 0) + ' blocked, '
    + (s.notSupported || 0) + ' not supported by the provider · ' + (s.notTested || 0) + ' declared and not tested · expected refusals: '
    + (r.refused || 0) + ' of ' + (r.total || 0) + ' refused · ' + (p.total || 0) + ' point(s) to look at';
}

// The capability tables: one, or one per distribution mode (#1053), each
// with its expected refusals. The points stay one list for the report.
function capabilityTablesHtml(data) {
  var table = function(rows, refusals) {
    if (!Array.isArray(rows) || rows.length === 0) return '<div class="cov-note">No capability: no scenario of this distribution mode is read.</div>';
    return '<table class="cap-table"><thead><tr><th>Capability</th><th>Tested</th><th>Result</th><th>Points</th></tr></thead><tbody>'
      + capabilityRowsHtml(rows, data.points, data.positions) + '</tbody></table>';
  };
  if (!Array.isArray(data.byMode)) return table(data.capabilities) + capabilityRefusalsHtml(data.expectedRefusals, data.points, data.positions);
  return data.byMode.map(function(m) {
    return '<h3 class="cov-heading">' + escHtml(capabilityModeText(m.mode)) + '</h3>'
      + '<div class="cov-summary">' + escHtml(capabilityModeSummaryText(m)) + '</div>'
      + table(m.capabilities) + capabilityRefusalsHtml(m.expectedRefusals, data.points, data.positions);
  }).join('');
}

// The provider's position on a point (#994), on one line: what, who and
// when, then why. A published report names the role only, without comment.
function capabilityPositionText(position) {
  if (!position || !position.label) return '';
  var who = [position.by, position.role ? '(' + position.role + ')' : ''].filter(Boolean).join(' ');
  var signed = [who, position.at].filter(Boolean).join(', ');
  var text = 'Position: ' + position.label + (signed ? ' — ' + signed : '');
  return position.comment ? text + ': ' + position.comment : text;
}

// The positions the reader may take on a point (#994): none on a published
// report (it has no `positions`), on a known deviation or on a point OSCAR
// owns; "not supported" never under a capability every provider must have,
// nor for an expected refusal. The server holds the same rule.
function capabilityPositionChoices(p, positions) {
  if (!positions || !Array.isArray(positions.choices)) return [];
  if (p.source !== 'check' || !/^[0-9a-f]{32}$/.test(String(p.id || ''))) return [];
  if (p.kind === 'oscar' && !(p.finding && p.finding.category === 'oscar_issue')) return [];
  var required = Array.isArray(positions.alwaysRequired) ? positions.alwaysRequired : [];
  return positions.choices.filter(function(c) {
    return c.key !== 'notSupported' || (!p.expectedRefusal && !required.includes(p.capability));
  });
}

function capabilityPositionButtonHtml(p, positions) {
  if (capabilityPositionChoices(p, positions).length === 0) return '';
  return '<br><button type="button" class="btn btn-secondary btn-sm" data-cov-position="' + p.id + '">'
    + (p.finding && p.finding.position ? 'Change the position' : 'Take a position') + '</button>';
}

// The form a point's button opens: the choices, a comment, Save.
function capabilityPositionFormHtml(p, positions) {
  var options = capabilityPositionChoices(p, positions).map(function(c) {
    return '<option value="' + escHtml(c.key) + '">' + escHtml(c.label) + '</option>';
  }).join('');
  return '<form class="cov-position-form" data-cov-position-form="' + p.id + '">'
    + '<label>Position<select name="position">' + options + '</select></label>'
    + '<label>Comment (kept in the finding\'s thread)<textarea name="comment" rows="3" maxlength="4000" required></textarea></label>'
    + '<span><button type="submit" class="btn btn-primary btn-sm">Save the position</button> '
    + '<button type="button" class="btn btn-secondary btn-sm" data-cov-position-cancel="1">Cancel</button></span>'
    + '<span class="cov-position-msg" role="status"></span></form>';
}

// A point; `withId` for the list at the end only, which the numbers link to;
// `positions` on the live coverage only, where a position can be taken (#994).
function capabilityPointHtml(p, withId, positions) {
  var n = Number.isInteger(p.number) ? p.number : 0;
  var finding = capabilityFindingText(p.finding, false) || capabilityFindingText(p.possibleFinding, true);
  var position = capabilityPositionText(p.finding && p.finding.position);
  var runs = (p.runs || []).map(function(r) { return capabilityRunLink(r.code, r.runId); }).join(', ');
  return '<li' + (withId ? ' id="cov-point-' + n + '"' : '') + '><strong>#' + n + '</strong> ' + escHtml(p.capabilityLabel)
    + (p.expectedRefusal ? ' <small class="cov-group">(expected refusal)</small>' : '')
    + (p.blocking ? ' <span class="cov-state cov-blocked">Blocking</span>' : '')
    + '<br>' + capabilityProblemLines(p).map(capabilityLineHtml).join('<br>')
    + (p.note ? '<br><small>' + escHtml(p.note) + '</small>' : '')
    + '<br><small>' + escHtml(capabilityWhereText(p)) + '</small>'
    + (finding ? '<br><small>' + escHtml(finding) + '</small>' : '')
    + (position ? '<br><small>' + escHtml(position) + '</small>' : '')
    + (runs ? '<br><small>Runs: ' + runs + '</small>' : '') + capabilityPositionButtonHtml(p, positions) + '</li>';
}

function capabilityPointsHtml(points, positions) {
  var list = Array.isArray(points) ? points : [];
  if (list.length === 0) return '<h4 class="cov-heading">Points to look at</h4><div class="cov-note">None.</div>';
  return '<h4 class="cov-heading">Points to look at (' + list.length + ')</h4>' + Object.keys(POINT_KINDS).map(function(kind) {
    var of = list.filter(function(p) { return p.kind === kind; });
    if (of.length === 0) return '';
    return '<h5 class="cov-subheading">' + escHtml(POINT_KINDS[kind]) + ' (' + of.length + ')</h5>'
      + '<ul class="cov-points-list">' + of.map(function(p) { return capabilityPointHtml(p, true, positions); }).join('') + '</ul>';
  }).join('');
}

function capabilityAsideHtml(c) {
  var notTested = c.notTested || [];
  var apart = c.apart || [];
  var out = '';
  if (notTested.length) {
    out += '<details class="cov-note"><summary>Declared functions without a scenario run (' + notTested.length + ')</summary><ul class="cov-list">'
      + notTested.map(function(f) { return '<li>' + escHtml(f.group + ': ' + f.label + ' (' + coverageStateLabel(f.state) + ')') + '</li>'; }).join('')
      + '</ul></details>';
  }
  if (apart.length) {
    out += '<details class="cov-note"><summary>Scenarios set apart: neither in the run list nor run (' + apart.length + ')</summary><ul class="cov-list">'
      + apart.map(function(a) { return '<li>' + escHtml(a.code + (a.entry && a.entry !== a.code ? ' (' + a.entry + ')' : '')) + '</li>'; }).join('')
      + '</ul></details>';
  }
  return out;
}

// #1029: the simulator's deliberate errors, kept out of the provider's
// coverage: did OSCAR see each one? The words are the server's RESULT_TEXT and
// KIND_TEXT (utils/simulatedErrors.js), pinned by ui-scripts.test.js.
function simulatedErrorsLabels() {
  return {
    results: { detected: 'Detected', missed: 'Missed', 'not-run': 'Not run' },
    kinds: { wrong: 'Wrong answer', fault: 'Fault' }
  };
}

function simulatedErrorsSummaryText(s) {
  var sum = s || {};
  return (sum.detected || 0) + ' of ' + (sum.total || 0) + ' detected (' + (sum.missed || 0) + ' missed, ' + (sum.notRun || 0) + ' not run)';
}

function simulatedErrorWhatText(e) {
  if (e.result === 'not-run') return '';
  if (e.kind === 'fault') {
    var faults = (e.faults || []).map(function(x) { return x.code + (x.detected ? '' : ' (not reported)'); }).join(', ');
    return faults + (e.check ? ' — ' + e.check : '');
  }
  return (e.step ? e.step + ' — ' : '') + (e.check || '');
}

// The colour of a simulated error's result: detected reads as passed, missed as blocked.
function simulatedErrorClass(result) {
  if (result === 'detected') return 'passed';
  if (result === 'missed') return 'blocked';
  return 'never-run';
}

function simulatedErrorsHtml(se) {
  var list = (se && se.entries) || [];
  if (list.length === 0) return '';
  var labels = simulatedErrorsLabels();
  return '<h4 class="cov-heading">Simulated errors (' + list.length + ')</h4>'
    + '<div class="cov-note">' + escHtml('The simulator\'s deliberate errors (SIM_WRONG_, SIM_FAULT_): not counted in the provider\'s coverage, nor in a published report. '
      + simulatedErrorsSummaryText(se.summary) + '.') + '</div>'
    + '<table class="cap-table"><thead><tr><th>Scenario</th><th>Kind</th><th>Result</th><th>What OSCAR reported</th></tr></thead><tbody>'
    + list.map(function(e) {
      return '<tr><td>' + capabilityRunLink(e.code, e.runId) + '</td><td>' + escHtml(labels.kinds[e.kind] || e.kind) + '</td>'
        + '<td class="cov-' + simulatedErrorClass(e.result) + '">' + escHtml(labels.results[e.result] || e.result) + '</td>'
        + '<td>' + escHtml(simulatedErrorWhatText(e)) + '</td></tr>';
    }).join('') + '</tbody></table>';
}

function simulatedErrorsMarkdown(se) {
  var list = (se && se.entries) || [];
  if (list.length === 0) return [];
  var labels = simulatedErrorsLabels();
  var lines = ['', '## Simulated errors', '', mdCell('Not counted in the provider\'s coverage. ' + simulatedErrorsSummaryText(se.summary) + '.'), '',
    '| Scenario | Kind | Result | What OSCAR reported |', '|---|---|---|---|'];
  for (const e of list) {
    lines.push('| ' + [e.code, labels.kinds[e.kind] || e.kind, labels.results[e.result] || e.result, simulatedErrorWhatText(e)].map(mdCell).join(' | ') + ' |');
  }
  return lines;
}

function capabilityHtml(c) {
  var data = c || {};
  return capabilityTablesHtml(data) + capabilityOptionsHtml(data.offerOptions)
    + capabilityPointsHtml(data.points, data.positions) + simulatedErrorsHtml(data.simulatedErrors) + capabilityAsideHtml(data);
}

function coverageViewHtml(data, view) {
  if (view === 'capabilities') return capabilityHtml(data.byCapability);
  if (view === 'functions') {
    return '<table class="cap-table"><thead><tr><th>Function declared</th><th>State</th><th>Scenarios (latest finished run)</th><th>Open findings</th></tr></thead>'
      + '<tbody>' + coverageRowsHtml(data.functions) + '</tbody></table>';
  }
  return coverageMatrixHtml(data.matrix);
}

function coverageHtml(data, view) {
  var notes = [];
  if (!data.framework) notes.push('No Test Framework is stored: nothing is declared beyond product-based distribution.');
  if (!data.datafile) notes.push('No data file is stored: no scenario exercises anything.');
  var summary = view === 'capabilities'
    ? capabilitySummaryText((data.byCapability || {}).summary, data.days)
    : coverageSummaryText(data.summary, data.days);
  return '<div class="cov-summary">' + escHtml(summary) + '</div>'
    + notes.map(function(n) { return '<div class="cov-note">' + escHtml(n) + '</div>'; }).join('')
    + coverageViewHtml(data, view)
    + coverageNotDeclaredHtml(data.notDeclared);
}

// One Markdown text: one line, no "|" breaking a table, no "<" read as HTML.
function mdCell(value) {
  return String(value ?? '').replaceAll('\r\n', ' ').replaceAll('\n', ' ').replaceAll('\r', ' ')
    .replaceAll('\\', String.raw`\\`).replaceAll('|', String.raw`\|`).replaceAll('<', String.raw`\<`);
}

function capabilityPointLine(p) {
  var finding = capabilityFindingText(p.finding, false) || capabilityFindingText(p.possibleFinding, true);
  var position = capabilityPositionText(p.finding && p.finding.position);
  return '#' + p.number + ' ' + p.capabilityLabel + (p.expectedRefusal ? ' (expected refusal)' : '') + (p.blocking ? ', blocking' : '')
    + ' — ' + capabilityProblemLines(p).map(capabilitySentence).join(' ') + ' ' + capabilityWhereText(p) + '.' + (finding ? ' ' + finding + '.' : '') + (position ? ' ' + capabilitySentence(position) : '') + (p.note ? ' ' + p.note : '');
}

function capabilityRowsMarkdown(rows) {
  var lines = [];
  var group = null;
  for (const c of rows || []) {
    if (c.group !== group) {
      group = c.group;
      lines.push('', '### ' + mdCell(group), '', '| Capability | Tested | Result | Points |', '|---|---|---|---|');
    }
    var tested = capabilityTestedText(c) + (c.parameters ? ' · ' + c.parameters : '');
    lines.push('| ' + [capabilityLabelText(c), tested, capabilityResultLabel(c.result), capabilityPointNumbers(c.points)].map(mdCell).join(' | ') + ' |');
  }
  return lines;
}

function capabilityRefusalsMarkdown(list) {
  if (!Array.isArray(list) || list.length === 0) return [];
  var lines = ['', '## Expected refusals', '', '| Expected refusal | Capability probed | Result | Forms | Points |', '|---|---|---|---|---|'];
  for (const r of list) {
    var forms = (r.forms || []).map(function(f) { return f.code + capabilityFormText(f); }).join('; ');
    lines.push('| ' + [r.entry || r.key, r.capabilityLabel, capabilityResultLabel(r.result), forms, capabilityPointNumbers(r.points)].map(mdCell).join(' | ') + ' |');
  }
  return lines;
}

function capabilityPointsMarkdown(points) {
  var list = Array.isArray(points) ? points : [];
  var lines = ['', '## Points to look at'];
  if (list.length === 0) lines.push('', 'None.');
  for (const kind of Object.keys(POINT_KINDS)) {
    var of = list.filter(function(p) { return p.kind === kind; });
    if (of.length === 0) continue;
    lines.push('', '### ' + mdCell(POINT_KINDS[kind]), '');
    for (const p of of) lines.push('- ' + mdCell(capabilityPointLine(p)));
  }
  return lines;
}

function capabilityAsideMarkdown(c) {
  var lines = [];
  if ((c.notTested || []).length) {
    lines.push('', '## Declared functions without a scenario run', '');
    for (const f of c.notTested) lines.push('- ' + mdCell(f.group + ': ' + f.label + ' (' + coverageStateLabel(f.state) + ')'));
  }
  if ((c.apart || []).length) {
    lines.push('', '## Scenarios set apart (neither in the run list nor run)', '', mdCell(c.apart.map(function(a) { return a.code; }).join(', ')));
  }
  return lines;
}

// The capability tables in Markdown: one, or one per distribution mode (#1053).
function capabilityTablesMarkdown(data) {
  if (!Array.isArray(data.byMode)) return capabilityRowsMarkdown(data.capabilities).concat(capabilityRefusalsMarkdown(data.expectedRefusals));
  var lines = [];
  for (const m of data.byMode) {
    lines.push('', '### ' + mdCell(capabilityModeText(m.mode)), '', mdCell(capabilityModeSummaryText(m)));
    lines = lines.concat(capabilityRowsMarkdown(m.capabilities).map(function(l) { return l.startsWith('### ') ? '#' + l : l; }),
      capabilityRefusalsMarkdown(m.expectedRefusals).map(function(l) { return l.startsWith('## ') ? '#' + l : l; }));
  }
  return lines;
}

function capabilityMarkdown(c, days) {
  var data = c || {};
  return ['## By capability', '', mdCell(capabilitySummaryText(data.summary, days))]
    .concat(capabilityTablesMarkdown(data),
      capabilityOptionsMarkdown(data.offerOptions), capabilityPointsMarkdown(data.points), simulatedErrorsMarkdown(data.simulatedErrors),
      capabilityAsideMarkdown(data));
}

function coverageMatrixMarkdown(data) {
  var lines = ['', '## By flow and element', '', mdCell(coverageSummaryText(data.summary, data.days)), '',
    '| Flow | Element tested | Result | Test Framework | Scenarios | Not passed |', '|---|---|---|---|---|---|'];
  for (const r of data.matrix || []) {
    var result = coverageStateLabel(r.result) + (r.toRunAgain ? ', to run again' : '')
      + (r.providerNotSupported ? ', ' + coverageProviderText(r.providerNotSupported) : '');
    var notPassed = (r.failedScenarios || []).map(function(f) { return f.code + ' (' + coverageStateLabel(f.result) + (f.step ? ' at ' + f.step : '') + ')'; }).join('; ');
    lines.push('| ' + [r.flowLabel, r.group + ': ' + r.label, result, coverageDeclarationLabel(r.declaration), coverageCountsText(r.counts), notPassed].map(mdCell).join(' | ') + ' |');
  }
  return lines;
}

function coverageFunctionsMarkdown(data) {
  var lines = ['', '## By function declared'];
  var group = null;
  for (const f of data.functions || []) {
    if (f.group !== group) {
      group = f.group;
      lines.push('', '### ' + mdCell(group), '', '| Function | State | Scenarios | Open findings |', '|---|---|---|---|');
    }
    var state = coverageStateLabel(f.state) + (f.toRunAgain ? ', to run again' : '');
    lines.push('| ' + [f.label, state, (f.scenarios || []).map(coverageScenarioText).join('; '),
      (f.findings || []).map(coverageFindingText).join('; ')].map(mdCell).join(' | ') + ' |');
  }
  if (Array.isArray(data.notDeclared) && data.notDeclared.length) {
    lines.push('', '## Scenarios testing what the Test Framework does not declare', '');
    for (const n of data.notDeclared) lines.push('- ' + mdCell(n.code) + ': ' + mdCell((n.warnings || []).join(', ')));
  }
  return lines;
}

function coverageMarkdown(data, title) {
  var lines = ['# Test Framework coverage — ' + mdCell(title), '']
    .concat(capabilityMarkdown(data.byCapability, data.days), coverageMatrixMarkdown(data), coverageFunctionsMarkdown(data));
  return lines.join('\n') + '\n';
}

/* ── Published coverage reports (#972 part 4) ──────────────────────────────
 * A Test Manager publishes the coverage of the day: numbered and frozen.
 * Sharing it with the certifier shares its runs; a shared report can be
 * withdrawn. Each report says what changed since the previous shared one.
 * The certifier reads the reports shared with it. Ids reach a request
 * address only as UUIDs (coverageRunIdOf()).
 */
function publishedStateText(r) {
  if (r.withdrawnAt) return 'Withdrawn ' + r.withdrawnAt + (r.withdrawnBy ? ' by ' + r.withdrawnBy : '');
  if (r.sharedAt) return 'Shared with the certifier ' + r.sharedAt + (r.sharedBy ? ' by ' + r.sharedBy : '');
  return 'Not shared';
}

function publishedCountsText(s) {
  var c = s || {};
  var p = c.pointsToLookAt || {};
  return (c.tested || 0) + ' capability(ies) tested: ' + (c.passed || 0) + ' passed, ' + (c.deviation || 0) + ' with deviation, '
    + (c.points || 0) + ' with points, ' + (c.blocked || 0) + ' blocked · ' + (p.total || 0) + ' point(s) to look at';
}

function publishedOwnerText(r) {
  if (!r.company) return '';
  return r.distributor ? r.distributor + ' — ' + r.company : r.company;
}

function publishedButtonHtml(action, id, number, label) {
  return '<button class="btn btn-secondary btn-sm" type="button" data-report-action="' + escHtml(action) + '" data-report-id="' + escHtml(id)
    + '" data-report-number="' + escHtml(number) + '">' + escHtml(label) + '</button>';
}

function publishedRowHtml(r, canChange) {
  var id = coverageRunIdOf(r.id);
  var number = Number.isInteger(r.number) ? r.number : 0;
  if (!id) return '';
  var actions = [publishedButtonHtml('view', id, number, 'View'), publishedButtonHtml('excel', id, number, 'Excel')];
  if (canChange && !r.sharedAt) actions.push(publishedButtonHtml('share', id, number, 'Share with the certifier'));
  if (canChange && r.sharedAt && !r.withdrawnAt) actions.push(publishedButtonHtml('withdraw', id, number, 'Withdraw'));
  var owner = publishedOwnerText(r);
  return '<tr><td><strong>#' + escHtml(number) + '</strong>' + (owner ? '<br><small>' + escHtml(owner) + '</small>' : '') + '</td>'
    + '<td>' + escHtml(r.createdAt || '') + (r.createdBy ? '<br><small>' + escHtml(r.createdBy) + '</small>' : '') + '</td>'
    + '<td>' + escHtml(publishedStateText(r)) + '</td>'
    + '<td>' + escHtml(publishedCountsText(r.summary)) + '</td>'
    + '<td>' + actions.join(' ') + '</td></tr>';
}

function publishedListHtml(reports, canChange) {
  var list = Array.isArray(reports) ? reports : [];
  if (list.length === 0) {
    return '<div class="cov-note">' + (canChange ? 'No report published yet: show the coverage, then publish it.' : 'No report has been shared with you yet.') + '</div>';
  }
  return '<table class="cap-table"><thead><tr><th>Report</th><th>Published</th><th>Certifier</th><th>Summary</th><th>Actions</th></tr></thead><tbody>'
    + list.map(function(r) { return publishedRowHtml(r, canChange); }).join('') + '</tbody></table>';
}

function comparisonResultText(result) {
  return result ? capabilityResultLabel(result) : 'not in the report';
}

function comparisonPointText(p) {
  var which = '#' + p.previousNumber + ' of the previous report';
  if (p.number) which = '#' + p.number + (p.previousNumber ? ' (was #' + p.previousNumber + ')' : '');
  return which + ' ' + (p.capabilityLabel || p.capability || '') + ' — ' + (p.steps || []).join(', ') + ': ' + (p.check || '');
}

function comparisonHtml(c) {
  if (!c) return '<div class="cov-note">No report had been shared with the certifier before this one: nothing to compare with.</div>';
  var counts = c.counts || {};
  var previous = c.previous || {};
  var head = 'Since published report #' + (previous.number || '?') + ' (shared ' + (previous.sharedAt || '?') + '): ' + (counts.fixed || 0) + ' fixed, '
    + (counts.still || 0) + ' still open, ' + (counts.new || 0) + ' new, ' + (counts.notRetested || 0) + ' not run again.';
  var changed = (c.capabilities || []).map(function(x) {
    var mode = x.mode ? ' (' + capabilityModeText(x.mode).toLowerCase() + ')' : '';
    return '<li>' + escHtml((x.label || x.id) + mode + ': ' + comparisonResultText(x.before) + ' → ' + comparisonResultText(x.now)) + '</li>';
  }).join('');
  var lists = Object.keys(CHANGE_LABELS).map(function(k) {
    var of = (c.points && c.points[k]) || [];
    if (of.length === 0) return '';
    return '<details><summary>' + escHtml(CHANGE_LABELS[k] + ' (' + of.length + ')') + '</summary><ul class="cov-list">'
      + of.map(function(p) { return '<li>' + escHtml(comparisonPointText(p)) + '</li>'; }).join('') + '</ul></details>';
  }).join('');
  return '<div class="cov-summary">' + escHtml(head) + '</div>'
    + (changed ? '<details><summary>' + escHtml('Capabilities whose result changed (' + c.capabilities.length + ')') + '</summary><ul class="cov-list">' + changed + '</ul></details>' : '')
    + lists;
}

function publishedHtml(d, view) {
  var owner = publishedOwnerText(d);
  var head = 'Published report #' + d.number + (owner ? ' of ' + owner : '') + ', frozen on ' + d.createdAt
    + ' (runs of the last ' + d.days + ' day(s)). ' + publishedStateText(d) + '.';
  return '<h4 class="cov-heading">' + escHtml(head) + '</h4>'
    + '<h5 class="cov-subheading">What changed</h5>' + comparisonHtml(d.comparison)
    + '<h5 class="cov-subheading">The report</h5>' + coverageHtml(d.report || {}, view);
}

// The start of a coverage file's name (#1002): the company or provider's
// name, letters and digits only, accents dropped, any other run one dash,
// 60 characters at most. The server's fileNamePrefix() is the same rule.
function coverageFilePrefix(name) {
  var plain = String(name ?? '').normalize('NFKD').replace(/\p{M}/gu, '');
  return plain.replace(/[^A-Za-z0-9]+/g, '-').slice(0, 60).replace(/^-|-$/g, '');
}

function coverageFileName(name, rest) {
  var prefix = coverageFilePrefix(name);
  return prefix ? prefix + '-' + rest : rest;
}

// The name the server gave a download (it starts with the provider's), else
// `fallback`. Only a plain file name is taken.
function downloadFileName(res, fallback) {
  var header = res && res.headers && typeof res.headers.get === 'function' ? res.headers.get('Content-Disposition') : '';
  var found = /filename="([A-Za-z0-9._-]{1,120})"/.exec(header || '');
  return found ? found[1] : fallback;
}

function coverageTitle() {
  if (isCertifier) {
    var select = document.getElementById('coverage-company');
    var chosen = select.options[select.selectedIndex];
    return (chosen && chosen.textContent) || 'company';
  }
  var provider = typeof window.oscarSelectedProvider === 'function' ? window.oscarSelectedProvider() : null;
  return (provider && provider.name) || company.name || 'company';
}

// #1043: a certifier reads the coverage of the company or provider chosen,
// from the runs shared with certifiers; everyone else their own.
function coverageUrl(suffix) {
  var days = '?days=' + encodeURIComponent(document.getElementById('coverage-days').value);
  if (!isCertifier) return '/v1/company/coverage' + suffix + days;
  var id = coverageRunIdOf(document.getElementById('coverage-company').value);
  return id ? '/v1/certifier/coverage/' + encodeURIComponent(id) + suffix + days : null;
}

async function loadCoverage() {
  var body = document.getElementById('coverage-body');
  var mdBtn = document.getElementById('coverage-md-btn');
  coverageData = null;
  mdBtn.disabled = true;
  var url = coverageUrl('');
  if (!url) {
    body.textContent = 'Choose a company or provider first.';
    return;
  }
  body.textContent = 'Loading coverage...';
  try {
    var res = await fetch(url, {});
    var data = await res.json().catch(function() { return null; });
    if (!res.ok || !data) {
      body.textContent = 'The coverage could not be read: ' + ((data && data.detail) || ('HTTP ' + res.status)) + '.';
      return;
    }
    coverageData = data;
    body.innerHTML = coverageHtml(data, document.getElementById('coverage-view').value);
    mdBtn.disabled = false;
    document.getElementById('coverage-publish-btn').disabled = false;
    document.getElementById('published-body').textContent = '';
  } catch (e) {
    body.textContent = 'The coverage could not be read: ' + e.message + '.';
  }
}

// The live coverage's point of that id (#994), or null.
function coveragePointById(id) {
  var points = coverageData && coverageData.byCapability ? coverageData.byCapability.points : null;
  return (Array.isArray(points) ? points : []).find(function(p) { return p.id === id; }) || null;
}

// "Take a position" opens its form under it, a second click or Cancel closes it (#994).
function toggleCoveragePosition(e) {
  var target = e.target && typeof e.target.closest === 'function' ? e.target : null;
  if (!target) return;
  var cancel = target.closest('button[data-cov-position-cancel]');
  if (cancel) {
    cancel.closest('form').remove();
    return;
  }
  var button = target.closest('button[data-cov-position]');
  if (!button) return;
  var open = button.nextElementSibling;
  if (open && open.classList.contains('cov-position-form')) {
    open.remove();
    return;
  }
  var point = coveragePointById(button.dataset.covPosition);
  if (point) button.insertAdjacentHTML('afterend', capabilityPositionFormHtml(point, coverageData.byCapability.positions));
}

// The coverage drawn again after a position, at that point (its number may
// have moved with its kind).
async function redrawCoverageAt(pointId) {
  var res = await fetch('/v1/company/coverage?days=' + encodeURIComponent(document.getElementById('coverage-days').value), {});
  var data = await res.json().catch(function() { return null; });
  if (!res.ok || !data) return false;
  coverageData = data;
  document.getElementById('coverage-body').innerHTML = coverageHtml(data, document.getElementById('coverage-view').value);
  var point = coveragePointById(pointId);
  var at = point && Number.isInteger(point.number) ? document.getElementById('cov-point-' + point.number) : null;
  if (at) at.scrollIntoView({ block: 'center' });
  return true;
}

// What a position form asks, or null when it is not one of the coverage's points.
function coveragePositionAsked(form) {
  var id = form.dataset.covPositionForm;
  if (!/^[0-9a-f]{32}$/.test(String(id || '')) || !coverageData) return null;
  return { point: id, days: coverageData.days, position: form.elements.position.value, comment: form.elements.comment.value };
}

async function saveCoveragePosition(e) {
  var form = e.target && typeof e.target.closest === 'function' ? e.target.closest('form.cov-position-form') : null;
  if (!form) return;
  e.preventDefault();
  var asked = coveragePositionAsked(form);
  var msg = form.querySelector('.cov-position-msg');
  if (!asked) return;
  msg.textContent = 'Saving...';
  try {
    var res = await fetch('/v1/company/coverage/positions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(asked)
    });
    var data = await res.json().catch(function() { return null; });
    if (!res.ok) {
      msg.textContent = capabilitySentence('Not saved: ' + ((data && data.detail) || ('HTTP ' + res.status)));
      return;
    }
    msg.textContent = 'Saved.';
    if (!(await redrawCoverageAt(asked.point))) msg.textContent = 'Saved. Show the coverage again to see it.';
  } catch (err) {
    msg.textContent = capabilitySentence('Not saved: ' + err.message);
  }
}

async function exportCoverageExcel() {
  var msg = document.getElementById('coverage-xlsx-msg');
  var address = coverageUrl('/download');
  if (!address) {
    msg.textContent = 'Choose a company or provider first.';
    return;
  }
  msg.textContent = 'Preparing the workbook...';
  try {
    var res = await fetch(address, {});
    if (!res.ok) {
      var err = await res.json().catch(function() { return null; });
      msg.textContent = 'The workbook could not be made: ' + ((err && err.detail) || ('HTTP ' + res.status)) + '.';
      return;
    }
    var blob = await res.blob();
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = downloadFileName(res, coverageFileName(coverageTitle(), 'oscar-coverage-' + new Date().toISOString().slice(0, 10) + '.xlsx'));
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function() { URL.revokeObjectURL(url); }, 1500);
    msg.textContent = '';
  } catch (e) {
    msg.textContent = 'The workbook could not be made: ' + e.message + '.';
  }
}

function exportCoverageMarkdown() {
  if (!coverageData) return;
  var blob = new Blob([coverageMarkdown(coverageData, coverageTitle())], { type: 'text/markdown' });
  var url = URL.createObjectURL(blob);
  var a = document.createElement('a');
  a.href = url;
  a.download = coverageFileName(coverageTitle(), 'oscar-coverage-' + new Date().toISOString().slice(0, 10) + '.md');
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(function() { URL.revokeObjectURL(url); }, 1500);
}

// #1043: the companies or providers that shared a report with the certifier.
function coverageCompaniesHtml(companies) {
  return (Array.isArray(companies) ? companies : []).filter(function(c) { return coverageRunIdOf(c.id); }).map(function(c) {
    var name = c.distributor ? c.distributor + ' — ' + c.company : c.company;
    return '<option value="' + escHtml(c.id) + '">' + escHtml(name || '') + '</option>';
  }).join('');
}

async function loadCoverageCompanies() {
  var intro = document.getElementById('coverage-intro');
  var select = document.getElementById('coverage-company');
  var res = await fetch('/v1/certifier/coverage', {});
  var data = await res.json().catch(function() { return null; });
  if (!res.ok || !data) {
    intro.textContent = 'The companies could not be read: ' + ((data && data.detail) || ('HTTP ' + res.status)) + '.';
    return;
  }
  select.innerHTML = coverageCompaniesHtml(data.companies);
  var none = select.options.length === 0;
  document.getElementById('coverage-btn').disabled = none;
  document.getElementById('coverage-xlsx-btn').disabled = none;
  intro.textContent = none
    ? 'No company or provider has shared a coverage report with you yet.'
    : 'The coverage of a company or provider that shared a report with you, built now from the runs it shared with certifiers.';
}

if (!isPlatformUser || isCertifier) {
  document.getElementById('coverage-card').style.display = 'block';
  document.getElementById('coverage-btn').addEventListener('click', function() { loadCoverage().catch(function() {}); });
  document.getElementById('coverage-md-btn').addEventListener('click', exportCoverageMarkdown);
  document.getElementById('coverage-xlsx-btn').addEventListener('click', function() { exportCoverageExcel().catch(function() {}); });
  document.getElementById('coverage-body').addEventListener('click', toggleCoveragePoint);
  document.getElementById('coverage-body').addEventListener('click', toggleCoveragePosition);
  document.getElementById('coverage-body').addEventListener('submit', function(e) { saveCoveragePosition(e).catch(function() {}); });
  document.getElementById('coverage-view').addEventListener('change', function() {
    if (coverageData) document.getElementById('coverage-body').innerHTML = coverageHtml(coverageData, this.value);
  });
}
if (isCertifier) {
  // A .btn rule sets display, so `hidden` alone does not hide it.
  document.getElementById('coverage-publish-btn').style.display = 'none';
  document.getElementById('coverage-intro').hidden = false;
  document.getElementById('coverage-company').hidden = false;
  document.querySelector('label[for="coverage-company"]').hidden = false;
  document.getElementById('coverage-company').addEventListener('change', function() {
    coverageData = null;
    document.getElementById('coverage-body').textContent = '';
    document.getElementById('coverage-md-btn').disabled = true;
  });
  loadCoverageCompanies().catch(function(e) { document.getElementById('coverage-intro').textContent = 'The companies could not be read: ' + e.message + '.'; });
}

const canPublish = userRole === 'test_manager';
let publishedShown = null;

function publishedBase() {
  return isCertifier ? '/v1/certifier/coverage-reports' : '/v1/company/coverage/reports';
}

async function loadPublished() {
  var listEl = document.getElementById('published-list');
  try {
    var res = await fetch(publishedBase(), {});
    var data = await res.json().catch(function() { return null; });
    if (!res.ok || !data) {
      listEl.textContent = 'The published reports could not be read: ' + ((data && data.detail) || ('HTTP ' + res.status)) + '.';
      return;
    }
    listEl.innerHTML = publishedListHtml(data.reports, canPublish);
  } catch (e) {
    listEl.textContent = 'The published reports could not be read: ' + e.message + '.';
  }
}

async function showPublished(id) {
  var body = document.getElementById('published-body');
  body.textContent = 'Loading the report...';
  var res = await fetch(publishedBase() + '/' + encodeURIComponent(id), {});
  var data = await res.json().catch(function() { return null; });
  if (!res.ok || !data) {
    body.textContent = 'The report could not be read: ' + ((data && data.detail) || ('HTTP ' + res.status)) + '.';
    return;
  }
  publishedShown = data;
  // One set of point anchors at a time: the live coverage is cleared.
  document.getElementById('coverage-body').textContent = '';
  document.getElementById('published-actions').hidden = false;
  body.innerHTML = publishedHtml(data, document.getElementById('published-view').value);
}

async function changePublished(id, action) {
  var question = action === 'share'
    ? 'Share this report with the certifier? Its runs are shared with the certifier too.'
    : 'Withdraw this report? The certifier will no longer see it. Its runs stay shared.';
  if (!confirm(question)) return;
  var msg = document.getElementById('published-msg');
  var res = await fetch(publishedBase() + '/' + encodeURIComponent(id) + '/' + action, { method: 'POST' });
  var data = await res.json().catch(function() { return null; });
  if (!res.ok || !data) {
    msg.textContent = 'Not done: ' + ((data && data.detail) || ('HTTP ' + res.status)) + '.';
    return;
  }
  msg.textContent = action === 'share' ? 'Report #' + data.number + ' is shared with the certifier, with ' + data.runsShared + ' run(s) not shared before.'
    : 'Report #' + data.number + ' is withdrawn.';
  await loadPublished();
}

async function downloadPublished(id, number) {
  var msg = document.getElementById('published-msg');
  var res = await fetch(publishedBase() + '/' + encodeURIComponent(id) + '/download', {});
  if (!res.ok) {
    var err = await res.json().catch(function() { return null; });
    msg.textContent = 'The workbook could not be made: ' + ((err && err.detail) || ('HTTP ' + res.status)) + '.';
    return;
  }
  var url = URL.createObjectURL(await res.blob());
  var a = document.createElement('a');
  a.href = url;
  a.download = downloadFileName(res, 'oscar-coverage-report-' + number + '.xlsx');
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(function() { URL.revokeObjectURL(url); }, 1500);
}

async function publishCoverage() {
  var msg = document.getElementById('coverage-xlsx-msg');
  if (!confirm('Publish this coverage as a numbered report? It is frozen as it is now.')) return;
  var res = await fetch('/v1/company/coverage/reports', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ days: Number(document.getElementById('coverage-days').value) })
  });
  var data = await res.json().catch(function() { return null; });
  if (!res.ok || !data) {
    msg.textContent = 'The report could not be published: ' + ((data && data.detail) || ('HTTP ' + res.status)) + '.';
    return;
  }
  msg.textContent = 'Published as report #' + data.number + '. Share it from Published Coverage Reports.';
  await loadPublished();
}

function onPublishedClick(e) {
  var button = e.target.closest('[data-report-action]');
  if (!button) return;
  var id = coverageRunIdOf(button.dataset.reportId);
  var number = Number.parseInt(button.dataset.reportNumber, 10) || 0;
  if (!id) return;
  var action = button.dataset.reportAction;
  var done;
  if (action === 'view') done = showPublished(id);
  else if (action === 'excel') done = downloadPublished(id, number);
  else if (action === 'share' || action === 'withdraw') done = changePublished(id, action);
  if (done !== undefined) done.catch(function(err) { document.getElementById('published-msg').textContent = 'Not done: ' + err.message + '.'; });
}

if (canPublish || isCertifier) {
  document.getElementById('published-card').style.display = 'block';
  document.getElementById('published-intro').textContent = canPublish
    ? 'A published report is frozen as it was. Sharing it with the certifier also shares its runs; a shared report can be withdrawn. Each report says what changed since the last report shared.'
    : 'The coverage reports companies have shared with you, each frozen as it was published, with what changed since their previous shared report.';
  document.getElementById('published-list').addEventListener('click', onPublishedClick);
  document.getElementById('published-body').addEventListener('click', toggleCoveragePoint);
  document.getElementById('published-view').addEventListener('change', function() {
    if (publishedShown) document.getElementById('published-body').innerHTML = publishedHtml(publishedShown, this.value);
  });
  loadPublished().catch(function() {});
}
if (canPublish) {
  var publishBtn = document.getElementById('coverage-publish-btn');
  publishBtn.hidden = false;
  publishBtn.addEventListener('click', function() { publishCoverage().catch(function() {}); });
}

/* ── Init ──────────────────────────────────────────────────────────────────── */
loadRuns().catch(oscarReportError);
