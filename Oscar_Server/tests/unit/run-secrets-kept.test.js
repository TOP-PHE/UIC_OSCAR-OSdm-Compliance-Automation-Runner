// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * run-secrets-kept.test.js — #1467: what is kept of a run names no secret,
 * and a credential is text, never a template.
 */

const { randomUUID } = require('node:crypto');
const { run, colEncrypt } = require('../../src/db/db');
const { holdRunSecrets, forgetRunSecrets, maskRunSecrets } = require('../../src/worker/runLineSecrets');
const { redactHeaders, runDedicatedHeaders } = require('../../src/reports/structureResults');
const { credentialFieldsOf } = require('../../src/api/helpers/credentialsInput');

const OPEN = '{' + '{';

describe('the lines kept of a run', () => {
  const TOKEN = 'eyJhbGciOiJIUzI1NiJ9.payload-of-the-token.signature';
  const SECRET = 'run-secret-0123456789abcdef';

  test('hold none of the values the run was given', () => {
    const runId = randomUUID();
    holdRunSecrets(runId, [TOKEN, SECRET, null, undefined, 42, 'short']);
    const line = `GET /bookings/${SECRET} with Bearer ${TOKEN} and again ${TOKEN}`;
    const kept = maskRunSecrets(runId, line);
    expect(kept).not.toContain(TOKEN);
    expect(kept).not.toContain(SECRET);
    // The head and tail of a long value stay, so that two lines can be told to hold the same one.
    expect(kept).toContain('eyJh…[masked ');
    expect(kept.split('…[masked ').length - 1).toBe(3);
    // A value of fewer than 8 characters is not held: it would mask ordinary text.
    expect(maskRunSecrets(runId, 'a short word')).toBe('a short word');
    expect(maskRunSecrets(runId, 'nothing of the run here')).toBe('nothing of the run here');
    forgetRunSecrets(runId);
  });

  test('a value given later (a renewed token) is masked too; another run is not concerned', () => {
    const one = randomUUID();
    const other = randomUUID();
    holdRunSecrets(one, [TOKEN]);
    holdRunSecrets(one, ['renewed-token-abcdefgh']);
    expect(maskRunSecrets(one, `old ${TOKEN} new renewed-token-abcdefgh`)).not.toMatch(/renewed-token|payload-of-the-token/);
    expect(maskRunSecrets(other, `old ${TOKEN}`)).toBe(`old ${TOKEN}`);
    forgetRunSecrets(one);
    expect(maskRunSecrets(one, `old ${TOKEN}`)).toBe(`old ${TOKEN}`);
  });

  test('a value is never read as a pattern, and what is not text is given back', () => {
    const runId = randomUUID();
    holdRunSecrets(runId, ['a.*b(c)+[d]$^']);
    expect(maskRunSecrets(runId, 'x a.*b(c)+[d]$^ y')).toBe('x [masked] y');
    expect(maskRunSecrets(runId, 'x aXXb y')).toBe('x aXXb y');
    expect(maskRunSecrets(runId, null)).toBeNull();
    forgetRunSecrets(runId);
  });
});

describe('the dedicated headers of a company in what is kept', () => {
  test('are masked by name, whatever their value; the others keep theirs', () => {
    const headers = { 'X-Vendor-Key': 'k-123', 'x-partner': 'partner-value-of-twenty-chars', Accept: 'application/json', Authorization: 'Bearer abcdefghijklmnopqrstuvwxyz' };
    const kept = redactHeaders(headers, [], new Set(['x-vendor-key', 'x-partner']));
    expect(kept['X-Vendor-Key']).not.toContain('k-123');
    expect(kept['x-partner']).not.toBe(headers['x-partner']);
    expect(kept.Accept).toBe('application/json');
    expect(kept.Authorization).not.toContain('abcdefghijklmnopqrstuvwxyz');
    // Without the names, as before: only the fixed names and the secrets by value.
    expect(redactHeaders(headers).Accept).toBe('application/json');
    expect(redactHeaders(headers)['X-Vendor-Key']).toBe('k-123');
  });

  test('are read from the company of the run: names in lower case, values written as sent', () => {
    const company = randomUUID();
    const user = randomUUID();
    const runId = randomUUID();
    const list = [
      { name: 'X-Vendor-Key', value: 'vendor-key-0123456789' },
      { name: 'X-Trace', value: `${OPEN}uuid}}` },
      { name: 'X-Short', value: 'abc' },
      { name: '', value: 'nameless-value-123' },
    ];
    run('INSERT INTO companies (id, name, slug, extra_headers) VALUES (?, ?, ?, ?)', [company, 'Kept Rail', `kept-${company.slice(0, 8)}`, colEncrypt(JSON.stringify(list))]);
    run("INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, 'x', 'test_manager')", [user, company, `tm-${user.slice(0, 8)}@kept.example`]);
    run("INSERT INTO runs (id, company_id, user_id, status) VALUES (?, ?, ?, 'COMPLETED')", [runId, company, user]);
    const dedicated = runDedicatedHeaders(runId);
    expect([...dedicated.names].sort()).toEqual(['x-short', 'x-trace', 'x-vendor-key']);
    // A template is filled in by the run with values masked on their own; a short value would mask ordinary text.
    expect(dedicated.values).toEqual(['vendor-key-0123456789']);
    expect(runDedicatedHeaders(randomUUID())).toEqual({ names: new Set(), values: [] });
    run('DELETE FROM companies WHERE id = ?', [company]);
    run('DELETE FROM users WHERE id = ?', [user]);
  });
});

describe('a credential saved in API Config', () => {
  test.each(['token_url', 'oauth_scope', 'oauth_extra', 'access_token', 'client_id', 'client_secret', 'requestor', 'subscription_key'])(
    '%s holding template text is refused', (field) => {
      // The token URL is read as an address first: the template is in an address that is one.
      const start = field === 'token_url' ? 'https://auth.example.org/token/' : 'value-';
      const out = credentialFieldsOf({ [field]: `${start}${OPEN}process.env.OSCAR_RUN_SECRET}}` });
      expect(out.error).toContain(`${field} contains "${OPEN}"`);
      expect(out.fields).toBeUndefined();
    });

  test('the custom token request keeps its own placeholders, which the server fills in', () => {
    const out = credentialFieldsOf({ oauth_custom_template: `{"body":{"id":"${OPEN}client_id}}"}}` });
    expect(out.error).toBeUndefined();
    expect(out.changed).toEqual(['oauth_custom_template']);
  });

  test('plain values are taken as before', () => {
    const out = credentialFieldsOf({ client_id: ' an-id ', requestor: 'a requestor' });
    expect(out.error).toBeUndefined();
    expect(out.changed.sort()).toEqual(['client_id_enc', 'requestor_enc']);
  });
});

describe('the dedicated headers in the HTML reports of a run', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { spawnSync } = require('node:child_process');
  const LIBRARY = path.resolve(__dirname, '../../../Bruno_Collection/library-bruno');
  const VALUE = 'vendor-key-0123456789';

  afterEach(() => { delete global.bru; });

  test('the report written during the run masks them by name and by value, and says which', () => {
    global.bru = {
      getEnvVar: (name) => (name === '__extraHeaders' ? JSON.stringify([{ name: 'X-Vendor-Key', value: VALUE }, { name: 'X-Short', value: 'abc' }]) : undefined),
      getProcessEnv: () => undefined,
    };
    const { _redactHeaders, _dedicatedHeaders } = require(path.join(LIBRARY, 'reportGenerator.js'));
    expect(_dedicatedHeaders()).toEqual({ names: ['x-vendor-key', 'x-short'], values: [VALUE] });
    const kept = _redactHeaders({ 'x-vendor-key': VALUE, 'X-Short': 'abc', 'X-Echo': `seen ${VALUE} here`, Accept: 'application/json' });
    expect(JSON.stringify(kept)).not.toContain(VALUE);
    expect(kept['X-Short']).not.toBe('abc');
    expect(kept.Accept).toBe('application/json');
    // Without the variable (a standalone run without dedicated headers): as before.
    global.bru = { getEnvVar: () => undefined, getProcessEnv: () => undefined };
    expect(_dedicatedHeaders()).toEqual({ names: [], values: [] });
    expect(_redactHeaders({ 'x-vendor-key': VALUE })['x-vendor-key']).toBe(VALUE);
  });

  test('the report merged after the run masks the names the run noted', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-merge-'));
    try {
      fs.mkdirSync(path.join(root, 'library-bruno'));
      fs.mkdirSync(path.join(root, 'Validation_Reports'));
      fs.copyFileSync(path.join(LIBRARY, 'mergeReport.js'), path.join(root, 'library-bruno', 'mergeReport.js'));
      const results = [{ iterationIndex: 0, summary: {}, results: [{
        suiteName: '02-Common Requests', name: '01. POST Get Offer', test: { filename: '02-Common Requests/01. POST Get Offer.yml' },
        request: { method: 'POST', url: 'https://provider.example/offers', headers: { 'X-Vendor-Key': VALUE, Accept: 'application/json' }, data: {} },
        response: { status: 200, statusText: 'OK', headers: { 'content-type': 'application/json' }, data: { offers: [] }, responseTime: 5 },
        testResults: [], assertionResults: [],
      }] }];
      fs.writeFileSync(path.join(root, 'Validation_Reports', '.bru_results.json'), JSON.stringify(results));
      const write = (meta) => fs.writeFileSync(path.join(root, 'Validation_Reports', '.report_tmp.json'), JSON.stringify({ meta, requests: [] }));
      const merged = () => {
        const out = spawnSync(process.execPath, [path.join(root, 'library-bruno', 'mergeReport.js'), 'OTST_Kept_Env'], { encoding: 'utf8' });
        expect(out.status).toBe(0);
        const name = fs.readdirSync(path.join(root, 'Validation_Reports')).find((f) => f.endsWith('_Report.html'));
        return fs.readFileSync(path.join(root, 'Validation_Reports', name), 'utf8');
      };
      write({ maskedHeaders: ['x-vendor-key'] });
      const masked = merged();
      expect(masked).toContain('X-Vendor-Key');
      expect(masked).not.toContain(VALUE);
      // Without the note of the run (a capture of before this version), the value is shown as before.
      write({});
      expect(merged()).toContain(VALUE);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
