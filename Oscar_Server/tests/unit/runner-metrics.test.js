// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * runner-metrics.test.js — #1129: with RUN_ISOLATION=isolated the runner
 * container says how loaded it is, and the server writes it in /metrics.
 *
 *   the question   runner-agent/protocol.js (a status request and its answer)
 *   the server     utils/runnerMetrics.js (asks, keeps, writes plain lines)
 *   the dashboard  OSCAR_Deploy/grafana/dashboards/oscar-overview.json
 *   the rule       OSCAR_Deploy/prometheus/alerts/oscar-alerts.yml, group
 *                  oscar.host, and its cases for `promtool test rules`
 *
 * The agent's own side is in tests/integration/runner-agent.test.js. No
 * Prometheus runs here: this file reads the texts.
 */

const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const yaml = require('js-yaml');
const P = require('../../src/runner-agent/protocol');
const R = require('../../src/utils/runnerMetrics');

const REPO_ROOT = path.join(__dirname, '..', '..', '..');
const read = (file) => fs.readFileSync(path.join(REPO_ROOT, file), 'utf8');
const TOKEN = 't'.repeat(40);
const FIGURES = { processes: 3, residentBytes: 750_000_000, memoryBytes: 2_000_000_000, memoryLimitBytes: 6_442_450_944 };

describe('the status request and its answer', () => {
  const ask = { v: 1, token: TOKEN, kind: 'status' };

  test('a request of this protocol, with the token, of the kind "status"', () => {
    expect(P.STATUS_KIND).toBe('status');
    expect(P.checkStatusRequest(ask, { token: TOKEN })).toEqual({ ok: true });
    expect(P.checkStatusRequest({ ...ask, v: 2 }, { token: TOKEN })).toEqual({ reason: 'not a request of this protocol' });
    expect(P.checkStatusRequest('status', { token: TOKEN })).toEqual({ reason: 'not a request of this protocol' });
    expect(P.checkStatusRequest({ ...ask, token: 'x'.repeat(40) }, { token: TOKEN })).toEqual({ reason: 'not authorised' });
    expect(P.checkStatusRequest({ v: 1, kind: 'status' }, { token: TOKEN })).toEqual({ reason: 'not authorised' });
    expect(P.checkStatusRequest({ ...ask, kind: 'bru' }, { token: TOKEN })).toEqual({ reason: 'unknown kind' });
  });

  test('the token is looked at before the kind: a caller without it learns nothing of the kinds', () => {
    expect(P.checkStatusRequest({ v: 1, token: 'wrong', kind: 'anything' }, { token: TOKEN })).toEqual({ reason: 'not authorised' });
  });

  test('an answer is its four figures and nothing else of what was given', () => {
    expect(P.STATUS_FIGURES).toEqual(['processes', 'residentBytes', 'memoryBytes', 'memoryLimitBytes']);
    expect(P.statusFigures({ t: 'status', ...FIGURES, runId: 'abc', cwd: '/runs/x', args: ['--env'] })).toEqual(FIGURES);
  });

  test('a figure is a finite number of 0 or more, else null', () => {
    const given = { t: 'status', processes: 0, residentBytes: -1, memoryBytes: '2000', memoryLimitBytes: Infinity };
    expect(P.statusFigures(given)).toEqual({ processes: 0, residentBytes: null, memoryBytes: null, memoryLimitBytes: null });
    expect(P.statusFigures({ t: 'status' })).toEqual({ processes: null, residentBytes: null, memoryBytes: null, memoryLimitBytes: null });
    expect(P.statusFigures({ t: 'status', processes: Number.NaN, residentBytes: null, memoryBytes: [1], memoryLimitBytes: 1.5 }))
      .toEqual({ processes: null, residentBytes: null, memoryBytes: null, memoryLimitBytes: 1.5 });
  });

  test('anything that is not a status answer is none', () => {
    for (const msg of [null, undefined, 'status', 7, [], { t: 'refused', reason: 'not authorised' }, { t: 'started' }, { ...FIGURES }]) {
      expect(P.statusFigures(msg)).toBeNull();
    }
  });
});

// A stand-in for the agent: what it is sent, and what it does with a connection.
function standIn(behave) {
  const received = [];
  const sockets = new Set();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    socket.on('data', (chunk) => {
      received.push(chunk.toString('utf8'));
      behave(socket);
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({
      port: server.address().port,
      received,
      close: () => new Promise((done) => {
        for (const socket of sockets) socket.destroy();
        server.close(done);
      }),
    }));
  });
}

describe('askAgent: one question to the agent, never an error', () => {
  const open = [];
  afterEach(async () => {
    while (open.length > 0) await open.pop().close();
  });
  async function agent(behave) {
    const made = await standIn(behave);
    open.push(made);
    return made;
  }
  const to = (made) => ({ host: '127.0.0.1', port: made.port, token: TOKEN });

  test('it sends one request line, with the token, and resolves the figures answered', async () => {
    const made = await agent((socket) => socket.end(P.line({ t: 'status', ...FIGURES, runId: 'not kept' })));
    expect(await R.askAgent(to(made))).toEqual(FIGURES);
    expect(made.received.join('')).toBe(`${JSON.stringify({ v: 1, token: TOKEN, kind: 'status' })}\n`);
  });

  test('an answer in several pieces is read once whole', async () => {
    const text = P.line({ t: 'status', ...FIGURES });
    const made = await agent((socket) => {
      socket.write(text.slice(0, 20));
      setTimeout(() => socket.end(text.slice(20)), 30);
    });
    expect(await R.askAgent(to(made))).toEqual(FIGURES);
  });

  test.each([
    ['a refusal', (socket) => socket.end(P.line({ t: 'refused', reason: 'unknown kind' }))],
    ['something that is not JSON', (socket) => socket.end('not json\n')],
    ['another message of the protocol', (socket) => socket.end(P.line({ t: 'started' }))],
    ['a connection closed without a word', (socket) => socket.end()],
    ['a connection reset', (socket) => socket.destroy()],
    ['a line longer than the protocol allows', (socket) => socket.end(`${'x'.repeat(P.MAX_LINE + 10)}\n`)],
    ['a line that never ends, on a connection kept open', (socket) => socket.write('x'.repeat(P.MAX_LINE + 10))],
  ])('%s gives no figures, at once: the time allowed is not waited for', async (_what, behave) => {
    const made = await agent(behave);
    const started = Date.now();
    expect(await R.askAgent(to(made), { timeoutMs: 60_000 })).toBeNull();
    expect(Date.now() - started).toBeLessThan(4000);
  });

  test('only the first line counts: figures that follow a refusal are not taken', async () => {
    const made = await agent((socket) => socket.end(P.line({ t: 'refused', reason: 'no' }) + P.line({ t: 'status', ...FIGURES })));
    expect(await R.askAgent(to(made))).toBeNull();
  });

  test('an agent that says nothing is given up after the time allowed, and its connection closed', async () => {
    let closed = 0;
    const made = await agent((socket) => socket.on('close', () => { closed += 1; }));
    const started = Date.now();
    expect(await R.askAgent(to(made), { timeoutMs: 120 })).toBeNull();
    expect(Date.now() - started).toBeGreaterThanOrEqual(100);
    expect(Date.now() - started).toBeLessThan(1400);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(closed).toBe(1);
    expect(R.TIMEOUT_MS).toBe(1500);
  });

  test('nothing listening, or a connection that cannot be made, gives no figures', async () => {
    const made = await standIn(() => {});
    await made.close();
    expect(await R.askAgent(to(made))).toBeNull();
    const connect = () => { throw new Error('no network here'); };
    expect(await R.askAgent({ host: '127.0.0.1', port: 1, token: TOKEN }, { connect })).toBeNull();
  });
});

describe('runnerStatus: asked in isolated mode, one question at a time, kept ten seconds', () => {
  const ISOLATED = { RUN_ISOLATION: 'isolated', RUN_AGENT_TOKEN: TOKEN };
  beforeEach(() => R.forget());
  afterAll(() => R.forget());

  // A clock and an agent that count.
  function world(answers) {
    const state = { time: 1_000_000, asked: [] };
    return {
      state,
      now: () => state.time,
      ask: async (agent) => {
        state.asked.push(agent);
        const next = answers.length > 1 ? answers.shift() : answers[0];
        if (next instanceof Error) throw next;
        return next;
      },
    };
  }

  test('in any other mode nothing is asked', async () => {
    const w = world([FIGURES]);
    for (const env of [{}, { RUN_ISOLATION: 'local', RUN_AGENT_TOKEN: TOKEN }, { RUN_ISOLATION: 'pod', RUN_AGENT_TOKEN: TOKEN }, { RUN_ISOLATION: 'other', RUN_AGENT_TOKEN: TOKEN }]) {
      expect(await R.runnerStatus({ env, ask: w.ask, now: w.now })).toBeNull();
    }
    expect(w.state.asked).toEqual([]);
  });

  test('the mode is read as the launcher reads it; the agent is where the launcher finds it', () => {
    expect(R.agentOf({ RUN_ISOLATION: ' Isolated ', RUN_AGENT_TOKEN: TOKEN })).toEqual({ host: '127.0.0.1', port: 3002, token: TOKEN });
    expect(R.agentOf({ ...ISOLATED, RUN_AGENT_HOST: 'oscar-runner', RUN_AGENT_PORT: '4100' })).toEqual({ host: 'oscar-runner', port: 4100, token: TOKEN });
    const launcher = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'worker', 'launcher.js'), 'utf8');
    expect(launcher).toContain("host: process.env.RUN_AGENT_HOST || '127.0.0.1',");
    expect(launcher).toContain("port: Number.parseInt(process.env.RUN_AGENT_PORT || '3002', 10),");
  });

  test('with settings no run could start with, nothing is asked', async () => {
    const w = world([FIGURES]);
    const bad = [
      { RUN_ISOLATION: 'isolated' },
      { RUN_ISOLATION: 'isolated', RUN_AGENT_TOKEN: 'x'.repeat(P.MIN_TOKEN_LENGTH - 1) },
      { ...ISOLATED, RUN_AGENT_PORT: 'http' },
      { ...ISOLATED, RUN_AGENT_PORT: '0' },
      { ...ISOLATED, RUN_AGENT_PORT: '65536' },
    ];
    for (const env of bad) expect(await R.runnerStatus({ env, ask: w.ask, now: w.now })).toBeNull();
    expect(w.state.asked).toEqual([]);
    expect(R.agentOf({ RUN_ISOLATION: 'isolated', RUN_AGENT_TOKEN: 'x'.repeat(P.MIN_TOKEN_LENGTH) })).not.toBeNull();
    expect(R.agentOf({ ...ISOLATED, RUN_AGENT_PORT: '65535' })).not.toBeNull();
  });

  test('the answer is kept ten seconds, then asked again', async () => {
    const later = { ...FIGURES, processes: 9 };
    const w = world([FIGURES, later]);
    const status = () => R.runnerStatus({ env: ISOLATED, ask: w.ask, now: w.now });
    expect(await status()).toEqual(FIGURES);
    expect(w.state.asked).toEqual([{ host: '127.0.0.1', port: 3002, token: TOKEN }]);
    w.state.time += R.CACHE_MS - 1;
    expect(await status()).toEqual(FIGURES);
    expect(w.state.asked).toHaveLength(1);
    w.state.time += 1;
    expect(await status()).toEqual(later);
    expect(w.state.asked).toHaveLength(2);
    expect(R.CACHE_MS).toBe(10_000);
  });

  test('readers at the same moment share one question', async () => {
    let release;
    const asked = [];
    const ask = (agent) => new Promise((resolve) => { asked.push(agent); release = () => resolve(FIGURES); });
    const both = [R.runnerStatus({ env: ISOLATED, ask }), R.runnerStatus({ env: ISOLATED, ask }), R.runnerStatus({ env: ISOLATED, ask })];
    await new Promise((resolve) => setImmediate(resolve));
    expect(asked).toHaveLength(1);
    release();
    expect(await Promise.all(both)).toEqual([FIGURES, FIGURES, FIGURES]);
    expect(await R.runnerStatus({ env: ISOLATED, ask })).toEqual(FIGURES);
    expect(asked).toHaveLength(1);
  });

  test('an agent that does not answer is not asked again at once: "no figures" is kept as long', async () => {
    const w = world([null, FIGURES]);
    const status = () => R.runnerStatus({ env: ISOLATED, ask: w.ask, now: w.now });
    expect(await status()).toBeNull();
    expect(await status()).toBeNull();
    expect(w.state.asked).toHaveLength(1);
    w.state.time += R.CACHE_MS;
    expect(await status()).toEqual(FIGURES);
  });

  test('a question that fails gives no figures, and the next one is asked', async () => {
    const w = world([new Error('socket fell over'), undefined, FIGURES]);
    const status = () => R.runnerStatus({ env: ISOLATED, ask: w.ask, now: w.now });
    expect(await status()).toBeNull();
    w.state.time += R.CACHE_MS;
    expect(await status()).toBeNull();
    w.state.time += R.CACHE_MS;
    expect(await status()).toEqual(FIGURES);
    expect(w.state.asked).toHaveLength(3);
  });

  test('forget() drops what was kept', async () => {
    const w = world([FIGURES]);
    const status = () => R.runnerStatus({ env: ISOLATED, ask: w.ask, now: w.now });
    await status();
    R.forget();
    await status();
    expect(w.state.asked).toHaveLength(2);
  });
});

describe('the lines of /metrics', () => {
  test('four families, each with its HELP and TYPE, plain numbers without a label', () => {
    expect(R.runnerMetricsText(FIGURES)).toBe([
      '# HELP oscar_runner_processes Processes the runner container runs for runs (RUN_ISOLATION=isolated).',
      '# TYPE oscar_runner_processes gauge',
      'oscar_runner_processes 3',
      '# HELP oscar_runner_processes_resident_memory_bytes Resident memory of the processes the runner container runs for runs.',
      '# TYPE oscar_runner_processes_resident_memory_bytes gauge',
      'oscar_runner_processes_resident_memory_bytes 750000000',
      '# HELP oscar_runner_memory_bytes Memory the runner container uses (cgroup).',
      '# TYPE oscar_runner_memory_bytes gauge',
      'oscar_runner_memory_bytes 2000000000',
      '# HELP oscar_runner_memory_limit_bytes Memory limit of the runner container (cgroup), when it has one.',
      '# TYPE oscar_runner_memory_limit_bytes gauge',
      'oscar_runner_memory_limit_bytes 6442450944',
      '',
    ].join('\n'));
  });

  test('no figures, no line: a runner that does not answer never reads 0', () => {
    expect(R.runnerMetricsText(null)).toBe('');
    expect(R.runnerMetricsText(undefined)).toBe('');
    expect(R.runnerMetricsText({ processes: null, residentBytes: null, memoryBytes: null, memoryLimitBytes: null })).toBe('');
  });

  test('a figure that could not be read has no line; the others have theirs', () => {
    const text = R.runnerMetricsText({ processes: 0, residentBytes: null, memoryBytes: 1_000, memoryLimitBytes: null });
    expect(text).toContain('\noscar_runner_processes 0\n');
    expect(text).toContain('\noscar_runner_memory_bytes 1000\n');
    expect(text).not.toContain('resident_memory');
    expect(text).not.toContain('limit');
  });
});

// The dashboard and the rule name only what the server writes.
describe('the dashboard and the alert', () => {
  const NAMES = /\boscar_runner_[a-z0-9_]*/g;
  const written = new Set(R.runnerMetricsText(FIGURES).split('\n').filter((l) => l && !l.startsWith('#')).map((l) => l.split(' ')[0]));
  const namesIn = (texts) => [...new Set(texts.flatMap((t) => t.match(NAMES) || []))].sort();
  const dashboard = JSON.parse(read('OSCAR_Deploy/grafana/dashboards/oscar-overview.json'));
  const panel = (title) => dashboard.panels.find((p) => p.title === title);
  const exprsOf = (p) => (p.targets || []).map((t) => t.expr);

  const RULES_FILE = 'OSCAR_Deploy/prometheus/alerts/oscar-alerts.yml';
  const UNIT_TESTS = 'OSCAR_Deploy/prometheus/tests/runner-memory.test.yml';
  const NAME = 'OscarRunnerMemoryHigh';
  const rule = yaml.load(read(RULES_FILE)).groups.find((g) => g.name === 'oscar.host').rules.find((r) => r.alert === NAME);
  const unitTests = yaml.load(read(UNIT_TESTS));
  const cases = unitTests.tests.flatMap((t) => t.alert_rule_test.map((c) => ({ ...c, test: t.name })));

  test('every runner metric of OSCAR · Overview is one the server writes, and the four are shown', () => {
    const names = namesIn(dashboard.panels.flatMap(exprsOf));
    expect(names).toEqual([...written].sort());
    expect(names).toHaveLength(4);
    const ids = dashboard.panels.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test('Run processes counts the server\'s and the runner\'s; without a runner it is the server\'s alone', () => {
    expect(exprsOf(panel('Run processes'))).toEqual(['oscar_run_processes + (oscar_runner_processes or oscar_run_processes * 0)']);
    expect(exprsOf(panel('Run processes and active runs'))).toEqual(['oscar_run_processes', 'oscar_active_runs', 'oscar_runner_processes']);
    expect(exprsOf(panel('Memory of the run processes'))).toContain('oscar_runner_processes_resident_memory_bytes');
  });

  test('Runner memory against its limit is in the OSCAR host row, in bytes, in a place of its own', () => {
    const p = panel('Runner memory against its limit');
    expect(exprsOf(p)).toEqual(['oscar_runner_memory_bytes', 'oscar_runner_memory_limit_bytes']);
    expect(p.fieldConfig.defaults.unit).toBe('bytes');
    const row = dashboard.panels.find((x) => x.type === 'row' && x.title.startsWith('OSCAR host'));
    const nextRow = dashboard.panels.filter((x) => x.type === 'row' && x.gridPos.y > row.gridPos.y).sort((a, b) => a.gridPos.y - b.gridPos.y)[0];
    expect(p.gridPos.y).toBeGreaterThan(row.gridPos.y);
    expect(p.gridPos.y + p.gridPos.h).toBeLessThanOrEqual(nextRow.gridPos.y);
    const overlaps = dashboard.panels.filter((x) => x !== p && x.type !== 'row'
      && x.gridPos.x < p.gridPos.x + p.gridPos.w && p.gridPos.x < x.gridPos.x + x.gridPos.w
      && x.gridPos.y < p.gridPos.y + p.gridPos.h && p.gridPos.y < x.gridPos.y + x.gridPos.h);
    expect(overlaps.map((x) => x.title)).toEqual([]);
  });

  test('the rule: above 85 % of the limit for five minutes, a warning, its words without a template', () => {
    expect(rule.expr).toBe('oscar_runner_memory_bytes / oscar_runner_memory_limit_bytes > 0.85');
    expect(rule.for).toBe('5m');
    expect(rule.labels).toEqual({ severity: 'warning' });
    expect(Object.keys(rule.annotations).sort()).toEqual(['description', 'runbook', 'summary']);
    expect(JSON.stringify(rule.annotations)).not.toContain('{{');
    expect(namesIn([rule.expr]).filter((n) => !written.has(n))).toEqual([]);
  });

  test('its cases for promtool read the rule file, give its words as they stand, and hold cases that fire and cases that do not', () => {
    expect(unitTests.rule_files).toEqual(['../alerts/oscar-alerts.yml']);
    expect(cases.every((c) => c.alertname === NAME)).toBe(true);
    const firing = cases.filter((c) => (c.exp_alerts || []).length > 0);
    const silent = cases.filter((c) => (c.exp_alerts || []).length === 0);
    expect(firing.length).toBeGreaterThanOrEqual(1);
    expect(silent.length).toBeGreaterThanOrEqual(4);
    for (const c of firing) {
      expect(c.exp_alerts).toHaveLength(1);
      expect(c.exp_alerts[0].exp_annotations).toEqual(rule.annotations);
      expect(c.exp_alerts[0].exp_labels).toEqual({ ...rule.labels, job: 'oscar-server', instance: 'oscar:3001' });
    }
    // The series the cases feed are the two the rule reads.
    const series = unitTests.tests.flatMap((t) => t.input_series.map((s) => s.series.split('{')[0]));
    expect([...new Set(series)].sort()).toEqual(['oscar_runner_memory_bytes', 'oscar_runner_memory_limit_bytes']);
  });

  test('a cluster takes the rule too: its runner is a container of OSCAR\'s pod', () => {
    const cluster = yaml.loadAll(read('OSCAR_Deploy/kubernetes/monitoring/oscar/prometheus-rules.yaml'));
    const rules = cluster.flatMap((doc) => (doc?.spec?.groups || []).flatMap((g) => g.rules));
    expect(rules.find((r) => r.alert === NAME)).toEqual(rule);
  });

  test('the runbook names a heading of Metrics and monitoring, which gives the metrics and the alert; the guide lists the alert', () => {
    const doc = read('Documentation/Server_Operations/metrics-and-monitoring.md');
    const heading = doc.split('\n').find((l) => /^#+ The runner container \(#1129\)$/.test(l));
    expect(heading).toBeDefined();
    const anchor = heading.replace(/^#+ /, '').toLowerCase().replace(/[^a-z0-9 -]/g, '').replaceAll(' ', '-');
    expect(rule.annotations.runbook).toBe(`Documentation/Server_Operations/metrics-and-monitoring.md#${anchor}`);
    for (const name of written) expect(doc).toContain(`\`${name}\``);
    expect(doc).toContain(NAME);
    expect(read('Documentation/Server_Operations/OSCAR - Server Admin Guide.md')).toContain(`\`${NAME}\``);
  });
});
