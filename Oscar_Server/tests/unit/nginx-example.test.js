// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * nginx-example.test.js — the nginx site of the example and of the guides
 * (#1426): nginx names no version, and the security headers are OSCAR's, so
 * the proxy adds none and hides none. The CI job "nginx example (the VPS's
 * proxy)" checks the same under a real nginx.
 */

const fs = require('node:fs');
const path = require('node:path');

const REPO = path.resolve(__dirname, '../../..');
const read = rel => fs.readFileSync(path.join(REPO, rel), 'utf8').replaceAll('\r\n', '\n');
const SECURITY_HEADERS = /(content-security-policy|strict-transport-security|x-frame-options|x-content-type-options|referrer-policy|permissions-policy|cross-origin-[a-z-]+)/i;

/** The nginx configuration a guide shows: its fenced blocks that hold a server { … }. */
function nginxBlocksOf(markdown) {
  return [...markdown.matchAll(/```[a-z]*\n([\s\S]*?)```/g)].map(m => m[1]).filter(b => /^\s*server\s*\{/m.test(b));
}

describe('the nginx example', () => {
  const example = read('OSCAR_Deploy/nginx/oscar.conf.example');

  test('names no nginx version: server_tokens off in its server block', () => {
    const server = example.slice(example.indexOf('server {'));
    expect(server).toMatch(/^\s*server_tokens off;/m);
  });

  test('adds no security header and hides none of OSCAR\'s', () => {
    const lines = example.split('\n').filter(l => !l.trim().startsWith('#'));
    const touching = lines.filter(l => /\b(add_header|proxy_hide_header|more_set_headers|more_clear_headers)\b/.test(l) && SECURITY_HEADERS.test(l));
    expect(touching).toEqual([]);
  });

  test('the CI job checks both under a real nginx', () => {
    const job = read('.github/workflows/ci-kubernetes.yml');
    expect(job).toContain('No nginx version, no security header of the proxy\'s own (#1426)');
    expect(job).toContain('test "$server" = nginx');
  });
});

describe.each([
  ['installation-guide.md', 'Documentation/Server_Operations/installation-guide.md'],
  ['the Self-Hosted Quick Start', 'Documentation/Server_Operations/OSCAR - Self-Hosted Quick Start.md'],
])('the nginx site of %s', (_name, file) => {
  const blocks = nginxBlocksOf(read(file));

  test('turns server_tokens off in every server block', () => {
    expect(blocks.length).toBeGreaterThan(0);
    for (const block of blocks) {
      const servers = block.split(/^\s*server\s*\{/m).slice(1);
      for (const server of servers) expect(server).toMatch(/^\s*server_tokens off;/m);
    }
  });

  test('adds no security header and hides none', () => {
    for (const block of blocks) {
      const lines = block.split('\n').filter(l => !l.trim().startsWith('#'));
      expect(lines.filter(l => /\b(add_header|proxy_hide_header)\b/.test(l) && SECURITY_HEADERS.test(l))).toEqual([]);
    }
  });
});

// #1499: OSCAR limits per address, and reads the address from what its proxy
// tells it. A location that proxies to OSCAR without saying it makes every
// visitor one address, 127.0.0.1, with one count for all.
describe('every location that proxies to OSCAR tells it the visitor\'s address', () => {
  const OSCAR = 'http://127.0.0.1:3001';

  /** The location blocks of an nginx text: [{ head, body }], comments left out. */
  function locationsOf(text) {
    const lines = text.split('\n').filter(l => !l.trim().startsWith('#'));
    const found = [];
    let current = null;
    let depth = 0;
    for (const line of lines) {
      if (!current && /^\s*location\b.*\{\s*$/.test(line)) {
        current = { head: line.trim(), body: [] };
        depth = 1;
        continue;
      }
      if (!current) continue;
      depth += (line.match(/\{/g) || []).length - (line.match(/\}/g) || []).length;
      if (depth <= 0) {
        found.push({ head: current.head, body: current.body.join('\n') });
        current = null;
      } else {
        current.body.push(line);
      }
    }
    return found;
  }

  const files = ['OSCAR_Deploy/nginx/oscar.conf.example', 'OSCAR_Deploy/nginx/oscar-metrics.conf.snippet'];
  const toOscar = files.flatMap(file => locationsOf(read(file)).filter(l => l.body.includes(`proxy_pass`) && l.body.includes(OSCAR)).map(l => ({ file, ...l })));

  test('the two files hold the locations expected: the site, and the sign-on check of Grafana and Prometheus', () => {
    expect(toOscar.map(l => `${path.basename(l.file)}: ${l.head}`)).toEqual([
      'oscar.conf.example: location / {',
      'oscar-metrics.conf.snippet: location = /auth/sso-check {',
    ]);
  });

  test.each(toOscar.map(l => [`${path.basename(l.file)}: ${l.head}`, l.body]))('%s', (_name, body) => {
    expect(body).toMatch(/^\s*proxy_set_header\s+X-Real-IP\s+\$remote_addr;\s*$/m);
    expect(body).toMatch(/^\s*proxy_set_header\s+X-Forwarded-For\s+\$proxy_add_x_forwarded_for;\s*$/m);
  });

  test('the sign-on check stays internal, and still sends what the server reads the session from', () => {
    const check = toOscar.find(l => l.head.includes('/auth/sso-check')).body;
    expect(check).toMatch(/^\s*internal;\s*$/m);
    expect(check).toMatch(/^\s*proxy_set_header\s+Cookie\s+\$http_cookie;\s*$/m);
    expect(check).toMatch(/^\s*proxy_set_header\s+Host\s+localhost;\s*$/m);
  });

  test('the guide tells a proxy installed before to add the two lines', () => {
    const guide = read('Documentation/Server_Operations/metrics-and-monitoring.md');
    expect(guide).toContain('proxy_set_header        X-Forwarded-For   $proxy_add_x_forwarded_for;');
    expect(guide).toContain('A proxy installed before 30/11/2026 (#1499): add two lines.');
  });

  // #1508: the first check the guide gave read OSCAR's log for a line the
  // server does not write, so it printed nothing either way.
  test('the guide checks the lines where they can be seen: in what nginx runs with', () => {
    const guide = read('Documentation/Server_Operations/metrics-and-monitoring.md');
    expect(guide).toContain("sudo nginx -T 2>/dev/null | grep -A12 'location = /auth/sso-check'");
    expect(guide).not.toContain('grep sso-check');
    const route = read('Oscar_Server/src/api/routes/auth.js');
    const handler = route.slice(route.indexOf("router.get('/sso-check'"), route.indexOf('module.exports = router;'));
    expect(handler.length).toBeGreaterThan(100);
    expect(handler).not.toMatch(/logger\.|console\./);
  });
});
