// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

// The step "Install k3s as the guide does" of ci-kubernetes.yml waits for the
// machine's Node to exist before it waits for its condition. `kubectl wait
// --all` waits for the objects there are: with none it has nothing to wait
// for and ends at once with "no matching resources found", whatever its
// --timeout. k3s answers before its kubelet has registered the machine: on
// #1820 the wait ended 16 ms before the Node was made, and the job failed.
// The step's own lines are run here, as the workflow file holds them, with
// stand-ins for kubectl and sleep.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const yaml = require('js-yaml');

const REPO = path.resolve(__dirname, '../../..');
const job = yaml.load(fs.readFileSync(path.join(REPO, '.github/workflows/ci-kubernetes.yml'), 'utf8')).jobs.k3s;
const step = job.steps.find((s) => s.name === 'Install k3s as the guide does');
const guide = fs.readFileSync(path.join(REPO, 'Documentation/Server_Operations/OSCAR - k3s on one VPS.md'), 'utf8');

// From the line after the kubeconfig is in place to the wait for the Node's
// condition: what stands between k3s's start and the first use of its Node.
const lines = step.run.split('\n');
const kubeconfig = lines.findIndex((l) => l.startsWith('sudo chown ') && l.endsWith(' ~/.kube/config'));
const wait = lines.findIndex((l) => l.startsWith('kubectl wait node --all '));
const between = lines.slice(kubeconfig + 1, wait + 1);
const scriptOf = (body) => `${[lines[0], ...body].join('\n')}\n`;

// OSCAR_TEST_BASH=1 runs them on Windows too, under Git Bash.
const hasBash = (process.platform !== 'win32' || process.env.OSCAR_TEST_BASH === '1')
  && spawnSync('bash', ['-c', 'command -v grep'], { encoding: 'utf8' }).status === 0;
const bashTest = hasBash ? test : test.skip;

// The machine's Node is there from the call numbered $STUB_NODE_FROM on (0:
// never), and a look among the first $STUB_REFUSED calls is refused, as by a
// server that does not listen yet. A wait with no Node ends as kubectl's does.
const KUBECTL_STUB = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$STUB_DIR/kubectl.log"
calls=$(grep -c '' "$STUB_DIR/kubectl.log")
there() { [ "$STUB_NODE_FROM" -gt 0 ] && [ "$calls" -ge "$STUB_NODE_FROM" ]; }
case "$*" in
  'get nodes -o name')
    if [ "$calls" -le "$STUB_REFUSED" ]; then echo "The connection to the server 127.0.0.1:6443 was refused" >&2; exit 1; fi
    if there; then echo "node/machine"; fi
    ;;
  'wait node --all '*)
    if ! there; then echo "error: no matching resources found" >&2; exit 1; fi
    echo "node/machine condition met"
    ;;
  *)
    echo "the stand-in was asked something else: $*" >&2; exit 64
    ;;
esac
`;
// The pause asked for is written down, and not waited for.
const SLEEP_STUB = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$STUB_DIR/sleep.log"
`;

describe('the wait for the machine\'s Node, in the step that installs k3s (ci-kubernetes.yml)', () => {
  let root;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-k3s-node-'));
    fs.mkdirSync(path.join(root, 'bin'));
    fs.writeFileSync(path.join(root, 'bin', 'kubectl'), KUBECTL_STUB, { mode: 0o755 });
    fs.writeFileSync(path.join(root, 'bin', 'sleep'), SLEEP_STUB, { mode: 0o755 });
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  const linesOf = (name) => {
    const file = path.join(root, name);
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) : [];
  };

  // The lines, with the call from which the Node is there and how many of the
  // first calls are refused.
  function run(body, nodeFrom, refused = 0) {
    fs.writeFileSync(path.join(root, 'step.sh'), scriptOf(body));
    const r = spawnSync('bash', [path.join(root, 'step.sh')], {
      encoding: 'utf8',
      timeout: 60000,
      env: {
        ...process.env,
        PATH: `${path.join(root, 'bin')}${path.delimiter}${process.env.PATH}`,
        STUB_DIR: root,
        STUB_NODE_FROM: String(nodeFrom),
        STUB_REFUSED: String(refused),
      },
    });
    const asked = linesOf('kubectl.log');
    return {
      status: r.status,
      out: `${r.stdout}${r.stderr}`,
      looks: asked.filter((l) => l === 'get nodes -o name').length,
      waits: asked.filter((l) => l.startsWith('wait node --all ')),
      last: asked.at(-1),
      pauses: linesOf('sleep.log').map(Number),
    };
  }

  test('the step looks for the Node a bounded time before its one wait, and says why it fails', () => {
    expect(lines[0]).toBe('set -euo pipefail');
    expect(kubeconfig).toBeGreaterThan(-1);
    expect(wait).toBeGreaterThan(kubeconfig);
    expect(lines.filter((l) => l.startsWith('kubectl wait node '))).toEqual([lines[wait]]);
    expect(lines[wait]).toBe('kubectl wait node --all --for=condition=Ready --timeout=180s');
    const code = between.map((l) => l.trim()).filter((l) => !l.startsWith('#'));
    expect(code[0]).toBe('registered=no');
    const tries = /^for _ in \$\(seq 1 (\d+)\); do$/.exec(code[1]);
    const pause = /^sleep (\d+)$/.exec(code[3]);
    expect(tries).not.toBeNull();
    expect(pause).not.toBeNull();
    // About three minutes, as the wait that follows.
    expect(Number(tries[1]) * Number(pause[1])).toBeGreaterThanOrEqual(120);
    expect(Number(tries[1]) * Number(pause[1])).toBeLessThanOrEqual(300);
    // The look is the condition of an `if`, its errors left out: a server
    // that refuses, or lists nothing, is asked again.
    expect(code[2]).toBe('if [ -n "$(kubectl get nodes -o name 2> /dev/null)" ]; then registered=yes; break; fi');
    expect(code[4]).toBe('done');
    expect(code[5]).toMatch(/^if \[ "\$registered" != yes \]; then echo "::error::[^"]*Node[^"]*"; exit 1; fi$/);
    expect(code[6]).toBe(lines[wait]);
    expect(code).toHaveLength(7);
  });

  bashTest('a Node there at the first look is waited for at once, without a pause', () => {
    const r = run(between, 1);
    expect(r.status).toBe(0);
    expect(r.looks).toBe(1);
    expect(r.waits).toHaveLength(1);
    expect(r.pauses).toEqual([]);
    expect(r.out).toContain('node/machine condition met');
  });

  bashTest('a Node registered late is looked for until it is there, and only then waited for', () => {
    const r = run(between, 6);
    expect(r.status).toBe(0);
    expect(r.looks).toBe(6);
    expect(r.pauses).toHaveLength(5);
    expect(r.waits).toHaveLength(1);
    expect(r.last).toBe(r.waits[0]);
    expect(r.out).not.toContain('no matching resources found');
    expect(r.out).not.toContain('::error::');
  });

  bashTest('a server that refuses the first looks is asked again, and its refusals are not printed', () => {
    const r = run(between, 5, 3);
    expect(r.status).toBe(0);
    expect(r.looks).toBe(5);
    expect(r.waits).toHaveLength(1);
    expect(r.out).not.toContain('refused');
  });

  bashTest('the Node may come at the last look allowed', () => {
    const tries = Number(/seq 1 (\d+)/.exec(between.join('\n'))[1]);
    const r = run(between, tries);
    expect(r.status).toBe(0);
    expect(r.looks).toBe(tries);
    expect(r.waits).toHaveLength(1);
  });

  bashTest('with no Node after about three minutes the step fails by itself, and the wait is not run', () => {
    const r = run(between, 0);
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/^::error::.*Node/m);
    expect(r.out).not.toContain('no matching resources found');
    expect(r.waits).toEqual([]);
    expect(r.looks).toBe(r.pauses.length);
    const waited = r.pauses.reduce((sum, seconds) => sum + seconds, 0);
    expect(waited).toBeGreaterThanOrEqual(120);
    expect(waited).toBeLessThanOrEqual(300);
  });

  // What the step was: the stand-ins tell it from what it is now.
  bashTest('the wait alone ends at once while the Node is not registered, as it did on #1820', () => {
    const late = run([lines[wait]], 2);
    expect(late.status).toBe(1);
    expect(late.out).toContain('error: no matching resources found');
    expect(late.looks).toBe(0);
    fs.rmSync(path.join(root, 'kubectl.log'));
    const there = run([lines[wait]], 1);
    expect(there.status).toBe(0);
  });

  // The guide gives no such wait after the installation: a person asks `get
  // nodes`, and the table says what the same moment looks like.
  test('the guide says what `get nodes` answers before the machine is registered', () => {
    const install = guide.indexOf('curl -sfL https://get.k3s.io | INSTALL_K3S_VERSION=');
    const check = guide.indexOf('\nsudo kubectl get nodes\n', install);
    expect(install).toBeGreaterThan(-1);
    expect(check).toBeGreaterThan(install);
    expect(guide.slice(install, check)).not.toContain('kubectl wait');
    const row = guide.split('\n').find((l) => l.startsWith('| `get nodes` |'));
    expect(row).toContain('*No resources found*');
    expect(row).toContain('has not registered the machine yet');
  });
});
