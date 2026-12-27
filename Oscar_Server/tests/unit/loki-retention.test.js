// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * loki-retention.test.js: how long Loki keeps the logs (#1727; one year
 * since #1754).
 * OSCAR_Deploy/loki/loki-config.yaml is the one file a Docker host and a
 * cluster both read: it names a period, turns on the compactor that applies
 * it, and refuses deletion on request. The guides say the same period and
 * what a server installed before does, and the CI job "Docker host" asks the
 * pinned Loki what it runs with.
 */

const fs = require('node:fs');
const path = require('node:path');
const yaml = require('js-yaml');

const REPO = path.resolve(__dirname, '../../..');
const read = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf8').replaceAll('\r\n', '\n');

/** A period Loki reads (1y, 30d, 168h, 10m) in hours. Loki counts a year as 365 days. */
function hoursOf(period) {
  const [, count, unit] = /^(\d+)([ywdhm])$/.exec(String(period));
  return Number(count) * { y: 365 * 24, w: 7 * 24, d: 24, h: 1, m: 1 / 60 }[unit];
}

/** How the guides say the file's period. */
const IN_WORDS = { '1y': 'one year' };

describe('Loki keeps the logs for a stated period (#1727)', () => {
  const text = read('OSCAR_Deploy/loki/loki-config.yaml');
  const config = yaml.load(text);
  const compose = yaml.load(read('OSCAR_Deploy/docker-compose.metrics.yml'));

  test('one year (#1754), written once, in the text Loki itself prints', () => {
    expect(config.limits_config.retention_period).toBe('1y');
    expect(text.match(/^\s*retention_period:/gm)).toHaveLength(1);
    // Loki counts a year as 365 days and prints 365 days as "1y": written
    // so, the file's text is what Loki answers on /config, which the CI job
    // compares with it.
    expect(hoursOf('1y')).toBe(8760);
    expect(hoursOf('365d')).toBe(hoursOf('1y'));
    expect(hoursOf('30d')).toBe(720);
    // Loki refuses a period under a day.
    expect(hoursOf(config.limits_config.retention_period)).toBeGreaterThanOrEqual(24);
    // A line Loki accepts (up to seven days old) is not removed at the next pass.
    expect(hoursOf(config.limits_config.retention_period)).toBeGreaterThan(hoursOf(config.limits_config.reject_old_samples_max_age));
  });

  test('one search covers 30 days and an hour at most: Loki\'s own limit, which the file leaves and the guide states', () => {
    expect(config.limits_config.max_query_length).toBeUndefined();
    expect(config.limits_config.max_query_lookback).toBeUndefined();
    const admin = read('Documentation/Server_Operations/OSCAR - Server Admin Guide.md');
    const section = admin.slice(admin.indexOf('### 13.23 How long the logs are kept (#1727)'), admin.indexOf('## 14. Operational Monitoring & Alerting'));
    expect(section).toContain('**One search covers 30 days and one hour at most.**');
    expect(section).toContain('(`max_query_length`)');
    // The year is longer than one search: the guide says how it is read.
    expect(hoursOf(config.limits_config.retention_period)).toBeGreaterThan(hoursOf('30d') + 1);
    expect(section).toContain('read a month at a time');
  });

  test('the compactor applies it, with what the pinned Loki needs to start', () => {
    const { compactor } = config;
    expect(compactor.retention_enabled).toBe(true);
    // Loki 3 refuses the file without it as soon as retention is on.
    expect(compactor.delete_request_store).toBe('filesystem');
    expect(compactor.delete_request_store).toBe(config.schema_config.configs.at(-1).object_store);
    expect(Object.keys(config.common.storage)).toEqual([compactor.delete_request_store]);
    // Its own folder is in the volume, which is all a read-only container can write.
    expect(compactor.working_directory.startsWith(`${config.common.path_prefix}/`)).toBe(true);
    expect(compose.services.loki.volumes).toContain(`loki-data:${config.common.path_prefix}`);
    // The index is the kind the compactor's retention works on, one table a day.
    expect(config.schema_config.configs.map((c) => [c.store, c.index.period])).toEqual([['tsdb', '24h']]);
    // The image is pinned, and is a Loki 3.
    expect(compose.services.loki.image).toMatch(/^grafana\/loki:3\.\d+\.\d+@sha256:[0-9a-f]{64}$/);
  });

  test('the two times the guides give are the file\'s: a pass ten minutes after the start, the files off the disk two hours later', () => {
    expect(config.compactor.compaction_interval).toBe('10m');
    expect(config.compactor.retention_delete_delay).toBe('2h');
    const admin = read('Documentation/Server_Operations/OSCAR - Server Admin Guide.md');
    const section = admin.slice(admin.indexOf('### 13.23 How long the logs are kept (#1727)'), admin.indexOf('## 14. Operational Monitoring & Alerting'));
    expect(section).toContain('**Ten minutes after Loki\'s start**');
    expect(section).toContain('**Two hours later** their files leave the disk');
  });

  test('no deletion on request: logs leave by their age only', () => {
    expect(config.limits_config.deletion_mode).toBe('disabled');
    // Loki has no sign-in: that is why.
    expect(config.auth_enabled).toBe(false);
  });

  test('one file for a Docker host and for a cluster', () => {
    expect(compose.services.loki.volumes).toContain('./loki/loki-config.yaml:/etc/loki/loki-config.yaml:ro');
    expect(yaml.load(read('OSCAR_Deploy/loki/kustomization.yaml')).configMapGenerator).toEqual([{ name: 'loki-config', files: ['loki-config.yaml'] }]);
    expect(yaml.load(read('OSCAR_Deploy/kubernetes/monitoring/stack/kustomization.yaml')).resources).toContain('../../../loki');
  });
});

describe('the guides say how long the logs are kept, and what a server installed before does (#1727)', () => {
  const period = yaml.load(read('OSCAR_Deploy/loki/loki-config.yaml')).limits_config.retention_period;
  const kept = IN_WORDS[period];
  const admin = read('Documentation/Server_Operations/OSCAR - Server Admin Guide.md');
  const section = admin.slice(admin.indexOf('### 13.23 How long the logs are kept (#1727)'), admin.indexOf('## 14. Operational Monitoring & Alerting'));

  test('the admin guide has the section, with the file\'s period', () => {
    expect(kept).toBe('one year');
    expect(section.length).toBeGreaterThan(2000);
    expect(section).toContain(`Loki keeps a log line ${kept}, counted from the line's own time`);
    // It says where the period came from: none, then 30 days, then this one.
    expect(section).toContain('#1727 set 30 days, and #1754 one year');
    expect(section).toContain(`limits_config:\n  retention_period: ${period}\n`);
    expect(section).toContain('`OSCAR_Deploy/loki/loki-config.yaml`');
  });

  test('it says what the operator does at the release: Loki and Alloy made again, by the compose files of the running server', () => {
    const inOrder = ['A promotion does not do it', "FILES=$(sudo docker inspect oscar --format '{{index .Config.Labels \"com.docker.compose.project.config_files\"}}')",
      'sudo $C up -d --no-deps --force-recreate loki alloy', "Loki's volume stays"];
    let from = 0;
    for (const text of inOrder) {
      const at = section.indexOf(text, from);
      expect([text, at >= from]).toEqual([text, true]);
      from = at + text.length;
    }
    // On a cluster: the ConfigMap applied again, then Loki restarted.
    expect(section).toContain('sudo kubectl -n monitoring rollout restart statefulset/loki');
  });

  test('it says what happens to the logs older than the period, and that nothing brings them back', () => {
    expect(section).toContain(`takes out of the index, at once, everything older than ${kept}`);
    expect(section).toContain('Nothing brings them back.');
    // A server that ran with the 30 days of #1727 is told what a longer period does not do.
    expect(section).toContain('a longer period brings nothing back');
  });

  test('it says the copy of the audit lines is kept as long as the logs, and the audit log itself without a limit', () => {
    expect(section).toContain(`that copy is kept ${kept} like the rest`);
    expect(section).toContain('The audit log itself is in the database and is kept without a limit');
    // The audit trail's own section says it where it names the copy.
    expect(admin).toContain(`Loki keeps it as long as it keeps the logs: ${kept} (13.23).`);
    expect(admin).toContain(`for as long as Loki keeps the logs (${kept}, 13.23)`);
    expect(admin).not.toContain('with its place in the trail. Loki keeps it. |');
  });

  test('it gives checks that print what Loki runs with', () => {
    expect(section).toContain("curl -s http://127.0.0.1:3100/config | grep -E '^ *(retention_enabled|retention_period|deletion_mode):'");
    expect(section).toContain(`and \`retention_period: ${period}\` (and a \`retention_period: 0s\``);
    // What an operator sees when the checkout is at a release before #1754.
    expect(section).toContain('With `retention_period: 30d`, it runs with the file of #1727');
    expect(section).toContain("grep '^loki_compactor_apply_retention_last_successful_run_timestamp_seconds'");
    expect(yaml.load(read('OSCAR_Deploy/docker-compose.metrics.yml')).services.loki.ports).toEqual(['127.0.0.1:3100:3100']);
  });

  test('the other guides no longer say "without limit"', () => {
    const monitoring = read('Documentation/Server_Operations/metrics-and-monitoring.md');
    const k3s = read('Documentation/Server_Operations/OSCAR - k3s on one VPS.md');
    expect(monitoring).toContain(`Loki keeps them ${kept} (#1754; without a limit\nuntil #1727)`);
    expect(monitoring).toContain(`kept ${kept} (#1754) |`);
    expect(monitoring).not.toContain('indefinite retention');
    expect(k3s).toContain(`Loki keeps the logs ${kept}, as on the VPS (#1754; without a limit until\n#1727).`);
    expect(k3s).not.toContain('Loki keeps the logs without limit');
    expect(k3s).toContain('rollout restart\nstatefulset/loki');
  });
});

describe('the CI job "Docker host" asks the pinned Loki what it runs with (#1727)', () => {
  const workflow = yaml.load(read('.github/workflows/ci-kubernetes.yml'));
  const steps = workflow.jobs['docker-host'].steps;
  const index = steps.findIndex((s) => String(s.name).startsWith('Loki keeps logs one year'));
  const step = steps[index];
  const config = yaml.load(read('OSCAR_Deploy/loki/loki-config.yaml'));

  test('after the step that starts Loki from the compose files, with the repository\'s file', () => {
    expect(index).toBeGreaterThan(steps.findIndex((s) => String(s.name).startsWith('Alloy reads the log files')));
    expect(steps.find((s) => String(s.name).startsWith('Alloy reads the log files')).run).toContain('$C up -d --no-deps loki alloy');
  });

  test('Loki says the file\'s settings, refuses a deletion, and stores none of its lines about it', () => {
    // Loki answers 503 on /ready for its first seconds: the step waits for it.
    const inOrder = ['for i in $(seq 1 45); do', 'if curl -fsS -o /dev/null http://127.0.0.1:3100/ready 2> /dev/null; then ready=yes; break; fi',
      'test "$ready" = yes', 'config=$(curl -fsS http://127.0.0.1:3100/config)',
      `'retention_enabled: ${config.compactor.retention_enabled}' 'retention_period: ${config.limits_config.retention_period}' 'delete_request_store: ${config.compactor.delete_request_store}' 'deletion_mode: ${config.limits_config.deletion_mode}' 'max_query_length: 30d1h'; do`,
      "-X POST -G 'http://127.0.0.1:3100/loki/api/v1/delete'", 'test "$code" = 403', 'test "$written" -ge 2', 'test "$left" -ge 2', 'test "$stored" -eq 0'];
    let from = 0;
    for (const text of inOrder) {
      const at = step.run.indexOf(text, from);
      expect([text, at >= from]).toEqual([text, true]);
      from = at + text.length;
    }
  });

  test('the job runs when Loki\'s file changes', () => {
    for (const on of ['pull_request', 'push']) expect([on, workflow.on[on].paths.includes('OSCAR_Deploy/loki/**')]).toEqual([on, true]);
  });
});
