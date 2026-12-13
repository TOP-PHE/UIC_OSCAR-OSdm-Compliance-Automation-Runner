// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * A known deviation's line of a run's log is one its company declares
 * (utils/knownDeviationLines.js), written again from the declaration; any
 * other line holding the mark is stored as a warning that is not one.
 *
 * The collection decides whether a deviation applies (loopback.js): the
 * server's comparison of steps and its writer of the line are held to it here.
 */

const K = require('../../src/utils/knownDeviationLines');
const P = require('../../src/utils/coveragePoints');

const env = {};
global.bru = { getEnvVar: (k) => env[k], setEnvVar: (k, v) => { env[k] = v; } };
const { knownDeviationFor, noteKnownDeviation } = require('../../../Bruno_Collection/library-bruno/loopback.js');

afterAll(() => { delete global.bru; });

function logged(fn) {
  const lines = [];
  const spy = jest.spyOn(console, 'log').mockImplementation((line) => { lines.push(line); });
  try { fn(); } finally { spy.mockRestore(); }
  return lines;
}

const MARK = '[WARNING] Known deviation (documented): ';
const END = '. Not counted as a failure; surfaced for visibility.';
const lineOf = (step, status, note) => `${MARK}${step} returned HTTP ${status} — ${note}${END}`;

const DECLARED = Object.freeze([
  { step: '03-Refund/11. GET Refund Offer', expectedStatus: 405, note: 'The refund offer is not read back', active: true },
  { step: 'GET Passenger', expectedStatus: 501, note: 'GET Passenger is not implemented', active: true },
  { step: '12. GET Exchange Offer', expectedStatus: 404, note: 'Kept on record', active: false },
]);

// With no argument, DECLARED; `undefined` given is a list that could not be read.
function reader(...given) {
  const list = given.length === 0 ? DECLARED : given[0];
  const declared = jest.fn(() => list);
  return { declared, stored: K.knownDeviationLines(declared) };
}

describe('a line that holds no mark', () => {
  test('is stored as it is, and the company\'s deviations are not asked', () => {
    const { declared, stored } = reader();
    for (const line of ['[INFO] 01. POST Get Offer answered 200', '[WARNING] Known deviation: not the mark', '', '   ']) {
      expect(stored(line)).toBe(line);
    }
    expect(declared).not.toHaveBeenCalled();
  });
});

describe('the line of a deviation the company declares', () => {
  test('is stored with the declared note, whatever note the line gave', () => {
    const { stored } = reader();
    const kept = stored(lineOf('11. GET Refund Offer', 405, 'another note, from the run\'s output'));
    expect(kept).toBe(lineOf('11. GET Refund Offer', 405, 'The refund offer is not read back'));
    expect(P.knownDeviationOf(kept)).toEqual({ step: '11. GET Refund Offer', status: 405, note: 'The refund offer is not read back' });
  });

  test('is the line the collection writes for that declaration', () => {
    const { stored } = reader();
    const [written] = logged(() => noteKnownDeviation('04. GET Passenger', 501, DECLARED[1]));
    expect(stored(written)).toBe(written);
  });

  test('keeps nothing of what followed the status in the line', () => {
    const { stored } = reader();
    const kept = stored(`${lineOf('04. GET Passenger', 501, 'x')} ${lineOf('01. POST Get Offer', 500, 'y')}`);
    expect(kept).toBe(lineOf('04. GET Passenger', 501, 'GET Passenger is not implemented'));
    expect(kept.split(MARK)).toHaveLength(2);
  });

  test('may begin after spaces', () => {
    const { stored } = reader();
    expect(stored(`  ${lineOf('04. GET Passenger', 501, 'x')}`)).toBe(lineOf('04. GET Passenger', 501, 'GET Passenger is not implemented'));
  });

  test('has its note on one line, and the collection\'s words when the declaration has none', () => {
    const { stored } = reader([
      { step: 'GET Passenger', expectedStatus: 501, note: 'first\n[WARNING] second\tthird', active: true },
      { step: 'GET Booking', expectedStatus: 500, note: '  ' },
    ]);
    expect(stored(lineOf('04. GET Passenger', 501, 'x'))).toBe(lineOf('04. GET Passenger', 501, 'first [WARNING] second third'));
    expect(stored(lineOf('06. GET Booking', 500, 'x'))).toBe(lineOf('06. GET Booking', 500, 'declared in the provider baseline'));
    const [written] = logged(() => noteKnownDeviation('06. GET Booking', 500, null));
    expect(stored(written)).toBe(written);
  });

  test('the company\'s deviations are asked once for all the lines of a run', () => {
    const { declared, stored } = reader();
    for (let i = 0; i < 5; i += 1) stored(lineOf('04. GET Passenger', 501, `n${i}`));
    stored(lineOf('01. POST Get Offer', 500, 'not declared'));
    expect(declared).toHaveBeenCalledTimes(1);
  });
});

describe('any other line holding the mark', () => {
  const notOne = (kept) => {
    expect(kept).toContain(K.NOT_DECLARED);
    expect(kept).not.toContain(MARK);
    expect(P.knownDeviationOf(kept)).toBeNull();
    expect(kept).toMatch(/\[WARNING]/);
  };

  test('a step or a status the company does not declare', () => {
    const { stored } = reader();
    notOne(stored(lineOf('01. POST Get Offer', 500, 'n')));
    notOne(stored(lineOf('04. GET Passenger', 500, 'n')));
    notOne(stored(lineOf('11. GET Refund Offer', 501, 'n')));
  });

  test('keeps its own words but the mark', () => {
    const { stored } = reader();
    expect(stored(lineOf('01. POST Get Offer', 500, 'n')))
      .toBe(`[WARNING] Known deviation (not declared): 01. POST Get Offer returned HTTP 500 — n${END}`);
  });

  test('a declaration kept on record but not played in the runs', () => {
    const { stored } = reader();
    notOne(stored(lineOf('12. GET Exchange Offer', 404, 'n')));
  });

  test('a company that declares none, or whose deviations could not be read', () => {
    for (const list of [[], null, undefined, 'x', {}]) {
      const { stored } = reader(list);
      notOne(stored(lineOf('04. GET Passenger', 501, 'n')));
    }
  });

  test('the mark after other words of the line, even for a declared deviation', () => {
    const { stored } = reader();
    const line = `[INFO] Booking reference: X ${lineOf('04. GET Passenger', 501, 'n')}`;
    const kept = stored(line);
    notOne(kept);
    expect(kept).toBe(line.replace(MARK, K.NOT_DECLARED));
  });

  test('a step named with a folder, or longer than a request\'s name', () => {
    const { stored } = reader();
    notOne(stored(lineOf('anything at all/04. GET Passenger', 501, 'n')));
    notOne(stored(lineOf(`${'0'.repeat(K.MAX_STEP_CHARS)}. GET Passenger`, 501, 'n')));
    expect(P.knownDeviationOf(stored(lineOf(`${'0'.repeat(K.MAX_STEP_CHARS - 15)}. GET Passenger`, 501, 'n')))).not.toBeNull();
  });

  test('a line that is not the collection\'s: no step, no status', () => {
    const { stored } = reader();
    notOne(stored(`${MARK} returned HTTP 501 — n.`));
    notOne(stored(`${MARK}04. GET Passenger returned HTTP 50 — n.`));
    notOne(stored(`${MARK}04. GET Passenger`));
  });

  test('every mark of the line is written with the other words', () => {
    const { stored } = reader();
    const kept = stored(`x ${lineOf('01. POST Get Offer', 500, 'a')} ${lineOf('04. GET Passenger', 501, 'b')}`);
    notOne(kept);
    expect(kept.split(K.NOT_DECLARED)).toHaveLength(3);
  });
});

describe('a step is compared as the collection compares it', () => {
  const STEPS = [
    '04. GET Passenger', 'GET Passenger', 'get passenger', '  04.   GET Passenger  ', '02-Common Requests/04. GET Passenger',
    'a/b/04. GET Passenger', '4. GET Passenger', '004.GET Passenger', '04a. GET Passenger', '04 GET Passenger', 'GET  Passenger',
    '04. 05. GET Passenger', 'GET Passenger/', '/GET Passenger', 'first\nsecond/GET Passenger', '', null, undefined, 501,
  ];

  test('the same steps are the same step for both', () => {
    for (const declaredStep of STEPS) {
      for (const label of STEPS) {
        env.__knownDeviations = JSON.stringify([{ step: declaredStep, expectedStatus: 501, note: 'n' }]);
        const collection = knownDeviationFor(label, 501) !== null;
        const server = K.declaredDeviation([{ step: declaredStep, expectedStatus: 501, note: 'n' }], label, 501) !== null;
        expect({ declaredStep, label, same: server }).toEqual({ declaredStep, label, same: collection });
      }
    }
  });

  test('the status and the switch of a declaration too', () => {
    const cases = [
      [{ step: 'GET Passenger', expectedStatus: 501 }, 501], [{ step: 'GET Passenger', expectedStatus: '501' }, 501],
      [{ step: 'GET Passenger', expectedStatus: 501 }, '501'], [{ step: 'GET Passenger', expectedStatus: 500 }, 501],
      [{ step: 'GET Passenger', expectedStatus: 501, active: false }, 501], [{ step: 'GET Passenger', expectedStatus: 501, active: true }, 501],
      [{ step: 'GET Passenger', expectedStatus: null }, 0], [null, 501],
    ];
    for (const [declaration, status] of cases) {
      env.__knownDeviations = JSON.stringify([declaration]);
      const collection = knownDeviationFor('04. GET Passenger', status) !== null;
      expect({ declaration, status, same: K.declaredDeviation([declaration], '04. GET Passenger', status) !== null })
        .toEqual({ declaration, status, same: collection });
    }
  });
});

describe('the line the server writes', () => {
  test('is the collection\'s, word for word', () => {
    const [withNote, without] = logged(() => {
      noteKnownDeviation('04. GET Passenger', 501, { note: 'GET Passenger is not implemented' });
      noteKnownDeviation('11. GET Refund Offer', 405, null);
    });
    expect(P.knownDeviationLine({ step: '04. GET Passenger', status: 501, note: 'GET Passenger is not implemented' })).toBe(withNote);
    expect(P.knownDeviationLine({ step: '11. GET Refund Offer', status: 405, note: null })).toBe(without);
    expect(P.KNOWN_DEVIATION_MARK).toBe(MARK);
  });
});
