/**
 * Copyright [2027] [International Union of Railways (UIC)]
 *
 *    Licensed under the Apache License, Version 2.0 (the "License");
 *    you may not use this file except in compliance with the License.
 *    You may obtain a copy of the License at
 *        http://www.apache.org/licenses/LICENSE-2.0
 */

/**
 * OSCAR_Deploy/scripts/oscar-ssh-sessions.sh (#1818): on a Docker host, the
 * sessions opened over SSH are read in the journal every minute, and those a
 * person opened are left where the server reads them.
 *
 *  - As written: nothing it installs stands where a session is opened (no
 *    file of sshd or of PAM is written, no program is started by a login),
 *    it asks the journal for sshd's own lines only, and the files it writes
 *    are a fixed list.
 *  - Run (Linux; skipped on Windows unless OSCAR_TEST_BASH=1): on a stand-in
 *    machine. journalctl, sshd, systemctl, docker, getent and id are commands
 *    of this file, which answer what a test wrote for them and keep what they
 *    were asked. The keys are real ones, made here, and their fingerprints
 *    are computed here as sshd computes them: what the script reads of an
 *    authorized-keys file is compared with that.
 *
 * That a real sshd writes the lines read here in a real journal, and that a
 * session opens the same when the reading is broken, is proved on a machine:
 * the CI job "Docker host" (.github/workflows/ci-kubernetes.yml).
 */

'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const H = require('../../src/utils/hostCheck');
const S = require('../../src/utils/hostSessions');

const REPO_ROOT = path.join(__dirname, '..', '..', '..');
const SCRIPTS = path.join(REPO_ROOT, 'OSCAR_Deploy', 'scripts');
const SCRIPT = path.join(SCRIPTS, 'oscar-ssh-sessions.sh');
const text = fs.readFileSync(SCRIPT, 'utf8');
const hostCheck = fs.readFileSync(path.join(SCRIPTS, 'oscar-host-check.sh'), 'utf8');
// The script without its comment lines.
const code = text.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
// The code without the list of the tools an installation looks for: the names of the commands stand there too.
const calls = code.replace(/for tool in [^;]+;/, '');
const NAME = 'oscar-ssh-sessions';
const DEPLOY = '/usr/local/sbin/oscar-refresh-collection';

// ── Keys, as OpenSSH writes and names them ───────────────────────────
const sshString = (value) => { const b = Buffer.from(value); const n = Buffer.alloc(4); n.writeUInt32BE(b.length); return Buffer.concat([n, b]); };
// A number as SSH writes it: with a zero before a first byte of 128 or more.
const mpint = (b64url) => { const b = Buffer.from(b64url, 'base64url'); return sshString(b[0] & 0x80 ? Buffer.concat([Buffer.from([0]), b]) : b); };
function keyOf(kind) {
  if (kind === 'ed25519') {
    const raw = crypto.generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'der' }).subarray(-32);
    return { type: 'ssh-ed25519', form: 'ED25519', blob: Buffer.concat([sshString('ssh-ed25519'), sshString(raw)]) };
  }
  if (kind === 'rsa') {
    const jwk = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ format: 'jwk' });
    return { type: 'ssh-rsa', form: 'RSA', blob: Buffer.concat([sshString('ssh-rsa'), mpint(jwk.e), mpint(jwk.n)]) };
  }
  const jwk = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ format: 'jwk' });
  const point = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]);
  return { type: 'ecdsa-sha2-nistp256', form: 'ECDSA', blob: Buffer.concat([sshString('ecdsa-sha2-nistp256'), sshString('nistp256'), sshString(point)]) };
}
function key(kind = 'ed25519') {
  const made = keyOf(kind);
  const print = `SHA256:${crypto.createHash('sha256').update(made.blob).digest('base64').replace(/=+$/, '')}`;
  return { ...made, b64: made.blob.toString('base64'), print, said: `${made.form} ${print}` };
}
// A line of an authorized-keys file.
const keyLine = (k, { options = '', comment = '' } = {}) => `${options ? `${options} ` : ''}${k.type} ${k.b64}${comment ? ` ${comment}` : ''}`;
const DEPLOY_OPTIONS = `command="${DEPLOY}",no-agent-forwarding,no-port-forwarding,no-pty,no-X11-forwarding`;

describe('oscar-ssh-sessions.sh, as written', () => {
  test('plain shell with Unix line ends, strict on unset names, and every word of a file is text', () => {
    expect(text.startsWith('#!/usr/bin/env bash\n')).toBe(true);
    expect(text.includes('\r')).toBe(false);
    expect(text).toMatch(/^set -uo pipefail$/m);
    expect(text).toMatch(/^set -f$/m);
    expect(text).toMatch(/^export LC_ALL=C$/m);
    expect(text).toMatch(/^export TZ=UTC$/m);
  });

  // The rule of #1818: a login never depends on it.
  test('nothing of it stands where a session is opened: no file of sshd or of PAM is named, and sshd is only asked its settings', () => {
    for (const word of [/\/etc\/ssh/, /\/etc\/pam/, /\bpam_/i, /sshd_config/, /\bsshrc\b/, /ForceCommand/i, /\.bashrc|\.profile|\/etc\/profile/, /\bwall\b/, /(^|[\s|;(])mailx?\s/m, /\bsendmail\b/, /\bcurl\b/, /\bwget\b/, /\bnc\b/]) {
      expect([String(word), word.test(code)]).toEqual([String(word), false]);
    }
    expect(code.match(/\bsshd -[A-Za-z]+[^|]*/g).map((call) => call.trim())).toEqual(['sshd -T -C "user=$account" 2>/dev/null', 'sshd -T 2>/dev/null']);
    // No service of the machine is stopped, started again or reloaded: the timer of its own is all systemd is asked.
    expect(calls.length).toBeLessThan(code.length);
    const asked = [...calls.matchAll(/\bsystemctl ([a-z-]+)((?: --[a-z]+)*) ?("?\$NAME\.timer"?)?/g)].map((m) => `${m[1]}${m[2]}${m[3] ? ' timer' : ''}`);
    expect([...new Set(asked)].sort()).toEqual(['daemon-reload', 'disable --now timer', 'enable --now timer', 'is-active --quiet timer']);
    expect(code).not.toMatch(/systemctl (restart|reload|stop|start|kill|mask)\b/);
    // The units: a timer and a service that is started by nothing else, and ends by itself.
    const units = code.slice(code.indexOf('cat > "$UNITS/$NAME.service"'), code.indexOf('systemctl daemon-reload'));
    expect(units).toContain('Type=oneshot');
    expect(units).toContain('ExecStart=$SBIN/$NAME pass');
    expect(units).toContain('TimeoutStartSec=60');
    expect(units).toContain('EnvironmentFile=-$SETTINGS');
    expect(units).toContain('OnUnitActiveSec=1min');
    expect(units).toContain('WantedBy=timers.target');
    expect(units).not.toMatch(/\b(Before|After|Requires|Wants|BindsTo|PartOf|RequiredBy|OnFailure)=/);
    expect(units.match(/WantedBy=.*/g)).toEqual(['WantedBy=timers.target']);
  });

  test('the journal is asked for sshd\'s own lines, told by what the journal notes of the writer', () => {
    // The calls: the command followed by what it is asked (the word also stands in a message).
    const found = code.match(/journalctl [_-][^\n]*/g);
    expect(calls.match(/\bjournalctl\b(?!\))/g)).toHaveLength(2);
    expect(found).toHaveLength(2);
    for (const call of found) expect(call).toBe('journalctl _UID=0 _COMM=sshd _COMM=sshd-session -o short-unix --no-pager --quiet \\');
    expect(code.match(/--cursor-file="\$place"/g)).toHaveLength(2);
    // Only what sshd says it accepted is a session.
    expect(text).toMatch(/^ACCEPTED_RE='\^\(\[0-9\]\{9,11\}\)\\\.\[0-9\]\{1,9\} \[\^ \]\+ sshd\(-session\)\?\\\[\[0-9\]\{1,10\}\\\]: Accepted \(\.\*\)\$'$/m);
    // The lines of a pass are chosen by that same opening, before they are counted: the two are one form.
    const whole = text.match(/^ACCEPTED_RE='(.*)'$/m)[1];
    const opening = text.match(/^ACCEPTED_LINE='(.*)'$/m)[1];
    expect(opening).toBe(whole.replace('^([0-9]{9,11})', '^[0-9]{9,11}').replace(/\(\.\*\)\$$/, ''));
    expect(opening.startsWith('^')).toBe(true);
    expect(code.match(/\bgrep -E [^\n|]*/g).map((l) => l.trim())).toEqual(['grep -E "$ACCEPTED_LINE" "$WORK/journal"']);
    expect(code).toContain('grep -E "$ACCEPTED_LINE" "$WORK/journal" | tail -n "$MAX_A_PASS")');
  });

  test('docker is asked to read only: where the server\'s data folder is', () => {
    expect([...new Set([...calls.matchAll(/\bdocker ([a-z]+)\b/g)].map((m) => m[1]))]).toEqual(['inspect']);
  });

  test('what it writes is a fixed list: its copy, its two units, its own folder, and the one file the server reads', () => {
    expect(code.match(/\binstall -[^\n]*/g)).toEqual(['install -m 755 "$0" "$SBIN/$NAME" || fail "the copy in $SBIN could not be written"; fi']);
    expect(code.match(/\bchmod\b[^\n;|&]*/g).map((l) => l.trim())).toEqual(['chmod 700 "$STATE"', 'chmod 644 "$WORK/result"']);
    expect(code.match(/\bmkdir\b[^\n;|&]*/g).map((l) => l.trim())).toEqual(['mkdir -p "$STATE"']);
    expect(code.match(/\bcp\b[^\n;|&]*/g).map((l) => l.trim())).toEqual(['cp "$STATE/cursor" "$WORK/cursor"']);
    expect(code.match(/\brm -[^\n;|&]*/g).map((l) => l.trim())).toEqual([
      'rm -f "$place"', 'rm -rf "$WORK"\' EXIT', 'rm -f "$dir/.ssh-sessions.$$"',
      'rm -f "$UNITS/$NAME.timer" "$UNITS/$NAME.service"', 'rm -f "$dir/$RESULT"', 'rm -rf "$STATE"', 'rm -f "$SBIN/$NAME"',
    ]);
    expect(code.match(/\bmv -[^\n;|&]*/g).map((l) => l.trim())).toEqual([
      'mv -fT "$WORK/sessions" "$STATE/.sessions.$$"', 'mv -fT "$STATE/.sessions.$$" "$STATE/sessions"',
      'mv -fT "$WORK/result" "$dir/.ssh-sessions.$$"', 'mv -fT "$dir/.ssh-sessions.$$" "$dir/$RESULT"',
      'mv -fT "$WORK/cursor" "$STATE/.cursor.$$"', 'mv -fT "$STATE/.cursor.$$" "$STATE/cursor"',
    ]);
    // Every redirection to a file: its own folder, its work folder, its units, or nowhere.
    const targets = [...code.replace(/^usage\(\) [^\n]*$/m, '').matchAll(/(?<![&<>-])>\s*("?[^\s;|)&]+)/g)].map((m) => m[1]).filter((t) => t !== '(');
    expect([...new Set(targets)].sort()).toEqual(['"$STATE/last"', '"$STATE/lock"', '"$UNITS/$NAME.service"', '"$UNITS/$NAME.timer"', '"$WORK/new"', '"$WORK/result"', '"$WORK/sessions"', '"$out"', '/dev/null']);
    expect(code).not.toMatch(/>>/);
    for (const word of [/\bsed -i\b/, /\bchown\b/, /\btee\b/, /^\s*sudo\b/m, /\bapt(-get)?\b/, /\bdd\b/, /\btruncate\b/]) expect([String(word), word.test(code)]).toEqual([String(word), false]);
    // An authorized-keys file is opened once, for reading, through a name the loop gives: it is read to a
    // size, and the file system is asked of that same open file once it is read.
    expect(code.match(/8< "\$file"/g)).toHaveLength(1);
    expect(code).toContain('done < <(head -c "$MAX_KEYS_BYTES" <&8)\n      said=$(stat -c \'%Z %s\' - <&8 2>/dev/null) || said=""\n    } 8< "$file"');
    expect(code).not.toMatch(/done < "\$file"/);
    expect(calls.match(/\bstat\b[^\n]*/g)).toHaveLength(1);
    // An installation looks for the two tools of that reading, with the others.
    expect(code).toContain('for tool in journalctl systemctl docker flock sshd getent sha256sum base64 stat head;');
    expect(code).not.toMatch(/authorized_keys[^\n]*>/);
  });

  test('the result is made in a folder of the pass\'s own, then moved under the name the server reads', () => {
    expect(code).toContain('WORK=$(mktemp -d "$(work_parent)/$NAME.XXXXXX") || not_written "no folder to work in"');
    expect(code).toContain('work_parent() { if [ -d /run ] && [ -w /run ]; then printf /run; else printf \'%s\' "${TMPDIR:-/tmp}"; fi; }');
    expect(text).toMatch(/^RESULT=ssh-sessions\.json$/m);
    expect(path.basename(S.sessionsPath({}))).toBe('ssh-sessions.json');
  });

  test('the key of a promotion is the one the hardening guide pins: that command, and how long and how many the server tells are the server\'s figures', () => {
    expect(text).toMatch(new RegExp(`^DEPLOY_COMMAND=${DEPLOY}$`, 'm'));
    const hardening = fs.readFileSync(path.join(REPO_ROOT, 'Documentation', 'Server_Operations', 'OSCAR - Server Hardening.md'), 'utf8');
    expect(hardening).toContain(`| OSCAR | \`ubuntu\` | \`${DEPLOY}\` |`);
    const setup = fs.readFileSync(path.join(REPO_ROOT, 'Documentation', 'Server_Operations', 'auto-deploy-setup.md'), 'utf8');
    expect(setup).toContain(`echo '${DEPLOY_OPTIONS} ssh-ed25519 AAAA... github-actions-oscar-deploy' >> ~/.ssh/authorized_keys`);
    expect(Number(text.match(/^TOLD_S=(\d+)$/m)[1])).toBe(S.TOLD_FOR_S);
    expect(Number(text.match(/^MAX_TOLD=(\d+)$/m)[1])).toBe(S.MAX_SESSIONS);
    expect(Number(text.match(/^KEPT_S=(\d+)$/m)[1])).toBe(30 * 86400);
  });

  test('every word `check` can say is the server\'s for the line "sessions", and the daily check takes each of them', () => {
    const body = code.slice(code.indexOf('\ncheck() {'), code.indexOf('\nshow() {'));
    const said = [...body.matchAll(/echo "(differs|unknown) ([a-z_]+) 0 0"/g)].map((m) => `${m[1]} ${m[2]}`);
    expect(said.length).toBeGreaterThan(6);
    // no_alertmanager is the daily check's own word: it knows whether this host has an Alertmanager.
    expect([...new Set(said.map((s) => s.split(' ')[1]))].sort()).toEqual(H.CODES.sessions.filter((c) => c !== 'no_alertmanager').sort());
    for (const pair of new Set(said)) expect([pair, hostCheck.includes(`"${pair}"`)]).toEqual([pair, true]);
    expect(body).toContain('echo "ok - $persons $promotions"');
    expect(hostCheck).toContain('oscar-ssh-sessions:oscar-ssh-sessions.sh');
  });

  // The server keeps a member of a session that has the form the script writes.
  test('the forms of a session\'s members are the server\'s', () => {
    const form = (name) => new RegExp(text.match(new RegExp(`^${name}='([^']+)'$`, 'm'))[1]);
    const from = (value) => form('IPV4_RE').test(value) || form('IPV6_RE').test(value);
    const samples = {
      account: [[form('ACCOUNT_RE')], ['root', 'ubuntu', '_apt', 'first.last', 'svc-1', 'a@b', 'u'.repeat(64), 'u'.repeat(65), '', '-x', 'a b', 'a;b', 'a"b', 'é', '.x', 'x/y']],
      method: [[form('METHOD_RE')], ['publickey', 'password', 'keyboard-interactive/pam', 'none', 'Publickey', 'p k', '', 'x'.repeat(40), 'x'.repeat(41), 'gssapi-with-mic', '9x']],
      key_name: [[form('KEY_NAME_RE')], ['laptop', 'me@host', 'a', 'a+b', 'a.b_c-d', 'k'.repeat(64), 'k'.repeat(65), '', '-a', 'a b', 'a"b', '@a', 'a/b']],
    };
    for (const [name, [[script], values]] of Object.entries(samples)) {
      for (const value of values) expect([name, value, script.test(value)]).toEqual([name, value, S.FORMS[name].test(value)]);
    }
    for (const value of ['192.0.2.7', '2001:db8::7', '::1', 'fe80::1%eth0', '::ffff:192.0.2.7', '192.0.2', 'host.example', '', 'a:b:c:g::1', '1:2%', '::1%eth0;x', `${'1'.repeat(40)}::1`, '192.0.2.7.5']) {
      expect(['from', value, from(value)]).toEqual(['from', value, S.FORMS.from.test(value)]);
    }
    const keyForm = form('KEY_FORM_RE'); const print = form('FINGERPRINT_RE');
    for (const [kind, fingerprint] of [['ED25519', `SHA256:${'a'.repeat(43)}`], ['ED25519-SK', `SHA256:${'+/'.repeat(21)}A`], ['RSA', `SHA256:${'a'.repeat(42)}`], ['rsa', `SHA256:${'a'.repeat(43)}`], ['RSA', `MD5:${'a'.repeat(43)}`], ['R', `SHA256:${'a'.repeat(43)}`], ['RSA', `SHA256:${'a'.repeat(44)}`]]) {
      expect([kind, fingerprint, keyForm.test(kind) && print.test(fingerprint)]).toEqual([kind, fingerprint, S.FORMS.key.test(`${kind} ${fingerprint}`)]);
    }
  });
});

// ── Run ──────────────────────────────────────────────────────────────
// OSCAR_TEST_BASH=1 runs them on Windows too, under Git Bash.
const hasBash = (process.platform !== 'win32' || process.env.OSCAR_TEST_BASH === '1')
  && spawnSync('bash', ['-c', 'command -v awk && command -v cmp && command -v install && command -v mktemp && command -v flock && command -v base64 && command -v sha256sum && date -u -d 2026-12-23T21:00:00Z +%s'], { encoding: 'utf8' }).status === 0;
const bashTest = hasBash ? test : test.skip;

const ID_STUB = `#!/usr/bin/env bash
if [ "\${1:-}" = "-u" ]; then echo "\${STUB_UID:-0}"; else echo "uid=\${STUB_UID:-0}"; fi
`;
const DOCKER_STUB = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$STUB_DIR/docker.log"
[ "$1" = inspect ] || { echo "docker stub: not a read: $*" >> "$STUB_DIR/unexpected.log"; exit 1; }
case "$*" in *'"/app/data"'*) ;; *) echo "docker stub: $*" >> "$STUB_DIR/unexpected.log"; exit 1 ;; esac
[ -f "$STUB_DIR/c/$2/data" ] || exit 1
cat "$STUB_DIR/c/$2/data"
`;
// systemd, for the one timer: enabled and started, stopped, asked whether it runs.
const SYSTEMCTL_STUB = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$STUB_DIR/systemctl.log"
[ "\${SYSTEMCTL_FAILS:-0}" = 1 ] && exit 1
case "$*" in
  daemon-reload) ;;
  "enable --now ${NAME}.timer") : > "$STUB_DIR/timer-active" ;;
  "disable --now ${NAME}.timer") rm -f "$STUB_DIR/timer-active" ;;
  "is-active --quiet ${NAME}.timer") [ -f "$STUB_DIR/timer-active" ] || exit 3 ;;
  *) echo "systemctl stub: $*" >> "$STUB_DIR/unexpected.log"; exit 1 ;;
esac
exit 0
`;
const SSHD_STUB = `#!/usr/bin/env bash
printf '%s\\n' "sshd $*" >> "$STUB_DIR/commands.log"
[ "\${SSHD_FAILS:-0}" = 1 ] && exit 1
# Its settings, or those it has for one account (a file a test wrote for it).
case "$*" in
  "-T") cat "$STUB_DIR/sshd" ;;
  "-T -C user="*) account="\${3#user=}"; if [ -f "$STUB_DIR/sshd.$account" ]; then cat "$STUB_DIR/sshd.$account"; else cat "$STUB_DIR/sshd"; fi ;;
  *) echo "sshd stub: $*" >> "$STUB_DIR/unexpected.log"; exit 1 ;;
esac
`;
// The file system, asked when an authorized-keys file was last changed and how long it is. On a host the
// file is older than the sessions the journal holds; here it is written by the test, a moment before the
// pass. So: an hour ago, unless a test says when (the file "keys-changed"). The length is the real one,
// asked of the real tool (the next \`stat\` of the path) for the very file the script holds open. A test
// that removes this stand-in runs the script on what the file system itself says.
const STAT_STUB = `#!/usr/bin/env bash
[ "$*" = "-c %Z %s -" ] || { echo "stat stub: $*" >> "$STUB_DIR/unexpected.log"; exit 1; }
[ "\${STAT_FAILS:-0}" = 1 ] && exit 1
size=$(PATH="\${PATH#*:}" stat -c %s -) || exit 1
if [ -f "$STUB_DIR/keys-changed" ]; then read -r changed < "$STUB_DIR/keys-changed"; else changed=$(( $(date +%s) - 3600 )); fi
printf '%s %s\\n' "$changed" "$size"
`;
const GETENT_STUB = `#!/usr/bin/env bash
printf '%s\\n' "getent $*" >> "$STUB_DIR/commands.log"
[ "$1" = passwd ] && [ $# = 2 ] || { echo "getent stub: $*" >> "$STUB_DIR/unexpected.log"; exit 1; }
grep -F -- "$2:" "$STUB_DIR/passwd" | awk -F: -v account="$2" '$1 == account' | grep . || exit 2
`;
// The journal: a file of lines as "journalctl -o short-unix" prints them. A
// place in it is the number of lines read; it is written after a call that
// showed a line, as journalctl does. With no place, the lines of the last
// quarter of an hour are shown, as "--since -15min" asks.
const JOURNALCTL_STUB = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$STUB_DIR/journalctl.log"
[ "\${JOURNAL_FAILS:-0}" = 1 ] && exit 1
case "$*" in "_UID=0 _COMM=sshd _COMM=sshd-session -o short-unix --no-pager --quiet --cursor-file="*) ;; *) echo "journalctl stub: $*" >> "$STUB_DIR/unexpected.log"; exit 1 ;; esac
place=""; since=""
while [ $# -gt 0 ]; do
  case "$1" in
    --cursor-file=*) place="\${1#--cursor-file=}" ;;
    --since) since="$2"; shift ;;
  esac
  shift
done
journal="$STUB_DIR/journal"
[ -f "$journal" ] || : > "$journal"
total=$(wc -l < "$journal")
after=0
if [ -s "$place" ]; then
  [ -z "$since" ] || { echo "journalctl stub: a place and --since" >> "$STUB_DIR/unexpected.log"; exit 1; }
  # A place the journal no longer has.
  [ "\${JOURNAL_FORGOT:-0}" = 1 ] && exit 1
  read -r after < "$place"
  after="\${after#s=}"
  [[ "$after" =~ ^[0-9]+$ ]] || exit 1
  tail -n "+$((after + 1))" "$journal"
else
  [ "$since" = "-15min" ] || { echo "journalctl stub: no place and --since '$since'" >> "$STUB_DIR/unexpected.log"; exit 1; }
  awk -v from="$(( $(date +%s) - 900 ))" '{ split($1, t, "."); if (t[1] >= from) print }' "$journal"
fi
if [ "$total" -gt "$after" ]; then printf 's=%s\\n' "$total" > "$place"; fi
exit 0
`;

describe('oscar-ssh-sessions.sh, run', () => {
  jest.setTimeout(240000);
  let template; let root; let stub; let state; let sbin; let units; let dataDir; let homes; let pid = 4000;
  const sh = (p) => p.split(path.sep).join('/');
  const put = (file, body) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, body); };
  const stubFile = (name, body) => put(path.join(stub, name), Array.isArray(body) ? `${body.join('\n')}\n` : body);
  const instant = (s) => `${new Date(s * 1000).toISOString().slice(0, 19)}Z`;
  const nowS = () => Math.floor(Date.now() / 1000);
  // Keys made once for the file: making an RSA key takes a moment.
  const person = key(); const promotion = key(); const rsa = key('rsa'); const ecdsa = key('ecdsa'); const other = key();

  // What sshd writes in the journal, as "journalctl -o short-unix" prints it.
  const entry = (said, { at = nowS() - 30, program = 'sshd' } = {}) => { pid += 1; return `${at}.${String(pid).padStart(6, '0')} thishost ${program}[${pid}]: ${said}`; };
  const accepted = (k, { account = 'ubuntu', from = '192.0.2.7', port = 50122, ...when } = {}) => entry(`Accepted publickey for ${account} from ${from} port ${port} ssh2: ${k.said}`, when);
  const journal = (...lines) => stubFile('journal', lines.length ? lines : '');
  const more = (...lines) => fs.appendFileSync(path.join(stub, 'journal'), `${lines.join('\n')}\n`);
  // The authorized-keys file of an account, where sshd says it reads it.
  const authorized = (account, lines, file = '.ssh/authorized_keys') => put(path.join(homes, account, file), `${lines.join('\n')}\n`);
  const account = (name) => { fs.mkdirSync(path.join(homes, name), { recursive: true }); fs.appendFileSync(path.join(stub, 'passwd'), `${name}:x:1000:1000::${sh(path.join(homes, name))}:/bin/bash\n`); };

  beforeAll(() => {
    if (!hasBash) return;
    template = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-ss-template-'));
    const bin = path.join(template, 'bin');
    put(path.join(bin, 'id'), ID_STUB);
    put(path.join(bin, 'docker'), DOCKER_STUB);
    put(path.join(bin, 'systemctl'), SYSTEMCTL_STUB);
    put(path.join(bin, 'sshd'), SSHD_STUB);
    put(path.join(bin, 'getent'), GETENT_STUB);
    put(path.join(bin, 'stat'), STAT_STUB);
    put(path.join(bin, 'journalctl'), JOURNALCTL_STUB);
    for (const name of fs.readdirSync(bin)) fs.chmodSync(path.join(bin, name), 0o755);
  });
  afterAll(() => { if (template) fs.rmSync(template, { recursive: true, force: true }); });

  // A host with its server, an account with a person's key and the deploy key; nothing installed yet.
  beforeEach(() => {
    if (!hasBash) return;
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-ss-'));
    fs.cpSync(template, root, { recursive: true });
    stub = path.join(root, 'stub');
    state = path.join(root, 'state');
    sbin = path.join(root, 'sbin');
    units = path.join(root, 'units');
    dataDir = path.join(root, 'data');
    homes = path.join(root, 'home');
    for (const dir of [sbin, units, dataDir, stub, homes]) fs.mkdirSync(dir, { recursive: true });
    stubFile('c/oscar/data', `${sh(dataDir)}\n`);
    stubFile('sshd', ['port 22', 'loglevel INFO', 'authorizedkeysfile .ssh/authorized_keys .ssh/authorized_keys2', 'passwordauthentication no']);
    stubFile('passwd', 'root:x:0:0:root:/nonexistent-root:/bin/bash\n');
    account('ubuntu');
    authorized('ubuntu', [keyLine(person, { comment: 'me@laptop' }), keyLine(promotion, { options: DEPLOY_OPTIONS, comment: 'github-actions-oscar-deploy' })]);
    journal();
  });
  afterEach(() => { if (root) fs.rmSync(root, { recursive: true, force: true }); });

  function envOf(extraEnv = {}) {
    const env = { ...process.env, PATH: `${path.join(root, 'bin')}${path.delimiter}${process.env.PATH}`, STUB_DIR: sh(stub),
      OSCAR_SSH_SESSIONS_SBIN: sh(sbin), OSCAR_SSH_SESSIONS_UNITS: sh(units), OSCAR_SSH_SESSIONS_STATE: sh(state), ...extraEnv };
    for (const name of ['OSCAR_CONTAINER', 'OSCAR_DATA_DIR']) if (!(name in extraEnv)) delete env[name];
    return env;
  }
  function run(args, extraEnv = {}) {
    const r = spawnSync('bash', [sh(SCRIPT), ...args], { encoding: 'utf8', env: envOf(extraEnv) });
    return { code: r.status, out: r.stdout, err: r.stderr, all: `${r.stdout}${r.stderr}` };
  }
  const log = (name) => (fs.existsSync(path.join(stub, name)) ? fs.readFileSync(path.join(stub, name), 'utf8').trim().split('\n').filter(Boolean) : []);
  const forgetLogs = () => { for (const name of ['docker.log', 'systemctl.log', 'journalctl.log', 'commands.log']) fs.rmSync(path.join(stub, name), { force: true }); };
  const resultFile = () => path.join(dataDir, 'ssh-sessions.json');
  const result = () => JSON.parse(fs.readFileSync(resultFile(), 'utf8'));
  const pass = (extraEnv) => { const r = run(['pass'], extraEnv); expect([r.code, r.all]).toEqual([0, r.all]); return r; };
  const installed = () => { const r = run(['install']); expect([r.code, r.all]).toEqual([0, r.all]); forgetLogs(); return r; };
  const check = (args = [], extraEnv = {}) => run(['check', ...args], extraEnv);
  // This host's own list, a line a session.
  const listed = () => (fs.existsSync(path.join(state, 'sessions')) ? fs.readFileSync(path.join(state, 'sessions'), 'utf8').trim().split('\n').filter(Boolean).map((l) => l.split(' ')) : []);
  const kinds = () => listed().map((l) => l[8]);
  const told = (k, over = {}) => ({ opened_at: expect.any(String), account: 'ubuntu', method: 'publickey', key: k.said, key_name: '', from: '192.0.2.7', ...over });

  // ── install ────────────────────────────────────────────────────────────────
  bashTest('install: the copy, the two units, the timer started, and a first pass that leaves the file the server reads', () => {
    const r = run(['install']);
    expect([r.code, r.all]).toEqual([0, r.all]);
    expect(fs.readFileSync(path.join(sbin, NAME), 'utf8')).toBe(text);
    if (process.platform !== 'win32') expect(fs.statSync(path.join(sbin, NAME)).mode & 0o777).toBe(0o755);
    expect(fs.readFileSync(path.join(units, `${NAME}.service`), 'utf8')).toBe([
      '[Unit]', 'Description=OSCAR: the sessions opened over SSH are read in the journal (#1818)', '',
      '[Service]', 'Type=oneshot', `ExecStart=${sh(sbin)}/${NAME} pass`, 'EnvironmentFile=-/etc/default/oscar-host-check', `SyslogIdentifier=${NAME}`,
      '# Its lines at "notice"; systemd\'s own "Starting/Finished" every minute, at', '# "info", are left out of the journal.',
      'SyslogLevel=notice', 'LogLevelMax=notice', 'NoNewPrivileges=yes', 'PrivateTmp=yes', 'ProtectSystem=full', 'TimeoutStartSec=60', '',
    ].join('\n'));
    expect(fs.readFileSync(path.join(units, `${NAME}.timer`), 'utf8')).toBe([
      '[Unit]', 'Description=OSCAR: every minute, the sessions opened over SSH are read (#1818)', '',
      '[Timer]', 'OnBootSec=1min', 'OnUnitActiveSec=1min', 'AccuracySec=5s', '', '[Install]', 'WantedBy=timers.target', '',
    ].join('\n'));
    expect(log('systemctl.log')).toEqual(['daemon-reload', `enable --now ${NAME}.timer`]);
    expect(result()).toEqual({ format: 1, read_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/), sessions: [] });
    expect(r.out).toContain(`installed: ${sh(sbin)}/${NAME}, run every minute by ${NAME}.timer`);
    // The journal held no session: said, with what to do to see one read.
    expect(r.out).toContain('NOTE: no session opened over SSH was found in the last minutes of this host\'s journal.');
    expect(log('unexpected.log')).toEqual([]);
  });

  bashTest('install: the session it is run from is read at once, and said so', () => {
    journal(accepted(person, { at: nowS() - 120 }));
    const r = run(['install']);
    expect([r.code, r.all]).toEqual([0, r.all]);
    expect(r.out).toContain('1 session(s) read in the journal: 1 of a person, 0 of a promotion');
    expect(r.out).toContain('this host\'s journal is read: 1 session(s) listed');
    expect(r.out).not.toContain('NOTE:');
    expect(result().sessions).toEqual([told(person, { key_name: 'me@laptop' })]);
  });

  bashTest('install twice: the same files, and the sessions already read stay', () => {
    journal(accepted(person));
    installed();
    const before = fs.readdirSync(units).sort();
    const again = run(['install']);
    expect([again.code, again.all]).toEqual([0, again.all]);
    expect(fs.readdirSync(units).sort()).toEqual(before);
    expect(before).toEqual([`${NAME}.service`, `${NAME}.timer`]);
    expect(result().sessions).toHaveLength(1);
    // Run from its installed copy, it does not copy itself onto itself.
    const fromCopy = spawnSync('bash', [sh(path.join(sbin, NAME)), 'install'], { encoding: 'utf8', env: envOf() });
    expect([fromCopy.status, `${fromCopy.stdout}${fromCopy.stderr}`]).toEqual([0, `${fromCopy.stdout}${fromCopy.stderr}`]);
    expect(fs.readFileSync(path.join(sbin, NAME), 'utf8')).toBe(text);
  });

  bashTest('install: refused without root, without the server\'s data folder, or without a tool it needs; nothing is written then', () => {
    const nothing = () => [fs.readdirSync(units), fs.readdirSync(sbin), fs.existsSync(state), fs.readdirSync(dataDir)];
    const notRoot = run(['install'], { STUB_UID: '1000' });
    expect([notRoot.code, notRoot.err]).toEqual([1, `${NAME}: install needs root: run it with sudo\n`]);
    expect(nothing()).toEqual([[], [], false, []]);
    fs.rmSync(path.join(stub, 'c'), { recursive: true });
    const noData = run(['install']);
    expect(noData.code).toBe(1);
    expect(noData.err).toContain('the server\'s data folder was not found');
    expect(nothing()).toEqual([[], [], false, []]);
    stubFile('c/oscar/data', `${sh(dataDir)}\n`);
    fs.rmSync(path.join(root, 'bin', 'journalctl'));
    const folders = [path.join(root, 'bin'), ...process.env.PATH.split(path.delimiter).filter(Boolean)].map((folder, i) => {
      if (!fs.existsSync(path.join(folder, 'journalctl'))) return folder;
      const links = path.join(root, `path-${i}`);
      fs.mkdirSync(links);
      for (const name of fs.readdirSync(folder)) if (name !== 'journalctl') fs.symlinkSync(path.join(folder, name), path.join(links, name));
      return links;
    });
    const noTool = run(['install'], { PATH: folders.join(path.delimiter) });
    expect([noTool.code, noTool.err]).toEqual([1, `${NAME}: journalctl is needed and is not on this host\n`]);
    expect(nothing()).toEqual([[], [], false, []]);
  });

  bashTest('install: a timer systemd does not start is said, and is no installation that is in service', () => {
    const r = run(['install'], { SYSTEMCTL_FAILS: '1' });
    expect(r.code).toBe(1);
    expect(r.err).toContain('systemd could not read the new units');
    expect(check().out).toBe('differs timer_not_active 0 0\n');
  });

  // ── pass: what is read ─────────────────────────────────────────────────────
  bashTest('a session a person opened: the account, how it signed in, the key by its fingerprint and its name, the address and when', () => {
    const at = nowS() - 45;
    journal(accepted(person, { at }));
    const r = pass();
    expect(r.out).toBe(`${NAME}: 1 session(s) read in the journal: 1 of a person, 0 of a promotion\n`);
    const written = result();
    expect(written).toEqual({ format: 1, read_at: expect.any(String), sessions: [{ opened_at: instant(at), account: 'ubuntu', method: 'publickey', key: person.said, key_name: 'me@laptop', from: '192.0.2.7' }] });
    expect(Math.abs(Date.parse(written.read_at) - Date.now())).toBeLessThan(120000);
    // Read by the server, which is not root: everyone may read it, its owner alone writes it.
    if (process.platform !== 'win32') expect(fs.statSync(resultFile()).mode & 0o777).toBe(0o644);
    expect(fs.readdirSync(dataDir)).toEqual(['ssh-sessions.json']);
    // This host's own list is root's.
    if (process.platform !== 'win32') expect(fs.statSync(state).mode & 0o777).toBe(0o700);
    expect(fs.readdirSync(state).sort()).toEqual(['cursor', 'last', 'lock', 'sessions']);
    expect(log('unexpected.log')).toEqual([]);
    // Whatever the files of the shell that starts it are made with.
    fs.rmSync(resultFile());
    put(path.join(root, 'strict.sh'), 'umask 077\nexec bash "$1" pass\n');
    const strict = spawnSync('bash', [sh(path.join(root, 'strict.sh')), sh(SCRIPT)], { encoding: 'utf8', env: envOf() });
    expect([strict.status, strict.stderr]).toEqual([0, '']);
    if (process.platform !== 'win32') expect(fs.statSync(resultFile()).mode & 0o777).toBe(0o644);
  });

  bashTest('the server reads that file as the script wrote it', () => {
    const at = nowS() - 45;
    journal(accepted(person, { at }), accepted(promotion, { at: at + 1 }), entry('Accepted password for root from 2001:db8::7 port 22 ssh2', { at: at + 2 }));
    pass();
    const view = S.readHostSessions({ file: resultFile() });
    expect(view).toMatchObject({ state: 'reported', ahead: false });
    expect(view.sessions).toEqual([
      { opened: instant(at), account: 'ubuntu', method: 'publickey', key: person.said, key_name: 'me@laptop', from: '192.0.2.7' },
      { opened: instant(at + 2), account: 'root', method: 'password', key: '', key_name: '', from: '2001:db8::7' },
    ]);
    // Nothing the script wrote is "unread" to the server.
    expect(JSON.stringify(view)).not.toContain(S.UNREAD);
    expect(S.measuresOf(view)).toMatchObject({ reported: 1, lastRead: Date.parse(result().read_at) / 1000 });
  });

  bashTest('a session of a promotion is told apart by its key: it is not in the file the server reads, and is listed and counted as one', () => {
    journal(accepted(promotion, { at: nowS() - 50 }), accepted(person, { at: nowS() - 40 }), accepted(promotion, { at: nowS() - 30, port: 50200 }));
    const r = pass();
    expect(r.out).toContain('3 session(s) read in the journal: 1 of a person, 2 of a promotion');
    expect(result().sessions).toEqual([told(person, { key_name: 'me@laptop' })]);
    expect(fs.readFileSync(resultFile(), 'utf8')).not.toContain(promotion.print);
    expect(kinds()).toEqual(['promotion', 'person', 'promotion']);
    installed();
    const shown = run(['show']).out.split('\n');
    expect(shown[0]).toMatch(/^OPENED \(UTC\)\s+ACCOUNT\s+KIND\s+FROM\s+KEY$/);
    expect(shown.filter((l) => /\bpromotion\b/.test(l) && l.includes(promotion.print))).toHaveLength(2);
    expect(shown.filter((l) => /\bperson\b/.test(l) && l.includes(`${person.said} (me@laptop)`))).toHaveLength(1);
    expect(check().out).toBe('ok - 1 2\n');
  });

  // The key of a promotion (OSCAR - Server Hardening, 3.6): the deploy command,
  // once, and beside it only what narrows a session. Anything else is a person's.
  bashTest('the deploy key: its line gives it the deploy command alone; any doubt makes the session a person\'s', () => {
    const command = `command="${DEPLOY}"`;
    const cases = [
      // The line the set-up guide writes, and its other spellings.
      [DEPLOY_OPTIONS, 'promotion'],
      [`${command},no-port-forwarding`, 'promotion'],
      [`${command},restrict`, 'promotion'],
      [`restrict,${command}`, 'promotion'],
      [`NO-PTY,${command},No-Port-Forwarding,no-user-rc`, 'promotion'],
      [`${command},restrict,from="192.0.2.0/24,198.51.100.7"`, 'promotion'],
      [`${command},restrict,expiry-time="20300101"`, 'promotion'],
      [`COMMAND="${DEPLOY}",restrict`, 'promotion'],
      // The command with forwarding left open: a session that forwards a port runs no command.
      [command, 'person'],
      [`${command},no-pty,no-agent-forwarding,no-X11-forwarding,no-user-rc`, 'person'],
      [`${command},from="192.0.2.7",expiry-time="20300101"`, 'person'],
      // No command, another command, or the command and more.
      ['', 'person'],
      ['restrict', 'person'],
      ['no-pty,no-port-forwarding', 'person'],
      ['command="/bin/bash",restrict', 'person'],
      [`command="${DEPLOY} --now",restrict`, 'person'],
      [`command="${DEPLOY}; /bin/sh",restrict`, 'person'],
      [`command=" ${DEPLOY}",restrict`, 'person'],
      [`command="/usr/local/sbin/../sbin/oscar-refresh-collection",restrict`, 'person'],
      [`command=${DEPLOY},restrict`, 'person'],
      [`command="/usr/local/sbin/osdm-simulator-update",restrict`, 'person'],
      [`${command},restrict,command="/bin/sh"`, 'person'],
      [`${command},restrict,${command}`, 'person'],
      [`command="/bin/sh",restrict,${command}`, 'person'],
      // What widens a session, or is not known to narrow one.
      [`${command},restrict,pty`, 'person'],
      [`${command},restrict,port-forwarding`, 'person'],
      [`${command},restrict,agent-forwarding`, 'person'],
      [`${command},restrict,X11-forwarding`, 'person'],
      [`${command},restrict,user-rc`, 'person'],
      [`${command},restrict,environment="PATH=/tmp"`, 'person'],
      [`${command},restrict,permitopen="192.0.2.1:22"`, 'person'],
      [`${command},restrict,tunnel="1"`, 'person'],
      [`${command},restrict,cert-authority`, 'person'],
      [`${command},restrict,principals="ubuntu"`, 'person'],
      [`${command},restrict,something-new`, 'person'],
      [`${command},restrict,`, 'person'],
      // A quoted text holds a quote written with a backslash, as sshd reads it: one option, which narrows.
      [`${command},restrict,from="192.0.2.7\\",pty,x"`, 'promotion'],
      [`,${command},restrict`, 'person'],
      // A quoted text that hides the rest.
      [`command="${DEPLOY}\\",pty",restrict`, 'person'],
      [`restrict,from="192.0.2.7",environment="X=${command}"`, 'person'],
      [`restrict,environment="X=1 ${command}"`, 'person'],
    ];
    const keys = cases.map(() => key());
    authorized('ubuntu', cases.map(([options], i) => keyLine(keys[i], { options, comment: `k${i}` })));
    journal(...keys.map((k, i) => accepted(k, { at: nowS() - 200 + i, port: 40000 + i })));
    pass();
    const found = kinds();
    expect(found).toHaveLength(cases.length);
    for (const [i, [options, kind]] of cases.entries()) expect([options, found[i]]).toEqual([options, kind]);
    // Each person's session is told, with its key's name; no promotion's is.
    const sessions = result().sessions;
    const persons = cases.map(([, kind], i) => (kind === 'person' ? i : -1)).filter((i) => i >= 0);
    expect(sessions.map((s) => s.key)).toEqual(persons.map((i) => keys[i].said));
    expect(sessions.map((s) => s.key_name)).toEqual(persons.map((i) => `k${i}`));
  });

  bashTest('a key the account holds on several lines is a promotion\'s only when every line says so', () => {
    const both = key(); const mixed = key(); const second = key();
    authorized('ubuntu', [
      keyLine(both, { options: DEPLOY_OPTIONS, comment: 'first' }), keyLine(both, { options: `command="${DEPLOY}",restrict`, comment: 'again' }),
      keyLine(mixed, { options: DEPLOY_OPTIONS, comment: 'deploy' }), keyLine(mixed, { comment: 'plain' }),
      keyLine(second, { options: DEPLOY_OPTIONS }),
    ]);
    // The same key, plain, in the second file sshd reads.
    authorized('ubuntu', [keyLine(second, { comment: 'elsewhere' })], '.ssh/authorized_keys2');
    journal(accepted(both, { at: nowS() - 30 }), accepted(mixed, { at: nowS() - 29 }), accepted(second, { at: nowS() - 28 }));
    pass();
    expect(kinds()).toEqual(['promotion', 'person', 'person']);
    expect(result().sessions.map((s) => [s.key, s.key_name])).toEqual([[mixed.said, 'deploy'], [second.said, '']]);
  });

  // A key's line says what a session may do when the session opens. The file system says when the file
  // that holds it was last changed: here the stand-in answers what the test gives it.
  bashTest('a key is a promotion\'s only for a session opened after its file was last changed', () => {
    const at = nowS() - 100;
    stubFile('keys-changed', `${at}\n`);
    journal(accepted(promotion, { at: at - 1, port: 50001 }), accepted(promotion, { at, port: 50002 }), accepted(promotion, { at: at + 1, port: 50003 }));
    pass();
    // Opened before the change, or in its very second: a person's, with its e-mail. Opened after it: a promotion's.
    expect(kinds()).toEqual(['person', 'person', 'promotion']);
    expect(result().sessions).toEqual([
      told(promotion, { opened_at: instant(at - 1), key_name: 'github-actions-oscar-deploy' }),
      told(promotion, { opened_at: instant(at), key_name: 'github-actions-oscar-deploy' }),
    ]);
    // What the file system says is no instant, or it says nothing: no promotion.
    for (const [said, extraEnv] of [['soon', {}], ['12', {}], ['-5', {}], ['', {}], [String(nowS() - 7200), { STAT_FAILS: '1' }]]) {
      fs.rmSync(path.join(state), { recursive: true });
      stubFile('keys-changed', `${said}\n`);
      journal(accepted(promotion, { at: nowS() - 30 }));
      pass(extraEnv);
      expect([said, extraEnv, kinds()]).toEqual([said, extraEnv, ['person']]);
    }
    expect(log('unexpected.log')).toEqual([]);
  });

  // The same on what the file system itself says, without the stand-in.
  bashTest('the file system is asked of the very file that was read: a line written after a session was opened says nothing of that session', async () => {
    fs.rmSync(path.join(root, 'bin', 'stat'));
    const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
    // The account's file is a moment old: a session opened two seconds later is after its last change.
    await wait(2100);
    journal(accepted(promotion, { at: nowS(), port: 50001 }));
    pass();
    expect(kinds()).toEqual(['promotion']);
    // A person's session; then its key is given the deploy command, before the pass reads the journal.
    more(accepted(person, { at: nowS(), port: 50002 }));
    authorized('ubuntu', [keyLine(person, { options: DEPLOY_OPTIONS, comment: 'me@laptop' }), keyLine(promotion, { options: DEPLOY_OPTIONS, comment: 'github-actions-oscar-deploy' })]);
    pass();
    expect(kinds()).toEqual(['promotion', 'person']);
    expect(result().sessions).toEqual([told(person, { key_name: 'me@laptop' })]);
    // Once the file is older than a session, its lines are what that session was opened with.
    await wait(2100);
    more(accepted(person, { at: nowS(), port: 50003 }));
    pass();
    expect(kinds()).toEqual(['promotion', 'person', 'promotion']);
    expect(result().sessions).toHaveLength(1);
    // The latest change among the files sshd reads for the account counts: here the second, which does not hold the key.
    more(accepted(person, { at: nowS(), port: 50004 }));
    authorized('ubuntu', [keyLine(other, { comment: 'elsewhere' })], '.ssh/authorized_keys2');
    pass();
    expect(kinds()).toEqual(['promotion', 'person', 'promotion', 'person']);
    expect(result().sessions).toHaveLength(2);
    expect(log('unexpected.log')).toEqual([]);
  });

  bashTest('an authorized-keys file is read to a size, and an account\'s files to a number of lines: where they hold more, no key of the account is a promotion\'s', () => {
    const maxBytes = Number(text.match(/^MAX_KEYS_BYTES=(\d+)$/m)[1]);
    const maxLines = Number(text.match(/^MAX_KEYS_LINES=(\d+)$/m)[1]);
    expect([maxBytes, maxLines]).toEqual([262144, 500]);
    const keys = { long: key(), fits: key(), wide: key(), edge: key(), two: key() };
    for (const name of Object.keys(keys)) account(name);
    const deployLine = (k) => keyLine(k, { options: DEPLOY_OPTIONS, comment: 'deploy' });
    const comments = (n) => Array.from({ length: n }, (_, i) => `# line ${i}`);
    // One line more than is read, and exactly as many.
    authorized('long', [deployLine(keys.long), ...comments(maxLines)]);
    authorized('fits', [deployLine(keys.fits), ...comments(maxLines - 1)]);
    // One byte more than is read, and exactly as many.
    const padded = (k, bytes) => [deployLine(k), `# ${'x'.repeat(bytes - Buffer.byteLength(deployLine(k)) - 4)}`];
    authorized('wide', padded(keys.wide, maxBytes + 1));
    authorized('edge', padded(keys.edge, maxBytes));
    expect([fs.statSync(path.join(homes, 'wide', '.ssh', 'authorized_keys')).size, fs.statSync(path.join(homes, 'edge', '.ssh', 'authorized_keys')).size]).toEqual([maxBytes + 1, maxBytes]);
    // The lines are counted over the files of the account.
    authorized('two', [deployLine(keys.two), ...comments(maxLines - 1)]);
    authorized('two', ['# one more'], '.ssh/authorized_keys2');
    journal(...Object.entries(keys).map(([name, k], i) => accepted(k, { at: nowS() - 60 + i, account: name })));
    pass();
    expect(Object.keys(keys).map((name, i) => [name, kinds()[i]])).toEqual([['long', 'person'], ['fits', 'promotion'], ['wide', 'person'], ['edge', 'promotion'], ['two', 'person']]);
    // A session of a key that is not vouched for is told, with its key's name.
    expect(result().sessions.map((s) => [s.account, s.key_name])).toEqual([['long', 'deploy'], ['wide', 'deploy'], ['two', 'deploy']]);
    expect(log('unexpected.log')).toEqual([]);
  });

  bashTest('a key that is in no file of the account, or an account whose files cannot be read, is a person\'s, without a name', () => {
    account('admin');
    authorized('admin', [keyLine(promotion, { options: DEPLOY_OPTIONS })]);
    // The deploy key of one account, used for another that does not hold it; a key no file holds; an account that is none.
    journal(accepted(promotion, { at: nowS() - 30, account: 'root' }), accepted(other, { at: nowS() - 29 }), accepted(promotion, { at: nowS() - 28, account: 'nobody-here' }), accepted(promotion, { at: nowS() - 27, account: 'admin' }));
    pass();
    expect(kinds()).toEqual(['person', 'person', 'person', 'promotion']);
    expect(result().sessions.map((s) => [s.account, s.key, s.key_name])).toEqual([['root', promotion.said, ''], ['ubuntu', other.said, ''], ['nobody-here', promotion.said, '']]);
  });

  bashTest('the lines of an authorized-keys file are read as sshd reads them: comments, blank lines, kinds of key, a name that is a plain word', () => {
    const spaced = key(); const odd = key(); const tabbed = key();
    authorized('ubuntu', [
      '# a comment', '', '   ', `# ${keyLine(person, { options: DEPLOY_OPTIONS })}`,
      keyLine(person, { comment: 'me@laptop' }), keyLine(rsa, { comment: 'old-rsa' }), keyLine(ecdsa, { options: DEPLOY_OPTIONS, comment: 'ci' }),
      `   ${keyLine(spaced, { comment: 'my laptop key' })}`, keyLine(odd, { comment: '<b>x</b>' }),
      `${DEPLOY_OPTIONS}\t${tabbed.type}\t${tabbed.b64}\ttabbed`,
      'not a key at all', 'ssh-ed25519 not-base64!', `ssh-ed25519 ${person.b64.slice(0, 10)}`,
    ]);
    journal(accepted(rsa, { at: nowS() - 30 }), accepted(ecdsa, { at: nowS() - 29 }), accepted(spaced, { at: nowS() - 28 }), accepted(odd, { at: nowS() - 27 }), accepted(tabbed, { at: nowS() - 26 }), accepted(person, { at: nowS() - 25 }));
    pass();
    expect(kinds()).toEqual(['person', 'promotion', 'person', 'person', 'promotion', 'person']);
    // The fingerprints are those sshd writes, for each kind of key; a name with blanks keeps its first word, one that is no plain word is left out.
    expect(result().sessions.map((s) => [s.key, s.key_name])).toEqual([[rsa.said, 'old-rsa'], [spaced.said, 'my'], [odd.said, ''], [person.said, 'me@laptop']]);
    expect(rsa.said).toMatch(/^RSA SHA256:/);
    expect(ecdsa.said).toMatch(/^ECDSA SHA256:/);
  });

  bashTest('the files are looked for where sshd says it reads them; with no answer of sshd, where it reads them by default', () => {
    const keysDir = path.join(root, 'keys');
    put(path.join(keysDir, 'ubuntu'), `${keyLine(other, { options: DEPLOY_OPTIONS, comment: 'central' })}\n`);
    put(path.join(homes, 'ubuntu', 'per-user', 'ubuntu.keys'), `${keyLine(rsa, { options: DEPLOY_OPTIONS })}\n`);
    stubFile('sshd', ['port 22', 'loglevel INFO', `authorizedkeysfile ${sh(keysDir)}/%u %h/per-user/%u.keys`]);
    journal(accepted(other, { at: nowS() - 30 }), accepted(rsa, { at: nowS() - 29 }), accepted(promotion, { at: nowS() - 28 }));
    pass();
    // The deploy key of the default file is not read there any more: a person's.
    expect(kinds()).toEqual(['promotion', 'promotion', 'person']);
    // sshd is asked for the account of the session, once a key.
    expect(log('commands.log').filter((l) => l.startsWith('sshd '))).toEqual(['sshd -T -C user=ubuntu', 'sshd -T -C user=ubuntu', 'sshd -T -C user=ubuntu']);
    // A setting sshd has for one account only is followed for that account, and for no other.
    account('admin');
    authorized('admin', [keyLine(promotion, { options: DEPLOY_OPTIONS })]);
    put(path.join(keysDir, 'admin'), `${keyLine(promotion, { comment: 'plain-for-admin' })}\n`);
    stubFile('sshd', ['port 22', 'loglevel INFO', 'authorizedkeysfile .ssh/authorized_keys']);
    stubFile('sshd.admin', ['port 22', 'loglevel INFO', `authorizedkeysfile ${sh(keysDir)}/%u`]);
    journal(accepted(promotion, { at: nowS() - 20, account: 'admin' }), accepted(promotion, { at: nowS() - 19 }));
    fs.rmSync(path.join(state), { recursive: true });
    pass();
    expect(listed().map((l) => [l[2], l[8], l[9]])).toEqual([['admin', 'person', 'plain-for-admin'], ['ubuntu', 'promotion', 'github-actions-oscar-deploy']]);
    stubFile('sshd', ['port 22', 'loglevel INFO', `authorizedkeysfile ${sh(keysDir)}/%u %h/per-user/%u.keys`]);
    journal(accepted(other, { at: nowS() - 30 }), accepted(rsa, { at: nowS() - 29 }), accepted(promotion, { at: nowS() - 28 }));
    fs.rmSync(path.join(state), { recursive: true });
    authorized('ubuntu', [keyLine(other, { comment: 'second-file' })], '.ssh/authorized_keys2');
    const r = pass({ SSHD_FAILS: '1' });
    expect(r.code).toBe(0);
    expect(kinds()).toEqual(['person', 'person', 'promotion']);
    expect(result().sessions.map((s) => s.key_name)).toEqual(['second-file', '']);
  });

  bashTest('every way to sign in is a session: a password, keyboard-interactive, a key of a kind the fingerprint of which is not read', () => {
    const at = nowS() - 60;
    journal(
      entry('Accepted password for root from 2001:db8::7 port 22 ssh2', { at }),
      entry('Accepted keyboard-interactive/pam for ubuntu from 192.0.2.9 port 40100 ssh2', { at: at + 1 }),
      entry(`Accepted publickey for ubuntu from fe80::1%eth0 port 40101 ssh2: ED25519-CERT ${person.print} ID me (serial 1) CA ED25519 SHA256:x`, { at: at + 2 }),
      entry('Accepted publickey for ubuntu from 192.0.2.10 port 40102 ssh2: ED25519 MD5:aa:bb', { at: at + 3 }),
      entry(`Accepted publickey for ubuntu from 192.0.2.11 port 40103 ssh2: ${person.said}`, { at: at + 4, program: 'sshd-session' }),
    );
    pass();
    expect(result().sessions).toEqual([
      { opened_at: instant(at), account: 'root', method: 'password', key: '', key_name: '', from: '2001:db8::7' },
      { opened_at: instant(at + 1), account: 'ubuntu', method: 'keyboard-interactive/pam', key: '', key_name: '', from: '192.0.2.9' },
      { opened_at: instant(at + 2), account: 'ubuntu', method: 'publickey', key: `ED25519-CERT ${person.print}`, key_name: 'me@laptop', from: 'fe80::1%eth0' },
      { opened_at: instant(at + 3), account: 'ubuntu', method: 'publickey', key: '', key_name: '', from: '192.0.2.10' },
      { opened_at: instant(at + 4), account: 'ubuntu', method: 'publickey', key: person.said, key_name: 'me@laptop', from: '192.0.2.11' },
    ]);
    // A certificate made for the deploy key is accepted for what signed it, not for that key's line: a person's session.
    fs.rmSync(path.join(state), { recursive: true });
    journal(entry(`Accepted publickey for ubuntu from 192.0.2.12 port 40104 ssh2: ED25519-CERT ${promotion.print} ID ci (serial 2) CA ED25519 SHA256:x`, { at: at + 5 }), accepted(promotion, { at: at + 6 }));
    pass();
    expect(kinds()).toEqual(['person', 'promotion']);
    expect(result().sessions).toEqual([{ opened_at: instant(at + 5), account: 'ubuntu', method: 'publickey', key: `ED25519-CERT ${promotion.print}`, key_name: 'github-actions-oscar-deploy', from: '192.0.2.12' }]);
  });

  bashTest('only a line sshd wrote for a session it accepted is one: nothing else of the journal is', () => {
    journal(
      entry('Failed password for root from 203.0.113.9 port 40000 ssh2'),
      entry('Invalid user admin from 203.0.113.9 port 40001'),
      entry('Connection closed by authenticating user root 203.0.113.9 port 40002 [preauth]'),
      entry('Disconnected from user ubuntu 192.0.2.7 port 50122'),
      entry('error: kex_exchange_identification: Accepted publickey for root from 203.0.113.9 port 1 ssh2'),
      entry('Invalid user Accepted publickey for root from 203.0.113.9 port 2 ssh2 from 203.0.113.9 port 40003'),
      entry(`Accepted publickey for ubuntu from 192.0.2.7 port 50122 ssh2: ${person.said}`, { program: 'not-sshd' }),
      `not a line of the journal sshd[12]: Accepted publickey for root from 203.0.113.9 port 3 ssh2: ${person.said}`,
      'Accepted publickey for root from 203.0.113.9 port 4 ssh2',
      '',
    );
    const r = pass();
    expect(r.out).toBe('');
    expect(result().sessions).toEqual([]);
    expect(listed()).toEqual([]);
  });

  bashTest('the sessions of a pass are counted among the lines sshd wrote for a session it accepted: no other line takes the place of one', () => {
    const most = Number(text.match(/^MAX_A_PASS=(\d+)$/m)[1]);
    const at = nowS() - 60;
    // One session, then more lines than a pass reads, each of which holds the words of an accepted session and is none.
    journal(accepted(person, { at }), ...Array.from({ length: most + 60 }, (_, i) => entry(`Invalid user a sshd[7]: Accepted publickey for root from 203.0.113.9 port ${i + 1} ssh2 from 203.0.113.9 port ${41000 + i}`, { at: at + 1 })));
    const r = pass();
    expect(r.out).toBe(`${NAME}: 1 session(s) read in the journal: 1 of a person, 0 of a promotion\n`);
    expect(result().sessions).toEqual([told(person, { opened_at: instant(at), key_name: 'me@laptop' })]);
    // The latest sessions of a pass that holds more than it reads: as many as that, each one sshd's own.
    fs.rmSync(path.join(state), { recursive: true });
    journal(...Array.from({ length: most + 5 }, (_, i) => accepted(person, { at: at + i % 50, port: 42000 + i })));
    pass();
    expect(listed()).toHaveLength(most);
    expect(listed().map((l) => Number(l[7])).sort((a, b) => a - b)[0]).toBe(42005);
  });

  bashTest('a session sshd accepted is told whatever its line holds: what has not the form of a member is written "unread"', () => {
    const at = nowS() - 60;
    journal(
      entry(`Accepted publickey for bad;name from 192.0.2.7 port 50122 ssh2: ${person.said}`, { at }),
      entry(`Accepted publickey for ubuntu from host.example.org port 50123 ssh2: ${person.said}`, { at: at + 1 }),
      entry('Accepted Odd"Way for ubuntu from 192.0.2.7 port 50124 ssh2', { at: at + 2 }),
      entry('Accepted something this script does not know at all', { at: at + 3 }),
      entry('Accepted publickey for "x\\y" from $(id) port 50125 ssh2: `id` ${PATH}', { at: at + 4 }),
    );
    const r = pass();
    expect(r.out).toContain('5 session(s) read in the journal: 5 of a person, 0 of a promotion');
    // The file is JSON whatever the journal held.
    const sessions = result().sessions;
    expect(sessions).toEqual([
      { opened_at: instant(at), account: 'unread', method: 'publickey', key: person.said, key_name: '', from: '192.0.2.7' },
      { opened_at: instant(at + 1), account: 'ubuntu', method: 'publickey', key: person.said, key_name: 'me@laptop', from: 'unread' },
      { opened_at: instant(at + 2), account: 'ubuntu', method: 'unread', key: '', key_name: '', from: '192.0.2.7' },
      { opened_at: instant(at + 3), account: 'unread', method: 'unread', key: '', key_name: '', from: 'unread' },
      { opened_at: instant(at + 4), account: 'unread', method: 'publickey', key: '', key_name: '', from: 'unread' },
    ]);
    // The server tells each of them.
    expect(S.readHostSessions({ file: resultFile() }).sessions).toHaveLength(5);
    const written = fs.readFileSync(resultFile(), 'utf8');
    for (const word of ['bad;name', 'host.example.org', 'Odd', '$(id)', '`id`', 'PATH', 'x\\\\y']) expect([word, written.includes(word)]).toEqual([word, false]);
    expect(fs.existsSync(path.join(root, 'id'))).toBe(false);
  });

  bashTest('nothing it writes for the server holds the port, the host\'s name, a path or a line of an authorized-keys file', () => {
    journal(accepted(person, { port: 50122 }));
    const r = pass();
    const written = fs.readFileSync(resultFile(), 'utf8');
    for (const word of ['50122', 'thishost', sh(root), 'authorized_keys', person.b64.slice(0, 30), 'command=']) {
      expect([word, written.includes(word), r.all.includes(word)]).toEqual([word, false, false]);
    }
    // Nor the kind of a session: the file holds the sessions of a person, and says so nowhere.
    expect(written).not.toMatch(/person|promotion|kind/);
  });

  // ── pass after pass ────────────────────────────────────────────────────────
  bashTest('the journal is read from where the pass before stopped; a session stays told, once, for six hours from the pass that read it', () => {
    journal(accepted(person, { at: nowS() - 60 }));
    pass();
    const place = fs.readFileSync(path.join(state, 'cursor'), 'utf8');
    expect(place).toBe('s=1\n');
    expect(log('journalctl.log')).toHaveLength(1);
    expect(log('journalctl.log')[0]).toMatch(/^_UID=0 _COMM=sshd _COMM=sshd-session -o short-unix --no-pager --quiet --cursor-file=\S+\/cursor --since -15min$/);
    // Nothing new: the session is still in the file, and the journal was asked from the place kept.
    const quiet = pass();
    expect(quiet.out).toBe('');
    expect(log('journalctl.log')[1]).toMatch(/^_UID=0 _COMM=sshd _COMM=sshd-session -o short-unix --no-pager --quiet --cursor-file=\S+\/cursor$/);
    expect(result().sessions).toHaveLength(1);
    expect(fs.readFileSync(path.join(state, 'cursor'), 'utf8')).toBe('s=1\n');
    // A new session: it alone is read, and both are told.
    more(accepted(rsa, { at: nowS() - 5, account: 'root', from: '2001:db8::7' }));
    const next = pass();
    expect(next.out).toContain('1 session(s) read in the journal: 1 of a person, 0 of a promotion');
    expect(result().sessions.map((s) => s.account)).toEqual(['ubuntu', 'root']);
    expect(fs.readFileSync(path.join(state, 'cursor'), 'utf8')).toBe('s=2\n');
    // The work folder of a pass is gone after it.
    const work = log('journalctl.log').map((l) => l.match(/--cursor-file=(\S+)\/cursor/)[1]);
    expect(new Set(work).size).toBe(3);
    for (const folder of work) expect(fs.existsSync(folder)).toBe(false);
  });

  bashTest('a session is told six hours, listed thirty days, then forgotten; it is told from the pass that read it, whenever it was opened', () => {
    const now = nowS();
    const line = (opened, noted, port, kind = 'person') => `${opened} ${noted} ubuntu publickey ${person.form} ${person.print} 192.0.2.7 ${port} ${kind} me@laptop`;
    put(path.join(state, 'sessions'), `${[
      line(now - 40 * 86400, now - 40 * 86400, 1),            // older than the list keeps
      line(now - 86400, now - 86400, 2),                      // listed, no longer told
      line(now - 21700, now - 21700, 3),                      // noted six hours and a little ago: no longer told
      line(now - 21000, now - 21000, 4),                      // still told
      line(now - 3 * 86400, now - 600, 5),                    // opened days ago, read ten minutes ago (a host that was down): told
      line(now - 500, now - 500, 6, 'promotion'),             // a promotion is never told
    ].join('\n')}\n`);
    pass();
    expect(listed().map((l) => l[7])).toEqual(['5', '2', '3', '4', '6']);
    expect(result().sessions.map((s) => s.opened_at)).toEqual([instant(now - 3 * 86400), instant(now - 21000)]);
  });

  bashTest('a session read twice is one session, as first noted; two sessions of the same second from the same address are two', () => {
    const at = nowS() - 100;
    const one = accepted(person, { at, port: 50001 });
    journal(one, accepted(person, { at, port: 50002 }));
    pass();
    expect(listed()).toHaveLength(2);
    // As if that pass had been a while ago.
    const first = listed().map((l) => [l[0], String(Number(l[1]) - 100), ...l.slice(2)]);
    fs.writeFileSync(path.join(state, 'sessions'), `${first.map((l) => l.join(' ')).join('\n')}\n`);
    // The place in the journal is lost: the same lines are read again.
    fs.rmSync(path.join(state, 'cursor'));
    const again = pass();
    expect(again.out).toContain('2 session(s) read in the journal');
    expect(listed()).toEqual(first);
    expect(result().sessions).toHaveLength(2);
  });

  bashTest('the last fifty sessions of a person are in the file; this host\'s list holds them all', () => {
    journal(...Array.from({ length: 64 }, (_, i) => accepted(person, { at: nowS() - 200 + i, port: 41000 + i })));
    pass();
    expect(listed()).toHaveLength(64);
    const sessions = result().sessions;
    expect(sessions).toHaveLength(50);
    expect(sessions[49].opened_at).toBe(instant(Number(listed()[63][0])));
    expect(Buffer.byteLength(fs.readFileSync(resultFile()))).toBeLessThan(S.MAX_BYTES);
    expect(S.readHostSessions({ file: resultFile() }).sessions).toHaveLength(50);
  });

  bashTest('a line of this host\'s own list that is not whole is not read back', () => {
    const now = nowS();
    const good = `${now - 50} ${now - 50} ubuntu publickey ${person.form} ${person.print} 192.0.2.7 50001 person me@laptop`;
    put(path.join(state, 'sessions'), `${[
      good,
      `${now - 49} ${now - 49} ubuntu publickey ${person.form} ${person.print} 192.0.2.7 50002 person me@laptop extra`,
      `${now - 48} ${now - 48} ub"untu publickey ${person.form} ${person.print} 192.0.2.7 50003 person me@laptop`,
      `${now - 47} ${now - 47} ubuntu publickey ${person.form} ${person.print} host.example 50004 person me@laptop`,
      `${now - 46} ${now - 46} ubuntu publickey ${person.form} SHA256:short 192.0.2.7 50005 person me@laptop`,
      `${now - 45} ${now - 45} ubuntu publickey ${person.form} ${person.print} 192.0.2.7 50006 someone me@laptop`,
      `${now - 44} ${now - 44} ubuntu publickey ${person.form} ${person.print} 192.0.2.7 50007 person <b>x</b>`,
      `yesterday ${now - 43} ubuntu publickey ${person.form} ${person.print} 192.0.2.7 50008 person me@laptop`,
      `${now - 42} ${now - 42} ubuntu publickey`,
      '$(id) `id` ; rm -rf /',
      '',
    ].join('\n')}\n`);
    pass();
    expect(listed().map((l) => l.join(' '))).toEqual([good]);
    expect(result().sessions).toHaveLength(1);
  });

  // ── pass: what fails ───────────────────────────────────────────────────────
  bashTest('the journal cannot be read: the pass says so and ends badly, and the file the server reads is left as it was', () => {
    journal(accepted(person));
    pass();
    const before = fs.readFileSync(resultFile(), 'utf8');
    const mtime = fs.statSync(resultFile()).mtimeMs;
    const r = run(['pass'], { JOURNAL_FAILS: '1' });
    expect([r.code, r.err]).toEqual([1, `${NAME}: the journal could not be read (journalctl)\n`]);
    expect(fs.readFileSync(resultFile(), 'utf8')).toBe(before);
    expect(fs.statSync(resultFile()).mtimeMs).toBe(mtime);
    expect(fs.readFileSync(path.join(state, 'last'), 'utf8')).toMatch(/^journal_not_read \d{9,11}\n$/);
    expect(fs.readFileSync(path.join(state, 'cursor'), 'utf8')).toBe('s=1\n');
    installed();
    run(['pass'], { JOURNAL_FAILS: '1' });
    expect(check().out).toBe('unknown journal_not_read 0 0\n');
  });

  bashTest('a place the journal no longer has: the journal is read again from a quarter of an hour back, and no session is told twice', () => {
    journal(accepted(person, { at: nowS() - 60 }));
    pass();
    more(accepted(rsa, { at: nowS() - 5 }));
    forgetLogs();
    const r = pass({ JOURNAL_FORGOT: '1' });
    expect(r.out).toContain('2 session(s) read in the journal');
    expect(log('journalctl.log')).toHaveLength(2);
    expect(log('journalctl.log')[0]).not.toContain('--since');
    expect(log('journalctl.log')[1]).toMatch(/--since -15min$/);
    expect(result().sessions).toHaveLength(2);
    expect(listed()).toHaveLength(2);
    expect(fs.readFileSync(path.join(state, 'cursor'), 'utf8')).toBe('s=2\n');
  });

  bashTest('the result cannot be written: the pass ends badly, keeps its place in the journal, and the next pass tells the session', () => {
    journal(accepted(person));
    // The name the server reads is taken by a folder: the result cannot be put there.
    fs.mkdirSync(path.join(resultFile(), 'taken'), { recursive: true });
    const r = run(['pass']);
    expect(r.code).toBe(1);
    // After what mv says of it, the script's own line.
    expect(r.err.endsWith(`${NAME}: the result could not be written in the data folder\n`)).toBe(true);
    expect(fs.readFileSync(path.join(state, 'last'), 'utf8')).toMatch(/^result_not_written \d{9,11}\n$/);
    expect(fs.existsSync(path.join(state, 'cursor'))).toBe(false);
    expect(fs.readdirSync(dataDir)).toEqual(['ssh-sessions.json']);
    fs.rmSync(resultFile(), { recursive: true });
    pass();
    expect(result().sessions).toEqual([told(person, { key_name: 'me@laptop' })]);
    expect(listed()).toHaveLength(1);
  });

  bashTest('no data folder of the server: the pass ends badly and says what to set; the session is told once the folder is there', () => {
    journal(accepted(person));
    fs.rmSync(path.join(stub, 'c'), { recursive: true });
    const r = run(['pass']);
    expect(r.code).toBe(1);
    expect(r.err).toContain('the server\'s data folder was not found (is the container oscar there? else set OSCAR_DATA_DIR in /etc/default/oscar-host-check)');
    expect(fs.readFileSync(path.join(state, 'last'), 'utf8')).toMatch(/^result_not_written /);
    const elsewhere = path.join(root, 'elsewhere');
    fs.mkdirSync(elsewhere);
    const set = run(['pass'], { OSCAR_DATA_DIR: sh(elsewhere) });
    expect([set.code, set.all]).toEqual([0, set.all]);
    expect(JSON.parse(fs.readFileSync(path.join(elsewhere, 'ssh-sessions.json'), 'utf8')).sessions).toHaveLength(1);
    expect(log('docker.log')).toHaveLength(1);
    // Another name for the server's container is followed.
    stubFile('c/oscar-two/data', `${sh(dataDir)}\n`);
    expect(run(['pass'], { OSCAR_CONTAINER: 'oscar-two' }).code).toBe(0);
    expect(fs.existsSync(resultFile())).toBe(true);
  });

  bashTest('one pass at a time: a second one leaves at once and reads nothing', async () => {
    fs.mkdirSync(state, { recursive: true });
    const holder = spawn('flock', [sh(path.join(state, 'lock')), 'sleep', '30'], { stdio: 'ignore' });
    try {
      await new Promise((resolve) => { setTimeout(resolve, 500); });
      journal(accepted(person));
      const r = run(['pass']);
      expect([r.code, r.all]).toEqual([0, '']);
      expect(log('journalctl.log')).toEqual([]);
      expect(fs.existsSync(resultFile())).toBe(false);
    } finally {
      holder.kill('SIGKILL');
    }
  });

  bashTest('the first pass of an installation waits for its turn: the pass the timer has just started ends first', async () => {
    fs.mkdirSync(state, { recursive: true });
    journal(accepted(person));
    const holder = spawn('flock', [sh(path.join(state, 'lock')), 'sleep', '3'], { stdio: 'ignore' });
    try {
      await new Promise((resolve) => { setTimeout(resolve, 500); });
      const started = Date.now();
      const r = run(['install']);
      expect([r.code, r.all]).toEqual([0, r.all]);
      expect(Date.now() - started).toBeGreaterThan(1500);
      expect(result().sessions).toHaveLength(1);
      expect(r.out).toContain('this host\'s journal is read: 1 session(s) listed');
    } finally {
      holder.kill('SIGKILL');
    }
  });

  bashTest('pass and show need root; nothing is read or written without it', () => {
    journal(accepted(person));
    const r = run(['pass'], { STUB_UID: '1000' });
    expect([r.code, r.err]).toEqual([1, `${NAME}: pass needs root: run it with sudo\n`]);
    expect([fs.existsSync(state), fs.readdirSync(dataDir), log('journalctl.log')]).toEqual([false, [], []]);
    expect(run(['show'], { STUB_UID: '1000' }).code).toBe(1);
    expect(run(['remove'], { STUB_UID: '1000' }).code).toBe(1);
  });

  // ── check ──────────────────────────────────────────────────────────────────
  bashTest('check: one line, for the daily host check; what is not in service is said in the server\'s words', () => {
    expect(check().out).toBe('differs telling_not_installed 0 0\n');
    installed();
    expect(check().out).toBe('ok - 0 0\n');
    expect(check([], { STUB_UID: '1000' }).out).toBe('unknown sessions_not_read 0 0\n');
    // The timer is stopped.
    fs.rmSync(path.join(stub, 'timer-active'));
    expect(check().out).toBe('differs timer_not_active 0 0\n');
    stubFile('timer-active', '');
    // sshd writes the line of a session at its level INFO and above: below it, nothing can be read.
    const settings = fs.readFileSync(path.join(stub, 'sshd'), 'utf8');
    for (const [level, said] of [['QUIET', 'differs sshd_not_logging'], ['FATAL', 'differs sshd_not_logging'], ['ERROR', 'differs sshd_not_logging'], ['error', 'differs sshd_not_logging'],
      ['VERBOSE', 'ok -'], ['DEBUG', 'ok -'], ['DEBUG3', 'ok -'], ['info', 'ok -'], ['SOMETHING', 'unknown sessions_not_read'], ['', 'unknown sessions_not_read']]) {
      stubFile('sshd', settings.replace('loglevel INFO', level ? `loglevel ${level}` : 'logfacility AUTH'));
      expect([level, check().out]).toEqual([level, `${said} 0 0\n`]);
    }
    // sshd does not answer: not known, never "ok".
    stubFile('sshd', settings);
    expect(check([], { SSHD_FAILS: '1' }).out).toBe('unknown sessions_not_read 0 0\n');
    // No pass for more than ten minutes, though the timer is said active.
    const last = path.join(state, 'last');
    fs.writeFileSync(last, `ok ${nowS() - 601}\n`);
    expect(check().out).toBe('differs no_pass_lately 0 0\n');
    fs.writeFileSync(last, `ok ${nowS() - 500}\n`);
    expect(check().out).toBe('ok - 0 0\n');
    // What the last pass said of itself.
    for (const [word, said] of [['result_not_written', 'differs result_not_written'], ['journal_not_read', 'unknown journal_not_read'], ['something', 'unknown sessions_not_read'], ['', 'unknown sessions_not_read']]) {
      fs.writeFileSync(last, `${word} ${nowS()}\n`);
      expect([word, check().out]).toEqual([word, `${said} 0 0\n`]);
    }
    for (const body of ['', 'ok\n', 'ok yesterday\n', 'ok 12\n']) {
      fs.writeFileSync(last, body);
      expect([body, check().out]).toEqual([body, 'unknown sessions_not_read 0 0\n']);
    }
    fs.rmSync(last);
    expect(check().out).toBe('unknown sessions_not_read 0 0\n');
    // The pass ended well and the file the server reads is not there.
    fs.writeFileSync(last, `ok ${nowS()}\n`);
    fs.rmSync(resultFile());
    expect(check().out).toBe('differs result_not_written 0 0\n');
    // Every line ends the command well: the daily check reads the line.
    expect(check().code).toBe(0);
    for (const line of ['differs telling_not_installed', 'differs timer_not_active', 'differs sshd_not_logging', 'differs no_pass_lately', 'differs result_not_written', 'unknown journal_not_read', 'unknown sessions_not_read']) {
      const [, word] = line.split(' ');
      expect([word, H.CODES.sessions.includes(word)]).toEqual([word, true]);
    }
  });

  bashTest('check counts the sessions since the instant it is given, a promotion\'s apart; since a day when it is given none', () => {
    const now = nowS();
    const line = (opened, port, kind) => `${opened} ${opened} ubuntu publickey ${person.form} ${person.print} 192.0.2.7 ${port} ${kind} -`;
    installed();
    put(path.join(state, 'sessions'), `${[
      line(now - 3 * 86400, 1, 'person'), line(now - 90000, 2, 'promotion'), line(now - 80000, 3, 'person'), line(now - 7000, 4, 'promotion'),
      line(now - 3000, 5, 'promotion'), line(now - 200, 6, 'person'), line(now - 100, 7, 'person'),
    ].join('\n')}\n`);
    expect(check().out).toBe('ok - 3 2\n');
    expect(check([String(now - 3600)]).out).toBe('ok - 2 1\n');
    expect(check([String(now - 4 * 86400)]).out).toBe('ok - 4 3\n');
    expect(check([String(now - 100)]).out).toBe('ok - 1 0\n');
    expect(check([String(now + 10)]).out).toBe('ok - 0 0\n');
    for (const odd of ['yesterday', '12', '-5', '1798800000;id', '$(id)', '1798800000.5']) {
      const r = check([odd]);
      expect([odd, r.code, r.out, r.err]).toEqual([odd, 2, '', `${NAME}: check: not an instant: refused\n`]);
    }
    // It reads, and changes nothing.
    const before = fs.readFileSync(path.join(state, 'sessions'), 'utf8');
    forgetLogs();
    check();
    expect(fs.readFileSync(path.join(state, 'sessions'), 'utf8')).toBe(before);
    expect(log('journalctl.log')).toEqual([]);
    expect(log('systemctl.log')).toEqual([`is-active --quiet ${NAME}.timer`]);
    expect(log('commands.log')).toEqual(['sshd -T']);
  });

  // ── show, remove ───────────────────────────────────────────────────────────
  bashTest('show lists what was read, each session with its kind; where nothing is installed it says what to run', () => {
    const none = run(['show']);
    expect(none.code).toBe(1);
    expect(none.err).toContain('the reading of sessions is not installed on this host');
    const at = nowS() - 60;
    journal(accepted(person, { at }), entry('Accepted password for root from 2001:db8::7 port 22 ssh2', { at: at + 1 }), accepted(promotion, { at: at + 2 }));
    installed();
    forgetLogs();
    const r = run(['show']);
    expect(r.code).toBe(0);
    const lines = r.out.trim().split('\n');
    expect(lines).toHaveLength(5);
    const when = (s) => instant(s).replace('T', ' ').replace('Z', '');
    expect(lines[1].split(/\s{2,}|\s(?=person|promotion)/).map((c) => c.trim())).toEqual([when(at), 'ubuntu', 'person', '192.0.2.7', `${person.said} (me@laptop)`]);
    expect(lines[2]).toMatch(new RegExp(`^${when(at + 1)}\\s+root\\s+person\\s+2001:db8::7\\s+password$`));
    expect(lines[3]).toMatch(new RegExp(`^${when(at + 2)}\\s+ubuntu\\s+promotion\\s+192\\.0\\.2\\.7\\s+`));
    expect(lines[4]).toMatch(/^\(a session is listed 30 days\./);
    // It reads this host's list and asks nothing of the journal.
    expect(log('journalctl.log')).toEqual([]);
  });

  bashTest('remove: the timer, the units, this host\'s list, the file the server reads and the copy; nothing else of the data folder', () => {
    journal(accepted(person));
    installed();
    put(path.join(dataDir, 'host-check.json'), '{}\n');
    put(path.join(dataDir, 'oscar.db'), 'x');
    const r = run(['remove']);
    expect([r.code, r.all]).toEqual([0, r.all]);
    expect(log('systemctl.log')).toEqual([`disable --now ${NAME}.timer`, 'daemon-reload']);
    expect([fs.readdirSync(units), fs.readdirSync(sbin), fs.existsSync(state), fs.readdirSync(dataDir).sort()]).toEqual([[], [], false, ['host-check.json', 'oscar.db']]);
    expect(check().out).toBe('differs telling_not_installed 0 0\n');
    // Again, with nothing left to remove.
    expect(run(['remove']).code).toBe(0);
    // And installed again, it reads again.
    installed();
    expect(result().sessions).toHaveLength(1);
  });

  // ── Settings and arguments ─────────────────────────────────────────────────
  bashTest('a command or a setting it does not know is refused before anything is read or written', () => {
    for (const args of [[], ['run'], ['--help'], ['install; id']]) {
      const r = run(args);
      expect([args, r.code, r.err]).toEqual([args, 2, `usage: ${NAME}.sh install|remove|pass|check [<epoch>]|show\n`]);
    }
    for (const name of ['oscar --format x', '-oscar', 'oscar;id', '']) {
      const r = run(['pass'], { OSCAR_CONTAINER: name });
      if (name === '') { expect(r.code).toBe(0); continue; }
      expect([name, r.code, r.err]).toEqual([name, 2, `${NAME}: OSCAR_CONTAINER is not a container name: refused\n`]);
    }
    expect(log('unexpected.log')).toEqual([]);
  });

  // ── From a terminal (#1680) ────────────────────────────────────────────────
  // bash writes the window's size in LINES and COLUMNS after each command it
  // starts when its error output is a terminal: a script that keeps something
  // of its own there loses it in a pass made by hand, and in no other test.
  const terminal = (command, env) => spawnSync('script', ['-qec', `stty rows 31 cols 97 && ${command}`, '/dev/null'], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] });
  const hasTerminal = hasBash && process.platform === 'linux' && spawnSync('script', ['--version'], { encoding: 'utf8' }).status === 0;
  const terminalTest = hasTerminal ? test : test.skip;

  test('on Linux the tool that gives a terminal is there: the test below is not left out unseen', () => {
    if (process.platform === 'linux') expect(hasTerminal).toBe(true);
  });

  terminalTest('installed, then a pass, a check and the list, by hand from a terminal: as from the timer', () => {
    journal(accepted(person, { at: nowS() - 60 }), accepted(promotion, { at: nowS() - 50 }));
    const env = envOf({ UNDER_TEST: sh(SCRIPT) });
    const shown = (r) => `${r.stdout}${r.stderr}`.replaceAll('\r', '');
    const install = terminal('exec bash "$UNDER_TEST" install', env);
    expect(shown(install)).not.toMatch(/unbound variable|command not found|syntax error/);
    expect(install.status).toBe(0);
    more(accepted(rsa, { at: nowS() - 5 }));
    const again = terminal('exec bash "$UNDER_TEST" pass', env);
    expect(shown(again)).not.toMatch(/unbound variable|command not found|syntax error/);
    expect(shown(again)).toContain('1 session(s) read in the journal: 1 of a person, 0 of a promotion');
    expect(result().sessions.map((s) => s.key)).toEqual([person.said, rsa.said]);
    const said = terminal('exec bash "$UNDER_TEST" check', env);
    expect(shown(said).trim()).toBe('ok - 2 1');
    const list = terminal('exec bash "$UNDER_TEST" show', env);
    expect(shown(list)).not.toMatch(/unbound variable|command not found/);
    expect(shown(list).split('\n').filter((l) => /\b(person|promotion)\b/.test(l) && /^\d{4}-/.test(l))).toHaveLength(3);
  });
});
