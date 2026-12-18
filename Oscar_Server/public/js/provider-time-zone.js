// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

// ── The time zone in which a provider counts its days (#1625) ──────────────
// A provider sells "up to N days ahead" and refuses "the past" on its own
// calendar. The collection counted "today" on the UTC calendar, so around
// the provider's midnight the date scenarios asked for a day too early (east
// of UTC) or too late (west of it). The Test Framework may name the zone,
// `timeZone`: an IANA name (Europe/Prague, America/New_York, UTC, Etc/GMT-2),
// so summer time follows by itself. Absent = UTC, as before (maintainer,
// 2026-12-17): nothing changes until a Test Manager declares one.
//
// One implementation for the Test Framework editor, the three framework
// writers and the runner, which hands a run the zone as `providerTimeZone`.
// The collection's library-bruno/providerDay.js reads it; a test holds the
// two rules alike.
//
// Loaded by scenarios.html before scenarios.js (browser global
// OscarProviderTimeZone) and required by the server and the tests.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.OscarProviderTimeZone = api;
}(globalThis, function () {
  'use strict';

  // IANA names only: letters, digits and / _ + -, never an offset such as
  // "+02:00" (no summer time) nor anything a template could read.
  const ZONE_PATTERN = /^[A-Za-z0-9/_+-]{1,64}$/;

  /** The zone's canonical IANA name, or null when it is not one. */
  function canonicalZone(value) {
    if (typeof value !== 'string' || !ZONE_PATTERN.test(value)) return null;
    try {
      return new Intl.DateTimeFormat('en-US', { timeZone: value }).resolvedOptions().timeZone || null;
    } catch {
      return null;
    }
  }

  /** Why `timeZone` cannot be stored in a Test Framework, or null. */
  function timeZoneProblem(value) {
    if (value === undefined) return null;
    if (typeof value !== 'string' || !ZONE_PATTERN.test(value) || canonicalZone(value) === null) {
      return `timeZone ${JSON.stringify(value).slice(0, 40)} is not a time zone: an IANA name such as Europe/Prague, America/New_York or UTC.`;
    }
    return null;
  }

  /** The zone a run is handed, or null (the collection then counts in UTC). */
  function runZoneOf(framework) {
    const value = framework && typeof framework === 'object' ? framework.timeZone : undefined;
    return typeof value === 'string' && timeZoneProblem(value) === null ? value : null;
  }

  // ── The editor's list ─────────────────────────────────────────────────────
  // A Test Manager chooses the zone in a list, not by typing its IANA name:
  // the zones the browser knows (Intl.supportedValuesOf), grouped by area,
  // each named by its city and shown with its offset at `now`, UTC first.

  /** "UTC+01:00": the zone's offset at `now`, or '' when it cannot be read. */
  function offsetText(zone, now) {
    // Only a name with the shape of a zone is read, as everywhere in this module.
    if (typeof zone !== 'string' || !ZONE_PATTERN.test(zone)) return '';
    try {
      const part = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' })
        .formatToParts(now).find((p) => p.type === 'timeZoneName');
      const value = part ? part.value : '';
      if (value === 'GMT') return 'UTC+00:00';
      return value.startsWith('GMT') ? `UTC${value.slice(3)}` : '';
    } catch {
      return '';
    }
  }

  /**
   * [{ area, zones: [{ name, city, offset }] }], UTC first, then the areas in
   * the order of their names. Empty when the browser cannot list its zones:
   * the editor then keeps a text field.
   */
  function zoneChoices(now = new Date()) {
    const listed = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
    if (listed.length === 0) return [];
    const groups = new Map([['UTC', [{ name: 'UTC', city: 'UTC', offset: 'UTC+00:00' }]]]);
    for (const name of [...listed].sort((a, b) => a.localeCompare(b))) {
      if (!ZONE_PATTERN.test(name) || name === 'UTC') continue;
      const cut = name.indexOf('/');
      const area = cut > 0 ? name.slice(0, cut) : 'Other';
      const city = (cut > 0 ? name.slice(cut + 1) : name).replaceAll('/', ' / ').replaceAll('_', ' ');
      if (!groups.has(area)) groups.set(area, []);
      groups.get(area).push({ name, city, offset: offsetText(name, now) });
    }
    return [...groups].map(([area, zones]) => ({ area, zones }));
  }

  return { ZONE_PATTERN, canonicalZone, timeZoneProblem, runZoneOf, offsetText, zoneChoices };
}));
