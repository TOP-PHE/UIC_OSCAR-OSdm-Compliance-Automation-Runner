// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * email-address.test.js — which e-mail addresses may enter OSCAR (#1497):
 * the rule, and the four places an address comes in by. The forms are
 * integration/public-forms.test.js.
 */

const fs = require('node:fs');
const path = require('node:path');
const { isPlainAddress, NOT_PLAIN } = require('../../src/utils/emailAddress');

// Letters this file names by their number, so that none is typed by mistake.
const E_ACUTE = String.fromCodePoint(0xE9);
const U_UMLAUT = String.fromCodePoint(0xFC);
const CYRILLIC_A = String.fromCodePoint(0x430);
const GREEK_OMICRON = String.fromCodePoint(0x3BF);
const FULLWIDTH_A = String.fromCodePoint(0xFF41);
const ZERO_WIDTH_SPACE = String.fromCodePoint(0x200B);

describe('an address written in plain characters', () => {
  test('letters without accent, digits and the signs an address uses', () => {
    for (const address of ['patrick.heuguet@trackonpath.example', 'TM-test_2+x@oebb.example', 'a@b.co', 'o\'brien@example.org',
      'tm@xn--socit-esab.example', 'first.last%dept@example.org']) {
      expect(isPlainAddress(address)).toBe(true);
    }
  });

  test('an accent, a letter of another alphabet, a space or a hidden character is not', () => {
    const not = [
      `ren${E_ACUTE}@example.org`, `m${U_UMLAUT}ller@bahn.example`, `tm@soci${E_ACUTE}t${E_ACUTE}.example`,
      `tm@ex${CYRILLIC_A}mple.org`, `tm@example.c${GREEK_OMICRON}m`, `${FULLWIDTH_A}dmin@example.org`,
      `tm${ZERO_WIDTH_SPACE}@example.org`, 'a b@example.org', 'tm@example.org\n', '\ttm@example.org', '',
    ];
    for (const address of not) expect(isPlainAddress(address)).toBe(false);
    for (const value of [undefined, null, 12, {}, ['tm@example.org']]) expect(isPlainAddress(value)).toBe(false);
  });

  test('the look-alike is told from the address it imitates', () => {
    const real = 'tm@example.org';
    const fake = `tm@ex${CYRILLIC_A}mple.org`;
    expect(fake).not.toBe(real);
    expect(fake).toHaveLength(real.length);
    expect([isPlainAddress(real), isPlainAddress(fake)]).toEqual([true, false]);
  });

  test('the refusal says what to write', () => {
    expect(NOT_PLAIN).toBe('email must be written in plain characters (ASCII): no accent, no letter of another alphabet');
  });
});

describe('where an address comes in', () => {
  const read = (file) => fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'api', 'routes', file), 'utf8');
  const CHAIN = ".isEmail().withMessage('email must be a valid address')\n      .custom(isPlainAddress).withMessage(NOT_PLAIN)";
  const count = (text, part) => text.split(part).length - 1;

  test('the access request and the first platform account', () => {
    expect(count(read('auth.js'), CHAIN)).toBe(2);
  });

  test('an invitation by an administrator, and by a Test Manager', () => {
    expect(count(read('admin.js'), CHAIN)).toBe(1);
    expect(count(read('company-users.js'), CHAIN)).toBe(1);
  });

  test('an address an administrator changes; the account\'s own, sent back as it is, passes', () => {
    expect(read('admin.js')).toContain('if (lowerEmail !== String(user.email).toLowerCase() && !isPlainAddress(lowerEmail)) {');
  });

  test('the sign-in and the password reset take any address: an account made before keeps working', () => {
    const auth = read('auth.js');
    const chainOf = (route) => auth.slice(auth.indexOf(`router.post('${route}'`), auth.indexOf('(req, res) => {', auth.indexOf(`router.post('${route}'`)));
    for (const route of ['/login', '/password-reset/request']) {
      expect(chainOf(route)).toContain('.isEmail()');
      expect(chainOf(route)).not.toContain('isPlainAddress');
    }
  });
});
