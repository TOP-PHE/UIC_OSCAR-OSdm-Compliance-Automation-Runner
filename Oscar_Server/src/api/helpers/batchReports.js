// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * batchReports.js — the reports of a batch in one ZIP file, sent as it is made
 * (#405; #221 review, P6).
 *
 * GET /v1/runs/batch/:batchId/reports.zip read and decrypted every report of
 * the batch on the server's thread, kept them all, then built the archive in
 * one block beside them: the thread held for the whole of it, and twice the
 * archive in memory. Here each report is read off the thread, put in the
 * archive and sent before the next is read. It comes without a
 * Content-Length, since its size is not known when it starts.
 *
 * Each report is compressed as it is put in the archive (#1596): reports are
 * text, and the file is about an eighth of what they take as they are, which
 * on a slow link is the whole wait. The compression is zlib's asynchronous
 * call (utils/zip.js deflatedEntry()), off the server's thread like the read
 * and the decryption, still one report at a time. The archive holds the same
 * files under the same names, byte for byte once extracted.
 *
 * A report stored compressed (#1743) is the same raw DEFLATE at the same
 * level, kept with its size and its CRC-32: it goes in the archive as it is
 * stored (deflatedBytesEntry()), neither inflated nor compressed again. A
 * report stored as it is, every one stored before, is compressed here as
 * before.
 *
 * X-Archive-Entries says how many files the archive will hold at most (the
 * reports found where they are kept), for a page to say how far a download
 * is: nothing may be decided on it. The size of the file cannot be said
 * before it is made, so the answer no longer carries an estimate of it.
 *
 *   sendBatchReports(res, runs, batchId, { mayRead, idleMs })
 *     `runs`: the runs of the batch the caller may see, in the batch's order
 *     ({ id, scenario_code, env_name_used, queued_at, started_at }). The
 *     route has checked who asks. Answers 404 when no report can be read,
 *     500 when the first cannot be put in an archive, else 200 and the file.
 *
 * Nothing is answered once the file has started but the file: an entry the
 * format cannot hold (the 65,536th, or past 4 GB) cuts the connection, so the
 * download fails where it would have ended as an archive missing reports.
 *
 * A file takes the time its reader takes, so what the route checked when the
 * request came is not checked once (#221 review):
 *   - `mayRead(run)` is asked before each report is read: the caller's right
 *     to the run, as it is then. A run it may no longer read is left out
 *     while nothing was sent, and cuts the connection once the file started.
 *   - A reader that takes nothing of what waits for it for `idleMs` is no
 *     longer waited for: the connection is cut.
 *   - archivePlace(account) gives one account ARCHIVES_AT_ONCE files at a
 *     time: each holds a report in memory while its reader takes it.
 *
 * Every wait ends (#1614). An answer says 'drain' or 'close' only while it
 * has its connection, and one that follows another on the same connection
 * has none until that one has ended: so a wait also ends when the request's
 * connection closes, and at once when the answer is destroyed here. Such an
 * answer reads no report until its turn comes, and waits for it `idleMs` at
 * most. A file that started and was not closed as a whole archive is cut,
 * whatever ended it: the caller's `finally` is always reached, and nothing
 * of a report stays held for a reader.
 *
 * An answer is cut through cut(res) (#1703). One cut before its turn has no
 * connection to close: its connection is closed when its turn comes, after
 * the answers before it. Node did that by itself up to 24.15; since 24.16 a
 * destroyed answer is given its connection and nothing is sent on it, which
 * leaves the connection open on a request nothing answers.
 */

const fs = require('node:fs');
const path = require('node:path');
const { all } = require('../../db/db');
const reportFile = require('../../utils/reportFile');
const { MAX_RESULT_BYTES } = require('../../utils/runResults');
const zipFile = require('../../utils/zip');
const logger = require('../../utils/logger');
const { removedAt, WHAT_STAYS } = require('../../utils/runDetailGone');

const ARTIFACTS_DIR = path.resolve(__dirname, '../../../data/artifacts');
// Read by the Dashboard under the same name (public/js/batch-download.js).
const ENTRIES_HEADER = 'X-Archive-Entries';
// How long a reader may take nothing of what waits for it.
const IDLE_MS = 60 * 1000;
// The files one account is sent at a time.
const ARCHIVES_AT_ONCE = 2;
const beingSent = new Map();   // account → the files it is being sent

/**
 * A place among the files `account` is being sent: the function that gives
 * it back (once, however often it is called), or null when the account has
 * ARCHIVES_AT_ONCE already.
 */
function archivePlace(account) {
  const held = beingSent.get(account) || 0;
  if (held >= ARCHIVES_AT_ONCE) return null;
  beingSent.set(account, held + 1);
  let given = false;
  return () => {
    if (given) return;
    given = true;
    const left = beingSent.get(account) - 1;
    if (left > 0) beingSent.set(account, left);
    else beingSent.delete(account);
  };
}

// No leading or trailing dash or dot. A loop, not a regex: a quantifier at
// both ends of an alternation is super-linear on a run of dashes.
function trimDashDot(s) {
  let start = 0;
  let end = s.length;
  const edge = (c) => c === '-' || c === '.';
  while (start < end && edge(s[start])) start += 1;
  while (end > start && edge(s[end - 1])) end -= 1;
  return s.slice(start, end);
}
const sanitize = (s) => trimDashDot(String(s || '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/-{2,}/g, '-'));

/** {sandbox}_{date}_batch-{shortid}.zip, from the batch's first run. */
function archiveName(runs, batchId) {
  const sandbox = sanitize((runs[0].env_name_used || 'sandbox').replace(/^OTST[_-]?/i, '').replace(/[_-]?Env$/i, '')) || 'sandbox';
  const date    = String(runs[0].started_at || runs[0].queued_at || '').slice(0, 10) || 'run';
  return `${sandbox}_${date}_batch-${String(batchId).slice(0, 8)}.zip`;
}

/** The entry of an artifact: its run's scenario, and the run when the name is taken. Adds it to `used`. */
function entryName(run, artifact, used) {
  const scenario = sanitize(run.scenario_code) || ('run-' + String(run.id).slice(0, 8));
  const ext = (artifact.filename?.match(/\.([A-Za-z0-9]+)$/) || [])[1] || (artifact.type === 'html_report' ? 'html' : 'json');
  let name = `${scenario}.${ext}`;
  if (used.has(name)) {
    const short = String(run.id).slice(0, 8);
    let n = 1;
    do { name = `${scenario}_${short}${n > 1 ? '_' + n : ''}.${ext}`; n++; } while (used.has(name));
  }
  used.add(name);
  return name;
}

/** The artifact's file when it is in the artifacts folder, else null. */
function artifactFile(artifact) {
  const safePath = path.resolve(artifact.path || '');
  return safePath.startsWith(ARTIFACTS_DIR + path.sep) ? safePath : null;
}

/**
 * The artifact as the archive takes it, read off the thread and a part at a
 * time: `{ data }`, its bytes, for a report stored as it is, or
 * `{ deflated, size, crc }` for one stored compressed (utils/reportFile.js).
 * Null for one outside the artifacts folder, missing or unreadable, and for
 * one that holds more than a file of a run does.
 */
async function readArtifact(artifact) {
  const file = artifactFile(artifact);
  if (!file) return null;
  try {
    return await reportFile.readReportForArchive(file, { maxBytes: MAX_RESULT_BYTES });
  } catch {
    return null;   // skip an unreadable artifact, keep the rest
  }
}

/**
 * How many files the archive to come holds at most: the reports that are
 * where they are kept and take something there, asked off the thread. A
 * report there that cannot be read is counted and left out of the file: it
 * is for a label, not a count to rely on.
 */
async function storedReports(listed) {
  const there = await Promise.all(listed.map(async ({ artifact }) => {
    const file = artifactFile(artifact);
    if (!file) return false;
    try {
      return (await fs.promises.stat(file)).size > 0;
    } catch {
      return false;   // not there: not in the file either
    }
  }));
  return there.filter(Boolean).length;
}

/** The connection a request came on. An answer has it as its own only once the answers before it on it have ended. */
const connectionOf = (res) => res.req?.socket || null;

/** True once nobody can be sent the answer: it was destroyed, or its request's connection has closed. */
const gone = (res) => Boolean(res.destroyed || connectionOf(res)?.destroyed);

/**
 * Cuts the answer: it is destroyed, and its connection with it. An answer
 * that has not its connection yet (`socket` is null) closes it when its turn
 * comes: Node gives a destroyed answer its connection all the same ('socket'),
 * and since Node 24.16 no longer closes it there by itself.
 */
function cut(res) {
  if (res.socket === null) res.once('socket', (socket) => socket.destroy());
  res.destroy();
}

/**
 * Resolves once the answer says `event`, is destroyed, or its request's
 * connection has closed. Every `idleMs`, `tookNothing()` is asked: true cuts
 * the connection and ends the wait there, since an answer that has not its
 * connection yet says nothing when it is destroyed (Node up to 24.15), or
 * says it a turn later (Node since 24.16).
 */
function waitOn(res, event, idleMs, tookNothing) {
  return new Promise((resolve) => {
    const connection = connectionOf(res);
    let timer = null;
    const done = () => {
      clearInterval(timer);
      res.off(event, done);
      res.off('close', done);
      connection?.off('close', done);
      resolve();
    };
    if (gone(res)) {
      resolve();
      return;
    }
    timer = setInterval(() => {
      if (!tookNothing()) return;
      cut(res);
      done();
    }, idleMs);
    res.once(event, done);
    res.once('close', done);
    connection?.once('close', done);
  });
}

/**
 * Resolves once the answer's buffer is empty again, or the client has gone.
 * Every `idleMs` what still waits is looked at: when no less waits than at
 * the look before, the reader took nothing and the connection is cut.
 */
function readerTook(res, idleMs) {
  let waiting = res.writableLength;
  return waitOn(res, 'drain', idleMs, () => {
    const now = res.writableLength;
    if (now < waiting) {
      waiting = now;
      return false;
    }
    logger.warn({ waiting: now, idleMs }, 'a batch\'s reports archive was cut: its reader took nothing');
    return true;
  });
}

/**
 * Resolves once the answer has its connection. One that follows another on
 * the same connection has none (`socket` is null) until that one has ended:
 * what is written to it meanwhile is kept whole in memory, so nothing is
 * read for it before. It waits `idleMs` at most, as for a reader.
 */
function turnCame(res, idleMs) {
  if (res.socket !== null) return Promise.resolve();
  return waitOn(res, 'socket', idleMs, () => {
    logger.warn({ idleMs }, 'a batch\'s reports archive was cut: its turn on its connection did not come');
    return true;
  });
}

/**
 * Writes `parts` to the answer, waiting while its buffer is full: an archive
 * is not held in memory for a client that reads slowly. false once the client
 * has gone.
 */
async function send(res, parts, idleMs) {
  for (const part of parts) {
    if (gone(res)) return false;
    if (res.write(part)) continue;
    await readerTook(res, idleMs);
  }
  return !gone(res);
}

function refuse(res, status, title, detail) {
  return res.status(status).json({ status, title, detail });
}

/**
 * One more report in the archive: false when the file cannot go on (answered
 * or cut here). `report` is what readArtifact() gave.
 */
async function addEntry(res, zip, name, report, { fileName, about, idleMs, begin }) {
  let parts;
  try {
    // Stored compressed: its bytes as they are. Else compressed off the
    // thread; the entry takes its place once that is done.
    parts = report.deflated
      ? zip.deflatedBytesEntry(name, report.deflated, report)
      : await zip.deflatedEntry(name, report.data);
  } catch (err) {
    if (!res.headersSent) {
      refuse(res, 500, 'Zip failed', 'Could not build the report archive.');
    } else {
      logger.warn({ err: err.message, entries: zip.entries }, 'a batch\'s reports archive was cut: the format cannot hold it');
      cut(res);
    }
    return false;
  }
  if (!res.headersSent) {
    res.status(200);
    res.setHeader('Content-Type', 'application/zip');
    begin(fileName);
    if (about > 0) res.setHeader(ENTRIES_HEADER, String(about));
  }
  return send(res, parts, idleMs);
}

/**
 * Whether the next report, of `run`, is read. A run the caller may no longer
 * read is left out while nothing was sent; once the file has started it cuts
 * the connection, so the download fails where it would have ended as an
 * archive missing reports.
 */
function stillRead(res, run, mayRead) {
  if (mayRead(run)) return true;
  if (res.headersSent) {
    logger.warn({ runId: run.id }, 'a batch\'s reports archive was cut: a run of it is no longer the caller\'s to read');
    cut(res);
  }
  return false;
}

// Why a batch has no report to send. The report files are part of a run's
// detail, kept for a time (#1243): once every run of the batch has lost its
// detail, the answer says so, with the day the last one went.
function noReportsText(runs) {
  const removed = runs.map((run) => removedAt(run)).filter(Boolean).sort((a, b) => a.localeCompare(b));
  if (removed.length === 0 || removed.length < runs.length) return 'No downloadable artifacts found for this batch yet.';
  return `The reports of this batch are no longer kept: the detail of its runs was removed on ${removed.at(-1).slice(0, 10)}. ${WHAT_STAYS}`;
}

async function archiveTo(res, runs, batchId, { mayRead, idleMs, begin }) {
  await turnCame(res, idleMs);
  if (gone(res)) return undefined;
  const zip = zipFile.zipWriter();
  const used = new Set();
  // The reports are listed first: the answer says how many files it holds at most.
  const listed = runs.flatMap((run) => all('SELECT id, type, filename, path FROM run_artifacts WHERE run_id = ?', [run.id])
    .map((artifact) => ({ run, artifact })));
  const head = { fileName: archiveName(runs, batchId), about: await storedReports(listed), idleMs, begin };
  for (const { run, artifact } of listed) {
    // The client went away: read nothing more for it.
    if (gone(res)) return undefined;
    if (!stillRead(res, run, mayRead)) {
      if (gone(res)) return undefined;
      continue;
    }
    const report = await readArtifact(artifact);
    if (report === null) continue;
    if (!(await addEntry(res, zip, entryName(run, artifact, used), report, head))) return undefined;
  }
  if (!zip.entries) return refuse(res, 404, 'No reports', noReportsText(runs));
  return res.end(zip.end());
}

/**
 * `begin(fileName)` is the caller's: it names the file in the answer and notes
 * the export (asDownload, helpers/exports.js, #1682). It is called once, when
 * the first report is about to be sent.
 */
async function sendBatchReports(res, runs, batchId, { mayRead = () => true, idleMs = IDLE_MS, begin } = {}) {
  if (typeof begin !== 'function') throw new TypeError('sendBatchReports: begin(fileName) is required');
  try {
    return await archiveTo(res, runs, batchId, { mayRead, idleMs, begin });
  } finally {
    // Whatever ended it, an error too: a file that started and was not closed
    // as a whole archive is cut, and nothing of it waits for a reader.
    if (res.headersSent && !res.writableEnded && !res.destroyed) cut(res);
  }
}

module.exports = { sendBatchReports, archivePlace, archiveName, entryName, ENTRIES_HEADER, IDLE_MS, ARCHIVES_AT_ONCE };
