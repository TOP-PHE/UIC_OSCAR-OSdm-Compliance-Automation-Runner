// Copyright [2027] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * host-sessions-alerts.test.js — #1818: what tells a session opened over SSH
 * on a Docker host holds together, from the host's script to the e-mail.
 *
 *   the script     OSCAR_Deploy/scripts/oscar-ssh-sessions.sh
 *   the server     src/utils/hostSessions.js, the gauges of src/utils/metrics.js
 *   the rules      OSCAR_Deploy/prometheus/alerts/oscar-alerts.yml, group
 *                  oscar.host-sessions
 *   their tests    OSCAR_Deploy/prometheus/tests/host-sessions.test.yml, for
 *                  `promtool test rules` (run in CI on the pinned image)
 *   the route      src/utils/alertmanagerConfig.js and the two example files
 *   the CI         job "Docker host" of ci-kubernetes.yml: host-sessions.sh,
 *                  which ends in session-mail.js
 *   the cluster    takes none of it
 *   the documents  Server Admin Guide 13.25 and 14.2, Metrics and
 *                  monitoring, Server Hardening, Security Operations Policy,
 *                  the simulator's guide, the two cluster guides
 *
 * No Prometheus, no Alertmanager and no sshd run here: this file reads the
 * texts, and runs the functions of session-mail.js that read an e-mail.
 */

const fs = require('node:fs');
const path = require('node:path');
const yaml = require('js-yaml');
const { run } = require('../../src/db/db');
const metrics = require('../../src/utils/metrics');
const S = require('../../src/utils/hostSessions');
const H = require('../../src/utils/hostCheck');
const alerting = require('../../src/utils/alertmanagerConfig');
const mail = require('../../../OSCAR_Deploy/kubernetes/ci/session-mail');

const REPO_ROOT = path.join(__dirname, '..', '..', '..');
const read = (file) => fs.readFileSync(path.join(REPO_ROOT, file), 'utf8');

const RULES_FILE = 'OSCAR_Deploy/prometheus/alerts/oscar-alerts.yml';
const UNIT_TESTS = 'OSCAR_Deploy/prometheus/tests/host-sessions.test.yml';
const CLUSTER_RULES = 'OSCAR_Deploy/kubernetes/monitoring/oscar/prometheus-rules.yaml';
const SCRIPT = 'OSCAR_Deploy/scripts/oscar-ssh-sessions.sh';
const CI_SCRIPT = 'OSCAR_Deploy/kubernetes/ci/host-sessions.sh';
const WORKFLOW = '.github/workflows/ci-kubernetes.yml';
const ADMIN_GUIDE = 'Documentation/Server_Operations/OSCAR - Server Admin Guide.md';
const METRICS_DOC = 'Documentation/Server_Operations/metrics-and-monitoring.md';
const HARDENING = 'Documentation/Server_Operations/OSCAR - Server Hardening.md';
const POLICY = 'Documentation/Server_Operations/OSCAR - Security Operations Policy.md';
const SIMULATOR = 'Documentation/Server_Operations/OSCAR - OSDM Simulator.md';
const K3S_GUIDE = 'Documentation/Server_Operations/OSCAR - k3s on one VPS.md';
const CLUSTER_GUIDE = 'Documentation/Server_Operations/OSCAR - Kubernetes and OpenShift Deployment Guide.md';

const GROUP = 'oscar.host-sessions';
const group = yaml.load(read(RULES_FILE)).groups.find((g) => g.name === GROUP);
const rules = group ? group.rules : [];
const [opened, notRead] = rules;
const NAMES = ['OscarHostSshSessionOpened', 'OscarHostSshSessionsNotRead'];
const unitTests = yaml.load(read(UNIT_TESTS));
const guide = read(ADMIN_GUIDE);
const script = read(SCRIPT);
const SECTION = 'The sessions opened over SSH on the host';
const HEADING = `### 13.25 ${SECTION} (#1818)`;

// The anchor GitHub gives a heading: lower case, letters, digits, spaces and
// dashes kept, each space a dash.
const anchorOf = (heading) => heading.toLowerCase().replace(/[^a-z0-9 -]/g, '').replaceAll(' ', '-');

// A duration as Prometheus and Alertmanager write it, in seconds.
const UNIT_S = { s: 1, m: 60, h: 3600, d: 86400 };
const seconds = (text) => {
  const found = /^(\d+)([smhd])$/.exec(text);
  if (!found) throw new Error(`not a duration: ${text}`);
  return Number(found[1]) * UNIT_S[found[2]];
};

/**
 * An annotation as Prometheus writes it for an alert with those labels. The
 * rules use two forms only: a label, and a text kept when a label has a
 * value (with or without another text for when it has none).
 */
function expanded(template, labels) {
  const value = (name) => labels[name] || '';
  const text = template
    .replaceAll(/\{\{ if \$labels\.([a-z_]+) \}\}((?:(?!\{\{ (?:if|else|end) ).)*?)(?:\{\{ else \}\}((?:(?!\{\{ (?:if|else|end) ).)*?))?\{\{ end \}\}/g,
      (all, name, kept, otherwise = '') => (value(name) ? kept : otherwise))
    .replaceAll(/\{\{ \$labels\.([a-z_]+) \}\}/g, (all, name) => value(name))
    // A text kept may hold a label of its own.
    .replaceAll(/\{\{ \$labels\.([a-z_]+) \}\}/g, (all, name) => value(name));
  if (text.includes('{{')) throw new Error(`a form this test does not read: ${text}`);
  return text;
}

describe('the rules', () => {
  test('the group holds the two alerts, evaluated every half minute: the session\'s as a notice, the reading\'s as a warning', () => {
    expect(group.interval).toBe('30s');
    expect(rules.map((rule) => rule.alert)).toEqual(NAMES);
    expect(rules.map((rule) => rule.labels)).toEqual([{ severity: 'notice' }, { severity: 'warning' }]);
    for (const rule of rules) expect(Object.keys(rule.annotations).sort()).toEqual(['description', 'runbook', 'summary']);
  });

  test('a session is told at the first evaluation, the reading after five minutes', () => {
    expect(rules.map((rule) => rule.for)).toEqual([undefined, '5m']);
  });

  test('each reads the server\'s own metrics, under the server\'s job', () => {
    const registered = new Set(metrics.register.getMetricsAsArray().map((metric) => metric.name));
    const readBy = {
      OscarHostSshSessionOpened: ['oscar_host_ssh_session_opened'],
      OscarHostSshSessionsNotRead: ['oscar_host_ssh_sessions_reported', 'oscar_host_ssh_sessions_last_read_timestamp_seconds'],
    };
    for (const rule of rules) {
      const named = [...new Set(rule.expr.match(/oscar_[a-z_]+/g))];
      expect([rule.alert, named]).toEqual([rule.alert, readBy[rule.alert]]);
      for (const name of named) expect([name, registered.has(name)]).toEqual([name, true]);
      const selectors = rule.expr.match(/oscar_[a-z_]+\{[^}]*\}/g);
      expect(selectors).toHaveLength(named.length);
      for (const selector of selectors) expect(selector).toContain('{job="oscar-server"}');
    }
  });

  test('the session\'s alert is the series itself, with its labels: its last value of the last quarter of an hour', () => {
    expect(opened.expr).toBe('last_over_time(oscar_host_ssh_session_opened{job="oscar-server"}[15m]) == 1');
    // No sum, no max: the alert carries the session.
    expect(opened.expr).not.toMatch(/\b(sum|max|count|group)\b/);
  });

  test('the reading\'s alert says nothing where no file is read, and waits a quarter of an hour without a new file', () => {
    expect(notRead.expr.replaceAll(/\s+/g, ' ')).toBe('max(oscar_host_ssh_sessions_reported{job="oscar-server"}) == 1 and time() - max(oscar_host_ssh_sessions_last_read_timestamp_seconds{job="oscar-server"}) > 900');
    expect(JSON.stringify(notRead.annotations)).not.toContain('{{');
    // The commands it gives are the script's own names.
    expect(notRead.annotations.description).toContain('systemctl status oscar-ssh-sessions.timer');
    expect(notRead.annotations.description).toContain('journalctl -t oscar-ssh-sessions');
    expect(script).toMatch(/^NAME=oscar-ssh-sessions$/m);
    expect(script).toContain('SyslogIdentifier=$NAME');
  });

  test('the words of a session name the labels the server gives a session, and no other', () => {
    expect(metrics.HOST_SESSION_LABELS).toEqual(['account', 'method', 'key', 'key_name', 'from', 'opened']);
    const named = [...new Set(JSON.stringify(opened.annotations).match(/\$labels\.[a-z_]+/g).map((one) => one.slice('$labels.'.length)))];
    expect(named.sort()).toEqual([...metrics.HOST_SESSION_LABELS].sort());
    // Every form is one this file can write out.
    const labels = Object.fromEntries(metrics.HOST_SESSION_LABELS.map((label) => [label, `<${label}>`]));
    expect(expanded(opened.annotations.summary, labels)).toBe('A session was opened over SSH on the host: <account> from <from>');
    const said = expanded(opened.annotations.description, labels);
    for (const label of metrics.HOST_SESSION_LABELS) expect([label, said.includes(`<${label}>`)]).toEqual([label, true]);
    expect(expanded(opened.annotations.description, { ...labels, key: '', key_name: '' })).toContain('Key: none. From: <from>.');
  });

  test('the server gives a session its labels from the file, and only those of a session it reads whole', async () => {
    const before = process.env.OSCAR_SSH_SESSIONS_PATH;
    const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'oscar-sessions-alerts-'));
    const file = path.join(dir, 'ssh-sessions.json');
    const at = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
    fs.writeFileSync(file, JSON.stringify({
      format: 1,
      read_at: at,
      sessions: [
        { opened_at: at, account: 'ubuntu', method: 'publickey', key: `ED25519 SHA256:${'A'.repeat(43)}`, key_name: 'laptop', from: '192.0.2.7' },
        { opened_at: at, account: 'admin', method: 'password', key: '', key_name: '', from: '2001:db8::7' },
      ],
    }));
    process.env.OSCAR_SSH_SESSIONS_PATH = file;
    try {
      expect(await metrics.register.getSingleMetricAsString('oscar_host_ssh_sessions_reported')).toContain('\noscar_host_ssh_sessions_reported 1');
      const text = await metrics.register.getSingleMetricAsString('oscar_host_ssh_session_opened');
      const series = text.split('\n').filter((line) => line.startsWith('oscar_host_ssh_session_opened{'));
      expect(series).toEqual([
        `oscar_host_ssh_session_opened{account="ubuntu",method="publickey",key="ED25519 SHA256:${'A'.repeat(43)}",key_name="laptop",from="192.0.2.7",opened="${at}"} 1`,
        `oscar_host_ssh_session_opened{account="admin",method="password",key="",key_name="",from="2001:db8::7",opened="${at}"} 1`,
      ]);
      // With no file: no series, and the first gauge says so.
      fs.rmSync(file);
      expect(await metrics.register.getSingleMetricAsString('oscar_host_ssh_sessions_reported')).toContain('\noscar_host_ssh_sessions_reported 0');
      expect(await metrics.register.getSingleMetricAsString('oscar_host_ssh_session_opened')).not.toContain('oscar_host_ssh_session_opened{');
    } finally {
      if (before === undefined) delete process.env.OSCAR_SSH_SESSIONS_PATH; else process.env.OSCAR_SSH_SESSIONS_PATH = before;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('each points at the guide\'s section, which is there', () => {
    expect(guide.split('\n').filter((line) => line.startsWith('### 13.25 '))).toEqual([HEADING]);
    const anchor = `${ADMIN_GUIDE}#${anchorOf(HEADING.replace(/^### /, ''))}`;
    for (const rule of rules) expect([rule.alert, rule.annotations.runbook]).toEqual([rule.alert, anchor]);
  });
});

describe('one e-mail a session, and no second one', () => {
  const session = alerting.SSH_SESSION;
  // The file the server renders, from mail settings of the environment and
  // recipients of the Server Config, as a host has them.
  const rendered = (() => {
    const kept = {};
    const set = { SMTP_HOST: 'mail.example.org', SMTP_PORT: '587', SMTP_USER: 'relay@example.org', SMTP_PASS: 'not-a-real-one', SMTP_FROM: 'OSCAR <noreply@example.org>' };
    for (const [name, value] of Object.entries(set)) { kept[name] = process.env[name]; process.env[name] = value; }
    run(`INSERT INTO server_config (key, value, updated_at, updated_by) VALUES ('ALERT_RECIPIENTS', 'alerts@example.org', datetime('now'), 'test')
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`);
    try { return yaml.load(alerting.renderConfig()); } finally {
      run('DELETE FROM server_config WHERE key = ?', ['ALERT_RECIPIENTS']);
      for (const [name, value] of Object.entries(kept)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
    }
  })();
  const route = rendered.route.routes.find((one) => one.receiver === session.receiver);

  test('the route is the session alert\'s own, and each session is a group of its own', () => {
    expect(session.alert).toBe(NAMES[0]);
    expect(route.matchers).toEqual([`alertname = "${NAMES[0]}"`]);
    expect(route.group_by).toEqual(['alertname', 'account', 'key', 'from', 'opened']);
    // Every label a session is grouped by is one the server gives it.
    for (const label of route.group_by.slice(1)) expect(metrics.HOST_SESSION_LABELS).toContain(label);
    expect(route.continue).toBeUndefined();
    // It stands before the routes by severity: no other route takes the alert first.
    const before = rendered.route.routes.slice(0, rendered.route.routes.indexOf(route));
    for (const one of before) expect(JSON.stringify(one.matchers)).not.toMatch(/severity/);
  });

  test('nothing is sent when the alert ends, and the subject names the account and the address', () => {
    const receiver = rendered.receivers.find((one) => one.name === session.receiver);
    expect(receiver.email_configs).toHaveLength(1);
    expect(receiver.email_configs[0].send_resolved).toBe(false);
    expect(receiver.email_configs[0].to).toBe('alerts@example.org');
    expect(receiver.email_configs[0].headers.Subject).toBe('[OSCAR] SSH session opened: {{ .GroupLabels.account }} from {{ .GroupLabels.from }}');
  });

  test('the alert lasts as long as the server tells the session and a quarter of an hour more: the route repeats nothing in that time', () => {
    const window = seconds(/\[(\d+[smhd])\]/.exec(opened.expr)[1]);
    expect(window).toBe(900);
    // The script and the server tell a session for the same time.
    expect(script).toMatch(new RegExp(`^TOLD_S=${S.TOLD_FOR_S}$`, 'm'));
    expect(S.TOLD_FOR_S).toBe(6 * 3600);
    const lasts = S.TOLD_FOR_S + window;
    expect(seconds(route.repeat_interval)).toBeGreaterThan(2 * lasts);
    // Alertmanager remembers what it sent for five days unless told otherwise.
    expect(seconds(route.repeat_interval)).toBeLessThan(5 * 86400);
    expect(seconds(route.group_wait)).toBeLessThanOrEqual(30);
  });

  test('the two example files hold the same route and receiver', () => {
    for (const file of ['OSCAR_Deploy/alertmanager/alertmanager.yml.example', 'OSCAR_Deploy/kubernetes/monitoring/alertmanager.yaml.example']) {
      const example = yaml.load(read(file));
      const theirs = example.route.routes.find((one) => one.receiver === session.receiver);
      expect([file, theirs && { matchers: theirs.matchers, group_by: theirs.group_by, group_wait: theirs.group_wait, repeat_interval: theirs.repeat_interval }])
        .toEqual([file, { matchers: route.matchers, group_by: route.group_by, group_wait: route.group_wait, repeat_interval: route.repeat_interval }]);
      const receiver = example.receivers.find((one) => one.name === session.receiver);
      expect([file, receiver.email_configs[0].send_resolved, receiver.email_configs[0].headers.Subject]).toEqual([file, false, session.subject]);
    }
  });
});

describe('the rules\' unit tests for Prometheus\'s own tool', () => {
  const cases = unitTests.tests.flatMap((test) => test.alert_rule_test.map((item) => ({ ...item, test: test.name })));

  test('they try the rule file itself, at the group\'s own pace', () => {
    expect(unitTests.rule_files).toEqual(['../alerts/oscar-alerts.yml']);
    expect(unitTests.evaluation_interval).toBe(group.interval);
    expect(Object.keys(unitTests).sort()).toEqual(['evaluation_interval', 'rule_files', 'tests']);
  });

  test('every alert has a case in which it fires and a case in which it does not, and they name no other alert', () => {
    for (const rule of rules) {
      expect([rule.alert, cases.some((item) => item.alertname === rule.alert && (item.exp_alerts || []).length > 0)]).toEqual([rule.alert, true]);
      expect([rule.alert, cases.some((item) => item.alertname === rule.alert && !item.exp_alerts)]).toEqual([rule.alert, true]);
    }
    expect([...new Set(cases.map((item) => item.alertname))].sort()).toEqual([...NAMES].sort());
  });

  test('an alert they expect carries the rule\'s labels and the series\' own, and the rule\'s words written out for those labels', () => {
    let sessions = 0;
    for (const item of cases.filter((one) => one.exp_alerts)) {
      const rule = rules.find((one) => one.alert === item.alertname);
      for (const alert of item.exp_alerts) {
        expect(alert.exp_labels).toMatchObject(rule.labels);
        const words = Object.fromEntries(Object.entries(rule.annotations).map(([name, text]) => [name, expanded(text, alert.exp_labels)]));
        expect([item.test, alert.exp_annotations]).toEqual([item.test, words]);
        if (rule === opened) {
          sessions += 1;
          const own = Object.keys(alert.exp_labels).filter((label) => !['severity', 'job', 'instance'].includes(label));
          // A label without a value is no label: a session without a key has neither of the key's two.
          for (const label of own) expect(metrics.HOST_SESSION_LABELS).toContain(label);
          for (const label of ['account', 'method', 'from', 'opened']) expect(own).toContain(label);
        } else {
          expect(alert.exp_labels).toEqual(rule.labels);
        }
      }
    }
    expect(sessions).toBeGreaterThan(5);
  });

  test('a session without a key is among them, and says "none"', () => {
    const without = cases.flatMap((item) => item.exp_alerts || []).filter((alert) => alert.exp_labels.account && !alert.exp_labels.key);
    expect(without.length).toBeGreaterThan(0);
    for (const alert of without) expect(alert.exp_annotations.description).toContain('Key: none. From: ');
  });

  test('the series they give are the server\'s, as a Docker host stores them', () => {
    // Beside them, Prometheus's own `up` of the server.
    const series = unitTests.tests.flatMap((test) => test.input_series.map((input) => input.series)).filter((one) => !one.startsWith('up{'));
    expect(series.length).toBeGreaterThan(8);
    const registered = new Set(metrics.register.getMetricsAsArray().map((metric) => metric.name));
    for (const one of series) {
      expect(one).toMatch(/^oscar_host_ssh_[a-z_]+\{job="oscar-server", instance="oscar:3001"/);
      expect([one, registered.has(one.slice(0, one.indexOf('{')))]).toEqual([one, true]);
    }
    // Addresses of the ranges kept for documents, and no key that is one.
    const text = read(UNIT_TESTS);
    for (const address of text.match(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g)) expect(address).toMatch(/^(192\.0\.2|198\.51\.100|203\.0\.113)\./);
    for (const print of text.match(/SHA256:[A-Za-z0-9+/]{43}/g)) expect(print).toBe(`SHA256:${'A'.repeat(43)}`);
  });
});

describe('the CI job "Docker host" proves it on a machine', () => {
  const workflow = yaml.load(read(WORKFLOW));
  const job = workflow.jobs['docker-host'];
  const ci = read(CI_SCRIPT);
  // The script's own lines: its header says what it does in words.
  const code = ci.split('\n').filter((line) => !/^\s*#/.test(line)).join('\n');

  test('a step runs the script, after the server\'s packages are installed with nothing of theirs run', () => {
    const names = job.steps.map((step) => step.run || step.uses);
    const at = names.indexOf(`bash ${CI_SCRIPT}`);
    expect(at).toBeGreaterThan(0);
    const install = job.steps.findIndex((step) => step['working-directory'] === 'Oscar_Server' && /^npm ci /.test(step.run || ''));
    expect(install).toBeGreaterThan(0);
    expect(install).toBeLessThan(at);
    expect(job.steps[install].run).toBe('npm ci --omit=dev --ignore-scripts --no-audit --no-fund');
    expect(job.env.BUSYBOX).toMatch(/@sha256:[0-9a-f]{64}$/);
    expect(code).toContain(': "${BUSYBOX:?}"');
  });

  test('what it proves changes is among what starts the workflow, for a pull request and for main alike', () => {
    const on = workflow.on || workflow.true;
    expect(on.pull_request.paths).toEqual(on.push.paths);
    for (const file of [SCRIPT, 'OSCAR_Deploy/scripts/oscar-host-check.sh', 'Oscar_Server/src/utils/hostSessions.js', 'Oscar_Server/src/utils/hostCheck.js',
      'Oscar_Server/src/utils/metrics.js', 'Oscar_Server/src/utils/alertmanagerConfig.js', RULES_FILE, CI_SCRIPT, 'OSCAR_Deploy/kubernetes/ci/session-mail.js']) {
      const starts = on.pull_request.paths.some((pattern) => (pattern.endsWith('/**') ? file.startsWith(pattern.slice(0, -2))
        : new RegExp(`^${pattern.replaceAll(/[.+^$()|[\]\\{}]/g, String.raw`\$&`).replaceAll('*', '[^/]*')}$`).test(file)));
      expect([file, starts]).toEqual([file, true]);
    }
  });

  test('it installs the script as an operator does, and opens sessions with a person\'s key and with a deploy key written as the guide writes it', () => {
    expect(code).toContain('sudo bash "$script" install');
    expect(code).toContain('script="$deploy/scripts/oscar-ssh-sessions.sh"');
    const line = /printf 'command="%s",([a-zA-Z0-9,-]+) %s\\n' "\$deploy_command"/.exec(code);
    expect(line).not.toBeNull();
    expect(code).toContain('deploy_command=/usr/local/sbin/oscar-refresh-collection');
    expect(read(HARDENING)).toContain(`\`command="…",${line[1]}\``);
    expect(script).toMatch(/^DEPLOY_COMMAND=\/usr\/local\/sbin\/oscar-refresh-collection$/m);
  });

  test('it breaks the reading on purpose, twice, and a session opens each time', () => {
    const broken = code.slice(code.indexOf('step "3.'), code.indexOf('step "4.'));
    expect(broken).toContain(String.raw`printf '#!/bin/sh\nexit 1\n' | sudo tee "$installed"`);
    expect(broken).toContain('docker rm -f -v oscar');
    expect(broken.match(/^from_here \|\| fail /gm)).toHaveLength(2);
    // Each session is opened while the reading is broken: after the break, before it is put back.
    const order = ['sudo tee "$installed"', 'from_here || fail "with the program of the reading failing', 'sudo install -m 755 "$script" "$installed"',
      'docker rm -f -v oscar', 'from_here || fail "with a pass that cannot write its result', 'the_server_container', 'sudo bash "$script" install', 'told 4'];
    const places = order.map((text) => broken.indexOf(text));
    expect(places).toEqual([...places].sort((a, b) => a - b));
    expect(Math.min(...places)).toBeGreaterThan(-1);
    // And nothing of sshd or of PAM changed meanwhile.
    expect(broken).toContain('cmp "$work/before.sums" "$work/after.sums"');
    expect(broken).toContain('cmp "$work/before.sshd" "$work/after.sshd"');
    expect(code).toContain('sudo find /etc/ssh /etc/pam.d -type f -exec sha256sum {} +');
  });

  test('it reads the two lines and the figures in the daily check\'s own result, and ends in the e-mails', () => {
    expect(code).toContain('bash "$deploy/scripts/oscar-host-check.sh"');
    expect(code).toContain('[["sessions", "ok", 0], ["fail2ban", "ok", 0]]');
    expect(code).toContain('[["differs", ["no_alertmanager"]]]');
    expect(code).toContain('.ssh_attempts.refused >= 5');
    expect(code).toContain('session-mail.js" --prometheus "$work/prometheus" --alertmanager "$work/alertmanager-program"');
    expect(code).toContain('--sessions "$data/ssh-sessions.json" --absent "$deploy_print"');
    // The two programs are those of the images the compose file pins.
    const compose = read('OSCAR_Deploy/docker-compose.metrics.yml');
    for (const image of ['prom/prometheus', 'prom/alertmanager']) {
      expect(code).toContain(`ref_of ${image})`);
      expect(compose).toMatch(new RegExp(`^ *image: ${image}:[^ ]+@sha256:[0-9a-f]{64}$`, 'm'));
    }
  });

  test('the addresses it uses are this machine\'s own or of a range kept for documents, and it removes what it made', () => {
    for (const address of code.match(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g)) expect(address).toMatch(/^(127\.0\.0\.1|192\.0\.2\.[12])$/);
    expect(code).toContain('trap remove_all EXIT');
    const removed = code.slice(code.indexOf('remove_all() {'), code.indexOf('trap remove_all EXIT'));
    for (const made of ['docker rm -f -v oscar oscar-alertmanager', 'ip netns del "$ns"', 'bash "$script" remove', 'userdel -r "$account"', 'rm -rf "$work"', 'fail2ban-client unban --all']) {
      expect([made, removed.includes(made)]).toEqual([made, true]);
    }
  });
});

describe('session-mail.js reads what the stand-in mail server received', () => {
  const session = { account: 'ubuntu', method: 'publickey', key: `ED25519 SHA256:${'A'.repeat(43)}`, key_name: 'laptop', from: '192.0.2.7', opened: '2027-01-01T10:00:00Z' };
  const messageOf = (one, extra = '') => ({
    subject: mail.subjectOf(one),
    text: `Account: ${one.account}. Signed in by: ${one.method}. Key: ${one.key || 'none'}${one.key_name ? `, named ${one.key_name}` : ''}. From: ${one.from}. Opened at: ${one.opened} (UTC).${extra}`,
    to: ['alerts@oscar.example.org'],
  });

  test('the subject it expects is the route\'s, written out for the session', () => {
    const written = alerting.SSH_SESSION.subject.replace('{{ .GroupLabels.account }}', session.account).replace('{{ .GroupLabels.from }}', session.from);
    expect(written).not.toContain('{{');
    expect(mail.subjectOf(session)).toBe(written);
  });

  test('one e-mail a session that says the session: no fault', () => {
    const other = { ...session, from: '2001:db8::7', opened: '2027-01-01T10:02:00Z' };
    expect(mail.faultsOf([session, other], [messageOf(other), messageOf(session)])).toEqual([]);
    // Two sessions of one account from one address are told apart by their time.
    const later = { ...session, opened: '2027-01-01T10:05:00Z' };
    expect(mail.faultsOf([session, later], [messageOf(session), messageOf(later)])).toEqual([]);
    // A session without a key has none to say.
    const plain = { ...session, method: 'password', key: '', key_name: '' };
    expect(mail.faultsOf([plain], [messageOf(plain)])).toEqual([]);
  });

  test('a session without its e-mail, with two, or with one that leaves out a part of it, is a fault', () => {
    expect(mail.faultsOf([session], [])).toEqual(['no e-mail for the session of ubuntu from 192.0.2.7 opened at 2027-01-01T10:00:00Z']);
    expect(mail.faultsOf([session], [messageOf(session), messageOf(session)])).toEqual(['2 e-mails for the session of ubuntu opened at 2027-01-01T10:00:00Z']);
    const later = { ...session, opened: '2027-01-01T10:05:00Z' };
    expect(mail.faultsOf([session, later], [messageOf(session)])).toEqual(['no e-mail for the session of ubuntu from 192.0.2.7 opened at 2027-01-01T10:05:00Z']);
    for (const [part, what] of [['account', 'the account'], ['key', 'the key'], ['key_name', 'the key\'s name'], ['method', 'how it signed in']]) {
      const message = messageOf(session);
      message.text = message.text.replaceAll(session[part], '…');
      expect([part, mail.faultsOf([session], [message])]).toEqual([part, [`the e-mail of the session opened at 2027-01-01T10:00:00Z does not say ${what}`]]);
    }
    const elsewhere = { ...messageOf(session), to: ['someone@else.example'] };
    expect(mail.faultsOf([session], [elsewhere])).toEqual(['the e-mail of the session opened at 2027-01-01T10:00:00Z was not sent to the alert recipients']);
  });

  test('an e-mail that is no session\'s, or one that holds a text it must not hold, is a fault', () => {
    const stray = { subject: '[OSCAR] Something else', text: 'x', to: ['alerts@oscar.example.org'] };
    expect(mail.faultsOf([session], [messageOf(session), stray])).toEqual(['an e-mail that is no session\'s: [OSCAR] Something else']);
    const deploy = `SHA256:${'D'.repeat(43)}`;
    expect(mail.faultsOf([session], [messageOf(session)], [deploy])).toEqual([]);
    expect(mail.faultsOf([session], [messageOf(session, ` ${deploy}`)], [deploy])).toEqual([`an e-mail holds a text it must not hold (${deploy})`]);
    expect(mail.faultsOf([session], [{ ...messageOf(session), subject: `${mail.subjectOf(session)} ${deploy}` }], [deploy]))
      .toEqual(expect.arrayContaining([`an e-mail holds a text it must not hold (${deploy})`]));
  });

  test('a header is read unfolded and without regard to case; a text is read as a person reads it', () => {
    const message = ['subject: [OSCAR] SSH session opened:', '\tubuntu from 192.0.2.7', 'To: alerts@oscar.example.org', 'Content-Type: text/html; charset=UTF-8', '',
      '<html><style>p { color: red }</style><body><p>Key: ED25519 SHA256:AAA=', 'BBB, named <b>lap=74op</b> &amp; &#233;t=C3=A9 &lt;ok&gt; &unknown;</p>', 'Subject: not a header</body></html>'].join('\r\n');
    expect(mail.headerOf(message, 'Subject')).toBe('[OSCAR] SSH session opened: ubuntu from 192.0.2.7');
    expect(mail.headerOf(message, 'to')).toBe('alerts@oscar.example.org');
    expect(mail.headerOf(message, 'Reply-To')).toBe('');
    const text = mail.textOf(message.split('\r\n\r\n')[1]);
    expect(text).toContain('Key: ED25519 SHA256:AAABBB, named laptop & été <ok> &unknown;');
    expect(text).not.toContain('color: red');
  });

  test('its options: the two programs and the file are needed, and the rest is this repository\'s', () => {
    expect(() => mail.options([])).toThrow(/^usage: node session-mail\.js /);
    expect(() => mail.options(['--prometheus', 'p', '--alertmanager', 'a'])).toThrow(/^usage: /);
    const at = mail.options(['--prometheus', 'p', '--alertmanager', 'a', '--sessions', 's.json', '--absent', 'one', '--absent', 'two']);
    expect(at).toEqual({
      prometheus: path.resolve('p'),
      alertmanager: path.resolve('a'),
      sessions: path.resolve('s.json'),
      absent: ['one', 'two'],
      rules: path.join(REPO_ROOT, RULES_FILE),
      server: path.join(REPO_ROOT, 'Oscar_Server'),
      helpers: path.join(REPO_ROOT, 'Oscar_Server', 'tests', 'helpers'),
    });
    expect(mail.options(['--prometheus', 'p', '--alertmanager', 'a', '--sessions', 's', '--server', '/app', '--rules', '/r.yml']))
      .toMatchObject({ absent: [], rules: path.resolve('/r.yml'), server: path.resolve('/app'), helpers: path.resolve('/app', 'tests', 'helpers') });
  });

  test('the file it gives Prometheus reads the server under the job the rules name, and sends to the Alertmanager of the run', () => {
    const file = yaml.load(mail.prometheusFile({ rules: '/rules/oscar-alerts.yml' }, 4001, 4002));
    expect(file.rule_files).toEqual(['/rules/oscar-alerts.yml']);
    expect(file.scrape_configs).toEqual([{ job_name: 'oscar-server', static_configs: [{ targets: ['127.0.0.1:4001'] }] }]);
    expect(file.alerting.alertmanagers).toEqual([{ static_configs: [{ targets: ['127.0.0.1:4002'] }] }]);
    expect(file.global.scrape_interval).toBe(file.global.evaluation_interval);
    expect(opened.expr).toContain(`{job="${file.scrape_configs[0].job_name}"}`);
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
    expect(read(CLUSTER_RULES)).not.toContain('oscar_host_ssh');
  });

  test('the two cluster guides say so, and whose the nodes are', () => {
    expect(read(K3S_GUIDE)).toContain('`oscar.host-sessions`');
    const cluster = read(CLUSTER_GUIDE);
    expect(cluster).toContain('`oscar.host-sessions`');
    expect(cluster).toContain('13.25');
  });
});

describe('the documents', () => {
  const metricsDoc = read(METRICS_DOC);
  const section = (() => {
    const start = guide.indexOf(HEADING);
    const next = guide.indexOf('\n## ', start);
    return start < 0 ? '' : guide.slice(start, next < 0 ? undefined : next);
  })();
  const commands = [...section.matchAll(/```bash\n([\s\S]*?)```/g)].flatMap((block) => block[1].split('\n')).filter(Boolean);

  test('the guide\'s table of alerts names the two, each with its severity, and sends to 13.25', () => {
    for (const name of NAMES) {
      const row = guide.split('\n').find((line) => line.startsWith(`| \`${name}\` |`));
      expect([name, typeof row]).toEqual([name, 'string']);
      expect(row).toContain('(13.25)');
      expect(row).toContain(`| ${rules.find((rule) => rule.alert === name).labels.severity} |`);
    }
  });

  test('the guide gives the installation as commands: a look that only reads first, then values as capital variables and full paths', () => {
    // The first block reads and changes nothing.
    const first = section.slice(section.indexOf('```bash'), section.indexOf('```', section.indexOf('```bash') + 7));
    expect(section.indexOf('**Before installing: what is there** (reads only).')).toBeLessThan(section.indexOf('**Installing it**'));
    for (const word of [' install', ' remove', ' enable', ' restart', ' kill ', ' rm ', '>']) expect([word, first.includes(word)]).toEqual([word, false]);
    // The script's own commands, as the script takes them.
    for (const action of ['install', 'remove']) {
      expect(script).toMatch(new RegExp(`^  ${action}\\) `, 'm'));
      expect(commands).toContain(`sudo "$OSCAR_DIR/OSCAR_Deploy/scripts/oscar-ssh-sessions.sh" ${action}`);
    }
    expect(commands).toContain('OSCAR_DIR=/opt/OSCAR');
    expect(commands).toContain('sudo /usr/local/sbin/oscar-ssh-sessions show');
    expect(commands).toContain('sudo "$OSCAR_DIR/OSCAR_Deploy/scripts/oscar-host-check-schedule.sh" install');
    // Prometheus reads its rules again by hand after a release.
    expect(commands).toContain('docker exec oscar-prometheus kill -HUP 1');
    expect(commands).toContain('sudo journalctl -t oscar-ssh-sessions -n 20 --no-pager');
    // A block that uses the variable sets it: each block can be pasted alone.
    for (const block of section.matchAll(/```bash\n([\s\S]*?)```/g)) {
      if (block[1].includes('$OSCAR_DIR')) expect(block[1].startsWith('OSCAR_DIR=/opt/OSCAR\n')).toBe(true);
    }
    // No command is given a relative path to a script.
    for (const command of commands) expect(command).not.toMatch(/(^|\s)(\.\/|OSCAR_Deploy\/)/);
  });

  test('the guide has a row for each word the two lines can say, with the state the script gives it', () => {
    const states = { sessions: {}, fail2ban: {} };
    const check = read('OSCAR_Deploy/scripts/oscar-host-check.sh');
    for (const id of ['sessions', 'fail2ban']) {
      for (const code of H.CODES[id]) {
        const state = new RegExp(`\\b(differs|unknown) ${code}\\b`).exec(`${script}\n${check}`);
        expect([code, state && state[1]]).toEqual([code, expect.stringMatching(/^(differs|unknown)$/)]);
        states[id][code] = state[1];
        const row = section.split('\n').find((line) => line.startsWith(`| ${state[1]}, \`${code}\` |`));
        expect([code, typeof row]).toEqual([code, 'string']);
        expect([code, row.split('|').filter((cell) => cell.trim()).length]).toEqual([code, 3]);
      }
    }
    // Never "ok" for what could not be read.
    expect(Object.entries(states.sessions).filter(([, state]) => state === 'unknown').map(([code]) => code).sort()).toEqual(['journal_not_read', 'sessions_not_read']);
    expect(states.fail2ban.fail2ban_not_read).toBe('unknown');
  });

  test('the guide says what is never sent, what a promotion\'s session gets, and what the limits are', () => {
    expect(section).toContain('**Refused attempts send no e-mail**');
    expect(section).toContain('**A session of a promotion sends no e-mail.**');
    expect(section).toContain('**Nothing of it is where a session is opened.**');
    expect(section).toContain('**When an e-mail names a session you did not open.**');
    expect(section).toContain('**Limits.**');
    // No e-mail for a refused attempt: no rule reads the three gauges of the figure.
    const every = yaml.load(read(RULES_FILE)).groups.flatMap((g) => g.rules.map((rule) => rule.expr)).join('\n');
    expect(every).not.toMatch(/oscar_host_ssh_(attempts|addresses)/);
  });

  test('Metrics and monitoring names each metric and each alert', () => {
    expect(metricsDoc).toContain(`### ${SECTION} (#1818)`);
    const ours = metrics.register.getMetricsAsArray().map((metric) => metric.name).filter((name) => name.startsWith('oscar_host_ssh_'));
    expect(ours.sort()).toEqual(['oscar_host_ssh_addresses_banned', 'oscar_host_ssh_attempts_counted', 'oscar_host_ssh_attempts_refused',
      'oscar_host_ssh_session_opened', 'oscar_host_ssh_sessions_last_read_timestamp_seconds', 'oscar_host_ssh_sessions_reported']);
    for (const name of [...ours, ...NAMES, GROUP]) expect([name, metricsDoc.includes(`\`${name}`)]).toEqual([name, true]);
  });

  test('the hardening guide installs it, and says a login does not depend on it', () => {
    const hardening = read(HARDENING);
    expect(hardening).toContain('### 3.7 Each session opened is told by e-mail (#1818)');
    const part = hardening.slice(hardening.indexOf('### 3.7 '));
    expect(part).toContain('sudo "$OSCAR_DIR/OSCAR_Deploy/scripts/oscar-ssh-sessions.sh" install');
    expect(part).toContain('OSCAR_DIR=/opt/OSCAR');
    expect(part).toContain('13.25');
    expect(hardening).toContain('systemctl is-active oscar-ssh-sessions.timer');
    expect(hardening).toContain('sudo fail2ban-client status sshd');
  });

  test('the policy says every session is told, and what is done about one nobody opened', () => {
    const policy = read(POLICY);
    expect(policy).toContain('### 5.6 A session on the host that nobody opened (#1818)');
    expect(policy).toContain('Every session is told (#1818)');
    expect(section).toContain('§ 5.6');
  });

  test('the simulator\'s guide says plainly that its host sends no such e-mail', () => {
    expect(read(SIMULATOR)).toContain('**Sessions opened over SSH on this host send no e-mail (#1818).**');
  });
});
