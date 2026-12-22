// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

// #1662: the Push step of publish-cluster-images.yml sends an image again
// when docker push fails. Release 2026.708's cluster images were not
// published: three runs of the job stopped on "unknown blob", on another
// layer each time. The step's own script is run here, as the workflow file
// holds it, with stand-ins for docker and sleep.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const yaml = require('js-yaml');

const REPO = path.resolve(__dirname, '../../..');
const WORKFLOW = fs.readFileSync(path.join(REPO, '.github/workflows/publish-cluster-images.yml'), 'utf8');
const job = yaml.load(WORKFLOW).jobs.publish;
const step = job.steps.find((s) => s.name === 'Push');

const PREFIX = 'ghcr.io/example';
const TAG = 'release-2026.001';
const BUNDLE = `${PREFIX}/oscar:${TAG}`;
const RUN = `${PREFIX}/oscar-run:${TAG}`;
const TRIES = Number(step.env.PUSH_TRIES);
const PAUSE = Number(step.env.PUSH_PAUSE_SECONDS);

// OSCAR_TEST_BASH=1 runs them on Windows too, under Git Bash.
const hasBash = (process.platform !== 'win32' || process.env.OSCAR_TEST_BASH === '1')
  && spawnSync('bash', ['-c', 'command -v grep'], { encoding: 'utf8' }).status === 0;
const bashTest = hasBash ? test : test.skip;

// It refuses the first $STUB_REFUSALS pushes of the image $STUB_REFUSED with
// the registry's words, and accepts every other push.
const DOCKER_STUB = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$STUB_DIR/docker.log"
if [ "$1" = push ] && [ "$2" = "$STUB_REFUSED" ]; then
  seen=$(grep -cxF "push $2" "$STUB_DIR/docker.log")
  if [ "$seen" -le "$STUB_REFUSALS" ]; then echo "unknown blob" >&2; exit 1; fi
fi
exit 0
`;
// The pause asked for is written down, and not waited for.
const SLEEP_STUB = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$STUB_DIR/sleep.log"
`;

describe('the Push step of publish-cluster-images.yml (#1662)', () => {
  let root;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-cluster-push-'));
    fs.mkdirSync(path.join(root, 'bin'));
    fs.writeFileSync(path.join(root, 'bin', 'docker'), DOCKER_STUB, { mode: 0o755 });
    fs.writeFileSync(path.join(root, 'bin', 'sleep'), SLEEP_STUB, { mode: 0o755 });
    fs.writeFileSync(path.join(root, 'step.sh'), step.run);
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  const linesOf = (name) => {
    const file = path.join(root, name);
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) : [];
  };

  // The step's script, with the image the registry refuses and how many times.
  function runStep(refused, refusals) {
    const r = spawnSync('bash', [path.join(root, 'step.sh')], {
      encoding: 'utf8',
      timeout: 60000,
      env: {
        ...process.env,
        PATH: `${path.join(root, 'bin')}${path.delimiter}${process.env.PATH}`,
        PREFIX,
        TAG,
        PUSH_TRIES: step.env.PUSH_TRIES,
        PUSH_PAUSE_SECONDS: step.env.PUSH_PAUSE_SECONDS,
        GITHUB_STEP_SUMMARY: path.join(root, 'summary.md'),
        STUB_DIR: root,
        STUB_REFUSED: refused,
        STUB_REFUSALS: String(refusals),
      },
    });
    return { status: r.status, out: `${r.stdout}${r.stderr}`, pushes: linesOf('docker.log'), pauses: linesOf('sleep.log'), summary: linesOf('summary.md').join('\n') };
  }

  test('it takes a few tries and a pause the job has time for, as plain values', () => {
    expect(TRIES).toBeGreaterThanOrEqual(3);
    expect(TRIES).toBeLessThanOrEqual(10);
    expect(PAUSE).toBeGreaterThanOrEqual(5);
    // Every try of both images refused: the pauses stay a small part of the job's time.
    expect(2 * (TRIES - 1) * PAUSE).toBeLessThan(job['timeout-minutes'] * 60 / 4);
    expect(step.run).not.toContain('${{');
    // One docker push in the workflow, the one that is tried again.
    expect(WORKFLOW.match(/^\s*(?:until |if |! )*docker push /gm)).toHaveLength(1);
    expect(step.run).toContain('until docker push "$image"; do');
  });

  bashTest('two images accepted at once are pushed once each, in order, without a pause', () => {
    const r = runStep('none', 0);
    expect(r.status).toBe(0);
    expect(r.pushes).toEqual([`push ${BUNDLE}`, `push ${RUN}`]);
    expect(r.pauses).toEqual([]);
    expect(r.out).not.toContain('::warning::');
    expect(r.summary).toContain(BUNDLE);
    expect(r.summary).toContain(RUN);
  });

  bashTest('an image refused twice is sent a third time, then the other image follows', () => {
    const r = runStep(BUNDLE, 2);
    expect(r.status).toBe(0);
    expect(r.pushes).toEqual([`push ${BUNDLE}`, `push ${BUNDLE}`, `push ${BUNDLE}`, `push ${RUN}`]);
    expect(r.pauses).toEqual([String(PAUSE), String(PAUSE)]);
    expect(r.out).toContain(`::warning::docker push ${BUNDLE} failed (try 1 of ${TRIES})`);
    expect(r.out).toContain(`::warning::docker push ${BUNDLE} failed (try 2 of ${TRIES})`);
    expect(r.out).not.toContain('::error::');
    expect(r.summary).toContain(RUN);
  });

  bashTest('the run image is sent again in the same way', () => {
    const r = runStep(RUN, 1);
    expect(r.status).toBe(0);
    expect(r.pushes).toEqual([`push ${BUNDLE}`, `push ${RUN}`, `push ${RUN}`]);
    expect(r.pauses).toEqual([String(PAUSE)]);
    expect(r.out).toContain(`::warning::docker push ${RUN} failed (try 1 of ${TRIES})`);
  });

  bashTest('the last try allowed still counts', () => {
    const r = runStep(BUNDLE, TRIES - 1);
    expect(r.status).toBe(0);
    expect(r.pushes.filter((l) => l === `push ${BUNDLE}`)).toHaveLength(TRIES);
    expect(r.pushes.at(-1)).toBe(`push ${RUN}`);
    expect(r.pauses).toHaveLength(TRIES - 1);
  });

  bashTest('an image always refused fails the step after the last try, and nothing else is pushed', () => {
    const r = runStep(BUNDLE, 1000);
    expect(r.status).toBe(1);
    expect(r.pushes).toEqual(new Array(TRIES).fill(`push ${BUNDLE}`));
    expect(r.pauses).toHaveLength(TRIES - 1);
    expect(r.out).toContain(`::error::docker push ${BUNDLE} failed ${TRIES} times: this image is not published.`);
    expect(r.summary).toBe('');
  });

  bashTest('a run image always refused fails the step too, and the summary names nothing', () => {
    const r = runStep(RUN, 1000);
    expect(r.status).toBe(1);
    expect(r.pushes).toEqual([`push ${BUNDLE}`, ...new Array(TRIES).fill(`push ${RUN}`)]);
    expect(r.out).toContain(`::error::docker push ${RUN} failed ${TRIES} times`);
    expect(r.summary).toBe('');
  });
});
