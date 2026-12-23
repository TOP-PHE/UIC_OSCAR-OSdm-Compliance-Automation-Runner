/**
 * Copyright [2026] [International Union of Railways (UIC)]
 *
 *    Licensed under the Apache License, Version 2.0 (the "License");
 *    you may not use this file except in compliance with the License.
 *    You may obtain a copy of the License at
 *        http://www.apache.org/licenses/LICENSE-2.0
 */

/**
 * OSCAR_Deploy/scripts/oscar-run-destinations.sh (#1685): on a Docker host,
 * the destinations the runs' container connects to are noted by the kernel's
 * packet filter and compared with what OSCAR knows.
 *
 * The script is run here on a stand-in machine: docker, nft, getent,
 * systemctl and id are commands of this file, which answer what a test wrote
 * for them and keep what they were asked. What these tests hold is the
 * script's own work: what it asks, what it reads, what it says. That the rules
 * it writes do note a connection is proved on the machine itself, by the
 * script's `selftest`, which an installation ends with.
 */

'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const H = require('../../src/utils/hostCheck');

const REPO_ROOT = path.join(__dirname, '..', '..', '..');
const SCRIPTS = path.join(REPO_ROOT, 'OSCAR_Deploy', 'scripts');
const SCRIPT = path.join(SCRIPTS, 'oscar-run-destinations.sh');
const text = fs.readFileSync(SCRIPT, 'utf8');
const hostCheck = fs.readFileSync(path.join(SCRIPTS, 'oscar-host-check.sh'), 'utf8');
// The script without its comment lines.
const code = text.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');

const TABLE = 'oscar_run_destinations';
const SUBNET = '172.20.0.0/16';

describe('oscar-run-destinations.sh, as written', () => {
  test('it notes and blocks nothing: its rules have no verdict, and its table is never deleted to be written again', () => {
    const rules = code.slice(code.indexOf('\nrules_for() {'), code.indexOf('\napply_rules() {'));
    expect(rules.length).toBeGreaterThan(600);
    expect(rules).not.toMatch(/\b(drop|reject|queue|jump|goto|return|dnat|snat|masquerade|redirect)\b/);
    // "accept" is the chains' policy only: a packet goes on as it would without the table.
    expect(rules.match(/\baccept\b/g)).toHaveLength(2);
    expect(rules.match(/policy accept;/g)).toHaveLength(2);
    expect(rules).not.toMatch(/delete table|flush table|flush ruleset/);
    expect(rules).toContain('flags dynamic,timeout');
    expect(rules).toContain('timeout $WINDOW');
    expect(rules).toContain('ct state new update @seen_$proto { ip daddr . $proto dport }');
    expect(text).toMatch(/^WINDOW=2d$/m);
    expect(text).toMatch(/^WINDOW_S=172800$/m);
    expect(text).toMatch(new RegExp(`^TABLE=${TABLE}$`, 'm'));
  });

  test('the packet filter is asked about its own table only, and never to empty all the rules of the machine', () => {
    // The calls: the command followed by an option or a verb (the word also stands in messages and in the list of tools).
    const calls = code.match(/\bnft (?:-[a-z]|list|delete|add|flush|insert|replace)[^\n|;)]*/g);
    expect(calls.length).toBeGreaterThanOrEqual(7);
    for (const call of calls) {
      expect([call, /^nft (-c )?-f "\$file"/.test(call) || call.includes('inet "$TABLE"')]).toEqual([call, true]);
    }
    expect(code).not.toMatch(/flush ruleset|iptables|ip6tables/);
  });

  test('docker is asked to read, and to open one connection from the runs\' container for the proof', () => {
    const asked = [...code.matchAll(/\bdocker ([a-z]+(?: inspect)?)\b/g)].map((m) => m[1]);
    expect([...new Set(asked)].sort()).toEqual(['exec', 'inspect', 'network inspect']);
    expect(code.match(/docker exec/g)).toHaveLength(1);
    expect(code).toContain('docker exec "$RUNNER" node -e');
  });

  test('the proof\'s address is one reserved for documents, which answers nobody', () => {
    expect(text).toMatch(/^TEST_ADDRESS=192\.0\.2\.1$/m);
    expect(text).toMatch(/^TEST_PORT=9$/m);
  });

  test('what `check` says is what the daily check of the host takes, word for word', () => {
    const body = code.slice(code.indexOf('\ncheck() {'), code.indexOf('\n}\n', code.indexOf('\ncheck() {')));
    const said = [...body.matchAll(/echo "([a-z]+) ([a-z0-9_-]+) [^"]*"/g)].map((m) => `${m[1]} ${m[2]}`);
    const taken = hostCheck.slice(hostCheck.indexOf('\ncheck_destinations() {'), hostCheck.indexOf('\n}\n', hostCheck.indexOf('\ncheck_destinations() {')));
    const patterns = [...taken.matchAll(/"((?:ok|skipped|differs|unknown) [a-z0-9_-]+)"/g)].map((m) => m[1]);
    expect([...new Set(said)].sort()).toEqual([...new Set(patterns)].sort());
    // And each is one of the words the server keeps for the line (the script's "not installed" is the line's own).
    const words = [...new Set(said)].map((s) => s.split(' ')[1]).filter((w) => w !== '-').map((w) => (w === 'not_installed' ? 'noting_not_installed' : w));
    expect(words.sort()).toEqual([...H.CODES.destinations].sort());
  });

  test('it holds no tab-less heredoc trap and no carriage return, and ends its lines as a shell reads them', () => {
    expect(text.includes('\r')).toBe(false);
    expect(text.startsWith('#!/usr/bin/env bash\n')).toBe(true);
    expect(text).toMatch(/^set -uo pipefail$/m);
    expect(text).toMatch(/^export LC_ALL=C$/m);
  });

  test('the daily check compares its installed copy with the checkout\'s, as the other installed scripts', () => {
    expect(hostCheck).toContain('oscar-run-destinations:oscar-run-destinations.sh');
  });
});

// ── Run ──────────────────────────────────────────────────────────────
// OSCAR_TEST_BASH=1 runs them on Windows too, under Git Bash.
const hasBash = (process.platform !== 'win32' || process.env.OSCAR_TEST_BASH === '1')
  && spawnSync('bash', ['-c', 'command -v awk && command -v cmp && command -v install && command -v mktemp && date -u -d 2026-12-23T21:00:00Z +%s'], { encoding: 'utf8' }).status === 0;
const hasPython = hasBash && spawnSync('bash', ['-c', 'python3 -c "print(7)"'], { encoding: 'utf8' }).stdout.trim() === '7';
const hasPy = hasBash && !hasPython && spawnSync('bash', ['-c', 'py -X utf8 -c "print(7)"'], { encoding: 'utf8' }).stdout.trim() === '7';
const canRun = hasBash && (hasPython || hasPy);
const bashTest = canRun ? test : test.skip;

const ID_STUB = `#!/usr/bin/env bash
if [ "\${1:-}" = "-u" ]; then echo "\${STUB_UID:-0}"; else echo "uid=\${STUB_UID:-0}"; fi
`;
const DOCKER_STUB = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$STUB_DIR/docker.log"
case "$1" in
  inspect)
    shift; target=""; fmt=""
    while [ $# -gt 0 ]; do case "$1" in --format) fmt="$2"; shift 2 ;; *) target="$1"; shift ;; esac; done
    case "$fmt" in
      *NetworkSettings.Networks*) [ -f "$STUB_DIR/c/$target/networks" ] || exit 1; cat "$STUB_DIR/c/$target/networks" ;;
      *HostConfig.Dns*) [ -d "$STUB_DIR/c/$target" ] || exit 1; cat "$STUB_DIR/c/$target/dns" 2>/dev/null; exit 0 ;;
      *'"/app/data"'*) [ -f "$STUB_DIR/c/$target/data" ] || exit 1; cat "$STUB_DIR/c/$target/data" ;;
      *) echo "docker stub: $fmt" >> "$STUB_DIR/unexpected.log"; exit 1 ;;
    esac ;;
  network)
    [ "$2" = inspect ] && [ "$4" = --format ] || exit 1
    [ -d "$STUB_DIR/n/$3" ] || exit 1
    case "$5" in
      *EnableIPv6*) cat "$STUB_DIR/n/$3/ipv6" ;;
      *IPAM*) cat "$STUB_DIR/n/$3/subnets" ;;
      *) exit 1 ;;
    esac ;;
  exec)
    [ "\${EXEC_FAILS:-0}" = 1 ] && exit 1
    # The proof's connection: the stand-in kernel notes it, unless told not to.
    if [ "\${NOTES:-1}" = 1 ]; then cp "$STUB_DIR/nft/with-proof.json" "$STUB_DIR/nft/seen_tcp.json"; fi ;;
  *) echo "docker stub: $*" >> "$STUB_DIR/unexpected.log"; exit 1 ;;
esac
`;
const NFT_STUB = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$STUB_DIR/nft.log"
N="$STUB_DIR/nft"
[ "\${NFT_FAILS:-0}" = 1 ] && exit 1
case "$*" in
  "list table inet ${TABLE}") [ -f "$N/table" ] || exit 1 ;;
  "-c -f "*) [ "\${NFT_REFUSES:-0}" = 1 ] && exit 1; cp "$3" "$N/checked" ;;
  "-f "*) [ "\${NFT_APPLY_FAILS:-0}" = 1 ] && exit 1; cp "$2" "$N/table" ;;
  "-n -j list set inet ${TABLE} seen_tcp") [ -f "$N/table" ] || exit 1; [ "\${NFT_LIST_FAILS:-0}" = 1 ] && exit 1; cat "$N/seen_tcp.json" ;;
  "-n -j list set inet ${TABLE} seen_udp") [ -f "$N/table" ] || exit 1; [ "\${NFT_LIST_FAILS:-0}" = 1 ] && exit 1; cat "$N/seen_udp.json" ;;
  "delete element inet ${TABLE} seen_"*) [ "\${NFT_NO_ELEMENT:-0}" = 1 ] && exit 1; printf '%s\\n' "$*" >> "$N/deleted" ;;
  "delete table inet ${TABLE}") rm -f "$N/table" ;;
  *) echo "nft stub: $*" >> "$STUB_DIR/unexpected.log"; exit 1 ;;
esac
exit 0
`;
const GETENT_STUB = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$STUB_DIR/getent.log"
[ "$1" = ahostsv4 ] || exit 1
[ -f "$STUB_DIR/hosts/$2" ] || exit 2
cat "$STUB_DIR/hosts/$2"
`;
const SYSTEMCTL_STUB = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$STUB_DIR/systemctl.log"
[ "\${SYSTEMCTL_FAILS:-0}" = 1 ] && exit 1
exit 0
`;
// Windows only: Python is "py" there, and writes its lines the Windows way.
const PYTHON_SHIM = `#!/usr/bin/env bash
set -o pipefail
py -X utf8 "$@" | tr -d '\\r'
`;

describe('oscar-run-destinations.sh, run', () => {
  jest.setTimeout(240000);
  let template; let root; let stub; let state; let sbin; let units; let dataDir; let resolv;
  const sh = (p) => p.split(path.sep).join('/');
  const put = (file, body) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, body); };
  const stubFile = (name, body) => put(path.join(stub, name), Array.isArray(body) ? `${body.join('\n')}\n` : body);
  const instant = (ms) => `${new Date(ms).toISOString().slice(0, 19)}Z`;

  // One set as "nft -n -j list set" prints it: an element is an address and a port, with the seconds it has left.
  const setJson = (proto, elems) => JSON.stringify({
    nftables: [
      { metainfo: { version: '1.0.9', release_name: 'Old Doc Yak #3', json_schema_version: 1 } },
      { set: { family: 'inet', name: `seen_${proto}`, table: TABLE, type: ['ipv4_addr', 'inet_service'], handle: 2, size: 8192, flags: ['timeout', 'dynamic'], timeout: 172800,
        ...(elems.length ? { elem: elems.map(([address, port, left = 172000]) => ({ elem: { val: { concat: [address, port] }, expires: left } })) } : {}) } },
    ],
  });
  const noted = (proto, elems) => stubFile(`nft/seen_${proto}.json`, setJson(proto, elems));
  // What OSCAR knows, as the server writes it.
  const known = ({ written = instant(Date.now()), runs = 0, hosts = [['api.provider.example', 443], ['sim.example', 3002]], extra = [] } = {}) => put(path.join(dataDir, 'run-destinations.txt'), [
    '# What a run of OSCAR may be expected to connect to (#1685): host names and ports, nothing else.',
    '# Written by the OSCAR server.',
    ...(written === null ? [] : [`written ${written}`]), ...(runs === null ? [] : [`runs_last_day ${runs}`]),
    ...hosts.map(([name, port]) => `host ${name} ${port}`), ...extra, '',
  ].join('\n'));
  const resolves = (name, ...addresses) => stubFile(`hosts/${name}`, addresses.flatMap((a) => [`${a}       STREAM ${name}`, `${a}       DGRAM  `, `${a}       RAW    `]));
  const network = (name, { ipv6 = 'false', subnets = SUBNET } = {}) => { stubFile(`n/${name}/ipv6`, `${ipv6}\n`); stubFile(`n/${name}/subnets`, `${subnets} \n`); };

  beforeAll(() => {
    if (!canRun) return;
    template = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-rd-template-'));
    const bin = path.join(template, 'bin');
    put(path.join(bin, 'id'), ID_STUB);
    put(path.join(bin, 'docker'), DOCKER_STUB);
    put(path.join(bin, 'nft'), NFT_STUB);
    put(path.join(bin, 'getent'), GETENT_STUB);
    put(path.join(bin, 'systemctl'), SYSTEMCTL_STUB);
    if (!hasPython) put(path.join(bin, 'python3'), PYTHON_SHIM);
    for (const name of fs.readdirSync(bin)) fs.chmodSync(path.join(bin, name), 0o755);
  });
  afterAll(() => { if (template) fs.rmSync(template, { recursive: true, force: true }); });

  // A host whose runs have a container of their own, on a network of its own; nothing installed yet.
  beforeEach(() => {
    if (!canRun) return;
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-rd-'));
    fs.cpSync(template, root, { recursive: true });
    stub = path.join(root, 'stub');
    state = path.join(root, 'state');
    sbin = path.join(root, 'sbin');
    units = path.join(root, 'units');
    dataDir = path.join(root, 'data');
    resolv = path.join(root, 'resolv.conf');
    for (const dir of [sbin, units, dataDir, path.join(stub, 'nft'), path.join(stub, 'hosts')]) fs.mkdirSync(dir, { recursive: true });
    stubFile('c/oscar/data', `${sh(dataDir)}\n`);
    stubFile('c/oscar-runner/networks', 'oscar_deploy_runs \n');
    network('oscar_deploy_runs');
    noted('tcp', []);
    noted('udp', []);
    stubFile('nft/with-proof.json', setJson('tcp', [['192.0.2.1', 9, 172799]]));
    put(resolv, 'nameserver 127.0.0.53\nnameserver 213.186.33.99\noptions edns0\n');
    resolves('api.provider.example', '203.0.113.10', '203.0.113.11');
    resolves('sim.example', '198.51.100.7');
    known();
  });
  afterEach(() => { if (root) fs.rmSync(root, { recursive: true, force: true }); });

  function envOf(extraEnv = {}) {
    const env = { ...process.env, PATH: `${path.join(root, 'bin')}${path.delimiter}${process.env.PATH}`, STUB_DIR: sh(stub),
      OSCAR_RUN_DESTINATIONS_SBIN: sh(sbin), OSCAR_RUN_DESTINATIONS_UNITS: sh(units), OSCAR_RUN_DESTINATIONS_STATE: sh(state), OSCAR_RUN_DESTINATIONS_RESOLV: sh(resolv), ...extraEnv };
    for (const name of ['OSCAR_CONTAINER', 'OSCAR_DATA_DIR']) if (!(name in extraEnv)) delete env[name];
    return env;
  }
  function run(args, extraEnv = {}) {
    const r = spawnSync('bash', [sh(SCRIPT), ...args], { encoding: 'utf8', env: envOf(extraEnv) });
    return { code: r.status, out: r.stdout, err: r.stderr, all: `${r.stdout}${r.stderr}` };
  }
  const log = (name) => (fs.existsSync(path.join(stub, name)) ? fs.readFileSync(path.join(stub, name), 'utf8').trim().split('\n').filter(Boolean) : []);
  const forgetLogs = () => { for (const name of ['nft.log', 'docker.log', 'getent.log', 'systemctl.log']) fs.rmSync(path.join(stub, name), { force: true }); };
  const nftAsked = (pattern) => log('nft.log').filter((l) => pattern.test(l));
  const applied = () => fs.readFileSync(path.join(stub, 'nft', 'table'), 'utf8');
  const resolved = () => fs.readFileSync(path.join(state, 'resolved'), 'utf8').trim().split('\n').filter(Boolean).map((l) => l.split(' '));
  const check = (extraEnv) => run(['check'], extraEnv);
  const installed = () => { const r = run(['install']); expect([r.code, r.all]).toEqual([0, r.all]); forgetLogs(); return r; };

  test('where the script runs, Python is there: the tests below are not left out unseen', () => {
    if (process.platform === 'linux') expect([hasBash, hasPython]).toEqual([true, true]);
  });

  // ── Not installed ─────────────────────────────────────────────────────────
  bashTest('nothing installed: `check` says so in one line, and asks the machine nothing', () => {
    const r = check();
    expect([r.code, r.out, r.err]).toEqual([0, 'skipped not_installed 0\n', '']);
    expect(log('nft.log')).toEqual([]);
    expect(log('docker.log')).toEqual([]);
    const shown = run(['show']);
    expect(shown.code).toBe(1);
    expect(shown.err).toContain('not installed on this host');
  });

  bashTest('no command, or one it does not know: the usage, and nothing done', () => {
    for (const args of [[], ['start'], ['--help'], ['check;id']]) {
      const r = run(args);
      expect([args, r.code]).toEqual([args, 2]);
      expect(r.err).toContain('usage: oscar-run-destinations.sh install|remove|refresh|check|show|selftest|forget');
    }
    expect(log('nft.log')).toEqual([]);
    expect(fs.existsSync(state)).toBe(false);
  });

  bashTest('a container name that is no name is refused before anything is asked', () => {
    for (const name of ['oscar runner', 'oscar;id', '-oscar', '$(id)', 'a/b', '']) {
      const r = run(['check'], { OSCAR_CONTAINER: name });
      // An empty setting is the default name.
      expect([name, r.code]).toEqual([name, name === '' ? 0 : 2]);
    }
    expect(log('docker.log')).toEqual([]);
  });

  // ── install ───────────────────────────────────────────────────────────────
  bashTest('install: the copy, the timer, the rules, the proof that a connection is noted, the names resolved', () => {
    const r = run(['install']);
    expect(r.err).toBe('');
    expect(r.code).toBe(0);
    // Its own copy, which the timer runs every 15 minutes.
    expect(fs.readFileSync(path.join(sbin, 'oscar-run-destinations'), 'utf8')).toBe(text);
    if (process.platform !== 'win32') expect(fs.statSync(path.join(sbin, 'oscar-run-destinations')).mode & 0o777).toBe(0o755);
    const service = fs.readFileSync(path.join(units, 'oscar-run-destinations.service'), 'utf8');
    const timer = fs.readFileSync(path.join(units, 'oscar-run-destinations.timer'), 'utf8');
    expect(service).toContain(`ExecStart=${sh(sbin)}/oscar-run-destinations refresh\n`);
    expect(service).toContain('Type=oneshot');
    expect(timer).toContain('OnUnitActiveSec=15min');
    expect(timer).toContain('OnBootSec=2min');
    expect(timer).toContain('WantedBy=timers.target');
    expect(log('systemctl.log')).toEqual(['daemon-reload', 'enable --now oscar-run-destinations.timer']);
    // The rules: checked, then put in place, for the runs' network.
    expect(nftAsked(/^(-c )?-f /).map((l) => l.replace(/ \S+$/, ''))).toEqual(['-c -f', '-f']);
    expect(fs.readFileSync(path.join(state, 'subnet'), 'utf8')).toBe(`${SUBNET}\n`);
    // The proof: one connection from the runs' container, noted, then taken out.
    expect(log('docker.log').filter((l) => l.startsWith('exec '))).toEqual([expect.stringMatching(/^exec oscar-runner node -e .*192\.0\.2\.1.*port: 9/)]);
    expect(fs.readFileSync(path.join(stub, 'nft', 'deleted'), 'utf8')).toBe(`delete element inet ${TABLE} seen_tcp { 192.0.2.1 . 9 }\n`);
    expect(r.out).toContain('noting works: a connection from oscar-runner to 192.0.2.1 port 9 was noted');
    expect(r.out).toContain('installed: ');
    expect(r.out).not.toContain('NOTE:');
    // The names OSCAR knows, resolved.
    expect(resolved().map((f) => f.slice(1).join(' ')).sort()).toEqual(['198.51.100.7 3002 sim.example', '203.0.113.10 443 api.provider.example', '203.0.113.11 443 api.provider.example']);
    expect(log('unexpected.log')).toEqual([]);
    // Installed from its own copy, a second time: nothing fails, the rules are not written again.
    forgetLogs();
    const again = spawnSync('bash', [sh(path.join(sbin, 'oscar-run-destinations')), 'install'], { encoding: 'utf8', env: envOf() });
    expect([again.status, again.stderr]).toEqual([0, '']);
    expect(nftAsked(/^(-c )?-f /)).toEqual([]);
  });

  bashTest('the rules as they are put in place: the sets declared, the chains\' rules written again, nothing deleted', () => {
    run(['install']);
    expect(applied()).toBe([
      `table inet ${TABLE} {`,
      '\tset seen_tcp {', '\t\ttype ipv4_addr . inet_service', '\t\tsize 8192', '\t\tflags dynamic,timeout', '\t\ttimeout 2d', '\t}',
      '\tset seen_udp {', '\t\ttype ipv4_addr . inet_service', '\t\tsize 8192', '\t\tflags dynamic,timeout', '\t\ttimeout 2d', '\t}',
      '\tchain forward {', '\t\ttype filter hook forward priority -10; policy accept;', '\t}',
      '\tchain input {', '\t\ttype filter hook input priority -10; policy accept;', '\t}',
      '}',
      `flush chain inet ${TABLE} forward`,
      `flush chain inet ${TABLE} input`,
      `add rule inet ${TABLE} forward meta l4proto tcp ip saddr ${SUBNET} ip daddr != ${SUBNET} ct state new update @seen_tcp { ip daddr . tcp dport }`,
      `add rule inet ${TABLE} forward meta l4proto udp ip saddr ${SUBNET} ip daddr != ${SUBNET} ct state new update @seen_udp { ip daddr . udp dport }`,
      `add rule inet ${TABLE} input meta l4proto tcp ip saddr ${SUBNET} ip daddr != ${SUBNET} ct state new update @seen_tcp { ip daddr . tcp dport }`,
      `add rule inet ${TABLE} input meta l4proto udp ip saddr ${SUBNET} ip daddr != ${SUBNET} ct state new update @seen_udp { ip daddr . udp dport }`,
      '',
    ].join('\n'));
    // What was checked is what was put in place, and no file of rules is left behind.
    expect(fs.readFileSync(path.join(stub, 'nft', 'checked'), 'utf8')).toBe(applied());
    expect(fs.readdirSync(state).sort()).toEqual(['resolved', 'since', 'subnet']);
    // Since when the kernel notes: now.
    expect(Math.abs(Number(fs.readFileSync(path.join(state, 'since'), 'utf8')) - Date.now() / 1000)).toBeLessThan(120);
  });

  bashTest('install where the connection of the proof is not noted: it says so, and ends badly', () => {
    const r = run(['install'], { NOTES: '0' });
    expect(r.code).toBe(1);
    expect(r.err).toContain('was NOT noted');
    expect(r.err).toContain('remove');
    expect(r.out).not.toContain('noting works');
    expect(fs.existsSync(path.join(stub, 'nft', 'deleted'))).toBe(false);
  });

  bashTest('install on a host whose runs have no container of their own, or without root: refused, nothing written', () => {
    fs.rmSync(path.join(stub, 'c', 'oscar-runner'), { recursive: true });
    const none = run(['install']);
    expect(none.code).toBe(1);
    expect(none.err).toContain('there is no runs\' container (oscar-runner)');
    const notRoot = run(['install'], { STUB_UID: '1000' });
    expect(notRoot.code).toBe(1);
    expect(notRoot.err).toContain('install needs root');
    expect(fs.readdirSync(units)).toEqual([]);
    expect(fs.readdirSync(sbin)).toEqual([]);
    expect(nftAsked(/-f /)).toEqual([]);
    expect(log('systemctl.log')).toEqual([]);
  });

  bashTest('install before the server wrote what it knows: the noting is installed and proved, and a note says what is missing', () => {
    fs.rmSync(path.join(dataDir, 'run-destinations.txt'));
    const r = run(['install']);
    expect(r.code).toBe(0);
    expect(r.out).toContain('noting works');
    expect(r.out).toContain('NOTE: the names OSCAR knows could not be read');
    expect(check().out).toBe('unknown known_not_read 0\n');
  });

  bashTest('another name for the server\'s container: its runner is followed', () => {
    stubFile('c/oscar-two/data', `${sh(dataDir)}\n`);
    stubFile('c/oscar-two-runner/networks', 'two_runs \n');
    network('two_runs', { subnets: '10.77.0.0/24' });
    const r = run(['install'], { OSCAR_CONTAINER: 'oscar-two' });
    expect(r.code).toBe(0);
    expect(applied()).toContain('ip saddr 10.77.0.0/24 ip daddr != 10.77.0.0/24');
    expect(log('docker.log').filter((l) => l.startsWith('exec '))[0]).toMatch(/^exec oscar-two-runner node /);
    expect(check({ OSCAR_CONTAINER: 'oscar-two' }).out).toBe('ok - 0\n');
  });

  // ── refresh ───────────────────────────────────────────────────────────────
  bashTest('refresh: the rules in place are left as they are, so what was noted is kept; a network made again gets its rules, the sets kept', () => {
    installed();
    const sinceAtInstall = Math.floor(Date.now() / 1000) - 3 * 86400;
    put(path.join(state, 'since'), `${sinceAtInstall}\n`);
    expect(run(['refresh']).code).toBe(0);
    expect(nftAsked(/-f /)).toEqual([]);
    // The runs' network was made again, with another range.
    network('oscar_deploy_runs', { subnets: '172.31.0.0/16' });
    forgetLogs();
    expect(run(['refresh']).code).toBe(0);
    expect(nftAsked(/^(-c )?-f /)).toHaveLength(2);
    expect(applied()).toContain('ip saddr 172.31.0.0/16 ip daddr != 172.31.0.0/16');
    expect(applied()).not.toContain(SUBNET);
    expect(applied()).not.toMatch(/delete|flush table|flush ruleset/);
    expect(fs.readFileSync(path.join(state, 'subnet'), 'utf8')).toBe('172.31.0.0/16\n');
    // The table was there all along: what was noted is kept, and so is the instant it is noted since.
    expect(Number(fs.readFileSync(path.join(state, 'since'), 'utf8'))).toBe(sinceAtInstall);
    // After a restart of the machine the table is gone: it is put back, and the kernel notes from now.
    fs.rmSync(path.join(stub, 'nft', 'table'));
    put(path.join(state, 'since'), `${Math.floor(Date.now() / 1000) - 5 * 86400}\n`);
    forgetLogs();
    expect(run(['refresh']).code).toBe(0);
    expect(nftAsked(/^-f /)).toHaveLength(1);
    expect(Math.abs(Number(fs.readFileSync(path.join(state, 'since'), 'utf8')) - Date.now() / 1000)).toBeLessThan(120);
  });

  bashTest('refresh: rules the packet filter refuses are not put in place, and it ends badly', () => {
    installed();
    network('oscar_deploy_runs', { subnets: '172.31.0.0/16' });
    const refused = run(['refresh'], { NFT_REFUSES: '1' });
    expect(refused.code).toBe(1);
    expect(refused.err).toContain('the rules could not be put in place');
    expect(nftAsked(/^-f /)).toEqual([]);
    expect(fs.readFileSync(path.join(state, 'subnet'), 'utf8')).toBe(`${SUBNET}\n`);
    expect(fs.readdirSync(state).filter((f) => f.startsWith('.'))).toEqual([]);
    const failed = run(['refresh'], { NFT_APPLY_FAILS: '1' });
    expect(failed.code).toBe(1);
    expect(fs.readFileSync(path.join(state, 'subnet'), 'utf8')).toBe(`${SUBNET}\n`);
    expect(fs.readdirSync(state).filter((f) => f.startsWith('.'))).toEqual([]);
    expect(run(['refresh'], { STUB_UID: '1000' }).err).toContain('refresh needs root');
  });

  bashTest('refresh: what a name resolved to is remembered three days, and only names that are names are ever looked up', () => {
    installed();
    const now = Math.floor(Date.now() / 1000);
    // Remembered from before: an address the name no longer answers, one too old, and a line that is none.
    put(path.join(state, 'resolved'), [
      `${now - 3600} 203.0.113.99 443 api.provider.example`,
      `${now - 4 * 86400} 203.0.113.77 443 api.provider.example`,
      'not-a-time 203.0.113.55 443 api.provider.example',
      `${now - 7200} 203.0.113.10 443 api.provider.example`,
      '',
    ].join('\n'));
    known({ hosts: [['api.provider.example', 443], ['api.provider.example', 8443], ['203.0.113.200', 9443], ['unresolved.example', 443]],
      extra: ['host bad_name.example 443', 'host $(id) 443', 'host a;b 443', 'host ok.example 99999x', 'host ok.example', 'host', 'something else 1 2', 'host -dash.example 443'] });
    expect(run(['refresh']).code).toBe(0);
    const lines = resolved();
    expect(lines.map((f) => f.slice(1).join(' ')).sort()).toEqual([
      '203.0.113.10 443 api.provider.example', '203.0.113.10 8443 api.provider.example',
      '203.0.113.11 443 api.provider.example', '203.0.113.11 8443 api.provider.example',
      // An address given as such is its own; the one of an hour ago is kept, the one of four days ago is not.
      '203.0.113.200 9443 203.0.113.200', '203.0.113.99 443 api.provider.example',
    ].sort());
    // The newest time is kept for an address seen again.
    expect(Number(lines.find((f) => f.slice(1).join(' ') === '203.0.113.10 443 api.provider.example')[0])).toBeGreaterThanOrEqual(now);
    expect(log('getent.log').sort()).toEqual(['ahostsv4 api.provider.example', 'ahostsv4 api.provider.example', 'ahostsv4 unresolved.example']);
    if (process.platform !== 'win32') expect(fs.statSync(state).mode & 0o777).toBe(0o700);
  });

  // ── check ─────────────────────────────────────────────────────────────────
  bashTest('check: the provider\'s addresses and this host\'s resolver are what a run is expected to reach', () => {
    installed();
    known({ runs: 14 });
    noted('tcp', [['203.0.113.10', 443], ['203.0.113.11', 443], ['198.51.100.7', 3002], ['213.186.33.99', 53], ['192.0.2.1', 9]]);
    noted('udp', [['213.186.33.99', 53]]);
    const r = check();
    expect([r.code, r.out, r.err]).toEqual([0, 'ok - 0\n', '']);
    // It read, and changed nothing.
    expect(nftAsked(/^(-c )?-f |^delete /)).toEqual([]);
    expect(log('docker.log').some((l) => l.startsWith('exec'))).toBe(false);
    expect(log('systemctl.log')).toEqual([]);
    expect(log('unexpected.log')).toEqual([]);
  });

  bashTest('check: a destination OSCAR does not know is a difference, counted; an address never leaves the host in that line', () => {
    installed();
    known({ runs: 3 });
    noted('tcp', [['203.0.113.10', 443], ['45.33.32.156', 4444], ['203.0.113.10', 8443], ['198.51.100.7', 443], ['8.8.8.8', 53]]);
    noted('udp', [['203.0.113.10', 443], ['213.186.33.99', 53], ['9.9.9.9', 53], ['213.186.33.99', 123]]);
    // Not known: another address; a known address on another port (twice); a resolver that is not this host's (twice);
    // a known name over UDP; this host's resolver on another port.
    const r = check();
    expect([r.code, r.out]).toEqual([0, 'differs unknown_destination 7\n']);
    expect(r.all).not.toMatch(/\d+\.\d+\.\d+\.\d+/);
    noted('tcp', [['203.0.113.10', 443], ['45.33.32.156', 4444]]);
    noted('udp', []);
    expect(check().out).toBe('differs unknown_destination 1\n');
  });

  bashTest('check: an address a name answered three days ago or less is still known; the resolver of the runs\' container counts too', () => {
    installed();
    const now = Math.floor(Date.now() / 1000);
    fs.appendFileSync(path.join(state, 'resolved'), `${now - 2 * 86400} 203.0.113.99 443 api.provider.example\n`);
    stubFile('c/oscar-runner/dns', '10.0.0.53 \n');
    noted('tcp', [['203.0.113.99', 443]]);
    noted('udp', [['10.0.0.53', 53]]);
    expect(check().out).toBe('ok - 0\n');
    // A loopback resolver of the host is none a container reaches: it makes nothing known.
    noted('udp', [['127.0.0.53', 53], ['10.0.0.53', 53]]);
    expect(check().out).toBe('ok - 0\n');
    put(resolv, 'nameserver 2001:db8::53\n# nameserver 9.9.9.9\nsearch example\n');
    noted('udp', [['213.186.33.99', 53]]);
    expect(check().out).toBe('differs unknown_destination 1\n');
  });

  bashTest('check: runs were made and nothing was noted: the noting does not see them, and that is said; without runs, nothing noted is fine', () => {
    installed();
    const notingSince = (secondsAgo) => put(path.join(state, 'since'), `${Math.floor(Date.now() / 1000) - secondsAgo}\n`);
    known({ runs: 0 });
    expect(check().out).toBe('ok - 0\n');
    // Installed a moment ago: the runs of the last day may be from before the rules, and nothing is concluded.
    known({ runs: 5 });
    expect(check().out).toBe('ok - 0\n');
    notingSince(86400 - 600);
    expect(check().out).toBe('ok - 0\n');
    // In place for a day or more: the runs counted were all made under the rules.
    notingSince(86400 + 60);
    expect(check().out).toBe('unknown nothing_noted 0\n');
    known({ runs: 0 });
    expect(check().out).toBe('ok - 0\n');
    known({ runs: 5 });
    // The proof's own connection is not a run's.
    noted('tcp', [['192.0.2.1', 9]]);
    expect(check().out).toBe('unknown nothing_noted 0\n');
    noted('udp', [['213.186.33.99', 53]]);
    expect(check().out).toBe('ok - 0\n');
    // An instant that does not read says nothing of how long: nothing is concluded.
    noted('udp', []);
    for (const odd of ['', 'yesterday\n', '-5\n', '17e9\n']) {
      put(path.join(state, 'since'), odd);
      expect([odd, check().out]).toEqual([odd, 'ok - 0\n']);
    }
  });

  bashTest('check: what OSCAR knows is not there, is old, or is not the server\'s: said, and nothing compared', () => {
    installed();
    noted('tcp', [['45.33.32.156', 4444]]);
    const cases = [
      () => fs.rmSync(path.join(dataDir, 'run-destinations.txt')),
      () => known({ written: instant(Date.now() - 25 * 3600e3) }),
      () => known({ written: null }),
      () => known({ runs: null }),
      () => known({ written: 'yesterday' }),
      () => known({ written: '2026-13-45T99:00:00Z' }),
      () => known({ runs: 'many' }),
      () => put(path.join(dataDir, 'run-destinations.txt'), ''),
    ];
    for (const [i, change] of cases.entries()) {
      known();
      change();
      expect([i, check().out]).toEqual([i, 'unknown known_not_read 0\n']);
    }
    // A file of an hour ago is read.
    known({ written: instant(Date.now() - 3600e3) });
    expect(check().out).toBe('differs unknown_destination 1\n');
    // The data folder is read from the server's container when no setting names it; a container without one says so.
    fs.rmSync(path.join(stub, 'c', 'oscar', 'data'));
    expect(check().out).toBe('unknown known_not_read 0\n');
    expect(check({ OSCAR_DATA_DIR: sh(dataDir) }).out).toBe('differs unknown_destination 1\n');
  });

  bashTest('check: the runs\' network cannot be told, has IPv6, or is not the one the rules were written for: each said in its word', () => {
    installed();
    stubFile('c/oscar-runner/networks', 'oscar_deploy_runs oscar_deploy_default \n');
    network('oscar_deploy_default', { subnets: '172.19.0.0/16' });
    expect(check().out).toBe('unknown network_not_read 0\n');
    stubFile('c/oscar-runner/networks', 'oscar_deploy_runs \n');
    network('oscar_deploy_runs', { subnets: 'fd00:1::/64' });
    expect(check().out).toBe('unknown network_not_read 0\n');
    fs.rmSync(path.join(stub, 'c', 'oscar-runner'), { recursive: true });
    expect(check().out).toBe('unknown network_not_read 0\n');
    stubFile('c/oscar-runner/networks', 'oscar_deploy_runs \n');
    network('oscar_deploy_runs', { ipv6: 'true', subnets: `${SUBNET} fd00:1::/64` });
    expect(check().out).toBe('unknown ipv6_not_noted 0\n');
    network('oscar_deploy_runs', { subnets: '172.31.0.0/16' });
    expect(check().out).toBe('unknown network_changed 0\n');
    network('oscar_deploy_runs');
    expect(check().out).toBe('ok - 0\n');
    fs.rmSync(path.join(stub, 'nft', 'table'));
    expect(check().out).toBe('unknown network_changed 0\n');
    // `check` never changes the rules: that is the timer's.
    expect(nftAsked(/^(-c )?-f /)).toEqual([]);
  });

  bashTest('check: what was noted cannot be read: said, never taken for "nothing noted"; an element it does not read is never passed over', () => {
    installed();
    known({ runs: 2 });
    noted('tcp', [['203.0.113.10', 443]]);
    expect(check({ NFT_LIST_FAILS: '1' }).out).toBe('unknown destinations_not_read 0\n');
    expect(check({ STUB_UID: '1000' }).out).toBe('unknown destinations_not_read 0\n');
    const odd = [
      'not json at all',
      '[]',
      '{"nftables":[{"metainfo":{}}]}',
      JSON.stringify({ nftables: [{ set: { name: 'seen_tcp', elem: [{ elem: { val: { concat: ['203.0.113.10', 443] }, expires: 9 } }, { elem: { val: { concat: ['45.33.32.156'] } } }] } }] }),
      JSON.stringify({ nftables: [{ set: { name: 'seen_tcp', elem: [{ elem: { val: { concat: ['45.33.32.156', 'https'] } } }] } }] }),
      JSON.stringify({ nftables: [{ set: { name: 'seen_tcp', elem: [{ elem: { val: '45.33.32.156' } }] } }] }),
      JSON.stringify({ nftables: [{ set: { name: 'seen_tcp', elem: [{ prefix: { addr: '45.33.32.0', len: 24 } }] } }] }),
      JSON.stringify({ nftables: [{ set: { name: 'seen_tcp', elem: [{ elem: { val: { concat: ['45.33.32.156', true] } } }] } }] }),
      JSON.stringify({ nftables: [{ set: { name: 'seen_tcp', elem: [{ elem: { val: { concat: ['not-an-address', 443] } } }] } }] }),
      JSON.stringify({ nftables: [{ set: { name: 'seen_tcp', elem: [{ elem: { val: { concat: ['2001:db8::1', 443] } } }] } }] }),
      JSON.stringify({ nftables: [{ set: { name: 'seen_tcp', elem: [{ elem: { val: { concat: ['45.33.32.156', 70000] } } }] } }] }),
      JSON.stringify({ nftables: [{ set: { name: 'seen_tcp', elem: [{ elem: { val: { concat: ['45.33.32.156', -1] } } }] } }] }),
      JSON.stringify({ nftables: [{ set: { name: 'seen_tcp', elem: [{ elem: { val: { concat: ['45.33.32.156 tcp 443 9 api.provider.example', 443] } } }] } }] }),
      '',
    ];
    for (const [i, json] of odd.entries()) {
      stubFile('nft/seen_tcp.json', json);
      expect([i, check().out]).toEqual([i, 'unknown destinations_not_read 0\n']);
    }
    // An element without the seconds it has left, or written without them, is read all the same.
    stubFile('nft/seen_tcp.json', JSON.stringify({ nftables: [{ set: { name: 'seen_tcp', elem: [{ concat: ['45.33.32.156', 4444] }, { elem: { val: { concat: ['203.0.113.10', 443] } } }] } }] }));
    expect(check().out).toBe('differs unknown_destination 1\n');
  });

  bashTest('check: one line of three words whatever it finds, and it always ends well', () => {
    const every = [check()];
    installed();
    every.push(check(), check({ NFT_FAILS: '1' }), check({ NFT_LIST_FAILS: '1' }), check({ STUB_UID: '1000' }));
    noted('tcp', [['45.33.32.156', 4444]]);
    every.push(check());
    fs.rmSync(path.join(dataDir, 'run-destinations.txt'));
    every.push(check());
    for (const r of every) {
      expect(r.code).toBe(0);
      expect(r.out).toMatch(/^(ok - 0|skipped not_installed 0|unknown [a-z0-9_]+ 0|differs unknown_destination [1-9][0-9]*)\n$/);
    }
  });

  // ── show, forget, selftest, remove ────────────────────────────────────────
  bashTest('show: each destination with what it is known by, or NOT KNOWN, and when it was last seen', () => {
    installed();
    noted('tcp', [['203.0.113.10', 443, 172800 - 120], ['45.33.32.156', 4444, 172800 - 7200], ['9.9.9.9', 53, 100]]);
    noted('udp', [['213.186.33.99', 53, 172800 - 60]]);
    const r = run(['show']);
    expect([r.code, r.err]).toEqual([0, '']);
    const rows = r.out.trim().split('\n').map((l) => l.trim().split(/\s{2,}|\s(?=\d+ min)/).join('|'));
    expect(rows[0]).toBe('ADDRESS|PROTO PORT|LAST SEEN|KNOWN AS');
    expect(r.out).toMatch(/^9\.9\.9\.9 +tcp +53 +2878 min ago +NOT KNOWN$/m);
    expect(r.out).toMatch(/^45\.33\.32\.156 +tcp +4444 +120 min ago +NOT KNOWN$/m);
    expect(r.out).toMatch(/^203\.0\.113\.10 +tcp +443 +2 min ago +api\.provider\.example$/m);
    expect(r.out).toMatch(/^213\.186\.33\.99 +udp +53 +1 min ago +\(resolver\)$/m);
    // In the order of the addresses.
    const order = r.out.split('\n').filter((l) => /^\d/.test(l)).map((l) => l.split(/\s+/)[0]);
    expect(order).toEqual(['9.9.9.9', '45.33.32.156', '203.0.113.10', '213.186.33.99']);
    expect(run(['show'], { STUB_UID: '1000' }).err).toContain('show needs root');
    expect(run(['show'], { NFT_LIST_FAILS: '1' }).err).toContain('could not be read');
  });

  bashTest('forget: one destination, named whole, is taken out; anything else is refused before the packet filter is asked', () => {
    installed();
    const r = run(['forget', '45.33.32.156', 'tcp', '4444']);
    expect([r.code, r.err]).toEqual([0, '']);
    expect(r.out).toContain('forgotten: 45.33.32.156 tcp 4444');
    expect(nftAsked(/^delete /)).toEqual([`delete element inet ${TABLE} seen_tcp { 45.33.32.156 . 4444 }`]);
    expect(run(['forget', '203.0.113.10', 'udp', '53']).code).toBe(0);
    expect(nftAsked(/^delete /)[1]).toBe(`delete element inet ${TABLE} seen_udp { 203.0.113.10 . 53 }`);
    forgetLogs();
    for (const args of [['forget'], ['forget', 'api.provider.example', 'tcp', '443'], ['forget', '45.33.32.156'], ['forget', '45.33.32.156', 'icmp', '0'],
      ['forget', '45.33.32.156', 'tcp', '44x'], ['forget', '45.33.32.156 }; flush ruleset; {', 'tcp', '443'], ['forget', '45.33.32.156', 'tcp', '443 }'], ['forget', '2001:db8::1', 'tcp', '443']]) {
      const refused = run(args);
      expect([args, refused.code]).toEqual([args, 2]);
    }
    expect(log('nft.log')).toEqual([]);
    const absent = run(['forget', '45.33.32.156', 'tcp', '4444'], { NFT_NO_ELEMENT: '1' });
    expect(absent.code).toBe(1);
    expect(absent.err).toContain('is not among the destinations noted');
    expect(run(['forget', '45.33.32.156', 'tcp', '4444'], { STUB_UID: '1000' }).err).toContain('forget needs root');
  });

  bashTest('selftest: by hand, the proof again; without the rules, or when the container cannot be asked, it says which', () => {
    installed();
    noted('tcp', []);
    const r = run(['selftest']);
    expect([r.code, r.err]).toEqual([0, '']);
    expect(r.out).toContain('noting works');
    expect(run(['selftest'], { NOTES: '0', EXEC_FAILS: '1' }).err).toContain('could not be asked to open a connection');
    noted('tcp', []);
    const silent = run(['selftest'], { NOTES: '0' });
    expect(silent.code).toBe(1);
    expect(silent.err).toContain('was NOT noted');
    fs.rmSync(path.join(stub, 'nft', 'table'));
    expect(run(['selftest']).err).toContain('the rules are not there');
    expect(run(['selftest'], { STUB_UID: '1000' }).err).toContain('selftest needs root');
  });

  bashTest('remove: the timer, the units, the rules, what was remembered and the copy; `check` then says nothing is installed', () => {
    installed();
    const r = run(['remove']);
    expect([r.code, r.err]).toEqual([0, '']);
    expect(log('systemctl.log')).toEqual(['disable --now oscar-run-destinations.timer', 'daemon-reload']);
    expect(fs.readdirSync(units)).toEqual([]);
    expect(fs.readdirSync(sbin)).toEqual([]);
    expect(fs.existsSync(state)).toBe(false);
    expect(fs.existsSync(path.join(stub, 'nft', 'table'))).toBe(false);
    expect(nftAsked(/^delete table /)).toEqual([`delete table inet ${TABLE}`]);
    expect(check().out).toBe('skipped not_installed 0\n');
    // Removed twice: nothing to do, nothing fails.
    expect(run(['remove']).code).toBe(0);
    expect(run(['remove'], { STUB_UID: '1000' }).err).toContain('remove needs root');
  });

  // ── From a terminal (#1680) ───────────────────────────────────────────────
  // bash replaces LINES and COLUMNS after each command when its error output
  // is a terminal: a script that keeps something in a variable of those names
  // loses it there, and nowhere else. The daily check and an administrator at
  // the machine both run this one; util-linux's "script" gives a terminal.
  const hasTerminal = process.platform === 'linux' && spawnSync('script', ['--version'], { encoding: 'utf8' }).status === 0;
  const terminalTest = hasTerminal && canRun ? test : test.skip;
  terminalTest('from a terminal: `check` and `show` say what they say without one', () => {
    installed();
    known({ runs: 3 });
    noted('tcp', [['203.0.113.10', 443], ['45.33.32.156', 4444]]);
    const inTerminal = (command) => {
      const r = spawnSync('script', ['-qec', `stty rows 31 cols 97 && exec bash "$RD_UNDER_TEST" ${command}`, '/dev/null'], { encoding: 'utf8', env: envOf({ RD_UNDER_TEST: sh(SCRIPT) }), stdio: ['ignore', 'pipe', 'pipe'] });
      return { code: r.status, all: `${r.stdout}${r.stderr}`.replaceAll('\r', '') };
    };
    const checked = inTerminal('check');
    expect(checked.all).not.toMatch(/unbound variable|command not found/);
    expect([checked.code, checked.all.trim()]).toEqual([0, 'differs unknown_destination 1']);
    const shown = inTerminal('show');
    expect(shown.code).toBe(0);
    expect(shown.all).toMatch(/^45\.33\.32\.156 +tcp +4444 +\d+ min ago +NOT KNOWN$/m);
  });
});
