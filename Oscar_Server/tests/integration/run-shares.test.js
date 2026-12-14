// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * run-shares.test.js — a distributor shares runs of a provider with the
 * company that operates it (#901).
 *
 * D (the distributor) owns provider P. O operates P and has its own company;
 * X is an unrelated company. The link P → O waits for O's Test Manager, a
 * share counts only while it is accepted, and the company shared with reads
 * the run, read only, with the distributor's people named "D…", never by
 * e-mail. Nothing it does reaches a write route.
 */

process.env.JWT_SECRET = 'test-jwt-secret-for-run-shares';

const fs      = require('node:fs');
const path    = require('node:path');
const express = require('express');
const jwt     = require('jsonwebtoken');
const request = require('supertest');
const { randomUUID: uuidv4 } = require('node:crypto');
const { run, get, colEncrypt } = require('../../src/db/db');
const { newLinkCode } = require('../../src/utils/linkCode');
const atRest = require('../../src/utils/at-rest');

const app = express();
app.use(express.json());
app.use('/v1/company/providers', require('../../src/api/routes/company-providers'));
app.use('/v1/company',           require('../../src/api/routes/company-run-shares'));
app.use('/v1/runs',              require('../../src/api/routes/runs'));
app.use((err, req, res, _next) => res.status(500).json({ status: 500, detail: err.message }));

const tag = uuidv4().slice(0, 8);
const ids = {};
for (const k of ['D', 'P', 'O', 'X', 'TMD', 'TD', 'TMO', 'TO', 'TMX', 'CERT', 'run1', 'run2', 'run3', 'run4']) ids[k] = uuidv4();
// The requests of run1, by the place each has in the run.
const seeded = {};
// The texts kept of a request, naming `one` and `other`: its bodies, headers
// and context, in the order of the columns.
const keptTexts = (one, other) => ({
  request_body: `{"purchaser":"${one}"}`,
  request_headers: `{"x-contact":"${other}"}`,
  response_body: `{"detail":"no booking of ${one} for ${other}"}`,
  response_headers: `{"location":"https://provider.example/osdm/bookings?contact=${one}"}`,
  context: `{"tester":"${other}"}`,
});
const ARTIFACTS_DIR = path.resolve(__dirname, '../../data/artifacts');

const users = {
  TMD:  { company: 'D', role: 'test_manager' },
  TD:   { company: 'D', role: 'company_user' },
  TMO:  { company: 'O', role: 'test_manager' },
  TO:   { company: 'O', role: 'company_user' },
  TMX:  { company: 'X', role: 'test_manager' },
  CERT: { company: 'X', role: 'certification_user' },
};
const emailOf = (who) => `${who.toLowerCase()}-${tag}@share.example`;
const distributorName = `UIC ${tag}`;

// A token stands for the stored user (sessionUser); `role` signs one as the role
// the user holds now, after a test changed it.
function token(who, role = users[who].role) {
  const u = users[who];
  return jwt.sign({ sub: ids[who], email: emailOf(who), companyId: ids[u.company], role },
    process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' });
}
const as = (who) => ({ Authorization: `Bearer ${token(who)}` });

beforeAll(() => {
  run('INSERT INTO companies (id, name, slug) VALUES (?, ?, ?)', [ids.D, distributorName, `d-${tag}`]);
  run('INSERT INTO companies (id, name, slug, parent_id) VALUES (?, ?, ?, ?)', [ids.P, `CHAPS provider ${tag}`, `p-${tag}`, ids.D]);
  run('INSERT INTO companies (id, name, slug) VALUES (?, ?, ?)', [ids.O, `CHAPS ${tag}`, `o-${tag}`]);
  run('INSERT INTO companies (id, name, slug) VALUES (?, ?, ?)', [ids.X, `Other ${tag}`, `x-${tag}`]);
  for (const [who, u] of Object.entries(users)) {
    run(`INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, 'x', ?)`,
      [ids[who], ids[u.company], emailOf(who), u.role]);
  }
  // run1, run2: the provider's; run3: the distributor's own; run4: still running.
  for (const [r, company, status] of [['run1', 'P', 'COMPLETED'], ['run2', 'P', 'FAILED'], ['run3', 'D', 'COMPLETED'], ['run4', 'P', 'RUNNING']]) {
    run(`INSERT INTO runs (id, company_id, user_id, status, batch_id, api_base_used) VALUES (?, ?, ?, ?, ?, ?)`,
      [ids[r], ids[company], ids.TD, status, `batch-${tag}`, 'https://provider.example/osdm']);
  }
  run(`UPDATE runs SET error_message = ? WHERE id = ?`, [`refused for ${emailOf('TD')}`, ids.run1]);
  run('INSERT INTO run_events (run_id, level, message) VALUES (?, ?, ?)',
    [ids.run1, 'info', colEncrypt(`[runner] Run started — company=p-${tag} user=${emailOf('TD')} auth_mode=oauth2`)]);
  run('INSERT INTO run_events (run_id, level, message) VALUES (?, ?, ?)',
    [ids.run1, 'info', colEncrypt(`scenario created by ${emailOf('TMD').toUpperCase()}`)]);
  // A request and a check of run1 whose texts name the distributor's people.
  const suite = run(`INSERT INTO run_suites (run_id, company_id, suite_name) VALUES (?, ?, '02-Common Requests')`, [ids.run1, ids.P]).lastInsertRowid;
  const requestId = run(`INSERT INTO run_requests (suite_id, run_id, company_id, request_name, http_url, request_body) VALUES (?, ?, ?, ?, ?, ?)`,
    [suite, ids.run1, ids.P, `05 for ${emailOf('TD')}`, `https://provider.example/osdm/bookings?contact=${emailOf('TD')}`,
      colEncrypt(`{"email":"${emailOf('TMD')}"}`)]).lastInsertRowid;
  run(`INSERT INTO run_assertions (request_id, suite_id, run_id, company_id, assertion_key, assertion_name, passed, error_msg, expected_value, actual_value)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
  [requestId, suite, ids.run1, ids.P, `02|05|purchaser of ${emailOf('TD')}`, `the purchaser is ${emailOf('TD')}`,
    `expected ${emailOf('TMD')} to equal x`, emailOf('TMD'), emailOf('TD').toUpperCase()]);
  // A request that follows the first: its name and address name two people,
  // and so does each text kept of it. Two requests follow it: one with no
  // address, one whose name and address name a person again.
  seeded.first = requestId;
  seeded.next = run(`INSERT INTO run_requests (suite_id, run_id, company_id, request_name, http_method, http_url, http_status, parent_request_id,
                       request_body, request_headers, response_body, response_headers, context)
                     VALUES (?, ?, ?, ?, 'GET', ?, 500, ?, ?, ?, ?, ?, ?)`,
  [suite, ids.run1, ids.P, `06 by ${emailOf('TMD').toUpperCase()}`,
    `https://provider.example/osdm/bookings/b1?for=${emailOf('TD')}&by=${emailOf('TMD')}`, requestId,
    ...Object.values(keptTexts(emailOf('TD'), emailOf('TMD').toUpperCase())).map((text) => colEncrypt(text))]).lastInsertRowid;
  seeded.last = run(`INSERT INTO run_requests (suite_id, run_id, company_id, request_name, http_method, http_status, parent_request_id)
                     VALUES (?, ?, ?, '07 GET Booking', 'GET', 200, ?)`, [suite, ids.run1, ids.P, seeded.next]).lastInsertRowid;
  seeded.also = run(`INSERT INTO run_requests (suite_id, run_id, company_id, request_name, http_method, http_url, http_status, parent_request_id)
                     VALUES (?, ?, ?, ?, 'POST', ?, 200, ?)`,
  [suite, ids.run1, ids.P, `08 for ${emailOf('TD')}`, `https://provider.example/osdm/bookings/b1/refund-offers?by=${emailOf('TMD').toUpperCase()}`,
    seeded.next]).lastInsertRowid;
  // Its two stored reports, encrypted as a run's are.
  const dir = path.join(ARTIFACTS_DIR, ids.run1);
  fs.mkdirSync(dir, { recursive: true });
  for (const [type, filename, content] of [
    ['html_report', 'report.html', `<p>run by ${emailOf('TD')}</p>`],
    ['json_results', 'results.json', `{"by":"${emailOf('TMD').toUpperCase()}"}`],
  ]) {
    const file = path.join(dir, filename);
    fs.writeFileSync(file, atRest.encryptBuffer(Buffer.from(content, 'utf8')));
    run('INSERT INTO run_artifacts (id, run_id, type, filename, path) VALUES (?,?,?,?,?)', [uuidv4(), ids.run1, type, filename, file]);
  }
});

afterAll(() => {
  fs.rmSync(path.join(ARTIFACTS_DIR, ids.run1), { recursive: true, force: true });
  run('DELETE FROM run_share WHERE company_id IN (?, ?)', [ids.O, ids.X]);
  run('DELETE FROM provider_operator WHERE provider_id = ?', [ids.P]);
  run('DELETE FROM runs WHERE id IN (?, ?, ?, ?)', [ids.run1, ids.run2, ids.run3, ids.run4]);
  run('DELETE FROM auth_events WHERE email LIKE ?', [`%-${tag}@share.example`]);
  run('DELETE FROM companies WHERE parent_id = ?', [ids.D]);
  run('DELETE FROM companies WHERE id IN (?, ?, ?)', [ids.D, ids.O, ids.X]);
  run('DELETE FROM users WHERE email LIKE ?', [`%-${tag}@share.example`]);
});

const share = (who, r) => request(app).post(`/v1/runs/${ids[r]}/share-with-operator`).set(as(who));
const unshare = (who, r) => request(app).delete(`/v1/runs/${ids[r]}/share-with-operator`).set(as(who));
const readRun = (who, r) => request(app).get(`/v1/runs/${ids[r]}`).set(as(who));
// #1491: a company is named by its link code. The route makes it at its
// first read (operator-link-code.test.js); here it is given directly.
function codeOf(company) {
  const stored = get('SELECT link_code FROM companies WHERE id = ?', [ids[company]])?.link_code;
  if (stored) return stored;
  const code = newLinkCode();
  run('UPDATE companies SET link_code = ? WHERE id = ?', [code, ids[company]]);
  return code;
}
const linkAs = (who, company) => request(app).put(`/v1/company/providers/${ids.P}/operator`).set(as(who)).send({ code: codeOf(company) });
const link = (company) => linkAs('TMD', company);
const decide = (who, verb) => request(app).post(`/v1/company/run-share-links/${ids.P}/${verb}`).set(as(who));

describe('the link, and its acceptance', () => {
  test('nothing can be shared before a link exists', async () => {
    const res = await share('TMD', 'run1');
    expect(res.status).toBe(409);
    expect(res.body.detail).toMatch(/linked to no company/);
  });

  test('only the distributor\'s Test Manager links, to another company of OSCAR', async () => {
    expect((await linkAs('TD', 'O')).status).toBe(403);
    // Its own company's code, then a code a provider was given by hand: neither is another company's.
    expect((await linkAs('TMD', 'D')).status).toBe(400);
    expect((await linkAs('TMD', 'P')).status).toBe(404);
    run('UPDATE companies SET link_code = NULL WHERE id = ?', [ids.P]);
    // Another company's Test Manager has no such provider.
    expect((await linkAs('TMO', 'O')).status).toBe(404);
    // No route lists the companies of OSCAR (#1491).
    expect((await request(app).get('/v1/company/providers/operator-companies').set(as('TMD'))).status).toBe(404);
  });

  test('a link waits for the other company, and nothing is shared meanwhile', async () => {
    const res = await link('O');
    expect(res.status).toBe(200);
    expect(res.body.provider.operator).toMatchObject({ company_id: ids.O, status: 'waiting' });
    expect((await share('TMD', 'run1')).body.detail).toMatch(/not accepted the link \(waiting\)/);
  });

  test('the other company\'s Test Manager sees the link and accepts it; its testers and others do not', async () => {
    const links = await request(app).get('/v1/company/run-share-links').set(as('TMO'));
    expect(links.status).toBe(200);
    expect(links.body.links).toEqual([expect.objectContaining({ provider_id: ids.P, distributor_name: distributorName, status: 'waiting' })]);
    expect((await request(app).get('/v1/company/run-share-links').set(as('TO'))).status).toBe(403);
    expect((await request(app).get('/v1/company/run-share-links').set(as('TMX'))).body.links).toEqual([]);
    expect((await decide('TMX', 'accept')).status).toBe(404);
    expect((await decide('TO', 'accept')).status).toBe(403);
    const accepted = await decide('TMO', 'accept');
    expect(accepted.status).toBe(200);
    expect(accepted.body.link.status).toBe('accepted');
  });
});

describe('sharing runs', () => {
  test('only terminal runs of the provider, by the distributor\'s Test Manager', async () => {
    expect((await share('TD', 'run1')).status).toBe(403);
    expect((await share('TMO', 'run1')).status).toBe(404);
    expect((await share('TMD', 'run3')).body.detail).toMatch(/Only runs of a provider/);
    expect((await share('TMD', 'run4')).status).toBe(409);
    expect((await share('TMD', 'run1')).status).toBe(200);
  });

  test('the company shared with reads the run, with the distributor named, never a person', async () => {
    const res = await readRun('TMO', 'run1');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: ids.run1, status: 'COMPLETED', submitted_by: distributorName,
      shared: { distributor: distributorName, provider: `CHAPS provider ${tag}` } });
    expect(res.body).not.toHaveProperty('user_id');
    expect(res.body).not.toHaveProperty('error_message');
    expect(JSON.stringify(res.body)).not.toContain('@share.example');

    const logs = await request(app).get(`/v1/runs/${ids.run1}/logs`).set(as('TMO'));
    expect(logs.status).toBe(200);
    const text = logs.body.events.map((e) => e.message).join('\n');
    expect(text).toContain(`user=${distributorName} auth_mode`);
    expect(text).toContain(`scenario created by ${distributorName}`);
    expect(text).not.toContain('@share.example');
    expect(text.toLowerCase()).not.toContain('@share.example');

    const list = await request(app).get('/v1/company/shared-runs').set(as('TMO'));
    expect(list.body.runs.map((r) => r.id)).toEqual([ids.run1]);
    expect(list.body.runs[0].submitted_by).toBe(distributorName);
  });

  // The checks, like the bodies: their names, messages and values, and the
  // request's address, name the distributor and never one of its people.
  test('its checks and requests name the distributor too', async () => {
    const res = await request(app).get(`/v1/runs/${ids.run1}/assertions`).set(as('TMO'));
    expect(res.status).toBe(200);
    const req = res.body.suites[0].requests[0];
    expect(req.request_name).toBe(`05 for ${distributorName}`);
    expect(req.http_url).toBe(`https://provider.example/osdm/bookings?contact=${distributorName}`);
    // The line holds no body: the request read by itself gives it, named alike.
    expect(req).not.toHaveProperty('request_body');
    const one = await request(app).get(`/v1/runs/${ids.run1}/requests/${req.id}`).set(as('TMO'));
    expect(one.status).toBe(200);
    expect(one.body.request.request_body).toBe(`{"email":"${distributorName}"}`);
    expect(req.assertions).toHaveLength(1);
    expect(req.assertions[0]).toMatchObject({
      assertion_key: `02|05|purchaser of ${distributorName}`, assertion_name: `the purchaser is ${distributorName}`,
      error_msg: `expected ${distributorName} to equal x`, expected_value: distributorName, actual_value: distributorName, passed: 0,
    });
    expect(JSON.stringify(res.body).toLowerCase()).not.toContain('@share.example');

    // The distributor reads its own run as it is.
    const own = await request(app).get(`/v1/runs/${ids.run1}/assertions`).set(as('TMD')).set('X-Provider-Id', ids.P);
    expect(own.status).toBe(200);
    expect(own.body.suites[0].requests[0].assertions[0].assertion_name).toBe(`the purchaser is ${emailOf('TD')}`);
    expect(own.body.suites[0].requests[0].http_url).toContain(emailOf('TD'));
  });

  // A request's line in the list, and a request read by itself with the one it
  // follows and those that follow it, are named as its line in the checks is.
  describe('the requests of the run', () => {
    const texts = ({ id, request_name, http_url }) => ({ id, request_name, http_url });
    const rest = ({ request_name: _name, http_url: _url, ...others }) => others;
    const bookings = 'https://provider.example/osdm/bookings';
    const named = () => [
      { id: seeded.first, request_name: `05 for ${distributorName}`, http_url: `${bookings}?contact=${distributorName}` },
      { id: seeded.next, request_name: `06 by ${distributorName}`, http_url: `${bookings}/b1?for=${distributorName}&by=${distributorName}` },
      { id: seeded.last, request_name: '07 GET Booking', http_url: null },
      { id: seeded.also, request_name: `08 for ${distributorName}`, http_url: `${bookings}/b1/refund-offers?by=${distributorName}` },
    ];
    const asStored = () => [
      { id: seeded.first, request_name: `05 for ${emailOf('TD')}`, http_url: `${bookings}?contact=${emailOf('TD')}` },
      { id: seeded.next, request_name: `06 by ${emailOf('TMD').toUpperCase()}`, http_url: `${bookings}/b1?for=${emailOf('TD')}&by=${emailOf('TMD')}` },
      { id: seeded.last, request_name: '07 GET Booking', http_url: null },
      { id: seeded.also, request_name: `08 for ${emailOf('TD')}`, http_url: `${bookings}/b1/refund-offers?by=${emailOf('TMD').toUpperCase()}` },
    ];
    const list = (who, query = '') => {
      const asked = request(app).get(`/v1/runs/${ids.run1}/requests${query}`).set(as(who));
      return who === 'TMD' ? asked.set('X-Provider-Id', ids.P) : asked;
    };
    const one = (who, id) => {
      const asked = request(app).get(`/v1/runs/${ids.run1}/requests/${id}`).set(as(who));
      return who === 'TMD' ? asked.set('X-Provider-Id', ids.P) : asked;
    };

    test('the list names the distributor, whatever is asked of it, and nothing else of a line differs', async () => {
      const shared = await list('TMO');
      expect(shared.status).toBe(200);
      expect(shared.body.requests.map(texts)).toEqual(named());
      expect(JSON.stringify(shared.body).toLowerCase()).not.toContain('@share.example');
      // Each filter gives its lines named alike: the first request has no
      // status, the second answered 500, the two others 200.
      expect((await list('TMO', '?status_filter=failed')).body.requests.map(texts)).toEqual(named().slice(0, 2));
      expect((await list('TMO', '?status_filter=non2xx')).body.requests.map(texts)).toEqual(named().slice(0, 2));
      expect((await list('TMO', '?scenario=none')).body.requests).toEqual([]);

      // The distributor reads its own run as it is stored, and the two reads
      // differ by those two texts only.
      const own = await list('TMD');
      expect(own.status).toBe(200);
      expect(own.body.requests.map(texts)).toEqual(asStored());
      expect(shared.body.requests.map(rest)).toEqual(own.body.requests.map(rest));
      expect({ ...shared.body, requests: null }).toEqual({ ...own.body, requests: null });
      // A line is what the API describes, for both: no member less.
      for (const line of [...shared.body.requests, ...own.body.requests]) {
        expect(Object.keys(line)).toEqual(['id', 'suite_id', 'scenario_name', 'suite_name', 'request_name', 'http_method', 'http_url',
          'http_status', 'duration_ms', 'parent_request_id', 'passed', 'failed', 'has_request_body', 'has_response_body']);
      }
      expect(shared.body.requests.map((r) => [r.parent_request_id, r.http_status, r.has_request_body, r.has_response_body])).toEqual([
        [null, null, 1, 0], [seeded.first, 500, 1, 1], [seeded.next, 200, 0, 0], [seeded.next, 200, 0, 0],
      ]);
    });

    test('a request, the one it follows and those that follow it name the distributor', async () => {
      const [first, next, last, also] = named();
      const middle = await one('TMO', seeded.next);
      expect(middle.status).toBe(200);
      expect(texts(middle.body.request)).toEqual(next);
      expect(texts(middle.body.parent)).toEqual(first);
      expect(middle.body.children.map(texts)).toEqual([last, also]);
      // Each text kept of it, as its name and address.
      expect(middle.body.request).toMatchObject(keptTexts(distributorName, distributorName));
      expect(JSON.stringify(middle.body).toLowerCase()).not.toContain('@share.example');

      // The first follows none and is followed by the second; the last has
      // no address and is followed by none.
      const start = await one('TMO', seeded.first);
      expect(texts(start.body.request)).toEqual(first);
      expect(start.body.request.request_body).toBe(`{"email":"${distributorName}"}`);
      expect(start.body.parent).toBeNull();
      expect(start.body.children.map(texts)).toEqual([next]);
      expect(JSON.stringify(start.body).toLowerCase()).not.toContain('@share.example');
      for (const [id, line] of [[seeded.last, last], [seeded.also, also]]) {
        const end = await one('TMO', id);
        expect(texts(end.body.request)).toEqual(line);
        expect(texts(end.body.parent)).toEqual(next);
        expect(end.body.children).toEqual([]);
        expect(JSON.stringify(end.body).toLowerCase()).not.toContain('@share.example');
      }
    });

    test('the distributor reads each of them as it is stored, and the two reads differ by the texts of the run only', async () => {
      const [first, next, last, also] = asStored();
      const own = await one('TMD', seeded.next);
      expect(own.status).toBe(200);
      expect(texts(own.body.request)).toEqual(next);
      expect(texts(own.body.parent)).toEqual(first);
      expect(own.body.children.map(texts)).toEqual([last, also]);
      expect(own.body.request).toMatchObject(keptTexts(emailOf('TD'), emailOf('TMD').toUpperCase()));
      const start = await one('TMD', seeded.first);
      expect(start.body.parent).toBeNull();
      expect(start.body.request.request_body).toBe(`{"email":"${emailOf('TMD')}"}`);

      // Without its name, its address and the texts kept of it, a request is
      // the same for both.
      const shared = await one('TMO', seeded.next);
      const kept = Object.keys(keptTexts());
      const bare = (row) => Object.fromEntries(Object.entries(rest(row)).filter(([key]) => !kept.includes(key)));
      expect(bare(shared.body.request)).toEqual(bare(own.body.request));
      expect(bare(own.body.request)).toMatchObject({ id: seeded.next, run_id: ids.run1, http_method: 'GET', http_status: 500, parent_request_id: seeded.first });
      expect(rest(shared.body.parent)).toEqual(rest(own.body.parent));
      expect(shared.body.children.map(rest)).toEqual(own.body.children.map(rest));
      expect(Object.keys(shared.body)).toEqual(Object.keys(own.body));
      expect(Object.keys(shared.body.request)).toEqual(Object.keys(own.body.request));
    });

    test('a request of another run, or one that does not exist, is 404 for both', async () => {
      for (const who of ['TMO', 'TMD']) {
        expect((await one(who, 999999999)).status).toBe(404);
      }
    });
  });

  // The reads a shared run has, as the routes are written, and what is asked
  // of each here. A read added to the routes is added to both, or this fails.
  const READS = {
    '/:id': [''],
    '/:id/logs': ['/logs', `/logs?search=${encodeURIComponent('share.example')}`, '/logs?category=system'],
    '/:id/assertions': ['/assertions', '/assertions?status=failed', '/assertions?suite=02-Common%20Requests'],
    '/:id/requests': ['/requests', '/requests?status_filter=failed', '/requests?status_filter=non2xx'],
    '/:id/requests/:reqId': () => [seeded.first, seeded.next, seeded.last, seeded.also].map((id) => `/requests/${id}`),
    '/:id/artifacts': ['/artifacts'],
    '/:id/artifacts/:aid': (files) => files.map((f) => `/artifacts/${f.id}`),
  };

  test('these are the reads a shared run has', () => {
    const source = fs.readFileSync(path.join(__dirname, '../../src/api/routes/runs.js'), 'utf8');
    // A call of the read rule, not the line that defines it.
    const reached = source.split(/\nrouter\./).slice(1).filter((route) => /(?<!function )readableRun\(req\)/.test(route));
    expect(reached).toHaveLength(Object.keys(READS).length);
    expect(reached.map((route) => /^(\w+)\('([^']+)'/.exec(route).slice(1, 3).join(' ')))
      .toEqual(Object.keys(READS).map((route) => `get ${route}`));
  });

  test('none of them answers an address of the distributor\'s people, and each answers them to the distributor', async () => {
    const read = (who, what) => {
      const asked = request(app).get(`/v1/runs/${ids.run1}${what}`).set(as(who));
      return who === 'TMD' ? asked.set('X-Provider-Id', ids.P) : asked;
    };
    const held = (res) => `${res.text ?? ''}${JSON.stringify(res.body ?? '')}`.toLowerCase().includes('@share.example');
    const files = (await read('TMO', '/artifacts')).body.artifacts;
    expect(files.map((f) => f.type).sort()).toEqual(['html_report', 'json_results']);

    const answers = [];
    for (const [route, asked] of Object.entries(READS)) {
      for (const what of typeof asked === 'function' ? asked(files) : asked) {
        const shared = await read('TMO', what);
        const own = await read('TMD', what);
        answers.push({ route, what, shared: shared.status, own: own.status, sharedHolds: held(shared), ownHolds: held(own) });
      }
    }
    // Every read answers both; none holds an address for the company shared with.
    expect(answers.filter((a) => a.shared !== 200 || a.own !== 200 || a.sharedHolds)).toEqual([]);
    // The addresses are in what the run stored: the distributor reads them in
    // each kind of read but the list of reports, which holds file names only.
    const holding = new Set(answers.filter((a) => a.ownHolds).map((a) => a.route));
    expect([...holding]).toEqual(Object.keys(READS).filter((route) => route !== '/:id/artifacts'));

    // The reports themselves, word for word.
    const text = async (who, type) => (await read(who, `/artifacts/${files.find((f) => f.type === type).id}`)).text;
    expect(await text('TMO', 'html_report')).toBe(`<p>run by ${distributorName}</p>`);
    expect(await text('TMO', 'json_results')).toBe(`{"by":"${distributorName}"}`);
    expect(await text('TMD', 'html_report')).toBe(`<p>run by ${emailOf('TD')}</p>`);
  });

  // #1614: a report's file is a text of any size.
  test('a report\'s file of any size is rewritten for the company shared with an address at a turn of the thread: the same text', async () => {
    const view = require('../../src/utils/sharedRunView');
    const row = `{"by":"${emailOf('TMD').toUpperCase()}","for":"${emailOf('TD')}","detail":"${'x'.repeat(200)}"},`;
    // Long enough to be a long text still once the name is written in.
    const content = `[${row.repeat(Math.ceil((2 * view.TURN_CHARS) / row.length))}{}]`;
    const file = path.join(ARTIFACTS_DIR, ids.run1, 'large.json');
    fs.writeFileSync(file, atRest.encryptBuffer(Buffer.from(content, 'utf8')));
    const id = uuidv4();
    run('INSERT INTO run_artifacts (id, run_id, type, filename, path) VALUES (?,?,?,?,?)', [id, ids.run1, 'json_results', 'large.json', file]);
    const inTurns = jest.spyOn(view, 'replaceEmailsInTurns');
    const atOnce = jest.spyOn(view, 'replaceEmails');
    const turn = jest.spyOn(global, 'setImmediate');
    const asText = (asked) => asked.buffer().parse((res, cb) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks).toString('utf8')));
    });
    try {
      const shared = await asText(request(app).get(`/v1/runs/${ids.run1}/artifacts/${id}`).set(as('TMO')));
      expect(shared.status).toBe(200);
      expect(shared.body).toBe(content.replaceAll(emailOf('TMD').toUpperCase(), distributorName).replaceAll(emailOf('TD'), distributorName));
      expect(Number(shared.headers['content-length'])).toBe(Buffer.byteLength(shared.body));
      expect(inTurns).toHaveBeenCalledTimes(1);
      expect(atOnce).not.toHaveBeenCalled();
      // A turn for each of the distributor's two people.
      expect(turn.mock.calls.length).toBeGreaterThanOrEqual(2);
      // The distributor reads its file as it is: nothing is rewritten.
      const own = await asText(request(app).get(`/v1/runs/${ids.run1}/artifacts/${id}`).set(as('TMD')).set('X-Provider-Id', ids.P));
      expect(own.body).toBe(content);
      expect(inTurns).toHaveBeenCalledTimes(1);
    } finally {
      inTurns.mockRestore();
      atOnce.mockRestore();
      turn.mockRestore();
      run('DELETE FROM run_artifacts WHERE id = ?', [id]);
      fs.rmSync(file, { force: true });
    }
  });

  // #1616: an address is replaced where it is in the text, whatever the letters before it.
  test('a report\'s file is rewritten for the company shared with whatever its letters: each address where it is', async () => {
    const letter = String.fromCodePoint(0x130);   // two characters in lower case
    const report = (by, to) => `{"from":"${letter}stanbul","by":"${by}","via":"${letter.repeat(40)} ${letter}zmit","for":"${to}","to":"${letter}","end":true}`;
    const content = report(emailOf('TMD').toUpperCase(), emailOf('TD'));
    const file = path.join(ARTIFACTS_DIR, ids.run1, 'letters.json');
    fs.writeFileSync(file, atRest.encryptBuffer(Buffer.from(content, 'utf8')));
    const id = uuidv4();
    run('INSERT INTO run_artifacts (id, run_id, type, filename, path) VALUES (?,?,?,?,?)', [id, ids.run1, 'json_results', 'letters.json', file]);
    try {
      const shared = await request(app).get(`/v1/runs/${ids.run1}/artifacts/${id}`).set(as('TMO'));
      expect(shared.status).toBe(200);
      expect(shared.text).toBe(report(distributorName, distributorName));
      const own = await request(app).get(`/v1/runs/${ids.run1}/artifacts/${id}`).set(as('TMD')).set('X-Provider-Id', ids.P);
      expect(own.text).toBe(content);
    } finally {
      run('DELETE FROM run_artifacts WHERE id = ?', [id]);
      fs.rmSync(file, { force: true });
    }
  });

  test('the distributor still sees its own run as it is', async () => {
    const res = await readRun('TMD', 'run1');
    expect(res.status).toBe(200);
    expect(res.body.user_id).toBe(ids.TD);
    const logs = await request(app).get(`/v1/runs/${ids.run1}/logs`).set(as('TMD'));
    expect(logs.body.events.map((e) => e.message).join('\n')).toContain(emailOf('TD'));
  });

  test('nobody else reads it: the other company\'s testers, an unrelated Test Manager, a certifier', async () => {
    for (const who of ['TO', 'TMX', 'CERT']) {
      expect((await readRun(who, 'run1')).status).toBe(404);
      expect((await request(app).get(`/v1/runs/${ids.run1}/logs`).set(as(who))).status).toBe(404);
    }
    expect((await readRun('TMO', 'run2')).status).toBe(404);
    expect((await request(app).get('/v1/company/shared-runs').set(as('TMX'))).body.runs).toEqual([]);
  });

  test('read only: every write route answers 404 to the company shared with', async () => {
    expect((await request(app).delete(`/v1/runs/${ids.run1}`).set(as('TMO'))).status).toBe(404);
    expect((await request(app).delete(`/v1/runs/${ids.run1}/cancel`).set(as('TMO'))).status).toBe(404);
    expect((await request(app).post(`/v1/runs/${ids.run1}/share`).set(as('TMO'))).status).toBe(404);
    expect((await unshare('TMO', 'run1')).status).toBe(404);
    expect((await request(app).post('/v1/runs/bulk-delete').set(as('TMO')).send({ run_ids: [ids.run1] })).body).not.toMatchObject({ deleted: 1 });
    expect(get('SELECT status FROM runs WHERE id = ?', [ids.run1]).status).toBe('COMPLETED');
    expect(get('SELECT shared_with_certifier_at FROM runs WHERE id = ?', [ids.run1]).shared_with_certifier_at).toBeNull();
  });
});

describe('what stops a share', () => {
  test('revoking it, then sharing again', async () => {
    expect((await unshare('TMD', 'run1')).status).toBe(200);
    expect((await readRun('TMO', 'run1')).status).toBe(404);
    expect((await share('TMD', 'run1')).status).toBe(200);
    expect((await readRun('TMO', 'run1')).status).toBe(200);
  });

  test('the other company refusing the link', async () => {
    expect((await decide('TMO', 'refuse')).body.link.status).toBe('refused');
    expect((await readRun('TMO', 'run1')).status).toBe(404);
    expect((await request(app).get('/v1/company/shared-runs').set(as('TMO'))).body.runs).toEqual([]);
    expect((await decide('TMO', 'accept')).body.link.status).toBe('accepted');
    expect((await readRun('TMO', 'run1')).status).toBe(200);
  });

  test('the sharer no longer a Test Manager of the distributor', async () => {
    run(`UPDATE users SET role = 'company_user' WHERE id = ?`, [ids.TMD]);
    expect((await readRun('TMO', 'run1')).status).toBe(404);
    run(`UPDATE users SET role = 'test_manager' WHERE id = ?`, [ids.TMD]);
    expect((await readRun('TMO', 'run1')).status).toBe(200);
  });

  test('the reader no longer a Test Manager of the company: the old token is refused (401), a new one reads nothing (404)', async () => {
    run(`UPDATE users SET role = 'company_user' WHERE id = ?`, [ids.TMO]);
    try {
      expect((await readRun('TMO', 'run1')).status).toBe(401);
      const asTester = { Authorization: `Bearer ${token('TMO', 'company_user')}` };
      expect((await request(app).get(`/v1/runs/${ids.run1}`).set(asTester)).status).toBe(404);
    } finally {
      run(`UPDATE users SET role = 'test_manager' WHERE id = ?`, [ids.TMO]);
    }
  });

  test('the link moved to another company: neither reads the old shares', async () => {
    expect((await link('X')).body.provider.operator.status).toBe('waiting');
    expect((await readRun('TMO', 'run1')).status).toBe(404);
    expect((await readRun('TMX', 'run1')).status).toBe(404);
  });

  test('the link removed', async () => {
    await link('O');
    await decide('TMO', 'accept');
    expect((await readRun('TMO', 'run1')).status).toBe(200);
    expect((await request(app).delete(`/v1/company/providers/${ids.P}/operator`).set(as('TMD'))).status).toBe(200);
    expect((await readRun('TMO', 'run1')).status).toBe(404);
  });
});

describe('the audit log', () => {
  test('names each link, decision and share', () => {
    const events = require('../../src/db/db').all('SELECT event_type FROM auth_events WHERE email LIKE ?', [`%-${tag}@share.example`])
      .map((e) => e.event_type.split(':')[0]);
    for (const kind of ['provider_operator_linked', 'run_share_link_accepted', 'run_share_link_refused',
      'run_shared_with_operator', 'run_unshared_with_operator', 'provider_operator_unlinked']) {
      expect(events).toContain(kind);
    }
  });
});

describe('a whole batch', () => {
  test('shares every terminal run of the provider, says why for the others, and revokes them all', async () => {
    await link('O');
    await decide('TMO', 'accept');
    const res = await request(app).post(`/v1/runs/batch/batch-${tag}/share-with-operator`).set(as('TMD'));
    expect(res.status).toBe(200);
    expect(res.body.shared).toBe(2);
    const byId = Object.fromEntries(res.body.runs.map((r) => [r.id, r]));
    expect(byId[ids.run3].reason).toMatch(/Only runs of a provider/);
    expect(byId[ids.run4].reason).toMatch(/RUNNING/);
    expect((await readRun('TMO', 'run2')).status).toBe(200);
    expect((await request(app).post(`/v1/runs/batch/batch-${tag}/share-with-operator`).set(as('TMO'))).status).toBe(404);
    expect((await request(app).delete(`/v1/runs/batch/batch-${tag}/share-with-operator`).set(as('TMD'))).status).toBe(200);
    expect((await readRun('TMO', 'run1')).status).toBe(404);
    expect((await readRun('TMO', 'run2')).status).toBe(404);
  });

  // #221 review, P7: the runs of a call are written in one transaction. Whichever
  // of the two finished runs is refused, the other is not shared: one of them is
  // written first, so without the transaction one of the two cases would leave a share.
  describe('is shared whole, or not at all', () => {
    const batch = (verb) => request(app)[verb](`/v1/runs/batch/batch-${tag}/share-with-operator`).set(as('TMD'));
    const refuse = (r) => {
      for (const when of ['INSERT', 'UPDATE']) {
        run(`CREATE TRIGGER refuse_${when.toLowerCase()}_${tag} BEFORE ${when} ON run_share
              WHEN NEW.run_id = '${ids[r]}' BEGIN SELECT RAISE(ABORT, 'refused by the test'); END`);
      }
    };
    const allow = () => { for (const when of ['insert', 'update']) run(`DROP TRIGGER IF EXISTS refuse_${when}_${tag}`); };
    afterEach(allow);

    test.each([['run1', 'run2'], ['run2', 'run1']])('a share refused at %s does not share %s', async (refused, other) => {
      refuse(refused);
      expect((await batch('post')).status).toBe(500);
      expect((await readRun('TMO', other)).status).toBe(404);
      expect((await readRun('TMO', refused)).status).toBe(404);
    });

    test.each([['run1', 'run2'], ['run2', 'run1']])('a revocation refused at %s leaves %s shared', async (refused, other) => {
      expect((await batch('post')).body.shared).toBe(2);
      refuse(refused);
      expect((await batch('delete')).status).toBe(500);
      expect((await readRun('TMO', other)).status).toBe(200);
      expect((await readRun('TMO', refused)).status).toBe(200);
      allow();
      expect((await batch('delete')).status).toBe(200);
      expect((await readRun('TMO', other)).status).toBe(404);
    });
  });
});
