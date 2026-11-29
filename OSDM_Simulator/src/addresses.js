// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * addresses.js — a caller's address, as the limits count it (#1464).
 *
 *   - An IPv4 address as Node gives it on a dual-stack socket
 *     ("::ffff:1.2.3.4") is the IPv4 address.
 *   - An IPv6 caller is counted by its /64: one host has every address of
 *     its /64, so counting each apart would count nothing.
 */

const net = require('node:net');

function plainAddress(address) {
  const text = String(address);
  return text.toLowerCase().startsWith('::ffff:') && text.includes('.') ? text.slice(7) : text;
}

// The first four groups of an IPv6 address, written one way.
function prefix64(address) {
  const text = address.split('%')[0].toLowerCase();
  const cut = text.indexOf('::');
  const groupsOf = (part) => (part === '' ? [] : part.split(':'));
  let groups = groupsOf(text);
  if (cut >= 0) {
    const left = groupsOf(text.slice(0, cut));
    const right = groupsOf(text.slice(cut + 2));
    groups = [...left, ...new Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  }
  const short = (group) => {
    let i = 0;
    while (i < group.length - 1 && group[i] === '0') i += 1;
    return group.slice(i);
  };
  return `${groups.slice(0, 4).map(short).join(':')}::/64`;
}

/** What a limit counts a caller by: its IPv4 address, or its IPv6 /64. */
function callerKey(address) {
  const plain = plainAddress(address);
  return net.isIP(plain.split('%')[0]) === 6 ? prefix64(plain) : plain;
}

/**
 * Addresses listed in a setting, separated by commas or spaces. Each must be
 * an IP address: a host name would be looked up nowhere, and a mistyped one
 * would silently name nothing. Returns { list } or { wrong }.
 */
function listedAddresses(raw, max = 20) {
  const text = String(raw || '').trim();
  if (text === '') return { list: [] };
  const list = text.split(/[\s,]+/).filter(Boolean);
  const wrong = list.filter((a) => net.isIP(a) === 0);
  if (wrong.length > 0) return { wrong: `IP addresses only, not: ${wrong.join(', ')}` };
  if (list.length > max) return { wrong: `at most ${max} addresses` };
  return { list: [...new Set(list.map((a) => a.toLowerCase()))] };
}

module.exports = { plainAddress, callerKey, listedAddresses };
