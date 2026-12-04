// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * url-policy.test.js — utils/urlPolicy.js (tracker S5).
 *
 * The whole suite runs with ALLOW_PRIVATE_TARGETS=1 (tests/setup.js), so this
 * file turns it OFF to exercise the policy, and restores it after. DNS is
 * mocked where usableUrlRefusal resolves a host.
 */

jest.mock('node:dns', () => ({ promises: { lookup: jest.fn() } }));
const dns = require('node:dns').promises;
const { storedUrlRefusal, usableUrlRefusal, ipIsPublic, DNS_LOOKUP_TIMEOUT_MS, DNS_RETRY_DELAYS_MS } = require('../../src/utils/urlPolicy');

const PRIOR = process.env.ALLOW_PRIVATE_TARGETS;
beforeEach(() => { process.env.ALLOW_PRIVATE_TARGETS = ''; dns.lookup.mockReset(); });
afterAll(() => { process.env.ALLOW_PRIVATE_TARGETS = PRIOR; });

describe('ipIsPublic', () => {
  test('only public unicast addresses are public', () => {
    // '::ffff:8.8.8.8' is a public v4 mapped into v6 — it must be unwrapped and
    // judged as the v4, not left as the (non-unicast) 'ipv4Mapped' range.
    for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700::1111', '::ffff:8.8.8.8']) expect(ipIsPublic(ip)).toBe(true);
    for (const ip of [
      '127.0.0.1', '10.0.0.1', '10.255.255.255', '172.16.0.1', '172.31.255.1', '192.168.1.1',
      '169.254.169.254', '0.0.0.0', '100.64.0.1', '255.255.255.255', '224.0.0.1',
      '::1', 'fe80::1', 'fc00::1', 'fd12::1', '::', '::ffff:127.0.0.1', '::ffff:10.0.0.1',
      'not-an-ip', '',
    ]) expect(ipIsPublic(ip)).toBe(false);
  });
});

describe('storedUrlRefusal — structural, no DNS', () => {
  test('a public https URL is allowed', () => {
    for (const ok of ['https://api.vendor.com/osdm', 'https://osdm.example.co.uk/v3', 'https://8.8.8.8/x']) {
      expect(storedUrlRefusal(ok, 'endpoint')).toBeNull();
    }
  });

  test.each([
    ['http://api.vendor.com', 'must use https'],
    ['ftp://api.vendor.com', 'must use https'],
    ['https://127.0.0.1/x', 'private, loopback'],
    ['https://10.1.2.3/x', 'private, loopback'],
    ['https://192.168.0.5', 'private, loopback'],
    ['https://169.254.169.254/latest/meta-data', 'private, loopback'],
    ['https://[::1]/x', 'private, loopback'],
    ['https://localhost/x', 'internal host name'],
    ['https://grafana/x', 'internal host name'],
    ['https://oscar:3001/data/other-datafile.json', 'internal host name'],
    ['not a url', 'is not a valid URL'],
    ['https://example.com/#<svg onload=alert(1)>', 'may not hold'],
    ['https://example.com/a"b', 'may not hold'],
    ["https://example.com/a'b", 'may not hold'],
    ['https://example.com/a b', 'may not hold'],
    ['https://example.com/a`b', 'may not hold'],
    ['', 'is empty'],
  ])('refuses %s', (raw, fragment) => {
    const msg = storedUrlRefusal(raw, 'endpoint');
    expect(msg).toContain(fragment);
    expect(msg).toContain('endpoint');
    expect(msg).toContain('public host');
  });

  test('non-string input is refused, not thrown', () => {
    for (const bad of [null, undefined, 7, {}, []]) expect(typeof storedUrlRefusal(bad, 'x')).toBe('string');
  });

  test('ALLOW_PRIVATE_TARGETS=1 lets everything through', () => {
    process.env.ALLOW_PRIVATE_TARGETS = '1';
    for (const raw of ['http://localhost:3001', 'https://127.0.0.1', 'https://grafana/x']) {
      expect(storedUrlRefusal(raw, 'endpoint')).toBeNull();
    }
  });
});

describe('usableUrlRefusal — structural + DNS', () => {
  test('a name that resolves only to public addresses is allowed', async () => {
    dns.lookup.mockResolvedValueOnce([{ address: '93.184.216.34', family: 4 }]);
    expect(await usableUrlRefusal('https://api.vendor.com/osdm', 'endpoint')).toBeNull();
    expect(dns.lookup).toHaveBeenCalledWith('api.vendor.com', { all: true });
  });

  test('a name that resolves to a private address is refused (DNS-rebinding backstop)', async () => {
    dns.lookup.mockResolvedValueOnce([{ address: '10.0.0.5', family: 4 }]);
    const msg = await usableUrlRefusal('https://sneaky.vendor.com', 'endpoint');
    expect(msg).toContain('resolves to a private');
  });

  test('a name where any resolved address is private is refused', async () => {
    dns.lookup.mockResolvedValueOnce([{ address: '8.8.8.8', family: 4 }, { address: '127.0.0.1', family: 4 }]);
    expect(await usableUrlRefusal('https://split.vendor.com', 'endpoint')).toContain('resolves to a private');
  });


  test('the structural check still applies before any DNS', async () => {
    expect(await usableUrlRefusal('http://api.vendor.com', 'endpoint')).toContain('must use https');
    expect(await usableUrlRefusal('https://grafana/x', 'endpoint')).toContain('internal host name');
    expect(dns.lookup).not.toHaveBeenCalled();
  });

  test('a literal public IP needs no DNS', async () => {
    expect(await usableUrlRefusal('https://8.8.8.8/x', 'endpoint')).toBeNull();
    expect(dns.lookup).not.toHaveBeenCalled();
  });

  test('ALLOW_PRIVATE_TARGETS=1 skips the DNS check', async () => {
    process.env.ALLOW_PRIVATE_TARGETS = '1';
    expect(await usableUrlRefusal('https://anything.internal', 'endpoint')).toBeNull();
    expect(dns.lookup).not.toHaveBeenCalled();
  });
});

// #646: a resolver that does not answer must not hold a run without a word.
describe('a DNS lookup that never answers', () => {
  afterEach(() => jest.useRealTimers());

  test('gives up after DNS_LOOKUP_TIMEOUT_MS with its own sentence', async () => {
    jest.useFakeTimers();
    dns.lookup.mockReturnValue(new Promise(() => {}));
    const pending = usableUrlRefusal('https://osdm.example.org/api', 'OSDM endpoint');
    await jest.advanceTimersByTimeAsync(DNS_LOOKUP_TIMEOUT_MS + 1);
    await expect(pending).resolves.toBe(`The name of this OSDM endpoint (osdm.example.org) could not be resolved within ${DNS_LOOKUP_TIMEOUT_MS / 1000} s: the server's DNS is not answering. Try again later.`);
  });

  test('a time-out is not tried again: it has already waited', async () => {
    jest.useFakeTimers();
    dns.lookup.mockReturnValue(new Promise(() => {}));
    const pending = usableUrlRefusal('https://osdm.example.org/api', 'OSDM endpoint');
    await jest.advanceTimersByTimeAsync(DNS_LOOKUP_TIMEOUT_MS + 5000);
    await expect(pending).resolves.toContain('is not answering');
    expect(dns.lookup).toHaveBeenCalledTimes(1);
  });
});

// #1545: on a cluster CoreDNS sends each query to one of its upstreams at
// random, and one upstream refused every query: one run in two was refused,
// told that its endpoint "resolves to a private, loopback or link-local
// address". A failed lookup is now tried again, and said as what it is.
describe('a lookup that fails', () => {
  afterEach(() => jest.useRealTimers());
  const failure = code => Object.assign(new Error('getaddrinfo ' + code + ' osdm.example.org'), { code });
  const PAUSES = DNS_RETRY_DELAYS_MS.reduce((a, b) => a + b, 0);

  async function refusalOf(raw, label) {
    jest.useFakeTimers();
    const pending = usableUrlRefusal(raw, label);
    await jest.advanceTimersByTimeAsync(PAUSES + 1);
    return pending;
  }

  test('is tried again, and a later answer lets the address through', async () => {
    dns.lookup.mockRejectedValueOnce(failure('ENOTFOUND'))
      .mockRejectedValueOnce(failure('EAI_AGAIN'))
      .mockResolvedValueOnce([{ address: '82.117.140.73', family: 4 }]);
    expect(await refusalOf('https://osdm.example.org/v38', 'OSDM endpoint')).toBeNull();
    expect(dns.lookup).toHaveBeenCalledTimes(3);
  });

  test('that never resolves is refused with its own sentence, naming the last code', async () => {
    dns.lookup.mockRejectedValueOnce(failure('EAI_AGAIN'))
      .mockRejectedValueOnce(failure('EAI_AGAIN'))
      .mockRejectedValueOnce(failure('ENOTFOUND'));
    const msg = await refusalOf('https://nowhere.example.org', 'OSDM endpoint');
    expect(msg).toBe('The name of this OSDM endpoint (nowhere.example.org) could not be resolved (ENOTFOUND, 3 tries): check the address, or the server\x27s DNS. Try again later.');
    expect(msg).not.toContain('private');
    expect(dns.lookup).toHaveBeenCalledTimes(DNS_RETRY_DELAYS_MS.length + 1);
  });

  test('an answer with no address is a failure, not an address', async () => {
    dns.lookup.mockResolvedValue([]);
    expect(await refusalOf('https://empty.example.org', 'endpoint')).toContain('could not be resolved (no address, 3 tries)');
  });

  test('names the code only when it is a code, never the error text', async () => {
    dns.lookup.mockRejectedValue(Object.assign(new Error('<b>secret detail</b>'), { code: 'not a <code>' }));
    const msg = await refusalOf('https://odd.example.org', 'endpoint');
    expect(msg).toContain('(lookup failed, 3 tries)');
    expect(msg).not.toMatch(/secret|<b>|<code>/);
  });

  test('a private address found on a later try is still refused', async () => {
    dns.lookup.mockRejectedValueOnce(failure('EAI_AGAIN'))
      .mockResolvedValueOnce([{ address: '10.0.0.5', family: 4 }]);
    expect(await refusalOf('https://sneaky.example.org', 'endpoint')).toContain('resolves to a private');
  });
});
