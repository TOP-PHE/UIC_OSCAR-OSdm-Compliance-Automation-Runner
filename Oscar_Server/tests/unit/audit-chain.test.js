// Copyright [2026] [International Union of Railways (UIC)]
//
//    Licensed under the Apache License, Version 2.0 (the "License");
//    you may not use this file except in compliance with the License.
//    You may obtain a copy of the License at
//        http://www.apache.org/licenses/LICENSE-2.0

'use strict';

/**
 * audit-chain.test.js — #1669: how the lines of the audit trail are tied
 * (src/utils/auditChain.js, pure). A trail is built here in memory, as the
 * store builds it in the database, then changed one way at a time: each
 * change must be named by walk() and end(), and a trail left alone must
 * hold.
 */

const C = require('../../src/utils/auditChain');

const KEY = C.keyFrom('0123456789abcdef'.repeat(4));
const OTHER_KEY = C.keyFrom('fedcba9876543210'.repeat(4));

const lineOf = (id, more = {}) => ({
  id, user_id: `user-${id % 3}`, company_id: `company-${id % 2}`, email: `person${id}@example.org`,
  event_type: `login_success:${id}`, ip: `192.0.2.${id}`, user_agent: 'Firefox/Linux', created_at: `2026-12-23 10:00:${String(id % 60).padStart(2, '0')}`,
  ...more,
});

/**
 * A trail of `count` lines after `before` lines it does not cover:
 * { head, entries, lines } as the database would hold them.
 */
function trailOf(count, { before = 0, key = KEY } = {}) {
  let head = C.headAtStart(key, { baseEventId: before, lastSeq: 0, startedAt: '2026-12-23 10:00:00' });
  const entries = [];
  const lines = [];
  for (let i = 1; i <= count; i += 1) {
    const line = lineOf(before + i);
    const entry = C.entryFor(key, C.placeOf(key, head, entries.at(-1) || null), line);
    head = C.headAfter(key, head, entry);
    entries.push(entry);
    lines.push(line);
  }
  return { head, entries, lines };
}

// The rows a check reads: each entry with the line it names.
function rowsOf({ entries, lines }) {
  const byId = new Map(lines.map((line) => [line.id, line]));
  return entries.map((entry) => {
    const line = byId.get(entry.event_id);
    return { ...entry, line_id: line ? line.id : null, ...(line ? { user_id: line.user_id, company_id: line.company_id, email: line.email, event_type: line.event_type, ip: line.ip, user_agent: line.user_agent, created_at: line.created_at } : {}) };
  });
}

function checked(trail, { seen = 0, untied = null, key = KEY } = {}) {
  const state = C.walk(key, C.begin(trail.head.start_seq), rowsOf(trail));
  return C.end(key, state, { head: trail.head, untied, seen });
}

const copyOf = (trail) => structuredClone(trail);

describe('the key', () => {
  test('it is derived from 64 hex characters, and from nothing else', () => {
    expect(KEY).toHaveLength(32);
    for (const wrong of [undefined, null, '', 'abc', 'g'.repeat(64), 'a'.repeat(63), 'a'.repeat(65), 12]) {
      expect(() => C.keyFrom(wrong)).toThrow(/64 hex characters/);
    }
  });

  test('it is not the encryption key itself, and another key ties nothing alike', () => {
    expect(KEY.toString('hex')).not.toBe('0123456789abcdef'.repeat(4));
    expect(KEY.equals(OTHER_KEY)).toBe(false);
    const line = lineOf(1);
    expect(C.entryFor(KEY, { seq: 1, previous: C.START }, line).chain_hash)
      .not.toBe(C.entryFor(OTHER_KEY, { seq: 1, previous: C.START }, line).chain_hash);
  });
});

describe('a trail left alone', () => {
  test('holds, whatever its length and whatever came before it', () => {
    for (const [count, before] of [[0, 0], [1, 0], [2, 7], [40, 0], [40, 5000]]) {
      const state = checked(trailOf(count, { before }));
      expect([count, before, state.breaks, state.first]).toEqual([count, before, 0, null]);
      expect(state.entries).toBe(count);
      expect(state.lastSeq).toBe(count);
    }
  });

  test('its entries are numbered from 1, each tied to the one before', () => {
    const { entries, head } = trailOf(5);
    expect(entries.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5]);
    expect(new Set(entries.map((e) => e.chain_hash)).size).toBe(5);
    expect(head.seq).toBe(5);
    expect(head.chain_hash).toBe(entries[4].chain_hash);
    expect(C.headHolds(KEY, head)).toBe(true);
  });

  test('read with another key, nothing of it holds', () => {
    const trail = trailOf(4);
    expect(C.headHolds(OTHER_KEY, trail.head)).toBe(false);
    const state = C.walk(OTHER_KEY, C.begin(1), rowsOf(trail));
    expect(state.kinds).toEqual({ entry_changed: 4, line_changed: 4 });
  });

  test('two lines that say the same are still two entries', () => {
    const key = KEY;
    const a = C.entryFor(key, { seq: 1, previous: C.START }, lineOf(1, { email: 'same@example.org', event_type: 'x' }));
    const b = C.entryFor(key, { seq: 2, previous: a.chain_hash }, lineOf(2, { email: 'same@example.org', event_type: 'x', created_at: lineOf(1).created_at, ip: lineOf(1).ip }));
    expect(a.line_hash).not.toBe(b.line_hash);
  });
});

describe('a line that is changed', () => {
  const COLUMNS = { email: 'other@example.org', event_type: 'login_failed', ip: '198.51.100.9', user_agent: 'curl', created_at: '2020-01-01 00:00:00' };

  test.each(Object.entries(COLUMNS))('its %s', (column, value) => {
    const trail = trailOf(6);
    trail.lines[2][column] = value;
    const state = checked(trail);
    expect(state.kinds).toEqual({ line_changed: 1 });
    expect(state.first).toEqual({ kind: 'line_changed', seq: 3, eventId: 3, at: trail.lines[2].created_at });
  });

  test.each(['email', 'ip', 'user_agent'])('its %s taken out', (column) => {
    const trail = trailOf(6);
    trail.lines[4][column] = null;
    expect(checked(trail).kinds).toEqual({ line_changed: 1 });
  });

  test('an empty value is not no value', () => {
    const line = lineOf(1, { email: null });
    const entry = C.entryFor(KEY, { seq: 1, previous: C.START }, line);
    const row = { ...entry, line_id: 1, ...line, email: '' };
    expect(C.walk(KEY, C.begin(1), [row]).kinds).toEqual({ line_changed: 1 });
  });

  test('a value moved from one column to the next is a change', () => {
    const line = lineOf(1, { email: 'a', event_type: 'b' });
    const entry = C.entryFor(KEY, { seq: 1, previous: C.START }, line);
    const row = { ...entry, line_id: 1, ...line, email: 'a","b', event_type: '' };
    expect(C.walk(KEY, C.begin(1), [row]).kinds).toEqual({ line_changed: 1 });
  });
});

describe('the account and the company a line names', () => {
  test.each(['user_id', 'company_id'])('%s cut, as the server cuts it at a deletion, is accepted', (column) => {
    const trail = trailOf(6);
    for (const line of trail.lines) line[column] = null;
    expect(checked(trail).breaks).toBe(0);
  });

  test.each(['user_id', 'company_id'])('%s pointed at another is a change', (column) => {
    const trail = trailOf(6);
    trail.lines[1][column] = 'someone-else';
    const state = checked(trail);
    expect(state.kinds).toEqual({ line_changed: 1 });
    expect(state.first.seq).toBe(2);
  });

  test.each(['user_id', 'company_id'])('%s given to a line written without one is a change', (column) => {
    const line = lineOf(1, { [column]: null });
    const entry = C.entryFor(KEY, { seq: 1, previous: C.START }, line);
    const row = { ...entry, line_id: 1, ...line, [column]: 'made-up' };
    expect(C.walk(KEY, C.begin(1), [row]).kinds).toEqual({ line_changed: 1 });
  });

  test.each(['user_hash', 'company_hash'])('the %s of an entry is part of what the line says, even once the link is cut', (column) => {
    const trail = trailOf(4);
    for (const line of trail.lines) { line.user_id = null; line.company_id = null; }
    trail.entries[1][column] = trail.entries[2][column];
    const state = checked(trail);
    expect(state.kinds).toEqual({ line_changed: 1 });
    expect(state.first.seq).toBe(2);
  });

  test('the link of one line does not fit another line', () => {
    expect(C.linkHash(KEY, 1, 'user', 'u')).not.toBe(C.linkHash(KEY, 2, 'user', 'u'));
    expect(C.linkHash(KEY, 1, 'user', 'u')).not.toBe(C.linkHash(KEY, 1, 'company', 'u'));
    const trail = trailOf(3);
    [trail.entries[0].user_hash, trail.entries[1].user_hash] = [trail.entries[1].user_hash, trail.entries[0].user_hash];
    expect(checked(trail).kinds).toEqual({ line_changed: 2 });
  });
});

describe('lines and entries that are removed, added or moved', () => {
  test('a line removed, its entry left', () => {
    const trail = trailOf(6);
    trail.lines.splice(3, 1);
    const state = checked(trail);
    expect(state.kinds).toEqual({ line_removed: 1 });
    expect(state.first).toEqual({ kind: 'line_removed', seq: 4, eventId: 4, at: null });
  });

  test('a line removed with its entry', () => {
    const trail = trailOf(6);
    trail.lines.splice(3, 1);
    trail.entries.splice(3, 1);
    const state = checked(trail);
    expect(state.kinds).toEqual({ entry_missing: 1 });
    expect(state.first).toEqual({ kind: 'entry_missing', seq: 4, eventId: null, at: null });
  });

  test('several in a row count each', () => {
    const trail = trailOf(9);
    trail.lines.splice(2, 4);
    trail.entries.splice(2, 4);
    expect(checked(trail).kinds).toEqual({ entry_missing: 4 });
  });

  test('the first lines removed with their entries', () => {
    const trail = trailOf(6);
    trail.lines.splice(0, 2);
    trail.entries.splice(0, 2);
    const state = checked(trail);
    expect(state.kinds).toEqual({ entry_missing: 2 });
    expect(state.first.seq).toBe(1);
  });

  test('an entry renumbered to close the gap does not fit', () => {
    const trail = trailOf(6);
    trail.lines.splice(3, 1);
    trail.entries.splice(3, 1);
    trail.entries[3].seq = 4;
    trail.entries[4].seq = 5;
    const state = checked(trail);
    expect(state.kinds.entry_changed).toBe(2);
    expect(state.kinds.end_removed).toBe(1);
  });

  test('an entry pointed at another line', () => {
    const trail = trailOf(6);
    trail.entries[2].event_id = 5;
    const state = checked(trail);
    expect(state.kinds.entry_changed).toBe(1);
    expect(state.first.seq).toBe(3);
  });

  test('two entries that change places', () => {
    const trail = trailOf(6);
    const [a, b] = [trail.entries[1], trail.entries[2]];
    trail.entries[1] = { ...b, seq: 2 };
    trail.entries[2] = { ...a, seq: 3 };
    expect(checked(trail).kinds.entry_changed).toBeGreaterThanOrEqual(2);
  });

  test.each(['line_hash', 'chain_hash', 'user_hash', 'company_hash'])('an entry whose %s is changed', (column) => {
    const trail = trailOf(6);
    trail.entries[2][column] = trail.entries[4][column];
    const state = checked(trail);
    expect(state.breaks).toBeGreaterThan(0);
    expect(state.first.seq).toBe(3);
  });

  test('a line added with an entry made without the key', () => {
    const trail = trailOf(4);
    const forged = lineOf(5);
    trail.lines.push(forged);
    trail.entries.push(C.entryFor(OTHER_KEY, { seq: 5, previous: trail.entries[3].chain_hash }, forged));
    const state = checked(trail);
    expect(state.kinds.entry_changed).toBe(1);
    expect(state.kinds.line_changed).toBe(1);
    expect(state.first.seq).toBe(5);
  });

  test('lines without an entry are counted, and the first is named', () => {
    const state = checked(trailOf(4), { untied: { count: 3, firstId: 9, firstAt: '2026-12-24 08:00:00' } });
    expect(state.kinds).toEqual({ line_not_tied: 3 });
    expect(state.first).toEqual({ kind: 'line_not_tied', seq: null, eventId: 9, at: '2026-12-24 08:00:00' });
  });
});

describe('an entry is tied to the one before it', () => {
  // Two histories of one trail: the same first three lines, then lines that
  // differ. Each entry of either was made by the server.
  function histories() {
    const first = trailOf(6);
    const second = { head: null, entries: first.entries.slice(0, 3), lines: first.lines.slice(0, 3) };
    let head = { ...first.head, seq: 3, chain_hash: first.entries[2].chain_hash };
    head = { ...head, mac: C.headMac(KEY, head) };
    for (let i = 4; i <= 6; i += 1) {
      const line = lineOf(i, { email: `other${i}@example.org`, event_type: `other:${i}` });
      const entry = C.entryFor(KEY, C.placeOf(KEY, head, second.entries.at(-1)), line);
      head = C.headAfter(KEY, head, entry);
      second.entries.push(entry);
      second.lines.push(line);
    }
    second.head = head;
    return { first, second };
  }

  test('each history holds by itself', () => {
    const { first, second } = histories();
    expect(checked(first).breaks).toBe(0);
    expect(checked(second).breaks).toBe(0);
    expect(second.entries[3].chain_hash).not.toBe(first.entries[3].chain_hash);
  });

  test('a line and its entry taken from the other history, at the same place, break the tie of the entry after', () => {
    const { first, second } = histories();
    second.entries[3] = first.entries[3];
    second.lines[3] = first.lines[3];
    const state = checked(second);
    expect(state.kinds).toEqual({ entry_changed: 1 });
    expect(state.first).toMatchObject({ kind: 'entry_changed', seq: 5 });
  });

  test('what a line of the other history says, put under the tie of this one, does not fit it', () => {
    const { first, second } = histories();
    const kept = second.entries[3].chain_hash;
    second.entries[3] = { ...first.entries[3], chain_hash: kept };
    second.lines[3] = first.lines[3];
    const state = checked(second);
    expect(state.kinds).toEqual({ entry_changed: 1 });
    expect(state.first).toMatchObject({ kind: 'entry_changed', seq: 4 });
  });

  test('the last one taken from the other history does not fit the record of the end', () => {
    const { first, second } = histories();
    second.entries[5] = first.entries[5];
    second.lines[5] = first.lines[5];
    const state = checked(second);
    expect(state.kinds).toEqual({ entry_changed: 1, end_differs: 1 });
  });

  test('the tie of an entry depends on every entry before it', () => {
    const plain = trailOf(6);
    const other = trailOf(6);
    other.lines[0].email = 'changed@example.org';
    const rebuilt = [];
    let head = C.headAtStart(KEY, { baseEventId: 0, lastSeq: 0, startedAt: '2026-12-23 10:00:00' });
    for (const line of other.lines) {
      const entry = C.entryFor(KEY, C.placeOf(KEY, head, rebuilt.at(-1) || null), line);
      head = C.headAfter(KEY, head, entry);
      rebuilt.push(entry);
    }
    for (let i = 0; i < 6; i += 1) expect([i, rebuilt[i].chain_hash === plain.entries[i].chain_hash]).toEqual([i, false]);
    expect(rebuilt[5].line_hash).toBe(plain.entries[5].line_hash);
  });
});

describe('what each value is made of', () => {
  const line = lineOf(7);

  test('what a line says includes its number', () => {
    expect(C.lineHash(KEY, line, 'u', 'c')).not.toBe(C.lineHash(KEY, { ...line, id: 8 }, 'u', 'c'));
  });

  test('what a line says includes each of its columns and its two links', () => {
    const base = C.lineHash(KEY, line, 'u', 'c');
    for (const column of ['email', 'event_type', 'ip', 'user_agent', 'created_at']) {
      expect([column, C.lineHash(KEY, { ...line, [column]: 'other' }, 'u', 'c') === base]).toEqual([column, false]);
    }
    expect(C.lineHash(KEY, line, 'x', 'c')).not.toBe(base);
    expect(C.lineHash(KEY, line, 'u', 'x')).not.toBe(base);
  });

  test('the tie of an entry includes the one before, its place, its line and what the line says', () => {
    const base = C.chainHash(KEY, 'before', 4, 9, 'says');
    expect(C.chainHash(KEY, 'other', 4, 9, 'says')).not.toBe(base);
    expect(C.chainHash(KEY, 'before', 5, 9, 'says')).not.toBe(base);
    expect(C.chainHash(KEY, 'before', 4, 10, 'says')).not.toBe(base);
    expect(C.chainHash(KEY, 'before', 4, 9, 'other')).not.toBe(base);
  });

  test('a link includes the line, which of the two it is, and what it names', () => {
    const base = C.linkHash(KEY, 4, 'user', 'someone');
    expect(C.linkHash(KEY, 5, 'user', 'someone')).not.toBe(base);
    expect(C.linkHash(KEY, 4, 'company', 'someone')).not.toBe(base);
    expect(C.linkHash(KEY, 4, 'user', 'another')).not.toBe(base);
    expect(C.linkHash(KEY, 4, 'user', null)).not.toBe(C.linkHash(KEY, 4, 'user', 'null'));
  });

  test('a value of one kind is never a value of another', () => {
    expect(C.linkHash(KEY, 1, 'user', 'x')).not.toBe(C.chainHash(KEY, 'x', 1, 1, 'x'));
    expect(C.headMac(KEY, { base_event_id: 1, start_seq: 1, started_at: 'x', seq: 1, chain_hash: 'x' })).not.toBe(C.chainHash(KEY, 'x', 1, 1, 'x'));
  });
});

describe('the end of the trail', () => {
  test('the last lines removed with their entries, the record left', () => {
    const trail = trailOf(8);
    trail.lines.splice(5);
    trail.entries.splice(5);
    const state = checked(trail);
    expect(state.kinds).toEqual({ end_removed: 3 });
    expect(state.first).toEqual({ kind: 'end_removed', seq: 6, eventId: null, at: null });
  });

  test('the record put back as it was earlier fits what is left: only what the server remembers says lines went', () => {
    const earlier = trailOf(5);
    expect(checked(earlier).breaks).toBe(0);
    const state = checked(earlier, { seen: 8 });
    expect(state.kinds).toEqual({ end_removed: 3 });
    expect(state.first.seq).toBe(6);
    expect(checked(earlier, { seen: 5 }).breaks).toBe(0);
    expect(checked(earlier, { seen: 3 }).breaks).toBe(0);
  });

  test('the record put back as it was earlier, the lines written since left', () => {
    const trail = trailOf(8);
    trail.head = trailOf(5).head;
    const state = checked(trail);
    expect(state.kinds).toEqual({ end_differs: 1 });
    expect(state.first.seq).toBe(6);
  });

  test('a last line replaced by another the server once wrote at that place is said by the record alone', () => {
    const base = trailOf(5);
    const lastOf = (email) => {
      const line = lineOf(6, { email });
      return { line, entry: C.entryFor(KEY, C.placeOf(KEY, base.head, base.entries[4]), line) };
    };
    const kept = lastOf('kept@example.org');
    const put = lastOf('put-in-its-place@example.org');
    const trail = { head: C.headAfter(KEY, base.head, kept.entry), entries: [...base.entries, put.entry], lines: [...base.lines, put.line] };
    const state = checked(trail);
    expect(state.kinds).toEqual({ end_differs: 1 });
    expect(state.first).toMatchObject({ kind: 'end_differs', seq: 7 });
  });

  test('the record changed in any of its values does not hold', () => {
    const { head } = trailOf(5);
    for (const [column, value] of [['base_event_id', 3], ['start_seq', 2], ['started_at', '2020-01-01 00:00:00'], ['seq', 4], ['chain_hash', 'x'], ['mac', 'x'], ['mac', null]]) {
      expect([column, C.headHolds(KEY, { ...head, [column]: value })]).toEqual([column, false]);
    }
    expect(C.headHolds(KEY, null)).toBe(false);
    expect(C.headHolds(KEY, undefined)).toBe(false);
  });

  test('a check without its record says which: missing, or changed', () => {
    expect(C.withoutRecord(null)).toMatchObject({ breaks: 1, kinds: { record_missing: 1 }, first: { kind: 'record_missing' } });
    expect(C.withoutRecord({ seq: 3 })).toMatchObject({ breaks: 1, kinds: { record_changed: 1 }, first: { kind: 'record_changed' } });
  });
});

describe('where the next line goes', () => {
  test('after the end, on a trail that is whole: the record moves', () => {
    const { head, entries } = trailOf(4);
    expect(C.placeOf(KEY, head, entries[3])).toEqual({ seq: 5, previous: entries[3].chain_hash, moves: true });
  });

  test('first, on a trail that starts', () => {
    const head = C.headAtStart(KEY, { baseEventId: 12, lastSeq: 0, startedAt: 't' });
    expect(C.placeOf(KEY, head, null)).toEqual({ seq: 1, previous: C.START, moves: true });
  });

  test('without a record, after the last entry there is: no record is made', () => {
    const { entries } = trailOf(4);
    expect(C.placeOf(KEY, null, entries[3])).toEqual({ seq: 5, previous: entries[3].chain_hash, moves: false });
    expect(C.placeOf(KEY, null, null)).toEqual({ seq: 1, previous: C.START, moves: false });
  });

  test('with a record that does not hold, the same: it is left as it is', () => {
    const { head, entries } = trailOf(4);
    expect(C.placeOf(KEY, { ...head, seq: 2 }, entries[3])).toEqual({ seq: 5, previous: entries[3].chain_hash, moves: false });
  });

  test('with a record put back as it was earlier, after the last entry: no place is taken twice', () => {
    const { entries } = trailOf(6);
    const earlier = trailOf(3).head;
    expect(C.placeOf(KEY, earlier, entries[5])).toEqual({ seq: 7, previous: entries[5].chain_hash, moves: false });
  });

  test('with the last entries gone, after the place the record names: the gap stays', () => {
    const { head, entries } = trailOf(6);
    expect(C.placeOf(KEY, head, entries[2])).toEqual({ seq: 7, previous: entries[2].chain_hash, moves: false });
    expect(C.placeOf(KEY, head, null)).toEqual({ seq: 7, previous: C.START, moves: false });
  });

  test('with a last entry that is not the one the record names, after it: the record is left', () => {
    const { head, entries } = trailOf(4);
    const other = { seq: 4, chain_hash: 'not-the-one-the-record-names' };
    expect(C.placeOf(KEY, head, other)).toEqual({ seq: 5, previous: other.chain_hash, moves: false });
    expect(C.placeOf(KEY, head, entries[3]).moves).toBe(true);
  });

  test('with a record put back to the start of the trail, after the last entry: no place is taken twice', () => {
    const { entries } = trailOf(5);
    const atStart = C.headAtStart(KEY, { baseEventId: 0, lastSeq: 0, startedAt: '2026-12-23 10:00:00' });
    expect(C.placeOf(KEY, atStart, entries[4])).toEqual({ seq: 6, previous: entries[4].chain_hash, moves: false });
  });

  test('a line written on a trail that is broken never mends it', () => {
    const trail = trailOf(6);
    trail.lines.splice(4);
    trail.entries.splice(4);
    const line = lineOf(20);
    const place = C.placeOf(KEY, trail.head, trail.entries.at(-1));
    trail.entries.push(C.entryFor(KEY, place, line));
    trail.lines.push(line);
    expect(place.moves).toBe(false);
    expect(checked(trail).breaks).toBeGreaterThan(0);
  });
});

describe('a trail that is started again', () => {
  // Entries 1 to 6 of a trail that broke, then a record that starts after them.
  function startedAgain(more) {
    const old = trailOf(6);
    let head = C.headAtStart(KEY, { baseEventId: 6, lastSeq: 6, startedAt: '2026-12-25 09:00:00' });
    const entries = [];
    const lines = [];
    for (let i = 1; i <= more; i += 1) {
      const line = lineOf(6 + i);
      const entry = C.entryFor(KEY, C.placeOf(KEY, head, entries.at(-1) || old.entries.at(-1)), line);
      head = C.headAfter(KEY, head, entry);
      entries.push(entry);
      lines.push(line);
    }
    return { head, entries, lines };
  }

  test('its record starts after every entry and every line there was', () => {
    const { head } = startedAgain(0);
    expect(head).toMatchObject({ base_event_id: 6, start_seq: 7, seq: 6, chain_hash: C.START });
    expect(C.headHolds(KEY, head)).toBe(true);
  });

  test('its places go on from the ones before, and it holds without them', () => {
    const trail = startedAgain(3);
    expect(trail.entries.map((e) => e.seq)).toEqual([7, 8, 9]);
    expect(checked(trail).breaks).toBe(0);
  });

  test('it holds with no line yet', () => {
    expect(checked(startedAgain(0)).breaks).toBe(0);
  });

  test('its first entry is tied to the start, not to the trail before', () => {
    const trail = startedAgain(2);
    expect(trail.entries[0].chain_hash).toBe(C.chainHash(KEY, C.START, 7, 7, trail.entries[0].line_hash));
  });
});

describe('what a check says', () => {
  test('every kind of break has its words', () => {
    const named = ['record_missing', 'record_changed', 'end_removed', 'end_differs', 'entry_missing', 'entry_changed', 'line_removed', 'line_changed', 'line_not_tied'];
    expect(Object.keys(C.KINDS).sort()).toEqual([...named].sort());
    for (const words of Object.values(C.KINDS)) expect(words).toMatch(/^[a-z][a-z ,']+$/);
  });

  test('the first break is the one kept, however many follow', () => {
    const trail = trailOf(9);
    trail.lines[6].email = 'x';
    trail.lines[2].email = 'y';
    trail.lines.splice(4, 1);
    const state = checked(trail);
    expect(state.breaks).toBe(3);
    expect(state.first).toMatchObject({ kind: 'line_changed', seq: 3 });
  });

  test('a copy of a trail checks as the trail does', () => {
    const trail = trailOf(5);
    expect(checked(copyOf(trail)).breaks).toBe(0);
  });
});
