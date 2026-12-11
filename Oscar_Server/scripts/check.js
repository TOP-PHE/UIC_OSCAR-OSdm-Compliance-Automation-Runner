// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * What the required CI job "Lint, audit, test" runs, as one command (#221).
 *
 *   npm run check                    every step, in the job's order
 *   npm run check -- --list          the steps, nothing run
 *   npm run check -- --only lint     the steps of one kind: lint, audit, test
 *   npm run check -- --skip audit    every step but those of one kind
 *   npm run check -- --keep-going    do not stop at the first step that fails
 *
 * The steps are not written here: they are read from the workflow itself
 * (`.github/workflows/ci-server.yml`, job `lint-and-test`), so this command
 * cannot say something else than CI does. Left out: the steps that are an
 * action (checkout, Node's set-up) and the installation (`npm ci`), which is
 * yours to run once.
 *
 * No step goes through a shell: a Windows shell and CI's bash do not read a
 * line alike. A step's line is cut into words here, and started as Node
 * itself with npm's, Jest's or the step's own script. A line this file does
 * not know how to start that way is refused, never guessed: a test holds
 * that every step of the workflow is understood.
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const JOB = 'lint-and-test';
const KINDS = Object.freeze(['lint', 'audit', 'test']);
const INSTALL = 'npm ci';
// Set for every step this command starts. A step that starts the command
// again (a test of it does, to list the steps) may list, never run: the
// tests are one of the steps, and would start themselves without end.
const RUNNING = 'OSCAR_CHECK_RUNNING';

/** Where things are, from the repository's root. */
function placesOf(root) {
  const server = path.join(root, 'Oscar_Server');
  return {
    root,
    server,
    workflow: path.join(root, '.github', 'workflows', 'ci-server.yml'),
    jest: path.join(server, 'node_modules', 'jest', 'bin', 'jest.js'),
    eslint: path.join(server, 'node_modules', 'eslint', 'bin', 'eslint.js'),
  };
}

/**
 * The words of a step's line: cut at spaces, quotes taken off. Null when the
 * line holds something only a shell reads (a pipe, a variable, a second
 * command, a redirection, a line break, a quote left open).
 */
function wordsOf(line) {
  const words = [];
  let word = '';
  let open = false;   // a word has begun, even an empty one between quotes
  let quote = '';
  for (const ch of String(line).trim()) {
    if (quote) {
      if (ch === quote) quote = '';
      else if (quote === '"' && (ch === '$' || ch === '`' || ch === '\\')) return null;
      else word += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      open = true;
    } else if (ch === ' ' || ch === '\t') {
      if (open) words.push(word);
      word = '';
      open = false;
    } else if ('|&;<>$`\\\n\r(){}*?~#!'.includes(ch)) {
      return null;
    } else {
      word += ch;
      open = true;
    }
  }
  if (quote) return null;
  if (open) words.push(word);
  return words.length ? words : null;
}

/** lint, audit, test, or other: read from what the step runs. */
function kindOf(run) {
  const words = wordsOf(run) || [];
  const text = words.join(' ');
  if (words[0] === 'npm' && words[1] === 'audit') return 'audit';
  if (text.includes('eslint') || text === 'npm run lint') return 'lint';
  if (words[1] === 'jest' || text === 'npm test') return 'test';
  return 'other';
}

/** A step's own variables that are plain values. One CI computes is left out. */
function plainEnv(env) {
  const out = {};
  for (const [name, value] of Object.entries(env || {})) {
    if (!String(value).includes('${{')) out[name] = String(value);
  }
  return out;
}

/**
 * The steps of the job that run a command, in order, without the
 * installation: { name, dir (from the root), run, kind, env }.
 */
function stepsOf(workflowText, yaml) {
  const job = (yaml.load(workflowText).jobs || {})[JOB];
  if (!job) throw new Error(`the workflow has no job named ${JOB}`);
  const base = job.defaults?.run?.['working-directory'] || '.';
  return (job.steps || [])
    .filter((step) => typeof step.run === 'string' && step.run.trim() !== INSTALL)
    .map((step) => ({
      name: String(step.name || step.run),
      dir: step['working-directory'] || base,
      run: step.run.trim(),
      kind: kindOf(step.run),
      env: plainEnv(step.env),
    }));
}

/** Where npm's own script is: the one that started us, else the one beside Node. */
function npmScript(env = process.env, execPath = process.execPath, exists = fs.existsSync) {
  const given = env.npm_execpath;
  if (given && path.basename(given) === 'npm-cli.js' && exists(given)) return given;
  const beside = path.dirname(execPath);
  const tried = [
    path.join(beside, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.join(beside, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ];
  return tried.find((file) => exists(file)) || null;
}

/**
 * What to start for a step: the arguments given to Node. Null for a line
 * this file does not know how to start without a shell.
 */
function startOf(run, places, npm) {
  const words = wordsOf(run);
  if (!words) return null;
  const [first, ...rest] = words;
  if (first === 'npm') return npm ? [npm, ...rest] : null;
  if (first === 'npx' && rest[0] === 'jest') return [places.jest, ...rest.slice(1)];
  if (first === 'node' && rest.length) return rest;
  return null;
}

/** The options of the command line. A word it does not know is an error. */
function optionsOf(argv) {
  const options = { list: false, keepGoing: false, only: [], skip: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const word = argv[i];
    if (word === '--list') options.list = true;
    else if (word === '--keep-going') options.keepGoing = true;
    else if (word === '--only' || word === '--skip') {
      const kind = argv[i + 1];
      if (!KINDS.includes(kind)) return { error: `${word} takes one of: ${KINDS.join(', ')}` };
      options[word.slice(2)].push(kind);
      i += 1;
    } else {
      return { error: `unknown option ${JSON.stringify(String(word).slice(0, 40))}` };
    }
  }
  return options;
}

/** The steps the options keep. */
function chosen(steps, options) {
  return steps.filter((step) => (
    (!options.only.length || options.only.includes(step.kind)) && !options.skip.includes(step.kind)
  ));
}

const lineOf = (step) => `[${step.kind}] ${step.name}  (${step.dir})\n        ${step.run}`;

function seconds(ms) {
  return `${(ms / 1000).toFixed(1)} s`;
}

/** Runs one step. Answers { ok, status, ms }. */
function runStep(step, places, npm, io) {
  const start = startOf(step.run, places, npm);
  const began = io.now();
  const result = io.spawn(process.execPath, start, {
    cwd: path.join(places.root, step.dir),
    env: { ...process.env, ...step.env, [RUNNING]: '1' },
    stdio: 'inherit',
  });
  const status = result.status ?? 1;
  return { ok: status === 0 && !result.error, status, ms: io.now() - began };
}

const defaultIo = () => ({
  say: (text) => process.stdout.write(`${text}\n`),
  spawn: spawnSync,
  now: Date.now,
  exists: fs.existsSync,
  read: (file) => fs.readFileSync(file, 'utf8'),
  env: process.env,
  npm: npmScript,
  // The workflow is YAML: the server's development dependencies read it.
  yaml: () => require('js-yaml'),
});

/** What cannot be started, in words; an empty list when all can. */
function refusals(steps, places, npm, io) {
  const said = [];
  if (!io.exists(places.eslint)) {
    said.push('The dependencies are not installed: run `npm ci` in Oscar_Server first.');
  }
  for (const step of steps) {
    if (startOf(step.run, places, npm)) continue;
    const npmMissing = (wordsOf(step.run) || [])[0] === 'npm' && !npm;
    said.push(npmMissing
      ? `npm was not found for "${step.name}": start this command with \`npm run check\`.`
      : `This command does not know how to start "${step.name}" (${step.run}): it would need a shell.`);
  }
  return said;
}

/**
 * The whole command. Answers the exit code: 0 every step passed, 1 a step
 * failed, 2 nothing could be run as asked.
 */
function run(places, argv, given = {}) {
  const io = { ...defaultIo(), ...given };
  const options = optionsOf(argv);
  if (options.error) {
    io.say(`${options.error}\nOptions: --list, --only <kind>, --skip <kind>, --keep-going`);
    return 2;
  }
  let steps;
  try {
    steps = chosen(stepsOf(io.read(places.workflow), io.yaml()), options);
  } catch (err) {
    io.say(`The steps could not be read from the workflow: ${err.code || err.message}`);
    return 2;
  }
  if (options.list) {
    io.say(steps.map(lineOf).join('\n'));
    return 0;
  }
  if (io.env[RUNNING]) {
    io.say('This command is already running: one of its steps does not start it again.');
    return 2;
  }
  if (!steps.length) {
    io.say('No step is left to run with these options.');
    return 2;
  }
  const npm = io.npm();
  const said = refusals(steps, places, npm, io);
  if (said.length) {
    io.say(said.join('\n'));
    return 2;
  }

  const done = [];
  for (const step of steps) {
    io.say(`\n── ${lineOf(step)}`);
    const result = runStep(step, places, npm, io);
    done.push({ step, ...result });
    if (!result.ok && !options.keepGoing) break;
  }
  const failed = done.filter((d) => !d.ok);
  const notRun = steps.length - done.length;
  io.say('\n── Result');
  for (const d of done) {
    io.say(`  ${d.ok ? 'passed' : `FAILED (exit ${d.status})`}  ${d.step.name}  ${seconds(d.ms)}`);
  }
  if (notRun) io.say(`  ${notRun} step(s) not run after the failure (--keep-going runs them all).`);
  io.say(failed.length ? `${failed.length} step(s) failed.` : `All ${done.length} step(s) passed.`);
  return failed.length ? 1 : 0;
}

module.exports = {
  JOB, KINDS, INSTALL, RUNNING, placesOf, wordsOf, kindOf, plainEnv, stepsOf, npmScript, startOf, optionsOf, chosen, run,
};

if (require.main === module) {
  process.exitCode = run(placesOf(path.resolve(__dirname, '..', '..')), process.argv.slice(2));
}
