// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * placesCache.js — the stop places a company's provider lists (#450), as the
 * lookup of Test Config reads them (#1462).
 *
 * The list comes from the provider, and the lookup is asked at each keystroke:
 *  - what is cached is bounded: so many places, an id, a name and a type of
 *    so many characters, and so many characters in all (createCollector());
 *  - the stored list is read and parsed once per version, then kept with its
 *    names and ids in lower case, for a few companies (indexFor()). A lookup
 *    reads no JSON;
 *  - a stored list larger than a refresh can make (one kept before these
 *    bounds) is not parsed: the lookup says it has to be refreshed.
 *
 * Pure but for the few lists it keeps.
 */

const MAX_PLACES = 100000;
const MAX_ID = 200;
const MAX_NAME = 200;
const MAX_TYPE = 40;
// Of the stored JSON, in characters: a national list of stop places is 2 to 5 MB.
const MAX_CHARS = 8 * 1024 * 1024;
const PER_PLACE = 40;            // the JSON around the three values
const KEPT = 4;                  // companies whose list is kept parsed
const MAX_LIMIT = 50;

/**
 * Normalize an OSDM Place/StopPlace to the compact shape we cache and search.
 * OSDM: Place = { objectType, id (URN), ... }; StopPlace adds required name.
 * Falls back to id when a place carries no name (non-StopPlace subtypes). An
 * id longer than any reference is not one: the place is left out.
 */
function normalizePlace(p) {
  if (!p || typeof p !== 'object' || !p.id) return null;
  const id = String(p.id);
  if (id.length > MAX_ID) return null;
  const name = (typeof p.name === 'string' && p.name.trim()) ? p.name.trim().slice(0, MAX_NAME) : id;
  return { id, name, objectType: p.objectType ? String(p.objectType).slice(0, MAX_TYPE) : '' };
}

/**
 * Gathers the places of a download, each once, within the bounds.
 * add(raw) answers true for a place taken; full() says which bound stopped
 * the gathering ('places', 'size'), or null.
 */
function createCollector({ maxPlaces = MAX_PLACES, maxChars = MAX_CHARS } = {}) {
  const seen = new Map();
  let chars = 0;
  let stopped = null;
  return {
    add(raw) {
      if (stopped) return false;
      const place = normalizePlace(raw);
      if (!place || seen.has(place.id)) return false;
      const size = place.id.length + place.name.length + place.objectType.length + PER_PLACE;
      if (chars + size > maxChars) { stopped = 'size'; return false; }
      seen.set(place.id, place);
      chars += size;
      if (seen.size >= maxPlaces) stopped = 'places';
      return true;
    },
    full: () => stopped,
    list: () => Array.from(seen.values()),
  };
}

const kept = new Map();   // companyId → { version, places, names, ids, tooLarge }

/**
 * The company's list, ready to search. `version` names the stored list (its
 * cached_at); `readJson()` gives its text and is called only when that
 * version is not the one kept.
 */
function indexFor(companyId, version, readJson) {
  const hit = kept.get(companyId);
  if (hit && hit.version === version) {
    kept.delete(companyId);
    kept.set(companyId, hit);
    return hit;
  }
  const entry = { version, places: [], names: [], ids: [], tooLarge: false };
  const text = readJson();
  if (typeof text === 'string' && text.length > 2 * MAX_CHARS) {
    entry.tooLarge = true;
  } else {
    let parsed = [];
    try { parsed = JSON.parse(text) || []; } catch { parsed = []; }
    entry.places = (Array.isArray(parsed) ? parsed : []).filter((p) => p && typeof p === 'object');
    entry.names = entry.places.map((p) => String(p.name || '').toLowerCase());
    entry.ids = entry.places.map((p) => String(p.id || '').toLowerCase());
  }
  kept.set(companyId, entry);
  while (kept.size > KEPT) kept.delete(kept.keys().next().value);
  return entry;
}

/** Forgets a company's kept list (its cache was written again), or all. */
function forget(companyId) {
  if (companyId === undefined) kept.clear(); else kept.delete(companyId);
}

/**
 * The places matching `q` (lower case, not empty), best first: a name that
 * starts with it, then a name that holds it, then an id that holds it; within
 * each, the earliest position, then the name. At most `limit` (1 to 50).
 */
function search(index, q, limit) {
  const most = Math.min(Math.max(Number.isInteger(limit) ? limit : 20, 1), MAX_LIMIT);
  const ranks = [[], [], []];
  for (let i = 0; i < index.places.length; i++) {
    const hit = hitAt(index, i, q);
    if (hit) ranks[hit.rank].push({ p: index.places[i], pos: hit.pos });
  }
  const found = [];
  for (const rank of ranks) {
    if (found.length >= most) break;
    rank.sort(byPositionThenName);
    found.push(...rank.slice(0, most - found.length).map((hit) => hit.p));
  }
  return found;
}

// Where `q` is found in the place at `i`: its rank (0 a name that starts with
// it, 1 a name that holds it, 2 an id that holds it) and its position there;
// null when neither holds it. The id is looked at only when the name has not.
function hitAt(index, i, q) {
  const inName = index.names[i].indexOf(q);
  if (inName === 0) return { rank: 0, pos: 0 };
  if (inName > 0) return { rank: 1, pos: inName };
  const inId = index.ids[i].indexOf(q);
  return inId === -1 ? null : { rank: 2, pos: inId };
}

const byPositionThenName = (a, b) => (a.pos - b.pos) || String(a.p.name).localeCompare(String(b.p.name));

module.exports = { normalizePlace, createCollector, indexFor, forget, search, MAX_PLACES, MAX_ID, MAX_NAME, MAX_TYPE, MAX_CHARS, KEPT, MAX_LIMIT };
