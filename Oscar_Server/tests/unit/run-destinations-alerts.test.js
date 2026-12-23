// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * run-destinations-alerts.test.js — #1685: the alert on the destinations of
 * the runs' container holds together with what it reads and what is said of
 * it.
 *
 *   the rule       OSCAR_Deploy/prometheus/alerts/oscar-alerts.yml, group
 *                  oscar.run-destinations
 *   the metric     Oscar_Server/src/utils/metrics.js
 *   its tests      OSCAR_Deploy/prometheus/tests/run-destinations.test.yml,
 *                  for `promtool test rules` (run in CI on the pinned image)
 *   the cluster    takes none of it: its runs are pods
 *   the documents  Server Admin Guide 13.15, 13.19 and 14.2, Metrics and
 *                  monitoring, Server Hardening, the k3s guide
 *
 * No Prometheus runs here: this file reads the texts.
 */

const fs = require('node:fs');
const path = require('node:path');
const yaml = require('js-yaml');
const metrics = require('../../src/utils/metrics');
const H = require('../../src/utils/hostCheck');

const REPO_ROOT = path.join(__dirname, '..', '..', '..');
const read = (file) => fs.readFileSync(path.join(REPO_ROOT, file), 'utf8');

const RULES_FILE = 'OSCAR_Deploy/prometheus/alerts/oscar-alerts.yml';
const UNIT_TESTS = 'OSCAR_Deploy/prometheus/tests/run-destinations.test.yml';
const CLUSTER_RULES = 'OSCAR_Deploy/kubernetes/monitoring/oscar/prometheus-rules.yaml';
const ADMIN_GUIDE = 'Documentation/Server_Operations/OSCAR - Server Admin Guide.md';
const METRICS_DOC = 'Documentation/Server_Operations/metrics-and-monitoring.md';
const HARDENING = 'Documentation/Server_Operations/OSCAR - Server Hardening.md';
const K3S_GUIDE = 'Documentation/Server_Operations/OSCAR - k3s on one VPS.md';
const SCRIPT = 'OSCAR_Deploy/scripts/oscar-run-destinations.sh';

const GROUP = 'oscar.run-destinations';
const NAME = 'OscarRunDestinationsUnknown';
const METRIC = 'oscar_run_destinations_unknown';
const group = yaml.load(read(RULES_FILE)).groups.find((g) => g.name === GROUP);
const rules = group ? group.rules : [];
const unitTests = yaml.load(read(UNIT_TESTS));
const guide = read(ADMIN_GUIDE);
const HEADING = '### 13.19 Where the runs\' container connects to (#1685)';

// The anchor GitHub gives a heading: lower case, letters, digits, spaces and
// dashes kept, each space a dash.
const anchorOf = (heading) => heading.toLowerCase().replace(/[^a-z0-9 -]/g, '').replaceAll(' ', '-');

describe('the rule', () => {
  test('the group holds one alert, critical, after ten minutes, with its words', () => {
    expect(rules.map((rule) => rule.alert)).toEqual([NAME]);
    expect(rules[0].labels).toEqual({ severity: 'critical' });
    expect(rules[0].for).toBe('10m');
    expect(Object.keys(rules[0].annotations).sort()).toEqual(['description', 'runbook', 'summary']);
    // No template: promtool is given the words as they stand.
    expect(JSON.stringify(rules[0].annotations)).not.toContain('{{');
  });

  test('it reads the server\'s own metric, over all its series: one destination is enough', async () => {
    expect(rules[0].expr).toBe(`max(${METRIC}{job="oscar-server"}) > 0`);
    const registered = new Set(metrics.register.getMetricsAsArray().map((metric) => metric.name));
    expect(registered.has(METRIC)).toBe(true);
    // A plain number, without a label: no address, no name.
    const text = await metrics.register.getSingleMetricAsString(METRIC);
    expect(text.split('\n').filter((line) => line.startsWith(METRIC))).toEqual([expect.stringMatching(new RegExp(`^${METRIC} \\d+$`))]);
  });

  test('with no result of the host\'s check, or none of its line, the server says 0: no alert where the noting is not installed', async () => {
    const before = process.env.OSCAR_HOST_CHECK_PATH;
    process.env.OSCAR_HOST_CHECK_PATH = path.join(REPO_ROOT, 'no-such-folder', 'host-check.json');
    try {
      expect(await metrics.register.getSingleMetricAsString(METRIC)).toContain(`\n${METRIC} 0`);
    } finally {
      if (before === undefined) delete process.env.OSCAR_HOST_CHECK_PATH; else process.env.OSCAR_HOST_CHECK_PATH = before;
    }
    expect(H.unknownDestinationsOf({ state: 'none' })).toBe(0);
    expect(H.CODES.destinations).toContain('unknown_destination');
  });

  test('it points at the guide\'s section, which is there', () => {
    expect(guide.split('\n')).toContain(HEADING);
    expect(rules[0].annotations.runbook).toBe(`${ADMIN_GUIDE}#${anchorOf(HEADING.replace(/^### /, ''))}`);
  });

  test('the commands its words give are the script\'s', () => {
    const script = read(SCRIPT);
    for (const command of ['show', 'forget']) {
      expect(rules[0].annotations.description).toContain(`oscar-run-destinations ${command}`);
      expect(script).toMatch(new RegExp(`^  ${command}\\) `, 'm'));
    }
  });
});

describe('the rule\'s unit tests for Prometheus\'s own tool', () => {
  const cases = unitTests.tests.flatMap((test) => test.alert_rule_test.map((item) => ({ ...item, test: test.name })));

  test('they try the rule file itself', () => {
    expect(unitTests.rule_files).toEqual(['../alerts/oscar-alerts.yml']);
    expect(Object.keys(unitTests).sort()).toEqual(['evaluation_interval', 'rule_files', 'tests']);
  });

  test('the alert has cases in which it fires, with the rule\'s own labels and words, and cases in which it does not', () => {
    const firing = cases.filter((item) => (item.exp_alerts || []).length > 0);
    expect(firing.length).toBeGreaterThanOrEqual(2);
    for (const item of firing) expect(item.exp_alerts).toEqual([{ exp_labels: rules[0].labels, exp_annotations: rules[0].annotations }]);
    expect(cases.filter((item) => !item.exp_alerts).length).toBeGreaterThanOrEqual(4);
    expect([...new Set(cases.map((item) => item.alertname))]).toEqual([NAME]);
  });

  test('it is tried before and after its ten minutes, and once the count is back to none', () => {
    const waits = unitTests.tests.find((test) => test.name.startsWith('one destination is enough'));
    expect(waits.alert_rule_test.map((item) => [item.eval_time, Boolean(item.exp_alerts)])).toEqual([['9m', false], ['12m', true]]);
    const goes = unitTests.tests.find((test) => test.name.includes('goes with the check that finds none'));
    expect(goes.alert_rule_test.map((item) => Boolean(item.exp_alerts))).toEqual([false, true, false]);
  });

  test('the series they give are the server\'s, as a Docker host stores them', () => {
    const series = unitTests.tests.flatMap((test) => test.input_series.map((input) => input.series)).filter((one) => one.startsWith('oscar_'));
    expect(series.length).toBeGreaterThanOrEqual(3);
    for (const one of series) expect(one).toBe(`${METRIC}{job="oscar-server", instance="oscar:3001"}`);
  });
});

describe('a cluster takes none of it', () => {
  const generator = require('../../../OSCAR_Deploy/kubernetes/monitoring/generate-rules');
  const groups = yaml.loadAll(read(CLUSTER_RULES)).filter(Boolean).flatMap((document) => document.spec.groups);

  test('the group is a Docker host\'s only, and the cluster\'s rules do not hold it', () => {
    expect(generator.DOCKER_HOST_GROUPS).toContain(GROUP);
    expect(groups.map((g) => g.name)).not.toContain(GROUP);
    expect(groups.flatMap((g) => g.rules.map((rule) => rule.alert))).not.toContain(NAME);
    expect(read(CLUSTER_RULES)).not.toContain(METRIC);
    expect(read(CLUSTER_RULES)).toContain(GROUP);
  });

  test('the k3s guide says so', () => {
    expect(read(K3S_GUIDE)).toContain(`\`${GROUP}\``);
  });
});

describe('the documents', () => {
  const section = (() => {
    const start = guide.indexOf(HEADING);
    const next = guide.indexOf('\n## ', start);
    return start < 0 ? '' : guide.slice(start, next < 0 ? undefined : next);
  })();
  const script = read(SCRIPT);

  test('the guide\'s table of alerts names it, as critical, and sends to its section', () => {
    const row = guide.split('\n').find((line) => line.startsWith(`| \`${NAME}\` |`));
    expect(typeof row).toBe('string');
    expect(row).toContain('(13.19)');
    expect(row).toContain('| critical |');
  });

  test('the guide gives each command as the script takes it, and the words it prints', () => {
    for (const command of ['install', 'remove', 'show', 'selftest', 'forget']) {
      expect([command, script.includes(`  ${command}) `)]).toEqual([command, true]);
    }
    expect(section).toContain('sudo /opt/OSCAR/OSCAR_Deploy/scripts/oscar-run-destinations.sh install');
    expect(section).toContain('sudo /usr/local/sbin/oscar-run-destinations show');
    expect(section).toContain('sudo /usr/local/sbin/oscar-run-destinations forget ');
    expect(section).toContain('sudo /usr/local/sbin/oscar-run-destinations selftest');
    expect(section).toContain('sudo /usr/local/sbin/oscar-run-destinations remove');
    expect(section).toContain('NOT KNOWN');
    expect(section).toContain('noting works');
    expect(script).toContain('say "noting works: ');
    expect(script).toContain('name="NOT KNOWN"');
  });

  test('the guide says what the noting does not see, and that it blocks nothing', () => {
    for (const words of ['It notes and blocks nothing', 'IPv4', 'run-destinations.txt', '192.0.2.1', 'two days', 'three days', 'restart of the machine']) {
      expect([words, section.includes(words)]).toEqual([words, true]);
    }
  });

  test('the guide\'s section on the daily check has the line, and each word it can say', () => {
    const daily = guide.slice(guide.indexOf('### 13.15 '), guide.indexOf('### 13.16 '));
    expect(daily.split('\n').some((line) => line.startsWith('| `destinations` |'))).toBe(true);
    expect(daily).toContain('nine lines');
    expect(daily).toContain('oscar-run-destinations');
    for (const code of H.CODES.destinations) expect([code, section.includes(`\`${code}\``)]).toEqual([code, true]);
  });

  test('Metrics and monitoring names the metric and the alert', () => {
    const metricsDoc = read(METRICS_DOC);
    for (const name of [METRIC, NAME]) expect([name, metricsDoc.includes(`\`${name}`)]).toEqual([name, true]);
  });

  test('the hardening guide sends to it', () => {
    expect(read(HARDENING)).toContain('oscar-run-destinations.sh install');
  });
});
