// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * image-scan-accepted.test.js — the rule of the weekly image scan and what
 * is accepted of it (#1693, OSCAR_Deploy/scans/check-image.js):
 *  - OSCAR's own images fail on HIGH and CRITICAL, a third-party image on
 *    CRITICAL;
 *  - a finding of a third-party image can be accepted, with its reason and
 *    the day the acceptance ends; never one of OSCAR's own images;
 *  - the list stays true: an entry that matches nothing fails, a finding
 *    past its entry's day fails again, an entry for an image that is not
 *    scanned fails.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO = path.join(__dirname, '..', '..', '..');
const C = require(path.join(REPO, 'OSCAR_Deploy', 'scans', 'check-image.js'));
const I = require(path.join(REPO, 'OSCAR_Deploy', 'scans', 'images.js'));

const NOW = Date.parse('2026-12-24T10:00:00Z');
const SAMPLE = 'grafana/alloy:v1.21.3@sha256:' + 'a'.repeat(64);
const OURS = 'ghcr.io/top-phe/oscar-server:release-2026.717';
const REASON = 'No published version of the image carries the fixed library, and the port is not reachable.';

const vuln = (id, pkg, severity, more = {}) => ({
  VulnerabilityID: id, PkgName: pkg, Severity: severity, InstalledVersion: '1.0.0', FixedVersion: '1.0.1', ...more,
});
const report = (...vulnerabilities) => ({ Results: [{ Target: 'usr/bin/tool (gobinary)', Vulnerabilities: vulnerabilities }] });
const entry = (more = {}) => ({
  image: 'grafana/alloy', id: 'CVE-2026-0001', package: 'example.org/lib', until: '2027-03-31', reason: REASON, ...more,
});
const list = (...images) => ({ about: 'test', images });

describe('the name of an image', () => {
  test('without its tag and its digest; a registry\'s port is not a tag', () => {
    expect(C.nameOf(SAMPLE)).toBe('grafana/alloy');
    expect(C.nameOf('node:24-slim@sha256:' + 'b'.repeat(64))).toBe('node');
    expect(C.nameOf('registry.k8s.io/kube-state-metrics/kube-state-metrics:v2.21.0')).toBe('registry.k8s.io/kube-state-metrics/kube-state-metrics');
    expect(C.nameOf('localhost:5000/team/tool:1.2')).toBe('localhost:5000/team/tool');
    expect(C.nameOf('quay.io/prometheus/node-exporter')).toBe('quay.io/prometheus/node-exporter');
    // A digest and no tag.
    expect(C.nameOf('quay.io/prometheus/node-exporter@sha256:' + 'c'.repeat(64))).toBe('quay.io/prometheus/node-exporter');
  });
});

describe('the rule', () => {
  test('a third-party image is counted on CRITICAL, one of OSCAR\'s on HIGH and CRITICAL', () => {
    expect(C.severitiesFor(SAMPLE)).toEqual(['CRITICAL']);
    expect(C.severitiesFor(OURS)).toEqual(['CRITICAL', 'HIGH']);
    const r = report(vuln('CVE-2026-0001', 'example.org/lib', 'CRITICAL'), vuln('CVE-2026-0002', 'example.org/other', 'HIGH'),
      vuln('CVE-2026-0003', 'example.org/low', 'MEDIUM'));
    expect(C.findingsOf(r, SAMPLE).map((f) => f.id)).toEqual(['CVE-2026-0001']);
    expect(C.findingsOf(r, OURS).map((f) => f.id)).toEqual(['CVE-2026-0001', 'CVE-2026-0002']);
  });

  test('a finding met in several places is one finding, counted', () => {
    const r = { Results: [
      { Target: 'a', Vulnerabilities: [vuln('CVE-2026-0001', 'example.org/lib', 'CRITICAL')] },
      { Target: 'b', Vulnerabilities: [vuln('CVE-2026-0001', 'example.org/lib', 'CRITICAL')] },
      { Target: 'c' },
    ] };
    expect(C.findingsOf(r, SAMPLE)).toEqual([expect.objectContaining({ id: 'CVE-2026-0001', target: 'a', times: 2 })]);
    expect(C.findingsOf({}, SAMPLE)).toEqual([]);
    expect(C.findingsOf({ Results: null }, SAMPLE)).toEqual([]);
  });

  test('nothing accepted: every counted finding is to look at', () => {
    const result = C.check(SAMPLE, report(vuln('CVE-2026-0001', 'example.org/lib', 'CRITICAL')), list(), NOW);
    expect(result.rows).toEqual([expect.objectContaining({ state: 'new', id: 'CVE-2026-0001' })]);
    expect(result.problems).toEqual([expect.stringMatching(/^CRITICAL CVE-2026-0001 in example\.org\/lib 1\.0\.0 \(fixed in 1\.0\.1\) is not accepted$/)]);
  });

  test('no finding, nothing accepted: nothing to look at', () => {
    expect(C.check(SAMPLE, report(vuln('CVE-2026-0002', 'example.org/other', 'HIGH')), list(), NOW)).toEqual({ rows: [], problems: [] });
  });
});

describe('what is accepted', () => {
  const found = report(vuln('CVE-2026-0001', 'example.org/lib', 'CRITICAL'));

  test('an accepted finding passes, with its reason and its day', () => {
    const result = C.check(SAMPLE, found, list(entry()), NOW);
    expect(result.problems).toEqual([]);
    expect(result.rows).toEqual([expect.objectContaining({ state: 'accepted', until: '2027-03-31', reason: REASON })]);
  });

  test('on its last day it still holds; the day after, the finding fails again', () => {
    expect(C.check(SAMPLE, found, list(entry({ until: '2026-12-24' })), NOW).problems).toEqual([]);
    const result = C.check(SAMPLE, found, list(entry({ until: '2026-12-23' })), NOW);
    expect(result.rows[0].state).toBe('ended');
    expect(result.problems).toEqual([expect.stringMatching(/its acceptance ended on 2026-12-23\. Look for a version of the image that fixes it/)]);
  });

  test('the same advisory in another package, or another advisory in the package, is not accepted', () => {
    for (const other of [entry({ package: 'example.org/other' }), entry({ id: 'CVE-2026-0009' })]) {
      const result = C.check(SAMPLE, found, list(other), NOW);
      expect(result.rows[0].state).toBe('new');
      // The finding is new, and the entry matched nothing.
      expect(result.problems).toHaveLength(2);
    }
  });

  test('an entry of another image says nothing here', () => {
    const result = C.check(SAMPLE, found, list(entry({ image: 'grafana/loki' })), NOW);
    expect(result.rows[0].state).toBe('new');
    expect(result.problems).toHaveLength(1);
  });

  test('an entry that matches no finding any more fails: the list stays true', () => {
    const result = C.check(SAMPLE, report(), list(entry()), NOW);
    expect(result.rows).toEqual([]);
    expect(result.problems).toEqual(['accepted.json accepts CVE-2026-0001 in example.org/lib for grafana/alloy, and this image no longer has it: remove the entry']);
    // A finding that went down to HIGH is no longer counted for a third-party image: the entry goes too.
    expect(C.check(SAMPLE, report(vuln('CVE-2026-0001', 'example.org/lib', 'HIGH')), list(entry()), NOW).problems).toHaveLength(1);
  });

  test('one of OSCAR\'s own images is never accepted, whatever the list holds', () => {
    const ours = entry({ image: 'ghcr.io/top-phe/oscar-server' });
    const result = C.check(OURS, found, list(ours), NOW);
    expect(result.rows[0].state).toBe('new');
    expect(result.problems[0]).toMatch(/is not accepted$/);
    expect(C.listProblems(list(ours), NOW)).toEqual([expect.stringMatching(/names one of OSCAR's own images/)]);
  });
});

describe('the list itself', () => {
  test('a sound entry has nothing wrong', () => {
    expect(C.listProblems(list(entry()), NOW)).toEqual([]);
    expect(C.listProblems(list(entry({ id: 'GHSA-6gx8-r37x-4vw8' })), NOW)).toEqual([]);
  });

  test.each([
    ['no list', { about: 'x' }, /has no "images" list/],
    ['not an object', list('grafana/alloy'), /entry 1 is not an object/],
    ['an unknown key', list(entry({ severity: 'LOW' })), /has a key the list does not know: severity/],
    ['no reason at all', list(entry({ reason: '   ' })), /entry 1 has no reason/],
    ['a reason of a few words', list(entry({ reason: 'not reachable' })), /gives no reason \(a sentence, 40 characters at least\)/],
    ['a tag in the image', list(entry({ image: 'grafana/alloy:v1.21.3' })), /with a tag or a digest/],
    ['a digest in the image', list(entry({ image: 'node@sha256:abc' })), /with a tag or a digest/],
    ['no advisory', list(entry({ id: 'the grpc one' })), /names no advisory/],
    ['a day that is not one', list(entry({ until: '2027-02-30' })), /ends on no day/],
    ['a day written otherwise', list(entry({ until: '31/03/2027' })), /ends on no day/],
    ['a day too far ahead', list(entry({ until: '2027-06-27' })), /ends more than 184 days ahead \(2027-06-27\)/],
    ['the same entry twice', list(entry(), entry()), /entry 2 repeats an earlier entry/],
  ])('%s is refused', (_name, accepted, words) => {
    expect(C.listProblems(accepted, NOW)).toEqual([expect.stringMatching(words)]);
  });

  test('184 days ahead is the last day allowed', () => {
    expect(C.listProblems(list(entry({ until: '2027-06-26' })), NOW)).toEqual([]);
  });

  test('an entry for an image that is not scanned fails', () => {
    expect(C.notScanned(list(entry()), [SAMPLE, 'node:24-slim'])).toEqual([]);
    expect(C.notScanned(list(entry()), ['node:24-slim'])).toEqual(['accepted.json accepts CVE-2026-0001 for grafana/alloy, an image the scan does not read: remove the entry']);
  });
});

describe('the repository\'s own list', () => {
  const accepted = C.readAccepted();

  test('is sound today, and says what it is', () => {
    expect(C.listProblems(accepted)).toEqual([]);
    expect(accepted.about).toMatch(/third-party image/);
    expect(accepted.images.length).toBeLessThanOrEqual(6);
  });

  test('each entry names an image a deployment file pins', () => {
    // An image of the monitoring chart would be known only to the job's
    // `listed` step (it renders the chart): none is accepted today.
    expect(C.notScanned(accepted, I.pinnedImages())).toEqual([]);
  });

  test('nothing is accepted since the base image moved to Node 24, whose npm holds no cross-spawn (#1703)', () => {
    // The last entry was for `node`: cross-spawn 7.0.6 in the npm 10 that
    // Node 22 bundles. The base image is still pinned, so still scanned,
    // and by one reference in every file that names it (its Node version is
    // held to .nvmrc by dev-tooling.test.js). An entry added later names
    // versions in its reason: moving a pin means reading it again, and a
    // test here should then hold the two together.
    expect(accepted.images).toEqual([]);
    const base = I.pinnedImages().filter((image) => C.nameOf(image) === 'node');
    expect(base.length).toBeGreaterThan(0);
    expect(new Set(base).size).toBe(1);
    expect(base[0]).toMatch(/^node:\d+-slim@sha256:[0-9a-f]{64}$/);
  });

  test('Promtail is pinned by no deployment file, and the list no longer names it (#1698)', () => {
    // Alloy reads a Docker host's logs since then, as on a cluster: Promtail
    // gets no new image, and its entry here ended with it.
    const named = (text) => text.toLowerCase().includes('promtail');
    expect(I.pinnedImages().filter(named)).toEqual([]);
    expect(accepted.images.filter((e) => named(e.image))).toEqual([]);
    expect(I.pinnedImages().filter((image) => C.nameOf(image) === 'grafana/alloy').length).toBeGreaterThan(0);
  });
});

describe('main()', () => {
  let dir;
  beforeAll(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-image-scan-')); });
  afterAll(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  const run = (argv, accepted) => {
    const lines = [];
    const code = C.main(argv, { say: (l) => lines.push(l), now: NOW, accepted });
    return { code, lines };
  };
  const file = (name, content) => {
    const p = path.join(dir, name);
    fs.writeFileSync(p, typeof content === 'string' ? content : JSON.stringify(content));
    return p;
  };

  test('image: 0 with what is accepted shown, 1 with what is to look at', () => {
    const found = file('found.json', report(vuln('CVE-2026-0001', 'example.org/lib', 'CRITICAL')));
    const ok = run(['image', SAMPLE, found], list(entry()));
    expect(ok.code).toBe(0);
    expect(ok.lines.join('\n')).toMatch(/^accepted CRITICAL CVE-2026-0001 {2}example\.org\/lib 1\.0\.0 -> 1\.0\.1 {2}\[usr\/bin\/tool \(gobinary\)\]\n {9}accepted until 2027-03-31: /);
    expect(ok.lines.at(-1)).toBe(`${SAMPLE}: 1 counted by the rule (CRITICAL), 0 to look at`);

    const bad = run(['image', SAMPLE, found], list());
    expect(bad.code).toBe(1);
    expect(bad.lines).toContainEqual(expect.stringMatching(/^::error::grafana\/alloy:v1\.21\.3@sha256:a+: CRITICAL CVE-2026-0001 .* is not accepted$/));
  });

  test('image: a list that is wrong fails every image', () => {
    const clean = file('clean.json', report());
    const result = run(['image', 'node:24-slim', clean], list(entry({ reason: 'short' })));
    expect(result.code).toBe(1);
    expect(result.lines).toContainEqual(expect.stringMatching(/gives no reason/));
  });

  test('image: no report is no scan, and fails', () => {
    const result = run(['image', SAMPLE, path.join(dir, 'missing.json')], list());
    expect(result.code).toBe(1);
    expect(result.lines).toEqual([expect.stringMatching(/no Trivy report \(missing\.json\): the image was not scanned/)]);
  });

  test('listed: 0 when every entry names a scanned image, 1 otherwise', () => {
    const images = file('images.txt', `${SAMPLE}\r\nnode:24-slim\n\n`);
    const ok = run(['listed', images], list(entry()));
    expect(ok.code).toBe(0);
    expect(ok.lines).toEqual(['accepted until 2027-03-31: CVE-2026-0001 in example.org/lib, image grafana/alloy', 'accepted.json: 1 accepted, 0 to look at']);
    const bad = run(['listed', images], list(entry({ image: 'grafana/loki' })));
    expect(bad.code).toBe(1);
    expect(bad.lines).toContainEqual(expect.stringMatching(/an image the scan does not read/));
    // A list that is wrong in itself fails here too, before any image is scanned.
    const wrong = run(['listed', images], list(entry({ until: 'soon' })));
    expect(wrong.code).toBe(1);
    expect(wrong.lines).toContainEqual(expect.stringMatching(/^::error::accepted\.json, entry 1 ends on no day/));
  });

  test('a wrong call answers 2', () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      for (const argv of [[], ['image'], ['image', SAMPLE], ['listed'], ['listed', 'a', 'b'], ['other', 'a']]) expect(run(argv, list()).code).toBe(2);
      expect(error).toHaveBeenCalledWith(expect.stringMatching(/^usage: check-image\.js image/));
    } finally {
      error.mockRestore();
    }
  });

  test('without options it reads the list beside it and prints', () => {
    const log = jest.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const images = file('pinned.txt', I.pinnedImages().join('\n'));
      expect(C.main(['listed', images])).toBe(0);
      expect(log).toHaveBeenLastCalledWith(expect.stringMatching(/^accepted\.json: \d+ accepted, 0 to look at$/));
    } finally {
      log.mockRestore();
    }
  });
});
