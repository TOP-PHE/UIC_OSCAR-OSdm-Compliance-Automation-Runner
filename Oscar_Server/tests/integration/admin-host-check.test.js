// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * admin-host-check.test.js — #1670: GET /v1/admin/host-check is read only
 * and for administrators only, and nothing under it starts the host's check
 * or changes what it looks at.
 */

process.env.JWT_SECRET = 'test-jwt-secret-for-host-check';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const jwt = require('jsonwebtoken');
const { randomUUID } = require('node:crypto');
const request = require('supertest');
const { buildAppWithRoute } = require('../helpers/test-app');
const { run } = require('../../src/db/db');
const H = require('../../src/utils/hostCheck');

const app = buildAppWithRoute('/v1/admin', '../../src/api/routes/admin');
const companyId = randomUUID();
// One user row per role: a token stands for a real user of that role (sessionUser).
const ROLES = ['administrator', 'company_user', 'test_manager', 'certification_user'];
const userIds = Object.fromEntries(ROLES.map((r) => [r, randomUUID()]));
const token = (role) => jwt.sign({ sub: userIds[role], email: `${role}@hc-test.com`, companyId, role }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' });
const asAdmin = () => request(app).get('/v1/admin/host-check').set('Authorization', `Bearer ${token('administrator')}`);
const checkedAt = new Date(Date.now() - 3600e3).toISOString().slice(0, 19) + 'Z';

let dir; let before;
beforeAll(() => {
  before = process.env.OSCAR_HOST_CHECK_PATH;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oscar-hc-route-'));
  process.env.OSCAR_HOST_CHECK_PATH = path.join(dir, 'host-check.json');
  run(`INSERT INTO companies (id, name, slug) VALUES (?, 'HC Test Co', ?)`, [companyId, `hc-test-${companyId.slice(0, 8)}`]);
  for (const role of ROLES) {
    run(`INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, 'x', ?)`, [userIds[role], companyId, `${role}@hc-test.com`, role]);
  }
});
afterAll(() => {
  if (before === undefined) delete process.env.OSCAR_HOST_CHECK_PATH; else process.env.OSCAR_HOST_CHECK_PATH = before;
  run('DELETE FROM companies WHERE id = ?', [companyId]);
  for (const role of ROLES) run('DELETE FROM users WHERE id = ?', [userIds[role]]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('401 without a token, 403 for every other role', async () => {
  expect((await request(app).get('/v1/admin/host-check')).status).toBe(401);
  for (const role of ['company_user', 'test_manager', 'certification_user']) {
    const res = await request(app).get('/v1/admin/host-check').set('Authorization', `Bearer ${token(role)}`);
    expect([role, res.status]).toEqual([role, 403]);
  }
});

test('no result yet', async () => {
  const res = await asAdmin();
  expect(res.status).toBe(200);
  expect(res.body).toEqual({ state: 'none' });
  expect(res.headers['cache-control']).toBe('no-store');
});

test('a result, with only what the page knows', async () => {
  const lines = H.LINES.map((id) => ({ id, state: 'ok', codes: [], names: [], count: null }));
  lines[5] = { id: 'ssh', state: 'differs', codes: ['passwords_accepted', 'made_up'], names: [], count: null, config: '/etc/ssh/sshd_config' };
  lines[3] = { id: 'containers', state: 'differs', codes: ['container_image_differs'], names: ['oscar-loki', '/var/lib/docker'], count: null };
  fs.writeFileSync(process.env.OSCAR_HOST_CHECK_PATH, JSON.stringify({ format: 1, checked_at: checkedAt, release: 'release-2026.708', host: 'vps-1.example', lines }));
  const res = await asAdmin();
  expect(res.status).toBe(200);
  expect(res.body).toMatchObject({ state: 'reported', checked_at: checkedAt, stale: false, release: 'release-2026.708', counts: { ok: 6, differs: 2, unknown: 0, skipped: 0 } });
  expect(res.body.lines.map((line) => line.id)).toEqual([...H.LINES]);
  expect(res.body.lines[5]).toEqual({ id: 'ssh', state: 'differs', codes: ['passwords_accepted'], names: [], count: null });
  expect(res.body.lines[3].names).toEqual(['oscar-loki']);
  const text = JSON.stringify(res.body);
  for (const word of ['/etc', '/var', 'vps-1', 'made_up']) expect([word, text.includes(word)]).toEqual([word, false]);
});

test('a file that is not a result is said unreadable, with nothing of it', async () => {
  fs.writeFileSync(process.env.OSCAR_HOST_CHECK_PATH, 'root:x:0:0:root:/root:/bin/bash');
  const res = await asAdmin();
  expect(res.status).toBe(200);
  expect(res.body).toEqual({ state: 'unreadable' });
});

test('nothing starts the check or changes what it looks at', async () => {
  const auth = { Authorization: `Bearer ${token('administrator')}` };
  for (const [method, url] of [['post', '/v1/admin/host-check'], ['put', '/v1/admin/host-check'], ['patch', '/v1/admin/host-check'],
    ['delete', '/v1/admin/host-check'], ['post', '/v1/admin/host-check/run'], ['post', '/v1/admin/host-check/check'], ['get', '/v1/admin/host-check/settings']]) {
    const res = await request(app)[method](url).set(auth);
    expect([method, url, res.status]).toEqual([method, url, 404]);
  }
  const router = require('../../src/api/routes/admin');
  const paths = router.stack.filter((l) => l.route).map((l) => l.route.path).filter((p) => /host/i.test(String(p)));
  expect(paths).toEqual(['/host-check']);
  const layer = router.stack.find((l) => l.route && l.route.path === '/host-check');
  expect(Object.keys(layer.route.methods)).toEqual(['get']);
});

test('the route names its own limit in its chain, and the server writes the file nowhere', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'api', 'routes', 'admin.js'), 'utf8');
  expect(source).toMatch(/router\.get\('\/host-check', hostCheckLimiter, /);
  // No file of the server names the result but the module that reads it.
  const SRC = path.join(__dirname, '..', '..', 'src');
  const named = [];
  const walk = (folder) => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.js') && fs.readFileSync(full, 'utf8').includes('host-check.json')) named.push(path.relative(SRC, full).split(path.sep).join('/'));
    }
  };
  walk(SRC);
  expect(named.sort()).toEqual(['api/openapi/admin.js', 'api/routes/admin.js', 'utils/hostCheck.js', 'utils/metrics.js']);
  const reader = fs.readFileSync(path.join(SRC, 'utils', 'hostCheck.js'), 'utf8');
  expect(reader).not.toMatch(/writeFile|appendFile|createWriteStream|renameSync|unlinkSync|rmSync|openSync\([^)]*'[wa]/);
  expect(reader).toMatch(/fs\.openSync\(file, 'r'\)/);
});
