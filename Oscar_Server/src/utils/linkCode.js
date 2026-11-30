// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * linkCode.js — the link code of a company (#1491). Pure but for the random
 * draw; api/routes/company-providers.js keeps and looks it up.
 *
 * A company gives its code to another company that tests its OSDM system as
 * one of its providers; that company types it to link the provider (#901).
 * No route lists companies: a company is found by its code only.
 *
 * The code is twelve characters, written in three groups: XXXX-XXXX-XXXX.
 * Its alphabet leaves out what is misread when a code is copied by hand
 * (0 and O, 1 and I and L, U): thirty characters, about 59 bits. It is not a
 * secret that opens anything: a link made with it still waits for the
 * company's own acceptance.
 */

const crypto = require('node:crypto');

const ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
const LENGTH = 12;
const GROUP = 4;
// The alphabet and the length above, written out (a test holds them together).
const BARE_RE = /^[23456789ABCDEFGHJKMNPQRSTVWXYZ]{12}$/;
// What a person may type: the code, with spaces or dashes anywhere, in any case.
const MAX_TYPED = 40;

/** The twelve characters in three groups. */
function grouped(bare) {
  const groups = [];
  for (let at = 0; at < bare.length; at += GROUP) groups.push(bare.slice(at, at + GROUP));
  return groups.join('-');
}

/** A new code, drawn with the system's random source. */
function newLinkCode() {
  let bare = '';
  for (let i = 0; i < LENGTH; i++) bare += ALPHABET[crypto.randomInt(ALPHABET.length)];
  return grouped(bare);
}

/**
 * The code a person typed, as it is kept (upper case, three groups), or null
 * when it is not one: spaces and dashes are left out and the case is not
 * looked at; any other character, or another length, is not a code.
 */
function readLinkCode(typed) {
  if (typeof typed !== 'string' || typed.length > MAX_TYPED) return null;
  let bare = '';
  for (const ch of typed.toUpperCase()) {
    if (ch !== ' ' && ch !== '-') bare += ch;
  }
  return BARE_RE.test(bare) ? grouped(bare) : null;
}

module.exports = { ALPHABET, LENGTH, newLinkCode, readLinkCode };
