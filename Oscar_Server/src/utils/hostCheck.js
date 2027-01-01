// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * hostCheck.js — what the Admin Dashboard shows of the daily check of a
 * Docker host (#1670). Read only.
 *
 * On a Docker host a script run by root once a day
 * (`OSCAR_Deploy/scripts/oscar-host-check.sh`) compares what runs with what
 * the release published and writes `data/host-check.json`: one line per
 * thing looked at, each a state, words of fixed lists, names of containers
 * and scripts, and a count; and (#1818) what the check counted since its
 * pass before: the attempts to sign in over SSH that fail2ban refused, the
 * addresses it banned, the sessions opened. This module reads that file and
 * answers only what it knows, each member checked, so nothing else the file
 * might hold reaches the page or a metric. There is no write path: no route
 * starts the check or changes what it looks at.
 *
 * The script's lines and words are pinned to the lists below by
 * `host-check-script.test.js`: change both or neither.
 */

const fs = require('node:fs');
const path = require('node:path');

const MAX_BYTES = 16 * 1024;
const MAX_NAMES = 12;
// A check runs once a day: its result is old after two.
const STALE_AFTER_S = 2 * 86400;
// A result dated later than this after now is not a result of this machine's clock.
const AHEAD_S = 3600;

const LINES = Object.freeze(['image', 'checkout', 'scripts', 'containers', 'proxy', 'ssh', 'firewall', 'alerting', 'destinations', 'sessions', 'fail2ban']);
const STATES = Object.freeze(['ok', 'differs', 'unknown', 'skipped']);
// What a line can say, by line.
const CODES = Object.freeze({
  image: ['no_server_container', 'env_not_read', 'env_names_no_digest', 'server_runs_another_image', 'runner_runs_another_image', 'not_the_image_last_deployed'],
  checkout: ['not_a_checkout', 'no_release_tag_at_head', 'release_named_is_not_the_tag', 'files_changed', 'changes_not_read'],
  scripts: ['installed_script_differs', 'no_script_installed'],
  containers: ['no_compose_project', 'compose_files_not_read', 'containers_not_read', 'container_image_differs'],
  proxy: ['proxy_not_read', 'no_proxy_block_found', 'no_forwarded_address'],
  ssh: ['ssh_not_read', 'passwords_accepted', 'keyboard_interactive_accepted', 'root_password_login'],
  firewall: ['firewall_not_read', 'firewall_inactive', 'incoming_not_denied'],
  alerting: ['not_installed', 'alerting_file_not_read', 'not_written_by_oscar', 'not_writable_by_oscar'],
  // #1685: where the runs' container connects to (oscar-run-destinations.sh). Its count is of destinations, never an address.
  destinations: ['noting_not_installed', 'destinations_not_read', 'network_not_read', 'ipv6_not_noted', 'network_changed', 'known_not_read', 'nothing_noted', 'unknown_destination'],
  // #1818: the sessions opened over SSH are read and told (oscar-ssh-sessions.sh); fail2ban answers for its jail "sshd".
  sessions: ['telling_not_installed', 'timer_not_active', 'sshd_not_logging', 'no_pass_lately', 'result_not_written', 'journal_not_read', 'sessions_not_read', 'no_alertmanager'],
  fail2ban: ['fail2ban_not_installed', 'fail2ban_not_running', 'no_sshd_jail', 'fail2ban_not_read']
});
// What any line can say: left out by the host's own setting, missing from the
// result, or a line of a later check than the one installed on the host.
const ANY_LINE = Object.freeze(['by_setting', 'not_reported', 'older_check']);
// The result's format a line came with (#1685): a result of an earlier format
// is that of a check installed before, which does not have the line. It is
// said so, and not counted as a line that could not be read: the line
// `scripts` of that check's next pass says the installed check is not the
// checkout's.
const LINE_SINCE_FORMAT = Object.freeze({ destinations: 2, sessions: 3, fail2ban: 3 });
// The lines that name nothing (#1818): what they look at is told by
// addresses, and the script gives them a word and a count only. No name is
// kept for them, whatever the file holds: an address reads as a name.
const NAMELESS = Object.freeze(['destinations', 'sessions', 'fail2ban']);
// The words the server keeps for a line: its own and those of any line.
const KNOWN = Object.freeze(Object.fromEntries(LINES.map((id) => [id, new Set([...CODES[id], ...ANY_LINE])])));

const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const RELEASE = /^release-\d{4}\.\d{1,6}$/;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,59}$/;

/** Where the script writes it: next to the database, in data/. */
function statusPath(env = process.env) {
  if (env.OSCAR_HOST_CHECK_PATH) return env.OSCAR_HOST_CHECK_PATH;
  const db = env.OSCAR_DB_PATH || path.resolve(__dirname, '../../data/oscar.db');
  return path.join(path.dirname(db), 'host-check.json');
}

const instant = (v) => (typeof v === 'string' && INSTANT.test(v) && !Number.isNaN(Date.parse(v)) ? v : null);
const textsOf = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
const once = (list) => [...new Set(list)];

/** The format a result says it is: 1 when it says none, or one that is no whole number from 1. */
const formatOf = (raw) => (Number.isSafeInteger(raw.format) && raw.format >= 1 ? raw.format : 1);

// A count of the day is a whole number from 0, and no larger than this.
const MAX_COUNT = 1e9;
const countOf = (v) => (Number.isSafeInteger(v) && v >= 0 && v <= MAX_COUNT ? v : null);

/**
 * #1818: what the check counted since its pass before, `names` the two
 * numbers it gives. Both numbers or nothing; `since` is the instant they are
 * counted from, null when the check could not tell it.
 */
function countedOf(entry, names) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  const [first, second] = names.map((name) => countOf(entry[name]));
  if (first === null || second === null) return null;
  return { since: instant(entry.since), [names[0]]: first, [names[1]]: second };
}

/** One line of the result as the page gets it; a line the result lacks says so. */
function lineOf(id, entry, format = 1) {
  if (!entry && format < (LINE_SINCE_FORMAT[id] || 1)) return { id, state: 'skipped', codes: ['older_check'], names: [], count: null };
  if (!entry) return { id, state: 'unknown', codes: ['not_reported'], names: [], count: null };
  return {
    id,
    state: STATES.includes(entry.state) ? entry.state : 'unknown',
    codes: once(textsOf(entry.codes).filter((code) => KNOWN[id].has(code))),
    names: NAMELESS.includes(id) ? [] : once(textsOf(entry.names).filter((name) => NAME.test(name))).slice(0, MAX_NAMES),
    count: Number.isSafeInteger(entry.count) && entry.count >= 0 ? entry.count : null
  };
}

/**
 * The page's view of a parsed result, `now` a Date. Every line of LINES is
 * answered, in that order; an unknown line or member is dropped.
 */
function viewOf(raw, now = new Date()) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { state: 'unreadable' };
  const checkedAt = instant(raw.checked_at);
  if (!checkedAt || !Array.isArray(raw.lines)) return { state: 'unreadable' };
  const given = new Map();
  for (const entry of raw.lines.slice(0, 4 * LINES.length)) {
    if (entry && typeof entry === 'object' && LINES.includes(entry.id) && !given.has(entry.id)) given.set(entry.id, entry);
  }
  const format = formatOf(raw);
  const lines = LINES.map((id) => lineOf(id, given.get(id), format));
  const counts = Object.fromEntries(STATES.map((state) => [state, lines.filter((line) => line.state === state).length]));
  const seconds = Math.floor((now.getTime() - Date.parse(checkedAt)) / 1000);
  return {
    state: 'reported',
    checked_at: checkedAt,
    age_seconds: Math.max(0, seconds),
    // Too old, or dated after now: either way it is not yesterday's check.
    stale: seconds > STALE_AFTER_S || seconds < -AHEAD_S,
    release: typeof raw.release === 'string' && RELEASE.test(raw.release) ? raw.release : null,
    lines,
    counts,
    // #1818: numbers and instants, never an address.
    ssh_attempts: countedOf(raw.ssh_attempts, ['refused', 'banned']),
    ssh_sessions: countedOf(raw.ssh_sessions, ['persons', 'promotions'])
  };
}

/** Read the file: { state: 'none' } when there is none yet. */
function readHostCheck({ file = statusPath(), now = new Date() } = {}) {
  // One open file, checked and read through the same descriptor, so what is
  // read is what was checked (the script replaces the file by a rename).
  let fd;
  try { fd = fs.openSync(file, 'r'); } catch { return { state: 'none' }; }
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_BYTES) return { state: 'unreadable' };
    return viewOf(JSON.parse(fs.readFileSync(fd, 'utf8')), now);
  } catch {
    return { state: 'unreadable' };
  } finally {
    fs.closeSync(fd);
  }
}

/** #1685: the destinations of the runs' container that OSCAR does not know, as the last check counted them. */
function unknownDestinationsOf(view) {
  const line = (view.lines || []).find((entry) => entry.id === 'destinations');
  return line?.state === 'differs' && line.codes.includes('unknown_destination') && line.count !== null ? line.count : 0;
}

/**
 * What the metrics say of a view: whether a result is there, when the check
 * last ran (0 when none can be told: no result, or one dated after now), how
 * many lines are in each state, and what it counted of the attempts to sign
 * in over SSH.
 */
function measuresOf(view) {
  const reported = view.state === 'reported';
  const ahead = reported && view.stale && view.age_seconds === 0;
  return {
    reported: reported ? 1 : 0,
    lastRun: reported && !ahead ? Math.floor(Date.parse(view.checked_at) / 1000) : 0,
    lines: Object.fromEntries(STATES.map((state) => [state, reported ? view.counts[state] : 0])),
    unknownDestinations: reported ? unknownDestinationsOf(view) : 0,
    // #1818: null while the check has not counted them.
    sshAttempts: (reported && view.ssh_attempts) || null
  };
}

module.exports = { statusPath, viewOf, readHostCheck, measuresOf, unknownDestinationsOf, LINES, STATES, CODES, ANY_LINE, LINE_SINCE_FORMAT, NAMELESS, MAX_BYTES, STALE_AFTER_S };
