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
 *
 * #1727: the site keeps its connections to the server (an upstream block,
 * HTTP/1.1, an empty Connection header), closes an idle one before the
 * server would, holds an answer of up to 1 MB in memory, and serves HTTP/2
 * once the guide's command has run on the listener certbot wrote.
 */

const fs = require('node:fs');
const path = require('node:path');

const { pageScriptFiles } = require('../helpers/page-source');

const REPO = path.resolve(__dirname, '../../..');
const read = rel => fs.readFileSync(path.join(REPO, rel), 'utf8').replaceAll('\r\n', '\n');
const SECURITY_HEADERS = /(content-security-policy|strict-transport-security|x-frame-options|x-content-type-options|referrer-policy|permissions-policy|cross-origin-[a-z-]+)/i;

/** The nginx configuration a guide shows: its fenced blocks that hold a server { … }. */
function nginxBlocksOf(markdown) {
  return [...markdown.matchAll(/```[a-z]*\n([\s\S]*?)```/g)].map(m => m[1]).filter(b => /^\s*server\s*\{/m.test(b));
}

/** An nginx text without its comments. */
const settingsOf = text => text.split('\n').filter(l => !l.trim().startsWith('#')).map(l => l.replace(/\s+#.*$/, '')).join('\n');

/** The upstream blocks of an nginx text: [{ name, servers, keepalive, keepaliveTimeoutS }]. */
function upstreamsOf(text) {
  return [...settingsOf(text).matchAll(/^\s*upstream\s+(\S+)\s*\{([^}]*)\}/gm)].map(([, name, body]) => ({
    name,
    servers: [...body.matchAll(/^\s*server\s+([^\s;]+)[^;]*;/gm)].map(m => m[1]),
    keepalive: Number((/^\s*keepalive\s+(\d+);/m.exec(body) || [])[1]),
    keepaliveTimeoutS: Number((/^\s*keepalive_timeout\s+(\d+)s;/m.exec(body) || [])[1]),
  }));
}

/** The body of the first block that opens with a head, braces counted. */
function blockOf(text, head) {
  const start = text.search(head);
  if (start < 0) return null;
  const open = text.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '{') depth += 1;
    if (text[i] === '}') { depth -= 1; if (depth === 0) return text.slice(open + 1, i); }
  }
  return null;
}

/** A size nginx reads (16k, 1m) in bytes. */
const bytesOf = (size) => Number.parseInt(size, 10) * ({ k: 1024, m: 1024 * 1024 }[size.slice(-1).toLowerCase()] || 1);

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
  // To OSCAR: by its address, or by the name of an upstream block of the
  // same file that holds it (#1727).
  const goesToOscar = (text, body) => body.includes('proxy_pass') && (body.includes(OSCAR) || upstreamsOf(text).some(u => u.servers.includes('127.0.0.1:3001') && new RegExp(`proxy_pass\\s+http://${u.name};`).test(body)));
  const toOscar = files.flatMap(file => locationsOf(read(file)).filter(l => goesToOscar(read(file), l.body)).map(l => ({ file, ...l })));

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

// ── #1727: kept connections, buffers, HTTP/2 ─────────────────────────────────
describe('the nginx example keeps its connections to the server (#1727)', () => {
  const { DEFAULT_KEEP_ALIVE_MS } = require('../../src/utils/processSettings');
  const example = read('OSCAR_Deploy/nginx/oscar.conf.example');
  const settings = settingsOf(example);
  const location = blockOf(settings, /^\s*location \/ \{/m);
  const [upstream] = upstreamsOf(example);

  test('one upstream block, for the server on this machine, that keeps idle connections', () => {
    expect(upstreamsOf(example)).toHaveLength(1);
    expect(upstream.servers).toEqual(['127.0.0.1:3001']);
    expect(upstream.keepalive).toBeGreaterThanOrEqual(1);
    // The block is outside the server block: nginx takes it at that level only.
    expect(settings.indexOf(`upstream ${upstream.name}`)).toBeLessThan(settings.search(/^server \{/m));
    expect(blockOf(settings, /^server \{/m)).not.toMatch(/\bupstream\b/);
  });

  test('the proxy closes an idle connection before the server would: its time is under the server\'s, with room', () => {
    expect(Number.isInteger(upstream.keepaliveTimeoutS)).toBe(true);
    // Ten seconds between the two at least: the server's clock starts at the
    // answer's last byte, the proxy's a moment later.
    expect(upstream.keepaliveTimeoutS * 1000).toBeLessThanOrEqual(DEFAULT_KEEP_ALIVE_MS - 10_000);
    expect(upstream.keepaliveTimeoutS).toBeGreaterThanOrEqual(15);
  });

  test('location / goes through the block, in HTTP/1.1, with a Connection header that closes nothing', () => {
    expect(location).toMatch(new RegExp(`^\\s*proxy_pass\\s+http://${upstream.name};$`, 'm'));
    expect(location).toMatch(/^\s*proxy_http_version\s+1\.1;$/m);
    expect(location).toMatch(/^\s*proxy_set_header\s+Connection\s+"";$/m);
    // One Connection line, and none of the lines of a protocol change.
    expect(location.match(/proxy_set_header\s+Connection\b/g)).toHaveLength(1);
    expect(location).not.toMatch(/\$http_upgrade|proxy_set_header\s+Upgrade\b|proxy_cache_bypass/);
    // No request of the site goes to the address directly: it would open a connection of its own.
    expect(settings).not.toMatch(/proxy_pass\s+http:\/\/(127\.0\.0\.1|localhost)/);
  });

  // The empty Connection header is right while no page of OSCAR changes
  // protocol. The day one does, its location needs its own Upgrade lines.
  test('OSCAR has no WebSocket and no server-sent events, in the server nor in its pages', () => {
    const roots = ['Oscar_Server/src', 'Oscar_Server/public'];
    const SIGNS = /text\/event-stream|\bEventSource\b|\bnew WebSocket\b|\bWebSocketServer\b|\.on\(\s*['"]upgrade['"]|require\(\s*['"](ws|socket\.io)['"]\)/;
    const found = [];
    let seen = 0;
    const walk = (dir) => {
      for (const entry of fs.readdirSync(path.join(REPO, dir), { withFileTypes: true })) {
        const rel = `${dir}/${entry.name}`;
        if (entry.isDirectory()) { if (entry.name !== 'vendor' && entry.name !== 'node_modules') walk(rel); continue; }
        if (!/\.(js|mjs|html)$/.test(entry.name)) continue;
        seen += 1;
        if (SIGNS.test(read(rel))) found.push(rel);
      }
    };
    roots.forEach(walk);
    expect(seen).toBeGreaterThan(200);
    expect(found).toEqual([]);
    const pkg = JSON.parse(read('Oscar_Server/package.json'));
    expect(Object.keys(pkg.dependencies).filter(name => /^(ws|socket\.io|sse|express-ws|faye-websocket)/.test(name))).toEqual([]);
    // The check reads what it should: it finds the sign in a text that has one.
    expect(SIGNS.test("res.setHeader('Content-Type', 'text/event-stream')")).toBe(true);
    expect(SIGNS.test('const s = new WebSocket(url)')).toBe(true);
  });

  test('an answer of up to 1 MB is held in memory, within what nginx accepts of the three sizes', () => {
    const first = bytesOf(/^\s*proxy_buffer_size\s+(\S+);$/m.exec(location)[1]);
    const [, count, each] = /^\s*proxy_buffers\s+(\d+)\s+(\S+);$/m.exec(location);
    const busy = bytesOf(/^\s*proxy_busy_buffers_size\s+(\S+);$/m.exec(location)[1]);
    const size = bytesOf(each);
    expect(first + Number(count) * size).toBeGreaterThanOrEqual(1000 * 1024);
    // nginx refuses the file otherwise: busy is at least the larger of the
    // two sizes, and under all the buffers less one.
    expect(busy).toBeGreaterThanOrEqual(Math.max(first, size));
    expect(busy).toBeLessThanOrEqual((Number(count) - 1) * size);
    // What the comment says is what the lines give.
    expect(example).toContain('With these sizes an answer of up to 1 MB stays in memory');
    // The longest page script is within it: a file of Test Config's script,
    // which was one file until #1728.
    const scripts = path.join(REPO, 'Oscar_Server/public/js');
    const sizes = fs.readdirSync(scripts).filter((f) => f.endsWith('.js')).map((f) => [fs.statSync(path.join(scripts, f)).size, f]);
    const [longest, name] = sizes.reduce((a, b) => (b[0] > a[0] ? b : a));
    expect(pageScriptFiles('scenarios')).toContain(`js/${name}`);
    expect(longest).toBeLessThan(first + Number(count) * size);
  });

  test('every rule the file had is still there', () => {
    expect(settings).toMatch(/^\s*listen 80;$/m);
    expect(settings).toMatch(/^\s*client_max_body_size 50M;$/m);
    expect(settings).toMatch(/^\s*gzip\s+on;$/m);
    expect(settings).toMatch(/^\s*gzip_types\s+application\/json /m);
    for (const name of ['proxy_read_timeout', 'proxy_connect_timeout', 'proxy_send_timeout']) expect(location).toMatch(new RegExp(`^\\s*${name}\\s+660s;$`, 'm'));
    expect(settings).toMatch(/^\s*location ~\* \^\/metrics\(\/\|\$\) \{\s*\n\s*return 404;/m);
    for (const header of ['Host $host', 'X-Real-IP $remote_addr', 'X-Forwarded-For $proxy_add_x_forwarded_for', 'X-Forwarded-Proto $scheme']) {
      const [name, value] = header.split(' ');
      expect(location).toMatch(new RegExp(`^\\s*proxy_set_header\\s+${name}\\s+\\${value};$`, 'm'));
    }
  });
});

describe('HTTP/2 to the browser (#1727)', () => {
  const example = read('OSCAR_Deploy/nginx/oscar.conf.example');
  const workflow = read('.github/workflows/ci-kubernetes.yml');
  const install = read('Documentation/Server_Operations/installation-guide.md');
  const quick = read('Documentation/Server_Operations/OSCAR - Self-Hosted Quick Start.md');
  const COMMAND = String.raw`sed -i -E '/^\s*listen\s[^;]*\bssl\b/{/\bhttp2\b/!s/\bssl\b/ssl http2/}'`;

  test('the example writes no TLS listener (certbot does) and says which form this nginx takes', () => {
    const settings = settingsOf(example);
    expect(settings).not.toMatch(/listen\s+[^;]*443/);
    expect(settings).not.toMatch(/^\s*http2\s+on;/m);
    expect(example).toContain('#     listen 443 ssl http2; # managed by Certbot');
    expect(example).toMatch(/which refuses the line "http2 on;"/);
  });

  test('the guides give one command, and it is the one the CI job runs on Ubuntu\'s nginx', () => {
    for (const [name, text] of [['installation-guide.md', install], ['the Quick Start', quick], ['the CI job', workflow]]) {
      expect([name, text.includes(COMMAND)]).toEqual([name, true]);
    }
    // Nowhere another spelling of it.
    for (const text of [install, quick, workflow]) {
      const spelled = text.split('\n').filter(l => /sed -i[^\n]*http2/.test(l));
      expect(spelled.length).toBeGreaterThan(0);
      for (const line of spelled) expect(line).toContain(COMMAND);
    }
  });

  test('the command adds the word to a TLS listener that lacks it, once, and to nothing else', () => {
    // The same expression, read here as the CI job's sed reads it.
    const apply = text => text.split('\n').map((line) => {
      if (!/^\s*listen\s[^;]*\bssl\b/.test(line) || /\bhttp2\b/.test(line)) return line;
      return line.replace(/\bssl\b/, 'ssl http2');
    }).join('\n');
    const site = ['    listen 80;', '    listen 443 ssl; # managed by Certbot', '    listen [::]:443 ssl ipv6only=on; # managed by Certbot',
      '    ssl_certificate /etc/letsencrypt/live/x/fullchain.pem; # managed by Certbot', '    #     listen 443 ssl; in a comment', '    listen 8443 ssl http2;'].join('\n');
    const once = apply(site);
    expect(once.split('\n')).toEqual(['    listen 80;', '    listen 443 ssl http2; # managed by Certbot', '    listen [::]:443 ssl http2 ipv6only=on; # managed by Certbot',
      '    ssl_certificate /etc/letsencrypt/live/x/fullchain.pem; # managed by Certbot', '    #     listen 443 ssl; in a comment', '    listen 8443 ssl http2;']);
    expect(apply(once)).toBe(once);
    // On the example as it is in the repository, it changes nothing: its only "ssl" lines are comments.
    expect(apply(example)).toBe(example);
  });

  test('the CI job proves it: HTTP/1.1 as certbot leaves the listener, HTTP/2 after the command, and "http2 on;" refused', () => {
    const job = require('js-yaml').load(workflow).jobs.nginx;
    const step = job.steps.find(s => String(s.name).startsWith('HTTP/2 to the browser'));
    expect(step).toBeDefined();
    // The listener is written as certbot writes it, on 443 or, when the
    // runner holds that port, on the next one free: nginx must have the port
    // after the reload, or the step would ask something else.
    const inOrder = ['for p in 443 8443 9443; do', 'taken=$(sudo ss -Hltnp "sport = :$p")', 'test -n "$port"',
      'listen $port ssl; # managed by Certbot', 'sudo nginx -t', 'sudo systemctl reload nginx', 'bound=$(sudo ss -Hltn "sport = :$port")', 'test -n "$bound"',
      '--resolve "oscar.example.com:$port:127.0.0.1"', 'got=$(settled 1.1)', 'test "$got" = 1.1', COMMAND,
      'listen $port ssl http2; # managed by Certbot', 'sudo nginx -t', 'got=$(settled 2)', 'test "$got" = 2',
      'test "$sum" = "$(sha256sum < "$site")"', 'got=$(version --http1.1)', 'test "$enc" = gzip', 'http2 on;', `grep -F 'unknown directive "http2"' <<< "$said"`];
    let from = 0;
    for (const text of inOrder) {
      const at = step.run.indexOf(text, from);
      expect([text, at >= from]).toEqual([text, true]);
      from = at + text.length;
    }
    expect(job['runs-on']).toBe('ubuntu-24.04');
  });
});

describe('the CI job runs the example in front of a stand-in that counts its connections (#1727)', () => {
  const job = require('js-yaml').load(read('.github/workflows/ci-kubernetes.yml')).jobs.nginx;
  const step = job.steps.find(s => String(s.name).startsWith('The proxy keeps its connections to the server'));

  test('ten requests of one browser connection are one connection to the server; forty browsers, one per worker at most', () => {
    expect(step).toBeDefined();
    const inOrder = ['%header{x-stand-in-connection} %header{x-stand-in-request}', 'test "${one% *}" != "${two% *}"', 'for i in $(seq 1 10)', 'sort -u | wc -l)" -eq 1', 'test $((last - first)) -eq 9',
      "pgrep -c -f 'nginx: worker process'", 'for i in $(seq 1 40)', 'test "$used" -le "$workers"'];
    let from = 0;
    for (const text of inOrder) {
      const at = step.run.indexOf(text, from);
      expect([text, at >= from]).toEqual([text, true]);
      from = at + text.length;
    }
  });

  test('an idle connection is closed by the proxy, within the example\'s time and before the server\'s', () => {
    const { DEFAULT_KEEP_ALIVE_MS } = require('../../src/utils/processSettings');
    const [upstream] = upstreamsOf(read('OSCAR_Deploy/nginx/oscar.conf.example'));
    expect(step.run).toContain('test "$(jq -r \'.closedBy\' <<< "$state")" = peer');
    const [, low] = /test "\$idle" -ge (\d+)/.exec(step.run);
    const [, high] = /test "\$idle" -le (\d+)/.exec(step.run);
    // The bounds are around the example's keepalive_timeout, and the upper one is under the server's keep-alive.
    expect(Number(low)).toBeLessThan(upstream.keepaliveTimeoutS * 1000);
    expect(Number(low)).toBeGreaterThanOrEqual(upstream.keepaliveTimeoutS * 1000 - 5000);
    expect(Number(high)).toBeGreaterThan(upstream.keepaliveTimeoutS * 1000);
    expect(Number(high)).toBeLessThan(DEFAULT_KEEP_ALIVE_MS);
    // The wait is long enough to see it: 45 looks, 2 s apart.
    expect(step.run).toContain('for i in $(seq 1 45); do');
  });

  test('the job has Node for the stand-in, and says what nginx it ran', () => {
    const node = job.steps.find(s => String(s.uses || '').startsWith('actions/setup-node@'));
    expect(node.with['node-version']).toBe('24');
    expect(job.steps.findIndex(s => s === node)).toBeLessThan(job.steps.findIndex(s => String(s.name).startsWith('A stand-in for OSCAR')));
    expect(job.steps.find(s => String(s.name).startsWith('Ubuntu\'s nginx')).run).toContain('nginx -v');
    // /metrics in capitals is a path the stand-in answers: the 404 is the proxy's.
    const metrics = job.steps.find(s => String(s.name).startsWith('Text is compressed')).run;
    expect(metrics.indexOf('http://127.0.0.1:3001/METRICS/')).toBeGreaterThan(-1);
    expect(metrics.indexOf('test "$code" = 200')).toBeLessThan(metrics.indexOf('test "$code" = 404'));
  });
});

describe.each([
  ['installation-guide.md', 'Documentation/Server_Operations/installation-guide.md'],
  ['the Self-Hosted Quick Start', 'Documentation/Server_Operations/OSCAR - Self-Hosted Quick Start.md'],
])('the nginx site of %s keeps its connections as the example does (#1727)', (_name, file) => {
  const { DEFAULT_KEEP_ALIVE_MS } = require('../../src/utils/processSettings');
  const [example] = upstreamsOf(read('OSCAR_Deploy/nginx/oscar.conf.example'));
  const blocks = nginxBlocksOf(read(file));

  test('its upstream block is the example\'s, and its location / goes through it', () => {
    expect(blocks.length).toBeGreaterThan(0);
    for (const block of blocks) {
      expect(upstreamsOf(block)).toEqual([example]);
      expect(example.keepaliveTimeoutS * 1000).toBeLessThan(DEFAULT_KEEP_ALIVE_MS);
      const location = blockOf(settingsOf(block), /^\s*location \/ \{\s*$/m);
      expect(location).toMatch(new RegExp(`^\\s*proxy_pass\\s+http://${example.name};$`, 'm'));
      expect(location).toMatch(/^\s*proxy_http_version\s+1\.1;$/m);
      expect(location).toMatch(/^\s*proxy_set_header\s+Connection\s+"";$/m);
      expect(settingsOf(block)).not.toMatch(/\$http_upgrade|\$connection_upgrade|proxy_set_header\s+Upgrade\b/);
    }
  });
});

describe('a proxy installed before #1727: the steps of the installation guide', () => {
  const guide = read('Documentation/Server_Operations/installation-guide.md');
  const start = guide.indexOf('**A proxy installed before 27/12/2026 (#1727)**');
  const steps = guide.slice(start, guide.indexOf('\n---\n', start));
  const [example] = upstreamsOf(read('OSCAR_Deploy/nginx/oscar.conf.example'));

  test('in an order that leaves nothing in service that was not checked', () => {
    expect(start).toBeGreaterThan(-1);
    const inOrder = ['oscar-host-check-schedule.sh install', 'sudo cp -p /etc/nginx/sites-available/oscar /root/oscar-site.before-1727', '/etc/nginx/conf.d/oscar-upstream.conf',
      '`proxy_pass http://127.0.0.1:3001;` becomes `proxy_pass http://oscar_server;`', 'becomes `proxy_set_header Connection "";`', '`proxy_busy_buffers_size 128k;`',
      '**`sudo nginx -t`, and the reload only when it says `test is\n   successful`**', 'sudo systemctl reload nginx', '**Check**', 'sudo /usr/local/sbin/oscar-host-check'];
    let from = 0;
    for (const text of inOrder) {
      const at = steps.indexOf(text, from);
      expect([text, at >= from]).toEqual([text, true]);
      from = at + text.length;
    }
    // Grafana's block is named as the one to leave alone.
    expect(steps).toContain('The block of\n   Grafana (`location /grafana/`) keeps its `Upgrade` and `Connection` lines');
  });

  test('the upstream file they write holds the example\'s block', () => {
    const [, printed] = /printf '%s\\n' ((?:'[^']*' )+)\| sudo tee \/etc\/nginx\/conf\.d\/oscar-upstream\.conf/.exec(steps);
    const written = [...printed.matchAll(/'([^']*)'/g)].map(m => m[1]).join('\n');
    expect(upstreamsOf(written)).toEqual([example]);
  });

  test('the lines they add to the location are the example\'s three sizes', () => {
    const location = blockOf(settingsOf(read('OSCAR_Deploy/nginx/oscar.conf.example')), /^\s*location \/ \{/m);
    for (const name of ['proxy_buffer_size', 'proxy_buffers', 'proxy_busy_buffers_size']) {
      const [line] = new RegExp(`^\\s*${name}\\s+[^;]+;$`, 'm').exec(location);
      expect(steps).toContain(`\`${line.trim().replace(/\s+/g, ' ')}\``);
    }
  });

  test('the checks they give are ones a person can read: the HTTP version, and the connections nginx keeps', () => {
    expect(guide).toContain("curl -s -o /dev/null -w 'HTTP/%{http_version}\\n' --http2 \"https://$HOST/index.html\"");
    expect(guide).toContain("sudo ss -Htn state established '( dport = :3001 )'");
  });

  // The daily check of the host reads both forms: the guide says to install it first.
  test('the admin guide says the same of the daily check', () => {
    const admin = read('Documentation/Server_Operations/OSCAR - Server Admin Guide.md');
    expect(admin).toContain('**A check installed before #1727** does not know a `proxy_pass` to an `upstream` block.');
    expect(admin).toContain('or an `upstream` block that holds it (`http://oscar_server;`, the form of the example since #1727)');
    expect(example.name).toBe('oscar_server');
  });
});
