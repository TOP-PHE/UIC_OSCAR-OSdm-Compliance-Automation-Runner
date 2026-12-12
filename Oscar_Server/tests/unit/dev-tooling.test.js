'use strict';

/**
 * The developer's tools (#221): one command for what the required CI job
 * runs, the Node version said once, the editor's settings, the pre-push hook.
 *
 * Each of them repeats something that lives elsewhere (the workflow, the
 * images, the files as they are). These tests hold the two together.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const yaml = require('js-yaml');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const SERVER = path.join(ROOT, 'Oscar_Server');
const check = require('../../scripts/check');

const read = (...parts) => fs.readFileSync(path.join(ROOT, ...parts), 'utf8');
const json = (...parts) => JSON.parse(read(...parts));

// ── The Node version ────────────────────────────────────────────────────────

describe('the Node version is said once', () => {
  const major = read('.nvmrc').trim();

  test('.nvmrc holds a major version and nothing else', () => {
    expect(read('.nvmrc')).toBe(`${major}\n`);
    expect(major).toMatch(/^[1-9]\d$/);
  });

  test('every workflow that sets Node up asks for it', () => {
    const folder = path.join(ROOT, '.github', 'workflows');
    const asked = [];
    for (const file of fs.readdirSync(folder).filter((f) => f.endsWith('.yml'))) {
      for (const line of fs.readFileSync(path.join(folder, file), 'utf8').split('\n')) {
        const found = /^\s*node-version:\s*['"]?([^'"\s#]+)/.exec(line);
        if (found) asked.push(`${file}: ${found[1]}`);
      }
    }
    expect(asked.length).toBeGreaterThan(3);
    expect(asked.filter((line) => !line.endsWith(`: ${major}`))).toEqual([]);
  });

  test('the images are built from it', () => {
    const from = (text) => text.split('\n').filter((line) => /^FROM node:/.test(line));
    const lines = [
      ...from(read('Oscar_Server', 'Dockerfile')),
      ...from(read('OSCAR_Deploy', 'kubernetes', 'Dockerfile.run')),
    ];
    expect(lines.length).toBeGreaterThanOrEqual(3);
    expect(lines.filter((line) => !line.startsWith(`FROM node:${major}-slim@sha256:`))).toEqual([]);
  });

  test('every package of the repository asks for it or later', () => {
    for (const name of ['Oscar_Server', 'OSDM_Simulator', 'OSCAR_MCP', 'OSCAR_API_TestTool']) {
      expect([name, json(name, 'package.json').engines]).toEqual([name, { node: `>=${major}` }]);
    }
  });

  test("the server's lockfile says the same as its package file", () => {
    expect(json('Oscar_Server', 'package-lock.json').packages[''].engines)
      .toEqual(json('Oscar_Server', 'package.json').engines);
  });
});

// ── The editor's settings ───────────────────────────────────────────────────

/** The sections of an .editorconfig file: { '[pattern]' | '': { key: value } }. */
function sectionsOf(text) {
  const sections = { '': {} };
  let current = '';
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('[') && line.endsWith(']')) {
      current = line.slice(1, -1);
      sections[current] = {};
    } else {
      const at = line.indexOf('=');
      sections[current][line.slice(0, at).trim()] = line.slice(at + 1).trim();
    }
  }
  return sections;
}

/** Every .js file under a folder of the repository, node_modules left out. */
function scriptsUnder(...parts) {
  const found = [];
  const stack = [path.join(ROOT, ...parts)];
  while (stack.length) {
    const folder = stack.pop();
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules' && entry.name !== 'vendor') stack.push(full);
      } else if (entry.name.endsWith('.js')) {
        found.push(full);
      }
    }
  }
  return found;
}

describe('.editorconfig says what the files are', () => {
  const sections = sectionsOf(read('.editorconfig'));

  test('it is the root file, and its settings for every file are the repository\'s', () => {
    expect(sections['']).toEqual({ root: 'true' });
    expect(sections['*']).toEqual({
      charset: 'utf-8',
      end_of_line: 'lf',
      indent_style: 'space',
      indent_size: '2',
      insert_final_newline: 'true',
      trim_trailing_whitespace: 'true',
    });
  });

  test('git keeps the same line endings', () => {
    const lines = read('.gitattributes').split('\n').map((line) => line.split(/\s+/).join(' '));
    for (const kind of ['js', 'json', 'yml', 'yaml', 'md', 'html', 'css', 'sh']) {
      expect(lines).toContain(`*.${kind} text eol=lf`);
    }
  });

  test('Markdown keeps the spaces at the end of a line', () => {
    expect(sections['*.md']).toEqual({ trim_trailing_whitespace: 'false' });
  });

  test('every file or folder it sets apart is there', () => {
    const named = Object.keys(sections)
      .filter((pattern) => pattern.includes('/'))
      .flatMap((pattern) => pattern.replace(/^\{|\}$/g, '').split(','))
      .map((entry) => entry.replace(/\/\*\*$/, ''));
    expect(named.length).toBeGreaterThanOrEqual(5);
    expect(named.filter((entry) => !fs.existsSync(path.join(ROOT, entry)))).toEqual([]);
    expect(named.filter((entry) => /[*?[\]{}]/.test(entry))).toEqual([]);
  });

  test('the code is as it says: spaces, LF, a newline at the end', () => {
    const files = [
      ...scriptsUnder('Oscar_Server', 'src'),
      ...scriptsUnder('Oscar_Server', 'public', 'js'),
      ...scriptsUnder('Oscar_Server', 'scripts'),
      ...scriptsUnder('OSDM_Simulator', 'src'),
      ...scriptsUnder('OSCAR_MCP', 'src'),
      ...scriptsUnder('OSCAR_API_TestTool', 'src'),
    ];
    expect(files.length).toBeGreaterThan(200);
    const wrong = [];
    for (const file of files) {
      const text = fs.readFileSync(file, 'utf8');
      const name = path.relative(ROOT, file);
      if (text.includes('\r')) wrong.push(`${name}: a carriage return`);
      if (/^\t/m.test(text)) wrong.push(`${name}: a line that starts with a tab`);
      if (!text.endsWith('\n')) wrong.push(`${name}: no newline at the end`);
    }
    expect(wrong).toEqual([]);
  });
});

// ── One command for what CI runs ────────────────────────────────────────────

describe('npm run check: the steps are the workflow\'s own', () => {
  const places = check.placesOf(ROOT);
  const workflowText = fs.readFileSync(places.workflow, 'utf8');
  const steps = check.stepsOf(workflowText, yaml);

  test('it reads the job that is the required check "Lint, audit, test"', () => {
    expect(yaml.load(workflowText).jobs[check.JOB].name).toBe('Lint, audit, test');
  });

  test('every command of the job is a step, but the installation', () => {
    const job = yaml.load(workflowText).jobs[check.JOB];
    const commands = job.steps.filter((step) => step.run).map((step) => step.run.trim());
    expect(commands).toContain(check.INSTALL);
    expect(steps.map((step) => step.run)).toEqual(commands.filter((run) => run !== check.INSTALL));
    expect(steps.length).toBeGreaterThanOrEqual(9);
  });

  test('every step can be started without a shell', () => {
    const notUnderstood = steps.filter((step) => !check.startOf(step.run, places, '/npm/npm-cli.js'));
    expect(notUnderstood.map((step) => step.name)).toEqual([]);
  });

  test('every step is a lint, an audit or a test', () => {
    expect(steps.filter((step) => !check.KINDS.includes(step.kind)).map((step) => step.name)).toEqual([]);
    expect(steps.filter((step) => step.kind === 'lint').length).toBe(4);
    expect(steps.filter((step) => step.kind === 'audit').length).toBe(1);
    expect(steps.filter((step) => step.kind === 'test').length).toBe(4);
  });

  test('a step runs where the workflow runs it', () => {
    expect(steps[0]).toMatchObject({ run: 'npm run lint', dir: 'Oscar_Server', kind: 'lint' });
    const simulator = steps.find((step) => step.name.startsWith('OSDM simulator') && step.kind === 'test');
    expect(simulator).toMatchObject({ run: 'npm test', dir: 'OSDM_Simulator' });
  });

  test('the tests are started as Jest, with the workflow\'s own arguments', () => {
    const jest = steps.find((step) => step.run.startsWith('npx jest'));
    const start = check.startOf(jest.run, places, null);
    expect(start[0]).toBe(path.join(SERVER, 'node_modules', 'jest', 'bin', 'jest.js'));
    expect(start).toContain('--coverage');
    const threshold = start.find((word) => word.startsWith('--coverageThreshold='));
    expect(JSON.parse(threshold.slice('--coverageThreshold='.length)).global.lines).toBeGreaterThan(0);
    // CI computes its encryption key; the tests' own set-up gives one here.
    expect(jest.env).toEqual({ NODE_ENV: 'test' });
  });

  test('the server\'s package file names the command', () => {
    expect(json('Oscar_Server', 'package.json').scripts.check).toBe('node scripts/check.js');
  });

  // Started as one of its own steps would start it: it may list, and would
  // refuse to run. Without that, a fault in --list would make this test run
  // the tests, this one among them, without end.
  const asAStep = { encoding: 'utf8', timeout: 60000, env: { ...process.env, [check.RUNNING]: '1' } };
  const script = path.join(SERVER, 'scripts', 'check.js');

  test('started for real, --list prints the steps and runs nothing', () => {
    const result = spawnSync(process.execPath, [script, '--list'], asAStep);
    expect(result.status).toBe(0);
    const lines = result.stdout.split('\n').filter((line) => line.startsWith('['));
    expect(lines.length).toBe(steps.length);
    expect(lines[0]).toBe('[lint] Lint  (Oscar_Server)');
    expect(result.stdout).toContain('        npm run lint\n');
  });

  test('started for real by one of its own steps, it runs nothing', () => {
    const result = spawnSync(process.execPath, [script, '--only', 'lint'], asAStep);
    expect(result.status).toBe(2);
    expect(result.stdout).toContain('already running');
    expect(result.stdout).not.toContain('──');
  });

  test('a step without a name is named by what it runs', () => {
    const text = 'jobs:\n  lint-and-test:\n    steps:\n      - run: npm test\n      - name: Named\n        run: npm run lint\n';
    expect(check.stepsOf(text, yaml).map((step) => [step.name, step.dir])).toEqual([['npm test', '.'], ['Named', '.']]);
  });
});

describe('npm run check: a step\'s line is cut into words here, not by a shell', () => {
  test.each([
    ['npm run lint', ['npm', 'run', 'lint']],
    ['  node  ../x/eslint.js . --max-warnings 0 ', ['node', '../x/eslint.js', '.', '--max-warnings', '0']],
    [`npx jest --t='{"a":{"b":1}}'`, ['npx', 'jest', '--t={"a":{"b":1}}']],
    ['node -e "process.exit(0)"', ['node', '-e', 'process.exit(0)']],
    [`node a 'b c' "d e"`, ['node', 'a', 'b c', 'd e']],
    [`node a ''`, ['node', 'a', '']],
    [`node 'a|b;c&d$e'`, ['node', 'a|b;c&d$e']],
    ['node\ta', ['node', 'a']],
  ])('%s', (line, words) => {
    expect(check.wordsOf(line)).toEqual(words);
  });

  test.each([
    ['a pipe', 'npm test | tee out'],
    ['a second command', 'npm ci && npm test'],
    ['a second command after a semicolon', 'npm ci; npm test'],
    ['a command in the background', 'npm test &'],
    ['a variable', 'node $HOME/x.js'],
    ['a variable between double quotes', 'node "$HOME/x.js"'],
    ['a command between backquotes', 'node `which x`'],
    ['a command between double quotes', 'node "$(which x)"'],
    ['an escape', String.raw`node a\ b`],
    ['an escape between double quotes', String.raw`node "a\"b"`],
    ['a redirection', 'npm test > out.txt'],
    ['an input', 'node x.js < in.txt'],
    ['a second line', 'npm ci\nnpm test'],
    ['a carriage return', 'npm ci\rnpm test'],
    ['a quote left open', "node 'x.js"],
    ['a double quote left open', 'node "x.js'],
    ['a pattern', 'node *.js'],
    ['a home folder', 'node ~/x.js'],
    ['a sub-shell', '(npm test)'],
    ['a group', '{ npm test }'],
    ['a comment', 'npm test # all of them'],
    ['a history word', 'npm test !!'],
    ['a question mark', 'node x?.js'],
    ['nothing', ''],
    ['spaces only', '   '],
  ])('refused: %s', (_what, line) => {
    expect(check.wordsOf(line)).toBeNull();
    expect(check.startOf(line, check.placesOf(ROOT), '/npm/npm-cli.js')).toBeNull();
  });

  test('what is started: npm\'s script, Jest\'s, or the step\'s own', () => {
    const places = check.placesOf('/repo');
    expect(check.startOf('npm run lint', places, '/npm/npm-cli.js')).toEqual(['/npm/npm-cli.js', 'run', 'lint']);
    expect(check.startOf('npm run lint', places, null)).toBeNull();
    expect(check.startOf('npx jest --coverage', places, null)).toEqual([places.jest, '--coverage']);
    expect(check.startOf('npx something-else', places, '/npm/npm-cli.js')).toBeNull();
    expect(check.startOf('npx', places, '/npm/npm-cli.js')).toBeNull();
    expect(check.startOf('node a.js b', places, null)).toEqual(['a.js', 'b']);
    expect(check.startOf('node', places, null)).toBeNull();
    expect(check.startOf('bash build.sh', places, '/npm/npm-cli.js')).toBeNull();
  });

  test('the kind of a step is read from what it runs', () => {
    expect(check.kindOf('npm run lint')).toBe('lint');
    expect(check.kindOf('node ../Oscar_Server/node_modules/eslint/bin/eslint.js . --max-warnings 0')).toBe('lint');
    expect(check.kindOf('npm audit --omit=dev --audit-level=high')).toBe('audit');
    expect(check.kindOf('npx jest --coverage')).toBe('test');
    expect(check.kindOf('npm test')).toBe('test');
    expect(check.kindOf('npm run build')).toBe('other');
    expect(check.kindOf('npm test | tee out')).toBe('other');
  });

  test('a variable CI computes is not given to a step', () => {
    expect(check.plainEnv({ A: 'x', B: 3, C: '${{ secrets.KEY || \'k\' }}' })).toEqual({ A: 'x', B: '3' });
    expect(check.plainEnv(undefined)).toEqual({});
  });
});

describe('npm run check: where npm is', () => {
  const beside = path.join(path.dirname('/opt/node/bin/node'), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js');
  const windows = path.join(path.dirname('/opt/node/bin/node'), 'node_modules', 'npm', 'bin', 'npm-cli.js');

  test('the one that started the command', () => {
    const given = path.join('/somewhere', 'npm-cli.js');
    expect(check.npmScript({ npm_execpath: given }, '/opt/node/bin/node', () => true)).toBe(given);
  });

  test('not another package manager\'s script, and not a file that is not there', () => {
    const only = (file) => (candidate) => candidate === file;
    expect(check.npmScript({ npm_execpath: '/somewhere/yarn.js' }, '/opt/node/bin/node', () => true)).toBe(windows);
    expect(check.npmScript({ npm_execpath: '/somewhere/yarn.js' }, '/opt/node/bin/node', only(beside))).toBe(beside);
    expect(check.npmScript({ npm_execpath: '/gone/npm-cli.js' }, '/opt/node/bin/node', only(windows))).toBe(windows);
  });

  test('else the one beside Node, on Windows and elsewhere', () => {
    expect(check.npmScript({}, '/opt/node/bin/node', (file) => file === windows)).toBe(windows);
    expect(check.npmScript({}, '/opt/node/bin/node', (file) => file === beside)).toBe(beside);
    expect(check.npmScript({}, '/opt/node/bin/node', () => false)).toBeNull();
  });

  test('on this machine, npm is found', () => {
    expect(check.npmScript()).toMatch(/npm-cli\.js$/);
  });
});

describe('npm run check: its options', () => {
  test('none', () => {
    expect(check.optionsOf([])).toEqual({ list: false, keepGoing: false, only: [], skip: [] });
  });

  test('each of them', () => {
    expect(check.optionsOf(['--list', '--keep-going', '--only', 'lint', '--only', 'test', '--skip', 'audit']))
      .toEqual({ list: true, keepGoing: true, only: ['lint', 'test'], skip: ['audit'] });
  });

  test.each([
    [['--only', 'everything']],
    [['--only']],
    [['--skip', '--list']],
    [['--fast']],
    [['lint']],
  ])('refused: %j', (argv) => {
    expect(check.optionsOf(argv).error).toEqual(expect.any(String));
  });

  test('an unknown option is quoted short, and as text', () => {
    const { error } = check.optionsOf([`--${'x'.repeat(500)}`]);
    expect(error.length).toBeLessThan(80);
  });

  test('the steps they keep', () => {
    const steps = [{ kind: 'lint' }, { kind: 'audit' }, { kind: 'test' }, { kind: 'other' }];
    const kept = (argv) => check.chosen(steps, check.optionsOf(argv)).map((step) => step.kind);
    expect(kept([])).toEqual(['lint', 'audit', 'test', 'other']);
    expect(kept(['--only', 'lint'])).toEqual(['lint']);
    expect(kept(['--only', 'lint', '--only', 'test'])).toEqual(['lint', 'test']);
    expect(kept(['--skip', 'audit'])).toEqual(['lint', 'test', 'other']);
    expect(kept(['--only', 'lint', '--skip', 'lint'])).toEqual([]);
  });
});

// A small repository of the test's own: a workflow whose steps are Node
// scripts that leave a mark, pass or fail. Its "Jest" is one of them, at the
// place where the server's Jest is installed.
describe('npm run check: run on a repository of the test\'s own', () => {
  let root;
  let places;

  const WORKFLOW = `
jobs:
  other-job:
    steps:
      - run: node never.js
  lint-and-test:
    name: Lint, audit, test
    defaults:
      run:
        working-directory: Oscar_Server
    steps:
      - name: Checkout
        uses: actions/checkout@v1
      - name: Install dependencies
        run: npm ci
      - name: First lint
        run: node mark.js eslint-first
      - name: A test that fails
        run: npx jest jest-fails 3
        env:
          GIVEN: plain
          COMPUTED: \${{ secrets.X }}
      - name: Second lint
        working-directory: Elsewhere
        run: node mark.js eslint-second
`;

  const MARK = `
const fs = require('node:fs');
const path = require('node:path');
const [name, code] = process.argv.slice(2);
fs.writeFileSync(path.join(${JSON.stringify('ROOT')}, name + '.json'), JSON.stringify({
  cwd: path.basename(process.cwd()), given: process.env.GIVEN || null, computed: process.env.COMPUTED || null,
}));
process.exit(Number(code) || 0);
`;

  const marks = () => fs.readdirSync(root).filter((f) => f.endsWith('.json')).sort();
  const mark = (name) => JSON.parse(fs.readFileSync(path.join(root, `${name}.json`), 'utf8'));

  function start(argv, given = {}) {
    const said = [];
    const code = check.run(places, argv, { say: (text) => said.push(text), env: {}, ...given });
    return { code, said: said.join('\n') };
  }

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-check-'));
    places = check.placesOf(root);
    fs.mkdirSync(path.dirname(places.workflow), { recursive: true });
    fs.writeFileSync(places.workflow, WORKFLOW);
    fs.mkdirSync(path.dirname(places.eslint), { recursive: true });
    fs.writeFileSync(places.eslint, '');
    fs.mkdirSync(path.join(root, 'Elsewhere'));
    const script = MARK.replace(JSON.stringify('ROOT'), JSON.stringify(root));
    fs.writeFileSync(path.join(root, 'Oscar_Server', 'mark.js'), script);
    fs.writeFileSync(path.join(root, 'Elsewhere', 'mark.js'), script);
    fs.mkdirSync(path.dirname(places.jest), { recursive: true });
    fs.writeFileSync(places.jest, script);
    delete process.env.GIVEN;
    delete process.env.COMPUTED;
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('it stops at the first step that fails, and says what was not run', () => {
    const { code, said } = start([]);
    expect(code).toBe(1);
    expect(marks()).toEqual(['eslint-first.json', 'jest-fails.json']);
    expect(said).toContain('passed  First lint');
    expect(said).toContain('FAILED (exit 3)  A test that fails');
    expect(said).toContain('1 step(s) not run after the failure');
    expect(said).toContain('1 step(s) failed.');
  });

  test('--keep-going runs them all, and still fails', () => {
    const { code, said } = start(['--keep-going']);
    expect(code).toBe(1);
    expect(marks()).toEqual(['eslint-first.json', 'eslint-second.json', 'jest-fails.json']);
    expect(said).not.toContain('not run after the failure');
  });

  test('--only keeps one kind: both lints pass', () => {
    const { code, said } = start(['--only', 'lint']);
    expect(code).toBe(0);
    expect(marks()).toEqual(['eslint-first.json', 'eslint-second.json']);
    expect(said).toContain('All 2 step(s) passed.');
  });

  test('--skip leaves one kind out', () => {
    expect(start(['--skip', 'test']).code).toBe(0);
    expect(marks()).toEqual(['eslint-first.json', 'eslint-second.json']);
  });

  test('a step runs in its folder, with its plain variables only', () => {
    start(['--keep-going']);
    expect(mark('eslint-first')).toEqual({ cwd: 'Oscar_Server', given: null, computed: null });
    expect(mark('jest-fails')).toEqual({ cwd: 'Oscar_Server', given: 'plain', computed: null });
    expect(mark('eslint-second')).toEqual({ cwd: 'Elsewhere', given: null, computed: null });
  });

  test('neither the installation, an action nor another job is run', () => {
    const spawn = jest.fn(() => ({ status: 0 }));
    expect(start(['--keep-going'], { spawn }).code).toBe(0);
    expect(spawn.mock.calls.map((call) => call[1])).toEqual([
      ['mark.js', 'eslint-first'], [places.jest, 'jest-fails', '3'], ['mark.js', 'eslint-second'],
    ]);
    expect(spawn.mock.calls.every((call) => call[0] === process.execPath)).toBe(true);
    expect(spawn.mock.calls.every((call) => call[2].shell === undefined)).toBe(true);
  });

  test('every step is told that the command is running, and a step cannot run it again', () => {
    const spawn = jest.fn(() => ({ status: 0 }));
    start(['--only', 'lint'], { spawn });
    expect(spawn.mock.calls.map((call) => call[2].env[check.RUNNING])).toEqual(['1', '1']);
    const again = jest.fn();
    const inside = start(['--only', 'lint'], { spawn: again, env: { [check.RUNNING]: '1' } });
    expect(inside.code).toBe(2);
    expect(inside.said).toContain('already running');
    expect(again).not.toHaveBeenCalled();
    // Listing is no run: a step may ask for the list.
    expect(start(['--list'], { spawn: again, env: { [check.RUNNING]: '1' } }).code).toBe(0);
    expect(again).not.toHaveBeenCalled();
  });

  test('--list prints the steps and starts nothing', () => {
    const spawn = jest.fn();
    const { code, said } = start(['--list'], { spawn });
    expect(code).toBe(0);
    expect(spawn).not.toHaveBeenCalled();
    expect(said.split('\n').filter((line) => line.startsWith('['))).toEqual([
      '[lint] First lint  (Oscar_Server)', '[test] A test that fails  (Oscar_Server)', '[lint] Second lint  (Elsewhere)',
    ]);
  });

  test('a step ended by a signal, or one that could not start, has failed', () => {
    expect(start(['--only', 'lint'], { spawn: () => ({ status: null }) }).code).toBe(1);
    expect(start(['--only', 'lint'], { spawn: () => ({ status: 0, error: new Error('ENOENT') }) }).code).toBe(1);
  });

  test('without the dependencies nothing is started', () => {
    fs.rmSync(path.join(root, 'Oscar_Server', 'node_modules'), { recursive: true });
    const spawn = jest.fn();
    const { code, said } = start([], { spawn });
    expect(code).toBe(2);
    expect(said).toContain('run `npm ci` in Oscar_Server first');
    expect(spawn).not.toHaveBeenCalled();
  });

  test('a step that needs a shell is refused before any step is started', () => {
    fs.writeFileSync(places.workflow, `${WORKFLOW}      - name: Piped\n        run: node mark.js piped | tee out\n`);
    const spawn = jest.fn();
    const { code, said } = start([], { spawn });
    expect(code).toBe(2);
    expect(said).toContain('does not know how to start "Piped"');
    expect(spawn).not.toHaveBeenCalled();
    expect(marks()).toEqual([]);
  });

  test('a step of npm, when npm is not found, is refused the same way', () => {
    fs.writeFileSync(places.workflow, `${WORKFLOW}      - name: By npm\n        run: npm test\n`);
    const spawn = jest.fn();
    const { code, said } = start([], { spawn, npm: () => null });
    expect(code).toBe(2);
    expect(said).toContain('start this command with `npm run check`');
    expect(spawn).not.toHaveBeenCalled();
  });

  test('a step of npm is started as Node with npm\'s script', () => {
    fs.writeFileSync(places.workflow, `${WORKFLOW}      - name: By npm\n        run: npm test\n`);
    const spawn = jest.fn(() => ({ status: 0 }));
    expect(start(['--keep-going'], { spawn, npm: () => '/npm/npm-cli.js' }).code).toBe(0);
    expect(spawn.mock.calls.at(-1).slice(0, 2)).toEqual([process.execPath, ['/npm/npm-cli.js', 'test']]);
  });

  test.each([
    ['an option it does not know', ['--fast'], 'unknown option'],
    ['options that leave no step', ['--only', 'audit'], 'No step is left'],
  ])('%s: nothing is started', (_what, argv, words) => {
    const spawn = jest.fn();
    const { code, said } = start(argv, { spawn });
    expect(code).toBe(2);
    expect(said).toContain(words);
    expect(spawn).not.toHaveBeenCalled();
  });

  test('a workflow that is not there, or without the job, is said and nothing is started', () => {
    const spawn = jest.fn();
    fs.writeFileSync(places.workflow, 'jobs:\n  another:\n    steps: []\n');
    expect(start([], { spawn })).toEqual({ code: 2, said: expect.stringContaining('no job named lint-and-test') });
    fs.rmSync(places.workflow);
    expect(start([], { spawn })).toEqual({ code: 2, said: expect.stringContaining('ENOENT') });
    expect(spawn).not.toHaveBeenCalled();
  });
});

// ── The pre-push hook ───────────────────────────────────────────────────────

describe('the pre-push hook', () => {
  const hook = read('.githooks', 'pre-push');

  test('it is a shell script with LF line endings, which git keeps so', () => {
    expect(hook.startsWith('#!/bin/sh\n')).toBe(true);
    expect(hook.includes('\r')).toBe(false);
    expect(read('.gitattributes')).toMatch(/^\.githooks\/\* text eol=lf$/m);
  });

  test('it runs the lints of the one command, and nothing else', () => {
    const commands = hook.split('\n').filter((line) => line && !line.startsWith('#'));
    expect(commands).toEqual([
      'root=$(git rev-parse --show-toplevel) || exit 1',
      'exec node "$root/Oscar_Server/scripts/check.js" --only lint',
    ]);
  });

  const posix = process.platform === 'win32' ? test.skip : test;
  posix('it can be run', () => {
    expect(fs.statSync(path.join(ROOT, '.githooks', 'pre-push')).mode & 0o111).not.toBe(0);
  });

  test('nothing installs it: no package sets git up at installation', () => {
    for (const name of ['Oscar_Server', 'OSDM_Simulator', 'OSCAR_MCP', 'OSCAR_API_TestTool']) {
      const scripts = Object.keys(json(name, 'package.json').scripts || {});
      expect(scripts.filter((script) => /^(pre|post)?(install|prepare)$/.test(script))).toEqual([]);
    }
  });

  test('the contributor guide says how to use each tool', () => {
    const guide = read('CONTRIBUTING.md');
    expect(guide).toContain('npm run check');
    expect(guide).toContain('git config core.hooksPath .githooks');
    expect(guide).toContain('.nvmrc');
    expect(guide).toContain('.editorconfig');
  });
});
