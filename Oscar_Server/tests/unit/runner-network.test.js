// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * runner-network.test.js — #1468: on the VPS, the container that executes
 * the runs shares a network with the server and with nothing else.
 *
 * Code a run executes is a provider's answer away from being someone else's.
 * The metrics overlay keeps Grafana, Loki and Promtail on a network the
 * server is not on; the runner container, which named no network, was on the
 * default one with Prometheus and Alertmanager.
 */

const fs = require('node:fs');
const path = require('node:path');
const yaml = require('js-yaml');

const DEPLOY = path.join(__dirname, '..', '..', '..', 'OSCAR_Deploy');
const load = (name) => yaml.load(fs.readFileSync(path.join(DEPLOY, name), 'utf8'));
const base = load('docker-compose.yml');
const metrics = load('docker-compose.metrics.yml');

// The networks of a service once the files are merged, as Docker Compose
// merges them: a service that names none is on "default".
function networksOf(name) {
  const named = [base, metrics].flatMap((file) => {
    const networks = file.services?.[name]?.networks;
    if (!networks) return [];
    return Array.isArray(networks) ? networks : Object.keys(networks);
  });
  return named.length > 0 ? [...new Set(named)].sort() : ['default'];
}

describe('the runner container and the networks of the VPS (#1468)', () => {
  test('the runner is on "runs" alone, the server on it and on the default network', () => {
    expect(networksOf('oscar-runner')).toEqual(['runs']);
    expect(networksOf('oscar')).toEqual(['default', 'runs']);
    expect(Object.keys(base.networks)).toEqual(['runs']);
    // A run calls its provider from there: the network is not closed to the outside.
    expect(base.networks.runs?.internal).not.toBe(true);
  });

  test('nothing else is on "runs": the runner reaches the server and no other container', () => {
    const others = [...Object.keys(base.services), ...Object.keys(metrics.services)]
      .filter((name) => name !== 'oscar' && name !== 'oscar-runner');
    expect(others.length).toBeGreaterThanOrEqual(5);
    for (const name of others) expect([name, networksOf(name).includes('runs')]).toEqual([name, false]);
    // And the runner shares no network with them.
    for (const name of others) {
      const shared = networksOf(name).filter((network) => networksOf('oscar-runner').includes(network));
      expect([name, shared]).toEqual([name, []]);
    }
  });

  test('the server still reaches Prometheus and Alertmanager, and they reach it', () => {
    for (const name of ['prometheus', 'alertmanager']) expect(networksOf(name)).toContain('default');
  });

  test('the runner still names the server by the address its runs call', () => {
    expect(base.services.oscar.environment.RUN_SERVER_URL).toBe('http://oscar:3001');
    expect(base.services.oscar.environment.RUN_AGENT_HOST).toBe('oscar-runner');
    expect(base.services['oscar-runner'].profiles).toEqual(['isolated']);
  });
});
