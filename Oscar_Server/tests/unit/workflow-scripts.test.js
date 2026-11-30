// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * workflow-scripts.test.js — what a workflow's script is made of.
 *
 * A value of a step (an output, an input, a field of the event) reaches a
 * script through `env:`, never written into the script's text: the text is
 * what the runner executes, so a value written there is executed with it.
 * The release workflows hold what tags and deploys; the rule is held for
 * every workflow.
 *
 * The auto-tag workflow turns two values read from files of the commit into
 * tag names: it takes only a version written as one.
 */

const fs = require('node:fs');
const path = require('node:path');
const yaml = require('js-yaml');

const DIR = path.resolve(__dirname, '../../../.github/workflows');
const FILES = fs.readdirSync(DIR).filter((name) => name.endsWith('.yml') || name.endsWith('.yaml')).sort((a, b) => a.localeCompare(b));
const workflow = (name) => yaml.load(fs.readFileSync(path.join(DIR, name), 'utf8'));
const stepsOf = (doc) => Object.values(doc.jobs || {}).flatMap((job) => job.steps || []);

describe('every workflow', () => {
  test('there are workflows to read, the release ones among them', () => {
    expect(FILES.length).toBeGreaterThan(10);
    for (const name of ['auto-tag-on-release.yml', 'promote-release.yml', 'simulator-deploy.yml', 'refresh-collection.yml']) expect(FILES).toContain(name);
  });

  test.each(FILES)('%s: no script holds an expression; values come through env', (name) => {
    const written = stepsOf(workflow(name))
      .filter((step) => typeof step.run === 'string' && step.run.includes('${{'))
      .map((step) => step.name || step.id || '(a step without a name)');
    expect(written).toEqual([]);
  });
});

describe('auto-tag-on-release.yml', () => {
  const steps = stepsOf(workflow('auto-tag-on-release.yml'));
  const compute = steps.find((step) => step.id === 'tags');
  const summary = steps.find((step) => step.name === 'Job summary');

  test('the summary reads the two tags from its environment', () => {
    expect(summary.env).toEqual({
      SERVER_TAG: '${{ steps.tags.outputs.server_tag }}',
      RELEASE_TAG: '${{ steps.tags.outputs.release_tag }}',
    });
    expect(summary.run).toContain('"$SERVER_TAG"');
    expect(summary.run).toContain('"$RELEASE_TAG"');
  });

  test('the two tag pushes read their tag from the environment too', () => {
    const pushes = steps.filter((step) => /^Push (server|release) tag$/.test(step.name || ''));
    expect(pushes).toHaveLength(2);
    for (const step of pushes) {
      expect(Object.keys(step.env)).toEqual(['TAG']);
      expect(step.run).toContain('git tag -a "$TAG"');
    }
  });

  test('a version is taken only when written as one, before anything is written or tagged', () => {
    const script = compute.run;
    expect(script).toContain(String.raw`version_re='^[0-9]+\.[0-9]+\.[0-9]+$'`);
    expect(script).toContain(String.raw`release_re='^[0-9]{4}\.[0-9]+$'`);
    // Each value is checked before its tag is named and before the step's output is written.
    const order = (first, then) => script.indexOf(first) > -1 && script.indexOf(first) < script.indexOf(then);
    expect(order('! "$new_server" =~ $version_re', 'candidate="server-v${new_server}"')).toBe(true);
    expect(order('! "$new_server" =~ $version_re', 'echo "server_tag=')).toBe(true);
    expect(order('! "$new_release" =~ $release_re', 'candidate="release-${new_release}"')).toBe(true);
    expect(order('! "$new_release" =~ $release_re', 'echo "release_tag=')).toBe(true);
    expect(script.match(/exit 1/g)).toHaveLength(2);
    expect(script.startsWith('set -euo pipefail')).toBe(true);
  });

  test('the two patterns take the versions of this repository and nothing else', () => {
    // The same patterns, as this test writes them.
    const version = /^[0-9]+\.[0-9]+\.[0-9]+$/;
    const release = /^[0-9]{4}\.[0-9]+$/;
    const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../package.json'), 'utf8'));
    const compat = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../compatibility.json'), 'utf8'));
    expect(pkg.version).toMatch(version);
    expect(compat.current_release).toMatch(release);
    for (const entry of compat.releases) {
      expect(entry.server).toMatch(version);
      expect(entry.release).toMatch(release);
    }
    for (const text of ['1.11', '1.11.604-rc1', 'v1.11.604', '1.11.604; id', '$(id)', ' 1.11.604', '1.11.604\nserver_tag=x', '1..604']) expect(version.test(text)).toBe(false);
    for (const text of ['26.645', '2026.645.1', '2026-645', '2026.645"; id; "', '2026.645\nrelease_tag=x', 'release-2026.645']) expect(release.test(text)).toBe(false);
  });
});
