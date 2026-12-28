// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

// #1059: OSCAR_Deploy/kubernetes/ held to what the image and the server
// expect. A kind cluster deploys it in .github/workflows/ci-kubernetes.yml;
// this file catches, in the required job, a path, port, host or setting that
// drifts from the Dockerfiles, the server or the VPS's nginx — and the Route,
// which kind cannot check.

const fs = require('node:fs');
const path = require('node:path');
const yaml = require('js-yaml');
const { trustProxyHops } = require('../../src/utils/clusterSettings');
const processSettings = require('../../src/utils/processSettings');

const REPO = path.resolve(__dirname, '../../..');
const K8S = path.join(REPO, 'OSCAR_Deploy/kubernetes');

const read = (rel) => fs.readFileSync(path.join(K8S, rel), 'utf8');
const load = (rel) => yaml.load(read(rel));

// KEY=VALUE lines of an env file, comments and blank lines left out, as
// kustomize and `kubectl create secret --from-env-file` read it.
function envOf(text) {
  const out = {};
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (t === '' || t.startsWith('#')) continue;
    const eq = t.indexOf('=');
    out[t.slice(0, eq)] = t.slice(eq + 1);
  }
  return out;
}

// A configMapGenerator's literals, as an object.
function literalsOf(kustomization) {
  const gen = (kustomization.configMapGenerator || []).find(g => g.name === 'oscar-settings');
  return envOf((gen?.literals || []).join('\n'));
}

const deployment = load('base/deployment.yaml');
const pod = deployment.spec.template.spec;
const container = pod.containers[0];

// #1719. The heap's ceiling a container names, in MB of old space.
function heapOf(c) {
  const options = (c.env || []).find(e => e.name === 'NODE_OPTIONS');
  const named = /^--max-old-space-size=(\d+)$/.exec(options ? options.value : '');
  return named ? Number(named[1]) : null;
}
// A memory quantity of a manifest (Mi or Gi), in MiB.
function mebibytes(quantity) {
  const [, number, unit] = /^(\d+)(Mi|Gi)$/.exec(quantity);
  return Number(number) * (unit === 'Gi' ? 1024 : 1);
}
// What the server holds outside its heap: SQLite's page cache and memory map
// (db.js: 64 MB and 256 MB), and as much again as the cache for the rest.
const ROOM_OUTSIDE_HEAP_MB = 64 + 256 + 64;
// How long Traefik keeps a connection to the server that nothing is sent on.
const TRAEFIK_IDLE_MS = 90000;
const settings = envOf(read('base/settings.env'));
const secretKeys = Object.keys(envOf(read('base/secrets.env.example')));
const dockerfile = fs.readFileSync(path.join(REPO, 'Oscar_Server/Dockerfile'), 'utf8');
const bundle = read('Dockerfile.bundle');
const nginx = fs.readFileSync(path.join(REPO, 'OSCAR_Deploy/nginx/oscar.conf.example'), 'utf8');

describe('every manifest is there and reads', () => {
  const files = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.yaml')) files.push(p);
    }
  })(K8S);

  test.each(files.map(f => path.relative(K8S, f)))('%s', (rel) => {
    // A file may hold several documents (---), as the pod mode's do.
    expect(() => yaml.loadAll(read(rel))).not.toThrow();
  });

  test.each(files.filter(f => f.endsWith('kustomization.yaml')).map(f => path.relative(K8S, f)))(
    '%s names files and folders that exist', (rel) => {
      const k = load(rel);
      const dir = path.dirname(path.join(K8S, rel));
      const named = [
        ...(k.resources || []),
        ...(k.patches || []).map(p => p.path).filter(Boolean),
        ...(k.configMapGenerator || []).flatMap(g => g.envs || []),
      ];
      expect(named.length).toBeGreaterThan(0);
      for (const n of named) expect(fs.existsSync(path.join(dir, n))).toBe(true);
    });

  test('the guide the base names exists', () => {
    const named = /Guide: (.+\.md)/.exec(read('base/kustomization.yaml'))[1];
    expect(fs.existsSync(path.join(REPO, named))).toBe(true);
  });
});

describe('the pod', () => {
  test('one replica, replaced, never rolled: SQLite and the queue are in one process', () => {
    expect(deployment.spec.replicas).toBe(1);
    expect(deployment.spec.strategy).toEqual({ type: 'Recreate' });
  });

  test('restricted pod security, with no uid or group of its own (OpenShift chooses them)', () => {
    expect(pod.securityContext).toEqual({ runAsNonRoot: true, seccompProfile: { type: 'RuntimeDefault' } });
    expect(container.securityContext.allowPrivilegeEscalation).toBe(false);
    expect(container.securityContext.capabilities.drop).toEqual(['ALL']);
    expect(pod.automountServiceAccountToken).toBe(false);
  });

  test('the probes ask /health naming localhost, which the production redirect leaves alone', () => {
    for (const probe of ['startupProbe', 'readinessProbe', 'livenessProbe']) {
      expect(container[probe].httpGet.path).toBe('/health');
      expect(container[probe].httpGet.port).toBe('http');
      expect(container[probe].httpGet.httpHeaders).toEqual([{ name: 'Host', value: 'localhost' }]);
    }
    const server = fs.readFileSync(path.join(REPO, 'Oscar_Server/src/server.js'), 'utf8');
    expect(server).toContain("const isLocalhost = host === 'localhost'");
  });

  test('a busy server is waited for minutes before it leaves its Service or is restarted, and keeps a CPU (#1150)', () => {
    // On a full machine /health answered after more than 10 s: with one
    // replica, leaving the Service fails every page and a restart loses the
    // runs in progress.
    const cpus = (v) => (String(v).endsWith('m') ? Number.parseInt(v, 10) / 1000 : Number(v));
    const ready = container.readinessProbe;
    const live = container.livenessProbe;
    expect(ready.timeoutSeconds).toBeGreaterThanOrEqual(15);
    expect(ready.periodSeconds * ready.failureThreshold).toBeGreaterThanOrEqual(90);
    expect(live.timeoutSeconds).toBeGreaterThanOrEqual(30);
    expect(live.periodSeconds * live.failureThreshold).toBeGreaterThanOrEqual(300);
    expect(cpus(container.resources.requests.cpu)).toBeGreaterThanOrEqual(1);
    expect(cpus(container.resources.limits.cpu)).toBeGreaterThanOrEqual(cpus(container.resources.requests.cpu));
  });

  test('the port is the image\'s', () => {
    expect(container.ports).toEqual([{ name: 'http', containerPort: 3001 }]);
    expect(dockerfile).toMatch(/^EXPOSE 3001$/m);
    expect(settings.PORT).toBe('3001');
  });

  test('the data directory is the volume, /tmp an emptyDir, HOME in /tmp', () => {
    expect(container.volumeMounts).toEqual([
      { name: 'data', mountPath: '/app/data' },
      { name: 'run-workspaces', mountPath: settings.RUN_WORKSPACES_DIR },
      { name: 'tmp', mountPath: '/tmp' },
    ]);
    expect(pod.volumes.find(v => v.name === 'data').persistentVolumeClaim.claimName).toBe('oscar-data');
    expect(load('base/data-volume.yaml').metadata.name).toBe('oscar-data');
    expect(pod.volumes.find(v => v.name === 'tmp').emptyDir).toBeDefined();
    expect(settings.HOME).toBe('/tmp');
  });

  test('settings and secrets come from oscar-settings and oscar-secrets', () => {
    expect(container.envFrom).toEqual([
      { configMapRef: { name: 'oscar-settings' } },
      { secretRef: { name: 'oscar-secrets' } },
    ]);
    expect(load('base/kustomization.yaml').configMapGenerator[0].name).toBe('oscar-settings');
  });

  test('settings and secrets reach the server, and the runner\'s key comes from a Secret of its own', () => {
    expect(container.env).toEqual([
      { name: 'RUN_AGENT_TOKEN', valueFrom: { secretKeyRef: { name: 'oscar-runner', key: 'RUN_AGENT_TOKEN' } } },
      // #1719: the heap's ceiling, beside the memory limit it goes with.
      { name: 'NODE_OPTIONS', value: '--max-old-space-size=512' },
    ]);
  });

  test('the Service selects the pod', () => {
    const service = load('base/service.yaml');
    for (const [k, v] of Object.entries(service.spec.selector)) {
      expect(deployment.spec.template.metadata.labels[k]).toBe(v);
    }
    expect(service.spec.ports).toEqual([{ name: 'http', port: 3001, targetPort: 'http' }]);
  });
});

describe('the runner container (run isolation)', () => {
  const runner = pod.containers.find(c => c.name === 'runner');
  const { SERVER_SECRETS, startupProblem } = require('../../src/runner-agent/agent');
  const envOfRunner = Object.fromEntries((runner.env || []).filter(e => 'value' in e).map(e => [e.name, e.value]));

  test('the server sends its runs there', () => {
    expect(pod.containers.map(c => c.name)).toEqual(['oscar', 'runner']);
    expect(settings.RUN_ISOLATION).toBe('isolated');
    // The pod's containers share 127.0.0.1: the agent's and the server's defaults.
    expect(settings).not.toHaveProperty('RUN_AGENT_HOST');
    expect(settings).not.toHaveProperty('RUN_SERVER_URL');
  });

  test('the same image, the agent, and none of the server\'s settings, secrets or data', () => {
    expect(runner.image).toBe(container.image);
    expect(runner.command).toEqual(['node', 'src/runner-agent/agent.js']);
    expect(runner.envFrom).toBeUndefined();
    expect(runner.volumeMounts).toEqual([
      { name: 'run-workspaces', mountPath: settings.RUN_WORKSPACES_DIR },
      { name: 'runner-tmp', mountPath: '/tmp' },
    ]);
    expect(envOfRunner.RUN_WORKSPACES_DIR).toBe(settings.RUN_WORKSPACES_DIR);
    expect(envOfRunner.BRU_CMD).toBe(settings.BRU_CMD);
    for (const k of [...SERVER_SECRETS, ...secretKeys]) expect(runner.env.map(e => e.name)).not.toContain(k);
    expect(runner.env.find(e => e.name === 'RUN_AGENT_TOKEN')).toEqual(container.env[0]);
    expect(startupProblem({ ...envOfRunner, RUN_AGENT_TOKEN: 'x'.repeat(64) }, () => false)).toBeNull();
  });

  test('the two share the run folders only, and not their processes', () => {
    expect(pod.shareProcessNamespace).toBeUndefined();
    for (const name of ['run-workspaces', 'runner-tmp']) {
      expect(pod.volumes.find(v => v.name === name).emptyDir).toBeDefined();
    }
    expect(runner.securityContext.allowPrivilegeEscalation).toBe(false);
    expect(runner.securityContext.capabilities.drop).toEqual(['ALL']);
  });

  test('its probes reach the agent on the pod\'s loopback, at its port', () => {
    const agent = fs.readFileSync(path.join(REPO, 'Oscar_Server/src/runner-agent/agent.js'), 'utf8');
    expect(agent).toContain("process.env.RUN_AGENT_PORT || '3002'");
    for (const probe of ['startupProbe', 'livenessProbe']) {
      expect(runner[probe].exec.command.join(' ')).toContain("connect(3002,'127.0.0.1')");
    }
  });
});

describe('the image', () => {
  test('USER is uid 1000 by number, and the data directory is group 0\'s too', () => {
    expect(dockerfile).toMatch(/^USER 1000$/m);
    expect(dockerfile).toMatch(/chgrp -R 0 \/app\/data/);
    expect(dockerfile).toMatch(/chmod -R g=u \/app\/data/);
  });

  // #1489: COPY leaves the program root's; the server's user owns only the
  // two folders written at run time, and nobody but root may write the rest.
  test('the program stays root\'s: only the folders written at run time are the server user\'s', () => {
    const lines = dockerfile.split('\n').map(l => l.trim()).filter(l => !l.startsWith('#'));
    const chowns = lines.filter(l => l.includes('chown '));
    expect(chowns).toHaveLength(1);
    expect(chowns[0].startsWith('chown -R node:node /app/data /app/run-workspaces')).toBe(true);
    expect(lines.some(l => l.startsWith('RUN chmod -R go-w /app '))).toBe(true);
    // No COPY hands a file of the program to another owner.
    const copies = lines.filter(l => l.startsWith('COPY '));
    expect(copies.length).toBeGreaterThan(3);
    for (const line of copies) expect(line.includes('--chown')).toBe(false);
    // The cluster smoke script reads owner and mode in the running container.
    const smoke = fs.readFileSync(path.join(K8S, 'ci', 'smoke.sh'), 'utf8');
    expect(smoke).toContain("in_oscar stat -c '%u:%a'");
    for (const file of ['/app/src/server.js', '/app/node_modules', '/app/package.json']) expect(smoke).toContain(file);
  });

  test('the bundle puts the collection and the matrix where the settings say', () => {
    expect(bundle).toMatch(new RegExp(String.raw`^COPY --chown=0:0 Bruno_Collection/ ${settings.COLLECTION_PATH}/$`, 'm'));
    expect(bundle).toMatch(new RegExp(String.raw`^COPY --chown=0:0 compatibility.json ${settings.COMPATIBILITY_FILE}$`, 'm'));
  });

  test('the Bruno CLI is where BRU_CMD says', () => {
    expect(dockerfile).toContain(`ln -s /opt/bruno-cli/node_modules/.bin/bru ${settings.BRU_CMD}`);
  });

  test('the local run reports stay out of the bundle', () => {
    const ignore = read('Dockerfile.bundle.dockerignore').split('\n').map(l => l.trim());
    expect(ignore).toEqual(expect.arrayContaining(['*', '!Bruno_Collection', '!compatibility.json', 'Bruno_Collection/Validation_Reports']));
    expect(ignore.indexOf('Bruno_Collection/Validation_Reports')).toBeGreaterThan(ignore.indexOf('!Bruno_Collection'));
  });
});

// #1130: one run in a pod of its own. The run image holds Bruno, the
// collection and the run pod's entrypoint, and nothing else of the server.
describe('the run image (option 4)', () => {
  const runImage = read('Dockerfile.run');
  const fromOf = (text) => text.split('\n').filter(l => l.startsWith('FROM ')).map(l => l.split(/\s+/)[1]);

  test('its base image is the server\'s, by digest', () => {
    const server = fromOf(dockerfile);
    expect(fromOf(runImage)).toEqual([server[server.length - 1]]);
    expect(fromOf(runImage)[0]).toMatch(/@sha256:[0-9a-f]{64}$/);
  });

  // #1476: started from a file its user cannot read, a process is closed to
  // the other processes of that user. Set as root, before the pod's user.
  test('Node is execute-only for the pod\'s user, and the kept pods\' CI asks a pod for its program\'s inputs', () => {
    const lines = runImage.split('\n');
    const mode = lines.indexOf('RUN chmod 0711 /usr/local/bin/node');
    expect(mode).toBeGreaterThan(-1);
    expect(mode).toBeLessThan(lines.indexOf('USER 1000'));
    expect(mode).toBeGreaterThan(lines.findIndex(l => l.includes('bru --version')));
    const ci = read('ci/kept-pods.sh');
    expect(ci).toContain("sh -c 'cat /proc/1/environ > /dev/null'");
    expect(ci).toContain("grep -qi 'permission denied'");
  });

  test('Bruno is installed as the server image installs it', () => {
    const install = (text) => text.split('\n')
      .filter(l => /npm ci --omit=dev --ignore-scripts|ln -s \/opt\/bruno-cli|bru --version/.test(l)).map(l => l.trim());
    expect(install(runImage)).toEqual(install(dockerfile));
  });

  test('of the server, it copies the run pod\'s entrypoint only', () => {
    const copies = runImage.split('\n').filter(l => l.startsWith('COPY ')).map(l => l.replace(/--chown=\S+ /, '').split(/\s+/).slice(1, -1)).flat();
    expect(copies.filter(c => c.startsWith('Oscar_Server/'))).toEqual(
      ['Oscar_Server/bruno-cli/package.json', 'Oscar_Server/bruno-cli/package-lock.json', 'Oscar_Server/src/run-pod/']);
    expect(runImage).toMatch(/^USER 1000$/m);
    expect(runImage).toMatch(/^ENTRYPOINT \["node", "\/opt\/run-pod\/entrypoint\.js"\]$/m);
    const ignore = read('Dockerfile.run.dockerignore').split('\n').map(l => l.trim());
    expect(ignore).toEqual(expect.arrayContaining(['*', '!Oscar_Server/src/run-pod', '!Bruno_Collection', 'Bruno_Collection/Validation_Reports']));
    expect(ignore.filter(l => l.startsWith('!Oscar_Server/'))).toEqual(
      ['!Oscar_Server/bruno-cli/package.json', '!Oscar_Server/bruno-cli/package-lock.json', '!Oscar_Server/src/run-pod']);
  });

  test('build-images.sh builds it from the repository root', () => {
    const script = read('build-images.sh');
    expect(script).toContain('build -f "$here/Dockerfile.run" $ignore -t "$prefix/oscar-run:$tag" "$root"');
    expect(script).toContain('--ignorefile=$here/Dockerfile.run.dockerignore');
  });
});

describe('settings and secrets', () => {
  const SECRETS = ['ENCRYPTION_KEY', 'JWT_SECRET', 'PLATFORM_BOOTSTRAP_TOKEN', 'METRICS_TOKEN', 'SMTP_PASS'];

  test('the secrets are in the Secret, never in the ConfigMap', () => {
    expect(secretKeys).toEqual(SECRETS);
    for (const k of SECRETS) expect(settings).not.toHaveProperty(k);
    expect(Object.values(envOf(read('base/secrets.env.example')))).toEqual(SECRETS.map(() => ''));
  });

  test('what the server cannot start without is set', () => {
    const server = fs.readFileSync(path.join(REPO, 'Oscar_Server/src/server.js'), 'utf8');
    const required = JSON.parse(/const REQUIRED_ENV = (\[[^\]]*\])/.exec(server)[1].replaceAll("'", '"'));
    for (const k of required) expect(k in settings || secretKeys.includes(k)).toBe(true);
  });

  test('every setting is a variable OSCAR reads (or Node, for HOME, TZ and its thread pool)', () => {
    const src = [];
    (function walk(dir) {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.name.endsWith('.js')) src.push(fs.readFileSync(p, 'utf8'));
      }
    })(path.join(REPO, 'Oscar_Server/src'));
    const used = new Set(src.join('\n').match(/process\.env\.[A-Z_]+/g).map(s => s.slice('process.env.'.length)));
    for (const k of Object.keys(settings)) {
      expect(['HOME', 'TZ', 'UV_THREADPOOL_SIZE'].includes(k) || used.has(k) ? k : `${k} is read by nothing`).toBe(k);
    }
  });

  // #1719. Node reads the thread pool and the heap's ceiling before the
  // server's code runs: they are in the container's environment, and the
  // server says at its start what it was given (utils/processSettings.js).
  test('the thread pool is named, in the server\'s environment before Node starts', () => {
    expect(settings.UV_THREADPOOL_SIZE).toBe('16');
    expect(processSettings.threadPoolSize(settings)).toBe(16);
    expect(container.envFrom).toEqual(expect.arrayContaining([{ configMapRef: { name: 'oscar-settings' } }]));
  });

  test('the listener\'s time-outs are the server\'s defaults: the file shows them, and sets neither', () => {
    expect(settings).not.toHaveProperty('KEEP_ALIVE_TIMEOUT_MS');
    expect(settings).not.toHaveProperty('HEADERS_TIMEOUT_MS');
    const shown = read('base/settings.env');
    expect(shown).toContain(`# KEEP_ALIVE_TIMEOUT_MS=${processSettings.DEFAULT_KEEP_ALIVE_MS}\n`);
    expect(shown).toContain(`# HEADERS_TIMEOUT_MS=${processSettings.DEFAULT_HEADERS_MS}\n`);
    // Longer than Traefik keeps an idle connection to the server.
    expect(processSettings.DEFAULT_KEEP_ALIVE_MS).toBeGreaterThan(TRAEFIK_IDLE_MS);
    expect(processSettings.listenerTimeouts(settings).notices).toEqual([]);
  });

  test('the heap\'s ceiling is named with the memory limit, and leaves room outside the heap', () => {
    expect(heapOf(container)).toBe(512);
    expect(mebibytes(container.resources.limits.memory)).toBe(1024);
    expect(mebibytes(container.resources.limits.memory) - heapOf(container)).toBeGreaterThanOrEqual(ROOM_OUTSIDE_HEAP_MB);
    // In the Deployment, beside the limit: the settings do not carry it, and
    // no other variable of the container is Node's to read.
    expect(settings).not.toHaveProperty('NODE_OPTIONS');
    expect(container.env.map(e => e.name)).toEqual(['RUN_AGENT_TOKEN', 'NODE_OPTIONS']);
    // The runner starts the runs: the server's ceiling is not its own.
    const runner = pod.containers.find(c => c.name === 'runner');
    expect(runner.env.map(e => e.name)).not.toContain('NODE_OPTIONS');
    expect(runner.env.map(e => e.name)).not.toContain('UV_THREADPOOL_SIZE');
  });

  test('the Docker host names the same two: a ceiling of 2048 MB without a memory limit, 16 threads', () => {
    const compose = yaml.load(fs.readFileSync(path.join(REPO, 'OSCAR_Deploy/docker-compose.yml'), 'utf8'));
    const server = compose.services.oscar;
    expect(server.environment.NODE_OPTIONS).toBe('--max-old-space-size=${OSCAR_HEAP_MB:-2048}');
    expect(server.environment.UV_THREADPOOL_SIZE).toBe('${UV_THREADPOOL_SIZE:-16}');
    // No memory limit on the server there: a ceiling of the heap is not one.
    expect(server).not.toHaveProperty('mem_limit');
    expect(server).not.toHaveProperty('deploy');
    // The runner container starts the runs: neither of the two is its own.
    expect(Object.keys(compose.services['oscar-runner'].environment)).toEqual(
      ['RUN_AGENT_TOKEN', 'RUN_AGENT_HOST', 'RUN_WORKSPACES_DIR', 'BRU_CMD', 'NODE_ENV', 'TZ', 'HOME']);
    const example = fs.readFileSync(path.join(REPO, 'OSCAR_Deploy/.env.example'), 'utf8');
    for (const line of ['# OSCAR_HEAP_MB=2048', '# UV_THREADPOOL_SIZE=16', '# KEEP_ALIVE_TIMEOUT_MS=95000', '# HEADERS_TIMEOUT_MS=100000']) expect(example).toContain(`${line}\n`);
  });

  test('the hop count is one the server accepts, and outbound addresses stay checked', () => {
    expect(trustProxyHops(settings.TRUST_PROXY_HOPS)).toBe(1);
    expect(settings).not.toHaveProperty('ALLOW_PRIVATE_TARGETS');
    expect(settings.NODE_ENV).toBe('production');
  });
});

describe('the overlays', () => {
  const k8s = load('overlays/kubernetes/kustomization.yaml');
  const ocp = load('overlays/openshift/kustomization.yaml');
  const ingress = load('overlays/kubernetes/ingress.yaml');
  const route = load('overlays/openshift/route.yaml');
  const nginxBody = /client_max_body_size\s+(\d+)M;/.exec(nginx)[1];
  const nginxTimeout = /proxy_read_timeout\s+(\d+)s;/.exec(nginx)[1];

  test('each names one host for its way in, APP_URL and the redirect', () => {
    for (const [k, host] of [[k8s, ingress.spec.rules[0].host], [ocp, route.spec.host]]) {
      const lit = literalsOf(k);
      expect(lit.APP_URL).toBe(`https://${host}`);
      expect(lit.ALLOWED_REDIRECT_HOSTS).toBe(host);
      expect(k.configMapGenerator[0].behavior).toBe('merge');
    }
    expect(ingress.spec.tls[0].hosts).toEqual([ingress.spec.rules[0].host]);
  });

  test('both name the same image', () => {
    expect(k8s.images).toEqual(ocp.images);
    expect(k8s.images[0].name).toBe(container.image);
  });

  test('the Ingress gives the limits the VPS\'s nginx gives', () => {
    const a = ingress.metadata.annotations;
    expect(a['nginx.ingress.kubernetes.io/proxy-body-size']).toBe(`${nginxBody}m`);
    expect(a['nginx.ingress.kubernetes.io/proxy-read-timeout']).toBe(nginxTimeout);
    expect(a['nginx.ingress.kubernetes.io/proxy-send-timeout']).toBe(nginxTimeout);
    expect(ingress.spec.rules[0].http.paths).toEqual([
      { path: '/', pathType: 'Prefix', backend: { service: { name: 'oscar', port: { name: 'http' } } } },
    ]);
  });

  test('the Route ends TLS at the router, redirects http, and waits as long as nginx', () => {
    expect(route.spec.tls).toEqual({ termination: 'edge', insecureEdgeTerminationPolicy: 'Redirect' });
    expect(route.metadata.annotations['haproxy.router.openshift.io/timeout']).toBe(`${nginxTimeout}s`);
    expect(route.spec.to).toEqual({ kind: 'Service', name: 'oscar', weight: 100 });
    expect(route.spec.port).toEqual({ targetPort: 'http' });
  });

  test('plain Kubernetes gives the volume to the image\'s uid; OpenShift chooses its own', () => {
    const patch = load('overlays/kubernetes/data-volume-group.yaml');
    expect(patch.spec.template.spec.securityContext.fsGroup).toBe(1000);
    expect(ocp.patches).toBeUndefined();
    expect(read('overlays/openshift/kustomization.yaml')).not.toMatch(/runAsUser|fsGroup/);
  });
});

describe('what CI deploys', () => {
  const workflow = fs.readFileSync(path.join(REPO, '.github/workflows/ci-kubernetes.yml'), 'utf8');

  test('the OpenShift-like deployment runs under a uid the image does not know, in group 0', () => {
    const user = load('ci/openshift-like/openshift-user.yaml').spec.template.spec.securityContext;
    expect(user.runAsUser).not.toBe(1000);
    expect(user.runAsUser).toBeGreaterThan(1000000);
    expect(user.runAsGroup).toBe(0);
    expect(workflow).toContain(`= ${user.runAsUser}`);
  });

  test('both CI deployments create the runner\'s Secret, and check what the runner holds', () => {
    // The two deployments with a runner container, the pod mode's (the
    // dispatcher's key) on kind, and k3s's.
    expect(workflow.match(/create secret generic oscar-runner --from-literal=RUN_AGENT_TOKEN=/g)).toHaveLength(4);
    expect(workflow).toContain('exec deploy/oscar -c runner');
  });

  test('both CI deployments use the image the workflow builds', () => {
    const build = /build-images\.sh (\S+) (\S+)/.exec(workflow);
    for (const rel of ['ci/openshift-like/kustomization.yaml', 'ci/kubernetes/kustomization.yaml']) {
      const img = load(rel).images[0];
      expect(`${img.newName}:${img.newTag}`).toBe(`${build[1]}/oscar:${build[2]}`);
    }
    expect(load('ci/kubernetes/kustomization.yaml').images[0].name).toBe(load('overlays/kubernetes/kustomization.yaml').images[0].newName);
  });

  test('the workflow runs when what it deploys changes', () => {
    for (const p of ['OSCAR_Deploy/kubernetes/**', 'Oscar_Server/Dockerfile', 'Oscar_Server/src/server.js', 'Oscar_Server/src/runCalls.js', 'Oscar_Server/src/utils/clusterSettings.js',
      'Oscar_Server/src/runner-agent/**', 'Oscar_Server/src/utils/runAgentPeer.js', 'Oscar_Server/src/run-pod/**',
      'Oscar_Server/src/run-dispatcher/**']) {
      expect(workflow.split(`'${p}'`).length - 1).toBe(2);   // pull_request and push
    }
  });
});

// ── #1130: pod mode, each run in a pod of its own ────────────────────────────
// The runs' namespace (runs/), the component that turns an overlay to pod
// mode (components/pod-runs/), and what the kind CI deploys of them.
describe('pod mode (option 4)', () => {
  const loadAll = (rel) => yaml.loadAll(read(rel));
  const byKind = (docs, kind, name) => docs.find(d => d.kind === kind && (!name || d.metadata.name === name));
  const runsK = load('runs/kustomization.yaml');
  const runsDocs = runsK.resources.flatMap(r => loadAll(`runs/${r}`));
  const component = load('components/pod-runs/kustomization.yaml');
  const compDocs = component.resources.flatMap(r => loadAll(`components/pod-runs/${r}`));
  const generated = (name) => envOf((component.configMapGenerator.find(g => g.name === name)?.literals || []).join('\n'));
  const serverSettings = generated('oscar-settings');
  const dispatcherSettings = generated('oscar-dispatcher-settings');
  const dispatcher = byKind(compDocs, 'Deployment', 'oscar-dispatcher');
  const dPod = dispatcher.spec.template.spec;
  const dContainer = dPod.containers[0];

  test('the runs\' namespace is held to "restricted", and everything in it names it', () => {
    const ns = byKind(runsDocs, 'Namespace');
    expect(ns.metadata.name).toBe('oscar-runs');
    expect(ns.metadata.labels['pod-security.kubernetes.io/enforce']).toBe('restricted');
    for (const d of runsDocs.filter(x => x.kind !== 'Namespace')) expect([d.kind, d.metadata.namespace]).toEqual([d.kind, 'oscar-runs']);
    expect(byKind(runsDocs, 'ServiceAccount', 'oscar-run').automountServiceAccountToken).toBe(false);
    expect(byKind(runsDocs, 'ResourceQuota')).toBeDefined();
  });

  test('the quota has room for as many run pods as it allows, each of the dispatcher\'s default size (#1307)', () => {
    const { hard } = byKind(runsDocs, 'ResourceQuota').spec;
    const size = require('../../src/run-dispatcher/dispatcher').settingsOf({});
    const cpus = (value) => (String(value).endsWith('m') ? Number(String(value).slice(0, -1)) / 1000 : Number(value));
    const gibibytes = (value) => (String(value).endsWith('Mi') ? Number(String(value).slice(0, -2)) / 1024 : Number(String(value).replace('Gi', '')));
    const pods = Number(hard.pods);
    expect(pods).toBe(50);
    // What the pods may use: exactly that many pods at their limit.
    expect(cpus(hard['limits.cpu'])).toBe(pods * cpus(size.cpuLimit));
    expect(gibibytes(hard['limits.memory'])).toBe(pods * gibibytes(size.memoryLimit));
    // What they ask for: room for all of them.
    expect(cpus(hard['requests.cpu'])).toBeGreaterThanOrEqual(pods * cpus(size.cpuRequest));
    expect(gibibytes(hard['requests.memory'])).toBeGreaterThanOrEqual(pods * gibibytes(size.memoryRequest));
    // No setting of the component changes that size without this test seeing it.
    expect(Object.keys(dispatcherSettings).filter((key) => /^RUN_(CPU|MEMORY)_/.test(key))).toEqual([]);
  });

  test('the dispatcher may make and remove runs there, and nothing more', () => {
    const role = byKind(runsDocs, 'Role', 'oscar-dispatcher');
    const rights = role.rules.flatMap(r => r.resources.map(res => `${res}:${[...r.verbs].sort().join(',')}`)).sort();
    // Secrets removed by label, never listed nor read (#1438). Pods listed
    // and watched (#1727): read, never written; the Jobs are not watched.
    expect(rights).toEqual(['jobs:create,delete,get,list', 'pods/log:get', 'pods:get,list,watch', 'secrets:create,delete,deletecollection,patch']);
    // What it watches is what it asks: the pods it made, by its own label.
    expect(read('../../Oscar_Server/src/run-dispatcher/podWatch.js')).toContain('this.kube.watchPods(J.MANAGED_SELECTOR, version, this.seconds)');
    const binding = byKind(runsDocs, 'RoleBinding', 'oscar-dispatcher');
    expect(binding.roleRef).toMatchObject({ kind: 'Role', name: 'oscar-dispatcher' });
    expect(binding.subjects).toEqual([{ kind: 'ServiceAccount', name: 'oscar-dispatcher', namespace: 'oscar' }]);
    expect(runsDocs.some(d => d.kind === 'ClusterRole' || d.kind === 'ClusterRoleBinding')).toBe(false);
  });

  test('a run pod reaches DNS, OSCAR\'s internal port and public addresses only; nothing reaches it', () => {
    const np = byKind(runsDocs, 'NetworkPolicy', 'oscar-run');
    expect(np.spec.podSelector.matchLabels).toEqual({ 'app.kubernetes.io/name': 'oscar-run' });
    expect(np.spec.policyTypes).toEqual(['Ingress', 'Egress']);
    expect(np.spec.ingress).toBeUndefined();
    expect(np.spec.egress).toHaveLength(3);
    const [dns, internal, publicNet] = np.spec.egress;
    expect(dns.ports.map(p => p.port).sort((a, b) => a - b)).toEqual([53, 53, 5353, 5353]);
    expect(internal.ports).toEqual([{ protocol: 'TCP', port: Number(serverSettings.INTERNAL_PORT) }]);
    expect(internal.to[0].namespaceSelector.matchLabels).toEqual({ 'kubernetes.io/metadata.name': 'oscar' });
    const v4 = publicNet.to.find(t => t.ipBlock.cidr === '0.0.0.0/0').ipBlock.except;
    expect(v4).toEqual(expect.arrayContaining(['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '169.254.0.0/16', '127.0.0.0/8', '100.64.0.0/10']));
    expect(publicNet.ports).toBeUndefined();
  });

  test('the component sets pod mode and the internal port, and takes the runner out of OSCAR\'s pod', () => {
    expect(component.kind).toBe('Component');
    expect(serverSettings).toMatchObject({ RUN_ISOLATION: 'pod', INTERNAL_PORT: '3003', RUN_AGENT_HOST: 'oscar-dispatcher', RUN_AGENT_PORT: '3002' });
    expect(serverSettings.RUN_SERVER_URL).toBe(dispatcherSettings.RUN_RESULTS_URL);
    expect(serverSettings.RUN_SERVER_URL).toBe(`http://oscar-internal.oscar.svc.cluster.local:${serverSettings.INTERNAL_PORT}`);
    const patch = load('components/pod-runs/server-pod-mode.yaml').spec.template.spec;
    expect(patch.containers).toEqual(expect.arrayContaining([{ name: 'runner', $patch: 'delete' }]));
    expect(patch.containers.find(c => c.name === 'oscar').ports).toEqual([{ name: 'internal', containerPort: 3003 }]);
    const svc = byKind(compDocs, 'Service', 'oscar-internal');
    expect(svc.spec.ports).toEqual([{ name: 'internal', port: 3003, targetPort: 'internal' }]);
    expect(svc.spec.selector).toEqual({ 'app.kubernetes.io/name': 'oscar' });
  });

  test('the run pods reach the server\'s internal port while it is slow to answer its probes', () => {
    // A failed readiness probe takes the server out of a Service: under a
    // large batch the run pods' calls were refused, and their results lost.
    expect(byKind(compDocs, 'Service', 'oscar-internal').spec.publishNotReadyAddresses).toBe(true);
    // The public Service keeps following readiness.
    expect(load('base/service.yaml').spec.publishNotReadyAddresses).toBeUndefined();
  });

  test('the dispatcher holds none of the server\'s settings, secrets or data', () => {
    expect(dPod.serviceAccountName).toBe('oscar-dispatcher');
    expect(byKind(compDocs, 'ServiceAccount', 'oscar-dispatcher').automountServiceAccountToken).toBe(true);
    expect(dContainer.command).toEqual(['node', 'src/run-dispatcher/dispatcher.js']);
    expect(dContainer.image).toBe(container.image);
    expect(dContainer.envFrom).toEqual([{ configMapRef: { name: 'oscar-dispatcher-settings' } }]);
    expect(dContainer.env).toEqual([{ name: 'RUN_AGENT_TOKEN', valueFrom: { secretKeyRef: { name: 'oscar-runner', key: 'RUN_AGENT_TOKEN' } } }]);
    expect(JSON.stringify(dispatcher)).not.toMatch(/oscar-secrets|oscar-data|\/app\/data/);
    expect(dContainer.securityContext).toMatchObject({ allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: ['ALL'] } });
    // #1441: the server's and the runner's roots are read-only too, and what
    // they write has a volume.
    const server = loadAll('base/deployment.yaml').find((d) => d.kind === 'Deployment').spec.template.spec;
    for (const c of server.containers) {
      expect([c.name, c.securityContext.readOnlyRootFilesystem]).toEqual([c.name, true]);
      expect([c.name, c.volumeMounts.some((m) => m.mountPath === '/tmp')]).toEqual([c.name, true]);
      expect([c.name, c.volumeMounts.some((m) => m.mountPath === '/app/run-workspaces')]).toEqual([c.name, true]);
    }
    expect(server.containers.find((c) => c.name === 'oscar').volumeMounts.some((m) => m.mountPath === '/app/data')).toBe(true);
    expect(dPod.securityContext).toEqual({ runAsNonRoot: true, seccompProfile: { type: 'RuntimeDefault' } });
  });

  // #1727: a run pod resolves names with ndots:2, so a name with two dots or
  // more is asked as it is first. An address inside the cluster is therefore
  // the Service's full name; its three-part form would go to the resolvers
  // outside the cluster before the cluster's own.
  describe('the names a run pod asks (#1727)', () => {
    const J = require('../../src/run-dispatcher/jobSpec');
    const D = require('../../src/run-dispatcher/dispatcher');
    const hostOf = (address) => new URL(address).hostname;
    const everyFile = (dir, keep) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) return everyFile(full, keep);
      return keep.test(e.name) ? [full] : [];
    });

    test('a run pod and a kept pod ask a name with two dots as it is, with the cluster\'s resolver and search domains', () => {
      expect(J.DNS_NDOTS).toBe(2);
      const settings = D.settingsOf(dispatcherSettings);
      for (const job of [J.runJob({ runId: 'r', deadlineSeconds: 600 }, settings), J.keptPodJob({ podId: 'p', deadlineSeconds: 600 }, settings)]) {
        const pod = job.spec.template.spec;
        expect(pod.dnsConfig).toEqual({ options: [{ name: 'ndots', value: '2' }] });
        // Not named: ClusterFirst, the cluster's own.
        expect(pod.dnsPolicy).toBeUndefined();
      }
      // The policy still lets a run pod ask the cluster's DNS.
      const dns = byKind(runsDocs, 'NetworkPolicy', 'oscar-run').spec.egress[0];
      expect(dns.to).toEqual([{ namespaceSelector: {} }]);
      expect(dns.ports).toEqual(expect.arrayContaining([{ protocol: 'UDP', port: 53 }, { protocol: 'TCP', port: 53 }]));
    });

    test('which names go outside first: a Service\'s three-part name, and no other form', () => {
      for (const host of ['oscar-internal.oscar.svc', 'OSCAR-internal.Oscar.SVC', 'oscar-internal.oscar.svc.']) expect([host, J.asksOutsideFirst(host)]).toEqual([host, true]);
      for (const host of ['oscar-internal.oscar.svc.cluster.local', 'oscar-internal.oscar', 'oscar-internal', 'x.svc', 'api.provider.example',
        'svc.example.com', '10.0.0.7', '', undefined]) {
        expect([host, J.asksOutsideFirst(host)]).toEqual([host, false]);
      }
    });

    test('the two addresses the component gives are the internal Service\'s full name, in OSCAR\'s namespace', () => {
      const service = byKind(compDocs, 'Service', 'oscar-internal');
      const namespace = byKind(runsDocs, 'NetworkPolicy', 'oscar-run').spec.egress[1].to[0].namespaceSelector.matchLabels['kubernetes.io/metadata.name'];
      const full = `${service.metadata.name}.${namespace}.svc.cluster.local`;
      for (const address of [serverSettings.RUN_SERVER_URL, dispatcherSettings.RUN_RESULTS_URL]) {
        expect(hostOf(address)).toBe(full);
        expect(J.asksOutsideFirst(hostOf(address))).toBe(false);
        expect(hostOf(address).split('.').length - 1).toBeGreaterThanOrEqual(J.DNS_NDOTS);
      }
      expect(D.startupNotes(D.settingsOf(dispatcherSettings))).toEqual([]);
    });

    test('no deployment file, script or guide gives a three-part Service name as an address', () => {
      const files = [
        ...everyFile(K8S, /\.(ya?ml|sh|js|md|json|conf)$/),
        ...everyFile(path.join(REPO, 'Documentation/Server_Operations'), /\.md$/),
        path.join(REPO, '.github/workflows/ci-kubernetes.yml'),
      ];
      expect(files.length).toBeGreaterThan(60);
      const found = [];
      for (const file of files) {
        const text = fs.readFileSync(file, 'utf8');
        for (const m of text.matchAll(/\b[a-z0-9-]+\.[a-z0-9-]+\.svc(?![.a-z0-9-])/gi)) {
          // The guide names the form to say it is not to be written.
          const line = text.slice(text.lastIndexOf('\n', m.index) + 1, text.indexOf('\n', m.index));
          if (!/[Nn]ever the three-part form/.test(line)) found.push(`${path.relative(REPO, file)}: ${m[0]}`);
        }
      }
      expect(found).toEqual([]);
      // What the search is worth: the form the component had before.
      expect('RUN_SERVER_URL=http://oscar-internal.oscar.svc:3003'.match(/\b[a-z0-9-]+\.[a-z0-9-]+\.svc(?![.a-z0-9-])/gi)).toEqual(['oscar-internal.oscar.svc']);
      expect('http://oscar-internal.oscar.svc.cluster.local:3003'.match(/\b[a-z0-9-]+\.[a-z0-9-]+\.svc(?![.a-z0-9-])/gi)).toBeNull();
    });

    test('no overlay sets either address itself: they are the component\'s', () => {
      const kustomizations = everyFile(K8S, /^kustomization\.yaml$/).filter((f) => !f.includes(`${path.sep}components${path.sep}`));
      expect(kustomizations.length).toBeGreaterThan(6);
      for (const file of kustomizations) {
        expect([path.relative(K8S, file), /RUN_(SERVER|RESULTS)_URL\s*[=:]/.test(fs.readFileSync(file, 'utf8').replace(/^\s*#.*$/gm, ''))]).toEqual([path.relative(K8S, file), false]);
      }
    });

    test('the CI reaches the simulator by an address, which asks no name', () => {
      const workflow = fs.readFileSync(path.join(REPO, '.github/workflows/ci-kubernetes.yml'), 'utf8');
      const bases = [...workflow.matchAll(/SIM_BASE="?(http:\/\/[^\s"]+)"?/g)].map((m) => m[1]);
      expect(bases.length).toBeGreaterThanOrEqual(3);
      for (const base of bases) expect(base).toMatch(/^http:\/\/\$(node_ip|gateway|NODE_IP):3002$/);
    });

    test('the guide says which forms are answered by the cluster first', () => {
      const guide = fs.readFileSync(path.join(REPO, 'Documentation/Server_Operations/OSCAR - Kubernetes and OpenShift Deployment Guide.md'), 'utf8');
      const start = guide.indexOf('## 10a.');
      const section = guide.slice(start, guide.indexOf('\n## ', start + 1)).replace(/\s+/g, ' ');
      expect(section).toContain('`ndots:2`');
      expect(section).toContain('`oscar-internal.<namespace>.svc.cluster.local`');
      expect(section).toContain('Never the three-part form');
      expect(section).toContain('the dispatcher writes a warning at its start');
    });
  });

  test('the dispatcher\'s settings are the ones it reads, and it starts with them', () => {
    const D = require('../../src/run-dispatcher/dispatcher');
    const source = fs.readFileSync(path.join(REPO, 'Oscar_Server/src/run-dispatcher/dispatcher.js'), 'utf8');
    const readByIt = new Set([...source.matchAll(/env\.(RUN_[A-Z_]+)/g)].map(m => m[1]));
    for (const key of Object.keys(dispatcherSettings).filter(k => k.startsWith('RUN_'))) expect([key, readByIt.has(key)]).toEqual([key, true]);
    expect(D.startupProblem({ ...dispatcherSettings, RUN_AGENT_TOKEN: 'k'.repeat(40) }, undefined, () => false)).toBeNull();
    expect(D.settingsOf(dispatcherSettings).serviceAccount).toBe('oscar-run');
    expect(D.settingsOf(dispatcherSettings).apiWaitMs).toBe(120000);      // #1272: the documented default, written out
  });

  test('the internal port is reached by run pods only, the dispatcher by OSCAR\'s pod only', () => {
    const server = byKind(compDocs, 'NetworkPolicy', 'oscar-server');
    expect(server.spec.podSelector.matchLabels).toEqual({ 'app.kubernetes.io/name': 'oscar' });
    const open = server.spec.ingress.find(r => !r.from);
    expect(open.ports).toEqual([{ protocol: 'TCP', port: 3001 }]);
    const internal = server.spec.ingress.find(r => r.from);
    expect(internal.ports).toEqual([{ protocol: 'TCP', port: 3003 }]);
    expect(internal.from).toEqual([{
      namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': 'oscar-runs' } },
      podSelector: { matchLabels: { 'app.kubernetes.io/name': 'oscar-run' } },
    }]);
    const disp = byKind(compDocs, 'NetworkPolicy', 'oscar-dispatcher');
    expect(disp.spec.ingress).toEqual([{ from: [{ podSelector: { matchLabels: { 'app.kubernetes.io/name': 'oscar' } } }], ports: [{ protocol: 'TCP', port: 3002 }] }]);
  });

  test('the run pods\' labels and service account are the ones the dispatcher gives them', () => {
    const J = require('../../src/run-dispatcher/jobSpec');
    expect(J.LABELS['app.kubernetes.io/name']).toBe('oscar-run');
    expect(dispatcherSettings.RUN_SERVICE_ACCOUNT).toBe(byKind(runsDocs, 'ServiceAccount', 'oscar-run').metadata.name);
    expect(dispatcherSettings.RUN_NAMESPACE).toBe('oscar-runs');
  });

  test('the kind CI deploys pod mode with the run image it builds, and checks it', () => {
    const workflow = fs.readFileSync(path.join(REPO, '.github/workflows/ci-kubernetes.yml'), 'utf8');
    const ci = load('ci/pod-mode/kustomization.yaml');
    expect(ci.components).toEqual(['../../components/pod-runs']);
    expect(runImagePatchOf(ci)).toBe('local/oscar-run:ci');
    expect(workflow).toContain('kind load docker-image local/oscar-run:ci --name oscar');
    expect(workflow).toContain('kubectl apply -k OSCAR_Deploy/kubernetes/ci/pod-runs');
    expect(workflow).toContain('kubectl -n oscar apply -k OSCAR_Deploy/kubernetes/ci/pod-mode');
    expect(workflow).toContain('OSCAR_Deploy/kubernetes/ci/probe-run-network.sh');
    expect(load('ci/pod-runs/kustomization.yaml').resources).toEqual(['../../runs']);
  });

  // kustomize (5.1 and later) runs a kustomization's own generators before its
  // components: a `behavior: merge` into a ConfigMap a component makes fails
  // ("does not exist; cannot merge"), and one setting a key a component also
  // merges is overwritten by the component. The kind CI met the first.
  function mergeProblems(k, dir) {
    const theirs = (k.components || []).flatMap(c => load(path.posix.join(dir, c, 'kustomization.yaml')).configMapGenerator || []);
    const problems = [];
    for (const g of (k.configMapGenerator || []).filter(x => x.behavior === 'merge')) {
      const same = theirs.filter(c => c.name === g.name);
      if (same.some(c => !c.behavior || c.behavior === 'create')) {
        problems.push(`${g.name}: made by a component`);
        continue;
      }
      const keys = new Set(same.flatMap(c => Object.keys(envOf((c.literals || []).join('\n')))));
      for (const key of Object.keys(envOf((g.literals || []).join('\n')))) if (keys.has(key)) problems.push(`${g.name}: ${key} is a component's`);
    }
    return problems;
  }

  test('an overlay sets what a component makes with a patch, never a merge', () => {
    const found = [];
    const walk = (dir) => {
      for (const e of fs.readdirSync(path.join(K8S, dir), { withFileTypes: true })) {
        const rel = path.posix.join(dir, e.name);
        if (e.isDirectory()) walk(rel);
        else if (e.name === 'kustomization.yaml') found.push(rel);
      }
    };
    walk('.');
    const users = found.map(rel => ({ rel, k: load(rel) })).filter(({ k }) => k.kind !== 'Component' && k.components);
    expect(users.map(u => u.rel)).toContain('ci/pod-mode/kustomization.yaml');
    for (const { rel, k } of users) expect([rel, mergeProblems(k, path.posix.dirname(rel))]).toEqual([rel, []]);
    // The mutation this guards against.
    const merged = { ...load('ci/pod-mode/kustomization.yaml') };
    merged.configMapGenerator = [...merged.configMapGenerator,
      { name: 'oscar-dispatcher-settings', behavior: 'merge', literals: ['RUN_IMAGE=x'] },
      { name: 'oscar-settings', behavior: 'merge', literals: ['RUN_SERVER_URL=http://x:3003'] }];
    expect(mergeProblems(merged, 'ci/pod-mode')).toEqual(['oscar-dispatcher-settings: made by a component', 'oscar-settings: RUN_SERVER_URL is a component\'s']);
  });

  test('the guide\'s overlay for pod mode names the run image with a patch', () => {
    const guide = fs.readFileSync(path.join(REPO, 'Documentation/Server_Operations/OSCAR - Kubernetes and OpenShift Deployment Guide.md'), 'utf8');
    const start = guide.indexOf('## 10a.');
    const section = guide.slice(start, guide.indexOf('\n## ', start + 1));
    const blocks = [...section.matchAll(/```yaml\n([\s\S]*?)```/g)].map(m => yaml.load(m[1].replace(/^ {3}/gm, '')));
    const overlay = blocks.find(b => b?.components);
    expect(overlay.components).toEqual(['../../components/pod-runs']);
    expect(mergeProblems(overlay, 'overlays/kubernetes')).toEqual([]);
    expect(runImagePatchOf(overlay)).toMatch(/\/oscar-run:/);
  });
});

// RUN_IMAGE as an overlay's strategic-merge patch of oscar-dispatcher-settings sets it.
function runImagePatchOf(k) {
  const patches = (k.patches || []).filter(p => p.patch).map(p => yaml.load(p.patch));
  return patches.find(p => p?.kind === 'ConfigMap' && p.metadata?.name === 'oscar-dispatcher-settings')?.data?.RUN_IMAGE;
}

// ── The images each release publishes, and moving the data ──────────────────
const GUIDE = fs.readFileSync(path.join(REPO, 'Documentation/Server_Operations/OSCAR - Kubernetes and OpenShift Deployment Guide.md'), 'utf8');
const guideSection = (heading) => {
  const start = GUIDE.indexOf(`## ${heading}`);
  return GUIDE.slice(start, GUIDE.indexOf('\n## ', start + 1));
};

describe('the cluster images of each release (publish-cluster-images.yml)', () => {
  const text = fs.readFileSync(path.join(REPO, '.github/workflows/publish-cluster-images.yml'), 'utf8');
  const wf = yaml.load(text);

  test('it runs on a release tag, or by hand for an earlier one, with GITHUB_TOKEN only', () => {
    expect(wf.on.push.tags).toEqual(['release-*']);
    expect(Object.keys(wf.on.workflow_dispatch.inputs)).toEqual(['release_tag']);
    expect(wf.jobs.publish.permissions).toEqual({ contents: 'read', packages: 'write' });
    expect(wf.jobs.publish.environment).toBeUndefined();
    expect([...text.matchAll(/secrets\.(\w+)/g)].map(m => m[1])).toEqual(['GITHUB_TOKEN']);
  });

  test('it takes the release tags promote-release.yml takes, on main only', () => {
    const promote = fs.readFileSync(path.join(REPO, '.github/workflows/promote-release.yml'), 'utf8');
    const pattern = (t) => /grep -Eq '([^']+)'/.exec(t)[1];
    expect(pattern(text)).toBe(pattern(promote));
    expect(text).toContain('git merge-base --is-ancestor "refs/tags/$TAG" origin/main');
  });

  test('it builds with build-images.sh and pushes the bundle and the run image, never the server image', () => {
    expect(text).toContain('OSCAR_Deploy/kubernetes/build-images.sh "$PREFIX" "$TAG"');
    // Each through push_image, which sends an image again when docker push fails (#1662, cluster-images-push.test.js).
    expect([...text.matchAll(/^ +push_image "\$PREFIX\/([a-z-]+):\$TAG"$/gm)].map(m => m[1])).toEqual(['oscar', 'oscar-run']);
    const build = read('build-images.sh');
    expect(build).toContain('-t "$prefix/oscar:$tag"');
    expect(build).toContain('-t "$prefix/oscar-run:$tag"');
  });

  test('the overlays and the guide name what it publishes, for a release compatibility.json lists', () => {
    const compat = JSON.parse(fs.readFileSync(path.join(REPO, 'compatibility.json'), 'utf8'));
    const releases = new Set(compat.releases.map(r => `release-${r.release}`));
    const tags = new Set();
    for (const rel of ['overlays/kubernetes/kustomization.yaml', 'overlays/openshift/kustomization.yaml']) {
      const img = load(rel).images[0];
      expect(img.newName).toBe('ghcr.io/top-phe/oscar');
      expect(releases.has(img.newTag)).toBe(true);
      tags.add(img.newTag);
    }
    expect(tags.size).toBe(1);
    const blocks = [...guideSection('10a.').matchAll(/```yaml\n([\s\S]*?)```/g)].map(m => yaml.load(m[1].replace(/^ {3}/gm, '')));
    expect(runImagePatchOf(blocks.find(b => b?.components))).toBe(`ghcr.io/top-phe/oscar-run:${[...tags][0]}`);
  });
});

describe('moving the data (oscar-data.sh)', () => {
  const script = read('oscar-data.sh');
  const setting = (name) => new RegExp(String.raw`^${name}=(\S+)`, 'm').exec(script)[1];

  test('it moves what a VPS backup holds in data/', () => {
    const backup = fs.readFileSync(path.join(REPO, 'OSCAR_Deploy/scripts/oscar-backup.sh'), 'utf8');
    const items = /^ITEMS=\(([^)]*)\)/m.exec(script)[1].split(/\s+/).filter(Boolean);
    expect(items).toEqual(['oscar.db', 'oscar.db-wal', 'datafiles', 'artifacts']);
    expect(backup).toContain('$STAGE/data/oscar.db');
    // The backup reads the two folders in place and puts them under data/.
    expect(backup).toMatch(/^for d in datafiles artifacts; do$/m);
    expect(backup).toContain(String.raw`--transform 's,^\(datafiles\|artifacts\)\(/\|$\),data/\1\2,S'`);
  });

  test('it copies into the volume where OSCAR\'s Deployment mounts it, in a pod like OSCAR\'s', () => {
    expect(setting('DEPLOYMENT')).toBe(deployment.metadata.name);
    expect(container.name).toBe('oscar');
    expect(script).toContain('select(.name == "oscar")');
    const mount = container.volumeMounts.find(m => m.mountPath === setting('DATA'));
    expect(pod.volumes.find(v => v.name === mount.name).persistentVolumeClaim.claimName).toBe('oscar-data');
    expect(script).toContain(`select(.name == "${mount.name}")`);
    // OSCAR's security, user and groups, so that the files are the server's.
    for (const key of ['securityContext: ($p.securityContext', 'securityContext: ($c.securityContext', 'image: $c.image']) expect(script).toContain(key);
  });

  test('its pod is not one OSCAR\'s Service or Deployment selects', () => {
    const helper = setting('HELPER');
    expect(Object.values(load('base/service.yaml').spec.selector)).not.toContain(helper);
    expect(Object.values(deployment.spec.selector.matchLabels)).not.toContain(helper);
    expect(script).toContain('"app.kubernetes.io/name": $name');
  });

  test('CI saves, refuses to load over users, loads, then reads the data back through the API', () => {
    const workflow = fs.readFileSync(path.join(REPO, '.github/workflows/ci-kubernetes.yml'), 'utf8');
    expect(workflow).toContain('NAMESPACE=oscar "$d" save "$RUNNER_TEMP/moved"');
    expect(workflow).toContain('if NAMESPACE=oscar "$d" load "$RUNNER_TEMP/moved"; then');
    expect(workflow).toContain('NAMESPACE=oscar-k8s "$d" load "$RUNNER_TEMP/moved"');
    expect(workflow).toContain('SMOKE_ACCOUNT_FILE="$RUNNER_TEMP/smoke-account.json"');
    expect(workflow).toContain('/v1/company/datafile');
    expect(read('ci/smoke.sh')).toContain('> "$SMOKE_ACCOUNT_FILE"');
  });

  // #1477: the database keeps the SHA-256 of a link's token. The smoke test,
  // which has no mailbox, gives the invitation a token of its own; it cannot
  // read one from the table.
  test('the smoke test does not read a link\'s token from the database', () => {
    const smoke = read('ci/smoke.sh');
    expect(smoke).not.toMatch(/SELECT[^\n]*\btoken\b[^\n]*FROM password_reset_tokens/i);
    expect(smoke).toContain('createHash("sha256").update(process.argv[2], "utf8").digest("hex")');
    expect(smoke).toContain('UPDATE password_reset_tokens SET token = ?');
  });

  test('the guide opens a backup and loads its data/ folder', () => {
    const move = guideSection('6a.');
    expect(move).toContain('gpg --decrypt');
    expect(move).toContain('OSCAR_Deploy/kubernetes/oscar-data.sh load oscar-move/data');
    expect(move).toMatch(/grep -E '\^\(ENCRYPTION_KEY\|JWT_SECRET\|SMTP_PASS\)='/);
  });
});

// ── k3s on one machine (guide: OSCAR - k3s on one VPS) ──────────────────────
// The overlay, k3s's settings and Traefik's, held to the VPS's nginx, to the
// published images and to what the CI installs. kind cannot run Traefik as
// k3s ships it: the CI's job "k3s on one machine" does, on a real k3s.
describe('k3s on one machine (overlays/k3s, k3s/)', () => {
  const overlay = load('overlays/k3s/kustomization.yaml');
  const ingress = load('overlays/k3s/ingress.yaml');
  const middleware = load('overlays/k3s/middleware.yaml');
  const traefik = load('k3s/traefik-config.yaml');
  const values = yaml.load(traefik.spec.valuesContent);
  const k3sConfig = load('k3s/config.yaml');
  const ci = load('ci/k3s/kustomization.yaml');
  const workflowText = fs.readFileSync(path.join(REPO, '.github/workflows/ci-kubernetes.yml'), 'utf8');
  const workflow = yaml.load(workflowText);
  const steps = workflow.jobs.k3s.steps.map(s => s.run || '').join('\n');
  const doc = fs.readFileSync(path.join(REPO, 'Documentation/Server_Operations/OSCAR - k3s on one VPS.md'), 'utf8');
  const nginxBody = Number(/client_max_body_size\s+(\d+)M;/.exec(nginx)[1]);
  const nginxTimeout = /proxy_read_timeout\s+(\d+)s;/.exec(nginx)[1];
  const annotations = ingress.metadata.annotations;

  // #1517: a rollout ends the second the new pod is ready, and Traefik takes
  // that pod a moment later. The guide's check, sent in between, answered
  // "no available server", HTTP 503, and an update that worked read as failed.
  test('after a wait for OSCAR\'s pod, the guide\'s health check asks again', () => {
    const lines = doc.split('\n');
    const checks = lines.map((l, i) => ({ l: l.trim(), i })).filter(({ l }) => /^curl .*"https:\/\/\$HOST\/health"$/.test(l));
    // Sections 6 and 6a, a new release, k3s on etcd, no leader election.
    expect(checks).toHaveLength(5);
    for (const { l, i } of checks) {
      expect(l).toBe('curl -sS --retry 5 --retry-delay 3 -w \'\\nHTTP %{http_code}\\n\' "https://$HOST/health"');
      // Each comes right after the wait for the pod: that is where the gap is.
      expect(lines.slice(i - 2, i).join('\n')).toContain('kubectl -n oscar rollout status deployment/oscar');
    }
    // What the line seen in between means, where it was met and in "When something does not work".
    expect(doc.split('`no available server`').length - 1).toBeGreaterThanOrEqual(5);
    expect(doc).toContain('| `/health` answers `no available server`, `HTTP 503` |');
  });

  test('one host for the Ingress, APP_URL and the redirect; Traefik, on https only', () => {
    const host = ingress.spec.rules[0].host;
    const lit = literalsOf(overlay);
    expect(lit.APP_URL).toBe(`https://${host}`);
    expect(lit.ALLOWED_REDIRECT_HOSTS).toBe(host);
    expect(ingress.spec.ingressClassName).toBe('traefik');
    expect(annotations['traefik.ingress.kubernetes.io/router.entrypoints']).toBe('websecure');
    expect(annotations['traefik.ingress.kubernetes.io/router.tls']).toBe('true');
    expect(ingress.spec.rules[0].http.paths).toEqual([
      { path: '/', pathType: 'Prefix', backend: { service: { name: 'oscar', port: { name: 'http' } } } },
    ]);
  });

  // OSCAR compresses nothing itself (its one thread serves every page and
  // every run): the proxy in front of it does, for the same types on the VPS
  // and on k3s. nginx always compresses text/html, so its list leaves it out.
  test('text answers are compressed at the proxy: nginx on the VPS, Traefik here, the same types', () => {
    const compression = load('overlays/k3s/compression.yaml');
    const nginxTypes = /^\s*gzip_types\s+([^;]+);/m.exec(nginx)[1].trim().split(/\s+/);
    expect(nginx).toMatch(/^\s*gzip\s+on;/m);
    expect(nginx).toMatch(/^\s*gzip_proxied\s+any;/m);
    expect(nginx).toMatch(/^\s*gzip_vary\s+on;/m);
    for (const type of ['application/json', 'text/javascript', 'application/javascript', 'text/css']) expect(nginxTypes).toContain(type);
    expect(nginxTypes).not.toContain('text/html');
    expect(compression.kind).toBe('Middleware');
    expect([...compression.spec.compress.includedContentTypes].sort()).toEqual(['text/html', ...nginxTypes].sort());
    expect(compression.spec.compress.minResponseBodyBytes).toBe(Number(/gzip_min_length\s+(\d+);/.exec(nginx)[1]));
    expect(annotations['traefik.ingress.kubernetes.io/router.middlewares']).toBe(
      `oscar-${middleware.metadata.name}@kubernetescrd,oscar-${compression.metadata.name}@kubernetescrd`);
    expect(overlay.resources).toContain('compression.yaml');
    // The k3s job asks a real Traefik for a compressed answer.
    expect(steps).toContain("-H 'Accept-Encoding: gzip'");
    expect(steps).toContain('test "$enc" = gzip');
    // And the server itself compresses nothing.
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO, 'Oscar_Server/package.json'), 'utf8'));
    expect(Object.keys(pkg.dependencies)).not.toContain('compression');
  });

  test('the limits of the VPS\'s nginx: 50 MB of body, 660 s for a slow upload', () => {
    expect(middleware.spec.buffering.maxRequestBodyBytes).toBe(nginxBody * 1024 * 1024);
    // A middleware of OSCAR's namespace is named <namespace>-<name> by Traefik.
    expect(annotations['traefik.ingress.kubernetes.io/router.middlewares'].split(',')).toContain(`oscar-${middleware.metadata.name}@kubernetescrd`);
    expect(overlay.resources).toEqual(expect.arrayContaining(['ingress.yaml', 'middleware.yaml']));
    expect(values.ports.websecure.transport.respondingTimeouts.readTimeout).toBe(`${nginxTimeout}s`);
  });

  test('Traefik keeps the client address, sends http to https and obtains certificates on 443', () => {
    expect(traefik.kind).toBe('HelmChartConfig');
    expect(traefik.metadata).toEqual({ name: 'traefik', namespace: 'kube-system' });
    expect(values.service.spec.externalTrafficPolicy).toBe('Local');
    expect(values.ports.web.http.redirections.entryPoint).toEqual({ to: 'websecure', scheme: 'https', permanent: true });
    const resolver = annotations['traefik.ingress.kubernetes.io/router.tls.certresolver'];
    const acme = values.certificatesResolvers[resolver].acme;
    // The chart turns these keys into arguments: an empty map would give none.
    expect(acme.tlsChallenge).toBe(true);
    expect(acme.email).toBe('CHANGE-ME@example.org');
    expect(values.persistence.enabled).toBe(true);
    expect(acme.storage.startsWith('/data/')).toBe(true);
  });

  test('pod mode, with the cluster image and the run image of one published release', () => {
    expect(overlay.components).toEqual(['../../components/pod-runs']);
    const image = overlay.images[0];
    expect(image).toEqual({ name: 'oscar-bundle', newName: 'ghcr.io/top-phe/oscar', newTag: expect.stringMatching(/^release-/) });
    expect(runImagePatchOf(overlay)).toBe(`ghcr.io/top-phe/oscar-run:${image.newTag}`);
    const compat = JSON.parse(fs.readFileSync(path.join(REPO, 'compatibility.json'), 'utf8'));
    expect(compat.releases.map(r => `release-${r.release}`)).toContain(image.newTag);
    expect(load('overlays/k3s/data-volume-group.yaml')).toEqual(load('overlays/kubernetes/data-volume-group.yaml'));
  });

  test('the server may take 3 GiB there, so its database stays in the kernel\'s cache (#1254)', () => {
    // At 1 GiB a 10 GB database stayed mostly on disk, and every apply -k (so
    // every release) undid a limit raised by hand.
    expect(overlay.patches).toEqual(expect.arrayContaining([{ path: 'server-memory.yaml' }]));
    const patch = load('overlays/k3s/server-memory.yaml');
    expect(patch.kind).toBe('Deployment');
    expect(patch.metadata).toEqual({ name: 'oscar' });
    // The memory limit, and the heap's ceiling that goes with it (#1719): the
    // request and the CPU stay the base's.
    expect(container.name).toBe('oscar');
    expect(patch.spec.template.spec.containers).toEqual([{
      name: container.name,
      env: [{ name: 'NODE_OPTIONS', value: '--max-old-space-size=1536' }],
      resources: { limits: { memory: '3Gi' } },
    }]);
    expect(container.resources.limits.memory).toBe('1Gi');
    const [patched] = patch.spec.template.spec.containers;
    expect(mebibytes(patched.resources.limits.memory) - heapOf(patched)).toBeGreaterThanOrEqual(ROOM_OUTSIDE_HEAP_MB);
    // Half of the limit, as in the base: the kernel's cache of the database
    // is counted in the container's memory.
    expect(heapOf(patched) * 2).toBe(mebibytes(patched.resources.limits.memory));
    expect(heapOf(container) * 2).toBe(mebibytes(container.resources.limits.memory));
    // Nothing in it that the guide's sed and grep of section 9 would meet.
    expect(read('overlays/k3s/server-memory.yaml')).not.toMatch(/release-|example\.org/);
    expect(doc).toContain('`server-memory.yaml`');
  });

  test('k3s keeps the kubeconfig root\'s, encrypts Secrets, keeps its state in etcd and elects no leader', () => {
    expect(k3sConfig).toEqual({
      'write-kubeconfig-mode': '0600',
      'secrets-encryption': true,
      'cluster-init': true,
      'kube-controller-manager-arg': ['leader-elect=false'],
      'kube-scheduler-arg': ['leader-elect=false'],
      'kube-cloud-controller-manager-arg': ['leader-elect=false'],
    });
  });

  // #1548: on etcd k3s elects leaders as for several servers. On the test
  // machine a disk that stalled for minutes made the cloud controller manager
  // lose its lease, k3s exited, and Traefik's container was left "Unknown"
  // (no web for three hours). One machine has no other candidate.
  test('one machine elects no leader: the three components off, k3s\'s own controllers on a long lease', () => {
    const dropIn = read('k3s/leader-election.conf');
    const lines = dropIn.split('\n').filter((l) => l.trim() && !l.startsWith('#'));
    expect(lines).toEqual([
      '[Service]',
      'Environment=CATTLE_ELECTION_LEASE_DURATION=10m',
      'Environment=CATTLE_ELECTION_RENEW_DEADLINE=9m',
    ]);
    // client-go asks the lease to outlast the renewal deadline.
    const minutes = (name) => Number(new RegExp(`${name}=(\\d+)m$`, 'm').exec(dropIn)[1]);
    expect(minutes('CATTLE_ELECTION_RENEW_DEADLINE')).toBeLessThan(minutes('CATTLE_ELECTION_LEASE_DURATION'));
    // Section 3 and the CI put the drop-in in place before k3s's install.
    const install = 'sudo install -D -m 0644 OSCAR_Deploy/kubernetes/k3s/leader-election.conf /etc/systemd/system/k3s.service.d/oscar-leader-election.conf';
    const k3sInstall = 'curl -sfL https://get.k3s.io';
    expect(doc.indexOf(install)).toBeGreaterThan(-1);
    expect(doc.indexOf(install)).toBeLessThan(doc.indexOf(k3sInstall));
    expect(steps.indexOf(install)).toBeGreaterThan(-1);
    expect(steps.indexOf(install)).toBeLessThan(steps.indexOf(k3sInstall));
    // Section 9 gives a machine installed before the same keys as config.yaml,
    // the same drop-in, and checks the leases as the CI does.
    const start = doc.indexOf('### No leader election on one machine');
    expect(start).toBeGreaterThan(-1);
    const section = doc.slice(start, doc.indexOf('### The rest', start));
    const printf = /printf '([^']+)' \| sudo tee -a \/etc\/rancher\/k3s\/config\.yaml/.exec(section)[1];
    const appended = yaml.load(printf.replaceAll(String.raw`\n`, '\n'));
    const electionKeys = Object.fromEntries(Object.entries(k3sConfig).filter(([k]) => k.endsWith('-arg')));
    expect(Object.keys(electionKeys)).toHaveLength(3);
    expect(appended).toEqual(electionKeys);
    expect(section).toContain(install);
    expect(section).toContain('sudo systemctl daemon-reload');
    expect(section).toContain('if [ "$GOING" != "0" ]');
    const leases = ['kube-controller-manager', 'kube-scheduler', 'k3s-cloud-controller-manager'];
    expect(section).toContain(`delete lease ${leases.join(' ')} --ignore-not-found`);
    for (const lease of leases) expect(steps).toContain(lease);
    // The CI reads k3s's own lease at the drop-in's duration, in seconds.
    const seconds = minutes('CATTLE_ELECTION_LEASE_DURATION') * 60;
    expect(steps).toContain(`test "$(kubectl -n kube-system get lease k3s -o jsonpath='{.spec.leaseDurationSeconds}')" = ${seconds}`);
    expect(section).toContain(`\`${seconds}\` seconds`);
    // What the symptoms look like, in "When something does not work".
    expect(doc).toContain('| k3s restarted by itself (`systemctl show k3s -p NRestarts` above 0)');
    expect(doc).toContain('*Container is in "unknown" state, try killing it before restart*');
    expect(doc).toContain(String.raw`sudo kubectl -n kube-system delete $(sudo kubectl -n kube-system get pods -o name \| grep '^pod/traefik-')`);
  });

  // #1271: under a batch, kine over SQLite stopped k3s. The guide converts a
  // machine installed before; the CI starts k3s on SQLite and converts it the
  // same way, with the same line, then checks it is on etcd.
  test('the guide and the CI convert a machine on SQLite to etcd the same way', () => {
    const convert = "grep -q '^cluster-init:' /etc/rancher/k3s/config.yaml || echo 'cluster-init: true' | sudo tee -a /etc/rancher/k3s/config.yaml";
    expect(doc).toContain(convert);
    expect(steps).toContain(convert);
    expect(steps).toContain("sudo sed -i '/^cluster-init:/d' /etc/rancher/k3s/config.yaml");
    expect(steps.indexOf("sudo sed -i '/^cluster-init:/d'")).toBeLessThan(steps.indexOf(convert));
    // k3s adds the node's etcd role a little after its start: the first CI
    // run read it too early and failed (#1332). The snapshot list, which
    // answers on etcd only, is the check.
    for (const check of ['state.db.migrated', 'db/etcd/member', 'sudo k3s etcd-snapshot ls', 'made-on-sqlite']) {
      expect(steps).toContain(check);
    }
    expect(steps).not.toContain('node-role');
    expect(doc).toContain('### k3s on etcd');
    expect(doc).toContain('sudo k3s etcd-snapshot ls');
    // What the test machine showed after its conversion (#1332).
    expect(doc).toContain('`control-plane,etcd`');
    expect(doc).not.toContain('stays `control-plane`');
    expect(doc).toContain('Unknown flag');
  });

  test('the guide and the CI install the same k3s, with the same files, in the same places', () => {
    const version = workflow.env.K3S_VERSION;
    expect(version).toMatch(/^v\d+\.\d+\.\d+\+k3s\d+$/);
    expect(doc).toContain(`curl -sfL https://get.k3s.io | INSTALL_K3S_VERSION=${version} sh -`);
    expect(steps).toContain('curl -sfL https://get.k3s.io | INSTALL_K3S_VERSION="$K3S_VERSION" sh -');
    for (const copy of [
      'OSCAR_Deploy/kubernetes/k3s/sysctl-oscar.conf /etc/sysctl.d/90-oscar-k3s.conf',
      'OSCAR_Deploy/kubernetes/k3s/config.yaml /etc/rancher/k3s/config.yaml',
      'OSCAR_Deploy/kubernetes/k3s/traefik-config.yaml /var/lib/rancher/k3s/server/manifests/traefik-config.yaml',
    ]) {
      expect(doc).toContain(`sudo cp ${copy}`);
      expect(steps).toContain(`sudo cp ${copy}`);
    }
    // The drop-ins of k3s's service (#1438, #1548).
    for (const dropIn of ['cert-permissions', 'leader-election']) {
      const line = `sudo install -D -m 0644 OSCAR_Deploy/kubernetes/k3s/${dropIn}.conf /etc/systemd/system/k3s.service.d/oscar-${dropIn}.conf`;
      expect(doc).toContain(line);
      expect(steps).toContain(line);
    }
    // #1336: the kernel settings come before k3s, and say what they set.
    const sysctlConf = fs.readFileSync(path.join(REPO, 'OSCAR_Deploy/kubernetes/k3s/sysctl-oscar.conf'), 'utf8');
    const settings = sysctlConf.split('\n').filter((l) => l.trim() && !l.startsWith('#'));
    expect(settings).toEqual(['fs.inotify.max_user_instances = 8192']);
    expect(doc.indexOf('sudo cp OSCAR_Deploy/kubernetes/k3s/sysctl-oscar.conf')).toBeLessThan(doc.indexOf('curl -sfL https://get.k3s.io'));
    expect(steps.indexOf('sysctl-oscar.conf')).toBeLessThan(steps.indexOf('curl -sfL https://get.k3s.io'));
    expect(steps).toContain('test "$(sysctl -n fs.inotify.max_user_instances)" = 8192');
    // GitHub's runner sets the key in /etc/sysctl.conf, read last (#1340): the
    // CI removes that line first, and the guide says what to do when it is there.
    const removeLine = "sudo sed -i '/^[[:space:]]*fs\\.inotify\\.max_user_instances/d' /etc/sysctl.conf";
    expect(steps).toContain(removeLine);
    expect(steps.indexOf(removeLine)).toBeLessThan(steps.indexOf('sudo sysctl --system'));
    expect(doc).toContain(removeLine.replace('sudo sed', '`sudo sed').replace('/etc/sysctl.conf', '/etc/sysctl.conf`'));
    expect(doc).toContain('### The node\'s inotify limit (a machine installed before #1336)');
    // The guide's e-mail is a value of the reader's, set first in the block (#1171).
    expect(doc).toMatch(/^LE_EMAIL=\S+ +# ← yours/m);
    expect(doc).toContain('sed -i "s/CHANGE-ME@example.org/$LE_EMAIL/"');
    // #1502: the guide applies the runs' namespace with the machine's own
    // address closed to the run pods. The CI applies the namespace alone
    // first, to show what the script changes (ci/node-addresses.sh).
    expect(doc).toContain('sudo OSCAR_Deploy/kubernetes/apply-runs.sh');
    expect(steps).toContain('kubectl apply -k OSCAR_Deploy/kubernetes/runs');
    expect(steps).toContain('OSCAR_Deploy/kubernetes/ci/node-addresses.sh');
    expect(doc).toContain('cp -r OSCAR_Deploy/kubernetes/overlays/k3s OSCAR_Deploy/kubernetes/overlays/site');
    expect(fs.readFileSync(path.join(REPO, '.gitignore'), 'utf8')).toContain('OSCAR_Deploy/kubernetes/overlays/site/');
  });

  test('moving to a release applies its runs\' namespace again, before OSCAR\'s pods', () => {
    // The dispatcher's rights are there and move with a release (2026.629:
    // deletecollection on Secrets, no list).
    const between = (text, from, to) => {
      const start = text.indexOf(from);
      expect(start).toBeGreaterThan(-1);
      return text.slice(start, text.indexOf(to, start));
    };
    const runs = 'kubectl apply -k OSCAR_Deploy/kubernetes/runs';
    // On k3s the script applies it, with the machine's own address (#1502).
    const script = 'sudo OSCAR_Deploy/kubernetes/apply-runs.sh\n';
    const checkout = 'git checkout "$RELEASE"';
    const update = between(doc, '### A new OSCAR release', '### Kept run pods');
    expect(update.indexOf(checkout)).toBeGreaterThan(-1);
    expect(update.indexOf(script)).toBeGreaterThan(update.indexOf(checkout));
    expect(update.indexOf(script)).toBeLessThan(update.indexOf('apply -k OSCAR_Deploy/kubernetes/overlays/site'));
    const restore = between(doc, '## 6a.', '## 7.');
    expect(restore.indexOf(checkout)).toBeGreaterThan(-1);
    expect(restore.indexOf(script)).toBeGreaterThan(restore.indexOf(checkout));
    expect(between(GUIDE, '## 10. Updating', '## 10a.')).toContain(runs);
    const role = yaml.loadAll(fs.readFileSync(path.join(REPO, 'OSCAR_Deploy/kubernetes/runs/dispatcher-role.yaml'), 'utf8'))
      .find((d) => d?.kind === 'Role');
    expect(role.rules.find((r) => r.resources.includes('secrets')).verbs).toContain('deletecollection');
  });

  test('the CI deploys the overlay as it is, but for its images and Let\'s Encrypt', () => {
    expect(ci.resources).toEqual(['../../overlays/k3s']);
    expect(ci.images).toEqual([{ name: 'ghcr.io/top-phe/oscar', newName: 'local/oscar', newTag: 'ci' }]);
    expect(runImagePatchOf(ci)).toBe('local/oscar-run:ci');
    const ingressPatch = ci.patches.find(p => p.target?.kind === 'Ingress');
    expect(yaml.load(ingressPatch.patch)).toEqual([
      { op: 'remove', path: '/metadata/annotations/traefik.ingress.kubernetes.io~1router.tls.certresolver' },
    ]);
    expect(workflowText).toContain('kubectl -n oscar apply -k OSCAR_Deploy/kubernetes/ci/k3s');
    // What Traefik does, checked on the real k3s.
    for (const check of ["jsonpath='{.spec.externalTrafficPolicy}')\" = Local", 'test "$code" = 413', 'FROM auth_events',
      'k3s secrets-encrypt status', 'probe-run-network.sh']) expect(steps).toContain(check);
  });
});
