// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * run-endpoint-counter.test.js — #1827: a run that ended is counted by where
 * it went (`oscar_runs_by_endpoint_total`), and the alert on failed runs,
 * OscarRunFailureRateHigh, reads the runs that are not the registered
 * simulator's. A batch of the simulator's error simulations ends FAILED by
 * design, and fired the alert with nothing wrong.
 *  - Which addresses are the simulator's, as written then as registered.
 *  - Where a finished run went: read at each end, `other` when not known.
 *  - The server, loaded: the queue's two events count in both counters.
 *  - The rule, on a Docker host and on a cluster, and its unit tests for
 *    promtool (run in CI): the annotations there are the rule's own.
 */

process.env.PORT = '0';

const fs = require('node:fs');
const path = require('node:path');
const yaml = require('js-yaml');
const { randomUUID } = require('node:crypto');
const { loadServer, closeLoadedServers } = require('../helpers/loaded-server');

loadServer();
afterAll(closeLoadedServers);

const { run } = require('../../src/db/db');
const queue = require('../../src/worker/queue');
const metrics = require('../../src/utils/metrics');
const simulatorAdmin = require('../../src/services/simulatorAdmin');
const companyRunMetrics = require('../../src/utils/companyRunMetrics');

const SIMULATOR = 'https://simulator.example';
const register = (url) => run(
  `INSERT INTO server_config (key, value, updated_at, updated_by) VALUES (?, ?, datetime('now'), 'test')
   ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [simulatorAdmin.URL_KEY, url]);
afterAll(() => simulatorAdmin.removeConfig());

describe('which addresses are the simulator\'s', () => {
  const UNDER_A_PATH = 'https://host.example/sim';
  test.each([
    ['a provider of it', SIMULATOR, 'https://simulator.example/gamma', true],
    ['a provider, deeper, the host in capitals and the port written', SIMULATOR, 'https://SIMULATOR.example:443/zeta/v3', true],
    ['its own address', SIMULATOR, 'https://simulator.example', true],
    ['its administration path', SIMULATOR, 'https://simulator.example/admin', false],
    ['under its administration path, in capitals', SIMULATOR, 'https://simulator.example/ADMIN/accounts', false],
    ['its administration path behind dots', SIMULATOR, 'https://simulator.example/x/../admin', false],
    ['the same host on another scheme', SIMULATOR, 'http://simulator.example/gamma', false],
    ['the same host on another port', SIMULATOR, 'https://simulator.example:8443/gamma', false],
    ['another host', SIMULATOR, 'https://provider.example/gamma', false],
    ['a host that only starts like it', SIMULATOR, 'https://simulator.example.other.example/gamma', false],
    ['a simulator under a path: a provider of it', UNDER_A_PATH, 'https://host.example/sim/gamma', true],
    ['a simulator under a path: another path of the host', UNDER_A_PATH, 'https://host.example/other/gamma', false],
    ['a simulator under a path: its administration path', UNDER_A_PATH, 'https://host.example/sim/admin', false],
    ['no simulator', '', 'https://simulator.example/gamma', false],
    ['no address', SIMULATOR, '', false],
    ['an address that is no text', SIMULATOR, null, false],
  ])('%s', (_what, simulator, address, expected) => {
    expect(simulatorAdmin.isAddressOf(simulator, address)).toBe(expected);
  });

  test('the registered simulator is the one read at each call, and with none registered no address is', () => {
    register(SIMULATOR);
    expect(simulatorAdmin.isSimulatorAddress('https://simulator.example/gamma')).toBe(true);
    expect(simulatorAdmin.isSimulatorAddress('https://provider.example/osdm')).toBe(false);
    register('https://provider.example');
    expect(simulatorAdmin.isSimulatorAddress('https://simulator.example/gamma')).toBe(false);
    expect(simulatorAdmin.isSimulatorAddress('https://provider.example/osdm')).toBe(true);
    simulatorAdmin.removeConfig();
    expect(simulatorAdmin.isSimulatorAddress('https://simulator.example/gamma')).toBe(false);
    expect(simulatorAdmin.isSimulatorAddress('https://provider.example/osdm')).toBe(false);
  });
});

describe('where a finished run went', () => {
  const ON_THE_SIMULATOR = 'https://simulator.example/gamma';
  const rows = { sim: { api_base: ON_THE_SIMULATOR }, own: { api_base: 'https://provider.example/osdm' }, none: { api_base: null }, empty: { api_base: '' } };
  // The comparison here is a stand-in that knows one address, whole: the real
  // one is tried above, and with the server loaded below.
  const deps = (over = {}) => ({
    readRow: jest.fn((id) => rows[id]),
    isSimulatorAddress: jest.fn((address) => address === ON_THE_SIMULATOR),
    ...over,
  });

  test('the simulator for a company on it, other for every other one', () => {
    expect(companyRunMetrics.endpointOf('sim', deps())).toBe('simulator');
    expect(companyRunMetrics.endpointOf('own', deps())).toBe('other');
  });

  test('other when the company has no endpoint, or is not found: the address is not even asked', () => {
    for (const id of ['none', 'empty', 'gone']) {
      const d = deps();
      expect(companyRunMetrics.endpointOf(id, d)).toBe('other');
      expect(d.isSimulatorAddress).not.toHaveBeenCalled();
    }
  });

  test('other when the read fails, when the comparison fails, and when it answers anything but true', () => {
    expect(companyRunMetrics.endpointOf('sim', deps({ readRow: () => { throw new Error('database is locked'); } }))).toBe('other');
    expect(companyRunMetrics.endpointOf('sim', deps({ isSimulatorAddress: () => { throw new Error('no such table'); } }))).toBe('other');
    expect(companyRunMetrics.endpointOf('sim', deps({ isSimulatorAddress: () => 'yes' }))).toBe('other');
  });

  test('nothing is kept: the company and the simulator are asked at each run\'s end', () => {
    const d = deps();
    companyRunMetrics.endpointOf('sim', d);
    rows.sim = { api_base: 'https://provider.example/osdm' };
    expect(companyRunMetrics.endpointOf('sim', d)).toBe('other');
    expect(d.readRow).toHaveBeenCalledTimes(2);
    rows.sim = { api_base: ON_THE_SIMULATOR };
  });

  test('one read by key', () => {
    expect(companyRunMetrics.ENDPOINT_SQL).toBe('SELECT api_base FROM companies WHERE id = ?');
  });
});

describe('the server counts an ended run in both counters', () => {
  const ON_SIMULATOR = randomUUID();
  const OWN_SYSTEM = randomUUID();
  const NO_ENDPOINT = randomUUID();
  const company = (id, name, apiBase) => run('INSERT INTO companies (id, name, slug, api_base) VALUES (?, ?, ?, ?)', [id, name, `endpoint-counter-${id.slice(0, 8)}`, apiBase]);
  const setEndpoint = (id, apiBase) => run('UPDATE companies SET api_base = ? WHERE id = ?', [apiBase, id]);

  // Both counters, as { 'simulator FAILED': n, …, 'all FAILED': n }.
  async function counted() {
    const out = {};
    for (const v of (await metrics.runsByEndpoint.get()).values) out[`${v.labels.endpoint} ${v.labels.status}`] = v.value;
    for (const v of (await metrics.runsTotal.get()).values) out[`all ${v.labels.status}`] = v.value;
    return out;
  }
  // What `emit` added to each series.
  async function added(emit) {
    const before = await counted();
    emit();
    const after = await counted();
    const delta = {};
    for (const key of Object.keys(after)) if (after[key] !== (before[key] || 0)) delta[key] = after[key] - (before[key] || 0);
    return delta;
  }
  const completed = (companyId, exitCode) => queue.emit('completed', { runId: randomUUID(), companyId, exitCode });
  const failed = (companyId) => queue.emit('failed', { runId: randomUUID(), companyId, error: 'not started' });

  beforeAll(() => {
    company(ON_SIMULATOR, 'Endpoint Counter Simulator', `${SIMULATOR}/gamma`);
    company(OWN_SYSTEM, 'Endpoint Counter Own', 'https://provider.example/osdm');
    company(NO_ENDPOINT, 'Endpoint Counter None', null);
  });
  beforeEach(() => register(SIMULATOR));

  test('the counter has two labels, and no company in them', () => {
    expect(metrics.runsByEndpoint.labelNames).toEqual(['endpoint', 'status']);
    expect(metrics.runsByEndpoint.name).toBe('oscar_runs_by_endpoint_total');
  });

  test('a company on the simulator: its runs are the simulator\'s, passed or failed', async () => {
    expect(await added(() => { completed(ON_SIMULATOR, 0); completed(ON_SIMULATOR, 1); completed(ON_SIMULATOR, 1); failed(ON_SIMULATOR); }))
      .toEqual({ 'simulator COMPLETED': 1, 'simulator FAILED': 3, 'all COMPLETED': 1, 'all FAILED': 3 });
  });

  test('a company on its own system, one with no endpoint and one that is not found: other', async () => {
    expect(await added(() => { completed(OWN_SYSTEM, 0); completed(OWN_SYSTEM, 2); failed(OWN_SYSTEM); }))
      .toEqual({ 'other COMPLETED': 1, 'other FAILED': 2, 'all COMPLETED': 1, 'all FAILED': 2 });
    expect(await added(() => { completed(NO_ENDPOINT, 1); failed(randomUUID()); failed(undefined); }))
      .toEqual({ 'other FAILED': 3, 'all FAILED': 3 });
  });

  test('the day it was seen: the error simulations count for the simulator, the alert\'s runs stay clean', async () => {
    const delta = await added(() => {
      for (let i = 0; i < 39; i++) completed(ON_SIMULATOR, 1);
      for (let i = 0; i < 11; i++) completed(ON_SIMULATOR, 0);
      for (let i = 0; i < 3; i++) completed(OWN_SYSTEM, 0);
    });
    expect(delta).toEqual({ 'simulator FAILED': 39, 'simulator COMPLETED': 11, 'other COMPLETED': 3, 'all FAILED': 39, 'all COMPLETED': 14 });
  });

  test('a company moved from the simulator to its own system counts from its next run, and back', async () => {
    setEndpoint(ON_SIMULATOR, 'https://provider.example/osdm');
    expect(await added(() => completed(ON_SIMULATOR, 1))).toEqual({ 'other FAILED': 1, 'all FAILED': 1 });
    setEndpoint(ON_SIMULATOR, `${SIMULATOR}/gamma`);
    expect(await added(() => completed(ON_SIMULATOR, 1))).toEqual({ 'simulator FAILED': 1, 'all FAILED': 1 });
  });

  test('a server with no simulator registered, or another one: every run is other', async () => {
    simulatorAdmin.removeConfig();
    expect(await added(() => completed(ON_SIMULATOR, 1))).toEqual({ 'other FAILED': 1, 'all FAILED': 1 });
    register('https://another-simulator.example');
    expect(await added(() => failed(ON_SIMULATOR))).toEqual({ 'other FAILED': 1, 'all FAILED': 1 });
  });

  test('the two counters say the same total', async () => {
    const now = await counted();
    for (const status of ['COMPLETED', 'FAILED']) {
      expect((now[`simulator ${status}`] || 0) + (now[`other ${status}`] || 0)).toBe(now[`all ${status}`]);
    }
  });
});

describe('the rule on failed runs', () => {
  const DEPLOY = path.join(__dirname, '..', '..', '..', 'OSCAR_Deploy');
  const HOST_RULES = path.join(DEPLOY, 'prometheus', 'alerts', 'oscar-alerts.yml');
  const CLUSTER_RULES = path.join(DEPLOY, 'kubernetes', 'monitoring', 'oscar', 'prometheus-rules.yaml');
  const UNIT_TESTS = path.join(DEPLOY, 'prometheus', 'tests', 'run-failure-rate.test.yml');
  const EXPRESSION = '( sum without (status) (rate(oscar_runs_by_endpoint_total{endpoint="other", status="FAILED"}[15m])) / (sum without (status) (rate(oscar_runs_by_endpoint_total{endpoint="other"}[15m])) > 0) ) > 0.5';

  function ruleOf(file, alert) {
    for (const doc of yaml.loadAll(fs.readFileSync(file, 'utf8'))) {
      for (const group of doc?.groups || doc?.spec?.groups || []) {
        for (const rule of group.rules || []) if (rule.alert === alert) return rule;
      }
    }
    return null;
  }
  const oneLine = (expr) => String(expr).replace(/\s+/g, ' ').trim();
  const host = ruleOf(HOST_RULES, 'OscarRunFailureRateHigh');
  const cluster = ruleOf(CLUSTER_RULES, 'OscarRunFailureRateHigh');
  const cases = yaml.load(fs.readFileSync(UNIT_TESTS, 'utf8'));

  test('on a Docker host and on a cluster it reads the runs that are not the simulator\'s, and nothing else', () => {
    for (const rule of [host, cluster]) {
      expect(oneLine(rule.expr)).toBe(EXPRESSION);
      expect(rule.for).toBe('10m');
      expect(rule.labels).toEqual({ severity: 'warning' });
    }
    expect(cluster.annotations).toEqual(host.annotations);
    expect(host.annotations.description).toContain('the runs of the simulator registered on this server left out');
  });

  test('the rule that says the queue is stuck still reads every run: a simulator\'s run ending is a run ending', () => {
    for (const file of [HOST_RULES, CLUSTER_RULES]) {
      expect(oneLine(ruleOf(file, 'OscarQueueStuck').expr)).toBe('oscar_queue_depth > 0 unless sum without (status) (rate(oscar_runs_total[10m])) > 0');
    }
  });

  test('its unit tests are of this rule, on series the server writes', () => {
    expect(cases.rule_files).toEqual(['../alerts/oscar-alerts.yml']);
    expect(cases.tests.length).toBeGreaterThanOrEqual(6);
    for (const c of cases.tests) {
      for (const input of c.input_series) {
        expect(input.series).toMatch(/^oscar_runs_by_endpoint_total\{endpoint="(simulator|other)", status="(COMPLETED|FAILED)", job="oscar-server", instance="oscar:3001"\}$/);
      }
      for (const at of c.alert_rule_test) expect(at.alertname).toBe('OscarRunFailureRateHigh');
    }
  });

  test('where they expect the alert, its labels and annotations are the rule\'s own', () => {
    const expected = cases.tests.flatMap((c) => c.alert_rule_test).flatMap((at) => at.exp_alerts || []);
    expect(expected.length).toBeGreaterThanOrEqual(3);
    const [before, after] = host.annotations.summary.split('{{ $value | humanizePercentage }}');
    for (const alert of expected) {
      expect(alert.exp_labels).toEqual({ severity: 'warning', endpoint: 'other', job: 'oscar-server', instance: 'oscar:3001' });
      expect(Object.keys(alert.exp_annotations).sort()).toEqual(Object.keys(host.annotations).sort());
      expect(alert.exp_annotations.description).toBe(host.annotations.description);
      const { summary } = alert.exp_annotations;
      expect(summary.startsWith(before) && summary.endsWith(after)).toBe(true);
      expect(summary.slice(before.length, summary.length - after.length)).toMatch(/^\d{1,3}(\.\d{1,2})?%$/);
    }
  });

  test('they hold the two cases the rule was changed for, and neither expects the alert', () => {
    const quiet = cases.tests.filter((c) => c.alert_rule_test.every((at) => !at.exp_alerts));
    const simulatorOnly = quiet.filter((c) => c.input_series.every((s) => s.series.includes('endpoint="simulator"')));
    const besideOthers = quiet.filter((c) => c.input_series.some((s) => s.series.includes('endpoint="simulator", status="FAILED"'))
      && c.input_series.some((s) => s.series.includes('endpoint="other"')));
    expect(simulatorOnly).toHaveLength(1);
    expect(besideOthers).toHaveLength(1);
  });
});
