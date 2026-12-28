'use strict';

/**
 * An export leaves a line in the audit trail (#1682): who took what out of
 * OSCAR, when and from which address.
 *
 * An export is a file OSCAR serves to be kept (a data file, a configuration,
 * a run's report, the archive of a batch's reports, a coverage workbook, an AI
 * analysis's download, the list of the components the server carries) or the
 * results of a test request read through the API.
 * What a page reads to draw itself is not one.
 *
 * - `asDownload(req, res, kind, about)` writes the line, then names the file
 *   in the answer. It is the only place of `src/` that writes the header
 *   that names a file (Content-Disposition) for an export: a new download
 *   goes through it, and `export-audit.test.js` refuses the header written
 *   anywhere else but the places it lists with their reason.
 * - `noteExport(req, kind, about)` writes the line alone, for an export that
 *   names no file (the API's results).
 *
 * The line holds the kind of export and what it is about (an identifier, or a
 * word), never the content. The same export by the same account from the same
 * address is one line for `SAME_EXPORT_MS`: a file read in parts, or opened
 * twice, is one export.
 */

const { auditLog } = require('./shared');
const { originOf } = require('../../utils/requestOrigin');
const { quotedFileName } = require('../../utils/fileNames');

/** The kinds of export, and the audit event each writes. */
const EXPORTS = Object.freeze({
  datafile: 'datafile_downloaded',
  configuration: 'configuration_downloaded',
  runReport: 'run_report_downloaded',
  batchReports: 'batch_reports_downloaded',
  coverage: 'coverage_downloaded',
  coverageReport: 'coverage_report_downloaded',
  aiAnalysis: 'ai_analysis_downloaded',
  testRequestResults: 'test_request_results_read',
  components: 'components_downloaded',
});

const SAME_EXPORT_MS = 10 * 60 * 1000;
/** How many exports are remembered: past it the oldest goes, and its next read is a line again. */
const KEPT = 5000;
const WHAT_MAX = 120;

// The exports of the last minutes, by who, what and from where: the time of the line.
const lately = new Map();

/** What the export is about, as it goes in the event: a plain word of the identifier's characters. */
function plainWhat(what) {
  if (what === undefined || what === null || what === '') return '';
  return String(what).replaceAll(/[^A-Za-z0-9_.:-]/g, '_').slice(0, WHAT_MAX);
}

/** Whether this export already has its line; when it has not, it is remembered as written now. */
function writtenLately(key, nowMs) {
  const at = lately.get(key);
  if (at !== undefined && nowMs >= at && nowMs - at < SAME_EXPORT_MS) return true;
  lately.delete(key);
  lately.set(key, nowMs);
  if (lately.size > KEPT) lately.delete(lately.keys().next().value);
  return false;
}

/**
 * Writes the audit line of an export. `about`: `companyId` whose data it is,
 * `what` (an identifier or a word, optional) and `by`, the account, when the
 * route keeps it elsewhere than in `req.user`. Answers whether a line was
 * written. Never throws: an export is not refused for its audit line.
 */
function noteExport(req, kind, { by = req?.user, companyId = null, what = '' } = {}, nowMs = Date.now()) {
  try {
    if (!Object.hasOwn(EXPORTS, kind)) throw new TypeError(`unknown kind of export: ${String(kind)}`);
    const about = plainWhat(what);
    const event = about ? `${EXPORTS[kind]}:${about}` : EXPORTS[kind];
    const who = by?.id ?? null;
    const key = [who, kind, companyId, about, originOf(req).ip].join('|');
    if (writtenLately(key, nowMs)) return false;
    auditLog(who, companyId, by?.email ?? null, event, req);
    return true;
  } catch (err) {
    require('../../utils/logger').warn({ err: err.message, kind }, 'an export could not be noted in the audit trail');
    return false;
  }
}

/**
 * The answer is a file to keep: its audit line, then its name. `inline` for a
 * file the browser shows (a run's report).
 */
function asDownload(req, res, kind, { by, companyId, what, filename, inline = false } = {}) {
  noteExport(req, kind, { by: by === undefined ? req?.user : by, companyId, what });
  // #1722: the name in the quoted form, whatever the route gives.
  res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${quotedFileName(filename)}"`);
}

/** Tests: nothing remembered. */
function forgetExports() {
  lately.clear();
}

module.exports = { EXPORTS, SAME_EXPORT_MS, KEPT, noteExport, asDownload, plainWhat, forgetExports, _remembered: () => lately.size };
