// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * The nodes' own addresses and the run pods (#1502).
 *
 * A run pod may reach public addresses, and a node's own address can be one.
 * NetworkPolicy cannot say "the nodes", so OSCAR_Deploy/kubernetes/apply-runs.sh
 * reads their addresses from the cluster and adds each to the exceptions of
 * the runs' policy, by its place in that file. These tests hold the script to
 * the file, run it with a kubectl of their own (bash, so not on Windows), and
 * hold the guides and the CI to it. The real check is the CI's, on its k3s
 * (ci/node-addresses.sh).
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const yaml = require('js-yaml');

const REPO = path.resolve(__dirname, '../../..');
const K8S = path.join(REPO, 'OSCAR_Deploy/kubernetes');
const read = (...parts) => fs.readFileSync(path.join(REPO, ...parts), 'utf8');

const script = read('OSCAR_Deploy/kubernetes/apply-runs.sh');
const policyText = read('OSCAR_Deploy/kubernetes/runs/network-policy.yaml');
const policy = yaml.load(policyText);

const hasBash = process.platform !== 'win32' && spawnSync('bash', ['-c', 'true']).status === 0;
const bashTest = hasBash ? test : test.skip;

describe('the rule of the runs\' policy the script adds to', () => {
  const rule = policy.spec.egress[2];

  test('the third egress rule is the providers\': an IPv4 block, then an IPv6 block, any port', () => {
    expect(policy.metadata).toEqual({ name: 'oscar-run', namespace: 'oscar-runs' });
    expect(rule.ports).toBeUndefined();
    expect(rule.to.map(to => Object.keys(to))).toEqual([['ipBlock'], ['ipBlock']]);
    expect(rule.to.map(to => to.ipBlock.cidr)).toEqual(['0.0.0.0/0', '::/0']);
    expect(rule.to[0].ipBlock.except).toEqual(['10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12', '192.168.0.0/16']);
    expect(rule.to[1].ipBlock.except).toEqual(['fc00::/7', 'fe80::/10', '::1/128']);
  });

  test('no other rule names addresses: a node\'s address is open nowhere else', () => {
    const others = policy.spec.egress.filter(r => r !== rule);
    expect(others).toHaveLength(2);
    expect(JSON.stringify(others)).not.toContain('ipBlock');
  });

  test('the script names those two blocks by their place, and the file says to keep them there', () => {
    expect(script).toContain('path: /spec/egress/2/to/$block/ipBlock/except/-');
    expect(script).toMatch(/block=0\n\s+range="\$address\/32"/);
    expect(script).toMatch(/block=1\n\s+range="\$address\/128"/);
    expect(policyText).toContain('../apply-runs.sh');
    expect(policyText).toContain('keep them there');
  });
});

describe('apply-runs.sh, with a kubectl of the test\'s own', () => {
  const made = [];
  afterAll(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }); });

  /** Runs the script in a copy of its folder; `nodes` is what the cluster answers. */
  function run({ internal = '', external = '', given, failing = false, applyFailures = 0 } = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-apply-runs-'));
    made.push(root);
    const kube = path.join(root, 'kubernetes');
    fs.mkdirSync(path.join(kube, 'runs'), { recursive: true });
    fs.copyFileSync(path.join(K8S, 'apply-runs.sh'), path.join(kube, 'apply-runs.sh'));
    fs.copyFileSync(path.join(K8S, 'runs/network-policy.yaml'), path.join(kube, 'runs/network-policy.yaml'));
    const bin = path.join(root, 'bin');
    fs.mkdirSync(bin);
    const calls = path.join(root, 'calls');
    fs.writeFileSync(path.join(bin, 'kubectl'), [
      '#!/usr/bin/env bash',
      'echo "$*" >> "$STUB_CALLS"',
      'case "$*" in',
      '  *InternalIP*) if [ -n "$STUB_FAILING" ]; then exit 1; fi; printf "%s" "$STUB_INTERNAL" ;;',
      '  *ExternalIP*) printf "%s" "$STUB_EXTERNAL" ;;',
      // The first STUB_APPLY_FAILURES applies fail as a new namespace's can (#1505).
      '  "apply -k "*) if [ "$(grep -c "^apply" "$STUB_CALLS")" -le "$STUB_APPLY_FAILURES" ]; then echo "Error from server (AlreadyExists): serviceaccounts default already exists" >&2; exit 1; fi ;;',
      'esac',
      '',
    ].join('\n'));
    fs.chmodSync(path.join(bin, 'kubectl'), 0o755);
    const env = { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, STUB_CALLS: calls, STUB_INTERNAL: internal, STUB_EXTERNAL: external, STUB_FAILING: failing ? '1' : '', STUB_APPLY_FAILURES: String(applyFailures) };
    delete env.NODE_ADDRESSES;
    delete env.KUBECTL;
    if (given !== undefined) env.NODE_ADDRESSES = given;
    const result = spawnSync('bash', [path.join(kube, 'apply-runs.sh')], { env, encoding: 'utf8' });
    const file = path.join(kube, 'overlays/site-runs/kustomization.yaml');
    return {
      status: result.status,
      stdout: result.stdout,
      stderr: result.stderr,
      written: fs.existsSync(file) ? yaml.load(fs.readFileSync(file, 'utf8')) : null,
      calls: fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trim().split('\n') : [],
      site: path.join(kube, 'overlays/site-runs'),
    };
  }

  /** The policy with the patch of a written kustomization applied, as kustomize adds to a list. */
  function patched(written) {
    const result = structuredClone(policy);
    for (const op of yaml.load(written.patches[0].patch)) {
      expect(op.op).toBe('add');
      const parts = op.path.split('/').slice(1);
      expect(parts.pop()).toBe('-');
      let at = result;
      for (const part of parts) at = at[/^\d+$/.test(part) ? Number(part) : part];
      expect(Array.isArray(at)).toBe(true);
      at.push(op.value);
    }
    return result;
  }
  const exceptionsOf = (written) => patched(written).spec.egress[2].to.map(to => to.ipBlock.except);
  const before = policy.spec.egress[2].to.map(to => to.ipBlock.except);

  bashTest('each node address the cluster knows becomes an exception, in the block of its family', () => {
    const r = run({ internal: '203.0.113.7 10.0.0.5', external: '2001:db8::7' });
    expect(r.status).toBe(0);
    expect(r.written.resources).toEqual(['../../runs']);
    expect(r.written.patches).toHaveLength(1);
    expect(r.written.patches[0].target).toEqual({ kind: 'NetworkPolicy', name: 'oscar-run' });
    expect(exceptionsOf(r.written)).toEqual([
      [...before[0], '10.0.0.5/32', '203.0.113.7/32'],
      [...before[1], '2001:db8::7/128'],
    ]);
    expect(r.calls.at(-1)).toBe(`apply -k ${r.site}`);
    expect(r.stdout).toContain('Closed to the run pods, besides private addresses: 10.0.0.5 2001:db8::7 203.0.113.7');
  });

  bashTest('an address given is added to the cluster\'s, each one once', () => {
    const r = run({ internal: '203.0.113.7', given: '198.51.100.9  203.0.113.7' });
    expect(r.status).toBe(0);
    expect(exceptionsOf(r.written)[0]).toEqual([...before[0], '198.51.100.9/32', '203.0.113.7/32']);
    expect(exceptionsOf(r.written)[1]).toEqual(before[1]);
  });

  bashTest('everything else of the policy is as the file has it', () => {
    const r = run({ internal: '203.0.113.7' });
    const after = patched(r.written);
    after.spec.egress[2].to[0].ipBlock.except.pop();
    expect(after).toEqual(policy);
  });

  bashTest.each([
    ['a range', '203.0.113.0/24'],
    ['a name', 'node1.example.org'],
    ['a quote', '203.0.113.7"'],
    ['a command', '$(id)'],
    ['two values in one', '203.0.113.7;id'],
    ['one colon only', 'ab:cd'],
    ['a zone', 'fe80::1%eth0'],
  ])('what is not an IP address is refused and nothing is applied: %s', (_what, value) => {
    const r = run({ internal: '203.0.113.7', given: value });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('Not an IP address');
    expect(r.written).toBeNull();
    expect(r.calls.some(call => call.startsWith('apply'))).toBe(false);
  });

  bashTest('no address read: nothing is applied', () => {
    const r = run({});
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('No node address read from the cluster');
    expect(r.written).toBeNull();
    expect(r.calls.some(call => call.startsWith('apply'))).toBe(false);
  });

  // #1505: Kubernetes makes a new namespace's default service account itself,
  // and an apply that makes the namespace can meet it and fail.
  bashTest('an apply that fails is tried once more, and the second one counts', () => {
    const r = run({ internal: '203.0.113.7', applyFailures: 1 });
    expect(r.status).toBe(0);
    expect(r.calls.filter(call => call.startsWith('apply'))).toEqual([`apply -k ${r.site}`, `apply -k ${r.site}`]);
    expect(r.stderr).toContain('Applying once more');
    expect(r.stdout).toContain('Closed to the run pods, besides private addresses: 203.0.113.7');
  });

  bashTest('an apply that fails twice fails the script, which does not say anything is closed', () => {
    const r = run({ internal: '203.0.113.7', applyFailures: 2 });
    expect(r.status).not.toBe(0);
    expect(r.calls.filter(call => call.startsWith('apply'))).toHaveLength(2);
    expect(r.stdout).not.toContain('Closed to the run pods');
  });

  bashTest('an apply that passes is not made twice', () => {
    const r = run({ internal: '203.0.113.7' });
    expect(r.calls.filter(call => call.startsWith('apply'))).toHaveLength(1);
    expect(r.stderr).not.toContain('Applying once more');
  });

  bashTest('the cluster not answering: nothing is applied, even with an address given', () => {
    const r = run({ failing: true, given: '203.0.113.7' });
    expect(r.status).not.toBe(0);
    expect(r.written).toBeNull();
    expect(r.calls.some(call => call.startsWith('apply'))).toBe(false);
  });
});

describe('where the script is used', () => {
  const k3sGuide = read('Documentation/Server_Operations/OSCAR - k3s on one VPS.md');
  const guide = read('Documentation/Server_Operations/OSCAR - Kubernetes and OpenShift Deployment Guide.md');
  const workflow = read('.github/workflows/ci-kubernetes.yml');
  const check = read('OSCAR_Deploy/kubernetes/ci/node-addresses.sh');
  const probe = read('OSCAR_Deploy/kubernetes/ci/probe-run-network.sh');
  const lines = (text) => text.split(/\r?\n/).map(line => line.trim());

  test('git leaves alone the folder it writes', () => {
    expect(script).toContain('site="$here/overlays/site-runs"');
    expect(read('.gitignore').split(/\r?\n/)).toContain('OSCAR_Deploy/kubernetes/overlays/site-runs/');
  });

  test('the k3s guide runs it wherever it applied the runs\' namespace: new machine, from a backup, a new release', () => {
    expect(lines(k3sGuide).filter(line => line === 'sudo OSCAR_Deploy/kubernetes/apply-runs.sh')).toHaveLength(3);
    expect(lines(k3sGuide).filter(line => line === 'sudo kubectl apply -k OSCAR_Deploy/kubernetes/runs')).toEqual([]);
    expect(k3sGuide).toContain('**Do not apply `OSCAR_Deploy/kubernetes/runs` by\n  itself afterwards**');
    expect(k3sGuide).toContain('OSCAR_Deploy/kubernetes/ci/probe-run-network.sh node-check "$ADDRESS" 6443');
  });

  test('the Kubernetes guide names it for nodes with public addresses', () => {
    expect(lines(guide)).toContain('OSCAR_Deploy/kubernetes/apply-runs.sh');
    expect(guide).toContain('**Where the nodes have public addresses**');
  });

  test('the CI checks it on its k3s: open with the namespace alone, closed after the script', () => {
    expect(workflow).toContain('run: OSCAR_Deploy/kubernetes/ci/node-addresses.sh');
    expect(check).toContain('test "$before" = open');
    expect(check).toContain('"$apply"\n');
    expect(check).toContain('NODE_ADDRESSES="$STAND_IN" "$apply"');
    expect(check).toContain('test "$result" = closed');
    expect(check).toMatch(/^STAND_IN=203\.0\.113\.10$/m);
    // The steps after it run with the policy the script made.
    expect(workflow.indexOf('ci/node-addresses.sh')).toBeLessThan(workflow.indexOf('The runs of a batch in one kept pod (ci/kept-pods.sh)'));
  });

  test('a new runs\' namespace is applied a second time when the first apply fails: the script, the CI, the guide (#1505)', () => {
    expect(script).toContain('if ! "$KUBECTL" apply -k "$site"; then');
    for (const dir of ['OSCAR_Deploy/kubernetes/runs', 'OSCAR_Deploy/kubernetes/ci/pod-runs']) {
      expect(lines(workflow)).toContain(`kubectl apply -k ${dir} || kubectl apply -k ${dir}`);
      expect(lines(workflow).filter(line => line === `kubectl apply -k ${dir}`)).toEqual([]);
    }
    expect(guide).toContain('serviceaccounts "default" already exists');
    expect(guide).toContain('Run the command again');
  });

  // The probe's own tests are in run-pod-probe.test.js.
  test('the probe says nothing of a pod that did not run, or that ended without an answer', () => {
    expect(probe).toContain('The probe pod did not run');
    expect(probe).toContain('The probe pod ended without an answer');
    expect(probe).not.toContain('else echo closed');
  });
});
