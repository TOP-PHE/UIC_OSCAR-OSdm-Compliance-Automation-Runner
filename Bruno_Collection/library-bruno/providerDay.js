// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

// #1625: "today" on the provider's calendar. A provider sells up to N days
// ahead and refuses the past on its own calendar, in its own time zone. The
// collection counted on the UTC calendar (departureDaysFromToday) and on the
// calendar of the machine running Bruno (the default trip date), so around
// the provider's midnight a date scenario asked for a day too early or too
// late. The Test Framework may name the zone; OSCAR hands it to the run as
// `providerTimeZone`, a standalone run sets that variable in its environment.
// None = UTC, as before.
//
// Pure: the zone and the instant are given. The rule for a zone's name is
// the server's (Oscar_Server/public/js/provider-time-zone.js); a test holds
// the two alike.

const ZONE_PATTERN = /^[A-Za-z0-9/_+-]{1,64}$/;
const DAY_MS = 86400000;

/** The zone's name when it is one, else null. */
function knownZone(zone) {
  if (typeof zone !== 'string' || !ZONE_PATTERN.test(zone)) return null;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone }).format(0);
    return zone;
  } catch {
    return null;
  }
}

/**
 * The provider's today: { date: 'YYYY-MM-DD', zone, unknown }. A zone that is
 * not one gives UTC's date and `unknown: true`; none given, UTC.
 */
function providerToday(zone, now = new Date()) {
  const asked = typeof zone === 'string' ? zone.trim() : '';
  const used = asked === '' ? 'UTC' : knownZone(asked);
  const instant = new Date(now);
  if (used === null) return { date: instant.toISOString().slice(0, 10), zone: 'UTC', unknown: true };
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: used, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(instant);
  const part = (type) => parts.find((p) => p.type === type)?.value;
  return { date: `${part('year')}-${part('month')}-${part('day')}`, zone: used, unknown: false };
}

/** `isoDate` ('YYYY-MM-DD') plus `days` calendar days, as 'YYYY-MM-DD'. */
function addDays(isoDate, days) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoDate));
  if (!m) return isoDate;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) + days * DAY_MS;
  return new Date(ms).toISOString().slice(0, 10);
}

module.exports = { ZONE_PATTERN, knownZone, providerToday, addDays };
