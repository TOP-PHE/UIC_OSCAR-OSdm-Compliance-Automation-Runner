// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * auditTrailCommand.js — the audit trail for a command that opens the
 * database alone (src/cli), without loading the server (#1669).
 *
 * Such a command writes its line as the server does, tied, when it has the
 * server's ENCRYPTION_KEY: it does in the server's container, where the key
 * is in the environment or in the file the environment names. Without the
 * key, or on a database the server has not opened since the trail exists,
 * the line is written as before; on a database that has a trail, the next
 * check then names it as a line that is not tied.
 */

const C = require('./auditChain');
const Store = require('./auditTrailStore');
const { loadSecretFiles } = require('./secretFiles');

/** The database of a command (a DatabaseSync) as the trail's store. */
function storeOf(db) {
  return {
    get: (sql, params = []) => db.prepare(sql).get(...params),
    all: (sql, params = []) => db.prepare(sql).all(...params),
    run: (sql, params = []) => db.prepare(sql).run(...params),
  };
}

/** The trail's key from the environment of the command, or null when it has none. */
function keyOrNull(env = process.env) {
  try {
    if (!env.ENCRYPTION_KEY) loadSecretFiles(env);
    return C.keyFrom(env.ENCRYPTION_KEY);
  } catch {
    return null;
  }
}

/** True when the database has the trail's tables (migration 74). */
function hasTrail(db) {
  return db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name IN ('audit_chain', 'audit_chain_head')").get().n === 2;
}

const PLAIN_LINE = `INSERT INTO auth_events (user_id, company_id, email, event_type, ip, user_agent, created_at)
  VALUES (?, ?, ?, ?, ?, ?, datetime('now'))`;

/**
 * Writes a line of the audit trail from a command. Answers { tied, trail }:
 * `tied` is false when the line could not be tied (no key here, or no trail
 * in this database), `trail` says whether the database has one.
 */
function writeLineAlone(db, line, { env = process.env } = {}) {
  const trail = hasTrail(db);
  const key = trail ? keyOrNull(env) : null;
  if (key) {
    Store.writeLine(storeOf(db), key, line);
    return { tied: true, trail };
  }
  db.prepare(PLAIN_LINE).run(line.userId ?? null, line.companyId ?? null, line.email ?? null, String(line.eventType), line.ip ?? null, line.userAgent ?? null);
  return { tied: false, trail };
}

module.exports = { storeOf, keyOrNull, hasTrail, writeLineAlone };
