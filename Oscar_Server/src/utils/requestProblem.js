// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * requestProblem.js — what is kept of the problem an answer carries, beside
 * its request (#1243).
 *
 * The reports group a failure by the problem code of the answer, and a
 * suggested finding quotes the problem's title and detail. All three were
 * read from the answer's body each time. The body is a run's detail, kept
 * for a time; the three are part of its result, kept without a limit. So
 * they are written beside the request, in two columns of run_requests:
 *
 *   problem_code  the code as problemOf() gives it; '' when the answer names
 *                 none; NULL while nothing was written (a request stored
 *                 before the columns: its body still says it);
 *   problem_text  the title and the detail as JSON, encrypted by the caller
 *                 as the body was; NULL when the answer has neither.
 *
 * They are written when a run's results are stored
 * (reports/structureResults.js) and, for a run stored before, by the pass
 * that removes its detail (worker/runDetailRetention.js), before the body
 * goes. A reader takes the columns first and the body only where the code is
 * NULL: both give what problemOf() gave of the body.
 *
 * Pure: no database, no encryption.
 */

const { problemOf } = require('./findingSuggestions');

/**
 * The two values to keep for an answer's stored text: { code, text }. `text`
 * is to be encrypted by the caller, and is null when there is no title and
 * no detail.
 */
function keptProblemOf(bodyText) {
  const problem = problemOf(bodyText);
  if (!problem) return { code: '', text: null };
  const title = problem.title || null;
  const detail = problem.detail || null;
  return { code: problem.code || '', text: title || detail ? JSON.stringify({ title, detail }) : null };
}

/**
 * The problem from the two kept values (`text` already decrypted, or null):
 * { code, title, detail }, or null when the answer carried none. What the
 * readers took of problemOf(): each member is null when it has no text.
 */
function problemFromKept(code, text) {
  let rest = null;
  if (text) {
    try { rest = JSON.parse(text); } catch { rest = null; }
  }
  const title = typeof rest?.title === 'string' && rest.title ? rest.title : null;
  const detail = typeof rest?.detail === 'string' && rest.detail ? rest.detail : null;
  if (!code && !title && !detail) return null;
  return { code: code || null, title, detail };
}

module.exports = { keptProblemOf, problemFromKept };
