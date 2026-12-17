// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * #692: with no requestor configured, the Requestor header is left out
 * instead of being sent as the text "{{requestor}}".
 */

const fs = require('node:fs');
const path = require('node:path');
const { dropUnsetRequestor, requestorHeader } = require('../../../Bruno_Collection/library-bruno/requestHeaders.js');

function fakeReq(headers) {
  const h = { ...headers };
  return { headers: h, getHeaders: () => h, deleteHeader: (n) => { delete h[n]; } };
}

describe('Requestor header (#692)', () => {
  test.each([undefined, null, '', '   '])('removed when the requestor is %p, whatever its case', (requestor) => {
    const req = fakeReq({ Requestor: '{{requestor}}', requestor: '', Accept: 'application/json' });
    expect(dropUnsetRequestor(req, requestor)).toBe(true);
    expect(req.headers).toEqual({ Accept: 'application/json' });
  });

  test('kept when a requestor is configured', () => {
    const req = fakeReq({ Requestor: '{{requestor}}' });
    expect(dropUnsetRequestor(req, 'ABC123')).toBe(false);
    expect(req.headers).toEqual({ Requestor: '{{requestor}}' });
  });

  test('nothing to remove says so', () => {
    expect(dropUnsetRequestor(fakeReq({ Accept: 'x' }), '')).toBe(false);
  });

  test('a request a script sends itself carries the header only when set', () => {
    expect(requestorHeader('')).toEqual({});
    expect(requestorHeader(undefined)).toEqual({});
    expect(requestorHeader('R1')).toEqual({ Requestor: 'R1' });
  });

  test('the collection calls it on every request, and the idempotency replay follows it', () => {
    const root = path.join(__dirname, '..', '..', '..', 'Bruno_Collection');
    const collection = fs.readFileSync(path.join(root, 'opencollection.yml'), 'utf8');
    const before = collection.slice(collection.indexOf('type: before-request'), collection.indexOf('type: after-response'));
    expect(before).toContain('dropUnsetRequestor(req, bru.getEnvVar("requestor"))');
    const idem = fs.readFileSync(path.join(root, 'library-bruno', 'idempotencySteps.js'), 'utf8');
    // #1624: through the provider's headers, which hold the Requestor rule.
    expect(idem).toContain('providerHeaders((name) => bru.getEnvVar(name)');
    expect(idem).not.toContain("Requestor: bru.getEnvVar('requestor')");
  });

  test('simulator faults (#833): a list or "a, b" becomes one header, sent only when set', () => {
    const { simulatorFaultsValue, applySimulatorFaults } = require('../../../Bruno_Collection/library-bruno/requestHeaders.js');
    expect(simulatorFaultsValue(['offer.trip-unknown', 'answer.html', 'offer.trip-unknown'])).toBe('offer.trip-unknown,answer.html');
    expect(simulatorFaultsValue('offer.trip-unknown, Answer.HTML')).toBe('offer.trip-unknown,Answer.HTML');
    expect(simulatorFaultsValue(null)).toBe('');
    expect(simulatorFaultsValue('a\r\nX-Other: 1')).toBe('a,1', 'nothing that is not a safe word goes in the header');
    expect(simulatorFaultsValue(Array.from({ length: 30 }, (_, i) => `f.${i}`)).split(',')).toHaveLength(20);
    const sent = {};
    const req = { setHeader: (k, v) => { sent[k] = v; } };
    expect(applySimulatorFaults(req, '')).toBe('');
    expect(sent).toEqual({});
    expect(applySimulatorFaults(req, '["answer.html"]')).toBe('');
    expect(applySimulatorFaults(req, 'answer.html')).toBe('answer.html');
    expect(sent).toEqual({ 'X-Simulator-Faults': 'answer.html' });
  });

  test('simulator faults: every request carries them, the loop-back one included', () => {
    const root = path.join(__dirname, '..', '..', '..', 'Bruno_Collection');
    const collection = fs.readFileSync(path.join(root, 'opencollection.yml'), 'utf8');
    const before = collection.slice(collection.indexOf('type: before-request'), collection.indexOf('type: after-response'));
    expect(before).toContain('applySimulatorFaults(req, bru.getEnvVar("simulatorFaults"))');
    expect(fs.readFileSync(path.join(root, '02-Common Requests', '01. POST Get Offer.yml'), 'utf8')).toContain('applySimulatorFaults(');
  });
});

// #1624: a request a script sends to the provider carries what the request
// files' requests carry: the subscription key and the dedicated headers too,
// and no Authorization when no token is set.
describe('the provider\'s headers, one source for every request (#1624)', () => {
  const RH = require('../../../Bruno_Collection/library-bruno/requestHeaders.js');
  const OPEN = '{' + '{';
  const getterOf = (vars) => (name) => vars[name];
  const BASE = { osdmVersion: '3.8', access_token: 'tok-1', requestor: 'req-1' };

  test('a request with a body: Content-Type with the version, Accept, the token, the Requestor', () => {
    expect(RH.providerHeaders(getterOf(BASE), { body: true })).toEqual({
      'Content-Type': 'application/json;version=3.8', Accept: 'application/json', Authorization: 'Bearer tok-1', Requestor: 'req-1',
    });
    expect(RH.providerHeaders(getterOf(BASE))).toEqual({ Accept: 'application/json', Authorization: 'Bearer tok-1', Requestor: 'req-1' });
  });

  test.each([undefined, null, '', '  '])('no token (%p): no Authorization, the key alone', (token) => {
    const headers = RH.providerHeaders(getterOf({ ...BASE, access_token: token, 'Ocp-Apim-Subscription-Key': 'key-1' }), { body: true });
    expect(Object.keys(headers).map((name) => name.toLowerCase())).not.toContain('authorization');
    expect(headers['Ocp-Apim-Subscription-Key']).toBe('key-1');
  });

  test('the subscription key, then the dedicated headers, each template filled in once', () => {
    const vars = {
      ...BASE,
      'Ocp-Apim-Subscription-Key': 'key-1',
      __extraHeaders: JSON.stringify([
        { name: 'X-Partner', value: `p-${OPEN}requestor}}/${OPEN} Ocp-Apim-Subscription-Key }}` },
        { name: 'X-Unset', value: `${OPEN}not_set}}` },
        { name: 'X-Again', value: `${OPEN}nested}}` },
        { value: 'no name' },
        null,
      ]),
      nested: `${OPEN}access_token}}`,
    };
    expect(RH.providerHeaders(getterOf(vars))).toEqual({
      Accept: 'application/json', Authorization: 'Bearer tok-1', Requestor: 'req-1',
      'Ocp-Apim-Subscription-Key': 'key-1', 'X-Partner': 'p-req-1/key-1', 'X-Unset': '',
      // A value is filled in once: the variable's own text is never read as a template.
      'X-Again': `${OPEN}access_token}}`,
    });
    expect(RH.accessHeaders(getterOf(vars)).map(([name]) => name)).toEqual(['Ocp-Apim-Subscription-Key', 'X-Partner', 'X-Unset', 'X-Again']);
  });

  test('a later header replaces an earlier one of the same name, whatever its case; the call\'s own come last', () => {
    const vars = {
      ...BASE,
      'Ocp-Apim-Subscription-Key': 'key-1',
      __extraHeaders: JSON.stringify([{ name: 'ocp-apim-subscription-key', value: 'other' }, { name: 'authorization', value: 'Basic abc' }]),
      simulatorFaults: 'answer.html',
    };
    expect(RH.providerHeaders(getterOf(vars), { extra: { 'Idempotency-Key': 'K1', 'x-simulator-faults': 'mine' } })).toEqual({
      Accept: 'application/json', Requestor: 'req-1', 'ocp-apim-subscription-key': 'other', authorization: 'Basic abc',
      'Idempotency-Key': 'K1', 'x-simulator-faults': 'mine',
    });
  });

  test('the Requestor is left out when unset, whatever set it, as the collection does after the dedicated headers', () => {
    const vars = { ...BASE, requestor: '', __extraHeaders: JSON.stringify([{ name: 'requestor', value: 'from a dedicated header' }]) };
    expect(RH.providerHeaders(getterOf(vars))).toEqual({ Accept: 'application/json', Authorization: 'Bearer tok-1' });
  });

  test('the simulator faults of the scenario, and accept-language for a standalone SBB environment', () => {
    expect(RH.providerHeaders(getterOf({ ...BASE, simulatorFaults: 'answer.html, booking.no-id' }))['X-Simulator-Faults']).toBe('answer.html,booking.no-id');
    expect(RH.providerHeaders(getterOf(BASE))['X-Simulator-Faults']).toBeUndefined();
    expect(RH.providerHeaders(getterOf({ ...BASE, API: 'SBB' }))['accept-language']).toBe('en');
    expect(RH.providerHeaders(getterOf(BASE))['accept-language']).toBeUndefined();
  });

  test('a dedicated header list given back as a value is read; one that cannot be read is told, the key still given', () => {
    const list = [{ name: 'X-Partner', value: 'p' }];
    expect(RH.accessHeaders(getterOf({ __extraHeaders: list }))).toEqual([['X-Partner', 'p']]);
    const told = [];
    expect(RH.accessHeaders(getterOf({ 'Ocp-Apim-Subscription-Key': 'key-1', __extraHeaders: '[{' }), (message) => told.push(message)))
      .toEqual([['Ocp-Apim-Subscription-Key', 'key-1']]);
    expect(told).toHaveLength(1);
    expect(RH.accessHeaders(getterOf({ __extraHeaders: '{"name":"X"}' }))).toEqual([]);
    expect(RH.accessHeaders(getterOf({}))).toEqual([]);
  });

  test('the request files\' Bearer template goes when no token is set; any other Authorization stays', () => {
    const fake = (headers) => { const h = { ...headers }; return { h, getHeaders: () => h, deleteHeader: (n) => { delete h[n]; } }; };
    for (const token of [undefined, null, '', ' ']) {
      const req = fake({ Authorization: `Bearer ${OPEN}access_token}}`, Accept: 'application/json' });
      expect(RH.dropUnsetAuthorization(req, token)).toBe(true);
      expect(req.h).toEqual({ Accept: 'application/json' });
    }
    const resolved = fake({ authorization: 'Bearer ' });
    expect(RH.dropUnsetAuthorization(resolved, '')).toBe(true);
    expect(resolved.h).toEqual({});
    const token = fake({ Authorization: `Bearer ${OPEN}access_token}}` });
    expect(RH.dropUnsetAuthorization(token, 'tok-1')).toBe(false);
    expect(token.h).toEqual({ Authorization: `Bearer ${OPEN}access_token}}` });
    const basic = fake({ Authorization: `Basic ${OPEN}auth.key_secret}}` });
    expect(RH.dropUnsetAuthorization(basic, '')).toBe(false);
    expect(basic.h).toEqual({ Authorization: `Basic ${OPEN}auth.key_secret}}` });
    expect(RH.dropUnsetAuthorization(fake({}), '')).toBe(false);
  });

  test('the collection\'s before-request: the Bearer template dropped first, then the key and the dedicated headers, then the trace', () => {
    const root = path.join(__dirname, '..', '..', '..', 'Bruno_Collection');
    const collection = fs.readFileSync(path.join(root, 'opencollection.yml'), 'utf8');
    const before = collection.slice(collection.indexOf('type: before-request'), collection.indexOf('type: after-response'));
    const drop = before.indexOf('dropUnsetAuthorization(req, bru.getEnvVar("access_token"))');
    const access = before.indexOf('.accessHeaders(');
    const trace = before.indexOf('applyTraceContext(req, bru)');
    expect(drop).toBeGreaterThan(0);
    expect(access).toBeGreaterThan(drop);
    expect(trace).toBeGreaterThan(access);
    // No other place of the collection script puts the key or reads the dedicated headers.
    expect(before).not.toMatch(/setHeader\(\s*['"]Ocp-Apim-Subscription-Key/);
    expect(before).not.toContain('getEnvVar("__extraHeaders")');
  });

  test('every request a script sends to the provider takes its headers from providerHeaders()', () => {
    const root = path.join(__dirname, '..', '..', '..', 'Bruno_Collection');
    const files = fs.readdirSync(path.join(root, 'library-bruno')).filter((f) => f.endsWith('.js')).map((f) => path.join('library-bruno', f));
    const offenders = [];
    let found = 0;
    for (const file of files) {
      const source = fs.readFileSync(path.join(root, file), 'utf8');
      for (let at = source.indexOf('bru.sendRequest('); at >= 0; at = source.indexOf('bru.sendRequest(', at + 1)) {
        const call = source.slice(at, at + 400);
        if (!/getEnvVar\(['"]api_base['"]\)|tripsCollectionPath/.test(call)) continue;
        found += 1;
        if (!call.includes('providerHeaders(')) offenders.push(`${file} at ${at}`);
      }
    }
    expect(offenders).toEqual([]);
    // osdmPost, after-sale refusals, idempotency, offers (two).
    expect(found).toBeGreaterThanOrEqual(5);
    for (const [file, written] of [
      ['library-bruno/idempotencySteps.js', 'Authorization: `Bearer'],
      ['library-bruno/afterSaleRefusals.js', 'Authorization: `Bearer'],
      ['library-bruno/osdmPost.js', 'Authorization: `Bearer'],
      ['library-bruno/offers.js', 'Authorization: `Bearer'],
    ]) expect([file, fs.readFileSync(path.join(root, file), 'utf8').includes(written)]).toEqual([file, false]);
    // The parameter check's probes, and the offer step's preflight, which copies the request's own headers (set by the collection's before-request).
    const check = fs.readFileSync(path.join(root, '02-Common Requests', 'Post Offer-Req param chk.yml'), 'utf8');
    expect(check).toContain('providerHeaders((name) => bru.getEnvVar(name), { body: true })');
    expect(check).not.toContain('resolveVars("Bearer');
  });
});
