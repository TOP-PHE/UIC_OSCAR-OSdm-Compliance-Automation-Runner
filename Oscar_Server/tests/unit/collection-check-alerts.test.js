// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * collection-check-alerts.test.js — #1671: the alert rules of the collection
 * a run starts hold together with what they read and what is said of them.
 *
 *   the rules      OSCAR_Deploy/prometheus/alerts/oscar-alerts.yml, group
 *                  oscar.collection
 *   the metrics    Oscar_Server/src/utils/metrics.js, set from
 *                  src/worker/collectionCheck.js
 *   their tests    OSCAR_Deploy/prometheus/tests/collection-check.test.yml,
 *                  for `promtool test rules` (run in CI on the pinned image)
 *   the cluster    takes them too: with a pod per run the state stays
 *                  not_compared and neither fires
 *   the documents  Server Admin Guide 13.16 and 14.2, Metrics and monitoring
 *
 * No Prometheus runs here: this file reads the texts, and the figures the
 * server gives for a folder made here.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const yaml = require('js-yaml');
const metrics = require('../../src/utils/metrics');
const C = require('../../src/worker/collectionCheck');
const F = require('../../src/utils/collectionFingerprint');

const REPO_ROOT = path.join(__dirname, '..', '..', '..');
const read = (file) => fs.readFileSync(path.join(REPO_ROOT, file), 'utf8');

const RULES_FILE = 'OSCAR_Deploy/prometheus/alerts/oscar-alerts.yml';
const UNIT_TESTS = 'OSCAR_Deploy/prometheus/tests/collection-check.test.yml';
const CLUSTER_RULES = 'OSCAR_Deploy/kubernetes/monitoring/oscar/prometheus-rules.yaml';
const ADMIN_GUIDE = 'Documentation/Server_Operations/OSCAR - Server Admin Guide.md';
const METRICS_DOC = 'Documentation/Server_Operations/metrics-and-monitoring.md';

const GROUP = 'oscar.collection';
const group = yaml.load(read(RULES_FILE)).groups.find((g) => g.name === GROUP);
const rules = group ? group.rules : [];
const NAMES = ['OscarCollectionDiffers', 'OscarCollectionOtherVersion'];
const unitTests = yaml.load(read(UNIT_TESTS));
const guide = read(ADMIN_GUIDE);
const SECTION = 'The collection a run starts';
const HEADING = `### 13.16 ${SECTION} (#1671)`;

// The anchor GitHub gives a heading: lower case, letters, digits, spaces and
// dashes kept, each space a dash.
const anchorOf = (heading) => heading.toLowerCase().replace(/[^a-z0-9 -]/g, '').replaceAll(' ', '-');

describe('the rules', () => {
  test('the group holds the two alerts: a difference is critical, another version a warning', () => {
    expect(rules.map((rule) => rule.alert)).toEqual(NAMES);
    expect(rules.map((rule) => rule.labels)).toEqual([{ severity: 'critical' }, { severity: 'warning' }]);
    for (const rule of rules) {
      expect(Object.keys(rule.annotations).sort()).toEqual(['description', 'runbook', 'summary']);
      // No template: promtool is given the words as they stand.
      expect(JSON.stringify(rule.annotations)).not.toContain('{{');
    }
  });

  test('a difference waits two minutes, another version a quarter of an hour: longer than a promotion takes', () => {
    expect(rules.map((rule) => rule.for)).toEqual(['2m', '15m']);
  });

  test('the first reads the folder\'s state and the runs started, for the two states that are a difference', () => {
    expect(rules[0].expr.replaceAll(/\s+/g, ' ').trim()).toBe(
      'max(oscar_collection_check_state{job="oscar-server", state=~"differs|unreadable"}) == 1 '
      + 'or sum(increase(oscar_run_collection_checks_total{job="oscar-server", state=~"differs|unreadable"}[30m])) > 0');
  });

  test('the second reads the state alone', () => {
    expect(rules[1].expr).toBe('max(oscar_collection_check_state{job="oscar-server", state="other_version"}) == 1');
  });

  test('each reads the server\'s own metrics, over all their series, and names only states the server sets', () => {
    const registered = new Set(metrics.register.getMetricsAsArray().map((metric) => metric.name));
    for (const rule of rules) {
      const named = [...new Set(rule.expr.match(/oscar_[a-z_]+/g))];
      for (const name of named) expect([name, registered.has(name)]).toEqual([name, true]);
      // Every selector names the server's job, inside max() or sum(): an
      // alert carries no label of a series, and the two sides of "or" meet.
      for (const selector of rule.expr.match(/oscar_[a-z_]+\{[^}]*\}/g)) expect(selector).toContain('job="oscar-server"');
      expect(rule.expr.match(/oscar_[a-z_]+\{/g)).toHaveLength(rule.expr.match(/\b(?:max|increase)\(oscar_[a-z_]+\{/g).length);
      const states = [...rule.expr.matchAll(/state=~?"([a-z_|]+)"/g)].flatMap((match) => match[1].split('|'));
      for (const state of states) expect([state, F.STATES.includes(state)]).toEqual([state, true]);
    }
    expect(metrics.COLLECTION_CHECK_STATES).toEqual(F.STATES);
    expect(metrics.COLLECTION_FILE_KINDS).toEqual(F.KINDS);
  });

  test('neither reads the state in which nothing is compared, nor the one as published', () => {
    for (const rule of rules) expect(rule.expr).not.toMatch(/not_compared|"same"/);
  });

  test('each points at the guide\'s section, which is there', () => {
    const heading = guide.split('\n').find((line) => line.startsWith('### 13.16 '));
    expect(heading).toBe(HEADING);
    const anchor = `${ADMIN_GUIDE}#${anchorOf(heading.replace(/^### /, '').trim())}`;
    for (const rule of rules) expect([rule.alert, rule.annotations.runbook]).toEqual([rule.alert, anchor]);
  });
});

describe('the figures the rules read', () => {
  const env = { ...process.env };
  const published = C.publishedManifest();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-collection-alerts-'));
  const stateOf = async () => {
    const text = await metrics.register.getSingleMetricAsString('oscar_collection_check_state');
    const found = {};
    for (const match of text.matchAll(/^oscar_collection_check_state\{state="([a-z_]+)"\} (\d)$/gm)) found[match[1]] = Number(match[2]);
    return found;
  };
  const filesOf = async () => {
    const text = await metrics.register.getSingleMetricAsString('oscar_collection_check_files');
    const found = {};
    for (const match of text.matchAll(/^oscar_collection_check_files\{kind="([a-z]+)"\} (\d+)$/gm)) found[match[1]] = Number(match[2]);
    return found;
  };
  const only = (state) => Object.fromEntries(F.STATES.map((one) => [one, one === state ? 1 : 0]));

  beforeEach(() => {
    C._forget();
    process.env.COLLECTION_PATH = root;
    delete process.env.RUN_ISOLATION;
    fs.rmSync(root, { recursive: true, force: true });
    fs.mkdirSync(root);
  });

  afterAll(() => {
    for (const name of ['COLLECTION_PATH', 'RUN_ISOLATION']) {
      if (env[name] === undefined) delete process.env[name]; else process.env[name] = env[name];
    }
    fs.rmSync(root, { recursive: true, force: true });
    C._forget();
  });

  test('a folder of the published version without its files: differs is 1, and every file is counted missing', async () => {
    fs.writeFileSync(path.join(root, 'VERSION'), `${published.collection}\n`);
    fs.mkdirSync(path.join(root, 'library-bruno'));
    fs.writeFileSync(path.join(root, 'library-bruno', 'not-ours.js'), '// added\n');
    expect(await stateOf()).toEqual(only('differs'));
    expect(await filesOf()).toEqual({ changed: 0, added: 1, missing: Object.keys(published.files).length });
  });

  test('a folder of another version: other_version is 1, and no file is counted', async () => {
    fs.writeFileSync(path.join(root, 'VERSION'), 'OTST_V0.0.0\n');
    expect(await stateOf()).toEqual(only('other_version'));
    expect(await filesOf()).toEqual({ changed: 0, added: 0, missing: 0 });
  });

  test('a pod per run: not_compared is 1, the state no rule reads', async () => {
    process.env.RUN_ISOLATION = 'pod';
    expect(await stateOf()).toEqual(only('not_compared'));
  });

  test('a folder that cannot be read: unreadable is 1', async () => {
    fs.writeFileSync(path.join(root, 'VERSION'), `${published.collection}\n`);
    fs.mkdirSync(path.join(root, 'library-bruno'));
    const spy = jest.spyOn(fs.promises, 'readdir').mockRejectedValue(Object.assign(new Error('refused'), { code: 'EPERM' }));
    try {
      expect(await stateOf()).toEqual(only('unreadable'));
    } finally {
      spy.mockRestore();
    }
  });

  test('a comparison that could not be made at all is said unreadable, never as published', async () => {
    const spy = jest.spyOn(C, 'currentCheck').mockRejectedValue(new Error('the check itself broke'));
    try {
      expect(await stateOf()).toEqual(only('unreadable'));
      expect(await filesOf()).toEqual({ changed: 0, added: 0, missing: 0 });
    } finally {
      spy.mockRestore();
    }
  });

  test('exactly one state is 1, whatever the folder', async () => {
    const values = Object.values(await stateOf());
    expect(values).toHaveLength(F.STATES.length);
    expect(values.reduce((sum, value) => sum + value, 0)).toBe(1);
  });

  test('the count of runs has every state from the start', async () => {
    const text = await metrics.register.getSingleMetricAsString('oscar_run_collection_checks_total');
    for (const state of F.STATES) expect(text).toMatch(new RegExp(String.raw`^oscar_run_collection_checks_total\{state="${state}"\} \d+$`, 'm'));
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

  test('the series they give are the server\'s two, as Prometheus stores them, with the states the server sets', () => {
    const series = unitTests.tests.flatMap((test) => test.input_series.map((input) => input.series));
    expect(series.length).toBeGreaterThan(40);
    for (const one of series) {
      expect(one).toMatch(/^oscar_(collection_check_state|run_collection_checks_total)\{job="oscar-server", instance="oscar:3001", state="[a-z_]+"\}$/);
    }
    const states = new Set(series.map((one) => one.match(/state="([a-z_]+)"/)[1]));
    expect([...states].sort()).toEqual([...F.STATES].sort());
  });

  // A series that is ever above 0 in a test (the "x60" of a value says how
  // often it repeats, not what it is).
  const nonZero = (test, metric, state) => test.input_series.some((input) => input.series.startsWith(`${metric}{`)
    && input.series.includes(`state="${state}"`) && /[1-9]/.test(input.values.replaceAll(/x\d+/g, '')));
  const fires = (test, alert) => test.alert_rule_test.some((item) => item.alertname === alert && item.exp_alerts);

  test('a difference is tried on the folder\'s state and on a run\'s count, each for both states it reads', () => {
    const firing = unitTests.tests.filter((test) => fires(test, 'OscarCollectionDiffers'));
    for (const metric of ['oscar_collection_check_state', 'oscar_run_collection_checks_total']) {
      for (const state of ['differs', 'unreadable']) {
        const other = metric === 'oscar_collection_check_state' ? 'oscar_run_collection_checks_total' : 'oscar_collection_check_state';
        const alone = firing.some((test) => nonZero(test, metric, state)
          && !nonZero(test, other, 'differs') && !nonZero(test, other, 'unreadable'));
        expect([metric, state, alone]).toEqual([metric, state, true]);
      }
    }
  });

  test('another version for the moment of a promotion fires nothing, and one that stays does not read as a difference', () => {
    const moment = unitTests.tests.find((test) => test.name.includes('moment of a promotion'));
    expect(nonZero(moment, 'oscar_collection_check_state', 'other_version')).toBe(true);
    expect(moment.alert_rule_test.every((item) => !item.exp_alerts)).toBe(true);
    const stays = unitTests.tests.find((test) => fires(test, 'OscarCollectionOtherVersion'));
    expect(stays.alert_rule_test.some((item) => item.alertname === 'OscarCollectionDiffers' && !item.exp_alerts)).toBe(true);
  });

  test('a pod per run, where nothing is compared, fires nothing', () => {
    const pod = unitTests.tests.find((test) => nonZero(test, 'oscar_collection_check_state', 'not_compared'));
    expect(pod.alert_rule_test.map((item) => item.alertname).sort()).toEqual([...NAMES].sort());
    expect(pod.alert_rule_test.every((item) => !item.exp_alerts)).toBe(true);
  });
});

describe('a cluster takes the rules too', () => {
  const generator = require('../../../OSCAR_Deploy/kubernetes/monitoring/generate-rules');
  const documents = yaml.loadAll(read(CLUSTER_RULES)).filter(Boolean);
  const groups = documents.flatMap((document) => document.spec.groups);

  test('the group is not a Docker host\'s only, and the cluster\'s rules hold it as it is', () => {
    expect(generator.DOCKER_HOST_GROUPS).not.toContain(GROUP);
    const cluster = groups.find((g) => g.name === GROUP);
    expect(cluster.rules.map((rule) => [rule.alert, rule.expr, rule.for, rule.labels])).toEqual(
      rules.map((rule) => [rule.alert, rule.expr, rule.for, rule.labels]));
  });
});

describe('the documents', () => {
  const metricsDoc = read(METRICS_DOC);
  const section = (() => {
    const start = guide.indexOf(HEADING);
    const next = guide.indexOf('\n## ', start);
    return start < 0 ? '' : guide.slice(start, next < 0 ? undefined : next);
  })();

  test('the guide\'s table of alerts names the two, with their severity, and sends to 13.16', () => {
    for (const name of NAMES) {
      const row = guide.split('\n').find((line) => line.startsWith(`| \`${name}\` |`));
      expect([name, typeof row]).toEqual([name, 'string']);
      expect(row).toContain('(13.16)');
      expect(row).toContain(`| ${rules.find((rule) => rule.alert === name).labels.severity} |`);
    }
  });

  test('the guide has a row for each state, with what a run shows and which alert follows', () => {
    for (const state of F.STATES) {
      const row = section.split('\n').find((line) => line.startsWith(`| **${state}** |`));
      expect([state, typeof row]).toEqual([state, 'string']);
      expect([state, row.split('|').filter((cell) => cell.trim()).length]).toEqual([state, 4]);
    }
    const rowOf = (state) => section.split('\n').find((line) => line.startsWith(`| **${state}** |`));
    expect(rowOf('differs')).toContain('`OscarCollectionDiffers` after 2 minutes');
    expect(rowOf('unreadable')).toContain('The same alert');
    expect(rowOf('other_version')).toContain('`OscarCollectionOtherVersion` after 15 minutes');
    for (const state of ['same', 'not_compared']) expect(rowOf(state)).toContain('| None. |');
  });

  test('the guide says what each alert means and what to do, with the commands', () => {
    for (const name of NAMES) expect(section).toContain(`**When \`${name}\` fires.**`);
    expect(section).toContain('git -C /opt/OSCAR status --short -- Bruno_Collection');
    expect(section).toContain('sudo docker exec oscar cat /app/src/utils/collection-manifest.sha256 | (cd /opt/OSCAR/Bruno_Collection && sha256sum --check --quiet -)');
    expect(section).toContain('git -C /opt/OSCAR checkout -- Bruno_Collection');
    expect(section).toContain('git -C /opt/OSCAR clean -n -- Bruno_Collection');
    expect(section).toContain('collection_check IN (\'differs\', \'unreadable\', \'other_version\')');
    expect(section).toContain('change their OSDM credentials');
    expect(section).toContain('refuses no run');
  });

  test('the guide names the two columns a run keeps, and the migration makes them', () => {
    const migrations = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'db', 'migrations.js'), 'utf8');
    for (const column of ['collection_check', 'collection_fingerprint']) {
      expect(section).toContain(`\`runs.${column}\``);
      expect(migrations).toContain(`ALTER TABLE runs ADD COLUMN ${column} TEXT`);
    }
  });

  test('the guide says how a release writes the manifest, as the script is run', () => {
    expect(section).toContain('`Oscar_Server/src/utils/collection-manifest.sha256`');
    expect(fs.existsSync(C.MANIFEST_FILE)).toBe(true);
    expect(path.relative(REPO_ROOT, C.MANIFEST_FILE).replaceAll(path.sep, '/')).toBe('Oscar_Server/src/utils/collection-manifest.sha256');
    expect(section).toContain('`node scripts/generate-collection-manifest.js`');
    expect(fs.existsSync(path.join(__dirname, '..', '..', 'scripts', 'generate-collection-manifest.js'))).toBe(true);
  });

  test('Metrics and monitoring names each metric and each alert', () => {
    for (const name of ['oscar_collection_check_state', 'oscar_collection_check_files', 'oscar_run_collection_checks_total', ...NAMES]) {
      expect([name, metricsDoc.includes(`\`${name}`)]).toEqual([name, true]);
    }
    expect(metricsDoc).toContain(`### ${SECTION} (#1671)`);
    for (const state of F.STATES) expect([state, metricsDoc.includes(`\`${state}\``)]).toEqual([state, true]);
  });
});
