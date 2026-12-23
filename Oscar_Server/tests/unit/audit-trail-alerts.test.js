// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * audit-trail-alerts.test.js — #1669: the audit trail's alert rules hold
 * together with what they read and what is said of them.
 *
 *   the rules      OSCAR_Deploy/prometheus/alerts/oscar-alerts.yml, group
 *                  oscar.audit-trail
 *   the metrics    Oscar_Server/src/utils/metrics.js
 *   their tests    OSCAR_Deploy/prometheus/tests/audit-trail.test.yml, for
 *                  `promtool test rules` (run in CI on the pinned image)
 *   the cluster    OSCAR_Deploy/kubernetes/monitoring/oscar/prometheus-rules.yaml
 *   the documents  Server Admin Guide 13.14 and 14.2, Metrics and monitoring
 *
 * No Prometheus runs here: this file reads the texts.
 */

const fs = require('node:fs');
const path = require('node:path');
const yaml = require('js-yaml');
const metrics = require('../../src/utils/metrics');

const REPO_ROOT = path.join(__dirname, '..', '..', '..');
const read = (file) => fs.readFileSync(path.join(REPO_ROOT, file), 'utf8');

const RULES_FILE = 'OSCAR_Deploy/prometheus/alerts/oscar-alerts.yml';
const UNIT_TESTS = 'OSCAR_Deploy/prometheus/tests/audit-trail.test.yml';
const CLUSTER_RULES = 'OSCAR_Deploy/kubernetes/monitoring/oscar/prometheus-rules.yaml';
const ADMIN_GUIDE = 'Documentation/Server_Operations/OSCAR - Server Admin Guide.md';
const METRICS_DOC = 'Documentation/Server_Operations/metrics-and-monitoring.md';

const GROUP = 'oscar.audit-trail';
const group = yaml.load(read(RULES_FILE)).groups.find((g) => g.name === GROUP);
const rules = group ? group.rules : [];
const NAMES = ['OscarAuditTrailBroken', 'OscarAuditTrailShorter', 'OscarAuditTrailNotChecked'];
const unitTests = yaml.load(read(UNIT_TESTS));
const guide = read(ADMIN_GUIDE);

// The anchor GitHub gives a heading: lower case, letters, digits, spaces and
// dashes kept, each space a dash.
const anchorOf = (heading) => heading.toLowerCase().replace(/[^a-z0-9 -]/g, '').replaceAll(' ', '-');

describe('the rules', () => {
  test('the group holds the three alerts, each with its severity and its words', () => {
    expect(rules.map((rule) => rule.alert)).toEqual(NAMES);
    expect(rules.map((rule) => rule.labels)).toEqual([{ severity: 'critical' }, { severity: 'critical' }, { severity: 'warning' }]);
    for (const rule of rules) {
      expect(Object.keys(rule.annotations).sort()).toEqual(['description', 'runbook', 'summary']);
      // No template: promtool is given the words as they stand.
      expect(JSON.stringify(rule.annotations)).not.toContain('{{');
    }
  });

  test('only the alert that no check was made waits', () => {
    expect(rules.map((rule) => rule.for)).toEqual([undefined, undefined, '30m']);
  });

  test('each reads the server\'s own metric, by the highest of its series', () => {
    const registered = new Set(metrics.register.getMetricsAsArray().map((metric) => metric.name));
    const read_by = {
      OscarAuditTrailBroken: ['oscar_audit_trail_state'],
      OscarAuditTrailShorter: ['oscar_audit_trail_seq'],
      OscarAuditTrailNotChecked: ['oscar_audit_trail_last_check_timestamp_seconds'],
    };
    for (const rule of rules) {
      const named = [...new Set(rule.expr.match(/oscar_[a-z_]+/g))];
      expect([rule.alert, named]).toEqual([rule.alert, read_by[rule.alert]]);
      for (const name of named) expect([name, registered.has(name)]).toEqual([name, true]);
      // Every selector names the server's job, inside a max(): an alert
      // carries no label of a series, and a pod is set against another.
      const selectors = rule.expr.match(/oscar_[a-z_]+\{[^}]*\}/g);
      expect(selectors).toHaveLength(rule.expr.match(/oscar_[a-z_]+/g).length);
      for (const selector of selectors) expect(selector).toContain('job="oscar-server"');
      expect(rule.expr.replaceAll('max_over_time(', '').match(/oscar_/g).length).toBe(rule.expr.match(/max\(/g).length);
    }
  });

  test('the state the first alert reads is one the server sets', () => {
    expect(rules[0].expr).toContain('state="broken"');
    expect(metrics.AUDIT_TRAIL_STATES).toContain('broken');
    expect(metrics.AUDIT_TRAIL_STATES).toEqual(['whole', 'broken', 'not_started', 'not_checked']);
  });

  test('before any check the metrics say "not checked", never "whole"', async () => {
    jest.resetModules();
    const fresh = require('../../src/utils/metrics');
    const state = await fresh.register.getSingleMetricAsString('oscar_audit_trail_state');
    expect(state).toContain('oscar_audit_trail_state{state="not_checked"} 1');
    expect(state).toContain('oscar_audit_trail_state{state="whole"} 0');
    expect(state).toContain('oscar_audit_trail_state{state="broken"} 0');
  });

  test('each points at the guide\'s section, which is there', () => {
    const heading = guide.split('\n').find((line) => line.startsWith('### 13.14 '));
    expect(heading).toBeDefined();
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

  test('the series they give are the server\'s, as a Docker host and a cluster store them', () => {
    const series = unitTests.tests.flatMap((test) => test.input_series.map((input) => input.series));
    for (const one of series) expect(one).toMatch(/^oscar_audit_trail_[a-z_]+\{job="oscar-server", instance="[^"]+"/);
    expect(series.some((one) => one.includes('pod="'))).toBe(true);
    expect(series.some((one) => one.includes('instance="oscar:3001"'))).toBe(true);
  });
});

describe('the cluster\'s rules', () => {
  const documents = yaml.loadAll(read(CLUSTER_RULES)).filter(Boolean);
  const groups = documents.flatMap((document) => document.spec.groups);

  test('hold the same group, rule for rule', () => {
    expect(groups.find((g) => g.name === GROUP)).toEqual(group);
  });
});

describe('the documents', () => {
  const metricsDoc = read(METRICS_DOC);

  test('the guide\'s table of alerts names the three, and sends to 13.14', () => {
    for (const name of NAMES) {
      const row = guide.split('\n').find((line) => line.startsWith(`| \`${name}\` |`));
      expect([name, typeof row]).toEqual([name, 'string']);
      expect(row).toContain('(13.14)');
      expect(row).toContain(`| ${rules.find((rule) => rule.alert === name).labels.severity} |`);
    }
  });

  test('the guide gives the two commands as the command reads them, on a Docker host and on Kubernetes', () => {
    const { USAGE } = require('../../src/cli/audit-trail');
    expect(USAGE).toContain('node src/cli/audit-trail.js check');
    expect(USAGE).toContain('node src/cli/audit-trail.js restart "<why, in a few words>"');
    for (const line of [
      'cd /opt/OSCAR/OSCAR_Deploy && docker compose exec oscar node src/cli/audit-trail.js check',
      'cd /opt/OSCAR/OSCAR_Deploy && docker compose exec oscar node src/cli/audit-trail.js restart "why, in a few words"',
      'kubectl -n oscar exec deploy/oscar -c oscar -- node src/cli/audit-trail.js check',
      'kubectl -n oscar exec deploy/oscar -c oscar -- node src/cli/audit-trail.js restart "why, in a few words"',
    ]) expect(guide).toContain(`\n${line}\n`);
  });

  test('the guide names each line the trail writes of itself, and the e-mails by their subject', () => {
    const trail = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'utils', 'auditTrail.js'), 'utf8');
    const command = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'cli', 'audit-trail.js'), 'utf8');
    const route = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'api', 'routes', 'admin-audit-trail.js'), 'utf8');
    expect(trail).toContain("eventType: 'audit_trail_started'");
    expect(trail).toContain('eventType: `audit_trail_broken:${report.first.kind}`');
    expect(command).toContain('eventType: `audit_trail_restarted:${reason}`');
    expect(route).toContain('`audit_trail_checked:${report.state}`');
    for (const line of ['`audit_trail_started`', '`audit_trail_broken:<what>`', '`audit_trail_checked:<state>`', '`audit_trail_restarted:<reason>`']) expect(guide).toContain(line);
    const { trailStartedNotice } = require('../../src/api/helpers/auditTrailNotices');
    expect(guide).toContain(`*${trailStartedNotice({ linesBefore: 0 }).subject}*`);
  });

  test('the section the e-mails and the page send to is the guide\'s', () => {
    const SECTION = 'The audit trail is tied and checked';
    expect(guide).toContain(`### 13.14 ${SECTION} (#1669)`);
    const notices = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'api', 'helpers', 'auditTrailNotices.js'), 'utf8');
    const card = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'js', 'audit-trail-card.js'), 'utf8');
    const page = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'admin-dashboard.html'), 'utf8');
    expect(notices).toContain(`section "${SECTION}"`);
    expect(card).toContain(`see "${SECTION}" in the Server Admin Guide`);
    expect(page).toContain(`<em>${SECTION}</em>`);
  });

  test('Metrics and monitoring names each metric and each alert', () => {
    for (const name of ['oscar_audit_trail_state', 'oscar_audit_trail_breaks', 'oscar_audit_trail_seq', 'oscar_audit_trail_last_check_timestamp_seconds', ...NAMES]) {
      expect([name, metricsDoc.includes(`\`${name}`)]).toEqual([name, true]);
    }
    expect(metricsDoc).toContain('### The audit trail (#1669)');
  });
});
