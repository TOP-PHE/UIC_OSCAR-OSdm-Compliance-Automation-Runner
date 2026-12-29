// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * framework-rules.test.js — public/js/framework-rules.js (#1728): what a Test
 * Framework may declare, in one file for the server and for Test Config.
 *
 * Until #1728 Test Config kept its own copy of each list and of each function
 * that says whether a framework declares a value, held to the server's by a
 * test. Now both read this file. Held here:
 *   - the file is the same as a CommonJS module and as a browser global;
 *   - each server module exports the file's own objects, under the names it
 *     exported before;
 *   - scenarios.html loads the file before scenarios.js;
 *   - scenarios.js holds no list of its own: each table is the file's list
 *     with the page's texts, each function calls the file's;
 *   - the page's functions answer as the server's.
 * What each list holds and what each function answers is held by the tests
 * of the server modules (framework-gating, distribution-modes, direct-booking,
 * fare-declarations, trip-search-parameters, osdm-version,
 * mandatory-reservation, through-tickets), which run the same objects.
 */

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { pageConstant, pageTableTexts } = require('../helpers/page-constant');

const PUBLIC = path.resolve(__dirname, '../../public');
const FILE = path.join(PUBLIC, 'js/framework-rules.js');
const source = fs.readFileSync(FILE, 'utf8').replaceAll('\r\n', '\n');
const rules = require('../../public/js/framework-rules.js');
const { pageScript } = require('../helpers/page-source');
const page = pageScript('scenarios').replaceAll('\r\n', '\n');

// The server module that exports each name, as it did when it defined it.
const SERVER = {
  frameworkGating: ['RETURN_MODELS', 'PARTIAL_REFUND_SCOPES', 'TRIP_REQUEST_FORMS', 'NON_TRIP_REQUEST_FORMS', 'OFFER_REQUEST_FORMS', 'PLACE_SELECTION_FLOWS', 'OFFER_SEARCH_OPTIONS',
    'partialRefundScopeDeclared', 'offerRequestFormDeclared', 'offerSearchOptionDeclared', 'placeSelectionFlowDeclared', 'scenarioReturnModel', 'ARMED_WORDS', 'isArmedValue'],
  distributionModes: ['DISTRIBUTION_MODES', 'declaredDistributionModes'],
  directBooking: ['DIRECT_BOOKING_FORMS', 'declaredDirectBookingForms'],
  fareDeclarations: ['FARE_CLUSTERS', 'COMBINATION_MODELS', 'FARE_RESERVATIONS', 'FARE_SALES_FLOWS', 'MAX_FREE_UNDER_AGE'],
  tripSearchParameters: ['TRIP_SEARCH_PARAMETERS', 'tripSearchParameterDeclared'],
  osdmVersion: ['OSDM_VERSION'],
  mandatoryReservation: ['MANDATORY_FORMS'],
  throughTickets: ['THROUGH_TICKET_REGIMES', 'THROUGH_TICKET_CONDITIONS', 'THROUGH_TICKET_TAGS', 'declaredThroughTicketRegimes', 'sendsThroughTicketTags'],
};

// The page's tables made of a list of the file and of the page's texts: [table, list, texts per value].
const TABLES = [
  ['FW_PARTIAL_REFUND_SCOPES', 'PARTIAL_REFUND_SCOPES', 2],
  ['FW_DISTRIBUTION_MODES', 'DISTRIBUTION_MODES', 2],
  ['FW_DIRECT_BOOKING_FORMS', 'DIRECT_BOOKING_FORMS', 2],
  ['FW_THROUGH_TICKET_REGIMES', 'THROUGH_TICKET_REGIMES', 2],
  ['FW_OFFER_REQUEST_FORMS', 'OFFER_REQUEST_FORMS', 1],
  ['FW_TRIP_SEARCH_PARAMETERS', 'TRIP_SEARCH_PARAMETERS', 1],
  ['FW_PLACE_SELECTION_FLOWS', 'PLACE_SELECTION_FLOWS', 1],
  ['FW_MANDATORY_RESERVATION_FORMS', 'MANDATORY_FORMS', 1],
  ['RETURN_MODEL_OPTIONS', 'RETURN_MODELS', 1],
  ['FW_RETURN_MODELS', 'RETURN_MODELS', 1],
];

// The page's functions that call the file's: [page function, its parameters, the file's function].
const FUNCTIONS = [
  ['fwPartialScopeDeclared', 'fw, scope', 'partialRefundScopeDeclared'],
  ['fwDistributionModes', 'fw', 'declaredDistributionModes'],
  ['fwDirectBookingForms', 'fw', 'declaredDirectBookingForms'],
  ['fwThroughTicketRegimes', 'fw', 'declaredThroughTicketRegimes'],
  ['fwSendsThroughTicketTags', 'fw', 'sendsThroughTicketTags'],
  ['fwOfferRequestFormDeclared', 'fw, form', 'offerRequestFormDeclared'],
  ['fwOfferSearchOptionDeclared', 'fw, key, value', 'offerSearchOptionDeclared'],
  ['fwTripSearchParameterDeclared', 'fw, name', 'tripSearchParameterDeclared'],
  ['fwPlaceSelectionFlowDeclared', 'fw, flow', 'placeSelectionFlowDeclared'],
  ['scenarioReturnModel', 'sc', 'scenarioReturnModel'],
];

const liftPageFunction = (name, context) => {
  const lines = page.split('\n');
  const start = lines.findIndex((l) => l.startsWith(`function ${name}(`));
  const end = lines.findIndex((l, i) => i > start && l === '}');
  return vm.runInNewContext(`(${lines.slice(start, end + 1).join('\n')})`, context);
};

describe('the file itself', () => {
  test('it gives one frozen set of names, and every name is some server module\'s', () => {
    expect(Object.isFrozen(rules)).toBe(true);
    expect(Object.keys(rules).sort()).toEqual(Object.values(SERVER).flat().sort());
    expect(new Set(Object.values(SERVER).flat()).size).toBe(Object.keys(rules).length);
  });

  test('a page gets the same names and values under OscarFrameworkRules, a module sets no global', () => {
    expect(globalThis.OscarFrameworkRules).toBeUndefined();
    const browser = vm.runInNewContext(`${source}\nOscarFrameworkRules;`, {});
    expect(Object.keys(browser)).toEqual(Object.keys(rules));
    expect(Object.isFrozen(browser)).toBe(true);
    for (const name of Object.keys(rules)) {
      const here = rules[name];
      const there = browser[name];
      // A function is the same code read twice: its name and its parameters say it is there, the tests below what it answers.
      if (typeof here === 'function') expect([name, typeof there, there.name, there.length]).toEqual([name, 'function', here.name, here.length]);
      else if (here instanceof RegExp) expect([name, there.source, there.flags]).toEqual([name, here.source, here.flags]);
      else expect([name, JSON.stringify(there), Object.isFrozen(there)]).toEqual([name, JSON.stringify(here), Object.isFrozen(here)]);
    }
  });

  test('it reads nothing but what it is given: no page, no other module, no clock', () => {
    const code = source.split('\n').filter((line) => !line.trimStart().startsWith('//') && !line.trimStart().startsWith('*') && !line.trimStart().startsWith('/**')).join('\n');
    for (const word of ['require(', 'document', 'window', 'fetch(', 'localStorage', 'Date', 'Math.random', 'process.']) expect([word, code.includes(word)]).toEqual([word, false]);
    // The one place it writes: the page's global, when there is no module.
    expect(code.match(/\broot\.\w+ = /g)).toEqual(['root.OscarFrameworkRules = ']);
  });

  test('it is one wrapper called where it is written, in strict mode', () => {
    // As journey-planner.js is: the lint's limit of lines does not count such a function, and its
    // own functions cannot write to a frozen list without an error.
    expect(source).toMatch(/\n\(function \(root\) \{\n  'use strict';\n/);
    expect(source.trimEnd().endsWith('}(globalThis));')).toBe(true);
  });

  test('the lists the server froze are still frozen, and the pattern keeps no place between two readers', () => {
    for (const name of ['TRIP_REQUEST_FORMS', 'NON_TRIP_REQUEST_FORMS', 'OFFER_SEARCH_OPTIONS', 'DISTRIBUTION_MODES', 'DIRECT_BOOKING_FORMS', 'FARE_CLUSTERS', 'COMBINATION_MODELS',
      'FARE_RESERVATIONS', 'FARE_SALES_FLOWS', 'TRIP_SEARCH_PARAMETERS', 'MANDATORY_FORMS',
      'THROUGH_TICKET_REGIMES', 'THROUGH_TICKET_CONDITIONS', 'THROUGH_TICKET_TAGS']) {
      expect([name, Object.isFrozen(rules[name])]).toEqual([name, true]);
    }
    expect(rules.OSDM_VERSION.flags).toBe('');
    expect(rules.MAX_FREE_UNDER_AGE).toBe(30);
  });
});

describe('the server reads the file', () => {
  test.each(Object.entries(SERVER))('utils/%s.js exports the file\'s own objects under its names', (module, names) => {
    const exported = require(`../../src/utils/${module}`);
    for (const name of names) {
      expect([name, Object.hasOwn(exported, name)]).toEqual([name, true]);
      expect(exported[name]).toBe(rules[name]);
    }
  });

  test.each(Object.keys(SERVER))('utils/%s.js defines none of them itself any more', (module) => {
    const text = fs.readFileSync(path.resolve(__dirname, `../../src/utils/${module}.js`), 'utf8');
    expect(text).toContain("require('../../public/js/framework-rules.js');");
    for (const name of SERVER[module]) {
      expect([name, new RegExp(`^(?:const|let|var|function) ${name}\\b`, 'm').test(text)]).toEqual([name, false]);
    }
  });
});

describe('Test Config reads the file', () => {
  test('scenarios.html loads it before scenarios.js, and no other page loads scenarios.js', () => {
    const tagsOf = (file) => [...fs.readFileSync(path.join(PUBLIC, file), 'utf8').matchAll(/<script src="([^"]+)">/g)].map((m) => m[1]);
    const tags = tagsOf('scenarios.html');
    expect(tags.filter((src) => src === '/js/framework-rules.js')).toHaveLength(1);
    expect(tags.indexOf('/js/framework-rules.js')).toBeGreaterThan(-1);
    expect(tags.indexOf('/js/framework-rules.js')).toBeLessThan(tags.indexOf('/js/scenarios.js'));
    const others = fs.readdirSync(PUBLIC).filter((f) => f.endsWith('.html') && f !== 'scenarios.html');
    expect(others.length).toBeGreaterThan(10);
    for (const file of others) expect([file, tagsOf(file).includes('/js/scenarios.js')]).toEqual([file, false]);
  });

  test('the page names the file\'s global among those other files define', () => {
    expect(page.split('\n')[0]).toMatch(/^\/\* global [^*]*\bOscarFrameworkRules\b[^*]*\*\//);
  });

  test.each(TABLES)('%s is the file\'s %s with the page\'s texts: one row a value, in the file\'s order', (table, list, texts) => {
    expect(page).toContain(`\nconst ${table} = fwListWithTexts(OscarFrameworkRules.${list}, {\n`);
    const rows = pageConstant(table);
    expect(rows.map(([value]) => value)).toEqual([...rules[list]]);
    expect(pageTableTexts(table).sort()).toEqual([...rules[list]].sort());
    for (const row of rows) {
      expect(row).toHaveLength(1 + texts);
      for (const text of row.slice(1)) expect([row[0], text]).toEqual([row[0], expect.stringMatching(/\S/)]);
    }
  });

  test('fwListWithTexts gives a row a value, with one text or several, and shows a value that has none', () => {
    const fwListWithTexts = liftPageFunction('fwListWithTexts', {});
    expect(fwListWithTexts(['A', 'B'], { B: ['b', 'bb'], A: 'a', C: 'c' })).toEqual([['A', 'a'], ['B', 'b', 'bb']]);
    expect(fwListWithTexts(['A', 'X'], { A: 'a' })).toEqual([['A', 'a'], ['X', undefined]]);
    expect(fwListWithTexts([], { A: 'a' })).toEqual([]);
  });

  test('the other values of the file the page uses are read from it, and are the page\'s own copies where they are lists', () => {
    const lists = pageConstant('FW_FARE_LISTS');
    for (const [key, list] of [['clusters', 'FARE_CLUSTERS'], ['combinationModels', 'COMBINATION_MODELS'], ['reservations', 'FARE_RESERVATIONS'], ['salesFlows', 'FARE_SALES_FLOWS']]) {
      expect(page).toContain(`  ${key}: { values: [...OscarFrameworkRules.${list}], absent: `);
      expect(lists[key].values).toEqual([...rules[list]]);
      expect(lists[key].values).not.toBe(rules[list]);
    }
    expect(Object.keys(lists)).toEqual(['clusters', 'combinationModels', 'reservations', 'salesFlows']);
    expect(pageConstant('FW_FARE_MAX_FREE_AGE')).toBe(rules.MAX_FREE_UNDER_AGE);
    expect(pageConstant('NON_TRIP_FORMS')).toEqual([...rules.NON_TRIP_REQUEST_FORMS]);
    expect(pageConstant('NON_TRIP_FORMS')).not.toBe(rules.NON_TRIP_REQUEST_FORMS);
    expect(pageConstant('OSDM_VERSION_PATTERN')).toBe(rules.OSDM_VERSION);
    const labels = pageConstant('FW_OFFER_SEARCH_OPTION_LABELS');
    const options = pageConstant('FW_OFFER_SEARCH_OPTIONS', { FW_OFFER_SEARCH_OPTION_LABELS: labels });
    expect(options.map(([key, label, values]) => [key, label, [...values]])).toEqual(Object.entries(rules.OFFER_SEARCH_OPTIONS).map(([key, option]) => [key, labels[key], [...option.values]]));
    expect(Object.keys(labels).sort()).toEqual(Object.keys(rules.OFFER_SEARCH_OPTIONS).sort());
  });

  test.each(FUNCTIONS)('%s(%s) is one call of the file\'s %s', (name, parameters, fileName) => {
    expect(page).toContain(`\nfunction ${name}(${parameters}) {\n  return OscarFrameworkRules.${fileName}(${parameters});\n}\n`);
    const seen = [];
    const spy = { [fileName]: (...args) => { seen.push(args); return 'answer'; } };
    const args = parameters.split(', ').map((p) => ({ parameter: p }));
    expect(liftPageFunction(name, { OscarFrameworkRules: spy })(...args)).toBe('answer');
    expect(seen).toEqual([args]);
  });

  test('the page answers as the server on frameworks that declare nothing, something, everything and what is no list', () => {
    const G = require('../../src/utils/frameworkGating');
    // The file as a page has it: read again from its text, not the module the server holds.
    const asPage = vm.runInNewContext(`${source}\nOscarFrameworkRules;`, {});
    const fn = Object.fromEntries(FUNCTIONS.map(([name]) => [name, liftPageFunction(name, { OscarFrameworkRules: asPage })]));
    const lists = [undefined, null, [], 'SEARCH', ['OTHER'], ['SEARCH', 'NON_TRIP_ZONES'], ['LEG'], ['FARE', 'PRODUCT'], ['SOLD', 'TRIP'], ['VIAS'], ['AUTOMATIC_PLACE_SELECTION'], ['COLLECTIVE', 'FIRST'],
      ['RESPLUS', 'EU_PRR'], ['CIT_AJC'], 'RESPLUS'];
    let compared = 0;
    for (const list of lists) {
      const fw = { partialRefundScopes: list, distributionModes: list, directBooking: list, offerRequestForms: list, tripSearchParameters: list, placeSelectionFlows: list,
        offerSearchOptions: { offerModes: list, travelClasses: list }, throughTicketRegimes: list, throughTicketTagsAtBooking: true };
      for (const framework of [fw, { ...fw, throughTicketTagsAtBooking: 'true' }, {}, null, undefined]) {
        for (const scope of G.PARTIAL_REFUND_SCOPES) expect(fn.fwPartialScopeDeclared(framework, scope)).toBe(G.partialRefundScopeDeclared(framework, scope));
        for (const form of [...G.OFFER_REQUEST_FORMS, 'OTHER', undefined]) expect(fn.fwOfferRequestFormDeclared(framework, form)).toBe(G.offerRequestFormDeclared(framework, form));
        for (const flow of G.PLACE_SELECTION_FLOWS) expect(fn.fwPlaceSelectionFlowDeclared(framework, flow)).toBe(G.placeSelectionFlowDeclared(framework, flow));
        for (const [key, option] of Object.entries(G.OFFER_SEARCH_OPTIONS)) {
          for (const value of option.values) expect(fn.fwOfferSearchOptionDeclared(framework, key, value)).toBe(G.offerSearchOptionDeclared(framework, key, value));
        }
        for (const name of rules.TRIP_SEARCH_PARAMETERS) expect(fn.fwTripSearchParameterDeclared(framework, name)).toBe(require('../../src/utils/tripSearchParameters').tripSearchParameterDeclared(framework, name));
        expect(fn.fwDistributionModes(framework)).toEqual(require('../../src/utils/distributionModes').declaredDistributionModes(framework));
        expect(fn.fwDirectBookingForms(framework)).toEqual(require('../../src/utils/directBooking').declaredDirectBookingForms(framework));
        expect(fn.fwThroughTicketRegimes(framework)).toEqual(require('../../src/utils/throughTickets').declaredThroughTicketRegimes(framework));
        expect(fn.fwSendsThroughTicketTags(framework)).toBe(require('../../src/utils/throughTickets').sendsThroughTicketTags(framework));
        compared += 1;
      }
    }
    expect(compared).toBe(lists.length * 5);
    for (const sc of [null, undefined, {}, { offerSearchCriteria: 'x' }, { offerSearchCriteria: { returnOffsetDays: 2 } }, { offerSearchCriteria: { returnOffsetDays: '0', returnModel: 'COMBINED' } },
      { offerSearchCriteria: { returnOffsetDays: -1, returnModel: 'COMBINED' } }, { offerSearchCriteria: { returnOffsetDays: 1, returnModel: 'combined' } }, { offerSearchCriteria: { returnOffsetDays: '' } }]) {
      expect([sc, fn.scenarioReturnModel(sc)]).toEqual([sc, G.scenarioReturnModel(sc)]);
    }
  });
});

// The server and the page now answer with the same function, so that they agree says nothing of what
// the function answers. These are the answers, spelled out, and the values a data file and the
// collection hold under these very names.
describe('what the file says, spelled out', () => {
  test('the offer search options: the framework\'s key, the member of a scenario\'s criteria, the values', () => {
    expect(JSON.parse(JSON.stringify(rules.OFFER_SEARCH_OPTIONS))).toEqual({
      offerModes: { member: 'offerMode', field: 'offerMode', values: ['INDIVIDUAL', 'COLLECTIVE'] },
      requestedOfferParts: { member: 'requestedOfferParts', field: 'requestedOfferParts',
        values: ['ADMISSION', 'RESERVATION', 'ANCILLARY', 'FARE_ADMISSION', 'FARE_RESERVATION', 'FARE_ANCILLARY', 'CONTINUOUS_SERVICE', 'ALL'] },
      travelClasses: { member: 'travelClasses', field: 'travelClass', values: ['FIRST', 'SECOND', 'ANY_CLASS'] },
      serviceClassTypes: { member: 'serviceClassTypes', field: 'serviceClass', values: ['BEST', 'HIGH', 'STANDARD', 'BASIC', 'ANY_CLASS'] },
      productTags: { member: 'productTags', field: 'productTags',
        values: ['ADMISSION_POINT2POINT', 'ADMISSION_MULTI_RIDE', 'ADMISSION_PASS', 'UPGRADE_POINT2POINT', 'UPGRADE_MULTI_RIDE', 'UPGRADE_PASS', 'RESERVATION', 'SPLIT_RESERVATION',
          'ANCILLARY_SERVICE', 'ANCILLARY_ITEM', 'REDUCTION_CARD', 'CARD_LOST', 'TICKET_LOST'] },
      productSelections: { member: 'productSelections', field: 'productSelections', values: ['PRODUCT_CODE', 'PRODUCT_TAG'] },
    });
    expect(rules.OFFER_SEARCH_OPTIONS.productSelections.valuesOf([{ productCode: 'P1' }, { productTag: 'ADMISSION_PASS' }, { productCode: ' ', productTag: 'X' }, { productCode: '' }, null, 'x']))
      .toEqual(['PRODUCT_CODE', 'PRODUCT_TAG', 'PRODUCT_TAG']);
    expect(rules.OFFER_SEARCH_OPTIONS.productSelections.valuesOf('no list')).toEqual([]);
  });

  test('a partial refund scope or a place selection flow that is not named is declared, whatever the list', () => {
    for (const none of [undefined, null, '']) {
      expect(rules.partialRefundScopeDeclared({ partialRefundScopes: ['LEG'] }, none)).toBe(true);
      expect(rules.partialRefundScopeDeclared({ partialRefundScopes: [] }, none)).toBe(true);
      expect(rules.placeSelectionFlowDeclared({ placeSelectionFlows: [] }, none)).toBe(true);
    }
    expect(rules.partialRefundScopeDeclared({ partialRefundScopes: ['LEG'] }, 'LEG')).toBe(true);
    expect(rules.partialRefundScopeDeclared({ partialRefundScopes: ['LEG'] }, 'PASSENGER')).toBe(false);
    expect(rules.partialRefundScopeDeclared({ partialRefundScopes: 'LEG' }, 'PASSENGER')).toBe(true);     // no list: every scope
    expect(rules.partialRefundScopeDeclared(null, 'PASSENGER')).toBe(true);
  });

  test('the return model of a scenario: none without a return, SEPARATE unless COMBINED is written', () => {
    const model = (criteria) => rules.scenarioReturnModel({ offerSearchCriteria: criteria });
    for (const sc of [null, undefined, 'x', 7, {}, { offerSearchCriteria: null }, { offerSearchCriteria: 'x' }, { offerSearchCriteria: 7 }]) expect([sc, rules.scenarioReturnModel(sc)]).toEqual([sc, null]);
    for (const none of [undefined, null, '', 'a', 'x1', -1, '-1', {}]) expect([none, model({ returnOffsetDays: none, returnModel: 'COMBINED' })]).toEqual([none, null]);
    for (const days of [0, '0', 1, '9', '08', '10', 2.7, '3 days']) expect([days, model({ returnOffsetDays: days })]).toEqual([days, 'SEPARATE']);
    expect(model({ returnOffsetDays: 9, returnModel: 'COMBINED' })).toBe('COMBINED');
    expect(model({ returnOffsetDays: 9, returnModel: 'SEPARATE' })).toBe('SEPARATE');
    for (const other of ['combined', 'OTHER', '', null, ['COMBINED']]) expect([other, model({ returnOffsetDays: 1, returnModel: other })]).toEqual([other, 'SEPARATE']);
  });

  test('the through-ticket regimes: three, each a regulatory condition or a tag, declared only when listed', () => {
    expect([...rules.THROUGH_TICKET_REGIMES]).toEqual(['EU_PRR', 'CIT_AJC', 'RESPLUS']);
    expect([...rules.THROUGH_TICKET_CONDITIONS]).toEqual(['EU_PRR', 'CIT_AJC']);
    expect([...rules.THROUGH_TICKET_TAGS]).toEqual(['RESPLUS']);
    // Each regime is one or the other, never both.
    expect([...rules.THROUGH_TICKET_CONDITIONS, ...rules.THROUGH_TICKET_TAGS].sort()).toEqual([...rules.THROUGH_TICKET_REGIMES].sort());
    for (const none of [undefined, null, {}, { throughTicketRegimes: null }, { throughTicketRegimes: [] }, { throughTicketRegimes: 'EU_PRR' }, { throughTicketRegimes: { 0: 'EU_PRR' } }]) {
      expect([none, rules.declaredThroughTicketRegimes(none)]).toEqual([none, []]);
    }
    // In the file's order, each once, without what is no regime.
    expect(rules.declaredThroughTicketRegimes({ throughTicketRegimes: ['RESPLUS', 'CIV', 'EU_PRR', 'RESPLUS', 'eu_prr', 7] })).toEqual(['EU_PRR', 'RESPLUS']);
    expect(rules.declaredThroughTicketRegimes({ throughTicketRegimes: ['RESPLUS', 'CIT_AJC', 'EU_PRR'] })).toEqual(['EU_PRR', 'CIT_AJC', 'RESPLUS']);
  });

  test('the tags offered are sent back at booking only when the switch is true and a declared regime is a tag', () => {
    const sends = (throughTicketRegimes, throughTicketTagsAtBooking) => rules.sendsThroughTicketTags({ throughTicketRegimes, throughTicketTagsAtBooking });
    expect(sends(['RESPLUS'], true)).toBe(true);
    expect(sends(['EU_PRR', 'RESPLUS'], true)).toBe(true);
    // A regulatory condition is never sent back.
    expect(sends(['EU_PRR', 'CIT_AJC'], true)).toBe(false);
    expect(sends([], true)).toBe(false);
    expect(sends(undefined, true)).toBe(false);
    expect(sends('RESPLUS', true)).toBe(false);
    // The switch is a boolean: nothing else is "yes".
    for (const off of [false, undefined, null, 'true', 'on', 1, {}]) expect([off, sends(['RESPLUS'], off)]).toEqual([off, false]);
    for (const none of [undefined, null, {}]) expect([none, rules.sendsThroughTicketTags(none)]).toEqual([none, false]);
  });

  test('an OSDM version is one or two digits, a dot, one or two digits, and at most a dot and one to three digits', () => {
    for (const yes of ['3.8', '3.8.0', '12.34', '12.34.567', '0.0', '3.10.1']) expect([yes, rules.OSDM_VERSION.test(yes)]).toEqual([yes, true]);
    for (const no of ['', '3', '3.', '.8', '3.8.', '3..8', '123.4', '3.123', '3.8.1234', '3.8.0.1', '3x8', '3.8x0', 'a.b', 'v3.8', '3.8 ', ' 3.8', '3.8\n', '3,8', '-3.8', '3.-8']) {
      expect([no, rules.OSDM_VERSION.test(no)]).toEqual([no, false]);
    }
  });
});

// ── #1775: one rule for a switch of a scenario that is on ─────────────────────
//
// A switch of a scenario was read as "on" by the collection, by seven modules
// of the server and by Test Config, in five ways (with or without `1`, with
// or without the word yes, in any letter case or only as written). The run is
// what acts on a switch, so its reading is the rule: `isArmedValue()` of the
// shared file, which the server and the page now call.
describe('a switch of a scenario is on by one rule (#1775)', () => {
  const vm = require('node:vm');
  const { isArmedValue, ARMED_WORDS } = require('../../public/js/framework-rules.js');
  const REPO_ROOT = path.join(__dirname, '..', '..', '..');
  const textOf = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');

  // The collection's own reader, lifted from its file as it is written.
  const parser = textOf('Bruno_Collection/library-bruno/scenarioParser.js');
  const start = parser.indexOf('function flagOn(value) {');
  const flagOn = vm.runInNewContext(`(${parser.slice(start, parser.indexOf('\n}\n', start) + 2)})`);

  test('true, and the words true, on and yes in any letter case', () => {
    expect([...ARMED_WORDS]).toEqual(['true', 'on', 'yes']);
    for (const v of [true, 'true', 'on', 'yes', 'TRUE', 'On', 'YES']) expect([v, isArmedValue(v)]).toEqual([v, true]);
    for (const v of [false, 'false', 'off', 'no', '', ' on', 'on ', 1, '1', 0, 2, null, undefined, {}, [], ['off']]) {
      expect([v, isArmedValue(v)]).toEqual([v, false]);
    }
  });

  test('it is the rule the run goes by: the collection\'s flagOn answers the same for every value', () => {
    expect(start).toBeGreaterThan(-1);
    const words = ['true', 'on', 'yes', 'TRUE', 'On', 'yEs', 'false', 'off', 'no', '1', '0', '', ' on', 'on ', 'null', 'undefined', 'ja', 'oui', 'onn', 'tru'];
    const values = [true, false, 0, 1, 2, -1, 1.5, null, undefined, {}, [], ['on'], ['on', 'on'], { on: true }, ...words];
    for (const v of values) expect([v, isArmedValue(v)]).toEqual([v, flagOn(v)]);
    // And on values drawn from the pieces a switch is written with.
    const pieces = ['o', 'n', 'N', 'O', 't', 'r', 'u', 'e', 'y', 's', 'E', 'S', ' ', '1', '0', 'f'];
    let seed = 1775;
    const next = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed; };
    for (let i = 0; i < 3000; i += 1) {
      let word = '';
      for (let n = next() % 5; n > 0; n -= 1) word += pieces[next() % pieces.length];
      expect([word, isArmedValue(word)]).toEqual([word, flagOn(word)]);
    }
  });

  test('the expiry tests of the collection read their switches the same way', () => {
    expect(textOf('Bruno_Collection/library-bruno/expiredFlow.js'))
      .toContain("const armed = raw === true || ['true', 'on', 'yes'].includes(String(raw).toLowerCase());");
  });

  test('the server\'s readers and the page\'s are the shared function', () => {
    expect(require('../../src/utils/capabilities').armed).toBe(isArmedValue);
    for (const rel of ['src/utils/frameworkGating.js', 'src/utils/capabilities.js', 'src/utils/frameworkCoverage.js', 'src/utils/catalogueMatch.js',
      'src/utils/offerOptionDiscovery.js', 'src/utils/scenarioCatalogue.js', 'src/utils/fareDeclarations.js', 'src/utils/referenceConfiguration.js', 'src/worker/runner.js']) {
      const source = textOf(`Oscar_Server/${rel}`);
      expect([rel, source.includes('isArmedValue') && source.includes("require('../../public/js/framework-rules.js')")]).toEqual([rel, true]);
    }
    expect(textOf('Oscar_Server/public/js/scenarios.js')).toContain('function isArmed(v) {\n  return OscarFrameworkRules.isArmedValue(v);\n}');
  });

  test('what the server says of a switch follows the rule: the word in capitals is on, the number 1 is not', () => {
    const { gatingRules, isScenarioArmedForField } = require('../../src/utils/frameworkGating');
    const byLeg = gatingRules().find((r) => r.field === 'partialRefundByLeg');
    expect(isScenarioArmedForField({ scenarioType: 'REFUND', partialRefundByLeg: 'ON' }, byLeg)).toBe(true);
    expect(isScenarioArmedForField({ scenarioType: 'REFUND', partialRefundByLeg: 1 }, byLeg)).toBe(false);
    const { partialRefundScopesOf } = require('../../src/utils/scenarioCatalogue');
    if (typeof partialRefundScopesOf === 'function') {
      expect(partialRefundScopesOf({ partialRefundByLeg: 'On' })).toEqual(partialRefundScopesOf({ partialRefundByLeg: 'on' }));
    }
  });

  // One rule stays one only while nobody writes a second: no module of the
  // server and no page script lists the spellings itself.
  test('no module of the server and no page script keeps a list of spellings of its own', () => {
    const SHARED = 'public/js/framework-rules.js';
    // The train filter of a trip's search criteria is not a switch of a
    // scenario: the collection reads it with trainFilterOn(). Left as it is.
    const LEFT = new Set(['src/utils/tripSearchParameters.js']);
    const SERVER = path.join(REPO_ROOT, 'Oscar_Server');
    const own = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(path.join(SERVER, dir), { withFileTypes: true })) {
        const rel = `${dir}/${entry.name}`;
        if (entry.isDirectory()) { walk(rel); continue; }
        if (!rel.endsWith('.js') || rel === SHARED || LEFT.has(rel)) continue;
        fs.readFileSync(path.join(SERVER, rel), 'utf8').split('\n').forEach((line, i) => {
          const plain = line.replaceAll('"', "'");
          if (plain.includes("'on'") && plain.includes("'true'")) own.push(`${rel}:${i + 1}`);
        });
      }
    };
    walk('src');
    walk('public/js');
    expect(own).toEqual([]);
  });
});
