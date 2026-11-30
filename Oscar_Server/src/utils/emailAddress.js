// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * emailAddress.js — which e-mail addresses may enter OSCAR (#1497,
 * maintainer 2026-11-30). Pure.
 *
 * A new address is written in plain characters (ASCII): letters without
 * accent, digits and the signs an address uses. A letter of another
 * alphabet can look like a Latin one, and a person who checks a request for
 * access reads the address with their eyes. A domain with other characters
 * is written in its ASCII form (xn--…), which says what it is.
 *
 * The rule is for an address that comes in: an access request, an
 * invitation, an account made or an address changed by an administrator.
 * The sign-in and the password reset take any address, so that an account
 * made before keeps working.
 */

// Printable ASCII, no space: from "!" to "~".
const PLAIN_RE = /^[\x21-\x7E]+$/;

const NOT_PLAIN = 'email must be written in plain characters (ASCII): no accent, no letter of another alphabet';

/** True for a text written in printable ASCII, without a space. */
function isPlainAddress(text) {
  return typeof text === 'string' && PLAIN_RE.test(text);
}

module.exports = { isPlainAddress, NOT_PLAIN };
