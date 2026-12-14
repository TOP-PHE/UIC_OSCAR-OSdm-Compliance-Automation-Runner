// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * bruno-kept-values.test.js — #1614: the offer of a sale is kept as the JSON
 * object it is, by keepOffer() alone. An OSDM Offer is an object: an answer
 * whose offers[] holds anything else is a malformed envelope, and nothing of
 * it is chosen, checked or kept. The later steps read the offer back through
 * helpers that decode a text; what they read is the value the answer held.
 */

const fs = require('node:fs');
const path = require('node:path');
const { withBrunoExpect } = require('../helpers/bruno-chai.js');

const COLLECTION = path.join(__dirname, '../../../Bruno_Collection');

let envStore = {};
global.bru = {
  getEnvVar:    (k) => (Object.prototype.hasOwnProperty.call(envStore, k) ? envStore[k] : undefined),
  setEnvVar:    (k, v) => { envStore[k] = v; },
  deleteEnvVar: (k) => { delete envStore[k]; },
};

let mockResults = [];
jest.mock('../../../Bruno_Collection/library-bruno/displays.js', () => ({
  validationLogger: () => {},
  logStepStart: () => {},
}));
jest.mock('../../../Bruno_Collection/library-bruno/testCapture.js', () => ({
  bruTest: (name, fn) => {
    try { fn(); mockResults.push({ name, ok: true }); } catch (e) { mockResults.push({ name, ok: false, message: e.message }); }
  },
  expectTypeOrNull: () => {},
  expectScale: () => {},
}));
jest.mock('../../../Bruno_Collection/library-bruno/requestedInformation.js', () => ({
  processRequestedInformation: () => {},
  summariseRequestedInformation: () => '',
}));
global.validationLogger = () => {};

const envUtils = require('../../../Bruno_Collection/library-bruno/envUtils.js');
const offers = require('../../../Bruno_Collection/library-bruno/offers.js');
global.validationLogger = () => {};

beforeEach(() => { envStore = {}; mockResults = []; });
// The steps write their lines to the console: not this test's subject.
beforeAll(() => { jest.spyOn(console, 'log').mockImplementation(() => {}); });
afterAll(() => { console.log.mockRestore(); });

const product = { id: 'PRD-1', code: 'FLEXI', summary: 'Flexi', owner: 'urn:x', flexibility: 'FULL_FLEXIBLE' };
const offer = (id) => ({
  offerId: id,
  createdOn: '2026-12-14T10:00:00Z',
  passengerRefs: ['P1'],
  offerSummary: { overallFlexibility: 'FULL_FLEXIBLE', overallTravelClass: 'SECOND' },
  products: [product],
  admissionOfferParts: [{ id: `${id}-A`, summaryProductId: product.id, passengerRefs: ['P1'] }],
});
// An offer written as a JSON text, and other values that are no JSON object.
const AS_TEXT = JSON.stringify(offer('O-TEXT'));
const NOT_OBJECTS = [
  ['a JSON text of an offer', AS_TEXT, 'a string'],
  ['a text', 'O1', 'a string'],
  ['an empty text', '', 'a string'],
  ['a list', [offer('O1')], 'a list'],
  ['null', null, 'null'],
  ['nothing', undefined, 'a undefined'],
  ['a number', 7, 'a number'],
  ['true', true, 'a boolean'],
];

describe('keepOffer(): the offer of the sale is kept as an object', () => {
  test('an object is kept as it is, with its id', () => {
    const chosen = offer('O1');
    envUtils.keepOffer(chosen);
    expect(envStore.offer).toBe(chosen);
    expect(envStore.offerId).toBe('O1');
    // What the later steps read back is that object.
    expect(envUtils.parseEnvJson('offer', null)).toBe(chosen);
  });

  test.each(NOT_OBJECTS)('%s is not kept, and what was kept before stays', (_what, value, kind) => {
    expect(() => envUtils.keepOffer(value)).toThrow(TypeError);
    expect(envStore).toEqual({});
    const before = offer('O-BEFORE');
    envUtils.keepOffer(before);
    expect(() => envUtils.keepOffer(value)).toThrow(`not a JSON object (it is ${kind})`);
    expect(envStore).toEqual({ offer: before, offerId: 'O-BEFORE' });
  });

  test('the refusal says what the value is, never what it holds', () => {
    let message = '';
    try { envUtils.keepOffer(AS_TEXT); } catch (error) { message = error.message; }
    expect(message).toContain('an OSDM Offer is an object');
    expect(message).not.toContain('O-TEXT');
    expect(message).not.toContain('admissionOfferParts');
  });

  test('isJsonObject() and kindOf()', () => {
    expect(envUtils.isJsonObject({})).toBe(true);
    expect(envUtils.isJsonObject(offer('O1'))).toBe(true);
    for (const [, value] of NOT_OBJECTS) expect(envUtils.isJsonObject(value)).toBe(false);
    expect(envUtils.kindOf({})).toBe('an object');
  });
});

describe('offers[] of an answer holds JSON objects', () => {
  const answer = (...entries) => ({ offers: entries, trips: [], anonymousPassengerSpecifications: [] });

  test.each(NOT_OBJECTS.filter(([, value]) => value !== undefined))(
    'an entry that is %s makes the envelope malformed: nothing is chosen, checked or kept', (_what, value, kind) => {
      for (const entries of [[value], [offer('O1'), value], [value, offer('O1')], [offer('O1'), value, offer('O2')]]) {
        envStore = {};
        mockResults = [];
        const at = entries.indexOf(value);
        expect(() => withBrunoExpect(() => offers.postOfferResponse(answer(...entries))))
          .toThrow(`offers[${at}] is ${kind} (1 of ${entries.length}) — malformed OfferCollectionResponse envelope.`);
        expect(envStore).toEqual({});
        expect(mockResults).toEqual([]);
      }
    });

  test('the refusal is a TypeError that names the first three entries and counts them all, and quotes none', () => {
    let thrown = null;
    try { withBrunoExpect(() => offers.postOfferResponse(answer(AS_TEXT, offer('O1'), 3, [AS_TEXT], null, AS_TEXT))); } catch (error) { thrown = error; }
    expect(thrown).toBeInstanceOf(TypeError);
    expect(thrown.message).toContain('offers[0] is a string, offers[2] is a number, offers[3] is a list, … (5 of 6)');
    expect(thrown.message).not.toContain('O-TEXT');
    expect(envStore).toEqual({});
  });

  test('an answer of objects goes on: the offer kept is the object chosen, and is read back as it is', () => {
    const list = [offer('O1'), offer('O2')];
    const chosen = withBrunoExpect(() => offers.selectAndSetOffer({ offers: list, trips: [] }));
    expect(list).toContain(chosen);
    expect(envStore.offer).toBe(chosen);
    expect(envStore.offerId).toBe(chosen.offerId);
    expect(envUtils.parseEnvJson('offer', null)).toBe(chosen);
    expect(typeof envStore.offer).toBe('object');
  });

  test('the choice itself keeps nothing that is not an object', () => {
    for (const entries of [[AS_TEXT], [AS_TEXT, AS_TEXT]]) {
      envStore = {};
      expect(() => withBrunoExpect(() => offers.selectAndSetOffer({ offers: entries, trips: [] }))).toThrow();
      expect(envStore).not.toHaveProperty('offer');
      expect(envStore).not.toHaveProperty('offerId');
    }
  });
});

describe('the variables offer and offerId have one writer', () => {
  // Every script of the collection: the library, the collection's own scripts and the request files.
  const scripts = [];
  (function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!['node_modules', 'data_base', 'json_validator'].includes(entry.name)) walk(file);
      } else if (/\.(js|yml|bru)$/.test(entry.name)) scripts.push(file);
    }
  })(COLLECTION);
  // A write of a variable named by a literal: bru.setEnvVar("offer", …), bru.setVar('offerId', …).
  const WRITE = /\bset\w*Var\(\s*(["'`])(offer|offerId)\1\s*,/g;
  const writersOf = () => {
    const found = [];
    for (const file of scripts) {
      const text = fs.readFileSync(file, 'utf8');
      for (const match of text.matchAll(WRITE)) found.push(`${path.relative(COLLECTION, file).split(path.sep).join('/')}: ${match[2]}`);
    }
    return found.sort((a, b) => a.localeCompare(b));
  };

  test('the collection\'s scripts are read: the library, its own scripts and the request files', () => {
    const names = scripts.map((file) => path.relative(COLLECTION, file).split(path.sep).join('/'));
    expect(names).toContain('library-bruno/offers.js');
    expect(names).toContain('opencollection.yml');
    expect(names).toContain('02-Common Requests/01. POST Get Offer.yml');
    expect(names.filter((name) => name.startsWith('library-bruno/')).length).toBeGreaterThan(40);
    expect(names.filter((name) => name.endsWith('.yml')).length).toBeGreaterThan(30);
  });

  test('the pattern reads a write however it is quoted and spaced', () => {
    const count = (text) => [...text.matchAll(WRITE)].length;
    expect(count('bru.setEnvVar("offer", x); bru.setEnvVar(\'offerId\', y); bru.setVar( `offer` , z);')).toBe(3);
    expect(count('bru.setEnvVar("offers", x); bru.setEnvVar("offerCurrency", y); bru.getEnvVar("offer"); keepOffer(x);')).toBe(0);
  });

  test('keepOffer() of envUtils.js writes them, and no other script of the collection does', () => {
    expect(writersOf()).toEqual(['library-bruno/envUtils.js: offer', 'library-bruno/envUtils.js: offerId']);
  });

  test('the three steps that choose an offer keep it through keepOffer()', () => {
    for (const [file, call] of [
      ['offers.js', 'keepOffer(selectedOffer);'],
      ['fares.js', "require('./envUtils.js').keepOffer(chosen);"],
      ['directBooking.js', "require('./envUtils.js').keepOffer(offer);"],
    ]) {
      expect(fs.readFileSync(path.join(COLLECTION, 'library-bruno', file), 'utf8')).toContain(call);
    }
  });
});
