// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0
//
// The Admin Dashboard's "Audit trail" card (#1669): what the last check of
// the audit trail found (GET /v1/admin/audit-trail), and a check asked now
// (POST /v1/admin/audit-trail/check). Built with textContent: nothing the
// server answers is ever written as markup. Loaded after admin-dashboard.js,
// whose drText() and drWhen() it uses. Nothing here changes the trail.

/* global drText, drWhen */

var AT_STATES = {
  whole: ['Holds', 'ok'],
  broken: ['Does NOT hold', 'bad'],
  not_started: ['Not started yet', ''],
  not_checked: ['Not checked since the server started', '']
};
function atCount(value) {
  return typeof value === 'number' ? String(value) : '—';
}
function atItems(trail) {
  var state = AT_STATES[trail.state] || ['—', ''];
  var lines = trail.lines || {};
  return [
    ['Audit trail', state[0], state[1]],
    ['Last check', drWhen(trail.checked_at), ''],
    ['Covers the lines since', trail.since ? trail.since + ' UTC' : '—', ''],
    ['Lines covered', atCount(lines.tied), ''],
    ['Lines from before, not covered', atCount(lines.before), ''],
    ['Places where it does not hold', atCount(trail.breaks), trail.breaks ? 'bad' : '']
  ];
}
// Where the first break is: a place of the trail, a line's number and time.
function atWhere(first) {
  var parts = [];
  if (typeof first.seq === 'number') parts.push('place ' + first.seq + ' of the trail');
  if (typeof first.line === 'number') parts.push('line ' + first.line + ' of the audit log');
  if (first.at) parts.push('written ' + first.at + ' UTC');
  return parts.length ? ' (' + parts.join(', ') + ')' : '';
}
function atRender(body, trail) {
  body.replaceChildren();
  if (!trail || trail.failed) {
    body.appendChild(drText('p', 'dr-note', 'The audit trail could not be read at the last check: the reason is in the server\'s log. Ask for a check again.'));
    return;
  }
  var grid = document.createElement('div');
  grid.className = 'dr-grid';
  atItems(trail).forEach(function (item) {
    var box = document.createElement('div');
    box.className = 'dr-item';
    box.appendChild(drText('div', 'dr-label', item[0]));
    box.appendChild(drText('div', 'dr-value' + (item[2] ? ' ' + item[2] : ''), item[1]));
    grid.appendChild(box);
  });
  body.appendChild(grid);
  if (trail.state !== 'broken') return;
  var list = document.createElement('ul');
  list.className = 'dr-warnings';
  (trail.kinds || []).forEach(function (kind) {
    list.appendChild(drText('li', '', String(kind.text) + ': ' + String(kind.count)));
  });
  if (trail.first) list.appendChild(drText('li', '', 'First: ' + String(trail.first.text) + atWhere(trail.first) + '.'));
  list.appendChild(drText('li', '', 'It stays reported so until the trail is started again by a command on the server: see "The audit trail is tied and checked" in the Server Admin Guide.'));
  body.appendChild(list);
}
(function () {
  var user = {};
  try { user = JSON.parse(localStorage.getItem('oscar_user') || '{}') || {}; } catch (_e) { user = {}; }
  if (user.role !== 'administrator') return;
  var panel = document.getElementById('at-panel');
  var body = document.getElementById('at-body');
  var button = document.getElementById('at-check');
  var message = document.getElementById('at-msg');
  panel.hidden = false;
  function answerOf(res) {
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.json();
  }
  fetch('/v1/admin/audit-trail')
    .then(answerOf)
    .then(function (answer) { atRender(body, answer.trail); })
    .catch(function (e) {
      body.replaceChildren(drText('p', 'dr-note', 'The state of the audit trail could not be loaded (' + e.message + ').'));
    });
  button.addEventListener('click', function () {
    button.disabled = true;
    message.textContent = 'Reading the trail…';
    fetch('/v1/admin/audit-trail/check', { method: 'POST' })
      .then(answerOf)
      .then(function (answer) {
        atRender(body, answer.trail);
        message.textContent = 'Checked.';
      })
      .catch(function (e) { message.textContent = 'The check could not be made (' + e.message + ').'; })
      .finally(function () { button.disabled = false; });
  });
})();
