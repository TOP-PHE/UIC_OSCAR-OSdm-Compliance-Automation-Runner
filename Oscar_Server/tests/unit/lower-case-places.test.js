// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * #1620: the places of a text and of its lower case (utils/lowerCasePlaces.js),
 * shared by a shared run's addresses (#1616, shared-run-view.test.js) and the
 * hosts of an AI analysis's download (ai-analysis-download.test.js), which
 * hold its rule. Here: what neither of them asks.
 */

const { execFileSync } = require('node:child_process');

describe('replacedWhereItIs', () => {
  // In a process of its own: a search that does not end must not hold the run.
  test('a text is given back as it is for a needle that holds nothing', () => {
    const script = `const { replacedWhereItIs } = require(${JSON.stringify(require.resolve('../../src/utils/lowerCasePlaces'))});
      const asked = JSON.parse(process.argv[1]);
      process.stdout.write(JSON.stringify(asked.map((text) => replacedWhereItIs(text, text.toLowerCase(), '', '<x>'))));`;
    const asked = ['abc', 'İabc', ''];
    const out = execFileSync(process.execPath, ['-e', script, JSON.stringify(asked)], { encoding: 'utf8', timeout: 20000 });
    expect(JSON.parse(out)).toEqual(asked);
    // It ended there, so it ends here too.
    const { replacedWhereItIs } = require('../../src/utils/lowerCasePlaces');
    expect(replacedWhereItIs('abc', 'abc', '', '<x>')).toBe('abc');
  });
});
