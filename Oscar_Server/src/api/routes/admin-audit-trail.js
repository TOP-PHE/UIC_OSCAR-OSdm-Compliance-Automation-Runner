// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * admin-audit-trail.js — /v1/admin/audit-trail (#1669): what the last check
 * of the audit trail found, and a check asked now. Administrators only.
 *
 * Nothing here changes the trail. One that is broken is started again by a
 * command on the server (src/cli/audit-trail.js), never from a page: a
 * session is not enough for it.
 */

const express = require('express');
const rateLimit = require('express-rate-limit');
const { requireAuth, requireRole } = require('../middleware/auth');
const { auditLog } = require('../helpers/shared');
const AuditTrail = require('../../utils/auditTrail');

const router = express.Router();

const auditTrailLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { status: 429, title: 'Too Many Requests', detail: 'Too many audit trail requests in a minute. Wait a moment.' },
});
// The reading of the last report names its limit in its own chain, as the
// check does (the rule of #1377).
const readLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { status: 429, title: 'Too Many Requests', detail: 'Too many readings of the audit trail in a minute. Wait a moment.' },
});
// A check reads the whole trail: a few a minute are enough.
const checkLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 6,
  standardHeaders: true,
  legacyHeaders: false,
  message: { status: 429, title: 'Too Many Requests', detail: 'The audit trail was checked several times in the last minute. Wait a moment.' },
});

router.use(auditTrailLimiter);
router.use(requireAuth, requireRole('administrator'));
router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

router.get('/', readLimiter, (req, res) => {
  res.json({ trail: AuditTrail.status() });
});

router.post('/check', checkLimiter, async (req, res) => {
  const report = await AuditTrail.check();
  auditLog(req.user.id, null, req.user.email, `audit_trail_checked:${report.state}`, req);
  res.json({ trail: { ...report, checking: false } });
});

module.exports = router;
