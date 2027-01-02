// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * host-check-script.test.js — #1670: the daily check of a Docker host
 * (OSCAR_Deploy/scripts/oscar-host-check.sh) and its installation.
 *  - As written: its lines and words are the server's lists, it asks docker
 *    and git only to read, and the schedule script installs a copy of root's
 *    outside the checkout, run once a day.
 *  - Run (Linux; skipped on Windows like deploy-by-digest.test.js, unless
 *    OSCAR_TEST_BASH=1 under Git Bash): on a real git checkout, with
 *    stand-ins for docker, nginx, sshd, ufw, journalctl, fail2ban-client and
 *    ps. A machine as
 *    published reports nothing; each difference is reported under its line;
 *    what cannot be read is "unknown", never "ok"; the machine is left as it
 *    was; and the server reads the result as the script wrote it.
 *  - Run from a terminal (#1680, Linux): a pass made by hand, where bash
 *    writes the window's size in LINES and COLUMNS.
 *  - #1818: the two lines on the sessions opened over SSH and on fail2ban,
 *    and what the result counts since the pass before.
 *  - #1824: the schedule script, run on a stand-in machine: what it shows of
 *    a pass is the pass whole, whatever the number of the check's lines.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const H = require('../../src/utils/hostCheck');

const REPO_ROOT = path.join(__dirname, '..', '..', '..');
const SCRIPTS = path.join(REPO_ROOT, 'OSCAR_Deploy', 'scripts');
const SCRIPT = path.join(SCRIPTS, 'oscar-host-check.sh');
const SCHEDULE = path.join(SCRIPTS, 'oscar-host-check-schedule.sh');
const text = fs.readFileSync(SCRIPT, 'utf8');
const schedule = fs.readFileSync(SCHEDULE, 'utf8');
// The script without its comment lines.
const code = text.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');

const IMAGE = 'ghcr.io/top-phe/oscar-server';
const D_RUN = 'sha256:' + '0123456789abcdef'.repeat(4);
const D_OTHER = 'sha256:' + 'a'.repeat(64);
const D_LOKI = 'sha256:' + 'b'.repeat(64);
const D_LOKI_OLD = 'sha256:' + 'c'.repeat(64);
const D_PROM = 'sha256:' + 'd'.repeat(64);
const D_AM = 'sha256:' + 'e'.repeat(64);

describe('oscar-host-check.sh, as written', () => {
  // The body of check_<line>(), as the script has it.
  const bodyOf = (line) => {
    const start = code.indexOf(`\ncheck_${line}() {`);
    expect([line, start > -1]).toEqual([line, true]);
    return code.slice(start, code.indexOf('\n}\n', start));
  };

  test('its lines are the server\'s, in the same order', () => {
    expect(text.match(/^CHECK_LINES="([^"]+)"$/m)[1].split(' ')).toEqual([...H.LINES]);
    for (const line of H.LINES) expect([line, code.includes(`\ncheck_${line}() {`)]).toEqual([line, true]);
  });

  test('every word a line can say is in the server\'s list for that line, and the list holds no other', () => {
    for (const line of H.LINES) {
      const body = bodyOf(line);
      const said = [...body.matchAll(/\b(?:differs|unknown) ([a-z0-9_]+)/g), ...body.matchAll(/R_CODES\[\$line\]=([a-z0-9_]+)/g)].map((m) => m[1]);
      expect([line, [...new Set(said)].sort()]).toEqual([line, [...H.CODES[line]].sort()]);
    }
    // The one word of the pass itself, for a line the host's setting leaves out.
    expect(code).toContain('R_STATE[$line]=skipped; R_CODES[$line]=by_setting');
    expect(H.ANY_LINE).toContain('by_setting');
  });

  test('its states are the server\'s', () => {
    const states = new Set([...code.matchAll(/R_STATE\[\$line\]=("?\$state"?|[a-z]+)/g)].map((m) => m[1]).filter((s) => /^[a-z]+$/.test(s)));
    for (const word of ['differs', 'unknown']) expect(code).toContain(`${word}() { note ${word} "$1"; }`);
    expect([...states, 'differs', 'unknown'].sort()).toEqual([...H.STATES].sort());
  });

  test('it knows the alerting file by the first line OSCAR writes, and the server image by its name', () => {
    const mark = fs.readFileSync(path.join(REPO_ROOT, 'Oscar_Server', 'src', 'utils', 'alertmanagerConfig.js'), 'utf8').match(/^const OSCAR_MARK\s*= '([^']+)';$/m)[1];
    expect(text).toContain(`OSCAR_MARK='${mark}'`);
    const deploy = fs.readFileSync(path.join(SCRIPTS, 'refresh-collection.sh'), 'utf8');
    expect(deploy).toContain(`IMAGE=${IMAGE}`);
    expect(text).toContain(`IMAGE=${IMAGE}`);
    expect(deploy).toContain('log "deployed $IMAGE@$DIGEST: oscar is healthy');
    expect(text).toContain("'s/^deployed \\(ghcr\\.io\\/top-phe\\/oscar-server@sha256:[0-9a-f]\\{64\\}\\): .*/\\1/p'");
  });

  test('docker is asked to read only: inspect, ps, and the compose files\' images', () => {
    const asked = [...code.matchAll(/\bdocker ([a-z]+)\b/g)].map((m) => m[1]);
    expect([...new Set(asked)].sort()).toEqual(['compose', 'inspect', 'ps']);
    for (const call of code.match(/docker compose [^\n]*/g)) expect(call).toMatch(/ config --images /);
  });

  test('git is asked to read only, and told to write nothing in the checkout', () => {
    expect(code).toContain('local g=(git --no-optional-locks -C "$REPO")');
    expect(code.match(/\bgit\b/g)).toHaveLength(1);
    const asked = [...code.matchAll(/"\$\{g\[@\]\}" ([a-z-]+)/g)].map((m) => m[1]);
    expect([...new Set(asked)].sort()).toEqual(['rev-parse', 'status', 'tag']);
  });

  // #1721: the checkout is its owner's, and git reads it as that user.
  test('git is run as the checkout\'s owner, with none of the caller\'s own git settings', () => {
    const body = bodyOf('checkout');
    expect(body).toContain('owner=$(stat -c \'%u:%g\' "$REPO" 2>/dev/null || true)');
    expect(body).toContain('if ! [[ "$owner" =~ ^[0-9]+:[0-9]+$ ]]; then unknown not_a_checkout; return; fi');
    expect(body).toContain('if [ "$(id -u)" != "${owner%%:*}" ]; then');
    expect(body).toContain('g=(setpriv --reuid "${owner%%:*}" --regid "${owner##*:}" --clear-groups env HOME=/nonexistent XDG_CONFIG_HOME=/nonexistent GIT_CONFIG_GLOBAL=/dev/null "${g[@]}")');
    // No folder is declared expected to git: it reads a checkout as the user it belongs to.
    expect(code).not.toContain('safe.directory');
    expect(code.match(/\bsetpriv\b/g)).toHaveLength(1);
  });

  test('nothing in it changes the machine: its own result is the one file it writes', () => {
    for (const word of [/\bsystemctl\b/, /\bsed -i\b/, /\bchown\b/, /\binstall\b/, /\btee\b/, /\bsudo\b/, /\bcurl\b/, /\bwget\b/, /\bapt(-get)?\b/, /\bnginx -s\b/,
      /\bufw (enable|disable|allow|deny|delete|reload|reset)\b/, /\bdocker (restart|stop|start|rm|pull|exec|run|kill|cp)\b/, />>/]) {
      expect([String(word), word.test(code)]).toEqual([String(word), false]);
    }
    // #1721: the result is made in a folder of the pass's own, then moved into the data folder.
    expect(code.match(/\bchmod\b[^\n]*/g)).toEqual(['chmod 644 "$WORK/result"']);
    expect(code.match(/\brm\b[^\n]*/g)).toEqual(['rm -rf "$WORK"\' EXIT', 'rm -f "$NEW"']);
    expect(code.match(/\bmv\b[^\n;]*/g)).toEqual(['mv -fT "$WORK/result" "$NEW" || not_written', 'mv -fT "$NEW" "$STATUS"']);
    expect(code.match(/\bmktemp\b[^\n)]*/g)).toEqual(['mktemp -d "$(work_parent']);
    expect(code).toContain('WORK=$(mktemp -d "$(work_parent)/oscar-host-check.XXXXXX") || not_written');
    expect(code).toContain('work_parent() { if [ -d /run ] && [ -w /run ]; then printf /run; else printf \'%s\' "${TMPDIR:-/tmp}"; fi; }');
    expect(code).toContain('NEW="$DATA_DIR/.host-check.$$"');
    // The two programs in another language, which compare numbers with ">":
    // each reads its input and prints (names; two numbers), nothing else.
    const programs = [...code.matchAll(/awk -v port="\$APP_PORT"[^\n]*'\n[\s\S]*?\n {4}}'\n/g)].map((m) => m[0]);
    expect(programs).toHaveLength(2);
    for (const awk of programs) {
      expect(awk).not.toMatch(/\bsystem\s*\(|\bgetline\b|\bprintf?\b[^\n]*>|\|\s*"|\bclose\s*\(/);
    }
    expect(programs.map((awk) => awk.match(/\bprint\b[^\n]*/g))).toEqual([['print name }'], ['print blocks, without']]);
    // No other awk program than these and the one-line reader of a setting.
    expect(code.match(/\bawk\b[^\n]*/g)).toHaveLength(3);
    // Every redirection to a file: the temporary result, or nowhere.
    const shell = programs.reduce((text, awk) => text.replace(awk, '\n'), code);
    const targets = [...shell.matchAll(/(?<![0-9&<])>\s*("?[^\s;|)&]+)/g)].map((m) => m[1]);
    expect([...new Set(targets)].sort()).toEqual(['"$WORK/result"', '/dev/null']);
  });

  test('the words of the commands it reads are asked for in one language', () => {
    expect(code).toContain('export LC_ALL=C');
  });
});

describe('oscar-host-check-schedule.sh, as written', () => {
  test('installs a copy owned by root outside the checkout, and the unit runs that copy as it is', () => {
    expect(schedule).toContain('TARGET=/usr/local/sbin/oscar-host-check');
    expect(schedule).toContain('$SUDO install -m 0755 -o root -g root "$SOURCE" "$TARGET"');
    expect(schedule).toContain('ExecStart=$TARGET run');
    expect(schedule).toContain('SOURCE="$SCRIPT_DIR/oscar-host-check.sh"');
    // The check compares its installed copy with the checkout's under this very name.
    expect(text).toContain('oscar-host-check:oscar-host-check.sh');
  });

  test('once a day, a few minutes after a start, and a day missed is caught up', () => {
    expect(schedule).toContain('OnCalendar=*-*-* 05:10:00 UTC');
    expect(schedule).toContain('OnBootSec=10min');
    expect(schedule).toContain('Persistent=true');
    expect(schedule).toContain('$SUDO systemctl enable --now oscar-host-check.timer');
    expect(schedule).toContain('SyslogIdentifier=oscar-host-check');
  });

  test('the host\'s own settings are read, never written, and stay when the check is removed', () => {
    expect(schedule).toContain('SETTINGS=/etc/default/oscar-host-check');
    expect(schedule).toContain('EnvironmentFile=-$SETTINGS');
    expect(schedule.match(/\$SETTINGS|"\$SETTINGS"/g)).toHaveLength(1);
    expect(schedule).toContain('$SUDO rm -f "$UNIT" "$TIMER" "$TARGET"');
  });

  test('the first pass is made at once, so the dashboard has a result', () => {
    expect(schedule).toContain('$SUDO systemctl start oscar-host-check.service');
    expect(schedule.indexOf('systemctl start oscar-host-check.service')).toBeGreaterThan(schedule.indexOf('systemctl enable --now oscar-host-check.timer'));
  });

  // #1824: "the last ten" was written when the check had eight lines, and
  // showed ten of its eleven.
  test('no display of a pass holds the number of its lines', () => {
    expect(schedule).not.toMatch(/tail -n [0-9]/);
    expect(schedule).toContain('tail -n "$(lines_of_a_pass)"');
    expect(schedule).toContain('journalctl -t oscar-host-check --since "@$first_pass_at" --no-pager -o cat');
    const noted = schedule.indexOf('first_pass_at=$(date +%s)');
    expect(noted).toBeGreaterThan(-1);
    expect(noted).toBeLessThan(schedule.indexOf('$SUDO systemctl start oscar-host-check.service'));
  });

  test('both scripts are plain shell with Unix line ends', () => {
    for (const body of [text, schedule]) {
      expect(body.startsWith('#!/usr/bin/env bash\n')).toBe(true);
      expect(body.includes('\r')).toBe(false);
    }
  });
});

// ── Run ──────────────────────────────────────────────────────────────────────
// OSCAR_TEST_BASH=1 runs them on Windows too, under Git Bash.
const hasBash = (process.platform !== 'win32' || process.env.OSCAR_TEST_BASH === '1')
  && spawnSync('bash', ['-c', 'command -v git && command -v awk && command -v cmp'], { encoding: 'utf8' }).status === 0;
const bashTest = hasBash ? test : test.skip;

const DOCKER_STUB = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$STUB_DIR/docker.log"
case "$1" in
  inspect)
    shift; target=""; fmt=""
    while [ $# -gt 0 ]; do case "$1" in --format) fmt="$2"; shift 2 ;; *) target="$1"; shift ;; esac; done
    [ -f "$STUB_DIR/c/$target/image" ] || exit 1
    case "$fmt" in
      *config_files*) cat "$STUB_DIR/config_files" ;;
      *working_dir*) cat "$STUB_DIR/working_dir" ;;
      *compose.project*) cat "$STUB_DIR/project" ;;
      '{{.Config.Image}}') cat "$STUB_DIR/c/$target/image" ;;
      *'"/app/data"'*) cat "$STUB_DIR/c/$target/data" 2>/dev/null ;;
      *'"/etc/alertmanager"'*) cat "$STUB_DIR/c/$target/am" 2>/dev/null ;;
      *) exit 1 ;;
    esac
    exit 0 ;;
  ps)
    [ "\${PS_FAILS:-0}" = 1 ] && exit 1
    case " $* " in *" --all "*) ;; *) exit 1 ;; esac
    case " $* " in
      *'com.docker.compose.service=alertmanager'*) [ -f "$STUB_DIR/c/oscar-alertmanager/image" ] && echo oscar-alertmanager ;;
      *) ls "$STUB_DIR/c" ;;
    esac
    exit 0 ;;
  compose)
    case " $* " in *' config --images '*) ;; *) echo "docker stub: not a read: $*" >> "$STUB_DIR/not-a-read.log"; exit 1 ;; esac
    [ "\${COMPOSE_FAILS:-0}" = 1 ] && exit 1
    case " $* " in *" --profile "*) [ "\${NO_PROFILE_STAR:-0}" = 1 ] && exit 1 ;; esac
    cat "$STUB_DIR/compose-images"
    exit 0 ;;
  *) echo "docker stub: not a read: $*" >> "$STUB_DIR/not-a-read.log"; exit 1 ;;
esac
`;
// A command that prints a file of the stand-in machine, or fails when told to.
const fileStub = (file, failsBy) => `#!/usr/bin/env bash
printf '%s\\n' "$(basename "$0") $*" >> "$STUB_DIR/commands.log"
[ "\${${failsBy}:-0}" = 1 ] && exit 1
[ -f "$STUB_DIR/${file}" ] || exit 1
cat "$STUB_DIR/${file}"
`;

// oscar-run-destinations, as the daily check asks it (#1685): it answers what a
// test wrote for it, and by default that nothing but known destinations was noted.
const DESTINATIONS_STUB = `#!/usr/bin/env bash
printf '%s\\n' "$(basename "$0") $* container=\${OSCAR_CONTAINER:-} data=\${OSCAR_DATA_DIR:-}" >> "$STUB_DIR/destinations.log"
[ "\${DESTINATIONS_FAILS:-0}" = 1 ] && exit 1
if [ -f "$STUB_DIR/destinations" ]; then cat "$STUB_DIR/destinations"; else echo "ok - 0"; fi
`;

// oscar-ssh-sessions, as the daily check asks it (#1818): it answers what a
// test wrote for it, and by default that it is in service and read no session.
const SESSIONS_STUB = `#!/usr/bin/env bash
printf '%s\\n' "$(basename "$0") $* container=\${OSCAR_CONTAINER:-} data=\${OSCAR_DATA_DIR:-}" >> "$STUB_DIR/sessions.log"
[ "\${SESSIONS_FAILS:-0}" = 1 ] && exit 1
if [ -f "$STUB_DIR/sessions" ]; then cat "$STUB_DIR/sessions"; else echo "ok - 0 0"; fi
[ "\${SESSIONS_FAILS:-0}" = after ] && exit 1
exit 0
`;

// fail2ban-client (#1818): asked for its jail "sshd" and for nothing else. It
// prints what a test wrote, or refuses in the words a test gave it, on the
// output fail2ban itself uses for them (its error output), with its status.
const FAIL2BAN_STUB = `#!/usr/bin/env bash
printf '%s\\n' "$(basename "$0") $*" >> "$STUB_DIR/commands.log"
if [ "$*" != "status sshd" ]; then echo "fail2ban-client stub: not a read: $*" >> "$STUB_DIR/not-a-read.log"; exit 1; fi
if [ -f "$STUB_DIR/fail2ban-refuses" ]; then
  if [ "\${FAIL2BAN_SAYS_ON:-stderr}" = stdout ]; then cat "$STUB_DIR/fail2ban-refuses"; else cat "$STUB_DIR/fail2ban-refuses" >&2; fi
  exit 255
fi
cat "$STUB_DIR/fail2ban"
`;
// ps, asked when fail2ban's server was started, and nothing else.
const PS_STUB = `#!/usr/bin/env bash
printf '%s\\n' "$(basename "$0") $*" >> "$STUB_DIR/commands.log"
if [ "$*" != "-C fail2ban-server -o lstart=" ]; then echo "ps stub: not a read: $*" >> "$STUB_DIR/not-a-read.log"; exit 1; fi
[ -f "$STUB_DIR/fail2ban-started" ] || exit 1
cat "$STUB_DIR/fail2ban-started"
`;
// What "fail2ban-client status sshd" prints (fail2ban 1.0.2), its values after a tab.
const jailOf = (failed, banned, list = '') => [
  'Status for the jail: sshd', '|- Filter', '|  |- Currently failed:\t1', `|  |- Total failed:\t${failed}`,
  '|  `- Journal matches:\t_SYSTEMD_UNIT=sshd.service + _COMM=sshd', '`- Actions', `   |- Currently banned:\t${list ? list.split(' ').length : 0}`,
  `   |- Total banned:\t${banned}`, `   \`- Banned IP list:\t${list}`,
];
// When the stand-in's fail2ban was started, as ps writes it and as an instant.
const F2B_STARTED = 'Mon Dec 14 04:00:00 2026';
const F2B_STARTED_AT = '2026-12-14T04:00:00Z';
const F2B_STARTED_S = Date.parse(F2B_STARTED_AT) / 1000;

const SSHD = ['port 22', 'permitrootlogin without-password', 'pubkeyauthentication yes', 'passwordauthentication no', 'kbdinteractiveauthentication no', 'usepam yes'];
const UFW = ['Status: active', 'Logging: on (low)', 'Default: deny (incoming), allow (outgoing), deny (routed)', 'New profiles: skip', '', 'To                         Action      From', '22/tcp                     ALLOW IN    Anywhere'];
const NGINX_MAIN = ['user www-data;', 'events { worker_connections 768; }', 'http {', '    sendfile on;', '    gzip on;', '    include /etc/nginx/conf.d/*.conf;', '    include /etc/nginx/sites-enabled/*;', '}'];
const SITE = fs.readFileSync(path.join(REPO_ROOT, 'OSCAR_Deploy', 'nginx', 'oscar.conf.example'), 'utf8');
// What "nginx -T" prints: each file under a line that names it.
const nginxOf = (...files) => files.map(([name, body]) => `# configuration file /etc/nginx/${name}:\n${body}\n`).join('\n');
const siteOf = (...lines) => ['server {', '    listen 443 ssl;', '    server_name oscar.example.org;', ...lines.map((l) => `    ${l}`), '}'].join('\n');
const XFF = 'proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;';
const PASS = 'proxy_pass http://127.0.0.1:3001;';

describe('oscar-host-check.sh, run', () => {
  jest.setTimeout(180000);
  let template; let root; let repo; let stub; let dataDir; let amDir; let sbin; let backupLib;
  const sh = (p) => p.split(path.sep).join('/');
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'init.defaultBranch=main', '-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const put = (file, body) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, body); };
  const stubFile = (name, body) => put(path.join(stub, name), Array.isArray(body) ? `${body.join('\n')}\n` : body);
  const container = (name, image, extra = {}) => {
    put(path.join(stub, 'c', name, 'image'), `${image}\n`);
    for (const [key, value] of Object.entries(extra)) put(path.join(stub, 'c', name, key), `${value}\n`);
  };
  const noContainer = (name) => fs.rmSync(path.join(stub, 'c', name), { recursive: true, force: true });
  const journal = (...lines) => stubFile('journal', lines);
  const deployed = (digest) => `deployed ${IMAGE}@${digest}: oscar is healthy (after 5 s)`;

  beforeAll(() => {
    if (!hasBash) return;
    template = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-hc-template-'));
    const seed = path.join(template, 'repo');
    put(path.join(seed, '.gitignore'), 'OSCAR_Deploy/data/\nOSCAR_Deploy/.env\n');
    put(path.join(seed, 'compatibility.json'), '{\n  "current_release": "2026.700",\n  "releases": []\n}\n');
    put(path.join(seed, 'Bruno_Collection', 'VERSION'), 'OTST_V2.0.1\n');
    put(path.join(seed, 'OSCAR_Deploy', 'docker-compose.yml'), 'services: {}\n');
    for (const name of ['refresh-collection.sh', 'oscar-autoheal.sh', 'oscar-host-check.sh', 'oscar-backup.sh', 'oscar-backup-status.sh']) {
      put(path.join(seed, 'OSCAR_Deploy', 'scripts', name), fs.readFileSync(path.join(SCRIPTS, name)));
    }
    // The stand-in of oscar-run-destinations is the checkout's own, so that the installed copy is the checkout's.
    put(path.join(seed, 'OSCAR_Deploy', 'scripts', 'oscar-run-destinations.sh'), DESTINATIONS_STUB);
    put(path.join(seed, 'OSCAR_Deploy', 'scripts', 'oscar-ssh-sessions.sh'), SESSIONS_STUB);
    git(seed, 'init', '-q');
    git(seed, 'add', '-A');
    git(seed, 'commit', '-q', '-m', 'release 2026.700');
    git(seed, 'tag', 'release-2026.700');
    git(seed, 'tag', 'server-v1.11.600');
    const bin = path.join(template, 'bin');
    put(path.join(bin, 'docker'), DOCKER_STUB);
    put(path.join(bin, 'nginx'), fileStub('nginx.conf', 'NGINX_FAILS'));
    put(path.join(bin, 'sshd'), fileStub('sshd', 'SSHD_FAILS'));
    put(path.join(bin, 'ufw'), fileStub('ufw', 'UFW_FAILS'));
    put(path.join(bin, 'journalctl'), fileStub('journal', 'JOURNAL_FAILS'));
    put(path.join(bin, 'fail2ban-client'), FAIL2BAN_STUB);
    put(path.join(bin, 'ps'), PS_STUB);
    for (const name of fs.readdirSync(bin)) fs.chmodSync(path.join(bin, name), 0o755);
  });
  afterAll(() => { if (template) fs.rmSync(template, { recursive: true, force: true }); });

  // A machine as the release published it.
  beforeEach(() => {
    if (!hasBash) return;
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-hc-'));
    fs.cpSync(template, root, { recursive: true });
    repo = path.join(root, 'repo');
    stub = path.join(root, 'stub');
    dataDir = path.join(repo, 'OSCAR_Deploy', 'data');
    amDir = path.join(root, 'am');
    sbin = path.join(root, 'sbin');
    backupLib = path.join(root, 'backup-lib');
    fs.mkdirSync(dataDir, { recursive: true });
    put(path.join(repo, 'OSCAR_Deploy', '.env'), `OSCAR_NOTE=kept-out-of-the-result\nOSCAR_IMAGE_DIGEST=${D_RUN}\nOSCAR_TZ=Europe/Paris\n`);
    const installed = { 'oscar-refresh-collection': 'refresh-collection.sh', 'oscar-autoheal': 'oscar-autoheal.sh', 'oscar-host-check': 'oscar-host-check.sh' };
    for (const [name, source] of Object.entries(installed)) put(path.join(sbin, name), fs.readFileSync(path.join(SCRIPTS, source)));
    put(path.join(sbin, 'oscar-run-destinations'), DESTINATIONS_STUB);
    fs.chmodSync(path.join(sbin, 'oscar-run-destinations'), 0o755);
    put(path.join(sbin, 'oscar-ssh-sessions'), SESSIONS_STUB);
    fs.chmodSync(path.join(sbin, 'oscar-ssh-sessions'), 0o755);
    stubFile('fail2ban', jailOf(7, 2));
    stubFile('fail2ban-started', `${F2B_STARTED}\n`);
    for (const name of ['oscar-backup.sh', 'oscar-backup-status.sh']) put(path.join(backupLib, name), fs.readFileSync(path.join(SCRIPTS, name)));
    put(path.join(amDir, 'alertmanager.yml'), '# Auto-generated by OSCAR (do not edit by hand — changes will be overwritten).\nglobal:\n  resolve_timeout: 5m\n');
    stubFile('project', 'oscar_deploy\n');
    stubFile('config_files', `${sh(path.join(repo, 'OSCAR_Deploy', 'docker-compose.yml'))},${sh(path.join(repo, 'OSCAR_Deploy', 'docker-compose.metrics.yml'))}\n`);
    stubFile('working_dir', `${sh(path.join(repo, 'OSCAR_Deploy'))}\n`);
    stubFile('compose-images', [`${IMAGE}@${D_RUN}`, `prom/prometheus:v3.17.0@${D_PROM}`, `grafana/loki:3.7.11@${D_LOKI}`, `prom/alertmanager:v0.35.1@${D_AM}`]);
    container('oscar', `${IMAGE}@${D_RUN}`, { data: sh(dataDir) });
    container('oscar-runner', `${IMAGE}@${D_RUN}`);
    container('oscar-prometheus', `prom/prometheus:v3.17.0@${D_PROM}`);
    container('oscar-loki', `grafana/loki:3.7.11@${D_LOKI}`);
    container('oscar-alertmanager', `prom/alertmanager:v0.35.1@${D_AM}`, { am: sh(amDir) });
    stubFile('nginx.conf', nginxOf(['nginx.conf', NGINX_MAIN.join('\n')], ['sites-enabled/oscar', SITE]));
    stubFile('sshd', SSHD);
    stubFile('ufw', UFW);
    journal('moved 1111 → 2222 (release-2026.699; changed: x)', deployed(D_OTHER), 'moved 2222 → 3333 (release-2026.700; changed: y)', deployed(D_RUN), `images of ${IMAGE}: 1 removed, 2 kept`);
  });
  afterEach(() => { if (root) fs.rmSync(root, { recursive: true, force: true }); });

  const resultFile = () => path.join(dataDir, 'host-check.json');
  // The stand-in machine's environment: its commands first in PATH, and none
  // of the check's own settings but those a test gives.
  function envOf(extraEnv = {}) {
    // The machine's clock is read in UTC unless a test gives it another zone.
    const env = { ...process.env, TZ: 'UTC', PATH: `${path.join(root, 'bin')}${path.delimiter}${process.env.PATH}`, STUB_DIR: sh(stub), OSCAR_HOST_CHECK_SBIN: sh(sbin), OSCAR_HOST_CHECK_BACKUP_LIB: sh(backupLib), ...extraEnv };
    for (const name of ['OSCAR_REPO', 'OSCAR_DATA_DIR', 'OSCAR_CONTAINER', 'OSCAR_APP_PORT', 'OSCAR_HOST_CHECK_SKIP']) if (!(name in extraEnv)) delete env[name];
    return env;
  }
  // What a pass left: its result, as the server would read it.
  function resultOf(r) {
    let result = null;
    try { result = JSON.parse(fs.readFileSync(resultFile(), 'utf8')); } catch { /* none written */ }
    const lines = result ? Object.fromEntries(result.lines.map((l) => [l.id, l])) : {};
    return { code: r.status, out: `${r.stdout}${r.stderr}`, stdout: r.stdout, result, lines };
  }
  function check(extraEnv = {}, args = []) {
    return resultOf(spawnSync('bash', [sh(SCRIPT), ...args], { encoding: 'utf8', env: envOf(extraEnv) }));
  }
  const stateOf = (r) => Object.fromEntries(H.LINES.map((id) => [id, r.lines[id] ? r.lines[id].state : 'none']));
  const ALL_OK = Object.fromEntries(H.LINES.map((id) => [id, 'ok']));
  const only = (id, state) => ({ ...ALL_OK, [id]: state });
  const log = (name) => (fs.existsSync(path.join(stub, name)) ? fs.readFileSync(path.join(stub, name), 'utf8').trim().split('\n') : []);

  // ── A machine as published ────────────────────────────────────────────────
  bashTest('a machine as the release published it: eleven lines, all ok, the result written where the server reads it', () => {
    const r = check();
    expect(r.out).not.toMatch(/differs|unknown/);
    expect(r.code).toBe(0);
    expect(stateOf(r)).toEqual(ALL_OK);
    expect(H.LINES).toHaveLength(11);
    const instant = expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    expect(r.result).toEqual({
      format: 3, checked_at: instant, release: 'release-2026.700',
      // #1818, at a first pass: what fail2ban counted since its start, the
      // sessions of the last day, and fail2ban's totals for the next pass.
      ssh_attempts: { since: F2B_STARTED_AT, refused: 7, banned: 2 },
      ssh_sessions: { since: instant, persons: 0, promotions: 0 },
      fail2ban_totals: { started: F2B_STARTED_S, failed: 7, banned: 2 },
      lines: H.LINES.map((id) => ({ id, state: 'ok', codes: [], names: [], count: null })),
    });
    expect(Date.parse(r.result.checked_at) - Date.parse(r.result.ssh_sessions.since)).toBe(86400000);
    expect(Math.abs(Date.parse(r.result.checked_at) - Date.now())).toBeLessThan(120000);
    expect(r.stdout.trim().split('\n').map((l) => l.trim().split(/\s+/))).toEqual(H.LINES.map((id) => ['ok', id]));
  });

  // ── From a terminal (#1680) ───────────────────────────────────────────────
  // bash writes the height of the window in LINES, and its width in COLUMNS,
  // after each command it starts, when its error output is a terminal (the
  // "checkwinsize" option, on by default in a script too since bash 5.0). The
  // check kept its lines in a variable called LINES: a pass made by hand
  // lost them between the checks and the lines it prints, ended on "unbound
  // variable" and wrote no result. The timer, and every other test here, runs
  // it without a terminal. util-linux's "script" gives one (Linux only); the
  // window's size is set there, since a terminal made without one has none.
  const IN_TERMINAL = 'stty rows 31 cols 97 && ';
  const terminal = (command, env) => spawnSync('script', ['-qec', `${IN_TERMINAL}${command}`, '/dev/null'], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] });
  const hasTerminal = process.platform === 'linux' && spawnSync('script', ['--version'], { encoding: 'utf8' }).status === 0;
  const terminalTest = hasTerminal ? test : test.skip;
  const shown = (r) => `${r.stdout}${r.stderr}`.replaceAll('\r', '');

  test('on Linux the tool that gives a terminal is there: the two tests below are not left out unseen', () => {
    if (process.platform === 'linux') expect(hasTerminal).toBe(true);
  });

  terminalTest('in that terminal bash does replace LINES and COLUMNS: without this the next test would show nothing', () => {
    const r = terminal(`bash -c 'LINES="a b"; COLUMNS="c d"; /bin/true; echo "[$LINES][$COLUMNS]"'`, envOf());
    expect(shown(r).trim()).toBe('[31][97]');
    expect(r.status).toBe(0);
  });

  terminalTest('a pass made by hand from a terminal: the same eleven lines, all ok, and the result written', () => {
    const r = terminal('exec bash "$HOST_CHECK_UNDER_TEST"', envOf({ HOST_CHECK_UNDER_TEST: sh(SCRIPT) }));
    const out = shown(r);
    expect(out).not.toMatch(/unbound variable|command not found/);
    expect(r.status).toBe(0);
    // The terminal gives both outputs as one: the lines of the pass are those that start with a state.
    const said = out.split('\n').map((l) => l.trim()).filter((l) => /^(ok|differs|unknown|skipped)\s/.test(l));
    expect(said.map((l) => l.split(/\s+/))).toEqual(H.LINES.map((id) => ['ok', id]));
    const left = resultOf(r);
    expect(stateOf(left)).toEqual(ALL_OK);
    expect(Math.abs(Date.parse(left.result.checked_at) - Date.now())).toBeLessThan(120000);
  });

  terminalTest('from a terminal a difference is still reported under its line', () => {
    fs.writeFileSync(path.join(repo, 'left-behind.txt'), 'x\n');
    const r = terminal('exec bash "$HOST_CHECK_UNDER_TEST"', envOf({ HOST_CHECK_UNDER_TEST: sh(SCRIPT) }));
    expect(shown(r)).not.toMatch(/unbound variable/);
    const left = resultOf(r);
    expect(stateOf(left)).toEqual(only('checkout', 'differs'));
    expect(left.lines.checkout).toMatchObject({ codes: ['files_changed'], count: 1 });
  });

  bashTest('the server reads that result as the script wrote it', () => {
    check();
    const view = H.readHostCheck({ file: resultFile() });
    expect(view).toMatchObject({ state: 'reported', stale: false, release: 'release-2026.700', counts: { ok: H.LINES.length, differs: 0, unknown: 0, skipped: 0 } });
    // #1818: what was counted, as the script wrote it; fail2ban's totals are the script's own.
    expect(view.ssh_attempts).toEqual({ since: F2B_STARTED_AT, refused: 7, banned: 2 });
    expect(view.ssh_sessions).toEqual({ since: expect.any(String), persons: 0, promotions: 0 });
    expect(view).not.toHaveProperty('fail2ban_totals');
    fs.writeFileSync(path.join(repo, 'compatibility.json'), '{ "current_release": "2026.700", "edited": true }\n');
    container('oscar-loki', `grafana/loki:3.7.10@${D_LOKI_OLD}`);
    stubFile('sshd', SSHD.map((l) => l.replace('passwordauthentication no', 'passwordauthentication yes')));
    const r = check({ OSCAR_HOST_CHECK_SKIP: 'firewall' });
    const again = H.readHostCheck({ file: resultFile() });
    // Nothing the script wrote is unknown to the server: the two say the same.
    expect(again.lines).toEqual(r.result.lines);
    expect(again.counts).toEqual({ ok: H.LINES.length - 4, differs: 3, unknown: 0, skipped: 1 });
  });

  bashTest('it asks docker to read only, and leaves the machine as it was', () => {
    const listing = () => {
      const found = {};
      const walk = (folder) => {
        for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
          const full = path.join(folder, entry.name);
          const name = sh(path.relative(root, full));
          if (['stub/docker.log', 'stub/commands.log', 'stub/destinations.log', 'stub/sessions.log', 'repo/OSCAR_Deploy/data/host-check.json'].includes(name)) continue;
          if (entry.isDirectory()) walk(full);
          else found[name] = `${crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex')} ${fs.statSync(full).mtimeMs}`;
        }
      };
      walk(root);
      return found;
    };
    const before = listing();
    const r = check();
    expect(r.code).toBe(0);
    expect(listing()).toEqual(before);
    expect(log('not-a-read.log')).toEqual([]);
    for (const call of log('docker.log')) expect(call).toMatch(/^(inspect |ps --all |compose .* config --images$)/);
    // #1685: the one other tool it starts is asked to check, nothing else.
    expect(log('destinations.log').map((call) => call.split(' ').slice(0, 2).join(' '))).toEqual(['oscar-run-destinations check']);
    // #1818: and the tool that reads the sessions, asked to say how it is.
    expect(log('sessions.log').map((call) => call.split(' ').slice(0, 2).join(' '))).toEqual(['oscar-ssh-sessions check']);
    expect(log('commands.log').sort()).toEqual(['fail2ban-client status sshd', 'journalctl -t oscar-deploy -o cat --no-pager', 'nginx -T', 'ps -C fail2ban-server -o lstart=', 'sshd -T', 'ufw status verbose']);
    expect(fs.readdirSync(dataDir)).toEqual(['host-check.json']);
    // Read by the server, which is not root: everyone may read it, its owner alone writes it.
    if (process.platform !== 'win32') expect(fs.statSync(resultFile()).mode & 0o777).toBe(0o644);
  });

  bashTest('nothing it prints or writes holds a path, a value of .env or the digest', () => {
    const r = check();
    const written = fs.readFileSync(resultFile(), 'utf8');
    for (const word of ['kept-out-of-the-result', sh(root), 'OSCAR_NOTE', D_RUN, 'sha256', '/etc/', 'oscar_deploy']) {
      expect([word, written.includes(word), r.out.includes(word)]).toEqual([word, false, false]);
    }
  });

  // ── image ─────────────────────────────────────────────────────────────────
  bashTest('image: .env names another digest than the one in service', () => {
    put(path.join(repo, 'OSCAR_Deploy', '.env'), `OSCAR_IMAGE_DIGEST=${D_OTHER}\n`);
    stubFile('compose-images', [`${IMAGE}@${D_OTHER}`, `${IMAGE}@${D_RUN}`, `prom/prometheus:v3.17.0@${D_PROM}`, `grafana/loki:3.7.11@${D_LOKI}`, `prom/alertmanager:v0.35.1@${D_AM}`]);
    const r = check();
    expect(stateOf(r)).toEqual(only('image', 'differs'));
    expect(r.lines.image.codes).toEqual(['server_runs_another_image']);
  });

  bashTest('image: the last OSCAR_IMAGE_DIGEST line of .env is the one read, as docker compose reads it', () => {
    put(path.join(repo, 'OSCAR_Deploy', '.env'), `OSCAR_IMAGE_DIGEST=${D_OTHER}\nX=1\nOSCAR_IMAGE_DIGEST=${D_RUN}\n`);
    expect(stateOf(check())).toEqual(ALL_OK);
  });

  bashTest('image: .env names no digest, or something that is not one', () => {
    for (const body of ['ENCRYPTION_KEY=x\n', 'OSCAR_IMAGE_DIGEST=\n', 'OSCAR_IMAGE_DIGEST=latest\n', `OSCAR_IMAGE_DIGEST=${D_RUN.toUpperCase()}\n`, `# OSCAR_IMAGE_DIGEST=${D_RUN}\n`,
      `OSCAR_IMAGE_DIGEST=sha256:${D_RUN.slice(7).toUpperCase()}\n`, `OSCAR_IMAGE_DIGEST=${D_RUN.slice(0, -1)}\n`, `OSCAR_IMAGE_DIGEST=${D_RUN}0\n`]) {
      put(path.join(repo, 'OSCAR_Deploy', '.env'), body);
      const r = check();
      expect([body, r.lines.image.state, r.lines.image.codes]).toEqual([body, 'differs', ['env_names_no_digest']]);
    }
  });

  bashTest('image: the server runs an image of another repository under the same digest', () => {
    container('oscar', `ghcr.io/someone-else/oscar-server@${D_RUN}`, { data: sh(dataDir) });
    container('oscar-runner', `ghcr.io/someone-else/oscar-server@${D_RUN}`);
    const r = check();
    expect(r.lines.image.state).toBe('differs');
    expect(r.lines.image.codes).toEqual(['server_runs_another_image', 'not_the_image_last_deployed']);
  });

  bashTest('image: the runner runs another image than the server; no runner is not a difference', () => {
    container('oscar-runner', `${IMAGE}@${D_OTHER}`);
    stubFile('compose-images', [`${IMAGE}@${D_RUN}`, `${IMAGE}@${D_OTHER}`, `prom/prometheus:v3.17.0@${D_PROM}`, `grafana/loki:3.7.11@${D_LOKI}`, `prom/alertmanager:v0.35.1@${D_AM}`]);
    const r = check();
    expect(stateOf(r)).toEqual(only('image', 'differs'));
    expect(r.lines.image.codes).toEqual(['runner_runs_another_image']);
    noContainer('oscar-runner');
    expect(stateOf(check())).toEqual(ALL_OK);
  });

  bashTest('image: the image in service is not the last one the deployment noted', () => {
    journal(deployed(D_RUN), 'moved 3333 → 4444 (release-2026.701; changed: z)', deployed(D_OTHER));
    const r = check();
    expect(stateOf(r)).toEqual(only('image', 'differs'));
    expect(r.lines.image.codes).toEqual(['not_the_image_last_deployed']);
  });

  bashTest('image: a journal that holds no deployment, or cannot be read, is not a difference', () => {
    journal('moved 1 → 2 (release-2026.700; changed: x)', `deployed something else@${D_OTHER}: oscar is healthy`, `note: deployed ${IMAGE}@${D_OTHER}: not at the start of the line`);
    expect(stateOf(check())).toEqual(ALL_OK);
    expect(stateOf(check({ JOURNAL_FAILS: '1' }))).toEqual(ALL_OK);
    fs.rmSync(path.join(stub, 'journal'));
    expect(stateOf(check())).toEqual(ALL_OK);
  });

  bashTest('image: a .env that cannot be read is "unknown", not a difference', () => {
    fs.rmSync(path.join(repo, 'OSCAR_Deploy', '.env'));
    const r = check();
    expect(r.lines.image).toMatchObject({ state: 'unknown', codes: ['env_not_read'] });
  });

  bashTest('image: a line that could not be read in part and differs in another part differs, and says both', () => {
    fs.rmSync(path.join(repo, 'OSCAR_Deploy', '.env'));
    container('oscar-runner', `${IMAGE}@${D_OTHER}`);
    const r = check();
    expect(r.lines.image).toMatchObject({ state: 'differs', codes: ['env_not_read', 'runner_runs_another_image'] });
  });

  bashTest('no server container: what hangs on it is "unknown", never "ok"; the rest is still checked', () => {
    noContainer('oscar');
    const r = check({ OSCAR_REPO: sh(repo), OSCAR_DATA_DIR: sh(dataDir) });
    expect(r.code).toBe(0);
    // #1818: no Alertmanager is found without it, so no e-mail of a session is sent.
    expect(stateOf(r)).toEqual({ ...ALL_OK, image: 'unknown', containers: 'unknown', alerting: 'skipped', sessions: 'differs' });
    expect(r.lines.image.codes).toEqual(['no_server_container']);
    expect(r.lines.containers.codes).toEqual(['no_compose_project']);
    expect(r.lines.sessions.codes).toEqual(['no_alertmanager']);
  });

  // ── checkout ──────────────────────────────────────────────────────────────
  bashTest('checkout: a file of the checkout changed, one added, one removed: each counts', () => {
    fs.appendFileSync(path.join(repo, 'Bruno_Collection', 'VERSION'), 'x\n');
    let r = check();
    expect(stateOf(r)).toEqual(only('checkout', 'differs'));
    expect(r.lines.checkout).toMatchObject({ codes: ['files_changed'], count: 1 });
    put(path.join(repo, 'Bruno_Collection', 'library-bruno', 'added.js'), 'x');
    put(path.join(repo, 'Bruno_Collection', 'library-bruno', 'more', 'added-too.js'), 'x');
    fs.rmSync(path.join(repo, 'OSCAR_Deploy', 'docker-compose.yml'));
    r = check();
    expect(r.lines.checkout).toMatchObject({ state: 'differs', codes: ['files_changed'], count: 4 });
    // The release is still the one the tag names.
    expect(r.result.release).toBe('release-2026.700');
  });

  bashTest('checkout: what git is told to leave out (.env, data/) is not a change', () => {
    put(path.join(dataDir, 'oscar.db'), 'x');
    put(path.join(repo, 'OSCAR_Deploy', '.env'), `OSCAR_IMAGE_DIGEST=${D_RUN}\nADDED=1\n`);
    expect(stateOf(check())).toEqual(ALL_OK);
  });

  bashTest('checkout: a commit after the release\'s tag is not the release', () => {
    put(path.join(repo, 'OSCAR_Deploy', 'note.txt'), 'x');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'after');
    const r = check();
    expect(r.lines.checkout).toMatchObject({ state: 'differs', codes: ['no_release_tag_at_head'], count: null });
    expect(r.result.release).toBeNull();
    // The installed scripts are still the checkout's.
    expect(r.lines.scripts.state).toBe('ok');
  });

  bashTest('checkout: a tag that is no release tag does not count as one', () => {
    put(path.join(repo, 'OSCAR_Deploy', 'note.txt'), 'x');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'after');
    for (const tag of ['server-v1.11.601', 'release-2026', 'release-2026.701-rc1', 'xrelease-2026.701']) git(repo, 'tag', tag);
    expect(check().lines.checkout.codes).toEqual(['no_release_tag_at_head']);
  });

  bashTest('checkout: at a release tag, but compatibility.json names another release', () => {
    put(path.join(repo, 'compatibility.json'), '{\n  "current_release": "2026.701",\n  "releases": []\n}\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'renamed');
    git(repo, 'tag', 'release-2026.800');
    const r = check();
    expect(r.lines.checkout).toMatchObject({ state: 'differs', codes: ['release_named_is_not_the_tag'], count: null });
    expect(r.result.release).toBe('release-2026.800');
  });

  bashTest('checkout: a release whose name another\'s starts with is another release', () => {
    put(path.join(repo, 'compatibility.json'), '{\n  "current_release": "2026.70",\n  "releases": []\n}\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'renamed');
    git(repo, 'tag', 'release-2026.7000');
    const r = check();
    expect(r.lines.checkout).toMatchObject({ state: 'differs', codes: ['release_named_is_not_the_tag'] });
    expect(r.result.release).toBe('release-2026.7000');
  });

  bashTest('checkout: changes that git cannot read are "unknown"; with no release tag the line still differs', () => {
    fs.writeFileSync(path.join(repo, '.git', 'index'), 'not an index');
    let r = check();
    expect(r.lines.checkout).toMatchObject({ state: 'unknown', codes: ['changes_not_read'], count: null });
    expect(r.result.release).toBe('release-2026.700');
    git(repo, 'tag', '-d', 'release-2026.700');
    r = check();
    expect(r.lines.checkout).toMatchObject({ state: 'differs', codes: ['no_release_tag_at_head', 'changes_not_read'] });
  });

  bashTest('checkout: two release tags on the commit: the one compatibility.json names is the release', () => {
    git(repo, 'tag', 'release-2026.699');
    git(repo, 'tag', 'release-2026.1000');
    const r = check();
    expect(stateOf(r)).toEqual(ALL_OK);
    expect(r.result.release).toBe('release-2026.700');
  });

  bashTest('checkout: a folder that is no checkout is "unknown"', () => {
    fs.rmSync(path.join(repo, '.git'), { recursive: true, force: true });
    const r = check({ GIT_CEILING_DIRECTORIES: sh(root) });
    expect(r.lines.checkout).toMatchObject({ state: 'unknown', codes: ['not_a_checkout'] });
    expect(r.result.release).toBeNull();
  });

  // ── #1721: git reads the checkout as its owner ────────────────────────────
  // Stand-ins for a pass made by another user than the checkout's owner: id
  // says who makes the pass, setpriv notes what it is asked and runs the rest.
  function asAnotherUser({ setprivFails = false } = {}) {
    const bin = path.join(root, 'bin');
    put(path.join(bin, 'id'), '#!/usr/bin/env bash\n[ "$*" = "-u" ] || exit 1\necho 4242424242\n');
    put(path.join(bin, 'setpriv'), `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >> "$STUB_DIR/setpriv.log"\n${setprivFails ? 'exit 1\n' : ''}while [ $# -gt 0 ] && [ "$1" != env ]; do shift; done\nexec "$@"\n`);
    for (const name of ['id', 'setpriv']) fs.chmodSync(path.join(bin, name), 0o755);
  }
  const ownerOf = (dir) => spawnSync('bash', ['-c', 'stat -c %u:%g "$1"', 'bash', sh(dir)], { encoding: 'utf8' }).stdout.trim().split(':');

  bashTest('checkout: a pass made by another user than its owner reads it with git run as the owner', () => {
    asAnotherUser();
    const [uid, gid] = ownerOf(repo);
    const r = check();
    expect(stateOf(r)).toEqual(ALL_OK);
    expect(r.result.release).toBe('release-2026.700');
    const asOwner = `--reuid ${uid} --regid ${gid} --clear-groups env HOME=/nonexistent XDG_CONFIG_HOME=/nonexistent GIT_CONFIG_GLOBAL=/dev/null git --no-optional-locks -C ${sh(repo)} `;
    expect(log('setpriv.log').map((call) => (call.startsWith(asOwner) ? call.slice(asOwner.length) : call)))
      .toEqual(['rev-parse --is-inside-work-tree', 'tag --points-at HEAD', 'status --porcelain --untracked-files=all']);
  });

  bashTest('checkout: read as its owner, a changed file still counts', () => {
    asAnotherUser();
    fs.appendFileSync(path.join(repo, 'compatibility.json'), '\n');
    const r = check();
    expect(r.lines.checkout).toMatchObject({ state: 'differs', codes: ['files_changed'], count: 1 });
    expect(log('setpriv.log')).toHaveLength(3);
  });

  bashTest('checkout: a pass made by its owner runs git as it is', () => {
    const r = check();
    expect(stateOf(r)).toEqual(ALL_OK);
    expect(log('setpriv.log')).toEqual([]);
  });

  bashTest('checkout: where git cannot be run as the owner, the line is "unknown", never "ok"', () => {
    asAnotherUser({ setprivFails: true });
    const r = check();
    expect(r.lines.checkout).toMatchObject({ state: 'unknown', codes: ['not_a_checkout'] });
    expect(r.result.release).toBeNull();
    expect(log('setpriv.log')).toHaveLength(1);
  });

  // The same with nothing standing in for setpriv or id, where the tests are
  // root's: git itself notes who runs it.
  const rootWithSetpriv = hasBash && process.platform === 'linux' && process.getuid() === 0
    && spawnSync('bash', ['-c', 'command -v setpriv'], { encoding: 'utf8' }).status === 0;
  (rootWithSetpriv ? test : test.skip)('checkout: a pass made by root on a checkout of another user runs git as that user (run where the tests are root\'s)', () => {
    const OWNER = 54321;
    const realGit = spawnSync('bash', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
    const noted = path.join(root, 'git-users.log');
    put(noted, '');
    fs.chmodSync(noted, 0o666);
    put(path.join(root, 'bin', 'git'), `#!/usr/bin/env bash\nid -u >> "${sh(noted)}"\nexec "${realGit}" "$@"\n`);
    fs.chmodSync(path.join(root, 'bin', 'git'), 0o755);
    fs.chmodSync(root, 0o755);
    execFileSync('chown', ['-R', `${OWNER}:${OWNER}`, repo]);
    const r = check();
    expect(r.lines.checkout).toEqual({ id: 'checkout', state: 'ok', codes: [], names: [], count: null });
    expect(r.result.release).toBe('release-2026.700');
    expect(fs.readFileSync(noted, 'utf8').trim().split('\n')).toEqual([String(OWNER), String(OWNER), String(OWNER)]);
    // The result is root's own file, in a data folder that is the other user's.
    const written = fs.statSync(resultFile());
    expect([written.uid, written.mode & 0o777]).toEqual([0, 0o644]);
    expect(fs.readdirSync(dataDir)).toEqual(['host-check.json']);
  });

  // ── #1721: the result is made in a folder of the pass's own ──────────────
  // mktemp and mv as they are, noting what they are asked.
  function notingFileCommands() {
    for (const name of ['mktemp', 'mv']) {
      const real = spawnSync('bash', ['-c', `command -v ${name}`], { encoding: 'utf8' }).stdout.trim();
      put(path.join(root, 'bin', name), `#!/usr/bin/env bash\nprintf '%s\\n' "${name} $*" >> "$STUB_DIR/files.log"\nexec "${real}" "$@"\n`);
      fs.chmodSync(path.join(root, 'bin', name), 0o755);
    }
  }
  // Where the pass makes its folder: /run where the caller may write there, else the temporary folder.
  const workParent = () => spawnSync('bash', ['-c', 'if [ -d /run ] && [ -w /run ]; then printf /run; else printf %s "${TMPDIR:-/tmp}"; fi'], { encoding: 'utf8', env: envOf() }).stdout;
  const asPattern = (words) => words.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
  const gone = (place) => spawnSync('bash', ['-c', '[ -e "$1" ]', 'bash', place]).status === 1;

  bashTest('the result is made in a folder of the pass\'s own, outside the data folder, then moved into place and renamed', () => {
    notingFileCommands();
    const r = check();
    expect(r.code).toBe(0);
    const [made, moved, renamed, ...more] = log('files.log');
    expect(more).toEqual([]);
    const parent = workParent();
    expect(made).toBe(`mktemp -d ${parent}/oscar-host-check.XXXXXX`);
    expect(parent.startsWith(sh(repo))).toBe(false);
    if (process.platform === 'linux') expect(parent).toBe(process.getuid() === 0 ? '/run' : (process.env.TMPDIR || '/tmp'));
    const move = /^mv -fT (\S+)\/result (\S+)$/.exec(moved);
    expect([moved, Boolean(move)]).toEqual([moved, true]);
    const [, work, staged] = move;
    expect(work).toMatch(new RegExp(String.raw`^${asPattern(parent)}/oscar-host-check\.[A-Za-z0-9]{6}$`));
    expect(staged).toMatch(new RegExp(String.raw`^${asPattern(sh(dataDir))}/\.host-check\.[0-9]+$`));
    expect(renamed).toBe(`mv -fT ${staged} ${sh(resultFile())}`);
    // Nothing of the pass is left but its result.
    expect(fs.readdirSync(dataDir)).toEqual(['host-check.json']);
    expect(gone(work)).toBe(true);
    expect(r.result.lines.map((l) => l.id)).toEqual([...H.LINES]);
  });

  bashTest('a link under the result\'s name is replaced by the result; what it named is left as it was', () => {
    const elsewhere = path.join(root, 'elsewhere.json');
    put(elsewhere, 'kept\n');
    fs.symlinkSync(elsewhere, resultFile());
    const r = check();
    expect(r.code).toBe(0);
    expect(fs.lstatSync(resultFile()).isFile()).toBe(true);
    expect(fs.readFileSync(elsewhere, 'utf8')).toBe('kept\n');
    expect(stateOf(r)).toEqual(ALL_OK);
    expect(fs.readdirSync(dataDir)).toEqual(['host-check.json']);
  });

  bashTest('a result that cannot be put in place is said, and nothing of the pass is left', () => {
    notingFileCommands();
    put(path.join(resultFile(), 'kept'), 'a folder under the result\'s name\n');
    const r = spawnSync('bash', [sh(SCRIPT)], { encoding: 'utf8', env: envOf() });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('oscar-host-check: the result could not be written');
    expect(fs.readdirSync(dataDir)).toEqual(['host-check.json']);
    expect(fs.readdirSync(resultFile())).toEqual(['kept']);
    const work = /^mv -fT (\S+)\/result /.exec(log('files.log')[1])[1];
    expect(gone(work)).toBe(true);
  });

  // ── scripts ───────────────────────────────────────────────────────────────
  bashTest('scripts: an installed copy that is not the checkout\'s is named', () => {
    fs.appendFileSync(path.join(sbin, 'oscar-autoheal'), '\n# changed\n');
    let r = check();
    expect(stateOf(r)).toEqual(only('scripts', 'differs'));
    expect(r.lines.scripts).toMatchObject({ codes: ['installed_script_differs'], names: ['oscar-autoheal'] });
    fs.appendFileSync(path.join(sbin, 'oscar-refresh-collection'), '\n# changed\n');
    fs.appendFileSync(path.join(sbin, 'oscar-host-check'), '\n# changed\n');
    fs.appendFileSync(path.join(backupLib, 'oscar-backup.sh'), '\n# changed\n');
    // The two that are on a host only where they were installed (#1685, #1818).
    fs.appendFileSync(path.join(sbin, 'oscar-run-destinations'), '\n# changed\n');
    fs.appendFileSync(path.join(sbin, 'oscar-ssh-sessions'), '\n# changed\n');
    r = check();
    expect(r.lines.scripts.names).toEqual(['oscar-refresh-collection', 'oscar-autoheal', 'oscar-host-check', 'oscar-run-destinations', 'oscar-ssh-sessions', 'oscar-backup.sh']);
    expect(r.lines.scripts.codes).toEqual(['installed_script_differs']);
  });

  bashTest('scripts: a script installed for the backup that the checkout does not have is named too', () => {
    put(path.join(backupLib, 'left-there.sh'), '#!/bin/sh\n');
    const r = check();
    expect(r.lines.scripts).toMatchObject({ state: 'differs', names: ['left-there.sh'] });
  });

  bashTest('scripts: a script that is not installed is not a difference; none at all is "unknown"', () => {
    fs.rmSync(path.join(sbin, 'oscar-autoheal'));
    fs.rmSync(backupLib, { recursive: true, force: true });
    expect(stateOf(check())).toEqual(ALL_OK);
    fs.rmSync(sbin, { recursive: true, force: true });
    const r = check();
    expect(r.lines.scripts).toMatchObject({ state: 'unknown', codes: ['no_script_installed'], names: [] });
  });

  // ── containers ────────────────────────────────────────────────────────────
  bashTest('containers: a container on another image than the compose files name is named', () => {
    container('oscar-loki', `grafana/loki:3.7.10@${D_LOKI_OLD}`);
    const r = check();
    expect(stateOf(r)).toEqual(only('containers', 'differs'));
    expect(r.lines.containers).toMatchObject({ codes: ['container_image_differs'], names: ['oscar-loki'] });
  });

  bashTest('containers: the same digest under another tag, or under none, is the same image; another repository is not', () => {
    container('oscar-loki', `grafana/loki@${D_LOKI}`);
    container('oscar-prometheus', `prom/prometheus:latest@${D_PROM}`);
    expect(stateOf(check())).toEqual(ALL_OK);
    container('oscar-loki', `evil/loki:3.7.11@${D_LOKI}`);
    expect(check().lines.containers.names).toEqual(['oscar-loki']);
    // A name that is the end of the one asked for is another image too.
    container('oscar-loki', `loki@${D_LOKI}`);
    expect(check().lines.containers.names).toEqual(['oscar-loki']);
    // A registry with a port keeps its port: only a tag is left out.
    stubFile('compose-images', [`${IMAGE}@${D_RUN}`, `prom/prometheus:v3.17.0@${D_PROM}`, `registry.example:5000/loki:3.7.11@${D_LOKI}`, `prom/alertmanager:v0.35.1@${D_AM}`]);
    container('oscar-loki', `registry.example:5000/loki@${D_LOKI}`);
    expect(stateOf(check())).toEqual(ALL_OK);
    container('oscar-loki', `registry.example:5001/loki@${D_LOKI}`);
    expect(check().lines.containers.names).toEqual(['oscar-loki']);
  });

  bashTest('containers: an image named by a tag alone is compared as written', () => {
    stubFile('compose-images', [`${IMAGE}@${D_RUN}`, `prom/prometheus:v3.17.0@${D_PROM}`, 'grafana/loki:3.7.11', `prom/alertmanager:v0.35.1@${D_AM}`]);
    container('oscar-loki', 'grafana/loki:3.7.11');
    expect(stateOf(check())).toEqual(ALL_OK);
    container('oscar-loki', 'grafana/loki:3.7.10');
    expect(check().lines.containers.names).toEqual(['oscar-loki']);
  });

  bashTest('containers: a container of the project that the compose files do not name at all is named', () => {
    container('oscar-extra', `busybox:1.36@${D_OTHER}`);
    expect(check().lines.containers).toMatchObject({ state: 'differs', names: ['oscar-extra'] });
  });

  bashTest('containers: compose files that cannot be read, or containers that cannot be listed, are "unknown"', () => {
    expect(check({ COMPOSE_FAILS: '1' }).lines.containers).toMatchObject({ state: 'unknown', codes: ['compose_files_not_read'] });
    stubFile('compose-images', '\n');
    expect(check().lines.containers).toMatchObject({ state: 'unknown', codes: ['compose_files_not_read'] });
  });

  bashTest('containers: an older docker compose, which does not know every profile at once, is asked again without', () => {
    const r = check({ NO_PROFILE_STAR: '1' });
    expect(stateOf(r)).toEqual(ALL_OK);
    const asked = log('docker.log').filter((c) => c.startsWith('compose'));
    expect(asked).toHaveLength(2);
    expect(asked[0]).toContain(" --profile * config --images");
    expect(asked[1]).not.toContain('--profile');
    for (const call of asked) expect(call).toContain(`-f ${sh(path.join(repo, 'OSCAR_Deploy', 'docker-compose.yml'))} -f ${sh(path.join(repo, 'OSCAR_Deploy', 'docker-compose.metrics.yml'))} -p oscar_deploy`);
  });

  // ── proxy ─────────────────────────────────────────────────────────────────
  const proxyOf = (...files) => { stubFile('nginx.conf', nginxOf(['nginx.conf', NGINX_MAIN.join('\n')], ...files)); return check().lines.proxy; };

  bashTest('proxy: the example of the repository hands the caller\'s address to OSCAR', () => {
    expect(SITE).toContain('proxy_set_header   X-Forwarded-For $proxy_add_x_forwarded_for;');
    expect(proxyOf(['sites-enabled/oscar', SITE])).toMatchObject({ state: 'ok', codes: [], count: null });
  });

  bashTest('proxy: the block that hands requests to OSCAR sets other headers, and not the caller\'s address', () => {
    const site = siteOf('location / {', `    ${PASS}`, '    proxy_set_header Host $host;', '    proxy_set_header X-Forwarded-Proto https;', '}');
    expect(proxyOf(['sites-enabled/oscar', site])).toEqual({ id: 'proxy', state: 'differs', codes: ['no_forwarded_address'], names: [], count: 1 });
    // The example of the repository with that one line taken out.
    const without = SITE.split('\n').filter((l) => !l.includes('X-Forwarded-For $proxy_add_x_forwarded_for')).join('\n');
    expect(without).not.toBe(SITE);
    expect(proxyOf(['sites-enabled/oscar', without])).toMatchObject({ state: 'differs', codes: ['no_forwarded_address'] });
  });

  bashTest('proxy: a header that is emptied, commented out, or given a fixed value, is not the caller\'s address', () => {
    for (const line of ['proxy_set_header X-Forwarded-For "";', `# ${XFF}`, 'proxy_set_header X-Forwarded-For 10.0.0.1;', 'proxy_set_header X-Forwarded-For $http_x_forwarded_for;', 'proxy_set_header X-Forwarded-Host $proxy_add_x_forwarded_for;']) {
      const site = siteOf('location / {', `    ${PASS}`, '    proxy_set_header Host $host;', `    ${line}`, '}');
      expect([line, proxyOf(['sites-enabled/oscar', site]).state]).toEqual([line, 'differs']);
    }
  });

  bashTest('proxy: the address may be given in other ways nginx reads alike', () => {
    for (const line of [XFF, 'proxy_set_header X-Forwarded-For $remote_addr;', 'proxy_set_header   x-forwarded-for   "$proxy_add_x_forwarded_for" ;', `${XFF} # the caller's address`,
      'proxy_set_header X-Forwarded-For ${remote_addr};', 'proxy_set_header X-Forwarded-For "${proxy_add_x_forwarded_for}";']) {
      const site = siteOf('location / {', `    proxy_pass   http://localhost:3001;`, '    proxy_set_header Host $host;', `    ${line}`, '}');
      expect([line, proxyOf(['sites-enabled/oscar', site]).state]).toEqual([line, 'ok']);
    }
  });

  bashTest('proxy: a block with no header of its own takes them from the server, or from the level above the servers', () => {
    const bare = ['location / {', `    ${PASS}`, '}'];
    expect(proxyOf(['sites-enabled/oscar', siteOf(XFF, ...bare)]).state).toBe('ok');
    expect(proxyOf(['sites-enabled/oscar', siteOf('proxy_set_header Host $host;', ...bare)]).state).toBe('differs');
    expect(proxyOf(['sites-enabled/oscar', siteOf(...bare)]).state).toBe('differs');
    expect(proxyOf(['conf.d/proxy.conf', `proxy_set_header Host $host;\n${XFF}`], ['sites-enabled/oscar', siteOf(...bare)]).state).toBe('ok');
    // Given after the site's file is printed, it counts the same.
    expect(proxyOf(['sites-enabled/oscar', siteOf(...bare)], ['conf.d/zz.conf', XFF]).state).toBe('ok');
    expect(proxyOf(['conf.d/proxy.conf', 'proxy_set_header Host $host;'], ['sites-enabled/oscar', siteOf(...bare)]).state).toBe('differs');
  });

  bashTest('proxy: a block with a header of its own does not take the server\'s: nginx does not either', () => {
    const site = siteOf(XFF, 'location / {', `    ${PASS}`, '    proxy_set_header Host $host;', '}');
    expect(proxyOf(['sites-enabled/oscar', site]).state).toBe('differs');
    // A variable written with braces opens no block: the header it is in is the block's own.
    const braced = siteOf(XFF, 'location / {', `    ${PASS}`, '    proxy_set_header Host ${host};', '}');
    expect(proxyOf(['sites-enabled/oscar', braced]).state).toBe('differs');
    // Inside the block, a narrower block that sets nothing takes the block's.
    const nested = siteOf('location / {', '    proxy_set_header Host $host;', `    ${XFF}`, '    if ($request_method = POST) {', `        ${PASS}`, '    }', '}');
    expect(proxyOf(['sites-enabled/oscar', nested]).state).toBe('ok');
  });

  bashTest('proxy: every block that hands requests to OSCAR counts, in every server', () => {
    const good = ['location / {', `    ${PASS}`, `    ${XFF}`, '}'];
    const bad = ['location /v1/ {', `    ${PASS}`, '    proxy_set_header Host $host;', '}'];
    expect(proxyOf(['sites-enabled/oscar', siteOf(...good, ...bad)])).toMatchObject({ state: 'differs', count: 1 });
    expect(proxyOf(['sites-enabled/oscar', siteOf(...good)], ['sites-enabled/other', siteOf(...bad, ...bad.map((l) => l.replace('/v1/', '/v2/')))])).toMatchObject({ state: 'differs', count: 2 });
    expect(proxyOf(['sites-enabled/oscar', `${siteOf(...good)}\n${siteOf(...good)}`]).state).toBe('ok');
  });

  bashTest('proxy: blocks that go elsewhere, or to one path of OSCAR, are not held to it', () => {
    const app = ['location / {', `    ${PASS}`, `    ${XFF}`, '}'];
    const others = ['location /grafana/ {', '    proxy_pass http://127.0.0.1:3000;', '    proxy_set_header Host $host;', '}',
      'location = /auth/sso-check {', '    proxy_pass http://127.0.0.1:3001/v1/auth/sso-check;', '    proxy_set_header Content-Length "";', '}',
      'location /prometheus/ {', '    proxy_pass http://127.0.0.1:9090;', '}', 'location = /nothing { return 404; }'];
    expect(proxyOf(['sites-enabled/oscar', siteOf(...app, ...others)]).state).toBe('ok');
    // Braces that are no blocks: a variable, a quoted pattern, a comment.
    const braces = ['set $where "${scheme}://${host}";', 'location ~ "^/x{2,3}$" { return 404; }', 'location ~ "^/y}$" { return 404; }',
      "location ~ '^/z}$' { return 404; }", 'location ~ "^/w{$" { return 404; }', 'location ~ "^/v#" {', '    return 404;', '}', '# } a comment with a brace {', '# a comment with one brace }', ...app];
    expect(proxyOf(['sites-enabled/oscar', siteOf(...braces)]).state).toBe('ok');
    expect(proxyOf(['sites-enabled/oscar', siteOf(...braces, 'location /v1/ {', `    ${PASS}`, '    proxy_set_header Host $host;', '}')])).toMatchObject({ state: 'differs', count: 1 });
  });

  // The form of the repository's example since #1727: the server named in an
  // upstream block, which is what lets nginx keep its connections to it.
  const UPSTREAM = ['upstream oscar_server {', '    server 127.0.0.1:3001;', '    keepalive 16;', '}'].join('\n');
  const NAMED = 'proxy_pass http://oscar_server;';

  bashTest('proxy: a block that hands requests to an upstream block holding OSCAR\'s port is held to the rule too', () => {
    expect(SITE).toMatch(/^upstream oscar_server \{$/m);
    expect(SITE).toMatch(/^\s+proxy_pass\s+http:\/\/oscar_server;$/m);
    const good = siteOf('location / {', `    ${NAMED}`, `    ${XFF}`, '}');
    const bad = siteOf('location / {', `    ${NAMED}`, '    proxy_set_header Host $host;', '}');
    expect(proxyOf(['sites-enabled/oscar', `${UPSTREAM}\n${good}`])).toMatchObject({ state: 'ok', codes: [], count: null });
    expect(proxyOf(['sites-enabled/oscar', `${UPSTREAM}\n${bad}`])).toEqual({ id: 'proxy', state: 'differs', codes: ['no_forwarded_address'], names: [], count: 1 });
    // The upstream block may be in another file, printed before the site or after it.
    expect(proxyOf(['conf.d/upstream.conf', UPSTREAM], ['sites-enabled/oscar', bad]).state).toBe('differs');
    expect(proxyOf(['sites-enabled/oscar', bad], ['conf.d/zz.conf', UPSTREAM]).state).toBe('differs');
    expect(proxyOf(['sites-enabled/oscar', good], ['conf.d/zz.conf', UPSTREAM]).state).toBe('ok');
    // On one line, in capitals, with a parameter after the address, with a comment: nginx reads them alike.
    expect(proxyOf(['sites-enabled/oscar', `upstream OSCAR_Server { keepalive 4; server localhost:3001 max_fails=0; } # the server\n${bad}`]).state).toBe('differs');
    expect(proxyOf(['sites-enabled/oscar', `upstream oscar.server-1 {\n    keepalive 4;\n    server [::1]:3001;   # OSCAR\n}\n${bad.replace('oscar_server', 'oscar.server-1')}`]).state).toBe('differs');
    // Both forms in one site: each block counts.
    const both = siteOf('location / {', `    ${NAMED}`, '    proxy_set_header Host $host;', '}', 'location /v1/ {', `    ${PASS}`, '    proxy_set_header Host $host;', '}');
    expect(proxyOf(['sites-enabled/oscar', `${UPSTREAM}\n${both}`])).toMatchObject({ state: 'differs', count: 2 });
  });

  bashTest('proxy: an upstream block that goes elsewhere, another name, or one path through it, is not held to it', () => {
    const app = ['location / {', `    ${PASS}`, `    ${XFF}`, '}'];
    const named = (target) => ['location /x/ {', `    proxy_pass ${target};`, '    proxy_set_header Host $host;', '}'];
    // Another port, a longer port, another machine, a socket, a line that is commented out, the end of a line that is.
    for (const server of ['server 127.0.0.1:3000;', 'server 127.0.0.1:30010;', 'server 10.0.0.5:3001;', 'server unix:/run/oscar.sock;', '# server 127.0.0.1:3001;\n    server 127.0.0.1:9090;', 'server 127.0.0.1:9090; # before; server 127.0.0.1:3001;']) {
      const site = `upstream oscar_server {\n    ${server}\n}\n${siteOf(...app, ...named('http://oscar_server'))}`;
      expect([server, proxyOf(['sites-enabled/oscar', site]).state]).toEqual([server, 'ok']);
    }
    // A name that is not the block's: longer at either end, a host of that spelling with a port, and a character of the
    // block's name read as a regular expression's (a dot as "any character", a plus as "once or more").
    for (const [block, target] of [['oscar_server', 'http://oscar_server2'], ['oscar_server', 'http://my_oscar_server'], ['oscar_server', 'http://oscar_server:8080'],
      ['oscar.server', 'http://oscarxserver'], ['oscar+server', 'http://oscarrserver']]) {
      const site = `upstream ${block} {\n    server 127.0.0.1:3001;\n}\n${siteOf(...app, ...named(target))}`;
      expect([target, proxyOf(['sites-enabled/oscar', site]).state]).toEqual([target, 'ok']);
    }
    // One path of OSCAR through the block, as one path of its address.
    expect(proxyOf(['sites-enabled/oscar', `${UPSTREAM}\n${siteOf(...app, ...named('http://oscar_server/v1/auth/sso-check'))}`]).state).toBe('ok');
    // The same blocks are counted when the name is the block's.
    expect(proxyOf(['sites-enabled/oscar', `${UPSTREAM}\n${siteOf(...app, ...named('http://oscar_server'))}`])).toMatchObject({ state: 'differs', count: 1 });
    // Nothing else of the site goes to OSCAR: the line cannot say "ok".
    expect(proxyOf(['sites-enabled/oscar', `upstream oscar_server {\n    server 127.0.0.1:9090;\n}\n${siteOf(...named('http://oscar_server'))}`])).toMatchObject({ state: 'unknown', codes: ['no_proxy_block_found'] });
    // A block whose name holds another character is not read.
    expect(proxyOf(['sites-enabled/oscar', `upstream oscar+server {\n    server 127.0.0.1:3001;\n}\n${siteOf(...named('http://oscar+server'))}`])).toMatchObject({ state: 'unknown', codes: ['no_proxy_block_found'] });
  });

  bashTest('proxy: OSCAR on another port is looked for on that port', () => {
    const site = siteOf('location / {', '    proxy_pass http://127.0.0.1:3101;', '    proxy_set_header Host $host;', '}');
    stubFile('nginx.conf', nginxOf(['sites-enabled/oscar', site]));
    expect(check().lines.proxy).toMatchObject({ state: 'unknown', codes: ['no_proxy_block_found'] });
    expect(check({ OSCAR_APP_PORT: '3101' }).lines.proxy).toMatchObject({ state: 'differs', codes: ['no_forwarded_address'], count: 1 });
    // In an upstream block as well.
    stubFile('nginx.conf', nginxOf(['sites-enabled/oscar', `upstream oscar_server {\n    server 127.0.0.1:3101;\n}\n${siteOf('location / {', `    ${NAMED}`, '    proxy_set_header Host $host;', '}')}`]));
    expect(check().lines.proxy).toMatchObject({ state: 'unknown', codes: ['no_proxy_block_found'] });
    expect(check({ OSCAR_APP_PORT: '3101' }).lines.proxy).toMatchObject({ state: 'differs', codes: ['no_forwarded_address'], count: 1 });
    // 3001 is not found in 30010.
    stubFile('nginx.conf', nginxOf(['sites-enabled/oscar', siteOf('location / {', '    proxy_pass http://127.0.0.1:30010;', '}')]));
    expect(check().lines.proxy.codes).toEqual(['no_proxy_block_found']);
  });

  bashTest('proxy: no block for OSCAR, or nginx that does not answer, is "unknown"', () => {
    expect(proxyOf(['sites-enabled/default', siteOf('location / { return 404; }')])).toMatchObject({ state: 'unknown', codes: ['no_proxy_block_found'] });
    expect(check({ NGINX_FAILS: '1' }).lines.proxy).toMatchObject({ state: 'unknown', codes: ['proxy_not_read'] });
    stubFile('nginx.conf', '');
    expect(check().lines.proxy).toMatchObject({ state: 'unknown', codes: ['proxy_not_read'] });
  });

  // ── ssh ───────────────────────────────────────────────────────────────────
  const sshWith = (from, to) => { stubFile('sshd', SSHD.map((l) => (l === from ? to : l)).filter(Boolean)); return check().lines.ssh; };

  bashTest('ssh: passwords accepted', () => {
    const r = sshWith('passwordauthentication no', 'passwordauthentication yes');
    expect(r).toEqual({ id: 'ssh', state: 'differs', codes: ['passwords_accepted'], names: [], count: null });
    expect(sshWith('passwordauthentication no', '').codes).toEqual(['passwords_accepted']);
  });

  bashTest('ssh: keyboard-interactive sign-in accepted, under its present name or its former one', () => {
    expect(sshWith('kbdinteractiveauthentication no', 'kbdinteractiveauthentication yes').codes).toEqual(['keyboard_interactive_accepted']);
    expect(sshWith('kbdinteractiveauthentication no', 'challengeresponseauthentication yes').codes).toEqual(['keyboard_interactive_accepted']);
    expect(sshWith('kbdinteractiveauthentication no', 'challengeresponseauthentication no').state).toBe('ok');
    expect(sshWith('kbdinteractiveauthentication no', '').codes).toEqual(['keyboard_interactive_accepted']);
  });

  bashTest('ssh: root with a password; root with a key only, or not at all, is as wanted', () => {
    expect(sshWith('permitrootlogin without-password', 'permitrootlogin yes').codes).toEqual(['root_password_login']);
    expect(sshWith('permitrootlogin without-password', '').codes).toEqual(['root_password_login']);
    for (const value of ['no', 'prohibit-password', 'forced-commands-only', 'without-password']) {
      expect([value, sshWith('permitrootlogin without-password', `permitrootlogin ${value}`).state]).toEqual([value, 'ok']);
    }
  });

  bashTest('ssh: the three at once, and settings written in capitals', () => {
    stubFile('sshd', ['PasswordAuthentication YES', 'KbdInteractiveAuthentication Yes', 'PermitRootLogin Yes']);
    expect(check().lines.ssh.codes).toEqual(['passwords_accepted', 'keyboard_interactive_accepted', 'root_password_login']);
    stubFile('sshd', ['PasswordAuthentication No', 'KbdInteractiveAuthentication NO', 'PermitRootLogin Prohibit-Password']);
    expect(check().lines.ssh.state).toBe('ok');
  });

  bashTest('ssh: sshd that does not answer is "unknown"', () => {
    expect(check({ SSHD_FAILS: '1' }).lines.ssh).toMatchObject({ state: 'unknown', codes: ['ssh_not_read'] });
  });

  // ── firewall ──────────────────────────────────────────────────────────────
  bashTest('firewall: off', () => {
    stubFile('ufw', ['Status: inactive']);
    expect(check().lines.firewall).toEqual({ id: 'firewall', state: 'differs', codes: ['firewall_inactive'], names: [], count: null });
  });

  bashTest('firewall: on, but what comes in is let through by default', () => {
    stubFile('ufw', UFW.map((l) => l.replace('deny (incoming)', 'allow (incoming)')));
    expect(check().lines.firewall).toMatchObject({ state: 'differs', codes: ['incoming_not_denied'] });
    stubFile('ufw', UFW.map((l) => l.replace('deny (incoming)', 'reject (incoming)')));
    expect(check().lines.firewall.state).toBe('ok');
    stubFile('ufw', UFW.filter((l) => !l.startsWith('Default:')));
    expect(check().lines.firewall.codes).toEqual(['incoming_not_denied']);
  });

  bashTest('firewall: ufw that does not answer is "unknown"', () => {
    expect(check({ UFW_FAILS: '1' }).lines.firewall).toMatchObject({ state: 'unknown', codes: ['firewall_not_read'] });
  });

  // ── #1701: a text is looked through without a pipe ──────────────────────────
  // Piped to `grep -q` under pipefail, a text was "not found" when grep left
  // at its first match while the text was still being written: now and then
  // with a short text (a required job failed once on the firewall's line),
  // every time with a text longer than a pipe holds. These three give each of
  // the places such a text, with what is looked for in its first lines.
  const LONG = 300000;
  bashTest('#1701 firewall: a long answer whose first lines say "on" and "deny" is "ok"', () => {
    const rules = Array.from({ length: 6000 }, (_, i) => `${String(20000 + i).padEnd(27)}ALLOW IN    Anywhere                   # rule ${i}`);
    stubFile('ufw', [...UFW, ...rules]);
    expect(fs.statSync(path.join(stub, 'ufw')).size).toBeGreaterThan(LONG);
    expect(stateOf(check())).toEqual(ALL_OK);
  });

  bashTest('#1701 containers: among many images the compose files name, each container\'s own is found', () => {
    const others = Array.from({ length: 900 }, (_, i) => `registry.example/${'team/'.repeat(70)}image-${i}:1.0.0@${D_OTHER}`);
    stubFile('compose-images', [`${IMAGE}@${D_RUN}`, `prom/prometheus:v3.17.0@${D_PROM}`, `grafana/loki:3.7.11@${D_LOKI}`, `prom/alertmanager:v0.35.1@${D_AM}`, ...others]);
    expect(fs.statSync(path.join(stub, 'compose-images')).size).toBeGreaterThan(LONG);
    const r = check();
    expect(r.lines.containers).toMatchObject({ state: 'ok', names: [] });
    expect(stateOf(r)).toEqual(ALL_OK);
  });

  bashTest('#1701 checkout: among many release tags at the commit in place, the release named is found', () => {
    const head = git(repo, 'rev-parse', 'HEAD').trim();
    const refs = Array.from({ length: 16000 }, (_, i) => `create refs/tags/release-2026.${100000 + i} ${head}`);
    expect(refs.join('\n').length).toBeGreaterThan(LONG);
    execFileSync('git', ['update-ref', '--stdin'], { cwd: repo, input: `${refs.join('\n')}\n`, encoding: 'utf8' });
    const r = check();
    expect(stateOf(r)).toEqual(ALL_OK);
    expect(r.result.release).toBe('release-2026.700');
  });

  // ── alerting ──────────────────────────────────────────────────────────────
  bashTest('alerting: the file Alertmanager reads is not the one OSCAR writes', () => {
    put(path.join(amDir, 'alertmanager.yml'), 'route:\n  receiver: web.hook\n# Auto-generated by OSCAR\n');
    const r = check();
    expect(stateOf(r)).toEqual(only('alerting', 'differs'));
    expect(r.lines.alerting.codes).toEqual(['not_written_by_oscar']);
    put(path.join(amDir, 'alertmanager.yml'), '');
    expect(check().lines.alerting.codes).toEqual(['not_written_by_oscar']);
  });

  bashTest('alerting: OSCAR\'s file that sends nothing is still OSCAR\'s', () => {
    put(path.join(amDir, 'alertmanager.yml'), '# Auto-generated by OSCAR (do not edit by hand).\n# Sends nothing: no recipient is set.\n');
    expect(stateOf(check())).toEqual(ALL_OK);
  });

  bashTest('alerting: a file the server cannot write', () => {
    fs.chmodSync(path.join(amDir, 'alertmanager.yml'), 0o444);
    const r = check();
    fs.chmodSync(path.join(amDir, 'alertmanager.yml'), 0o644);
    expect(r.lines.alerting).toMatchObject({ state: 'differs', codes: ['not_writable_by_oscar'] });
  });

  bashTest('alerting: no Alertmanager on the host is "skipped"; a file that cannot be found is "unknown"', () => {
    fs.rmSync(path.join(amDir, 'alertmanager.yml'));
    expect(check().lines.alerting).toMatchObject({ state: 'unknown', codes: ['alerting_file_not_read'] });
    fs.rmSync(path.join(stub, 'c', 'oscar-alertmanager', 'am'));
    expect(check().lines.alerting).toMatchObject({ state: 'unknown', codes: ['alerting_file_not_read'] });
    noContainer('oscar-alertmanager');
    const r = check();
    expect(r.lines.alerting).toEqual({ id: 'alerting', state: 'skipped', codes: ['not_installed'], names: [], count: null });
    // #1818: the sessions are read, and nothing on this host sends their e-mail.
    expect(stateOf(r)).toEqual({ ...ALL_OK, alerting: 'skipped', sessions: 'differs' });
    expect(r.lines.sessions).toEqual({ id: 'sessions', state: 'differs', codes: ['no_alertmanager'], names: [], count: null });
  });

  // ── The host's own settings ───────────────────────────────────────────────
  bashTest('a line the host leaves out is "skipped", is not looked at, and the others are', () => {
    stubFile('ufw', ['Status: inactive']);
    stubFile('nginx.conf', '');
    const r = check({ OSCAR_HOST_CHECK_SKIP: 'proxy firewall' });
    expect(r.code).toBe(0);
    expect(stateOf(r)).toEqual({ ...ALL_OK, proxy: 'skipped', firewall: 'skipped' });
    expect(r.lines.proxy).toEqual({ id: 'proxy', state: 'skipped', codes: ['by_setting'], names: [], count: null });
    expect(log('commands.log').sort()).toEqual(['fail2ban-client status sshd', 'journalctl -t oscar-deploy -o cat --no-pager', 'ps -C fail2ban-server -o lstart=', 'sshd -T']);
  });

  bashTest('a setting it does not know is refused before anything is read or written', () => {
    for (const env of [{ OSCAR_HOST_CHECK_SKIP: 'everything' }, { OSCAR_HOST_CHECK_SKIP: 'ssh; rm -rf /' }, { OSCAR_HOST_CHECK_SKIP: 'ssh *' }, { OSCAR_APP_PORT: '3001;id' }, { OSCAR_APP_PORT: '' + '9'.repeat(6) },
      { OSCAR_CONTAINER: 'oscar --format x' }, { OSCAR_CONTAINER: '-oscar' }]) {
      const r = check(env);
      expect([JSON.stringify(env), r.code, r.out.includes('refused'), r.result]).toEqual([JSON.stringify(env), 2, true, null]);
    }
    expect(check({}, ['install']).code).toBe(2);
    expect(log('docker.log')).toEqual([]);
    expect(log('commands.log')).toEqual([]);
  });

  bashTest('another name for the server\'s container is followed, its runner with it', () => {
    container('oscar-two', `${IMAGE}@${D_RUN}`, { data: sh(dataDir) });
    container('oscar-two-runner', `${IMAGE}@${D_OTHER}`);
    stubFile('compose-images', [`${IMAGE}@${D_RUN}`, `${IMAGE}@${D_OTHER}`, `prom/prometheus:v3.17.0@${D_PROM}`, `grafana/loki:3.7.11@${D_LOKI}`, `prom/alertmanager:v0.35.1@${D_AM}`]);
    const r = check({ OSCAR_CONTAINER: 'oscar-two' });
    expect(r.lines.image.codes).toEqual(['runner_runs_another_image']);
  });

  // ── destinations (#1685) ──────────────────────────────────────────────────
  bashTest('destinations: the daily check asks oscar-run-destinations, with the container and the data folder it works on', () => {
    const r = check();
    expect(r.lines.destinations).toEqual({ id: 'destinations', state: 'ok', codes: [], names: [], count: null });
    expect(log('destinations.log')).toEqual([`oscar-run-destinations check container=oscar data=${sh(dataDir)}`]);
  });

  bashTest('destinations: not installed on this host, the line is left out and says why', () => {
    fs.rmSync(path.join(sbin, 'oscar-run-destinations'));
    const r = check();
    expect(stateOf(r)).toEqual(only('destinations', 'skipped'));
    expect(r.lines.destinations.codes).toEqual(['noting_not_installed']);
    stubFile('destinations', 'skipped not_installed 0\n');
    put(path.join(sbin, 'oscar-run-destinations'), DESTINATIONS_STUB);
    fs.chmodSync(path.join(sbin, 'oscar-run-destinations'), 0o755);
    expect(check().lines.destinations).toMatchObject({ state: 'skipped', codes: ['noting_not_installed'] });
  });

  bashTest('destinations: unknown destinations are a difference, with their number and never an address', () => {
    stubFile('destinations', 'differs unknown_destination 3 203.0.113.9 tcp 4444\n');
    const r = check();
    expect(stateOf(r)).toEqual(only('destinations', 'differs'));
    expect(r.lines.destinations).toEqual({ id: 'destinations', state: 'differs', codes: ['unknown_destination'], names: [], count: 3 });
    expect(fs.readFileSync(resultFile(), 'utf8')).not.toContain('203.0.113');
    expect(H.unknownDestinationsOf(H.readHostCheck({ file: resultFile() }))).toBe(3);
  });

  bashTest('destinations: each thing that could not be read is said in its own word', () => {
    for (const word of ['destinations_not_read', 'network_not_read', 'ipv6_not_noted', 'network_changed', 'known_not_read', 'nothing_noted']) {
      stubFile('destinations', `unknown ${word} 0\n`);
      const r = check();
      expect([word, r.lines.destinations.state, r.lines.destinations.codes, r.lines.destinations.count]).toEqual([word, 'unknown', [word], null]);
    }
  });

  bashTest('destinations: an answer that is none of its words, a count that is no number, or a tool that fails, is a result not read', () => {
    const answers = ['', 'ok', 'ok - 0 extra\n', 'differs unknown_destination many\n', 'differs unknown_destination 0\n', 'differs made_up 4\n', 'unknown made_up 0\n', 'fine - 0\n', 'ok unknown_destination 2\n', '{"state":"ok"}\n'];
    for (const answer of answers) {
      stubFile('destinations', answer);
      const r = check();
      const expected = answer === 'ok - 0 extra\n' ? ['ok', []] : ['unknown', ['destinations_not_read']];
      expect([answer, r.lines.destinations.state, r.lines.destinations.codes]).toEqual([answer, ...expected]);
    }
    fs.rmSync(path.join(stub, 'destinations'));
    const failed = check({ DESTINATIONS_FAILS: '1' });
    expect([failed.lines.destinations.state, failed.lines.destinations.codes]).toEqual(['unknown', ['destinations_not_read']]);
    expect(failed.code).toBe(0);
  });

  bashTest('destinations: left out by the host\'s setting, the tool is not asked', () => {
    const r = check({ OSCAR_HOST_CHECK_SKIP: 'destinations' });
    expect(r.lines.destinations).toMatchObject({ state: 'skipped', codes: ['by_setting'] });
    expect(log('destinations.log')).toEqual([]);
  });

  // ── sessions (#1818) ──────────────────────────────────────────────────────
  bashTest('sessions: the daily check asks oscar-ssh-sessions how it is, and what it read since the pass before', () => {
    const first = check();
    expect(first.lines.sessions).toEqual({ id: 'sessions', state: 'ok', codes: [], names: [], count: null });
    // At a first pass, since a day before it.
    const asked = log('sessions.log');
    expect(asked).toEqual([`oscar-ssh-sessions check ${Date.parse(first.result.checked_at) / 1000 - 86400} container=oscar data=${sh(dataDir)}`]);
    stubFile('sessions', 'ok - 3 14\n');
    const second = check();
    expect(second.lines.sessions.state).toBe('ok');
    expect(second.result.ssh_sessions).toEqual({ since: first.result.checked_at, persons: 3, promotions: 14 });
    expect(log('sessions.log')[1]).toBe(`oscar-ssh-sessions check ${Date.parse(first.result.checked_at) / 1000} container=oscar data=${sh(dataDir)}`);
    expect(second.out).not.toMatch(/\b14\b/);
  });

  bashTest('sessions: not installed on this host is a difference, and says what to install', () => {
    fs.rmSync(path.join(sbin, 'oscar-ssh-sessions'));
    const r = check();
    expect(stateOf(r)).toEqual(only('sessions', 'differs'));
    expect(r.lines.sessions).toEqual({ id: 'sessions', state: 'differs', codes: ['telling_not_installed'], names: [], count: null });
    expect(r.result.ssh_sessions).toBeNull();
    expect(log('sessions.log')).toEqual([]);
    // A copy that cannot be started is not an installed one.
    put(path.join(sbin, 'oscar-ssh-sessions'), SESSIONS_STUB);
    fs.chmodSync(path.join(sbin, 'oscar-ssh-sessions'), 0o644);
    if (process.platform !== 'win32') expect(check().lines.sessions.codes).toEqual(['telling_not_installed']);
  });

  bashTest('sessions: each thing the tool says is said in its own word, and nothing is counted then', () => {
    const words = [['differs', 'telling_not_installed'], ['differs', 'timer_not_active'], ['differs', 'sshd_not_logging'], ['differs', 'no_pass_lately'], ['differs', 'result_not_written'],
      ['unknown', 'journal_not_read'], ['unknown', 'sessions_not_read']];
    // Every word the server has for the line but the daily check's own, which the tool never says.
    expect(words.map(([, word]) => word).sort()).toEqual(H.CODES.sessions.filter((word) => word !== 'no_alertmanager').sort());
    for (const [state, word] of words) {
      stubFile('sessions', `${state} ${word} 5 6\n`);
      const r = check();
      expect([word, r.lines.sessions.state, r.lines.sessions.codes, r.lines.sessions.count, r.result.ssh_sessions]).toEqual([word, state, [word], null, null]);
      expect(stateOf(r)).toEqual(only('sessions', state));
    }
  });

  bashTest('sessions: an answer that is none of its words, a count that is no number, or a tool that fails, is a result not read: never "ok"', () => {
    for (const answer of ['', 'ok\n', 'ok - 1\n', 'ok - x 2\n', 'ok - 1 -2\n', 'ok - 1234567 2\n', 'ok timer_not_active 1 2\n', 'fine - 1 2\n', 'differs no_alertmanager 0 0\n', 'differs by_setting 0 0\n',
      'unknown timer_not_active 0 0\n', 'differs journal_not_read 0 0\n', 'ok - $(id) 2\n', 'ok - 1 2; id\n']) {
      stubFile('sessions', answer);
      const r = check();
      expect([answer, r.lines.sessions.state, r.lines.sessions.codes, r.result.ssh_sessions]).toEqual([answer, 'unknown', ['sessions_not_read'], null]);
    }
    fs.rmSync(path.join(stub, 'sessions'));
    const failed = check({ SESSIONS_FAILS: '1' });
    expect([failed.lines.sessions.state, failed.lines.sessions.codes, failed.result.ssh_sessions]).toEqual(['unknown', ['sessions_not_read'], null]);
    expect(failed.code).toBe(0);
    // A tool that ends badly is not believed, whatever it printed first.
    stubFile('sessions', 'ok - 1 2\n');
    const after = check({ SESSIONS_FAILS: 'after' });
    expect([after.lines.sessions.state, after.lines.sessions.codes, after.result.ssh_sessions]).toEqual(['unknown', ['sessions_not_read'], null]);
    // What follows two counts is not read.
    stubFile('sessions', 'ok - 1 2 extra words\n');
    expect(check().result.ssh_sessions).toMatchObject({ persons: 1, promotions: 2 });
  });

  bashTest('sessions: read and told on a host with no Alertmanager, the line says that no e-mail is sent, beside what the tool says', () => {
    noContainer('oscar-alertmanager');
    stubFile('sessions', 'ok - 2 1\n');
    const r = check();
    expect(r.lines.sessions).toEqual({ id: 'sessions', state: 'differs', codes: ['no_alertmanager'], names: [], count: null });
    // The sessions are counted all the same.
    expect(r.result.ssh_sessions).toMatchObject({ persons: 2, promotions: 1 });
    stubFile('sessions', 'differs timer_not_active 0 0\n');
    expect(check().lines.sessions.codes).toEqual(['timer_not_active', 'no_alertmanager']);
    // An alerting line the host leaves out says nothing of Alertmanager: the sessions line does not either.
    stubFile('sessions', 'ok - 0 0\n');
    expect(check({ OSCAR_HOST_CHECK_SKIP: 'alerting' }).lines.sessions.state).toBe('ok');
  });

  bashTest('sessions and fail2ban: left out by the host\'s setting, neither is asked and nothing is counted', () => {
    const r = check({ OSCAR_HOST_CHECK_SKIP: 'sessions fail2ban' });
    expect(stateOf(r)).toEqual({ ...ALL_OK, sessions: 'skipped', fail2ban: 'skipped' });
    expect(r.lines.sessions).toEqual({ id: 'sessions', state: 'skipped', codes: ['by_setting'], names: [], count: null });
    expect(r.lines.fail2ban).toEqual({ id: 'fail2ban', state: 'skipped', codes: ['by_setting'], names: [], count: null });
    expect(log('sessions.log')).toEqual([]);
    expect(log('commands.log').filter((call) => /^(fail2ban-client|ps) /.test(call))).toEqual([]);
    expect([r.result.ssh_attempts, r.result.ssh_sessions, r.result.fail2ban_totals]).toEqual([null, null, null]);
  });

  // ── fail2ban (#1818) ──────────────────────────────────────────────────────
  // A PATH of the stand-in machine on which fail2ban-client is not found,
  // whatever this machine has installed: each folder that holds one is
  // replaced by a folder of links to everything else it holds.
  function pathWithout(command) {
    const folders = [path.join(root, 'bin'), ...process.env.PATH.split(path.delimiter).filter(Boolean)];
    return folders.map((folder, i) => {
      if (!fs.existsSync(path.join(folder, command))) return folder;
      const links = path.join(root, `path-${i}`);
      fs.mkdirSync(links);
      for (const name of fs.readdirSync(folder)) if (name !== command) fs.symlinkSync(path.join(folder, name), path.join(links, name));
      return links;
    }).join(path.delimiter);
  }

  bashTest('fail2ban: not installed on this host is a difference; nothing is counted', () => {
    const r = check({ PATH: pathWithout('fail2ban-client') });
    expect(stateOf(r)).toEqual(only('fail2ban', 'differs'));
    expect(r.lines.fail2ban).toEqual({ id: 'fail2ban', state: 'differs', codes: ['fail2ban_not_installed'], names: [], count: null });
    expect([r.result.ssh_attempts, r.result.fail2ban_totals]).toEqual([null, null]);
    expect(log('commands.log').filter((call) => /^(fail2ban-client|ps) /.test(call))).toEqual([]);
  });

  bashTest('fail2ban: what it says when it does not answer for its jail is told apart by its own words, on either output', () => {
    const cases = [
      ['Failed to access socket path: /var/run/fail2ban/fail2ban.sock. Is fail2ban running?', 'differs', 'fail2ban_not_running'],
      ['Unable to contact server. Is it running?', 'differs', 'fail2ban_not_running'],
      ["Sorry but the jail 'sshd' does not exist", 'differs', 'no_sshd_jail'],
      ['Sorry but the jail sshd does not exist', 'differs', 'no_sshd_jail'],
      ['Permission denied to socket: /var/run/fail2ban/fail2ban.sock, (you must be root)', 'unknown', 'fail2ban_not_read'],
      ["Sorry but the jail 'recidive' does not exist", 'unknown', 'fail2ban_not_read'],
      ['', 'unknown', 'fail2ban_not_read'],
    ];
    for (const [said, state, word] of cases) {
      for (const output of ['stderr', 'stdout']) {
        stubFile('fail2ban-refuses', said ? `${said}\n` : '');
        const r = check({ FAIL2BAN_SAYS_ON: output });
        expect([said, output, r.lines.fail2ban.state, r.lines.fail2ban.codes]).toEqual([said, output, state, [word]]);
        expect(stateOf(r)).toEqual(only('fail2ban', state));
        expect([r.result.ssh_attempts, r.result.fail2ban_totals]).toEqual([null, null]);
        // Nothing fail2ban said is kept: the word, and no more.
        expect(fs.readFileSync(resultFile(), 'utf8')).not.toMatch(/socket|Sorry|Permission/);
      }
    }
  });

  bashTest('fail2ban: an answer that does not hold the jail\'s two totals is not read: never "ok"', () => {
    for (const answer of [
      ['Status for the jail: sshd'],
      jailOf(7, 2).filter((l) => !l.includes('Total banned')),
      jailOf(7, 2).filter((l) => !l.includes('Total failed')),
      jailOf('many', 2), jailOf(7, ''), jailOf('1234567890123', 2), jailOf('7 8', 2), jailOf('-7', 2).map((l) => l.replace('\t-7', '\t- 7')),
    ]) {
      stubFile('fail2ban', answer);
      const r = check();
      expect([answer.join('|'), r.lines.fail2ban.state, r.lines.fail2ban.codes]).toEqual([answer.join('|'), 'unknown', ['fail2ban_not_read']]);
      expect([r.result.ssh_attempts, r.result.fail2ban_totals]).toEqual([null, null]);
    }
  });

  bashTest('fail2ban: the addresses it lists are never kept, in the result or in what the pass prints', () => {
    stubFile('fail2ban', jailOf(41, 3, '203.0.113.9 198.51.100.77 2001:db8::9'));
    const r = check();
    expect(r.lines.fail2ban).toEqual({ id: 'fail2ban', state: 'ok', codes: [], names: [], count: null });
    expect(r.result.ssh_attempts).toEqual({ since: F2B_STARTED_AT, refused: 41, banned: 3 });
    for (const word of ['203.0.113.9', '198.51.100.77', '2001:db8', 'Banned', 'Journal']) {
      expect([word, fs.readFileSync(resultFile(), 'utf8').includes(word), r.out.includes(word)]).toEqual([word, false, false]);
    }
  });

  // What is counted since the pass before: fail2ban's totals count from its
  // start, and the result keeps them with that start for the next pass.
  bashTest('the attempts refused and the addresses banned: since the pass before, with the same fail2ban; else since its start', () => {
    const first = check();
    expect(first.result.ssh_attempts).toEqual({ since: F2B_STARTED_AT, refused: 7, banned: 2 });
    // The same fail2ban, which counted on: the difference, since the pass before.
    stubFile('fail2ban', jailOf(19, 3));
    const second = check();
    expect(second.result.ssh_attempts).toEqual({ since: first.result.checked_at, refused: 12, banned: 1 });
    expect(second.result.fail2ban_totals).toEqual({ started: F2B_STARTED_S, failed: 19, banned: 3 });
    // Nothing more since: zero, not the totals again.
    const third = check();
    expect(third.result.ssh_attempts).toEqual({ since: second.result.checked_at, refused: 0, banned: 0 });
    // fail2ban started again since (it counts from zero): its totals, since that start.
    stubFile('fail2ban', jailOf(4, 1));
    stubFile('fail2ban-started', 'Fri Dec 25 06:30:00 2026\n');
    const restarted = check();
    expect(restarted.result.ssh_attempts).toEqual({ since: '2026-12-25T06:30:00Z', refused: 4, banned: 1 });
    expect(restarted.result.fail2ban_totals).toEqual({ started: Date.parse('2026-12-25T06:30:00Z') / 1000, failed: 4, banned: 1 });
    // The same start and a total that went down: not a difference the check can count.
    stubFile('fail2ban', jailOf(3, 1));
    expect(check().result.ssh_attempts).toEqual({ since: '2026-12-25T06:30:00Z', refused: 3, banned: 1 });
    stubFile('fail2ban', jailOf(9, 0));
    expect(check().result.ssh_attempts).toEqual({ since: '2026-12-25T06:30:00Z', refused: 9, banned: 0 });
    // Started again, with totals already above those of the pass before: still its own totals, since its own start.
    stubFile('fail2ban', jailOf(40, 9));
    stubFile('fail2ban-started', 'Sat Dec 26 07:00:00 2026\n');
    expect(check().result.ssh_attempts).toEqual({ since: '2026-12-26T07:00:00Z', refused: 40, banned: 9 });
  });

  bashTest('the start of fail2ban that cannot be read: its totals are given, and said to be counted from no known instant', () => {
    fs.rmSync(path.join(stub, 'fail2ban-started'));
    const first = check();
    expect(first.lines.fail2ban.state).toBe('ok');
    expect(first.result.ssh_attempts).toEqual({ since: null, refused: 7, banned: 2 });
    expect(first.result.fail2ban_totals).toEqual({ started: 0, failed: 7, banned: 2 });
    // The pass after it: still the totals, never a difference between two fail2ban that may not be the same.
    stubFile('fail2ban', jailOf(9, 2));
    expect(check().result.ssh_attempts).toEqual({ since: null, refused: 9, banned: 2 });
    for (const said of ['', '   \n', 'not a date\n', 'Mon Dec 14 04:00:00 2026; id\n']) {
      stubFile('fail2ban-started', said);
      expect([said, check().result.ssh_attempts]).toEqual([said, { since: null, refused: 9, banned: 2 }]);
    }
    // The server says it as it is.
    expect(H.readHostCheck({ file: resultFile() }).ssh_attempts).toEqual({ since: null, refused: 9, banned: 2 });
  });

  bashTest('ps writes the start in the machine\'s own time, and it is read in that time', () => {
    stubFile('fail2ban-started', 'Mon Dec 14 05:00:00 2026\n');
    const r = check({ TZ: 'Europe/Paris' });
    expect(r.result.fail2ban_totals.started).toBe(F2B_STARTED_S);
    expect(r.result.ssh_attempts.since).toBe(F2B_STARTED_AT);
    expect(r.result.checked_at).toMatch(/Z$/);
    expect(Math.abs(Date.parse(r.result.checked_at) - Date.now())).toBeLessThan(120000);
  });

  bashTest('a pass in which fail2ban was not read keeps no totals: the pass after counts from its start again', () => {
    check();
    stubFile('fail2ban-refuses', 'Unable to contact server. Is it running?\n');
    expect(check().result.fail2ban_totals).toBeNull();
    fs.rmSync(path.join(stub, 'fail2ban-refuses'));
    stubFile('fail2ban', jailOf(30, 5));
    expect(check().result.ssh_attempts).toEqual({ since: F2B_STARTED_AT, refused: 30, banned: 5 });
  });

  bashTest('what the pass before left is read back as an instant and digits only: anything else is as no pass before', () => {
    const first = check();
    const written = fs.readFileSync(resultFile(), 'utf8');
    const with_ = (from, to) => { expect(written).toContain(from); fs.writeFileSync(resultFile(), written.replace(from, to)); };
    const totals = `"fail2ban_totals": { "started": ${F2B_STARTED_S}, "failed": 7, "banned": 2 },`;
    stubFile('fail2ban', jailOf(10, 2));
    const sinceStart = { since: F2B_STARTED_AT, refused: 10, banned: 2 };
    // Totals that are not three numbers written as the script writes them.
    for (const other of [`"fail2ban_totals": { "started": ${F2B_STARTED_S}, "failed": "7", "banned": 2 },`, `"fail2ban_totals": { "started": ${F2B_STARTED_S}, "failed": 7 },`,
      '"fail2ban_totals": null,', `"fail2ban_totals": { "started": ${F2B_STARTED_S}, "failed": $(id), "banned": 2 },`, `"fail2ban_totals": { "started": ${F2B_STARTED_S}, "failed": 5 1, "banned": 2 },`, `"fail2ban_totals": { "started": ${F2B_STARTED_S}, "failed": 1234567890123, "banned": 2 },`]) {
      with_(totals, other);
      expect([other, check().result.ssh_attempts]).toEqual([other, sinceStart]);
    }
    // An instant that is none: no pass before, so a day for the sessions and fail2ban's start for its totals.
    for (const other of ['"checked_at": "yesterday",', '"checked_at": "2026-12-31T05:10:00Z; id",', '"checked_at": "2026-13-45T99:99:99Z",', '"checked_at": "$(id)",']) {
      fs.rmSync(path.join(stub, 'sessions.log'), { force: true });
      with_(`"checked_at": "${first.result.checked_at}",`, other);
      const r = check();
      expect([other, r.result.ssh_attempts]).toEqual([other, sinceStart]);
      expect(Date.parse(r.result.checked_at) - Date.parse(r.result.ssh_sessions.since)).toBe(86400000);
      expect(log('sessions.log')).toHaveLength(1);
      expect(log('sessions.log')[0]).toMatch(/^oscar-ssh-sessions check \d{9,11} container=oscar /);
    }
    // A result that is a folder, or one that cannot be read, is no pass before either.
    fs.rmSync(resultFile());
    expect(check().result.ssh_attempts).toEqual(sinceStart);
    expect(fs.existsSync(path.join(root, 'id'))).toBe(false);
  });

  // ── The result ────────────────────────────────────────────────────────────
  bashTest('several lines at once: each says its own, and the pass ends well', () => {
    put(path.join(repo, 'OSCAR_Deploy', '.env'), `OSCAR_IMAGE_DIGEST=${D_OTHER}\n`);
    fs.appendFileSync(path.join(repo, 'compatibility.json'), '\n');
    fs.appendFileSync(path.join(sbin, 'oscar-refresh-collection'), '# x\n');
    container('oscar-loki', `grafana/loki:3.7.10@${D_LOKI_OLD}`);
    container('oscar-prometheus', `prom/prometheus:v3.16.0@${D_OTHER}`);
    stubFile('sshd', SSHD.map((l) => l.replace('passwordauthentication no', 'passwordauthentication yes')));
    stubFile('ufw', ['Status: inactive']);
    put(path.join(amDir, 'alertmanager.yml'), 'route: {}\n');
    stubFile('nginx.conf', nginxOf(['sites-enabled/oscar', siteOf('location / {', `    ${PASS}`, '    proxy_set_header Host $host;', '}')]));
    stubFile('destinations', 'differs unknown_destination 2\n');
    stubFile('sessions', 'differs timer_not_active 0 0\n');
    stubFile('fail2ban-refuses', "Sorry but the jail 'sshd' does not exist\n");
    const r = check();
    expect(r.code).toBe(0);
    expect(stateOf(r)).toEqual(Object.fromEntries(H.LINES.map((id) => [id, 'differs'])));
    expect(r.lines.containers.names).toEqual(['oscar-loki', 'oscar-prometheus']);
    expect(r.lines.checkout.count).toBe(1);
    expect(r.stdout).toMatch(/^differs\s+containers\s+container_image_differs \(oscar-loki oscar-prometheus\)$/m);
    expect(r.stdout).toMatch(/^differs\s+checkout\s+files_changed \[1\]$/m);
    expect(H.readHostCheck({ file: resultFile() }).counts).toEqual({ ok: 0, differs: H.LINES.length, unknown: 0, skipped: 0 });
    expect(r.stdout).toMatch(/^differs\s+destinations\s+unknown_destination \[2\]$/m);
  });

  bashTest('names: twelve at most, each once, and only plain words', () => {
    for (let i = 0; i < 15; i += 1) container(`oscar-extra-${String(i).padStart(2, '0')}`, `busybox:1@${D_OTHER}`);
    const r = check();
    expect(r.lines.containers.names).toHaveLength(12);
    expect(new Set(r.lines.containers.names).size).toBe(12);
    put(path.join(backupLib, 'a name with spaces.sh'), 'x');
    put(path.join(backupLib, 'plain.sh'), 'x');
    const again = check();
    expect(again.lines.scripts.names).toEqual(['plain.sh']);
    expect(again.code).toBe(0);
    expect(H.readHostCheck({ file: resultFile() }).state).toBe('reported');
  });

  bashTest('a result replaces the one before, whole', () => {
    container('oscar-loki', `grafana/loki:3.7.10@${D_LOKI_OLD}`);
    expect(check().lines.containers.state).toBe('differs');
    container('oscar-loki', `grafana/loki:3.7.11@${D_LOKI}`);
    const r = check();
    expect(stateOf(r)).toEqual(ALL_OK);
    expect(fs.readdirSync(dataDir)).toEqual(['host-check.json']);
  });

  bashTest('"show" prints the last result and looks at nothing', () => {
    expect(check({}, ['show']).stdout.trim()).toBe('no result yet');
    check();
    fs.rmSync(path.join(stub, 'commands.log'));
    const shown = check({}, ['show']);
    expect(shown.code).toBe(0);
    expect(JSON.parse(shown.stdout)).toEqual(shown.result);
    expect(log('commands.log')).toEqual([]);
  });

  bashTest('nowhere to write the result: the lines are printed, the pass says it could not write, and nothing is written', () => {
    fs.rmSync(path.join(stub, 'c', 'oscar', 'data'));
    const r = check();
    expect(r.code).toBe(1);
    expect(r.out).toContain('the result is not written');
    expect(r.stdout.trim().split('\n')).toHaveLength(H.LINES.length);
    expect(r.result).toBeNull();
    const elsewhere = check({ OSCAR_DATA_DIR: sh(path.join(root, 'no-such-folder')) });
    expect([elsewhere.code, elsewhere.result]).toEqual([1, null]);
    expect(check({ OSCAR_DATA_DIR: sh(path.join(root, 'no-such-folder')) }, ['show']).code).toBe(1);
  });

  bashTest('the checkout is found from the server\'s container, or where the setting says', () => {
    const copy = path.join(root, 'elsewhere');
    fs.cpSync(repo, copy, { recursive: true });
    fs.appendFileSync(path.join(copy, 'Bruno_Collection', 'VERSION'), 'x\n');
    expect(check().lines.checkout.state).toBe('ok');
    const r = check({ OSCAR_REPO: sh(copy) });
    expect(r.lines.checkout).toMatchObject({ state: 'differs', codes: ['files_changed'] });
  });
});

// ── #1701: the form itself, in every script of the host ──────────────────────
// A script that sets pipefail takes a pipe's status from every command of it.
// `printf` and `echo` are the shell's own and write a text line by line: piped
// to a grep that leaves at its first match, they are stopped by a signal, and
// the pipe reads "not found". The text is given by a here-string instead.
describe('the host\'s scripts under pipefail (#1701)', () => {
  // The scripts a host runs, and those the CI runs on a host or a cluster.
  const CI_SCRIPTS = path.join(REPO_ROOT, 'OSCAR_Deploy', 'kubernetes', 'ci');
  const shellFiles = (folder) => fs.readdirSync(folder).filter((name) => name.endsWith('.sh')).sort().map((name) => path.join(folder, name));
  const files = [...shellFiles(SCRIPTS), ...shellFiles(CI_SCRIPTS)];
  const names = files.map((file) => path.basename(file));
  const piped = (line) => /\b(?:printf|echo)\b[^|]*\|\s*grep\s+-\w*q/.test(line);

  test('the form is recognised, and its replacement is not', () => {
    expect(piped('  if ! printf \'%s\\n\' "$out" | grep -q \'^Status: active\'; then')).toBe(true);
    expect(piped('echo "$H" | grep -Eq x || die')).toBe(true);
    expect(piped('  printf \'%s\\n\' "$wanted" | grep -qxF "$image" || differs')).toBe(true);
    expect(piped('  if ! grep -q \'^Status: active\' <<< "$out"; then')).toBe(false);
    expect(piped('docker ps --format x | grep -qx oscar')).toBe(false);
    expect(piped('printf \'%s\\n\' "$text" | grep -c x')).toBe(false);
  });

  test('no script that sets pipefail pipes printf or echo into a grep that leaves at its first match', () => {
    expect(names).toEqual(expect.arrayContaining(['oscar-host-check.sh', 'oscar-run-destinations.sh', 'refresh-collection.sh', 'oscar-restore.sh',
      'alert-rules.sh', 'alerting-volume.sh', 'smoke.sh']));
    const found = [];
    for (const file of files) {
      const text = fs.readFileSync(file, 'utf8');
      if (!text.includes('pipefail')) continue;
      text.split('\n').forEach((line, index) => {
        if (!line.trim().startsWith('#') && piped(line)) found.push(`${path.basename(file)}:${index + 1}`);
      });
    }
    expect(found).toEqual([]);
  });

  test('the daily check reads its three texts by a here-string', () => {
    const script = fs.readFileSync(SCRIPT, 'utf8');
    for (const line of [
      'elif grep -qxF "release-$named" <<< "$tags"; then',
      'grep -qxF "$(plain_image "$image")" <<< "$wanted" || { differs container_image_differs; named "$name"; }',
      'if ! grep -q \'^Status: active\' <<< "$out"; then differs firewall_inactive; return; fi',
      'grep -Eq \'^Default: (deny|reject) \\(incoming\\)\' <<< "$out" || differs incoming_not_denied',
    ]) expect(script).toContain(line);
  });
});

// ── The schedule script, run (#1824) ─────────────────────────────────────────
// What it shows of a pass, on a stand-in machine: sudo, install, tee,
// systemctl, docker and journalctl are stand-ins first in PATH, so nothing of
// the machine the tests run on is written. journalctl answers what a test
// wrote for it, and notes how it was asked.
describe('oscar-host-check-schedule.sh, run', () => {
  jest.setTimeout(60000);
  let root; let bin; let scripts;
  const sh = (p) => p.split(path.sep).join('/');
  const put = (file, body, mode) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
    if (mode) fs.chmodSync(file, mode);
  };
  const NOTED = 'printf \'%s\\n\' "$(basename "$0") $*" >> "$STUB_DIR/commands.log"';
  // A line as the check prints it: printf '%-8s %-11s %s\n'.
  const lineOf = (id, state = 'ok') => `${state.padEnd(8)} ${id.padEnd(11)} `;
  // The list of a check, as the schedule script reads it.
  const listOf = (file) => {
    let body = '';
    try { body = fs.readFileSync(file, 'utf8'); } catch { /* no such check */ }
    const found = /^CHECK_LINES="([a-z0-9 ]{1,400})"$/m.exec(body);
    return found ? found[1].split(' ').filter(Boolean) : [];
  };
  // The script reads the list in the copy root runs, where this machine has one.
  const installedList = listOf('/usr/local/sbin/oscar-host-check');
  const commands = () => fs.readFileSync(path.join(root, 'commands.log'), 'utf8').split('\n');
  const journal = (lines) => put(path.join(root, 'journal'), `${lines.join('\n')}\n`);
  const run = (action) => spawnSync('bash', [sh(path.join(scripts, 'oscar-host-check-schedule.sh')), action], {
    encoding: 'utf8', env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, STUB_DIR: sh(root) },
  });

  beforeEach(() => {
    if (!hasBash) return;
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-hcs-'));
    bin = path.join(root, 'bin');
    scripts = path.join(root, 'scripts');
    put(path.join(scripts, 'oscar-host-check-schedule.sh'), fs.readFileSync(SCHEDULE));
    put(path.join(bin, 'sudo'), '#!/usr/bin/env bash\nexec "$@"\n', 0o755);
    put(path.join(bin, 'tee'), '#!/usr/bin/env bash\ncat > /dev/null\n', 0o755);
    for (const name of ['install', 'docker']) put(path.join(bin, name), '#!/usr/bin/env bash\nexit 0\n', 0o755);
    put(path.join(bin, 'systemctl'), `#!/usr/bin/env bash\n${NOTED}\nif [ "$1" = list-timers ]; then echo "the timer"; fi\nexit 0\n`, 0o755);
    put(path.join(bin, 'journalctl'), `#!/usr/bin/env bash\n${NOTED}\ncat "$STUB_DIR/journal"\n`, 0o755);
  });
  afterEach(() => { if (root) fs.rmSync(root, { recursive: true, force: true }); });

  bashTest('install shows its first pass whole: every line of the check, and what the check said beside them', () => {
    put(path.join(scripts, 'oscar-host-check.sh'), fs.readFileSync(SCRIPT));
    const pass = [...H.LINES.map((id) => lineOf(id)), 'oscar-host-check: the result could not be written'];
    journal(pass);
    const before = Math.floor(Date.now() / 1000);
    const r = run('install');
    const after = Math.floor(Date.now() / 1000);
    expect(r.status).toBe(0);
    const shown = r.stdout.split('\n');
    const from = shown.indexOf('first pass:');
    expect(from).toBeGreaterThan(-1);
    expect(shown.slice(from + 1, from + 1 + pass.length)).toEqual(pass);
    expect(shown[from + 1 + pass.length]).toBe('the timer');
    // The journal is asked for what it took from the instant the pass was
    // started, after the pass: never for a number of lines.
    const asked = commands().map((line) => /^journalctl -t oscar-host-check --since @(\d+) --no-pager -o cat$/.exec(line)).find(Boolean);
    expect(asked).toBeDefined();
    expect(Number(asked[1])).toBeGreaterThanOrEqual(before);
    expect(Number(asked[1])).toBeLessThanOrEqual(after);
    expect(commands().indexOf('systemctl start oscar-host-check.service')).toBeLessThan(commands().indexOf(asked[0]));
    expect(commands().indexOf('systemctl start oscar-host-check.service')).toBeGreaterThan(-1);
  });

  bashTest('status shows the last pass, as many lines as the check\'s list has, and none of the pass before', () => {
    // A check of thirteen lines: two more than today's, one more than "the last twelve".
    const ids = 'a b c d e f g h i j k l m'.split(' ');
    put(path.join(scripts, 'oscar-host-check.sh'), `#!/usr/bin/env bash\nCHECK_LINES="${ids.join(' ')}"\n`);
    const list = installedList.length > 0 ? installedList : ids;
    const last = list.map((id) => lineOf(id));
    journal([
      ...list.map((id) => lineOf(id, 'differs')), 'oscar-host-check: the result could not be written',
      ...last, 'oscar-host-check: data dir not found, the result is not written; set OSCAR_DATA_DIR',
    ]);
    const r = run('status');
    expect(r.status).toBe(0);
    const shown = r.stdout.split('\n');
    expect(shown[0]).toBe('the timer');
    expect(shown.slice(shown.indexOf('last result:') + 1)).toEqual([...last, '']);
  });

  bashTest('a check whose list is not read still has its last pass shown whole', () => {
    if (installedList.length > 0) return;
    // No check beside the script, and none installed: forty lines are shown at most.
    const pass = Array.from({ length: 15 }, (_, i) => lineOf(`line${i}`, i % 2 ? 'unknown' : 'skipped'));
    journal(pass);
    const r = run('status');
    expect(r.status).toBe(0);
    const shown = r.stdout.split('\n');
    expect(shown.slice(shown.indexOf('last result:') + 1)).toEqual([...pass, '']);
  });
});
