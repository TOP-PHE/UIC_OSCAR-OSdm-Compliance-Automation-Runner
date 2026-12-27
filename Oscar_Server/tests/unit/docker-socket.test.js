// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * docker-socket.test.js — no container of a Docker installation mounts the
 * Docker socket (#1434):
 *  - no compose file of OSCAR_Deploy mounts it, and no autoheal service;
 *  - every service writes json-file logs naming its container and compose
 *    labels (the files' `x-logging` block), which is what Alloy reads;
 *  - Alloy (#1698; Promtail until then) reads those files, makes the labels
 *    the Logs dashboard uses, asks no Docker API, and goes on where Promtail
 *    stopped on a host that moves from it;
 *  - oscar-autoheal.sh, run with a stub docker (Linux; OSCAR_TEST_BASH=1
 *    under Git Bash): what it restarts, what it leaves, what it refuses;
 *  - oscar-autoheal-schedule.sh installs a copy outside the checkout.
 * The CI job "Docker host" of ci-kubernetes.yml runs the same on a real
 * Docker and systemd.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const yaml = require('js-yaml');

const REPO_ROOT = path.join(__dirname, '..', '..', '..');
const DEPLOY = path.join(REPO_ROOT, 'OSCAR_Deploy');
const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
const COMPOSE_FILES = fs.readdirSync(DEPLOY).filter((f) => /^docker-compose.*\.ya?ml$/.test(f)).sort();

const sourceOf = (volume) => (typeof volume === 'string' ? volume.split(':')[0] : volume.source);

describe('compose files', () => {
  test('the base, metrics and secrets files are read', () => {
    expect(COMPOSE_FILES).toEqual(expect.arrayContaining([
      'docker-compose.metrics.yml', 'docker-compose.secrets.yml', 'docker-compose.yml',
    ]));
  });

  test.each(COMPOSE_FILES)('%s: no service mounts the Docker socket, not even in a comment-free line', (file) => {
    const compose = yaml.load(read(`OSCAR_Deploy/${file}`));
    for (const [name, service] of Object.entries(compose.services || {})) {
      const sources = (service.volumes || []).map(sourceOf);
      expect([name, sources.filter((s) => String(s).includes('docker.sock'))]).toEqual([name, []]);
    }
    const lines = read(`OSCAR_Deploy/${file}`).split('\n').filter((l) => !/^\s*#/.test(l));
    expect(lines.filter((l) => l.includes('docker.sock'))).toEqual([]);
  });

  test('the server and its runner: a read-only root, a tmpfs on /tmp, HOME there (#1446)', () => {
    const compose = yaml.load(read('OSCAR_Deploy/docker-compose.yml'));
    for (const name of ['oscar', 'oscar-runner']) {
      const s = compose.services[name];
      expect([name, s.read_only]).toEqual([name, true]);
      expect([name, (s.tmpfs || []).some((t) => /^\/tmp(:|$)/.test(t))]).toEqual([name, true]);
      expect([name, s.environment.HOME]).toEqual([name, '/tmp']);
      expect([name, (s.volumes || []).some((v) => String(v).startsWith('run-workspaces:/app/run-workspaces'))]).toEqual([name, true]);
    }
    expect(compose.services.oscar.volumes).toContain('./data:/app/data');
    const smoke = read('OSCAR_Deploy/kubernetes/ci/smoke.sh');
    expect(smoke).toContain('docker exec "$OSCAR_CONTAINER" "$@"');
    expect(smoke).not.toMatch(/kubectl -n "\$OSCAR_NAMESPACE" exec deploy\/oscar -- node/);
  });

  test('no autoheal service; the server and its runner keep the label the host timer reads', () => {
    const compose = yaml.load(read('OSCAR_Deploy/docker-compose.yml'));
    expect(compose.services.autoheal).toBeUndefined();
    expect(read('OSCAR_Deploy/docker-compose.yml')).not.toMatch(/willfarrell\/autoheal/);
    for (const name of ['oscar', 'oscar-runner']) {
      expect([name, compose.services[name].labels.autoheal]).toEqual([name, 'true']);
      expect([name, Boolean(compose.services[name].healthcheck)]).toEqual([name, true]);
    }
  });

  const logged = ['docker-compose.yml', 'docker-compose.metrics.yml'];
  const blockOf = (file) => yaml.load(read(`OSCAR_Deploy/${file}`))['x-logging'];

  test('both files hold the same logging block: json-file, the name as tag, the compose labels, a size cap', () => {
    const [a, b] = logged.map(blockOf);
    expect(a).toEqual(b);
    expect(a.driver).toBe('json-file');
    expect(a.options.tag).toBe('{{.Name}}');
    expect(a.options.labels.split(',').sort()).toEqual(['com.docker.compose.project', 'com.docker.compose.service']);
    expect(a.options['max-size']).toMatch(/^\d+m$/);
    expect(a.options['max-file']).toMatch(/^\d+$/);
  });

  test.each(logged)('%s: every service it makes writes those logs', (file) => {
    const compose = yaml.load(read(`OSCAR_Deploy/${file}`));
    const block = compose['x-logging'];
    for (const [name, service] of Object.entries(compose.services)) {
      // The metrics file adds settings to the base file's oscar service; the
      // base file gives it its logging.
      if (file !== 'docker-compose.yml' && !service.image) continue;
      expect([name, service.logging]).toEqual([name, block]);
    }
  });
});

// Alloy's file has no parser here: it is read as text, block by block.
// bodyOf(text, 'loki.process "containers"'): what stands between the braces
// of that block (the braces inside its strings come in pairs).
function bodyOf(text, head) {
  const start = text.indexOf(`${head} {`);
  if (start < 0) return null;
  const open = text.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === '{') depth += 1;
    if (text[i] === '}') depth -= 1;
    if (depth === 0) return text.slice(open + 1, i);
  }
  return null;
}
// settingsOf(body): every `name = "text"` line of a block, as { name: text }.
function settingsOf(body) {
  const settings = {};
  for (const line of String(body).split('\n')) {
    const at = line.indexOf(' = "');
    if (at < 0) continue;
    const text = line.slice(at + 3).trim().replace(/,$/, '');
    if (!text.endsWith('"')) continue;
    settings[line.slice(0, at).trim()] = JSON.parse(text);
  }
  return settings;
}

describe('Alloy', () => {
  const file = read('OSCAR_Deploy/alloy/config.alloy');
  const config = file.split('\n').filter((line) => !line.trim().startsWith('//')).join('\n');
  const compose = yaml.load(read('OSCAR_Deploy/docker-compose.metrics.yml'));
  const alloy = compose.services.alloy;
  const source = bodyOf(config, 'loki.source.file "containers"');
  const pipeline = bodyOf(config, 'loki.process "containers"');
  const stage = (kind) => settingsOf(bodyOf(pipeline, `stage.${kind}`));

  test('the helpers read a block and its settings', () => {
    expect(bodyOf('a "b" {\n  x = "1"\n  c {\n    y = "{{ z }}"\n  }\n}\nd {\n}', 'a "b"')).toBe('\n  x = "1"\n  c {\n    y = "{{ z }}"\n  }\n');
    expect(bodyOf('a {\n}', 'b')).toBeNull();
    expect(settingsOf('  x = "1"\n  y = "a \\"b\\"",\n  z = [w]\n')).toEqual({ x: '1', y: 'a "b"' });
    for (const body of [source, pipeline]) expect(body).not.toBeNull();
  });

  test('a list of settings that spans lines ends each of its lines with a comma', () => {
    // Alloy refuses the file otherwise ("missing ',' in field list"), and no
    // parser reads it here: the CI job "Docker host" was the first to say so.
    const lines = config.split('\n');
    let inside = 0;
    let seen = 0;
    lines.forEach((line, index) => {
      const text = line.trim();
      if (inside > 0 && text === '}') { inside -= 1; return; }
      if (inside > 0) {
        seen += 1;
        expect([index + 1, text, text.endsWith(',')]).toEqual([index + 1, text, true]);
      }
      if (/ = \{$/.test(text)) inside += 1;
    });
    expect(seen).toBe(10);
  });

  test('reads the containers\' log files, never the Docker API', () => {
    expect(config).not.toMatch(/docker\.sock|unix:\/\/|discovery\.docker|loki\.source\.docker/);
    expect(bodyOf(config, 'local.file_match "containers"').trim()).toBe('path_targets = [{"__path__" = "/var/lib/docker/containers/*/*-json.log"}]');
    expect(source).toMatch(/\n\s*targets\s+= local\.file_match\.containers\.targets\n/);
    expect(alloy.volumes).toContain('/var/lib/docker/containers:/var/lib/docker/containers:ro');
    // Promtail's service and file are gone.
    expect(compose.services.promtail).toBeUndefined();
    expect(fs.existsSync(path.join(DEPLOY, 'promtail'))).toBe(false);
  });

  test('the lines go from the files to the stages, and from the stages to Loki', () => {
    expect(source).toMatch(/\n\s*forward_to\s+= \[loki\.process\.containers\.receiver\]\n/);
    expect(pipeline).toMatch(/\n\s*forward_to = \[loki\.write\.loki\.receiver\]\n/);
    expect(settingsOf(bodyOf(bodyOf(config, 'loki.write "loki"'), 'endpoint'))).toEqual({ url: 'http://loki:3100/loki/api/v1/push' });
    // In the order that makes them: read the line, name the container, date
    // the line, label it, keep the text, drop the path.
    const order = [...pipeline.matchAll(/\n\s*stage\.([a-z_]+) \{/g)].map((m) => m[1]);
    // "match" (#1727) leaves two lines of Loki's own log out: after the
    // labels it selects on, and after the line is the container's own text.
    expect(order).toEqual(['json', 'regex', 'template', 'timestamp', 'labels', 'output', 'match', 'label_drop']);
  });

  test('the container\'s name and compose labels come from the line Docker wrote', () => {
    expect(stage('json')).toEqual({
      output: 'log', stream: 'stream', time: 'time', container: 'attrs.tag',
      compose_service: 'attrs."com.docker.compose.service"',
      compose_project: 'attrs."com.docker.compose.project"',
    });
    expect(stage('template')).toEqual({ source: 'container', template: '{{ or .container .container_id }}' });
    expect(stage('timestamp')).toEqual({ source: 'time', format: 'RFC3339Nano' });
    expect(stage('output')).toEqual({ source: 'output' });
    expect(bodyOf(pipeline, 'stage.label_drop').trim()).toBe('values = ["filename"]');
  });

  test('the regex gives a nameless line its container id, from the path Docker uses', () => {
    expect(stage('regex').source).toBe('filename');
    const re = new RegExp(stage('regex').expression.replace('(?P<', '(?<'));
    const id = 'ab12cd34ef56'.repeat(5) + 'abcd';
    expect(`/var/lib/docker/containers/${id}/${id}-json.log`.match(re).groups.container_id).toBe(id.slice(0, 12));
  });

  test('every label the Logs dashboard filters on is made', () => {
    const made = Object.keys(stage('labels'));
    expect(Object.values(stage('labels'))).toEqual(['', '', '', '']);
    const dashboard = read('OSCAR_Deploy/grafana/dashboards/oscar-logs.json');
    const used = [...new Set([...dashboard.matchAll(/[{,]\s*([a-z_]+)\s*[=!]~?\\"/g)].map((m) => m[1]))];
    expect(used.length).toBeGreaterThan(0);
    for (const label of used) expect([label, made.includes(label)]).toEqual([label, true]);
    expect(made.sort()).toEqual(['compose_project', 'compose_service', 'container', 'stream']);
    // Its own lines are a monitoring container's, as Promtail's of before are.
    const set = [...dashboard.matchAll(/container!~\\"([^"\\]+)\\"/g)].map((m) => m[1].split('|'));
    expect(set.length).toBeGreaterThan(0);
    for (const names of set) expect(names).toEqual(expect.arrayContaining(['oscar-alloy', 'oscar-promtail', 'oscar-loki']));
  });

  test('a new file is read from its first line, and a host that moves from Promtail goes on from its positions', () => {
    // tail_from_end would skip what a new container wrote before its file was found.
    expect(config).not.toContain('tail_from_end');
    expect(settingsOf(source).legacy_positions_file).toBe('/promtail/positions.yaml');
    expect(alloy.volumes).toEqual(expect.arrayContaining(['promtail-data:/promtail:ro', 'alloy-data:/var/lib/alloy/data']));
    expect(alloy.command).toContain('--storage.path=/var/lib/alloy/data');
    expect(Object.keys(compose.volumes)).toEqual(expect.arrayContaining(['alloy-data', 'promtail-data']));
  });

  test('the service: its file, root for Docker\'s files, the monitoring network alone, no host port, no report', () => {
    expect(alloy.image).toMatch(/^grafana\/alloy:v\d+\.\d+\.\d+@sha256:[0-9a-f]{64}$/);
    expect(alloy.container_name).toBe('oscar-alloy');
    expect(alloy.command).toEqual(['run', '/etc/alloy/config.alloy', '--storage.path=/var/lib/alloy/data',
      '--server.http.listen-addr=0.0.0.0:12345', '--disable-reporting']);
    expect(alloy.volumes).toContain('./alloy/config.alloy:/etc/alloy/config.alloy:ro');
    expect(alloy.user).toBe('0:0');
    expect(alloy.networks).toEqual(['monitoring']);
    expect(alloy.ports).toBeUndefined();
    expect(alloy.depends_on).toEqual(['loki']);
    expect(config).toMatch(/logging \{\n\s*level = "warn"\n\}/);
  });

  test('git gives the file the line endings a Linux container reads, on any checkout', () => {
    const rules = read('.gitattributes').split('\n').map((line) => line.trim());
    expect(rules).toContain('*.alloy text eol=lf');
  });

  // #1727: Loki refuses deletion on request, and Loki 3.7 then writes two
  // lines at every query. Alloy leaves those out of what it sends to Loki.
  test('leaves out Loki\'s two lines about a refused deletion, and nothing else', () => {
    const match = settingsOf(bodyOf(pipeline, 'stage.match'));
    expect(match).toEqual({
      selector: `{container="${compose.services.loki.container_name}"} |= "deletion is not available for this tenant"`,
      action: 'drop',
      drop_counter_reason: 'loki_deletion_refused',
    });
    expect(compose.services.loki.container_name).toBe('oscar-loki');
    // One such stage: no other line of any container is left out.
    expect(pipeline.match(/stage\.match \{/g)).toHaveLength(1);
    expect(pipeline.match(/action\s*=\s*"drop"/g)).toHaveLength(1);
    // After the labels are set (the selector reads one) and the line is the
    // container's own text, not Docker's JSON around it.
    const at = (text) => pipeline.indexOf(text);
    expect(at('stage.labels {')).toBeGreaterThan(-1);
    expect(at('stage.match {')).toBeGreaterThan(at('stage.labels {'));
    expect(at('stage.match {')).toBeGreaterThan(at('stage.output {'));
    // What makes Loki write them is in Loki's file, and the reason is the one the CI job reads.
    expect(yaml.load(read('OSCAR_Deploy/loki/loki-config.yaml')).limits_config.deletion_mode).toBe('disabled');
    const step = yaml.load(read('.github/workflows/ci-kubernetes.yml')).jobs['docker-host'].steps.find((s) => String(s.name).startsWith('Loki keeps logs one year'));
    expect(step.run).toContain("noise='deletion is not available for this tenant'");
    expect(step.run).toContain('reason="loki_deletion_refused"');
  });

  test('the CI job "Docker host" starts Loki and Alloy from the compose files and asks Loki what it holds', () => {
    const workflow = yaml.load(read('.github/workflows/ci-kubernetes.yml'));
    const step = workflow.jobs['docker-host'].steps.find((s) => String(s.name).startsWith('Alloy reads the log files'));
    expect(step).toBeDefined();
    const inOrder = [
      'C="docker compose -f docker-compose.yml -f docker-compose.metrics.yml"',
      'sudo grep -q \'a line Promtail sent\' "$log"',
      '$C create loki alloy',
      'docker volume ls -q --filter label=com.docker.compose.volume=promtail-data',
      'sudo tee "$positions/positions.yaml"',
      '$C up -d --no-deps loki alloy',
      'http://127.0.0.1:3100/loki/api/v1/query_range',
      '[ "$(wanted)" -eq 4 ]',
      'has \'a line naming nothing\' "container=\\"${plain:0:12}\\""',
      'index($1, "filename=")',
      'has \'a line written after the move\' \'container="moved-like"\'',
      '$2 == "a line Promtail sent" { again = 1 }',
      'wget -q -O - http://alloy:12345/-/ready',
      'test -z "$(docker port oscar-alloy)"',
    ];
    let from = 0;
    for (const text of inOrder) {
      const at = step.run.indexOf(text, from);
      expect([text, at >= from]).toEqual([text, true]);
      from = at + text.length;
    }
    // The port Loki is asked at is the one the compose file publishes on the loopback.
    expect(compose.services.loki.ports).toEqual(['127.0.0.1:3100:3100']);
    // The job runs when Alloy's file changes.
    const paths = (on) => workflow.on[on].paths;
    for (const on of ['pull_request', 'push']) expect([on, paths(on).includes('OSCAR_Deploy/alloy/**')]).toEqual([on, true]);
  });
});

// ── The host's scripts ───────────────────────────────────────────────────────
const AUTOHEAL = path.join(DEPLOY, 'scripts', 'oscar-autoheal.sh');
const SCHEDULE = path.join(DEPLOY, 'scripts', 'oscar-autoheal-schedule.sh');

describe('oscar-autoheal-schedule.sh', () => {
  const text = fs.readFileSync(SCHEDULE, 'utf8');

  test('installs a copy owned by root outside the checkout, and the unit runs that copy', () => {
    expect(text).toMatch(/^TARGET=\/usr\/local\/sbin\/oscar-autoheal$/m);
    expect(text).toMatch(/install -m 0755 -o root -g root "\$SOURCE" "\$TARGET"/);
    expect(text).toMatch(/^ExecStart=\$TARGET$/m);
    expect(text).not.toMatch(/^User=/m);
  });

  test('every 30 s, its lines in the journal under its own name', () => {
    expect(text).toMatch(/^OnUnitActiveSec=30s$/m);
    expect(text).toMatch(/^SyslogIdentifier=oscar-autoheal$/m);
    expect(text).toMatch(/^NoNewPrivileges=yes$/m);
  });
});

const hasBash = (process.platform !== 'win32' || process.env.OSCAR_TEST_BASH === '1')
  && spawnSync('bash', ['-c', 'true'], { encoding: 'utf8' }).status === 0;
const bashTest = hasBash ? test : test.skip;

// A docker that answers `ps` with $STUB_IDS, names each container, and logs
// every call; a restart of an id listed in $STUB_RESTART_FAILS fails.
const DOCKER_STUB = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$STUB_DIR/docker.log"
case "$1" in
  ps) [ "\${STUB_PS_FAILS:-0}" = 1 ] && exit 1; printf '%s' "\${STUB_IDS:-}" | tr ',' '\\n'; exit 0 ;;
  inspect) last="\${!#}"; printf '/name-%s\\n' "\${last:0:4}"; exit 0 ;;
  restart) case ",\${STUB_RESTART_FAILS:-}," in *",\${!#},"*) exit 1 ;; esac; exit 0 ;;
  *) exit 1 ;;
esac
`;

describe('oscar-autoheal.sh', () => {
  let root;
  const id = (c) => c.repeat(64);
  beforeEach(() => {
    if (!hasBash) return;
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-autoheal-'));
    fs.mkdirSync(path.join(root, 'bin'));
    fs.writeFileSync(path.join(root, 'bin', 'docker'), DOCKER_STUB, { mode: 0o755 });
  });
  afterEach(() => { if (root) fs.rmSync(root, { recursive: true, force: true }); });

  function run(env = {}) {
    const r = spawnSync('bash', [AUTOHEAL], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${path.join(root, 'bin')}${path.delimiter}${process.env.PATH}`, STUB_DIR: root, ...env },
    });
    const log = path.join(root, 'docker.log');
    return { code: r.status, out: `${r.stdout}${r.stderr}`, calls: fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [] };
  }

  bashTest('asks Docker for the unhealthy containers labelled autoheal=true, and restarts each', () => {
    const r = run({ STUB_IDS: `${id('a')},${id('b')}` });
    expect(r.code).toBe(0);
    expect(r.calls[0]).toBe('ps --quiet --no-trunc --filter label=autoheal=true --filter health=unhealthy');
    expect(r.calls).toContain(`restart -t 20 ${id('a')}`);
    expect(r.calls).toContain(`restart -t 20 ${id('b')}`);
    expect(r.out).toContain('restarted name-aaaa (aaaaaaaaaaaa): Docker reported it unhealthy');
  });

  bashTest('nothing unhealthy: nothing restarted', () => {
    const r = run();
    expect(r.code).toBe(0);
    expect(r.calls.filter((c) => c.startsWith('restart'))).toEqual([]);
    expect(r.out).toBe('');
  });

  bashTest('Docker not answering: no restart, a failed pass', () => {
    const r = run({ STUB_PS_FAILS: '1', STUB_IDS: id('a') });
    expect(r.code).toBe(1);
    expect(r.calls.filter((c) => c.startsWith('restart'))).toEqual([]);
    expect(r.out).toContain('could not ask Docker');
  });

  bashTest('a restart that fails: the others are still restarted, the pass fails', () => {
    const r = run({ STUB_IDS: `${id('a')},${id('b')}`, STUB_RESTART_FAILS: id('a') });
    expect(r.code).toBe(1);
    expect(r.calls).toContain(`restart -t 20 ${id('b')}`);
    expect(r.out).toContain('could not restart name-aaaa');
  });

  bashTest('an answer that is not a container id is never acted upon', () => {
    const r = run({ STUB_IDS: `--all,${id('c')}` });
    expect(r.code).toBe(1);
    expect(r.calls.filter((c) => c.includes('--all'))).toEqual([]);
    expect(r.calls).toContain(`restart -t 20 ${id('c')}`);
  });

  bashTest('its settings: another label and stop time are used; odd values are refused before Docker is asked', () => {
    const ok = run({ OSCAR_AUTOHEAL_LABEL: 'heal', OSCAR_AUTOHEAL_STOP_TIMEOUT: '5', STUB_IDS: id('d') });
    expect(ok.code).toBe(0);
    expect(ok.calls[0]).toContain('--filter label=heal --filter');
    expect(ok.calls).toContain(`restart -t 5 ${id('d')}`);
    for (const env of [{ OSCAR_AUTOHEAL_LABEL: 'a b' }, { OSCAR_AUTOHEAL_LABEL: 'x=y,z' }, { OSCAR_AUTOHEAL_STOP_TIMEOUT: '-1' }, { OSCAR_AUTOHEAL_STOP_TIMEOUT: '1000' }]) {
      fs.rmSync(path.join(root, 'docker.log'), { force: true });
      const r = run({ ...env, STUB_IDS: id('e') });
      expect([env, r.code, r.calls]).toEqual([env, 2, []]);
    }
  });
});

// #1513: the first move of an installed server (the production VPS,
// 2026-11-30) also upgraded its monitoring, Grafana by two major versions,
// which the guide did not say. It now tells to look first and to keep a copy
// of Grafana's volume.
describe('the Admin Guide, 13.8: moving an installed server', () => {
  const guide = read('Documentation/Server_Operations/OSCAR - Server Admin Guide.md');
  const section = guide.slice(guide.indexOf('### 13.8 '), guide.indexOf('### 13.9 '));

  test('it says the move brings the monitoring images to the pinned versions', () => {
    expect(section.length).toBeGreaterThan(1000);
    expect(section).toContain('brings the monitoring images to the versions the compose files pin');
  });

  test('it looks first: the versions in service and a dry run, before anything is made again', () => {
    const dryRun = section.indexOf('sudo $C up -d --remove-orphans --dry-run');
    const move = section.indexOf('sudo $C up -d --remove-orphans $(sudo $C config --services | grep -vx alloy)');
    expect(dryRun).toBeGreaterThan(-1);
    expect(move).toBeGreaterThan(dryRun);
    expect(section).toContain('ends with `No such image`');
  });

  test('it backs up Grafana\'s volume with Grafana stopped, before the move', () => {
    const stop = section.indexOf('sudo $C stop grafana');
    const backup = section.indexOf('sudo tar czf /root/grafana-data-$(date +%F).tgz -C /var/lib/docker/volumes/oscar_deploy_grafana-data/_data .');
    const move = section.indexOf('sudo docker stop oscar-promtail');
    expect(stop).toBeGreaterThan(-1);
    expect(backup).toBeGreaterThan(stop);
    expect(move).toBeGreaterThan(backup);
  });

  test('its check reads the mounts whole, and the volume it backs up is the compose file\'s', () => {
    expect(section).toContain("docker ps --no-trunc --format '{{.Names}}  {{.Mounts}}' | grep docker.sock");
    const metrics = yaml.load(read('OSCAR_Deploy/docker-compose.metrics.yml'));
    expect(Object.keys(metrics.volumes)).toContain('grafana-data');
    expect(metrics.services.grafana.volumes).toContain('grafana-data:/var/lib/grafana');
  });
});
