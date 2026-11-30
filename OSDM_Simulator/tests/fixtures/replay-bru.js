// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * replay-bru.js — what tests/replay.test.js runs in place of the Bruno CLI
 * (#1507), named by REPLAY_BRU_JS. It is started as scripts/replay.js starts
 * `bru`: in the collection's folder, with
 *
 *   run <folders> --sandbox=developer --env <name> --env-var name=value …
 *       --reporter-json <file>
 *
 * It does what the replay relies on and nothing of a real run:
 *   - it rewrites the environment file, as `bru` does with the run's variables;
 *   - it loads library-bruno/loaded.js, so that the run's V8 coverage names it;
 *   - it adds how it was called to bru-calls.jsonl, next to the collection;
 *   - it writes a report whose checks name the scenario of `scenario_override`,
 *     and prints a WARNING line naming it.
 *
 * bru-stub.json, next to the collection, says what the test wants:
 * `silent` lists the scenarios whose run writes no report and ends with status
 * 3, `failing` those whose last check fails.
 */

const fs = require('node:fs');
const path = require('node:path');

const args = process.argv.slice(2);
const after = (flag) => args[args.indexOf(flag) + 1];

const vars = {};
args.forEach((arg, i) => {
  if (args[i - 1] !== '--env-var') return;
  const at = arg.indexOf('=');
  vars[arg.slice(0, at)] = arg.slice(at + 1);
});
const code = vars.scenario_override;
const collection = process.cwd();
const root = path.join(collection, '..');
const { silent, failing } = JSON.parse(fs.readFileSync(path.join(root, 'bru-stub.json'), 'utf8'));

fs.writeFileSync(path.join(collection, 'environments', `${after('--env')}.yml`), `# rewritten by the run of ${code}\n`);
require(path.join(collection, 'library-bruno', 'loaded.js'));
const call = {
  code,
  command: args[0],
  folders: args.slice(1, args.indexOf('--sandbox=developer')),
  env: after('--env'),
  vars,
  report: after('--reporter-json'),
  coverage: process.env.NODE_V8_COVERAGE,
};
fs.appendFileSync(path.join(root, 'bru-calls.jsonl'), `${JSON.stringify(call)}\n`);

if (silent.includes(code)) {
  process.stderr.write(`no report for ${code}\n`);
  process.exitCode = 3;
} else {
  const check = (description, passes = true) => ({ description, status: passes ? 'pass' : 'fail' });
  const results = [
    { name: 'Simulator Access Token', skipped: true, testResults: [check('not run')] },
    { name: '01. POST Get Offer', preRequestTestResults: [check(`the request of ${code}`)], postResponseTestResults: [check(`the offer of ${code}`)], testResults: [] },
    { name: '02. POST Booking', postResponseTestResults: [check(`the booking of ${code}`), check('the price', !failing.includes(code))] },
  ];
  fs.writeFileSync(after('--reporter-json'), JSON.stringify([{ iterationIndex: 0, results, summary: {} }]));
  process.stdout.write(`[INFO] not kept\n[WARNING] ${code} warned\n`);
}
