// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * urlPolicy.js — where a run or a token fetch is allowed to go (tracker S5,
 * v1.11.211).
 *
 * Two fields a company's members control become outbound requests the server,
 * or the Bruno child, makes: `companies.api_base` (every OSDM request of every
 * run) and a tester's `users.token_url` (the OAuth token fetch). Neither was
 * checked. A `token_url` of `http://127.0.0.1:3001/…`, or an `api_base` of
 * `http://grafana:3000`, turned the server into a request-forgery tool that
 * reaches loopback, the private network and the Docker service mesh, and the
 * reply (a token, another service's page) comes back in the run log or the
 * token error. S8 removed the loopback *trust* on the two OSCAR routes; this
 * stops the request being aimed at an internal address at all.
 *
 * The rule: a target must be `https` and resolve to a public (`unicast`)
 * address. Blocked are loopback, private (RFC 1918), link-local (incl. the
 * cloud metadata address 169.254.169.254), unique-local, carrier-grade NAT,
 * the unspecified / broadcast / multicast / reserved ranges, and any bare
 * single-label host name (a Docker service name, `localhost`). IP ranges are
 * classified by `ipaddr.js`, not by hand.
 *
 * `ALLOW_PRIVATE_TARGETS=1` turns the whole policy off, for a self-hosted or
 * development box whose providers sit on `http://localhost` or the LAN. It is
 * read at call time, so a deployment can set it without a restart and a test
 * can scope it.
 *
 * Two entry points:
 *   - `storedUrlRefusal(raw, label)` — synchronous, structural only (scheme and
 *     host shape). For the save/PATCH routes: a fast, deterministic 400 with no
 *     DNS in the request path. Returns a sentence, or null when allowed.
 *   - `usableUrlRefusal(raw, label)` — async, structural + a DNS lookup of the
 *     host, so a name that resolves to a private address is caught too (the
 *     backstop for values stored before this policy, and for DNS that points
 *     inward). For the use sites: the token fetch, the server's OSDM calls, and
 *     the start of a run. Returns a sentence, or null.
 */

const dns = require('node:dns').promises;
const net = require('node:net');
const ipaddr = require('ipaddr.js');

function allowPrivate() {
  const v = String(process.env.ALLOW_PRIVATE_TARGETS || '').toLowerCase();
  return v === '1' || v === 'true' || v === 'yes';
}

// url.hostname keeps the brackets on an IPv6 literal ("[::1]"); strip them so
// net.isIP / the DNS lookup see the bare address.
const hostOf = url => url.hostname.replace(/^\[|\]$/g, '');

// A literal IP is public when ipaddr.js calls it 'unicast'. An IPv4-mapped
// IPv6 address (::ffff:10.0.0.1) is unwrapped first, or the mapping would hide
// a private v4 behind a v6 that looks unicast.
function ipIsPublic(ip) {
  let addr;
  try { addr = ipaddr.parse(ip); } catch { return false; }
  if (addr.kind() === 'ipv6' && addr.isIPv4MappedAddress()) addr = addr.toIPv4Address();
  return addr.range() === 'unicast';
}

// Characters no endpoint address needs, and which could break out of a page
// or a file it is written into.
const UNSAFE_URL_CHARS = /[<>"'`\\\u0000-\u0020\u007f]|\s/;

// Structural check. Returns null when allowed, else a short reason (no value).
function structuralReason(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') return 'is empty';
  let url;
  try { url = new URL(raw.trim()); } catch { return 'is not a valid URL'; }
  // An address is shown on pages and written into files: no markup, quote,
  // space or control character, wherever ALLOW_PRIVATE_TARGETS is set or not.
  if (UNSAFE_URL_CHARS.test(raw.trim())) return 'holds a character an address may not hold (< > " \' ` \\, a space or a control character)';
  if (allowPrivate()) return null;
  if (url.protocol !== 'https:') return 'must use https';
  const host = hostOf(url);
  if (net.isIP(host)) {
    if (!ipIsPublic(host)) return 'points at a private, loopback or link-local address';
  } else if (!host.includes('.')) {
    return 'points at an internal host name (no public domain)';  // "localhost", "grafana", …
  }
  return null;
}

// What a lookup of the host gives: `{ addrs }`, `{ timedOut: true }`, or
// `{ failed: <the lookup's error code> }`. A name that will not resolve is
// blocked by the caller: a usable target has to resolve, and failing open here
// would defeat the point. But it is said as what it is, not as a private
// address (#1545).
//
// A failed lookup is tried again (DNS_RETRY_DELAYS_MS): a resolver may refuse
// one query and answer the next. On a cluster, CoreDNS sends each query to one
// of its upstreams at random, and one that refused every query made one run in
// two of a batch fail. A time-out is not tried again: it has already waited.
async function lookupOf(host) {
  let failed;
  for (const pause of [0, ...DNS_RETRY_DELAYS_MS]) {
    if (pause) await new Promise(resolve => setTimeout(resolve, pause));
    try {
      const addrs = await lookupWithin(host, DNS_LOOKUP_TIMEOUT_MS);
      if (addrs.length > 0) return { addrs };
      failed = 'no address';
    } catch (err) {
      if (err?.code === 'DNS_TIMEOUT') return { timedOut: true };
      failed = codeOf(err);
    }
  }
  return { failed };
}

// The lookup's error code (ENOTFOUND, EAI_AGAIN…) as a word, never its message.
const codeOf = err => (/^[A-Z][A-Z0-9_]{1,30}$/.test(String(err?.code || '')) ? err.code : 'lookup failed');

// A lookup has no time limit of its own: with a resolver that does not
// answer, a run waits without a word before it has even started. Give up
// after a few seconds instead, and say so.
const DNS_LOOKUP_TIMEOUT_MS = 10000;
const DNS_RETRY_DELAYS_MS = Object.freeze([500, 1500]);
function lookupWithin(host, ms) {
  let timer;
  const late = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error(`DNS lookup of ${host} timed out`), { code: 'DNS_TIMEOUT' })), ms);
  });
  return Promise.race([dns.lookup(host, { all: true }), late]).finally(() => clearTimeout(timer));
}

const what = label => label || 'address';

/** The sentence to refuse a stored value (structural only), or null. */
function storedUrlRefusal(raw, label) {
  const reason = structuralReason(raw);
  return reason ? `This ${what(label)} ${reason}. It must be an https address on a public host.` : null;
}

/** The sentence to refuse a value about to be used (structural + DNS), or null. */
async function usableUrlRefusal(raw, label) {
  const reason = structuralReason(raw);
  if (reason) return `This ${what(label)} ${reason}. It must be an https address on a public host.`;
  if (allowPrivate()) return null;
  const host = hostOf(new URL(raw.trim()));
  // A literal IP passed the structural check, which refuses a private one.
  if (net.isIP(host)) return null;
  const found = await lookupOf(host);
  if (found.timedOut) {
    return `The name of this ${what(label)} (${host}) could not be resolved within ${DNS_LOOKUP_TIMEOUT_MS / 1000} s: the server's DNS is not answering. Try again later.`;
  }
  if (found.failed) {
    return `The name of this ${what(label)} (${host}) could not be resolved (${found.failed}, ${DNS_RETRY_DELAYS_MS.length + 1} tries): check the address, or the server's DNS. Try again later.`;
  }
  if (!found.addrs.every(a => ipIsPublic(a.address))) {
    return `This ${what(label)} resolves to a private, loopback or link-local address. It must be an https address on a public host.`;
  }
  return null;
}

// What the server says at its start while the policy is off (#1371).
const PRIVATE_TARGETS_WARNING = "ALLOW_PRIVATE_TARGETS is on: OSCAR's outbound calls (a provider's endpoint and token URL, an AI service, "
  + "the simulator's administration) are not kept to public https addresses. It is meant for a development PC or for providers "
  + 'on a private network: remove it from the server\'s environment otherwise.';

module.exports = { storedUrlRefusal, usableUrlRefusal, ipIsPublic, allowPrivate, DNS_LOOKUP_TIMEOUT_MS, DNS_RETRY_DELAYS_MS, PRIVATE_TARGETS_WARNING };
