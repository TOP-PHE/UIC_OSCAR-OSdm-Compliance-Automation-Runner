// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * workflow-events.test.js — what starts a workflow, and the labels the
 * repository's own configuration asks GitHub for.
 *
 * No workflow is started by `pull_request_target`. Since 2 December 2026
 * GitHub blocks that event by default in public repositories: a run then ends
 * "Startup failure" with no job, so no check shows on the pull request and
 * nothing fails where a person looks. The path labeler did that for a week.
 * A workflow that needs the event needs an Actions policy first, which is a
 * setting of the repository (Documentation/Server_Operations/OSCAR - GitHub
 * and CI set-up.md, § 6): this test fails so that the question is asked.
 *
 * The labeler runs on `pull_request` instead, which gives a pull request from
 * a fork a read-only token: its job leaves those out rather than fail.
 *
 * A label exists only in GitHub's settings, which no test reads. Dependabot
 * does not create a missing label: it comments on each of its pull requests.
 * So its configuration names only `dependencies` and the labels the path
 * labeler applies, which are known to exist.
 */

const fs = require('node:fs');
const path = require('node:path');
const yaml = require('js-yaml');

const GITHUB = path.resolve(__dirname, '../../../.github');
const DIR = path.join(GITHUB, 'workflows');
const FILES = fs.readdirSync(DIR).filter((name) => name.endsWith('.yml') || name.endsWith('.yaml')).sort((a, b) => a.localeCompare(b));
const read = (file) => yaml.load(fs.readFileSync(file, 'utf8'));
const workflow = (name) => read(path.join(DIR, name));

// `on:` is one event, a list of events, or events with their filters. A YAML
// 1.1 reader takes the key `on` for the boolean true: both are looked at.
function eventsOf(doc) {
  const on = doc.on === undefined ? doc.true : doc.on;
  if (typeof on === 'string') return [on];
  if (Array.isArray(on)) return on;
  return Object.keys(on || {});
}

describe('what starts a workflow', () => {
  test('there are workflows to read, and each names its events', () => {
    expect(FILES.length).toBeGreaterThan(10);
    for (const name of FILES) expect(eventsOf(workflow(name)).length).toBeGreaterThan(0);
  });

  test('the events are read in each of the three forms `on:` takes', () => {
    expect(eventsOf(yaml.load('on: pull_request_target'))).toEqual(['pull_request_target']);
    expect(eventsOf(yaml.load('on: [push, pull_request_target]'))).toEqual(['push', 'pull_request_target']);
    expect(eventsOf(yaml.load('on:\n  pull_request_target:\n    types: [opened]\n  push:'))).toEqual(['pull_request_target', 'push']);
    expect(eventsOf({ true: { pull_request_target: null } })).toEqual(['pull_request_target']);
  });

  test.each(FILES)('%s is not started by pull_request_target', (name) => {
    expect(eventsOf(workflow(name))).not.toContain('pull_request_target');
  });
});

describe('labeler.yml', () => {
  const doc = workflow('labeler.yml');
  const job = doc.jobs.label;

  test('it runs on pull requests, when one is opened, reopened or pushed to', () => {
    expect(doc.on).toEqual({ pull_request: { types: ['opened', 'synchronize', 'reopened'] } });
  });

  test('it asks for the pull request write permission, which Dependabot pull requests need, and no other', () => {
    expect(doc.permissions).toEqual({ contents: 'read', 'pull-requests': 'write' });
    expect(job.permissions).toBeUndefined();
  });

  test('a pull request from a fork is left out: its token cannot write a label', () => {
    expect(job.if).toBe('github.event.pull_request.head.repo.full_name == github.repository');
  });

  test('it runs the labeler alone, with the rules of .github/labeler.yml, and checks nothing out', () => {
    expect(job.steps).toHaveLength(1);
    const [step] = job.steps;
    expect(step.uses).toMatch(/^actions\/labeler@[0-9a-f]{40}$/);
    expect(step.with['configuration-path']).toBe('.github/labeler.yml');
    expect(step.run).toBeUndefined();
  });
});

describe('the labels dependabot.yml asks for', () => {
  const rules = read(path.join(GITHUB, 'labeler.yml'));
  const updates = read(path.join(GITHUB, 'dependabot.yml')).updates;
  const known = ['dependencies', ...Object.keys(rules)];
  const entries = updates.map((update) => [`${update['package-ecosystem']} in ${update.directory}`, update]);

  test('the path labeler has rules, and Dependabot has entries with labels', () => {
    expect(Object.keys(rules).length).toBeGreaterThan(5);
    expect(updates.length).toBeGreaterThan(3);
    for (const update of updates) expect(Array.isArray(update.labels)).toBe(true);
  });

  test.each(entries)('%s: `dependencies`, and only labels the path labeler applies', (_name, update) => {
    expect(update.labels).toContain('dependencies');
    expect(update.labels.filter((label) => !known.includes(label))).toEqual([]);
  });

  test.each([
    ['/Oscar_Server', 'server'],
    ['/Oscar_Server/bruno-cli', 'server'],
    ['/OSCAR_Deploy', 'deploy'],
    ['/', 'ci'],
  ])('an update in %s carries the label of its directory, %s', (directory, label) => {
    const there = updates.filter((update) => update.directory === directory);
    expect(there.length).toBeGreaterThan(0);
    for (const update of there) expect(update.labels).toEqual(['dependencies', label]);
  });

  test('every directory Dependabot updates is one of those', () => {
    expect([...new Set(updates.map((update) => update.directory))].sort((a, b) => a.localeCompare(b)))
      .toEqual(['/', '/OSCAR_Deploy', '/Oscar_Server', '/Oscar_Server/bruno-cli']);
  });
});
