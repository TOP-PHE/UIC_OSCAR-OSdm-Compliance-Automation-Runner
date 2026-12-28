// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * admin-components.js — /v1/admin/components (#1757): the open-source
 * components this server carries, each with its version and its licence.
 * Administrators only: a list of exact versions is not for everyone.
 *
 * The workbook is an export (#1682): its download writes a line in the audit
 * log. Else it reads and changes nothing. The list is utils/installedComponents.js,
 * read once for the life of the process; this file answers it, as JSON for
 * the Server Config page (asked only when its panel is opened) and as a
 * workbook for whoever must hand the list over.
 */

const express = require('express');
const rateLimit = require('express-rate-limit');

const { requireAuth, requireRole } = require('../middleware/auth');
const { asDownload } = require('../helpers/exports');
const Components = require('../../utils/installedComponents');
const { workbook } = require('../../utils/xlsxWorkbook');
const { serverVersion } = require('../../utils/versionInfo');

const router = express.Router();

const componentsLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { status: 429, title: 'Too Many Requests', detail: 'The list of components was read several times in the last minute. Wait a moment.' },
});

router.get('/', componentsLimiter, requireAuth, requireRole('administrator'), async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(await Components.installed());
});

/** The workbook's name: the server's version when it is one, never a text from elsewhere. */
function workbookName(version = serverVersion) {
  return /^\d+\.\d+\.\d+$/.test(String(version)) ? `oscar-components-${version}.xlsx` : 'oscar-components.xlsx';
}

router.get('/download', componentsLimiter, requireAuth, requireRole('administrator'), async (req, res) => {
  const file = workbook(Components.sheetsOf(await Components.installed()));
  res.set('Cache-Control', 'no-store');
  res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  // An export as any other (#1682): its line in the audit log, then its name. It is no company's data.
  asDownload(req, res, 'components', { companyId: null, filename: workbookName() });
  res.send(file);
});

module.exports = router;
module.exports.workbookName = workbookName;
