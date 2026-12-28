// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * A certificate for a test's own TLS server on the loopback address, made
 * when the test runs: a key pair of a moment and a certificate that key
 * signs itself, valid for one day and for 127.0.0.1 only. No key is kept in
 * the repository.
 *
 * Node makes keys and signatures but no certificate, so the certificate is
 * written here as what it is: X.509 version 3 in DER, each element a tag, a
 * length and a value.
 *
 * trust(cert) adds it to what this process's TLS clients trust when they
 * name no authority of their own, and answers the function that puts the
 * list back. The list is the process's, not the test file's: call what it
 * answers in afterAll.
 */

const crypto = require('node:crypto');
const tls = require('node:tls');

function lengthOf(n) {
  if (n < 0x80) return Buffer.from([n]);
  if (n < 0x100) return Buffer.from([0x81, n]);
  return Buffer.from([0x82, n >> 8, n & 0xff]);
}

function der(tag, ...parts) {
  const value = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag]), lengthOf(value.length), value]);
}

const sequence = (...parts) => der(0x30, ...parts);
const objectId = hex => der(0x06, Buffer.from(hex, 'hex'));
const bitString = bytes => der(0x03, Buffer.from([0]), bytes);
// "261228101500Z": the form of a date before 2050.
const utcTime = date => der(0x17, Buffer.from(`${date.toISOString().replaceAll(/[-:T]/g, '').slice(2, 14)}Z`));

const ECDSA_WITH_SHA256 = sequence(objectId('2a8648ce3d040302'));
const COMMON_NAME = '550403';
const SUBJECT_ALT_NAME = '551d11';
const IP_ADDRESS = 0x87;

function nameOf(commonName) {
  return sequence(der(0x31, sequence(objectId(COMMON_NAME), der(0x0c, Buffer.from(commonName, 'utf8')))));
}

/** { key, cert }, both PEM: a certificate for `ip`, signed by its own key. */
function selfSigned({ ip = '127.0.0.1', commonName = 'OSCAR test mail server', now = new Date() } = {}) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const serial = crypto.randomBytes(8);
  serial[0] = (serial[0] & 0x7f) | 0x01;
  const name = nameOf(commonName);
  const names = sequence(der(IP_ADDRESS, Buffer.from(ip.split('.').map(Number))));
  const tbs = sequence(
    der(0xa0, der(0x02, Buffer.from([2]))),
    der(0x02, serial),
    ECDSA_WITH_SHA256,
    name,
    sequence(utcTime(new Date(now.getTime() - 3600_000)), utcTime(new Date(now.getTime() + 24 * 3600_000))),
    name,
    publicKey.export({ type: 'spki', format: 'der' }),
    der(0xa3, sequence(sequence(objectId(SUBJECT_ALT_NAME), der(0x04, names)))),
  );
  const certificate = sequence(tbs, ECDSA_WITH_SHA256, bitString(crypto.sign('sha256', tbs, privateKey)));
  const lines = certificate.toString('base64').match(/.{1,64}/g).join('\n');
  return {
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    cert: `-----BEGIN CERTIFICATE-----\n${lines}\n-----END CERTIFICATE-----\n`,
  };
}

/** Trusts `cert` in this process, and answers the function that ends it. */
function trust(cert) {
  if (typeof tls.setDefaultCACertificates !== 'function') {
    throw new Error('tls.setDefaultCACertificates() is missing: this test needs Node 24.5 or later');
  }
  const before = tls.getCACertificates('default');
  tls.setDefaultCACertificates([...before, cert]);
  return () => tls.setDefaultCACertificates(before);
}

module.exports = { selfSigned, trust };
