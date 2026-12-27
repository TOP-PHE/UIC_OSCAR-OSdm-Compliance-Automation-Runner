// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * Kept run pods in the metrics, OSCAR · Overview and the alerts (#1309; part
 * 5 = #1324): what the server writes is what the dashboard and the alert read.
 */

const fs = require('node:fs');
const path = require('node:path');
const yaml = require('js-yaml');
const { randomUUID } = require('node:crypto');
const metrics = require('../../src/utils/metrics');
const keptPods = require('../../src/worker/keptPods');

const DEPLOY = path.join(__dirname, '..', '..', '..', 'OSCAR_Deploy');
const dashboard = JSON.parse(fs.readFileSync(path.join(DEPLOY, 'grafana', 'dashboards', 'oscar-overview.json'), 'utf8'));
const rules = yaml.load(fs.readFileSync(path.join(DEPLOY, 'prometheus', 'alerts', 'oscar-alerts.yml'), 'utf8'));
const clusterRules = yaml.loadAll(fs.readFileSync(path.join(DEPLOY, 'kubernetes', 'monitoring', 'oscar', 'prometheus-rules.yaml'), 'utf8'));

const NAMES = ['oscar_kept_pod_runs_total', 'oscar_kept_pods', 'oscar_kept_pods_stopped_total'];
const keptNamesIn = (exprs) => [...new Set(exprs.flatMap((e) => e.match(/\boscar_kept_pod[a-z_]*/g) || []))].sort();

afterEach(() => keptPods._clear());

describe('the metrics', () => {
  test('the server writes the three, each with its one label', async () => {
    const written = new Set((await metrics.register.getMetricsAsJSON()).map((f) => f.name));
    for (const name of NAMES) expect([name, written.has(name)]).toEqual([name, true]);
    expect(metrics.keptPodsByState.labelNames).toEqual(['state']);
    expect(metrics.keptPodRuns.labelNames).toEqual(['pod']);
    expect(metrics.keptPodsStopped.labelNames).toEqual(['reason']);
    expect(metrics.KEPT_POD_STATES).toEqual(['new', 'waiting', 'running']);
    expect(metrics.KEPT_POD_RUNS).toEqual(['first', 'again']);
  });

  test('the pods by state are read from the pods\' record at each scrape', async () => {
    const batch = { companyId: randomUUID(), userId: randomUUID(), batchId: randomUUID() };
    keptPods.open(batch);
    keptPods.open(batch);
    const waiting = keptPods.open(batch);
    const answer = keptPods.ask(waiting.secret, '10.42.0.17', null);
    await new Promise((r) => setImmediate(r));
    const values = (await metrics.keptPodsByState.get()).values;
    const of = (state) => values.find((v) => v.labels.state === state)?.value;
    expect([of('new'), of('waiting'), of('running')]).toEqual([2, 1, 0]);
    keptPods.endBatch(batch);
    await answer;
    const after = (await metrics.keptPodsByState.get()).values;
    expect(after.map((v) => v.value)).toEqual([0, 0, 0]);
  });

  test('the states counted are the record\'s own', () => {
    const batch = { companyId: randomUUID(), userId: randomUUID(), batchId: randomUUID() };
    keptPods.open(batch);
    expect(metrics.KEPT_POD_STATES).toContain(keptPods.snapshot()[0].state);
  });
});

describe('OSCAR · Overview', () => {
  const row = dashboard.panels.find((p) => p.type === 'row' && /^Kept run pods/.test(p.title));
  const panels = dashboard.panels.filter((p) => p.type !== 'row' && p.gridPos.y === row.gridPos.y + 1);

  test('a row of three panels, under the steps of a run, ids unique', () => {
    expect(row.title).toBe('Kept run pods, RUN_KEPT_PODS=on (#1309)');
    expect(panels.map((p) => p.title)).toEqual(['Kept pods, by state', 'Runs handed to a kept pod, a minute', 'Kept pods given up, by reason, in 15 minutes']);
    const steps = dashboard.panels.find((p) => p.type === 'row' && /^A run's time, step by step/.test(p.title));
    expect(row.gridPos.y).toBeGreaterThan(steps.gridPos.y);
    const ids = dashboard.panels.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    // No two panels share a place.
    const cells = new Set();
    for (const p of dashboard.panels) {
      for (let y = p.gridPos.y; y < p.gridPos.y + p.gridPos.h; y++) {
        for (let x = p.gridPos.x; x < p.gridPos.x + p.gridPos.w; x++) {
          const cell = `${x},${y}`;
          expect([p.id, cell, cells.has(cell)]).toEqual([p.id, cell, false]);
          cells.add(cell);
        }
      }
    }
  });

  test('the panels read the metrics the server writes, by their labels', () => {
    const exprs = panels.flatMap((p) => p.targets.map((t) => t.expr));
    expect(keptNamesIn(exprs)).toEqual(NAMES);
    expect(exprs).toEqual([
      'sum by (state) (oscar_kept_pods)',
      'sum by (pod) (rate(oscar_kept_pod_runs_total[5m])) * 60',
      'sum by (reason) (increase(oscar_kept_pods_stopped_total[15m]))',
    ]);
  });
});

describe('the alert', () => {
  const group = rules.groups.find((g) => g.name === 'oscar.kept-pods');

  test('a call the pod\'s program never makes is critical, by the reason the server writes', () => {
    expect(group.rules.map((r) => r.alert)).toEqual(['OscarKeptPodProtocolFault']);
    const [rule] = group.rules;
    expect(rule.expr).toBe('sum(increase(oscar_kept_pods_stopped_total{reason="protocol"}[15m])) > 0');
    expect(keptPods.STOP.PROTOCOL).toBe('protocol');
    expect(rule.labels.severity).toBe('critical');
    expect(rule.annotations.runbook).toBe('Documentation/Server_Operations/OSCAR - k3s on one VPS.md#kept-run-pods');
  });

  test('the runbook\'s section exists, and the cluster has the same rule', () => {
    const guide = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'Documentation', 'Server_Operations', 'OSCAR - k3s on one VPS.md'), 'utf8');
    expect(guide).toMatch(/^### Kept run pods$/m);
    const cluster = clusterRules.find((d) => d?.kind === 'PrometheusRule').spec.groups.find((g) => g.name === 'oscar.kept-pods');
    expect(cluster.rules.map((r) => [r.alert, r.expr])).toEqual(group.rules.map((r) => [r.alert, r.expr]));
  });
});

describe('the manifests and the proof on a cluster', () => {
  const K8S = path.join(DEPLOY, 'kubernetes');
  const read = (...parts) => fs.readFileSync(path.join(...parts), 'utf8');

  const settingOf = (overlay) => {
    const settings = (yaml.load(read(K8S, 'overlays', overlay, 'kustomization.yaml')).configMapGenerator || []).find((g) => g.name === 'oscar-settings');
    return { behavior: settings?.behavior, lines: (settings?.literals || []).filter((l) => l.startsWith('RUN_KEPT_PODS=')) };
  };

  // #1727: on in the k3s overlay, the maintainer's choice for k3s on one
  // machine. Off everywhere else: the base says so and no other overlay,
  // nor the component, sets the key.
  test('off in the base settings, on in the k3s overlay alone, never set by the component', () => {
    expect(read(K8S, 'base', 'settings.env')).toMatch(/^RUN_KEPT_PODS=off$/m);
    expect(settingOf('k3s')).toEqual({ behavior: 'merge', lines: ['RUN_KEPT_PODS=on'] });
    const overlays = fs.readdirSync(path.join(K8S, 'overlays'));
    expect(overlays).toEqual(expect.arrayContaining(['k3s', 'kubernetes', 'openshift']));
    for (const overlay of overlays.filter((o) => o !== 'k3s')) expect([overlay, settingOf(overlay).lines]).toEqual([overlay, []]);
    const component = yaml.load(read(K8S, 'components', 'pod-runs', 'kustomization.yaml'));
    const set = component.configMapGenerator.flatMap((g) => g.literals || []);
    expect(set.filter((l) => l.startsWith('RUN_KEPT_PODS='))).toEqual([]);
  });

  // #1476: with kept pods, a run's end is taken only with the value the
  // server gave for that run, from server 1.11.597 (release 2026.638) on: an
  // overlay that has them on names a release that has it, for both images.
  test('the k3s overlay, which has them on, names a release whose server and run image give each run its value', () => {
    const overlay = yaml.load(read(K8S, 'overlays', 'k3s', 'kustomization.yaml'));
    const tag = overlay.images.find((i) => i.newName === 'ghcr.io/top-phe/oscar').newTag;
    const releases = JSON.parse(read(__dirname, '..', '..', '..', 'compatibility.json')).releases;
    const listed = releases.find((r) => `release-${r.release}` === tag);
    expect([tag, Boolean(listed)]).toEqual([tag, true]);
    const [major, minor, patch] = listed.server.split('.').map(Number);
    expect([major, minor]).toEqual([1, 11]);
    expect(patch).toBeGreaterThanOrEqual(597);
    const dispatcher = overlay.patches.map((p) => yaml.load(p.patch)).find((p) => p?.metadata?.name === 'oscar-dispatcher-settings');
    expect(dispatcher.data.RUN_IMAGE).toBe(`ghcr.io/top-phe/oscar-run:${tag}`);
  });

  test('the guide\'s line finds the overlay\'s setting once, and sets it either way', () => {
    const guide = read(__dirname, '..', '..', '..', 'Documentation', 'Server_Operations', 'OSCAR - k3s on one VPS.md');
    const seds = guide.match(/sed -i "s\/RUN_KEPT_PODS=o\[nf\]\*\/RUN_KEPT_PODS=\$KEPT_PODS\/" OSCAR_Deploy\/kubernetes\/overlays\/site\/kustomization\.yaml/g);
    expect(seds).toHaveLength(2);                         // the release block and the switch
    const overlay = read(K8S, 'overlays', 'k3s', 'kustomization.yaml');
    expect(overlay.match(/RUN_KEPT_PODS=o[nf]*/g)).toEqual(['RUN_KEPT_PODS=on']);
    const off = overlay.replace(/RUN_KEPT_PODS=o[nf]*/, 'RUN_KEPT_PODS=off');
    expect(off).not.toBe(overlay);
    expect(off.replace(/RUN_KEPT_PODS=o[nf]*/, 'RUN_KEPT_PODS=on')).toBe(overlay);
    // The release block's answer, as the guide prints it, is the overlay's:
    // an operator who copies the block as it is keeps what the overlay gives.
    const block = /^RELEASE=release-YYYY\.NNN .*\nKEPT_PODS=(\w+) /m.exec(guide);
    expect(block?.[1]).toBe('on');
    // The switch of section 9 shows the way out.
    expect(guide).toMatch(/^KEPT_PODS=off +# ← yours: off, or on to go back$/m);
  });

  const stepsOf = (job) => yaml.load(read(__dirname, '..', '..', '..', '.github', 'workflows', 'ci-kubernetes.yml')).jobs[job].steps;
  const keptSteps = (job) => stepsOf(job).filter((s) => /kept-pods\.sh/.test(s.run || ''));

  test('kind switches it on and runs ci/kept-pods.sh, on scenarios the simulator has', () => {
    const [step, ...others] = keptSteps('kind');
    expect(others).toEqual([]);
    expect(step.run).toMatch(/kubectl -n oscar set env deployment\/oscar RUN_KEPT_PODS=on/);
    expect(step.run).toMatch(/SMOKE_ACCOUNT_FILE=/);
    expect(step.run).not.toMatch(/KEPT_PODS=off/);
    const script = read(K8S, 'ci', 'kept-pods.sh');
    const codes = JSON.parse(/^scenarios='(\[.*\])'$/m.exec(script)[1]);
    const datafile = JSON.parse(read(__dirname, '..', '..', '..', 'Bruno_Collection', 'data_base', 'simulator_datafile.json'));
    for (const code of codes) expect([code, datafile.scenarios.some((s) => s.code === code)]).toEqual([code, true]);
    expect(codes).toHaveLength(3);
  });

  // #1727: on k3s the overlay has it on. Nothing in the job sets it before
  // the proof (a step that did would prove the step, not the overlay), and
  // the other setting is proved after it.
  test('k3s proves the overlay\'s setting as deployed, then the off setting', () => {
    const steps = stepsOf('k3s');
    const [on, off, ...others] = steps.filter((s) => /kept-pods\.sh/.test(s.run || ''));
    expect(others).toEqual([]);
    const sets = steps.map((s, i) => [i, s.run || '']).filter(([, run]) => /RUN_KEPT_PODS=/.test(run) && /set env|patch|edit|sed/.test(run));
    expect(sets.map(([i]) => i)).toEqual([steps.indexOf(off)]);
    expect(steps.indexOf(on)).toBeLessThan(steps.indexOf(off));
    expect(on.run).toMatch(/SMOKE_ACCOUNT_FILE=\S+ OSCAR_Deploy\/kubernetes\/ci\/kept-pods\.sh$/m);
    expect(on.run).not.toMatch(/KEPT_PODS=/);
    expect(off.run).toMatch(/kubectl -n oscar set env deployment\/oscar RUN_KEPT_PODS=off\n\s*kubectl -n oscar rollout status deployment\/oscar/);
    expect(off.run).toMatch(/^\s*KEPT_PODS=off OSCAR_URL=\S+ SMOKE_ACCOUNT_FILE=\S+ OSCAR_Deploy\/kubernetes\/ci\/kept-pods\.sh$/m);
    // The scenario's run of the smoke step goes to a kept pod too, and the
    // step looks that the server has the setting before it asks for the run.
    const smoke = steps.find((s) => /ci\/smoke\.sh/.test(s.run || ''));
    expect(smoke.run.indexOf('printenv RUN_KEPT_PODS)" = on')).toBeGreaterThan(-1);
    expect(smoke.run.indexOf('printenv RUN_KEPT_PODS)" = on')).toBeLessThan(smoke.run.indexOf('ci/smoke.sh'));
    expect(smoke.run).toContain("grep -q 'started oscar-pod-'");
  });

  test('the script proves either setting: one kept pod for the batch, or a pod for each run and no kept pod', () => {
    const script = read(K8S, 'ci', 'kept-pods.sh');
    expect(script).toContain('KEPT_PODS=${KEPT_PODS:-on}');
    expect(script).toContain('printenv RUN_KEPT_PODS)" = "$KEPT_PODS"');
    // On: one kept pod, no pod of a single run, one run first and two again.
    expect(script).toContain('[ "$kept" = 1 ] || fail');
    expect(script).toContain('[ "$single" = 0 ] || fail');
    expect(script).toContain('[ "$first" = 1 ] && [ "$again" = 2 ] || fail');
    // Off: no kept pod, a pod for each of the three runs, no run handed.
    expect(script).toContain('[ "$kept" = 0 ] || fail');
    expect(script).toContain('[ "$single" = 3 ] || fail');
    expect(script).toContain('[ "$first" = 0 ] && [ "$again" = 0 ] || fail');
    // The runs handed are counted from before the batch: on k3s the smoke
    // step's run was handed to a kept pod before this script.
    expect(script).toContain('first=$(( $(handed first) - first_before ))');
    expect(script).toContain('again=$(( $(handed again) - again_before ))');
    expect(script.indexOf('first_before=$(handed first)')).toBeLessThan(script.indexOf('call POST /v1/runs'));
    // A run's log says where it went, and each setting refuses the other's.
    expect(script).toContain('if [ "$KEPT_PODS" = on ] && [ "$went" = no ]; then fail');
    expect(script).toContain('if [ "$KEPT_PODS" = off ] && [ "$went" = yes ]; then fail');
  });
});

describe('the counters, where they are written', () => {
  test('a pod given up is counted by its reason; a run handed by first or again', async () => {
    const starter = require('../../src/worker/keptPodStarter');
    const pool = require('../../src/worker/keptRunPool');
    const runSecrets = require('../../src/utils/runSecrets');
    const { EventEmitter } = require('node:events');
    const before = async (metric, label, value) => (await metric.get()).values.find((v) => v.labels[label] === value)?.value || 0;
    const stoppedBefore = await before(metrics.keptPodsStopped, 'reason', 'batch-done');
    const firstBefore = await before(metrics.keptPodRuns, 'pod', 'first');
    const againBefore = await before(metrics.keptPodRuns, 'pod', 'again');
    const proc = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill: () => true });
    const batch = { companyId: randomUUID(), userId: randomUUID(), batchId: randomUUID() };
    let secret;
    const started = starter.startKeptPod(batch, { deadlineSeconds: 600, launch: (r) => { secret = r.podSecret; return proc; }, log: { info() {}, warn() {} } });
    keptPods.configure({ hasResults: async () => true });
    pool.configure({ queuedOf: () => 1 });
    const runOf = () => {
      const runId = randomUUID();
      return { runId, envName: 'E', envYml: 'eA==', deadlineSeconds: 600, env: { OSCAR_RUN_SECRET: runSecrets.issue(runId, batch.companyId) } };
    };
    try {
      let call = keptPods.ask(secret, '10.42.0.17', null);
      await new Promise((r) => setImmediate(r));
      const a = runOf();
      pool.launchKeptRun({ batch, run: a });
      await call;
      call = keptPods.ask(secret, '10.42.0.17', { runId: a.runId, nonce: keptPods._endNonceOf(a.runId), code: 0 });
      await new Promise((r) => setImmediate(r));
      const b = runOf();
      pool.launchKeptRun({ batch, run: b });
      await call;
      expect(await before(metrics.keptPodRuns, 'pod', 'first')).toBe(firstBefore + 1);
      expect(await before(metrics.keptPodRuns, 'pod', 'again')).toBe(againBefore + 1);
      keptPods.forget(started.podId, keptPods.STOP.BATCH_DONE);
      expect(await before(metrics.keptPodsStopped, 'reason', 'batch-done')).toBe(stoppedBefore + 1);
    } finally {
      pool._clear();
      starter._clear();
      runSecrets._clear();
    }
  });
});
