// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * company-datafile-read-once.test.js — GET /v1/company/datafile parses the
 * stored file once (#1726), and answers what it answered: the same body, and
 * the version datafileVersion() gives of the stored file as the person sees
 * it, taken before the framework's annotations.
 */

process.env.JWT_SECRET = 'test-jwt-secret-for-read-once';

const fs      = require('node:fs');
const path    = require('node:path');
const crypto  = require('node:crypto');
const jwt     = require('jsonwebtoken');
const request = require('supertest');
const { buildAppWithRoute } = require('../helpers/test-app');
const { run, colEncrypt } = require('../../src/db/db');
const { encryptToFile } = require('../../src/utils/at-rest');
const { datafileVersion, etag } = require('../../src/utils/datafileVersion');
const { viewForTester } = require('../../src/utils/datafileOwnership');
const { annotateDatafile } = require('../../src/utils/frameworkGating');
const { setRunSelection } = require('../../src/utils/runSelections');

const companyApp = buildAppWithRoute('/v1/company', '../../src/api/routes/company');

const companyId = crypto.randomUUID();
const slug      = `read-once-${companyId.slice(0, 8)}`;
const LIVE_PATH = path.resolve(__dirname, '../../data/datafiles', `${slug}-datafile.json`);

const ANA = { id: crypto.randomUUID(), email: `ana-${companyId.slice(0, 6)}@once.test`, role: 'company_user' };
const BEN = { id: crypto.randomUUID(), email: `ben-${companyId.slice(0, 6)}@once.test`, role: 'company_user' };
const TM  = { id: crypto.randomUUID(), email: `tm-${companyId.slice(0, 6)}@once.test`,  role: 'test_manager' };

const token = u => jwt.sign({ sub: u.id, email: u.email, companyId, role: u.role }, process.env.JWT_SECRET,
  { algorithm: 'HS256', expiresIn: '1h' });
const getAs = u => request(companyApp).get('/v1/company/datafile').set('Authorization', `Bearer ${token(u)}`);
// The answer's body as the text it is.
const asText = (res, done) => { let text = ''; res.setEncoding('utf8'); res.on('data', (c) => { text += c; }); res.on('end', () => done(null, text)); };

// A framework that declares no partial refund: the two refund scenarios are annotated.
const FRAMEWORK = { salesFlows: ['SALE', 'REFUND_FULL'] };
function storedFile() {
  return {
    scenariosToRun: ['SHARED_REFUND', 'ANA_REFUND', 'BEN_SALE'],
    scenarios: [
      { code: 'SHARED_REFUND', shared: true, created_by: TM.email, scenarioType: 'REFUND', partialRefundByLeg: 'on', tripRequirementId: 1 },
      { code: 'ANA_REFUND', created_by: ANA.email, scenarioType: 'REFUND', partialRefundByPax: 'on', tripRequirementId: 2 },
      { code: 'BEN_SALE', created_by: BEN.email, scenarioType: 'SALE', tripRequirementId: 3 },
    ],
    tripRequirements: [{ id: 1, t: 's' }, { id: 2, t: 'a' }, { id: 3, t: 'b' }],
    knownDeviations: [{ step: '02', note: 'kept out of the version' }],
  };
}
let storedText = '';
function seedText(text) {
  storedText = text;
  encryptToFile(text, LIVE_PATH);
  run('UPDATE companies SET datafile_path = ? WHERE id = ?', [LIVE_PATH, companyId]);
}
const seed = (df) => seedText(JSON.stringify(df, null, 4));
function setFramework(framework) {
  run('DELETE FROM test_frameworks WHERE company_id = ?', [companyId]);
  if (framework !== null) {
    run('INSERT INTO test_frameworks (id, company_id, config) VALUES (?, ?, ?)',
      [crypto.randomUUID(), companyId, typeof framework === 'string' ? framework : colEncrypt(JSON.stringify(framework))]);
  }
}
// What the route answered before: the view made from one parse, annotated, and the version from another.
function expected(user, selection, framework) {
  const viewer = user.role === 'company_user' ? { role: user.role, email: user.email, selection } : { role: user.role };
  const parsed = JSON.parse(storedText);
  const view = user.role === 'company_user' ? viewForTester(parsed, user.email, selection) : parsed;
  let body = user.role === 'company_user' ? JSON.stringify(view) : storedText;
  if (framework) {
    annotateDatafile(view, framework);
    body = JSON.stringify(view);
  }
  return { body, etag: etag(datafileVersion(Buffer.from(storedText), viewer)) };
}

beforeAll(() => {
  fs.mkdirSync(path.dirname(LIVE_PATH), { recursive: true });
  run(`INSERT INTO companies (id, name, slug, api_base) VALUES (?, 'Read Once Co', ?, 'https://once.example')`, [companyId, slug]);
  for (const u of [ANA, BEN, TM]) {
    run(`INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, 'x', ?)`, [u.id, companyId, u.email, u.role]);
  }
});

beforeEach(() => {
  seed(storedFile());
  setFramework(null);
  run('DELETE FROM run_selections WHERE company_id = ?', [companyId]);
});

afterAll(() => {
  for (const f of fs.readdirSync(path.dirname(LIVE_PATH)).filter(n => n.startsWith(slug))) {
    try { fs.unlinkSync(path.join(path.dirname(LIVE_PATH), f)); } catch (_) { /* ignore */ }
  }
  const safe = (sql, p) => { try { run(sql, p); } catch (_) { /* ignore */ } };
  safe('DELETE FROM test_frameworks WHERE company_id = ?', [companyId]);
  safe('DELETE FROM run_selections WHERE company_id = ?', [companyId]);
  safe('DELETE FROM users WHERE company_id = ?', [companyId]);
  safe('DELETE FROM companies WHERE id = ?', [companyId]);
});

describe('GET /v1/company/datafile answers what it answered', () => {
  test.each([
    ['a Test Manager, no framework', () => TM, null, null],
    ['a Test Manager, a framework that annotates', () => TM, null, FRAMEWORK],
    ['a Test Manager, a framework that annotates nothing', () => TM, null, { salesFlows: ['SALE', 'REFUND_FULL', 'REFUND_PARTIAL'] }],
    ['a tester, no framework', () => ANA, null, null],
    ['a tester, a framework that annotates', () => ANA, null, FRAMEWORK],
    ['a tester with a run list, a framework that annotates', () => ANA, ['ANA_REFUND'], FRAMEWORK],
    ['a tester whose own scenario is not annotated', () => BEN, ['BEN_SALE'], FRAMEWORK],
  ])('%s: the body and the version', async (_name, who, selection, framework) => {
    const user = who();
    setFramework(framework);
    if (selection) setRunSelection(companyId, user.id, selection);
    const want = expected(user, selection, framework);
    const res = await getAs(user).buffer(true).parse(asText);
    expect(res.status).toBe(200);
    expect(res.body).toBe(want.body);
    expect(res.headers.etag).toBe(want.etag);
    expect(res.headers['content-length']).toBe(String(Buffer.byteLength(want.body)));
  });

  test('the version is taken before the annotations: the same with and without a framework, and the annotations are in the body', async () => {
    for (const user of [TM, ANA]) {
      const plain = await getAs(user);
      setFramework(FRAMEWORK);
      const annotated = await getAs(user);
      setFramework(null);
      expect(annotated.headers.etag).toBe(plain.headers.etag);
      expect(plain.body.scenarios.some(s => s.__featureNotDeclaredWarnings)).toBe(false);
      expect(annotated.body.scenarios.find(s => s.code === 'SHARED_REFUND').__featureNotDeclaredWarnings).toEqual(['partialRefundByLeg']);
      expect(annotated.body.scenarios.find(s => s.code === 'ANA_REFUND').__featureNotDeclaredWarnings).toEqual(['partialRefundByPax']);
    }
  });

  test('a file that is not JSON, or not an object, is served as it is and versioned by its bytes, with or without a framework', async () => {
    const raw = (u) => getAs(u).buffer(true).parse(asText);
    for (const text of ['not json at all', '[1, 2, 3]']) {
      for (const framework of [null, FRAMEWORK]) {
        seedText(text);
        setFramework(framework);
        for (const user of [TM, ANA]) {
          const res = await raw(user);
          expect(res.status).toBe(200);
          // An array is written again by the annotation step when a framework is stored, as before.
          const rewritten = framework && text.startsWith('[') ? JSON.stringify(JSON.parse(text)) : text;
          expect(res.body).toBe(rewritten);
          expect(res.headers.etag).toBe(etag(datafileVersion(Buffer.from(text), { role: user.role, email: user.email, selection: null })));
        }
      }
    }
  });

  test('a framework that cannot be read leaves the file unannotated, for a Test Manager and for a tester', async () => {
    setFramework('not json');
    for (const user of [TM, ANA]) {
      const want = expected(user, null, null);
      const res = await getAs(user).buffer(true).parse(asText);
      expect(res.body).toBe(want.body);
      expect(res.headers.etag).toBe(want.etag);
    }
  });
});

describe('the stored file is parsed once', () => {
  // The calls of JSON.parse on the stored file's text while one request is answered.
  async function parsesOf(user) {
    const real = JSON.parse;
    let count = 0;
    const spy = jest.spyOn(JSON, 'parse').mockImplementation((text, ...rest) => {
      if (text === storedText) count++;
      return real(text, ...rest);
    });
    try {
      // Read as text: the test's own client parses nothing.
      const res = await getAs(user).buffer(true).parse(asText);
      expect(res.status).toBe(200);
    } finally {
      spy.mockRestore();
    }
    return count;
  }

  test.each([
    ['a Test Manager, with a framework', () => TM, FRAMEWORK],
    ['a Test Manager, without', () => TM, null],
    ['a tester, with a framework', () => ANA, FRAMEWORK],
    ['a tester, without', () => ANA, null],
  ])('%s: one parse', async (_name, who, framework) => {
    setFramework(framework);
    expect(await parsesOf(who())).toBe(1);
  });
});
