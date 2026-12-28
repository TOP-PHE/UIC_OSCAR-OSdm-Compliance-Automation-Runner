// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * runRefusals.js — why a run is not started
 *
 * Before a run's token is asked for and before its environment file is
 * written, the runner asks whether the run may start at all.
 * refusalBeforeStart() asks each refusal in turn and gives the first one's
 * sentence, written for the person who started the run, or null: the run's
 * company and its member, an endpoint that is suspended, the launcher's
 * settings, the scenario's code, the OSDM endpoint, text of the data file or
 * of the Test Framework that the test engine would fill in, the OSDM
 * version.
 *
 * datafileForChecks() is the data file as these checks read it; the runner
 * reads it the same way for a run's time limit and its versions.
 *
 * It was part of runner.js until #1728 and moved as it was. A refusal never
 * throws: a run whose start throws is never marked FAILED. The refusal of a
 * tester's own values (refusedTesterValues()) stays in runner.js, as it
 * ends the run itself.
 */

const fs = require('node:fs');
const { get } = require('../db/db');
const runDatafile = require('../utils/runDatafile');
const { storedFramework } = require('../utils/storedFramework');
const metrics = require('../utils/metrics');
const { launcherProblem } = require('./launcher');
const { canUseCompany } = require('../api/helpers/provider-access');
const { normalizeRole } = require('../api/middleware/auth');
const { runRefusalFor, frameworkRunRefusal } = require('../utils/datafileTemplates');
const { usableUrlRefusal } = require('../utils/urlPolicy');
const { administrationRefusal } = require('../services/simulatorAdmin');
const { versionRefusal } = require('../utils/osdmVersion');
const { endpointSuspension } = require('../utils/intrusion');

// The same lines as in runner.js, which keeps them for the files it reads itself.
/** Non-throwing async equivalent of fs.existsSync(). */
async function fsExists(p) {
  try { await fs.promises.access(p); return true; } catch { return false; }
}

// ── Scenario codes that are not run ──────────────────────────────────────────
// Returns the reason, as a sentence for the person who started the run, or
// null when the code may run. No code at all (null, '') is not refused: that
// is a run of the datafile's own list.
//
// A code holding "{{". Escaping keeps a code from adding to the environment
// file, but Bruno then fills in {{...}} in a value when a script reads it
// (bru.getEnvVar), and {{process.env.OSCAR_ACCESS_TOKEN}} is the token of
// whoever started the run. The collection would print that "code" as not
// found, in a run log every member of the company can read; {{requestor}}
// could even make it name a colleague's private scenario. Bruno has no way to
// write "{{" literally.
//
// A code that is not text. It is whatever JSON was stored; an object without a
// usable toString() made String() throw here, and a run that throws stays
// RUNNING in the database.
function refusedScenarioCode(code) {
  if (code === null || code === undefined || code === '') return null;
  if (typeof code !== 'string') {
    return 'The scenario code is not text. Correct the scenario in Test Config, then run it again.';
  }
  if (code.includes('{{')) {
    return 'The scenario code contains "{{", which the test engine would replace with the value of a variable. Rename the scenario in Test Config, then run it again.';
  }
  return null;
}

// The same question for the text of the datafile (tracker NEW-10). The rule and
// its reasons are in utils/datafileTemplates.js; in short, the collection hands
// the WHOLE datafile to Bruno before every run, so a template anywhere in it is
// filled in with the variables of whoever runs anything. Returns the reason,
// or null when the run may go on. `runner` says whose run it is: a Test Manager
// is told every place, a tester only the places they can see in Test Config.
//
// A datafile that is missing is left to the step that already reports it. One
// that is there but cannot be read refuses the run: starting it would mean
// starting it unchecked.
// The data file as the run's checks read it (#1235): parsed and frozen, read
// once per version of the file and shared by the runs that start meanwhile.
// Each check only reads it.
async function datafileForChecks(datafilePath) {
  const { value, from } = await runDatafile.forChecks(datafilePath);
  try { metrics.runDatafileReads.inc({ use: 'checks', from }); } catch { /* a metric never stops a run */ }
  return value;
}

async function refusedDatafileText(datafilePath, runner) {
  if (!datafilePath || !(await fsExists(datafilePath))) return null;
  // The check is inside the `try` on purpose: a run whose executeRun throws is
  // never marked FAILED, so whatever goes wrong here has to end as a refusal.
  try {
    const datafile = await datafileForChecks(datafilePath);
    // #1726: the file is walked once for a person while it is the same file.
    return runRefusalFor(datafile, runner);
  } catch {
    return 'The data file could not be read, so it could not be checked and the run was not started. Try again; if it happens again, ask your Test Manager to check the data file.';
  }
}

// The run's copy of the data file takes values from the Test Framework, so a
// framework holding "{{" refuses the run like a data file does.
function refusedFrameworkText(companyId) {
  try {
    // #1726: the framework kept for its stored text; the run's checks only read it.
    const framework = storedFramework(companyId);
    if (!framework.found) return null;
    return frameworkRunRefusal(framework.value);
  } catch {
    return 'The Test Framework could not be read, so it could not be checked and the run was not started. Try again; if it happens again, ask your Test Manager to check the Test Framework.';
  }
}

// #785: the OSDM version the scenario runs with (its own, else the Test
// Framework's) goes in every request's Content-Type; a run with one that is
// not a version is refused before anything is sent. A data file that cannot
// be read was already refused above; a missing one is left as it is.
async function refusedOsdmVersion(datafilePath, scenarioCode, companyId) {
  if (!datafilePath || !scenarioCode || !(await fsExists(datafilePath))) return null;
  try {
    const datafile = await datafileForChecks(datafilePath);
    let framework = {};
    try {
      const stored = storedFramework(companyId);
      framework = stored.found ? stored.value : {};
    } catch { framework = {}; }
    return versionRefusal(datafile, scenarioCode, framework.osdmVersion);
  } catch {
    return 'The data file could not be read, so its OSDM version could not be checked and the run was not started. Try again; if it happens again, ask your Test Manager to check the data file.';
  }
}

// S5: a run sends every OSDM request to the company api_base. Refuse to start
// one aimed at a non-public target (loopback, the private network, a Docker
// service name) before a token is resolved — with DNS, so a name that resolves
// inward is caught too. A company with no api_base yet is left to the step that
// already reports it. ALLOW_PRIVATE_TARGETS turns this off for a dev/self-host.
async function refusedApiBase(apiBase) {
  if (!apiBase) return null;
  if (String(apiBase).includes('{{')) {
    return 'This run was not started: the OSDM endpoint (API Config) contains "{{", which the test engine would replace with the value of a variable in every request. Ask your Test Manager to enter the address itself.';
  }
  // The administration path of the registered simulator is no OSDM endpoint:
  // one stored before that rule starts no run either.
  const reserved = administrationRefusal(apiBase, 'OSDM endpoint (API Config)');
  if (reserved) return `This run was not started. ${reserved}`;
  const refusal = await usableUrlRefusal(apiBase, 'OSDM endpoint (API Config)');
  if (!refusal) return null;
  if (refusal.includes('could not be resolved')) return `This run was not started. ${refusal}`;
  return `This run was not started. ${refusal} Ask your Test Manager to set a public https endpoint in API Config.`;
}

// ── Run, endpoint and credentials of one company (#540) ──────────────────────
// The endpoint is the run's company's (companyRow.api_base) and the credentials
// are the user's for that company (credentialsFor), so both follow the company
// the job names. This checks that the job's company is the run's own, and that
// a member who started it may still act in it: a tester whose access to a
// provider was withdrawn while the run was queued is not sent there. Platform
// users are not tenant members and keep the path they had. Returns a refusal
// sentence, or null. Never throws: a thrown executeRun leaves the run unmarked.
// An endpoint suspended after an intrusion attempt takes no run until a Test
// Manager resumes it (utils/intrusion.js); runs queued before are refused here.
function refusedSuspendedEndpoint(companyId) {
  return endpointSuspension(companyId)
    ? 'The OSDM endpoint of this company or provider is suspended: an answer meant to attack OSCAR was detected during a run. A Test Manager resumes it on the API Config page once the provider is checked.'
    : null;
}

function refusedRunScope(runRow, companyId, userId) {
  try {
    if (runRow.company_id !== companyId) return 'Run refused: the run does not belong to the company it was queued for.';
    const user = get('SELECT id, company_id, role, status FROM users WHERE id = ?', [userId]);
    if (!user) return 'Run refused: the user who started the run no longer exists.';
    const member = { id: user.id, companyId: user.company_id, role: normalizeRole(user.role) };
    if (member.role === 'administrator') return 'Run refused: an administrator does not run tests on a company.';
    // A Company API account suspended after it queued runs (#1342) starts none of them.
    if (member.role === 'api_client' && user.status !== 'active') return 'Run refused: the Company API account that asked for the run is suspended.';
    if (!canUseCompany(member, companyId)) return 'Run refused: the user who started the run may no longer use this company.';
    return null;
  } catch {
    return 'Run refused: the run\'s company could not be checked.';
  }
}

// 2b. Some runs are not started: because of the scenario's code (tracker
//     NEW-02, second half) or of text in the datafile (NEW-10). The run
//     stops here: before a token is asked for, before the environment file
//     is written, before anything is started.
async function refusalBeforeStart({ runRow, companyId, effectiveUserId, scenarioOverride, companyRow, userRow }) {
  return refusedRunScope(runRow, companyId, effectiveUserId)
    || refusedSuspendedEndpoint(companyId)
    || launcherProblem()
    || refusedScenarioCode(scenarioOverride)
    || await refusedApiBase(companyRow.api_base)
    || await refusedDatafileText(companyRow.datafile_path, { testManager: userRow.role === 'test_manager', email: userRow.email })
    || refusedFrameworkText(companyId)
    || await refusedOsdmVersion(companyRow.datafile_path, scenarioOverride, companyId);
}

module.exports = {
  refusalBeforeStart, refusedRunScope, refusedSuspendedEndpoint, refusedScenarioCode, refusedApiBase,
  refusedDatafileText, refusedFrameworkText, refusedOsdmVersion, datafileForChecks,
};
