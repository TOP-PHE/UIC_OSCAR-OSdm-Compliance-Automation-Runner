'use strict';

/**
 * The audit lines of exports, as a test reads them back (#1682).
 */

const { all } = require('../../src/db/db');
const { EXPORTS, forgetExports } = require('../../src/api/helpers/exports');

/** The lines of one kind of export about a company, oldest first. */
function exportLines(kind, companyId) {
  const event = EXPORTS[kind];
  return all(`SELECT event_type, user_id, email, ip, user_agent FROM auth_events
               WHERE company_id = ? AND (event_type = ? OR substr(event_type, 1, ?) = ?) ORDER BY id`,
  [companyId, event, event.length + 1, `${event}:`]);
}

/**
 * Runs `act` with nothing remembered of earlier exports, and answers the
 * lines of that kind it added about the company.
 */
async function linesAddedBy(kind, companyId, act) {
  forgetExports();
  const before = exportLines(kind, companyId).length;
  await act();
  return exportLines(kind, companyId).slice(before);
}

module.exports = { exportLines, linesAddedBy };
