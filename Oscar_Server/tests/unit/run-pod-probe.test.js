// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * The probe of what a run pod reaches (OSCAR_Deploy/kubernetes/ci/probe-run-network.sh
 * and the file its pod runs, probe-run-network.js).
 *
 * A node takes a new pod's address into its rules a moment after the pod
 * starts, so the probe tries for its whole time and answers what the tries
 * of the second half say. These tests hold the rule with a clock of their
 * own, run the file as the pod's Node gets it (a child process, real ports
 * of this machine), and run the script with a kubectl of their own (bash and
 * jq, so not on Windows). The real check is the CI's, on kind and on k3s.
 */

const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const REPO = path.resolve(__dirname, '../../..');
const CI = path.join(REPO, 'OSCAR_Deploy/kubernetes/ci');
const read = (...parts) => fs.readFileSync(path.join(REPO, ...parts), 'utf8');

const FILE = path.join(CI, 'probe-run-network.js');
const fileText = fs.readFileSync(FILE, 'utf8');
const { answerOf, lineOf, tryFor, connectTo, EXIT, PAUSE_MS, TRY_TIMEOUT_MS } = require(FILE);

const works = (command, args) => process.platform !== 'win32' && spawnSync(command, args).status === 0;
const hasBash = works('bash', ['-c', 'true']);
const bashTest = hasBash && works('jq', ['-n', '1']) ? test : test.skip;

/** Tries at these times; `open` says which of them connected. */
const tries = (times, open) => times.map(at => ({ at, open: open(at) }));
const EVERY_HALF_SECOND = Array.from({ length: 20 }, (_, i) => i * 500);

describe('the answer: what the tries of the second half say', () => {
  test('open when every one of them connected, closed when none did', () => {
    expect(answerOf(tries(EVERY_HALF_SECOND, () => true), 10000)).toBe('open');
    expect(answerOf(tries(EVERY_HALF_SECOND, () => false), 10000)).toBe('closed');
  });

  test('a port that answered the pod\'s first tries only is closed', () => {
    expect(answerOf(tries(EVERY_HALF_SECOND, at => at === 0), 10000)).toBe('closed');
    expect(answerOf(tries(EVERY_HALF_SECOND, at => at < 4500), 10000)).toBe('closed');
  });

  test('a port that refused the pod\'s first tries only is open (#1308)', () => {
    expect(answerOf(tries(EVERY_HALF_SECOND, at => at > 0), 10000)).toBe('open');
    expect(answerOf(tries(EVERY_HALF_SECOND, at => at >= 5000), 10000)).toBe('open');
  });

  test('tries that do not agree in the second half are neither: changing', () => {
    expect(answerOf(tries(EVERY_HALF_SECOND, at => at < 5500), 10000)).toBe('changing');
    expect(answerOf(tries(EVERY_HALF_SECOND, at => at >= 9500), 10000)).toBe('changing');
    expect(answerOf(tries(EVERY_HALF_SECOND, at => at !== 7000), 10000)).toBe('changing');
  });

  test('the second half begins at half the time: a try begun then counts, one a millisecond before does not', () => {
    expect(answerOf([{ at: 4999, open: true }, { at: 5000, open: false }], 10000)).toBe('closed');
    expect(answerOf([{ at: 4999, open: false }, { at: 5000, open: true }], 10000)).toBe('open');
    expect(answerOf([{ at: 4999, open: true }, { at: 5000, open: true }, { at: 5001, open: false }], 10000)).toBe('changing');
  });

  test('no try in the second half is no answer to give: changing', () => {
    expect(answerOf([{ at: 0, open: true }], 2000)).toBe('changing');
    expect(answerOf([{ at: 0, open: false }], 2000)).toBe('changing');
    expect(answerOf([], 10000)).toBe('changing');
  });

  test('a time of zero is one try, which is the answer', () => {
    expect(answerOf([{ at: 0, open: true }], 0)).toBe('open');
    expect(answerOf([{ at: 0, open: false }], 0)).toBe('closed');
  });

  test('the three answers end the pod\'s Node differently, and none as a Node that failed does', () => {
    expect(EXIT).toEqual({ open: 0, closed: 10, changing: 11 });
    expect(Object.isFrozen(EXIT)).toBe(true);
    // 1: an exception nothing caught. 2: the arguments.
    expect(Object.values(EXIT)).not.toContain(1);
    expect(Object.values(EXIT)).not.toContain(2);
  });

  test('the tries are written on one line, each with its time', () => {
    expect(lineOf([{ at: 12, open: true }, { at: 530, open: false }])).toBe('12:open 530:closed');
    expect(lineOf([])).toBe('');
  });
});

describe('the tries, with a clock of the test\'s own', () => {
  /** A clock; `takes` is how long a try lasts, `open(at)` what it finds. */
  function world({ takes = 0, open = () => false } = {}) {
    let time = 1000000;
    const begun = [];
    const pauses = [];
    return {
      begun,
      pauses,
      now: () => time,
      pause: async (ms) => { pauses.push(ms); time += ms; },
      connect: async () => {
        const at = time - 1000000;
        begun.push(at);
        time += takes;
        return open(at);
      },
    };
  }

  test('a try every half second, the first at the start, none once the time is up', async () => {
    const w = world();
    const made = await tryFor({ windowMs: 10000, connect: w.connect, now: w.now, pause: w.pause });
    expect(made.map(one => one.at)).toEqual(EVERY_HALF_SECOND);
    expect(w.pauses).toEqual(Array.from({ length: 19 }, () => PAUSE_MS));
    expect(PAUSE_MS).toBe(500);
  });

  test('each try is kept with what it found', async () => {
    const w = world({ open: at => at < 1000 });
    const made = await tryFor({ windowMs: 2000, connect: w.connect, now: w.now, pause: w.pause });
    expect(made).toEqual([{ at: 0, open: true }, { at: 500, open: true }, { at: 1000, open: false }, { at: 1500, open: false }]);
    expect(answerOf(made, 2000)).toBe('closed');
  });

  test('a port that says nothing: each try lasts its two seconds, and two of them are in the second half', async () => {
    const w = world({ takes: TRY_TIMEOUT_MS });
    const made = await tryFor({ windowMs: 10000, connect: w.connect, now: w.now, pause: w.pause });
    expect(TRY_TIMEOUT_MS).toBe(2000);
    expect(made.map(one => one.at)).toEqual([0, 2500, 5000, 7500]);
    expect(answerOf(made, 10000)).toBe('closed');
  });

  test('a try that would begin when the time is up is not made', async () => {
    const w = world();
    expect((await tryFor({ windowMs: 1000, connect: w.connect, now: w.now, pause: w.pause })).map(one => one.at)).toEqual([0, 500]);
    const exact = world({ takes: 500 });
    // After the try of 0 it is 500, and a pause would end at the time itself.
    expect((await tryFor({ windowMs: 1000, connect: exact.connect, now: exact.now, pause: exact.pause })).map(one => one.at)).toEqual([0]);
    const before = world({ takes: 499 });
    expect((await tryFor({ windowMs: 1000, connect: before.connect, now: before.now, pause: before.pause })).map(one => one.at)).toEqual([0, 999]);
  });

  test('a time of zero is one try and no pause', async () => {
    const w = world({ open: () => true });
    expect(await tryFor({ windowMs: 0, connect: w.connect, now: w.now, pause: w.pause })).toEqual([{ at: 0, open: true }]);
    expect(w.pauses).toEqual([]);
  });

  test('the first moment and the answer together: answered at the start, refused from the next try on', async () => {
    const w = world({ open: at => at === 0 });
    const made = await tryFor({ windowMs: 10000, connect: w.connect, now: w.now, pause: w.pause });
    expect(made[0]).toEqual({ at: 0, open: true });
    expect(answerOf(made, 10000)).toBe('closed');
    expect(lineOf(made).startsWith('0:open 500:closed 1000:closed')).toBe(true);
  });
});

describe('one try', () => {
  /** A stand-in for node:net: the socket it gave, and what was asked of it. */
  function fakeNet() {
    const handlers = {};
    const socket = {
      destroyed: 0,
      timeout: null,
      setTimeout(ms, then) { socket.timeout = { ms, then }; },
      on(event, then) { handlers[event] = then; },
      destroy() { socket.destroyed += 1; },
    };
    const asked = [];
    return { socket, handlers, asked, connect: (port, host) => { asked.push([port, host]); return socket; } };
  }

  test('connects to the port of the host, and is true once the connection is made', async () => {
    const fake = fakeNet();
    const result = connectTo(fake, 'oscar.oscar.svc.cluster.local', 3001)();
    expect(fake.asked).toEqual([[3001, 'oscar.oscar.svc.cluster.local']]);
    fake.handlers.connect();
    await expect(result).resolves.toBe(true);
    expect(fake.socket.destroyed).toBe(1);
  });

  test('is false when the connection is refused', async () => {
    const fake = fakeNet();
    const result = connectTo(fake, 'h', 1)();
    fake.handlers.error(new Error('ECONNREFUSED'));
    await expect(result).resolves.toBe(false);
    expect(fake.socket.destroyed).toBe(1);
  });

  test('is false when nothing answered within the time a try has', async () => {
    const fake = fakeNet();
    const result = connectTo(fake, 'h', 1)();
    expect(fake.socket.timeout.ms).toBe(TRY_TIMEOUT_MS);
    fake.socket.timeout.then();
    await expect(result).resolves.toBe(false);
    expect(fake.socket.destroyed).toBe(1);
  });

  test('what comes first counts, and the socket is closed once', async () => {
    const refusedFirst = fakeNet();
    const first = connectTo(refusedFirst, 'h', 1)();
    refusedFirst.handlers.error(new Error('ECONNRESET'));
    refusedFirst.handlers.connect();
    refusedFirst.socket.timeout.then();
    await expect(first).resolves.toBe(false);
    expect(refusedFirst.socket.destroyed).toBe(1);

    const connectedFirst = fakeNet();
    const second = connectTo(connectedFirst, 'h', 1)();
    connectedFirst.handlers.connect();
    connectedFirst.handlers.error(new Error('late'));
    await expect(second).resolves.toBe(true);
    expect(connectedFirst.socket.destroyed).toBe(1);
  });

  test('each call is a try of its own', async () => {
    const fake = fakeNet();
    const connect = connectTo(fake, 'h', 7);
    const one = connect();
    fake.handlers.connect();
    await one;
    const two = connect();
    fake.handlers.error(new Error('x'));
    await expect(two).resolves.toBe(false);
    expect(fake.asked).toEqual([[7, 'h'], [7, 'h']]);
  });
});

describe('the file as the pod\'s Node gets it: node -e <text> probe <host> <port> <seconds>', () => {
  const servers = [];
  afterAll(() => { for (const server of servers) if (server.listening) server.close(); });

  /** A port of this machine that answers; `onConnection` sees each connection. */
  function listening(onConnection = () => {}) {
    return new Promise((resolve) => {
      const server = net.createServer((socket) => { socket.destroy(); onConnection(server); });
      servers.push(server);
      server.listen(0, '127.0.0.1', () => resolve(server));
    });
  }

  /** A port of this machine that nothing listens on: one that was just given back. */
  async function silentPort() {
    const server = await listening();
    const { port } = server.address();
    await new Promise(resolve => server.close(resolve));
    return port;
  }

  function probe(args) {
    return new Promise((resolve) => {
      const child = spawn(process.execPath, ['-e', fileText, 'probe', ...args.map(String)]);
      let out = '';
      let err = '';
      child.stdout.on('data', (chunk) => { out += chunk; });
      child.stderr.on('data', (chunk) => { err += chunk; });
      child.on('close', code => resolve({ code, out, err }));
    });
  }

  test('a port that answers: exit 0, its tries and its answer on the output', async () => {
    const server = await listening();
    const r = await probe(['127.0.0.1', server.address().port, 1]);
    expect(r.err).toBe('');
    expect(r.code).toBe(0);
    const [triesLine, answerLine] = r.out.trim().split('\n');
    expect(triesLine).toMatch(/^tries: \d+:open( \d+:open)*$/);
    expect(answerLine).toBe('answer: open');
  }, 20000);

  test('a port nothing listens on: exit 10', async () => {
    const r = await probe(['127.0.0.1', await silentPort(), 1]);
    expect(r.code).toBe(10);
    const [triesLine, answerLine] = r.out.trim().split('\n');
    expect(triesLine).toMatch(/^tries: \d+:closed( \d+:closed)*$/);
    expect(answerLine).toBe('answer: closed');
  }, 20000);

  test('a port that answers the first try and no other: exit 10, and the first try is on the line', async () => {
    // The port stops answering at its first connection: nothing here is timed.
    const server = await listening(self => self.close());
    const r = await probe(['127.0.0.1', server.address().port, 2]);
    expect(r.code).toBe(10);
    expect(r.out).toMatch(/^tries: \d+:open \d+:closed/);
    expect(r.out).toContain('answer: closed');
  }, 20000);

  test('arguments that are not a host, a port and a time: exit 2 and no answer', async () => {
    for (const args of [['127.0.0.1', 'x', 1], ['127.0.0.1', '80.5', 1], ['127.0.0.1', 80, 'soon'], ['127.0.0.1', 80, -1], ['', 80, 1]]) {
      const r = await probe(args);
      expect(r.code).toBe(2);
      expect(r.out).toBe('');
      expect(r.err).toContain('usage: probe <host> <port> <seconds>');
    }
  }, 30000);

  test('required as a module it runs nothing, and reads only node: modules', () => {
    const required = [...fileText.matchAll(/require\(([^)]*)\)/g)].map(m => m[1]);
    expect(required).toEqual(['\'node:net\'']);
    expect(fileText).toContain('if (process.argv[1] === \'probe\') main(process.argv.slice(2));');
    expect(process.argv[1]).not.toBe('probe');
  });
});

describe('probe-run-network.sh, with a kubectl of the test\'s own', () => {
  const made = [];
  afterAll(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }); });

  /**
   * Runs the script from a copy of its folder. The stand-in kubectl answers
   * the pod's phase, its Node's exit and its output, and writes each call.
   */
  function run({ phase = 'Failed', code = '10', log = '', logsFail = false, codeFails = false, env = {}, withFile = true } = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-probe-'));
    made.push(root);
    fs.copyFileSync(path.join(CI, 'probe-run-network.sh'), path.join(root, 'probe-run-network.sh'));
    if (withFile) fs.copyFileSync(FILE, path.join(root, 'probe-run-network.js'));
    const bin = path.join(root, 'bin');
    fs.mkdirSync(bin);
    const calls = path.join(root, 'calls');
    fs.writeFileSync(path.join(root, 'log'), log);
    const overridesFile = path.join(root, 'overrides.json');
    const logs = logsFail ? 'echo "pod not found" >&2; exit 1' : `cat "${path.join(root, 'log')}"`;
    // Each call on a line of its own: the overrides are kept apart.
    fs.writeFileSync(path.join(bin, 'kubectl'), [
      '#!/usr/bin/env bash',
      'line=""',
      'for a in "$@"; do',
      '  case "$a" in',
      `    --overrides=*) printf '%s' "\${a#--overrides=}" > "${overridesFile}"; a="--overrides=" ;;`,
      '  esac',
      '  line="$line $a"',
      'done',
      `printf '%s\\n' "\${line# }" >> "${calls}"`,
      'case "$line" in',
      '  *" run "*) ;;',
      `  *status.phase*) printf '%s' "${phase}" ;;`,
      `  *exitCode*) ${codeFails ? 'echo "the server is not there" >&2; exit 1' : `printf '%s' "${code}"`} ;;`,
      `  *" logs "*) ${logs} ;;`,
      'esac',
      '',
    ].join('\n'), { mode: 0o755 });
    // The script waits a second between two looks at the pod.
    fs.writeFileSync(path.join(bin, 'sleep'), '#!/usr/bin/env bash\nexit 0\n', { mode: 0o755 });
    const r = spawnSync('bash', [path.join(root, 'probe-run-network.sh'), 'probe-public', 'oscar.oscar.svc.cluster.local', '3001'], {
      env: { PATH: `${bin}:${process.env.PATH}`, ...env },
      encoding: 'utf8',
    });
    const read1 = name => (fs.existsSync(path.join(root, name)) ? fs.readFileSync(path.join(root, name), 'utf8') : '');
    return { status: r.status, out: r.stdout, err: r.stderr, calls: read1('calls').split('\n').filter(Boolean), overrides: read1('overrides.json') };
  }
  const AGREE = 'tries: 0:closed 500:closed 1000:closed\nanswer: closed\n';
  const FIRST_ONLY = 'tries: 14:open 520:closed 1022:closed\nanswer: closed\n';

  bashTest('the three answers are read from how the pod\'s Node ended', () => {
    expect(run({ phase: 'Succeeded', code: '0' })).toMatchObject({ status: 0, out: 'open\n' });
    expect(run({ phase: 'Failed', code: '10' })).toMatchObject({ status: 0, out: 'closed\n' });
    expect(run({ phase: 'Failed', code: '11' })).toMatchObject({ status: 0, out: 'changing\n' });
  });

  bashTest('a pod that ended is looked at once, whichever way it ended', () => {
    for (const given of [{ phase: 'Succeeded', code: '0' }, { phase: 'Failed', code: '10' }]) {
      expect(run(given).calls.filter(call => call.includes('status.phase'))).toHaveLength(1);
    }
  });

  bashTest('a Node that ended any other way is no answer: nothing printed, and the script fails', () => {
    for (const code of ['1', '2', '137', '', '100', '011']) {
      const r = run({ phase: 'Failed', code });
      expect(r.status).toBe(1);
      expect(r.out).toBe('');
      expect(r.err).toBe(`The probe pod ended without an answer (exit ${code || 'none'}): nothing is known of oscar.oscar.svc.cluster.local:3001.\n`);
    }
  });

  bashTest('an exit that cannot be read is no answer, and the pod is removed all the same', () => {
    const r = run({ codeFails: true });
    expect(r.status).toBe(1);
    expect(r.out).toBe('');
    expect(r.err).toBe('the server is not there\nThe probe pod ended without an answer (exit none): nothing is known of oscar.oscar.svc.cluster.local:3001.\n');
    expect(r.calls[r.calls.length - 1]).toBe('-n oscar-runs delete pod probe-public --wait=false');
  });

  bashTest('a pod that did not run is no answer either, whatever its Node would have said', () => {
    for (const phase of ['Pending', 'Running', '']) {
      const r = run({ phase, code: '10' });
      expect(r.status).toBe(1);
      expect(r.out).toBe('');
      expect(r.err).toBe(`The probe pod did not run (phase: ${phase || 'none'}): nothing is known of oscar.oscar.svc.cluster.local:3001.\n`);
      // It was looked at 90 times, and its exit and output were not asked.
      expect(r.calls.filter(call => call.includes('status.phase'))).toHaveLength(90);
      expect(r.calls.some(call => call.includes('exitCode') || call.includes(' logs '))).toBe(false);
    }
  });

  const printed = tries => `probe-public, each try with its time in ms from the pod's start: ${tries}\n`;

  bashTest('the tries are printed on the error output with the pod\'s name, whatever they say, and the word alone on the output', () => {
    expect(run({ log: AGREE })).toMatchObject({ status: 0, out: 'closed\n', err: printed('0:closed 500:closed 1000:closed') });
    expect(run({ log: FIRST_ONLY })).toMatchObject({ status: 0, out: 'closed\n', err: printed('14:open 520:closed 1022:closed') });
    expect(run({ phase: 'Succeeded', code: '0', log: 'tries: 9:closed 512:open\nanswer: open\n' }))
      .toMatchObject({ status: 0, out: 'open\n', err: printed('9:closed 512:open') });
    expect(run({ code: '11', log: 'tries: 0:open 5000:open 5500:closed\nanswer: changing\n' }))
      .toMatchObject({ status: 0, out: 'changing\n', err: printed('0:open 5000:open 5500:closed') });
  });

  bashTest('tries that cannot be read are said, and the answer stands', () => {
    const unread = 'probe-public: the pod\'s tries could not be read; its answer stands.\n';
    expect(run({ logsFail: true })).toMatchObject({ status: 0, out: 'closed\n', err: unread });
    expect(run({ log: '' })).toMatchObject({ status: 0, out: 'closed\n', err: unread });
    expect(run({ phase: 'Succeeded', code: '0', log: 'answer: open\n' })).toMatchObject({ status: 0, out: 'open\n', err: unread });
  });

  bashTest('the pod is removed whatever it said, after its exit and its output are read', () => {
    for (const given of [{}, { phase: 'Succeeded', code: '0' }, { code: '11' }, { code: '1' }, { phase: 'Pending' }]) {
      const { calls } = run(given);
      const removed = calls.findIndex(call => call === '-n oscar-runs delete pod probe-public --wait=false');
      expect(removed).toBe(calls.length - 1);
      expect(calls.filter(call => call.includes('delete'))).toHaveLength(1);
    }
    const { calls } = run({ log: AGREE });
    expect(calls.findIndex(call => call.includes('exitCode'))).toBeLessThan(calls.findIndex(call => call.includes(' logs ')));
    expect(calls.findIndex(call => call.includes(' logs '))).toBeLessThan(calls.findIndex(call => call.includes('delete')));
  });

  bashTest('the pod is made as a run pod is, and its Node is given the file, then the host, the port and the time', () => {
    const r = run({ log: AGREE });
    expect(r.calls[0]).toBe('-n oscar-runs run probe-public --image=local/oscar-run:ci --restart=Never --labels=app.kubernetes.io/name=oscar-run --overrides=');
    const { spec } = JSON.parse(r.overrides);
    expect(spec.serviceAccountName).toBe('oscar-run');
    expect(spec.automountServiceAccountToken).toBe(false);
    expect(spec.restartPolicy).toBe('Never');
    const [container] = spec.containers;
    expect(spec.containers).toHaveLength(1);
    // $(cat) leaves out the file's last line end.
    expect(container.command).toEqual(['node', '-e', fileText.replace(/\n+$/, ''), 'probe', 'oscar.oscar.svc.cluster.local', '3001', '10']);
    expect(container.imagePullPolicy).toBe('Never');
    expect(container.securityContext).toEqual({ allowPrivilegeEscalation: false, capabilities: { drop: ['ALL'] } });
  });

  bashTest('PROBE_SECONDS is the time the pod tries for, and PROBE_IMAGE the image of another machine', () => {
    const r = run({ env: { PROBE_SECONDS: '4', PROBE_IMAGE: 'ghcr.io/top-phe/oscar-run:1.2.3' } });
    const [container] = JSON.parse(r.overrides).spec.containers;
    expect(container.command.slice(3)).toEqual(['probe', 'oscar.oscar.svc.cluster.local', '3001', '4']);
    expect(container.image).toBe('ghcr.io/top-phe/oscar-run:1.2.3');
    expect(container.imagePullPolicy).toBe('IfNotPresent');
    const wrong = run({ env: { PROBE_SECONDS: '4s' } });
    expect(wrong.status).toBe(2);
    expect(wrong.err).toContain('PROBE_SECONDS is not a whole number');
    expect(wrong.calls).toEqual([]);
  });

  bashTest('without the file beside it the script makes no pod', () => {
    const r = run({ withFile: false });
    expect(r.status).not.toBe(0);
    expect(r.out).toBe('');
    expect(r.calls).toEqual([]);
  });
});

describe('where the answer is read', () => {
  const workflow = read('.github/workflows/ci-kubernetes.yml');
  const check = read('OSCAR_Deploy/kubernetes/ci/node-addresses.sh');
  const script = read('OSCAR_Deploy/kubernetes/ci/probe-run-network.sh');
  const k3sGuide = read('Documentation/Server_Operations/OSCAR - k3s on one VPS.md');
  const lines = text => text.split(/\r?\n/).map(line => line.trim());

  test('the CI compares the word with the one it expects, on kind and on k3s: "changing" passes neither', () => {
    for (const line of [
      'test "$($p probe-internal oscar-internal.oscar.svc.cluster.local 3003)" = open',
      'test "$($p probe-public oscar.oscar.svc.cluster.local 3001)" = closed',
      'test "$($p probe-dispatcher oscar-dispatcher.oscar.svc.cluster.local 3002)" = closed',
    ]) expect(lines(workflow).filter(one => one === line)).toHaveLength(2);
  });

  test('the check of the nodes\' addresses asks again unless the answer is "closed", and wants "open" before', () => {
    expect(check).toContain('test "$before" = open');
    expect(check).toContain('if [ "$result" = closed ]; then break; fi');
    expect(check).toContain('test "$result" = closed');
    expect(check).toContain('test "$("$probe" internal-after oscar-internal.oscar.svc.cluster.local 3003)" = open');
  });

  test('the script prints one word and nothing else on its output', () => {
    expect(lines(script).filter(line => /^echo /.test(line) && !line.includes('>&2'))).toEqual(['echo "$answer"']);
    expect(script).not.toContain('else echo closed');
    expect(script).toContain('script=$(cat "$here/probe-run-network.js")');
  });

  test('the k3s guide says what each of the three words means on a machine', () => {
    const at = k3sGuide.indexOf('OSCAR_Deploy/kubernetes/ci/probe-run-network.sh node-check "$ADDRESS" 6443');
    expect(at).toBeGreaterThan(0);
    const said = k3sGuide.slice(at, at + 700).replace(/\s+/g, ' ');
    for (const word of ['It prints the pod\'s tries, each with its time, then `closed`:', '`open`: run section 4\'s command, then this check again.', '`changing`: the pod\'s tries did not agree', '*The probe pod did not run*:']) {
      expect(said.includes(word)).toBe(true);
    }
  });
});
