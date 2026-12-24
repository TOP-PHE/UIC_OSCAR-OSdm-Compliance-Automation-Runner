// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

// check-image.js — the rule of the weekly image scan (#1453) and what is
// accepted of it (#1693). No dependency.
//
//   node check-image.js image <reference> <trivy.json>
//       one image's Trivy report (`--format json`) against the rule: OSCAR's
//       own images fail on HIGH and CRITICAL, a third-party image on
//       CRITICAL (maintainer, 2026-11-25).
//   node check-image.js listed <images.txt>
//       every accepted entry names an image the scan reads (one reference
//       per line, as images.js lists them).
//
// accepted.json, beside this file, holds what is accepted: a finding of a
// THIRD-PARTY image that no published version of the image fixes. An entry
// names the image (its name, without tag or digest), the advisory, the
// package, a reason and the day the acceptance ends, six months ahead at
// most. The list stays true by itself:
//   - an entry that matches no finding of its image fails the scan (the
//     image was fixed or its pin moved: remove the entry);
//   - past its day an entry accepts nothing: the finding fails again, and
//     whoever reads it looks for a fixed version before giving a new day;
//   - an entry never names one of OSCAR's own images: those are fixed by a
//     release.
// Exit 0 when nothing is to look at, 1 otherwise, 2 for a wrong call.

const fs = require('node:fs');
const path = require('node:path');

const OWN = 'ghcr.io/top-phe/';
const MAX_DAYS_AHEAD = 184;
const MIN_REASON = 40;
const KEYS = ['image', 'id', 'package', 'until', 'reason'];
const DAY_MS = 24 * 60 * 60 * 1000;

// "grafana/promtail:3.6.8@sha256:…" → "grafana/promtail". A registry's port
// is not a tag: only what follows the last slash is looked at.
function nameOf(reference) {
  const noDigest = String(reference).split('@')[0];
  const slash = noDigest.lastIndexOf('/');
  const last = noDigest.slice(slash + 1).split(':')[0];
  return noDigest.slice(0, slash + 1) + last;
}

const isOwn = (reference) => String(reference).startsWith(OWN);

// The severities the rule counts for an image.
function severitiesFor(reference) {
  return isOwn(reference) ? ['CRITICAL', 'HIGH'] : ['CRITICAL'];
}

// A day written YYYY-MM-DD, as a UTC instant; null for anything else.
function dayOf(text) {
  if (typeof text !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const ms = Date.parse(`${text}T00:00:00Z`);
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== text) return null;
  return ms;
}

const todayOf = (now) => new Date(now).toISOString().slice(0, 10);

// The list's entries; none when the file holds no list.
const entriesOf = (accepted) => (Array.isArray(accepted?.images) ? accepted.images : []);

function entryProblems(entry, where, today) {
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return [`${where} is not an object`];
  const out = [];
  for (const key of Object.keys(entry)) if (!KEYS.includes(key)) out.push(`${where} has a key the list does not know: ${key}`);
  for (const key of KEYS) if (typeof entry[key] !== 'string' || !entry[key].trim()) out.push(`${where} has no ${key}`);
  if (out.length) return out;
  if (entry.image !== nameOf(entry.image) || /\s/.test(entry.image)) out.push(`${where} names its image with a tag or a digest: give the name alone`);
  if (isOwn(entry.image)) out.push(`${where} names one of OSCAR's own images: those are fixed by a release, never accepted`);
  if (!/^(CVE-\d{4}-\d{4,}|GHSA(-[0-9a-z]{4}){3})$/.test(entry.id)) out.push(`${where} names no advisory (CVE-… or GHSA-…)`);
  if (entry.reason.trim().length < MIN_REASON) out.push(`${where} gives no reason (a sentence, ${MIN_REASON} characters at least)`);
  const until = dayOf(entry.until);
  if (until === null) out.push(`${where} ends on no day (until: YYYY-MM-DD)`);
  else if (until - dayOf(today) > MAX_DAYS_AHEAD * DAY_MS) out.push(`${where} ends more than ${MAX_DAYS_AHEAD} days ahead (${entry.until})`);
  return out;
}

// What is wrong with the list itself, whatever is scanned.
function listProblems(accepted, now = Date.now()) {
  const entries = accepted?.images;
  if (!Array.isArray(entries)) return ['accepted.json has no "images" list'];
  const today = todayOf(now);
  const out = [];
  const seen = new Set();
  entries.forEach((entry, i) => {
    const where = `accepted.json, entry ${i + 1}`;
    const problems = entryProblems(entry, where, today);
    out.push(...problems);
    if (problems.length) return;
    const key = `${entry.image} ${entry.id} ${entry.package}`;
    if (seen.has(key)) out.push(`${where} repeats an earlier entry (${key})`);
    seen.add(key);
  });
  return out;
}

// The findings the rule counts in a Trivy JSON report, each (advisory,
// package) once.
function findingsOf(report, reference) {
  const counted = severitiesFor(reference);
  const byKey = new Map();
  for (const result of Array.isArray(report?.Results) ? report.Results : []) {
    for (const v of Array.isArray(result?.Vulnerabilities) ? result.Vulnerabilities : []) {
      if (!counted.includes(v?.Severity)) continue;
      const key = `${v.VulnerabilityID} ${v.PkgName}`;
      const known = byKey.get(key);
      if (known) known.times += 1;
      else {
        byKey.set(key, {
          id: String(v.VulnerabilityID), package: String(v.PkgName), severity: v.Severity,
          installed: String(v.InstalledVersion || '?'), fixed: String(v.FixedVersion || '-'),
          target: String(result.Target || '?'), times: 1,
        });
      }
    }
  }
  return [...byKey.values()];
}

// One image's report against the rule and the list.
function check(reference, report, accepted, now = Date.now()) {
  const today = todayOf(now);
  const mine = entriesOf(accepted).filter((e) => e && e.image === nameOf(reference));
  const used = new Set();
  const rows = [];
  const problems = [];
  for (const f of findingsOf(report, reference)) {
    const entry = isOwn(reference) ? undefined : mine.find((e) => e.id === f.id && e.package === f.package);
    if (entry) used.add(entry);
    let state = 'new';
    if (entry) state = entry.until < today ? 'ended' : 'accepted';
    rows.push({ ...f, state, until: entry?.until, reason: entry?.reason });
    if (state === 'new') problems.push(`${f.severity} ${f.id} in ${f.package} ${f.installed} (fixed in ${f.fixed}) is not accepted`);
    if (state === 'ended') problems.push(`${f.severity} ${f.id} in ${f.package} ${f.installed}: its acceptance ended on ${entry.until}. Look for a version of the image that fixes it before giving a new day`);
  }
  for (const entry of mine) {
    if (!used.has(entry)) problems.push(`accepted.json accepts ${entry.id} in ${entry.package} for ${entry.image}, and this image no longer has it: remove the entry`);
  }
  return { rows, problems };
}

// Every accepted entry names an image among those scanned.
function notScanned(accepted, references) {
  const names = new Set(references.map(nameOf));
  return entriesOf(accepted)
    .filter((e) => e && typeof e.image === 'string' && !names.has(e.image))
    .map((e) => `accepted.json accepts ${e.id} for ${e.image}, an image the scan does not read: remove the entry`);
}

function readAccepted(file = path.join(__dirname, 'accepted.json')) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function main(argv, options = {}) {
  const say = options.say || ((line) => console.log(line));
  const now = options.now ?? Date.now();
  const [command, a, b] = argv;
  const usage = () => {
    console.error('usage: check-image.js image <reference> <trivy.json> | listed <images.txt>');
    return 2;
  };
  if (command === 'image' && argv.length === 3) {
    const accepted = options.accepted || readAccepted();
    // No report is no scan: the image is not passed for it.
    if (!fs.existsSync(b)) {
      say(`::error::${a}: no Trivy report (${path.basename(b)}): the image was not scanned`);
      return 1;
    }
    const result = check(a, JSON.parse(fs.readFileSync(b, 'utf8')), accepted, now);
    const problems = [...listProblems(accepted, now), ...result.problems];
    for (const r of result.rows) {
      say(`${r.state.padEnd(8)} ${r.severity.padEnd(8)} ${r.id}  ${r.package} ${r.installed} -> ${r.fixed}  [${r.target}${r.times > 1 ? ` x${r.times}` : ''}]`);
      if (r.reason) say(`         accepted until ${r.until}: ${r.reason}`);
    }
    for (const p of problems) say(`::error::${a}: ${p}`);
    say(`${a}: ${result.rows.length} counted by the rule (${severitiesFor(a).join(', ')}), ${problems.length} to look at`);
    return problems.length ? 1 : 0;
  }
  if (command === 'listed' && argv.length === 2) {
    const accepted = options.accepted || readAccepted();
    const references = fs.readFileSync(a, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const problems = [...listProblems(accepted, now), ...notScanned(accepted, references)];
    for (const e of entriesOf(accepted)) say(`accepted until ${e.until}: ${e.id} in ${e.package}, image ${e.image}`);
    for (const p of problems) say(`::error::${p}`);
    say(`accepted.json: ${entriesOf(accepted).length} accepted, ${problems.length} to look at`);
    return problems.length ? 1 : 0;
  }
  return usage();
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = {
  nameOf, isOwn, severitiesFor, dayOf, listProblems, findingsOf, check, notScanned, readAccepted, main,
  MAX_DAYS_AHEAD, MIN_REASON,
};
