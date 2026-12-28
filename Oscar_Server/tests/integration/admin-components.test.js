// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * admin-components.test.js — #1757: GET /v1/admin/components and its
 * workbook are read only and for administrators only, and GET
 * /v1/admin/config says the server's own version, not a constant.
 */

process.env.JWT_SECRET = 'test-jwt-secret-for-components';

const fs = require('node:fs');
const path = require('node:path');
const jwt = require('jsonwebtoken');
const { randomUUID } = require('node:crypto');
const request = require('supertest');
const { buildAppWithRoute } = require('../helpers/test-app');
const { run, get } = require('../../src/db/db');
const { MODES } = require('../../src/worker/launcher');

const components = buildAppWithRoute('/v1/admin/components', '../../src/api/routes/admin-components');
const admin = buildAppWithRoute('/v1/admin', '../../src/api/routes/admin');
const own = require('../../package.json');

const companyId = randomUUID();
const ROLES = ['administrator', 'company_user', 'test_manager', 'certification_user'];
const userIds = Object.fromEntries(ROLES.map((r) => [r, randomUUID()]));
const token = (role) => jwt.sign({ sub: userIds[role], email: `${role}@components-test.com`, companyId, role }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' });
const as = (app, role, url) => request(app).get(url).set('Authorization', `Bearer ${token(role)}`);

beforeAll(() => {
  run(`INSERT INTO companies (id, name, slug) VALUES (?, 'Components Test Co', ?)`, [companyId, `components-test-${companyId.slice(0, 8)}`]);
  for (const role of ROLES) {
    run(`INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, 'x', ?)`, [userIds[role], companyId, `${role}@components-test.com`, role]);
  }
});
afterAll(() => {
  // The audit lines of this file's accounts go first: a line names its account.
  for (const role of ROLES) run('DELETE FROM auth_events WHERE user_id = ?', [userIds[role]]);
  run('DELETE FROM companies WHERE id = ?', [companyId]);
  for (const role of ROLES) run('DELETE FROM users WHERE id = ?', [userIds[role]]);
});

describe('GET /v1/admin/components', () => {
  test('401 without a session, 403 for every other role, for the list and for its workbook', async () => {
    for (const url of ['/v1/admin/components', '/v1/admin/components/download']) {
      expect([url, (await request(components).get(url)).status]).toEqual([url, 401]);
      for (const role of ['company_user', 'test_manager', 'certification_user']) {
        expect([url, role, (await as(components, role, url)).status]).toEqual([url, role, 403]);
      }
    }
  });

  test('an administrator reads the groups, each with its lines, and nothing is kept by the browser', async () => {
    const res = await as(components, 'administrator', '/v1/admin/components');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.groups.map((g) => g.key)).toEqual(['server', 'bruno', 'runtime', 'pages', 'system']);
    expect(res.body.total).toBe(res.body.groups.reduce((sum, g) => sum + g.count, 0));
    for (const group of res.body.groups) {
      expect(Object.keys(group).filter((k) => k !== 'unread').sort((a, b) => a.localeCompare(b, 'en'))).toEqual(['components', 'count', 'key', 'licences', 'title']);
      expect(group.components).toHaveLength(group.count);
      for (const component of group.components) expect(Object.keys(component)).toEqual(['name', 'version', 'licence']);
    }
    const server = res.body.groups[0];
    expect(server.components.find((c) => c.name === 'express')).toEqual({ name: 'express', version: expect.stringMatching(/^5\./), licence: 'MIT' });
  });

  test('no path of the server is answered', async () => {
    const res = await as(components, 'administrator', '/v1/admin/components');
    const app = path.resolve(__dirname, '../..');
    for (const part of [app, app.replaceAll('\\', '/'), app.replaceAll('\\', '\\\\'), 'node_modules/', '.package-lock']) expect(res.text).not.toContain(part);
  });

  test('the workbook: an .xlsx named after the server\'s version, never kept by the browser', async () => {
    const res = await as(components, 'administrator', '/v1/admin/components/download').buffer(true).parse((r, done) => {
      const chunks = [];
      r.on('data', (c) => chunks.push(c));
      r.on('end', () => done(null, Buffer.concat(chunks)));
    });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    expect(res.headers['content-disposition']).toBe(`attachment; filename="oscar-components-${own.version}.xlsx"`);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.subarray(0, 2).toString('latin1')).toBe('PK');
    expect(res.body.length).toBeGreaterThan(2000);
  });

  test('the workbook is an export: one line in the audit log, under the administrator and no company; the panel\'s own read writes none', async () => {
    const { forgetExports } = require('../../src/api/helpers/exports');
    forgetExports();
    const lines = () => require('../../src/db/db').all(
      "SELECT event_type, user_id, company_id FROM auth_events WHERE user_id = ? AND event_type LIKE 'components_%'", [userIds.administrator]);
    run("DELETE FROM auth_events WHERE user_id = ? AND event_type LIKE 'components_%'", [userIds.administrator]);
    expect((await as(components, 'administrator', '/v1/admin/components')).status).toBe(200);
    expect(lines()).toEqual([]);
    expect((await as(components, 'administrator', '/v1/admin/components/download')).status).toBe(200);
    expect(lines().map((l) => ({ ...l }))).toEqual([{ event_type: 'components_downloaded', user_id: userIds.administrator, company_id: null }]);
    // The same export again within ten minutes is the same line.
    expect((await as(components, 'administrator', '/v1/admin/components/download')).status).toBe(200);
    expect(lines()).toHaveLength(1);
    // A download that is refused writes none.
    expect((await as(components, 'certification_user', '/v1/admin/components/download')).status).toBe(403);
    expect(require('../../src/db/db').get("SELECT COUNT(*) AS n FROM auth_events WHERE event_type LIKE 'components_%' AND user_id = ?", [userIds.certification_user]).n).toBe(0);
  });

  test('a name for the workbook is the version when it is one, and nothing else', () => {
    const { workbookName } = require('../../src/api/routes/admin-components');
    expect(workbookName('1.11.687')).toBe('oscar-components-1.11.687.xlsx');
    for (const odd of ['unknown', '', undefined, null, '1.2', '1.2.3"; x="', '../1.2.3', '1.2.3\r\nSet-Cookie: a=b']) {
      expect([String(odd), workbookName(odd === undefined ? 'unknown' : odd)]).toEqual([String(odd), 'oscar-components.xlsx']);
    }
  });

  test('the routes are read only: no other method answers', async () => {
    for (const method of ['post', 'put', 'patch', 'delete']) {
      for (const url of ['/v1/admin/components', '/v1/admin/components/download']) {
        const res = await request(components)[method](url).set('Authorization', `Bearer ${token('administrator')}`);
        expect([method, url, res.status]).toEqual([method, url, 404]);
      }
    }
  });

  test('server.js mounts it before the administrators\' router', () => {
    const server = fs.readFileSync(path.join(__dirname, '../../src/server.js'), 'utf8');
    const mine = server.indexOf("app.use('/v1/admin/components', require('./api/routes/admin-components'))");
    expect(mine).toBeGreaterThan(-1);
    expect(mine).toBeLessThan(server.indexOf("app.use('/v1/admin',           require('./api/routes/admin'))"));
  });
});

describe('the real image is asked too', () => {
  // A development machine has neither npm's list for Bruno nor a system list:
  // only the image shows those two groups. The CI's smoke test runs on the
  // image it has just built, signed in as an administrator.
  const smoke = fs.readFileSync(path.join(__dirname, '../../../OSCAR_Deploy/kubernetes/ci/smoke.sh'), 'utf8');
  const step = smoke.slice(smoke.indexOf('step "Server Config says what runs, and lists what the image carries (#1757)"'), smoke.indexOf('step "company and Test Manager"'));

  test('the smoke test asks for the list, and every group must have been read', () => {
    expect(step).toContain('call GET /v1/admin/components "$admin_token"');
    expect(step).toContain('[.groups[] | select(.count > 0 and (has("unread") | not)) | .key] == ["server", "bruno", "runtime", "pages", "system"]');
    expect(step).toContain('select(.name == "@usebruno/cli")');
    expect(step).toContain('call GET /v1/admin/components/download "$admin_token"');
  });

  test('and that Server Config says the version /health says', () => {
    expect(step).toContain('running=$(jq -r .server_version "$work/out")');
    expect(step).toContain('.version == $v');
  });

  test('its group names are the server\'s', async () => {
    const res = await as(components, 'administrator', '/v1/admin/components');
    expect(step).toContain(JSON.stringify(res.body.groups.map((g) => g.key)).replaceAll(',', ', '));
  });
});

describe('GET /v1/admin/config says what answers', () => {
  let info;
  beforeAll(async () => {
    const res = await as(admin, 'administrator', '/v1/admin/config');
    expect(res.status).toBe(200);
    info = res.body.server_info;
  });

  test('the version is the server\'s own, as its package says it', () => {
    expect(info.version).toBe(own.version);
    expect(info.version).not.toBe('1.0.0');
  });

  test('the release, the collection and the pair\'s state', () => {
    expect(info.release === null || /^\d{4}\.\d+$/.test(info.release)).toBe(true);
    expect(info.collection_version === null || typeof info.collection_version === 'string').toBe(true);
    expect(['tested', 'untested_combination', 'matrix_missing']).toContain(info.compatibility_status);
  });

  test('what runs the tests and holds the data', () => {
    expect(info.node_version).toBe(process.version);
    expect(info.sqlite_version).toBe(process.versions.sqlite);
    expect(info.openssl_version).toBe(process.versions.openssl);
    expect(info.bruno_version === null || /^\d+\.\d+\.\d+/.test(info.bruno_version)).toBe(true);
    expect(info.database.migration).toBe(get('SELECT MAX(version) AS v FROM schema_version').v);
    expect(info.database.bytes).toBeGreaterThan(0);
  });

  test('the system it runs on, where it runs and how its runs start', () => {
    expect(Object.keys(info.system)).toEqual(['name', 'kernel', 'arch']);
    for (const key of ['name', 'kernel', 'arch']) expect(info.system[key]).toEqual(expect.any(String));
    expect(['docker', 'kubernetes']).toContain(info.deployment);
    expect([...MODES, 'unknown']).toContain(info.run_isolation);
    expect(info.image_digest === null || /^sha256:[0-9a-f]{64}$/.test(info.image_digest)).toBe(true);
  });

  test('what the page read before is still there', () => {
    for (const key of ['platform', 'collection_path', 'bru_cmd', 'uptime_seconds', 'alerting_mode', 'mail_source', 'run_detail']) expect(info).toHaveProperty(key);
  });
});
