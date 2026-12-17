// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

// #1624: an account may hold a subscription key, which it sends in
// Ocp-Apim-Subscription-Key beside its token, as behind Azure API Management.
// The account of a company whose provider asks one: what OSCAR's requests
// must all carry, those its scripts send included.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { SECRETS, PROVIDERS_DIR, tempDir, writeClientsFile, startSimulator, tokenFor, checkConformance } = require('./helpers');
const { ConfigError, loadProviders, loadClients, loadSubscriptionKeys, subscriptionKeysOf, subscriptionKeyMatches, keyOnlyIdsOf, loadKeyOnly, keyOnlyAccount } = require('../src/config');
const { createAccounts, ACCOUNTS_FILE } = require('../src/accounts');
const { loadAllProviders } = require('./helpers');

const KEY = 'sk'.repeat(20);
const KEYED = { client_id: 'gamma-keyed', client_secret: 'g9'.repeat(24), subscription_key: KEY };
const WITH_KEYS = { ...SECRETS, gamma: [...SECRETS.gamma, KEYED] };

async function startWithKeys() {
  const providers = loadAllProviders();
  const file = writeClientsFile(WITH_KEYS);
  return startSimulator({ appOptions: { clients: loadClients(file, providers), subscriptionKeys: loadSubscriptionKeys(file, providers) } });
}

async function versions(base, token, key) {
  const headers = { Authorization: `Bearer ${token}` };
  if (key !== undefined) headers['Ocp-Apim-Subscription-Key'] = key;
  const res = await fetch(`${base}/gamma/versions`, { headers });
  const body = await res.json();
  checkConformance('GET', '/gamma/versions', res.status, body);
  return { status: res.status, body };
}

test('a client\'s subscription key is read from the clients file, as its SHA-256', () => {
  const keys = subscriptionKeysOf('gamma', WITH_KEYS.gamma);
  assert.deepEqual([...keys.keys()], ['gamma-keyed']);
  assert.equal(keys.get('gamma-keyed').length, 32);
  assert.ok(!keys.get('gamma-keyed').toString('utf8').includes(KEY));
  const all = loadSubscriptionKeys(writeClientsFile(WITH_KEYS), loadAllProviders());
  assert.deepEqual([...all.keys()], ['gamma'], 'a provider with no keyed client has no entry');
  assert.equal(loadSubscriptionKeys(writeClientsFile(SECRETS), loadAllProviders()).size, 0);
});

test('a subscription key is held to the secret\'s rules', () => {
  assert.throws(() => subscriptionKeysOf('gamma', [{ ...KEYED, subscription_key: 'short' }]), ConfigError);
  assert.throws(() => subscriptionKeysOf('gamma', [{ ...KEYED, subscription_key: 'REPLACE-' + 'x'.repeat(40) }]), ConfigError);
  assert.throws(() => subscriptionKeysOf('gamma', [{ ...KEYED, subscription_key: 42 }]), ConfigError);
});

test('subscriptionKeyMatches(): any key for a client without one, only its own for a client with one', () => {
  const keys = new Map([['gamma', subscriptionKeysOf('gamma', WITH_KEYS.gamma)]]);
  assert.equal(subscriptionKeyMatches(keys, 'gamma', 'gamma-one', undefined), true);
  assert.equal(subscriptionKeyMatches(keys, 'gamma', 'gamma-keyed', KEY), true);
  assert.equal(subscriptionKeyMatches(keys, 'gamma', 'gamma-keyed', undefined), false);
  assert.equal(subscriptionKeyMatches(keys, 'gamma', 'gamma-keyed', `${KEY}x`), false);
  assert.equal(subscriptionKeyMatches(keys, 'alpha', 'gamma-keyed', undefined), true, 'the key belongs to its provider\'s client');
});

test('a keyed client sends its key beside its token; without it or with another, refused in API Management\'s words', async () => {
  const sim = await startWithKeys();
  try {
    // The token endpoint asks no key.
    const token = await tokenFor(sim.base, 'gamma', KEYED);
    assert.ok(token);
    assert.equal((await versions(sim.base, token, KEY)).status, 200);
    const missing = await versions(sim.base, token);
    assert.equal(missing.status, 401);
    assert.equal(missing.body.code, 'SUBSCRIPTION_KEY_MISSING');
    assert.match(missing.body.title, /missing subscription key/);
    const wrong = await versions(sim.base, token, 'x'.repeat(40));
    assert.equal(wrong.status, 401);
    assert.equal(wrong.body.code, 'SUBSCRIPTION_KEY_INVALID');
    assert.ok(!JSON.stringify(wrong.body).includes(KEY));
    // Another client of the provider asks no key, and gets nothing from sending one.
    const other = await tokenFor(sim.base, 'gamma', SECRETS.gamma[0]);
    assert.equal((await versions(sim.base, other)).status, 200);
    assert.equal((await versions(sim.base, other, KEY)).status, 200);
    // A key is no token.
    const res = await fetch(`${sim.base}/gamma/versions`, { headers: { 'Ocp-Apim-Subscription-Key': KEY } });
    assert.equal(res.status, 401);
    assert.equal((await res.json()).code, 'UNAUTHORIZED');
  } finally {
    await sim.close();
  }
});

test('with a data folder: the clients file\'s keys are imported as their SHA-256, kept and given to the check', () => {
  const dataDir = tempDir();
  const providers = loadProviders(PROVIDERS_DIR);
  const clientsFile = writeClientsFile(Object.fromEntries(Object.entries(WITH_KEYS).filter(([key]) => providers.has(key))));
  const accounts = createAccounts({ dataDir, providers, clientsFile });
  const stored = JSON.parse(fs.readFileSync(path.join(dataDir, ACCOUNTS_FILE), 'utf8'));
  const entry = stored.providers.gamma.find((a) => a.clientId === 'gamma-keyed');
  assert.match(entry.subscriptionKeySha256, /^[0-9a-f]{64}$/);
  assert.equal(stored.providers.gamma.find((a) => a.clientId === 'gamma-one').subscriptionKeySha256, undefined);
  assert.ok(!fs.readFileSync(path.join(dataDir, ACCOUNTS_FILE), 'utf8').includes(KEY));
  assert.equal(subscriptionKeyMatches(accounts.subscriptionKeys, 'gamma', 'gamma-keyed', KEY), true);
  assert.equal(subscriptionKeyMatches(accounts.subscriptionKeys, 'gamma', 'gamma-keyed', undefined), false);
  // A new secret keeps the key; the account deleted, its key goes with it.
  accounts.resetSecret('gamma', 'gamma-keyed');
  assert.equal(subscriptionKeyMatches(accounts.subscriptionKeys, 'gamma', 'gamma-keyed', undefined), false);
  const again = createAccounts({ dataDir, providers, clientsFile });
  assert.equal(subscriptionKeyMatches(again.subscriptionKeys, 'gamma', 'gamma-keyed', KEY), true, 'read back from the accounts file');
  again.remove('gamma', 'gamma-keyed');
  assert.equal(again.subscriptionKeys.has('gamma'), false);
});

test('an accounts file holding a key that is not a SHA-256 stops the start', () => {
  const dataDir = tempDir();
  const providers = loadProviders(PROVIDERS_DIR);
  fs.writeFileSync(path.join(dataDir, ACCOUNTS_FILE), JSON.stringify({
    format: 1,
    providers: { gamma: [{ clientId: 'gamma-keyed', secretSha256: 'a'.repeat(64), createdAt: 0, subscriptionKeySha256: KEY }] },
  }));
  assert.throws(() => createAccounts({ dataDir, providers }), ConfigError);
});

// #1624 part B: an account that sends its key alone, as a provider behind API
// Management that asks nothing else; the company's subscription key mode.
const ALONE_KEY = 'ka'.repeat(20);
const ALONE = { client_id: 'gamma-alone', client_secret: 'g8'.repeat(24), subscription_key: ALONE_KEY, key_only: true };
const WITH_ALONE = { ...SECRETS, gamma: [...SECRETS.gamma, KEYED, ALONE] };

test('key_only is read from the clients file, and needs a key', () => {
  assert.deepEqual([...keyOnlyIdsOf('gamma', WITH_ALONE.gamma)], ['gamma-alone']);
  assert.throws(() => keyOnlyIdsOf('gamma', [{ ...ALONE, subscription_key: undefined }]), ConfigError);
  assert.throws(() => keyOnlyIdsOf('gamma', [{ ...ALONE, key_only: 'yes' }]), ConfigError);
  assert.equal(keyOnlyIdsOf('gamma', [{ ...ALONE, key_only: false }]).size, 0);
  const keys = new Map([['gamma', subscriptionKeysOf('gamma', WITH_ALONE.gamma)]]);
  const alone = loadKeyOnly(writeClientsFile(WITH_ALONE), loadAllProviders());
  assert.equal(keyOnlyAccount(keys, alone, 'gamma', ALONE_KEY), 'gamma-alone');
  assert.equal(keyOnlyAccount(keys, alone, 'gamma', KEY), null, 'a key that goes with a token is not one sent alone');
  assert.equal(keyOnlyAccount(keys, alone, 'gamma', ''), null);
  assert.equal(keyOnlyAccount(keys, alone, 'alpha', ALONE_KEY), null);
});

test('a key-only account is answered on its key alone; a wrong key alone is refused as a key', async () => {
  const providers = loadAllProviders();
  const file = writeClientsFile(WITH_ALONE);
  const sim = await startSimulator({ appOptions: {
    clients: loadClients(file, providers), subscriptionKeys: loadSubscriptionKeys(file, providers), keyOnly: loadKeyOnly(file, providers),
  } });
  try {
    const alone = await fetch(`${sim.base}/gamma/versions`, { headers: { 'Ocp-Apim-Subscription-Key': ALONE_KEY } });
    assert.equal(alone.status, 200);
    const wrong = await fetch(`${sim.base}/gamma/versions`, { headers: { 'Ocp-Apim-Subscription-Key': 'x'.repeat(40) } });
    assert.equal(wrong.status, 401);
    assert.equal((await wrong.json()).code, 'SUBSCRIPTION_KEY_INVALID');
    // The key of an account that goes with a token is not enough alone.
    const keyedAlone = await fetch(`${sim.base}/gamma/versions`, { headers: { 'Ocp-Apim-Subscription-Key': KEY } });
    assert.equal(keyedAlone.status, 401);
    // Nothing at all: a token is asked, as before.
    const nothing = await fetch(`${sim.base}/gamma/versions`);
    assert.equal(nothing.status, 401);
    assert.equal((await nothing.json()).code, 'UNAUTHORIZED');
    // Another provider has no key-only account: a key alone is no credential there.
    const elsewhere = await fetch(`${sim.base}/alpha/versions`, { headers: { 'Ocp-Apim-Subscription-Key': ALONE_KEY } });
    assert.equal((await elsewhere.json()).code, 'UNAUTHORIZED');
    // A sale goes through on the key alone, bookings kept as the account's.
    const offers = await fetch(`${sim.base}/gamma/offers`, {
      method: 'POST',
      headers: { 'Ocp-Apim-Subscription-Key': ALONE_KEY, 'Content-Type': 'application/json;version=3.8.0' },
      body: JSON.stringify(require('./helpers').offerRequest()),
    });
    assert.equal(offers.status, 200);
  } finally {
    await sim.close();
  }
});

test('with a data folder: key_only is kept, and read back', () => {
  const dataDir = tempDir();
  const providers = loadProviders(PROVIDERS_DIR);
  const clientsFile = writeClientsFile(Object.fromEntries(Object.entries(WITH_ALONE).filter(([key]) => providers.has(key))));
  const accounts = createAccounts({ dataDir, providers, clientsFile });
  const stored = JSON.parse(fs.readFileSync(path.join(dataDir, ACCOUNTS_FILE), 'utf8'));
  assert.equal(stored.providers.gamma.find((a) => a.clientId === 'gamma-alone').keyOnly, true);
  assert.equal(stored.providers.gamma.find((a) => a.clientId === 'gamma-keyed').keyOnly, undefined);
  assert.deepEqual([...accounts.keyOnly.get('gamma')], ['gamma-alone']);
  const again = createAccounts({ dataDir, providers, clientsFile });
  assert.deepEqual([...again.keyOnly.get('gamma')], ['gamma-alone']);
  again.remove('gamma', 'gamma-alone');
  assert.equal(again.keyOnly.has('gamma'), false);
});

test('an accounts file naming keyOnly without a key stops the start', () => {
  const dataDir = tempDir();
  const providers = loadProviders(PROVIDERS_DIR);
  fs.writeFileSync(path.join(dataDir, ACCOUNTS_FILE), JSON.stringify({
    format: 1,
    providers: { gamma: [{ clientId: 'gamma-alone', secretSha256: 'a'.repeat(64), createdAt: 0, keyOnly: true }] },
  }));
  assert.throws(() => createAccounts({ dataDir, providers }), ConfigError);
});

