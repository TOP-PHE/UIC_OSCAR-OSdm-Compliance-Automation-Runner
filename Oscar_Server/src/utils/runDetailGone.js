// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * runDetailGone.js — what a route that shows a run's detail says once the
 * detail is no longer kept (#1243, worker/runDetailRetention.js).
 *
 * A run's detail (the bodies and headers of its requests and answers, its
 * log, its report files) is kept for a time; `runs.detail_removed_at` says
 * since when it is gone. A route that shows it then answers these words in
 * place of an empty page, with the status it had before for "not there", and
 * `detail_removed_at` so that a page or a client can tell.
 *
 * Pure.
 */

const WHAT_STAYS = "A run's detail (the bodies and headers of its requests and answers, its log, its report files) is kept for a time. Its result stays: its checks, their failure texts and its warnings.";

/** Since when this run's detail is gone (the stored date), or null while it is kept. */
function removedAt(run) {
  const at = run?.detail_removed_at;
  return typeof at === 'string' && at !== '' ? at : null;
}

/** The day of that date, as text: 2026-12-28. */
const dayOf = (at) => String(at).slice(0, 10);

/** The sentence, for a run whose detail is gone. `which` names the run where two are in play ("run A"). */
function goneTitle(run, which = 'this run') {
  return `The detail of ${which} is no longer kept (removed on ${dayOf(removedAt(run))}).`;
}

/** The body of an answer that says so, with the status the route gives. */
function goneProblem(status, run, which) {
  return { status, title: goneTitle(run, which), detail: WHAT_STAYS, detail_removed_at: removedAt(run) };
}

module.exports = { removedAt, goneTitle, goneProblem, WHAT_STAYS };
