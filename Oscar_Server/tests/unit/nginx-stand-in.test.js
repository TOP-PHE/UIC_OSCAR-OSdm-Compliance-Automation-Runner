// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * nginx-stand-in.test.js: the stand-in for OSCAR's public listener that the
 * CI job "nginx example (the VPS's proxy)" puts behind Ubuntu's nginx
 * (OSCAR_Deploy/nginx/ci/stand-in.js, #1727). The job concludes from what
 * the stand-in says of its connections (which answer came on which, who
 * closed one and after how long): these tests hold what it says.
 */

const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const { createStandIn, filesOf } = require('../../../OSCAR_Deploy/nginx/ci/stand-in');
const { DEFAULT_KEEP_ALIVE_MS, DEFAULT_HEADERS_MS } = require('../../src/utils/processSettings');

describe('the stand-in for OSCAR behind nginx', () => {
  let folder;
  const open = [];
  const agents = [];

  beforeAll(() => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'stand-in-'));
    fs.mkdirSync(path.join(folder, 'js'));
    fs.mkdirSync(path.join(folder, 'metrics'));
    fs.writeFileSync(path.join(folder, 'js', 'Scenarios.js'), 'const a = 1;\n');
    fs.writeFileSync(path.join(folder, 'compatibility.json'), '{"current_release":"x"}\n');
    fs.writeFileSync(path.join(folder, 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    fs.writeFileSync(path.join(folder, 'metrics', 'index.html'), 'not for the outside\n');
  });

  afterEach(async () => {
    for (const agent of agents.splice(0)) agent.destroy();
    await Promise.all(open.splice(0).map((server) => new Promise((resolve) => {
      server.closeAllConnections();
      server.close(resolve);
    })));
  });

  afterAll(() => {
    fs.rmSync(folder, { recursive: true, force: true });
  });

  /** The stand-in, listening on a port of its own: { server, port }. */
  async function start(options) {
    const server = createStandIn(folder, options);
    open.push(server);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    return { server, port: server.address().port };
  }

  /** An agent that keeps one connection, as nginx keeps one to the server. */
  function keeping() {
    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
    agents.push(agent);
    return agent;
  }

  /** One request: { status, headers, body }. Without an agent, on a connection of its own, closed after the answer. */
  function ask(port, target, { agent, method = 'GET' } = {}) {
    return new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, path: target, method, agent: agent || false, headers: agent ? {} : { Connection: 'close' } }, (res) => {
        const parts = [];
        res.on('data', (part) => parts.push(part));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts) }));
      });
      req.on('error', reject);
      req.end();
    });
  }

  const connectionsOf = async (port) => JSON.parse((await ask(port, '/__connections')).body.toString('utf8'));

  /** The entry of one connection once it says what is waited for; fails after 5 s. */
  async function entryWhen(port, id, ready) {
    const until = Date.now() + 5000;
    for (;;) {
      const entry = (await connectionsOf(port)).find((c) => c.id === id);
      if (entry && ready(entry)) return entry;
      if (Date.now() > until) throw new Error(`connection ${id} never got there: ${JSON.stringify(entry)}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  test('keeps an idle connection as long as the server does, by the server\'s own settings', async () => {
    const { server } = await start();
    expect(server.keepAliveTimeout).toBe(DEFAULT_KEEP_ALIVE_MS);
    expect(server.headersTimeout).toBe(DEFAULT_HEADERS_MS);
    // An environment that names them is followed, as the server follows it.
    const named = await start({ env: { KEEP_ALIVE_TIMEOUT_MS: '2000', HEADERS_TIMEOUT_MS: '4000' } });
    expect(named.server.keepAliveTimeout).toBe(2000);
    expect(named.server.headersTimeout).toBe(4000);
  });

  test('says which connection an answer came on, and which request of it', async () => {
    const { port } = await start();
    const agent = keeping();
    const first = await ask(port, '/compatibility.json', { agent });
    const second = await ask(port, '/js/scenarios.js', { agent });
    const third = await ask(port, '/nothing-here', { agent });
    expect([first, second, third].map((a) => [a.headers['x-stand-in-connection'], a.headers['x-stand-in-request']])).toEqual([['1', '1'], ['1', '2'], ['1', '3']]);
    // Another client is another connection, and counts its own requests.
    const other = await ask(port, '/compatibility.json');
    expect([other.headers['x-stand-in-connection'], other.headers['x-stand-in-request']]).toEqual(['2', '1']);
    const again = await ask(port, '/compatibility.json', { agent });
    expect([again.headers['x-stand-in-connection'], again.headers['x-stand-in-request']]).toEqual(['1', '4']);
  });

  test('lists its connections: open or not, and how many requests each served', async () => {
    const { port } = await start();
    const agent = keeping();
    await ask(port, '/compatibility.json', { agent });
    await ask(port, '/compatibility.json', { agent });
    const list = await connectionsOf(port);
    expect(list[0]).toEqual({ id: 1, requests: 2, open: true, closedBy: null, idleMs: null });
    // The list itself was asked on a second connection, which is in it.
    expect(list[1]).toMatchObject({ id: 2, requests: 1, open: true });
    expect(Object.keys(list[1]).sort()).toEqual(['closedBy', 'id', 'idleMs', 'open', 'requests']);
  });

  test('a connection the other end closes is "peer", with the time since its last answer', async () => {
    let clock = 1_000_000;
    const { port } = await start({ now: () => clock });
    const agent = keeping();
    await ask(port, '/compatibility.json', { agent });
    // The time counts from the last answer, not from the connection's start nor from its first answer.
    clock += 5_000;
    await ask(port, '/compatibility.json', { agent });
    // A request on another connection, answered after that one: its answer is noted as sent.
    await entryWhen(port, 1, (c) => c.requests === 2);
    clock += 61_000;
    agent.destroy();
    const closed = await entryWhen(port, 1, (c) => !c.open);
    expect(closed).toEqual({ id: 1, requests: 2, open: false, closedBy: 'peer', idleMs: 61_000 });
  });

  test('a connection the stand-in closes itself, its keep-alive over, is "server"', async () => {
    const { port } = await start({ env: { KEEP_ALIVE_TIMEOUT_MS: '1000', HEADERS_TIMEOUT_MS: '2000' } });
    // A client that keeps its end open whatever the answer says, as nginx
    // does: Node's own agent reads the answer's Keep-Alive header and closes
    // first, which would be "peer".
    const socket = net.connect(port, '127.0.0.1');
    const asked = Date.now();
    const ended = new Promise((resolve) => socket.on('close', resolve));
    await new Promise((resolve, reject) => {
      socket.on('error', reject);
      socket.once('data', resolve);
      socket.write('GET /compatibility.json HTTP/1.1\r\nHost: oscar.example.com\r\n\r\n');
    });
    await ended;
    const closed = await entryWhen(port, 1, (c) => !c.open);
    expect(closed).toMatchObject({ id: 1, requests: 1, open: false, closedBy: 'server' });
    // About its keep-alive, on the real clock: never before, and soon after.
    expect(closed.idleMs).toBeGreaterThanOrEqual(900);
    expect(Date.now() - asked).toBeLessThan(5000);
  });

  test('reads a path without regard to case, as OSCAR\'s routes do, and a folder by its index.html', async () => {
    const { port } = await start();
    for (const target of ['/js/scenarios.js', '/JS/Scenarios.JS', '/js/scenarios.js?v=3']) {
      const answer = await ask(port, target);
      expect([target, answer.status, answer.body.toString('utf8')]).toEqual([target, 200, 'const a = 1;\n']);
      expect(answer.headers['content-type']).toBe('text/javascript; charset=utf-8');
    }
    for (const target of ['/metrics', '/metrics/', '/METRICS/', '/metrics/index.html']) {
      const answer = await ask(port, target);
      expect([target, answer.status, answer.body.toString('utf8')]).toEqual([target, 200, 'not for the outside\n']);
    }
    expect((await ask(port, '/compatibility.json')).headers['content-type']).toBe('application/json; charset=utf-8');
    expect((await ask(port, '/logo.png')).headers['content-type']).toBe('image/png');
  });

  test('says the length of what it sends, so the proxy can keep the connection; HEAD sends the head alone', async () => {
    const { port } = await start();
    const agent = keeping();
    const whole = await ask(port, '/compatibility.json', { agent });
    expect(whole.headers['content-length']).toBe(String(whole.body.length));
    expect(whole.headers.connection).not.toBe('close');
    const head = await ask(port, '/compatibility.json', { agent, method: 'HEAD' });
    expect([head.status, head.body.length, head.headers['content-length']]).toEqual([200, 0, String(whole.body.length)]);
    // The connection served both.
    expect(head.headers['x-stand-in-connection']).toBe(whole.headers['x-stand-in-connection']);
  });

  test('serves the files it read at its start and nothing else of the disk', async () => {
    const { port } = await start();
    fs.writeFileSync(path.join(folder, 'added-later.txt'), 'x');
    try {
      for (const target of ['/added-later.txt', '/nothing', '/../compatibility.json/..', `/${path.basename(folder)}/compatibility.json`, '/js', '/']) {
        expect([target, (await ask(port, target)).status]).toEqual([target, 404]);
      }
    } finally {
      fs.rmSync(path.join(folder, 'added-later.txt'));
    }
    // Another method than GET or HEAD on a file it has.
    expect((await ask(port, '/compatibility.json', { method: 'POST' })).status).toBe(405);
    expect((await ask(port, '/nothing', { method: 'POST' })).status).toBe(404);
  });

  test('filesOf lists a folder under lower-case paths, with each folder\'s index.html under the folder\'s own', () => {
    const files = filesOf(folder);
    expect([...files.keys()].sort()).toEqual(['/compatibility.json', '/js/scenarios.js', '/logo.png', '/metrics', '/metrics/', '/metrics/index.html']);
    expect(files.get('/metrics')).toBe(files.get('/metrics/index.html'));
    expect(files.get('/logo.png').type).toBe('image/png');
  });
});

describe('the stand-in in the CI job', () => {
  const REPO = path.resolve(__dirname, '../../..');
  const workflow = fs.readFileSync(path.join(REPO, '.github/workflows/ci-kubernetes.yml'), 'utf8').replaceAll('\r\n', '\n');

  test('is started by the job on OSCAR\'s port, with the files the job asks for', () => {
    expect(workflow).toContain('nohup node OSCAR_Deploy/nginx/ci/stand-in.js "$site" 3001 > "$RUNNER_TEMP/site.log" 2>&1 &');
    expect(workflow).not.toContain('python3 -m http.server 3001');
    // The stand-in loads the server's settings from the checkout: no package to install.
    const source = fs.readFileSync(path.join(REPO, 'OSCAR_Deploy/nginx/ci/stand-in.js'), 'utf8');
    const required = [...source.matchAll(/require\('([^']+)'\)/g)].map((m) => m[1]);
    expect(required.filter((name) => !name.startsWith('node:'))).toEqual(['../../../Oscar_Server/src/utils/processSettings']);
    const settings = fs.readFileSync(path.join(REPO, 'Oscar_Server/src/utils/processSettings.js'), 'utf8');
    expect([...settings.matchAll(/require\('([^']+)'\)/g)].map((m) => m[1]).filter((name) => !name.startsWith('node:'))).toEqual([]);
  });
});
