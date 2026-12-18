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

describe('the editor\'s list of zones', () => {
  const vm = require('node:vm');
  const WINTER = new Date('2026-01-15T12:00:00Z');
  const SUMMER = new Date('2026-07-15T12:00:00Z');
  const zonesAt = (now) => TZ.zoneChoices(now).flatMap((group) => group.zones);
  const zoneAt = (now, name) => zonesAt(now).find((zone) => zone.name === name);

  test('every zone the browser knows, grouped by area, UTC first, each one the server takes', () => {
    const groups = TZ.zoneChoices(WINTER);
    expect(groups[0]).toEqual({ area: 'UTC', zones: [{ name: 'UTC', city: 'UTC', offset: 'UTC+00:00' }] });
    const known = Intl.supportedValuesOf('timeZone');
    expect(zonesAt(WINTER).map((zone) => zone.name).sort()).toEqual([...new Set([...known, 'UTC'])].sort());
    for (const zone of zonesAt(WINTER)) expect([zone.name, TZ.timeZoneProblem(zone.name), zone.offset === '']).toEqual([zone.name, null, false]);
    const areas = groups.slice(1).map((group) => group.area);
    expect(areas).toEqual([...areas].sort((a, b) => a.localeCompare(b)));
    expect(areas).toEqual(expect.arrayContaining(['Africa', 'America', 'Asia', 'Europe', 'Pacific']));
  });

  test('a zone is named by its city and shown with its offset of the day', () => {
    expect(zoneAt(WINTER, 'Europe/Prague')).toEqual({ name: 'Europe/Prague', city: 'Prague', offset: 'UTC+01:00' });
    expect(zoneAt(SUMMER, 'Europe/Prague').offset).toBe('UTC+02:00');
    expect(zoneAt(WINTER, 'America/New_York')).toEqual({ name: 'America/New_York', city: 'New York', offset: 'UTC-05:00' });
    expect(zoneAt(WINTER, 'Pacific/Chatham').offset).toBe('UTC+13:45');
    const deeper = zonesAt(WINTER).find((zone) => zone.name.split('/').length === 3);
    expect(deeper.city).toBe(deeper.name.split('/').slice(1).join(' / ').replaceAll('_', ' '));
    expect(TZ.offsetText('Mars/Base', WINTER)).toBe('');
    expect(TZ.offsetText('+02:00', WINTER)).toBe('');
    expect(TZ.offsetText(undefined, WINTER)).toBe('');
  });

  test('a browser that cannot list its zones gets none: the editor keeps a text field', () => {
    const listed = Intl.supportedValuesOf;
    try {
      Intl.supportedValuesOf = undefined;
      expect(TZ.zoneChoices(WINTER)).toEqual([]);
    } finally {
      Intl.supportedValuesOf = listed;
    }
  });

  // The editor's own functions, lifted from scenarios.js (top-level, `}` at column 0).
  const editor = fs.readFileSync(path.join(__dirname, '../../public/js/scenarios.js'), 'utf8');
  function lift(name) {
    const lines = editor.split('\n');
    const start = lines.findIndex((line) => line.startsWith(`function ${name}(`));
    const end = lines.findIndex((line, i) => i > start && line === '}');
    return lines.slice(start, end + 1).join('\n');
  }
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  function drawn(fw, groups) {
    const context = { esc, fwZoneChoices: () => groups };
    vm.runInNewContext(['fwZoneOption', 'fwZoneGroup', 'fwTimeZoneHtml'].map(lift).join('\n'), context);
    return context.fwTimeZoneHtml(fw);
  }
  const selectedCount = (html) => html.split(' selected>').length - 1;
  const groups = TZ.zoneChoices(WINTER);

  test('not declared: the first choice, UTC', () => {
    const html = drawn({}, groups);
    expect(html.startsWith('<select id="fw-time-zone" data-action="fw-time-zone"')).toBe(true);
    expect(html).toContain('<option value="" selected>Not declared (UTC)</option>');
    expect(selectedCount(html)).toBe(1);
  });

  test('a zone declared is chosen, under its area, with its offset', () => {
    const html = drawn({ timeZone: 'Europe/Prague' }, groups);
    expect(html).toContain('<optgroup label="Europe">');
    expect(html).toContain('<option value="Europe/Prague" selected>Prague — UTC+01:00</option>');
    expect(html).toContain('<option value="">Not declared (UTC)</option>');
    expect(selectedCount(html)).toBe(1);
  });

  test('a zone saved that the list does not hold is kept as saved, never changed on display', () => {
    expect(groups.some((group) => group.zones.some((zone) => zone.name === 'Etc/GMT-3'))).toBe(false);
    const html = drawn({ timeZone: 'Etc/GMT-3' }, groups);
    expect(html).toContain('<option value="Etc/GMT-3" selected>Etc/GMT-3 (as saved)</option>');
    expect(selectedCount(html)).toBe(1);
  });

  test('a browser without the list: the text field, the saved value in it', () => {
    expect(drawn({ timeZone: 'Europe/Prague' }, [])).toBe('<input type="text" id="fw-time-zone" maxlength="64" placeholder="UTC" value="Europe/Prague" data-action="fw-time-zone" style="width:220px">');
  });

  test('what is drawn is escaped', () => {
    const html = drawn({ timeZone: '<b>"x"' }, [{ area: '<i>', zones: [{ name: 'A/<s>', city: '<s>', offset: 'UTC' }] }]);
    expect(html).not.toMatch(/<b>|<i>|<s>/);
  });
});
