// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * #1643: a checklist is applied to the stored Test Framework, which keeps what
 * the checklist does not ask. The framework that results is checked as a save
 * of the Test Framework is: its through-ticket regimes here, which no
 * checklist question sets. A file of its own: the route counts its requests
 * per minute, and company-checklist.test.js already makes nearly as many as
 * the route allows.
 */

process.env.JWT_SECRET = 'test-jwt-secret-for-company-checklist-framework';

const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const jwt = require('jsonwebtoken');
const { randomUUID: uuidv4 } = require('node:crypto');
const request = require('supertest');
const { run, all } = require('../../src/db/db');
const { storeFramework, frameworkConfigOf } = require('../../src/api/helpers/configurationStore');

const app = express();
app.use(express.json());
app.use('/v1/company', require('../../src/api/routes/company-checklist'));

const companyId = uuidv4();
const providerId = uuidv4();
const tmId = uuidv4();
const BASE = '/v1/company/checklists';
const ALPHA = fs.readFileSync(require('../../src/utils/checklistFiles').checklistFile(
  path.join(__dirname, '..', '..', '..', 'Documentation', 'Server_Operations', 'Simulator checklists'), 'Simulator-alpha'));

const tm = () => `Bearer ${jwt.sign({ sub: tmId, email: `tm-${tmId.slice(0, 4)}@cl-fw.com`, companyId, role: 'test_manager' },
  process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' })}`;
const upload = () => request(app).post(BASE).set('Authorization', tm()).set('X-Provider-Id', providerId)
  .attach('checklist', ALPHA, { filename: 'filled.docx', contentType: 'application/octet-stream' });
const apply = (imported) => request(app).post(`${BASE}/${imported.import.id}/apply`).set('Authorization', tm()).set('X-Provider-Id', providerId)
  .send({ hash: imported.hash });
const resourcesOf = () => all('SELECT id FROM test_resources WHERE company_id = ?', [providerId]);

beforeAll(() => {
  run(`INSERT INTO companies (id, name, slug) VALUES (?, 'CL FW', 'cl-fw')`, [companyId]);
  run(`INSERT INTO companies (id, name, slug, parent_id) VALUES (?, 'CL FW Provider', 'cl-fw-provider', ?)`, [providerId, companyId]);
  run(`INSERT INTO users (id, company_id, email, password_hash, role) VALUES (?, ?, ?, 'x', 'test_manager')`, [tmId, companyId, `${tmId}@cl-fw.com`]);
});

describe('#1643 the through-ticket regimes of the framework a checklist is applied to', () => {
  test('a stored value that is no regime, or a switch that is no boolean: the checklist is not applied, and says why', async () => {
    for (const [stored, sentence] of [
      [{ osdmVersion: '3.4', throughTicketRegimes: ['EU_PRR', 'CIV'] }, 'throughTicketRegimes: CIV is not a through-ticket regime (EU_PRR, CIT_AJC, RESPLUS).'],
      [{ osdmVersion: '3.4', throughTicketRegimes: ['RESPLUS'], throughTicketTagsAtBooking: 'yes' }, 'throughTicketTagsAtBooking must be true or false.'],
    ]) {
      storeFramework(providerId, stored);
      const imported = (await upload()).body;
      const res = await apply(imported);
      expect([res.status, res.body.detail]).toEqual([400, `${sentence} Nothing was changed.`]);
      expect(frameworkConfigOf(providerId)).toEqual(stored);
      expect(resourcesOf()).toEqual([]);
    }
  });

  test('declared regimes are kept by a checklist, which asks nothing of them', async () => {
    storeFramework(providerId, { osdmVersion: '3.4', throughTicketRegimes: ['EU_PRR', 'RESPLUS'], throughTicketTagsAtBooking: true });
    const imported = (await upload()).body;
    // The preview shows no change of them.
    expect(imported.framework.changes.filter((c) => c.path.startsWith('throughTicket'))).toEqual([]);
    const res = await apply(imported);
    expect(res.status).toBe(200);
    expect(frameworkConfigOf(providerId)).toMatchObject({ osdmVersion: '3.6', throughTicketRegimes: ['EU_PRR', 'RESPLUS'], throughTicketTagsAtBooking: true });
    expect(resourcesOf().length).toBeGreaterThan(0);
  });
});
