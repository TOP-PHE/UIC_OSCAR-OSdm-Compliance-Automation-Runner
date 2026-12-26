// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * stored-framework.test.js — a company's Test Framework as a launch, a run's
 * start and the queue panel read it: decrypted and parsed once per stored
 * version (#1726, utils/storedFramework.js).
 */

const crypto = require('node:crypto');
const { run, get, colEncrypt, colDecrypt } = require('../../src/db/db');
const SF = require('../../src/utils/storedFramework');
const { concurrentLimitOf } = require('../../src/api/helpers/runLaunch');

const made = [];
function company() {
  const id = crypto.randomUUID();
  made.push(id);
  run(`INSERT INTO companies (id, name, slug) VALUES (?, ?, ?)`, [id, `Stored Framework ${id.slice(0, 8)}`, `sf-${id.slice(0, 8)}`]);
  return id;
}
// Stores `text` as the company's framework column, as it is.
function storeText(companyId, text) {
  run('DELETE FROM test_frameworks WHERE company_id = ?', [companyId]);
  run('INSERT INTO test_frameworks (id, company_id, config) VALUES (?, ?, ?)', [crypto.randomUUID(), companyId, text]);
}
// Stores a framework as a save does: encrypted, a new text each time.
const store = (companyId, framework) => storeText(companyId, colEncrypt(JSON.stringify(framework)));
// What each reader did before: the row decrypted and parsed at each call.
const readAfresh = (companyId) => JSON.parse(colDecrypt(get('SELECT config FROM test_frameworks WHERE company_id = ?', [companyId]).config));

beforeEach(() => SF.forgetAll());
afterAll(() => {
  for (const id of made) {
    run('DELETE FROM test_frameworks WHERE company_id = ?', [id]);
    run('DELETE FROM companies WHERE id = ?', [id]);
  }
});

describe('the stored Test Framework, read once per stored version', () => {
  const FRAMEWORK = { osdmVersion: '3.8', concurrentSessionLimit: 4, salesFlows: ['SALE', 'REFUND_FULL'], fares: { freeUnderAge: 6 }, list: [{ a: 1 }, [2, { b: 3 }]] };

  test('a company with no framework, or with an empty one: not found, nothing kept', () => {
    const id = company();
    expect(SF.storedFramework(id)).toEqual({ found: false });
    storeText(id, '');
    expect(SF.storedFramework(id)).toEqual({ found: false });
    expect(SF.stats()).toEqual({ entries: 0, chars: 0, row: 0, memory: 0 });
  });

  test('the first read decrypts the row, the next ones answer what is kept: the same framework, the same object', () => {
    const id = company();
    store(id, FRAMEWORK);
    const first = SF.storedFramework(id);
    expect(first).toEqual({ found: true, value: FRAMEWORK, from: 'row' });
    expect(first.value).toEqual(readAfresh(id));
    for (let i = 0; i < 5; i++) {
      const again = SF.storedFramework(id);
      expect(again.from).toBe('memory');
      expect(again.value).toBe(first.value);
    }
    expect(SF.stats()).toMatchObject({ entries: 1, row: 1, memory: 5 });
  });

  test('what is kept is frozen, all of it: its readers share it', () => {
    const id = company();
    store(id, FRAMEWORK);
    const { value } = SF.storedFramework(id);
    for (const part of [value, value.salesFlows, value.fares, value.list, value.list[0], value.list[1], value.list[1][1]]) expect(Object.isFrozen(part)).toBe(true);
    expect(() => { 'use strict'; value.concurrentSessionLimit = 99; }).toThrow(TypeError);
    expect(SF.storedFramework(id).value.concurrentSessionLimit).toBe(4);
  });

  test('a save is a new stored text: the framework is read again, even when it says the same', () => {
    const id = company();
    store(id, FRAMEWORK);
    const first = SF.storedFramework(id);
    store(id, FRAMEWORK);
    const second = SF.storedFramework(id);
    expect(second.from).toBe('row');
    expect(second.value).toEqual(first.value);
    expect(second.value).not.toBe(first.value);
    store(id, { ...FRAMEWORK, concurrentSessionLimit: 7 });
    expect(SF.storedFramework(id)).toMatchObject({ from: 'row', value: { concurrentSessionLimit: 7 } });
    expect(SF.storedFramework(id)).toMatchObject({ from: 'memory', value: { concurrentSessionLimit: 7 } });
    expect(SF.stats().entries).toBe(1);
  });

  test('a framework removed is not found, whatever was kept', () => {
    const id = company();
    store(id, FRAMEWORK);
    SF.storedFramework(id);
    run('DELETE FROM test_frameworks WHERE company_id = ?', [id]);
    expect(SF.storedFramework(id)).toEqual({ found: false });
  });

  test('a text stored in clear is read as it is; one that is not JSON throws at each read and is not kept', () => {
    const id = company();
    storeText(id, JSON.stringify({ concurrentSessionLimit: 3 }));
    expect(SF.storedFramework(id)).toMatchObject({ from: 'row', value: { concurrentSessionLimit: 3 } });
    storeText(id, 'not json');
    expect(() => SF.storedFramework(id)).toThrow(SyntaxError);
    expect(() => SF.storedFramework(id)).toThrow(SyntaxError);
    expect(SF.stats()).toMatchObject({ row: 1, memory: 0 });
    store(id, { concurrentSessionLimit: 2 });
    expect(SF.storedFramework(id)).toMatchObject({ from: 'row', value: { concurrentSessionLimit: 2 } });
  });

  test('never across companies: each is answered its own, also when two rows hold the same text', () => {
    const [a, b] = [company(), company()];
    store(a, { concurrentSessionLimit: 2, osdmVersion: '3.7' });
    store(b, { concurrentSessionLimit: 9, osdmVersion: '3.9' });
    expect(SF.storedFramework(a).value).toEqual({ concurrentSessionLimit: 2, osdmVersion: '3.7' });
    expect(SF.storedFramework(b).value).toEqual({ concurrentSessionLimit: 9, osdmVersion: '3.9' });
    expect(SF.storedFramework(a)).toMatchObject({ from: 'memory', value: { concurrentSessionLimit: 2 } });
    // The same stored text under another company is read for that company.
    const text = get('SELECT config FROM test_frameworks WHERE company_id = ?', [a]).config;
    storeText(b, text);
    expect(SF.storedFramework(b)).toMatchObject({ from: 'row', value: { concurrentSessionLimit: 2 } });
  });

  test('so many companies kept, the least recently read dropped first', () => {
    const ids = Array.from({ length: SF.MAX_ENTRIES + 3 }, () => company());
    for (const [i, id] of ids.entries()) store(id, { concurrentSessionLimit: i + 1 });
    for (const id of ids) SF.storedFramework(id);
    expect(SF.stats().entries).toBe(SF.MAX_ENTRIES);
    expect(SF.MAX_ENTRIES).toBe(64);
    expect(SF.MAX_KEPT_CHARS).toBe(16 * 1024 * 1024);
    expect(SF.storedFramework(ids.at(-1)).from).toBe('memory');
    expect(SF.storedFramework(ids[0])).toMatchObject({ from: 'row', value: { concurrentSessionLimit: 1 } });
  });

  test('a framework over an eighth of the room is read at each call, and still answered', () => {
    const id = company();
    const large = { concurrentSessionLimit: 5, notes: 'x'.repeat(SF.MAX_KEPT_CHARS / 16 + 1) };
    storeText(id, JSON.stringify(large));
    expect(SF.storedFramework(id)).toMatchObject({ from: 'row', value: { concurrentSessionLimit: 5 } });
    expect(SF.storedFramework(id).from).toBe('row');
    expect(SF.stats().entries).toBe(0);
    // One just under it is kept: what is counted is the stored text and the decrypted one together.
    storeText(id, JSON.stringify({ concurrentSessionLimit: 5, notes: 'x'.repeat(SF.MAX_KEPT_CHARS / 16 - 100) }));
    SF.storedFramework(id);
    expect(SF.storedFramework(id).from).toBe('memory');
  });
});

describe('the framework as an object, for a reader that changes nothing in it', () => {
  const { frameworkConfigOf } = require('../../src/api/helpers/configurationStore');

  test('what frameworkConfigOf() answers, in every case; the kept value when there is one', () => {
    const id = company();
    const both = () => [SF.storedFrameworkObject(id), frameworkConfigOf(id)];
    for (const text of [null, '', 'not json', 'null', '[1,2]', '"text"', '12', '{}', JSON.stringify({ osdmVersion: '3.8', traceContext: { sampled: false } })]) {
      if (text === null) run('DELETE FROM test_frameworks WHERE company_id = ?', [id]);
      else storeText(id, text);
      const [kept, afresh] = both();
      expect(kept).toEqual(afresh);
    }
    store(id, { timeZone: 'Europe/Paris' });
    const [kept, afresh] = both();
    expect(kept).toEqual({ timeZone: 'Europe/Paris' });
    expect(afresh).toEqual(kept);
    expect(Object.isFrozen(kept)).toBe(true);
    expect(SF.storedFrameworkObject(id)).toBe(kept);
  });
});

describe('the limit of runs at once, at a launch', () => {
  test('the framework\'s, also in the nested form of old; 1 without a framework, with one that cannot be read or that names none', () => {
    const id = company();
    expect(concurrentLimitOf(id)).toBe(1);
    store(id, { concurrentSessionLimit: 6 });
    expect(concurrentLimitOf(id)).toBe(6);
    expect(concurrentLimitOf(id)).toBe(6);
    expect(SF.stats()).toMatchObject({ row: 1, memory: 1 });
    store(id, { config: { concurrentSessionLimit: 3 } });
    expect(concurrentLimitOf(id)).toBe(3);
    store(id, { config: [1], concurrentSessionLimit: 8 });
    expect(concurrentLimitOf(id)).toBe(8);
    store(id, { osdmVersion: '3.8' });
    expect(concurrentLimitOf(id)).toBe(1);
    store(id, { concurrentSessionLimit: 0 });
    expect(concurrentLimitOf(id)).toBe(1);
    storeText(id, 'not json');
    expect(concurrentLimitOf(id)).toBe(1);
    storeText(id, '');
    expect(concurrentLimitOf(id)).toBe(1);
  });
});
