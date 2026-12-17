// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * subscription-key-mode.test.js — #1624 part B: a company's provider behind
 * Azure API Management that asks a subscription key and nothing else. The key
 * is the credential of the mode, so no run starts without it; no token is
 * asked, kept or sent.
 */

const fs = require('node:fs');
const path = require('node:path');
const { keyModeRefusal, AUTH_MODES } = require('../../src/api/helpers/credentialsInput');
const { missingCredentials } = require('../../src/api/helpers/runLaunch');
const O = require('../../src/utils/credentialTestOutcome');

describe('keyModeRefusal(): the mode needs its key, whatever the save names', () => {
  const KEY = 'enc-key';
  test.each([
    ['the mode chosen with a key', null, { auth_mode: 'subscription_key', subscription_key_enc: KEY }, null],
    ['the mode chosen, the key stored before', { subscription_key_enc: KEY }, { auth_mode: 'subscription_key' }, null],
    ['another field saved, the mode and key stored', { auth_mode: 'subscription_key', subscription_key_enc: KEY }, { requestor_enc: 'r' }, null],
    ['another mode, the key removed', { auth_mode: 'subscription_key', subscription_key_enc: KEY }, { auth_mode: 'bearer', subscription_key_enc: null }, null],
    ['a token mode with no key', { auth_mode: 'bearer' }, { access_token_enc: 't' }, null],
  ])('accepted: %s', (_what, stored, fields, expected) => {
    expect(keyModeRefusal(stored, fields)).toBe(expected);
  });

  test.each([
    ['the mode chosen with nothing stored', null, { auth_mode: 'subscription_key' }],
    ['the mode chosen, no key stored', { auth_mode: 'bearer' }, { auth_mode: 'subscription_key' }],
    ['the key removed while the mode needs it', { auth_mode: 'subscription_key', subscription_key_enc: KEY }, { subscription_key_enc: null }],
    ['the mode chosen and the key removed at once', { subscription_key_enc: KEY }, { auth_mode: 'subscription_key', subscription_key_enc: null }],
  ])('refused: %s', (_what, stored, fields) => {
    expect(keyModeRefusal(stored, fields)).toMatch(/needs a subscription key/);
  });

  test('three modes', () => {
    expect(AUTH_MODES).toEqual(['bearer', 'oauth2', 'subscription_key']);
  });
});

describe('a run is asked for what its mode needs', () => {
  test('the key in the key mode, no token', () => {
    expect(missingCredentials({ auth_mode: 'subscription_key' })).toEqual(['Subscription key (your credentials)']);
    expect(missingCredentials({ auth_mode: 'subscription_key', subscription_key_enc: 'k' })).toEqual([]);
  });

  test('a token mode does not need the key', () => {
    expect(missingCredentials({ auth_mode: 'bearer', access_token_enc: 't' })).toEqual([]);
    expect(missingCredentials({ auth_mode: 'bearer' })).toEqual(['Bearer token (your credentials)']);
  });
});

describe('the words of Test my credentials', () => {
  test('the key mode speaks of the key; the token modes as before', () => {
    const api = { outcome: 'token_refused', status: 401 };
    expect(O.summaryOf({ token: { ok: true, mode: 'subscription_key' }, api }))
      .toBe('The provider refused the subscription key: GET /versions answered 401.');
    expect(O.summaryOf({ token: { ok: true, mode: 'bearer' }, api }))
      .toBe('The provider refused the token: GET /versions answered 401.');
    expect(O.summaryOf({ token: { ok: false, mode: 'subscription_key', error: 'none' }, api: { outcome: 'not_tried' } }))
      .toBe('No subscription key: none');
    expect(O.summaryOf({ token: { ok: true, mode: 'subscription_key' }, api: { outcome: 'not_offered', status: 501 } }))
      .toBe('The subscription key was not refused, but the provider does not offer GET /versions (it answered 501).');
  });
});

describe('no Authorization without a token', () => {
  const SRC = path.join(__dirname, '..', '..', 'src');
  test('every place the server writes a Bearer header for a provider gives none without a token', () => {
    for (const file of ['utils/osdm-client.js', 'services/credentialTest.js', 'api/routes/company-test-resources.js']) {
      const text = fs.readFileSync(path.join(SRC, file), 'utf8');
      const written = text.split('\n').filter((line) => line.includes("'Authorization': `Bearer ${token}`"));
      expect([file, written.length]).toEqual([file, 1]);
      expect([file, written[0].includes('...(token ? {')]).toEqual([file, true]);
    }
  });
});

describe('a 401 of a system request names what to check', () => {
  const LIB = path.join(__dirname, '..', '..', '..', 'Bruno_Collection', 'library-bruno', 'osdmCompliance.js');
  afterEach(() => { delete global.bru; });
  const classify = (token) => {
    global.bru = { getEnvVar: (name) => (name === 'access_token' ? token : undefined) };
    return require(LIB).classifySystemInfoStatus(401, '/versions');
  };
  test('a token set: the token; none (the subscription key mode): the key; the check keeps its name', () => {
    const withToken = classify('a-token');
    const withoutToken = classify('');
    expect(withToken.message).toBe('Expected 200, got 401 Unauthorized — check access token');
    expect(withoutToken.message).toBe('Expected 200, got 401 Unauthorized — check the subscription key');
    expect(withoutToken.log).toBe('[ERROR] GET /versions → 401 Unauthorized — check the subscription key');
    expect(withoutToken.name).toBe(withToken.name);
    expect(withToken.name).toBe('GET /versions → 401 Unauthorized (FAIL)');
  });
});
