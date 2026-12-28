// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * export-audit.test.js: an export leaves a line in the audit trail (#1682).
 *
 * Held here:
 *   - what the line says, for each kind of export, and what it never holds;
 *   - the same export by the same account from the same address is one line
 *     for ten minutes, and what is remembered for that has a ceiling;
 *   - an export is never refused, nor an answer broken, for its audit line;
 *   - the source: a file is named in an answer through asDownload() only, but
 *     for the places listed here with their reason; every kind of export has
 *     its callers, and no call names a kind that does not exist.
 *
 * Each route's own test file reads the line its export wrote.
 */

const fs = require('node:fs');
const path = require('node:path');

const mockAuditLog = jest.fn();
jest.mock('../../src/api/helpers/shared', () => ({ auditLog: (...args) => mockAuditLog(...args) }));
const mockWarn = jest.fn();
jest.mock('../../src/utils/logger', () => ({ warn: (...args) => mockWarn(...args) }));

const { EXPORTS, SAME_EXPORT_MS, KEPT, noteExport, asDownload, plainWhat, forgetExports, _remembered } = require('../../src/api/helpers/exports');

const SRC = path.resolve(__dirname, '../../src');
const person = { id: 'user-1', email: 'tm@export.test' };
const from = (ip, user = person) => ({ user, ip, headers: { 'user-agent': 'jest' } });
const answer = () => {
  const headers = {};
  return { headers, setHeader: (name, value) => { headers[name] = value; } };
};
const events = () => mockAuditLog.mock.calls.map((c) => c[3]);

beforeEach(() => {
  mockAuditLog.mockReset();
  mockWarn.mockReset();
  forgetExports();
});

describe('the line of an export', () => {
  test('each kind writes its own event, with what it is about, under the company whose data it is', () => {
    const req = from('203.0.113.7');
    for (const kind of Object.keys(EXPORTS)) {
      expect(noteExport(req, kind, { companyId: 'company-1', what: 'thing-1' })).toBe(true);
    }
    expect(events()).toEqual(Object.values(EXPORTS).map((event) => `${event}:thing-1`));
    for (const call of mockAuditLog.mock.calls) {
      expect([call[0], call[1], call[2], call[4]]).toEqual(['user-1', 'company-1', 'tm@export.test', req]);
    }
  });

  test('the events are told apart, and each is a plain word', () => {
    const names = Object.values(EXPORTS);
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) expect(name).toMatch(/^[a-z_]+$/);
  });

  test('an export about nothing more than its company writes the event alone', () => {
    noteExport(from('203.0.113.7'), 'configuration', { companyId: 'company-1' });
    noteExport(from('203.0.113.8'), 'configuration', { companyId: 'company-1', what: null });
    expect(events()).toEqual(['configuration_downloaded', 'configuration_downloaded']);
  });

  test('what it is about is kept to the characters of an identifier, and to a length', () => {
    expect(plainWhat('8a1f-22:html')).toBe('8a1f-22:html');
    expect(plainWhat('a b"c\nd<e>')).toBe('a_b_c_d_e_');
    expect(plainWhat('{{access_token}}')).toBe('__access_token__');
    expect(plainWhat(42)).toBe('42');
    expect(plainWhat('x'.repeat(500))).toHaveLength(120);
    expect([plainWhat(''), plainWhat(null), plainWhat(undefined)]).toEqual(['', '', '']);
    noteExport(from('203.0.113.7'), 'runReport', { companyId: 'company-1', what: 'run 1\nevent:forged' });
    expect(events()).toEqual(['run_report_downloaded:run_1_event:forged']);
  });

  test('the account is the one the route names, when it keeps it elsewhere than in the request', () => {
    const req = { ip: '203.0.113.7', headers: {} };
    noteExport(req, 'runReport', { by: { id: 'user-2', email: 'tester@export.test' }, companyId: 'company-1', what: 'r:html' });
    noteExport(req, 'datafile', { by: null, companyId: 'company-1', what: 'stored_file_by_name' });
    expect(mockAuditLog.mock.calls.map((c) => [c[0], c[2]])).toEqual([['user-2', 'tester@export.test'], [null, null]]);
  });
});

describe('the same export is one line for ten minutes', () => {
  const about = { companyId: 'company-1', what: 'run-1:html' };

  test('again within the time: no second line; at the end of it, a line again', () => {
    const req = from('203.0.113.7');
    expect(noteExport(req, 'runReport', about, 1000)).toBe(true);
    expect(noteExport(req, 'runReport', about, 1000)).toBe(false);
    expect(noteExport(req, 'runReport', about, 1000 + SAME_EXPORT_MS - 1)).toBe(false);
    expect(noteExport(req, 'runReport', about, 1000 + SAME_EXPORT_MS)).toBe(true);
    expect(noteExport(req, 'runReport', about, 1000 + SAME_EXPORT_MS + 1)).toBe(false);
    expect(events()).toHaveLength(2);
    expect(SAME_EXPORT_MS).toBe(10 * 60 * 1000);
  });

  test('the time is counted from the line written, not from the last read', () => {
    const req = from('203.0.113.7');
    noteExport(req, 'runReport', about, 0);
    for (let t = 60 * 1000; t < SAME_EXPORT_MS; t += 60 * 1000) noteExport(req, 'runReport', about, t);
    expect(noteExport(req, 'runReport', about, SAME_EXPORT_MS)).toBe(true);
  });

  test('another address, account, company, thing or kind is another export', () => {
    const now = 5000;
    expect(noteExport(from('203.0.113.7'), 'runReport', about, now)).toBe(true);
    expect(noteExport(from('198.51.100.9'), 'runReport', about, now)).toBe(true);
    expect(noteExport(from('203.0.113.7', { id: 'user-2', email: 'b@export.test' }), 'runReport', about, now)).toBe(true);
    expect(noteExport(from('203.0.113.7'), 'runReport', { ...about, companyId: 'company-2' }, now)).toBe(true);
    expect(noteExport(from('203.0.113.7'), 'runReport', { ...about, what: 'run-1:json' }, now)).toBe(true);
    expect(noteExport(from('203.0.113.7'), 'batchReports', about, now)).toBe(true);
    expect(noteExport(from('203.0.113.7'), 'runReport', about, now)).toBe(false);
    expect(events()).toHaveLength(6);
  });

  test('a clock that went back hides nothing: the export is noted', () => {
    const req = from('203.0.113.7');
    expect(noteExport(req, 'runReport', about, 10 * SAME_EXPORT_MS)).toBe(true);
    expect(noteExport(req, 'runReport', about, 1000)).toBe(true);
  });

  test('what is remembered has a ceiling: past it the oldest goes, and its next read is a line again', () => {
    const req = from('203.0.113.7');
    for (let i = 0; i <= KEPT; i += 1) noteExport(req, 'runReport', { companyId: 'company-1', what: `run-${i}` }, 1000);
    expect(_remembered()).toBe(KEPT);
    mockAuditLog.mockClear();
    expect(noteExport(req, 'runReport', { companyId: 'company-1', what: `run-${KEPT}` }, 1001)).toBe(false);
    expect(noteExport(req, 'runReport', { companyId: 'company-1', what: 'run-1' }, 1001)).toBe(false);
    expect(noteExport(req, 'runReport', { companyId: 'company-1', what: 'run-0' }, 1001)).toBe(true);
    expect(_remembered()).toBe(KEPT);
  });

  test('an export noted again after its time is the newest remembered: it is not the next to go', () => {
    const req = from('203.0.113.7');
    const note = (what, at) => noteExport(req, 'runReport', { companyId: 'company-1', what }, at);
    note('first', 0);
    for (let i = 1; i < KEPT; i += 1) note(`run-${i}`, 0);
    expect(note('first', SAME_EXPORT_MS)).toBe(true);           // written again: now the newest
    expect(note('one-more', SAME_EXPORT_MS)).toBe(true);        // past the ceiling: the oldest goes, which is run-1
    expect(_remembered()).toBe(KEPT);
    mockAuditLog.mockClear();
    expect(note('first', SAME_EXPORT_MS + 1)).toBe(false);      // still remembered
    expect(note('run-1', SAME_EXPORT_MS + 1)).toBe(true);       // forgotten, though its ten minutes are over anyway
    expect(note('one-more', SAME_EXPORT_MS + 1)).toBe(false);
  });
});

describe('an export is not refused for its audit line', () => {
  test('a kind that does not exist writes nothing and throws nothing; the server\'s log says so', () => {
    expect(noteExport(from('203.0.113.7'), 'everything', { companyId: 'company-1' })).toBe(false);
    expect(noteExport(from('203.0.113.7'), 'constructor', { companyId: 'company-1' })).toBe(false);
    expect(mockAuditLog).not.toHaveBeenCalled();
    expect(mockWarn).toHaveBeenCalledTimes(2);
  });

  test('a request that cannot be read, or a trail that cannot be written, leaves the answer as it was', () => {
    expect(noteExport(undefined, 'datafile', { by: person, companyId: 'company-1' })).toBe(false);
    mockAuditLog.mockImplementationOnce(() => { throw new Error('database is locked'); });
    const res = answer();
    expect(() => asDownload(from('203.0.113.7'), res, 'datafile', { companyId: 'company-1', what: 'stored_file', filename: 'a.json' })).not.toThrow();
    expect(res.headers['Content-Disposition']).toBe('attachment; filename="a.json"');
  });
});

describe('asDownload: the line, then the name of the file', () => {
  test('a file to keep, and a file the browser shows', () => {
    const kept = answer();
    asDownload(from('203.0.113.7'), kept, 'coverage', { companyId: 'company-1', filename: 'Co-oscar-coverage-2026-12-23.xlsx' });
    expect(kept.headers).toEqual({ 'Content-Disposition': 'attachment; filename="Co-oscar-coverage-2026-12-23.xlsx"' });
    const shown = answer();
    asDownload(from('203.0.113.7'), shown, 'runReport', { companyId: 'company-1', what: 'run-1:html', filename: 'report_A.html', inline: true });
    expect(shown.headers).toEqual({ 'Content-Disposition': 'inline; filename="report_A.html"' });
    expect(events()).toEqual(['coverage_downloaded', 'run_report_downloaded:run-1:html']);
  });

  // #1722: whatever name a route gives, the header holds it in the quoted form.
  test('the name is written in the quoted form: no quote, backslash or line end of the name reaches the header', () => {
    const res = answer();
    asDownload(from('203.0.113.7'), res, 'runReport', { companyId: 'company-1', what: 'run-1:html', filename: 'report_"A"\\B\r\nX: y.html', inline: true });
    expect(res.headers['Content-Disposition']).toBe('inline; filename="report__A__B__X: y.html"');
    const none = answer();
    asDownload(from('203.0.113.7'), none, 'coverage', { companyId: 'company-1' });
    expect(none.headers['Content-Disposition']).toBe('attachment; filename="download"');
  });

  test('the account is the request\'s, or the one the route names; named as nobody, it is nobody', () => {
    const req = from('203.0.113.7');
    asDownload(req, answer(), 'coverage', { companyId: 'company-1', filename: 'a.xlsx' });
    asDownload(req, answer(), 'coverage', { by: { id: 'user-9', email: 'c@export.test' }, companyId: 'company-2', filename: 'a.xlsx' });
    asDownload(req, answer(), 'coverage', { by: null, companyId: 'company-3', filename: 'a.xlsx' });
    expect(mockAuditLog.mock.calls.map((c) => [c[0], c[1], c[2]])).toEqual([
      ['user-1', 'company-1', 'tm@export.test'], ['user-9', 'company-2', 'c@export.test'], [null, 'company-3', null],
    ]);
  });

  test('the name of the file is never in the line', () => {
    asDownload(from('203.0.113.7'), answer(), 'runReport', { companyId: 'company-1', what: 'run-1:html', filename: 'report_SECRET_SCENARIO.html', inline: true });
    expect(events().join(' ')).not.toContain('SECRET_SCENARIO');
  });

  test('the file is named even for the same export again: only the line is written once', () => {
    const req = from('203.0.113.7');
    const first = answer();
    const second = answer();
    asDownload(req, first, 'configuration', { companyId: 'company-1', filename: 'a.json' });
    asDownload(req, second, 'configuration', { companyId: 'company-1', filename: 'a.json' });
    expect(second.headers).toEqual(first.headers);
    expect(events()).toHaveLength(1);
  });
});

// ── The source ───────────────────────────────────────────────────────────────

function sourceFiles(dir = SRC) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return entry.name.endsWith('.js') ? [full] : [];
  });
}
const named = (file) => path.relative(SRC, file).split(path.sep).join('/');
const SOURCES = sourceFiles().map((file) => ({ name: named(file), text: fs.readFileSync(file, 'utf8') }));
const countOf = (text, pattern) => (text.match(pattern) || []).length;

describe('the source: a file is named in an answer through asDownload()', () => {
  // The header written by hand, and why it is no export.
  const BY_HAND = {
    'api/helpers/exports.js': 1,   // asDownload() itself
    'api/routes/company.js': 1,    // GET /v1/company/datafile: what Test Config reads to draw itself
  };

  test('the header is written nowhere else than in the places listed with their reason', () => {
    const found = {};
    for (const { name, text } of SOURCES) {
      const n = countOf(text, /['"`]Content-Disposition['"`]/g);
      if (n) found[name] = n;
    }
    expect(found).toEqual(BY_HAND);
  });

  test('no answer names a file through a shortcut of Express', () => {
    const shortcuts = SOURCES.filter(({ text }) => /\bres\.(download|attachment)\(/.test(text)).map(({ name }) => name);
    expect(shortcuts).toEqual([]);
  });

  // Where each kind of export is noted: the file, and how many times.
  const NOTED = {
    datafile: { 'api/routes/company.js': 1, 'runCalls.js': 1 },
    configuration: { 'api/routes/company.js': 1 },
    runReport: { 'api/routes/runs.js': 1, 'server.js': 1 },
    batchReports: { 'api/routes/runs.js': 1 },
    coverage: { 'api/routes/company-coverage.js': 1, 'api/routes/certifier-coverage-reports.js': 1 },
    coverageReport: { 'api/routes/company-coverage-reports.js': 1 },
    aiAnalysis: { 'api/routes/company-ai-analysis-results.js': 1 },
    testRequestResults: { 'api/routes/api-test-requests.js': 2 },
    components: { 'api/routes/admin-components.js': 1 },
  };
  const CALL = /\b(?:asDownload|noteExport)\(\s*req,\s*(?:res,\s*)?([^,)]+)/g;

  test('every kind has its callers, as listed, and every call names a kind that exists, in so many words', () => {
    const found = {};
    for (const { name, text } of SOURCES) {
      if (name === 'api/helpers/exports.js') continue;
      for (const call of text.matchAll(CALL)) {
        const kind = call[1].trim();
        expect(kind).toMatch(/^'[A-Za-z]+'$/);
        const word = kind.slice(1, -1);
        expect(Object.keys(EXPORTS)).toContain(word);
        found[word] = found[word] || {};
        found[word][name] = (found[word][name] || 0) + 1;
      }
    }
    expect(found).toEqual(NOTED);
    expect(Object.keys(NOTED).sort()).toEqual(Object.keys(EXPORTS).sort());
  });

  test('the archive of a batch is named by its caller: without it the helper refuses', async () => {
    jest.resetModules();
    const { sendBatchReports } = jest.requireActual('../../src/api/helpers/batchReports');
    await expect(sendBatchReports(answer(), [], 'batch-1')).rejects.toThrow('begin(fileName) is required');
    await expect(sendBatchReports(answer(), [], 'batch-1', { begin: 'report.zip' })).rejects.toThrow(TypeError);
  });

  test('the results of the API are served as XML in one place, which notes the export', () => {
    const xml = SOURCES.filter(({ text }) => text.includes("res.type('application/xml')")).map(({ name }) => name);
    expect(xml).toEqual(['api/routes/api-test-requests.js']);
  });
});
