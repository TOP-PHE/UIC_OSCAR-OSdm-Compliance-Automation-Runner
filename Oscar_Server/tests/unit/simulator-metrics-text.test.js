// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

// #1005: the simulator's metrics snapshot written for Prometheus. What the
// simulator answers is data from another host: it can never add a line or a
// label of its own.

const { renderSimulatorMetrics } = require('../../src/utils/simulatorMetricsText');

const SNAPSHOT = {
  version: '0.57.0',
  uptimeSeconds: 90,
  process: { residentBytes: 1000, heapUsedBytes: 200, heapTotalBytes: 300, cpuUserSeconds: 2.5, cpuSystemSeconds: 0.5, eventLoop: { p99Seconds: 0.012, maxSeconds: 0.04 } },
  host: {
    memoryTotal: 8000, memoryAvailable: 2000, swapTotal: 1000, swapFree: 750, cpus: 2,
    load: [0.5, 0.75, 1], cpuSeconds: { user: 10, idle: 90 }, disk: { total: 4096000, free: 1024000 },
  },
  requests: [{ provider: 'gamma', method: 'POST', status: 200, count: 2 }],
  durations: { buckets: [0.05, 1], byProvider: { gamma: { counts: [1, 2], sum: 0.73, count: 2 } } },
  rateLimited: { trusted: 1, others: 2 },
  store: { offer: 3 },
};

// Every sample line: name{labels} value, nothing else.
function isSample(line) {
  const [series, value, ...rest] = line.split(' ');
  if (rest.length > 0 || !Number.isFinite(Number(value))) return false;
  const open = series.indexOf('{');
  const name = open < 0 ? series : series.slice(0, open);
  if (!/^[a-z0-9_]+$/.test(name)) return false;
  if (open < 0) return true;
  if (!series.endsWith('}')) return false;
  return series.slice(open + 1, -1).split(',').every((pair) => /^[a-z]+="[A-Za-z0-9_.+-]*"$/.test(pair));
}
const expectSamples = (text) => {
  for (const line of text.trimEnd().split('\n').filter((l) => !l.startsWith('#'))) expect([line, isSample(line)]).toEqual([line, true]);
};

test('a snapshot becomes one family per metric, with HELP and TYPE once', () => {
  const text = renderSimulatorMetrics(SNAPSHOT, { up: true, configured: true });
  const lines = text.trimEnd().split('\n');
  expectSamples(text);
  expect(text).toContain('osdm_sim_info{version="0.57.0"} 1');
  expect(text).toContain('osdm_sim_requests_total{provider="gamma",method="POST",status="200"} 2');
  expect(text).toContain('osdm_sim_host_load{period="5m"} 0.75');
  expect(text).toContain('osdm_sim_host_cpu_seconds_total{mode="idle"} 90');
  expect(text).toContain('osdm_sim_rate_limited_total{trusted="false"} 2');
  expect(text).toContain('osdm_sim_store_entries{kind="offer"} 3');
  // The histogram: one family, buckets then +Inf, sum and count.
  const histogram = lines.filter((l) => l.includes('request_duration_seconds'));
  expect(histogram).toEqual([
    '# HELP osdm_sim_request_duration_seconds Time to answer a request, by provider.',
    '# TYPE osdm_sim_request_duration_seconds histogram',
    'osdm_sim_request_duration_seconds_bucket{provider="gamma",le="0.05"} 1',
    'osdm_sim_request_duration_seconds_bucket{provider="gamma",le="1"} 2',
    'osdm_sim_request_duration_seconds_bucket{provider="gamma",le="+Inf"} 2',
    'osdm_sim_request_duration_seconds_sum{provider="gamma"} 0.73',
    'osdm_sim_request_duration_seconds_count{provider="gamma"} 2',
  ]);
  const types = lines.filter((l) => l.startsWith('# TYPE ')).map((l) => l.split(' ')[2]);
  expect(new Set(types).size).toBe(types.length);
});

test('labels and values the simulator could make up are left out or written "other"', () => {
  const hostile = {
    ...SNAPSHOT,
    version: 'x"}\nfake_metric 1\n#',
    requests: [
      { provider: 'gamma"} 1\nevil{a="', method: 'POST', status: 200, count: 1 },
      { provider: 'beta', method: 'GET', status: 'abc', count: 'NaN' },
      { provider: 'beta', method: 'GET', status: 99999, count: 4 },
      null,
    ],
    host: { ...SNAPSHOT.host, memoryTotal: 'lots', cpuSeconds: { 'a b': 1 } },
    store: { offer: Infinity },
  };
  const text = renderSimulatorMetrics(hostile, { up: true, configured: true });
  expectSamples(text);
  expect(text).not.toContain('fake_metric');
  expect(text).not.toContain('evil');
  expect(text).toContain('osdm_sim_info{version="other"} 1');
  expect(text).toContain('osdm_sim_requests_total{provider="other",method="POST",status="200"} 1');
  expect(text).toContain('osdm_sim_requests_total{provider="beta",method="GET",status="other"} 4');
  expect(text).not.toContain('host_memory_total_bytes');
  expect(text).toContain('osdm_sim_host_cpu_seconds_total{mode="other"} 1');
  expect(text).not.toContain('store_entries');
});

test('unreachable or not set up: the two OSCAR gauges only', () => {
  expect(renderSimulatorMetrics(SNAPSHOT, { up: false, configured: true })).toBe(
    '# HELP oscar_simulator_configured Whether OSCAR has a simulator address and key (Admin, OSDM Simulator).\n'
    + '# TYPE oscar_simulator_configured gauge\noscar_simulator_configured 1\n'
    + "# HELP oscar_simulator_up Whether the simulator answered OSCAR's last read of its metrics.\n"
    + '# TYPE oscar_simulator_up gauge\noscar_simulator_up 0\n');
  expect(renderSimulatorMetrics(null, { up: false, configured: false })).not.toContain('oscar_simulator_up');
  // A broken snapshot (no buckets) still gives what it can.
  const text = renderSimulatorMetrics({ requests: 'x', durations: { buckets: ['a'] } }, { up: true, configured: true });
  expect(text).toContain('oscar_simulator_up 1');
  expect(text).not.toContain('request_duration');
});

// #1683: the simulator's check of its administration journal and of its accounts.
describe('the journal and the accounts (#1683)', () => {
  const { JOURNAL_STATES, ACCOUNT_KINDS } = require('../../src/utils/simulatorMetricsText');
  const linesOf = (journal) => renderSimulatorMetrics({ version: '0.90.0', journal }, { up: true, configured: true })
    .split('\n').filter((l) => l.startsWith('osdm_sim_journal') || l.startsWith('osdm_sim_accounts'));
  const checked = { state: 'broken', breaks: 2, tied: 41, checkedAtSeconds: 1798056000, accounts: { compared: 40, readable: true, no_line: 1, changed: 0, missing: 3 } };

  test('the state is one series per state, 1 for the one it is in; then the breaks, the time and the accounts by kind', () => {
    expect(linesOf(checked)).toEqual([
      'osdm_sim_journal_state{state="whole"} 0',
      'osdm_sim_journal_state{state="broken"} 1',
      'osdm_sim_journal_state{state="not_started"} 0',
      'osdm_sim_journal_state{state="unreadable"} 0',
      'osdm_sim_journal_breaks 2',
      'osdm_sim_journal_last_check_timestamp_seconds 1798056000',
      'osdm_sim_accounts_file_readable 1',
      'osdm_sim_accounts_unexplained{kind="no_line"} 1',
      'osdm_sim_accounts_unexplained{kind="changed"} 0',
      'osdm_sim_accounts_unexplained{kind="missing"} 3',
    ]);
    expect(JOURNAL_STATES).toEqual(['whole', 'broken', 'not_started', 'unreadable']);
    expect(ACCOUNT_KINDS).toEqual(['no_line', 'changed', 'missing']);
  });

  test('an accounts file that did not read is 0, and nothing is said of what was not compared', () => {
    const lines = linesOf({ ...checked, state: 'whole', accounts: { readable: false } });
    expect(lines).toContain('osdm_sim_accounts_file_readable 0');
    expect(lines.some((l) => l.startsWith('osdm_sim_accounts_unexplained'))).toBe(false);
  });

  test('a check that says nothing of the accounts still writes the journal\'s figures', () => {
    expect(linesOf({ state: 'whole', breaks: 0, checkedAtSeconds: 5 })).toEqual([
      'osdm_sim_journal_state{state="whole"} 1',
      'osdm_sim_journal_state{state="broken"} 0',
      'osdm_sim_journal_state{state="not_started"} 0',
      'osdm_sim_journal_state{state="unreadable"} 0',
      'osdm_sim_journal_breaks 0',
      'osdm_sim_journal_last_check_timestamp_seconds 5',
    ]);
  });

  test('a simulator that makes no check writes none of these: no alert of theirs can fire', () => {
    expect(linesOf(undefined)).toEqual([]);
    expect(linesOf(null)).toEqual([]);
    expect(linesOf('whole')).toEqual([]);
  });

  test('what the simulator could make up is left out: a state of its own, a number that is none, a name', () => {
    const lines = linesOf({
      state: 'whole"} 1\nosdm_sim_journal_state{state="made_up', breaks: 'many', tied: 1, checkedAtSeconds: Number.NaN,
      accounts: { readable: 'yes', no_line: '1', changed: Infinity, missing: 2, 'gamma/gamma.tst01': 1, differences: [{ provider: 'gamma', clientId: 'gamma.tst01' }] },
    });
    expect(lines).toEqual(['osdm_sim_accounts_unexplained{kind="missing"} 2']);
    const text = renderSimulatorMetrics({ journal: { ...checked, accounts: { ...checked.accounts, differences: [{ provider: 'gamma', clientId: 'gamma.tst01', kind: 'changed' }] } } }, { up: true, configured: true });
    expect(text).not.toContain('gamma.tst01');
  });

  test('nothing of the journal is written while the simulator does not answer', () => {
    const text = renderSimulatorMetrics({ journal: checked }, { up: false, configured: true });
    expect(text).not.toContain('osdm_sim_journal');
  });
});
