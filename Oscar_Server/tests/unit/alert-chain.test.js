// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * #1655: the alert chain is watched, and a weekly test e-mail says it works.
 *
 * On a Docker host with the monitoring stack, an alert reaches a mailbox by
 * Prometheus (the rules), Alertmanager (the e-mail) and the mail server; Loki
 * and Alloy keep the logs. This file holds together what makes the chain
 * watched:
 *  - the rules (OSCAR_Deploy/prometheus/alerts/oscar-alerts.yml, group
 *    oscar.alert-chain): each alert, the figures it reads and the job that
 *    gives them;
 *  - the jobs Prometheus reads (prometheus.yml), each a service of the
 *    compose file at the port that service listens on;
 *  - the weekly test e-mail: the route and the time interval the server
 *    writes for Alertmanager (renderConfig), and the two example files;
 *  - the rules' unit tests for Prometheus's own tool
 *    (OSCAR_Deploy/prometheus/tests), which name every alert with the rule's
 *    own words;
 *  - ci/alert-rules.sh, which runs promtool and amtool and the services
 *    themselves in CI (none of them runs here), started by smoke.sh;
 *  - the guides, which name every alert and say when the e-mail arrives.
 *
 * On Kubernetes the group is left out of the generated rules and the chart's
 * Watchdog is the weekly e-mail: kubernetes-monitoring.test.js has the
 * cluster's files.
 */

const fs = require('node:fs');
const path = require('node:path');
const yaml = require('js-yaml');

const { run } = require('../../src/db/db');
const am = require('../../src/utils/alertmanagerConfig');

const REPO_ROOT = path.join(__dirname, '..', '..', '..');
const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8').replaceAll('\r\n', '\n');

const RULES_FILE = 'OSCAR_Deploy/prometheus/alerts/oscar-alerts.yml';
const UNIT_TESTS = 'OSCAR_Deploy/prometheus/tests/alert-chain.test.yml';
const GROUP = 'oscar.alert-chain';
const HEARTBEAT = 'OscarAlertingHeartbeat';

const ruleFile = yaml.load(read(RULES_FILE));
const simulatorRules = yaml.load(read('OSCAR_Deploy/prometheus/alerts/osdm-simulator-alerts.yml'));
const group = ruleFile.groups.find((g) => g.name === GROUP);
const rules = group ? group.rules : [];
const prometheus = yaml.load(read('OSCAR_Deploy/prometheus/prometheus.yml'));
const compose = yaml.load(read('OSCAR_Deploy/docker-compose.metrics.yml'));
const unitTests = yaml.load(read(UNIT_TESTS));
const adminGuide = read('Documentation/Server_Operations/OSCAR - Server Admin Guide.md');
const k3sGuide = read('Documentation/Server_Operations/OSCAR - k3s on one VPS.md');
const metricsPage = read('Documentation/Server_Operations/metrics-and-monitoring.md');
const script = read('OSCAR_Deploy/kubernetes/ci/alert-rules.sh');
const smoke = read('OSCAR_Deploy/kubernetes/ci/smoke.sh');

// What the group must hold: each alert, its severity, how long its condition
// lasts before it fires, and the figures it reads with the job that gives
// them. A name changed in a rule and not here, or here and not there, fails.
const ALERTS = {
  OscarAlertingHeartbeat: { severity: 'heartbeat', reads: [] },
  OscarAlertNotificationFailed: { severity: 'critical', reads: ['alertmanager_notifications_failed_total{job="alertmanager"}'] },
  OscarAlertmanagerConfigNotLoaded: { severity: 'warning', for: '5m', reads: ['alertmanager_config_last_reload_successful{job="alertmanager"}'] },
  OscarAlertsNotReachingAlertmanager: {
    severity: 'critical',
    for: '10m',
    reads: [
      'prometheus_notifications_errors_total{job="prometheus"}',
      'prometheus_notifications_dropped_total{job="prometheus"}',
      'prometheus_notifications_alertmanagers_discovered{job="prometheus"}',
    ],
  },
  OscarAlertRuleFailing: { severity: 'warning', for: '10m', reads: ['prometheus_rule_evaluation_failures_total{job="prometheus"}'] },
  OscarAlertmanagerDown: { severity: 'critical', for: '5m', reads: ['up{job="alertmanager"}'] },
  OscarLokiDown: { severity: 'warning', for: '5m', reads: ['up{job="loki"}'] },
  OscarAlloyDown: { severity: 'warning', for: '5m', reads: ['up{job="alloy"}'] },
};
const NAMES = Object.keys(ALERTS);
// The labels a figure carries beyond its target's, as the pinned versions
// give them (Alertmanager v0.35.1 notify/metrics.go, Prometheus v3.17.0
// notifier/): a rule sums over them before the figure meets a condition, so
// that one alert fires whatever the reason or the Alertmanager.
const SUMMED = {
  alertmanager_notifications_failed_total: { over: 'integration, reason', fn: 'increase' },
  prometheus_notifications_errors_total: { over: 'alertmanager', fn: 'rate' },
  prometheus_notifications_dropped_total: { over: 'alertmanager', fn: 'rate' },
};
// The jobs the chain adds, and where each service says it listens.
const JOBS = { alertmanager: 9093, loki: 3100, alloy: 12345 };

const ruleOf = (name) => rules.find((r) => r.alert === name);
const oneLine = (text) => String(text).split(/\s+/).filter(Boolean).join(' ');
// Every `figure{job="…"}` a PromQL expression reads.
const readsOf = (expr) => [...String(expr).matchAll(/\b([a-zA-Z_:][a-zA-Z0-9_:]*)\{([^}]*)\}/g)].map((m) => `${m[1]}{${m[2]}}`);
const seconds = (duration) => {
  const m = /^(\d+)([smhd])$/.exec(String(duration));
  if (!m) throw new Error(`not a duration this test reads: ${duration}`);
  return Number(m[1]) * { s: 1, m: 60, h: 3600, d: 86400 }[m[2]];
};
const section = (text, heading) => {
  const start = text.indexOf(heading);
  if (start === -1) return '';
  const next = text.slice(start + heading.length).search(/\n#{2,3} /);
  return text.slice(start, next === -1 ? text.length : start + heading.length + next);
};

// A server_config row, as alertmanagerConfig.test.js sets one.
function setConfig(key, value) {
  run(
    `INSERT INTO server_config (key, value, updated_at, updated_by)
     VALUES (?, ?, datetime('now'), 'test')
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    [key, String(value)]
  );
}
function rendered() {
  setConfig('SMTP_HOST', 'smtp.example.org');
  setConfig('SMTP_PORT', '587');
  setConfig('SMTP_USER', 'user@example.org');
  setConfig('SMTP_PASS', 'a-password');
  setConfig('SMTP_FROM', 'OSCAR Alerts <noreply@example.org>');
  setConfig('SMTP_SECURE', 'false');
  setConfig('ALERT_RECIPIENTS', 'admin1@example.org, admin2@example.org');
  setConfig('ALERT_REPEAT_CRITICAL', '1h');
  setConfig('ALERT_REPEAT_WARNING', '4h');
  return yaml.load(am.renderConfig());
}

// Alertmanager's routing, as far as these files use it: the first route whose
// matchers all hold takes the alert (no route here says `continue`), else the
// root; a regular expression matches the whole value.
function holds(matcher, labels) {
  const m = /^([A-Za-z_]\w*)\s*(=~|!~|!=|=)\s*"(.*)"$/.exec(matcher.trim());
  if (!m) throw new Error(`a matcher this test cannot read: ${matcher}`);
  const value = labels[m[1]] ?? '';
  if (m[2] === '=') return value === m[3];
  if (m[2] === '!=') return value !== m[3];
  const whole = new RegExp(`^(?:${m[3]})$`).test(value);
  return m[2] === '=~' ? whole : !whole;
}
function routeOf(config, labels) {
  const root = config.route;
  for (const route of root.routes || []) {
    if (route.continue) throw new Error('a route that says continue: this test does not follow it');
    if (route.routes) throw new Error('a route under a route: this test does not follow it');
    if ((route.matchers || []).every((matcher) => holds(matcher, labels))) {
      return {
        receiver: route.receiver || root.receiver,
        repeat: route.repeat_interval || root.repeat_interval,
        active: route.active_time_intervals || [],
        muted: route.mute_time_intervals || [],
      };
    }
  }
  return { receiver: root.receiver, repeat: root.repeat_interval, active: root.active_time_intervals || [], muted: root.mute_time_intervals || [] };
}
const WEEKLY_ROUTE = { receiver: 'oscar-admins', repeat: '2h', active: ['oscar-weekly-test'], muted: [] };
const WEEKLY_WINDOW = [{
  name: 'oscar-weekly-test',
  time_intervals: [{ weekdays: ['monday'], times: [{ start_time: '08:00', end_time: '09:00' }] }],
}];

describe('the rules (oscar-alerts.yml, group oscar.alert-chain)', () => {
  test('the group holds the eight alerts, each with its severity and its delay', () => {
    expect(group).toBeDefined();
    expect(rules.map((r) => r.alert)).toEqual(NAMES);
    for (const name of NAMES) {
      const rule = ruleOf(name);
      expect([name, rule.labels]).toEqual([name, { severity: ALERTS[name].severity }]);
      expect([name, rule.for]).toEqual([name, ALERTS[name].for]);
    }
  });

  test('each alert reads the figures named for it, under the job that gives them', () => {
    for (const name of NAMES) {
      expect([name, readsOf(ruleOf(name).expr)]).toEqual([name, ALERTS[name].reads]);
    }
    // An alert for each thing the chain can do wrong.
    const all = NAMES.flatMap((name) => ALERTS[name].reads);
    expect(all).toEqual(expect.arrayContaining([
      'alertmanager_notifications_failed_total{job="alertmanager"}',
      'alertmanager_config_last_reload_successful{job="alertmanager"}',
      'prometheus_notifications_errors_total{job="prometheus"}',
      'prometheus_notifications_dropped_total{job="prometheus"}',
      'prometheus_notifications_alertmanagers_discovered{job="prometheus"}',
      'prometheus_rule_evaluation_failures_total{job="prometheus"}',
      'up{job="alertmanager"}', 'up{job="loki"}', 'up{job="alloy"}',
    ]));
  });

  test('every job a rule names is one Prometheus reads', () => {
    const jobs = prometheus.scrape_configs.map((s) => s.job_name);
    for (const name of NAMES) {
      for (const reading of ALERTS[name].reads) {
        const job = /\{job="([^"]+)"\}$/.exec(reading)[1];
        expect([name, reading, jobs.includes(job)]).toEqual([name, reading, true]);
      }
    }
  });

  test('a figure counted by reason or by Alertmanager is summed before it meets a condition', () => {
    for (const name of NAMES) {
      const expr = oneLine(ruleOf(name).expr);
      for (const reading of ALERTS[name].reads) {
        const figure = reading.slice(0, reading.indexOf('{'));
        const how = SUMMED[figure];
        if (!how) continue;
        const summed = `sum without (${how.over}) (${how.fn}(${reading}[`;
        expect([name, figure, expr.includes(summed)]).toEqual([name, figure, true]);
        // It is read nowhere else in the expression, so never unsummed.
        expect([name, figure, expr.split(figure).length - 1]).toEqual([name, figure, 1]);
      }
    }
    // The three ways Prometheus fails to hand alerts over make one alert:
    // `or` keeps one series per label set, whatever the figure's name.
    const handing = oneLine(ruleOf('OscarAlertsNotReachingAlertmanager').expr);
    expect(handing.split(' or ')).toHaveLength(3);
    expect(handing).not.toMatch(/\b(and|unless|on|ignoring|group_left|group_right)\b/);
    // A failing rule keeps the label that names its group.
    expect(oneLine(ruleOf('OscarAlertRuleFailing').expr)).not.toMatch(/\b(sum|max|count)\b/);
  });

  test('the weekly test alert always fires, under a severity that is its own', () => {
    const heartbeat = ruleOf(HEARTBEAT);
    expect(heartbeat.expr).toBe('vector(1)');
    expect(heartbeat.for).toBeUndefined();
    // "info" alerts are never mailed, and a warning or a critical is an incident.
    expect(['info', 'none', 'warning', 'critical']).not.toContain(heartbeat.labels.severity);
    const others = [...ruleFile.groups, ...simulatorRules.groups].flatMap((g) => g.rules).filter((r) => r.alert !== HEARTBEAT);
    expect(others.filter((r) => r.labels.severity === heartbeat.labels.severity)).toEqual([]);
    expect(others.filter((r) => oneLine(r.expr) === 'vector(1)')).toEqual([]);
    expect(am.WEEKLY_TEST.alerts).toContain(HEARTBEAT);
  });

  test('its words say that it is the weekly test, when it comes, and what a week without it means', () => {
    const { summary, description } = ruleOf(HEARTBEAT).annotations;
    expect(summary).toBe("Weekly test: OSCAR's alerting works");
    expect(description).toContain('weekly test');
    expect(description).toContain('not an incident');
    expect(description).toContain('Nothing to do');
    expect(description).toContain(`on Monday between ${am.WEEKLY_TEST.start} and ${am.WEEKLY_TEST.end} UTC`);
    expect(description).toContain('A Monday without this e-mail means that alerts may not reach you');
    expect(description).toContain('Server Admin Guide, section 14.8');
    expect(am.WEEKLY_TEST.weekday).toBe('monday');
  });

  test('every alert says what happened and where to read on, in words that hold no template', () => {
    const heading = adminGuide.split('\n').find((line) => line.startsWith('### 14.8 '));
    expect(heading).toBe('### 14.8 The alert chain and the weekly test e-mail (#1655)');
    // GitHub's anchor of that heading.
    const anchor = heading.slice(4).toLowerCase().replaceAll(/[^a-z0-9 -]/g, '').replaceAll(' ', '-');
    for (const name of NAMES) {
      const { annotations } = ruleOf(name);
      expect([name, Object.keys(annotations)]).toEqual([name, ['summary', 'description', 'runbook']]);
      expect([name, annotations.runbook]).toEqual([name, `Documentation/Server_Operations/OSCAR - Server Admin Guide.md#${anchor}`]);
      // promtool compares annotations whole: the unit tests give them word for word.
      for (const text of Object.values(annotations)) expect([name, text.includes('{{')]).toEqual([name, false]);
      expect([name, annotations.summary.length > 10, annotations.description.length > 60]).toEqual([name, true, true]);
    }
  });

  test('no alert has the name of another, in either rule file', () => {
    const names = [...ruleFile.groups, ...simulatorRules.groups].flatMap((g) => g.rules).map((r) => r.alert).filter(Boolean);
    expect(names.filter((name, i) => names.indexOf(name) !== i)).toEqual([]);
    expect(ruleFile.groups.filter((g) => g.name === GROUP)).toHaveLength(1);
  });
});

describe('the jobs Prometheus reads (prometheus.yml)', () => {
  const jobOf = (name) => prometheus.scrape_configs.find((s) => s.job_name === name);
  const networksOf = (service) => {
    const networks = compose.services[service].networks;
    return Array.isArray(networks) ? networks : Object.keys(networks || { default: null });
  };

  test('Alertmanager, Loki and Alloy each have a job, read at /metrics under their service name', () => {
    for (const [job, port] of Object.entries(JOBS)) {
      const scrape = jobOf(job);
      expect([job, scrape === undefined]).toEqual([job, false]);
      expect([job, scrape.static_configs]).toEqual([job, [{ targets: [`${job}:${port}`], labels: { service: job } }]]);
      // Prometheus's own defaults: http, /metrics.
      expect([job, scrape.metrics_path ?? '/metrics', scrape.scheme ?? 'http']).toEqual([job, '/metrics', 'http']);
    }
    // The rules read Prometheus's own figures under the job it already had.
    expect(jobOf('prometheus').static_configs[0].targets).toEqual(['localhost:9090']);
    // The jobs of before are as they were.
    expect(prometheus.scrape_configs.map((s) => s.job_name)).toEqual(['oscar-server', 'osdm-simulator', 'prometheus', 'alertmanager', 'loki', 'alloy']);
  });

  test('each job names a service of the compose file, on a network Prometheus is on', () => {
    const own = networksOf('prometheus');
    for (const job of Object.keys(JOBS)) {
      expect([job, Object.keys(compose.services).includes(job)]).toEqual([job, true]);
      expect([job, networksOf(job).some((network) => own.includes(network))]).toEqual([job, true]);
    }
  });

  test('each port is the one the service itself listens on', () => {
    // Alertmanager: where the server asks it to reload, and where Prometheus sends its alerts.
    expect(compose.services.oscar.environment.ALERTMANAGER_RELOAD_URL).toBe(`http://alertmanager:${JOBS.alertmanager}/-/reload`);
    expect(prometheus.alerting.alertmanagers[0].static_configs[0].targets).toEqual([`alertmanager:${JOBS.alertmanager}`]);
    expect(compose.services.alertmanager.command.filter((arg) => arg.startsWith('--web.listen-address'))).toEqual([]);
    // Loki: its own configuration file. Alloy (#1698): the address its
    // command listens on, for the containers of its network, and Loki's
    // address in its own file.
    const loki = yaml.load(read('OSCAR_Deploy/loki/loki-config.yaml'));
    expect(loki.server.http_listen_port).toBe(JOBS.loki);
    expect(compose.services.alloy.command.filter((arg) => arg.startsWith('--server.http.listen-addr')))
      .toEqual([`--server.http.listen-addr=0.0.0.0:${JOBS.alloy}`]);
    expect(compose.services.alloy.ports).toBeUndefined();
    expect(read('OSCAR_Deploy/alloy/config.alloy')).toContain(`url = "http://loki:${JOBS.loki}/loki/api/v1/push"`);
    // Loki answers /metrics to anyone on its network.
    expect(loki.auth_enabled).toBe(false);
  });

  test('Prometheus reads the rule files and its configuration where the compose file puts them', () => {
    expect(prometheus.rule_files).toEqual(['/etc/prometheus/alerts/*.yml']);
    expect(compose.services.prometheus.volumes).toEqual(expect.arrayContaining([
      './prometheus/prometheus.yml:/etc/prometheus/prometheus.yml:ro',
      './prometheus/alerts:/etc/prometheus/alerts:ro',
    ]));
    expect(compose.services.prometheus.command).toContain('--config.file=/etc/prometheus/prometheus.yml');
    // The unit tests are not rule files: they stand beside the rules' folder, not in it.
    expect(fs.readdirSync(path.join(REPO_ROOT, 'OSCAR_Deploy/prometheus/alerts')).filter((f) => !f.endsWith('-alerts.yml'))).toEqual([]);
  });
});

describe('the weekly test e-mail (the configuration the server writes for Alertmanager)', () => {
  let config;
  beforeAll(() => { config = rendered(); });

  test('one time interval: Monday, 08:00 to 09:00, in UTC', () => {
    expect(config.time_intervals).toEqual(WEEKLY_WINDOW);
    const window = config.time_intervals[0].time_intervals[0];
    // No location: Alertmanager reads the times in UTC.
    expect(Object.keys(window)).toEqual(['weekdays', 'times']);
    expect(am.WEEKLY_TEST).toMatchObject({ interval: 'oscar-weekly-test', weekday: 'monday', start: '08:00', end: '09:00' });
  });

  test('the weekly test alert, and the chart\'s Watchdog, go to the administrators inside that interval only', () => {
    expect(routeOf(config, { alertname: HEARTBEAT, severity: ruleOf(HEARTBEAT).labels.severity })).toEqual(WEEKLY_ROUTE);
    expect(routeOf(config, { alertname: 'Watchdog', severity: 'none' })).toEqual(WEEKLY_ROUTE);
    // Whatever severity it carries, an "info" one too.
    expect(routeOf(config, { alertname: 'Watchdog', severity: 'info' })).toEqual(WEEKLY_ROUTE);
    // The interval the route names is one the file defines.
    const defined = config.time_intervals.map((interval) => interval.name);
    for (const route of config.route.routes) {
      for (const name of route.active_time_intervals || []) expect(defined).toContain(name);
    }
    // The receiver is the one with the recipients.
    const admins = config.receivers.find((r) => r.name === WEEKLY_ROUTE.receiver);
    expect(admins.email_configs[0].to).toBe('admin1@example.org, admin2@example.org');
    // Only these two names: a longer name is another alert.
    expect(routeOf(config, { alertname: `${HEARTBEAT}Late`, severity: 'heartbeat' }).active).toEqual([]);
    expect(routeOf(config, { alertname: 'KubeWatchdog', severity: 'warning' }).active).toEqual([]);
  });

  test('once a week: the alert is mailed again only after longer than the interval lasts', () => {
    const window = config.time_intervals[0].time_intervals[0].times[0];
    const minutes = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));
    const open = (minutes(window.end_time) - minutes(window.start_time)) * 60;
    expect(open).toBe(3600);
    expect(seconds(WEEKLY_ROUTE.repeat)).toBeGreaterThan(open);
    expect(seconds(am.WEEKLY_TEST.repeat)).toBe(seconds(WEEKLY_ROUTE.repeat));
    // By the next Monday it is due again: Alertmanager forgets what it sent
    // after 120 h (--data.retention, which the compose file leaves as it is).
    expect(seconds(WEEKLY_ROUTE.repeat)).toBeLessThan(120 * 3600);
    expect(compose.services.alertmanager.command.filter((arg) => arg.startsWith('--data.retention'))).toEqual([]);
    // The group is flushed more often than the interval lasts, so one flush falls inside it.
    expect(seconds(config.route.group_interval)).toBeLessThan(open);
    // One day a week.
    expect(config.time_intervals[0].time_intervals).toHaveLength(1);
    expect(config.time_intervals[0].time_intervals[0].weekdays).toHaveLength(1);
  });

  test('InfoInhibitor and "info" alerts are still mailed to nobody', () => {
    const nobody = { receiver: 'null', repeat: config.route.repeat_interval, active: [], muted: [] };
    expect(routeOf(config, { alertname: 'InfoInhibitor', severity: 'none' })).toEqual(nobody);
    expect(routeOf(config, { alertname: 'InfoInhibitor', severity: 'info' })).toEqual(nobody);
    expect(routeOf(config, { alertname: 'KubeQuotaAlmostFull', severity: 'info' })).toEqual(nobody);
    expect(config.receivers.find((r) => r.name === 'null')).toEqual({ name: 'null' });
  });

  // #1818: a session opened over SSH is told once, by a route and a receiver of its own.
  test('a session opened over SSH has its own route, at any hour, and is mailed once; the alert on its reading is mailed like any alert', () => {
    const session = [...ruleFile.groups].flatMap((g) => g.rules).find((r) => r.alert === am.SSH_SESSION.alert);
    expect(session.labels).toEqual({ severity: 'notice' });
    const labels = { alertname: session.alert, ...session.labels, account: 'ubuntu', from: '192.0.2.7', opened: '2027-01-01T10:00:00Z' };
    expect(routeOf(config, labels)).toEqual({ receiver: 'oscar-admins-sessions', repeat: '48h', active: [], muted: [] });
    // Whatever severity it carries: its name alone decides.
    for (const severity of ['info', 'critical', 'warning', 'none']) {
      expect([severity, routeOf(config, { ...labels, severity }).receiver]).toEqual([severity, 'oscar-admins-sessions']);
    }
    // Its name alone: a longer name is another alert.
    expect(routeOf(config, { alertname: 'OscarHostSshSessionsNotRead', severity: 'warning' })).toEqual({ receiver: 'oscar-admins', repeat: '4h', active: [], muted: [] });
    expect(routeOf(config, { alertname: `${session.alert}Twice`, severity: 'notice' }).receiver).toBe('oscar-admins');
    // One group a session: every label the route groups by is one the rule's series carries, and together they name one session.
    const route = config.route.routes.find((r) => r.receiver === 'oscar-admins-sessions');
    const metrics = require('../../src/utils/metrics');
    for (const label of route.group_by.filter((l) => l !== 'alertname')) expect(metrics.HOST_SESSION_LABELS).toContain(label);
    expect(route.group_by).toEqual(expect.arrayContaining(['account', 'from', 'opened']));
    // The receiver sends to the same recipients, and nothing when the alert ends.
    const receiver = config.receivers.find((r) => r.name === 'oscar-admins-sessions');
    expect(receiver.email_configs).toHaveLength(1);
    expect(receiver.email_configs[0]).toMatchObject({ to: 'admin1@example.org, admin2@example.org', send_resolved: false });
    // No inhibition names it: no other alert holds its e-mail back.
    for (const rule of config.inhibit_rules) expect(JSON.stringify(rule)).not.toContain('notice');
    // Mailed again only after longer than the alert lasts, and within what Alertmanager remembers (120 h).
    const lasts = require('../../src/utils/hostSessions').TOLD_FOR_S + 15 * 60;
    expect(seconds(route.repeat_interval)).toBeGreaterThan(lasts);
    expect(seconds(route.repeat_interval)).toBeLessThan(120 * 3600);
    expect(session.expr).toContain('[15m]');
    expect(session.for).toBeUndefined();
  });

  test('every other alert goes where it went, at any hour: critical each hour, the others every four', () => {
    const everyRule = [...ruleFile.groups, ...simulatorRules.groups].flatMap((g) => g.rules).filter((r) => r.alert && r.alert !== HEARTBEAT && r.alert !== am.SSH_SESSION.alert);
    expect(everyRule.length).toBeGreaterThan(20);
    for (const rule of everyRule) {
      const route = routeOf(config, { alertname: rule.alert, ...rule.labels });
      const repeat = rule.labels.severity === 'critical' ? '1h' : '4h';
      expect([rule.alert, route]).toEqual([rule.alert, { receiver: 'oscar-admins', repeat, active: [], muted: [] }]);
    }
    // The alerts of the chain are among them: mailed like any alert.
    for (const name of NAMES.filter((n) => n !== HEARTBEAT)) {
      expect(['critical', 'warning']).toContain(ALERTS[name].severity);
    }
    // The test alert of the guide (14.4) too.
    expect(routeOf(config, { alertname: 'OscarTestAlert', severity: 'critical' })).toEqual({ receiver: 'oscar-admins', repeat: '1h', active: [], muted: [] });
  });

  test('the e-mail\'s subject names the alert, as the guides quote it', () => {
    expect(config.route.group_by).toContain('alertname');
    const admins = config.receivers.find((r) => r.name === 'oscar-admins');
    expect(admins.email_configs[0].headers.Subject).toBe('[OSCAR {{ .Status | toUpper }}] {{ .GroupLabels.alertname }}');
    expect(adminGuide).toContain(`\`[OSCAR FIRING] ${HEARTBEAT}\``);
    expect(k3sGuide).toContain('`[OSCAR FIRING] Watchdog`');
  });

  test('the two example files hold the same route and the same interval', () => {
    const cluster = yaml.load(read('OSCAR_Deploy/kubernetes/monitoring/alertmanager.yaml.example'));
    const vps = yaml.load(read('OSCAR_Deploy/alertmanager/alertmanager.yml.example'));
    const weekly = config.route.routes.find((route) => route.active_time_intervals);
    for (const [name, example] of Object.entries({ cluster, vps })) {
      expect([name, example.time_intervals]).toEqual([name, WEEKLY_WINDOW]);
      expect([name, example.route.routes.filter((route) => route.active_time_intervals)]).toEqual([name, [weekly]]);
      expect([name, routeOf(example, { alertname: HEARTBEAT, severity: 'heartbeat' })]).toEqual([name, WEEKLY_ROUTE]);
      expect([name, routeOf(example, { alertname: 'Watchdog', severity: 'none' })]).toEqual([name, WEEKLY_ROUTE]);
      expect([name, routeOf(example, { alertname: 'OscarServerDown', severity: 'critical' }).active]).toEqual([name, []]);
      expect([name, routeOf(example, { alertname: 'OscarLokiDown', severity: 'warning' })]).toEqual([name, { receiver: 'oscar-admins', repeat: '4h', active: [], muted: [] }]);
    }
    // The cluster's example is the file the server writes, route for route.
    expect(cluster.route.routes).toEqual(config.route.routes);
    expect(routeOf(cluster, { alertname: 'InfoInhibitor', severity: 'none' }).receiver).toBe('null');
  });

  test('the file that sends nothing has no weekly e-mail either', () => {
    const silent = yaml.load(am.silentConfig());
    expect(silent.time_intervals).toBeUndefined();
    expect(routeOf(silent, { alertname: HEARTBEAT, severity: 'heartbeat' }).receiver).toBe('null');
  });
});

describe('the rules\' unit tests for Prometheus\'s own tool (prometheus/tests)', () => {
  const cases = unitTests.tests.flatMap((t) => t.alert_rule_test.map((c) => ({ ...c, test: t.name })));
  const firing = (name) => cases.filter((c) => c.alertname === name && c.exp_alerts.length > 0);
  const silent = (name) => cases.filter((c) => c.alertname === name && c.exp_alerts.length === 0);

  test('they try the rule file itself', () => {
    expect(unitTests.rule_files).toEqual(['../alerts/oscar-alerts.yml']);
    const named = path.resolve(path.dirname(path.join(REPO_ROOT, UNIT_TESTS)), unitTests.rule_files[0]);
    expect(named).toBe(path.join(REPO_ROOT, RULES_FILE));
    expect(Object.keys(unitTests).sort()).toEqual(['evaluation_interval', 'rule_files', 'tests']);
    expect(fs.readdirSync(path.join(REPO_ROOT, 'OSCAR_Deploy/prometheus/tests'))).toEqual(['alert-chain.test.yml', 'audit-trail.test.yml', 'collection-check.test.yml', 'host-check.test.yml', 'host-sessions.test.yml', 'run-destinations.test.yml', 'run-failure-rate.test.yml', 'runner-memory.test.yml', 'simulator-journal.test.yml']);
  });

  test('every alert has a case in which it fires, with the rule\'s own labels and words', () => {
    for (const name of NAMES) {
      const rule = ruleOf(name);
      expect([name, firing(name).length > 0]).toEqual([name, true]);
      for (const found of firing(name)) {
        expect([name, found.test, found.exp_alerts.length]).toEqual([name, found.test, 1]);
        const [alert] = found.exp_alerts;
        expect([name, found.test, alert.exp_annotations]).toEqual([name, found.test, rule.annotations]);
        expect([name, found.test, alert.exp_labels.severity]).toEqual([name, found.test, rule.labels.severity]);
        // promtool adds the alert's name itself.
        expect([name, Object.keys(alert.exp_labels).includes('alertname')]).toEqual([name, false]);
      }
    }
  });

  test('every alert but the weekly test has a case in which it does not fire', () => {
    for (const name of NAMES.filter((n) => n !== HEARTBEAT)) {
      expect([name, silent(name).length > 0]).toEqual([name, true]);
    }
    // The weekly test alert always fires: at the start and half an hour on.
    expect(silent(HEARTBEAT)).toEqual([]);
    expect(firing(HEARTBEAT).map((c) => c.eval_time)).toEqual(['1m', '30m']);
    // A chain that works sets off nothing else.
    const healthy = unitTests.tests[0];
    expect(healthy.alert_rule_test.filter((c) => c.exp_alerts.length === 0).map((c) => c.alertname)).toEqual(NAMES.filter((n) => n !== HEARTBEAT));
  });

  test('no case names an alert the group does not have', () => {
    expect([...new Set(cases.map((c) => c.alertname))].sort()).toEqual([...NAMES].sort());
  });

  test('an alert fires only after its delay, and not before', () => {
    const at = (text) => seconds(text);
    for (const name of NAMES.filter((n) => ALERTS[n].for)) {
      // Some case holds the alert silent at a moment, then firing within a few minutes of it.
      const pairs = unitTests.tests.flatMap((t) => {
        const own = t.alert_rule_test.filter((c) => c.alertname === name);
        const quiet = own.filter((c) => c.exp_alerts.length === 0).map((c) => at(c.eval_time));
        const loud = own.filter((c) => c.exp_alerts.length > 0).map((c) => at(c.eval_time));
        return quiet.flatMap((q) => loud.filter((l) => l > q && l - q <= 180).map((l) => [q, l]));
      });
      expect([name, pairs.length > 0]).toEqual([name, true]);
    }
  });

  test('the series are those Prometheus stores on a Docker host: the figures the rules read, under their jobs', () => {
    const targets = Object.fromEntries(prometheus.scrape_configs.map((s) => [s.job_name, s.static_configs[0]]));
    const figures = new Set(NAMES.flatMap((name) => ALERTS[name].reads).map((reading) => reading.slice(0, reading.indexOf('{'))));
    const series = unitTests.tests.flatMap((t) => t.input_series.map((s) => s.series));
    expect(series.length).toBeGreaterThan(20);
    for (const text of series) {
      const m = /^([a-z_]+)\{(.*)\}$/.exec(text);
      expect([text, m === null]).toEqual([text, false]);
      expect([text, figures.has(m[1])]).toEqual([text, true]);
      const labels = Object.fromEntries([...m[2].matchAll(/(\w+)="([^"]*)"/g)].map((l) => [l[1], l[2]]));
      const target = targets[labels.job];
      expect([text, target === undefined]).toEqual([text, false]);
      expect([text, labels.instance, labels.service]).toEqual([text, target.targets[0], target.labels.service]);
    }
    // Every figure a rule reads is given to it in some case.
    for (const figure of figures) expect([figure, series.some((s) => s.startsWith(`${figure}{`))]).toEqual([figure, true]);
    for (const [figure, how] of Object.entries(SUMMED)) {
      for (const label of how.over.split(', ')) {
        expect([figure, label, series.some((s) => s.startsWith(`${figure}{`) && s.includes(`${label}="`))]).toEqual([figure, label, true]);
      }
    }
  });
});

describe('on the tools themselves, in CI (ci/alert-rules.sh)', () => {
  // Every part is in the text, each after the one before.
  function expectInOrder(text, parts) {
    let from = 0;
    for (const part of parts) {
      const found = text.indexOf(part, from);
      expect([part, found > -1]).toEqual([part, true]);
      from = found + part.length;
    }
  }

  test('promtool checks the configuration and the rules, and runs their unit tests', () => {
    expectInOrder(script, [
      'docker run --rm --entrypoint /bin/promtool',
      '-v "$deploy/prometheus/prometheus.yml:/etc/prometheus/prometheus.yml:ro"',
      '-v "$deploy/prometheus/alerts:/etc/prometheus/alerts:ro"',
      '-v "$deploy/prometheus/tests:/etc/prometheus/tests:ro"',
      'promtool check config /etc/prometheus/prometheus.yml || fail',
      'for f in "$deploy"/prometheus/alerts/*.yml',
      'promtool check rules "${rule_files[@]}" || fail',
      'for f in "$deploy"/prometheus/tests/*.test.yml',
      'promtool test rules "${unit_tests[@]}"',
      'fail "the rules do not pass their unit tests"',
    ]);
    // The unit tests' file has the name the script looks for.
    expect(path.basename(UNIT_TESTS)).toMatch(/\.test\.yml$/);
  });

  test('amtool checks the configuration the server renders, with a mail server and a recipient set', () => {
    const RENDER = "console.log = console.error; process.stdout.write(require('/app/src/utils/alertmanagerConfig').renderConfig())";
    expectInOrder(script, [
      '-e ENCRYPTION_KEY -e SMTP_HOST=smtp.example.invalid -e SMTP_FROM=oscar@example.invalid',
      '-e ALERT_RECIPIENTS=alerts@example.invalid "$OSCAR_SERVER_IMAGE" --no-warnings -e',
      RENDER,
      'docker run --rm --entrypoint /bin/amtool',
      'amtool check-config /etc/alertmanager/alertmanager.yml || fail',
    ]);
    // It is the line the k3s guide gives to make a cluster's Secret, and the one Server Config shows.
    expect(k3sGuide).toContain(RENDER);
    expect(am.KUBERNETES_COMMANDS).toContain(RENDER);
  });

  // The connection to the mail server: both forms of the file are given to
  // the pinned Alertmanager's own tool, the second on a port Alertmanager
  // would not start TLS on by itself.
  test('amtool takes both forms of the file: STARTTLS required, and TLS from the first byte with SMTP_SECURE=true', () => {
    const STARTTLS = '^  smtp_require_tls: *true$';
    const TLS_FIRST = '^  smtp_force_implicit_tls: true$';
    const PORT = "^  smtp_smarthost: *'smtp.example.invalid:2465'$";
    expectInOrder(script, [
      'render() {',
      'docker run --rm --entrypoint node "$@" \\\n',
      'render "$work/alertmanager.yml"\n',
      `grep -q '${STARTTLS}' "$work/alertmanager.yml" || fail`,
      'if grep -q \'implicit_tls\' "$work/alertmanager.yml"; then fail',
      'amtool check-config /etc/alertmanager/alertmanager.yml || fail',
      'render "$work/alertmanager-tls.yml" -e SMTP_SECURE=true -e SMTP_PORT=2465\n',
      `grep -q "${PORT}" "$work/alertmanager-tls.yml" || fail`,
      `grep -q '${TLS_FIRST}' "$work/alertmanager-tls.yml" || fail`,
      `grep -q '${STARTTLS}' "$work/alertmanager-tls.yml" || fail`,
      'amtool_on "$work/alertmanager-tls.yml" check-config /etc/alertmanager/alertmanager.yml || fail',
      // The routes and the services of the steps after are those of the first file.
      'amtool config routes test --config.file=/etc/alertmanager/alertmanager.yml',
      'start alertmanager "$am_image" 9093 "$work/alertmanager.yml:$am_config:ro"',
    ]);
    expect(script).toContain('amtool() { amtool_on "$work/alertmanager.yml" "$@"; }');

    // The lines the script looks for are the lines the server writes from
    // the settings the script gives it.
    rendered();
    setConfig('SMTP_HOST', 'smtp.example.invalid');
    const lines = (text) => (pattern) => text.split('\n').filter((line) => new RegExp(pattern).test(line)).length;
    const first = lines(am.renderConfig());
    expect([first(STARTTLS), first('implicit_tls')]).toEqual([1, 0]);
    setConfig('SMTP_SECURE', 'true');
    setConfig('SMTP_PORT', '2465');
    const second = lines(am.renderConfig());
    expect([second(PORT), second(TLS_FIRST), second(STARTTLS)]).toEqual([1, 1, 1]);
    // 465 is the one port where Alertmanager starts TLS at the first byte
    // without being told: the script's is another.
    expect(script).not.toContain('SMTP_PORT=465');
  });

  test('amtool says where each alert goes: the weekly route for two names, nobody for two kinds, the administrators for the rest', () => {
    expect(script).toContain('amtool config routes test --config.file=/etc/alertmanager/alertmanager.yml --tree --verify.receivers="$want" "$@"');
    expect(script).toContain(`weekly='${am.WEEKLY_TEST.alerts.join('|')}'`);
    expectInOrder(script, [
      `goes_to oscar-admins "$weekly" alertname=${HEARTBEAT} severity=${ruleOf(HEARTBEAT).labels.severity}`,
      'goes_to oscar-admins "$weekly" alertname=Watchdog severity=none',
      'goes_to null \'alertname="InfoInhibitor"\' alertname=InfoInhibitor severity=none',
      'goes_to null \'severity="info"\' alertname=KubeQuotaAlmostFull severity=info',
      'goes_to oscar-admins \'severity="critical"\' alertname=OscarServerDown severity=critical',
      'goes_to oscar-admins \'default-route  receiver: oscar-admins\' alertname=OscarLokiDown severity=warning',
      // #1818
      `goes_to ${am.SSH_SESSION.receiver} 'alertname="${am.SSH_SESSION.alert}"' alertname=${am.SSH_SESSION.alert} severity=notice account=ubuntu from=192.0.2.7`,
      'goes_to oscar-admins \'default-route  receiver: oscar-admins\' alertname=OscarHostSshSessionsNotRead severity=warning',
    ]);
  });

  test('the services are started as the compose file starts them, and every figure the rules read is looked for', () => {
    expectInOrder(script, [
      'docker compose \\\n  -f docker-compose.yml -f docker-compose.metrics.yml config --format json',
      'rm -f "$work/compose.json"',
      'start alertmanager "$am_image" 9093',
      'start loki "$loki_image" 3100 "${loki_mounts[@]}" -- "${loki_command[@]}"',
      'start alloy "$alloy_image" 12345 "${alloy_mounts[@]}" -- "${alloy_command[@]}"',
      'start prometheus "$prom_image" 9090 "${prom_mounts[@]}" -- "${prom_command[@]}"',
      'for job in prometheus alertmanager loki alloy; do',
      'within 120 found "up{job=\\"$job\\"} == 1" || fail',
      'for figure in "${figures[@]}"; do',
      'within 60 found "$figure" || fail',
    ]);
    // The list is the rules' own: every figure, under its job.
    const listed = script.slice(script.indexOf('figures=(\n') + 'figures=(\n'.length);
    const inScript = listed.slice(0, listed.indexOf('\n)\n')).split('\n').map((line) => line.trim().replaceAll("'", ''));
    expect([...inScript].sort()).toEqual([...new Set(NAMES.flatMap((name) => ALERTS[name].reads))].sort());
    // And the labels the rules sum over.
    for (const [figure, how] of Object.entries(SUMMED)) {
      const job = figure.startsWith('alertmanager_') ? 'alertmanager' : 'prometheus';
      expect(script).toContain(`labelled '${figure}{job="${job}"}' ${how.over.replaceAll(', ', ' ')} \\`);
    }
    expect(script).toContain('labelled \'prometheus_rule_evaluation_failures_total{job="prometheus"}\' rule_group \\');
    // The ports are those of the jobs.
    const image = { alertmanager: '"$am_image"', loki: '"$loki_image"', alloy: '"$alloy_image"' };
    for (const [job, port] of Object.entries(JOBS)) expect(script).toContain(`start ${job} ${image[job]} ${port} `);
  });

  test('the images are the compose file\'s, never written in the script', () => {
    for (const service of ['prometheus', 'alertmanager', 'loki', 'alloy']) {
      expect(script).toContain(`pick '.services.${service}.image'`);
      const image = compose.services[service].image;
      expect([service, /@sha256:[0-9a-f]{64}$/.test(image)]).toEqual([service, true]);
      expect([service, script.includes(image.split(':')[0])]).toEqual([service, false]);
    }
    expect(script).not.toMatch(/sha256:[0-9a-f]{12}/);
  });

  test('the rules are evaluated by Prometheus, and the weekly test alert reaches Alertmanager and keeps to its interval', () => {
    expectInOrder(script, [
      'select(.name == "oscar.alert-chain") | .rules[].health] | length > 0 and all(. == "ok")',
      "grep -q 'oscar-weekly-test' \"$work/loaded.yml\" && grep -q 'active_time_intervals' \"$work/loaded.yml\"",
      `.labels.alertname == "${HEARTBEAT}" and .labels.severity == "heartbeat" and ([.receivers[].name] == ["oscar-admins"])`,
      'alertmanager_notifications_suppressed_total{reason="active_time_interval"}',
      'in_window() { [ "$(date -u +%u)" = 1 ] && [ "$(date -u +%H)" = 08 ]; }',
      'fail "outside the weekly window, Alertmanager did not hold the weekly test alert"',
      'fail "inside the weekly window, Alertmanager did not try to send the weekly test alert"',
    ]);
    // Monday is day 1 of `date +%u`, and the interval is the hour that starts at 08:00.
    expect([am.WEEKLY_TEST.weekday, am.WEEKLY_TEST.start, am.WEEKLY_TEST.end]).toEqual(['monday', '08:00', '09:00']);
  });

  // The alert e-mail itself (step 4): the server's mailer and Alertmanager's
  // own program, the same mail settings, the same stand-in mail server.
  // What the script it runs holds them to is in alert-mail.test.js.
  test('Alertmanager\'s own program, of the image the compose file pins, sends beside the server\'s mailer in a container without network', () => {
    const step4 = script.slice(script.indexOf('step "4. the alert e-mail'));
    expect(step4.length).toBeGreaterThan(500);
    expectInOrder(step4, [
      // The program the image starts, read from the image: no path of it is written here.
      "am_program=$(docker inspect --format '{{index .Config.Entrypoint 0}}' \"$am_image\")",
      'fail "the Alertmanager image names no program it starts"',
      'docker create --name "$prefix-program" "$am_image"',
      'docker cp "$prefix-program:$am_program" "$work/alertmanager"',
      'docker rm -f -v "$prefix-program"',
      'docker run --rm --network none --sysctl net.ipv4.ip_unprivileged_port_start=0 --entrypoint node',
      '-v "$work/alertmanager:/check/alertmanager:ro"',
      '-v "$root/OSCAR_Deploy/kubernetes/ci/alert-mail.js:/check/alert-mail.js:ro"',
      '-v "$root/Oscar_Server/tests/helpers:/check/helpers:ro"',
      '"$OSCAR_SERVER_IMAGE" --no-warnings /check/alert-mail.js --alertmanager /check/alertmanager --server /app --helpers /check/helpers',
      '|| fail "with the same mail settings, the server\'s mailer and Alertmanager do not do the same, or one of them sent without encryption"',
    ]);
    // The image is the one the services of step 3 were started from.
    expectInOrder(script, ["am_ref=$(pick '.services.alertmanager.image')", 'am_image=$(image_of "$am_ref")', 'start alertmanager "$am_image" 9093', 'step "4. the alert e-mail']);
    // Nothing of the container that runs the check is published or joined to a network of the job.
    const run = step4.slice(step4.indexOf('docker run --rm --network none'), step4.indexOf('|| fail "with the same mail settings'));
    expect(run).not.toMatch(/ -p |--publish|--network (?!none)|--net[= ]|--add-host|--privileged|--user/);
    // The three files the container is given exist, and it is given nothing else.
    expect(run.match(/ -v /g)).toHaveLength(3);
    for (const given of ['OSCAR_Deploy/kubernetes/ci/alert-mail.js', 'Oscar_Server/tests/helpers/smtp-stand-in.js', 'Oscar_Server/tests/helpers/self-signed.js']) {
      expect([given, fs.existsSync(path.join(REPO_ROOT, given))]).toEqual([given, true]);
    }
    // The script is the last thing the step does but its own line of result.
    expect(step4.trimEnd().split('\n').at(-1)).toMatch(/^echo "OK: the mailer and Alertmanager send on an encrypted connection or send nothing/);
  });

  test('it removes what it made, and stops at the first thing that fails', () => {
    expect(script).toContain('set -euo pipefail');
    expect(script).toContain(': "${OSCAR_SERVER_IMAGE:?}"');
    expect(script).toContain("trap 'remove_all; rm -rf \"$work\"' EXIT");
    expect(script).toContain('docker rm -f -v "$prefix-$s"');
    expect(script).toContain('docker rm -f -v "$prefix-program" > /dev/null 2>&1 || true');
    expect(script).toContain('docker network rm "$net"');
  });

  test('smoke.sh starts it on a Docker host only, with the image of the server it has just driven', () => {
    const call = smoke.slice(smoke.indexOf('# #1655, on a Docker host only'));
    expect(smoke).toContain('# #1655, on a Docker host only');
    expect(call).toContain('if [ -n "${OSCAR_CONTAINER:-}" ]; then');
    expect(call).toContain('OSCAR_SERVER_IMAGE=$(docker inspect "$OSCAR_CONTAINER" --format \'{{.Config.Image}}\')');
    expect(call).toContain('bash "$(dirname "$0")/alert-rules.sh"');
  });

  test('a step of ci-kubernetes.yml runs smoke.sh on the VPS\'s compose file, and the rules are among what starts the workflow', () => {
    const workflow = read('.github/workflows/ci-kubernetes.yml');
    const step = workflow.slice(workflow.indexOf('- name: The VPS\'s compose file, read-only, runs a scenario (#1446)'));
    const stepRun = step.slice(0, step.indexOf('\n      - name: ', 10));
    expect(stepRun).toMatch(/OSCAR_CONTAINER=oscar [^\n]*kubernetes\/ci\/smoke\.sh/);
    for (const watched of ["'OSCAR_Deploy/prometheus/alerts/**'", "'OSCAR_Deploy/docker-compose*.yml'", "'OSCAR_Deploy/kubernetes/**'"]) {
      expect([watched, workflow.includes(`- ${watched}`)]).toEqual([watched, true]);
    }
    // Step 4 reads the server's own files: a change of one of them starts the
    // workflow, for a pull request and for main alike.
    const SENDS = [
      'Oscar_Server/src/utils/alertmanagerConfig.js', 'Oscar_Server/src/utils/mailer.js', 'Oscar_Server/src/utils/mailSettings.js',
      'Oscar_Server/tests/helpers/smtp-stand-in.js', 'Oscar_Server/tests/helpers/self-signed.js',
    ];
    const started = yaml.load(workflow).on;
    for (const file of SENDS) {
      expect([file, fs.existsSync(path.join(REPO_ROOT, file))]).toEqual([file, true]);
      expect([file, started.pull_request.paths.includes(file), started.push.paths.includes(file)]).toEqual([file, true, true]);
    }
    expect(started.push.paths).toEqual(started.pull_request.paths);
  });
});

describe('the guides', () => {
  const rulesTable = section(adminGuide, '### 14.2 ');
  const chain = section(adminGuide, '### 14.8 ');

  test('the Server Admin Guide\'s table of alert rules names every alert of the chain, with its severity', () => {
    for (const name of NAMES) {
      expect([name, rulesTable.includes(`| \`${name}\` | ${ALERTS[name].severity} |`)]).toEqual([name, true]);
    }
    // And every other alert of the file's first group is still there.
    for (const name of ['OscarServerDown', 'OscarRestartLoop', 'OscarQueueStuck', 'OscarSmtpDegraded']) expect(rulesTable).toContain(`| \`${name}\` |`);
  });

  test('its section on the chain says what each alert means and what to do', () => {
    expect(chain).not.toBe('');
    for (const name of NAMES.filter((n) => n !== HEARTBEAT)) {
      const row = chain.split('\n').find((line) => line.startsWith(`| \`${name}\` (${ALERTS[name].severity}) |`));
      expect([name, row === undefined]).toEqual([name, false]);
      // Alert, what it means, what to do.
      const cells = row.split(' | ');
      expect([name, cells.length, cells.every((cell) => cell.length > 20)]).toEqual([name, 3, true]);
    }
    expect(chain).toContain('| Alert | What it means | What to do |');
    expect(chain).toContain('**These alerts travel by the chain they watch.**');
    for (const job of Object.keys(JOBS)) expect(chain).toContain(`\`${job}\``);
    expect(chain).toContain('`oscar.alert-chain`');
    expect(chain).toContain('The existing alerts, their recipients and their repeat intervals are as\nbefore.');
  });

  test('it says when the weekly e-mail arrives, what it says, and what to do when it does not come', () => {
    expect(chain).toContain('**The weekly test e-mail.**');
    expect(chain).toContain(`every Monday between ${am.WEEKLY_TEST.start} and ${am.WEEKLY_TEST.end} UTC`);
    expect(chain).toContain(`the alert \`${HEARTBEAT}\`, which always fires`);
    expect(chain).toContain('not an incident');
    expect(chain).toContain('**A Monday without it:** alerts may not reach you.');
    expect(chain).toContain('https://<your host>/prometheus/alerts');
    // A file from before the release mails it by the warnings' route.
    expect(chain).toContain('**The weekly e-mail arrives every 4 hours instead of once a week:**');
    // The delays the table gives are the rules'.
    const delay = { '5m': 'for 5 minutes', '10m': 'For 10 minutes' };
    for (const name of NAMES.filter((n) => ALERTS[n].for)) {
      const row = chain.split('\n').find((line) => line.startsWith(`| \`${name}\` `));
      expect([name, row.toLowerCase().includes(delay[ALERTS[name].for].toLowerCase())]).toEqual([name, true]);
    }
    expect(chain.split('\n').find((line) => line.startsWith('| `OscarAlertNotificationFailed` '))).toContain('In the last 15 minutes');
    expect(ruleOf('OscarAlertNotificationFailed').expr).toContain('[15m]');
  });

  test('it gives the one step of an installation made earlier: Prometheus restarted with the compose files of the server', () => {
    const step = chain.slice(chain.indexOf('**An installation made before server 1.11.657'));
    expect(step).not.toBe('');
    // The compose files the running server was made from, as everywhere in the guide.
    expect(step).toContain("FILES=$(sudo docker inspect oscar --format '{{index .Config.Labels \"com.docker.compose.project.config_files\"}}')\n"
      + 'C="docker compose $(printf -- \'-f %s \' ${FILES//,/ })"\n'
      + 'sudo $C restart prometheus\n');
    expect(step).toContain('The server writes Alertmanager\'s file at its\nown start');
    // The check asks Prometheus and Alertmanager themselves, with the tools their images hold.
    expect(step).toContain("sudo docker exec oscar-prometheus promtool query instant http://localhost:9090 'up{job=~\"alertmanager|loki|alloy\"}'");
    expect(step).toContain(`sudo docker exec oscar-prometheus promtool query instant http://localhost:9090 'ALERTS{alertname="${HEARTBEAT}"}'`);
    expect(step).toContain(`sudo docker exec oscar-alertmanager amtool config routes test --config.file=/etc/alertmanager/alertmanager.yml --tree alertname=${HEARTBEAT} severity=heartbeat`);
    expect(step).toContain(`\`alertname=~"${am.WEEKLY_TEST.alerts.join('|')}"\``);
    // The container names and the file's place are the compose file's.
    expect(compose.services.prometheus.container_name).toBe('oscar-prometheus');
    expect(compose.services.alertmanager.container_name).toBe('oscar-alertmanager');
    expect(compose.services.alertmanager.command).toContain('--config.file=/etc/alertmanager/alertmanager.yml');
    expect(compose.services.prometheus.ports).toEqual(['127.0.0.1:9090:9090']);
    expect(step).toContain('**On Kubernetes**');
  });

  test('Metrics and monitoring names the jobs, the alerts and the figures they read', () => {
    const page = section(metricsPage, '### The alert chain (#1655)');
    expect(page).not.toBe('');
    for (const [job, port] of Object.entries(JOBS)) expect(page).toContain(`| \`${job}\` | \`${job}:${port}/metrics\` |`);
    for (const name of NAMES) {
      const row = page.split('\n').find((line) => line.startsWith(`| \`${name}\` (${ALERTS[name].severity}) |`));
      expect([name, row === undefined]).toEqual([name, false]);
      for (const reading of ALERTS[name].reads) {
        const shown = reading.startsWith('up{') ? reading : reading.slice(0, reading.indexOf('{'));
        expect([name, shown, row.includes(`\`${shown}\``)]).toEqual([name, shown, true]);
      }
    }
    expect(page).toContain(`on Monday between ${am.WEEKLY_TEST.start} and ${am.WEEKLY_TEST.end} UTC`);
    expect(page).toContain('OSCAR%20-%20Server%20Admin%20Guide.md#148-the-alert-chain-and-the-weekly-test-e-mail-1655');
    expect(page).toContain(UNIT_TESTS);
  });

  test('the k3s guide says that the chart\'s Watchdog is the weekly e-mail, and that the Secret is made again once', () => {
    expect(k3sGuide).toContain('**The weekly test e-mail** (from server 1.11.657, #1655)');
    expect(k3sGuide).toContain(`Monday between ${am.WEEKLY_TEST.start} and ${am.WEEKLY_TEST.end} UTC`);
    expect(k3sGuide).toContain('**A Secret made from an earlier server** keeps what that server wrote');
    expect(k3sGuide).toContain('**The first time the machine moves to server 1.11.657 or later, run 8a\n  step 1\'s block *With Server Config\'s values* once**');
    expect(k3sGuide).toContain('`oscar.alert-chain`, is not installed here');
    expect(am.WEEKLY_TEST.alerts).toContain('Watchdog');
  });
});
