// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * company-datafile-size.test.js — #1717, through the real routes: a data file
 * is stored only within its bounds of nesting and of stored size
 * (utils/datafileSize.js, whose own tests are tests/unit/datafile-size.test.js),
 * and a known deviation's text reaches a run with no "{{" in it.
 *
 * The company, its two testers and its Test Manager are those of
 * company-datafile-templates.test.js; the run's copy is read as
 * run-datafile-copy.test.js reads it.
 */

process.env.JWT_SECRET = 'test-jwt-secret-for-datafile-size';

// The saves go through the company router alone, as in the tests named above;
// a run's copy is served by the server itself, so the server is loaded whole.
jest.mock('../../src/worker/access-token');
process.env.PORT = '0';

const request = require('supertest');
const { randomUUID } = require('node:crypto');

const { templatesCompany, OPEN, CLOSE } = require('../helpers/datafile-templates-company');
const { ANA, TM, scenario, storedFile, seed, onDisk, hash, byCode, getAs, putAs, uploadAs, expectRefused } = templatesCompany();

const jwt = require('jsonwebtoken');
const { loadServer, closeLoadedServers } = require('../helpers/loaded-server');
const app = loadServer();
const { get, run } = require('../../src/db/db');
const runSecrets = require('../../src/utils/runSecrets');
const { MAX_LEVELS } = require('../../src/utils/datafileSize');
const { buildProjection, reprojectDatafile } = require('../../src/utils/knownDeviationProjection');

const nested = (levels, inner) => { let v = inner; for (let i = 0; i < levels; i++) v = [v]; return v; };
const tooDeep = () => nested(MAX_LEVELS + 1, [1]);
// 600 KB as it is sent; more than 20 MB once each number has its line.
const tooWide = () => nested(16, new Array(300000).fill(1));

const company = () => get(`SELECT id, slug FROM companies WHERE name = 'Templates Co'`);

afterAll(closeLoadedServers);

// A save as the server itself takes it: the helper's app reads a body of 100 KB
// at most, the server's own parser for this route 5 MB.
function putOnServer(user, body) {
  const token = jwt.sign({ sub: user.id, email: user.email, companyId: company().id, role: user.role }, process.env.JWT_SECRET,
    { algorithm: 'HS256', expiresIn: '1h' });
  return request(app).put('/v1/company/datafile/json').set('Authorization', `Bearer ${token}`).send(body);
}

async function runCopy() {
  const { id, slug } = company();
  const runId = randomUUID();
  const secret = runSecrets.issue(runId, id);
  try {
    return await request(app).get(`/data/${slug}-datafile.json`).set('X-OSCAR-Run-Id', runId).set('X-OSCAR-Run-Secret', secret);
  } finally {
    runSecrets.revoke(runId);
  }
}

describe('PUT /v1/company/datafile/json', () => {
  test('a tester\'s scenario nested past the bound is refused, and nothing is stored', async () => {
    const before = onDisk();
    const hashBefore = hash();
    const view = (await getAs(ANA)).body;
    byCode(view, 'ANA_1').extra = tooDeep();

    const res = await putAs(ANA, view);
    expectRefused(res, `nested more than ${MAX_LEVELS} levels`);
    expect(res.body.detail).toContain('Nothing was changed');
    expect(onDisk()).toBe(before);
    expect(hash()).toBe(hashBefore);
  });

  test('so is a small body that would be stored as more than the size allowed', async () => {
    const before = onDisk();
    const view = (await getAs(ANA)).body;
    view.scenarios.push({ ...scenario('ANA_WIDE', ANA, 30), extra: tooWide() });
    expect(JSON.stringify(view).length).toBeLessThan(1024 * 1024);

    expectRefused(await putOnServer(ANA, view), 'larger than 20 MB');
    expect(onDisk()).toBe(before);
  });

  test('so is the Test Manager\'s save of the whole file', async () => {
    const before = onDisk();
    const file = (await getAs(TM)).body;
    file.extra = tooDeep();
    expectRefused(await putAs(TM, file), 'nested more than');
    expect(onDisk()).toBe(before);
  });

  test('a save at the last level allowed is stored', async () => {
    const view = (await getAs(ANA)).body;
    // The scenario is at level 2 of the file: this puts a list at the last level.
    byCode(view, 'ANA_1').extra = nested(MAX_LEVELS - 3, [1]);
    const res = await putAs(ANA, view);
    expect(res.status).toBe(200);
    expect(byCode(JSON.parse(onDisk()), 'ANA_1').extra).toEqual(nested(MAX_LEVELS - 3, [1]));
  });
});

describe('POST /v1/company/datafile', () => {
  test('an upload past a bound is refused, and the stored file stays', async () => {
    const before = onDisk();
    expectRefused(await uploadAs(TM, { ...storedFile(), extra: tooDeep() }), 'nested more than');
    expectRefused(await uploadAs(TM, { ...storedFile(), extra: tooWide() }), 'larger than 20 MB');
    expect(onDisk()).toBe(before);
    expect((await uploadAs(TM, storedFile())).status).toBe(200);
  });
});

describe('a known deviation\'s text', () => {
  const findingIds = [];
  const finding = (title, step) => {
    const id = randomUUID();
    findingIds.push(id);
    run(`INSERT INTO finding (id, company_id, title, step, expected_status, baseline_in_run, category)
         VALUES (?, ?, ?, ?, 501, 1, 'provider_deviation')`, [id, company().id, title, step]);
  };
  afterEach(() => { for (const id of findingIds.splice(0)) run('DELETE FROM finding WHERE id = ?', [id]); });

  test('is projected with its braces broken up, the rest as typed', () => {
    finding(`Not implemented ${OPEN}access_token${CLOSE} (see RFC)`, `GET ${OPEN}x${CLOSE} Passenger`);
    finding('An ordinary title {one} brace', 'GET Passenger');
    const projection = buildProjection(company().id);
    expect(JSON.stringify(projection)).not.toContain(OPEN);
    expect(projection).toEqual(expect.arrayContaining([
      { step: 'GET { {x} } Passenger', expectedStatus: 501, note: 'Not implemented { {access_token} } (see RFC)', active: true },
      { step: 'GET Passenger', expectedStatus: 501, note: 'An ordinary title {one} brace', active: true },
    ]));
  });

  test('is stored plain by a save and by the rewrite after a finding changes', async () => {
    finding(`Title ${OPEN}process.env.X${CLOSE}`, 'GET Passenger');
    expect((await putAs(TM, (await getAs(TM)).body)).status).toBe(200);
    expect(onDisk()).not.toContain(OPEN);
    expect(JSON.parse(onDisk()).knownDeviations[0].note).toBe('Title { {process.env.X} }');

    finding(`Second ${OPEN}y${CLOSE}`, 'GET Refund Offer');
    expect(await reprojectDatafile(company().id)).toBe(true);
    expect(onDisk()).not.toContain(OPEN);
    expect(JSON.parse(onDisk()).knownDeviations).toHaveLength(2);
  });

  test('the rewrite after a finding leaves a stored file past its bounds as it is', async () => {
    // Stored before the bounds were held: no writer stores one now.
    seed({ ...storedFile(), extra: tooDeep() });
    const before = onDisk();
    finding('Any title', 'GET Passenger');
    expect(await reprojectDatafile(company().id)).toBe(false);
    expect(onDisk()).toBe(before);
  });

  test('reaches a run plain, whatever the stored file holds, and the stored file is not changed', async () => {
    // As an upload stores it: the file's own list, kept as it is.
    const dirty = { ...storedFile(), knownDeviations: [
      { step: 'GET Passenger', expectedStatus: 501, note: `left by hand ${OPEN}access_token${CLOSE}`, active: true },
    ] };
    seed(dirty);
    const before = onDisk();
    expect(before).toContain(OPEN);

    const res = await runCopy();
    expect(res.status).toBe(200);
    const served = JSON.parse(res.text);
    expect(res.text).not.toContain(OPEN);
    expect(served.knownDeviations).toEqual([{ step: 'GET Passenger', expectedStatus: 501, note: 'left by hand { {access_token} }', active: true }]);
    expect(served.scenarios.map((s) => s.code)).toEqual(dirty.scenarios.map((s) => s.code));
    expect(onDisk()).toBe(before);
  });

  test('changes nothing of the rule for the rest of the file: a template in a scenario still stops the run\'s copy', async () => {
    const file = storedFile();
    file.scenarios[0].label = `Paris ${OPEN}access_token${CLOSE}`;
    file.knownDeviations = [{ step: 'GET Passenger', expectedStatus: 501, note: `${OPEN}a${CLOSE}`, active: true }];
    seed(file);
    expect((await runCopy()).status).toBe(409);
  });

  test('a stored file with no template at all is served as it was before', async () => {
    seed({ ...storedFile(), knownDeviations: [{ step: 'GET Passenger', expectedStatus: 501, note: 'closing }} only', active: true }] });
    const served = JSON.parse((await runCopy()).text);
    expect(served.knownDeviations).toEqual([{ step: 'GET Passenger', expectedStatus: 501, note: 'closing }} only', active: true }]);
  });
});
