// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * alertmanagerConfig.test.js — unit tests for the v1.9.0 alerting templater
 *
 * Covers the four exports of src/utils/alertmanagerConfig.js:
 *   1. renderConfig()  — pure YAML templating from DB values
 *   2. writeConfig()   — fs interaction (idempotent, creates parent dirs)
 *   3. reload()        — POST /-/reload via Node fetch (mocked)
 *   4. applyConfig()   — orchestrator combining the above
 * and, since #1649 (the last part of this file, on real files):
 *   5. seedConfig() / seedAtStart() — what the server writes at its start
 *   6. fileState() / alertingFile() — what Server Config says of the file
 *
 * Uses real DB writes via the shared test SQLite (the `getConfig` chain is
 * the easiest way to seed values without mocking Node's require cache).
 */

const fs   = require('fs');
const os   = require('os');
const path = require('path');

const yaml = require('js-yaml');

const { run } = require('../../src/db/db');
const am = require('../../src/utils/alertmanagerConfig');

// Tiny helper: set or replace a server_config row (mirrors what the admin
// PATCH endpoint does — bypasses the API layer for test simplicity).
function setConfig(key, value) {
  run(
    `INSERT INTO server_config (key, value, updated_at, updated_by)
     VALUES (?, ?, datetime('now'), 'test')
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    [key, String(value)]
  );
}

function clearConfig(key) {
  run('DELETE FROM server_config WHERE key = ?', [key]);
}

// When the file was last written, read from the open file itself: no look at
// the path first, then a read of it.
function writtenAt(file) {
  const fd = fs.openSync(file, 'r');
  try { return fs.fstatSync(fd).mtimeMs; } finally { fs.closeSync(fd); }
}

// Restore fetch + fs.writeFileSync after each test so mocks don't leak.
let origFetch;
beforeEach(() => { origFetch = global.fetch; });
afterEach(() => { global.fetch = origFetch; jest.restoreAllMocks(); });

describe('renderConfig — happy path', () => {
  beforeEach(() => {
    setConfig('SMTP_HOST',    'smtp-relay.brevo.com');
    setConfig('SMTP_PORT',    '587');
    setConfig('SMTP_USER',    'user@smtp-brevo.com');
    setConfig('SMTP_PASS',    'xsmtpsib-secret');
    setConfig('SMTP_FROM',    'OSCAR Alerts <noreply@example.org>');
    setConfig('SMTP_SECURE',  'false');
    setConfig('ALERT_RECIPIENTS',      'admin1@example.org, admin2@example.org');
    setConfig('ALERT_REPEAT_CRITICAL', '1h');
    setConfig('ALERT_REPEAT_WARNING',  '4h');
  });

  test('returns a YAML string with the expected sections', () => {
    const yaml = am.renderConfig();
    expect(typeof yaml).toBe('string');
    expect(yaml).toMatch(/^global:/m);
    expect(yaml).toMatch(/^route:/m);
    expect(yaml).toMatch(/^receivers:/m);
    expect(yaml).toMatch(/^inhibit_rules:/m);
  });

  test('embeds smarthost as host:port', () => {
    expect(am.renderConfig()).toContain("'smtp-relay.brevo.com:587'");
  });

  test('embeds the From address verbatim', () => {
    expect(am.renderConfig()).toContain("'OSCAR Alerts <noreply@example.org>'");
  });

  test('embeds the SMTP login + password', () => {
    const yaml = am.renderConfig();
    expect(yaml).toContain("'user@smtp-brevo.com'");
    expect(yaml).toContain("'xsmtpsib-secret'");
  });

  test('joins recipients with comma in a single to: field (not multiple entries)', () => {
    const yaml = am.renderConfig();
    expect(yaml).toContain("'admin1@example.org, admin2@example.org'");
    // Exactly one `- to:` line a receiver that sends (the recipient list is
    // comma-joined, not multiple list items): the alerts' and, since #1818,
    // the one of the sessions opened over SSH, to the same recipients.
    const toLines = yaml.match(/^\s*- to:.*$/gm) || [];
    expect(toLines.map((line) => line.trim())).toEqual(["- to: 'admin1@example.org, admin2@example.org'", "- to: 'admin1@example.org, admin2@example.org'"]);
  });

  test('repeat_interval honors ALERT_REPEAT_CRITICAL and ALERT_REPEAT_WARNING', () => {
    const yaml = am.renderConfig();
    expect(yaml).toContain("repeat_interval: '4h'");   // top-level (warning)
    expect(yaml).toContain("repeat_interval: '1h'");   // nested (critical)
  });

  // The alert e-mails follow the rule of the server's own (mailer.js): an
  // encrypted connection, or nothing is sent. What each Alertmanager then
  // does with these lines was run against the tests' mail server: the
  // developer note access-and-sessions.md has it.
  describe('the connection to the mail server', () => {
    const tlsLines = () => am.renderConfig().split('\n').filter((line) => /tls/i.test(line));
    const global = () => yaml.load(am.renderConfig()).global;
    const STARTTLS = ['  smtp_require_tls:   true'];
    const TLS_FIRST = ['  smtp_require_tls:   true', '  smtp_force_implicit_tls: true'];

    test.each([['false'], ['no'], ['TRUE'], ['1']])('SMTP_SECURE "%s": STARTTLS is required, and the file says nothing of TLS from the first byte', (value) => {
      setConfig('SMTP_SECURE', value);
      expect(tlsLines()).toEqual(STARTTLS);
      expect(global().smtp_require_tls).toBe(true);
      expect(global()).not.toHaveProperty('smtp_force_implicit_tls');
    });

    test('SMTP_SECURE not set: the same', () => {
      clearConfig('SMTP_SECURE');
      expect(tlsLines()).toEqual(STARTTLS);
      expect(global()).not.toHaveProperty('smtp_force_implicit_tls');
    });

    // Left to itself Alertmanager starts TLS at the first byte on port 465
    // only: the line makes it so on the port named.
    test.each([['465'], ['2465'], ['587']])('SMTP_SECURE=true, port %s: TLS from the first byte on that port', (port) => {
      setConfig('SMTP_SECURE', 'true');
      setConfig('SMTP_PORT', port);
      expect(tlsLines()).toEqual(TLS_FIRST);
      expect(global()).toMatchObject({
        smtp_smarthost: `smtp-relay.brevo.com:${port}`,
        smtp_require_tls: true,
        smtp_force_implicit_tls: true,
      });
    });

    test.each([['true'], ['false']])('SMTP_SECURE=%s: no file allows a connection that is not encrypted, on port 465 as on another', (value) => {
      setConfig('SMTP_SECURE', value);
      for (const port of ['587', '465', '2465', '25']) {
        setConfig('SMTP_PORT', port);
        expect(am.renderConfig()).not.toMatch(/smtp_require_tls:\s*false/);
        expect([port, global().smtp_require_tls]).toEqual([port, true]);
      }
    });

    // Port 465 is the one port on which Alertmanager starts TLS at the first
    // byte without being told to. The mailer asks for STARTTLS there as on
    // any other port when SMTP_SECURE is not `true`: the file says the same,
    // so that the port decides for neither (#1767).
    describe('port 465 without SMTP_SECURE=true', () => {
      const STARTTLS_ON_465 = ['  smtp_require_tls:   true', '  smtp_force_implicit_tls: false'];

      test.each([['false'], ['no'], ['TRUE'], ['1'], ['']])('SMTP_SECURE "%s": STARTTLS there too, and the file says so', (value) => {
        setConfig('SMTP_SECURE', value);
        setConfig('SMTP_PORT', '465');
        expect(tlsLines()).toEqual(STARTTLS_ON_465);
        expect(global()).toMatchObject({ smtp_smarthost: 'smtp-relay.brevo.com:465', smtp_require_tls: true, smtp_force_implicit_tls: false });
      });

      test('SMTP_SECURE not set: the same', () => {
        clearConfig('SMTP_SECURE');
        setConfig('SMTP_PORT', '465');
        expect(tlsLines()).toEqual(STARTTLS_ON_465);
      });

      // The port is read as the mailer reads it (a whole number, base ten).
      test('the port is read as the mailer reads it', () => {
        setConfig('SMTP_SECURE', 'false');
        setConfig('SMTP_PORT', '0465');
        expect(tlsLines()).toEqual(STARTTLS_ON_465);
      });

      // Off port 465 Alertmanager asks for STARTTLS by itself: nothing is
      // written, and the file is the one of before.
      test.each([['587'], ['25'], ['2465'], ['2525'], ['4650'], ['1465'], ['46'], ['4465']])('port %s: the line is left out', (port) => {
        setConfig('SMTP_SECURE', 'false');
        setConfig('SMTP_PORT', port);
        expect(tlsLines()).toEqual(STARTTLS);
        expect(global()).not.toHaveProperty('smtp_force_implicit_tls');
      });
    });

    // The rule in one table. What Alertmanager does is what the file says,
    // or, where the file says nothing, its own choice: TLS from the first
    // byte on port 465 and there only. It must be what SMTP_SECURE says,
    // which is all the mailer reads.
    test('for every value of SMTP_SECURE and every port, Alertmanager starts with TLS when, and only when, the mailer does', () => {
      for (const value of ['true', 'false', '', 'TRUE', '1', 'yes']) {
        for (const port of ['465', '587', '25', '2465', '2525']) {
          setConfig('SMTP_SECURE', value);
          setConfig('SMTP_PORT', port);
          const written = global();
          const byItself = port === '465';
          const tlsFirst = 'smtp_force_implicit_tls' in written ? written.smtp_force_implicit_tls : byItself;
          expect([value, port, tlsFirst]).toEqual([value, port, value === 'true']);
          expect([value, port, written.smtp_require_tls]).toEqual([value, port, true]);
        }
      }
    });

    // Alertmanager reads smtp_force_implicit_tls since 0.31.0; an earlier
    // one refuses a file that names it. The compose file's is later.
    test('the Alertmanager the compose file pins is one that reads these lines', () => {
      const compose = fs.readFileSync(path.join(__dirname, '../../../OSCAR_Deploy/docker-compose.metrics.yml'), 'utf8');
      const pinned = /^\s+image: prom\/alertmanager:v(\d+)\.(\d+)\.(\d+)@sha256:[0-9a-f]{64}$/m.exec(compose);
      expect(pinned).not.toBeNull();
      const number = (parts) => parts.map(Number).reduce((sum, part) => sum * 1000 + part, 0);
      expect(am.MIN_ALERTMANAGER).toBe('0.31.0');
      expect(number(pinned.slice(1, 4))).toBeGreaterThanOrEqual(number(am.MIN_ALERTMANAGER.split('.')));
    });

    // An installation on STARTTLS, production's among them, gets the file
    // of before this change: every line of the block, as it was written.
    test('with STARTTLS the block is the one of before, line for line', () => {
      const text = am.renderConfig();
      const block = text.slice(text.indexOf('global:\n'), text.indexOf('\nroute:\n'));
      expect(block).toBe([
        'global:',
        '  resolve_timeout: 5m',
        "  smtp_smarthost:     'smtp-relay.brevo.com:587'",
        "  smtp_from:          'OSCAR Alerts <noreply@example.org>'",
        "  smtp_auth_username: 'user@smtp-brevo.com'",
        "  smtp_auth_password: 'xsmtpsib-secret'",
        '  smtp_require_tls:   true',
        '',
      ].join('\n'));
    });

    // The receiver takes the block's settings: none of its own, which would
    // win over them.
    test('the receiver names no TLS setting of its own', () => {
      setConfig('SMTP_SECURE', 'true');
      const admins = yaml.load(am.renderConfig()).receivers.find((r) => r.name === 'oscar-admins');
      expect(Object.keys(admins.email_configs[0]).sort()).toEqual(['headers', 'send_resolved', 'to']);
    });
  });

  test('embeds the auto-generated header banner', () => {
    expect(am.renderConfig()).toMatch(/^# Auto-generated by OSCAR/m);
  });

  test('inhibit rule suppresses warnings when OscarServerDown fires', () => {
    const yaml = am.renderConfig();
    expect(yaml).toContain('alertname = "OscarServerDown"');
    expect(yaml).toContain('severity = "warning"');
  });

  // #1150: on Kubernetes the same file is made into Alertmanager's Secret
  // (k3s guide, section 8a). The chart's InfoInhibitor and its "info" alerts
  // are not for e-mail: both go to a receiver that sends nothing, as the
  // cluster's example file says. #1655: the alert that always fires (the
  // chart's Watchdog there, OscarAlertingHeartbeat on a Docker host) is the
  // weekly test e-mail, on a route of its own. alert-chain.test.js follows
  // each alert through these routes.
  test('reads as YAML; InfoInhibitor and "info" alerts are never mailed, the alert that always fires has its weekly route', () => {
    const jsYaml = require('js-yaml');
    const cfg = jsYaml.load(am.renderConfig());
    const routes = cfg.route.routes;
    expect(routes).toHaveLength(5);
    expect(routes[0]).toEqual({ matchers: ['alertname = "InfoInhibitor"'], receiver: 'null' });
    expect(routes[1]).toEqual({
      matchers: ['alertname =~ "OscarAlertingHeartbeat|Watchdog"'],
      receiver: 'oscar-admins',
      active_time_intervals: ['oscar-weekly-test'],
      repeat_interval: '2h',
    });
    // #1818: a session opened over SSH, before the routes by severity.
    expect(routes[2]).toEqual({
      matchers: ['alertname = "OscarHostSshSessionOpened"'],
      receiver: 'oscar-admins-sessions',
      group_by: ['alertname', 'account', 'key', 'from', 'opened'],
      group_wait: '10s',
      repeat_interval: '48h',
    });
    expect(routes[3]).toEqual({ matchers: ['severity = "info"'], receiver: 'null' });
    expect(routes[4]).toEqual({ matchers: ['severity = "critical"'], receiver: 'oscar-admins', repeat_interval: '1h' });
    expect(cfg.time_intervals).toEqual([{
      name: 'oscar-weekly-test',
      time_intervals: [{ weekdays: ['monday'], times: [{ start_time: '08:00', end_time: '09:00' }] }],
    }]);
    expect(cfg.receivers.find(r => r.name === 'null')).toEqual({ name: 'null' });
    expect(cfg.route.receiver).toBe('oscar-admins');
    // The recipients and the repeat intervals of the alerts are as before.
    expect(cfg.route.repeat_interval).toBe('4h');
    expect(cfg.receivers.map(r => r.name)).toEqual(['null', 'oscar-admins', 'oscar-admins-sessions']);
    const example = jsYaml.load(fs.readFileSync(path.join(__dirname, '../../../OSCAR_Deploy/kubernetes/monitoring/alertmanager.yaml.example'), 'utf8'));
    expect(routes.slice(0, 4)).toEqual(example.route.routes.slice(0, 4));
    expect(cfg.time_intervals).toEqual(example.time_intervals);
    expect(cfg.inhibit_rules).toEqual(example.inhibit_rules);
  });

  test('the weekly route follows WEEKLY_TEST, whatever the repeat intervals of Server Config', () => {
    const jsYaml = require('js-yaml');
    setConfig('ALERT_REPEAT_CRITICAL', '30m');
    setConfig('ALERT_REPEAT_WARNING',  '12h');
    const cfg = jsYaml.load(am.renderConfig());
    const weekly = cfg.route.routes.find(r => r.active_time_intervals);
    expect(weekly.matchers).toEqual([`alertname =~ "${am.WEEKLY_TEST.alerts.join('|')}"`]);
    expect(weekly.active_time_intervals).toEqual([am.WEEKLY_TEST.interval]);
    expect(weekly.repeat_interval).toBe(am.WEEKLY_TEST.repeat);
    expect(cfg.route.repeat_interval).toBe('12h');
    expect(cfg.route.routes.find(r => r.matchers[0] === 'severity = "critical"').repeat_interval).toBe('30m');
    expect(am.WEEKLY_TEST).toEqual({
      interval: 'oscar-weekly-test', alerts: ['OscarAlertingHeartbeat', 'Watchdog'],
      weekday: 'monday', start: '08:00', end: '09:00', repeat: '2h',
    });
    expect(Object.isFrozen(am.WEEKLY_TEST)).toBe(true);
  });

  // #1818: one e-mail a session opened over SSH, and no second one.
  test('the route of a session opened over SSH follows SSH_SESSION, whatever the repeat intervals of Server Config', () => {
    const jsYaml = require('js-yaml');
    setConfig('ALERT_REPEAT_CRITICAL', '30m');
    setConfig('ALERT_REPEAT_WARNING',  '12h');
    const cfg = jsYaml.load(am.renderConfig());
    const route = cfg.route.routes.find(r => r.receiver === am.SSH_SESSION.receiver);
    expect(route).toEqual({
      matchers: [`alertname = "${am.SSH_SESSION.alert}"`], receiver: am.SSH_SESSION.receiver,
      group_by: [...am.SSH_SESSION.groupBy], group_wait: am.SSH_SESSION.wait, repeat_interval: am.SSH_SESSION.repeat,
    });
    expect(am.SSH_SESSION).toEqual({
      alert: 'OscarHostSshSessionOpened', receiver: 'oscar-admins-sessions',
      groupBy: ['alertname', 'account', 'key', 'from', 'opened'], wait: '10s', repeat: '48h',
      subject: '[OSCAR] SSH session opened: {{ .GroupLabels.account }} from {{ .GroupLabels.from }}',
    });
    expect(Object.isFrozen(am.SSH_SESSION)).toBe(true);
    expect(Object.isFrozen(am.SSH_SESSION.groupBy)).toBe(true);
    // Before the routes by severity: a session is never held back with the
    // alerts of its severity, nor sent to the receiver that sends nothing.
    const order = cfg.route.routes.map(r => r.matchers[0]);
    expect(order.indexOf(`alertname = "${am.SSH_SESSION.alert}"`)).toBeLessThan(order.indexOf('severity = "info"'));
    // What the subject names are labels the route groups by: a label it does
    // not group by has no value there.
    for (const [, label] of am.SSH_SESSION.subject.matchAll(/\.GroupLabels\.([a-z_]+)/g)) expect(am.SSH_SESSION.groupBy).toContain(label);
  });

  test('its receiver sends to the alert recipients, once: nothing when the alert ends', () => {
    const jsYaml = require('js-yaml');
    const cfg = jsYaml.load(am.renderConfig());
    const alerts = cfg.receivers.find(r => r.name === 'oscar-admins');
    const sessions = cfg.receivers.find(r => r.name === am.SSH_SESSION.receiver);
    expect(sessions.email_configs).toEqual([{
      to: 'admin1@example.org, admin2@example.org', send_resolved: false, headers: { Subject: am.SSH_SESSION.subject },
    }]);
    expect(sessions.email_configs[0].to).toBe(alerts.email_configs[0].to);
    expect(alerts.email_configs[0].send_resolved).toBe(true);
    // The repeat interval is longer than an alert of a session lasts (six
    // hours told by the server and a quarter of an hour kept by the rule),
    // and shorter than the five days Alertmanager remembers what it sent.
    const hours = Number(am.SSH_SESSION.repeat.replace(/h$/, ''));
    expect(hours).toBeGreaterThan(require('../../src/utils/hostSessions').TOLD_FOR_S / 3600 + 1);
    expect(hours).toBeLessThan(120);
  });
});

describe('renderConfig — input cleanup', () => {
  beforeEach(() => {
    setConfig('SMTP_HOST',    'smtp.example.org');
    setConfig('SMTP_FROM',    'noreply@example.org');
    setConfig('SMTP_USER',    'u');
    setConfig('SMTP_PASS',    'p');
  });

  test('newline-separated recipients are accepted (not just commas)', () => {
    setConfig('ALERT_RECIPIENTS', 'a@x.com\nb@x.com\nc@x.com');
    const yaml = am.renderConfig();
    expect(yaml).toContain('a@x.com, b@x.com, c@x.com');
  });

  test('semicolon-separated recipients are accepted', () => {
    setConfig('ALERT_RECIPIENTS', 'a@x.com; b@x.com');
    expect(am.renderConfig()).toContain('a@x.com, b@x.com');
  });

  test('whitespace and empty entries are stripped', () => {
    setConfig('ALERT_RECIPIENTS', '  a@x.com ,  , ,b@x.com  ');
    expect(am.renderConfig()).toContain('a@x.com, b@x.com');
  });

  test('single-quote in From address is properly YAML-escaped (doubled)', () => {
    setConfig('SMTP_FROM',       "Bob's Alerts <bob@example.org>");
    setConfig('ALERT_RECIPIENTS', 'a@x.com');
    const yaml = am.renderConfig();
    // YAML 1.2 single-quoted scalar escapes ' as ''
    expect(yaml).toContain("'Bob''s Alerts <bob@example.org>'");
  });
});

describe('renderConfig — error paths', () => {
  test('throws when SMTP_HOST is empty', () => {
    setConfig('SMTP_HOST', '');
    setConfig('ALERT_RECIPIENTS', 'a@x.com');
    expect(() => am.renderConfig()).toThrow(/SMTP_HOST is empty/);
  });

  test('throws when ALERT_RECIPIENTS is empty', () => {
    setConfig('SMTP_HOST', 'smtp.example.org');
    setConfig('ALERT_RECIPIENTS', '');
    expect(() => am.renderConfig()).toThrow(/ALERT_RECIPIENTS is empty/);
  });

  test('throws when ALERT_RECIPIENTS is whitespace-only', () => {
    setConfig('SMTP_HOST', 'smtp.example.org');
    setConfig('ALERT_RECIPIENTS', '   ,  ,  ');
    expect(() => am.renderConfig()).toThrow(/ALERT_RECIPIENTS is empty/);
  });
});

describe('writeConfig', () => {
  test('writes the YAML to the configured path', () => {
    const writeSpy = jest.spyOn(fs, 'writeFileSync').mockImplementation(() => {});
    const existsSpy = jest.spyOn(fs, 'existsSync').mockReturnValue(true);
    am.writeConfig('hello: world\n');
    expect(writeSpy).toHaveBeenCalledTimes(1);
    expect(writeSpy.mock.calls[0][0]).toBe(am.CONFIG_PATH);
    expect(writeSpy.mock.calls[0][1]).toBe('hello: world\n');
    expect(existsSpy).toHaveBeenCalled();
  });

  test('creates the parent directory when it does not exist', () => {
    jest.spyOn(fs, 'writeFileSync').mockImplementation(() => {});
    jest.spyOn(fs, 'existsSync').mockReturnValue(false);
    const mkdirSpy = jest.spyOn(fs, 'mkdirSync').mockImplementation(() => {});
    am.writeConfig('payload');
    expect(mkdirSpy).toHaveBeenCalledWith(path.dirname(am.CONFIG_PATH), { recursive: true });
  });

  test('propagates write errors (e.g. permission denied)', () => {
    jest.spyOn(fs, 'existsSync').mockReturnValue(true);
    jest.spyOn(fs, 'writeFileSync').mockImplementation(() => {
      const err = new Error('EACCES: permission denied');
      err.code = 'EACCES';
      throw err;
    });
    expect(() => am.writeConfig('x')).toThrow(/permission denied/);
  });
});

describe('reload — POST /-/reload', () => {
  test('returns ok=true on 200 OK', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true, status: 200, text: async () => ''
    });
    const r = await am.reload();
    expect(r.ok).toBe(true);
    expect(r.status).toBe(200);
    expect(global.fetch).toHaveBeenCalledWith(am.RELOAD_URL, expect.objectContaining({ method: 'POST' }));
  });

  test('returns ok=false on non-2xx', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: false, status: 500, text: async () => 'internal error'
    });
    const r = await am.reload();
    expect(r.ok).toBe(false);
    expect(r.status).toBe(500);
    expect(r.body).toBe('internal error');
  });

  test('returns ok=false (status 0) on network error — never throws', async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error('ECONNREFUSED'));
    const r = await am.reload();
    expect(r.ok).toBe(false);
    expect(r.status).toBe(0);
    expect(r.body).toContain('ECONNREFUSED');
  });
});

describe('applyConfig — orchestration', () => {
  beforeEach(() => {
    setConfig('SMTP_HOST',         'smtp.example.org');
    setConfig('SMTP_USER',         'u');
    setConfig('SMTP_PASS',         'p');
    setConfig('SMTP_FROM',         'noreply@example.org');
    setConfig('ALERT_RECIPIENTS',  'admin@example.org');
  });

  test('full success → ok=true, written=true, reloaded=true', async () => {
    jest.spyOn(fs, 'existsSync').mockReturnValue(true);
    jest.spyOn(fs, 'writeFileSync').mockImplementation(() => {});
    global.fetch = jest.fn().mockResolvedValue({
      ok: true, status: 200, text: async () => ''
    });
    const r = await am.applyConfig({});
    expect(r.ok).toBe(true);
    expect(r.written).toBe(true);
    expect(r.reloaded).toBe(true);
    expect(r.error).toBeNull();
  });

  test('write succeeds, reload fails → ok=false but written=true (file is in place)', async () => {
    jest.spyOn(fs, 'existsSync').mockReturnValue(true);
    jest.spyOn(fs, 'writeFileSync').mockImplementation(() => {});
    global.fetch = jest.fn().mockResolvedValue({
      ok: false, status: 503, text: async () => 'service unavailable'
    });
    const r = await am.applyConfig({});
    expect(r.ok).toBe(false);
    expect(r.written).toBe(true);
    expect(r.reloaded).toBe(false);
    expect(r.reloadStatus).toBe(503);
    expect(r.error).toMatch(/Wrote .* but Alertmanager reload .* returned 503/);
  });

  // An Alertmanager earlier than 0.31.0 refuses a file that names
  // smtp_force_implicit_tls. Its answer names the setting and no version:
  // the reason kept for Server Config says which it is, and what to do.
  describe('a reload refused by an Alertmanager too old for the file', () => {
    // Its answer, as 0.27.0 and 0.30.1 gave it to the file of this version.
    const REFUSAL = 'failed to reload config: yaml: unmarshal errors:\n  line 12: field smtp_force_implicit_tls not found in type config.plain\n';
    const refuses = (body) => {
      jest.spyOn(fs, 'existsSync').mockReturnValue(true);
      jest.spyOn(fs, 'writeFileSync').mockImplementation(() => {});
      global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 500, text: async () => body });
    };

    test('the reason says so in words, first, and does not say the file takes effect at a restart', async () => {
      refuses(REFUSAL);
      const r = await am.applyConfig({});
      expect(r).toMatchObject({ ok: false, written: true, reloaded: false, reloadStatus: 500, reloadBody: REFUSAL });
      expect(r.error).toMatch(new RegExp(`^Alertmanager at \\S+ is earlier than ${am.MIN_ALERTMANAGER.replaceAll('.', '\\.')} and refused `));
      expect(r.error).toContain('will not start again on this one');
      expect(r.error).toContain('Server Admin Guide, section 14.9');
      expect(r.error).toContain(`Its answer (500): ${REFUSAL}`);
      expect(r.error).not.toContain('will take effect');
      // What is kept for Server Config is the reason's first 600 characters:
      // the words are in them, with the default path and address.
      expect(r.error.indexOf('section 14.9')).toBeLessThan(600 - 'section 14.9'.length);
      // The section it names is there, and says the same refusal.
      const guide = fs.readFileSync(path.join(__dirname, '../../../Documentation/Server_Operations/OSCAR - Server Admin Guide.md'), 'utf8');
      expect(guide).toMatch(/^### 14\.9 /m);
      const section = guide.slice(guide.search(/^### 14\.9 /m));
      expect(section.slice(0, section.indexOf('\n## '))).toContain('field smtp_force_implicit_tls not found');
    });

    test('any other refusal is told as before', async () => {
      refuses('failed to reload config: yaml: unmarshal errors:\n  line 30: field repeat_intervall not found in type config.plain\n');
      const r = await am.applyConfig({});
      expect(r.error).toMatch(/^Wrote .* but Alertmanager reload .* returned 500: /);
      expect(r.error).toContain('will take effect on the next Alertmanager restart');
      expect(r.error).not.toContain('earlier than');
    });
  });

  test('render fails (missing config) → ok=false, written=false, error surfaces the reason', async () => {
    clearConfig('SMTP_HOST');
    setConfig('SMTP_HOST', '');
    const r = await am.applyConfig({});
    expect(r.ok).toBe(false);
    expect(r.written).toBe(false);
    expect(r.reloaded).toBe(false);
    expect(r.error).toMatch(/SMTP_HOST is empty/);
  });

  test('write fails (e.g. read-only volume) → ok=false, written=false, surfaces fs error', async () => {
    jest.spyOn(fs, 'existsSync').mockReturnValue(true);
    jest.spyOn(fs, 'writeFileSync').mockImplementation(() => {
      throw new Error('EROFS: read-only file system');
    });
    const r = await am.applyConfig({});
    expect(r.ok).toBe(false);
    expect(r.written).toBe(false);
    expect(r.error).toMatch(/Could not write/);
    expect(r.error).toMatch(/EROFS/);
  });

  test('result includes configPath and reloadUrl for UI surfacing', async () => {
    jest.spyOn(fs, 'existsSync').mockReturnValue(true);
    jest.spyOn(fs, 'writeFileSync').mockImplementation(() => {});
    global.fetch = jest.fn().mockResolvedValue({ ok: true, status: 200, text: async () => '' });
    const r = await am.applyConfig({});
    expect(r.configPath).toBe(am.CONFIG_PATH);
    expect(r.reloadUrl).toBe(am.RELOAD_URL);
  });
});

// ── #1175: on Kubernetes, nothing to write ────────────────────────────────────
// Alertmanager's configuration is a Secret there, and the server has no right
// on the cluster: the administrator runs the commands, which the guide gives too.

describe('alertingMode', () => {
  test('a Kubernetes pod without a file path named is "kubernetes"', () => {
    expect(am.alertingMode({ KUBERNETES_SERVICE_HOST: '10.43.0.1' })).toBe('kubernetes');
  });

  test('the VPS, or a file path named wherever the server runs, is "file"', () => {
    expect(am.alertingMode({})).toBe('file');
    expect(am.alertingMode({ ALERTMANAGER_CONFIG_PATH: '/etc/oscar-managed/alertmanager.yml' })).toBe('file');
    expect(am.alertingMode({ KUBERNETES_SERVICE_HOST: '10.43.0.1', ALERTMANAGER_CONFIG_PATH: '/x/alertmanager.yml' })).toBe('file');
  });
});

describe('applyConfig — on Kubernetes', () => {
  test('writes nothing, reloads nothing, and gives the commands instead', async () => {
    const write = jest.spyOn(fs, 'writeFileSync').mockImplementation(() => {});
    global.fetch = jest.fn();
    const r = await am.applyConfig({ KUBERNETES_SERVICE_HOST: '10.43.0.1' });
    expect(write).not.toHaveBeenCalled();
    expect(global.fetch).not.toHaveBeenCalled();
    expect(r).toMatchObject({ ok: false, mode: 'kubernetes', written: false, reloaded: false, configPath: null, reloadUrl: null });
    expect(r.error).toBe(am.KUBERNETES_TEXT);
    expect(r.commands).toBe(am.KUBERNETES_COMMANDS);
  });

  test('the commands make the Secret the chart reads from this module, the same the first time and after a change', () => {
    const lines = am.KUBERNETES_COMMANDS.split('\n');
    expect(lines[0]).toBe('umask 077');
    expect(lines[1]).toContain("require('/app/src/utils/alertmanagerConfig').renderConfig()");
    expect(lines[1].endsWith(' \\')).toBe(true);
    // create … --dry-run | apply: creates the Secret, or replaces it.
    expect(lines[2]).toMatch(/^ {2}&& sudo kubectl -n monitoring create secret generic oscar-alertmanager --from-file=alertmanager\.yaml="\$HOME\/alertmanager\.yaml" --dry-run=client -o yaml \| sudo kubectl apply -f -$/);
    expect(lines[3]).toBe('shred -u ~/alertmanager.yaml');
    expect(lines).toHaveLength(4);
  });
});

// ── #1649: the file at the server's start, and what Server Config says of it ──
// On a Docker host the server writes Alertmanager's file on a volume the two
// containers share. At its start it writes the one made from Server Config,
// or, where no file is yet and nothing can be made, one that sends nothing,
// so that Alertmanager starts; a file in place is never replaced by that one.
// alertingFile() is what Server Config shows: whose file it is, whether the
// server's user can write it, and why the last write or reload failed.
// These tests use real files, each in a folder of its own.

describe('#1649 — the file at the start, and its state', () => {
  const STOCK = "route:\n  receiver: 'web.hook'\nreceivers:\n  - name: 'web.hook'\n    webhook_configs:\n      - url: 'http://127.0.0.1:5001/'\n";
  const answers = (status, body = '') => ({ ok: status >= 200 && status < 300, status, text: async () => body });
  const refused = (code) => () => { throw Object.assign(new Error(`${code}: permission denied, open '/etc/oscar-managed/alertmanager.yml'`), { code }); };
  let folder;
  let file;
  let env;

  function settings(host, recipients) {
    setConfig('SMTP_HOST', host);
    setConfig('SMTP_USER', 'u');
    setConfig('SMTP_PASS', 'xsmtpsib-secret-1649');
    setConfig('SMTP_FROM', 'noreply@example.org');
    setConfig('ALERT_RECIPIENTS', recipients);
  }
  const nothingSet = () => settings('', '');
  const allSet = () => settings('smtp.example.org', 'admin@example.org');

  beforeEach(() => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-alerting-'));
    file = path.join(folder, 'alertmanager.yml');
    env = { ALERTMANAGER_CONFIG_PATH: file };
    am._forgetOutcome();
    global.fetch = jest.fn().mockResolvedValue(answers(200));
  });
  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(folder, { recursive: true, force: true });
  });

  describe('silentConfig', () => {
    test('loads as YAML, names one receiver that sends nothing, and no mail server', () => {
      const text = am.silentConfig();
      const cfg = require('js-yaml').load(text);
      expect(cfg).toEqual({ route: { receiver: 'null' }, receivers: [{ name: 'null' }] });
      expect(text).not.toMatch(/smtp|email_configs|webhook/);
    });

    test('its first line is the one of every file OSCAR writes, its second says it sends nothing', () => {
      const lines = am.silentConfig().split('\n');
      expect(lines[0].startsWith(am.OSCAR_MARK)).toBe(true);
      expect(lines[1].startsWith(am.SILENT_MARK)).toBe(true);
      allSet();
      const made = am.renderConfig().split('\n');
      expect(made[0]).toBe(lines[0]);
      expect(made[1].startsWith(am.SILENT_MARK)).toBe(false);
    });
  });

  describe('writeConfig, only where no file is', () => {
    test('creates the file when there is none', () => {
      am.writeConfig('a: 1\n', { configPath: file, onlyIfAbsent: true });
      expect(fs.readFileSync(file, 'utf8')).toBe('a: 1\n');
    });

    test('is refused by the system when a file is there, which stays as it is', () => {
      fs.writeFileSync(file, STOCK);
      let code = null;
      try { am.writeConfig('a: 1\n', { configPath: file, onlyIfAbsent: true }); }
      catch (err) { code = err.code; }
      expect(code).toBe('EEXIST');
      expect(fs.readFileSync(file, 'utf8')).toBe(STOCK);
    });

    test('without it, the file is replaced, as before', () => {
      fs.writeFileSync(file, STOCK);
      am.writeConfig('a: 1\n', { configPath: file });
      expect(fs.readFileSync(file, 'utf8')).toBe('a: 1\n');
    });

    test('makes the folders that are missing', () => {
      const deep = path.join(folder, 'a', 'b', 'alertmanager.yml');
      am.writeConfig('a: 1\n', { configPath: deep });
      expect(fs.readFileSync(deep, 'utf8')).toBe('a: 1\n');
    });
  });

  describe('fileState', () => {
    test('no file: missing', () => {
      expect(am.fileState(file)).toBe('missing');
    });

    test('the file made from Server Config: recipients', () => {
      allSet();
      fs.writeFileSync(file, am.renderConfig());
      expect(am.fileState(file)).toBe('recipients');
    });

    test('the file that sends nothing: silent', () => {
      fs.writeFileSync(file, am.silentConfig());
      expect(am.fileState(file)).toBe('silent');
    });

    test('a file OSCAR did not write: not_oscars, whatever it holds further down', () => {
      fs.writeFileSync(file, STOCK);
      expect(am.fileState(file)).toBe('not_oscars');
      fs.writeFileSync(file, `# my own file\n${am.SILENT_MARK}\n${am.OSCAR_MARK}\n${STOCK}`);
      expect(am.fileState(file)).toBe('not_oscars');
      fs.writeFileSync(file, '');
      expect(am.fileState(file)).toBe('not_oscars');
    });

    test('a file made by an earlier version of OSCAR is OSCAR\'s', () => {
      fs.writeFileSync(file, '# Auto-generated by OSCAR (do not edit by hand — changes will be overwritten).\n# Source of truth: Server Config tab → SMTP + Alerting sections.\n\nglobal:\n');
      expect(am.fileState(file)).toBe('recipients');
    });

    test('something that cannot be read as a file: unreadable', () => {
      fs.mkdirSync(file);
      expect(am.fileState(file)).toBe('unreadable');
    });

    test('only the first bytes are read, and the file is closed', () => {
      fs.writeFileSync(file, am.silentConfig() + '#'.repeat(100000));
      const open = jest.spyOn(fs, 'openSync');
      const close = jest.spyOn(fs, 'closeSync');
      const whole = jest.spyOn(fs, 'readFileSync');
      expect(am.fileState(file)).toBe('silent');
      expect(open).toHaveBeenCalledTimes(1);
      expect(close).toHaveBeenCalledTimes(1);
      expect(whole).not.toHaveBeenCalled();
    });
  });

  describe('seedConfig — nothing to make a file from', () => {
    beforeEach(nothingSet);

    test('no file yet: the one that sends nothing is written, and Alertmanager asked to read it', async () => {
      const r = await am.seedConfig(env);
      expect(fs.readFileSync(file, 'utf8')).toBe(am.silentConfig());
      expect(r).toMatchObject({ ok: true, written: true, reloaded: true, silent: true, kept: false, configPath: file, error: null });
      expect(r.reason).toMatch(/SMTP_HOST is empty/);
      expect(global.fetch).toHaveBeenCalledTimes(1);
      expect(am.alertingFile(env)).toMatchObject({ state: 'silent', writable: true, last_error: null });
    });

    // The server calls it when it starts to listen: the file is there before
    // it answers its first request, whatever Alertmanager then says.
    test('the file is written before the function first waits', async () => {
      let answer;
      global.fetch = jest.fn(() => new Promise((resolve) => { answer = resolve; }));
      const pending = am.seedConfig(env, { delays: [] });
      expect(fs.existsSync(file)).toBe(true);
      expect(am.fileState(file)).toBe('silent');
      answer(answers(200));
      expect((await pending).ok).toBe(true);
    });

    test('a mail server but no recipient: the same', async () => {
      settings('smtp.example.org', '');
      const r = await am.seedConfig(env);
      expect(r.silent).toBe(true);
      expect(r.reason).toMatch(/ALERT_RECIPIENTS is empty/);
      expect(am.fileState(file)).toBe('silent');
    });

    test.each([
      ['a file OSCAR did not write', () => STOCK],
      ['the file OSCAR made from Server Config', () => { allSet(); const text = am.renderConfig(); nothingSet(); return text; }],
      ['the file that sends nothing', () => am.silentConfig()],
      ['an empty file', () => ''],
    ])('%s is there: it is left as it is, and nothing is reloaded', async (_name, textOf) => {
      const before = textOf();
      fs.writeFileSync(file, before);
      const written = writtenAt(file);
      const r = await am.seedConfig(env);
      expect(fs.readFileSync(file, 'utf8')).toBe(before);
      expect(writtenAt(file)).toBe(written);
      expect(r).toMatchObject({ ok: false, written: false, reloaded: false, silent: false, kept: true });
      expect(r.error).toMatch(/SMTP_HOST is empty/);
      expect(global.fetch).not.toHaveBeenCalled();
      // Nothing was tried, so nothing is kept as a failure.
      expect(am.alertingFile(env).last_error).toBeNull();
    });

    test('the write of the silent file is refused: said, and kept as the last failure', async () => {
      jest.spyOn(fs, 'writeFileSync').mockImplementation(refused('EACCES'));
      const r = await am.seedConfig(env);
      expect(r).toMatchObject({ ok: false, written: false, silent: false, kept: false });
      expect(r.error).toMatch(/^Could not write .*EACCES/);
      expect(global.fetch).not.toHaveBeenCalled();
      expect(am.alertingFile(env).last_error).toBe(r.error);
    });
  });

  describe('seedConfig — a mail server and a recipient are set', () => {
    beforeEach(allSet);

    test('no file yet: the file made from Server Config is written', async () => {
      const r = await am.seedConfig(env);
      expect(fs.readFileSync(file, 'utf8')).toBe(am.renderConfig());
      expect(r).toMatchObject({ ok: true, written: true, reloaded: true, silent: false, kept: false, reason: null });
      expect(am.alertingFile(env)).toMatchObject({ state: 'recipients', writable: true, last_error: null });
    });

    test.each([
      ['a file OSCAR did not write', () => STOCK],
      ['the file that sends nothing', () => am.silentConfig()],
    ])('%s is there: it is replaced, as before', async (_name, textOf) => {
      fs.writeFileSync(file, textOf());
      const r = await am.seedConfig(env);
      expect(r.ok).toBe(true);
      expect(fs.readFileSync(file, 'utf8')).toBe(am.renderConfig());
    });

    test('the write is refused: said with the file\'s path, nothing reloaded, kept as the last failure', async () => {
      fs.writeFileSync(file, STOCK);
      jest.spyOn(fs, 'writeFileSync').mockImplementation(refused('EACCES'));
      const r = await am.seedConfig(env);
      expect(r).toMatchObject({ ok: false, written: false, reloaded: false, kept: false });
      expect(r.error).toContain(`Could not write ${file}: EACCES`);
      expect(r.error).toContain('Server Admin Guide, section 14.7');
      expect(global.fetch).not.toHaveBeenCalled();
      expect(am.alertingFile(env)).toMatchObject({ state: 'not_oscars', last_error: r.error });
    });

    test('Alertmanager not there yet: the reload is asked again, and what is kept is how it ended', async () => {
      global.fetch = jest.fn()
        .mockRejectedValueOnce(new Error('ECONNREFUSED'))
        .mockRejectedValueOnce(new Error('ECONNREFUSED'))
        .mockResolvedValue(answers(200));
      const wait = jest.fn(async () => {});
      const r = await am.seedConfig(env, { delays: [10, 20, 30], wait });
      expect(wait.mock.calls).toEqual([[10], [20]]);
      expect(global.fetch).toHaveBeenCalledTimes(3);
      expect(r).toMatchObject({ ok: true, reloaded: true, reloadStatus: 200, error: null });
      expect(am.alertingFile(env).last_error).toBeNull();
    });

    test('Alertmanager never there: asked once per pause and no more, the failure kept', async () => {
      global.fetch = jest.fn().mockRejectedValue(new Error('ECONNREFUSED'));
      const wait = jest.fn(async () => {});
      const r = await am.seedConfig(env, { delays: [10, 20, 30], wait });
      expect(global.fetch).toHaveBeenCalledTimes(4);
      expect(r).toMatchObject({ ok: false, written: true, reloaded: false, reloadStatus: 0 });
      expect(r.error).toMatch(/returned no response: ECONNREFUSED/);
      expect(am.alertingFile(env)).toMatchObject({ state: 'recipients', last_error: r.error });
    });

    test('an answer of Alertmanager, even a refusal, is not asked again', async () => {
      global.fetch = jest.fn().mockResolvedValue(answers(500, 'failed to reload config'));
      const wait = jest.fn(async () => {});
      const r = await am.seedConfig(env, { delays: [10, 20], wait });
      expect(wait).not.toHaveBeenCalled();
      expect(global.fetch).toHaveBeenCalledTimes(1);
      expect(r.error).toMatch(/returned 500: failed to reload config/);
    });

    test('by default it waits by itself, for about two minutes in all', async () => {
      const total = am.SEED_RELOAD_DELAYS_MS.reduce((a, b) => a + b, 0);
      expect(total).toBeGreaterThanOrEqual(60000);
      expect(total).toBeLessThanOrEqual(180000);
      global.fetch = jest.fn().mockRejectedValueOnce(new Error('ECONNREFUSED')).mockResolvedValue(answers(200));
      const r = await am.seedConfig(env, { delays: [1] });
      expect(r.ok).toBe(true);
      expect(global.fetch).toHaveBeenCalledTimes(2);
    });
  });

  test('seedConfig on Kubernetes: nothing written, the commands instead', async () => {
    nothingSet();
    const write = jest.spyOn(fs, 'writeFileSync').mockImplementation(() => {});
    jest.spyOn(fs, 'mkdirSync').mockImplementation(() => {});
    const r = await am.seedConfig({ KUBERNETES_SERVICE_HOST: '10.43.0.1' });
    expect(write).not.toHaveBeenCalled();
    expect(global.fetch).not.toHaveBeenCalled();
    expect(r).toMatchObject({ mode: 'kubernetes', written: false, commands: am.KUBERNETES_COMMANDS });
  });

  describe('applyConfig, the button, is as before', () => {
    test('nothing set and no file: the error, and no file is written', async () => {
      nothingSet();
      const r = await am.applyConfig(env);
      expect(r).toMatchObject({ ok: false, written: false, reloaded: false });
      expect(r.error).toMatch(/SMTP_HOST is empty/);
      expect(r.silent).toBeUndefined();
      expect(fs.existsSync(file)).toBe(false);
      expect(global.fetch).not.toHaveBeenCalled();
    });

    test('all set: the file made from Server Config, at the path of the environment given', async () => {
      allSet();
      const r = await am.applyConfig(env);
      expect(r).toMatchObject({ ok: true, written: true, reloaded: true, configPath: file });
      expect(fs.readFileSync(file, 'utf8')).toBe(am.renderConfig());
    });
  });

  describe('alertingFile — what Server Config says', () => {
    test('a server started without the volume: not_shared, nothing about a file', () => {
      expect(am.alertingFile({})).toEqual({ state: 'not_shared', writable: null, path: null, last_error: null, last_error_at: null });
      // On Kubernetes with no path named too: the route does not ask there.
      expect(am.alertingFile({ KUBERNETES_SERVICE_HOST: '10.43.0.1' }).state).toBe('not_shared');
    });

    test('the state of the file, its path, and whether the server\'s user can write it', () => {
      fs.writeFileSync(file, STOCK);
      expect(am.alertingFile(env)).toEqual({ state: 'not_oscars', writable: true, path: file, last_error: null, last_error_at: null });
      const access = jest.spyOn(fs, 'accessSync').mockImplementation(refused('EACCES'));
      expect(am.alertingFile(env)).toMatchObject({ state: 'not_oscars', writable: false });
      expect(access).toHaveBeenCalledWith(file, fs.constants.W_OK);
    });

    test('no file: what counts is the nearest folder that exists', () => {
      const deep = path.join(folder, 'a', 'b', 'alertmanager.yml');
      expect(am.alertingFile({ ALERTMANAGER_CONFIG_PATH: deep })).toMatchObject({ state: 'missing', writable: true, path: deep });
      const access = jest.spyOn(fs, 'accessSync').mockImplementation(refused('EACCES'));
      expect(am.alertingFile({ ALERTMANAGER_CONFIG_PATH: deep }).writable).toBe(false);
      expect(access).toHaveBeenCalledWith(folder, fs.constants.W_OK);
    });

    test('the reason of a refused write is kept with its time, and holds no secret of the settings', async () => {
      allSet();
      const write = jest.spyOn(fs, 'writeFileSync').mockImplementation(refused('EACCES'));
      const before = Date.now();
      const r = await am.applyConfig(env);
      write.mockRestore();
      const said = am.alertingFile(env);
      expect(said.last_error).toBe(r.error);
      expect(said.last_error).toContain(file);
      expect(said.last_error).not.toContain('xsmtpsib-secret-1649');
      expect(Date.parse(said.last_error_at)).toBeGreaterThanOrEqual(before - 1000);
      expect(said.last_error_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    });

    test('a request that writes nothing does not erase it; a write and a reload that go through do', async () => {
      allSet();
      const write = jest.spyOn(fs, 'writeFileSync').mockImplementation(refused('EACCES'));
      const failed = await am.applyConfig(env);
      write.mockRestore();
      nothingSet();
      await am.applyConfig(env);
      expect(am.alertingFile(env).last_error).toBe(failed.error);
      fs.writeFileSync(file, STOCK);
      await am.seedConfig(env);
      expect(am.alertingFile(env).last_error).toBe(failed.error);
      allSet();
      expect((await am.applyConfig(env)).ok).toBe(true);
      expect(am.alertingFile(env)).toMatchObject({ state: 'recipients', last_error: null, last_error_at: null });
    });

    test('a reload that failed is kept too, cut to a length', async () => {
      allSet();
      global.fetch = jest.fn().mockResolvedValue(answers(500, 'x'.repeat(5000)));
      const r = await am.applyConfig(env);
      expect(r.error.length).toBeGreaterThan(5000);
      const said = am.alertingFile(env);
      expect(said.state).toBe('recipients');
      expect(said.last_error).toBe(r.error.slice(0, 600));
    });
  });

  describe('seedAtStart — what the log says, and never a rejection', () => {
    const logOf = () => ({ info: jest.fn(), warn: jest.fn() });
    const quick = { delays: [], wait: async () => {} };

    test('the file made from Server Config: one information line', async () => {
      allSet();
      const log = logOf();
      const r = await am.seedAtStart(log, env, quick);
      expect(r.ok).toBe(true);
      expect(log.info).toHaveBeenCalledWith({ configPath: file }, 'Alertmanager config seeded + reloaded on startup');
      expect(log.warn).not.toHaveBeenCalled();
    });

    test('the file that sends nothing: a warning that says what to set', async () => {
      nothingSet();
      const log = logOf();
      await am.seedAtStart(log, env, quick);
      expect(log.info).not.toHaveBeenCalled();
      expect(log.warn).toHaveBeenCalledTimes(1);
      expect(log.warn.mock.calls[0][1]).toMatch(/sends nothing: set the mail server and the alert recipients/);
      expect(log.warn.mock.calls[0][0]).toMatchObject({ configPath: file, reloaded: true });
    });

    test('a file left as it is: a warning that says so', async () => {
      nothingSet();
      fs.writeFileSync(file, STOCK);
      const log = logOf();
      await am.seedAtStart(log, env, quick);
      expect(log.warn.mock.calls[0][1]).toMatch(/the file in place was left as it is/);
      expect(log.warn.mock.calls[0][0].reason).toMatch(/SMTP_HOST is empty/);
    });

    test('a refused write: a warning with the result, which holds the reason', async () => {
      allSet();
      jest.spyOn(fs, 'writeFileSync').mockImplementation(refused('EACCES'));
      const log = logOf();
      await am.seedAtStart(log, env, quick);
      expect(log.warn.mock.calls[0][1]).toMatch(/did not fully succeed/);
      expect(log.warn.mock.calls[0][0].result.error).toMatch(/Could not write .*EACCES/);
    });

    test('anything thrown on the way is a warning, never a rejection', async () => {
      allSet();
      global.fetch = jest.fn().mockRejectedValue(new Error('ECONNREFUSED'));
      const log = logOf();
      const r = await am.seedAtStart(log, env, { delays: [1], wait: () => Promise.reject(new Error('boom')) });
      expect(r).toBeNull();
      expect(log.warn).toHaveBeenCalledWith({ err: 'boom' }, 'Alertmanager config seed on startup threw');
    });
  });
});
