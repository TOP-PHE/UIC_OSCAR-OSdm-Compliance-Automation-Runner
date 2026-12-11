/*
Copyright UIC, Union Internationale des Chemins de fer
Licensed under the Apache License, Version 2.0 (the "License");
http://www.apache.org/licenses/LICENSE-2.0
*/

'use strict';

/**
 * stopPlaces.js — whether two stop place references name one stop place
 * (#644; M5 of the #221 review).
 *
 * A provider need not write a stop place as OSCAR asked for it: a UIC station
 * code comes with or without its leading zeros (`urn:uic:stn:005433295` and
 * `urn:uic:stn:5433295`). Every check that sets the place asked against the
 * place answered goes through sameStopPlace(), the one rule of the library:
 *
 *   - the spaces around a reference do not count, nor does its case;
 *   - of a UIC station code (`urn:uic:stn:<digits>`) the leading zeros do not
 *     count; of any other reference every character does;
 *   - a number is read as its digits;
 *   - no reference (nothing, empty text, a value that is neither text nor a
 *     number) is the same place as nothing, another missing reference
 *     included: "no place" is not a place.
 *
 * A reference is the provider's text: the time taken grows with its length,
 * no faster.
 *
 * Pure module that requires nothing, unit-tested in
 * Oscar_Server/tests/unit/bruno-stop-places.test.js.
 */

const UIC_STATION = 'urn:uic:stn:';
const DIGITS = /^\d+$/;
const LEADING_ZEROS = /^0+(?=\d)/;

// A reference as text: text as it is, a number as its digits, '' otherwise.
function textOf(ref) {
  if (typeof ref === 'string') return ref;
  return typeof ref === 'number' && Number.isFinite(ref) ? String(ref) : '';
}

/**
 * What the references of one stop place have in common; '' for no reference.
 * @param {*} ref a stop place reference (StopPlaceRef.stopPlaceRef)
 * @returns {string}
 */
function stopPlaceKey(ref) {
  const text = textOf(ref).trim().toLowerCase();
  if (!text.startsWith(UIC_STATION)) return text;
  const code = text.slice(UIC_STATION.length);
  return DIGITS.test(code) ? UIC_STATION + code.replace(LEADING_ZEROS, '') : text;
}

/**
 * Whether two references name one stop place.
 * @returns {boolean}
 */
function sameStopPlace(a, b) {
  const key = stopPlaceKey(a);
  return key !== '' && key === stopPlaceKey(b);
}

module.exports = { sameStopPlace, stopPlaceKey };
