// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * logParser.js — what one line of a run's output is
 *
 * The Bruno CLI and the collection's library print a run line by line.
 * inferLevel() gives a line its level, and a LogParser, one per run, follows
 * the lines in order and says of each which suite, request and scenario it
 * belongs to, its category, and the HTTP status it names. The runner stores
 * that with the line (worker/runner.js, followOutput()).
 *
 * It was part of runner.js until #1728 and moved as it was. It reads lines
 * and keeps the place it is at in the run: no database, no file, no process.
 */

const { INTRUSION_MARK } = require('../utils/intrusion');

// "at fn (file:line:col)" stack frame. The two alternatives are the two ways the
// function token can end, at a "(" inside it or at whitespace before the "(",
// so the pattern has one way to match a line instead of many.
const STACK_FRAME_WITH_PARENS = /^\s*at\s+(?:\S[^\s(]*\(|\S+\s+\().*:\d+:\d+\)\s*$/;

// Bruno CLI request row: "<folder>/<request name> (<status text>)", with either
// slash. The request name is everything up to the whitespace before the first
// "(", written so the pattern cannot backtrack over that whitespace.
const OFFER_OPTIONS_MARK = '🧭';

const FOLDER_REQUEST_ROW = /^([^()\\/]+)[\\/]([^()]*[^()\s]|\s)\s+\(([^)]+)\)/;

// #336 (v1.11.113): infer the actual log level from the line content
// instead of storing the literal stream name as the level. The
// dashboard's level filter (Info / Warn / Error) and the per-level
// CSS colouring rely on event.level — previously every Bruno line had
// level='stdout' so the filter was a no-op on Bruno output.
//
// Inference order:
//   1) explicit [LEVEL] tag from library-bruno emitters → that level
//   2) Bruno CLI native test markers (✓ pass / ✕ fail) → info / error
//   3) JS stack-trace shapes (AssertionError, "Error: ", "at /…:N:N") → error
//   4) Known harmless platform noise (OpenSSL warn-once) → warn
//   5) stderr stream with no other signal → error (Bruno emits real
//      failures there; "stderr" alone is not a useful level)
//   6) stdout stream with no other signal → info (sensible default —
//      keeps the level-filter working without spamming "debug")
function inferLevel(line, streamFallback) {
  // 1) explicit tag
  if (/\[ERROR]/i.test(line))                                 return 'error';
  if (/\[WARN(?:ING)?]/i.test(line))                          return 'warn';
  if (/\[INFO]/i.test(line))                                  return 'info';
  if (/\[DEBUG]/i.test(line))                                 return 'debug';
  // 2) Bruno CLI markers (assertion pass/fail rows in stdout)
  if (/^\s*✕\s/.test(line))                                   return 'error';
  if (/^\s*✓\s/.test(line))                                   return 'info';
  // 3) JS stack-trace shapes. The "Error:" MESSAGE line stays error —
  //    that's the content. The "at …" STACK FRAMES are demoted to debug
  //    (log-audit round 2): Bruno prints ~10 frames after every failed
  //    assertion (testCapture.js → @usebruno internals → node:vm), pure
  //    developer detail that tripled the visual size of each failure in
  //    the dashboard. They remain one debug-filter click away.
  if (/^\s*(?:Error|AssertionError|TypeError|ReferenceError):/i.test(line)) return 'error';
  if (STACK_FRAME_WITH_PARENS.test(line))                     return 'debug';
  if (/^\s*at\s+\/.*:\d+:\d+\s*$/.test(line))                 return 'debug';
  if (/^\s*at\s+Array\.forEach\b/.test(line))                 return 'debug';
  // 4) Known platform noise
  if (/Cannot open directory \/etc\/ssl\/certs/.test(line))   return 'warn';
  // 4b) Bruno CLI's own skip echo (one per request the smart run filter
  //     skips — e.g. the 6 vendor token requests at the top of every
  //     OSCAR run). Routine plumbing the tester doesn't act on → debug,
  //     matching the [DEBUG] tag on the library's own skip line.
  if (/\(request skipped via pre-request script\)\s*$/.test(line)) return 'debug';
  // 5/6) stream-based fallback
  return streamFallback;
}

// ── Log parser — classifies Bruno stdout lines into structured metadata ───────
//
// Also detects scenario boundary milestones and retry attempts so the report
// UI can render explicit section dividers rather than inferring them from the
// message text. Bruno library scripts emit lines like:
//   "⏭  Skipping to next scenario [2/8]: OTST_EXCH_SRCH_CRIT_1ADT_1LEG"
//   "▶  Starting scenario [1/8]: OTST_SALE_PATCH_SRCH_CRIT_1ADT_1LEG"
//   "⚠  No offers (attempt 2/3) — retrying..."
// We parse these and surface them as event_kind='scenario_*' / 'log' with
// attempt_index/attempt_total/scenario_name populated.
class LogParser {
  currentSuite = null;
  currentRequest = null;
  currentScenario = null;
  attemptIndex = null;
  attemptTotal = null;
  phase = 'setup';

  parse(line) {
    const trimmed = (line || '').trim();
    if (!trimmed) return {};

    let category = 'bruno';
    let httpStatus = null;
    let eventKind = 'log';

    // Scenario boundary detection — check before other patterns since these
    // lines can otherwise be misclassified as generic bruno output.
    // Match shape: "Skipping to next scenario [2/8]: OTST_FOO"
    const skipMatch = trimmed.match(/Skipping to next scenario\s*\[(\d+)\s*\/\s*(\d+)\]\s*:\s*([\w-]+)/i);
    const startMatch = !skipMatch && trimmed.match(/(?:Starting|Running)\s+scenario\s*\[(\d+)\s*\/\s*(\d+)\]\s*:\s*([\w-]+)/i);
    const endMatch = !skipMatch && !startMatch && trimmed.match(/scenario\s*\[(\d+)\s*\/\s*(\d+)\]\s*(?:completed|finished|done)\s*:\s*([\w-]+)/i);
    const attemptMatch = trimmed.match(/\(attempt\s+(\d+)\s*\/\s*(\d+)\)/i);

    if (skipMatch) {
      this.attemptIndex = Number.parseInt(skipMatch[1], 10);
      this.attemptTotal = Number.parseInt(skipMatch[2], 10);
      this.currentScenario = skipMatch[3];
      this.currentSuite = null;
      this.currentRequest = null;
      eventKind = 'scenario_skipped';
      category = 'system';
    } else if (startMatch) {
      this.attemptIndex = Number.parseInt(startMatch[1], 10);
      this.attemptTotal = Number.parseInt(startMatch[2], 10);
      this.currentScenario = startMatch[3];
      this.currentSuite = null;
      this.currentRequest = null;
      this.phase = 'execution';
      eventKind = 'scenario_start';
      category = 'system';
    } else if (endMatch) {
      this.currentScenario = endMatch[3] || this.currentScenario;
      eventKind = 'scenario_end';
      category = 'system';
    } else if (attemptMatch) {
      // Retry marker on a scenario that was started earlier. We stamp the
      // attempt number onto this line AND every subsequent line until the
      // next attempt/scenario change, so the UI can group retries.
      this.attemptIndex = Number.parseInt(attemptMatch[1], 10);
      this.attemptTotal = Number.parseInt(attemptMatch[2], 10);
      eventKind = 'scenario_retry';
      category = 'system';
    }

    // Standard line classification (only if not already classified as milestone)
    if (eventKind === 'log') {
      // #353: two guards keep the folder/request matcher from eating library
      // output, which created garbage per-area sections in the dashboard:
      //  - a line carrying an explicit [LEVEL] tag is library narration
      //    ("[DEBUG] 📊 Report updated → /app/…/report.html (39 assertions)"
      //    matches the text/text-(parens) shape), never a Bruno CLI row;
      //  - assertion rows are checked FIRST and include ✕ (U+2715 — what the
      //    Bruno CLI actually prints, distinct from ✗): "✕ GET
      //    /passenger-categories → … (HTTP 501 …)" also matches that shape.
      const hasLevelTag = /^\[(DEBUG|INFO|WARN(?:ING)?|ERROR)\]/i.test(trimmed);
      const isAssertionRow = /^\s*[✓✔✗✕×]/.test(trimmed) || /^\s*(pass|fail)\b/i.test(trimmed);
      // #355: the library's token-skip line fires in the PRE-request script —
      // BEFORE the Bruno CLI row that normally opens the 00-Access Token
      // suite — so the FIRST one (benerail) landed in the Runner section.
      // The line's home is known by construction (the token folder name is
      // fixed in the collection).
      if (/Skipping \[[^\]]*access token\]/i.test(trimmed)) {
        this.currentSuite = '00-Access Token';
        this.currentRequest = null;
      }
      // Bruno CLI prints request execution lines like:
      //   "01-System Infos Requests\00. GET System Version Check (404 Not Found) - 302 ms"
      const folderReqMatch = !hasLevelTag && !isAssertionRow
        && trimmed.match(FOLDER_REQUEST_ROW);
      if (isAssertionRow) {
        category = 'assertion';
      } else if (folderReqMatch) {
        this.currentSuite   = folderReqMatch[1].trim();
        this.currentRequest = folderReqMatch[2].trim();
        this.phase = 'execution';
        category = 'system';
        const httpInParen = folderReqMatch[3].match(/\b([1-5]\d{2})\b/);
        if (httpInParen) httpStatus = Number.parseInt(httpInParen[1], 10);
      } else if (/^Running Folder\s+/i.test(trimmed)) {
        this.currentSuite = trimmed.replace(/^Running Folder\s+/i, '').trim();
        this.currentRequest = null;
        this.phase = 'execution';
        category = 'system';
      } else if (/^Running Request\s+/i.test(trimmed)) {
        this.currentRequest = trimmed.replace(/^Running Request\s+/i, '').trim();
        category = 'system';
      } else if (/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+https?:\/\//i.test(trimmed)) {
        category = 'http';
        const m = trimmed.match(/\b([1-5]\d{2})\b/);
        if (m) httpStatus = Number.parseInt(m[1], 10);
      } else if (/^\[runner\]/i.test(trimmed)) {
        category = 'system';
      } else if (trimmed.includes(INTRUSION_MARK)) {
        // The collection met an answer meant to attack OSCAR (utils/intrusion.js).
        category = 'intrusion';
      } else if (hasLevelTag && trimmed.includes(OFFER_OPTIONS_MARK)) {
        // #227 part 3: the offer request options report, read back by the
        // Report Builder (utils/offerOptionReport.js) through this category.
        category = 'offer_options';
      } else if (/401|token|auth|oauth|login/i.test(trimmed)) {
        category = 'auth';
        const m = trimmed.match(/\b(401)\b/);
        if (m) httpStatus = 401;
      }
    }

    // Phase detection
    if (/mergeReport|reportGenerator|Report written/i.test(trimmed)) {
      this.phase = 'reporting';
    }

    return {
      category,
      phase: this.phase,
      suite_name: this.currentSuite,
      request_name: this.currentRequest,
      http_status: httpStatus,
      event_kind: eventKind,
      attempt_index: this.attemptIndex,
      attempt_total: this.attemptTotal,
      scenario_name: this.currentScenario,
    };
  }
}

module.exports = { LogParser, inferLevel };
