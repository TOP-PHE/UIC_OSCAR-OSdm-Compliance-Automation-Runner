// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * runDestinations.js — where a run may be expected to connect to, written
 * for the host (#1685).
 *
 * On a Docker host a script run by root (`OSCAR_Deploy/scripts/
 * oscar-run-destinations.sh`) has the kernel note the destinations the runs'
 * container opens connections to, and compares them with what OSCAR knows.
 * This module writes what OSCAR knows in `data/run-destinations.txt`: the
 * host names and ports of the OSDM endpoints and of the token addresses the
 * companies registered, of the endpoints the runs of the last three days were
 * sent to (an endpoint changed yesterday is still where yesterday's runs
 * went), and of OSCAR itself. A host name and a port, nothing
 * else of an address: no path, no query, no name before an "@", no
 * credential. And the number of runs that ended with checks in the last day,
 * so that the host can tell a noting that sees nothing from a day without
 * runs.
 *
 * The file is text, one word and its values a line, so that a shell script
 * reads it without a JSON reader:
 *   # ...
 *   written 2026-12-23T21:00:00Z
 *   runs_last_day 12
 *   host api.provider.example 443
 *
 * Nothing reads the file back here: the host's result comes through the
 * daily host check (utils/hostCheck.js).
 */

const fs = require('node:fs');
const path = require('node:path');

const FILE = 'run-destinations.txt';
const MAX_DESTINATIONS = 2000;
const EVERY_MS = 5 * 60 * 1000;
const FIRST_AFTER_MS = 20 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
// The host remembers what a name resolved to for three days: the endpoints of the runs of as long are known.
const RECENT_RUNS_MS = 3 * DAY_MS;
// A name the host's script takes (its HOSTNAME_RE): letters, digits, dots and dashes.
const HOST = /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/;

/** The host name and the port of an address, or null: http and https only, IPv4 or a name. */
function destinationOf(address) {
  if (typeof address !== 'string' || address === '') return null;
  let url;
  try {
    url = new URL(address.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const host = url.hostname.toLowerCase();
  if (!HOST.test(host)) return null;
  let port = url.protocol === 'https:' ? 443 : 80;
  if (url.port) port = Number(url.port);
  return { host, port };
}

/** The destinations of a list of addresses: each host and port once, in order, so many at most. */
function destinationsOf(addresses) {
  const found = new Map();
  for (const address of addresses) {
    const destination = destinationOf(address);
    if (destination) found.set(`${destination.host} ${destination.port}`, destination);
  }
  return [...found.keys()].sort((a, b) => a.localeCompare(b, 'en')).slice(0, MAX_DESTINATIONS).map((key) => found.get(key));
}

/** The file's text. */
function textOf({ destinations, runsLastDay, now }) {
  const lines = [
    '# What a run of OSCAR may be expected to connect to (#1685): host names and ports, nothing else.',
    '# Written by the OSCAR server, read by oscar-run-destinations on the host. Not to be edited: it is written again.',
    `written ${new Date(now).toISOString().slice(0, 19)}Z`,
    `runs_last_day ${Number.isSafeInteger(runsLastDay) && runsLastDay >= 0 ? runsLastDay : 0}`,
    ...destinations.map(({ host, port }) => `host ${host} ${port}`),
  ];
  return `${lines.join('\n')}\n`;
}

/** Where the file is: next to the database, in data/. */
function filePath(env = process.env) {
  if (env.OSCAR_RUN_DESTINATIONS_PATH) return env.OSCAR_RUN_DESTINATIONS_PATH;
  const db = env.OSCAR_DB_PATH || path.resolve(__dirname, '../../data/oscar.db');
  return path.join(path.dirname(db), FILE);
}

/** An instant as the database writes it. */
const stored = (ms) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');

/** The addresses OSCAR knows, from the database and its own address. The runs are read company by company, through the index. */
function knownAddresses({ all, now = Date.now(), env = process.env }) {
  const endpoints = all("SELECT api_base AS address FROM companies WHERE api_base IS NOT NULL AND api_base != ''");
  const tokens = all("SELECT DISTINCT token_url AS address FROM tester_credentials WHERE token_url IS NOT NULL AND token_url != ''");
  const since = stored(now - RECENT_RUNS_MS);
  const sentTo = [];
  for (const { id } of all('SELECT id FROM companies')) {
    sentTo.push(...all('SELECT DISTINCT api_base_used AS address FROM runs WHERE company_id = ? AND queued_at >= ? AND api_base_used IS NOT NULL', [id, since]));
  }
  return [env.APP_URL, ...endpoints.map((row) => row.address), ...tokens.map((row) => row.address), ...sentTo.map((row) => row.address)];
}

/** The runs that ended with checks since a day: each of them reached its provider. Counted company by company, through the index. */
function runsOfLastDay({ all, get, now }) {
  const since = stored(now - DAY_MS);
  let runs = 0;
  for (const { id } of all('SELECT id FROM companies')) {
    runs += get("SELECT COUNT(*) AS n FROM runs WHERE company_id = ? AND queued_at >= ? AND status = 'COMPLETED'", [id, since]).n;
  }
  return runs;
}

/** Writes the file, whole, under another name first. Answers what it wrote. */
function writeKnown({ all, get, now = Date.now(), env = process.env, file = filePath(env) }) {
  const destinations = destinationsOf(knownAddresses({ all, now, env }));
  const runsLastDay = runsOfLastDay({ all, get, now });
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, textOf({ destinations, runsLastDay, now }), { mode: 0o644 });
  fs.renameSync(temporary, file);
  return { destinations: destinations.length, runsLastDay };
}

/** Whether this server has a runs' container the host can note apart: a Docker host, runs started in the runner's container. */
function applies(env = process.env) {
  return !env.KUBERNETES_SERVICE_HOST && env.RUN_ISOLATION === 'isolated';
}

/**
 * Writes the file a moment after the start, then every five minutes, where it
 * applies. A write that fails is logged and tried again at the next turn.
 * Answers how to stop it.
 */
function schedule({ all, get, log, env = process.env, firstAfterMs = FIRST_AFTER_MS, everyMs = EVERY_MS }) {
  if (!applies(env)) return () => undefined;
  const write = () => {
    try {
      writeKnown({ all, get, env });
    } catch (err) {
      log.warn({ err: err.code || err.message }, 'The destinations a run may reach could not be written for the host (data/run-destinations.txt)');
    }
  };
  const first = setTimeout(write, firstAfterMs);
  const every = setInterval(write, everyMs);
  first.unref();
  every.unref();
  return () => {
    clearTimeout(first);
    clearInterval(every);
  };
}

module.exports = { destinationOf, destinationsOf, textOf, filePath, knownAddresses, runsOfLastDay, writeKnown, applies, schedule, FILE, MAX_DESTINATIONS, EVERY_MS, RECENT_RUNS_MS };
