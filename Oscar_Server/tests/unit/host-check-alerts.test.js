// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * host-check-alerts.test.js — #1670: the alert rules of the daily check of a
 * Docker host hold together with what they read and what is said of them.
 *
 *   the rules      OSCAR_Deploy/prometheus/alerts/oscar-alerts.yml, group
 *                  oscar.host-check
 *   the metrics    Oscar_Server/src/utils/metrics.js
 *   their tests    OSCAR_Deploy/prometheus/tests/host-check.test.yml, for
 *                  `promtool test rules` (run in CI on the pinned image)
 *   the cluster    takes none of them: a cluster has no such check
 *   the documents  Server Admin Guide 13.15 and 14.2, Metrics and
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
const UNIT_TESTS = 'OSCAR_Deploy/prometheus/tests/host-check.test.yml';
const CLUSTER_RULES = 'OSCAR_Deploy/kubernetes/monitoring/oscar/prometheus-rules.yaml';
const ADMIN_GUIDE = 'Documentation/Server_Operations/OSCAR - Server Admin Guide.md';
const METRICS_DOC = 'Documentation/Server_Operations/metrics-and-monitoring.md';
const HARDENING = 'Documentation/Server_Operations/OSCAR - Server Hardening.md';
const K3S_GUIDE = 'Documentation/Server_Operations/OSCAR - k3s on one VPS.md';

const GROUP = 'oscar.host-check';
const group = yaml.load(read(RULES_FILE)).groups.find((g) => g.name === GROUP);
const rules = group ? group.rules : [];
const NAMES = ['OscarHostCheckDiffers', 'OscarHostCheckNotRun'];
const unitTests = yaml.load(read(UNIT_TESTS));
const guide = read(ADMIN_GUIDE);
const SECTION = 'The daily check of the host';

// The anchor GitHub gives a heading: lower case, letters, digits, spaces and
// dashes kept, each space a dash.
const anchorOf = (heading) => heading.toLowerCase().replace(/[^a-z0-9 -]/g, '').replaceAll(' ', '-');

describe('the rules', () => {
  test('the group holds the two alerts, each a warning with its words', () => {
    expect(rules.map((rule) => rule.alert)).toEqual(NAMES);
    expect(rules.map((rule) => rule.labels)).toEqual([{ severity: 'warning' }, { severity: 'warning' }]);
    for (const rule of rules) {
      expect(Object.keys(rule.annotations).sort()).toEqual(['description', 'runbook', 'summary']);
      // No template: promtool is given the words as they stand.
      expect(JSON.stringify(rule.annotations)).not.toContain('{{');
    }
  });

  test('a difference waits ten minutes, a check that did not run an hour', () => {
    expect(rules.map((rule) => rule.for)).toEqual(['10m', '1h']);
  });

  test('each reads the server\'s own metric, over all its series', () => {
    const registered = new Set(metrics.register.getMetricsAsArray().map((metric) => metric.name));
    const readBy = {
      OscarHostCheckDiffers: ['oscar_host_check_lines'],
      OscarHostCheckNotRun: ['oscar_host_check_last_run_timestamp_seconds'],
    };
    for (const rule of rules) {
      const named = [...new Set(rule.expr.match(/oscar_[a-z_]+/g))];
      expect([rule.alert, named]).toEqual([rule.alert, readBy[rule.alert]]);
      for (const name of named) expect([name, registered.has(name)]).toEqual([name, true]);
      // Every selector names the server's job, inside sum() or max(): an
      // alert carries no label of a series.
      const selectors = rule.expr.match(/oscar_[a-z_]+\{[^}]*\}/g);
      expect(selectors).toHaveLength(1);
      expect(selectors[0]).toContain('job="oscar-server"');
      expect(rule.expr).toMatch(/\b(sum|max)\(oscar_/);
    }
  });

  test('the first counts the lines that differ and those that could not be read, and no other', () => {
    expect(rules[0].expr).toBe('sum(oscar_host_check_lines{job="oscar-server", state=~"differs|unknown"}) > 0');
    for (const state of ['differs', 'unknown']) expect(H.STATES).toContain(state);
    expect(metrics.HOST_CHECK_STATES).toEqual(['ok', 'differs', 'unknown', 'skipped']);
  });

  test('the second waits as long as the page calls a result old', () => {
    expect(rules[1].expr).toBe('time() - max(oscar_host_check_last_run_timestamp_seconds{job="oscar-server"}) > 2 * 86400');
    expect(H.STALE_AFTER_S).toBe(2 * 86400);
  });

  test('with no result the server says 0 for the last run, so the second alert fires then too', async () => {
    const before = process.env.OSCAR_HOST_CHECK_PATH;
    process.env.OSCAR_HOST_CHECK_PATH = path.join(REPO_ROOT, 'no-such-folder', 'host-check.json');
    try {
      const text = await metrics.register.getSingleMetricAsString('oscar_host_check_last_run_timestamp_seconds');
      expect(text).toContain('\noscar_host_check_last_run_timestamp_seconds 0');
    } finally {
      if (before === undefined) delete process.env.OSCAR_HOST_CHECK_PATH; else process.env.OSCAR_HOST_CHECK_PATH = before;
    }
  });

  test('each points at the guide\'s section, which is there', () => {
    const heading = guide.split('\n').find((line) => line.startsWith('### 13.15 '));
    expect(heading).toBe(`### 13.15 ${SECTION} (#1670)`);
    const anchor = `${ADMIN_GUIDE}#${anchorOf(heading.replace(/^### /, '').trim())}`;
    for (const rule of rules) expect([rule.alert, rule.annotations.runbook]).toEqual([rule.alert, anchor]);
  });
});

describe('the rules\' unit tests for Prometheus\'s own tool', () => {
  const cases = unitTests.tests.flatMap((test) => test.alert_rule_test.map((item) => ({ ...item, test: test.name })));

  test('they try the rule file itself', () => {
    expect(unitTests.rule_files).toEqual(['../alerts/oscar-alerts.yml']);
    expect(Object.keys(unitTests).sort()).toEqual(['evaluation_interval', 'rule_files', 'tests']);
  });

  test('every alert has a case in which it fires, with the rule\'s own labels and words', () => {
    for (const rule of rules) {
      const firing = cases.filter((item) => item.alertname === rule.alert && (item.exp_alerts || []).length > 0);
      expect([rule.alert, firing.length > 0]).toEqual([rule.alert, true]);
      for (const item of firing) {
        expect(item.exp_alerts).toEqual([{ exp_labels: rule.labels, exp_annotations: rule.annotations }]);
      }
    }
  });

  test('every alert has a case in which it does not fire', () => {
    for (const rule of rules) {
      const quiet = cases.filter((item) => item.alertname === rule.alert && !item.exp_alerts);
      expect([rule.alert, quiet.length > 0]).toEqual([rule.alert, true]);
    }
  });

  test('they name no alert the group does not have', () => {
    expect([...new Set(cases.map((item) => item.alertname))].sort()).toEqual([...NAMES].sort());
  });

  test('the series they give are the server\'s, as a Docker host stores them, with the states the server sets', () => {
    const series = unitTests.tests.flatMap((test) => test.input_series.map((input) => input.series));
    const ours = series.filter((one) => one.startsWith('oscar_host_check'));
    expect(ours.length).toBeGreaterThan(10);
    for (const one of ours) expect(one).toMatch(/^oscar_host_check_[a-z_]+\{job="oscar-server", instance="oscar:3001"/);
    const states = new Set(ours.map((one) => (one.match(/state="([a-z]+)"/) || [])[1]).filter(Boolean));
    expect([...states].sort()).toEqual([...H.STATES].sort());
  });

  test('a difference is tried on each of the two states it counts, and on both at once', () => {
    const firing = unitTests.tests.filter((test) => test.alert_rule_test.some((item) => item.alertname === 'OscarHostCheckDiffers' && item.exp_alerts));
    const nonZero = (test, state) => test.input_series.some((input) => input.series.includes(`state="${state}"`) && /[1-9]/.test(input.values.replaceAll(/x\d+/g, '')));
    expect(firing.some((test) => nonZero(test, 'differs') && !nonZero(test, 'unknown'))).toBe(true);
    expect(firing.some((test) => nonZero(test, 'unknown') && !nonZero(test, 'differs'))).toBe(true);
    expect(firing.some((test) => nonZero(test, 'unknown') && nonZero(test, 'differs'))).toBe(true);
  });
});

describe('a cluster takes none of it', () => {
  const generator = require('../../../OSCAR_Deploy/kubernetes/monitoring/generate-rules');
  const documents = yaml.loadAll(read(CLUSTER_RULES)).filter(Boolean);
  const groups = documents.flatMap((document) => document.spec.groups);

  test('the group is a Docker host\'s only, and the cluster\'s rules do not hold it', () => {
    expect(generator.DOCKER_HOST_GROUPS).toContain(GROUP);
    expect(groups.map((g) => g.name)).not.toContain(GROUP);
    const alerts = groups.flatMap((g) => g.rules.map((rule) => rule.alert));
    for (const name of NAMES) expect(alerts).not.toContain(name);
    expect(read(CLUSTER_RULES)).not.toContain('oscar_host_check');
  });

  test('the k3s guide says so', () => {
    expect(read(K3S_GUIDE)).toContain('`oscar.host-check`');
  });
});

describe('the documents', () => {
  const metricsDoc = read(METRICS_DOC);
  const section = (() => {
    const start = guide.indexOf(`### 13.15 ${SECTION} (#1670)`);
    const next = guide.indexOf('\n## ', start);
    return start < 0 ? '' : guide.slice(start, next < 0 ? undefined : next);
  })();

  test('the guide\'s table of alerts names the two, and sends to 13.15', () => {
    for (const name of NAMES) {
      const row = guide.split('\n').find((line) => line.startsWith(`| \`${name}\` |`));
      expect([name, typeof row]).toEqual([name, 'string']);
      expect(row).toContain('(13.15)');
      expect(row).toContain(`| ${rules.find((rule) => rule.alert === name).labels.severity} |`);
    }
  });

  test('the guide says how to install the check, run it, read it and remove it, with the commands as the scripts take them', () => {
    const schedule = read('OSCAR_Deploy/scripts/oscar-host-check-schedule.sh');
    for (const action of ['install', 'status', 'remove']) {
      expect(schedule).toContain(`oscar-host-check-schedule.sh ${action}`);
      expect(section).toContain(`sudo /opt/OSCAR/OSCAR_Deploy/scripts/oscar-host-check-schedule.sh ${action}`);
    }
    expect(section).toContain('sudo /usr/local/sbin/oscar-host-check\n');
    expect(section).toContain('sudo /usr/local/sbin/oscar-host-check show');
    expect(section).toContain('journalctl -t oscar-host-check');
    expect(section).toContain('/etc/default/oscar-host-check');
    expect(section).toContain('OSCAR_HOST_CHECK_SKIP="proxy firewall"');
  });

  test('the guide has a row for each line of the check, and a way to put each difference right', () => {
    for (const id of H.LINES) {
      const row = section.split('\n').find((line) => line.startsWith(`| \`${id}\` |`));
      expect([id, typeof row]).toEqual([id, 'string']);
      expect([id, row.split('|').filter((cell) => cell.trim()).length]).toEqual([id, 3]);
    }
    for (const state of H.STATES) expect([state, section.includes(`**${state}**`)]).toEqual([state, true]);
  });

  test('the section the page and the alerts send to is the guide\'s', () => {
    const card = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'js', 'host-check-card.js'), 'utf8');
    const page = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'admin-dashboard.html'), 'utf8');
    expect(card).toContain(`See "${SECTION}" in the Server Admin Guide.`);
    expect(page).toContain(`<em>${SECTION}</em>`);
  });

  test('Metrics and monitoring names each metric and each alert', () => {
    for (const name of ['oscar_host_check_reported', 'oscar_host_check_last_run_timestamp_seconds', 'oscar_host_check_lines', ...NAMES]) {
      expect([name, metricsDoc.includes(`\`${name}`)]).toEqual([name, true]);
    }
    expect(metricsDoc).toContain('### The daily check of the host (#1670)');
  });

  test('the hardening guide sends to it', () => {
    expect(read(HARDENING)).toContain('oscar-host-check-schedule.sh install');
  });
});
