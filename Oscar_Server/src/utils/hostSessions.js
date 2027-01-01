// Copyright [2027] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * hostSessions.js — the sessions opened over SSH on a Docker host, as the
 * host read them in its own journal (#1818). Read only.
 *
 * On a Docker host a script run by root every minute
 * (`OSCAR_Deploy/scripts/oscar-ssh-sessions.sh`) reads the lines sshd writes
 * when it accepts a session, and writes `data/ssh-sessions.json`: when the
 * journal was last read, and the sessions a person opened, each for six
 * hours from the pass that read it. A session is an account, how it signed
 * in, the key by its fingerprint and its name in the account's
 * authorized-keys file, the address it came from and when.
 *
 * This module reads that file for the metrics, and for nothing else: a gauge
 * per session, which a rule turns into an alert and Alertmanager into one
 * e-mail. No route serves a session. Each member is checked against the form
 * the script writes; a session with a member of another form is told all the
 * same, that member written "unread". There is no write path.
 *
 * The forms below are the script's own, pinned by `ssh-sessions-script.test.js`:
 * change both or neither.
 */

const fs = require('node:fs');
const path = require('node:path');

const MAX_BYTES = 64 * 1024;
const MAX_SESSIONS = 50;
// The script writes the file every minute, and keeps a session in it six
// hours. A file older than that is of a script that no longer runs: what it
// holds was told while it ran, and is told no longer.
const TOLD_FOR_S = 6 * 3600;
// A file dated later than this after now is not of this machine's clock.
const AHEAD_S = 3600;

const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const FORMS = Object.freeze({
  account:  /^[A-Za-z0-9_][A-Za-z0-9_.@-]{0,63}$/,
  method:   /^[a-z][a-z/-]{0,39}$/,
  key:      /^[A-Z0-9-]{2,40} SHA256:[A-Za-z0-9+/]{43}$/,
  key_name: /^[A-Za-z0-9][A-Za-z0-9@._+-]{0,63}$/,
  // An IPv4 address, or an IPv6 one with the interface sshd may name after it.
  from:     /^(?:(?:\d{1,3}\.){3}\d{1,3}|[0-9A-Fa-f.]{0,39}:[0-9A-Fa-f:.]{1,44}(?:%[A-Za-z0-9_.-]{1,15})?)$/
});
// A session signed in without a key has none, and a key may have no name.
const MAY_BE_EMPTY = Object.freeze(['key', 'key_name']);
const UNREAD = 'unread';

/** Where the script writes it: next to the database, in data/. */
function sessionsPath(env = process.env) {
  if (env.OSCAR_SSH_SESSIONS_PATH) return env.OSCAR_SSH_SESSIONS_PATH;
  const db = env.OSCAR_DB_PATH || path.resolve(__dirname, '../../data/oscar.db');
  return path.join(path.dirname(db), 'ssh-sessions.json');
}

const instant = (v) => (typeof v === 'string' && INSTANT.test(v) && !Number.isNaN(Date.parse(v)) ? v : null);

/** One member of a session: its text when it has the form, '' where it may be empty, else "unread". */
function memberOf(name, value) {
  if (typeof value === 'string' && FORMS[name].test(value)) return value;
  return value === '' && MAY_BE_EMPTY.includes(name) ? '' : UNREAD;
}

/** One session as the metrics get it, or null for an entry that is no session: one without the instant it was opened at. */
function sessionOf(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  const opened = instant(entry.opened_at);
  if (!opened) return null;
  const session = { opened };
  for (const name of Object.keys(FORMS)) session[name] = memberOf(name, entry[name]);
  return session;
}

/**
 * What a parsed file says, `now` a Date: whether it is the script's, when the
 * journal was last read, and the sessions to tell. A session given twice,
 * every member the same, is told once.
 */
function viewOf(raw, now = new Date()) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { state: 'unreadable' };
  const readAt = instant(raw.read_at);
  if (!readAt || !Array.isArray(raw.sessions)) return { state: 'unreadable' };
  const seconds = Math.floor((now.getTime() - Date.parse(readAt)) / 1000);
  const told = seconds <= TOLD_FOR_S && seconds >= -AHEAD_S;
  const sessions = new Map();
  if (told) {
    for (const entry of raw.sessions.slice(-MAX_SESSIONS)) {
      const session = sessionOf(entry);
      if (session) sessions.set(JSON.stringify(session), session);
    }
  }
  return { state: 'reported', read_at: readAt, age_seconds: Math.max(0, seconds), ahead: seconds < -AHEAD_S, sessions: [...sessions.values()] };
}

// The last file read, by what the file system says of it: the file is read
// at each scrape and written once a minute.
let kept = null;

/** Read the file: { state: 'none' } when there is none. */
function readHostSessions({ file = sessionsPath(), now = new Date() } = {}) {
  // One open file, checked and read through the same descriptor, so what is
  // read is what was checked (the script replaces the file by a rename).
  let fd;
  try { fd = fs.openSync(file, 'r'); } catch { kept = null; return { state: 'none' }; }
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_BYTES) return { state: 'unreadable' };
    const mark = `${file}\n${stat.ino}\n${stat.size}\n${stat.mtimeMs}`;
    if (kept?.mark !== mark) kept = { mark, raw: JSON.parse(fs.readFileSync(fd, 'utf8')) };
    return viewOf(kept.raw, now);
  } catch {
    kept = null;
    return { state: 'unreadable' };
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * What the metrics say of a view: whether a file of the script's is there,
 * when the journal was last read (0 when it cannot be told: no file, or one
 * dated after now), and the sessions to tell.
 */
function measuresOf(view) {
  const reported = view.state === 'reported';
  return {
    reported: reported ? 1 : 0,
    lastRead: reported && !view.ahead ? Math.floor(Date.parse(view.read_at) / 1000) : 0,
    sessions: reported ? view.sessions : []
  };
}

module.exports = { sessionsPath, viewOf, readHostSessions, measuresOf, FORMS, UNREAD, MAX_BYTES, MAX_SESSIONS, TOLD_FOR_S };
