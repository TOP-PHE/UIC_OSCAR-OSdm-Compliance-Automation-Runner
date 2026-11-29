// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * oscar-test.test.js — the tool against a stand-in OSCAR on a loopback port.
 * The stand-in checks each client assertion with the account's public key,
 * as OSCAR does, then answers the API as OSCAR does (#1342).
 */

const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { execFileSync, spawnSync } = require('node:child_process');
const { argsOf, FILTERS, LAST_RUNS } = require('../src/args');
const { clientFor, assertionFor, privateKeyOf, originOf } = require('../src/oscar');
const { runTool, providerIdsOf, requestBodyOf, waitForVerdict, textOf, EXIT, WAIT_S } = require('../src/run');
const { OscarError } = require('../src/oscar');

const CLIENT = '3f2a91c0-1d2e-4c5b-8a9f-0123456789ab';
const COMPANY = { id: 'c0000000-0000-4000-8000-000000000000', name: 'UIC Simulateurs' };
const ALPHA = { id: 'a0000000-0000-4000-8000-000000000000', name: 'alpha' };
const BETA = { id: 'b0000000-0000-4000-8000-000000000000', name: 'beta' };
const TOOL = path.resolve(__dirname, '..', 'oscar-test.js');

const run = (code, verdict, extra = {}) => ({ id: `r-${code}`, scenario_code: code, state: 'finished', verdict, reason: null, run_url: `https://oscar.example/run-detail.html?id=r-${code}`, failures: [], warnings: [], deviations: [], ...extra });

/** A stand-in OSCAR: { origin, seen, close }. `finishAfter` status reads say running first. */
async function standIn({ publicKey, finishAfter = 1, never = false }) {
  const seen = { tokens: 0, posts: [], reads: [], scopes: [] };
  let reads = 0;
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const send = (status, body, type = 'application/json') => {
        res.writeHead(status, { 'Content-Type': type });
        res.end(type === 'application/json' ? JSON.stringify(body) : body);
      };
      const url = new URL(req.url, 'http://x');
      if (url.pathname === '/v1/api/oauth/token') {
        const form = new URLSearchParams(raw);
        const [h, p, s] = String(form.get('client_assertion')).split('.');
        const header = JSON.parse(Buffer.from(h, 'base64url'));
        const claims = JSON.parse(Buffer.from(p, 'base64url'));
        // The signature is always checked, whatever the assertion says of itself.
        const signed = crypto.verify('sha256', Buffer.from(`${h}.${p}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(s || '', 'base64url'));
        const named = claims.iss === CLIENT && claims.sub === CLIENT && claims.aud === `${origin}/v1/api/oauth/token` && claims.exp - claims.iat <= 300;
        if (!signed || header.alg !== 'ES256' || !named) return send(401, { error: 'invalid_client', error_description: 'not accepted' });
        seen.tokens += 1;
        seen.scopes.push(form.get('scope'));
        return send(200, { access_token: `tok-${seen.tokens}`, token_type: 'Bearer', expires_in: 900, scope: form.get('scope') });
      }
      if (!String(req.headers.authorization).startsWith('Bearer tok-')) return send(401, { detail: 'Missing, invalid, expired or revoked API key.' });
      if (url.pathname === '/v1/api/key') {
        return send(200, { kind: 'company_api_account', name: 'PC test client', client_id: CLIENT, company: COMPANY, providers: [ALPHA, BETA], scopes: ['runs:read', 'runs:write'] });
      }
      if (url.pathname === '/v1/api/suites') return send(200, { suites: [{ name: 'smoke', selection: { categories: ['happy'] }, codes: null }] });
      if (req.method === 'POST' && url.pathname === '/v1/api/test-requests') {
        const body = JSON.parse(raw);
        seen.posts.push({ body, key: req.headers['idempotency-key'] || null });
        return send(202, { id: 'tr-1', reference: body.reference || null, state: 'queued', providers: [
          { id: ALPHA.id, name: 'alpha', not_found: ['OTST_GONE'], runs: [run('OTST_A', null, { state: 'queued' })] },
          { id: BETA.id, name: 'beta', not_found: [], runs: [run('OTST_A', null, { state: 'queued' })] },
        ] });
      }
      if (url.pathname === '/v1/api/test-requests/tr-1') {
        seen.reads.push(url.searchParams.get('wait'));
        reads += 1;
        const done = !never && reads > finishAfter;
        return send(200, done
          ? { id: 'tr-1', state: 'finished', verdict: 'failed', counts: { passed: 1, failed: 1 } }
          : { id: 'tr-1', state: 'running', verdict: null, counts: { running: 2 } });
      }
      if (url.pathname === '/v1/api/test-requests/tr-1/results') {
        if (url.searchParams.get('format') === 'junit') return send(200, '<?xml version="1.0"?><testsuites/>\n', 'application/xml');
        return send(200, { id: 'tr-1', state: 'finished', verdict: 'failed', counts: { passed: 1, failed: 1 }, providers: [
          { id: ALPHA.id, name: 'alpha', verdict: 'failed', counts: { failed: 1 }, not_found: ['OTST_GONE'], runs: [
            run('OTST_A', 'failed', { failures: [{ step: '02. POST Booking', check: 'HTTP response status', message: 'expected 200, actual: 400', http_status: 400, problem_code: 'BOOKING_REFUSED' }] })] },
          { id: BETA.id, name: 'beta', verdict: 'passed', counts: { passed: 1 }, not_found: [], runs: [run('OTST_A', 'passed')] },
        ] });
      }
      return send(404, { detail: 'The API has no such route.' });
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  return { origin, seen, close: () => new Promise(r => server.close(r)) };
}

function keyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  return { publicKey, pem: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
}

function harness(origin, pem, files = {}) {
  const lines = [];
  const written = {};
  const client = clientFor({ origin, clientId: CLIENT, privateKey: privateKeyOf(pem) });
  const io = { out: l => lines.push(l), readFile: f => files[f], writeFile: (f, t) => { written[f] = t; } };
  return { client, io, lines, written };
}

test('settings: options or environment, and every missing piece said', () => {
  const env = { OSCAR_URL: 'https://oscar.example', OSCAR_CLIENT_ID: CLIENT, OSCAR_PRIVATE_KEY_FILE: 'k.pem' };
  const ok = argsOf(['--provider', 'alpha,beta', '--provider', 'gamma', '--suite', 'smoke'], env);
  assert.deepEqual(ok.providers, ['alpha', 'beta', 'gamma']);
  assert.equal(ok.oscar, 'https://oscar.example');
  assert.equal(argsOf(['--oscar', 'https://other', '--suite', 's', '--provider', 'a'], env).oscar, 'https://other');
  assert.match(argsOf(['--suite', 's', '--provider', 'a'], {}).error, /--oscar/);
  assert.match(argsOf(['--provider', 'a'], env).error, /exactly one of --suite/);
  assert.match(argsOf(['--suite', 's', '--scenarios', 'A', '--provider', 'a'], env).error, /exactly one/);
  assert.match(argsOf(['--suite', 's'], env).error, /--provider/);
  assert.match(argsOf(['--nope'], env).error, /Unknown option/);
  assert.match(argsOf(['--timeout', '0', '--suite', 's', '--provider', 'a'], env).error, /--timeout/);
  assert.equal(argsOf(['--whoami'], env).whoami, true);
  assert.equal(argsOf(['--whoami'], { ...env, OSCAR_PRIVATE_KEY_FILE: undefined, OSCAR_PRIVATE_KEY: 'pem' }).keyText, 'pem');
});

test('addresses: https, or http for this machine only, without a path', () => {
  assert.equal(originOf('https://oscar.example/'), 'https://oscar.example');
  assert.equal(originOf('http://localhost:3001'), 'http://localhost:3001');
  assert.throws(() => originOf('http://oscar.example'), /https/);
  assert.throws(() => originOf('https://oscar.example/v1'), /without a path/);
});

test('a suite on two providers by name: the request, the wait, the report, JUnit; exit 1 on a failure', async () => {
  const { publicKey, pem } = keyPair();
  const oscar = await standIn({ publicKey, finishAfter: 1 });
  try {
    const settings = argsOf(['--oscar', oscar.origin, '--client-id', CLIENT, '--key', 'k', '--provider', 'ALPHA', '--provider', BETA.id,
      '--suite', 'smoke', '--reference', 'pipeline 42', '--idempotency-key', 'ci-build-1001', '--junit', 'out.xml', '--json', 'out.json']);
    const h = harness(oscar.origin, pem);
    const { code, id } = await runTool(settings, h.client, h.io);
    assert.equal(code, EXIT.failed);
    assert.equal(id, 'tr-1');
    assert.deepEqual(oscar.seen.posts, [{ body: { providers: [ALPHA.id, BETA.id], suite: 'smoke', reference: 'pipeline 42' }, key: 'ci-build-1001' }]);
    assert.equal(oscar.seen.tokens, 1, 'the token is asked once and kept');
    assert.deepEqual(oscar.seen.reads, [String(WAIT_S), String(WAIT_S)]);
    const text = h.lines.join('\n');
    assert.match(text, /alpha: 1 run\(s\); not on this provider: OTST_GONE/);
    assert.match(text, /Verdict: FAILED/);
    assert.match(text, /✗ 02\. POST Booking: HTTP response status \[HTTP 400 BOOKING_REFUSED\] — expected 200, actual: 400/);
    assert.doesNotMatch(text, /beta.*OTST_A: passed/, 'passing runs are not listed one by one');
    assert.equal(h.written['out.xml'], '<?xml version="1.0"?><testsuites/>\n');
    assert.equal(JSON.parse(h.written['out.json']).verdict, 'failed');
    assert.ok(!text.includes('tok-1') && !text.includes('PRIVATE KEY'), 'no secret is printed');
  } finally {
    await oscar.close();
  }
});

test('not finished in time: exit 3, with how to wait again', async () => {
  const { publicKey, pem } = keyPair();
  const oscar = await standIn({ publicKey, never: true });
  try {
    let clock = 0;
    const settings = argsOf(['--oscar', oscar.origin, '--client-id', CLIENT, '--key', 'k', '--provider', 'alpha', '--scenarios', 'OTST_A', '--timeout', '2']);
    const h = harness(oscar.origin, pem);
    h.io.now = () => { clock += 61 * 1000; return clock; };
    const { code } = await runTool(settings, h.client, h.io);
    assert.equal(code, EXIT.timeout);
    assert.match(h.lines.at(-1), /--status tr-1/);
  } finally {
    await oscar.close();
  }
});

test('a provider the account is not given is named, with those it is', () => {
  assert.throws(() => providerIdsOf(['gamma'], { company: COMPANY, providers: [ALPHA, BETA] }), /It may test: UIC Simulateurs, alpha, beta/);
});

test('--whoami and --suites read only; a key OSCAR does not hold is refused, quoting no secret', async () => {
  const { publicKey, pem } = keyPair();
  const oscar = await standIn({ publicKey });
  try {
    const h = harness(oscar.origin, pem);
    await runTool(argsOf(['--oscar', oscar.origin, '--client-id', CLIENT, '--key', 'k', '--whoami']), h.client, h.io);
    await runTool(argsOf(['--oscar', oscar.origin, '--client-id', CLIENT, '--key', 'k', '--suites']), h.client, h.io);
    assert.match(h.lines[0], /Account "PC test client".*UIC Simulateurs/);
    assert.match(h.lines.join('\n'), /smoke: a selection/);
    assert.equal(oscar.seen.posts.length, 0);

    const other = harness(oscar.origin, keyPair().pem);
    await assert.rejects(runTool(argsOf(['--oscar', oscar.origin, '--client-id', CLIENT, '--key', 'k', '--whoami']), other.client, other.io),
      /OSCAR refused the token request \(HTTP 401\)\. invalid_client: not accepted/);
  } finally {
    await oscar.close();
  }
});

test('the assertion: ES256, one minute, the token endpoint as audience', () => {
  const { publicKey, pem } = keyPair();
  const a = assertionFor({ clientId: CLIENT, privateKey: privateKeyOf(pem), origin: 'https://oscar.example', now: 1_800_000_000_000, jti: 'j-123456' });
  const [h, p, s] = a.split('.');
  assert.ok(crypto.verify('sha256', Buffer.from(`${h}.${p}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url')));
  assert.deepEqual(JSON.parse(Buffer.from(p, 'base64url')), { iss: CLIENT, sub: CLIENT, aud: 'https://oscar.example/v1/api/oauth/token', iat: 1_800_000_000, exp: 1_800_000_060, jti: 'j-123456' });
  const short = crypto.generateKeyPairSync('ec', { namedCurve: 'P-384' }).privateKey.export({ type: 'pkcs8', format: 'pem' });
  assert.throws(() => privateKeyOf(short), /EC P-256 or RSA/);
});

test('the command line: --help, and a missing setting is exit 4 with the reason', () => {
  assert.match(execFileSync(process.execPath, [TOOL, '--help'], { encoding: 'utf8' }), /Exit code: 0 passed, 1 failed/);
  const r = spawnSync(process.execPath, [TOOL, '--suite', 'smoke'], { encoding: 'utf8', env: { PATH: process.env.PATH } });
  assert.equal(r.status, 4);
  assert.match(r.stderr, /--oscar/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-test-'));
  try {
    const missing = spawnSync(process.execPath, [TOOL, '--oscar', 'https://oscar.example', '--client-id', CLIENT, '--key', path.join(dir, 'none.pem'), '--whoami'], { encoding: 'utf8', env: { PATH: process.env.PATH } });
    assert.equal(missing.status, 4);
    assert.match(missing.stderr, /File not found/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// #1355: a proxy in front of OSCAR may cut a long wait (nginx's 60 s default answered 504).
test('a wait a proxy cuts is asked again, half as long; five cuts in a row stop with how to wait again', async () => {
  // A client whose OSCAR answers the waits listed, in turn: a status cut by a proxy, or a state.
  const clientOf = (answers) => {
    const asked = [];
    return {
      asked,
      call: async (method, where) => {
        asked.push(Number(new URL(where, 'https://o.example').searchParams.get('wait')));
        const next = answers.shift();
        if (typeof next === 'number') throw new OscarError(`GET ${where}: HTTP ${next}`, next);
        return { status: 200, body: { state: next, counts: { running: 1 } } };
      },
    };
  };
  const lines = [];
  const opts = { deadline: Date.now() + 3600 * 1000, out: l => lines.push(l) };
  assert.equal(WAIT_S < 60, true);
  const client = clientOf([504, 502, 'running', 'finished']);
  const done = await waitForVerdict(client, 'tr-1', opts);
  assert.equal(done.state, 'finished');
  // Halved at each cut, and kept short after: whatever cut one wait may cut the next.
  assert.deepEqual(client.asked, [WAIT_S, Math.floor(WAIT_S / 2), Math.floor(WAIT_S / 4), Math.floor(WAIT_S / 4)]);
  assert.equal(lines.filter(l => l.includes('a proxy cut the wait')).length, 2);

  const cut = clientOf([504, 504, 504, 504, 504]);
  await assert.rejects(waitForVerdict(cut, 'tr-9', opts), /cut the wait 5 times in a row[\s\S]*--status tr-9[\s\S]*proxy_read_timeout/);
  assert.equal(Math.min(...cut.asked), 10);
  // Any other refusal is not retried.
  await assert.rejects(waitForVerdict(clientOf([401]), 'tr-2', opts), /HTTP 401/);
});

test('a selection file from PowerShell is read whatever its encoding', () => {
  const json = '{"categories":["happy"]}';
  const le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(json, 'utf16le')]);
  const be = Buffer.from(le);
  be.swap16();
  for (const buffer of [Buffer.from(json), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(json)]), le, be]) {
    assert.deepEqual(JSON.parse(textOf(buffer)), { categories: ['happy'] });
  }
});

// The Run page's filters as options: no JSON on the command line.
test('filter options: OSCAR\'s values without case, a list given twice, the run list; one way to say what to run', () => {
  const base = ['--oscar', 'https://o.example', '--client-id', CLIENT, '--key', 'k.pem', '--provider', 'GAMMA'];
  const s = argsOf([...base, '--categories', 'HAPPY', '--groups', 'seat reservations,refund', '--groups', 'Sale,refund',
    '--forms', 'search', '--modes', 'product', '--last-run', 'to-run-again', '--run-list']);
  assert.deepEqual(s.filters, { categories: ['happy'], groups: ['Seat reservations', 'Refund', 'Sale'], forms: ['SEARCH'],
    modes: ['PRODUCT'], lastRun: 'toRunAgain', base: 'list' });
  assert.equal(s['run-list'], undefined);
  // The request carries them as the selection --selection would.
  assert.deepEqual(requestBodyOf(s, ['p1'], () => { throw new Error('no file read'); }),
    { providers: ['p1'], selection: s.filters });
  // The run list alone is a selection too.
  assert.deepEqual(argsOf([...base, '--run-list']).filters, { base: 'list' });
  assert.match(argsOf([...base, '--groups', 'Refunds']).error, /--groups: unknown value "Refunds" \(known: Reference data, .*Time limits\)/);
  assert.match(argsOf([...base, '--last-run', 'never']).error, /--last-run is one of all, toRunAgain, failed/);
  assert.match(argsOf([...base, '--suite', 'smoke', '--categories', 'happy']).error, /exactly one of --suite, --scenarios, --selection, or the filters/);
});

test('the filter values are OSCAR\'s own (when the repository is there)', { skip: !fs.existsSync(path.resolve(__dirname, '../../Oscar_Server/src/utils/runFilters.js')) }, () => {
  const RF = require('../../Oscar_Server/src/utils/runFilters.js');
  const K = require('../../Oscar_Server/src/utils/capabilities.js');
  assert.deepEqual(FILTERS, { categories: [...RF.CATEGORIES], modes: [...RF.MODES], groups: [...K.GROUPS], forms: [...RF.FORMS] });
  assert.deepEqual([...LAST_RUNS], [...RF.LAST_RUNS]);
});

// OSCAR 1.11.593: the results come by pages of runs.
test('results by pages: every page is read, its runs go to their provider; one answer without pages reads as before', async () => {
  const { allResults } = require('../src/run');
  const runOf = n => ({ id: `r${n}`, scenario_code: `S${n}`, verdict: 'passed' });
  const pages = {
    '/r': { verdict: 'failed', counts: { passed: 5 }, page: { offset: 0, limit: 2, runs: 5, next: 2 },
      providers: [{ name: 'alpha', runs: [runOf(1), runOf(2)] }, { name: 'beta', runs: [] }] },
    '/r?offset=2&limit=2': { verdict: 'failed', counts: { passed: 5 }, page: { offset: 2, limit: 2, runs: 5, next: 4 },
      providers: [{ name: 'alpha', runs: [runOf(3)] }, { name: 'beta', runs: [runOf(4)] }] },
    '/r?offset=4&limit=2': { verdict: 'failed', counts: { passed: 5 }, page: { offset: 4, limit: 2, runs: 5, next: null },
      providers: [{ name: 'alpha', runs: [] }, { name: 'beta', runs: [runOf(5)] }] },
  };
  const asked = [];
  const client = { call: async (method, where) => { asked.push(`${method} ${where}`); return { body: structuredClone(pages[where]) }; } };
  const whole = await allResults(client, '/r');
  assert.deepEqual(asked, ['GET /r', 'GET /r?offset=2&limit=2', 'GET /r?offset=4&limit=2']);
  assert.deepEqual(whole.providers.map(p => p.runs.map(r => r.scenario_code)), [['S1', 'S2', 'S3'], ['S4', 'S5']]);
  assert.equal(whole.page, undefined);
  assert.equal(whole.verdict, 'failed');
  // An OSCAR before 1.11.593, or a request of one page: one call.
  const one = { call: async () => ({ body: { verdict: 'passed', providers: [{ name: 'alpha', runs: [runOf(1)] }] } }) };
  assert.deepEqual((await allResults(one, '/r')).providers[0].runs, [runOf(1)]);
  // A server that never ends its pages is not followed for ever.
  let calls = 0;
  const endless = { call: async () => { calls += 1; return { body: { page: { limit: 1, next: calls }, providers: [{ runs: [runOf(calls)] }] } }; } };
  await allResults(endless, '/r');
  assert.equal(calls, 500);
});
