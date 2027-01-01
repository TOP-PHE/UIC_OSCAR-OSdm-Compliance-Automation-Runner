// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0
//
// The Admin Dashboard's "This host" card (#1670): what the host's own daily
// check last found (GET /v1/admin/host-check), and what it counted since its
// pass before of the attempts to sign in over SSH and of the sessions opened
// (#1818). Read only: the page has no control, because the check is the
// machine's. Built with textContent:
// nothing the server answers is ever written as markup. Loaded after
// admin-dashboard.js, whose drText() and drWhen() it uses. The words below
// are pinned to the server's lists (utils/hostCheck.js) by
// host-check-card.test.js.

/* global drText, drWhen */

var HC_LINES = {
  image: 'Server image',
  checkout: 'Checkout',
  scripts: 'Installed scripts',
  containers: 'Containers',
  proxy: 'Proxy (nginx)',
  ssh: 'SSH',
  firewall: 'Firewall',
  alerting: 'Alerting file',
  destinations: 'Destinations of the runs',
  sessions: 'SSH sessions told',
  fail2ban: 'fail2ban'
};
var HC_STATES = {
  ok: ['As published', 'ok'],
  differs: ['Differs', 'bad'],
  unknown: ['Could not be read', 'bad'],
  skipped: ['Left out', '']
};
var HC_CODES = {
  no_server_container: 'The server\'s container was not found',
  env_not_read: 'The .env file could not be read',
  env_names_no_digest: 'The .env file names no image digest',
  server_runs_another_image: 'The server runs another image than the one .env names',
  runner_runs_another_image: 'The runner runs another image than the server',
  not_the_image_last_deployed: 'The image in service is not the last one the deployment noted',
  not_a_checkout: 'The folder is not a git checkout',
  no_release_tag_at_head: 'The checkout is not at a release tag',
  release_named_is_not_the_tag: 'compatibility.json names another release than the tag the checkout is at',
  files_changed: 'Files of the checkout were changed or added',
  changes_not_read: 'git could not say whether files were changed',
  installed_script_differs: 'An installed script is not the checkout\'s',
  no_script_installed: 'No installed script was found',
  no_compose_project: 'The server\'s compose project was not found',
  compose_files_not_read: 'docker compose could not read the compose files',
  containers_not_read: 'The containers could not be listed',
  container_image_differs: 'A container runs another image than the compose files name',
  proxy_not_read: 'nginx did not give its configuration',
  no_proxy_block_found: 'No block of nginx hands requests to OSCAR\'s port',
  no_forwarded_address: 'A block of nginx does not hand the caller\'s address to OSCAR (X-Forwarded-For)',
  ssh_not_read: 'sshd did not give its settings',
  passwords_accepted: 'SSH accepts passwords',
  keyboard_interactive_accepted: 'SSH accepts keyboard-interactive sign-in',
  root_password_login: 'root may sign in with a password',
  firewall_not_read: 'ufw did not give its state',
  firewall_inactive: 'The firewall is off',
  incoming_not_denied: 'The firewall does not refuse incoming connections by default',
  not_installed: 'No Alertmanager on this host',
  alerting_file_not_read: 'The file Alertmanager reads could not be read',
  not_written_by_oscar: 'The file Alertmanager reads is not the one OSCAR writes',
  not_writable_by_oscar: 'OSCAR cannot write the file Alertmanager reads',
  noting_not_installed: 'The noting of the runs\' destinations is not installed on this host (oscar-run-destinations.sh install)',
  destinations_not_read: 'The destinations noted could not be read (nft, python3)',
  network_not_read: 'The network of the runs\' container could not be read',
  ipv6_not_noted: 'The network of the runs\' container has IPv6, which is not noted',
  network_changed: 'The network of the runs\' container changed since the rules were put in place (they are put again within 15 minutes)',
  known_not_read: 'The list of what OSCAR knows could not be read, or is more than a day old (data/run-destinations.txt)',
  nothing_noted: 'Runs were made in the last day and no destination was noted: the noting does not see the runs\' network',
  unknown_destination: 'The runs\' container connected to destinations OSCAR does not know. On the host: sudo oscar-run-destinations show',
  telling_not_installed: 'The reading of the sessions opened over SSH is not installed on this host (oscar-ssh-sessions.sh install): no e-mail says that a session was opened',
  timer_not_active: 'The timer that reads the sessions opened over SSH is stopped (oscar-ssh-sessions.timer)',
  sshd_not_logging: 'sshd is set to write nothing of the sessions it accepts (its LogLevel): none can be read',
  no_pass_lately: 'The sessions opened over SSH have not been read for ten minutes',
  result_not_written: 'The sessions read could not be written where the server reads them (data/ssh-sessions.json)',
  journal_not_read: 'The host\'s journal could not be read for the sessions opened over SSH (journalctl)',
  sessions_not_read: 'The reading of the sessions opened over SSH did not say how it is',
  no_alertmanager: 'The sessions opened over SSH are read, and no Alertmanager on this host sends their e-mail',
  fail2ban_not_installed: 'fail2ban is not installed on this host',
  fail2ban_not_running: 'fail2ban is not in service',
  no_sshd_jail: 'fail2ban has no jail "sshd"',
  fail2ban_not_read: 'fail2ban did not say how its jail "sshd" is',
  by_setting: 'Left out by the host\'s own setting (OSCAR_HOST_CHECK_SKIP)',
  not_reported: 'The result does not hold this line',
  older_check: 'The check installed on the host is older than this server and does not have this line: install it again (oscar-host-check-schedule.sh install)'
};
var HC_GUIDE = 'See "The daily check of the host" in the Server Admin Guide.';

// What one line says, in words: its codes, then the names and the count.
function hcDetail(line) {
  var said = (line.codes || []).map(function (code) { return HC_CODES[code] || String(code); });
  var text = said.join('; ');
  if (line.names?.length) text += (text ? ': ' : '') + line.names.join(', ');
  if (typeof line.count === 'number') text += (text ? ' ' : '') + '(' + line.count + ')';
  return text ? text + '.' : '';
}
// #1818: what the check counted since its pass before: numbers, and the
// instant each pair is counted from. fail2ban's numbers are counted from its
// own start when it was started since, and from no instant the check could
// tell when `since` is null.
function hcCounted(view) {
  var attempts = view.ssh_attempts;
  var sessions = view.ssh_sessions;
  var notes = [];
  var items = [];
  if (attempts) {
    notes.push('Attempts to sign in over SSH that fail2ban refused, and addresses it banned, since '
      + (attempts.since ? drWhen(attempts.since) : 'fail2ban was last started') + '.');
    items.push(['SSH attempts refused', String(attempts.refused), '']);
    items.push(['Addresses banned', String(attempts.banned), '']);
  }
  if (sessions) {
    notes.push('Sessions opened over SSH since ' + (sessions.since ? drWhen(sessions.since) : 'the check before')
      + ': each session of a person sent an e-mail to the alert recipients, a session of a promotion sends none.');
    items.push(['SSH sessions of a person', String(sessions.persons), '']);
    items.push(['SSH sessions of a promotion', String(sessions.promotions), '']);
  }
  return { notes: notes, items: items };
}
function hcItems(view) {
  var counts = view.counts || {};
  var when = drWhen(view.checked_at);
  return [
    ['Last check', view.stale ? when + ' — not a check of the last two days' : when, view.stale ? 'bad' : ''],
    ['Release at the checkout', view.release || '—', ''],
    ['As published', String(counts.ok || 0), ''],
    ['Differ', String(counts.differs || 0), counts.differs ? 'bad' : ''],
    ['Could not be read', String(counts.unknown || 0), counts.unknown ? 'bad' : ''],
    ['Left out', String(counts.skipped || 0), '']
  ];
}
function hcGrid(items) {
  var grid = document.createElement('div');
  grid.className = 'dr-grid';
  items.forEach(function (item) {
    var box = document.createElement('div');
    box.className = 'dr-item';
    box.appendChild(drText('div', 'dr-label', item[0]));
    box.appendChild(drText('div', 'dr-value' + (item[2] ? ' ' + item[2] : ''), item[1]));
    grid.appendChild(box);
  });
  return grid;
}
function hcRender(body, view) {
  body.replaceChildren();
  if (!view || view.state === 'none') {
    body.appendChild(drText('p', 'dr-note', 'No result yet. On a Docker host, install the check on the host: oscar-host-check-schedule.sh install. ' + HC_GUIDE));
    return;
  }
  if (view.state !== 'reported') {
    body.appendChild(drText('p', 'dr-note', 'The result on the host cannot be read. On the host: oscar-host-check show. ' + HC_GUIDE));
    return;
  }
  body.appendChild(hcGrid(hcItems(view)));
  var table = document.createElement('table');
  table.className = 'hc-lines';
  (view.lines || []).forEach(function (line) {
    var state = HC_STATES[line.state] || ['—', ''];
    var tr = document.createElement('tr');
    tr.appendChild(drText('th', '', HC_LINES[line.id] || String(line.id)));
    tr.appendChild(drText('td', 'hc-state' + (state[1] ? ' ' + state[1] : ''), state[0]));
    tr.appendChild(drText('td', '', hcDetail(line)));
    table.appendChild(tr);
  });
  body.appendChild(table);
  var counted = hcCounted(view);
  if (counted.items.length) {
    body.appendChild(drText('p', 'dr-note', counted.notes.join(' ')));
    body.appendChild(hcGrid(counted.items));
  }
  if (view.stale || (view.counts && (view.counts.differs || view.counts.unknown))) {
    body.appendChild(drText('p', 'dr-note', 'The result changes at the next daily check, or when the check is run by hand on the host. ' + HC_GUIDE));
  }
}
(function () {
  var user = {};
  try { user = JSON.parse(localStorage.getItem('oscar_user') || '{}') || {}; } catch (_e) { user = {}; }
  if (user.role !== 'administrator') return;
  var panel = document.getElementById('hc-panel');
  var body = document.getElementById('hc-body');
  function answerOf(res) {
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.json();
  }
  // A cluster has no such check: the card is a Docker host's, and the result
  // is asked for only there.
  fetch('/v1/admin/deployment')
    .then(answerOf)
    .catch(function () { return {}; })
    .then(function (deployment) {
      if (deployment.kind === 'kubernetes') return null;
      panel.hidden = false;
      return fetch('/v1/admin/host-check');
    })
    .then(function (res) { return res ? answerOf(res) : null; })
    .then(function (view) { if (view) hcRender(body, view); })
    .catch(function (e) {
      body.replaceChildren(drText('p', 'dr-note', 'The result of the host check could not be loaded (' + e.message + ').'));
    });
})();
