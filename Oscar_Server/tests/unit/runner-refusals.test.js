// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * runner-refusals.test.js — why a run is not started (worker/runRefusals.js).
 *
 * The refusals were part of worker/runner.js until #1728. Each has its tests
 * where it had them (runner.test.js and the tests of each rule); this file
 * holds what the move added: that runner.js asks the refusals of the new
 * file, and that they are asked in one order, the first one answering.
 */

const fs = require('node:fs');
const path = require('node:path');

const SRC = path.join(__dirname, '../../src/worker');
const NAMES = [
  'refusalBeforeStart', 'refusedRunScope', 'refusedSuspendedEndpoint', 'refusedScenarioCode', 'refusedApiBase',
  'refusedDatafileText', 'refusedFrameworkText', 'refusedOsdmVersion', 'datafileForChecks',
];

describe('the refusals before a run are a file of their own (#1728)', () => {
  const own = require('../../src/worker/runRefusals');
  const runner = require('../../src/worker/runner');
  const source = fs.readFileSync(path.join(SRC, 'runner.js'), 'utf8');

  test('runner.js asks the refusals of worker/runRefusals.js and holds none itself', () => {
    expect(Object.keys(own)).toEqual(NAMES);
    expect(runner.refusedRunScope).toBe(own.refusedRunScope);
    expect(runner.refusedApiBase).toBe(own.refusedApiBase);
    expect(runner.refusedScenarioCode).toBe(own.refusedScenarioCode);
    expect(source).toContain("const { refusalBeforeStart, refusedRunScope, refusedApiBase, refusedScenarioCode, datafileForChecks } = require('./runRefusals');");
    for (const name of NAMES) expect(source).not.toMatch(new RegExp(String.raw`function ${name}\b`));
    // The stage of a run that asks them, and the two other readers of the data file as the checks read it.
    expect(source).toMatch(/const refusal = await refusalBeforeStart\(run\);\s+if \(refusal\) return failRun\(run\.runId, refusal\);/);
    expect(source.match(/await datafileForChecks\(datafilePath\)/g)).toHaveLength(2);
  });

  test('the refusal of a tester\'s own values stays with the stage that ends the run', () => {
    expect(source).toMatch(/function refusedTesterValues\(run\) \{[\s\S]{0,700}return failRun\(run\.runId, reason\);\s+\}/);
    expect(fs.readFileSync(path.join(SRC, 'runRefusals.js'), 'utf8')).not.toMatch(/failRun|logEvent|dbRun|UPDATE /);
  });
});

describe('refusalBeforeStart() asks the refusals in one order, and the first one answers', () => {
  const ORDER = ['scope', 'suspension', 'launcher', 'code', 'endpoint', 'data file', 'framework', 'version'];
  const SAID = {
    scope: 'Run refused: the user who started the run no longer exists.',
    suspension: 'The OSDM endpoint of this company or provider is suspended: an answer meant to attack OSCAR was detected during a run. A Test Manager resumes it on the API Config page once the provider is checked.',
    launcher: 'the launcher says no',
    code: 'The scenario code is not text. Correct the scenario in Test Config, then run it again.',
    endpoint: 'This run was not started. It points nowhere. Ask your Test Manager to set a public https endpoint in API Config.',
    'data file': 'the data file says no',
    framework: 'the framework says no',
    version: 'the version says no',
  };
  const MOCKED = [
    '../../src/db/db', '../../src/api/middleware/auth', '../../src/api/helpers/provider-access', '../../src/utils/intrusion',
    '../../src/worker/launcher', '../../src/utils/urlPolicy', '../../src/services/simulatorAdmin', '../../src/utils/runDatafile',
    '../../src/utils/metrics', '../../src/utils/datafileTemplates', '../../src/utils/storedFramework', '../../src/utils/osdmVersion',
  ];
  afterEach(() => { for (const name of MOCKED) jest.dontMock(name); });

  // The new file with every rule it asks replaced by one that refuses when its name is in `refusing`.
  function refusalsWhere(refusing, asked, told = []) {
    const says = (name, refusal) => { asked.push(name); return refusing.has(name) ? refusal : null; };
    let own;
    jest.isolateModules(() => {
      jest.doMock('../../src/db/db', () => ({
        get: () => { asked.push('scope'); return refusing.has('scope') ? undefined : { id: 'u', company_id: 'c', role: 'test_manager', status: 'active' }; },
      }));
      jest.doMock('../../src/api/middleware/auth', () => ({ normalizeRole: (role) => role }));
      jest.doMock('../../src/api/helpers/provider-access', () => ({ canUseCompany: () => true }));
      jest.doMock('../../src/utils/intrusion', () => ({ endpointSuspension: () => says('suspension', { since: 'then' }) }));
      jest.doMock('../../src/worker/launcher', () => ({ launcherProblem: () => says('launcher', SAID.launcher) }));
      jest.doMock('../../src/utils/urlPolicy', () => ({ usableUrlRefusal: async () => says('endpoint', 'It points nowhere.') }));
      jest.doMock('../../src/services/simulatorAdmin', () => ({ administrationRefusal: () => null }));
      jest.doMock('../../src/utils/runDatafile', () => ({ forChecks: async () => ({ value: Object.freeze({ scenarios: [] }), from: 'memory' }) }));
      jest.doMock('../../src/utils/metrics', () => ({ runDatafileReads: { inc() {} } }));
      jest.doMock('../../src/utils/datafileTemplates', () => ({
        runRefusalFor: (datafile, runner) => { told.push(runner); return says('data file', SAID['data file']); },
        frameworkRunRefusal: () => says('framework', SAID.framework),
      }));
      jest.doMock('../../src/utils/storedFramework', () => ({ storedFramework: () => ({ found: true, value: {} }) }));
      jest.doMock('../../src/utils/osdmVersion', () => ({ versionRefusal: () => says('version', SAID.version) }));
      own = require('../../src/worker/runRefusals');
    });
    return own;
  }
  const runWith = (refusing, userRow = { role: 'test_manager', email: 'tm@example.test' }) => ({
    runRow: { company_id: 'c' }, companyId: 'c', effectiveUserId: 'u',
    scenarioOverride: refusing.has('code') ? 7 : 'A_CODE',
    companyRow: { api_base: 'https://osdm.example/api', datafile_path: __filename },
    userRow,
  });

  test.each(ORDER.map((name, at) => [name, at]))('when "%s" and everything after it refuse, it is the one that answers, and nothing after it is asked', async (name, at) => {
    const refusing = new Set(ORDER.slice(at));
    const asked = [];
    const { refusalBeforeStart } = refusalsWhere(refusing, asked);
    await expect(refusalBeforeStart(runWith(refusing))).resolves.toBe(SAID[name]);
    // The scenario's code is asked of no other module: it is not in the list.
    expect(asked).toEqual(ORDER.slice(0, at + 1).filter((n) => n !== 'code'));
  });

  test('when nothing refuses the run may start, and every rule was asked once', async () => {
    const asked = [];
    const { refusalBeforeStart } = refusalsWhere(new Set(), asked);
    await expect(refusalBeforeStart(runWith(new Set()))).resolves.toBeNull();
    expect(asked).toEqual(ORDER.filter((n) => n !== 'code'));
  });

  test('the data file is checked for the one who runs: a Test Manager for the whole file, anyone else by their address', async () => {
    const told = [];
    const { refusalBeforeStart } = refusalsWhere(new Set(), [], told);
    await refusalBeforeStart(runWith(new Set()));
    await refusalBeforeStart(runWith(new Set(), { role: 'company_user', email: 'tester@example.test' }));
    await refusalBeforeStart(runWith(new Set(), { role: 'TEST_MANAGER', email: 'other@example.test' }));
    expect(told).toEqual([
      { testManager: true, email: 'tm@example.test' },
      { testManager: false, email: 'tester@example.test' },
      { testManager: false, email: 'other@example.test' },
    ]);
  });

  test('a rule that fails is a refusal, never an error: a run whose start throws is not marked failed', async () => {
    const asked = [];
    const own = refusalsWhere(new Set(), asked);
    expect(own.refusedRunScope(null, 'c', 'u')).toBe("Run refused: the run's company could not be checked.");
    await expect(own.refusedDatafileText(__filename, null)).resolves.toBeNull();
    jest.dontMock('../../src/utils/runDatafile');
    let failing;
    jest.isolateModules(() => {
      jest.doMock('../../src/utils/runDatafile', () => ({ forChecks: async () => { throw new Error('unreadable'); } }));
      jest.doMock('../../src/utils/storedFramework', () => ({ storedFramework: () => { throw new Error('unreadable'); } }));
      failing = require('../../src/worker/runRefusals');
    });
    await expect(failing.refusedDatafileText(__filename, { testManager: true })).resolves.toMatch(/^The data file could not be read, so it could not be checked and the run was not started\./);
    await expect(failing.refusedOsdmVersion(__filename, 'A_CODE', 'c')).resolves.toMatch(/^The data file could not be read, so its OSDM version could not be checked/);
    expect(failing.refusedFrameworkText('c')).toMatch(/^The Test Framework could not be read, so it could not be checked and the run was not started\./);
    // A data file that is not there is left to the step that reports it.
    const missing = path.join(__dirname, 'no-such-data-file.json');
    await expect(failing.refusedDatafileText(missing, { testManager: true })).resolves.toBeNull();
    await expect(failing.refusedOsdmVersion(missing, 'A_CODE', 'c')).resolves.toBeNull();
  });
});
