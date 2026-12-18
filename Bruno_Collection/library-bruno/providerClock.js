// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * providerClock.js — the provider's clock, measured at each answer (#1626).
 *
 * The expiry tests wait until the deadline the provider wrote, and a few
 * checks compare a time the provider wrote with "now". Both read the run's
 * own clock: a provider whose clock is behind it got the "expired" request
 * before its own deadline, and accepted it. No setting: the offset is
 * measured at each answer.
 *
 * - The answer's `Date` header, against the run's clock when the answer is
 *   read (the first line of every request's after-response, and every answer
 *   to a request a script sends). The header has whole seconds and is written
 *   before the answer arrives, so the measure is at or below the true offset:
 *   its error makes a wait longer, never shorter.
 * - The newest `createdOn` of a 2xx answer to a POST (the resources it just
 *   made), written by the system that writes the deadlines: the `Date` header
 *   may come from a gateway with a clock of its own.
 *
 * The offset used is the smaller of the two: again the side of waiting
 * longer. The run is told once, and again when the offset moves by more than
 * 5 s. On OSCAR (whose clock is kept by NTP) an offset beyond the clock
 * tolerance is a WARNING against the provider (maintainer, 2026-12-18); in a
 * standalone run the PC's own clock may be the one off, so it is said only.
 *
 * Never throws: a clock that cannot be read leaves the run as it was.
 */

const { CLOCK_TOLERANCE_MS } = require('./clockTolerance.js');

const REPORT_MOVE_MS = 5000;
const DATE_OFFSET = '__providerClockOffsetMs';
const DATE_SOURCE = '__providerClockSource';
const CREATED_OFFSET = '__providerCreatedOnOffsetMs';
const CREATED_SOURCE = '__providerCreatedOnSource';
const REPORTED = '__providerClockReportedMs';
// Where a POST answer holds what it just made.
const MADE = ['offers', 'refundOffers', 'exchangeOffers', 'fulfillments', 'bookings'];
const MAX_ITEMS = 200;

// ── Pure ────────────────────────────────────────────────────────────────────

/** The value of a header named `name` (any case), or ''. */
function headerOf(headers, name) {
  if (!headers || typeof headers !== 'object') return '';
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name);
  const value = key === undefined ? '' : headers[key];
  return Array.isArray(value) ? String(value[0] ?? '') : String(value ?? '');
}

/** Milliseconds a time written by the provider is ahead of `atMs` (negative: behind), or null. */
function offsetOf(written, atMs) {
  if (typeof written !== 'string' || written.trim() === '') return null;
  const ms = Date.parse(written);
  return Number.isFinite(ms) && Number.isFinite(atMs) ? ms - atMs : null;
}

/** The newest createdOn among what a POST answer made, in ms, or null. */
function newestCreatedOn(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const found = [body.createdOn, body.booking?.createdOn, body.refundOffer?.createdOn, body.exchangeOffer?.createdOn];
  for (const key of MADE) {
    const list = Array.isArray(body[key]) ? body[key].slice(0, MAX_ITEMS) : [];
    for (const item of list) found.push(item?.createdOn);
  }
  const times = found.map((t) => (typeof t === 'string' ? Date.parse(t) : Number.NaN)).filter(Number.isFinite);
  return times.length > 0 ? Math.max(...times) : null;
}

// A Date header is in whole seconds and written before the answer travels: a
// reading within 2 s of the run's clock is a clock in step.
const IN_STEP_MS = 2000;

/** "92 s", "1 min", "1 min 32 s" for a number of seconds. */
function amountWords(seconds) {
  if (seconds < 60) return `${seconds} s`;
  const minutes = `${Math.floor(seconds / 60)} min`;
  const rest = seconds % 60;
  return rest === 0 ? minutes : `${minutes} ${rest} s`;
}

/** "92 s behind", "3 min 5 s ahead of", "in step with" the run's clock. */
function offsetWords(offsetMs) {
  if (Math.abs(offsetMs) < IN_STEP_MS) return 'in step with';
  const amount = amountWords(Math.round(Math.abs(offsetMs) / 1000));
  return offsetMs < 0 ? `${amount} behind` : `${amount} ahead of`;
}

/**
 * The offset to use from the two readings: the smaller when both are known,
 * else the one known, else none.
 */
function chosenOffset(dateMs, createdMs) {
  const date = Number.isFinite(dateMs) ? dateMs : null;
  const created = Number.isFinite(createdMs) ? createdMs : null;
  if (date !== null && created !== null) {
    return date <= created ? { offsetMs: date, from: 'Date header' } : { offsetMs: created, from: 'createdOn' };
  }
  if (date !== null) return { offsetMs: date, from: 'Date header' };
  if (created !== null) return { offsetMs: created, from: 'createdOn' };
  return { offsetMs: null, from: '' };
}

/** The line that tells the run the provider's clock, and its level. */
function clockLine(offsetMs, source, onOscar) {
  const beyond = Math.abs(offsetMs) > CLOCK_TOLERANCE_MS;
  const words = offsetWords(offsetMs);
  const clock = onOscar ? "OSCAR's clock" : "the run's clock";
  if (beyond && onOscar) {
    return `[WARNING] 🕒 Provider's clock: ${words} OSCAR's clock, which is kept by NTP (Date header of ${source}): more than the ${CLOCK_TOLERANCE_MS / 1000} s OSCAR allows. The times the provider writes (createdOn, deadlines) are off by as much.`;
  }
  const own = beyond ? ' The run\'s own clock may be the one off.' : '';
  return `[INFO] 🕒 Provider's clock: ${words} ${clock} (Date header of ${source}).${own}`;
}

// ── In the run ──────────────────────────────────────────────────────────────

function envMs(name) {
  try {
    const raw = bru.getEnvVar(name);
    if (raw === undefined || raw === null || raw === '') return null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

function logLine(line) {
  try {
    const { validationLogger } = require('./displays.js');
    validationLogger(line);
  } catch {
    try { console.log(line); } catch { /* nothing to write to */ }
  }
}

function reportIfMoved(offsetMs, source) {
  const last = envMs(REPORTED);
  if (last !== null && Math.abs(offsetMs - last) <= REPORT_MOVE_MS) return;
  bru.setEnvVar(REPORTED, String(offsetMs));
  let onOscar = false;
  try { onOscar = Boolean(bru.getEnvVar('__runId')); } catch { onOscar = false; }
  logLine(clockLine(offsetMs, source, onOscar));
}

function stepName(req) {
  try {
    const name = req && typeof req.getName === 'function' ? req.getName() : '';
    return String(name || 'a request').replace(/[\r\n]/g, ' ').slice(0, 120);
  } catch {
    return 'a request';
  }
}

/**
 * Reads the clock of a request's answer: its Date header, and for a 2xx answer
 * to a POST the newest createdOn it made. `nowMs` is the run's clock when the
 * answer is read.
 */
function noteAnswerClock(res, req, nowMs = Date.now()) {
  try {
    if (!res) return;
    const headers = typeof res.getHeaders === 'function' ? res.getHeaders() : res.headers;
    const source = stepName(req);
    const dateOffset = offsetOf(headerOf(headers, 'date'), nowMs);
    if (dateOffset !== null) {
      bru.setEnvVar(DATE_OFFSET, String(dateOffset));
      bru.setEnvVar(DATE_SOURCE, source);
      reportIfMoved(dateOffset, source);
    }
    const method = req && typeof req.getMethod === 'function' ? String(req.getMethod()).toUpperCase() : '';
    const status = Number(typeof res.getStatus === 'function' ? res.getStatus() : res.status) || 0;
    if (method !== 'POST' || status < 200 || status > 299) return;
    const created = newestCreatedOn(typeof res.getBody === 'function' ? res.getBody() : res.body);
    if (created === null) return;
    bru.setEnvVar(CREATED_OFFSET, String(created - nowMs));
    bru.setEnvVar(CREATED_SOURCE, source);
  } catch { /* the clock is not read; the run goes on as it was */ }
}

/** The same for an answer to a request a script sends ({ status, headers, data }). */
function noteScriptAnswerClock(r, label, nowMs = Date.now()) {
  try {
    if (!r) return;
    const dateOffset = offsetOf(headerOf(r.headers, 'date'), nowMs);
    if (dateOffset === null) return;
    const source = `script request ${String(label || '').split('?')[0]}`.replace(/[\r\n]/g, ' ').slice(0, 120);
    bru.setEnvVar(DATE_OFFSET, String(dateOffset));
    bru.setEnvVar(DATE_SOURCE, source);
    reportIfMoved(dateOffset, source);
  } catch { /* the clock is not read */ }
}

/** The offset measured so far: { offsetMs (null when none), from, source }. */
function measuredOffset() {
  const chosen = chosenOffset(envMs(DATE_OFFSET), envMs(CREATED_OFFSET));
  if (chosen.offsetMs === null) return { offsetMs: null, from: '', source: '' };
  let source = '';
  try { source = String(bru.getEnvVar(chosen.from === 'createdOn' ? CREATED_SOURCE : DATE_SOURCE) || ''); } catch { source = ''; }
  return { ...chosen, source };
}

/** "Now" on the provider's clock, as far as it is known; the run's clock otherwise. */
function providerNowMs(nowMs = Date.now()) {
  const { offsetMs } = measuredOffset();
  return nowMs + (offsetMs ?? 0);
}

module.exports = {
  REPORT_MOVE_MS,
  headerOf,
  offsetOf,
  newestCreatedOn,
  offsetWords,
  chosenOffset,
  clockLine,
  noteAnswerClock,
  noteScriptAnswerClock,
  measuredOffset,
  providerNowMs,
};
