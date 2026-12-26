// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * aiMask.js — a request or response body as the AI analysis may send it
 * (#827 PR C). Pure.
 *
 * The maintainer's rule (2026-10-18): what a run sends and receives is test
 * data and may be sent, except the personal data of passengers and
 * purchasers and anything about the connection. So:
 *  - the members that hold a person's data are masked wherever they are:
 *    names, date of birth, gender, e-mail, phone, address, documents of
 *    identity, reduction and loyalty cards, and a contact or address object
 *    as a whole;
 *  - connection data never appears: tokens, client ids and secrets,
 *    passwords, the requestor, authorisation; headers are never read at all;
 *    and an address of the web (http…) is replaced, since it names the
 *    provider's host;
 *  - a Problem's title and detail are masked, its code, status and type
 *    kept: they are free text and often quote a passenger's name. A Problem
 *    is known by its code beside a title or a detail, or, since a provider
 *    may give it without its code (#1722), by a status or a type beside a
 *    title or a detail that is a text;
 *  - a passenger's card (OSDM `cards`) keeps its type and issuer, not its
 *    number (#1722);
 *  - long text (a document's content, base64) is replaced by its length.
 * Lists are cut to a few items and the whole is cut to a size: the model
 * needs the shape and the values that matter, not every offer.
 */

const MASK = '<masked>';
const MAX_ITEMS = 3;
const MAX_DEPTH = 10;
const MAX_STRING = 300;
const MAX_SAMPLE_CHARS = 6000;

// Compared lower-case, without "_" or "-".
const PERSONAL = new Set([
  'firstname', 'lastname', 'middlename', 'fullname', 'givenname', 'familyname', 'surname', 'nameprefix', 'namesuffix',
  'dateofbirth', 'birthdate', 'birthday', 'gender', 'sex',
  'email', 'emailaddress', 'mail', 'phone', 'phonenumber', 'mobile', 'mobilenumber', 'fax',
  'address', 'addresses', 'street', 'streetname', 'housenumber', 'postalcode', 'postcode', 'zipcode',
  'contact', 'contacts', 'contactinformation',
  'reductioncards', 'reductioncard', 'cardnumber', 'cardid', 'loyaltycards', 'loyaltycard', 'loyaltynumber',
  'identificationcard', 'identificationnumber', 'identitydocument', 'identitydocuments', 'travelaccount', 'travelaccounts',
  'passportnumber', 'documentnumber', 'nationality', 'customeraccount', 'customernumber', 'companyname', 'taxid', 'vatnumber',
  'personalinformation', 'personaldetails',
]);
const CONNECTION = new Set([
  'token', 'accesstoken', 'refreshtoken', 'idtoken', 'bearer', 'authorization', 'auth', 'apikey', 'key', 'secret',
  'clientid', 'clientsecret', 'password', 'passwd', 'pwd', 'requestor', 'requestorid', 'session', 'sessionid', 'cookie',
  // #1722: the names a gateway in front of a provider gives its key, as a member of a body.
  'subscriptionkey', 'ocpapimsubscriptionkey', 'xapikey',
]);
const PROBLEM_TEXT = new Set(['title', 'detail']);
// What stands beside a Problem's title or detail (RFC 9457, and OSDM's code).
const PROBLEM_MARKS = ['code', 'status', 'type'];
// #1722: the members that hold a passenger's cards, and what of a card is the person's.
const CARD_LISTS = new Set(['cards']);
const CARD_MEMBERS = new Set(['number']);
const NO_MORE = new Set();

const norm = (k) => String(k).toLowerCase().replaceAll(/[_-]/g, '');

// A Problem (RFC 9457) as OSDM gives it, and how much of it is masked.
//  - 'whole': a code that is a text beside a title or a detail. Both are
//    masked, whatever they hold.
//  - 'texts' (#1722): no such code, but a code, a status or a type (a text
//    or a number) beside a title or a detail that is a text. The texts are
//    masked; a title or a detail that is an object is read like any member:
//    a passenger has a type and a detail too, and its detail is an object.
const isMark = (v) => typeof v === 'string' || typeof v === 'number';
const isText = (v) => typeof v === 'string';
function problemOf(o) {
  if (isText(o.code) && (Object.hasOwn(o, 'title') || Object.hasOwn(o, 'detail'))) return 'whole';
  if ((isText(o.title) || isText(o.detail)) && PROBLEM_MARKS.some((k) => isMark(o[k]))) return 'texts';
  return '';
}
const problemText = (problem, n, v) => PROBLEM_TEXT.has(n) && (problem === 'whole' || (problem === 'texts' && isText(v)));

function maskString(s) {
  if (/^https?:\/\//i.test(s.trim())) return '<url>';
  if (s.length > MAX_STRING) return `<${s.length} characters>`;
  return s;
}

// A list: its first items, masked, and how many more there were. `also`
// names members to mask in the items that are objects.
function maskList(list, depth, also) {
  const shown = list.slice(0, MAX_ITEMS).map((v) => maskValue(v, depth + 1, also));
  if (list.length > MAX_ITEMS) shown.push(`<${list.length - MAX_ITEMS} more>`);
  return shown;
}

// An object: each member masked by its name, or by what it holds. `also`
// names members masked in this object beside those masked everywhere.
function maskObject(object, depth, also) {
  const problem = problemOf(object);
  const out = {};
  for (const [k, v] of Object.entries(object)) {
    const n = norm(k);
    const hidden = PERSONAL.has(n) || CONNECTION.has(n) || also.has(n) || problemText(problem, n, v);
    if (hidden) out[k] = v === null ? null : MASK;
    else out[k] = maskValue(v, depth + 1, CARD_LISTS.has(n) ? CARD_MEMBERS : NO_MORE);
  }
  return out;
}

function maskValue(value, depth, also = NO_MORE) {
  if (depth > MAX_DEPTH) return '<…>';
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'string') return maskString(value);
  if (Array.isArray(value)) return maskList(value, depth, also);
  if (typeof value === 'object') return maskObject(value, depth, also);
  return null;
}

/**
 * A body as stored by a run (text), masked: the JSON value, or a sentence
 * when it is not JSON; null when there is none. Cut to MAX_SAMPLE_CHARS of
 * JSON, in which case `{ cut: true, start: "<first characters>" }`.
 */
function maskBody(text) {
  if (text === null || text === undefined || text === '') return null;
  let value;
  try { value = JSON.parse(String(text)); } catch { return `<not JSON, ${String(text).length} characters>`; }
  const masked = maskValue(value, 0);
  const json = JSON.stringify(masked);
  if (json.length <= MAX_SAMPLE_CHARS) return masked;
  return { cut: true, start: json.slice(0, MAX_SAMPLE_CHARS) };
}

module.exports = { maskBody, maskValue, MASK, MAX_SAMPLE_CHARS, PERSONAL, CONNECTION };
