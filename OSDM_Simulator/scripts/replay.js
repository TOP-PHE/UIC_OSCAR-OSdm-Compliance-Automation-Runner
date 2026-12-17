// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * replay.js — run every scenario of the simulator's data file with `bru`,
 * standalone, and record what each run checked (#611).
 *
 *   node scripts/replay.js record before   [CODE ...]   → replay/before.json
 *   node scripts/replay.js record after    [CODE ...]   → replay/after.json
 *   node scripts/replay.js compare                       before.json vs after.json
 *   node scripts/replay.js coverage                      library-bruno lines run
 *   node scripts/replay.js catalogue                     scenario_catalogue.json vs after.json
 *   node scripts/replay.js describe                      after.json → Documentation/Test_Coverage/OSCAR - Checks by scenario.md
 *
 * Needs: the simulator listening (REPLAY_SIM_BASE, default
 * http://127.0.0.1:3002), the repository root served over HTTP
 * (REPLAY_DATA_URL, default http://localhost:8080/Bruno_Collection/data_base/simulator_datafile.json),
 * the Bruno CLI at the version OSCAR pins, and `clients.json` next to
 * server.js. The CLI is run with this Node, from REPLAY_BRU_JS when set, else
 * from Oscar_Server/bruno-cli (after `npm ci` there), else from the global
 * install next to this Node. Each scenario runs on the provider of its version; the
 * environment file `bru` rewrites is put back after each run.
 *
 * Everything is written under OSDM_Simulator/replay/ (ignored by git), under
 * fixed names: nothing from the command line becomes a path. The places are
 * those of the repository this file is in; the functions take them as a value
 * so that tests/replay.test.js can run them in a tree of its own (#1507).
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { fileURLToPath } = require('node:url');
const { providerOf, recordOf, compareRecordings, ranInNeither, lineCoverage, catalogueDrift, describeRecording } = require('./replay-lib');

// Every place the script reads or writes, from the root of a repository.
function placesOf(root) {
  const collection = path.join(root, 'Bruno_Collection');
  const simulator = path.join(root, 'OSDM_Simulator');
  const out = path.join(simulator, 'replay');
  return {
    root,
    collection,
    dataFile: path.join(collection, 'data_base', 'simulator_datafile.json'),
    catalogueFile: path.join(collection, 'data_base', 'scenario_catalogue.json'),
    checksDocument: path.join(root, 'Documentation', 'Test_Coverage', 'OSCAR - Checks by scenario.md'),
    envFile: path.join(collection, 'environments', 'OTST_Simulator_Env.yml'),
    library: path.join(collection, 'library-bruno'),
    versionFile: path.join(collection, 'VERSION'),
    clientsFile: path.join(simulator, 'clients.json'),
    packageFile: path.join(simulator, 'package.json'),
    out,
    runs: path.join(out, 'runs'),
    coverage: path.join(out, 'coverage'),
    recordings: { before: path.join(out, 'before.json'), after: path.join(out, 'after.json') },
    // What each recording was made from, written next to it.
    about: { before: path.join(out, 'before.about.json'), after: path.join(out, 'after.about.json') },
  };
}

// The command's own places: the repository this file is in.
const PLACES = placesOf(path.join(__dirname, '..', '..'));
const FOLDERS = ['00-Access Token', '01-System Infos Requests', '02-Common Requests', '03-Refund', '04-Exchange'];
const SIM_BASE = process.env.REPLAY_SIM_BASE || 'http://127.0.0.1:3002';
const DATA_URL = process.env.REPLAY_DATA_URL || 'http://localhost:8080/Bruno_Collection/data_base/simulator_datafile.json';

// The CLI's own script, run with this Node rather than looked up on the PATH.
function bruScript(root = PLACES.root) {
  const cli = path.join('node_modules', '@usebruno', 'cli', 'bin', 'bru.js');
  const nodeDir = path.dirname(process.execPath);
  const places = [
    process.env.REPLAY_BRU_JS,
    path.join(root, 'Oscar_Server', 'bruno-cli', cli),
    path.join(nodeDir, '..', 'lib', cli),
    path.join(nodeDir, cli),
  ].filter(Boolean);
  const found = places.find((place) => fs.existsSync(place));
  if (!found) throw new Error(`The Bruno CLI is not installed; looked at: ${places.join(', ')}`);
  return found;
}

function clientOf(provider, places = PLACES) {
  const clients = JSON.parse(fs.readFileSync(places.clientsFile, 'utf8'))[provider] || [];
  const client = clients.find((c) => /\.tst\d/.test(c.client_id)) || clients[0];
  if (!client) throw new Error(`clients.json has no client of ${provider}`);
  return client;
}

// One scenario: its record, or why it could not run.
function runOne(code, index, places = PLACES) {
  const provider = providerOf(code);
  if (!provider) return { error: 'no provider for this version' };
  const client = clientOf(provider, places);
  const report = path.join(places.runs, `${index}.json`);
  // #1507: the number is the scenario's place in this call of record, and an
  // earlier call left its own report under the same number. Removed first, so
  // that a run that writes no report is not read as that earlier scenario.
  fs.rmSync(report, { force: true });
  const envBefore = fs.readFileSync(places.envFile);
  let run;
  try {
    run = spawnSync(process.execPath, [bruScript(places.root), 'run', ...FOLDERS, '--sandbox=developer', '--env', 'OTST_Simulator_Env',
      '--env-var', `client_id=${client.client_id}`, '--env-var', `client_secret=${client.client_secret}`,
      // #1624: an account that holds a subscription key sends it, as a provider behind API Management asks.
      ...(client.subscription_key ? ['--env-var', `Ocp-Apim-Subscription-Key=${client.subscription_key}`] : []),
      '--env-var', `api_base=${SIM_BASE}/${provider}`, '--env-var', `data_base=${DATA_URL}`,
      // #914: long waits outlive beta's two-minute tokens; the run renews its own.
      '--env-var', `standalone_token_url=${SIM_BASE}/${provider}/oauth/token`,
      '--env-var', `scenario_override=${code}`, '--reporter-json', report], {
      cwd: places.collection,
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
      env: { ...process.env, NODE_V8_COVERAGE: places.coverage },
    });
  } finally {
    fs.writeFileSync(places.envFile, envBefore);
  }
  if (!fs.existsSync(report)) return { error: `bru wrote no report (status ${run.status}): ${String(run.stderr).slice(0, 300)}` };
  return recordOf(JSON.parse(fs.readFileSync(report, 'utf8')), run.stdout);
}

function record(which, only = [], places = PLACES) {
  if (!places.recordings[which]) throw new Error('record what: before or after');
  fs.rmSync(places.coverage, { recursive: true, force: true });
  fs.mkdirSync(places.runs, { recursive: true });
  const codes = JSON.parse(fs.readFileSync(places.dataFile, 'utf8')).scenarios.map((s) => s.code)
    .filter((code) => only.length === 0 || only.includes(code));
  const recording = {};
  codes.forEach((code, i) => {
    const started = Date.now();
    recording[code] = runOne(code, i, places);
    const r = recording[code];
    const outcome = r.error || `${r.checks} checks, ${r.failed} failed`;
    process.stderr.write(`${code}: ${outcome} (${Math.round((Date.now() - started) / 1000)} s)\n`);
  });
  fs.writeFileSync(places.recordings[which], `${JSON.stringify(recording, null, 1)}\n`);
  const about = {
    collection: fs.readFileSync(places.versionFile, 'utf8').trim(),
    simulator: JSON.parse(fs.readFileSync(places.packageFile, 'utf8')).version,
    day: new Date().toISOString().slice(0, 10),
  };
  fs.writeFileSync(places.about[which], `${JSON.stringify(about)}\n`);
  process.stderr.write(`Recorded ${codes.length} scenario(s) in replay/${which}.json\n`);
}

function compare(places = PLACES) {
  const [before, after] = [places.recordings.before, places.recordings.after].map((file) => JSON.parse(fs.readFileSync(file, 'utf8')));
  const differences = compareRecordings(before, after);
  // #1515: a scenario that did not run in either recording, for the same
  // reason, is no difference; but nothing was compared for it, and "the same"
  // is not to be read as "every scenario was compared".
  const unrun = ranInNeither(before, after);
  const notCompared = unrun.length === 0 ? '' : `Not compared: ${unrun.length} scenario(s) that did not run in either recording, for the same reason: ${unrun.join(', ')}\n`;
  if (differences.length === 0) {
    process.stdout.write(`The two recordings are the same (${Object.keys(after).length} scenarios).\n${notCompared}`);
    return 0;
  }
  process.stdout.write(`${differences.join('\n')}\n${notCompared}`);
  return 1;
}

function coverage(places = PLACES) {
  const results = fs.readdirSync(places.coverage).filter((f) => f.endsWith('.json'))
    .flatMap((f) => JSON.parse(fs.readFileSync(path.join(places.coverage, f), 'utf8')).result);
  // #1515: a file's address in V8's coverage is a URL. Its path has forward
  // slashes on every system, and fileURLToPath() gives the path this system
  // opens (on Windows the address's own path starts with /C:/).
  const { files, total } = lineCoverage(results, '/library-bruno/', (address) => fs.readFileSync(fileURLToPath(address), 'utf8'));
  const percent = (f) => (f.lines === 0 ? 100 : (100 * f.covered) / f.lines).toFixed(1);
  const known = new Set(Object.keys(files).map((f) => path.basename(f)));
  const all = fs.readdirSync(places.library).filter((f) => f.endsWith('.js'));
  for (const [file, f] of Object.entries(files).sort((x, y) => x[0].localeCompare(y[0]))) process.stdout.write(`${percent(f).padStart(6)} %  ${f.covered}/${f.lines}  ${path.basename(file)}\n`);
  for (const file of all.filter((f) => !known.has(f))) process.stdout.write(`   0.0 %  never loaded  ${file}\n`);
  process.stdout.write(`${percent(total)} % of the lines of the ${known.size} loaded file(s) ran; ${all.length - known.size} file(s) never loaded.\n`);
}

// The scenario catalogue (#612) against the last recording: every reference
// scenario ran, failed nothing, and gave the number of checks it states.
function catalogue(places = PLACES) {
  const recording = JSON.parse(fs.readFileSync(places.recordings.after, 'utf8'));
  const entries = JSON.parse(fs.readFileSync(places.catalogueFile, 'utf8'));
  const drift = catalogueDrift(entries, recording);
  if (drift.length === 0) {
    process.stdout.write(`The catalogue agrees with replay/after.json (${entries.entries.length} entries).\n`);
    return 0;
  }
  process.stdout.write(`${drift.join('\n')}\n`);
  return 1;
}

// The checks of the last recording, written as the document testers read.
function describe(places = PLACES) {
  const recording = JSON.parse(fs.readFileSync(places.recordings.after, 'utf8'));
  const catalogueEntries = JSON.parse(fs.readFileSync(places.catalogueFile, 'utf8'));
  const { collection, simulator, day } = JSON.parse(fs.readFileSync(places.about.after, 'utf8'));
  const about = `collection ${collection}, simulator ${simulator}, recorded on ${day}`;
  fs.writeFileSync(places.checksDocument, describeRecording(recording, catalogueEntries, about));
  process.stdout.write(`Wrote ${path.relative(places.root, places.checksDocument)} (${Object.keys(recording).length} scenarios).\n`);
}

module.exports = { placesOf, PLACES, bruScript, clientOf, runOne, record, compare, coverage, catalogue, describe };

if (require.main === module) {
  const [command, which, ...only] = process.argv.slice(2);
  try {
    if (command === 'record') record(which, only);
    else if (command === 'compare') process.exitCode = compare();
    else if (command === 'coverage') coverage();
    else if (command === 'catalogue') process.exitCode = catalogue();
    else if (command === 'describe') describe();
    else throw new Error('usage: replay.js record before|after [CODE ...] | compare | coverage | catalogue | describe');
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 2;
  }
}
