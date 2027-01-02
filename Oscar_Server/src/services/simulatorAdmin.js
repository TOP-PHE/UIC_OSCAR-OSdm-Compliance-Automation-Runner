// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * simulatorAdmin.js — OSCAR's side of the simulator's administration API
 * (#930, PR 2).
 *
 * OSCAR's administrators manage the OSDM simulator's accounts from OSCAR. The
 * simulator's address and its administration key are kept in `server_config`
 * (the key encrypted with ENCRYPTION_KEY, never returned), and this module is
 * the one place OSCAR calls the simulator: through urlPolicy.js, with
 * `redirect: 'manual'`, 15 s, a 256 KB answer at most. The key is sent to
 * the address it was saved with and to no other (`keyRefusal()`), and is
 * masked in any text that could carry it back.
 *
 * Every call names the OSCAR administrator who asked (`X-Admin-Actor`), which
 * the simulator keeps in its audit.
 */

const { get, run, encrypt, decrypt } = require('../db/db');
const { usableUrlRefusal } = require('../utils/urlPolicy');
const { readBody } = require('../utils/boundedBody');

const URL_KEY = 'SIMULATOR_ADMIN_URL';
const KEY_KEY = 'SIMULATOR_ADMIN_KEY_ENC';
// The address the stored key was saved with: it goes there and nowhere else.
const KEY_URL_KEY = 'SIMULATOR_ADMIN_KEY_URL';
// An address and key being tried, before they are saved. Every call reads its
// address and key from server_config, the ones being tried included.
const PENDING_URL_KEY = 'SIMULATOR_ADMIN_PENDING_URL';
const PENDING_KEY_KEY = 'SIMULATOR_ADMIN_PENDING_KEY_ENC';
const ALL_KEYS = [URL_KEY, KEY_KEY, KEY_URL_KEY, PENDING_URL_KEY, PENDING_KEY_KEY];
const TIMEOUT_MS = 15000;
const MAX_ANSWER_BYTES = 256 * 1024;
const MIN_KEY = 32;
const MAX_KEY = 512;
// The simulator's administration API is at its address, then this segment.
const ADMINISTRATION_SEGMENT = 'admin';
const DEFAULT_PORTS = { 'https:': '443', 'http:': '80' };

class SimulatorError extends Error {
  constructor(status, detail) {
    super(detail);
    this.status = status;
    this.detail = detail;
  }
}

const configValue = (key) => get('SELECT value FROM server_config WHERE key = ?', [key])?.value || '';

function setConfig(key, value, by) {
  run(
    `INSERT INTO server_config (key, value, updated_at, updated_by)
     VALUES (?, ?, datetime('now'), ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
    [key, value, by]
  );
}

/** The simulator's address as stored: no trailing slash, no query, no fragment. */
function normaliseUrl(raw) {
  if (typeof raw !== 'string' || raw.trim() === '' || raw.length > 300) return null;
  let url;
  try { url = new URL(raw.trim()); } catch { return null; }
  if (url.username || url.password || url.search || url.hash) return null;
  let path = url.pathname;
  while (path.endsWith('/')) path = path.slice(0, -1);
  return `${url.origin}${path}`;
}

// An address as host, port and path segments, or null. The port is the one
// used (the scheme's own when none is written); a segment is read once
// decoded, in lower case, and "." and ".." are followed.
function addressParts(raw) {
  if (typeof raw !== 'string') return null;
  let url;
  try { url = new URL(raw.trim()); } catch { return null; }
  let host = url.hostname.toLowerCase();
  if (host.endsWith('.')) host = host.slice(0, -1);
  if (!host) return null;
  let path = url.pathname;
  try { path = decodeURIComponent(path); } catch { /* kept as written */ }
  const segments = [];
  for (const segment of path.toLowerCase().split(/[/\\]/)) {
    if (segment === '..') segments.pop();
    else if (segment !== '' && segment !== '.') segments.push(segment);
  }
  return { host, port: url.port || DEFAULT_PORTS[url.protocol] || '', segments };
}

/**
 * Whether `address` is the administration path of the simulator at
 * `simulatorUrl`, or under it: same host, same port, and a path that starts
 * with the simulator's own path, then `admin`. Pure.
 */
function isAdministrationPathOf(simulatorUrl, address) {
  const simulator = addressParts(simulatorUrl);
  const asked = addressParts(address);
  if (!simulator || !asked) return false;
  if (asked.host !== simulator.host || asked.port !== simulator.port) return false;
  const reserved = [...simulator.segments, ADMINISTRATION_SEGMENT];
  return reserved.every((segment, i) => asked.segments[i] === segment);
}

/** Whether `address` is under the administration path of the simulator registered on this server. */
function isAdministrationAddress(address) {
  return isAdministrationPathOf(configValue(URL_KEY), address);
}

/**
 * Whether `address` is an address of the simulator at `simulatorUrl`, its
 * administration path left out: same host, same port, and a path that starts
 * with the simulator's own. A provider of the simulator is its address, then
 * the provider's name, so a company on one of its providers is. Pure.
 */
function isAddressOf(simulatorUrl, address) {
  const simulator = addressParts(simulatorUrl);
  const asked = addressParts(address);
  if (!simulator || !asked) return false;
  if (asked.host !== simulator.host || asked.port !== simulator.port) return false;
  if (!simulator.segments.every((segment, i) => asked.segments[i] === segment)) return false;
  return asked.segments[simulator.segments.length] !== ADMINISTRATION_SEGMENT;
}

/**
 * Whether `address` is an address of the simulator registered on this server
 * (#1827). The registered address is read at each call, as above: with none
 * registered, no address is.
 */
function isSimulatorAddress(address) {
  return isAddressOf(configValue(URL_KEY), address);
}

/**
 * The administration path of the registered simulator is called by this
 * module alone: it is no company's OSDM endpoint and no tester's token URL.
 * The refusal of `address` as a `label`, as a sentence, or null. The
 * simulator's providers (its address, then a provider's name) are not refused.
 */
function administrationRefusal(address, label) {
  if (!isAdministrationAddress(address)) return null;
  return `The ${label} is under the administration address of the OSDM simulator registered on this server, which is not an address of one of its providers. Enter the simulator's address followed by the provider's name.`;
}

/** What the page may know of the set-up: the address, and whether a key is saved. */
function configView() {
  const url = configValue(URL_KEY);
  return { url: url || null, keySet: Boolean(configValue(KEY_KEY)) && configValue(KEY_URL_KEY) === url };
}

function storedKey(column = KEY_KEY) {
  const enc = configValue(column);
  if (!enc) return null;
  try { return decrypt(enc); } catch { return null; }
}

/** Why the stored key may not go to `url`, or null. */
function keyRefusal(url) {
  return configValue(KEY_URL_KEY) === url ? null : 'The saved key belongs to another address: enter the key again.';
}

const mask = (text, key) => (key ? String(text).split(key).join('<key>') : String(text));

// The answer, read up to the cap; the rest is not downloaded.
async function readAnswer(res) {
  try {
    return await readBody(res, MAX_ANSWER_BYTES);
  } catch (err) {
    if (err?.code === 'ANSWER_TOO_LARGE') throw new SimulatorError(502, 'The simulator answered with more than 256 KB.');
    throw err;
  }
}

function failureText(err) {
  if (err?.name === 'AbortError') return `The simulator did not answer within ${TIMEOUT_MS / 1000} s.`;
  const code = err?.cause?.code;
  if (typeof code === 'string' && /^[A-Z_]{2,40}$/.test(code)) return `The simulator could not be reached (${code}).`;
  return 'The simulator could not be reached.';
}

// The simulator's own words in a Problem: its detail, else its title.
function saidIn(body) {
  if (typeof body?.detail === 'string') return body.detail;
  if (typeof body?.title === 'string') return body.title;
  return '';
}

// What a refusal of the simulator means for the administrator.
function refusalText(status, body) {
  if (status === 401) return 'The simulator refused the key: the key saved in OSCAR is not the one whose SHA-256 the simulator holds.';
  if (status === 404 && body?.code === 'NOT_FOUND') return 'The simulator has no administration API at this address: check the address, its data folder and its key (SIM_ADMIN_KEY_SHA256).';
  if (status === 429) return 'The simulator has refused 10 wrong keys from this server and refuses a wrong key for 15 minutes: check the key saved in OSCAR. A simulator before 0.83.0 refuses the right key too for that time.';
  const said = saidIn(body);
  return said ? `The simulator answered ${status}: ${said.slice(0, 300)}` : `The simulator answered ${status}.`;
}

// The address and key a call uses: the saved ones, or (`pending`) the ones being tried.
function target(pending) {
  if (pending) return { url: configValue(PENDING_URL_KEY), secret: storedKey(PENDING_KEY_KEY) };
  const url = configValue(URL_KEY);
  if (!url) throw new SimulatorError(409, 'No simulator is set up yet: enter its address and key first.');
  const refused = keyRefusal(url);
  if (refused) throw new SimulatorError(409, refused);
  const secret = storedKey();
  if (!secret) throw new SimulatorError(409, 'No key is saved for the simulator: enter it first.');
  return { url, secret };
}

// One request: the status and the text of the answer, read up to the cap.
async function send(address, { method, body, actor, secret }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(address, {
      method,
      headers: {
        // The public /healthz is read without the key (#1010).
        ...(secret ? { Authorization: `Bearer ${secret}`, 'X-Admin-Actor': actor } : {}),
        Accept: 'application/json',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'manual',
      signal: controller.signal,
    });
    return { status: res.status, text: await readAnswer(res) };
  } catch (err) {
    if (err instanceof SimulatorError) throw err;
    throw new SimulatorError(502, failureText(err));
  } finally {
    clearTimeout(timer);
  }
}

// The answer's body, or the SimulatorError it means.
function judge({ status, text }, secret) {
  let parsed;
  try { parsed = text ? JSON.parse(mask(text, secret)) : undefined; } catch { parsed = undefined; }
  if (status >= 300 && status < 400) throw new SimulatorError(502, 'The simulator answered with a redirect, which OSCAR does not follow.');
  if (status < 200 || status >= 300) {
    const passed = [400, 404, 409].includes(status) && parsed?.code !== 'NOT_FOUND';
    throw new SimulatorError(passed ? status : 502, mask(refusalText(status, parsed), secret));
  }
  if (parsed === null || typeof parsed !== 'object') throw new SimulatorError(502, 'The simulator answered with something that is not JSON.');
  return parsed;
}

/**
 * One call to the simulator's administration API. Returns { status, body }
 * for a 2xx answer, or throws a SimulatorError whose status is the one OSCAR
 * answers with (the simulator's own 4xx, else 502).
 */
async function call({ method, path, body, actor, pending = false }) {
  const { url, secret } = target(pending);
  const address = `${url}/${ADMINISTRATION_SEGMENT}/api/${path}`;
  const refusal = await usableUrlRefusal(address, 'simulator address');
  if (refusal) throw new SimulatorError(422, refusal);
  const answer = await send(address, { method, body, actor, secret });
  return { status: answer.status, body: judge(answer, secret) };
}

/**
 * The simulator's public `GET /healthz` at the saved address (#1010): its
 * version. The key is not sent: /healthz needs none. Returns the body, or
 * throws a SimulatorError.
 */
async function health() {
  const url = configValue(URL_KEY);
  if (!url) throw new SimulatorError(409, 'No simulator is set up yet: enter its address and key first.');
  const address = `${url}/healthz`;
  const refusal = await usableUrlRefusal(address, 'simulator address');
  if (refusal) throw new SimulatorError(422, refusal);
  return judge(await send(address, { method: 'GET', secret: null }), null);
}

/**
 * Save the simulator's address and key, after trying them: the list of
 * accounts must answer. No key = keep the saved one, for the same address only.
 */
async function saveConfig({ url: rawUrl, key: rawKey }, actor) {
  const url = normaliseUrl(rawUrl);
  if (!url) throw new SimulatorError(400, 'The address must be a plain URL, without user, query or fragment.');
  let key;
  if (rawKey === undefined || rawKey === null || rawKey === '') {
    const refused = keyRefusal(url);
    if (refused) throw new SimulatorError(400, refused);
    key = storedKey();
    if (!key) throw new SimulatorError(400, 'Enter the simulator\'s administration key.');
  } else {
    key = String(rawKey).trim();
    if (key.length < MIN_KEY || key.length > MAX_KEY || /\s/.test(key)) {
      throw new SimulatorError(400, `The key is ${MIN_KEY} to ${MAX_KEY} characters, without spaces.`);
    }
  }
  setConfig(PENDING_URL_KEY, url, actor);
  setConfig(PENDING_KEY_KEY, encrypt(key), actor);
  try {
    await call({ method: 'GET', path: 'accounts', actor, pending: true });
  } catch (err) {
    if (err instanceof SimulatorError) throw new SimulatorError(422, `Not saved: ${err.detail}`);
    throw err;
  } finally {
    run('DELETE FROM server_config WHERE key IN (?, ?)', [PENDING_URL_KEY, PENDING_KEY_KEY]);
  }
  setConfig(URL_KEY, url, actor);
  setConfig(KEY_KEY, encrypt(key), actor);
  setConfig(KEY_URL_KEY, url, actor);
  return configView();
}

function removeConfig() {
  run(`DELETE FROM server_config WHERE key IN (${ALL_KEYS.map(() => '?').join(', ')})`, ALL_KEYS);
}

module.exports = {
  call, health, saveConfig, removeConfig, configView, normaliseUrl, SimulatorError, URL_KEY, KEY_KEY, KEY_URL_KEY,
  isAdministrationPathOf, isAdministrationAddress, administrationRefusal, isAddressOf, isSimulatorAddress,
};
