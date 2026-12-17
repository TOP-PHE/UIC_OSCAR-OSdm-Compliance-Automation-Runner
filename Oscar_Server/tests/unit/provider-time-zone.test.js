// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * provider-time-zone.test.js — #1625: the time zone in which a provider
 * counts its days. The server's rule (public/js/provider-time-zone.js, shared
 * with the page) and the collection's (library-bruno/providerDay.js) are held
 * alike, and "today" is the provider's on either side of its midnight.
 */

const path = require('node:path');
const fs = require('node:fs');

const TZ = require('../../public/js/provider-time-zone.js');
const LIB = path.resolve(__dirname, '../../../Bruno_Collection/library-bruno');
const Day = require(path.join(LIB, 'providerDay.js'));

const SAMPLES = ['UTC', 'Etc/UTC', 'Etc/GMT-2', 'Etc/GMT+5', 'Europe/Prague', 'europe/prague', 'America/New_York',
  'Pacific/Kiritimati', 'Pacific/Pago_Pago', 'Asia/Kolkata', 'EST5EDT', '+02:00', 'GMT+2', 'UTC+2', 'Mars/Olympus',
  '', ' ', 'Europe/Prague ', 'Europe/Prague{{x}}', '{{access_token}}', 'Europe/../Paris', 'A'.repeat(65), null, 2, {}];

describe('the server\'s rule', () => {
  test('an IANA name passes; an offset, an unknown name, a template or another type does not', () => {
    for (const ok of ['UTC', 'Europe/Prague', 'America/New_York', 'Pacific/Kiritimati', 'Etc/GMT-2']) {
      expect(TZ.timeZoneProblem(ok)).toBeNull();
    }
    for (const wrong of ['+02:00', 'GMT+2', 'Mars/Olympus', '', 'Europe/Prague{{x}}', 'A'.repeat(65), null, 2, {}]) {
      expect(TZ.timeZoneProblem(wrong)).toMatch(/is not a time zone: an IANA name/);
    }
    expect(TZ.timeZoneProblem(undefined)).toBeNull();
  });

  test('the refusal quotes at most 40 characters of what was given', () => {
    expect(TZ.timeZoneProblem(`Europe/${'x'.repeat(200)}`).length).toBeLessThan(140);
  });

  test('a run is handed a zone only when the framework declares a good one', () => {
    expect(TZ.runZoneOf({ timeZone: 'Europe/Prague' })).toBe('Europe/Prague');
    for (const fw of [{}, null, undefined, { timeZone: 'Mars/Olympus' }, { timeZone: 2 }, 'x']) {
      expect(TZ.runZoneOf(fw)).toBeNull();
    }
  });

  test('the page loads the rule before scenarios.js, and its editor uses it', () => {
    const html = fs.readFileSync(path.join(__dirname, '../../public/scenarios.html'), 'utf8');
    expect(html.indexOf('/js/provider-time-zone.js')).toBeGreaterThan(0);
    expect(html.indexOf('/js/provider-time-zone.js')).toBeLessThan(html.indexOf('/js/scenarios.js'));
    const page = fs.readFileSync(path.join(__dirname, '../../public/js/scenarios.js'), 'utf8');
    expect(page).toContain("'fw-time-zone': changeFwTimeZone,");
    expect(page).toContain('OscarProviderTimeZone.timeZoneProblem(value)');
  });

  test('the three framework writers check it', () => {
    for (const file of ['company-test-framework.js', 'company-checklist.js', 'company.js']) {
      const src = fs.readFileSync(path.join(__dirname, '../../src/api/routes', file), 'utf8');
      expect(src).toMatch(/\|\| timeZoneProblem\([\w.]+\.timeZone\);/);
    }
  });
});

describe('the collection\'s rule is the server\'s', () => {
  test('the same pattern', () => {
    expect(Day.ZONE_PATTERN.source).toBe(TZ.ZONE_PATTERN.source);
  });

  test('the same names are zones on both sides', () => {
    for (const value of SAMPLES) {
      expect([value, Day.knownZone(value) !== null]).toEqual([value, TZ.canonicalZone(value) !== null]);
    }
  });
});

describe('the provider\'s today', () => {
  const at = (iso) => new Date(iso);

  test('east of UTC: after the provider\'s midnight it is already the next day', () => {
    expect(Day.providerToday('Europe/Prague', at('2026-12-16T23:30:00Z'))).toEqual({ date: '2026-12-17', zone: 'Europe/Prague', unknown: false });
    // Summer time: UTC+2 from 22:00 UTC.
    expect(Day.providerToday('Europe/Prague', at('2026-07-15T22:30:00Z')).date).toBe('2026-07-16');
    expect(Day.providerToday('Europe/Prague', at('2026-07-15T21:30:00Z')).date).toBe('2026-07-15');
  });

  test('west of UTC: until the provider\'s midnight it is still the day before', () => {
    expect(Day.providerToday('America/New_York', at('2026-12-17T04:30:00Z')).date).toBe('2026-12-16');
    expect(Day.providerToday('America/New_York', at('2026-12-17T05:30:00Z')).date).toBe('2026-12-17');
  });

  test('the days summer time starts and ends keep their date', () => {
    expect(Day.providerToday('Europe/Prague', at('2026-03-29T00:30:00Z')).date).toBe('2026-03-29');
    expect(Day.providerToday('Europe/Prague', at('2026-10-24T22:30:00Z')).date).toBe('2026-10-25');
    expect(Day.providerToday('Europe/Prague', at('2026-10-25T22:30:00Z')).date).toBe('2026-10-25');
  });

  test('none given is UTC; a zone that is not one is UTC and said so', () => {
    expect(Day.providerToday(undefined, at('2026-12-16T23:30:00Z'))).toEqual({ date: '2026-12-16', zone: 'UTC', unknown: false });
    expect(Day.providerToday('  ', at('2026-12-16T23:30:00Z')).zone).toBe('UTC');
    expect(Day.providerToday('Mars/Olympus', at('2026-12-16T23:30:00Z'))).toEqual({ date: '2026-12-16', zone: 'UTC', unknown: true });
  });

  test('days are added on the calendar', () => {
    expect(Day.addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(Day.addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(Day.addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(Day.addDays('2026-03-28', 1)).toBe('2026-03-29');
    expect(Day.addDays('not a date', 1)).toBe('not a date');
  });
});

describe('a simulated provider\'s reference', () => {
  const { withProviderTimeZone } = require('../../src/utils/referenceConfiguration');

  test('declares the zone its sales horizon names, and nothing without one', () => {
    const fw = {};
    withProviderTimeZone(fw, { salesHorizon: { from: 'urn:uic:stn:0000094', days: 90, timeZone: 'Pacific/Kiritimati' } });
    expect(fw.timeZone).toBe('Pacific/Kiritimati');
    for (const profile of [{}, null, { salesHorizon: { from: 'x', days: 90 } }]) {
      const none = {};
      withProviderTimeZone(none, profile);
      expect(none).toEqual({});
    }
  });
});
