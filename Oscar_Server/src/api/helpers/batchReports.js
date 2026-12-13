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
 * archive and sent before the next is read. The archive is the one of before,
 * byte for byte; it comes without a Content-Length, since its size is not
 * known when it starts.
 *
 *   sendBatchReports(res, runs, batchId)
 *     `runs`: the runs of the batch the caller may see, in the batch's order
 *     ({ id, scenario_code, env_name_used, queued_at, started_at }). The
 *     route has checked who asks. Answers 404 when no report can be read,
 *     500 when the first cannot be put in an archive, else 200 and the file.
 *
 * Nothing is answered once the file has started but the file: an entry the
 * format cannot hold (the 65,536th, or past 4 GB) cuts the connection, so the
 * download fails where it would have ended as an archive missing reports.
 */

const path = require('node:path');
const { all } = require('../../db/db');
const atRest = require('../../utils/at-rest');
const zipFile = require('../../utils/zip');
const logger = require('../../utils/logger');

const ARTIFACTS_DIR = path.resolve(__dirname, '../../../data/artifacts');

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

/** The artifact's bytes, read off the thread; null for one outside the artifacts folder, missing or unreadable. */
async function readArtifact(artifact) {
  const safePath = path.resolve(artifact.path || '');
  if (!safePath.startsWith(ARTIFACTS_DIR + path.sep)) return null;
  try {
    return await atRest.decryptFromFileAsync(safePath);
  } catch {
    return null;   // skip an unreadable artifact, keep the rest
  }
}

/**
 * Writes `parts` to the answer, waiting while its buffer is full: an archive
 * is not held in memory for a client that reads slowly. false once the client
 * has gone.
 */
async function send(res, parts) {
  for (const part of parts) {
    if (res.destroyed) return false;
    if (res.write(part)) continue;
    await new Promise((resolve) => {
      const done = () => { res.off('drain', done); res.off('close', done); resolve(); };
      res.once('drain', done);
      res.once('close', done);
    });
  }
  return !res.destroyed;
}

function refuse(res, status, title, detail) {
  return res.status(status).json({ status, title, detail });
}

/** One more report in the archive: false when the file cannot go on (answered or cut here). */
async function addEntry(res, zip, name, data, fileName) {
  let parts;
  try {
    parts = zip.entry(name, data);
  } catch (err) {
    if (!res.headersSent) {
      refuse(res, 500, 'Zip failed', 'Could not build the report archive.');
    } else {
      logger.warn({ err: err.message, entries: zip.entries }, 'a batch\'s reports archive was cut: the format cannot hold it');
      res.destroy();
    }
    return false;
  }
  if (!res.headersSent) {
    res.status(200);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
  }
  return send(res, parts);
}

async function sendBatchReports(res, runs, batchId) {
  const zip = zipFile.zipWriter();
  const fileName = archiveName(runs, batchId);
  const used = new Set();
  for (const run of runs) {
    const artifacts = all('SELECT id, type, filename, path FROM run_artifacts WHERE run_id = ?', [run.id]);
    for (const artifact of artifacts) {
      // The client went away: read nothing more for it.
      if (res.destroyed) return undefined;
      const data = await readArtifact(artifact);
      if (data === null) continue;
      if (!(await addEntry(res, zip, entryName(run, artifact, used), data, fileName))) return undefined;
    }
  }
  if (!zip.entries) return refuse(res, 404, 'No reports', 'No downloadable artifacts found for this batch yet.');
  return res.end(zip.end());
}

module.exports = { sendBatchReports, archiveName, entryName };
