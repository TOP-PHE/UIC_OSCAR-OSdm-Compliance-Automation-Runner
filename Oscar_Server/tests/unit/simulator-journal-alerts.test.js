// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * simulator-journal-alerts.test.js — #1683: the alert rules on the
 * simulator's journal and accounts hold together with what they read and what
 * is said of them.
 *
 *   the rules      OSCAR_Deploy/prometheus/alerts/osdm-simulator-alerts.yml
 *   the figures    Oscar_Server/src/utils/simulatorMetricsText.js (the relay)
 *   their tests    OSCAR_Deploy/prometheus/tests/simulator-journal.test.yml,
 *                  for `promtool test rules` (run in CI on the pinned image)
 *   the cluster    OSCAR_Deploy/kubernetes/monitoring/oscar/prometheus-rules.yaml
 *   the document   OSCAR - OSDM Simulator, the section the runbook names
 *
 * No Prometheus runs here: this file reads the texts.
 */

const fs = require('node:fs');
const path = require('node:path');
const yaml = require('js-yaml');
const { renderSimulatorMetrics, JOURNAL_STATES, ACCOUNT_KINDS } = require('../../src/utils/simulatorMetricsText');

const REPO_ROOT = path.join(__dirname, '..', '..', '..');
const read = (file) => fs.readFileSync(path.join(REPO_ROOT, file), 'utf8');
const RULES_FILE = 'OSCAR_Deploy/prometheus/alerts/osdm-simulator-alerts.yml';
const UNIT_TESTS = 'OSCAR_Deploy/prometheus/tests/simulator-journal.test.yml';
const CLUSTER_RULES = 'OSCAR_Deploy/kubernetes/monitoring/oscar/prometheus-rules.yaml';
const GUIDE = 'Documentation/Server_Operations/OSCAR - OSDM Simulator.md';
const NAMES = ['SimulatorJournalBroken', 'SimulatorAccountsNotAsJournal', 'SimulatorJournalNotChecked'];

const group = yaml.load(read(RULES_FILE)).groups.find((g) => g.name === 'osdm-simulator');
const rules = group.rules.filter((rule) => NAMES.includes(rule.alert));
const unitTests = yaml.load(read(UNIT_TESTS));
const anchorOf = (heading) => heading.toLowerCase().replaceAll(/[^a-z0-9 -]/g, '').replaceAll(' ', '-');

describe('the rules', () => {
  test('the three alerts close the simulator\'s group, each with its severity, its wait and its words', () => {
    expect(group.rules.slice(-3).map((rule) => rule.alert)).toEqual(NAMES);
    expect(rules.map((rule) => [rule.labels, rule.for])).toEqual([[{ severity: 'critical' }, '5m'], [{ severity: 'warning' }, '5m'], [{ severity: 'warning' }, '30m']]);
    for (const rule of rules) {
      expect(Object.keys(rule.annotations).sort()).toEqual(['description', 'runbook', 'summary']);
      // No template: promtool is given the words as they stand.
      expect(JSON.stringify(rule.annotations)).not.toContain('{{');
    }
  });

  test('the three expressions, word for word: what is read, and from when', () => {
    expect(rules.map((rule) => rule.expr)).toEqual([
      'max(osdm_sim_journal_state{state=~"broken|unreadable"}) == 1',
      'sum(osdm_sim_accounts_unexplained) > 0 or max(osdm_sim_accounts_file_readable) == 0',
      'time() - max(osdm_sim_journal_last_check_timestamp_seconds) > 2 * 86400',
    ]);
  });

  test('each reads figures the relay writes, as one value: an alert carries no label of a series', () => {
    const full = { journal: { state: 'whole', breaks: 0, tied: 1, checkedAtSeconds: 1, accounts: { compared: 1, readable: true, no_line: 0, changed: 0, missing: 0 } } };
    const written = new Set(renderSimulatorMetrics(full, { up: true, configured: true }).split('\n').filter((l) => l && !l.startsWith('#')).map((l) => l.split(/[{ ]/)[0]));
    const readBy = {
      SimulatorJournalBroken: ['osdm_sim_journal_state'],
      SimulatorAccountsNotAsJournal: ['osdm_sim_accounts_unexplained', 'osdm_sim_accounts_file_readable'],
      SimulatorJournalNotChecked: ['osdm_sim_journal_last_check_timestamp_seconds'],
    };
    for (const rule of rules) {
      const named = [...new Set(rule.expr.match(/osdm_sim_[a-z_]+/g))];
      expect([rule.alert, named]).toEqual([rule.alert, readBy[rule.alert]]);
      for (const name of named) expect([name, written.has(name)]).toEqual([name, true]);
      // Every figure is inside a max() or a sum().
      expect(rule.expr.match(/osdm_sim_/g).length).toBe(rule.expr.match(/\b(?:max|sum)\(/g).length);
    }
  });

  test('the states and the kinds the rules name are those the relay writes', () => {
    const states = /state=~"([a-z_|]+)"/.exec(rules[0].expr)[1].split('|');
    expect(states).toEqual(['broken', 'unreadable']);
    for (const state of states) expect(JOURNAL_STATES).toContain(state);
    expect(ACCOUNT_KINDS).toEqual(['no_line', 'changed', 'missing']);
  });

  test('the cluster\'s rules, generated from these, hold the same three', () => {
    const documents = yaml.loadAll(read(CLUSTER_RULES));
    const cluster = documents.flatMap((d) => d?.spec?.groups || []).flatMap((g) => g.rules).filter((rule) => NAMES.includes(rule.alert));
    expect(cluster.map((rule) => [rule.alert, rule.expr, rule.for, rule.annotations])).toEqual(rules.map((rule) => [rule.alert, rule.expr, rule.for, rule.annotations]));
  });
});

describe('their tests for promtool', () => {
  const cases = unitTests.tests.flatMap((t) => t.alert_rule_test.map((c) => ({ ...c, test: t.name })));

  test('the file reads the simulator\'s rules, and every series is one the relay writes', () => {
    expect(unitTests.rule_files).toEqual(['../alerts/osdm-simulator-alerts.yml']);
    const series = unitTests.tests.flatMap((t) => t.input_series.map((s) => s.series.split('{')[0]));
    const known = ['osdm_sim_journal_state', 'osdm_sim_accounts_unexplained', 'osdm_sim_accounts_file_readable', 'osdm_sim_journal_last_check_timestamp_seconds', 'oscar_simulator_up'];
    for (const name of series) expect([name, known.includes(name)]).toEqual([name, true]);
  });

  test('each alert has a case in which it fires, with the rule\'s own words, and one in which it does not', () => {
    for (const rule of rules) {
      const mine = cases.filter((c) => c.alertname === rule.alert);
      const firing = mine.filter((c) => Array.isArray(c.exp_alerts) && c.exp_alerts.length > 0);
      const quiet = mine.filter((c) => !c.exp_alerts);
      expect([rule.alert, firing.length > 0, quiet.length > 0]).toEqual([rule.alert, true, true]);
      for (const c of firing) {
        expect(c.exp_alerts).toEqual([{ exp_labels: { severity: rule.labels.severity }, exp_annotations: rule.annotations }]);
      }
    }
    // No case names an alert that is not one of the three.
    expect([...new Set(cases.map((c) => c.alertname))].sort()).toEqual([...NAMES].sort());
  });

  test('a simulator that relays none of these figures has a case, and nothing fires in it', () => {
    const none = unitTests.tests.find((t) => t.input_series.every((s) => s.series.startsWith('oscar_simulator_up')));
    expect(none.alert_rule_test.map((c) => [c.alertname, c.exp_alerts])).toEqual(NAMES.map((name) => [name, undefined]));
  });
});

describe('what is said of them', () => {
  const guide = read(GUIDE);

  test('the runbook names a section of the simulator\'s guide that exists', () => {
    const headings = guide.split('\n').filter((l) => /^#{2,4} /.test(l)).map((l) => anchorOf(l.replace(/^#+ /, '')));
    for (const rule of rules) {
      const [file, anchor] = rule.annotations.runbook.split('#');
      expect(file).toBe(GUIDE);
      expect([anchor, headings.includes(anchor)]).toEqual([anchor, true]);
    }
  });

  test('the guide names the three alerts, the page that names the accounts, and what to do', () => {
    for (const name of NAMES) expect([name, guide.includes('`' + name + '`')]).toEqual([name, true]);
    expect(guide).toContain('Admin → OSDM Simulator');
    expect(guide).toContain('audit.log');
  });

  test('the dashboard shows the four figures', () => {
    const dashboard = JSON.parse(read('OSCAR_Deploy/grafana/dashboards/osdm-simulator.json'));
    const exprs = dashboard.panels.flatMap((p) => p.targets.map((t) => t.expr)).join('\n');
    for (const name of ['osdm_sim_journal_state', 'osdm_sim_journal_breaks', 'osdm_sim_accounts_unexplained', 'osdm_sim_journal_last_check_timestamp_seconds']) {
      expect([name, exprs.includes(name)]).toEqual([name, true]);
    }
  });
});
