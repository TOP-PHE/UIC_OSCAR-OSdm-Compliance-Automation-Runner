// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * deploy-by-digest.test.js — production runs the image digest the
 * promotion built:
 *  - docker-compose.yml names the server image by OSCAR_IMAGE_DIGEST only,
 *    every other image by a digest too, and has no auto-update agent;
 *  - promote-release.yml sends the digest its build gave to the VPS's
 *    forced command, and reads back the line the script writes on success;
 *  - refresh-collection.sh itself, run on a real git checkout with a stub
 *    docker (Linux; skipped on Windows like backup-status.test.js): what it
 *    accepts from the caller, what it refuses before anything moves, the
 *    .env line, the compose call made from the running server's own files,
 *    the health wait, and the images of earlier releases it then removes
 *    (#1652).
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const yaml = require('js-yaml');

const REPO_ROOT = path.join(__dirname, '..', '..', '..');
const SCRIPT = path.join(REPO_ROOT, 'OSCAR_Deploy', 'scripts', 'refresh-collection.sh');
const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');

const INSTALLED = '/usr/local/sbin/oscar-refresh-collection';
const IMAGE = 'ghcr.io/top-phe/oscar-server';
const DIGEST_VAR = '${OSCAR_IMAGE_DIGEST:?';
const D_OLD = 'sha256:' + 'a'.repeat(64);
const D_NEW = 'sha256:' + '0123456789abcdef'.repeat(4);
// #1652: the images of earlier releases, the next release's, and what docker
// lists beside them that is not a digest of the server's repository.
const D_1 = 'sha256:' + '1'.repeat(64);
const D_2 = 'sha256:' + '2'.repeat(64);
const D_3 = 'sha256:' + '3'.repeat(64);
const D_NEXT = 'sha256:' + 'fedcba9876543210'.repeat(4);
const OTHERS = [
  ['grafana/grafana', 'sha256:' + 'e'.repeat(64)],
  // A name that starts as the server's, and one that differs where the server's has a dot.
  [`${IMAGE}-bundle`, 'sha256:' + 'b'.repeat(64)],
  [IMAGE.replace('.', 'X'), 'sha256:' + 'c'.repeat(64)],
  // Another repository holding the digest of one of the server's earlier images.
  ['ghcr.io/top-phe/osdm-simulator', D_1],
  ['<none>', '<none>'],
  // The server's repository, with no digest to name the image by.
  [IMAGE, '<none>'],
];
// The digests docker lists for another repository only.
const FOREIGN_DIGESTS = OTHERS.map(([, digest]) => digest).filter((digest) => digest.startsWith('sha256:') && digest !== D_1);

describe('docker-compose.yml', () => {
  const compose = yaml.load(read('OSCAR_Deploy/docker-compose.yml'));
  const services = Object.entries(compose.services);

  test('the server and its runner name the image by the digest in .env, nothing else', () => {
    const ours = services.filter(([, s]) => String(s.image).startsWith(IMAGE));
    expect(ours.map(([name]) => name).sort()).toEqual(['oscar', 'oscar-runner']);
    for (const [, s] of ours) {
      expect(s.image.startsWith(`${IMAGE}@${DIGEST_VAR}`)).toBe(true);
    }
  });

  test('every other image is pinned by a digest', () => {
    for (const [name, s] of services) {
      if (String(s.image).startsWith(IMAGE)) continue;
      expect([name, /@sha256:[0-9a-f]{64}$/.test(s.image)]).toEqual([name, true]);
    }
  });

  test('no auto-update agent and no label asking for one', () => {
    const text = read('OSCAR_Deploy/docker-compose.yml');
    expect(compose.services.watchtower).toBeUndefined();
    expect(text).not.toMatch(/com\.centurylinklabs\.watchtower/);
    expect(text).not.toMatch(/oscar-server:stable/);
  });

  test('.env.example names the digest, empty', () => {
    expect(read('OSCAR_Deploy/.env.example')).toMatch(/^OSCAR_IMAGE_DIGEST=$/m);
  });
});

describe('promote-release.yml', () => {
  const wf = yaml.load(read('.github/workflows/promote-release.yml'));
  const steps = wf.jobs.promote.steps;
  const build = steps.find((s) => s.id === 'build');
  const deploy = steps.find((s) => s.id === 'deploy');

  test('the job stays behind the production environment', () => {
    expect(wf.jobs.promote.environment).toBe('production');
  });

  test('the deploy step sends the release it promotes and the digest its build gave, through the environment', () => {
    expect(build.uses).toMatch(/^docker\/build-push-action@[0-9a-f]{40}/);
    expect(deploy.env).toEqual({ TAG: '${{ steps.ref.outputs.tag }}', DIGEST: '${{ steps.build.outputs.digest }}' });
    expect(deploy.run).not.toMatch(/\$\{\{/);
    expect(deploy.run).toContain(`"${INSTALLED} $TAG $DIGEST"`);
    expect(deploy.run).toMatch(/\^sha256:\[0-9a-f\]\{64\}\$/);
    expect(deploy.run).toContain("'^release-[0-9]{4}\\.[0-9]{1,6}$'");
  });

  // #1510: the script installed before takes a digest only and refuses the
  // release's name; the workflow then says what to do, not only "exit 2".
  test('a script on the VPS older than the workflow is named as such', () => {
    expect(deploy.run).toContain('grep -Fq "the request is not an image digest"');
    expect(deploy.run).toContain('older than this workflow');
    expect(deploy.run.indexOf('older than this workflow')).toBeLessThan(deploy.run.indexOf('exit "$CODE"'));
  });

  test('it reads back the line the script writes once the server is healthy on that image', () => {
    expect(deploy.run).toContain(`deployed ${IMAGE}@$DIGEST`);
    expect(fs.readFileSync(SCRIPT, 'utf8')).toContain('log "deployed $IMAGE@$DIGEST: oscar is healthy');
  });

  test('production-smoke.yml still follows the workflow by its name', () => {
    const smoke = yaml.load(read('.github/workflows/production-smoke.yml'));
    expect(smoke.on.workflow_run.workflows).toEqual([wf.name]);
  });
});

describe('refresh-collection.yml', () => {
  const wf = yaml.load(read('.github/workflows/refresh-collection.yml'));
  const step = wf.jobs.refresh.steps.find((s) => String(s.run || '').includes(INSTALLED));

  test('by hand only, behind the production environment, with the release to move to', () => {
    expect(Object.keys(wf.on)).toEqual(['workflow_dispatch']);
    expect(wf.on.workflow_dispatch.inputs.release_tag.required).toBe(true);
    expect(wf.jobs.refresh.environment).toBe('production');
  });

  test('it sends that release as data, checked first, and no image digest', () => {
    expect(step.env).toEqual({ TAG: '${{ inputs.release_tag }}' });
    expect(step.run).not.toMatch(/\$\{\{/);
    expect(step.run).toContain("'^release-[0-9]{4}\\.[0-9]{1,6}$'");
    expect(step.run).toContain(`"${INSTALLED} $TAG"`);
    expect(step.run).not.toContain('sha256');
  });
});

// ── The script, run ────────────────────────────────────────────────────────
// OSCAR_TEST_BASH=1 runs them on Windows too, under Git Bash.
const hasBash = (process.platform !== 'win32' || process.env.OSCAR_TEST_BASH === '1')
  && spawnSync('bash', ['-c', 'command -v git && command -v cmp && readlink -f /'], { encoding: 'utf8' }).status === 0;
const bashTest = hasBash ? test : test.skip;

// The images it holds are the lines of $STUB_DIR/images, "<repository> <digest>"
// each, none with a tag. It lists them as the Docker CLI's current source does:
// an image without a tag only with --all, and its digest only with --digests.
// A removal takes out the one line its reference names, and what it writes on
// stderr is not for the script's log.
const DOCKER_STUB = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$STUB_DIR/docker.log"
state="$STUB_DIR/running"
images="$STUB_DIR/images"
env_digest() { grep -E '^OSCAR_IMAGE_DIGEST=' "$STUB_ENV_FILE" | tail -n 1 | cut -d= -f2-; }
case "$1" in
  info) exit "\${DOCKER_INFO_EXIT:-0}" ;;
  pull)
    [ "\${PULL_FAILS:-0}" = 1 ] && exit 1
    ref="\${!#}"
    [ "\${PULL_NOT_LISTED:-0}" = 1 ] || printf '%s %s\\n' "\${ref%@*}" "\${ref#*@}" >> "$images"
    exit 0 ;;
  image)
    ref="\${!#}"
    case "$2" in
      ls)
        if [ "\${LS_FAILS:-0}" = 1 ]; then echo 'Cannot connect to the Docker daemon at unix:///var/run/docker.sock' >&2; exit 1; fi
        case " $* " in *' --all '*) ;; *) exit 0 ;; esac
        case " $* " in
          *' --digests '*) cat "$images" 2>/dev/null ;;
          *) sed 's/ .*/ /' "$images" 2>/dev/null ;;
        esac
        exit 0 ;;
      rm)
        case " \${RM_FAILS:-} " in
          *" \${ref#*@} "*|*' all '*) echo "Error response from daemon: conflict: unable to delete $ref - container 0123abcd is using it (/var/lib/docker)" >&2; exit 1 ;;
        esac
        line="\${ref%@*} \${ref#*@}"
        if ! grep -qxF "$line" "$images" 2>/dev/null; then echo "Error response from daemon: No such image: $ref" >&2; exit 1; fi
        grep -vxF "$line" "$images" > "$images.new"; mv "$images.new" "$images"
        exit 0 ;;
      *) printf 'id-%s\\n' "\${ref#*@}"; exit 0 ;;
    esac ;;
  compose)
    [ "\${COMPOSE_FAILS:-0}" = 1 ] && exit 1
    [ "\${COMPOSE_STARTS_NOTHING:-0}" = 1 ] && exit 0
    printf 'id-%s\\n' "$(env_digest)" > "$state"; exit 0 ;;
  inspect)
    shift; target=""; fmt=""
    while [ $# -gt 0 ]; do case "$1" in --format) fmt="$2"; shift 2 ;; *) target="$1"; shift ;; esac; done
    if [ "$target" = oscar-runner ]; then [ "\${RUNNER:-0}" = 1 ] && exit 0; exit 1; fi
    case "$fmt" in
      *config_files*) printf '%s\\n' "$STUB_CONFIG_FILES" ;;
      *compose.project*) printf 'oscar_deploy\\n' ;;
      '{{.Image}}') cat "$state" 2>/dev/null || echo id-old ;;
      '{{.Config.Image}}')
        # What the container was made from: the digest .env named then.
        if [ -n "\${STUB_WAS_RUNNING:-}" ]; then printf '%s\\n' "$STUB_WAS_RUNNING"
        elif [ -f "$state" ]; then printf 'ghcr.io/top-phe/oscar-server@%s\\n' "$(sed 's/^id-//' "$state")"
        else printf 'ghcr.io/top-phe/oscar-server@%s\\n' "$(env_digest)"; fi ;;
      *Health*) printf '%s\\n' "\${HEALTH:-healthy}" ;;
      *) exit 1 ;;
    esac ;;
  *) exit 1 ;;
esac
`;

describe('refresh-collection.sh', () => {
  let root; let repo; let seed; let bin; let envFile; let files;
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'init.defaultBranch=main', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const head = () => git(repo, 'rev-parse', 'HEAD');
  const dockerCalls = () => (fs.existsSync(path.join(root, 'docker.log')) ? fs.readFileSync(path.join(root, 'docker.log'), 'utf8').trim().split('\n') : []);
  // #1652. What the stub docker holds before a deploy: three images of earlier
  // releases, the one in service (.env names it), and the other lines.
  function holdEarlierImages() {
    const lines = [[IMAGE, D_1], [IMAGE, D_OLD], ...OTHERS.slice(0, 3), [IMAGE, D_2], [IMAGE, D_3], ...OTHERS.slice(3)].map((line) => line.join(' '));
    fs.writeFileSync(path.join(root, 'images'), lines.map((line) => `${line}\n`).join(''));
    return lines;
  }
  const heldImages = () => fs.readFileSync(path.join(root, 'images'), 'utf8').split('\n').filter(Boolean);
  const imageCalls = () => dockerCalls().filter((c) => /^image (ls|rm)\b/.test(c));
  const removals = () => dockerCalls().filter((c) => c.startsWith('image rm'));

  function commitAndTag(tag, content) {
    fs.writeFileSync(path.join(seed, 'OSCAR_Deploy', 'version.txt'), content);
    git(seed, 'add', '-A');
    git(seed, 'commit', '-q', '-m', tag);
    git(seed, 'tag', tag);
    git(seed, 'push', '-q', 'origin', 'main', '--tags');
  }

  beforeEach(() => {
    if (!hasBash) return;
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-deploy-'));
    repo = path.join(root, 'repo');
    seed = path.join(root, 'seed');
    bin = path.join(root, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'docker'), DOCKER_STUB, { mode: 0o755 });
    fs.writeFileSync(path.join(bin, 'logger'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    fs.writeFileSync(path.join(bin, 'sudo'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    git(root, 'init', '-q', '--bare', 'origin.git');
    git(root, 'clone', '-q', 'origin.git', 'seed');
    fs.mkdirSync(path.join(seed, 'OSCAR_Deploy'));
    fs.writeFileSync(path.join(seed, '.gitignore'), '.env\n');
    fs.writeFileSync(path.join(seed, 'OSCAR_Deploy', 'docker-compose.yml'), 'services: {}\n');
    fs.writeFileSync(path.join(seed, 'OSCAR_Deploy', 'docker-compose.metrics.yml'), 'services: {}\n');
    commitAndTag('release-2026.001', 'one');
    git(root, 'clone', '-q', 'origin.git', 'repo');
    envFile = path.join(repo, 'OSCAR_Deploy', '.env');
    fs.writeFileSync(envFile, `ENCRYPTION_KEY=x\nOSCAR_IMAGE_DIGEST=${D_OLD}\nOSCAR_TZ=Europe/Paris\n`);
    files = [path.join(repo, 'OSCAR_Deploy', 'docker-compose.yml'), path.join(repo, 'OSCAR_Deploy', 'docker-compose.metrics.yml')];
    commitAndTag('release-2026.002', 'two');
  });
  afterEach(() => { if (root) fs.rmSync(root, { recursive: true, force: true }); });

  function run(request, extraEnv = {}) {
    const r = spawnSync('bash', [SCRIPT], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${bin}${path.delimiter}${process.env.PATH}`,
        OSCAR_REPO: repo,
        OSCAR_HEALTH_WAIT_SECONDS: '2',
        OSCAR_HEALTH_POLL_SECONDS: '0',
        STUB_DIR: root,
        STUB_ENV_FILE: envFile,
        STUB_CONFIG_FILES: files.join(','),
        ...(request === undefined ? {} : { SSH_ORIGINAL_COMMAND: request }),
        ...extraEnv,
      },
    });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  }

  bashTest('a release alone: the checkout moves to it, no image is touched', () => {
    const before = head();
    const r = run(`${INSTALLED} release-2026.002`);
    expect(r.code).toBe(0);
    expect(head()).not.toBe(before);
    expect(git(repo, 'describe', '--tags')).toBe('release-2026.002');
    expect(dockerCalls()).toEqual([]);
    expect(fs.readFileSync(envFile, 'utf8')).toContain(`OSCAR_IMAGE_DIGEST=${D_OLD}\n`);
  });

  bashTest('a release and its digest: pulled by digest, written in .env, the server made again from its own files, healthy', () => {
    const r = run(`${INSTALLED} release-2026.002 ${D_NEW}`);
    expect(r.out).toContain(`deployed ${IMAGE}@${D_NEW}: oscar is healthy`);
    expect(r.code).toBe(0);
    expect(git(repo, 'describe', '--tags')).toBe('release-2026.002');
    expect(fs.readFileSync(envFile, 'utf8')).toBe(`ENCRYPTION_KEY=x\nOSCAR_IMAGE_DIGEST=${D_NEW}\nOSCAR_TZ=Europe/Paris\n`);
    const calls = dockerCalls();
    expect(calls).toContain(`pull --quiet ${IMAGE}@${D_NEW}`);
    expect(calls).toContain(`compose -p oscar_deploy -f ${files[0]} -f ${files[1]} up -d --no-deps oscar`);
    expect(calls.findIndex((c) => c.startsWith('pull'))).toBeLessThan(calls.findIndex((c) => c.startsWith('compose')));
  });

  bashTest('typed by hand, as two arguments, it works too; so does the runner agent when it runs', () => {
    const r = spawnSync('bash', [SCRIPT, 'release-2026.002', D_NEW], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, OSCAR_REPO: repo, OSCAR_HEALTH_WAIT_SECONDS: '2', OSCAR_HEALTH_POLL_SECONDS: '0', STUB_DIR: root, STUB_ENV_FILE: envFile, STUB_CONFIG_FILES: files.join(','), RUNNER: '1' },
    });
    expect(r.status).toBe(0);
    expect(dockerCalls()).toContain(`compose -p oscar_deploy -f ${files[0]} -f ${files[1]} up -d --no-deps oscar oscar-runner`);
  });

  bashTest('anything else is refused before anything moves', () => {
    const before = head();
    const refused = [
      // What the script took before #1510: no release named.
      '',
      INSTALLED,
      D_NEW,
      `${INSTALLED} ${D_NEW}`,
      // Anything else.
      'bash',
      `${INSTALLED} release-2026.002 ${D_NEW}; id`,
      `${INSTALLED} release-2026.002 ${D_NEW} ${D_NEW}`,
      `${INSTALLED} release-2026.002 ${D_NEW.toUpperCase()}`,
      `${INSTALLED} release-2026.002 sha256:${'0'.repeat(63)}`,
      `${INSTALLED} release-2026.002 release-2026.001`,
      `${INSTALLED} ${D_NEW} release-2026.002`,
      `${INSTALLED} release-2026`,
      `${INSTALLED} release-2026.002x`,
      `${INSTALLED} Release-2026.002`,
      `${INSTALLED} release-*`,
      `${INSTALLED} $(id)`,
      `/tmp/other release-2026.002`,
      `release-2026.002\nid`,
    ];
    for (const request of refused) {
      const r = run(request);
      expect([request, r.code]).toEqual([request, 2]);
      expect(r.out).toContain('the request does not name a release');
      if (request) expect(r.out).not.toContain(request);
    }
    // No request at all, as the script run by hand with nothing.
    expect(run(undefined).code).toBe(2);
    expect(head()).toBe(before);
    expect(dockerCalls()).toEqual([]);
    expect(fs.readFileSync(envFile, 'utf8')).toContain(`OSCAR_IMAGE_DIGEST=${D_OLD}\n`);
  });

  // #1510: the release the request names, whatever other tags main holds.
  bashTest('the checkout follows the release named, not the highest tag on main', () => {
    commitAndTag('release-2026.003', 'three');
    git(seed, 'tag', 'release-9999.0');
    git(seed, 'push', '-q', 'origin', '--tags');
    const r = run(`${INSTALLED} release-2026.002 ${D_NEW}`);
    expect(r.code).toBe(0);
    expect(git(repo, 'describe', '--tags')).toBe('release-2026.002');
    expect(fs.readFileSync(path.join(repo, 'OSCAR_Deploy', 'version.txt'), 'utf8')).toBe('two');
    expect(r.out).toContain('NOTE: origin/main holds another release tag above this one (release-9999.0); the checkout follows the request (release-2026.002).');
    expect(r.out).toContain(`deployed ${IMAGE}@${D_NEW}`);
  });

  bashTest('a release that does not exist, or that main does not hold, moves nothing and starts nothing', () => {
    const before = head();
    let r = run(`${INSTALLED} release-2026.777 ${D_NEW}`);
    expect(r.code).toBe(1);
    expect(r.out).toContain('no tag release-2026.777 after the fetch');
    git(seed, 'checkout', '-q', '-b', 'side');
    fs.writeFileSync(path.join(seed, 'OSCAR_Deploy', 'version.txt'), 'side');
    git(seed, 'add', '-A');
    git(seed, 'commit', '-q', '-m', 'side');
    git(seed, 'tag', 'release-2026.050');
    git(seed, 'push', '-q', 'origin', 'side', '--tags');
    git(seed, 'checkout', '-q', 'main');
    r = run(`${INSTALLED} release-2026.050 ${D_NEW}`);
    expect(r.code).toBe(1);
    expect(r.out).toContain('release-2026.050 is not on origin/main');
    expect(head()).toBe(before);
    expect(dockerCalls()).toEqual([]);
    expect(fs.readFileSync(envFile, 'utf8')).toContain(`OSCAR_IMAGE_DIGEST=${D_OLD}\n`);
  });

  bashTest('a release behind the checkout is refused: no move back, no image', () => {
    expect(run(`${INSTALLED} release-2026.002`).code).toBe(0);
    const at = head();
    const r = run(`${INSTALLED} release-2026.001 ${D_NEW}`);
    expect(r.code).toBe(1);
    expect(r.out).toContain('the checkout is past release-2026.001 already (release-2026.002)');
    expect(head()).toBe(at);
    expect(dockerCalls()).toEqual([]);
  });

  bashTest('the release the checkout is at, asked again, starts its image: a promotion run again', () => {
    expect(run(`${INSTALLED} release-2026.002`).code).toBe(0);
    const r = run(`${INSTALLED} release-2026.002 ${D_NEW}`);
    expect(r.code).toBe(0);
    expect(r.out).toContain('no-op: already at');
    expect(r.out).toContain(`deployed ${IMAGE}@${D_NEW}`);
  });

  bashTest('a move names the first 20 files it changes, whatever their number, and goes on to its image', () => {
    // More names than a pipe holds: the list is read to its end, never cut short by its reader.
    const many = path.join(seed, 'OSCAR_Deploy', 'many');
    fs.mkdirSync(many);
    for (let i = 0; i < 2000; i++) {
      fs.writeFileSync(path.join(many, `a-file-whose-name-is-long-enough-to-fill-a-pipe-${String(i).padStart(4, '0')}.txt`), '');
    }
    commitAndTag('release-2026.003', 'three');
    const r = run(`${INSTALLED} release-2026.003 ${D_NEW}`);
    expect(r.out).toContain(`deployed ${IMAGE}@${D_NEW}: oscar is healthy`);
    expect(r.code).toBe(0);
    expect(git(repo, 'describe', '--tags')).toBe('release-2026.003');
    const moved = r.out.split('\n').find((line) => line.startsWith('moved '));
    expect(moved).toMatch(/\(release-2026\.003; changed: [^)]*\)$/);
    const changed = moved.slice(moved.indexOf('changed: ') + 'changed: '.length, -1).split(',');
    expect(changed).toHaveLength(20);
    expect(changed[0]).toBe('OSCAR_Deploy/many/a-file-whose-name-is-long-enough-to-fill-a-pipe-0000.txt');
  });

  bashTest('a pull that fails changes nothing in .env and starts nothing', () => {
    holdEarlierImages();
    const r = run(`${INSTALLED} release-2026.002 ${D_NEW}`, { PULL_FAILS: '1' });
    expect(r.code).toBe(1);
    expect(r.out).toContain('docker pull');
    expect(fs.readFileSync(envFile, 'utf8')).toContain(`OSCAR_IMAGE_DIGEST=${D_OLD}\n`);
    expect(dockerCalls().some((c) => c.startsWith('compose'))).toBe(false);
    expect(imageCalls()).toEqual([]);
  });

  bashTest('a compose that fails puts the previous digest back', () => {
    holdEarlierImages();
    const r = run(`${INSTALLED} release-2026.002 ${D_NEW}`, { COMPOSE_FAILS: '1' });
    expect(r.code).toBe(1);
    expect(r.out).toContain(`names the previous image again (${D_OLD})`);
    expect(fs.readFileSync(envFile, 'utf8')).toContain(`OSCAR_IMAGE_DIGEST=${D_OLD}\n`);
    expect(imageCalls()).toEqual([]);
  });

  bashTest('a server that does not become healthy fails the deployment, and no image is removed', () => {
    const held = holdEarlierImages();
    const r = run(`${INSTALLED} release-2026.002 ${D_NEW}`, { HEALTH: 'unhealthy' });
    expect(r.code).toBe(1);
    expect(r.out).toContain('is not healthy after 2 s (unhealthy)');
    expect(r.out).not.toContain('deployed ');
    expect(imageCalls()).toEqual([]);
    expect(heldImages()).toEqual([...held, `${IMAGE} ${D_NEW}`]);
  });

  bashTest('nor when the server is not on the new image after the wait', () => {
    const held = holdEarlierImages();
    const r = run(`${INSTALLED} release-2026.002 ${D_NEW}`, { COMPOSE_STARTS_NOTHING: '1' });
    expect(r.code).toBe(1);
    expect(r.out).toContain(`after 2 s, oscar does not run ${IMAGE}@${D_NEW}`);
    expect(r.out).not.toContain('deployed ');
    expect(imageCalls()).toEqual([]);
    expect(heldImages()).toEqual([...held, `${IMAGE} ${D_NEW}`]);
  });

  // ── #1652: the images of earlier releases ──────────────────────────────────
  const DEPLOYED = `deployed ${IMAGE}@${D_NEW}: oscar is healthy (after 0 s)\n`;

  // Read in the script's text, so on every platform: the removal is called
  // once, after the line the promotion reads, and its status is ignored.
  test('the removal is called once, after the "deployed" line, and whatever it answers the script ends 0', () => {
    const script = fs.readFileSync(SCRIPT, 'utf8');
    expect(script).toMatch(/\n {4}log "deployed \$IMAGE@\$DIGEST: oscar is healthy \(after \$\{WAITED\} s\)"\n(?: *#[^\n]*\n)* {4}remove_earlier_images \|\| true\n {4}exit 0\n/);
    expect(script.match(/^ *remove_earlier_images(?: |$)/gm)).toHaveLength(1);
  });

  bashTest('once the server is healthy, the images of earlier releases go; the one in service and the one before it stay', () => {
    holdEarlierImages();
    const r = run(`${INSTALLED} release-2026.002 ${D_NEW}`);
    expect(r.out).toContain(DEPLOYED);
    expect(r.code).toBe(0);
    expect(removals().sort()).toEqual([D_1, D_2, D_3].map((d) => `image rm ${IMAGE}@${d}`));
    expect(r.out).toContain(`images of ${IMAGE}: 3 removed, 2 kept\n`);
    expect(r.out).not.toContain('NOTE: docker');
    expect(heldImages().filter((line) => line.startsWith(`${IMAGE} sha256:`))).toEqual([`${IMAGE} ${D_OLD}`, `${IMAGE} ${D_NEW}`]);
    // Said after the deploy, and done after the last look at the server's health.
    expect(r.out.indexOf(DEPLOYED)).toBeLessThan(r.out.indexOf('images of '));
    const calls = dockerCalls();
    expect(calls.findIndex((c) => c.startsWith('image ls'))).toBeGreaterThan(calls.findLastIndex((c) => c.includes('State.Health')));
  });

  bashTest('an image of another repository is never named in a removal; nothing is pruned, nothing forced', () => {
    holdEarlierImages();
    expect(run(`${INSTALLED} release-2026.002 ${D_NEW}`).code).toBe(0);
    expect(removals()).toHaveLength(3);
    for (const call of removals()) {
      expect(call).toMatch(/^image rm ghcr\.io\/top-phe\/oscar-server@sha256:[0-9a-f]{64}$/);
      for (const digest of FOREIGN_DIGESTS) expect(call).not.toContain(digest);
    }
    // Every line of another repository is still there, the one that shares a digest with a removed image too.
    for (const other of OTHERS) expect(heldImages()).toContain(other.join(' '));
    expect(OTHERS.some(([, digest]) => digest === D_1)).toBe(true);
    for (const call of dockerCalls()) {
      expect(call).not.toMatch(/prune|--force/);
      if (call.startsWith('image')) expect(call).not.toMatch(/ -[a-z]*f/);
    }
  });

  bashTest('a removal docker refuses is a NOTE: the deploy keeps its line and its exit code', () => {
    holdEarlierImages();
    const r = run(`${INSTALLED} release-2026.002 ${D_NEW}`, { RM_FAILS: D_2 });
    expect(r.out).toContain(DEPLOYED);
    expect(r.code).toBe(0);
    expect(removals()).toHaveLength(3);
    expect(r.out).toContain(`images of ${IMAGE}: 2 removed, 3 kept\n`);
    expect(r.out).toContain(`NOTE: docker did not remove 1 of the images of earlier releases (a container uses them, or it refused; the first: ${IMAGE}@${D_2}).`);
    expect(heldImages()).toContain(`${IMAGE} ${D_2}`);
    // What docker answered stays out of the log.
    expect(r.out).not.toMatch(/Error response|0123abcd|\/var\/lib/);
  });

  bashTest('a daemon that refuses every removal, or the list itself, does not fail the deploy either', () => {
    const held = holdEarlierImages();
    let r = run(`${INSTALLED} release-2026.002 ${D_NEW}`, { RM_FAILS: 'all' });
    expect(r.out).toContain(DEPLOYED);
    expect(r.code).toBe(0);
    expect(r.out).toContain(`images of ${IMAGE}: 0 removed, 5 kept\n`);
    expect(r.out).toContain(`NOTE: docker did not remove 3 of the images of earlier releases (a container uses them, or it refused; the first: ${IMAGE}@${D_1}).`);
    expect(heldImages()).toEqual([...held, `${IMAGE} ${D_NEW}`]);

    // The next release, with a daemon that does not answer the list.
    commitAndTag('release-2026.003', 'three');
    r = run(`${INSTALLED} release-2026.003 ${D_NEXT}`, { LS_FAILS: '1' });
    expect(r.out).toContain(`deployed ${IMAGE}@${D_NEXT}: oscar is healthy (after 0 s)\n`);
    expect(r.code).toBe(0);
    expect(r.out).toContain(`NOTE: docker did not list its images: none of ${IMAGE} removed.`);
    expect(r.out).not.toContain('docker.sock');
    expect(removals()).toHaveLength(3);
  });

  bashTest('a promotion run again removes nothing: the image before the one in service is not known', () => {
    holdEarlierImages();
    expect(run(`${INSTALLED} release-2026.002 ${D_NEW}`).code).toBe(0);
    expect(removals()).toHaveLength(3);
    // An image of the repository that came since, whatever brought it.
    fs.appendFileSync(path.join(root, 'images'), `${IMAGE} ${D_NEXT}\n`);
    const before = heldImages();
    const r = run(`${INSTALLED} release-2026.002 ${D_NEW}`);
    expect(r.out).toContain('no-op: already at');
    expect(r.out).toContain(DEPLOYED);
    expect(r.code).toBe(0);
    expect(removals()).toHaveLength(3);
    expect(r.out).toContain(`images of ${IMAGE}: 0 removed, 3 kept (the image in service did not change, or .env named none: the one before it is not known)\n`);
    // The same lines, and the pull's own once more.
    expect(heldImages()).toEqual([...before, `${IMAGE} ${D_NEW}`]);
    expect(heldImages()).toContain(`${IMAGE} ${D_OLD}`);
  });

  bashTest('the next release keeps the one it replaces and removes the one before that', () => {
    holdEarlierImages();
    expect(run(`${INSTALLED} release-2026.002 ${D_NEW}`).code).toBe(0);
    commitAndTag('release-2026.003', 'three');
    const r = run(`${INSTALLED} release-2026.003 ${D_NEXT}`);
    expect(r.code).toBe(0);
    expect(removals().at(-1)).toBe(`image rm ${IMAGE}@${D_OLD}`);
    expect(removals()).toHaveLength(4);
    expect(r.out).toContain(`images of ${IMAGE}: 1 removed, 2 kept\n`);
    expect(heldImages().filter((line) => line.startsWith(`${IMAGE} sha256:`))).toEqual([`${IMAGE} ${D_NEW}`, `${IMAGE} ${D_NEXT}`]);
  });

  bashTest('an .env changed by hand since the server started: the digest it named and the one the server ran both stay', () => {
    holdEarlierImages();
    const r = run(`${INSTALLED} release-2026.002 ${D_NEW}`, { STUB_WAS_RUNNING: `${IMAGE}@${D_3}` });
    expect(r.code).toBe(0);
    expect(removals().sort()).toEqual([D_1, D_2].map((d) => `image rm ${IMAGE}@${d}`));
    expect(r.out).toContain(`images of ${IMAGE}: 2 removed, 3 kept\n`);
    expect(r.out).not.toContain('NOTE: docker');
  });

  bashTest('what the container names counts only as a digest of this repository', () => {
    holdEarlierImages();
    // .env names no digest, and the container an image of another repository: the one before is not known.
    fs.writeFileSync(envFile, 'ENCRYPTION_KEY=x\nOSCAR_IMAGE_DIGEST=stable\n');
    const r = run(`${INSTALLED} release-2026.002 ${D_NEW}`, { STUB_WAS_RUNNING: `${IMAGE}-bundle@${D_3}` });
    expect(r.code).toBe(0);
    expect(removals()).toEqual([]);
    expect(r.out).toContain(`images of ${IMAGE}: 0 removed, 5 kept (the image in service did not change, or .env named none`);
  });

  bashTest('a list that does not show the image just started is not one to remove from', () => {
    const held = holdEarlierImages();
    const r = run(`${INSTALLED} release-2026.002 ${D_NEW}`, { PULL_NOT_LISTED: '1' });
    expect(r.out).toContain(DEPLOYED);
    expect(r.code).toBe(0);
    expect(r.out).toContain(`NOTE: docker's list of images does not show ${IMAGE}@${D_NEW}: none of ${IMAGE} removed.`);
    expect(removals()).toEqual([]);
    expect(heldImages()).toEqual(held);
  });

  bashTest('an .env without the line, nor a last line break, gets it on a line of its own', () => {
    fs.writeFileSync(envFile, 'ENCRYPTION_KEY=x\nOSCAR_TZ=Europe/Paris');
    const r = run(`${INSTALLED} release-2026.002 ${D_NEW}`);
    expect(r.code).toBe(0);
    expect(fs.readFileSync(envFile, 'utf8')).toBe(`ENCRYPTION_KEY=x\nOSCAR_TZ=Europe/Paris\nOSCAR_IMAGE_DIGEST=${D_NEW}\n`);
    expect(r.out).toContain('(before: none)');
    expect(r.out).toContain(`images of ${IMAGE}: 0 removed, 1 kept (`);
  });

  bashTest('without docker for this user nor sudo, nothing is deployed and the log says why', () => {
    const r = run(`${INSTALLED} release-2026.002 ${D_NEW}`, { DOCKER_INFO_EXIT: '1' });
    expect(r.code).toBe(1);
    expect(r.out).toContain('nor sudo without a password');
    expect(fs.readFileSync(envFile, 'utf8')).toContain(`OSCAR_IMAGE_DIGEST=${D_OLD}\n`);
  });
});
