// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * store.js — the simulator's memory.
 *
 * Offers and bookings are kept per scope, a scope being one client of one
 * provider. What a client stored, only that client reads back. Nothing is
 * written to disk.
 *
 * Memory is bounded three ways (#1464):
 *   - by number: each scope holds at most `limit` entries of a kind and drops
 *     its oldest to take a new one;
 *   - by size: each entry has a size in characters (its JSON text, unless the
 *     caller gives one). A scope keeps at most `maxCharsPerScope`, every kind
 *     together, and the store `maxChars`; the oldest entries of the scope go
 *     first, and for the store those of the scope that keeps the most;
 *   - by age: an entry older than the time to live is gone when next looked
 *     at, and removed by the next put of its scope or the next sweep().
 *
 * The entry just put is never the one dropped: a scope whose one entry is
 * over the ceiling keeps that entry. An entry that grows afterwards
 * (resize) past what its whole scope may keep is removed.
 */

// The size given to a value that has no JSON text (a cycle): never nothing.
const UNMEASURED = 4096;

/** The characters of a value's JSON text; of a text, its own length. */
function charsOf(value) {
  if (typeof value === 'string') return value.length;
  try {
    const text = JSON.stringify(value);
    return typeof text === 'string' ? text.length : 0;
  } catch {
    return UNMEASURED;
  }
}

function createStore({ limits, ttlMs, now = Date.now, maxCharsPerScope = Infinity, maxChars = Infinity }) {
  // kind → scope → Map(id → { value, at, size }), a Map keeping insertion order.
  const kinds = new Map(Object.keys(limits).map((kind) => [kind, new Map()]));
  // scope → the characters it keeps, every kind together.
  const used = new Map();
  let total = 0;

  function bucket(kind, scope, create) {
    const scopes = kinds.get(kind);
    if (!scopes) throw new Error(`unknown kind: ${kind}`);
    let entries = scopes.get(scope);
    if (!entries && create) {
      entries = new Map();
      scopes.set(scope, entries);
    }
    return entries;
  }

  function account(scope, change) {
    const left = (used.get(scope) || 0) + change;
    if (left > 0) used.set(scope, left);
    else used.delete(scope);
    total += change;
  }

  function drop(scope, entries, id) {
    const entry = entries.get(id);
    if (!entry) return;
    entries.delete(id);
    account(scope, -entry.size);
  }

  const expired = (entry) => now() - entry.at > ttlMs;

  // The entries of a scope past their time to live: each kind's oldest first.
  function dropExpired(scope) {
    for (const scopes of kinds.values()) {
      const entries = scopes.get(scope);
      if (!entries) continue;
      for (const [id, entry] of entries) {
        if (!expired(entry)) break;
        drop(scope, entries, id);
      }
    }
  }

  // Drop the oldest entry of a scope, any kind, but `kept`. False when there is none.
  function dropOldest(scope, kept) {
    let oldest = null;
    for (const scopes of kinds.values()) {
      const entries = scopes.get(scope);
      if (!entries) continue;
      for (const [id, entry] of entries) {
        if (entry === kept) continue;
        if (!oldest || entry.at < oldest.entry.at) oldest = { entries, id, entry };
        break;
      }
    }
    if (!oldest) return false;
    drop(scope, oldest.entries, oldest.id);
    return true;
  }

  function largestScope() {
    let largest = null;
    let most = -1;
    for (const [scope, chars] of used) {
      if (chars > most) {
        most = chars;
        largest = scope;
      }
    }
    return largest;
  }

  // Back under the ceilings: the scope's own first, then the store's.
  function trim(scope, kept) {
    while ((used.get(scope) || 0) > maxCharsPerScope) {
      if (!dropOldest(scope, kept)) break;
    }
    while (total > maxChars) {
      if (!dropOldest(largestScope(), kept)) break;
    }
  }

  function put(kind, scope, id, value, chars = charsOf(value)) {
    const entries = bucket(kind, scope, true);
    dropExpired(scope);
    drop(scope, entries, id);
    while (entries.size >= limits[kind]) drop(scope, entries, entries.keys().next().value);
    const entry = { value, at: now(), size: Math.max(0, Math.ceil(chars)) };
    entries.set(id, entry);
    account(scope, entry.size);
    trim(scope, entry);
  }

  function get(kind, scope, id) {
    const entries = bucket(kind, scope, false);
    const entry = entries?.get(id);
    if (!entry) return undefined;
    if (expired(entry)) {
      drop(scope, entries, id);
      return undefined;
    }
    return entry.value;
  }

  /** An entry that changed since it was put: its size counted again. */
  function resize(kind, scope, id, chars) {
    const entry = bucket(kind, scope, false)?.get(id);
    if (!entry) return;
    const size = Math.max(0, Math.ceil(chars === undefined ? charsOf(entry.value) : chars));
    account(scope, size - entry.size);
    entry.size = size;
    trim(scope, entry);
    // Grown past what its whole scope may keep: it goes too.
    if (size > maxCharsPerScope) remove(kind, scope, id);
  }

  // #776: a booking deleted before its confirmation.
  function remove(kind, scope, id) {
    const entries = bucket(kind, scope, false);
    if (entries) drop(scope, entries, id);
  }

  /** Remove every entry past its time to live, and the scopes left empty. */
  function sweep() {
    for (const scopes of kinds.values()) {
      for (const [scope, entries] of scopes) {
        for (const [id, entry] of entries) {
          if (!expired(entry)) break;
          drop(scope, entries, id);
        }
        if (entries.size === 0) scopes.delete(scope);
      }
    }
  }

  function count(kind) {
    let n = 0;
    for (const entries of kinds.get(kind).values()) n += entries.size;
    return n;
  }

  /** The characters kept: by a scope, or by the whole store. */
  const chars = (scope) => (scope === undefined ? total : used.get(scope) || 0);

  return { put, get, remove, resize, sweep, count, chars };
}

module.exports = { createStore, charsOf };
